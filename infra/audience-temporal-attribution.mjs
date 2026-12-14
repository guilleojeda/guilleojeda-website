/* Shared SQL predicate for confirmed temporal publication ownership.
 * Consumers that attribute historical facts must require a finite, dated
 * [valid_start, valid_end) interval. Estimated continuity is a separate
 * forecast choice and must not call this helper.
 */
export function confirmedOwnerPredicate({
  pathAlias = "p", factAlias = "t", surfaceParam = ":source_id", publicationParam = ":publication_id",
  factPath = "path", factDay = "day"
} = {}) {
  return `${pathAlias}.surface_id = ${surfaceParam} AND ${pathAlias}.publication_id = ${publicationParam}` +
    ` AND ${pathAlias}.path = ${factAlias}.${factPath}` +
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
