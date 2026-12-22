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
const {
  VIDEO_ACTIVITY_PREFIX,
  forecastActivities,
  forecastDocument
} = require("./audience-forecast.cjs");
const METRICS = new Set(["builder-article-views", "talk-attendance", "recording-views", "content-performance"]);
const COVERAGE = new Set(["complete", "partial"]);
const SPEAKING_KINDS = new Set(["talk", "workshop", "training", "panel", "session"]);
const CONTENT_LANGUAGES = new Set(["en", "es", "unassigned"]);
const CONTENT_MEASURES = new Set([
  "article-views", "post-impressions", "members-reached", "clicks", "followers", "sales", "learners"
]);
const ARTICLE_SOURCES = new Set([
  "caylent", "builder-center", "simple-aws", "cloudy-things", "donde-aprendo-aws",
  "aws-for-engineers", "dev-community", "linkedin-articles", "spainclouds", "hackernoon"
]);
const CONTENT_SOURCE_MEASURES = new Map([
  ["books", new Set(["sales"])],
  ["course", new Set(["learners"])],
  ["linkedin-articles", new Set(["article-views", "post-impressions", "members-reached", "clicks", "followers"])],
  ...["caylent", "builder-center", "simple-aws", "cloudy-things", "donde-aprendo-aws",
    "aws-for-engineers", "dev-community", "spainclouds", "hackernoon"].map((id) => [id, new Set(["article-views"])])
]);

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

// Intl formatters allocate native ICU data. Reuse one per zone across
// observations and reporting windows, bounded for warm Lambda processes.
const dateFormats = new Map();
function dateFormat(timeZone) {
  if (typeof timeZone !== "string" || !timeZone) return null;
  if (dateFormats.has(timeZone)) return dateFormats.get(timeZone);
  try {
    const format = new Intl.DateTimeFormat("sv-SE", {
      timeZone, year: "numeric", month: "2-digit", day: "2-digit"
    });
    if (/^[+-]/.test(format.resolvedOptions().timeZone)) return null;
    if (dateFormats.size >= 32) dateFormats.delete(dateFormats.keys().next().value);
    dateFormats.set(timeZone, format);
    return format;
  } catch {
    return null;
  }
}

function canonicalTimeZone(value) {
  return dateFormat(value)?.resolvedOptions().timeZone ?? null;
}

function validTimeZone(value) {
  return dateFormat(value) !== null;
}

function calendarDateInTimeZone(value, timeZone) {
  const format = dateFormat(timeZone);
  if (!format) throw new RangeError("Invalid time zone");
  return format.format(new Date(value)).padStart(10, "0");
}

function contentNaturalKey(observation, suppliedTimeZone) {
  const timeZone = suppliedTimeZone ?? canonicalTimeZone(observation.timeZone) ?? observation.timeZone;
  const snapshotInstant = observation.startDate === null && observation.endDate === null
    ? observation.observedAt : null;
  return JSON.stringify([observation.metric, observation.sourceId, observation.contentId, observation.measure,
    observation.language, observation.startDate, observation.endDate, timeZone, observation.source, snapshotInstant]);
}

function contentObservationCalendarDate(observation) {
  if (!isObject(observation) || !validTimeZone(observation.timeZone) ||
      !canonicalTimestamp(observation.observedAt)) return null;
  return calendarDateInTimeZone(observation.observedAt, observation.timeZone);
}

function contentObservationDateCompatible(observation) {
  if (!isObject(observation)) return false;
  const observedDate = contentObservationCalendarDate(observation);
  if (observedDate === null) return false;
  if (observation.endDate === null) return true;
  return canonicalDate(observation.endDate) && observedDate >= observation.endDate;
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
  const articlePublications = Array.isArray(configuration?.articleInventory?.publications)
    ? configuration.articleInventory.publications.filter((publication) => isObject(publication) &&
      nonEmptyString(publication.sourceId) && nonEmptyString(publication.url) && CONTENT_LANGUAGES.has(publication.language))
    : [];
  const exclusions = new Set(Array.isArray(configuration?.articleInventory?.exclusions)
    ? configuration.articleInventory.exclusions.filter((item) => isObject(item) && nonEmptyString(item.sourceId) &&
      nonEmptyString(item.url)).map((item) => `${item.sourceId}/${item.url}`)
    : []);
  const books = Array.isArray(configuration?.curated?.books) ? configuration.curated.books : [];
  const courses = Array.isArray(configuration?.curated?.courses) ? configuration.curated.courses
    : isObject(configuration?.curated?.course) ? [configuration.curated.course] : [];
  const previousObservations = Array.isArray(configuration?.previousObservations)
    ? configuration.previousObservations : [];
  const previousContentRowsByNaturalKey = new Map();
  for (const row of previousObservations) {
    if (row?.metric !== "content-performance") continue;
    const key = contentNaturalKey(row);
    const rows = previousContentRowsByNaturalKey.get(key) ?? [];
    rows.push(row);
    previousContentRowsByNaturalKey.set(key, rows);
  }
  return {
    deliveries,
    talkIds: new Set([...deliveries.keys()].map((id) => id.split("/")[0])),
    videoIds: new Set(recordings.filter(isObject).map(({ videoId }) => videoId)),
    articlePublications,
    exclusions,
    bookIds: new Set(books.filter((book) => isObject(book) && book.status === "published" && nonEmptyString(book.id))
      .map(({ id }) => id)),
    courseIds: new Set(courses.filter((course) => isObject(course) && ["published", "historical"].includes(course.status) && nonEmptyString(course.id))
      .map(({ id }) => id)),
    historicalArticleRows: new Map((configuration?.previousObservations ?? [])
      .filter((row) => row?.metric === "content-performance" && row.measure === "article-views")
      .map((row) => [row.id, row])),
    legacyContentRows: new Map((configuration?.previousObservations ?? [])
      .filter((row) => row?.metric === "content-performance" &&
        (row.endDate === null || typeof row.observedAt === "string" && row.observedAt.slice(0, 10) >= row.endDate))
      .map((row) => [row.id, row])),
    previousContentRowsByNaturalKey,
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

function contentMeasureAllowed(sourceId, measure) {
  return CONTENT_MEASURES.has(measure) && CONTENT_SOURCE_MEASURES.get(sourceId)?.has(measure) === true;
}

function contentArticleMatches(targets, observation, { activeOnly = false } = {}) {
  if (targets.allowHistorical && ARTICLE_SOURCES.has(observation.sourceId) && /^https?:\/\/[^\s]+$/.test(observation.contentId)) {
    return true;
  }
  if (!activeOnly && sameOwnerInputs(targets.historicalArticleRows.get(observation.id), observation)) return true;
  return targets.articlePublications.some((publication) => publication.sourceId === observation.sourceId &&
    publication.url === observation.contentId && publication.language === observation.language &&
    !((targets.exclusions ?? new Set()).has(`${publication.sourceId}/${publication.url}`)));
}

function contentIdentityAllowed(targets, observation) {
  if (observation.measure === "article-views") {
    return ARTICLE_SOURCES.has(observation.sourceId) && contentArticleMatches(targets, observation);
  }
  if (observation.sourceId === "books" && observation.measure === "sales") return targets.allowHistorical || targets.bookIds.has(observation.contentId);
  if (observation.sourceId === "course" && observation.measure === "learners") return targets.allowHistorical || targets.courseIds.has(observation.contentId);
  if (observation.sourceId !== "linkedin-articles") return false;
  if (observation.measure === "followers") return /^profile:linkedin:[A-Za-z0-9._:-]{1,480}$/.test(observation.contentId);
  return /^(?:urn:li:(?:share|activity):|linkedin-post:)[A-Za-z0-9._:-]{1,480}$/.test(observation.contentId);
}

function validateContentPerformance(observation, nowTimestamp, targets, contentNaturalRows) {
  const hasStart = observation.startDate !== null;
  const hasEnd = observation.endDate !== null;
  const hasInterval = hasStart || hasEnd;
  const previousLegacyRow = targets.legacyContentRows.get(observation.id);
  const legacyDateCompatible = previousLegacyRow !== undefined && sameOwnerInputs(previousLegacyRow, observation) ||
    (targets.allowHistorical && (!hasEnd || typeof observation.observedAt === "string" && observation.observedAt.slice(0, 10) >= observation.endDate));
  if (!exactKeys(observation, ["id", "metric", "sourceId", "contentId", "measure", "language", "value",
    "startDate", "endDate", "timeZone", "observedAt", "source", "evidence", "coverage"]) ||
      !nonEmptyString(observation.sourceId) || !nonEmptyString(observation.contentId) ||
      !CONTENT_LANGUAGES.has(observation.language) || !contentMeasureAllowed(observation.sourceId, observation.measure) ||
      !contentIdentityAllowed(targets, observation) || !safeCount(observation.value) ||
      (hasInterval && (!hasStart || !hasEnd || !canonicalDate(observation.startDate) || !canonicalDate(observation.endDate) ||
        observation.startDate > observation.endDate)) || (!hasInterval && (hasStart || hasEnd)) ||
      !validTimeZone(observation.timeZone) ||
      !canonicalTimestamp(observation.observedAt) || Date.parse(observation.observedAt) > nowTimestamp ||
      (hasEnd && !legacyDateCompatible && !contentObservationDateCompatible(observation)) ||
      !nonEmptyString(observation.source) ||
      !nonEmptyString(observation.evidence) || !COVERAGE.has(observation.coverage)) {
    fail("CONTENT_PERFORMANCE_INVALID");
  }
  const natural = contentNaturalKey(observation);
  const priorRows = contentNaturalRows.get(natural) ?? [];
  if (priorRows.some((prior) => contentNaturalKey(prior, prior.timeZone) ===
      contentNaturalKey(observation, observation.timeZone))) {
    fail("OBSERVATION_DUPLICATE");
  }
  if (priorRows.length > 0) {
    const previousRows = targets.previousContentRowsByNaturalKey.get(natural) ?? [];
    const unchangedCollision = !targets.allowHistorical && previousRows.length > 1 &&
      previousRows.some((prior) => sameOwnerInputs(prior, observation)) &&
      priorRows.every((prior) => previousRows.some((candidate) => sameOwnerInputs(candidate, prior)));
    if (!targets.allowHistorical && !unchangedCollision) fail("OBSERVATION_DUPLICATE");
  }
  contentNaturalRows.set(natural, priorRows.concat(observation));
}

function validateObservation(observation, nowTimestamp, targets, ids, naturalKeys, contentNaturalRows) {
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
  if (observation.metric === "content-performance") {
    validateContentPerformance(observation, nowTimestamp, targets, contentNaturalRows);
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

function validateSelection(value, observations, targets) {
  const hasContentSelection = isObject(value) && Object.hasOwn(value, "contentPerformance");
  if ((!exactKeys(value, ["builderArticleViews", "talkAttendance", "recordingViews"]) &&
       !(hasContentSelection && exactKeys(value, ["builderArticleViews", "talkAttendance", "recordingViews", "contentPerformance"]))) ||
      !(value.builderArticleViews === null || nonEmptyString(value.builderArticleViews)) ||
      !Array.isArray(value.talkAttendance) || !Array.isArray(value.recordingViews) ||
      value.talkAttendance.some((id, index) => !nonEmptyString(id) || value.talkAttendance.indexOf(id) !== index) ||
      value.recordingViews.some((id, index) => !nonEmptyString(id) || value.recordingViews.indexOf(id) !== index) ||
      (hasContentSelection && (!Array.isArray(value.contentPerformance) || value.contentPerformance.some((id, index) =>
        !nonEmptyString(id) || value.contentPerformance.indexOf(id) !== index)))) {
    fail("PUBLIC_SELECTION_INVALID");
  }
  const byId = new Map(observations.map((observation) => [observation.id, observation]));
  if (value.builderArticleViews !== null && byId.get(value.builderArticleViews)?.metric !== "builder-article-views") {
    fail("PUBLIC_SELECTION_INVALID");
  }
  for (const id of value.talkAttendance) if (byId.get(id)?.metric !== "talk-attendance") fail("PUBLIC_SELECTION_INVALID");
  for (const id of value.recordingViews) if (byId.get(id)?.metric !== "recording-views") fail("PUBLIC_SELECTION_INVALID");
  for (const id of hasContentSelection ? value.contentPerformance : []) {
    const row = byId.get(id);
    if (row?.metric !== "content-performance" || row.measure !== "article-views" ||
        row.sourceId === "builder-center" || row.startDate === null || row.endDate === null ||
        !contentArticleMatches(targets, row, { activeOnly: true })) fail("PUBLIC_SELECTION_INVALID");
  }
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
  const hasForecast = isObject(value) && Object.hasOwn(value, "forecast");
  if (!isObject(value) ||
      (!exactKeys(value, ["schemaVersion", "observations", "publicSelection", "effort"]) &&
       !(hasForecast && exactKeys(value, ["schemaVersion", "observations", "publicSelection", "effort", "forecast"]))) ||
      value.schemaVersion !== OWNER_SCHEMA_VERSION || !Array.isArray(value.observations) ||
      value.observations.length > MAX_OBSERVATIONS || !Array.isArray(value.effort) || value.effort.length > MAX_EFFORT_ROWS) {
    fail();
  }
  const observationIds = new Set();
  const observationNaturalKeys = new Set();
  const contentNaturalRows = new Map();
  const targets = ownerTargets(configuration);
  for (const observation of value.observations) {
    validateObservation(observation, nowTimestamp, targets, observationIds, observationNaturalKeys, contentNaturalRows);
  }
  validateSelection(value.publicSelection, value.observations, targets);
  const effortIds = new Set();
  const effortNaturalKeys = new Set();
  for (const row of value.effort) {
    validateEffortRow(row, targets, effortIds);
    const natural = `${row.talkId}/${row.deliveryId ?? "preparation"}`;
    if (effortNaturalKeys.has(natural)) fail("EFFORT_DUPLICATE");
    effortNaturalKeys.add(natural);
  }
  if (hasForecast) {
    // The forecast section is optional and closed.  It is validated against
    // the same protected catalogue used to produce the forecast activities;
    // old v1 documents therefore remain valid without a migration.
    forecastDocument(value.forecast, configuration);
    if (!configuration.allowHistorical && value.forecast.activities.some(row => row.id.startsWith(VIDEO_ACTIVITY_PREFIX))) {
      fail("RESERVED_VIDEO_ACTIVITY");
    }
  }
  return value;
}

function ownerCatalog(configuration) {
  const { talks, recordings } = catalogConfiguration(configuration);
  const inventory = isObject(configuration?.articleInventory) && Array.isArray(configuration.articleInventory.publications)
    ? configuration.articleInventory.publications : [];
  const books = isObject(configuration?.curated) && Array.isArray(configuration.curated.books)
    ? configuration.curated.books : [];
  const courses = isObject(configuration?.curated) && Array.isArray(configuration.curated.courses)
    ? configuration.curated.courses : isObject(configuration?.curated?.course) ? [configuration.curated.course] : [];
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
    })),
    articles: inventory.filter((publication) => isObject(publication) && ARTICLE_SOURCES.has(publication.sourceId) &&
      nonEmptyString(publication.url)).map((publication) => ({
      sourceId: publication.sourceId,
      title: publication.title ?? publication.identityTitle,
      language: publication.language,
      publishedAt: publication.publishedAt,
      url: publication.url
    })),
    books: books.filter((book) => isObject(book) && book.status === "published" && nonEmptyString(book.id)).map((book) => ({
      id: book.id, title: book.title, language: book.language
    })),
    courses: courses.filter((course) => isObject(course) && ["published", "historical"].includes(course.status) && nonEmptyString(course.id)).map((course) => ({
      id: course.id, title: course.title, language: course.language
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
  canonicalTimeZone,
  calendarDateInTimeZone,
  contentObservationCalendarDate,
  contentObservationDateCompatible,
  isAttendanceDelivery,
  ownerCatalog,
  forecastActivities,
  sameOwnerInputs,
  stableSerialize,
  validateOwnerInputs,
  descriptor
};
