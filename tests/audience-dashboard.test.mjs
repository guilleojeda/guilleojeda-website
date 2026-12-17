import assert from "node:assert/strict";
import { createHash, webcrypto } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import vm from "node:vm";
import { CALCULATION_VERSION } from "../infra/audience-calculation-version.mjs";
import { buildContentStatsInputs } from "../scripts/build-content-stats-inputs.mjs";
import { bundleLambda } from "../scripts/render-infra.mjs";
import { dondeSignupMonth } from "./fixtures/donde-signup-month.mjs";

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
const { contentObservationCalendarDate, contentObservationDateCompatible, validateOwnerInputs } =
  requireFromTest("../infra/audience-owner-inputs.cjs");
const apiPath = new URL("../infra/audience-dashboard-api.cjs", import.meta.url);
let apiBundle;
const uiPath = new URL("../src/scripts/audience-dashboard.js", import.meta.url);
const dataBucket = "audience-test-data";
const historyPrefix = "audience/v1/history/personal-site/";
const currentKey = "audience/v1/current.json";
const inputKey = "_content-stats/inputs.json";
const inputsKey = "audience/v1/inputs.json";
const publicKey = "content-stats/v1/current.json";
const audienceOrigin = "https://audience.example.test";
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

function publicFixtureV2({
  attendanceCount = 37,
  publicLegacyBuilderViews = { all: 12, en: 12, es: 0 },
  attendanceObservedAt = "2026-11-20T18:00:00.000Z"
} = {}) {
  const legacy = publicFixture({ legacyGroups: currentFixture({ builderViews: publicLegacyBuilderViews }).groups });
  const results = legacy.groups.contentReach.results.flatMap((previous) => {
    const { language, period, interval } = previous;
    const articles = {
      ...previous, value: previous.views,
      contributions: previous.contributions.map((item) => ({ ...item, format: "articles", value: item.views }))
    };
    const noRecording = { format: "recordings", sourceId: "youtube", language: "en", value: null };
    const englishAttendance = { format: "attendance", sourceId: "talk-attendance", language: "en", value: null };
    const coversDelivery = period === "total"
      || interval.startDate <= "2026-11-20" && "2026-11-20" <= interval.endDate;
    if (coversDelivery) {
      Object.assign(englishAttendance, {
        value: attendanceCount, basis: "manual", observedAt: attendanceObservedAt, startDate: "2026-11-20", endDate: "2026-11-20",
        timeZone: "America/Argentina/Cordoba"
      });
      if (period !== "total") englishAttendance.partial = true;
    }
    const recordings = { format: "recordings", period, language, unit: "views", value: null, coverage: "unavailable",
      contributions: language === "es" ? [] : [noRecording], ...(interval ? { interval } : {}) };
    const attendance = { format: "attendance", period, language, unit: "attendances",
      value: language === "es" ? null : englishAttendance.value,
      coverage: language === "es" || !coversDelivery ? "unavailable" : period === "total" ? "complete" : "partial",
      contributions: language === "es" || !coversDelivery ? [] : [englishAttendance], ...(interval ? { interval } : {}) };
    const contributions = [...articles.contributions, ...recordings.contributions, ...attendance.contributions];
    const known = contributions.filter(({ value }) => value !== null);
    const coverage = known.length === 0 ? "unavailable"
      : known.length === contributions.length && known.every(({ partial }) => partial !== true) ? "complete" : "partial";
    const combined = { format: "all", period, language, unit: "views-and-attendances",
      value: known.length ? known.reduce((sum, { value }) => sum + value, 0) : null,
      coverage, ...(interval ? { interval } : {}), contributions };
    return [articles, recordings, attendance, combined];
  });
  return { ...legacy, groups: { ...legacy.groups, contentReach: { definitionVersion: 2, results } } };
}

test("the private API uses only validated public report windows in the graph", async () => {
  const windows = [
    { startDate: "2026-11-01", endDate: "2026-11-10", timeZone: "America/Argentina/Cordoba" },
    { startDate: "2026-11-11", endDate: "2026-11-20", timeZone: "UTC" }
  ];
  const snapshot = publicFixtureV2();
  const rows = snapshot.groups.contentReach.results.filter(({ format, period, language }) =>
    ["articles", "all"].includes(format) && period === "total" && ["en", "all"].includes(language));
  for (const row of rows) {
    const source = row.contributions.find(({ sourceId, language }) => sourceId === "builder-center" && language === "en");
    source.basis = "recorded-total";
    delete source.startDate;
    source.windows = structuredClone(windows);
  }
  const project = async (publicValue) => {
    const harness = makeApiHarness(makeObjects({ publicValue }));
    return apiData(await harness.invoke({ query: { language: "all" } }));
  };
  const metric = (data) => data.graph.nodes.find(({ id }) => id === "builder-center").metrics
    .find(({ label, language }) => label === "Vistas de artículos" && language === "en");
  const valid = await project(snapshot);
  assert.deepEqual(metric(valid).windows, windows);
  assert.ok(valid.publicSummary);

  rows[0].contributions.find(({ sourceId, language }) => sourceId === "builder-center" && language === "en")
    .windows[0].reportId = "private-example";
  const invalid = await project(snapshot);
  assert.equal(invalid.publicSummary, null);
  assert.equal(metric(invalid), undefined);
  assert.doesNotMatch(JSON.stringify(invalid), /private-example/);
});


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

function protectedInput14Fixture() {
  const input = protectedInputFixture();
  return {
    ...input,
    schemaVersion: 14,
    curated: {
      talks: [{
        id: "synthetic-talk-1/synthetic-delivery-1",
        kind: "talk",
        status: "delivered",
        language: "en",
        delivery: {
          earliest: "2026-11-20",
          latest: "2026-11-20",
          mode: "online"
        }
      }],
      books: []
    },
    audienceReach: {
      builderAuthority: "private",
      recordings: [{
        videoId: "QKM876A_AM4",
        talkIds: ["synthetic-talk-1"],
        language: "en",
        scope: "attributable",
        evidence: "Synthetic owner-confirmed recording."
      }]
    }
  };
}

function manualInputsFixture({
  builderViews = { en: 242, es: 3198 },
  selectedBuilder = "builder-fixture-a",
  attendanceCount = 37,
  attendanceObservedAt = "2026-11-20T18:00:00.000Z"
} = {}) {
  return {
    schemaVersion: 1,
    observations: [
      {
        id: "builder-fixture-a",
        metric: "builder-article-views",
        sourceId: "builder-center",
        scopeId: reachProjection.manualBuilderArticleViewsScopeFingerprint({ authorId: "fixture-builder" }),
        observedAt: "2026-11-16T16:55:37.000Z",
        startDate: "2026-01-06",
        views: builderViews,
        provenance: "manual"
      },
      {
        id: "attendance-fixture-a",
        metric: "talk-attendance",
        deliveryIds: ["synthetic-talk-1/synthetic-delivery-1"],
        count: attendanceCount,
        observedAt: attendanceObservedAt,
        source: "owner-observation",
        evidence: "Observación sintética del propietario",
        coverage: "complete"
      }
    ],
    publicSelection: {
      builderArticleViews: selectedBuilder,
      talkAttendance: ["attendance-fixture-a"],
      recordingViews: []
    },
    effort: [
      {
        id: "talk-effort-fixture",
        talkId: "synthetic-talk-1",
        deliveryId: null,
        preparationMinutes: 90,
        deliveryMinutes: null,
        travelMinutes: null
      },
      {
        id: "delivery-effort-fixture",
        talkId: "synthetic-talk-1",
        deliveryId: "synthetic-talk-1/synthetic-delivery-1",
        preparationMinutes: null,
        deliveryMinutes: 45,
        travelMinutes: 0
      }
    ]
  };
}

const phase5LinkedInArticleUrl = "https://www.linkedin.com/pulse/verified-article-123";

function phase5ProtectedInputFixture() {
  const input = protectedInput14Fixture();
  return {
    ...input,
    articleInventory: {
      publications: [{
        sourceId: "linkedin-articles",
        title: "Verified article",
        language: "en",
        publishedAt: "2026-10-01",
        url: phase5LinkedInArticleUrl
      }],
      exclusions: []
    },
    curated: {
      ...input.curated,
      books: [{ id: "nodejs-on-aws", status: "published", language: "en" }],
      courses: [{ id: "deploying-on-aws", status: "published", language: "en" }]
    }
  };
}

function contentPerformanceRow({
  id,
  sourceId,
  contentId,
  measure,
  language = "en",
  value,
  startDate = "2026-11-01",
  endDate = "2026-11-30",
  timeZone = "UTC",
  observedAt = "2026-12-01T12:00:00.000Z",
  source = "owner-observation",
  evidence = "Owner-backed Phase 5 fixture",
  coverage = "complete"
}) {
  return {
    id,
    metric: "content-performance",
    sourceId,
    contentId,
    measure,
    language,
    value,
    startDate,
    endDate,
    timeZone,
    observedAt,
    source,
    evidence,
    coverage
  };
}

function phase5ContentPerformanceRows({ articleViews = 121 } = {}) {
  return [
    contentPerformanceRow({
      id: "content-performance-linkedin-article",
      sourceId: "linkedin-articles",
      contentId: phase5LinkedInArticleUrl,
      measure: "article-views",
      value: articleViews,
      source: "linkedin-native",
      evidence: "LinkedIn article report; reported views include email distribution"
    }),
    contentPerformanceRow({
      id: "content-performance-linkedin-impressions",
      sourceId: "linkedin-articles",
      contentId: "urn:li:share:phase5-post",
      measure: "post-impressions",
      value: 310,
      source: "linkedin-native",
      evidence: "LinkedIn native post report"
    }),
    contentPerformanceRow({
      id: "content-performance-linkedin-reached",
      sourceId: "linkedin-articles",
      contentId: "urn:li:share:phase5-post",
      measure: "members-reached",
      value: 205,
      source: "linkedin-native",
      evidence: "LinkedIn native post report"
    }),
    contentPerformanceRow({
      id: "content-performance-linkedin-clicks",
      sourceId: "linkedin-articles",
      contentId: "urn:li:share:phase5-post",
      measure: "clicks",
      value: 18,
      source: "linkedin-native",
      evidence: "LinkedIn native post report"
    }),
    contentPerformanceRow({
      id: "content-performance-linkedin-followers",
      sourceId: "linkedin-articles",
      contentId: "profile:linkedin:guille-ojeda",
      measure: "followers",
      value: 9,
      source: "linkedin-native",
      evidence: "LinkedIn native profile report"
    }),
    contentPerformanceRow({
      id: "content-performance-book-sales",
      sourceId: "books",
      contentId: "nodejs-on-aws",
      measure: "sales",
      value: 3,
      source: "bookstore-owner-report",
      evidence: "Owner-backed book sales report"
    }),
    contentPerformanceRow({
      id: "content-performance-course-learners",
      sourceId: "course",
      contentId: "deploying-on-aws",
      measure: "learners",
      value: 12,
      source: "course-platform-owner-report",
      evidence: "Owner-backed course learner report"
    })
  ];
}

function phase5ManualInputsFixture({ articleViews = 121, publicArticle = true } = {}) {
  const base = manualInputsFixture();
  return {
    ...base,
    observations: [...base.observations, ...phase5ContentPerformanceRows({ articleViews })],
    publicSelection: {
      ...base.publicSelection,
      contentPerformance: publicArticle ? ["content-performance-linkedin-article"] : []
    }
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

function makeApiHarness({
  objects = new Map(),
  failures = new Map(),
  ambiguousPut = false,
  ambiguousPutBody,
  uncertainReadFailure = false,
  publishFailure,
  clockAt = now
} = {}) {
  assert.ok(existsSync(apiPath),
    "Phase 3 API acceptance expects infra/audience-dashboard-api.cjs to export handler");
  const source = apiBundle ??= bundleLambda(fileURLToPath(apiPath));
  const moduleObject = { exports: {} };
  const getCalls = [];
  const putCalls = [];
  const invokeCalls = [];
  const providerCalls = [];

  class GetObjectCommand {
    constructor(input) { this.input = input; }
  }
  class HeadObjectCommand {
    constructor(input) { this.input = input; }
  }
  class PutObjectCommand {
    constructor(input) { this.input = input; }
  }
  class S3Client {
    async send(command) {
      const input = command.input ?? {};
      const bucket = input.Bucket;
      const key = input.Key;
      if (bucket !== dataBucket) throw new Error(`unexpected bucket ${bucket}`);
      if (failures.has(key)) throw failures.get(key);
      if (command instanceof PutObjectCommand) {
        const previous = objects.get(key);
        const body = typeof input.Body === "string"
          ? input.Body
          : Buffer.from(input.Body ?? "").toString("utf8");
        putCalls.push({ bucket, key, body, ifMatch: input.IfMatch, ifNoneMatch: input.IfNoneMatch,
          contentType: input.ContentType });
        if (input.IfMatch && (!previous || input.IfMatch !== previous.etag)) {
          throw s3Error("PreconditionFailed", 412);
        }
        if (input.IfNoneMatch === "*" && previous) throw s3Error("PreconditionFailed", 412);
        const etag = `"${createHash("sha256").update(body).digest("hex")}"`;
        objects.set(key, {
          body: ambiguousPutBody === undefined ? body : ambiguousPutBody,
          etag,
          lastModified: now
        });
        if (ambiguousPut) throw new Error("synthetic uncertain S3 response");
        return { ETag: etag };
      }
      getCalls.push({ bucket, key, command: command.constructor.name });
      if (uncertainReadFailure && key === inputsKey && putCalls.length > 0) {
        throw s3Error("AccessDenied", 403);
      }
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

  class InvokeCommand {
    constructor(input) { this.input = input; }
  }
  class LambdaClient {
    async send(command) {
      invokeCalls.push(command.input ?? {});
      if (publishFailure) throw publishFailure;
      return { StatusCode: 202 };
    }
  }

  const sdk = { S3Client, GetObjectCommand, HeadObjectCommand, PutObjectCommand };
  const lambdaSdk = { LambdaClient, InvokeCommand };
  const nativeRequire = (request) => {
    if (request === "@aws-sdk/client-s3") return sdk;
    if (request === "@aws-sdk/client-lambda") return lambdaSdk;
    if (["node:crypto", "node:util"].includes(request)) return requireFromTest(request);
    throw new Error(`unexpected require ${request}`);
  };
  const env = {
    AUDIENCE_DATA_BUCKET: dataBucket,
    AUDIENCE_CURRENT_KEY: currentKey,
    AUDIENCE_HISTORY_PREFIX: historyPrefix,
    AUDIENCE_ORIGIN: audienceOrigin,
    AUDIENCE_COLLECTOR_ARN: "arn:aws:lambda:us-east-1:123456789012:function:fixture-audience-worker",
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
    Date: class extends DashboardClock {
      constructor(...parts) { super(...(parts.length ? parts : [clockAt])); }
      static now() { return Date.parse(clockAt); }
    },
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

  function event({ method = "GET", path = "/api/audience", query = {}, headers = {}, body } = {}) {
    return {
      version: "2.0",
      routeKey: "$default",
      rawPath: path,
      path,
      rawQueryString: new URLSearchParams(query).toString(),
      headers,
      body,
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

  return { invoke, event, getCalls, putCalls, invokeCalls, providerCalls, objects, failures };
}

function stored(value, { etag = `"${createHash("sha256").update(JSON.stringify(value)).digest("hex")}"`, lastModified = now } = {}) {
  return { body: JSON.stringify(value), etag, lastModified };
}

function makeObjects({
  inboundFailure = false,
  missingHistory = false,
  denominator = "known",
  current = currentFixture(),
  publicValue = publicFixture(),
  manualInputs = manualInputsFixture(),
  protectedInput = protectedInputFixture()
} = {}) {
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
    [inputKey, stored(protectedInput, {
      etag: '"input-1"', lastModified: "2026-03-01T12:00:00.000Z"
    })],
    [inputsKey, stored(manualInputs, {
      etag: '"manual-inputs-1"', lastModified: "Tue, 01 Dec 2026 12:04:00 GMT"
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

function inputData(response) {
  const value = response.json();
  const data = value.data ?? value;
  return data.input ?? data.document ?? data;
}

function jsonRequest(body, {
  method = "PUT",
  path = "/api/audience/inputs",
  etag,
  origin = audienceOrigin,
  contentType = "application/json",
  bodyHash = true
} = {}) {
  const rawBody = JSON.stringify(body);
  const headers = { origin };
  if (contentType !== undefined) headers["content-type"] = contentType;
  if (etag !== undefined) headers["if-match"] = etag;
  else if (method === "PUT") headers["if-none-match"] = "*";
  if (bodyHash === true) headers["x-amz-content-sha256"] = createHash("sha256").update(rawBody).digest("hex");
  if (typeof bodyHash === "string") headers["x-amz-content-sha256"] = bodyHash;
  return { method, path, headers, body: rawBody };
}

function assertAcceptedWrite(response, label) {
  assert.ok([200, 201, 202, 204].includes(response.statusCode),
    `${label} accepts a successful write response (got ${response.statusCode})`);
}

function fetchHeaders(values = {}) {
  const normalized = Object.fromEntries(Object.entries(values).map(([key, value]) => [key.toLowerCase(), value]));
  return { ...values, get(name) { return normalized[String(name).toLowerCase()] ?? null; } };
}

async function untilEditorUpdates(isReady, detail) {
  const deadline = Date.now() + 1500;
  while (!isReady() && Date.now() < deadline) await delay(5);
  assert.ok(isReady(), detail);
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
  assert.equal(data.sourceHistory["personal-site"], undefined, "the daily personal-site series already supplies these facts");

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

test("article evidence renders partial known native units without admitting exclusions", async () => {
  const versions = { configRevision: "n".repeat(40), dataRevision: 19, calculationVersion: CALCULATION_VERSION };
  const id = "article:native-partial:es";
  const exclusions = [
    { contentId: "native-positive", publicationId: "native-positive", knownValue: 7, value: 7, status: "partial", quantityStatus: "partial", coverage: "partial", basis: "snapshot",
      language: "es", timeZone: "UTC", period: { start: "2026-01-01", endExclusive: "2026-01-31" }, population: "article:donde-aprendo-aws:native-positive:es", unit: "article-views", reason: "observation-partial", evidenceKind: "observation" },
    { contentId: "native-zero", publicationId: "native-zero", knownValue: 0, value: null, status: "unknown", quantityStatus: "unknown", coverage: "partial", basis: "snapshot",
      language: "es", timeZone: "UTC", period: { start: "2026-01-01", endExclusive: "2026-01-31" }, population: "article:donde-aprendo-aws:native-zero:es", unit: "article-views", reason: "observation-partial", evidenceKind: "observation" },
    { contentId: "click-positive", publicationId: "click-positive", knownValue: 9, value: 9, status: "partial", quantityStatus: "partial", coverage: "partial", basis: "observed",
      language: "es", timeZone: "UTC", period: { start: "2026-01-01", endExclusive: "2026-01-31" }, population: "article:donde-aprendo-aws:click-positive:es", unit: "clicks", languageBases: ["native"], languageBasis: "native", reason: "partial", evidenceKind: "traffic" },
    { contentId: "click-complete", publicationId: "click-complete", knownValue: 22, value: 22, status: "complete", quantityStatus: "complete", coverage: "complete", basis: "observed",
      language: "es", languageBases: ["path"], languageBasis: "path", timeZone: "America/Argentina/Cordoba", period: { start: "2026-01-01", endExclusive: "2026-01-31" },
      population: "article:donde-aprendo-aws:click-complete:es", unit: "clicks", reason: "mismatched-coverage", evidenceKind: "rate-exclusion" },
    { contentId: "click-zero-unknown", publicationId: "click-zero-unknown", knownValue: 0, value: null, status: "unknown", quantityStatus: "unknown", coverage: "complete", basis: "observed",
      language: "es", languageBases: ["native"], languageBasis: "native",
      timeZone: "America/Argentina/Cordoba", period: { start: "2026-01-01", endExclusive: "2026-01-31" }, population: "article:donde-aprendo-aws:click-zero-unknown:es",
      unit: "clicks", reason: "unresolved-language-quantity", evidenceKind: "rate-exclusion",
      unresolvedMeasurement: { knownValue: 0, value: null, status: "unknown", quantityStatus: "unknown", coverage: "complete", basis: "observed",
        language: "unassigned", languageBases: ["legacy"], languageBasis: "legacy", timeZone: "America/Argentina/Cordoba",
        period: { start: "2026-01-01", endExclusive: "2026-01-31" }, population: "article:donde-aprendo-aws:click-zero-unknown:unassigned", unit: "clicks" } },
    { contentId: "click-invalid-unit", publicationId: "click-invalid-unit", knownValue: 22, value: 22, status: "complete", quantityStatus: "complete", coverage: "complete", basis: "observed",
      language: "es", languageBases: ["path"], languageBasis: "path", timeZone: "America/Argentina/Cordoba", period: { start: "2026-01-01", endExclusive: "2026-01-31" },
      population: "article:donde-aprendo-aws:click-invalid-unit:es", reason: "mismatched-coverage", evidenceKind: "rate-exclusion" },
    { contentId: "click-invalid-language", publicationId: "click-invalid-language", knownValue: 22, value: 22, status: "complete", quantityStatus: "complete", coverage: "complete", basis: "observed",
      languageBases: ["path"], languageBasis: "path", timeZone: "America/Argentina/Cordoba", period: { start: "2026-01-01", endExclusive: "2026-01-31" },
      population: "article:donde-aprendo-aws:click-invalid-language:es", unit: "clicks", reason: "mismatched-coverage", evidenceKind: "rate-exclusion" },
    { contentId: "click-unknown", publicationId: "click-unknown", knownValue: null, value: null, status: "unknown", quantityStatus: "unknown", coverage: "partial", basis: "observed",
      language: "es", timeZone: "UTC", period: { start: "2026-01-01", endExclusive: "2026-01-31" }, population: "article:donde-aprendo-aws:click-unknown:es", unit: "clicks", reason: "partial", evidenceKind: "traffic" },
    { contentId: "unassigned-quantity", publicationId: "unassigned-quantity", knownValue: 7, value: 7, status: "partial", quantityStatus: "partial", coverage: "complete", basis: "observed",
      language: "es", timeZone: "UTC", period: { start: "2026-01-01", endExclusive: "2026-01-31" }, population: "article:donde-aprendo-aws:unassigned-quantity:es", languageBases: ["native"], languageBasis: "native",
      unresolvedMeasurement: { value: 5, status: "complete", quantityStatus: "complete", coverage: "complete", basis: "observed",
        language: "unassigned", languageBases: ["legacy"], languageBasis: "legacy", timeZone: "UTC", period: { start: "2026-01-01", endExclusive: "2026-01-31" },
        population: "article:donde-aprendo-aws:unassigned-quantity:unassigned", unit: "article-views", observedAt: "2026-02-01T00:00:00Z" },
      unit: "article-views", reason: "unresolved-language-quantity", evidenceKind: "traffic" },
    { contentId: "unassigned-zero-null", publicationId: "unassigned-zero-null", knownValue: 7, value: 7, status: "partial", quantityStatus: "partial", coverage: "complete", basis: "observed",
      language: "es", timeZone: "UTC", period: { start: "2026-01-01", endExclusive: "2026-01-31" }, population: "article:donde-aprendo-aws:unassigned-zero-null:es", languageBases: ["native"], languageBasis: "native", unit: "article-views",
      unresolvedMeasurement: { knownValue: 0, value: null, status: "unknown", quantityStatus: "unknown", coverage: "complete", basis: "observed", language: "unassigned",
        languageBases: ["legacy"], languageBasis: "legacy", timeZone: "UTC", period: { start: "2026-01-01", endExclusive: "2026-01-31" },
        population: "article:donde-aprendo-aws:unassigned-zero-null:unassigned", unit: "article-views" }, reason: "unresolved-language-quantity", evidenceKind: "traffic" },
    { contentId: "unassigned-invalid-unit", publicationId: "unassigned-invalid-unit", knownValue: 7, value: 7, status: "partial", quantityStatus: "partial", coverage: "complete", basis: "observed",
      language: "es", timeZone: "UTC", period: { start: "2026-01-01", endExclusive: "2026-01-31" }, population: "article:donde-aprendo-aws:unassigned-invalid-unit:es", unit: "article-views",
      unresolvedMeasurement: { value: 5, status: "complete", quantityStatus: "complete", coverage: "complete", basis: "observed", language: "unassigned", languageBases: ["legacy"], languageBasis: "legacy",
        timeZone: "UTC", period: { start: "2026-01-01", endExclusive: "2026-01-31" }, population: "article:donde-aprendo-aws:unassigned-invalid-unit:unassigned" }, reason: "unresolved-language-quantity", evidenceKind: "traffic" },
    { contentId: "unassigned-invalid-language", publicationId: "unassigned-invalid-language", knownValue: 7, value: 7, status: "partial", quantityStatus: "partial", coverage: "complete", basis: "observed",
      language: "es", timeZone: "UTC", period: { start: "2026-01-01", endExclusive: "2026-01-31" }, population: "article:donde-aprendo-aws:unassigned-invalid-language:es", unit: "article-views",
      unresolvedMeasurement: { value: 5, status: "complete", quantityStatus: "complete", coverage: "complete", basis: "observed", languageBases: ["legacy"], languageBasis: "legacy",
        timeZone: "UTC", period: { start: "2026-01-01", endExclusive: "2026-01-31" }, population: "article:donde-aprendo-aws:unassigned-invalid-language:unassigned", unit: "article-views" }, reason: "unresolved-language-quantity", evidenceKind: "traffic" }
  ];
  const activity = { id, type: "article", surface: "donde-aprendo-aws", language: "es", title: "Artículo parcial nativo",
    baseline: { value: 4, sampleSize: 1, status: "complete", unit: "views", evidence: {
      articleBasis: "strict", sum: 4, mean: 4, median: 4, zeros: 0, sampleSize: 1,
      samples: [{ contentId: "measured-sample", publicationId: "measured-sample", value: 4, unit: "views" }],
      exclusions, outboundRates: [], evidencePage: { page: 1, limit: 100,
        samples: { total: 1, nextPage: null }, exclusions: { total: 12, nextPage: null } } } },
    forecast: { reach: { value: 4, status: "complete", unit: "views" }, edges: [], growth: {} } };
  const graph = { range: { start: "2026-01-01", end: "2026-02-28", language: "all" }, graph: { nodes: [], edges: [] } };
  const makePage = () => makeDashboardPage({ locale: "en", responseBody: graph, fetchFixture: async (url) => {
    const parsed = new URL(String(url), audienceOrigin);
    if (parsed.pathname !== "/api/audience/forecast") return { ok: true, status: 200, headers: fetchHeaders(), json: async () => graph };
    return { ok: true, status: 200, headers: fetchHeaders(), json: async () => toV5ForecastResponse({ versions, query: { articleBasis: "strict" },
      activities: [activity], ranking: [{ id, value: 4, unit: "views", status: "complete", rank: 1 }],
      rankings: { total: [{ id, value: 4, unit: "views", status: "complete", rank: 1 }], "per-hour": [] } }) };
  } });
  for (const locale of ["en", "es"]) {
    const page = makePage();
    page.root.setAttribute("data-audience-read-only", "");
    page.root.dataset.audienceLocale = locale;
    vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
    page.forecastMode.value = "comparison";
    page.forecastMode.dispatch("change");
    await untilEditorUpdates(() => forecastRowFor(page, id), `${locale} native partial row rendered`);
    forecastRowFor(page, id).descendants().find((element) => element.tagName === "BUTTON").click();
    await untilEditorUpdates(() => /native-positive/.test(forecastText(page.forecastSelection)), `${locale} exclusions rendered`);
    const textValue = forecastText(page.forecastSelection);
    const evidenceRow = (contentId) => forecastText(page.forecastSelection.descendants().find((element) =>
      element.tagName === "LI" && forecastText(element).includes(contentId)));
    const prefix = locale === "es" ? "Registro parcial" : "Recorded partial";
    const nativeUnit = locale === "es" ? "vistas del artículo" : "article views";
    const incompleteLabel = locale === "es" ? "Esta medición está incompleta" : "This measurement is incomplete";
    assert.ok(evidenceRow("native-positive").includes(`7 ${nativeUnit}`));
    assert.ok(evidenceRow("native-positive").includes(locale === "es" ? "Parcial" : "Partial"));
    assert.ok(evidenceRow("native-zero").includes(locale === "es" ? "Subtotal registrado: 0" : "Recorded subtotal: 0"));
    assert.ok(evidenceRow("click-positive").includes(`9 ${locale === "es" ? "clics" : "clicks"}`));
    assert.ok(evidenceRow("click-complete").includes(`22 ${locale === "es" ? "clics" : "clicks"}`));
    assert.equal(evidenceRow("click-complete").includes(prefix), false);
    assert.ok(evidenceRow("click-complete").includes(locale === "es" ? "Completa" : "Complete"));
    assert.ok(evidenceRow("click-zero-unknown").includes(locale === "es" ? "Subtotal registrado: 0" : "Recorded subtotal: 0"));
    assert.ok(evidenceRow("unassigned-zero-null").includes(locale === "es" ? "Subtotal registrado: 0" : "Recorded subtotal: 0"));
    assert.ok(evidenceRow("unassigned-invalid-unit").includes(incompleteLabel));
    assert.ok(evidenceRow("unassigned-invalid-language").includes(incompleteLabel));
    assert.ok(evidenceRow("click-invalid-unit").includes(incompleteLabel));
    assert.equal(evidenceRow("click-invalid-unit").includes(`22 ${locale === "es" ? "vistas" : "views"}`), false);
    assert.ok(evidenceRow("click-invalid-language").includes(incompleteLabel));
    assert.equal(evidenceRow("click-invalid-language").includes(locale === "es" ? "Español" : "Spanish"), false);
    assert.ok(evidenceRow("click-unknown").includes(locale === "es" ? "Desconocido" : "Unknown"));
    assert.equal(evidenceRow("click-unknown").includes(`${prefix}: 0`), false);
    assert.ok(evidenceRow("native-positive").includes(locale === "es"
      ? "La observación tiene cobertura parcial" : "The observation has partial coverage"));
    assert.ok(evidenceRow("unassigned-quantity").includes(locale === "es"
      ? "Una cantidad medida no tiene idioma confirmado" : "A measured quantity has no confirmed language"));
    assert.ok(evidenceRow("unassigned-quantity").includes(locale === "es" ? "Base del idioma" : "Language basis"));
    assert.ok(evidenceRow("unassigned-quantity").includes(locale === "es" ? "Origen del idioma no registrado" : "Language origin not recorded"));
    assert.ok(evidenceRow("unassigned-quantity").includes(`5 ${nativeUnit}`));
    assert.doesNotMatch(textValue, /article-views/);
    assert.doesNotMatch(textValue, /Outbound clicks|Clics de salida/);
    assert.match(textValue, /Sample: 1|Muestra: 1/);
    assert.doesNotMatch(textValue, /Sample: 4|Muestra: 4/);
    assert.ok(page.fetchCalls.every(({ options }) => (options.method ?? "GET") === "GET"), `${locale} remains read-only`);
    page.forecastMode.value = "history";
    page.forecastMode.dispatch("change");
  }
});

test("phase 5 reads corrected signup history independently from current state and filters account language", async () => {
  const { source, month } = dondeSignupMonth;
  const key = `audience/v1/history/${source}/${month}.json`;
  const selection = { ...protectedInput14Fixture(), schemaVersion: 15,
    audienceHistory: { [source]: { signups: true } } };
  const signupReport = (snapshot) => snapshot.reports["verified-signups"];
  const { objects, failures } = makeObjects({ protectedInput: selection });
  objects.set(key, stored(dondeSignupMonth));
  const harness = makeApiHarness({ objects, failures, clockAt: "2026-12-12T12:00:00.000Z" });
  const request = (language) => harness.invoke({ query: { start: "2026-12-06", end: "2026-12-08", language } });
  const reportFrom = (data) => data.sourceHistory?.[source]?.["verified-signups"];

  const before = apiData(await request("all"));
  const report = reportFrom(before);
  assert.ok(report, "the authenticated GET reads the configured source/month history");
  assert.equal(report.coverage, "partial");
  assert.equal(report.timeZone, "UTC");
  assert.equal(report.unit, "verified-signups");
  assert.equal(report.observedAt, signupReport(dondeSignupMonth).observedAt);
  assert.deepEqual(report.rows, signupReport(dondeSignupMonth).rows.slice(-3));
  assert.equal(harness.getCalls.filter((call) => call.key === key).length, 1);

  for (const language of ["en", "es"]) {
    const filtered = reportFrom(apiData(await request(language)));
    assert.equal((filtered?.rows ?? []).some((row) => row.language === "unassigned"), false,
      "verified account activity is never assigned to a content language");
  }

  const currentBytes = objects.get(currentKey).body;
  const corrected = structuredClone(dondeSignupMonth);
  signupReport(corrected).rows.at(-1).value = 5;
  signupReport(corrected).observedAt = "2026-12-10T10:00:00.000Z";
  objects.set(key, stored(corrected));
  const after = apiData(await request("all"));
  assert.deepEqual(reportFrom(after).rows, signupReport(corrected).rows.slice(-3),
    "the next GET reads the correction directly from the confirmed month");
  assert.equal(reportFrom(after).observedAt, signupReport(corrected).observedAt);
  assert.equal(objects.get(currentKey).body, currentBytes);
  assert.deepEqual(after.publicSummary, before.publicSummary, "private signup history is outside the public result");

  const wrongScope = structuredClone(corrected);
  signupReport(wrongScope).scopeId = "a".repeat(64);
  signupReport(wrongScope).rows.at(-1).value = 999;
  objects.set(key, stored(wrongScope));
  const incompatible = apiData(await request("all"));
  assert.deepEqual(reportFrom(incompatible).rows, [], "a valid but incompatible scope never leaks old values");
  assert.equal(reportFrom(incompatible).coverage, "unavailable");
  assert.deepEqual(incompatible.publicSummary, before.publicSummary);
  assert.equal(harness.providerCalls.length, 0);
  assert.equal(harness.putCalls.length, 0);
});

test("phase 5 graph uses destination-observed sessions and keeps overlapping source clicks as evidence", async () => {
  const source = "donde-aprendo-aws";
  const month = "2026-02";
  const key = `audience/v1/history/${source}/${month}.json`;
  const ga4 = { propertyId: "654321987", hostname: "dondeaprendoaws.com", timeZone: "America/Buenos_Aires",
    recordedSince: "2026-02-01" };
  const scopeId = createHash("sha256").update(JSON.stringify({ definitionVersion: 1, source,
    report: "inbound", ...ga4 })).digest("hex");
  const sessionsScopeId = createHash("sha256").update(JSON.stringify({ definitionVersion: 1, source,
    report: "sessions", ...ga4 })).digest("hex");
  const input = { ...protectedInput14Fixture(), schemaVersion: 15, audienceHistory: { [source]: { ga4 } } };
  const { objects, failures } = makeObjects({ protectedInput: input });
  const arrived = {
    schemaVersion: 1, source, month,
    reports: { sessions: { ...report({ startDate: "2026-02-01", endDate: "2026-02-28",
      observedAt: "2026-03-04T13:00:00.000Z", rows: [{ date: "2026-02-04", sessions: 44 }] }),
      scopeId: sessionsScopeId, timeZone: ga4.timeZone },
    inbound: { ...report({ startDate: "2026-02-01", endDate: "2026-02-28",
      observedAt: "2026-03-04T13:00:00.000Z", rows: [
        inboundRow("2026-02-04", "es", "personal-site", 7, "referral", "/creators"),
        inboundRow("2026-02-04", "es", "linkedin-articles", 11, "social", "/blog/aprender/"),
        inboundRow("2026-02-04", "es", "caylent", 4, "referral", "/blog/aprender/")
      ] }), scopeId, timeZone: ga4.timeZone } }
  };
  objects.set(key, stored(arrived));
  const harness = makeApiHarness({ objects, failures });
  const request = async (language) => apiData(await harness.invoke({ query: {
    start: "2026-02-01", end: "2026-02-28", language
  } }));

  const spanish = await request("es");
  const main = spanish.graph.edges.filter((edge) => edge.source === "personal-site" && edge.destination === source);
  assert.equal(main.length, 1, "the same directional path shows one primary measure");
  assert.deepEqual({ value: main[0].value, unit: main[0].unit, language: main[0].language }, { value: 7, unit: "sessions", language: "es" });
  assert.ok(main[0].observations.some(({ value, unit }) => value === 2 && unit === "clicks"),
    "clicks at the origin remain separate evidence for the same interval");
  assert.equal(edgeBetween(spanish.graph, "linkedin-articles", source)?.value, 11,
    "measured arrivals survive unknown upstream impressions");
  assert.equal(edgeBetween(spanish.graph, "caylent", source)?.value, 4);
  const english = await request("en");
  assert.equal(edgeBetween(english.graph, "linkedin-articles", source), undefined, "Spanish landing language stays out of EN");
  const combined = await request("all");
  assert.ok(combined.graph.nodes.find((node) => node.id === source)?.metrics.some((metric) =>
    metric.label === "sessions" && metric.value === 44 && metric.unit === "sessions"));
  assert.ok(!spanish.graph.nodes.find((node) => node.id === source)?.metrics.some((metric) => metric.label === "sessions"),
    "unassigned sessions do not masquerade as Spanish");

  failures.set(key, s3Error("AccessDenied", 403));
  const fallback = await request("es");
  const fallbackEdge = edgeBetween(fallback.graph, "personal-site", source);
  assert.equal(fallbackEdge?.value, 2, "a failed destination read preserves independently observed source clicks");
  assert.equal(fallbackEdge?.unit, "clicks");
  assert.equal(edgeBetween(fallback.graph, "linkedin-articles", source), undefined);
  assert.deepEqual(fallback.publicSummary, spanish.publicSummary);
  assert.equal(harness.providerCalls.length, 0);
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
  const articleTotal = (group) => group.results.find(({ period, language }) => period === "total" && language === "all").views;
  assert.equal(articleTotal(pendingData.publicComparison.confirmedReach), 13);
  assert.equal(articleTotal(pendingData.publicSummary.groups.contentReach), 12);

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

test("history pages preserve full-range graph totals and reject a stale or wrong-range cursor", async () => {
  const source = "donde-aprendo-aws";
  const ga4 = { propertyId: "654321987", hostname: "dondeaprendoaws.com", timeZone: "America/Buenos_Aires",
    recordedSince: "2026-01-01" };
  const input = { ...protectedInput14Fixture(), schemaVersion: 15, audienceHistory: { [source]: { ga4 } } };
  const { objects, failures } = makeObjects({ protectedInput: input });
  const scopeId = createHash("sha256").update(JSON.stringify({ definitionVersion: 1, source,
    report: "traffic", ...ga4 })).digest("hex");
  let lastMonth;
  let lastKey;
  let expectedRows = 0;
  for (let number = 1; number <= 12; number += 1) {
    const month = `2026-${String(number).padStart(2, "0")}`;
    const lastDay = new Date(Date.UTC(2026, number, 0)).toISOString().slice(0, 10);
    const rows = Array.from({ length: 2200 }, (_, index) =>
      trafficRow(`${month}-01`, "es", `/article-${index}/${"a".repeat(180)}`, 1));
    expectedRows += rows.length;
    lastMonth = { schemaVersion: 1, source, month, reports: { traffic: {
      ...report({ startDate: `${month}-01`, endDate: lastDay, observedAt: "2026-12-10T15:00:00.000Z", rows }),
      scopeId, timeZone: ga4.timeZone
    } } };
    lastKey = `audience/v1/history/${source}/${month}.json`;
    objects.set(lastKey, stored(lastMonth));
  }
  const harness = makeApiHarness({ objects, failures });
  const query = { start: "2026-01-01", end: "2026-12-31", language: "all" };
  const response = await harness.invoke({ query });
  assert.equal(response.statusCode, 200);
  assert.ok(Buffer.byteLength(JSON.stringify(response)) < 6 * 1024 ** 2, "fits inside the synchronous Lambda envelope");
  const data = apiData(response);
  const first = data.sourceHistory[source].traffic;
  assert.ok(first.rows.length > 0 && first.rows.length < 200, "the byte cap can stop a page before its row cap");
  assert.equal(first.page.totalRows, expectedRows);
  assert.equal(data.graph.nodes.find(({ id }) => id === source).metrics.find(({ label }) => label === "traffic").value, expectedRows);
  const cursor = `${source}/traffic/${first.page.nextOffset}/${first.page.version}`;
  harness.getCalls.length = 0;
  const next = await harness.invoke({ query: { ...query, history: cursor } });
  assert.equal(next.statusCode, 200);
  const second = apiData(next);
  assert.equal(second.page.version, first.page.version);
  assert.equal(second.page.nextOffset, first.rows.length + second.rows.length);
  assert.equal(second.page.totalRows, expectedRows);
  assert.notEqual(second.rows[0].path, first.rows.at(-1).path);
  assert.equal(harness.getCalls.length, 13, "only the protected selector and the requested source's twelve months are read");
  assert.ok(harness.getCalls.every(({ key }) => key === inputKey || key.includes(`/${source}/`)));
  assert.equal((await harness.invoke({ query: { ...query, language: "es", history: cursor } })).statusCode, 409);
  lastMonth.reports.traffic.rows[0].views = 2;
  objects.set(lastKey, stored(lastMonth));
  assert.equal((await harness.invoke({ query: { ...query, history: cursor } })).statusCode, 409);
  assert.equal((await harness.invoke({ query: { ...query, history: `${source}/current/1/${first.page.version}` } })).statusCode, 400);
  assert.equal(harness.putCalls.length, 0);
  assert.equal(harness.providerCalls.length, 0);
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

  const newer = structuredClone(current);
  newer.updatedAt = "2026-12-02T12:00:00.000Z";
  Object.assign(newer.groups.articleViews.records["7d"], { startDate: "2026-11-23", endDate: "2026-11-29", views: 6 });
  const newerResult = reachProjection.projectConfirmedContentReach(input, newer, published, new Date("2026-12-20T12:00:00.000Z"));
  assert.equal(newerResult?.status, "pending");
  const newerWeek = newerResult.projection.results.find(({ period, language }) => period === "7d" && language === "en");
  assert.deepEqual([newerWeek.interval.endDate, newerWeek.views], ["2026-11-29", 6]);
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
    query: { start: "2026-01-03", end: "2026-01-07", language: "en" }
  });
  const data = apiData(response);
  assert.equal(data.coverage.traffic, "partial");
  assert.deepEqual(data.series.map(({ views, coverage }) => [views, coverage.views]), [
    [11, "partial"], [null, "partial"], [null, "unknown"], [0, "complete"], [0, "complete"]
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

test("manual inputs GET/HEAD/PUT are backed by the private object and preserve the public selection", async () => {
  const prepared = makeObjects({ protectedInput: protectedInput14Fixture() });
  const harness = makeApiHarness(prepared);
  const initial = await harness.invoke({ method: "GET", path: "/api/audience/inputs" });
  assert.equal(initial.statusCode, 200);
  assert.equal(initial.headers["cache-control"], "no-store");
  assert.equal(initial.headers.etag, '"manual-inputs-1"');
  assert.deepEqual(inputData(initial), manualInputsFixture());
  assert.deepEqual(harness.putCalls, [], "ordinary GET has no S3 write side effect");
  assert.deepEqual(harness.invokeCalls, [], "ordinary GET does not trigger publication");

  const head = await harness.invoke({ method: "HEAD", path: "/api/audience/inputs" });
  assert.equal(head.statusCode, 200);
  assert.equal(head.body ?? "", "", "HEAD does not expose private inputs");
  assert.equal(head.headers.etag, initial.headers.etag);
  assert.deepEqual(harness.putCalls, [], "ordinary HEAD has no S3 write side effect");
  assert.deepEqual(harness.invokeCalls, [], "ordinary HEAD does not trigger publication");

  const next = structuredClone(manualInputsFixture({ builderViews: { en: 243, es: 3198 } }));
  const saved = await harness.invoke(jsonRequest(next, { etag: initial.headers.etag }));
  assertAcceptedWrite(saved, "manual input save");
  assert.equal(harness.putCalls.length, 1, "one conditional S3 write backs the save");
  assert.equal(harness.putCalls[0].key, inputsKey);
  assert.equal(harness.putCalls[0].ifMatch, initial.headers.etag);
  assert.equal(harness.putCalls[0].ifNoneMatch, undefined);
  assert.equal(harness.putCalls[0].contentType, "application/json");

  const reread = await harness.invoke({ method: "GET", path: "/api/audience/inputs" });
  assert.equal(reread.statusCode, 200);
  assert.notEqual(reread.headers.etag, initial.headers.etag, "a changed document has a new ETag");
  assert.deepEqual(inputData(reread), next, "a fresh GET reads the saved normalized document");
  assert.deepEqual(inputData(reread).publicSelection, manualInputsFixture().publicSelection,
    "saving an observation preserves the existing public selection");
  assert.equal(harness.providerCalls.length, 0, "manual input reads and saves never call a provider");
});

test("Phase 5 content-performance rows are additive, catalog-bound, replaceable, and privately published", async () => {
  const phase4 = manualInputsFixture();
  const prepared = makeObjects({
    protectedInput: phase5ProtectedInputFixture(),
    manualInputs: phase4
  });
  const harness = makeApiHarness(prepared);

  const initial = await harness.invoke({ method: "GET", path: "/api/audience/inputs" });
  assert.equal(initial.statusCode, 200);
  assert.deepEqual(inputData(initial), phase4,
    "Phase 5 reads remain backward-compatible with the Phase 4 observation and selection document");
  const head = await harness.invoke({ method: "HEAD", path: "/api/audience/inputs" });
  assert.equal(head.statusCode, 200);
  assert.equal(head.body ?? "", "", "Phase 5 HEAD never exposes owner rows");
  assert.equal(head.headers.etag, initial.headers.etag, "GET and HEAD share the owner ETag");

  const next = phase5ManualInputsFixture();
  const saved = await harness.invoke(jsonRequest(next, { etag: initial.headers.etag }));
  assertAcceptedWrite(saved, "Phase 5 content-performance save");
  assert.equal(harness.putCalls.length, 1, "one conditional write stores the additive document");
  assert.equal(harness.putCalls[0].ifMatch, initial.headers.etag);
  assert.notEqual(saved.headers.etag, initial.headers.etag, "the additive document gets a new ETag");

  const reread = await harness.invoke({ method: "GET", path: "/api/audience/inputs" });
  assert.deepEqual(inputData(reread), next, "the private read returns all seven supported measures");
  const rows = inputData(reread).observations.filter(({ metric }) => metric === "content-performance");
  assert.equal(rows.length, 7);
  assert.deepEqual(new Set(rows.map(({ measure }) => measure)), new Set([
    "article-views", "post-impressions", "members-reached", "clicks", "followers", "sales", "learners"
  ]));
  for (const row of rows) {
    assert.ok(row.startDate <= row.endDate, `${row.id} has a finite ordered interval`);
    assert.ok(Date.parse(row.observedAt) >= Date.parse(`${row.endDate}T00:00:00.000Z`),
      `${row.id} is observed after its reporting interval`);
  }
  assert.equal(inputData(reread).publicSelection.contentPerformance[0],
    "content-performance-linkedin-article", "the selected public row is the backed LinkedIn article view");

  const corrected = structuredClone(next);
  corrected.observations.find(({ id }) => id === "content-performance-linkedin-article").value = 99;
  corrected.publicSelection.contentPerformance = [];
  const correction = await harness.invoke(jsonRequest(corrected, { etag: reread.headers.etag }));
  assertAcceptedWrite(correction, "same-natural-key correction and explicit public withdrawal");
  const correctedRead = await harness.invoke({ method: "GET", path: "/api/audience/inputs" });
  const correctedRows = inputData(correctedRead).observations.filter(({ metric }) => metric === "content-performance");
  assert.equal(correctedRows.filter(({ id }) => id === "content-performance-linkedin-article").length, 1,
    "a correction replaces a row instead of accumulating a second copy");
  assert.equal(correctedRows.find(({ id }) => id === "content-performance-linkedin-article").value, 99,
    "a lower correction is accepted without treating the metric as append-only");
  assert.deepEqual(inputData(correctedRead).publicSelection.contentPerformance, [],
    "an empty content-performance selection explicitly withdraws public publication");
  assert.deepEqual(inputData(correctedRead).publicSelection.builderArticleViews, phase4.publicSelection.builderArticleViews);
  assert.deepEqual(inputData(correctedRead).publicSelection.talkAttendance, phase4.publicSelection.talkAttendance);
  assert.deepEqual(inputData(correctedRead).publicSelection.recordingViews, phase4.publicSelection.recordingViews);
  assert.equal(inputData(correctedRead).observations.find(({ id }) => id === "attendance-fixture-a").count,
    phase4.observations.find(({ id }) => id === "attendance-fixture-a").count,
    "Phase 4 observations survive a Phase 5 correction");

  const summaryRead = await harness.invoke({
    method: "GET",
    path: "/api/audience",
    query: { start: "2026-01-01", end: "2026-02-28", language: "all" }
  });
  const publicSummary = apiData(summaryRead).publicSummary;
  assert.ok(publicSummary?.groups?.contentReach);
  assert.doesNotMatch(JSON.stringify(publicSummary), /post-impressions|members-reached|urn:li:share:phase5-post/,
    "private LinkedIn post performance is absent from the public summary");
  assert.doesNotMatch(JSON.stringify(publicSummary), /bookstore-owner-report|course-platform-owner-report/,
    "private book and course evidence is absent from the public summary");
  assert.equal(harness.providerCalls.length, 0, "owner input handling does not query providers");
});

test("phase 5 graph keeps snapshot observations date-filtered without inventing an activity interval", async () => {
  const manualInputs = phase5ManualInputsFixture();
  const snapshot = manualInputs.observations.find(({ id }) => id === "content-performance-linkedin-reached");
  snapshot.startDate = null;
  snapshot.endDate = null;
  const harness = makeApiHarness(makeObjects({
    protectedInput: phase5ProtectedInputFixture(),
    manualInputs
  }));
  const request = (start, end) => harness.invoke({ query: { start, end, language: "all" } });
  const observed = apiData(await request("2026-12-01", "2026-12-01"));
  const observedMetrics = observed.graph.nodes.find(({ id }) => id === "linkedin-articles").metrics;
  const snapshotMetric = observedMetrics.find(({ label }) => label === "members-reached");
  assert.equal(snapshotMetric.value, 205);
  assert.equal(snapshotMetric.observedAt, "2026-12-01T12:00:00.000Z");
  assert.equal(Object.hasOwn(snapshotMetric, "start"), false,
    "a snapshot does not gain a synthetic start date from its observation day");
  assert.equal(Object.hasOwn(snapshotMetric, "end"), false,
    "a snapshot does not gain a synthetic end date from its observation day");

  const interval = apiData(await request("2026-11-01", "2026-11-30"));
  const intervalMetrics = interval.graph.nodes.find(({ id }) => id === "linkedin-articles").metrics;
  const articleMetric = intervalMetrics.find(({ label }) => label === "article-views");
  assert.deepEqual({ start: articleMetric.start, end: articleMetric.end },
    { start: "2026-11-01", end: "2026-11-30" },
    "a verified reporting interval remains an interval");
  assert.equal(intervalMetrics.some(({ label }) => label === "members-reached"), false,
    "snapshot inclusion follows observedAt when the observation date is outside the requested range");
});

test("Phase 5 accepts an automatic article observation only from the matching confirmed catalog", async () => {
  const input = { ...phase5ProtectedInputFixture(), schemaVersion: 15, audienceHistory: {} };
  const url = "https://caylent.com/blog/confirmed-article";
  const normalizedSources = input.sources.map((source) => source.id === "simple-aws"
    ? { ...source, publicationId: input.newsletter.publicationId, language: input.newsletter.language } : source);
  const catalog = {
    definitionVersion: 2,
    scopeId: reachProjection.articleInventoryScopeFingerprint(normalizedSources, input.articleInventory, input.builderArticleDates),
    records: [{ language: "en", publications: [
      { sourceId: "caylent", url, title: "Confirmed article", publishedAt: "2026-10-01", emailOnly: false }
    ] }]
  };
  const document = manualInputsFixture();
  document.observations.push(contentPerformanceRow({
    id: "confirmed-caylent", sourceId: "caylent", contentId: url, measure: "article-views", value: 42
  }));
  document.publicSelection.contentPerformance = ["confirmed-caylent"];
  for (const matching of [true, false]) {
    const prepared = makeObjects({ protectedInput: input, manualInputs: manualInputsFixture() });
    const object = prepared.objects.get(currentKey);
    const current = JSON.parse(object.body);
    current.groups.articles = { ...catalog, ...(matching ? {} : { scopeId: "0".repeat(64) }) };
    object.body = JSON.stringify(current);
    const harness = makeApiHarness({ ...prepared, clockAt: "2026-12-09T12:00:00.000Z" });
    const initial = await harness.invoke({ method: "GET", path: "/api/audience/inputs" });
    assert.equal(JSON.parse(initial.body).catalog.articles.some((item) => item.url === url), matching);
    const result = await harness.invoke(jsonRequest(document, { etag: initial.headers.etag }));
    assert.equal(result.statusCode, matching ? 200 : 400);
    if (matching) {
      current.groups.articles.scopeId = "0".repeat(64);
      object.body = JSON.stringify(current);
      const stale = await harness.invoke(jsonRequest(document, { etag: result.headers.etag }));
      assert.equal(stale.statusCode, 400, "a previously saved row cannot remain selected after its scope is withdrawn");
      document.publicSelection.contentPerformance = [];
      const withdrawn = await harness.invoke(jsonRequest(document, { etag: result.headers.etag }));
      assert.equal(withdrawn.statusCode, 200, "withdrawing the public selection preserves the historical observation");
      document.publicSelection.contentPerformance = ["confirmed-caylent"];
    }
  }
});

test("Phase 5 rejects invalid or mixed performance rows before writing and keeps CAS unchanged", async () => {
  const prepared = makeObjects({
    protectedInput: phase5ProtectedInputFixture(),
    manualInputs: manualInputsFixture()
  });
  const harness = makeApiHarness(prepared);
  const initial = await harness.invoke({ method: "GET", path: "/api/audience/inputs" });
  const baseline = inputData(initial);
  const cases = [];

  const unknownArticle = phase5ManualInputsFixture();
  unknownArticle.observations.find(({ id }) => id === "content-performance-linkedin-article").contentId =
    "https://www.linkedin.com/pulse/not-in-protected-catalog";
  cases.push(["unknown article identity", unknownArticle]);

  const reversedInterval = phase5ManualInputsFixture();
  const reversed = reversedInterval.observations.find(({ id }) => id === "content-performance-linkedin-article");
  reversed.startDate = "2026-12-01";
  reversed.endDate = "2026-11-30";
  cases.push(["reversed finite interval", reversedInterval]);

  const invalidSourceMeasure = phase5ManualInputsFixture();
  const sales = invalidSourceMeasure.observations.find(({ id }) => id === "content-performance-book-sales");
  sales.sourceId = "linkedin-articles";
  sales.evidence = "secret-invalid-source-metric-proof";
  cases.push(["forbidden source and measure combination", invalidSourceMeasure]);

  const unknownBook = phase5ManualInputsFixture();
  unknownBook.observations.find(({ id }) => id === "content-performance-book-sales").contentId = "unknown-book-id";
  cases.push(["unknown curated book identity", unknownBook]);

  const privateSelection = phase5ManualInputsFixture();
  privateSelection.publicSelection.contentPerformance = ["content-performance-linkedin-impressions"];
  cases.push(["private measure in public selection", privateSelection]);

  const duplicateNaturalKey = phase5ManualInputsFixture();
  const duplicate = duplicateNaturalKey.observations.find(({ id }) => id === "content-performance-linkedin-article");
  duplicateNaturalKey.observations.push({ ...duplicate, id: "content-performance-linkedin-article-copy" });
  cases.push(["different ID on the same natural key", duplicateNaturalKey]);

  const negativeValue = phase5ManualInputsFixture();
  negativeValue.observations.find(({ id }) => id === "content-performance-course-learners").value = -1;
  cases.push(["negative unit value", negativeValue]);

  for (const [label, document] of cases) {
    const response = await harness.invoke(jsonRequest(document, { etag: initial.headers.etag }));
    assert.equal(response.statusCode, 400, `${label} is rejected as a client error`);
    assert.equal(harness.putCalls.length, 0, `${label} does not reach S3`);
    assert.doesNotMatch(response.body, /secret-invalid-source-metric-proof/,
      `${label} does not echo private rejected evidence`);
    const after = await harness.invoke({ method: "GET", path: "/api/audience/inputs" });
    assert.equal(after.headers.etag, initial.headers.etag, `${label} leaves the CAS ETag unchanged`);
    assert.deepEqual(inputData(after), baseline, `${label} leaves the Phase 4 document unchanged`);
  }
  assert.equal(harness.invokeCalls.length, 0, "invalid owner rows never trigger publication");
});

test("Phase 5 stale writers cannot overwrite a winning content-performance correction", async () => {
  const prepared = makeObjects({
    protectedInput: phase5ProtectedInputFixture(),
    manualInputs: manualInputsFixture()
  });
  const harness = makeApiHarness(prepared);
  const initial = await harness.invoke({ method: "GET", path: "/api/audience/inputs" });
  const winner = phase5ManualInputsFixture({ articleViews: 131 });
  const first = await harness.invoke(jsonRequest(winner, { etag: initial.headers.etag }));
  assertAcceptedWrite(first, "winning Phase 5 save");

  const stale = phase5ManualInputsFixture({ articleViews: 999 });
  const conflict = await harness.invoke(jsonRequest(stale, { etag: initial.headers.etag }));
  assert.equal(conflict.statusCode, 409, "a stale Phase 5 writer receives a CAS conflict");
  assert.equal(harness.putCalls.length, 2, "the stale writer makes one conditional attempt");
  assert.equal(harness.putCalls.at(-1).ifMatch, initial.headers.etag);

  const after = await harness.invoke({ method: "GET", path: "/api/audience/inputs" });
  const document = inputData(after);
  assert.equal(document.observations.find(({ id }) => id === "content-performance-linkedin-article").value, 131,
    "the winning content-performance correction remains authoritative");
  assert.equal(document.observations.find(({ id }) => id === "builder-fixture-a").views.en, 242,
    "the stale writer cannot alter the prior Builder observation");
  assert.deepEqual(document.publicSelection.contentPerformance, ["content-performance-linkedin-article"],
    "the winning public selection remains intact after a stale write");
  assert.doesNotMatch(after.body, /999/, "the losing Phase 5 draft is not returned");
});

test("manual input creation uses If-None-Match and a stale writer cannot overwrite the winner", async () => {
  const prepared = makeObjects({ protectedInput: protectedInput14Fixture() });
  prepared.objects.delete(inputsKey);
  const harness = makeApiHarness(prepared);
  const document = manualInputsFixture();
  const unconditional = jsonRequest(document);
  delete unconditional.headers["if-none-match"];
  assert.equal((await harness.invoke(unconditional)).statusCode, 400);
  assert.equal(harness.putCalls.length, 0, "an absent precondition must fail before writing");
  const created = await harness.invoke(jsonRequest(document, { etag: undefined }));
  assertAcceptedWrite(created, "initial manual input creation");
  assert.equal(harness.putCalls[0].ifNoneMatch, "*", "bootstrap uses S3's conditional create");
  assert.equal(harness.putCalls[0].ifMatch, undefined);

  const read = await harness.invoke({ method: "GET", path: "/api/audience/inputs" });
  const stale = structuredClone(document);
  stale.observations.find(({ metric }) => metric === "builder-article-views").views.en = 999;
  const attemptsBeforeConflict = harness.putCalls.length;
  const conflict = await harness.invoke(jsonRequest(stale, { etag: '"not-the-current-etag"' }));
  assert.equal(conflict.statusCode, 409, "a failed conditional write is exposed as a conflict");
  assert.equal(harness.putCalls.length - attemptsBeforeConflict, 1, "the S3 conditional attempt is observable");
  assert.equal(harness.putCalls.at(-1).ifMatch, '"not-the-current-etag"');
  const after = await harness.invoke({ method: "GET", path: "/api/audience/inputs" });
  assert.deepEqual(inputData(after), inputData(read), "the losing draft does not replace the winner");
  assert.doesNotMatch(after.body, /999/, "the stale value is not leaked through the read path");
});

test("the existing audience read compares saved Builder selection with both private state and the last public reach", async () => {
  const phase4Current = currentFixture();
  phase4Current.groups.talks = {
    definitionVersion: 2,
    basis: "cumulative",
    collectedAt: phase4Current.updatedAt,
    scopeId: "c".repeat(64),
    sources: [{ id: "website-inventory", label: "Website inventory" }],
    counts: { all: 1, en: 1, es: 0 },
    occurrences: [{ language: "en", delivery: { earliest: "2026-11-20", latest: "2026-11-20" } }]
  };
  const prepared = makeObjects({
    current: phase4Current,
    protectedInput: protectedInput14Fixture(),
    manualInputs: manualInputsFixture({ builderViews: { en: 12, es: 0 }, attendanceObservedAt: "2026-11-20T18:00:00.000Z" }),
    publicValue: publicFixtureV2({
      publicLegacyBuilderViews: { all: 11, en: 11, es: 0 },
      attendanceObservedAt: "2026-11-20T18:00:00.000Z"
    })
  });
  const harness = makeApiHarness(prepared);
  const baseline = apiData(await harness.invoke({ query: { start: "2026-01-01", end: "2026-02-28", language: "all" } }));
  assert.equal(comparisonStatus(baseline), "pending",
    "a legacy Builder family mismatch is pending even when the v2 contentReach subtotal matches");
  const input = await harness.invoke({ method: "GET", path: "/api/audience/inputs" });
  const caughtUpLegacy = publicFixtureV2({
    publicLegacyBuilderViews: { all: 12, en: 12, es: 0 },
    attendanceObservedAt: "2026-11-20T18:00:00.000Z"
  });
  prepared.objects.set(publicKey, stored(caughtUpLegacy, {
    etag: '"public-builder-caught-up"', lastModified: "Tue, 01 Dec 2026 12:05:00 GMT"
  }));
  const current = apiData(await harness.invoke({ query: { start: "2026-01-01", end: "2026-02-28", language: "all" } }));
  assert.equal(comparisonStatus(current), "up-to-date", "a published Builder family catches up the unchanged v2 subtotal");

  const changed = manualInputsFixture({
    builderViews: { en: 12, es: 0 },
    attendanceCount: 37,
    attendanceObservedAt: "2026-11-21T18:00:00.000Z"
  });
  const saved = await harness.invoke(jsonRequest(changed, { etag: input.headers.etag }));
  assertAcceptedWrite(saved, "changed attendance observation date");
  const pending = apiData(await harness.invoke({ query: { start: "2026-01-01", end: "2026-02-28", language: "all" } }));
  assert.equal(comparisonStatus(pending), "pending",
    "a same-count attendance observation with a different date is pending");
  assert.deepEqual(pending.publicSummary.groups.contentReach,
    caughtUpLegacy.groups.contentReach,
    "pending comparison preserves the last known public report");

  const publishedAttendance = publicFixtureV2({
    publicLegacyBuilderViews: { all: 12, en: 12, es: 0 },
    attendanceObservedAt: "2026-11-21T18:00:00.000Z"
  });
  prepared.objects.set(publicKey, stored(publishedAttendance, {
    etag: '"public-attendance-caught-up"', lastModified: "Tue, 01 Dec 2026 12:06:00 GMT"
  }));
  const recovered = apiData(await harness.invoke({ query: { start: "2026-01-01", end: "2026-02-28", language: "all" } }));
  assert.equal(comparisonStatus(recovered), "up-to-date", "a later public publish returns the actual read status to current");
});

test("an unreadable manual-input object is unverified and never treated as an empty selection", async () => {
  const prepared = makeObjects({ protectedInput: protectedInput14Fixture(), publicValue: publicFixtureV2() });
  const harness = makeApiHarness({
    objects: prepared.objects,
    failures: new Map([[inputsKey, s3Error("AccessDenied", 403)]])
  });
  const response = await harness.invoke({ query: { start: "2026-01-01", end: "2026-02-28", language: "all" } });
  assert.equal(response.statusCode, 200);
  const data = apiData(response);
  assert.equal(comparisonStatus(data), "unverified",
    "an AccessDenied read does not imply a deliberate removal of private selections");
  assert.deepEqual(data.publicSummary.groups.contentReach,
    publicFixtureV2().groups.contentReach,
    "the last known public v2 projection remains available when private inputs are unreadable");
  const inputRead = await harness.invoke({ method: "GET", path: "/api/audience/inputs" });
  assert.ok([403, 404, 500, 503].includes(inputRead.statusCode),
    "the direct private-input read reports the unavailable object without fabricating an empty document");
  assert.equal(harness.putCalls.length, 0);
});

test("recorded reach comparison recognizes a carried report after the reporting cut advances", () => {
  const input = protectedInput14Fixture();
  input.analytics = {
    id: "simple-aws", propertyId: "123456789", language: "en", hostname: "newsletter.simpleaws.dev",
    articlePathPattern: "/p/[^/]+/?", timeZone: "America/Argentina/Cordoba", recordedSince: "2026-01-01"
  };
  const configuration = { ...input, sources: input.sources.map((source) => source.id === "simple-aws"
    ? { ...source, publicationId: input.newsletter.publicationId, language: "en" } : source) };
  const scopeId = reachProjection.articleViewsScopeFingerprint(input.analytics, "7d");
  const report = {
    basis: "period", scopeId, collectedAt: "2026-12-01T12:00:00.000Z", timeZone: input.analytics.timeZone,
    startDate: "2026-11-22", endDate: "2026-11-28", views: 4, qualifications: []
  };
  const current = currentFixture();
  current.groups.articleViews = { definitionVersion: 1, records: { "7d": report } };
  const ownerInput = { status: "read", value: manualInputsFixture() };
  const { group: builder } = reachProjection.projectPrivateBuilder(configuration, ownerInput);
  const now = new Date("2026-12-02T12:00:00.000Z");
  const publicReach = reachProjection.makeContentReach(configuration, { ...current.groups, builderArticleViews: builder },
    current.articleInventory, current.articleReachFacts, now, { ownerInput });
  const articlesWeek = publicReach.results.find((row) => row.format === "articles" && row.period === "7d" && row.language === "en");
  assert.equal(articlesWeek.contributions.find(({ sourceId }) => sourceId === "simple-aws").lastReport.endDate, "2026-11-28");
  assert.equal(reachProjection.projectConfirmedContentReach(input, current, publicReach, now,
    { ownerInput, publishedBuilder: builder })?.status, "up-to-date");
});

test("uncertain manual save is accepted only after exact readback and never blindly retried", async () => {
  const prepared = makeObjects({ protectedInput: protectedInput14Fixture() });
  const document = manualInputsFixture({ builderViews: { en: 250, es: 3200 } });
  const harness = makeApiHarness({ ...prepared, ambiguousPut: true });
  const initial = await harness.invoke({ method: "GET", path: "/api/audience/inputs" });
  const readsBeforeSave = harness.getCalls.filter(({ key }) => key === inputsKey).length;
  const response = await harness.invoke(jsonRequest(document, { etag: initial.headers.etag }));
  assertAcceptedWrite(response, "uncertain save with exact readback");
  assert.equal(harness.putCalls.length, 1, "uncertain success does not issue a blind second PUT");
  assert.ok(harness.getCalls.filter(({ key }) => key === inputsKey).length > readsBeforeSave,
    "uncertain success rereads the object before acknowledging the save");
  assert.equal(response.headers.etag, harness.objects.get(inputsKey).etag,
    "uncertain success returns the exact reread ETag");
  if (response.body) {
    const returned = inputData(response);
    assert.deepEqual(returned, document, "uncertain success returns the normalized committed document when present");
  }
  const reread = await harness.invoke({ method: "GET", path: "/api/audience/inputs" });
  assert.deepEqual(inputData(reread), document, "the exact S3 readback establishes the saved result");

  const mismatchPrepared = makeObjects({ protectedInput: protectedInput14Fixture() });
  const competingDocument = manualInputsFixture({ builderViews: { en: 250, es: 3200 } });
  competingDocument.effort[0].preparationMinutes = 91;
  const mismatch = makeApiHarness({
    ...mismatchPrepared,
    ambiguousPut: true,
    ambiguousPutBody: JSON.stringify(competingDocument)
  });
  const mismatchInitial = await mismatch.invoke({ method: "GET", path: "/api/audience/inputs" });
  const intended = manualInputsFixture({ builderViews: { en: 250, es: 3200 } });
  const uncertain = await mismatch.invoke(jsonRequest(intended, { etag: mismatchInitial.headers.etag }));
  assert.ok([409, 412, 500, 503].includes(uncertain.statusCode),
    "a mismatching readback is not reported as a successful save");
  assert.equal(mismatch.putCalls.length, 1, "mismatching readback is not repaired by a blind retry");
  const winner = await mismatch.invoke({ method: "GET", path: "/api/audience/inputs" });
  assert.equal(inputData(winner).observations.find(({ metric }) => metric === "builder-article-views").views.en, 250,
    "the competing state keeps the same numeric observation after an uncertain mismatch");
  assert.equal(inputData(winner).effort[0].preparationMinutes, 91,
    "a same-count effort mismatch is not mistaken for an exact readback");
});

test("an uncertain save with a failed reread is not retried or reported as confirmed", async () => {
  const prepared = makeObjects({ protectedInput: protectedInput14Fixture() });
  const document = manualInputsFixture({ builderViews: { en: 251, es: 3200 }, attendanceObservedAt: "2026-11-21T18:00:00.000Z" });
  const harness = makeApiHarness({ ...prepared, ambiguousPut: true, uncertainReadFailure: true });
  const initial = await harness.invoke({ method: "GET", path: "/api/audience/inputs" });
  const response = await harness.invoke(jsonRequest(document, { etag: initial.headers.etag }));
  assert.ok([409, 500, 503].includes(response.statusCode),
    "a failed uncertain readback is not acknowledged as a confirmed save");
  assert.equal(harness.putCalls.length, 1, "failed readback is not repaired with a blind second PUT");
  assert.deepEqual(JSON.parse(harness.objects.get(inputsKey).body), document,
    "the one attempted write remains inspectable for the next explicit recovery");
});

test("input and publish writes enforce origin, JSON, method and closed schemas before S3 or worker effects", async () => {
  const prepared = makeObjects({ protectedInput: protectedInput14Fixture() });
  const harness = makeApiHarness(prepared);
  const read = await harness.invoke({ method: "GET", path: "/api/audience/inputs" });
  const invalidTravel = manualInputsFixture();
  invalidTravel.effort[1].travelMinutes = 5;
  const mixedEffort = manualInputsFixture();
  mixedEffort.effort[1].preparationMinutes = 10;
  const duplicateObservation = manualInputsFixture();
  duplicateObservation.observations.push(structuredClone(duplicateObservation.observations[0]));
  const builderBeforeStart = manualInputsFixture();
  builderBeforeStart.observations[0].observedAt = "2026-01-05T23:30:00.000Z";
  const invalidRequests = [
    jsonRequest(manualInputsFixture(), { etag: read.headers.etag, origin: "https://evil.example" }),
    jsonRequest(manualInputsFixture(), { etag: read.headers.etag, bodyHash: "not-the-body-sha256" }),
    jsonRequest(manualInputsFixture(), { etag: read.headers.etag, bodyHash: false }),
    jsonRequest(manualInputsFixture(), { etag: read.headers.etag, contentType: "text/plain" }),
    { method: "PUT", path: "/api/audience/inputs", headers: { origin: audienceOrigin, "content-type": "application/json", "if-match": read.headers.etag }, body: "{" },
    jsonRequest({ ...manualInputsFixture(), privateToken: "do-not-echo" }, { etag: read.headers.etag }),
    jsonRequest(invalidTravel, { etag: read.headers.etag }),
    jsonRequest(mixedEffort, { etag: read.headers.etag }),
    jsonRequest(duplicateObservation, { etag: read.headers.etag }),
    jsonRequest(builderBeforeStart, { etag: read.headers.etag }),
    { method: "PATCH", path: "/api/audience/inputs", headers: { origin: audienceOrigin }, body: "{}" },
    { method: "PUT", path: "/api/audience/inputs", headers: { origin: audienceOrigin, "content-type": "application/json" }, body: JSON.stringify(manualInputsFixture()) }
  ];
  for (const request of invalidRequests) {
    const response = await harness.invoke(request);
    assert.ok([400, 401, 403, 405, 409, 412, 415].includes(response.statusCode),
      `invalid input request is rejected (got ${response.statusCode})`);
  }
  assert.equal(harness.putCalls.length, 0, "rejected writes never reach S3");
  assert.equal(harness.invokeCalls.length, 0, "rejected writes never trigger publication");
  const serialized = invalidRequests.map((request) => JSON.stringify(request)).join(" ");
  assert.equal(serialized.includes("do-not-echo"), true);
  for (const response of [await harness.invoke(jsonRequest({ ...manualInputsFixture(), privateToken: "do-not-echo" }, { etag: read.headers.etag }))]) {
    assert.equal(response.body.includes("do-not-echo"), false, "private rejected fields are not echoed");
  }
});

test("publish accepts only an empty caller object, triggers the collector asynchronously, and leaves comparison to the read path", async () => {
  const prepared = makeObjects({ protectedInput: protectedInput14Fixture() });
  const harness = makeApiHarness(prepared);
  const accepted = await harness.invoke(jsonRequest({}, { method: "POST", path: "/api/audience/publish" }));
  assert.equal(accepted.statusCode, 202);
  assert.equal(harness.putCalls.length, 0, "the API does not write the public projection itself");
  assert.equal(harness.invokeCalls.length, 1, "publish requests one asynchronous worker invocation");
  assert.equal(harness.invokeCalls[0].InvocationType, "Event");
  assert.equal(harness.invokeCalls[0].FunctionName,
    "arn:aws:lambda:us-east-1:123456789012:function:fixture-audience-worker");
  const payload = Buffer.from(harness.invokeCalls[0].Payload).toString("utf8");
  assert.deepEqual(JSON.parse(payload), { action: "publish" }, "the API translates the empty caller command to the explicit worker action");

  const graphResponse = await harness.invoke({ query: { start: "2026-01-01", end: "2026-02-28", language: "all" } });
  const graphData = apiData(graphResponse);
  assert.ok(["up-to-date", "pending", "unverified"].includes(comparisonStatus(graphData)),
    "publication status is verified through the existing GET comparison");
  assert.deepEqual(graphData.publicSummary.groups.contentReach,
    publicFixture().groups.contentReach,
    "the last known public report remains available while publication is asynchronous");

  const rejected = await harness.invoke(jsonRequest({ refresh: true }, { method: "POST", path: "/api/audience/publish" }));
  assert.ok([400, 403, 409, 415].includes(rejected.statusCode));
  assert.equal(harness.invokeCalls.length, 1, "invalid publish input does not enqueue another worker");
  assert.equal(rejected.body.includes("refresh"), false, "publish does not echo rejected caller data");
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

test("the forecast route accepts only its private read contract", async () => {
  const harness = makeApiHarness(makeObjects());
  const path = "/api/audience/forecast";
  const valid = { horizon: "30", language: "all", metric: "reach", sort: "total" };
  for (const query of [
    { ...valid, horizon: "31" },
    { ...valid, language: "fr" },
    { ...valid, start: "2026-01-01" },
    { ...valid, metric: "growth" },
    { ...valid, metric: "growth", destination: "https://example.invalid" },
    { ...valid, sort: "anything" }
  ]) {
    assert.equal((await harness.invoke({ path, query })).statusCode, 400);
  }
  assert.equal((await harness.invoke({ path, method: "POST", query: valid })).statusCode, 405);
  assert.equal(harness.getCalls.length, 0, "an invalid request is rejected before fetching private objects");

  const head = await harness.invoke({ path, method: "HEAD", query: valid });
  assert.equal(head.statusCode, 200);
  assert.equal(head.body ?? "", "");
  assert.match(head.headers["cache-control"], /private/);
  assert.match(head.headers["cache-control"], /no-store/);
  assert.equal(harness.providerCalls.length + harness.putCalls.length + harness.invokeCalls.length, 0,
    "forecast requests cannot invoke providers, write state or trigger publication");
});

test("forecast and input catalog identify both COM317 deliveries from the maintained talks", async () => {
  const read = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
  const protectedInput = buildContentStatsInputs({
    articleConfig: read("../public/_content-stats/inputs.json"),
    talks: read("../src/content/talks.json"),
    videos: read("../src/content/videos.json"),
    books: read("../src/content/books.json"),
    articles: read("../src/content/articles.json")
  });
  const harness = makeApiHarness(makeObjects({ protectedInput }));
  const forecast = forecastBody(await harness.invoke({ path: "/api/audience/forecast", query: {
    horizon: "30", language: "en", metric: "reach", sort: "total", surface: "talks"
  } }));
  const inputs = await harness.invoke({ path: "/api/audience/inputs" });
  assert.equal(inputs.statusCode, 200);
  const catalog = JSON.parse(inputs.body).catalog.forecastActivities;

  for (const [session, day] of [["COM317-R1", "2026-12-01"], ["COM317-R", "2026-12-03"]]) {
    const id = `talk:reinvent-2026-agent-evaluations:${session.toLowerCase()}:prepared:in-person`;
    for (const activities of [forecast.activities, catalog]) {
      const activity = activities.find((row) => row.id === id);
      assert.ok(activity, `${session} retains its stable activity ID`);
      assert.equal(activity.title, `Ship Reliable AI Agents with Strands Evaluation and AgentCore Evaluations · ${session} · ${day}`);
      assert.equal(activity.mode, "in-person");
      assert.equal(activity.prepared, true);
    }
  }
  assert.equal(harness.putCalls.length + harness.providerCalls.length + harness.invokeCalls.length, 0);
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

test("Robot Runner current product metrics keep each window and explicit unknowns", async () => {
  const asOf = "2026-12-09T11:58:00.000Z";
  const current = currentFixture();
  current.audienceCurrent = {
    "robot-runner": {
      product: {
        asOf,
        generatedAt: "2026-12-09T11:59:00.000Z",
        language: "unassigned",
        registeredUsers: 4,
        newUsers: { hours24: 0, days3: null, days7: 3 },
        activeUsers: { hours24: null, days3: 0, days7: 2 },
        bedrockCostUsd: { hours24: 0.000021, days3: 0, days7: null }
      }
    }
  };
  const protectedInput = {
    ...protectedInputFixture(),
    schemaVersion: 15,
    audienceHistory: { "robot-runner": { product: true } }
  };
  const harness = makeApiHarness(makeObjects({ current, protectedInput }));
  const data = apiData(await harness.invoke({ query: {
    start: "2026-12-01", end: "2026-12-09", language: "all"
  } }));
  const robot = graphOf(data).nodes.find((node) => node.id === "robot-runner");
  assert.ok(robot, "the Robot Runner node is present");
  assert.deepEqual(robot.metrics.map(({ label, value, unit, language, coverage, observedAt }) =>
    ({ label, value, unit, language, coverage, observedAt })), [
    { label: "robot-account-stock", value: 4, unit: "users", language: "unassigned", coverage: "complete", observedAt: asOf },
    { label: "robot-account-creations-24h", value: 0, unit: "users", language: "unassigned", coverage: "complete", observedAt: asOf },
    { label: "robot-account-creations-72h", value: null, unit: "users", language: "unassigned", coverage: "unknown", observedAt: asOf },
    { label: "robot-account-creations-168h", value: 3, unit: "users", language: "unassigned", coverage: "complete", observedAt: asOf },
    { label: "robot-account-activity-24h", value: null, unit: "users", language: "unassigned", coverage: "unknown", observedAt: asOf },
    { label: "robot-account-activity-72h", value: 0, unit: "users", language: "unassigned", coverage: "complete", observedAt: asOf },
    { label: "robot-account-activity-168h", value: 2, unit: "users", language: "unassigned", coverage: "complete", observedAt: asOf },
    { label: "robot-bedrock-cost-24h", value: 0.000021, unit: "usd", language: "unassigned", coverage: "complete", observedAt: asOf },
    { label: "robot-bedrock-cost-72h", value: 0, unit: "usd", language: "unassigned", coverage: "complete", observedAt: asOf },
    { label: "robot-bedrock-cost-168h", value: null, unit: "usd", language: "unassigned", coverage: "unknown", observedAt: asOf }
  ]);
  assert.doesNotMatch(JSON.stringify(robot), /registeredUsers|newUsers|activeUsers|bedrockCostUsd|email|accountId/,
    "the private API exposes normalized metric rows, never product or people fields");

  const metricTexts = (page) => {
    const heading = page.nodeList.descendants().find((element) =>
      element.tagName === "BUTTON" && element.getAttribute("data-node-id") === "robot-runner");
    assert.ok(heading, "the Robot Runner node is rendered");
    return heading.parentNode.descendants()
      .filter((element) => element.getAttribute("class") === "audience-node-metric")
      .map((item) => item.descendants().map(({ textContent }) => textContent).join(" "));
  };
  for (const [locale, labels, unknown, zeroUsers, smallCost, zeroCost] of [
    ["en", ["Verified account stock", "Current verified accounts created (72h)", "Account activity by latest login (24h)", "Amazon Bedrock cost (168h)"], "Unknown", "0 users", "$0.000021", "$0.00"],
    ["es", ["Stock de cuentas verificadas", "Cuentas verificadas vigentes creadas (72 h)", "Actividad de cuentas por último acceso (24 h)", "Costo de Amazon Bedrock (168 h)"], "Desconocido", "0 personas", "0,000021", "0,00"]
  ]) {
    const page = makeDashboardPage({ locale, responseBody: data });
    vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
    await new Promise((resolve) => setImmediate(resolve));
    const texts = metricTexts(page);
    labels.forEach((label) => assert.ok(texts.some((value) => value.includes(label)), `${locale} labels ${label}`));
    assert.ok(texts.some((value) => value.includes(unknown)), `${locale} keeps N/A as unknown`);
    assert.ok(texts.some((value) => value.includes(zeroUsers)), `${locale} preserves measured zero users`);
    assert.ok(texts.some((value) => value.includes(smallCost)), `${locale} keeps a nonzero USD cost visible`);
    assert.ok(texts.some((value) => value.includes(zeroCost)), `${locale} preserves measured zero USD cost`);
    assert.equal(texts.some((value) => /registeredUsers|newUsers|activeUsers|bedrockCostUsd/.test(value)), false,
      `${locale} does not expose product field names`);
  }
});

class Element {
  constructor({ dataset = {}, attributes = {}, textContent = "", value = "", tagName = "div", hidden = false, ownerDocument = null } = {}) {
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
    this.ownerDocument = ownerDocument;
  }

  appendChild(child) {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  removeChild(child) {
    this.children.splice(this.children.indexOf(child), 1);
    child.parentNode = null;
    return child;
  }

  replaceChildren(...children) {
    this.children = [];
    for (const child of children) this.appendChild(child);
  }

  descendants() { return this.children.flatMap((child) => [child, ...child.descendants()]); }
  querySelector(selector) { return this.descendants().find((element) => selectorMatches(element, selector)) ?? null; }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  setAttribute(name, value) {
    this.attributes.set(name, String(value));
    if (name.startsWith("data-")) this.dataset[name.slice(5).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())] = String(value);
  }
  removeAttribute(name) {
    this.attributes.delete(name);
    if (name.startsWith("data-")) delete this.dataset[name.slice(5).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())];
  }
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

function makeDashboardPage({ responseBody, locale = "en", fetchFixture, withEditor = false, mode = "history" } = {}) {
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
  const series = root.appendChild(new Element({ dataset: { audienceSeries: "" } }));
  const totals = root.appendChild(new Element({ dataset: { audienceTotals: "" } }));
  const coverage = root.appendChild(new Element({ dataset: { audienceCoverage: "" } }));
  const indirect = root.appendChild(new Element({ dataset: { audienceIndirect: "" } }));
  const sourceHistory = root.appendChild(new Element({ dataset: { audienceSourceHistory: "" } }));
  const nodeList = root.appendChild(new Element({ dataset: { audienceNodes: "" } }));
  const refresh = root.appendChild(new Element({ dataset: { audienceRefresh: "" }, tagName: "button" }));
  const forecastMode = root.appendChild(new Element({ dataset: { audienceMode: "" }, tagName: "select", value: mode }));
  const forecast = root.appendChild(new Element({ dataset: { audienceForecast: "" } }));
  const forecastStatus = forecast.appendChild(new Element({ dataset: { audienceForecastStatus: "" }, attributes: { role: "status", "aria-live": "polite" } }));
  const forecastSurface = forecast.appendChild(new Element({ dataset: { audienceForecastSurface: "" }, tagName: "select", value: "all" }));
  const forecastHorizon = forecast.appendChild(new Element({ dataset: { audienceForecastHorizon: "" }, tagName: "select", value: "30" }));
  const forecastLanguage = forecast.appendChild(new Element({ dataset: { audienceForecastLanguage: "" }, tagName: "select", value: "all" }));
  const forecastMetric = forecast.appendChild(new Element({ dataset: { audienceForecastMetric: "" }, tagName: "select", value: "reach" }));
  const forecastDestination = forecast.appendChild(new Element({ dataset: { audienceForecastDestination: "" }, tagName: "select", value: "robot-runner" }));
  const forecastSort = forecast.appendChild(new Element({ dataset: { audienceForecastSort: "" }, tagName: "select", value: "total" }));
  const forecastRows = forecast.appendChild(new Element({ dataset: { audienceForecastRows: "" } }));
  const forecastSelection = forecast.appendChild(new Element({ dataset: { audienceForecastSelection: "" }, attributes: { role: "status", "aria-live": "polite" } }));
  let editor;
  let inputStatus;
  let inputSavedState;
  let inputSave;
  let inputCancel;
  let inputReload;
  let inputPublish;
  let inputImport;
  let inputPreview;
  let inputPreviewSummary;
  let inputApply;
  let inputAddObservation;
  let inputAddEffort;
  let inputEffort;
  let inputRows;
  if (withEditor) {
    editor = root.appendChild(new Element({ dataset: { audienceInputs: "" }, attributes: { role: "region", "aria-label": "Manual audience inputs" } }));
    inputStatus = editor.appendChild(new Element({ dataset: { audienceInputStatus: "" }, attributes: { role: "status", "aria-live": "polite" } }));
    inputSavedState = editor.appendChild(new Element({ dataset: { audienceInputSaved: "" } }));
    editor.appendChild(new Element({ dataset: { audienceInputPublication: "" } }));
    editor.appendChild(new Element({ dataset: { audienceInputVerification: "" } }));
    editor.appendChild(new Element({ dataset: { audienceInputCurrent: "" } }));
    inputSave = editor.appendChild(new Element({ dataset: { audienceInputSave: "" }, tagName: "button", attributes: { type: "button" }, textContent: "Save inputs" }));
    inputCancel = editor.appendChild(new Element({ dataset: { audienceInputCancel: "" }, tagName: "button", attributes: { type: "button" }, textContent: "Cancel" }));
    inputReload = editor.appendChild(new Element({ dataset: { audienceInputReload: "" }, tagName: "button", attributes: { type: "button" }, textContent: "Reload saved" }));
    inputPublish = editor.appendChild(new Element({ dataset: { audienceInputPublish: "" }, tagName: "button", attributes: { type: "button" }, textContent: "Publish" }));
    inputImport = editor.appendChild(new Element({ dataset: { audienceInputImport: "" }, tagName: "textarea", attributes: { 'aria-label': "Import JSON" } }));
    inputPreview = editor.appendChild(new Element({ dataset: { audienceInputPreview: "" }, tagName: "button", attributes: { type: "button" }, textContent: "Preview import" }));
    inputPreviewSummary = editor.appendChild(new Element({ dataset: { audienceInputPreviewSummary: "" }, attributes: { role: "status", "aria-live": "polite" } }));
    inputApply = editor.appendChild(new Element({ dataset: { audienceInputApply: "" }, tagName: "button", attributes: { type: "button" }, textContent: "Apply import" }));
    inputAddObservation = editor.appendChild(new Element({ dataset: { audienceAddObservation: "" }, tagName: "button" }));
    inputEffort = editor.appendChild(new Element({ dataset: { audienceEffort: "" } }));
    inputAddEffort = editor.appendChild(new Element({ dataset: { audienceAddEffort: "" }, tagName: "button" }));
    inputRows = editor.appendChild(new Element({ dataset: { audienceObservations: "" } }));
    editor.appendChild(new Element({ dataset: { audienceSelection: "" } }));
    editor.appendChild(new Element({ dataset: { audienceForecastActivities: "" } }));
    editor.appendChild(new Element({ dataset: { audienceForecastAssumptions: "" } }));
    editor.appendChild(new Element({ dataset: { audienceForecastEffort: "" } }));
  }
  const elements = [root, ...root.descendants()];
  const documentRef = {
    activeElement: null,
    querySelector(selector) { return [root, ...root.descendants()].find((element) => selectorMatches(element, selector)) ?? null; },
    querySelectorAll(selector) { return [root, ...root.descendants()].filter((element) => selectorMatches(element, selector)); },
    createElement(tagName) { return new Element({ tagName, ownerDocument: documentRef }); }
  };
  for (const element of elements) element.ownerDocument = documentRef;
  const fetchCalls = [];
  const windowRef = { addEventListener() {}, removeEventListener() {}, location: { origin: audienceOrigin } };
  const context = {
    document: documentRef,
    window: windowRef,
    crypto: webcrypto,
    TextEncoder,
    URL,
    URLSearchParams,
    fetch: async (url, options = {}) => {
      fetchCalls.push({ url: String(url), options });
      if (fetchFixture) return fetchFixture(url, options);
      return { ok: true, status: 200, headers: fetchHeaders(), json: async () => responseBody };
    },
    console: { log() {}, info() {}, warn() {}, error() {} }
  };
  return { root, language, start, end, series, totals, graph, simpleIn, simpleOut, detail, nodeDetail, status, comparison, coverage, indirect, sourceHistory, nodeList, refresh,
    forecastMode,
    forecast, forecastStatus, forecastSurface, forecastHorizon, forecastLanguage, forecastMetric, forecastDestination, forecastSort,
    forecastRows, forecastSelection,
    editor, inputStatus, inputSavedState, inputSave, inputCancel, inputReload, inputPublish, inputImport, inputPreview, inputPreviewSummary, inputApply,
    inputAddObservation, inputAddEffort, inputRows, inputEffort, fetchCalls, context };
}

test("dashboard loads another history page and asks for a reload on version conflict", async () => {
  const version = "d".repeat(64);
  const range = { start: "2026-02-01", end: "2026-02-28", language: "all" };
  const first = { date: "2026-02-01", language: "en", path: "/first", views: 10 };
  const second = { date: "2026-02-02", language: "en", path: "/second", views: 20 };
  const responseBody = { range, sourceHistory: { "simple-aws": { traffic: {
    status: "complete", coverage: "complete", rows: [first],
    page: { version, nextOffset: 1, totalRows: 3 }
  } } } };
  const page = makeDashboardPage({ fetchFixture(url) {
    const cursor = new URL(url, audienceOrigin).searchParams.get("history");
    if (cursor === `simple-aws/traffic/1/${version}`) return {
      ok: true, status: 200, json: async () => ({ rows: [second], page: { version, nextOffset: 2, totalRows: 3 } })
    };
    if (cursor === `simple-aws/traffic/2/${version}`) return { ok: false, status: 409 };
    return { ok: true, status: 200, json: async () => responseBody };
  } });
  vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
  const byClass = (value) => page.sourceHistory.descendants().find((item) => item.getAttribute("class") === value);
  await untilEditorUpdates(() => byClass("audience-source-history-more"), "the first page exposes a continuation");
  const button = byClass("audience-source-history-more");
  button.click();
  await untilEditorUpdates(() => page.sourceHistory.descendants().some(({ textContent }) => textContent.includes("/second")),
    "the second page is appended to the same table");
  assert.ok(page.sourceHistory.descendants().some(({ textContent }) => textContent.includes("/first")));
  assert.deepEqual([...new URL(page.fetchCalls.at(-1).url, audienceOrigin).searchParams].slice(0, 3), Object.entries(range));
  button.click();
  await untilEditorUpdates(() => button.textContent === "Reload date range", "stale records are not appended");
  button.click();
  await untilEditorUpdates(() => byClass("audience-source-history-more") !== button, "reload redraws the first page");
  assert.ok(page.sourceHistory.descendants().every(({ textContent }) => !textContent.includes("/second")));
});

test("dashboard sends the SQL continuation unchanged and ignores an older language page", async () => {
  const version = "d".repeat(64);
  const firstCursor = "eyJsYXN0IjpbIjIwMjYtMTItMDciLCIvY29udGludWFyIl19";
  const pendingCursor = "eyJsYXN0IjpbIjIwMjYtMTItMDciLCIvem9uYSJdfQ";
  const latePage = Promise.withResolvers();
  const range = { start: "2026-12-07", end: "2026-12-08", language: "all" };
  const row = (path, language = "es") => ({ date: range.start, language, path, views: 5 });
  const history = (rows, nextCursor, totalRows) => ({
    status: "complete", coverage: "complete", rows, page: { nextCursor, totalRows, version }
  });
  const responseFor = (language, report) => ({
    range: { ...range, language },
    sourceHistory: { "aws-for-engineers": { traffic: report } }
  });
  const jsonResponse = (payload) => ({ ok: true, status: 200, json: async () => payload });
  const page = makeDashboardPage({ locale: "es", fetchFixture(url) {
    const params = new URL(url, audienceOrigin).searchParams;
    if (params.get("history") === firstCursor) {
      return jsonResponse(history([row("/segunda")], pendingCursor, 3));
    }
    if (params.get("history") === pendingCursor) return latePage.promise;
    if (params.get("language") === "en") {
      return jsonResponse(responseFor("en", history([row("/english", "en")], null, 1)));
    }
    return jsonResponse(responseFor("all", history([row("/primera")], firstCursor, 3)));
  } });
  vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
  const more = () => page.sourceHistory.descendants().find((item) =>
    item.getAttribute("class") === "audience-source-history-more");
  const shows = (path) => page.sourceHistory.descendants().some(({ textContent }) => textContent.includes(path));
  await untilEditorUpdates(() => more(), "SQL detail with more rows must expose its opaque continuation");
  const button = more();
  button.click();
  await untilEditorUpdates(() => shows("/segunda"), "the opaque continuation appends its rows");
  const nextUrl = new URL(page.fetchCalls.at(-1).url, audienceOrigin);
  assert.deepEqual(Object.fromEntries(nextUrl.searchParams), { ...range, history: firstCursor });
  assert.ok(shows("/primera"));

  button.click();
  await untilEditorUpdates(() => page.fetchCalls.some(({ url }) =>
    new URL(url, audienceOrigin).searchParams.get("history") === pendingCursor), "the subsequent cursor is requested");
  page.language.value = "en";
  page.language.dispatch("change");
  await untilEditorUpdates(() => shows("/english"), "the latest language selection is visible");
  latePage.resolve(jsonResponse(history([row("/tarde")], null, 3)));
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(shows("/english"));
  for (const path of ["/primera", "/segunda", "/tarde"]) assert.equal(shows(path), false);
  assert.equal(more(), undefined);
});

test("dashboard labels secondary clicks, publication cohorts and confirmed private reach independently", async () => {
  const range = { start: "2026-09-01", end: "2026-09-30", language: "all" };
  const edge = { source: "simple-aws", destination: "personal-site", value: 16, unit: "sessions",
    coverage: "complete", language: "en", basis: "observed", observations: [
      { value: 3, unit: "clicks", basis: "observed", start: "2026-09-05", end: "2026-09-26" }
    ] };
  const result = { period: "total", language: "all", format: "articles", value: 130, unit: "views", coverage: "partial" };
  const report = { coverage: "complete", startDate: range.start, endDate: range.end,
    observedAt: "2026-12-09T10:00:00.000Z", rows: [{ publishedAt: "2026-09-05T10:00:00.000Z", language: "en", webViews: 150 }] };
  const metric = { label: "postStats", value: 150, unit: "views", category: "consumption", coverage: "complete",
    period: "publication-cohort", counter: "lifetime", cohortStart: "2026-09-05", cohortEnd: "2026-09-05", observedAt: report.observedAt };
  const responseBody = { range, graph: { edges: [edge], nodes: [{ id: "simple-aws", metrics: [metric] }] },
    sourceHistory: { "simple-aws": { postStats: report } },
    publicSummary: { groups: { contentReach: { results: [{ ...result, value: 120 }] } } },
    publicComparison: { status: "pending", confirmedReach: { results: [result] } }
  };
  const page = makeDashboardPage({ responseBody, locale: "es" });
  vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
  await untilEditorUpdates(() => page.sourceHistory.children.length > 0, "history rendered");
  page.simpleIn.click();
  assert.match(page.detail.textContent, /16 sesiones.*3 clics.*2026-09-05–2026-09-26/i);
  const renderedText = (node) => node.descendants().map(({ textContent }) => textContent).join(" ");
  assert.match(renderedText(page.nodeList), /Vistas acumuladas de estos posts.*150 vistas.*Fechas de publicación.*2026-12-09/i);
  assert.match(renderedText(page.sourceHistory), /contadores acumulados.*fecha de publicación.*150 vistas/i);
  assert.match(renderedText(page.comparison), /Alcance confirmado.*130 vistas.*Alcance publicado.*120 vistas/i);
});

test("dashboard displays known clicks when arrival quantity is zero plus null", async (t) => {
  const { historyFlow } = await import("../infra/audience-history-flow.mjs");
  const group = (sourceId, reportName) => ({ sourceId, reportName,
    reports: [{ provider: "ga4", definitionVersion: 1, timeZone: "UTC", selector: {} }] });
  const destination = group("donde-aprendo-aws", "inbound");
  const origin = group("robot-runner", "outbound");
  const row = (peer, date, value) => ({ peer, date, value, language: "es", timeZone: "UTC", quantityUncertain: value === null,
    selectedCount: 1, knownSum: value, hasNull: value === null, unassignedKnownSum: 0, unassignedHasNull: false });
  const range = { start: "2026-01-01", end: "2026-01-02", language: "es" };
  for (const known of [0, 7]) await t.test("known arrival " + known, async () => {
    const edges = historyFlow([destination, origin], new Map([
      [destination, { total: known || null, status: "partial", flowStatus: "partial", completeZone: new Map(), edges: [
        row("robot-runner", range.start, known), row("robot-runner", range.end, null)
      ] }],
      [origin, { total: 9, status: "complete", flowStatus: "complete", completeZone: new Map(), edges: [row("donde-aprendo-aws", range.start, 9)] }]
    ]), range, () => "complete", (peer) => peer).edges;
    const responseBody = { range, versions: { configRevision: "d".repeat(40), dataRevision: 31, calculationVersion: CALCULATION_VERSION },
      focus: "donde-aprendo-aws", series: [], totals: {}, coverage: {}, sourceHistory: {},
      graph: { nodes: [{ id: "robot-runner", label: "Robot Runner" }, { id: "donde-aprendo-aws", label: "Dónde Aprendo AWS" }], edges } };
    const page = makeDashboardPage({ responseBody, locale: "es" });
    page.root.setAttribute("data-audience-read-only", "");
    vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
    await untilEditorUpdates(() => page.nodeList.children.length > 0, "known flow graph rendered");
    const connections = page.root.descendants().filter((element) =>
      element.getAttribute("data-edge-source") === "robot-runner" && element.getAttribute("data-edge-destination") === "donde-aprendo-aws");
    assert.ok(connections.length);
    assert.ok(connections.some(({ textContent }) => known ? /7 sesiones/.test(textContent) : /9 clics/.test(textContent)));
    assert.ok(connections.every(({ textContent }) => !/0 sesiones/.test(textContent)), "an unknown arrival never renders as zero sessions");
  });
});

test("dashboard distinguishes partial clicks from partial sessions on the same connection", async (t) => {
  const { historyFlow } = await import("../infra/audience-history-flow.mjs");
  const range = { start: "2026-01-01", end: "2026-01-02", language: "es" };
  const group = (sourceId, reportName) => ({ sourceId, reportName,
    reports: [{ provider: "ga4", definitionVersion: 1, timeZone: "UTC", selector: {} }] });
  const inbound = group("donde-aprendo-aws", "inbound");
  const outbound = group("robot-runner", "outbound");
  const aggregate = (peer, value, partial) => {
    const status = partial ? "partial" : "complete";
    // The numeric subtotal and dates stay identical when a second fact on that day is null.
    const row = (date, value) => ({ peer, date, value, language: "es", timeZone: "UTC", quantityUncertain: partial && date === range.start,
      selectedCount: 1, knownSum: value, hasNull: partial && date === range.start || value === null,
      unassignedKnownSum: 0, unassignedHasNull: false });
    return { total: value, status, flowStatus: status, completeZone: new Map(),
      edges: [row(range.start, value), row(range.end, 0)] };
  };
  async function render(locale, incomplete) {
    const { edges } = historyFlow([inbound, outbound], new Map([
      [inbound, aggregate(outbound.sourceId, 7, incomplete === "sessions")],
      [outbound, aggregate(inbound.sourceId, 9, incomplete === "clicks")]
    ]), range, () => "complete", (peer) => peer);
    const responseBody = { range, versions: { configRevision: "d".repeat(40), dataRevision: 31, calculationVersion: CALCULATION_VERSION },
      focus: inbound.sourceId, series: [], totals: {}, coverage: {}, sourceHistory: {},
      graph: { nodes: [{ id: outbound.sourceId, label: "Robot Runner" }, { id: inbound.sourceId, label: "Dónde Aprendo AWS" }], edges } };
    const page = makeDashboardPage({ responseBody, locale });
    const list = page.root.appendChild(new Element({ dataset: { audienceEdgeList: "" } }));
    page.root.setAttribute("data-audience-read-only", "");
    vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
    await untilEditorUpdates(() => list.children.length > 0, "connection list rendered");
    const button = list.children.find(el => el.getAttribute("data-edge-source") === outbound.sourceId);
    assert.ok(button);
    button.dispatch("keydown", { key: "Enter" });
    return { list: button.textContent, accessible: button.getAttribute("aria-label"), selected: page.detail.textContent };
  }
  for (const locale of ["es", "en"]) {
    const partial = locale === "es" ? /parcial/i : /partial/i;
    const sessions = locale === "es" ? /7 sesiones/i : /7 sessions/i;
    const clicks = locale === "es" ? /9 clics/i : /9 clicks/i;
    const full = await render(locale);
    const missingClick = await render(locale, "clicks");
    const missingArrival = await render(locale, "sessions");
    for (const view of Object.keys(full)) {
      await t.test(locale + " " + view + " units", () => {
        for (const label of [full[view], missingClick[view], missingArrival[view]]) {
          assert.match(label, sessions);
          assert.match(label, clicks);
          assert.doesNotMatch(label, /9 (sessions|sesiones)|7 (clicks|clics)/i);
        }
      });
      for (const [label, incomplete] of [[full[view], "none"], [missingClick[view], "clicks"], [missingArrival[view], "sessions"]]) {
        await t.test(locale + " " + view + " incomplete quantity: " + incomplete, () => {
          const complete = locale === "es" ? /\bcomplet[oa]s?\b/i : /\bcomplete\b/i;
          // The primary arrival precedes the click. Check the two descriptions independently.
          const split = label.search(clicks);
          assert.ok(label.search(sessions) >= 0 && split > label.search(sessions));
          for (const [segment, unit] of [[label.slice(0, split), "sessions"], [label.slice(split), "clicks"]]) {
            if (unit === incomplete) assert.match(segment, partial);
            else {
              assert.match(segment, complete);
              assert.doesNotMatch(segment, partial);
            }
          }
        });
      }
    }
  }
});

const publicationVersions = { configRevision: "d".repeat(40), dataRevision: 31, calculationVersion: CALCULATION_VERSION };
const panelRange = { start: "2026-01-01", end: "2026-02-28", language: "all" };
const flushDashboard = () => new Promise((resolve) => setImmediate(resolve));

function publicationPayload({ status = "up-to-date", count = 175, served = count, versions = publicationVersions,
  checkedAt = "2026-12-12T15:23:41.000Z" } = {}) {
  const reach = (attendance) => {
    const group = publicFixtureV2({ attendanceCount: attendance }).groups.contentReach;
    assert.ok(reachProjection.isValidContentReachGroup(group), "each fixture is a supported public reach group");
    return group;
  };
  const readable = status !== "unverified";
  return {
    versions, publicComparison: { status, confirmedReach: reach(count), checkedAt,
      currentAt: "2026-12-11T11:00:00.000Z",
      ...(readable ? { publishedAt: "2026-12-10T13:00:00.000Z", etag: '"object-7"' } : {}) },
    publicSummary: readable ? { groups: { contentReach: reach(served) } } : null
  };
}

function reachPanel(page) {
  const elements = page.comparison.descendants();
  return {
    text: [page.comparison, ...elements].map((el) => el.textContent).join(" "),
    rows: (format, period = "total") => elements.filter((el) =>
      el.getAttribute("data-format") === format && el.getAttribute("data-period") === period),
    state: (name) => elements.some((el) => el.getAttribute("class")?.split(/\s+/).includes("state-" + name))
  };
}

function controlledHistory(locale = "es") {
  const summaries = [];
  const panels = [];
  const details = [];
  const page = makeDashboardPage({ locale, withEditor: true, fetchFixture: async (url, options) => {
    const parsed = new URL(url, audienceOrigin);
    if (parsed.pathname === "/api/audience/forecast") {
      return { status: 200, ok: true, headers: fetchHeaders(), json: async () => forecastUiFixture() };
    }
    // Allow a delayed reply even after cancellation, as with a response already in flight.
    return new Promise((resolve) => {
      const queue = parsed.searchParams.get("panel") === "publication" ? panels
        : parsed.searchParams.has("panel") || parsed.searchParams.has("history") ? details : summaries;
      queue.push({ url: parsed, options, reply(body, status = 200, headers = {}) {
        resolve({ status, ok: status === 200, headers: fetchHeaders(headers), json: async () => body });
      } });
    });
  } });
  page.root.setAttribute("data-audience-read-only", "");
  page.context.AbortController = AbortController;
  const clock = controlDashboardTimers(page);
  vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
  async function openHistory(versions = publicationVersions) {
    const request = summaries.shift();
    assert.ok(request, "a History summary is requested");
    const range = Object.fromEntries(request.url.searchParams);
    assert.equal(range.language, page.language.value);
    assert.equal(range.end, page.end.value);
    request.reply({ range, versions, focus: siteId, timeZone: "UTC", observedAt: "2026-03-01T12:00:00.000Z",
      series: [{ date: range.start, views: 36, clicks: 731, sessions: 16, inbound: 16 }],
      totals: { views: 36, clicks: 731, sessions: 16, inbound: 16 }, coverage: { traffic: "complete" },
      graph: {
        nodes: [{ id: "simple-aws", label: "Simple AWS" }, { id: siteId, label: "guilleojeda.com",
          metrics: [{ label: "traffic", value: 36, unit: "views", coverage: "complete", sourceId: siteId }] },
          { id: directoryId, label: "Dónde Aprendo AWS" }, { id: "meetup", label: "Meetup" }],
        edges: [{ source: "simple-aws", destination: siteId, value: 16, unit: "sessions", basis: "observed" },
          { source: siteId, destination: directoryId, value: 57, unit: "sessions", basis: "observed" },
          { source: directoryId, destination: "meetup", value: 62, unit: "clicks", basis: "observed" }]
      } });
    await flushDashboard();
    assert.equal(page.status.getAttribute("data-state"), "ready", "the graph works without waiting for publication");
    assert.match(page.simpleIn.textContent, /16/);
  }
  async function graph(versions = publicationVersions) {
    await openHistory(versions);
    assert.equal(panels.length, 1, "the candidate automatically checks the cut returned by History");
    const panel = panels.shift();
    assert.equal(panel.url.pathname, "/api/audience");
    for (const key of Object.keys(versions)) assert.equal(panel.url.searchParams.get(key), String(versions[key]), key);
    assert.equal(panel.options.cache, "no-store");
    return panel;
  }
  return { page, summaries, panels, details, graph, openHistory, ...clock };
}

const historyText = (element) => [element, ...element.descendants()].map((el) => el.textContent).join(" ");
const directoryId = "donde-aprendo-aws";
const siteId = "personal-site";

function historyButton(page, attribute, value) {
  const button = page.root.descendants().find((el) =>
    el.tagName === "BUTTON" && el.getAttribute("data-audience-" + attribute) === value);
  assert.ok(button, `visible action for ${attribute} ${value}`);
  return button;
}

function takeDetail(requests, panel, source, range = panelRange) {
  const index = requests.findIndex(({ url }) => url.searchParams.get("panel") === panel &&
    url.searchParams.get("source") === source);
  assert.notEqual(index, -1, `missing on-demand ${panel} for ${source}`);
  const [request] = requests.splice(index, 1);
  for (const [key, value] of Object.entries({ ...range, ...publicationVersions })) {
    assert.equal(request.url.searchParams.get(key), String(value), key);
  }
  assert.equal(request.options.cache, "no-store");
  assert.equal(request.url.pathname, "/api/audience");
  return request;
}

const historySeries = (views, clicks) => [{ date: panelRange.start, views, sessions: 2371, clicks, inbound: 2372 }];
const focusResult = (focus, views) => ({ range: panelRange, versions: publicationVersions, focus,
  timeZone: "UTC", observedAt: "2026-03-01T12:00:00.000Z", series: historySeries(views, 188),
  totals: { views, clicks: 188, inbound: 2372, sessions: 2371 }, coverage: { traffic: "complete" } });

test("candidate changes the selected series and reveals the measured and estimated inputs without waiting for S3", async () => {
  for (const locale of ["en", "es"]) {
    const { openHistory, page, details, panels } = controlledHistory(locale);
    await openHistory();
    assert.match(historyText(page.series), /731/);
    assert.match(historyText(page.totals), /731/);
    assert.ok(details.every(({ url }) => !["report", "connection", "surface"].includes(url.searchParams.get("panel"))));
    const button = historyButton(page, "node", directoryId);
    button.focus();
    button.click();
    await flushDashboard();
    const surface = takeDetail(details, "surface", directoryId);
    surface.reply(focusResult(directoryId, 845));
    await flushDashboard();
    assert.match(historyText(page.series), /845/);
    assert.match(historyText(page.series), /188/);
    assert.doesNotMatch(historyText(page.series), /731/);
    assert.match(historyText(page.totals), /845/);
    assert.match(historyText(page.nodeDetail), /Dónde Aprendo AWS/);
    const paths = takeDetail(details, "paths", directoryId);
    paths.reply({ ...panelEnvelope, rows: [
      { source: siteId, via: directoryId, destination: "meetup", incoming: 57, outgoing: 62, denominator: 2371,
        value: 57 * 62 / 2371, basis: "estimated", unit: "clicks", language: "all", start: panelRange.start,
        end: panelRange.end, coverage: "complete" }
    ], page: { totalRows: 1, nextCursor: null, version: "e".repeat(64) } });
    await flushDashboard();
    const rendered = historyText(page.indirect);
    for (const expected of [/meetup/i, /57/, /62/, /2[., ]?371/, /1[.,]49/, locale === "es" ? /estimad/i : /estimat/i]) {
      assert.match(rendered, expected);
    }
    assert.equal(page.indirect.hidden, false);
    assert.equal(panels.length, 1);
    panels.shift().reply(publicationPayload());
    await flushDashboard();
    assert.match(historyText(page.series), /845/);
    assert.ok(reachPanel(page).state("up-to-date"));
  }
});

const panelEnvelope = { versions: publicationVersions, range: panelRange };
test("the last selection wins across A-B-A, delayed success and a cancelled busy retry", async () => {
  const { openHistory, page, details, flush, timers } = controlledHistory();
  await openHistory();
  const choose = async (id) => {
    historyButton(page, "node", id).click();
    await flushDashboard();
    return takeDetail(details, "surface", id);
  };
  const old = await choose(directoryId);
  const transient = await choose("simple-aws");
  transient.reply({ error: "database-busy" }, 503, { "Retry-After": "2" });
  await flushDashboard();
  assert.ok([...timers.values()].some(({ milliseconds }) => milliseconds >= 2000));
  const current = await choose(directoryId);
  current.reply(focusResult(directoryId, 845));
  await flush();
  old.reply(focusResult(directoryId, 999));
  await flushDashboard();
  assert.equal(details.filter(({ url }) => url.searchParams.get("panel") === "surface").length, 0);
  assert.match(historyText(page.series), /845/);
  assert.doesNotMatch(historyText(page.series), /999/);
});

function trafficPage(path, nextCursor, versions = publicationVersions) {
  return { ...panelEnvelope, versions, source: siteId, report: "traffic", status: "complete", coverage: "complete",
    observedAt: "2026-03-01T12:00:00.000Z", timeZone: "UTC", unit: "views", total: 36,
    rows: [{ date: panelRange.start, path, language: "es", views: 12 }],
    page: { version: "a".repeat(64), nextCursor, totalRows: 3 } };
}

test("candidate evidence is requested once per page and recovers from a conflict without mixing cuts", async () => {
  const { page, graph, openHistory, details, panels } = controlledHistory();
  await openHistory();
  assert.ok(!details.some(({ url }) => url.searchParams.has("history") || url.searchParams.get("panel") === "report"));
  historyButton(page, "report", "traffic").click();
  await flushDashboard();
  const first = takeDetail(details, "report", siteId);
  assert.equal(first.url.searchParams.get("report"), "traffic");
  first.reply(trafficPage("/first", "cursor1"));
  await flushDashboard();
  const more = () => page.sourceHistory.descendants().find((item) =>
    item.getAttribute("class") === "audience-source-history-more");
  const nextRequest = async (cursor) => {
    const next = more();
    assert.ok(next);
    next.click();
    next.click();
    await flushDashboard();
    const pending = details.filter(({ url }) => url.searchParams.has("history"));
    assert.equal(pending.length, 1);
    assert.deepEqual(Object.fromEntries(pending[0].url.searchParams), { ...panelRange, history: cursor });
    details.splice(details.indexOf(pending[0]), 1);
    return pending[0];
  };
  (await nextRequest("cursor1")).reply(trafficPage("/second", "cursor2"));
  await flushDashboard();
  assert.equal(historyText(page.sourceHistory).match(/\/second/g)?.length, 1);
  (await nextRequest("cursor2")).reply({ error: "history-changed" }, 409);
  await flushDashboard();
  assert.match(historyText(page.sourceHistory), /actualiz|recarg|cambi/i);
  assert.match(historyText(page.totals), /731/);
  assert.match(historyText(page.sourceHistory), /\/first/);
  assert.equal(panels.length, 1);
  panels.shift().reply(publicationPayload());
  await flushDashboard();
  page.refresh.click();
  const updated = { ...publicationVersions, dataRevision: 32 };
  (await graph(updated)).reply(publicationPayload({ versions: updated }));
  await flushDashboard();
  assert.doesNotMatch(historyText(page.sourceHistory), /\/first|\/second/);
  assert.ok(reachPanel(page).state("up-to-date"));
});

test("candidate rejects evidence from a different cut and keeps usable totals on failure", async () => {
  for (const status of [200, 500]) {
    const { openHistory, page, details, timers } = controlledHistory("en");
    await openHistory();
    historyButton(page, "report", "traffic").click();
    await flushDashboard();
    takeDetail(details, "report", siteId).reply(status === 200 ?
      trafficPage("/wrong-cut", null, { ...publicationVersions, dataRevision: 60 }) : { error: "unavailable" }, status);
    await flushDashboard();
    assert.doesNotMatch(historyText(page.sourceHistory), /wrong-cut/);
    assert.match(historyText(page.sourceHistory), /reload|refresh|changed|try again|failed|unable|unavailable/i);
    assert.match(historyText(page.totals), /731/);
    assert.equal(timers.size, 0);
  }
});

test("candidate read-only dashboard displays confirmed and published attendance without loading the editor", async () => {
  for (const locale of ["es", "en"]) {
    const { page, panels, graph } = controlledHistory(locale);
    assert.equal(panels.length, 0, "no request before History identifies its cut");
    const panel = await graph();
    page.simpleIn.click();
    assert.match(page.detail.textContent, /16/);
    assert.match(reachPanel(page).text, locale === "es" ? /cargando|verificando|comprobando/i : /loading|checking|verifying/i);
    assert.equal(reachPanel(page).rows("attendance").length, 0);
    panel.reply(publicationPayload({ status: "pending", served: 180 }));
    await flushDashboard();
    const view = reachPanel(page);
    assert.ok(view.state("pending"));
    assert.match(view.text, locale === "es" ? /Alcance confirmado.*Alcance publicado/i : /Confirmed reach.*Published reach/i);
    const values = view.rows("attendance");
    assert.equal(values.length, 2);
    assert.match(values[0].textContent, locale === "es" ? /175 asistencias/ : /175 attendances/);
    assert.match(values[1].textContent, /180/);
    assert.match(view.rows("all")[0].textContent, /187/);
    assert.match(view.rows("all")[1].textContent, /192/);
    assert.match(view.rows("articles")[0].textContent, locale === "es" ? /parcial/i : /partial/i);
    assert.match(view.rows("articles", "7d")[0].textContent, /2026-11-22.*2026-11-28/);
    assert.doesNotMatch(view.text, /2026-01-01|2026-02-28/);
    for (const stamp of ["2026-12-11", "2026-12-10", "2026-12-12"]) assert.ok(view.text.includes(stamp), stamp);
    assert.match(page.detail.textContent, /16/, "resolving the panel preserves the selected edge");
    assert.equal(page.comparison.hidden, false);
    assert.equal(page.editor.hidden, true);
    assert.equal(page.forecastMode.hidden, false);
    assert.ok(page.fetchCalls.every(({ url, options }) => new URL(url, audienceOrigin).pathname === "/api/audience" &&
      (options.method ?? "GET") === "GET"), "no owner reads or writes while viewing the candidate");
  }
});

test("candidate Refresh rereads publication on unchanged SQL and recovers from S3 failure", async () => {
  const { page, graph } = controlledHistory();
  (await graph()).reply(publicationPayload({ status: "pending", served: 180 }));
  await flushDashboard();
  assert.ok(reachPanel(page).state("pending"));
  page.refresh.click();
  (await graph()).reply(publicationPayload({ status: "unverified" }));
  await flushDashboard();
  const failed = reachPanel(page);
  assert.equal(page.status.getAttribute("data-state"), "ready");
  assert.ok(failed.state("unverified"));
  assert.equal(failed.rows("attendance").length, 1);
  assert.match(failed.rows("attendance")[0].textContent, /175/);
  assert.doesNotMatch(failed.text, /\b180\b/);
  page.refresh.click();
  (await graph()).reply(publicationPayload({ checkedAt: "2026-12-13T16:33:00.000Z" }));
  await flushDashboard();
  assert.ok(reachPanel(page).state("up-to-date"));
  assert.match(reachPanel(page).text, /2026-12-13/);
  const rows = reachPanel(page).rows("attendance");
  assert.equal(rows.length, 2);
  rows.forEach((row) => assert.match(row.textContent, /175/));
});

test("candidate distinguishes an observed Spanish zero from unknown attendance", async () => {
  const { page, graph } = controlledHistory();
  const initial = await graph();
  page.language.value = "es";
  page.language.dispatch("change");
  const second = await graph();
  second.reply(publicationPayload());
  await flushDashboard();
  const spanish = reachPanel(page);
  assert.ok(spanish.rows("articles").every((row) => row.getAttribute("data-language") === "es"));
  assert.match(spanish.rows("articles")[0].textContent, /\b0 vistas/);
  assert.match(spanish.rows("attendance")[0].textContent, /desconocid|no disponible|sin dato/i);
  assert.doesNotMatch(spanish.rows("attendance")[0].textContent, /\b0\b|175/);
  initial.reply(publicationPayload({ status: "pending", served: 998 }));
  await flushDashboard();
  assert.doesNotMatch(reachPanel(page).text, /998/);
});

test("candidate rejects late A-B-A and double refresh comparisons even on the same SQL revision", async () => {
  const { page, graph } = controlledHistory();
  const first = await graph();
  page.language.value = "es";
  page.language.dispatch("change");
  const second = await graph();
  page.language.value = "all";
  page.language.dispatch("change");
  const again = await graph();
  again.reply(publicationPayload());
  await flushDashboard();
  assert.ok(reachPanel(page).state("up-to-date"));
  first.reply(publicationPayload({ status: "pending", served: 998 }));
  second.reply(publicationPayload({ status: "pending", served: 997 }));
  await flushDashboard();
  assert.ok(reachPanel(page).state("up-to-date"));
  assert.match(reachPanel(page).rows("attendance")[0].textContent, /175/);
  assert.doesNotMatch(reachPanel(page).text, /998|997/);
  page.refresh.click();
  const older = await graph();
  page.refresh.click();
  const current = await graph();
  current.reply(publicationPayload({ status: "pending", served: 180 }));
  await flushDashboard();
  older.reply(publicationPayload());
  await flushDashboard();
  assert.ok(reachPanel(page).state("pending"));
  assert.match(reachPanel(page).rows("attendance")[1].textContent, /180/);
});

test("candidate discards a successful comparison that belongs to another cut", async () => {
  const { page, graph } = controlledHistory();
  const request = await graph();
  request.reply(publicationPayload({ versions: { ...publicationVersions, dataRevision: 32 } }));
  await flushDashboard();
  assert.equal(page.status.getAttribute("data-state"), "ready");
  assert.equal(reachPanel(page).rows("attendance").length, 0);
  assert.ok(!reachPanel(page).state("up-to-date"));
  assert.match(reachPanel(page).text, /cambi|actualiz|recarg|no comprobada/i);
});

test("an ordinary dashboard keeps the combined response and never requests the SQL panel", async () => {
  const graph = apiData(await makeApiHarness(makeObjects({ publicValue: publicFixtureV2() }))
    .invoke({ query: panelRange }));
  const page = makeDashboardPage({ responseBody: graph });
  vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
  await flushDashboard();
  assert.equal(page.status.getAttribute("data-state"), "ready");
  assert.match(reachPanel(page).text, /Published reach/);
  assert.equal(page.fetchCalls.length, 1);
  assert.equal(new URL(page.fetchCalls[0].url, audienceOrigin).searchParams.has("panel"), false);
});

test("a conflict reloads the entire History cut and a failed summary cannot certify stale publication", async () => {
  const { page, graph, summaries, panels } = controlledHistory();
  (await graph()).reply({ error: "history-changed" }, 409);
  await flushDashboard();
  assert.match(reachPanel(page).text, /cambi|actualiz|recarg/i);
  assert.equal(reachPanel(page).rows("attendance").length, 0);
  page.refresh.click();
  const versions = { ...publicationVersions, dataRevision: 32 };
  (await graph(versions)).reply(publicationPayload({ versions }));
  await flushDashboard();
  assert.ok(reachPanel(page).state("up-to-date"));
  page.refresh.click();
  summaries.shift().reply({ error: "unavailable" }, 500);
  await flushDashboard();
  assert.equal(page.status.getAttribute("data-state"), "error");
  assert.ok(!reachPanel(page).state("up-to-date"));
  assert.equal(panels.length, 0);
});

test("candidate returning from Forecast resumes missing History work and ignores the previous panel", async () => {
  const { page, graph, summaries, panels } = controlledHistory();
  const changeMode = async (mode) => {
    page.forecastMode.value = mode;
    page.forecastMode.dispatch("change");
    await flushDashboard();
  };
  const obsoleteSummary = summaries.shift();
  await changeMode("forecast");
  obsoleteSummary.reply({ versions: publicationVersions, range: panelRange, graph: { nodes: [], edges: [] } });
  await flushDashboard();
  assert.equal(panels.length, 0);
  await changeMode("history");
  const obsoletePanel = await graph();
  await changeMode("comparison");
  await changeMode("history");
  // A valid summary may have been retained while its dependent read was cancelled.
  const resumed = summaries.length ? await graph() : panels.shift();
  assert.ok(resumed);
  resumed.reply(publicationPayload());
  await flushDashboard();
  obsoletePanel.reply(publicationPayload({ status: "pending", served: 998 }));
  await flushDashboard();
  assert.ok(reachPanel(page).state("up-to-date"));
  assert.doesNotMatch(reachPanel(page).text, /998/);
});

test("candidate publication retries only transient failures and cancels old retries when the selection changes", async () => {
  const { page, graph, panels, timers, flush } = controlledHistory("en");
  const first = await graph();
  first.reply({ error: "database-resuming" }, 503, { "Retry-After": "2" });
  await flushDashboard();
  assert.match(reachPanel(page).text, /database.*start|start.*database/i);
  assert.equal(timers.size, 1);
  assert.ok([...timers.values()][0].milliseconds >= 2000);
  await flush();
  const retry = panels.shift();
  assert.equal(retry.url.href, first.url.href);
  retry.reply({ error: "database-busy" }, 503, { "Retry-After": "1" });
  await flushDashboard();
  assert.match(reachPanel(page).text, /busy|retry/i);
  page.end.value = "2026-02-27";
  page.end.dispatch("change");
  await flush();
  assert.equal(panels.length, 0);
  const next = await graph({ ...publicationVersions, dataRevision: 32 });
  next.reply({ error: "permanent" }, 500);
  await flushDashboard();
  assert.equal(timers.size, 0);
  assert.equal(page.status.getAttribute("data-state"), "ready");
  assert.match(reachPanel(page).text, /not verified|unable|could not|failed|try again/i);
  assert.ok(!reachPanel(page).state("up-to-date"));
});

test("candidate reaches the retry limit and Refresh can still verify the same revision", async () => {
  const { page, graph, panels, timers, flush } = controlledHistory();
  let attempt = await graph();
  let attempts = 0;
  do {
    assert.ok(++attempts <= 6, "automatic attempts are bounded");
    attempt.reply({ error: "database-busy" }, 503, { "Retry-After": "1" });
    await flushDashboard();
    if (!timers.size) break;
    await flush();
    attempt = panels.shift();
  } while (attempt);
  assert.ok(attempts > 1);
  assert.equal(timers.size, 0);
  assert.match(reachPanel(page).text, /no se pudo|no comprobada|error|reintent|intenta[r]? de nuevo/i);
  assert.equal(page.status.getAttribute("data-state"), "ready");
  page.refresh.click();
  (await graph()).reply(publicationPayload());
  await flushDashboard();
  assert.ok(reachPanel(page).state("up-to-date"));
});

function forecastResumingResponse(retryAfter = "1") {
  return {
    ok: false,
    status: 503,
    headers: fetchHeaders({ "Retry-After": retryAfter }),
    json: async () => ({ error: "database-resuming" })
  };
}

function controlDashboardTimers(page) {
  const timers = new Map();
  let nextTimerId = 0;
  page.context.setTimeout = (callback, milliseconds) => {
    const id = ++nextTimerId;
    timers.set(id, { callback, milliseconds });
    return id;
  };
  page.context.clearTimeout = (id) => timers.delete(id);
  page.context.window.setTimeout = page.context.setTimeout;
  page.context.window.clearTimeout = page.context.clearTimeout;
  return {
    timers,
    async flush() {
      const pending = [...timers.values()];
      timers.clear();
      pending.forEach(({ callback }) => callback());
      await new Promise((resolve) => setImmediate(resolve));
    }
  };
}

test("read-only forecast reports database resuming in both languages and retries the same query", async () => {
  const graphBody = apiData(await makeApiHarness(makeObjects()).invoke({ query: { language: "all" } }));
  for (const locale of ["en", "es"]) {
    const forecastCalls = [];
    const page = makeDashboardPage({ locale, responseBody: graphBody, withEditor: true,
      fetchFixture: async (url) => {
        const parsed = new URL(String(url), audienceOrigin);
        if (parsed.pathname === "/api/audience/forecast") {
          forecastCalls.push(String(url));
          return forecastCalls.length === 1
            ? forecastResumingResponse("1")
            : { ok: true, status: 200, headers: fetchHeaders(), json: async () => forecastUiFixture() };
        }
        return { ok: true, status: 200, headers: fetchHeaders(), json: async () => graphBody };
      } });
    const { timers, flush } = controlDashboardTimers(page);
    page.root.setAttribute("data-audience-read-only", "");
    vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
    page.forecastMode.value = "comparison";
    page.forecastMode.dispatch("change");
    await untilEditorUpdates(() => page.forecastStatus.getAttribute("data-state") === "resuming" && timers.size > 0,
      `${locale} identifies the database-resuming response as retryable`);
    assert.equal(page.forecastRows.children.length, 0, `${locale} does not show a zero or stale result while the database resumes`);
    assert.match(page.forecastStatus.textContent, locale === "es" ? /inici\w*.*base/i : /start\w*.*database|database.*start\w*/i,
      `${locale} tells the user that the database is starting`);
    assert.ok([...timers.values()].some(({ milliseconds }) => milliseconds >= 1000), "the retry honors Retry-After");
    await flush();
    await untilEditorUpdates(() => forecastCalls.length === 2 && page.forecastStatus.getAttribute("data-state") === "ready",
      `${locale} retries the forecast after the database resumes`);
    assert.equal(forecastCalls[1], forecastCalls[0], `${locale} retries the exact query that received database-resuming`);
    assert.equal(page.editor.hidden, true, `${locale} keeps the editor hidden in read-only preview`);
    assert.ok(page.fetchCalls.every(({ options }) => (options.method ?? "GET") === "GET"),
      `${locale} does not issue a write while recovering the candidate forecast`);
  }
});

test("read-only forecast continues the same browser query through resume and throttling", async () => {
  const graphBody = apiData(await makeApiHarness(makeObjects()).invoke({ query: { language: "all" } }));
  for (const locale of ["en", "es"]) {
    const calls = [];
    const page = makeDashboardPage({ locale, responseBody: graphBody, fetchFixture: async (url) => {
      if (new URL(String(url), audienceOrigin).pathname !== "/api/audience/forecast") {
        return { ok: true, status: 200, headers: fetchHeaders(), json: async () => graphBody };
      }
      calls.push(String(url));
      if (calls.length === 1) return forecastResumingResponse();
      if (calls.length === 2) return { ...forecastResumingResponse("2"), json: async () => ({ error: "database-busy" }) };
      return { ok: true, status: 200, headers: fetchHeaders(), json: async () => forecastUiFixture() };
    } });
    const { timers, flush } = controlDashboardTimers(page);
    page.root.setAttribute("data-audience-read-only", "");
    vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
    page.forecastMode.value = "forecast";
    page.forecastMode.dispatch("change");
    await untilEditorUpdates(() => timers.size > 0, "resume is scheduled");
    await flush();
    await untilEditorUpdates(() => calls.length === 2 && timers.size > 0, "throttling is also scheduled");
    assert.match(page.forecastStatus.textContent, locale === "es" ? /ocupada/u : /busy/u);
    assert.ok([...timers.values()].some(({ milliseconds }) => milliseconds === 2000));
    assert.equal(page.forecastRows.children.length, 0);
    await flush();
    await untilEditorUpdates(() => calls.length === 3 && page.forecastStatus.getAttribute("data-state") === "ready", "the same query recovers");
    assert.equal(new Set(calls).size, 1);
  }
});

test("read-only forecast distinguishes an empty result from an invalid response", async () => {
  const graphBody = apiData(await makeApiHarness(makeObjects()).invoke({ query: { language: "all" } }));
  let responseStatus = 500;
  let reply = { error: "forecast-unavailable" };
  const page = makeDashboardPage({ responseBody: graphBody, fetchFixture: async (url) => ({
    ok: responseStatus >= 200 && responseStatus < 300, status: responseStatus, headers: fetchHeaders(),
    json: async () => new URL(String(url), audienceOrigin).pathname === "/api/audience/forecast" ? reply : graphBody
  }) });
  page.root.setAttribute("data-audience-read-only", "");
  vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
  page.forecastMode.value = "forecast";
  page.forecastMode.dispatch("change");
  await untilEditorUpdates(() => page.forecastStatus.getAttribute("data-state") === "error", "invalid 200 response fails explicitly");
  assert.equal(page.forecastRows.children.length, 0);
  responseStatus = 200;
  reply = { versions: { configRevision: "i".repeat(40), dataRevision: 1, calculationVersion: CALCULATION_VERSION },
    activities: [], results: [], rankings: { total: [], "per-hour": [] } };
  page.refresh.dispatch("click");
  await untilEditorUpdates(() => page.forecastStatus.getAttribute("data-state") === "ready", "valid empty forecast is ready");
  assert.match(forecastText(page.forecastRows), /No activities match/);
});

test("persistent database resuming stops automatically and can be retried from the dashboard", async () => {
  const graphBody = apiData(await makeApiHarness(makeObjects()).invoke({ query: { language: "all" } }));
  const forecastCalls = [];
  let databaseReady = false;
  const page = makeDashboardPage({ responseBody: graphBody, fetchFixture: async (url) => {
    if (new URL(url, audienceOrigin).pathname !== "/api/audience/forecast") {
      return { ok: true, status: 200, headers: fetchHeaders(), json: async () => graphBody };
    }
    forecastCalls.push(url);
    return databaseReady
      ? { ok: true, status: 200, headers: fetchHeaders(), json: async () => forecastUiFixture() }
      : forecastResumingResponse();
  } });
  const { timers, flush } = controlDashboardTimers(page);
  page.root.setAttribute("data-audience-read-only", "");
  vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
  page.forecastMode.value = "forecast";
  page.forecastMode.dispatch("change");
  await untilEditorUpdates(() => timers.size > 0, "the candidate schedules its first retry");
  for (let attempts = 0; timers.size > 0 && attempts < 30; attempts += 1) await flush();
  assert.equal(timers.size, 0, "persistent resume responses do not leave a retry loop active");
  assert.equal(page.forecastStatus.getAttribute("data-state"), "error");
  assert.equal(page.forecastRows.children.length, 0, "an exhausted request is not displayed as zero");
  assert.ok(forecastCalls.length > 1 && forecastCalls.every((url) => url === forecastCalls[0]));

  databaseReady = true;
  page.refresh.click();
  await untilEditorUpdates(() => page.forecastStatus.getAttribute("data-state") === "ready" &&
    forecastRowFor(page, "simple-aws-article-email"), "refresh recovers the previous query");
  assert.equal(forecastCalls.at(-1), forecastCalls[0]);
});

test("switching filters or returning to history cancels a pending forecast retry", async () => {
  const graphBody = apiData(await makeApiHarness(makeObjects()).invoke({ query: { language: "all" } }));
  const forecastCalls = [];
  const page = makeDashboardPage({ responseBody: graphBody, fetchFixture: async (url) => {
    const parsed = new URL(String(url), audienceOrigin);
    if (parsed.pathname === "/api/audience/forecast") {
      const query = Object.fromEntries(parsed.searchParams.entries());
      forecastCalls.push({ url: String(url), query });
      if ([1, 3].includes(forecastCalls.length)) return forecastResumingResponse();
      if (query.language === "es") return {
        ok: true, status: 200, headers: fetchHeaders(), json: async () => forecastUiFixture({ language: "es" })
      };
      return { ok: true, status: 200, headers: fetchHeaders(), json: async () => forecastUiFixture() };
    }
    return { ok: true, status: 200, headers: fetchHeaders(), json: async () => graphBody };
  } });
  const { timers, flush } = controlDashboardTimers(page);
  page.root.setAttribute("data-audience-read-only", "");
  vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
  page.forecastMode.value = "comparison";
  page.forecastMode.dispatch("change");
  await untilEditorUpdates(() => page.forecastStatus.getAttribute("data-state") === "resuming" && timers.size > 0,
    "the first candidate forecast request is retryable");

  page.forecastLanguage.value = "es";
  page.forecastLanguage.dispatch("change");
  await untilEditorUpdates(() => page.forecastStatus.getAttribute("data-state") === "ready" &&
    forecastRowFor(page, "cloudy-article"), "the new language filter renders before the old retry");

  await flush();
  assert.deepEqual(forecastCalls.map(({ query }) => query.language), ["all", "all"],
    "the replacement cut includes all languages and the obsolete timer does not fire");
  assert.equal(page.forecastStatus.getAttribute("data-state"), "ready",
    "an obsolete retry cannot replace the ready result for the new filter");
  assert.ok(forecastRowFor(page, "cloudy-article"), "the new language result remains rendered after the retry window");
  assert.equal(forecastRowFor(page, "simple-aws-article-email"), undefined,
    "an obsolete all-language result cannot reintroduce an English row");

  page.forecastHorizon.value = "365";
  page.forecastHorizon.dispatch("change");
  await untilEditorUpdates(() => page.forecastStatus.getAttribute("data-state") === "resuming" && timers.size > 0,
    "another forecast is waiting to retry");
  page.forecastMode.value = "history";
  page.forecastMode.dispatch("change");
  await untilEditorUpdates(() => page.forecastMode.value === "history" && page.forecast.hidden,
    "history is restored before the next retry");
  await flush();
  assert.equal(forecastCalls.length, 3, "a pending forecast retry does not run from History");
  assert.equal(page.forecast.hidden, true, "history keeps the forecast panel hidden after a late response");
  assert.equal(page.graph.descendants().some((element) => element.__audienceGenerated &&
    element.getAttribute("data-edge-basis") === "owner-assumption"), false,
  "a late forecast response cannot replace the historical graph");
  assert.ok(page.fetchCalls.every(({ options }) => (options.method ?? "GET") === "GET"),
    "candidate recovery never writes through the dashboard");
});

test("switching to history ignores an in-flight read-only forecast response", async () => {
  const graphBody = {
    range: { start: "2026-01-01", end: "2026-02-28", language: "all" },
    versions: { configRevision: "h".repeat(40), dataRevision: 1, calculationVersion: CALCULATION_VERSION },
    graph: {
      nodes: [{ id: "caylent", label: "Caylent" }, { id: "personal-site", label: "guilleojeda.com" }],
      edges: [{ source: "caylent", destination: "personal-site", value: 15, unit: "sessions", basis: "observed" }]
    }
  };
  let resolveForecast;
  const page = makeDashboardPage({ responseBody: graphBody, fetchFixture: async (url) => {
    const parsed = new URL(String(url), audienceOrigin);
    if (parsed.pathname === "/api/audience/forecast") {
      return new Promise((resolve) => { resolveForecast = resolve; });
    }
    return { ok: true, status: 200, headers: fetchHeaders(), json: async () => graphBody };
  } });
  page.root.setAttribute("data-audience-read-only", "");
  page.forecast.appendChild(new Element({ tagName: "select", value: "estimated", ownerDocument: page.context.document,
    dataset: { audienceArticleBasis: "" } }));
  vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
  const edgeKeys = () => page.graph.descendants().filter(({ dataset }) => dataset.edgeKey).map(({ dataset }) => dataset.edgeKey);
  await untilEditorUpdates(() => page.status.getAttribute("data-state") === "ready" && edgeKeys().length > 0,
    "the historical graph is visible before requesting a forecast");
  const historicalEdges = edgeKeys();
  page.forecastMode.value = "comparison";
  page.forecastMode.dispatch("change");
  await untilEditorUpdates(() => typeof resolveForecast === "function", "the candidate forecast request is in flight");
  page.forecastMode.value = "history";
  page.forecastMode.dispatch("change");
  await untilEditorUpdates(() => page.forecast.hidden, "history mode cancels the pending forecast view");
  assert.deepEqual(edgeKeys(), historicalEdges, "History restores the original observed graph");
  resolveForecast({ ok: true, status: 200, headers: fetchHeaders(), json: async () => forecastUiFixture() });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(page.forecastMode.value, "history");
  assert.equal(page.forecast.hidden, true);
  assert.deepEqual(edgeKeys(), historicalEdges, "a response that started before History cannot redraw the historical graph");
  assert.ok(page.fetchCalls.every(({ options }) => (options.method ?? "GET") === "GET"),
    "cancelling a read-only forecast performs no write");
});

test("dashboard shows grouped report windows with their zones alongside the article subtotal", async () => {
  const range = { start: "2026-11-01", end: "2026-11-30", language: "all" };
  const windows = [
    { startDate: "2026-11-01", endDate: "2026-11-10", timeZone: "America/Argentina/Cordoba" },
    { startDate: "2026-11-11", endDate: "2026-11-20", timeZone: "UTC" }
  ];
  const metric = { label: "Vistas de artículos", value: 30, unit: "views", category: "consumption",
    coverage: "partial", language: "es", windows, observedAt: "2026-12-02T12:00:00.000Z" };
  const responseBody = { range, graph: { edges: [], nodes: [{ id: "linkedin-articles", metrics: [metric] }] } };
  const page = makeDashboardPage({ responseBody, locale: "es" });
  vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
  await untilEditorUpdates(() => page.nodeList.children.length > 0, "private graph metrics rendered");
  const evidence = forecastText(page.nodeList);
  assert.match(evidence, /30 vistas/);
  assert.match(evidence, /2026-11-01–2026-11-10.*America\/Argentina\/Cordoba/);
  assert.match(evidence, /2026-11-11–2026-11-20.*\bUTC\b/);
  assert.match(evidence, /2026-12-02T12:00:00.000Z/);
});

function forecastUiFixture({ surface = "all", language = "all", metric = "reach", sort = "total", v5 = true } = {}) {
  const activities = [
    {
      id: "simple-aws-article-email",
      surface: "simple-aws",
      title: "Simple AWS article + email",
      language: "en",
      baseline: { value: 200, sampleSize: 4, status: "complete", unit: "views" },
      forecast: {
        edges: [
          { source: "simple-aws", destination: "personal-site", value: 20, status: "complete", unit: "sessions" },
          { source: "personal-site", destination: "robot-runner", value: 5, status: "complete", unit: "sessions" }
        ],
        reach: { value: 200, status: "complete", unit: "views" },
        newPeople: { value: 42, status: "complete", unit: "people" },
        growth: { "robot-runner": { value: 1, status: "complete", unit: "accounts" } }
      },
      effortHours: 6
    },
    {
      id: "linkedin-post",
      surface: "linkedin-articles",
      title: "LinkedIn post",
      language: "en",
      baseline: { value: 80, sampleSize: 3, status: "complete", unit: "views" },
      forecast: {
        edges: [{ source: "linkedin-articles", destination: "personal-site", value: 8, status: "complete", unit: "sessions" }],
        reach: { value: 80, status: "complete", unit: "views" },
        newPeople: { value: 20, status: "complete", unit: "people" },
        growth: { "robot-runner": { value: 0, status: "complete", unit: "accounts" } }
      },
      effortHours: 2
    },
    {
      id: "cloudy-article",
      surface: "cloudy-things",
      title: "Cloudy article with partial baseline",
      language: "es",
      baseline: { value: null, sampleSize: 1, status: "partial", unit: "views" },
      forecast: {
        edges: [{ source: "cloudy-things", destination: "personal-site", value: null, status: "unknown", unit: "sessions" }],
        reach: { value: null, status: "partial", unit: "views" },
        newPeople: { value: null, status: "partial", unit: "people" },
        growth: { "robot-runner": { value: null, status: "unknown", unit: "accounts" } }
      },
      effortHours: 2
    }
  ];
  const visible = activities.filter((activity) =>
    (surface === "all" || activity.surface === surface)
    && (language === "all" || activity.language === language));
  const valueFor = (activity) => {
    if (metric === "new-people") return activity.forecast.newPeople;
    if (metric === "growth") return activity.forecast.growth["robot-runner"];
    return activity.forecast.reach;
  };
  const ranking = visible
    .map((activity) => ({ activity, value: valueFor(activity) }))
    .filter(({ value }) => value && value.status === "complete" && value.value !== null && value.value !== undefined)
    .sort((left, right) => sort === "per-hour"
      ? (right.value.value / right.activity.effortHours) - (left.value.value / left.activity.effortHours)
      : right.value.value - left.value.value)
    .map(({ activity, value }, index) => ({
      id: activity.id,
      value: value.value,
      status: value.status,
      rank: index + 1,
      effortHours: activity.effortHours,
      perHour: activity.effortHours > 0 ? value.value / activity.effortHours : null
    }));
  const rankingById = new Map(ranking.map((row) => [row.id, row]));
  const ordered = [...visible].sort((left, right) => {
    const leftRank = rankingById.get(left.id)?.rank ?? Number.POSITIVE_INFINITY;
    const rightRank = rankingById.get(right.id)?.rank ?? Number.POSITIVE_INFINITY;
    return leftRank - rightRank;
  });
  const partialRows = visible
    .filter((activity) => !rankingById.has(activity.id))
    .map((activity) => {
      const value = valueFor(activity);
      return { id: activity.id, value: value.value, status: value.status, rank: null,
        effortHours: activity.effortHours, perHour: null };
    });
  const legacy = { activities: ordered, ranking: [...ranking, ...partialRows] };
  if (!v5) return legacy;
  return toV5ForecastResponse({
    activities: ordered,
    ranking: [...ranking, ...partialRows],
    versions: { configRevision: "f".repeat(40), dataRevision: 31, calculationVersion: CALCULATION_VERSION },
    query: { horizon: 30, language, metric, sort }
  });
}

// Test fixtures intentionally pass through the same compact v5 wire contract
// as the read-only API.  The source objects below are concise scenario data;
// this builder expands every displayed outcome into one canonical result and
// leaves only result references on each activity.
function toV5ForecastResponse(source) {
  const input = JSON.parse(JSON.stringify(source || {}));
  const query = { horizon: 30, language: "all", metric: "reach", sort: "total", ...(input.query || {}) };
  const results = [];
  const resultByKey = new Map();
  const activities = (Array.isArray(input.activities) ? input.activities : []).map((activity) => {
    const copy = { ...activity };
    const forecast = { ...(activity.forecast || {}) };
    const values = [];
    if (forecast.reach && typeof forecast.reach === "object") values.push(["reach", null, forecast.reach]);
    if (forecast.newPeople && typeof forecast.newPeople === "object") values.push(["new-people", null, forecast.newPeople]);
    if (forecast.growth && typeof forecast.growth === "object") {
      Object.entries(forecast.growth).forEach(([destination, value]) => {
        if (value && typeof value === "object") values.push(["growth", destination, value]);
      });
    }
    const refs = {};
    const growthRefs = {};
    values.forEach(([metric, destination, raw]) => {
      const value = { ...raw };
      const scenario = query.articleBasis || value.scenario || "strict";
      const resultId = ["forecast", activity.id, query.horizon, query.language, metric,
        destination ?? "", value.unit ?? "", scenario]
        .map((part) => String(part).replaceAll("/", "%2F")).join(":");
      const effortHours = value.effortHours ?? activity.effortHours ?? null;
      const numericValue = Number(value.value);
      const perHour = value.perHour !== undefined
        ? value.perHour
        : (value.status === "complete" && Number.isFinite(numericValue) && Number(effortHours) > 0
          ? numericValue / Number(effortHours) : null);
      const result = {
        ...value,
        resultId,
        activityId: activity.id,
        metric,
        ...(destination ? { destination } : {}),
        horizon: query.horizon,
        language: query.language,
        scenario,
        value: Object.prototype.hasOwnProperty.call(value, "value") ? value.value : null,
        status: Object.prototype.hasOwnProperty.call(value, "status") ? value.status : "unknown",
        quantityStatus: value.quantityStatus ?? (value.status === "partial" ? "partial" : value.status || "unknown"),
        coverage: value.coverage ?? (value.status === "partial" ? "partial" : "complete"),
        basis: value.basis ?? "owner-assumption",
        unit: Object.prototype.hasOwnProperty.call(value, "unit") ? value.unit : null,
        effortHours,
        perHour,
        definition: value.definition || { metric, unit: value.unit ?? null, destination: destination ?? null,
          horizon: query.horizon, scenario }
      };
      results.push(result);
      resultByKey.set(`${activity.id}:${metric}:${destination || "root"}`, result);
      refs[metric] = { resultRef: { resultId } };
      if (metric === "growth") growthRefs[destination] = { resultRef: { resultId } };
    });
    if (refs.reach) forecast.reach = refs.reach;
    if (refs["new-people"]) forecast.newPeople = refs["new-people"];
    if (Object.keys(growthRefs).length) forecast.growth = growthRefs;
    delete forecast.results;
    delete forecast.result;
    delete copy.effortHours;
    copy.forecast = forecast;
    return copy;
  });
  const metricForRow = (row) => row?.metric || query.metric || "reach";
  const refForRow = (row) => {
    const activityId = row?.activityId || row?.id || row?.actionId;
    if (!activityId) return null;
    const metric = metricForRow(row);
    const destination = row?.destination || (metric === "growth" ? row?.destinationId || "robot-runner" : null);
    return resultByKey.get(`${activityId}:${metric}:${destination || "root"}`)
      || resultByKey.get(`${activityId}:${metric}:root`)
      || null;
  };
  const sourceRankings = input.rankings && typeof input.rankings === "object"
    ? input.rankings
    : { total: Array.isArray(input.ranking) ? input.ranking : [], "per-hour": Array.isArray(input.ranking) ? input.ranking : [] };
  const rankings = {};
  ["total", "per-hour"].forEach((sort) => {
    const rows = Array.isArray(sourceRankings[sort]) ? sourceRankings[sort] : [];
    rankings[sort] = rows.map((row) => {
      const result = refForRow(row);
      return result
        ? { activityId: result.activityId, resultId: result.resultId, rank: row.rank ?? null }
        : { activityId: row?.activityId || row?.id || row?.actionId, resultId: row?.resultId || "", rank: row?.rank ?? null };
    });
  });
  return {
    ...input,
    versions: { configRevision: "f".repeat(40), dataRevision: 31, calculationVersion: CALCULATION_VERSION, ...(input.versions || {}) },
    query,
    activities,
    results,
    rankings
  };
}

function filterV5ForecastResponse(source, ids) {
  const allowed = new Set(Array.isArray(ids) ? ids : [ids]);
  const activities = source.activities.filter((activity) => allowed.has(activity.id));
  const results = source.results.filter((result) => allowed.has(result.activityId));
  const resultIds = new Set(results.map((result) => result.resultId));
  const rankings = Object.fromEntries(Object.entries(source.rankings || {}).map(([sort, rows]) => [sort,
    rows.filter((row) => allowed.has(row.activityId) && resultIds.has(row.resultId))]));
  return { ...source, activities, results, rankings };
}

function forecastSortCacheFixture() {
  const activity = (id, surface, title, value, unit, effortHours, status = "complete") => ({
    id, surface, title, language: "en", baseline: { value, sampleSize: 1, status, unit },
    forecast: {
      edges: [],
      reach: { value, status, unit },
      newPeople: { value: status === "complete" ? value : null, status, unit: "people" },
      growth: {}
    }, effortHours
  });
  const total = [
    { id: "attendance", value: 20, status: "complete", unit: "attendances", rank: 1, effortHours: 1, perHour: 20 },
    { id: "views-high", value: 100, status: "complete", unit: "views", rank: 1, effortHours: 10, perHour: 10 },
    { id: "views-low", value: 50, status: "complete", unit: "views", rank: 2, effortHours: 1, perHour: 50 },
    { id: "views-zero", value: 0, status: "complete", unit: "views", rank: 3, effortHours: 1, perHour: 0 },
    { id: "views-unknown", value: null, status: "unknown", unit: "views", rank: null, effortHours: 1, perHour: null }
  ];
  const perHour = [
    { id: "attendance", value: 20, status: "complete", unit: "attendances", rank: 1, effortHours: 1, perHour: 20 },
    { id: "views-low", value: 50, status: "complete", unit: "views", rank: 1, effortHours: 1, perHour: 50 },
    { id: "views-high", value: 100, status: "complete", unit: "views", rank: 2, effortHours: 10, perHour: 10 },
    { id: "views-zero", value: 0, status: "complete", unit: "views", rank: 3, effortHours: 1, perHour: 0 },
    { id: "views-unknown", value: null, status: "unknown", unit: "views", rank: null, effortHours: 1, perHour: null }
  ];
  return toV5ForecastResponse({
    activities: [
      activity("attendance", "talks", "Talk attendance", 20, "attendances", 1),
      activity("views-high", "simple-aws", "High views", 100, "views", 10),
      activity("views-low", "simple-aws", "Low views", 50, "views", 1),
      activity("views-zero", "simple-aws", "Zero views", 0, "views", 1),
      activity("views-unknown", "simple-aws", "Unknown views", null, "views", 1, "unknown")
    ],
    ranking: total,
    rankings: { total, "per-hour": perHour }
  });
}

function forecastDescendants(element) {
  return element.descendants();
}

function forecastRowFor(page, id) {
  return forecastDescendants(page.forecastRows).find((element) => element.dataset.forecastRow !== undefined
    && element.dataset.activityId === id);
}

function forecastText(element) {
  return [element.textContent, ...forecastDescendants(element).map((child) => child.textContent)].join(" ");
}

test("forecast sort reuses the received result while grouping units and retaining zero, null and ranks", async () => {
  const graphBody = apiData(await makeApiHarness(makeObjects()).invoke({ query: { language: "all" } }));
  const body = forecastSortCacheFixture();
  body.activities.find(({ id }) => id === "views-unknown").baseline = { value: null, unit: "views", status: "unknown",
    evidence: { outboundRates: [{ destination: "simple-aws", numerator: 9, denominator: null, value: null, status: "unknown" }] } };
  const forecastCalls = [];
  const page = makeDashboardPage({ responseBody: graphBody, withEditor: true, fetchFixture: async (url) => {
    const parsed = new URL(String(url), audienceOrigin);
    if (parsed.pathname === "/api/audience/forecast") {
      forecastCalls.push(String(url));
      return { ok: true, status: 200, headers: fetchHeaders(), json: async () => body };
    }
    return { ok: true, status: 200, headers: fetchHeaders(), json: async () => graphBody };
  } });
  page.root.setAttribute("data-audience-read-only", "");
  vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
  page.forecastMode.value = "comparison";
  page.forecastMode.dispatch("change");
  await untilEditorUpdates(() => forecastCalls.length === 1 && forecastRowFor(page, "views-unknown"),
    "the candidate forecast result renders its complete and incomplete rows");

  const rowIds = () => page.forecastRows.descendants()
    .filter((row) => row.dataset.forecastRow !== undefined)
    .map((row) => row.getAttribute("data-activity-id"));
  assert.deepEqual(rowIds(), ["attendance", "views-high", "views-low", "views-zero", "views-unknown"],
    "the received total ranking keeps independent unit groups and places the unknown row last");
  assert.equal(forecastRowFor(page, "attendance").getAttribute("data-rank"), "1");
  assert.equal(forecastRowFor(page, "views-high").getAttribute("data-rank"), "1",
    "a rank restarts for the next unit group");
  assert.equal(forecastRowFor(page, "views-zero").getAttribute("data-rank"), "3",
    "a measured zero remains rankable");
  assert.equal(forecastRowFor(page, "views-unknown").getAttribute("data-rank"), null,
    "a null result remains unranked");

  page.forecastSort.value = "per-hour";
  page.forecastSort.dispatch("change");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(forecastCalls.length, 1, "changing only the order does not issue another forecast request");
  assert.deepEqual(rowIds(), ["attendance", "views-low", "views-high", "views-zero", "views-unknown"],
    "the client reorders the already received rows by per-hour impact within each unit");
  assert.equal(forecastRowFor(page, "views-low").getAttribute("data-rank"), "1");
  assert.equal(forecastRowFor(page, "views-high").getAttribute("data-rank"), "2");
  assert.equal(forecastRowFor(page, "views-zero").getAttribute("data-rank"), "3");
  assert.equal(forecastRowFor(page, "views-unknown").getAttribute("data-rank"), null);
  forecastRowFor(page, "views-low").descendants().find((item) => item.tagName === "BUTTON").dispatch("click");
  assert.match(forecastText(page.forecastSelection), /Low views/);
  assert.equal(page.forecastSelection.descendants().some((item) => item.getAttribute("data-audience-forecast-edit") !== null), false,
    "the read-only details do not offer an unavailable editor");
  forecastRowFor(page, "views-unknown").descendants().find((item) => item.tagName === "BUTTON").dispatch("click");
  assert.match(forecastText(page.forecastSelection), /Outbound clicks.*9 clicks.*missing a comparable view count/i);
  assert.ok(page.fetchCalls.every(({ options }) => (options.method ?? "GET") === "GET"),
    "read-only sorting does not write owner inputs");
});

test("forecast comparison keeps the selected scope while a row only highlights its forecast", async () => {
  const graphBody = apiData(await makeApiHarness(makeObjects()).invoke({
    query: { start: "2026-01-01", end: "2026-02-28", language: "all" }
  }));
  const forecastCalls = [];
  const page = makeDashboardPage({ responseBody: graphBody, fetchFixture: async (url) => {
    const parsed = new URL(String(url), audienceOrigin);
    if (parsed.pathname === "/api/audience/forecast") {
      const query = Object.fromEntries(parsed.searchParams.entries());
      forecastCalls.push(query);
      return { ok: true, status: 200, headers: fetchHeaders(), json: async () => forecastUiFixture({ ...query, v5: false }) };
    }
    return { ok: true, status: 200, headers: fetchHeaders(), json: async () => graphBody };
  } });
  vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
  page.forecastMode.value = "comparison";
  page.forecastMode.dispatch("change");
  await untilEditorUpdates(() => forecastCalls.length >= 1 && page.forecastRows.children.length > 0,
    "the forecast comparison loaded from its dedicated API");

  assert.equal(forecastCalls[0].horizon, "30");
  assert.equal(forecastCalls[0].language, "all");
  assert.equal(forecastCalls[0].metric, "reach");
  assert.equal(forecastCalls[0].sort, "total");
  assert.equal(forecastCalls[0].destination, undefined, "destination is only sent for growth comparisons");
  assert.ok(!forecastCalls[0].surface || forecastCalls[0].surface === "all",
    "the unscoped comparison omits surface or explicitly requests All surfaces");
  assert.ok(forecastRowFor(page, "cloudy-article"), "a partial activity remains visible in the broad comparison");

  const simpleNode = page.graph.descendants().find((element) =>
    element.tagName === "BUTTON" && element.getAttribute("data-node-id") === "simple-aws")
    ?? page.nodeList.descendants().find((element) =>
    element.tagName === "BUTTON" && element.getAttribute("data-node-id") === "simple-aws");
  assert.ok(simpleNode, "the comparison can be scoped from a rendered surface node");
  simpleNode.click();
  await untilEditorUpdates(() => forecastCalls.at(-1)?.surface === "simple-aws"
    && forecastRowFor(page, "simple-aws-article-email") && !forecastRowFor(page, "linkedin-post"),
    "selecting a node scopes the comparison request");
  assert.equal(page.forecastSurface.value, "simple-aws");
  assert.ok(forecastRowFor(page, "simple-aws-article-email"), "the selected node's activity is shown");
  assert.equal(forecastRowFor(page, "linkedin-post"), undefined, "activities from another node leave the scoped comparison");

  page.forecastSurface.value = "all";
  page.forecastSurface.dispatch("change");
  await untilEditorUpdates(() => (forecastCalls.at(-1)?.surface === undefined || forecastCalls.at(-1)?.surface === "all")
    && page.forecastRows.children.length > 0 && forecastRowFor(page, "linkedin-post"),
    "All surfaces restores the broad comparison");
  const broadCount = page.forecastRows.children.length;
  const linkedInRow = forecastRowFor(page, "linkedin-post");
  assert.ok(linkedInRow, "All surfaces restores activities from other nodes");
  const fetchCountBeforeSelection = forecastCalls.length;
  const clickableRow = linkedInRow.tagName === "BUTTON"
    ? linkedInRow : linkedInRow.descendants().find((element) => element.tagName === "BUTTON") ?? linkedInRow;
  clickableRow.click();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(forecastCalls.length, fetchCountBeforeSelection,
    "selecting an activity does not refetch or narrow the comparison scope");
  assert.equal(page.forecastRows.children.length, broadCount, "selecting a row preserves the broad comparison");
  const selectedLinkedInRow = forecastRowFor(page, "linkedin-post");
  assert.ok(selectedLinkedInRow, "the selected activity remains in the broad comparison");
  assert.ok(["true", "1"].includes(selectedLinkedInRow.getAttribute("aria-current"))
    || ["true", "1"].includes(selectedLinkedInRow.getAttribute("aria-selected"))
    || selectedLinkedInRow.getAttribute("data-selected") === "true"
    || /selected|is-selected|active/.test(selectedLinkedInRow.getAttribute("class") ?? ""),
  "the selected activity visibly highlights its forecast");
  assert.match(forecastText(selectedLinkedInRow), /80/);
  assert.match(forecastText(selectedLinkedInRow), /2\s*(?:h|hours|horas)/i, "the row shows effort hours");
  assert.match(forecastText(selectedLinkedInRow), /40/, "the row shows outcome per hour alongside total");
  assert.match(forecastText(page.forecastSelection), /LinkedIn post/i,
    "selecting a ranking row updates the activity being forecast");
});

test("the candidate keeps the complete surface filter when the current result covers one surface", async () => {
  const graphBody = { graph: { nodes: [], edges: [] } };
  const forecastCalls = [];
  const page = makeDashboardPage({ responseBody: graphBody, fetchFixture: async (url) => {
    const parsed = new URL(String(url), audienceOrigin);
    if (parsed.pathname === "/api/audience/forecast") {
      const query = Object.fromEntries(parsed.searchParams.entries());
      forecastCalls.push(query);
      return { ok: true, status: 200, headers: fetchHeaders(),
        json: async () => ({ ...forecastUiFixture(query), surfaces: ["simple-aws", "cloudy-things", "linkedin-articles"] }) };
    }
    return { ok: true, status: 200, headers: fetchHeaders(), json: async () => graphBody };
  } });
  page.root.setAttribute("data-audience-read-only", "");
  vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
  page.forecastMode.value = "comparison";
  page.forecastMode.dispatch("change");
  await untilEditorUpdates(() => forecastCalls.length === 1 && forecastRowFor(page, "cloudy-article"), "broad result loaded");
  page.forecastSurface.value = "simple-aws";
  page.forecastSurface.dispatch("change");
  await untilEditorUpdates(() => forecastRowFor(page, "simple-aws-article-email") && !forecastRowFor(page, "cloudy-article"),
    "scoped result loaded");
  assert.ok(page.forecastSurface.children.some((option) => option.getAttribute("value") === "cloudy-things"));
  page.forecastSurface.value = "cloudy-things";
  page.forecastSurface.dispatch("change");
  await untilEditorUpdates(() => forecastRowFor(page, "cloudy-article") && !forecastRowFor(page, "simple-aws-article-email"),
    "the alternate surface is selectable");
  assert.equal(forecastCalls.length, 1, "switching surfaces reuses the comparison");
});

test("forecast controls select horizon, language, outcome and sort, while partial rows stay unranked", async () => {
  const graphBody = apiData(await makeApiHarness(makeObjects()).invoke({ query: { language: "all" } }));
  const forecastCalls = [];
  const page = makeDashboardPage({ responseBody: graphBody, fetchFixture: async (url) => {
    const parsed = new URL(String(url), audienceOrigin);
    if (parsed.pathname === "/api/audience/forecast") {
      const query = Object.fromEntries(parsed.searchParams.entries());
      forecastCalls.push(query);
      return { ok: true, status: 200, headers: fetchHeaders(), json: async () => forecastUiFixture({ ...query, v5: false }) };
    }
    return { ok: true, status: 200, headers: fetchHeaders(), json: async () => graphBody };
  } });
  vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
  page.forecastMode.value = "comparison";
  page.forecastMode.dispatch("change");
  await untilEditorUpdates(() => forecastCalls.length >= 1, "the initial forecast request was issued");

  page.forecastHorizon.value = "365";
  page.forecastHorizon.dispatch("change");
  page.forecastLanguage.value = "en";
  page.forecastLanguage.dispatch("change");
  page.forecastMetric.value = "new-people";
  page.forecastMetric.dispatch("change");
  page.forecastSort.value = "per-hour";
  page.forecastSort.dispatch("change");
  const firstRankingActivity = () => forecastDescendants(page.forecastRows)
    .find((element) => element.dataset.forecastRow !== undefined)?.dataset.activityId;
  await untilEditorUpdates(() => forecastCalls.at(-1)?.sort === "per-hour" && firstRankingActivity() === "linkedin-post",
    "per-hour sorting changes the order for a distinct effort profile");
  assert.deepEqual(
    { horizon: forecastCalls.at(-1).horizon, language: forecastCalls.at(-1).language,
      metric: forecastCalls.at(-1).metric, sort: forecastCalls.at(-1).sort },
    { horizon: "365", language: "en", metric: "new-people", sort: "per-hour" });
  assert.equal(forecastCalls.at(-1).destination, undefined,
    "a non-growth outcome does not send an unrelated destination");

  page.forecastLanguage.value = "all";
  page.forecastLanguage.dispatch("change");
  page.forecastMetric.value = "growth";
  page.forecastMetric.dispatch("change");
  page.forecastDestination.value = "robot-runner";
  page.forecastDestination.dispatch("change");
  await untilEditorUpdates(() => forecastCalls.at(-1)?.metric === "growth"
    && forecastCalls.at(-1)?.destination === "robot-runner", "the growth destination reached the API query");
  assert.equal(forecastCalls.at(-1).destination, "robot-runner");

  page.forecastSurface.value = "all";
  page.forecastSurface.dispatch("change");
  await untilEditorUpdates(() => forecastCalls.length >= 2 && page.forecastRows.children.length > 0,
    "the filtered forecast rendered its activity rows");
  const partial = forecastRowFor(page, "cloudy-article");
  assert.ok(partial, "partial activities remain visible after selecting an outcome");
  assert.match(forecastText(partial), /partial|unknown|incomplet|parcial|desconoc/i);
  assert.ok(partial.getAttribute("data-rank") === null || partial.getAttribute("data-rank") === "",
    "the partial activity has no rank attribute");
  assert.doesNotMatch(forecastText(partial), /(?:rank|puesto|place)\s*[:#]?\s*\d+/i,
    "the partial activity is displayed without a rank label");
});

test("stale forecast responses cannot replace the newest horizon and language choice", async () => {
  const graphBody = apiData(await makeApiHarness(makeObjects()).invoke({ query: { language: "all" } }));
  const pending = [];
  const page = makeDashboardPage({ responseBody: graphBody, fetchFixture: async (url) => {
    const parsed = new URL(String(url), audienceOrigin);
    if (parsed.pathname === "/api/audience/forecast") {
      return new Promise((resolve) => pending.push({ query: Object.fromEntries(parsed.searchParams.entries()), resolve }));
    }
    return { ok: true, status: 200, headers: fetchHeaders(), json: async () => graphBody };
  } });
  vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
  page.forecastMode.value = "comparison";
  page.forecastMode.dispatch("change");
  await untilEditorUpdates(() => pending.length >= 1, "the initial forecast request is pending");
  page.forecastHorizon.value = "365";
  page.forecastHorizon.dispatch("change");
  page.forecastLanguage.value = "es";
  page.forecastLanguage.dispatch("change");
  await untilEditorUpdates(() => pending.some(({ query }) => query.horizon === "365" && query.language === "es"),
    "the combined horizon and language choice issues a new request");
  const newest = pending.find(({ query }) => query.horizon === "365" && query.language === "es");
  const newestBody = forecastUiFixture({ horizon: "365", language: "es", v5: false });
  const newestId = newestBody.activities[0].id;
  newest.resolve({ ok: true, status: 200, headers: fetchHeaders(), json: async () => newestBody });
  await untilEditorUpdates(() => forecastRowFor(page, newestId), "the newest response renders");
  for (const earlier of pending.filter((request) => request !== newest)) {
    earlier.resolve({ ok: true, status: 200, headers: fetchHeaders(), json: async () => forecastUiFixture({ v5: false }) });
  }
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(page.forecastHorizon.value, "365");
  assert.equal(page.forecastLanguage.value, "es");
  assert.ok(page.forecastRows.children.length > 0, "the newest forecast response rendered rows");
  assert.ok(forecastRowFor(page, newestId), "the newest forecast response remains rendered");
  assert.equal(forecastRowFor(page, "simple-aws-article-email"), undefined,
    "a valid response for an older unfiltered choice cannot overwrite the selected Spanish render");
});

test("selecting a forecast row restores focus to that row after the list rerenders", async () => {
  const graphBody = apiData(await makeApiHarness(makeObjects()).invoke({ query: { language: "all" } }));
  const page = makeDashboardPage({ responseBody: graphBody, fetchFixture: async (url) => {
    const parsed = new URL(String(url), audienceOrigin);
    if (parsed.pathname === "/api/audience/forecast") {
      return { ok: true, status: 200, headers: fetchHeaders(), json: async () => forecastUiFixture({ v5: false }) };
    }
    return { ok: true, status: 200, headers: fetchHeaders(), json: async () => graphBody };
  } });
  vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
  page.forecastMode.value = "comparison";
  page.forecastMode.dispatch("change");
  await untilEditorUpdates(() => forecastRowFor(page, "linkedin-post"), "the forecast rows rendered");

  const row = forecastRowFor(page, "linkedin-post");
  const button = row.descendants().find((element) => element.tagName === "BUTTON");
  button.focus();
  button.click();

  const replacement = forecastRowFor(page, "linkedin-post").descendants()
    .find((element) => element.tagName === "BUTTON");
  assert.notEqual(replacement, button, "selection still uses the normal forecast redraw");
  assert.equal(page.context.document.activeElement, replacement,
    "focus stays on the activated forecast entry after its redraw");
  assert.equal(replacement.getAttribute("aria-current"), "true",
    "the focused entry remains the selected accessible option");
  assert.equal(page.forecastSurface.value, "all", "row selection does not change comparison scope");
  assert.match(forecastText(page.forecastSelection), /LinkedIn post/i,
    "the selected detail remains synchronized with the focused row");
});

test("a failed forecast refresh clears the old detail and edges but retains selectable surfaces", async () => {
  const graphBody = apiData(await makeApiHarness(makeObjects()).invoke({ query: { language: "all" } }));
  let forecastCalls = 0;
  let fail365;
  const page = makeDashboardPage({ responseBody: graphBody, fetchFixture: async (url) => {
    const parsed = new URL(String(url), audienceOrigin);
    if (parsed.pathname === "/api/audience/forecast") {
      forecastCalls += 1;
      if (parsed.searchParams.get("horizon") === "365") {
        return new Promise((resolve) => { fail365 = resolve; });
      }
      return { ok: true, status: 200, headers: fetchHeaders(), json: async () => forecastUiFixture({ v5: false }) };
    }
    return { ok: true, status: 200, headers: fetchHeaders(), json: async () => graphBody };
  } });
  vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
  page.forecastMode.value = "comparison";
  page.forecastMode.dispatch("change");
  await untilEditorUpdates(() => forecastCalls === 1 && forecastRowFor(page, "linkedin-post"),
    "the initial forecast rendered before the refresh");

  const selected = forecastRowFor(page, "linkedin-post").descendants()
    .find((element) => element.tagName === "BUTTON");
  selected.click();
  assert.ok(page.graph.descendants().some((element) => element.__audienceGenerated
    && element.getAttribute("data-edge-source") === "linkedin-articles"
    && element.getAttribute("data-edge-basis") === "owner-assumption"),
  "the selected forecast graph is visible before the refresh");
  assert.match(forecastText(page.forecastSelection), /LinkedIn post/i);

  page.forecastHorizon.value = "365";
  page.forecastHorizon.dispatch("change");
  await untilEditorUpdates(() => typeof fail365 === "function", "the annual forecast request started");
  assert.equal(page.forecastRows.children.length, 0, "loading removes rows from the old forecast");
  assert.doesNotMatch(forecastText(page.forecastSelection), /LinkedIn post/i,
    "loading removes detail for the old forecast");
  assert.equal(page.graph.descendants().some((element) => element.__audienceGenerated
    && element.getAttribute("data-edge-source") === "linkedin-articles"
    && element.getAttribute("data-edge-basis") === "owner-assumption"), false,
  "loading removes generated forecast edges instead of showing the old graph");

  fail365({ ok: false, status: 503, headers: fetchHeaders() });
  await untilEditorUpdates(() => /could not be loaded|no se pudo cargar/i.test(page.forecastStatus.textContent),
    "the failed annual forecast request reported its error");
  assert.equal(page.forecastRows.children.length, 0, "a failed refresh does not restore stale rows");
  assert.doesNotMatch(forecastText(page.forecastSelection), /LinkedIn post/i,
    "a failed refresh does not restore stale detail");
  assert.equal(page.graph.descendants().some((element) => element.__audienceGenerated
    && element.getAttribute("data-edge-source")), false,
  "a failed refresh shows neither stale forecast edges nor historical edges under the forecast heading");
  assert.ok(page.graph.descendants().some((element) => element.__audienceGenerated
    && element.getAttribute("data-node-id") === "simple-aws"),
  "surface nodes remain available after the forecast fails");
});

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

test("dashboard localizes private content metrics and labels snapshot observation dates", async () => {
  const manualInputs = phase5ManualInputsFixture();
  const snapshot = manualInputs.observations.find(({ id }) => id === "content-performance-linkedin-reached");
  snapshot.startDate = null;
  snapshot.endDate = null;
  const body = apiData(await makeApiHarness(makeObjects({
    protectedInput: phase5ProtectedInputFixture(),
    manualInputs
  })).invoke({ query: { start: "2026-11-01", end: "2026-12-01", language: "all" } }));
  const metricTexts = (page) => {
    const heading = page.nodeList.descendants().find((element) =>
      element.tagName === "BUTTON" && element.getAttribute("data-node-id") === "linkedin-articles");
    assert.ok(heading, "the LinkedIn node is rendered");
    return heading.parentNode.descendants()
      .filter((element) => element.getAttribute("class") === "audience-node-metric")
      .map((item) => item.descendants().map(({ textContent }) => textContent).join(" "));
  };

  for (const [locale, measure, observation, interval] of [
    ["en", "Members reached", "Observed at (UTC): 2026-12-01T12:00:00.000Z", "Report interval: 2026-11-01–2026-11-30"],
    ["es", "Miembros alcanzados", "Fecha de observación (UTC): 2026-12-01T12:00:00.000Z", "Intervalo del reporte: 2026-11-01–2026-11-30"]
  ]) {
    const page = makeDashboardPage({ locale, responseBody: body });
    vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
    await new Promise((resolve) => setImmediate(resolve));
    const texts = metricTexts(page);
    const snapshotText = texts.find((text) => text.includes(measure));
    const intervalText = texts.find((text) => text.includes(locale === "en" ? "Article views" : "Vistas del artículo"));
    assert.ok(snapshotText.includes(observation), `${locale} labels the snapshot observation date`);
    assert.doesNotMatch(snapshotText, /2026-12-01–2026-12-01/,
      `${locale} snapshot does not display an invented activity interval`);
    assert.ok(intervalText.includes(interval),
      `${locale} keeps the verified reporting interval visible`);
  }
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

test("private editor previews JSON imports, rejects duplicate identities before applying, and saves a valid draft", async () => {
  const graphBody = apiData(await makeApiHarness(makeObjects()).invoke({
    query: { start: "2026-01-01", end: "2026-02-28", language: "all" }
  }));
  let input = manualInputsFixture();
  let etag = '"manual-inputs-1"';
  let savedCount = 0;
  const page = makeDashboardPage({ locale: "es", responseBody: graphBody, withEditor: true,
    fetchFixture: async (url, options = {}) => {
      const parsed = new URL(String(url), audienceOrigin);
      if (parsed.pathname === "/api/audience/inputs") {
        if ((options.method || "GET") === "PUT") {
          input = JSON.parse(options.body);
          etag = `"manual-inputs-${2 + savedCount++}"`;
          return { ok: true, status: 200, headers: fetchHeaders({ etag }), json: async () => ({ input, etag }) };
        }
        return { ok: true, status: 200, headers: fetchHeaders({ etag }), json: async () => ({ input, etag }) };
      }
      if (parsed.pathname === "/api/audience/publish") {
        return { ok: true, status: 202, headers: fetchHeaders(), json: async () => ({ status: "accepted" }) };
      }
      return { ok: true, status: 200, headers: {}, json: async () => graphBody };
    }
  });
  assert.ok(page.editor, "the private page exposes a labelled manual-input editor");
  vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
  await new Promise((resolve) => setImmediate(resolve));
  assert.match(page.inputStatus.textContent, /cargad|list|loaded/i);

  const duplicate = manualInputsFixture();
  duplicate.observations.push(structuredClone(duplicate.observations[0]));
  page.inputImport.value = JSON.stringify(duplicate);
  page.inputImport.dispatch("input");
  page.inputPreview.click();
  await new Promise((resolve) => setImmediate(resolve));
  assert.match(page.inputStatus.textContent, /duplic|duplicate/i,
    "duplicate natural identities are rejected during preview");
  assert.equal(page.fetchCalls.filter(({ options }) => options.method === "PUT").length, 0,
    "an invalid preview does not save a partial import");

  const invalid = manualInputsFixture({ builderViews: { en: 993, es: 3200 } });
  invalid.observations[0].unrecognized = "field outside the owner input contract";
  page.inputImport.value = JSON.stringify(invalid);
  page.inputImport.dispatch("input");
  page.inputPreview.click();
  assert.match(page.inputStatus.textContent, /invalid|no es válida/i);
  page.inputApply.click();
  page.inputSave.click();
  await untilEditorUpdates(() => page.fetchCalls.some(({ options }) => options.method === "PUT"),
    "save after a rejected import can only write the previous valid draft");
  const unchanged = page.fetchCalls.find(({ options }) => options.method === "PUT");
  assert.deepEqual(JSON.parse(unchanged.options.body), manualInputsFixture(), "the rejected import did not change the draft");
  await untilEditorUpdates(() => /guardado|guardad|listo/i.test(page.inputStatus.textContent),
    "the previous draft save finished");
  const currentEtag = etag;
  page.fetchCalls.length = 0;

  const valid = manualInputsFixture({ builderViews: { en: 250, es: 3200 } });
  const linkedinSnapshot = contentPerformanceRow({ id: "linkedin-post-impressions", sourceId: "linkedin-articles",
    contentId: "urn:li:activity:123", measure: "post-impressions", value: 3856,
    startDate: null, endDate: null, coverage: "partial" });
  valid.observations.push(linkedinSnapshot);
  const replacement = structuredClone(valid);
  replacement.observations[0].id = "imported-builder-observation";
  replacement.publicSelection.builderArticleViews = "imported-builder-observation";
  page.inputImport.value = JSON.stringify(replacement);
  page.inputImport.dispatch("input");
  page.inputPreview.click();
  await new Promise((resolve) => setImmediate(resolve));
  page.inputApply.click();
  assert.match(page.inputSavedState.textContent, /sin guardar|unsaved/i, "applied imports remain drafts until the save completes");
  await new Promise((resolve) => setImmediate(resolve));
  page.inputSave.click();
  await untilEditorUpdates(() => page.fetchCalls.some(({ options }) => options.method === "PUT"),
    "the valid preview reached the save request after the browser computed its signature");
  const put = page.fetchCalls.find(({ options }) => options.method === "PUT");
  assert.ok(put, "a valid preview can be applied and saved through the editor");
  assert.equal(put.options.headers["If-Match"] ?? put.options.headers["if-match"], currentEtag,
    "the editor sends the ETag it read instead of overwriting blindly");
  assert.deepEqual(JSON.parse(put.options.body), valid,
    "the save body replaces a natural-key match and retains its stable selection ID");
  assert.equal(put.options.headers["x-amz-content-sha256"],
    createHash("sha256").update(Buffer.from(put.options.body, "utf8")).digest("hex"),
    "the editor signs the exact UTF-8 bytes it sends");
  const writesBeforeCancel = page.fetchCalls.filter(({ options }) => options.method === "PUT").length;
  const cancelled = manualInputsFixture({ builderViews: { en: 999, es: 3200 } });
  page.inputImport.value = JSON.stringify(cancelled);
  page.inputImport.dispatch("input");
  page.inputPreview.click();
  await new Promise((resolve) => setImmediate(resolve));
  page.inputApply.click();
  page.inputCancel.click();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(page.fetchCalls.filter(({ options }) => options.method === "PUT").length, writesBeforeCancel,
    "Cancel discards an unsaved draft without writing to S3");
  assert.doesNotMatch(page.inputImport.value, /999/, "Cancel removes the uncommitted draft from the editor");
  assert.equal(page.fetchCalls.some(({ url }) => /\.csv(?:$|\?)/i.test(url)), false,
    "the import path does not introduce a CSV parser or upload route");
});

test("phase 5 private editor creates a LinkedIn snapshot through the observation form", async () => {
  const graphBody = apiData(await makeApiHarness(makeObjects()).invoke({ query: { language: "all" } }));
  let input = manualInputsFixture();
  const page = makeDashboardPage({ locale: "en", responseBody: graphBody, withEditor: true,
    fetchFixture: async (url, options = {}) => {
      if (new URL(String(url), audienceOrigin).pathname !== "/api/audience/inputs") {
        return { ok: true, status: 200, headers: {}, json: async () => graphBody };
      }
      if (options.method === "PUT") input = JSON.parse(options.body);
      const etag = '"owner-form-etag"';
      return { ok: true, status: 200, headers: fetchHeaders({ etag }), json: async () => ({ input, etag }) };
    }
  });
  vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
  await untilEditorUpdates(() => page.inputRows.children.length === 2, "existing observations have loaded");
  page.inputAddObservation.click();
  const original = page.inputRows.children.at(-1);
  const kind = original.descendants().find((element) => element.tagName === "SELECT");
  kind.value = "content-performance";
  kind.dispatch("change");
  const row = page.inputRows.children.at(-1);
  const controls = row.descendants().filter((element) => ["INPUT", "SELECT"].includes(element.tagName));
  const set = (label, value) => {
    const control = controls.find((element) => element.parentNode.children[0].textContent === label);
    assert.ok(control, `missing form control ${label}`);
    control.value = value;
    control.dispatch(control.tagName === "SELECT" ? "change" : "input");
  };
  set("Source", "linkedin-articles");
  set("Content identity", "urn:li:activity:123");
  set("Measure", "members-reached");
  set("Value", "2304");
  set("Observed at (UTC)", "2026-12-01T12:00:00.000");
  set("Report source", "LinkedIn native analytics");
  set("Evidence", "Verified report for this post");
  assert.equal(controls.at(-1).disabled, true, "post metrics are private");
  page.inputSave.click();
  await untilEditorUpdates(() => page.fetchCalls.some(({ options }) => options.method === "PUT"), "the form reached PUT");
  const saved = JSON.parse(page.fetchCalls.find(({ options }) => options.method === "PUT").options.body).observations.at(-1);
  assert.deepEqual({ measure: saved.measure, value: saved.value, startDate: saved.startDate, endDate: saved.endDate },
    { measure: "members-reached", value: 2304, startDate: null, endDate: null });
});

test("private editor keeps its draft after a conditional conflict and reports asynchronous publication as pending", async () => {
  const graphBody = apiData(await makeApiHarness(makeObjects()).invoke({
    query: { start: "2026-01-01", end: "2026-02-28", language: "all" }
  }));
  const draft = manualInputsFixture({ builderViews: { en: 251, es: 3200 } });
  const fetchCalls = [];
  let publishAttempts = 0;
  const page = makeDashboardPage({ responseBody: graphBody, withEditor: true,
    fetchFixture: async (url, options = {}) => {
      fetchCalls.push({ url: String(url), options });
      const parsed = new URL(String(url), audienceOrigin);
      if (parsed.pathname === "/api/audience/inputs" && (options.method || "GET") === "PUT") {
        return { ok: false, status: 412, headers: fetchHeaders(), json: async () => ({ error: "conflict" }) };
      }
      if (parsed.pathname === "/api/audience/inputs") {
        return { ok: true, status: 200, headers: fetchHeaders({ etag: '"manual-inputs-1"' }), json: async () => ({ input: manualInputsFixture(), etag: '"manual-inputs-1"' }) };
      }
      if (parsed.pathname === "/api/audience/publish") {
        publishAttempts += 1;
        if (publishAttempts === 1) {
          return { ok: false, status: 502, headers: fetchHeaders(), json: async () => ({ error: "trigger-failed" }) };
        }
        return { ok: true, status: 202, headers: fetchHeaders(), json: async () => ({ status: "accepted" }) };
      }
      const currentGraph = publishAttempts >= 2
        ? { ...graphBody, publicComparison: { status: "up-to-date", currentAt: "2026-12-01T12:00:00.000Z", publishedAt: "2026-12-01T12:06:00.000Z" } }
        : graphBody;
      return { ok: true, status: 200, headers: fetchHeaders(), json: async () => currentGraph };
    }
  });
  vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
  await new Promise((resolve) => setImmediate(resolve));
  page.inputImport.value = JSON.stringify(draft);
  page.inputImport.dispatch("input");
  page.inputPreview.click();
  await new Promise((resolve) => setImmediate(resolve));
  page.inputApply.click();
  page.inputSave.click();
  await untilEditorUpdates(() => /conflict|conflicto/i.test(page.inputStatus.textContent),
    "the conditional write completed with a conflict");
  assert.match(page.inputStatus.textContent, /conflict|conflicto/i,
    "a 412 keeps the editor in a recoverable conflict state");
  assert.match(page.inputSavedState.textContent, /conflict|conflicto/i, "the saved-state badge does not claim the losing draft was saved");
  assert.match(page.inputImport.value, /251/, "the unsaved draft remains available after conflict");
  const conflictBadge = page.inputSavedState.textContent;
  page.inputAddObservation.click();
  assert.equal(page.inputSavedState.textContent, conflictBadge,
    "adding an observation does not erase a recoverable conflict badge");
  page.inputRows.children.at(-1).children.find((element) => element.getAttribute("class") === "audience-editor-remove").click();
  assert.equal(page.inputSavedState.textContent, conflictBadge,
    "removing an observation does not erase a recoverable conflict badge");
  page.inputAddEffort.click();
  assert.equal(page.inputSavedState.textContent, conflictBadge,
    "adding effort does not erase a recoverable conflict badge");
  page.inputEffort.children.at(-1).children.find((element) => element.getAttribute("class") === "audience-editor-remove").click();
  assert.equal(page.inputSavedState.textContent, conflictBadge,
    "removing effort does not erase a recoverable conflict badge");
  page.inputPublish.click();
  await untilEditorUpdates(() => /error|fall[oó]|failed|no se pudo/i.test(page.inputStatus.textContent),
    "the failed asynchronous trigger returned to the editor");
  assert.match(page.inputStatus.textContent, /error|fall[oó]|failed|no se pudo/i,
    "a failed trigger is visible and leaves the editor recoverable");
  page.inputPublish.click();
  await untilEditorUpdates(() => publishAttempts >= 2 && /actualiz|up-to-date|current/i.test(page.inputStatus.textContent),
    "the second asynchronous trigger was followed by a current comparison");
  const publishes = fetchCalls.filter(({ options }) => options.method === "POST");
  assert.equal(publishes.length, 2, "a failed trigger can be retried explicitly");
  assert.deepEqual(JSON.parse(publishes[1].options.body), {}, "the browser sends only the empty caller command");
  assert.equal(publishes[1].options.headers["x-amz-content-sha256"],
    createHash("sha256").update(publishes[1].options.body, "utf8").digest("hex"));
  assert.match(page.inputStatus.textContent, /actualiz|up-to-date|current/i,
    "the UI re-reads and reports the eventual current publication rather than staying pending forever");
});

test("private editor marks row changes, keeps publication labels live, and exposes native forecast surfaces", async () => {
  const graphBody = apiData(await makeApiHarness(makeObjects()).invoke({ query: { language: "all" } }));
  const owner = manualInputsFixture();
  owner.observations.push({ id: "recording-audit", metric: "recording-views", videoId: "QKM876A_AM4", views: 2,
    observedAt: now, source: "manual", evidence: "Owner report" });
  owner.publicSelection.recordingViews = ["recording-audit"];
  owner.observations.push(contentPerformanceRow({ id: "afe-audit", sourceId: "aws-for-engineers",
    contentId: "https://awsforengineers.com/blog/audit", measure: "article-views", value: 3 }));
  owner.publicSelection.contentPerformance = ["afe-audit"];
  owner.forecast = {
    activities: [{ id: "afe-audit-activity", type: "article", surface: "aws-for-engineers", language: "en", title: "AFE article" }],
    assumptions: [{ activityId: "afe-audit-activity", horizon: 30, kind: "traffic-rate", value: 0.5,
      inputUnit: "views", outputUnit: "visits", source: "aws-for-engineers", destination: "robot-runner" }],
    effort: [{ activityId: "afe-audit-activity", minutes: 30 }]
  };
  const page = makeDashboardPage({ locale: "en", responseBody: graphBody, withEditor: true,
    fetchFixture: async (url, options = {}) => {
      if (new URL(String(url), audienceOrigin).pathname === "/api/audience/inputs") {
        if (options.method === "PUT") Object.assign(owner, JSON.parse(options.body));
        return { ok: true, status: 200, headers: fetchHeaders({ etag: '"audit-owner-1"' }), json: async () => ({ input: owner, etag: '"audit-owner-1"' }) };
      }
      return { ok: true, status: 200, headers: {}, json: async () => graphBody };
    }
  });
  vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
  await untilEditorUpdates(() => page.inputRows.children.length === owner.observations.length, "audit editor rows loaded");
  assert.match(page.inputSavedState.textContent, /Saved privately/);

  const rowFor = (id) => page.inputRows.children.find((row) => row.children.some((child) => child.textContent === id));
  const checkboxFor = (row) => row.descendants().find((element) => element.tagName === "INPUT" && element.getAttribute("type") === "checkbox");
  const selectionText = (checkbox) => checkbox.parentNode.children.find((child) => child.getAttribute("data-audience-selection-label") !== null).textContent;
  const recordingRow = rowFor("recording-audit");
  const recordingCheckbox = checkboxFor(recordingRow);
  assert.equal(selectionText(recordingCheckbox), "Selected for publication");
  recordingCheckbox.checked = false;
  recordingCheckbox.dispatch("change");
  assert.equal(selectionText(recordingCheckbox), "Private only");
  recordingCheckbox.checked = true;
  recordingCheckbox.dispatch("change");
  assert.equal(selectionText(recordingCheckbox), "Selected for publication");

  const contentRow = rowFor("afe-audit");
  const contentCheckbox = checkboxFor(contentRow);
  const endDate = contentRow.descendants().find((control) => control.tagName === "INPUT" && control.parentNode.children[0].textContent === "End date");
  assert.equal(selectionText(contentCheckbox), "Selected for publication");
  endDate.value = "";
  endDate.dispatch("input");
  assert.equal(contentCheckbox.disabled, true);
  assert.equal(selectionText(contentCheckbox), "Private only");
  assert.match(page.inputSavedState.textContent, /Unsaved draft/);

  page.inputAddObservation.click();
  assert.match(page.inputSavedState.textContent, /Unsaved draft/);
  page.inputRows.children.at(-1).children.find((element) => element.getAttribute("class") === "audience-editor-remove").click();
  assert.match(page.inputSavedState.textContent, /Unsaved draft/);
  page.inputAddEffort.click();
  assert.match(page.inputSavedState.textContent, /Unsaved draft/);
  page.inputEffort.children.at(-1).children.find((element) => element.getAttribute("class") === "audience-editor-remove").click();
  assert.match(page.inputSavedState.textContent, /Unsaved draft/);

  const assumption = page.editor.descendants().find((element) => element.getAttribute("class") === "audience-forecast-assumption-row");
  assert.ok(assumption);
  for (const label of ["Source", "Destination"]) {
    const select = assumption.descendants().find((element) => ["SELECT"].includes(element.tagName) && element.parentNode.children[0].textContent === label);
    const values = select.children.map((option) => option.getAttribute("value"));
    for (const surface of ["aws-for-engineers", "dev-community", "spainclouds", "hackernoon", "robot-runner", "talks", "course", "search", "direct"]) {
      assert.ok(values.includes(surface), `${label} includes ${surface}`);
    }
  }
  const activity = page.editor.descendants().find((element) => element.getAttribute("class") === "audience-forecast-activity-row");
  const surface = activity.descendants().find((element) => element.tagName === "INPUT" && element.parentNode.children[0].textContent === "Surface ID");
  surface.value = "custom-activity-surface";
  surface.dispatch("input");
  surface.dispatch("change");
  const refreshedSource = assumption.descendants().find((element) => element.getAttribute("data-audience-forecast-assumption-source") !== null);
  assert.ok(refreshedSource.children.some((option) => option.getAttribute("value") === "custom-activity-surface"),
    "a custom activity surface refreshes existing assumption choices without rebuilding the editor");
});

test("reloading saved inputs refreshes comparison and forecast while preserving a three-way draft conflict", async () => {
  const initial = manualInputsFixture({ builderViews: { en: 100, es: 0 } });
  const winner = manualInputsFixture({ builderViews: { en: 200, es: 0 } });
  let phase = "before";
  const emptyGraph = (pending) => ({
    range: { start: "2026-01-01", end: "2026-12-01", language: "all" },
    graph: { nodes: [], edges: [], indirect: [] },
    publicSummary: { groups: { contentReach: { results: [] } } },
    publicComparison: {
      status: pending ? "pending" : "up-to-date",
      confirmedReach: { results: [] },
      publicReach: { results: [] }
    }
  });
  const forecast = (value) => ({
    activities: [{ id: "activity-a", surface: "simple-aws", title: "Activity A", language: "en",
      baseline: { value, sampleSize: 1, status: "complete", unit: "views" },
      forecast: { reach: { value, status: "complete", unit: "views" } }, effortHours: 1 }],
    ranking: [{ id: "activity-a", rank: 1, value, unit: "views", effortHours: 1, perHour: value }]
  });
  const page = makeDashboardPage({ mode: "forecast", withEditor: true, responseBody: emptyGraph(false),
    fetchFixture: async (url, options = {}) => {
      const path = new URL(String(url), audienceOrigin).pathname;
      if (path === "/api/audience/inputs") {
        const input = phase === "before" ? initial : winner;
        const etag = phase === "before" ? '"input-1"' : '"input-2"';
        return { ok: true, status: 200, headers: fetchHeaders({ etag }), json: async () => ({ input, etag, catalog: {} }) };
      }
      if (path === "/api/audience/forecast") {
        return { ok: true, status: 200, headers: fetchHeaders(), json: async () => forecast(phase === "before" ? 100 : 200) };
      }
      if (path === "/api/audience") {
        return { ok: true, status: 200, headers: fetchHeaders(), json: async () => emptyGraph(phase !== "before") };
      }
      return { ok: true, status: 200, headers: fetchHeaders(), json: async () => ({}) };
    }
  });
  vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
  await untilEditorUpdates(() => page.inputRows.children.length === initial.observations.length
    && page.forecastRows.children.length > 0, "the initial saved input and forecast loaded");

  const local = manualInputsFixture({ builderViews: { en: 150, es: 0 } });
  page.inputImport.value = JSON.stringify(local);
  page.inputImport.dispatch("input");
  page.inputPreview.click();
  page.inputApply.click();
  assert.match(page.inputImport.value, /150/);

  phase = "after";
  page.inputReload.click();
  await untilEditorUpdates(() => /Conflict/.test(page.inputSavedState.textContent)
    && /200 views/.test(forecastText(page.forecastRows)), "the reload refreshed dependent private views");

  assert.match(page.inputImport.value, /150/, "reload preserves the local value in a three-way conflict");
  assert.equal(page.fetchCalls.filter(({ url }) => new URL(url, audienceOrigin).pathname === "/api/audience").length, 2,
    "reload asks for a fresh public comparison");
  assert.equal(page.fetchCalls.filter(({ url }) => new URL(url, audienceOrigin).pathname === "/api/audience/forecast").length, 2,
    "reload asks for a forecast based on the saved winner");
  assert.match(forecastText(page.forecastRows), /200 views/, "the forecast no longer shows the old 100-view baseline");
  assert.match(forecastText(page.comparison), /Pending publication/, "the comparison no longer claims the old publication is current");
  assert.equal(page.fetchCalls.some(({ options }) => options.method === "PUT" || options.method === "POST"), false,
    "reload only reads saved and dependent views");
});

test("reloading saved inputs cannot keep a verified comparison after a dependent read fails", async () => {
  const initial = manualInputsFixture({ builderViews: { en: 100, es: 0 } });
  const winner = manualInputsFixture({ builderViews: { en: 200, es: 0 } });
  const publishedAt = "2026-11-16T16:55:37.000Z";
  const graph = (comparisonStatus) => ({
    range: { start: "2026-01-01", end: "2026-12-01", language: "all" },
    graph: { nodes: [], edges: [], indirect: [] },
    publicSummary: { publishedAt, groups: { contentReach: { results: [] } } },
    publicComparison: {
      status: comparisonStatus,
      currentAt: "2026-12-01T12:00:00.000Z",
      publishedAt,
      confirmedReach: { results: [] },
      publicReach: { results: [] }
    }
  });
  let phase = "before";
  const page = makeDashboardPage({ responseBody: graph("up-to-date"), withEditor: true,
    fetchFixture: async (url) => {
      const path = new URL(String(url), audienceOrigin).pathname;
      if (path === "/api/audience/inputs") {
        const input = phase === "before" ? initial : winner;
        const etag = phase === "before" ? '"input-1"' : '"input-2"';
        return { ok: true, status: 200, headers: fetchHeaders({ etag }), json: async () => ({ input, etag, catalog: {} }) };
      }
      if (path === "/api/audience" && phase === "after") return { ok: false, status: 503, headers: fetchHeaders() };
      return { ok: true, status: 200, headers: fetchHeaders(), json: async () => graph("up-to-date") };
    }
  });
  vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
  await untilEditorUpdates(() => /loaded|cargad/i.test(page.inputStatus.textContent),
    "the initial saved input loaded");
  assert.equal(page.fetchCalls.filter(({ url }) => new URL(url, audienceOrigin).pathname === "/api/audience").length, 1,
    `the initial history read started: ${JSON.stringify(page.fetchCalls)}`);
  await untilEditorUpdates(() => /Up to date|Al día/i.test(forecastText(page.comparison)),
    "the initial comparison rendered");
  assert.match(forecastText(page.comparison), /Up to date|Al día/,
    "the initial comparison is verified");

  phase = "after";
  page.inputReload.click();
  await untilEditorUpdates(() => /could not be loaded|no se pudo cargar/i.test(page.status.textContent),
    "the dependent history read reports its failure");

  assert.match(forecastText(page.comparison), /2026-11-16T16:55:37\.000Z/,
    "the last actually published date remains visible after the failed read");
  assert.doesNotMatch(forecastText(page.comparison), /Up to date|Al día/,
    "the comparison does not keep claiming that the failed read is current");
  const publicationState = page.editor.descendants().find((element) =>
    element.dataset.audienceInputPublication !== undefined);
  assert.ok(publicationState, "the editor exposes its publication state");
  assert.match(publicationState.textContent, /could not be verified|no se pudo comprobar|not verified|no verificada/i,
    "the editor also remains unverified when the dependent read fails");
  assert.equal(page.fetchCalls.some(({ options }) => options.method === "PUT" || options.method === "POST"), false,
    "a failed reload does not write or publish");
});

test("a failed reload retains the newest confirmed public date while comparison mode is active", async () => {
  const initial = manualInputsFixture({ builderViews: { en: 100, es: 0 } });
  const winner = manualInputsFixture({ builderViews: { en: 200, es: 0 } });
  const oldPublishedAt = "2026-11-16T16:55:37.000Z";
  const newPublishedAt = "2026-12-09T16:55:37.000Z";
  const graph = (publishedAt) => ({
    range: { start: "2026-01-01", end: "2026-12-01", language: "all" },
    graph: { nodes: [], edges: [], indirect: [] },
    publicSummary: { publishedAt, groups: { contentReach: { results: [] } } },
    publicComparison: {
      status: "up-to-date", currentAt: publishedAt, publishedAt,
      confirmedReach: { results: [] }, publicReach: { results: [] }
    }
  });
  let phase = "before";
  const page = makeDashboardPage({ responseBody: graph(oldPublishedAt), withEditor: true,
    fetchFixture: async (url) => {
      const path = new URL(String(url), audienceOrigin).pathname;
      if (path === "/api/audience/inputs") {
        const input = phase === "before" ? initial : winner;
        const etag = phase === "before" ? '"input-1"' : '"input-2"';
        return { ok: true, status: 200, headers: fetchHeaders({ etag }), json: async () => ({ input, etag, catalog: {} }) };
      }
      if (path === "/api/audience" && phase === "fail") return { ok: false, status: 503, headers: fetchHeaders() };
      const publishedAt = phase === "new" ? newPublishedAt : oldPublishedAt;
      return { ok: true, status: 200, headers: fetchHeaders(), json: async () => graph(publishedAt) };
    }
  });
  vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
  await untilEditorUpdates(() => /2026-11-16T16:55:37\.000Z/.test(forecastText(page.comparison)),
    "the initial history response rendered the old published date");

  page.forecastMode.value = "comparison";
  page.forecastMode.dispatch("change");
  phase = "new";
  page.start.value = "2026-02-01";
  page.start.dispatch("change");
  await untilEditorUpdates(() => /2026-12-09T16:55:37\.000Z/.test(forecastText(page.comparison)),
    "comparison mode rendered a newer confirmed public date");

  phase = "fail";
  page.inputReload.click();
  await untilEditorUpdates(() => /could not be loaded|no se pudo cargar/i.test(page.status.textContent),
    "the later dependent read failed");
  assert.match(forecastText(page.comparison), /2026-12-09T16:55:37\.000Z/,
    "the failed reload retains the newest confirmed published date");
  assert.doesNotMatch(forecastText(page.comparison), /2026-11-16T16:55:37\.000Z/,
    "the failed reload does not resurrect the older history-mode snapshot");
});

test("reloading saved inputs applies the winner and dependent views while preserving an incomplete local row", async () => {
  const activity = { id: "activity-a", type: "article", surface: "simple-aws", language: "en", title: "Activity A" };
  const makeInput = (value) => ({
    ...manualInputsFixture(),
    forecast: {
      activities: [activity],
      assumptions: [{ activityId: activity.id, horizon: 30, kind: "baseline", value, unit: "views" }],
      effort: [{ activityId: activity.id, minutes: 60 }]
    }
  });
  const initial = makeInput(100);
  const winner = makeInput(200);
  const graph = (comparisonStatus) => ({
    range: { start: "2026-01-01", end: "2026-12-01", language: "all" },
    graph: { nodes: [], edges: [], indirect: [] },
    publicSummary: { groups: { contentReach: { results: [] } } },
    publicComparison: {
      status: comparisonStatus,
      confirmedReach: { results: [] },
      publicReach: { results: [] }
    }
  });
  const forecast = (value) => ({
    activities: [{ id: activity.id, surface: activity.surface, title: activity.title, language: activity.language,
      baseline: { value, sampleSize: 1, status: "complete", unit: "views" },
      forecast: { reach: { value, status: "complete", unit: "views" } }, effortHours: 1 }],
    ranking: [{ id: activity.id, rank: 1, value, unit: "views", effortHours: 1, perHour: value }]
  });
  let phase = "before";
  let put;
  const page = makeDashboardPage({ responseBody: graph("up-to-date"), mode: "forecast", withEditor: true,
    fetchFixture: async (url, options = {}) => {
      const path = new URL(String(url), audienceOrigin).pathname;
      if (path === "/api/audience/inputs") {
        if (options.method === "PUT") {
          put = { url, options };
          const body = JSON.parse(options.body);
          return { ok: true, status: 200, headers: fetchHeaders({ etag: '"input-3"' }),
            json: async () => ({ input: body, etag: '"input-3"', catalog: {} }) };
        }
        const input = phase === "before" ? initial : winner;
        const etag = phase === "before" ? '"input-1"' : '"input-2"';
        return { ok: true, status: 200, headers: fetchHeaders({ etag }), json: async () => ({ input, etag, catalog: {} }) };
      }
      if (path === "/api/audience/forecast") return { ok: true, status: 200, headers: fetchHeaders(), json: async () => forecast(phase === "before" ? 100 : 200) };
      return { ok: true, status: 200, headers: fetchHeaders(), json: async () => graph(phase === "before" ? "up-to-date" : "pending") };
    }
  });
  vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
  await untilEditorUpdates(() => forecastRowFor(page, activity.id)
    && page.inputRows.children.length === initial.observations.length,
  "the initial saved forecast and editor loaded");

  const incompleteField = page.inputRows.descendants().find((element) => element.tagName === "INPUT"
    && element.parentNode.children[0].textContent === "Views EN");
  assert.ok(incompleteField, "the observation editor exposes a mutable value input");
  incompleteField.value = "";
  incompleteField.dispatch("input");
  assert.equal(incompleteField.value, "", "the local row is incomplete before reload");

  phase = "after";
  page.inputReload.click();
  await untilEditorUpdates(() => /Conflict/.test(page.inputSavedState.textContent)
    && /200 views/.test(forecastText(page.forecastRows))
    && /Pending publication/.test(forecastText(page.comparison)),
  "reload applies the saved winner to dependent views while preserving the incomplete draft");

  const reloadedField = page.inputRows.descendants().find((element) => element.tagName === "INPUT"
    && element.parentNode.children[0].textContent === "Views EN");
  assert.ok(reloadedField, "the incomplete observation row remains editable");
  assert.equal(reloadedField.value, "", "reload preserves the unfinished local field");
  reloadedField.value = "242";
  reloadedField.dispatch("input");
  page.inputSave.click();
  await untilEditorUpdates(() => put !== undefined, "the repaired draft can be saved after completing the row");
  assert.equal(put.options.headers["If-Match"], '"input-2"',
    "the reload confirmed and retained the winner ETag for the next save");
  assert.equal(page.fetchCalls.some(({ options }) => options.method === "POST"), false,
    "reload and the follow-up save do not publish implicitly");
});

test("import preview reports forecast counts, languages, units, dates, horizons and replacements", async () => {
  const empty = {
    schemaVersion: 1, observations: [],
    publicSelection: { builderArticleViews: null, talkAttendance: [], recordingViews: [] }, effort: []
  };
  const catalog = { talks: [{ id: "talk-a/delivery-a", kind: "talk", status: "delivered", language: "en" }] };
  const page = makeDashboardPage({ withEditor: true, responseBody: empty,
    fetchFixture: async (url) => {
      const path = new URL(String(url), audienceOrigin).pathname;
      if (path === "/api/audience/inputs") {
        return { ok: true, status: 200, headers: fetchHeaders({ etag: '"empty"' }),
          json: async () => ({ input: empty, etag: '"empty"', catalog }) };
      }
      return { ok: true, status: 200, headers: fetchHeaders(), json: async () => ({ range: {}, graph: { nodes: [], edges: [] } }) };
    }
  });
  vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
  await untilEditorUpdates(() => /loaded|cargad/i.test(page.inputStatus.textContent),
    "the empty owner input loaded");

  const imported = {
    schemaVersion: 1,
    observations: [
      { id: "attendance-a", metric: "talk-attendance", deliveryIds: ["talk-a/delivery-a"], count: 5,
        observedAt: now, source: "owner", evidence: "verified", coverage: "complete" },
      { id: "post-a", metric: "content-performance", sourceId: "linkedin-articles", contentId: "urn:li:share:abc",
        measure: "post-impressions", language: "es", value: 200, startDate: "2026-11-01", endDate: "2026-11-30",
        timeZone: "UTC", observedAt: now, source: "native", evidence: "verified", coverage: "partial" }
    ],
    publicSelection: { builderArticleViews: null, talkAttendance: [], recordingViews: [], contentPerformance: [] },
    effort: [],
    forecast: {
      activities: [{ id: "activity-a", type: "article", surface: "linkedin-articles", language: "es", title: "Post A" }],
      assumptions: [{ activityId: "activity-a", horizon: 365, kind: "traffic-rate", value: 0.2,
        inputUnit: "impressions", outputUnit: "visits", source: "linkedin-articles", destination: "personal-site" }],
      effort: [{ activityId: "activity-a", minutes: 180 }]
    }
  };
  const rowsBeforePreview = page.inputRows.children.length;
  page.inputImport.value = JSON.stringify(imported);
  page.inputImport.dispatch("input");
  page.inputPreview.click();
  const summary = page.inputPreviewSummary.textContent;
  assert.match(summary, /2 observations/);
  assert.match(summary, /1 forecast activities/);
  assert.match(summary, /1 forecast assumptions/);
  assert.match(summary, /1 forecast effort rows/);
  assert.match(summary, /en, es|es, en/);
  assert.match(summary, /attendances/);
  assert.match(summary, /impressions/);
  assert.match(summary, /visits/);
  assert.match(summary, /minutes/);
  assert.match(summary, /2026-11-01–2026-11-30/);
  assert.match(summary, /365/);
  assert.match(summary, /replacements: 0/);
  assert.equal(page.fetchCalls.some(({ options }) => options.method === "PUT"), false,
    "preview does not write the imported document");
  assert.equal(page.inputRows.children.length, rowsBeforePreview, "preview does not mutate editor rows");
});

test("import preview resolves catalog language and surface for forecast-only references and recordings", async () => {
  const savedActivity = { id: "saved-activity", type: "article", surface: "cloudy-things", language: "es", title: "Saved activity" };
  const updatedActivity = { ...savedActivity, surface: "donde-aprendo-aws", language: "en", title: "Updated activity" };
  const empty = {
    schemaVersion: 1, observations: [],
    publicSelection: { builderArticleViews: null, talkAttendance: [], recordingViews: [] }, effort: [],
    forecast: { activities: [savedActivity], assumptions: [], effort: [] }
  };
  const catalog = {
    forecastActivities: [{ id: "article:simple-aws:en", type: "article", surface: "simple-aws", language: "en", title: "Simple AWS article" }],
    recordings: [{ videoId: "QKM876A_AM4", language: "es", scope: "attributable" }]
  };
  const page = makeDashboardPage({ withEditor: true, responseBody: empty,
    fetchFixture: async (url) => {
      const path = new URL(String(url), audienceOrigin).pathname;
      if (path === "/api/audience/inputs") {
        return { ok: true, status: 200, headers: fetchHeaders({ etag: '"empty"' }),
          json: async () => ({ input: empty, etag: '"empty"', catalog }) };
      }
      return { ok: true, status: 200, headers: fetchHeaders(), json: async () => ({ range: {}, graph: { nodes: [], edges: [] } }) };
    }
  });
  vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
  await untilEditorUpdates(() => /loaded|cargad/i.test(page.inputStatus.textContent),
    "the empty owner input loaded before preview");

  const imported = {
    schemaVersion: 1,
    observations: [{ id: "recording-a", metric: "recording-views", videoId: "QKM876A_AM4", views: 7,
      observedAt: now, source: "owner", evidence: "verified" }],
    publicSelection: { builderArticleViews: null, talkAttendance: [], recordingViews: [] }, effort: [],
    forecast: {
      activities: [updatedActivity],
      assumptions: [
        { activityId: "article:simple-aws:en", horizon: 30, kind: "baseline", value: 42, unit: "views" },
        { activityId: savedActivity.id, horizon: 30, kind: "baseline", value: 7, unit: "views" }
      ],
      effort: [
        { activityId: "article:simple-aws:en", minutes: 60 },
        { activityId: savedActivity.id, minutes: 15 }
      ]
    }
  };
  const rowsBeforePreview = page.inputRows.children.length;
  page.inputImport.value = JSON.stringify(imported);
  page.inputImport.dispatch("input");
  page.inputPreview.click();
  const summary = page.inputPreviewSummary.textContent;
  assert.match(summary, /en/,
    "forecast-only built-in activity references contribute their catalog language");
  assert.match(summary, /es/,
    "catalog recording references contribute their recorded language");
  assert.match(summary, /simple-aws/,
    "forecast-only built-in activity references contribute their catalog surface");
  assert.match(summary, /donde-aprendo-aws/,
    "an imported activity definition resolves references against the merged draft");
  assert.doesNotMatch(summary, /cloudy-things/,
    "an imported activity correction does not retain the old draft scope");
  assert.match(summary, /views/);
  assert.match(summary, /minutes/);
  assert.equal(page.fetchCalls.some(({ options }) => options.method === "PUT"), false,
    "catalog resolution during preview does not write");
  assert.equal(page.inputRows.children.length, rowsBeforePreview,
    "catalog resolution during preview does not apply imported rows");
});

test("forecast transitions clear stale node detail through loading, failure and recovery", async () => {
  const graphBody = apiData(await makeApiHarness(makeObjects()).invoke({ query: { language: "all" } }));
  let fail365;
  let forecastCalls = 0;
  const page = makeDashboardPage({ responseBody: graphBody, fetchFixture: async (url) => {
    const parsed = new URL(String(url), audienceOrigin);
    if (parsed.pathname === "/api/audience/forecast") {
      forecastCalls += 1;
      if (parsed.searchParams.get("horizon") === "365") {
        return new Promise((resolve) => { fail365 = resolve; });
      }
      return { ok: true, status: 200, headers: fetchHeaders(), json: async () => forecastUiFixture({ v5: false }) };
    }
    return { ok: true, status: 200, headers: fetchHeaders(), json: async () => graphBody };
  } });
  vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
  await untilEditorUpdates(() => page.graph.descendants().some((element) => element.__audienceGenerated),
    "the historical graph loaded before the forecast transition");
  page.simpleIn.click();
  assert.notEqual(page.nodeDetail.textContent, "", "a node detail is selected before entering forecast mode");

  page.forecastMode.value = "comparison";
  page.forecastMode.dispatch("change");
  await untilEditorUpdates(() => forecastCalls === 1 && forecastRowFor(page, "linkedin-post"),
    "the first forecast rendered");
  assert.equal(page.nodeDetail.textContent, "",
    "entering forecast mode clears the historical node detail");

  const selected = forecastRowFor(page, "linkedin-post").descendants().find((element) => element.tagName === "BUTTON");
  selected.click();
  const forecastEdge = page.graph.descendants().find((element) => element.__audienceGenerated
    && element.getAttribute("data-edge-source") === "linkedin-articles");
  assert.ok(forecastEdge, "the selected activity exposes a forecast edge");
  forecastEdge.click();
  assert.notEqual(page.nodeDetail.textContent, "", "the forecast edge leaves a node detail before refresh");

  page.forecastHorizon.value = "365";
  page.forecastHorizon.dispatch("change");
  await untilEditorUpdates(() => typeof fail365 === "function", "the annual forecast request started");
  assert.equal(page.nodeDetail.textContent, "", "forecast loading clears the previous node detail");
  fail365({ ok: false, status: 503, headers: fetchHeaders() });
  await untilEditorUpdates(() => /could not be loaded|no se pudo cargar/i.test(page.forecastStatus.textContent),
    "the failed annual forecast is visible");
  assert.equal(page.nodeDetail.textContent, "", "a failed forecast keeps node detail cleared");

  page.forecastHorizon.value = "30";
  page.forecastHorizon.dispatch("change");
  await untilEditorUpdates(() => forecastCalls >= 3 && forecastRowFor(page, "linkedin-post"),
    "the forecast recovers after the annual failure");
  assert.equal(page.nodeDetail.textContent, "", "recovery does not resurrect stale node detail");
  assert.ok(page.graph.descendants().some((element) => element.__audienceGenerated
    && element.getAttribute("data-node-id") === "simple-aws"),
  "recovery retains selectable forecast surfaces");
});

test("forecast node selection clears while refreshing and rederives detail from the successful response", async () => {
  const graphBody = apiData(await makeApiHarness(makeObjects()).invoke({ query: { language: "all" } }));
  let forecastCalls = 0;
  let resolveNodeRefresh;
  const page = makeDashboardPage({ responseBody: graphBody, fetchFixture: async (url) => {
    const parsed = new URL(String(url), audienceOrigin);
    if (parsed.pathname === "/api/audience/forecast") {
      forecastCalls += 1;
      const source = forecastUiFixture({ v5: false });
      if (forecastCalls === 1) return { ok: true, status: 200, headers: fetchHeaders(), json: async () => source };
      const filtered = {
        activities: source.activities.filter((activity) => activity.id === "simple-aws-article-email"),
        ranking: source.ranking.filter((row) => row.id === "simple-aws-article-email")
      };
      return new Promise((resolve) => {
        resolveNodeRefresh = () => resolve({ ok: true, status: 200, headers: fetchHeaders(), json: async () => filtered });
      });
    }
    return { ok: true, status: 200, headers: fetchHeaders(), json: async () => graphBody };
  } });
  vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
  page.forecastMode.value = "comparison";
  page.forecastMode.dispatch("change");
  await untilEditorUpdates(() => forecastCalls === 1 && page.graph.descendants().some((element) => element.__audienceGenerated
    && element.getAttribute("data-node-id") === "simple-aws"),
  "the initial forecast graph rendered its selectable surface");

  const node = page.graph.descendants().find((element) => element.__audienceGenerated
    && element.getAttribute("data-node-id") === "simple-aws");
  node.click();
  await untilEditorUpdates(() => typeof resolveNodeRefresh === "function", "the selected surface started a scoped refresh");
  assert.equal(page.nodeDetail.textContent, "", "a pending scoped refresh clears the old node detail");

  resolveNodeRefresh();
  await untilEditorUpdates(() => page.nodeDetail.textContent.includes("Selected surface"),
    "the successful response rederives node detail");
  assert.match(page.nodeDetail.textContent, /Simple AWS|simple-aws/i,
    "the rederived detail belongs to the selected forecast surface");
});

test("history UI displays an explicit complete GA4 zero without fabricating a daily row", async () => {
  const body = apiData(await makeApiHarness(makeObjects()).invoke({ query: { language: "all" } }));
  body.sourceHistory = { "aws-for-engineers": { traffic: {
    unit: "views", coverage: "complete", startDate: "2026-11-01", endDate: "2026-11-30",
    observedAt: now, measuredZero: true, rows: []
  } } };
  const page = makeDashboardPage({ locale: "en", responseBody: body });
  vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
  await new Promise((resolve) => setImmediate(resolve));
  const text = page.sourceHistory.descendants().map((element) => element.textContent).join(" ");
  assert.match(text, /0 views/);
  assert.match(text, /Complete/);
  assert.doesNotMatch(text, /No data in this range/);
  assert.equal(page.sourceHistory.descendants().filter((element) => element.tagName === "TABLE").length, 0,
    "an aggregate zero is not rendered as a fabricated dated row");
});

test("history UI keeps semantic partial status beside complete provider coverage", async () => {
  const responseBody = {
    range: { start: "2026-03-01", end: "2026-03-02", language: "all" },
    graph: {
      nodes: [{ id: "source", label: "Source", metrics: [] }, { id: "destination", label: "Destination", metrics: [] }],
      edges: [{ source: "source", destination: "destination", value: 7, unit: "sessions", language: "all",
        basis: "observed", coverage: "complete", status: "partial" }], indirect: []
    }, series: []
  };
  const page = makeDashboardPage({ locale: "en", responseBody });
  vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
  await untilEditorUpdates(() => page.graph.descendants().some((element) => element.__audienceGenerated
    && element.getAttribute("data-audience-edge") !== null), "the observed edge rendered");
  const edge = page.graph.descendants().find((element) => element.__audienceGenerated
    && element.getAttribute("data-audience-edge") !== null);
  edge.click();
  assert.match(page.detail.textContent, /Complete/);
  assert.match(page.detail.textContent, /Status: Partial/);
  assert.match(page.detail.textContent, /7 sessions/);
});

/*
 * Phase 6 private forecast acceptance contract.
 *
 * Forecast inputs are an additive extension of the owner document.  The
 * existing observations, public selection and phase-4 effort rows remain
 * authoritative and are deliberately kept in every fixture below.  Baseline
 * cohorts use the already validated content-performance observation shape:
 * one row is one piece/interval, and a 30-day or 365-day interval is the
 * inclusive day-0..29 or day-0..364 slice.  This keeps the tests on the API
 * boundary without inventing a second history format.
 */

function forecastActivity({ id, type = "article", surface, language, title }) {
  return { id, type, surface, language, title };
}

function forecastAssumption({ activityId, horizon = 30, kind, value, unit,
  source, destination, inputUnit, outputUnit }) {
  return {
    activityId, horizon, kind,
    ...(value === undefined ? {} : { value }),
    ...(unit === undefined ? {} : { unit }),
    ...(source === undefined ? {} : { source }),
    ...(destination === undefined ? {} : { destination }),
    ...(inputUnit === undefined ? {} : { inputUnit }),
    ...(outputUnit === undefined ? {} : { outputUnit })
  };
}

function forecastInputs({ activities, assumptions = [], effort = [], base = manualInputsFixture() }) {
  return {
    ...base,
    forecast: { activities, assumptions, effort }
  };
}

function forecastPublication(slug, language = "en", publishedAt = "2025-01-01") {
  return {
    sourceId: "linkedin-articles",
    title: `Forecast ${slug}`,
    language,
    publishedAt,
    url: `https://www.linkedin.com/pulse/${slug}`
  };
}

function forecastProtectedInput(publications) {
  const input = phase5ProtectedInputFixture();
  input.articleInventory = {
    ...input.articleInventory,
    publications: [...input.articleInventory.publications, ...publications]
  };
  return input;
}

function videoForecastProtectedInput(videos, recordedVideoIds = []) {
  const input = phase5ProtectedInputFixture();
  input.audienceReach.recordings.push(...recordedVideoIds.map((videoId) => ({
    videoId, talkIds: [], language: "en", scope: "attributable",
    evidence: "Synthetic cumulative view total, not a forecast baseline."
  })));
  return {
    ...input,
    schemaVersion: 15,
    curated: { ...input.curated, videos },
    audienceHistory: {}
  };
}

function forecastObservation({ slug, language = "en", value, startDate = null, endDate = null,
  observedAt = "2026-12-01T12:00:00.000Z" }) {
  return contentPerformanceRow({
    id: `forecast-${slug}-${startDate ?? "lifetime"}`,
    sourceId: "linkedin-articles",
    contentId: `https://www.linkedin.com/pulse/${slug}`,
    measure: "article-views",
    language,
    value,
    startDate,
    endDate,
    observedAt,
    source: "linkedin-native",
    evidence: "Synthetic dated per-piece report for Phase 6 acceptance"
  });
}

function forecastBody(response) {
  assert.equal(response.statusCode, 200, `forecast request succeeds (got ${response.statusCode})`);
  const data = apiData(response);
  assert.ok(Array.isArray(data.activities), "forecast response exposes activities");
  assert.ok(Array.isArray(data.ranking), "forecast response exposes comparison ranking");
  return data;
}

function forecastRow(data, id) {
  const row = data.activities.find((activity) => activity.id === id);
  assert.ok(row, `forecast activity ${id} is present`);
  return row;
}

function forecastRankingRow(data, id) {
  return data.ranking.find((row) => row.id === id);
}

test("forecast baselines use only complete matched 30/365-day cohorts, including a measured zero", async () => {
  const publications = [
    forecastPublication("cohort-30-a", "en", "2025-01-01"),
    forecastPublication("cohort-30-b", "en", "2025-01-01"),
    forecastPublication("cohort-365-a", "en", "2024-01-01"),
    forecastPublication("cohort-365-b", "en", "2024-01-01"),
    forecastPublication("lifetime-only", "en", "2024-01-01"),
    forecastPublication("short-slice", "en", "2025-01-01"),
    forecastPublication("young-slice", "en", "2026-11-15"),
    forecastPublication("spanish-cohort", "es", "2025-01-01")
  ];
  const observations = [
    forecastObservation({ slug: "cohort-30-a", value: 100, startDate: "2025-01-01", endDate: "2025-01-30" }),
    forecastObservation({ slug: "cohort-30-b", value: 0, startDate: "2025-01-01", endDate: "2025-01-30" }),
    // 2024 is a leap year: day 0..364 ends on December 30, not December 31.
    forecastObservation({ slug: "cohort-365-a", value: 600, startDate: "2024-01-01", endDate: "2024-12-30" }),
    forecastObservation({ slug: "cohort-365-b", value: 0, startDate: "2024-01-01", endDate: "2024-12-30" }),
    forecastObservation({ slug: "lifetime-only", value: 999 }),
    forecastObservation({ slug: "short-slice", value: 50, startDate: "2025-01-01", endDate: "2025-01-29" }),
    forecastObservation({ slug: "young-slice", value: 900, startDate: "2026-11-15", endDate: "2026-11-30" }),
    forecastObservation({ slug: "spanish-cohort", language: "es", value: 900,
      startDate: "2025-01-01", endDate: "2025-01-30" })
  ];
  const activity = forecastActivity({ id: "article:linkedin-articles:en", surface: "linkedin-articles",
    language: "en", title: "Forecast English article" });
  const owner = forecastInputs({ activities: [activity], base: {
    ...manualInputsFixture(),
    observations: [...manualInputsFixture().observations, ...observations]
  }});
  const harness = makeApiHarness({
    ...makeObjects({ protectedInput: forecastProtectedInput(publications), manualInputs: owner }),
    clockAt: "2026-12-01T12:00:00.000Z"
  });

  const thirty = forecastBody(await harness.invoke({ path: "/api/audience/forecast", query: {
    horizon: "30", language: "en", metric: "reach"
  }}));
  const thirtyRow = forecastRow(thirty, activity.id);
  assert.deepEqual(
    { value: thirtyRow.baseline?.value, sampleSize: thirtyRow.baseline?.sampleSize,
      status: thirtyRow.baseline?.status, unit: thirtyRow.baseline?.unit },
    { value: 50, sampleSize: 2, status: "complete", unit: "views" },
    "the first-month baseline averages 100 and the measured zero only"
  );
  assert.equal(thirtyRow.forecast?.reach?.value, 50,
    "the forecast starts from the inclusive cohort baseline");

  const year = forecastBody(await harness.invoke({ path: "/api/audience/forecast", query: {
    horizon: "365", language: "en", metric: "reach"
  }}));
  const yearRow = forecastRow(year, activity.id);
  assert.deepEqual(
    { value: yearRow.baseline?.value, sampleSize: yearRow.baseline?.sampleSize,
      status: yearRow.baseline?.status, unit: yearRow.baseline?.unit },
    { value: 300, sampleSize: 2, status: "complete", unit: "views" },
    "the first-year baseline averages only complete day-0..364 cohorts"
  );
  assert.equal(yearRow.forecast?.reach?.value, 300);
  assert.equal(harness.providerCalls.length, 0, "forecast reads never query a provider");
  assert.equal(harness.putCalls.length, 0, "forecast reads never write derived results");
});

test("a corrected known cohort changes baseline, forecast and rank in one provider-free response", async () => {
  const source = "aws-for-engineers";
  const ga4 = { propertyId: "424128490", hostname: "awsforengineers.com",
    timeZone: "America/Buenos_Aires", recordedSince: "2025-01-01" };
  const history = requireFromTest("../infra/audience-history.cjs");
  const path = "/blog/correction";
  const input = forecastProtectedInput([{
    sourceId: source, title: "Corrected article", language: "en", publishedAt: "2025-01-15T01:00:00.000Z",
    url: `https://${ga4.hostname}${path}/`
  }]);
  input.schemaVersion = 15;
  input.audienceHistory = { [source]: { ga4 } };
  input.sources.push({ id: source });
  const activityId = `article:${source}:en`;
  const independent = "article:linkedin-articles:en";
  const owner = forecastInputs({ activities: [], assumptions: [
    forecastAssumption({ activityId: independent, kind: "baseline", value: 85, unit: "views" })
  ] });
  const prepared = makeObjects({ protectedInput: input, manualInputs: owner });
  function slice(month, end, views, first, extra) {
    return {
      schemaVersion: 1, source, month,
      reports: { traffic: { startDate: `${month}-01`, endDate: end, status: "complete",
        timeZone: ga4.timeZone, scopeId: history.ga4ScopeFingerprint(source, "traffic", ga4), observedAt: now,
        rows: [{ date: first, language: "en", path, views }, { date: extra, language: "en", path, views: 700 }]
      } }
    };
  }
  const jan = `audience/v1/history/${source}/2025-01.json`;
  const feb = `audience/v1/history/${source}/2025-02.json`;
  prepared.objects.set(jan, stored(slice("2025-01", "2025-01-31", 80, "2025-01-14", "2025-01-13")));
  prepared.objects.set(feb, stored(slice("2025-02", "2025-02-28", 20, "2025-02-12", "2025-02-13"), { etag: '"history-1"' }));
  const harness = makeApiHarness(prepared);
  const historyRange = await harness.invoke({ query: {
    start: "2025-01-14", end: "2025-02-12", language: "en"
  }});
  assert.equal(historyRange.statusCode, 200);
  assert.ok(apiData(historyRange).sourceHistory?.[source]?.traffic?.rows?.some(({ path: recordedPath }) => recordedPath === path),
    "the existing history reader accepts the stored GA4 fixture");
  async function query() {
    harness.getCalls.length = 0;
    return forecastBody(await harness.invoke({ path: "/api/audience/forecast", query: {
      horizon: "30", language: "en", metric: "reach", sort: "total"
    }}));
  }
  const before = await query();
  assert.equal(forecastRow(before, activityId).baseline.value, 100,
    "local January 14 through February 12 includes day 0 and day 29 only");
  assert.ok(forecastRankingRow(before, activityId).rank < forecastRankingRow(before, independent).rank);

  const whatIfOwner = structuredClone(owner);
  whatIfOwner.forecast.assumptions.push(forecastAssumption({ activityId, kind: "baseline", value: 125, unit: "views" }));
  prepared.objects.set(inputsKey, stored(whatIfOwner));
  const whatIf = await query();
  const assumed = forecastRow(whatIf, activityId);
  assert.equal(assumed.forecast.reach.value, 125);
  assert.equal(forecastRankingRow(whatIf, activityId).value, 125);
  assert.equal(assumed.baseline.status, "estimated");
  assert.match(JSON.stringify(assumed), /"value":100/, "the measured cohort remains inspectable under a what-if");
  prepared.objects.set(inputsKey, stored(owner));

  prepared.objects.set(feb, stored(slice("2025-02", "2025-02-28", 0, "2025-02-12", "2025-02-13"), { etag: '"history-2"' }));
  const after = await query();
  const row = forecastRow(after, activityId);
  assert.equal(row.baseline.value, 80);
  assert.equal(row.forecast.reach.value, 80);
  assert.equal(forecastRankingRow(after, activityId)?.value, 80);
  assert.ok(forecastRankingRow(after, independent).rank < forecastRankingRow(after, activityId).rank,
    "a downward correction changes the order using the same corrected value");
  assert.match(JSON.stringify(after.versions), /history-2/);
  for (const key of [jan, feb, currentKey, inputsKey]) {
    assert.equal(harness.getCalls.filter((call) => call.key === key).length, 1, `one read of ${key} for a single result`);
  }

  prepared.failures.set(feb, s3Error("AccessDenied", 403));
  const unavailable = await query();
  assert.notEqual(forecastRow(unavailable, activityId).baseline.status, "complete");
  assert.equal(forecastRankingRow(unavailable, activityId).rank, null);
  assert.equal(forecastRow(unavailable, independent).forecast.reach.value, 85,
    "another activity survives a failed history read");
  assert.equal(harness.providerCalls.length, 0, "correction handling remains provider-free");
  assert.equal(harness.putCalls.length, 0, "correction reads do not write a derived baseline");
  assert.equal(harness.invokeCalls.length, 0, "correction reads do not trigger a worker/state action");
});

test("forecast graph preserves a fixed inclusive root, independent branches and growth when feedback becomes unknown", async () => {
  const activity = forecastActivity({ id: "article:linkedin-articles:en", surface: "linkedin-articles",
    language: "en", title: "Graph article" });
  const assumptions = [
    forecastAssumption({ activityId: activity.id, kind: "baseline", value: 200, unit: "views" }),
    forecastAssumption({ activityId: activity.id, kind: "reach-people", source: "linkedin-articles", value: 100, unit: "people" }),
    forecastAssumption({ activityId: activity.id, kind: "new-fraction", source: "linkedin-articles", value: 0.5 }),
    forecastAssumption({ activityId: activity.id, kind: "traffic-rate", source: "linkedin-articles", destination: "personal-site",
      value: 0.1, inputUnit: "views", outputUnit: "visits" }),
    forecastAssumption({ activityId: activity.id, kind: "traffic-rate", source: "personal-site", destination: "linkedin-articles",
      value: 0.2, inputUnit: "visits", outputUnit: "views" }),
    forecastAssumption({ activityId: activity.id, kind: "traffic-rate", source: "personal-site", destination: "robot-runner",
      value: 0.25, inputUnit: "visits", outputUnit: "visits" }),
    // A known downstream branch returns to the site; the separate course
    // branch is intentionally unknown and must remain terminal/partial.
    forecastAssumption({ activityId: activity.id, kind: "traffic-rate", source: "linkedin-articles", destination: "books",
      value: 0.05, inputUnit: "views", outputUnit: "visits" }),
    forecastAssumption({ activityId: activity.id, kind: "traffic-rate", source: "books", destination: "personal-site",
      value: 0.5, inputUnit: "visits", outputUnit: "visits" }),
    forecastAssumption({ activityId: activity.id, kind: "traffic-rate", source: "personal-site", destination: "course",
      inputUnit: "visits", outputUnit: "visits" }),
    forecastAssumption({ activityId: activity.id, kind: "traffic-rate", source: "linkedin-articles", destination: "donde-aprendo-aws",
      value: 0.05, inputUnit: "views", outputUnit: "visits" }),
    forecastAssumption({ activityId: activity.id, kind: "eligible-people", destination: "robot-runner", value: 4, unit: "people" }),
    forecastAssumption({ activityId: activity.id, kind: "conversion-rate", destination: "robot-runner", value: 0.25,
      inputUnit: "people", outputUnit: "signups" })
  ];
  const owner = forecastInputs({ activities: [activity], assumptions,
    effort: [{ activityId: activity.id, minutes: 180 }] });
  const prepared = makeObjects({
    protectedInput: forecastProtectedInput([]), manualInputs: owner
  });
  const harness = makeApiHarness(prepared);
  const request = async () => forecastBody(await harness.invoke({ path: "/api/audience/forecast", query: {
    horizon: "30", language: "en", metric: "growth", destination: "robot-runner"
  }}));
  const row = forecastRow(await request(), activity.id);
  const edgeIn = (activity, source, destination) => activity.forecast.edges.find((item) =>
    item.source === source && item.destination === destination);
  const edge = (source, destination) => edgeIn(row, source, destination);
  assert.equal(row.baseline.value, 200, "the activity baseline is fixed at the inclusive publication total");
  assert.equal(edge("linkedin-articles", "personal-site")?.value, 20);
  assert.equal(edge("personal-site", "linkedin-articles")?.value, 5,
    "the return is shown as an included component after the known books return");
  assert.equal(edge("books", "personal-site")?.value, 5,
    "a known downstream return is retained as a nonzero site contribution");
  assert.equal(row.forecast.reach.value, 200,
    "the return edge does not inflate the fixed inclusive root");
  assert.equal(edge("personal-site", "robot-runner")?.value, 6.25,
    "the known Robot Runner subtotal survives the partial terminal branch");
  const robotGrowth = row.forecast.growth?.["robot-runner"];
  assert.equal(robotGrowth?.value, 1);
  assert.equal(robotGrowth?.status, "complete");
  assert.equal(robotGrowth?.unit, "signups");
  assert.equal(row.forecast.newPeople?.value, 50, "visits on either return do not increase estimated new people");
  assert.equal(edge("personal-site", "course")?.status, "unknown",
    "a missing branch is visible as unknown");
  assert.equal(row.forecast.growth?.course?.status, "unknown",
    "the missing branch does not erase the known Robot Runner growth");
  assert.equal(row.forecast.status ?? row.status, "partial",
    "the selected forecast remains partial when only one branch is unresolved");

  const feedback = structuredClone(owner);
  feedback.forecast.assumptions.push(forecastAssumption({ activityId: activity.id, kind: "traffic-rate",
    source: "course", destination: "personal-site", value: 0.25, inputUnit: "visits", outputUnit: "visits" }));
  prepared.objects.set(inputsKey, stored(feedback));
  const affected = forecastRow(await request(), activity.id);
  const affectedRobot = edgeIn(affected, "personal-site", "robot-runner");
  assert.equal(affectedRobot?.status, "partial");
  assert.equal(affectedRobot?.value, 6.25, "unknown feedback preserves the known lower bound for dependent traffic");
  assert.equal(edgeIn(affected, "linkedin-articles", "donde-aprendo-aws")?.status, "estimated");
  assert.equal(edgeIn(affected, "linkedin-articles", "donde-aprendo-aws")?.value, 10);
  assert.equal(affected.forecast.reach.value, 200, "the fixed root does not take on the unknown feedback");
  assert.equal(harness.providerCalls.length, 0);
});

test("forecast rejects non-attenuating feedback while solving an attenuated simultaneous cycle", async () => {
  const activity = forecastActivity({ id: "article:linkedin-articles:en", surface: "linkedin-articles",
    language: "en", title: "Feedback article" });
  const rate = (source, destination, value) => forecastAssumption({ activityId: activity.id,
    kind: "traffic-rate", source, destination, value, inputUnit: "visits", outputUnit: "visits" });
  const assumptions = [
    forecastAssumption({ activityId: activity.id, kind: "baseline", value: 100, unit: "views" }),
    forecastAssumption({ activityId: activity.id, kind: "traffic-rate", source: "linkedin-articles", destination: "personal-site",
      value: 0.1, inputUnit: "views", outputUnit: "visits" }),
    rate("personal-site", "robot-runner", 0.4), rate("robot-runner", "personal-site", 0.4),
    forecastAssumption({ activityId: activity.id, kind: "traffic-rate", source: "linkedin-articles", destination: "donde-aprendo-aws",
      value: 0.1, inputUnit: "views", outputUnit: "visits" }),
    rate("donde-aprendo-aws", "books", 0.8), rate("books", "donde-aprendo-aws", 0.8),
    rate("donde-aprendo-aws", "simple-aws", 0.8), rate("simple-aws", "donde-aprendo-aws", 0.8)
  ];
  const owner = forecastInputs({ activities: [activity], assumptions,
    effort: [{ activityId: activity.id, minutes: 60 }] });
  const harness = makeApiHarness(makeObjects({ manualInputs: owner }));
  const data = forecastBody(await harness.invoke({ path: "/api/audience/forecast", query: {
    horizon: "30", language: "en", metric: "reach"
  }}));
  const row = forecastRow(data, activity.id);
  const edge = (source, destination) => row.forecast.edges.find((item) =>
    item.source === source && item.destination === destination);
  assert.equal(edge("linkedin-articles", "personal-site")?.value, 10, "attenuated cycle seed");
  assert.ok(Math.abs(edge("personal-site", "robot-runner")?.value - (100 / 21)) < 1e-9,
    "the simultaneous cycle solves the A→B edge independently of traversal order");
  assert.ok(Math.abs(edge("robot-runner", "personal-site")?.value - (40 / 21)) < 1e-9,
    "the simultaneous cycle solves the B→A edge independently of traversal order");
  assert.equal(edge("linkedin-articles", "donde-aprendo-aws")?.value, 10, "amplifying cycle receives a compatible nonzero seed");
  assert.equal(edge("donde-aprendo-aws", "books")?.status, "unknown",
    "an amplifying component is not capped or silently dropped");
  assert.equal(edge("donde-aprendo-aws", "simple-aws")?.status, "unknown");
  assert.equal(edge("donde-aprendo-aws", "books")?.value, null);
});

test("forecast comparison keeps partial or unknown rows visible, ranks finite efficiency, and scopes by surface/language", async () => {
  const article = forecastActivity({ id: "article:linkedin-articles:en", surface: "linkedin-articles",
    language: "en", title: "Article comparison" });
  const newsletter = forecastActivity({ id: "newsletter:simple-aws:en", type: "newsletter",
    surface: "simple-aws", language: "en", title: "Newsletter comparison" });
  const spanish = forecastActivity({ id: "article:linkedin-articles:es", surface: "linkedin-articles",
    language: "es", title: "Artículo de comparación" });
  const assumptions = [
    forecastAssumption({ activityId: article.id, kind: "baseline", value: 200, unit: "views" }),
    forecastAssumption({ activityId: newsletter.id, kind: "baseline", value: 100, unit: "views" }),
    forecastAssumption({ activityId: spanish.id, kind: "baseline", value: 0, unit: "views" })
  ];
  const owner = forecastInputs({ activities: [article, newsletter, spanish], assumptions,
    effort: [{ activityId: article.id, minutes: 120 }, { activityId: newsletter.id, minutes: 0 }] });
  const harness = makeApiHarness(makeObjects({ manualInputs: owner }));
  const total = forecastBody(await harness.invoke({ path: "/api/audience/forecast", query: {
    horizon: "30", language: "all", metric: "reach", sort: "total"
  }}));
  const newsletterRow = forecastRankingRow(total, newsletter.id);
  const unmeasured = total.ranking.find(({ status, rank }) => status === "unknown" && rank === null);
  assert.ok(unmeasured, "an unmeasured built-in stays visible and unranked");
  assert.ok(newsletterRow, "complete comparable total is ranked");
  assert.equal(typeof newsletterRow.rank, "number", "complete total receives an explicit rank");
  const newsletterActivity = forecastRow(total, newsletter.id);
  assert.equal(newsletterActivity.forecast.reach.value, 100);
  assert.equal(newsletterRow.perHour, null, "zero effort never becomes infinite efficiency");

  const scoped = forecastBody(await harness.invoke({ path: "/api/audience/forecast", query: {
    horizon: "30", language: "en", metric: "reach", sort: "per-hour", surface: "linkedin-articles"
  }}));
  assert.ok(scoped.activities.some(({ id }) => id === article.id));
  assert.ok(scoped.activities.every(({ surface, language }) => surface === article.surface && language === "en"),
    "surface scope includes activities performed there and only in the selected language");
  const spanishOnly = forecastBody(await harness.invoke({ path: "/api/audience/forecast", query: {
    horizon: "30", language: "es", metric: "reach"
  }}));
  assert.equal(forecastRow(spanishOnly, spanish.id).baseline.value, 0,
    "a Spanish zero does not inherit the English estimate");
  assert.ok(spanishOnly.activities.every(({ language }) => language === "es"));
  assert.equal(forecastRankingRow(spanishOnly, spanish.id).perHour, null, "unknown effort is not zero hours");
});

test("forecast inputs save, read and compute through the API while stale writers preserve old fields and lose CAS", async () => {
  const activity = forecastActivity({ id: "article:linkedin-articles:en", surface: "linkedin-articles",
    language: "en", title: "Persisted forecast" });
  const initial = manualInputsFixture();
  const updated = forecastInputs({ activities: [], assumptions: [
    forecastAssumption({ activityId: activity.id, kind: "baseline", value: 220, unit: "views" })
  ], effort: [{ activityId: activity.id, minutes: 240 }], base: initial });
  const stale = forecastInputs({ activities: [], assumptions: [
    forecastAssumption({ activityId: activity.id, kind: "baseline", value: 100, unit: "views" })
  ], effort: [{ activityId: activity.id, minutes: 60 }], base: initial });
  const prepared = makeObjects({ protectedInput: protectedInput14Fixture(), manualInputs: initial });
  const harness = makeApiHarness(prepared);
  const read = await harness.invoke({ method: "GET", path: "/api/audience/inputs" });
  assert.equal(read.statusCode, 200);
  assert.deepEqual(inputData(read).observations, initial.observations, "a legacy document opens without migration");
  const saved = await harness.invoke(jsonRequest(updated, { etag: read.headers.etag }));
  assertAcceptedWrite(saved, "forecast input save");
  const reread = await harness.invoke({ method: "GET", path: "/api/audience/inputs" });
  assert.deepEqual(inputData(reread), updated, "the saved forecast input is observed through a fresh read");
  const computed = forecastBody(await harness.invoke({ path: "/api/audience/forecast", query: {
    horizon: "30", language: "en", metric: "reach", sort: "per-hour"
  }}));
  assert.equal(forecastRow(computed, activity.id).forecast.reach.value, 220,
    "forecast computation consumes the saved assumptions");
  assert.equal(forecastRankingRow(computed, activity.id)?.effortHours, 4);
  assert.equal(forecastRankingRow(computed, activity.id)?.perHour, 55);

  const conflict = await harness.invoke(jsonRequest(stale, { etag: read.headers.etag }));
  assert.equal(conflict.statusCode, 409, "a stale forecast writer receives a CAS conflict");
  const afterConflict = await harness.invoke({ method: "GET", path: "/api/audience/inputs" });
  assert.deepEqual(inputData(afterConflict), updated, "the losing forecast draft is not persisted");
  assert.deepEqual(inputData(afterConflict).observations, initial.observations,
    "legacy observations survive a forecast-only update");
  assert.deepEqual(inputData(afterConflict).publicSelection, initial.publicSelection,
    "legacy public selection survives a forecast-only update");
  assert.deepEqual(inputData(afterConflict).effort, initial.effort,
    "legacy effort rows remain separate from forecast effort");
  assert.equal(harness.providerCalls.length, 0, "save/read/compute never call a provider");
});

test("forecast-only differences prevent acknowledging a lost write against a competing document", async () => {
  const activityId = "article:linkedin-articles:en";
  const initial = manualInputsFixture();
  const intended = forecastInputs({ activities: [], assumptions: [
    forecastAssumption({ activityId, kind: "baseline", value: 42, unit: "views" })
  ], base: initial });
  const competing = structuredClone(intended);
  competing.forecast.assumptions[0].value = 17;
  for (const actual of [intended, competing]) {
    const harness = makeApiHarness({
      ...makeObjects({ protectedInput: protectedInput14Fixture(), manualInputs: initial }),
      ambiguousPut: true, ambiguousPutBody: JSON.stringify(actual)
    });
    const read = await harness.invoke({ method: "GET", path: "/api/audience/inputs" });
    const saved = await harness.invoke(jsonRequest(intended, { etag: read.headers.etag }));
    assert.equal(saved.statusCode, actual === intended ? 200 : 409,
      "a matching forecast acknowledges the save and a different forecast remains a conflict");
    assert.equal(harness.putCalls.length, 1, "the API does not retry the uncertain write");
    const reread = await harness.invoke({ method: "GET", path: "/api/audience/inputs" });
    assert.deepEqual(inputData(reread).forecast, actual.forecast);
  }
});

test("independent YouTube publications flow through the private API and retain owner inputs after correction", async () => {
  const videos = [
    { videoId: "EnCorrect01", title: "Original title", language: "en" },
    { videoId: "EnZero00001", title: "Known zero", language: "en" },
    { videoId: "EnUnknown01", title: "No estimate", language: "en" },
    { videoId: "EsClip00001", title: "Spanish publication", language: "es" },
    { videoId: "UnknLang001", title: "Unassigned publication", language: "unassigned" }
  ];
  const correctedId = "video:youtube:EnCorrect01";
  const zeroId = "video:youtube:EnZero00001";
  const unknownId = "video:youtube:EnUnknown01";
  const initial = manualInputsFixture();
  const accumulatedViews = {
    id: "recording-unmeasured-video",
    metric: "recording-views",
    videoId: "EnUnknown01",
    views: 12345,
    observedAt: now,
    source: "owner-report",
    evidence: "Synthetic cumulative count for this video."
  };
  initial.observations.push(accumulatedViews);
  initial.publicSelection.recordingViews.push(accumulatedViews.id);
  const prepared = makeObjects({
    protectedInput: videoForecastProtectedInput(videos, ["EnUnknown01"]),
    manualInputs: initial
  });
  const harness = makeApiHarness(prepared);

  const initialRead = await harness.invoke({ method: "GET", path: "/api/audience/inputs" });
  assert.equal(initialRead.statusCode, 200);
  const generated = JSON.parse(initialRead.body).catalog.forecastActivities;
  const expected = videos.map(({ videoId, title, language }) => ({
    id: `video:youtube:${videoId}`, type: "custom", surface: "youtube", language, title
  }));
  for (const activity of expected) assert.deepEqual(generated.find(({ id }) => id === activity.id), activity);

  const savedOwner = forecastInputs({
    activities: [],
    assumptions: [
      forecastAssumption({ activityId: correctedId, kind: "baseline", value: 220, unit: "views" }),
      forecastAssumption({ activityId: zeroId, kind: "baseline", value: 0, unit: "views" })
    ],
    effort: [{ activityId: correctedId, minutes: 120 }],
    base: inputData(initialRead)
  });
  const saved = await harness.invoke(jsonRequest(savedOwner, { etag: initialRead.headers.etag }));
  assertAcceptedWrite(saved, "video assumptions and effort save through the owner API");
  const freshRead = await harness.invoke({ method: "GET", path: "/api/audience/inputs" });
  assert.equal(freshRead.statusCode, 200);
  assert.deepEqual(inputData(freshRead).forecast, savedOwner.forecast,
    "video assumptions and effort persist through a fresh S3-backed read");

  const all = forecastBody(await harness.invoke({ path: "/api/audience/forecast", query: {
    horizon: "30", language: "all", metric: "reach", sort: "total", surface: "youtube"
  } }));
  const knownZero = forecastRow(all, zeroId);
  const unknown = forecastRow(all, unknownId);
  assert.equal(knownZero.baseline.value, 0, "an explicit zero remains a known value");
  assert.equal(knownZero.baseline.status, "estimated");
  assert.equal(knownZero.forecast.reach.value, 0);
  assert.equal(unknown.baseline.value, null, "missing data does not become a zero");
  assert.equal(unknown.baseline.status, "unknown");
  assert.equal(unknown.forecast.reach.value, null);
  assert.equal(unknown.forecast.reach.status, "unknown");
  assert.equal(forecastRankingRow(all, unknownId).rank, null, "unknown publications remain visible and unranked");
  assert.ok(forecastRankingRow(all, zeroId).rank, "a known zero remains rankable by total");

  const english = forecastBody(await harness.invoke({ path: "/api/audience/forecast", query: {
    horizon: "30", language: "en", metric: "reach", sort: "per-hour", surface: "youtube"
  } }));
  assert.ok(english.activities.some(({ id }) => id === correctedId));
  assert.ok(english.activities.some(({ id }) => id === zeroId));
  assert.ok(english.activities.every(({ language }) => language === "en"),
    "English excludes Spanish and unassigned publications");
  const efficiency = forecastRankingRow(english, correctedId);
  assert.equal(efficiency.effortHours, 2);
  assert.equal(efficiency.perHour, 110);
  const spanish = forecastBody(await harness.invoke({ path: "/api/audience/forecast", query: {
    horizon: "365", language: "es", metric: "reach", sort: "total", surface: "youtube"
  } }));
  assert.deepEqual(spanish.activities.map(({ id }) => id), ["video:youtube:EsClip00001"]);
  const allLanguages = forecastBody(await harness.invoke({ path: "/api/audience/forecast", query: {
    horizon: "365", language: "all", metric: "reach", sort: "total", surface: "youtube"
  } }));
  assert.ok(allLanguages.activities.some(({ id, language }) => id === "video:youtube:UnknLang001" && language === "unassigned"));
  const annualUnknown = forecastRow(allLanguages, unknownId);
  assert.equal(annualUnknown.baseline.value, null, "lifetime views do not become a 365-day baseline");
  assert.equal(annualUnknown.baseline.status, "unknown");
  assert.equal(annualUnknown.forecast.reach.value, null);
  assert.equal(annualUnknown.forecast.reach.status, "unknown");
  assert.equal(forecastRankingRow(allLanguages, unknownId).value, null);
  assert.equal(forecastRankingRow(allLanguages, unknownId).rank, null,
    "a cumulative recording count cannot create an annual forecast or rank");

  const correctedConfiguration = videoForecastProtectedInput([
    { ...videos[0], title: "Corrected title" }, ...videos.slice(1)
  ], ["EnUnknown01"]);
  prepared.objects.set(inputKey, stored(correctedConfiguration));
  const correctedRead = await harness.invoke({ method: "GET", path: "/api/audience/inputs" });
  assert.equal(correctedRead.statusCode, 200);
  assert.equal(correctedRead.headers.etag, freshRead.headers.etag,
    "changing protected editorial metadata does not rewrite the private owner document");
  assert.deepEqual(inputData(correctedRead), savedOwner,
    "correction retains saved assumptions and effort under the stable video ID");
  const correctedForecast = forecastBody(await harness.invoke({ path: "/api/audience/forecast", query: {
    horizon: "30", language: "en", metric: "reach", sort: "per-hour", surface: "youtube"
  } }));
  assert.equal(forecastRow(correctedForecast, correctedId).title, "Corrected title");
  assert.equal(forecastRankingRow(correctedForecast, correctedId).effortHours, 2);
  assert.equal(forecastRankingRow(correctedForecast, correctedId).value, 220);

  const staleOwner = structuredClone(savedOwner);
  staleOwner.forecast.assumptions[0].value = 999;
  const stale = await harness.invoke(jsonRequest(staleOwner, { etag: initialRead.headers.etag }));
  assert.equal(stale.statusCode, 409, "a stale S3 writer still loses the forecast CAS");
  const afterConflict = await harness.invoke({ method: "GET", path: "/api/audience/inputs" });
  assert.deepEqual(inputData(afterConflict).forecast, savedOwner.forecast,
    "the losing correction cannot replace the winner's assumptions or effort");
  assert.equal(harness.providerCalls.length, 0, "API save, read, and forecast do not call providers");
});

test("the private API reserves video IDs even with no active video or matching record", async () => {
  const initial = manualInputsFixture();
  const harness = makeApiHarness(makeObjects({
    protectedInput: videoForecastProtectedInput([]),
    manualInputs: initial
  }));
  const read = await harness.invoke({ method: "GET", path: "/api/audience/inputs" });
  assert.equal(read.statusCode, 200);
  assert.deepEqual(inputData(read), initial);

  const manual = forecastActivity({ id: "video:youtube:ManualOnly01", type: "custom", surface: "youtube",
    language: "en", title: "Manually added in the reserved namespace" });
  const attempted = forecastInputs({ activities: [manual], base: inputData(read) });
  const rejected = await harness.invoke(jsonRequest(attempted, { etag: read.headers.etag }));
  assert.equal(rejected.statusCode, 400,
    "the namespace is reserved even when no generated video or same-ID collision exists");
  assert.equal(harness.putCalls.length, 0, "prefix validation runs before the S3 write");
  const after = await harness.invoke({ method: "GET", path: "/api/audience/inputs" });
  assert.deepEqual(inputData(after), initial, "rejection leaves the private owner document unchanged");
});

test("historical prefixed activities remain readable beside a different generated video", async () => {
  const videoId = "NewVideo001";
  const videoActivityId = `video:youtube:${videoId}`;
  const historicalId = "video:youtube:Legacy0001";
  const historical = forecastActivity({ id: historicalId, type: "custom", surface: "youtube",
    language: "en", title: "Historical owner activity" });
  const historicalOwner = forecastInputs({
    activities: [historical],
    assumptions: [forecastAssumption({ activityId: historicalId, kind: "baseline", value: 57, unit: "views" })],
    effort: [{ activityId: historicalId, minutes: 60 }]
  });
  const harness = makeApiHarness(makeObjects({
    protectedInput: videoForecastProtectedInput([
      { videoId, title: "New generated publication", language: "en" }
    ]),
    manualInputs: historicalOwner
  }));

  const read = await harness.invoke({ method: "GET", path: "/api/audience/inputs" });
  assert.equal(read.statusCode, 200, "historical owner inputs remain readable after reserving the prefix");
  assert.deepEqual(inputData(read), historicalOwner, "the existing private document is not migrated or rewritten");
  const forecast = forecastBody(await harness.invoke({ path: "/api/audience/forecast", query: {
    horizon: "30", language: "en", metric: "reach", sort: "per-hour", surface: "youtube"
  } }));
  assert.equal(forecastRow(forecast, historicalId).title, historical.title);
  assert.equal(forecastRow(forecast, historicalId).forecast.reach.value, 57);
  assert.equal(forecastRankingRow(forecast, historicalId).effortHours, 1);
  assert.equal(forecastRow(forecast, videoActivityId).title, "New generated publication");
});

test("an exact generated video ID collision keeps historical data readable and reports the conflict", async () => {
  const videoId = "ClipSame001";
  const activityId = `video:youtube:${videoId}`;
  const legacy = forecastActivity({ id: activityId, type: "custom", surface: "youtube", language: "en",
    title: "Preexisting private activity" });
  const owner = forecastInputs({ activities: [legacy],
    assumptions: [forecastAssumption({ activityId, kind: "baseline", value: 81, unit: "views" })],
    effort: [{ activityId, minutes: 30 }] });
  const harness = makeApiHarness(makeObjects({
    protectedInput: videoForecastProtectedInput([
      { videoId, title: "New publication", language: "en" }
    ]),
    manualInputs: owner
  }));

  const read = await harness.invoke({ method: "GET", path: "/api/audience/inputs" });
  assert.equal(read.statusCode, 200, "a collision does not make the historical S3 document unreadable");
  assert.deepEqual(inputData(read), owner, "the private title, assumption, and effort remain intact");
  const collision = await harness.invoke({ path: "/api/audience/forecast", query: {
    horizon: "30", language: "en", metric: "reach", sort: "total", surface: "youtube"
  } });
  const collisionBody = JSON.stringify(collision.json());
  assert.match(collisionBody, /collision|conflict/i, "the API reports the identity collision explicitly");
  const returnedCollision = apiData(collision).activities?.find(({ id }) => id === activityId);
  assert.notEqual(returnedCollision?.title, "New publication",
    "a colliding editorial entry cannot silently replace the historical owner activity");
  const after = await harness.invoke({ method: "GET", path: "/api/audience/inputs" });
  assert.deepEqual(inputData(after), owner, "blocking the conflicting publication does not overwrite history");
  assert.equal(harness.putCalls.length, 0);
});

test("unstable downstream traffic cannot erase a known upstream branch or eligible signup denominator", async () => {
  const id = "article:linkedin-articles:en";
  const assumption = (kind, fields) => forecastAssumption({ activityId: id, kind, ...fields });
  const rate = (source, destination, value, inputUnit = "visits") => assumption("traffic-rate", {
    source, destination, value, inputUnit, outputUnit: "visits"
  });
  const owner = forecastInputs({ activities: [], assumptions: [
    assumption("baseline", { value: 200, unit: "views" }),
    rate("linkedin-articles", "personal-site", 0.1, "views"),
    rate("personal-site", "donde-aprendo-aws", 0.5),
    rate("personal-site", "robot-runner", 0.25),
    rate("donde-aprendo-aws", "books", 0.8), rate("books", "donde-aprendo-aws", 0.8),
    rate("donde-aprendo-aws", "simple-aws", 0.8), rate("simple-aws", "donde-aprendo-aws", 0.8),
    rate("books", "robot-runner", 0.2),
    assumption("eligible-people", { destination: "robot-runner", unit: "people", value: 4 }),
    assumption("conversion-rate", { destination: "robot-runner", inputUnit: "people", outputUnit: "accounts", value: 0.25 })
  ] });
  const harness = makeApiHarness(makeObjects({ manualInputs: owner }));
  const response = forecastBody(await harness.invoke({ path: "/api/audience/forecast", query: {
    horizon: "30", language: "en", metric: "growth", destination: "robot-runner"
  } }));
  const forecast = forecastRow(response, id).forecast;
  const edge = (source, destination) => forecast.edges.find((row) => row.source === source && row.destination === destination);
  assert.equal(edge("personal-site", "donde-aprendo-aws").value, 10);
  assert.equal(edge("personal-site", "donde-aprendo-aws").status, "estimated");
  assert.equal(edge("personal-site", "robot-runner").value, 5);
  assert.equal(edge("donde-aprendo-aws", "books").value, null);
  assert.equal(edge("books", "robot-runner").status, "unknown");
  assert.equal(forecast.growth["robot-runner"].status, "complete");
  assert.equal(forecast.growth["robot-runner"].value, 1);
  assert.equal(forecastRankingRow(response, id).value, 1);
});

test("an inclusive traffic baseline constrains returns without supplying disconnected destinations", async () => {
  const id = "tool:new";
  const assumption = (kind, data) => forecastAssumption({ activityId: id, kind, ...data });
  const edge = (source, destination, value, outputUnit = "visits") => assumption("traffic-rate", {
    source, destination, value, inputUnit: "visits", outputUnit
  });
  const rows = [assumption("baseline", { value: 100, unit: "visits" }),
    edge("personal-site", "robot-runner", 1.5), edge("robot-runner", "personal-site", 0.4),
    edge("robot-runner", "personal-site", 0.25, "clicks"), edge("books", "course", 0.5)];
  const prepared = makeObjects();
  const harness = makeApiHarness(prepared);
  const forecast = async (assumptions) => {
    prepared.objects.set(inputsKey, stored(forecastInputs({ activities: [], assumptions })));
    const data = forecastBody(await harness.invoke({ path: "/api/audience/forecast", query: {
      horizon: "30", language: "all", metric: "reach", surface: "personal-site"
    } }));
    return forecastRow(data, id).forecast;
  };
  const actual = await forecast(rows);
  const edges = (data) => data.edges.map(({ value, status }) => [value, status]);
  assert.deepEqual(edges(actual), [[150, "estimated"], [60, "estimated"], [null, "unknown"], [null, "unknown"]]);
  assert.equal(actual.reach.value, 100);

  rows[2].value = 0.8;
  const excessiveReturn = await forecast(rows);
  assert.deepEqual(edges(excessiveReturn).slice(0, 2), [[150, "estimated"], [120, "inconsistent"]]);
  assert.equal(excessiveReturn.reach.value, 100);

  const zeroChain = [rows[0], edge("personal-site", "robot-runner", 0), edge("robot-runner", "course", 0.25)];
  assert.deepEqual(edges(await forecast(zeroChain)), [[0, "complete"], [0, "complete"]]);
  const partlyKnownChain = [...zeroChain, edge("books", "robot-runner", undefined)];
  assert.deepEqual(edges(await forecast(partlyKnownChain)), [[0, "complete"], [0, "partial"], [null, "unknown"]]);
});

test("comparing first-window results preserves the different units of articles and talks", async () => {
  const articles = "article:linkedin-articles:en";
  const attendance = "comparison-attendance";
  const owner = forecastInputs({ activities: [forecastActivity({ id: attendance, type: "talk", surface: "talks",
    language: "en", title: "A planned talk" })], assumptions: [
    forecastAssumption({ activityId: articles, kind: "baseline", value: 150, unit: "views" }),
    forecastAssumption({ activityId: attendance, kind: "baseline", value: 200, unit: "attendances" })
  ] });
  const harness = makeApiHarness(makeObjects({ manualInputs: owner }));
  const result = forecastBody(await harness.invoke({ path: "/api/audience/forecast", query: {
    horizon: "30", language: "en", metric: "reach", sort: "total"
  } }));
  const rows = [forecastRankingRow(result, articles), forecastRankingRow(result, attendance)];
  assert.deepEqual(rows.map(({ unit, value }) => ({ unit, value })), [
    { unit: "views", value: 150 }, { unit: "attendances", value: 200 }
  ]);
  assert.ok(rows.every(({ rank }) => rank === null || rank === 1), "one unit cannot outrank a different unit");
});

test("people reached are deduplicated separately from repeat visits and destination signups", async () => {
  const id = "article:linkedin-articles:en";
  const row = (kind, data) => forecastAssumption({ activityId: id, kind, ...data });
  const first = "linkedin-articles";
  const second = "personal-site";
  const third = "simple-aws";
  const audience = (source, value) => row("reach-people", { source, value, unit: "people" });
  const overlap = (source, destination, value) => row("overlap", { source, destination, value, unit: "people" });
  const base = [
    row("baseline", { unit: "views", value: 200 }), audience(first, 100), audience(second, 60), overlap(first, second, 20),
    row("new-fraction", { value: 0.5 }),
    row("eligible-people", { destination: "robot-runner", value: 4, unit: "people" }),
    row("conversion-rate", { destination: "robot-runner", value: 0.25, inputUnit: "people", outputUnit: "accounts" })
  ];
  const prepared = makeObjects();
  const harness = makeApiHarness(prepared);
  const read = async (assumptions) => {
    prepared.objects.set(inputsKey, stored(forecastInputs({ activities: [], assumptions })));
    const result = forecastBody(await harness.invoke({ path: "/api/audience/forecast", query: {
      horizon: "30", language: "all", metric: "new-people"
    } }));
    return { forecast: forecastRow(result, id).forecast, ranking: forecastRankingRow(result, id) };
  };
  const initial = await read(base);
  assert.equal(initial.forecast.newPeople.value, 70);
  assert.equal(initial.forecast.growth["robot-runner"].value, 1);

  const withoutFraction = await read(base.filter(({ kind }) => kind !== "new-fraction"));
  assert.equal(withoutFraction.forecast.newPeople.reached.value, 140, "combined reach is known before the new fraction");
  assert.equal(withoutFraction.forecast.newPeople.reached.status, "complete");
  assert.equal(withoutFraction.forecast.newPeople.value, null);
  assert.equal(withoutFraction.ranking.status, "partial");
  assert.equal(withoutFraction.ranking.rank, null);
  const combinedOnly = await read([row("combined-people", { value: 100, unit: "people" })]);
  assert.equal(combinedOnly.forecast.newPeople.reached.value, 100);
  assert.equal(combinedOnly.forecast.newPeople.value, null);
  assert.equal(combinedOnly.ranking.status, "partial");

  const repeated = await read([...base, row("traffic-rate", {
    source: first, destination: "robot-runner", value: 1.5, inputUnit: "views", outputUnit: "visits"
  })]);
  assert.equal(repeated.forecast.edges.find(({ destination }) => destination === "robot-runner").value, 300);
  assert.equal(repeated.forecast.newPeople.value, 70);
  assert.equal(repeated.forecast.growth["robot-runner"].value, 1);

  const pairwise = await read([...base, audience(third, 50), overlap(first, third, 12), overlap(second, third, 9)]);
  assert.equal(pairwise.forecast.newPeople.value, null);
  assert.equal(pairwise.forecast.newPeople.status, "partial");
  assert.equal(pairwise.ranking.rank, null);
  assert.match(JSON.stringify(pairwise.forecast.newPeople), /100.*60.*50/, "known individual contributions are retained");

  const additional = await read([...base, row("incremental-people", { source: third, value: 30, unit: "people" })]);
  assert.equal(additional.forecast.newPeople.value, 85);
  assert.equal(additional.forecast.newPeople.reached.value, 170);
});

test("the private editor opens and resaves separate preparation and delivery entries for one forecast activity", async () => {
  const id = "structured-forecast-talk";
  const talkId = "synthetic-talk-1";
  const deliveryId = `${talkId}/synthetic-delivery-1`;
  const owner = forecastInputs({
    activities: [{ id, type: "talk", surface: "talks", language: "en", title: "Talk effort", talkId,
      deliveryId, mode: "online", prepared: false }],
    effort: [
      { activityId: id, talkId, deliveryId: null, preparationMinutes: 90, deliveryMinutes: null, travelMinutes: null },
      { activityId: id, talkId, deliveryId, preparationMinutes: null,
        deliveryMinutes: 45, travelMinutes: 0, mode: "online" }
    ]
  });
  const protectedInput = protectedInput14Fixture();
  requireFromTest("../infra/audience-owner-inputs.cjs").validateOwnerInputs(owner, protectedInput, new Date(now));
  const handler = makeApiHarness(makeObjects({ protectedInput, manualInputs: owner }));
  const ownerRead = await handler.invoke({ path: "/api/audience/inputs" });
  assert.equal(ownerRead.statusCode, 200, "the packaged API accepts the structured effort fixture");
  assert.deepEqual(inputData(ownerRead), owner);
  const history = apiData(await makeApiHarness(makeObjects()).invoke({ query: { language: "all" } }));
  const fetchFixture = async (url, options = {}) => {
    const path = new URL(String(url), audienceOrigin).pathname;
    if (path !== "/api/audience/inputs") return { ok: true, status: 200, json: async () => history };
    const input = options.method === "PUT" ? jsonRequest(JSON.parse(options.body), {
      etag: options.headers["If-Match"] ?? options.headers["if-match"]
    }) : { path };
    const response = await handler.invoke(input);
    return { ok: response.statusCode < 300, status: response.statusCode,
      headers: fetchHeaders({ etag: response.headers.etag }), json: async () => response.json() };
  };
  const page = makeDashboardPage({ locale: "en", responseBody: history, withEditor: true, fetchFixture });
  vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
  await untilEditorUpdates(() => page.inputRows.children.length === owner.observations.length,
    "multiple effort rows for the same activity cannot make the owner editor unavailable");

  const changed = structuredClone(owner);
  changed.forecast.effort[1].deliveryMinutes = 60;
  page.inputImport.value = JSON.stringify(changed);
  page.inputImport.dispatch("input");
  page.inputPreview.click();
  await new Promise((resolve) => setImmediate(resolve));
  page.inputApply.click();
  page.inputSave.click();
  await untilEditorUpdates(() => handler.putCalls.length === 1, "the edited delivery is saved through the packaged API");
  const stored = inputData(await handler.invoke({ path: "/api/audience/inputs" }));
  assert.deepEqual(stored.forecast.effort, changed.forecast.effort);
  assert.deepEqual(stored.observations, owner.observations);
});

test("a talk forecast charges preparation once and uses both planned delivery and travel times", async () => {
  const talkId = "two-deliveries";
  const deliveries = [`${talkId}/online`, `${talkId}/in-person`];
  const activity = (id, attributes) => ({ id, type: "talk", surface: "talks", language: "en", title: id, talkId, ...attributes });
  const activities = [
    activity("prepared-online", { deliveryId: deliveries[0], mode: "online", prepared: true }),
    activity("prepared-in-person", { deliveryId: deliveries[1], mode: "in-person", prepared: true }),
    activity("new-two-deliveries", { deliveryIds: deliveries, prepared: false }),
    activity("new-without-preparation", { deliveryId: deliveries[0], mode: "online", prepared: false })
  ];
  const prep = { deliveryId: null, preparationMinutes: 90, deliveryMinutes: null, travelMinutes: null };
  const online = { deliveryId: deliveries[0], preparationMinutes: null, deliveryMinutes: 45, travelMinutes: 0, mode: "online" };
  const inPerson = { deliveryId: deliveries[1], preparationMinutes: null, deliveryMinutes: 45, travelMinutes: 30, mode: "in-person" };
  const forActivity = (activityId, row) => ({ activityId, talkId, ...row });
  const owner = forecastInputs({ activities, effort: [
    forActivity("prepared-online", prep), forActivity("prepared-online", online), forActivity("prepared-in-person", inPerson),
    ...[prep, online, inPerson].map((row) => forActivity("new-two-deliveries", row)),
    forActivity("new-without-preparation", online)
  ] });
  const harness = makeApiHarness(makeObjects({ manualInputs: owner }));
  const result = forecastBody(await harness.invoke({ path: "/api/audience/forecast", query: {
    horizon: "30", language: "en", metric: "reach", surface: "talks", sort: "per-hour"
  } }));
  assert.deepEqual(activities.map(({ id }) => forecastRankingRow(result, id).effortHours), [0.75, 1.25, 3.5, null]);
  const editable = await harness.invoke({ path: "/api/audience/inputs" });
  const wrongTravel = structuredClone(owner);
  const row = wrongTravel.forecast.effort.find(({ activityId, deliveryId }) => activityId === "prepared-online" && deliveryId);
  delete row.mode;
  row.travelMinutes = 30;
  const invalid = await harness.invoke(jsonRequest(wrongTravel, { etag: editable.headers.etag }));
  assert.equal(invalid.statusCode, 400, "the activity's online mode applies even when the effort row omits mode");
});

test("one measured delivery remains a partial lower bound for two planned deliveries", async () => {
  const id = "two-talks-with-one-measured";
  const input = protectedInput14Fixture();
  const first = input.curated.talks.find(({ id }) => id === "synthetic-talk-1/synthetic-delivery-1");
  assert.ok(first);
  const second = { ...first, id: "synthetic-talk-1/second-delivery" };
  input.curated.talks.push(second);
  const owner = forecastInputs({ activities: [{ id, type: "talk", surface: "talks", title: "Both deliveries",
    language: first.language, talkId: "synthetic-talk-1", deliveryIds: [first.id, second.id] }], assumptions: [
    forecastAssumption({ activityId: id, kind: "traffic-rate", source: "talks", destination: "personal-site",
      value: 0.5, inputUnit: "attendances", outputUnit: "visits" })
  ] });
  const harness = makeApiHarness(makeObjects({ protectedInput: input, manualInputs: owner }));
  const result = forecastBody(await harness.invoke({ path: "/api/audience/forecast", query: {
    horizon: "30", language: first.language, metric: "reach", surface: "talks"
  } }));
  const { forecast } = forecastRow(result, id);
  assert.deepEqual(forecast.reach, { value: 37, status: "partial", unit: "attendances",
    basis: "owner-assumption", coverage: "complete", quantityStatus: "partial" });
  assert.equal(forecast.edges[0].value, 18.5);
  assert.equal(forecast.edges[0].status, "partial");
  assert.equal(forecastRankingRow(result, id).rank, null);
});

test("a custom tool improvement can be filtered and ranks only its assumed incremental impact", async () => {
  const id = "custom-tool-improvement";
  const surface = "my-tool";
  const destination = "my-tool-accounts";
  const activity = forecastActivity({ id, type: "tool-improvement", surface, language: "unassigned", title: "Tool improvement" });
  const assumption = (kind, fields) => forecastAssumption({ activityId: id, kind, ...fields });
  const owner = forecastInputs({ activities: [activity], assumptions: [
    assumption("baseline", { value: 200, unit: "visits" }),
    assumption("incremental-reach", { value: 20, unit: "visits" }),
    assumption("eligible-people", { destination, value: 4, unit: "people" }),
    assumption("conversion-rate", { destination, value: 0.25, inputUnit: "people", outputUnit: "accounts" })
  ], effort: [{ activityId: id, minutes: 120 }] });
  const harness = makeApiHarness(makeObjects({ protectedInput: protectedInput14Fixture() }));
  const read = await harness.invoke({ path: "/api/audience/inputs" });
  assertAcceptedWrite(await harness.invoke(jsonRequest(owner, { etag: read.headers.etag })), "the custom activity");
  const forecast = (query) => harness.invoke({ path: "/api/audience/forecast", query: {
    horizon: "30", language: "all", surface, sort: "per-hour", ...query
  } }).then(forecastBody);
  const reach = await forecast({ metric: "reach" });
  assert.deepEqual(reach.activities.map((row) => row.id), [id]);
  assert.equal(forecastRow(reach, id).baseline.value, 200);
  assert.equal(forecastRow(reach, id).forecast.reach.value, 20);
  assert.equal(forecastRankingRow(reach, id).perHour, 10);
  const growth = await forecast({ metric: "growth", destination });
  assert.equal(forecastRankingRow(growth, id).value, 1);

  const saved = await harness.invoke({ path: "/api/audience/inputs" });
  owner.forecast.assumptions = owner.forecast.assumptions.filter(({ kind }) => kind !== "incremental-reach");
  assertAcceptedWrite(await harness.invoke(jsonRequest(owner, { etag: saved.headers.etag })), "the independent current reference");
  assert.equal(forecastRankingRow(await forecast({ metric: "reach" }), id).rank, null);
});

test("a translation keeps a valid stable effort key before any automatic catalog snapshot is available", async () => {
  const id = "translation:simple-aws:en-es";
  const owner = forecastInputs({ activities: [], assumptions: [
    forecastAssumption({ activityId: id, kind: "baseline", value: 100, unit: "views" })
  ], effort: [{ activityId: id, minutes: 15 }] });
  const harness = makeApiHarness(makeObjects({ protectedInput: forecastProtectedInput([]), current: {} }));
  const initial = await harness.invoke({ path: "/api/audience/inputs" });
  assert.equal(Object.hasOwn(inputData(initial), "forecast"), false, "the owner starts with an unextended v1 document");
  assert.ok(initial.json().catalog.forecastActivities.some((activity) => activity.id === id),
    "the editor receives stable built-in choices independently of the owner document and current inventory");
  for (const language of ["en", "es"]) {
    assert.ok(initial.json().catalog.forecastActivities.some((activity) => activity.id === `article:personal-site:${language}`),
      `an original article on the personal site is a selectable ${language} activity`);
  }
  const saved = await harness.invoke(jsonRequest(owner, { etag: initial.headers.etag }));
  assertAcceptedWrite(saved, "the owner can plan a translation before the catalog has a matching article");
  assert.deepEqual(inputData(await harness.invoke({ path: "/api/audience/inputs" })), owner);
  const result = forecastBody(await harness.invoke({ path: "/api/audience/forecast", query: {
    horizon: "30", language: "es", metric: "reach", surface: "simple-aws", sort: "per-hour"
  } }));
  assert.equal(forecastRow(result, id).forecast.reach.value, 100);
  assert.equal(forecastRankingRow(result, id).effortHours, 0.25);
  assert.equal(forecastRankingRow(result, id).perHour, 400);
});

test("an annual piece uses thirteen local months and only excludes a day-specific gap when it intersects", async () => {
  const source = "donde-aprendo-aws";
  const ga4 = { propertyId: "424203315", hostname: "dondeaprendoaws.com", timeZone: "America/Buenos_Aires",
    recordedSince: "2025-06-01" };
  const history = requireFromTest("../infra/audience-history.cjs");
  const url = (slug) => `https://${ga4.hostname}/blog/${slug}/`;
  const input = forecastProtectedInput([
    { sourceId: source, language: "es", publishedAt: "2025-06-10", url: url("cohort-annual"), title: "Annual cohort" },
    { sourceId: source, language: "es", publishedAt: "2025-06-20", url: url("cohort-gap"), title: "Affected by coverage gap" }
  ]);
  input.schemaVersion = 15;
  input.audienceHistory = { [source]: { ga4 } };
  const prepared = makeObjects({ protectedInput: input });
  const date = new Date("2025-06-01T00:00:00.000Z");
  const years = [];
  for (let i = 0; i < 13; i += 1) {
    const startDate = date.toISOString().slice(0, 10);
    date.setUTCMonth(date.getUTCMonth() + 1);
    const endDate = new Date(date.getTime() - 86400000).toISOString().slice(0, 10);
    const month = startDate.slice(0, 7);
    const key = `audience/v1/history/${source}/${month}.json`;
    years.push(key);
    const rows = [];
    if (month === "2025-06") rows.push(trafficRow("2025-06-10", "es", "/blog/cohort-annual/", 10));
    if (month === "2026-06") rows.push(
      trafficRow("2026-06-09", "es", "/blog/cohort-annual", 20),
      trafficRow("2026-06-10", "es", "/blog/cohort-annual", 700),
      trafficRow("2026-06-09", "en", "/blog/cohort-annual", 500)
    );
    const report = { ...reportWithDates(startDate, endDate, rows),
      scopeId: history.ga4ScopeFingerprint(source, "traffic", ga4), timeZone: ga4.timeZone };
    if (month === "2026-06") Object.assign(report, {
      partialDays: ["2026-06-12"], qualifications: ["missing-host-coverage"]
    });
    prepared.objects.set(key, stored({ schemaVersion: 1, source, month, reports: { traffic: report } }));
  }
  function reportWithDates(startDate, endDate, rows) {
    return report({ startDate, endDate, rows, observedAt: now });
  }
  const harness = makeApiHarness(prepared);
  const result = forecastBody(await harness.invoke({ path: "/api/audience/forecast", query: {
    horizon: "365", language: "es", metric: "reach", surface: source
  } }));
  const { baseline } = forecastRow(result, `article:${source}:es`);
  assert.equal(baseline.value, 30);
  assert.equal(baseline.sampleSize, 1);
  assert.equal(baseline.evidence.samples[0].endDate, "2026-06-09");
  assert.ok(baseline.evidence.exclusions.some(({ contentId }) => contentId === url("cohort-gap")));
  for (const key of years) assert.equal(harness.getCalls.filter((call) => call.key === key).length, 1);
});

test("Robot mixed December history labels the partial day and full next day separately", async () => {
  const body = apiData(await makeApiHarness(makeObjects()).invoke({ query: { language: "all" } }));
  body.range = { start: "2026-12-07", end: "2026-12-08", language: "all" };
  body.sourceHistory = {
    "robot-runner": {
      traffic: {
        unit: "views", coverage: "partial", startDate: "2026-12-07", endDate: "2026-12-08", observedAt: now,
        rows: [
          trafficRow("2026-12-07", "es", "/es/", 18),
          trafficRow("2026-12-08", "es", "/es/", 1)
        ],
        receipts: [{
          status: "partial", reportStatus: "complete", startDate: "2026-12-07", endDate: "2026-12-08", observedAt: now,
          partialDays: ["2026-12-07"], qualifications: ["partial-day-overlap"]
        }]
      }
    }
  };
  const page = makeDashboardPage({ locale: "en", responseBody: body });
  vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
  await new Promise((resolve) => setImmediate(resolve));
  const rows = page.sourceHistory.descendants().filter((element) => element.tagName === "TR" && /^2026-12-/.test(element.children[0]?.textContent ?? ""));
  assert.deepEqual(rows.map((row) => row.children[3]?.textContent), ["Partial", "Complete"]);
  assert.match(page.sourceHistory.descendants().map((element) => element.textContent).join(" "), /Views from December 7, 2026/);

  const nextDay = { ...body, range: { start: "2026-12-08", end: "2026-12-08", language: "all" }, sourceHistory: {
    "robot-runner": { traffic: { ...body.sourceHistory["robot-runner"].traffic, rows: [body.sourceHistory["robot-runner"].traffic.rows[1]] } }
  } };
  const nextPage = makeDashboardPage({ locale: "en", responseBody: nextDay });
  vm.runInNewContext(readFileSync(uiPath, "utf8"), nextPage.context, { filename: uiPath.pathname });
  await new Promise((resolve) => setImmediate(resolve));
  assert.doesNotMatch(nextPage.sourceHistory.descendants().map((element) => element.textContent).join(" "), /Views from December 7, 2026/);
  assert.equal(nextPage.sourceHistory.descendants().find((element) => element.tagName === "TD" && element.textContent === "Complete")?.textContent, "Complete");

  const savedReport = nextDay.sourceHistory["robot-runner"].traffic;
  savedReport.receipts[0] = { ...savedReport.receipts[0], reportStatus: "partial", qualifications: ["sampled", "partial-day-overlap"] };
  const sampledPage = makeDashboardPage({ locale: "en", responseBody: nextDay });
  vm.runInNewContext(readFileSync(uiPath, "utf8"), sampledPage.context, { filename: uiPath.pathname });
  await new Promise((resolve) => setImmediate(resolve));
  const sampledRow = sampledPage.sourceHistory.descendants().find((element) => element.tagName === "TR" && element.children[0]?.textContent === "2026-12-08");
  assert.equal(sampledRow.children[3].textContent, "Partial", "report-wide sampling still applies outside the partial activation day");
});

/* Forecast ranking/order regressions.  The order of people assumptions is
 * deliberate input: an incremental contribution is valid only after the
 * preceding raw union and its overlap have been established. */

test("ordered people contributions rank only when the incremental row follows the known union", async () => {
  const id = "article:linkedin-articles:en";
  const row = (kind, fields) => forecastAssumption({ activityId: id, kind, ...fields });
  const baseline = row("baseline", { value: 200, unit: "views" });
  const sourceA = row("reach-people", { source: "linkedin-articles", value: 100, unit: "people" });
  const sourceB = row("reach-people", { source: "personal-site", value: 60, unit: "people" });
  const overlap = row("overlap", { source: "linkedin-articles", destination: "personal-site", value: 20, unit: "people" });
  const incremental = row("incremental-people", { source: "simple-aws", value: 30, unit: "people" });
  const fraction = row("new-fraction", { value: 0.5 });
  const prepared = makeObjects();
  const harness = makeApiHarness(prepared);
  const read = async (assumptions) => {
    prepared.objects.set(inputsKey, stored(forecastInputs({ activities: [], assumptions })));
    return forecastBody(await harness.invoke({ path: "/api/audience/forecast", query: {
      horizon: "30", language: "all", metric: "new-people", sort: "total"
    } }));
  };

  const valid = await read([baseline, sourceA, sourceB, incremental, overlap, fraction]);
  const validRow = forecastRow(valid, id);
  assert.equal(validRow.forecast.newPeople.reached.value, 170);
  assert.equal(validRow.forecast.newPeople.value, 85);
  assert.equal(forecastRankingRow(valid, id).rank, 1);
  assert.equal(forecastRankingRow(valid, id).effortHours, null, "a total rank does not invent saved effort");
  assert.deepEqual(validRow.forecast.newPeople.reached.contributions.map(({ order, source, kind }) => ({ order, source, kind })), [
    { order: 1, source: "linkedin-articles", kind: "reach-people" },
    { order: 2, source: "personal-site", kind: "reach-people" },
    { order: 3, source: "simple-aws", kind: "incremental-people" }
  ]);

  const underdetermined = await read([baseline, sourceA, incremental, sourceB, overlap, fraction]);
  const underdeterminedRow = forecastRow(underdetermined, id);
  assert.equal(underdeterminedRow.forecast.newPeople.value, null);
  assert.equal(underdeterminedRow.forecast.newPeople.reached.value, null);
  assert.equal(underdeterminedRow.forecast.newPeople.reached.context.reason, "incremental-before-union");
  assert.equal(forecastRankingRow(underdetermined, id).rank, null);
  assert.deepEqual(underdeterminedRow.forecast.newPeople.reached.contributions.map(({ order, source }) => ({ order, source })), [
    { order: 1, source: "linkedin-articles" },
    { order: 2, source: "simple-aws" },
    { order: 3, source: "personal-site" }
  ]);
});

test("repeated people sources remain readable but cannot fabricate a complete union or rank", async () => {
  const id = "article:linkedin-articles:en";
  const row = (kind, fields) => forecastAssumption({ activityId: id, kind, ...fields });
  const prepared = makeObjects();
  const harness = makeApiHarness(prepared);
  const read = async (assumptions) => {
    prepared.objects.set(inputsKey, stored(forecastInputs({ activities: [], assumptions })));
    const result = forecastBody(await harness.invoke({ path: "/api/audience/forecast", query: {
      horizon: "30", language: "all", metric: "new-people", sort: "total"
    } }));
    return { row: forecastRow(result, id), ranking: forecastRankingRow(result, id) };
  };
  const duplicateRaw = await read([
    row("baseline", { value: 200, unit: "views" }),
    row("reach-people", { source: "linkedin-articles", destination: "branch-one", value: 100, unit: "people" }),
    row("reach-people", { source: "linkedin-articles", destination: "branch-two", value: 100, unit: "people" }),
    row("new-fraction", { value: 0.5 })
  ]);
  assert.equal(duplicateRaw.row.forecast.newPeople.reached.value, null);
  assert.equal(duplicateRaw.row.forecast.newPeople.reached.context.reason, "repeated-source-contribution");
  assert.equal(duplicateRaw.row.forecast.newPeople.value, null);
  assert.equal(duplicateRaw.ranking.rank, null);
  assert.deepEqual(duplicateRaw.row.forecast.newPeople.reached.contributions.map(({ order, source, value }) => ({ order, source, value })), [
    { order: 1, source: "linkedin-articles", value: 100 },
    { order: 2, source: "linkedin-articles", value: 100 }
  ]);

  const duplicateIncremental = await read([
    row("baseline", { value: 200, unit: "views" }),
    row("reach-people", { source: "linkedin-articles", value: 100, unit: "people" }),
    row("incremental-people", { source: "simple-aws", destination: "branch-one", value: 30, unit: "people" }),
    row("incremental-people", { source: "simple-aws", destination: "branch-two", value: 30, unit: "people" }),
    row("new-fraction", { value: 0.5 })
  ]);
  assert.equal(duplicateIncremental.row.forecast.newPeople.reached.value, null);
  assert.equal(duplicateIncremental.row.forecast.newPeople.reached.context.reason, "repeated-source-contribution");
  assert.equal(duplicateIncremental.ranking.rank, null);
  assert.deepEqual(duplicateIncremental.row.forecast.newPeople.reached.contributions.map(({ source, value }) => ({ source, value })), [
    { source: "linkedin-articles", value: 100 },
    { source: "simple-aws", value: 30 },
    { source: "simple-aws", value: 30 }
  ]);
});

test("forecast branches retain automatic/manual rates, matched samples, units and missing reasons", () => {
  const forecast = requireFromTest("../infra/audience-forecast.cjs");
  const activity = { id: "branch-detail", type: "article", surface: "article-surface", language: "en", title: "Branch detail" };
  const baseline = {
    value: 100, status: "complete", unit: "views",
    evidence: { outboundRates: [{ destination: "destination", value: 0.2, inputUnit: "views", outputUnit: "clicks",
      sampleSize: 3, numerator: 20, denominator: 100, source: "ga4" }] }
  };
  const observed = { activityId: activity.id, horizon: 30, kind: "traffic-rate", source: "article-surface",
    destination: "destination", value: 0.2, inputUnit: "views", outputUnit: "clicks",
    basis: "observed-ga4", evidence: "matching cohort" };
  const query = { horizon: 30, language: "en", metric: "reach", sort: "total" };
  const automatic = forecast.calculateForecast({ query, activities: [activity], owner: { forecast: { assumptions: [] } },
    baselines: new Map([[activity.id, baseline]]), observedAssumptions: [observed] });
  const automaticEdge = automatic.activities[0].forecast.edges[0];
  assert.deepEqual({ rate: automaticEdge.rate, inputUnit: automaticEdge.inputUnit, outputUnit: automaticEdge.outputUnit,
    sampleSize: automaticEdge.sampleSize, denominator: automaticEdge.denominator, provenance: automaticEdge.provenance.kind },
  { rate: 0.2, inputUnit: "views", outputUnit: "clicks", sampleSize: 3, denominator: 100, provenance: "automatic" });

  const manual = forecast.calculateForecast({ query, activities: [activity], owner: { forecast: { assumptions: [{
    ...observed, value: 0.3, basis: "owner-assumption", evidence: "owner override"
  }] } }, baselines: new Map([[activity.id, baseline]]), observedAssumptions: [observed] });
  const manualEdge = manual.activities[0].forecast.edges[0];
  assert.equal(manualEdge.basis, "owner-assumption");
  assert.equal(manualEdge.rate, 0.3);
  assert.equal(manualEdge.provenance.kind, "manual");
  assert.equal(manualEdge.measuredRate.value, 0.2);
  assert.equal(manualEdge.sampleSize, 3);

  const downstreamBaseline = {
    value: 100, status: "complete", unit: "views",
    evidence: { outboundRates: [{ destination: "destination", value: 0.2, inputUnit: "views", outputUnit: "views",
      sampleSize: 7, numerator: 21, denominator: 100, source: "ga4" }] }
  };
  const downstream = forecast.calculateForecast({ query, activities: [activity], owner: { forecast: { assumptions: [
    { activityId: activity.id, horizon: 30, kind: "traffic-rate", source: "article-surface", destination: "intermediate",
      value: 0.5, inputUnit: "views", outputUnit: "views", basis: "owner-assumption", evidence: "upstream manual" },
    { activityId: activity.id, horizon: 30, kind: "traffic-rate", source: "intermediate", destination: "destination",
      value: 0.4, inputUnit: "views", outputUnit: "views", basis: "owner-assumption", evidence: "downstream manual" }
  ] } }, baselines: new Map([[activity.id, downstreamBaseline]]) });
  const downstreamEdge = downstream.activities[0].forecast.edges.find(({ source, destination }) =>
    source === "intermediate" && destination === "destination");
  assert.equal(downstreamEdge.rate, 0.4);
  assert.equal(downstreamEdge.provenance.kind, "manual");
  assert.equal(downstreamEdge.provenance.evidence, "downstream manual");
  assert.equal(Object.hasOwn(downstreamEdge, "measuredRate"), false,
    "a manual intermediate branch cannot inherit the root activity cohort");
  assert.equal(downstreamEdge.sampleSize, null);
  assert.equal(downstreamEdge.denominator, null);

  const missing = forecast.calculateForecast({ query, activities: [activity], owner: { forecast: { assumptions: [{
    ...observed, value: undefined, basis: "owner-assumption"
  }] } }, baselines: new Map([[activity.id, baseline]]), observedAssumptions: [observed] });
  const missingEdge = missing.activities[0].forecast.edges[0];
  assert.equal(missingEdge.value, null);
  assert.equal(missingEdge.reason, "missing-rate");
  assert.equal(missingEdge.measuredRate.value, 0.2);
});

test("forecast traffic-rate identity replaces an observed edge when the owner keeps an optional generic unit", () => {
  const forecast = requireFromTest("../infra/audience-forecast.cjs");
  const activity = { id: "branch-unit-identity", type: "article", surface: "article-surface", language: "en", title: "Branch unit identity" };
  const observed = { activityId: activity.id, horizon: 30, kind: "traffic-rate", source: "article-surface",
    destination: "destination", value: 0.1, inputUnit: "views", outputUnit: "clicks",
    basis: "observed-ga4", evidence: "matching cohort" };
  const owner = { forecast: { assumptions: [
    { ...observed, value: 0.2, unit: "views", basis: "owner-assumption", evidence: "owner override" },
    { activityId: activity.id, horizon: 30, kind: "traffic-rate", source: "destination", destination: "downstream",
      value: 1, inputUnit: "clicks", outputUnit: "clicks", basis: "owner-assumption", evidence: "downstream" }
  ] } };
  const result = forecast.calculateForecast({
    query: { horizon: 30, language: "en", metric: "reach", sort: "total" },
    activities: [activity], owner, baselines: new Map([[activity.id, { value: 100, status: "complete", unit: "views",
      evidence: { outboundRates: [{ destination: "destination", value: 0.1, inputUnit: "views", outputUnit: "clicks",
        sampleSize: 3, numerator: 10, denominator: 100, source: "ga4" }] } }]]),
    observedAssumptions: [observed]
  });
  const edges = result.activities[0].forecast.edges;
  const primary = edges.filter(({ source, destination }) => source === "article-surface" && destination === "destination");
  assert.equal(primary.length, 1, "the optional generic unit does not create a second semantic edge");
  assert.equal(primary[0].value, 20, "the owner rate replaces the automatic rate for 100 views");
  assert.equal(primary[0].rate, 0.2);
  assert.equal(primary[0].provenance.kind, "manual");
  assert.equal(primary[0].measuredRate.value, 0.1, "the replaced edge keeps measured context");
  assert.equal(edges.find(({ source, destination }) => source === "destination" && destination === "downstream")?.value, 20,
    "the single replaced branch feeds downstream traffic once");

  const legacyWithoutUnit = { ...owner.forecast.assumptions[0] };
  delete legacyWithoutUnit.unit;
  const legacyOwner = { forecast: { assumptions: [
    { ...owner.forecast.assumptions[0], value: 0.15 }, legacyWithoutUnit,
    owner.forecast.assumptions[1]
  ] } };
  assert.doesNotThrow(() => forecast.forecastDocument({ activities: [activity], assumptions: legacyOwner.forecast.assumptions, effort: [] }),
    "a previously saved traffic-rate variant remains readable");
  const legacyEdges = forecast.calculateForecast({
    query: { horizon: 30, language: "en", metric: "reach", sort: "total" },
    activities: [activity], owner: legacyOwner,
    baselines: new Map([[activity.id, { value: 100, status: "complete", unit: "views",
      evidence: { outboundRates: [{ destination: "destination", value: 0.1, inputUnit: "views", outputUnit: "clicks",
        sampleSize: 3, numerator: 10, denominator: 100, source: "ga4" }] } }]]),
    observedAssumptions: [observed]
  }).activities[0].forecast.edges;
  const legacyPrimary = legacyEdges.filter(({ source, destination }) => source === "article-surface" && destination === "destination");
  assert.equal(legacyPrimary.length, 1, "legacy unit variants do not create double branches");
  assert.equal(legacyPrimary[0].rate, 0.2, "the later saved variant has explicit document-order precedence");
  assert.equal(legacyEdges.find(({ source, destination }) => source === "destination" && destination === "downstream")?.value, 20,
    "the selected legacy variant feeds downstream traffic once");
});

test("forecast traffic-rate imports replace the semantic edge while preserving the optional generic unit", async () => {
  const activity = { id: "import-unit-identity", type: "article", surface: "article-surface", language: "en", title: "Import unit identity" };
  const base = {
    schemaVersion: 1, observations: [],
    publicSelection: { builderArticleViews: null, talkAttendance: [], recordingViews: [] }, effort: [],
    forecast: { activities: [activity], assumptions: [{ activityId: activity.id, horizon: 30, kind: "traffic-rate",
      source: "article-surface", destination: "destination", value: 0.1, inputUnit: "views", outputUnit: "clicks" }], effort: [] }
  };
  const imported = structuredClone(base);
  imported.forecast.assumptions = [
    { ...imported.forecast.assumptions[0], value: 0.15 },
    { ...imported.forecast.assumptions[0], value: 0.2, unit: "views" }
  ];
  let saved = base;
  const page = makeDashboardPage({ withEditor: true, responseBody: { range: {}, graph: { nodes: [], edges: [] } },
    fetchFixture: async (url, options = {}) => {
      const path = new URL(String(url), audienceOrigin).pathname;
      if (path === "/api/audience/inputs") {
        if ((options.method || "GET") === "PUT") {
          saved = JSON.parse(options.body);
          return { ok: true, status: 200, headers: fetchHeaders({ etag: '"unit-identity-2"' }),
            json: async () => ({ input: saved, etag: '"unit-identity-2"', catalog: { forecastActivities: [activity] } }) };
        }
        return { ok: true, status: 200, headers: fetchHeaders({ etag: '"unit-identity-1"' }),
          json: async () => ({ input: base, etag: '"unit-identity-1"', catalog: { forecastActivities: [activity] } }) };
      }
      return { ok: true, status: 200, headers: fetchHeaders(), json: async () => ({ range: {}, graph: { nodes: [], edges: [] } }) };
    }
  });
  vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
  await untilEditorUpdates(() => /loaded|cargad/i.test(page.inputStatus.textContent), "the saved forecast input loaded");
  const genericUnitFields = page.editor.descendants().filter((element) =>
    element.tagName === "LABEL" && element.children[0]?.textContent === "Unit");
  assert.equal(genericUnitFields.length, 0, "traffic-rate exposes input/output units without the meaningless generic unit field");
  page.inputImport.value = JSON.stringify(imported);
  page.inputImport.dispatch("input");
  page.inputPreview.click();
  assert.doesNotMatch(page.inputStatus.textContent, /duplic|duplicate/i,
    "the optional generic unit does not make a replacement import a duplicate");
  page.inputApply.click();
  await new Promise((resolve) => setImmediate(resolve));
  const appliedGenericUnitFields = page.editor.descendants().filter((element) =>
    element.tagName === "LABEL" && element.children[0]?.textContent === "Unit");
  assert.equal(appliedGenericUnitFields.length, 0, "imported legacy unit stays hidden in the traffic-rate form");
  page.inputSave.click();
  await untilEditorUpdates(() => page.fetchCalls.some(({ options }) => options.method === "PUT"),
    "the semantic replacement reaches the owner save");
  assert.equal(saved.forecast.assumptions.length, 1, "the replacement remains one editable forecast edge");
  assert.equal(saved.forecast.assumptions[0].value, 0.2);
  assert.equal(saved.forecast.assumptions[0].unit, "views", "the optional generic unit survives the import and save");
});

test("forecast graph keeps branch provenance and rate evidence visible after projection", async () => {
  const response = forecastUiFixture({ v5: false });
  response.activities[0].forecast.edges[0] = {
    source: "simple-aws", destination: "personal-site", value: 20, status: "complete", unit: "sessions",
    inputUnit: "views", outputUnit: "sessions", basis: "observed-ga4", rate: 0.1, rateStatus: "complete",
    provenance: { kind: "automatic", source: "ga4", evidence: "matching cohort" }, sampleSize: 4, denominator: 200, numerator: 20
  };
  const page = makeDashboardPage({ locale: "en", responseBody: response, fetchFixture: async (url) => {
    if (new URL(String(url), audienceOrigin).pathname === "/api/audience/forecast") {
      return { ok: true, status: 200, headers: fetchHeaders(), json: async () => response };
    }
    return { ok: true, status: 200, headers: fetchHeaders(), json: async () => response };
  } });
  vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
  page.forecastMode.value = "comparison";
  page.forecastMode.dispatch("change");
  await untilEditorUpdates(() => page.forecastRows.children.length > 0 && page.graph.children.some((element) => element.__audienceGenerated),
    "the forecast branch graph rendered");
  const forecastEdge = page.graph.descendants().find((element) => element.__audienceGenerated && element.getAttribute("data-audience-edge") !== null);
  assert.ok(forecastEdge, "the projected branch is an interactive graph edge");
  forecastEdge.click();
  const detailText = page.detail.textContent;
  assert.match(detailText, /Automatic|automatic/);
  assert.match(detailText, /4/);
  assert.match(detailText, /200/);
  assert.match(detailText, /matching cohort/);
  assert.doesNotMatch(detailText, /owner-assumption/, "automatic branches are not relabeled as manual internals");
});

test("conditional rate status and provenance stay visible across forecast surfaces in both locales", async () => {
  const forecast = requireFromTest("../infra/audience-forecast.cjs");
  const query = { horizon: 30, language: "en", metric: "reach", sort: "total" };
  const versions = { configRevision: "c".repeat(40), dataRevision: 12, calculationVersion: CALCULATION_VERSION };
  const strictRate = { destination: "destination", value: 0.1, status: "complete", basis: "strict", source: "ga4",
    inputUnit: "views", outputUnit: "clicks", sampleSize: 2, numerator: 10, denominator: 100 };
  const conditionalRate = { ...strictRate, status: "estimated", basis: "conditional" };
  const makeActivity = (id, title, baselineStatus = "complete", rate = conditionalRate) => ({ id, type: "article", surface: "simple-aws", language: "en", title,
    baseline: { value: 100, status: baselineStatus, unit: "views", evidence: { outboundRates: [rate] } } });
  const motorResult = (activity, { owner = false, includeObserved = true, strict = false } = {}) => {
    const observed = { activityId: activity.id, horizon: 30, kind: "traffic-rate", source: "simple-aws",
      destination: "destination", value: 0.1, inputUnit: "views", outputUnit: "clicks", basis: "observed-ga4", evidence: "matching cohort",
      status: strict ? "complete" : "estimated" };
    const ownerRow = { ...observed, value: 0.2, basis: "owner-assumption", evidence: "configured replacement" };
    delete ownerRow.status;
    const calculate = (observedRows) => forecast.calculateForecast({ query, activities: [activity], owner: { forecast: { assumptions: owner ? [ownerRow] : [] } },
      baselines: new Map([[activity.id, activity.baseline]]), observedAssumptions: observedRows });
    let result;
    try {
      result = calculate(includeObserved ? [observed] : []);
    } catch (error) {
      if (error?.code !== "FORECAST_ASSUMPTION_INVALID" || !includeObserved) throw error;
      delete observed.status;
      result = calculate([observed]);
    }
    return result.activities[0];
  };

  const strictEmpty = makeActivity("article-strict-empty", "Strict empty");
  const strictEmptyResult = motorResult(strictEmpty, { includeObserved: false });
  strictEmptyResult.baseline.evidence.outboundRates = [];
  const estimated = motorResult(makeActivity("article-estimated", "Estimated conditional"));
  const rootEstimated = motorResult(makeActivity("article-root-estimated", "Strict rate with estimated root", "estimated", strictRate), { strict: true });
  const partial = motorResult(makeActivity("article-partial", "Partial conditional", "partial"));
  const manual = motorResult(makeActivity("article-manual", "Configured replacement"), { owner: true });

  const activities = [strictEmptyResult, estimated, rootEstimated, partial, manual];
  const ranking = activities.map((activity, index) => ({ id: activity.id, value: activity.forecast.reach.value,
    status: activity.forecast.reach.status, rank: index + 1, effortHours: 1, perHour: activity.forecast.reach.value }));
  const response = toV5ForecastResponse({ versions, query: { ...query, articleBasis: "estimated" }, activities, ranking,
    rankings: { total: ranking, "per-hour": ranking } });

  for (const locale of ["en", "es"]) {
    const page = makeDashboardPage({ locale, responseBody: { graph: { nodes: [], edges: [] } }, fetchFixture: async (url) => {
      const path = new URL(String(url), audienceOrigin).pathname;
      return path === "/api/audience/forecast"
        ? { ok: true, status: 200, headers: fetchHeaders(), json: async () => response }
        : { ok: true, status: 200, headers: fetchHeaders(), json: async () => ({ graph: { nodes: [], edges: [] } }) };
    } });
    page.root.setAttribute("data-audience-read-only", "");
    vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
    page.forecastMode.value = "comparison";
    page.forecastMode.dispatch("change");
    await untilEditorUpdates(() => forecastRowFor(page, "article-estimated"), `${locale} conditional forecast rows rendered`);
    const rowStatus = (id) => forecastRowFor(page, id).descendants()
      .find((element) => element.getAttribute("class") === "forecast-row-status")?.textContent || "";
    assert.match(rowStatus("article-estimated"), /Complete|Completa/);
    assert.match(rowStatus("article-partial"), /Partial|Parcial/);
    assert.match(rowStatus("article-root-estimated"), /Estimated|Estimado/);

    const select = async (id) => {
      forecastRowFor(page, id).descendants().find((element) => element.tagName === "BUTTON").click();
      await untilEditorUpdates(() => forecastText(page.forecastSelection).includes(id === "article-strict-empty" ? "Strict empty" :
        activities.find((activity) => activity.id === id).title), `${locale} selected ${id}`);
      return forecastText(page.forecastSelection);
    };
    const estimatedText = await select("article-estimated");
    assert.match(estimatedText, /Rate status: Estimated|Estado de la tasa: Estimado/);
    assert.match(estimatedText, /Basis: Estimated|Base: Estimado/);
    assert.match(estimatedText, /Automatic|Autom.tica/);
    assert.match(estimatedText, /10 clicks|10 clics/);
    const estimatedGraphEdge = page.graph.descendants().find((element) => element.__audienceGenerated && element.getAttribute("data-audience-edge") !== null);
    assert.ok(estimatedGraphEdge, `${locale} renders the estimated branch in the graph`);
    assert.match(`${estimatedGraphEdge.textContent} ${estimatedGraphEdge.getAttribute("aria-label") || ""}`, /Estimated|Estimado/);
    estimatedGraphEdge.click();
    assert.match(page.detail.textContent, /Rate status: Estimated|Estado de la tasa: Estimado/);
    const rootEstimatedText = await select("article-root-estimated");
    assert.match(rootEstimatedText, /Estimated|Estimado/);
    assert.match(rootEstimatedText, /Rate status: Complete|Estado de la tasa: Completa/);
    assert.match(rootEstimatedText, /Strict measured sample|Muestra medida estricta/);
    const partialText = await select("article-partial");
    assert.match(partialText, /Partial|Parcial/);
    assert.match(partialText, /Rate status: Estimated|Estado de la tasa: Estimado/);
    assert.match(partialText, /Basis: Estimated|Base: Estimado/);
    const partialGraphEdge = page.graph.descendants().find((element) => element.__audienceGenerated && element.getAttribute("data-audience-edge") !== null);
    assert.ok(partialGraphEdge, `${locale} renders the partial branch in the graph`);
    const partialGraphText = `${partialGraphEdge.textContent} ${partialGraphEdge.getAttribute("aria-label") || ""}`;
    assert.match(partialGraphText, /Partial|Parcial/);
    assert.match(partialGraphText, /Estimated|Estimado/);
    const manualText = await select("article-manual");
    assert.match(manualText, /Manual assumption|Supuesto manual/);
    assert.match(manualText, /Configured|Configurada|Manual assumption|Supuesto manual/);
    assert.match(manualText, /Rate status: Complete|Estado de la tasa: Completa/);
    assert.match(manualText, /Automatic reference|Referencia autom.tica/);
    assert.match(manualText, /20/);
    assert.match(manualText, /0[,.]1/);
    assert.match(manualText, /Matched denominator: 100 views|Denominador coincidente: 100 vistas/);
    assert.match(manualText, /numerator: 10 (?:clicks|clics)|numerador: 10 clics/);
    assert.match(manualText, /Automatic reference: 0[,.]1.*Estimated|Referencia autom.tica: 0[,.]1.*Estimado/);
    const strictText = await select("article-strict-empty");
    assert.doesNotMatch(strictText, /Rate status|Estado de la tasa/);
    assert.ok(page.fetchCalls.every(({ options }) => (options.method ?? "GET") === "GET"), `${locale} remains read-only`);
  }
});

test("selected estimated article basis preserves strict admitted evidence across ranking and detail pages", async () => {
  const versions = { configRevision: "c".repeat(40), dataRevision: 21, calculationVersion: CALCULATION_VERSION };
  const query = { horizon: 30, language: "en", metric: "reach", sort: "total", articleBasis: "estimated" };
  const id = "article:strict-under-estimated:en";
  const cursor = "strict-evidence-next-cursor-abcdefghijklmnopqrstuvwxyz";
  const sample = (contentId) => ({ contentId, publicationId: contentId, value: 11, unit: "views",
    startDate: "2026-01-01", endDate: "2026-01-30", source: "ga4" });
  const activity = (samples, pageNumber, nextCursor) => ({ id, type: "article", surface: "simple-aws", language: "en",
    title: "Strict article under estimate", articleBasis: "estimated",
    baseline: { value: 11, status: "complete", unit: "views", sampleSize: 2,
      evidence: { articleBasis: "estimated", basis: "strict", sum: 22, mean: 11, median: 11, zeros: 0,
        samples, exclusions: [], evidencePage: { page: pageNumber, limit: 100,
          samples: { total: 2, nextPage: nextCursor ? 2 : null, ...(nextCursor ? { nextCursor } : {}) },
          exclusions: { total: 0, nextPage: null } } } },
    forecast: { reach: { value: 11, status: "complete", unit: "views" }, edges: [], growth: {} } });
  const ranking = (value = 11) => ({ id, value, unit: "views", status: "complete", rank: 1,
    effortHours: 1, perHour: value });
  const summary = toV5ForecastResponse({ versions, query, activities: [activity([sample("strict-a")], 1, cursor)],
    ranking: [ranking()], rankings: { total: [ranking()], "per-hour": [ranking(11)] } });
  const detail = toV5ForecastResponse({ versions, query: { ...query, activityId: id, evidenceCursor: cursor },
    activities: [activity([sample("strict-b")], 2, null)], ranking: [ranking()],
    rankings: { total: [ranking()], "per-hour": [ranking(11)] } });

  for (const locale of ["en", "es"]) {
    const forecastRequests = [];
    const page = makeDashboardPage({ locale, responseBody: { graph: { nodes: [], edges: [] } }, fetchFixture: async (url) => {
      const parsed = new URL(String(url), audienceOrigin);
      if (parsed.pathname !== "/api/audience/forecast") return { ok: true, status: 200, headers: fetchHeaders(),
        json: async () => ({ graph: { nodes: [], edges: [] } }) };
      forecastRequests.push(parsed);
      return { ok: true, status: 200, headers: fetchHeaders(), json: async () =>
        (parsed.searchParams.has("evidenceCursor") ? detail : summary) };
    } });
    page.root.setAttribute("data-audience-read-only", "");
    const basis = page.forecast.appendChild(new Element({ tagName: "select", value: "estimated", ownerDocument: page.context.document,
      dataset: { audienceArticleBasis: "" } }));
    vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
    page.forecastMode.value = "comparison";
    page.forecastMode.dispatch("change");
    await untilEditorUpdates(() => forecastRowFor(page, id), `${locale} strict evidence ranking rendered`);
    assert.equal(forecastRequests.length, 1);
    const row = forecastRowFor(page, id);
    assert.equal(basis.value, "estimated", `${locale} keeps the selected scenario estimated`);
    assert.equal(row.getAttribute("data-article-basis"), "estimated", `${locale} keeps the row scenario estimated`);
    assert.match(forecastText(row), /Strict measured sample|Muestra medida estricta/);
    assert.match(forecastText(row), /Complete|Completa/);
    assert.doesNotMatch(forecastText(row), /Historical estimate|Estimaci.n hist.rica/);

    row.descendants().find((element) => element.tagName === "BUTTON").click();
    await untilEditorUpdates(() => /Strict article under estimate/.test(forecastText(page.forecastSelection)),
      `${locale} strict evidence selection rendered`);
    let selectedText = forecastText(page.forecastSelection);
    assert.match(selectedText, /Strict measured sample|Muestra medida estricta/);
    assert.match(selectedText, /Complete|Completa/);
    assert.match(selectedText, /22/);
    assert.doesNotMatch(selectedText, /Historical estimate|Estimaci.n hist.rica/);
    assert.ok(page.forecastSelection.descendants().some((element) => element.dataset.audienceForecastEvidenceMore !== undefined),
      `${locale} exposes the strict evidence continuation`);

    page.forecastSort.value = "per-hour";
    page.forecastSort.dispatch("change");
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(forecastRequests.length, 1, `${locale} reuses the summary when only ranking order changes`);
    assert.equal(forecastRowFor(page, id).getAttribute("data-article-basis"), "estimated");
    selectedText = forecastText(page.forecastSelection);
    assert.match(selectedText, /Strict measured sample|Muestra medida estricta/);
    assert.match(selectedText, /Complete|Completa/);

    page.forecastSelection.descendants().find((element) => element.dataset.audienceForecastEvidenceMore !== undefined).click();
    await untilEditorUpdates(() => forecastRequests.length === 2, `${locale} requests the strict evidence continuation`);
    const continuation = forecastRequests.at(-1).searchParams;
    assert.equal(continuation.get("activityId"), id);
    assert.equal(continuation.get("articleBasis"), "estimated");
    assert.equal(continuation.get("evidenceCursor"), cursor);
    assert.equal(continuation.get("evidenceLimit"), "100");
    await untilEditorUpdates(() => /strict-b/.test(forecastText(page.forecastSelection)),
      `${locale} appends the strict evidence continuation`);
    selectedText = forecastText(page.forecastSelection);
    assert.match(selectedText, /Strict measured sample|Muestra medida estricta/);
    assert.match(selectedText, /Complete|Completa/);
    assert.doesNotMatch(selectedText, /Historical estimate|Estimaci.n hist.rica/);
    assert.equal(forecastRowFor(page, id).getAttribute("data-article-basis"), "estimated");
    assert.ok(page.fetchCalls.every(({ options }) => (options.method ?? "GET") === "GET"), `${locale} remains read-only`);
  }
});

const identityArticleUrl = phase5LinkedInArticleUrl;

function identityRow({
  id,
  source = "ga4:identity-v1",
  value = 10,
  contentId = identityArticleUrl,
  measure = "article-views",
  timeZone = "UTC",
  observedAt = now,
  startDate = "2026-11-01",
  endDate = "2026-11-28"
} = {}) {
  return contentPerformanceRow({
    id, sourceId: "linkedin-articles", contentId, measure, value, timeZone,
    observedAt, startDate, endDate, source, evidence: "Identity regression fixture"
  });
}

function identityDocument(rows) {
  return {
    schemaVersion: 1,
    observations: rows,
    publicSelection: {
      builderArticleViews: null,
      talkAttendance: [],
      recordingViews: [],
      contentPerformance: rows.filter(({ measure }) => measure === "article-views").map(({ id }) => id)
    },
    effort: []
  };
}

function identityManualDocument(rows, base = manualInputsFixture()) {
  return {
    ...base,
    observations: [...base.observations, ...rows],
    publicSelection: {
      ...base.publicSelection,
      contentPerformance: rows.filter(({ measure }) => measure === "article-views").map(({ id }) => id)
    }
  };
}

test("content-performance identity includes source definitions and replaces the same fact", () => {
  const first = identityRow({ id: "identity-ga4", source: "ga4:property-1:pageviews-v1" });
  const second = identityRow({ id: "identity-native", source: "linkedin:native-article-views-v1", value: 18 });
  assert.doesNotThrow(() => validateOwnerInputs(identityDocument([first, second]), phase5ProtectedInputFixture(), now));

  const correction = identityRow({ id: "identity-correction", source: first.source, value: 4 });
  assert.doesNotThrow(() => validateOwnerInputs(identityDocument([correction]), phase5ProtectedInputFixture(), now));
  assert.throws(() => validateOwnerInputs(identityDocument([
    first, identityRow({ id: "identity-copy", source: first.source, value: 11 })
  ]), phase5ProtectedInputFixture(), now), /OBSERVATION_DUPLICATE/);
});

test("content-performance interval closure uses the observed calendar day in its report zone", () => {
  const cordoba = identityRow({ id: "identity-cordoba", source: "ga4:cordoba-v1",
    timeZone: "America/Argentina/Cordoba", observedAt: "2026-11-28T01:00:00.000Z" });
  const sydney = identityRow({ id: "identity-sydney", source: "ga4:sydney-v1",
    timeZone: "Australia/Sydney", observedAt: "2026-11-27T23:00:00.000Z" });
  assert.throws(() => validateOwnerInputs(identityDocument([cordoba]), phase5ProtectedInputFixture(), now), /CONTENT_PERFORMANCE_INVALID/);
  assert.doesNotThrow(() => validateOwnerInputs(identityDocument([sydney]), phase5ProtectedInputFixture(), now));
  assert.doesNotThrow(() => validateOwnerInputs(identityDocument([cordoba]), { allowHistorical: true }, now));
  assert.throws(() => validateOwnerInputs(identityDocument([identityRow({ id: "identity-invalid-legacy",
    source: "ga4:sydney-invalid-v1", timeZone: "Australia/Sydney", observedAt: "2026-11-27T01:00:00.000Z" })]),
  { allowHistorical: true }, now), /CONTENT_PERFORMANCE_INVALID/);
});

test("shared content observation date helpers use the report zone for interval and snapshot eligibility", () => {
  const cordoba = identityRow({ id: "identity-helper-cordoba", source: "ga4:helper-cordoba-v1",
    timeZone: "America/Argentina/Cordoba", observedAt: "2026-11-28T01:00:00.000Z" });
  const sydney = identityRow({ id: "identity-helper-sydney", source: "ga4:helper-sydney-v1",
    timeZone: "Australia/Sydney", observedAt: "2026-11-27T23:00:00.000Z" });
  assert.equal(contentObservationCalendarDate(cordoba), "2026-11-27");
  assert.equal(contentObservationCalendarDate(sydney), "2026-11-28");
  assert.equal(contentObservationDateCompatible(cordoba), false);
  assert.equal(contentObservationDateCompatible(sydney), true);
  assert.equal(contentObservationDateCompatible(identityRow({ id: "identity-helper-snapshot", measure: "post-impressions",
    contentId: "urn:li:share:identity", startDate: null, endDate: null,
    timeZone: "America/Argentina/Cordoba", observedAt: "2026-11-28T01:00:00.000Z" })), true);
});

test("actual owner saves keep distinct definitions and replace a lower correction", async () => {
  const base = manualInputsFixture();
  const harness = makeApiHarness(makeObjects({ protectedInput: phase5ProtectedInputFixture(), manualInputs: base }));
  const initial = await harness.invoke({ method: "GET", path: "/api/audience/inputs" });
  const first = identityRow({ id: "identity-api-ga4", source: "ga4:property-1:pageviews-v1" });
  const second = identityRow({ id: "identity-api-native", source: "linkedin:native-article-views-v1", value: 18 });
  const next = identityManualDocument([first, second], base);
  const saved = await harness.invoke(jsonRequest(next, { etag: initial.headers.etag }));
  assertAcceptedWrite(saved, "distinct source definitions");
  const reread = await harness.invoke({ method: "GET", path: "/api/audience/inputs" });
  assert.equal(inputData(reread).observations.filter(({ metric }) => metric === "content-performance").length, 2);

  const correction = structuredClone(next);
  correction.observations.find(({ id }) => id === first.id).value = 4;
  const corrected = await harness.invoke(jsonRequest(correction, { etag: reread.headers.etag }));
  assertAcceptedWrite(corrected, "same-definition correction");
  const correctedRead = await harness.invoke({ method: "GET", path: "/api/audience/inputs" });
  const rows = inputData(correctedRead).observations.filter(({ metric }) => metric === "content-performance");
  assert.deepEqual(rows.map(({ id, source, value }) => ({ id, source, value })), [
    { id: first.id, source: first.source, value: 4 },
    { id: second.id, source: second.source, value: 18 }
  ]);
  assert.deepEqual(inputData(correctedRead).publicSelection.contentPerformance, [first.id, second.id]);
});

test("legacy UTC-valid content rows remain readable and unchanged on unrelated saves", async () => {
  const base = manualInputsFixture();
  const legacyArticle = identityRow({ id: "identity-legacy-article", source: "ga4:legacy-v1",
    timeZone: "America/Argentina/Cordoba", observedAt: "2026-11-28T01:00:00.000Z" });
  const legacySnapshot = identityRow({ id: "identity-legacy-snapshot", source: "linkedin:native-v1",
    contentId: "urn:li:share:legacy", measure: "post-impressions", timeZone: "America/Argentina/Cordoba",
    observedAt: "2026-11-28T01:00:00.000Z", value: 20 });
  const document = identityManualDocument([legacyArticle, legacySnapshot], base);
  const harness = makeApiHarness(makeObjects({ protectedInput: phase5ProtectedInputFixture(), manualInputs: document }));
  const read = await harness.invoke({ method: "GET", path: "/api/audience/inputs" });
  assert.equal(read.statusCode, 200);
  const preserved = await harness.invoke(jsonRequest(document, { etag: read.headers.etag }));
  assertAcceptedWrite(preserved, "unchanged legacy rows");

  const changed = structuredClone(document);
  changed.observations.find(({ id }) => id === legacyArticle.id).value = 4;
  const rejected = await harness.invoke(jsonRequest(changed, { etag: preserved.headers.etag }));
  assert.equal(rejected.statusCode, 400, "a changed legacy row must be corrected before saving");
  const after = await harness.invoke({ method: "GET", path: "/api/audience/inputs" });
  assert.equal(inputData(after).observations.find(({ id }) => id === legacyArticle.id).value, 10);
});

test("browser import/upsert distinguishes definitions and remaps a correction selection", async () => {
  const first = identityRow({ id: "identity-browser-ga4", source: "ga4:property-1:pageviews-v1" });
  const initial = identityDocument([first]);
  let saved = initial;
  let etag = '"identity-browser-1"';
  const page = makeDashboardPage({ withEditor: true, responseBody: { range: {}, graph: { nodes: [], edges: [] } },
    fetchFixture: async (url, options = {}) => {
      if (new URL(String(url), audienceOrigin).pathname === "/api/audience/inputs") {
        if (options.method === "PUT") { saved = JSON.parse(options.body); etag = '"identity-browser-2"'; }
        return { ok: true, status: 200, headers: fetchHeaders({ etag }), json: async () => ({ input: saved, etag, catalog: {} }) };
      }
      return { ok: true, status: 200, headers: fetchHeaders(), json: async () => ({ range: {}, graph: { nodes: [], edges: [] } }) };
    }
  });
  vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
  await untilEditorUpdates(() => /loaded|cargad/i.test(page.inputStatus.textContent), "the identity editor loaded");
  const correction = identityRow({ id: "identity-browser-correction", source: first.source, value: 4 });
  const second = identityRow({ id: "identity-browser-native", source: "linkedin:native-article-views-v1", value: 18 });
  const imported = identityDocument([correction, second]);
  page.inputImport.value = JSON.stringify(imported);
  page.inputImport.dispatch("input");
  page.inputPreview.click();
  await untilEditorUpdates(() => !/duplic|duplicate/i.test(page.inputStatus.textContent), "the distinct definitions previewed");
  page.inputApply.click();
  page.inputSave.click();
  await untilEditorUpdates(() => page.fetchCalls.some(({ options }) => options.method === "PUT"), "the merged identity document saved");
  assert.deepEqual(saved.observations.map(({ id, source, value }) => ({ id, source, value })), [
    { id: first.id, source: first.source, value: 4 },
    { id: second.id, source: second.source, value: 18 }
  ]);
  assert.deepEqual(saved.publicSelection.contentPerformance, [first.id, second.id]);
});

test("browser import rejects invalid zones before local date conversion", async () => {
  const page = makeDashboardPage({ withEditor: true, responseBody: { range: {}, graph: { nodes: [], edges: [] } },
    fetchFixture: async (url) => {
      if (new URL(String(url), audienceOrigin).pathname === "/api/audience/inputs") {
        const input = identityDocument([]);
        return { ok: true, status: 200, headers: fetchHeaders({ etag: '"identity-zone-1"' }), json: async () => ({ input, etag: '"identity-zone-1"', catalog: {} }) };
      }
      return { ok: true, status: 200, headers: fetchHeaders(), json: async () => ({ range: {}, graph: { nodes: [], edges: [] } }) };
    }
  });
  vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
  await untilEditorUpdates(() => /loaded|cargad/i.test(page.inputStatus.textContent), "the zone editor loaded");
  page.inputImport.value = JSON.stringify(identityDocument([identityRow({ id: "identity-invalid-zone",
    source: "ga4:invalid-zone-v1", timeZone: "Invalid/Zone" })]));
  page.inputImport.dispatch("input");
  page.inputPreview.click();
  assert.match(page.inputStatus.textContent, /invalid|not valid/i);
  assert.equal(page.fetchCalls.some(({ options }) => options.method === "PUT"), false);
});

test("browser keeps a legacy row visible while unrelated valid changes save", async () => {
  const legacy = identityRow({ id: "identity-browser-legacy", source: "ga4:legacy-v1",
    timeZone: "America/Argentina/Cordoba", observedAt: "2026-11-28T01:00:00.000Z" });
  const initial = identityDocument([legacy]);
  let saved = initial;
  let etag = '"identity-legacy-browser-1"';
  const page = makeDashboardPage({ withEditor: true, responseBody: { range: {}, graph: { nodes: [], edges: [] } },
    fetchFixture: async (url, options = {}) => {
      if (new URL(String(url), audienceOrigin).pathname === "/api/audience/inputs") {
        if (options.method === "PUT") { saved = JSON.parse(options.body); etag = '"identity-legacy-browser-2"'; }
        return { ok: true, status: 200, headers: fetchHeaders({ etag }), json: async () => ({ input: saved, etag, catalog: {} }) };
      }
      return { ok: true, status: 200, headers: fetchHeaders(), json: async () => ({ range: {}, graph: { nodes: [], edges: [] } }) };
    }
  });
  vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
  await untilEditorUpdates(() => page.inputRows.children.length === 1, "the legacy row remains visible");
  const valid = identityRow({ id: "identity-browser-valid", source: "ga4:new-valid-v1", value: 12 });
  page.inputImport.value = JSON.stringify(identityDocument([legacy, valid]));
  page.inputImport.dispatch("input");
  page.inputPreview.click();
  assert.doesNotMatch(page.inputStatus.textContent, /invalid|duplic/i);
  page.inputApply.click();
  page.inputSave.click();
  await untilEditorUpdates(() => page.fetchCalls.some(({ options }) => options.method === "PUT"), "the unrelated valid change saved");
  assert.equal(saved.observations.length, 2);
  assert.equal(saved.observations.find(({ id }) => id === legacy.id).value, 10);
});

test("switching forecast activities clears the prior edge context before rendering the new graph", async () => {
  const body = { range: { start: "2026-01-01", end: "2026-02-28", language: "all" }, graph: { nodes: [], edges: [] } };
  const response = {
    activities: [
      {
        id: "talk-first",
        surface: "talks",
        title: "First talk",
        language: "en",
        baseline: { value: 120, sampleSize: 1, status: "complete", unit: "attendances" },
        forecast: {
          edges: [{ source: "talks", destination: "personal-site", value: 60, status: "complete", unit: "visits" }],
          reach: { value: 60, status: "complete", unit: "visits" }
        },
        effortHours: 1
      },
      {
        id: "talk-second",
        surface: "talks",
        title: "Second talk",
        language: "en",
        baseline: { value: 240, sampleSize: 1, status: "complete", unit: "attendances" },
        forecast: {
          edges: [{ source: "talks", destination: "personal-site", value: 120, status: "complete", unit: "visits" }],
          reach: { value: 120, status: "complete", unit: "visits" }
        },
        effortHours: 2
      }
    ],
    ranking: [
      { id: "talk-first", value: 60, status: "complete", rank: 1, effortHours: 1, perHour: 60 },
      { id: "talk-second", value: 120, status: "complete", rank: 2, effortHours: 2, perHour: 60 }
    ]
  };
  const page = makeDashboardPage({ mode: "comparison", responseBody: body, fetchFixture: async (url) => ({
    ok: true,
    status: 200,
    headers: fetchHeaders(),
    json: async () => new URL(String(url), audienceOrigin).pathname === "/api/audience/forecast" ? response : body
  }) });
  vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
  await untilEditorUpdates(() => forecastRowFor(page, "talk-first"), "the forecast activities rendered");

  const firstEdge = page.graph.descendants().find((element) => element.__audienceGenerated
    && element.getAttribute("data-edge-source") === "talks");
  assert.ok(firstEdge, "the first activity graph edge rendered");
  firstEdge.click();
  assert.match(page.nodeDetail.textContent, /60 visits/, "the first edge context is visible before switching activities");
  assert.equal(page.detail.getAttribute("data-persistent"), "true");

  const secondButton = forecastRowFor(page, "talk-second").descendants().find((element) => element.tagName === "BUTTON");
  secondButton.focus();
  secondButton.click();
  assert.match(forecastText(page.forecastSelection), /Second talk/);
  assert.match(forecastText(page.forecastSelection), /120 visits/);
  assert.equal(page.nodeDetail.textContent, "", "the old edge context is cleared before the new graph is shown");
  assert.equal(page.detail.getAttribute("data-persistent"), "false", "the old relationship is no longer selected");
  const secondEdge = page.graph.descendants().find((element) => element.__audienceGenerated
    && element.getAttribute("data-edge-source") === "talks");
  assert.ok(secondEdge, "the new activity graph edge rendered");
  assert.match(secondEdge.textContent, /120 visits/);
});

test("owner reload clears all forecast evidence during failure and restores it on retry", async () => {
  const graph = { range: {}, graph: { nodes: [{ id: "personal-site", label: "Personal site", metrics: [] }], edges: [] } };
  const owner = manualInputsFixture();
  let pendingRead;
  let phase = "initial";
  const page = makeDashboardPage({ mode: "comparison", withEditor: true, responseBody: graph,
    fetchFixture: async (url) => {
      const path = new URL(String(url), audienceOrigin).pathname;
      if (path === "/api/audience/inputs" && phase === "failure") {
        return new Promise((resolve) => { pendingRead = resolve; });
      }
      const payload = path === "/api/audience/forecast" ? forecastUiFixture({ v5: false })
        : path === "/api/audience/inputs" ? { input: owner, etag: '"forecast-owner"', catalog: {} } : graph;
      return { ok: true, status: 200, headers: fetchHeaders(), json: async () => payload };
    }
  });
  vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
  await untilEditorUpdates(() => page.inputSavedState.getAttribute("data-state") === "saved" && forecastRowFor(page, "linkedin-post"), "owner and forecast loaded");
  forecastRowFor(page, "linkedin-post").descendants().find((element) => element.tagName === "BUTTON").click();
  const findEdge = () => page.graph.descendants().find((element) => element.getAttribute("data-edge-source") === "linkedin-articles");
  findEdge().click();
  assert.equal(page.detail.getAttribute("data-persistent"), "true");
  assert.match(forecastText(page.forecastSelection), /LinkedIn post/i);
  const assertCleared = () => {
    assert.equal(page.forecastRows.children.length, 0);
    assert.equal(Boolean(findEdge()), false, "the previous graph has been removed");
    assert.doesNotMatch(forecastText(page.forecastSelection), /LinkedIn post/i);
    assert.equal(page.detail.getAttribute("data-persistent"), "false");
    assert.equal(page.nodeDetail.textContent, "");
  };

  phase = "failure";
  page.inputReload.click();
  await untilEditorUpdates(() => pendingRead, "the owner GET is pending");
  try {
    assertCleared();
  } finally {
    pendingRead({ ok: false, status: 503 });
  }
  await untilEditorUpdates(() => page.forecastStatus.getAttribute("data-state") === "error", "the owner read failed");
  assertCleared();

  phase = "retry";
  page.inputReload.click();
  await untilEditorUpdates(() => page.forecastStatus.getAttribute("data-state") === "ready" && findEdge(), "reload rebuilt the selected forecast");
  assert.match(forecastText(page.forecastSelection), /LinkedIn post/i);
  assert.equal(page.detail.getAttribute("data-persistent"), "false");
});

test("legacy duplicate traffic-rate aliases remain saved on a no-op reload", async () => {
  const activity = { id: "legacy-rate-activity", type: "article", surface: "personal-site", language: "en", title: "Legacy rate" };
  const rate = { activityId: activity.id, horizon: 30, kind: "traffic-rate", source: "personal-site", destination: "robot-runner",
    value: 0.1, inputUnit: "views", outputUnit: "clicks" };
  const owner = { ...manualInputsFixture(), forecast: { activities: [activity], assumptions: [rate, { ...rate, value: 0.2, unit: "views" }], effort: [] } };
  let reads = 0;
  const page = makeDashboardPage({ responseBody: { range: {}, graph: { nodes: [], edges: [] } }, withEditor: true,
    fetchFixture: async (url) => {
      if (new URL(String(url), audienceOrigin).pathname === "/api/audience/inputs") {
        reads += 1;
        return { ok: true, status: 200, headers: fetchHeaders({ etag: '"legacy-rate-1"' }),
          json: async () => ({ input: owner, etag: '"legacy-rate-1"', catalog: {} }) };
      }
      return { ok: true, status: 200, headers: fetchHeaders(), json: async () => ({ range: {}, graph: { nodes: [], edges: [] } }) };
    }
  });
  vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
  await untilEditorUpdates(() => reads === 1 && /saved|guardado/i.test(page.inputSavedState.textContent), "the legacy aliases loaded");
  page.inputReload.click();
  await untilEditorUpdates(() => reads === 2 && /saved|guardado/i.test(page.inputSavedState.textContent), "the no-op reload completed");
  const draft = JSON.parse(page.inputImport.value);
  assert.deepEqual(draft.forecast.assumptions.map(({ value, unit }) => ({ value, unit })), [
    { value: 0.1, unit: undefined }, { value: 0.2, unit: "views" }
  ]);
  assert.match(page.inputSavedState.textContent, /saved|guardado/i);
});

test("reload keeps multiple incomplete rows with distinct stable identities", async () => {
  const initial = manualInputsFixture();
  let saved = structuredClone(initial);
  let etag = '"incomplete-1"';
  let ownerReads = 0;
  const page = makeDashboardPage({ responseBody: { range: {}, graph: { nodes: [], edges: [] } }, withEditor: true,
    fetchFixture: async (url, options = {}) => {
      const path = new URL(String(url), audienceOrigin).pathname;
      if (path === "/api/audience/inputs") {
        ownerReads += 1;
        if (options.method === "PUT") {
          saved = JSON.parse(options.body);
          etag = '"incomplete-2"';
        }
        return { ok: true, status: 200, headers: fetchHeaders({ etag }), json: async () => ({ input: saved, etag, catalog: {} }) };
      }
      return { ok: true, status: 200, headers: fetchHeaders(), json: async () => ({ range: {}, graph: { nodes: [], edges: [] } }) };
    }
  });
  vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
  await untilEditorUpdates(() => page.inputRows.children.length === initial.observations.length, "the saved observations loaded");
  page.inputAddObservation.click();
  page.inputAddObservation.click();
  const incomplete = () => JSON.parse(page.inputImport.value).observations.filter(({ metric, videoId }) => metric === "recording-views" && !videoId);
  assert.equal(incomplete().length, 2);
  page.inputReload.click();
  await untilEditorUpdates(() => ownerReads >= 2 && /Conflict|conflicto|latest saved|cargad/i.test(page.inputStatus.textContent), "the reload finished");
  assert.equal(incomplete().length, 2, "both incomplete rows survive the reload");
  assert.equal(new Set(incomplete().map(({ id }) => id)).size, 2, "the rows retain separate stable ids");
});

test("older owner reload responses cannot replace a newer ETag or draft", async () => {
  const activity = { id: "reload-activity", type: "article", surface: "personal-site", language: "en", title: "Reload activity" };
  const makeInput = (value) => ({ ...manualInputsFixture(), forecast: {
    activities: [activity], assumptions: [{ activityId: activity.id, horizon: 30, kind: "baseline", value, unit: "views" }], effort: []
  }});
  const initial = makeInput(100);
  const winner = makeInput(200);
  let ownerReads = 0;
  let releaseOlder;
  let saved;
  const older = new Promise((resolve) => { releaseOlder = resolve; });
  const page = makeDashboardPage({ responseBody: { range: {}, graph: { nodes: [], edges: [] } }, withEditor: true,
    fetchFixture: async (url, options = {}) => {
      const path = new URL(String(url), audienceOrigin).pathname;
      if (path === "/api/audience/inputs") {
        if (options.method === "PUT") {
          saved = JSON.parse(options.body);
          return { ok: true, status: 200, headers: fetchHeaders({ etag: '"input-3"' }), json: async () => ({ input: saved, etag: '"input-3"', catalog: {} }) };
        }
        ownerReads += 1;
        if (ownerReads === 2) {
          await older;
          return { ok: true, status: 200, headers: fetchHeaders({ etag: '"input-old"' }), json: async () => ({ input: initial, etag: '"input-old"', catalog: {} }) };
        }
        const input = ownerReads >= 3 ? winner : initial;
        const readEtag = ownerReads >= 3 ? '"input-2"' : '"input-1"';
        return { ok: true, status: 200, headers: fetchHeaders({ etag: readEtag }), json: async () => ({ input, etag: readEtag, catalog: {} }) };
      }
      return { ok: true, status: 200, headers: fetchHeaders(), json: async () => ({ range: {}, graph: { nodes: [], edges: [] } }) };
    }
  });
  vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
  await untilEditorUpdates(() => ownerReads === 1 && page.inputRows.children.length === initial.observations.length, "the initial owner read finished");
  page.inputReload.click();
  await untilEditorUpdates(() => ownerReads === 2, "the older reload is pending");
  page.inputReload.click();
  await untilEditorUpdates(() => ownerReads === 3 && /200/.test(page.inputImport.value), "the newer reload won");
  releaseOlder();
  await new Promise((resolve) => setImmediate(resolve));
  assert.match(page.inputImport.value, /200/, "the older response cannot revert the newer draft");
  page.inputSave.click();
  await untilEditorUpdates(() => saved !== undefined, "the winning ETag is used for the next save");
  assert.equal(page.fetchCalls.find(({ options }) => options.method === "PUT").options.headers["If-Match"], '"input-2"');
});

test("owner sync keeps an in-flight overview unverified until the latest read completes", async () => {
  const initial = manualInputsFixture();
  let releaseOverview;
  const overview = new Promise((resolve) => { releaseOverview = resolve; });
  let publicCalls = 0;
  let ownerReads = 0;
  let releaseOwner;
  const owner = new Promise((resolve) => { releaseOwner = resolve; });
  const graph = (state) => ({ range: {}, graph: { nodes: [], edges: [] }, publicComparison: { status: state } });
  const page = makeDashboardPage({ responseBody: graph("up-to-date"), withEditor: true,
    fetchFixture: async (url) => {
      const path = new URL(String(url), audienceOrigin).pathname;
      if (path === "/api/audience/inputs") {
        ownerReads += 1;
        if (ownerReads > 1) await owner;
        const etag = ownerReads > 1 ? '"owner-2"' : '"owner-1"';
        return { ok: true, status: 200, headers: fetchHeaders({ etag }), json: async () => ({ input: initial, etag, catalog: {} }) };
      }
      if (path === "/api/audience") {
        publicCalls += 1;
        if (publicCalls === 1) await overview;
        return { ok: true, status: 200, headers: fetchHeaders(), json: async () => graph("up-to-date") };
      }
      return { ok: true, status: 200, headers: fetchHeaders(), json: async () => ({}) };
    }
  });
  vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
  await untilEditorUpdates(() => ownerReads === 1 && page.inputSavedState.getAttribute("data-state") === "saved", "the initial owner read finished");
  page.inputReload.click();
  await untilEditorUpdates(() => ownerReads === 2 && /loading/i.test(page.inputStatus.textContent), "the owner reload is pending");
  releaseOverview();
  await new Promise((resolve) => setImmediate(resolve));
  const publicationState = page.editor.descendants().find((element) => element.dataset.audienceInputPublication !== undefined);
  assert.ok(publicationState);
  assert.equal(publicationState.getAttribute("data-state"), "unverified", "an old overview cannot certify a pending owner read");
  releaseOwner();
  await untilEditorUpdates(() => /latest saved|cargad/i.test(page.inputStatus.textContent), "the latest owner read completed");
});

test("initial owner load cannot certify comparison data read for another ETag", async () => {
  const initial = manualInputsFixture({ builderViews: { en: 200, es: 0 } });
  let releaseOwner;
  let finishOverview;
  let overviewReads = 0;
  const publishedAt = "2026-12-01T12:00:00.000Z";
  const graph = (etag, status) => ({ range: {}, graph: { nodes: [], edges: [] },
    versions: { ownerInputs: { etag, status: "read" } }, publicComparison: { status, publishedAt } });
  const reply = (data) => ({ ok: true, status: 200, headers: fetchHeaders(), json: async () => data });
  const page = makeDashboardPage({ responseBody: graph('"older"', "up-to-date"), withEditor: true,
    fetchFixture: async (url) => {
      const request = new URL(String(url), audienceOrigin);
      if (request.pathname === "/api/audience/inputs") {
        return new Promise((resolve) => { releaseOwner = resolve; });
      }
      overviewReads += 1;
      if (overviewReads === 1) return reply(graph('"older"', "up-to-date"));
      return new Promise((resolve) => { finishOverview = resolve; });
    }
  });
  vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
  await untilEditorUpdates(() => releaseOwner, "the initial owner read is pending");
  await new Promise((resolve) => setImmediate(resolve));
  releaseOwner(reply({ input: initial, etag: '"newer"', catalog: {} }));
  await untilEditorUpdates(() => /loaded|cargad/i.test(page.inputStatus.textContent), "the newer document is visible");
  const publicationState = page.editor.descendants().find((element) => element.dataset.audienceInputPublication !== undefined);
  try {
    assert.equal(publicationState.getAttribute("data-state"), "unverified");
    await untilEditorUpdates(() => typeof finishOverview === "function", "the mismatched overview triggers a fresh read");
    assert.doesNotMatch(forecastText(page.comparison), /up to date/i);
    assert.match(forecastText(page.comparison), new RegExp(publishedAt, "u"));
  } finally {
    if (finishOverview) finishOverview(reply(graph('"newer"', "pending")));
  }
  await untilEditorUpdates(() => publicationState.getAttribute("data-state") === "pending", "comparison verifies the matching latest owner ETag");
});

test("the initial owner read preserves rows started while it was pending", async () => {
  const saved = manualInputsFixture();
  let releaseOwner;
  const graph = { range: {}, graph: { nodes: [], edges: [] } };
  const page = makeDashboardPage({ responseBody: graph, withEditor: true,
    fetchFixture: async (url) => new URL(String(url), audienceOrigin).pathname === "/api/audience/inputs"
      ? new Promise((resolve) => { releaseOwner = resolve; })
      : { ok: true, status: 200, json: async () => graph }
  });
  vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
  await untilEditorUpdates(() => releaseOwner, "the initial GET is pending");
  page.inputAddObservation.click();
  assert.equal(page.inputRows.children.length, 1, "the owner can begin an observation before the response");
  releaseOwner({ ok: true, status: 200, headers: fetchHeaders({ etag: '"initial-rows"' }),
    json: async () => ({ input: saved, catalog: {} }) });
  await untilEditorUpdates(() => page.inputRows.children.length >= saved.observations.length, "saved rows are visible");
  const after = JSON.parse(page.inputImport.value);
  assert.equal(after.observations.length, saved.observations.length + 1);
  assert.ok(after.observations.some(({ metric, videoId }) => metric === "recording-views" && videoId === ""));
  assert.equal(page.inputSavedState.getAttribute("data-state"), "draft");
});

test("reload remaps a selected row by stable id after a local natural-key edit", async () => {
  const first = identityRow({ id: "stable-selection-row", contentId: identityArticleUrl });
  const changed = identityRow({ id: first.id, contentId: "https://linkedin.com/pulse/changed-definition" });
  const initial = identityDocument([first]);
  initial.publicSelection.contentPerformance = [];
  const winner = identityDocument([first]);
  const localBase = identityDocument([changed]);
  const local = { ...localBase, publicSelection: { ...localBase.publicSelection, contentPerformance: [] } };
  let phase = "initial";
  const page = makeDashboardPage({ responseBody: { range: {}, graph: { nodes: [], edges: [] } }, withEditor: true,
    fetchFixture: async (url) => {
      const path = new URL(String(url), audienceOrigin).pathname;
      if (path === "/api/audience/inputs") {
        const input = phase === "winner" ? winner : initial;
        const etag = phase === "winner" ? '"stable-2"' : '"stable-1"';
        return { ok: true, status: 200, headers: fetchHeaders({ etag }), json: async () => ({ input, etag, catalog: {} }) };
      }
      return { ok: true, status: 200, headers: fetchHeaders(), json: async () => ({ range: {}, graph: { nodes: [], edges: [] } }) };
    }
  });
  vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
  await untilEditorUpdates(() => page.inputRows.children.length === 1, "the stable row loaded");
  const contentId = page.inputRows.children[0].descendants().find((element) => element.tagName === "INPUT"
    && element.parentNode.children[0].textContent === "Content identity");
  assert.ok(contentId);
  contentId.value = changed.contentId;
  contentId.dispatch("input");
  phase = "winner";
  page.inputReload.click();
  await untilEditorUpdates(() => page.inputImport.value.includes("changed-definition")
    && /Conflict|conflicto/i.test(page.inputSavedState.textContent), "the local natural-key edit survived reload");
  const draft = JSON.parse(page.inputImport.value);
  assert.deepEqual(draft.publicSelection.contentPerformance, [], "a remote selection is not carried onto a locally changed content scope");
  assert.match(page.inputSavedState.textContent, /Conflict|conflicto/i);
});

test("editor preview preserves both rows from a saved legacy alias pair", async () => {
  const first = identityRow({ id: "legacy-alias-first", timeZone: "America/Cordoba",
    source: "legacy:alias-report", observedAt: "2026-12-01T12:00:00.000Z" });
  const second = identityRow({ id: "legacy-alias-second", timeZone: "America/Argentina/Cordoba",
    source: "legacy:alias-report", observedAt: "2026-12-02T12:00:00.000Z", value: 9 });
  const legacy = identityDocument([first, second]);
  let saved = legacy;
  const page = makeDashboardPage({ responseBody: { range: {}, graph: { nodes: [], edges: [] } }, withEditor: true,
    fetchFixture: async (url, options = {}) => {
      if (new URL(String(url), audienceOrigin).pathname === "/api/audience/inputs") {
        if (options.method === "PUT") saved = JSON.parse(options.body);
        return { ok: true, status: 200, headers: fetchHeaders({ etag: '"legacy-alias-1"' }),
          json: async () => ({ input: saved, etag: '"legacy-alias-1"', catalog: {} }) };
      }
      return { ok: true, status: 200, headers: fetchHeaders(), json: async () => ({ range: {}, graph: { nodes: [], edges: [] } }) };
    }
  });
  vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
  await untilEditorUpdates(() => page.inputRows.children.length === 2, "the saved legacy alias rows loaded");
  page.inputImport.value = JSON.stringify(legacy);
  page.inputImport.dispatch("input");
  page.inputPreview.click();
  await untilEditorUpdates(() => !/conflict|conflicto|duplicate|duplicado/i.test(page.inputStatus.textContent),
    "the unchanged alias pair preview completed");
  page.inputApply.click();
  const draft = JSON.parse(page.inputImport.value);
  assert.deepEqual(draft.observations.map(({ id }) => id), [first.id, second.id],
    "preview keeps both stable rows instead of replacing one alias");
});

test("the editor previews only forecast inputs the owner API will accept", async () => {
  const activity = { id: "preview-rules", type: "article", surface: "personal-site", language: "en", title: "Preview rules" };
  const initial = {
    ...identityDocument([]),
    forecast: { activities: [activity], assumptions: [
      { activityId: activity.id, horizon: 30, kind: "reach-people", source: "personal-site", unit: "people", value: 25 },
      { activityId: activity.id, horizon: 30, kind: "reach-people", source: "linkedin-articles", unit: "people", value: 35 }
    ], effort: [] }
  };
  const harness = makeApiHarness(makeObjects({ manualInputs: initial }));
  const page = makeDashboardPage({ withEditor: true, responseBody: { range: {}, graph: { nodes: [], edges: [] } },
    fetchFixture: async (url) => {
      if (new URL(String(url), audienceOrigin).pathname === "/api/audience/inputs") {
        return { ok: true, status: 200, headers: fetchHeaders({ etag: '"preview-rules"' }),
          json: async () => ({ input: initial, etag: '"preview-rules"', catalog: { forecastActivities: [activity] } }) };
      }
      return { ok: true, status: 200, headers: fetchHeaders(), json: async () => ({ range: {}, graph: { nodes: [], edges: [] } }) };
    }
  });
  vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
  await untilEditorUpdates(() => /loaded|cargad/i.test(page.inputStatus.textContent), "the saved activity and assumptions loaded");

  const cases = [
    { kind: "conversion-rate", destination: "robot-runner", inputUnit: "views", outputUnit: "clicks", value: 0.2 },
    { kind: "conversion-rate", destination: "robot runner", inputUnit: "people", outputUnit: "accounts", value: 0.2 },
    { kind: "eligible-people", destination: "robot runner", unit: "people", value: 5 },
    { kind: "incremental-people", source: "personal-site", unit: "people", value: 5 },
    { kind: "overlap", source: "personal-site", destination: "linkedin-articles", unit: "people", value: 26 }
  ];
  for (const example of cases) {
    const assumption = { activityId: activity.id, horizon: 30, ...example };
    const complete = structuredClone(initial);
    complete.forecast.assumptions.push(assumption);
    const rejected = await harness.invoke(jsonRequest(complete));
    assert.equal(rejected.statusCode, 400);
    const batch = { ...initial, forecast: { activities: [], assumptions: [assumption], effort: [] } };
    page.inputImport.value = JSON.stringify(batch);
    page.inputImport.dispatch("input");
    page.inputPreview.click();
    assert.doesNotMatch(page.inputPreviewSummary.textContent, /preview ready/i, example.kind);
    assert.match(page.inputStatus.textContent, /invalid|conflict/i, example.kind);
    page.inputApply.click();
    assert.equal(page.inputImport.value, JSON.stringify(batch), "the rejected batch leaves the draft intact");
  }
  assert.equal(harness.putCalls.length, 0);
});

test("apply rejects an import preview made stale by an intervening editor change", async () => {
  const initial = identityDocument([identityRow({ id: "preview-stale-row" })]);
  const page = makeDashboardPage({ responseBody: { range: {}, graph: { nodes: [], edges: [] } }, withEditor: true,
    fetchFixture: async (url) => {
      const path = new URL(String(url), audienceOrigin).pathname;
      if (path === "/api/audience/inputs") return { ok: true, status: 200, headers: fetchHeaders({ etag: '"preview-1"' }), json: async () => ({ input: initial, etag: '"preview-1"', catalog: {} }) };
      return { ok: true, status: 200, headers: fetchHeaders(), json: async () => ({ range: {}, graph: { nodes: [], edges: [] } }) };
    }
  });
  vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
  await untilEditorUpdates(() => page.inputRows.children.length === 1, "the preview fixture loaded");
  const imported = structuredClone(initial);
  imported.observations[0].value = 22;
  page.inputImport.value = JSON.stringify(imported);
  page.inputImport.dispatch("input");
  page.inputPreview.click();
  const field = page.inputRows.children[0].descendants().find((element) => element.tagName === "INPUT"
    && element.parentNode.children[0].textContent === "Value");
  assert.ok(field);
  field.value = "23";
  field.dispatch("input");
  page.inputApply.click();
  assert.match(page.inputStatus.textContent, /Conflict|conflicto/i);
  assert.match(page.inputPreviewSummary.textContent, /Conflict|conflicto/i);
  assert.equal(JSON.parse(page.inputImport.value).observations[0].value, 23);
});


test("SQL History retains Builder's open start and displays a closed visitor interval inclusively", async () => {
  for (const visitors of [false, true]) {
    const { page, summaries, details } = controlledHistory("en");
    const source = visitors ? siteId : "builder-center";
    const report = visitors ? "visitors" : "observation";
    const observedAt = "2026-12-10T12:00:00.000Z";
    const row = visitors
      ? { metric: "ga4-new", periodStart: "2026-09-01", periodEnd: "2026-09-26", endDate: "2026-09-25", unit: "users" }
      : { metric: "builder-article-views", periodStart: "2026-01-06", periodEnd: null, asOf: observedAt, unit: "views" };
    const initial = summaries.shift();
    const range = Object.fromEntries(initial.url.searchParams);
    initial.reply({ range, versions: publicationVersions, focus: source, series: [],
      graph: { nodes: [{ id: source, metrics: [{ label: row.metric, report, value: 36, unit: row.unit }] }], edges: [] } });
    await flushDashboard();
    historyButton(page, "report", report).click();
    await flushDashboard();
    takeDetail(details, "report", source, range).reply({ range, versions: publicationVersions, source, report,
      rows: [{ ...row, value: 36, observedAt }], unit: row.unit, coverage: "complete" });
    await flushDashboard();
    const evidence = historyText(page.sourceHistory);
    assert.ok(evidence.includes(row.periodStart), evidence);
    assert.ok(evidence.includes(observedAt), evidence);
    if (visitors) {
      assert.match(evidence, /2026-09-25/);
      assert.doesNotMatch(evidence, /2026-09-26/);
    }
  }
});

for (const locale of ["en", "es"]) {
  test(`candidate ${locale} shares the selected web article basis across forecasts and comparison and rejects late estimates`, async () => {
    const calls = [];
    const id = "article:donde-aprendo-aws:es";
    const page = makeDashboardPage({ locale, mode: "forecast", fetchFixture: async url => {
      const parsed = new URL(url, audienceOrigin);
      if (parsed.pathname !== "/api/audience/forecast") return { ok: true, status: 200, json: async () => ({}) };
      return new Promise(resolve => calls.push({ params: parsed.searchParams, reply(value, basis) {
        const estimated = basis === "estimated";
        const reach = { value, unit: "views", status: estimated ? "estimated" : "complete" };
        const ranking = [{ id, ...reach, rank: 1, articleBasis: basis }];
        const body = toV5ForecastResponse({ versions: publicationVersions, query: { ...Object.fromEntries(parsed.searchParams), articleBasis: basis },
          activities: [{ id, type: "article", surface: directoryId, language: "es", title: "Web AWS",
            baseline: { ...reach, sampleSize: 1, evidence: { articleBasis: basis, median: value,
              samples: [{ contentId: "web-sample", value, unit: "views", startDate: "2024-11-01", endDate: "2024-11-30" }] } },
            forecast: { reach, edges: [], growth: {} } }], ranking, rankings: { total: ranking, "per-hour": ranking } });
        resolve({ ok: true, status: 200, headers: fetchHeaders(), json: async () => body });
      }}));
    } });
    page.root.setAttribute("data-audience-read-only", "");
    const basis = page.forecast.appendChild(new Element({ tagName: "select", value: "strict",
      ownerDocument: page.context.document, dataset: { audienceArticleBasis: "" } }));
    vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
    await flushDashboard();
    const initial = calls.shift();
    assert.ok(initial);
    assert.equal(initial.params.get("articleBasis") ?? "strict", "strict");
    initial.reply(17, "strict");
    await flushDashboard();
    assert.match(forecastText(page.forecastRows), /17/);
    const choose = async (value, allowReuse = false) => {
      basis.value = value;
      basis.dispatch("change");
      await flushDashboard();
      const call = calls.shift();
      if (!call && allowReuse) return;
      assert.ok(call, "changing eligibility must request a new calculation");
      assert.equal(call.params.get("articleBasis") ?? "strict", value);
      return call;
    };
    const old = await choose("estimated");
    const strict = await choose("strict", true);
    strict?.reply(17, "strict");
    await flushDashboard();
    assert.match(forecastText(page.forecastRows), /17/);
    const current = await choose("estimated");
    current.reply(41, "estimated");
    await flushDashboard();
    page.forecastMode.value = "comparison";
    page.forecastMode.dispatch("change");
    await flushDashboard();
    for (const call of calls.splice(0)) {
      assert.equal(call.params.get("articleBasis"), "estimated");
      call.reply(41, "estimated");
    }
    await flushDashboard();
    old.reply(999, "estimated");
    await flushDashboard();
    const row = forecastRowFor(page, id);
    assert.match(forecastText(row), /41/);
    assert.match(forecastText(row), locale === "es" ? /estimad/i : /estimat/i);
    assert.doesNotMatch(forecastText(row), /999/);
    row.descendants().find(el => el.tagName === "BUTTON").click();
    await flushDashboard();
    assert.match(forecastText(page.forecastSelection), /41/);
    assert.doesNotMatch(forecastText(page.forecastSelection), /manual assumption|supuesto manual/i);
    assert.ok(page.fetchCalls.every(call => (call.options.method ?? "GET") === "GET"));
  });
}

test("candidate History surfaces open the complete article inventory and selected evidence", async () => {
  const versions = publicationVersions;
  const range = { start: "2026-03-01", end: "2026-03-05", language: "all" };
  const graph = { range, versions, focus: "f6-article-site",
    graph: { nodes: [{ id: "f6-article-site", label: "Article site", metrics: [] }], edges: [] } };
  const publication = { id: "article-f6-a", title: "Article without traffic", language: "en",
    publishedAt: "2026-03-01", url: "https://articles.example/f6/a" };
  const page = makeDashboardPage({ responseBody: graph, fetchFixture: async (url) => {
    const parsed = new URL(String(url), audienceOrigin);
    if (parsed.searchParams.get("panel") === "report") return { ok: true, status: 200, headers: fetchHeaders(),
      json: async () => ({ range, versions, source: "f6-article-site", report: "articles", basis: "catalog", total: 1,
        unit: "items", coverage: "complete", rows: [{ ...publication, id: publication.id }], page: { totalRows: 1, nextCursor: null, version: "articles-page" } }) };
    if (parsed.searchParams.get("panel") === "article") return { ok: true, status: 200, headers: fetchHeaders(),
      json: async () => ({ range, versions, source: "f6-article-site", publication, filters: { language: "all" },
        totals: { views: 0, clicks: 0, byLanguage: { en: { value: 0, unit: "views", status: "complete", quantityStatus: "complete",
          coverage: "complete", basis: "observed", language: "en", periodStart: range.start, periodEnd: range.end,
          timeZone: "UTC", population: "article:f6-article-site:en" } } }, coverage: { status: "complete" },
        routes: [{ path: "/f6/a", validStart: "2026-03-01", validEnd: "2026-03-05", provenance: { source: "f6" }, revision: 1 }],
        series: [{ date: "2026-03-01", language: "en", views: 0, clicks: 0, coverage: "complete", path: "/f6/a" }],
        observations: [{ id: "f6-observation-zero", metric: "article-views", language: "en", unit: "views", value: 0,
          periodStart: "2026-03-01", periodEnd: "2026-03-05", observedAt: "2026-03-06T12:00:00.000Z", coverage: "complete",
          provenance: { source: "builder" } }], page: { nextCursor: null } }) };
    return { ok: true, status: 200, headers: fetchHeaders(), json: async () => graph };
  } });
  page.root.setAttribute("data-audience-read-only", "");
  vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
  await untilEditorUpdates(() => page.nodeList.children.length > 0, "the candidate surface list rendered");
  const surface = page.nodeList.descendants().find((element) => element.dataset.audienceNode !== undefined);
  surface.click();
  await untilEditorUpdates(() => page.nodeDetail.descendants().some((element) => element.dataset.audienceArticleInventory !== undefined),
    "the History surface exposes its article picker");
  page.nodeDetail.descendants().find((element) => element.dataset.audienceArticleInventory !== undefined).click();
  await untilEditorUpdates(() => page.sourceHistory.descendants().some((element) => element.dataset.audienceArticleId === publication.id),
    "the complete catalog includes the article without traffic");
  const article = page.sourceHistory.descendants().find((element) => element.dataset.audienceArticleId === publication.id);
  article.click();
  await untilEditorUpdates(() => page.sourceHistory.descendants().some((element) => element.dataset.audienceArticleDetail !== undefined),
    "the selected article evidence rendered");
  assert.match(historyText(page.sourceHistory), /0 vistas|0 views/i);
  assert.match(historyText(page.sourceHistory), /0 clics|0 clicks/i);
  assert.match(historyText(page.sourceHistory), /f6-observation-zero/);
  assert.match(historyText(page.sourceHistory), /\/f6\/a/);
  assert.ok(page.fetchCalls.every(({ options }) => (options.method ?? "GET") === "GET"));
});

test("candidate article history merges the cursor stream without duplicating inbound, clicks or observations", async () => {
  const versions = publicationVersions;
  const range = { start: "2026-01-01", end: "2026-01-05", language: "all" };
  const source = "f6-article-site";
  const publication = { id: "article-f6-stream", title: "Article stream", language: "en", publishedAt: "2026-01-01",
    url: "https://articles.example/f6/stream" };
  const inbound = { date: "2026-01-02", language: "en", languageBasis: "native", path: "/f6/stream", sourceId: "google", source: "google",
    medium: "organic", campaign: "campaign-a", sessions: 4, inbound: 4, reportId: "article-inbound-report", rowId: 1, coverage: "complete" };
  const inboundNext = { date: "2026-01-02", language: "en", languageBasis: "native", path: "/f6/stream", sourceId: "google", source: "google",
    medium: "referral", campaign: "campaign-b", sessions: 3, inbound: 3, reportId: "article-inbound-report", rowId: 3, coverage: "complete" };
  const inboundCollision = { date: "2026-01-02", language: "en", languageBasis: "path", path: "/f6/stream", sourceId: "google", source: "google",
    medium: "organic", campaign: "campaign-a", sessions: 6, inbound: 6, reportId: "article-inbound-report", rowId: 2, coverage: "complete" };
  const collisionA = { date: "2026-01-02", language: "en", path: "/f6/stream", sourceId: "google", source: "google",
    medium: "organic|a", campaign: "b", sessions: 2, inbound: 2, reportId: "article-inbound-report", coverage: "complete" };
  const collisionB = { date: "2026-01-02", language: "en", path: "/f6/stream", sourceId: "google", source: "google",
    medium: "organic", campaign: "a|b", sessions: 1, inbound: 1, reportId: "article-inbound-report", coverage: "complete" };
  const click = { date: "2026-01-02", language: "en", languageBasis: "native", path: "/f6/stream", destinationId: "meetup", clicks: 9,
    views: null, reportId: "article-click-report", rowId: 1, coverage: "complete" };
  const clickNext = { date: "2026-01-03", language: "en", languageBasis: "native", path: "/f6/stream", destinationId: "simple-aws", clicks: 5,
    views: null, reportId: "article-click-report", rowId: 3, coverage: "complete" };
  const clickCollision = { date: "2026-01-02", language: "en", languageBasis: "path", path: "/f6/stream", destinationId: "meetup", clicks: 6,
    views: null, reportId: "article-click-report", rowId: 2, coverage: "complete" };
  const first = { range, versions, source, publication, filters: { language: "all" },
    totals: { views: 12, inbound: 10, clicks: 14, byLanguage: { en: { value: 12, unit: "views", status: "complete", quantityStatus: "complete",
      coverage: "complete", basis: "observed", language: "en", periodStart: range.start, periodEnd: range.end,
      timeZone: "UTC", population: "article:f6-article-site:en" } } },
    coverage: { status: "complete", inbound: { status: "complete" }, clicks: { status: "complete" } },
    inboundCoverage: { status: "complete" }, clickCoverage: { status: "complete" },
    series: [{ date: "2026-01-02", language: "en", languageBasis: "native", path: "/f6/stream", views: 12, reportId: "article-traffic-report", rowId: 1, coverage: "complete" },
      { date: "2026-01-02", language: "en", languageBasis: "path", path: "/f6/stream", views: 8, reportId: "article-traffic-report", rowId: 2, coverage: "complete" }, inbound, click],
    inbound: [inbound], clicks: [click], observations: [], page: { totalRows: 5, nextCursor: "article-stream-next" } };
  const second = { range, versions, source, publication, filters: { language: "all" },
    totals: first.totals, coverage: first.coverage, inboundCoverage: first.inboundCoverage, clickCoverage: first.clickCoverage,
    series: [inbound, inboundNext, inboundCollision, collisionA, collisionB, clickNext, clickCollision], inbound: [inbound, inboundNext, inboundCollision, collisionA, collisionB], clicks: [clickNext, clickCollision],
    observations: [{ id: "stream-observation", language: "en", metric: "article-views", value: 17, unit: "views",
      periodStart: "2026-01-02", periodEnd: "2026-01-03", observedAt: "2026-01-04T12:00:00.000Z",
      coverage: "complete", provenance: { source: "builder" } }], page: { totalRows: 8, nextCursor: null } };
  const graph = { range, versions, focus: source, graph: { nodes: [{ id: source, label: "Article site", metrics: [] }], edges: [] } };
  const page = makeDashboardPage({ responseBody: graph, fetchFixture: async (url) => {
    const parsed = new URL(String(url), audienceOrigin);
    if (parsed.searchParams.get("panel") === "report") return { ok: true, status: 200, headers: fetchHeaders(),
      json: async () => ({ range, versions, source, report: "articles", basis: "catalog", total: 1, unit: "items",
        coverage: "complete", rows: [{ ...publication, id: publication.id }], page: { totalRows: 1, nextCursor: null } }) };
    if (parsed.searchParams.get("panel") === "article") return { ok: true, status: 200, headers: fetchHeaders(),
      json: async () => parsed.searchParams.has("history") ? second : first };
    return { ok: true, status: 200, headers: fetchHeaders(), json: async () => graph };
  } });
  page.root.setAttribute("data-audience-read-only", "");
  vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
  await untilEditorUpdates(() => page.nodeList.children.length > 0, "the candidate surface rendered");
  page.nodeList.descendants().find((element) => element.dataset.audienceNode !== undefined).click();
  await untilEditorUpdates(() => page.nodeDetail.descendants().some((element) => element.dataset.audienceArticleInventory !== undefined),
    "the article picker rendered");
  page.nodeDetail.descendants().find((element) => element.dataset.audienceArticleInventory !== undefined).click();
  await untilEditorUpdates(() => page.sourceHistory.descendants().some((element) => element.dataset.audienceArticleId === publication.id),
    "the article inventory rendered");
  page.sourceHistory.descendants().find((element) => element.dataset.audienceArticleId === publication.id).click();
  await untilEditorUpdates(() => page.sourceHistory.descendants().some((element) => element.dataset.audienceArticleDetail !== undefined),
    "the article detail rendered");
  await untilEditorUpdates(() => page.sourceHistory.descendants().some((element) => element.dataset.audienceArticleMore !== undefined),
    "the first article stream page rendered");
  let evidence = historyText(page.sourceHistory);
  assert.match(evidence, /Incoming sessions|Sesiones de entrada/);
  assert.match(evidence, /4 sessions|4 sesiones/);
  assert.match(evidence, /8 views|8 vistas/);
  assert.match(evidence, /9 clicks|9 clics/);
  const more = page.sourceHistory.descendants().find((element) => element.dataset.audienceArticleMore !== undefined);
  more.click();
  await untilEditorUpdates(() => /stream-observation/.test(historyText(page.sourceHistory)), "the continuation rendered");
  const continuation = new URL(page.fetchCalls.at(-1).url, audienceOrigin).searchParams;
  assert.equal(continuation.get("history"), "article-stream-next");
  evidence = historyText(page.sourceHistory);
  assert.match(evidence, /3 sessions|3 sesiones/);
  assert.match(evidence, /6 sessions|6 sesiones/);
  assert.match(evidence, /2 sessions|2 sesiones/);
  assert.match(evidence, /1 session|1 sesión/);
  assert.match(evidence, /organic\|a/);
  assert.match(evidence, /a\|b/);
  assert.match(evidence, /5 clicks|5 clics/);
  assert.match(evidence, /6 clicks|6 clics/);
  assert.match(evidence, /stream-observation/);
  const cells = page.sourceHistory.descendants().filter((element) => element.tagName === "TD").map((element) => element.textContent);
  assert.equal(cells.filter((value) => /4 sessions|4 sesiones/.test(value)).length, 1);
  assert.equal(cells.filter((value) => /3 sessions|3 sesiones/.test(value)).length, 1);
  assert.equal(cells.filter((value) => /2 sessions|2 sesiones/.test(value)).length, 1);
  assert.equal(cells.filter((value) => /1 session|1 sesión/.test(value)).length, 1);
  assert.equal(cells.filter((value) => /9 clicks|9 clics/.test(value)).length, 1);
});

for (const locale of ["en", "es"]) {
  test(`article detail keeps unknown clicks and views distinct in ${locale}`, async () => {
    const versions = publicationVersions;
    const range = { start: "2026-03-01", end: "2026-03-05", language: "all" };
    const graph = { range, versions, focus: "f6-article-site",
      graph: { nodes: [{ id: "f6-article-site", label: "Article site", metrics: [] }], edges: [] } };
    const publication = { id: "article-f6-unknown", title: "Article with unknown traffic", language: "en",
      publishedAt: "2026-03-01", url: "https://articles.example/f6/unknown" };
    const page = makeDashboardPage({ responseBody: graph, locale, fetchFixture: async (url) => {
      const parsed = new URL(String(url), audienceOrigin);
      if (parsed.searchParams.get("panel") === "report") return { ok: true, status: 200, headers: fetchHeaders(),
        json: async () => ({ range, versions, source: "f6-article-site", report: "articles", basis: "catalog", total: 1,
          unit: "items", coverage: "complete", rows: [{ ...publication, id: publication.id }], page: { totalRows: 1, nextCursor: null, version: "unknown-page" } }) };
      if (parsed.searchParams.get("panel") === "article") return { ok: true, status: 200, headers: fetchHeaders(),
        json: async () => ({ range, versions, source: "f6-article-site", publication, filters: { language: "all" },
          totals: { views: null, clicks: 4, byLanguage: {} }, coverage: { status: "unknown" }, routes: [],
          series: [{ date: "2026-03-01", language: "en", views: null, clicks: 4, coverage: "complete", path: "/f6/unknown" }], observations: [{ id: "f6-observation-unknown", metric: "article-views",
            language: "en", unit: "views", value: null, periodStart: "2026-03-01", periodEnd: "2026-03-05",
            observedAt: "2026-03-06T12:00:00.000Z", coverage: "unknown", provenance: { source: "caylent" } }],
          page: { nextCursor: null } }) };
      return { ok: true, status: 200, headers: fetchHeaders(), json: async () => graph };
    } });
    page.root.setAttribute("data-audience-read-only", "");
    vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
    await untilEditorUpdates(() => page.nodeList.children.length > 0, `${locale} surface rendered`);
    page.nodeList.descendants().find((element) => element.dataset.audienceNode !== undefined).click();
    await untilEditorUpdates(() => page.nodeDetail.descendants().some((element) => element.dataset.audienceArticleInventory !== undefined),
      `${locale} article picker rendered`);
    page.nodeDetail.descendants().find((element) => element.dataset.audienceArticleInventory !== undefined).click();
    await untilEditorUpdates(() => page.sourceHistory.descendants().some((element) => element.dataset.audienceArticleId === publication.id),
      `${locale} article inventory rendered`);
    page.sourceHistory.descendants().find((element) => element.dataset.audienceArticleId === publication.id).click();
    await untilEditorUpdates(() => page.sourceHistory.descendants().some((element) => element.dataset.audienceArticleDetail !== undefined),
      `${locale} article detail rendered`);
    const evidence = historyText(page.sourceHistory);
    assert.doesNotMatch(evidence, /0 vistas|0 views|0 clics|0 clicks/i);
    assert.match(evidence, /unknown|desconocido|sin datos|no se pudo/i);
    assert.match(evidence, /f6-observation-unknown/);
  });
}

for (const locale of ["en", "es"]) {
test(`article detail explains unresolved language quantity in ${locale}`, async () => {
  const versions = publicationVersions;
  const range = { start: "2026-03-01", end: "2026-03-05", language: "all" };
  const publication = { id: "article-f6-unassigned", title: "Article with unassigned traffic", language: "es",
    publishedAt: "2026-03-01", url: "https://articles.example/f6/unassigned" };
  const graph = { range, versions, focus: "f6-article-site",
    graph: { nodes: [{ id: "f6-article-site", label: "Article site", metrics: [] }], edges: [] } };
  const detail = { range, versions, source: "f6-article-site", publication, filters: { language: "es" },
    status: { views: "unknown", inbound: "complete", clicks: "complete" },
    totals: { views: null, clicks: 0, byLanguage: { unassigned: { value: 7, unit: "views", status: "partial", quantityStatus: "partial",
      coverage: "complete", basis: "observed", language: "unassigned", periodStart: range.start, periodEnd: range.end,
      timeZone: "UTC", population: "article:f6-article-site:unassigned" } } }, coverage: { status: "complete" }, routes: [],
    series: [{ date: "2026-03-01", language: "unassigned", views: 7, coverage: "complete", path: "/f6/unassigned" }],
    observations: [], page: { nextCursor: null } };
  const page = makeDashboardPage({ locale, responseBody: graph, fetchFixture: async (url) => {
    const parsed = new URL(String(url), audienceOrigin);
    if (parsed.searchParams.get("panel") === "report") return { ok: true, status: 200, headers: fetchHeaders(),
      json: async () => ({ range, versions, source: "f6-article-site", report: "articles", basis: "catalog", total: 1,
        unit: "items", coverage: "complete", rows: [{ ...publication, id: publication.id }], page: { totalRows: 1, nextCursor: null } }) };
    if (parsed.searchParams.get("panel") === "article") return { ok: true, status: 200, headers: fetchHeaders(), json: async () => detail };
    return { ok: true, status: 200, headers: fetchHeaders(), json: async () => graph };
  } });
  page.root.setAttribute("data-audience-read-only", "");
  vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
  await untilEditorUpdates(() => page.nodeList.children.length > 0, "surface rendered");
  page.nodeList.descendants().find((element) => element.dataset.audienceNode !== undefined).click();
  await untilEditorUpdates(() => page.nodeDetail.descendants().some((element) => element.dataset.audienceArticleInventory !== undefined), "article picker rendered");
  page.nodeDetail.descendants().find((element) => element.dataset.audienceArticleInventory !== undefined).click();
  await untilEditorUpdates(() => page.sourceHistory.descendants().some((element) => element.dataset.audienceArticleId === publication.id), "article inventory rendered");
  page.sourceHistory.descendants().find((element) => element.dataset.audienceArticleId === publication.id).click();
  await untilEditorUpdates(() => page.sourceHistory.descendants().some((element) => element.dataset.audienceArticleDetail !== undefined), "article detail rendered");
  const evidence = historyText(page.sourceHistory);
  assert.match(evidence, /7 views|7 vistas/);
  assert.match(evidence, locale === "es" ? /no tienen idioma confirmado/i : /no confirmed language/i);
  assert.match(evidence, locale === "es" ? /Estado.*Desconocido/i : /Status.*Unknown/i);
  assert.doesNotMatch(evidence, /0 views|0 vistas/);
});
}

test("candidate article evidence loads the selected activity pages without replacing its forecast cut", async () => {
  const versions = { configRevision: "c".repeat(40), dataRevision: 8, calculationVersion: CALCULATION_VERSION };
  const id = "article:donde-aprendo-aws:es";
  const activity = (samples, evidencePage) => ({ id, type: "article", surface: "donde-aprendo-aws", language: "es",
    title: "Dónde article", baseline: { value: 12, sampleSize: 2, status: "complete", unit: "views",
      evidence: { articleBasis: "strict", sum: 24, median: 12, zeros: 0, samples, exclusions: [], evidencePage } },
    forecast: { reach: { value: 12, status: "complete", unit: "views" }, edges: [], growth: {} } });
  const sample = (contentId) => ({ contentId, publicationId: contentId, value: 12, unit: "views", startDate: "2025-01-01", endDate: "2025-01-30" });
  let evidenceRequest;
  const graph = { range: { start: "2026-01-01", end: "2026-02-28", language: "all" }, graph: { nodes: [], edges: [] } };
  const page = makeDashboardPage({ responseBody: graph, fetchFixture: async (url) => {
    const parsed = new URL(String(url), audienceOrigin);
    if (parsed.pathname !== "/api/audience/forecast") return { ok: true, status: 200, headers: fetchHeaders(), json: async () => graph };
    if (parsed.searchParams.has("evidencePage")) {
      return new Promise((resolve) => { evidenceRequest = { parsed, resolve }; });
    }
    const body = toV5ForecastResponse({ query: { articleBasis: "strict" }, versions, activities: [activity([sample("publication-a")],
      { page: 1, limit: 100, samples: { total: 2, nextPage: 2 }, exclusions: { total: 0, nextPage: null } })],
      ranking: [{ id, value: 12, unit: "views", status: "complete", rank: 1 }], rankings: { total: [{ id, value: 12, unit: "views", status: "complete", rank: 1 }], "per-hour": [] } });
    return { ok: true, status: 200, headers: fetchHeaders(), json: async () => body };
  } });
  page.root.setAttribute("data-audience-read-only", "");
  vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
  page.forecastMode.value = "comparison";
  page.forecastMode.dispatch("change");
  await untilEditorUpdates(() => forecastRowFor(page, id), "the selected article forecast rendered");
  forecastRowFor(page, id).descendants().find((element) => element.tagName === "BUTTON").click();
  await untilEditorUpdates(() => page.forecastSelection.descendants().some((element) => element.dataset.audienceForecastEvidenceMore !== undefined),
    "the selected article exposes its next evidence page");
  const more = page.forecastSelection.descendants().find((element) => element.dataset.audienceForecastEvidenceMore !== undefined);
  more.click();
  await untilEditorUpdates(() => evidenceRequest, "the detail request includes the selected activity");
  assert.equal(evidenceRequest.parsed.searchParams.get("activityId"), id);
  assert.equal(evidenceRequest.parsed.searchParams.get("evidencePage"), "2");
  assert.equal(evidenceRequest.parsed.searchParams.get("articleBasis"), "strict");
  evidenceRequest.resolve({ ok: true, status: 200, headers: fetchHeaders(), json: async () => toV5ForecastResponse({ query: { articleBasis: "strict", activityId: id }, versions,
    activities: [activity([sample("publication-b")], { page: 2, limit: 100, samples: { total: 2, nextPage: null }, exclusions: { total: 0, nextPage: null } })],
    ranking: [{ id, value: 12, unit: "views", status: "complete", rank: 1 }], rankings: { total: [{ id, value: 12, unit: "views", status: "complete", rank: 1 }], "per-hour": [] } }) });
  await untilEditorUpdates(() => /publication-a/.test(forecastText(page.forecastSelection))
    && /publication-b/.test(forecastText(page.forecastSelection)), "both evidence pages remain visible");
  page.forecastMode.value = "history";
  page.forecastMode.dispatch("change");
  assert.equal(page.forecast.hidden, true);
  assert.ok(page.fetchCalls.every(({ options }) => (options.method ?? "GET") === "GET"));
});

test("candidate exclusions show registered partial values without changing samples or rates", async () => {
  const versions = { configRevision: "b".repeat(40), dataRevision: 12, calculationVersion: CALCULATION_VERSION };
  const id = "article:donde-aprendo-aws:es";
  const initialCursor = "exclusion-initial-cursor-abcdefghijklmnopqrstuvwxyz";
  const nextCursor = "exclusion-next-cursor-abcdefghijklmnopqrstuvwxyz";
  const sample = { contentId: "sample-a", publicationId: "sample-a", value: 100, unit: "views",
    startDate: "2025-01-01", endDate: "2025-01-30", languageBases: ["native", "path"], languageBasis: "mixed" };
  const firstPartial = { contentId: "partial-click", publicationId: "partial-click", knownValue: 9, value: 9, status: "partial", quantityStatus: "partial", coverage: "partial", basis: "observed",
    language: "es", timeZone: "UTC", period: { start: "2025-02-01", endExclusive: "2025-03-03" }, population: "article:donde-aprendo-aws:partial-click:es",
    unit: "clicks", reason: "partial", startDate: "2025-02-01", endDate: "2025-03-02" };
  const unknownExclusion = { contentId: "unknown-click", publicationId: "unknown-click", reason: "history-unavailable",
    startDate: "2025-03-03", endDate: "2025-04-01" };
  const secondPartial = { contentId: "partial-click-next", publicationId: "partial-click-next", value: 8, status: "partial", quantityStatus: "partial", coverage: "partial", basis: "observed",
    language: "es", timeZone: "UTC", period: { start: "2025-03-03", endExclusive: "2025-04-02" }, population: "article:donde-aprendo-aws:partial-click-next:es",
    unit: "clicks", reason: "partial", startDate: "2025-03-03", endDate: "2025-04-01" };
  const evidence = (exclusions, page, next) => ({ articleBasis: "strict", sum: 100, mean: 100, median: 100, zeros: 0,
    sampleSize: 1, samples: [sample], exclusions, outboundRates: [{ destination: "meetup", value: 0.2,
      unit: "clicks-per-view", inputUnit: "views", outputUnit: "clicks", numerator: 9, denominator: 45,
      languageBases: ["native", "path"], languageBasis: "mixed" }],
    evidencePage: { page, limit: 100, samples: { total: 1, nextPage: null },
      exclusions: { total: 3, nextPage: next ? page + 1 : null, ...(next ? { nextCursor: next } : {}) } } });
  const activity = (activityEvidence) => ({ id, type: "article", surface: "donde-aprendo-aws", language: "es", title: "Artículo AWS",
    baseline: { value: 100, sampleSize: 1, status: "complete", unit: "views", evidence: activityEvidence },
    forecast: { reach: { value: 100, status: "complete", unit: "views" }, edges: [], growth: {} } });
  const graph = { range: { start: "2026-01-01", end: "2026-02-28", language: "all" }, graph: { nodes: [], edges: [] } };
  const page = makeDashboardPage({ responseBody: graph, fetchFixture: async (url) => {
    const parsed = new URL(String(url), audienceOrigin);
    if (parsed.pathname !== "/api/audience/forecast") return { ok: true, status: 200, headers: fetchHeaders(), json: async () => graph };
    if (parsed.searchParams.get("evidenceCursor") === nextCursor) return { ok: true, status: 200, headers: fetchHeaders(), json: async () => toV5ForecastResponse({ versions,
      query: { articleBasis: "strict", activityId: id, evidenceCursor: nextCursor }, activities: [activity(evidence([secondPartial], 2, null))],
      ranking: [{ id, value: 100, unit: "views", status: "complete", rank: 1 }], rankings: { total: [{ id, value: 100, unit: "views", status: "complete", rank: 1 }], "per-hour": [] } }) };
    return { ok: true, status: 200, headers: fetchHeaders(), json: async () => toV5ForecastResponse({ versions, forecastEvidenceCursor: initialCursor,
      query: { articleBasis: "strict" }, activities: [activity(evidence([firstPartial, unknownExclusion], 1, nextCursor))],
      ranking: [{ id, value: 100, unit: "views", status: "complete", rank: 1 }], rankings: { total: [{ id, value: 100, unit: "views", status: "complete", rank: 1 }], "per-hour": [] } }) };
  } });
  page.root.setAttribute("data-audience-read-only", "");
  vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
  page.forecastMode.value = "comparison";
  page.forecastMode.dispatch("change");
  await untilEditorUpdates(() => forecastRowFor(page, id), "the forecast row rendered");
  forecastRowFor(page, id).descendants().find((element) => element.tagName === "BUTTON").click();
  await untilEditorUpdates(() => /partial-click/.test(forecastText(page.forecastSelection)), "registered partial exclusion rendered");
  const before = forecastText(page.forecastSelection);
  assert.match(before, /sample-a/);
  assert.match(before, /100 views|100 vistas/);
  assert.match(before, /0\.2/);
  assert.match(before, /9 clicks|9 clics/);
  assert.match(before, /Combined evidence|Evidencia combinada/);
  assert.match(before, /Partial|Parcial/);
  assert.match(before, /Unknown|Desconocido/);
  assert.doesNotMatch(before, /0 clicks|0 clics/);
  const more = page.forecastSelection.descendants().find((element) => element.dataset.audienceForecastEvidenceMore !== undefined);
  assert.ok(more, "exclusion pagination remains available");
  more.click();
  await untilEditorUpdates(() => /partial-click-next/.test(forecastText(page.forecastSelection)), "the exclusion continuation rendered");
  const request = new URL(page.fetchCalls.at(-1).url, audienceOrigin).searchParams;
  assert.equal(request.get("evidenceCursor"), nextCursor);
  const after = forecastText(page.forecastSelection);
  assert.match(after, /sample-a/);
  assert.match(after, /0\.2/);
  assert.match(after, /8 clicks|8 clics/);
  assert.match(after, /9 clicks|9 clics/);
  assert.equal(forecastRowFor(page, id).getAttribute("data-selected"), "true");
  assert.ok(page.fetchCalls.every(({ options }) => (options.method ?? "GET") === "GET"));
});

test("compact comparison evidence fetches page one only after article selection", async () => {
  const versions = { configRevision: "d".repeat(40), dataRevision: 9, calculationVersion: CALCULATION_VERSION };
  const id = "article:aws-for-engineers:en";
  const initialCursor = "initial-forecast-cursor-abcdefghijklmnopqrstuvwxyz";
  const cursor = "signed-forecast-cursor-abcdefghijklmnopqrstuvwxyz";
  const sample = (contentId) => ({ contentId, publicationId: contentId, value: 8, unit: "views", startDate: "2025-02-01", endDate: "2025-03-02" });
  const evidence = (samples, page, nextPage) => ({ articleBasis: "estimated", sum: 8, median: 8, zeros: 0,
    samples, exclusions: [], evidencePage: { page, limit: 100,
      samples: { total: 2, nextPage: nextPage === 2 ? null : nextPage, ...(nextPage === 2 ? { nextCursor: cursor } : {}) },
      exclusions: { total: 0, nextPage: null } } });
  const activity = (baselineEvidence) => ({ id, type: "article", surface: "aws-for-engineers", language: "en", title: "AWS article",
    baseline: { value: 8, sampleSize: 2, status: "estimated", unit: "views", evidence: baselineEvidence },
    forecast: { reach: { value: 8, status: "estimated", unit: "views" }, edges: [], growth: {} } });
  const graph = { range: { start: "2026-01-01", end: "2026-02-28", language: "all" }, graph: { nodes: [], edges: [] } };
  const page = makeDashboardPage({ responseBody: graph, fetchFixture: async (url) => {
    const parsed = new URL(String(url), audienceOrigin);
    if (parsed.pathname !== "/api/audience/forecast") return { ok: true, status: 200, headers: fetchHeaders(), json: async () => graph };
    const articlePage = parsed.searchParams.get("evidencePage");
    const articleCursor = parsed.searchParams.get("evidenceCursor");
    if (articlePage === "1" || articleCursor === initialCursor) return { ok: true, status: 200, headers: fetchHeaders(), json: async () => toV5ForecastResponse({ versions,
      query: { articleBasis: "estimated", activityId: id, evidencePage: 1 }, activities: [activity(evidence([sample("sample-a")], 1, 2))],
      ranking: [{ id, value: 8, status: "estimated", unit: "views", rank: 1 }], rankings: { total: [{ id, value: 8, status: "estimated", unit: "views", rank: 1 }], "per-hour": [] } }) };
    if (articleCursor === cursor) return { ok: true, status: 200, headers: fetchHeaders(), json: async () => toV5ForecastResponse({ versions,
      query: { articleBasis: "estimated", activityId: id, evidenceCursor: cursor }, activities: [activity(evidence([sample("sample-b")], 2, null))],
      ranking: [{ id, value: 8, status: "estimated", unit: "views", rank: 1 }], rankings: { total: [{ id, value: 8, status: "estimated", unit: "views", rank: 1 }], "per-hour": [] } }) };
    return { ok: true, status: 200, headers: fetchHeaders(), json: async () => toV5ForecastResponse({ versions, forecastEvidenceCursor: initialCursor, query: { articleBasis: "estimated" },
      activities: [activity({ articleBasis: "estimated", sum: 16, median: 8, zeros: 0, evidencePage: { page: 1, limit: 100,
        samples: { total: 2, nextPage: 1 }, exclusions: { total: 0, nextPage: null } } })],
      ranking: [{ id, value: 8, status: "estimated", unit: "views", rank: 1 }], rankings: { total: [{ id, value: 8, status: "estimated", unit: "views", rank: 1 }], "per-hour": [] } }) };
  } });
  page.root.setAttribute("data-audience-read-only", "");
  page.forecast.appendChild(new Element({ tagName: "select", value: "estimated", ownerDocument: page.context.document,
    dataset: { audienceArticleBasis: "" } }));
  vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
  page.forecastMode.value = "comparison";
  page.forecastMode.dispatch("change");
  await untilEditorUpdates(() => forecastRowFor(page, id), "compact article comparison rendered");
  forecastRowFor(page, id).descendants().find((element) => element.tagName === "BUTTON").click();
  await untilEditorUpdates(() => page.fetchCalls.some(({ url }) => new URL(url, audienceOrigin).searchParams.get("evidenceCursor") === initialCursor),
    "selecting the article requests its first evidence page");
  const first = new URL(page.fetchCalls.at(-1).url, audienceOrigin).searchParams;
  assert.equal(first.get("activityId"), id);
  assert.equal(first.get("articleBasis"), "estimated");
  assert.equal(first.get("evidenceCursor"), initialCursor);
  assert.equal(first.get("evidencePage"), null);
  assert.equal(first.get("configRevision"), versions.configRevision);
  assert.equal(first.get("dataRevision"), String(versions.dataRevision));
  assert.equal(first.get("calculationVersion"), String(versions.calculationVersion));
  await untilEditorUpdates(() => /sample-a/.test(forecastText(page.forecastSelection)), "the initial evidence page rendered");
  const more = page.forecastSelection.descendants().find((element) => element.dataset.audienceForecastEvidenceMore !== undefined);
  more.click();
  await untilEditorUpdates(() => page.fetchCalls.some(({ url }) => new URL(url, audienceOrigin).searchParams.get("evidenceCursor") === cursor),
    "the selected article requests its signed evidence continuation");
  const continuation = new URL(page.fetchCalls.at(-1).url, audienceOrigin).searchParams;
  assert.equal(continuation.get("evidenceCursor"), cursor);
});

test("selected C5 forecast detail overlays compact evidence metadata", async () => {
  const versions = { configRevision: "r".repeat(40), dataRevision: 14, calculationVersion: CALCULATION_VERSION };
  const id = "article:personal-site:en";
  const initialCursor = "selected-evidence-initial-abcdefghijklmnopqrstuvwxyz";
  const range = { start: "2026-01-01", end: "2026-01-31", language: "all" };
  const arrival = { destination: "caylent", source: "personal-site", language: "en", value: 7, unit: "sessions",
    status: "partial", quantityStatus: "partial", coverage: "complete", basis: "observed",
    timeZone: "UTC", windowTimeZone: "UTC", languageRole: "landing-content", languageBases: ["selection"], languageBasis: "selection",
    population: { kind: "destination-referral-sessions", source: "personal-site", destination: "caylent", referringArticle: "unidentified" },
    period: { intervals: [{ start: "2026-01-01", endExclusive: "2026-01-31" }] }, observedAt: "2026-02-01T00:00:00Z",
    reason: "arrival-lacks-article-attribution", reasons: ["null-quantity"] };
  const activity = (evidence) => ({ id, type: "article", surface: "personal-site", language: "en", title: "Measured article",
    baseline: { value: 12, sampleSize: 1, status: "complete", unit: "views", evidence },
    forecast: { reach: { value: 12, status: "complete", unit: "views" }, edges: [], growth: {} } });
  const compactEvidence = { articleBasis: "strict", sum: 7, median: 7, zeros: 0,
    evidencePage: { page: 1, limit: 100, initialCursor, samples: { total: 1, nextPage: 1 }, exclusions: { total: 0, nextPage: null } } };
  const detailEvidence = { ...compactEvidence, arrivals: [arrival] };
  const query = { horizon: 30, language: "all", metric: "reach", sort: "total", articleBasis: "strict" };
  const graph = { range, versions, graph: { nodes: [], edges: [] } };
  let evidenceRequests = 0;
  const page = makeDashboardPage({ locale: "en", responseBody: graph, fetchFixture: async (url) => {
    const parsed = new URL(String(url), audienceOrigin);
    if (parsed.pathname !== "/api/audience/forecast") return { ok: true, status: 200, headers: fetchHeaders(), json: async () => graph };
    const detail = parsed.searchParams.has("activityId");
    if (detail) evidenceRequests += 1;
    const body = toV5ForecastResponse({ versions, query: detail ? { ...query, activityId: id, evidenceCursor: initialCursor } : query,
      forecastEvidenceCursor: initialCursor, activities: [activity(detail ? detailEvidence : compactEvidence)],
      ranking: [{ id, value: 12, unit: "views", status: "complete", rank: 1 }],
      rankings: { total: [{ id, value: 12, unit: "views", status: "complete", rank: 1 }], "per-hour": [] } });
    return { ok: true, status: 200, headers: fetchHeaders(), json: async () => body };
  } });
  page.root.setAttribute("data-audience-read-only", "");
  page.forecast.appendChild(new Element({ tagName: "select", value: "strict", ownerDocument: page.context.document,
    dataset: { audienceArticleBasis: "" } }));
  vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
  page.forecastMode.value = "comparison";
  page.forecastMode.dispatch("change");
  await untilEditorUpdates(() => forecastRowFor(page, id), "compact C5 forecast row rendered");
  forecastRowFor(page, id).descendants().find((element) => element.tagName === "BUTTON").click();
  const more = page.forecastSelection.descendants().find((element) => element.dataset.audienceForecastEvidenceMore !== undefined);
  assert.ok(more, "selected C5 compact summary exposes detail evidence loading");
  more.click();
  await untilEditorUpdates(() => evidenceRequests >= 1, "selected C5 evidence detail requested");
  await untilEditorUpdates(() => /7 sessions/.test(forecastText(page.forecastSelection)), "selected arrivals are visible from detail evidence");
  const selectedText = forecastText(page.forecastSelection);
  assert.match(selectedText, /7 sessions/);
  assert.equal((selectedText.match(/7 sessions/g) || []).length, 1);
  assert.match(selectedText, /Partial/);
  assert.match(selectedText, /Complete/);
  assert.match(selectedText, /arrival|source rows|article/i);
});

test("selected C5 arrivals show their own destination context in both locales", async () => {
  const versions = { configRevision: "c".repeat(40), dataRevision: 15, calculationVersion: CALCULATION_VERSION };
  const id = "article:personal-site:en";
  const initialCursor = "selected-arrival-context-abcdefghijklmnopqrstuvwxyz";
  const range = { start: "2026-01-01", end: "2026-01-31", language: "all" };
  const activity = (evidence) => ({ id, type: "article", surface: "personal-site", language: "en", title: "Measured article",
    baseline: { value: 12, sampleSize: 1, status: "complete", unit: "views", evidence },
    forecast: { reach: { value: 12, status: "complete", unit: "views" }, edges: [], growth: {} } });
  const compactEvidence = { articleBasis: "strict", sum: 7, median: 7, zeros: 0,
    evidencePage: { page: 1, limit: 100, initialCursor, samples: { total: 1, nextPage: 1 }, exclusions: { total: 0, nextPage: null } } };
  const arrival = { destination: "personal-site", source: "caylent", language: "en", value: 7, unit: "sessions",
    status: "partial", quantityStatus: "partial", coverage: "complete", basis: "observed",
    timeZone: "UTC", windowTimeZone: "America/Argentina/Cordoba", languageRole: "landing-content",
    languageBases: ["native", "path"], languageBasis: "mixed",
    population: { kind: "destination-referral-sessions", source: "caylent", destination: "personal-site", referringArticle: "unidentified" },
    period: { intervals: [{ start: "2026-01-01", endExclusive: "2026-01-03" }, { start: "2026-01-05", endExclusive: "2026-01-07" }] },
    observedAt: "2026-02-01T00:00:00Z", reason: "arrival-lacks-article-attribution", reasons: ["null-quantity"] };
  const scenarios = [
    { name: "complete context", measurement: arrival },
    { name: "missing window time zone", measurement: ((copy) => { delete copy.windowTimeZone; return copy; })({ ...arrival }) },
    { name: "unknown without report", measurement: { ...arrival, value: null, status: "unknown", quantityStatus: "unknown", coverage: "unknown", observedAt: null, reason: "arrival-coverage-missing", reasons: [] } },
    { name: "native UTC observation", measurement: { ...arrival, observedAt: "2026-12-10 16:21:43.472" } },
    { name: "native UTC seconds", measurement: { ...arrival, observedAt: "2026-01-31 12:00:00" } },
    { name: "native UTC microseconds", measurement: { ...arrival, observedAt: "2026-01-31 12:00:00.123456" } },
    { name: "legacy language basis", measurement: { ...arrival, languageBasis: "legacy", languageBases: ["legacy"] } },
    { name: "measured without observation time", measurement: { ...arrival, observedAt: null } }
  ];
  for (const locale of ["en", "es"]) {
    for (const scenario of scenarios) {
      let evidenceRequests = 0;
      const graph = { range, versions, graph: { nodes: [], edges: [] } };
      const page = makeDashboardPage({ locale, responseBody: graph, fetchFixture: async (url) => {
        const parsed = new URL(String(url), audienceOrigin);
        if (parsed.pathname !== "/api/audience/forecast") return { ok: true, status: 200, headers: fetchHeaders(), json: async () => graph };
        const detail = parsed.searchParams.has("activityId");
        if (detail) evidenceRequests += 1;
        const evidence = detail ? { ...compactEvidence, arrivals: [scenario.measurement] } : compactEvidence;
        const body = toV5ForecastResponse({ versions, query: detail ? { horizon: 30, language: "all", metric: "reach", sort: "total", articleBasis: "strict", activityId: id, evidenceCursor: initialCursor } : { horizon: 30, language: "all", metric: "reach", sort: "total", articleBasis: "strict" },
          forecastEvidenceCursor: initialCursor, activities: [activity(evidence)], ranking: [{ id, value: 12, unit: "views", status: "complete", rank: 1 }],
          rankings: { total: [{ id, value: 12, unit: "views", status: "complete", rank: 1 }], "per-hour": [] } });
        return { ok: true, status: 200, headers: fetchHeaders(), json: async () => body };
      } });
      page.root.setAttribute("data-audience-read-only", "");
      page.forecast.appendChild(new Element({ tagName: "select", value: "strict", ownerDocument: page.context.document,
        dataset: { audienceArticleBasis: "" } }));
      vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
      page.forecastMode.value = "comparison";
      page.forecastMode.dispatch("change");
      await untilEditorUpdates(() => forecastRowFor(page, id), `${locale} ${scenario.name} compact forecast row rendered`);
      forecastRowFor(page, id).descendants().find((element) => element.tagName === "BUTTON").click();
      await untilEditorUpdates(() => evidenceRequests >= 1, `${locale} ${scenario.name} detail evidence requested`);
      await untilEditorUpdates(() => page.forecastSelection.descendants().some((element) => element.tagName === "LI"),
        `${locale} ${scenario.name} arrival evidence rendered`);
      const arrivalText = page.forecastSelection.descendants().filter((element) => element.tagName === "LI").map((element) => element.textContent).join(" ");
      if (scenario.name === "complete context") {
        assert.match(arrivalText, locale === "es" ? /7 sesiones, Estado: Parcial, Cobertura: Completa/ : /7 sessions, Status: Partial, Coverage: Complete/);
        assert.match(arrivalText, locale === "es" ? /Base: Observado/ : /Basis: Observed/);
        assert.match(arrivalText, locale === "es" ? /Idioma del contenido: Inglés/ : /Content language: English/);
        assert.match(arrivalText, locale === "es" ? /Rol del idioma: Contenido de llegada/ : /Language role: Landing content/);
        assert.match(arrivalText, locale === "es" ? /Base del idioma: Evidencia combinada \(señal del idioma nativo, ruta de publicación\)/ : /Language basis: Combined evidence \(native language signal, publication path\)/);
        assert.doesNotMatch(arrivalText, /landing-content|destination-referral-sessions|Language basis: mixed|Base del idioma: mixed/);
        assert.match(arrivalText, locale === "es" ? /Caylent -> guilleojeda\.com/ : /caylent \(Caylent\) -> personal-site \(guilleojeda\.com\)/);
        assert.match(arrivalText, locale === "es" ? /Artículo de procedencia: Artículo de procedencia desconocido/ : /Referring article: Unknown referring article/);
        assert.match(arrivalText, locale === "es" ? /Tipo de población: Sesiones de referencia del destino/ : /Population kind: Destination referral sessions/);
        assert.match(arrivalText, locale === "es" ? /Zona del destino: UTC/ : /Destination time zone: UTC/);
        assert.match(arrivalText, /America\/Argentina\/Cordoba/);
        assert.match(arrivalText, locale === "es" ? /2026-01-01 a 2026-01-03 \(exclusivo\); 2026-01-05 a 2026-01-07 \(exclusivo\)/ : /2026-01-01 to 2026-01-03 \(exclusive\); 2026-01-05 to 2026-01-07 \(exclusive\)/);
        assert.match(arrivalText, /2026-02-01T00:00:00Z/);
        assert.match(arrivalText, locale === "es" ? /Motivo: Algunas filas de origen no tienen una cantidad confirmada/ : /Reason: Some source rows have no confirmed quantity/);
        assert.match(arrivalText, locale === "es" ? /Atribución: Se desconoce el artículo de procedencia/ : /Attribution: The referring article is unknown/);
      } else if (scenario.name === "native UTC observation") {
        assert.match(arrivalText, locale === "es" ? /Última observación \(UTC\): 2026-12-10T16:21:43\.472Z/ : /Last observation \(UTC\): 2026-12-10T16:21:43\.472Z/);
        assert.doesNotMatch(arrivalText, /2026-02-01T00:00:00Z/);
      } else if (scenario.name === "native UTC seconds") {
        assert.match(arrivalText, locale === "es" ? /Última observación \(UTC\): 2026-01-31T12:00:00Z/ : /Last observation \(UTC\): 2026-01-31T12:00:00Z/);
      } else if (scenario.name === "native UTC microseconds") {
        assert.match(arrivalText, locale === "es" ? /Última observación \(UTC\): 2026-01-31T12:00:00\.123456Z/ : /Last observation \(UTC\): 2026-01-31T12:00:00\.123456Z/);
      } else if (scenario.name === "legacy language basis") {
        assert.match(arrivalText, locale === "es" ? /Base del idioma: Origen del idioma no registrado \(origen del idioma no registrado\)/ : /Language basis: Language origin not recorded \(language origin not recorded\)/);
      } else if (scenario.name === "unknown without report") {
        assert.match(arrivalText, /Unknown|Desconocido/);
        assert.match(arrivalText, locale === "es" ? /Última observación \(UTC\): Desconocido/ : /Last observation \(UTC\): Unknown/);
        assert.doesNotMatch(arrivalText, /2026-02-01/);
      } else {
        assert.match(arrivalText, /medición está incompleta|measurement is incomplete/i);
        assert.doesNotMatch(arrivalText, /7 sessions|7 sesiones/);
      }
    }
  }
});

test("article evidence uses the summary cursor across same-version A-B-A cuts", async () => {
  const versions = { configRevision: "f".repeat(40), dataRevision: 11, calculationVersion: CALCULATION_VERSION };
  const id = "article:aws-for-engineers:en";
  const cursors = { a: "summary-cursor-a-abcdefghijklmnopqrstuvwxyz", b: "summary-cursor-b-abcdefghijklmnopqrstuvwxyz", c: "summary-cursor-c-abcdefghijklmnopqrstuvwxyz" };
  const summaryRequests = [];
  const evidenceRequests = [];
  const graph = { range: { start: "2026-01-01", end: "2026-02-28", language: "all" }, graph: { nodes: [], edges: [] } };
  const activity = (evidence) => ({ id, type: "article", surface: "aws-for-engineers", language: "en", title: "AWS article",
    baseline: { value: 8, sampleSize: 2, status: "complete", unit: "views", evidence },
    forecast: { reach: { value: 8, status: "complete", unit: "views" }, edges: [], growth: {} } });
  const summary = (cursor, cutAt) => toV5ForecastResponse({ versions, cutAt, forecastEvidenceCursor: cursor, query: { articleBasis: "strict" }, activities: [activity({ articleBasis: "strict", sum: 8,
    median: 8, zeros: 0, evidencePage: { page: 1, limit: 100,
      samples: { total: 2, nextPage: 1 }, exclusions: { total: 0, nextPage: null } } })],
    ranking: [{ id, value: 8, status: "complete", unit: "views", rank: 1 }], rankings: { total: [{ id, value: 8, status: "complete", unit: "views", rank: 1 }], "per-hour": [] } });
  const detail = (sampleId, cursor) => toV5ForecastResponse({ versions, cutAt: "2026-12-14T00:00:00.000Z", query: { articleBasis: "strict", activityId: id },
    activities: [activity({ articleBasis: "strict", sum: 8, median: 8, zeros: 0,
      samples: [{ contentId: sampleId, publicationId: sampleId, value: 8, unit: "views", startDate: "2025-02-01", endDate: "2025-03-02" }],
      exclusions: [], evidencePage: { page: 1, limit: 100, samples: { total: 2, nextPage: 2, nextCursor: cursor }, exclusions: { total: 0, nextPage: null } } })],
    ranking: [{ id, value: 8, status: "complete", unit: "views", rank: 1 }], rankings: { total: [{ id, value: 8, status: "complete", unit: "views", rank: 1 }], "per-hour": [] } });
  const page = makeDashboardPage({ responseBody: graph, fetchFixture: async (url) => {
    const parsed = new URL(String(url), audienceOrigin);
    if (parsed.pathname !== "/api/audience/forecast") return { ok: true, status: 200, headers: fetchHeaders(), json: async () => graph };
    const cursor = parsed.searchParams.get("evidenceCursor");
    if (cursor) return new Promise((resolve) => evidenceRequests.push({ cursor, parsed, resolve }));
    return new Promise((resolve) => summaryRequests.push({ parsed, resolve }));
  } });
  page.root.setAttribute("data-audience-read-only", "");
  const basis = page.forecast.appendChild(new Element({ tagName: "select", value: "strict", ownerDocument: page.context.document,
    dataset: { audienceArticleBasis: "" } }));
  vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
  page.forecastMode.value = "comparison";
  page.forecastMode.dispatch("change");
  await untilEditorUpdates(() => summaryRequests.length === 1, "the first summary request is pending");
  summaryRequests.shift().resolve({ ok: true, status: 200, headers: fetchHeaders(), json: async () => summary(cursors.a, "2026-12-13T23:59:00.000Z") });
  await untilEditorUpdates(() => forecastRowFor(page, id), "the first compact summary rendered");
  forecastRowFor(page, id).descendants().find((element) => element.tagName === "BUTTON").click();
  await untilEditorUpdates(() => evidenceRequests.some(({ cursor }) => cursor === cursors.a), "the first evidence uses its summary cursor");
  const firstEvidence = evidenceRequests.find(({ cursor }) => cursor === cursors.a);
  assert.equal(firstEvidence.parsed.searchParams.get("configRevision"), versions.configRevision);
  firstEvidence.resolve({ ok: true, status: 200, headers: fetchHeaders(), json: async () => detail("sample-a", "next-a") });
  await untilEditorUpdates(() => /sample-a/.test(forecastText(page.forecastSelection)), "the first evidence rendered");

  basis.value = "estimated";
  basis.dispatch("change");
  await untilEditorUpdates(() => summaryRequests.length === 1, "the second summary request is pending");
  summaryRequests.shift().resolve({ ok: true, status: 200, headers: fetchHeaders(), json: async () => summary(cursors.b, "2026-12-14T00:01:00.000Z") });
  await untilEditorUpdates(() => evidenceRequests.some(({ cursor }) => cursor === cursors.b), "the second evidence uses its new summary cursor");

  basis.value = "strict";
  basis.dispatch("change");
  await untilEditorUpdates(() => summaryRequests.length === 1, "the third summary request is pending");
  summaryRequests.shift().resolve({ ok: true, status: 200, headers: fetchHeaders(), json: async () => summary(cursors.c, "2026-12-14T00:02:00.000Z") });
  await untilEditorUpdates(() => evidenceRequests.some(({ cursor }) => cursor === cursors.c), "the third evidence uses its new summary cursor");
  const thirdEvidence = evidenceRequests.find(({ cursor }) => cursor === cursors.c);
  thirdEvidence.resolve({ ok: true, status: 200, headers: fetchHeaders(), json: async () => detail("sample-c", "next-c") });
  await untilEditorUpdates(() => /sample-c/.test(forecastText(page.forecastSelection)), "the newest evidence rendered");
  const secondEvidence = evidenceRequests.find(({ cursor }) => cursor === cursors.b);
  secondEvidence.resolve({ ok: true, status: 200, headers: fetchHeaders(), json: async () => detail("sample-b", "next-b") });
  await new Promise((resolve) => setImmediate(resolve));
  assert.match(forecastText(page.forecastSelection), /sample-c/);
  assert.doesNotMatch(forecastText(page.forecastSelection), /sample-b/);
});

test("stale forecast evidence shows a whole-forecast refresh action", async () => {
  const versions = { configRevision: "e".repeat(40), dataRevision: 10, calculationVersion: CALCULATION_VERSION };
  const id = "article:aws-for-engineers:en";
  const activity = { id, type: "article", surface: "aws-for-engineers", language: "en", title: "AWS article",
    baseline: { value: 8, sampleSize: 1, status: "complete", unit: "views", evidence: {
      articleBasis: "strict", sum: 8, median: 8, zeros: 0,
      samples: [{ contentId: "summary-sample", publicationId: "summary-sample", value: 8, unit: "views" }], exclusions: [],
      evidencePage: { page: 1, limit: 100, samples: { total: 1, nextPage: 2 }, exclusions: { total: 0, nextPage: null } } } },
    forecast: { reach: { value: 8, status: "complete", unit: "views" }, edges: [], growth: {} } };
  const graph = { range: { start: "2026-01-01", end: "2026-02-28", language: "all" }, graph: { nodes: [], edges: [] } };
  for (const moveFocus of [false, true]) {
    const page = makeDashboardPage({ responseBody: graph, fetchFixture: async (url) => {
      const parsed = new URL(String(url), audienceOrigin);
      if (parsed.pathname !== "/api/audience/forecast") return { ok: true, status: 200, headers: fetchHeaders(), json: async () => graph };
      if (parsed.searchParams.has("evidencePage")) return { ok: false, status: 409, headers: fetchHeaders(), json: async () => ({ error: "forecast-changed" }) };
      return { ok: true, status: 200, headers: fetchHeaders(), json: async () => toV5ForecastResponse({ versions,
        query: { articleBasis: "strict" }, activities: [activity],
        ranking: [{ id, value: 8, status: "complete", unit: "views", rank: 1 }], rankings: { total: [{ id, value: 8, status: "complete", unit: "views", rank: 1 }], "per-hour": [] } }) };
    } });
    page.root.setAttribute("data-audience-read-only", "");
    vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
    page.forecastMode.value = "comparison";
    page.forecastMode.dispatch("change");
    await untilEditorUpdates(() => forecastRowFor(page, id), "the forecast row rendered");
    forecastRowFor(page, id).descendants().find((element) => element.tagName === "BUTTON").click();
    await untilEditorUpdates(() => page.forecastSelection.descendants().some((element) => element.dataset.audienceForecastEvidenceMore !== undefined),
      "the selected evidence exposes a continuation");
    const more = page.forecastSelection.descendants().find((element) => element.dataset.audienceForecastEvidenceMore !== undefined);
    more.focus();
    more.click();
    let movedFocusControl = null;
    if (moveFocus) {
      movedFocusControl = page.forecast.appendChild(new Element({ tagName: "button", ownerDocument: page.context.document }));
      movedFocusControl.focus();
    }
    await untilEditorUpdates(() => page.forecastSelection.descendants().some((element) => element.dataset.audienceForecastEvidenceRefresh !== undefined),
      "a stale evidence cut offers a whole-forecast refresh");
    const refresh = page.forecastSelection.descendants().find((element) => element.dataset.audienceForecastEvidenceRefresh !== undefined);
    assert.ok(page.forecastSelection.descendants().some((element) => element.getAttribute("data-state") === "conflict"));
    assert.equal(page.forecastSelection.descendants().some((element) => element.dataset.audienceForecastEvidenceRetry !== undefined), false,
      "a stale cut uses whole-forecast refresh instead of an evidence retry");
    assert.equal(page.context.document.activeElement, moveFocus ? movedFocusControl : refresh,
      moveFocus ? "a stale response does not steal moved focus" : "a stale response focuses the visible reload");
    const before = page.fetchCalls.filter(({ url }) => {
      const parsed = new URL(url, audienceOrigin);
      return parsed.pathname === "/api/audience/forecast" && !parsed.searchParams.has("evidencePage");
    }).length;
    refresh.click();
    await untilEditorUpdates(() => page.fetchCalls.filter(({ url }) => {
      const parsed = new URL(url, audienceOrigin);
      return parsed.pathname === "/api/audience/forecast" && !parsed.searchParams.has("evidencePage");
    }).length > before, "the refresh starts a new forecast cut");
    const request = new URL(page.fetchCalls.at(-1).url, audienceOrigin).searchParams;
    assert.equal(request.get("activityId"), null);
  }
});

test("article evidence retries the same failed page and preserves selected data in both locales", async () => {
  const versions = { configRevision: "a".repeat(40), dataRevision: 14, calculationVersion: CALCULATION_VERSION };
  const id = "article:retry-evidence:en";
  const initialCursor = "retry-initial-cursor-abcdefghijklmnopqrstuvwxyz";
  const continuationCursor = "retry-continuation-cursor-abcdefghijklmnopqrstuvwxyz";
  const sample = (contentId) => ({ contentId, publicationId: contentId, value: 8, unit: "views",
    startDate: "2026-01-01", endDate: "2026-01-30" });
  const activity = (evidence) => ({ id, type: "article", surface: "aws-for-engineers", language: "en", title: "Retry article",
    baseline: { value: 8, sampleSize: 1, status: "complete", unit: "views", evidence },
    forecast: { reach: { value: 8, status: "complete", unit: "views" }, edges: [], growth: {} } });
  const ranking = { id, value: 8, unit: "views", status: "complete", rank: 1 };
  const summary = (scenario) => {
    const evidence = { articleBasis: "strict", sum: 8, median: 8, zeros: 0 };
    if (scenario === "initial-503") {
      evidence.evidencePage = { page: 1, limit: 100, samples: { total: 1, nextPage: 1, nextCursor: initialCursor }, exclusions: { total: 0, nextPage: null } };
    } else {
      evidence.samples = [sample("summary-sample")];
      evidence.exclusions = [];
      evidence.evidencePage = { page: 1, limit: 100, samples: { total: 2, nextPage: 2, nextCursor: continuationCursor }, exclusions: { total: 0, nextPage: null } };
    }
    return toV5ForecastResponse({ versions, forecastEvidenceCursor: scenario === "initial-503" ? initialCursor : null,
      query: { articleBasis: "strict" }, activities: [activity(evidence)], ranking: [ranking], rankings: { total: [ranking], "per-hour": [ranking] } });
  };
  const detail = (scenario) => {
    const evidence = { articleBasis: "strict", sum: scenario === "initial-503" ? 8 : 16, median: 8, zeros: 0,
      samples: [sample(scenario === "initial-503" ? "initial-success" : "continuation-success")], exclusions: [],
      evidencePage: { page: scenario === "initial-503" ? 1 : 2, limit: 100, samples: { total: scenario === "initial-503" ? 1 : 2, nextPage: null }, exclusions: { total: 0, nextPage: null } } };
    return toV5ForecastResponse({ versions, query: { articleBasis: "strict", activityId: id }, activities: [activity(evidence)], ranking: [ranking], rankings: { total: [ranking], "per-hour": [ranking] } });
  };

  for (const locale of ["en", "es"]) {
    for (const scenario of ["initial-503", "continuation-network"]) {
      const evidenceRequests = [];
      const graph = { range: { start: "2026-01-01", end: "2026-02-28", language: "all" }, graph: { nodes: [], edges: [] } };
      const page = makeDashboardPage({ locale, responseBody: graph, fetchFixture: async (url) => {
        const parsed = new URL(String(url), audienceOrigin);
        if (parsed.pathname !== "/api/audience/forecast") return { ok: true, status: 200, headers: fetchHeaders(), json: async () => graph };
        if (!parsed.searchParams.has("activityId")) return { ok: true, status: 200, headers: fetchHeaders(), json: async () => summary(scenario) };
        evidenceRequests.push(parsed);
        if (scenario === "initial-503" && evidenceRequests.length === 1) {
          return { ok: false, status: 503, headers: fetchHeaders(), json: async () => ({ error: "database-busy" }) };
        }
        if (scenario === "continuation-network" && evidenceRequests.length === 1) throw new Error("network unavailable");
        return { ok: true, status: 200, headers: fetchHeaders(), json: async () => detail(scenario) };
      } });
      page.root.setAttribute("data-audience-read-only", "");
      vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
      page.forecastMode.value = "comparison";
      page.forecastMode.dispatch("change");
      await untilEditorUpdates(() => forecastRowFor(page, id), `${locale} ${scenario} forecast row rendered`);
      forecastRowFor(page, id).descendants().find((element) => element.tagName === "BUTTON").click();

      if (scenario === "continuation-network") {
        await untilEditorUpdates(() => /summary-sample/.test(forecastText(page.forecastSelection)), `${locale} continuation sample rendered`);
        const more = page.forecastSelection.descendants().find((element) => element.dataset.audienceForecastEvidenceMore !== undefined);
        assert.ok(more, `${locale} continuation exposes a load button`);
        more.focus();
        more.click();
      }
      await untilEditorUpdates(() => evidenceRequests.length === 1
        && page.forecastSelection.descendants().some((element) => element.dataset.audienceForecastEvidenceRetry !== undefined),
      `${locale} ${scenario} exposes manual evidence retry`);
      const failedUrl = evidenceRequests[0].toString();
      const retry = page.forecastSelection.descendants().find((element) => element.dataset.audienceForecastEvidenceRetry !== undefined);
      retry.focus();
      retry.click();
      await untilEditorUpdates(() => evidenceRequests.length === 2 && /initial-success|continuation-success/.test(forecastText(page.forecastSelection)),
        `${locale} ${scenario} retries and renders the evidence`);
      assert.equal(evidenceRequests[1].toString(), failedUrl, `${locale} ${scenario} retries the same signed page`);
      assert.equal(page.forecastSelection.descendants().some((element) => element.dataset.audienceForecastEvidenceRetry !== undefined), false);
      assert.equal(page.forecastSelection.descendants().some((element) => element.getAttribute("data-state") === "conflict"), false);
      if (scenario === "continuation-network") assert.match(forecastText(page.forecastSelection), /summary-sample/);
      assert.ok(page.fetchCalls.every(({ options }) => (options.method ?? "GET") === "GET"), `${locale} remains read-only`);
    }
  }
});

test("article evidence retry focus follows completion without stealing focus or accepting late mode responses", async () => {
  const versions = { configRevision: "b".repeat(40), dataRevision: 15, calculationVersion: CALCULATION_VERSION };
  const id = "article:retry-focus:en";
  const initialCursor = "focus-initial-cursor-abcdefghijklmnopqrstuvwxyz";
  const continuationCursor = "focus-continuation-cursor-abcdefghijklmnopqrstuvwxyz";
  const sample = (contentId) => ({ contentId, publicationId: contentId, value: 8, unit: "views",
    startDate: "2026-01-01", endDate: "2026-01-30" });
  const activity = (evidence) => ({ id, type: "article", surface: "aws-for-engineers", language: "en", title: "Focus article",
    baseline: { value: 8, sampleSize: 1, status: "complete", unit: "views", evidence },
    forecast: { reach: { value: 8, status: "complete", unit: "views" }, edges: [], growth: {} } });
  const ranking = { id, value: 8, unit: "views", status: "complete", rank: 1 };
  const makePage = ({ locale, initial }) => {
    const evidenceRequests = [];
    const resolvers = [];
    const graph = { range: { start: "2026-01-01", end: "2026-02-28", language: "all" }, graph: { nodes: [], edges: [] } };
    const summaryEvidence = initial
      ? { articleBasis: "strict", sum: 8, median: 8, zeros: 0,
          evidencePage: { page: 1, limit: 100, samples: { total: 1, nextPage: 1, nextCursor: initialCursor }, exclusions: { total: 0, nextPage: null } } }
      : { articleBasis: "strict", sum: 8, median: 8, zeros: 0, samples: [sample("summary-sample")], exclusions: [],
          evidencePage: { page: 1, limit: 100, samples: { total: 2, nextPage: 2, nextCursor: continuationCursor }, exclusions: { total: 0, nextPage: null } } };
    const summary = toV5ForecastResponse({ versions, forecastEvidenceCursor: initial ? initialCursor : null, query: { articleBasis: "strict" },
      activities: [activity(summaryEvidence)], ranking: [ranking], rankings: { total: [ranking], "per-hour": [ranking] } });
    const detailEvidence = { articleBasis: "strict", sum: initial ? 8 : 16, median: 8, zeros: 0,
      samples: [sample(initial ? "initial-success" : "continuation-success")], exclusions: [],
      evidencePage: { page: initial ? 1 : 2, limit: 100, samples: { total: initial ? 1 : 2, nextPage: null }, exclusions: { total: 0, nextPage: null } } };
    const detail = toV5ForecastResponse({ versions, query: { articleBasis: "strict", activityId: id }, activities: [activity(detailEvidence)],
      ranking: [ranking], rankings: { total: [ranking], "per-hour": [ranking] } });
    const page = makeDashboardPage({ locale, responseBody: graph, fetchFixture: async (url) => {
      const parsed = new URL(String(url), audienceOrigin);
      if (parsed.pathname !== "/api/audience/forecast") return { ok: true, status: 200, headers: fetchHeaders(), json: async () => graph };
      if (!parsed.searchParams.has("activityId")) return { ok: true, status: 200, headers: fetchHeaders(), json: async () => summary };
      evidenceRequests.push(parsed);
      return new Promise((resolve) => resolvers.push(resolve));
    } });
    page.root.setAttribute("data-audience-read-only", "");
    vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
    return { page, detail, evidenceRequests, resolvers };
  };
  const failedResponse = () => ({ ok: false, status: 503, headers: fetchHeaders(), json: async () => ({ error: "database-busy" }) });
  const successResponse = (detail) => ({ ok: true, status: 200, headers: fetchHeaders(), json: async () => detail });

  for (const locale of ["en", "es"]) {
    const movedFocus = makePage({ locale, initial: false });
    movedFocus.page.forecastMode.value = "comparison";
    movedFocus.page.forecastMode.dispatch("change");
    await untilEditorUpdates(() => forecastRowFor(movedFocus.page, id), `${locale} focus continuation row rendered`);
    forecastRowFor(movedFocus.page, id).descendants().find((element) => element.tagName === "BUTTON").click();
    await untilEditorUpdates(() => /summary-sample/.test(forecastText(movedFocus.page.forecastSelection)), `${locale} focus summary rendered`);
    const more = movedFocus.page.forecastSelection.descendants().find((element) => element.dataset.audienceForecastEvidenceMore !== undefined);
    more.focus();
    more.click();
    await untilEditorUpdates(() => movedFocus.evidenceRequests.length === 1, `${locale} delayed continuation started`);
    const other = movedFocus.page.forecast.appendChild(new Element({ tagName: "button", ownerDocument: movedFocus.page.context.document }));
    other.focus();
    movedFocus.resolvers.shift()(failedResponse());
    await untilEditorUpdates(() => movedFocus.page.forecastSelection.descendants().some((element) => element.dataset.audienceForecastEvidenceRetry !== undefined),
      `${locale} delayed continuation failure rendered`);
    const retry = movedFocus.page.forecastSelection.descendants().find((element) => element.dataset.audienceForecastEvidenceRetry !== undefined);
    assert.equal(movedFocus.page.context.document.activeElement, other, `${locale} does not steal focus moved during the request`);
    assert.notEqual(movedFocus.page.context.document.activeElement, retry);
    retry.focus();
    retry.click();
    await untilEditorUpdates(() => movedFocus.evidenceRequests.length === 2, `${locale} focused retry started`);
    movedFocus.resolvers.shift()(successResponse(movedFocus.detail));
    await untilEditorUpdates(() => /continuation-success/.test(forecastText(movedFocus.page.forecastSelection)), `${locale} focused retry succeeded`);
    assert.equal(movedFocus.page.context.document.activeElement, movedFocus.page.forecastSelection,
      `${locale} successful retry focuses the surviving evidence panel`);
  }

  const initial = makePage({ locale: "en", initial: true });
  initial.page.forecastMode.value = "comparison";
  initial.page.forecastMode.dispatch("change");
  await untilEditorUpdates(() => forecastRowFor(initial.page, id), "initial autoload row rendered");
  forecastRowFor(initial.page, id).descendants().find((element) => element.tagName === "BUTTON").click();
  await untilEditorUpdates(() => initial.evidenceRequests.length === 1, "initial evidence autoload started");
  const unrelated = initial.page.forecast.appendChild(new Element({ tagName: "button", ownerDocument: initial.page.context.document }));
  unrelated.focus();
  initial.resolvers.shift()(failedResponse());
  await untilEditorUpdates(() => initial.page.forecastSelection.descendants().some((element) => element.dataset.audienceForecastEvidenceRetry !== undefined),
    "initial autoload failure rendered");
  assert.equal(initial.page.context.document.activeElement, unrelated, "initial autoload failure does not steal focus");

  const cancelled = makePage({ locale: "en", initial: false });
  cancelled.page.forecastMode.value = "comparison";
  cancelled.page.forecastMode.dispatch("change");
  await untilEditorUpdates(() => forecastRowFor(cancelled.page, id), "mode guard row rendered");
  forecastRowFor(cancelled.page, id).descendants().find((element) => element.tagName === "BUTTON").click();
  await untilEditorUpdates(() => /summary-sample/.test(forecastText(cancelled.page.forecastSelection)), "mode guard summary rendered");
  cancelled.page.forecastSelection.descendants().find((element) => element.dataset.audienceForecastEvidenceMore !== undefined).click();
  await untilEditorUpdates(() => cancelled.evidenceRequests.length === 1, "mode guard evidence started");
  cancelled.page.forecastMode.value = "history";
  cancelled.page.forecastMode.dispatch("change");
  cancelled.resolvers.shift()(successResponse({ ...cancelled.detail, activities: [activity({
    articleBasis: "strict", sum: 16, median: 8, zeros: 0, samples: [sample("late-continuation")], exclusions: [],
    evidencePage: { page: 2, limit: 100, samples: { total: 2, nextPage: null }, exclusions: { total: 0, nextPage: null } }
  })] }));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(cancelled.page.forecast.hidden, true, "mode change hides the candidate forecast");
  assert.doesNotMatch(forecastText(cancelled.page.forecastSelection), /late-continuation/, "late evidence does not cross the mode guard");
});

test("locally changing comparison sort keeps the signed article evidence cut coherent", async () => {
  const { createAudienceForecastHandler } = await import("../infra/audience-sql-forecast.mjs");
  const { encodeCursor } = await import("../infra/audience-history-queries.mjs");
  const versions = { configRevision: "d".repeat(40), dataRevision: 9, calculationVersion: CALCULATION_VERSION };
  const key = Buffer.from("ui-sort-cursor-signing-key-123456789012345678");
  const id = "article:aws-for-engineers:en";
  const filter = { horizon: 30, language: "all", metric: "reach", sort: "total", surface: null, destination: null };
  const cursor = encodeCursor({ v: 1, kind: "forecast-cut", basis: "strict", range: { horizon: 30, language: "all" },
    horizon: 30, filter, versions, cutAt: "2026-12-14T12:00:00Z", position: { page: 1, limit: 100 } }, key);
  const continuationCursor = encodeCursor({ v: 1, kind: "forecast-evidence", basis: "strict", activityId: id,
    range: { horizon: 30, language: "all" }, horizon: 30, filter, versions, cutAt: "2026-12-14T12:00:00Z",
    position: { page: 2, limit: 100 } }, key);
  const typed = (value) => value === null || value === undefined ? { isNull: true }
    : Number.isInteger(value) ? { longValue: value } : typeof value === "number" ? { doubleValue: value } : { stringValue: String(value) };
  const reader = async (operation, input) => {
    if (operation === "BeginTransaction") return { transactionId: "ui-sort-transaction" };
    if (operation === "CommitTransaction" || operation === "RollbackTransaction") return {};
    const sql = input?.sql ?? "";
    if (sql.startsWith("SET ")) return { records: [] };
    if (sql.includes('"catalog_state"')) return { records: [[typed(versions.configRevision), typed(versions.dataRevision)]] };
    if (sql.includes('"source_config"')) return { records: [[typed("aws-for-engineers"), typed("en"), typed(JSON.stringify({
      propertyId: "424203315", hostname: "awsforengineers.com", timeZone: "America/Argentina/Cordoba", recordedSince: "2024-01-01"
    }))]] };
    if (sql.includes('"config_reference"')) return { records: [
      [typed("activities"), typed(JSON.stringify({ id, type: "article", surface: "aws-for-engineers", language: "en", title: "Article" }))],
      [typed("effort"), typed(JSON.stringify({ id: "ui-sort-effort", activityId: id, minutes: 60 }))]
    ] };
    return { records: [] };
  };
  const handler = createAudienceForecastHandler({ dataApi: reader, cursorKey: key, now: () => new Date("2026-12-14T12:00:00Z") });
  const graph = { range: { start: "2026-01-01", end: "2026-02-28", language: "all" }, graph: { nodes: [], edges: [] } };
  const rank = { id, value: 8, status: "complete", unit: "views", rank: 1, effortHours: 1, perHour: 8 };
  const summary = toV5ForecastResponse({ versions, forecastEvidenceCursor: cursor, query: { ...filter, articleBasis: "strict" }, activities: [{ id,
    type: "article", surface: "aws-for-engineers", language: "en", title: "Article", effortHours: 1,
    baseline: { value: 8, status: "complete", unit: "views", evidence: { articleBasis: "strict", sum: 8, median: 8,
      sampleTotal: 1, evidencePage: { page: 1, limit: 100, samples: { total: 1, nextPage: 1 }, exclusions: { total: 0, nextPage: null } } } },
    forecast: { reach: { value: 8, status: "complete", unit: "views" }, edges: [], growth: {} } }],
    ranking: [rank], rankings: { total: [rank], "per-hour": [rank] } });
  let summaryCalls = 0;
  const detailResults = [];
  const page = makeDashboardPage({ responseBody: graph, fetchFixture: async (url) => {
    const parsed = new URL(String(url), audienceOrigin);
    if (parsed.pathname !== "/api/audience/forecast") return { ok: true, status: 200, headers: fetchHeaders(), json: async () => graph };
    if (parsed.searchParams.has("evidenceCursor")) {
      const detailQuery = Object.fromEntries(parsed.searchParams);
      const response = await handler({ rawQueryString: parsed.search.slice(1), queryStringParameters: detailQuery,
        requestContext: { http: { method: "GET" } } });
      const body = JSON.parse(response.body);
      if (response.statusCode === 200 && parsed.searchParams.get("evidenceCursor") === cursor) {
        const selected = body.activities.find((activity) => activity.id === id);
        selected.baseline.evidence.evidencePage = { page: 1, limit: 100, samples: { total: 1, nextPage: 2, nextCursor: continuationCursor }, exclusions: { total: 0, nextPage: null } };
      }
      detailResults.push({ status: response.statusCode, query: detailQuery, body });
      return { ok: response.statusCode === 200, status: response.statusCode, headers: fetchHeaders(), json: async () => body };
    }
    summaryCalls += 1;
    return { ok: true, status: 200, headers: fetchHeaders(), json: async () => summary };
  } });
  page.root.setAttribute("data-audience-read-only", "");
  vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
  page.forecastMode.value = "comparison";
  page.forecastMode.dispatch("change");
  await untilEditorUpdates(() => forecastRowFor(page, id), "the authentic compact comparison rendered");
  page.forecastSort.value = "per-hour";
  page.forecastSort.dispatch("change");
  forecastRowFor(page, id).descendants().find((element) => element.tagName === "BUTTON").click();
  await untilEditorUpdates(() => detailResults.length === 1, "article evidence was requested after local sort");
  assert.equal(detailResults[0].query.sort, "total", "detail reuses the signed summary sort");
  assert.equal(detailResults[0].status, 200, "local sort does not create a false cut conflict");
  const more = page.forecastSelection.descendants().find((element) => element.dataset.audienceForecastEvidenceMore !== undefined);
  assert.ok(more, "the signed detail exposes its continuation");
  more.click();
  await untilEditorUpdates(() => detailResults.length === 2, "article evidence continuation was requested after local sort");
  assert.equal(detailResults[1].query.sort, "total", "continuation reuses the signed summary sort");
  assert.equal(detailResults[1].status, 200, "continuation does not create a false cut conflict");
  assert.equal(summaryCalls, 1, "local sort reuses the coherent comparison response");
  assert.equal(page.forecastSort.value, "per-hour");
  assert.equal(forecastRowFor(page, id).getAttribute("data-selected"), "true");
  assert.ok(page.fetchCalls.every(({ options }) => (options.method ?? "GET") === "GET"));
});

test("manual article baselines keep measured evidence accessible through compact cuts and all pages", async () => {
  const forecast = await import("../infra/audience-forecast.cjs");
  const id = "article:aws-for-engineers:en";
  const activity = { id, type: "article", surface: "aws-for-engineers", language: "en", title: "AWS article" };
  const measured = {
    value: 8, status: "complete", unit: "views", sampleSize: 101,
    evidence: {
      articleBasis: "strict", sum: 808, mean: 8, median: 8, zeros: 0, sampleTotal: 101, exclusionTotal: 101,
      samples: Array.from({ length: 101 }, (_, index) => ({ contentId: `measured-seed-${index}`, publicationId: `measured-seed-${index}`, value: 8, unit: "views" })),
      exclusions: Array.from({ length: 101 }, (_, index) => ({ contentId: `measured-excluded-seed-${index}`, publicationId: `measured-excluded-seed-${index}`, reason: "before-history" })),
      evidencePage: { page: 1, limit: 100, samples: { total: 101, nextPage: 2 }, exclusions: { total: 101, nextPage: 2 } }
    }
  };
  const query = { horizon: 30, language: "en", surface: "aws-for-engineers", metric: "reach", sort: "total", articleBasis: "strict" };
  const owner = { forecast: { activities: [activity], assumptions: [{ activityId: id, horizon: 30, kind: "baseline", value: 125, unit: "views" }], effort: [] } };
  const computed = forecast.calculateForecast({ query, activities: [activity], owner, baselines: new Map([[id, measured]]) });
  const versions = { configRevision: "c".repeat(40), dataRevision: 12, calculationVersion: CALCULATION_VERSION };
  const graph = { range: { start: "2026-01-01", end: "2026-02-28", language: "all" }, graph: { nodes: [], edges: [] } };
  const makeDetail = (cut, pageNumber) => {
    const body = structuredClone(computed);
    const baselineEvidence = body.activities[0].baseline.evidence.measured.evidence;
    const suffix = `cut-${cut}`;
    const pageStart = pageNumber === 1 ? 0 : 100;
    const sampleCount = pageNumber === 1 ? 100 : 1;
    baselineEvidence.samples = Array.from({ length: sampleCount }, (_, offset) => {
      const index = pageStart + offset;
      return { contentId: `${suffix}-sample-${index}`, publicationId: `${suffix}-sample-${index}`, value: 8, unit: "views" };
    });
    const exclusionFor = (index) => {
      const destination = index % 2 === 0 ? "destination-a" : "destination-b";
      return {
        contentId: `${suffix}-piece`, publicationId: `${suffix}-piece`, observationId: `${suffix}-observation-${index}`,
        reason: "partial", evidenceKind: "rate-exclusion", destination, knownValue: 4, unit: "views"
      };
    };
    baselineEvidence.exclusions = pageNumber === 1
      ? Array.from({ length: 100 }, (_, offset) => exclusionFor(offset))
      : [exclusionFor(100), exclusionFor(0)];
    const continuation = `continuation-${suffix}-abcdefghijklmnopqrstuvwxyz`;
    baselineEvidence.evidencePage = {
      page: pageNumber, limit: 100,
      samples: { total: 101, ...(pageNumber === 1 ? { nextPage: 2, nextCursor: continuation } : { nextPage: null }) },
      exclusions: { total: 101, ...(pageNumber === 1 ? { nextPage: 2, nextCursor: continuation } : { nextPage: null }) }
    };
    body.query = { ...query, activityId: id };
    body.versions = versions;
    return { body: toV5ForecastResponse(body), continuation };
  };

  for (const locale of ["en", "es"]) {
    let summaryCount = 0;
    const details = [];
    const summaryByCursor = new Map();
    const page = makeDashboardPage({ locale, responseBody: graph, fetchFixture: async (url) => {
      const parsed = new URL(String(url), audienceOrigin);
      if (parsed.pathname !== "/api/audience/forecast") return { ok: true, status: 200, headers: fetchHeaders(), json: async () => graph };
      const cursor = parsed.searchParams.get("evidenceCursor");
      if (cursor) {
        const entry = [...summaryByCursor.values()].find((candidate) => candidate.initialCursor === cursor || candidate.continuation === cursor);
        const pageNumber = entry && entry.continuation === cursor ? 2 : 1;
        const detail = makeDetail(entry?.cut ?? 1, pageNumber);
        details.push({ cut: entry?.cut ?? 1, page: pageNumber, cursor });
        return { ok: true, status: 200, headers: fetchHeaders(), json: async () => detail.body };
      }
      summaryCount += 1;
      const initialCursor = `summary-cut-${summaryCount}-abcdefghijklmnopqrstuvwxyz`;
      const continuation = `continuation-cut-${summaryCount}-abcdefghijklmnopqrstuvwxyz`;
      summaryByCursor.set(initialCursor, { cut: summaryCount, initialCursor, continuation });
      const summary = structuredClone(computed);
      const compactEvidence = summary.activities[0].baseline.evidence.measured.evidence;
      delete compactEvidence.samples;
      delete compactEvidence.exclusions;
      compactEvidence.evidencePage = {
        page: 1, limit: 100,
        samples: { total: 101, nextPage: 1 }, exclusions: { total: 101, nextPage: 1 }
      };
      summary.query = query;
      summary.versions = versions;
      summary.forecastEvidenceCursor = initialCursor;
      return { ok: true, status: 200, headers: fetchHeaders(), json: async () => toV5ForecastResponse(summary) };
    } });
    page.root.setAttribute("data-audience-read-only", "");
    page.forecast.appendChild(new Element({ tagName: "select", value: "strict", ownerDocument: page.context.document,
      dataset: { audienceArticleBasis: "" } }));
    vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
    page.forecastMode.value = "comparison";
    page.forecastMode.dispatch("change");
    await untilEditorUpdates(() => summaryCount === 1 && forecastRowFor(page, id), `${locale} compact manual article rendered`);
    forecastRowFor(page, id).descendants().find((element) => element.tagName === "BUTTON").click();
    await untilEditorUpdates(() => details.some(({ cut, page: detailPage }) => cut === 1 && detailPage === 1), `${locale} initial measured page requested`);
    await untilEditorUpdates(() => /cut-1-sample-0/.test(forecastText(page.forecastSelection)), `${locale} initial measured page rendered`);
    const more = page.forecastSelection.descendants().find((element) => element.dataset.audienceForecastEvidenceMore !== undefined);
    assert.ok(more, `${locale} exposes measured evidence continuation`);
    more.click();
    await untilEditorUpdates(() => details.some(({ cut, page: detailPage }) => cut === 1 && detailPage === 2), `${locale} measured continuation requested`);
    await untilEditorUpdates(() => /cut-1-sample-100/.test(forecastText(page.forecastSelection)), `${locale} measured continuation rendered`);
    let text = forecastText(page.forecastSelection);
    assert.match(text, /125/, `${locale} keeps the manual what-if value`);
    assert.match(text, /8/, `${locale} keeps the measured reference value`);
    assert.match(text, /cut-1-sample-0/);
    assert.match(text, /cut-1-sample-100/);
    assert.match(text, /cut-1-piece/);
    assert.match(text, /destination-a/);
    assert.match(text, /destination-b/);
    assert.match(text, /Sample: 101|Muestra: 101/);
    const metadata = page.forecastSelection.descendants()
      .filter((element) => element.getAttribute("class") === "forecast-selection-meta")
      .map((element) => element.textContent);
    assert.ok(metadata.some((line) => /125/.test(line) && /Manual assumption|Supuesto manual/.test(line)),
      `${locale} keeps the manual value on its own baseline line`);
    assert.ok(metadata.some((line) => /Measured reference|Referencia medida/.test(line) && /8/.test(line) && /101/.test(line)),
      `${locale} shows measured statistics on the reference line`);
    assert.ok(metadata.filter((line) => /Forecast baseline|Base del pronóstico/.test(line))
      .every((line) => !/Sample: 101|Muestra: 101/.test(line)),
    `${locale} does not assign the measured sample count to the manual baseline`);
    assert.equal(page.forecastSelection.descendants().filter((element) => element.tagName === "LI").length, 202,
      `${locale} retains 101 samples and 101 exclusions while dropping the retry duplicate`);
    assert.match(text, /Manual assumption|Supuesto manual/, `${locale} labels the owner what-if separately`);
    assert.doesNotMatch(text, /Strict measured sample|Muestra medida estricta/, `${locale} does not label the owner what-if as the measured sample`);
    assert.equal(page.forecastSelection.descendants().some((element) => element.dataset.audienceForecastEvidenceMore !== undefined), false,
      `${locale} reaches the end of the selected evidence pages`);

    page.forecastMode.value = "history";
    page.forecastMode.dispatch("change");
    page.forecastMode.value = "comparison";
    page.forecastMode.dispatch("change");
    await untilEditorUpdates(() => summaryCount === 2 && forecastRowFor(page, id), `${locale} mode change starts a new cut`);
    assert.doesNotMatch(forecastText(page.forecastSelection), /cut-1-sample|cut-1-piece/);
    forecastRowFor(page, id).descendants().find((element) => element.tagName === "BUTTON").click();
    await untilEditorUpdates(() => details.some(({ cut, page: detailPage }) => cut === 2 && detailPage === 1), `${locale} new cut requests its own detail`);
    await untilEditorUpdates(() => /cut-2-sample-0/.test(forecastText(page.forecastSelection)),
      `${locale} the second response has rendered, not just started`);
    text = forecastText(page.forecastSelection);
    assert.doesNotMatch(text, /cut-1-sample|cut-1-piece/);
    assert.match(text, /cut-2-sample-0/);
    page.refresh.click();
    await untilEditorUpdates(() => summaryCount === 3 && forecastRowFor(page, id), `${locale} refresh starts a third cut`);
    assert.doesNotMatch(forecastText(page.forecastSelection), /cut-2-sample|cut-2-piece/);
    assert.ok(page.fetchCalls.every(({ options }) => (options.method ?? "GET") === "GET"), `${locale} evidence journey is read-only`);
  }
});

test("v5 direct edges format each observation independently across the graph surfaces", async () => {
  const range = { start: "2026-01-01", end: "2026-01-02", language: "es" };
  const observation = (value, unit, basis = "observed", population = JSON.stringify({ propertyId: "424203315", selector: { stream: "all" } })) => ({ value, unit, status: "complete", coverage: "complete", basis,
    periodStart: range.start, periodEnd: range.end, language: "es", timeZone: "UTC", population });
  const edge = { source: "robot-runner", destination: "donde-aprendo-aws", observations: [
    observation(7, "sessions"), observation(9, "clicks", "observed", { label: "GA4 visitors", id: "ga4-424203315" })
  ] };
  const page = makeDashboardPage({ locale: "en", responseBody: { range, versions: { configRevision: "v".repeat(40), dataRevision: 4, calculationVersion: CALCULATION_VERSION },
    focus: "donde-aprendo-aws", graph: { nodes: [{ id: "robot-runner", label: "Robot Runner" }, { id: "donde-aprendo-aws", label: "Directory" }], edges: [edge] } } });
  page.root.setAttribute("data-audience-read-only", "");
  vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
  await untilEditorUpdates(() => page.root.descendants().some((item) => item.getAttribute("data-edge-source") === "robot-runner"), "v5 edge rendered");
  const controls = page.root.descendants().filter((item) => item.getAttribute("data-edge-source") === "robot-runner");
  assert.ok(controls.length >= 1);
  for (const control of controls) {
    assert.match(control.textContent, /7 sessions/);
    assert.match(control.textContent, /9 clicks/);
    assert.doesNotMatch(control.textContent, /Unknown/);
  }
  const listControl = controls.at(-1);
  assert.match(listControl.textContent, /GA4 visitors/);
  assert.doesNotMatch(listControl.textContent, /propertyId|selector|424203315/);
  assert.ok(listControl?.getAttribute("aria-label")?.includes("7 sessions"));
  assert.ok(listControl?.getAttribute("aria-label")?.includes("9 clicks"));
  listControl.dispatch("keydown", { key: "Enter" });
  assert.match(page.detail.textContent, /7 sessions/);
  assert.match(page.detail.textContent, /9 clicks/);
});

test("v5 missing observation unit is localized and never borrows the principal unit", async () => {
  const range = { start: "2026-01-01", end: "2026-01-02", language: "es" };
  const principal = { value: 7, unit: "sessions", status: "complete", coverage: "complete", basis: "observed",
    periodStart: range.start, periodEnd: range.end, language: "es", timeZone: "UTC", population: "robot-to-directory" };
  const missingUnit = { value: 9, status: "complete", coverage: "complete", basis: "observed",
    periodStart: range.start, periodEnd: range.end, language: "es", timeZone: "UTC", population: "robot-to-directory" };
  const page = makeDashboardPage({ locale: "es", responseBody: { range, versions: { configRevision: "w".repeat(40), dataRevision: 4, calculationVersion: CALCULATION_VERSION },
    graph: { nodes: [{ id: "robot-runner" }, { id: "donde-aprendo-aws" }], edges: [{ source: "robot-runner", destination: "donde-aprendo-aws", value: 123, unit: "sessions", observations: [principal, missingUnit] }] } } });
  page.root.setAttribute("data-audience-read-only", "");
  vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
  await untilEditorUpdates(() => page.root.descendants().some((item) => item.getAttribute("data-edge-source") === "robot-runner"), "incomplete v5 edge rendered");
  const control = page.root.descendants().find((item) => item.getAttribute("data-edge-source") === "robot-runner");
  assert.ok(control);
  assert.match(control.textContent, /7 sesiones/);
  assert.match(control.textContent, /medición está incompleta/i);
  assert.doesNotMatch(control.textContent, /9 sesiones/);
  assert.doesNotMatch(control.textContent, /123 sesiones/);
});

test("F7 a candidate client with a pre-edition calculation must reload instead of rendering stale totals", async () => {
  const range = { start: "2026-01-01", end: "2026-01-02", language: "all" };
  const versions = { configRevision: "a".repeat(40), dataRevision: 17, calculationVersion: 5 };
  const page = makeDashboardPage({ locale: "es", responseBody: {
    range, versions, graph: { nodes: [{ id: "simple-aws" }], edges: [] }, focus: "simple-aws",
    series: [], totals: { views: 9234 }, coverage: {}, sourceHistory: {},
  } });
  page.root.setAttribute("data-audience-read-only", "");
  vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
  await untilEditorUpdates(() => ["ready", "conflict"].includes(page.status.getAttribute("data-state")), "candidate response processed");
  assert.equal(page.status.getAttribute("data-state"), "conflict");
  assert.match(page.status.textContent, /recarga/i);
  assert.doesNotMatch(page.totals.textContent, /9[., ]?234/u);
  assert.ok(CALCULATION_VERSION > 5);
});

test("candidate responses without calculation version require reload before showing numbers", async () => {
  const range = { start: "2026-01-01", end: "2026-01-02", language: "all" };
  const page = makeDashboardPage({ locale: "en", responseBody: { range, graph: { nodes: [{ id: "personal-site" }], edges: [{ source: "simple-aws", destination: "personal-site", value: 123, unit: "sessions" }] }, totals: { views: 123 } } });
  page.root.setAttribute("data-audience-read-only", "");
  vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
  await untilEditorUpdates(() => page.status.getAttribute("data-state") === "conflict", "unknown candidate version is refused");
  assert.match(page.status.textContent, /cannot safely read|no puede leer/i);
  assert.doesNotMatch([page.graph, page.series, page.totals].map((item) => item.textContent).join(" "), /123/);
});

test("forecast rows dereference server result references without recomputing per-hour", async () => {
  const range = { start: "2026-01-01", end: "2026-01-02", language: "all" };
  const activityId = "article:server-result:en";
  const result = { resultId: "forecast:server-result", activityId, metric: "reach", horizon: 30, language: "all", scenario: "strict",
    value: 40, status: "complete", quantityStatus: "complete", coverage: "complete", basis: "observed", unit: "views",
    effortHours: 2, perHour: 7, definition: { metric: "reach", unit: "views", destination: null, horizon: 30, scenario: "strict" } };
  const response = { versions: { configRevision: "r".repeat(40), dataRevision: 8, calculationVersion: CALCULATION_VERSION }, query: { horizon: 30, language: "all", metric: "reach", sort: "per-hour" },
    results: [result], activities: [{ id: activityId, type: "article", surface: "simple-aws", language: "en", title: "Server result",
      forecast: { reach: { resultRef: { resultId: result.resultId } }, edges: [] }, baseline: { value: 40, unit: "views", status: "complete" } }],
    rankings: { total: [{ activityId, resultId: result.resultId, rank: 1 }], "per-hour": [{ activityId, resultId: result.resultId, rank: 1 }] } };
  const page = makeDashboardPage({ locale: "en", responseBody: { range, versions: response.versions, graph: { nodes: [], edges: [] } }, fetchFixture: async (url) => {
    return new URL(String(url), audienceOrigin).pathname === "/api/audience/forecast"
      ? { ok: true, status: 200, headers: fetchHeaders(), json: async () => response }
      : { ok: true, status: 200, headers: fetchHeaders(), json: async () => ({ range, versions: response.versions, graph: { nodes: [], edges: [] } }) };
  } });
  page.root.setAttribute("data-audience-read-only", "");
  vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
  page.forecastMode.value = "comparison";
  page.forecastMode.dispatch("change");
  await untilEditorUpdates(() => page.forecastRows.children.length > 0, "server result row rendered");
  const rendered = forecastText(page.forecastRows);
  assert.match(rendered, /Per hour: 7 views\/h/, JSON.stringify({ status: page.forecastStatus.textContent, rows: rendered, calls: page.fetchCalls.map(({ url }) => url) }));
  assert.doesNotMatch(rendered, /20 views\/h/);
});

test("v5 forecast rows reject a canonical result with missing independent coverage", async () => {
  const range = { start: "2026-01-01", end: "2026-01-02", language: "all" };
  const activityId = "article:malformed-result:en";
  const result = { resultId: "forecast:malformed-result", activityId, metric: "reach", horizon: 30, language: "all", scenario: "strict",
    value: 40, status: "complete", quantityStatus: "complete", basis: "observed", unit: "views", effortHours: 2, perHour: 20,
    definition: { metric: "reach", unit: "views", destination: null, horizon: 30, scenario: "strict" } };
  const response = { versions: { configRevision: "m".repeat(40), dataRevision: 8, calculationVersion: CALCULATION_VERSION },
    query: { horizon: 30, language: "all", metric: "reach", sort: "total" }, results: [result],
    activities: [{ id: activityId, type: "article", surface: "simple-aws", language: "en", title: "Malformed result",
      forecast: { reach: { resultRef: { resultId: result.resultId } }, edges: [] }, baseline: { value: 40, unit: "views", status: "complete" } }],
    rankings: { total: [{ activityId, resultId: result.resultId, rank: 1 }], "per-hour": [{ activityId, resultId: result.resultId, rank: 1 }] } };
  const page = makeDashboardPage({ locale: "en", responseBody: { range, versions: response.versions, graph: { nodes: [], edges: [] } },
    fetchFixture: async (url) => new URL(String(url), audienceOrigin).pathname === "/api/audience/forecast"
      ? { ok: true, status: 200, headers: fetchHeaders(), json: async () => response }
      : { ok: true, status: 200, headers: fetchHeaders(), json: async () => ({ range, versions: response.versions, graph: { nodes: [], edges: [] } }) } });
  page.root.setAttribute("data-audience-read-only", "");
  vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
  page.forecastMode.value = "comparison";
  page.forecastMode.dispatch("change");
  await untilEditorUpdates(() => forecastRowFor(page, activityId), "malformed result row rendered independently");
  const rendered = forecastText(page.forecastRows);
  assert.match(rendered, /measurement is incomplete/i);
  assert.doesNotMatch(rendered, /40 views/);
});

test("v5 raw traffic evidence uses its typed report column for scalar rows", async () => {
  const { createAudienceHistoryQueries } = await import("../infra/audience-history-queries.mjs");
  const group = { sourceId: "personal-site", reportName: "traffic", reports: [{ id: "r", scopeId: "s", revision: 1,
    provider: "ga4", definitionVersion: 1, selector: {}, status: "complete",
    timeZone: "America/Argentina/Cordoba", observedAt: "2026-01-02T12:00:00Z",
    periodStart: "2026-01-01", periodEnd: "2026-01-02", coverage: [{ start: "2026-01-01", end: "2026-01-02", status: "complete" }] }] };
  const queries = createAudienceHistoryQueries({ read: async (_transaction, sql) => {
    if (sql.startsWith("SELECT count(*) FILTER")) return [[1, 0]];
    if (sql.startsWith("SELECT d.day")) return [["2026-01-01", "en", "/article", 7, 1, "r"]];
    if (sql.startsWith("SELECT COUNT(*)")) return [[1, 7, 0, null, 0]];
    throw new Error("Unexpected SQL: " + sql);
  } });
  const range = { start: "2026-01-01", end: "2026-01-01", language: "all" };
  const report = await queries.detail("transaction", { group, range, language: "all" });
  const versions = { configRevision: "t".repeat(40), dataRevision: 1, calculationVersion: CALCULATION_VERSION };
  const page = makeDashboardPage({ locale: "en", responseBody: { range, versions, focus: "personal-site",
    graph: { nodes: [], edges: [] }, series: [], totals: {}, coverage: {}, sourceHistory: { "personal-site": { traffic: report } } } });
  page.root.setAttribute("data-audience-read-only", "");
  vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
  await untilEditorUpdates(() => page.sourceHistory.descendants().some((element) => element.tagName === "TR"
    && element.children[0]?.textContent === "2026-01-01"), "production-mapped traffic row rendered");
  const row = page.sourceHistory.descendants().find((element) => element.tagName === "TR"
    && element.children[0]?.textContent === "2026-01-01");
  assert.equal(row.children[2].textContent, "7 views");
  assert.doesNotMatch(row.children[2].textContent, /measurement is incomplete/i);
});

test("v5 visitor latest rows keep interval and snapshot context without strict borrowing", async () => {
  const range = { start: "2026-01-01", end: "2026-01-02", language: "all" };
  const versions = { configRevision: "u".repeat(40), dataRevision: 1, calculationVersion: CALCULATION_VERSION };
  const response = { range, versions, focus: "personal-site", series: [], totals: {}, coverage: {}, sourceHistory: {},
    graph: { nodes: [{ id: "personal-site", metrics: [
      { label: "ga4-new", report: "visitors", value: null, unit: "users", coverage: "complete",
        latest: { start: "2026-01-01", end: "2026-01-01", value: 7, status: "complete", coverage: "complete",
          observedAt: "2026-01-02T12:00:00Z", timeZone: "UTC" } },
      { label: "ga4-returning", report: "visitors", value: null, unit: "users", coverage: "complete",
        latest: { value: 3, status: "complete", coverage: "complete", observedAt: "2026-01-02T12:00:00Z", timeZone: "UTC" } }
    ] }], edges: [] } };
  const page = makeDashboardPage({ locale: "en", responseBody: response });
  page.root.setAttribute("data-audience-read-only", "");
  vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
  await untilEditorUpdates(() => page.nodeList.descendants().some((element) => /7 users/.test(element.textContent)),
    "visitor latest metrics rendered");
  const text = [page.nodeList, ...page.nodeList.descendants()].map((element) => element.textContent).join(" ");
  assert.match(text, /7 users/);
  assert.match(text, /3 users/);
  assert.match(text, /2026-01-01 - 2026-01-01/);
  assert.doesNotMatch(text, /measurement is incomplete/i);
});

test("v5 metric breakdown keeps each language measurement independent", async () => {
  const range = { start: "2026-01-01", end: "2026-01-02", language: "all" };
  const typed = (value, language, status, coverage) => ({ value, unit: "views", status, quantityStatus: status,
    coverage, basis: "observed", language, periodStart: range.start, periodEnd: range.end,
    timeZone: "UTC", population: "history:personal-site:traffic:" + language });
  const versions = { configRevision: "b".repeat(40), dataRevision: 1, calculationVersion: CALCULATION_VERSION };
  const response = { range, versions, focus: "personal-site", series: [], totals: {}, coverage: {}, sourceHistory: {},
    graph: { nodes: [{ id: "personal-site", metrics: [{ label: "traffic", report: "traffic", value: 7, unit: "views",
      status: "partial", quantityStatus: "partial", coverage: "partial", breakdown: {
        en: typed(7, "en", "complete", "complete"), es: typed(null, "es", "unknown", "partial")
      } }] }], edges: [] } };
  const page = makeDashboardPage({ locale: "en", responseBody: response });
  page.root.setAttribute("data-audience-read-only", "");
  vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
  await untilEditorUpdates(() => page.nodeList.descendants().some((element) => /7 views/.test(element.textContent)),
    "typed metric breakdown rendered");
  const metricText = [page.nodeList, ...page.nodeList.descendants()].map((element) => element.textContent).join(" ");
  assert.match(metricText, /7 views/);
  assert.match(metricText, /English/);
  assert.match(metricText, /Unknown/);
  assert.match(metricText, /Spanish/);
});

test("v5 heterogeneous observation scalar requires its own unit in both locales", async () => {
  const range = { start: "2026-01-01", end: "2026-01-01", language: "all" };
  for (const locale of ["en", "es"]) {
    for (const includeUnit of [true, false]) {
      const row = { id: "observation", metric: "article-views", value: 7, status: "complete", quantityStatus: "complete",
        coverage: "complete", basis: "observed", language: "en", periodStart: range.start, periodEnd: "2026-01-02",
        observedAt: "2026-01-03T12:00:00.000Z", ...(includeUnit ? { unit: "views" } : {}) };
      const versions = { configRevision: "h".repeat(40), dataRevision: 1, calculationVersion: CALCULATION_VERSION };
      const body = { range, versions, graph: { nodes: [], edges: [] }, series: [], totals: {}, coverage: {},
        sourceHistory: { "personal-site": { observation: { rows: [row], unit: "mixed", coverage: "complete",
          status: "complete", startDate: range.start, endDate: range.end, page: { totalRows: 1, nextCursor: null, version: "v" } } } } };
      const page = makeDashboardPage({ responseBody: body, locale });
      page.root.setAttribute("data-audience-read-only", "");
      vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
      await untilEditorUpdates(() => page.sourceHistory.descendants().some((element) => element.tagName === "TR"
        && element.children[0]?.textContent === "2026-01-03"), `${locale} heterogeneous observation row rendered`);
      const rendered = page.sourceHistory.descendants().find((element) => element.tagName === "TR"
        && element.children[0]?.textContent === "2026-01-03");
      if (includeUnit) {
        assert.equal(rendered.children[2].textContent, locale === "es" ? "7 vistas" : "7 views");
      } else {
        assert.match(rendered.children[2].textContent, /medición está incompleta|measurement is incomplete/i);
        assert.doesNotMatch(rendered.children[2].textContent, /7 mixed|7 views|7 vistas/);
      }
    }
  }
});

test("v5 forecast arrival evidence keeps quantity and coverage certainty independent", async () => {
  const { readForecastArrivals } = await import("../infra/audience-sql-forecast-arrivals.mjs");
  const activityId = "article:personal-site:en";
  const activity = { id: activityId, type: "article", surface: "personal-site", language: "en", title: "Measured article" };
  const configuration = { ga4Selections: { "personal-site": {
    propertyId: "424203315", hostname: "guilleojeda.com", timeZone: "UTC", recordedSince: "2026-01-01"
  } } };
  const versions = { configRevision: "a".repeat(40), dataRevision: 31, calculationVersion: CALCULATION_VERSION };
  const range = { start: "2026-01-01", end: "2026-01-31", language: "all" };
  const wireFor = ({ value, captureStatus = "complete", completeDays = 30, partialDays = 0, nullRows = 0, selectedCount = 1 }) => [
    activityId, "caylent", "personal-site", "en", value, captureStatus, 30, completeDays, partialDays, 0, nullRows,
    "2026-02-01T00:00:00Z", range.start, range.end, selectedCount, 0, false
  ];
  const readArrival = async (wire) => {
    const arrivals = await readForecastArrivals({ read: async () => [wire], table: (name) => "audience_catalog." + name,
      activities: [activity], configuration, horizon: 30,
      windows: [{ source: "personal-site", language: "en", start: range.start, end: range.end }] });
    return arrivals.get(activityId).get("caylent");
  };
  const cases = [
    { name: "partial quantity", wire: wireFor({ value: 7, nullRows: 1, selectedCount: 2 }),
      reasons: ["null-quantity"], en: /7 sessions, Status: Partial, Coverage: Complete/, es: /7 sesiones, Estado: Parcial, Cobertura: Completa/ },
    { name: "zero plus null", wire: wireFor({ value: 0, nullRows: 1 }),
      reasons: ["null-quantity"], en: /Unknown, Status: Unavailable, Coverage: Complete/, es: /Desconocido, Estado: No disponible, Cobertura: Completa/ },
    { name: "verified zero", wire: wireFor({ value: 0 }),
      reasons: [], en: /0 sessions, Status: Complete, Coverage: Complete/, es: /0 sesiones, Estado: Completa, Cobertura: Completa/ },
    { name: "partial coverage", wire: wireFor({ value: 7, captureStatus: "partial", completeDays: 29, partialDays: 1 }),
      reasons: ["coverage-partial"], en: /7 sessions, Status: Partial, Coverage: Partial/, es: /7 sesiones, Estado: Parcial, Cobertura: Parcial/ },
    { name: "missing unit", wire: wireFor({ value: 7 }), malformed: (measurement) => {
      const copy = { ...measurement };
      delete copy.unit;
      return copy;
    }, en: /measurement is incomplete/i, es: /medición está incompleta/i }
  ];
  for (const locale of ["en", "es"]) {
    for (const scenario of cases) {
      const measurement = await readArrival(scenario.wire);
      if (scenario.reasons) assert.deepEqual(measurement.reasons ?? [], scenario.reasons);
      if (scenario.name === "partial quantity") {
        assert.deepEqual(measurement.reasons, ["null-quantity"]);
        assert.equal(measurement.reason, "arrival-lacks-article-attribution");
      }
      // The current producer fixture predates the selected-arrival context
      // contract. Keep its value, certainty and reasons, and add only the
      // typed context fields the production response now carries.
      const contextualMeasurement = { ...measurement, timeZone: "UTC", windowTimeZone: "UTC", languageRole: "landing-content",
        languageBases: ["native"], languageBasis: "selection",
        population: { kind: "destination-referral-sessions", source: measurement.source, destination: measurement.destination, referringArticle: "unidentified" },
        period: { intervals: [{ start: range.start, endExclusive: range.end }] } };
      const evidenceMeasurement = scenario.malformed ? scenario.malformed(contextualMeasurement) : contextualMeasurement;
      const body = toV5ForecastResponse({ activities: [{ ...activity,
        baseline: { value: 10, status: "complete", unit: "views", sampleSize: 1,
          evidence: { articleBasis: "strict", sum: 10, median: 10, zeros: 0, samples: [], exclusions: [], arrivals: [evidenceMeasurement] } },
        forecast: { reach: { value: 10, status: "complete", unit: "views" }, edges: [], growth: {} }
      }], ranking: [{ id: activityId, rank: 1 }], versions,
      query: { horizon: 30, language: "all", metric: "reach", sort: "total" } });
      const graph = { versions, range, graph: { nodes: [], edges: [] } };
      const page = makeDashboardPage({ locale, responseBody: graph, fetchFixture: async (url) =>
        new URL(String(url), audienceOrigin).pathname === "/api/audience/forecast"
          ? { ok: true, status: 200, headers: fetchHeaders(), json: async () => body }
          : { ok: true, status: 200, headers: fetchHeaders(), json: async () => graph } });
      page.root.setAttribute("data-audience-read-only", "");
      vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
      page.forecastMode.value = "comparison";
      page.forecastMode.dispatch("change");
      await untilEditorUpdates(() => forecastRowFor(page, activityId), `${locale} ${scenario.name} forecast row rendered`);
      forecastRowFor(page, activityId).descendants().find((element) => element.tagName === "BUTTON").click();
      await untilEditorUpdates(() => page.forecastSelection.descendants().some((element) => element.tagName === "LI"),
        `${locale} ${scenario.name} arrival evidence rendered`);
      const arrivalText = page.forecastSelection.descendants().filter((element) => element.tagName === "LI").map((element) => element.textContent).join(" ");
      assert.match(arrivalText, locale === "es" ? scenario.es : scenario.en, `${locale} ${scenario.name}: ${arrivalText}`);
      assert.doesNotMatch(arrivalText, /7 sessions Complete|7 sesiones Completa/);
      if (scenario.name === "partial quantity") {
        assert.match(arrivalText, locale === "es" ? /Motivo: Algunas filas de origen no tienen una cantidad confirmada/ : /Reason: Some source rows have no confirmed quantity/);
        const selectionText = [page.forecastSelection, ...page.forecastSelection.descendants()].map((element) => element.textContent).join(" ");
        assert.match(selectionText, locale === "es"
          ? /Estas sesiones identifican el sitio de origen. Se desconoce el artículo de procedencia\./
          : /These sessions identify the source site. The referring article is unknown\./);
      }
    }
  }
});

test("a newsletter without samples opens the signed exclusions in Forecast and Comparison", async () => {
  const versions = { configRevision: "a".repeat(40), dataRevision: 260, calculationVersion: CALCULATION_VERSION };
  const id = "newsletter:simple-aws:en";
  const cursor = "signed-newsletter-cut-abcdefghijklmnopqrstuvwxyz";
  const graph = { versions, range: { start: "2026-12-01", end: "2026-12-16", language: "all" }, graph: { nodes: [], edges: [] } };
  for (const [locale, mode, reason] of [["en", "forecast", /verified edition/i], ["es", "comparison", /edición verificada/i]]) {
    const requests = [];
    const page = makeDashboardPage({ locale, responseBody: graph, fetchFixture: async url => {
      const parsed = new URL(String(url), audienceOrigin);
      const reply = body => ({ ok: true, status: 200, headers: fetchHeaders(), json: async () => body });
      if (parsed.pathname !== "/api/audience/forecast") return reply(graph);
      const detail = parsed.searchParams.has("activityId");
      if (detail) requests.push([parsed.searchParams.get("activityId"), parsed.searchParams.get("evidenceCursor")]);
      const evidence = { sampleTotal: 0, exclusionTotal: 1,
        evidencePage: { page: 1, limit: 100, samples: { total: 0 }, exclusions: { total: 1 } },
        ...(detail ? { samples: [], exclusions: [{ publicationId: "issue-123", reason: "newsletter-edition-unverified" }] } : {}) };
      return reply(toV5ForecastResponse({ versions, forecastEvidenceCursor: cursor,
        query: { horizon: 30, language: "all", metric: "reach", sort: "total" },
        activities: [{ id, type: "newsletter", surface: "simple-aws", language: "en", title: "Simple AWS",
          baseline: { value: null, sampleSize: 0, status: "unknown", unit: "views", evidence },
          forecast: { reach: { value: null, status: "unknown", unit: "views" }, edges: [], growth: {} } }],
        ranking: [], rankings: { total: [], "per-hour": [] } }));
    } });
    page.root.setAttribute("data-audience-read-only", "");
    vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
    page.forecastMode.value = mode;
    page.forecastMode.dispatch("change");
    await untilEditorUpdates(() => forecastRowFor(page, id), "newsletter forecast loaded");
    forecastRowFor(page, id).descendants().find(element => element.tagName === "BUTTON").click();
    await untilEditorUpdates(() => forecastText(page.forecastSelection).includes("issue-123"), "newsletter exclusion visible");
    assert.deepEqual(requests, [[id, cursor]]);
    assert.match(forecastText(page.forecastSelection), reason);
  }
});

async function decisionPage(mode, body, locale = "en") {
  const calls = [];
  const graph = { versions: body.versions, range: { start: "2026-01-01", end: "2026-01-31", language: "all" },
    graph: { nodes: [], edges: [] } };
  const page = makeDashboardPage({ locale, responseBody: graph, fetchFixture: async url => {
    const parsed = new URL(String(url), audienceOrigin);
    const isForecast = parsed.pathname === "/api/audience/forecast";
    if (isForecast) calls.push(Object.fromEntries(parsed.searchParams));
    return { ok: true, status: 200, headers: fetchHeaders(), json: async () => isForecast ? structuredClone(body) : graph };
  } });
  page.root.setAttribute("data-audience-read-only", "");
  vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
  await flushDashboard();
  page.forecastMode.value = mode;
  page.forecastMode.dispatch("change");
  await untilEditorUpdates(() => calls.length && page.forecastRows.children.length, "decision choices loaded");
  return { page, calls };
}

test("an unselected future action does not draw the first ranked action's traffic", async () => {
  const { page } = await decisionPage("forecast", forecastUiFixture());
  const sources = () => page.graph.descendants().map(node => node.getAttribute("data-edge-source")).filter(Boolean);
  assert.deepEqual(sources(), []);
  const post = forecastRowFor(page, "linkedin-post");
  post.descendants().find(node => node.tagName === "BUTTON").click();
  assert.ok(sources().includes("linkedin-articles"));
  assert.ok(!sources().includes("simple-aws"));
  assert.match(forecastText(page.forecastSelection), /LinkedIn post/);
});

test("comparison filters the already received outcome references and renumbers the visible group", async () => {
  const body = forecastUiFixture();
  body.surfaces = ["simple-aws", "linkedin-articles", "cloudy-things"];
  const { page, calls } = await decisionPage("comparison", body);
  assert.equal(forecastRowFor(page, "linkedin-post").getAttribute("data-rank"), "2");
  page.forecastSurface.value = "linkedin-articles";
  page.forecastSurface.dispatch("change");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 1, "filtering the compact set cannot reload the comparison");
  assert.equal(forecastRowFor(page, "simple-aws-article-email"), undefined);
  assert.equal(forecastRowFor(page, "linkedin-post").getAttribute("data-rank"), "1");
  page.forecastSurface.value = "all";
  page.forecastSurface.dispatch("change");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(forecastRowFor(page, "linkedin-post").getAttribute("data-rank"), "2");
  assert.equal(calls.length, 1);
});

test("Forecast loads choices first and requests the selected activity detail by version", async () => {
  const versions = { configRevision: "q".repeat(40), dataRevision: 11, calculationVersion: CALCULATION_VERSION };
  const activityId = "talk:com317:prepared:online";
  const activity = { id: activityId, type: "talk", surface: "talks", language: "en", title: "COM317",
    prepared: true, mode: "online" };
  const choices = { view: "choices", versions, surfaces: ["talks"], activities: [activity] };
  const detailResult = { resultId: "forecast:com317", activityId, metric: "reach", horizon: 30,
    language: "all", scenario: "strict", value: 90, status: "complete", quantityStatus: "complete",
    coverage: "complete", basis: "observed", unit: "attendances", effortHours: 1.5, perHour: 60,
    definition: { metric: "reach", unit: "attendances", destination: null, horizon: 30, scenario: "strict" } };
  const detail = { view: "forecast", versions, activities: [{ ...activity,
    forecast: { resultRef: { resultId: detailResult.resultId }, edges: [{ source: "talks", destination: "personal-site", value: 90, unit: "attendances" }] } }],
    results: [detailResult], rankings: { total: [{ activityId, resultId: detailResult.resultId, rank: 1 }], "per-hour": [{ activityId, resultId: detailResult.resultId, rank: 1 }] } };
  const calls = [];
  const graph = { versions, range: { start: "2026-01-01", end: "2026-01-31", language: "all" }, graph: { nodes: [], edges: [] } };
  const page = makeDashboardPage({ responseBody: graph, fetchFixture: async url => {
    const parsed = new URL(String(url), audienceOrigin);
    if (parsed.pathname !== "/api/audience/forecast") return { ok: true, status: 200, headers: fetchHeaders(), json: async () => graph };
    calls.push(Object.fromEntries(parsed.searchParams));
    return { ok: true, status: 200, headers: fetchHeaders(), json: async () => parsed.searchParams.get("view") === "forecast" ? detail : choices };
  } });
  page.root.setAttribute("data-audience-read-only", "");
  vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
  page.forecastMode.value = "forecast";
  page.forecastMode.dispatch("change");
  await untilEditorUpdates(() => forecastRowFor(page, activityId), "forecast choices rendered");
  forecastRowFor(page, activityId).descendants().find(element => element.tagName === "BUTTON").click();
  await untilEditorUpdates(() => calls.some(query => query.view === "forecast" && query.activityId === activityId),
    "selected activity detail requested");
  await untilEditorUpdates(() => /90/.test(forecastText(page.forecastSelection)), "selected detail rendered");
  assert.equal(calls[0].view, "choices");
  assert.equal(calls.at(-1).configRevision, versions.configRevision);
  assert.equal(calls.at(-1).dataRevision, String(versions.dataRevision));
  assert.equal(calls.at(-1).calculationVersion, String(versions.calculationVersion));
});

test("an unchanged comparison survives a trip through History with its selected result", async () => {
  const body = forecastUiFixture();
  const { page, calls } = await decisionPage("comparison", body);
  const row = () => forecastRowFor(page, "linkedin-post");
  row().descendants().find(el => el.tagName === "BUTTON").click();
  const selected = forecastText(page.forecastSelection);
  assert.match(selected, /LinkedIn post/);
  for (const mode of ["history", "comparison"]) {
    page.forecastMode.value = mode;
    page.forecastMode.dispatch("change");
    await flushDashboard();
  }
  assert.equal(calls.length, 1);
  assert.equal(row().getAttribute("data-selected"), "true");
  assert.equal(forecastText(page.forecastSelection), selected);
});

test("a destination in Forecast only changes origin through an explicit action", async () => {
  const { page, calls } = await decisionPage("forecast", forecastUiFixture());
  forecastRowFor(page, "simple-aws-article-email").descendants().find(el => el.tagName === "BUTTON").click();
  const original = page.forecastSurface.value;
  page.graph.descendants().find(el => el.__audienceGenerated && el.getAttribute("data-node-id") === "personal-site").click();
  assert.equal(page.forecastSurface.value, original);
  assert.equal(calls.length, 1);
  assert.match(forecastText(page.forecastSelection), /Simple AWS/);
  historyButton(page, "origin", "personal-site").click();
  assert.equal(page.forecastSurface.value, "personal-site");
  assert.doesNotMatch(forecastText(page.forecastSelection), /Simple AWS/);
});

test("forecast explanation resolves the separate people and destination inputs", async () => {
  const body = forecastUiFixture();
  const activityId = "simple-aws-article-email";
  const fresh = body.results.find(r => r.activityId === activityId && r.metric === "new-people");
  const growth = body.results.find(r => r.activityId === activityId && r.metric === "growth");
  Object.assign(fresh, { value: 40, fraction: 0.25 });
  Object.assign(growth, { value: 1, eligiblePeople: 4, conversionRate: 0.25 });
  body.results.push({ ...fresh, resultId: "unique-reach", metric: "reach", value: 160,
    definition: { ...fresh.definition, metric: "reach", subject: "people-reach" },
    contributions: [{ value: 120 }, { value: 100 }], overlaps: [{ value: 60 }] });
  const { page } = await decisionPage("forecast", JSON.parse(JSON.stringify(body)));
  forecastRowFor(page, activityId).descendants().find(el => el.tagName === "BUTTON").click();
  const rendered = forecastText(page.forecastSelection);
  for (const pattern of [/160 people/, /120 people/, /100 people/, /60 people/, /40 people/, /eligible: 4 people/i, /conversion: 0[.]25/i, /New fraction: 0[.]25/i]) {
    assert.match(rendered, pattern);
  }
});

test("an explicit origin or language filter removes a hidden forecast action and graph", async () => {
  for (const [filter, value] of [["forecastSurface", "linkedin-articles"], ["forecastLanguage", "es"]]) {
    const { page } = await decisionPage("forecast", forecastUiFixture());
    forecastRowFor(page, "simple-aws-article-email").descendants().find(el => el.tagName === "BUTTON").click();
    assert.match(forecastText(page.forecastSelection), /Simple AWS/);
    page[filter].value = value;
    page[filter].dispatch("change");
    await flushDashboard();
    assert.equal(forecastRowFor(page, "simple-aws-article-email"), undefined);
    assert.doesNotMatch(forecastText(page.forecastSelection), /Simple AWS/);
    assert.ok(!page.graph.descendants().some(el => el.getAttribute("data-edge-source") === "simple-aws"));
  }
});

test("a newer forecast revision invalidates the comparison even when history is older", async () => {
  const body = forecastUiFixture();
  const { page, calls } = await decisionPage("comparison", body);
  await flushDashboard();
  const next = forecastUiFixture();
  next.versions = { ...body.versions, dataRevision: 32 };
  body.versions = next.versions;
  page.forecastMode.value = "forecast";
  page.forecastMode.dispatch("change");
  await flushDashboard();
  page.forecastMode.value = "comparison";
  page.forecastMode.dispatch("change");
  await flushDashboard();
  assert.deepEqual(calls.map(c => c.view), ["comparison", "choices", "comparison"]);
});

test("failed talk recalculation withdraws the old outcome and edges while retaining choices", async () => {
  for (const status of [500, 503]) {
    const body = forecastUiFixture();
    const action = body.activities.find(a => a.id === "simple-aws-article-email");
    Object.assign(action, { type: "talk", comparableDeliveries: [], prepared: true, mode: "in-person" });
    const graph = { versions: body.versions, graph: { nodes: [], edges: [] } };
    const calls = [];
    const page = makeDashboardPage({ responseBody: graph, fetchFixture: async url => {
      const parsed = new URL(String(url), audienceOrigin);
      if (!parsed.pathname.endsWith("/forecast")) return { ok: true, status: 200, json: async () => graph };
      calls.push(parsed);
      if (parsed.searchParams.has("talkCount")) return status === 503 ? forecastResumingResponse() :
        { ok: false, status, json: async () => ({ error: "forecast-unavailable" }) };
      return { ok: true, status: 200, json: async () => body };
    } });
    const form = page.forecast.appendChild(new Element({ tagName: "form", dataset: { talkOptions: "" } }));
    form.elements = { talkCount: {}, travelMinutes: {}, deliveryMinutes: {} };
    form.querySelectorAll = () => [];
    form.appendChild(new Element({ dataset: { talkSamples: "" } }));
    const clock = controlDashboardTimers(page);
    page.root.setAttribute("data-audience-read-only", "");
    vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
    page.forecastMode.value = "forecast";
    page.forecastMode.dispatch("change");
    await flushDashboard();
    forecastRowFor(page, action.id).descendants().find(el => el.tagName === "BUTTON").click();
    assert.match(forecastText(page.forecastSelection), /200 views/);
    form.elements.talkCount.value = "2";
    form.dispatch("submit");
    await flushDashboard();
    for (let i = 0; i < 12 && clock.timers.size; i++) await clock.flush();
    assert.equal(page.forecastStatus.getAttribute("data-state"), "error");
    assert.equal(calls.at(-1).searchParams.get("talkCount"), "2");
    assert.doesNotMatch(forecastText(page.forecastSelection), /200 views/);
    assert.ok(!page.graph.descendants().some(el => el.getAttribute("data-edge-source") === "simple-aws"));
    assert.ok(forecastRowFor(page, action.id));
    assert.equal(form.elements.talkCount.value, "2");
  }
});

test("comparison names the population and keeps canonical effort when switching metrics", async () => {
  const body = forecastUiFixture();
  const id = "simple-aws-article-email";
  const exposure = body.results.find(row => row.activityId === id && row.metric === "reach");
  exposure.unit = "people";
  exposure.definition = { ...exposure.definition, unit: "people", subject: "exposure-people" };
  const unique = { ...exposure, value: 160, resultId: "unique-people",
    definition: { ...exposure.definition, subject: "people-reach" } };
  body.results.push(unique);
  body.rankings.total = [...body.results].sort((a,b) => a.metric.localeCompare(b.metric))
    .map(({activityId,resultId}) => ({activityId,resultId,rank:1}));
  const { page, calls } = await decisionPage("comparison", body);
  assert.match(forecastText(page.forecastRows), /Source audience/);
  assert.match(forecastText(page.forecastRows), /Distinct people across sites/);
  forecastRowFor(page, id).descendants().find(el => el.tagName === "BUTTON").click();
  page.forecastMetric.value = "new-people";
  page.forecastMetric.dispatch("change");
  await flushDashboard();
  assert.equal(calls.length, 1);
  assert.match(forecastText(page.forecastSelection), /42 people.*Hours: 6 h/);
  page.forecastDestination.value = "robot-runner";
  page.forecastMetric.value = "growth";
  page.forecastMetric.dispatch("change");
  await flushDashboard();
  assert.match(forecastText(page.forecastSelection), /1 accounts?.*Hours: 6 h/);
  assert.equal(calls.length, 1);
  const spanish = await decisionPage("comparison", body, "es");
  assert.match(forecastText(spanish.page.forecastRows), /Audiencia de origen/);
  assert.match(forecastText(spanish.page.forecastRows), /Personas distintas entre sitios/);
});
