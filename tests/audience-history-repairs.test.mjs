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

test("History exposes dated YouTube captures separately from the 21-item recording catalog", async () => {
  const { createAudienceHistoryQueries } = await import("../infra/audience-history-queries.mjs");
  const range = { start: "2026-12-15", end: "2026-12-17" };
  const videoIds = Array.from({ length: 21 }, (_, index) => `Video${String(index + 1).padStart(3, "0")}`);
  const observedAt = [
    "2026-12-15T22:43:52.788Z", "2026-12-16T00:26:49.030Z", "2026-12-16T01:04:18.862Z",
    "2026-12-16T02:35:56.697Z", "2026-12-16T12:15:40.519Z", "2026-12-17T12:15:40.919Z"
  ];
  const reports = observedAt.map((capture, index) => ({ id: `youtube-${index + 1}`, scopeId: "youtube-scope",
    sliceKey: "2026-12", revision: 1, observedAt: capture, periodStart: "2026-12-01", periodEnd: "2026-12-18",
    status: "complete", timeZone: "UTC", selector: {}, coverage: [{ start: "2026-12-01", end: "2026-12-18", status: "complete" }],
    reportKind: "recordings", provider: "youtube", surfaceId: "youtube" }));
  const recordings = videoIds.map((videoId, index) => ({ id: videoId, videoId, language: index % 2 ? "es" : "en",
    scope: index % 3 === 0 ? "full-event" : "attributable", talkIds: [], deliveryIds: [] }));
  const refs = recordings.flatMap((recording) => [
    ["recordings", recording],
    ["activities", { id: `video:youtube:${recording.videoId}`, title: `Video ${recording.videoId}` }]
  ]);
  const rows = observedAt.flatMap((capture, captureIndex) => videoIds.map((videoId, videoIndex) => [
    `youtube-observation-${captureIndex + 1}-${videoIndex + 1}`, `recording:${videoId}`, "recording-views", null, videoId,
    null, null, recordings[videoIndex].language, "cumulative", captureIndex * 100 + videoIndex, "views", null, null,
    capture, capture, JSON.stringify({ source: "youtube", videoId }), "complete", false, null, null, null, null, 1, null,
    reports[captureIndex].id
  ]));
  const sqlCalls = [];
  const read = async (_, sql, parameters = []) => {
    sqlCalls.push(sql);
    if (sql.includes("config_reference")) return refs.map(([kind, row]) => [kind, row.id, JSON.stringify(row)]);
    const selected = sql.includes("language = :language") ? rows.filter((row) => row[7] === "es") : rows;
    const ordered = [...selected].sort((left, right) => left[14].localeCompare(right[14]) || left[0].localeCompare(right[0]));
    if (sql.includes("count(*)")) return [[selected.length, 0]];
    assert.match(sql, /recording_id/);
    const values = Object.fromEntries(parameters.map((parameter) => [parameter.name,
      parameter.value?.stringValue ?? parameter.value?.longValue ?? parameter.value?.doubleValue]));
    if (values.last_observed !== undefined) {
      return ordered.filter((row) => row[14] > values.last_observed ||
        row[14] === values.last_observed && row[0] > values.last_id);
    }
    return ordered;
  };
  const queries = createAudienceHistoryQueries({ read, pageBytes: 1024 * 1024 });
  const groups = queries.groups(reports, {});
  assert.equal(groups.length, 1, "recording reports are admitted as independent evidence");
  assert.equal(groups[0].sourceId, "youtube");
  assert.equal(groups[0].reportName, "recordings");

  const inventory = await queries.inventory("tx", "recordings", "all");
  const detail = await queries.detail("tx", { group: groups[0], range });
  assert.equal(inventory.length, videoIds.length, "the catalog remains one row per video");
  assert.equal(new Set(inventory.map((row) => row.recordingId)).size, videoIds.length);
  assert.equal(detail.rows.length, 126, "six dated captures of 21 videos remain available");
  assert.equal(new Set(detail.rows.map((row) => row.id)).size, 126, "captures are not collapsed or duplicated");
  assert.equal(new Set(detail.rows.map((row) => row.observedAt)).size, 6, "each capture keeps its observation date");
  assert.equal(detail.total, null, "cumulative captures are evidence rows, not an additive total");
  assert.equal(detail.unit, "views");
  assert.deepEqual(detail.rows[0], {
    id: "youtube-observation-1-1", subjectKey: "recording:Video001", metric: "recording-views", publicationId: null,
    recordingId: "Video001", bookId: null, courseId: null, language: "en", basis: "cumulative", originalValue: 0,
    value: 0, unit: "views", quantityStatus: "complete", status: "complete", reason: null, periodStart: null,
    periodEnd: null, asOf: observedAt[0], observedAt: observedAt[0], provenance: { source: "youtube", videoId: "Video001" },
    coverage: "complete", correctionSet: false, correctedValue: null, revision: 1, retired: false,
    timeZone: "UTC", population: { kind: "recordings", source: "youtube", subject: "recording:Video001" }, providerId: undefined,
    title: "Video Video001", channel: undefined, publishedAt: undefined, period: observedAt[0]
  });

  const spanish = await queries.detail("tx", { group: groups[0], range, language: "es" });
  assert.equal(spanish.page.totalRows, 60, "the real recording language predicate selects only Spanish rows");
  assert.equal(spanish.rows.length, 60);
  assert.ok(spanish.rows.every((row) => row.language === "es"));
  assert.ok(sqlCalls.some((sql) => sql.includes("language = :language")), "recording SQL keeps language selection explicit");

  const pagedQueries = createAudienceHistoryQueries({ read, pageSize: 10, pageBytes: 1024 * 1024 });
  const firstPage = await pagedQueries.detail("tx", { group: groups[0], range });
  assert.equal(firstPage.rows.length, 10);
  assert.ok(firstPage.page.nextCursor, "recording detail exposes a continuation cursor");
  const cursor = firstPage.page.nextCursor;
  const secondPage = await pagedQueries.detail("tx", { group: groups[0], range,
    position: cursor.position, total: cursor.total, totalRows: cursor.totalRows, version: cursor.version,
    quantityUncertain: cursor.quantityUncertain, quantityStatus: cursor.quantityStatus, coverage: cursor.coverage });
  assert.equal(secondPage.rows.length, 10);
  const orderedRows = [...rows].sort((left, right) => left[14].localeCompare(right[14]) || left[0].localeCompare(right[0]));
  assert.equal(secondPage.rows[0].id, orderedRows[10][0], "cursor advances by observed_at and id without duplication");
  assert.equal(new Set([...firstPage.rows, ...secondPage.rows].map((row) => row.id)).size, 20);
});
