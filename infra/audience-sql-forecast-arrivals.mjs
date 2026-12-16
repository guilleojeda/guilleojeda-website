import aliasHelpers from "./audience-aliases.cjs";
import measurement from "./audience-measurement.cjs";
import { confirmedOwnerPredicate, effectivePublicationLanguage } from "./audience-temporal-attribution.mjs";
import { canonicalGa4ComparableSelector, canonicalGa4TimeZone, ga4SelectorSqlExpression } from "./audience-ga4-semantic-selector.mjs";

const { SURFACE_ALIASES, normalizeInboundSurface } = aliasHelpers;

/*
 * Read-only GA4 arrival evidence for the phase 4 forecast.
 *
 * daily_arrival records a destination landing path and a source surface.  It
 * does not identify the referring publication, so this reader keeps arrivals
 * separate from publication-level outbound clicks and never emits a rate.
 * The caller owns the REPEATABLE READ READ ONLY transaction.
 */

const MAX_ACTIVITIES = 500;
const MAX_WINDOWS = 5_000;
const MAX_RESPONSE_ROWS = 5_000;
const ARTICLE_TYPES = new Set(["article", "newsletter"]);
const LANGUAGES = new Set(["en", "es"]);

function fail(code, message = code) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function isObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function dateValue(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) return null;
  const time = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value ? value : null;
}

function daysBetween(start, end) {
  return Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86_400_000);
}

function nextDay(value) {
  return new Date(Date.parse(`${value}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
}

function jsonValue(value, fallback = null) {
  if (value === null || value === undefined) return fallback;
  if (typeof value === "object") return value;
  try { return JSON.parse(value); } catch { return fallback; }
}

function dayIntervals(days) {
  const ordered = [...new Set((Array.isArray(days) ? days : []).map(dateValue).filter(Boolean))].sort();
  const intervals = [];
  for (const day of ordered) {
    const current = intervals.at(-1);
    if (current && day <= current.endExclusive) current.endExclusive = nextDay(day);
    else intervals.push({ start: day, endExclusive: nextDay(day) });
  }
  return intervals;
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

function cteValues(rows, prefix, columns, parameters) {
  return rows.map((row, index) => `(${columns.map(({ key, type }) => {
    const name = `${prefix}_${index}_${key}`;
    parameters.push(parameter(name, row[key] ?? null));
    return `CAST(:${name} AS ${type})`;
  }).join(", ")})`).join(",\n");
}

function selectionFor(configuration, source) {
  const selection = configuration?.ga4Selections?.[source] ?? configuration?.audienceHistory?.[source]?.ga4 ??
    (configuration?.sources ?? []).find((item) => item?.id === source)?.selector;
  if (!isObject(selection)) return null;
  const timeZone = canonicalGa4TimeZone(selection.timeZone ?? selection.timezone);
  if (typeof selection.propertyId !== "string" || !/^\d+$/u.test(selection.propertyId) ||
      typeof selection.hostname !== "string" || !selection.hostname || !timeZone) return null;
  const canonical = canonicalGa4ComparableSelector(selection);
  return {
    source,
    propertyId: selection.propertyId,
    hostname: selection.hostname,
    timeZone,
    recordedSince: selection.backfillSince ?? selection.historyRecordedSince ?? selection.recordedSince,
    selectorJson: JSON.stringify(canonical)
  };
}

function normalizeWindows(windows, activities, configuration, horizon) {
  if (!Array.isArray(windows) || windows.length > MAX_WINDOWS) throw fail("invalid_windows");
  const activityBySourceLanguage = new Map(activities
    .filter((activity) => isObject(activity) && ARTICLE_TYPES.has(activity.type) &&
      typeof activity.id === "string" && typeof activity.surface === "string" && LANGUAGES.has(activity.language))
    .map((activity) => [`${activity.surface}\u0000${activity.language}`, activity]));
  const result = [];
  const seen = new Set();
  for (const window of windows) {
    if (!isObject(window) || typeof window.source !== "string" || !window.source ||
        !LANGUAGES.has(window.language)) throw fail("invalid_window");
    const start = dateValue(window.start);
    const end = dateValue(window.end);
    if (!start || !end || end <= start) throw fail("invalid_window");
    if (daysBetween(start, end) !== horizon) throw fail("invalid_window_horizon");
    const activity = activityBySourceLanguage.get(`${window.source}\u0000${window.language}`);
    const selection = selectionFor(configuration, window.source);
    if (!activity || !selection || (dateValue(selection.recordedSince) && start < selection.recordedSince)) continue;
    const key = `${activity.id}\u0000${window.source}\u0000${window.language}\u0000${start}\u0000${end}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push({ activityId: activity.id, source: window.source, language: window.language, start, end });
  }
  return result;
}

function evidenceFromRow(row, configuration) {
  const captureStatus = row[5];
  const nullRows = Number(row[10] ?? 0);
  const rawValue = row[4] === null ? null : Number(row[4]);
  const selectedCount = Number(row[14] ?? 0);
  const unassignedKnownSum = Number(row[15] ?? 0);
  const unassignedHasNull = row[16] === true || row[16] === "true";
  const quantity = measurement.summarizeQuantity({ unit: "sessions", knownSum: rawValue,
    language: row[3], selectedCount, hasNull: nullRows > 0,
    unassignedKnownSum, unassignedHasNull,
    coverage: captureStatus === "complete" ? "complete" : captureStatus === "partial" ? "partial" : "unknown",
    absenceEntitled: captureStatus === "complete" && selectedCount === 0 && nullRows === 0 &&
      unassignedKnownSum === 0 && !unassignedHasNull });
  const source = normalizeInboundSurface(row[2]);
  const flattenLanguageBases = (value) => Array.isArray(value) ? value.flatMap(flattenLanguageBases) : value;
  const languageBases = [...new Set(flattenLanguageBases(jsonValue(row[18], []))
    .filter((value) => typeof value === "string" && value.length > 0))].sort();
  const context = {
    languageRole: "landing-content",
    population: { kind: "destination-referral-sessions", source, destination: row[1], referringArticle: "unidentified" },
    languageBases,
    languageBasis: languageBases.length === 1 ? languageBases[0] : languageBases.length > 1 ? "mixed" : "selection",
  };
  if (row[17] !== undefined) {
    context.timeZone = row[17] ?? null;
    context.windowTimeZone = selectionFor(configuration, source)?.timeZone ?? null;
  }
  if (row[19] !== undefined) context.period = { intervals: dayIntervals(jsonValue(row[19], [])) };
  return {
    destination: row[1],
    source,
    language: row[3],
    value: quantity.value,
    unit: "sessions",
    status: quantity.status,
    quantityStatus: quantity.quantityStatus,
    basis: quantity.basis,
    coverage: captureStatus,
    ...context,
    ...(quantity.reasons?.length ? { reasons: quantity.reasons } : {}),
    expectedDays: Number(row[6] ?? 0),
    completeDays: Number(row[7] ?? 0),
    partialDays: Number(row[8] ?? 0),
    unknownDays: Number(row[9] ?? 0),
    ...(nullRows ? { nullRows } : {}),
    ...(row[11] ? { observedAt: row[11] } : {}),
    ...(row[12] ? { startDate: row[12] } : {}),
    ...(row[13] ? { endExclusive: row[13] } : {}),
    reason: captureStatus === "complete"
      ? "arrival-lacks-article-attribution"
      : captureStatus === "partial"
        ? "arrival-coverage-partial-and-lacks-article-attribution"
        : "arrival-coverage-missing"
  };
}

/**
 * Return Map(activityId, Map(destination, evidence)) for bounded, closed
 * source-language article-age windows.  A value is source-level sessions,
 * never a publication-level numerator or publication rate.
 */
export async function readForecastArrivals({
  read,
  table,
  activities = [],
  configuration = {},
  horizon,
  windows = []
} = {}) {
  if (typeof read !== "function") throw fail("invalid_reader");
  if (typeof table !== "function") throw fail("invalid_table");
  if (!Number.isInteger(horizon) || ![30, 365].includes(horizon)) throw fail("invalid_horizon");
  if (!Array.isArray(activities) || activities.length > MAX_ACTIVITIES) throw fail("invalid_activities");

  const articleActivities = activities.filter((activity) => isObject(activity) && ARTICLE_TYPES.has(activity.type) &&
    typeof activity.id === "string" && typeof activity.surface === "string" && LANGUAGES.has(activity.language));
  const result = new Map(articleActivities.map((activity) => [activity.id, new Map()]));
  const validWindows = normalizeWindows(windows, articleActivities, configuration, horizon);
  if (!validWindows.length) return result;

  // Include configured destinations even when they have no article activity in
  // this request.  A complete empty report can then establish a measured zero.
  const surfaces = [...new Set([
    ...Object.keys(configuration?.ga4Selections ?? {}),
    ...validWindows.map(({ source }) => source)
  ])].map((source) => selectionFor(configuration, source)).filter(Boolean);
  if (!surfaces.length) return result;

  const parameters = [];
  const selectorValues = cteValues(surfaces, "selector", [
    { key: "source", type: "text" }, { key: "propertyId", type: "text" },
    { key: "hostname", type: "text" }, { key: "timeZone", type: "text" },
    { key: "selectorJson", type: "jsonb" }
  ], parameters);
  const windowValues = cteValues(validWindows, "window", [
    { key: "activityId", type: "text" }, { key: "source", type: "text" },
    { key: "language", type: "text" }, { key: "start", type: "date" }, { key: "end", type: "date" }
  ], parameters);
  const minDay = validWindows.reduce((value, item) => !value || item.start < value ? item.start : value, null);
  const maxDay = validWindows.reduce((value, item) => !value || item.end > value ? item.end : value, null);
  parameters.push(parameter("min_day", minDay), parameter("max_day", maxDay));
  const selectedSources = new Set(validWindows.map(({ source }) => source));
  const sourceAliases = [...SURFACE_ALIASES.entries()]
    .filter(([, canonical]) => selectedSources.has(canonical))
    .flatMap(([raw, canonical]) => raw.includes(".")
      ? [{ raw, canonical }, { raw: `www.${raw}`, canonical }]
      : [{ raw, canonical }]);
  for (const source of selectedSources) if (!sourceAliases.some((item) => item.raw === source)) sourceAliases.push({ raw: source, canonical: source });
  const sourceAliasValues = cteValues(sourceAliases, "source_alias", [
    { key: "canonical", type: "text" }, { key: "raw", type: "text" }
  ], parameters);
  const arrivalOwner = confirmedOwnerPredicate({ pathAlias: "arrivalPath", factAlias: "a",
    surfaceParam: "rd.destination", publicationParam: "arrivalPath.publication_id", factPath: "landing_path" });
  const arrivalLanguage = effectivePublicationLanguage({ factAlias: "a", publicationAlias: "arrivalPublication" });

  const report = table("report");
  const scope = table("report_scope");
  const coverage = table("report_coverage");
  const arrival = table("daily_arrival");
  const sql = `
    WITH selectors(surface_id, property_id, hostname, time_zone, selector_json) AS (VALUES ${selectorValues}),
    source_aliases(canonical, raw) AS (VALUES ${sourceAliasValues}),
    windows(activity_id, source, language, start_day, end_day) AS (VALUES ${windowValues}),
    window_days AS (
      SELECT w.activity_id, w.source, w.language, w.start_day, w.end_day, gs::date AS day
      FROM windows w
      CROSS JOIN LATERAL generate_series(w.start_day, w.end_day - 1, INTERVAL '1 day') gs
    ),
    source_days AS (
      SELECT DISTINCT activity_id, source, language, start_day, end_day, day FROM window_days
    ),
    needed_days AS (
      SELECT DISTINCT day FROM source_days
    ),
    report_candidates AS (
      SELECT r.id, r.status, r.revision, r.observed_at, r.collected_at, r.qualifications,
        s.surface_id AS destination, s.time_zone AS destination_time_zone, r.period_start, r.period_end
      FROM ${report} r
      JOIN ${scope} s ON s.id = r.scope_id
      JOIN selectors sel ON sel.surface_id = s.surface_id
      WHERE s.provider = 'ga4'
        AND s.report_kind = 'inbound'
        AND s.definition_version = 1
        AND r.period_end > CAST(:min_day AS date)
        AND r.period_start <= CAST(:max_day AS date)
        AND s.selector->>'propertyId' = sel.property_id
        AND s.selector->>'hostname' = sel.hostname
        AND ${ga4SelectorSqlExpression("s.selector")} = sel.selector_json
        AND s.time_zone = sel.time_zone
    ),
    destination_scopes AS (
      -- A destination is admitted only when an authorized inbound report
      -- overlaps this exact article-age window.  The later LEFT JOIN then
      -- retains a missing day inside that scope as unknown evidence.
      SELECT DISTINCT w.activity_id, w.source, w.language, w.start_day, w.end_day,
        rc.destination, rc.destination_time_zone
      FROM windows w
      JOIN report_candidates rc ON rc.period_end > w.start_day AND rc.period_start < w.end_day
    ),
    source_destination_days AS (
      -- DISTINCT is intentional: overlapping publication windows must not
      -- count one source/destination day twice.
      SELECT DISTINCT sd.activity_id, sd.source, sd.language, sd.day, ds.destination,
        ds.destination_time_zone
      FROM source_days sd
      JOIN destination_scopes ds ON ds.activity_id = sd.activity_id
        AND ds.source = sd.source AND ds.language = sd.language
        AND ds.start_day = sd.start_day AND ds.end_day = sd.end_day
    ),
    report_day_candidates AS (
      SELECT d.day, rc.id, rc.destination, rc.status, rc.revision,
        rc.observed_at, rc.collected_at, rc.qualifications,
        CASE
          -- A report header may be partial because another segment is
          -- partial.  The selected day is still complete when its own
          -- coverage segment is complete.  Failed or unknown headers never
          -- become complete merely because a stale segment exists.
          WHEN rc.status IN ('complete', 'partial') AND COALESCE(BOOL_OR(c.status = 'complete'), false)
            AND NOT (COALESCE(rc.qualifications->'partialDays', '[]'::jsonb) ? CAST(d.day AS text)) THEN 'complete'
          WHEN rc.status IN ('complete', 'partial') AND (COALESCE(BOOL_OR(c.status = 'partial'), false)
            OR (COALESCE(rc.qualifications->'partialDays', '[]'::jsonb) ? CAST(d.day AS text))) THEN 'partial'
          ELSE 'unknown'
        END AS coverage_status
      FROM needed_days d
      JOIN report_candidates rc ON d.day >= rc.period_start AND d.day < rc.period_end
      LEFT JOIN ${coverage} c ON c.report_id = rc.id AND d.day >= c.start_day AND d.day < c.end_day
      GROUP BY d.day, rc.id, rc.destination, rc.status, rc.revision, rc.observed_at, rc.collected_at, rc.qualifications
    ),
    report_day_ranked AS (
      SELECT rdc.*,
        ROW_NUMBER() OVER (PARTITION BY destination, day
          ORDER BY (coverage_status = 'complete') DESC,
            (coverage_status = 'partial') DESC, revision DESC,
            collected_at DESC, id DESC) AS day_rank
      FROM report_day_candidates rdc
    ),
    report_days AS (
      SELECT day, id, destination, coverage_status, observed_at
      FROM report_day_ranked WHERE day_rank = 1
    ),
    arrival_facts AS (
      SELECT a.report_id, a.day, ${arrivalLanguage} AS language, sa.canonical AS source,
        SUM(a.sessions) AS value,
        COUNT(*) AS selected_count,
        COUNT(*) FILTER (WHERE a.sessions IS NULL) AS null_rows,
        COALESCE(jsonb_agg(DISTINCT COALESCE(a.language_basis, 'legacy')
          ORDER BY COALESCE(a.language_basis, 'legacy')), '[]'::jsonb) AS language_bases
      FROM ${arrival} a
      JOIN report_days rd ON rd.id = a.report_id AND rd.day = a.day
      JOIN source_aliases sa ON lower(trim(a.from_surface_id)) = sa.raw
      LEFT JOIN ${table("publication_path")} arrivalPath ON ${arrivalOwner}
      LEFT JOIN ${table("publication")} arrivalPublication ON arrivalPublication.id = arrivalPath.publication_id
      WHERE a.day >= CAST(:min_day AS date)
        AND a.day < CAST(:max_day AS date)
        AND a.from_surface_id IS NOT NULL
      GROUP BY a.report_id, a.day, ${arrivalLanguage}, sa.canonical
    ),
    arrival_unknown AS (
      SELECT report_id, day, source,
        SUM(CASE WHEN language = 'unassigned' AND value IS NOT NULL THEN value ELSE 0 END) AS unassigned_known_sum,
        BOOL_OR(language = 'unassigned' AND null_rows > 0) AS unassigned_has_null
      FROM arrival_facts GROUP BY report_id, day, source
    ),
    daily AS (
      SELECT sd.activity_id, sd.source, sd.language, sd.day,
        sd.destination, sd.destination_time_zone,
        COALESCE(rd.coverage_status, 'unknown') AS coverage_status,
        af.value AS value,
        COALESCE(af.selected_count, 0) AS selected_count,
        COALESCE(af.null_rows, 0) AS null_rows,
        COALESCE(af.language_bases, '[]'::jsonb) AS language_bases,
        COALESCE(au.unassigned_known_sum, 0) AS unassigned_known_sum,
        COALESCE(au.unassigned_has_null, false) AS unassigned_has_null,
        rd.observed_at
      FROM source_destination_days sd
      LEFT JOIN report_days rd ON rd.day = sd.day AND rd.destination = sd.destination
      LEFT JOIN arrival_facts af ON af.report_id = rd.id
        AND af.day = sd.day AND af.source = sd.source AND af.language = sd.language
      LEFT JOIN arrival_unknown au ON au.report_id = rd.id AND au.day = sd.day AND au.source = sd.source
    ),
    grouped AS (
      SELECT activity_id, destination, source, language, destination_time_zone,
        CASE
          WHEN COUNT(*) FILTER (WHERE daily.coverage_status = 'unknown') > 0 THEN 'unknown'
          WHEN COUNT(*) FILTER (WHERE daily.coverage_status = 'partial') > 0 THEN 'partial'
          ELSE 'complete'
        END AS status,
        SUM(daily.value) AS value,
        COUNT(*) AS expected_days,
        COUNT(*) FILTER (WHERE daily.coverage_status = 'complete') AS complete_days,
        COUNT(*) FILTER (WHERE daily.coverage_status = 'partial') AS partial_days,
        COUNT(*) FILTER (WHERE daily.coverage_status = 'unknown') AS unknown_days,
        SUM(daily.null_rows) AS null_rows,
        SUM(daily.selected_count) AS selected_count,
        SUM(daily.unassigned_known_sum) AS unassigned_known_sum,
        BOOL_OR(daily.unassigned_has_null) AS unassigned_has_null,
        MAX(daily.observed_at) AS observed_at,
        MIN(daily.day) AS start_date,
        MAX(daily.day) + 1 AS end_exclusive,
        COALESCE(jsonb_agg(daily.language_bases), '[]'::jsonb) AS language_bases,
        jsonb_agg(DISTINCT to_char(day, 'YYYY-MM-DD') ORDER BY to_char(day, 'YYYY-MM-DD')) AS admitted_days
      FROM daily
      GROUP BY daily.activity_id, daily.destination, daily.source, daily.language, daily.destination_time_zone
    )
    SELECT activity_id, destination, source, language, value, status,
      expected_days, complete_days, partial_days, unknown_days, null_rows,
      observed_at, start_date, end_exclusive, selected_count,
      unassigned_known_sum, unassigned_has_null, destination_time_zone,
      language_bases, admitted_days
    FROM grouped
    ORDER BY activity_id, destination
    LIMIT ${MAX_RESPONSE_ROWS + 1}`;

  const rows = await read(sql, parameters);
  if (!Array.isArray(rows)) throw fail("invalid_reader_result");
  if (rows.length > MAX_RESPONSE_ROWS) throw fail("result_too_large");
  for (const row of rows) {
    if (!Array.isArray(row) || typeof row[0] !== "string" || typeof row[1] !== "string") continue;
    const byDestination = result.get(row[0]);
    if (!byDestination) continue;
    const evidence = evidenceFromRow(row, configuration);
    if (byDestination.has(row[1])) throw fail("duplicate_arrival_evidence");
    byDestination.set(row[1], evidence);
  }
  return result;
}
