#!/usr/bin/env node

/*
 * Build the Git-owned part of an audience catalog cut.
 *
 * This command deliberately reads tracked files from the revision named by
 * Git, rather than the working tree.  It therefore cannot accidentally mix a
 * checked-out edit with the revision recorded in the artifact.  Provider
 * credentials, S3 state, and provider responses are not inputs to this
 * command.  The read-only acquisition evidence joins those facts to this
 * artifact separately.
 */

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildContentStatsProjection } from "./build-content-stats-inputs.mjs";
import { nativePathLookup } from "../infra/audience-path-lookup.mjs";
import { pathStateConflict } from "../infra/audience-publication-path-identity.mjs";
import forecast from "../infra/audience-forecast.cjs";
import catalogPublic from "../infra/audience-catalog-public.cjs";
import { validateCatalogReferences } from "../infra/audience-catalog-validation.mjs";
import { audienceReachSelectionFromVideos, resolveVideos } from "../src/content/videos.mjs";
import {
  rehearsalKey,
  AUDIENCE_ACCOUNT,
  AUDIENCE_CANDIDATE_BUCKET_PATTERN,
  AUDIENCE_CANDIDATE_KEY,
  AUDIENCE_MEASUREMENTS_MIGRATION_VERSION,
  AUDIENCE_PRODUCTION_BUCKET_PATTERN,
  AUDIENCE_PRODUCTION_DATABASE,
  AUDIENCE_PRODUCTION_KEY,
  AUDIENCE_REGION,
} from "../infra/audience-target.mjs";

const SCRIPT_DIRECTORY = dirname(fileURLToPath(import.meta.url));
const REPOSITORY_ROOT = resolve(SCRIPT_DIRECTORY, "..");
const SOURCE_ORDER = [
  "caylent",
  "builder-center",
  "simple-aws",
  "cloudy-things",
  "donde-aprendo-aws",
  "aws-for-engineers"
];
const AUTOMATIC_SOURCE_IDS = new Set(SOURCE_ORDER);
const ARTICLE_INVENTORY_PATH = "src/content/articles.json";
const CONTENT_INPUT_PATH = "public/_content-stats/inputs.json";
const VIDEOS_PATH = "src/content/videos.json";
const TALKS_PATH = "src/content/talks.json";
const BOOKS_PATH = "src/content/books.json";
const PROFILE_PATH = "src/content/profile.json";
const FORECAST_PATH = "src/content/audience-forecast.json";
const GIT_CONFIG_PATH = "src/content/audience-config.json";
const SENSITIVE_KEY = /(?:api.?key|secret|token|credential|password|private.?key)/iu;
const { projectCatalog } = catalogPublic;

function git(...args) {
  return execFileSync("git", args, {
    cwd: REPOSITORY_ROOT,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"]
  }).trim();
}

function trackedJson(revision, path) {
  let raw;
  try {
    raw = execFileSync("git", ["show", `${revision}:${path}`], {
      cwd: REPOSITORY_ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"]
    });
  } catch (error) {
    throw new Error(`Git revision ${revision} does not contain ${path}`, { cause: error });
  }
  try {
    return JSON.parse(raw);
  } catch (error) {
    throw new Error(`Git file ${path} is not valid JSON at ${revision}`, { cause: error });
  }
}

function trackedForecast(revision) {
  if (git("ls-tree", "--name-only", revision, "--", FORECAST_PATH) === "") {
    // Rebuilding a pre-forecast catalog revision preserves its empty scenario.
    return { activities: [], assumptions: [], effort: [] };
  }
  return trackedJson(revision, FORECAST_PATH);
}

function trackedExists(revision, path) {
  return git("ls-tree", "--name-only", revision, "--", path) !== "";
}

function postCutInput(config) {
  object(config, GIT_CONFIG_PATH);
  if (!Array.isArray(config.sources) || !config.selectors || typeof config.selectors !== "object" || Array.isArray(config.selectors)) {
    throw new Error(`${GIT_CONFIG_PATH} must contain sources and selectors`);
  }
  return {
    schemaVersion: 15,
    definitionVersion: 1,
    sources: clone(config.sources),
    ...clone(config.selectors)
  };
}

function object(value, label) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label} must be an object`);
  }
  return value;
}

function nonEmpty(value, label) {
  if (typeof value !== "string" || value.trim() === "") throw new Error(`${label} must be non-empty`);
  return value;
}

function clone(value) {
  return value === undefined ? undefined : structuredClone(value);
}

function safeString(value, label) {
  nonEmpty(value, label);
  if (SENSITIVE_KEY.test(label)) throw new Error(`Sensitive field is not allowed in ${label}`);
  return value;
}

function assertNoSensitiveValues(value, path = "artifact") {
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertNoSensitiveValues(item, `${path}[${index}]`));
    return;
  }
  if (!value || typeof value !== "object") return;
  for (const [key, child] of Object.entries(value)) {
    if (SENSITIVE_KEY.test(key)) throw new Error(`Sensitive key ${path}.${key} is not allowed in the Git artifact`);
    assertNoSensitiveValues(child, `${path}.${key}`);
  }
}

function sourceSelector(source, newsletter, input) {
  const id = nonEmpty(source.id, "source.id");
  switch (id) {
    case "caylent":
      return {
        authorId: safeString(source.authorId, "caylent.selector.authorId"),
        language: safeString(source.language, "caylent.selector.language"),
        originality: safeString(source.originality, "caylent.selector.originality")
      };
    case "builder-center":
      return {
        authorId: safeString(source.authorId, "builder-center.selector.authorId"),
        builderArticleDates: clone(input.builderArticleDates ?? [])
      };
    case "simple-aws":
      return { publicationId: safeString(newsletter?.publicationId, "simple-aws.selector.publicationId") };
    case "cloudy-things":
      return {
        authorName: safeString(source.authorName, "cloudy-things.selector.authorName"),
        language: safeString(source.language, "cloudy-things.selector.language")
      };
    case "donde-aprendo-aws":
    case "aws-for-engineers":
      return {};
    default:
      throw new Error(`Unsupported automatic source ${id}`);
  }
}

function buildSources(input, articles, configuredManualSources = []) {
  object(input, CONTENT_INPUT_PATH);
  if (!Array.isArray(input.sources)) throw new Error("content input sources must be an array");
  const byId = new Map(input.sources.map((source) => [source?.id, source]));
  const newsletter = input.newsletter;
  const sources = SOURCE_ORDER.map((id) => {
    const source = object(byId.get(id), `content input source ${id}`);
    const result = {
      id,
      acquisition: "automatic",
      ...(id === "caylent" || id === "cloudy-things" || id === "simple-aws"
        ? { language: id === "simple-aws" ? newsletter?.language : source.language }
        : {}),
      selector: sourceSelector(source, newsletter, input)
    };
    return result;
  });

  const manualSourceIds = [...new Set([
    ...(Array.isArray(articles.publications) ? articles.publications.map((row) => row?.sourceId) : []),
    ...(Array.isArray(articles.exclusions) ? articles.exclusions.map((row) => row?.sourceId) : []),
    ...(Array.isArray(configuredManualSources) ? configuredManualSources.map((row) => row?.id) : [])
  ])].filter((id) => typeof id === "string" && !AUTOMATIC_SOURCE_IDS.has(id));
  for (const id of manualSourceIds) {
    const configured = configuredManualSources.find((row) => row?.id === id);
    const languages = [...new Set([
      ...(Array.isArray(configured?.languages) ? configured.languages : []),
      ...(articles.publications ?? []).filter((row) => row?.sourceId === id).map((row) => row.language)
    ])];
    sources.push({
      id,
      acquisition: "manual",
      ...(languages.length === 1 ? { language: languages[0] } : {}),
      selector: configured ? { catalog: "audience-catalog" } : { inventoryPath: ARTICLE_INVENTORY_PATH }
    });
  }
  return sources;
}

function buildReferences(talks, books, profile, recordingSettings, videosById, curatedVideos = []) {
  if (!Array.isArray(talks)) throw new Error(`${TALKS_PATH} must be an array`);
  if (!Array.isArray(books)) throw new Error(`${BOOKS_PATH} must be an array`);
  object(profile, PROFILE_PATH);

  const references = {
    talks: [],
    deliveries: [],
    recordings: [],
    books: [],
    courses: [],
    activities: [],
    assumptions: [],
    effort: []
  };

  const talkIds = new Set();
  const deliveryIds = new Set();
  for (const talk of talks) {
    object(talk, "talk");
    const talkId = nonEmpty(talk.id, "talk.id");
    if (talkIds.has(talkId)) throw new Error(`Duplicate talk ID ${talkId}`);
    talkIds.add(talkId);
    references.talks.push({
      id: talkId,
      title: nonEmpty(talk.title?.en, `${talkId}.title.en`),
      titles: clone(talk.title),
      year: talk.year
    });
    if (!Array.isArray(talk.occurrences) || talk.occurrences.length === 0) {
      throw new Error(`Talk ${talkId} has no occurrences`);
    }
    for (const occurrence of talk.occurrences) {
      object(occurrence, `${talkId}.occurrence`);
      const occurrenceId = nonEmpty(occurrence.id, `${talkId}.occurrence.id`);
      const deliveryId = `${talkId}/${occurrenceId}`;
      if (deliveryIds.has(deliveryId)) throw new Error(`Duplicate delivery ID ${deliveryId}`);
      deliveryIds.add(deliveryId);
      references.deliveries.push({
        id: deliveryId,
        talkId,
        occurrenceId,
        kind: occurrence.kind,
        status: occurrence.status,
        language: occurrence.language,
        ...(occurrence.delivery ? { delivery: clone(occurrence.delivery) } : {})
      });
    }
  }

  // Only revisions before videos.json inferred participation from the whole talk record.
  for (const { videoId, talkIds, language, scope } of recordingSettings) {
    const independentVideo = videosById?.get(videoId)?.publication === true;
    if (!talkIds.length && !independentVideo) throw new Error(`Recording ${videoId} has no linked activities`);
    const deliveryIds = videosById
      ? videosById.get(videoId).deliveryIds
      : references.deliveries.filter(({ talkId }) => talkIds.includes(talkId)).map(({ id }) => id);
    references.recordings.push({ id: videoId, videoId, talkIds, language, scope, deliveryIds });
  }

  for (const book of books) {
    object(book, "book");
    references.books.push({
      id: nonEmpty(book.id, "book.id"),
      status: book.publication?.status,
      language: book.publication?.language,
      title: nonEmpty(book.title?.en, `${book.id}.title.en`),
      titles: clone(book.title)
    });
  }

  const course = profile.authorship?.courseTitle?.en;
  if (course) {
    references.courses.push({
      id: "deploying-on-aws",
      status: "historical",
      language: "en",
      title: course,
      titles: clone(profile.authorship.courseTitle)
    });
  }

  const activities = profile.about?.activities;
  if (!Array.isArray(activities)) throw new Error(`${PROFILE_PATH} about.activities must be an array`);
  for (const activity of activities) {
    object(activity, "activity");
    references.activities.push({
      id: nonEmpty(activity.id, "activity.id"),
      title: nonEmpty(activity.title?.en, `${activity.id}.title.en`),
      titles: clone(activity.title),
      text: nonEmpty(activity.text?.en, `${activity.id}.text.en`),
      texts: clone(activity.text),
      ...(activity.href ? { href: activity.href } : {})
    });
  }

  for (const video of curatedVideos) {
    references.activities.push(forecast.videoActivity(video));
  }

  return references;
}

function forecastReferenceId(prefix, value) {
  return `${prefix}:${createHash("sha256").update(value).digest("hex").slice(0, 32)}`;
}

function forecastReferences(document, references) {
  if (!document || typeof document !== "object" || Array.isArray(document) ||
      !Array.isArray(document.activities) || !Array.isArray(document.assumptions) || !Array.isArray(document.effort)) {
    throw new Error("src/content/audience-forecast.json must contain activities, assumptions, and effort arrays");
  }
  if (Object.keys(document).some((key) => !["activities", "assumptions", "effort", "talkPreparationMinutes"].includes(key))) {
    throw new Error("src/content/audience-forecast.json contains unsupported fields");
  }
  try {
    const activityIds = new Set();
    for (const activity of document.activities) {
      if (typeof activity?.id === "string" && activity.id.startsWith(forecast.VIDEO_ACTIVITY_PREFIX)) {
        throw new Error(`Activity IDs beginning with ${forecast.VIDEO_ACTIVITY_PREFIX} are reserved for generated videos`);
      }
      forecast.validateActivity(activity, activityIds);
    }
    for (const assumption of document.assumptions) {
      if (!assumption || typeof assumption !== "object" || Array.isArray(assumption) ||
          Object.keys(assumption).some((key) => !forecast.ASSUMPTION_KEYS?.has(key)) ||
          typeof assumption.activityId !== "string" || !Number.isInteger(assumption.horizon) || typeof assumption.kind !== "string") {
        throw Object.assign(new Error("FORECAST_ASSUMPTION_INVALID"), { code: "FORECAST_ASSUMPTION_INVALID" });
      }
    }
    for (const effort of document.effort) {
      if (!effort || typeof effort !== "object" || Array.isArray(effort) ||
          Object.keys(effort).some((key) => !forecast.EFFORT_KEYS?.has(key)) || typeof effort.activityId !== "string") {
        throw Object.assign(new Error("FORECAST_EFFORT_INVALID"), { code: "FORECAST_EFFORT_INVALID" });
      }
    }
  } catch (error) {
    throw new Error(`Invalid forecast document: ${error?.code ?? error?.message ?? "unknown error"}`, { cause: error });
  }
  if (Object.hasOwn(document, "talkPreparationMinutes")) {
    const preparationMinutes = document.talkPreparationMinutes;
    if (!Number.isSafeInteger(preparationMinutes) || preparationMinutes < 0) {
      throw new Error("talkPreparationMinutes requires nonnegative whole minutes");
    }
    for (const { id: talkId } of references.talks) {
      references.effort.push({
        id: forecastReferenceId("preparation", talkId), talkId, deliveryId: null,
        preparationMinutes, deliveryMinutes: null, travelMinutes: null
      });
    }
  }
  const activities = new Set(references.activities.map(({ id }) => id));
  for (const activity of document.activities) {
    if (activities.has(activity.id)) throw new Error(`Duplicate activity reference ${activity.id}`);
    activities.add(activity.id);
    references.activities.push(structuredClone(activity));
  }
  for (const assumption of document.assumptions) {
    const natural = [assumption.activityId, assumption.horizon, assumption.kind, assumption.source ?? "",
      assumption.destination ?? "", assumption.unit ?? "", assumption.inputUnit ?? "", assumption.outputUnit ?? ""].join("\u0000");
    references.assumptions.push({ id: forecastReferenceId("assumption", natural), ...structuredClone(assumption) });
  }
  for (const effort of document.effort) {
    const natural = Object.hasOwn(effort, "minutes")
      ? `${effort.activityId}\u0000generic`
      : `${effort.activityId}\u0000${effort.talkId}\u0000${effort.deliveryId ?? "preparation"}`;
    references.effort.push({ id: forecastReferenceId("effort", natural), ...structuredClone(effort) });
  }
}

export function buildAudienceCatalogConfig({ revision = git("rev-parse", "HEAD"), previousRevision = null, includeMeasurements = false } = {}) {
  // previousRevision is the previously loaded catalog configuration, not the
  // Git parent.  A fresh candidate database has no prior configuration.  The
  // Git parent remains reproducible from `git rev-parse ${revision}^` and is
  // captured by the delivery receipt separately.
  if (!/^[0-9a-f]{40}$/u.test(revision) || (previousRevision !== null && !/^[0-9a-f]{40}$/u.test(previousRevision))) {
    throw new Error("Catalog configuration requires exact Git revisions");
  }
  const postCut = !trackedExists(revision, CONTENT_INPUT_PATH) || !trackedExists(revision, ARTICLE_INVENTORY_PATH);
  const gitConfig = postCut ? trackedJson(revision, GIT_CONFIG_PATH) : null;
  if (gitConfig) assertNoSensitiveValues(gitConfig, GIT_CONFIG_PATH);
  const input = postCut ? postCutInput(gitConfig) : trackedJson(revision, CONTENT_INPUT_PATH);
  // Articles moved to SQL at the cutover.  The empty shell is intentional:
  // manual source metadata comes from audience-config.json, never from a
  // duplicated publication inventory.
  const articles = postCut ? { publications: [], exclusions: [] } : trackedJson(revision, ARTICLE_INVENTORY_PATH);
  const talks = trackedJson(revision, TALKS_PATH);
  const books = trackedJson(revision, BOOKS_PATH);
  const profile = trackedJson(revision, PROFILE_PATH);
  const forecastDocument = trackedForecast(revision);
  const videos = git("ls-tree", "--name-only", revision, "--", VIDEOS_PATH) ? trackedJson(revision, VIDEOS_PATH) : undefined;
  let measurement;
  let videosById;
  if (postCut) {
    videosById = videos === undefined ? new Map() : resolveVideos(talks, videos);
    const audienceReach = videos === undefined ? { builderAuthority: "private", recordings: [] } : audienceReachSelectionFromVideos(videosById,
      new Set(talks.map((talk) => talk?.id).filter((id) => typeof id === "string")));
    measurement = {
      schemaVersion: input.schemaVersion,
      definitionVersion: input.definitionVersion,
      ...clone(input),
      audienceReach
    };
  } else {
    ({ input: measurement, videosById } = buildContentStatsProjection({ articleConfig: input, talks, books, articles, videos }));
  }
  const curatedVideos = postCut ? [...videosById.entries()].map(([videoId, video]) => ({ videoId, ...video }))
    : measurement.curated?.videos ?? [];
  const references = buildReferences(talks, books, profile, measurement.audienceReach?.recordings ?? [], videosById,
    curatedVideos);
  forecastReferences(forecastDocument, references);
  const sources = buildSources(input, articles, gitConfig?.manualSources ?? []);
  validateCatalogReferences(references, { sources, settings: measurement });
  const artifact = {
    revision,
    previousRevision,
    sources,
    references
  };
  if (includeMeasurements) {
    const { schemaVersion, definitionVersion, audienceReach, audienceHistory, personalAnalytics, analytics,
      searchConsole, directoryAnalytics, newsletter, newsletterEngagements, newsletterEngagementRecordedSince } = measurement;
    artifact.measurement = {
      schemaVersion,
      definitionVersion,
      builderAuthority: audienceReach?.builderAuthority ?? null,
      selectors: JSON.parse(JSON.stringify({ audienceHistory, personalAnalytics, analytics, searchConsole,
        directoryAnalytics, newsletter, newsletterEngagements, newsletterEngagementRecordedSince }))
    };
  }
  assertNoSensitiveValues(artifact);
  return artifact;
}

export function summarizeAudienceCatalogConfig(artifact) {
  const references = object(artifact?.references, "artifact.references");
  let gitParentRevision = null;
  try {
    gitParentRevision = git("rev-parse", `${artifact.revision}^`);
  } catch {
    // The initial Git commit has no parent.
  }
  return {
    revision: artifact.revision,
    previousRevision: artifact.previousRevision,
    gitParentRevision,
    sourceIds: artifact.sources.map(({ id }) => id),
    referenceCounts: Object.fromEntries(Object.entries(references).map(([key, rows]) => [key, rows.length])),
    emptyReferences: Object.entries(references).filter(([, rows]) => rows.length === 0).map(([key]) => key)
  };
}

/*
 * The catalog configuration above is the Git-owned input to a migration.  A
 * migration also needs the SQL read that was used as its baseline.  Keep the
 * normalization and comparison here, next to the revision-bound builder, so
 * an operator cannot accidentally compare a public projection with an
 * unrelated private list.  These helpers are deliberately side-effect free:
 * they only prepare commands or return differences.
 */

export function stableAudienceCutValue(value) {
  if (Array.isArray(value)) return `[${value.map(stableAudienceCutValue).join(",")}]`;
  if (!value || typeof value !== "object") return JSON.stringify(value);
  return `{${Object.keys(value).sort().map((key) =>
    `${JSON.stringify(key)}:${stableAudienceCutValue(value[key])}`).join(",")}}`;
}

export function audienceCutDigest(value) {
  return createHash("sha256").update(stableAudienceCutValue(value)).digest("hex");
}

function catalogSnapshotObject(snapshot) {
  if (snapshot?.catalog && typeof snapshot.catalog === "object" &&
      !Array.isArray(snapshot.catalog) &&
      (snapshot.publications === undefined && snapshot.records === undefined)) {
    return snapshot.catalog;
  }
  return snapshot;
}

function snapshotPublications(snapshot) {
  const value = catalogSnapshotObject(snapshot);
  if (Array.isArray(value)) return value;
  if (!value || typeof value !== "object") return [];
  if (Array.isArray(value.publications)) return value.publications;
  if (Array.isArray(value.rows)) return value.rows;
  if (Array.isArray(value.copies)) return value.copies;
  if (Array.isArray(value.pages)) return value.pages.flatMap((page) => {
    if (Array.isArray(page)) return page;
    if (Array.isArray(page?.publications)) return page.publications;
    if (Array.isArray(page?.rows)) return page.rows;
    return [];
  });
  return [];
}

function identityFieldValues(value) {
  if (typeof value === "string" && value.trim()) return [value];
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (typeof item === "string" && item.trim()) return [item];
    if (!item || typeof item !== "object") return [];
    return [item.value, item.providerId, item.id, item.key]
      .filter((candidate) => typeof candidate === "string" && candidate.trim());
  });
}

function publicationIdentityValues(row) {
  if (!row || typeof row !== "object") return [];
  const values = [];
  if (typeof row.id === "string" && row.id.trim()) values.push(["id", row.id]);
  if (typeof row.providerId === "string" && row.providerId.trim()) values.push(["provider", row.providerId]);
  for (const key of identityFieldValues(row.providerKeys)) values.push(["provider", key]);
  for (const field of ["aliases", "sourceAliases", "identityAliases", "publicationKeys", "keys"]) {
    for (const value of identityFieldValues(row[field])) values.push(["alias", value]);
  }
  for (const field of ["url", "canonicalUrl", "canonical_url"]) {
    if (typeof row[field] === "string" && row[field].trim()) values.push(["url", row[field]]);
  }
  for (const field of ["path", "canonicalPath", "canonical_path", "paths"]) {
    for (const value of identityFieldValues(row[field])) values.push(["path", value]);
  }
  return [...new Map(values.map(([kind, value]) => [`${kind}\u0000${value}`, [kind, value]])).values()];
}

function publicationIdentityKeys(row) {
  const sourceId = typeof row?.sourceId === "string" ? row.sourceId : null;
  if (!sourceId) return [];
  const values = publicationIdentityValues(row);
  const stable = values.filter(([kind]) => kind === "id" || kind === "provider");
  return (stable.length ? stable : values).map(([kind, value]) =>
    kind === "id" ? `id\u0000${value}` : `${sourceId}\u0000${kind}\u0000${value}`);
}

// URLs can be reused. Check ownership per path independently of the stable
// publication identifiers used to pair rows across the two snapshots.
function validateRouteOwners(rows, side, differences) {
  const routes = new Map();
  for (const row of rows) {
    for (const [kind, value] of publicationIdentityValues(row)) {
      if (kind === "id" || kind === "provider" || !/^(?:https:\/\/|\/)/u.test(value)) continue;
      const path = nativePathLookup(value, { maxBytes: 1300 });
      const key = `${row.sourceId}\u0000${path}`;
      if (!routes.has(key)) routes.set(key, { path, owners: new Set() });
      routes.get(key).owners.add(row);
    }
  }
  for (const [key, { path, owners }] of routes) {
    if (owners.size < 2) continue;
    const claims = [...owners].map(row => (row.publicationPaths ?? []).filter(claim =>
      row.id && claim.publicationId === row.id && claim.surfaceId === row.sourceId &&
      claim.path === path && claim.validStart && claim.validEnd && claim.validStart < claim.validEnd));
    if (claims.some(group => !group.length) || pathStateConflict(claims.flat())) {
      diffPush(differences, `publications.${side}.${key}`, "identity-collision",
        side === "expected" ? [...owners] : null, side === "observed" ? [...owners] : null);
    }
  }
}

function publicMetadataKey(row) {
  return stableAudienceCutValue([
    row?.sourceId ?? null, row?.title ?? null, row?.language ?? null,
    row?.publishedAt ?? null, row?.url ?? null,
    row?.emailOnly === true || row?.channel === "email"
  ]);
}

function publicationSortKey(row) {
  const keys = publicationIdentityKeys(row);
  return keys[0] ?? `unidentified\u0000${publicMetadataKey(row)}`;
}

function compareCutRows(left, right) {
  const leftKey = publicationSortKey(left);
  const rightKey = publicationSortKey(right);
  return leftKey.localeCompare(rightKey) ||
    stableAudienceCutValue(left).localeCompare(stableAudienceCutValue(right));
}

function cloneRows(value) {
  return Array.isArray(value) ? value.map((row) => structuredClone(row)) : [];
}

/**
 * Normalize a catalog export for a migration or reconciliation.
 *
 * Public records and language totals are derived from the full publication
 * set when they are absent. Explicit records and totals are preserved so a
 * stale SQL/public projection is visible to reconciliation. SQL exports that
 * contain only `records` remain readable, but such a snapshot cannot establish
 * private publication identity and will be reported as unidentified.
 */
export function normalizeAudienceCatalogCut(snapshot) {
  const rawValue = catalogSnapshotObject(snapshot);
  const value = Array.isArray(rawValue) ? { publications: rawValue } : rawValue;
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Catalog cut must be an object or publication array");
  }
  const publications = cloneRows(snapshotPublications(value)).sort(compareCutRows);
  const projected = publications.length > 0 || Array.isArray(value.publications)
    ? projectCatalog(publications)
    : { records: [], counts: { all: 0, en: 0, es: 0 } };
  // Preserve an explicitly supplied SQL/public projection so reconciliation
  // can detect a stale or swapped projection instead of silently rebuilding
  // the expected answer from the same rows.
  const records = cloneRows(Array.isArray(value.records) ? value.records : projected.records).sort((left, right) =>
    String(left?.id ?? "").localeCompare(String(right?.id ?? "")));
  const counts = value.counts && typeof value.counts === "object"
    ? structuredClone(value.counts) : structuredClone(projected.counts);
  const exclusions = Array.isArray(value.exclusions) ? cloneRows(value.exclusions).sort(compareCutRows) : [];
  const result = { publications, records, counts, exclusions };
  // Catalog captures often carry the protected input, owner document and
  // provider rows alongside the SQL export. Keep only safe cut metadata. The
  // final artifact must never copy those unrelated capture members.
  for (const key of ["revision", "previousRevision", "configRevision", "dataRevision", "schemaVersion", "at"]) {
    if (value[key] !== undefined && (typeof value[key] !== "object" || value[key] === null)) result[key] = clone(value[key]);
  }
  assertNoSensitiveValues(result);
  return result;
}

function catalogRecordMap(records) {
  const result = new Map();
  for (const record of records) {
    if (typeof record?.id !== "string" || !record.id) continue;
    if (result.has(record.id) && stableAudienceCutValue(result.get(record.id)) !== stableAudienceCutValue(record)) {
      throw new Error(`Catalog cut contains conflicting record ${record.id}`);
    }
    result.set(record.id, record);
  }
  return result;
}

function diffPush(differences, path, reason, expected, observed, extra = {}) {
  differences.push({ path, reason, expected, observed, ...extra });
}

function mapByIdentity(rows, side, differences) {
  const result = new Map();
  for (const [index, row] of rows.entries()) {
    const keys = publicationIdentityKeys(row);
    if (keys.length === 0) {
      diffPush(differences, `publications.${side}.${index}`, `unidentified-${side}`, row, null);
      continue;
    }
    for (const key of keys) {
      const previous = result.get(key);
      if (previous !== undefined && previous !== index) {
        diffPush(differences, `publications.${side}.${key}`, "identity-collision",
          side === "expected" ? [rows[previous], row] : null,
          side === "observed" ? [rows[previous], row] : null);
      } else {
        result.set(key, index);
      }
    }
  }
  return result;
}

const relationshipLists = new Set(["aliases", "paths", "providerKeys", "publicationPaths", "publicationPathHistory", "newsletterPromotions"]);

function comparableField(field, value) {
  return relationshipLists.has(field) && Array.isArray(value)
    ? JSON.stringify(value.map(stableAudienceCutValue).sort())
    : stableAudienceCutValue(value);
}

function compareCatalogPublications(expected, observed, differences) {
  const expectedRows = expected.publications;
  const observedRows = observed.publications;
  validateRouteOwners(expectedRows, "expected", differences);
  validateRouteOwners(observedRows, "observed", differences);
  mapByIdentity(expectedRows, "expected", differences);
  const observedKeys = mapByIdentity(observedRows, "observed", differences);
  const matchedExpected = new Set();
  const matchedObserved = new Set();
  const pairs = [];

  // Match private IDs first, then provider keys and aliases.  This lets the
  // report distinguish a changed provider identity from a removal/addition.
  for (const [index, row] of expectedRows.entries()) {
    const keys = publicationIdentityKeys(row);
    let observedIndex = keys.map((key) => observedKeys.get(key)).find((value) => value !== undefined);
    if (observedIndex === undefined && typeof row.id === "string") {
      observedIndex = observedRows.findIndex((candidate, candidateIndex) =>
        !matchedObserved.has(candidateIndex) && candidate?.id === row.id);
    }
    if (observedIndex === undefined || observedIndex < 0) {
      // A provider key can be replaced while all public metadata remains the
      // same. Pair that row so migration evidence reports identity-changed.
      const metadata = publicMetadataKey(row);
      observedIndex = observedRows.findIndex((candidate, candidateIndex) =>
        !matchedObserved.has(candidateIndex) && publicMetadataKey(candidate) === metadata);
    }
    if (observedIndex === undefined || observedIndex < 0 || matchedObserved.has(observedIndex)) continue;
    matchedExpected.add(index);
    matchedObserved.add(observedIndex);
    pairs.push([row, observedRows[observedIndex]]);
  }

  for (const [index, row] of expectedRows.entries()) {
    if (matchedExpected.has(index)) continue;
    diffPush(differences, `publications.${publicationSortKey(row)}`, "missing-in-observed", row, null);
  }
  for (const [index, row] of observedRows.entries()) {
    if (matchedObserved.has(index)) continue;
    diffPush(differences, `publications.${publicationSortKey(row)}`, "added-in-observed", null, row);
  }

  for (const [expectedRow, observedRow] of pairs) {
    const expectedPrimary = new Set(publicationIdentityValues(expectedRow)
      .filter(([kind]) => kind === "id" || kind === "provider")
      .map(([kind, value]) => `${kind}\u0000${value}`));
    const observedPrimary = new Set(publicationIdentityValues(observedRow)
      .filter(([kind]) => kind === "id" || kind === "provider")
      .map(([kind, value]) => `${kind}\u0000${value}`));
    const identityChanged = (expectedPrimary.size > 0 || observedPrimary.size > 0) &&
      stableAudienceCutValue([...expectedPrimary].sort()) !== stableAudienceCutValue([...observedPrimary].sort());
    // Compare the entire stored row, including private ownership and correction
    // evidence. Only unordered relationship lists are independent of SQL order.
    const fields = [...new Set([...Object.keys(expectedRow), ...Object.keys(observedRow)])]
      .filter(field => comparableField(field, expectedRow[field]) !== comparableField(field, observedRow[field])).sort();
    if (identityChanged) {
      diffPush(differences, `publications.${publicationSortKey(expectedRow)}`, "identity-changed",
        expectedRow, observedRow, { fields });
    } else if (fields.length > 0) {
      diffPush(differences, `publications.${publicationSortKey(expectedRow)}`, "metadata-changed",
        expectedRow, observedRow, { fields });
    }
  }
}

function compareCatalogRecords(expected, observed, differences) {
  const expectedRecords = catalogRecordMap(expected.records);
  const observedRecords = catalogRecordMap(observed.records);
  for (const id of [...new Set([...expectedRecords.keys(), ...observedRecords.keys()])].sort()) {
    const left = expectedRecords.get(id);
    const right = observedRecords.get(id);
    if (!left || !right) {
      diffPush(differences, `records.${id}`, left ? "missing-in-observed" : "added-in-observed", left, right);
      continue;
    }
    if (stableAudienceCutValue(left) !== stableAudienceCutValue(right)) {
      diffPush(differences, `records.${id}`, "content-changed", left, right);
    }
  }
}

/**
 * Compare every catalog identity and public projection in both directions.
 * Counts alone are intentionally insufficient: replacing two rows with the
 * same total produces one or more identity/content differences.
 */
export function reconcileAudienceCatalogCut(expected, observed) {
  const left = normalizeAudienceCatalogCut(expected);
  const right = normalizeAudienceCatalogCut(observed);
  const differences = [];
  if (stableAudienceCutValue(left.counts) !== stableAudienceCutValue(right.counts)) {
    diffPush(differences, "counts", "counts-changed", left.counts, right.counts);
  }
  compareCatalogRecords(left, right, differences);
  compareCatalogPublications(left, right, differences);
  if (stableAudienceCutValue(left.exclusions) !== stableAudienceCutValue(right.exclusions)) {
    diffPush(differences, "exclusions", "exclusions-changed", left.exclusions, right.exclusions);
  }
  return { ok: differences.length === 0, differences,
    expected: { publications: left.publications.length, records: left.records.length },
    observed: { publications: right.publications.length, records: right.records.length } };
}

/**
 * Capture two reads of an object and retry the complete read if its
 * fingerprint changed while it was being captured.  The callback must be
 * read-only.  A caller may return `{ value, fingerprint }` when the source
 * exposes an authoritative ETag or revision; otherwise the canonical JSON
 * fingerprint is used.
 */
export async function captureStableAudienceSet(read, { label = "audience set", maxAttempts = 2 } = {}) {
  if (typeof read !== "function") throw new TypeError("capture read must be a function");
  if (!Number.isSafeInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 5) {
    throw new TypeError("maxAttempts must be between 1 and 5");
  }
  let last = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const before = await read({ phase: "before", attempt });
    const after = await read({ phase: "after", attempt });
    const beforeValue = before && typeof before === "object" && Object.hasOwn(before, "value")
      ? before.value : before;
    const afterValue = after && typeof after === "object" && Object.hasOwn(after, "value")
      ? after.value : after;
    const beforeFingerprint = before && typeof before === "object" && typeof before.fingerprint === "string"
      ? before.fingerprint : audienceCutDigest(beforeValue);
    const afterFingerprint = after && typeof after === "object" && typeof after.fingerprint === "string"
      ? after.fingerprint : audienceCutDigest(afterValue);
    last = { beforeFingerprint, afterFingerprint, attempt };
    if (beforeFingerprint === afterFingerprint) {
      return { value: structuredClone(afterValue), fingerprint: afterFingerprint,
        attempts: attempt, recaptured: attempt > 1 };
    }
  }
  const error = new Error(`${label} changed during capture; recapture is required`);
  error.code = "AUDIENCE_CUT_RECAPTURE_REQUIRED";
  error.capture = last;
  throw error;
}

function requiredTargetString(target, field) {
  if (typeof target?.[field] !== "string" || target[field].trim() === "") {
    throw new Error(`Audience cut target requires ${field}`);
  }
  return target[field];
}

/** Validate destination metadata before a cut is used by an operator. */
export function validateAudienceCutTarget(target, { environment, env } = {}) {
  if (!target || typeof target !== "object" || Array.isArray(target)) {
    throw new Error("Audience cut target must be an object");
  }
  const actualEnvironment = target.environment ?? target.destination ?? target.target;
  if (!["candidate", "copy", "test", "production"].includes(actualEnvironment)) {
    throw new Error("Audience cut target environment must be candidate, copy, test, or production");
  }
  if (environment && environment !== actualEnvironment) {
    const error = new Error("Audience cut target does not match the requested environment");
    error.code = "AUDIENCE_CUT_TARGET_MISMATCH";
    throw error;
  }
  requiredTargetString(target, "account");
  if (!/^\d{12}$/u.test(target.account)) throw new Error("Audience cut target account must be a 12 digit AWS account");
  if (target.account !== AUDIENCE_ACCOUNT) throw new Error("Audience cut target account does not match the audience account");
  requiredTargetString(target, "database");
  if (target.role === undefined && target.roleArn !== undefined) target = { ...target, role: target.roleArn };
  requiredTargetString(target, "role");
  requiredTargetString(target, "bucket");
  requiredTargetString(target, "key");
  if (!Number.isSafeInteger(target.schemaVersion) || target.schemaVersion < 1) {
    throw new Error("Audience cut target schemaVersion must be a positive integer");
  }
  if (target.region !== undefined) {
    requiredTargetString(target, "region");
    if (target.region !== AUDIENCE_REGION) throw new Error("Audience cut target region does not match the audience region");
  }
  if (actualEnvironment === "production") {
    if (target.database !== AUDIENCE_PRODUCTION_DATABASE) throw new Error("Production audience cut requires audience_production");
    if (!AUDIENCE_PRODUCTION_BUCKET_PATTERN.test(target.bucket) || target.key !== AUDIENCE_PRODUCTION_KEY) {
      throw new Error("Production audience cut requires the production statistics bucket and key");
    }
    if (!/^arn:aws:iam::719535286359:role\/[A-Za-z0-9+=,.@_/-]+$/u.test(target.role)) {
      throw new Error("Production audience cut requires an IAM role ARN in the audience account");
    }
    if (target.schemaVersion !== AUDIENCE_MEASUREMENTS_MIGRATION_VERSION) {
      throw new Error(`Production audience cut requires migration schema ${AUDIENCE_MEASUREMENTS_MIGRATION_VERSION}`);
    }
  } else {
    if (target.database === AUDIENCE_PRODUCTION_DATABASE || target.database === "postgres") {
      throw new Error("Candidate audience cut cannot use the production database");
    }
    if (actualEnvironment === "candidate" && target.database !== "audience_candidate") {
      throw new Error("Candidate audience cut requires audience_candidate");
    }
    if (["copy", "test"].includes(actualEnvironment) && !/^audience_catalog_test_[a-z0-9_]{1,36}$/u.test(target.database)) {
      throw new Error("Test audience cut requires a disposable catalog database");
    }
    const key = actualEnvironment === "candidate" ? AUDIENCE_CANDIDATE_KEY : rehearsalKey(target.database);
    if (!AUDIENCE_CANDIDATE_BUCKET_PATTERN.test(target.bucket) || target.key !== (key ?? AUDIENCE_CANDIDATE_KEY)) {
      throw new Error("Candidate audience cut requires the candidate statistics bucket and key");
    }
  }
  if (env && typeof env === "object") {
    const expectedTarget = env.AUDIENCE_TARGET ?? env.AUDIENCE_CATALOG_TARGET;
    const normalizedEnvironment = actualEnvironment === "copy" ? "test" : actualEnvironment;
    if (expectedTarget !== undefined && expectedTarget !== normalizedEnvironment) {
      const error = new Error("Audience cut target does not match AUDIENCE_TARGET");
      error.code = "AUDIENCE_CUT_TARGET_MISMATCH";
      throw error;
    }
    for (const [field, envName] of [["database", "AUDIENCE_CATALOG_DATABASE"], ["bucket", "STATS_BUCKET"], ["key", "STATS_OUTPUT_KEY"]]) {
      if (typeof env[envName] === "string" && env[envName].trim() !== "" && env[envName].trim() !== target[field]) {
        const error = new Error(`Audience cut target does not match ${envName}`);
        error.code = "AUDIENCE_CUT_TARGET_MISMATCH";
        throw error;
      }
    }
    if (typeof env.AUDIENCE_ROLE_ARN === "string" && env.AUDIENCE_ROLE_ARN.trim() !== "" && target.role !== env.AUDIENCE_ROLE_ARN.trim()) {
      const error = new Error("Audience cut target does not match AUDIENCE_ROLE_ARN");
      error.code = "AUDIENCE_CUT_TARGET_MISMATCH";
      throw error;
    }
    const configuredSchema = env.AUDIENCE_MEASUREMENTS_SCHEMA_VERSION ?? env.AUDIENCE_SCHEMA_VERSION;
    if (configuredSchema !== undefined && String(configuredSchema) !== String(target.schemaVersion)) {
      const error = new Error("Audience cut target does not match the configured schema version");
      error.code = "AUDIENCE_CUT_TARGET_MISMATCH";
      throw error;
    }
  }
  return structuredClone(target);
}

/** Build one idempotent config/import plan from the normalized catalog cut. */
export function buildCatalogMigrationPlan({ artifact, catalog, expectedConfigRevision, operationPrefix = "audience-cut" } = {}) {
  if (!artifact || typeof artifact !== "object" || !/^[0-9a-f]{40}$/u.test(artifact.revision ?? "")) {
    throw new Error("Catalog migration requires a revision-bound artifact");
  }
  const normalized = normalizeAudienceCatalogCut(catalog ?? {});
  const publications = normalized.publications.filter((row) => row?.policy !== "exclude");
  const exclusions = [...normalized.exclusions,
    ...normalized.publications.filter((row) => row?.policy === "exclude")]
    .map((row) => ({ ...row, reason: row.policyReason ?? row.reason ?? null }))
    .filter((row, index, rows) => rows.findIndex((candidate) =>
      stableAudienceCutValue(candidate) === stableAudienceCutValue(row)) === index);
  const expected = expectedConfigRevision === undefined ? artifact.previousRevision ?? null : expectedConfigRevision;
  return {
    config: {
      action: "config", operationId: `${operationPrefix}-config`, expectedConfigRevision: expected,
      artifact: structuredClone(artifact)
    },
    import: {
      action: "import", operationId: `${operationPrefix}-import`, expectedConfigRevision: artifact.revision,
      publications, exclusions
    },
    identity: {
      publicationCount: publications.length,
      exclusionCount: exclusions.length,
      catalogFingerprint: audienceCutDigest(normalized)
    }
  };
}

function parseOutputPath(argv) {
  const index = argv.indexOf("--output");
  return index === -1 ? null : argv[index + 1];
}

function parseRevision(argv, option) {
  const index = argv.indexOf(option);
  if (index === -1) return undefined;
  if (!argv[index + 1]) throw new Error(`${option} requires a Git revision`);
  return argv[index + 1];
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2);
  const outputPath = parseOutputPath(argv);
  const revision = parseRevision(argv, "--revision");
  const previousRevision = parseRevision(argv, "--previous-revision");
  const artifact = buildAudienceCatalogConfig({ revision, previousRevision, includeMeasurements: argv.includes("--include-measurements") });
  const serialized = `${JSON.stringify(artifact, null, 2)}\n`;
  if (outputPath) {
    const absolute = resolve(process.cwd(), outputPath);
    writeFileSync(absolute, serialized, { mode: 0o600 });
  } else {
    process.stdout.write(serialized);
  }
  process.stderr.write(`${JSON.stringify(summarizeAudienceCatalogConfig(artifact))}\n`);
}
