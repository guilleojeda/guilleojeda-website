import catalogDates from "./audience-catalog-public.cjs";

const referenceKinds = ["talks", "deliveries", "recordings", "books", "courses", "activities", "assumptions", "effort"];
const maxConfigRecordBytes = 4500;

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

export function validateCatalogReferences(references) {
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
  for (const recording of references.recordings) {
    knownLinks(recording.deliveryIds, indexed.deliveries, "recording.deliveryIds");
    if (recording.talkIds !== undefined) knownLinks(recording.talkIds, indexed.talks, "recording.talkIds");
  }
  for (const assumption of references.assumptions) {
    linked(assumption.activityId, indexed.activities, "assumption.activityId");
    requireConfig(nonnegative(assumption.value ?? assumption.rate), "assumption requires a valid value");
  }
  for (const effort of references.effort) {
    if (effort.activityId !== undefined) linked(effort.activityId, indexed.activities, "effort.activityId");
    if (effort.talkId !== undefined) linked(effort.talkId, indexed.talks, "effort.talkId");
    if (effort.deliveryId !== undefined) linked(effort.deliveryId, indexed.deliveries, "effort.deliveryId");
    requireConfig(effort.activityId || effort.talkId || effort.deliveryId, "effort requires a target");
    requireConfig(nonnegative(effort.minutes ?? effort.hours), "effort requires a valid duration");
  }
}
