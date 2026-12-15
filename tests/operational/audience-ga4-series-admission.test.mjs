import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createAudienceHistoryHandler } from "../../infra/audience-sql-history.mjs";
import { createAudienceForecastHandler } from "../../infra/audience-sql-forecast.mjs";

const enabled = process.env.RUN_AUDIENCE_MEASUREMENTS_ACCEPTANCE === "1";
const options = {
  skip: enabled ? false : "Set RUN_AUDIENCE_MEASUREMENTS_ACCEPTANCE=1 and use a disposable PostgreSQL database",
  timeout: 20 * 60 * 1000,
};
const databasePattern = /^audience_catalog_test_[a-z0-9_]+$/u;
const configRevision = "f".repeat(40);
const source = "ga4-series-admission";
const selector = {
  propertyId: "999000111",
  hostname: "series.example.test",
  timeZone: "UTC",
  recordedSince: "2026-01-01",
};

function scope(kind = "traffic", selection = selector, extra = {}) {
  return { surfaceId: source, provider: "ga4", kind, definitionVersion: 1, timeZone: selection.timeZone ?? "UTC",
    selector: selection, ...extra };
}

function report(scopeValue, sliceKey, start, end, views = 1) {
  return {
    scope: scopeValue,
    sliceKey,
    start,
    end,
    observedAt: "2026-09-01T12:00:00Z",
    coverage: [{ start, end, status: "complete" }],
    rows: [{ date: start, language: "en", path: "/article", views }],
  };
}

function artifact() {
  return {
    revision: configRevision,
    previousRevision: null,
    sources: [{ id: source, acquisition: "manual", language: "en", selector }],
    references: { talks: [], deliveries: [], recordings: [], books: [], courses: [], effort: [], activities: [], assumptions: [] },
    measurement: { schemaVersion: 15, definitionVersion: 1, selectors: { [source]: { ga4: selector } } },
  };
}

test("GA4 daily series admission keeps independent units disjoint and atomic", options, async () => {
  assert.match(process.env.AUDIENCE_CATALOG_DATABASE ?? "", databasePattern);
  const catalog = await import("../../scripts/audience-catalog.mjs");
  const measurements = await import("../../scripts/audience-measurements.mjs");
  const runCatalog = (command, api) => catalog.runCatalog(command, { dataApi: api });
  const runMeasurements = (command, api) => measurements.runAudienceMeasurements(command, { dataApi: api });
  const writer = await catalog.createCatalogDataApi(process.env);
  const reader = await catalog.createCatalogDataApi(process.env);
  await runCatalog({ action: "migrate" }, writer);
  await runMeasurements({ action: "migrate" }, writer);
  await runCatalog({ action: "config", operationId: `series-config-${randomUUID()}`, expectedConfigRevision: null,
    artifact: artifact() }, writer);
  const state = await runCatalog({ action: "status" }, reader);
  const write = (command) => runMeasurements({ expectedConfigRevision: state.configRevision, ...command }, writer);
  const rejectWithoutWrites = async (command) => {
    const before = await runMeasurements({ action: "status" }, reader);
    await assert.rejects(() => write(command), (error) => error.code === "report_interval_overlap");
    assert.deepEqual(await runMeasurements({ action: "status" }, reader), before, "a rejected report must not change state, facts or attempts");
    const receipt = await reader("ExecuteStatement", { sql: "SELECT count(*) FROM audience_catalog.operation_receipt WHERE operation_id = :operation_id",
      parameters: [{ name: "operation_id", value: { stringValue: command.operationId } }] });
    assert.equal(Number(receipt.records[0][0].longValue ?? receipt.records[0][0].stringValue), 0, "a rejected operation must not save a success receipt");
  };

  const first = report(scope(), "jan", "2026-01-01", "2026-02-01", 11);
  const firstResult = await write({ action: "replace-report", operationId: `series-first-${randomUUID()}`,
    expectedReportRevision: null, report: first });
  assert.equal(firstResult.report.revision, 1);

  const extended = report(scope(), "jan", "2026-01-01", "2026-03-01", 22);
  const extendedResult = await write({ action: "replace-report", operationId: `series-extension-${randomUUID()}`,
    expectedReportRevision: firstResult.report.revision, report: extended });
  assert.equal(extendedResult.report.revision, 2, "the same scope and slice remains replaceable");
  assert.equal(extendedResult.report.start, "2026-01-01");
  assert.equal(extendedResult.report.end, "2026-03-01");

  const overlap = report(scope(), "shifted", "2026-02-15", "2026-03-15", 100);
  await rejectWithoutWrites({ action: "replace-report", operationId: "series-overlap", expectedReportRevision: null, report: overlap });
  await rejectWithoutWrites({ action: "replace-report", operationId: "series-identical", expectedReportRevision: null,
    report: report(scope(), "identical", first.start, first.end, 100) });

  const adjacent = report(scope(), "march", "2026-03-01", "2026-04-01", 3);
  await write({ action: "replace-report", operationId: `series-adjacent-${randomUUID()}`,
    expectedReportRevision: null, report: adjacent });
  await rejectWithoutWrites({ action: "replace-report", operationId: "series-extension-conflict", expectedReportRevision: extendedResult.report.revision,
    report: { ...extended, end: "2026-03-15", coverage: [{ start: extended.start, end: "2026-03-15", status: "complete" }] } });
  await rejectWithoutWrites({ action: "replace-report", operationId: "series-disconnected-extension", expectedReportRevision: extendedResult.report.revision,
    report: report(scope(), "jan", "2026-04-01", "2026-05-01", 100) });
  const metadataSelector = { ...selector, recordedSince: "2025-01-01", historyRecordedSince: "2024-01-01",
    activationDate: "2025-12-01", historical: { startDate: "2024-01-01", endDate: "2024-02-01" }, backfillSince: "2023-01-01" };
  delete metadataSelector.timeZone;
  await rejectWithoutWrites({ action: "replace-report", operationId: "series-metadata-bypass", expectedReportRevision: null,
    report: report(scope("traffic", metadataSelector), "metadata-bypass", first.start, first.end, 100) });

  const differentSelector = { ...selector, pathFilter: "/other/*" };
  const filtered = report(scope("traffic", differentSelector), "filtered", "2026-02-15", "2026-03-15", 7);
  await write({ action: "replace-report", operationId: `series-filtered-${randomUUID()}`,
    expectedReportRevision: null, report: filtered });
  const stored = await runMeasurements({ action: "get-report", scope: filtered.scope, sliceKey: filtered.sliceKey }, reader);
  assert.deepEqual(stored.report.scope.selector, differentSelector, "a non-active selector remains auditable when stored");

  const capturedSelection = { ...selector, timeZone: "US/Eastern" };
  const capturedAlias = report(scope("traffic", capturedSelection, {
    timeZone: "US/Eastern",
    identity: "captured",
    capturedScopeId: "a".repeat(64),
  }), "captured-alias", "2026-04-01", "2026-05-01", 8);
  const capturedResult = await write({ action: "replace-report", operationId: `series-captured-${randomUUID()}`,
    expectedReportRevision: null, report: capturedAlias });
  const capturedRefresh = report(capturedAlias.scope, capturedAlias.sliceKey, "2026-04-01", "2026-06-01", 12);
  const refreshedCapturedResult = await write({ action: "replace-report", operationId: `series-captured-refresh-${randomUUID()}`,
    expectedReportRevision: capturedResult.report.revision, report: capturedRefresh });
  assert.equal(refreshedCapturedResult.report.revision, 2, "a captured scope refresh replaces the same monthly unit");
  let providerCalls = 0;
  const acquire = { action: "acquire", operationId: "series-captured-acquire", expectedConfigRevision: state.configRevision,
    scope: capturedAlias.scope, sliceKey: capturedAlias.sliceKey };
  const acquired = await measurements.runAudienceMeasurements(acquire, { dataApi: writer, acquireReport: async () => {
    providerCalls += 1; return { ...capturedRefresh, rows: [{ date: capturedRefresh.start, language: "en", path: "/article", views: 15 }] };
  } });
  const acquireReplay = await measurements.runAudienceMeasurements(acquire, { dataApi: writer, acquireReport: async () => { throw new Error("receipt replay must not reacquire"); } });
  assert.equal(providerCalls, 1); assert.equal(acquireReplay.dataRevision, acquired.dataRevision);
  const capturedStored = await runMeasurements({ action: "get-report", scope: capturedAlias.scope, sliceKey: capturedAlias.sliceKey }, reader);
  assert.equal(capturedStored.report.id, capturedResult.report.id); assert.equal(capturedStored.rows[0].views, 15);
  const timezoneAlias = report(scope("traffic", { ...selector, timeZone: "America/New_York" }, { timeZone: "America/New_York" }),
    "timezone-alias", "2026-04-01", "2026-05-01", 9);
  await rejectWithoutWrites({ action: "replace-report", operationId: "series-zone-alias", expectedReportRevision: null, report: timezoneAlias });

  const importedA = report(scope(), "import-a", "2026-05-01", "2026-06-01", 4);
  const importedB = report(scope(), "import-b", "2026-05-15", "2026-06-15", 5);
  await rejectWithoutWrites({ action: "import", operationId: "series-import-atomic",
    reports: [{ report: importedA, expectedReportRevision: null }, { report: importedB, expectedReportRevision: null }] });
  await assert.rejects(() => runMeasurements({ action: "get-report", scope: importedA.scope, sliceKey: importedA.sliceKey }, reader));
  const definitionScope = scope("traffic", selector, { definitionVersion: 2 });
  await write({ action: "replace-report", operationId: "series-definition-two", expectedReportRevision: null,
    report: report(definitionScope, "definition-two", first.start, first.end) });
  await rejectWithoutWrites({ action: "replace-report", operationId: "series-definition-two-overlap", expectedReportRevision: null,
    report: report(definitionScope, "definition-two-overlap", first.start, first.end) });
  for (const kind of ["sessions", "inbound", "outbound"]) {
    const kindReport = (sliceKey, start, end) => ({ ...report(scope(kind), sliceKey, start, end), rows: [kind === "sessions"
      ? { date: start, sessions: 3 } : kind === "inbound" ? { date: start, language: "en", path: "/article", sourceId: "personal-site", sessions: 3 }
        : { date: start, language: "en", path: "/article", destinationId: "personal-site", clicks: 3 }] });
    await write({ action: "replace-report", operationId: `series-kind-${kind}`, expectedReportRevision: null,
      report: kindReport(kind, "2026-06-01", "2026-07-01") });
    await rejectWithoutWrites({ action: "replace-report", operationId: `series-kind-overlap-${kind}`, expectedReportRevision: null,
      report: kindReport(`${kind}-overlap`, "2026-06-15", "2026-07-15") });
  }
  const beforeConcurrent = await runMeasurements({ action: "status" }, reader);
  const concurrentSelector = { ...selector, propertyId: "999000114" };
  const commands = ["c", "d"].map((letter) => ({ action: "replace-report", operationId: `series-concurrent-${letter}`,
    expectedConfigRevision: state.configRevision, expectedReportRevision: null,
    report: report(scope("traffic", concurrentSelector, { identity: "captured", capturedScopeId: letter.repeat(64) }),
      `concurrent-${letter}`, "2026-06-01", "2026-07-01") }));
  const concurrent = await Promise.allSettled(commands.map((command) => runMeasurements(command, writer)));
  assert.equal(concurrent.filter((result) => result.status === "fulfilled").length, 1);
  assert.equal(concurrent.find((result) => result.status === "rejected").reason.code, "report_interval_overlap");
  const afterConcurrent = await runMeasurements({ action: "status" }, reader);
  assert.equal(afterConcurrent.dataRevision, beforeConcurrent.dataRevision + 1);
  assert.equal(afterConcurrent.reports, beforeConcurrent.reports + 1);
});

test("active GA4 consumption shares one semantic population across History, pages and forecasts", options, async () => {
  const { createCatalogDataApi, runCatalog } = await import("../../scripts/audience-catalog.mjs");
  const { runAudienceMeasurements } = await import("../../scripts/audience-measurements.mjs");
  const writer = await createCatalogDataApi();
  const reader = await createCatalogDataApi();
  const catalog = (command) => runCatalog(command, { dataApi: writer });
  const measure = (command, acquireReport) => runAudienceMeasurements(command, { dataApi: writer, acquireReport });
  await catalog({ action: "migrate" });
  await measure({ action: "migrate" });
  const previous = await catalog({ action: "status" });
  const selected = { ...selector, propertyId: "999000112", timeZone: "America/New_York", recordedSince: "2026-01-01" };
  const configuration = artifact();
  configuration.revision = "e".repeat(40);
  configuration.previousRevision = previous.configRevision;
  configuration.sources[0].selector = selected;
  configuration.measurement.selectors[source].ga4 = selected;
  const activityId = `article:${source}:en`;
  configuration.references.activities = [{ id: activityId, type: "article", surface: source, language: "en", title: "Semantic series" }];
  await catalog({ action: "config", operationId: "semantic-config", expectedConfigRevision: previous.configRevision, artifact: configuration });
  await catalog({ action: "add", operationId: "semantic-publication", publication: { id: "semantic-article", sourceId: source,
    providerId: "semantic-article", title: "One population", language: "en", publishedAt: "2026-01-01", url: "https://series.example.test/article", channel: "web" } });
  await catalog({ action: "import", operationId: "semantic-route", publications: [], publicationPaths: [{ surfaceId: source,
    path: "/article", publicationId: "semantic-article", validStart: "2026-01-01", validEnd: "2027-01-01",
    provenance: { type: "owner-record", reference: "semantic-route" } }] });
  // Stored selection omits its redundant zone and retains older acquisition
  // dates. Neither changes the daily event population or the declared scope zone.
  const capturedSelector = { propertyId: selected.propertyId, hostname: selected.hostname, recordedSince: "2025-12-01",
    historyRecordedSince: "2025-11-01", activationDate: "2025-10-01", historical: { startDate: "2025-09-01", endDate: "2025-09-30" } };
  const make = (kind, extraSelector = {}, definitionVersion = 1) => ({ surfaceId: source, provider: "ga4", kind,
    definitionVersion, timeZone: "US/Eastern", selector: { ...capturedSelector, ...extraSelector } });
  const metricRow = (kind, date, amount) => kind === "traffic" ? { date, language: "en", languageBasis: "native", path: "/article", views: amount }
    : kind === "inbound" ? { date, language: "en", languageBasis: "native", path: "/article", sourceId: source, sessions: amount }
      : { date, language: "en", languageBasis: "native", path: "/article", destinationId: "personal-site", clicks: amount };
  const traffic = { ...report(make("traffic"), "semantic-traffic", "2026-01-01", "2026-03-01"),
    rows: [metricRow("traffic", "2026-01-01", 10), metricRow("traffic", "2026-01-02", 20)],
    qualifications: { instrumentation: [{ start: "2026-01-01", end: "2026-03-01", section: "/", exhaustive: true, reference: "semantic-proof" }] } };
  let current = await measure({ action: "replace-report", operationId: "semantic-traffic", expectedReportRevision: null, report: traffic });
  const activeReportIds = new Set([current.report.id]);
  for (const [kind, amount] of [["inbound", 7], ["outbound", 3]]) {
    const result = await measure({ action: "replace-report", operationId: `semantic-${kind}`, expectedReportRevision: null,
      report: { ...traffic, scope: make(kind), sliceKey: `semantic-${kind}`, rows: [metricRow(kind, "2026-01-01", amount)] } });
    activeReportIds.add(result.report.id);
  }
  for (const kind of ["traffic", "inbound", "outbound"]) {
    await measure({ action: "replace-report", operationId: `semantic-filtered-${kind}`, expectedReportRevision: null,
      report: { ...traffic, scope: make(kind, { pathFilter: "/different-population/*" }), sliceKey: `semantic-filtered-${kind}`,
        end: "2027-01-01", observedAt: "2027-02-01T12:00:00Z", coverage: [{ start: "2026-01-01", end: "2027-01-01", status: "complete" }],
        rows: [metricRow(kind, "2026-01-01", 999)] } });
  }
  for (const [suffix, otherScope] of [["legacy", make("traffic", { legacyScopeId: "unverified-legacy" })], ["definition", make("traffic", {}, 2)]]) {
    await measure({ action: "replace-report", operationId: `semantic-${suffix}`, expectedReportRevision: null,
      report: { ...traffic, scope: otherScope, sliceKey: `semantic-${suffix}`, rows: [metricRow("traffic", "2026-01-01", 888)] } });
  }
  await measure({ action: "replace-report", operationId: "semantic-other-provider", expectedReportRevision: null,
    report: { ...traffic, scope: { ...make("traffic"), provider: "owner", selector: selected }, sliceKey: "semantic-other-provider",
      rows: [metricRow("traffic", "2026-01-01", 333)] } });
  const key = Buffer.alloc(32, 8);
  const history = createAudienceHistoryHandler({ dataApi: reader, cursorKey: key, pageSize: 1 });
  const peer = createAudienceHistoryHandler({ dataApi: await createCatalogDataApi(), cursorKey: key, pageSize: 1 });
  const forecast = createAudienceForecastHandler({ dataApi: reader, cursorKey: key, now: () => new Date("2027-03-05T00:00:00Z") });
  const event = (query) => ({ queryStringParameters: Object.fromEntries(Object.entries(query).map(([name, value]) => [name, String(value)])),
    rawQueryString: new URLSearchParams(query).toString(), requestContext: { http: { method: "GET" } } });
  const get = async (handler, query, status = 200) => {
    const response = await handler(event(query)); assert.equal(response.statusCode, status, response.body); return JSON.parse(response.body);
  };
  const range = { start: "2026-01-01", end: "2026-01-30", language: "en" };
  const initial = await get(history, range);
  const selectedMetric = initial.graph.nodes.find((node) => node.id === source).metrics.find((metric) => metric.report === "traffic");
  assert.ok(selectedMetric, "History must admit the GA4 population configured through the accepted source-selector form");
  assert.equal(selectedMetric.value, 30, "summary excludes other filters, legacy definitions and unsupported versions");
  const surface = await get(history, { ...range, ...initial.versions, panel: "surface", source });
  assert.equal(surface.series.reduce((sum, day) => sum + (day.views ?? 0), 0), 30);
  const articleQuery = { ...range, ...initial.versions, panel: "article", source, publicationId: "semantic-article" };
  const articleFirst = await get(history, articleQuery);
  assert.deepEqual(articleFirst.totals, { views: 30, inbound: 7, clicks: 3, byLanguage: { en: 30 } });
  assert.equal(articleFirst.page.totalRows, 4);
  assert.equal(articleFirst.coverage.status, "complete");
  assert.ok(articleFirst.page.nextCursor);
  let page = articleFirst; const articleRows = [];
  while (true) {
    articleRows.push(...page.series);
    assert.ok(articleRows.length <= 4, "continuations must not repeat or append extra evidence");
    assert.equal(page.totals.views, 30);
    if (!page.page.nextCursor) break;
    page = await get(peer, { ...articleQuery, history: page.page.nextCursor });
  }
  assert.equal(articleRows.length, 4);
  assert.equal(new Set(articleRows.map((row) => `${row.reportId}:${row.rowId}`)).size, 4);
  assert.ok(articleRows.every((row) => activeReportIds.has(row.reportId)), "each displayed row retains the active report identity");
  assert.deepEqual(articleRows.filter((row) => Number.isFinite(row.views)).map((row) => row.views), [10, 20]);
  const reportQuery = { ...range, ...initial.versions, panel: "report", source, report: "traffic" };
  const reportFirst = await get(history, reportQuery);
  assert.equal(reportFirst.total, 30); assert.equal(reportFirst.page.totalRows, 2);
  const reportLast = await get(peer, { ...reportQuery, history: reportFirst.page.nextCursor });
  assert.equal(reportLast.total, 30); assert.equal(reportLast.page.nextCursor, null);
  assert.deepEqual([...reportFirst.rows, ...reportLast.rows].map((row) => row.views), [10, 20]);
  for (const horizon of [30, 365]) {
    const base = { horizon, surface: source, language: "en", metric: "reach", sort: "total" };
    const summary = await get(forecast, base);
    const result = await get(forecast, { ...base, ...summary.versions, activityId });
    const baseline = result.activities.find((activity) => activity.id === activityId).baseline;
    assert.equal(baseline.value, summary.activities.find((activity) => activity.id === activityId).baseline.value);
    assert.equal(baseline.value, horizon === 30 ? 30 : null, "filtered year coverage cannot complete the active population");
    if (horizon === 30) {
      assert.equal(baseline.evidence.sampleSize, 1);
      assert.equal(baseline.evidence.outboundRates.find((rate) => rate.destination === "personal-site").numerator, 3);
      const arrivals = baseline.evidence.arrivals.find((arrival) => arrival.destination === source);
      assert.equal(arrivals.value, 7, "arrival selection uses the same semantic filter");
      assert.equal(arrivals.coverage, "complete");
    } else {
      assert.equal(baseline.evidence.arrivals, undefined, "a filtered report cannot invent an eligible annual window");
    }
  }
  const raw = await measure({ action: "get-publication-history", publicationId: "semantic-article", start: range.start, end: "2026-01-31", limit: 100 });
  assert.ok(raw.rows.some((row) => row.value === 999), "raw CLI retains independently scoped evidence");
  assert.ok(new Set(raw.rows.map((row) => row.scopeId)).size >= 4);
  const replacement = { ...traffic, start: "2026-01-02", end: "2026-01-03", rows: [metricRow("traffic", "2026-01-02", 21)],
    coverage: [{ start: "2026-01-02", end: "2026-01-03", status: "complete" }] };
  const correction = { action: "replace-report", operationId: "semantic-correct", expectedReportRevision: current.report.revision, report: replacement };
  current = await measure(correction);
  const replay = await measure(correction);
  assert.equal(replay.dataRevision, current.dataRevision); assert.deepEqual(replay.receipt, current.receipt);
  const still = await measure({ action: "get-report", scope: traffic.scope, sliceKey: traffic.sliceKey });
  assert.deepEqual(still.rows.map((row) => row.views), [10, 21], "subinterval correction retains exterior facts");
  assert.equal(still.report.start, traffic.start); assert.equal(still.report.end, traffic.end);
  await get(peer, { ...articleQuery, history: articleFirst.page.nextCursor }, 409);
  await get(peer, { ...reportQuery, history: reportFirst.page.nextCursor }, 409);
  const reload = await get(history, range);
  assert.equal((await get(history, { ...range, ...reload.versions, panel: "article", source, publicationId: "semantic-article" })).totals.views, 31);
  const revised = await get(forecast, { horizon: 30, surface: source, language: "en", metric: "reach", sort: "total" });
  assert.equal(revised.activities.find((activity) => activity.id === activityId).baseline.value, 31);
});
