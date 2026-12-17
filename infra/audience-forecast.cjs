"use strict";

const { normalizeForecastSurface } = require("./audience-aliases.cjs");

/*
 * Pure private forecast model.
 *
 * This file intentionally does not import the owner-input module.  The owner
 * document is an input to this model, while the owner validator imports the
 * small validation helpers below.  Keeping that direction one-way avoids a
 * validation/catalogue cycle in the Lambda bundles.
 */

const FORECAST_LANGUAGES = new Set(["en", "es", "unassigned"]);
const VIDEO_ACTIVITY_PREFIX = "video:youtube:";
const FORECAST_HORIZONS = new Set([30, 365]);
const FORECAST_METRICS = new Set(["reach", "new-people", "growth"]);
const FORECAST_SORTS = new Set(["total", "per-hour"]);
const FORECAST_REVISION = /^[a-f0-9]{40}$/u;
const ACTIVITY_TYPES = new Set([
  "article", "newsletter", "translation", "talk", "linkedin-post", "tool", "tool-improvement", "custom"
]);
const ASSUMPTION_KINDS = new Set([
  "baseline", "reach-people", "new-fraction", "traffic-rate", "eligible-people", "conversion-rate",
  "overlap", "incremental-people", "combined-people", "incremental-reach"
]);
const ASSUMPTION_UNITS = new Set([
  "views", "visits", "impressions", "people", "signups", "accounts", "clicks", "attendances"
]);
const ACTIVITY_KEYS = new Set([
  "id", "type", "surface", "language", "title", "scope", "description", "talkId", "deliveryId", "mode",
  "sourceLanguage", "targetLanguage", "prepared", "deliveryIds"
]);
const ASSUMPTION_KEYS = new Set([
  "activityId", "horizon", "kind", "value", "unit", "source", "destination", "inputUnit", "outputUnit",
  "evidence", "basis"
]);
const EFFORT_KEYS = new Set([
  "activityId", "minutes", "talkId", "deliveryId", "preparationMinutes", "deliveryMinutes", "travelMinutes", "mode"
]);
const MAX_FORECAST_ACTIVITIES = 500;
const MAX_FORECAST_ASSUMPTIONS = 4000;
const MAX_FORECAST_EFFORT = 1000;
const APPLICABLE_ARTICLE_SURFACES = Object.freeze([
  "personal-site", "caylent", "builder-center", "simple-aws", "cloudy-things", "donde-aprendo-aws", "aws-for-engineers",
  "dev-community", "linkedin-articles", "spainclouds", "hackernoon"
]);
const RETIRED_TALK_STATUSES = new Set(["retired", "cancelled", "canceled", "withdrawn", "archived", "removed"]);

function isObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function fail(code = "FORECAST_INVALID") {
  const error = new Error(code);
  error.code = code;
  throw error;
}

function nonEmptyString(value, max = 512) {
  return typeof value === "string" && value.length > 0 && value.length <= max &&
    !/[\u0000-\u001f\u007f]/u.test(value);
}

function safeNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function safeCount(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function exactAllowedKeys(value, allowed) {
  return isObject(value) && Object.keys(value).every((key) => allowed.has(key));
}

function stableActivityId(value) {
  return nonEmptyString(value, 240) && /^[A-Za-z0-9][A-Za-z0-9._:-]*$/u.test(value);
}

function stableSurfaceToken(value) {
  return nonEmptyString(value, 128) && /^[A-Za-z0-9][A-Za-z0-9._:-]*$/u.test(value) &&
    !["__proto__", "constructor", "prototype"].includes(value);
}

function validLanguage(value) {
  return FORECAST_LANGUAGES.has(value);
}

function validateActivity(activity, ids = new Set()) {
  if (!exactAllowedKeys(activity, ACTIVITY_KEYS) || !stableActivityId(activity.id) || ids.has(activity.id) ||
      !ACTIVITY_TYPES.has(activity.type) || !stableSurfaceToken(activity.surface) || activity.surface === "all" || !validLanguage(activity.language) ||
      !nonEmptyString(activity.title, 512)) {
    fail("FORECAST_ACTIVITY_INVALID");
  }
  if (activity.scope !== undefined && !nonEmptyString(activity.scope, 512)) {
    fail("FORECAST_ACTIVITY_SCOPE_INVALID");
  }
  for (const key of ["description", "talkId", "deliveryId"]) {
    if (activity[key] !== undefined && activity[key] !== null && !nonEmptyString(activity[key], 512)) {
      fail("FORECAST_ACTIVITY_INVALID");
    }
  }
  if (activity.mode !== undefined && !["online", "in-person"].includes(activity.mode)) fail("FORECAST_ACTIVITY_MODE_INVALID");
  if (activity.prepared !== undefined && typeof activity.prepared !== "boolean") fail("FORECAST_ACTIVITY_PREPARATION_INVALID");
  if (activity.deliveryIds !== undefined && (!Array.isArray(activity.deliveryIds) || activity.deliveryIds.length === 0 ||
      activity.deliveryIds.length > 20 || activity.deliveryIds.some((value, index) => !nonEmptyString(value, 256) ||
        activity.deliveryIds.indexOf(value) !== index))) fail("FORECAST_ACTIVITY_DELIVERIES_INVALID");
  for (const key of ["sourceLanguage", "targetLanguage"]) {
    if (activity[key] !== undefined && !validLanguage(activity[key])) fail("FORECAST_ACTIVITY_LANGUAGE_INVALID");
  }
  if (activity.type === "translation" &&
      (activity.sourceLanguage === undefined || activity.targetLanguage === undefined ||
       activity.sourceLanguage === activity.targetLanguage)) {
    fail("FORECAST_TRANSLATION_INVALID");
  }
  ids.add(activity.id);
  return activity;
}

function validateAssumption(assumption, activityIds, naturalKeys = new Set(), { allowObserved = false } = {}) {
  const allowedKeys = allowObserved ? new Set([...ASSUMPTION_KEYS, "status"]) : ASSUMPTION_KEYS;
  if (!exactAllowedKeys(assumption, allowedKeys) || !stableActivityId(assumption.activityId) ||
      !activityIds.has(assumption.activityId) || !FORECAST_HORIZONS.has(assumption.horizon) ||
      !ASSUMPTION_KINDS.has(assumption.kind)) {
    fail("FORECAST_ASSUMPTION_INVALID");
  }
  if (assumption.status !== undefined && (!allowObserved || !["complete", "estimated", "partial", "unknown"].includes(assumption.status))) {
    fail("FORECAST_ASSUMPTION_STATUS_INVALID");
  }
  for (const key of ["source", "destination", "evidence", "basis"]) {
    if (assumption[key] !== undefined && !nonEmptyString(assumption[key], 512)) fail("FORECAST_ASSUMPTION_INVALID");
  }
  if (!allowObserved && (assumption.basis === "observed" || assumption.basis === "measured")) fail("FORECAST_ASSUMPTION_PROVENANCE_INVALID");
  for (const key of ["unit", "inputUnit", "outputUnit"]) {
    if (assumption[key] !== undefined && !ASSUMPTION_UNITS.has(assumption[key])) fail("FORECAST_ASSUMPTION_UNIT_INVALID");
  }
  if (assumption.value !== undefined && assumption.value !== null && !safeNumber(assumption.value)) {
    fail("FORECAST_ASSUMPTION_VALUE_INVALID");
  }
  const hasValue = safeNumber(assumption.value);
  if (hasValue && assumption.value < 0) fail("FORECAST_ASSUMPTION_VALUE_INVALID");
  if (hasValue && ["new-fraction", "conversion-rate"].includes(assumption.kind) && assumption.value > 1) {
    fail("FORECAST_ASSUMPTION_RATE_INVALID");
  }
  if (["traffic-rate", "conversion-rate"].includes(assumption.kind) &&
      (!nonEmptyString(assumption.inputUnit, 64) || !nonEmptyString(assumption.outputUnit, 64))) {
    fail("FORECAST_ASSUMPTION_UNITS_REQUIRED");
  }
  if (["reach-people", "eligible-people", "overlap", "incremental-people", "combined-people"].includes(assumption.kind) &&
      assumption.unit !== "people") fail("FORECAST_ASSUMPTION_UNIT_INVALID");
  if (["baseline", "incremental-reach"].includes(assumption.kind) && !ASSUMPTION_UNITS.has(assumption.unit)) {
    fail("FORECAST_BASELINE_UNIT_INVALID");
  }
  if (assumption.kind === "new-fraction" && assumption.unit !== undefined) fail("FORECAST_FRACTION_UNIT_INVALID");
  if (assumption.kind === "conversion-rate" &&
      (assumption.inputUnit !== "people" || !["signups", "accounts"].includes(assumption.outputUnit))) {
    fail("FORECAST_CONVERSION_UNIT_INVALID");
  }
  if (assumption.kind === "traffic-rate" &&
      (!stableSurfaceToken(assumption.source) || !stableSurfaceToken(assumption.destination))) {
    fail("FORECAST_TRAFFIC_EDGE_INVALID");
  }
  if (["eligible-people", "conversion-rate"].includes(assumption.kind) && !stableSurfaceToken(assumption.destination)) {
    fail("FORECAST_DESTINATION_REQUIRED");
  }
  if (["reach-people", "new-fraction"].includes(assumption.kind) && assumption.source !== undefined &&
      !stableSurfaceToken(assumption.source)) fail("FORECAST_SOURCE_INVALID");
  if (["reach-people", "incremental-people"].includes(assumption.kind) && !stableSurfaceToken(assumption.source)) {
    fail("FORECAST_PEOPLE_SOURCE_REQUIRED");
  }
  if (assumption.kind === "overlap" &&
      (!stableSurfaceToken(assumption.source) || !stableSurfaceToken(assumption.destination))) {
    fail("FORECAST_OVERLAP_INVALID");
  }
  if (assumption.kind === "baseline" && assumption.source !== undefined) fail("FORECAST_BASELINE_INVALID");
  if (assumption.kind === "incremental-reach" && (assumption.source !== undefined || assumption.destination !== undefined)) {
    fail("FORECAST_IMPROVEMENT_INVALID");
  }
  if (assumption.kind === "combined-people" &&
      (assumption.source !== undefined || assumption.destination !== undefined)) fail("FORECAST_COMBINED_PEOPLE_INVALID");
  const natural = [assumption.activityId, assumption.horizon, assumption.kind, assumption.source ?? "",
    assumption.destination ?? "", assumption.unit ?? "", assumption.inputUnit ?? "", assumption.outputUnit ?? ""].join("\u0000");
  if (naturalKeys.has(natural)) fail("FORECAST_ASSUMPTION_DUPLICATE");
  naturalKeys.add(natural);
  return assumption;
}

function validateEffort(entry, activityIds, naturalKeys = new Set(), activityById = new Map()) {
  if (!exactAllowedKeys(entry, EFFORT_KEYS) || !stableActivityId(entry.activityId) || !activityIds.has(entry.activityId)) {
    fail("FORECAST_EFFORT_INVALID");
  }
  const hasMinutes = Object.hasOwn(entry, "minutes");
  const hasTalkFields = ["talkId", "deliveryId", "preparationMinutes", "deliveryMinutes", "travelMinutes"].some((key) =>
    Object.hasOwn(entry, key));
  if (hasMinutes === hasTalkFields || hasMinutes && !safeCount(entry.minutes)) fail("FORECAST_EFFORT_INVALID");
  if (entry.mode !== undefined && !["online", "in-person"].includes(entry.mode)) fail("FORECAST_EFFORT_MODE_INVALID");
  if (hasMinutes) {
    const natural = `${entry.activityId}\u0000generic`;
    if (naturalKeys.has(natural)) fail("FORECAST_EFFORT_DUPLICATE");
    naturalKeys.add(natural);
    return entry;
  }
  if (!nonEmptyString(entry.talkId, 256) || !(entry.deliveryId === null || nonEmptyString(entry.deliveryId, 256))) {
    fail("FORECAST_EFFORT_TALK_INVALID");
  }
  const minutes = [entry.preparationMinutes, entry.deliveryMinutes, entry.travelMinutes];
  if (minutes.some((value) => value !== null && !safeCount(value))) fail("FORECAST_EFFORT_INVALID");
  if (entry.deliveryId === null) {
    if (entry.preparationMinutes === null || entry.deliveryMinutes !== null || entry.travelMinutes !== null) {
      fail("FORECAST_EFFORT_TALK_INVALID");
    }
  } else if (entry.preparationMinutes !== null || !safeCount(entry.deliveryMinutes) || !safeCount(entry.travelMinutes)) {
    fail("FORECAST_EFFORT_DELIVERY_INVALID");
  }
  if (entry.mode === "online" && entry.travelMinutes !== null && entry.travelMinutes !== 0) {
    fail("FORECAST_ONLINE_TRAVEL_INVALID");
  }
  const activity = activityById.get(entry.activityId);
  if (activity) {
    if (activity.type !== "talk" || (activity.talkId != null && activity.talkId !== entry.talkId)) {
      fail("FORECAST_EFFORT_TALK_MISMATCH");
    }
    const deliveryIds = activity.deliveryIds ?? (activity.deliveryId ? [activity.deliveryId] : null);
    if (entry.deliveryId !== null && deliveryIds && !deliveryIds.includes(entry.deliveryId)) {
      fail("FORECAST_EFFORT_DELIVERY_MISMATCH");
    }
    if (activity.mode === "online" && entry.deliveryId !== null && entry.travelMinutes !== 0) fail("FORECAST_ONLINE_TRAVEL_INVALID");
    if (activity.mode !== undefined && entry.mode !== undefined && activity.mode !== entry.mode) {
      fail("FORECAST_EFFORT_MODE_MISMATCH");
    }
  }
  const natural = `${entry.activityId}\u0000${entry.talkId}\u0000${entry.deliveryId ?? "preparation"}`;
  if (naturalKeys.has(natural)) fail("FORECAST_EFFORT_DUPLICATE");
  naturalKeys.add(natural);
  return entry;
}

function forecastDocument(value, protectedConfiguration = {}) {
  if (value === undefined) return null;
  if (!isObject(value) || !exactAllowedKeys(value, new Set(["activities", "assumptions", "effort"])) ||
      !Array.isArray(value.activities) || !Array.isArray(value.assumptions) || !Array.isArray(value.effort) ||
      value.activities.length > MAX_FORECAST_ACTIVITIES ||
      value.assumptions.length > MAX_FORECAST_ASSUMPTIONS ||
      value.effort.length > MAX_FORECAST_EFFORT) fail("FORECAST_INVALID");
  const activityIds = new Set();
  value.activities.forEach((activity) => validateActivity(activity, activityIds));
  const catalogActivities = forecastActivities(value, protectedConfiguration);
  const catalogIds = new Set(catalogActivities.map(({ id }) => id));
  const allowedIds = new Set([...catalogIds, ...activityIds]);
  const activityById = new Map([...catalogActivities, ...value.activities].map((activity) => [activity.id, activity]));
  const assumptionKeys = new Set();
  value.assumptions.forEach((assumption) => {
    validateAssumption(assumption, allowedIds, assumptionKeys);
    if (assumption.kind === "incremental-reach" && activityById.get(assumption.activityId)?.type !== "tool-improvement") {
      fail("FORECAST_IMPROVEMENT_INVALID");
    }
  });
  const peopleByKey = new Map(value.assumptions.filter((row) => row.kind === "reach-people" && safeNumber(row.value))
    .map((row) => [`${row.activityId}\u0000${row.horizon}\u0000${row.source}`, row.value]));
  const rawPeopleKeys = new Set(value.assumptions.filter((row) => row.kind === "reach-people")
    .map((row) => `${row.activityId}\u0000${row.horizon}\u0000${row.source}`));
  for (const row of value.assumptions.filter((item) => item.kind === "incremental-people")) {
    if (rawPeopleKeys.has(`${row.activityId}\u0000${row.horizon}\u0000${row.source}`)) fail("FORECAST_PEOPLE_DUPLICATE");
  }
  for (const row of value.assumptions.filter((item) => item.kind === "overlap" && safeNumber(item.value))) {
    if (row.source === row.destination) fail("FORECAST_OVERLAP_INVALID");
    const left = peopleByKey.get(`${row.activityId}\u0000${row.horizon}\u0000${row.source}`);
    const right = peopleByKey.get(`${row.activityId}\u0000${row.horizon}\u0000${row.destination}`);
    if (left !== undefined && right !== undefined && row.value > Math.min(left, right)) fail("FORECAST_OVERLAP_INVALID");
  }
  const effortKeys = new Set();
  value.effort.forEach((entry) => validateEffort(entry, allowedIds, effortKeys, activityById));
  return value;
}

function configuredArray(configuration, path) {
  let value = configuration;
  for (const key of path) value = value && value[key];
  return Array.isArray(value) ? value : [];
}

function languageOf(value) {
  return validLanguage(value) ? value : "unassigned";
}

function videoActivity({ videoId, title, language }) {
  return { id: VIDEO_ACTIVITY_PREFIX + videoId, type: "custom", surface: "youtube", title, language };
}

function addCatalog(map, activity) {
  if (!isObject(activity) || !stableActivityId(activity.id) || !ACTIVITY_TYPES.has(activity.type) ||
      !stableSurfaceToken(activity.surface) || !validLanguage(activity.language) || !nonEmptyString(activity.title, 512)) return;
  const result = {};
  for (const key of ACTIVITY_KEYS) if (activity[key] !== undefined) result[key] = activity[key];
  map.set(activity.id, result);
}

/**
 * Build the stable activity catalogue from protected publication/configuration
 * data plus the owner's explicitly configured/custom activities.  No impact,
 * effort, rate, or baseline defaults are invented here.
 */
function forecastActivities(ownerDocument = {}, protectedConfiguration = {}) {
  const map = new Map();
  const publications = configuredArray(protectedConfiguration, ["articleInventory", "publications"])
    .filter((item) => isObject(item) && nonEmptyString(item.sourceId) && nonEmptyString(item.url) && validLanguage(item.language));
  const bySourceLanguage = new Map();
  for (const publication of publications) {
    const key = `${publication.sourceId}\u0000${publication.language}`;
    const current = bySourceLanguage.get(key) ?? publication;
    bySourceLanguage.set(key, current);
  }
  for (const [key, publication] of bySourceLanguage) {
    const [sourceId, language] = key.split("\u0000");
    const isNewsletterBundle = sourceId === "simple-aws";
    if (isNewsletterBundle) continue;
    addCatalog(map, { id: `article:${sourceId}:${language}`, type: "article", surface: sourceId, language,
      title: publication.title ?? publication.identityTitle ?? `${sourceId} article` });
  }
  const sources = configuredArray(protectedConfiguration, ["sources"]);
  for (const source of sources) {
    if (!isObject(source) || !nonEmptyString(source.id)) continue;
    if (APPLICABLE_ARTICLE_SURFACES.includes(source.id)) {
      const languages = validLanguage(source.language) ? [source.language] : ["en", "es"];
      for (const language of languages) {
        const key = `${source.id}\u0000${language}`;
        // A configured Simple AWS newsletter is the article+email bundle;
        // expose that one activity rather than a duplicate article choice.
        const isNewsletterBundle = source.id === "simple-aws";
        if (!bySourceLanguage.has(key) && !isNewsletterBundle) addCatalog(map, { id: `article:${source.id}:${language}`, type: "article",
          surface: source.id, language, title: `${source.id} article` });
      }
    }
  }
  // A configured surface remains an available activity choice before its
  // first publication or language-specific observation exists.  Simple AWS
  // is represented by its article+email bundle, not a duplicate article.
  for (const surface of APPLICABLE_ARTICLE_SURFACES) {
    for (const language of ["en", "es"]) {
      const key = `${surface}\u0000${language}`;
      if (surface === "simple-aws") {
        if (!map.has(`newsletter:${surface}:${language}`)) addCatalog(map, {
          id: `newsletter:${surface}:${language}`, type: "newsletter", surface, language,
          title: `${surface} newsletter`
        });
      } else if (!bySourceLanguage.has(key) && !map.has(`article:${surface}:${language}`)) {
        addCatalog(map, { id: `article:${surface}:${language}`, type: "article", surface, language,
          title: `${surface} article` });
      }
    }
  }
  for (const language of ["en", "es"]) addCatalog(map, {
    id: `linkedin-post:${language}`, type: "linkedin-post", surface: "linkedin-articles", language,
    title: "LinkedIn post"
  });
  addCatalog(map, { id: "tool:new", type: "tool", surface: "personal-site", language: "unassigned", title: "New tool" });
  for (const surface of ["robot-runner", "donde-aprendo-aws"]) addCatalog(map, {
    id: `tool-improvement:${surface}`, type: "tool-improvement", surface, language: "unassigned",
    title: `Improve ${surface}`
  });
  const newsletter = isObject(protectedConfiguration.newsletter) ? protectedConfiguration.newsletter : null;
  if (newsletter && nonEmptyString(newsletter.id) && validLanguage(newsletter.language)) {
    addCatalog(map, { id: `newsletter:${newsletter.id}:${newsletter.language}`, type: "newsletter", surface: newsletter.id,
      language: newsletter.language, title: newsletter.title ?? `${newsletter.id} newsletter` });
  }
  const books = configuredArray(protectedConfiguration, ["curated", "books"]);
  for (const book of books) {
    if (!isObject(book) || !stableActivityId(book.id) || !["published", "historical"].includes(book.status)) continue;
    addCatalog(map, { id: `book:${book.id}`, type: "custom", surface: "books", language: languageOf(book.language),
      title: nonEmptyString(book.title, 512) ? book.title : book.id });
  }
  const courses = configuredArray(protectedConfiguration, ["curated", "courses"]);
  for (const course of courses) {
    if (!isObject(course) || !stableActivityId(course.id) || !["published", "historical"].includes(course.status)) continue;
    addCatalog(map, { id: `course:${course.id}`, type: "custom", surface: "course", language: languageOf(course.language),
      title: nonEmptyString(course.title, 512) ? course.title : course.id });
  }
  const talks = configuredArray(protectedConfiguration, ["curated", "talks"]);
  const includeRetired = protectedConfiguration.includeRetiredActivities === true;
  for (const talk of talks) {
    if (!isObject(talk) || !nonEmptyString(talk.id) || !includeRetired && RETIRED_TALK_STATUSES.has(talk.status)) continue;
    const [idPrefix, occurrenceId] = talk.id.split("/");
    const talkId = talk.talkId ?? idPrefix;
    const deliveryId = talk.delivery?.id ?? talk.delivery?.deliveryId ?? talk.delivery?.occurrenceId ?? talk.id;
    const deliveryKey = String(deliveryId).replace(/[^A-Za-z0-9._:-]+/gu, ":");
    const deliveryLabel = [
      occurrenceId && occurrenceId !== "main" ? occurrenceId.toUpperCase() : null,
      talk.delivery?.earliest && (talk.delivery.earliest === talk.delivery.latest
        ? talk.delivery.earliest : `${talk.delivery.earliest} – ${talk.delivery.latest}`)
    ].filter(Boolean).map((value) => ` · ${value}`).join("");
    const talkTitle = nonEmptyString(talk.title, 512) ? talk.title : talkId.replaceAll("-", " ");
    const title = talkTitle.slice(0, 512 - deliveryLabel.length) + deliveryLabel;
    const modes = ["online", "in-person"].filter((mode) => !talk.delivery?.mode || talk.delivery.mode === mode);
    for (const mode of modes) {
      const common = { type: "talk", surface: "talks", language: languageOf(talk.language), talkId, deliveryId, mode, title };
      addCatalog(map, { ...common, id: `talk:${deliveryKey}:prepared:${mode}`, prepared: true });
      addCatalog(map, { ...common, id: `talk:${deliveryKey}:new:${mode}`, prepared: false });
    }
  }
  if (talks.length === 0) {
    for (const mode of ["online", "in-person"]) {
      addCatalog(map, { id: `talk:generic:prepared:${mode}`, type: "talk", surface: "talks", language: "unassigned",
        title: "Talk", mode, prepared: true });
      addCatalog(map, { id: `talk:generic:new:${mode}`, type: "talk", surface: "talks", language: "unassigned",
        title: "Talk", mode, prepared: false });
    }
  }
  for (const video of configuredArray(protectedConfiguration, ["curated", "videos"])) {
    addCatalog(map, videoActivity(video));
  }
  const configured = isObject(ownerDocument?.forecast) && Array.isArray(ownerDocument.forecast.activities)
    ? ownerDocument.forecast.activities : [];
  for (const activity of configured) {
    // Old owner documents remain readable, but must never shadow a publication.
    if (map.has(activity?.id) && activity.id.startsWith(VIDEO_ACTIVITY_PREFIX)) fail("VIDEO_ACTIVITY_CONFLICT");
    addCatalog(map, activity);
  }

  // Translation is a selectable activity for every known one-language
  // publication.  It is deliberately unestimated until an owner baseline or
  // assumption is entered.
  for (const [key, publication] of bySourceLanguage) {
    const [sourceId, sourceLanguage] = key.split("\u0000");
    const targetLanguage = sourceLanguage === "en" ? "es" : sourceLanguage === "es" ? "en" : null;
    if (!targetLanguage) continue;
    addCatalog(map, { id: `translation:${sourceId}:${sourceLanguage}-${targetLanguage}`, type: "translation",
      surface: sourceId, language: targetLanguage, sourceLanguage, targetLanguage,
      title: `${publication.title ?? sourceId} translation` });
  }
  // Translation choices are applicable activities, not a side effect of the
  // current publication inventory. Keep both directions available with stable
  // IDs so an owner can save effort/assumptions before the next article exists.
  for (const surface of APPLICABLE_ARTICLE_SURFACES) {
    addCatalog(map, { id: `translation:${surface}:en-es`, type: "translation", surface, language: "es",
      sourceLanguage: "en", targetLanguage: "es", title: `${surface} translation` });
    addCatalog(map, { id: `translation:${surface}:es-en`, type: "translation", surface, language: "en",
      sourceLanguage: "es", targetLanguage: "en", title: `${surface} translation` });
  }
  return [...map.values()].sort((left, right) => left.id.localeCompare(right.id));
}

function validateQuery(query) {
  if (!isObject(query) || !FORECAST_HORIZONS.has(query.horizon) || !["en", "es", "all"].includes(query.language) ||
      !FORECAST_METRICS.has(query.metric) || !FORECAST_SORTS.has(query.sort ?? "total") ||
      (query.surface !== undefined && (!stableSurfaceToken(query.surface) || query.surface === "all")) ||
      query.metric === "growth" && !stableSurfaceToken(query.destination) ||
      query.metric !== "growth" && query.destination !== undefined) fail("FORECAST_QUERY_INVALID");
  return { ...query, sort: query.sort ?? "total" };
}

function requestForecast(event) {
  const query = event.queryStringParameters ?? {};
  const raw = new URLSearchParams(event.rawQueryString ?? "");
  const allowed = ["destination", "horizon", "language", "metric", "sort", "surface"];
  if (Object.keys(query).some((key) => !allowed.includes(key)) ||
      [...raw.keys()].some((key) => raw.getAll(key).length !== 1 || !allowed.includes(key))) return null;
  const { horizon, surface, ...parameters } = query;
  if (!["30", "365"].includes(horizon)) return null;
  try {
    return validateQuery({ ...parameters, horizon: Number(horizon), ...(surface === "all" ? {} : { surface }) });
  } catch {
    return null;
  }
}

// Candidate-only forecast requests may select the private article history
// basis. The deployed/legacy parser intentionally keeps rejecting this extra
// parameter so the operative API contract is unchanged.
function requestCandidateForecast(event) {
  const query = event.queryStringParameters ?? {};
  const raw = new URLSearchParams(event.rawQueryString ?? "");
  const allowed = ["activityId", "articleBasis", "configRevision", "dataRevision", "destination", "evidenceCursor", "evidenceLimit", "evidencePage", "horizon", "language", "metric", "sort", "surface", "calculationVersion"];
  if (Object.keys(query).some((key) => !allowed.includes(key)) ||
      [...raw.keys()].some((key) => raw.getAll(key).length !== 1 || !allowed.includes(key))) return null;
  const { horizon, surface, activityId, articleBasis, configRevision, dataRevision, calculationVersion, evidenceCursor, evidencePage, evidenceLimit, ...parameters } = query;
  const revisionKeys = [configRevision, dataRevision, calculationVersion];
  const hasRevisions = revisionKeys.some((value) => value !== undefined);
  const validRevisions = revisionKeys.every((value) => value !== undefined) && FORECAST_REVISION.test(configRevision ?? "") &&
    /^\d+$/u.test(dataRevision ?? "") && /^\d+$/u.test(calculationVersion ?? "");
  if (!["30", "365"].includes(horizon) || articleBasis !== undefined && !["strict", "estimated"].includes(articleBasis) ||
      activityId !== undefined && !stableActivityId(activityId) ||
      configRevision !== undefined && !FORECAST_REVISION.test(configRevision) ||
      dataRevision !== undefined && !/^\d+$/u.test(dataRevision) ||
      calculationVersion !== undefined && !/^\d+$/u.test(calculationVersion) ||
      evidenceCursor !== undefined && (typeof evidenceCursor !== "string" || evidenceCursor.length < 20 || evidenceCursor.length > 8192) ||
      evidencePage !== undefined && (!/^\d+$/u.test(evidencePage) || Number(evidencePage) < 1 || Number(evidencePage) > 10000) ||
      evidenceLimit !== undefined && (!/^\d+$/u.test(evidenceLimit) || Number(evidenceLimit) < 1 || Number(evidenceLimit) > 100) ||
      evidenceCursor !== undefined && evidencePage !== undefined ||
      hasRevisions && !validRevisions) return null;
  try {
    return validateQuery({ ...parameters, horizon: Number(horizon), ...(surface === "all" ? {} : { surface }),
      ...(activityId === undefined ? {} : { activityId }),
      ...(articleBasis === undefined ? {} : { articleBasis }),
      ...(configRevision === undefined ? {} : { expected: { configRevision, dataRevision: Number(dataRevision), calculationVersion: Number(calculationVersion) } }),
      ...(evidenceCursor === undefined ? {} : { evidenceCursor }),
      ...(evidencePage === undefined ? {} : { evidencePage: Number(evidencePage) }),
      ...(evidenceLimit === undefined ? {} : { evidenceLimit: Number(evidenceLimit) }) });
  } catch {
    return null;
  }
}

function assumptionsFor(owner, activityId, horizon, observedAssumptions = []) {
  const observed = Array.isArray(observedAssumptions) ? observedAssumptions : [];
  const configured = Array.isArray(owner?.forecast?.assumptions) ? owner.forecast.assumptions : [];
  // Native/provider evidence is the starting point; an owner edit with the
  // same semantic key intentionally replaces it for a what-if calculation.
  // `unit` is a legacy generic field on traffic rates.  Their input/output
  // units already define the edge, so a saved owner row that carries that
  // optional field must still replace the measured row rather than create a
  // second branch.  Keeping this normalization at the calculation boundary
  // also leaves previously accepted documents readable.
  const merged = new Map();
  for (const original of [...observed, ...configured]) {
    const row = original && typeof original === "object" ? {
      ...original,
      ...(original.source === undefined ? {} : { source: normalizeForecastSurface(original.source) }),
      ...(original.destination === undefined ? {} : { destination: normalizeForecastSurface(original.destination) })
    } : original;
    if (row?.activityId !== activityId || row?.horizon !== horizon) continue;
    const genericUnit = row.kind === "traffic-rate" ? "" : row.unit ?? "";
    const key = [row.kind, row.source ?? "", row.destination ?? "", genericUnit,
      row.inputUnit ?? "", row.outputUnit ?? ""].join("\u0000");
    merged.set(key, row);
  }
  return [...merged.values()];
}

function assumption(rows, kind, predicate = () => true) {
  return rows.find((row) => row.kind === kind && predicate(row));
}

function descriptor(status, value, unit, metadata = {}) {
  const result = { value: value ?? null, status, unit };
  return Object.assign(result, metadata);
}

function dependencyMetadata(rows, kinds) {
  const relevant = rows.filter((row) => kinds.includes(row.kind));
  const bases = [...new Set(relevant.map((row) => row.basis ?? "owner-assumption"))];
  const basis = bases.length === 0 ? "unknown" : bases.length === 1 ? bases[0] : "mixed";
  const coverages = relevant.map((row) => row.coverage ?? (safeNumber(row.value) ? "complete" : "unknown"));
  const coverage = coverages.includes("unknown") ? "unknown" : coverages.includes("partial") ? "partial" : "complete";
  const quantityStatus = relevant.length === 0 ? "unknown" : relevant.some((row) => row.quantityStatus === "unknown") ? "unknown"
    : relevant.some((row) => row.quantityStatus === "partial" || !safeNumber(row.value)) ? "partial" : "complete";
  return { basis, coverage, quantityStatus };
}

function baselineFor(activityId, horizon, owner, baselines) {
  const fromMap = baselines instanceof Map ? baselines.get(activityId) : baselines?.[activityId];
  const rows = assumptionsFor(owner, activityId, horizon);
  const manual = assumption(rows, "baseline");
  // An explicit owner baseline is a what-if override.  Preserve the measured
  // cohort independently in evidence so the UI can show both values and the
  // owner can return to the provider-backed result without losing provenance.
  if (manual && safeNumber(manual.value)) {
    return { value: manual.value, status: "estimated", unit: manual.unit, sampleSize: 0,
      evidence: {
        basis: manual.basis ?? "owner-assumption",
        assumption: { value: manual.value, unit: manual.unit, ...(manual.evidence ? { evidence: manual.evidence } : {}) },
        ...(isObject(fromMap) ? { measured: { ...fromMap } } : {})
      } };
  }
  if (isObject(fromMap) && safeNumber(fromMap.value) && ["complete", "partial", "estimated"].includes(fromMap.status)) {
    return { ...fromMap };
  }
  if (isObject(fromMap)) return { ...fromMap, value: fromMap.value ?? null, status: fromMap.status ?? "unknown" };
  return { value: null, status: "unknown", unit: "views", sampleSize: 0 };
}

function valueStatus(value, status = "complete", unit = undefined) {
  return { value: safeNumber(value) ? value : null, status: safeNumber(value) ? status : status === "complete" ? "unknown" : status,
    ...(unit === undefined ? {} : { unit }) };
}

function solveLinear(matrix, vector) {
  const n = matrix.length;
  const augmented = matrix.map((row, index) => [...row, vector[index]]);
  for (let column = 0; column < n; column++) {
    let pivot = column;
    for (let row = column + 1; row < n; row++) {
      if (Math.abs(augmented[row][column]) > Math.abs(augmented[pivot][column])) pivot = row;
    }
    if (Math.abs(augmented[pivot][column]) < 1e-12) return null;
    [augmented[column], augmented[pivot]] = [augmented[pivot], augmented[column]];
    const scale = augmented[column][column];
    for (let cell = column; cell <= n; cell++) augmented[column][cell] /= scale;
    for (let row = 0; row < n; row++) {
      if (row === column) continue;
      const factor = augmented[row][column];
      if (factor === 0) continue;
      for (let cell = column; cell <= n; cell++) augmented[row][cell] -= factor * augmented[column][cell];
    }
  }
  return augmented.map((row) => row[n]);
}

function stronglyConnectedComponents(nodes, edges) {
  const adjacency = new Map(nodes.map((node) => [node, []]));
  for (const edge of edges) {
    if (adjacency.has(edge.source) && adjacency.has(edge.destination)) adjacency.get(edge.source).push(edge.destination);
  }
  let index = 0;
  const indexes = new Map();
  const lowLinks = new Map();
  const stack = [];
  const onStack = new Set();
  const components = [];
  function visit(node) {
    indexes.set(node, index);
    lowLinks.set(node, index);
    index += 1;
    stack.push(node);
    onStack.add(node);
    for (const next of adjacency.get(node) ?? []) {
      if (!indexes.has(next)) {
        visit(next);
        lowLinks.set(node, Math.min(lowLinks.get(node), lowLinks.get(next)));
      } else if (onStack.has(next)) {
        lowLinks.set(node, Math.min(lowLinks.get(node), indexes.get(next)));
      }
    }
    if (lowLinks.get(node) !== indexes.get(node)) return;
    const component = [];
    let current;
    do {
      current = stack.pop();
      onStack.delete(current);
      component.push(current);
    } while (current !== node);
    components.push(component);
  }
  for (const node of nodes) if (!indexes.has(node)) visit(node);
  return components;
}

function stableComponents(nodes, edges) {
  const components = stronglyConnectedComponents(nodes, edges);
  const componentByNode = new Map();
  components.forEach((component, index) => component.forEach((node) => componentByNode.set(node, index)));
  const outgoing = new Map(components.map((_, index) => [index, new Set()]));
  const incomingCount = new Map(components.map((_, index) => [index, 0]));
  for (const edge of edges) {
    const source = componentByNode.get(edge.source);
    const destination = componentByNode.get(edge.destination);
    if (source === undefined || destination === undefined || source === destination || outgoing.get(source).has(destination)) continue;
    outgoing.get(source).add(destination);
    incomingCount.set(destination, incomingCount.get(destination) + 1);
  }
  const queue = components.map((_, index) => index).filter((index) => incomingCount.get(index) === 0);
  const ordered = [];
  while (queue.length) {
    const current = queue.shift();
    ordered.push(components[current]);
    for (const next of outgoing.get(current)) {
      incomingCount.set(next, incomingCount.get(next) - 1);
      if (incomingCount.get(next) === 0) queue.push(next);
    }
  }
  return ordered.length === components.length ? ordered : components;
}

function graphForecast(activity, rows, baseline, measuredBaseline = baseline) {
  const root = activity.surface;
  const edges = rows.filter((row) => row.kind === "traffic-rate" && nonEmptyString(row.source) && nonEmptyString(row.destination));
  const nodes = new Set([root]);
  for (const edge of edges) {
    nodes.add(edge.source);
    nodes.add(edge.destination);
  }
  const nodeList = [...nodes];
  const rootValue = safeNumber(baseline.value) ? baseline.value : null;
  const values = new Map([[root, rootValue]]);
  const statuses = new Map([[root, rootValue === null ? "unknown" : baseline.status]]);
  const nodeUnits = new Map([[root, baseline.unit ?? "views"]]);
  const incompatibleEdges = new Set();
  const knownCandidates = edges.filter((edge) => safeNumber(edge.value));
  const outputUnits = new Map();
  for (const edge of knownCandidates) {
    if (!outputUnits.has(edge.destination)) outputUnits.set(edge.destination, new Set());
    if (edge.outputUnit !== undefined) outputUnits.get(edge.destination).add(edge.outputUnit);
  }
  const ambiguousNodes = new Set([...outputUnits].filter(([node, units]) => node !== root && units.size > 1).map(([node]) => node));
  for (const [node, units] of outputUnits) if (units.size === 1 && !nodeUnits.has(node)) nodeUnits.set(node, [...units][0]);
  const knownEdges = knownCandidates.filter((edge) => {
    const sourceUnit = nodeUnits.get(edge.source);
    const destinationUnit = nodeUnits.get(edge.destination);
    const rootReturn = edge.destination === root && edge.outputUnit === "visits";
    // A return to the fixed publication root is a separate traffic unit.  It
    // must be calculated from the source visits/clicks, but it must not be
    // forced to match the root's consumption unit (for example, visits back
    // to a newsletter whose root is views).  The root total remains fixed and
    // is never fed by this edge.
    const incompatible = ambiguousNodes.has(edge.destination) && !rootReturn ||
      sourceUnit !== undefined && edge.inputUnit !== undefined && sourceUnit !== edge.inputUnit ||
      !rootReturn && destinationUnit !== undefined && edge.outputUnit !== undefined && destinationUnit !== edge.outputUnit;
    if (incompatible) incompatibleEdges.add(edge);
    return !incompatible;
  });
  const freeNodes = nodeList.filter((node) => node !== root);
  const freeEdges = knownEdges.filter((edge) => edge.value > 0 && edge.source !== root && edge.destination !== root);
  const components = stableComponents(freeNodes, freeEdges);
  for (const component of components) {
    const index = new Map(component.map((node, position) => [node, position]));
    const matrix = component.map((destination) => component.map((source) => 0));
    const vector = component.map(() => 0);
    let hasKnownExternalInput = false;
    for (const edge of knownEdges) {
      if (!index.has(edge.destination)) continue;
      const destinationIndex = index.get(edge.destination);
      if (edge.value === 0) {
        hasKnownExternalInput = true;
      } else if (edge.source === root) {
        if (rootValue !== null) {
          vector[destinationIndex] += rootValue * edge.value;
          hasKnownExternalInput = true;
        }
      } else if (index.has(edge.source)) {
        matrix[destinationIndex][index.get(edge.source)] += edge.value;
      } else if (safeNumber(values.get(edge.source))) {
        vector[destinationIndex] += values.get(edge.source) * edge.value;
        hasKnownExternalInput = true;
      }
    }
    // A component with no known seed is not a measured zero.  A known zero
    // root is different: its zero seed is observable and may remain zero.
    if (!hasKnownExternalInput) {
      for (const node of component) {
        values.set(node, null);
        statuses.set(node, "unknown");
      }
      continue;
    }
    const identityMinus = matrix.map((row, rowIndex) => row.map((value, columnIndex) =>
      (rowIndex === columnIndex ? 1 : 0) - value));
    // For a non-negative SCC, z=(I-A)^-1 1 must be strictly positive and
    // satisfy A*z < z when rho(A)<1.  This proves stability without a
    // traversal-order-sensitive power iteration, including periodic cycles.
    const proof = solveLinear(identityMinus, Array(component.length).fill(1));
    const stable = proof && proof.every((value) => safeNumber(value) && value > 0) &&
      matrix.every((row, rowIndex) => row.reduce((sum, value, columnIndex) => sum + value * proof[columnIndex], 0) < proof[rowIndex] - 1e-10);
    if (!stable) {
      for (const node of component) {
        values.set(node, null);
        statuses.set(node, "unknown");
      }
      continue;
    }
    const solved = solveLinear(identityMinus, vector);
    const invalidSolution = solved?.some((value) => !safeNumber(value) || value < -1e-9);
    if (invalidSolution || !solved) {
      for (const node of component) {
        values.set(node, null);
        statuses.set(node, "unknown");
      }
      continue;
    }
    for (const node of component) {
      const value = solved?.[index.get(node)];
      values.set(node, safeNumber(value) ? value : null);
      statuses.set(node, safeNumber(value) ? "complete" : "unknown");
    }
  }
  for (const node of freeNodes) if (!values.has(node)) {
    values.set(node, null);
    statuses.set(node, "unknown");
  }

  // Partial roots, unknown inputs, and incompatible inputs make the affected
  // node and dependent descendants partial before conditional zero
  // dependencies are classified. Otherwise a numeric zero could incorrectly
  // cut an estimated branch before this uncertainty reaches it.
  const unknownEdges = edges.filter((edge) => !safeNumber(edge.value) || incompatibleEdges.has(edge));
  const partialNodes = new Set();
  const pending = unknownEdges.map((edge) => edge.destination);
  const positiveEdges = knownEdges.filter((edge) => edge.value > 0);
  const partialEdges = knownEdges.filter((edge) => edge.value > 0 || edge.value === 0 && edge.status === "estimated");
  if ((statuses.get(root) ?? "unknown") === "partial") {
    for (const edge of partialEdges) if (edge.source === root) pending.push(edge.destination);
  }
  for (const edge of positiveEdges) if ((statuses.get(edge.source) ?? "unknown") === "unknown") pending.push(edge.destination);
  while (pending.length) {
    const node = pending.shift();
    if (node === root) continue;
    if (partialNodes.has(node)) continue;
    partialNodes.add(node);
    for (const edge of partialEdges) if (edge.source === node) pending.push(edge.destination);
  }
  // The publication total is an inclusive fixed root.  Unknown feedback may
  // make its return edge partial, but it must never turn the root itself into
  // a new estimate or downgrade independent root branches.
  partialNodes.delete(root);
  for (const node of partialNodes) if (values.get(node) !== null) statuses.set(node, "partial");

  // An estimated root or rate keeps the numeric solution, but every dependent
  // result downstream remains estimated.  Only a complete zero rate cuts that
  // dependency, and the inclusive root is never downgraded by a return edge.
  const conditionalNodes = new Set();
  const conditionalQueue = [];
  const rootConditional = baseline.status === "estimated" || baseline.evidence?.basis === "conditional";
  if (rootConditional && safeNumber(values.get(root))) conditionalNodes.add(root);
  for (const edge of knownEdges) {
    const sourceValue = values.get(edge.source);
    const sourceZeroComplete = safeNumber(sourceValue) && sourceValue === 0 && statuses.get(edge.source) === "complete" && !conditionalNodes.has(edge.source);
    const estimatedZero = edge.value === 0 && edge.status === "estimated" && !sourceZeroComplete;
    const estimatedPositive = edge.value > 0 && edge.status === "estimated" && safeNumber(sourceValue) && !sourceZeroComplete;
    if ((estimatedZero || estimatedPositive) &&
        edge.destination !== root && !conditionalNodes.has(edge.destination)) {
      conditionalNodes.add(edge.destination);
      conditionalQueue.push(edge.destination);
    }
  }
  if (rootConditional && safeNumber(values.get(root))) conditionalQueue.push(root);
  while (conditionalQueue.length) {
    const source = conditionalQueue.shift();
    const sourceValue = values.get(source);
    const sourceZeroComplete = safeNumber(sourceValue) && sourceValue === 0 && statuses.get(source) === "complete" && !conditionalNodes.has(source);
    if (!safeNumber(sourceValue) || sourceZeroComplete) continue;
    for (const edge of knownEdges) {
      if (edge.source !== source || edge.destination === root || conditionalNodes.has(edge.destination) ||
          edge.value < 0 || (edge.value === 0 && edge.status !== "estimated")) continue;
      conditionalNodes.add(edge.destination);
      conditionalQueue.push(edge.destination);
    }
  }
  for (const node of conditionalNodes) if (node !== root && statuses.get(node) === "complete") statuses.set(node, "estimated");

  const measuredRateFor = (edge) => edge.source === root
    ? (measuredBaseline?.evidence?.outboundRates ?? []).find((rate) =>
      rate?.destination === edge.destination && rate?.inputUnit === edge.inputUnit && rate?.outputUnit === edge.outputUnit)
    : undefined;
  const edgeMetadata = (edge, reason) => {
    const measuredRate = measuredRateFor(edge);
    const hasRate = safeNumber(edge.value);
    const automatic = edge.basis === "observed-ga4";
    const estimatedRate = edge.status === "estimated";
    return {
      ...(hasRate ? { rate: edge.value } : { rate: null }),
      rateStatus: hasRate ? estimatedRate ? "estimated" : "complete" : "unknown",
      ...(measuredRate ? { measuredRate: { ...measuredRate } } : {}),
      provenance: {
        kind: automatic ? "automatic" : "manual",
        ...(edge.basis ? { basis: edge.basis } : {}),
        ...(edge.evidence ? { evidence: edge.evidence } : {}),
        ...(measuredRate?.source ? { source: measuredRate.source } : {})
      },
      sampleSize: measuredRate?.sampleSize ?? null,
      numerator: measuredRate?.numerator ?? null,
      denominator: measuredRate?.denominator ?? null,
      ...(reason ? { reason } : {})
    };
  };
  const outputEdges = edges.map((edge) => {
    const sourceValue = values.get(edge.source);
    const sourceStatus = statuses.get(edge.source) ?? "unknown";
    const sourceZeroComplete = safeNumber(sourceValue) && sourceValue === 0 && sourceStatus === "complete" && !conditionalNodes.has(edge.source);
    const conditionalDependency = !(edge.value === 0 && edge.status !== "estimated") && !sourceZeroComplete &&
      (edge.status === "estimated" || conditionalNodes.has(edge.source));
    const provenance = {
      ...(edge.basis ? { basis: edge.basis } : { basis: "owner-assumption" }),
      ...(edge.evidence ? { evidence: edge.evidence } : {})
    };
    const outputBasis = conditionalDependency ? "conditional" : provenance.basis;
    if (!safeNumber(edge.value)) return { source: edge.source, destination: edge.destination, value: null, status: "unknown",
      inputUnit: edge.inputUnit, outputUnit: edge.outputUnit, ...provenance, basis: outputBasis, ...edgeMetadata(edge, "missing-rate") };
    if (incompatibleEdges.has(edge)) return { source: edge.source, destination: edge.destination, value: null, status: "unknown",
      inputUnit: edge.inputUnit, outputUnit: edge.outputUnit, ...provenance, basis: outputBasis, ...edgeMetadata(edge, "incompatible-units") };
    if (edge.value === 0) {
      const status = edge.status !== "estimated" ? "complete"
        : sourceStatus === "partial" ? "partial" : sourceStatus === "inconsistent" ? "inconsistent"
          : sourceZeroComplete ? "complete" : "estimated";
      return { source: edge.source, destination: edge.destination, value: 0, status,
        inputUnit: edge.inputUnit, outputUnit: edge.outputUnit, ...provenance, basis: outputBasis, ...edgeMetadata(edge) };
    }
    const value = safeNumber(sourceValue) ? sourceValue * edge.value : null;
    const status = safeNumber(value)
      ? sourceStatus === "partial" ? "partial" : sourceStatus === "inconsistent" ? "inconsistent"
        : conditionalDependency || sourceStatus === "estimated" ? "estimated" : "complete"
      : "unknown";
    return { source: edge.source, destination: edge.destination, value, status,
      inputUnit: edge.inputUnit, outputUnit: edge.outputUnit, ...provenance, basis: outputBasis,
      ...edgeMetadata(edge, safeNumber(value) ? undefined : "missing-source") };
  });
  // The publication/content total is inclusive and fixed.  Compatible
  // return components may be shown, but a set of known components in that
  // same unit cannot silently exceed the fixed root.
  if (safeNumber(rootValue) && comparableStatus(statuses.get(root))) {
    const fixedComponents = outputEdges.filter((edge) => edge.destination === root && edge.outputUnit === nodeUnits.get(root) &&
      safeNumber(edge.value));
    const fixedTotal = fixedComponents.reduce((sum, edge) => sum + edge.value, 0);
    if (fixedTotal > rootValue + 1e-9) {
      for (const edge of fixedComponents) {
        edge.status = "inconsistent";
        edge.reason = "fixed-root-exceeded";
      }
    }
  }

  return { values, statuses, edges: outputEdges };
}

function peopleForecast(rows, rootSurface) {
  const combined = rows.find((row) => row.kind === "combined-people");
  const fraction = assumption(rows, "new-fraction", (row) => row.source === undefined || row.source === rootSurface);
  if (combined && safeNumber(combined.value)) {
    const metadata = dependencyMetadata([combined, ...(fraction ? [fraction] : [])], ["combined-people", "new-fraction"]);
    const reached = descriptor("complete", combined.value, "people", {
      contributions: [{ order: 1, kind: "combined-people", value: combined.value }],
      basis: combined.basis ?? metadata.basis, coverage: combined.coverage ?? metadata.coverage,
      quantityStatus: combined.quantityStatus ?? metadata.quantityStatus
    });
    return fraction && safeNumber(fraction.value)
      ? descriptor("complete", combined.value * fraction.value, "people", { reached, fraction: fraction.value,
        basis: metadata.basis, coverage: metadata.coverage, quantityStatus: "complete" })
      : descriptor("partial", null, "people", { reached, basis: metadata.basis, coverage: "unknown", quantityStatus: "partial" });
  }
  const orderedRows = rows.map((row, index) => ({ row, inputOrder: index + 1 }))
    .filter(({ row }) => row.kind === "reach-people" || row.kind === "incremental-people");
  const reachRows = orderedRows.map(({ row }) => row);
  const contributions = orderedRows.filter(({ row }) => safeNumber(row.value));
  const orderedOverlapRows = rows.map((row, index) => ({ row, inputOrder: index + 1 }))
    .filter(({ row }) => row.kind === "overlap");
  const hasMissing = reachRows.some((row) => !safeNumber(row.value));
  const independentContributions = contributions.filter(({ row }) => row.kind === "incremental-people");
  const sourceContributions = contributions.filter(({ row }) => row.kind === "reach-people");
  const sourceCounts = new Map();
  for (const { row } of orderedRows) sourceCounts.set(row.source, (sourceCounts.get(row.source) ?? 0) + 1);
  const repeatedSourceContribution = [...sourceCounts.values()].some((count) => count > 1);
  const rawSources = [...new Set(sourceContributions.map(({ row }) => row.source))];
  const rawSourceSet = new Set(rawSources);
  const relevantOverlapRows = orderedOverlapRows.filter(({ row }) => safeNumber(row.value) && rawSources.length === 2 &&
    rawSourceSet.has(row.source) && rawSourceSet.has(row.destination) && row.source !== row.destination);
  const relevantOverlaps = relevantOverlapRows.map(({ row }) => row);
  const metadata = dependencyMetadata([
    ...orderedRows.map(({ row }) => row), ...relevantOverlaps, ...(fraction ? [fraction] : [])
  ], ["reach-people", "incremental-people", "overlap", "new-fraction"]);
  if (contributions.length === 0) return descriptor("unknown", null, "people", metadata);
  const unrelatedOverlaps = orderedOverlapRows.some(({ row }) => !relevantOverlapRows.some((candidate) => candidate.row === row));
  const rawValues = new Map(sourceContributions.map(({ row }) => [row.source, row.value]));
  const invalidOverlap = relevantOverlaps.some((row) => row.value > Math.min(rawValues.get(row.source), rawValues.get(row.destination)));
  // Pairwise overlaps do not define a three-way union.  A third source must
  // be an ordered incremental contribution (or use combined-people above).
  const pairwiseThreeWay = rawSources.length > 2;
  const missingTwoSourceOverlap = rawSources.length === 2 && relevantOverlaps.length !== 1;
  const lastRawOrder = sourceContributions.reduce((last, { inputOrder }) => Math.max(last, inputOrder), 0);
  // Overlap rows describe the raw sources but do not introduce a new source
  // contribution.  Their position in an imported document must not make an
  // otherwise ordered A, B, C sequence invalid; the contribution order is the
  // explicit context that determines whether C is incremental.
  const unionReadyOrder = lastRawOrder;
  const prematureIncremental = independentContributions.some(({ inputOrder }) => inputOrder < unionReadyOrder);
  const unionUnderdetermined = pairwiseThreeWay || missingTwoSourceOverlap || unrelatedOverlaps ||
    repeatedSourceContribution || invalidOverlap || prematureIncremental;
  const status = hasMissing || unionUnderdetermined ? "partial" : "complete";
  const total = contributions.reduce((sum, { row }) => sum + row.value, 0) - relevantOverlaps.reduce((sum, row) => sum + row.value, 0);
  const contributionDetails = orderedRows.map(({ row, inputOrder }, index) => ({
    order: index + 1, inputOrder, kind: row.kind, source: row.source, value: safeNumber(row.value) ? row.value : null,
    status: safeNumber(row.value) ? "complete" : "unknown"
  }));
  const overlapDetails = orderedOverlapRows.map(({ row, inputOrder }) => ({
    order: inputOrder, source: row.source, destination: row.destination,
    value: safeNumber(row.value) ? row.value : null, status: safeNumber(row.value) ? "complete" : "unknown"
  }));
  const reason = pairwiseThreeWay ? "pairwise-overlap-underdetermined"
    : prematureIncremental ? "incremental-before-union"
      : missingTwoSourceOverlap ? "missing-overlap"
        : unrelatedOverlaps ? "unrelated-overlap"
          : repeatedSourceContribution ? "repeated-source-contribution"
            : invalidOverlap ? "overlap-exceeds-source" : hasMissing ? "missing-contribution" : undefined;
  const reached = descriptor(status, unionUnderdetermined ? null : total, "people", {
    contributions: contributionDetails,
    ...(overlapDetails.length ? { overlaps: overlapDetails } : {}),
    basis: metadata.basis,
    coverage: metadata.coverage,
    quantityStatus: status === "partial" ? "partial" : metadata.quantityStatus,
    context: {
      mode: "ordered",
      status,
      ...(unionReadyOrder ? { readyAfter: unionReadyOrder } : {}),
      ...(reason ? { reason } : {})
    },
    ...(reason ? { reason } : {})
  });
  if (!fraction || !safeNumber(fraction.value)) return descriptor("partial", null, "people", {
    reached, basis: metadata.basis, coverage: "unknown", quantityStatus: "partial"
  });
  if (unionUnderdetermined) return descriptor("partial", null, "people", {
    reached, basis: metadata.basis, coverage: metadata.coverage, quantityStatus: "partial"
  });
  return descriptor(status, total * fraction.value, "people", { reached, fraction: fraction.value,
    basis: metadata.basis, coverage: metadata.coverage, quantityStatus: status === "complete" ? "complete" : "partial" });
}

function growthForecast(rows, destination) {
  const eligible = assumption(rows, "eligible-people", (row) => row.destination === destination);
  const conversion = assumption(rows, "conversion-rate", (row) => row.destination === destination);
  const metadata = dependencyMetadata(rows.filter((row) => row.destination === destination), ["eligible-people", "conversion-rate"]);
  if (!eligible || !conversion || !safeNumber(eligible.value) || !safeNumber(conversion.value)) {
    return descriptor("unknown", null, conversion?.outputUnit ?? "signups", { basis: metadata.basis, coverage: metadata.coverage,
      quantityStatus: "unknown" });
  }
  // An explicit eligible-person denominator supports destination growth
  // even when an unrelated traffic branch is incomplete.
  return descriptor("complete", eligible.value * conversion.value, conversion.outputUnit ?? "signups", {
    eligiblePeople: eligible.value, conversionRate: conversion.value, basis: metadata.basis, coverage: metadata.coverage,
    quantityStatus: "complete"
  });
}

function effortMinutes(activity, owner) {
  const rows = Array.isArray(owner?.forecast?.effort) ? owner.forecast.effort : [];
  const own = rows.filter((row) => row?.activityId === activity.id);
  const generic = own.find((row) => safeCount(row.minutes));
  if (generic) return generic.minutes;
  if (activity.type !== "talk") return null;

  const talkId = activity.talkId ?? own[0]?.talkId;
  const ledger = new Map((Array.isArray(owner?.effort) ? owner.effort : [])
    .filter((row) => row.talkId === talkId).map((row) => [row.deliveryId, row]));
  for (const row of own) ledger.set(row.deliveryId, row);

  const preparation = activity.prepared === true ? 0 : ledger.get(null)?.preparationMinutes;
  if (Array.isArray(activity.comparableDeliveries)) {
    const count = safeCount(activity.talkCount) ? activity.talkCount : 1;
    if (count < 1 || !safeCount(preparation)) return null;
    const legacyDeliveries = [...ledger.values()].filter((row) => row.deliveryId !== null && row.deliveryId !== undefined);
    const legacyMinutes = legacyDeliveries.length && legacyDeliveries.every((row) => safeCount(row.deliveryMinutes))
      ? [...new Set(legacyDeliveries.map((row) => row.deliveryMinutes))] : [];
    const legacyTravel = legacyDeliveries.length && legacyDeliveries.every((row) => safeCount(row.travelMinutes))
      ? [...new Set(legacyDeliveries.map((row) => row.travelMinutes))] : [];
    const deliveryMinutes = safeCount(activity.deliveryMinutes) ? activity.deliveryMinutes
      : legacyMinutes.length === 1 ? legacyMinutes[0] : null;
    const travelMinutes = activity.mode === "online" ? 0
      : safeCount(activity.travelMinutes) ? activity.travelMinutes : legacyTravel.length === 1 ? legacyTravel[0] : null;
    if (!safeCount(deliveryMinutes) || !safeCount(travelMinutes)) return null;
    return preparation + count * (deliveryMinutes + travelMinutes);
  }
  const deliveryIds = activity.deliveryIds ?? (activity.deliveryId ? [activity.deliveryId] :
    [...ledger.keys()].filter((id) => id !== null));
  if (!safeCount(preparation) || deliveryIds.length === 0) return null;

  let total = preparation;
  for (const id of deliveryIds) {
    const row = ledger.get(id);
    const travel = (activity.mode ?? row?.mode) === "online" ? 0 : row?.travelMinutes;
    if (!safeCount(row?.deliveryMinutes) || !safeCount(travel)) return null;
    total += row.deliveryMinutes + travel;
  }
  return total;
}

function comparableStatus(status) {
  return status === "complete" || status === "estimated";
}

/*
 * A forecast result is the value that a single action contributes to one
 * comparison.  Keep its identity independent of the display order.  This is
 * intentionally derived from the query and the selected measurement rather
 * than from an array position: the same result can therefore be reused by
 * Forecast, Comparison and both orderings without copying or re-solving it.
 */
function resultSubject(activity, selected) {
  const explicit = selected?.subject ?? selected?.definition?.subject ?? selected?.evidence?.subject;
  if (nonEmptyString(explicit, 240)) return explicit;
  if (activity.type === "talk") {
    if (Array.isArray(activity.comparableDeliveries)) return "attendance-planned-total";
    if (Array.isArray(selected?.evidence?.selected)) return "attendance-fixed-total";
    if (Array.isArray(selected?.evidence?.comparable)) return "attendance-per-comparable-session";
    if (Array.isArray(selected?.evidence?.samples)) return "attendance-per-comparable-session";
    return "attendance";
  }
  // If both the consumption and deduplicated-person outcomes use the people
  // unit, the subject keeps their definitions distinct instead of producing
  // duplicate result IDs.
  return selected?.unit === "people" ? "exposure-people" : undefined;
}

function resultDefinition(activity, request, selected) {
  const destination = request.metric === "growth" ? request.destination : null;
  const scenario = request.articleBasis ?? "strict";
  const subject = request.subject ?? (request.metric === "reach" ? resultSubject(activity, selected) : undefined);
  const definition = {
    metric: request.metric,
    unit: selected?.unit ?? null,
    destination,
    horizon: request.horizon,
    scenario,
    ...(subject ? { subject } : {})
  };
  const identity = [
    "forecast", activity.id, request.horizon, request.language, request.metric,
    destination ?? "", selected?.unit ?? "", scenario,
  ];
  if (subject) identity.push(subject);
  const resultId = identity.map((value) => String(value).replaceAll("/", "%2F")).join(":");
  return { resultId, definition };
}

function forecastResult(activity, request, selected) {
  const { resultId, definition } = resultDefinition(activity, request, selected);
  const value = safeNumber(selected?.value) ? selected.value : null;
  const status = selected?.status ?? "unknown";
  const effortHours = activity.effortHours;
  const perHour = value !== null && safeNumber(effortHours) && effortHours > 0
    ? value / effortHours : null;
  const basis = selected?.basis ?? selected?.evidence?.basis ??
    (status === "unknown" ? "unknown" : "owner-assumption");
  const coverage = selected?.coverage ??
    (value === null || status === "unknown" ? "unknown" : status === "partial" ? "partial" : "complete");
  const quantityStatus = selected?.quantityStatus ??
    (status === "unknown" || value === null ? "unknown" : status === "partial" ? "partial" : "complete");
  return {
    resultId,
    ...Object.fromEntries(["fraction", "contributions", "overlaps", "context", "reason", "eligiblePeople", "conversionRate"]
      .filter(key => selected?.[key] !== undefined).map(key => [key, selected[key]])),
    activityId: activity.id,
    metric: definition.metric,
    horizon: definition.horizon,
    language: request.language,
    scenario: definition.scenario,
    destination: definition.destination,
    definition,
    value,
    status,
    quantityStatus,
    coverage,
    unit: definition.unit,
    basis,
    effortHours: effortHours ?? null,
    perHour,
  };
}

/**
 * Calculate detail, graph branches, growth, effort, and comparison ranking
 * from one owner document and one already assembled baseline map.
 */
function calculateForecast({ query, activities = [], owner = {}, baselines = new Map(), observedAssumptions = [] } = {}) {
  const request = validateQuery(query);
  if (!Array.isArray(activities)) fail("FORECAST_ACTIVITIES_INVALID");
  if (!Array.isArray(observedAssumptions)) fail("FORECAST_OBSERVED_ASSUMPTIONS_INVALID");
  const activityIds = new Set(activities.map((activity) => activity?.id).filter(stableActivityId));
  const observedKeys = new Set();
  for (const observed of observedAssumptions) validateAssumption(observed, activityIds, observedKeys, { allowObserved: true });
  const visible = activities.filter((activity) => isObject(activity) &&
    (!request.surface || activity.surface === request.surface) &&
    (request.language === "all" || activity.language === request.language) &&
    (!request.activityId || activity.id === request.activityId));
  const resultActivities = visible.map((activity) => {
    const baseline = baselineFor(activity.id, request.horizon, owner, baselines);
    const rows = assumptionsFor(owner, activity.id, request.horizon, observedAssumptions);
    const improvement = activity.type === "tool-improvement" ? assumption(rows, "incremental-reach") : null;
    // A comparable baseline is per delivery. Scale the graph input once,
    // leaving the historical mean and fixed attendance totals intact.
    const futureTalk = activity.type === "talk" && Array.isArray(activity.comparableDeliveries);
    const root = futureTalk && safeNumber(baseline.value) && safeCount(activity.talkCount)
      ? { ...baseline, value: baseline.value * activity.talkCount }
      : activity.type === "tool-improvement" ? descriptor(
      safeNumber(improvement?.value) ? "estimated" : "unknown", improvement?.value,
      improvement?.unit ?? baseline.unit
    ) : baseline;
    const graph = graphForecast(activity, rows, root, baseline);
    const people = peopleForecast(rows, activity.surface);
    const growth = {};
    const destinations = new Set(rows.filter((row) => row.kind === "eligible-people" || row.kind === "conversion-rate" || row.kind === "traffic-rate")
      .map((row) => row.destination).filter(Boolean));
    for (const destination of destinations) growth[destination] = growthForecast(rows, destination);
    const effort = effortMinutes(activity, owner);
    const statuses = [...Object.values(growth), ...graph.edges].map((entry) => entry.status);
    const overallStatus = statuses.some((status) => !comparableStatus(status)) ? "partial" : root.status;
    const reach = valueStatus(graph.values.get(activity.surface), graph.statuses.get(activity.surface) ?? root.status, root.unit);
    reach.basis = root.basis ?? baseline.basis ?? baseline.evidence?.basis ?? (root.status === "unknown" ? "unknown" : "owner-assumption");
    reach.coverage = root.coverage ?? baseline.coverage ?? baseline.evidence?.coverage ??
      (safeNumber(reach.value) ? "complete" : "unknown");
    reach.quantityStatus = root.quantityStatus ?? baseline.quantityStatus ?? baseline.evidence?.quantityStatus ??
      (reach.status === "unknown" ? "unknown" : reach.status === "partial" ? "partial" : "complete");
    const calculated = {
      ...activity,
      baseline,
      forecast: {
        reach,
        newPeople: people,
        growth,
        edges: graph.edges,
        status: overallStatus
      },
      effortHours: effort === null ? null : effort / 60
    };
    // `newPeople` is the incremental outcome after applying the new-person
    // fraction.  Its `reached` member is the independently useful deduplicated
    // people total and must remain a canonical outcome in its own right,
    // alongside consumption such as views or attendances.
    const peopleReached = people.reached ?? descriptor("unknown", null, "people", {
      basis: people.basis ?? "unknown", coverage: people.coverage ?? "unknown", quantityStatus: "unknown"
    });
    const growthDestinations = new Set(Object.keys(calculated.forecast.growth));
    if (request.metric === "growth" && request.destination) growthDestinations.add(request.destination);
    // The candidate switches destinations locally. Missing eligibility or
    // conversion is an explicit unknown, including for actions with no edges.
    if (request.view === "comparison" || request.view === "forecast") {
      for (const destination of ["robot-runner", "donde-aprendo-aws", "simple-aws"]) {
        growthDestinations.add(destination);
        calculated.forecast.growth[destination] ??= descriptor("unknown", null,
          destination === "simple-aws" ? "signups" : "accounts");
      }
    }
    const outcomeRequests = [
      { ...request, metric: "reach", destination: undefined,
        subject: resultSubject(activity, root) },
      { ...request, metric: "reach", destination: undefined, outcomeUnit: "people", subject: "people-reach" },
      { ...request, metric: "new-people", destination: undefined },
      ...[...growthDestinations].map((destination) => ({ ...request, metric: "growth", destination }))
    ];
    const outcomeResults = outcomeRequests.map((outcomeQuery) => {
      const selected = outcomeQuery.metric === "new-people" ? calculated.forecast.newPeople
        : outcomeQuery.metric === "growth" ? calculated.forecast.growth[outcomeQuery.destination]
          : outcomeQuery.outcomeUnit === "people" ? peopleReached : calculated.forecast.reach;
      return forecastResult(calculated, outcomeQuery, selected ?? descriptor("unknown", null,
        outcomeQuery.metric === "growth" ? "signups" : outcomeQuery.metric === "new-people" ? "people" : calculated.baseline.unit));
    });
    calculated.forecast.results = outcomeResults;
    calculated.forecast.result = outcomeResults.find((item) => item.metric === request.metric &&
      item.destination === (request.metric === "growth" ? request.destination : null)) ?? outcomeResults[0];
    return calculated;
  });
  const ranking = rankForecast(resultActivities, request);
  return { activities: resultActivities, ranking, rankingRefs: rankingReferences(ranking) };
}

function resultDefinitionForRanking(result) {
  return result?.definition ?? {
    metric: result?.metric ?? null,
    unit: result?.unit ?? null,
    destination: result?.destination ?? null,
    horizon: result?.horizon ?? null,
    scenario: result?.scenario ?? null,
  };
}

/**
 * Rank one canonical result per action without solving or copying its value.
 * The caller supplies `perHour` for legacy rows; canonical rows keep the
 * server-provided efficiency exactly as calculated for their cut.
 */
function rankCanonicalResults(results, sort = "total") {
  if (!Array.isArray(results)) return [];
  const order = sort === "per-hour" ? "per-hour" : "total";
  const rows = results.map((result, index) => ({
    result,
    index,
    definition: resultDefinitionForRanking(result),
    status: result?.status ?? "unknown",
    quantityStatus: result?.quantityStatus ?? (comparableStatus(result?.status) ? "complete" : result?.status ?? "unknown"),
    value: safeNumber(result?.value) ? result.value : null,
    perHour: safeNumber(result?.perHour) ? result.perHour : null,
  }));
  const groups = new Map();
  for (const row of rows) {
    const key = JSON.stringify(row.definition);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  for (const group of groups.values()) {
    const rankable = group.filter((row) => comparableStatus(row.status) && row.quantityStatus === "complete" && row.value !== null &&
      (order === "total" || row.perHour !== null));
    rankable.sort((left, right) => {
      const leftValue = order === "per-hour" ? left.perHour : left.value;
      const rightValue = order === "per-hour" ? right.perHour : right.value;
      const leftId = left.result?.activityId ?? left.result?.id ?? "";
      const rightId = right.result?.activityId ?? right.result?.id ?? "";
      return rightValue - leftValue || leftId.localeCompare(rightId) || left.index - right.index;
    });
    rankable.forEach((row, index) => { row.rank = index + 1; });
  }
  return rows.sort((left, right) => JSON.stringify(left.definition).localeCompare(JSON.stringify(right.definition)) ||
    (left.rank ?? Number.POSITIVE_INFINITY) - (right.rank ?? Number.POSITIVE_INFINITY) ||
    (left.result?.activityId ?? left.result?.id ?? "").localeCompare(right.result?.activityId ?? right.result?.id ?? "") ||
    left.index - right.index);
}

function rankForecast(activities, request) {
  const rows = activities.map((activity) => {
    const selected = request.metric === "new-people" ? activity.forecast.newPeople
      : request.metric === "growth" ? activity.forecast.growth[request.destination] ?? descriptor("unknown", null, "signups")
        : activity.forecast.reach;
    const result = activity.forecast?.result;
    const matchesRequest = result?.metric === request.metric && result?.horizon === request.horizon &&
      result?.language === request.language && result?.scenario === (request.articleBasis ?? "strict") &&
      result?.destination === (request.metric === "growth" ? request.destination : null);
    const value = matchesRequest ? result.value : safeNumber(selected?.value) ? selected.value : null;
    const status = matchesRequest ? result.status : selected?.status ?? "unknown";
    const quantityStatus = matchesRequest ? result.quantityStatus ?? (comparableStatus(status) ? "complete" : status)
      : selected?.quantityStatus ?? (comparableStatus(status) ? "complete" : status);
    // A present canonical efficiency is authoritative. Legacy callers whose
    // result was created before effort was attached still receive the
    // historical derived value once before ranking.
    const effortHours = matchesRequest ? result.effortHours ?? activity.effortHours : activity.effortHours;
    const perHour = matchesRequest && safeNumber(result.perHour) ? result.perHour
      : value !== null && safeNumber(effortHours) && effortHours > 0 ? value / effortHours : null;
    const articleBasis = activity.baseline?.evidence?.articleBasis ?? activity.baseline?.evidence?.measured?.evidence?.articleBasis;
    const definition = matchesRequest ? result.definition : {
      metric: request.metric, unit: selected?.unit ?? null, destination: request.metric === "growth" ? request.destination : null,
      horizon: request.horizon, scenario: request.articleBasis ?? "strict"
    };
    const rankingResult = matchesRequest && result.effortHours == null && !safeNumber(result.perHour) ? {
      ...result, effortHours, perHour
    } : matchesRequest ? result : {
      id: activity.id, activityId: activity.id, resultId: null, value, status, quantityStatus,
      unit: definition.unit, effortHours, perHour, definition
    };
    return { activity, result, rankingResult, articleBasis };
  });
  const ranked = rankCanonicalResults(rows.map(({ rankingResult }) => rankingResult), request.sort);
  const sourceByResult = new Map(rows.map((row) => [row.rankingResult, row]));
  return ranked.map(({ result: rankingResult, rank }) => {
    const source = sourceByResult.get(rankingResult);
    const { activity, articleBasis } = source;
    return {
      id: activity.id, activityId: activity.id, resultId: rankingResult.resultId ?? null,
      value: rankingResult.value, status: rankingResult.status, quantityStatus: rankingResult.quantityStatus,
      unit: rankingResult.definition.unit, rank: rank ?? null, effortHours: rankingResult.effortHours ?? null,
      perHour: rankingResult.perHour ?? null, definition: rankingResult.definition,
      ...(rankingResult.basis ? { basis: rankingResult.basis } : {}),
      ...(articleBasis ? { articleBasis } : {})
    };
  });
}

/**
 * Build compact comparison references from the canonical result universe.
 * Results are grouped by their full definition, so views, people, attendance,
 * and destination growth never compete merely because their numbers happen to
 * be comparable.  Every result is returned, including unknown or partial
 * results with a null rank, allowing the client to keep useful explanations.
 */
function rankResults(results, sort = "total") {
  return rankCanonicalResults(results, sort).map(({ result, rank }) => ({
    activityId: result?.activityId,
    resultId: result?.resultId,
    rank: rank ?? null,
  }));
}

/*
 * Comparison uses references to the already calculated result.  `ranking`
 * remains the operative compatibility shape for the current client; this
 * compact projection is the stable candidate contract used by a new client
 * and prevents a second copy of value, status, effort, or efficiency in each
 * ordering.
 */
function rankingReferences(ranking) {
  return ranking.map((row) => ({
    activityId: row.activityId ?? row.id,
    resultId: row.resultId,
    rank: row.rank,
  }));
}

module.exports = {
  VIDEO_ACTIVITY_PREFIX,
  videoActivity,
  ACTIVITY_TYPES,
  ASSUMPTION_KINDS,
  ASSUMPTION_KEYS,
  ASSUMPTION_UNITS,
  EFFORT_KEYS,
  FORECAST_HORIZONS,
  FORECAST_LANGUAGES,
  MAX_FORECAST_ACTIVITIES,
  MAX_FORECAST_ASSUMPTIONS,
  MAX_FORECAST_EFFORT,
  calculateForecast,
  forecastActivities,
  forecastDocument,
  rankForecast,
  rankResults,
  rankingReferences,
  requestForecast,
  requestCandidateForecast,
  validateForecastInputs: forecastDocument,
  validateActivity,
  validateAssumption,
  validateEffort,
  validateQuery
};
