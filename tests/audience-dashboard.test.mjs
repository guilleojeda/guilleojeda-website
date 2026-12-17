import assert from "node:assert/strict";
import { createHash, webcrypto } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import vm from "node:vm";
import { CALCULATION_VERSION } from "../infra/audience-calculation-version.mjs";
import { buildContentStatsInputs } from "../scripts/build-content-stats-inputs.mjs";
import { dondeSignupMonth } from "./fixtures/donde-signup-month.mjs";

/*
 * Private dashboard client acceptance contract
 *
 * Client tests use complete versioned SQL response fixtures and exercise the
 * production browser module against the read-only dashboard contract.
 */

const requireFromTest = createRequire(import.meta.url);
const reachProjection = requireFromTest("../infra/audience-content-reach.cjs");
const { contentObservationCalendarDate, contentObservationDateCompatible, validateOwnerInputs } =
  requireFromTest("../infra/audience-owner-inputs.cjs");
const uiPath = new URL("../src/scripts/audience-dashboard.js", import.meta.url);
const audienceOrigin = "https://audience.example.test";
const now = "2026-12-01T12:00:00.000Z";

const personalAnalytics = {
  propertyId: "123456789",
  hostname: "guilleojeda.com",
  timeZone: "America/Argentina/Cordoba",
  recordedSince: "2026-01-01"
};
class DashboardClock extends Date {
  constructor(...parts) {
    super(...(parts.length ? parts : [now]));
  }
  static now() { return Date.parse(now); }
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

// The production dashboard consumes the SQL response contract directly. Keep
// client tests independent from the retired S3/API fixture harness by using a
// complete, versioned response with the same typed history, forecast, and
// publication fields returned by the SQL handlers.
function sqlHistoryFixture({ start = "2026-01-01", end = "2026-02-28", language = "all" } = {}) {
  const observedAt = "2026-12-01T12:00:00.000Z";
  const versions = {
    configRevision: "d".repeat(40), dataRevision: 31, calculationVersion: CALCULATION_VERSION,
    reports: { traffic: [{ observedAt, status: "complete", qualifications: [] }] }
  };
  const range = { start, end, language };
  const contentReach = publicFixtureV2().groups.contentReach;
  const edge = (source, destination, value, unit, basis = "observed") => ({
    source, destination, value, unit, basis, coverage: "complete", language: language === "all" ? "en" : language,
    start, end
  });
  const metric = (label, value, unit, extra = {}) => ({
    label, value, unit, category: "consumption", coverage: "complete", language: "en", observedAt, ...extra
  });
  const graph = {
    nodes: [
      { id: "simple-aws", label: "Simple AWS", metrics: [metric("traffic", 36, "views")] },
      { id: "personal-site", label: "guilleojeda.com", metrics: [metric("traffic", 36, "views", {
        report: "traffic", status: "complete", qualifications: []
      })] },
      { id: "linkedin-articles", label: "LinkedIn", metrics: [
        metric("article-views", 121, "views", { start: "2026-11-01", end: "2026-11-30", observedAt }),
        metric("members-reached", 205, "members", { startDate: null, endDate: null, observedAt }),
        metric("postStats", 150, "views", { windows: [
          { startDate: "2026-11-01", endDate: "2026-11-10", timeZone: "America/Argentina/Cordoba" },
          { startDate: "2026-11-11", endDate: "2026-11-20", timeZone: "UTC" }
        ] })
      ] },
      { id: "builder-center", label: "AWS Builder Center", metrics: [metric("article-views", 12, "views")] },
      { id: "donde-aprendo-aws", label: "Dónde Aprendo AWS", metrics: [] },
      { id: "robot-runner", label: "Robot Runner", metrics: [] }
    ],
    edges: [
      edge("simple-aws", "personal-site", 16, "sessions"),
      edge("personal-site", "simple-aws", 5, "clicks"),
      edge("personal-site", "donde-aprendo-aws", 20, "sessions"),
      edge("donde-aprendo-aws", "robot-runner", 7, "sessions")
    ],
    indirect: [{ source: "simple-aws", via: "personal-site", destination: "robot-runner", value: 20,
      unit: "sessions", basis: "estimated", denominatorBasis: "all", coverage: "complete", language: "all", start, end }]
  };
  return {
    range, versions, focus: "personal-site", timeZone: "UTC", observedAt,
    series: [{ date: start, views: 36, clicks: 731, sessions: 16, inbound: 16 }],
    totals: { views: 36, clicks: 731, sessions: 16, inbound: 16 },
    coverage: { traffic: "complete", sessions: "complete", inbound: "complete", outbound: "complete" },
    graph,
    sourceHistory: {
      "simple-aws": { traffic: { status: "complete", coverage: "complete", unit: "views", startDate: start,
        endDate: end, observedAt, timeZone: "UTC", rows: [{ date: start, path: "/article", language: "en", views: 36 }] } }
    },
    publicSummary: { groups: { contentReach } },
    publicComparison: { status: "up-to-date", confirmedReach: contentReach, currentAt: observedAt,
      checkedAt: observedAt, publishedAt: observedAt }
  };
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

function makeDashboardPage({ responseBody, locale = "en", fetchFixture, mode = "history" } = {}) {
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
    forecastRows, forecastSelection, fetchCalls, context };
}

test("dashboard loads another history page and asks for a reload on version conflict", async () => {
  const version = "d".repeat(64);
  const range = { start: "2026-02-01", end: "2026-02-28", language: "all" };
  const first = { date: "2026-02-01", language: "en", path: "/first", views: 10 };
  const second = { date: "2026-02-02", language: "en", path: "/second", views: 20 };
  const responseBody = { range, versions: { configRevision: "d".repeat(40), dataRevision: 31, calculationVersion: CALCULATION_VERSION }, sourceHistory: { "simple-aws": { traffic: {
    status: "complete", coverage: "complete", rows: [first],
    page: { version, nextOffset: 1, totalRows: 3 }
  } } } };
  const page = makeDashboardPage({ fetchFixture(url) {
    const cursor = new URL(url, audienceOrigin).searchParams.get("history");
    if (cursor === `simple-aws/traffic/1/${version}`) return {
      ok: true, status: 200, json: async () => ({ versions: responseBody.versions, rows: [second], page: { version, nextOffset: 2, totalRows: 3 } })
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
    status: "complete", coverage: "complete", rows, versions: { configRevision: "d".repeat(40), dataRevision: 31, calculationVersion: CALCULATION_VERSION }, page: { nextCursor, totalRows, version }
  });
  const responseFor = (language, report) => ({
    range: { ...range, language }, versions: { configRevision: "d".repeat(40), dataRevision: 31, calculationVersion: CALCULATION_VERSION },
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
  const measurement = (value, unit) => ({ value, unit, status: "complete", coverage: "complete", basis: "observed",
    period: { start: "2026-09-05", end: "2026-09-26" }, language: "en", timeZone: "UTC", population: "site" });
  const edge = { source: "simple-aws", destination: "personal-site", observations: [
    measurement(16, "sessions"), measurement(3, "clicks")
  ] };
  const result = { period: "total", language: "all", format: "articles", value: 130, unit: "views", coverage: "partial" };
  const report = { coverage: "complete", startDate: range.start, endDate: range.end,
    observedAt: "2026-12-09T10:00:00.000Z", rows: [{ publishedAt: "2026-09-05T10:00:00.000Z", language: "en", webViews: 150 }] };
  const metric = { label: "postStats", value: 150, unit: "views", category: "consumption", coverage: "complete",
    period: "publication-cohort", counter: "lifetime", cohortStart: "2026-09-05", cohortEnd: "2026-09-05", observedAt: report.observedAt };
  const responseBody = { range, versions: { configRevision: "d".repeat(40), dataRevision: 31, calculationVersion: CALCULATION_VERSION }, graph: { edges: [edge], nodes: [{ id: "simple-aws", metrics: [metric] }] },
    sourceHistory: { "simple-aws": { postStats: report } },
    publicSummary: { groups: { contentReach: { results: [{ ...result, value: 120 }] } } },
    publicComparison: { status: "pending", confirmedReach: { results: [result] } }
  };
  const page = makeDashboardPage({ responseBody, locale: "es" });
  vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
  await untilEditorUpdates(() => page.sourceHistory.children.length > 0, "history rendered");
  page.simpleIn.click();
  assert.match(page.detail.textContent, /16 sesiones.*3 clics.*2026-09-05.*2026-09-26/i);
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
  const page = makeDashboardPage({ locale, fetchFixture: async (url, options) => {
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
    assert.equal(page.editor, undefined, "the SQL-only page has no editor subtree");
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
  const graphBody = sqlHistoryFixture();
  for (const locale of ["en", "es"]) {
    const forecastCalls = [];
    const page = makeDashboardPage({ locale, responseBody: graphBody,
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
    assert.equal(page.editor, undefined, `${locale} has no editor subtree in the SQL-only client`);
    assert.ok(page.fetchCalls.every(({ options }) => (options.method ?? "GET") === "GET"),
      `${locale} does not issue a write while recovering the candidate forecast`);
  }
});

test("read-only forecast continues the same browser query through resume and throttling", async () => {
  const graphBody = sqlHistoryFixture();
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
  const graphBody = sqlHistoryFixture();
  let responseStatus = 500;
  let reply = { error: "forecast-unavailable" };
  const page = makeDashboardPage({ responseBody: graphBody, fetchFixture: async (url) => ({
    ok: responseStatus >= 200 && responseStatus < 300, status: responseStatus, headers: fetchHeaders(),
    json: async () => new URL(String(url), audienceOrigin).pathname === "/api/audience/forecast" ? reply : graphBody
  }) });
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
  const graphBody = sqlHistoryFixture();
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
  const graphBody = sqlHistoryFixture();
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
  const responseBody = { range, versions: publicationVersions,
    graph: { edges: [], nodes: [{ id: "linkedin-articles", metrics: [metric] }] } };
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
          { source: "simple-aws", destination: "personal-site", value: 20, status: "complete", coverage: "complete", basis: "owner-assumption", unit: "sessions" },
          { source: "personal-site", destination: "robot-runner", value: 5, status: "complete", coverage: "complete", basis: "owner-assumption", unit: "sessions" }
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
      edges: [{ source: "linkedin-articles", destination: "personal-site", value: 8, status: "complete", coverage: "complete", basis: "owner-assumption", unit: "sessions" }],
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
        edges: [{ source: "cloudy-things", destination: "personal-site", value: null, status: "unknown", coverage: "unknown", basis: "owner-assumption", unit: "sessions" }],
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
  const graphBody = sqlHistoryFixture();
  const body = forecastSortCacheFixture();
  body.activities.find(({ id }) => id === "views-unknown").baseline = { value: null, unit: "views", status: "unknown",
    evidence: { outboundRates: [{ destination: "simple-aws", numerator: 9, denominator: null, value: null, status: "unknown" }] } };
  const forecastCalls = [];
  const page = makeDashboardPage({ responseBody: graphBody, fetchFixture: async (url) => {
    const parsed = new URL(String(url), audienceOrigin);
    if (parsed.pathname === "/api/audience/forecast") {
      forecastCalls.push(String(url));
      return { ok: true, status: 200, headers: fetchHeaders(), json: async () => body };
    }
    return { ok: true, status: 200, headers: fetchHeaders(), json: async () => graphBody };
  } });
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
  const graphBody = sqlHistoryFixture();
  const forecastCalls = [];
  const page = makeDashboardPage({ responseBody: graphBody, fetchFixture: async (url) => {
    const parsed = new URL(String(url), audienceOrigin);
    if (parsed.pathname === "/api/audience/forecast") {
      const query = Object.fromEntries(parsed.searchParams.entries());
      forecastCalls.push(query);
      return { ok: true, status: 200, headers: fetchHeaders(), json: async () => forecastUiFixture(query) };
    }
    return { ok: true, status: 200, headers: fetchHeaders(), json: async () => graphBody };
  } });
  vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
  await untilEditorUpdates(() => page.nodeList.children.length > 0, "the SQL History surface list rendered");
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
  const fetchCountBeforeSurface = forecastCalls.length;
  simpleNode.click();
  await untilEditorUpdates(() => page.forecastSurface.value === "simple-aws"
    && forecastRowFor(page, "simple-aws-article-email") && !forecastRowFor(page, "linkedin-post"),
    "selecting a node scopes the received comparison locally");
  assert.equal(forecastCalls.length, fetchCountBeforeSurface,
    "selecting a surface reuses the received SQL comparison");
  assert.equal(page.forecastSurface.value, "simple-aws");
  assert.ok(forecastRowFor(page, "simple-aws-article-email"), "the selected node's activity is shown");
  assert.equal(forecastRowFor(page, "linkedin-post"), undefined, "activities from another node leave the scoped comparison");

  page.forecastSurface.value = "all";
  page.forecastSurface.dispatch("change");
  await untilEditorUpdates(() => page.forecastRows.children.length > 0 && forecastRowFor(page, "linkedin-post"),
    "All surfaces restores the broad comparison locally");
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
  const graphBody = sqlHistoryFixture();
  const forecastCalls = [];
  const page = makeDashboardPage({ responseBody: graphBody, fetchFixture: async (url) => {
    const parsed = new URL(String(url), audienceOrigin);
    if (parsed.pathname === "/api/audience/forecast") {
      const query = Object.fromEntries(parsed.searchParams.entries());
      forecastCalls.push(query);
      return { ok: true, status: 200, headers: fetchHeaders(), json: async () => forecastUiFixture(query) };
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
    { horizon: "365", language: "all", metric: "new-people", sort: "per-hour" });
  assert.equal(forecastCalls.at(-1).destination, undefined,
    "a non-growth outcome does not send an unrelated destination");

  page.forecastLanguage.value = "all";
  page.forecastLanguage.dispatch("change");
  page.forecastMetric.value = "growth";
  page.forecastMetric.dispatch("change");
  page.forecastDestination.value = "robot-runner";
  page.forecastDestination.dispatch("change");
  await untilEditorUpdates(() => page.forecastDestination.value === "robot-runner"
    && forecastRowFor(page, "simple-aws-article-email"), "the growth destination filtered the received SQL result");
  assert.equal(forecastCalls.at(-1).metric, "new-people",
    "changing outcomes reuses the received SQL result when its canonical references are present");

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
  const graphBody = sqlHistoryFixture();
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
  await untilEditorUpdates(() => pending.some(({ query }) => query.horizon === "365" && query.language === "all"),
    "the combined horizon and language choice issues an all-language SQL request");
  const newest = pending.findLast(({ query }) => query.horizon === "365" && query.language === "all");
  const newestBody = forecastUiFixture({ horizon: "365", language: "es" });
  const newestId = "cloudy-article";
  newest.resolve({ ok: true, status: 200, headers: fetchHeaders(), json: async () => newestBody });
  await untilEditorUpdates(() => forecastRowFor(page, newestId), `the newest response renders (${page.forecastLanguage.value}; ${page.forecastRows.descendants().map((row) => row.getAttribute("data-activity-id"))})`);
  for (const earlier of pending.filter((request) => request !== newest)) {
    earlier.resolve({ ok: true, status: 200, headers: fetchHeaders(), json: async () => forecastUiFixture() });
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
  const graphBody = sqlHistoryFixture();
  const page = makeDashboardPage({ responseBody: graphBody, fetchFixture: async (url) => {
    const parsed = new URL(String(url), audienceOrigin);
    if (parsed.pathname === "/api/audience/forecast") {
      return { ok: true, status: 200, headers: fetchHeaders(), json: async () => forecastUiFixture() };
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
  const graphBody = sqlHistoryFixture();
  let forecastCalls = 0;
  let fail365;
  const page = makeDashboardPage({ responseBody: graphBody, fetchFixture: async (url) => {
    const parsed = new URL(String(url), audienceOrigin);
    if (parsed.pathname === "/api/audience/forecast") {
      forecastCalls += 1;
      if (parsed.searchParams.get("horizon") === "365") {
        return new Promise((resolve) => { fail365 = resolve; });
      }
      return { ok: true, status: 200, headers: fetchHeaders(), json: async () => forecastUiFixture() };
    }
    return { ok: true, status: 200, headers: fetchHeaders(), json: async () => graphBody };
  } });
  vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
  await untilEditorUpdates(() => page.nodeList.children.length > 0, "the SQL History surface list rendered");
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
  const body = sqlHistoryFixture();
  const page = makeDashboardPage({ responseBody: body });
  const source = readFileSync(uiPath, "utf8");
  vm.runInNewContext(source, page.context, { filename: uiPath.pathname });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(page.fetchCalls.length, 2, "the SQL client reads History and its publication cut on load");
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
  const body = sqlHistoryFixture({ start: "2026-11-01", end: "2026-12-01" });
  const metricTexts = (page) => {
    const heading = page.nodeList.descendants().find((element) =>
      element.tagName === "BUTTON" && element.getAttribute("data-node-id") === "linkedin-articles");
    assert.ok(heading, "the LinkedIn node is rendered");
    return heading.parentNode.descendants()
      .filter((element) => element.getAttribute("class") === "audience-node-metric")
      .map((item) => item.descendants().map(({ textContent }) => textContent).join(" "));
  };

  for (const [locale, measure, observation, interval] of [
    ["en", "Members reached", "Last evidence: 2026-12-01T12:00:00.000Z", "Report interval: 2026-11-01–2026-11-30"],
    ["es", "Miembros alcanzados", "Última evidencia: 2026-12-01T12:00:00.000Z", "Intervalo del reporte: 2026-11-01–2026-11-30"]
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
      versions: publicationVersions,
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
  const body = sqlHistoryFixture();
  const observedAt = body.versions.reports.traffic[0].observedAt.slice(0, 10);
  const trafficMetric = body.graph.nodes.find(({ id }) => id === "personal-site").metrics[0];
  trafficMetric.status = "partial";
  trafficMetric.qualifications = ["sampled", "thresholding", "other-row"];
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
  const body = sqlHistoryFixture();
  const totalReach = body.publicSummary.groups.contentReach.results.find(({ period, language }) => period === "total" && language === "all");
  totalReach.views = 203_597;
  totalReach.value = 203_597;
  const page = makeDashboardPage({ locale: "es", responseBody: body });
  vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
  await new Promise((resolve) => setImmediate(resolve));

  const publicValues = page.comparison.descendants().map((child) => child.textContent).join(" ");
  assert.match(publicValues, /203\.597 vistas/);
  page.simpleOut.dispatch("keydown", { key: "Enter" });
  assert.match(page.detail.textContent, /5 clics/);
});

test("forecast transitions clear stale node detail through loading, failure and recovery", async () => {
  const graphBody = sqlHistoryFixture();
  let fail365;
  let forecastCalls = 0;
  const page = makeDashboardPage({ responseBody: graphBody, fetchFixture: async (url) => {
    const parsed = new URL(String(url), audienceOrigin);
    if (parsed.pathname === "/api/audience/forecast") {
      forecastCalls += 1;
      if (parsed.searchParams.get("horizon") === "365") {
        return new Promise((resolve) => { fail365 = resolve; });
      }
      return { ok: true, status: 200, headers: fetchHeaders(), json: async () => forecastUiFixture() };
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

test("forecast node selection reuses the received SQL result and updates detail", async () => {
  const graphBody = sqlHistoryFixture();
  let forecastCalls = 0;
  const page = makeDashboardPage({ responseBody: graphBody, fetchFixture: async (url) => {
    const parsed = new URL(String(url), audienceOrigin);
    if (parsed.pathname === "/api/audience/forecast") {
      forecastCalls += 1;
      const source = forecastUiFixture();
      return { ok: true, status: 200, headers: fetchHeaders(), json: async () => source };
    }
    return { ok: true, status: 200, headers: fetchHeaders(), json: async () => graphBody };
  } });
  vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
  await untilEditorUpdates(() => page.nodeList.children.length > 0, "the SQL History surface list rendered");
  page.forecastMode.value = "comparison";
  page.forecastMode.dispatch("change");
  await untilEditorUpdates(() => forecastCalls === 1 && page.graph.descendants().some((element) => element.__audienceGenerated
    && element.getAttribute("data-node-id") === "simple-aws"),
  "the initial forecast graph rendered its selectable surface");

  const node = page.graph.descendants().find((element) => element.__audienceGenerated
    && element.getAttribute("data-node-id") === "simple-aws");
  node.click();
  assert.equal(forecastCalls, 2, "selecting a surface requests its scoped SQL result");
  assert.equal(page.forecastSurface.value, "simple-aws", "the selected forecast surface remains scoped");
  assert.ok(page.graph.descendants().some((element) => element.__audienceGenerated
    && element.getAttribute("data-node-id") === "simple-aws"),
  "the scoped SQL result retains the selected surface");
});

test("history UI displays an explicit complete GA4 zero without fabricating a daily row", async () => {
  const body = sqlHistoryFixture();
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
    versions: publicationVersions,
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

function forecastPublication(slug, language = "en", publishedAt = "2025-01-01") {
  return {
    sourceId: "linkedin-articles",
    title: `Forecast ${slug}`,
    language,
    publishedAt,
    url: `https://www.linkedin.com/pulse/${slug}`
  };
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
  vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
  await untilEditorUpdates(() => page.nodeList.descendants().some((element) => /7 users/.test(element.textContent)),
    "visitor latest metrics rendered");
  const text = [page.nodeList, ...page.nodeList.descendants()].map((element) => element.textContent).join(" ");
  assert.match(text, /7 users/);
  assert.match(text, /3 users/);
  assert.match(text, /2026-01-01 - 2026-01-01/);
  assert.doesNotMatch(text, /measurement is incomplete/i);
});

test("YouTube recordings stay reachable from the rendered surface metric", async () => {
  const range = { start: "2026-12-15", end: "2026-12-17", language: "all" };
  const versions = { configRevision: "y".repeat(40), dataRevision: 1, calculationVersion: CALCULATION_VERSION };
  const body = { range, versions, focus: "youtube", series: [], totals: {}, coverage: {}, sourceHistory: {},
    graph: { nodes: [{ id: "youtube", label: "YouTube", metrics: [{ label: "recordings", report: "recordings",
      value: null, unit: "views", coverage: "complete", status: "unknown", sourceId: "youtube" }] }], edges: [] } };
  const page = makeDashboardPage({ responseBody: body });
  vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
  await untilEditorUpdates(() => page.nodeList.descendants().some((element) =>
    element.tagName === "BUTTON" && element.getAttribute("data-audience-report") === "recordings"),
  "YouTube recordings report action rendered");
  const action = page.nodeList.descendants().find((element) => element.tagName === "BUTTON" &&
    element.getAttribute("data-audience-report") === "recordings");
  assert.equal(action.getAttribute("data-source-id"), "youtube");
  action.click();
  await flushDashboard();
  const request = page.fetchCalls.find(({ url }) => {
    const parsed = new URL(url, audienceOrigin);
    return parsed.searchParams.get("panel") === "report" && parsed.searchParams.get("source") === "youtube" &&
      parsed.searchParams.get("report") === "recordings";
  });
  assert.ok(request, "the visible action follows the SQL report path");
});

test("recording history labels time zone, language and measurement in both locales", async () => {
  for (const [locale, zone, language, value] of [["es", "Zona horaria", "Idioma", "Valor"], ["en", "Time zone", "Language", "Value"]]) {
    const body = {
      range: { start: "2026-12-15", end: "2026-12-17", language: "all" },
      versions: { configRevision: "a".repeat(40), dataRevision: 1, calculationVersion: CALCULATION_VERSION },
      graph: { nodes: [], edges: [] }, series: [], totals: {}, coverage: {},
      sourceHistory: { youtube: { recordings: { basis: "observed", timeZone: "UTC", coverage: "complete", unit: "views",
        rows: [{ observedAt: "2026-12-15T12:00:00.000Z", recordingId: "Video001", title: "Recorded talk",
          language: "es", unit: "views", value: 300, coverage: "complete" }] } } }
    };
    const page = makeDashboardPage({ locale, responseBody: body });
    vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
    await untilEditorUpdates(() => historyText(page.sourceHistory).includes("UTC"), "recording history rendered");
    assert.ok(historyText(page.sourceHistory).includes(zone + ": UTC"));
    const headers = page.sourceHistory.descendants().filter(el => el.tagName === "TH").map(el => el.textContent);
    assert.deepEqual(headers.slice(1, 3), [language, value]);
  }
});

test("catalog recording metadata without a measurement value is not rendered as an error", async () => {
  const range = { start: "2026-12-15", end: "2026-12-17", language: "all" };
  const versions = { configRevision: "z".repeat(40), dataRevision: 1, calculationVersion: CALCULATION_VERSION };
  const body = { range, versions, graph: { nodes: [], edges: [] }, series: [], totals: {}, coverage: {},
    sourceHistory: { talks: { recordings: { basis: "catalog", coverage: "complete", rows: [{ id: "Video001",
      recordingId: "Video001", title: "Catalog recording", language: "en", date: "2026-12-01", scope: "attributable" }] } } } };
  const page = makeDashboardPage({ responseBody: body });
  vm.runInNewContext(readFileSync(uiPath, "utf8"), page.context, { filename: uiPath.pathname });
  await untilEditorUpdates(() => page.sourceHistory.descendants().some((element) =>
    element.tagName === "TH" && element.textContent === "Catalog recording"), "catalog recording rendered");
  const text = historyText(page.sourceHistory);
  assert.match(text, /Catalog recording/);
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
