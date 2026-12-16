export const catalogFamilies = { articles: "articles", books: "books", courses: "books", deliveries: "talks", recordings: "talks" };
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { createRequire } from "node:module";
import { loadAggregates, snapshotRule } from "./audience-history-aggregates.mjs";
import { historyFlow } from "./audience-history-flow.mjs";
import { confirmedOwnerPredicate, effectivePublicationLanguage, unresolvedLanguageQuantitySql, quantityWitnessSql } from "./audience-temporal-attribution.mjs";
import { instrumentationCoverage } from "./audience-instrumentation.mjs";
import { CALCULATION_VERSION } from "./audience-calculation-version.mjs";
import { isGa4SeriesKind, isGa4SelectorKind, sameGa4Selector } from "./audience-ga4-semantic-selector.mjs";
import forecast from "./audience-forecast.cjs";

const require = createRequire(import.meta.url);
const { cleanAlias, normalizeSurfaceAlias } = require("./audience-aliases.cjs");
const { summarizeQuantity, combineQuantities } = require("./audience-measurement.cjs");

const DEFAULT_SCHEMA = "audience_catalog";
const DEFAULT_PAGE_SIZE = 200;
const DEFAULT_PAGE_BYTES = 48 * 1024;
const COVERAGE_RANK = { complete: 0, partial: 1, unknown: 2 };
function mergeCoverage(left, right) {
  return (COVERAGE_RANK[right] ?? 2) > (COVERAGE_RANK[left] ?? 0) ? (right ?? "unknown") : (left ?? "complete");
}
const DAILY_KINDS = new Set(["traffic", "sessions", "inbound", "outbound"]);
const FACT_KINDS = new Set(["postStats", "emailActivity", "subscriptionSignups", "subscriptionStock", "counterSnapshot"]);
// These families are point-in-time observations, not additive daily facts.
const TYPED_FACT_KINDS = new Set(["postStats", "subscriptionStock", "counterSnapshot"]);
const OBSERVATION_KINDS = new Set(["observation", "robot-product", "visitors"]);
// These report families use a GA4 selector when their provider is GA4. Keep
// this admission set local to History: GA4_SERIES_KINDS also governs the
// daily-series overlap writer and must not be widened for observations.
const REPORT_KINDS = new Set([
  ...DAILY_KINDS, "email", "verified-signups", "signups", ...FACT_KINDS, ...OBSERVATION_KINDS
]);

const TABLES = {
  traffic: "daily_traffic",
  sessions: "daily_sessions",
  inbound: "daily_arrival",
  outbound: "daily_click",
  email: "daily_email",
  "verified-signups": "signup_day",
  signups: "signup_day",
  emailActivity: "daily_email",
  subscriptionSignups: "signup_day",
  postStats: "observation",
  subscriptionStock: "observation",
  counterSnapshot: "observation",
  observation: "observation",
  "robot-product": "observation",
  visitors: "observation"
};

const LABELS = {
  "personal-site": "guilleojeda.com",
  "simple-aws": "Simple AWS",
  "cloudy-things": "Cloudy Things",
  "donde-aprendo-aws": "Dónde Aprendo AWS",
  "robot-runner": "Robot Runner",
  "builder-center": "AWS Builder Center",
  "linkedin-articles": "LinkedIn",
  caylent: "Caylent",
  "aws-for-engineers": "AWS for Engineers",
  "dev-community": "DEV Community",
  talks: "Charlas y grabaciones",
  books: "Libros y curso",
  course: "Curso",
  search: "Buscadores",
  direct: "Tráfico directo",
  "unknown-referral": "Otros orígenes",
  "other-external": "Otros sitios"
};

function error(code, message = code) {
  const value = new Error(message);
  value.code = code;
  return value;
}

function isObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function nextDay(value) {
  return new Date(Date.parse(`${value}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);
}

function addDays(value, days) {
  return new Date(Date.parse(`${value}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);
}

function inclusiveEnd(value) {
  return isDate(value) ? addDays(value, -1) : null;
}

function eachDay(start, end) {
  const result = [];
  for (let day = start; day <= end; day = nextDay(day)) result.push(day);
  return result;
}

function instant(value) {
  if (value === null || value === undefined) return null;
  const raw = String(value);
  const local = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2}(?:\.\d+)?)$/u.exec(raw);
  const parsed = new Date(local ? `${local[1]}T${local[2]}Z` : raw);
  return Number.isNaN(parsed.getTime()) ? raw : parsed.toISOString();
}

function json(value, fallback = null) {
  if (value === null || value === undefined) return fallback;
  if (typeof value === "object") return value;
  try { return JSON.parse(value); } catch { return fallback; }
}

function cell(value) {
  if (!value || value.isNull) return null;
  if (value.stringValue !== undefined) return value.stringValue;
  if (value.longValue !== undefined) return Number(value.longValue);
  if (value.doubleValue !== undefined) return Number(value.doubleValue);
  if (value.booleanValue !== undefined) return value.booleanValue;
  return value.blobValue ?? null;
}

function asRows(result) {
  if (Array.isArray(result)) return result;
  return (result?.records ?? []).map((row) => row.map(cell));
}

function awsValue(value) {
  if (value === null || value === undefined) return { isNull: true };
  if (typeof value === "boolean") return { booleanValue: value };
  if (typeof value === "number" && Number.isSafeInteger(value)) return { longValue: value };
  if (typeof value === "number") return { doubleValue: value };
  return { stringValue: String(value) };
}

export function parameter(name, raw) {
  return { name, value: awsValue(raw) };
}

function identifier(raw) {
  if (typeof raw !== "string" || !/^[a-z_][a-z0-9_]*$/u.test(raw)) throw error("invalid_schema");
  return `"${raw}"`;
}

export function stable(raw) {
  if (raw === null || typeof raw !== "object") return JSON.stringify(raw);
  if (Array.isArray(raw)) return `[${raw.map(stable).join(",")}]`;
  return `{${Object.keys(raw).sort().map((key) => `${JSON.stringify(key)}:${stable(raw[key])}`).join(",")}}`;
}

export function digest(raw) {
  return createHash("sha256").update(stable(raw)).digest("hex");
}

export function resolveHistorySurface(raw) {
  const cleaned = cleanAlias(raw);
  return cleaned ? normalizeSurfaceAlias(cleaned, cleaned) : raw;
}

function reportUnit(kind) {
  if (["traffic", "postStats", "counterSnapshot"].includes(kind)) return "views";
  if (kind === "outbound") return "clicks";
  if (kind === "emailActivity") return "events";
  if (kind === "email") return "email-events";
  if (["verified-signups", "signups"].includes(kind)) return "verified-signups";
  if (["subscriptionSignups", "subscriptionStock"].includes(kind)) return "subscriptions";
  if (kind === "visitors") return "users";
  if (OBSERVATION_KINDS.has(kind)) return "mixed";
  return "sessions";
}

function reportDatePredicate(kind) {
  if (kind === "visitors") return "retired_at IS NULL AND period_end > CAST(:start_day AS date) AND period_start < CAST(:end_exclusive AS date)";
  if (TYPED_FACT_KINDS.has(kind)) {
    const capture = kind === "subscriptionStock"
      ? "COALESCE(as_of, period_start::timestamptz, observed_at)"
      : "COALESCE(as_of, observed_at)";
    return `retired_at IS NULL AND ${capture} >= CAST(:start_day AS timestamptz) AND ${capture} < CAST(:end_exclusive AS timestamptz)`;
  }
  return OBSERVATION_KINDS.has(kind)
    ? "retired_at IS NULL AND observed_at >= CAST(:start_day AS timestamptz) AND observed_at < CAST(:end_exclusive AS timestamptz)"
    : "day >= CAST(:start_day AS date) AND day < CAST(:end_exclusive AS date)";
}

function languagePredicate(kind, language, params, group = null, { typedObservation = TYPED_FACT_KINDS.has(kind) } = {}) {
  if (language === "all" || ["sessions", "email", ...OBSERVATION_KINDS].includes(kind)) return "";
  params.push(parameter("language", language));
  if (typedObservation && TYPED_FACT_KINDS.has(kind)) {
    if (group?.scopeLanguage) {
      params.push(parameter("scope_language", group.scopeLanguage));
      return " AND COALESCE(d.language, :scope_language) = :language";
    }
    return " AND COALESCE(d.language, 'unassigned') = :language";
  }
  if (kind === "emailActivity" || kind === "subscriptionSignups") {
    if (group?.scopeLanguage) {
      params.push(parameter("scope_language", group.scopeLanguage));
      return kind === "emailActivity"
        ? " AND :scope_language = :language"
        : " AND COALESCE(NULLIF(d.language, 'unassigned'), :scope_language) = :language";
    }
    return kind === "emailActivity" ? " AND TRUE" : " AND d.language = :language";
  }
  if (FACT_KINDS.has(kind)) {
    const scopeLanguage = group?.scopeLanguage;
    if (scopeLanguage) {
      params.push(parameter("scope_language", scopeLanguage));
      return " AND COALESCE(payload->>'language', :scope_language) = :language";
    }
    return " AND COALESCE(payload->>'language', 'unassigned') = :language";
  }
  return " AND language = :language";
}

function reportIds(reports, params, prefix = "report") {
  if (!reports?.length) return "NULL";
  params.push(...reports.map((report, index) => parameter(`${prefix}_${index}`, report.id)));
  return reports.map((_, index) => `:${prefix}_${index}`).join(", ");
}

function coverageDays(segments, start, end) {
  const result = new Map();
  const endExclusive = nextDay(end);
  for (const item of segments ?? []) {
    const from = item.start > start ? item.start : start;
    const to = item.end < endExclusive ? item.end : endExclusive;
    if (from >= to) continue;
    for (let day = from; day < to; day = nextDay(day)) result.set(day, item.status);
  }
  return result;
}

// Apply the same per-day override used by reportCoverage(). A partial-day
// qualification fills a missing day or downgrades a complete segment, but it
// never masks an explicit partial/unknown/failed segment.
function coverageForDay(segmentStatus, partialDay = false) {
  if (partialDay && (segmentStatus === null || segmentStatus === undefined || segmentStatus === "complete")) return "partial";
  return segmentStatus === "complete" ? "complete" : segmentStatus === "partial" ? "partial" : "unknown";
}

function coverageStatus(segments, start, end, reportStatus = "complete") {
  const days = eachDay(start, end);
  const byDay = coverageDays(segments, start, end);
  if (!days.length || !days.some((day) => byDay.has(day))) return "unknown";
  if (days.some((day) => !byDay.has(day) || byDay.get(day) !== "complete")) {
    return days.some((day) => ["complete", "partial"].includes(byDay.get(day))) ? "partial" : "unknown";
  }
  return reportStatus === "unknown" ? "unknown" : "complete";
}

function qualificationsPartialDays(qualifications) {
  if (!isObject(qualifications) || !Array.isArray(qualifications.partialDays)) return [];
  return qualifications.partialDays.filter(isDate);
}

function reportCoverage(report) {
  const result = [...(report.coverage ?? [])];
  for (const day of qualificationsPartialDays(report.qualifications)) {
    const existing = result.find((segment) => segment.start <= day && day < segment.end);
    if (coverageForDay(existing?.status, true) === "partial" && existing?.status !== "partial") {
      result.push({ start: day, end: nextDay(day), status: "partial" });
    }
  }
  return result;
}

function groupCoverage(group, range) {
  return coverageStatus(group.reports.flatMap(reportCoverage), range.start, range.end,
    group.reports.every((report) => report.status === "complete") ? "complete" : "partial");
}

function mergedQualifications(reports) {
  const values = reports.map((report) => report.qualifications).filter((item) => Array.isArray(item) ? item.length : isObject(item) && Object.keys(item).length);
  if (!values.length) return undefined;
  if (values.every(Array.isArray)) return [...new Set(values.flat().map((item) => JSON.stringify(item)))].map((item) => JSON.parse(item));
  return Object.assign({}, ...values.map((item) => Array.isArray(item) ? { provider: item } : item));
}

function latestObserved(reports) {
  return reports.map((report) => report.observedAt).filter(Boolean).sort().at(-1) ?? null;
}

function scopeLanguage(reports, kind) {
  if (!FACT_KINDS.has(kind)) return null;
  const languages = new Set(reports.map((report) => report.selector?.language).filter((item) => ["en", "es", "unassigned"].includes(item)));
  return languages.size === 1 ? [...languages][0] : null;
}

function usesGa4Selector(kind, provider) {
  return provider === "ga4" && isGa4SelectorKind(kind);
}

function selectorMatches(candidate, selector, report) {
  if (!isObject(candidate) || !isObject(selector)) return false;
  if (usesGa4Selector(report.reportKind, report.provider)) {
    return sameGa4Selector(candidate, selector, { rightTimeZone: report.timeZone });
  }
  return Object.entries(selector).every(([key, item]) => key === "backfillSince" && !Object.hasOwn(candidate, key)
    ? true : stable(candidate[key]) === stable(item));
}

function activeCandidates(settings, sourceId, kind, provider = null) {
  if (!isObject(settings)) return { found: false, enabled: false, candidates: [] };
  const result = { found: false, enabled: false, candidates: [] };
  if (["observation", "article-reach"].includes(kind) && provider !== "ga4") return result;
  const roots = [settings, settings.configuration, settings.selectors, settings.configuration?.selectors].filter(isObject);
  const ga4Selection = usesGa4Selector(kind, provider);
  const ga4Family = ga4Selection || isGa4SeriesKind(kind);
  const historyKeys = ga4Family ? ["ga4"]
    : kind === "verified-signups" ? ["signups"]
      : ["postStats", "emailActivity", "subscriptionSignups", "subscriptionStock"].includes(kind) ? ["beehiiv"]
        : kind === "counterSnapshot" ? ["hashnode", "product"] : kind === "robot-product" ? ["product"] : [];
  for (const root of roots) {
    const directGa4 = ga4Family ? root[sourceId]?.ga4 : undefined;
    if (directGa4 !== undefined) {
      result.found = true;
      if (isObject(directGa4)) { result.enabled = true; result.candidates.push(directGa4); }
    }
    const history = root.audienceHistory?.[sourceId];
    if (history !== undefined) {
      result.found = true;
      if (history === true) result.enabled = true;
      if (isObject(history)) for (const key of historyKeys) {
        const value = history[key];
        if (value === true) result.enabled = true;
        if (isObject(value)) { result.enabled = true; result.candidates.push(value); }
      }
    }
    const directKeys = ["traffic", "sessions", "inbound", "outbound", "visitors", "article-reach"].includes(kind)
      ? ["analytics", "directoryAnalytics", "personalAnalytics"]
      : ["postStats", "emailActivity", "subscriptionSignups", "subscriptionStock"].includes(kind)
        ? ["newsletter", "newsletterEngagements"] : [];
    for (const key of directKeys) {
      const selected = root[key];
      if (!isObject(selected) || (selected.id !== sourceId && !(key === "personalAnalytics" && sourceId === "personal-site") && !(key === "newsletter" && selected.id === sourceId))) continue;
      result.found = true;
      result.enabled = true;
      result.candidates.push(selected);
    }
  }
  return result;
}

function groupReports(reports, settings = null, { includeArticleReach = false } = {}) {
  const groups = new Map();
  for (const report of reports ?? []) {
    if (!REPORT_KINDS.has(report.reportKind) && !(includeArticleReach && report.reportKind === "article-reach")) continue;
    const ga4Report = usesGa4Selector(report.reportKind, report.provider);
    if (ga4Report && Number(report.definitionVersion ?? 1) !== 1) continue;
    // Publication observations from the owner or collector do not depend on
    // traffic configuration. GA4 observations use the same active population
    // and supported definition as daily reports and forecast samples.
    const active = activeCandidates(settings, report.surfaceId, report.reportKind, report.provider);
    if (active.found && isGa4SeriesKind(report.reportKind) && report.provider !== "ga4") continue;
    if (isObject(settings) && active.found && (!active.enabled || (ga4Report || active.candidates.length) && !active.candidates.some((candidate) => selectorMatches(candidate, report.selector, report)))) continue;
    const independentObservation = ["observation", "article-reach"].includes(report.reportKind) && report.provider !== "ga4";
    if (isObject(settings) && !active.found && !independentObservation) continue;
    const key = `${report.surfaceId}\u0000${report.reportKind}`;
    const group = groups.get(key) ?? { sourceId: report.surfaceId, reportName: report.reportKind, reports: [] };
    group.reports.push(report);
    groups.set(key, group);
  }
  for (const group of groups.values()) group.scopeLanguage = scopeLanguage(group.reports, group.reportName);
  return [...groups.values()];
}

function normalizeReport(row, coverageById) {
  return {
    id: row[0], scopeId: row[1], sliceKey: row[2], revision: Number(row[3] ?? 0), observedAt: instant(row[4]), collectedAt: instant(row[5]),
    periodStart: row[6] == null ? null : String(row[6]).slice(0, 10), periodEnd: row[7] == null ? null : String(row[7]).slice(0, 10), status: row[8], basis: row[9], qualifications: json(row[10], row[10]),
    metadata: json(row[11], {}), surfaceId: row[12], provider: row[13], reportKind: row[14], definitionVersion: Number(row[15] ?? 1),
    timeZone: row[16], selector: json(row[17], {}), coverage: coverageById.get(row[0]) ?? []
  };
}

function canonicalRow(kind, row, group, { typedObservation = TYPED_FACT_KINDS.has(kind) } = {}) {
  if (kind === "traffic") return { date: String(row[0]).slice(0, 10), language: row[1], path: row[2], views: row[3] == null ? null : Number(row[3]) };
  if (kind === "sessions") return { date: String(row[0]).slice(0, 10), sessions: row[1] == null ? null : Number(row[1]) };
  if (kind === "inbound") return { date: String(row[0]).slice(0, 10), path: row[1], language: row[2], sourceId: resolveHistorySurface(row[3]), source: row[3], medium: row[4], campaign: row[5], sessions: row[6] == null ? null : Number(row[6]) };
  if (kind === "outbound") return { date: String(row[0]).slice(0, 10), path: row[1], language: row[2], destinationId: resolveHistorySurface(row[3]), destination: row[3], clicks: row[4] == null ? null : Number(row[4]) };
  if (kind === "email" || kind === "emailActivity") return { date: String(row[0]).slice(0, 10), language: group?.scopeLanguage ?? "unassigned", observedAt: instant(row[1]), opens: row[2] == null ? null : Number(row[2]), uniqueOpens: row[3] == null ? null : Number(row[3]), verifiedClicks: row[4] == null ? null : Number(row[4]), uniqueVerifiedClicks: row[5] == null ? null : Number(row[5]) };
  if (kind === "verified-signups" || kind === "signups" || kind === "subscriptionSignups") {
    const value = { date: String(row[0]).slice(0, 10), language: row[1], value: row[2] == null ? null : Number(row[2]), observedCount: row[3] == null ? null : Number(row[3]), coverage: row[4], observedIntervals: row[5] ?? [] };
    return kind === "subscriptionSignups" ? { ...value, newSubscriptions: value.value } : value;
  }
  if (typedObservation) return canonicalObservationRow(row);
  if (FACT_KINDS.has(kind)) {
    const payload = json(row[1], {});
    const language = payload.language ?? group?.scopeLanguage;
    return { date: String(row[0]).slice(0, 10), ...payload, ...(language ? { language } : {}) };
  }
  const corrected = Boolean(row[17]);
  const retired = row[23] !== null && row[23] !== undefined;
  const value = retired ? null : corrected ? (row[18] == null ? null : Number(row[18])) : (row[9] == null ? null : Number(row[9]));
  const quantity = summarizeQuantity({ selectedCount: 1, knownSum: value, hasNull: value === null,
    unassignedKnownSum: row[7] === "unassigned" && value !== null ? value : 0,
    unassignedHasNull: row[7] === "unassigned" && value === null, language: row[7] ?? "unassigned",
    coverage: row[16] ?? "unknown", unit: row[10], absenceEntitled: false });
  return { id: row[0], subjectKey: row[1], metric: row[2], publicationId: row[3], recordingId: row[4], bookId: row[5], courseId: row[6],
    language: row[7], basis: row[8], originalValue: row[9] == null ? null : Number(row[9]),
    value, unit: row[10], quantityStatus: quantity.quantityStatus, status: quantity.quantityStatus, reason: quantity.reasons[0] ?? null,
    periodStart: row[11], periodEnd: row[12], asOf: instant(row[13]), observedAt: instant(row[14]), provenance: json(row[15], {}),
    coverage: row[16], correctionSet: corrected, correctedValue: corrected ? (row[18] == null ? null : Number(row[18])) : null,
    revision: Number(row[22] ?? 1), retired };
}

function canonicalObservationRow(row) {
  const corrected = Boolean(row[17]);
  const retired = row[23] !== null && row[23] !== undefined;
  const value = retired ? null : corrected ? (row[18] == null ? null : Number(row[18])) : (row[9] == null ? null : Number(row[9]));
  const language = row[7] ?? "unassigned";
  const quantity = summarizeQuantity({ selectedCount: 1, knownSum: value, hasNull: value === null,
    unassignedKnownSum: language === "unassigned" && value !== null ? value : 0,
    unassignedHasNull: language === "unassigned" && value === null, language,
    coverage: row[16] ?? "unknown", unit: row[10], absenceEntitled: false });
  return { id: row[0], subjectKey: row[1], metric: row[2], publicationId: row[3], recordingId: row[4], bookId: row[5], courseId: row[6],
    language: row[7], basis: row[8], originalValue: row[9] == null ? null : Number(row[9]),
    value, unit: row[10], quantityStatus: quantity.quantityStatus, status: quantity.quantityStatus, reason: quantity.reasons[0] ?? null,
    periodStart: row[11], periodEnd: row[12], asOf: instant(row[13]), observedAt: instant(row[14]), provenance: json(row[15], {}),
    coverage: row[16], correctionSet: corrected, correctedValue: corrected ? (row[18] == null ? null : Number(row[18])) : null,
    revision: Number(row[22] ?? 1), retired };
}

function detailColumns(kind, languageExpression = "language", typedObservation = TYPED_FACT_KINDS.has(kind)) {
  if (kind === "traffic") return `d.day, ${languageExpression} AS language, d.path, d.views, d.id`;
  if (kind === "sessions") return "day, sessions";
  if (kind === "inbound") return `d.day, d.landing_path, ${languageExpression} AS language, d.from_surface_id, d.medium, d.campaign, d.sessions, d.id`;
  if (kind === "outbound") return `d.day, d.path, ${languageExpression} AS language, d.to_surface_id, d.clicks, d.id`;
  if (kind === "email" || kind === "emailActivity") return "day, observed_at, opens, unique_opens, verified_clicks, unique_verified_clicks";
  if (kind === "verified-signups" || kind === "signups" || kind === "subscriptionSignups") return `day, ${kind === "subscriptionSignups" ? languageExpression : "language"} AS language, value, observed_count, coverage`;
  if (typedObservation) return `id, subject_key, metric, publication_id, recording_id, book_id, course_id, ${languageExpression} AS language, basis, original_value, unit, period_start, period_end, as_of, observed_at, provenance, coverage, correction_set, corrected_value, correction_provenance, correction_by, correction_at, revision, retired_at`;
  if (FACT_KINDS.has(kind)) return "day, payload, fact_key";
  return "id, subject_key, metric, publication_id, recording_id, book_id, course_id, language, basis, original_value, unit, period_start, period_end, as_of, observed_at, provenance, coverage, correction_set, corrected_value, correction_provenance, correction_by, correction_at, revision, retired_at";
}

function detailOrder(kind, languageExpression = "language", typedObservation = TYPED_FACT_KINDS.has(kind)) {
  if (kind === "traffic") return `d.day, ${languageExpression}, d.path NULLS FIRST, d.report_id, d.id`;
  if (kind === "sessions") return "day, report_id";
  if (kind === "inbound") return `d.day, ${languageExpression}, d.landing_path NULLS FIRST, d.from_surface_id NULLS FIRST, d.medium NULLS FIRST, d.campaign NULLS FIRST, d.report_id, d.id`;
  if (kind === "outbound") return `d.day, ${languageExpression}, d.path NULLS FIRST, d.to_surface_id NULLS FIRST, d.report_id, d.id`;
  if (kind === "email" || kind === "emailActivity") return "day, report_id";
  if (kind === "verified-signups" || kind === "signups" || kind === "subscriptionSignups") return `day, ${kind === "subscriptionSignups" ? languageExpression : "language"}, report_id`;
  if (typedObservation) return "observed_at, id";
  if (FACT_KINDS.has(kind)) return "day, fact_key, report_id";
  return "observed_at, id";
}

function reportVersion(reports) {
  return reports.map((report) => [report.id, report.scopeId, report.sliceKey, report.revision]).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
}

function positionParameters(kind, position, params, { languageExpression = "language", typedObservation = TYPED_FACT_KINDS.has(kind) } = {}) {
  if (!position) return "";
  if (OBSERVATION_KINDS.has(kind) || typedObservation) {
    if (typeof position.observedAt !== "string" || typeof position.id !== "string") throw error("invalid_cursor");
    params.push(parameter("last_observed", position.observedAt), parameter("last_id", position.id));
    return " AND (observed_at, id) > (CAST(:last_observed AS timestamptz), :last_id)";
  }
  if (typeof position.day !== "string" || !isDate(position.day) || typeof position.reportId !== "string") throw error("invalid_cursor");
  params.push(parameter("last_day", position.day), parameter("last_report", position.reportId));
  if (kind === "sessions" || kind === "email" || kind === "emailActivity") return " AND (day, report_id) > (CAST(:last_day AS date), :last_report)";
  if (FACT_KINDS.has(kind)) {
    if (typeof position.factKey !== "string") throw error("invalid_cursor");
    params.push(parameter("last_fact_key", position.factKey));
    return " AND (day, fact_key, report_id) > (CAST(:last_day AS date), :last_fact_key, :last_report)";
  }
  if (kind === "verified-signups" || kind === "signups" || kind === "subscriptionSignups") {
    if (typeof position.language !== "string") throw error("invalid_cursor");
    params.push(parameter("last_language", position.language));
    const orderLanguage = kind === "subscriptionSignups" ? languageExpression : "language";
    return ` AND (day, ${orderLanguage}, report_id) > (CAST(:last_day AS date), :last_language, :last_report)`;
  }
  if (typeof position.language !== "string" || (position.path !== null && typeof position.path !== "string")) throw error("invalid_cursor");
  if (kind === "traffic") {
    params.push(parameter("last_language", position.language), parameter("last_path", position.path), parameter("last_row", position.rowId));
    return ` AND (d.day, ${languageExpression}, (d.path IS NOT NULL), COALESCE(d.path, ''), d.report_id, d.id) > (CAST(:last_day AS date), :last_language, (CAST(:last_path AS text) IS NOT NULL), COALESCE(CAST(:last_path AS text), ''), :last_report, :last_row)`;
  }
  if (kind === "outbound") {
    params.push(parameter("last_language", position.language), parameter("last_path", position.path), parameter("last_destination", position.destinationId), parameter("last_row", position.rowId));
    return ` AND (d.day, ${languageExpression}, (d.path IS NOT NULL), COALESCE(d.path, ''), (d.to_surface_id IS NOT NULL), COALESCE(d.to_surface_id, ''), d.report_id, d.id) > (CAST(:last_day AS date), :last_language, (CAST(:last_path AS text) IS NOT NULL), COALESCE(CAST(:last_path AS text), ''), (CAST(:last_destination AS text) IS NOT NULL), COALESCE(CAST(:last_destination AS text), ''), :last_report, :last_row)`;
  }
  params.push(parameter("last_language", position.language), parameter("last_path", position.path), parameter("last_source", position.sourceId), parameter("last_medium", position.medium), parameter("last_campaign", position.campaign), parameter("last_row", position.rowId));
  return ` AND (d.day, ${languageExpression}, (d.landing_path IS NOT NULL), COALESCE(d.landing_path, ''), (d.from_surface_id IS NOT NULL), COALESCE(d.from_surface_id, ''), (d.medium IS NOT NULL), COALESCE(d.medium, ''), (d.campaign IS NOT NULL), COALESCE(d.campaign, ''), d.report_id, d.id) > (CAST(:last_day AS date), :last_language, (CAST(:last_path AS text) IS NOT NULL), COALESCE(CAST(:last_path AS text), ''), (CAST(:last_source AS text) IS NOT NULL), COALESCE(CAST(:last_source AS text), ''), (CAST(:last_medium AS text) IS NOT NULL), COALESCE(CAST(:last_medium AS text), ''), (CAST(:last_campaign AS text) IS NOT NULL), COALESCE(CAST(:last_campaign AS text), ''), :last_report, :last_row)`;
}

export function createAudienceHistoryQueries({
  dataApi,
  read,
  schema = DEFAULT_SCHEMA,
  pageSize = DEFAULT_PAGE_SIZE,
  pageBytes = DEFAULT_PAGE_BYTES
} = {}) {
  if (typeof dataApi !== "function" && typeof read !== "function") throw error("invalid_history_reader", "dataApi or read is required");
  const ns = identifier(schema);
  const table = (name) => `${ns}.${identifier(name)}`;
  const execute = typeof read === "function" ? read : async (transactionId, sql, parameters = []) => {
    const result = await dataApi("ExecuteStatement", { transactionId, sql, parameters, includeResultMetadata: false });
    return asRows(result);
  };
  const aggregateCache = new Map();
  async function aggregatesFor(transactionId, sourceGroups, range, language) {
    const key = JSON.stringify([transactionId, range.start, range.end, language,
      sourceGroups.map((group) => [group.sourceId, group.reportName, reportVersion(group.reports)])]);
    if (!aggregateCache.has(key)) {
      const totals = await loadAggregates({ execute, transactionId, table, groups: sourceGroups, range, language, instant });
      for (const [group, item] of totals) {
        if (!DAILY_KINDS.has(group.reportName) && !FACT_KINDS.has(group.reportName)) continue;
        const coverage = groupCoverage(group, range);
        const quantityCoverage = TYPED_FACT_KINDS.has(group.reportName)
          ? mergeCoverage(coverage, item.observationCoverage) : coverage;
        item.quantity = summarizeQuantity({ selectedCount: item.selectedCount, knownSum: item.knownSum ?? item.total,
          hasNull: item.hasNull ?? item.quantityUncertain, unassignedKnownSum: item.unassignedKnownSum,
          unassignedHasNull: item.unassignedHasNull ?? item.unresolvedQuantity, language, coverage: quantityCoverage,
          unit: reportUnit(group.reportName), absenceEntitled: DAILY_KINDS.has(group.reportName) && !item.daily.size && coverage === "complete" });
        // Paths for a selected language use the identified-language
        // denominator. Unassigned facts remain relevant to the displayed
        // subtotal above, but must not invalidate an otherwise complete ES/EN
        // denominator. The selected witnesses are already preserved before
        // the language filter in loadAggregates.
        item.identifiedQuantity = summarizeQuantity({ selectedCount: item.selectedCount, knownSum: item.knownSum,
          hasNull: item.hasNull, unassignedKnownSum: 0, unassignedHasNull: false, language: "all", coverage,
          unit: reportUnit(group.reportName), absenceEntitled: !item.daily.size && coverage === "complete" });
        item.total = item.quantity.value;
        item.status = item.quantity.quantityStatus;
        // Indirect paths may use the complete identified-language breakdown.
        // Unassigned events limit the full language total, independently of that population.
        item.flowStatus = item.quantity.quantityStatus;
        item.coverageDays = new Map();
        if (group.reportName === "inbound") item.completeZone = new Map();
        for (const report of group.reports) {
          for (const [day, status] of coverageDays(reportCoverage(report), range.start, range.end)) {
            item.coverageDays.set(day, status);
            if (item.completeZone && status === "complete") item.completeZone.set(day, report.timeZone);
          }
        }
      }
      aggregateCache.set(key, totals);
    }
    return aggregateCache.get(key);
  }

  async function loadState(transactionId) {
    const result = await execute(transactionId, `SELECT config_revision, data_revision FROM ${table("catalog_state")} WHERE singleton = true`);
    if (!result[0]) throw error("not_migrated", "Catalog state is unavailable");
    return { configRevision: result[0][0], dataRevision: Number(result[0][1] ?? 0), calculationVersion: CALCULATION_VERSION };
  }

  async function loadSources(transactionId) {
    const rows = await execute(transactionId, `SELECT source_id, language, selector FROM ${table("source_config")} WHERE active = true ORDER BY ordinal, source_id`);
    return rows.map((row) => ({ id: row[0], language: row[1], selector: json(row[2], {}) }));
  }

  async function loadSettings(transactionId) {
    const rows = await execute(transactionId, `SELECT payload FROM ${table("config_reference")} WHERE active = true AND kind = 'measurement' AND reference_id = 'settings' ORDER BY ordinal DESC LIMIT 1`);
    return json(rows[0]?.[0], null);
  }

  async function loadReferences(transactionId) {
    const rows = await execute(transactionId, `SELECT kind, reference_id, payload FROM ${table("config_reference")} WHERE active = true AND kind IN ('talks', 'deliveries', 'recordings', 'books', 'courses', 'activities') ORDER BY kind, ordinal, reference_id`);
    const result = new Map();
    for (const row of rows) {
      const payload = json(row[2], {});
      const id = payload.id ?? row[1];
      if (id) result.set(`${row[0]}\u0000${id}`, payload);
    }
    return result;
  }

  async function inventory(transactionId, kind, language, source = null) {
    if (kind === "articles") {
      const params = [parameter("article_presence", "present"), parameter("article_policy", "exclude")];
      const sourceClause = source ? (params.push(parameter("article_source", source)), " AND p.source_id = :article_source") : "";
      const rows = await execute(transactionId, `
        SELECT p.id, p.source_id, p.provider_id,
               CASE WHEN p.title_override_set THEN p.title_override ELSE p.origin_title END AS title,
               CASE WHEN p.language_override_set THEN p.language_override ELSE p.origin_language END AS language,
               CASE WHEN p.published_at_override_set THEN p.published_at_override ELSE p.origin_published_at END AS published_at,
               CASE WHEN p.url_override_set THEN p.url_override ELSE p.origin_url END AS url,
               p.channel, p.revision
          FROM ${table("publication")} p
         WHERE p.presence = :article_presence AND p.policy <> :article_policy${sourceClause}
         ORDER BY p.source_id, published_at NULLS LAST, p.id`, params);
      const promotionRows = source === "simple-aws" ? await execute(transactionId, `
        SELECT link.publication_id, link.promotion_id, link.provenance, link.revision
          FROM ${table("newsletter_promotion")} link
          JOIN ${table("publication")} promotion ON promotion.id = link.promotion_id
         WHERE link.active AND promotion.presence = 'present' AND promotion.policy <> 'exclude'
         ORDER BY link.publication_id, link.promotion_id`) : [];
      const promotionsByPublication = new Map();
      for (const item of promotionRows) {
        const list = promotionsByPublication.get(item[0]) ?? [];
        list.push({ publicationId: item[0], promotionId: item[1], provenance: json(item[2], {}), revision: Number(item[3] ?? 1) });
        promotionsByPublication.set(item[0], list);
      }
      return rows.filter((row) => language === "all" || row[4] === language).map((row) => ({
        id: row[0], publicationId: row[0], sourceId: row[1], providerId: row[2], title: row[3], language: row[4],
        publishedAt: row[5], date: row[5], url: row[6], channel: row[7], revision: Number(row[8] ?? 1), basis: "catalog",
        newsletterPromotions: promotionsByPublication.get(row[0]) ?? []
      }));
    }
    const refs = await loadReferences(transactionId);
    const rows = [];
    for (const [key, item] of refs) {
      if (!key.startsWith(kind + "\u0000") || language !== "all" && language !== item.language) continue;
      const talks = (item.talkIds ?? [item.talkId]).map(id => refs.get("talks\u0000" + id)?.title).filter(Boolean);
      const activity = item.videoId
        ? refs.get("activities\u0000" + forecast.VIDEO_ACTIVITY_PREFIX + item.videoId)
        : undefined;
      rows.push({ id: item.id, title: activity?.title ?? item.title ?? talks.join(", "), status: item.status ?? item.scope,
        kind: item.kind, language: item.language, date: item.delivery?.earliest, endDate: item.delivery?.latest,
        recordingId: item.videoId, deliveryId: kind === "deliveries" ? item.id : undefined,
        deliveryIds: item.deliveryIds, basis: "catalog" });
    }
    return rows;
  }

  async function article(transactionId, { source, publicationId, range, language = "all", position = null,
    total: expectedTotal, totalRows: expectedTotalRows, version: expectedVersion, selectedGroups = null }) {
    const publicationRows = await execute(transactionId, `
      SELECT id, source_id, provider_id, origin_title, origin_language, origin_published_at, origin_url,
             channel, presence, policy, policy_reason, last_seen_selector,
             title_override_set, title_override, language_override_set, language_override,
             published_at_override_set, published_at_override, url_override_set, url_override,
             correction_provenance, correction_by, correction_at, revision
        FROM ${table("publication")}
       WHERE id = :publication_id AND source_id = :source_id
       LIMIT 1`, [parameter("publication_id", publicationId), parameter("source_id", source)]);
    if (!publicationRows.length) throw Object.assign(error("history-report-not-found"), { statusCode: 404 });
    const row = publicationRows[0];
    const override = (enabled, value, fallback) => enabled ? value : fallback;
    const publication = {
      id: row[0], sourceId: row[1], providerId: row[2],
      title: override(Boolean(row[12]), row[13], row[3]),
      language: override(Boolean(row[14]), row[15], row[4]),
      publishedAt: override(Boolean(row[16]), row[17], row[5]),
      url: override(Boolean(row[18]), row[19], row[6]), channel: row[7], presence: row[8], policy: row[9],
      ...(row[10] == null ? {} : { policyReason: row[10] }),
      ...(row[11] == null ? {} : { sourceSelection: row[11] }),
      revision: Number(row[23] ?? 1),
      ...(row[20] && Object.keys(json(row[20], {})).length ? { correctionProvenance: json(row[20], {}) } : {}),
      ...(row[21] == null ? {} : { correctionBy: row[21] }),
      ...(row[22] == null ? {} : { correctionAt: instant(row[22]) })
    };
    // Keep the catalog relationship on the edition response.  The linked
    // send is a separate publication and remains evidence of the same edition;
    // it must not be inferred from title, date, or URL proximity.
    const promotionRows = source === "simple-aws" ? await execute(transactionId, `
      SELECT link.publication_id, link.promotion_id, link.provenance, link.revision
        FROM ${table("newsletter_promotion")} link
        JOIN ${table("publication")} promotion ON promotion.id = link.promotion_id
       WHERE link.publication_id = :edition_publication_id AND link.active
         AND promotion.presence = 'present' AND promotion.policy <> 'exclude'
       ORDER BY link.promotion_id`, [parameter("edition_publication_id", publicationId)]) : [];
    publication.newsletterPromotions = promotionRows.map((item) => ({
      publicationId: item[0], promotionId: item[1], provenance: json(item[2], {}), revision: Number(item[3] ?? 1)
    }));
    const routeRows = await execute(transactionId, `
      SELECT path, valid_start, valid_end, publication_id, provenance, revision
        FROM ${table("publication_path")}
       WHERE surface_id = :source_id AND publication_id = :publication_id
       ORDER BY path, valid_start NULLS FIRST, valid_end NULLS FIRST, id`,
    [parameter("source_id", source), parameter("publication_id", publicationId)]);
    const routes = routeRows.map((item) => ({ path: item[0], validStart: item[1] == null ? null : String(item[1]).slice(0, 10),
      validEnd: item[2] == null ? null : String(item[2]).slice(0, 10), publicationId: item[3],
      provenance: json(item[4], {}), revision: Number(item[5] ?? 1) }));
    const effectiveLanguage = effectivePublicationLanguage();
    const sourceReports = (selectedGroups
      ? selectedGroups.flatMap((group) => group.reports ?? [])
      : await loadReports(transactionId, range)).filter((item) => item.surfaceId === source);
    const trafficReports = sourceReports.filter((item) => item.surfaceId === source && item.reportKind === "traffic");
    const inboundReports = sourceReports.filter((item) => item.surfaceId === source && item.reportKind === "inbound");
    const clickReports = sourceReports.filter((item) => item.surfaceId === source && item.reportKind === "outbound");
    // Newsletter postStats observations are edition evidence. Keep them in
    // the same on-demand piece response as article reach, without treating
    // email opens or clicks as web views in the summary.
    const observationReports = sourceReports.filter((item) => item.surfaceId === source && ["article-reach", "observation", "postStats"].includes(item.reportKind));
    const articleReports = [...trafficReports, ...inboundReports, ...clickReports, ...observationReports];
    const reportMeta = new Map(articleReports.map((item) => [item.id, item]));
    const reportIdsForArticle = trafficReports.map((item) => item.id);
    const reportIdsForInbound = inboundReports.map((item) => item.id);
    const reportIdsForClicks = clickReports.map((item) => item.id);
    const pageLimit = Math.max(1, Math.floor(pageSize) + 1);
    const positionKind = position?.kind ?? "traffic";
    const positionPeer = position?.peer ?? null;
    const positionMedium = position?.medium ?? null;
    const positionCampaign = position?.campaign ?? null;
    if (position && (typeof position.day !== "string" || typeof position.language !== "string" ||
        (position.path !== null && typeof position.path !== "string") || typeof position.reportId !== "string" ||
        (position.peer !== undefined && position.peer !== null && typeof position.peer !== "string") ||
        (position.medium !== undefined && position.medium !== null && typeof position.medium !== "string") ||
        (position.campaign !== undefined && position.campaign !== null && typeof position.campaign !== "string") ||
        !["traffic", "inbound", "click", "observation"].includes(positionKind) ||
        !(typeof position.rowId === "number" || typeof position.rowId === "string"))) throw error("invalid_cursor");
    const params = [parameter("source_id", source), parameter("publication_id", publicationId),
      parameter("start_day", range.start), parameter("end_exclusive", nextDay(range.end))];
    const positionRowNumber = typeof position?.rowId === "number" ? position.rowId : 0;
    const idClause = reportIdsForArticle.length ? reportIdsForArticle.map((id, index) => {
      params.push(parameter(`report_${index}`, id)); return `:report_${index}`;
    }).join(", ") : "NULL";
    const languageClause = language === "all" ? "" : (params.push(parameter("language", language)), ` AND ${effectiveLanguage} = :language`);
    let positionClause = "";
    if (position) {
      params.push(parameter("last_day", position.day), parameter("last_language", position.language),
        parameter("last_path", position.path), parameter("last_peer", positionPeer), parameter("last_medium", positionMedium), parameter("last_campaign", positionCampaign),
        parameter("last_report", position.reportId), parameter("last_row", positionRowNumber));
      positionClause = ` AND (t.day, COALESCE(${effectiveLanguage}, 'unassigned') COLLATE "C", 0, (t.path IS NOT NULL), COALESCE(t.path, '') COLLATE "C",
        false, '' COLLATE "C", false, '' COLLATE "C", false, '' COLLATE "C", t.report_id COLLATE "C", t.id) >
        (CAST(:last_day AS date), :last_language, CASE WHEN :last_kind = 'traffic' THEN 0 WHEN :last_kind = 'inbound' THEN 1 WHEN :last_kind = 'click' THEN 2 ELSE 3 END,
         (CAST(:last_path AS text) IS NOT NULL), COALESCE(CAST(:last_path AS text), '') COLLATE "C",
         (CAST(:last_peer AS text) IS NOT NULL), COALESCE(CAST(:last_peer AS text), '') COLLATE "C",
         (CAST(:last_medium AS text) IS NOT NULL), COALESCE(CAST(:last_medium AS text), '') COLLATE "C",
         (CAST(:last_campaign AS text) IS NOT NULL), COALESCE(CAST(:last_campaign AS text), '') COLLATE "C",
         CAST(:last_report AS text) COLLATE "C", CAST(:last_row AS bigint))`;
      params.push(parameter("last_kind", positionKind));
    }
    const trafficRows = await execute(transactionId, `
      SELECT t.day, ${effectiveLanguage} AS language, t.language_basis, t.path, t.views, t.report_id, t.id,
             p.valid_start, p.valid_end, p.provenance, p.revision
        FROM ${table("daily_traffic")} t
        JOIN ${table("publication_path")} p ON ${confirmedOwnerPredicate()}
        JOIN ${table("publication")} ap ON ap.id = p.publication_id
       WHERE t.report_id IN (${idClause})
         AND t.day >= CAST(:start_day AS date) AND t.day < CAST(:end_exclusive AS date)
         ${languageClause}${positionClause}
       ORDER BY t.day, COALESCE(${effectiveLanguage}, 'unassigned') COLLATE "C", t.path COLLATE "C" NULLS FIRST, t.report_id COLLATE "C", t.id
       LIMIT ${pageLimit}`, params);
    const reportEvidence = (id) => {
      const report = reportMeta.get(id);
      return { surfaceId: source, reportId: id, ...(report?.revision === undefined ? {} : { reportRevision: Number(report.revision) }),
        ...(report?.definitionVersion === undefined ? {} : { reportDefinitionVersion: Number(report.definitionVersion) }) };
    };
    const trafficEvidence = trafficRows.map((item) => ({ _evidenceKind: "traffic", date: String(item[0]).slice(0, 10), language: item[1] ?? "unassigned",
      languageBasis: item[2] ?? "legacy", path: item[3], peer: null, medium: null, campaign: null, views: item[4] == null ? null : Number(item[4]), sourceId: source, ...reportEvidence(item[5]), rowId: Number(item[6]),
      pathValidity: { start: item[7] == null ? null : String(item[7]).slice(0, 10), end: item[8] == null ? null : String(item[8]).slice(0, 10) },
      pathProvenance: json(item[9], {}), pathRevision: Number(item[10] ?? 1) }));
    const inboundParams = [parameter("inbound_source_id", source), parameter("inbound_publication_id", publicationId),
      parameter("inbound_start_day", range.start), parameter("inbound_end_exclusive", nextDay(range.end))];
    const inboundIdClause = reportIdsForInbound.length ? reportIdsForInbound.map((id, index) => {
      inboundParams.push(parameter(`inbound_report_${index}`, id)); return `:inbound_report_${index}`;
    }).join(", ") : "NULL";
    const inboundLanguageExpression = effectivePublicationLanguage({ factAlias: "a", publicationAlias: "iap" });
    const inboundLanguageClause = language === "all" ? "" : (inboundParams.push(parameter("inbound_language", language)), ` AND ${inboundLanguageExpression} = :inbound_language`);
    const inboundPositionClause = position ? (inboundParams.push(parameter("inbound_last_day", position.day), parameter("inbound_last_language", position.language),
      parameter("inbound_last_path", position.path), parameter("inbound_last_peer", positionPeer), parameter("inbound_last_medium", positionMedium), parameter("inbound_last_campaign", positionCampaign),
      parameter("inbound_last_report", position.reportId), parameter("inbound_last_row", positionRowNumber), parameter("inbound_last_kind", positionKind)), ` AND
      (a.day, COALESCE(${inboundLanguageExpression}, 'unassigned') COLLATE "C", 1, (a.landing_path IS NOT NULL), COALESCE(a.landing_path, '') COLLATE "C",
       (a.from_surface_id IS NOT NULL), COALESCE(a.from_surface_id, '') COLLATE "C", (a.medium IS NOT NULL), COALESCE(a.medium, '') COLLATE "C",
       (a.campaign IS NOT NULL), COALESCE(a.campaign, '') COLLATE "C", a.report_id COLLATE "C", a.id) >
      (CAST(:inbound_last_day AS date), :inbound_last_language, CASE WHEN :inbound_last_kind = 'traffic' THEN 0 WHEN :inbound_last_kind = 'inbound' THEN 1 WHEN :inbound_last_kind = 'click' THEN 2 ELSE 3 END,
       (CAST(:inbound_last_path AS text) IS NOT NULL), COALESCE(CAST(:inbound_last_path AS text), '') COLLATE "C",
       (CAST(:inbound_last_peer AS text) IS NOT NULL), COALESCE(CAST(:inbound_last_peer AS text), '') COLLATE "C",
       (CAST(:inbound_last_medium AS text) IS NOT NULL), COALESCE(CAST(:inbound_last_medium AS text), '') COLLATE "C",
       (CAST(:inbound_last_campaign AS text) IS NOT NULL), COALESCE(CAST(:inbound_last_campaign AS text), '') COLLATE "C",
       CAST(:inbound_last_report AS text) COLLATE "C", CAST(:inbound_last_row AS bigint))`) : "";
    const inboundRows = await execute(transactionId, `
      SELECT a.day, ${inboundLanguageExpression} AS language, a.language_basis, a.landing_path, a.from_surface_id, a.medium, a.campaign,
             a.sessions, a.report_id, a.id, ip.valid_start, ip.valid_end, ip.provenance, ip.revision
        FROM ${table("daily_arrival")} a
        JOIN ${table("publication_path")} ip ON ${confirmedOwnerPredicate({ pathAlias: "ip", factAlias: "a", surfaceParam: ":inbound_source_id", publicationParam: ":inbound_publication_id", factPath: "landing_path" })}
        JOIN ${table("publication")} iap ON iap.id = ip.publication_id
       WHERE a.report_id IN (${inboundIdClause})
         AND a.day >= CAST(:inbound_start_day AS date) AND a.day < CAST(:inbound_end_exclusive AS date)
         ${inboundLanguageClause}${inboundPositionClause}
       ORDER BY a.day, COALESCE(${inboundLanguageExpression}, 'unassigned') COLLATE "C", a.landing_path COLLATE "C" NULLS FIRST,
         a.from_surface_id COLLATE "C" NULLS FIRST, a.medium COLLATE "C" NULLS FIRST, a.campaign COLLATE "C" NULLS FIRST,
         a.report_id COLLATE "C", a.id
       LIMIT ${pageLimit}`, inboundParams);
    const inboundEvidence = inboundRows.map((item) => ({ _evidenceKind: "inbound", date: String(item[0]).slice(0, 10), language: item[1] ?? "unassigned",
      languageBasis: item[2] ?? "legacy", path: item[3], peer: item[4], inbound: item[7] == null ? null : Number(item[7]),
      sourceId: resolveHistorySurface(item[4]), source: item[4], medium: item[5], campaign: item[6], ...reportEvidence(item[8]), rowId: Number(item[9]),
      pathValidity: { start: item[10] == null ? null : String(item[10]).slice(0, 10), end: item[11] == null ? null : String(item[11]).slice(0, 10) },
      pathProvenance: json(item[12], {}), pathRevision: Number(item[13] ?? 1) }));
    const clickParams = [parameter("click_source_id", source), parameter("click_publication_id", publicationId),
      parameter("click_start_day", range.start), parameter("click_end_exclusive", nextDay(range.end))];
    const clickIdClause = reportIdsForClicks.length ? reportIdsForClicks.map((id, index) => {
      clickParams.push(parameter(`click_report_${index}`, id)); return `:click_report_${index}`;
    }).join(", ") : "NULL";
    const clickLanguageExpression = effectivePublicationLanguage({ factAlias: "c", publicationAlias: "cap" });
    const clickLanguageClause = language === "all" ? "" : (clickParams.push(parameter("click_language", language)), ` AND ${clickLanguageExpression} = :click_language`);
    const clickPositionClause = position ? (clickParams.push(parameter("click_last_day", position.day), parameter("click_last_language", position.language),
      parameter("click_last_path", position.path), parameter("click_last_peer", positionPeer), parameter("click_last_medium", positionMedium), parameter("click_last_campaign", positionCampaign),
      parameter("click_last_report", position.reportId), parameter("click_last_row", positionRowNumber), parameter("click_last_kind", positionKind)), ` AND
      (c.day, COALESCE(${clickLanguageExpression}, 'unassigned') COLLATE "C", 2, (c.path IS NOT NULL), COALESCE(c.path, '') COLLATE "C",
       (c.to_surface_id IS NOT NULL), COALESCE(c.to_surface_id, '') COLLATE "C", false, '' COLLATE "C", false, '' COLLATE "C", c.report_id COLLATE "C", c.id) >
      (CAST(:click_last_day AS date), :click_last_language, CASE WHEN :click_last_kind = 'traffic' THEN 0 WHEN :click_last_kind = 'inbound' THEN 1 WHEN :click_last_kind = 'click' THEN 2 ELSE 3 END,
       (CAST(:click_last_path AS text) IS NOT NULL), COALESCE(CAST(:click_last_path AS text), '') COLLATE "C",
       (CAST(:click_last_peer AS text) IS NOT NULL), COALESCE(CAST(:click_last_peer AS text), '') COLLATE "C",
       (CAST(:click_last_medium AS text) IS NOT NULL), COALESCE(CAST(:click_last_medium AS text), '') COLLATE "C",
       (CAST(:click_last_campaign AS text) IS NOT NULL), COALESCE(CAST(:click_last_campaign AS text), '') COLLATE "C",
       CAST(:click_last_report AS text) COLLATE "C", CAST(:click_last_row AS bigint))`) : "";
    const clickRows = await execute(transactionId, `
      SELECT c.day, ${clickLanguageExpression} AS language, c.language_basis, c.path, c.clicks, c.report_id, c.id, c.to_surface_id,
             cp.valid_start, cp.valid_end, cp.provenance, cp.revision
        FROM ${table("daily_click")} c
        JOIN ${table("publication_path")} cp ON ${confirmedOwnerPredicate({ pathAlias: "cp", factAlias: "c", surfaceParam: ":click_source_id", publicationParam: ":click_publication_id" })}
        JOIN ${table("publication")} cap ON cap.id = cp.publication_id
       WHERE c.report_id IN (${clickIdClause})
         AND c.day >= CAST(:click_start_day AS date) AND c.day < CAST(:click_end_exclusive AS date)
         ${clickLanguageClause}${clickPositionClause}
       ORDER BY c.day, COALESCE(${clickLanguageExpression}, 'unassigned') COLLATE "C", c.path COLLATE "C" NULLS FIRST,
         c.to_surface_id COLLATE "C" NULLS FIRST, c.report_id COLLATE "C", c.id
       LIMIT ${pageLimit}`, clickParams);
    const clickEvidence = clickRows.map((item) => ({ _evidenceKind: "click", date: String(item[0]).slice(0, 10), language: item[1] ?? "unassigned",
      languageBasis: item[2] ?? "legacy", path: item[3], peer: item[7], medium: null, campaign: null, views: null, clicks: item[4] == null ? null : Number(item[4]), sourceId: source, destinationId: resolveHistorySurface(item[7]),
      destination: item[7], ...reportEvidence(item[5]), rowId: Number(item[6]), pathValidity: { start: item[8] == null ? null : String(item[8]).slice(0, 10),
        end: item[9] == null ? null : String(item[9]).slice(0, 10) }, pathProvenance: json(item[10], {}), pathRevision: Number(item[11] ?? 1) }));
    const observationDate = "CASE WHEN ors.report_kind = 'postStats' THEN (COALESCE(o.as_of, o.observed_at) AT TIME ZONE 'UTC')::date ELSE COALESCE(o.period_start, (o.as_of AT TIME ZONE 'UTC')::date, (o.observed_at AT TIME ZONE 'UTC')::date) END";
    // A typed observation can omit language when its report selector already
    // fixes the publication language. Preserve that scope instead of turning
    // the evidence into an unrelated unassigned row.
    const observationLanguage = "COALESCE(o.language, NULLIF(ors.selector->>'language', ''), 'unassigned')";
    const observationParams = [parameter("observation_source_id", source), parameter("observation_publication_id", publicationId),
      parameter("observation_start", range.start), parameter("observation_end", nextDay(range.end))];
    const promotionIds = publication.newsletterPromotions.map((item) => item.promotionId);
    const observationPromotionClause = promotionIds.length ? promotionIds.map((id, index) => {
      observationParams.push(parameter(`observation_promotion_${index}`, id)); return `:observation_promotion_${index}`;
    }).join(", ") : "NULL";
    const observationLanguageClause = language === "all" ? "" :
      (observationParams.push(parameter("observation_language", language)), ` AND ${observationLanguage} = :observation_language`);
    const observationReportIds = observationReports.map((item) => item.id);
    const observationIdClause = observationReportIds.length ? observationReportIds.map((id, index) => {
      observationParams.push(parameter(`observation_report_${index}`, id)); return `:observation_report_${index}`;
    }).join(", ") : "NULL";
    const observationPositionClause = position ? (observationParams.push(parameter("observation_last_day", position.day), parameter("observation_last_language", position.language),
      parameter("observation_last_peer", positionPeer), parameter("observation_last_medium", positionMedium), parameter("observation_last_campaign", positionCampaign),
      parameter("observation_last_report", position.reportId), parameter("observation_last_row", String(position.rowId)), parameter("observation_last_kind", positionKind)), ` AND
      (${observationDate}, ${observationLanguage} COLLATE "C", 3, false, '' COLLATE "C", false, '' COLLATE "C", false, '' COLLATE "C", false, '' COLLATE "C", o.report_id COLLATE "C", o.id) >
      (CAST(:observation_last_day AS date), :observation_last_language,
       CASE WHEN :observation_last_kind = 'traffic' THEN 0 WHEN :observation_last_kind = 'inbound' THEN 1 WHEN :observation_last_kind = 'click' THEN 2 ELSE 3 END,
       false, '' COLLATE "C", (CAST(:observation_last_peer AS text) IS NOT NULL), COALESCE(CAST(:observation_last_peer AS text), '') COLLATE "C",
       (CAST(:observation_last_medium AS text) IS NOT NULL), COALESCE(CAST(:observation_last_medium AS text), '') COLLATE "C",
       (CAST(:observation_last_campaign AS text) IS NOT NULL), COALESCE(CAST(:observation_last_campaign AS text), '') COLLATE "C",
       CAST(:observation_last_report AS text) COLLATE "C", CAST(:observation_last_row AS text))`) : "";
    const observationRows = await execute(transactionId, `
      SELECT o.id, o.subject_key, o.metric, ${observationLanguage} AS language, o.basis, o.original_value,
             CASE WHEN o.correction_set THEN o.corrected_value ELSE o.original_value END AS value,
             o.unit, o.period_start, o.period_end, o.as_of, o.observed_at, o.provenance, o.coverage, o.revision,
             o.report_id, ${observationDate} AS evidence_day
        FROM ${table("observation")} o
        JOIN ${table("report")} orr ON orr.id = o.report_id
        JOIN ${table("report_scope")} ors ON ors.id = orr.scope_id
       WHERE ors.surface_id = :observation_source_id AND ors.report_kind IN ('article-reach', 'observation', 'postStats')
         AND o.report_id IN (${observationIdClause})
         AND ((ors.report_kind = 'postStats' AND o.publication_id IN (:observation_publication_id, ${observationPromotionClause}))
           OR (ors.report_kind <> 'postStats' AND o.publication_id = :observation_publication_id))
         AND o.retired_at IS NULL
         AND (ors.report_kind = 'postStats' OR (
           COALESCE(o.period_start, (o.as_of AT TIME ZONE 'UTC')::date, (o.observed_at AT TIME ZONE 'UTC')::date) < CAST(:observation_end AS date)
           AND COALESCE(o.period_end, (o.as_of AT TIME ZONE 'UTC')::date + 1, (o.observed_at AT TIME ZONE 'UTC')::date + 1) > CAST(:observation_start AS date)))
         AND (ors.report_kind <> 'postStats' OR (COALESCE(o.as_of, o.observed_at) >= CAST(:observation_start AS timestamptz)
           AND COALESCE(o.as_of, o.observed_at) < CAST(:observation_end AS timestamptz)))
         ${observationLanguageClause}
         ${observationPositionClause}
       ORDER BY ${observationDate}, ${observationLanguage} COLLATE "C", o.report_id COLLATE "C", o.id COLLATE "C"
       LIMIT ${pageLimit}`, observationParams);
    const observationEvidence = observationRows.map((item) => {
      const language = item[3] ?? "unassigned";
      const value = item[6] == null ? null : Number(item[6]);
      const quantity = summarizeQuantity({ selectedCount: 1, knownSum: value, hasNull: value === null,
        unassignedKnownSum: language === "unassigned" && value !== null ? value : 0,
        unassignedHasNull: language === "unassigned" && value === null, language, coverage: item[13] ?? "unknown",
        unit: item[7], absenceEntitled: false });
      return { _evidenceKind: "observation", date: String(item[16]).slice(0, 10), language,
        path: null, peer: null, medium: null, campaign: null, id: item[0], subjectKey: item[1], metric: item[2], basis: item[4], originalValue: item[5] == null ? null : Number(item[5]),
        value, unit: item[7], quantityStatus: quantity.quantityStatus, status: quantity.quantityStatus, reason: quantity.reasons[0] ?? null,
        periodStart: item[8], periodEnd: item[9], asOf: instant(item[10]), observedAt: instant(item[11]),
        provenance: json(item[12], {}), coverage: item[13], revision: Number(item[14] ?? 1), ...reportEvidence(item[15]), rowId: String(item[0]) };
    });
    const evidenceRows = [...trafficEvidence, ...inboundEvidence, ...clickEvidence, ...observationEvidence];
    const cText = (left, right) => Buffer.compare(Buffer.from(String(left ?? ""), "utf8"), Buffer.from(String(right ?? ""), "utf8"));
    const nullableTextCompare = (left, right) => (left == null ? 0 : 1) - (right == null ? 0 : 1) || cText(left, right);
    const kindOrder = { traffic: 0, inbound: 1, click: 2, observation: 3 };
    const rowCompare = (left, right) => typeof left === "number" && typeof right === "number" ? left - right : cText(left, right);
    evidenceRows.sort((left, right) => cText(left.date, right.date) || cText(left.language, right.language) ||
      kindOrder[left._evidenceKind] - kindOrder[right._evidenceKind] || nullableTextCompare(left.path, right.path) || nullableTextCompare(left.peer, right.peer) ||
      nullableTextCompare(left.medium, right.medium) || nullableTextCompare(left.campaign, right.campaign) || cText(left.reportId, right.reportId) || rowCompare(left.rowId, right.rowId));
    const countParams = [parameter("source_id", source), parameter("publication_id", publicationId),
      parameter("start_day", range.start), parameter("end_exclusive", nextDay(range.end)), ...reportIdsForArticle.map((id, index) => parameter(`count_report_${index}`, id))];
    const countClause = reportIdsForArticle.length ? reportIdsForArticle.map((_id, index) => `:count_report_${index}`).join(", ") : "NULL";
    const countLanguageCondition = language === "all" ? "TRUE" : (countParams.push(parameter("count_language", language)), `${effectiveLanguage} = :count_language`);
    const countUnknownCondition = language === "all" ? "FALSE" : unresolvedLanguageQuantitySql({ factAlias: "t", publicationAlias: "ap", valueColumn: "views" });
    const countResult = await execute(transactionId, `
      SELECT count(*) FILTER (WHERE ${countLanguageCondition}),
             sum(t.views) FILTER (WHERE ${countLanguageCondition}),
             count(*) FILTER (WHERE ${countLanguageCondition} AND t.views IS NULL),
             count(*) FILTER (WHERE ${countUnknownCondition}),
             sum(t.views) FILTER (WHERE ${countUnknownCondition} AND t.views IS NOT NULL)
        FROM ${table("daily_traffic")} t
        JOIN ${table("publication_path")} p ON ${confirmedOwnerPredicate()}
        JOIN ${table("publication")} ap ON ap.id = p.publication_id
       WHERE t.report_id IN (${countClause}) AND t.day >= CAST(:start_day AS date) AND t.day < CAST(:end_exclusive AS date)`, countParams);
    const inboundCountParams = [parameter("inbound_count_source_id", source), parameter("inbound_count_publication_id", publicationId),
      parameter("inbound_count_start_day", range.start), parameter("inbound_count_end_exclusive", nextDay(range.end)), ...reportIdsForInbound.map((id, index) => parameter(`inbound_count_report_${index}`, id))];
    const inboundCountClause = reportIdsForInbound.length ? reportIdsForInbound.map((_id, index) => `:inbound_count_report_${index}`).join(", ") : "NULL";
    const inboundCountLanguageCondition = language === "all" ? "TRUE" : (inboundCountParams.push(parameter("inbound_count_language", language)), `${inboundLanguageExpression} = :inbound_count_language`);
    const inboundUnknownCondition = language === "all" ? "FALSE" : unresolvedLanguageQuantitySql({ factAlias: "a", publicationAlias: "iap", valueColumn: "sessions" });
    const inboundCountResult = await execute(transactionId, `
      SELECT count(*) FILTER (WHERE ${inboundCountLanguageCondition}),
             sum(a.sessions) FILTER (WHERE ${inboundCountLanguageCondition}),
             count(*) FILTER (WHERE ${inboundCountLanguageCondition} AND a.sessions IS NULL),
             count(*) FILTER (WHERE ${inboundUnknownCondition}),
             sum(a.sessions) FILTER (WHERE ${inboundUnknownCondition} AND a.sessions IS NOT NULL)
        FROM ${table("daily_arrival")} a
        JOIN ${table("publication_path")} ip ON ${confirmedOwnerPredicate({ pathAlias: "ip", factAlias: "a", surfaceParam: ":inbound_count_source_id", publicationParam: ":inbound_count_publication_id", factPath: "landing_path" })}
        JOIN ${table("publication")} iap ON iap.id = ip.publication_id
       WHERE a.report_id IN (${inboundCountClause}) AND a.day >= CAST(:inbound_count_start_day AS date) AND a.day < CAST(:inbound_count_end_exclusive AS date)`, inboundCountParams);
    const aggregateParams = [parameter("aggregate_source_id", source), parameter("aggregate_publication_id", publicationId),
      parameter("aggregate_start_day", range.start), parameter("aggregate_end_exclusive", nextDay(range.end)), ...reportIdsForArticle.map((id, index) => parameter(`aggregate_report_${index}`, id))];
    const aggregateClause = reportIdsForArticle.length ? reportIdsForArticle.map((_id, index) => `:aggregate_report_${index}`).join(", ") : "NULL";
    const aggregateRows = await execute(transactionId, `
      SELECT COALESCE(${effectiveLanguage}, 'unassigned') AS language, count(*), sum(t.views), count(*) FILTER (WHERE t.views IS NULL)
        FROM ${table("daily_traffic")} t
        JOIN ${table("publication_path")} p ON ${confirmedOwnerPredicate({ pathAlias: "p", factAlias: "t", surfaceParam: ":aggregate_source_id", publicationParam: ":aggregate_publication_id" })}
        JOIN ${table("publication")} ap ON ap.id = p.publication_id
       WHERE t.report_id IN (${aggregateClause}) AND t.day >= CAST(:aggregate_start_day AS date) AND t.day < CAST(:aggregate_end_exclusive AS date)
       GROUP BY COALESCE(${effectiveLanguage}, 'unassigned')`, aggregateParams);
    const clickCountParams = [parameter("click_count_source_id", source), parameter("click_count_publication_id", publicationId),
      parameter("click_count_start_day", range.start), parameter("click_count_end_exclusive", nextDay(range.end)), ...reportIdsForClicks.map((id, index) => parameter(`click_count_report_${index}`, id))];
    const clickCountClause = reportIdsForClicks.length ? reportIdsForClicks.map((_id, index) => `:click_count_report_${index}`).join(", ") : "NULL";
    const clickCountLanguageCondition = language === "all" ? "TRUE" : (clickCountParams.push(parameter("click_count_language", language)), `${clickLanguageExpression} = :click_count_language`);
    const clickUnknownCondition = language === "all" ? "FALSE" : unresolvedLanguageQuantitySql({ factAlias: "c", publicationAlias: "cap", valueColumn: "clicks" });
    const clickCountResult = await execute(transactionId, `
      SELECT count(*) FILTER (WHERE ${clickCountLanguageCondition}),
             sum(c.clicks) FILTER (WHERE ${clickCountLanguageCondition}),
             count(*) FILTER (WHERE ${clickCountLanguageCondition} AND c.clicks IS NULL),
             count(*) FILTER (WHERE ${clickUnknownCondition}),
             sum(c.clicks) FILTER (WHERE ${clickUnknownCondition} AND c.clicks IS NOT NULL)
        FROM ${table("daily_click")} c
        JOIN ${table("publication_path")} cp ON ${confirmedOwnerPredicate({ pathAlias: "cp", factAlias: "c", surfaceParam: ":click_count_source_id", publicationParam: ":click_count_publication_id" })}
        JOIN ${table("publication")} cap ON cap.id = cp.publication_id
       WHERE c.report_id IN (${clickCountClause}) AND c.day >= CAST(:click_count_start_day AS date) AND c.day < CAST(:click_count_end_exclusive AS date)`, clickCountParams);
    const observationCountParams = [parameter("observation_count_source_id", source), parameter("observation_count_publication_id", publicationId),
      parameter("observation_count_start", range.start), parameter("observation_count_end", nextDay(range.end))];
    const observationCountPromotionClause = promotionIds.length ? promotionIds.map((id, index) => {
      observationCountParams.push(parameter(`observation_count_promotion_${index}`, id)); return `:observation_count_promotion_${index}`;
    }).join(", ") : "NULL";
    const observationCountLanguageClause = language === "all" ? "" :
      (observationCountParams.push(parameter("observation_count_language", language)), ` AND ${observationLanguage} = :observation_count_language`);
    const observationCountClause = observationReportIds.length ? observationReportIds.map((id, index) => {
      observationCountParams.push(parameter(`observation_count_report_${index}`, id)); return `:observation_count_report_${index}`;
    }).join(", ") : "NULL";
    const observationCountResult = await execute(transactionId, `
      SELECT count(*)
        FROM ${table("observation")} o JOIN ${table("report")} orr ON orr.id = o.report_id JOIN ${table("report_scope")} ors ON ors.id = orr.scope_id
       WHERE ors.surface_id = :observation_count_source_id AND ors.report_kind IN ('article-reach', 'observation', 'postStats')
         AND o.report_id IN (${observationCountClause})
         AND ((ors.report_kind = 'postStats' AND o.publication_id IN (:observation_count_publication_id, ${observationCountPromotionClause}))
           OR (ors.report_kind <> 'postStats' AND o.publication_id = :observation_count_publication_id))
         AND o.retired_at IS NULL
         AND (ors.report_kind = 'postStats' OR (
           COALESCE(o.period_start, (o.as_of AT TIME ZONE 'UTC')::date, (o.observed_at AT TIME ZONE 'UTC')::date) < CAST(:observation_count_end AS date)
           AND COALESCE(o.period_end, (o.as_of AT TIME ZONE 'UTC')::date + 1, (o.observed_at AT TIME ZONE 'UTC')::date + 1) > CAST(:observation_count_start AS date)))
         AND (ors.report_kind <> 'postStats' OR (COALESCE(o.as_of, o.observed_at) >= CAST(:observation_count_start AS timestamptz)
           AND COALESCE(o.as_of, o.observed_at) < CAST(:observation_count_end AS timestamptz)))
         ${observationCountLanguageClause}`, observationCountParams);
    const reportQualifications = articleReports.flatMap((item) => item.qualifications ?? []);
    const coverageFor = (reports) => {
      const instrumentation = reports.flatMap((item) => isObject(item.qualifications) && Array.isArray(item.qualifications.instrumentation) ? item.qualifications.instrumentation : []);
      const days = new Map();
      for (const day of eachDay(range.start, range.end)) {
        const completeReports = reports.filter((report) => coverageDays(reportCoverage(report), range.start, range.end).get(day) === "complete");
        const reportStatus = completeReports.length > 0;
        const pathsForDay = routes.filter((route) => route.validStart && route.validEnd && day >= route.validStart && day < route.validEnd);
        const instrumentationComplete = pathsForDay.length > 0 && pathsForDay.every((route) => completeReports.some((report) => {
          const result = instrumentationCoverage(report.qualifications, route.path, day);
          return result.covered && !result.vetoed;
        }));
        days.set(day, !pathsForDay.length ? "unknown" : reportStatus && instrumentationComplete ? "complete" : reportStatus ? "partial" : "unknown");
      }
      const statuses = [...days.values()];
      return { status: statuses.length && statuses.every((item) => item === "complete") ? "complete" : statuses.some((item) => item === "partial" || item === "complete") ? "partial" : "unknown",
        days: Object.fromEntries(days), instrumentation };
    };
    const trafficCoverage = coverageFor(trafficReports);
    const inboundCoverage = coverageFor(inboundReports);
    const clickCoverage = coverageFor(clickReports);
    const countRow = countResult[0] ?? [];
    const selectedViewCount = countRow[0] == null ? null : Number(countRow[0]);
    const rawViews = countRow[1] == null ? null : Number(countRow[1]);
    const rawViewsNulls = countRow[2] == null ? null : Number(countRow[2]);
    const unresolvedViews = countRow[3] == null ? null : Number(countRow[3]);
    const unresolvedViewSum = countRow[4] == null ? 0 : Number(countRow[4]);
    const trafficQuantity = summarizeQuantity({ selectedCount: selectedViewCount, knownSum: rawViews,
      hasNull: rawViewsNulls === null ? undefined : rawViewsNulls > 0,
      unassignedKnownSum: unresolvedViewSum, unassignedHasNull: unresolvedViews === null ? undefined : unresolvedViews > 0,
      language, coverage: trafficCoverage.status, unit: "views",
      absenceEntitled: selectedViewCount === 0 && trafficCoverage.status === "complete" });
    const inboundCount = inboundCountResult[0]?.[0] == null ? null : Number(inboundCountResult[0][0]);
    const clickCount = clickCountResult[0]?.[0] == null ? null : Number(clickCountResult[0][0]);
    const observationCount = observationCountResult[0]?.[0] == null ? null : Number(observationCountResult[0][0]);
    const totalRows = expectedTotalRows === undefined
      ? [selectedViewCount, inboundCount, clickCount, observationCount].every((value) => Number.isSafeInteger(value))
        ? selectedViewCount + inboundCount + clickCount + observationCount : null
      : expectedTotalRows;
    const total = expectedTotal === undefined ? trafficQuantity.value : expectedTotal;
    const byLanguage = {};
    const unassignedRow = aggregateRows.find((rowValue) => rowValue[0] === "unassigned");
    const unassignedKnownSum = unassignedRow?.[2] == null ? 0 : Number(unassignedRow[2]);
    const unassignedHasNull = unassignedRow?.[3] == null ? false : Number(unassignedRow[3]) > 0;
    for (const rowValue of aggregateRows) {
      const itemLanguage = rowValue[0] ?? "unassigned";
      const classified = itemLanguage === "en" || itemLanguage === "es";
      const itemCount = rowValue[1] == null ? null : Number(rowValue[1]);
      const itemSum = rowValue[2] == null ? null : Number(rowValue[2]);
      const itemNulls = rowValue[3] == null ? null : Number(rowValue[3]);
      const itemQuantity = summarizeQuantity({ selectedCount: itemCount, knownSum: itemSum,
        hasNull: itemNulls === null ? undefined : itemNulls > 0,
        unassignedKnownSum: classified ? unassignedKnownSum : 0,
        unassignedHasNull: classified ? unassignedHasNull : false,
        language: classified ? itemLanguage : "all", coverage: trafficCoverage.status, unit: "views",
        absenceEntitled: itemCount === 0 && trafficCoverage.status === "complete" });
      byLanguage[itemLanguage] = {
        value: itemQuantity.value, unit: "views", status: itemQuantity.quantityStatus,
        quantityStatus: itemQuantity.quantityStatus, coverage: trafficCoverage.status, basis: "observed",
        language: itemLanguage, periodStart: range.start, periodEnd: range.end,
        timeZone: trafficReports[0]?.timeZone ?? clickReports[0]?.timeZone ?? null,
        population: `article:${source}:${publicationId}:${itemLanguage}`, reason: itemQuantity.reasons[0] ?? null
      };
    }
    const rawClicks = clickCountResult[0]?.[1] == null ? null : Number(clickCountResult[0][1]);
    const rawClickNulls = clickCountResult[0]?.[2] == null ? null : Number(clickCountResult[0][2]);
    const unresolvedClicks = clickCountResult[0]?.[3] == null ? null : Number(clickCountResult[0][3]);
    const unresolvedClickSum = clickCountResult[0]?.[4] == null ? 0 : Number(clickCountResult[0][4]);
    const clickQuantity = summarizeQuantity({ selectedCount: clickCount, knownSum: rawClicks,
      hasNull: rawClickNulls === null ? undefined : rawClickNulls > 0,
      unassignedKnownSum: unresolvedClickSum, unassignedHasNull: unresolvedClicks === null ? undefined : unresolvedClicks > 0,
      language, coverage: clickCoverage.status, unit: "clicks", absenceEntitled: clickCount === 0 && clickCoverage.status === "complete" });
    const clickValue = clickQuantity.value;
    const rawInbound = inboundCountResult[0]?.[1] == null ? null : Number(inboundCountResult[0][1]);
    const rawInboundNulls = inboundCountResult[0]?.[2] == null ? null : Number(inboundCountResult[0][2]);
    const unresolvedInbound = inboundCountResult[0]?.[3] == null ? null : Number(inboundCountResult[0][3]);
    const unresolvedInboundSum = inboundCountResult[0]?.[4] == null ? 0 : Number(inboundCountResult[0][4]);
    const inboundQuantity = summarizeQuantity({ selectedCount: inboundCount, knownSum: rawInbound,
      hasNull: rawInboundNulls === null ? undefined : rawInboundNulls > 0,
      unassignedKnownSum: unresolvedInboundSum, unassignedHasNull: unresolvedInbound === null ? undefined : unresolvedInbound > 0,
      language, coverage: inboundCoverage.status, unit: "sessions", absenceEntitled: inboundCount === 0 && inboundCoverage.status === "complete" });
    const inboundValue = inboundQuantity.value;
    const rows = evidenceRows.slice(0, pageSize);
    const stripEvidence = ({ _evidenceKind, ...item }) => item;
    const series = rows.filter((item) => item._evidenceKind !== "observation").map(stripEvidence);
    const inbound = rows.filter((item) => item._evidenceKind === "inbound").map(stripEvidence).map((item) => ({ ...item, coverage: inboundCoverage.status }));
    const clicks = rows.filter((item) => item._evidenceKind === "click").map(stripEvidence).map((item) => ({ ...item, coverage: clickCoverage.status }));
    const observations = rows.filter((item) => item._evidenceKind === "observation").map(stripEvidence);
    const last = rows.at(-1);
    const hasMore = evidenceRows.length > pageSize || trafficRows.length > pageSize || clickRows.length > pageSize || observationRows.length > pageSize;
    const version = expectedVersion ?? digest({ source, publicationId, range, language, reports: reportVersion(articleReports), routes });
    const refsDigest = digest({ reports: reportVersion(articleReports), routes });
    const nextCursor = hasMore && last ? { v: 1, source, report: "article", publicationId, range: { ...range, language }, refsDigest,
      position: { kind: last._evidenceKind, day: last.date, language: last.language, path: last.path, peer: last.peer, medium: last.medium,
        campaign: last.campaign, reportId: last.reportId, rowId: last.rowId }, total, totalRows, version } : null;
    return { publication, routes, filters: { language }, coverage: { status: trafficCoverage.status, days: trafficCoverage.days,
        inbound: inboundCoverage, clicks: clickCoverage },
      series, inbound, clicks, inboundCoverage, clickCoverage, observations,
      qualifications: { ...(reportQualifications.length ? { reports: reportQualifications } : {}), instrumentation: trafficCoverage.instrumentation },
      status: { views: trafficQuantity.quantityStatus, inbound: inboundQuantity.quantityStatus, clicks: clickQuantity.quantityStatus },
      totals: { views: total, inbound: inboundValue, clicks: clickValue, byLanguage },
      observedAt: latestObserved(articleReports), timeZone: trafficReports[0]?.timeZone ?? clickReports[0]?.timeZone ?? null,
      page: { totalRows, nextCursor, version } };
  }

  async function loadReports(transactionId, range) {
    const rows = await execute(transactionId, `
      SELECT r.id, r.scope_id, r.slice_key, r.revision, r.observed_at, r.collected_at,
             r.period_start, r.period_end, r.status, r.basis, r.qualifications, r.metadata,
             s.surface_id, s.provider, s.report_kind, s.definition_version, s.time_zone, s.selector
        FROM ${table("report")} r JOIN ${table("report_scope")} s ON s.id = r.scope_id
       WHERE (r.period_end > CAST(:start_day AS date) AND r.period_start < CAST(:end_exclusive AS date)
          OR s.report_kind IN ('observation', 'robot-product', 'visitors')
          OR (s.report_kind = 'postStats' AND EXISTS (
            SELECT 1 FROM ${table("observation")} capture WHERE capture.report_id = r.id
              AND capture.retired_at IS NULL
              AND COALESCE(capture.as_of, capture.observed_at) >= CAST(:start_day AS timestamptz)
              AND COALESCE(capture.as_of, capture.observed_at) < CAST(:end_exclusive AS timestamptz))))
       ORDER BY s.surface_id, s.report_kind, r.period_start, r.slice_key, r.id`, [
      parameter("start_day", range.start), parameter("end_exclusive", nextDay(range.end))
    ]);
    const ids = rows.map((row) => row[0]);
    const coverageRows = ids.length ? await execute(transactionId, `
      SELECT report_id, start_day, end_day, status, reason FROM ${table("report_coverage")}
       WHERE report_id IN (${ids.map((_, index) => `:coverage_${index}`).join(", ")})
         AND end_day > CAST(:start_day AS date) AND start_day < CAST(:end_exclusive AS date)
       ORDER BY report_id, start_day`, [
      ...ids.map((id, index) => parameter(`coverage_${index}`, id)), parameter("start_day", range.start), parameter("end_exclusive", nextDay(range.end))
    ]) : [];
    const byId = new Map();
    for (const row of coverageRows) {
      const list = byId.get(row[0]) ?? [];
      list.push({ start: String(row[1]).slice(0, 10), end: String(row[2]).slice(0, 10), status: row[3], ...(row[4] == null ? {} : { reason: row[4] }) });
      byId.set(row[0], list);
    }
    return rows.map((row) => normalizeReport(row, byId));
  }

  function groups(reports, settings = null, options = {}) {
    return groupReports(reports, settings, options);
  }

  async function aggregateGroup(transactionId, group, range, language = "all") {
    const kind = group.reportName;
    if (OBSERVATION_KINDS.has(kind)) return null;
    const params = [parameter("start_day", range.start), parameter("end_exclusive", nextDay(range.end))];
    const ids = reportIds(group.reports, params);
    const dates = reportDatePredicate(kind);
    const tableName = table(TABLES[kind]);
    if (TYPED_FACT_KINDS.has(kind)) {
      const { subject, capture, predicate } = snapshotRule(kind);
      const scopeLanguage = group.scopeLanguage ?? "unassigned";
      const languageExpression = `COALESCE(o.language, :observation_scope_language)`;
      params.push(parameter("observation_scope_language", scopeLanguage));
      const selected = language === "all" ? "TRUE" : `effective_language = :observation_language`;
      const unassigned = "effective_language = 'unassigned'";
      if (language !== "all") params.push(parameter("observation_language", language));
      const observations = `
        SELECT o.*, CASE WHEN o.correction_set THEN o.corrected_value ELSE o.original_value END AS amount,
               ${languageExpression} AS effective_language, o.coverage AS observation_coverage,
               row_number() OVER (PARTITION BY ${subject}
                 ORDER BY ${capture} DESC, o.observed_at DESC, o.id DESC) AS rank
          FROM ${table("observation")} o
         WHERE o.report_id IN (${ids}) AND o.retired_at IS NULL
           AND ${predicate} AND ${dates}`;
      const result = await execute(transactionId, `WITH selected_observations AS (${observations})
        SELECT COUNT(*) FILTER (WHERE ${selected}),
               SUM(amount) FILTER (WHERE ${selected}),
               COUNT(*) FILTER (WHERE ${selected} AND amount IS NULL),
               SUM(amount) FILTER (WHERE ${unassigned} AND amount IS NOT NULL),
               COUNT(*) FILTER (WHERE ${unassigned} AND amount IS NULL),
               CASE WHEN bool_or(observation_coverage = 'unknown') FILTER (WHERE ${selected}) THEN 'unknown'
                    WHEN bool_or(observation_coverage = 'partial') FILTER (WHERE ${selected}) THEN 'partial' ELSE 'complete' END
          FROM selected_observations WHERE rank = 1`, params);
      const row = result[0] ?? [];
      const selectedCount = Number(row[0] ?? 0);
      const coverage = mergeCoverage(groupCoverage(group, range), row[5] ?? "complete");
      return summarizeQuantity({ selectedCount, knownSum: row[1] == null ? null : Number(row[1]),
        hasNull: Number(row[2] ?? 0) > 0, unassignedKnownSum: row[3] == null ? 0 : Number(row[3]),
        unassignedHasNull: Number(row[4] ?? 0) > 0, language, coverage,
        unit: reportUnit(kind), absenceEntitled: false });
    }
    const metricExpression = kind === "traffic" ? "d.views" : ["sessions", "inbound"].includes(kind) ? "d.sessions" : kind === "outbound" ? "d.clicks" : kind === "email" || kind === "emailActivity" ? "d.verified_clicks" : kind === "verified-signups" || kind === "signups" || kind === "subscriptionSignups" ? "d.value" : "CASE WHEN d.correction_set THEN d.corrected_value ELSE d.original_value END";
    const pathKind = ["traffic", "inbound", "outbound"].includes(kind);
    const languageExpression = pathKind ? effectivePublicationLanguage({ factAlias: "d", publicationAlias: "ap" })
      : kind === "emailActivity" ? ":aggregate_scope_language"
        : kind === "subscriptionSignups" ? "COALESCE(NULLIF(d.language, 'unassigned'), :aggregate_scope_language)"
          : "d.language";
    if (kind === "emailActivity" || kind === "subscriptionSignups") params.push(parameter("aggregate_scope_language", group.scopeLanguage ?? "unassigned"));
    const temporalJoin = pathKind ? ` LEFT JOIN ${table("publication_path")} p ON ${confirmedOwnerPredicate({
      pathAlias: "p", factAlias: "d", surfaceParam: ":aggregate_surface", publicationParam: "p.publication_id",
      factPath: kind === "inbound" ? "landing_path" : "path"
    })} LEFT JOIN ${table("publication")} ap ON ap.id = p.publication_id` : "";
    if (pathKind) params.push(parameter("aggregate_surface", group.sourceId));
    const from = `${tableName} d${temporalJoin}`;
    let sql;
    const resolvedLang = language !== "all" && kind !== "sessions" && kind !== "email"
      ? ` AND ${languageExpression} = :aggregate_language` : "";
    const selected = language === "all" || kind === "sessions" || kind === "email" ? "TRUE" : `${languageExpression} = :aggregate_language`;
    const unassigned = kind === "sessions" || kind === "email" ? "FALSE" : `${languageExpression} = 'unassigned'`;
    const witness = quantityWitnessSql({ valueExpression: metricExpression,
      languageExpression: kind === "sessions" || kind === "email" ? "'unassigned'" : languageExpression });
    if (language !== "all") params.push(parameter("aggregate_language", language));
    if (kind === "subscriptionStock") {
      const result = await execute(transactionId, `SELECT ${metricExpression} FROM ${from} WHERE d.report_id IN (${ids}) AND ${dates}${resolvedLang} ORDER BY d.day DESC, d.fact_key DESC LIMIT 1`, params);
      const value = result[0]?.[0] == null ? null : Number(result[0][0]);
      return summarizeQuantity({ selectedCount: value === null ? 0 : 1, knownSum: value, hasNull: value === null,
        unassignedKnownSum: 0, unassignedHasNull: false, language, coverage: groupCoverage(group, range),
        unit: reportUnit(kind), absenceEntitled: false });
    }
    if (kind === "counterSnapshot") {
      // Preserve the existing latest-per-content selection while exposing the
      // same witnesses as the other additive families.
      const snapshotSelected = language === "all" ? "TRUE" : "language = :aggregate_language";
      const snapshotSql = `SELECT COUNT(*) FILTER (WHERE ${snapshotSelected}), SUM(value) FILTER (WHERE ${snapshotSelected}),
        COUNT(*) FILTER (WHERE ${snapshotSelected} AND value IS NULL), SUM(value) FILTER (WHERE language = 'unassigned'),
        COUNT(*) FILTER (WHERE language = 'unassigned' AND value IS NULL) FROM (
          SELECT DISTINCT ON (d.payload->>'contentId') ${metricExpression} AS value, ${languageExpression} AS language
          FROM ${from} WHERE d.report_id IN (${ids}) AND ${dates}${resolvedLang}
          ORDER BY d.payload->>'contentId', d.day DESC, d.fact_key DESC) latest_content`;
      const snapshot = await execute(transactionId, snapshotSql, params);
      const row = snapshot[0] ?? [];
      return summarizeQuantity({ selectedCount: Number(row[0] ?? 0), knownSum: row[1] == null ? null : Number(row[1]), hasNull: Number(row[2] ?? 0) > 0,
        unassignedKnownSum: row[3] == null ? 0 : Number(row[3]), unassignedHasNull: Number(row[4] ?? 0) > 0,
        language, coverage: groupCoverage(group, range), unit: reportUnit(kind), absenceEntitled: false });
    }
    const selectedNull = selected === "TRUE" ? witness.hasNull : `COUNT(*) FILTER (WHERE ${selected} AND ${metricExpression} IS NULL)`;
    sql = `SELECT ${witness.selectedCount} FILTER (WHERE ${selected}), ${witness.knownSum} FILTER (WHERE ${selected}),
      ${selectedNull}, ${unassigned === "FALSE" ? "NULL" : witness.unassignedKnownSum}, ${unassigned === "FALSE" ? "0" : witness.unassignedHasNull}
      FROM ${from} WHERE d.report_id IN (${ids}) AND ${dates}`;
    const result = await execute(transactionId, sql, params);
    const row = result[0] ?? [];
    const selectedCount = Number(row[0] ?? 0);
    const coverage = groupCoverage(group, range);
    return summarizeQuantity({ selectedCount, knownSum: row[1] == null ? null : Number(row[1]), hasNull: Number(row[2] ?? 0) > 0,
      unassignedKnownSum: row[3] == null ? 0 : Number(row[3]), unassignedHasNull: Number(row[4] ?? 0) > 0,
      language, coverage, unit: reportUnit(kind), absenceEntitled: selectedCount === 0 && coverage === "complete" });
  }

  async function series(transactionId, { groups: suppliedGroups, range, language = "all", focus = "personal-site" }) {
    const sourceGroups = suppliedGroups ?? [];
    const aggregates = await aggregatesFor(transactionId, sourceGroups, range, language);
    const find = (kind) => sourceGroups.find((group) => group.sourceId === focus && group.reportName === kind);
    const values = new Map();
    for (const kind of ["traffic", "sessions", "inbound", "outbound"]) {
      const group = find(kind);
      const languageSpecificSessionsUnavailable = kind === "sessions" && language !== "all";
      values.set(kind, group && !languageSpecificSessionsUnavailable ? (aggregates.get(group)?.daily ?? new Map()) : new Map());
    }
    const coverage = new Map();
    for (const kind of ["traffic", "sessions", "inbound", "outbound"]) {
      const group = find(kind);
      coverage.set(kind, aggregates.get(group)?.coverageDays ?? new Map());
    }
    return eachDay(range.start, range.end).map((date) => {
      const row = { date, language, coverage: {}, status: {}, population: {}, timeZone: {} };
      for (const [field, map] of [["views", values.get("traffic")], ["sessions", values.get("sessions")], ["inbound", values.get("inbound")], ["clicks", values.get("outbound")]]) {
        const kind = field === "views" ? "traffic" : field === "clicks" ? "outbound" : field;
        const group = find(kind);
        row.population[field] = group ? JSON.stringify([group.sourceId, group.reportName,
          group.reports.map((report) => [report.provider, report.definitionVersion, report.timeZone, report.selector])]) : null;
        row.timeZone[field] = group?.reports[0]?.timeZone ?? null;
        const aggregate = aggregates.get(group);
        row.coverage[field] = kind === "sessions" && language !== "all"
          ? "unknown" : coverage.get(kind).get(date) ?? "unknown";
        const knownZero = row.coverage[field] === "complete" && !aggregate?.uncertainDays?.has(date);
        const unit = field === "clicks" ? "clicks" : field === "views" ? "views" : "sessions";
        const dayParts = aggregate?.dailyParts?.get(date);
        const dayQuantity = dayParts
          ? combineQuantities(dayParts, { language: kind === "sessions" ? "all" : language,
            coverage: row.coverage[field], unit })
          : null;
        const fallback = summarizeQuantity({ selectedCount: knownZero ? 0 : map.has(date) ? 1 : 0,
          knownSum: map.has(date) ? map.get(date) : knownZero ? 0 : null,
          hasNull: map.has(date) ? map.get(date) === null : false,
          unassignedKnownSum: 0, unassignedHasNull: false, language: kind === "sessions" ? "all" : language,
          coverage: row.coverage[field], unit, absenceEntitled: knownZero });
        const quantity = dayQuantity ?? fallback;
        row[field] = quantity.value;
        row.status[field] = quantity.quantityStatus;
      }
      return row;
    });
  }

  function metric(group, total, range, language, aggregate = null) {
    const kind = group.reportName;
    const reportCoverageStatus = groupCoverage(group, range);
    const coverage = aggregate?.quantity?.coverage ?? reportCoverageStatus;
    const effectiveCoverage = coverage;
    const quantity = aggregate?.quantity ?? summarizeQuantity({ selectedCount: aggregate?.selectedCount, knownSum: total,
      hasNull: aggregate?.hasNull ?? aggregate?.quantityUncertain, unassignedKnownSum: aggregate?.unassignedKnownSum,
      unassignedHasNull: aggregate?.unassignedHasNull ?? aggregate?.unresolvedQuantity, language, coverage: effectiveCoverage,
      unit: kind === "emailActivity" ? "clicks" : reportUnit(kind), absenceEntitled: total === 0 });
    const unit = kind === "emailActivity" ? "clicks" : reportUnit(kind);
    const breakdown = aggregate?.breakdownParts ? Object.fromEntries([...aggregate.breakdownParts.entries()].map(([itemLanguage, parts]) => {
      const classified = itemLanguage === "en" || itemLanguage === "es";
      const baseQuantity = combineQuantities(parts, { language: classified ? itemLanguage : "all", coverage, unit });
      const unassignedParts = aggregate.breakdownParts.get("unassigned") ?? [];
      const unassignedQuantity = classified
        ? combineQuantities(unassignedParts, { language: "all", coverage, unit }) : null;
      const itemQuantity = classified ? summarizeQuantity({ selectedCount: baseQuantity.selectedCount,
        knownSum: baseQuantity.knownSum, hasNull: baseQuantity.hasNull,
        unassignedKnownSum: unassignedQuantity?.knownSum ?? 0,
        unassignedHasNull: unassignedQuantity?.hasNull ?? false, language: itemLanguage, coverage, unit,
        absenceEntitled: baseQuantity.selectedCount === 0 && coverage === "complete" }) : baseQuantity;
      return [itemLanguage, { value: itemQuantity.value, unit, status: itemQuantity.quantityStatus,
        quantityStatus: itemQuantity.quantityStatus, coverage, basis: "observed", language: itemLanguage,
        periodStart: range.start, periodEnd: range.end, timeZone: group.reports[0]?.timeZone ?? null,
        population: `history:${group.sourceId}:${group.reportName}:${itemLanguage}`, reason: itemQuantity.reasons[0] ?? null }];
    })) : null;
    return { label: kind, value: quantity.value, unit, coverage: effectiveCoverage,
      status: quantity.quantityStatus, quantityStatus: quantity.quantityStatus, reasons: quantity.reasons,
      language: kind === "sessions" ? null : language, basis: "observed", sourceId: group.sourceId, report: kind,
      start: range.start, end: range.end, timeZone: group.reports[0]?.timeZone, observedAt: latestObserved(group.reports),
      ...(breakdown ? { breakdown } : {}),
      ...(mergedQualifications(group.reports) ? { qualifications: mergedQualifications(group.reports) } : {}) };
  }

  async function directGraph(transactionId, { groups: sourceGroups, range, language = "all", sources = [] }) {
    const aggregates = await aggregatesFor(transactionId, sourceGroups, range, language);
    const metricsBySurface = new Map();
    for (const group of sourceGroups) {
      const list = metricsBySurface.get(group.sourceId) ?? [];
      if (group.reportName === "visitors" && aggregates.get(group)?.visitors) {
        list.push(...aggregates.get(group).visitors.map((item) => ({ ...item, sourceId: group.sourceId })));
      } else {
        const total = aggregates.get(group)?.total ?? null;
        list.push(metric(group, total, range, language, aggregates.get(group)));
      }
      metricsBySurface.set(group.sourceId, list);
    }
    const { edges } = historyFlow(sourceGroups, aggregates, range, (group) => groupCoverage(group, range), resolveHistorySurface);
    for (const [kind, sourceId] of Object.entries(catalogFamilies)) {
      const list = metricsBySurface.get(sourceId) ?? [];
      list.push({ label: kind, report: kind, sourceId, basis: "catalog", value: null, unit: "items", language });
      metricsBySurface.set(sourceId, list);
    }
    const sourceIds = new Set(["personal-site", ...sources.map(s => s.id), ...metricsBySurface.keys(), ...sourceGroups.map((group) => group.sourceId), ...edges.flatMap((edge) => [edge.source, edge.destination])]);
    return { nodes: [...sourceIds].filter(Boolean).sort().map((id) => ({ id, label: LABELS[id] ?? id, metrics: metricsBySurface.get(id) ?? [] })), edges, indirect: [] };
  }

  async function paths(transactionId, { groups: sourceGroups, range, language = "all", source, destination, via }) {
    const aggregates = await aggregatesFor(transactionId, sourceGroups, range, language);
    const { paths: result } = historyFlow(sourceGroups, aggregates, { ...range, language }, (group) => groupCoverage(group, range), resolveHistorySurface, source);
    return result.filter((item) => !destination || item.destination === destination || item.source === destination || item.via === destination)
      .filter((item) => !via || item.via === via);
  }

  async function detail(transactionId, { group, range, language = "all", position = null, total: expectedTotal, totalRows: expectedTotalRows, version: expectedVersion,
    quantityUncertain: expectedQuantityUncertain, quantityStatus: expectedQuantityStatus }) {
    const kind = group.reportName;
    const params = [parameter("start_day", range.start), parameter("end_exclusive", nextDay(range.end))];
    const ids = reportIds(group.reports, params);
    const typedObservation = TYPED_FACT_KINDS.has(kind);
    const pathKind = ["traffic", "inbound", "outbound"].includes(kind);
    const languageExpression = pathKind ? effectivePublicationLanguage({ factAlias: "d", publicationAlias: "ap" }) : "d.language";
    const detailLanguageExpression = typedObservation ? "COALESCE(d.language, :detail_scope_language)"
      : kind === "subscriptionSignups" ? "COALESCE(NULLIF(d.language, 'unassigned'), :detail_scope_language)" : languageExpression;
    const lang = pathKind && language !== "all"
      ? (params.push(parameter("language", language)), ` AND ${languageExpression} = :language`)
      : languagePredicate(kind, language, params, group, { typedObservation });
    const dateWhere = reportDatePredicate(kind);
    const temporalJoin = pathKind ? ` LEFT JOIN ${table("publication_path")} p ON ${confirmedOwnerPredicate({
      pathAlias: "p", factAlias: "d", surfaceParam: ":detail_surface", publicationParam: "p.publication_id",
      factPath: kind === "inbound" ? "landing_path" : "path"
    })} LEFT JOIN ${table("publication")} ap ON ap.id = p.publication_id` : "";
    if (pathKind) params.push(parameter("detail_surface", group.sourceId));
    const detailTable = TABLES[kind];
    const from = `${table(detailTable)} d${temporalJoin}`;
    const quantityColumn = kind === "traffic" ? "views" : kind === "inbound" ? "sessions" : "clicks";
    const selectedCondition = lang.startsWith(" AND ") ? lang.slice(5) : "TRUE";
    const unresolvedCondition = pathKind ? language === "all"
      ? `d.${quantityColumn} IS NULL`
      : `((${languageExpression} = :language AND d.${quantityColumn} IS NULL) OR ${unresolvedLanguageQuantitySql({
        factAlias: "d", publicationAlias: "ap", valueColumn: quantityColumn
      })})` : "FALSE";
    const continuation = position !== null && position !== undefined;
    if (continuation && (!Number.isSafeInteger(expectedTotalRows) || expectedTotalRows < 0 ||
        typeof expectedQuantityUncertain !== "boolean" || !["complete", "partial", "unknown"].includes(expectedQuantityStatus))) {
      throw Object.assign(error("history-changed"), { statusCode: 409 });
    }
    const count = continuation
      ? [[expectedTotalRows, expectedQuantityUncertain ? 1 : 0]]
      : await execute(transactionId, `SELECT count(*) FILTER (WHERE ${selectedCondition}),
             count(*) FILTER (WHERE ${unresolvedCondition})
        FROM ${from} WHERE d.report_id IN (${ids}) AND ${dateWhere}`, params);
    if (typedObservation || kind === "subscriptionSignups") params.push(parameter("detail_scope_language", group.scopeLanguage ?? "unassigned"));
    const positionClause = positionParameters(kind, position, params, { languageExpression: detailLanguageExpression, typedObservation });
    const rows = await execute(transactionId, `SELECT ${detailColumns(kind, detailLanguageExpression, typedObservation)}, d.report_id FROM ${from} WHERE d.report_id IN (${ids}) AND ${dateWhere}${lang}${positionClause} ORDER BY ${detailOrder(kind, detailLanguageExpression, typedObservation)} LIMIT ${Math.max(1, Math.floor(pageSize) + 1)}`, params);
    let intervalByKey = new Map();
    if (kind === "verified-signups" || kind === "signups") {
      const intervalParams = [];
      const intervalIds = reportIds(group.reports, intervalParams, "interval_report");
      const intervalRows = await execute(transactionId, `SELECT report_id, day, start_at, end_at FROM ${table("signup_interval")} WHERE report_id IN (${intervalIds}) ORDER BY report_id, day, start_at`, intervalParams);
      intervalByKey = new Map();
      for (const interval of intervalRows) {
        const key = `${interval[0]}\u0000${String(interval[1]).slice(0, 10)}`;
        const list = intervalByKey.get(key) ?? [];
        list.push({ start: instant(interval[2]), end: instant(interval[3]) });
        intervalByKey.set(key, list);
      }
    }
    let statusByKey = new Map();
    let attributionByKey = new Map();
    if (kind === "subscriptionSignups") {
      const childParams = [];
      const childIds = reportIds(group.reports, childParams, "signup_report");
      const statusRows = await execute(transactionId,
        `SELECT report_id, day, status, value FROM ${table("signup_status")}
          WHERE report_id IN (${childIds}) ORDER BY report_id, day, status`, childParams);
      for (const [reportId, day, status, value] of statusRows) {
        const key = `${reportId}\u0000${String(day).slice(0, 10)}`;
        const current = statusByKey.get(key) ?? {};
        current[status] = value == null ? null : Number(value);
        statusByKey.set(key, current);
      }
      const attributionRows = await execute(transactionId,
        `SELECT report_id, day, source, medium, campaign, term, content, utm_channel, landing_page, value
           FROM ${table("signup_attribution")}
          WHERE report_id IN (${childIds}) ORDER BY report_id, day, source, medium, campaign, utm_channel, landing_page`, childParams);
      for (const [reportId, day, source, medium, campaign, term, content, channel, landingPage, value] of attributionRows) {
        const key = `${reportId}\u0000${String(day).slice(0, 10)}`;
        const attribution = {};
        if (source != null) attribution.utm_source = source;
        if (medium != null) attribution.utm_medium = medium;
        if (campaign != null) attribution.utm_campaign = campaign;
        if (content != null) attribution.utm_content = content;
        if (term != null) attribution.utm_term = term;
        if (channel != null) attribution.utm_channel = channel;
        if (landingPage != null) attribution.landing_page = landingPage;
        attribution.subscriptions = value == null ? null : Number(value);
        const list = attributionByKey.get(key) ?? [];
        list.push(attribution);
        attributionByKey.set(key, list);
      }
    }
    // The range can be partial even when a particular day is complete.
    // Use the same dated segments as the series, scoped to the row's report.
    const daysByReport = new Map();
    const exposed = rows.map((row) => {
      if (kind === "verified-signups" || kind === "signups") {
        const copy = [...row];
        copy[5] = intervalByKey.get(`${row.at(-1)}\u0000${String(row[0]).slice(0, 10)}`) ?? [];
        return canonicalRow(kind, copy, group);
      }
      const item = canonicalRow(kind, row, group, { typedObservation });
      if (kind === "subscriptionSignups") {
        const key = `${row.at(-1)}\u0000${String(row[0]).slice(0, 10)}`;
        item.byStatus = statusByKey.get(key) ?? {};
        item.attribution = attributionByKey.get(key) ?? [];
      }
      if (item.periodEnd) item.endDate = inclusiveEnd(item.periodEnd);
      if (item.date && !item.coverage) {
        const id = row.at(-1);
        if (!daysByReport.has(id)) {
          const report = group.reports.find((entry) => entry.id === id);
          daysByReport.set(id, coverageDays(reportCoverage(report), range.start, range.end));
        }
        item.coverage = daysByReport.get(id).get(item.date) ?? "unknown";
      }
      return item;
    });
    if (kind === "observation") {
      const references = await loadReferences(transactionId);
      const ids = [...new Set(exposed.map(row => row.publicationId).filter(Boolean))];
      const titles = new Map(ids.length ? await execute(transactionId,
        `SELECT id, CASE WHEN title_override_set THEN title_override ELSE origin_title END
         FROM ${table("publication")} WHERE id IN (SELECT jsonb_array_elements_text(CAST(:ids AS jsonb)))`,
        [parameter("ids", JSON.stringify(ids))]) : []);
      for (const row of exposed) {
        const ref = (type, id) => references.get(type + "\u0000" + id);
        if (row.subjectKey?.startsWith("delivery:")) row.deliveryId = row.subjectKey.slice(9);
        const talk = ref("deliveries", row.deliveryId)?.talkId ?? ref("recordings", row.recordingId)?.talkIds?.[0];
        const activity = row.recordingId
          ? ref("activities", forecast.VIDEO_ACTIVITY_PREFIX + row.recordingId)
          : undefined;
        row.title = titles.get(row.publicationId) ?? ref("books", row.bookId)?.title ??
          ref("courses", row.courseId)?.title ?? activity?.title ?? ref("talks", talk)?.title;
      }
    }
    let pageRows = exposed.slice(0, pageSize);
    while (pageRows.length > 1 && Buffer.byteLength(JSON.stringify(pageRows), "utf8") > pageBytes) pageRows = pageRows.slice(0, -1);
    const last = pageRows.at(-1);
    const rawLast = rows[pageRows.length - 1];
    const nextPosition = OBSERVATION_KINDS.has(kind) || typedObservation
      ? { observedAt: rawLast?.[14], id: rawLast?.[0] }
      : kind === "sessions" || kind === "email" || kind === "emailActivity"
        ? { day: last?.date, reportId: rawLast?.at(-1) }
        : kind === "verified-signups" || kind === "signups" || kind === "subscriptionSignups"
          ? { day: last?.date, language: last?.language, reportId: rawLast?.at(-1) }
          : FACT_KINDS.has(kind)
            ? { day: last?.date, factKey: rawLast?.[2], reportId: rawLast?.at(-1) }
            : kind === "inbound"
              ? { day: last?.date, language: last?.language, path: last?.path, sourceId: rawLast?.[3], medium: rawLast?.[4], campaign: rawLast?.[5], reportId: rawLast?.at(-1), rowId: rawLast?.at(-2) }
              : { day: last?.date, language: last?.language, path: last?.path, destinationId: rawLast?.[3], reportId: rawLast?.at(-1), rowId: rawLast?.at(-2) };
    const unresolvedQuantity = continuation ? expectedQuantityUncertain : Number(count[0]?.[1] ?? 0) > 0;
    const aggregate = expectedTotal === undefined ? await aggregateGroup(transactionId, group, range, language) : null;
    const total = expectedTotal === undefined ? aggregate?.value ?? null : expectedTotal;
    const reportCoverageStatus = mergeCoverage(groupCoverage(group, range), aggregate?.coverage ?? "complete");
    const reportStatus = continuation ? expectedQuantityStatus : aggregate?.quantityStatus ?? reportCoverageStatus;
    const version = expectedVersion ?? digest({ range, language, source: group.sourceId, report: kind, refs: reportVersion(group.reports) });
    const totalRows = Number(count[0]?.[0] ?? 0);
    const nextCursor = rows.length > pageRows.length && last ? { v: 1, source: group.sourceId, report: kind, range: { ...range, language }, refsDigest: digest(reportVersion(group.reports)), position: nextPosition, total, totalRows, version,
      quantityUncertain: reportStatus !== "complete", quantityStatus: reportStatus } : null;
    const qualifications = mergedQualifications(group.reports);
    const partialDays = [...new Set(group.reports.flatMap((report) => [
      ...qualificationsPartialDays(report.qualifications),
      ...reportCoverage(report).filter((segment) => segment.status === "partial").flatMap((segment) => eachDay(segment.start, addDays(segment.end, -1)))
    ]))].filter(isDate).sort();
    return { status: reportStatus, coverage: reportCoverageStatus, total, measuredZero: total === 0 && totalRows === 0, unit: reportUnit(kind), startDate: range.start, endDate: range.end,
      observedAt: latestObserved(group.reports), timeZone: group.reports[0]?.timeZone, rows: pageRows,
      ...(qualifications ? { qualifications } : {}), ...(partialDays.length ? { partialDays } : {}),
      receipts: group.reports.map((report) => ({ status: report.periodStart && report.periodEnd ? coverageStatus(reportCoverage(report), report.periodStart, inclusiveEnd(report.periodEnd), report.status) : report.status,
        startDate: report.periodStart, endDate: inclusiveEnd(report.periodEnd), ...(report.observedAt ? { observedAt: report.observedAt } : {}), ...(report.timeZone ? { timeZone: report.timeZone } : {}) })),
      page: { totalRows, nextCursor, version } };
  }

  function growth(values) {
    const result = {};
    for (const field of ["views", "sessions", "inbound", "clicks"]) {
      const firstRow = values[0] ?? null;
      const lastRow = values.at(-1) ?? null;
      const first = typeof firstRow?.[field] === "number" ? firstRow[field] : null;
      const last = typeof lastRow?.[field] === "number" ? lastRow[field] : null;
      const endpointsComplete = Boolean(firstRow && lastRow) && firstRow.status?.[field] === "complete" &&
        lastRow.status?.[field] === "complete" && typeof first === "number" && typeof last === "number";
      const endpoint = (row) => row ? { date: row.date, value: row[field], status: row.status?.[field] ?? "unknown",
        coverage: row.coverage?.[field] ?? "unknown", language: row.language ?? null,
        timeZone: row.timeZone?.[field] ?? null, population: row.population?.[field] ?? null } : null;
      const firstEndpoint = endpoint(firstRow);
      const lastEndpoint = endpoint(lastRow);
      const incompatible = firstEndpoint && lastEndpoint &&
        ([["population", "incompatible-population"], ["timeZone", "incompatible-timezone"], ["language", "incompatible-language"]]
          .find(([key]) => firstEndpoint[key] !== null && lastEndpoint[key] !== null && firstEndpoint[key] !== lastEndpoint[key])?.[1] ?? null);
      const reason = !firstRow || !lastRow ? "missing-endpoint"
        : !endpointsComplete ? "incomplete-endpoint" : incompatible;
      const changeStatus = reason === null ? "complete" : "unknown";
      const rateReason = reason ?? (first === 0 ? "zero-denominator" : null);
      const rateStatus = rateReason === null ? "complete" : "unknown";
      const change = changeStatus === "complete" ? last - first : null;
      const rate = rateStatus === "complete" ? (last - first) / first : null;
      const unit = field === "clicks" ? "clicks" : field === "views" ? "views" : "sessions";
      const derived = (value, status, derivedReason, derivedUnit) => ({ value, unit: derivedUnit,
        status, quantityStatus: status, basis: "derived", reason: derivedReason });
      // Keep one representation for each derived operation. Endpoint context
      // is carried once; consumers must not read a bare number without its
      // own status and cause.
      result[field] = { firstEndpoint, lastEndpoint,
        change: derived(change, changeStatus, reason, unit),
        rate: derived(rate, rateStatus, rateReason, "ratio") };
    }
    return result;
  }

  return {
    table,
    execute,
    loadState,
    loadSources,
    loadSettings,
    loadReports,
    inventory,
    groups,
    series,
    directGraph,
    paths,
    detail,
    article,
    growth,
    versions: { calculationVersion: CALCULATION_VERSION }
  };
}

export function encodeCursor(payload, key) {
  const secret = Buffer.isBuffer(key) ? key : Buffer.from(String(key));
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const signature = createHmac("sha256", secret).update(encoded).digest("base64url");
  return `${encoded}.${signature}`;
}

export function decodeCursor(token, key) {
  if (typeof token !== "string" || !/^[A-Za-z0-9_-]{1,4096}\.[A-Za-z0-9_-]{20,128}$/u.test(token)) return null;
  try {
    const [encoded, signature] = token.split(".");
    const secret = Buffer.isBuffer(key) ? key : Buffer.from(String(key));
    const expected = createHmac("sha256", secret).update(encoded).digest();
    const actual = Buffer.from(signature, "base64url");
    if (actual.toString("base64url") !== signature || actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
    const parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
    return isObject(parsed) && parsed.v === 1 ? parsed : null;
  } catch {
    return null;
  }
}

export { CALCULATION_VERSION, DAILY_KINDS, FACT_KINDS, REPORT_KINDS, TABLES, coverageDays, coverageForDay, coverageStatus, groupCoverage, groupReports, reportUnit };
