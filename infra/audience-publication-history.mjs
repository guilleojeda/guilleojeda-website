import { confirmedOwnerPredicate, effectivePublicationLanguage, factLookupPathSql } from "./audience-temporal-attribution.mjs";
import { summarizeQuantity } from "./audience-measurement.cjs";
import { nativePathLookup } from "./audience-path-lookup.mjs";
import { coverageForDay } from "./audience-history-queries.mjs";

function invalid(message) {
  return Object.assign(new Error(message), { code: "invalid_publication_history" });
}
function calendarDay(value) {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/u.test(value) &&
    Number.isFinite(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
}

function argument(name, value) {
  return { name, value: value === undefined ? { isNull: true } : typeof value === "number"
    ? { longValue: value } : { stringValue: value } };
}

function responseRows(response) {
  return (response.records ?? []).map((record) => record.map((value) =>
    value.isNull ? null : value.stringValue ?? value.longValue ?? value.doubleValue ?? value.booleanValue));
}

function utcInstant(value) {
  if (value === null) return null;
  const timestamp = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d+)?$/u.test(value)
    ? `${value.replace(" ", "T")}Z` : value;
  return new Date(timestamp).toISOString();
}

export async function readPublicationHistory(command, dataApi) {
  const { publicationId, surfaceId, path, start, end, after, limit = 100 } = command;
  const bounded = (value) => typeof value === "string" && value.length > 0 && Buffer.byteLength(value) <= 1400;
  if (!calendarDay(start) || !calendarDay(end) || start >= end ||
      !Number.isSafeInteger(limit) || limit < 1 || limit > 200 || (publicationId === undefined
        ? !bounded(surfaceId) || !bounded(path) || !path.startsWith("/")
        : !bounded(publicationId) || surfaceId !== undefined || path !== undefined)) {
    throw invalid("Supply a publication ID or a surface and path, an exclusive end date, and a bounded page");
  }
  let lookupPath = null;
  if (publicationId === undefined) {
    try { lookupPath = nativePathLookup(path, { maxBytes: 1400 }); }
    catch { throw invalid("Supply a valid absolute path"); }
  }
  if (after !== undefined && (!Array.isArray(after) || after.length !== 6 || !calendarDay(after[0]) ||
      !after.slice(1, 5).every(bounded) || !Number.isSafeInteger(after[5]) || after[5] < 0 ||
      command.expectedDataRevision === undefined)) throw invalid("A later page requires the matching data revision and row key");
  const { transactionId } = await dataApi("BeginTransaction", {});
  if (!transactionId) throw invalid("Unable to read publication history");
  const read = async (sql, values = {}) => responseRows(await dataApi("ExecuteStatement", { transactionId, sql,
    parameters: Object.entries(values).map(([name, value]) => argument(name, value)) }));
  try {
    await read("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const [[revision]] = await read("SELECT data_revision FROM audience_catalog.catalog_state WHERE singleton");
    if (command.expectedDataRevision !== undefined && command.expectedDataRevision !== Number(revision)) {
      throw Object.assign(new Error("Publication history changed, start at the first page"), { code: "revision_conflict" });
    }
    const filter = publicationId === undefined
      ? "AND p.surface_id = :surface AND p.path = :path_lookup"
      : "AND p.publication_id = :id";
    const values = publicationId === undefined ? { surface: surfaceId, path_lookup: lookupPath } : { id: publicationId };
    const ownership = confirmedOwnerPredicate({
      surfaceParam: "s.surface_id",
      publicationParam: publicationId === undefined ? "p.publication_id" : ":id"
    });
    const factFilter = publicationId === undefined
      ? `AND s.surface_id = :surface AND ${factLookupPathSql({ factAlias: "t" })} = :path_lookup`
      : "AND p.publication_id = :id";
    const facts = `
      WITH facts AS (
        SELECT t.day, s.surface_id, t.path, p.publication_id, ${effectivePublicationLanguage()} AS language, 'views' AS unit,
               t.views AS value, t.report_id, t.id AS row_id, s.id AS scope_id,
               effective_coverage.status AS coverage, effective_coverage.partial_day
        FROM audience_catalog.report_scope s
        JOIN audience_catalog.report r ON r.scope_id = s.id
        JOIN audience_catalog.daily_traffic t ON t.report_id = r.id
        LEFT JOIN LATERAL (
          SELECT CASE
            WHEN count(*) = 0 THEN NULL
            WHEN count(*) FILTER (WHERE c.status = 'partial') > 0 THEN 'partial'
            WHEN count(*) FILTER (WHERE c.status = 'complete') = count(*) THEN 'complete'
            ELSE 'unknown'
          END AS status,
          EXISTS (
            SELECT 1
            FROM jsonb_array_elements_text(CASE
              WHEN jsonb_typeof(r.qualifications->'partialDays') = 'array' THEN r.qualifications->'partialDays'
              ELSE '[]'::jsonb
            END) partial_day(day)
            WHERE partial_day.day = t.day::text
          ) AS partial_day
          FROM audience_catalog.report_coverage c
          WHERE c.report_id = r.id AND t.day >= c.start_day AND t.day < c.end_day
        ) effective_coverage ON true
        LEFT JOIN audience_catalog.publication_path p ON ${ownership}
        LEFT JOIN audience_catalog.publication ap ON ap.id = p.publication_id
        WHERE s.report_kind = 'traffic' AND t.day >= CAST(:start AS date) AND t.day < CAST(:end AS date) ${factFilter}
      )`;
    // Scope is included per row so observations from independent selectors
    // are never totaled together. Pagination needs only the row count; each
    // row retains its own raw value and report coverage.
    const [[totalRows]] = await read(`${facts} SELECT count(*) FROM facts`, { ...values, start, end });
    const continuation = after ? `WHERE (day, surface_id, path, language, report_id, row_id) >
      (CAST(:day_key AS date), :surface_key, :path_key, :language_key, :report_key, :row_key)` : "";
    const keyParameters = after ? Object.fromEntries(["day", "surface", "path", "language", "report", "row"]
      .map((key, index) => [`${key}_key`, after[index]])) : {};
    const result = await read(`${facts} SELECT day, surface_id, path, publication_id, language, unit, value, report_id, row_id, scope_id, coverage, partial_day
      FROM facts ${continuation} ORDER BY day, surface_id, path, language, report_id, row_id LIMIT :limit`,
    { ...values, ...keyParameters, start, end, limit: limit + 1 });
    const associations = await read(`SELECT p.surface_id, p.path, p.publication_id, p.valid_start, p.valid_end, p.provenance, p.revision
      FROM audience_catalog.publication_path p WHERE (p.valid_start IS NULL OR p.valid_end IS NULL) ${filter}
      ORDER BY p.surface_id, p.path, p.id LIMIT :limit`, { ...values, limit });
    const observations = publicationId === undefined ? [] : await read(`
      SELECT id, metric, language, unit, period_start, period_end, as_of, observed_at, original_value,
             CASE WHEN correction_set THEN corrected_value ELSE original_value END, coverage
      FROM audience_catalog.observation
      WHERE publication_id = :id AND retired_at IS NULL
        AND COALESCE(period_start, (as_of AT TIME ZONE 'UTC')::date, (observed_at AT TIME ZONE 'UTC')::date) < CAST(:end AS date)
        AND COALESCE(period_end, (as_of AT TIME ZONE 'UTC')::date + 1, (observed_at AT TIME ZONE 'UTC')::date + 1) > CAST(:start AS date)
      ORDER BY observed_at DESC, id LIMIT :limit`, { id: publicationId, start, end, limit });
    await dataApi("CommitTransaction", { transactionId });
    const rows = result.slice(0, limit);
    const last = rows.at(-1);
    const next = result.length > limit ? [last[0], last[1], last[2], last[4], last[7], Number(last[8])] : null;
    return { dataRevision: Number(revision), totalRows: Number(totalRows), next,
      rows: rows.map(([day, surface, urlPath, id, language, unit, value, reportId, , scopeId, coverage, partialDay]) => {
        const rawValue = value === null ? null : Number(value);
        const effectiveCoverage = coverageForDay(coverage, partialDay === true);
        const quantity = summarizeQuantity({ selectedCount: 1, knownSum: rawValue, hasNull: rawValue === null,
          unassignedKnownSum: language === "unassigned" && rawValue !== null ? rawValue : 0,
          unassignedHasNull: language === "unassigned" && rawValue === null, language: language ?? "unassigned",
          coverage: effectiveCoverage, unit, absenceEntitled: false });
        return { date: day, surfaceId: surface, path: urlPath, publicationId: id, language, unit,
          value: rawValue, quantityStatus: quantity.quantityStatus, status: quantity.quantityStatus,
          reason: quantity.reasons[0] ?? null, coverage: effectiveCoverage, basis: "observed", reportId, scopeId };
      }),
      observations: observations.map(([id, metric, language, unit, periodStart, periodEnd, asOf, observedAt,
        originalValue, value, coverage]) => {
        const quantity = summarizeQuantity({ selectedCount: 1, knownSum: value === null ? null : Number(value), hasNull: value === null,
          unassignedKnownSum: language === "unassigned" && value !== null ? Number(value) : 0,
          unassignedHasNull: language === "unassigned" && value === null, language: language ?? "unassigned",
          coverage: coverage ?? "unknown", unit, absenceEntitled: false });
        return { id, metric, language, unit, periodStart, periodEnd,
          asOf: utcInstant(asOf), observedAt: utcInstant(observedAt),
          originalValue: originalValue === null ? null : Number(originalValue), value: quantity.value,
          quantityStatus: quantity.quantityStatus, status: quantity.quantityStatus, coverage, basis: "observed", reason: quantity.reasons[0] ?? null };
      }),
      uncertainAssociations: associations.map(([surface, urlPath, id, validStart, validEnd, provenance, routeRevision]) =>
        ({ surfaceId: surface, path: urlPath, publicationId: id, validStart, validEnd,
          provenance: provenance && typeof provenance === "object" ? provenance : JSON.parse(provenance ?? "{}"), revision: Number(routeRevision ?? 1) })) };
  } catch (error) {
    try { await dataApi("RollbackTransaction", { transactionId }); } catch { /* retain the original read failure */ }
    throw error;
  }
}
