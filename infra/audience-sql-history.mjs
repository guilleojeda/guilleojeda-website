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
const REPORT_KINDS = ["traffic", "sessions", "inbound", "outbound"];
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
// EOF
function isDate(value) {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/u.test(value) &&
    !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) && new Date(Date.parse(`${value}T00:00:00Z`)).toISOString().slice(0, 10) === value;
}
// EOF
//
function addDays(value, days) {
  return new Date(Date.parse(`${value}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);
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
    return selected.some((day) => byDay.get(day) === "complete") ? "partial" : "unknown";
  }
  return reportStatus === "unknown" ? "unknown" : "complete";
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
      observedAt: row[4], collectedAt: row[5], periodStart: String(row[6]).slice(0, 10), periodEnd: String(row[7]).slice(0, 10),
      status: row[8], basis: row[9], qualifications: parseJson(row[10], row[10]), surfaceId: row[11],
      provider: row[12], reportKind: row[13], definitionVersion: Number(row[14] ?? 1), timeZone: row[15],
      selector: parseJson(row[16], {}), coverage: coverageByReport.get(row[0]) ?? []
    }));
  }

  function groupedReports(reports) {
    const groups = new Map();
    for (const report of reports) {
      // The first SQL candidate exposes the four daily graph families.  Other
      // report kinds remain stored and are owned by the measurement projector;
      // they must not make a private history read fail just because this
      // bounded graph reader does not page their different grain yet.
      if (!REPORT_KINDS.includes(report.reportKind)) continue;
      const key = `${report.surfaceId}\u0000${report.reportKind}`;
      const group = groups.get(key) ?? { sourceId: report.surfaceId, reportName: report.reportKind, refs: [] };
      group.refs.push(report);
      groups.set(key, group);
    }
    return [...groups.values()];
  }

  function reportTable(reportName) {
    if (!REPORT_KINDS.includes(reportName)) throw failure("invalid_history_report");
    return reportName === "traffic" ? "daily_traffic" : reportName === "sessions" ? "daily_sessions"
      : reportName === "inbound" ? "daily_arrival" : "daily_click";
  }

  function reportColumns(reportName) {
    if (reportName === "traffic") return "day, language, path, views";
    if (reportName === "sessions") return "day, sessions";
    if (reportName === "inbound") return "day, language, landing_path, from_surface_id, medium, campaign, sessions";
    return "day, language, path, to_surface_id, clicks";
  }

  function detailOrder(reportName) {
    if (reportName === "traffic") return "day, language, path NULLS FIRST, report_id";
    if (reportName === "sessions") return "day, report_id";
    return "day, language, " + (reportName === "inbound" ? "landing_path" : "path") + " NULLS FIRST, report_id";
  }

  function rowFrom(reportName, row) {
    if (reportName === "traffic") return { date: String(row[0]).slice(0, 10), language: row[1], path: row[2], views: Number(row[3]) };
    if (reportName === "sessions") return { date: String(row[0]).slice(0, 10), sessions: Number(row[1]) };
    if (reportName === "inbound") return { date: String(row[0]).slice(0, 10), language: row[1], path: row[2], sourceId: row[3], medium: row[4], campaign: row[5], sessions: Number(row[6]) };
    return { date: String(row[0]).slice(0, 10), language: row[1], path: row[2], destinationId: row[3], clicks: Number(row[4]) };
  }

  function rowPosition(reportName, row) {
    if (reportName === "traffic") return { day: row[0], language: row[1], path: row[2], reportId: row[4] };
    if (reportName === "sessions") return { day: row[0], reportId: row[2] };
    return { day: row[0], language: row[1], path: row[2], reportId: reportName === "inbound" ? row[7] : row[5] };
  }

  function positionParameters(reportName, position, values) {
    if (!position) return { sql: "", values };
    if (typeof position.day !== "string" || !isDate(position.day) || typeof position.reportId !== "string") {
      throw failure("invalid_cursor", "Invalid keyset position");
    }
    values.push(parameter("last_day", position.day), parameter("last_report", position.reportId));
    if (reportName === "sessions") return {
      sql: " AND (day > CAST(:last_day AS date) OR (day = CAST(:last_day AS date) AND report_id > :last_report))",
      values
    };
    if (typeof position.language !== "string" || !["en", "es", "unassigned"].includes(position.language) ||
        (position.path !== null && typeof position.path !== "string")) throw failure("invalid_cursor", "Invalid keyset position");
    values.push(parameter("last_language", position.language), parameter("last_path", position.path));
    return {
      sql: ` AND (day > CAST(:last_day AS date)
        OR (day = CAST(:last_day AS date) AND (language > :last_language
          OR (language = :last_language AND ((:last_path IS NULL AND path IS NOT NULL)
            OR (:last_path IS NOT NULL AND path IS NOT NULL AND path > :last_path)
            OR ((path IS NULL OR path = :last_path) AND report_id > :last_report)))))`,
      values
    };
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
    const lang = name === "sessions" ? "" : rowLanguageWhere("language", language, values).sql;
    const result = await read(transactionId,
      `SELECT count(*) FROM ${tableName} WHERE report_id IN (${ids}) AND day >= CAST(:start_day AS date) AND day < CAST(:end_exclusive AS date)${lang}`,
      values);
    return Number(result[0]?.[0] ?? 0);
  }

  async function detailRows(transactionId, group, range, language, position = null) {
    const name = group.reportName;
    const tableName = table(reportTable(name));
    const values = [parameter("start_day", range.start), parameter("end_exclusive", addDays(range.end, 1))];
    const ids = idsWhere(group.refs, values);
    const lang = name === "sessions" ? "" : rowLanguageWhere("language", language, values).sql;
    const positioned = positionParameters(name, position, values);
    const extra = name === "traffic" ? ", report_id" : name === "sessions" ? ", report_id" : ", report_id";
    const result = await read(transactionId, `
      SELECT ${reportColumns(name)}${extra}
      FROM ${tableName}
      WHERE report_id IN (${ids}) AND day >= CAST(:start_day AS date) AND day < CAST(:end_exclusive AS date)${lang}${positioned.sql}
      ORDER BY ${detailOrder(name)}
      LIMIT ${Math.max(1, Math.floor(pageSize) + 1)}`, values);
    return result;
  }

  async function aggregateRows(transactionId, group, range, language) {
    const name = group.reportName;
    const tableName = table(reportTable(name));
    const values = [parameter("start_day", range.start), parameter("end_exclusive", addDays(range.end, 1))];
    const ids = idsWhere(group.refs, values);
    const lang = name === "sessions" ? "" : rowLanguageWhere("language", language, values).sql;
    const metric = name === "traffic" ? "views" : name === "sessions" || name === "inbound" ? "sessions" : "clicks";
    const result = await read(transactionId, `
      SELECT COALESCE(SUM(${metric}), 0) FROM ${tableName}
      WHERE report_id IN (${ids}) AND day >= CAST(:start_day AS date) AND day < CAST(:end_exclusive AS date)${lang}`, values);
    return Number(result[0]?.[0] ?? 0);
  }

  async function dailyRows(transactionId, group, range, language) {
    const name = group.reportName;
    const tableName = table(reportTable(name));
    const values = [parameter("start_day", range.start), parameter("end_exclusive", addDays(range.end, 1))];
    const ids = idsWhere(group.refs, values);
    const lang = name === "sessions" ? "" : rowLanguageWhere("language", language, values).sql;
    const metric = name === "traffic" ? "views" : name === "sessions" || name === "inbound" ? "sessions" : "clicks";
    const result = await read(transactionId, `
      SELECT day, COALESCE(SUM(${metric}), 0) FROM ${tableName}
      WHERE report_id IN (${ids}) AND day >= CAST(:start_day AS date) AND day < CAST(:end_exclusive AS date)${lang}
      GROUP BY day ORDER BY day`, values);
    return new Map(result.map((row) => [String(row[0]).slice(0, 10), Number(row[1] ?? 0)]));
  }

  function groupCoverage(group, range) {
    const coverage = group.refs.flatMap((ref) => ref.coverage);
    return statusFromCoverage(coverage, range.start, range.end, group.refs.every((ref) => ref.status === "complete") ? "complete" : "partial");
  }

  function groupVersion(group, state, range, language) {
    return digest({ state, range, language, source: group.sourceId, report: group.reportName, refs: reportVersion(group.refs) });
  }

  async function historyReport(transactionId, group, range, language, position = null, includeDetails = true, state) {
    const status = groupCoverage(group, range);
    const totalRows = await countRows(transactionId, group, range, language);
    const total = await aggregateRows(transactionId, group, range, language);
    const version = groupVersion(group, state, range, language);
    const rawRows = includeDetails ? await detailRows(transactionId, group, range, language, position) : [];
    let pageRows = rawRows.slice(0, pageSize);
    while (pageRows.length > 1 && Buffer.byteLength(JSON.stringify(pageRows.map((row) => rowFrom(group.reportName, row))), "utf8") > pageBytes) {
      pageRows = pageRows.slice(0, -1);
    }
    const hasExtra = rawRows.length > pageRows.length;
    const exposedRows = pageRows.map((row) => rowFrom(group.reportName, row));
    const lastRaw = pageRows.at(-1);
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
      unit: group.reportName === "traffic" ? "views" : group.reportName === "outbound" ? "clicks" : "sessions",
      startDate: range.start,
      endDate: range.end,
      observedAt: group.refs.map((ref) => ref.observedAt).filter(Boolean).sort().at(-1),
      timeZone: first?.timeZone,
      rows: exposedRows,
      page: { totalRows, nextCursor, version }
    };
  }

  function metricFor(group, total, status, language) {
    const unit = group.reportName === "traffic" ? "views" : group.reportName === "outbound" ? "clicks" : "sessions";
    return { label: group.reportName, value: total, unit, coverage: status, language, basis: "observed",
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
      const total = await aggregateRows(transactionId, group, range, language);
      ensure(group.sourceId).push(metricFor(group, total, groupCoverage(group, range), language));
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
      const lang = rowLanguageWhere("language", language, values).sql;
      const destinationColumn = name === "inbound" ? "from_surface_id" : "to_surface_id";
      const metric = name === "inbound" ? "sessions" : "clicks";
      const pathColumn = name === "inbound" ? "landing_path" : "path";
      const result = await read(transactionId, `
        SELECT ${destinationColumn}, COALESCE(SUM(${metric}), 0), COUNT(*)
        FROM ${tableName}
        WHERE report_id IN (${ids}) AND day >= CAST(:start_day AS date) AND day < CAST(:end_exclusive AS date)${lang}
        GROUP BY ${destinationColumn} ORDER BY ${destinationColumn}`, values);
      for (const row of result) {
        const other = row[0];
        const source = name === "inbound" ? other : group.sourceId;
        const destination = name === "inbound" ? group.sourceId : other;
        const item = { source, destination, value: Number(row[1] ?? 0), unit: name === "inbound" ? "sessions" : "clicks",
          coverage: groupCoverage(group, range), basis: "observed", language, start: range.start, end: range.end,
          observations: [{ count: Number(row[2] ?? 0), unit: name === "inbound" ? "sessions" : "clicks" }] };
        (name === "inbound" ? observedInbound : observedOutbound).push(item);
        (name === "inbound" ? incomingByPair : outgoingByPair).set(`${source}\u0000${destination}`, item);
      }
    }
    // A destination's measured arrivals are the primary edge when a source
    // also reports clicks for the same comparable interval.  Preserve those
    // clicks as dated secondary observations instead of adding the two units.
    const arrivals = new Map(observedInbound.map((edge) => [`${edge.source}\u0000${edge.destination}\u0000${edge.language}`, edge]));
    const edges = [];
    for (const edge of observedOutbound) {
      const arrival = arrivals.get(`${edge.source}\u0000${edge.destination}\u0000${edge.language}`);
      if (!arrival || edge.end < arrival.start || arrival.end < edge.start) {
        edges.push(edge);
        continue;
      }
      arrival.observations.push({ value: edge.value, unit: "clicks", basis: "observed", source: edge.source,
        destination: edge.destination, language: edge.language, start: edge.start, end: edge.end });
    }
    edges.push(...observedInbound);
    const sessionsGroup = byKey.get("personal-site\u0000sessions");
    const sessions = sessionsGroup ? await dailyRows(transactionId, sessionsGroup, range, "all") : new Map();
    const indirect = [];
    for (const incoming of incomingByPair.values()) {
      for (const outgoing of outgoingByPair.values()) {
        if (incoming.destination !== outgoing.source || incoming.source === outgoing.destination) continue;
        const source = incoming.source;
        const destination = outgoing.destination;
        const incomingGroup = byKey.get(`${incoming.destination}\u0000inbound`);
        const outgoingGroup = byKey.get(`${outgoing.source}\u0000outbound`);
        const numerator = incoming.value * outgoing.value;
        const denominator = [...sessions.values()].reduce((sum, value) => sum + value, 0);
        indirect.push({ source, destination, value: denominator > 0 ? numerator / denominator : null,
          unit: "clicks", basis: "estimated", coverage: denominator > 0 && incoming.coverage === "complete" && outgoing.coverage === "complete" ? "complete" : "partial",
          numerator: incoming.value, denominator, measuredRate: denominator > 0 ? outgoing.value / denominator : null,
          reason: denominator > 0 ? undefined : "missing-denominator", sourceGroup: incomingGroup?.sourceId, destinationGroup: outgoingGroup?.sourceId });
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
    const [trafficValues, sessionValues, inboundValues, outboundValues] = await Promise.all([
      traffic ? dailyRows(transactionId, traffic, range, language) : new Map(),
      sessions ? dailyRows(transactionId, sessions, range, "all") : new Map(),
      inbound ? dailyRows(transactionId, inbound, range, language) : new Map(),
      outbound ? dailyRows(transactionId, outbound, range, language) : new Map()
    ]);
    const statuses = new Map([
      ["views", traffic ? groupCoverage(traffic, range) : "unknown"],
      ["sessions", sessions ? groupCoverage(sessions, range) : "unknown"],
      ["inbound", inbound ? groupCoverage(inbound, range) : "unknown"],
      ["outbound", outbound ? groupCoverage(outbound, range) : "unknown"]
    ]);
    return daysBetween(range.start, range.end).map((date) => {
      const row = { date };
      for (const [key, values] of [["views", trafficValues], ["sessions", sessionValues], ["inbound", inboundValues], ["outbound", outboundValues]]) {
        const status = statuses.get(key);
        row[key] = status === "complete" ? (values.has(date) ? values.get(date) : 0) : values.has(date) && status === "partial" ? null : null;
      }
      return row;
    });
  }

  async function firstPage(transactionId, range, state, reports, sources, published, confirmed) {
    const groups = groupedReports(reports);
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
      publicSummary: published?.groups ? published : undefined,
      versions: { configRevision: state.configRevision, dataRevision: state.dataRevision,
        sources: sources.map((source) => source.id).sort(), reports: reports.map((ref) => ({ id: ref.id, revision: ref.revision })) }
    };
  }

  async function continuation(transactionId, query, state, reports) {
    const cursor = decodeCursor(query.history);
    if (!cursor) return { statusCode: 400, payload: { error: "invalid-history-cursor" } };
    if (cursor.range.start !== query.start || cursor.range.end !== query.end || cursor.range.language !== query.language ||
        cursor.state?.configRevision !== state.configRevision || cursor.state?.dataRevision !== state.dataRevision) {
      return { statusCode: 409, payload: { error: "history-changed" } };
    }
    const group = groupedReports(reports).find((item) => item.sourceId === cursor.source && item.reportName === cursor.report);
    if (!group || group.sourceId === "personal-site" || digest(reportVersion(group.refs)) !== digest(cursor.refs)) {
      return { statusCode: 409, payload: { error: "history-changed" } };
    }
    const version = groupVersion(group, state,
      { start: query.start, end: query.end, language: query.language }, query.language);
    if (version !== cursor.version) return { statusCode: 409, payload: { error: "history-changed" } };
    const result = await historyReport(transactionId, group, query, query.language, cursor.position, true, state);
    if (!result.rows.length) return { statusCode: 400, payload: { error: "invalid-history-cursor" } };
    return { statusCode: 200, payload: result };
  }

  return async function handler(event) {
    const method = event?.requestContext?.http?.method ?? event?.httpMethod;
    if (method !== "GET" && method !== "HEAD") return { statusCode: 405, body: JSON.stringify({ error: "method-not-allowed" }) };
    const query = parseQuery(event, now());
    if (!query) return { statusCode: 400, body: JSON.stringify({ error: "invalid-date-range-or-language" }) };
    if (method === "HEAD") return { statusCode: 200, headers: { "cache-control": "no-store" }, body: "" };
    let published;
    try { published = await (readConfirmed ?? readPublished)(); } catch { published = null; }
    try {
      const payload = await withRead(async (transactionId) => {
        const state = await loadState(transactionId);
        const sources = await loadSources(transactionId);
        const reports = await loadReports(transactionId, query);
        if (query.history) return continuation(transactionId, query, state, reports);
        const confirmed = typeof readConfirmed === "function"
          ? await readConfirmed({ dataApi, transactionId, range: query, state, reports, sources })
          : null;
        return { statusCode: 200, payload: await firstPage(transactionId, query, state, reports, sources, published, confirmed) };
      });
      return { statusCode: payload.statusCode, headers: { "content-type": "application/json", "cache-control": "no-store" }, body: JSON.stringify(payload.payload) };
    } catch (error) {
      return { statusCode: error.code === "not_migrated" ? 503 : 500, headers: { "content-type": "application/json", "cache-control": "no-store" }, body: JSON.stringify({ error: error.code ?? "history-unavailable" }) };
    }
  };
}
// EOF
//
