import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import test from "node:test";
import { acquireReport } from "../../infra/audience-measurement-acquisition.cjs";
import { dondeSignupMonth } from "../fixtures/donde-signup-month.mjs";

// Operator-only SQL history acceptance. The test uses the existing Data API client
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

const revisionKeys = ["configRevision", "dataRevision", "calculationVersion"];

function detailQuery(data, panel, source, more = {}) {
  const revision = Object.fromEntries(revisionKeys.map((key) => [key, String(data.versions[key])]));
  return { ...data.range, ...revision, panel, source, ...more };
}

async function detail(handler, data, panel, source, more) {
  const { response, body } = await responseJson(handler, detailQuery(data, panel, source, more));
  assert.equal(response.statusCode, 200, `${panel} / ${source}: ${response.body.slice(0, 120)}`);
  assert.match(new Headers(response.headers).get("cache-control"), /no-store/);
  const result = dataOf(body);
  assert.deepEqual(result.range, data.range);
  for (const key of revisionKeys) assert.equal(result.versions[key], data.versions[key], key);
  return result;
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
    (unit === undefined || candidate.observations?.some((observation) => observation.unit === unit)));
  assert.ok(edge, `graph must contain ${source} -> ${destination}${unit ? ` (${unit})` : ""}`);
  const observation = unit === undefined ? edge.observations?.[0] : edge.observations.find((item) => item.unit === unit);
  return { ...edge, ...(observation ?? {}) };
}

function graphMetric(data, surfaceId, label) {
  const metric = data?.graph?.nodes?.find((node) => node.id === surfaceId)?.metrics?.find((item) =>
    item.label === label);
  assert.ok(metric, `graph must contain ${surfaceId}/${label}`);
  return metric;
}

function indirectOf({ rows: candidates }, source, via, destination) {
  const edge = candidates.find((candidate) => candidate.via === via &&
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
  ],
  ...overrides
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
    rows,
    ...overrides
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
      { id: "f6-article-site", acquisition: "manual", language: null, selector: { hostname: "articles.f6.example" } },
      { id: "simple-aws", acquisition: "manual", language: "en", selector: {} },
      { id: "cloudy-things", acquisition: "manual", language: "en", selector: {} },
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

test("SQL History uses one consistent summary and on-demand evidence", options, async (t) => {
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
    { date: "2026-03-03", sessions: 10 },
    { date: "2026-03-05", sessions: 19 }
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
  const directory = "donde-aprendo-aws";
  const site = "personal-site";
  const articleSurface = "f6-article-site";
  const directoryScope = { surfaceId: directory, selector: { propertyId: "999000222", hostname: "dondeaprendoaws.com" } };
  const day = "2026-03-05";
  const arrival = (sourceId, sessions, language = "unassigned") => ({
    date: day, language, path: "/landing", sourceId, medium: "referral", campaign: "fixture", sessions
  });
  const signup = dondeSignupMonth.reports["verified-signups"];
  const robot = await acquireReport({
    id: "a".repeat(64), surfaceId: "robot-runner", provider: "robot-api", kind: "robot-product",
    definitionVersion: 1, timeZone: "UTC", selector: { source: "robot-runner", report: "product" }
  }, "2026-12", {
    env: {}, now: new Date("2026-12-12T12:00:02.000Z"), readRobotMetricsApiKey: async () => "fixture-key",
    fetch: async () => Response.json({
      asOf: "2026-12-12T12:00:00.000Z", generatedAt: "2026-12-12T12:00:01.000Z", registeredUsers: 18,
      newUsers: { hours24: 0, days3: null, days7: 4 }, activeUsers: { hours24: null, days3: 0, days7: 2 },
      bedrockCostUsd: { hours24: 0, days3: 0.1, days7: null }
    })
  });
  const reports = [
    robot,
    { ...dailyReport("visitors", []), observations: [
      ["2026-03-01", "2026-03-02", 5], ["2026-03-02", "2026-03-03", 6], ["2026-03-01", "2026-03-03", 8]
    ].map(([periodStart, periodEnd, value]) => ({
      metric: "ga4-returning", value, unit: "users", periodStart, periodEnd,
      observedAt: "2026-04-02T12:00:00.000Z", basis: "period", coverage: "complete"
    })) },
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
    dailyReport("inbound", [...inboundRows, arrival("dondeaprendoaws.com", 13, "es")]),
    dailyReport("outbound", [
      ...outboundRows,
      { date: day, language: "unassigned", path: "/", destinationId: directory, clicks: 75 },
      { date: "2026-03-06", language: "unassigned", path: "/", destinationId: directory, clicks: 11 }
    ]),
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
    {
      scope: { surfaceId: directory, kind: "verified-signups", provider: directory, timeZone: "UTC",
        definitionVersion: 1, selector: { source: directory, report: "verified-signups" } },
      sliceKey: "2026-12", start: "2026-12-01", end: "2026-12-09", observedAt: signup.observedAt,
      rows: signup.rows, qualifications: ["activation-validation"],
      coverage: [
        { start: "2026-12-01", end: "2026-12-07", status: "unknown" },
        { start: "2026-12-07", end: "2026-12-08", status: "partial" },
        { start: "2026-12-08", end: "2026-12-09", status: "complete" }
      ]
    },
    dailyReport("sessions", [{ date: day, sessions: 2371 }], directoryScope),
    // The destination did not measure the following day's arrivals.
    { ...dailyReport("inbound", [
      arrival("guilleojeda.com", 57), arrival("google", 228, "es"), arrival("google", 254),
      arrival("linkedin.com", 5, "es"), arrival("linkedin-articles", 2, "es"),
      arrival("direct", 948, "es"), arrival("unknown-referral", 878)
    ], directoryScope), coverage: [
      { start: "2026-03-01", end: day, status: "unknown" },
      { start: day, end: "2026-03-06", status: "complete" },
      { start: "2026-03-06", end: "2026-04-01", status: "unknown" }
    ] },
    dailyReport("outbound", [
      { date: day, language: "unassigned", path: "/", destinationId: "meetup", clicks: 62 },
      { date: day, language: "es", path: "/es", destinationId: site, clicks: 39 },
      { date: day, language: "unassigned", path: "/", destinationId: "other-external", clicks: 87 }
    ], directoryScope),
    trafficReport([
      { date: day, language: "es", path: "/es", views: 1473 },
      { date: day, language: "unassigned", path: "/", views: 2734 }
    ], { ...directoryScope, coverage: [{ start: "2026-03-01", end: "2026-04-01", status: "complete" }] }),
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

  // Phase 6 article fixture.  The report carries a language on each fact, while
  // publication_path carries the dated identity of a route.  The same route is
  // deliberately reassigned on 2026-03-03; the unowned route is explicit and a
  // route absent from publication_path remains unowned as well.
  const addArticle = async (providerId, title, language, publishedAt, url) => {
    await runCatalog({ action: "add", operationId: `f6-${providerId}-${randomUUID()}`,
      publication: { sourceId: articleSurface, providerId, title, language, publishedAt, url, channel: "web" } });
    return (await runCatalog({ action: "get", sourceId: articleSurface, providerId })).publication;
  };
  const articleA = await addArticle("f6-article-a", "Phase 6 article A", "en", "2026-03-01", "https://articles.f6.example/f6/article-a");
  const articleB = await addArticle("f6-article-b", "Phase 6 article B", "en", "2026-03-03", "https://articles.f6.example/f6/article-b");
  const articleEs = await addArticle("f6-article-es", "Fase 6 articulo ES", "es", "2026-03-01", "https://articles.f6.example/es/f6/article-es");
  const articleZero = await addArticle("f6-article-zero", "Phase 6 confirmed zero", "en", "2026-03-01", "https://articles.f6.example/f6/article-zero");
  const articleReport = trafficReport([
    { date: "2026-03-01", language: "en", languageBasis: "native", path: "/f6/article-route", views: 4 },
    { date: "2026-03-01", language: "es", languageBasis: "native", path: "/f6/article-route", views: 40 },
    { date: "2026-03-02", language: "en", languageBasis: "native", path: "/f6/article-route", views: 5 },
    { date: "2026-03-03", language: "en", languageBasis: "native", path: "/f6/article-route", views: 7 },
    { date: "2026-03-04", language: "es", languageBasis: "native", path: "/es/f6/article-es", views: 8 },
    { date: "2026-03-05", language: "en", languageBasis: "native", path: "/f6/article-zero", views: 0 },
    { date: "2026-03-05", language: "en", languageBasis: "native", path: "/f6/unowned", views: 11 },
    { date: "2026-03-05", language: "en", languageBasis: "native", path: "/f6/no-history", views: 13 },
  ], { surfaceId: articleSurface, provider: "ga4", selector: { propertyId: "999000333", hostname: "articles.f6.example" },
    sliceKey: "f6-article-history", observedAt: "2026-04-02T12:00:00.000Z",
    coverage: [{ start: "2026-03-01", end: "2026-03-06", status: "complete" }],
    qualifications: { instrumentation: [
      { start: "2026-03-01", end: "2026-03-06", section: "/f6/", reference: "deployment-X", exhaustive: true },
      { start: "2026-03-01", end: "2026-03-06", section: "/es/f6/", reference: "deployment-X", exhaustive: true },
    ] } });
  await runMeasurements({ action: "import", operationId: `f6-article-import-${randomUUID()}`,
    expectedConfigRevision: configRevision, reports: [articleReport], observations: [], selections: [], publicationPaths: [
      { surfaceId: articleSurface, path: "/f6/article-route", publicationId: articleA.id, validStart: "2026-03-01", validEnd: "2026-03-03" },
      { surfaceId: articleSurface, path: "/f6/article-route", publicationId: articleB.id, validStart: "2026-03-03", validEnd: "2026-03-06" },
      { surfaceId: articleSurface, path: "/es/f6/article-es", publicationId: articleEs.id, validStart: "2026-03-01", validEnd: "2026-03-06" },
      { surfaceId: articleSurface, path: "/f6/article-zero", publicationId: articleZero.id, validStart: "2026-03-01", validEnd: "2026-03-06" },
      { surfaceId: articleSurface, path: "/f6/unowned", publicationId: null, validStart: "2026-03-01", validEnd: "2026-03-06" },
    ] });
  let publicReads = 0;
  let pauseFirstRead = false;
  let firstReadResolve;
  let resumeRead;
  let readWasPaused = false;
  let statements = 0;
  const readDataApi = async (operation, params, options) => {
    if (operation === "ExecuteStatement") statements++;
    const result = await independentDataApi(operation, params, options);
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
  const reader = {
    cursorKey: randomBytes(32),
    dataApi: readDataApi,
    readPublished: async () => { publicReads++; return null; },
    readConfirmed: async () => { publicReads++; return null; },
    now: () => new Date("2026-12-13T12:00:00.000Z")
  };
  const handler = history.createAudienceHistoryHandler(reader);
  const second = await import("../../infra/audience-sql-history.mjs?second-instance");
  const replica = second.createAudienceHistoryHandler(reader);
  const reportOf = (data, source, report) => detail(handler, data, "report", source, { report });
  const paths = (data, source = site) => detail(handler, data, "paths", source);
  const summary = async (start, language = "all", end = start) => {
    const { response, body } = await responseJson(handler, { start, end, language });
    assert.equal(response.statusCode, 200);
    return dataOf(body);
  };

  const fullQuery = { start: "2026-03-01", end: "2026-03-31", language: "all" };

  async function articleDetail(data, publicationId, language = "all", source = articleSurface) {
    const versions = Object.fromEntries(revisionKeys.map((key) => [key, String(data.versions[key])]));
    const query = { start: "2026-03-01", end: "2026-03-05", language, panel: "article", source, publicationId, ...versions };
    const { response, body } = await responseJson(handler, query);
    assert.equal(response.statusCode, 200, `article / ${publicationId}: ${response.body.slice(0, 160)}`);
    assert.match(new Headers(response.headers).get("cache-control"), /no-store/);
    return dataOf(body);
  }

  // The same family is already present. All extra facts fit in the same batch.
  const small = await summary(fullQuery.start, "all", fullQuery.end);
  const initialCalls = statements;
  const extra = Array.from({ length: 12 }, (_, i) => trafficReport([
    { date: day, language: "es", path: "/", views: 10 + i }
  ], { surfaceId: `history-surface-${i}`, selector: { hostname: `surface-${i}.example` } }));
  await runMeasurements({ action: "import", operationId: `additional-${randomUUID()}`,
    expectedConfigRevision: configRevision, reports: extra, observations: [], selections: [] });
  statements = 0;
  const firstResult = await responseJson(handler, fullQuery);
  assert.equal(firstResult.response.statusCode, 200);
  const firstData = dataOf(firstResult.body);
  for (const key of ["range", "coverage", "series", "graph", "versions"]) {
    assert.ok(Object.hasOwn(firstData, key), `SQL API preserves the existing ${key} UI field`);
  }
  assert.deepEqual(firstData.range, fullQuery, "range remains the UI's selected range and language");
  await t.test("adding surfaces does not add one statement per surface", () => {
    for (const report of extra) assert.equal(graphMetric(firstData, report.scope.surfaceId, "traffic").value, report.rows[0].views);
    t.diagnostic(JSON.stringify({ initialCalls, expandedCalls: statements, additionalSurfaces: extra.length }));
    assert.ok(statements - initialCalls < extra.length, "no extra statement per additional surface");
    assert.ok(firstData.versions.dataRevision > small.versions.dataRevision);
  });
  await t.test("open only direct edges and the initial focus, without evidence or publication", () => {
    assert.ok(!/"rows":|"nextCursor":|\/fixture\/tied|"(?:publicComparison|publicSummary)":/.test(firstResult.response.body),
      "the initial graph should not include detail pages or the publication");
    assert.equal(firstData.graph.indirect?.length ?? 0, 0);
    assert.equal(firstData.focus, site);
    assert.equal(publicReads, 0);
    assert.equal(firstData.versions.configRevision, configRevision);
    assert.ok(Number.isSafeInteger(firstData.versions.dataRevision));
    assert.ok(Number.isSafeInteger(firstData.versions.calculationVersion));
    assert.equal(firstData.series.find((row) => row.date === day).clicks, 75);
    assert.equal(firstData.series.find((row) => row.date === day).inbound, 13);
  });

  await t.test("article panel attributes dated routes, preserves fact language, and exposes unowned paths", async () => {
    const articleAData = await articleDetail(firstData, articleA.id);
    assert.deepEqual(articleAData.range, { start: "2026-03-01", end: "2026-03-05", language: "all" });
    assert.deepEqual(articleAData.versions, firstData.versions);
    assert.equal(articleAData.publication.id, articleA.id);
    assert.equal(articleAData.publication.language, "en");
    assert.equal(articleAData.filters.language, "all");
    assert.equal(articleAData.totals.views, 49,
      "all-language article detail keeps the historical Spanish fact instead of relabeling it");
    assert.equal(articleAData.totals.byLanguage.en.value, 9);
    assert.equal(articleAData.totals.byLanguage.es.value, 40);
    assert.ok(articleAData.series.some((row) => row.date === "2026-03-01" && row.language === "en" && row.views === 4));
    assert.ok(articleAData.series.some((row) => row.date === "2026-03-01" && row.language === "es" && row.views === 40));
    assert.ok(articleAData.series.every((row) => row.languageBasis === "native"),
      "the row language basis records the source fact, not the current catalog language");

    const english = await articleDetail(firstData, articleA.id, "en");
    assert.equal(english.totals.views, 9);
    assert.ok(english.series.every((row) => row.language === "en"));
    const spanish = await articleDetail(firstData, articleA.id, "es");
    assert.equal(spanish.totals.views, 40);
    assert.ok(spanish.series.every((row) => row.language === "es"));

    const reassigned = await articleDetail(firstData, articleB.id);
    assert.equal(reassigned.totals.views, 7,
      "the same URL is attributed to the owner of the dated interval, not both publications");
    const translated = await articleDetail(firstData, articleEs.id);
    assert.equal(translated.totals.views, 8);

    const zero = await articleDetail(firstData, articleZero.id);
    assert.equal(zero.totals.views, 0, "a complete instrumented article with no views is a confirmed zero");
    assert.equal(zero.coverage.status, "complete");

    const siteTraffic = await reportOf(firstData, articleSurface, "traffic");
    assert.deepEqual(siteTraffic.qualifications.instrumentation, [
      { start: "2026-03-01", end: "2026-03-06", section: "/f6/", reference: "deployment-X", exhaustive: true },
      { start: "2026-03-01", end: "2026-03-06", section: "/es/f6/", reference: "deployment-X", exhaustive: true },
    ], "article detail is backed by explicit instrumentation evidence, not site coverage alone");
    assert.equal(siteTraffic.rows.find((row) => row.path === "/f6/unowned")?.views, 11,
      "the site report retains a route with no publication owner");
    assert.equal(siteTraffic.rows.find((row) => row.path === "/f6/no-history")?.views, 13,
      "a route with no publication history remains visible as unowned evidence");
    assert.ok(!articleAData.series.some((row) => row.path === "/f6/unowned"),
      "an unowned path is not assigned to the selected article");
    assert.ok(!articleAData.series.some((row) => row.path === "/f6/no-history"),
      "a path with no publication history is not silently assigned to the selected article");
  });
  await t.test("the selected surface owns its series, totals and coverage, including discrepant reports", async () => {
    const cut = await summary(day);
    assert.equal(graphMetric(cut, directory, "sessions").value, 2371);
    assert.equal(graphMetric(cut, directory, "inbound").value, 2372);
    assert.equal(graphMetric(cut, directory, "outbound").value, 188);
    assert.equal(graphMetric(cut, directory, "traffic").value, 4207);
    const focus = await detail(handler, cut, "surface", directory);
    assert.equal(focus.focus, directory);
    assert.equal(focus.series.length, 1);
    const [row] = focus.series;
    assert.deepEqual([row.date, row.views, row.sessions, row.inbound, row.clicks], [day, 4207, 2371, 2372, 188]);
    const traffic = await reportOf(cut, directory, "traffic");
    assert.equal(traffic.total, 4207);
    assert.deepEqual(traffic.rows.map(({ language, views }) => [language, views]).sort(),
      [["es", 1473], ["unassigned", 2734]]);
    assert.equal(traffic.observedAt, "2026-04-02T12:00:00.000Z");
    assert.equal(new Intl.DateTimeFormat("en", { timeZone: traffic.timeZone }).resolvedOptions().timeZone,
      new Intl.DateTimeFormat("en", { timeZone: zone }).resolvedOptions().timeZone);
    const personal = await reportOf(cut, site, "outbound");
    assert.equal(personal.rows.length, 1);
    assert.equal(personal.rows[0].clicks, 75);
  });

  await t.test("aliases merge once, reciprocal arrows and non-overlap keep their own units", async () => {
    const cut = await summary(day);
    const { graph } = cut;
    for (const [from, value] of [["search", 482], ["linkedin-articles", 7], ["direct", 948],
      ["unknown-referral", 878], [site, 57]]) {
      assert.equal(edgeOf(graph, from, directory, "sessions").value, value);
    }
    assert.equal(graph.edges.filter((edge) => edge.destination === directory)
      .flatMap((edge) => edge.observations.filter((observation) => observation.unit === "sessions"))
      .reduce((sum, observation) => sum + observation.value, 0), 2372);
    assert.equal(graph.nodes.some(({ id }) => ["guilleojeda.com", "dondeaprendoaws.com", "google", "linkedin.com"].includes(id)), false);
    assert.equal(edgeOf(graph, directory, site, "sessions").value, 13);
    assert.ok(graph.edges.some((edge) => edge.source === site && edge.destination === directory &&
      edge.observations.some((observation) => observation.unit === "clicks" && observation.value === 75)));
    const both = await summary(day, "all", "2026-03-06");
    const remainder = both.graph.edges.flatMap((edge) => edge.source === site && edge.destination === directory
      ? edge.observations : []).find((observation) => observation.unit === "clicks" && observation.value === 11);
    assert.deepEqual([remainder?.value, remainder?.periodStart, remainder?.periodEnd], [11, "2026-03-06", "2026-03-06"]);
    const link = await detail(handler, both, "connection", site, { destination: directory });
    assert.equal(link.source, site);
    assert.equal(link.destination, directory);
    assert.ok(link.observations.some((item) => item.unit === "sessions" && item.value === 57 && item.periodStart === day));
    assert.ok(link.observations.some((item) => item.unit === "clicks" && item.value === 75 && item.periodStart === day && item.periodEnd === day));
    const sources = await reportOf(cut, directory, "inbound");
    assert.equal(sources.rows.filter((row) => row.sourceId === "google" || row.source === "google")
      .reduce((sum, row) => sum + row.sessions, 0), 482, "safe origin detail is retained");
  });

  await t.test("all three roles lead to the same estimate, with no cross-language denominator or partial window", async () => {
    const all = await summary(day);
    for (const source of [site, directory, "meetup"]) {
      const route = indirectOf(await paths(all, source), site, directory, "meetup");
      assert.deepEqual([route.incoming, route.outgoing, route.denominator, route.unit, route.basis,
        route.start, route.end], [57, 62, 2371, "clicks", "estimated", day, day]);
      assert.ok(Math.abs(route.value - 57 * 62 / 2371) < 1e-9);
    }
    const es = await summary(day, "es");
    const esFocus = await detail(handler, es, "surface", directory);
    const [row] = esFocus.series;
    assert.deepEqual([row.inbound, row.clicks, row.views], [1183, 39, 1473]);
    assert.notEqual(row.sessions, 2371);
    assert.equal(edgeOf(es.graph, "search", directory, "sessions").value, 228);
    for (const [from, to] of [[site, directory], [directory, "meetup"]]) {
      assert.ok(!es.graph.edges.some((e) => e.source === from && e.destination === to &&
        e.observations.some((observation) => observation.value != null)));
    }
    const esPath = indirectOf(await paths(es, directory), "search", directory, site);
    assert.equal(esPath.denominator, 1183);
    assert.ok(Math.abs(esPath.value - 228 * 39 / 1183) < 1e-9);
    const en = await summary(day, "en");
    assert.ok(!en.graph.edges.some((e) => e.destination === directory &&
      e.observations.some((observation) => observation.value > 0)));
    const gap = await summary(day, "all", "2026-03-06");
    const missing = indirectOf(await paths(gap, directory), site, directory, "meetup");
    assert.equal(missing.value, null);
    assert.ok(missing.reason);
    assert.equal(edgeOf(gap.graph, site, directory, "sessions").value, 57);
    assert.equal(edgeOf(gap.graph, directory, "meetup", "clicks").value, 62);
  });

  await t.test("a path cursor binds the complete triple and selection across instances", async () => {
    const cut = await summary(day);
    const first = history.createAudienceHistoryHandler({ ...reader, pageSize: 2 });
    const other = second.createAudienceHistoryHandler({ ...reader, pageSize: 2 });
    let chunk = await detail(first, cut, "paths", directory);
    const keys = [];
    const total = chunk.page.totalRows;
    assert.ok(total > 2);
    for (;;) {
      assert.ok(chunk.rows.length > 0 && chunk.rows.length <= 2);
      for (const row of chunk.rows) {
        const triple = [row.source, row.via, row.destination];
        assert.ok(triple.includes(directory) && triple.every(Boolean));
        keys.push(triple.join("/"));
      }
      assert.ok(keys.length <= total);
      if (!chunk.page.nextCursor) break;
      const query = { ...cut.range, history: chunk.page.nextCursor };
      assert.ok([400, 409].includes((await responseJson(other, { ...query, source: site })).response.statusCode));
      const next = await responseJson(other, query);
      assert.equal(next.response.statusCode, 200);
      chunk = dataOf(next.body);
      assert.deepEqual(chunk.range, cut.range);
      for (const key of revisionKeys) assert.equal(chunk.versions[key], cut.versions[key]);
      assert.equal(chunk.page.totalRows, total);
    }
    assert.equal(new Set(keys).size, total);
    assert.equal(keys.length, total);
    for (const from of ["search", "direct", "unknown-referral", "linkedin-articles", site]) {
      assert.ok(keys.includes([from, directory, "meetup"].join("/")));
    }
  });

  await t.test("UTC first verifications keep unknown, partial evidence with its warning, and measured zero", async () => {
    for (const [date, status, count] of [["2026-12-06", "unknown", null],
      ["2026-12-07", "partial", null], ["2026-12-08", "complete", 0]]) {
      const cut = await summary(date);
      const metric = graphMetric(cut, directory, "verified-signups");
      assert.deepEqual([metric.value, metric.coverage, metric.unit], [count, status, "verified-signups"]);
      const report = await reportOf(cut, directory, "verified-signups");
      assert.equal(report.timeZone, "UTC");
      assert.equal(report.total, count);
      if (status === "partial") {
        assert.equal(report.rows[0].observedCount, 2);
        assert.deepEqual(report.rows[0].observedIntervals, signup.rows[6].observedIntervals);
        assert.match(JSON.stringify(report.qualifications), /activation-validation/);
      }
    }
  });

  await t.test("unique users use the exact window and are never added across days or applied to a different language", async () => {
    const metric = async (end, language) => graphMetric(await summary("2026-03-01", language, end), site, "ga4-returning");
    const both = await metric("2026-03-02", "all");
    assert.deepEqual([both.value, both.unit], [8, "users"]);
    assert.equal((await metric("2026-03-01", "all")).value, 5);
    assert.equal((await metric("2026-03-03", "all")).value, null);
    assert.equal((await metric("2026-03-02", "es")).value, null);
  });
  await t.test("Robot product evidence keeps window, unit and null, without a sum across windows", async () => {
    const cut = await summary("2026-12-12");
    const report = await reportOf(cut, "robot-runner", "robot-product");
    assert.equal(report.rows.length, 10);
    assert.equal(report.total, null);
    const actual = report.rows.map(({ metric, value, unit, provenance }) =>
      [metric, value, unit, provenance.windowStart, provenance.windowEnd]).sort();
    const expected = robot.observations.map(({ metric, value, unit, provenance }) =>
      [metric, value, unit, provenance.windowStart, provenance.windowEnd]).sort();
    assert.deepEqual(actual, expected);
    assert.ok(report.rows.some(({ metric, value }) => metric === "robot-registered-users" && value === 18));
  });
  const pagedReport = await reportOf(firstData, "aws-for-engineers", "traffic");
  assert.equal(pagedReport.page.totalRows, trafficRows.length);
  assert.ok(pagedReport.page.nextCursor,
    "the first page exposes an opaque cursor");
  assert.equal(pagedReport.rows.length < trafficRows.length, true,
    "the history page is bounded before the full detail row count");

  const personalTrafficRows = reports.find((r) => r.scope.surfaceId === site && r.scope.kind === "traffic").rows;
  const expectedViews = personalTrafficRows.reduce((sum, row) => sum + row.views, 0);
  const expectedAfeViews = trafficRows.reduce((sum, row) => sum + row.views, 0);
  const seriesTotal = firstData.series.reduce((sum, row) => sum + (row.views ?? 0), 0);
  assert.equal(pagedReport.total, expectedAfeViews);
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
  const partialOnlyReport = await reportOf(partialOnly, "robot-runner", "traffic");
  assert.equal(partialOnlyReport.status, "unknown",
    "a range with no quantity remains unknown even when its capture coverage is partial");
  assert.equal(partialOnlyReport.coverage, "partial",
    "the report coverage preserves an explicitly partial day");
  assert.equal(partialOnlyReport.total, null,
    "a partial range with no rows remains unspecified rather than zero");
  const unknownReport = await reportOf(firstData, "simple-aws", "traffic");
  assert.equal(unknownReport.status, "unknown",
    "an entirely unknown report remains unknown");
  assert.equal(unknownReport.total, null,
    "an entirely unknown report remains unspecified rather than zero");
  const signupReport = await reportOf(firstData, "donde-aprendo-aws", "verified-signups");
  const emailHistoryReport = await reportOf(firstData, "simple-aws", "emailActivity");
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
  const englishEmail = await reportOf(englishData, "simple-aws", "emailActivity");
  const englishSignups = await reportOf(englishData, "simple-aws", "subscriptionSignups");
  const englishStock = await reportOf(englishData, "simple-aws", "subscriptionStock");
  const englishCounter = await reportOf(englishData, "cloudy-things", "counterSnapshot");
  assert.equal(englishEmail.rows.length, 1, "scope language includes an email activity row without payload language");
  assert.equal(englishEmail.rows[0].language, "en");
  assert.equal(englishSignups.rows.length, 1, "scope language includes subscription signup rows without payload language");
  assert.equal(englishSignups.rows[0].language, "en");
  assert.equal(englishStock.rows.length, 1, "scope language includes subscription stock rows without payload language");
  assert.equal(englishStock.rows[0].language, "en");
  assert.equal(englishCounter.rows.length, 0, "a daily fact without scope language remains unassigned");
  assert.equal(graphMetric(englishData, "personal-site", "sessions").language, null,
    "sessions do not claim the selected content language");

  const cursorQuery = { ...fullQuery, history: pagedReport.page.nextCursor };
  const replayed = await responseJson(replica, cursorQuery);
  assert.equal(replayed.response.statusCode, 200, "a fresh module with the same key can continue a page");
  assert.deepEqual(dataOf(replayed.body), dataOf((await responseJson(handler, cursorQuery)).body));
  const wrongKey = second.createAudienceHistoryHandler({ ...reader, cursorKey: randomBytes(32) });
  assert.ok([400, 409].includes((await responseJson(wrongKey, cursorQuery)).response.statusCode));
  const collectedRows = [...pagedReport.rows];
  let page = pagedReport.page;
  const version = page.version;
  let pages = 1;
  while (page.nextCursor !== null && page.nextCursor !== undefined) {
    const next = await responseJson(handler, { ...fullQuery, history: page.nextCursor });
    assert.equal(next.response.statusCode, 200);
    const nextData = dataOf(next.body);
    assert.ok(Array.isArray(nextData.rows) && nextData.page, "opaque continuation returns the existing {rows,page} envelope");
    assert.deepEqual(nextData.range, fullQuery);
    for (const key of revisionKeys) assert.equal(nextData.versions[key], firstData.versions[key]);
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
  const middle = Math.floor(firstCursor.length / 2);
  const tampered = firstCursor.slice(0, middle) + (firstCursor[middle] === "a" ? "b" : "a") + firstCursor.slice(middle + 1);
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
  for (const key of revisionKeys) assert.equal(midData.versions[key], firstData.versions[key]);
  for (const [panel, source, fields] of [
    ["report", "aws-for-engineers", { report: "traffic" }], ["surface", directory, {}],
    ["connection", site, { destination: directory }], ["paths", site, {}]
  ]) {
    const conflict = await responseJson(replica, detailQuery(midData, panel, source, fields));
    assert.equal(conflict.response.statusCode, 409, panel);
    assert.deepEqual(conflict.body, { error: "history-changed" });
  }
  const corrected = dataOf((await responseJson(handler, fullQuery)).body);
  assert.equal(graphMetric(corrected, "aws-for-engineers", "traffic").value, expectedAfeViews + 100,
    "a fresh read reports the corrected aggregate after the replacement commits");
  const fresh = await reportOf(corrected, "aws-for-engineers", "traffic");
  assert.equal(fresh.rows.find((row) => row.path === "/fixture/tied/0000")?.views, 101,
    "a fresh page includes the corrected detail row, not only a recomputed aggregate");
  assert.notEqual(fresh.page.version, initialPageVersion,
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
  const oneIndirect = indirectOf(await paths(oneDay), "simple-aws", site, directory);
  const twoIndirect = indirectOf(await paths(twoDays), "simple-aws", site, directory);
  assert.equal(oneIndirect.value, 2, "one-day indirect influence uses 8 incoming * 5 outgoing / 20 sessions");
  assert.deepEqual({ start: oneIndirect.start, end: oneIndirect.end },
    { start: "2026-03-01", end: "2026-03-01" },
    "a complete indirect cohort retains its observed date bounds");
  assert.ok(Math.abs(twoIndirect.value - 4.08) < 1e-9,
    "two-day indirect influence uses 12 incoming * 17 outgoing / 50 sessions");
  assert.notDeepEqual(oneIndirect, twoIndirect,
    "indirect influence changes when the overlapping incoming/outgoing window changes");
  assert.ok(edgeOf(allGraph, "simple-aws", "personal-site", "sessions"));
  assert.equal(publicReads, 0, "opening History, changing filters and paging the graph never consult publication");
  assert.equal(firstData.versions.configRevision, configRevision);
  assert.ok(Number.isSafeInteger(firstData.versions.dataRevision));
  assert.ok(Number.isSafeInteger(firstData.versions.calculationVersion));

  const unaffectedCursor = { ...fullQuery, history: fresh.page.nextCursor };
  assert.equal((await responseJson(replica, unaffectedCursor)).response.statusCode, 200);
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
  assert.equal((await responseJson(replica, unaffectedCursor)).response.statusCode, 409,
    "a change to a different family invalidates a previously valid detail cursor");
  const partialOneDay = dataOf((await responseJson(handler, {
    start: "2026-03-01", end: "2026-03-01", language: "all"
  })).body);
  const partialIndirect = indirectOf(await paths(partialOneDay), "simple-aws", site, directory);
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
  const zeroIndirect = indirectOf(await paths(zeroOneDay), "simple-aws", site, directory);
  assert.equal(zeroIndirect.value, null, "a complete zero denominator remains unknown rather than dividing");
  assert.equal(zeroIndirect.denominator, 0, "the zero denominator remains inspectable");
  assert.deepEqual({ start: zeroIndirect.start, end: zeroIndirect.end },
    { start: "2026-03-01", end: "2026-03-01" },
    "a complete zero cohort retains its observed date bounds");
  assert.equal(edgeOf(zeroOneDay.graph, "simple-aws", "personal-site", "sessions").value, 8,
    "a zero denominator does not erase the complete observed arrival edge");
  assert.equal(edgeOf(zeroOneDay.graph, "personal-site", "donde-aprendo-aws", "clicks").value, 5,
    "a zero denominator does not erase the complete observed click edge");

  const beforeArticleCorrection = dataOf((await responseJson(handler, {
    start: "2026-03-01", end: "2026-03-05", language: "all"
  })).body);
  const storedArticleReport = await runMeasurements({ action: "get-report", scope: articleReport.scope,
    sliceKey: articleReport.sliceKey }, independentDataApi);
  const correctedArticleReport = structuredClone(articleReport);
  correctedArticleReport.rows = correctedArticleReport.rows.map((row) =>
    row.date === "2026-03-02" ? { ...row, views: 6 } : row);
  await runMeasurements({ action: "replace-report", operationId: `f6-article-correction-${randomUUID()}`,
    expectedConfigRevision: configRevision, expectedReportRevision: storedArticleReport.report.revision,
    report: correctedArticleReport });
  const staleArticle = await responseJson(replica, {
    start: "2026-03-01", end: "2026-03-05", language: "all", panel: "article", source: articleSurface,
    publicationId: articleA.id, configRevision: beforeArticleCorrection.versions.configRevision,
    dataRevision: String(beforeArticleCorrection.versions.dataRevision),
    calculationVersion: String(beforeArticleCorrection.versions.calculationVersion)
  });
  assert.equal(staleArticle.response.statusCode, 409,
    "an article correction invalidates a detail request tied to the previous data revision");
  const afterArticleCorrection = dataOf((await responseJson(handler, {
    start: "2026-03-01", end: "2026-03-05", language: "all"
  })).body);
  const correctedArticle = await articleDetail(afterArticleCorrection, articleA.id);
  assert.equal(correctedArticle.totals.views, 50,
    "the article detail recalculates the selected publication after a dated fact correction");
  assert.equal(correctedArticle.totals.byLanguage.en.value, 10);

  await t.test("F7 UTC activity, subscriber growth and dated captures preserve independent quantities", async t => {
    const selector = { publicationId: "fixture-publication", language: "en" };
    const scope = kind => kind === "counterSnapshot"
      ? { surfaceId: "cloudy-things", provider: "hashnode", kind, definitionVersion: 1, timeZone: "UTC", selector: {} }
      : { surfaceId: "simple-aws", provider: "beehiiv", kind, definitionVersion: 1, timeZone: "UTC", selector };
    const start = "2026-04-01", end = "2026-04-04";
    const day2 = "2026-04-02", day3 = "2026-04-03";
    const observedAt = "2026-04-04T12:00:00.000Z";
    const report = (kind, rows) => ({ scope: scope(kind), sliceKey: "2026-04", start, end, observedAt,
      coverage: [{ start, end, status: "complete" }], rows });
    const newsletter = { id: "edition-april", sourceId: "simple-aws", providerId: "post_april", channel: "both",
      language: "en", title: "April issue", publishedAt: start + "T12:00:00.000Z", url: null };
    const cloudy = ["a", "b"].map(name => ({ id: "cloudy-" + name, sourceId: "cloudy-things",
      providerId: "hashnode-" + name, channel: "web", language: "en", title: "Cloud " + name,
      publishedAt: "2026-02-02T12:00:00.000Z", url: "https://blog.guilleojeda.com/" + name }));
    await runCatalog({ action: "import", operationId: "f7-history-catalog", expectedConfigRevision: configRevision,
      publications: [newsletter, ...cloudy] });
    const email = report("emailActivity", [
      { date: start, opens: 10, uniqueOpens: 8, verifiedClicks: 4, uniqueVerifiedClicks: 3 },
      { date: day2, opens: 5, uniqueOpens: 4, verifiedClicks: null, uniqueVerifiedClicks: null },
      { date: day3, opens: 0, uniqueOpens: 0, verifiedClicks: 0, uniqueVerifiedClicks: 0 },
    ]);
    const source = { utm_source: "newsletter", utm_medium: "email", utm_campaign: "april",
      utm_content: "button", utm_term: "aws" };
    const signups = report("subscriptionSignups", [
      { date: start, newSubscriptions: 3, byStatus: { active: 2, pending: 1 },
        attribution: [{ ...source, utm_channel: "a", subscriptions: 2 }, { ...source, utm_channel: "b", subscriptions: 1 }] },
      { date: day2, newSubscriptions: 2, byStatus: { active: 1, pending: 1 },
        attribution: [{ utm_source: "referral", subscriptions: 1 }] },
      { date: day3, newSubscriptions: null, byStatus: {}, attribution: [] },
    ]);
    const stock = report("subscriptionStock", [
      { date: start, observedAt: start + "T12:00:00.000Z", activeSubscriptions: 18 },
      { date: day3, observedAt: day3 + "T12:00:00.000Z", activeSubscriptions: 12 },
    ]);
    const post = report("postStats", [{ date: start, title: newsletter.title, providerId: newsletter.providerId,
      platform: "both", channel: "publication-and-email-promotion", language: "en", publishedAt: newsletter.publishedAt,
      observedAt: day3 + "T12:00:00.000Z", webViews: 120, email: { opens: 40, verifiedClicks: 7 }, coverage: "complete" }]);
    const capture = (piece, date, views) => ({ date, contentId: piece.url, title: piece.title, publishedAt: piece.publishedAt,
      language: "en", observedAt: date + "T12:00:00.000Z", views });
    const counters = report("counterSnapshot", [
      capture(cloudy[0], start, 17), capture(cloudy[1], start, 5), capture(cloudy[0], day3, 9),
    ]);
    await runMeasurements({ action: "import", operationId: "f7-history-import", expectedConfigRevision: configRevision,
      reports: [email, signups, stock, post, counters] });
    const read = kind => runMeasurements({ action: "get-report", scope: scope(kind), sliceKey: "2026-04" }, independentDataApi);
    const cut = await summary(start, "all", day3);
    const metric = (data, kind) => graphMetric(data, scope(kind).surfaceId, kind);

    await t.test("event clicks and signups preserve partial quantities and independent marginal breakdowns", async () => {
      const activity = await reportOf(cut, "simple-aws", "emailActivity");
      assert.equal(activity.timeZone, "UTC");
      assert.deepEqual(activity.rows.map(row => [row.date, row.opens, row.uniqueOpens, row.verifiedClicks, row.uniqueVerifiedClicks]).sort(),
        [[start, 10, 8, 4, 3], [day2, 5, 4, null, null], [day3, 0, 0, 0, 0]]);
      const growth = await reportOf(cut, "simple-aws", "subscriptionSignups");
      assert.deepEqual(growth.rows.map(row => [row.date, row.newSubscriptions]).sort(), [[start, 3], [day2, 2], [day3, null]]);
      const firstDay = growth.rows.find(row => row.date === start);
      assert.deepEqual(firstDay.byStatus, { active: 2, pending: 1 });
      assert.deepEqual(firstDay.attribution.slice().sort((a, b) => a.utm_channel.localeCompare(b.utm_channel)), signups.rows[0].attribution);
      assert.deepEqual(growth.rows.find(row => row.date === day2).attribution, signups.rows[1].attribution);
      for (const [kind, detail, expected] of [["emailActivity", activity, 4], ["subscriptionSignups", growth, 5]]) {
        const value = metric(cut, kind);
        assert.deepEqual([value.value, value.quantityStatus, value.coverage], [expected, "partial", "complete"]);
        assert.deepEqual([detail.total, detail.status, detail.coverage], [expected, "partial", "complete"]);
      }
      assert.equal(metric(await summary(start, "all", day2), "subscriptionSignups").value, 5);
      assert.equal(metric(await summary(day2, "all", day3), "emailActivity").value, null);
      assert.equal(metric(await summary(day3), "emailActivity").value, 0);
    });

    await t.test("Cloudy counters stay attached to each subject at the chosen cutoff", async () => {
      const early = await summary(start);
      assert.equal(metric(early, "counterSnapshot").value, 22);
      assert.equal(metric(cut, "counterSnapshot").value, 14, "take 9 and 5, neither the latest batch alone nor all captures");
      assert.equal((await reportOf(cut, "cloudy-things", "counterSnapshot")).total, 14);
      const narrow = await summary(day3);
      assert.equal(metric(narrow, "counterSnapshot").value, 14, "moving only the start preserves the cutoff");
      assert.equal((await reportOf(narrow, "cloudy-things", "counterSnapshot")).total, 14);
      const data = (await read("counterSnapshot")).observations;
      assert.deepEqual(data.map(item => [item.publicationId, item.value, item.asOf.slice(0, 10)]).sort(),
        [["cloudy-a", 17, start], ["cloudy-a", 9, day3], ["cloudy-b", 5, start]]);
    });

    await t.test("the post capture cannot masquerade as consumption on the publication day", async () => {
      const early = await summary(start);
      assert.equal(metric(cut, "postStats").value, 120, "opens and clicks are not views");
      assert.equal(metric(early, "postStats").value, null, "publication date cannot move a later snapshot into an earlier cut");
      const observations = (await read("postStats")).observations;
      assert.deepEqual(observations.map(item => [item.publicationId, item.value]).sort(),
        [[newsletter.id, 120], [newsletter.id, 40], [newsletter.id, 7]]);
    });

    await t.test("stock corrections reach History without summing captures", async () => {
      assert.equal(metric(await summary(start), "subscriptionStock").value, 18);
      assert.equal(metric(cut, "subscriptionStock").value, 12);
      const between = await summary(day2);
      assert.equal(metric(between, "subscriptionStock").value, 18);
      assert.equal((await reportOf(between, "simple-aws", "subscriptionStock")).total, 18);
      const data = await read("subscriptionStock");
      const latest = data.observations.find(row => row.asOf?.startsWith(day3));
      assert.ok(latest, "the stock at the cutoff is addressable");
      await runMeasurements({ action: "correct", operationId: "f7-history-stock", expectedConfigRevision: configRevision,
        observationId: latest.id, expectedRevision: latest.revision, value: 13,
        provenance: { source: "owner", reference: "stock-correction" } });
      assert.equal(metric(await summary(start, "all", day3), "subscriptionStock").value, 13);
    });

    await t.test("daily opens and clicks disclose independent measurement coverage", async () => {
      const activity = await reportOf(await summary(day2), "simple-aws", "emailActivity");
      const fields = activity.rows[0].measurements;
      assert.equal(fields.opens.value, 5);
      assert.equal(fields.opens.coverage, "complete");
      assert.equal(fields.verifiedClicks.value, null);
      assert.equal(fields.verifiedClicks.coverage, "unknown");
      assert.equal(fields.verifiedClicks.unit, "clicks");
      assert.equal(fields.opens.unit, "opens");
    });

    await t.test("typed coverage remains stable across a signed page boundary", async () => {
      const partial = structuredClone(counters);
      partial.rows[1].coverage = "partial";
      const previous = await read("counterSnapshot");
      await runMeasurements({ action: "replace-report", operationId: "partial-cloudy", expectedConfigRevision: configRevision,
        expectedReportRevision: previous.report.revision, report: partial });
      const selected = await summary(start, "all", day3);
      const small = history.createAudienceHistoryHandler({ ...reader, pageSize: 1 });
      const page1 = await detail(small, selected, "report", "cloudy-things", { report: "counterSnapshot" });
      assert.equal(page1.coverage, "partial");
      const page2 = await detail(small, selected, "report", "cloudy-things", { report: "counterSnapshot", history: page1.page.nextCursor });
      assert.equal(page2.coverage, page1.coverage);
      assert.equal(page2.total, page1.total);
    });

    await t.test("a second slice cannot double count the same newsletter population", async () => {
      for (const report of [signups, email]) {
        const command = { action: "replace-report", operationId: "duplicate-" + report.scope.kind,
          expectedConfigRevision: configRevision, expectedReportRevision: null, report: { ...report, sliceKey: "overlap" } };
        await assert.rejects(() => runMeasurements(command), { code: "report_interval_overlap" });
      }
      const conflicting = { ...signups, start: day2, sliceKey: "other", rows: [{ date: day2, newSubscriptions: 900 }],
        coverage: [{ start: day2, end, status: "complete" }] };
      await assert.rejects(() => runMeasurements({ action: "replace-report", operationId: "conflicting-signups",
        expectedConfigRevision: configRevision, report: conflicting }), { code: "report_interval_overlap" });
      const after = await summary(start, "all", day2);
      assert.equal(metric(after, "subscriptionSignups").value, 5);
      assert.equal((await reportOf(after, "simple-aws", "subscriptionSignups")).total, 5);
    });

    await t.test("an explicit capture gap withdraws only that day's provider evidence", async () => {
      const old = await read("counterSnapshot");
      await runMeasurements({ action: "replace-report", operationId: "f7-gap", expectedConfigRevision: configRevision,
        expectedReportRevision: old.report.revision, report: { ...counters, start: day3, rows: [],
          coverage: [{ start: day3, end, status: "unknown" }] } });
      const current = await read("counterSnapshot");
      assert.deepEqual(current.observations.filter(row => !row.retired).map(row => row.value).sort(), [17, 5]);
      await runMeasurements({ action: "replace-report", operationId: "f7-restore-gap", expectedConfigRevision: configRevision,
        expectedReportRevision: current.report.revision, report: counters });
      const restored = await read("counterSnapshot");
      assert.deepEqual(restored.observations.filter(row => !row.retired).map(row => row.id).sort(),
        old.observations.map(row => row.id).sort());
    });

    await t.test("a daily replacement reaches History without changing the previous month", async () => {
      const previous = await read("emailActivity");
      const replacement = structuredClone(email);
      replacement.rows[0].verifiedClicks = 6;
      await runMeasurements({ action: "replace-report", operationId: "f7-history-events", expectedConfigRevision: configRevision,
        expectedReportRevision: previous.report.revision, report: replacement });
      const updated = await summary(start, "all", day3);
      assert.equal(metric(updated, "emailActivity").value, 6);
      assert.equal(metric(await summary("2026-03-01"), "emailActivity").value, 7);
    });
  });
});
