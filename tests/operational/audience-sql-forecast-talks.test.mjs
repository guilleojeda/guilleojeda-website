import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

// Operator-only Phase 8 acceptance. This test exercises the delivered SQL
// forecast handler and catalog/measurement interfaces on one disposable
// PostgreSQL database. It does not call AWS or an event provider.
//
// RUN_AUDIENCE_MEASUREMENTS_ACCEPTANCE=1 node --test --test-concurrency=1 \
//   tests/operational/audience-sql-forecast-talks.test.mjs
const enabled = process.env.RUN_AUDIENCE_MEASUREMENTS_ACCEPTANCE === "1";
const options = {
  skip: enabled ? false : "Set RUN_AUDIENCE_MEASUREMENTS_ACCEPTANCE=1 and use a disposable forecast database",
  timeout: 30 * 60 * 1000,
};

const databasePattern = /^audience_catalog_test_[a-z0-9_]+$/u;
const configRevision = "8".repeat(40);
const now = new Date("2027-01-05T12:00:00.000Z");
const talkId = "com317";
const deliveryA = "com317-r1";
const deliveryB = "com317-r2";
const onlineDelivery = "com317-online";
const otherDelivery = "other-talk-r1";
const preparedActivityId = "talk:com317:prepared:in-person";
const newActivityId = "talk:com317:new:in-person";
const modeActivityId = "talk:com317:mode-sample";
const onlineActivityId = "talk:com317:online";
const otherActivityId = "talk:other:new:in-person";

function attendanceScope() {
  return {
    surfaceId: "talks",
    provider: "owner",
    kind: "observation",
    definitionVersion: 1,
    timeZone: "UTC",
    selector: { source: "owner", metric: "talk-attendance" },
  };
}

function attendanceReport(observations) {
  const scope = attendanceScope();
  return {
    report: {
      scope,
      sliceKey: "phase8-talk-attendance",
      start: "2026-01-01",
      end: "2026-01-04",
      observedAt: "2027-01-04T12:00:00.000Z",
      coverage: [{ start: "2026-01-01", end: "2026-01-04", status: "complete" }],
      rows: [],
    },
    observations: observations.map((observation) => ({
      ...observation,
      metric: "talk-attendance",
      unit: "attendees",
      periodStart: null,
      periodEnd: null,
      asOf: null,
      basis: "snapshot",
      observedAt: observation.observedAt ?? "2027-01-04T12:00:00.000Z",
      provenance: observation.provenance ?? { source: "plan-aurora-phase8", reference: observation.id },
      coverage: "complete",
      report: { scope, sliceKey: "phase8-talk-attendance" },
    })),
  };
}

function attendanceObservation(id, value, deliveryIds, extra = {}) {
  return { id, value, deliveryIds, ...extra };
}

function catalogArtifact() {
  const talkActivity = (id, prepared, extra = {}) => ({
    id,
    type: "talk",
    surface: "talks",
    language: "en",
    title: "COM317",
    talkId,
    mode: "in-person",
    prepared,
    ...extra,
  });
  const delivery = (id, ownerTalkId, mode = "in-person") => ({
    id,
    talkId: ownerTalkId,
    status: "delivered",
    language: "en",
    delivery: { earliest: "2026-01-01", latest: "2026-01-01", mode },
  });
  return {
    revision: configRevision,
    previousRevision: null,
    sources: [{ id: "talks", acquisition: "manual", language: null, selector: {} }],
    references: {
      talks: [
        { id: talkId, title: "COM317" },
        { id: "other-talk", title: "Other talk" },
      ],
      deliveries: [
        delivery(deliveryA, talkId),
        delivery(deliveryB, talkId),
        delivery(onlineDelivery, talkId, "online"),
        delivery(otherDelivery, "other-talk"),
      ],
      recordings: [],
      books: [],
      courses: [],
      activities: [
        talkActivity(preparedActivityId, true, { deliveryIds: [deliveryA, deliveryB] }),
        talkActivity(newActivityId, false, { deliveryIds: [deliveryA, deliveryB] }),
        talkActivity(modeActivityId, false),
        talkActivity(onlineActivityId, true, { deliveryId: onlineDelivery, mode: "online", title: "COM317 online" }),
        talkActivity(otherActivityId, false, {
          talkId: "other-talk",
          title: "Other talk",
          deliveryId: otherDelivery,
        }),
      ],
      assumptions: [],
      effort: [
        { id: "com317-preparation", activityId: newActivityId, talkId, deliveryId: null,
          preparationMinutes: 90, deliveryMinutes: null, travelMinutes: null, mode: "in-person" },
        { id: "com317-prepared-a", activityId: preparedActivityId, talkId, deliveryId: deliveryA,
          preparationMinutes: null, deliveryMinutes: 30, travelMinutes: 20, mode: "in-person" },
        { id: "com317-prepared-b", activityId: preparedActivityId, talkId, deliveryId: deliveryB,
          preparationMinutes: null, deliveryMinutes: 60, travelMinutes: 40, mode: "in-person" },
        { id: "com317-new-a", activityId: newActivityId, talkId, deliveryId: deliveryA,
          preparationMinutes: null, deliveryMinutes: 30, travelMinutes: 20, mode: "in-person" },
        { id: "com317-new-b", activityId: newActivityId, talkId, deliveryId: deliveryB,
          preparationMinutes: null, deliveryMinutes: 60, travelMinutes: 40, mode: "in-person" },
        { id: "com317-online", activityId: onlineActivityId, talkId, deliveryId: onlineDelivery,
          preparationMinutes: null, deliveryMinutes: 30, travelMinutes: 0, mode: "online" },
      ],
    },
    measurement: {
      schemaVersion: 15,
      definitionVersion: 1,
      selectors: {},
    },
  };
}

function event(query, method = "GET") {
  const rawQueryString = new URLSearchParams(query).toString();
  return {
    version: "2.0",
    routeKey: "$default",
    rawPath: "/api/audience/forecast",
    path: "/api/audience/forecast",
    rawQueryString,
    headers: { accept: "application/json" },
    queryStringParameters: query,
    requestContext: { http: { method, path: "/api/audience/forecast", protocol: "HTTP/1.1" } },
  };
}

function body(response) {
  assert.equal(response.statusCode, 200, `forecast request should succeed: ${response.body}`);
  return JSON.parse(response.body);
}

function activityOf(value, id) {
  const activity = value.activities?.find((candidate) => candidate.id === id);
  assert.ok(activity, `forecast response must include ${id}`);
  return activity;
}

function resultOf(value, activityId) {
  const reference = value.rankings?.total?.find((candidate) => candidate.activityId === activityId);
  assert.ok(reference, `forecast ranking must reference ${activityId}`);
  const result = value.results?.find((candidate) => candidate.resultId === reference.resultId);
  assert.ok(result, `forecast result must resolve ${reference.resultId}`);
  return result;
}

function queryFor(activityId) {
  return {
    horizon: "30",
    language: "en",
    metric: "reach",
    sort: "total",
    surface: "talks",
    ...(activityId === undefined ? {} : { activityId }),
  };
}

test("F8 SQL forecast keeps COM317 deliveries distinct, corrected, isolated, and collective-safe", options, async (t) => {
  assert.match(process.env.AUDIENCE_CATALOG_DATABASE ?? "", databasePattern,
    "use a dedicated local audience_catalog_test_* database; never run this proof against production");

  const catalog = await import("../../scripts/audience-catalog.mjs");
  const measurements = await import("../../scripts/audience-measurements.mjs");
  const forecast = await import(`../../infra/audience-sql-forecast.mjs?f8talks=${Date.now()}`);
  assert.equal(typeof forecast.createAudienceForecastHandler, "function",
    "infra/audience-sql-forecast.mjs must export createAudienceForecastHandler");

  const writer = await catalog.createCatalogDataApi(process.env);
  const reader = await catalog.createCatalogDataApi(process.env);
  const runCatalog = (command, api = writer) => catalog.runCatalog(command, { dataApi: api });
  const runMeasurements = (command, api = writer) => measurements.runAudienceMeasurements(command, { dataApi: api });

  await runCatalog({ action: "migrate" });
  await runMeasurements({ action: "migrate" });
  assert.equal((await runCatalog({ action: "status" }, reader)).configRevision, null,
    "talk acceptance must start from a new catalog");
  await runCatalog({ action: "config", operationId: `f8-config-${randomUUID()}`,
    expectedConfigRevision: null, artifact: catalogArtifact() });

  const initialAttendance = attendanceReport([
    attendanceObservation("com317-attendance-a", 60, [deliveryA]),
    attendanceObservation("com317-attendance-b", 120, [deliveryB]),
    attendanceObservation("other-talk-attendance", 600, [otherDelivery]),
  ]);
  const config = await runCatalog({ action: "status" }, reader);
  await runMeasurements({ action: "import", operationId: `f8-attendance-${randomUUID()}`,
    expectedConfigRevision: config.configRevision,
    reports: [{ report: initialAttendance.report, expectedReportRevision: null }],
    observations: initialAttendance.observations });

  const savedA = await runMeasurements({ action: "get-observation", id: "com317-attendance-a" }, reader);
  const savedB = await runMeasurements({ action: "get-observation", id: "com317-attendance-b" }, reader);
  assert.equal(savedA.observation.value, 60, "delivery A is readable from SQL");
  assert.equal(savedB.observation.value, 120, "delivery B is readable from SQL");

  const handler = forecast.createAudienceForecastHandler({ dataApi: reader, now: () => now,
    onError: (error) => t.diagnostic(error.message) });
  async function summary() {
    return body(await handler(event(queryFor())));
  }
  async function selected(activityId) {
    const base = queryFor(activityId);
    const cut = await summary();
    return body(await handler(event({ ...base,
      configRevision: cut.versions.configRevision,
      dataRevision: String(cut.versions.dataRevision),
      calculationVersion: String(cut.versions.calculationVersion),
    })));
  }

  // Explicit deliveryIds preserve the fixed selection. The comparable cohort
  // estimates attendance per delivery independently of that selection.
  const initial = await summary();
  const annual = body(await handler(event({ ...queryFor(), horizon: "365" })));
  assert.equal(resultOf(annual, modeActivityId).value, 90);
  assert.equal(resultOf(annual, newActivityId).value, 180);
  const prepared = activityOf(initial, preparedActivityId);
  const fresh = activityOf(initial, newActivityId);
  const mode = activityOf(initial, modeActivityId);
  const online = activityOf(initial, onlineActivityId);
  const other = activityOf(initial, otherActivityId);

  assert.equal(prepared.baseline.value, 180, "COM317 prepared action sums its two delivery observations once");
  assert.equal(fresh.baseline.value, 180, "COM317 new action sums its two delivery observations once");
  assert.equal(mode.baseline.value, 90, "COM317 mode selection averages 60 and 120 per delivery");
  assert.deepEqual((await selected(modeActivityId)).activities.find(({ id }) => id === modeActivityId)
    .baseline.evidence.samples.map(({ value }) => value).sort((a, b) => a - b), [60, 120],
  "the mean retains both delivery samples separately");
  assert.equal(other.baseline.value, 600, "another talk does not enter COM317's delivery cohort");
  assert.equal(online.baseline.value, null, "the online action does not borrow in-person attendance");
  assert.equal(resultOf(initial, preparedActivityId).effortHours, 2.5,
    "prepared COM317 excludes shared preparation from effort");
  assert.equal(resultOf(initial, newActivityId).effortHours, 4,
    "new COM317 charges preparation once and both deliveries");
  assert.equal(resultOf(initial, newActivityId).perHour, 45,
    "initial comparison uses 180 attendees over four hours");

  const beforeCorrection = await runMeasurements({ action: "get-observation", id: "com317-attendance-b" }, reader);
  await runMeasurements({ action: "correct", operationId: `f8-correct-${randomUUID()}`,
    expectedConfigRevision: config.configRevision, observationId: "com317-attendance-b",
    expectedRevision: beforeCorrection.observation.revision, value: 115,
    provenance: { source: "owner", reference: "phase8-com317-correction" } });

  const stale = await handler(event({ ...queryFor(modeActivityId), evidenceCursor: initial.forecastEvidenceCursor }));
  assert.equal(stale.statusCode, 409);
  assert.deepEqual(Object.keys(JSON.parse(stale.body)), ["error"]);
  const corrected = await summary();
  assert.notEqual(corrected.versions.dataRevision, initial.versions.dataRevision);
  assert.equal(resultOf(corrected, modeActivityId).value, 87.5);
  assert.equal(resultOf(corrected, newActivityId).value, 175);
  assert.equal(activityOf(corrected, preparedActivityId).baseline.value, 175,
    "corrected COM317 prepared total is 60 + 115");
  assert.equal(activityOf(corrected, newActivityId).baseline.value, 175,
    "corrected COM317 new total is 60 + 115");
  assert.equal(activityOf(corrected, modeActivityId).baseline.value, 87.5,
    "corrected COM317 mode mean is (60 + 115) / 2");
  assert.equal(resultOf(corrected, newActivityId).perHour, 43.75,
    "correction reaches the comparison result without changing effort");
  const correctedMode = activityOf(await selected(modeActivityId), modeActivityId);
  assert.deepEqual(correctedMode.baseline.evidence.samples.map(({ value }) => value).sort((a, b) => a - b), [60, 115]);
  assert.equal(correctedMode.baseline.evidence.samples.find(({ contentId }) => contentId === deliveryB)
    .correction.value, 115, "selected evidence exposes the corrected delivery value");
  assert.equal(activityOf(corrected, otherActivityId).baseline.value, 600,
    "the correction does not change an unrelated talk");

  for (const observation of ["com317-attendance-a", "com317-attendance-b"]) {
    const current = await runMeasurements({ action: "get-observation", id: observation }, reader);
    await runMeasurements({ action: "retire", operationId: `f8-retire-${observation}-${randomUUID()}`,
      expectedConfigRevision: config.configRevision, observationId: observation,
      expectedRevision: current.observation.revision });
    if (observation === "com317-attendance-a") {
      const incomplete = await summary();
      const fixed = resultOf(incomplete, newActivityId);
      assert.equal(fixed.value, 115);
      assert.equal(fixed.quantityStatus, "partial");
      for (const rows of Object.values(incomplete.rankings)) {
        assert.equal(rows.find(ref => ref.resultId === fixed.resultId)?.rank, null);
      }
    }
  }
  const reportAfterRetire = await runMeasurements({ action: "get-report",
    scope: initialAttendance.report.scope, sliceKey: initialAttendance.report.sliceKey }, reader);
  const collective = attendanceReport([
    attendanceObservation("com317-attendance-collective", 175, [deliveryA, deliveryB]),
  ]);
  await runMeasurements({ action: "import", operationId: `f8-collective-${randomUUID()}`,
    expectedConfigRevision: config.configRevision,
    reports: [{ report: collective.report, expectedReportRevision: reportAfterRetire.report.revision }],
    observations: collective.observations });

  const collectiveFresh = activityOf(await selected(newActivityId), newActivityId);
  assert.equal(collectiveFresh.baseline.value, null,
    "a collective attendance total cannot become an individual delivery sample");
  assert.equal(collectiveFresh.baseline.sampleSize, 0);
  assert.equal(collectiveFresh.baseline.evidence.exclusions.filter(({ reason }) => reason === "collective-attendance").length, 2,
    "the collective observation is excluded for both selected deliveries");
  const collectiveMode = activityOf(await selected(modeActivityId), modeActivityId);
  assert.equal(collectiveMode.baseline.value, null,
    "a generic mode mean also rejects a collective observation");
  assert.equal(collectiveMode.baseline.sampleSize, 0);
  assert.equal(collectiveMode.baseline.evidence.exclusions.filter(({ reason }) => reason === "collective-attendance").length, 2);
});
