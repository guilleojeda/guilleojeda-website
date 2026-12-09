import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import test from "node:test";
import vm from "node:vm";
import { bundleLambda } from "../scripts/render-infra.mjs";

const requireFromTest = createRequire(import.meta.url);
const history = requireFromTest("../infra/audience-history.cjs");
const apiPath = new URL("../infra/audience-dashboard-api.cjs", import.meta.url);
const sourceBucket = "audience-history-repairs";
const inputKey = "_content-stats/inputs.json";
const currentKey = "audience/v1/current.json";
const publicKey = "content-stats/v1/current.json";
const historyPrefix = "audience/v1/history/personal-site/";
const now = "2026-12-12T12:00:00.000Z";

function ga4Selection(source) {
  const values = {
    "simple-aws": { propertyId: "123", hostname: "newsletter.simpleaws.dev", timeZone: "UTC", recordedSince: "2026-01-01" },
    "robot-runner": { propertyId: "456", hostname: "robotrunner.io", timeZone: "UTC", recordedSince: "2026-01-01" }
  };
  return values[source];
}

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

function makeApi({ source, months, language = "all", start = "2026-12-01", end = "2026-12-28" }) {
  const sourceSelection = ga4Selection(source);
  const input = { schemaVersion: 15, audienceHistory: { [source]: { ga4: sourceSelection } } };
  const objects = new Map([
    [inputKey, stored(input)],
    [currentKey, stored({})],
    [publicKey, stored({})]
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
