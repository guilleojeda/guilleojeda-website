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
  return `(CASE WHEN ${factAlias}.language_basis = 'path' THEN COALESCE(CASE WHEN ${publicationAlias}.language_override_set THEN ${publicationAlias}.language_override ELSE ${publicationAlias}.origin_language END, ${factAlias}.language) ELSE ${factAlias}.language END)`;
}
