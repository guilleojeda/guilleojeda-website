const { GetObjectCommand, PutObjectCommand, S3Client } = require("@aws-sdk/client-s3");
const { InvokeCommand, LambdaClient } = require("@aws-sdk/client-lambda");
const { createHash } = require("node:crypto");
const { isValidContentReachGroup, projectConfirmedContentReach, withConfirmedArticleDestinations } = require("./audience-content-reach.cjs");
const { isRealIsoDate, parsePersonalAnalyticsSelection, personalAnalyticsScopeFingerprint,
  validatePersonalHistory } = require("./personal-analytics.cjs");
const { MAX_OWNER_INPUTS_BYTES, OWNER_INPUTS_KEY, contentObservationCalendarDate,
  contentObservationDateCompatible, ownerCatalog,
  sameOwnerInputs, validateOwnerInputs } = require("./audience-owner-inputs.cjs");
const {
  DONDE_SIGNUP_SCOPE,
  ga4ScopeFingerprint,
  validateAudienceHistorySelection
} = require("./audience-history.cjs");
const {
  historyScopeId
} = require("./audience-editorial-history.cjs");

const { forecastActivities, calculateForecast, validateQuery: validateForecastQuery } = require("./audience-forecast.cjs");

const s3 = new S3Client({});
const lambda = new LambdaClient({});
const SITE = "personal-site";
const DEFAULT_ZONE = "America/Argentina/Cordoba";
const MAX_MONTH_BYTES = 1024 * 1024;
const MAX_SNAPSHOT_BYTES = 4 * MAX_MONTH_BYTES;
const HISTORY_PAGE_ROWS = 200;
const HISTORY_PAGE_BYTES = 48 * 1024;
const KEY_CURRENT = "audience/v1/current.json";
const KEY_HISTORY = "audience/v1/history/personal-site/";
const KEY_INPUT = "_content-stats/inputs.json";
const KEY_PUBLIC = "content-stats/v1/current.json";
const DEFAULT_INPUT_KEY = KEY_INPUT;
const DEFAULT_PUBLIC_KEY = KEY_PUBLIC;
const FAMILIES = ["traffic", "sessions", "inbound", "outbound"];
const LABELS = {
  [SITE]: "guilleojeda.com", "simple-aws": "Simple AWS", "cloudy-things": "Cloudy Things",
  "donde-aprendo-aws": "Dónde Aprendo AWS", "robot-runner": "Robot Runner", "builder-center": "AWS Builder Center",
  "linkedin-articles": "LinkedIn", caylent: "Caylent", "aws-for-engineers": "AWS for Engineers",
  "dev-community": "DEV Community", spainclouds: "SpainClouds", hackernoon: "HackerNoon",
  talks: "Charlas y grabaciones", books: "Libros y curso", course: "Curso", search: "Buscadores",
  direct: "Tráfico directo", "unknown-referral": "Otros orígenes", "other-external": "Otros sitios"
};
function addDays(date, count) {
  return new Date(Date.parse(date + "T00:00:00Z") + count * 86400000).toISOString().slice(0, 10);
}

function dateInZone(now, timeZone) {
  return new Intl.DateTimeFormat("sv-SE", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

function monthKeys(start, end) {
  const months = [];
  const cursor = new Date(`${start.slice(0, 7)}-01T00:00:00Z`);
  let month = start.slice(0, 7);
  const last = end.slice(0, 7);
  while (month <= last) {
    months.push(month);
    if (month === last || months.length === 13) break;
    cursor.setUTCMonth(cursor.getUTCMonth() + 1);
    month = cursor.toISOString().slice(0, 7);
  }
  return months;
}

function forecastMonthKeys(intervals) {
  const months = new Set();
  for (const interval of intervals) {
    for (const month of monthKeys(interval.start, interval.end)) months.add(month);
  }
  return [...months].sort();
}

function requestRange(event) {
  const query = event.queryStringParameters ?? {};
  const raw = new URLSearchParams(event.rawQueryString ?? "");
  const allowed = ["start", "end", "language", "history"];
  if (Object.keys(query).some((key) => !allowed.includes(key)) ||
      [...raw.keys()].some((key) => raw.getAll(key).length !== 1 || !allowed.includes(key))) return null;
  const language = query.language ?? "all";
  const hasBounds = Object.hasOwn(query, "start") || Object.hasOwn(query, "end");
  if (!["all", "en", "es"].includes(language)) return null;
  if (!hasBounds) return query.history === undefined ? { language } : null;
  if (!isRealIsoDate(query.start) || !isRealIsoDate(query.end) || query.start > query.end ||
      monthKeys(query.start, query.end).length > 12) return null;
  const range = { start: query.start, end: query.end, language };
  if (query.history === undefined) return range;
  const cursor = typeof query.history === "string" &&
    /^([a-z-]{1,40})\/([A-Za-z-]{1,30})\/([1-9][0-9]{0,5})\/([a-f0-9]{64})$/.exec(query.history);
  if (!cursor) return null;
  const [, source, report, offset, version] = cursor;
  return { ...range, history: { source, report, offset: Number(offset), version } };
}

function requestForecast(event) {
  const query = event.queryStringParameters ?? {};
  const raw = new URLSearchParams(event.rawQueryString ?? "");
  const allowed = ["destination", "horizon", "language", "metric", "sort", "surface"];
  if (Object.keys(query).some((key) => !allowed.includes(key)) ||
      [...raw.keys()].some((key) => raw.getAll(key).length !== 1 || !allowed.includes(key))) return null;
  const horizon = query.horizon;
  if (!["30", "365"].includes(horizon)) return null;
  const { surface, ...parameters } = query;
  try {
    return validateForecastQuery({ ...parameters, horizon: Number(horizon), ...(surface === "all" ? {} : { surface }) });
  } catch {
    return null;
  }
}

function envKey(name, fallback) {
  const value = process.env[name];
  return typeof value === "string" && value.length > 0 ? value : fallback;
}

function requestHeader(event, name) {
  const headers = event?.headers ?? {};
  const expected = name.toLowerCase();
  const entry = Object.entries(headers).find(([key]) => key.toLowerCase() === expected);
  return entry?.[1];
}

function requestBody(event) {
  if (event?.body === undefined || event.body === null) return null;
  if (typeof event.body !== "string") return null;
  if (event.isBase64Encoded === true) {
    try { return Buffer.from(event.body, "base64").toString("utf8"); } catch { return null; }
  }
  return event.body;
}

function parseJsonBody(event, { requireHash = true } = {}) {
  const body = requestBody(event);
  if (body === null || Buffer.byteLength(body, "utf8") > MAX_OWNER_INPUTS_BYTES) return null;
  const contentType = requestHeader(event, "content-type");
  if (typeof contentType !== "string" || !/^application\/json(?:\s*;|$)/i.test(contentType)) return null;
  if (requireHash) {
    const supplied = requestHeader(event, "x-amz-content-sha256");
    const expected = createHash("sha256").update(Buffer.from(body, "utf8")).digest("hex");
    if (typeof supplied !== "string" || !/^[a-f0-9]{64}$/.test(supplied) || supplied !== expected) return null;
  }
  try {
    return { body, value: JSON.parse(body) };
  } catch {
    return null;
  }
}

function exactOrigin(event) {
  const origin = process.env.AUDIENCE_ORIGIN;
  return typeof origin === "string" && origin.length > 0 && requestHeader(event, "origin") === origin;
}

function completedRange(query, selection, now) {
  if (query.start) return { start: query.start, end: query.end, language: query.language };
  const today = dateInZone(now, selection?.timeZone ?? DEFAULT_ZONE);
  const end = addDays(today, -3);
  return { start: addDays(end, -29), end, language: query.language };
}

async function readObject(bucket, key, byteLimit, abortSignal) {
  try {
    const item = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }), { abortSignal });
    if (item.ContentLength > byteLimit) {
      item.Body?.destroy?.();
      return { status: "too-large" };
    }
    let source;
    if (typeof item.Body[Symbol.asyncIterator] === "function") {
      const chunks = [];
      let size = 0;
      for await (const chunk of item.Body) {
        const bytes = Buffer.from(chunk);
        size += bytes.length;
        if (size > byteLimit) return { status: "too-large" };
        chunks.push(bytes);
      }
      source = Buffer.concat(chunks).toString("utf8");
    } else {
      source = await item.Body.transformToString();
      if (Buffer.byteLength(source) > byteLimit) return { status: "too-large" };
    }
    return {
      status: "read", value: JSON.parse(source), etag: item.ETag,
      modifiedAt: item.LastModified?.toISOString()
    };
  } catch (error) {
    return { status: error?.name === "NoSuchKey" || error?.Code === "NoSuchKey"
      ? "missing" : "unavailable" };
  }
}

function publishedSummary(object) {
  if (object.status !== "read" || object.value?.schemaVersion !== 1) return null;
  const contentReach = object.value.groups?.contentReach;
  if (!isValidContentReachGroup(contentReach)) return null;
  return { groups: { contentReach }, etag: object.etag, publishedAt: object.modifiedAt };
}

function comparePublication(input, current, published, now, { ownerInput, publishedBuilder } = {}) {
  const publishedAt = published?.publishedAt;
  const currentAt = current.value?.updatedAt;
  const comparison = { status: "unverified", currentAt, publishedAt };
  if (input.status === "read" && current.status === "read") {
    try {
      const expected = projectConfirmedContentReach(input.value, current.value, published?.groups.contentReach, now,
        { ownerInput, publishedBuilder });
      if (expected) {
        comparison.status = expected.status;
        if (expected.status !== "up-to-date") comparison.confirmedReach = expected.projection;
      }
    } catch {
      // Private comparison must not suppress the last confirmed public summary.
    }
  }
  return comparison;
}

function includedLanguage(language, range) {
  return range.language === "all" || language === range.language;
}

function includedDate(date, range) {
  return date >= range.start && date <= range.end;
}

function coverageStatus(coverage, totalDays) {
  if (coverage.size === 0) return "unknown";
  return coverage.size === totalDays && [...coverage.values()].every((status) => status === "complete")
    ? "complete" : "partial";
}

function isObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function historyPrefixForSource(prefix, source) {
  const normalized = typeof prefix === "string" && prefix.endsWith("/") ? prefix : `${prefix}/`;
  const personalSuffix = `${SITE}/`;
  if (normalized.endsWith(personalSuffix)) return `${normalized.slice(0, -personalSuffix.length)}${source}/`;
  return `${normalized}${source}/`;
}

function historyKey(prefix, source, month) {
  return `${historyPrefixForSource(prefix, source)}${month}.json`;
}

function historyScopeFingerprint(source, reportName, configuration) {
  if (source === "donde-aprendo-aws" && reportName === "verified-signups" && configuration?.signups === true) {
    return DONDE_SIGNUP_SCOPE;
  }
  const analytics = configuration?.ga4;
  if (isObject(analytics)) return ga4ScopeFingerprint(source, reportName, analytics);
  return null;
}

function configuredHistoryReports(source, configuration) {
  const reports = [];
  if (configuration?.signups === true) reports.push("verified-signups");
  if (isObject(configuration?.ga4)) reports.push(...FAMILIES);
  if (configuration?.beehiiv === true) reports.push("postStats", "emailActivity", "subscriptionSignups", "subscriptionStock");
  if (configuration?.hashnode === true) reports.push("counterSnapshot");
  return reports;
}

function validHistoryRow(name, row) {
  if (!isObject(row)) return false;
  if (name === "traffic") {
    return Object.keys(row).sort().join(",") === "date,language,path,views" &&
      isRealIsoDate(row.date) && ["en", "es", "unassigned"].includes(row.language) &&
      (row.path === null || typeof row.path === "string") && Number.isSafeInteger(row.views) && row.views >= 0;
  }
  if (name === "sessions") {
    return Object.keys(row).sort().join(",") === "date,sessions" && isRealIsoDate(row.date) &&
      Number.isSafeInteger(row.sessions) && row.sessions >= 0;
  }
  if (name === "inbound") {
    return Object.keys(row).sort().join(",") ===
      "campaign,date,language,medium,path,sessions,sourceId" && isRealIsoDate(row.date) &&
      ["en", "es", "unassigned"].includes(row.language) && (row.path === null || typeof row.path === "string") &&
      typeof row.sourceId === "string" && typeof row.medium === "string" && typeof row.campaign === "string" &&
      Number.isSafeInteger(row.sessions) && row.sessions >= 0;
  }
  if (name === "outbound") {
    return Object.keys(row).sort().join(",") === "clicks,date,destinationId,language,path" && isRealIsoDate(row.date) &&
      ["en", "es", "unassigned"].includes(row.language) && (row.path === null || typeof row.path === "string") &&
      typeof row.destinationId === "string" && Number.isSafeInteger(row.clicks) && row.clicks >= 0;
  }
  if (name === "verified-signups") {
    return Object.keys(row).sort().join(",") ===
      "coverage,date,language,observedCount,observedIntervals,value" && isRealIsoDate(row.date) &&
      row.language === "unassigned" && ["unknown", "partial", "complete"].includes(row.coverage) &&
      (row.value === null || Number.isSafeInteger(row.value) && row.value >= 0) &&
      (row.observedCount === null || Number.isSafeInteger(row.observedCount) && row.observedCount >= 0) &&
      Array.isArray(row.observedIntervals) && row.observedIntervals.every((interval) => isObject(interval) &&
        Object.keys(interval).sort().join(",") === "end,start" && typeof interval.start === "string" &&
        typeof interval.end === "string" && Number.isFinite(Date.parse(interval.start)) && Number.isFinite(Date.parse(interval.end)));
  }
  return false;
}

function validHistoryReport(report, name, month) {
  if (!isObject(report) || !Array.isArray(report.rows) || report.rows.length > 10_000 ||
      !isRealIsoDate(report.startDate) || !isRealIsoDate(report.endDate) || report.startDate > report.endDate ||
      report.startDate.slice(0, 7) !== month || report.endDate.slice(0, 7) !== month ||
      typeof report.observedAt !== "string" || !Number.isFinite(Date.parse(report.observedAt)) ||
      new Date(Date.parse(report.observedAt)).toISOString() !== report.observedAt ||
      report.rows.some((row) => !validHistoryRow(name, row) || row.date < report.startDate || row.date > report.endDate)) return false;
  if (report.scopeId !== undefined && (typeof report.scopeId !== "string" || !/^[a-f0-9]{64}$/.test(report.scopeId))) return false;
  if (report.timeZone !== undefined && typeof report.timeZone !== "string") return false;
  if (report.partialDays !== undefined && (!Array.isArray(report.partialDays) || report.partialDays.some((day) =>
    !isRealIsoDate(day) || day < report.startDate || day > report.endDate))) return false;
  return true;
}

function historyRowDate(row) {
  if (isRealIsoDate(row?.date)) return row.date;
  if (typeof row?.publishedAt === "string" && Number.isFinite(Date.parse(row.publishedAt))) {
    return new Date(Date.parse(row.publishedAt)).toISOString().slice(0, 10);
  }
  if (typeof row?.observedAt === "string" && Number.isFinite(Date.parse(row.observedAt))) {
    return new Date(Date.parse(row.observedAt)).toISOString().slice(0, 10);
  }
  return null;
}

function isCanonicalHistoryInstant(value) {
  return typeof value === "string" && Number.isFinite(Date.parse(value)) &&
    new Date(Date.parse(value)).toISOString() === value;
}

function validEditorialRow(name, row) {
  if (!isObject(row) || !historyRowDate(row)) return false;
  if (name === "postStats") {
    const allowed = new Set(["date", "publishedAt", "title", "language", "platform", "channel", "webViews", "email", "coverage", "observedAt"]);
    return Object.keys(row).every((key) => allowed.has(key)) && typeof row.title === "string" && row.title.length > 0 &&
      ["en", "es", "unassigned"].includes(row.language) &&
      typeof row.publishedAt === "string" && Number.isFinite(Date.parse(row.publishedAt)) &&
      ["web", "email", "both"].includes(row.platform) && typeof row.channel === "string" &&
      (row.webViews === null || Number.isSafeInteger(row.webViews) && row.webViews >= 0) && isObject(row.email) &&
      Object.values(row.email).every((value) => Number.isSafeInteger(value) && value >= 0) &&
      ["complete", "partial", "unknown"].includes(row.coverage) &&
      (row.observedAt === undefined || isCanonicalHistoryInstant(row.observedAt));
  }
  if (name === "emailActivity") {
    const allowed = new Set(["date", "observedAt", "opens", "uniqueOpens", "verifiedClicks", "uniqueVerifiedClicks"]);
    return Object.keys(row).every((key) => allowed.has(key) && (key === "date" || key === "observedAt" ||
      ["opens", "uniqueOpens", "verifiedClicks", "uniqueVerifiedClicks"].includes(key) &&
      Number.isSafeInteger(row[key]) && row[key] >= 0)) &&
      (row.observedAt === undefined || isCanonicalHistoryInstant(row.observedAt)) &&
      Object.keys(row).some((key) => ["opens", "uniqueOpens", "verifiedClicks", "uniqueVerifiedClicks"].includes(key));
  }
  if (name === "subscriptionSignups") {
    const allowed = new Set(["date", "observedAt", "newSubscriptions", "byStatus", "attribution"]);
    return Object.keys(row).every((key) => allowed.has(key)) && Number.isSafeInteger(row.newSubscriptions) && row.newSubscriptions >= 0 && isObject(row.byStatus) &&
      Object.values(row.byStatus).every((value) => Number.isSafeInteger(value) && value >= 0) &&
      Array.isArray(row.attribution) && row.attribution.every((item) => isObject(item) &&
        Number.isSafeInteger(item.subscriptions) && item.subscriptions >= 0 && Object.entries(item).every(([field, value]) =>
          field === "subscriptions" || ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term", "utm_channel"].includes(field) &&
          typeof value === "string" && value.length <= 128 && !value.includes("@") && !value.includes("://"))) &&
      (row.observedAt === undefined || isCanonicalHistoryInstant(row.observedAt));
  }
  if (name === "subscriptionStock") {
    const allowed = new Set(["date", "activeSubscriptions", "observedAt"]);
    return Object.keys(row).every((key) => allowed.has(key)) && Number.isSafeInteger(row.activeSubscriptions) && row.activeSubscriptions >= 0 &&
      (row.observedAt === undefined || isCanonicalHistoryInstant(row.observedAt));
  }
  if (name === "counterSnapshot") {
    const allowed = new Set(["date", "observedAt", "contentId", "title", "language", "publishedAt", "views"]);
    return Object.keys(row).every((key) => allowed.has(key)) && typeof row.contentId === "string" && row.contentId.length > 0 && typeof row.title === "string" &&
      ["en", "es", "unassigned"].includes(row.language) && Number.isSafeInteger(row.views) && row.views >= 0 &&
      typeof row.publishedAt === "string" && Number.isFinite(Date.parse(row.publishedAt)) &&
      (row.observedAt === undefined || isCanonicalHistoryInstant(row.observedAt));
  }
  return false;
}

function validEditorialReport(report, name, month) {
  if (!isObject(report) || !Array.isArray(report.rows) || report.rows.length > 10_000 ||
      !isRealIsoDate(report.startDate) || !isRealIsoDate(report.endDate) || report.startDate > report.endDate ||
      report.startDate.slice(0, 7) !== month || report.endDate.slice(0, 7) !== month ||
      typeof report.observedAt !== "string" || !Number.isFinite(Date.parse(report.observedAt)) ||
      new Date(Date.parse(report.observedAt)).toISOString() !== report.observedAt ||
      !["complete", "partial", "unknown"].includes(report.status) || typeof report.basis !== "string" ||
      typeof report.timeZone !== "string" ||
      (report.scopeId !== undefined && (typeof report.scopeId !== "string" || !/^[a-f0-9]{64}$/.test(report.scopeId))) ||
      !report.rows.every((row) => {
        const date = historyRowDate(row);
        return validEditorialRow(name, row) && date >= report.startDate && date <= report.endDate;
      })) return false;
  return true;
}

function readCompatibleHistoryReports(value, source, month, configuration) {
  if (!isObject(value) || value.schemaVersion !== 1 || value.source !== source || value.month !== month ||
      !isObject(value.reports)) return { status: "unavailable", reports: {} };
  const reports = {};
  for (const name of configuredHistoryReports(source, configuration)) {
    const report = value.reports[name];
    const editorial = ["postStats", "emailActivity", "subscriptionSignups", "subscriptionStock", "counterSnapshot"].includes(name);
    if (!report || editorial && !validEditorialReport(report, name, month) || !editorial && !validHistoryReport(report, name, month)) {
      reports[name] = { status: "unavailable" };
      continue;
    }
    const reportScope = report.scopeId ?? value.scopeId;
    const editorialScope = source === "simple-aws" && configuration?.beehiiv === true
      ? historyScopeId(source, { publicationId: configuration.publicationId, language: configuration.language })
      : source === "cloudy-things" && configuration?.hashnode === true ? historyScopeId(source, {}) : null;
    const expectedScope = editorial ? editorialScope : historyScopeFingerprint(source, name, configuration);
    if (expectedScope && reportScope !== expectedScope) {
      reports[name] = { status: "incompatible" };
      continue;
    }
    reports[name] = { status: "read", value: report };
  }
  return { status: "read", reports };
}

function reportIntersection(value, range) {
  if (!value || value.startDate > range.end || value.endDate < range.start) return null;
  const start = value.startDate > range.start ? value.startDate : range.start;
  const end = value.endDate < range.end ? value.endDate : range.end;
  return start <= end ? { start, end } : null;
}

function reportCoverageDays(report, range) {
  if (!report || report.status !== "read") return new Map();
  const value = report.value;
  const intersection = reportIntersection(value, range);
  if (!intersection) return new Map();
  const partialDays = new Set(value.partialDays ?? []);
  const rowsByDate = value.status === undefined
    ? new Map((value.rows ?? []).map((row) => [historyRowDate(row), row])) : null;
  const result = new Map();
  for (let day = intersection.start; day <= intersection.end; day = addDays(day, 1)) {
    let status;
    if (value.status === "complete" || value.status === "partial" || value.status === "unknown") {
      status = value.status === "unknown" || partialDays.has(day) ? value.status === "unknown" ? "unknown" : "partial" : value.status;
    } else {
      // Signup history is a day ledger: each row carries its own coverage,
      // while the report itself intentionally has no report-wide status.
      const row = rowsByDate?.get(day);
      status = row?.coverage === "partial" ? "partial" : row?.coverage === "unknown" ? "unknown" : row ? "complete" : "unknown";
    }
    result.set(day, status);
    if (day === intersection.end) break;
  }
  return result;
}

function historyCoverageStatus(days) {
  if (days.size === 0) return "unknown";
  const observed = [...days.values()].some((status) => status === "complete" || status === "partial");
  return observed ? coverageStatus(days, days.size) : "unknown";
}

function sourceHistoryReport(months, source, name, range, configuration) {
  const rows = [];
  const receipts = [];
  const coverageByDate = new Map();
  let observedAt;
  let timeZone;
  let basis;
  let invalid = false;
  let sawReport = false;
  let hasUnassignedInRange = false;
  for (const { month, object } of months) {
    const report = object.status === "read" ? object.reports?.[name] : { status: object.status };
    if (!report || report.status !== "read") {
      receipts.push({ month, status: report?.status ?? object.status });
      if (["unavailable", "incompatible", "too-large"].includes(report?.status ?? object.status)) invalid = true;
      continue;
    }
    sawReport = true;
    const value = report.value;
    basis = basis ?? value.basis;
    const coverageDays = reportCoverageDays(report, range);
    const coverage = historyCoverageStatus(coverageDays);
    for (const [day, dayStatus] of coverageDays) {
      coverageByDate.set(day, dayStatus);
    }
    const reportRows = Array.isArray(value.rows) ? value.rows.map((row) => {
      const date = historyRowDate(row);
      return date && row.date === undefined ? { ...row, date } : row;
    }) : Number.isSafeInteger(value.activeSubscriptions)
      ? [{ date: String(value.asOf).slice(0, 10), language: "en", value: value.activeSubscriptions,
        coverage: value.status, observedAt: value.observedAt, asOf: value.asOf }] : [];
    for (const row of reportRows) {
      // Stock belongs to the publication's configured language even though
      // its normalized row is source-level and therefore omits `language`.
      const language = row.language ?? (["subscriptionStock", "emailActivity", "subscriptionSignups"].includes(name)
        ? configuration?.language : "unassigned");
      if (!includedDate(row.date, range)) continue;
      if (language === "unassigned") hasUnassignedInRange = true;
      if (includedLanguage(language, range)) {
        rows.push(row.language === undefined ? { ...row, language } : row);
      }
    }
    observedAt = observedAt && observedAt > value.observedAt ? observedAt : value.observedAt;
    timeZone = value.timeZone ?? object.value?.timeZone ?? timeZone;
    receipts.push({ month, status: coverage, startDate: value.startDate, endDate: value.endDate,
      observedAt: value.observedAt, ...(value.status ? { reportStatus: value.status } : {}),
      ...(value.basis ? { basis: value.basis } : {}),
      ...(value.timeZone ? { timeZone: value.timeZone } : {}),
      ...(value.qualifications ? { qualifications: value.qualifications } : {}),
      ...(value.partialDays ? { partialDays: value.partialDays } : {}) });
  }
  const unit = name === "traffic" ? "views" : name === "outbound" ? "clicks" : name === "verified-signups" ? "verified-signups"
    : name === "subscriptionStock" || name === "subscriptionSignups" ? "subscriptions"
      : name === "postStats" ? "views" : name === "emailActivity" ? "events"
        : name === "counterSnapshot" ? "views" : "sessions";
  const requestedDays = Math.floor((Date.parse(range.end) - Date.parse(range.start)) / 86400000) + 1;
  const observed = [...coverageByDate.values()].some((status) => status === "complete" || status === "partial");
  const coverageStatus = !sawReport || !observed
    ? "unknown"
    : coverageByDate.size === requestedDays && [...coverageByDate.values()].every((status) => status === "complete")
      ? "complete"
      : "partial";
  const defaultLanguage = { "simple-aws": "en", "donde-aprendo-aws": "es", "aws-for-engineers": "en" };
  const supportsSelectedLanguage = range.language === "all" || name !== "sessions" &&
    (source === "robot-runner" || defaultLanguage[source] === range.language);
  const canMeasureSelectedScope = FAMILIES.includes(name) && supportsSelectedLanguage;
  const hasUnknownLanguage = canMeasureSelectedScope && range.language !== "all" && hasUnassignedInRange;
  const coverage = invalid && !sawReport ? "unavailable"
    : !hasUnknownLanguage || coverageStatus === "unknown" ? coverageStatus
      : rows.length ? "partial" : "unknown";
  return {
    unit, coverage,
    ...(basis ? { basis } : {}),
    ...(timeZone ? { timeZone } : {}), ...(observedAt ? { observedAt } : {}),
    // The report is filtered to the requested range. Keep that interval
    // separate from the source spans retained in each receipt so a filtered
    // sum cannot be presented as a full provider-month total.
    startDate: range.start,
    endDate: range.end,
    ...(canMeasureSelectedScope && coverage === "complete" && !rows.length ? { measuredZero: true } : {}),
    rows: invalid && !sawReport ? [] : rows,
    ...(receipts.length ? { receipts } : {})
  };
}

function reportFacts(months, kind, range) {
  const rows = [];
  const coverage = new Map();
  const receipt = [];
  const languageFiltered = kind === "traffic" || kind === "inbound" || kind === "outbound";
  for (const { month, object } of months) {
    if (object.status !== "read") {
      receipt.push({ month, status: object.status });
      continue;
    }
    const report = object.value.reports[kind];
    if (!report || report.status === "unknown") {
      receipt.push({ month, status: "unavailable" });
      continue;
    }
    const start = report.startDate < range.start ? range.start : report.startDate;
    const end = report.endDate > range.end ? range.end : report.endDate;
    const partialDays = new Set(report.partialDays ?? []);
    for (let day = start; day <= end; day = addDays(day, 1)) {
      coverage.set(day, partialDays.has(day) ? "partial" : report.status);
      if (day === end) break;
    }
    // A complete provider report only establishes a language zero when the
    // provider also assigned every row for that day to a supported language.
    // Keep the rows for the requested language, but qualify the day whenever
    // an unassigned row could contribute to the filtered total.  The all-
    // language view deliberately retains the report-wide coverage and sums
    // the unassigned bucket as observed.
    if (languageFiltered && range.language !== "all") {
      const rowsByDate = new Map();
      for (const row of report.rows) {
        if (!includedDate(row.date, range) || !coverage.has(row.date)) continue;
        const dayRows = rowsByDate.get(row.date) ?? [];
        dayRows.push(row);
        rowsByDate.set(row.date, dayRows);
      }
      for (const [day, dayRows] of rowsByDate) {
        if (!dayRows.some((row) => row.language === "unassigned")) continue;
        const selectedRows = dayRows.some((row) => row.language === range.language);
        const current = coverage.get(day);
        coverage.set(day, current === "unknown" ? "unknown" : selectedRows ? "partial" : "unknown");
      }
    }
    for (const row of report.rows) {
      if (includedDate(row.date, range) && coverage.has(row.date) && includedLanguage(row.language, range)) rows.push(row);
    }
    receipt.push({ month, status: report.status, startDate: report.startDate, endDate: report.endDate,
      observedAt: report.observedAt, partialDays: report.partialDays, qualifications: report.qualifications });
  }
  const days = (Date.parse(range.end) - Date.parse(range.start)) / 86400000 + 1;
  return {
    rows, days: coverage,
    status: coverageStatus(coverage, days), receipt
  };
}

function sumBy(rows, key, metric) {
  const totals = new Map();
  for (const row of rows) {
    const category = key(row);
    totals.set(category, (totals.get(category) ?? 0) + row[metric]);
  }
  return totals;
}

function directEdges(facts, range, inbound) {
  const edges = new Map();
  const unit = inbound ? "sessions" : "clicks";
  const field = inbound ? "sourceId" : "destinationId";
  for (const row of facts.rows) {
    const idFromRow = row[field] === "linkedin" ? "linkedin-articles" : row[field];
    const other = Object.hasOwn(LABELS, idFromRow) ? idFromRow : inbound ? "unknown-referral" : "other-external";
    const id = [other, row.language].join(":");
    if (!edges.has(id)) edges.set(id, {
      source: inbound ? other : SITE, destination: inbound ? SITE : other,
      value: 0, unit, language: row.language, basis: "observed",
      coverage: facts.status, start: range.start, end: range.end, observations: []
    });
    const edge = edges.get(id);
    edge.value += row[unit];
    if (inbound) {
      const entry = edge.observations.find((value) => value.medium === row.medium && value.campaign === row.campaign);
      if (entry) entry.value += row.sessions;
      else if (edge.observations.length < 20) edge.observations.push({ medium: row.medium, campaign: row.campaign, value: row.sessions });
    }
  }
  return [...edges.values()];
}

function normalizedSurface(id, inbound) {
  const token = typeof id === "string" ? id.toLowerCase().replace(/^www\./, "") : "";
  const aliases = {
    "guilleojeda.com": SITE, "dondeaprendoaws.com": "donde-aprendo-aws", "robotrunner.io": "robot-runner",
    "robotrunner.guilleojeda.com": "robot-runner",
    "blog.guilleojeda.com": "cloudy-things", "newsletter.simpleaws.dev": "simple-aws", "simpleaws.dev": "simple-aws",
    "awsforengineers.com": "aws-for-engineers", "builder.aws.com": "builder-center", "caylent.com": "caylent",
    "linkedin.com": "linkedin-articles", "es.linkedin.com": "linkedin-articles", "lnkd.in": "linkedin-articles",
    linkedin: "linkedin-articles", "dev.to": "dev-community", "spainclouds.com": "spainclouds", "hackernoon.com": "hackernoon",
    google: "search", "google.com": "search", bing: "search", "bing.com": "search", "(direct)": "direct"
  };
  const value = Object.hasOwn(aliases, token) ? aliases[token] : token;
  return Object.hasOwn(LABELS, value) ? value : inbound ? "unknown-referral" : "other-external";
}

function sourceHistoryEdges(historySources, range, inbound) {
  const edges = new Map();
  for (const [site, source] of Object.entries(historySources ?? {})) {
    if (site === SITE) continue;
    const report = inbound ? source?.inbound : source?.outbound;
    if (!report || report.coverage === "unavailable" || !Array.isArray(report.rows)) continue;
    for (const row of report.rows) {
      const other = normalizedSurface(inbound ? row.sourceId : row.destinationId, inbound);
      const upstream = inbound ? other : site;
      const destination = inbound ? site : other;
      const unit = inbound ? "sessions" : "clicks";
      const id = [upstream, destination, row.language, unit].join(":");
      if (!edges.has(id)) edges.set(id, {
        source: upstream, destination, value: 0, unit, language: row.language,
        basis: "observed", coverage: report.coverage,
        start: report.startDate > range.start ? report.startDate : range.start,
        end: report.endDate < range.end ? report.endDate : range.end,
        observations: []
      });
      const edge = edges.get(id);
      edge.value += row[unit];
      if (!inbound) continue;
      const observation = edge.observations.find((item) => item.medium === row.medium && item.campaign === row.campaign);
      if (observation) observation.value += row.sessions;
      else if (edge.observations.length < 20) edge.observations.push({
        medium: row.medium, campaign: row.campaign, value: row.sessions, unit: "sessions"
      });
    }
  }
  return [...edges.values()];
}

function mergeDestinationArrivals(outbound, arrivals) {
  const edgeKey = ({ source, destination, language }) => `${source}:${destination}:${language}`;
  const arrivalsByKey = new Map(arrivals.map((edge) => [edgeKey(edge), edge]));
  const result = [];
  for (const edge of outbound) {
    const arrival = arrivalsByKey.get(edgeKey(edge));
    if (!arrival || edge.end < arrival.start || arrival.end < edge.start) {
      result.push(edge);
      continue;
    }
    arrival.observations = Array.isArray(arrival.observations) ? arrival.observations : [];
    if (edge.value !== null && edge.value !== undefined) arrival.observations.push({
      value: edge.value, unit: "clicks", basis: "observed", source: edge.source, destination: edge.destination,
      language: edge.language, start: edge.start, end: edge.end
    });
  }
  result.push(...arrivals);
  return result;
}

function sourceHistoryMetrics(sourceHistory, range) {
  const metrics = new Map();
  for (const [source, value] of Object.entries(sourceHistory ?? {})) {
    if (source === SITE) continue;
    const rows = [];
    for (const [name, report] of Object.entries(value ?? {})) {
      if (!report || report.coverage === "unavailable" || !Array.isArray(report.rows)) continue;
      const unit = report.unit;
      if (name === "subscriptionStock") {
        const snapshots = report.rows.filter((row) => Number.isSafeInteger(row.activeSubscriptions))
          .sort((left, right) => `${left.date}|${left.observedAt ?? ""}`.localeCompare(`${right.date}|${right.observedAt ?? ""}`));
        const latest = snapshots.at(-1);
        const previous = snapshots.at(-2);
        if (!latest) continue;
        rows.push({ label: "active-subscriptions", value: latest.activeSubscriptions, unit: "subscriptions",
          category: "growth", coverage: report.coverage, language: "en", start: latest.date, end: latest.date,
          observedAt: latest.observedAt ?? report.observedAt });
        if (previous) rows.push({ label: "subscription-change", value: latest.activeSubscriptions - previous.activeSubscriptions,
          unit: "subscriptions", category: "growth", coverage: report.coverage, language: "en",
          start: previous.date, end: latest.date, observedAt: latest.observedAt, basis: "snapshot-delta" });
        continue;
      }
      if (name === "counterSnapshot") {
        const latestByContent = new Map();
        for (const row of report.rows) {
          if (!Number.isSafeInteger(row.views) || typeof row.contentId !== "string") continue;
          const prior = latestByContent.get(row.contentId);
          if (!prior || `${row.date}|${row.observedAt ?? ""}` > `${prior.date}|${prior.observedAt ?? ""}`) {
            latestByContent.set(row.contentId, row);
          }
        }
        const latestRows = [...latestByContent.values()];
        if (!latestRows.length) continue;
        const total = latestRows.reduce((sum, row) => sum + row.views, 0);
        const latest = latestRows.slice().sort((left, right) => `${left.date}|${left.observedAt ?? ""}`.localeCompare(`${right.date}|${right.observedAt ?? ""}`)).at(-1);
        const earliest = latestRows.reduce((date, row) => row.date < date ? row.date : date, latest.date);
        rows.push({ label: "article-counters", value: total, unit: "views", category: "consumption",
          coverage: earliest === latest.date ? report.coverage : "partial", language: range.language === "all" ? undefined : range.language,
          start: earliest, end: latest.date, observedAt: latest.observedAt ?? report.observedAt });
        continue;
      }
      if (name === "postStats") {
        const snapshots = report.rows.filter((row) => row && (row.webViews === null || Number.isSafeInteger(row.webViews)));
        if (!snapshots.length) continue;
        const known = snapshots.filter(({ webViews }) => Number.isSafeInteger(webViews));
        const value = known.length ? known.reduce((sum, row) => sum + row.webViews, 0) : null;
        const publicationDates = snapshots.map((row) => historyRowDate(row)).filter(isRealIsoDate).sort();
        const observed = snapshots.map((row) => row.observedAt).filter(isCanonicalHistoryInstant).sort().at(-1) ?? report.observedAt;
        const complete = report.coverage === "complete" && known.length === snapshots.length;
        rows.push({ label: "postStats", value, unit: "views", category: "consumption",
          coverage: value === null ? "unknown" : complete ? "complete" : "partial",
          language: range.language === "all" ? undefined : range.language,
          period: "publication-cohort", counter: "lifetime",
          ...(publicationDates.length ? { cohortStart: publicationDates[0], cohortEnd: publicationDates.at(-1) } : {}),
          observedAt: observed });
        continue;
      }
      const field = name === "traffic" ? "views" : name === "outbound" ? "clicks" : name === "verified-signups" ? "value"
        : name === "emailActivity" ? "verifiedClicks"
          : name === "subscriptionSignups" ? "newSubscriptions" : name === "sessions" ? "sessions" : null;
      if (!field) continue;
      const total = report.rows.reduce((sum, row) => Number.isFinite(row[field]) ? sum + row[field] : sum, 0);
      const hasValue = report.rows.some((row) => Number.isFinite(row[field]));
      const emptyCompleteZero = report.measuredZero === true;
      if (!hasValue && !emptyCompleteZero) continue;
      const language = name === "sessions" ? undefined
        : range.language === "all" ? undefined : range.language;
      rows.push({ label: name,
        value: total, unit: name === "emailActivity" ? "clicks" : unit,
        category: ["traffic", "postStats"].includes(name) ? "consumption"
          : ["verified-signups", "subscriptionSignups"].includes(name) ? "growth" : "traffic",
        coverage: report.coverage, language,
        start: range.start, end: range.end, observedAt: report.observedAt });
    }
    if (rows.length) metrics.set(source, rows);
  }
  return metrics;
}

function currentAudienceMetrics(current, range, configurations) {
  const metrics = new Map();
  const currentValues = current?.status === "read" && isObject(current.value?.audienceCurrent)
    ? current.value.audienceCurrent : {};
  for (const [source, value] of Object.entries(currentValues)) {
    if (source === "donde-aprendo-aws" && configurations[source]?.signups === true && range.language === "all") {
      const inventory = value?.inventory;
      if (Number.isSafeInteger(inventory?.verifiedCount) && inventory.verifiedCount >= 0 &&
          typeof inventory.observedAt === "string" && Number.isFinite(Date.parse(inventory.observedAt))) {
        metrics.set(source, [{ label: "verified-account-stock", value: inventory.verifiedCount, unit: "users",
          category: "growth", coverage: "complete", language: "unassigned", observedAt: inventory.observedAt }]);
      }
      continue;
    }
    if (source !== "robot-runner" || configurations[source]?.product !== true) continue;
    const product = value?.product;
    if (!isObject(product)) continue;
    const language = product.language ?? "unassigned";
    if (!includedLanguage(language, range)) continue;
    const rows = [];
    if (Number.isSafeInteger(product.registeredUsers) && product.registeredUsers >= 0) rows.push({
      label: "robot-account-stock", value: product.registeredUsers, unit: "users", category: "growth",
      coverage: "complete", language, observedAt: product.asOf ?? product.generatedAt
    });
    const windows = [["24h", "hours24"], ["72h", "days3"], ["168h", "days7"]];
    const currentInteger = (value) => value === null || value === undefined || value === "N/A" ? null
      : Number.isSafeInteger(value) && value >= 0 ? value : null;
    const currentCost = (value) => value === null || value === undefined || value === "N/A" ? null
      : Number.isFinite(value) && value >= 0 ? value : null;
    const currentCoverage = (value) => value === null ? "unknown" : "complete";
    for (const [window, field] of windows) {
      const value = currentInteger(product.newUsers?.[field]);
      rows.push({ label: `robot-account-creations-${window}`, value, unit: "users", category: "growth",
        coverage: currentCoverage(value), language, observedAt: product.asOf ?? product.generatedAt });
    }
    for (const [window, field] of windows) {
      const value = currentInteger(product.activeUsers?.[field]);
      rows.push({ label: `robot-account-activity-${window}`, value, unit: "users", category: "traffic",
        coverage: currentCoverage(value), language, observedAt: product.asOf ?? product.generatedAt });
    }
    for (const [window, field] of windows) {
      const value = currentCost(product.bedrockCostUsd?.[field]);
      rows.push({ label: `robot-bedrock-cost-${window}`, value, unit: "usd", category: "consumption",
        coverage: currentCoverage(value), language, observedAt: product.asOf ?? product.generatedAt });
    }
    if (rows.length) metrics.set(source, rows);
  }
  return metrics;
}

function ownerContentMetrics(owner, range) {
  const metrics = new Map();
  const observations = owner?.status === "read" && Array.isArray(owner.value?.observations)
    ? owner.value.observations : [];
  const units = {
    "article-views": "views", "post-impressions": "impressions", "members-reached": "members",
    clicks: "clicks", followers: "followers", sales: "sales", learners: "learners"
  };
  for (const observation of observations) {
    if (observation?.metric !== "content-performance" || !isObject(observation) ||
        !includedLanguage(observation.language, range)) continue;
    const hasStart = isRealIsoDate(observation.startDate);
    const hasEnd = isRealIsoDate(observation.endDate);
    if (hasStart !== hasEnd) continue;
    const observationDate = contentObservationCalendarDate(observation);
    if (!observationDate || hasEnd && observationDate < observation.endDate) continue;
    if (hasStart && (observation.endDate < range.start || observation.startDate > range.end)) continue;
    if (!hasStart && (observationDate < range.start || observationDate > range.end)) continue;
    const source = Object.hasOwn(LABELS, observation.sourceId) ? observation.sourceId : "other-external";
    if (!metrics.has(source)) metrics.set(source, []);
    metrics.get(source).push({
      label: observation.measure, value: observation.value, unit: units[observation.measure] ?? observation.measure,
      category: "exposure", language: observation.language, coverage: observation.coverage,
      ...(hasStart ? { start: observation.startDate, end: observation.endDate } : {}), observedAt: observation.observedAt
    });
  }
  return metrics;
}

function indirectEdges(inbound, outbound, facts, range) {
  const sessions = facts.sessions.rows.reduce((sum, row) => sum + row.sessions, 0);
  const incoming = sumBy(inbound, ({ source }) => source, "value");
  const outgoing = sumBy(outbound, ({ destination }) => destination, "value");
  const incomingTotal = [...incoming.values()].reduce((sum, value) => sum + value, 0);
  const canEstimate = range.language === "all" && Number.isSafeInteger(sessions) && sessions > 0 &&
    incomingTotal <= sessions && [facts.inbound, facts.outbound, facts.sessions]
      .every(({ status }) => status === "complete");
  return [...incoming].flatMap(([source, incomingSessions]) => [...outgoing].map(([destination, clicks]) => {
    const available = canEstimate && Number.isSafeInteger(clicks);
    const rate = available ? clicks / sessions : null;
    return {
      source, destination, via: SITE, value: available ? incomingSessions * rate : null,
      unit: "clicks", basis: "estimated", language: range.language,
      start: range.start, end: range.end, status: available ? "estimated" : "unknown",
      denominator: facts.sessions.status === "complete" && range.language === "all" ? sessions : null, rate,
      assumption: available ? "site-average-clicks-per-session" : "missing-compatible-cohort"
    };
  }));
}

function dailySeries(facts, range) {
  const metrics = [
    ["views", facts.traffic, "views"],
    ["sessions", range.language === "all" ? facts.sessions : facts.inbound, "sessions"],
    ["clicks", facts.outbound, "clicks"]
  ].map(([key, report, unit]) => [key, report, sumBy(report.rows, ({ date }) => date, unit)]);
  const result = [];
  for (let date = range.start; date <= range.end; date = addDays(date, 1)) {
    const row = { date, coverage: {} };
    for (const [unit, report, sums] of metrics) {
      const coverage = report.days.get(date) ?? "unknown";
      row.coverage[unit] = coverage;
      row[unit] = sums.get(date) ?? (coverage === "complete" ? 0 : null);
    }
    result.push(row);
    if (date === range.end) break;
  }
  return result;
}

function graphNodes(publicObject, publicSummary, series, coverage, range, historyMetrics = new Map(), currentMetrics = new Map(), ownerMetrics = new Map()) {
  const groups = publicObject.status === "read" ? publicObject.value?.groups : null;
  const reachResults = Array.isArray(groups?.contentReach?.results) ? groups.contentReach.results : [];
  // V2 publishes one row per format.  Keep the article node on the article
  // row; selecting the combined row would incorrectly label recording and
  // attendance contributions as article views.
  const reach = reachResults.find((row) => row.period === "total" && row.language === range.language &&
    (row.format === undefined || row.format === "articles"));
  const recordedFormats = new Set(["recordings", "attendance"]);
  const recordedMetrics = [...recordedFormats].flatMap((format) => {
    const row = reachResults.find((candidate) => candidate.period === "total" && candidate.language === range.language &&
      candidate.format === format);
    if (!row) return [];
    const contributions = Array.isArray(row.contributions) ? row.contributions : [];
    const observedAt = contributions.map((item) => item?.observedAt).filter((value) => typeof value === "string").sort().at(-1);
    const dated = contributions.filter((item) => isRealIsoDate(item?.startDate) && isRealIsoDate(item?.endDate));
    const start = dated.length ? dated.reduce((value, item) => item.startDate < value ? item.startDate : value, dated[0].startDate) : undefined;
    const end = dated.length ? dated.reduce((value, item) => item.endDate > value ? item.endDate : value, dated[0].endDate) : undefined;
    return [{
      label: row.format, format: row.format, value: row.value, unit: row.unit,
      language: row.language, category: "consumption", coverage: row.coverage,
      ...(start && end ? { start, end } : {}), ...(observedAt ? { observedAt } : {})
    }];
  });
  const searchRecords = range.language === "es" ? [] : Object.entries(groups?.articleSearchClicks?.records ?? {})
    .filter(([, row]) => row?.publication?.id === "simple-aws" && row.publication.language === "en" &&
      Number.isSafeInteger(row.clicks) && row.clicks >= 0 &&
      isRealIsoDate(row.startDate) && isRealIsoDate(row.endDate) && row.startDate <= row.endDate);
  const search = searchRecords.find(([, row]) => row.startDate === range.start && row.endDate === range.end)?.[1];
  const searchContext = search || searchRecords.find(([period]) => period === "30d")?.[1] || searchRecords[0]?.[1];
  const nodes = Object.entries(LABELS).map(([id, label]) => {
    const metrics = (reach?.contributions ?? []).filter((row) => row.sourceId === id &&
      (publicSummary || !Object.hasOwn(row, "windows")))
      .map((row) => ({
        label: "Vistas de artículos", value: row.views, unit: "views", language: row.language,
        category: "consumption", coverage: row.views === null ? "unknown" : row.partial ? "partial" : "complete",
        ...row.startDate && row.endDate ? { start: row.startDate, end: row.endDate } : {},
        ...Array.isArray(row.windows) ? { windows: row.windows } : {},
        observedAt: row.observedAt
      }));
    if (id === SITE) {
      for (const [name, unit, family] of [["Vistas del sitio", "views", "traffic"],
        ["Sesiones", "sessions", range.language === "all" ? "sessions" : "inbound"],
        ["Clics externos", "clicks", "outbound"]]) {
        const values = series.map((day) => day[unit]).filter(Number.isFinite);
        metrics.push({ label: name, value: values.length ? values.reduce((sum, value) => sum + value, 0) : null,
          unit, category: unit === "views" ? "consumption" : "traffic", coverage: coverage[family], ...range });
      }
    }
    if (id === "simple-aws" && range.language !== "es" && groups?.newsletter?.publication?.id === id &&
        groups.newsletter.publication.language === "en" && Number.isSafeInteger(groups.newsletter.subscribers) &&
        groups.newsletter.subscribers >= 0) {
      metrics.push({ label: "Suscripciones activas", value: groups.newsletter.subscribers, unit: "subscriptions",
        category: "growth", language: "en", coverage: "complete", observedAt: groups.newsletter.collectedAt });
    }
    if (id === "simple-aws" && searchContext) {
      metrics.push({ label: "Clics desde Google Search", value: searchContext.clicks, unit: "clicks",
        category: "traffic", language: "en", coverage: "complete", start: searchContext.startDate,
        end: searchContext.endDate, timeZone: searchContext.timeZone, observedAt: searchContext.collectedAt });
    }
    if (id === "talks") metrics.push(...recordedMetrics);
    const measured = historyMetrics.get(id) ?? [];
    const currentMeasured = currentMetrics.get(id) ?? [];
    const privateMeasured = ownerMetrics.get(id) ?? [];
    metrics.push(...measured, ...currentMeasured, ...privateMeasured);
    return { id, label, metrics };
  });
  return { nodes, searchClick: search ? {
    source: "search", destination: "simple-aws", value: search.clicks, unit: "clicks", language: "en",
    basis: "observed", coverage: "complete", start: range.start, end: range.end, report: "search-console",
    timeZone: search.timeZone, observedAt: search.collectedAt
  } : null };
}

function respond(statusCode, payload, method, metadata = {}) {
  const headers = { "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": metadata.private ? "private,no-store" : "no-store" };
  if (metadata.etag) headers.ETag = metadata.etag;
  if (metadata.modifiedAt) headers["Last-Modified"] = new Date(metadata.modifiedAt).toUTCString();
  if (statusCode === 405) headers.Allow = "GET, HEAD";
  return { statusCode, headers, body: method === "HEAD" ? "" : JSON.stringify(payload) };
}

function statusResponse(status, method) {
  if (status === "missing") return respond(404, { error: "not-found" }, method);
  if (status === "too-large") return respond(413, { error: "object-too-large" }, method);
  return respond(503, { error: "private-data-unavailable" }, method);
}

function ownerDescriptor(record) {
  if (record.status !== "read") return { status: record.status };
  return { status: "read", value: record.value };
}

function ownerConfiguration(input, current) {
  const value = input?.value;
  return {
    curated: value?.curated,
    audienceReach: value?.audienceReach,
    sources: value?.sources,
    newsletter: value?.newsletter,
    articleInventory: value?.schemaVersion === 15 && current?.status === "read"
      ? withConfirmedArticleDestinations(value, current.value?.groups?.articles) : value?.articleInventory
  };
}

function selectedHistoryConfiguration(input) {
  if (!isObject(input?.value?.audienceHistory)) return {};
  try {
    const selected = validateAudienceHistorySelection(input.value.audienceHistory);
    if (selected["simple-aws"]?.beehiiv === true && isObject(input.value.newsletter)) {
      selected["simple-aws"] = {
        ...selected["simple-aws"], publicationId: input.value.newsletter.publicationId,
        language: input.value.newsletter.language
      };
    }
    return selected;
  } catch {
    return {};
  }
}

async function readHistorySource(bucket, prefix, source, configuration, keys, selection, abortSignal) {
  const months = [];
  for (let offset = 0; offset < keys.length; offset += 3) {
    const batch = await Promise.all(keys.slice(offset, offset + 3).map(async (month) => {
      const object = await readObject(bucket, historyKey(prefix, source, month), MAX_MONTH_BYTES, abortSignal);
      if (object.status === "read") {
        if (source === SITE) {
          if (!selection || object.value?.scopeId !== personalAnalyticsScopeFingerprint(selection) ||
              object.value.timeZone !== selection.timeZone || !validatePersonalHistory(object.value, month)) {
            object.status = !selection || object.value?.scopeId !== personalAnalyticsScopeFingerprint(selection)
              ? "incompatible" : "unavailable";
          }
        } else {
          const compatible = readCompatibleHistoryReports(object.value, source, month, configuration);
          object.status = compatible.status;
          object.reports = compatible.reports;
        }
      }
      return { month, object };
    }));
    months.push(...batch);
  }
  return months;
}

function localDate(value, timeZone) {
  if (isRealIsoDate(value)) return value;
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value)) || typeof timeZone !== "string") return null;
  try {
    return new Intl.DateTimeFormat("sv-SE", {
      timeZone, year: "numeric", month: "2-digit", day: "2-digit"
    }).format(new Date(Date.parse(value)));
  } catch {
    return null;
  }
}

function normalizedContentPath(value) {
  if (typeof value !== "string" || value.length === 0) return null;
  try {
    const parsed = new URL(value);
    const path = parsed.pathname;
    return path.length > 1 ? path.replace(/\/+$/, "") || "/" : path;
  } catch {
    if (!value.startsWith("/")) return null;
    return value.length > 1 ? value.replace(/\/+$/, "") || "/" : value;
  }
}

function normalizedContentUrl(value) {
  if (typeof value !== "string" || value.length === 0) return null;
  try {
    const parsed = new URL(value);
    const path = parsed.pathname.length > 1 ? parsed.pathname.replace(/\/+$/, "") || "/" : parsed.pathname;
    return `${parsed.protocol.toLowerCase()}//${parsed.host.toLowerCase()}${path}`;
  } catch {
    return null;
  }
}

function forecastActivityPublications(activity, configuration) {
  if (!["article", "newsletter"].includes(activity.type)) return [];
  const { surface, language } = activity;
  const verified = new Map();
  for (const publication of configuration.articleInventory?.publications ?? []) {
    if (publication.sourceId !== surface || publication.language !== language || typeof publication.publishedAt !== "string") continue;
    const url = normalizedContentUrl(publication.url);
    if (!url) continue;
    const prior = verified.get(url);
    if (!prior || publication.publishedAt < prior.publishedAt) verified.set(url, publication);
  }
  return [...verified.values()];
}

function activityWindows(activities, configuration, horizon, now) {
  const intervals = [];
  for (const activity of activities) {
    const source = activity.surface;
    const ga4 = configuration?.audienceHistory?.[source]?.ga4;
    const timeZone = ga4?.timeZone;
    if (!isObject(ga4) || typeof timeZone !== "string") continue;
    for (const publication of forecastActivityPublications(activity, configuration)) {
      const start = localDate(publication.publishedAt, timeZone);
      if (!start) continue;
      const end = addDays(start, horizon - 1);
      const recordedSince = ga4.backfillSince ?? ga4.historyRecordedSince ?? ga4.recordedSince;
      const closedEnd = addDays(dateInZone(now, timeZone), -3);
      if (start < recordedSince || end > closedEnd) continue;
      intervals.push({ source, start, end });
    }
  }
  return intervals;
}

function sourceHistoryVersions(sourceMonths) {
  return Object.fromEntries(Object.entries(sourceMonths).map(([source, months]) => [source, {
    months: months.map(({ month, object }) => ({
      month, status: object.status, etag: object.etag, updatedAt: object.modifiedAt
    })),
    reports: { traffic: months.map(({ month, object }) => {
      const report = object.status === "read" ? object.reports?.traffic : null;
      return report?.status === "read"
        ? { month, status: report.value.status, startDate: report.value.startDate,
          endDate: report.value.endDate, observedAt: report.value.observedAt,
          ...(report.value.timeZone ? { timeZone: report.value.timeZone } : {}),
          ...(report.value.partialDays ? { partialDays: report.value.partialDays } : {}) }
        : { month, status: report?.status ?? object.status };
    }) }
  }]));
}

function indexForecastHistory(sourceMonths) {
  const indexed = new Map();
  for (const [source, months] of sourceMonths) {
    const sourceIndex = new Map();
    for (const [month, monthObject] of months) {
      const stored = monthObject?.object ?? monthObject;
      const traffic = stored?.status === "read" ? stored.reports?.traffic : null;
      const outbound = stored?.status === "read" ? stored.reports?.outbound : null;
      const trafficRows = new Map();
      const outboundRows = new Map();
      if (traffic?.status === "read") {
        for (const row of traffic.value.rows ?? []) {
          const key = `${normalizedContentPath(row.path) ?? ""}|${row.language}`;
          const values = trafficRows.get(key) ?? new Map();
          values.set(row.date, (values.get(row.date) ?? 0) + row.views);
          trafficRows.set(key, values);
        }
      }
      if (outbound?.status === "read") {
        for (const row of outbound.value.rows ?? []) {
          const key = `${normalizedContentPath(row.path) ?? ""}|${row.language}|${row.destinationId}`;
          const values = outboundRows.get(key) ?? new Map();
          values.set(row.date, (values.get(row.date) ?? 0) + row.clicks);
          outboundRows.set(key, values);
        }
      }
      sourceIndex.set(month, { stored, traffic, outbound, trafficRows, outboundRows });
    }
    indexed.set(source, sourceIndex);
  }
  return indexed;
}

function ownerForecastRows(owner) {
  return owner?.status === "read" && Array.isArray(owner.value?.observations)
    ? owner.value.observations.filter((row) => row?.metric === "content-performance" && row.measure === "article-views")
    : [];
}

function ownerCohort(row, publication, horizon) {
  if (!isRealIsoDate(row?.startDate) || !isRealIsoDate(row?.endDate)) {
    return { status: "unknown", reason: "undated-native-counter" };
  }
  if (!contentObservationDateCompatible(row)) {
    return { status: "unknown", reason: "observed-before-interval-end" };
  }
  if (!publication) return { status: "unknown", reason: "publication-date-unknown" };
  const timeZone = typeof row.timeZone === "string" ? row.timeZone : "UTC";
  const start = localDate(publication.publishedAt, timeZone);
  if (!start) return { status: "unknown", reason: "publication-date-invalid" };
  const expectedEnd = addDays(start, horizon - 1);
  if (row.startDate !== start || row.endDate !== expectedEnd) {
    return { status: "unknown", reason: "age-window-mismatch", startDate: row.startDate, endDate: row.endDate };
  }
  if (row.coverage !== "complete") return { status: "partial", reason: "observation-partial" };
  if (!Number.isSafeInteger(row.value) || row.value < 0) return { status: "unknown", reason: "value-invalid" };
  return { status: "complete", value: row.value, unit: "views", startDate: row.startDate, endDate: row.endDate,
    observedAt: row.observedAt, source: row.source, evidence: row.evidence };
}

function historyCohort(months, source, configuration, publication, horizon, now) {
  const ga4 = configuration?.audienceHistory?.[source]?.ga4;
  const timeZone = ga4?.timeZone;
  const start = localDate(publication?.publishedAt, timeZone);
  if (!start) return { status: "unknown", reason: "publication-date-invalid" };
  const end = addDays(start, horizon - 1);
  const recordedSince = ga4?.backfillSince ?? ga4?.historyRecordedSince ?? ga4?.recordedSince;
  if (!isRealIsoDate(recordedSince) || start < recordedSince) {
    return { status: "unknown", reason: "before-history", startDate: start, endDate: end };
  }
  const closedEnd = addDays(dateInZone(now, timeZone), -3);
  if (end > closedEnd) {
    return { status: "unknown", reason: "immature-window", startDate: start, endDate: end,
      closedEnd };
  }
  const path = normalizedContentPath(publication.url);
  if (!path) return { status: "unknown", reason: "content-path-invalid" };
  let total = 0;
  let status = "complete";
  let observedAt;
  const qualifications = new Set();
  const daySpecificQualifications = new Set(["partial-day-overlap", "missing-host-coverage"]);
  for (let date = start; date <= end; date = addDays(date, 1)) {
    const monthObject = months.get(date.slice(0, 7));
    const stored = monthObject?.stored ?? monthObject?.object ?? monthObject;
    const report = monthObject?.traffic ?? (stored?.status === "read" ? stored.reports?.traffic : null);
    if (!report || report.status !== "read") {
      status = stored?.status === "missing" ? "unknown" : "partial";
      continue;
    }
    const value = report.value;
    if (value.status !== "complete" || date < value.startDate || date > value.endDate ||
        (value.partialDays ?? []).includes(date)) {
      status = "partial";
      continue;
    }
    observedAt = observedAt && observedAt > value.observedAt ? observedAt : value.observedAt;
    const partialDays = value.partialDays ?? [];
    for (const qualification of value.qualifications ?? []) {
      if (!daySpecificQualifications.has(qualification) || partialDays.includes(date)) {
        qualifications.add(qualification);
      }
    }
    const rowKey = `${path}|${publication.language}`;
    const rowsByDate = monthObject?.trafficRows?.get(rowKey) ?? new Map();
    total += rowsByDate.get(date) ?? 0;
  }
  if (qualifications.size > 0 && status === "complete") status = "partial";
  return {
    status, ...(status === "complete" ? { value: total, unit: "views" } : {}),
    startDate: start, endDate: end, observedAt,
    ...(qualifications.size ? { qualifications: [...qualifications] } : {}), source: "ga4", path
  };
}

function historyOutboundRates(months, source, configuration, publication, horizon, now) {
  const ga4 = configuration?.audienceHistory?.[source]?.ga4;
  const timeZone = ga4?.timeZone;
  const start = localDate(publication?.publishedAt, timeZone);
  if (!start || addDays(start, horizon - 1) > addDays(dateInZone(now, timeZone), -3)) return null;
  const end = addDays(start, horizon - 1);
  const path = normalizedContentPath(publication.url);
  if (!path) return null;
  const totals = new Map();
  let denominator = 0;
  const daySpecificQualifications = new Set(["partial-day-overlap", "missing-host-coverage"]);
  for (let date = start; date <= end; date = addDays(date, 1)) {
    const month = months.get(date.slice(0, 7));
    const traffic = month?.traffic;
    const outbound = month?.outbound;
    const trafficValue = traffic?.value;
    const outboundValue = outbound?.value;
    const validReportDay = (report, value) => report?.status === "read" && value?.status === "complete" &&
      date >= value.startDate && date <= value.endDate && !(value.partialDays ?? []).includes(date) &&
      !(value.qualifications ?? []).some((qualification) =>
        !daySpecificQualifications.has(qualification) || (value.partialDays ?? []).includes(date));
    if (!validReportDay(traffic, trafficValue) || !validReportDay(outbound, outboundValue)) return null;
    const views = month.trafficRows?.get(`${path}|${publication.language}`)?.get(date) ?? 0;
    denominator += views;
    for (const [key, rows] of month.outboundRows ?? []) {
      if (!key.startsWith(`${path}|${publication.language}|`)) continue;
      const destinationId = key.slice(`${path}|${publication.language}|`.length);
      const value = rows.get(date) ?? 0;
      const destination = normalizedSurface(destinationId, false);
      const prior = totals.get(destination) ?? 0;
      totals.set(destination, prior + value);
    }
  }
  return denominator > 0 ? { clicks: totals, views: denominator } : null;
}

function forecastBaselines(activities, owner, configuration, sourceIndexes, horizon, now) {
  const ownerRows = ownerForecastRows(owner);
  const attendanceRows = owner?.status === "read" && Array.isArray(owner.value?.observations)
    ? owner.value.observations.filter((row) => row?.metric === "talk-attendance") : [];
  const attendance = new Map();
  for (const row of attendanceRows) {
    if (row.deliveryIds.length !== 1) continue;
    const id = row.deliveryIds[0];
    if (!attendance.has(id) || row.observedAt > attendance.get(id).observedAt) attendance.set(id, row);
  }
  const delivered = (configuration.curated?.talks ?? []).filter((talk) => talk.status === "delivered");
  const baselines = new Map();
  for (const activity of activities) {
    const { surface: source, language } = activity;
    if (activity.type === "talk") {
      const selectedIds = activity.deliveryIds ?? (activity.deliveryId ? [activity.deliveryId] : null);
      const candidates = delivered.filter((talk) => talk.language === language && (selectedIds
        ? selectedIds.includes(talk.id) : activity.mode && talk.delivery?.mode === activity.mode));
      const samples = [];
      const exclusions = [];
      for (const talk of candidates) {
        const observation = attendance.get(talk.id);
        if (observation?.coverage === "complete") {
          samples.push({ contentId: talk.id, value: observation.count, unit: "attendances", mode: talk.delivery?.mode,
            startDate: talk.delivery?.earliest, endDate: talk.delivery?.latest,
            observedAt: observation.observedAt, source: observation.source, evidence: observation.evidence });
        } else {
          exclusions.push({ contentId: talk.id, reason: observation ? "observation-partial" : "missing-attendance" });
        }
      }
      const sum = samples.reduce((total, sample) => total + sample.value, 0);
      const incompleteSelection = selectedIds && samples.length < selectedIds.length;
      const value = !samples.length ? null : selectedIds ? sum : sum / samples.length;
      baselines.set(activity.id, {
        value, status: samples.length ? incompleteSelection ? "partial" : "complete" : "unknown",
        unit: "attendances", sampleSize: samples.length,
        evidence: { horizon, mode: activity.mode ?? null, samples, exclusions }
      });
      continue;
    }
    const publications = forecastActivityPublications(activity, configuration);
    const samples = [];
    const exclusions = [];
    const outboundClicks = new Map();
    let comparableViews = 0;
    let outboundSampleSize = 0;
    const candidates = publications.length ? publications : [null];
    for (const publication of candidates) {
      const contentId = publication?.url;
      const normalizedId = normalizedContentUrl(contentId);
      const matchingRows = ownerRows.filter((row) => row.sourceId === source && row.language === language &&
        (!normalizedId || normalizedContentUrl(row.contentId) === normalizedId));
      const ownerResults = matchingRows.map((row) => ({ row, result: ownerCohort(row, publication, horizon) }));
      const ownerCandidates = ownerResults
        .filter(({ result }) => result.reason !== "undated-native-counter")
        .sort((left, right) => Date.parse(right.row.observedAt) - Date.parse(left.row.observedAt));
      const latestOwner = ownerCandidates.find(({ result }) => ["complete", "partial"].includes(result.status));
      if (latestOwner?.result.status === "complete") {
        samples.push({ ...latestOwner.result, contentId: latestOwner.row.contentId, source: "owner" });
        continue;
      }
      if (ownerResults.some(({ result }) => result.reason === "undated-native-counter")) {
        exclusions.push({ contentId, reason: "undated-native-counter" });
      }
      if (latestOwner) {
        exclusions.push({ contentId, reason: latestOwner.result.reason ?? latestOwner.result.status });
      }
      const sourceConfig = configuration?.audienceHistory?.[source];
      const months = sourceIndexes.get(source);
      if (publication && isObject(sourceConfig?.ga4)) {
        const history = historyCohort(months ?? new Map(), source, configuration, publication, horizon, now);
        if (history.status === "complete") {
          samples.push({ ...history, contentId });
          const outbound = historyOutboundRates(months, source, configuration, publication, horizon, now);
          if (outbound) {
            comparableViews += outbound.views;
            outboundSampleSize += 1;
            for (const [destination, clicks] of outbound.clicks) {
              outboundClicks.set(destination, (outboundClicks.get(destination) ?? 0) + clicks);
            }
          }
          continue;
        }
        exclusions.push({ contentId, reason: history.reason ?? history.status,
          startDate: history.startDate, endDate: history.endDate });
      } else if (publication) {
        exclusions.push({ contentId,
          reason: sourceConfig?.hashnode === true ? "cumulative-counter-not-age-aligned" : "missing-dated-cohort" });
      } else if (ownerResults.length === 0) {
        exclusions.push({ reason: "missing-comparable-content" });
      }
      for (const { result } of ownerCandidates) {
        if (result !== latestOwner?.result && result.status !== "complete") {
          exclusions.push({ contentId, reason: result.reason ?? result.status });
        }
      }
    }
    const status = samples.length > 0 ? "complete"
      : exclusions.some(({ reason }) => ["partial", "history-unavailable", "observation-partial"].includes(reason))
        ? "partial" : "unknown";
    const value = samples.length ? samples.reduce((sum, item) => sum + item.value, 0) / samples.length : null;
    const rates = [...outboundClicks].map(([destination, clicks]) => ({
      destination, value: clicks / comparableViews, status: "complete",
      unit: "clicks-per-view", inputUnit: "views", outputUnit: "clicks", sampleSize: outboundSampleSize,
      numerator: clicks, denominator: comparableViews, source: "ga4"
    }));
    baselines.set(activity.id, {
      value, status, unit: "views", sampleSize: samples.length,
      evidence: { horizon, sampleSize: samples.length, exclusionCount: exclusions.length,
        truncated: samples.length > 100 || exclusions.length > 100,
        samples: samples.slice(0, 100), exclusions: exclusions.slice(0, 100),
        ...(rates.length ? { outboundRates: rates } : {}) }
    });
  }
  return baselines;
}

function observedForecastAssumptions(activities, baselines, horizon) {
  const assumptions = [];
  for (const activity of activities) {
    const baseline = baselines.get(activity.id);
    for (const rate of baseline?.evidence?.outboundRates ?? []) {
      assumptions.push({ activityId: activity.id, horizon, kind: "traffic-rate", source: activity.surface,
        destination: rate.destination, value: rate.value, inputUnit: "views", outputUnit: "clicks",
        evidence: "Observed GA4 outbound clicks over the matching article-age cohort", basis: "observed-ga4" });
    }
  }
  return assumptions;
}

async function handleForecast(method, privateBucket, siteBucket, abortSignal, query) {
  const inputKey = envKey("AUDIENCE_INPUT_KEY", DEFAULT_INPUT_KEY);
  const currentKey = envKey("AUDIENCE_CURRENT_KEY", KEY_CURRENT);
  const historyPrefix = envKey("AUDIENCE_HISTORY_PREFIX", KEY_HISTORY);
  if (method === "HEAD") {
    const current = await readObject(privateBucket, currentKey, MAX_SNAPSHOT_BYTES, abortSignal);
    return respond(200, null, method, { ...current, private: true });
  }
  const [input, current] = await Promise.all([
    readObject(siteBucket, inputKey, MAX_SNAPSHOT_BYTES, abortSignal),
    readObject(privateBucket, currentKey, MAX_SNAPSHOT_BYTES, abortSignal)
  ]);
  if (input.status !== "read") return statusResponse(input.status, method);
  const ownerRecord = await readOwnerInput(privateBucket, OWNER_INPUTS_KEY, input, abortSignal);
  const configuration = ownerConfiguration(input, current);
  const owner = ownerDescriptor(ownerRecord);
  const ownerDocument = owner.status === "read" ? owner.value : {};
  const allActivities = forecastActivities(ownerDocument, configuration);
  const audienceHistory = selectedHistoryConfiguration(input);
  const forecastConfiguration = { ...configuration, audienceHistory };
  const activities = allActivities.filter((activity) =>
    (query.language === "all" || activity.language === query.language) &&
    (query.surface === undefined || activity.surface === query.surface));
  const now = new Date();
  const intervals = activityWindows(activities, forecastConfiguration, query.horizon, now);
  const sourceMonths = new Map();
  const sourceSet = new Set(intervals.map(({ source }) => source));
  // readHistorySource already limits each source to three requests in flight.
  // Keep sources sequential here so a broad all-language/year request cannot
  // multiply that bound across every configured property.
  for (const source of sourceSet) {
    const keys = forecastMonthKeys(intervals.filter((interval) => interval.source === source));
    const months = await readHistorySource(privateBucket, historyPrefix, source,
      audienceHistory[source], keys, undefined, abortSignal);
    sourceMonths.set(source, new Map(months.map((item) => [item.month, item])));
  }
  const historyIndexes = indexForecastHistory(sourceMonths);
  const baselines = forecastBaselines(activities, owner, forecastConfiguration, historyIndexes, query.horizon, now);
  const observedAssumptions = observedForecastAssumptions(activities, baselines, query.horizon);
  const response = { query, ...calculateForecast({ query, activities, owner: ownerDocument, baselines, observedAssumptions }) };
  response.versions = {
    input: { etag: input.etag, updatedAt: input.modifiedAt, status: input.status },
    current: { etag: current.etag, updatedAt: current.modifiedAt, status: current.status },
    ownerInputs: { etag: ownerRecord.etag, updatedAt: ownerRecord.modifiedAt, status: ownerRecord.status },
    history: sourceHistoryVersions(Object.fromEntries([...sourceMonths].map(([source, months]) =>
      [source, [...months.values()]])))
  };
  response.limits = { maxMonthBytes: MAX_MONTH_BYTES, maxRows: 10_000,
    historyMonthsRead: [...sourceMonths.values()].reduce((sum, months) => sum + months.size, 0) };
  return respond(200, response, method, { ...current, private: true });
}

function sourceHistoryPayload(sourceMonths, sourceConfigurations, range) {
  const sourceHistory = {};
  const sourceVersions = {};
  for (const [source, months] of Object.entries(sourceMonths)) {
    if (source === SITE) continue; // Personal traffic already has its own daily series and receipts.
    const reports = configuredHistoryReports(source, sourceConfigurations[source]);
    sourceHistory[source] = {};
    sourceVersions[source] = { months: months.map(({ month, object }) => ({
      month, status: object.status, etag: object.etag, updatedAt: object.modifiedAt
    })), reports: {} };
    for (const name of reports) {
      const report = sourceHistoryReport(months, source, name, range, sourceConfigurations[source]);
      sourceHistory[source][name] = report;
      sourceVersions[source].reports[name] = report.receipts ?? [];
    }
  }
  return { sourceHistory, sourceVersions };
}

function historyPageVersion(source, name, range, months, inputEtag) {
  return createHash("sha256").update(JSON.stringify([
    source, name, range, inputEtag, months.map(({ month, object }) => [
      month, object.status, object.etag, object.reports?.[name]?.status
    ])
  ])).digest("hex");
}

function historyPage(rows, offset, version) {
  let next = offset;
  let bytes = 0;
  while (next < rows.length && next < offset + HISTORY_PAGE_ROWS) {
    const size = Buffer.byteLength(JSON.stringify(rows[next])) + 1;
    if (next > offset && bytes + size > HISTORY_PAGE_BYTES) break;
    bytes += size;
    next += 1;
  }
  return {
    rows: rows.slice(offset, next),
    page: { totalRows: rows.length, nextOffset: next < rows.length ? next : null, version }
  };
}

function paginateSourceHistory(history, sourceMonths, range, inputEtag) {
  return Object.fromEntries(Object.entries(history).map(([source, reports]) => [source,
    Object.fromEntries(Object.entries(reports).map(([name, report]) => {
      if (report.rows.length === 0) return [name, report];
      const version = historyPageVersion(source, name, range, sourceMonths[source], inputEtag);
      const first = historyPage(report.rows, 0, version);
      return [name, first.page.nextOffset === null ? report : { ...report, ...first }];
    }))
  ]));
}

async function handleHistoryPage(privateBucket, historyPrefix, input, range, cursor, abortSignal) {
  const { source, report, offset, version } = cursor;
  const configuration = selectedHistoryConfiguration(input);
  if (!Object.hasOwn(configuration, source) || source === SITE ||
      !configuredHistoryReports(source, configuration[source]).includes(report)) {
    return respond(400, { error: "invalid-history-report" }, "GET", { private: true });
  }
  const months = await readHistorySource(privateBucket, historyPrefix, source, configuration[source],
    monthKeys(range.start, range.end), undefined, abortSignal);
  if (historyPageVersion(source, report, range, months, input.etag) !== version) {
    return respond(409, { error: "history-changed" }, "GET", { private: true });
  }
  const data = sourceHistoryReport(months, source, report, range, configuration[source]);
  if (offset >= data.rows.length) {
    return respond(400, { error: "invalid-history-offset" }, "GET", { private: true });
  }
  return respond(200, historyPage(data.rows, offset, version), "GET", { private: true });
}

async function readOwnerInput(bucket, key, protectedInput, abortSignal, { allowHistorical = true } = {}) {
  const record = await readObject(bucket, key, MAX_OWNER_INPUTS_BYTES, abortSignal);
  if (record.status !== "read") return record;
  try {
    validateOwnerInputs(record.value, { ...ownerConfiguration(protectedInput), allowHistorical }, new Date());
    return record;
  } catch {
    return { status: "unavailable" };
  }
}

function ownerPayload(owner, configuration) {
  return {
    input: owner.value,
    etag: owner.etag,
    catalog: { ...ownerCatalog(configuration), forecastActivities: forecastActivities({}, configuration) }
  };
}

function isPreconditionFailure(error) {
  return ["PreconditionFailed", "ConditionalRequestConflict"].includes(error?.name) ||
    ["PreconditionFailed", "ConditionalRequestConflict"].includes(error?.Code) ||
    [409, 412].includes(error?.$metadata?.httpStatusCode);
}

async function handleOwnerInputs(event, method, bucket, protectedBucket, abortSignal) {
  const key = OWNER_INPUTS_KEY;
  const protectedKey = envKey("AUDIENCE_INPUT_KEY", DEFAULT_INPUT_KEY);
  const protectedInput = await readObject(protectedBucket, protectedKey, MAX_SNAPSHOT_BYTES, abortSignal);
  if (protectedInput.status !== "read") return statusResponse(protectedInput.status, method);
  const currentConfig = async () => ownerConfiguration(protectedInput,
    protectedInput.value?.schemaVersion === 15
      ? await readObject(bucket, envKey("AUDIENCE_CURRENT_KEY", KEY_CURRENT), MAX_SNAPSHOT_BYTES, abortSignal) : null);
  const owner = method === "GET" || method === "HEAD"
    ? await readOwnerInput(bucket, key, protectedInput, abortSignal)
    : { status: "missing" };

  if (method === "GET" || method === "HEAD") {
    if (owner.status !== "read") return statusResponse(owner.status, method);
    if (method === "HEAD") return respond(200, {}, method, owner);
    return respond(200, ownerPayload(owner, await currentConfig()), method, owner);
  }
  if (method !== "PUT") return respond(405, { error: "method-not-allowed" }, method);
  if (!exactOrigin(event)) return respond(403, { error: "origin-not-allowed" }, method);
  const parsed = parseJsonBody(event);
  if (!parsed || !parsed.value || typeof parsed.value !== "object" || Array.isArray(parsed.value)) {
    return respond(400, { error: "invalid-json" }, method);
  }
  const ifMatch = requestHeader(event, "if-match");
  const ifNoneMatch = requestHeader(event, "if-none-match");
  if ((ifMatch === undefined) === (ifNoneMatch === undefined)) {
    return respond(400, { error: "invalid-precondition" }, method);
  }
  if (ifNoneMatch !== undefined && ifNoneMatch !== "*") return respond(400, { error: "invalid-precondition" }, method);
  if (ifMatch !== undefined && (!/^"[^"\r\n]+"$/.test(ifMatch) || ifMatch.startsWith("W/"))) {
    return respond(400, { error: "invalid-precondition" }, method);
  }

  const configuration = await currentConfig();
  try {
    validateOwnerInputs(parsed.value, configuration);
  } catch {
    // An unchanged historical observation may remain while its public selection is withdrawn.
    if (ifMatch === undefined || !Array.isArray(parsed.value.observations) ||
        !parsed.value.observations.some((row) => row?.metric === "content-performance")) {
      return respond(400, { error: "invalid-owner-inputs" }, method);
    }
    const previous = await readOwnerInput(bucket, key, protectedInput, abortSignal);
    if (previous.status !== "read") return statusResponse(previous.status, method);
    if (previous.etag !== ifMatch) return respond(409, { error: "conflict" }, method);
    try {
      validateOwnerInputs(parsed.value, { ...configuration, previousObservations: previous.value.observations });
    } catch {
      return respond(400, { error: "invalid-owner-inputs" }, method);
    }
  }

  const putInput = {
    Bucket: bucket,
    Key: key,
    Body: parsed.body,
    ContentType: "application/json",
    ...(ifMatch === undefined ? { IfNoneMatch: "*" } : { IfMatch: ifMatch })
  };
  try {
    const result = await s3.send(new PutObjectCommand(putInput), { abortSignal });
    const etag = result?.ETag;
    if (typeof etag !== "string" || !/^"[^"\r\n]+"$/.test(etag)) throw new Error("Missing write ETag");
    return respond(200, ownerPayload({ value: parsed.value, etag }, configuration), method,
      { etag, modifiedAt: new Date().toISOString() });
  } catch (error) {
    if (isPreconditionFailure(error)) return respond(409, { error: "conflict" }, method);
    // A network/transport failure after S3 may have committed the object.  A
    // single exact readback confirms that result; it never retries the write.
    const readback = await readOwnerInput(bucket, key, protectedInput, abortSignal);
    if (readback.status === "read" && sameOwnerInputs(readback.value, parsed.value)) {
      return respond(200, ownerPayload(readback, configuration), method, readback);
    }
    if (readback.status === "read") return respond(409, { error: "write-not-confirmed" }, method);
    return respond(503, { error: "write-not-confirmed" }, method);
  }
}

async function handlePublish(event, method) {
  if (method !== "POST") return respond(405, { error: "method-not-allowed" }, method);
  if (!exactOrigin(event)) return respond(403, { error: "origin-not-allowed" }, method);
  const parsed = parseJsonBody(event);
  if (!parsed || !parsed.value || typeof parsed.value !== "object" || Array.isArray(parsed.value) ||
      Object.keys(parsed.value).length !== 0) return respond(400, { error: "invalid-publish-request" }, method);
  const functionName = process.env.AUDIENCE_COLLECTOR_ARN;
  if (typeof functionName !== "string" || functionName.length === 0) return respond(503, { error: "publisher-unavailable" }, method);
  try {
    const result = await lambda.send(new InvokeCommand({
      FunctionName: functionName,
      InvocationType: "Event",
      Payload: Buffer.from(JSON.stringify({ action: "publish" }), "utf8")
    }));
    if (result?.StatusCode !== undefined && result.StatusCode !== 202) {
      return respond(503, { error: "publisher-unavailable" }, method);
    }
    return respond(202, { status: "accepted" }, method);
  } catch {
    return respond(503, { error: "publisher-unavailable" }, method);
  }
}

async function handler(event) {
  const path = event?.rawPath;
  const method = event?.requestContext?.http?.method;
  const privateBucket = process.env.AUDIENCE_DATA_BUCKET;
  const siteBucket = process.env.STATS_BUCKET;
  const abortSignal = AbortSignal.timeout(20_000);
  if (path === "/api/audience/inputs") {
    if (!["GET", "HEAD", "PUT"].includes(method)) return respond(405, { error: "method-not-allowed" }, method);
    return handleOwnerInputs(event, method, privateBucket, siteBucket, abortSignal);
  }
  if (path === "/api/audience/forecast") {
    if (method !== "GET" && method !== "HEAD") return respond(405, { error: "method-not-allowed" }, method);
    const query = requestForecast(event);
    if (!query) return respond(400, { error: "invalid-forecast-query" }, method);
    return handleForecast(method, privateBucket, siteBucket, abortSignal, query);
  }
  if (path === "/api/audience/publish") return handlePublish(event, method);
  if (path !== "/api/audience") return respond(404, { error: "route-not-found" }, method);
  if (method !== "GET" && method !== "HEAD") return respond(405, { error: "method-not-allowed" }, method);
  const query = requestRange(event);
  if (!query) return respond(400, { error: "invalid-date-range-or-language" }, method);

  const currentKey = envKey("AUDIENCE_CURRENT_KEY", KEY_CURRENT);
  const historyPrefix = envKey("AUDIENCE_HISTORY_PREFIX", KEY_HISTORY);
  const inputKey = envKey("AUDIENCE_INPUT_KEY", KEY_INPUT);
  const publicKey = envKey("AUDIENCE_PUBLIC_KEY", KEY_PUBLIC);
  if (method === "HEAD") {
    const current = await readObject(privateBucket, currentKey, MAX_SNAPSHOT_BYTES, abortSignal);
    return respond(200, null, method, current);
  }
  if (query.history) {
    const input = await readObject(siteBucket, inputKey, MAX_SNAPSHOT_BYTES, abortSignal);
    if (input.status !== "read") return statusResponse(input.status, method);
    return handleHistoryPage(privateBucket, historyPrefix, input, completedRange(query), query.history, abortSignal);
  }
  const [input, current, publicObject] = await Promise.all([
    readObject(siteBucket, inputKey, MAX_SNAPSHOT_BYTES, abortSignal),
    readObject(privateBucket, currentKey, MAX_SNAPSHOT_BYTES, abortSignal),
    readObject(siteBucket, publicKey, MAX_SNAPSHOT_BYTES, abortSignal)
  ]);

  const readsOwnerInputs = input.status === "read" && [14, 15].includes(input.value?.schemaVersion) &&
    input.value?.audienceReach !== undefined;
  const ownerInputRecord = readsOwnerInputs
    ? await readOwnerInput(privateBucket, OWNER_INPUTS_KEY, input, abortSignal)
    : { status: "missing" };
  const ownerInput = readsOwnerInputs ? ownerDescriptor(ownerInputRecord) : undefined;

  let selection;
  try {
    selection = parsePersonalAnalyticsSelection(input.value?.personalAnalytics);
  } catch {
    // An absent or invalid selector gives no confirmed history scope.
  }
  const historyConfiguration = selectedHistoryConfiguration(input);
  const now = new Date();
  const range = completedRange(query, selection, now);
  const keys = monthKeys(range.start, range.end);
  const sourceMonths = {};
  const sourceConfigurations = { [SITE]: selection };
  if (selection) sourceMonths[SITE] = await readHistorySource(
    privateBucket, historyPrefix, SITE, selection, keys, selection, abortSignal
  );
  for (const [source, configuration] of Object.entries(historyConfiguration)) {
    if (source === SITE) continue;
    sourceConfigurations[source] = configuration;
    sourceMonths[source] = await readHistorySource(
      privateBucket, historyPrefix, source, configuration, keys, undefined, abortSignal
    );
  }
  const months = sourceMonths[SITE] ?? [];
  const facts = Object.fromEntries(FAMILIES.map((kind) => [kind, reportFacts(months, kind, range)]));
  const coverage = Object.fromEntries(FAMILIES.map((kind) => [kind, facts[kind].status]));
  const inbound = directEdges(facts.inbound, range, true);
  const outbound = directEdges(facts.outbound, range, false);
  const { sourceHistory, sourceVersions } = sourceHistoryPayload(sourceMonths, sourceConfigurations, range);
  const arrivals = [...inbound, ...sourceHistoryEdges(sourceHistory, range, true)];
  const graphEdges = mergeDestinationArrivals([...outbound, ...sourceHistoryEdges(sourceHistory, range, false)], arrivals);
  const series = dailySeries(facts, range);
  const historyMetrics = sourceHistoryMetrics(sourceHistory, range);
  const currentMetrics = currentAudienceMetrics(current, range, sourceConfigurations);
  const ownerMetrics = ownerContentMetrics(ownerInput, range);
  const publicSummary = publishedSummary(publicObject);
  const { nodes, searchClick } = graphNodes(publicObject, publicSummary, series, coverage, range, historyMetrics, currentMetrics, ownerMetrics);
  const edges = [...graphEdges, ...(searchClick ? [searchClick] : [])];
  const publishedBuilder = publicObject.status === "read" ? publicObject.value?.groups?.builderArticleViews : undefined;

  return respond(200, {
    range, coverage, series, sourceHistory: paginateSourceHistory(sourceHistory, sourceMonths, range, input.etag),
    graph: { nodes, edges, indirect: indirectEdges(inbound, outbound, facts, range) },
    publicSummary, publicComparison: comparePublication(input, current, publicSummary, now,
      { ownerInput, publishedBuilder }),
    versions: {
      input: { etag: input.etag, updatedAt: input.modifiedAt, status: input.status },
      ownerInputs: readsOwnerInputs
        ? { etag: ownerInputRecord.etag, updatedAt: ownerInputRecord.modifiedAt, status: ownerInputRecord.status }
        : undefined,
      current: { etag: current.etag, updatedAt: current.modifiedAt, status: current.status },
      months: months.map(({ month, object }) => ({ month, status: object.status, etag: object.etag, updatedAt: object.modifiedAt })),
      reports: Object.fromEntries(FAMILIES.map((kind) => [kind, facts[kind].receipt])),
      sourceHistory: sourceVersions
    }
  }, method, current);
}

module.exports = { handler };
