import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { CALCULATION_VERSION, decodeCursor, encodeCursor } from "../../infra/audience-history-queries.mjs";

const enabled = process.env.RUN_AUDIENCE_MEASUREMENTS_ACCEPTANCE === "1";
const options = { skip: enabled ? false : "Set RUN_AUDIENCE_MEASUREMENTS_ACCEPTANCE=1 and use a disposable forecast database", timeout: 30 * 60 * 1000 };
const source = "donde-aprendo-aws";
const activityId = "article:" + source + ":es";
const selector = { propertyId: "424203315", hostname: "dondeaprendoaws.com", timeZone: "UTC", recordedSince: "2026-01-01" };
const range = { start: "2026-01-01", end: "2026-01-30" };

function scope(kind) { return { surfaceId: source, provider: "ga4", kind, definitionVersion: 1, timeZone: "UTC", selector }; }
function report(kind, sliceKey, rows) {
  return { scope: scope(kind), sliceKey, start: "2026-01-01", end: "2026-02-01", observedAt: "2026-02-04T12:00:00.000Z",
    status: "complete",
    coverage: [{ start: "2026-01-01", end: "2026-02-01", status: "complete" }],
    qualifications: { instrumentation: [{ start: "2026-01-01", end: "2026-02-01", section: "/", reference: "unassigned-quantity-test", exhaustive: true }] }, rows };
}
function event(query, isForecast = false) {
  return { rawPath: isForecast ? "/api/audience/forecast" : "/api/audience", rawQueryString: new URLSearchParams(query).toString(),
    queryStringParameters: query, requestContext: { http: { method: "GET" } } };
}
function parse(response, expected = 200) { assert.equal(response.statusCode, expected, response.body); return JSON.parse(response.body); }
function edgeObservation(graph, sourceId, destinationId, unit) {
  const edge = graph.edges.find(({ source, destination }) => source === sourceId && destination === destinationId);
  return edge?.observations?.find((observation) => unit === undefined || observation.unit === unit);
}

test("arrival evidence preserves destination context and admitted day gaps", async () => {
  const { readForecastArrivals } = await import("../../infra/audience-sql-forecast-arrivals.mjs");
  const activityId = "article:source-site:en";
  const activity = { id: activityId, type: "article", surface: "source-site", language: "en" };
  const configuration = { ga4Selections: {
    "source-site": { propertyId: "1", hostname: "source.example", timeZone: "America/Argentina/Cordoba", recordedSince: "2026-01-01" },
    "destination-site": { propertyId: "2", hostname: "destination.example", timeZone: "America/New_York", recordedSince: "2026-01-01" },
  } };
  const row = [activityId, "destination-site", "source-site", "en", 7, "complete", 5, 5, 0, 0, 1,
    "2026-02-01T00:00:00Z", "2026-01-01", "2026-01-05", 2, 0, false,
    "America/New_York", JSON.stringify(["legacy", "native", "path"]),
    JSON.stringify(["2026-01-01", "2026-01-02", "2026-01-04"])];
  const run = (wire) => readForecastArrivals({
    read: async () => [wire], table: (name) => `audience_catalog.${name}`,
    activities: [activity], configuration, horizon: 30,
    windows: [{ source: "source-site", language: "en", start: "2026-01-01", end: "2026-01-31" }],
  });
  const result = await run(row);
  const arrival = result.get(activityId).get("destination-site");
  assert.deepEqual({ value: arrival.value, status: arrival.status, coverage: arrival.coverage },
    { value: 7, status: "partial", coverage: "complete" });
  assert.equal(arrival.observedAt, "2026-02-01T00:00:00Z");
  assert.deepEqual({ timeZone: arrival.timeZone, windowTimeZone: arrival.windowTimeZone,
    languageRole: arrival.languageRole, languageBases: arrival.languageBases, languageBasis: arrival.languageBasis,
    population: arrival.population, period: arrival.period }, {
    timeZone: "America/New_York",
    windowTimeZone: "America/Cordoba",
    languageRole: "landing-content",
    languageBases: ["legacy", "native", "path"],
    languageBasis: "mixed",
    population: { kind: "destination-referral-sessions", source: "source-site", destination: "destination-site", referringArticle: "unidentified" },
    period: { intervals: [{ start: "2026-01-01", endExclusive: "2026-01-03" }, { start: "2026-01-04", endExclusive: "2026-01-05" }] },
  });
  const withoutObservation = (await run([...row.slice(0, 11), null, ...row.slice(12)])).get(activityId).get("destination-site");
  assert.equal(withoutObservation.observedAt, null);
  assert.equal(Object.hasOwn(withoutObservation, "observedAt"), true);
});

test("unassigned quantities remain unknown while explicit zeros stay comparable", options, async (t) => {
  assert.match(process.env.AUDIENCE_CATALOG_DATABASE || "", /^audience_catalog_test_[a-z0-9_]+$/u);
  const catalog = await import("../../scripts/audience-catalog.mjs");
  const measurements = await import("../../scripts/audience-measurements.mjs");
  const runCatalog = (command, api) => catalog.runCatalog(command, { dataApi: api });
  const runMeasurements = (command, api) => measurements.runAudienceMeasurements(command, { dataApi: api });
  const writer = await catalog.createCatalogDataApi(process.env);
  const reader = await catalog.createCatalogDataApi(process.env);
  await runCatalog({ action: "migrate" }, writer);
  await runMeasurements({ action: "migrate" }, writer);
  const revision = "f".repeat(40);
  await runCatalog({ action: "config", operationId: "unassigned-config-" + randomUUID(), expectedConfigRevision: null, artifact: {
    revision, previousRevision: null, sources: [{ id: source, acquisition: "manual", language: "es", selector }],
    references: { talks: [], deliveries: [], recordings: [], books: [], courses: [], effort: [], assumptions: [], activities: [{ id: activityId, type: "article", surface: source, language: "es", title: "Unassigned quantities" }] },
    measurement: { schemaVersion: 15, definitionVersion: 1, selectors: { [source]: { ga4: selector } } }
  } }, writer);
  const config = await runCatalog({ action: "status" }, reader);
  const ids = new Map();
  for (const providerId of ["native-unknown", "legacy-unknown", "mixed-known", "zero"]) {
    await runCatalog({ action: "add", operationId: "unassigned-add-" + providerId + "-" + randomUUID(), publication: {
      sourceId: source, providerId, title: providerId, language: "es", publishedAt: "2026-01-01", url: "https://dondeaprendoaws.com/" + providerId, channel: "web"
    } }, writer);
    ids.set(providerId, (await runCatalog({ action: "get", sourceId: source, providerId }, reader)).publication.id);
  }
  const paths = [...ids.entries()].map(([providerId, publicationId]) => ({ surfaceId: source, path: "/" + providerId, publicationId,
    validStart: "2026-01-01", validEnd: "2026-02-01", provenance: { type: "owner-record", reference: "unassigned-quantity-test" } }));
  const traffic = report("traffic", "unassigned-views", [
    { date: "2026-01-01", path: "/native-unknown", language: "unassigned", languageBasis: "native", views: 7 },
    { date: "2026-01-01", path: "/legacy-unknown", language: "unassigned", views: 7 },
    { date: "2026-01-01", path: "/mixed-known", language: "es", languageBasis: "native", views: 5 },
    { date: "2026-01-01", path: "/mixed-known", language: "unassigned", views: null },
    { date: "2026-01-02", path: "/mixed-known", language: "unassigned", views: 7 },
    { date: "2026-01-01", path: "/zero", language: "en", views: null }
  ]);
  const inbound = report("inbound", "unassigned-inbound", [
    { date: "2026-01-01", path: "/native-unknown", language: "unassigned", languageBasis: "native", sourceId: "robot-runner", sessions: 3 },
    { date: "2026-01-01", path: "/legacy-unknown", language: "unassigned", sourceId: "robot-runner", sessions: 3 },
    { date: "2026-01-01", path: "/mixed-known", language: "es", languageBasis: "native", sourceId: "robot-runner", sessions: 2 },
    { date: "2026-01-01", path: "/mixed-known", language: "unassigned", sourceId: "robot-runner", medium: "unknown-null", campaign: "unknown-null", sessions: null },
    { date: "2026-01-01", path: "/mixed-known", language: "unassigned", sourceId: "robot-runner", medium: "explicit-zero", campaign: "explicit-zero", sessions: 0 },
    { date: "2026-01-01", path: "/zero", language: "unassigned", sourceId: "robot-runner", medium: "unknown-null", campaign: "unknown-null", sessions: null },
    { date: "2026-01-01", path: "/zero", language: "unassigned", sourceId: "robot-runner", medium: "explicit-zero", campaign: "explicit-zero", sessions: 0 }
  ]);
  await runMeasurements({ action: "import", operationId: "unassigned-import-" + randomUUID(), expectedConfigRevision: config.configRevision, publicationPaths: paths,
    reports: [{ report: traffic, expectedReportRevision: null }, { report: inbound, expectedReportRevision: null }] }, writer);
  const historyModule = await import("../../infra/audience-sql-history.mjs");
  const forecastModule = await import("../../infra/audience-sql-forecast.mjs");
  const historyKey = Buffer.from("unassigned-history-key");
  const history = historyModule.createAudienceHistoryHandler({ dataApi: reader, pageSize: 1, cursorKey: historyKey });
  const forecast = forecastModule.createAudienceForecastHandler({ dataApi: reader, now: () => new Date("2026-02-05T12:00:00.000Z") });
  const readArticle = async (language, publicationId) => {
    const summary = parse(await history(event({ ...range, language })));
    const detail = parse(await history(event({ ...range, language, panel: "article", source, publicationId, ...summary.versions })));
    return { summary, detail };
  };
  const native = await readArticle("es", ids.get("native-unknown"));
  const legacy = await readArticle("es", ids.get("legacy-unknown"));
  const mixed = await readArticle("es", ids.get("mixed-known"));
  const zero = await readArticle("es", ids.get("zero"));
  const zeroAll = await readArticle("all", ids.get("zero"));
  const zeroEnglish = await readArticle("en", ids.get("zero"));
  assert.equal(native.detail.totals.views, null);
  assert.equal(native.detail.totals.inbound, null);
  assert.equal(native.detail.totals.byLanguage.unassigned.value, 7);
  assert.equal(legacy.detail.totals.views, null);
  assert.equal(legacy.detail.totals.byLanguage.unassigned.value, 7);
  assert.equal(mixed.detail.totals.views, 5);
  assert.equal(mixed.detail.totals.inbound, 2);
  assert.equal(mixed.detail.totals.byLanguage.unassigned.value, 7);
  assert.equal(zero.detail.totals.views, 0);
  assert.equal(zero.detail.totals.inbound, null);
  assert.equal(zeroAll.detail.totals.views, null);
  assert.equal(zeroEnglish.detail.totals.views, null);
  assert.equal(native.summary.versions.calculationVersion, CALCULATION_VERSION);
  const forecastQuery = { horizon: "30", surface: source, language: "es", metric: "reach", sort: "total", articleBasis: "strict" };
  const initialSummary = parse(await forecast(event(forecastQuery, true)));
  const initialDetail = parse(await forecast(event({ ...forecastQuery, activityId, ...initialSummary.versions }, true)));
  await t.test("same quantities survive surface series and connection grouping", async () => {
    const surfaceEs = parse(await history(event({ ...range, language: "es", panel: "surface", source, ...native.summary.versions })));
    const seriesEs = new Map(surfaceEs.series.map((row) => [row.date, row]));
    assert.deepEqual({ views: seriesEs.get("2026-01-01")?.views, status: seriesEs.get("2026-01-01")?.status.views }, { views: 5, status: "partial" });
    assert.deepEqual({ views: seriesEs.get("2026-01-02")?.views, status: seriesEs.get("2026-01-02")?.status.views }, { views: null, status: "unknown" });
    assert.deepEqual({ inbound: seriesEs.get("2026-01-01")?.inbound, status: seriesEs.get("2026-01-01")?.status.inbound }, { inbound: 2, status: "partial" });
    assert.deepEqual({ inbound: seriesEs.get("2026-01-02")?.inbound, status: seriesEs.get("2026-01-02")?.status.inbound }, { inbound: 0, status: "complete" });

    const surfaceAll = parse(await history(event({ ...range, language: "all", panel: "surface", source, ...native.summary.versions })));
    const seriesAll = new Map(surfaceAll.series.map((row) => [row.date, row]));
    assert.deepEqual({ views: seriesAll.get("2026-01-01")?.views, status: seriesAll.get("2026-01-01")?.status.views }, { views: 19, status: "partial" });
    assert.deepEqual({ views: seriesAll.get("2026-01-02")?.views, status: seriesAll.get("2026-01-02")?.status.views }, { views: 7, status: "complete" });
    const reportAll = parse(await history(event({ ...range, language: "all", panel: "report", source, report: "traffic", ...native.summary.versions })));
    assert.deepEqual({ total: reportAll.total, status: reportAll.status, measuredZero: reportAll.measuredZero }, { total: 26, status: "partial", measuredZero: false });
    assert.equal(seriesAll.get("2026-01-01")?.views + seriesAll.get("2026-01-02")?.views, reportAll.total,
      "the daily grouping composes to the same known subtotal without discarding the partial day");

    const connectionEs = parse(await history(event({ ...range, language: "es", panel: "connection", source: "robot-runner", destination: source, ...native.summary.versions })));
    assert.deepEqual({ value: connectionEs.observations?.[0]?.value, unit: connectionEs.observations?.[0]?.unit, status: connectionEs.observations?.[0]?.status }, { value: 2, unit: "sessions", status: "partial" });
    const connectionAll = parse(await history(event({ ...range, language: "all", panel: "connection", source: "robot-runner", destination: source, ...native.summary.versions })));
    assert.deepEqual({ value: connectionAll.observations?.[0]?.value, unit: connectionAll.observations?.[0]?.unit, status: connectionAll.observations?.[0]?.status }, { value: 8, unit: "sessions", status: "partial" });
  });
  const reportPanel = parse(await history(event({ ...range, language: "es", panel: "report", source, report: "traffic", ...native.summary.versions })));
  await t.test("report status counts unresolved language quantities outside displayed rows", async () => {
    assert.equal(reportPanel.total, 5);
    assert.equal(reportPanel.status, "partial", "known ES5 plus positive unassigned21 must remain partial in report detail");
    const enSummary = parse(await history(event({ ...range, language: "en" })));
    const enReport = parse(await history(event({ ...range, language: "en", panel: "report", source, report: "inbound", ...enSummary.versions })));
    assert.equal(enReport.total, null, "EN has no measured subtotal when only unassigned inbound quantities exist");
    assert.equal(enReport.status, "unknown", "unassigned inbound quantities prevent a false EN zero");
    assert.equal(enReport.measuredZero, false, "an unresolved EN quantity is not a measured zero");
  });
  const classificationInboundBaseline = await runMeasurements({ action: "get-report", scope: scope("inbound"), sliceKey: "unassigned-inbound" }, reader);
  await t.test("same-peer language classification keeps direct zeros unknown and healthy peers independent", async () => {
    const cases = [
      { name: "zero-only", known: 0, unassigned: 0, basis: "native" },
      { name: "zero-native", known: 0, unassigned: 7, basis: "native" },
      { name: "zero-legacy", known: 0, unassigned: 7, basis: null },
      { name: "positive-native", known: 3, unassigned: 7, basis: "native" },
      { name: "positive-legacy", known: 3, unassigned: 7, basis: null }
    ];
    try {
      for (const item of cases) {
        const current = await runMeasurements({ action: "get-report", scope: scope("inbound"), sliceKey: "unassigned-inbound" }, reader);
        const known = { date: "2026-01-01", path: "/mixed-known", language: "es", sourceId: "robot-runner", sessions: item.known };
        if (item.basis) known.languageBasis = item.basis;
        const unassigned = { date: "2026-01-02", path: "/mixed-known", language: "unassigned", sourceId: "robotrunner.io", sessions: item.unassigned };
        const healthy = { date: "2026-01-01", path: "/mixed-known", language: "es", languageBasis: "native", sourceId: "google", sessions: 4 };
        await runMeasurements({ action: "replace-report", operationId: "classification-flow-replace-" + item.name + "-" + randomUUID(), expectedConfigRevision: config.configRevision,
          expectedReportRevision: current.report.revision, report: report("inbound", "unassigned-inbound", [known, unassigned, healthy]) }, writer);
        for (const language of ["es", "all"]) {
          const summary = parse(await history(event({ ...range, language })));
          const robot = edgeObservation(summary.graph, "robot-runner", source);
          const google = edgeObservation(summary.graph, "search", source);
          if (language === "es") {
            const expected = (item.known || item.unassigned === 0) ? item.known : null;
            assert.equal(robot?.value ?? null, expected, `${item.name} keeps the known ES subtotal`);
            assert.equal(robot?.status ?? "unknown", item.unassigned === 0 ? "complete" : item.known ? "partial" : "unknown",
              `${item.name} exposes classification uncertainty`);
            assert.equal(google?.value, 4, `${item.name} does not taint the independent peer`);
            assert.equal(google?.status, "complete");
          } else {
            assert.equal(robot?.value, item.known + item.unassigned, `${item.name} keeps All quantities exactly once`);
            assert.equal(robot?.status, "complete");
          }
        }
      }
    } finally {
      const current = await runMeasurements({ action: "get-report", scope: scope("inbound"), sliceKey: "unassigned-inbound" }, reader);
      await runMeasurements({ action: "replace-report", operationId: "classification-flow-restore-" + randomUUID(), expectedConfigRevision: config.configRevision,
        expectedReportRevision: current.report.revision,
        report: { ...classificationInboundBaseline.report, rows: classificationInboundBaseline.rows, coverage: classificationInboundBaseline.coverage } }, writer);
    }
  });
  await t.test("report continuation preserves the signed quantity state", async () => {
    const allSummary = parse(await history(event({ ...range, language: "all" })));
    const allReport = parse(await history(event({ ...range, language: "all", panel: "report", source, report: "traffic", ...allSummary.versions })));
    assert.equal(allReport.status, "partial");
    assert.ok(allReport.page.nextCursor, "the small report page exposes a signed continuation");
    const continuationQuery = { ...range, language: "all", panel: "report", source, report: "traffic", ...allSummary.versions, history: allReport.page.nextCursor };
    const next = parse(await history(event(continuationQuery)));
    assert.equal(next.total, allReport.total);
    assert.equal(next.status, "partial", "page two retains the whole-cut quantity uncertainty");
    const retry = parse(await history(event(continuationQuery)));
    assert.equal(retry.total, allReport.total);
    assert.equal(retry.status, "partial", "a retried continuation retains the same quantity uncertainty");
    assert.ok(next.page.nextCursor, "a genuine third page keeps the signed continuation chain");
    const thirdQuery = { ...continuationQuery, history: next.page.nextCursor };
    const third = parse(await history(event(thirdQuery)));
    assert.equal(third.status, "partial", "page three retains the whole-cut quantity uncertainty");
    const thirdState = decodeCursor(next.page.nextCursor, historyKey);
    const { quantityUncertain: _uncertain, quantityStatus: _status, ...legacyState } = thirdState;
    const missingQuantityCursor = encodeCursor(legacyState, historyKey);
    assert.equal((await history(event({ ...thirdQuery, history: missingQuantityCursor }))).statusCode, 409,
      "a signed third-page continuation without quantity state is rejected instead of losing certainty");
  });
  let baseline = initialDetail.activities.find((item) => item.id === activityId).baseline;
  assert.equal(baseline.sampleSize, 1);
  assert.equal(baseline.evidence.zeros, 1);
  assert.equal(baseline.evidence.exclusions.filter(({ reason }) => reason === "unresolved-language-quantity").length, 3);

  for (const providerId of ["native-unknown", "legacy-unknown", "mixed-known", "zero"]) {
    const publication = (await runCatalog({ action: "get", id: ids.get(providerId) }, reader)).publication;
    await runCatalog({ action: "edit", operationId: "unassigned-exclude-" + providerId + "-" + randomUUID(), id: publication.id, expectedRevision: publication.revision,
      changes: { policy: "exclude" }, provenance: { source: "owner", reference: "unassigned-quantity-test" } }, writer);
  }
  const clickIds = new Map();
  for (const providerId of ["click-native-positive", "click-legacy-positive", "click-native-zero", "click-legacy-zero", "click-empty-zero"]) {
    await runCatalog({ action: "add", operationId: "click-add-" + providerId + "-" + randomUUID(), publication: {
      sourceId: source, providerId, title: providerId, language: "es", publishedAt: "2026-01-01", url: "https://dondeaprendoaws.com/" + providerId, channel: "web"
    } }, writer);
    clickIds.set(providerId, (await runCatalog({ action: "get", sourceId: source, providerId }, reader)).publication.id);
  }
  const clickPaths = [...clickIds.entries()].map(([providerId, publicationId]) => ({ surfaceId: source, path: "/" + providerId, publicationId,
    validStart: "2026-01-01", validEnd: "2026-02-01", provenance: { type: "owner-record", reference: "unassigned-click-test" } }));
  const clickTraffic = [...clickIds.keys()].map((providerId) => ({ date: "2026-01-01", path: "/" + providerId, language: "es", languageBasis: "native", views: 7 }));
  const clickReport = (positive) => report("outbound", "unassigned-clicks", [
    { date: "2026-01-01", path: "/click-native-positive", language: "unassigned", languageBasis: "native", destinationId: "meetup", clicks: positive },
    { date: "2026-01-01", path: "/click-legacy-positive", language: "unassigned", destinationId: "meetup", clicks: positive },
    { date: "2026-01-01", path: "/click-native-zero", language: "unassigned", languageBasis: "native", destinationId: "meetup", clicks: 0 },
    { date: "2026-01-01", path: "/click-legacy-zero", language: "unassigned", destinationId: "meetup", clicks: 0 },
    { date: "2026-01-01", path: "/click-empty-zero", language: "unassigned", destinationId: "other-destination", clicks: 3 },
    { date: "2026-01-31", path: "/click-native-positive", language: "unassigned", destinationId: "meetup", clicks: positive },
    { date: "2026-01-01", path: "/mixed-known", language: "unassigned", destinationId: "meetup", clicks: positive },
    { date: "2026-01-02", path: "/mixed-known", language: "unassigned", destinationId: "meetup", clicks: null }
  ]);
  const currentTraffic = await runMeasurements({ action: "get-report", scope: scope("traffic"), sliceKey: "unassigned-views" }, reader);
  await runMeasurements({ action: "replace-report", operationId: "click-traffic-" + randomUUID(), expectedConfigRevision: config.configRevision,
    expectedReportRevision: currentTraffic.report.revision,
    report: { ...currentTraffic.report, rows: [...currentTraffic.rows, ...clickTraffic], coverage: currentTraffic.coverage } }, writer);
  await runMeasurements({ action: "import", operationId: "click-import-" + randomUUID(), expectedConfigRevision: config.configRevision,
    publicationPaths: clickPaths, reports: [{ report: clickReport(2), expectedReportRevision: null }] }, writer);
  await t.test("outbound report status counts positive and null unassigned quantities", async () => {
    const allSummary = parse(await history(event({ ...range, language: "all" })));
    const outboundReport = parse(await history(event({ ...range, language: "all", panel: "report", source, report: "outbound", ...allSummary.versions })));
    assert.equal(outboundReport.total, 9);
    assert.equal(outboundReport.status, "partial");
    assert.equal(outboundReport.measuredZero, false);
  });
  const growthQuery = { horizon: "30", surface: source, language: "es", metric: "growth", destination: "meetup", sort: "total", articleBasis: "strict" };
  let growthSummary = parse(await forecast(event(growthQuery, true)));
  let growthDetail = parse(await forecast(event({ ...growthQuery, activityId, ...growthSummary.versions }, true)));
  baseline = growthDetail.activities.find((item) => item.id === activityId).baseline;
  let rate = baseline.evidence.outboundRates.find(({ destination }) => destination === "meetup");
  assert.deepEqual({ value: rate?.value, numerator: rate?.numerator, denominator: rate?.denominator, sampleSize: rate?.sampleSize }, { value: 0, numerator: 0, denominator: 21, sampleSize: 3 });
  const flowSummary = parse(await history(event({ ...range, language: "all" })));
  const flowEdge = edgeObservation(flowSummary.graph, source, "meetup");
  assert.equal(flowEdge?.coverage, "complete");
  assert.equal(flowEdge?.status, "partial");
  const { historyFlow } = await import("../../infra/audience-history-flow.mjs");
  const aliasGroup = { sourceId: "alias-flow", reportName: "inbound", reports: [{ provider: "ga4", definitionVersion: 1, timeZone: "UTC", selector: {} }] };
  const aliasAggregate = { status: "partial", flowStatus: "partial", total: 7, edges: [
    { peer: "peer-id", date: "2026-01-01", language: "all", value: 7, quantityUncertain: true,
      selectedCount: 2, knownSum: 7, hasNull: true, unassignedKnownSum: 0, unassignedHasNull: false },
    { peer: "peer.example", date: "2026-01-02", language: "all", value: null, quantityUncertain: true,
      selectedCount: 1, knownSum: null, hasNull: true, unassignedKnownSum: 0, unassignedHasNull: false }
  ] };
  const aliasGraph = historyFlow([aliasGroup], new Map([[aliasGroup, aliasAggregate]]), { language: "all" }, () => "complete",
    (peer) => peer === "peer-id" || peer === "peer.example" ? "canonical-peer" : peer);
  assert.equal(aliasGraph.edges[0]?.observations[0]?.value, 7);
  assert.equal(aliasGraph.edges[0]?.observations[0]?.status, "partial");
  const currentClick = await runMeasurements({ action: "get-report", scope: scope("outbound"), sliceKey: "unassigned-clicks" }, reader);
  await runMeasurements({ action: "replace-report", operationId: "click-zero-" + randomUUID(), expectedConfigRevision: config.configRevision,
    expectedReportRevision: currentClick.report.revision, report: clickReport(0) }, writer);
  await t.test("HTTP All and ES flows omit zero-plus-null outbound arrows", async () => {
    for (const language of ["all", "es"]) {
      const zeroFlow = parse(await history(event({ ...range, language })));
      assert.equal(zeroFlow.graph.edges.some((edge) => edge.source === source && edge.destination === "meetup"), false,
        `${language} does not certify an outbound zero when the selected population also has a null`);
    }
  });
  growthSummary = parse(await forecast(event(growthQuery, true)));
  growthDetail = parse(await forecast(event({ ...growthQuery, activityId, ...growthSummary.versions }, true)));
  baseline = growthDetail.activities.find((item) => item.id === activityId).baseline;
  rate = baseline.evidence.outboundRates.find(({ destination }) => destination === "meetup");
  assert.deepEqual({ value: rate?.value, numerator: rate?.numerator, denominator: rate?.denominator, sampleSize: rate?.sampleSize }, { value: 0, numerator: 0, denominator: 35, sampleSize: 5 });
  const currentSummary = parse(await history(event({ ...range, language: "es" })));
  const legacyCursor = encodeCursor({ v: 1, source, report: "article", publicationId: ids.get("zero"), range: { ...range, language: "es" },
    state: { configRevision: currentSummary.versions.configRevision, dataRevision: currentSummary.versions.dataRevision, calculationVersion: 3 }, limits: { rows: 1, bytes: 48 * 1024 },
    position: ["2026-01-01", source, "/zero", "es", "old-report", 1] }, historyKey);
  const stale = await history(event({ ...range, language: "es", panel: "article", source, publicationId: ids.get("zero"), ...currentSummary.versions, calculationVersion: "3", history: legacyCursor }));
  assert.equal(stale.statusCode, 409);
  await t.test("article null plus known quantities preserve partial subtotals across families", async (articleTest) => {
    for (const [kind, sliceKey, rows] of [
      ["traffic", "unassigned-views", [{ date: "2026-01-03", path: "/mixed-known", language: "es", languageBasis: "native", views: null }]],
      ["inbound", "unassigned-inbound", [{ date: "2026-01-03", path: "/mixed-known", language: "es", languageBasis: "native", sourceId: "robot-runner", sessions: null }]],
      ["outbound", "unassigned-clicks", [
        { date: "2026-01-03", path: "/mixed-known", language: "es", languageBasis: "native", destinationId: "meetup", clicks: 3 },
        { date: "2026-01-04", path: "/mixed-known", language: "es", languageBasis: "native", destinationId: "meetup", clicks: null }
      ]]
    ]) {
      const before = await runMeasurements({ action: "get-report", scope: scope(kind), sliceKey }, reader);
      await runMeasurements({ action: "replace-report", operationId: "review-known-null-" + randomUUID(), expectedConfigRevision: config.configRevision,
        expectedReportRevision: before.report.revision, report: { ...before.report, rows: [...before.rows, ...rows], coverage: before.coverage } }, writer);
    }
    for (const language of ["all", "es", "en"]) {
      const summary = parse(await history(event({ ...range, language })));
      const article = parse(await history(event({ ...range, language, panel: "article", source, publicationId: ids.get("mixed-known"), ...summary.versions })));
      console.log("ARTICLE_NULL_MATRIX " + JSON.stringify({ language, totals: article.totals, status: article.status, coverage: article.coverage.status }));
      const expectations = language === "all" ? { views: 12, inbound: 2, clicks: 3 }
        : language === "es" ? { views: 5, inbound: 2, clicks: 3 }
          : { views: null, inbound: null, clicks: null };
      for (const [field, expected] of Object.entries(expectations)) await articleTest.test(language + " " + field, () => {
        assert.equal(article.totals[field], expected, "preserve the known subtotal; only absent/zero known quantity remains unknown");
        assert.equal(article.status[field], expected === null ? "unknown" : "partial");
      });
      if (language === "es") {
        assert.ok(article.page.nextCursor, "the article detail exposes a real continuation");
        const continuationQuery = { ...range, language, panel: "article", source, publicationId: ids.get("mixed-known"), ...summary.versions, history: article.page.nextCursor };
        const next = parse(await history(event(continuationQuery)));
        const retry = parse(await history(event(continuationQuery)));
        for (const page of [next, retry]) {
          assert.deepEqual({ views: page.totals.views, inbound: page.totals.inbound, clicks: page.totals.clicks }, { views: 5, inbound: 2, clicks: 3 });
          assert.deepEqual(page.status, { views: "partial", inbound: "partial", clicks: "partial" });
        }
      }
    }
  });
  const currentInbound = await runMeasurements({ action: "get-report", scope: scope("inbound"), sliceKey: "unassigned-inbound" }, reader);
  await runMeasurements({ action: "replace-report", operationId: "flow-zero-null-inbound-" + randomUUID(), expectedConfigRevision: config.configRevision,
    expectedReportRevision: currentInbound.report.revision, report: { ...currentInbound.report, rows: [
      { date: "2026-01-01", path: "/mixed-known", language: "es", languageBasis: "native", sourceId: "robot-runner", sessions: 0 },
      { date: "2026-01-02", path: "/mixed-known", language: "es", languageBasis: "native", sourceId: "robot-runner", sessions: null }
    ], coverage: currentInbound.coverage } }, writer);
  await t.test("HTTP All and ES flows omit zero-plus-null inbound arrows", async () => {
    for (const language of ["all", "es"]) {
      const zeroFlow = parse(await history(event({ ...range, language })));
      assert.equal(zeroFlow.graph.edges.some((edge) => edge.source === "robot-runner" && edge.destination === source), false,
        `${language} does not certify an inbound zero when the selected population also has a null`);
    }
  });
});
