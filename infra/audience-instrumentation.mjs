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

/* Return a SQL SELECT body suitable for a LATERAL subquery. The expressions
 * are supplied by the caller and are evaluated once as JSONB/text/date. The
 * SQL mirrors instrumentationCoverage without relying on database functions
 * or schema changes.
 */
export function instrumentationCoverageSql({ qualificationsSql, pathSql, daySql } = {}) {
  if (typeof qualificationsSql !== "string" || typeof pathSql !== "string" || typeof daySql !== "string") {
    throw new TypeError("instrumentationCoverageSql requires SQL expressions");
  }
  const claimsSql = `CASE
    WHEN jsonb_typeof(CAST(${qualificationsSql} AS jsonb)) = 'array' THEN CAST(${qualificationsSql} AS jsonb)
    WHEN jsonb_typeof(CAST(${qualificationsSql} AS jsonb)->'instrumentation') = 'array' THEN CAST(${qualificationsSql} AS jsonb)->'instrumentation'
    ELSE '[]'::jsonb END`;
  const normalized = (expression) => `(CASE
    WHEN ${expression} IS NULL OR ${expression} = '' OR left(${expression}, 1) <> '/' THEN NULL
    WHEN ${expression} = '/' THEN '/'
    ELSE COALESCE(NULLIF(regexp_replace(${expression}, '/+$', ''), ''), '/') END)`;
  const normalizedPath = normalized(pathSql);
  const exactMatch = (scope, exact) => `(${normalizedPath} IS NOT NULL AND ((${exact} AND ${normalizedPath} = ${scope}) OR
    (NOT ${exact} AND (${scope} = '/' OR ${normalizedPath} = ${scope} OR starts_with(${normalizedPath}, ${scope} || '/')))))`;
  const dateMatch = (start, end) => `${daySql} >= ${start} AND ${daySql} < ${end}`;
  return `WITH instrumentation_source AS (
    SELECT ${claimsSql} AS claims
  ), claim_rows AS (
    SELECT claim
    FROM instrumentation_source
    CROSS JOIN LATERAL jsonb_array_elements(claims) AS item(claim)
    WHERE jsonb_typeof(claim) = 'object'
  ), claim_scopes AS (
    SELECT claim, ${normalized("claim->>'section'")} AS scope, false AS exact,
           NULLIF(claim->>'start', '')::date AS start_day, NULLIF(claim->>'end', '')::date AS end_day
    FROM claim_rows
    WHERE jsonb_typeof(claim->'section') = 'string' AND ${normalized("claim->>'section'")} IS NOT NULL
    UNION ALL
    SELECT claim, ${normalized("path_value")} AS scope, true AS exact,
           NULLIF(claim->>'start', '')::date AS start_day, NULLIF(claim->>'end', '')::date AS end_day
    FROM claim_rows
    CROSS JOIN LATERAL jsonb_array_elements_text(CASE WHEN jsonb_typeof(claim->'paths') = 'array' THEN claim->'paths' ELSE '[]'::jsonb END) AS path_item(path_value)
    WHERE (jsonb_typeof(claim->'section') IS DISTINCT FROM 'string' OR ${normalized("claim->>'section'")} IS NULL)
  ), matching_scopes AS (
    SELECT claim, scope, exact, start_day, end_day,
           (length(scope) * 2 + CASE WHEN exact THEN 1 ELSE 0 END) AS specificity
    FROM claim_scopes
    WHERE scope IS NOT NULL AND ${dateMatch("start_day", "end_day")} AND ${exactMatch("scope", "exact")}
  ), base_candidates AS (
    SELECT specificity, claim->'exhaustive' = 'false'::jsonb AS blocked, claim
    FROM matching_scopes
    WHERE claim->'exhaustive' IN ('true'::jsonb, 'false'::jsonb)
  ), exception_candidates AS (
    SELECT GREATEST(length(exception_scope) * 2 + CASE WHEN exception_exact THEN 1 ELSE 0 END, matching.specificity) AS specificity,
           true AS blocked, matching.claim
    FROM matching_scopes matching
    CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(matching.claim->'exceptions') = 'array' THEN matching.claim->'exceptions' ELSE '[]'::jsonb END) AS exception_item(exception)
    CROSS JOIN LATERAL (
      SELECT ${normalized("exception->>'path'")} AS exception_scope, true AS exception_exact,
             COALESCE(NULLIF(exception->>'start', '')::date, matching.start_day) AS exception_start,
             COALESCE(NULLIF(exception->>'end', '')::date, matching.end_day) AS exception_end
      WHERE jsonb_typeof(exception->'path') = 'string'
      UNION ALL
      SELECT ${normalized("exception->>'section'")} AS exception_scope, false AS exception_exact,
             COALESCE(NULLIF(exception->>'start', '')::date, matching.start_day) AS exception_start,
             COALESCE(NULLIF(exception->>'end', '')::date, matching.end_day) AS exception_end
      WHERE jsonb_typeof(exception->'section') = 'string'
    ) exception_data
    WHERE exception_scope IS NOT NULL AND ${dateMatch("exception_start", "exception_end")} AND ${exactMatch("exception_scope", "exception_exact")}
  ), candidates AS (
    SELECT * FROM base_candidates
    UNION ALL
    SELECT * FROM exception_candidates
  ), strongest AS (
    SELECT max(specificity) AS specificity FROM candidates
  )
  SELECT COALESCE(bool_and(NOT candidates.blocked) FILTER (WHERE candidates.specificity = strongest.specificity), false) AS covered,
         COALESCE(bool_or(candidates.blocked) FILTER (WHERE candidates.specificity = strongest.specificity), false) AS vetoed,
         COALESCE(jsonb_agg(DISTINCT candidates.claim), '[]'::jsonb) AS qualifications
  FROM strongest LEFT JOIN candidates ON true`;
}
