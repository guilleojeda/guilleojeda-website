"use strict";

// Provider-specific normalizers for the phase-5 editorial history slices.
// The collector owns credentials, transport, retry budgets, and S3/CAS.  This
// module intentionally stays pure so those shared policies are not duplicated.

const { createHash } = require("node:crypto");

const BEEHIIV_API_ENDPOINT = "https://api.beehiiv.com/v2/publications/";
const BEEHIIV_PAGE_SIZE = 100;
const BEEHIIV_MAX_CURSOR_PAGES_PER_DAY = 100;
const BEEHIIV_TIME_ZONE = "UTC";
const CLOUDY_TIME_ZONE = "America/Argentina/Cordoba";
const CLOUDY_ORIGIN = "https://blog.guilleojeda.com";
const CLOUDY_HOST = "blog.guilleojeda.com";
const MAX_HISTORY_ROWS = 10_000;
const MAX_TOKEN_LENGTH = 128;

const BEEHIIV_PLATFORM_KIND = Object.freeze({
  web: "publication",
  email: "email-promotion",
  both: "publication-and-email-promotion"
});

class EditorialHistoryError extends Error {
  constructor(code) {
    super("Editorial history adapter failed");
    this.name = "EditorialHistoryError";
    this.code = code;
  }
}

function fail(code) {
  throw new EditorialHistoryError(code);
}

function isObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function exactKeys(value, expected) {
  if (!isObject(value)) return false;
  const actual = Object.keys(value).sort();
  const wanted = expected.slice().sort();
  return actual.length === wanted.length && actual.every((key, index) => key === wanted[index]);
}

function isRealIsoDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function isCanonicalTimestamp(value) {
  if (typeof value !== "string") return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}

function isCloudyTimestamp(value) {
  if (typeof value !== "string") return false;
  const match = value.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?(Z|[+-]\d{2}:\d{2})$/u);
  if (!match || !isRealIsoDate(match[1]) || Number(match[2]) > 23 || Number(match[3]) > 59 || Number(match[4]) > 59) return false;
  if (match[6] !== "Z" && (Number(match[6].slice(1, 3)) > 23 || Number(match[6].slice(4, 6)) > 59)) return false;
  return Number.isFinite(Date.parse(value));
}

function requireDate(value, code = "HISTORY_DATE_INVALID") {
  if (!isRealIsoDate(value)) fail(code);
  return value;
}

function requireTimestamp(value, code = "HISTORY_TIMESTAMP_INVALID") {
  if (!isCanonicalTimestamp(value)) fail(code);
  return value;
}

function monthBounds(month) {
  if (typeof month !== "string" || !/^\d{4}-(?:0[1-9]|1[0-2])$/.test(month)) {
    fail("HISTORY_MONTH_INVALID");
  }
  const start = `${month}-01`;
  const next = new Date(`${month}-01T00:00:00.000Z`);
  next.setUTCMonth(next.getUTCMonth() + 1);
  const end = new Date(next.getTime() - 86_400_000).toISOString().slice(0, 10);
  return { startDate: start, endDate: end };
}

function monthForTimestamp(timestamp) {
  return timestamp.slice(0, 7);
}

function monthForDate(date) {
  return date.slice(0, 7);
}

function addDays(value, days) {
  const date = new Date(`${value}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function canonicalTimestamp(value) {
  const parsed = typeof value === "number" ? value * 1000 : Date.parse(value);
  if (!Number.isFinite(parsed)) return null;
  const date = new Date(parsed);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function safeInteger(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function safeMetric(value) {
  return value === null || value === undefined ? null : safeInteger(value) ? value : null;
}

function safeToken(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") return null;
  const normalized = value.trim().replace(/[\s\p{White_Space}]+/gu, " ");
  if (normalized === "" || normalized.length > MAX_TOKEN_LENGTH || /[\u0000-\u001f\u007f]/u.test(normalized)) return null;
  // Attribution is useful, but a URL, email address, or provider identifier is
  // not an allowed history value.  This also prevents accidental retention of
  // arbitrary provider fields passed through by an API response.
  if (normalized.includes("@") || /:\/\//u.test(normalized)) return null;
  return normalized;
}

function normalizedLanguage(value, fallback = "en") {
  const language = value ?? fallback;
  if (language !== "en" && language !== "es" && language !== "unassigned") fail("HISTORY_LANGUAGE_INVALID");
  return language;
}

function normalizedTitle(value) {
  if (typeof value !== "string") fail("BEEHIIV_POST_INVALID");
  const title = value.normalize("NFC").replace(/[\s\p{White_Space}]+/gu, " ").trim();
  if (title === "" || title.length > 1000) fail("BEEHIIV_POST_INVALID");
  return title;
}

function historyScopeId(source, selection = {}) {
  const scope = {
    definitionVersion: 1,
    source,
    publicationId: selection.publicationId ?? null,
    language: selection.language ?? null,
    timeZone: selection.timeZone ?? (source === "cloudy-things" ? CLOUDY_TIME_ZONE : BEEHIIV_TIME_ZONE),
    policy: source === "cloudy-things"
      ? "cloudy-per-piece-cumulative-snapshot-v1"
      : "beehiiv-editorial-month-v1"
  };
  return createHash("sha256").update(JSON.stringify(scope)).digest("hex");
}

function beehiivSubscriptionsRequest({ publicationId, cursor, creationDate, limit = BEEHIIV_PAGE_SIZE } = {}) {
  if (typeof publicationId !== "string" || publicationId.trim() === "" ||
      (cursor !== null && (typeof cursor !== "string" || cursor.trim() === "")) || !isRealIsoDate(creationDate) ||
      !Number.isSafeInteger(limit) || limit < 1 || limit > BEEHIIV_PAGE_SIZE) {
    fail("BEEHIIV_CONFIGURATION_INVALID");
  }
  const url = new URL(`${BEEHIIV_API_ENDPOINT}${encodeURIComponent(publicationId)}/subscriptions`);
  url.searchParams.set("limit", String(limit));
  // Beehiiv recommends opaque cursors for this endpoint.  A null cursor means
  // the first cursor page and must not be encoded as the deprecated page=1.
  if (cursor !== null) url.searchParams.set("cursor", cursor);
  url.searchParams.set("creation_date", creationDate.replaceAll("-", "/"));
  url.searchParams.set("order_by", "created");
  url.searchParams.set("direction", "asc");
  return url.toString();
}

function cursorPaginationInfo(envelope, pageSize = BEEHIIV_PAGE_SIZE) {
  const pagination = isObject(envelope?.pagination) ? envelope.pagination : envelope;
  const totalResults = pagination?.total_results ?? envelope?.total_results;
  if (!isObject(envelope) || !Array.isArray(envelope.data) ||
      envelope.data.length > pageSize || (pagination?.has_more === true && envelope.data.length === 0) ||
      !Number.isSafeInteger(pagination?.limit) || pagination.limit !== pageSize ||
      typeof pagination.has_more !== "boolean" ||
      !(pagination.next_cursor === null || (typeof pagination.next_cursor === "string" && pagination.next_cursor.trim() !== "")) ||
      (pagination.has_more && pagination.next_cursor === null) || (!pagination.has_more && pagination.next_cursor !== null) ||
      (totalResults !== undefined && (!Number.isSafeInteger(totalResults) || totalResults < 0))) {
    fail("BEEHIIV_CURSOR_PAGINATION_INVALID");
  }
  return {
    rows: envelope.data,
    hasMore: pagination.has_more,
    nextCursor: pagination.next_cursor,
    ...(totalResults === undefined ? {} : { totalResults })
  };
}

function normalizeSubscriptionPageRows(rawRows, seenIds) {
  return rawRows.map((raw) => {
    if (!isObject(raw) || typeof raw.id !== "string" || raw.id.trim() === "") fail("BEEHIIV_SUBSCRIPTION_INVALID");
    if (seenIds.has(raw.id)) fail("BEEHIIV_SUBSCRIPTION_REPEATED");
    seenIds.add(raw.id);
    return normalizeBeehiivSubscription(raw);
  });
}

async function collectBeehiivSubscriptionRows({ requestCursor, month, endDate, limit = BEEHIIV_PAGE_SIZE,
  maxPagesPerDay = BEEHIIV_MAX_CURSOR_PAGES_PER_DAY } = {}) {
  if (typeof requestCursor !== "function" || typeof month !== "string" || !Number.isSafeInteger(maxPagesPerDay) ||
      maxPagesPerDay < 1 || !Number.isSafeInteger(limit) || limit < 1 || limit > BEEHIIV_PAGE_SIZE) {
    fail("BEEHIIV_CONFIGURATION_INVALID");
  }
  const bounds = monthBounds(month);
  const lastDate = endDate ?? bounds.endDate;
  if (!isRealIsoDate(lastDate) || lastDate < bounds.startDate || lastDate > bounds.endDate) {
    fail("BEEHIIV_CONFIGURATION_INVALID");
  }
  const rows = [];
  const seenIds = new Set();
  let pages = 0;
  let days = 0;
  for (let day = bounds.startDate; day <= lastDate; day = addDays(day, 1)) {
    // creation_date is an exact YYYY/MM/DD filter, so each requested month is
    // bounded to 31 day slices while cursor pagination remains complete for a
    // busy day.  The opaque cursor itself never enters the returned history.
    days += 1;
    let cursor = null;
    const seenCursors = new Set();
    for (let page = 0; ; page += 1) {
      if (page >= maxPagesPerDay) {
        return { rows, pages, days, coverage: "partial", truncated: true };
      }
      const response = await requestCursor({
        cursor,
        creationDate: day,
        limit
      });
      const pageInfo = cursorPaginationInfo(response, limit);
      pages += 1;
      const normalizedRows = normalizeSubscriptionPageRows(pageInfo.rows, seenIds);
      if (rows.length + normalizedRows.length > MAX_HISTORY_ROWS) {
        return { rows, pages: pages - 1, days, coverage: "partial", truncated: true };
      }
      for (const normalized of normalizedRows) {
        if (normalized.date !== day) fail("BEEHIIV_SUBSCRIPTION_DATE_MISMATCH");
        rows.push(normalized);
      }
      if (!pageInfo.hasMore) break;
      if (seenCursors.has(pageInfo.nextCursor)) fail("BEEHIIV_CURSOR_REPEATED");
      seenCursors.add(pageInfo.nextCursor);
      cursor = pageInfo.nextCursor;
    }
  }
  return { rows, pages, days, coverage: "complete", truncated: false };
}

function normalizedEmailStats(stats) {
  const email = isObject(stats?.email) ? stats.email : {};
  const values = {
    delivered: safeMetric(email.delivered),
    opens: safeMetric(email.opens ?? email.total_opens),
    uniqueOpens: safeMetric(email.unique_opens ?? email.unique_opens_count),
    verifiedClicks: safeMetric(email.verified_clicks ?? email.total_verified_clicks),
    uniqueVerifiedClicks: safeMetric(email.unique_verified_clicks)
  };
  return Object.fromEntries(Object.entries(values).filter(([, value]) => value !== null));
}

function normalizeBeehiivPost(record, { language = "en", observedAt, now } = {}) {
  if (isObject(record) && typeof record.publishedAt === "string" &&
      ["web", "email", "both"].includes(record.platform) &&
      typeof record.title === "string" && record.channel === BEEHIIV_PLATFORM_KIND[record.platform]) {
    const publishedAt = requireTimestamp(record.publishedAt, "BEEHIIV_POST_INVALID");
    if (now !== undefined && Date.parse(publishedAt) > now) fail("BEEHIIV_POST_INVALID");
    if (!safeInteger(record.webViews) && record.webViews !== null) fail("BEEHIIV_POST_INVALID");
    if (!isObject(record.email) || !["complete", "partial", "unknown"].includes(record.coverage)) fail("BEEHIIV_POST_INVALID");
    return {
      ...(record.providerId === undefined ? {} : { providerId: record.providerId }),
      title: normalizedTitle(record.title),
      language: normalizedLanguage(record.language),
      publishedAt,
      platform: record.platform,
      channel: record.channel,
      webViews: record.webViews,
      email: { ...record.email },
      coverage: record.coverage,
      ...(record.observedAt === undefined ? {} : { observedAt: requireTimestamp(record.observedAt) })
    };
  }
  if (!isObject(record) || typeof record.status !== "string" || record.status !== "confirmed" ||
      !["web", "email", "both"].includes(record.platform)) fail("BEEHIIV_POST_INVALID");
  const title = normalizedTitle(record.title);
  const publishedAt = canonicalTimestamp(record.publish_date);
  if (!publishedAt || (now !== undefined && Date.parse(publishedAt) > now)) fail("BEEHIIV_POST_INVALID");
  const postLanguage = normalizedLanguage(language);
  const web = isObject(record.stats?.web) ? record.stats.web : {};
  const webViews = safeMetric(web.views);
  const email = normalizedEmailStats(record.stats);
  const expectedWeb = record.platform !== "email";
  const expectedEmail = record.platform !== "web";
  const metricCount = (expectedWeb ? 1 : 0) + (expectedEmail ? 1 : 0);
  const presentCount = (expectedWeb && webViews !== null ? 1 : 0) + (expectedEmail && Object.keys(email).length > 0 ? 1 : 0);
  const coverage = presentCount === metricCount ? "complete" : presentCount === 0 ? "unknown" : "partial";
  return {
    title,
    language: postLanguage,
    publishedAt,
    platform: record.platform,
    channel: BEEHIIV_PLATFORM_KIND[record.platform],
    webViews,
    email,
    coverage,
    ...(observedAt === undefined ? {} : { observedAt: requireTimestamp(observedAt) })
  };
}

function normalizeBeehiivEngagementRow(row) {
  if (!isObject(row) || !isRealIsoDate(row.date)) fail("BEEHIIV_ENGAGEMENT_ROW_INVALID");
  const metricValues = {
    opens: safeMetric(row.total_opens ?? row.opens),
    uniqueOpens: safeMetric(row.unique_opens ?? row.unique_opens_count),
    verifiedClicks: safeMetric(row.total_verified_clicks ?? row.verified_clicks),
    uniqueVerifiedClicks: safeMetric(row.unique_verified_clicks)
  };
  if (Object.values(metricValues).every((value) => value === null)) fail("BEEHIIV_ENGAGEMENT_ROW_INVALID");
  return { date: row.date, ...Object.fromEntries(Object.entries(metricValues).filter(([, value]) => value !== null)) };
}

function buildBeehiivEmailActivityReport(rows, { month, observedAt, coverage = "complete" } = {}) {
  const bounds = monthBounds(month);
  requireTimestamp(observedAt);
  if (!["complete", "partial", "unknown"].includes(coverage)) fail("HISTORY_COVERAGE_INVALID");
  if (!Array.isArray(rows) || rows.length > MAX_HISTORY_ROWS) fail("HISTORY_ROWS_INVALID");
  const byDate = new Map();
  for (const raw of rows) {
    const row = normalizeBeehiivEngagementRow(raw);
    if (monthForDate(row.date) !== month) continue;
    if (byDate.has(row.date)) fail("BEEHIIV_ENGAGEMENT_DATE_REPEATED");
    byDate.set(row.date, row);
  }
  return {
    basis: "publication-email-activity",
    status: coverage,
    observedAt,
    timeZone: BEEHIIV_TIME_ZONE,
    startDate: bounds.startDate,
    endDate: bounds.endDate,
    rows: [...byDate.values()].sort((left, right) => left.date.localeCompare(right.date))
  };
}

function normalizedAttribution(record) {
  const fields = ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term", "utm_channel"];
  const values = Object.fromEntries(fields.map((field) => [field, safeToken(record[field])]).filter(([, value]) => value !== null));
  return Object.keys(values).length > 0 ? values : null;
}

function normalizeBeehiivSubscription(record) {
  if (isObject(record) && exactKeys(record, ["createdAt", "date", "status", "attribution"])) {
    return {
      createdAt: requireTimestamp(record.createdAt, "BEEHIIV_SUBSCRIPTION_INVALID"),
      date: requireDate(record.date, "BEEHIIV_SUBSCRIPTION_INVALID"),
      status: safeToken(record.status) ?? fail("BEEHIIV_SUBSCRIPTION_INVALID"),
      attribution: record.attribution === null ? null : normalizedAttribution(record.attribution)
    };
  }
  if (!isObject(record)) fail("BEEHIIV_SUBSCRIPTION_INVALID");
  const createdAt = canonicalTimestamp(record.created);
  if (!createdAt) fail("BEEHIIV_SUBSCRIPTION_INVALID");
  const status = safeToken(record.status);
  if (!status) fail("BEEHIIV_SUBSCRIPTION_INVALID");
  return {
    createdAt,
    date: createdAt.slice(0, 10),
    status,
    attribution: normalizedAttribution(record)
  };
}

function addMapCount(map, key, value = 1) {
  const next = (map.get(key) ?? 0) + value;
  if (!Number.isSafeInteger(next)) fail("BEEHIIV_SUBSCRIPTION_INVALID");
  map.set(key, next);
}

function aggregateBeehiivSubscriptions(records, { month, observedAt, coverage = "complete" } = {}) {
  const bounds = monthBounds(month);
  requireTimestamp(observedAt);
  if (!["complete", "partial", "unknown"].includes(coverage)) fail("HISTORY_COVERAGE_INVALID");
  if (!Array.isArray(records) || records.length > MAX_HISTORY_ROWS) fail("HISTORY_ROWS_INVALID");
  const byDate = new Map();
  for (const raw of records) {
    const record = normalizeBeehiivSubscription(raw);
    if (monthForDate(record.date) !== month) continue;
    let aggregate = byDate.get(record.date);
    if (!aggregate) {
      aggregate = { date: record.date, newSubscriptions: 0, byStatus: {}, attribution: {} };
      byDate.set(record.date, aggregate);
    }
    aggregate.newSubscriptions += 1;
    if (!safeInteger(aggregate.newSubscriptions)) fail("BEEHIIV_SUBSCRIPTION_INVALID");
    aggregate.byStatus[record.status] = (aggregate.byStatus[record.status] ?? 0) + 1;
    if (record.attribution) {
      const key = JSON.stringify(record.attribution);
      const previous = aggregate.attribution[key];
      aggregate.attribution[key] = { ...record.attribution, subscriptions: (previous?.subscriptions ?? 0) + 1 };
    }
  }
  const rows = [...byDate.values()].map((row) => ({
    ...row,
    byStatus: Object.fromEntries(Object.entries(row.byStatus).sort(([a], [b]) => a.localeCompare(b))),
    attribution: Object.values(row.attribution).sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)))
  })).sort((left, right) => left.date.localeCompare(right.date));
  const newSubscriptions = rows.reduce((total, row) => {
    const next = total + row.newSubscriptions;
    if (!safeInteger(next)) fail("BEEHIIV_SUBSCRIPTION_INVALID");
    return next;
  }, 0);
  return {
    basis: "subscription-created-date",
    status: coverage,
    observedAt,
    timeZone: BEEHIIV_TIME_ZONE,
    startDate: bounds.startDate,
    endDate: bounds.endDate,
    rows,
    newSubscriptions
  };
}

function makeBeehiivSubscriptionStock({ activeSubscriptions, observedAt, coverage = "complete" } = {}) {
  requireTimestamp(observedAt);
  if (!safeInteger(activeSubscriptions)) fail("BEEHIIV_STOCK_INVALID");
  if (!["complete", "partial", "unknown"].includes(coverage)) fail("HISTORY_COVERAGE_INVALID");
  return {
    basis: "active-subscriptions-snapshot",
    status: coverage,
    observedAt,
    asOf: observedAt,
    timeZone: BEEHIIV_TIME_ZONE,
    activeSubscriptions
  };
}

function buildBeehiivPostStatsReport(records, { month, observedAt, coverage = "complete", language = "en" } = {}) {
  const bounds = monthBounds(month);
  requireTimestamp(observedAt);
  if (!["complete", "partial", "unknown"].includes(coverage)) fail("HISTORY_COVERAGE_INVALID");
  if (!Array.isArray(records) || records.length > MAX_HISTORY_ROWS) fail("HISTORY_ROWS_INVALID");
  const normalized = records.map((record) => normalizeBeehiivPost(record, { language, observedAt }));
  const rows = normalized.filter((row) => monthForTimestamp(row.publishedAt) === month);
  const identities = new Set();
  for (const row of rows) {
    const identity = row.providerId ?? `${row.publishedAt}\u0000${row.platform}\u0000${row.language}\u0000${row.title}`;
    if (identities.has(identity)) fail("BEEHIIV_POST_REPEATED");
    identities.add(identity);
  }
  rows.sort((left, right) => left.publishedAt.localeCompare(right.publishedAt) || left.title.localeCompare(right.title));
  return {
    basis: "post-publication-counter",
    status: coverage,
    observedAt,
    timeZone: BEEHIIV_TIME_ZONE,
    startDate: bounds.startDate,
    endDate: bounds.endDate,
    rows
  };
}

function normalizedCloudyUrl(value) {
  if (typeof value !== "string" || value.trim() !== value || value === "") fail("CLOUDY_RECORD_INVALID");
  let parsed;
  try { parsed = new URL(value); } catch { fail("CLOUDY_RECORD_INVALID"); }
  const pathname = parsed.pathname.replace(/\/+$/u, "");
  if (parsed.protocol !== "https:" || parsed.hostname.toLowerCase() !== CLOUDY_HOST || parsed.port !== "" ||
      parsed.username !== "" || parsed.password !== "" || parsed.search !== "" || parsed.hash !== "" ||
      !/^\/[^/]+$/u.test(pathname) || /%(?:2f|5c)/iu.test(pathname)) fail("CLOUDY_RECORD_INVALID");
  return `${CLOUDY_ORIGIN}${pathname}`;
}

function normalizeCloudyCounterRow(row, { language = "en" } = {}) {
  if (!isObject(row)) fail("CLOUDY_RECORD_INVALID");
  const url = normalizedCloudyUrl(row.url ?? row.contentId);
  const title = normalizedTitle(row.title);
  const publishedAt = typeof row.publishedAt === "string" && isCloudyTimestamp(row.publishedAt)
    ? row.publishedAt : null;
  if (!publishedAt || !safeInteger(row.views)) fail("CLOUDY_RECORD_INVALID");
  return { contentId: url, title, language: normalizedLanguage(row.language ?? language), publishedAt, views: row.views };
}

function makeCloudyCounterSnapshot(rows, { month, observedAt, coverage = "complete", language = "en" } = {}) {
  const bounds = monthBounds(month);
  requireTimestamp(observedAt);
  if (monthForTimestamp(observedAt) !== month) fail("CLOUDY_SNAPSHOT_MONTH_INVALID");
  if (!["complete", "partial", "unknown"].includes(coverage)) fail("HISTORY_COVERAGE_INVALID");
  if (!Array.isArray(rows) || rows.length > MAX_HISTORY_ROWS) fail("HISTORY_ROWS_INVALID");
  const normalized = rows.map((row) => normalizeCloudyCounterRow(row, { language }));
  const seen = new Set();
  for (const row of normalized) {
    if (seen.has(row.contentId)) fail("CLOUDY_URL_REPEATED");
    seen.add(row.contentId);
  }
  normalized.sort((left, right) => left.contentId.localeCompare(right.contentId));
  return {
    basis: "cumulative-per-piece-snapshot",
    status: coverage,
    observedAt,
    timeZone: CLOUDY_TIME_ZONE,
    startDate: bounds.startDate,
    endDate: bounds.endDate,
    rows: normalized
  };
}

module.exports = {
  EditorialHistoryError,
  aggregateBeehiivSubscriptions,
  beehiivSubscriptionsRequest,
  buildBeehiivEmailActivityReport,
  buildBeehiivPostStatsReport,
  collectBeehiivSubscriptionRows,
  historyScopeId,
  makeBeehiivSubscriptionStock,
  makeCloudyCounterSnapshot,
  monthBounds,
  normalizeBeehiivPost
};
