/* Shared SQL predicate for confirmed temporal publication ownership.
 * Consumers that attribute historical facts must require a finite, dated
 * [valid_start, valid_end) interval. Estimated continuity may share path
 * normalization but must not use confirmedOwnerPredicate to claim evidence.
 */
export function canonicalPathSql({ alias, column, expression } = {}) {
  const source = expression ?? (typeof alias === "string" && typeof column === "string" ? `${alias}.${column}` : null);
  if (typeof source !== "string") throw new TypeError("canonicalPathSql requires an SQL expression");
  // Stored measurement facts retain the provider literal. Catalog route keys
  // are canonical, so only the ownership comparison removes trailing slashes.
  return `(CASE WHEN ${source} IS NULL THEN NULL ELSE COALESCE(NULLIF(regexp_replace(${source}, '/+$', ''), ''), '/') END)`;
}

export function factLookupPathSql({ factAlias = "t", factPath = "path" } = {}) {
  if (typeof factAlias !== "string" || !/^[a-z_][a-z0-9_]*$/u.test(factAlias) ||
      !["path", "landing_path"].includes(factPath)) throw new TypeError("factLookupPathSql requires a safe fact path");
  return `${factAlias}.${factPath === "landing_path" ? "landing_lookup_path" : "lookup_path"}`;
}

export function confirmedOwnerPredicate({
  pathAlias = "p", factAlias = "t", surfaceParam = ":source_id", publicationParam = ":publication_id",
  factPath = "path", factDay = "day"
} = {}) {
  return `${pathAlias}.surface_id = ${surfaceParam} AND ${pathAlias}.publication_id = ${publicationParam}` +
    ` AND ${pathAlias}.path = ${factLookupPathSql({ factAlias, factPath })}` +
    ` AND ${pathAlias}.valid_start IS NOT NULL AND ${pathAlias}.valid_end IS NOT NULL` +
    ` AND ${factAlias}.${factDay} >= ${pathAlias}.valid_start AND ${factAlias}.${factDay} < ${pathAlias}.valid_end`;
}

export function effectivePublicationLanguage({ factAlias = "t", publicationAlias = "ap" } = {}) {
  return `(CASE WHEN ${factAlias}.language_basis = 'path' THEN CASE
    WHEN ${publicationAlias}.id IS NULL THEN COALESCE(${factAlias}.language, 'unassigned')
    WHEN ${publicationAlias}.language_override_set THEN COALESCE(${publicationAlias}.language_override, 'unassigned')
    ELSE COALESCE(${publicationAlias}.origin_language, 'unassigned')
  END ELSE COALESCE(${factAlias}.language, 'unassigned') END)`;
}

export function unresolvedLanguageQuantitySql({ factAlias = "t", publicationAlias = "ap", valueColumn } = {}) {
  if (typeof valueColumn !== "string" || !/^[a-z_][a-z0-9_]*$/u.test(valueColumn)) {
    throw new TypeError("unresolvedLanguageQuantitySql requires a safe value column");
  }
  const language = effectivePublicationLanguage({ factAlias, publicationAlias });
  return `(${language} = 'unassigned' AND (${factAlias}.${valueColumn} IS NULL OR ${factAlias}.${valueColumn} <> 0))`;
}

// Keep the witnesses needed by the shared quantity calculator in SQL result
// sets.  Callers still choose their own grouping and visible-row predicate;
// this helper only provides the additive evidence expressions.
export function quantityWitnessSql({ valueExpression, languageExpression = "'unassigned'" } = {}) {
  if (typeof valueExpression !== "string" || !valueExpression.trim()) throw new TypeError("quantityWitnessSql requires a value expression");
  if (typeof languageExpression !== "string" || !languageExpression.trim()) throw new TypeError("quantityWitnessSql requires a language expression");
  return {
    selectedCount: "COUNT(*)",
    knownSum: `SUM(${valueExpression})`,
    hasNull: `COUNT(*) FILTER (WHERE ${valueExpression} IS NULL)`,
    unassignedKnownSum: `SUM(${valueExpression}) FILTER (WHERE ${languageExpression} = 'unassigned')`,
    unassignedHasNull: `COUNT(*) FILTER (WHERE ${languageExpression} = 'unassigned' AND ${valueExpression} IS NULL)`
  };
}
