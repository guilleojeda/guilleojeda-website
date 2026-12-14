const { createHash } = require("node:crypto");

const DONDE_SOURCE = "donde-aprendo-aws";
const ROBOT_SOURCE = "robot-runner";
const DONDE_HOSTNAME = "dondeaprendoaws.com";
const ROBOT_HOSTNAME = "robotrunner.io";
const ROBOT_HOSTNAMES = new Set([ROBOT_HOSTNAME, "robotrunner.guilleojeda.com"]);
const SIMPLE_AWS_HOSTNAME = "newsletter.simpleaws.dev";
const AFE_SOURCE = "aws-for-engineers";
const AFE_HOSTNAME = "awsforengineers.com";
const SIMPLE_AWS_SOURCE = "simple-aws";
const CLOUDY_SOURCE = "cloudy-things";
const ROBOT_METRICS_ENDPOINT = "https://d4zo14a4bw7mq.cloudfront.net/api/metrics";
const DONDE_SIGNUP_SCOPE = createHash("sha256").update(JSON.stringify({
  definitionVersion: 1,
  source: DONDE_SOURCE,
  report: "verified-signups",
  timeZone: "UTC"
})).digest("hex");
const MAX_HISTORY_ROWS = 10_000;

function isObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isRealIsoDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function isCanonicalIsoInstant(value) {
  if (typeof value !== "string") return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}

function isValidIanaTimeZone(value) {
  if (typeof value !== "string" || value.trim() === "") return false;
  try {
    const resolved = new Intl.DateTimeFormat("en-US", { timeZone: value }).resolvedOptions().timeZone;
    return !/^[+-]/.test(resolved);
  } catch {
    return false;
  }
}

function addCalendarDays(value, days) {
  const date = new Date(`${value}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function addCalendarMonths(value, months) {
  const date = new Date(`${value}-01T00:00:00.000Z`);
  date.setUTCMonth(date.getUTCMonth() + months);
  return date.toISOString().slice(0, 7);
}

function utcDateAt(timestamp) {
  return new Date(timestamp).toISOString().slice(0, 10);
}

function ga4ScopeFingerprint(source, report, selection) {
  // Expanding the acquisition window does not change which events a report
  // measures. Keep the existing identity so confirmed later months stay usable.
  return createHash("sha256").update(JSON.stringify({
    definitionVersion: 1,
    source,
    report,
    propertyId: selection.propertyId,
    hostname: selection.hostname,
    timeZone: selection.timeZone,
    recordedSince: selection.historyRecordedSince ?? selection.recordedSince
  })).digest("hex");
}

function validateGa4Selection(value, source) {
  if (!isObject(value)) throw new Error("AUDIENCE_HISTORY_CONFIGURATION_INVALID");
  const expectedHosts = source === DONDE_SOURCE ? new Set([DONDE_HOSTNAME])
    : source === ROBOT_SOURCE ? ROBOT_HOSTNAMES
      : source === SIMPLE_AWS_SOURCE ? new Set([SIMPLE_AWS_HOSTNAME]) : new Set([AFE_HOSTNAME]);
  const keys = Object.keys(value);
  const privateStart = source === AFE_SOURCE && Object.hasOwn(value, "historyRecordedSince");
  const allowed = ["propertyId", "hostname", "timeZone", "recordedSince"];
  if (privateStart) allowed.push("historyRecordedSince");
  if (Object.hasOwn(value, "backfillSince")) allowed.push("backfillSince");
  if (!keys.includes("propertyId") || !keys.includes("hostname") || !keys.includes("timeZone") ||
      !keys.includes("recordedSince") || keys.some((key) => !allowed.includes(key)) ||
      typeof value.propertyId !== "string" || !/^\d+$/.test(value.propertyId) ||
      typeof value.hostname !== "string" || !expectedHosts.has(value.hostname) ||
      !isValidIanaTimeZone(value.timeZone) || !isRealIsoDate(value.recordedSince) ||
      privateStart && (!isRealIsoDate(value.historyRecordedSince) || value.historyRecordedSince > value.recordedSince) ||
      Object.hasOwn(value, "backfillSince") && (!isRealIsoDate(value.backfillSince) ||
        value.backfillSince > (value.historyRecordedSince ?? value.recordedSince))) {
    throw new Error("AUDIENCE_HISTORY_CONFIGURATION_INVALID");
  }
  return {
    propertyId: value.propertyId,
    hostname: value.hostname,
    timeZone: value.timeZone,
    recordedSince: value.recordedSince,
    ...(privateStart ? { historyRecordedSince: value.historyRecordedSince } : {}),
    ...(Object.hasOwn(value, "backfillSince") ? { backfillSince: value.backfillSince } : {})
  };
}

function validateAudienceHistorySelection(value) {
  if (!isObject(value)) throw new Error("AUDIENCE_HISTORY_CONFIGURATION_INVALID");
  const result = {};
  for (const [source, config] of Object.entries(value)) {
    if (![DONDE_SOURCE, ROBOT_SOURCE, SIMPLE_AWS_SOURCE, AFE_SOURCE, CLOUDY_SOURCE].includes(source) || !isObject(config)) {
      throw new Error("AUDIENCE_HISTORY_CONFIGURATION_INVALID");
    }
    const allowed = source === DONDE_SOURCE ? ["ga4", "signups"]
      : source === ROBOT_SOURCE ? ["ga4", "product"]
        : source === SIMPLE_AWS_SOURCE ? ["ga4", "beehiiv", "beehiivBackfillSince"]
          : source === CLOUDY_SOURCE ? ["hashnode"] : ["ga4"];
    if (Object.keys(config).some((key) => !allowed.includes(key)) ||
        Object.keys(config).length === 0) throw new Error("AUDIENCE_HISTORY_CONFIGURATION_INVALID");
    const next = {};
    if (Object.hasOwn(config, "signups")) {
      if (config.signups !== true) throw new Error("AUDIENCE_HISTORY_CONFIGURATION_INVALID");
      next.signups = true;
    }
    if (Object.hasOwn(config, "product")) {
      if (config.product !== true) throw new Error("AUDIENCE_HISTORY_CONFIGURATION_INVALID");
      next.product = true;
    }
    if (Object.hasOwn(config, "beehiiv")) {
      if (config.beehiiv !== true) throw new Error("AUDIENCE_HISTORY_CONFIGURATION_INVALID");
      next.beehiiv = true;
    }
    if (Object.hasOwn(config, "beehiivBackfillSince")) {
      if (config.beehiiv !== true || !isRealIsoDate(config.beehiivBackfillSince)) {
        throw new Error("AUDIENCE_HISTORY_CONFIGURATION_INVALID");
      }
      next.beehiivBackfillSince = config.beehiivBackfillSince;
    }
    if (Object.hasOwn(config, "hashnode")) {
      if (config.hashnode !== true) throw new Error("AUDIENCE_HISTORY_CONFIGURATION_INVALID");
      next.hashnode = true;
    }
    if (Object.hasOwn(config, "ga4")) next.ga4 = validateGa4Selection(config.ga4, source);
    result[source] = next;
  }
  return result;
}

function normalizeLanguage(value) {
  return value === "en" || value === "es" ? value : "unassigned";
}

function normalizeDateDimension(value) {
  if (/^\d{8}$/.test(value)) {
    const date = `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}`;
    return isRealIsoDate(date) ? date : null;
  }
  return isRealIsoDate(value) ? value : null;
}

function boundedToken(value, fallback = "unknown") {
  if (typeof value !== "string" || value === "") return fallback;
  if (["(not set)", "(none)", "(direct)", "(unknown)"].includes(value)) return fallback;
  return /^[A-Za-z0-9._-]{1,128}$/.test(value) ? value : fallback;
}

function normalizedInboundSource(value) {
  return typeof value === "string" && value.toLowerCase() === "(direct)" ? "direct" : boundedToken(value, "unknown");
}

function safeRawDimension(value) {
  if (typeof value !== "string" || value.length > 128) return null;
  return ["(direct)", "(not set)", "(none)", "(unknown)"].includes(value) ||
    /^[A-Za-z0-9._-]{1,128}$/.test(value) ? value : null;
}

function normalizeRecordedPath(value) {
  if (typeof value !== "string" || value === "" || value === "(not set)") return null;
  // GA4 can return a query or fragment with a landing path. Keep only the
  // route, and discard path values that could carry an address or encoded @.
  const route = value.split(/[?#]/, 1)[0];
  if (!route.startsWith("/") || route.includes("@") || /%40/i.test(route)) return null;
  if (route.length > 512) return null;
  return route.length > 1 ? route.replace(/\/+$/, "") || "/" : route;
}

function sourceContentLanguage(source, path) {
  if (path && /^\/p\/[^/]+$/.test(path) && source === SIMPLE_AWS_SOURCE) return "en";
  if (path && /^\/blog\/[^/]+$/.test(path)) {
    if (source === DONDE_SOURCE) return "es";
    if (source === AFE_SOURCE) return "en";
  }
  return "unassigned";
}

function languageBasisFor(source, path, languageIndex, language) {
  if (languageIndex >= 0) return "native";
  if (language !== "unassigned") return "path";
  // Reports imported before the path language rules were available retain an
  // explicit unassigned value. Keep that fact distinguishable from a path
  // classification instead of pretending the current catalog proved it.
  return "legacy";
}

function withLanguageBasis(row, languageBasis) {
  // Keep the provider-facing acquisition shape compatible with existing
  // consumers that compare the historical row fields exactly. The property
  // remains directly readable and is materialized by the cut importer, where
  // it becomes part of the persisted evidence contract.
  Object.defineProperty(row, "languageBasis", { value: languageBasis, enumerable: false, configurable: true });
  return row;
}

function normalizeGa4Rows(response, { startDate, endDate, report, source, preservePeer = false }) {
  const expectedMetric = report === "traffic" ? "screenPageViews" : report === "outbound" ? "eventCount" : "sessions";
  const requiredDimensions = report === "traffic" ? ["date", "pagePath"]
    : report === "sessions" ? ["date"]
      : report === "inbound" ? ["date", "landingPage", "sessionSource", "sessionMedium", "sessionCampaignName"]
        : ["date", "pagePath", "linkDomain"];
  const rowsPresent = Object.hasOwn(response ?? {}, "rows");
  if (!isObject(response) || !Array.isArray(response.dimensionHeaders) ||
      !Array.isArray(response.metricHeaders) || response.metricHeaders.length !== 1 ||
      response.metricHeaders[0]?.name !== expectedMetric ||
      rowsPresent && !Array.isArray(response.rows) ||
      rowsPresent && response.rows.length > MAX_HISTORY_ROWS ||
      !rowsPresent && response.rowCount !== undefined && response.rowCount !== 0 ||
      response.rowCount !== undefined && (!Number.isSafeInteger(response.rowCount) ||
        response.rowCount !== (rowsPresent ? response.rows.length : 0) || response.rowCount > MAX_HISTORY_ROWS) ||
      response.dimensionHeaders.some((header) => !isObject(header) || typeof header.name !== "string") ||
      response.metricHeaders[0]?.type !== "TYPE_INTEGER" ||
      requiredDimensions.some((name) => !response.dimensionHeaders.some((header) => header.name === name))) {
    throw new Error("AUDIENCE_HISTORY_REPORT_INVALID");
  }
  const inputRows = rowsPresent ? response.rows : [];
  const dimensions = response.dimensionHeaders.map(({ name }) => name);
  const valueKey = report === "traffic" ? "views" : report === "inbound" ? "sessions" : "clicks";
  const merged = new Map();
  for (const row of inputRows) {
    if (!isObject(row) || !Array.isArray(row.dimensionValues) || row.dimensionValues.length !== dimensions.length ||
        !Array.isArray(row.metricValues) || row.metricValues.length !== 1 ||
        typeof row.metricValues[0]?.value !== "string" || !/^(?:0|[1-9]\d*)$/.test(row.metricValues[0].value)) {
      throw new Error("AUDIENCE_HISTORY_REPORT_INVALID");
    }
    const value = Number(row.metricValues[0].value);
    if (!Number.isSafeInteger(value)) throw new Error("AUDIENCE_HISTORY_REPORT_INVALID");
    const values = row.dimensionValues.map((item) => item?.value);
    const date = normalizeDateDimension(values[dimensions.indexOf("date")]);
    if (!date || date < startDate || date > endDate) throw new Error("AUDIENCE_HISTORY_REPORT_INVALID");
    if (report === "sessions") {
      const normalized = { date, sessions: value };
      const prior = merged.get(date);
      if (prior) {
        prior.sessions += value;
        if (!Number.isSafeInteger(prior.sessions)) throw new Error("AUDIENCE_HISTORY_REPORT_INVALID");
      } else merged.set(date, normalized);
      continue;
    }
    const rawPath = values[dimensions.indexOf(report === "inbound" ? "landingPage" : "pagePath")];
    const path = normalizeRecordedPath(rawPath);
    const languageIndex = dimensions.indexOf("customEvent:content_language");
    const language = languageIndex < 0 ? sourceContentLanguage(source, path) : normalizeLanguage(values[languageIndex]);
    const languageBasis = languageBasisFor(source, path, languageIndex, language);
    const rawSource = values[dimensions.indexOf("sessionSource")];
    const sourceId = report === "inbound"
      ? preservePeer ? safeRawDimension(rawSource) ?? normalizedInboundSource(rawSource) : normalizedInboundSource(rawSource)
      : undefined;
    const medium = report === "inbound" ? boundedToken(values[dimensions.indexOf("sessionMedium")], "unknown") : undefined;
    const campaign = report === "inbound" ? boundedToken(values[dimensions.indexOf("sessionCampaignName")], "unknown") : undefined;
    const rawDestination = values[dimensions.indexOf("linkDomain")];
    const destinationId = report === "outbound"
      ? preservePeer ? safeRawDimension(rawDestination) ?? boundedToken(rawDestination, "external") : boundedToken(rawDestination, "external")
      : undefined;
    const normalized = report === "traffic"
      ? withLanguageBasis({ date, language, path, views: value }, languageBasis)
      : report === "inbound"
        ? withLanguageBasis({ date, language, path, sourceId, medium, campaign, sessions: value }, languageBasis)
        : withLanguageBasis({ date, language, path, destinationId, clicks: value }, languageBasis);
    const identity = JSON.stringify(Object.fromEntries(Object.entries(normalized).filter(([key]) => key !== valueKey)));
    const prior = merged.get(identity);
    if (prior) {
      prior[valueKey] += value;
      if (!Number.isSafeInteger(prior[valueKey])) throw new Error("AUDIENCE_HISTORY_REPORT_INVALID");
    } else merged.set(identity, normalized);
  }
  const metadata = response.metadata;
  if (!isObject(metadata) || typeof metadata.timeZone !== "string" ||
      Object.hasOwn(metadata, "dataLossFromOtherRow") && typeof metadata.dataLossFromOtherRow !== "boolean" ||
      Object.hasOwn(metadata, "subjectToThresholding") && typeof metadata.subjectToThresholding !== "boolean" ||
      Object.hasOwn(metadata, "samplingMetadatas") && (!Array.isArray(metadata.samplingMetadatas) || metadata.samplingMetadatas.some((item) => !isObject(item)))) {
    throw new Error("AUDIENCE_HISTORY_REPORT_INVALID");
  }
  const qualifications = [];
  if (metadata.dataLossFromOtherRow === true) qualifications.push("other-row");
  if (metadata.subjectToThresholding === true) qualifications.push("thresholding");
  if ((metadata.samplingMetadatas?.length ?? 0) > 0) qualifications.push("sampled");
  return { rows: [...merged.values()].sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right))), qualifications };
}

function normalizeSignupRows(response, month, endDate) {
  if (!isObject(response) || !Array.isArray(response.daily) || response.daily.length > MAX_HISTORY_ROWS) {
    throw new Error("AUDIENCE_HISTORY_REPORT_INVALID");
  }
  const byDate = new Map();
  for (const row of response.daily) {
    if (!isObject(row) || !isRealIsoDate(row.date) || row.date < `${month}-01` || row.date > endDate || byDate.has(row.date)) {
      throw new Error("AUDIENCE_HISTORY_REPORT_INVALID");
    }
    byDate.set(row.date, row);
  }
  const rows = [];
  const monthStart = `${month}-01`;
  for (let day = monthStart; day <= endDate; day = addCalendarDays(day, 1)) {
    const source = byDate.get(day);
    let normalized = { date: day, language: "unassigned", coverage: "unknown", value: null, observedCount: null, observedIntervals: [] };
    if (isObject(source)) {
      if (source.status === "complete" && Number.isSafeInteger(source.count) && source.count >= 0) {
        normalized = { date: day, language: "unassigned", coverage: "complete", value: source.count,
          observedCount: null, observedIntervals: [] };
      } else if (source.status === "complete") {
        throw new Error("AUDIENCE_HISTORY_REPORT_INVALID");
      } else if (source.status === "partial" && Number.isSafeInteger(source.observedCount) && source.observedCount >= 0 &&
          Array.isArray(source.observedIntervals) && source.observedIntervals.length > 0) {
        const intervals = source.observedIntervals.map((item) => ({ start: item?.start, end: item?.end }));
        if (intervals.some((item) => !isCanonicalIsoInstant(item.start) || !isCanonicalIsoInstant(item.end) || item.start >= item.end)) {
          throw new Error("AUDIENCE_HISTORY_REPORT_INVALID");
        }
        normalized = { date: day, language: "unassigned", coverage: "partial", value: null,
          observedCount: source.observedCount, observedIntervals: intervals };
      } else if (source.status === "partial") {
        throw new Error("AUDIENCE_HISTORY_REPORT_INVALID");
      }
    }
    rows.push(normalized);
  }
  return rows;
}

function normalizeDondeSignupHistory(response, month, { observedAt, endDate }) {
  if (!isCanonicalIsoInstant(observedAt)) throw new Error("AUDIENCE_HISTORY_REPORT_INVALID");
  return {
    schemaVersion: 1,
    source: DONDE_SOURCE,
    month,
    reports: {
      "verified-signups": {
        scopeId: DONDE_SIGNUP_SCOPE,
        timeZone: "UTC",
        startDate: `${month}-01`,
        endDate,
        observedAt,
        rows: normalizeSignupRows(response, month, endDate)
      }
    }
  };
}

function validateDondeSignupHistory(value, month) {
  if (!isObject(value) || value.schemaVersion !== 1 || value.source !== DONDE_SOURCE || value.month !== month ||
      Object.keys(value).sort().join(",") !== "month,reports,schemaVersion,source" || !isObject(value.reports) ||
      Object.keys(value.reports).length !== 1 || !isObject(value.reports["verified-signups"])) return false;
  const report = value.reports["verified-signups"];
  if (Object.keys(report).sort().join(",") !== "endDate,observedAt,rows,scopeId,startDate,timeZone" ||
      report.scopeId !== DONDE_SIGNUP_SCOPE || report.timeZone !== "UTC" || report.startDate !== `${month}-01` ||
      !isRealIsoDate(report.endDate) || report.endDate < report.startDate || !isCanonicalIsoInstant(report.observedAt) ||
      !Array.isArray(report.rows) || report.rows.length > MAX_HISTORY_ROWS) return false;
  return report.rows.every((row) => isObject(row) &&
    Object.keys(row).sort().join(",") === "coverage,date,language,observedCount,observedIntervals,value" &&
    isRealIsoDate(row.date) && row.date >= report.startDate && row.date <= report.endDate && row.language === "unassigned" &&
    ["complete", "partial", "unknown"].includes(row.coverage) &&
    (row.value === null || Number.isSafeInteger(row.value) && row.value >= 0) &&
    (row.observedCount === null || Number.isSafeInteger(row.observedCount) && row.observedCount >= 0) &&
    Array.isArray(row.observedIntervals) && row.observedIntervals.every((item) =>
      isObject(item) && isCanonicalIsoInstant(item.start) && isCanonicalIsoInstant(item.end) && item.start < item.end));
}

function normalizeRobotProduct(response) {
  if (!isObject(response) || !isCanonicalIsoInstant(response.asOf) || !isCanonicalIsoInstant(response.generatedAt) ||
      !Number.isSafeInteger(response.registeredUsers) || response.registeredUsers < 0 ||
      !isObject(response.newUsers) || !isObject(response.activeUsers) || !isObject(response.bedrockCostUsd)) {
    throw new Error("ROBOT_METRICS_INVALID");
  }
  const windows = ["hours24", "days3", "days7"];
  const normalizeInteger = (value) => value === "N/A" || value === null ? null
    : Number.isSafeInteger(value) && value >= 0 ? value : (() => { throw new Error("ROBOT_METRICS_INVALID"); })();
  const normalizeCost = (value) => value === "N/A" || value === null ? null
    : Number.isFinite(value) && value >= 0 ? value : (() => { throw new Error("ROBOT_METRICS_INVALID"); })();
  if (windows.some((key) => !Object.hasOwn(response.newUsers, key) || !Object.hasOwn(response.activeUsers, key) ||
      !Object.hasOwn(response.bedrockCostUsd, key))) throw new Error("ROBOT_METRICS_INVALID");
  return {
    asOf: response.asOf,
    generatedAt: response.generatedAt,
    language: "unassigned",
    registeredUsers: response.registeredUsers,
    newUsers: Object.fromEntries(windows.map((key) => [key, normalizeInteger(response.newUsers[key])])),
    activeUsers: Object.fromEntries(windows.map((key) => [key, normalizeInteger(response.activeUsers[key])])),
    bedrockCostUsd: Object.fromEntries(windows.map((key) => [key, normalizeCost(response.bedrockCostUsd[key])]))
  };
}

function validateRobotProduct(value) {
  try {
    const normalized = normalizeRobotProduct(value);
    return JSON.stringify(normalized) === JSON.stringify(value);
  } catch {
    return false;
  }
}

module.exports = {
  DONDE_HOSTNAME,
  DONDE_SIGNUP_SCOPE,
  DONDE_SOURCE,
  MAX_HISTORY_ROWS,
  ROBOT_METRICS_ENDPOINT,
  ROBOT_HOSTNAME,
  AFE_HOSTNAME,
  AFE_SOURCE,
  SIMPLE_AWS_HOSTNAME,
  SIMPLE_AWS_SOURCE,
  CLOUDY_SOURCE,
  ROBOT_SOURCE,
  addCalendarDays,
  addCalendarMonths,
  ga4ScopeFingerprint,
  normalizeDondeSignupHistory,
  normalizeGa4Rows,
  normalizeRobotProduct,
  validateRobotProduct,
  validateAudienceHistorySelection,
  validateDondeSignupHistory,
  utcDateAt
};
