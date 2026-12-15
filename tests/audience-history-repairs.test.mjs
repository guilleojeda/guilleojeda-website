import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import test from "node:test";
import vm from "node:vm";
import { bundleLambda } from "../scripts/render-infra.mjs";

const requireFromTest = createRequire(import.meta.url);
const history = requireFromTest("../infra/audience-history.cjs");
const editorialHistory = requireFromTest("../infra/audience-editorial-history.cjs");
const personalAnalyticsModule = requireFromTest("../infra/personal-analytics.cjs");
const apiPath = new URL("../infra/audience-dashboard-api.cjs", import.meta.url);
const sourceBucket = "audience-history-repairs";
const inputKey = "_content-stats/inputs.json";
const currentKey = "audience/v1/current.json";
const publicKey = "content-stats/v1/current.json";
const historyPrefix = "audience/v1/history/personal-site/";
const now = "2026-12-12T12:00:00.000Z";

function ga4Selection(source) {
  const values = {
    "donde-aprendo-aws": { propertyId: "123", hostname: "dondeaprendoaws.com", timeZone: "UTC", recordedSince: "2026-01-01" },
    "simple-aws": { propertyId: "123", hostname: "newsletter.simpleaws.dev", timeZone: "UTC", recordedSince: "2026-01-01" },
    "robot-runner": { propertyId: "456", hostname: "robotrunner.io", timeZone: "UTC", recordedSince: "2026-01-01" },
    "aws-for-engineers": { propertyId: "789", hostname: "awsforengineers.com", timeZone: "UTC", recordedSince: "2026-01-01" }
  };
  return values[source];
}

const personalAnalytics = {
  propertyId: "789", hostname: "guilleojeda.com", timeZone: "UTC", recordedSince: "2026-01-01"
};
const personalScopeId = personalAnalyticsModule.personalAnalyticsScopeFingerprint(personalAnalytics);

function report(source, name, month, rows, { startDate = `${month}-01`, endDate = `${month}-28`, status = "complete" } = {}) {
  const selection = ga4Selection(source);
  return {
    startDate, endDate, observedAt: "2026-12-10T12:00:00.000Z", status, rows,
    scopeId: history.ga4ScopeFingerprint(source, name, selection), timeZone: selection.timeZone
  };
}

function month(source, monthName, reports) {
  return { schemaVersion: 1, source, month: monthName, reports };
}

function stored(value) {
  return { body: JSON.stringify(value), etag: `"${monthHash(value)}"`, lastModified: now };
}

function monthHash(value) {
  return Buffer.from(JSON.stringify(value)).toString("hex").slice(0, 32);
}

function makeApi({ source, months, language = "all", start = "2026-12-01", end = "2026-12-28", publicValue = {}, inputOverrides = {} }) {
  const sourceSelection = source === "personal-site" ? personalAnalytics : ga4Selection(source);
  const input = source === "personal-site"
    ? { schemaVersion: 15, personalAnalytics, ...inputOverrides }
    : { schemaVersion: 15, audienceHistory: { [source]: { ga4: sourceSelection } }, ...inputOverrides };
  const objects = new Map([
    [inputKey, stored(input)],
    [currentKey, stored({})],
    [publicKey, stored(publicValue)]
  ]);
  for (const [monthName, value] of Object.entries(months)) {
    objects.set(`audience/v1/history/${source}/${monthName}.json`, stored(value));
  }

  const sourceCode = bundleLambda(fileURLToPath(apiPath));
  const moduleObject = { exports: {} };
  class GetObjectCommand { constructor(inputValue) { this.input = inputValue; } }
  class PutObjectCommand { constructor(inputValue) { this.input = inputValue; } }
  class S3Client {
    async send(command) {
      const key = command.input?.Key;
      const value = objects.get(key);
      if (!value) {
        const error = new Error("missing");
        error.name = "NoSuchKey";
        throw error;
      }
      return { ETag: value.etag, LastModified: new Date(value.lastModified), Body: { transformToString: async () => value.body } };
    }
  }
  class InvokeCommand { constructor(inputValue) { this.input = inputValue; } }
  class LambdaClient { async send() { return { StatusCode: 202 }; } }
  const sdk = { S3Client, GetObjectCommand, PutObjectCommand };
  const lambdaSdk = { LambdaClient, InvokeCommand };
  const nativeRequire = (request) => {
    if (request === "@aws-sdk/client-s3") return sdk;
    if (request === "@aws-sdk/client-lambda") return lambdaSdk;
    if (["node:crypto", "node:util"].includes(request)) return requireFromTest(request);
    throw new Error(`unexpected require ${request}`);
  };
  const env = {
    AUDIENCE_DATA_BUCKET: sourceBucket, STATS_BUCKET: sourceBucket,
    AUDIENCE_CURRENT_KEY: currentKey, AUDIENCE_HISTORY_PREFIX: historyPrefix,
    AUDIENCE_INPUT_KEY: inputKey, AUDIENCE_PUBLIC_KEY: publicKey,
    AUDIENCE_ORIGIN: "https://audience.example.test"
  };
  const sandbox = {
    module: moduleObject, exports: moduleObject.exports, require: nativeRequire, process: { env },
    Date: class extends Date { constructor(...parts) { super(...(parts.length ? parts : [now])); } static now() { return Date.parse(now); } },
    URL, URLSearchParams, Buffer, Uint8Array, TextDecoder, TextEncoder,
    AbortController, AbortSignal, setTimeout, clearTimeout,
    console: { log() {}, info() {}, warn() {}, error() {} }
  };
  vm.runInNewContext(sourceCode, sandbox, { filename: apiPath.pathname });
  const event = {
    version: "2.0", rawPath: "/api/audience", path: "/api/audience", rawQueryString: new URLSearchParams({ start, end, language }).toString(),
    queryStringParameters: { start, end, language }, headers: {},
    requestContext: { http: { method: "GET" } }
  };
  return moduleObject.exports.handler(event, {}).then((response) => JSON.parse(response.body));
}

test("generic GA4 inbound history preserves an explicit direct source", () => {
  const result = history.normalizeGa4Rows({
    dimensionHeaders: [
      { name: "date" }, { name: "landingPage" }, { name: "sessionSource" },
      { name: "sessionMedium" }, { name: "sessionCampaignName" }
    ],
    metricHeaders: [{ name: "sessions", type: "TYPE_INTEGER" }],
    rowCount: 1,
    rows: [{ dimensionValues: [
      { value: "20261202" }, { value: "/p/example" }, { value: "(direct)" },
      { value: "(none)" }, { value: "(not set)" }
    ], metricValues: [{ value: "12" }] }],
    metadata: { timeZone: "UTC" }
  }, { startDate: "2026-12-01", endDate: "2026-12-06", report: "inbound", source: "simple-aws" });
  assert.equal(result.rows[0].sourceId, "direct");
  assert.equal(result.rows[0].sessions, 12);
  assert.equal(result.rows[0].medium, "unknown");
});

function normalizedGa4Row(source, report, { path, nativeLanguage } = {}) {
  const dimensions = report === "traffic"
    ? ["date", "pagePath"]
    : report === "inbound"
      ? ["date", "landingPage", "sessionSource", "sessionMedium", "sessionCampaignName"]
      : ["date", "pagePath", "linkDomain"];
  if (nativeLanguage) dimensions.push("customEvent:content_language");
  const values = report === "traffic"
    ? ["20261202", path]
    : report === "inbound"
      ? ["20261202", path, "google", "organic", "fixture"]
      : ["20261202", path, "simpleaws.dev"];
  if (nativeLanguage) values.push(nativeLanguage);
  const metric = report === "traffic" ? "screenPageViews" : report === "outbound" ? "eventCount" : "sessions";
  return history.normalizeGa4Rows({
    dimensionHeaders: dimensions.map((name) => ({ name })),
    metricHeaders: [{ name: metric, type: "TYPE_INTEGER" }], rowCount: 1,
    rows: [{ dimensionValues: values.map((value) => ({ value })), metricValues: [{ value: "7" }] }],
    metadata: { timeZone: "UTC" }
  }, { startDate: "2026-12-02", endDate: "2026-12-02", report, source }).rows[0];
}

test("fresh GA4 rows preserve path origin even when path language is unassigned", () => {
  for (const report of ["traffic", "inbound", "outbound"]) {
    const row = normalizedGa4Row("donde-aprendo-aws", report, { path: "/custom-route" });
    assert.equal(row.language, "unassigned", `${report} keeps the unresolved path language`);
    assert.equal(row.languageBasis, "path", `${report} preserves the safe path origin`);
  }

  for (const report of ["traffic", "inbound", "outbound"]) {
    const pathless = normalizedGa4Row("donde-aprendo-aws", report, { path: "(not set)" });
    assert.equal(pathless.language, "unassigned", `${report} keeps missing-path language unknown`);
    assert.equal(pathless.languageBasis, "legacy", `${report} without a path remains genuinely legacy`);

    const nativeUnassigned = normalizedGa4Row("donde-aprendo-aws", report, {
      path: "/custom-route", nativeLanguage: "(not set)"
    });
    assert.equal(nativeUnassigned.language, "unassigned", `${report} keeps native unassigned language`);
    assert.equal(nativeUnassigned.languageBasis, "native", `${report} keeps native origin`);
  }

  const knownPath = normalizedGa4Row("donde-aprendo-aws", "traffic", { path: "/blog/guide" });
  assert.equal(knownPath.language, "es");
  assert.equal(knownPath.languageBasis, "path", "known path language remains unchanged");
});

test("generic S3 history preserves normalized language provenance across path and native reports", async () => {
  const cases = [
    { source: "donde-aprendo-aws", reportName: "traffic", row: normalizedGa4Row("donde-aprendo-aws", "traffic", { path: "/blog/guide" }), basis: "path" },
    { source: "robot-runner", reportName: "inbound", row: normalizedGa4Row("robot-runner", "inbound", { path: "/landing", nativeLanguage: "en" }), basis: "native" },
    { source: "aws-for-engineers", reportName: "outbound", row: normalizedGa4Row("aws-for-engineers", "outbound", { path: "/blog/guide" }), basis: "path" }
  ];
  const emptyReports = (source) => Object.fromEntries(["traffic", "sessions", "inbound", "outbound"].map((name) => [
    name, report(source, name, "2026-12", [])
  ]));
  const read = (item, row = item.row) => {
    const reports = emptyReports(item.source);
    reports[item.reportName] = report(item.source, item.reportName, "2026-12", [row]);
    return makeApi({ source: item.source, months: { "2026-12": month(item.source, "2026-12", reports) },
      start: "2026-12-02", end: "2026-12-02" });
  };

  for (const item of cases) {
    const response = await read(item);
    const historyReport = response.sourceHistory[item.source][item.reportName];
    assert.equal(historyReport.coverage, "complete", `${item.source} ${item.reportName} remains readable`);
    assert.equal(historyReport.rows[0].languageBasis, item.basis, `${item.source} keeps ${item.basis} provenance`);
  }

  const legacy = { ...cases[0].row };
  delete legacy.languageBasis;
  assert.equal((await read(cases[0], legacy)).sourceHistory[cases[0].source].traffic.coverage, "complete",
    "legacy rows without languageBasis remain readable");

  for (const item of cases) {
    const invalidBasis = { ...item.row, languageBasis: "not-a-basis" };
    assert.equal((await read(item, invalidBasis)).sourceHistory[item.source][item.reportName].coverage, "unavailable",
      `${item.source} rejects invalid languageBasis`);
    const unknownKey = { ...item.row, unexpected: true };
    assert.equal((await read(item, unknownKey)).sourceHistory[item.source][item.reportName].coverage, "unavailable",
      `${item.source} rejects unknown history keys`);
  }
});

test("source history reports requested dates while receipts retain each provider span and real gaps", async () => {
  const source = "simple-aws";
  const nov = month(source, "2026-11", {
    traffic: report(source, "traffic", "2026-11", [{ date: "2026-11-30", language: "en", path: "/p/nov", views: 4 }], { endDate: "2026-11-30" }),
    sessions: report(source, "sessions", "2026-11", [{ date: "2026-11-30", sessions: 4 }], { endDate: "2026-11-30" }),
    inbound: report(source, "inbound", "2026-11", []), outbound: report(source, "outbound", "2026-11", [])
  });
  const dec = month(source, "2026-12", {
    traffic: report(source, "traffic", "2026-12", [{ date: "2026-12-02", language: "en", path: "/p/dec", views: 21 }], { endDate: "2026-12-06" }),
    sessions: report(source, "sessions", "2026-12", [{ date: "2026-12-02", sessions: 12 }], { endDate: "2026-12-06" }),
    inbound: report(source, "inbound", "2026-12", [], { endDate: "2026-12-06" }), outbound: report(source, "outbound", "2026-12", [], { endDate: "2026-12-06" })
  });
  const response = await makeApi({ source, months: { "2026-11": nov, "2026-12": dec }, start: "2026-11-30", end: "2026-12-02" });
  const traffic = response.sourceHistory[source].traffic;
  assert.equal(traffic.coverage, "complete");
  assert.deepEqual([traffic.startDate, traffic.endDate], ["2026-11-30", "2026-12-02"]);
  assert.deepEqual(traffic.receipts.map(({ startDate, endDate }) => [startDate, endDate]), [
    ["2026-11-01", "2026-11-30"], ["2026-12-01", "2026-12-06"]
  ]);
  const filtered = await makeApi({ source, months: { "2026-12": dec }, start: "2026-12-02", end: "2026-12-02" });
  const filteredTraffic = filtered.sourceHistory[source].traffic;
  assert.deepEqual([filteredTraffic.startDate, filteredTraffic.endDate], ["2026-12-02", "2026-12-02"]);
  assert.equal(filtered.graph.nodes.find(({ id }) => id === source).metrics.find(({ label }) => label === "traffic").value, 21);

  const decGap = month(source, "2026-12", {
    traffic: report(source, "traffic", "2026-12", [{ date: "2026-12-02", language: "en", path: "/p/dec", views: 21 }], { startDate: "2026-12-02", endDate: "2026-12-06" }),
    sessions: report(source, "sessions", "2026-12", [{ date: "2026-12-02", sessions: 12 }], { startDate: "2026-12-02", endDate: "2026-12-06" }),
    inbound: report(source, "inbound", "2026-12", [], { startDate: "2026-12-02", endDate: "2026-12-06" }), outbound: report(source, "outbound", "2026-12", [], { startDate: "2026-12-02", endDate: "2026-12-06" })
  });
  const missingDay = await makeApi({ source, months: { "2026-12": decGap }, start: "2026-12-01", end: "2026-12-02" });
  assert.equal(missingDay.sourceHistory[source].traffic.coverage, "partial");
  assert.equal(missingDay.sourceHistory[source].traffic.rows.length, 1);
});

test("complete empty GA4 reports expose measured zero only for a compatible language scope", async () => {
  const source = "simple-aws";
  const reports = Object.fromEntries(["sessions", "inbound", "outbound"].map((name) => [
    name, report(source, name, "2026-12", [])
  ]));
  reports.traffic = report(source, "traffic", "2026-12", [
    { date: "2026-12-03", language: "en", path: "/p/other-day", views: 21 }
  ]);
  const all = await makeApi({ source, months: { "2026-12": month(source, "2026-12", reports) }, language: "all", start: "2026-12-02", end: "2026-12-02" });
  const node = all.graph.nodes.find(({ id }) => id === source);
  assert.deepEqual(node.metrics.filter(({ label }) => ["traffic", "sessions", "inbound", "outbound"].includes(label))
    .map(({ label, value, unit, coverage }) => ({ label, value, unit, coverage })), [
      { label: "traffic", value: 0, unit: "views", coverage: "complete" },
      { label: "sessions", value: 0, unit: "sessions", coverage: "complete" },
      { label: "outbound", value: 0, unit: "clicks", coverage: "complete" }
    ]);
  const spanish = await makeApi({ source, months: { "2026-12": month(source, "2026-12", reports) }, language: "es", start: "2026-12-02", end: "2026-12-02" });
  assert.equal(spanish.graph.nodes.find(({ id }) => id === source).metrics.some(({ label }) => label === "sessions"), false);
});

test("source history maps canonical robotrunner.io to the Robot Runner graph surface", async () => {
  const source = "simple-aws";
  const reports = Object.fromEntries(["traffic", "sessions", "outbound"].map((name) => [
    name, report(source, name, "2026-12", [])
  ]));
  reports.inbound = report(source, "inbound", "2026-12", [
    { date: "2026-12-02", language: "en", path: "/p/dec", sourceId: "robotrunner.io", medium: "referral", campaign: "unknown", sessions: 4 },
    { date: "2026-12-02", language: "en", path: "/p/dec", sourceId: "robotrunner.guilleojeda.com", medium: "referral", campaign: "unknown", sessions: 2 }
  ]);
  const data = await makeApi({ source, months: { "2026-12": month(source, "2026-12", reports) }, start: "2026-12-02", end: "2026-12-02" });
  assert.equal(data.graph.edges.find(({ source: edgeSource, destination }) =>
    edgeSource === "robot-runner" && destination === "simple-aws")?.value, 6);
});

test("unassigned GA4 activity cannot establish a zero for a selected language", async () => {
  const source = "robot-runner";
  const reports = {
    traffic: report(source, "traffic", "2026-12", [
      { date: "2026-12-02", language: "unassigned", path: "/", views: 7 },
      { date: "2026-12-03", language: "en", path: "/", views: 2 },
      { date: "2026-12-04", language: "en", path: "/", views: 2 },
      { date: "2026-12-04", language: "unassigned", path: "/", views: 7 }
    ])
  };
  const months = { "2026-12": month(source, "2026-12", reports) };
  const read = (day, language) => makeApi({ source, months, start: day, end: day, language });

  const unassigned = await read("2026-12-02", "es");
  assert.equal(unassigned.sourceHistory[source].traffic.coverage, "unknown");
  assert.equal(unassigned.sourceHistory[source].traffic.measuredZero, undefined);
  assert.equal(unassigned.graph.nodes.find(({ id }) => id === source).metrics.some(({ label }) => label === "traffic"), false);

  const all = await read("2026-12-02", "all");
  assert.equal(all.graph.nodes.find(({ id }) => id === source).metrics.find(({ label }) => label === "traffic").value, 7);

  const measured = await read("2026-12-03", "es");
  assert.equal(measured.sourceHistory[source].traffic.measuredZero, true);
  assert.equal(measured.graph.nodes.find(({ id }) => id === source).metrics.find(({ label }) => label === "traffic").value, 0);

  const subtotal = await read("2026-12-04", "en");
  const traffic = subtotal.graph.nodes.find(({ id }) => id === source).metrics.find(({ label }) => label === "traffic");
  assert.equal(subtotal.sourceHistory[source].traffic.coverage, "partial");
  assert.deepEqual([traffic.value, traffic.coverage], [2, "partial"]);
});

test("personal language filters classify unassigned views, landing sessions, and clicks per day", async () => {
  const reportFor = (rows) => ({
    startDate: "2026-12-01", endDate: "2026-12-03", observedAt: "2026-12-10T12:00:00.000Z",
    status: "complete", rows
  });
  const monthValue = {
    schemaVersion: 1, source: "personal-site", month: "2026-12", scopeId: personalScopeId, timeZone: "UTC",
    reports: {
      traffic: reportFor([
        { date: "2026-12-01", language: "unassigned", path: "/", views: 7 },
        { date: "2026-12-02", language: "en", path: "/", views: 2 },
        { date: "2026-12-03", language: "en", path: "/", views: 3 },
        { date: "2026-12-03", language: "unassigned", path: "/", views: 5 }
      ]),
      sessions: reportFor([
        { date: "2026-12-01", sessions: 11 }, { date: "2026-12-02", sessions: 4 }, { date: "2026-12-03", sessions: 11 }
      ]),
      inbound: reportFor([
        { date: "2026-12-01", language: "unassigned", path: "/", sourceId: "unknown-referral", medium: "unknown", campaign: "unknown", sessions: 11 },
        { date: "2026-12-02", language: "en", path: "/", sourceId: "simple-aws", medium: "referral", campaign: "fixture", sessions: 4 },
        { date: "2026-12-03", language: "en", path: "/", sourceId: "simple-aws", medium: "referral", campaign: "fixture", sessions: 5 },
        { date: "2026-12-03", language: "unassigned", path: "/", sourceId: "unknown-referral", medium: "unknown", campaign: "unknown", sessions: 6 }
      ]),
      outbound: reportFor([
        { date: "2026-12-01", language: "unassigned", path: "/", destinationId: "simple-aws", clicks: 13 },
        { date: "2026-12-02", language: "en", path: "/", destinationId: "simple-aws", clicks: 2 },
        { date: "2026-12-03", language: "en", path: "/", destinationId: "simple-aws", clicks: 3 },
        { date: "2026-12-03", language: "unassigned", path: "/", destinationId: "other-external", clicks: 7 }
      ])
    }
  };
  const read = (language) => makeApi({ source: "personal-site", months: { "2026-12": monthValue }, language,
    start: "2026-12-01", end: "2026-12-03" });

  const all = await read("all");
  assert.deepEqual(all.series.map(({ views, sessions, clicks, coverage }) => [views, sessions, clicks, coverage]), [
    [7, 11, 13, { views: "complete", sessions: "complete", clicks: "complete" }],
    [2, 4, 2, { views: "complete", sessions: "complete", clicks: "complete" }],
    [8, 11, 10, { views: "complete", sessions: "complete", clicks: "complete" }]
  ], "Both keeps the unassigned bucket and complete daily coverage");
  assert.equal(all.coverage.traffic, "complete");
  assert.equal(all.graph.edges.find(({ source, destination, language }) =>
    source === "personal-site" && destination === "simple-aws" && language === "en")?.value, 5);

  for (const language of ["en", "es"]) {
    const filtered = await read(language);
    assert.deepEqual(filtered.series.map(({ views, sessions, clicks, coverage }) => [views, sessions, clicks, coverage]), language === "en" ? [
      [null, null, null, { views: "unknown", sessions: "unknown", clicks: "unknown" }],
      [2, 4, 2, { views: "complete", sessions: "complete", clicks: "complete" }],
      [3, 5, 3, { views: "partial", sessions: "partial", clicks: "partial" }]
    ] : [
      [null, null, null, { views: "unknown", sessions: "unknown", clicks: "unknown" }],
      [0, 0, 0, { views: "complete", sessions: "complete", clicks: "complete" }],
      [null, null, null, { views: "unknown", sessions: "unknown", clicks: "unknown" }]
    ], `${language} preserves known values without inventing language zeros`);
    assert.equal(filtered.coverage.traffic, "partial");
    assert.equal(filtered.coverage.inbound, "partial");
    assert.equal(filtered.coverage.outbound, "partial");
  }
  const english = await read("en");
  assert.equal(english.graph.edges.find(({ source, destination, language }) =>
    source === "personal-site" && destination === "simple-aws" && language === "en")?.value, 5,
    "known English outbound clicks remain on their edge");
  assert.equal((await read("es")).graph.edges.some(({ language }) => language === "es"), false,
    "unknown Spanish days do not create zero-valued edges");
});

test("talk node uses published attributable formats with their units and coverage", async () => {
  const source = "simple-aws";
  const reports = Object.fromEntries(["traffic", "sessions", "inbound", "outbound"].map((name) => [
    name, report(source, name, "2026-12", [])
  ]));
  const publicValue = {
    schemaVersion: 1,
    groups: { contentReach: { definitionVersion: 2, results: [
      { format: "recordings", period: "total", language: "all", unit: "views", value: 11, coverage: "partial",
        contributions: [
          { format: "recordings", sourceId: "youtube", language: "en", value: 7, basis: "cumulative", observedAt: "2026-12-10T12:00:00.000Z", partial: true },
          { format: "recordings", sourceId: "youtube", language: "es", value: 4, basis: "cumulative", observedAt: "2026-12-10T12:00:00.000Z" }
        ] },
      { format: "attendance", period: "total", language: "all", unit: "attendances", value: null, coverage: "unavailable",
        contributions: [{ format: "attendance", sourceId: "talk-attendance", language: "en", value: null }] },
      { format: "all", period: "total", language: "all", unit: "views-and-attendances", value: 11, coverage: "partial",
        contributions: [] }
    ] } }
  };
  const data = await makeApi({ source, months: { "2026-12": month(source, "2026-12", reports) },
    start: "2026-12-01", end: "2026-12-28", publicValue });
  const metrics = data.graph.nodes.find(({ id }) => id === "talks").metrics;
  assert.deepEqual(metrics.filter(({ label }) => ["recordings", "attendance"].includes(label)).map((metric) => ({
    label: metric.label, value: metric.value, unit: metric.unit, language: metric.language, coverage: metric.coverage,
    format: metric.format
  })), [
    { label: "recordings", value: 11, unit: "views", language: "all", coverage: "partial", format: "recordings" },
    { label: "attendance", value: null, unit: "attendances", language: "all", coverage: "unavailable", format: "attendance" }
  ]);
  assert.equal(metrics.some(({ value }) => value === 50), false, "full-event context is not used as attributable reach");
});

test("Beehiiv post snapshots expose a publication cohort and lifetime counter as observed", async () => {
  const source = "simple-aws";
  const publicationId = "fixture-publication";
  const language = "en";
  const postStats = {
    startDate: "2026-12-01", endDate: "2026-12-28", observedAt: "2026-12-10T12:00:00.000Z",
    status: "complete", basis: "post-publication-counter", timeZone: "UTC",
    scopeId: editorialHistory.historyScopeId(source, { publicationId, language }),
    rows: [
      { publishedAt: "2026-12-02T12:00:00.000Z", title: "Observed post", language, platform: "web",
        channel: "publication", webViews: 12, email: {}, coverage: "complete", observedAt: "2026-12-10T12:00:00.000Z" },
      { publishedAt: "2026-12-03T12:00:00.000Z", title: "Email only", language, platform: "email",
        channel: "email-promotion", webViews: null, email: { delivered: 100 }, coverage: "complete", observedAt: "2026-12-10T12:00:00.000Z" }
    ]
  };
  const value = month(source, "2026-12", { postStats });
  const data = await makeApi({ source, months: { "2026-12": value }, start: "2026-12-01", end: "2026-12-28",
    inputOverrides: { newsletter: { publicationId, language }, audienceHistory: { [source]: { beehiiv: true } } } });
  const reportValue = data.sourceHistory[source].postStats;
  assert.deepEqual(reportValue.rows.map(({ publishedAt, date }) => ({ publishedAt, date })), [
    { publishedAt: "2026-12-02T12:00:00.000Z", date: "2026-12-02" },
    { publishedAt: "2026-12-03T12:00:00.000Z", date: "2026-12-03" }
  ], "source-history details retain publication and derived cohort dates");
  const metric = data.graph.nodes.find(({ id }) => id === source).metrics.find(({ label }) => label === "postStats");
  assert.deepEqual({ value: metric.value, unit: metric.unit, coverage: metric.coverage, period: metric.period,
    counter: metric.counter, cohortStart: metric.cohortStart, cohortEnd: metric.cohortEnd,
    observedAt: metric.observedAt }, {
    value: 12, unit: "views", coverage: "partial", period: "publication-cohort", counter: "lifetime",
    cohortStart: "2026-12-02", cohortEnd: "2026-12-03", observedAt: "2026-12-10T12:00:00.000Z"
  });
  assert.equal(Object.hasOwn(metric, "start"), false, "a lifetime snapshot does not claim period activity");
  assert.equal(Object.hasOwn(metric, "end"), false, "a lifetime snapshot does not claim period activity");
});

test("recording inventory and observation detail use the active video title without losing linked talk titles", async () => {
  const { createAudienceHistoryQueries } = await import("../infra/audience-history-queries.mjs");
  const range = { start: "2026-12-07", end: "2026-12-08" };
  const observed = "2026-12-07T14:00:00.000Z";
  const report = { id: "manual", timeZone: "UTC", observedAt: observed, periodStart: range.start,
    periodEnd: "2026-12-09", status: "complete" };
  const group = { sourceId: "youtube", reportName: "observation", reports: [report] };
  const video = { id: "video:youtube:VideoPub001", type: "custom", surface: "youtube", language: "es",
    title: "Independent title" };
  const recordings = [
    { id: "VideoPub001", videoId: "VideoPub001", talkIds: [], deliveryIds: [], scope: "attributable", language: "es" },
    { id: "TalkClip001", videoId: "TalkClip001", talkIds: ["talk"], deliveryIds: ["talk/main"], scope: "attributable", language: "es" }
  ];
  const refs = [
    ["activities", { ...video, id: "video:youtube:videoPub001", title: "Other video" }],
    ["activities", video], ["talks", { id: "talk", title: "Linked talk" }],
    ...recordings.map(record => ["recordings", record])
  ];
  const read = async (_, sql) => {
    if (sql.includes("config_reference")) return refs.map(([kind, row]) => [kind, row.id, JSON.stringify(row)]);
    if (sql.includes("count(*)")) return [[2, 0]];
    assert.match(sql, /recording_id/);
    return recordings.map(({ videoId }, i) => [
      "obs-" + i, "recording:" + videoId, "recording-views", null, videoId, null, null, "es", "snapshot",
      i * 27, "views", null, null, null, observed, "{}", "complete", false, null, null, null, null, 1, null, report.id
    ]);
  };
  for (const title of ["Independent title", "Updated title"]) {
    video.title = title;
    const queries = createAudienceHistoryQueries({ read });
    const inventory = await queries.inventory("tx", "recordings", "es");
    const detail = await queries.detail("tx", { group, range });
    const titles = rows => Object.fromEntries(rows.map(row => [row.recordingId, row.title]));
    const expected = { VideoPub001: title, TalkClip001: "Linked talk" };
    assert.deepEqual({ inventory: titles(inventory), detail: titles(detail.rows) }, { inventory: expected, detail: expected });
    assert.deepEqual(Object.fromEntries(detail.rows.map(row => [row.recordingId, row.value])),
      { VideoPub001: 0, TalkClip001: 27 });
  }
});
