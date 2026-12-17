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

function publicArticle(body) {
  const snapshot = JSON.parse(body);
  return snapshot.groups.contentReach.results.find((row) =>
    row.format === "articles" && row.language === "es" && row.period === "total");
}

function articleScope() {
  return {
    surfaceId: "donde-aprendo-aws",
    provider: "owner",
    kind: "observation",
    definitionVersion: 1,
    timeZone: "UTC",
    selector: { source: "owner", metric: "content-performance" },
  };
}

function articleReport() {
  const scope = articleScope();
  return {
    scope,
    sliceKey: "f6-public-article",
    start: "2026-01-01",
    end: "2026-02-01",
    observedAt: "2026-02-02T12:00:00.000Z",
    coverage: [{ start: "2026-01-01", end: "2026-02-01", status: "complete" }],
    rows: [],
    observations: [{
      id: "f6-public-article-views",
      metric: "content-performance",
      publicationId: null,
      contentId: "https://dondeaprendoaws.com/blog/f6-public-article",
      subjectKey: "https://dondeaprendoaws.com/blog/f6-public-article",
      language: "es",
      measure: "article-views",
      value: 123,
      unit: "article-views",
      periodStart: "2026-01-01",
      periodEnd: "2026-02-01",
      observedAt: "2026-02-02T12:00:00.000Z",
      timeZone: "UTC",
      basis: "period",
      provenance: { source: "owner", reference: "phase6-public-article" },
      coverage: "complete",
    }],
  };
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
          { id: "caylent", acquisition: "manual", language: "en", selector: {} },
          { id: "builder-center", acquisition: "manual", language: null, selector: { authorId: "com317-proof" } },
          { id: "simple-aws", acquisition: "manual", language: "en", selector: {} },
          { id: "donde-aprendo-aws", acquisition: "manual", language: "es", selector: {} },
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
  const articlePublication = (await catalog.runCatalog({ action: "add", operationId: "f6-public-article-catalog",
    publication: { sourceId: "donde-aprendo-aws", providerId: "f6-public-article", title: "Fase 6 artículo público",
      language: "es", publishedAt: "2026-01-01", url: "https://dondeaprendoaws.com/blog/f6-public-article", channel: "web" } }, { dataApi })).publication;
  const article = articlePublication ?? (await catalog.runCatalog({ action: "get", sourceId: "donde-aprendo-aws", providerId: "f6-public-article" }, { dataApi })).publication;
  const articleInput = articleReport();
  articleInput.observations[0].publicationId = article.id;
  await run({ action: "replace-report", operationId: "f6-public-article-report", expectedConfigRevision: configRevision,
    expectedReportRevision: null, report: articleInput });
  await run({ action: "select", operationId: "f6-public-article-select", expectedConfigRevision: configRevision,
    expectedDataRevision: (await run({ action: "status" }, readApi)).dataRevision,
    selections: [{ observationId: "f6-public-article-views", purpose: "public-reach" }] });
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
  assert.equal(publicArticle(baseline.body).views, 123,
    "the public projection includes a selected, confirmed article fact");
  assert.doesNotMatch(baseline.body, /"ownerInput"|"provenance"|"subjectKey"|"publicationId"|privateEvidence/u,
    "public article output contains the confirmed fact without private identity or provenance");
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
  assert.equal(publicArticle(JSON.stringify(pending)).views, 123,
    "an unrelated attendance correction does not remove the confirmed article fact");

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

  const articleBefore = await run({ action: "get-observation", id: "f6-public-article-views" }, readApi);
  await run({ action: "correct", operationId: "f6-public-article-correction-99", expectedConfigRevision: configRevision,
    observationId: "f6-public-article-views", expectedRevision: articleBefore.observation.revision, value: 99,
    provenance: { source: "owner", reference: "phase6-public-article-correction" } });
  const correctedArticleProjection = await project();
  assert.equal(publicArticle(JSON.stringify(correctedArticleProjection)).views, 99,
    "the confirmed projection changes only after the SQL correction commits");
  assert.equal(publicArticle(served180).views, 123,
    "the previously served public body remains unchanged until publication succeeds");
  const articleCorrectedGraph = await readGraph();
  const articlePendingHistory = await readHistory(articleCorrectedGraph);
  assert.equal(articlePendingHistory.publicComparison.status, "pending");
  const confirmedArticle = articlePendingHistory.publicComparison.confirmedReach.results.find((row) =>
    row.format === "articles" && row.language === "es" && row.period === "total");
  assert.equal(confirmedArticle.views, 99,
    "the comparison exposes the corrected public fact only in the confirmed reach cut");
  assert.equal(publicArticle(JSON.stringify(articlePendingHistory.publicSummary)).views, 123);
  const articleRetry = makeS3({ body: retry.body });
  await publishAudienceMeasurements({ readSnapshot, s3: articleRetry.s3, bucket, key, now });
  assert.equal(publicArticle(articleRetry.body).views, 99,
    "a successful retry publishes the corrected confirmed article fact");
  publishedBody = articleRetry.body;
  const articleRecoveredHistory = await readHistory(articleCorrectedGraph);
  assert.equal(articleRecoveredHistory.publicComparison.status, "up-to-date");
  assert.equal(publicArticle(JSON.stringify(articleRecoveredHistory.publicSummary)).views, 99);
  const stableBefore = (await catalog.runCatalog({action:"get",id:article.id},{dataApi:readApi})).publication;
  await catalog.runCatalog({action:"edit",operationId:"f6-public-url-correction",id:article.id,expectedRevision:stableBefore.revision,changes:{url:"https://dondeaprendoaws.com/blog/f6-public-renamed"},provenance:{source:"owner",reference:"verified-public-url-correction"}},{dataApi});
  assert.equal(publicArticle(JSON.stringify(await project())).views,99,"stable SQL subject survives a URL correction through the real projector");
  const stableAfter = (await catalog.runCatalog({action:"get",id:article.id},{dataApi:readApi})).publication;
  await catalog.runCatalog({action:"edit",operationId:"f6-public-policy-correction",id:article.id,expectedRevision:stableAfter.revision,changes:{policy:"exclude"},provenance:{source:"owner",reference:"verified-public-exclusion"}},{dataApi});
  const excludedSnapshot=await project();
  assert.equal(publicArticle(JSON.stringify(excludedSnapshot)).views,null,"an excluded permanent subject no longer contributes even when its observation remains selected");
  assert.equal(publicAttendance(JSON.stringify(excludedSnapshot)).value,175,"independent attendance remains unchanged");
  const exclusionPublish=makeS3({body:articleRetry.body});
  await publishAudienceMeasurements({readSnapshot,s3:exclusionPublish.s3,bucket,key,now});
  assert.equal(publicArticle(exclusionPublish.body).views,null);
  const preservedObservation=(await run({action:"get-observation",id:"f6-public-article-views"},readApi)).observation;
  assert.equal(preservedObservation.originalValue,123);assert.equal(preservedObservation.value,99);assert.equal(preservedObservation.publicationId,article.id);

  await t.test("F7 subscriber snapshots keep the latest as-of value and its correction through publication", async () => {
    const scope = { surfaceId: "simple-aws", provider: "beehiiv", kind: "subscriptionStock",
      definitionVersion: 1, timeZone: "UTC", selector: { publicationId: "pub_private_fixture", language: "en" } };
    const writeStock = async (day, end, activeSubscriptions) => {
      const sliceKey = day.slice(0, 7);
      const report = { scope, sliceKey, start: day, end, observedAt: day + "T12:00:00.000Z",
        coverage: [{ start: day, end, status: "complete" }], rows: [{ date: day, activeSubscriptions }] };
      await run({ action: "replace-report", operationId: "f7-stock-" + day,
        expectedConfigRevision: configRevision, expectedReportRevision: null, report });
    };
    await writeStock("2026-12-10", "2026-12-11", 70);
    await writeStock("2026-11-10", "2026-11-11", 140);
    assert.equal((await project()).groups.newsletter.subscribers, 70, "a late older capture cannot replace or add to the stock");
    const stock = async () => (await run({ action: "get-report", scope, sliceKey: "2026-12" }, readApi)).observations;
    const observations = await stock();
    assert.equal(observations.length, 1, "the stock is one correctable observation");
    const [item] = observations;
    assert.equal(item.value, 70);
    assert.equal(item.unit, "subscribers");
    assert.equal(Date.parse(item.asOf), Date.parse("2026-12-10T12:00:00Z"));
    const correct = { action: "correct", operationId: "f7-stock-correct", expectedConfigRevision: configRevision,
      observationId: item.id, expectedRevision: item.revision, value: 64,
      provenance: { source: "owner", reference: "private-stock-evidence" } };
    const result = await run(correct);
    assert.deepEqual(await run(correct), result);
    const otherScope = { ...scope, selector: { ...scope.selector, publicationId: "pub_other" } };
    await run({ action: "replace-report", operationId: "f7-other-stock", expectedConfigRevision: configRevision,
      report: { scope: otherScope, sliceKey: "2026-12", start: "2026-12-10", end: "2026-12-11",
        observedAt: "2026-12-10T12:00:00.000Z", rows: [{ date: "2026-12-10", activeSubscriptions: 140 }] } });
    const other = await run({ action: "get-report", scope: otherScope, sliceKey: "2026-12" }, readApi);
    assert.notEqual(other.observations[0].id, item.id);
    assert.equal(other.observations[0].value, 140);
    const corrected = await stock();
    assert.deepEqual(corrected.map(row => [row.id, row.originalValue, row.value, row.asOf]), [[item.id, 70, 64, item.asOf]]);
    const published = makeS3({ body: exclusionPublish.body });
    await publishAudienceMeasurements({ readSnapshot, s3: published.s3, bucket, key, now });
    assert.equal(JSON.parse(published.body).groups.newsletter.subscribers, 64);
    assert.equal(publicAttendance(published.body).value, 175);
    assert.equal(publicArticle(published.body).views, null);
    assert.doesNotMatch(published.body, /private-stock-evidence|pub_private_fixture|providerId|subjectKey/u);
  });

  await t.test("missing engagement periods retain both the SQL observation and its public date", async () => {
    const { newsletterPublicScopes, acquireNewsletterReport } = await import("../../infra/audience-newsletter-acquisition.mjs");
    const scope = newsletterPublicScopes({ publicationId: "pub_private_fixture", language: "en" })[2];
    const original = "2026-12-11T12:00:00.000Z";
    const record = { basis: "period", collectedAt: original, scopeId: "a".repeat(64),
      startDate: "2026-12-02", endDate: "2026-12-08", opens: 77 };
    for (const [operationId, at, records] of [["original", original, { "7d": record }], ["missing", now, {}]]) {
      const acquired = await measurements.runAudienceMeasurements({ action: "acquire", scope, sliceKey: "7d",
        expectedConfigRevision: configRevision, operationId: "engagement-" + operationId }, {
        dataApi, now: () => new Date(at),
        acquireReport: () => acquireNewsletterReport(scope, "7d", { now: new Date(at),
          acquireEngagement: async () => ({ observedAt: at, opens: { records } }) })
      });
      const replay = await measurements.runAudienceMeasurements({ action: "acquire", scope, sliceKey: "7d",
        expectedConfigRevision: configRevision, operationId: "engagement-" + operationId }, {
        dataApi, now: () => new Date(at), acquireReport: () => assert.fail("receipt replay called the provider")
      });
      for (const field of ["observedAt", "status", "start", "end", "coverage"]) {
        assert.deepEqual(replay.report[field], acquired.report[field], field);
      }
      assert.equal(replay.observationCount, acquired.observationCount);
      assert.equal(replay.rowCount, acquired.rowCount);
      const retained = await run({ action: "get-report", scope, sliceKey: "7d" }, readApi);
      assert.deepEqual(retained.observations.map(row => row.value), [77]);
      const published = makeS3({});
      await publishAudienceMeasurements({ readSnapshot, s3: published.s3, bucket, key, now });
      const visible = JSON.parse(published.body).groups.newsletterEmailOpens.records["7d"];
      assert.deepEqual([visible.opens, visible.collectedAt, visible.startDate, visible.endDate],
        [77, original, record.startDate, record.endDate]);
    }
  });

  await t.test("publishing a later Git configuration counts newly delivered talks", async () => {
    const before = await readSnapshot();
    const status = await catalog.runCatalog({ action: "status" }, { dataApi: readApi });
    const references = structuredClone(status.references);
    const delivery = { earliest: "2026-12-13", latest: "2026-12-13" };
    references.talks.push({ id: "next-talk", kind: "talk", language: "en", status: "delivered" });
    references.deliveries.push({ id: "next-delivery", talkId: "next-talk", kind: "talk", language: "en", status: "delivered", delivery });
    await catalog.runCatalog({ action: "config", operationId: "next-talk-config", expectedConfigRevision: configRevision,
      artifact: { revision: "c".repeat(40), previousRevision: configRevision, sources: status.sources, references }
    }, { dataApi });
    const after = await readSnapshot();
    const published = makeS3({});
    await publishAudienceMeasurements({ readSnapshot, s3: published.s3, bucket, key, now: after.configAppliedAt });
    const group = JSON.parse(published.body).groups.talks;
    assert.equal(group.collectedAt, after.configAppliedAt);
    assert.notEqual(group.scopeId, before.groups.talks.scopeId);
    assert.equal(group.counts.all, 2);
    assert.ok(group.occurrences.some(item => item.delivery?.earliest === delivery.earliest));
  });
});
