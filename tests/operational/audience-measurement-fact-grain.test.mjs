import assert from "node:assert/strict";
import test from "node:test";
import { createAudienceHistoryHandler } from "../../infra/audience-sql-history.mjs";
import { createCatalogDataApi, runCatalog } from "../../scripts/audience-catalog.mjs";
import { runAudienceMeasurements } from "../../scripts/audience-measurements.mjs";

const enabled = process.env.RUN_AUDIENCE_MEASUREMENTS_ACCEPTANCE === "1";
const source = "fact-grain-site";
const configRevision = "a".repeat(40);
const baseScope = (kind, unit = "literal") => ({ surfaceId: source, provider: "ga4", kind, definitionVersion: 1, timeZone: "UTC", selector: { fixture: `fact-grain:${unit}` } });
const report = (scope, sliceKey, rows, qualifications) => ({
  scope, sliceKey, start: "2026-01-01", end: "2026-01-02", observedAt: "2026-02-01T00:00:00Z",
  coverage: [{ start: "2026-01-01", end: "2026-01-02", status: "complete" }], rows,
  ...(qualifications === undefined ? {} : { qualifications }),
});

function rowsFor(kind, pathValues, peerValues = []) {
  return pathValues.map(([path, value], index) => ({ date: "2026-01-01", path, language: "en", languageBasis: "native",
    ...(kind === "inbound" ? { sourceId: peerValues[index] ?? null, medium: null, campaign: null, sessions: value } :
      kind === "outbound" ? { destinationId: peerValues[index] ?? null, clicks: value } : { views: value }) }));
}

function days(start, end) {
  const result = [];
  for (let day = start; day < end; day = new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10)) result.push(day);
  return result;
}

function forecastEvent(query) {
  const rawQueryString = new URLSearchParams(query).toString();
  return { version: "2.0", routeKey: "$default", rawPath: "/api/audience/forecast", path: "/api/audience/forecast", rawQueryString,
    headers: { accept: "application/json" }, queryStringParameters: query,
    requestContext: { http: { method: "GET", path: "/api/audience/forecast", protocol: "HTTP/1.1" } } };
}

function historyEvent(query) {
  const rawQueryString = new URLSearchParams(query).toString();
  return { version: "2.0", routeKey: "$default", rawPath: "/api/audience", path: "/api/audience", rawQueryString,
    headers: { accept: "application/json" }, queryStringParameters: query,
    requestContext: { http: { method: "GET", path: "/api/audience", protocol: "HTTP/1.1" } } };
}

test("daily fact storage keeps literal path grains, rejects exact duplicates, and merges provider qualifications", { skip: !enabled, timeout: 600000 }, async () => {
  assert.match(process.env.AUDIENCE_CATALOG_DATABASE ?? "", /^audience_catalog_test_/u, "only a disposable catalog database may run this acceptance");
  const dataApi = await createCatalogDataApi();
  const readApi = await createCatalogDataApi();
  const run = (command, api = dataApi) => runAudienceMeasurements(command, { dataApi: api });
  const catalog = (command) => runCatalog(command, { dataApi });
  await catalog({ action: "migrate" });
  await run({ action: "migrate" });
  await catalog({ action: "config", operationId: "fact-grain-config", expectedConfigRevision: null, artifact: {
    revision: configRevision, previousRevision: null, sources: [{ id: source, acquisition: "manual", language: "en",
      selector: { propertyId: "fact-grain-property", hostname: "fact-grain.example", timeZone: "UTC", recordedSince: "2026-01-01" } }],
    references: { talks: [], deliveries: [], recordings: [], books: [], courses: [],
      activities: [{ id: "article:fact-grain-site:en", type: "article", surface: source, language: "en", title: "Fact grain article" }],
      assumptions: [], effort: [] },
  } });

  for (const kind of ["traffic", "inbound", "outbound"]) {
    const scope = baseScope(kind);
    const metric = kind === "traffic" ? "views" : kind === "inbound" ? "sessions" : "clicks";
    const rows = rowsFor(kind, [["/article/", 3], ["/article", 7]]);
    await run({ action: "replace-report", operationId: `fact-grain-${kind}`, expectedConfigRevision: configRevision,
      expectedReportRevision: null, report: report(scope, "literal", rows) });
    const saved = await run({ action: "get-report", scope, sliceKey: "literal" }, readApi);
    assert.deepEqual(saved.rows.map((row) => [row.path, row[metric]]), [["/article", 7], ["/article/", 3]], `${kind} preserves literal path facts`);
    assert.equal(saved.rows.reduce((sum, row) => sum + (row[metric] ?? 0), 0), 10, `${kind} keeps the combined total`);

    const nullRows = rowsFor(kind, [["/unknown/", null], ["/unknown", 7]]);
    const nullScope = baseScope(kind, "null-and-known");
    await run({ action: "replace-report", operationId: `fact-grain-null-${kind}`, expectedConfigRevision: configRevision,
      expectedReportRevision: null, report: report(nullScope, "null-and-known", nullRows) });
    const savedNull = await run({ action: "get-report", scope: nullScope, sliceKey: "null-and-known" }, readApi);
    assert.deepEqual(savedNull.rows.map((row) => [row.path, row[metric]]), [["/unknown", 7], ["/unknown/", null]], `${kind} retains null and known grains`);

    if (kind === "inbound") {
      const peerScope = baseScope(kind, "peer-grain");
      await run({ action: "replace-report", operationId: "fact-grain-inbound-peer", expectedConfigRevision: configRevision,
        expectedReportRevision: null, report: report(peerScope, "peer-grain", [
          { date: "2026-01-01", path: "/article/", language: "en", languageBasis: "native", sourceId: "source-a", medium: "email", campaign: "spring", sessions: 3 },
          { date: "2026-01-01", path: "/article", language: "en", languageBasis: "native", sourceId: "source-b", medium: "social", campaign: "summer", sessions: 7 },
        ]) });
      const peer = await run({ action: "get-report", scope: peerScope, sliceKey: "peer-grain" }, readApi);
      assert.deepEqual(peer.rows.map((row) => [row.sourceId, row.medium, row.campaign, row.sessions]), [["source-b", "social", "summer", 7], ["source-a", "email", "spring", 3]], "inbound peer dimensions remain part of storage grain");
    }
    if (kind === "outbound") {
      const peerScope = baseScope(kind, "peer-grain");
      await run({ action: "replace-report", operationId: "fact-grain-outbound-peer", expectedConfigRevision: configRevision,
        expectedReportRevision: null, report: report(peerScope, "peer-grain", [
          { date: "2026-01-01", path: "/article/", language: "en", languageBasis: "native", destinationId: "surface-a", clicks: 3 },
          { date: "2026-01-01", path: "/article", language: "en", languageBasis: "native", destinationId: "surface-b", clicks: 7 },
        ]) });
      const peer = await run({ action: "get-report", scope: peerScope, sliceKey: "peer-grain" }, readApi);
      assert.deepEqual(peer.rows.map((row) => [row.destinationId, row.clicks]), [["surface-b", 7], ["surface-a", 3]], "outbound destination remains part of storage grain");
    }

    const duplicateRows = rowsFor(kind, [["/duplicate", 1], ["/duplicate", 1]], kind === "inbound" ? ["same", "same"] : kind === "outbound" ? ["same", "same"] : []);
    const duplicateScope = baseScope(kind, "duplicate");
    await assert.rejects(() => run({ action: "replace-report", operationId: `fact-grain-duplicate-${kind}`, expectedConfigRevision: configRevision,
      expectedReportRevision: null, report: report(duplicateScope, "duplicate", duplicateRows) }), (error) => error.code === "duplicate_measurement_grain");
    await assert.rejects(() => run({ action: "get-report", scope: duplicateScope, sliceKey: "duplicate" }, readApi), /report|missing|not found/iu);
  }

  const nullPathScope = baseScope("traffic", "null-path");
  const nullPath = await run({ action: "replace-report", operationId: "fact-grain-null-path", expectedConfigRevision: configRevision,
    expectedReportRevision: null, report: report(nullPathScope, "null-path", [
      { date: "2026-01-01", path: null, language: "en", languageBasis: "native", views: 5 },
      { date: "2026-01-01", path: "/", language: "en", languageBasis: "native", views: 7 },
    ]) });
  const nullPathRead = await run({ action: "get-report", scope: nullPathScope, sliceKey: "null-path" }, readApi);
  assert.deepEqual(nullPathRead.rows.map((row) => [row.path, row.views]), [["/", 7], [null, 5]], "NULL path remains a separate raw fact");
  const rootPathHistory = await run({ action: "get-publication-history", expectedDataRevision: nullPath.dataRevision, surfaceId: source, path: "/",
    start: "2026-01-01", end: "2026-01-02", limit: 20 }, readApi);
  assert.deepEqual(rootPathHistory.rows.map((row) => [row.path, row.value]), [["/", 7]], "NULL path does not become root ownership");

  const scope = baseScope("traffic", "qualification");
  const initialClaims = { instrumentation: [{ start: "2026-01-01", end: "2026-01-02", section: "/article", reference: "initial", exhaustive: true }] };
  const first = await run({ action: "replace-report", operationId: "fact-qualification-initial", expectedConfigRevision: configRevision,
    expectedReportRevision: null, report: report(scope, "qualification", rowsFor("traffic", [["/article", 1]]), initialClaims) });
  const warning = await run({ action: "replace-report", operationId: "fact-qualification-warning", expectedConfigRevision: configRevision,
    expectedReportRevision: first.report.revision, report: report(scope, "qualification", rowsFor("traffic", [["/article", 2]]), ["sampled"]) });
  const afterWarning = await run({ action: "get-report", scope, sliceKey: "qualification" }, readApi);
  assert.deepEqual(afterWarning.report.qualifications, { instrumentation: initialClaims.instrumentation, provider: ["sampled"] }, "provider warning does not erase instrumentation");
  const corrected = await run({ action: "replace-report", operationId: "fact-qualification-correction", expectedConfigRevision: configRevision,
    expectedReportRevision: warning.report.revision, report: report(scope, "qualification", rowsFor("traffic", [["/article", 3]]), {
      instrumentation: [{ start: "2026-01-01", end: "2026-01-02", section: "/article", reference: "corrected", exhaustive: false }],
    }) });
  const correctedRead = await run({ action: "get-report", scope, sliceKey: "qualification" }, readApi);
  assert.equal(correctedRead.report.qualifications.instrumentation[0].reference, "corrected");
  assert.deepEqual(correctedRead.report.qualifications.provider, ["sampled"], "object continuation preserves provider warning");
  const nextWarning = await run({ action: "replace-report", operationId: "fact-qualification-next-warning", expectedConfigRevision: configRevision,
    expectedReportRevision: corrected.report.revision, report: report(scope, "qualification", rowsFor("traffic", [["/article", 4]]), ["thresholding"]) });
  assert.deepEqual((await run({ action: "get-report", scope, sliceKey: "qualification" }, readApi)).report.qualifications,
    { instrumentation: correctedRead.report.qualifications.instrumentation, provider: ["thresholding"] }, "object to array continuation preserves both channels");
  const replay = await run({ action: "replace-report", operationId: "fact-qualification-next-warning", expectedConfigRevision: configRevision,
    expectedReportRevision: corrected.report.revision, report: report(scope, "qualification", rowsFor("traffic", [["/article", 4]]), ["thresholding"]) });
  assert.equal(replay.dataRevision, nextWarning.dataRevision, "qualification replay is idempotent");

  const history = await run({ action: "get-publication-history", expectedDataRevision: replay.dataRevision, surfaceId: source, path: "/article/",
    start: "2026-01-01", end: "2026-01-02", limit: 20 }, readApi);
  assert.equal(history.totalRows, 3, "history path lookup canonicalizes only ownership/filter comparison");
  assert.deepEqual(history.rows.map((row) => row.path), ["/article", "/article", "/article/"]);

  await catalog({ action: "add", operationId: "fact-grain-forecast-publication", publication: {
    sourceId: source, providerId: "fact-grain-article", title: "Fact grain article", language: "en",
    publishedAt: "2026-01-01", url: "https://fact-grain.example/forecast-article",
  } });
  const publication = (await catalog({ action: "get", sourceId: source, providerId: "fact-grain-article" }, readApi)).publication;
  assert.ok(publication.id, "forecast publication has a stable catalog identity");
  const forecastPath = "/forecast-article";
  await catalog({ action: "import", operationId: "fact-grain-forecast-route", publications: [], publicationPaths: [{
    surfaceId: source, path: forecastPath, publicationId: publication.id, validStart: "2026-01-01", validEnd: "2026-01-31",
    provenance: { type: "fact-grain-test", reference: "canonical-owner" },
  }] });

  const forecastScope = { surfaceId: source, provider: "ga4", kind: "traffic", definitionVersion: 1, timeZone: "UTC",
    selector: { propertyId: "fact-grain-property", hostname: "fact-grain.example", recordedSince: "2026-01-01" } };
  const forecastDays = days("2026-01-01", "2026-01-31");
  const forecastTrafficRows = forecastDays.flatMap((date) => [
    { date, path: `${forecastPath}/`, language: "en", languageBasis: "native", views: 3 },
    { date, path: forecastPath, language: "en", languageBasis: "native", views: 7 },
  ]);
  const forecastOutboundRows = forecastDays.map((date) => ({ date, path: `${forecastPath}/`, language: "en", languageBasis: "native", destinationId: "surface-b", clicks: 1 }));
  const forecastInboundRows = forecastDays.map((date) => ({ date, path: `${forecastPath}/`, language: "en", languageBasis: "native", sourceId: "surface-a", medium: "email", campaign: "fact-grain", sessions: 2 }));
  const forecastReport = (kind, sliceKey, rows, qualifications) => ({ scope: { ...forecastScope, kind }, sliceKey, start: "2026-01-01", end: "2026-01-31",
    observedAt: "2027-01-02T00:00:00Z", coverage: [{ start: "2026-01-01", end: "2026-01-31", status: "complete" }], rows,
    ...(qualifications === undefined ? {} : { qualifications }) });
  const forecastImport = await run({ action: "import", operationId: "fact-grain-forecast-reports", expectedConfigRevision: configRevision,
    reports: [
      { report: forecastReport("traffic", "forecast-traffic", forecastTrafficRows, { instrumentation: [{ start: "2026-01-01", end: "2026-01-31", section: "/", exhaustive: true }] }), expectedReportRevision: null },
      { report: forecastReport("outbound", "forecast-outbound", forecastOutboundRows, { instrumentation: [{ start: "2026-01-01", end: "2026-01-31", section: "/", exhaustive: true }] }), expectedReportRevision: null },
      { report: forecastReport("inbound", "forecast-inbound", forecastInboundRows), expectedReportRevision: null },
    ], observations: [], selections: [] });
  assert.ok(forecastImport.dataRevision > replay.dataRevision, "forecast report import advances the same catalog data revision");
  const forecastTraffic = await run({ action: "get-report", scope: forecastScope, sliceKey: "forecast-traffic" }, readApi);
  assert.equal(forecastTraffic.rows.filter((row) => row.date === "2026-01-01").reduce((sum, row) => sum + row.views, 0), 10, "raw aliases survive the forecast CLI roundtrip");
  const forecastOutbound = await run({ action: "get-report", scope: { ...forecastScope, kind: "outbound" }, sliceKey: "forecast-outbound" }, readApi);
  const forecastInbound = await run({ action: "get-report", scope: { ...forecastScope, kind: "inbound" }, sliceKey: "forecast-inbound" }, readApi);
  assert.deepEqual([forecastOutbound.rows[0].path, forecastOutbound.rows[0].clicks], [`${forecastPath}/`, 1], "outbound keeps its raw path through import");
  assert.deepEqual([forecastInbound.rows[0].path, forecastInbound.rows[0].sessions], [`${forecastPath}/`, 2], "inbound keeps its raw path through import");

  const publicationHistoryById = await run({ action: "get-publication-history", expectedDataRevision: forecastImport.dataRevision,
    publicationId: publication.id, start: "2026-01-01", end: "2026-01-31", limit: 200 }, readApi);
  assert.equal(publicationHistoryById.totalRows, 60, "CLI publication detail includes both raw path facts for every day");
  assert.equal(publicationHistoryById.rows.reduce((sum, row) => sum + (row.value ?? 0), 0), 300, "CLI publication detail credits both raw aliases");
  assert.deepEqual(new Set(publicationHistoryById.rows.map((row) => row.path)), new Set([forecastPath, `${forecastPath}/`]));

  const historyHandler = createAudienceHistoryHandler({ dataApi: readApi, now: () => new Date("2027-02-01T12:00:00Z"), cursorKey: Buffer.alloc(32, 7) });
  const historySummaryResponse = await historyHandler(historyEvent({ start: "2026-01-01", end: "2026-01-30", language: "en" }));
  assert.equal(historySummaryResponse.statusCode, 200, `History summary must succeed: ${historySummaryResponse.body}`);
  const historySummary = JSON.parse(historySummaryResponse.body);
  const historyVersions = Object.fromEntries(["configRevision", "dataRevision", "calculationVersion"].map((key) => [key, String(historySummary.versions[key])]));
  const articleResponse = await historyHandler(historyEvent({ start: "2026-01-01", end: "2026-01-30", language: "en", panel: "article", source,
    publicationId: publication.id, ...historyVersions }));
  assert.equal(articleResponse.statusCode, 200, `History article detail must succeed: ${articleResponse.body}`);
  const articleDetail = JSON.parse(articleResponse.body);
  assert.equal(articleDetail.totals.views, 300, "History article detail credits raw aliases consistently");
  assert.equal(articleDetail.series.filter((row) => row.date === "2026-01-01").reduce((sum, row) => sum + (row.views ?? 0), 0), 10);

  await run({ action: "replace-report", operationId: "fact-grain-forecast-roundtrip", expectedConfigRevision: configRevision,
    expectedReportRevision: forecastTraffic.report.revision, report: { ...forecastTraffic.report, rows: forecastTraffic.rows, coverage: forecastTraffic.coverage } });
  const roundtrip = await run({ action: "get-report", scope: forecastScope, sliceKey: "forecast-traffic" }, readApi);
  assert.deepEqual(roundtrip.rows.filter((row) => row.date === "2026-01-01").map((row) => [row.path, row.views]), [[forecastPath, 7], [`${forecastPath}/`, 3]], "get-report to replace-report preserves raw fact identity");
  const forecastModule = await import(`../../infra/audience-sql-forecast.mjs?factGrain=${Date.now()}`);
  const handler = forecastModule.createAudienceForecastHandler({ dataApi: readApi, now: () => new Date("2027-02-01T12:00:00Z") });
  const response = await handler(forecastEvent({ horizon: "30", language: "en", metric: "reach", sort: "total", surface: source }));
  assert.equal(response.statusCode, 200, `forecast request should succeed: ${response.body}`);
  const forecastPayload = JSON.parse(response.body);
  const forecastActivity = forecastPayload.activities.find((item) => item.id === "article:fact-grain-site:en");
  assert.ok(forecastActivity, "forecast reads the configured article");
  assert.equal(forecastActivity.baseline.value, 300, "forecast credits both raw path aliases once per day");
  assert.equal(forecastActivity.baseline.evidence.sampleSize, 1, "forecast exposes one sample per article window");

  const nullTrafficRows = roundtrip.rows.map((row) => row.date === "2026-01-15" && row.path === forecastPath ? { ...row, views: null } : row);
  const nullReplacement = await run({ action: "replace-report", operationId: "fact-grain-forecast-null-cell", expectedConfigRevision: configRevision,
    expectedReportRevision: roundtrip.report.revision, report: { ...roundtrip.report, rows: nullTrafficRows, coverage: roundtrip.coverage } });
  const afterNull = await run({ action: "get-report", scope: forecastScope, sliceKey: "forecast-traffic" }, readApi);
  assert.equal(afterNull.rows.length, 60, "a null correction does not duplicate or drop raw facts");
  assert.deepEqual(afterNull.rows.filter((row) => row.date === "2026-01-15").map((row) => [row.path, row.views]), [[forecastPath, null], [`${forecastPath}/`, 3]]);
  assert.equal(afterNull.rows.reduce((sum, row) => sum + (row.views ?? 0), 0), 293, "known total excludes only the explicit null cell");
  assert.equal(afterNull.rows.filter((row) => row.views === null).length, 1, "the explicit null remains visible as partial evidence");

  const nullPublicationHistory = await run({ action: "get-publication-history", expectedDataRevision: nullReplacement.dataRevision,
    publicationId: publication.id, start: "2026-01-01", end: "2026-01-31", limit: 200 }, readApi);
  assert.equal(nullPublicationHistory.totalRows, 60);
  assert.equal(nullPublicationHistory.rows.reduce((sum, row) => sum + (row.value ?? 0), 0), 293, "CLI detail keeps the known total after a null correction");
  assert.equal(nullPublicationHistory.rows.filter((row) => row.value === null).length, 1, "CLI detail retains the null fact");

  const nullHistorySummaryResponse = await historyHandler(historyEvent({ start: "2026-01-01", end: "2026-01-30", language: "en" }));
  assert.equal(nullHistorySummaryResponse.statusCode, 200);
  const nullHistorySummary = JSON.parse(nullHistorySummaryResponse.body);
  const nullHistoryVersions = Object.fromEntries(["configRevision", "dataRevision", "calculationVersion"].map((key) => [key, String(nullHistorySummary.versions[key])]));
  const nullArticleResponse = await historyHandler(historyEvent({ start: "2026-01-01", end: "2026-01-30", language: "en", panel: "article", source,
    publicationId: publication.id, ...nullHistoryVersions }));
  assert.equal(nullArticleResponse.statusCode, 200, `History article detail after null correction must succeed: ${nullArticleResponse.body}`);
  const nullArticle = JSON.parse(nullArticleResponse.body);
  assert.equal(nullArticle.totals.views, 293, "History detail preserves the known subtotal after a null correction");
  assert.equal(nullArticle.status.views, "partial", "the known subtotal does not certify a complete article window");
  const nullArticleTrafficSeries = nullArticle.series.filter((row) => (row.path === forecastPath || row.path === `${forecastPath}/`) &&
    Object.hasOwn(row, "views") && !Object.hasOwn(row, "clicks") && !Object.hasOwn(row, "inbound"));
  assert.equal(nullArticleTrafficSeries.reduce((sum, row) => sum + (row.views ?? 0), 0), 293, "History detail exposes the known total");
  assert.equal(nullArticleTrafficSeries.filter((row) => row.views === null).length, 1, "History detail retains explicit partial evidence");

  const afterNullForecastResponse = await handler(forecastEvent({ horizon: "30", language: "en", metric: "reach", sort: "total", surface: source }));
  assert.equal(afterNullForecastResponse.statusCode, 200, `forecast after null correction should succeed: ${afterNullForecastResponse.body}`);
  const afterNullForecast = JSON.parse(afterNullForecastResponse.body);
  const afterNullSummaryActivity = afterNullForecast.activities.find((item) => item.id === "article:fact-grain-site:en");
  assert.equal(afterNullSummaryActivity.baseline.value, null, "strict forecast does not turn an incomplete member into zero");
  assert.equal(afterNullSummaryActivity.baseline.evidence.sampleSize, 0, "strict forecast excludes the incomplete member");
  const afterNullVersions = Object.fromEntries(["configRevision", "dataRevision", "calculationVersion"].map((key) => [key, String(afterNullForecast.versions[key])]));
  const afterNullDetailedResponse = await handler(forecastEvent({ horizon: "30", language: "en", metric: "reach", sort: "total", surface: source,
    activityId: "article:fact-grain-site:en", ...afterNullVersions }));
  assert.equal(afterNullDetailedResponse.statusCode, 200, `detailed forecast after null correction should succeed: ${afterNullDetailedResponse.body}`);
  const afterNullDetailed = JSON.parse(afterNullDetailedResponse.body);
  const afterNullActivity = afterNullDetailed.activities.find((item) => item.id === "article:fact-grain-site:en");
  assert.ok(afterNullActivity.baseline.evidence.exclusions.some((item) => item.reason === "partial"), "strict forecast records the partial exclusion");
});
