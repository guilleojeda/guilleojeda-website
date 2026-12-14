/* Set-based read adapter for forecast cohorts. Daily facts remain in SQL. */

import aliasHelpers from "./audience-aliases.cjs";

const { normalizeOutboundSurface } = aliasHelpers;

import { readArticleViewObservations } from "./audience-sql-forecast-observations.mjs";

const DEFAULT_SCHEMA = "audience_catalog";
const MAX_ACTIVITIES = 500;
const MAX_PUBLICATIONS = 5000;
const MAX_WINDOWS_PER_QUERY = 80;
const MAX_RESPONSE_ROWS = 5000;
const ARTICLE_TYPES = new Set(["article", "newsletter"]);

function fail(code, message = code) { const error = new Error(message); error.code = code; return error; }
function isObject(value) { return Boolean(value) && typeof value === "object" && !Array.isArray(value); }
function dateValue(value) {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/u.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) ? value : null;
}
function addDays(value, count) { return new Date(Date.parse(`${value}T00:00:00Z`) + count * 86_400_000).toISOString().slice(0, 10); }
function localDate(value, timeZone) {
  if (dateValue(value)) return value;
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value)) || typeof timeZone !== "string") return null;
  try { return new Intl.DateTimeFormat("sv-SE", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(Date.parse(value))); }
  catch { return null; }
}
function dateInZone(now, timeZone) {
  const value = now instanceof Date ? now : new Date(now);
  if (Number.isNaN(value.getTime()) || typeof timeZone !== "string") return null;
  try { return new Intl.DateTimeFormat("sv-SE", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(value); }
  catch { return null; }
}
function canonicalTimeZone(value) {
  if (typeof value !== "string" || !value) return value;
  try { return new Intl.DateTimeFormat("en-US", { timeZone: value }).resolvedOptions().timeZone; }
  catch { return value; }
}
function pathOf(value) {
  if (typeof value !== "string" || value.length === 0) return null;
  try { const path = new URL(value).pathname || "/"; return path.length > 1 ? path.replace(/\/+$/u, "") || "/" : path; }
  catch { if (!value.startsWith("/")) return null; return value.length > 1 ? value.replace(/\/+$/u, "") || "/" : value; }
}
function safeIdentifier(value) {
  if (typeof value !== "string" || !/^[a-z_][a-z0-9_]*$/u.test(value)) throw fail("invalid_schema");
  return `"${value}"`;
}
function defaultTable(name) { return `${safeIdentifier(DEFAULT_SCHEMA)}.${safeIdentifier(name)}`; }
function awsValue(value) {
  if (value === null || value === undefined) return { isNull: true };
  if (typeof value === "boolean") return { booleanValue: value };
  if (typeof value === "number" && Number.isSafeInteger(value)) return { longValue: value };
  if (typeof value === "number") return { doubleValue: value };
  return { stringValue: String(value) };
}
function parameter(name, value) { return { name, value: awsValue(value) }; }
function unique(values) { return [...new Set(values.filter((value) => typeof value === "string" && value.length > 0))]; }
function inParameters(prefix, values) { return unique(values).map((value, index) => ({ name: `${prefix}_${index}`, value, placeholder: `:${prefix}_${index}` })); }
function sourceConfiguration(configuration, surface) {
  if (isObject(configuration?.ga4Selections) && Object.hasOwn(configuration.ga4Selections, surface)) {
    const selected = configuration.ga4Selections[surface];
    return isObject(selected) ? selected : { disabled: true };
  }
  const selected = configuration?.audienceHistory?.[surface]?.ga4;
  if (isObject(selected)) return selected;
  const source = (configuration?.sources ?? []).find((item) => item?.id === surface);
  return isObject(source?.selector) ? source.selector : isObject(source) ? source : {};
}
function effectivePublication(row) { return { id: row[0], source: row[1], language: row[2], publishedAt: row[3], url: row[4], presence: row[5], policy: row[6] }; }
function cteValues(rows, prefix, columns, parameters) {
  return rows.map((row, index) => `(${columns.map(({ key, type }) => {
    const name = `${prefix}_${index}_${key}`;
    parameters.push(parameter(name, row[key] ?? null));
    return `CAST(:${name} AS ${type})`;
  }).join(", ")})`).join(",\n");
}
function publicationCandidates(activities, publications, configuration, horizon, now) {
  const byActivity = new Map();
  const windows = [];
  for (const activity of activities.filter((item) => ARTICLE_TYPES.has(item?.type))) {
    const expected = sourceConfiguration(configuration, activity.surface);
    const timeZone = expected.timeZone ?? "UTC";
    const closedEnd = dateInZone(now, timeZone);
    const recordedSince = expected.backfillSince ?? expected.historyRecordedSince ?? expected.recordedSince;
    const candidates = publications.filter((publication) => publication.source === activity.surface && publication.language === activity.language).map((publication) => {
      const start = localDate(publication.publishedAt, timeZone);
      const end = start ? addDays(start, horizon - 1) : null;
      const path = pathOf(publication.url);
      let reason;
      if (!start) reason = "publication-date-invalid";
      else if (!dateValue(recordedSince) || start < recordedSince) reason = "before-history";
      else if (!end || !closedEnd || end > addDays(closedEnd, -3)) reason = "immature-window";
      else if (!path) reason = "content-path-invalid";
      return { activityId: activity.id, activity, publication, expected, timeZone, start, end, path, recordedSince, closedEnd, reason };
    });
    byActivity.set(activity.id, candidates);
    for (const candidate of candidates) if (!candidate.reason) windows.push({ activityId: activity.id, publicationId: candidate.publication.id,
      surfaceId: activity.surface, language: activity.language, path: candidate.path, start: candidate.start, end: candidate.end });
  }
  return { byActivity, windows };
}
function selectorRows(configuration, surfaces) {
  return unique(surfaces).map((surfaceId) => {
    const selected = sourceConfiguration(configuration, surfaceId);
    return { surfaceId, propertyId: selected.propertyId ?? null, hostname: selected.hostname ?? null,
      timeZone: selected.timeZone ? canonicalTimeZone(selected.timeZone) : null,
      recordedSince: selected.historyRecordedSince ?? selected.recordedSince ?? selected.backfillSince ?? null };
  });
}
function groupedRow(row) {
  return { family: row[0], activityId: row[1], publicationId: row[2], destination: row[0] === "outbound" ? normalizeOutboundSurface(row[3]) : row[3], value: row[4] === null ? null : Number(row[4]),
    totalDays: Number(row[5] ?? 0), completeDays: Number(row[6] ?? 0), partialDays: Number(row[7] ?? 0), unknownDays: Number(row[8] ?? 0),
    nullCount: Number(row[9] ?? 0), attributedDays: Number(row[10] ?? 0), observedAt: row[11] };
}
async function readPublications(read, table, surfaces) {
  const names = inParameters("surface", surfaces);
  if (!names.length) return [];
  const rows = await read(`SELECT id, source_id,
      CASE WHEN language_override_set THEN language_override ELSE origin_language END AS language,
      CASE WHEN published_at_override_set THEN published_at_override ELSE origin_published_at END AS published_at,
      CASE WHEN url_override_set THEN url_override ELSE origin_url END AS url, presence, policy
    FROM ${table("publication")}
    WHERE source_id IN (${names.map((item) => item.placeholder).join(", ")}) AND presence = 'present' AND policy <> 'exclude'
    ORDER BY source_id, id LIMIT ${MAX_PUBLICATIONS + 1}`,
  names.map(({ name, value }) => parameter(name, value)));
  if (rows.length > MAX_PUBLICATIONS) throw fail("result_too_large", "Publication read exceeded the bounded limit");
  return rows.map(effectivePublication).filter((publication) => publication.language && publication.url);
}

async function readGroupedCohorts(read, table, windows, selectors) {
  if (!windows.length) return [];
  const parameters = [];
  const windowSurfaces = new Set(windows.map(({ surfaceId }) => surfaceId));
  const selectorValues = cteValues(selectors.filter(({ surfaceId }) => windowSurfaces.has(surfaceId)), "s", [
    { key: "surfaceId", type: "text" }, { key: "propertyId", type: "text" }, { key: "hostname", type: "text" },
    { key: "timeZone", type: "text" }, { key: "recordedSince", type: "text" }
  ], parameters);
  const windowValues = cteValues(windows, "w", [
    { key: "activityId", type: "text" }, { key: "publicationId", type: "text" }, { key: "surfaceId", type: "text" },
    { key: "language", type: "text" }, { key: "path", type: "text" }, { key: "start", type: "date" }, { key: "end", type: "date" }
  ], parameters);
  const minDay = windows.reduce((value, item) => !value || item.start < value ? item.start : value, null);
  const maxDay = windows.reduce((value, item) => !value || item.end > value ? item.end : value, null);
  parameters.push(parameter("min_day", minDay), parameter("max_day", maxDay));
  const report = table("report");
  const scope = table("report_scope");
  const coverage = table("report_coverage");
  const path = table("publication_path");
  const traffic = table("daily_traffic");
  const outbound = table("daily_click");
  // Coverage is still needed to explain unverified routes. The fact scans
  // below can be skipped entirely when this batch has no attributable path.
  const sql = `
    WITH selectors(surface_id, property_id, hostname, time_zone, recorded_since) AS (VALUES ${selectorValues}),
    windows(activity_id, publication_id, surface_id, language, path, start_day, end_day) AS (VALUES ${windowValues}),
    source_days AS (
      SELECT s.surface_id, gs::date AS day FROM selectors s
      CROSS JOIN LATERAL generate_series(CAST(:min_day AS date), CAST(:max_day AS date), INTERVAL '1 day') gs
    ),
    report_candidates AS (
      SELECT r.id, r.slice_key, r.status, r.revision, r.observed_at, r.collected_at, r.qualifications,
        s.surface_id, s.report_kind, r.period_start, r.period_end,
        ROW_NUMBER() OVER (PARTITION BY s.surface_id, s.report_kind, r.slice_key
          ORDER BY r.revision DESC, r.collected_at DESC, r.id DESC) AS slice_rank
      FROM ${report} r JOIN ${scope} s ON s.id = r.scope_id JOIN selectors sel ON sel.surface_id = s.surface_id
      WHERE s.report_kind IN ('traffic', 'outbound')
        AND s.provider = 'ga4' AND s.definition_version = 1
        AND r.period_end > CAST(:min_day AS date) AND r.period_start <= CAST(:max_day AS date)
        AND (sel.property_id IS NULL OR s.selector->>'propertyId' = sel.property_id)
        AND (sel.hostname IS NULL OR s.selector->>'hostname' = sel.hostname)
        AND (sel.recorded_since IS NULL OR s.selector->>'recordedSince' IS NULL OR s.selector->>'recordedSince' = sel.recorded_since
          OR s.selector->>'historyRecordedSince' = sel.recorded_since OR s.selector->>'backfillSince' = sel.recorded_since)
        AND sel.time_zone IS NOT NULL AND s.time_zone = sel.time_zone
    ),
    reports AS (
      SELECT id, status, revision, observed_at, collected_at, qualifications, surface_id, report_kind, period_start, period_end
      FROM report_candidates WHERE slice_rank = 1
    ),
    report_day_candidates AS (
      SELECT sd.surface_id, sd.day, r.id, r.report_kind, r.revision, r.observed_at, r.collected_at,
        CASE WHEN COALESCE(r.qualifications->'partialDays', '[]'::jsonb) @> to_jsonb(ARRAY[to_char(sd.day, 'YYYY-MM-DD')]) THEN 'partial'
          WHEN r.status IN ('complete', 'partial') AND BOOL_OR(c.status = 'complete') THEN 'complete'
          WHEN BOOL_OR(c.status = 'partial') THEN 'partial' ELSE 'unknown' END AS coverage_status
      FROM source_days sd JOIN reports r ON r.surface_id = sd.surface_id
        AND sd.day >= r.period_start AND sd.day < r.period_end
      LEFT JOIN ${coverage} c ON c.report_id = r.id AND sd.day >= c.start_day AND sd.day < c.end_day
      GROUP BY sd.surface_id, sd.day, r.id, r.report_kind, r.revision, r.observed_at, r.collected_at, r.status, r.qualifications
    ),
    report_day_ranked AS (
      SELECT rdc.*, ROW_NUMBER() OVER (PARTITION BY surface_id, report_kind, day
        ORDER BY (coverage_status = 'complete') DESC, (coverage_status = 'partial') DESC,
          revision DESC, collected_at DESC, id DESC) AS day_rank
      FROM report_day_candidates rdc
    ),
    report_days AS MATERIALIZED (
      SELECT surface_id, day, id, report_kind, coverage_status, observed_at
      FROM report_day_ranked WHERE day_rank = 1
    ),
    window_paths AS MATERIALIZED (
      SELECT DISTINCT w.surface_id, w.publication_id, w.language, pp.path, pp.valid_start, pp.valid_end
      FROM windows w
      JOIN ${path} pp ON pp.surface_id = w.surface_id AND pp.publication_id = w.publication_id
        AND pp.valid_start IS NOT NULL AND pp.valid_end IS NOT NULL
        AND pp.valid_start <= w.end_day AND pp.valid_end > w.start_day
    ),
    window_days AS MATERIALIZED (
      SELECT w.activity_id, w.publication_id, w.surface_id, w.language, days.day::date AS day,
        EXISTS (SELECT 1 FROM window_paths p WHERE p.surface_id = w.surface_id AND p.publication_id = w.publication_id
          AND days.day >= p.valid_start AND days.day < p.valid_end) AS has_route
      FROM windows w
      CROSS JOIN LATERAL generate_series(w.start_day, w.end_day, INTERVAL '1 day') days(day)
    ),
    traffic_facts AS MATERIALIZED (
      SELECT t.report_id, t.day, t.language, t.path, SUM(t.views) AS views,
        COUNT(*) FILTER (WHERE t.views IS NULL) AS null_count
      FROM report_days rd JOIN ${traffic} t ON t.report_id = rd.id AND t.day = rd.day
      WHERE EXISTS (SELECT 1 FROM window_paths)
        AND rd.report_kind = 'traffic' AND rd.coverage_status = 'complete'
        AND EXISTS (SELECT 1 FROM window_paths p WHERE p.surface_id = rd.surface_id AND p.path = t.path AND p.language = t.language
          AND t.day >= p.valid_start AND t.day < p.valid_end)
      GROUP BY t.report_id, t.day, t.language, t.path
    ),
    traffic_attributed AS (
      SELECT tf.report_id, tf.day, tf.language, MAX(pp.publication_id) AS publication_id, tf.views, tf.null_count,
        COUNT(DISTINCT pp.publication_id) AS path_matches
      FROM traffic_facts tf
      JOIN report_days rd ON rd.id = tf.report_id AND rd.day = tf.day AND rd.report_kind = 'traffic'
      JOIN ${path} pp ON pp.surface_id = rd.surface_id AND pp.path = tf.path
        AND pp.valid_start IS NOT NULL AND pp.valid_end IS NOT NULL
        AND tf.day >= pp.valid_start AND tf.day < pp.valid_end
      GROUP BY tf.report_id, tf.day, tf.language, tf.path, tf.views, tf.null_count
    ),
    traffic_days AS (
      SELECT wd.activity_id, wd.publication_id, wd.day,
        CASE WHEN BOOL_OR(rd.coverage_status = 'complete') THEN 'complete'
          WHEN BOOL_OR(rd.coverage_status = 'partial') THEN 'partial' ELSE 'unknown' END AS coverage_status,
        COALESCE(SUM(CASE WHEN rd.coverage_status = 'complete' AND ta.path_matches = 1 THEN ta.views ELSE 0 END), 0) AS views,
        COALESCE(SUM(CASE WHEN rd.coverage_status = 'complete' AND ta.path_matches = 1 THEN ta.null_count ELSE 0 END), 0) AS null_count,
        wd.has_route, MAX(rd.observed_at) AS observed_at
      FROM window_days wd
      LEFT JOIN report_days rd ON rd.surface_id = wd.surface_id AND rd.report_kind = 'traffic' AND rd.day = wd.day
      LEFT JOIN traffic_attributed ta ON ta.report_id = rd.id AND ta.day = wd.day AND ta.language = wd.language AND ta.publication_id = wd.publication_id
      GROUP BY wd.activity_id, wd.publication_id, wd.day, wd.has_route
    ),
    traffic_grouped AS (
      SELECT activity_id, publication_id, NULL::text AS destination, SUM(views) AS value, COUNT(*) AS total_days,
        COUNT(*) FILTER (WHERE coverage_status = 'complete') AS complete_days,
        COUNT(*) FILTER (WHERE coverage_status = 'partial') AS partial_days,
        COUNT(*) FILTER (WHERE coverage_status = 'unknown') AS unknown_days, SUM(null_count) AS null_count,
        COUNT(*) FILTER (WHERE coverage_status = 'complete' AND has_route) AS attributed_days,
        MAX(observed_at) AS observed_at
      FROM traffic_days GROUP BY activity_id, publication_id
    ),
    outbound_facts AS MATERIALIZED (
      SELECT d.report_id, d.day, d.path, d.language, d.to_surface_id AS destination, SUM(d.clicks) AS value,
        COUNT(*) FILTER (WHERE d.clicks IS NULL) AS null_count
      FROM report_days rd JOIN ${outbound} d ON d.report_id = rd.id AND d.day = rd.day
      WHERE EXISTS (SELECT 1 FROM window_paths)
        AND rd.report_kind = 'outbound' AND rd.coverage_status = 'complete'
        AND EXISTS (SELECT 1 FROM window_paths p WHERE p.surface_id = rd.surface_id AND p.path = d.path AND p.language = d.language
          AND d.day >= p.valid_start AND d.day < p.valid_end)
      GROUP BY d.report_id, d.day, d.path, d.language, d.to_surface_id
    ),
    outbound_attributed AS (
      SELECT f.report_id, f.day, f.language, f.destination, MAX(pp.publication_id) AS publication_id, f.value, f.null_count,
        COUNT(DISTINCT pp.publication_id) AS path_matches
      FROM outbound_facts f
      JOIN report_days rd ON rd.id = f.report_id AND rd.day = f.day AND rd.report_kind = 'outbound'
      JOIN ${path} pp ON pp.surface_id = rd.surface_id AND pp.path = f.path
        AND pp.valid_start IS NOT NULL AND pp.valid_end IS NOT NULL
        AND f.day >= pp.valid_start AND f.day < pp.valid_end
      GROUP BY f.report_id, f.day, f.language, f.path, f.destination, f.value, f.null_count
    ),
    outbound_destinations AS (
      SELECT DISTINCT rd.surface_id, d.to_surface_id AS destination
      FROM report_days rd JOIN ${outbound} d ON d.report_id = rd.id AND d.day = rd.day
      WHERE EXISTS (SELECT 1 FROM window_paths)
        AND rd.report_kind = 'outbound' AND d.to_surface_id IS NOT NULL
        AND EXISTS (SELECT 1 FROM window_paths p WHERE p.surface_id = rd.surface_id)
    ),
    outbound_days AS (
      SELECT wd.activity_id, wd.publication_id, wd.day, od.destination,
        CASE WHEN BOOL_OR(rd.coverage_status = 'complete') THEN 'complete'
          WHEN BOOL_OR(rd.coverage_status = 'partial') THEN 'partial' ELSE 'unknown' END AS coverage_status,
        COALESCE(SUM(CASE WHEN rd.coverage_status = 'complete' AND f.path_matches = 1 THEN f.value ELSE 0 END), 0) AS value,
        COALESCE(SUM(CASE WHEN rd.coverage_status = 'complete' AND f.path_matches = 1 THEN f.null_count ELSE 0 END), 0) AS null_count,
        wd.has_route, MAX(rd.observed_at) AS observed_at
      FROM window_days wd JOIN outbound_destinations od ON od.surface_id = wd.surface_id
      LEFT JOIN report_days rd ON rd.surface_id = wd.surface_id AND rd.report_kind = 'outbound' AND rd.day = wd.day
      LEFT JOIN outbound_attributed f ON f.report_id = rd.id AND f.day = wd.day AND f.language = wd.language
        AND f.destination = od.destination AND f.publication_id = wd.publication_id
      GROUP BY wd.activity_id, wd.publication_id, wd.day, od.destination, wd.has_route
    ),
    outbound_grouped AS (
      SELECT activity_id, publication_id, destination, SUM(value) AS value, COUNT(*) AS total_days,
        COUNT(*) FILTER (WHERE coverage_status = 'complete') AS complete_days,
        COUNT(*) FILTER (WHERE coverage_status = 'partial') AS partial_days,
        COUNT(*) FILTER (WHERE coverage_status = 'unknown') AS unknown_days, SUM(null_count) AS null_count,
        COUNT(*) FILTER (WHERE coverage_status = 'complete' AND has_route) AS attributed_days,
        MAX(observed_at) AS observed_at
      FROM outbound_days GROUP BY activity_id, publication_id, destination
    )
    SELECT * FROM (
      SELECT 'traffic'::text, activity_id, publication_id, destination, value, total_days, complete_days, partial_days, unknown_days, null_count, attributed_days, observed_at FROM traffic_grouped
      UNION ALL
      SELECT 'outbound'::text, activity_id, publication_id, destination, value, total_days, complete_days, partial_days, unknown_days, null_count, attributed_days, observed_at FROM outbound_grouped
    ) grouped LIMIT ${MAX_RESPONSE_ROWS + 1}`;
  const rows = await read(sql, parameters);
  if (rows.length > MAX_RESPONSE_ROWS) throw fail("result_too_large", "Forecast cohort response exceeded the bounded limit");
  const merged = new Map();
  for (const row of rows.map(groupedRow)) {
    const key = `${row.family}\u0000${row.activityId}\u0000${row.publicationId}\u0000${row.destination ?? ""}`;
    const prior = merged.get(key);
    if (!prior) merged.set(key, row);
    else {
      prior.value = prior.value === null || row.value === null ? prior.value ?? row.value : prior.value + row.value;
      prior.totalDays = Math.max(prior.totalDays, row.totalDays);
      prior.completeDays = Math.max(prior.completeDays, row.completeDays);
      prior.partialDays = Math.max(prior.partialDays, row.partialDays);
      prior.unknownDays = Math.max(prior.unknownDays, row.unknownDays);
      prior.nullCount += row.nullCount;
      prior.attributedDays = Math.max(prior.attributedDays, row.attributedDays);
      prior.observedAt = prior.observedAt && row.observedAt ? (prior.observedAt > row.observedAt ? prior.observedAt : row.observedAt) : prior.observedAt ?? row.observedAt;
    }
  }
  return [...merged.values()];
}

function indexRows(rows, family) {
  const result = new Map();
  for (const row of rows.filter((item) => item.family === family)) {
    result.set(`${row.activityId}\u0000${row.publicationId}\u0000${row.destination ?? ""}`, row);
  }
  return result;
}
function completeAttributedWindow(row, horizon) {
  return row && row.totalDays === horizon && row.completeDays === horizon && row.attributedDays === horizon && row.nullCount === 0;
}
async function readForecastBaselines({ read, activities, configuration = {}, horizon, now = new Date(), table = defaultTable } = {}) {
  if (typeof read !== "function") throw fail("invalid_reader", "readForecastBaselines requires read(sql, parameters)");
  if (!Number.isInteger(horizon) || ![30, 365].includes(horizon)) throw fail("invalid_horizon");
  if (!Array.isArray(activities) || activities.length > MAX_ACTIVITIES) throw fail("invalid_activities");
  const articles = activities.filter((activity) => isObject(activity) && ARTICLE_TYPES.has(activity.type));
  const surfaces = unique([...articles.map((activity) => activity.surface), ...(configuration.sources ?? []).map((item) => item?.id)]);
  const publications = await readPublications(read, table, surfaces);
  const observationPublications = publications.map((publication) => ({ ...publication,
    timeZone: sourceConfiguration(configuration, publication.source).timeZone }));
  const articleObservations = await readArticleViewObservations({ read, table, publications: observationPublications, horizon, now });
  const { byActivity, windows } = publicationCandidates(articles, publications, configuration, horizon, now);
  const selectors = selectorRows(configuration, surfaces);
  const rows = [];
  for (let offset = 0; offset < windows.length; offset += MAX_WINDOWS_PER_QUERY) {
    rows.push(...await readGroupedCohorts(read, table, windows.slice(offset, offset + MAX_WINDOWS_PER_QUERY), selectors));
  }
  const traffic = indexRows(rows, "traffic");
  const baselines = new Map();
  const observedAssumptions = [];
  const compatibleWindows = [];
  for (const activity of articles) {
    const candidates = byActivity.get(activity.id) ?? [];
    const samples = [];
    const exclusions = [];
    const outboundRows = rows.filter((row) => row.family === "outbound" && row.activityId === activity.id);
    const outboundTotals = new Map();
    const rateExclusions = [];
    for (const candidate of candidates) {
      const { publication } = candidate;
      const observation = articleObservations.get(publication.id);
      if (observation?.sample) {
        samples.push({ ...observation.sample, publicationId: publication.id, source: observation.sample.source ?? "owner" });
      } else if (candidate.reason) {
        exclusions.push({ contentId: publication.url, publicationId: publication.id, reason: candidate.reason,
          ...(candidate.start ? { startDate: candidate.start, endDate: candidate.end } : {}) });
        for (const exclusion of observation?.exclusions ?? []) exclusions.push({ ...exclusion, publicationId: publication.id });
        continue;
      }
      const trafficRow = traffic.get(`${activity.id}\u0000${publication.id}\u0000`);
      const hasComparableTraffic = completeAttributedWindow(trafficRow, horizon);
      if (!observation?.sample && hasComparableTraffic) {
        samples.push({ contentId: publication.url, publicationId: publication.id, value: trafficRow.value, unit: "views",
          startDate: candidate.start, endDate: candidate.end, observedAt: trafficRow.observedAt, source: "ga4", path: candidate.path,
          attributedDays: trafficRow.attributedDays, unattributedDays: Math.max(0, trafficRow.totalDays - trafficRow.attributedDays) });
      } else if (!observation?.sample) {
        exclusions.push({ contentId: publication.url, publicationId: publication.id,
          reason: trafficRow?.completeDays === trafficRow?.totalDays && trafficRow?.attributedDays < trafficRow?.totalDays
            ? "attribution-unverified" : trafficRow?.completeDays > 0 ? "partial" : "history-unavailable",
          startDate: candidate.start, endDate: candidate.end,
          ...(trafficRow ? { completeDays: trafficRow.completeDays, totalDays: trafficRow.totalDays,
            ...(trafficRow.attributedDays !== undefined ? { attributedDays: trafficRow.attributedDays } : {}) } : {}) });
      }
      if (hasComparableTraffic) compatibleWindows.push({ activityId: activity.id, publicationId: publication.id,
        source: activity.surface, language: activity.language, start: candidate.start, end: addDays(candidate.end, 1) });
      for (const item of outboundRows.filter((row) => row.publicationId === publication.id)) {
        const key = item.destination;
        const current = outboundTotals.get(key) ?? { numerator: 0, denominator: 0, sampleSize: 0, knownNumerator: 0, knownSampleSize: 0 };
        if (completeAttributedWindow(item, horizon)) {
          current.knownNumerator += item.value ?? 0;
          current.knownSampleSize += 1;
          if (hasComparableTraffic) {
            current.numerator += item.value ?? 0;
            current.denominator += trafficRow.value ?? 0;
            current.sampleSize += 1;
            current.observedAt = item.observedAt;
          } else rateExclusions.push({ publicationId: publication.id, destination: key, reason: "missing-compatible-traffic",
            completeDays: trafficRow?.completeDays ?? 0, totalDays: trafficRow?.totalDays ?? horizon });
        } else rateExclusions.push({ publicationId: publication.id, destination: key, reason: "mismatched-coverage",
          completeDays: item.completeDays, totalDays: item.totalDays });
        outboundTotals.set(key, current);
      }
    }
    const outboundRates = [];
    for (const [destination, total] of outboundTotals) {
      if (total.sampleSize > 0 && total.denominator > 0) {
        const value = total.numerator / total.denominator;
        outboundRates.push({ destination, value, status: "complete", unit: "clicks-per-view", inputUnit: "views", outputUnit: "clicks",
          sampleSize: total.sampleSize, numerator: total.numerator, denominator: total.denominator, source: "ga4" });
        observedAssumptions.push({ activityId: activity.id, horizon, kind: "traffic-rate", source: activity.surface,
          destination, value, inputUnit: "views", outputUnit: "clicks",
          evidence: "Observed GA4 outbound clicks over the matching article-age cohort", basis: "observed-ga4" });
      } else if (total.knownSampleSize > 0) {
        outboundRates.push({ destination, value: null, status: "unknown", unit: "clicks-per-view", inputUnit: "views", outputUnit: "clicks",
          sampleSize: total.sampleSize, numerator: total.knownNumerator, denominator: total.sampleSize > 0 ? total.denominator : null,
          reason: "missing-compatible-denominator", source: "ga4" });
      }
    }
    const evidenceStart = samples.map((sample) => sample.startDate).filter(dateValue).sort()[0] ?? null;
    const evidenceEnd = samples.map((sample) => sample.endDate).filter(dateValue).sort().at(-1) ?? null;
    baselines.set(activity.id, {
      value: samples.length ? samples.reduce((sum, item) => sum + item.value, 0) / samples.length : null,
      status: samples.length ? "complete" : "unknown", unit: "views", sampleSize: samples.length,
      evidence: { horizon, ...(evidenceStart ? { startDate: evidenceStart } : {}), ...(evidenceEnd ? { endDate: evidenceEnd } : {}),
        sampleSize: samples.length, exclusionCount: exclusions.length,
        truncated: samples.length > 100 || exclusions.length > 100, samples: samples.slice(0, 100), exclusions: exclusions.slice(0, 100),
        ...(outboundRates.length ? { outboundRates } : {}), ...(rateExclusions.length ? { rateExclusions: rateExclusions.slice(0, 100) } : {}) }
    });
  }
  return { baselines, observedAssumptions, windows: compatibleWindows };
}

export { readForecastBaselines };
