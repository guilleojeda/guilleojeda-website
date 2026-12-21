import { createHash } from "node:crypto";
import reach from "./audience-content-reach.cjs";

const { directoryArticleViewsScopeFingerprint, supportedDirectoryViewRanges } = reach;

const SOURCES = Object.freeze({
  "cloudy-things": Object.freeze({ language: "en", label: "Cloudy Things" }),
  "donde-aprendo-aws": Object.freeze({ language: "es", label: "Dónde Aprendo AWS" }),
  "aws-for-engineers": Object.freeze({ language: "en", label: "AWS for Engineers" })
});

const SENSITIVE_SELECTOR_KEYS = /^(?:api[_-]?key|access[_-]?token|client[_-]?secret|password|refresh[_-]?token|secret|credential)$/iu;
const GOOGLE_ANALYTICS_ENDPOINT = "https://analyticsdata.googleapis.com/v1beta/properties/";
const GOOGLE_REQUEST_TIMEOUT_MS = 10_000;

function fail(code, message) {
  const error = new Error(message ?? code);
  error.code = code;
  return error;
}

function isObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function stable(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stable(value[key])}`).join(",")}}`;
}

function digest(value) {
  return createHash("sha256").update(stable(value)).digest("hex");
}

function isDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function isInstant(value) {
  if (typeof value !== "string") return false;
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString() === value;
}

function nextDate(value) {
  if (!isDate(value)) throw fail("ARTICLE_REACH_DATE_INVALID", "article reach dates must be valid calendar dates");
  return new Date(Date.parse(`${value}T00:00:00.000Z`) + 86_400_000).toISOString().slice(0, 10);
}

function routePath(value) {
  if (typeof value !== "string" || value.trim() !== value || value === "") return null;
  let pathname = value;
  try {
    if (/^https?:\/\//u.test(value)) pathname = new URL(value).pathname;
  } catch {
    return null;
  }
  if (!pathname.startsWith("/") || /[\u0000-\u001f\u007f?#]/u.test(pathname)) return null;
  return pathname.length > 1 ? pathname.replace(/\/+$/u, "") : "/";
}

function validateSelector(selector) {
  if (!isObject(selector) || Buffer.byteLength(JSON.stringify(selector)) > 6_000) {
    throw fail("ARTICLE_REACH_SELECTOR_INVALID", "a bounded GA4 selector is required");
  }
  const visit = (value) => {
    if (!isObject(value) && !Array.isArray(value)) return;
    for (const [key, child] of Object.entries(value)) {
      if (SENSITIVE_SELECTOR_KEYS.test(key)) throw fail("ARTICLE_REACH_SELECTOR_INVALID", "selector contains credentials");
      visit(child);
    }
  };
  visit(selector);
  return structuredClone(selector);
}

function validateSource(sourceId) {
  if (!Object.hasOwn(SOURCES, sourceId)) throw fail("ARTICLE_REACH_SOURCE_INVALID", `unsupported article reach source: ${sourceId}`);
  return SOURCES[sourceId];
}

function validatePaths(paths) {
  if (!Array.isArray(paths) || paths.length === 0 || paths.length > 10_000) {
    throw fail("ARTICLE_REACH_PATHS_INVALID", "the confirmed article index must contain bounded paths");
  }
  const result = [];
  const seen = new Set();
  for (const value of paths) {
    if (typeof value !== "string" || value.trim() !== value || !routePath(value)) {
      throw fail("ARTICLE_REACH_PATHS_INVALID", "article index paths must be absolute paths");
    }
    if (!seen.has(value)) {
      seen.add(value);
      result.push(value);
    }
  }
  return result.sort();
}

function validateCount(value, label) {
  if (value === null) return null;
  if (!Number.isSafeInteger(value) || value < 0) throw fail("ARTICLE_REACH_VALUE_INVALID", `${label} must be a non-negative integer or null`);
  return value;
}

function validateStatus(value) {
  const status = value ?? "complete";
  if (!["complete", "partial", "unknown", "failed"].includes(status)) {
    throw fail("ARTICLE_REACH_STATUS_INVALID", `unsupported article reach status: ${status}`);
  }
  return status;
}

function mergeQualifications(...values) {
  return [...new Set(values.flatMap((value) => Array.isArray(value) ? value : []))]
    .filter((value) => typeof value === "string" && value !== "")
    .sort();
}

function articleFacts(paths, reportCount) {
  return {
    recordCount: 0,
    reportCount,
    pathCount: paths.length,
    pathsDigest: digest(paths),
    indexConfirmed: true
  };
}

function scopeIdFor({ sourceId, selector, paths, period }) {
  const source = validateSource(sourceId);
  return directoryArticleViewsScopeFingerprint({ ...selector, id: sourceId, language: source.language }, period, paths);
}

function liveScopeId(analytics, period, paths) {
  return directoryArticleViewsScopeFingerprint(analytics, period, paths);
}

function liveAnalytics(sourceId, selector) {
  const source = validateSource(sourceId);
  const value = validateSelector(selector);
  if (typeof value.propertyId !== "string" || !/^\d+$/u.test(value.propertyId) ||
      typeof value.hostname !== "string" || value.hostname.trim() !== value.hostname || value.hostname === "" ||
      typeof value.timeZone !== "string" || !value.timeZone.trim()) {
    throw fail("ARTICLE_REACH_SELECTOR_INVALID", "live article reach requires propertyId, hostname, and timeZone");
  }
  if (value.language !== undefined && value.language !== source.language) {
    throw fail("ARTICLE_REACH_SELECTOR_INVALID", "article reach selector language does not match its source");
  }
  if (value.recordedSince !== undefined && !isDate(value.recordedSince)) {
    throw fail("ARTICLE_REACH_SELECTOR_INVALID", "recordedSince must be a calendar date");
  }
  // Intl both validates IANA names and gives the same canonical local-day
  // behavior used by the retired collector.
  const canonicalTimeZone = new Intl.DateTimeFormat("en-US", { timeZone: value.timeZone }).resolvedOptions().timeZone;
  return { ...value, id: sourceId, language: source.language, timeZone: canonicalTimeZone };
}

function validateGoogleResponse(response, analytics) {
  if (!isObject(response) || !Array.isArray(response.metricHeaders) || response.metricHeaders.length !== 1 ||
      !isObject(response.metricHeaders[0]) || Object.keys(response.metricHeaders[0]).sort().join(",") !== "name,type" ||
      response.metricHeaders[0].name !== "screenPageViews" || response.metricHeaders[0].type !== "TYPE_INTEGER" ||
      (response.dimensionHeaders !== undefined && (!Array.isArray(response.dimensionHeaders) || response.dimensionHeaders.length !== 0)) ||
      response.rowCount !== 1 || !Array.isArray(response.rows) || response.rows.length !== 1 ||
      !isObject(response.rows[0]) || Object.keys(response.rows[0]).sort().join(",") !== "metricValues" ||
      !Array.isArray(response.rows[0].metricValues) || response.rows[0].metricValues.length !== 1 ||
      !isObject(response.rows[0].metricValues[0]) || Object.keys(response.rows[0].metricValues[0]).sort().join(",") !== "value" ||
      typeof response.rows[0].metricValues[0].value !== "string" || !/^(?:0|[1-9]\d*)$/u.test(response.rows[0].metricValues[0].value)) {
    throw fail("ARTICLE_REACH_PROVIDER_INVALID", "GA4 article reach response has an invalid shape");
  }
  const value = Number(response.rows[0].metricValues[0].value);
  const metadata = response.metadata;
  if (!Number.isSafeInteger(value) || !isObject(metadata) || metadata.timeZone !== analytics.timeZone) {
    throw fail("ARTICLE_REACH_PROVIDER_INVALID", "GA4 article reach response has invalid metadata");
  }
  for (const key of ["subjectToThresholding", "dataLossFromOtherRow"]) {
    if (Object.hasOwn(metadata, key) && typeof metadata[key] !== "boolean") throw fail("ARTICLE_REACH_PROVIDER_INVALID", "GA4 metadata is invalid");
  }
  if (Object.hasOwn(metadata, "samplingMetadatas") && (!Array.isArray(metadata.samplingMetadatas) || metadata.samplingMetadatas.some((item) => !isObject(item)))) {
    throw fail("ARTICLE_REACH_PROVIDER_INVALID", "GA4 metadata is invalid");
  }
  if ((metadata.samplingMetadatas?.length ?? 0) > 0 || metadata.subjectToThresholding === true || metadata.dataLossFromOtherRow === true) {
    const qualifications = [];
    if ((metadata.samplingMetadatas?.length ?? 0) > 0) qualifications.push("sampled");
    if (metadata.subjectToThresholding === true) qualifications.push("thresholding");
    if (metadata.dataLossFromOtherRow === true) qualifications.push("other-row");
    return { value, qualifications };
  }
  if ((metadata.dataTruncationReasons?.length ?? 0) > 0 || (metadata.dataTruncationDateRanges?.length ?? 0) > 0 ||
      Object.hasOwn(metadata, "dataTruncationDate") || (metadata.emptyReason !== undefined && metadata.emptyReason !== "")) {
    throw fail("ARTICLE_REACH_PROVIDER_UNAVAILABLE", "GA4 article reach response is not complete");
  }
  return { value, qualifications: [] };
}

async function fetchGoogleJson(url, options, fetchImpl) {
  if (typeof fetchImpl !== "function") throw fail("ARTICLE_REACH_NETWORK_FAILED", "a fetch implementation is required");
  let response;
  try {
    response = await fetchImpl(url, { ...options, redirect: "error", signal: AbortSignal.timeout(GOOGLE_REQUEST_TIMEOUT_MS) });
  } catch (cause) {
    throw fail("ARTICLE_REACH_NETWORK_FAILED", cause?.message);
  }
  if (!response || response.ok !== true || !Number.isInteger(response.status)) {
    throw fail(`ARTICLE_REACH_HTTP_${response?.status ?? "INVALID"}`);
  }
  try {
    return typeof response.json === "function" ? await response.json() : JSON.parse(await response.text());
  } catch {
    throw fail("ARTICLE_REACH_PROVIDER_INVALID", "GA4 article reach response is not JSON");
  }
}

function providerEntries(provider) {
  const records = provider?.group?.records ?? provider?.records ?? provider;
  if (Array.isArray(records)) {
    return records.map((record, index) => [record?.period ?? String(index), record]);
  }
  if (!isObject(records)) return [];
  return Object.entries(records);
}

function normalizeProviderRecord(record, period) {
  if (!isObject(record)) throw fail("ARTICLE_REACH_PROVIDER_INVALID", `${period} provider record must be an object`);
  const startDate = record.startDate ?? record.start;
  const endDateInclusive = record.endDateInclusive ?? record.endDate;
  if (!isDate(startDate) || !isDate(endDateInclusive) || startDate > endDateInclusive) {
    throw fail("ARTICLE_REACH_PROVIDER_INVALID", `${period} provider record has invalid bounds`);
  }
  const observedAt = record.observedAt ?? record.collectedAt;
  if (!isInstant(observedAt)) throw fail("ARTICLE_REACH_PROVIDER_INVALID", `${period} provider record has invalid observedAt`);
  return {
    period,
    startDate,
    endDateInclusive,
    observedAt,
    scopeId: record.scopeId,
    timeZone: record.timeZone ?? "UTC",
    views: validateCount(record.views, `${period}.views`),
    basis: record.basis ?? (period === "total" ? "recorded-total" : "period"),
    status: validateStatus(record.status ?? (record.views === null ? "unknown" : "complete")),
    qualifications: mergeQualifications(record.qualifications)
  };
}

function buildReport({ sourceId, selector, paths, record, reportCount }) {
  const source = validateSource(sourceId);
  const normalizedSelector = validateSelector(selector);
  const normalizedPaths = validatePaths(paths);
  const periodRecord = normalizeProviderRecord(record, record.period);
  const end = nextDate(periodRecord.endDateInclusive);
  const capturedScopeId = typeof periodRecord.scopeId === "string" && /^[a-f0-9]{64}$/u.test(periodRecord.scopeId)
    ? periodRecord.scopeId : scopeIdFor({ sourceId, selector: normalizedSelector, paths: normalizedPaths, period: periodRecord.period });
  const qualifications = periodRecord.qualifications;
  const facts = articleFacts(normalizedPaths, reportCount);
  const provenance = {
    source: "article-reach-acquisition",
    sourceId,
    family: "articleReachFacts",
    period: periodRecord.period,
    scopeId: capturedScopeId,
    qualifications,
    sourcePeriodEndInclusive: periodRecord.endDateInclusive,
    periodEndConvention: "exclusive",
    facts
  };
  const observation = {
    id: digest(["article-reach", sourceId, capturedScopeId, periodRecord.period]),
    metric: "article-views",
    subjectKey: `${sourceId}|${capturedScopeId}|${periodRecord.period}`,
    value: periodRecord.views,
    unit: "views",
    period: periodRecord.period,
    periodKey: periodRecord.period,
    periodStart: periodRecord.startDate,
    periodEnd: end,
    asOf: periodRecord.observedAt,
    observedAt: periodRecord.observedAt,
    basis: periodRecord.basis,
    qualifications,
    provenance,
    coverage: periodRecord.status === "complete" ? "complete" : periodRecord.status === "failed" ? "unknown" : periodRecord.status
  };
  return {
    id: digest(["article-reach-report", sourceId, capturedScopeId, periodRecord.period]),
    scope: {
      id: capturedScopeId,
      surfaceId: sourceId,
      provider: "ga4",
      kind: "article-reach",
      definitionVersion: 1,
      timeZone: periodRecord.timeZone,
      selector: normalizedSelector,
      identity: "captured",
      capturedScopeId
    },
    sliceKey: periodRecord.period,
    start: periodRecord.startDate,
    end,
    observedAt: periodRecord.observedAt,
    status: periodRecord.status,
    basis: periodRecord.basis,
    ...(qualifications.length ? { qualifications } : {}),
    facts,
    coverage: [{ start: periodRecord.startDate, end, status: periodRecord.status === "failed" ? "unknown" : periodRecord.status }],
    rows: [],
    observations: [observation]
  };
}

/**
 * Convert the existing provider's period group into SQL measurement reports.
 * `provider` may be the old adapter result (`{ group: { records } }`), its
 * group, or the records object itself. No provider response or credential is
 * retained in the report.
 */
export function buildArticleReachReports({ sourceId, selector, paths, provider, observedAt } = {}) {
  validateSource(sourceId);
  validateSelector(selector);
  validatePaths(paths);
  const entries = providerEntries(provider);
  const normalized = entries.map(([period, value]) => {
    const record = { ...value, period };
    if (observedAt !== undefined) record.observedAt ??= observedAt;
    return record;
  });
  const records = normalized.map((record) => normalizeProviderRecord(record, record.period));
  return records
    .sort((left, right) => left.period.localeCompare(right.period))
    .map((record) => buildReport({ sourceId, selector, paths, record, reportCount: records.length }));
}

/**
 * Prepare one SQL report identity and its matching GA4 request. The returned
 * body is credential-free; the runtime adds the bearer header immediately
 * before the fetch. `sliceKey` is one of 7d, 30d, 90d, 12m, ytd, or total.
 */
export function buildLiveArticleReachRequest({ sourceId, selector, paths, sliceKey, now = new Date() } = {}) {
  const analytics = liveAnalytics(sourceId, selector);
  const normalizedSelector = validateSelector(selector);
  const normalizedPaths = validatePaths(paths);
  const current = now instanceof Date ? now : new Date(now);
  if (Number.isNaN(current.getTime())) throw fail("ARTICLE_REACH_NOW_INVALID", "now must be a valid date");
  const range = supportedDirectoryViewRanges(analytics, current).find((item) => item.period === sliceKey);
  if (!range) throw fail("ARTICLE_REACH_RANGE_EMPTY", `article reach period is unavailable: ${sliceKey}`);
  const scopeId = liveScopeId(analytics, range.period, normalizedPaths);
  return {
    scope: {
      id: scopeId,
      surfaceId: sourceId,
      provider: "ga4",
      kind: "article-reach",
      definitionVersion: 1,
      timeZone: analytics.timeZone,
      selector: normalizedSelector,
      identity: "captured",
      capturedScopeId: scopeId
    },
    sliceKey: range.period,
    range: { startDate: range.startDate, endDate: range.endDate },
    url: `${GOOGLE_ANALYTICS_ENDPOINT}${encodeURIComponent(analytics.propertyId)}:runReport`,
    body: {
      dateRanges: [{ startDate: range.startDate, endDate: range.endDate }],
      metrics: [{ name: "screenPageViews" }],
      dimensionFilter: {
        andGroup: {
          expressions: [
            { filter: { fieldName: "hostName", stringFilter: { matchType: "EXACT", value: analytics.hostname, caseSensitive: true } } },
            { filter: { fieldName: "pagePath", inListFilter: { values: normalizedPaths.slice().sort(), caseSensitive: true } } }
          ]
        }
      }
    }
  };
}

/**
 * Live GA4 adapter retained for the SQL runtime. It is deliberately separate
 * from the pure report conversion above: the caller supplies the access token
 * at invocation time, and only validated period facts leave this function.
 * The request body and scope identity match the pre-cut collector's
 * directory-article report.
 */
export async function acquireLiveArticleReachReports({ sourceId, selector, paths, now = new Date(), sliceKey, accessToken, getAccessToken, fetch: fetchImpl = globalThis.fetch } = {}) {
  const analytics = liveAnalytics(sourceId, selector);
  const normalizedPaths = validatePaths(paths);
  if (normalizedPaths.length === 0) return { group: null, failedPeriods: [], eligiblePeriods: [] };
  const current = now instanceof Date ? now : new Date(now);
  if (Number.isNaN(current.getTime())) throw fail("ARTICLE_REACH_NOW_INVALID", "now must be a valid date");
  const token = accessToken ?? (typeof getAccessToken === "function" ? await getAccessToken() : null);
  if (typeof token !== "string" || token.trim() === "") throw fail("ARTICLE_REACH_CREDENTIAL_INVALID", "a live GA4 access token is required");
  const collectedAt = current.toISOString();
  const ranges = supportedDirectoryViewRanges(analytics, current).filter(({ period }) => !sliceKey || period === sliceKey);
  const outcomes = await Promise.allSettled(ranges.map(async (range) => {
    const request = buildLiveArticleReachRequest({ sourceId, selector, paths: normalizedPaths, sliceKey: range.period, now: current });
    const response = await fetchGoogleJson(request.url, {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/json", authorization: `Bearer ${token.trim()}` },
      body: JSON.stringify(request.body)
    }, fetchImpl);
    const result = validateGoogleResponse(response, analytics);
    return {
      scopeId: request.scope.id,
      timeZone: analytics.timeZone,
      startDate: range.startDate,
      endDate: range.endDate,
      collectedAt,
      observedAt: collectedAt,
      views: result.value,
      basis: range.period === "total" ? "recorded-total" : "period",
      qualifications: result.qualifications
    };
  }));
  const records = {};
  const failedPeriods = [];
  const failureCodes = {};
  for (let index = 0; index < outcomes.length; index += 1) {
    const outcome = outcomes[index];
    const period = ranges[index].period;
    if (outcome.status === "fulfilled") records[period] = outcome.value;
    else {
      failedPeriods.push(period);
      failureCodes[period] = outcome.reason?.code ?? "ARTICLE_REACH_PROVIDER_FAILED";
    }
  }
  return {
    group: Object.keys(records).length ? { definitionVersion: 1, records } : null,
    failedPeriods,
    eligiblePeriods: ranges.map(({ period }) => period),
    ...(Object.keys(failureCodes).length ? { failureCodes } : {})
  };
}

export { SOURCES as ARTICLE_REACH_SOURCES };
