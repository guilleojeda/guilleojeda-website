import catalogDates from "./audience-catalog-public.cjs";
import forecast from "./audience-forecast.cjs";
import reach from "./audience-reach-selector.cjs";

const referenceKinds = ["talks", "deliveries", "recordings", "books", "courses", "activities", "assumptions", "effort"];
const maxConfigRecordBytes = 4500;
const ga4SelectionKeys = new Set(["propertyId", "hostname", "timeZone", "recordedSince", "backfillSince", "historyRecordedSince",
  "activationDate", "historical"]);
const audienceHistorySources = new Set(["donde-aprendo-aws", "robot-runner", "simple-aws", "cloudy-things", "aws-for-engineers"]);

export function validCatalogDate(value) {
  return value === null || value === undefined ||
    (typeof value === "string" && value.length <= 128 && catalogDates.preciseCatalogTimestamp(value) !== null);
}

function requireConfig(condition, message) {
  if (!condition) throw Object.assign(new Error(message), { code: "invalid_config" });
}

function checkBoundedObject(value, label) {
  requireConfig(value && typeof value === "object" && !Array.isArray(value), `${label} must be an object`);
  requireConfig(Buffer.byteLength(JSON.stringify(value)) <= maxConfigRecordBytes, `${label} exceeds the supported record size`);
}

function linked(value, allowed, label) {
  requireConfig(typeof value === "string" && allowed.has(value), `${label} refers to an unknown reference`);
}

function knownLinks(values, allowed, label) {
  requireConfig(Array.isArray(values) && values.length && new Set(values).size === values.length,
    `${label} must list distinct references`);
  for (const value of values) linked(value, allowed, label);
}

function nonnegative(value) {
  return (typeof value === "number" || typeof value === "string" && /^\d+(?:\.\d+)?$/u.test(value)) &&
    Number.isFinite(Number(value)) && Number(value) >= 0;
}

function activeRows(rows) {
  return rows.filter((row) => row?.active !== false).map(({ active, ...row }) => row);
}

function validDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function validateGa4Selection(value, label) {
  requireConfig(value && typeof value === "object" && !Array.isArray(value), `${label} must be an object`);
  requireConfig(Object.keys(value).every((key) => ga4SelectionKeys.has(key)), `${label} contains unsupported fields`);
  requireConfig(typeof value.propertyId === "string" && /^\d+$/u.test(value.propertyId), `${label}.propertyId is invalid`);
  requireConfig(typeof value.hostname === "string" && /^[A-Za-z0-9.-]+$/u.test(value.hostname), `${label}.hostname is invalid`);
  requireConfig(typeof value.timeZone === "string", `${label}.timeZone is required`);
  try { new Intl.DateTimeFormat("en-US", { timeZone: value.timeZone }); }
  catch { requireConfig(false, `${label}.timeZone is invalid`); }
  for (const key of ["recordedSince", "backfillSince", "historyRecordedSince", "activationDate"]) {
    if (value[key] !== undefined) requireConfig(validDate(value[key]), `${label}.${key} is invalid`);
  }
  if (value.historical !== undefined) {
    requireConfig(value.historical && typeof value.historical === "object" && !Array.isArray(value.historical) &&
      Object.keys(value.historical).length === 2 && validDate(value.historical.startDate) && validDate(value.historical.endDate) &&
      value.historical.startDate <= value.historical.endDate, `${label}.historical is invalid`);
  }
  return structuredClone(value);
}

function trustedGa4Selections(settings = {}) {
  const selectors = settings?.selectors && typeof settings.selectors === "object" ? settings.selectors : settings;
  const result = Object.create(null);
  if (selectors?.personalAnalytics !== undefined && selectors.personalAnalytics !== null) {
    result["personal-site"] = validateGa4Selection(selectors.personalAnalytics, "personalAnalytics");
  }
  const history = selectors?.audienceHistory;
  if (history !== undefined && history !== null) {
    requireConfig(history && typeof history === "object" && !Array.isArray(history), "audienceHistory must be an object");
    for (const [surface, selection] of Object.entries(history)) {
      requireConfig(audienceHistorySources.has(surface), `Unsupported audienceHistory source ${surface}`);
      requireConfig(selection && typeof selection === "object" && !Array.isArray(selection), `audienceHistory.${surface} is invalid`);
      if (selection.ga4 !== undefined && selection.ga4 !== null) {
        result[surface] = validateGa4Selection(selection.ga4, `audienceHistory.${surface}.ga4`);
      }
    }
  }
  // Older catalog artifacts, including the operational fixtures, store the
  // measurement selectors by surface directly rather than under audienceHistory.
  for (const [surface, selection] of Object.entries(selectors ?? {})) {
    if (selection?.ga4 === undefined || selection.ga4 === null || Object.hasOwn(result, surface)) continue;
    requireConfig(/^[a-z][a-z0-9-]{0,127}$/u.test(surface) && surface !== "constructor", "Invalid GA4 surface");
    result[surface] = validateGa4Selection(selection.ga4, `${surface}.ga4`);
  }
  return result;
}

function flattenedTalks(references) {
  const talks = new Map(activeRows(references.talks).map((talk) => [talk.id, talk]));
  return activeRows(references.deliveries).map((delivery) => {
    const source = delivery.delivery && typeof delivery.delivery === "object" ? delivery.delivery : {};
    const talk = talks.get(delivery.talkId);
    return {
      id: delivery.id,
      talkId: delivery.talkId,
      kind: delivery.kind,
      status: delivery.status,
      language: delivery.language,
      ...(talk?.title ? { title: talk.title } : {}),
      delivery: delivery.delivery && typeof delivery.delivery === "object" ? structuredClone(source) : null
    };
  });
}

function protectedConfiguration(references, sources = [], settings = {}) {
  const selectors = settings?.selectors && typeof settings.selectors === "object" ? settings.selectors : settings;
  const books = activeRows(references.books);
  const courses = activeRows(references.courses);
  const ga4Selections = trustedGa4Selections(settings);
  return {
    sources: structuredClone(sources),
    curated: { talks: flattenedTalks(references), ...(books.length ? { books } : {}), ...(courses.length ? { courses } : {}) },
    ...(selectors?.newsletter ? { newsletter: structuredClone(selectors.newsletter) } : {}),
    ...(selectors?.audienceHistory ? { audienceHistory: structuredClone(selectors.audienceHistory) } : {}),
    ga4Selections
  };
}

function forecastReferenceRows(references, generatedIds) {
  const activities = activeRows(references.activities).filter((row) =>
    typeof row.type === "string" && typeof row.surface === "string" && typeof row.language === "string");
  const configuredForecastIds = new Set(activities.map(({ id }) => id));
  const forecastFields = ["horizon", "source", "destination", "unit", "inputUnit", "outputUnit", "evidence", "basis"];
  const assumptions = activeRows(references.assumptions).filter((row) =>
    configuredForecastIds.has(row.activityId) || generatedIds.has(row.activityId) && forecastFields.some((key) => Object.hasOwn(row, key)));
  const effort = activeRows(references.effort).filter((row) => (configuredForecastIds.has(row.activityId) || generatedIds.has(row.activityId)) && (
    Object.hasOwn(row, "minutes") || Object.hasOwn(row, "talkId") || Object.hasOwn(row, "deliveryId") ||
    Object.hasOwn(row, "preparationMinutes") || Object.hasOwn(row, "deliveryMinutes") || Object.hasOwn(row, "travelMinutes")));
  return { activities, assumptions, effort };
}

function generatedActivityIds(configuration) {
  return new Set(forecast.forecastActivities({ forecast: { activities: [] } },
    { ...configuration, includeRetiredActivities: true }).map(({ id }) => id));
}

function validateForecastReferences(rows, configuration) {
  if (!rows.activities.length && !rows.assumptions.length && !rows.effort.length) return;
  try {
    forecast.validateForecastInputs({
      activities: rows.activities,
      assumptions: rows.assumptions.map(({ id, ...row }) => row),
      effort: rows.effort.map(({ id, ...row }) => row)
    }, { ...configuration, includeRetiredActivities: true });
  } catch (cause) {
    requireConfig(false, `Invalid forecast reference: ${cause?.code ?? cause?.message ?? "unknown error"}`);
  }
}

function validateForecastMembership(references, rows) {
  const talkIds = new Set(activeRows(references.talks).map(({ id }) => id));
  const deliveryTalks = new Map(activeRows(references.deliveries).map((delivery) => [delivery.id, delivery.talkId]));
  for (const activity of rows.activities) {
    if (activity.type !== "talk") continue;
    if (activity.talkId != null) linked(activity.talkId, talkIds, "activity.talkId");
    const deliveryIds = new Set([activity.deliveryId, ...(activity.deliveryIds ?? [])]);
    deliveryIds.delete(null);
    deliveryIds.delete(undefined);
    for (const deliveryId of deliveryIds) verifyOwner(deliveryId, activity.talkId, "activity");
  }
  for (const effort of activeRows(references.effort)) {
    if (effort.deliveryId != null && effort.talkId != null) verifyOwner(effort.deliveryId, effort.talkId, "effort");
  }

  function verifyOwner(deliveryId, talkId, family) {
    linked(deliveryId, deliveryTalks, `${family}.deliveryId`);
    requireConfig(talkId == null || deliveryTalks.get(deliveryId) === talkId, `${family} delivery belongs to a different talk`);
  }
}

export function validateCatalogReferences(references, { sources = [], settings = {} } = {}) {
  requireConfig(references && typeof references === "object" && !Array.isArray(references), "references must be an object");
  requireConfig(Object.keys(references).length === referenceKinds.length, "references must include every supported family");
  const indexed = {};
  for (const kind of referenceKinds) {
    const rows = references[kind];
    requireConfig(Array.isArray(rows), `${kind} must be an array`);
    indexed[kind] = new Set();
    for (const row of rows) {
      checkBoundedObject(row, kind);
      requireConfig(typeof row.id === "string" && row.id.trim() && row.id.length <= 250, `${kind} require a valid id`);
      requireConfig(!indexed[kind].has(row.id), `${kind} contain a duplicate id`);
      indexed[kind].add(row.id);
    }
  }
  for (const delivery of references.deliveries) {
    linked(delivery.talkId, indexed.talks, "delivery.talkId");
    const { earliest, latest } = delivery.delivery ?? delivery;
    requireConfig(validCatalogDate(earliest) && validCatalogDate(latest) && !(earliest && latest && earliest > latest),
      "delivery contains invalid date coverage");
  }
  const activeActivities = new Map(activeRows(references.activities).map((activity) => [activity.id, activity]));
  for (const recording of references.recordings) {
    const independentVideo = Array.isArray(recording.talkIds) && recording.talkIds.length === 0 &&
      Array.isArray(recording.deliveryIds) && recording.deliveryIds.length === 0;
    if (independentVideo) {
      const videoId = recording.videoId;
      const activity = typeof videoId === "string"
        ? activeActivities.get(forecast.VIDEO_ACTIVITY_PREFIX + videoId)
        : undefined;
      requireConfig(typeof videoId === "string" && reach.YOUTUBE_ID_PATTERN.test(videoId) && recording.id === videoId &&
        activity?.id === forecast.VIDEO_ACTIVITY_PREFIX + videoId && activity.type === "custom" && activity.surface === "youtube" &&
        reach.validVideoTitle(activity.title) && reach.RECORDING_LANGUAGES.has(activity.language) &&
        activity.language === recording.language,
      "An independent recording requires its active generated YouTube activity");
      continue;
    }
    knownLinks(recording.deliveryIds, indexed.deliveries, "recording.deliveryIds");
    if (recording.talkIds !== undefined) knownLinks(recording.talkIds, indexed.talks, "recording.talkIds");
  }
  const configuration = protectedConfiguration(references, sources, settings);
  const generatedIds = generatedActivityIds(configuration);
  const activityIds = new Set([...indexed.activities, ...generatedIds]);
  for (const assumption of references.assumptions) {
    linked(assumption.activityId, activityIds, "assumption.activityId");
    const value = Object.hasOwn(assumption, "value") ? assumption.value : assumption.rate;
    requireConfig(value === null || nonnegative(value), "assumption requires a valid value");
  }
  for (const effort of references.effort) {
    if (effort.activityId !== undefined && effort.activityId !== null) linked(effort.activityId, activityIds, "effort.activityId");
    if (effort.talkId !== undefined && effort.talkId !== null) linked(effort.talkId, indexed.talks, "effort.talkId");
    if (effort.deliveryId !== undefined && effort.deliveryId !== null) linked(effort.deliveryId, indexed.deliveries, "effort.deliveryId");
    requireConfig(effort.activityId || effort.talkId || effort.deliveryId, "effort requires a target");
    const hasForecastTalkComponents = Object.hasOwn(effort, "talkId") || Object.hasOwn(effort, "deliveryId") ||
      Object.hasOwn(effort, "preparationMinutes") || Object.hasOwn(effort, "deliveryMinutes") || Object.hasOwn(effort, "travelMinutes");
    if (hasForecastTalkComponents) {
      for (const key of ["preparationMinutes", "deliveryMinutes", "travelMinutes"]) {
        requireConfig(effort[key] === null || effort[key] === undefined || nonnegative(effort[key]),
          "effort requires valid duration components");
      }
    } else requireConfig(nonnegative(effort.minutes ?? effort.hours), "effort requires a valid duration");
  }
  const rows = forecastReferenceRows(references, generatedIds);
  validateForecastReferences(rows, configuration);
  validateForecastMembership(references, rows);
  return { configuration, rows };
}

function withoutId(row) {
  const { id, active, ...value } = row;
  return value;
}

/**
 * Adapt the SQL catalog's normalized reference families to the owner and
 * configuration shapes consumed by the existing forecast engine.  SQL keeps
 * a stable reference id on every row; the owner document intentionally omits
 * that storage key and receives the same rows in their configured order.
 */
export function forecastInputsFromCatalog(references, sources = [], settings = {}) {
  const { configuration, rows } = validateCatalogReferences(references, { sources, settings });
  const legacyTalkComponents = activeRows(references.effort).filter((row) => row.activityId === undefined && row.talkId !== undefined).map((row) => {
    const { active, activityId, mode, ...legacy } = row;
    return legacy;
  });
  return {
    owner: {
      forecast: {
        activities: rows.activities.map(({ active, ...row }) => row),
        assumptions: rows.assumptions.map(withoutId),
        effort: rows.effort.map(withoutId)
      },
      effort: legacyTalkComponents
    },
    configuration
  };
}
