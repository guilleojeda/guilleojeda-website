export const catalogFamilies = { books: "books", courses: "books", deliveries: "talks", recordings: "talks" };
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { createRequire } from "node:module";
import { loadAggregates } from "./audience-history-aggregates.mjs";
import { historyFlow } from "./audience-history-flow.mjs";

const require = createRequire(import.meta.url);
const { cleanAlias, normalizeSurfaceAlias } = require("./audience-aliases.cjs");

const DEFAULT_SCHEMA = "audience_catalog";
const DEFAULT_PAGE_SIZE = 200;
const DEFAULT_PAGE_BYTES = 48 * 1024;
const CALCULATION_VERSION = 1;

const DAILY_KINDS = new Set(["traffic", "sessions", "inbound", "outbound"]);
const FACT_KINDS = new Set(["postStats", "emailActivity", "subscriptionSignups", "subscriptionStock", "counterSnapshot"]);
const OBSERVATION_KINDS = new Set(["observation", "robot-product", "visitors"]);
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
  ...Object.fromEntries([...FACT_KINDS].map((kind) => [kind, "daily_fact"])),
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
  return OBSERVATION_KINDS.has(kind)
    ? "retired_at IS NULL AND observed_at >= CAST(:start_day AS timestamptz) AND observed_at < CAST(:end_exclusive AS timestamptz)"
    : "day >= CAST(:start_day AS date) AND day < CAST(:end_exclusive AS date)";
}

function languagePredicate(kind, language, params, group = null) {
  if (language === "all" || ["sessions", "email", ...OBSERVATION_KINDS].includes(kind)) return "";
  params.push(parameter("language", language));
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
    if (!existing || existing.status === "complete") result.push({ start: day, end: nextDay(day), status: "partial" });
  }
  return result;
}

function groupCoverage(group, range) {
  return coverageStatus(group.reports.flatMap(reportCoverage), range.start, range.end,
    group.reports.every((report) => report.status === "complete") ? "complete" : "partial");
}

function measuredTotal(group, range, language, total, empty) {
  if (group.reportName === "sessions" && language !== "all") return null;
  if (empty && language === "all" && DAILY_KINDS.has(group.reportName) && groupCoverage(group, range) === "complete") return 0;
  return total;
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
  if (!["emailActivity", "subscriptionSignups", "subscriptionStock"].includes(kind)) return null;
  const languages = new Set(reports.map((report) => report.selector?.language).filter((item) => ["en", "es", "unassigned"].includes(item)));
  return languages.size === 1 ? [...languages][0] : null;
}

function selectorMatches(candidate, selector, report) {
  if (!isObject(candidate) || !isObject(selector)) return false;
  if (report.provider === "ga4" && ["traffic", "sessions", "inbound", "outbound"].includes(report.reportKind)) {
    const select = (item) => ({ propertyId: item.propertyId, hostname: item.hostname, timeZone: item.timeZone,
      recordedSince: item.historyRecordedSince ?? item.recordedSince });
    return stable(select(candidate)) === stable(select(selector));
  }
  return Object.entries(selector).every(([key, item]) => key === "backfillSince" && !Object.hasOwn(candidate, key)
    ? true : stable(candidate[key]) === stable(item));
}

function activeCandidates(settings, sourceId, kind) {
  if (!isObject(settings)) return { found: false, enabled: false, candidates: [] };
  const result = { found: false, enabled: false, candidates: [] };
  const roots = [settings, settings.configuration, settings.selectors, settings.configuration?.selectors].filter(isObject);
  const historyKeys = ["traffic", "sessions", "inbound", "outbound"].includes(kind) ? ["ga4"]
    : kind === "verified-signups" ? ["signups"]
      : ["postStats", "emailActivity", "subscriptionSignups", "subscriptionStock"].includes(kind) ? ["beehiiv"]
        : kind === "counterSnapshot" ? ["hashnode", "product"] : kind === "robot-product" ? ["product"] : [];
  for (const root of roots) {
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
    const directKeys = ["traffic", "sessions", "inbound", "outbound", "visitors"].includes(kind)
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

function groupReports(reports, settings = null) {
  const groups = new Map();
  for (const report of reports ?? []) {
    if (!REPORT_KINDS.has(report.reportKind)) continue;
    const active = activeCandidates(settings, report.surfaceId, report.reportKind);
    if (isObject(settings) && active.found && (!active.enabled || active.candidates.length && !active.candidates.some((candidate) => selectorMatches(candidate, report.selector, report)))) continue;
    if (isObject(settings) && !active.found && report.reportKind !== "observation") continue;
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

function canonicalRow(kind, row, group) {
  if (kind === "traffic") return { date: String(row[0]).slice(0, 10), language: row[1], path: row[2], views: row[3] == null ? null : Number(row[3]) };
  if (kind === "sessions") return { date: String(row[0]).slice(0, 10), sessions: row[1] == null ? null : Number(row[1]) };
  if (kind === "inbound") return { date: String(row[0]).slice(0, 10), path: row[1], language: row[2], sourceId: resolveHistorySurface(row[3]), source: row[3], medium: row[4], campaign: row[5], sessions: row[6] == null ? null : Number(row[6]) };
  if (kind === "outbound") return { date: String(row[0]).slice(0, 10), path: row[1], language: row[2], destinationId: resolveHistorySurface(row[3]), destination: row[3], clicks: row[4] == null ? null : Number(row[4]) };
  if (kind === "email") return { date: String(row[0]).slice(0, 10), observedAt: instant(row[1]), opens: row[2] == null ? null : Number(row[2]), uniqueOpens: row[3] == null ? null : Number(row[3]), verifiedClicks: row[4] == null ? null : Number(row[4]), uniqueVerifiedClicks: row[5] == null ? null : Number(row[5]) };
  if (kind === "verified-signups" || kind === "signups") return { date: String(row[0]).slice(0, 10), language: row[1], value: row[2] == null ? null : Number(row[2]), observedCount: row[3] == null ? null : Number(row[3]), coverage: row[4], observedIntervals: row[5] ?? [] };
  if (FACT_KINDS.has(kind)) {
    const payload = json(row[1], {});
    const language = payload.language ?? group?.scopeLanguage;
    return { date: String(row[0]).slice(0, 10), ...payload, ...(language ? { language } : {}) };
  }
  const corrected = Boolean(row[17]);
  const retired = row[23] !== null && row[23] !== undefined;
  return { id: row[0], subjectKey: row[1], metric: row[2], publicationId: row[3], recordingId: row[4], bookId: row[5], courseId: row[6],
    language: row[7], basis: row[8], originalValue: row[9] == null ? null : Number(row[9]),
    value: retired ? null : corrected ? (row[18] == null ? null : Number(row[18])) : (row[9] == null ? null : Number(row[9])), unit: row[10],
    periodStart: row[11], periodEnd: row[12], asOf: instant(row[13]), observedAt: instant(row[14]), provenance: json(row[15], {}),
    coverage: row[16], correctionSet: corrected, correctedValue: corrected ? (row[18] == null ? null : Number(row[18])) : null,
    revision: Number(row[22] ?? 1), retired };
}

function detailColumns(kind) {
  if (kind === "traffic") return "day, language, path, views, id";
  if (kind === "sessions") return "day, sessions";
  if (kind === "inbound") return "day, landing_path, language, from_surface_id, medium, campaign, sessions, id";
  if (kind === "outbound") return "day, path, language, to_surface_id, clicks, id";
  if (kind === "email") return "day, observed_at, opens, unique_opens, verified_clicks, unique_verified_clicks";
  if (kind === "verified-signups" || kind === "signups") return "day, language, value, observed_count, coverage";
  if (FACT_KINDS.has(kind)) return "day, payload, fact_key";
  return "id, subject_key, metric, publication_id, recording_id, book_id, course_id, language, basis, original_value, unit, period_start, period_end, as_of, observed_at, provenance, coverage, correction_set, corrected_value, correction_provenance, correction_by, correction_at, revision, retired_at";
}

function detailOrder(kind) {
  if (kind === "traffic") return "day, language, path NULLS FIRST, report_id, id";
  if (kind === "sessions") return "day, report_id";
  if (kind === "inbound") return "day, language, landing_path NULLS FIRST, from_surface_id NULLS FIRST, medium NULLS FIRST, campaign NULLS FIRST, report_id, id";
  if (kind === "outbound") return "day, language, path NULLS FIRST, to_surface_id NULLS FIRST, report_id, id";
  if (kind === "email") return "day, report_id";
  if (kind === "verified-signups" || kind === "signups") return "day, language, report_id";
  if (FACT_KINDS.has(kind)) return "day, fact_key, report_id";
  return "observed_at, id";
}

function reportVersion(reports) {
  return reports.map((report) => [report.id, report.scopeId, report.sliceKey, report.revision]).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
}

function positionParameters(kind, position, params) {
  if (!position) return "";
  if (OBSERVATION_KINDS.has(kind)) {
    if (typeof position.observedAt !== "string" || typeof position.id !== "string") throw error("invalid_cursor");
    params.push(parameter("last_observed", position.observedAt), parameter("last_id", position.id));
    return " AND (observed_at, id) > (CAST(:last_observed AS timestamptz), :last_id)";
  }
  if (typeof position.day !== "string" || !isDate(position.day) || typeof position.reportId !== "string") throw error("invalid_cursor");
  params.push(parameter("last_day", position.day), parameter("last_report", position.reportId));
  if (kind === "sessions" || kind === "email") return " AND (day, report_id) > (CAST(:last_day AS date), :last_report)";
  if (FACT_KINDS.has(kind)) {
    if (typeof position.factKey !== "string") throw error("invalid_cursor");
    params.push(parameter("last_fact_key", position.factKey));
    return " AND (day, fact_key, report_id) > (CAST(:last_day AS date), :last_fact_key, :last_report)";
  }
  if (kind === "verified-signups" || kind === "signups") {
    if (typeof position.language !== "string") throw error("invalid_cursor");
    params.push(parameter("last_language", position.language));
    return " AND (day, language, report_id) > (CAST(:last_day AS date), :last_language, :last_report)";
  }
  if (typeof position.language !== "string" || (position.path !== null && typeof position.path !== "string")) throw error("invalid_cursor");
  if (kind === "traffic") {
    params.push(parameter("last_language", position.language), parameter("last_path", position.path), parameter("last_row", position.rowId));
    return " AND (day, language, (path IS NOT NULL), COALESCE(path, ''), report_id, id) > (CAST(:last_day AS date), :last_language, (CAST(:last_path AS text) IS NOT NULL), COALESCE(CAST(:last_path AS text), ''), :last_report, :last_row)";
  }
  if (kind === "outbound") {
    params.push(parameter("last_language", position.language), parameter("last_path", position.path), parameter("last_destination", position.destinationId), parameter("last_row", position.rowId));
    return " AND (day, language, (path IS NOT NULL), COALESCE(path, ''), (to_surface_id IS NOT NULL), COALESCE(to_surface_id, ''), report_id, id) > (CAST(:last_day AS date), :last_language, (CAST(:last_path AS text) IS NOT NULL), COALESCE(CAST(:last_path AS text), ''), (CAST(:last_destination AS text) IS NOT NULL), COALESCE(CAST(:last_destination AS text), ''), :last_report, :last_row)";
  }
  params.push(parameter("last_language", position.language), parameter("last_path", position.path), parameter("last_source", position.sourceId), parameter("last_medium", position.medium), parameter("last_campaign", position.campaign), parameter("last_row", position.rowId));
  return " AND (day, language, (landing_path IS NOT NULL), COALESCE(landing_path, ''), (from_surface_id IS NOT NULL), COALESCE(from_surface_id, ''), (medium IS NOT NULL), COALESCE(medium, ''), (campaign IS NOT NULL), COALESCE(campaign, ''), report_id, id) > (CAST(:last_day AS date), :last_language, (CAST(:last_path AS text) IS NOT NULL), COALESCE(CAST(:last_path AS text), ''), (CAST(:last_source AS text) IS NOT NULL), COALESCE(CAST(:last_source AS text), ''), (CAST(:last_medium AS text) IS NOT NULL), COALESCE(CAST(:last_medium AS text), ''), (CAST(:last_campaign AS text) IS NOT NULL), COALESCE(CAST(:last_campaign AS text), ''), :last_report, :last_row)";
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
        if (!DAILY_KINDS.has(group.reportName)) continue;
        item.total = measuredTotal(group, range, language, item.total, !item.daily.size);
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

  async function inventory(transactionId, kind, language) {
    const refs = await loadReferences(transactionId);
    const rows = [];
    for (const [key, item] of refs) {
      if (!key.startsWith(kind + "\u0000") || language !== "all" && language !== item.language) continue;
      const talks = (item.talkIds ?? [item.talkId]).map(id => refs.get("talks\u0000" + id)?.title).filter(Boolean);
      rows.push({ id: item.id, title: item.title ?? talks.join(", "), status: item.status ?? item.scope,
        kind: item.kind, language: item.language, date: item.delivery?.earliest, endDate: item.delivery?.latest,
        recordingId: item.videoId, deliveryId: kind === "deliveries" ? item.id : undefined,
        deliveryIds: item.deliveryIds, basis: "catalog" });
    }
    return rows;
  }

  async function loadReports(transactionId, range) {
    const rows = await execute(transactionId, `
      SELECT r.id, r.scope_id, r.slice_key, r.revision, r.observed_at, r.collected_at,
             r.period_start, r.period_end, r.status, r.basis, r.qualifications, r.metadata,
             s.surface_id, s.provider, s.report_kind, s.definition_version, s.time_zone, s.selector
        FROM ${table("report")} r JOIN ${table("report_scope")} s ON s.id = r.scope_id
       WHERE (r.period_end > CAST(:start_day AS date) AND r.period_start < CAST(:end_exclusive AS date)
          OR s.report_kind IN ('observation', 'robot-product', 'visitors'))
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

  function groups(reports, settings = null) {
    return groupReports(reports, settings);
  }

  async function aggregateGroup(transactionId, group, range, language = "all") {
    const kind = group.reportName;
    if (OBSERVATION_KINDS.has(kind)) return null;
    const params = [parameter("start_day", range.start), parameter("end_exclusive", nextDay(range.end))];
    const ids = reportIds(group.reports, params);
    const lang = languagePredicate(kind, language, params, group);
    const dates = reportDatePredicate(kind);
    const tableName = table(TABLES[kind]);
    const metricExpression = kind === "traffic" ? "views" : ["sessions", "inbound"].includes(kind) ? "sessions" : kind === "outbound" ? "clicks" : kind === "email" ? "verified_clicks" : kind === "verified-signups" || kind === "signups" ? "value" : kind === "postStats" ? "NULLIF(payload->>'webViews', '')::numeric" : kind === "emailActivity" ? "NULLIF(payload->>'verifiedClicks', '')::numeric" : kind === "subscriptionSignups" ? "NULLIF(payload->>'newSubscriptions', '')::numeric" : kind === "subscriptionStock" ? "NULLIF(payload->>'activeSubscriptions', '')::numeric" : kind === "counterSnapshot" ? "NULLIF(payload->>'views', '')::numeric" : "CASE WHEN correction_set THEN corrected_value ELSE original_value END";
    let sql;
    if (kind === "subscriptionStock") sql = `SELECT ${metricExpression} FROM ${tableName} WHERE report_id IN (${ids}) AND ${dates}${lang} ORDER BY day DESC, fact_key DESC LIMIT 1`;
    else if (kind === "counterSnapshot") sql = `SELECT SUM(value) FROM (SELECT DISTINCT ON (payload->>'contentId') ${metricExpression} AS value FROM ${tableName} WHERE report_id IN (${ids}) AND ${dates}${lang} ORDER BY payload->>'contentId', day DESC, fact_key DESC) latest_content`;
    else sql = `SELECT SUM(${metricExpression}) FROM ${tableName} WHERE report_id IN (${ids}) AND ${dates}${lang}`;
    const result = await execute(transactionId, sql, params);
    return result[0]?.[0] == null ? null : Number(result[0][0]);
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
      const row = { date, coverage: {} };
      for (const [field, map] of [["views", values.get("traffic")], ["sessions", values.get("sessions")], ["inbound", values.get("inbound")], ["clicks", values.get("outbound")]]) {
        const kind = field === "views" ? "traffic" : field === "clicks" ? "outbound" : field;
        row.coverage[field] = kind === "sessions" && language !== "all"
          ? "unknown" : coverage.get(kind).get(date) ?? "unknown";
        const knownZero = row.coverage[field] === "complete" && language === "all";
        row[field] = map.has(date) ? map.get(date) : knownZero ? 0 : null;
      }
      return row;
    });
  }

  function metric(group, total, range, language, aggregate = null) {
    const kind = group.reportName;
    return { label: kind, value: total, unit: kind === "emailActivity" ? "clicks" : reportUnit(kind), coverage: groupCoverage(group, range),
      language: kind === "sessions" ? null : language, basis: "observed", sourceId: group.sourceId, report: kind,
      start: range.start, end: range.end, timeZone: group.reports[0]?.timeZone, observedAt: latestObserved(group.reports),
      ...(aggregate?.breakdown ? { breakdown: aggregate.breakdown } : {}), ...(mergedQualifications(group.reports) ? { qualifications: mergedQualifications(group.reports) } : {}) };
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

  async function detail(transactionId, { group, range, language = "all", position = null, total: expectedTotal, totalRows: expectedTotalRows, version: expectedVersion }) {
    const kind = group.reportName;
    const params = [parameter("start_day", range.start), parameter("end_exclusive", nextDay(range.end))];
    const ids = reportIds(group.reports, params);
    const lang = languagePredicate(kind, language, params, group);
    const dateWhere = reportDatePredicate(kind);
    const count = expectedTotalRows === undefined
      ? await execute(transactionId, `SELECT count(*) FROM ${table(TABLES[kind])} WHERE report_id IN (${ids}) AND ${dateWhere}${lang}`, params)
      : [[expectedTotalRows]];
    const positionClause = positionParameters(kind, position, params);
    const rows = await execute(transactionId, `SELECT ${detailColumns(kind)}, report_id FROM ${table(TABLES[kind])} WHERE report_id IN (${ids}) AND ${dateWhere}${lang}${positionClause} ORDER BY ${detailOrder(kind)} LIMIT ${Math.max(1, Math.floor(pageSize) + 1)}`, params);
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
    // The range can be partial even when a particular day is complete.
    // Use the same dated segments as the series, scoped to the row's report.
    const daysByReport = new Map();
    const exposed = rows.map((row) => {
      if (kind === "verified-signups" || kind === "signups") {
        const copy = [...row];
        copy[5] = intervalByKey.get(`${row.at(-1)}\u0000${String(row[0]).slice(0, 10)}`) ?? [];
        return canonicalRow(kind, copy, group);
      }
      const item = canonicalRow(kind, row, group);
      if (item.periodStart && item.periodEnd) item.endDate = inclusiveEnd(item.periodEnd);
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
        row.title = titles.get(row.publicationId) ?? ref("books", row.bookId)?.title ??
          ref("courses", row.courseId)?.title ?? ref("talks", talk)?.title;
      }
    }
    let pageRows = exposed.slice(0, pageSize);
    while (pageRows.length > 1 && Buffer.byteLength(JSON.stringify(pageRows), "utf8") > pageBytes) pageRows = pageRows.slice(0, -1);
    const last = pageRows.at(-1);
    const rawLast = rows[pageRows.length - 1];
    const nextPosition = OBSERVATION_KINDS.has(kind)
      ? { observedAt: rawLast?.[14], id: rawLast?.[0] }
      : kind === "sessions" || kind === "email"
        ? { day: last?.date, reportId: rawLast?.at(-1) }
        : kind === "verified-signups" || kind === "signups"
          ? { day: last?.date, language: last?.language, reportId: rawLast?.at(-1) }
          : FACT_KINDS.has(kind)
            ? { day: last?.date, factKey: rawLast?.[2], reportId: rawLast?.at(-1) }
            : kind === "inbound"
              ? { day: last?.date, language: last?.language, path: last?.path, sourceId: rawLast?.[3], medium: rawLast?.[4], campaign: rawLast?.[5], reportId: rawLast?.at(-1), rowId: rawLast?.at(-2) }
              : { day: last?.date, language: last?.language, path: last?.path, destinationId: rawLast?.[3], reportId: rawLast?.at(-1), rowId: rawLast?.at(-2) };
    const total = expectedTotal === undefined
      ? measuredTotal(group, range, language, await aggregateGroup(transactionId, group, range, language), Number(count[0]?.[0]) === 0)
      : expectedTotal;
    const version = expectedVersion ?? digest({ range, language, source: group.sourceId, report: kind, refs: reportVersion(group.reports) });
    const totalRows = Number(count[0]?.[0] ?? 0);
    const nextCursor = rows.length > pageRows.length && last ? { v: 1, source: group.sourceId, report: kind, range: { ...range, language }, refsDigest: digest(reportVersion(group.reports)), position: nextPosition, total, totalRows, version } : null;
    const qualifications = mergedQualifications(group.reports);
    const partialDays = [...new Set(group.reports.flatMap((report) => [
      ...qualificationsPartialDays(report.qualifications),
      ...reportCoverage(report).filter((segment) => segment.status === "partial").flatMap((segment) => eachDay(segment.start, addDays(segment.end, -1)))
    ]))].filter(isDate).sort();
    return { status: groupCoverage(group, range), coverage: groupCoverage(group, range), total, measuredZero: total === 0 && totalRows === 0, unit: reportUnit(kind), startDate: range.start, endDate: range.end,
      observedAt: latestObserved(group.reports), timeZone: group.reports[0]?.timeZone, rows: pageRows,
      ...(qualifications ? { qualifications } : {}), ...(partialDays.length ? { partialDays } : {}),
      receipts: group.reports.map((report) => ({ status: report.periodStart && report.periodEnd ? coverageStatus(reportCoverage(report), report.periodStart, inclusiveEnd(report.periodEnd), report.status) : report.status,
        startDate: report.periodStart, endDate: inclusiveEnd(report.periodEnd), ...(report.observedAt ? { observedAt: report.observedAt } : {}), ...(report.timeZone ? { timeZone: report.timeZone } : {}) })),
      page: { totalRows, nextCursor, version } };
  }

  function growth(values) {
    const result = {};
    for (const field of ["views", "sessions", "inbound", "clicks"]) {
      const finite = values.filter((row) => typeof row[field] === "number");
      const first = finite[0]?.[field] ?? null;
      const last = finite.at(-1)?.[field] ?? null;
      result[field] = { first, last, change: first === null || last === null ? null : last - first,
        rate: first && first !== 0 && last !== null ? (last - first) / first : null,
        unit: field === "clicks" ? "clicks" : field === "views" ? "views" : "sessions" };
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

export { CALCULATION_VERSION, DAILY_KINDS, FACT_KINDS, REPORT_KINDS, TABLES, coverageDays, coverageStatus, groupCoverage, groupReports, reportUnit };
