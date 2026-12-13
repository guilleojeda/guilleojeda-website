import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

// Operator-only Phase 3 acceptance. The test uses the existing Data API client
// and only runs against a disposable database when explicitly enabled:
// RUN_AUDIENCE_MEASUREMENTS_ACCEPTANCE=1 node --test --test-concurrency=1 \
//   tests/operational/audience-sql-history.test.mjs
// No AWS CLI or direct SDK call belongs in this test. createCatalogDataApi()
// performs the guarded account/target checks for both independent clients.
const enabled = process.env.RUN_AUDIENCE_MEASUREMENTS_ACCEPTANCE === "1";
const options = {
  skip: enabled ? false : "Set RUN_AUDIENCE_MEASUREMENTS_ACCEPTANCE=1 and use a disposable measurement database",
  timeout: 20 * 60 * 1000
};

const zone = "America/Argentina/Cordoba";
const configRevision = "f".repeat(40);
const databasePattern = /^audience_catalog_test_[a-z0-9_]+$/u;

function event(query = {}) {
  const rawQueryString = new URLSearchParams(query).toString();
  return {
    version: "2.0",
    routeKey: "$default",
    rawPath: "/api/audience",
    path: "/api/audience",
    rawQueryString,
    headers: { accept: "application/json" },
    queryStringParameters: query,
    requestContext: { http: { method: "GET", path: "/api/audience", protocol: "HTTP/1.1" } }
  };
}

async function responseJson(handler, query) {
  const response = await handler(event(query));
  return { response, body: JSON.parse(response.body || "{}") };
}

function dataOf(body) {
  return body?.data && typeof body.data === "object" ? body.data : body;
}

function reportOf(data, sourceId, kind) {
  const report = data?.sourceHistory?.[sourceId]?.[kind];
  assert.ok(report && typeof report === "object", `${sourceId}/${kind} history must be present`);
  return report;
}

function reportRevisionOf(value, surfaceId, kind, sliceKey) {
  const found = [];
  function visit(node) {
    if (!node || typeof node !== "object") return;
    if (!Array.isArray(node)) {
      const scopeKind = node.scope?.kind ?? node.kind;
      if (scopeKind === kind && node.sliceKey === sliceKey &&
          (surfaceId === undefined || node.scope?.surfaceId === surfaceId || node.surfaceId === surfaceId)) {
        for (const key of ["reportRevision", "revision"]) {
          if (typeof node[key] === "number" || typeof node[key] === "string") found.push(node[key]);
        }
      }
    }
    for (const child of Object.values(node)) visit(child);
  }
  visit(value);
  assert.ok(found.length > 0, `measurement import must return the ${surfaceId}/${kind}/${sliceKey} report revision`);
  return found[0];
}

function rowKey(row) {
  return JSON.stringify([row.date, row.language, row.path]);
}

function edgeOf(graph, source, destination, unit) {
  const edge = (graph?.edges ?? []).find((candidate) =>
    (candidate.source ?? candidate.from) === source &&
    (candidate.destination ?? candidate.to) === destination &&
    (unit === undefined || candidate.unit === unit));
  assert.ok(edge, `graph must contain ${source} -> ${destination}${unit ? ` (${unit})` : ""}`);
  return edge;
}

function graphMetric(data, surfaceId, label) {
  const metric = data?.graph?.nodes?.find((node) => node.id === surfaceId)?.metrics?.find((item) =>
    item.label === label);
  assert.ok(metric, `graph must contain ${surfaceId}/${label}`);
  return metric;
}

function indirectOf(graph, source, destination) {
  const candidates = graph?.indirect ?? graph?.estimatedEdges ?? graph?.estimates ?? [];
  const edge = candidates.find((candidate) =>
    (candidate.source ?? candidate.from) === source &&
    (candidate.destination ?? candidate.to ?? candidate.toSurface) === destination);
  assert.ok(edge, `graph must contain an indirect ${source} -> ${destination} estimate`);
  return edge;
}

function trafficReport(rows, {
  surfaceId = "personal-site",
  provider = "ga4",
  selector = { propertyId: "999000111", hostname: "guilleojeda.com" },
  coverage = [
    { start: "2026-03-01", end: "2026-03-03", status: "complete" },
    { start: "2026-03-03", end: "2026-03-04", status: "partial", reason: "activation-day" },
    { start: "2026-03-04", end: "2026-04-01", status: "complete" }
  ]
} = {}) {
  return {
    scope: {
      surfaceId,
      provider,
      kind: "traffic",
      definitionVersion: 1,
      timeZone: zone,
      selector
    },
    sliceKey: "2026-03",
    start: "2026-03-01",
    end: "2026-04-01",
    observedAt: "2026-04-02T12:00:00.000Z",
    coverage,
    rows
  };
}

function dailyReport(kind, rows, {
  surfaceId = "personal-site",
  provider = "ga4",
  selector = { propertyId: "999000111", hostname: "guilleojeda.com" }
} = {}) {
  return {
    scope: {
      surfaceId,
      provider,
      kind,
      definitionVersion: 1,
      timeZone: zone,
      selector
    },
    sliceKey: "2026-03",
    start: "2026-03-01",
    end: "2026-04-01",
    observedAt: "2026-04-02T12:00:00.000Z",
    coverage: [{ start: "2026-03-01", end: "2026-04-01", status: "complete" }],
    rows
  };
}

function catalogArtifact() {
  const activity = { id: "fixture-activity", kind: "article", label: "Fixture activity" };
  return {
    revision: configRevision,
    previousRevision: null,
    sources: [
      { id: "personal-site", acquisition: "manual", language: null, selector: { hostname: "guilleojeda.com" } },
      { id: "simple-aws", acquisition: "manual", language: "en", selector: {} },
      { id: "donde-aprendo-aws", acquisition: "manual", language: "es", selector: {} },
      { id: "aws-for-engineers", acquisition: "manual", language: "en", selector: {
        propertyId: "999000111", hostname: "awsforengineers.com", timeZone: zone, recordedSince: "2026-01-01"
      } }
    ],
    references: {
      talks: [], deliveries: [], recordings: [], books: [], courses: [],
      activities: [activity],
      assumptions: [{ id: "fixture-rate", activityId: activity.id, value: 0.5, kind: "traffic-rate" }],
      effort: []
    }
  };
}

function publicSnapshot() {
  const periods = [
    ["total"],
    ["7d", "2026-03-25", "2026-03-31"],
    ["30d", "2026-03-02", "2026-03-31"],
    ["90d", "2026-01-01", "2026-03-31"],
    ["12m", "2025-04-01", "2026-03-31"],
    ["ytd", "2026-01-01", "2026-03-31"]
  ];
  const results = periods.flatMap(([period, startDate, endDate]) => ["en", "es", "all"].map((language) => {
    const finite = period !== "total";
    const value = language === "es" ? 0 : 1;
    const contributions = finite ? [] : language === "all"
      ? [
        { sourceId: "fixture", language: "en", views: 1, basis: "manual", observedAt: "2026-04-02T12:00:00.000Z", startDate: "2026-03-01", endDate: "2026-03-31" },
        { sourceId: "fixture", language: "es", views: 0, basis: "manual", observedAt: "2026-04-02T12:00:00.000Z", startDate: "2026-03-01", endDate: "2026-03-31" }
      ]
      : [{ sourceId: "fixture", language, views: value, basis: "manual", observedAt: "2026-04-02T12:00:00.000Z", startDate: "2026-03-01", endDate: "2026-03-31" }];
    return {
      format: "articles", period, language, unit: "views", views: finite ? null : value,
      coverage: finite ? "unavailable" : "complete", contributions,
      ...(finite ? { interval: { startDate, endDate } } : {})
    };
  }));
  return {
    groups: { contentReach: { definitionVersion: 1, results } },
    etag: '"fixture-public"',
    publishedAt: "2026-04-02T12:01:00.000Z"
  };
}

test("F3 SQL history preserves complete aggregates, opaque pagination, coverage, and graph semantics", options, async () => {
  assert.match(process.env.AUDIENCE_CATALOG_DATABASE ?? "", databasePattern,
    "use an audience_catalog_test_* database; never run this acceptance against production");

  const catalog = await import("../../scripts/audience-catalog.mjs");
  const measurements = await import("../../scripts/audience-measurements.mjs");
  const history = await import("../../infra/audience-sql-history.mjs");
  assert.equal(typeof catalog.createCatalogDataApi, "function");
  assert.equal(typeof catalog.runCatalog, "function");
  assert.equal(typeof measurements.runAudienceMeasurements, "function");
  assert.equal(typeof history.createAudienceHistoryHandler, "function");

  const dataApi = await catalog.createCatalogDataApi();
  const independentDataApi = await catalog.createCatalogDataApi();
  const runCatalog = (command, api = dataApi) => catalog.runCatalog(command, { dataApi: api });
  const runMeasurements = (command, api = dataApi) => measurements.runAudienceMeasurements(command, { dataApi: api });
  const readCatalog = (command) => runCatalog(command, independentDataApi);

  await runCatalog({ action: "migrate" });
  await runMeasurements({ action: "migrate" });
  const beforeConfig = await readCatalog({ action: "status" });
  assert.equal(beforeConfig.configRevision, null, "the acceptance database must be newly disposable");
  await runCatalog({
    action: "config",
    operationId: `f3-config-${randomUUID()}`,
    expectedConfigRevision: null,
    artifact: catalogArtifact()
  });
  const configured = await readCatalog({ action: "status" });
  assert.equal(configured.configRevision, configRevision);

  const trafficRows = [
    { date: "2026-03-01", language: "en", path: "/fixture/first", views: 4 },
    { date: "2026-03-01", language: "es", path: "/fixture/first", views: 0 },
    { date: "2026-03-02", language: "unassigned", path: "/fixture/unassigned", views: 3 }
  ];
  // More than one normal page, with hundreds of rows sharing the same date.
  // The date is intentionally tied so a cursor that omits a stable key would
  // skip or duplicate rows at a page boundary.
  for (let index = 0; index < 605; index += 1) {
    trafficRows.push({
      date: "2026-03-10",
      language: index % 3 === 0 ? "en" : index % 3 === 1 ? "es" : "unassigned",
      path: `/fixture/tied/${String(index).padStart(4, "0")}`,
      views: index + 1
    });
  }
  const sessionsRows = [
    { date: "2026-03-01", sessions: 20 },
    { date: "2026-03-02", sessions: 30 },
    { date: "2026-03-03", sessions: 10 }
  ];
  const inboundRows = [
    { date: "2026-03-01", language: "en", path: "/fixture/first", sourceId: "simple-aws", medium: "referral", campaign: "fixture", sessions: 8 },
    { date: "2026-03-02", language: "en", path: "/fixture/first", sourceId: "simple-aws", medium: "referral", campaign: "fixture", sessions: 4 }
  ];
  const outboundRows = [
    { date: "2026-03-01", language: "en", path: "/fixture/first", destinationId: "donde-aprendo-aws", clicks: 5 },
    { date: "2026-03-02", language: "en", path: "/fixture/first", destinationId: "donde-aprendo-aws", clicks: 12 }
  ];
  const verifiedSignupRows = [
    { date: "2026-03-01", language: "unassigned", value: 2, observedCount: 2, coverage: "complete" }
  ];
  const emailActivityRows = [
    { date: "2026-03-01", opens: 4, uniqueOpens: 3, verifiedClicks: 7, uniqueVerifiedClicks: 5 }
  ];
  const subscriptionSignupRows = [
    { date: "2026-03-01", newSubscriptions: 3 }
  ];
  const subscriptionStockRows = [
    { date: "2026-03-01", activeSubscriptions: 11 }
  ];
  const reports = [
    trafficReport(trafficRows, {
      surfaceId: "aws-for-engineers",
      selector: { propertyId: "999000111", hostname: "awsforengineers.com", timeZone: zone, recordedSince: "2026-01-01" },
      coverage: [{ start: "2026-03-01", end: "2026-04-01", status: "complete" }]
    }),
    trafficReport([
      { date: "2026-03-01", language: "en", path: "/fixture/first", views: 4 },
      { date: "2026-03-01", language: "es", path: "/fixture/first", views: 0 },
      { date: "2026-03-02", language: "unassigned", path: "/fixture/unassigned", views: 3 }
    ]),
    dailyReport("sessions", sessionsRows),
    dailyReport("inbound", inboundRows),
    dailyReport("outbound", outboundRows),
    trafficReport([], {
      surfaceId: "robot-runner",
      selector: { propertyId: "999000111", hostname: "robot.example" }
    }),
    trafficReport([], {
      surfaceId: "simple-aws",
      selector: {},
      coverage: [{ start: "2026-03-01", end: "2026-04-01", status: "unknown" }]
    }),
    dailyReport("verified-signups", verifiedSignupRows, {
      surfaceId: "donde-aprendo-aws",
      provider: "accounts",
      selector: { source: "donde-aprendo-aws", report: "verified-signups" }
    }),
    dailyReport("emailActivity", emailActivityRows, {
      surfaceId: "simple-aws",
      provider: "beehiiv",
      selector: { publicationId: "fixture-publication", language: "en" }
    }),
    dailyReport("subscriptionSignups", subscriptionSignupRows, {
      surfaceId: "simple-aws",
      provider: "beehiiv",
      selector: { publicationId: "fixture-publication", language: "en" }
    }),
    dailyReport("subscriptionStock", subscriptionStockRows, {
      surfaceId: "simple-aws",
      provider: "beehiiv",
      selector: { publicationId: "fixture-publication", language: "en" }
    }),
    dailyReport("counterSnapshot", [{ date: "2026-03-01", contentId: "fixture-counter", views: 9 }], {
      surfaceId: "cloudy-things",
      provider: "hashnode",
      selector: {}
    })
  ];
  const imported = await runMeasurements({
    action: "import",
    operationId: `f3-import-${randomUUID()}`,
    expectedConfigRevision: configRevision,
    reports,
    observations: [],
    selections: []
  });
  const trafficRevision = reportRevisionOf(imported, "aws-for-engineers", "traffic", "2026-03");
  const sessionsRevision = reportRevisionOf(imported, "personal-site", "sessions", "2026-03");

  const publicValue = publicSnapshot();
  let pauseFirstRead = false;
  let firstReadResolve;
  let resumeRead;
  let readWasPaused = false;
  const readDataApi = async (operation, params) => {
    const result = await independentDataApi(operation, params);
    if (pauseFirstRead && !readWasPaused && operation === "ExecuteStatement" && params.transactionId &&
      Array.isArray(result.records) && result.records.length > 0) {
      readWasPaused = true;
      await new Promise((resolve) => {
        resumeRead = resolve;
        firstReadResolve?.();
      });
    }
    return result;
  };
  const handler = history.createAudienceHistoryHandler({
    dataApi: readDataApi,
    readPublished: async () => publicValue,
    now: () => new Date("2026-04-03T12:00:00.000Z")
  });

  const fullQuery = { start: "2026-03-01", end: "2026-03-31", language: "all" };
  const firstResult = await responseJson(handler, fullQuery);
  assert.equal(firstResult.response.statusCode, 200);
  const firstData = dataOf(firstResult.body);
  for (const key of ["range", "coverage", "series", "sourceHistory", "graph", "publicComparison"]) {
    assert.ok(Object.hasOwn(firstData, key), `SQL API preserves the existing ${key} UI field`);
  }
  assert.deepEqual(firstData.range, fullQuery, "range remains the UI's selected range and language");
  const pagedReport = reportOf(firstData, "aws-for-engineers", "traffic");
  assert.equal(pagedReport.page.totalRows, trafficRows.length);
  assert.ok(pagedReport.page.nextCursor,
    "the first page exposes an opaque cursor");
  assert.equal(pagedReport.rows.length < trafficRows.length, true,
    "the history page is bounded before the full detail row count");

  const personalTrafficRows = reports[1].rows;
  const expectedViews = personalTrafficRows.reduce((sum, row) => sum + row.views, 0);
  const expectedAfeViews = trafficRows.reduce((sum, row) => sum + row.views, 0);
  const seriesTotal = firstData.series.reduce((sum, row) => sum + (row.views ?? 0), 0);
  assert.equal(seriesTotal, expectedViews,
    "series and graph aggregates cover the full report before the detail page limit");
  const firstDay = firstData.series.find((row) => row.date === "2026-03-01");
  const partialDay = firstData.series.find((row) => row.date === "2026-03-03");
  const completeZeroDay = firstData.series.find((row) => row.date === "2026-03-04");
  assert.equal(firstDay?.views, 4, "a zero row does not inflate the day");
  assert.equal(partialDay?.views, null, "a partial uncovered day is unknown, not zero");
  assert.equal(completeZeroDay?.views, 0, "a complete covered day with no rows is measured zero");
  assert.ok(firstResult.body && JSON.stringify(firstResult.body).includes("unassigned"),
    "All history keeps unassigned language explicit");

  const partialOnly = dataOf((await responseJson(handler, {
    start: "2026-03-03", end: "2026-03-03", language: "all"
  })).body);
  const partialOnlyReport = reportOf(partialOnly, "robot-runner", "traffic");
  assert.equal(partialOnlyReport.status, "partial",
    "a range covered only by an explicitly partial day remains partial");
  assert.equal(partialOnlyReport.coverage, "partial",
    "the report coverage preserves an explicitly partial day");
  assert.equal(partialOnlyReport.total, null,
    "a partial range with no rows remains unspecified rather than zero");
  const unknownReport = reportOf(firstData, "simple-aws", "traffic");
  assert.equal(unknownReport.status, "unknown",
    "an entirely unknown report remains unknown");
  assert.equal(unknownReport.total, null,
    "an entirely unknown report remains unspecified rather than zero");
  const signupReport = reportOf(firstData, "donde-aprendo-aws", "verified-signups");
  const emailHistoryReport = reportOf(firstData, "simple-aws", "emailActivity");
  const signupMetric = graphMetric(firstData, "donde-aprendo-aws", "verified-signups");
  const emailMetric = graphMetric(firstData, "simple-aws", "emailActivity");
  assert.equal(signupMetric.value, 2, "verified signup graph aggregates signup values");
  assert.equal(emailMetric.value, 7, "email activity graph aggregates verified clicks");
  assert.deepEqual({
    signup: signupReport.unit,
    signupGraph: signupMetric.unit,
    emailHistory: emailHistoryReport.unit,
    emailGraph: emailMetric.unit
  }, {
    signup: "verified-signups",
    signupGraph: "verified-signups",
    emailHistory: "events",
    emailGraph: "clicks"
  }, "history and graph units preserve the legacy labels for these report families");
  const englishData = dataOf((await responseJson(handler, {
    ...fullQuery, language: "en"
  })).body);
  const englishEmail = reportOf(englishData, "simple-aws", "emailActivity");
  const englishSignups = reportOf(englishData, "simple-aws", "subscriptionSignups");
  const englishStock = reportOf(englishData, "simple-aws", "subscriptionStock");
  const englishCounter = reportOf(englishData, "cloudy-things", "counterSnapshot");
  assert.equal(englishEmail.rows.length, 1, "scope language includes an email activity row without payload language");
  assert.equal(englishEmail.rows[0].language, "en");
  assert.equal(englishSignups.rows.length, 1, "scope language includes subscription signup rows without payload language");
  assert.equal(englishSignups.rows[0].language, "en");
  assert.equal(englishStock.rows.length, 1, "scope language includes subscription stock rows without payload language");
  assert.equal(englishStock.rows[0].language, "en");
  assert.equal(englishCounter.rows.length, 0, "a daily fact without scope language remains unassigned");
  assert.equal(graphMetric(englishData, "personal-site", "sessions").language, null,
    "sessions do not claim the selected content language");

  const collectedRows = [...pagedReport.rows];
  let page = pagedReport.page;
  const version = page.version;
  let pages = 1;
  while (page.nextCursor !== null && page.nextCursor !== undefined) {
    const next = await responseJson(handler, { ...fullQuery, history: page.nextCursor });
    assert.equal(next.response.statusCode, 200);
    const nextData = dataOf(next.body);
    assert.ok(Array.isArray(nextData.rows) && nextData.page, "opaque continuation returns the existing {rows,page} envelope");
    const nextReport = nextData;
    assert.equal(nextReport.page.version, version, "all pages read one repeatable history version");
    assert.equal(nextReport.page.totalRows, trafficRows.length);
    assert.ok(nextReport.rows.length > 0, "a nonterminal cursor returns rows");
    collectedRows.push(...nextReport.rows);
    page = nextReport.page;
    pages += 1;
    assert.ok(pages < 20, "pagination is bounded and makes progress");
  }
  assert.ok(pages > 1, "the fixture exercised real history pagination");
  const expectedKeys = new Set(trafficRows.map(rowKey));
  const actualKeys = new Set(collectedRows.map(rowKey));
  assert.equal(collectedRows.length, trafficRows.length, "no duplicate page material survives the walk");
  assert.equal(actualKeys.size, trafficRows.length, "keyset pagination does not duplicate tied keys");
  assert.deepEqual(actualKeys, expectedKeys, "keyset pagination does not skip tied keys");
  const valuesByKey = (rows) => new Map(rows.map((row) => [rowKey(row), row.views]));
  assert.deepEqual(valuesByKey(collectedRows), valuesByKey(trafficRows), "all detail values agree, not just the aggregates");

  const firstCursor = pagedReport.page.nextCursor;
  assert.equal((await responseJson(handler, { ...fullQuery, language: "en", history: firstCursor })).response.statusCode, 409,
    "a cursor is isolated from a language filter change");
  assert.equal((await responseJson(handler, { ...fullQuery, end: "2026-03-30", history: firstCursor })).response.statusCode, 409,
    "a cursor is isolated from a range change");
  const tampered = firstCursor.replace(/^[A-Za-z0-9]/u, (first) => first === "a" ? "b" : "a");
  const tamperedResponse = await responseJson(handler, { ...fullQuery, history: tampered });
  assert.ok([400, 409].includes(tamperedResponse.response.statusCode), "a changed cursor cannot select arbitrary data");
  assert.equal((await responseJson(handler, { ...fullQuery, history: firstCursor })).response.statusCode, 200);

  const correctedRows = structuredClone(trafficRows);
  correctedRows[3].views += 100;
  const initialAfeMetric = graphMetric(firstData, "aws-for-engineers", "traffic");
  const initialPageVersion = pagedReport.page.version;
  pauseFirstRead = true;
  readWasPaused = false;
  const firstRead = new Promise((resolve) => { firstReadResolve = resolve; });
  const inFlightRead = responseJson(handler, fullQuery);
  let replaced;
  let midRead;
  let operationError;
  let timeoutHandle;
  try {
    const readStarted = new Promise((_, reject) => {
      timeoutHandle = setTimeout(() => reject(new Error("read transaction did not reach its first statement")), 30_000);
    });
    await Promise.race([firstRead, readStarted]);
    replaced = await runMeasurements({
      action: "replace-report",
      operationId: `f3-correction-${randomUUID()}`,
      expectedConfigRevision: configRevision,
      expectedReportRevision: trafficRevision,
      report: trafficReport(correctedRows, {
        surfaceId: "aws-for-engineers",
        selector: { propertyId: "999000111", hostname: "awsforengineers.com", timeZone: zone, recordedSince: "2026-01-01" },
        coverage: [{ start: "2026-03-01", end: "2026-04-01", status: "complete" }]
      })
    });
    assert.ok(replaced, "the report correction commits");
  } catch (error) {
    operationError = error;
  } finally {
    clearTimeout(timeoutHandle);
    resumeRead?.();
    pauseFirstRead = false;
    firstReadResolve = undefined;
  }
  try {
    midRead = await inFlightRead;
  } catch (error) {
    operationError ??= error;
  }
  if (operationError) throw operationError;
  assert.equal(midRead.response.statusCode, 200, "the held read transaction completes after the concurrent write");
  const midData = dataOf(midRead.body);
  assert.equal(graphMetric(midData, "aws-for-engineers", "traffic").value, initialAfeMetric.value,
    "a read transaction keeps one pre-write snapshot while an independent report replaces data");
  assert.equal(reportOf(midData, "aws-for-engineers", "traffic").page.version, initialPageVersion,
    "the history page version is linked to the same read snapshot as its aggregate");
  const corrected = dataOf((await responseJson(handler, fullQuery)).body);
  assert.equal(graphMetric(corrected, "aws-for-engineers", "traffic").value, expectedAfeViews + 100,
    "a fresh read reports the corrected aggregate after the replacement commits");
  assert.equal(reportOf(corrected, "aws-for-engineers", "traffic").rows.find((row) => row.path === "/fixture/tied/0000")?.views, 101,
    "a fresh page includes the corrected detail row, not only a recomputed aggregate");
  assert.notEqual(reportOf(corrected, "aws-for-engineers", "traffic").page.version, initialPageVersion,
    "the corrected read exposes a new report/data version");
  assert.equal((await responseJson(handler, { ...fullQuery, history: firstCursor })).response.statusCode, 409,
    "a relevant report replacement invalidates an older cursor");

  const allGraph = firstData.graph;
  const oneDay = dataOf((await responseJson(handler, {
    start: "2026-03-01", end: "2026-03-01", language: "all"
  })).body);
  const twoDays = dataOf((await responseJson(handler, {
    start: "2026-03-01", end: "2026-03-02", language: "all"
  })).body);
  const oneInbound = edgeOf(oneDay.graph, "simple-aws", "personal-site", "sessions");
  const twoInbound = edgeOf(twoDays.graph, "simple-aws", "personal-site", "sessions");
  const oneOutbound = edgeOf(oneDay.graph, "personal-site", "donde-aprendo-aws", "clicks");
  const twoOutbound = edgeOf(twoDays.graph, "personal-site", "donde-aprendo-aws", "clicks");
  assert.equal(oneInbound.value, 8, "the selected range includes the first day");
  assert.equal(twoInbound.value, 12, "the next day changes the incoming edge");
  assert.equal(oneOutbound.value, 5, "the first outgoing day stays separate");
  assert.equal(twoOutbound.value, 17, "the next outgoing day changes the outgoing edge");
  const oneIndirect = indirectOf(oneDay.graph, "simple-aws", "donde-aprendo-aws");
  const twoIndirect = indirectOf(twoDays.graph, "simple-aws", "donde-aprendo-aws");
  assert.equal(oneIndirect.value, 2, "one-day indirect influence uses 8 incoming * 5 outgoing / 20 sessions");
  assert.deepEqual({ start: oneIndirect.start, end: oneIndirect.end },
    { start: "2026-03-01", end: "2026-03-01" },
    "a complete indirect cohort retains its observed date bounds");
  assert.ok(Math.abs(twoIndirect.value - 4.08) < 1e-9,
    "two-day indirect influence uses 12 incoming * 17 outgoing / 50 sessions");
  assert.notDeepEqual(oneIndirect, twoIndirect,
    "indirect influence changes when the overlapping incoming/outgoing window changes");
  assert.ok(edgeOf(allGraph, "simple-aws", "personal-site", "sessions"));
  assert.ok(firstData.publicComparison && typeof firstData.publicComparison === "object",
    "the last published reach comparison remains available beside SQL history");

  const partialSessions = dailyReport("sessions", sessionsRows, { surfaceId: "personal-site" });
  partialSessions.coverage = [
    { start: "2026-03-01", end: "2026-03-02", status: "partial", reason: "denominator-partial" },
    { start: "2026-03-02", end: "2026-04-01", status: "complete" }
  ];
  const partialReplacement = await runMeasurements({
    action: "replace-report",
    operationId: `f3-partial-denominator-${randomUUID()}`,
    expectedConfigRevision: configRevision,
    expectedReportRevision: sessionsRevision,
    report: partialSessions
  });
  const partialOneDay = dataOf((await responseJson(handler, {
    start: "2026-03-01", end: "2026-03-01", language: "all"
  })).body);
  const partialIndirect = indirectOf(partialOneDay.graph, "simple-aws", "donde-aprendo-aws");
  assert.equal(partialIndirect.value, null,
    "a numeric denominator row on a partial day cannot produce an indirect estimate");
  assert.equal(partialIndirect.reason, "missing-compatible-cohort");
  assert.equal(partialIndirect.start, undefined, "an unknown partial cohort exposes no compatible date bounds");
  assert.equal(edgeOf(partialOneDay.graph, "simple-aws", "personal-site", "sessions").value, 8,
    "partial denominator coverage does not erase the complete observed arrival edge");
  assert.equal(edgeOf(partialOneDay.graph, "personal-site", "donde-aprendo-aws", "clicks").value, 5,
    "partial denominator coverage does not erase the complete observed click edge");

  const zeroSessions = dailyReport("sessions", sessionsRows.map((row) =>
    row.date === "2026-03-01" ? { ...row, sessions: 0 } : row), { surfaceId: "personal-site" });
  const zeroReplacement = await runMeasurements({
    action: "replace-report",
    operationId: `f3-zero-denominator-${randomUUID()}`,
    expectedConfigRevision: configRevision,
    expectedReportRevision: reportRevisionOf(partialReplacement, "personal-site", "sessions", "2026-03"),
    report: zeroSessions
  });
  assert.ok(zeroReplacement, "the complete zero-denominator replacement commits");
  const zeroOneDay = dataOf((await responseJson(handler, {
    start: "2026-03-01", end: "2026-03-01", language: "all"
  })).body);
  const zeroIndirect = indirectOf(zeroOneDay.graph, "simple-aws", "donde-aprendo-aws");
  assert.equal(zeroIndirect.value, null, "a complete zero denominator remains unknown rather than dividing");
  assert.equal(zeroIndirect.denominator, 0, "the zero denominator remains inspectable");
  assert.deepEqual({ start: zeroIndirect.start, end: zeroIndirect.end },
    { start: "2026-03-01", end: "2026-03-01" },
    "a complete zero cohort retains its observed date bounds");
  assert.equal(edgeOf(zeroOneDay.graph, "simple-aws", "personal-site", "sessions").value, 8,
    "a zero denominator does not erase the complete observed arrival edge");
  assert.equal(edgeOf(zeroOneDay.graph, "personal-site", "donde-aprendo-aws", "clicks").value, 5,
    "a zero denominator does not erase the complete observed click edge");
});
