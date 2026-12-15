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
  assert.deepEqual({ views: articleFirst.totals.views, inbound: articleFirst.totals.inbound, clicks: articleFirst.totals.clicks },
    { views: 30, inbound: 7, clicks: 3 });
  assert.deepEqual({ value: articleFirst.totals.byLanguage.en.value, unit: articleFirst.totals.byLanguage.en.unit,
    status: articleFirst.totals.byLanguage.en.status }, { value: 30, unit: "views", status: "complete" });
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

test("History admits native observations and only the active GA4 observation population", options, async () => {
  assert.match(process.env.AUDIENCE_CATALOG_DATABASE ?? "", databasePattern);
  const { createCatalogDataApi, runCatalog } = await import("../../scripts/audience-catalog.mjs");
  const { runAudienceMeasurements } = await import("../../scripts/audience-measurements.mjs");
  const writer = await createCatalogDataApi();
  const reader = await createCatalogDataApi();
  const catalog = (command) => runCatalog(command, { dataApi: writer });
  const measure = (command) => runAudienceMeasurements(command, { dataApi: writer });
  await catalog({ action: "migrate" });
  await measure({ action: "migrate" });
  const previous = await catalog({ action: "status" });

  const nativeDirect = "history-native-direct";
  const nativeNested = "donde-aprendo-aws";
  const ga4Direct = "history-ga4-direct";
  const ga4Nested = "aws-for-engineers";
  const visitorsDirect = "history-visitors-direct";
  const visitorsNested = "robot-runner";
  const directorySource = "history-ga4-directory";
  const noConfigSource = "history-ga4-no-config";
  const collectorSource = "history-collector";
  const nativeSelector = { propertyId: "991000001", hostname: "native.example.test", timeZone: "UTC", recordedSince: "2026-01-01" };
  const ga4Selector = { propertyId: "991000002", hostname: "ga4.example.test", timeZone: "America/New_York", recordedSince: "2026-01-01" };
  const nestedGa4Selector = { propertyId: "991000003", hostname: "nested.example.test", timeZone: "America/New_York", recordedSince: "2026-01-01" };
  const visitorSelector = { propertyId: "991000004", hostname: "visitors.example.test", timeZone: "America/New_York", recordedSince: "2026-01-01" };
  const nestedVisitorSelector = { propertyId: "991000005", hostname: "nested-visitors.example.test", timeZone: "America/New_York", recordedSince: "2026-01-01" };
  const directorySelector = { id: directorySource, propertyId: "991000006", hostname: "directory.example.test", timeZone: "UTC", pathFilter: "/selected/*" };
  const configRevision = "c".repeat(40);
  const sourceRows = [
    [nativeDirect, nativeSelector], [nativeNested, nestedGa4Selector], [ga4Direct, ga4Selector], [ga4Nested, nestedGa4Selector],
    [visitorsDirect, visitorSelector], [visitorsNested, nestedVisitorSelector], [directorySource, directorySelector],
    [noConfigSource, nativeSelector], [collectorSource, {}]
  ];
  const configuration = {
    revision: configRevision,
    previousRevision: previous.configRevision,
    sources: sourceRows.map(([id, selected]) => ({ id, acquisition: "manual", language: "en", selector: selected })),
    references: {
      talks: [], deliveries: [], recordings: [], books: [], courses: [], effort: [], assumptions: [],
      activities: [{ id: `article:${nativeNested}:en`, type: "article", surface: nativeNested, language: "en", title: "Native history" }]
    },
    measurement: {
      schemaVersion: 15,
      definitionVersion: 1,
      selectors: {
        [nativeDirect]: { ga4: nativeSelector },
        [ga4Direct]: { ga4: ga4Selector },
        [visitorsDirect]: { ga4: visitorSelector },
        audienceHistory: {
          [nativeNested]: { ga4: nestedGa4Selector },
          [ga4Nested]: { ga4: nestedGa4Selector },
          [visitorsNested]: { ga4: nestedVisitorSelector }
        },
        directoryAnalytics: directorySelector
      }
    }
  };
  await catalog({ action: "config", operationId: `history-admission-config-${randomUUID()}`, expectedConfigRevision: previous.configRevision, artifact: configuration });

  const publicationIds = new Map([
    [nativeDirect, "history-native-direct-article"], [nativeNested, "history-native-nested-article"],
    [ga4Direct, "history-ga4-direct-article"], [ga4Nested, "history-ga4-nested-article"],
    [directorySource, "history-ga4-directory-article"], [noConfigSource, "history-ga4-no-config-article"],
    [collectorSource, "history-collector-article"]
  ]);
  for (const [surface, id] of publicationIds) {
    await catalog({ action: "add", operationId: `history-admission-publication-${id}`, publication: {
      id, providerId: id, sourceId: surface, title: id, language: "en", publishedAt: "2026-01-01",
      url: `https://${surface}.example.test/${id}`
    } });
  }
  await catalog({ action: "import", operationId: "history-admission-path", publications: [], publicationPaths: [{
    surfaceId: nativeNested, path: "/history-native-nested-article", publicationId: publicationIds.get(nativeNested), validStart: "2026-01-01", validEnd: "2027-01-01",
    provenance: { type: "owner-record", reference: "history-admission" }
  }] });

  const start = "2026-01-01";
  const end = "2026-02-01";
  const observation = ({ id, publicationId, value, source, provider = "owner", kind = "observation", selector, metric = "content-performance", unit = "article-views" }) => ({
    id, publicationId, metric, language: "en", basis: "period", value, unit, periodStart: start, periodEnd: "2026-01-31",
    observedAt: "2026-02-03T12:00:00Z", coverage: "complete", provenance: { source: provider, reference: id, ...(source ? { surface: source } : {}) }
  });
  const observationReport = ({ id, source, provider = "owner", kind = "observation", selector = { source: "owner", metric: "content-performance" }, observations }) => ({
    scope: { surfaceId: source, provider, kind, definitionVersion: 1, timeZone: selector.timeZone ?? "UTC", selector },
    sliceKey: id, start, end, status: "complete", observedAt: "2026-02-03T12:00:00Z", coverage: [{ start, end, status: "complete" }], rows: [], observations
  });
  const reportEntries = [];
  const add = (report) => reportEntries.push({ expectedReportRevision: null, report });
  add(observationReport({ id: "history-native-direct", source: nativeDirect, observations: [observation({ id: "native-direct-42", source: nativeDirect, publicationId: publicationIds.get(nativeDirect), value: 42 })] }));
  add(observationReport({ id: "history-native-nested", source: nativeNested, observations: [observation({ id: "native-nested-42", source: nativeNested, publicationId: publicationIds.get(nativeNested), value: 42 })] }));

  const compatible = (active) => ({ ...active, timeZone: "US/Eastern", recordedSince: "2025-01-01", historyRecordedSince: "2024-01-01" });
  const incompatible = (active) => ({ ...compatible(active), legacyScopeId: "inactive-population" });
  const mismatched = (active) => ({ ...compatible(active), propertyId: `${active.propertyId}9` });
  for (const [surface, active, prefix] of [[ga4Direct, ga4Selector, "direct"], [ga4Nested, nestedGa4Selector, "nested"]]) {
    const publicationId = publicationIds.get(surface);
    add(observationReport({ id: `history-${prefix}-observation`, source: surface, provider: "ga4", selector: compatible(active), observations: [observation({
      id: `${prefix}-ga4-observation-21`, source: surface, provider: "ga4", kind: "observation", publicationId, value: 21, selector: compatible(active)
    })] }));
    add(observationReport({ id: `history-${prefix}-article-reach`, source: surface, provider: "ga4", kind: "article-reach", selector: compatible(active), observations: [observation({
      id: `${prefix}-ga4-reach-22`, source: surface, provider: "ga4", kind: "article-reach", publicationId, value: 22, selector: compatible(active)
    })] }));
    add(observationReport({ id: `history-${prefix}-extra-filter`, source: surface, provider: "ga4", selector: incompatible(active), observations: [observation({
      id: `${prefix}-ga4-extra-filter-999`, source: surface, provider: "ga4", publicationId, value: 999
    })] }));
    add(observationReport({ id: `history-${prefix}-mismatch`, source: surface, provider: "ga4", selector: mismatched(active), observations: [observation({
      id: `${prefix}-ga4-mismatch-998`, source: surface, provider: "ga4", publicationId, value: 998
    })] }));
    for (const kind of ["observation", "article-reach"]) {
      const unsupported = observationReport({ id: `history-${prefix}-${kind}-unsupported`, source: surface, provider: "ga4", kind,
        selector: compatible(active), observations: [observation({ id: `${prefix}-${kind}-unsupported-995`, publicationId, value: 995 })] });
      unsupported.scope.definitionVersion = 2;
      add(unsupported);
    }
  }

  const visitorReport = ({ id, source, selector, value }) => observationReport({ id, source, provider: "ga4", kind: "visitors", selector, observations: [
    observation({ id: `${id}-new`, source, provider: "ga4", kind: "visitors", metric: "ga4-new", unit: "users", publicationId: null, value }),
    observation({ id: `${id}-returning`, source, provider: "ga4", kind: "visitors", metric: "ga4-returning", unit: "users", publicationId: null, value: value - 1 })
  ] });
  add(visitorReport({ id: "history-visitors-direct", source: visitorsDirect, selector: compatible(visitorSelector), value: 7 }));
  add(visitorReport({ id: "history-visitors-nested", source: visitorsNested, selector: compatible(nestedVisitorSelector), value: 8 }));
  add(observationReport({ id: "history-directory-extra", source: directorySource, provider: "ga4", kind: "article-reach", selector: {
    propertyId: directorySelector.propertyId, hostname: directorySelector.hostname, timeZone: directorySelector.timeZone
  }, observations: [observation({ id: "directory-extra-997", source: directorySource, provider: "ga4", kind: "article-reach", publicationId: publicationIds.get(directorySource), value: 997 })] }));
  add(observationReport({ id: "history-no-config", source: noConfigSource, provider: "ga4", selector: compatible(nativeSelector), observations: [observation({
    id: "no-config-996", source: noConfigSource, provider: "ga4", publicationId: publicationIds.get(noConfigSource), value: 996
  })] }));
  add(observationReport({ id: "history-collector", source: collectorSource, provider: "collector", kind: "article-reach", selector: {}, observations: [observation({
    id: "collector-44", source: collectorSource, provider: "collector", kind: "article-reach", publicationId: publicationIds.get(collectorSource), value: 44
  })] }));
  await measure({ action: "import", operationId: "history-admission-reports", expectedConfigRevision: configRevision, reports: reportEntries });

  const key = Buffer.alloc(32, 18);
  const history = createAudienceHistoryHandler({ dataApi: reader, cursorKey: key, now: () => new Date("2026-02-10T12:00:00Z") });
  const forecast = createAudienceForecastHandler({ dataApi: reader, cursorKey: key, now: () => new Date("2026-02-10T12:00:00Z") });
  const event = (query) => ({ queryStringParameters: Object.fromEntries(Object.entries(query).map(([name, value]) => [name, String(value)])),
    rawQueryString: new URLSearchParams(query).toString(), requestContext: { http: { method: "GET" } } });
  const get = async (handler, query) => {
    const response = await handler(event(query));
    assert.equal(response.statusCode, 200, response.body);
    return JSON.parse(response.body);
  };
  const range = { start, end: "2026-01-30", language: "all" };
  const initial = await get(history, range);
  const versions = initial.versions;
  const article = async (source, publicationId) => get(history, { ...range, ...versions, panel: "article", source, publicationId });
  const directNativeArticle = await article(nativeDirect, publicationIds.get(nativeDirect));
  const nestedNativeArticle = await article(nativeNested, publicationIds.get(nativeNested));
  assert.deepEqual(directNativeArticle.observations.map(({ id }) => id), ["native-direct-42"]);
  assert.deepEqual(nestedNativeArticle.observations.map(({ id }) => id), ["native-nested-42"]);
  for (const [surface, prefix] of [[ga4Direct, "direct"], [ga4Nested, "nested"]]) {
    const rows = (await article(surface, publicationIds.get(surface))).observations;
    assert.deepEqual(rows.map(({ id }) => id).sort(), [`${prefix}-ga4-observation-21`, `${prefix}-ga4-reach-22`]);
    assert.equal(rows.some(({ id }) => /(?:extra-filter|mismatch)/u.test(id)), false, `${prefix} inactive GA4 observations stay out of History`);
  }
  assert.deepEqual((await article(collectorSource, publicationIds.get(collectorSource))).observations.map(({ id }) => id), ["collector-44"]);
  assert.deepEqual((await article(directorySource, publicationIds.get(directorySource))).observations, [], "full canonical matching rejects a direct candidate with an extra filter");
  assert.deepEqual((await article(noConfigSource, publicationIds.get(noConfigSource))).observations, [], "GA4 observation without configuration is rejected");

  const visitorGraph = initial.graph.nodes.filter(({ id }) => [visitorsDirect, visitorsNested].includes(id));
  assert.equal(visitorGraph.length, 2);
  assert.equal(visitorGraph.find(({ id }) => id === visitorsDirect).metrics.find(({ label }) => label === "ga4-new").value, 7);
  assert.equal(visitorGraph.find(({ id }) => id === visitorsNested).metrics.find(({ label }) => label === "ga4-new").value, 8);
  const summary = await get(forecast, { horizon: 30, surface: nativeNested, language: "en", metric: "reach", sort: "total" });
  const forecastDetail = await get(forecast, { horizon: 30, surface: nativeNested, language: "en", metric: "reach", sort: "total", ...summary.versions,
    activityId: `article:${nativeNested}:en` });
  assert.equal(forecastDetail.activities.find(({ id }) => id === `article:${nativeNested}:en`).baseline.value, 42,
    "Forecast uses the same native observation admitted by History");
});

test("GA4 acquisition preserves path origin through correction and language-filtered reads", options, async () => {
  assert.match(process.env.AUDIENCE_CATALOG_DATABASE ?? "", databasePattern);
  const catalogModule = await import("../../scripts/audience-catalog.mjs");
  const measurementsModule = await import("../../scripts/audience-measurements.mjs");
  const { acquireReport } = await import("../../infra/audience-measurement-acquisition.cjs");
  const writer = await catalogModule.createCatalogDataApi();
  const reader = await catalogModule.createCatalogDataApi();
  const catalog = (command, dataApi = writer) => catalogModule.runCatalog(command, { dataApi });
  const readMeasurement = (command) => measurementsModule.runAudienceMeasurements(command, { dataApi: reader });
  const captureNow = new Date("2026-02-04T12:00:00Z");
  const source = "donde-aprendo-aws";
  const selector = { propertyId: "424203315", hostname: "dondeaprendoaws.com", timeZone: "UTC", recordedSince: "2026-01-01" };
  const revision = "d".repeat(40);

  await catalog({ action: "migrate" });
  await measurementsModule.runAudienceMeasurements({ action: "migrate" }, { dataApi: writer });
  const previous = await catalog({ action: "status" });
  const configuration = {
    revision,
    previousRevision: previous.configRevision,
    sources: [{ id: source, acquisition: "manual", language: "en", selector }],
    references: {
      talks: [], deliveries: [], recordings: [], books: [], courses: [], effort: [], assumptions: [],
      activities: ["en", "es"].map((language) => ({ id: `article:${source}:${language}`, type: "article", surface: source,
        language, title: `Origin ${language}` }))
    },
    measurement: { schemaVersion: 15, definitionVersion: 1, selectors: { [source]: { ga4: selector } } }
  };
  await catalog({ action: "config", operationId: `origin-config-${randomUUID()}`, expectedConfigRevision: previous.configRevision,
    artifact: configuration });
  const publicationId = "origin-article";
  await catalog({ action: "add", operationId: `origin-add-${randomUUID()}`, publication: {
    id: publicationId, sourceId: source, providerId: publicationId, title: "Custom route article", language: "en",
    publishedAt: "2026-01-01", url: "https://dondeaprendoaws.com/custom-route", channel: "web"
  } });

  const amounts = { screenPageViews: 7, sessions: 3, eventCount: 2 };
  const captured = new Map();
  const providerFetch = async (_url, init) => {
    const request = JSON.parse(init.body);
    assert.equal(request.dimensions.some(({ name }) => name === "customEvent:content_language"), false,
      "Donde acquisition has no native language dimension");
    const metric = request.metrics[0].name;
    const dimensions = request.dimensions.map(({ name }) => name);
    const values = {
      date: "20260101", pagePath: "/custom-route", landingPage: "/custom-route", sessionSource: "google",
      sessionMedium: "organic", sessionCampaignName: "origin", linkDomain: "meetup.com"
    };
    return new Response(JSON.stringify({ dimensionHeaders: dimensions.map((name) => ({ name })),
      metricHeaders: [{ name: metric, type: "TYPE_INTEGER" }], metadata: { timeZone: "UTC" }, rowCount: 1,
      rows: [{ dimensionValues: dimensions.map((name) => ({ value: values[name] })), metricValues: [{ value: String(amounts[metric]) }] }] }),
    { status: 200, headers: { "content-type": "application/json" } });
  };
  const acquireOne = async (scope, sliceKey) => {
    const report = await acquireReport(scope, sliceKey, {
      env: {}, now: captureNow, readGoogleAccessToken: async () => "local-token", fetch: providerFetch
    });
    captured.set(scope.kind, report);
    return report;
  };
  const scopeFor = (kind) => ({ surfaceId: source, provider: "ga4", kind, definitionVersion: 1, timeZone: "UTC", selector });
  for (const kind of ["traffic", "inbound", "outbound"]) {
    await measurementsModule.runAudienceMeasurements({ action: "acquire", operationId: `origin-acquire-${kind}-${randomUUID()}`,
      expectedConfigRevision: revision, scope: scopeFor(kind), sliceKey: "2026-01" }, { dataApi: writer, acquireReport: acquireOne });
  }

  const reports = ["traffic", "inbound", "outbound"].map((kind) => {
    const report = captured.get(kind);
    assert.ok(report, `${kind} acquisition produced a report`);
    return { report: { ...report, qualifications: {
      instrumentation: [{ start: "2026-01-01", end: "2026-02-01", section: "/", exhaustive: true, reference: "origin-proof" }]
    } }, expectedReportRevision: 1 };
  });
  await measurementsModule.runAudienceMeasurements({ action: "import", operationId: `origin-import-${randomUUID()}`,
    expectedConfigRevision: revision, reports, publicationPaths: [{ surfaceId: source, path: "/custom-route", publicationId,
      validStart: "2026-01-01", validEnd: "2026-02-01", provenance: { type: "deployment-manifest", reference: "origin-proof" } }] },
  { dataApi: writer });

  const persisted = await Promise.all(["traffic", "inbound", "outbound"].map(async (kind) => {
    const result = await readMeasurement({ action: "get-report", scope: scopeFor(kind), sliceKey: "2026-01" });
    assert.equal(result.rows[0].language, "unassigned", `${kind} keeps the provider language value`);
    assert.equal(result.rows[0].languageBasis, "path", `${kind} keeps path origin after import`);
    return result.rows[0];
  }));
  assert.deepEqual(persisted.map((row) => row.views ?? row.sessions ?? row.clicks), [7, 3, 2]);

  const owner = (await catalog({ action: "get", id: publicationId })).publication;
  await catalog({ action: "edit", operationId: `origin-correct-${randomUUID()}`, id: publicationId,
    expectedRevision: owner.revision, changes: { language: "es" }, provenance: { source: "owner", reference: "origin-language" } });

  const history = createAudienceHistoryHandler({ dataApi: reader, cursorKey: Buffer.alloc(32, 29), now: () => new Date("2026-02-05T12:00:00Z") });
  const forecast = createAudienceForecastHandler({ dataApi: reader, cursorKey: Buffer.alloc(32, 29), now: () => new Date("2026-02-05T12:00:00Z") });
  const event = (query, forecastRequest = false) => ({ rawPath: forecastRequest ? "/api/audience/forecast" : "/api/audience",
    rawQueryString: new URLSearchParams(query).toString(),
    queryStringParameters: Object.fromEntries(Object.entries(query).map(([name, value]) => [name, String(value)])),
    requestContext: { http: { method: "GET" } } });
  const get = async (handler, query, forecastRequest = false) => {
    const response = await handler(event(query, forecastRequest));
    assert.equal(response.statusCode, 200, response.body);
    return JSON.parse(response.body);
  };
  const range = { start: "2026-01-01", end: "2026-01-30" };
  const languageRead = async (language) => {
    const summary = await get(history, { ...range, language });
    const article = await get(history, { ...range, language, ...summary.versions, panel: "article", source, publicationId });
    return { summary, article };
  };
  const all = await languageRead("all");
  const english = await languageRead("en");
  const spanish = await languageRead("es");
  assert.deepEqual([all.article.totals.views, all.article.totals.inbound, all.article.totals.clicks], [7, 3, 2]);
  assert.deepEqual([english.article.totals.views, english.article.totals.inbound, english.article.totals.clicks], [0, 0, 0]);
  assert.deepEqual([spanish.article.totals.views, spanish.article.totals.inbound, spanish.article.totals.clicks], [7, 3, 2]);
  assert.equal(spanish.article.series[0].language, "es");

  const cli = await readMeasurement({ action: "get-publication-history", publicationId, start: "2026-01-01", end: "2026-01-31" });
  assert.deepEqual(cli.rows.map(({ language, value, unit }) => ({ language, value, unit })), [{ language: "es", value: 7, unit: "views" }]);
  const forecastQuery = { horizon: 30, surface: source, language: "es", metric: "reach", sort: "total" };
  const forecastSummary = await get(forecast, forecastQuery, true);
  const forecastDetail = await get(forecast, { ...forecastQuery, ...forecastSummary.versions, activityId: `article:${source}:es` }, true);
  const baseline = forecastDetail.activities.find(({ id }) => id === `article:${source}:es`).baseline;
  assert.equal(baseline.value, 7);
  assert.equal(baseline.status, "complete");
  assert.equal(baseline.evidence.sampleSize, 1);
  const rate = baseline.evidence.outboundRates.find(({ destination }) => destination === "meetup");
  assert.deepEqual({ numerator: rate.numerator, denominator: rate.denominator }, { numerator: 2, denominator: 7 });
});
