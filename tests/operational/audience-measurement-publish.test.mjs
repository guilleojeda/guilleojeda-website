import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

import { readConfirmedMeasurementSnapshot, projectConfirmedMeasurementSnapshot } from "../../infra/audience-measurement-projection.mjs";
import { createAudienceHistoryHandler } from "../../infra/audience-sql-history.mjs";

const enabled = process.env.RUN_AUDIENCE_MEASUREMENTS_ACCEPTANCE === "1";
const options = {
  skip: enabled ? false : "Set RUN_AUDIENCE_MEASUREMENTS_ACCEPTANCE=1 and use a disposable measurement database",
  timeout: 10 * 60 * 1000,
};
const moduleUrl = new URL("../../scripts/audience-measurements.mjs", import.meta.url);
const requireFromTest = createRequire(import.meta.url);
const { publishAudienceMeasurements } = requireFromTest("../../infra/audience-measurements.cjs");
const configRevision = "b".repeat(40);
const now = "2026-12-12T12:00:00.000Z";
const bucket = "guilleojeda-website-audiencedatabucket-local";
const key = "audience/candidate/v1/public/current.json";

function noSuchKey() {
  const error = new Error("object does not exist");
  error.name = "NoSuchKey";
  return error;
}

function s3Failure() {
  const error = new Error("synthetic S3 failure");
  error.name = "ServiceUnavailable";
  return error;
}

function makeS3({ body, putMode = "normal" } = {}) {
  let storedBody = body;
  let putAttempted = false;
  const calls = [];
  return {
    s3: {
      async send(command) {
        const input = command?.input ?? {};
        const name = command?.constructor?.name ?? "";
        assert.equal(input.Bucket, bucket);
        assert.equal(input.Key, key);
        calls.push(name);
        if (/GetObjectCommand/u.test(name)) {
          if (storedBody === undefined) throw noSuchKey();
          return { Body: { transformToString: async () => storedBody } };
        }
        if (/PutObjectCommand/u.test(name)) {
          putAttempted = true;
          if (putMode === "fail-before-apply") throw s3Failure();
          storedBody = typeof input.Body === "string"
            ? input.Body : Buffer.from(input.Body ?? "").toString("utf8");
          return { ETag: '"synthetic-etag"' };
        }
        throw new Error(`unexpected S3 command ${name}`);
      }
    },
    calls,
    get body() { return storedBody; },
    get putAttempted() { return putAttempted; }
  };
}

function attendanceScope() {
  return {
    surfaceId: "owner",
    provider: "owner",
    kind: "observation",
    definitionVersion: 1,
    timeZone: "UTC",
    selector: { source: "owner", metric: "talk-attendance" },
  };
}

function attendanceReport() {
  return {
    scope: attendanceScope(),
    sliceKey: "com317-r1",
    start: "2026-12-10",
    end: "2026-12-11",
    observedAt: "2026-12-10T12:00:00.000Z",
    coverage: [{ start: "2026-12-10", end: "2026-12-11", status: "complete" }],
    rows: [],
    observations: [{
      id: "com317-attendance",
      metric: "talk-attendance",
      value: 180,
      unit: "attendees",
      periodStart: null,
      periodEnd: null,
      asOf: null,
      observedAt: "2026-12-10T12:00:00.000Z",
      basis: "snapshot",
      deliveryIds: ["COM317-R1"],
      provenance: { source: "owner", evidence: "COM317-R1 attendance receipt" },
      coverage: "complete",
    }],
  };
}

function publicAttendance(body) {
  const snapshot = JSON.parse(body);
  return snapshot.groups.contentReach.results.find((row) =>
    row.format === "attendance" && row.language === "all" && row.period === "total");
}

function historyEvent(query) {
  return {
    rawPath: "/api/audience",
    rawQueryString: new URLSearchParams(query).toString(),
    queryStringParameters: query,
    requestContext: { http: { method: "GET" } },
  };
}

test("F3 SQL confirmation and COM317 failed publication preserve 180 then retry 175", options, async (t) => {
  assert.match(process.env.AUDIENCE_CATALOG_DATABASE ?? "", /^audience_catalog_test_[a-z0-9_]+$/u);
  const measurements = await import(moduleUrl.href);
  const catalog = await import("../../scripts/audience-catalog.mjs");
  const dataApi = await catalog.createCatalogDataApi(process.env);
  const readApi = await catalog.createCatalogDataApi(process.env);
  const run = (command, api = dataApi) => measurements.runAudienceMeasurements(command, { dataApi: api, now: () => new Date(now) });

  await catalog.runCatalog({ action: "migrate" }, { dataApi });
  const catalogStatus = await catalog.runCatalog({ action: "status" }, { dataApi: readApi });
  if (catalogStatus.configRevision === null) {
    await catalog.runCatalog({
      action: "config",
      operationId: "com317-publish-config",
      expectedConfigRevision: null,
      artifact: {
        revision: configRevision,
        previousRevision: null,
        sources: [
          { id: "builder-center", acquisition: "manual", language: null, selector: { authorId: "com317-proof" } },
          { id: "simple-aws", acquisition: "manual", language: "en", selector: {} },
        ],
        references: {
          talks: [{ id: "COM317-talk", kind: "talk", status: "delivered", language: "es" }],
          deliveries: [{ id: "COM317-R1", talkId: "COM317-talk", kind: "talk", status: "delivered", language: "es",
            delivery: { earliest: "2026-12-10", latest: "2026-12-10" } }],
          recordings: [{ id: "com317-recording", deliveryIds: ["COM317-R1"] }],
          books: [], courses: [], activities: [], assumptions: [], effort: [],
        },
      },
    }, { dataApi });
  }
  await run({ action: "migrate" });
  await run({
    action: "replace-report", operationId: "com317-publish-report", expectedConfigRevision: configRevision,
    expectedReportRevision: null, report: attendanceReport(),
  });
  const selected = await run({
    action: "select", operationId: "com317-publish-select", expectedConfigRevision: configRevision,
    expectedDataRevision: (await run({ action: "status" }, readApi)).dataRevision,
    selections: [{ observationId: "com317-attendance", purpose: "public-reach" }],
  });
  assert.equal(selected.receipt.operationId, "com317-publish-select");

  const readSnapshot = () => readConfirmedMeasurementSnapshot({ dataApi: readApi });
  const project = async () => projectConfirmedMeasurementSnapshot(await readSnapshot(), { now });
  const baseline = makeS3();
  await publishAudienceMeasurements({ readSnapshot, s3: baseline.s3, bucket, key, now });
  assert.equal(publicAttendance(baseline.body).value, 180, "the confirmed COM317 baseline publishes 180");
  const served180 = baseline.body;

  const unchanged = { ...await readSnapshot(), now, updatedAt: now };
  const january = new Date("2027-01-12T12:00:00.000Z");
  const sevenDays = (output) => output.groups.contentReach.results.find((row) =>
    row.format === "all" && row.language === "all" && row.period === "7d").interval;
  assert.equal(sevenDays(projectConfirmedMeasurementSnapshot(unchanged, { now })).endDate, "2026-12-09");
  t.mock.timers.enable({ apis: ["Date"], now: january });
  try {
    const current = projectConfirmedMeasurementSnapshot(unchanged);
    const freshPublication = makeS3();
    await publishAudienceMeasurements({ readSnapshot: async () => unchanged, s3: freshPublication.s3, bucket, key });
    assert.equal(sevenDays(current).endDate, "2027-01-09");
    assert.deepEqual(sevenDays(JSON.parse(freshPublication.body)), sevenDays(current));
    assert.equal(publicAttendance(freshPublication.body).value, 180);
  } finally {
    t.mock.timers.reset();
  }

  let publishedBody = served180;
  let publishedReadable = true;
  let duringProjection;
  const history = createAudienceHistoryHandler({
    dataApi: readApi,
    readPublished: async () => {
      if (!publishedReadable) throw new Error("synthetic served object read failure");
      return { output: JSON.parse(publishedBody), etag: '"com317-v1"', publishedAt: "2026-12-12T12:01:00.000Z" };
    },
    readConfirmed: async ({ transactionId }) => {
      if (duringProjection) await duringProjection();
      const snapshot = await readConfirmedMeasurementSnapshot({ dataApi: readApi, transactionId });
      return { output: projectConfirmedMeasurementSnapshot(snapshot, { now }), updatedAt: snapshot.updatedAt };
    },
    now: () => new Date(now),
  });
  const readGraph = async () => {
    const response = await history(historyEvent({ start: "2026-12-01", end: "2026-12-12", language: "all" }));
    assert.equal(response.statusCode, 200);
    return JSON.parse(response.body);
  };
  const compare = ({ versions }) => history(historyEvent({ panel: "publication",
    configRevision: versions.configRevision, dataRevision: String(versions.dataRevision),
    calculationVersion: String(versions.calculationVersion) }));
  const readHistory = async (graph) => {
    const response = await compare(graph);
    assert.equal(response.statusCode, 200, response.body.slice(0, 160));
    const result = JSON.parse(response.body);
    for (const key of ["configRevision", "dataRevision", "calculationVersion"]) {
      assert.equal(result.versions[key], graph.versions[key], key);
    }
    return result;
  };
  const initialGraph = await readGraph();
  const baselineHistory = await readHistory(initialGraph);
  assert.equal(baselineHistory.publicComparison.status, "up-to-date",
    "private history confirms the initially served body");
  const baselineConfirmed = baselineHistory.publicComparison.confirmedReach.results.find((row) =>
    row.format === "attendance" && row.language === "all" && row.period === "total");
  assert.equal(baselineConfirmed.value, 180, "private history exposes confirmed 180 beside the served body");

  const beforeCorrection = await run({ action: "get-observation", id: "com317-attendance" }, readApi);
  // Commit independently after the reader chose its SQL cut, before it projects.
  duringProjection = () => run({
    action: "correct", operationId: "com317-publish-correction-175", expectedConfigRevision: configRevision,
    observationId: "com317-attendance", expectedRevision: beforeCorrection.observation.revision,
    value: 175, provenance: { source: "owner", reference: "COM317 correction" },
  });

  const concurrent = await readHistory(initialGraph);
  duringProjection = undefined;
  assert.equal(concurrent.publicComparison.status, "up-to-date");
  assert.equal(concurrent.publicComparison.confirmedReach.results.find((row) =>
    row.format === "attendance" && row.language === "all" && row.period === "total").value, 180,
    "a correction during projection must not cross the repeatable-read boundary");
  const conflict = await compare(initialGraph);
  assert.equal(conflict.statusCode, 409);
  assert.deepEqual(JSON.parse(conflict.body), { error: "history-changed" });
  const correctedGraph = await readGraph();
  assert.ok(correctedGraph.versions.dataRevision > initialGraph.versions.dataRevision);

  const pending = await project();
  const pendingAttendance = pending.groups.contentReach.results.find((row) =>
    row.format === "attendance" && row.language === "all" && row.period === "total");
  assert.equal(pendingAttendance.value, 175, "the SQL-confirmed pending projection exposes 175");
  assert.equal(publicAttendance(served180).value, 180, "the last served body remains 180 before publication");
  const pendingHistory = await readHistory(correctedGraph);
  assert.equal(pendingHistory.publicComparison.status, "pending",
    "private history exposes pending while SQL is 175 and the served body is 180");
  assert.equal(pendingHistory.publicComparison.confirmedReach.results.find((row) =>
    row.format === "attendance" && row.language === "all" && row.period === "total").value, 175);
  assert.equal(pendingHistory.publicSummary.groups.contentReach.results.find((row) =>
    row.format === "attendance" && row.language === "all" && row.period === "total").value, 180);

  publishedReadable = false;
  const unverifiedHistory = await readHistory(correctedGraph);
  assert.equal(unverifiedHistory.publicComparison.status, "unverified",
    "private history does not certify a comparison when the served object is unreadable");
  assert.equal(unverifiedHistory.publicComparison.confirmedReach.results.find((row) =>
    row.format === "attendance" && row.language === "all" && row.period === "total").value, 175);
  assert.equal(unverifiedHistory.publicSummary ?? null, null);
  publishedReadable = true;

  const failed = makeS3({ body: served180, putMode: "fail-before-apply" });
  await assert.rejects(
    () => publishAudienceMeasurements({ readSnapshot, s3: failed.s3, bucket, key, now }),
    (error) => error.code === "OUTPUT_WRITE_FAILED",
    "failed Put/readback must not be reported as confirmed publication",
  );
  assert.equal(failed.body, served180, "failed publication leaves the served COM317 body at 180");
  assert.ok(failed.putAttempted && failed.calls.includes("GetObjectCommand"), "failed publication attempts exact readback");

  publishedBody = failed.body;
  const afterFailure = await readHistory(correctedGraph);
  assert.equal(afterFailure.publicComparison.status, "pending");
  assert.equal(publicAttendance(JSON.stringify(afterFailure.publicSummary)).value, 180);

  const retry = makeS3({ body: served180 });
  await publishAudienceMeasurements({ readSnapshot, s3: retry.s3, bucket, key, now });
  assert.equal(publicAttendance(retry.body).value, 175, "retry publishes the current confirmed 175");
  assert.notEqual(retry.body, served180, "retry replaces the served body with the corrected bytes");
  publishedBody = retry.body;
  // No intervening SQL change. Only the effective published bytes have changed.
  const recoveredHistory = await readHistory(correctedGraph);
  assert.equal(recoveredHistory.publicComparison.status, "up-to-date",
    "private history returns up-to-date after the retry serves 175");
  assert.equal(recoveredHistory.publicComparison.confirmedReach.results.find((row) =>
    row.format === "attendance" && row.language === "all" && row.period === "total").value, 175);
  assert.equal(recoveredHistory.publicSummary.groups.contentReach.results.find((row) =>
    row.format === "attendance" && row.language === "all" && row.period === "total").value, 175);
});
