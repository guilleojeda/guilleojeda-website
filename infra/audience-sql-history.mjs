import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

// Candidate read path for phase 3.  The production API continues to use the
// S3 history until the authority cutover.  Keeping this adapter independent
// makes it possible to exercise the SQL reader against a disposable database
// with the same event contract as the private API.

// Measurement tables live beside the phase-2 catalog tables.  The approved
// design calls this the schema used by the catalog, so a candidate database
// has one transaction/revision authority rather than a second schema state.
const DEFAULT_SCHEMA = "audience_catalog";
const DEFAULT_PAGE_SIZE = 200;
const DEFAULT_PAGE_BYTES = 48 * 1024;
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
const REPORT_KINDS = ["traffic", "sessions", "inbound", "outbound", "email", "verified-signups", "signups",
  "postStats", "emailActivity", "subscriptionSignups", "subscriptionStock", "counterSnapshot", "robot-product", "observation"];
const DAILY_FACT_KINDS = new Set(["postStats", "emailActivity", "subscriptionSignups", "subscriptionStock", "counterSnapshot"]);
const FACT_FIELDS = {
  postStats: "webViews", emailActivity: "verifiedClicks", subscriptionSignups: "newSubscriptions",
  subscriptionStock: "activeSubscriptions", counterSnapshot: "views"
};
// A cursor is a continuation token, not an authorization token.  A process
// local key prevents callers from re-encoding a valid revision with an
// arbitrary keyset position; a restart intentionally makes old cursors stale.
const CURSOR_SECRET = randomBytes(32);

function failure(code, message = code) {
  const error = new Error(message);
  error.code = code;
  return error;
}
function isObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
function isDate(value) {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/u.test(value) &&
    !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) && new Date(Date.parse(`${value}T00:00:00Z`)).toISOString().slice(0, 10) === value;
}
function addDays(value, days) {
  return new Date(Date.parse(`${value}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);
}

function normalizeInstant(value) {
  if (value === null || value === undefined) return null;
  const raw = String(value);
  const withoutZone = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2}(?:\.\d+)?)$/u.exec(raw);
  const parsed = new Date(withoutZone ? `${withoutZone[1]}T${withoutZone[2]}Z` : raw);
  return Number.isNaN(parsed.getTime()) ? raw : parsed.toISOString();
}

function daysBetween(start, end) {
  const result = [];
  for (let day = start; day <= end; day = addDays(day, 1)) result.push(day);
  return result;
}

function awsValue(value) {
  if (value === null || value === undefined) return { isNull: true };
  if (typeof value === "boolean") return { booleanValue: value };
  if (typeof value === "number" && Number.isSafeInteger(value)) return { longValue: value };
  if (typeof value === "number") return { doubleValue: value };
  return { stringValue: String(value) };
}

function parameter(name, value) {
  return { name, value: awsValue(value) };
}

function cell(value) {
  if (!value || value.isNull) return null;
  if (value.stringValue !== undefined) return value.stringValue;
  if (value.longValue !== undefined) return Number(value.longValue);
  if (value.doubleValue !== undefined) return Number(value.doubleValue);
  if (value.booleanValue !== undefined) return value.booleanValue;
  return value.blobValue ?? null;
}

function rows(result) {
  return (result?.records ?? []).map((record) => record.map(cell));
}

function parseJson(value, fallback = null) {
  if (value === null || value === undefined) return fallback;
  if (typeof value === "object") return value;
  try { return JSON.parse(value); } catch { return fallback; }
}

function hasQualifications(value) {
  return Array.isArray(value) ? value.length > 0 : isObject(value) && Object.keys(value).length > 0;
}

function mergeQualificationValue(left, right) {
  if (left === undefined) return right;
  if (Array.isArray(left) && Array.isArray(right)) {
    const result = [];
    for (const item of [...left, ...right]) {
      if (!result.some((existing) => stable(existing) === stable(item))) result.push(item);
    }
    return result;
  }
  if (isObject(left) && isObject(right)) {
    const result = { ...left };
    for (const [key, value] of Object.entries(right)) result[key] = mergeQualificationValue(result[key], value);
    return result;
  }
  if (stable(left) === stable(right)) return left;
  return [left, right];
}

function mergedQualifications(refs) {
  const values = refs.map((ref) => ref.qualifications).filter(hasQualifications);
  if (!values.length) return null;
  if (values.every(Array.isArray)) {
    return values.reduce((result, value) => mergeQualificationValue(result, value), []);
  }
  return values.reduce((result, value) => mergeQualificationValue(result,
    Array.isArray(value) ? { provider: value } : value), {});
}

function qualificationPartialDays(value) {
  if (!isObject(value) || !Array.isArray(value.partialDays)) return [];
  return value.partialDays.filter(isDate);
}

function quoteIdentifier(value) {
  if (typeof value !== "string" || !/^[a-z_][a-z0-9_]*$/u.test(value)) throw failure("invalid_schema");
  return `"${value}"`;
}

function parseQuery(event, now) {
  const query = event?.queryStringParameters ?? {};
  const raw = new URLSearchParams(event?.rawQueryString ?? "");
  const allowed = new Set(["start", "end", "language", "history"]);
  if (!isObject(query) || Object.keys(query).some((key) => !allowed.has(key)) ||
      [...raw.keys()].some((key) => raw.getAll(key).length !== 1 || !allowed.has(key))) return null;
  const language = query.language ?? "all";
  if (!["all", "en", "es"].includes(language)) return null;
  const hasBounds = Object.hasOwn(query, "start") || Object.hasOwn(query, "end");
  if (!hasBounds && query.history !== undefined) return null;
  let start = query.start;
  let end = query.end;
  if (!hasBounds) {
    const current = now instanceof Date ? now : new Date(now);
    if (Number.isNaN(current.getTime())) return null;
    end = new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Argentina/Cordoba" }).format(current);
    end = addDays(end, -3);
    start = addDays(end, -29);
  }
  if (!isDate(start) || !isDate(end) || start > end) return null;
  const monthSpan = (Number(end.slice(0, 4)) - Number(start.slice(0, 4))) * 12 +
    Number(end.slice(5, 7)) - Number(start.slice(5, 7)) + 1;
  if (monthSpan > 12) return null;
  if (query.history === undefined) return { start, end, language };
  if (typeof query.history !== "string" || !query.history) return null;
  return { start, end, language, history: query.history };
}

function encodeCursor(cursor) {
  const payload = Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url");
  const signature = createHmac("sha256", CURSOR_SECRET).update(payload).digest("base64url");
  return `${payload}.${signature}`;
}

function decodeCursor(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{20,4096}\.[A-Za-z0-9_-]{20,128}$/u.test(value)) return null;
  try {
    const [payload, encodedSignature] = value.split(".");
    const expected = createHmac("sha256", CURSOR_SECRET).update(payload).digest();
    const supplied = Buffer.from(encodedSignature, "base64url");
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) return null;
    const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (!isObject(parsed) || parsed.v !== 1 || typeof parsed.source !== "string" ||
        typeof parsed.report !== "string" || !isObject(parsed.range) || !isObject(parsed.position) ||
        typeof parsed.version !== "string" || !/^[a-f0-9]{64}$/u.test(parsed.version)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function stable(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stable(value[key])}`).join(",")}}`;
}

function digest(value) {
  return createHash("sha256").update(stable(value)).digest("hex");
}

function statusFromCoverage(coverage, start, end, reportStatus) {
  const endExclusive = addDays(end, 1);
  const byDay = new Map();
  for (const item of coverage) {
    const from = item.start < start ? start : item.start;
    const toExclusive = item.end < endExclusive ? item.end : endExclusive;
    if (from >= toExclusive) continue;
    for (let day = from; day < toExclusive; day = addDays(day, 1)) byDay.set(day, item.status);
  }
  const selected = daysBetween(start, end);
  if (!selected.length || !selected.some((day) => byDay.has(day))) return "unknown";
  if (selected.some((day) => !byDay.has(day) || !["complete"].includes(byDay.get(day)))) {
    return selected.some((day) => ["complete", "partial"].includes(byDay.get(day))) ? "partial" : "unknown";
  }
  return reportStatus === "unknown" ? "unknown" : "complete";
}

function coverageByDay(coverage, start, end) {
  const endExclusive = addDays(end, 1);
  const byDay = new Map();
  for (const item of coverage) {
    const from = item.start < start ? start : item.start;
    const toExclusive = item.end < endExclusive ? item.end : endExclusive;
    if (from >= toExclusive) continue;
    for (let day = from; day < toExclusive; day = addDays(day, 1)) byDay.set(day, item.status);
  }
  return byDay;
}

function rowLanguageWhere(column, language, parameters) {
  if (language === "all") return { sql: "", parameters };
  parameters.push(parameter("language", language));
  return { sql: ` AND ${column} = :language`, parameters };
}

function reportRefKey(ref) {
  return `${ref.id}:${ref.revision}`;
}

function reportVersion(refs) {
  return refs.map((ref) => [ref.id, ref.scopeId, ref.sliceKey, ref.revision]).sort((a, b) =>
    JSON.stringify(a).localeCompare(JSON.stringify(b)));
}

function publicValue(value) {
  if (!isObject(value)) return null;
  if (isObject(value.output)) return value.output;
  if (isObject(value.public)) return value.public;
  if (isObject(value.value) && isObject(value.value.groups)) return value.value;
  return value;
}

function publicComparison(published, confirmed) {
  const served = publicValue(published);
  const candidate = publicValue(confirmed);
  const comparison = {
    status: served && candidate ? stable(served) === stable(candidate) ? "up-to-date" : "pending" : "unverified",
    currentAt: confirmed?.updatedAt ?? confirmed?.committedAt,
    publishedAt: published?.publishedAt ?? published?.modifiedAt,
    etag: published?.etag
  };
  const confirmedReach = candidate?.groups?.contentReach;
  if (confirmedReach) comparison.confirmedReach = confirmedReach;
  return comparison;
}

function publicSummaryValue(published) {
  const value = publicValue(published);
  if (!value?.groups) return undefined;
  return {
    ...value,
    ...(published?.publishedAt && !value.publishedAt ? { publishedAt: published.publishedAt } : {}),
    ...(published?.etag && !value.etag ? { etag: published.etag } : {})
  };
}

function reportUnit(reportName) {
  if (["traffic", "postStats", "counterSnapshot"].includes(reportName)) return "views";
  if (["outbound"].includes(reportName)) return "clicks";
  if (reportName === "emailActivity") return "events";
  if (reportName === "email") return "email-events";
  if (reportName === "verified-signups") return "verified-signups";
  if (["signups", "subscriptionSignups"].includes(reportName)) return "subscriptions";
  if (reportName === "subscriptionStock") return "subscriptions";
  if (["robot-product", "observation"].includes(reportName)) return "mixed";
  return "sessions";
}
export function createAudienceHistoryHandler({
  dataApi,
  readPublished = async () => null,
  // Optional same-transaction public projection.  The callback receives
  // {dataApi, transactionId, range, state, reports, sources} and returns the
  // candidate public object (or {output, ...metadata}).
  readConfirmed,
  now = () => new Date(),
  schema = process.env.AUDIENCE_MEASUREMENT_SCHEMA ?? DEFAULT_SCHEMA,
  pageSize = DEFAULT_PAGE_SIZE,
  pageBytes = DEFAULT_PAGE_BYTES
} = {}) {
  if (typeof dataApi !== "function") throw failure("invalid_data_api", "dataApi is required");
  const ns = quoteIdentifier(schema);
  const table = (name) => `${ns}."${name}"`;

  async function beginRead() {
    const result = await dataApi("BeginTransaction", {});
    if (!result?.transactionId) throw failure("transaction_failed", "Missing read transaction ID");
    const transactionId = result.transactionId;
    try {
      await dataApi("ExecuteStatement", {
        transactionId,
        sql: "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY",
        parameters: []
      });
      return transactionId;
    } catch (error) {
      try { await dataApi("RollbackTransaction", { transactionId }); } catch { /* preserve original */ }
      throw error;
    }
  }

  async function read(transactionId, sql, values = []) {
    const response = await dataApi("ExecuteStatement", {
      transactionId,
      sql,
      parameters: values,
      includeResultMetadata: false
    });
    return rows(response);
  }

  async function withRead(fn) {
    const transactionId = await beginRead();
    try {
      const result = await fn(transactionId);
      await dataApi("CommitTransaction", { transactionId });
      return result;
    } catch (error) {
      try { await dataApi("RollbackTransaction", { transactionId }); } catch { /* preserve original */ }
      throw error;
    }
  }

  async function loadState(transactionId) {
    const result = await read(transactionId,
      `SELECT config_revision, data_revision FROM ${table("catalog_state")} WHERE singleton = true`);
    if (!result[0]) throw failure("not_migrated", "Catalog state is unavailable");
    return { configRevision: result[0][0], dataRevision: Number(result[0][1] ?? 0) };
  }

  async function loadSources(transactionId) {
    const result = await read(transactionId,
      `SELECT source_id, language, selector FROM ${table("source_config")} WHERE active = true ORDER BY ordinal, source_id`);
    return result.map((row) => ({ id: row[0], language: row[1], selector: parseJson(row[2], {}) }));
  }

  async function loadMeasurementSettings(transactionId) {
    const result = await read(transactionId,
      `SELECT payload FROM ${table("config_reference")} WHERE active = true AND kind = 'measurement' AND reference_id = 'settings' ORDER BY ordinal DESC LIMIT 1`);
    return parseJson(result[0]?.[0], null);
  }

  function activeSelectorInfo(settings, sourceId, reportName) {
    if (!isObject(settings)) return { found: false, enabled: false, candidates: [] };
    const info = { found: false, enabled: false, candidates: [] };
    const roots = [settings, settings.configuration, settings.selectors, settings.configuration?.selectors].filter(isObject);
    const candidateKeys = new Set(["propertyId", "publicationId", "hostname", "authorName", "recordedSince", "timeZone"]);
    const addCandidate = (value) => {
      if (value === true) { info.enabled = true; return; }
      if (value === false || value === null || value === undefined) return;
      if (!isObject(value)) return;
      info.enabled = true;
      if ([...candidateKeys].some((key) => value[key] !== undefined)) info.candidates.push(value);
    };
    const isGa4 = ["traffic", "sessions", "inbound", "outbound"].includes(reportName);
    const isBeehiiv = ["postStats", "emailActivity", "subscriptionSignups", "subscriptionStock"].includes(reportName);
    const historyKeys = isGa4 ? ["ga4"] : reportName === "verified-signups" ? ["signups"]
      : isBeehiiv ? ["beehiiv"] : reportName === "counterSnapshot" ? ["hashnode", "product"]
        : reportName === "robot-product" ? ["product"] : [];
    const addHistory = (value) => {
      info.found = true;
      if (!isObject(value)) return;
      for (const key of historyKeys) if (value[key] !== undefined) addCandidate(value[key]);
    };
    for (const root of roots) {
      const history = root.audienceHistory?.[sourceId];
      if (history !== undefined) addHistory(history);
      const directSelections = isGa4 ? ["analytics", "directoryAnalytics", "personalAnalytics"] : isBeehiiv ? ["newsletter"] : [];
      for (const key of directSelections) {
        const selected = root[key];
        if (!isObject(selected) ||
            (selected.id !== sourceId && !(key === "personalAnalytics" && sourceId === "personal-site"))) continue;
        info.found = true;
        addCandidate(selected);
      }
      if (isBeehiiv && root.newsletterEngagements !== undefined && root.newsletter?.id === sourceId) {
        info.found = true;
        addCandidate(root.newsletterEngagements);
      }
    }
    return info;
  }

  function selectorMatchesActive(candidate, selector, report) {
    if (!isObject(candidate) || !isObject(selector)) return false;
    if (report.provider === "ga4" && ["traffic", "sessions", "inbound", "outbound"].includes(report.reportKind)) {
      const ga4 = (value) => ({
        propertyId: value.propertyId,
        hostname: value.hostname,
        timeZone: value.timeZone,
        recordedSince: value.historyRecordedSince ?? value.recordedSince,
        ...(report.surfaceId === "personal-site" && value.activationDate !== undefined ? { activationDate: value.activationDate } : {}),
        ...(report.surfaceId === "personal-site" && value.historical !== undefined ? { historical: value.historical } : {})
      });
      return stable(ga4(candidate)) === stable(ga4(selector));
    }
    // The active selector may retain a backfill boundary or provider fields
    // that are deliberately absent from the normalized report scope. Every
    // semantic scope field still has to agree with active configuration.
    return Object.entries(selector).every(([key, value]) =>
      key === "backfillSince" && !Object.hasOwn(candidate, key)
        ? true
        : stable(candidate[key]) === stable(value));
  }

  function reportMatchesActiveSelector(report, settings) {
    const info = activeSelectorInfo(settings, report.surfaceId, report.reportKind);
    // source_config describes article discovery, not measurement scope. Owner
    // and catalog observations likewise have no measurement selector. Every
    // other report is admitted only when the active measurement config names
    // its family and a compatible selector.
    if (isObject(settings) && !info.found) return report.reportKind === "observation";
    if (!info.found) return true;
    if (!info.enabled) return false;
    return !info.candidates.length || info.candidates.some((candidate) => selectorMatchesActive(candidate, report.selector, report));
  }

  async function loadReports(transactionId, range) {
    const result = await read(transactionId, `
      SELECT r.id, r.scope_id, r.slice_key, r.revision, r.observed_at, r.collected_at,
             r.period_start, r.period_end, r.status, r.basis, r.qualifications,
             s.surface_id, s.provider, s.report_kind, s.definition_version, s.time_zone,
             s.selector
      FROM ${table("report")} r
      JOIN ${table("report_scope")} s ON s.id = r.scope_id
      WHERE r.period_end > CAST(:start_day AS date)
        AND r.period_start < CAST(:end_exclusive AS date)
      ORDER BY s.surface_id, s.report_kind, r.period_start, r.slice_key, r.id`, [
      parameter("start_day", range.start), parameter("end_exclusive", addDays(range.end, 1))
    ]);
    const reportIds = result.map((row) => row[0]);
    const coverage = reportIds.length ? await read(transactionId, `
      SELECT c.report_id, c.start_day, c.end_day, c.status, c.reason
      FROM ${table("report_coverage")} c
      WHERE c.report_id IN (${reportIds.map((_, index) => `:report_${index}`).join(", ")})
        AND c.end_day > CAST(:start_day AS date)
        AND c.start_day < CAST(:end_exclusive AS date)
      ORDER BY c.report_id, c.start_day`, [
      ...reportIds.map((id, index) => parameter(`report_${index}`, id)),
      parameter("start_day", range.start), parameter("end_exclusive", addDays(range.end, 1))
    ]) : [];
    const coverageByReport = new Map();
    for (const row of coverage) {
      const list = coverageByReport.get(row[0]) ?? [];
      list.push({ start: String(row[1]).slice(0, 10), end: String(row[2]).slice(0, 10), status: row[3], reason: row[4] });
      coverageByReport.set(row[0], list);
    }
    return result.map((row) => ({
      id: row[0], scopeId: row[1], sliceKey: row[2], revision: Number(row[3] ?? 0),
      observedAt: normalizeInstant(row[4]), collectedAt: normalizeInstant(row[5]), periodStart: String(row[6]).slice(0, 10), periodEnd: String(row[7]).slice(0, 10),
      status: row[8], basis: row[9], qualifications: parseJson(row[10], row[10]), surfaceId: row[11],
      provider: row[12], reportKind: row[13], definitionVersion: Number(row[14] ?? 1), timeZone: row[15],
      selector: parseJson(row[16], {}), coverage: coverageByReport.get(row[0]) ?? []
    }));
  }

  function groupedReports(reports, sources = null, settings = null) {
    const groups = new Map();
    for (const report of reports) {
      // The first SQL candidate exposes the four daily graph families.  Other
      // report kinds remain stored and are owned by the measurement projector;
      // they must not make a private history read fail just because this
      // bounded graph reader does not page their different grain yet.
      if (!REPORT_KINDS.includes(report.reportKind)) continue;
      if (!reportMatchesActiveSelector(report, settings)) continue;
      const key = `${report.surfaceId}\u0000${report.reportKind}`;
      const group = groups.get(key) ?? { sourceId: report.surfaceId, reportName: report.reportKind, refs: [] };
      group.refs.push(report);
      groups.set(key, group);
    }
    return [...groups.values()];
  }

  function reportTable(reportName) {
    if (!REPORT_KINDS.includes(reportName)) throw failure("invalid_history_report");
    if (reportName === "traffic") return "daily_traffic";
    if (reportName === "sessions") return "daily_sessions";
    if (reportName === "inbound") return "daily_arrival";
    if (reportName === "outbound") return "daily_click";
    if (reportName === "email") return "daily_email";
    if (reportName === "verified-signups" || reportName === "signups") return "signup_day";
    if (DAILY_FACT_KINDS.has(reportName)) return "daily_fact";
    return "observation";
  }

  function reportColumns(reportName) {
    if (reportName === "traffic") return "day, language, path, views, id";
    if (reportName === "sessions") return "day, sessions";
    if (reportName === "inbound") return "day, language, landing_path, from_surface_id, medium, campaign, sessions, id";
    if (reportName === "outbound") return "day, language, path, to_surface_id, clicks, id";
    if (reportName === "email") return "day, observed_at, opens, unique_opens, verified_clicks, unique_verified_clicks";
    if (reportName === "verified-signups" || reportName === "signups") return "day, language, value, observed_count, coverage";
    if (DAILY_FACT_KINDS.has(reportName)) return "day, payload, fact_key";
    return "id, metric, language, basis, original_value, unit, period_start, period_end, as_of, observed_at, provenance, correction_set, corrected_value, correction_provenance, correction_by, correction_at, coverage, revision, retired_at";
  }

  function detailOrder(reportName) {
    if (reportName === "traffic") return "day, language, path NULLS FIRST, report_id, id";
    if (reportName === "sessions") return "day, report_id";
    if (reportName === "inbound") return "day, language, landing_path NULLS FIRST, from_surface_id NULLS FIRST, medium NULLS FIRST, campaign NULLS FIRST, report_id, id";
    if (reportName === "outbound") return "day, language, path NULLS FIRST, to_surface_id NULLS FIRST, report_id, id";
    if (reportName === "email") return "day, report_id";
    if (reportName === "verified-signups" || reportName === "signups") return "day, language, report_id";
    if (DAILY_FACT_KINDS.has(reportName)) return "day, fact_key, report_id";
    return "observed_at, id";
  }

  function scopeLanguageFor(group) {
    if (!group || !["emailActivity", "subscriptionSignups", "subscriptionStock"].includes(group.reportName)) return null;
    const languages = new Set(group.refs.map((ref) => ref.selector?.language)
      .filter((language) => ["en", "es", "unassigned"].includes(language)));
    return languages.size === 1 ? [...languages][0] : null;
  }

  function rowFrom(reportName, row, group = null) {
    if (reportName === "traffic") return { date: String(row[0]).slice(0, 10), language: row[1], path: row[2], views: row[3] === null ? null : Number(row[3]) };
    if (reportName === "sessions") return { date: String(row[0]).slice(0, 10), sessions: row[1] === null ? null : Number(row[1]) };
    if (reportName === "inbound") return { date: String(row[0]).slice(0, 10), language: row[1], path: row[2], sourceId: row[3], medium: row[4], campaign: row[5], sessions: row[6] === null ? null : Number(row[6]) };
    if (reportName === "outbound") return { date: String(row[0]).slice(0, 10), language: row[1], path: row[2], destinationId: row[3], clicks: row[4] === null ? null : Number(row[4]) };
    if (reportName === "email") return { date: String(row[0]).slice(0, 10), observedAt: normalizeInstant(row[1]), opens: row[2] === null ? null : Number(row[2]), uniqueOpens: row[3] === null ? null : Number(row[3]), verifiedClicks: row[4] === null ? null : Number(row[4]), uniqueVerifiedClicks: row[5] === null ? null : Number(row[5]) };
    if (reportName === "verified-signups" || reportName === "signups") return { date: String(row[0]).slice(0, 10), language: row[1], value: row[2] === null ? null : Number(row[2]), observedCount: row[3] === null ? null : Number(row[3]), coverage: row[4], observedIntervals: Array.isArray(row[6]) ? row[6] : parseJson(row[6], []) };
    if (DAILY_FACT_KINDS.has(reportName)) {
      const payload = parseJson(row[1], {});
      const language = payload.language ?? scopeLanguageFor(group);
      return { date: String(row[0]).slice(0, 10), ...payload, ...(language ? { language } : {}) };
    }
    const corrected = Boolean(row[11]);
    const retired = row[18] !== null && row[18] !== undefined;
    return { id: row[0], metric: row[1], language: row[2], basis: row[3],
      originalValue: row[4] === null ? null : Number(row[4]),
      value: retired ? null : corrected ? row[12] === null ? null : Number(row[12]) : row[4] === null ? null : Number(row[4]),
      unit: row[5], periodStart: row[6], periodEnd: row[7], asOf: normalizeInstant(row[8]), observedAt: normalizeInstant(row[9]),
      provenance: parseJson(row[10], {}), coverage: row[16], correctionSet: corrected,
      correctedValue: corrected ? row[12] === null ? null : Number(row[12]) : null,
      correction: corrected ? { set: true, value: row[12] === null ? null : Number(row[12]), provenance: parseJson(row[13], {}), by: row[14], at: normalizeInstant(row[15]) } : null,
      revision: Number(row[17] ?? 1), retired };
  }

  function rowPosition(reportName, row) {
    if (reportName === "traffic") return { day: row[0], language: row[1], path: row[2], reportId: row[5], rowId: Number(row[4]) };
    if (reportName === "sessions") return { day: row[0], reportId: row[2] };
    if (reportName === "inbound") return { day: row[0], language: row[1], path: row[2], sourceId: row[3], medium: row[4], campaign: row[5], reportId: row[8], rowId: Number(row[7]) };
    if (reportName === "outbound") return { day: row[0], language: row[1], path: row[2], destinationId: row[3], reportId: row[6], rowId: Number(row[5]) };
    if (reportName === "email") return { day: row[0], reportId: row[6] };
    if (reportName === "verified-signups" || reportName === "signups") return { day: row[0], language: row[1], reportId: row[5] };
    if (DAILY_FACT_KINDS.has(reportName)) return { day: row[0], factKey: row[2], reportId: row[3] };
    return { observedAt: row[9], id: row[0] };
  }

  function positionParameters(reportName, position, values) {
    if (!position) return { sql: "", values };
    if (reportName === "observation" || reportName === "robot-product") {
      if (typeof position.observedAt !== "string" || Number.isNaN(Date.parse(position.observedAt)) || typeof position.id !== "string") {
        throw failure("invalid_cursor", "Invalid observation keyset position");
      }
      values.push(parameter("last_observed", position.observedAt), parameter("last_id", position.id));
      return { sql: " AND (observed_at, id) > (CAST(:last_observed AS timestamptz), :last_id)", values };
    }
    if (typeof position.day !== "string" || !isDate(position.day) || typeof position.reportId !== "string") {
      throw failure("invalid_cursor", "Invalid keyset position");
    }
    values.push(parameter("last_day", position.day), parameter("last_report", position.reportId));
    if (reportName === "sessions" || reportName === "email") return {
      sql: " AND (day > CAST(:last_day AS date) OR (day = CAST(:last_day AS date) AND report_id > :last_report))",
      values
    };
    if (DAILY_FACT_KINDS.has(reportName)) {
      values.push(parameter("last_fact_key", position.factKey));
      return { sql: " AND (day, fact_key, report_id) > (CAST(:last_day AS date), :last_fact_key, :last_report)", values };
    }
    if (reportName === "verified-signups" || reportName === "signups") {
      values.push(parameter("last_language", position.language));
      return { sql: " AND (day, language, report_id) > (CAST(:last_day AS date), :last_language, :last_report)", values };
    }
    if (typeof position.language !== "string" || !["en", "es", "unassigned"].includes(position.language) ||
        (position.path !== null && typeof position.path !== "string")) throw failure("invalid_cursor", "Invalid keyset position");
    if (!["traffic", "inbound", "outbound"].includes(reportName)) {
      values.push(parameter("last_language", position.language), parameter("last_path", position.path));
      return { sql: " AND (day, language, COALESCE(path, ''), report_id) > (CAST(:last_day AS date), :last_language, COALESCE(:last_path, ''), :last_report)", values };
    }
    const rowId = position.rowId;
    if (!Number.isSafeInteger(rowId) || rowId < 1) throw failure("invalid_cursor", "Invalid keyset row id");
    const parameters = [parameter("last_language", position.language), parameter("last_path", position.path), parameter("last_row", rowId)];
    if (reportName === "traffic") {
      values.push(...parameters);
      return { sql: " AND (day, language, (path IS NOT NULL), COALESCE(path, ''), report_id, id) > (CAST(:last_day AS date), :last_language, (CAST(:last_path AS text) IS NOT NULL), COALESCE(CAST(:last_path AS text), ''), :last_report, :last_row)", values };
    }
    if (reportName === "outbound") {
      if (position.destinationId !== null && typeof position.destinationId !== "string") throw failure("invalid_cursor", "Invalid cursor destination");
      values.push(...parameters, parameter("last_destination", position.destinationId));
      return { sql: " AND (day, language, (path IS NOT NULL), COALESCE(path, ''), (to_surface_id IS NOT NULL), COALESCE(to_surface_id, ''), report_id, id) > (CAST(:last_day AS date), :last_language, (CAST(:last_path AS text) IS NOT NULL), COALESCE(CAST(:last_path AS text), ''), (CAST(:last_destination AS text) IS NOT NULL), COALESCE(CAST(:last_destination AS text), ''), :last_report, :last_row)", values };
    }
    for (const [name, value] of [["source", position.sourceId], ["medium", position.medium], ["campaign", position.campaign]]) {
      if (value !== null && typeof value !== "string") throw failure("invalid_cursor", `Invalid cursor ${name}`);
      parameters.push(parameter(`last_${name}`, value));
    }
    values.push(...parameters);
    return { sql: " AND (day, language, (landing_path IS NOT NULL), COALESCE(landing_path, ''), (from_surface_id IS NOT NULL), COALESCE(from_surface_id, ''), (medium IS NOT NULL), COALESCE(medium, ''), (campaign IS NOT NULL), COALESCE(campaign, ''), report_id, id) > (CAST(:last_day AS date), :last_language, (CAST(:last_path AS text) IS NOT NULL), COALESCE(CAST(:last_path AS text), ''), (CAST(:last_source AS text) IS NOT NULL), COALESCE(CAST(:last_source AS text), ''), (CAST(:last_medium AS text) IS NOT NULL), COALESCE(CAST(:last_medium AS text), ''), (CAST(:last_campaign AS text) IS NOT NULL), COALESCE(CAST(:last_campaign AS text), ''), :last_report, :last_row)", values };
  }

  function languageWhere(reportName, language, parameters, group = null) {
    if (language === "all" || ["sessions", "email", "observation", "robot-product"].includes(reportName)) return "";
    if (reportName === "verified-signups" || reportName === "signups") {
      parameters.push(parameter("language", language));
      return " AND language = :language";
    }
    if (DAILY_FACT_KINDS.has(reportName)) {
      parameters.push(parameter("language", language));
      const scopeLanguage = scopeLanguageFor(group);
      if (scopeLanguage) {
        parameters.push(parameter("scope_language", scopeLanguage));
        return " AND COALESCE(payload->>'language', :scope_language) = :language";
      }
      return " AND COALESCE(payload->>'language', 'unassigned') = :language";
    }
    parameters.push(parameter("language", language));
    return " AND language = :language";
  }

  function reportDateWhere(reportName) {
    if (["observation", "robot-product"].includes(reportName)) return "observed_at >= CAST(:start_day AS timestamptz) AND observed_at < CAST(:end_exclusive AS timestamptz)";
    return "day >= CAST(:start_day AS date) AND day < CAST(:end_exclusive AS date)";
  }

  function metricExpression(reportName) {
    if (reportName === "traffic") return "views";
    if (reportName === "sessions" || reportName === "inbound") return "sessions";
    if (reportName === "outbound") return "clicks";
    if (reportName === "email") return "verified_clicks";
    if (reportName === "verified-signups" || reportName === "signups") return "value";
    if (DAILY_FACT_KINDS.has(reportName)) return `NULLIF(payload->>'${FACT_FIELDS[reportName]}', '')::numeric`;
    return "CASE WHEN correction_set THEN corrected_value ELSE original_value END";
  }

  function idsWhere(refs, values) {
    values.push(...refs.map((ref, index) => parameter(`report_${index}`, ref.id)));
    return refs.map((_, index) => `:report_${index}`).join(", ");
  }

  async function countRows(transactionId, group, range, language) {
    const name = group.reportName;
    const tableName = table(reportTable(name));
    const values = [parameter("start_day", range.start), parameter("end_exclusive", addDays(range.end, 1))];
    const ids = idsWhere(group.refs, values);
    const lang = languageWhere(name, language, values, group);
    const dateWhere = reportDateWhere(name);
    const result = await read(transactionId,
      `SELECT count(*) FROM ${tableName} WHERE report_id IN (${ids}) AND ${dateWhere}${lang}`,
      values);
    return Number(result[0]?.[0] ?? 0);
  }

  async function detailRows(transactionId, group, range, language, position = null) {
    const name = group.reportName;
    const tableName = table(reportTable(name));
    const values = [parameter("start_day", range.start), parameter("end_exclusive", addDays(range.end, 1))];
    const ids = idsWhere(group.refs, values);
    const lang = languageWhere(name, language, values, group);
    const positioned = positionParameters(name, position, values);
    const extra = ", report_id";
    const dateWhere = reportDateWhere(name);
    const result = await read(transactionId, `
      SELECT ${reportColumns(name)}${extra}
      FROM ${tableName}
      WHERE report_id IN (${ids}) AND ${dateWhere}${lang}${positioned.sql}
      ORDER BY ${detailOrder(name)}
      LIMIT ${Math.max(1, Math.floor(pageSize) + 1)}`, values);
    if (name === "verified-signups" || name === "signups") {
      const intervalValues = [];
      const intervalIds = idsWhere(group.refs, intervalValues);
      const intervals = await read(transactionId,
        `SELECT report_id, day, start_at, end_at FROM ${table("signup_interval")} WHERE report_id IN (${intervalIds}) ORDER BY report_id, day, start_at`, intervalValues);
      const byKey = new Map();
      for (const interval of intervals) {
        const key = `${interval[0]}\u0000${String(interval[1]).slice(0, 10)}`;
        const list = byKey.get(key) ?? [];
        list.push({ start: normalizeInstant(interval[2]), end: normalizeInstant(interval[3]) });
        byKey.set(key, list);
      }
      for (const row of result) row.push(byKey.get(`${row[5]}\u0000${String(row[0]).slice(0, 10)}`) ?? []);
    }
    return result;
  }

  async function aggregateRows(transactionId, group, range, language) {
    const name = group.reportName;
    const tableName = table(reportTable(name));
    const values = [parameter("start_day", range.start), parameter("end_exclusive", addDays(range.end, 1))];
    const ids = idsWhere(group.refs, values);
    const lang = languageWhere(name, language, values, group);
    const metric = metricExpression(name);
    const dateWhere = reportDateWhere(name);
    if (name === "observation" || name === "robot-product") {
      // Corrections are the effective value, and retired observations remain
      // auditable in detail but never contribute to an active subtotal. Robot
      // product reports intentionally contain users, activity, and USD units;
      // expose a subtotal only when the selected rows share one unit.
      const result = await read(transactionId, `
        SELECT COUNT(DISTINCT unit), SUM(${metric}) FROM ${tableName}
        WHERE report_id IN (${ids}) AND retired_at IS NULL AND ${dateWhere}${lang}`, values);
      if (Number(result[0]?.[0] ?? 0) !== 1) return null;
      return result[0]?.[1] === null || result[0]?.[1] === undefined ? null : Number(result[0][1]);
    }
    if (name === "subscriptionStock") {
      const latest = await read(transactionId, `
        SELECT ${metric} FROM ${tableName}
        WHERE report_id IN (${ids}) AND ${dateWhere}${lang}
        ORDER BY day DESC, fact_key DESC LIMIT 1`, values);
      return latest[0]?.[0] === null || latest[0]?.[0] === undefined ? null : Number(latest[0][0]);
    }
    if (name === "counterSnapshot") {
      const latest = await read(transactionId, `
        SELECT SUM(value) FROM (
          SELECT DISTINCT ON (payload->>'contentId') ${metric} AS value
          FROM ${tableName}
          WHERE report_id IN (${ids}) AND ${dateWhere}${lang}
          ORDER BY payload->>'contentId', day DESC, fact_key DESC
        ) latest_content`, values);
      return latest[0]?.[0] === null || latest[0]?.[0] === undefined ? null : Number(latest[0][0]);
    }
    const result = await read(transactionId, `
      SELECT SUM(${metric}) FROM ${tableName}
      WHERE report_id IN (${ids}) AND ${dateWhere}${lang}`, values);
    return result[0]?.[0] === null || result[0]?.[0] === undefined ? null : Number(result[0][0]);
  }

  async function dailyRows(transactionId, group, range, language) {
    const name = group.reportName;
    const tableName = table(reportTable(name));
    const values = [parameter("start_day", range.start), parameter("end_exclusive", addDays(range.end, 1))];
    const ids = idsWhere(group.refs, values);
    const lang = languageWhere(name, language, values, group);
    const metric = metricExpression(name);
    const dateWhere = reportDateWhere(name);
    if (name === "observation" || name === "robot-product") return new Map();
    const result = await read(transactionId, `
      SELECT day, SUM(${metric}) FROM ${tableName}
      WHERE report_id IN (${ids}) AND ${dateWhere}${lang}
      GROUP BY day ORDER BY day`, values);
    return new Map(result.map((row) => [String(row[0]).slice(0, 10), row[1] === null ? null : Number(row[1])]));
  }

  function groupCoverage(group, range) {
    const coverage = group.refs.flatMap((ref) => coverageForRef(ref));
    return statusFromCoverage(coverage, range.start, range.end, group.refs.every((ref) => ref.status === "complete") ? "complete" : "partial");
  }

  function coverageForRef(ref) {
    const coverage = ref.coverage.slice();
    for (const day of qualificationPartialDays(ref.qualifications)) {
      // A provider can retain a complete report status while qualifying only
      // its activation day. Keep unknown or unavailable coverage authoritative;
      // otherwise add the day-level partial interval for status and graph
      // consumers.
      const existing = coverage.find((segment) => segment.start <= day && day < segment.end);
      if (!existing || existing.status === "complete") {
        coverage.push({ start: day, end: addDays(day, 1), status: "partial" });
      }
    }
    return coverage;
  }

  function partialDaysForRef(ref) {
    const partialDays = qualificationPartialDays(ref.qualifications);
    for (const segment of ref.coverage) {
      if (segment.status !== "partial") continue;
      for (let day = segment.start; day < segment.end; day = addDays(day, 1)) partialDays.push(day);
    }
    return [...new Set(partialDays)].sort();
  }

  function reportReceipt(ref) {
    const partialDays = partialDaysForRef(ref);
    return {
      status: statusFromCoverage(coverageForRef(ref), ref.periodStart, addDays(ref.periodEnd, -1), ref.status),
      reportStatus: ref.status,
      startDate: ref.periodStart,
      endDate: addDays(ref.periodEnd, -1),
      ...(ref.observedAt ? { observedAt: normalizeInstant(ref.observedAt) } : {}),
      ...(ref.timeZone ? { timeZone: ref.timeZone } : {}),
      ...(ref.qualifications && (Array.isArray(ref.qualifications) ? ref.qualifications.length : Object.keys(ref.qualifications).length) ? { qualifications: ref.qualifications } : {}),
      ...(partialDays.length ? { partialDays: [...new Set(partialDays)].sort() } : {})
    };
  }

  function groupVersion(group, state, range, language) {
    return digest({ state, range, language, source: group.sourceId, report: group.reportName, refs: reportVersion(group.refs) });
  }

  function measuredTotalFor(reportName, measuredTotal, status) {
    // A complete empty daily GA4 report proves zero. Structured observation
    // families do not: Robot product can contain several units, and an empty
    // or mixed-unit subtotal is intentionally unknown.
    const emptyMeansZero = ["traffic", "sessions", "inbound", "outbound"].includes(reportName);
    return measuredTotal === null && status === "complete" && emptyMeansZero ? 0 : measuredTotal;
  }

  async function historyReport(transactionId, group, range, language, position = null, includeDetails = true, state) {
    const status = groupCoverage(group, range);
    const totalRows = await countRows(transactionId, group, range, language);
    const measuredTotal = await aggregateRows(transactionId, group, range, language);
    const total = measuredTotalFor(group.reportName, measuredTotal, status);
    const version = groupVersion(group, state, range, language);
    const rawRows = includeDetails ? await detailRows(transactionId, group, range, language, position) : [];
    let pageRows = rawRows.slice(0, pageSize);
    while (pageRows.length > 1 && Buffer.byteLength(JSON.stringify(pageRows.map((row) => rowFrom(group.reportName, row, group))), "utf8") > pageBytes) {
      pageRows = pageRows.slice(0, -1);
    }
    const hasExtra = rawRows.length > pageRows.length;
    const exposedRows = pageRows.map((row) => rowFrom(group.reportName, row, group));
    const lastRaw = pageRows.at(-1);
    const qualifications = mergedQualifications(group.refs);
    const nextCursor = hasExtra && lastRaw ? encodeCursor({
      v: 1, source: group.sourceId, report: group.reportName,
      range: { start: range.start, end: range.end, language },
      state, version, refs: reportVersion(group.refs), position: rowPosition(group.reportName, lastRaw)
    }) : null;
    const first = group.refs[0];
    return {
      status,
      coverage: status,
      total,
      unit: reportUnit(group.reportName),
      startDate: range.start,
      endDate: range.end,
      observedAt: group.refs.map((ref) => ref.observedAt).filter(Boolean).sort().at(-1),
      timeZone: first?.timeZone,
      ...(hasQualifications(qualifications) ? { qualifications } : {}),
      ...(group.refs.some((ref) => partialDaysForRef(ref).length) ?
        { partialDays: [...new Set(group.refs.flatMap((ref) => reportReceipt(ref).partialDays ?? []))].sort() } : {}),
      receipts: group.refs.map(reportReceipt),
      rows: exposedRows,
      page: { totalRows, nextCursor, version }
    };
  }

  function metricFor(group, total, status, language) {
    const unit = group.reportName === "emailActivity" ? "clicks" : reportUnit(group.reportName);
    return { label: group.reportName, value: total, unit, coverage: status,
      language: group.reportName === "sessions" ? null : language, basis: "observed",
      sourceId: group.sourceId, observedAt: group.refs.map((ref) => ref.observedAt).filter(Boolean).sort().at(-1) };
  }

  async function graphData(transactionId, groups, range, language, state) {
    const byKey = new Map(groups.map((group) => [`${group.sourceId}\u0000${group.reportName}`, group]));
    const metricsBySource = new Map();
    const ensure = (id) => {
      if (!metricsBySource.has(id)) metricsBySource.set(id, []);
      return metricsBySource.get(id);
    };
    for (const group of groups) {
      const groupStatus = groupCoverage(group, range);
      const measuredTotal = await aggregateRows(transactionId, group, range, language);
      ensure(group.sourceId).push(metricFor(group, measuredTotalFor(group.reportName, measuredTotal, groupStatus), groupStatus, language));
    }
    const observedInbound = [];
    const observedOutbound = [];
    const incomingByPair = new Map();
    const outgoingByPair = new Map();
    for (const group of groups.filter((item) => item.reportName === "inbound" || item.reportName === "outbound")) {
      const name = group.reportName;
      const tableName = table(reportTable(name));
      const values = [parameter("start_day", range.start), parameter("end_exclusive", addDays(range.end, 1))];
      const ids = idsWhere(group.refs, values);
      const lang = languageWhere(name, language, values, group);
      const destinationColumn = name === "inbound" ? "from_surface_id" : "to_surface_id";
      const metric = name === "inbound" ? "sessions" : "clicks";
      const result = await read(transactionId, `
        SELECT ${destinationColumn}, day, SUM(${metric}), COUNT(*)
        FROM ${tableName}
        WHERE report_id IN (${ids}) AND day >= CAST(:start_day AS date) AND day < CAST(:end_exclusive AS date)${lang}
        GROUP BY ${destinationColumn}, day ORDER BY ${destinationColumn}, day`, values);
      const daily = new Map();
      for (const row of result) {
        const other = row[0];
        const source = name === "inbound" ? other : group.sourceId;
        const destination = name === "inbound" ? group.sourceId : other;
        const key = `${source}\u0000${destination}\u0000${language}`;
        const item = daily.get(key) ?? { source, destination, language, unit: name === "inbound" ? "sessions" : "clicks",
          coverage: groupCoverage(group, range), basis: "observed", start: range.start, end: range.end,
          daily: new Map(), observations: [] };
        item.daily.set(String(row[1]).slice(0, 10), { value: row[2] === null ? null : Number(row[2]), count: Number(row[3] ?? 0) });
        daily.set(key, item);
      }
      for (const item of daily.values()) {
        item.value = [...item.daily.values()].every((row) => row.value === null) ? null
          : [...item.daily.values()].reduce((sum, row) => sum + (row.value ?? 0), 0);
        item.observations = [{ count: [...item.daily.values()].reduce((sum, row) => sum + row.count, 0), unit: item.unit }];
        (name === "inbound" ? observedInbound : observedOutbound).push(item);
        (name === "inbound" ? incomingByPair : outgoingByPair).set(`${item.source}\u0000${item.destination}\u0000${item.language}`, item);
      }
    }
    // A destination's measured arrivals are the primary edge when a source
    // also reports clicks for the same comparable interval.  Preserve those
    // clicks as dated secondary observations instead of adding the two units.
    const arrivals = new Map(observedInbound.map((edge) => [`${edge.source}\u0000${edge.destination}\u0000${edge.language}`, edge]));
    const edges = [];
    for (const edge of observedOutbound) {
      const arrival = arrivals.get(`${edge.source}\u0000${edge.destination}\u0000${edge.language}`);
      if (!arrival) {
        edges.push({ ...edge, daily: undefined });
        continue;
      }
      const overlappingDates = [...edge.daily.keys()].filter((date) => arrival.daily.has(date)).sort();
      const outsideDates = [...edge.daily.keys()].filter((date) => !arrival.daily.has(date)).sort();
      if (overlappingDates.length) {
        const overlapping = overlappingDates.map((date) => edge.daily.get(date).value).filter((value) => value !== null);
        arrival.observations.push({ value: overlapping.reduce((sum, value) => sum + value, 0), unit: "clicks", basis: "observed",
          source: edge.source, destination: edge.destination, language: edge.language,
          start: overlappingDates[0], end: overlappingDates.at(-1) });
      }
      if (outsideDates.length) {
        const outsideValues = outsideDates.map((date) => edge.daily.get(date).value).filter((value) => value !== null);
        edges.push({ ...edge, value: outsideValues.length ? outsideValues.reduce((sum, value) => sum + value, 0) : null,
          start: outsideDates[0], end: outsideDates.at(-1), daily: undefined,
          observations: [{ value: outsideValues.length ? outsideValues.reduce((sum, value) => sum + value, 0) : null,
            unit: "clicks", basis: "observed", start: outsideDates[0], end: outsideDates.at(-1) }] });
      }
    }
    edges.push(...observedInbound.map((edge) => ({ ...edge, daily: undefined })));
    const sessionsBySurface = new Map();
    const loadSessions = async (surfaceId) => {
      if (sessionsBySurface.has(surfaceId)) return sessionsBySurface.get(surfaceId);
      const group = byKey.get(`${surfaceId}\u0000sessions`);
      const values = group ? await dailyRows(transactionId, group, range, "all") : null;
      const coverage = group ? coverageByDay(group.refs.flatMap((ref) => coverageForRef(ref)), range.start, range.end) : new Map();
      const result = { group, values, coverage };
      sessionsBySurface.set(surfaceId, result);
      return result;
    };
    const knownDayValue = (values, coverage, date) => {
      // A row on a partial or unknown day is observed evidence, but it is not
      // a safe denominator for an indirect estimate. Only complete days may
      // contribute; complete days with no row are measured zero.
      if (coverage.get(date) !== "complete") return null;
      if (values?.has(date)) {
        const value = values.get(date);
        return isObject(value) && Object.hasOwn(value, "value") ? value.value : value;
      }
      return coverage.get(date) === "complete" ? 0 : null;
    };
    const indirect = [];
    for (const incoming of incomingByPair.values()) {
      for (const outgoing of outgoingByPair.values()) {
        if (incoming.destination !== outgoing.source || incoming.source === outgoing.destination) continue;
        const source = incoming.source;
        const destination = outgoing.destination;
        const incomingGroup = byKey.get(`${incoming.destination}\u0000inbound`);
        const outgoingGroup = byKey.get(`${outgoing.source}\u0000outbound`);
        const intermediarySessions = await loadSessions(incoming.destination);
        const incomingCoverage = incomingGroup ? coverageByDay(incomingGroup.refs.flatMap((ref) => coverageForRef(ref)), range.start, range.end) : new Map();
        const outgoingCoverage = outgoingGroup ? coverageByDay(outgoingGroup.refs.flatMap((ref) => coverageForRef(ref)), range.start, range.end) : new Map();
        const compatible = [];
        for (const date of daysBetween(range.start, range.end)) {
          const incomingValue = knownDayValue(incoming.daily, incomingCoverage, date);
          const outgoingValue = knownDayValue(outgoing.daily, outgoingCoverage, date);
          const sessionValue = knownDayValue(intermediarySessions.values, intermediarySessions.coverage, date);
          if (incomingValue !== null && outgoingValue !== null && sessionValue !== null) {
            compatible.push({ date, incoming: incomingValue, outgoing: outgoingValue, sessions: sessionValue });
          }
        }
        const denominator = compatible.length ? compatible.reduce((sum, row) => sum + row.sessions, 0) : null;
        const incomingValue = compatible.length ? compatible.reduce((sum, row) => sum + row.incoming, 0) : null;
        const outgoingValue = compatible.length ? compatible.reduce((sum, row) => sum + row.outgoing, 0) : null;
        const numerator = incomingValue === null || outgoingValue === null ? null : incomingValue * outgoingValue;
        const fullRange = compatible.length === daysBetween(range.start, range.end).length;
        // A partial or mismatched denominator cannot be promoted to a range
        // estimate, even when one day happens to have all three values.
        const available = fullRange && denominator !== null && denominator > 0 && numerator !== null;
        indirect.push({ source, destination, value: available ? numerator / denominator : null,
          unit: "clicks", basis: "estimated", coverage: available && fullRange && incoming.coverage === "complete" && outgoing.coverage === "complete" && intermediarySessions.group && groupCoverage(intermediarySessions.group, range) === "complete" ? "complete" : "partial",
          numerator, denominator, measuredRate: available ? outgoingValue / denominator : null,
          ...(compatible.length ? { start: compatible[0].date, end: compatible.at(-1).date } : {}),
          reason: available ? undefined : "missing-compatible-cohort", sourceGroup: incomingGroup?.sourceId, destinationGroup: outgoingGroup?.sourceId });
      }
    }
    const sourceIds = new Set(["personal-site", ...groups.map((group) => group.sourceId), ...edges.flatMap((edge) => [edge.source, edge.destination])]);
    const nodes = [...sourceIds].filter(Boolean).sort().map((id) => ({ id, label: LABELS[id] ?? id, metrics: ensure(id) }));
    return { nodes, edges, indirect };
  }

  async function dailySeries(transactionId, groups, range, language) {
    const traffic = groups.find((group) => group.sourceId === "personal-site" && group.reportName === "traffic");
    const sessions = groups.find((group) => group.sourceId === "personal-site" && group.reportName === "sessions");
    const inbound = groups.find((group) => group.sourceId === "personal-site" && group.reportName === "inbound");
    const outbound = groups.find((group) => group.sourceId === "personal-site" && group.reportName === "outbound");
    // RDS Data API permits one ExecuteStatement at a time per transaction.
    // Keep these reads sequential even though the local adapter queues them.
    const trafficValues = traffic ? await dailyRows(transactionId, traffic, range, language) : new Map();
    const sessionValues = sessions ? await dailyRows(transactionId, sessions, range, "all") : new Map();
    const inboundValues = inbound ? await dailyRows(transactionId, inbound, range, language) : new Map();
    const outboundValues = outbound ? await dailyRows(transactionId, outbound, range, language) : new Map();
    const dayStatuses = new Map([
      ["views", traffic ? coverageByDay(traffic.refs.flatMap((ref) => ref.coverage), range.start, range.end) : new Map()],
      ["sessions", sessions ? coverageByDay(sessions.refs.flatMap((ref) => ref.coverage), range.start, range.end) : new Map()],
      ["inbound", inbound ? coverageByDay(inbound.refs.flatMap((ref) => ref.coverage), range.start, range.end) : new Map()],
      ["outbound", outbound ? coverageByDay(outbound.refs.flatMap((ref) => ref.coverage), range.start, range.end) : new Map()]
    ]);
    return daysBetween(range.start, range.end).map((date) => {
      const row = { date };
      for (const [key, values] of [["views", trafficValues], ["sessions", sessionValues], ["inbound", inboundValues], ["outbound", outboundValues]]) {
        const status = dayStatuses.get(key).get(date) ?? "unknown";
        row[key] = values.has(date) ? values.get(date) : status === "complete" ? 0 : null;
      }
      return row;
    });
  }

  async function firstPage(transactionId, range, state, reports, sources, settings, published, confirmed) {
    const groups = groupedReports(reports, sources, settings);
    const sourceHistory = {};
    for (const group of groups) {
      if (group.sourceId === "personal-site") continue;
      sourceHistory[group.sourceId] ??= {};
      sourceHistory[group.sourceId][group.reportName] = await historyReport(transactionId, group, range, range.language, null, true, state);
    }
    const series = await dailySeries(transactionId, groups, range, range.language);
    const graph = await graphData(transactionId, groups, range, range.language, state);
    const coverage = {};
    for (const group of groups.filter((item) => item.sourceId === "personal-site")) coverage[group.reportName] = groupCoverage(group, range);
    return {
      range,
      coverage,
      series,
      sourceHistory,
      graph,
      publicComparison: publicComparison(published, confirmed),
      publicSummary: publicSummaryValue(published),
      versions: { configRevision: state.configRevision, dataRevision: state.dataRevision,
        sources: sources.map((source) => source.id).sort(), reports: reports.map((ref) => ({ id: ref.id, revision: ref.revision })) }
    };
  }

  async function continuation(transactionId, query, state, reports, sources, settings) {
    const cursor = decodeCursor(query.history);
    if (!cursor) return { statusCode: 400, payload: { error: "invalid-history-cursor" } };
    if (cursor.range.start !== query.start || cursor.range.end !== query.end || cursor.range.language !== query.language ||
        cursor.state?.configRevision !== state.configRevision || cursor.state?.dataRevision !== state.dataRevision) {
      return { statusCode: 409, payload: { error: "history-changed" } };
    }
    const group = groupedReports(reports, sources, settings).find((item) => item.sourceId === cursor.source && item.reportName === cursor.report);
    if (!group || group.sourceId === "personal-site" || digest(reportVersion(group.refs)) !== digest(cursor.refs)) {
      return { statusCode: 409, payload: { error: "history-changed" } };
    }
    const version = groupVersion(group, state,
      { start: query.start, end: query.end, language: query.language }, query.language);
    if (version !== cursor.version) return { statusCode: 409, payload: { error: "history-changed" } };
    const result = await historyReport(transactionId, group,
      { start: query.start, end: query.end, language: query.language },
      query.language, cursor.position, true, state);
    if (!result.rows.length) return { statusCode: 400, payload: { error: "invalid-history-cursor" } };
    return { statusCode: 200, payload: result };
  }

  return async function handler(event) {
    const method = event?.requestContext?.http?.method ?? event?.httpMethod;
    if (method !== "GET" && method !== "HEAD") return { statusCode: 405, body: JSON.stringify({ error: "method-not-allowed" }) };
    const query = parseQuery(event, now());
    if (!query) return { statusCode: 400, body: JSON.stringify({ error: "invalid-date-range-or-language" }) };
    if (method === "HEAD") return { statusCode: 200, headers: { "cache-control": "no-store" }, body: "" };
    let published = null;
    // A continuation only returns its bounded page and must not perform a
    // second publication read. The initial page compares the same SQL cut
    // with the effective candidate object served by the preview.
    if (!query.history) {
      try { published = await readPublished(); } catch { published = null; }
    }
    try {
      const payload = await withRead(async (transactionId) => {
        const state = await loadState(transactionId);
        const sources = await loadSources(transactionId);
        const reports = await loadReports(transactionId, query);
        const settings = await loadMeasurementSettings(transactionId);
        if (query.history) return continuation(transactionId, query, state, reports, sources, settings);
        const confirmed = typeof readConfirmed === "function"
          ? await readConfirmed({ dataApi, transactionId, range: query, state, reports, sources })
          : null;
        return { statusCode: 200, payload: await firstPage(transactionId, query, state, reports, sources, settings, published, confirmed) };
      });
      return { statusCode: payload.statusCode, headers: { "content-type": "application/json", "cache-control": "no-store" }, body: JSON.stringify(payload.payload) };
    } catch (error) {
      return { statusCode: error.code === "not_migrated" ? 503 : 500, headers: { "content-type": "application/json", "cache-control": "no-store" }, body: JSON.stringify({ error: error.code ?? "history-unavailable" }) };
    }
  };
}
