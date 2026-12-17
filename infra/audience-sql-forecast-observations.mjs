import { canonicalGa4ComparableSelector, ga4SelectorSqlExpression } from "./audience-ga4-semantic-selector.mjs";
import measurement from "./audience-measurement.cjs";

/*
 * Read-only observation inputs for the phase 4 forecast candidate.
 *
 * The caller owns the REPEATABLE READ READ ONLY transaction and supplies a
 * read(sql, fieldParams) function.  The function returns scalar rows after
 * the Data API adapter has decoded its fields.  Article observations
 * use the normalized SQL interval, whose period_end is exclusive.  Forecast
 * samples expose the existing owner-input convention, where endDate is
 * inclusive.  No public projection or provider HTML is consulted here.
 */
const MAX_PUBLICATIONS = 5_000;
const MAX_ACTIVITIES = 500;
const MAX_PAGE_ROWS = 32;
const MAX_TOTAL_ROWS = 10_000;
const MAX_EVIDENCE_ITEMS = 100;
const MAX_EVIDENCE_BYTES = 48 * 1024;
// Keep a selected publication universe in one parameter while bounding its
// serialized request context. The current 705-publication universe is well
// below this limit; larger or unusually verbose contexts split without
// changing the page and total-row bounds below.
const MAX_CONTEXT_BYTES = 512 * 1024;
const ID_BATCH_SIZE = 200;
const ARTICLE_UNIT = "article-views";
const ATTENDANCE_UNITS = new Set(["attendee", "attendees", "attendances"]);
const CUMULATIVE_BASES = new Set(["current", "cumulative", "recorded-total", "total", "stock"]);
const SPEAKING_KINDS = new Set(["talk", "workshop", "training", "panel", "session"]);
const DELIVERY_MODES = new Set(["online", "in-person"]);

function fail(code, message = code) {
  const error = new Error(message);
  error.code = code;
  return error;
}
function isObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function rowsOf(value) {
  if (!Array.isArray(value)) throw fail("invalid_reader_result", "read must return an array of rows");
  return value.map((row) => {
    if (!Array.isArray(row)) throw fail("invalid_reader_result", "read must return row arrays");
    return row;
  });
}

function parseJson(value, fallback = {}) {
  if (value === null || value === undefined) return fallback;
  if (isObject(value) || Array.isArray(value)) return value;
  try { return JSON.parse(value); } catch { return fallback; }
}

function awsValue(value) {
  if (value === null || value === undefined) return { isNull: true };
  if (typeof value === "boolean") return { booleanValue: value };
  if (typeof value === "number" && Number.isSafeInteger(value)) return { longValue: value };
  if (typeof value === "number") return { doubleValue: value };
  return { stringValue: String(value) };
}

function parameter(name, value) {
  return { name, value: awsValue(value) };
}

function tableName(table, name) {
  const value = typeof table === "function" ? table(name) : null;
  if (typeof value !== "string" || !value) throw fail("invalid_table", `Missing table ${name}`);
  return value;
}

function boundedInput(value, label, limit) {
  if (!Array.isArray(value) || value.length > limit) throw fail(`invalid_${label}`);
  return value;
}

function uniqueIds(values) {
  return [...new Set(values.filter((value) => typeof value === "string" && value.length > 0))];
}

function batches(values, size = ID_BATCH_SIZE) {
  const result = [];
  for (let index = 0; index < values.length; index += size) result.push(values.slice(index, index + size));
  return result;
}
function inClause(prefix, values) {
  return values.map((_value, index) => `:${prefix}_${index}`).join(", ");
}

function isDate(value) {
  const text = typeof value === "string" ? value : value instanceof Date ? value.toISOString().slice(0, 10) : "";
  return /^\d{4}-\d{2}-\d{2}$/u.test(text) && !Number.isNaN(Date.parse(`${text}T00:00:00Z`)) &&
    new Date(Date.parse(`${text}T00:00:00Z`)).toISOString().slice(0, 10) === text;
}

function dateOnly(value) {
  const text = typeof value === "string" ? value.slice(0, 10) : value instanceof Date ? value.toISOString().slice(0, 10) : null;
  return isDate(text) ? text : null;
}

function addDays(value, days) {
  return new Date(Date.parse(`${value}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

function canonicalTimeZone(value) {
  if (typeof value !== "string" || !value) return null;
  try { return new Intl.DateTimeFormat("en-US", { timeZone: value }).resolvedOptions().timeZone; } catch { return null; }
}

function localDate(value, timeZone) {
  if (typeof value === "string" && isDate(value)) return value;
  if (typeof value !== "string" || Number.isNaN(Date.parse(value))) return null;
  const zone = canonicalTimeZone(timeZone);
  if (!zone) return null;
  try {
    return new Intl.DateTimeFormat("sv-SE", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(value));
  } catch { return null; }
}

function instant(value) {
  if (value === null || value === undefined) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function nowDate(value) {
  const result = value === undefined ? new Date() : value instanceof Date ? value : new Date(value);
  if (Number.isNaN(result.getTime())) throw fail("invalid_now");
  return result;
}

function numberValue(value) {
  if (value === null || value === undefined || value === "") return null;
  const result = Number(value);
  return Number.isFinite(result) ? result : null;
}

function safeCount(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function effectiveValue(row) {
  return row.correctionSet ? numberValue(row.correctedValue) : numberValue(row.originalValue);
}

function knownPartialValue(row, reason) {
  if (reason !== "observation-partial") return {};
  const value = effectiveValue(row);
  return safeCount(value) ? { knownValue: value, value } : {};
}

function observationId(row) {
  return typeof row.id === "string" ? row.id : String(row.id ?? "");
}

function compareRecency(left, right) {
  const leftTime = Date.parse(left.observedAt ?? "");
  const rightTime = Date.parse(right.observedAt ?? "");
  if (Number.isFinite(leftTime) && Number.isFinite(rightTime) && leftTime !== rightTime) return leftTime - rightTime;
  if (Number.isFinite(leftTime) !== Number.isFinite(rightTime)) return Number.isFinite(leftTime) ? 1 : -1;
  const leftText = String(left.observedAt ?? "");
  const rightText = String(right.observedAt ?? "");
  if (leftText !== rightText) return leftText.localeCompare(rightText);
  return observationId(left).localeCompare(observationId(right));
}

function boundedEvidence(items) {
  const result = [];
  let bytes = 2;
  let truncated = false;
  for (const item of items) {
    if (result.length >= MAX_EVIDENCE_ITEMS) { truncated = true; break; }
    const size = Buffer.byteLength(JSON.stringify(item), "utf8") + (result.length ? 1 : 0);
    if (bytes + size > MAX_EVIDENCE_BYTES) { truncated = true; break; }
    result.push(item);
    bytes += size;
  }
  return { items: result, truncated };
}

function normalizedPublication(value) {
  if (!isObject(value)) return null;
  const id = value.id ?? value.publicationId;
  if (typeof id !== "string" || !id) return null;
  return {
    ...value,
    id,
    source: value.source ?? value.sourceId ?? value.surface,
    language: value.language ?? value.languageOverride,
    publishedAt: value.publishedAt ?? value.published_at,
    url: value.url ?? value.contentId,
    timeZone: value.timeZone ?? value.timezone ?? value.expected?.timeZone ?? value.scope?.timeZone ?? "UTC"
  };
}

function publicationArray(value) {
  const values = value instanceof Map ? [...value.values()] : value;
  return boundedInput(values, "publications", MAX_PUBLICATIONS).map(normalizedPublication).filter(Boolean);
}

function mapArticleRow(row) {
  return {
    id: row[0], publicationId: row[1], language: row[2], basis: row[3], originalValue: numberValue(row[4]), unit: row[5],
    periodStart: dateOnly(row[6]), periodEnd: dateOnly(row[7]), observedAt: instant(row[8]), provenance: parseJson(row[9], {}),
    coverage: row[10], correctionSet: Boolean(row[11]), correctedValue: numberValue(row[12]),
    correctionProvenance: parseJson(row[13], null), correctionBy: row[14], correctionAt: instant(row[15])
  };
}

function articleEvidence(row, reason, expected = {}) {
  const effective = effectiveValue(row);
  const quantity = ["observation-partial", "observation-incomplete"].includes(reason)
    ? measurement.summarizeQuantity({ unit: row.unit, language: row.language ?? "all", knownSum: effective,
      selectedCount: 1, hasNull: effective === null, unassignedKnownSum: 0, unassignedHasNull: false,
      coverage: row.coverage ?? "unknown", absenceEntitled: false }) : null;
  return {
    observationId: observationId(row), reason,
    ...(expected.startDate ? { expectedStartDate: expected.startDate, expectedEndDate: expected.endDate } : {}),
    ...(row.periodStart !== null ? { actualStartDate: row.periodStart } : {}),
    ...(row.periodEnd !== null ? { actualEndExclusive: row.periodEnd } : {}),
    ...(row.periodStart !== null || row.periodEnd !== null ? { period: { start: row.periodStart, endExclusive: row.periodEnd } } : {}),
    ...(row.language !== undefined && row.language !== null ? { language: row.language } : {}),
    ...(expected.timeZone ? { timeZone: expected.timeZone } : {}),
    ...(expected.population ? { population: expected.population } : {}),
    ...(row.unit !== undefined ? { unit: row.unit } : {}),
    ...(row.coverage !== undefined ? { coverage: row.coverage } : {}),
    ...(row.basis !== undefined ? { basis: row.basis } : {}),
    ...(Object.hasOwn(row, "observedAt") ? { observedAt: row.observedAt } : {}),
    provenance: row.provenance,
    ...knownPartialValue(row, reason),
    ...(quantity ? { value: quantity.value, status: quantity.status, quantityStatus: quantity.quantityStatus, reasons: quantity.reasons } : {}),
    ...(row.correctionSet ? { correction: { value: row.correctedValue, provenance: row.correctionProvenance, by: row.correctionBy, at: row.correctionAt } } : {})
  };
}

function articleResult(publication, rows, horizon, now) {
  const contentId = publication.url ?? publication.id;
  const exclusions = [];
  const candidates = [];
  if (!publication.publishedAt) {
    exclusions.push({ contentId, reason: "publication-date-invalid" });
  }
  for (const row of rows) {
    const recordedZone = row.provenance?.timeZone;
    const zone = canonicalTimeZone(recordedZone ?? publication.timeZone) ?? "UTC";
    const startDate = localDate(publication.publishedAt, zone);
    const endDate = startDate ? addDays(startDate, horizon - 1) : null;
    const endExclusive = startDate ? addDays(startDate, horizon) : null;
    let reason = null;
    if (!startDate) reason = "publication-date-invalid";
    else if (row.language !== publication.language) reason = "language-mismatch";
    else if (recordedZone && !canonicalTimeZone(recordedZone)) reason = "time-zone-mismatch";
    else if (CUMULATIVE_BASES.has(String(row.basis ?? "").toLowerCase()) || row.periodStart === null && row.periodEnd === null) {
      reason = "cumulative-counter-not-age-aligned";
    } else if (row.periodStart !== startDate || row.periodEnd !== endExclusive) {
      reason = "age-window-mismatch";
    } else if (row.unit !== ARTICLE_UNIT) {
      reason = "unit-invalid";
    } else if (!row.observedAt) {
      reason = "observed-at-invalid";
    } else if (Date.parse(row.observedAt) > now.getTime()) {
      reason = "observed-in-future";
    } else if (row.coverage !== "complete") {
      reason = row.coverage === "partial" ? "observation-partial" : "observation-incomplete";
    } else if (effectiveValue(row) === null) {
      reason = "value-null";
    } else if (!safeCount(effectiveValue(row))) {
      reason = "value-invalid";
    } else if (localDate(row.observedAt, zone) < endExclusive) {
      reason = "observed-before-interval-end";
    }
    if (reason) {
      exclusions.push({ contentId, ...articleEvidence(row, reason, {
        startDate, endDate, timeZone: zone,
        population: `article:${publication.source}:${publication.id}:${row.language ?? "all"}`
      }) });
      continue;
    }
    candidates.push({ ...row, startDate, endDate });
  }
  candidates.sort((left, right) => compareRecency(right, left));
  const row = candidates[0];
  if (!row) {
    if (!rows.length && publication.publishedAt) exclusions.push({ contentId, reason: "missing-dated-cohort" });
    return { sample: null, exclusions };
  }
  const sample = {
    contentId, publicationId: publication.id, value: effectiveValue(row), unit: "views", startDate: row.startDate, endDate: row.endDate,
    observedAt: row.observedAt, source: row.provenance?.source ?? "sql-observation", observationId: observationId(row),
    evidence: row.provenance, quantityStatus: "complete", coverage: "complete",
    ...(row.correctionSet ? { correction: { value: row.correctedValue, provenance: row.correctionProvenance, by: row.correctionBy, at: row.correctionAt } } : {})
  };
  return { sample, exclusions };
}

async function readRowsInBatches(read, sqlFactory, ids, prefix, extraParameters = () => []) {
  const result = [];
  for (const batchIds of batches(ids)) {
    const params = [...batchIds.map((id, index) => parameter(`${prefix}_${index}`, id)), ...extraParameters(batchIds)];
    for (let offset = 0; ; offset += MAX_PAGE_ROWS) {
      const rows = rowsOf(await read(sqlFactory(batchIds, offset), params));
      if (rows.length > MAX_PAGE_ROWS) throw fail("result_too_large");
      result.push(...rows);
      if (result.length > MAX_TOTAL_ROWS) throw fail("result_too_large");
      if (rows.length < MAX_PAGE_ROWS) break;
    }
  }
  return result;
}

function jsonContextBatches(rows) {
  const result = [];
  let current = [];
  let bytes = 2;
  for (const row of rows) {
    const encoded = JSON.stringify(row);
    const rowBytes = Buffer.byteLength(encoded, "utf8");
    if (rowBytes + 2 > MAX_CONTEXT_BYTES) {
      throw fail("invalid_publications", "A publication context row exceeds the byte bound");
    }
    if (current.length && bytes + 1 + rowBytes > MAX_CONTEXT_BYTES) {
      result.push(current);
      current = [];
      bytes = 2;
    }
    current.push(row);
    bytes += rowBytes + (current.length > 1 ? 1 : 0);
  }
  if (current.length) result.push(current);
  return result;
}

async function readRowsInJsonContexts(read, sqlFactory, contexts) {
  const result = [];
  for (const context of contexts) {
    const parameters = [parameter("publication_context", JSON.stringify(context))];
    for (let offset = 0; ; offset += MAX_PAGE_ROWS) {
      const rows = rowsOf(await read(sqlFactory(offset), parameters));
      if (rows.length > MAX_PAGE_ROWS) throw fail("result_too_large");
      result.push(...rows);
      if (result.length > MAX_TOTAL_ROWS) throw fail("result_too_large");
      if (rows.length < MAX_PAGE_ROWS) break;
    }
  }
  return result;
}

/**
 * Read owner article-view observations in one or more publication-ID batches.
 * A returned sample is complete only when its corrected effective value,
 * language, unit, SQL half-open interval, coverage, and observation maturity
 * all match the publication's local age window.  The publication must carry
 * the active selector timeZone when its publishedAt is an instant; UTC is
 * used only for legacy date-only or already-normalized callers. Invalid rows
 * stay in bounded exclusions evidence so the caller can decide whether GA4 is
 * usable.
 */
export async function readArticleViewObservations({
  read, table, publications = [], horizon, now = new Date()
} = {}) {
  if (typeof read !== "function") throw fail("invalid_reader");
  if (!Number.isInteger(horizon) || ![30, 365].includes(horizon)) throw fail("invalid_horizon");
  const publicationList = publicationArray(publications);
  const publicationIds = uniqueIds(publicationList.map(({ id }) => id));
  const publicationById = new Map(publicationList.map((publication) => [publication.id, publication]));
  const observation = tableName(table, "observation");
  const observationReport = tableName(table, "report");
  const observationScope = tableName(table, "report_scope");
  const contextRows = publicationIds.map((id) => {
    const publication = publicationById.get(id);
    const selector = isObject(publication?.selector) ? publication.selector : {};
    return {
      publication_id: id,
      source_id: publication?.source ?? null,
      time_zone: canonicalTimeZone(publication?.timeZone) ?? "UTC",
      selector_json: typeof selector.propertyId === "string" && typeof selector.hostname === "string"
        ? canonicalGa4ComparableSelector(selector) : null,
    };
  });
  const rows = publicationIds.length ? await readRowsInJsonContexts(read, (offset) => `
    WITH selected_publications(publication_id, source_id, time_zone, selector_json) AS (
      SELECT * FROM jsonb_to_recordset(CAST(:publication_context AS jsonb))
        AS selected(publication_id text, source_id text, time_zone text, selector_json jsonb)
    )
    SELECT o.id, o.publication_id, o.language, o.basis, o.original_value, o.unit,
           o.period_start, o.period_end, o.observed_at, o.provenance, o.coverage,
           o.correction_set, o.corrected_value, o.correction_provenance,
           o.correction_by, o.correction_at
      FROM ${observation} o
      JOIN selected_publications selected ON selected.publication_id = o.publication_id
      JOIN ${observationReport} r ON r.id = o.report_id
      JOIN ${observationScope} rs ON rs.id = r.scope_id
     WHERE o.metric = 'content-performance'
       AND r.status IN ('complete', 'partial')
       AND (rs.provider <> 'ga4' OR (
         rs.surface_id = selected.source_id
         AND rs.report_kind IN ('article-reach', 'observation')
         AND rs.definition_version = 1
         AND rs.time_zone = selected.time_zone
         AND ${ga4SelectorSqlExpression("rs.selector")} = selected.selector_json
       ))
       AND o.retired_at IS NULL
     ORDER BY o.publication_id, o.observed_at DESC NULLS LAST, o.id DESC
     LIMIT ${MAX_PAGE_ROWS} OFFSET ${offset}`, jsonContextBatches(contextRows)) : [];
  const byPublication = new Map(publicationIds.map((id) => [id, []]));
  for (const row of rows) {
    const mapped = mapArticleRow(row);
    if (byPublication.has(mapped.publicationId)) byPublication.get(mapped.publicationId).push(mapped);
  }
  const current = nowDate(now);
  return new Map(publicationList.map((publication) => [publication.id,
    articleResult(publication, byPublication.get(publication.id) ?? [], horizon, current)]));
}

function deliveryRecords(configuration) {
  const values = [
    ...(Array.isArray(configuration?.curated?.deliveries) ? configuration.curated.deliveries : []),
    ...(Array.isArray(configuration?.curated?.talks) ? configuration.curated.talks : []),
    ...(Array.isArray(configuration?.deliveries) ? configuration.deliveries : [])
  ];
  const result = new Map();
  for (const value of values) {
    if (!isObject(value)) continue;
    const delivery = isObject(value.delivery) ? value.delivery : {};
    const id = value.id ?? value.deliveryId ?? delivery.id ?? delivery.deliveryId ?? delivery.occurrenceId;
    if (typeof id !== "string" || !id) continue;
    result.set(id, {
      id, talkId: value.talkId ?? value.talk?.id ?? delivery.talkId ?? delivery.talkID,
      kind: value.kind ?? delivery.kind,
      status: value.status ?? delivery.status,
      language: value.language ?? delivery.language,
      mode: value.mode ?? delivery.mode,
      startDate: delivery.earliest ?? value.earliest ?? value.startDate ?? null,
      endDate: delivery.latest ?? value.latest ?? value.endDate ?? null
    });
  }
  return result;
}
function activitySelection(activity, records) {
  const explicit = Array.isArray(activity.deliveryIds) && activity.deliveryIds.length > 0
    ? uniqueIds(activity.deliveryIds)
    : typeof activity.deliveryId === "string" && activity.deliveryId ? [activity.deliveryId] : null;
  if (explicit) return { ids: explicit, explicit: true };
  // Future talk choices expose their comparable historical cohort separately
  // from fixed legacy deliveryIds. An empty list is intentional: it means the
  // selected sample has no comparable deliveries and must remain unknown.
  if (Array.isArray(activity.comparableDeliveries)) {
    const ids = Array.isArray(activity.sampleIds) ? uniqueIds(activity.sampleIds)
      : uniqueIds(activity.comparableDeliveries.map((row) => row?.id));
    return { ids, explicit: false, comparable: true };
  }
  const ids = [...records.values()].filter((delivery) => {
    if (delivery.status !== "delivered" || delivery.kind && !SPEAKING_KINDS.has(delivery.kind)) return false;
    if (activity.talkId && delivery.talkId && activity.talkId !== delivery.talkId) return false;
    if (activity.language && activity.language !== "unassigned" && delivery.language && activity.language !== delivery.language) return false;
    if (activity.mode && catalogMode(delivery) && activity.mode !== catalogMode(delivery)) return false;
    return true;
  }).map(({ id }) => id);
  return { ids, explicit: false };
}

function mapAttendanceRow(row) {
  return {
    id: row[0], deliveryId: row[1], deliveryCount: Number(row[2] ?? 0), language: row[3], basis: row[4],
    originalValue: numberValue(row[5]), unit: row[6], periodStart: dateOnly(row[7]), periodEnd: dateOnly(row[8]),
    asOf: instant(row[9]), observedAt: instant(row[10]), provenance: parseJson(row[11], {}), coverage: row[12],
    correctionSet: Boolean(row[13]), correctedValue: numberValue(row[14]), correctionProvenance: parseJson(row[15], null),
    correctionBy: row[16], correctionAt: instant(row[17])
  };
}

function observationMode(row) {
  const value = row.provenance?.mode ?? row.provenance?.deliveryMode ?? row.provenance?.facts?.mode;
  return DELIVERY_MODES.has(value) ? value : null;
}

function catalogMode(delivery) {
  return DELIVERY_MODES.has(delivery?.mode) ? delivery.mode : null;
}

function modeReason(row, delivery, activity) {
  if (!DELIVERY_MODES.has(activity.mode)) return null;
  const expected = activity.mode;
  const configured = catalogMode(delivery);
  const observed = observationMode(row);
  if (configured && configured !== expected) return "delivery-mode-mismatch";
  if (observed && observed !== expected) return "observation-mode-mismatch";
  if (!configured && !observed) return "delivery-mode-unverified";
  return null;
}

function attendanceReason(row, delivery, activity) {
  if (row.deliveryCount !== 1) return "collective-attendance";
  if (delivery?.status !== undefined && delivery.status !== "delivered") return "delivery-not-delivered";
  if (delivery?.kind && !SPEAKING_KINDS.has(delivery.kind)) return "delivery-not-speaking";
  if (delivery?.talkId && activity.talkId && delivery.talkId !== activity.talkId) return "delivery-talk-mismatch";
  if (delivery?.language && activity.language && activity.language !== "unassigned" && delivery.language !== activity.language) return "delivery-language-mismatch";
  const mode = modeReason(row, delivery, activity);
  if (mode) return mode;
  if (row.language && activity.language && activity.language !== "unassigned" && row.language !== activity.language) return "observation-language-mismatch";
  if (!ATTENDANCE_UNITS.has(row.unit)) return "unit-invalid";
  if (row.coverage !== "complete") return row.coverage === "partial" ? "observation-partial" : "observation-incomplete";
  const value = effectiveValue(row);
  if (value === null) return "value-null";
  if (!safeCount(value)) return "value-invalid";
  if (!row.observedAt) return "observed-at-invalid";
  return null;
}

function attendanceEvidence(row, delivery, reason) {
  return {
    observationId: observationId(row), deliveryId: row.deliveryId, reason,
    ...(row.periodStart ? { actualStartDate: row.periodStart } : {}),
    ...(row.periodEnd ? { actualEndExclusive: row.periodEnd } : {}),
    ...(delivery?.startDate ? { deliveryStartDate: delivery.startDate } : {}),
    ...(delivery?.endDate ? { deliveryEndDate: delivery.endDate } : {}),
    ...(delivery?.mode ? { mode: delivery.mode } : {}),
    ...(row.unit ? { unit: row.unit } : {}), ...(row.coverage ? { coverage: row.coverage } : {}),
    provenance: row.provenance,
    ...(row.correctionSet ? { correction: { value: row.correctedValue, provenance: row.correctionProvenance, by: row.correctionBy, at: row.correctionAt } } : {})
  };
}

function attendanceSample(row, delivery) {
  const startDate = row.periodStart ?? dateOnly(delivery?.startDate);
  const endDate = row.periodEnd ? addDays(row.periodEnd, -1) : dateOnly(delivery?.endDate);
  const mode = catalogMode(delivery) ?? observationMode(row);
  return {
    contentId: row.deliveryId, value: effectiveValue(row), unit: "attendances", mode, basis: "observed",
    quantityStatus: "complete", coverage: "complete",
    ...(startDate ? { startDate } : {}), ...(endDate ? { endDate } : {}), observedAt: row.observedAt,
    source: row.provenance?.source ?? "sql-observation", observationId: observationId(row), evidence: row.provenance,
    ...(row.correctionSet ? { correction: { value: row.correctedValue, provenance: row.correctionProvenance, by: row.correctionBy, at: row.correctionAt } } : {})
  };
}

/**
 * Read attendance observations in delivery-ID batches. Explicit delivery IDs
 * are retained as a sum, while a generic mode/language selection averages its
 * matched delivered occurrences. A window count is computed over all links so
 * an observation attached to multiple deliveries cannot become an individual
 * sample merely because only one of those deliveries was requested.
 */
export async function readAttendanceBaselines({
  read, table, activities = [], configuration = {}, horizon
} = {}) {
  if (typeof read !== "function") throw fail("invalid_reader");
  if (!Number.isInteger(horizon) || ![30, 365].includes(horizon)) throw fail("invalid_horizon");
  const activityList = boundedInput(activities, "activities", MAX_ACTIVITIES).filter((item) => isObject(item) && item.type === "talk" && typeof item.id === "string");
  const records = deliveryRecords(configuration);
  const selections = new Map(activityList.map((activity) => [activity.id, { activity, ...activitySelection(activity, records) }]));
  const requested = uniqueIds([...selections.values()].flatMap(({ ids }) => ids));
  const attendance = tableName(table, "attendance_delivery");
  const observation = tableName(table, "observation");
  const rows = requested.length ? await readRowsInBatches(read, (ids, offset) => `
    SELECT o.id, ad.delivery_id, COUNT(*) OVER (PARTITION BY o.id) AS delivery_count,
           o.language, o.basis, o.original_value, o.unit, o.period_start, o.period_end,
           o.as_of, o.observed_at, o.provenance, o.coverage, o.correction_set,
           o.corrected_value, o.correction_provenance, o.correction_by, o.correction_at
      FROM ${observation} o
      JOIN ${attendance} ad ON ad.observation_id = o.id
     WHERE o.metric IN ('talk-attendance', 'attendance')
       AND o.retired_at IS NULL
       AND o.id IN (
         SELECT DISTINCT selected.observation_id
           FROM ${attendance} selected
          WHERE selected.delivery_id IN (${inClause("delivery", ids)})
       )
     ORDER BY ad.delivery_id, o.observed_at DESC NULLS LAST, o.id DESC, ad.observation_id
     LIMIT ${MAX_PAGE_ROWS} OFFSET ${offset}`, requested, "delivery") : [];
  const byDelivery = new Map();
  for (const row of rows) {
    const mapped = mapAttendanceRow(row);
    const list = byDelivery.get(mapped.deliveryId) ?? [];
    list.push(mapped);
    byDelivery.set(mapped.deliveryId, list);
  }
  const result = new Map();
  for (const { activity, ids, explicit, comparable } of selections.values()) {
    const samples = [];
    const exclusions = [];
    for (const deliveryId of ids) {
      const delivery = records.get(deliveryId);
      const candidates = (byDelivery.get(deliveryId) ?? []).slice().sort((left, right) => compareRecency(right, left));
      if (!delivery && explicit) {
        exclusions.push({ contentId: deliveryId, reason: "delivery-not-configured" });
        continue;
      }
      const latest = candidates[0];
      if (!latest) {
        exclusions.push({ contentId: deliveryId, reason: "missing-attendance" });
        continue;
      }
      const reason = attendanceReason(latest, delivery, activity);
      if (reason) {
        exclusions.push({ contentId: deliveryId, ...attendanceEvidence(latest, delivery, reason) });
        continue;
      }
      samples.push(attendanceSample(latest, delivery));
    }
    const sum = samples.reduce((total, sample) => total + sample.value, 0);
    // A generic mode/language activity is defined by its valid comparable
    // deliveries. Excluded deliveries outside that valid set do not make its
    // mean partial. Explicit delivery IDs, however, promise a fixed set and
    // keep a partial total when one selected delivery is missing or invalid.
    const incompleteSelection = explicit && exclusions.length > 0;
    const status = samples.length === 0 ? "unknown" : incompleteSelection ? "partial" : "complete";
    const quantity = measurement.summarizeQuantity({ unit: "attendances", knownSum: samples.length ? sum : null,
      selectedCount: samples.length, hasNull: false, coverage: incompleteSelection ? "partial" : "complete" });
    const value = explicit ? quantity.value : samples.length === 0 ? null : sum / samples.length;
    const sampleEvidence = boundedEvidence(samples);
    const exclusionEvidence = boundedEvidence(exclusions);
    result.set(activity.id, {
      value, status, basis: "observed", unit: "attendances", sampleSize: samples.length,
      evidence: {
        horizon, mode: activity.mode ?? null, basis: "observed", sampleSize: samples.length,
        quantityStatus: quantity.quantityStatus, coverage: quantity.coverage,
        ...(explicit ? { selected: ids } : {}), ...(comparable ? { comparable: ids } : {}),
        samples: sampleEvidence.items, exclusions: exclusionEvidence.items,
        truncated: sampleEvidence.truncated || exclusionEvidence.truncated
      }
    });
  }
  return result;
}
