import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

const enabled = process.env.RUN_AUDIENCE_MEASUREMENTS_ACCEPTANCE === "1";
const options = {
  skip: enabled ? false : "Set RUN_AUDIENCE_MEASUREMENTS_ACCEPTANCE=1 and use a disposable forecast database",
  timeout: 20 * 60 * 1000,
};
const databasePattern = /^audience_catalog_test_[a-z0-9_]+$/u;
const configRevision = "e".repeat(40);
const activityId = "article:personal-site:en";
const selector = { propertyId: "424203315", hostname: "guilleojeda.com", timeZone: "UTC", recordedSince: "2026-01-01" };

function scope(kind) {
  return { surfaceId: "personal-site", provider: "ga4", kind, definitionVersion: 1, timeZone: "UTC", selector };
}

function report(kind, sliceKey, rows, qualifications) {
  return {
    scope: scope(kind), sliceKey, start: "2026-01-01", end: "2027-04-01",
    observedAt: "2027-04-02T00:00:00.000Z",
    coverage: [{ start: "2026-01-01", end: "2027-04-01", status: "complete" }],
    qualifications: { instrumentation: qualifications }, rows,
  };
}

function event(query, method = "GET") {
  const rawQueryString = new URLSearchParams(query).toString();
  return { version: "2.0", routeKey: "$default", rawPath: "/api/audience/forecast", path: "/api/audience/forecast",
    rawQueryString, headers: { accept: "application/json" }, queryStringParameters: query,
    requestContext: { http: { method, path: "/api/audience/forecast", protocol: "HTTP/1.1" } } };
}

function body(response) {
  assert.equal(response.statusCode, 200, response.body);
  return JSON.parse(response.body);
}

function artifact() {
  return {
    revision: configRevision,
    previousRevision: null,
    sources: [{ id: "personal-site", acquisition: "manual", language: null, selector }],
    references: {
      talks: [], deliveries: [], recordings: [], books: [], courses: [], effort: [],
      activities: [{ id: activityId, type: "article", surface: "personal-site", language: "en", title: "Cohort regression" }],
      assumptions: [],
    },
    measurement: { schemaVersion: 15, definitionVersion: 1, selectors: { "personal-site": { ga4: selector } } },
  };
}

function trafficRows() {
  return [
    { date: "2026-01-01", language: "en", path: "/a", views: 1 },
    { date: "2026-01-10", language: "en", path: "/b", views: 10 },
  ];
}

function outboundRows() {
  return [
    { date: "2026-01-02", language: "en", path: "/a", destinationId: "robot-runner", clicks: 10 },
    { date: "2026-02-05", language: "en", path: "/a", destinationId: "robot-runner", clicks: 900 },
    ...Array.from({ length: 101 }, (_, index) => ({ date: "2026-01-15", language: "en", path: "/unowned",
      destinationId: `irrelevant-${index}`, clicks: 1 })),
  ];
}

function selectedQuery(horizon, articleBasis) {
  return { horizon: String(horizon), language: "en", metric: "reach", sort: "total", surface: "personal-site",
    ...(articleBasis ? { articleBasis } : {}) };
}

test("forecast cohorts keep own windows, route aliases and sparse destinations bounded", options, async () => {
  assert.match(process.env.AUDIENCE_CATALOG_DATABASE ?? "", databasePattern);
  const catalog = await import("../../scripts/audience-catalog.mjs");
  const measurements = await import("../../scripts/audience-measurements.mjs");
  const runCatalog = (command, api) => catalog.runCatalog(command, { dataApi: api });
  const runMeasurements = (command, api) => measurements.runAudienceMeasurements(command, { dataApi: api });
  const writer = await catalog.createCatalogDataApi(process.env);
  const reader = await catalog.createCatalogDataApi(process.env);
  await runCatalog({ action: "migrate" }, writer);
  await runMeasurements({ action: "migrate" }, writer);
  await runCatalog({ action: "config", operationId: `f6-regression-config-${randomUUID()}`, expectedConfigRevision: null,
    artifact: artifact() }, writer);
  const publicationIds = new Map();
  for (const publication of [
    { providerId: "regression-a", title: "A", sourceId: "personal-site", language: "en", publishedAt: "2026-01-01", url: "https://guilleojeda.com/a" },
    { providerId: "regression-b", title: "B", sourceId: "personal-site", language: "en", publishedAt: "2026-01-10", url: "https://guilleojeda.com/b" },
    { providerId: "regression-zero", title: "Zero", sourceId: "personal-site", language: "en", publishedAt: "2026-01-01", url: "https://guilleojeda.com/zero" },
  ]) {
    await runCatalog({ action: "add", operationId: `f6-regression-publication-${randomUUID()}`, publication }, writer);
    const saved = await runCatalog({ action: "get", sourceId: publication.sourceId, providerId: publication.providerId }, reader);
    publicationIds.set(publication.providerId, saved.publication.id);
  }
  const broad = [{ start: "2026-01-01", end: "2027-04-01", section: "/", reference: "regression-broad", exhaustive: true }];
  const paths = [
    { surfaceId: "personal-site", path: "/a", publicationId: publicationIds.get("regression-a"), validStart: "2026-01-01", validEnd: "2028-01-01" },
    { surfaceId: "personal-site", path: "/b", publicationId: publicationIds.get("regression-b"), validStart: "2026-01-10", validEnd: "2028-01-01" },
    { surfaceId: "personal-site", path: "/zero", publicationId: publicationIds.get("regression-zero"), validStart: "2026-01-01", validEnd: "2028-01-01" },
    { surfaceId: "personal-site", path: "/shadow-a", publicationId: publicationIds.get("regression-a"), validStart: "2026-01-01", validEnd: "2028-01-01" },
  ];
  const trafficReport = report("traffic", "cohort-regression-traffic", trafficRows(), broad);
  const outboundReport = report("outbound", "cohort-regression-outbound", outboundRows(), broad);
  const config = await runCatalog({ action: "status" }, reader);
  await runMeasurements({ action: "import", operationId: `f6-regression-import-${randomUUID()}`,
    expectedConfigRevision: config.configRevision, publicationPaths: paths,
    reports: [{ report: trafficReport, expectedReportRevision: null }, { report: outboundReport, expectedReportRevision: null }] }, writer);
  const forecast = await import(`../../infra/audience-sql-forecast.mjs?f6reg=${Date.now()}`);
  const cohortRows = [];
  const baseReader = reader;
  const dataApi = async (operation, input, sdkOptions) => {
    const result = await baseReader(operation, input, sdkOptions);
    if (operation === "ExecuteStatement" && input?.sql?.includes("outbound_grouped")) cohortRows.push(result.records?.length ?? 0);
    return result;
  };
  const handler = forecast.createAudienceForecastHandler({ dataApi, now: () => new Date("2027-04-01T12:00:00.000Z") });
  async function selected(horizon, articleBasis) {
    const query = selectedQuery(horizon, articleBasis);
    const summary = body(await handler(event(query)));
    return body(await handler(event({ ...query, activityId, configRevision: summary.versions.configRevision,
      dataRevision: String(summary.versions.dataRevision), calculationVersion: String(summary.versions.calculationVersion) })));
  }
  function selectedActivity(result) {
    const value = result.activities.find((item) => item.id === activityId);
    assert.ok(value);
    return value;
  }
  for (const [horizon, expected] of [[30, { numerator: 10, denominator: 11, value: 10 / 11 }], [365, { numerator: 910, denominator: 11, value: 910 / 11 }]]) {
    const activity = selectedActivity(await selected(horizon));
    const rate = activity.baseline.evidence.outboundRates.find(({ destination }) => destination === "robot-runner");
    assert.deepEqual({ numerator: rate?.numerator, denominator: rate?.denominator, value: rate?.value }, expected,
      `the ${horizon}-day destination rate uses only facts inside each publication window`);
    assert.equal(activity.baseline.evidence.outboundRates.some(({ destination }) => destination.startsWith("irrelevant-")), false);
  }
  assert.ok(cohortRows.length > 0);
  assert.ok(Math.max(...cohortRows) <= 7, `cohort SQL rows stayed sparse: ${cohortRows.join(",")}`);

  const currentTraffic = await runMeasurements({ action: "get-report", scope: scope("traffic"), sliceKey: "cohort-regression-traffic" }, reader);
  const currentOutbound = await runMeasurements({ action: "get-report", scope: scope("outbound"), sliceKey: "cohort-regression-outbound" }, reader);
  const aliasPaths = [...paths, { surfaceId: "personal-site", path: "/partial-a", publicationId: publicationIds.get("regression-a"), validStart: "2026-01-01", validEnd: "2028-01-01" },
    { surfaceId: "personal-site", path: "/zero-shadow", publicationId: publicationIds.get("regression-zero"), validStart: "2026-01-01", validEnd: "2028-01-01" }];
  await runMeasurements({ action: "import", operationId: `f6-regression-alias-paths-${randomUUID()}`,
    expectedConfigRevision: config.configRevision, publicationPaths: aliasPaths,
    reports: [{ report: { ...currentTraffic.report, rows: currentTraffic.rows, coverage: currentTraffic.coverage }, expectedReportRevision: currentTraffic.report.revision },
      { report: { ...currentOutbound.report, rows: currentOutbound.rows, coverage: currentOutbound.coverage }, expectedReportRevision: currentOutbound.report.revision }] }, writer);
  const latestTraffic = await runMeasurements({ action: "get-report", scope: scope("traffic"), sliceKey: "cohort-regression-traffic" }, reader);
  const latestOutbound = await runMeasurements({ action: "get-report", scope: scope("outbound"), sliceKey: "cohort-regression-outbound" }, reader);
  const withdrawn = [{ start: "2026-01-01", end: "2027-04-01", section: "/", reference: "regression-broad-2", exhaustive: true },
    { start: "2026-01-01", end: "2027-04-01", paths: ["/partial-a", "/zero-shadow"], reference: "regression-negative", exhaustive: false }];
  await runMeasurements({ action: "replace-report", operationId: `f6-regression-alias-negative-${randomUUID()}`,
    expectedConfigRevision: config.configRevision, expectedReportRevision: latestTraffic.report.revision,
    report: { ...latestTraffic.report, rows: latestTraffic.rows, coverage: latestTraffic.coverage, qualifications: { instrumentation: withdrawn } } }, writer);
  await runMeasurements({ action: "replace-report", operationId: `f6-regression-outbound-restore-${randomUUID()}`,
    expectedConfigRevision: config.configRevision, expectedReportRevision: latestOutbound.report.revision,
    report: { ...latestOutbound.report, rows: latestOutbound.rows, coverage: latestOutbound.coverage, qualifications: { instrumentation: broad } } }, writer);
  for (const horizon of [30, 365]) {
    const activity = selectedActivity(await selected(horizon));
    assert.equal(activity.baseline.evidence.samples.some(({ publicationId }) => publicationId === publicationIds.get("regression-a")), false,
      `partial route alias excludes A from ${horizon}-day samples`);
    assert.ok(activity.baseline.evidence.exclusions.some(({ publicationId, reason }) => publicationId === publicationIds.get("regression-a") && /coverage|instrument/u.test(reason)));
    assert.equal(activity.baseline.evidence.samples.some(({ publicationId }) => publicationId === publicationIds.get("regression-zero")), false,
      `simultaneous alias prevents a ${horizon}-day confirmed zero`);
  }

  await testNativeObservationUniverse({ runCatalog, runMeasurements, reader, writer, handler, selectedActivity, activityId, publicationIds });
});

async function testNativeObservationUniverse({ runCatalog, runMeasurements, reader, writer, handler, selectedActivity, activityId, publicationIds }) {
  const nativePublication = { providerId: "regression-native", title: "Native observations", sourceId: "personal-site",
    language: "en", publishedAt: "2025-01-01", url: "https://guilleojeda.com/native" };
  await runCatalog({ action: "add", operationId: `f6-native-publication-${randomUUID()}`, publication: nativePublication }, writer);
  const nativeSaved = await runCatalog({ action: "get", sourceId: nativePublication.sourceId, providerId: nativePublication.providerId }, reader);
  publicationIds.set(nativePublication.providerId, nativeSaved.publication.id);
  const observationScope = { surfaceId: "personal-site", provider: "owner", kind: "observation", definitionVersion: 1,
    timeZone: "UTC", selector: { source: "owner", metric: "content-performance" } };
  const observations = [
    { id: "regression-native-valid-30", publicationId: nativeSaved.publication.id, metric: "content-performance", language: "en",
      unit: "article-views", value: 42, basis: "snapshot", periodStart: "2025-01-01", periodEnd: "2025-01-31",
      asOf: "2025-01-30T00:00:00.000Z", observedAt: "2025-02-02T00:00:00.000Z", coverage: "complete", provenance: { source: "owner", payload: "valid-30" },
      report: { scope: observationScope, sliceKey: "native-universe" } },
    { id: "regression-native-valid-365", publicationId: nativeSaved.publication.id, metric: "content-performance", language: "en",
      unit: "article-views", value: 420, basis: "snapshot", periodStart: "2025-01-01", periodEnd: "2026-01-01",
      asOf: "2026-01-01T00:00:00.000Z", observedAt: "2026-02-02T00:00:00.000Z", coverage: "complete", provenance: { source: "owner", payload: "valid-365" },
      report: { scope: observationScope, sliceKey: "native-universe" } },
    ...Array.from({ length: 105 }, (_, index) => ({ id: `regression-native-rejected-${index}`,
      publicationId: nativeSaved.publication.id, metric: "content-performance", language: "en", unit: "article-views", value: 99999,
      basis: "cumulative", periodStart: "2025-01-01", periodEnd: "2025-01-31", observedAt: "2026-02-04T00:00:00.000Z",
      asOf: new Date(Date.UTC(2025, 0, index + 1)).toISOString(), coverage: "complete", provenance: { source: "owner", payload: "x".repeat(900) },
      report: { scope: observationScope, sliceKey: "native-universe" } })),
  ];
  const status = await runCatalog({ action: "status" }, reader);
  await runMeasurements({ action: "import", operationId: `f6-native-universe-${randomUUID()}`, expectedConfigRevision: status.configRevision,
    reports: [{ report: { scope: observationScope, sliceKey: "native-universe", start: "2025-01-01", end: "2026-03-01",
      observedAt: "2026-02-05T00:00:00.000Z", coverage: [{ start: "2025-01-01", end: "2026-03-01", status: "complete" }], rows: [] }, expectedReportRevision: null }], observations }, writer);
  for (const horizon of [30, 365]) for (const articleBasis of ["strict", "estimated"]) {
    const query = selectedQuery(horizon, articleBasis);
    const summary = body(await handler(event(query)));
    const summaryActivity = summary.activities.find((item) => item.id === activityId);
    assert.equal(Object.hasOwn(summaryActivity.baseline.evidence, "exclusions"), false, "compact summary omits native detail arrays");
    const versions = Object.fromEntries(Object.entries(summary.versions).map(([key, value]) => [key, String(value)]));
    let page = body(await handler(event({ ...query, activityId, ...versions })));
    const all = [];
    while (true) {
      const evidence = selectedActivity(page).baseline.evidence;
      all.push(...evidence.exclusions);
      const cursor = evidence.evidencePage.nextCursor;
      if (!cursor) break;
      page = body(await handler(event({ ...query, activityId, evidenceCursor: cursor })));
    }
    const native = all.filter(({ publicationId }) => publicationId === nativeSaved.publication.id);
    assert.equal(native.length, 106, `${articleBasis}/${horizon} preserves every rejected native observation and age mismatch`);
    assert.equal(native.filter(({ reason }) => reason === "cumulative-counter-not-age-aligned").length, 105,
      "all cumulative observations remain visible");
    assert.equal(new Set(native.map(({ observationId }) => observationId).filter(Boolean)).size, 106, "native observations are not duplicated across pages");
    assert.equal(selectedActivity(page).baseline.evidence.exclusionTotal, all.length, "final page retains full exclusion total");
    const sample = selectedActivity(body(await handler(event({ ...query, activityId, ...versions })))).baseline.evidence.samples
      .find(({ publicationId }) => publicationId === nativeSaved.publication.id);
    assert.equal(sample?.value, horizon === 30 ? 42 : 420, `${articleBasis}/${horizon} keeps the valid native sample`);
  }
}
