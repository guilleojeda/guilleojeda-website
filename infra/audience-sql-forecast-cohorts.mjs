/* Set-based read adapter for forecast cohorts. Daily facts remain in SQL. */

import aliasHelpers from "./audience-aliases.cjs";
import measurement from "./audience-measurement.cjs";

const { normalizeOutboundSurface } = aliasHelpers;

import { readArticleViewObservations } from "./audience-sql-forecast-observations.mjs";
import { canonicalPathSql, effectivePublicationLanguage } from "./audience-temporal-attribution.mjs";
import { instrumentationCoverageDateMatchSql, instrumentationCoverageExpansionSql, instrumentationCoveragePathMatchSql } from "./audience-instrumentation.mjs";
import { canonicalGa4ComparableSelector, canonicalGa4TimeZone, ga4SelectorSqlExpression } from "./audience-ga4-semantic-selector.mjs";

const DEFAULT_SCHEMA = "audience_catalog";
const MAX_ACTIVITIES = 500;
const MAX_PUBLICATIONS = 5000;
const MAX_WINDOWS_PER_QUERY = 80;
const MAX_RESPONSE_ROWS = 5000;
const MAX_EVIDENCE_ITEMS = 100;
const MAX_EVIDENCE_BYTES = 48 * 1024;
const ARTICLE_TYPES = new Set(["article", "newsletter", "translation"]);

function fail(code, message = code) { const error = new Error(message); error.code = code; return error; }
function isObject(value) { return Boolean(value) && typeof value === "object" && !Array.isArray(value); }
function dateValue(value) {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/u.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) ? value : null;
}
function jsonValue(value, fallback = null) {
  if (value === null || value === undefined) return fallback;
  if (typeof value === "object") return value;
  try { return JSON.parse(value); } catch { return fallback; }
}
function languageBases(value) {
  const parsed = jsonValue(value, []);
  const flatten = (item) => Array.isArray(item) ? item.flatMap(flatten) : item;
  return [...new Set(flatten(parsed).filter((item) => typeof item === "string" && item.length > 0))].sort();
}
function languageBasisFor(bases) {
  return bases.length === 1 ? bases[0] : bases.length > 1 ? "mixed" : "selection";
}
function mergeLanguageBases(left, right) {
  return languageBases([...(Array.isArray(left) ? left : []), ...(Array.isArray(right) ? right : [])]);
}
function cohortLanguageFor(activity) {
  // A translation has no independently classified publication cohort yet. Its
  // format reference therefore uses the source-language articles' age windows;
  // the caller labels the resulting baseline as an approximation rather than
  // treating those publications as verified translations.
  return activity?.type === "translation" && ["en", "es"].includes(activity.sourceLanguage)
    ? activity.sourceLanguage : activity?.language;
}
function formatApproximationFor(activity) {
  if (!activity || !["article", "translation"].includes(activity.type)) return null;
  const sampleLanguage = cohortLanguageFor(activity);
  if (!["en", "es"].includes(sampleLanguage)) return null;
  return {
    format: "article",
    classification: "unverified",
    role: activity.type === "translation" ? "translation" : "original",
    sampleLanguage,
    ...(activity.type === "translation" ? { targetLanguage: activity.targetLanguage ?? activity.language } : {})
  };
}
function cohortPopulation(activity, publication, language) {
  return `article:${activity.surface}:${publication.id}:${language}`;
}
function pathPopulation(activity, candidate, language) {
  return `path:${activity.surface}:${candidate.path}:${language}`;
}
function cohortMeasurementContext(activity, candidate, publication, observedAt) {
  const language = candidate.cohortLanguage ?? activity.language;
  const population = cohortPopulation(activity, publication, language);
  return {
    language, timeZone: candidate.timeZone, population,
    period: { start: candidate.start, endExclusive: addDays(candidate.end, 1) },
    observedAt: observedAt ?? null
  };
}
function trafficExclusionContext(activity, candidate, publication, row, { activityBasis, strictEvidence, conditionalAllowed } = {}) {
  // The grouped SQL witness distinguishes finite facts from a selected group
  // that also depends on a pending route. A finite subset remains article
  // evidence when that dependency is false, even when it covers only part of
  // the age window. A pending route needs the existing conditional authority.
  const finiteOwnership = Number(row?.finitePathCount ?? 0) > 0 && row?.requiresConditionalRoute === false;
  const conditionalOwnership = activityBasis === "estimated" && row?.requiresConditionalRoute === true && conditionalAllowed === true;
  const pathEstablished = finiteOwnership || conditionalOwnership;
  const captureDependency = Number(row?.attributedDays ?? 0) > Number(row?.instrumentedDays ?? 0);
  const conditional = activityBasis === "estimated" && !strictEvidence && conditionalAllowed === true &&
    (row?.requiresConditionalRoute === true || captureDependency);
  const context = cohortMeasurementContext(activity, candidate, publication, row?.observedAt);
  if (!pathEstablished) return { context: { ...context, population: pathPopulation(activity, candidate, candidate.cohortLanguage ?? activity.language), basis: "observed", coverage: "unknown" },
    unassignedPopulation: pathPopulation(activity, candidate, "unassigned") };
  const coverage = rowCoverage(row);
  const captureGap = Number(row?.attributedDays ?? 0) < Number(row?.totalDays ?? 0) ||
    (conditionalAllowed !== true && Number(row?.instrumentedDays ?? 0) < Number(row?.totalDays ?? 0));
  return { context: { ...context, basis: conditional ? "conditional" : "observed", coverage: captureGap && coverage === "complete" ? "partial" : coverage },
    unassignedPopulation: cohortPopulation(activity, publication, "unassigned") };
}
function outboundExclusionContext(activity, candidate, publication, row) {
  const context = cohortMeasurementContext(activity, candidate, publication, row?.observedAt);
  const coverage = rowCoverage(row);
  const captureGap = Number(row?.attributedDays ?? 0) < Number(row?.totalDays ?? 0);
  return { context: { ...context, basis: "observed", coverage: captureGap && coverage === "complete" ? "partial" : coverage },
    unassignedPopulation: cohortPopulation(activity, publication, "unassigned") };
}
function flattenQualifications(value) {
  const parsed = jsonValue(value, []);
  const result = [];
  const visit = (item) => {
    if (Array.isArray(item)) item.forEach(visit);
    else if (isObject(item) && typeof item.start === "string" && typeof item.end === "string" &&
      (typeof item.section === "string" || Array.isArray(item.paths))) result.push(item);
  };
  visit(parsed);
  return result;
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
function effectivePublication(row) { return { id: row[0], source: row[1], language: row[2], publishedAt: row[3], url: row[4], presence: row[5], policy: row[6], channel: row[7] }; }
function cteValues(rows, prefix, columns, parameters) {
  return rows.map((row, index) => `(${columns.map(({ key, type }) => {
    const name = `${prefix}_${index}_${key}`;
    parameters.push(parameter(name, row[key] ?? null));
    return `CAST(:${name} AS ${type})`;
  }).join(", ")})`).join(",\n");
}
function publicationCandidates(activities, publications, configuration, horizon, now, articleBasis = "strict") {
  const byActivity = new Map();
  const windows = [];
  const windowIndex = new Map();
  for (const activity of activities.filter((item) => ARTICLE_TYPES.has(item?.type))) {
    const expected = sourceConfiguration(configuration, activity.surface);
    const timeZone = expected.timeZone ?? "UTC";
    const cohortLanguage = cohortLanguageFor(activity);
    const closedEnd = dateInZone(now, timeZone);
    const recordedSince = expected.backfillSince ?? expected.historyRecordedSince ?? expected.recordedSince;
    const candidates = publications.filter((publication) => publication.source === activity.surface && publication.language === cohortLanguage).map((publication) => {
      const start = localDate(publication.publishedAt, timeZone);
      const end = start ? addDays(start, horizon - 1) : null;
      const path = pathOf(publication.url);
      const newsletterReason = newsletterEditionReason(activity, publication);
      let reason;
      if (newsletterReason) reason = newsletterReason;
      else if (!start) reason = "publication-date-invalid";
      else if (!dateValue(recordedSince) || start < recordedSince) reason = "before-history";
      else if (!end || !closedEnd || end > addDays(closedEnd, -3)) reason = "immature-window";
      else if (!path) reason = "content-path-invalid";
      const conditional = articleBasis === "estimated" && ["donde-aprendo-aws", "aws-for-engineers"].includes(activity.surface);
      const conditionalReason = conditional
        ? publication.channel !== "web" ? "estimated-source-unsupported"
          : !start || start < "2024-11-01" ? "estimated-before-threshold" : undefined
        : undefined;
      return { activityId: activity.id, activity, publication, expected, timeZone, start, end, path, recordedSince, closedEnd,
        cohortLanguage, basis: conditional ? "estimated" : "strict", reason, conditionalReason };
    });
    byActivity.set(activity.id, candidates);
    for (const candidate of candidates) if (!candidate.reason) {
      const key = [candidate.publication.id, activity.surface, candidate.cohortLanguage, candidate.path, candidate.start, candidate.end,
        candidate.basis, candidate.publication.url, candidate.publication.publishedAt].join("\u0000");
      const prior = windowIndex.get(key);
      if (prior) prior.activityIds.push(activity.id);
      else {
        const window = { activityId: activity.id, activityIds: [activity.id], publicationId: candidate.publication.id,
          surfaceId: activity.surface, language: candidate.cohortLanguage, path: candidate.path, start: candidate.start, end: candidate.end,
          basis: candidate.basis, url: candidate.publication.url, publishedAt: candidate.publication.publishedAt };
        windowIndex.set(key, window);
        windows.push(window);
      }
    }
  }
  return { byActivity, windows };
}
function selectorRows(configuration, surfaces) {
  return unique(surfaces).map((surfaceId) => {
    const selected = sourceConfiguration(configuration, surfaceId);
    const canonical = canonicalGa4ComparableSelector(selected);
    return { surfaceId, propertyId: selected.propertyId ?? null, hostname: selected.hostname ?? null,
      timeZone: (selected.timeZone ?? selected.timezone) ? canonicalGa4TimeZone(selected.timeZone ?? selected.timezone) : null,
      selectorJson: JSON.stringify(canonical) };
  });
}
function groupedRow(row) {
  const groupedLanguageBases = row[24] === undefined ? (row[18] ? [row[18]] : []) : languageBases(row[24]);
  const unresolvedLanguageBases = row[25] === undefined ? [] : languageBases(row[25]);
  return { family: row[0], activityId: row[1], publicationId: row[2], destination: row[3] === null ? null : row[0] === "outbound" ? normalizeOutboundSurface(row[3]) : row[3], value: row[4] === null ? null : Number(row[4]),
    totalDays: Number(row[5] ?? 0), completeDays: Number(row[6] ?? 0), partialDays: Number(row[7] ?? 0), unknownDays: Number(row[8] ?? 0),
    nullCount: Number(row[9] ?? 0), attributedDays: Number(row[10] ?? 0), observedAt: row[11], finiteRouteDays: Number(row[12] ?? 0),
    pathCount: Number(row[13] ?? 0), finitePathCount: Number(row[14] ?? 0), pathConflict: row[15] === true || row[15] === "true",
    corroborated: row[16] === true || row[16] === "true", qualificationSets: row[17] ?? null,
    languageBases: groupedLanguageBases,
    languageBasis: row[24] === undefined ? row[18] ?? "selection" : languageBasisFor(groupedLanguageBases),
    pathProvenance: jsonValue(row[19], []), instrumentedDays: Number(row[20] ?? 0),
    knownCount: Number(row[21] ?? 0), unresolvedCount: Number(row[22] ?? 0), unresolvedValue: row[23] === null ? null : Number(row[23] ?? 0),
    unassignedLanguageBases: unresolvedLanguageBases, unresolvedNullCount: Number(row[26] ?? 0),
    requiresConditionalRoute: row[27] === undefined || row[27] === null ? null : row[27] === true || row[27] === "true" };
}
function paginateEvidence(samples, exclusions, page = 1, limit = 100) {
  const safePage = Number.isInteger(page) && page > 0 ? page : 1;
  const safeLimit = Number.isInteger(limit) && limit > 0 && limit <= MAX_EVIDENCE_ITEMS ? limit : MAX_EVIDENCE_ITEMS;
  let sampleIndex = 0;
  let exclusionIndex = 0;
  let currentPage = { samples: [], exclusions: [] };
  for (let pageNumber = 1; pageNumber <= safePage; pageNumber += 1) {
    const sampleRows = [];
    const exclusionRows = [];
    let bytes = 2;
    let progressed = false;
    let oversized = false;
    while (true) {
      let added = false;
      if (sampleIndex < samples.length && sampleRows.length < safeLimit) {
        const item = samples[sampleIndex];
        const size = Buffer.byteLength(JSON.stringify(item), "utf8") + (sampleRows.length || exclusionRows.length ? 1 : 0);
        if (bytes + size > MAX_EVIDENCE_BYTES && !sampleRows.length && !exclusionRows.length) {
          sampleRows.push(item);
          sampleIndex += 1;
          added = true;
          progressed = true;
          oversized = true;
        } else if (bytes + size <= MAX_EVIDENCE_BYTES) {
          sampleRows.push(item);
          sampleIndex += 1;
          bytes += size;
          added = true;
          progressed = true;
        }
      }
      if (!oversized && exclusionIndex < exclusions.length && exclusionRows.length < safeLimit) {
        const item = exclusions[exclusionIndex];
        const size = Buffer.byteLength(JSON.stringify(item), "utf8") + (sampleRows.length || exclusionRows.length ? 1 : 0);
        if (bytes + size > MAX_EVIDENCE_BYTES && !sampleRows.length && !exclusionRows.length) {
          exclusionRows.push(item);
          exclusionIndex += 1;
          added = true;
          progressed = true;
          oversized = true;
        } else if (bytes + size <= MAX_EVIDENCE_BYTES) {
          exclusionRows.push(item);
          exclusionIndex += 1;
          bytes += size;
          added = true;
          progressed = true;
        }
      }
      if (!added) break;
      if (oversized) break;
    }
    currentPage = { samples: sampleRows, exclusions: exclusionRows };
    if (!progressed) break;
  }
  return {
    page: safePage,
    limit: safeLimit,
    samples: currentPage.samples,
    exclusions: currentPage.exclusions,
    samplesPage: { total: samples.length, nextPage: sampleIndex < samples.length ? safePage + 1 : null },
    exclusionsPage: { total: exclusions.length, nextPage: exclusionIndex < exclusions.length ? safePage + 1 : null }
  };
}
function evidenceOrder(left, right) {
  const keys = ["publicationId", "contentId", "startDate", "endDate", "date", "reason", "evidenceKind", "path", "value"];
  for (const key of keys) {
    const a = left?.[key] === undefined || left?.[key] === null ? "" : String(left[key]);
    const b = right?.[key] === undefined || right?.[key] === null ? "" : String(right[key]);
    const order = a.localeCompare(b);
    if (order) return order;
  }
  return JSON.stringify(left).localeCompare(JSON.stringify(right));
}
async function readPublications(read, table, surfaces, { includeNewsletterPromotions = false } = {}) {
  const names = inParameters("surface", surfaces);
  if (!names.length) return [];
  const rows = await read(`SELECT id, source_id,
      CASE WHEN language_override_set THEN language_override ELSE origin_language END AS language,
      CASE WHEN published_at_override_set THEN published_at_override ELSE origin_published_at END AS published_at,
      CASE WHEN url_override_set THEN url_override ELSE origin_url END AS url, presence, policy, channel
    FROM ${table("publication")}
    WHERE source_id IN (${names.map((item) => item.placeholder).join(", ")}) AND presence = 'present' AND policy <> 'exclude'
    ORDER BY source_id, id LIMIT ${MAX_PUBLICATIONS + 1}`,
  names.map(({ name, value }) => parameter(name, value)));
  if (rows.length > MAX_PUBLICATIONS) throw fail("result_too_large", "Publication read exceeded the bounded limit");
  // Missing URLs remain in the inventory so the action can explain their exclusion.
  const publications = rows.map(effectivePublication).filter((publication) => publication.language);

  // A split Beehiiv send becomes a promotion of the web edition only after
  // the catalog has recorded the operator-verified relationship. The catalog
  // retains withdrawn links, so only active relationships qualify.
  if (!includeNewsletterPromotions || !publications.length) return publications;
  const links = await read(`SELECT link.publication_id, link.promotion_id, link.revision, link.provenance,
        CASE WHEN send.published_at_override_set THEN send.published_at_override ELSE send.origin_published_at END
      FROM ${table("newsletter_promotion")} link
      JOIN ${table("publication")} send ON send.id = link.promotion_id
     WHERE link.active AND send.presence = 'present' AND send.policy <> 'exclude'
       AND send.source_id = 'simple-aws' AND send.channel = 'email'
     ORDER BY link.publication_id, link.promotion_id
     LIMIT ${MAX_PUBLICATIONS + 1}`, []);
  if (links.length > MAX_PUBLICATIONS) throw fail("result_too_large", "Newsletter promotion read exceeded the bounded limit");
  const byPublication = new Map(publications.map(({ id }) => [id, []]));
  for (const row of links) {
    const publicationId = row[0];
    const promotionId = row[1];
    if (byPublication.has(publicationId) && typeof promotionId === "string" && promotionId) {
      byPublication.get(publicationId).push({ publicationId, promotionId, revision: Number(row[2]), provenance: jsonValue(row[3], {}), publishedAt: row[4] });
    }
  }
  return publications.map((publication) => ({ ...publication,
    newsletterPromotions: byPublication.get(publication.id) ?? []
  }));
}

function newsletterEditionReason(activity, publication) {
  const newsletterFormat = (activity.type === "newsletter" || activity.type === "translation") && activity.surface === "simple-aws";
  if (!newsletterFormat) return null;
  // A provider ID shared by web and email is already one verified edition.
  if (publication.channel === "both") return null;
  // Separate email sends become part of an edition only through an explicit
  // catalog relationship. A web-only publication remains valid History data,
  // but it must not become a newsletter forecast sample by title/date alone.
  if (publication.channel === "web" && publication.newsletterPromotions?.length) return null;
  return "newsletter-edition-unverified";
}

async function readGroupedCohorts(read, table, windows, selectors) {
  if (!windows.length) return [];
  const parameters = [];
  const windowSurfaces = new Set(windows.map(({ surfaceId }) => surfaceId));
  const selectorValues = cteValues(selectors.filter(({ surfaceId }) => windowSurfaces.has(surfaceId)), "s", [
    { key: "surfaceId", type: "text" }, { key: "propertyId", type: "text" }, { key: "hostname", type: "text" },
    { key: "timeZone", type: "text" }, { key: "selectorJson", type: "jsonb" }
  ], parameters);
  const windowValues = cteValues(windows, "w", [
    { key: "activityId", type: "text" }, { key: "publicationId", type: "text" }, { key: "surfaceId", type: "text" },
    { key: "language", type: "text" }, { key: "path", type: "text" }, { key: "start", type: "date" }, { key: "end", type: "date" },
    { key: "basis", type: "text" }, { key: "url", type: "text" }, { key: "publishedAt", type: "text" }
  ], parameters);
  const minDay = windows.reduce((value, item) => !value || item.start < value ? item.start : value, null);
  const maxDay = windows.reduce((value, item) => !value || item.end > value ? item.end : value, null);
  parameters.push(parameter("min_day", minDay), parameter("max_day", maxDay));
  const report = table("report");
  const scope = table("report_scope");
  const coverage = table("report_coverage");
  const path = table("publication_path");
  const publication = table("publication");
  const traffic = table("daily_traffic");
  const outbound = table("daily_click");
  const instrumentationExpansion = instrumentationCoverageExpansionSql({
    reportIdSql: "ir.report_id", qualificationsSql: "ir.qualifications",
    sourceFromSql: "instrumentation_reports ir", prefix: "instrumentation_"
  });
  const instrumentationPathMatch = instrumentationCoveragePathMatchSql({ candidateAlias: "candidate", pathSql: "p.path", pathNormalized: true });
  const instrumentationDateMatch = instrumentationCoverageDateMatchSql({ candidateAlias: "candidate_path", daySql: "rd.day" });
  // Coverage is still needed to explain unverified routes. The fact scans
  // below can be skipped entirely when this batch has no attributable path.
  // Keep facts and coverage separate: joining both through every age day
  // multiplies unrelated facts. Normalize literals once before route admission.
  const sql = `
    WITH selectors(surface_id, property_id, hostname, time_zone, selector_json) AS (VALUES ${selectorValues}),
    windows(activity_id, publication_id, surface_id, language, path, start_day, end_day, basis, url, published_at) AS (VALUES ${windowValues}),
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
        AND ${ga4SelectorSqlExpression("s.selector")} = sel.selector_json
        AND sel.time_zone IS NOT NULL AND s.time_zone = sel.time_zone
    ),
    reports AS (
      SELECT id, status, revision, observed_at, collected_at, qualifications, surface_id, report_kind, period_start, period_end
      FROM report_candidates WHERE slice_rank = 1
    ),
    report_day_candidates AS (
      SELECT sd.surface_id, sd.day, r.id, r.report_kind, r.revision, r.observed_at, r.collected_at, r.qualifications,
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
      SELECT surface_id, day, id, report_kind, coverage_status, observed_at, qualifications
      FROM report_day_ranked WHERE day_rank = 1
    ),
    instrumentation_reports AS MATERIALIZED (
      SELECT DISTINCT id AS report_id, qualifications FROM report_days WHERE qualifications IS NOT NULL
    ),
    ${instrumentationExpansion.ctes},
    route_modes AS MATERIALIZED (
      SELECT w.surface_id, w.publication_id, w.path, w.basis,
        COUNT(DISTINCT ${canonicalPathSql({ alias: "pp", column: "path" })}) FILTER (WHERE pp.path IS NOT NULL) AS distinct_path_count
      FROM windows w LEFT JOIN ${path} pp ON pp.surface_id = w.surface_id AND pp.publication_id = w.publication_id
      GROUP BY w.surface_id, w.publication_id, w.path, w.basis
    ),
    window_paths AS MATERIALIZED (
      SELECT DISTINCT w.activity_id, w.surface_id, w.publication_id, w.language, w.basis,
        CASE WHEN pp.valid_start IS NOT NULL AND pp.valid_end IS NOT NULL THEN 'strict' ELSE 'estimated' END AS path_basis,
        pp.path, pp.valid_start, pp.valid_end, pp.provenance, w.start_day, w.end_day
      FROM windows w
      JOIN ${path} pp ON pp.surface_id = w.surface_id AND pp.publication_id = w.publication_id
      JOIN route_modes rm ON rm.surface_id = w.surface_id AND rm.publication_id = w.publication_id
        AND rm.path = w.path AND rm.basis = w.basis
        AND ((w.basis = 'estimated' AND (
              (pp.valid_start IS NOT NULL AND pp.valid_end IS NOT NULL
                AND pp.valid_start <= w.end_day AND pp.valid_end > w.start_day)
              OR (pp.valid_start IS NULL AND pp.valid_end IS NULL
                AND ${canonicalPathSql({ alias: "pp", column: "path" })} = w.path
                AND rm.distinct_path_count = 1)))
          OR (w.basis = 'strict' AND pp.valid_start IS NOT NULL AND pp.valid_end IS NOT NULL
            AND pp.valid_start <= w.end_day AND pp.valid_end > w.start_day))
    ),
    path_evidence AS (
      SELECT w.activity_id, w.publication_id,
        COUNT(DISTINCT pp.path) AS path_count,
        COUNT(DISTINCT pp.path) FILTER (WHERE pp.valid_start IS NOT NULL AND pp.valid_end IS NOT NULL
          AND (w.basis = 'strict' OR pp.path = w.path OR EXISTS (SELECT 1 FROM ${path} finite
            WHERE finite.surface_id = w.surface_id AND finite.publication_id = w.publication_id
              AND finite.valid_start IS NOT NULL AND finite.valid_end IS NOT NULL))) AS finite_path_count,
        COALESCE(BOOL_OR(
          pp.provenance->>'type' = 'archive' AND pp.provenance->>'url' = w.url
          AND pp.provenance->>'publishedAt' = w.published_at
        ) FILTER (WHERE pp.path IS NOT NULL AND (w.basis = 'strict' OR pp.path = w.path)), false) AS corroborated,
        COALESCE(BOOL_OR(EXISTS (SELECT 1 FROM ${path} other
          WHERE other.surface_id = w.surface_id
            AND ${canonicalPathSql({ alias: "other", column: "path" })} = w.path
            AND other.publication_id IS DISTINCT FROM w.publication_id
            AND ((other.valid_start IS NULL AND other.valid_end IS NULL)
              OR (other.valid_start <= w.end_day AND other.valid_end > w.start_day)))), false) AS path_conflict,
        COALESCE(jsonb_agg(DISTINCT pp.provenance) FILTER (WHERE pp.path IS NOT NULL AND (w.basis = 'strict' OR pp.path = w.path)), '[]'::jsonb) AS path_provenance
      FROM windows w LEFT JOIN ${path} pp ON pp.surface_id = w.surface_id AND pp.publication_id = w.publication_id
      GROUP BY w.activity_id, w.publication_id
    ),
    window_days AS MATERIALIZED (
      SELECT w.activity_id, w.publication_id, w.surface_id, w.language, w.path, w.basis, days.day::date AS day,
        EXISTS (SELECT 1 FROM window_paths p WHERE p.surface_id = w.surface_id AND p.publication_id = w.publication_id
          AND (p.path_basis = 'estimated' OR (days.day >= p.valid_start AND days.day < p.valid_end))) AS has_route,
        EXISTS (SELECT 1 FROM window_paths p WHERE p.surface_id = w.surface_id AND p.publication_id = w.publication_id
          AND p.path_basis = 'strict' AND days.day >= p.valid_start AND days.day < p.valid_end) AS has_finite_route
      FROM windows w
      CROSS JOIN LATERAL generate_series(w.start_day, w.end_day, INTERVAL '1 day') days(day)
    ),
    instrumentation_report_kinds AS MATERIALIZED (
      SELECT DISTINCT id AS report_id, surface_id, report_kind FROM report_days
    ),
    instrumentation_candidate_paths AS (
      SELECT DISTINCT report_kind.report_id, p.activity_id, p.publication_id, p.surface_id, p.path, p.path_basis,
        p.start_day AS window_start_day, p.end_day AS window_end_day,
        p.valid_start AS path_start_day, p.valid_end AS path_end_day,
        candidate.specificity, candidate.blocked, candidate.claim, candidate.scope, candidate.exact,
        candidate.start_day, candidate.end_day, candidate.parent_scope, candidate.parent_exact,
        candidate.parent_start_day, candidate.parent_end_day
      FROM window_paths p
      JOIN instrumentation_report_kinds report_kind ON report_kind.surface_id = p.surface_id
      JOIN ${instrumentationExpansion.candidates} candidate
        ON candidate.report_id = report_kind.report_id AND ${instrumentationPathMatch}
    ),
    instrumentation_candidate_matches AS (
      SELECT candidate_path.activity_id, candidate_path.publication_id, candidate_path.surface_id,
        candidate_path.path, candidate_path.path_basis, rd.day, rd.report_kind,
        candidate_path.specificity, candidate_path.blocked, candidate_path.claim
      FROM instrumentation_candidate_paths candidate_path
      JOIN report_days rd ON rd.id = candidate_path.report_id
       AND rd.day >= candidate_path.window_start_day AND rd.day <= candidate_path.window_end_day
       AND (candidate_path.path_basis = 'estimated' OR (rd.day >= candidate_path.path_start_day AND rd.day < candidate_path.path_end_day))
      WHERE ${instrumentationDateMatch}
    ),
    instrumentation_match_ranked AS (
      SELECT matches.*,
        MAX(matches.specificity) OVER (PARTITION BY matches.activity_id, matches.publication_id,
          matches.surface_id, matches.path, matches.path_basis, matches.day, matches.report_kind) AS strongest_specificity
      FROM instrumentation_candidate_matches matches
    ),
    instrumentation_coverage AS (
      SELECT matches.activity_id, matches.publication_id, matches.surface_id, matches.path,
        matches.path_basis, matches.day, matches.report_kind,
        BOOL_AND(NOT matches.blocked) FILTER (WHERE matches.specificity = matches.strongest_specificity) AS covered,
        BOOL_OR(matches.blocked) FILTER (WHERE matches.specificity = matches.strongest_specificity) AS vetoed,
        COALESCE(jsonb_agg(DISTINCT matches.claim), '[]'::jsonb) AS qualifications
      FROM instrumentation_match_ranked matches
      GROUP BY matches.activity_id, matches.publication_id, matches.surface_id, matches.path,
        matches.path_basis, matches.day, matches.report_kind
    ),
    traffic_source_facts AS MATERIALIZED (
      SELECT rd.surface_id, t.report_id, t.day, t.language, t.language_basis, t.path, t.views,
        t.lookup_path AS normalized_path
      FROM report_days rd JOIN ${traffic} t ON t.report_id = rd.id AND t.day = rd.day
      WHERE EXISTS (SELECT 1 FROM window_paths)
        AND rd.report_kind = 'traffic' AND rd.coverage_status IN ('complete', 'partial')
    ),
    traffic_facts AS MATERIALIZED (
      SELECT t.surface_id, t.report_id, t.day, t.language, t.language_basis, t.path, t.normalized_path,
        SUM(t.views) AS views, COUNT(*) FILTER (WHERE t.views IS NULL) AS null_count
      FROM traffic_source_facts t
      WHERE EXISTS (
        SELECT 1 FROM window_paths p WHERE p.surface_id = t.surface_id AND p.path = t.normalized_path
          AND t.day >= p.start_day AND t.day <= p.end_day
          AND (p.path_basis = 'estimated' OR (t.day >= p.valid_start AND t.day < p.valid_end))
      )
      GROUP BY t.surface_id, t.report_id, t.day, t.language, t.language_basis, t.path, t.normalized_path
    ),
    traffic_attributed AS (
      SELECT tf.report_id, tf.day, tf.language, tf.language_basis, tf.path, tf.normalized_path AS lookup_path,
        ${effectivePublicationLanguage({ factAlias: "tf", publicationAlias: "ap" })} AS effective_language,
        MAX(pp.publication_id) AS publication_id, tf.views, tf.null_count,
        COUNT(DISTINCT pp.publication_id) AS path_matches
      FROM traffic_facts tf
      JOIN window_paths pp ON pp.surface_id = tf.surface_id AND pp.path = tf.normalized_path
        AND (pp.path_basis = 'estimated' OR (tf.day >= pp.valid_start AND tf.day < pp.valid_end))
      LEFT JOIN ${publication} ap ON ap.id = pp.publication_id
      GROUP BY tf.report_id, tf.day, tf.language, tf.language_basis, tf.path, tf.normalized_path, tf.views, tf.null_count,
        ${effectivePublicationLanguage({ factAlias: "tf", publicationAlias: "ap" })}
    ),
    window_report_days AS MATERIALIZED (
      SELECT w.activity_id, w.publication_id, rd.*
      FROM windows w JOIN report_days rd ON rd.surface_id = w.surface_id
        AND rd.day >= w.start_day AND rd.day <= w.end_day
    ),
    window_report_totals AS MATERIALIZED (
      SELECT activity_id, publication_id, report_kind,
        COUNT(*) FILTER (WHERE coverage_status = 'complete') AS complete_days,
        COUNT(*) FILTER (WHERE coverage_status = 'partial') AS partial_days,
        MAX(observed_at) AS observed_at
      FROM window_report_days GROUP BY activity_id, publication_id, report_kind
    ),
    route_day_coverage AS MATERIALIZED (
      SELECT DISTINCT ON (p.activity_id, p.publication_id, rd.surface_id, rd.day, rd.report_kind, p.path)
        p.activity_id, p.publication_id, rd.surface_id, rd.day, rd.report_kind, p.path, rd.coverage_status, rd.observed_at,
        COALESCE(ic.covered, false) AS covered, COALESCE(ic.vetoed, false) AS vetoed,
        COALESCE(ic.qualifications, '[]'::jsonb) AS qualifications
      FROM window_paths p
      JOIN report_days rd ON rd.surface_id = p.surface_id AND rd.day >= p.start_day AND rd.day <= p.end_day
        AND (p.path_basis = 'estimated' OR (rd.day >= p.valid_start AND rd.day < p.valid_end))
      LEFT JOIN instrumentation_coverage ic
        ON ic.activity_id = p.activity_id AND ic.publication_id = p.publication_id
       AND ic.surface_id = p.surface_id AND ic.path = p.path AND ic.path_basis = p.path_basis
       AND ic.day = rd.day AND ic.report_kind = rd.report_kind
      ORDER BY p.activity_id, p.publication_id, rd.surface_id, rd.day, rd.report_kind, p.path, p.path_basis DESC
    ),
    traffic_day_values AS MATERIALIZED (
      SELECT w.activity_id, w.publication_id, ta.day,
        SUM(ta.views) FILTER (WHERE ta.effective_language = w.language) AS views,
        SUM(ta.null_count) FILTER (WHERE ta.effective_language = w.language) AS null_count,
        COUNT(*) FILTER (WHERE ta.effective_language = w.language AND ta.views IS NOT NULL) AS known_count,
        SUM(CASE WHEN ta.effective_language = 'unassigned' AND (ta.null_count > 0 OR ta.views IS NULL OR ta.views <> 0) THEN 1 ELSE 0 END) AS unresolved_count,
        SUM(ta.views) FILTER (WHERE ta.effective_language = 'unassigned' AND ta.views IS NOT NULL) AS unresolved_value,
        SUM(ta.null_count) FILTER (WHERE ta.effective_language = 'unassigned') AS unresolved_null_count,
        COALESCE(jsonb_agg(DISTINCT COALESCE(ta.language_basis, 'legacy') ORDER BY COALESCE(ta.language_basis, 'legacy'))
          FILTER (WHERE ta.effective_language = w.language), '[]'::jsonb) AS language_bases,
        COALESCE(jsonb_agg(DISTINCT COALESCE(ta.language_basis, 'legacy') ORDER BY COALESCE(ta.language_basis, 'legacy'))
          FILTER (WHERE ta.effective_language = 'unassigned'), '[]'::jsonb) AS unassigned_language_bases
      FROM windows w JOIN traffic_attributed ta ON ta.publication_id = w.publication_id
        AND ta.day >= w.start_day AND ta.day <= w.end_day
      WHERE ta.path_matches = 1
        AND EXISTS (SELECT 1 FROM window_paths p WHERE p.surface_id = w.surface_id AND p.publication_id = w.publication_id
          AND p.path = ta.lookup_path
          AND (p.path_basis = 'estimated' OR (ta.day >= p.valid_start AND ta.day < p.valid_end)))
      GROUP BY w.activity_id, w.publication_id, ta.day
    ),
    traffic_window_values AS MATERIALIZED (
      -- Origins are sets. Keep each daily combination once before these
      -- window values are joined to daily coverage and used as sort keys.
      SELECT activity_id, publication_id, SUM(views) AS views, SUM(null_count) AS null_count,
        SUM(known_count) AS known_count, SUM(unresolved_count) AS unresolved_count,
        SUM(unresolved_value) AS unresolved_value,
        SUM(unresolved_null_count) AS unresolved_null_count,
        COALESCE(jsonb_agg(DISTINCT language_bases), '[]'::jsonb) AS language_bases,
        COALESCE(jsonb_agg(DISTINCT unassigned_language_bases), '[]'::jsonb) AS unassigned_language_bases
      FROM traffic_day_values GROUP BY activity_id, publication_id
    ),
    traffic_days AS (
      SELECT wd.activity_id, wd.publication_id, wd.day,
        CASE WHEN BOOL_OR(rc.coverage_status = 'complete') THEN 'complete'
          WHEN BOOL_OR(rc.coverage_status = 'partial') THEN 'partial' ELSE 'unknown' END AS coverage_status,
        wd.has_route,
        wd.has_finite_route,
        CASE WHEN BOOL_OR(rc.coverage_status = 'complete') AND COUNT(DISTINCT rc.path) > 0
          AND ((wd.basis = 'estimated' AND NOT COALESCE(BOOL_OR(rc.vetoed), false)
              AND (COUNT(DISTINCT rc.path) = 1 OR COUNT(DISTINCT rc.path) FILTER (WHERE rc.covered) = COUNT(DISTINCT rc.path)))
            OR (wd.basis <> 'estimated' AND COUNT(DISTINCT rc.path) FILTER (WHERE rc.covered) = COUNT(DISTINCT rc.path)))
          THEN true ELSE false END AS content_covered,
        CASE WHEN BOOL_OR(rc.coverage_status = 'complete') AND COUNT(DISTINCT rc.path) > 0
          AND COUNT(DISTINCT rc.path) FILTER (WHERE rc.covered) = COUNT(DISTINCT rc.path)
          THEN true ELSE false END AS instrumented_covered,
        COALESCE(jsonb_agg(DISTINCT rc.qualifications) FILTER (WHERE rc.qualifications IS NOT NULL), '[]'::jsonb) AS qualification_sets
      FROM window_days wd
      LEFT JOIN route_day_coverage rc ON rc.activity_id = wd.activity_id AND rc.publication_id = wd.publication_id
        AND rc.day = wd.day AND rc.report_kind = 'traffic'
      GROUP BY wd.activity_id, wd.publication_id, wd.day, wd.basis, wd.has_route, wd.has_finite_route
    ),
    traffic_grouped AS (
      SELECT activity_id, publication_id, NULL::text AS destination, COALESCE(MAX(tv.views), 0) AS value, COUNT(*) AS total_days,
        COALESCE(MAX(rt.complete_days), 0) AS complete_days,
        COALESCE(MAX(rt.partial_days), 0) AS partial_days,
        COUNT(*) - COALESCE(MAX(rt.complete_days), 0) - COALESCE(MAX(rt.partial_days), 0) AS unknown_days, COALESCE(MAX(tv.null_count), 0) AS null_count,
        COUNT(*) FILTER (WHERE coverage_status = 'complete' AND has_route AND content_covered) AS attributed_days,
        MAX(rt.observed_at) AS observed_at, COUNT(*) FILTER (WHERE has_finite_route) AS finite_route_days,
        COUNT(*) FILTER (WHERE coverage_status = 'complete' AND has_route AND instrumented_covered) AS instrumented_days,
        CASE WHEN COUNT(*) FILTER (WHERE coverage_status = 'complete' AND has_route AND instrumented_covered) = COUNT(*)
          THEN COALESCE(jsonb_agg(DISTINCT qualification_sets) FILTER (WHERE qualification_sets IS NOT NULL), '[]'::jsonb)
          ELSE '[]'::jsonb END AS qualification_sets,
        MAX(path_count) AS path_count, MAX(finite_path_count) AS finite_path_count, BOOL_OR(path_conflict) AS path_conflict,
        BOOL_OR(corroborated) AS corroborated,
        (array_agg(path_provenance))[1] AS path_provenance, COALESCE(MAX(tv.known_count), 0) AS known_count,
        COALESCE(MAX(tv.unresolved_count), 0) AS unresolved_count, MAX(tv.unresolved_value) AS unresolved_value,
        COALESCE(MAX(tv.unresolved_null_count), 0) AS unresolved_null_count,
        COALESCE(tv.language_bases, '[]'::jsonb) AS language_bases,
        COALESCE(tv.unassigned_language_bases, '[]'::jsonb) AS unassigned_language_bases,
        BOOL_OR(has_route AND NOT has_finite_route) AS requires_conditional_route
      FROM traffic_days JOIN path_evidence USING (activity_id, publication_id)
      LEFT JOIN traffic_window_values tv USING (activity_id, publication_id)
      LEFT JOIN (SELECT * FROM window_report_totals WHERE report_kind = 'traffic') rt USING (activity_id, publication_id)
      GROUP BY activity_id, publication_id, tv.language_bases, tv.unassigned_language_bases
    ),
    outbound_facts AS MATERIALIZED (
      SELECT w.activity_id, w.publication_id, d.report_id, d.day, d.path, d.lookup_path, d.language, d.language_basis, d.to_surface_id AS destination, SUM(d.clicks) AS value,
        COUNT(*) FILTER (WHERE d.clicks IS NULL) AS null_count, COUNT(*) FILTER (WHERE d.clicks IS NOT NULL) AS known_count
      FROM windows w
      JOIN report_days rd ON rd.surface_id = w.surface_id AND rd.report_kind = 'outbound'
        AND rd.day >= w.start_day AND rd.day <= w.end_day
      JOIN ${outbound} d ON d.report_id = rd.id AND d.day = rd.day
      WHERE EXISTS (SELECT 1 FROM window_paths WHERE path_basis = 'strict')
        AND EXISTS (SELECT 1 FROM window_paths p WHERE p.surface_id = w.surface_id AND p.publication_id = w.publication_id
        AND p.path = d.lookup_path
        AND p.path_basis = 'strict' AND d.day >= p.valid_start AND d.day < p.valid_end)
      GROUP BY w.activity_id, w.publication_id, d.report_id, d.day, d.path, d.lookup_path, d.language, d.language_basis, d.to_surface_id
    ),
    outbound_attributed AS (
      SELECT f.activity_id, f.publication_id AS window_publication_id, f.report_id, f.day, f.language, f.language_basis,
        ${effectivePublicationLanguage({ factAlias: "f", publicationAlias: "ap" })} AS effective_language,
        f.destination, MAX(pp.publication_id) AS publication_id, f.value, f.null_count, f.known_count,
        COUNT(DISTINCT pp.publication_id) AS path_matches
      FROM outbound_facts f
      JOIN report_days rd ON rd.id = f.report_id AND rd.day = f.day AND rd.report_kind = 'outbound'
      JOIN window_paths pp ON pp.surface_id = rd.surface_id AND pp.path = f.lookup_path
        AND pp.path_basis = 'strict' AND f.day >= pp.valid_start AND f.day < pp.valid_end
      LEFT JOIN ${publication} ap ON ap.id = pp.publication_id
      GROUP BY f.activity_id, f.publication_id, f.report_id, f.day, f.language, f.language_basis, f.path, f.lookup_path, f.destination, f.value, f.null_count, f.known_count,
        ${effectivePublicationLanguage({ factAlias: "f", publicationAlias: "ap" })}
    ),
    outbound_coverage_days AS (
      SELECT wd.activity_id, wd.publication_id, wd.surface_id, wd.language, wd.day, wd.basis,
        CASE WHEN BOOL_OR(rc.coverage_status = 'complete') THEN 'complete'
          WHEN BOOL_OR(rc.coverage_status = 'partial') THEN 'partial' ELSE 'unknown' END AS coverage_status,
        wd.has_route, wd.has_finite_route,
        CASE WHEN BOOL_OR(rc.coverage_status = 'complete') AND wd.has_route AND wd.has_finite_route
          AND COUNT(DISTINCT rc.path) > 0 AND COUNT(DISTINCT rc.path) FILTER (WHERE rc.covered) = COUNT(DISTINCT rc.path)
          THEN true ELSE false END AS content_covered,
        COALESCE(jsonb_agg(DISTINCT rc.qualifications) FILTER (WHERE rc.qualifications IS NOT NULL), '[]'::jsonb) AS qualification_sets
      FROM window_days wd
      LEFT JOIN route_day_coverage rc ON rc.activity_id = wd.activity_id AND rc.publication_id = wd.publication_id
        AND rc.day = wd.day AND rc.report_kind = 'outbound'
      GROUP BY wd.activity_id, wd.publication_id, wd.surface_id, wd.language, wd.day, wd.basis, wd.has_route, wd.has_finite_route
    ),
    outbound_coverage_grouped AS (
      SELECT activity_id, publication_id, surface_id, MAX(language) AS language, SUM(0) AS value, COUNT(*) AS total_days,
        COALESCE(MAX(rt.complete_days), 0) AS complete_days,
        COALESCE(MAX(rt.partial_days), 0) AS partial_days,
        COUNT(*) - COALESCE(MAX(rt.complete_days), 0) - COALESCE(MAX(rt.partial_days), 0) AS unknown_days, 0 AS null_count,
        COUNT(*) FILTER (WHERE coverage_status = 'complete' AND has_route AND content_covered) AS attributed_days,
        MAX(rt.observed_at) AS observed_at, '[]'::jsonb AS qualification_sets
      FROM outbound_coverage_days
      LEFT JOIN (SELECT * FROM window_report_totals WHERE report_kind = 'outbound') rt USING (activity_id, publication_id)
      GROUP BY activity_id, publication_id, surface_id
    ),
    outbound_fact_grouped AS (
      SELECT oa.activity_id, oa.window_publication_id, oa.publication_id, oa.destination, oa.effective_language, oa.language_basis,
        SUM(oa.value) AS value, SUM(oa.null_count) AS null_count, SUM(oa.known_count) AS known_count,
        COALESCE(jsonb_agg(DISTINCT COALESCE(oa.language_basis, 'legacy') ORDER BY COALESCE(oa.language_basis, 'legacy')),
          '[]'::jsonb) AS language_bases,
        COALESCE(jsonb_agg(DISTINCT COALESCE(oa.language_basis, 'legacy') ORDER BY COALESCE(oa.language_basis, 'legacy'))
          FILTER (WHERE oa.effective_language = 'unassigned'), '[]'::jsonb) AS unassigned_language_bases
      FROM outbound_attributed oa
      GROUP BY oa.activity_id, oa.window_publication_id, oa.publication_id, oa.destination, oa.effective_language, oa.language_basis
    ),
    outbound_grouped AS (
      -- Keep one coverage row per selected publication and one row per
      -- destination fact. The consumer forms the destination union for this
      -- selected action and infers an exhaustive zero without making SQL
      -- materialize every publication x destination pair on the source host.
      SELECT c.activity_id, c.publication_id, NULL::text AS destination,
        0::numeric AS value, c.total_days, c.complete_days, c.partial_days, c.unknown_days,
        0::bigint AS null_count, c.attributed_days, c.observed_at,
        c.qualification_sets, pe.path_count, pe.finite_path_count, pe.path_conflict, pe.corroborated, pe.path_provenance,
        NULL::text AS language_basis, 0::bigint AS known_count, 0::bigint AS unresolved_count, NULL::numeric AS unresolved_value,
        0::bigint AS unresolved_null_count, '[]'::jsonb AS language_bases, '[]'::jsonb AS unassigned_language_bases
      FROM outbound_coverage_grouped c
      JOIN path_evidence pe ON pe.activity_id = c.activity_id AND pe.publication_id = c.publication_id
      UNION ALL
      SELECT c.activity_id, c.publication_id, f.destination,
        CASE WHEN f.effective_language = c.language THEN f.value ELSE NULL END AS value,
        c.total_days, c.complete_days, c.partial_days, c.unknown_days,
        CASE WHEN f.effective_language = c.language THEN COALESCE(f.null_count, 0) ELSE 0 END AS null_count, c.attributed_days, c.observed_at,
        c.qualification_sets, pe.path_count, pe.finite_path_count, pe.path_conflict, pe.corroborated, pe.path_provenance,
        CASE WHEN f.effective_language = c.language THEN f.language_basis ELSE NULL END AS language_basis,
        CASE WHEN f.effective_language = c.language THEN COALESCE(f.known_count, 0) ELSE 0 END AS known_count,
        CASE WHEN f.effective_language <> c.language AND f.effective_language = 'unassigned'
          AND (f.null_count > 0 OR COALESCE(f.value, 0) <> 0) THEN 1 ELSE 0 END AS unresolved_count,
        CASE WHEN f.effective_language <> c.language AND f.effective_language = 'unassigned' AND f.value IS NOT NULL THEN f.value ELSE NULL END AS unresolved_value,
        CASE WHEN f.effective_language <> c.language AND f.effective_language = 'unassigned' THEN COALESCE(f.null_count, 0) ELSE 0 END AS unresolved_null_count,
        CASE WHEN f.effective_language = c.language THEN f.language_bases ELSE '[]'::jsonb END AS language_bases,
        CASE WHEN f.effective_language <> c.language AND f.effective_language = 'unassigned' THEN f.unassigned_language_bases ELSE '[]'::jsonb END AS unassigned_language_bases
      FROM outbound_coverage_grouped c
      JOIN outbound_fact_grouped f ON f.activity_id = c.activity_id AND f.window_publication_id = c.publication_id
        AND f.publication_id = c.publication_id
      JOIN path_evidence pe ON pe.activity_id = c.activity_id AND pe.publication_id = c.publication_id
    )
    SELECT * FROM (
      SELECT 'traffic'::text, activity_id, publication_id, destination, value, total_days, complete_days, partial_days, unknown_days, null_count, attributed_days, observed_at,
        finite_route_days, path_count, finite_path_count, path_conflict, corroborated, qualification_sets, NULL::text AS language_basis, path_provenance, instrumented_days, known_count, unresolved_count, unresolved_value, language_bases, unassigned_language_bases, unresolved_null_count, requires_conditional_route FROM traffic_grouped
      UNION ALL
      SELECT 'outbound'::text, activity_id, publication_id, destination, value, total_days, complete_days, partial_days, unknown_days, null_count, attributed_days, observed_at,
        NULL::bigint, path_count, finite_path_count, path_conflict, corroborated, qualification_sets, NULL::text AS language_basis, path_provenance, NULL::bigint, known_count, unresolved_count, unresolved_value, language_bases, unassigned_language_bases, unresolved_null_count, false AS requires_conditional_route FROM outbound_grouped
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
      prior.knownCount += row.knownCount;
      prior.attributedDays = Math.max(prior.attributedDays, row.attributedDays);
      prior.observedAt = prior.observedAt && row.observedAt ? (prior.observedAt > row.observedAt ? prior.observedAt : row.observedAt) : prior.observedAt ?? row.observedAt;
      prior.pathCount = Math.max(prior.pathCount, row.pathCount);
      prior.finitePathCount = Math.max(prior.finitePathCount, row.finitePathCount);
      prior.corroborated ||= row.corroborated;
      prior.instrumentedDays = Math.max(prior.instrumentedDays, row.instrumentedDays);
      prior.requiresConditionalRoute ||= row.requiresConditionalRoute;
      prior.unresolvedCount += row.unresolvedCount;
      prior.unresolvedValue = prior.unresolvedValue === null || row.unresolvedValue === null
        ? prior.unresolvedValue ?? row.unresolvedValue : prior.unresolvedValue + row.unresolvedValue;
      prior.languageBases = mergeLanguageBases(prior.languageBases, row.languageBases);
      prior.languageBasis = languageBasisFor(prior.languageBases);
      prior.unassignedLanguageBases = mergeLanguageBases(prior.unassignedLanguageBases, row.unassignedLanguageBases);
      prior.unresolvedNullCount += row.unresolvedNullCount;
      if (prior.qualificationSets === null) prior.qualificationSets = row.qualificationSets;
      if (prior.pathProvenance === null) prior.pathProvenance = row.pathProvenance;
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
  return row && row.totalDays === horizon && row.completeDays === horizon && row.attributedDays === horizon &&
    row.nullCount === 0 && row.unresolvedCount === 0 && Number.isFinite(row.value);
}
function knownFactValue(row, unit, language, context = {}) {
  // A coalesced sum alone cannot distinguish an observed zero from all-null
  // or absent facts. Keep the witness through grouping before showing it.
  if (typeof language !== "string" || !language) throw new TypeError("knownFactValue requires the selected language");
  if (!row || (row.knownCount <= 0 && row.nullCount <= 0 && row.unresolvedCount <= 0)) return {};
  const decision = aggregateDecision(row, unit, language, { coverageOverride: context.coverage });
  const result = { ...context, language, value: decision.value, unit, status: decision.status,
    quantityStatus: decision.quantityStatus, coverage: decision.coverage, basis: context.basis ?? decision.basis,
    reasons: decision.reasons, languageBases: row.languageBases, languageBasis: row.languageBasis };
  if (row.knownCount > 0 && Number.isFinite(row.value)) result.knownValue = row.value;
  return result;
}
function unresolvedFactValue(row, unit, context = {}, { population } = {}) {
  if (!row || row.unresolvedCount <= 0) return {};
  const coverage = context.coverage ?? rowCoverage(row);
  const unresolvedKnownSum = Number.isFinite(row.unresolvedValue) ? row.unresolvedValue : null;
  const unresolvedHasNull = Number(row.unresolvedNullCount ?? 0) > 0;
  const quantity = measurement.summarizeQuantity({ unit, language: "unassigned", knownSum: unresolvedKnownSum,
    selectedCount: Number(row.unresolvedCount), hasNull: unresolvedHasNull, coverage });
  const unresolvedLanguageBasis = languageBasisFor(row.unassignedLanguageBases);
  const unresolvedPopulation = population ?? context.population;
  const unresolvedMeasurement = {
    value: quantity.value, unit, status: quantity.status, quantityStatus: quantity.quantityStatus,
    coverage: quantity.coverage, basis: context.basis ?? quantity.basis, reasons: quantity.reasons,
    language: "unassigned", languageBases: row.unassignedLanguageBases, languageBasis: unresolvedLanguageBasis,
    timeZone: context.timeZone, period: context.period, population: unresolvedPopulation,
    observedAt: context.observedAt
  };
  if (unresolvedKnownSum !== null) unresolvedMeasurement.knownValue = unresolvedKnownSum;
  return { ...context, unresolvedCount: row.unresolvedCount,
    ...(unresolvedHasNull ? { unresolvedNullCount: row.unresolvedNullCount, unresolvedHasNull: true } : {}), unresolvedMeasurement };
}
function rowCoverage(row) {
  const partialCoverage = Number(row?.partialDays ?? 0) > 0;
  const unknownCoverage = Number(row?.unknownDays ?? 0) > 0;
  return unknownCoverage ? "unknown" : partialCoverage ? "partial" : "complete";
}
function aggregateDecision(row, unit, language = "all", { conditionalEntitled = false, coverageOverride } = {}) {
  if (!row) return measurement.summarizeQuantity({ unit, language, knownSum: null, coverage: "unknown" });
  const coverage = coverageOverride ?? rowCoverage(row);
  const complete = coverage === "complete" && Number(row.totalDays ?? 0) > 0 &&
    Number(row.completeDays ?? 0) === Number(row.totalDays ?? 0);
  const strictAbsenceEntitled = complete && Number(row.attributedDays ?? 0) === Number(row.totalDays ?? 0) &&
    Number(row.instrumentedDays ?? 0) === Number(row.totalDays ?? 0);
  // Estimated cohorts can establish an absent zero from corroborated URL
  // continuity even when the route is not strictly instrumented. This is a
  // separate entitlement from capture coverage: only the caller that has
  // already proved the approved conditional path may pass it through.
  const conditionalAbsenceEntitled = conditionalEntitled === true && complete &&
    Number(row.attributedDays ?? 0) === Number(row.totalDays ?? 0) &&
    Number(row.knownCount ?? 0) === 0 && Number(row.nullCount ?? 0) === 0 &&
    Number(row.unresolvedCount ?? 0) === 0 && Number.isFinite(row.value) && row.value === 0;
  return measurement.summarizeQuantity({
    unit,
    language,
    knownSum: Number.isFinite(row.value) ? row.value : null,
    selectedCount: Number(row.knownCount ?? 0) + Number(row.nullCount ?? 0),
    hasNull: Number(row.nullCount ?? 0) > 0,
    unassignedKnownSum: Number.isFinite(row.unresolvedValue) ? row.unresolvedValue : 0,
    unassignedHasNull: Number(row.unresolvedNullCount ?? 0) > 0 ||
      (Number(row.unresolvedCount ?? 0) > 0 && !Number.isFinite(row.unresolvedValue)),
    coverage,
    absenceEntitled: strictAbsenceEntitled || conditionalAbsenceEntitled,
  });
}
async function readForecastBaselines({ read, activities, configuration = {}, horizon, now = new Date(), table = defaultTable,
  articleBasis = "strict", evidencePage, evidenceLimit, owner = {}, requestedDestination } = {}) {
  if (typeof read !== "function") throw fail("invalid_reader", "readForecastBaselines requires read(sql, parameters)");
  if (!Number.isInteger(horizon) || ![30, 365].includes(horizon)) throw fail("invalid_horizon");
  if (!["strict", "estimated"].includes(articleBasis)) throw fail("invalid_article_basis");
  if (evidencePage !== undefined && (!Number.isInteger(evidencePage) || evidencePage < 1 || evidencePage > 10000)) throw fail("invalid_evidence_page");
  if (evidenceLimit !== undefined && (!Number.isInteger(evidenceLimit) || evidenceLimit < 1 || evidenceLimit > 100)) throw fail("invalid_evidence_limit");
  if ((evidencePage !== undefined || evidenceLimit !== undefined) && activities.length !== 1) throw fail("evidence_selection_required");
  if (!Array.isArray(activities) || activities.length > MAX_ACTIVITIES) throw fail("invalid_activities");
  const articles = activities.filter((activity) => isObject(activity) && ARTICLE_TYPES.has(activity.type));
  const surfaces = unique(articles.map((activity) => activity.surface));
  const publications = await readPublications(read, table, surfaces, {
    includeNewsletterPromotions: articles.some((activity) =>
      (activity.type === "newsletter" || activity.type === "translation") && activity.surface === "simple-aws")
  });
  const observationPublications = publications.map((publication) => ({ ...publication,
    timeZone: sourceConfiguration(configuration, publication.source).timeZone,
    selector: sourceConfiguration(configuration, publication.source) }));
  const articleObservations = await readArticleViewObservations({ read, table, publications: observationPublications, horizon, now });
  const { byActivity, windows } = publicationCandidates(articles, publications, configuration, horizon, now, articleBasis);
  const selectors = selectorRows(configuration, surfaces);
  const rows = [];
  for (let offset = 0; offset < windows.length; offset += MAX_WINDOWS_PER_QUERY) {
    const chunk = windows.slice(offset, offset + MAX_WINDOWS_PER_QUERY);
    const grouped = await readGroupedCohorts(read, table, chunk, selectors);
    for (const row of grouped) {
      const activityIds = chunk.find((window) => window.activityId === row.activityId && window.publicationId === row.publicationId)?.activityIds ?? [row.activityId];
      for (const activityId of activityIds) rows.push(activityId === row.activityId ? row : { ...row, activityId });
    }
  }
  const traffic = indexRows(rows, "traffic");
  const baselines = new Map();
  const observedAssumptions = [];
  const compatibleWindows = [];
  const compatibleWindowIndex = new Map();
  for (const activity of articles) {
    const activityBasis = articleBasis === "estimated" && ["donde-aprendo-aws", "aws-for-engineers"].includes(activity.surface)
      ? "estimated" : "strict";
    const formatApproximation = formatApproximationFor(activity);
    const candidates = byActivity.get(activity.id) ?? [];
    const candidateByPublication = new Map(candidates.map((candidate) => [candidate.publication.id, candidate]));
    const samples = [];
    const exclusions = [];
    // Translation baselines use source-language traffic only as an explicit
    // format approximation. The source rate remains useful when it is
    // available, but is labeled as estimated below instead of as a measured
    // effect of the untranslated action.
    const outboundRows = rows.filter((row) => row.family === "outbound" && row.activityId === activity.id);
    const outboundCoverage = new Map(outboundRows.filter((row) => row.destination === null)
      .map((row) => [row.publicationId, row]));
    const outboundFacts = outboundRows.filter((row) => row.destination !== null);
    const outboundByDestination = new Map();
    for (const row of outboundFacts) {
      const facts = outboundByDestination.get(row.destination) ?? new Map();
      const destinationPrior = facts.get(row.publicationId);
      if (!destinationPrior) facts.set(row.publicationId, row);
      else {
        destinationPrior.value = destinationPrior.value === null || row.value === null ? destinationPrior.value ?? row.value : destinationPrior.value + row.value;
        destinationPrior.nullCount += row.nullCount;
        destinationPrior.knownCount += row.knownCount;
        destinationPrior.completeDays = Math.max(destinationPrior.completeDays, row.completeDays);
        destinationPrior.partialDays = Math.max(destinationPrior.partialDays, row.partialDays);
        destinationPrior.unknownDays = Math.max(destinationPrior.unknownDays, row.unknownDays);
        destinationPrior.attributedDays = Math.max(destinationPrior.attributedDays, row.attributedDays);
        destinationPrior.totalDays = Math.max(destinationPrior.totalDays, row.totalDays);
        destinationPrior.languageBases = mergeLanguageBases(destinationPrior.languageBases, row.languageBases);
        destinationPrior.languageBasis = languageBasisFor(destinationPrior.languageBases);
        destinationPrior.unassignedLanguageBases = mergeLanguageBases(destinationPrior.unassignedLanguageBases, row.unassignedLanguageBases);
        destinationPrior.unresolvedNullCount += row.unresolvedNullCount;
        destinationPrior.unresolvedCount += row.unresolvedCount;
        destinationPrior.unresolvedValue = destinationPrior.unresolvedValue === null || row.unresolvedValue === null
          ? destinationPrior.unresolvedValue ?? row.unresolvedValue : destinationPrior.unresolvedValue + row.unresolvedValue;
        destinationPrior.observedAt = destinationPrior.observedAt && row.observedAt
          ? (destinationPrior.observedAt > row.observedAt ? destinationPrior.observedAt : row.observedAt)
          : destinationPrior.observedAt ?? row.observedAt;
      }
      outboundByDestination.set(row.destination, facts);
    }
    const configuredDestinations = new Set((owner?.forecast?.assumptions ?? [])
      .filter((row) => row?.activityId === activity.id && row?.horizon === horizon && row?.kind === "traffic-rate" &&
        row?.source === activity.surface && typeof row.destination === "string")
      .map((row) => normalizeOutboundSurface(row.destination)));
    if (typeof requestedDestination === "string" && requestedDestination) configuredDestinations.add(normalizeOutboundSurface(requestedDestination));
    const outboundDestinations = new Set([...outboundByDestination.keys(), ...configuredDestinations]);
    const populations = [];
    const rateExclusions = [];
    for (const candidate of candidates) {
      const { publication } = candidate;
      const observation = articleObservations.get(publication.id);
      const nativeExclusions = observation?.exclusions ?? [];
      const nativeGenericReasons = new Set(nativeExclusions
        .filter((exclusion) => !Object.hasOwn(exclusion, "observationId"))
        .map((exclusion) => exclusion.reason));
      if (activity.type !== "translation" && (observation?.sample || candidate.reason || nativeExclusions.some(({ reason }) => reason !== "missing-dated-cohort"))) {
        for (const exclusion of nativeExclusions) exclusions.push({ ...exclusion, publicationId: publication.id });
      }
      const useNativeSample = Boolean(observation?.sample) && activity.type !== "translation" && candidate.reason !== "newsletter-edition-unverified";
      if (useNativeSample) {
        samples.push({ ...observation.sample, publicationId: publication.id, source: observation.sample.source ?? "owner",
          ...(publication.newsletterPromotions?.length ? { newsletterPromotions: publication.newsletterPromotions } : {}) });
      } else if (candidate.reason) {
        if (!nativeGenericReasons.has(candidate.reason)) {
          exclusions.push({ contentId: publication.url, publicationId: publication.id, reason: candidate.reason,
            ...(candidate.start ? { startDate: candidate.start, endDate: candidate.end } : {}) });
        }
        continue;
      }
      const trafficRow = traffic.get(`${activity.id}\u0000${publication.id}\u0000`);
      const strictEvidence = trafficRow?.finitePathCount > 0 && trafficRow.finiteRouteDays === horizon
        && trafficRow.instrumentedDays === horizon && trafficRow.requiresConditionalRoute !== true;
      const conditionalEvidence = !trafficRow?.pathConflict && trafficRow?.pathCount === 1 && trafficRow.corroborated;
      const conditionalAllowed = !candidate.conditionalReason && conditionalEvidence;
      const conditionalDependency = trafficRow?.requiresConditionalRoute === true ||
        Number(trafficRow?.attributedDays ?? 0) > Number(trafficRow?.instrumentedDays ?? 0);
      const pathEvidenceEligible = activityBasis !== "estimated" || strictEvidence || conditionalAllowed;
      const hasComparableTraffic = completeAttributedWindow(trafficRow, horizon) && pathEvidenceEligible;
      if (!useNativeSample && hasComparableTraffic) {
        const conditionalEntitled = activityBasis === "estimated" && !strictEvidence && conditionalAllowed && conditionalDependency;
        const quantity = aggregateDecision(trafficRow, "views", candidate.cohortLanguage, { conditionalEntitled });
        samples.push({ contentId: publication.url, publicationId: publication.id, value: quantity.value, unit: "views",
          startDate: candidate.start, endDate: candidate.end, observedAt: trafficRow.observedAt, source: "ga4", path: candidate.path,
          ...(publication.newsletterPromotions?.length ? { newsletterPromotions: publication.newsletterPromotions } : {}),
          attributedDays: trafficRow.attributedDays, unattributedDays: Math.max(0, trafficRow.totalDays - trafficRow.attributedDays),
          qualificationSets: trafficRow.qualificationSets, languageBases: trafficRow.languageBases,
          languageBasis: trafficRow.languageBasis,
          pathEvidence: trafficRow.pathProvenance,
          quantityStatus: quantity.quantityStatus, coverage: quantity.coverage,
          // Format is a proxy for classification. It cannot upgrade capture.
          ...(activityBasis === "estimated" && !strictEvidence ? { basis: "conditional" }
            : activity.type === "translation" ? { basis: "format" }
              : activityBasis === "estimated" ? { basis: "strict" } : {}) });
      } else if (!useNativeSample) {
        const trafficContext = trafficExclusionContext(activity, candidate, publication, trafficRow,
          { activityBasis, strictEvidence, conditionalAllowed });
        const context = trafficContext.context;
        const knownViews = knownFactValue(trafficRow, "views", candidate.cohortLanguage, context);
        exclusions.push({ contentId: publication.url, publicationId: publication.id,
          reason: trafficRow?.unresolvedCount > 0 ? "unresolved-language-quantity"
            : activityBasis === "estimated" && candidate.conditionalReason && !strictEvidence ? candidate.conditionalReason
            : activityBasis === "estimated" && !pathEvidenceEligible ? "path-history-not-corroborated-or-changed" : trafficRow?.completeDays === trafficRow?.totalDays && trafficRow?.attributedDays < trafficRow?.totalDays
            ? trafficRow?.finitePathCount < 1 ? "path-attribution-unverified" : "content-instrumentation-coverage-unverified"
            : trafficRow?.completeDays > 0 ? "partial" : "history-unavailable",
          startDate: candidate.start, endDate: candidate.end,
          ...(trafficRow ? { completeDays: trafficRow.completeDays, totalDays: trafficRow.totalDays,
            ...(trafficRow.attributedDays !== undefined ? { attributedDays: trafficRow.attributedDays } : {}) } : {}),
          ...unresolvedFactValue(trafficRow, "views", context,
            { population: trafficContext.unassignedPopulation }), ...knownViews });
      }
      // Arrival detail describes measured source traffic. Do not attach it to
      // a translation action whose baseline is only a format approximation.
      if (hasComparableTraffic && activity.type !== "translation") {
        const window = { activityId: activity.id, publicationId: publication.id, source: activity.surface, language: candidate.cohortLanguage,
          start: candidate.start, end: addDays(candidate.end, 1), activityIds: [activity.id] };
        const key = [window.publicationId, window.source, window.language, window.start, window.end].join("\u0000");
        const prior = compatibleWindowIndex.get(key);
        if (prior) prior.activityIds.push(activity.id);
        else { compatibleWindowIndex.set(key, window); compatibleWindows.push(window); }
      }
      const coverageRow = outboundCoverage.get(publication.id);
      populations.push({ publicationId: publication.id, trafficValue: trafficRow?.value,
        hasComparableTraffic, clickComplete: completeAttributedWindow(coverageRow, horizon),
        viewBasis: hasComparableTraffic && activityBasis === "estimated" && !strictEvidence && conditionalAllowed
          ? "conditional" : hasComparableTraffic ? "strict" : null });
    }
    const clickPopulation = populations.filter((row) => row.clickComplete);
    const comparablePopulation = clickPopulation.filter((row) => row.hasComparableTraffic && Number.isFinite(row.trafficValue));
    const comparableByPublication = new Map(comparablePopulation.map((row) => [row.publicationId, row]));
    const clickByPublication = new Map(clickPopulation.map((row) => [row.publicationId, row]));
    const comparableViews = comparablePopulation.reduce((total, row) => total + row.trafficValue, 0);
    const outboundRates = [];
    for (const destination of outboundDestinations) {
      const facts = outboundByDestination.get(destination) ?? new Map();
      let denominator = comparableViews;
      let sampleSize = comparablePopulation.length;
      let numerator = 0;
      let knownSampleSize = clickPopulation.length;
      let conditionalSampleSize = comparablePopulation.filter((item) => item.viewBasis === "conditional").length;
      let observedAt;
      let languageBases = [];
      for (const [publicationId, item] of facts) {
        const clickRow = clickByPublication.get(publicationId);
        if (clickRow && item.unresolvedCount > 0) {
          knownSampleSize -= 1;
          const comparableRow = comparableByPublication.get(publicationId);
          if (comparableRow) {
            sampleSize -= 1;
            denominator -= comparableRow.trafficValue;
            if (comparableRow.viewBasis === "conditional") conditionalSampleSize -= 1;
          }
          continue;
        }
        if (clickRow && item.nullCount > 0) {
          knownSampleSize -= 1;
          const comparableRow = comparableByPublication.get(publicationId);
          if (comparableRow) {
            sampleSize -= 1;
            denominator -= comparableRow.trafficValue;
            if (comparableRow.viewBasis === "conditional") conditionalSampleSize -= 1;
          }
          continue;
        }
        if (clickRow && item.nullCount === 0 && comparableByPublication.has(publicationId) && Number.isFinite(item.value)) {
          numerator += item.value;
          observedAt = observedAt && item.observedAt ? (observedAt > item.observedAt ? observedAt : item.observedAt) : observedAt ?? item.observedAt;
          languageBases = mergeLanguageBases(languageBases, item.languageBases);
        }
      }
      // A complete click window with no destination row is an exhaustive zero.
      // It is already included in the common K/B population above, so no
      // synthetic per-publication fact or exclusion is needed.
      for (const [publicationId, item] of facts) {
        const candidate = candidateByPublication.get(publicationId);
        const publication = candidate?.publication;
        const outboundContext = candidate && publication ? outboundExclusionContext(activity, candidate, publication, item) : { context: {}, unassignedPopulation: undefined };
        const context = outboundContext.context;
        const publicationContext = publication?.url ? { contentId: publication.url } : {};
        const selectedEvidence = knownFactValue(item, "clicks", activity.language, context);
        const unresolvedEvidence = unresolvedFactValue(item, "clicks", context,
          { population: outboundContext.unassignedPopulation });
        const quantityEvidence = { ...unresolvedEvidence, ...selectedEvidence };
        let reason;
        if (!clickByPublication.has(publicationId)) reason = "mismatched-coverage";
        else if (item.unresolvedCount > 0) reason = "unresolved-language-quantity";
        else if (item.nullCount > 0) reason = "mismatched-coverage";
        else if (!comparableByPublication.has(publicationId)) reason = "missing-compatible-traffic";
        if (reason) rateExclusions.push({ ...publicationContext, publicationId, destination, reason,
          ...(candidate ? { startDate: candidate.start, endDate: candidate.end } : {}),
          completeDays: item.completeDays, totalDays: item.totalDays, ...quantityEvidence });
      }
      if (sampleSize > 0 && denominator > 0) {
        const value = numerator / denominator;
        const conditional = conditionalSampleSize > 0;
        const formatRate = activity.type === "translation";
        outboundRates.push({ destination, value, status: formatRate || conditional ? "estimated" : "complete", unit: "clicks-per-view", inputUnit: "views", outputUnit: "clicks",
          sampleSize, numerator, denominator, source: "ga4", languageBases, languageBasis: languageBasisFor(languageBases),
          ...(formatRate ? { formatApproximation } : {}),
          ...(conditional ? { basis: "conditional" } : formatRate ? { basis: "format" } : {}) });
        observedAssumptions.push({ activityId: activity.id, horizon, kind: "traffic-rate", source: activity.surface,
          destination, value, inputUnit: "views", outputUnit: "clicks",
          evidence: "Observed GA4 outbound clicks over the matching article-age cohort", basis: "observed-ga4",
          ...(formatRate || conditional ? { status: "estimated" } : {}) });
      } else if (knownSampleSize > 0) {
        outboundRates.push({ destination, value: null, status: "unknown", unit: "clicks-per-view", inputUnit: "views", outputUnit: "clicks",
          // Keep the numerator scoped to the actual view/click intersection.
          // Known clicks outside that intersection stay in rateExclusions.
          sampleSize, numerator: sampleSize > 0 ? numerator : 0, denominator: sampleSize > 0 ? denominator : null,
          reason: "missing-compatible-denominator", source: "ga4", languageBases, languageBasis: languageBasisFor(languageBases) });
      }
    }
    const sampleValues = samples.map((sample) => sample.value).filter((value) => typeof value === "number" && Number.isFinite(value));
    const sortedValues = [...sampleValues].sort((left, right) => left - right);
    const sum = sampleValues.reduce((total, value) => total + value, 0);
    const median = sortedValues.length === 0 ? null : sortedValues.length % 2
      ? sortedValues[(sortedValues.length - 1) / 2]
      : (sortedValues[sortedValues.length / 2 - 1] + sortedValues[sortedValues.length / 2]) / 2;
    const pathEvidence = [...new Map(samples.flatMap((sample) => {
      const values = jsonValue(sample.pathEvidence, []);
      return (Array.isArray(values) ? values : [values]).filter(isObject).map((item) => [JSON.stringify(item), item]);
    })).values()];
    const publicSamples = samples.map(({ qualificationSets, ...sample }) => sample).sort(evidenceOrder);
    const publicRateExclusions = rateExclusions.map((item) => ({ ...item, evidenceKind: "rate-exclusion" }));
    const allExclusions = exclusions.concat(publicRateExclusions).sort(evidenceOrder);
    const evidencePageData = paginateEvidence(publicSamples, allExclusions, evidencePage ?? 1, evidenceLimit ?? 100);
    const pageRateExclusions = evidencePageData.exclusions.filter((item) => item.evidenceKind === "rate-exclusion");
    const evidenceStart = samples.map((sample) => sample.startDate).filter(dateValue).sort()[0] ?? null;
    const evidenceEnd = samples.map((sample) => sample.endDate).filter(dateValue).sort().at(-1) ?? null;
    const actualBasis = samples.some((sample) => sample.basis === "conditional") ? "conditional"
      : activity.type === "translation" && samples.length ? "format" : "strict";
    baselines.set(activity.id, {
      value: samples.length ? sum / samples.length : null,
      status: samples.length ? ["conditional", "format"].includes(actualBasis) ? "estimated" : "complete" : "unknown", unit: "views", sampleSize: samples.length,
      evidence: { horizon, articleBasis, basis: actualBasis,
        quantityStatus: samples.length ? "complete" : "unknown",
        coverage: samples.length ? actualBasis === "conditional" ? "partial" : "complete" : "unknown",
        ...(actualBasis === "conditional" ? { activationDate: "2024-11-01" } : {}),
        ...(formatApproximation ? { formatApproximation } : {}),
        ...(activityBasis === "estimated" && pathEvidence.length ? { pathEvidence } : {}),
        ...(evidenceStart ? { startDate: evidenceStart } : {}), ...(evidenceEnd ? { endDate: evidenceEnd } : {}),
        sum, mean: samples.length ? sum / samples.length : null, median, zeros: sampleValues.filter((value) => value === 0).length,
        sampleSize: samples.length, sampleTotal: samples.length, exclusionCount: allExclusions.length, exclusionTotal: allExclusions.length,
        truncated: evidencePageData.samplesPage.nextPage !== null || evidencePageData.exclusionsPage.nextPage !== null,
        samples: evidencePageData.samples, exclusions: evidencePageData.exclusions,
        evidencePage: { page: evidencePageData.page, limit: evidencePageData.limit,
          samples: evidencePageData.samplesPage, exclusions: evidencePageData.exclusionsPage },
        ...(actualBasis === "strict" ? { qualifications: [...new Map(samples.flatMap((sample) => flattenQualifications(sample.qualificationSets)).map((item) => [JSON.stringify(item), item])).values()] } : {}),
        ...(outboundRates.length ? { outboundRates } : {}), ...(pageRateExclusions.length ? { rateExclusions: pageRateExclusions } : {}) }
    });
  }
  return { baselines, observedAssumptions, windows: compatibleWindows };
}

export { paginateEvidence, readForecastBaselines };
