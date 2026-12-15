const { createHash } = require("node:crypto");

const PERSONAL_ANALYTICS_HOSTNAME = "guilleojeda.com";
const PERSONAL_ANALYTICS_SOURCE = Object.freeze({ id: "personal-site", label: "Guille Ojeda website" });

function isObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isRealIsoDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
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

function localDateAt(timeZone, timestamp) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit"
  }).formatToParts(new Date(timestamp));
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return `${String(values.year).padStart(4, "0")}-${values.month}-${values.day}`;
}

function personalHistoryRangeForMonth(selection, month, now) {
  const monthStart = `${month}-01`;
  const monthEnd = addCalendarDays(`${addCalendarMonths(month, 1)}-01`, -1);
  const closedEnd = addCalendarDays(localDateAt(selection.timeZone, now), -3);
  if (selection.historical && selection.historical.startDate <= monthEnd && selection.historical.endDate >= monthStart) {
    const startDate = selection.historical.startDate > monthStart ? selection.historical.startDate : monthStart;
    const endDate = selection.historical.endDate < monthEnd ? selection.historical.endDate : monthEnd;
    if (startDate > endDate || startDate > closedEnd) return null;
    return { startDate, endDate: endDate < closedEnd ? endDate : closedEnd, partial: true };
  }
  if (selection.activationDate && selection.activationDate >= monthStart && selection.activationDate <= monthEnd &&
      selection.activationDate <= closedEnd) {
    const endDate = monthEnd < closedEnd ? monthEnd : closedEnd;
    return { startDate: selection.activationDate, endDate, partial: false,
      partialDays: [selection.activationDate] };
  }
  const endDate = monthEnd < closedEnd ? monthEnd : closedEnd;
  const startDate = selection.recordedSince && selection.recordedSince > monthStart
    ? selection.recordedSince : monthStart;
  if (startDate > endDate) return null;
  return { startDate, endDate, partial: false };
}

function validateHistoricalSelection(value, recordedSince, activationDate) {
  const liveBoundary = activationDate ?? recordedSince;
  if (!isObject(value) || Object.keys(value).sort().join(",") !== "endDate,startDate" ||
      !isRealIsoDate(value.startDate) || !isRealIsoDate(value.endDate) || value.startDate > value.endDate ||
      typeof recordedSince !== "string" || value.endDate >= recordedSince ||
      value.endDate.slice(0, 7) >= liveBoundary.slice(0, 7) ||
      value.startDate.slice(0, 7) !== value.endDate.slice(0, 7)) {
    throw new Error("PERSONAL_ANALYTICS_CONFIGURATION_INVALID");
  }
  return { startDate: value.startDate, endDate: value.endDate };
}

function parsePersonalAnalyticsSelection(value) {
  const requiredKeys = ["hostname", "propertyId", "timeZone"];
  const keys = isObject(value) ? Object.keys(value).sort() : [];
  const optionalKeys = ["activationDate", "historical", "recordedSince"]
    .filter((key) => Object.hasOwn(value ?? {}, key));
  const expected = [...requiredKeys, ...optionalKeys].sort();
  if (keys.join(",") !== expected.join(",") ||
      value.hostname !== PERSONAL_ANALYTICS_HOSTNAME ||
      typeof value.propertyId !== "string" || !/^\d+$/.test(value.propertyId) ||
      !isValidIanaTimeZone(value.timeZone) ||
      Object.hasOwn(value, "recordedSince") && !isRealIsoDate(value.recordedSince) ||
      Object.hasOwn(value, "activationDate") && (!isRealIsoDate(value.activationDate) ||
        !isRealIsoDate(value.recordedSince) || addCalendarDays(value.activationDate, 1) !== value.recordedSince)) {
    throw new Error("PERSONAL_ANALYTICS_CONFIGURATION_INVALID");
  }
  const historical = Object.hasOwn(value, "historical")
    ? validateHistoricalSelection(value.historical, value.recordedSince, value.activationDate)
    : undefined;
  return {
    propertyId: value.propertyId,
    hostname: PERSONAL_ANALYTICS_HOSTNAME,
    timeZone: value.timeZone,
    ...(Object.hasOwn(value, "recordedSince") ? { recordedSince: value.recordedSince } : {}),
    ...(Object.hasOwn(value, "activationDate") ? { activationDate: value.activationDate } : {}),
    ...(historical ? { historical } : {})
  };
}

function personalAnalyticsScopeFingerprint(selection) {
  const scope = {
    definitionVersion: 1,
    propertyId: selection.propertyId,
    hostname: selection.hostname,
    timeZone: selection.timeZone,
    recordedSince: selection.recordedSince ?? null,
    ...(selection.activationDate === undefined ? {} : { activationDate: selection.activationDate }),
    ...(selection.historical === undefined ? {} : { historical: selection.historical }),
  };
  return createHash("sha256").update(JSON.stringify(scope)).digest("hex");
}

function validatePersonalHistory(value, month) {
  if (!isObject(value) || Object.keys(value).sort().join(",") !==
      "month,reports,schemaVersion,scopeId,source,timeZone" ||
      value.schemaVersion !== 1 || value.source !== "personal-site" || value.month !== month ||
      !/^\d{4}-(?:0[1-9]|1[0-2])$/.test(value.month) ||
      typeof value.scopeId !== "string" || !/^[a-f0-9]{64}$/.test(value.scopeId) ||
      !isValidIanaTimeZone(value.timeZone) || !isObject(value.reports)) return false;
  const validReports = new Set(["traffic", "inbound", "outbound", "sessions", "visitors"]);
  if (Object.keys(value.reports).some((name) => !validReports.has(name))) return false;
  const validQualifications = new Set(["sampled", "thresholding", "other-row"]);
  const validLanguageBases = new Set(["native", "path", "legacy"]);
  const validFactKeys = (row, keys) => {
    if (!isObject(row)) return false;
    const expected = keys.slice().sort().join(",");
    const withBasis = keys.concat("languageBasis").sort().join(",");
    const actual = Object.keys(row).sort().join(",");
    return (actual === expected || actual === withBasis) &&
      (!Object.hasOwn(row, "languageBasis") || validLanguageBases.has(row.languageBasis));
  };
  const validRows = {
    traffic: (row) => validFactKeys(row, ["date", "language", "path", "views"]) &&
      isRealIsoDate(row.date) && ["en", "es", "unassigned"].includes(row.language) &&
      (row.path === null || typeof row.path === "string") && Number.isSafeInteger(row.views) && row.views >= 0,
    inbound: (row) => validFactKeys(row, ["campaign", "date", "language", "medium", "path", "sessions", "sourceId"]) &&
      isRealIsoDate(row.date) &&
      ["en", "es", "unassigned"].includes(row.language) && (row.path === null || typeof row.path === "string") &&
      typeof row.sourceId === "string" && typeof row.medium === "string" && typeof row.campaign === "string" &&
      Number.isSafeInteger(row.sessions) && row.sessions >= 0,
    outbound: (row) => validFactKeys(row, ["clicks", "date", "destinationId", "language", "path"]) &&
      isRealIsoDate(row.date) &&
      ["en", "es", "unassigned"].includes(row.language) && (row.path === null || typeof row.path === "string") &&
      typeof row.destinationId === "string" && Number.isSafeInteger(row.clicks) && row.clicks >= 0,
    sessions: (row) => isObject(row) && Object.keys(row).sort().join(",") === "date,sessions" &&
      isRealIsoDate(row.date) && Number.isSafeInteger(row.sessions) && row.sessions >= 0
  };
  const validVisitorObservations = (report) => Array.isArray(report.observations) && report.observations.length <= 10 &&
    report.observations.every((row) => isObject(row) && ["ga4-new", "ga4-returning", "ga4-unassigned"].includes(row.metric) &&
      Number.isSafeInteger(row.value) && row.value >= 0 && row.unit === "users" &&
      isRealIsoDate(row.periodStart) && isRealIsoDate(row.periodEnd) && row.periodStart < row.periodEnd &&
      row.periodStart === report.startDate && row.periodEnd === addCalendarDays(report.endDate, 1) &&
      typeof row.observedAt === "string" && isCanonicalIsoInstant(row.observedAt) &&
      ["complete", "partial"].includes(row.coverage));
  return Object.entries(value.reports).every(([name, report]) => isObject(report) &&
    ["complete", "partial", "unknown"].includes(report.status) &&
    isRealIsoDate(report.startDate) && isRealIsoDate(report.endDate) &&
    report.startDate <= report.endDate && report.startDate.slice(0, 7) === month && report.endDate.slice(0, 7) === month &&
    typeof report.observedAt === "string" &&
    Number.isFinite(Date.parse(report.observedAt)) &&
    new Date(Date.parse(report.observedAt)).toISOString() === report.observedAt &&
    Array.isArray(report.rows) && report.rows.length <= 10_000 &&
    report.rows.every((row) => name === "visitors" || validRows[name](row) && row.date >= report.startDate && row.date <= report.endDate) &&
    (name !== "visitors" || validVisitorObservations(report)) &&
    (!Object.hasOwn(report, "partialDays") || report.status === "complete" && Array.isArray(report.partialDays) &&
      report.partialDays.every((day, index) => isRealIsoDate(day) && report.partialDays.indexOf(day) === index &&
        (index === 0 || report.partialDays[index - 1] < day) && day >= report.startDate && day <= report.endDate)) &&
    (!Object.hasOwn(report, "qualifications") || Array.isArray(report.qualifications) &&
      report.qualifications.every((item, index) => validQualifications.has(item) && report.qualifications.indexOf(item) === index)));
}

module.exports = {
  PERSONAL_ANALYTICS_HOSTNAME,
  PERSONAL_ANALYTICS_SOURCE,
  isRealIsoDate,
  isValidIanaTimeZone,
  parsePersonalAnalyticsSelection,
  personalAnalyticsScopeFingerprint,
  personalHistoryRangeForMonth,
  validatePersonalHistory
};
