/*
 * Map the maintained talk catalogue to choices for a future delivery.
 *
 * A talk occurrence is evidence about a past delivery.  It is not the
 * identity of the action a person is deciding to take next.  This helper
 * therefore keeps saved occurrence-based variants intact, while adding
 * one stable future choice for each talk, language, mode, and preparation
 * variant.  Future choices intentionally do not carry deliveryIds: the SQL
 * observation reader can then select the complete comparable historical
 * cohort, independently of how many future occasions the caller requests.
 */

const RETIRED_STATUSES = new Set(["retired", "cancelled", "canceled", "withdrawn", "archived", "removed"]);
const MODES = new Set(["online", "in-person"]);
const LANGUAGES = new Set(["en", "es", "unassigned"]);

function object(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function list(value) {
  return Array.isArray(value) ? value : [];
}

function text(value) {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function language(value) {
  return LANGUAGES.has(value) ? value : "unassigned";
}

function mode(value) {
  return MODES.has(value) ? value : null;
}

function token(value) {
  return String(value ?? "").replace(/[^A-Za-z0-9._:-]+/gu, ":").replace(/^:+|:+$/gu, "") || "talk";
}

function talkIdOf(row) {
  if (!object(row)) return null;
  if (text(row.talkId)) return row.talkId;
  const id = text(row.id);
  if (!id) return null;
  return id.includes("/") ? id.slice(0, id.indexOf("/")) : null;
}

function rowMode(row) {
  return mode(row?.mode) ?? mode(row?.delivery?.mode);
}

function deliveryRows(configuration) {
  const source = [
    ...list(configuration?.curated?.deliveries),
    ...list(configuration?.curated?.talks),
    ...list(configuration?.deliveries),
  ];
  const seen = new Set();
  return source.filter((row) => {
    const id = text(row?.id ?? row?.deliveryId ?? row?.delivery?.id);
    if (!id || seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

function queryValue(query, names) {
  for (const name of names) if (Object.hasOwn(query, name)) return query[name];
  return undefined;
}

function integerMinutes(value) {
  return value === null ? null : Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function selectedIds(value) {
  if (!Array.isArray(value)) return null;
  return [...new Set(value.filter((id) => text(id)))];
}

function requestedChoice(query) {
  const talkActionId = text(queryValue(query, ["talkActionId"]));
  const count = queryValue(query, ["talkCount"]);
  return {
    talkActionId,
    talkCount: Number.isSafeInteger(count) && count >= 1 && count <= 100 ? count : 1,
    deliveryMinutes: integerMinutes(queryValue(query, ["deliveryMinutes"])),
    travelMinutes: integerMinutes(queryValue(query, ["travelMinutes"])),
    sampleIds: selectedIds(queryValue(query, ["sampleIds"])),
  };
}

function futureId({ talkId, language: lang, mode: deliveryMode, prepared: isPrepared }) {
  return `talk:${token(talkId)}:${token(lang)}:${isPrepared ? "prepared" : "new"}:${token(deliveryMode)}`;
}

function configuredActivityIds(owner) {
  const forecast = owner?.forecast;
  return new Set([
    ...list(forecast?.activities).map((activity) => activity?.id),
    ...list(forecast?.assumptions).map((assumption) => assumption?.activityId),
    ...list(forecast?.effort).map((effort) => effort?.activityId),
  ].filter(text));
}

function comparableDelivery(row, fallback = {}) {
  const id = text(row?.id ?? row?.deliveryId ?? row?.delivery?.id);
  if (!id) return null;
  const delivery = object(row?.delivery) ? row.delivery : {};
  return { id, title: text(row?.title) ?? text(row?.talk?.title) ?? fallback.title ?? id,
    language: language(row?.language ?? delivery.language ?? fallback.language), mode: rowMode(row) ?? fallback.mode,
    date: delivery.earliest ?? delivery.latest ?? row?.earliest ?? row?.startDate ?? null };
}

function addDeliveryGroup(groups, row, fallback = {}) {
  const talkId = talkIdOf(row) ?? fallback.talkId;
  const lang = language(row?.language ?? row?.delivery?.language ?? fallback.language);
  const deliveryMode = rowMode(row) ?? fallback.mode;
  if (!talkId || !deliveryMode) return;
  const status = row?.status ?? row?.delivery?.status;
  if (RETIRED_STATUSES.has(status)) return;
  const key = `${talkId}\u0000${lang}\u0000${deliveryMode}`;
  const current = groups.get(key) ?? { talkId, language: lang, mode: deliveryMode, title: null, deliveries: new Map() };
  current.title ??= text(row?.title) ?? text(row?.talk?.title) ?? fallback.title;
  if (status !== undefined && status !== "delivered") {
    groups.set(key, current);
    return;
  }
  const item = comparableDelivery(row, { ...fallback, talkId, language: lang, mode: deliveryMode, title: current.title });
  if (item) {
    const prior = current.deliveries.get(item.id);
    // A generated activity can carry a richer display title, but its missing
    // date or inferred mode must never replace the maintained delivery row.
    if (!prior) current.deliveries.set(item.id, item);
    else if (item.title && item.title.length > prior.title.length) current.deliveries.set(item.id, { ...prior, title: item.title });
  }
  groups.set(key, current);
}

function addUnknownModeGroup(groups, row, fallback = {}) {
  const talkId = talkIdOf(row) ?? fallback.talkId;
  const lang = language(row?.language ?? row?.delivery?.language ?? fallback.language);
  const status = row?.status ?? row?.delivery?.status;
  if (!talkId || RETIRED_STATUSES.has(status) || status !== undefined && status !== "delivered") return;
  const key = `${talkId}\u0000${lang}`;
  const current = groups.get(key) ?? { talkId, language: lang, title: null };
  current.title ??= text(row?.title) ?? text(row?.talk?.title) ?? fallback.title;
  groups.set(key, current);
}

/**
 * Return the existing activity array with future talk choices appended.
 *
 * `talkActionId` identifies the one future row receiving `talkCount`, optional
 * delivery/travel overrides, and `sampleIds`. Those values never become part
 * of the stable activity ID. `comparableDeliveries` remains the historical
 * cohort shown to the client and consumed by the observation reader.
 */
export function futureTalkActivities(activities = [], configuration = {}, query = {}, owner = {}) {
  const input = list(activities);
  const request = requestedChoice(object(query) ? query : {});
  const existing = new Set(input.map((activity) => activity?.id).filter(text));
  const ownerIds = configuredActivityIds(owner);
  const deliveries = deliveryRows(configuration);
  const deliveriesById = new Map(deliveries.flatMap((row) => {
    const id = text(row?.id ?? row?.deliveryId ?? row?.delivery?.id);
    return id ? [[id, row]] : [];
  }));
  const groups = new Map();
  const unknownModeGroups = new Map();

  // The maintained rows own historical delivery IDs. An activity ID is never
  // a delivery ID: old/generated activities contribute only their explicit
  // deliveryId(s), which matters for a pre-catalog snapshot.
  for (const row of deliveries) {
    if (rowMode(row)) addDeliveryGroup(groups, row);
    else addUnknownModeGroup(unknownModeGroups, row);
  }
  for (const activity of input.filter((item) => item?.type === "talk")) {
    const ids = [activity.deliveryId, ...(Array.isArray(activity.deliveryIds) ? activity.deliveryIds : [])]
      .filter((id) => text(id));
    for (const id of ids) {
      const canonical = deliveriesById.get(id);
      const row = canonical ? { ...activity, id, talkId: canonical.talkId ?? activity.talkId,
        language: canonical.language ?? activity.language, status: canonical.status,
        delivery: canonical.delivery, mode: canonical.mode ?? canonical.delivery?.mode } : { ...activity, id };
      const fallback = canonical ? { talkId: activity.talkId, language: activity.language,
        title: activity.title } : { talkId: activity.talkId, language: activity.language,
        mode: activity.mode, title: activity.title };
      if (rowMode(row)) addDeliveryGroup(groups, row, fallback);
      else addUnknownModeGroup(unknownModeGroups, row, fallback);
    }
  }

  // A historical mode restricts samples, never the next delivery.
  for (const group of [...unknownModeGroups.values(), ...groups.values()]) {
    for (const deliveryMode of MODES) {
      const key = `${group.talkId}\u0000${group.language}\u0000${deliveryMode}`;
      if (!groups.has(key)) groups.set(key, { ...group, mode: deliveryMode, deliveries: new Map() });
    }
  }

  const generated = [];
  for (const group of groups.values()) {
    for (const isPrepared of [true, false]) {
      const candidate = { ...group, prepared: isPrepared };
      const id = futureId(candidate);
      if (existing.has(id)) continue;
      const selected = request.talkActionId === id;
      const activity = {
        id,
        type: "talk",
        surface: "talks",
        language: group.language,
        title: group.title ?? group.talkId.replaceAll("-", " "),
        talkId: group.talkId,
        mode: group.mode,
        prepared: isPrepared,
        comparableDeliveries: [...group.deliveries.values()],
        talkCount: selected ? request.talkCount : 1,
      };
      if (selected && request.sampleIds !== null) {
        const comparableIds = new Set(group.deliveries.keys());
        activity.sampleIds = request.sampleIds.filter((sampleId) => comparableIds.has(sampleId));
      }
      if (selected && request.deliveryMinutes !== undefined) activity.deliveryMinutes = request.deliveryMinutes;
      if (selected && request.travelMinutes !== undefined) activity.travelMinutes = request.travelMinutes;
      generated.push(activity);
    }
  }

  // Keep non-talks and saved/fixed talk variants byte-for-byte intact.  The
  // generated occurrence rows are evidence selectors, not separate future
  // actions, so they are omitted from this candidate catalogue.
  const preserved = input.filter((activity) => activity?.type !== "talk" ||
    ownerIds.has(activity.id) || Array.isArray(activity.deliveryIds) && activity.deliveryIds.length > 0);
  const generic = input.filter(row => row.type === "talk" && row.id.startsWith("talk:generic:") &&
    !ownerIds.has(row.id)).map(row => ({ ...row, comparableDeliveries: [],
      talkCount: request.talkActionId === row.id ? request.talkCount : 1,
      ...(request.talkActionId === row.id ? { deliveryMinutes: request.deliveryMinutes, travelMinutes: request.travelMinutes } : {}) }));
  return [...preserved, ...generic, ...generated];
}
