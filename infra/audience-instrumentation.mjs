/* Shared content-instrumentation evidence evaluation.
 * A section is a subtree with a slash boundary. A paths[] entry is exact.
 * Claims and exceptions use half-open dates. An exception with one or both
 * dates omitted inherits the containing claim's bounds.
 */

function object(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function normalizePath(value) {
  if (typeof value !== "string" || !value || !value.startsWith("/")) return null;
  if (value === "/") return "/";
  return value.replace(/\/+$/u, "") || "/";
}

function claimsFrom(qualificationsOrClaims) {
  if (Array.isArray(qualificationsOrClaims)) return qualificationsOrClaims;
  if (object(qualificationsOrClaims) && Array.isArray(qualificationsOrClaims.instrumentation)) {
    return qualificationsOrClaims.instrumentation;
  }
  return [];
}

function dateApplies(start, end, day) {
  return typeof day === "string" && typeof start === "string" && typeof end === "string" && day >= start && day < end;
}

function scopeMatches(scope, exact, path) {
  if (exact) return path === scope;
  return scope === "/" || path === scope || path.startsWith(`${scope}/`);
}

function specificity(scope, exact) {
  return scope.length * 2 + (exact ? 1 : 0);
}

function claimScopes(claim) {
  const result = [];
  const section = normalizePath(claim?.section);
  if (section) result.push({ scope: section, exact: false });
  else if (Array.isArray(claim?.paths)) {
    for (const path of claim.paths) {
      const normalized = normalizePath(path);
      if (normalized) result.push({ scope: normalized, exact: true });
    }
  }
  return result;
}

function exceptionScopes(exception) {
  const result = [];
  const exact = normalizePath(exception?.path);
  const section = normalizePath(exception?.section);
  if (exact) result.push({ scope: exact, exact: true });
  if (section) result.push({ scope: section, exact: false });
  return result;
}

function candidateRows(qualificationsOrClaims, path, day) {
  const rows = [];
  for (const claim of claimsFrom(qualificationsOrClaims)) {
    if (!object(claim)) continue;
    const claimStart = typeof claim.start === "string" ? claim.start : null;
    const claimEnd = typeof claim.end === "string" ? claim.end : null;
    if (!dateApplies(claimStart, claimEnd, day)) continue;
    const scopes = claimScopes(claim).filter(({ scope, exact }) => scopeMatches(scope, exact, path));
    if (!scopes.length) continue;
    for (const scope of scopes) {
      const claimSpecificity = specificity(scope.scope, scope.exact);
      if (claim.exhaustive === true) rows.push({ specificity: claimSpecificity, blocked: false });
      else if (claim.exhaustive === false) rows.push({ specificity: claimSpecificity, blocked: true });
      if (!Array.isArray(claim.exceptions)) continue;
      for (const exception of claim.exceptions) {
        if (!object(exception)) continue;
        const exceptionStart = typeof exception.start === "string" ? exception.start : claimStart;
        const exceptionEnd = typeof exception.end === "string" ? exception.end : claimEnd;
        if (!dateApplies(exceptionStart, exceptionEnd, day)) continue;
        for (const exceptionScope of exceptionScopes(exception)) {
          if (scopeMatches(exceptionScope.scope, exceptionScope.exact, path)) {
            rows.push({ specificity: Math.max(specificity(exceptionScope.scope, exceptionScope.exact), claimSpecificity), blocked: true });
          }
        }
      }
    }
  }
  return rows;
}

export function instrumentationCoverage(qualificationsOrClaims, path, day) {
  const normalizedPath = normalizePath(path);
  if (!normalizedPath) return { covered: false, vetoed: false };
  const candidates = candidateRows(qualificationsOrClaims, normalizedPath, day);
  if (!candidates.length) return { covered: false, vetoed: false };
  const strongest = Math.max(...candidates.map((candidate) => candidate.specificity));
  const selected = candidates.filter((candidate) => candidate.specificity === strongest);
  return { covered: selected.every((candidate) => !candidate.blocked), vetoed: selected.some((candidate) => candidate.blocked) };
}


function normalizedPathSql(expression) {
  return `(CASE
    WHEN ${expression} IS NULL OR ${expression} = '' OR left(${expression}, 1) <> '/' THEN NULL
    WHEN ${expression} = '/' THEN '/'
    ELSE COALESCE(NULLIF(regexp_replace(${expression}, '/+$', ''), ''), '/') END)`;
}

function candidateMatchSql({ candidateAlias, pathSql, daySql, pathNormalized = false } = {}) {
  if (typeof candidateAlias !== "string" || typeof pathSql !== "string" || typeof daySql !== "string" || typeof pathNormalized !== "boolean") {
    throw new TypeError("instrumentationCoverageMatchSql requires SQL expressions");
  }
  const pathMatch = candidatePathMatchSql({ candidateAlias, pathSql, pathNormalized });
  const dateMatch = candidateDateMatchSql({ candidateAlias, daySql });
  return `(${dateMatch} AND ${pathMatch})`;
}

function candidatePathMatchSql({ candidateAlias, pathSql, pathNormalized = false } = {}) {
  if (typeof candidateAlias !== "string" || typeof pathSql !== "string" || typeof pathNormalized !== "boolean") {
    throw new TypeError("instrumentationCoveragePathMatchSql requires SQL expressions");
  }
  const normalizedPath = pathNormalized ? `(${pathSql})` : normalizedPathSql(pathSql);
  const scope = `${candidateAlias}.scope`;
  const exact = `${candidateAlias}.exact`;
  const parentScope = `${candidateAlias}.parent_scope`;
  const parentExact = `${candidateAlias}.parent_exact`;
  return `(${normalizedPath} IS NOT NULL AND ((${parentExact} IS NULL OR (${parentExact} AND ${normalizedPath} = ${parentScope}) OR
      (NOT ${parentExact} AND (${parentScope} = '/' OR ${normalizedPath} = ${parentScope} OR starts_with(${normalizedPath}, ${parentScope} || '/')))) AND ((${exact} AND ${normalizedPath} = ${scope}) OR
      (NOT ${exact} AND (${scope} = '/' OR ${normalizedPath} = ${scope} OR starts_with(${normalizedPath}, ${scope} || '/'))))))`;
}

function candidateDateMatchSql({ candidateAlias, daySql } = {}) {
  if (typeof candidateAlias !== "string" || typeof daySql !== "string") {
    throw new TypeError("instrumentationCoverageDateMatchSql requires SQL expressions");
  }
  const parentScope = `${candidateAlias}.parent_scope`;
  const parentDateMatch = `(${parentScope} IS NULL OR (${daySql} >= ${candidateAlias}.parent_start_day AND ${daySql} < ${candidateAlias}.parent_end_day))`;
  return `(${daySql} >= ${candidateAlias}.start_day AND ${daySql} < ${candidateAlias}.end_day AND ${parentDateMatch})`;
}

/* Keep the path and date predicates separate for set-based callers. */
export function instrumentationCoveragePathMatchSql({ candidateAlias, pathSql, pathNormalized = false } = {}) {
  return candidatePathMatchSql({ candidateAlias, pathSql, pathNormalized });
}

export function instrumentationCoverageDateMatchSql({ candidateAlias, daySql } = {}) {
  return candidateDateMatchSql({ candidateAlias, daySql });
}

/* Expand report qualifications once into claim/scope/exception candidates.
 * sourceFromSql is optional for the scalar helper and names a relation of
 * report_id plus qualifications for set-based cohort evaluation.
 */
export function instrumentationCoverageExpansionSql({ qualificationsSql, reportIdSql, sourceFromSql, prefix = "instrumentation_" } = {}) {
  if (typeof qualificationsSql !== "string" || reportIdSql !== undefined && typeof reportIdSql !== "string" ||
      sourceFromSql !== undefined && typeof sourceFromSql !== "string" || typeof prefix !== "string" || !prefix) {
    throw new TypeError("instrumentationCoverageExpansionSql requires SQL expressions");
  }
  const claimsSql = `CASE
    WHEN jsonb_typeof(CAST(${qualificationsSql} AS jsonb)) = 'array' THEN CAST(${qualificationsSql} AS jsonb)
    WHEN jsonb_typeof(CAST(${qualificationsSql} AS jsonb)->'instrumentation') = 'array' THEN CAST(${qualificationsSql} AS jsonb)->'instrumentation'
    ELSE '[]'::jsonb END`;
  const reportId = reportIdSql === undefined ? "NULL::text" : reportIdSql;
  const fromSql = sourceFromSql === undefined ? "" : ` FROM ${sourceFromSql}`;
  const name = (suffix) => `${prefix}${suffix}`;
  const source = name("source");
  const claimRows = name("claim_rows");
  const claimScopes = name("claim_scopes");
  const matchingScopes = name("matching_scopes");
  const baseCandidates = name("base_candidates");
  const exceptionCandidates = name("exception_candidates");
  const candidates = name("candidates");
  return {
    candidates,
    ctes: `${source} AS (
      SELECT ${reportId} AS report_id, ${claimsSql} AS claims${fromSql}
    ), ${claimRows} AS (
      SELECT report_id, claim
      FROM ${source}
      CROSS JOIN LATERAL jsonb_array_elements(claims) AS item(claim)
      WHERE jsonb_typeof(claim) = 'object'
    ), ${claimScopes} AS (
      SELECT report_id, claim, ${normalizedPathSql("claim->>'section'")} AS scope, false AS exact,
             NULLIF(claim->>'start', '')::date AS start_day, NULLIF(claim->>'end', '')::date AS end_day
      FROM ${claimRows}
      WHERE jsonb_typeof(claim->'section') = 'string' AND ${normalizedPathSql("claim->>'section'")} IS NOT NULL
      UNION ALL
      SELECT report_id, claim, ${normalizedPathSql("path_value")} AS scope, true AS exact,
             NULLIF(claim->>'start', '')::date AS start_day, NULLIF(claim->>'end', '')::date AS end_day
      FROM ${claimRows}
      CROSS JOIN LATERAL jsonb_array_elements_text(CASE WHEN jsonb_typeof(claim->'paths') = 'array' THEN claim->'paths' ELSE '[]'::jsonb END) AS path_item(path_value)
      WHERE (jsonb_typeof(claim->'section') IS DISTINCT FROM 'string' OR ${normalizedPathSql("claim->>'section'")} IS NULL)
    ), ${matchingScopes} AS (
      SELECT report_id, claim, scope, exact, start_day, end_day,
             (length(scope) * 2 + CASE WHEN exact THEN 1 ELSE 0 END) AS specificity
      FROM ${claimScopes}
      WHERE scope IS NOT NULL
    ), ${baseCandidates} AS (
      SELECT report_id, scope, exact, start_day, end_day, specificity,
             claim->'exhaustive' = 'false'::jsonb AS blocked, claim,
             NULL::text AS parent_scope, NULL::boolean AS parent_exact,
             NULL::date AS parent_start_day, NULL::date AS parent_end_day
      FROM ${matchingScopes}
      WHERE claim->'exhaustive' IN ('true'::jsonb, 'false'::jsonb)
    ), ${exceptionCandidates} AS (
      SELECT matching.report_id, exception_scope AS scope, exception_exact AS exact,
             exception_start AS start_day, exception_end AS end_day,
             GREATEST(length(exception_scope) * 2 + CASE WHEN exception_exact THEN 1 ELSE 0 END, matching.specificity) AS specificity,
             true AS blocked, matching.claim, matching.scope AS parent_scope, matching.exact AS parent_exact,
             matching.start_day AS parent_start_day, matching.end_day AS parent_end_day
      FROM ${matchingScopes} matching
      CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(matching.claim->'exceptions') = 'array' THEN matching.claim->'exceptions' ELSE '[]'::jsonb END) AS exception_item(exception)
      CROSS JOIN LATERAL (
        SELECT ${normalizedPathSql("exception->>'path'")} AS exception_scope, true AS exception_exact,
               COALESCE(NULLIF(exception->>'start', '')::date, matching.start_day) AS exception_start,
               COALESCE(NULLIF(exception->>'end', '')::date, matching.end_day) AS exception_end
        WHERE jsonb_typeof(exception->'path') = 'string'
        UNION ALL
        SELECT ${normalizedPathSql("exception->>'section'")} AS exception_scope, false AS exception_exact,
               COALESCE(NULLIF(exception->>'start', '')::date, matching.start_day) AS exception_start,
               COALESCE(NULLIF(exception->>'end', '')::date, matching.end_day) AS exception_end
        WHERE jsonb_typeof(exception->'section') = 'string'
      ) exception_data
      WHERE exception_scope IS NOT NULL
    ), ${candidates} AS (
      SELECT * FROM ${baseCandidates}
      UNION ALL
      SELECT * FROM ${exceptionCandidates}
    )`
  };
}

export function instrumentationCoverageSql({ qualificationsSql, pathSql, daySql } = {}) {
  if (typeof qualificationsSql !== "string" || typeof pathSql !== "string" || typeof daySql !== "string") {
    throw new TypeError("instrumentationCoverageSql requires SQL expressions");
  }
  const expansion = instrumentationCoverageExpansionSql({ qualificationsSql });
  const matching = candidateMatchSql({ candidateAlias: "candidate", pathSql, daySql });
  return `WITH ${expansion.ctes}, matching_candidates AS (
    SELECT * FROM ${expansion.candidates} candidate WHERE ${matching}
  ), strongest AS (
    SELECT max(specificity) AS specificity FROM matching_candidates
  )
  SELECT COALESCE(bool_and(NOT candidates.blocked) FILTER (WHERE candidates.specificity = strongest.specificity), false) AS covered,
         COALESCE(bool_or(candidates.blocked) FILTER (WHERE candidates.specificity = strongest.specificity), false) AS vetoed,
         COALESCE(jsonb_agg(DISTINCT candidates.claim), '[]'::jsonb) AS qualifications
  FROM strongest LEFT JOIN matching_candidates candidates ON true`;
}

export function instrumentationCoverageMatchSql({ candidateAlias, pathSql, daySql, pathNormalized = false } = {}) {
  return candidateMatchSql({ candidateAlias, pathSql, daySql, pathNormalized });
}
