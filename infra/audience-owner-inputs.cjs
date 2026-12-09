/*
 * Private, owner-maintained audience inputs.
 *
 * This module deliberately has no AWS or provider dependencies.  The API and
 * collector can therefore validate the same closed document and derive the
 * same safe catalog without introducing a query-time provider path.
 */

const OWNER_SCHEMA_VERSION = 1;
const OWNER_INPUTS_KEY = "audience/v1/inputs.json";
const BUILDER_VIEWS_START_DATE = "2026-01-06";
const MAX_OWNER_INPUTS_BYTES = 1024 * 1024;
const MAX_OBSERVATIONS = 500;
const MAX_EFFORT_ROWS = 500;
const SHA256 = /^[a-f0-9]{64}$/;
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const METRICS = new Set(["builder-article-views", "talk-attendance", "recording-views"]);
const COVERAGE = new Set(["complete", "partial"]);
const SPEAKING_KINDS = new Set(["talk", "workshop", "training", "panel", "session"]);

function isObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function fail(code = "OWNER_INPUTS_INVALID") {
  const error = new Error(code);
  error.code = code;
  throw error;
}

function exactKeys(value, expected) {
  if (!isObject(value)) return false;
  const actual = Object.keys(value).sort();
  const required = expected.slice().sort();
  return actual.length === required.length && actual.every((key, index) => key === required[index]);
}

function nonEmptyString(value) {
  return typeof value === "string" && value.length > 0 && value.length <= 512;
}

function canonicalTimestamp(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}

function canonicalDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function safeCount(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function validateNow(now) {
  const timestamp = now instanceof Date ? now.getTime()
    : typeof now === "number" ? now : typeof now === "string" ? Date.parse(now) : NaN;
  if (!Number.isFinite(timestamp)) fail("OWNER_INPUTS_CLOCK_INVALID");
  return timestamp;
}

function catalogConfiguration(configuration) {
  if (!isObject(configuration)) return { talks: [], recordings: [] };
  const talks = isObject(configuration.curated) && Array.isArray(configuration.curated.talks)
    ? configuration.curated.talks : [];
  const recordings = isObject(configuration.audienceReach) && Array.isArray(configuration.audienceReach.recordings)
    ? configuration.audienceReach.recordings : [];
  return { talks, recordings };
}

function ownerTargets(configuration) {
  const { talks, recordings } = catalogConfiguration(configuration);
  const deliveries = new Map(talks.filter((talk) => isObject(talk) && nonEmptyString(talk.id))
    .map((talk) => [talk.id, talk]));
  return {
    deliveries,
    talkIds: new Set([...deliveries.keys()].map((id) => id.split("/")[0])),
    videoIds: new Set(recordings.filter(isObject).map(({ videoId }) => videoId)),
    allowHistorical: configuration?.allowHistorical === true
  };
}

const editorialDateFormat = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "America/Argentina/Cordoba", year: "numeric", month: "2-digit", day: "2-digit"
});

function isAttendanceDelivery(talk) {
  return talk?.status === "delivered" && SPEAKING_KINDS.has(talk.kind);
}

function attendanceDeliveryCompatible(talk, observedAt) {
  if (!isAttendanceDelivery(talk)) return false;
  return !talk.delivery || (canonicalDate(talk.delivery.latest) &&
    editorialDateFormat.format(new Date(observedAt)) >= talk.delivery.latest);
}

function validateViews(value) {
  if (!exactKeys(value, ["en", "es"]) || !safeCount(value.en) || !safeCount(value.es) ||
      !Number.isSafeInteger(value.en + value.es)) fail("BUILDER_VIEWS_INVALID");
  return value;
}

function validateObservation(observation, nowTimestamp, targets, ids, naturalKeys) {
  if (!isObject(observation) || !nonEmptyString(observation.id) || ids.has(observation.id) ||
      typeof observation.metric !== "string" || !METRICS.has(observation.metric)) fail("OBSERVATION_INVALID");
  ids.add(observation.id);
  if (observation.metric === "builder-article-views") {
    if (!exactKeys(observation, ["id", "metric", "sourceId", "scopeId", "observedAt", "startDate", "views", "provenance"]) ||
        observation.sourceId !== "builder-center" || !SHA256.test(observation.scopeId) ||
        !canonicalTimestamp(observation.observedAt) || Date.parse(observation.observedAt) > nowTimestamp ||
        !canonicalDate(observation.startDate) || observation.observedAt.slice(0, 10) < observation.startDate ||
        !validateViews(observation.views) || observation.provenance !== "manual") {
      fail("BUILDER_OBSERVATION_INVALID");
    }
    const natural = `${observation.metric}/${observation.sourceId}/${observation.scopeId}/${observation.startDate}/${observation.observedAt}`;
    if (naturalKeys.has(natural)) fail("OBSERVATION_DUPLICATE");
    naturalKeys.add(natural);
    return;
  }
  if (observation.metric === "talk-attendance") {
    if (!exactKeys(observation, ["id", "metric", "deliveryIds", "count", "observedAt", "source", "evidence", "coverage"]) ||
        !Array.isArray(observation.deliveryIds) || observation.deliveryIds.length === 0 ||
        observation.deliveryIds.some((id, index) => !nonEmptyString(id) || observation.deliveryIds.indexOf(id) !== index) ||
        !safeCount(observation.count) || !canonicalTimestamp(observation.observedAt) ||
        Date.parse(observation.observedAt) > nowTimestamp || !nonEmptyString(observation.source) ||
        !nonEmptyString(observation.evidence) || !COVERAGE.has(observation.coverage)) fail("ATTENDANCE_OBSERVATION_INVALID");
    if (!targets.allowHistorical && observation.deliveryIds.some((id) =>
      !attendanceDeliveryCompatible(targets.deliveries.get(id), observation.observedAt))) {
      fail("ATTENDANCE_DELIVERY_INELIGIBLE");
    }
    const natural = `${observation.metric}/${observation.deliveryIds.slice().sort().join(",")}`;
    if (naturalKeys.has(natural)) fail("OBSERVATION_DUPLICATE");
    naturalKeys.add(natural);
    return;
  }
  if (!exactKeys(observation, ["id", "metric", "videoId", "views", "observedAt", "source", "evidence"]) ||
      !VIDEO_ID.test(observation.videoId) || !safeCount(observation.views) ||
      !canonicalTimestamp(observation.observedAt) || Date.parse(observation.observedAt) > nowTimestamp ||
      !nonEmptyString(observation.source) || !nonEmptyString(observation.evidence)) fail("RECORDING_OBSERVATION_INVALID");
  if (!targets.allowHistorical && !targets.videoIds.has(observation.videoId)) fail("RECORDING_UNKNOWN");
  const natural = `${observation.metric}/${observation.videoId}`;
  if (naturalKeys.has(natural)) fail("OBSERVATION_DUPLICATE");
  naturalKeys.add(natural);
}

function validateSelection(value, observations) {
  if (!exactKeys(value, ["builderArticleViews", "talkAttendance", "recordingViews"]) ||
      !(value.builderArticleViews === null || nonEmptyString(value.builderArticleViews)) ||
      !Array.isArray(value.talkAttendance) || !Array.isArray(value.recordingViews) ||
      value.talkAttendance.some((id, index) => !nonEmptyString(id) || value.talkAttendance.indexOf(id) !== index) ||
      value.recordingViews.some((id, index) => !nonEmptyString(id) || value.recordingViews.indexOf(id) !== index)) {
    fail("PUBLIC_SELECTION_INVALID");
  }
  const byId = new Map(observations.map((observation) => [observation.id, observation]));
  if (value.builderArticleViews !== null && byId.get(value.builderArticleViews)?.metric !== "builder-article-views") {
    fail("PUBLIC_SELECTION_INVALID");
  }
  for (const id of value.talkAttendance) if (byId.get(id)?.metric !== "talk-attendance") fail("PUBLIC_SELECTION_INVALID");
  for (const id of value.recordingViews) if (byId.get(id)?.metric !== "recording-views") fail("PUBLIC_SELECTION_INVALID");
}

function validateEffortRow(row, targets, ids) {
  if (!isObject(row) || !exactKeys(row, ["id", "talkId", "deliveryId", "preparationMinutes", "deliveryMinutes", "travelMinutes"]) ||
      !nonEmptyString(row.id) || ids.has(row.id) || !nonEmptyString(row.talkId) ||
      !(row.deliveryId === null || nonEmptyString(row.deliveryId))) fail("EFFORT_INVALID");
  ids.add(row.id);
  if (!targets.allowHistorical && !targets.talkIds.has(row.talkId)) fail("EFFORT_TALK_UNKNOWN");
  const minutes = [row.preparationMinutes, row.deliveryMinutes, row.travelMinutes];
  if (minutes.some((value) => value !== null && !safeCount(value))) fail("EFFORT_INVALID");
  if (row.deliveryId === null) {
    if (row.preparationMinutes === null || row.deliveryMinutes !== null || row.travelMinutes !== null) fail("EFFORT_INVALID");
    return;
  }
  if (row.preparationMinutes !== null || row.deliveryMinutes === null || row.travelMinutes === null) fail("EFFORT_INVALID");
  if (targets.allowHistorical) return;
  const talk = targets.deliveries.get(row.deliveryId);
  if (!talk || talk.id.split("/")[0] !== row.talkId) fail("EFFORT_DELIVERY_TALK_MISMATCH");
  if (talk.delivery?.mode === "online" && row.travelMinutes !== 0) fail("EFFORT_ONLINE_TRAVEL_INVALID");
}

function validateOwnerInputs(value, configuration = {}, now = new Date()) {
  const nowTimestamp = validateNow(now);
  if (!isObject(value) || !exactKeys(value, ["schemaVersion", "observations", "publicSelection", "effort"]) ||
      value.schemaVersion !== OWNER_SCHEMA_VERSION || !Array.isArray(value.observations) ||
      value.observations.length > MAX_OBSERVATIONS || !Array.isArray(value.effort) || value.effort.length > MAX_EFFORT_ROWS) {
    fail();
  }
  const observationIds = new Set();
  const observationNaturalKeys = new Set();
  const targets = ownerTargets(configuration);
  for (const observation of value.observations) {
    validateObservation(observation, nowTimestamp, targets, observationIds, observationNaturalKeys);
  }
  validateSelection(value.publicSelection, value.observations);
  const effortIds = new Set();
  const effortNaturalKeys = new Set();
  for (const row of value.effort) {
    validateEffortRow(row, targets, effortIds);
    const natural = `${row.talkId}/${row.deliveryId ?? "preparation"}`;
    if (effortNaturalKeys.has(natural)) fail("EFFORT_DUPLICATE");
    effortNaturalKeys.add(natural);
  }
  return value;
}

function ownerCatalog(configuration) {
  const { talks, recordings } = catalogConfiguration(configuration);
  return {
    talks: talks.filter(isObject).map((talk) => {
      const result = { id: talk.id, kind: talk.kind, status: talk.status, language: talk.language };
      if (isObject(talk.delivery)) {
        const delivery = {};
        for (const key of ["id", "deliveryId", "occurrenceId", "earliest", "latest", "mode"]) {
          if (talk.delivery[key] !== undefined) delivery[key] = talk.delivery[key];
        }
        result.delivery = delivery;
      }
      return result;
    }),
    recordings: recordings.filter(isObject).map((recording) => ({
      videoId: recording.videoId,
      talkIds: Array.isArray(recording.talkIds) ? recording.talkIds.slice() : [],
      language: recording.language,
      scope: recording.scope
    }))
  };
}

function stableSerialize(value) {
  if (Array.isArray(value)) return `[${value.map(stableSerialize).join(",")}]`;
  if (!value || typeof value !== "object") return JSON.stringify(value);
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableSerialize(value[key])}`).join(",")}}`;
}

function sameOwnerInputs(left, right) {
  return stableSerialize(left) === stableSerialize(right);
}

function descriptor(status, value, metadata = {}) {
  return { status, ...(status === "read" ? { value } : {}), ...metadata };
}

module.exports = {
  BUILDER_VIEWS_START_DATE,
  MAX_OWNER_INPUTS_BYTES,
  OWNER_INPUTS_KEY,
  OWNER_SCHEMA_VERSION,
  attendanceDeliveryCompatible,
  isAttendanceDelivery,
  ownerCatalog,
  sameOwnerInputs,
  stableSerialize,
  validateOwnerInputs,
  descriptor
};
