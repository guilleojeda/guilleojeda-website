import assert from "node:assert/strict";
import test from "node:test";
import { createCatalogDataApi, runCatalog } from "../../scripts/audience-catalog.mjs";
import { runAudienceMeasurements } from "../../scripts/audience-measurements.mjs";
import { createAudienceForecastHandler } from "../../infra/audience-sql-forecast.mjs";
import { createAudienceHistoryHandler } from "../../infra/audience-sql-history.mjs";

const enabled = process.env.RUN_AUDIENCE_MEASUREMENTS_ACCEPTANCE === "1";
const options = { skip: !enabled, timeout: 600000 };
const source = "personal-site";
const selector = { propertyId: "424203315", hostname: "guilleojeda.com", timeZone: "UTC", recordedSince: "2025-01-01" };
const configRevision = "d".repeat(40);
const activityId = "article:personal-site:en";
const trafficScope = { surfaceId: source, provider: "ga4", kind: "traffic", definitionVersion: 1, timeZone: "UTC", selector };

function event(query, path = "/api/audience/forecast") {
  const rawQueryString = new URLSearchParams(query).toString();
  return { version: "2.0", routeKey: "$default", rawPath: path, path, rawQueryString,
    queryStringParameters: query, requestContext: { http: { method: "GET", path, protocol: "HTTP/1.1" } } };
}

function report(scope, sliceKey, start, end, { status = "complete", coverage = [{ start, end, status }], rows = [], qualifications, observations } = {}) {
  return { scope, sliceKey, start, end, observedAt: "2026-03-01T12:00:00Z", status, coverage,
    ...(qualifications === undefined ? {} : { qualifications }), rows, ...(observations ? { observations } : {}) };
}

function broadQualifications() {
  return { instrumentation: [{ start: "2025-01-01", end: "2027-01-01", section: "/", reference: "interval-status", exhaustive: true }] };
}

async function receiptCount(dataApi, operationId) {
  const result = await dataApi("ExecuteStatement", { sql: "SELECT count(*) FROM audience_catalog.operation_receipt WHERE operation_id = :operation_id",
    parameters: [{ name: "operation_id", value: { stringValue: operationId } }] });
  const value = result.records?.[0]?.[0];
  return Number(value?.longValue ?? value?.stringValue ?? 0);
}

test("failed and unknown report tails preserve valid exterior evidence across readers and writers", options, async () => {
  const writer = await createCatalogDataApi();
  const reader = await createCatalogDataApi();
  const catalog = (command) => runCatalog(command, { dataApi: writer });
  const run = (command) => runAudienceMeasurements(command, { dataApi: writer });
  const get = (scope, sliceKey) => runAudienceMeasurements({ action: "get-report", scope, sliceKey }, { dataApi: reader });
  await catalog({ action: "migrate" });
  await run({ action: "migrate" });
  await catalog({ action: "config", operationId: "interval-status-config", expectedConfigRevision: null, artifact: {
    revision: configRevision, previousRevision: null,
    sources: [{ id: source, acquisition: "manual", language: "en", selector }],
    references: { talks: [], deliveries: [], recordings: [], books: [], courses: [], effort: [], assumptions: [],
      activities: [{ id: activityId, type: "article", surface: source, language: "en", title: "Interval status" }] },
    measurement: { schemaVersion: 15, definitionVersion: 1, selectors: { [source]: { ga4: selector } } },
  } });
  await catalog({ action: "add", operationId: "interval-status-publication", publication: { id: "interval-status-publication", sourceId: source,
    providerId: "interval-status-provider", title: "Interval status", language: "en", publishedAt: "2026-01-01", url: "https://guilleojeda.com/article", channel: "web" } });
  await catalog({ action: "import", operationId: "interval-status-route", publications: [], publicationPaths: [{ surfaceId: source,
    path: "/article", publicationId: "interval-status-publication", validStart: "2026-01-01", validEnd: "2027-01-01",
    provenance: { type: "owner-record", reference: "interval-status" } }] });

  const facts = [{ date: "2026-01-01", path: "/article", language: "en", languageBasis: "native", views: 30 }];
  const initialQualifications = { ...broadQualifications(), partialDays: ["2026-01-31", "2026-02-10"] };
  const initial = report(trafficScope, "interval-status-traffic", "2026-01-01", "2026-02-15",
    { qualifications: initialQualifications, rows: facts });
  const seeded = await run({ action: "replace-report", operationId: "interval-status-seed", expectedConfigRevision: configRevision,
    expectedReportRevision: null, report: initial });
  const forecast = createAudienceForecastHandler({ dataApi: reader, cursorKey: Buffer.alloc(32, 11), now: () => new Date("2026-03-05T00:00:00Z") });
  const history = createAudienceHistoryHandler({ dataApi: reader, cursorKey: Buffer.alloc(32, 11), now: () => new Date("2026-03-05T00:00:00Z") });
  const readForecast = async () => {
    const query = { horizon: "30", surface: source, language: "en", metric: "reach", sort: "total" };
    const response = await forecast({ queryStringParameters: query,
      rawQueryString: new URLSearchParams(query).toString(), requestContext: { http: { method: "GET" } } });
    assert.equal(response.statusCode, 200, response.body);
    const summary = JSON.parse(response.body);
    const versions = Object.fromEntries(Object.entries(summary.versions).map(([key, value]) => [key, String(value)]));
    const detailQuery = { ...query, activityId, ...versions };
    const detail = await forecast({ queryStringParameters: detailQuery,
      rawQueryString: new URLSearchParams(detailQuery).toString(), requestContext: { http: { method: "GET" } } });
    assert.equal(detail.statusCode, 200, detail.body);
    return JSON.parse(detail.body).activities.find((item) => item.id === activityId).baseline;
  };
  const readHistory = async () => {
    const response = await history({ queryStringParameters: { start: "2026-01-01", end: "2026-01-30", language: "en" },
      rawQueryString: "start=2026-01-01&end=2026-01-30&language=en", requestContext: { http: { method: "GET" } } });
    assert.equal(response.statusCode, 200, response.body);
    return JSON.parse(response.body);
  };
  const baselineForecast = await readForecast();
  assert.equal(baselineForecast.value, 30);
  assert.equal(baselineForecast.status, "complete");
  const beforeTail = await get(trafficScope, initial.sliceKey);
  assert.deepEqual(beforeTail.report.qualifications.partialDays, ["2026-01-31", "2026-02-10"]);
  const tailCommand = { action: "replace-report", operationId: "interval-status-failed-tail", expectedConfigRevision: configRevision,
    expectedReportRevision: seeded.report.revision, report: report(trafficScope, initial.sliceKey, "2026-01-31", "2026-02-01",
      { status: "failed", coverage: [{ start: "2026-01-31", end: "2026-02-01", status: "complete" }], qualifications: { partialDays: [] }, rows: [] }) };
  const failedTail = await run(tailCommand);
  const failedRead = await get(trafficScope, initial.sliceKey);
  assert.equal((await readForecast()).value, 30, "failed tail does not invalidate the closed first 30 days");
  assert.equal(failedRead.report.status, "partial");
  assert.deepEqual(failedRead.coverage, [
    { start: "2026-01-01", end: "2026-01-31", status: "complete" },
    { start: "2026-01-31", end: "2026-02-01", status: "failed" },
    { start: "2026-02-01", end: "2026-02-15", status: "complete" },
  ]);
  assert.deepEqual(failedRead.rows, facts, "failed tail retains exterior facts");
  assert.deepEqual(failedRead.report.qualifications.partialDays, ["2026-02-10"], "partial-day qualification outside the tail survives replacement");
  assert.equal((await readHistory()).graph.nodes.find((node) => node.id === source).metrics.find((metric) => metric.label === "traffic").value, 30);
  const failedReplay = await run(tailCommand);
  assert.deepEqual(failedReplay.receipt, failedTail.receipt, "same failed-tail replay returns its receipt");
  assert.equal(failedReplay.dataRevision, failedTail.dataRevision, "same failed-tail replay does not advance revision");

  const unknownCommand = { ...tailCommand, operationId: "interval-status-unknown-tail", expectedReportRevision: failedTail.report.revision,
    report: report(trafficScope, initial.sliceKey, "2026-01-31", "2026-02-01", { status: "unknown", coverage: [{ start: "2026-01-31", end: "2026-02-01", status: "complete" }], qualifications: {}, rows: [] }) };
  const unknownTail = await run(unknownCommand);
  const unknownRead = await get(trafficScope, initial.sliceKey);
  assert.equal(unknownRead.report.status, "partial");
  assert.equal(unknownRead.coverage.find((item) => item.start === "2026-01-31").status, "unknown");
  assert.equal((await readForecast()).value, 30, "unknown tail does not invalidate the closed first 30 days");
  assert.equal(unknownTail.report.revision, failedTail.report.revision + 1);

  const interiorCommand = { action: "replace-report", operationId: "interval-status-failed-interior", expectedConfigRevision: configRevision,
    expectedReportRevision: unknownTail.report.revision, report: report(trafficScope, initial.sliceKey, "2026-01-15", "2026-01-16",
      { status: "failed", coverage: [{ start: "2026-01-15", end: "2026-01-16", status: "complete" }], qualifications: {}, rows: [] }) };
  await run(interiorCommand);
  const interiorRead = await get(trafficScope, initial.sliceKey);
  assert.equal(interiorRead.rows[0].views, 30, "a failed interior patch retains known exterior quantity");
  assert.ok(interiorRead.coverage.some((item) => item.start === "2026-01-15" && item.status === "failed"));

  const failedScope = { ...trafficScope, selector: { ...selector, propertyId: "424203316" } };
  const failedUnit = await run({ action: "replace-report", operationId: "interval-status-whole-failed", expectedConfigRevision: configRevision,
    expectedReportRevision: null, report: report(failedScope, "whole-failed", "2026-01-01", "2026-02-01",
      { status: "failed", coverage: [{ start: "2026-01-01", end: "2026-02-01", status: "complete" }], rows: [{ date: "2026-01-01", path: "/article", language: "en", views: 99 }] }) });
  const failedUnitRead = await get(failedScope, "whole-failed");
  assert.equal(failedUnit.report.status, "failed");
  assert.equal(failedUnitRead.coverage[0].status, "failed");
  assert.equal(failedUnitRead.rows[0].views, 99, "failed units retain raw values for inspection");

  const partialScope = { ...trafficScope, selector: { ...selector, propertyId: "424203317" } };
  const partialUnit = await run({ action: "replace-report", operationId: "interval-status-partial-source", expectedConfigRevision: configRevision,
    expectedReportRevision: null, report: report(partialScope, "partial-source", "2026-01-01", "2026-02-01",
      { status: "partial", coverage: [{ start: "2026-01-01", end: "2026-02-01", status: "complete" }], rows: [] }) });
  const partialRead = await get(partialScope, "partial-source");
  assert.equal(partialUnit.report.status, "partial");
  assert.equal(partialRead.report.status, "partial", "partial source limits are not upgraded to complete");
  assert.equal(partialRead.coverage[0].status, "complete", "partial header preserves an explicitly complete coverage segment");

  const acquisitionScope = { surfaceId: source, provider: "owner", kind: "observation", definitionVersion: 1, timeZone: "UTC", selector: { source: "owner", metric: "acquisition" } };
  const acquired = (sliceKey, start, end, status = "complete") => report(acquisitionScope, sliceKey, start, end,
    { status, coverage: [{ start, end, status: "complete" }], rows: [] });
  const acquire = (command, downloaded) => runAudienceMeasurements(command, { dataApi: writer,
    acquireReport: async () => downloaded, now: () => new Date("2026-03-01T12:00:00Z") });
  const acquiredSeed = await acquire({ action: "acquire", operationId: "interval-status-acquire-seed", expectedConfigRevision: configRevision,
    scope: acquisitionScope, sliceKey: "acquisition" }, acquired("acquisition", "2026-01-01", "2026-02-01"));
  const acquiredTail = await acquire({ action: "acquire", operationId: "interval-status-acquire-failed-tail", expectedConfigRevision: configRevision,
    scope: acquisitionScope, sliceKey: "acquisition" }, acquired("acquisition", "2026-01-31", "2026-02-01", "failed"));
  const acquiredRead = await get(acquisitionScope, "acquisition");
  assert.equal(acquiredSeed.report.status, "complete");
  assert.equal(acquiredTail.report.status, "partial");
  assert.equal(acquiredRead.coverage.at(-1).status, "failed", "acquisition uses the same failed-tail interval contract");

  const observationScope = { surfaceId: source, provider: "owner", kind: "observation", definitionVersion: 1, timeZone: "UTC", selector: { source: "owner", metric: "content-performance" } };
  await catalog({ action: "add", operationId: "interval-status-native-publication", publication: { id: "interval-status-native-publication", sourceId: source,
    providerId: "interval-status-native", title: "Native interval status", language: "en", publishedAt: "2025-01-01", url: "https://guilleojeda.com/native", channel: "web" } });
  const nativeReport = report(observationScope, "native-observations", "2025-01-01", "2026-03-01", {
    coverage: [{ start: "2025-01-01", end: "2026-03-01", status: "complete" }], rows: [], observations: [
      { id: "interval-status-native-30", publicationId: "interval-status-native-publication", metric: "content-performance", language: "en", unit: "article-views", value: 42, basis: "snapshot", periodStart: "2025-01-01", periodEnd: "2025-01-31", observedAt: "2025-02-02T00:00:00Z", coverage: "complete", provenance: { source: "owner" } },
    ],
  });
  const nativeSeed = await run({ action: "replace-report", operationId: "interval-status-native-seed", expectedConfigRevision: configRevision,
    expectedReportRevision: null, report: nativeReport });
  const nativeTail = await run({ action: "replace-report", operationId: "interval-status-native-failed-tail", expectedConfigRevision: configRevision,
    expectedReportRevision: nativeSeed.report.revision, report: report(observationScope, "native-observations", "2025-02-01", "2026-01-01",
      { status: "failed", coverage: [{ start: "2025-02-01", end: "2026-01-01", status: "complete" }], rows: [], observations: [
        { id: "interval-status-native-failed", publicationId: "interval-status-native-publication", metric: "content-performance", language: "en", unit: "article-views", value: 999, basis: "snapshot", periodStart: "2025-02-01", periodEnd: "2026-01-01", observedAt: "2026-01-02T00:00:00Z", coverage: "complete", provenance: { source: "owner" } },
      ] }) });
  const nativeRead = await get(observationScope, "native-observations");
  assert.equal(nativeTail.report.status, "partial");
  assert.equal(nativeRead.observations.find((item) => item.id === "interval-status-native-30").coverage, "complete");
  assert.equal(nativeRead.observations.find((item) => item.id === "interval-status-native-failed").coverage, "unknown");
  assert.equal(nativeRead.observations.find((item) => item.id === "interval-status-native-failed").value, 999, "failed observation retains raw value");
  const nativeBaseline = await readForecast();
  assert.ok(nativeBaseline.evidence.samples.some((sample) => sample.publicationId === "interval-status-native-publication" && sample.value === 42),
    "retained complete native observation remains usable");

  const importedObservationScope = { ...observationScope, selector: { source: "owner", metric: "top-level" } };
  await run({ action: "import", operationId: "interval-status-top-level-observation", expectedConfigRevision: configRevision,
    reports: [{ expectedReportRevision: null, report: report(importedObservationScope, "top-level-failed", "2025-02-01", "2026-01-01",
      { status: "failed", coverage: [{ start: "2025-02-01", end: "2026-01-01", status: "complete" }], rows: [] }) }],
    observations: [{ id: "interval-status-top-level-failed", publicationId: "interval-status-native-publication", metric: "content-performance", language: "en", unit: "article-views", value: 77, periodStart: "2025-02-01", periodEnd: "2026-01-01", observedAt: "2026-01-02T00:00:00Z", coverage: "complete", provenance: { source: "owner" }, report: { scope: importedObservationScope, sliceKey: "top-level-failed" } }] });
  const topLevelRead = await get(importedObservationScope, "top-level-failed");
  assert.equal(topLevelRead.report.status, "failed");
  assert.equal(topLevelRead.observations[0].coverage, "unknown", "top-level imported observation cannot be promoted by final header state");

  const batchA = { ...observationScope, selector: { source: "owner", metric: "batch-a" } };
  const batchB = { ...observationScope, selector: { source: "owner", metric: "batch-b" } };
  const beforeBatch = await run({ action: "status" });
  const failedBatch = { action: "import", operationId: "interval-status-failed-batch", expectedConfigRevision: configRevision,
    reports: [
      { expectedReportRevision: null, report: report(batchA, "batch-a", "2027-01-01", "2027-02-01", { rows: [] }) },
      { expectedReportRevision: null, report: report(batchB, "batch-b", "2027-01-01", "2027-02-01", { rows: [] }) },
    ],
    observations: [{ id: "interval-status-invalid-batch-observation", metric: "content-performance", unit: "article-views", value: -1,
      periodStart: "2027-01-01", periodEnd: "2027-01-31", observedAt: "2027-02-01T00:00:00Z", report: { scope: batchA, sliceKey: "batch-a" } }] };
  await assert.rejects(() => run(failedBatch), (error) => error.code === "invalid_observation");
  assert.deepEqual(await run({ action: "status" }), beforeBatch, "a failed batch import rolls back every report and revision");
  assert.equal(await receiptCount(reader, failedBatch.operationId), 0, "a failed batch import has no receipt");
  await assert.rejects(() => get(batchA, "batch-a"), (error) => error.code === "report_not_found");
  await assert.rejects(() => get(batchB, "batch-b"), (error) => error.code === "report_not_found");
});

