/*
 * The GA4 selector is the population identity for a daily report series.
 * Captured provider IDs and source configuration IDs identify evidence or
 * bookkeeping, not another population.
 */

export const GA4_SERIES_KINDS = Object.freeze(new Set(["traffic", "sessions", "inbound", "outbound"]));
export const GA4_SELECTOR_KINDS = Object.freeze(new Set([...GA4_SERIES_KINDS, "visitors", "observation", "article-reach"]));
export const GA4_SELECTOR_IGNORED_FIELDS = Object.freeze([
  "id", "backfillSince", "recordedSince", "historyRecordedSince", "activationDate", "historical", "timeZone", "timezone"
]);

function isObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function stable(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stable(value[key])}`).join(",")}}`;
}

export function canonicalGa4TimeZone(value) {
  if (typeof value !== "string" || !value) return null;
  try { return new Intl.DateTimeFormat("en-US", { timeZone: value }).resolvedOptions().timeZone; }
  catch { return null; }
}

/**
 * Return the semantic GA4 selection without identity-only fields.
 *
 * Acquisition dates and source IDs do not change the population measured on
 * a day. Preserve those fields in stored identities and coverage; omit them
 * only here. Other fields, including unknown filters, remain part of the key.
 */
export function canonicalGa4Selector(value, { fallbackTimeZone } = {}) {
  if (!isObject(value)) return null;
  const output = structuredClone(value);
  const selectorTimeZone = value.timeZone ?? value.timezone ?? fallbackTimeZone;
  for (const field of GA4_SELECTOR_IGNORED_FIELDS) delete output[field];
  if (selectorTimeZone !== undefined) output.timeZone = canonicalGa4TimeZone(selectorTimeZone) ?? selectorTimeZone;
  return output;
}

export function canonicalGa4ComparableSelector(value) {
  const selector = canonicalGa4Selector(value) ?? {};
  delete selector.timeZone;
  return selector;
}

export function ga4SelectorSqlExpression(alias) {
  return `(${GA4_SELECTOR_IGNORED_FIELDS.reduce((expression, field) => `${expression} - '${field}'`, alias)})`;
}

export function ga4SelectorKey(value, options) {
  const selector = canonicalGa4Selector(value, options);
  return selector === null ? null : stable(selector);
}

export function sameGa4Selector(left, right, { leftTimeZone, rightTimeZone } = {}) {
  const leftKey = ga4SelectorKey(left, { fallbackTimeZone: leftTimeZone });
  return leftKey !== null && leftKey === ga4SelectorKey(right, { fallbackTimeZone: rightTimeZone });
}

export function isGa4SeriesKind(kind) {
  return GA4_SERIES_KINDS.has(kind);
}

export function isGa4SelectorKind(kind) {
  return GA4_SELECTOR_KINDS.has(kind);
}
