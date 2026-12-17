import { createHash } from "node:crypto";
import collector from "./content-stats-collector.cjs";

const {
  acquireNewsletterEngagement,
  acquireNewsletterSnapshot,
  newsletterEmailsSentScopeFingerprint,
  newsletterScopeFingerprint
} = collector;

const NEWSLETTER_SURFACE = "simple-aws";
const NEWSLETTER_PROVIDER = "beehiiv";
const PUBLIC_KINDS = Object.freeze([
  "newsletter-subscribers",
  "newsletter-emails-sent",
  "newsletter-email-opens",
  "newsletter-email-verified-clicks"
]);
const PERIOD_KINDS = new Set(["newsletter-email-opens", "newsletter-email-verified-clicks"]);
const PERIODS = Object.freeze(["7d", "30d", "90d", "12m", "ytd"]);
const MAX_SAFE_COUNT = Number.MAX_SAFE_INTEGER;

function fail(code, message = code) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function isObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function validDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function addDays(value, amount) {
  const date = new Date(`${value}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + amount);
  return date.toISOString().slice(0, 10);
}

function addMonths(value, amount) {
  const date = new Date(`${value}T00:00:00.000Z`);
  date.setUTCMonth(date.getUTCMonth() + amount);
  return date.toISOString().slice(0, 10);
}

function nowDate(value) {
  const resolved = typeof value === "function" ? value() : value ?? new Date();
  const date = resolved instanceof Date ? new Date(resolved) : new Date(resolved);
  if (Number.isNaN(date.getTime())) throw fail("MEASUREMENT_NOW_INVALID");
  return date;
}

function selectorFor(scope) {
  const selector = scope?.selector;
  if (!isObject(selector) || typeof selector.publicationId !== "string" || !selector.publicationId.trim() ||
      selector.language !== "en") throw fail("NEWSLETTER_CONFIGURATION_INVALID");
  return { publicationId: selector.publicationId.trim(), language: "en" };
}

function validateScope(scope) {
  if (!isObject(scope) || scope.surfaceId !== NEWSLETTER_SURFACE || scope.provider !== NEWSLETTER_PROVIDER ||
      !PUBLIC_KINDS.includes(scope.kind) || scope.definitionVersion !== 1 || scope.timeZone !== "UTC") {
    throw fail("NEWSLETTER_SCOPE_INVALID");
  }
  return selectorFor(scope);
}

function dateRange(period, now, recordedSince) {
  const today = now.toISOString().slice(0, 10);
  const end = addDays(today, -3);
  if (period === "total") {
    const start = recordedSince ?? null;
    if (!validDate(start) || start > end) throw fail("NEWSLETTER_TOTAL_START_INVALID");
    return { start, end };
  }
  if (period === "ytd") return { start: `${today.slice(0, 4)}-01-01`, end };
  if (period === "12m") return { start: addMonths(addDays(end, 1), -12), end };
  const days = { "7d": 7, "30d": 30, "90d": 90 }[period];
  if (!days) throw fail("NEWSLETTER_PERIOD_INVALID");
  return { start: addDays(end, -(days - 1)), end };
}

export function newsletterPublicScopes(selector) {
  const selected = selectorFor({ selector });
  return PUBLIC_KINDS.map((kind) => ({
    surfaceId: NEWSLETTER_SURFACE,
    provider: NEWSLETTER_PROVIDER,
    kind,
    definitionVersion: 1,
    timeZone: "UTC",
    selector: { ...selected }
  }));
}

export function newsletterPublicSliceKeys(kind, now = new Date(), { recordedSince } = {}) {
  if (!PUBLIC_KINDS.includes(kind)) throw fail("NEWSLETTER_SCOPE_INVALID");
  if (!PERIOD_KINDS.has(kind)) return ["current"];
  const keys = [...PERIODS];
  if (recordedSince !== undefined) {
    dateRange("total", nowDate(now), recordedSince);
    keys.push("total");
  }
  return keys;
}

function count(value) {
  return Number.isSafeInteger(value) && value >= 0 && value <= MAX_SAFE_COUNT;
}

function observationId(scope, sliceKey, metric, value, observedAt) {
  return createHash("sha256").update(JSON.stringify([
    NEWSLETTER_SURFACE, NEWSLETTER_PROVIDER, scope.kind, scope.selector.publicationId, sliceKey, metric, value, observedAt
  ])).digest("hex");
}

function publicReport(scope, sliceKey, start, end, observedAt, status, observation) {
  return {
    scope: { ...scope, selector: { ...scope.selector } },
    sliceKey,
    start,
    end: addDays(end, 1),
    observedAt,
    basis: scope.kind === "newsletter-subscribers" ? "current"
      : scope.kind === "newsletter-emails-sent" ? "cumulative"
        : sliceKey === "total" ? "reported-history" : "period",
    status,
    coverage: [{ start, end: addDays(end, 1), status }],
    rows: [],
    ...(observation ? { observations: [observation] } : {})
  };
}

async function snapshotFor(selector, now, options) {
  const cache = options.cache;
  const key = `snapshot:${selector.publicationId}:${now.toISOString()}`;
  if (cache instanceof Map && cache.has(key)) return cache.get(key);
  const acquire = options.acquireSnapshot ?? acquireNewsletterSnapshot;
  if (typeof acquire !== "function") throw fail("NEWSLETTER_ACQUISITION_UNAVAILABLE");
  const pending = Promise.resolve(acquire(selector, options.env ?? {}, now, options));
  if (cache instanceof Map) {
    cache.set(key, pending);
    pending.catch(() => { if (cache.get(key) === pending) cache.delete(key); });
  }
  return pending;
}

async function engagementGroups(selector, now, options) {
  const cache = options.cache;
  const recordedSince = options.recordedSince;
  const key = `engagement:${selector.publicationId}:${now.toISOString()}:${recordedSince ?? ""}`;
  if (cache instanceof Map && cache.has(key)) return cache.get(key);
  const acquire = options.acquireEngagement ?? acquireNewsletterEngagement;
  if (typeof acquire !== "function") throw fail("NEWSLETTER_ACQUISITION_UNAVAILABLE");
  const pending = Promise.resolve(acquire(selector, options.env ?? {}, now, options));
  if (cache instanceof Map) {
    cache.set(key, pending);
    pending.catch(() => { if (cache.get(key) === pending) cache.delete(key); });
  }
  return pending;
}

async function acquireCurrent(scope, sliceKey, now, options) {
  const selector = selectorFor(scope);
  const snapshot = await snapshotFor(selector, now, options);
  const field = scope.kind === "newsletter-subscribers" ? "subscribers" : "sent";
  const value = scope.kind === "newsletter-subscribers" ? snapshot?.subscribers : snapshot?.sent;
  if (!count(value)) throw fail("NEWSLETTER_RESPONSE_INVALID");
  const observedAt = typeof snapshot.observedAt === "string" && !Number.isNaN(Date.parse(snapshot.observedAt))
    ? new Date(snapshot.observedAt).toISOString() : now.toISOString();
  const day = observedAt.slice(0, 10);
  const legacyScopeId = scope.kind === "newsletter-subscribers"
    ? newsletterScopeFingerprint(selector)
    : newsletterEmailsSentScopeFingerprint(selector);
  const observation = {
    id: observationId(scope, sliceKey, scope.kind, value, observedAt),
    metric: scope.kind,
    subjectKey: `${NEWSLETTER_SURFACE}|${scope.kind}|${selector.publicationId}|${sliceKey}`,
    value,
    unit: field,
    period: sliceKey,
    periodKey: sliceKey,
    periodStart: day,
    periodEnd: addDays(day, 1),
    asOf: observedAt,
    observedAt,
    basis: scope.kind === "newsletter-subscribers" ? "snapshot" : "cumulative",
    provenance: { source: "beehiiv", publicFamily: scope.kind, scopeId: legacyScopeId, providerMetric: scope.kind === "newsletter-subscribers" ? "active_subscriptions" : "total_sent", period: sliceKey },
    coverage: "complete"
  };
  return publicReport(scope, sliceKey, day, day, observedAt, "complete", observation);
}

async function acquirePeriodFromPublicGroup(scope, sliceKey, now, options) {
  const selector = selectorFor(scope);
  const groups = await engagementGroups(selector, now, options);
  const group = scope.kind === "newsletter-email-opens" ? groups?.opens : groups?.verifiedClicks;
  const record = group?.records?.[sliceKey];
  if (!record || !validDate(record.startDate) || !validDate(record.endDate)) {
    const fallback = dateRange(sliceKey, now, options.recordedSince);
    return publicReport(scope, sliceKey, fallback.start, fallback.end,
      typeof groups?.observedAt === "string" ? groups.observedAt : now.toISOString(), "partial", null);
  }
  const valueKey = scope.kind === "newsletter-email-opens" ? "opens" : "clicks";
  const value = record[valueKey];
  const observedAt = typeof record.collectedAt === "string" && !Number.isNaN(Date.parse(record.collectedAt))
    ? new Date(record.collectedAt).toISOString() : now.toISOString();
  if (!count(value)) return publicReport(scope, sliceKey, record.startDate, record.endDate, observedAt, "partial", null);
  const observation = {
    id: observationId(scope, sliceKey, scope.kind, value, observedAt),
    metric: scope.kind,
    subjectKey: `${NEWSLETTER_SURFACE}|${scope.kind}|${selector.publicationId}|${sliceKey}`,
    value,
    unit: valueKey,
    period: sliceKey,
    periodKey: sliceKey,
    periodStart: record.startDate,
    periodEnd: addDays(record.endDate, 1),
    asOf: observedAt,
    observedAt,
    basis: record.basis,
    provenance: { source: "beehiiv", publicFamily: scope.kind, scopeId: record.scopeId,
      providerMetric: valueKey === "opens" ? "total_opens" : "total_verified_clicks", period: sliceKey },
    coverage: "complete"
  };
  return publicReport(scope, sliceKey, record.startDate, record.endDate, observedAt, "complete", observation);
}

export async function acquireNewsletterReport(scope, sliceKey, options = {}) {
  const selector = validateScope(scope);
  if (typeof sliceKey !== "string" || !sliceKey.trim()) throw fail("NEWSLETTER_PERIOD_INVALID");
  const now = nowDate(options.now);
  if (!PERIOD_KINDS.has(scope.kind)) return acquireCurrent({ ...scope, selector }, sliceKey, now, options);
  if (![...PERIODS, "total"].includes(sliceKey)) throw fail("NEWSLETTER_PERIOD_INVALID");
  return acquirePeriodFromPublicGroup({ ...scope, selector }, sliceKey, now, options);
}

export function createNewsletterAcquirer(options = {}) {
  const cache = options.cache instanceof Map ? options.cache : new Map();
  return (scope, sliceKey, invocation = {}) => acquireNewsletterReport(scope, sliceKey, {
    ...options,
    ...invocation,
    cache
  });
}
