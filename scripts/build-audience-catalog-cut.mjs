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
import forecast from "../infra/audience-forecast.cjs";
import { validateCatalogReferences } from "../infra/audience-catalog-validation.mjs";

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
const SENSITIVE_KEY = /(?:api.?key|secret|token|credential|password|private.?key)/iu;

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

function buildSources(input, articles) {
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
    ...(Array.isArray(articles.exclusions) ? articles.exclusions.map((row) => row?.sourceId) : [])
  ])].filter((id) => typeof id === "string" && !AUTOMATIC_SOURCE_IDS.has(id));
  for (const id of manualSourceIds) {
    const languages = [...new Set((articles.publications ?? [])
      .filter((row) => row?.sourceId === id)
      .map((row) => row.language))];
    sources.push({
      id,
      acquisition: "manual",
      ...(languages.length === 1 ? { language: languages[0] } : {}),
      selector: { inventoryPath: ARTICLE_INVENTORY_PATH }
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
  const input = trackedJson(revision, CONTENT_INPUT_PATH);
  const articles = trackedJson(revision, ARTICLE_INVENTORY_PATH);
  const talks = trackedJson(revision, TALKS_PATH);
  const books = trackedJson(revision, BOOKS_PATH);
  const profile = trackedJson(revision, PROFILE_PATH);
  const forecastDocument = trackedForecast(revision);
  const videos = git("ls-tree", "--name-only", revision, "--", VIDEOS_PATH) ? trackedJson(revision, VIDEOS_PATH) : undefined;
  const { input: measurement, videosById } = buildContentStatsProjection({ articleConfig: input, talks, books, articles, videos });
  const references = buildReferences(talks, books, profile, measurement.audienceReach?.recordings ?? [], videosById,
    measurement.curated.videos ?? []);
  forecastReferences(forecastDocument, references);
  validateCatalogReferences(references, { sources: buildSources(input, articles), settings: measurement });
  const artifact = {
    revision,
    previousRevision,
    sources: buildSources(input, articles),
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
