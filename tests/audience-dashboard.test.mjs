import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import test from "node:test";
import vm from "node:vm";
import { bundleLambda } from "../scripts/render-infra.mjs";

/*
 * Phase 3 acceptance contract
 *
 * The API is intentionally exercised through the exported CommonJS handler,
 * with S3 and the clock injected by this harness.  The handler accepts the
 * Lambda Function URL v2 event and returns { statusCode, headers, body }.
 * It reads only the following objects:
 *
 *   audience/v1/history/personal-site/YYYY-MM.json
 *   audience/v1/current.json
 *   _content-stats/inputs.json
 *   content-stats/v1/current.json
 *
 * The fixture is the smallest useful graph: a reciprocal pair, an outbound
 * click/session mismatch, a measured zero and an unassigned language row.
 * No provider request is allowed while handling a GET or HEAD.
 */

const requireFromTest = createRequire(import.meta.url);
const reachProjection = requireFromTest("../infra/audience-content-reach.cjs");
const apiPath = new URL("../infra/audience-dashboard-api.cjs", import.meta.url);
let apiBundle;
const uiPath = new URL("../src/scripts/audience-dashboard.js", import.meta.url);
const dataBucket = "audience-test-data";
const historyPrefix = "audience/v1/history/personal-site/";
const currentKey = "audience/v1/current.json";
const inputKey = "_content-stats/inputs.json";
const publicKey = "content-stats/v1/current.json";
const now = "2026-12-01T12:00:00.000Z";

const personalAnalytics = {
  propertyId: "123456789",
  hostname: "guilleojeda.com",
  timeZone: "America/Argentina/Cordoba",
  recordedSince: "2026-01-01"
};
const personalScopeId = createHash("sha256").update(JSON.stringify({
  definitionVersion: 1,
  propertyId: personalAnalytics.propertyId,
  hostname: personalAnalytics.hostname,
  timeZone: personalAnalytics.timeZone,
  recordedSince: personalAnalytics.recordedSince
})).digest("hex");

class DashboardClock extends Date {
  constructor(...parts) {
    super(...(parts.length ? parts : [now]));
  }
  static now() { return Date.parse(now); }
}

function report({ startDate, endDate, observedAt, status = "complete", rows, qualifications }) {
  return {
    startDate,
    endDate,
    observedAt,
    status,
    rows,
    ...(qualifications === undefined ? {} : { qualifications })
  };
}

function trafficRow(date, language, path, views) {
  return { date, language, path, views };
}

function sessionsRow(date, sessions) {
  return { date, sessions };
}

function inboundRow(date, language, sourceId, sessions, medium = "referral", path = "/") {
  return { date, language, path, sourceId, sessions, medium, campaign: "fixture-campaign" };
}

function outboundRow(date, language, destinationId, clicks, path = "/") {
  return { date, language, path, destinationId, clicks };
}

function monthFixture(month, observedAt, { failed = false, denominator = "known" } = {}) {
  const [year, monthIndex] = month.split("-").map(Number);
  const endDate = new Date(Date.UTC(year, monthIndex, 0)).toISOString().slice(0, 10);
  const trafficRows = [
    trafficRow(`${month}-03`, "en", "/", 11),
    trafficRow(`${month}-04`, "es", "/es/", 4),
    trafficRow(`${month}-05`, "unassigned", "/unknown", 2),
    trafficRow(`${month}-06`, "en", "/zero", 0)
  ];
  const sessionsRows = denominator === "missing" ? [] : [sessionsRow(`${month}-07`, denominator === "zero" ? 0 : 10)];
  const body = {
    schemaVersion: 1,
    source: "personal-site",
    month,
    scopeId: personalScopeId,
    timeZone: "America/Argentina/Cordoba",
    reports: {
      traffic: report({
        startDate: `${month}-01`,
        endDate,
        observedAt,
        rows: trafficRows
      }),
      sessions: report({
        startDate: `${month}-01`,
        endDate,
        observedAt,
        status: denominator === "missing" ? "unknown" : "complete",
        rows: sessionsRows
      }),
      inbound: report({
        startDate: `${month}-01`,
        endDate,
        observedAt,
        rows: [
          inboundRow(`${month}-03`, "en", "simple-aws", month === "2026-01" ? 3 : 5, "newsletter", "/"),
          inboundRow(`${month}-04`, "es", "donde-aprendo-aws", 0, "referral", "/es/"),
          inboundRow(`${month}-05`, "unassigned", "unknown-referral", 2, "unknown", "/unknown")
        ]
      }),
      outbound: report({
        startDate: `${month}-01`,
        endDate,
        observedAt,
        rows: [
          outboundRow(`${month}-03`, "en", "simple-aws", month === "2026-02" ? 3 : 2, "/"),
          outboundRow(`${month}-04`, "es", "donde-aprendo-aws", month === "2026-01" ? 3 : 2, "/es/")
        ]
      })
    }
  };
  if (failed) body.reports.inbound.status = "unknown";
  return body;
}

function currentFixture({ groups = null, updatedAt = "2026-12-01T12:00:00.000Z", builderViews = { all: 12, en: 12, es: 0 } } = {}) {
  const articleTitle = "Fixture article";
  const articleId = createHash("sha256").update(JSON.stringify([articleTitle.toLowerCase(), "en"])).digest("hex");
  const phase2Groups = groups ?? {
    articles: {
      definitionVersion: 2,
      basis: "cumulative",
      collectedAt: updatedAt,
      scopeId: "5922a734a7c79cc2d00e2dfa8e38b64aebdf2545a9241efc6f956ffbf32ce01f",
      sources: [
        { id: "caylent", label: "Caylent" },
        { id: "builder-center", label: "AWS Builder Center" },
        { id: "simple-aws", label: "Simple AWS" }
      ],
      counts: { all: 1, en: 1, es: 0 },
      records: [{
        id: articleId,
        title: articleTitle,
        language: "en",
        publishedAt: "2026-01-05",
        publications: [{
          sourceId: "simple-aws",
          title: articleTitle,
          publishedAt: "2026-01-05",
          url: "https://newsletter.simpleaws.dev/p/fixture-article",
          emailOnly: false
        }]
      }]
    },
    talks: {
      definitionVersion: 1,
      basis: "cumulative",
      collectedAt: updatedAt,
      scopeId: "c".repeat(64),
      sources: [{ id: "website-inventory", label: "Website inventory" }],
      counts: { all: 0, en: 0, es: 0 }
    },
    books: {
      definitionVersion: 1,
      basis: "cumulative",
      collectedAt: updatedAt,
      scopeId: "d".repeat(64),
      sources: [{ id: "website-inventory", label: "Website inventory" }],
      counts: { all: 0, en: 0, es: 0 }
    },
    builderArticleViews: {
      definitionVersion: 2,
      basis: "recorded-total",
      provenance: "manual",
      observedAt: "2026-11-16T16:55:37.000Z",
      scopeId: createHash("sha256").update(JSON.stringify({
        definitionVersion: 2,
        family: "builderArticleViews",
        policy: "builder-center-manual-recorded-total-v1",
        source: { id: "builder-center", label: "AWS Builder Center" },
        providerAuthorId: "fixture-builder",
        metric: "recorded-views",
        basis: "recorded-total",
        startDate: "2026-01-06",
        supportedLanguages: ["en", "es"]
      })).digest("hex"),
      source: { id: "builder-center", label: "AWS Builder Center" },
      startDate: "2026-01-06",
      views: builderViews
    }
  };
  return {
    schemaVersion: 1,
    updatedAt,
    groups: phase2Groups,
    articleReachFacts: {
      definitionVersion: 1,
      donde: {
        scopeId: "e".repeat(64),
        observedAt: updatedAt,
        paths: [],
        reports: {},
        indexConfirmed: false
      }
    }
  };
}

function publicFixture({ legacyGroups = currentFixture().groups, builderViews = { all: 12, en: 12, es: 0 } } = {}) {
  const observedAt = legacyGroups.builderArticleViews.observedAt;
  const periods = [
    ["total", "2025-01-01", "2026-11-28"],
    ["7d", "2026-11-22", "2026-11-28"],
    ["30d", "2026-10-30", "2026-11-28"],
    ["90d", "2026-08-31", "2026-11-28"],
    ["12m", "2025-11-29", "2026-11-28"],
    ["ytd", "2026-01-01", "2026-11-28"]
  ];
  const reachResults = [];
  const sourceLanguages = [
    ["caylent", "en"], ["builder-center", "en"], ["builder-center", "es"],
    ["simple-aws", "en"], ["cloudy-things", "en"], ["donde-aprendo-aws", "es"],
    ["aws-for-engineers", "en"]
  ];
  for (const [period, startDate, endDate] of periods) {
    const finite = period !== "total";
    const contribution = (sourceId, language) => {
      if (sourceId === "builder-center" && period === "total") {
        return { sourceId, language, views: builderViews[language], basis: "manual", observedAt, startDate: "2026-01-06" };
      }
      return { sourceId, language, views: null };
    };
    const contributions = sourceLanguages.map(([sourceId, language]) => contribution(sourceId, language));
    const en = contributions.filter(({ language }) => language === "en");
    const es = contributions.filter(({ language }) => language === "es");
    const interval = finite ? { startDate, endDate } : undefined;
    reachResults.push(
      { format: "articles", unit: "views", language: "en", period, views: period === "total" ? builderViews.en : null, coverage: period === "total" ? "partial" : "unavailable", contributions: en, ...(interval ? { interval } : {}) },
      { format: "articles", unit: "views", language: "es", period, views: period === "total" ? builderViews.es : null, coverage: period === "total" ? "partial" : "unavailable", contributions: es, ...(interval ? { interval } : {}) },
      { format: "articles", unit: "views", language: "all", period, views: period === "total" ? builderViews.all : null, coverage: period === "total" ? "partial" : "unavailable", contributions: [...en, ...es], ...(interval ? { interval } : {}) }
    );
  }
  return {
    schemaVersion: 1,
    groups: {
      contentReach: {
        definitionVersion: 1,
        results: reachResults
      },
      ...legacyGroups
    }
  };
}

function protectedInputFixture() {
  // Input 13 selectors only: OAuth values and provider response material never
  // belong in a query-time fixture or in the public projection.
  return {
    schemaVersion: 13,
    definitionVersion: 1,
    sources: [
      { id: "caylent", authorId: "fixture-author", apiKey: "selector-redacted", language: "en", originality: "original" },
      { id: "builder-center", authorId: "fixture-builder" },
      { id: "simple-aws" },
      { id: "cloudy-things", authorName: "Guillermo Ojeda", language: "en" },
      { id: "donde-aprendo-aws" },
      { id: "aws-for-engineers" }
    ],
    curated: { talks: [], books: [] },
    articleInventory: { publications: [], exclusions: [] },
    builderArticleDates: [],
    personalAnalytics,
    newsletter: { id: "simple-aws", publicationId: "fixture-publication", language: "en" }
  };
}

function bodyText(body) {
  if (typeof body === "string") return body;
  if (body instanceof Uint8Array) return Buffer.from(body).toString("utf8");
  return String(body);
}

function s3Error(name, statusCode) {
  const error = new Error(`synthetic ${name}`);
  error.name = name;
  error.Code = name;
  error.$metadata = { httpStatusCode: statusCode };
  return error;
}

function makeApiHarness({ objects = new Map(), failures = new Map() } = {}) {
  assert.ok(existsSync(apiPath),
    "Phase 3 API acceptance expects infra/audience-dashboard-api.cjs to export handler");
  const source = apiBundle ??= bundleLambda(fileURLToPath(apiPath));
  const moduleObject = { exports: {} };
  const getCalls = [];
  const providerCalls = [];

  class GetObjectCommand {
    constructor(input) { this.input = input; }
  }
  class HeadObjectCommand {
    constructor(input) { this.input = input; }
  }
  class S3Client {
    async send(command) {
      const input = command.input ?? {};
      const bucket = input.Bucket;
      const key = input.Key;
      getCalls.push({ bucket, key, command: command.constructor.name });
      if (bucket !== dataBucket) throw new Error(`unexpected bucket ${bucket}`);
      if (failures.has(key)) throw failures.get(key);
      const stored = objects.get(key);
      if (stored === undefined) throw s3Error("NoSuchKey", 404);
      if (command instanceof HeadObjectCommand) {
        return {
          ETag: stored.etag,
          LastModified: new Date(stored.lastModified)
        };
      }
      return {
        ETag: stored.etag,
        LastModified: new Date(stored.lastModified),
        Body: { transformToString: async () => stored.body }
      };
    }
  }

  const sdk = { S3Client, GetObjectCommand, HeadObjectCommand };
  const nativeRequire = (request) => {
    if (request === "@aws-sdk/client-s3") return sdk;
    if (["node:crypto", "node:util"].includes(request)) return requireFromTest(request);
    throw new Error(`unexpected require ${request}`);
  };
  const env = {
    AUDIENCE_DATA_BUCKET: dataBucket,
    AUDIENCE_CURRENT_KEY: currentKey,
    AUDIENCE_HISTORY_PREFIX: historyPrefix,
    AUDIENCE_INPUT_KEY: inputKey,
    AUDIENCE_PUBLIC_KEY: publicKey,
    STATS_BUCKET: dataBucket,
    STATS_INPUT_KEY: inputKey,
    STATS_OUTPUT_KEY: publicKey
  };
  const sandbox = {
    module: moduleObject,
    exports: moduleObject.exports,
    require: nativeRequire,
    process: { env },
    Date: DashboardClock,
    URL,
    URLSearchParams,
    Buffer,
    Uint8Array,
    TextDecoder,
    TextEncoder,
    AbortController,
    AbortSignal,
    setTimeout,
    clearTimeout,
    fetch: async (...args) => {
      providerCalls.push(args);
      throw new Error("query-time provider access is forbidden");
    },
    console: { log() {}, info() {}, warn() {}, error() {} }
  };
  vm.runInNewContext(source, sandbox, { filename: apiPath.pathname });
  assert.equal(typeof moduleObject.exports.handler, "function",
    "the API CommonJS module must export handler");

  function event({ method = "GET", path = "/api/audience", query = {} } = {}) {
    return {
      version: "2.0",
      routeKey: "$default",
      rawPath: path,
      path,
      rawQueryString: new URLSearchParams(query).toString(),
      headers: {},
      requestContext: { http: { method, path, protocol: "HTTP/1.1", sourceIp: "127.0.0.1", userAgent: "phase3-test" } },
      queryStringParameters: query
    };
  }

  async function invoke(options = {}) {
    const response = await moduleObject.exports.handler(event(options), {});
    return {
      ...response,
      headers: Object.fromEntries(Object.entries(response.headers ?? {}).map(([key, value]) => [key.toLowerCase(), value])),
      json() { return JSON.parse(response.body || "{}"); }
    };
  }

  return { invoke, event, getCalls, providerCalls, objects, failures };
}

function stored(value, { etag = `"${createHash("sha256").update(JSON.stringify(value)).digest("hex")}"`, lastModified = now } = {}) {
  return { body: JSON.stringify(value), etag, lastModified };
}

function makeObjects({ inboundFailure = false, missingHistory = false, denominator = "known", current = currentFixture(), publicValue = publicFixture() } = {}) {
  const objects = new Map([
    [`${historyPrefix}2026-01.json`, stored(monthFixture("2026-01", "2026-02-01T12:00:00.000Z", { denominator }), {
      etag: '"history-jan"', lastModified: "Sun, 01 Feb 2026 12:01:00 GMT"
    })],
    [`${historyPrefix}2026-02.json`, stored(monthFixture("2026-02", "2026-03-01T12:00:00.000Z", { denominator }), {
      etag: '"history-feb"', lastModified: "Sun, 01 Mar 2026 12:01:00 GMT"
    })],
    [currentKey, stored(current, {
      etag: '"current-1"', lastModified: "Tue, 01 Dec 2026 12:02:00 GMT"
    })],
    [inputKey, stored(protectedInputFixture(), {
      etag: '"input-1"', lastModified: "2026-03-01T12:00:00.000Z"
    })],
    [publicKey, stored(publicValue, {
      etag: '"public-1"', lastModified: "Tue, 01 Dec 2026 12:03:00 GMT"
    })]
  ]);
  if (missingHistory) objects.delete(`${historyPrefix}2026-02.json`);
  const failures = new Map();
  if (inboundFailure) failures.set(`${historyPrefix}2026-02.json`, s3Error("AccessDenied", 403));
  return { objects, failures };
}

function apiData(response) {
  const value = response.json();
  return value.data ?? value;
}

function graphOf(data) {
  assert.ok(data.graph && typeof data.graph === "object", "dashboard response must include a graph");
  assert.ok(Array.isArray(data.graph.edges), "dashboard graph must expose directed edges");
  return data.graph;
}

function comparisonOf(data) {
  const comparison = data.publicComparison ?? data.comparison ?? data.public?.comparison;
  assert.ok(comparison && typeof comparison === "object", "dashboard response exposes public comparison state");
  return comparison;
}

function reorderKeys(value) {
  if (Array.isArray(value)) return value.map(reorderKeys);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).reverse().map(([key, child]) => [key, reorderKeys(child)]));
}

function comparisonStatus(data) {
  const comparison = comparisonOf(data);
  return comparison.status ?? comparison.state;
}

function edgeBetween(graph, source, destination) {
  return graph.edges.find((edge) =>
    (edge.source ?? edge.from) === source && (edge.destination ?? edge.to) === destination);
}

function allValues(value) {
  if (Array.isArray(value)) return value.flatMap(allValues);
  if (!value || typeof value !== "object") return [value];
  return [value, ...Object.values(value).flatMap(allValues)];
}

test("authenticated GET reads selected months/current/public once and preserves the graph contract", async () => {
  const harness = makeApiHarness(makeObjects());
  const response = await harness.invoke({ query: { start: "2026-01-01", end: "2026-02-28", language: "all" } });
  assert.equal(response.statusCode, 200);
  assert.equal(response.headers["cache-control"], "no-store");
  assert.equal(response.headers.etag, '"current-1"', "response carries the confirmed current-state ETag");
  assert.equal(Date.parse(response.headers["last-modified"]), Date.parse("Tue, 01 Dec 2026 12:02:00 GMT"),
    "Last-Modified is a valid HTTP date for the current state");
  const data = apiData(response);
  const graph = graphOf(data);

  const inbound = edgeBetween(graph, "simple-aws", "personal-site");
  assert.deepEqual(
    { value: inbound?.value, unit: inbound?.unit, language: inbound?.language, basis: inbound?.basis },
    { value: 8, unit: "sessions", language: "en", basis: "observed" },
    "two monthly inbound session rows aggregate without turning sessions into clicks"
  );
  const outbound = edgeBetween(graph, "personal-site", "simple-aws");
  assert.deepEqual(
    { value: outbound?.value, unit: outbound?.unit, language: outbound?.language, basis: outbound?.basis },
    { value: 5, unit: "clicks", language: "en", basis: "observed" },
    "the reciprocal outbound edge remains distinct from inbound sessions"
  );
  assert.ok(edgeBetween(graph, "personal-site", "donde-aprendo-aws"), "the second outbound destination is retained");

  const serialized = JSON.stringify(data);
  assert.match(serialized, /unassigned/, "unknown language remains an explicit unassigned bucket");
  assert.match(serialized, /"value":0|"views":0|"sessions":0/, "measured zero remains zero");
  const publicSummary = data.publicSummary ?? data.public ?? data.publicReach;
  assert.ok(publicSummary,
    "response includes the last public summary without requiring a public/private copy");
  assert.deepEqual(
    publicSummary.groups?.contentReach,
    publicFixture().groups.contentReach,
    "the dashboard reports the confirmed public content-reach projection, not a private reconstruction"
  );
  assert.equal(JSON.stringify(publicSummary).includes(personalScopeId), false,
    "the public summary does not leak private month scope IDs");
  assert.equal(JSON.stringify(publicSummary).includes("/unknown"), false,
    "the public summary does not leak private paths");
  assert.equal(harness.providerCalls.length, 0, "GET does not query providers");
  assert.deepEqual(
    harness.getCalls.map(({ key }) => key).sort(),
    [inputKey, currentKey, publicKey, `${historyPrefix}2026-01.json`, `${historyPrefix}2026-02.json`].sort(),
    "the read path is bounded to selected months, current state, protected selectors, and public summary"
  );
  for (const key of [inputKey, currentKey, publicKey]) {
    assert.equal(harness.getCalls.filter((call) => call.key === key).length, 1,
      `${key} is read once per response`);
  }
});

test("public comparison is semantic: reordered keys are current, changed facts are pending, and unreadable inputs are unverified", async () => {
  const baseline = makeApiHarness(makeObjects());
  const baselineData = apiData(await baseline.invoke({ query: { start: "2026-01-01", end: "2026-02-28", language: "all" } }));
  assert.equal(comparisonStatus(baselineData), "up-to-date");

  const reorderedObjects = makeObjects();
  reorderedObjects.objects.set(publicKey, stored(reorderKeys(publicFixture()), {
    etag: '"public-reordered"', lastModified: "Wed, 02 Dec 2026 12:03:00 GMT"
  }));
  const reordered = makeApiHarness(reorderedObjects);
  const reorderedData = apiData(await reordered.invoke({ query: { start: "2026-01-01", end: "2026-02-28", language: "all" } }));
  assert.equal(comparisonStatus(reorderedData), "up-to-date",
    "JSON key order does not create a false pending publication");

  const changed = currentFixture({
    updatedAt: "2026-12-01T12:00:00.000Z",
    groups: {
      ...currentFixture().groups,
      builderArticleViews: {
        ...currentFixture().groups.builderArticleViews,
        observedAt: "2026-11-16T16:55:37.000Z",
        views: { all: 13, en: 13, es: 0 }
      }
    }
  });
  const pending = makeApiHarness(makeObjects({ current: changed }));
  const pendingData = apiData(await pending.invoke({ query: { start: "2026-01-01", end: "2026-02-28", language: "all" } }));
  assert.equal(comparisonStatus(pendingData), "pending",
    "a same-scope confirmed change is visibly pending rather than silently current");

  const published = makeApiHarness(makeObjects({ current: changed, publicValue: publicFixture({ legacyGroups: changed.groups, builderViews: { all: 13, en: 13, es: 0 } }) }));
  const publishedData = apiData(await published.invoke({ query: { start: "2026-01-01", end: "2026-02-28", language: "all" } }));
  assert.equal(comparisonStatus(publishedData), "up-to-date",
    "after the same changed facts are reflected by publication, comparison returns current");
  const publishedReach = (publishedData.publicSummary ?? publishedData.public).groups.contentReach;
  assert.equal(publishedReach.results.find(({ period, language }) => period === "total" && language === "all").views, 13,
    "the newly published total reflects the changed confirmed contribution");

  const scopeChangedObjects = makeObjects();
  scopeChangedObjects.objects.set(inputKey, stored({
    ...protectedInputFixture(),
    sources: protectedInputFixture().sources.map((source) => source.id === "builder-center"
      ? { ...source, authorId: "another-builder" } : source)
  }, { etag: '"input-scope-changed"' }));
  const scopeChanged = makeApiHarness(scopeChangedObjects);
  const scopeChangedData = apiData(await scopeChanged.invoke({ query: { start: "2026-01-01", end: "2026-02-28", language: "all" } }));
  assert.equal(comparisonStatus(scopeChangedData), "unverified",
    "an input selection/scope change is not misreported as a confirmed pending diff");

  for (const failedKey of [inputKey, currentKey, publicKey]) {
    const failedObjects = makeObjects();
    const failed = makeApiHarness({ objects: failedObjects.objects, failures: new Map([[failedKey, s3Error("AccessDenied", 403)]]) });
    const failedData = apiData(await failed.invoke({ query: { start: "2026-01-01", end: "2026-02-28", language: "all" } }));
    assert.equal(comparisonStatus(failedData), "unverified",
      `${failedKey} read failure does not become a false pending/current assertion`);
  }
});

test("public comparison stays on the published cut when the dashboard clock advances", () => {
  const input = protectedInputFixture();
  input.analytics = {
    id: "simple-aws",
    propertyId: "123456789",
    language: "en",
    hostname: "newsletter.simpleaws.dev",
    articlePathPattern: "/p/[^/]+/?",
    timeZone: "America/Argentina/Cordoba",
    recordedSince: "2026-01-01"
  };
  const configuration = {
    sources: input.sources.map((source) => source.id === "simple-aws"
      ? { id: "simple-aws", publicationId: input.newsletter.publicationId, language: "en" }
      : source),
    analytics: input.analytics,
    articleInventory: input.articleInventory
  };
  const current = currentFixture();
  current.groups.articleViews = {
    definitionVersion: 1,
    records: {
      "7d": {
        basis: "period",
        collectedAt: "2026-12-01T12:00:00.000Z",
        scopeId: reachProjection.articleViewsScopeFingerprint(configuration.analytics, "7d"),
        publication: { id: "simple-aws", label: "Simple AWS", language: "en" },
        timeZone: configuration.analytics.timeZone,
        startDate: "2026-11-22",
        endDate: "2026-11-28",
        views: 4,
        qualifications: []
      }
    }
  };
  const published = reachProjection.makeContentReach(
    configuration, current.groups, input.articleInventory, current.articleReachFacts,
    Date.parse("2026-12-01T12:00:00.000Z")
  );
  const later = reachProjection.projectConfirmedContentReach(
    input, current, published, new Date("2026-12-20T12:00:00.000Z")
  );
  assert.equal(later?.status, "up-to-date",
    "a later wall-clock date does not move the comparison beyond the published report cut");

  const changed = structuredClone(current);
  changed.groups.articleViews.records["7d"].views = 5;
  const changedResult = reachProjection.projectConfirmedContentReach(
    input, changed, published, new Date("2026-12-20T12:00:00.000Z")
  );
  assert.equal(changedResult?.status, "pending",
    "a changed value at the same published cut remains pending");
});

test("HEAD is bodyless and shares GET validators without reading providers", async () => {
  const harness = makeApiHarness(makeObjects());
  const get = await harness.invoke({ query: { start: "2026-02-01", end: "2026-02-28", language: "en" } });
  const callsAfterGet = harness.getCalls.length;
  const head = await harness.invoke({ method: "HEAD", query: { start: "2026-02-01", end: "2026-02-28", language: "en" } });
  assert.equal(head.statusCode, 200);
  assert.equal(head.body ?? "", "", "HEAD never returns the private document body");
  assert.equal(head.headers.etag, get.headers.etag);
  assert.equal(head.headers["last-modified"], get.headers["last-modified"]);
  assert.equal(harness.providerCalls.length, 0);
  assert.ok(harness.getCalls.length >= callsAfterGet, "HEAD may read validators but never a provider");
});

test("missing or unreadable history isolates unknown components without turning the graph into a 404", async () => {
  const missing = makeApiHarness(makeObjects({ missingHistory: true }));
  const missingResponse = await missing.invoke({ query: { start: "2026-02-01", end: "2026-02-28", language: "all" } });
  assert.equal(missingResponse.statusCode, 200);
  assert.ok(allValues(apiData(missingResponse)).some((value) =>
    value === "unknown" || value?.status === "unknown" || value?.coverage === "unknown" || value?.value === null),
  "an absent month is represented as an unknown component");

  const failed = makeApiHarness(makeObjects({ inboundFailure: true }));
  const failedResponse = await failed.invoke({ query: { start: "2026-02-01", end: "2026-02-28", language: "all" } });
  assert.equal(failedResponse.statusCode, 200);
  assert.ok(allValues(apiData(failedResponse)).some((value) =>
    value === "unknown" || value?.status === "unknown" || value?.coverage === "unknown" || value?.value === null),
  "an unreadable month is isolated as an unknown component");
  assert.notEqual(
    JSON.stringify(apiData(missingResponse)),
    JSON.stringify(apiData(failedResponse)),
    "missing history and a failed history read retain distinct diagnostics even when both are unknown"
  );
});

test("a partial activation day displays observed rows without inventing a zero for gaps", async () => {
  const prepared = makeObjects();
  const month = monthFixture("2026-01", "2026-02-01T12:00:00.000Z");
  month.reports.traffic.partialDays = ["2026-01-03", "2026-01-04"];
  prepared.objects.set(`${historyPrefix}2026-01.json`, stored(month));
  const response = await makeApiHarness(prepared).invoke({
    query: { start: "2026-01-03", end: "2026-01-05", language: "en" }
  });
  const data = apiData(response);
  assert.equal(data.coverage.traffic, "partial");
  assert.deepEqual(data.series.map(({ views, coverage }) => [views, coverage.views]), [
    [11, "partial"], [null, "partial"], [0, "complete"]
  ]);
});

test("a 12-month read aggregates large valid objects and isolates an oversized month", async () => {
  const prepared = makeObjects();
  for (let number = 1; number <= 12; number++) {
    const month = `2026-${String(number).padStart(2, "0")}`;
    const body = monthFixture(month, "2027-01-04T12:00:00.000Z");
    body.reports.traffic.rows = Array.from({ length: 10_000 }, (_, index) => ({
      date: `${month}-03`, language: "en", path: `/published-article/${index}`, views: 1
    }));
    const key = `${historyPrefix}${month}.json`;
    prepared.objects.set(key, stored(body));
  }
  const refusedKey = `${historyPrefix}2026-07.json`;
  prepared.objects.get(refusedKey).body += " ".repeat(1024 * 1024);
  const harness = makeApiHarness(prepared);
  const result = await harness.invoke({ query: { start: "2026-01-01", end: "2026-12-31", language: "all" } });
  const data = apiData(result);
  assert.equal(harness.getCalls.length, 15);
  assert.equal(data.series.length, 365);
  assert.equal(data.series.find((row) => row.date === "2026-07-03").views, null);
  assert.equal(data.series.reduce((total, row) => total + (row.views ?? 0), 0), 110_000);
  assert.equal(data.versions.months.find((entry) => entry.month === "2026-07").status, "too-large");
  assert.ok(Buffer.byteLength(result.body) < 100_000, "raw source rows are not returned");
});

test("incompatible history keeps confirmed bytes but does not supply observed traffic in a new scope", async () => {
  const prepared = makeObjects();
  prepared.objects.set(inputKey, stored({
    ...protectedInputFixture(),
    personalAnalytics: { ...personalAnalytics, propertyId: "123456790" }
  }));
  const harness = makeApiHarness(prepared);
  const data = apiData(await harness.invoke({ query: { start: "2026-02-01", end: "2026-02-28", language: "all" } }));
  const oldConnection = edgeBetween(graphOf(data), "simple-aws", "personal-site");
  assert.equal(oldConnection?.value ?? null, null, "confirmed observations of a former selection are unknown here");
  assert.ok(allValues(graphOf(data)).includes("unknown"), "the graph exposes missing current-scope coverage");
  assert.equal((data.publicSummary ?? data.public).groups.contentReach.results[0].views, 12,
    "independent published article reach remains readable");
  assert.ok(prepared.objects.has(`${historyPrefix}2026-02.json`), "reading does not delete previous observations");
});

test("Function URL handler validates path, language, range and method before reading", async () => {
  const harness = makeApiHarness(makeObjects());
  const wrongPath = await harness.invoke({ path: "/api/audience/other" });
  assert.equal(wrongPath.statusCode, 404);
  const wrongLanguage = await harness.invoke({ query: { language: "fr" } });
  assert.equal(wrongLanguage.statusCode, 400);
  const reversedDates = await harness.invoke({ query: { start: "2026-03-01", end: "2026-02-01" } });
  assert.equal(reversedDates.statusCode, 400);
  const tooManyMonths = await harness.invoke({ query: { start: "2024-01-01", end: "2026-02-28" } });
  assert.equal(tooManyMonths.statusCode, 400);
  const post = await harness.invoke({ method: "POST" });
  assert.equal(post.statusCode, 405);
  assert.equal(harness.getCalls.length, 0, "rejected requests do not read private or public objects");
});

test("all-language indirect influence uses the independent full-site denominator, while zero/missing stays unknown", async () => {
  const harness = makeApiHarness(makeObjects());
  const response = await harness.invoke({ query: { start: "2026-01-01", end: "2026-02-28", language: "all" } });
  const graph = graphOf(apiData(response));
  const indirect = graph.indirect ?? graph.estimatedEdges ?? graph.estimates ?? [];
  const values = allValues(indirect);
  const estimate = values.find((value) => value?.source === "simple-aws" &&
    (value.destination ?? value.to) === "donde-aprendo-aws" && value?.value !== null && value?.value !== undefined);
  assert.ok(estimate, "compatible All-language steps expose an indirect estimate");
  assert.equal(estimate.value, 2, "estimate is inbound sessions 8 × outbound clicks 5 / independent site sessions 20");
  assert.equal(estimate.unit, "clicks", "the estimate is labeled clicks, never arrivals or people");
  assert.equal(estimate.basis, "estimated");
  assert.ok(estimate.assumption ?? estimate.rate ?? estimate.denominator,
    "the denominator/rate assumption remains visible");
  const directEdges = graph.edges.filter((edge) => edge.basis === "observed");
  assert.ok(directEdges.some((edge) => edge.unit === "clicks"));
  assert.ok(directEdges.some((edge) => edge.unit === "sessions"));
  assert.ok(directEdges.every((edge) => edge.language === "en" || edge.language === "es" || edge.language === "unassigned"));

  for (const denominator of ["zero", "missing"]) {
    const unknownHarness = makeApiHarness(makeObjects({ denominator }));
    const unknownResponse = await unknownHarness.invoke({ query: { start: "2026-01-01", end: "2026-02-28", language: "all" } });
    const unknownGraph = graphOf(apiData(unknownResponse));
    const unknownValues = allValues(unknownGraph.indirect ?? unknownGraph.estimatedEdges ?? unknownGraph.estimates ?? []);
    assert.ok(unknownValues.some((value) => value === null || value === "unknown" || value?.status === "unknown" || value?.value === null),
      `${denominator} denominator keeps indirect influence unknown`);
    assert.ok(unknownGraph.edges.some((edge) => edge.value === 0 || edge.value === 5),
      `${denominator} denominator preserves measured direct edges`);
  }
});

test("language filters keep source language and do not cross language cohorts", async () => {
  const harness = makeApiHarness(makeObjects());
  const english = graphOf(apiData(await harness.invoke({ query: { start: "2026-01-01", end: "2026-02-28", language: "en" } })));
  const spanish = graphOf(apiData(await harness.invoke({ query: { start: "2026-01-01", end: "2026-02-28", language: "es" } })));
  const enInbound = edgeBetween(english, "simple-aws", "personal-site");
  assert.equal(enInbound?.value, 8);
  assert.equal(enInbound?.language, "en");
  assert.equal(edgeBetween(english, "personal-site", "donde-aprendo-aws"), undefined,
    "English view does not include the Spanish outbound route");
  const esOutbound = edgeBetween(spanish, "personal-site", "donde-aprendo-aws");
  assert.equal(esOutbound?.value, 5);
  assert.equal(esOutbound?.language, "es");
  assert.equal(edgeBetween(spanish, "simple-aws", "personal-site"), undefined,
    "Spanish view does not include the English inbound route");
});

test("Simple AWS search clicks keep their measured window and subscriber stock keeps its date", async () => {
  const publicValue = publicFixture();
  const publication = { id: "simple-aws", label: "Simple AWS", language: "en" };
  publicValue.groups.newsletter = { publication, collectedAt: "2026-03-02T13:00:00.000Z", subscribers: 240 };
  publicValue.groups.articleSearchClicks = { records: { "7d": {
    publication, collectedAt: "2026-03-02T13:00:00.000Z", timeZone: "America/Los_Angeles",
    startDate: "2026-02-22", endDate: "2026-02-28", clicks: 9
  } } };
  const harness = makeApiHarness(makeObjects({ publicValue }));
  const graphFor = async (start, language) => graphOf(apiData(await harness.invoke({ query: {
    start, end: "2026-02-28", language
  } })));
  const matched = await graphFor("2026-02-22", "en");
  const matchedEdge = edgeBetween(matched, "search", "simple-aws");
  assert.equal(matchedEdge.value, 9);
  assert.equal(matchedEdge.unit, "clicks");

  const unmatched = await graphFor("2026-02-20", "all");
  assert.equal(edgeBetween(unmatched, "search", "simple-aws"), undefined);
  const metrics = unmatched.nodes.find((node) => node.id === "simple-aws").metrics;
  const searchMetric = metrics.find((metric) => metric.unit === "clicks");
  assert.equal(searchMetric.start, "2026-02-22");
  assert.equal(searchMetric.end, "2026-02-28");
  const stock = metrics.find((metric) => metric.unit === "subscriptions");
  assert.equal(stock.language, "en");
  assert.equal(stock.observedAt, "2026-03-02T13:00:00.000Z");
  const spanish = await graphFor("2026-02-22", "es");
  assert.ok(spanish.nodes.find((node) => node.id === "simple-aws").metrics.every((metric) => metric.language !== "en"));
});

class Element {
  constructor({ dataset = {}, attributes = {}, textContent = "", value = "", tagName = "div", hidden = false } = {}) {
    this.dataset = { ...dataset };
    this.attributes = new Map(Object.entries(attributes));
    this.textContent = textContent;
    this.value = value;
    this.tagName = tagName.toUpperCase();
    this.hidden = hidden;
    this.disabled = false;
    this.children = [];
    this.parentNode = null;
    this.listeners = new Map();
    this.ownerDocument = null;
  }

  appendChild(child) {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  replaceChildren(...children) {
    this.children = [];
    for (const child of children) this.appendChild(child);
  }

  descendants() { return this.children.flatMap((child) => [child, ...child.descendants()]); }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  addEventListener(name, callback) { this.listeners.set(name, [...(this.listeners.get(name) ?? []), callback]); }
  dispatch(type, init = {}) {
    const event = { type, target: this, currentTarget: this, defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; }, ...init };
    for (const callback of this.listeners.get(type) ?? []) callback(event);
    return event;
  }
  focus() { if (this.ownerDocument) this.ownerDocument.activeElement = this; }
  click() { this.dispatch("click"); }
}

function selectorMatches(element, selector) {
  const match = selector.match(/^\[data-([\w-]+)\]$/);
  if (!match) return false;
  const key = match[1].replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
  return Object.hasOwn(element.dataset, key);
}

function makeDashboardPage({ responseBody, locale = "en", fetchFixture } = {}) {
  const root = new Element({ dataset: { audienceDashboard: "", audienceLocale: locale } });
  const language = root.appendChild(new Element({ dataset: { audienceLanguage: "" }, tagName: "select", value: "all" }));
  const start = root.appendChild(new Element({ dataset: { audienceStart: "" }, tagName: "input", value: "2026-01-01" }));
  const end = root.appendChild(new Element({ dataset: { audienceEnd: "" }, tagName: "input", value: "2026-02-28" }));
  const graph = root.appendChild(new Element({ dataset: { audienceGraph: "" } }));
  const simpleIn = graph.appendChild(new Element({ dataset: { audienceEdge: "", edgeSource: "simple-aws", edgeDestination: "personal-site" }, attributes: { tabindex: "0" }, textContent: "Simple AWS → guilleojeda.com" }));
  const simpleOut = graph.appendChild(new Element({ dataset: { audienceEdge: "", edgeSource: "personal-site", edgeDestination: "simple-aws" }, attributes: { tabindex: "0" }, textContent: "guilleojeda.com → Simple AWS" }));
  const detail = root.appendChild(new Element({ dataset: { audienceEdgeDetail: "" }, attributes: { role: "status", "aria-live": "polite" } }));
  const nodeDetail = root.appendChild(new Element({ dataset: { audienceNodeDetail: "" }, attributes: { role: "status", "aria-live": "polite" } }));
  const status = root.appendChild(new Element({ dataset: { audienceStatus: "" }, attributes: { role: "status", "aria-live": "polite" } }));
  const comparison = root.appendChild(new Element({ dataset: { audienceComparison: "" } }));
  const coverage = root.appendChild(new Element({ dataset: { audienceCoverage: "" } }));
  const indirect = root.appendChild(new Element({ dataset: { audienceIndirect: "" } }));
  const elements = [root, ...root.descendants()];
  const documentRef = {
    activeElement: null,
    querySelector(selector) { return elements.find((element) => selectorMatches(element, selector)) ?? null; },
    querySelectorAll(selector) { return elements.filter((element) => selectorMatches(element, selector)); },
    createElement(tagName) { return new Element({ tagName, ownerDocument: documentRef }); }
  };
  for (const element of elements) element.ownerDocument = documentRef;
  const fetchCalls = [];
  const windowRef = { addEventListener() {}, removeEventListener() {} };
  const context = {
    document: documentRef,
    window: windowRef,
    URL,
    URLSearchParams,
    fetch: async (url, options) => {
      fetchCalls.push({ url: String(url), options });
      if (fetchFixture) return fetchFixture(url);
      return { ok: true, status: 200, json: async () => responseBody };
    },
    console: { log() {}, info() {}, warn() {}, error() {} }
  };
  return { root, language, start, end, graph, simpleIn, simpleOut, detail, nodeDetail, status, comparison, coverage, indirect, fetchCalls, context };
}

test("dashboard graph exposes hover, keyboard and touch-equivalent selection with dates and types", async () => {
  assert.ok(existsSync(uiPath), "Phase 3 browser acceptance expects src/scripts/audience-dashboard.js");
  const body = apiData(await makeApiHarness(makeObjects()).invoke({ query: { start: "2026-01-01", end: "2026-02-28", language: "all" } }));
  const page = makeDashboardPage({ responseBody: body });
  const source = readFileSync(uiPath, "utf8");
  vm.runInNewContext(source, page.context, { filename: uiPath.pathname });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(page.fetchCalls.length, 1, "the browser reads the dedicated API once on load");
  assert.match(page.fetchCalls[0].url, /start=2026-01-01/);
  assert.match(page.fetchCalls[0].url, /end=2026-02-28/);
  assert.match(page.fetchCalls[0].url, /language=all/);

  page.simpleIn.dispatch("pointerenter", { pointerType: "mouse" });
  assert.match(page.detail.textContent, /simple-aws|personal-site/i, "hover reveals source and destination");
  assert.match(page.detail.textContent, /sessions|clicks/i, "hover reveals the edge unit");
  assert.match(page.detail.textContent, /2026-0[12]/, "hover reveals the selected date interval");

  page.simpleIn.focus();
  page.simpleIn.dispatch("keydown", { key: "Enter" });
  page.simpleIn.dispatch("pointerleave", { pointerType: "mouse" });
  assert.match(page.detail.textContent, /simple-aws|personal-site/i, "keyboard selection persists after hover ends");
  page.simpleOut.dispatch("pointerdown", { pointerType: "touch" });
  page.simpleOut.dispatch("pointerup", { pointerType: "touch" });
  assert.match(page.detail.textContent, /clicks/i, "touch selection exposes the outbound edge type");
  assert.match(page.nodeDetail.textContent, /incoming|outgoing|inbound|outbound/i,
    "selecting an edge also leaves the node context available");
});

test("private filters keep the newest choice and the public link crosses origins", async () => {
  const pending = [];
  const page = makeDashboardPage({ locale: "es", fetchFixture: (url) => new Promise((resolve) => {
    const selected = new URL(url, "https://private.example").searchParams.get("language");
    pending.push(() => resolve({ ok: true, json: async () => ({
      range: { start: "2026-01-01", end: "2026-02-28", language: selected },
      graph: { nodes: [], edges: [], indirect: [] }, series: []
    }) }));
  }) });
  vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
  page.language.value = "es";
  page.language.dispatch("change");
  assert.equal(pending.length, 2);
  pending[1]();
  await new Promise((resolve) => setImmediate(resolve));
  pending[0]();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(page.language.value, "es");
  assert.equal(page.comparison.descendants().find((child) => child.tagName === "A").getAttribute("href"),
    "https://guilleojeda.com/es/#content-stats");
});

test("dashboard presents report dates and limitations alongside indirect estimate assumptions", async () => {
  const harness = makeApiHarness(makeObjects());
  const body = apiData(await harness.invoke({ query: { start: "2026-01-01", end: "2026-02-28", language: "all" } }));
  const observedAt = body.versions.reports.traffic[0].observedAt.slice(0, 10);
  body.versions.reports.traffic[0].status = "partial";
  body.versions.reports.traffic[0].qualifications = ["sampled", "thresholding", "other-row"];
  const page = makeDashboardPage({ responseBody: body });
  vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
  await new Promise((resolve) => setImmediate(resolve));

  const visibleText = (element) => element.descendants().map((child) => child.textContent).join(" ");
  const coverage = visibleText(page.coverage);
  assert.ok(coverage.includes(observedAt), "coverage shows the original report observation date");
  assert.match(coverage, /sampl/i);
  assert.match(coverage, /threshold/i);
  assert.match(coverage, /data loss|other row/i);
  const indirect = visibleText(page.indirect);
  assert.match(indirect, /average/i);
  assert.match(indirect, /all languages/i);
  assert.match(indirect, /20\s+(?:site\s+)?sessions/i);
  assert.doesNotMatch(indirect, /site-average-clicks-per-session/);
});

test("Spanish dashboard localizes measurement units and grouped public figures", async () => {
  const body = apiData(await makeApiHarness(makeObjects()).invoke({ query: {
    start: "2026-01-01", end: "2026-02-28", language: "all"
  } }));
  body.publicSummary.groups.contentReach.results.find(({ period, language }) => period === "total" && language === "all").views = 203_597;
  const page = makeDashboardPage({ locale: "es", responseBody: body });
  vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
  await new Promise((resolve) => setImmediate(resolve));

  const publicValues = page.comparison.descendants().map((child) => child.textContent).join(" ");
  assert.match(publicValues, /203\.597 vistas/);
  page.simpleOut.dispatch("keydown", { key: "Enter" });
  assert.match(page.detail.textContent, /5 clics/);
});

