import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { normalizePath as normalizeCatalogPath, reconcilePublicationPaths } from "./audience-catalog-store.mjs";
import { pathStateConflict, pendingPathCorrection } from "./audience-publication-path-identity.mjs";
import { canonicalGa4TimeZone, isGa4SeriesKind, sameGa4Selector } from "./audience-ga4-semantic-selector.mjs";
import { nativePathLookup, nativePathname } from "./audience-path-lookup.mjs";
import { withOperationWrite } from "./audience-operation-retry.mjs";
import { splitAudienceSql } from "./audience-sql-script.mjs";

const ns = "audience_catalog";
const readPageSize = 200;
const maxRows = 20000;

function fail(code, message, details) {
  const error = new Error(message);
  error.code = code;
  if (details !== undefined) error.details = details;
  return error;
}

function stable(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stable(value[key])}`).join(",")}}`;
}

function digest(value) {
  return createHash("sha256").update(stable(value)).digest("hex");
}

function payloadHash(command) {
  const copy = structuredClone(command ?? {});
  delete copy.operationId;
  return digest(copy);
}

function awsValue(value) {
  if (value === null || value === undefined) return { isNull: true };
  if (typeof value === "boolean") return { booleanValue: value };
  if (typeof value === "number" && Number.isInteger(value) && Number.isSafeInteger(value)) return { longValue: value };
  if (typeof value === "number") return { doubleValue: value };
  return { stringValue: String(value) };
}

function param(name, value) { return { name, value: awsValue(value) }; }

function cell(value) {
  if (!value || value.isNull) return null;
  if (value.stringValue !== undefined) return value.stringValue;
  if (value.longValue !== undefined) return Number(value.longValue);
  if (value.doubleValue !== undefined) return Number(value.doubleValue);
  if (value.booleanValue !== undefined) return value.booleanValue;
  return value.blobValue ?? null;
}

function rowsOf(result) {
  return (result?.records ?? []).map((row) => row.map(cell));
}

function json(value, fallback = null) {
  if (value === null || value === undefined) return fallback;
  if (typeof value === "object") return value;
  try { return JSON.parse(value); } catch { return fallback; }
}

function numberValue(value) {
  if (value === null || value === undefined) return null;
  const number = Number(value);
  return Number.isSafeInteger(number) || Number.isFinite(number) ? number : value;
}

const observationUnits = new Map([
  ["product-orders", new Set(["orders"])], ["social-video-views", new Set(["views"])],
  ["builder-article-views", new Set(["views"])], ["recording-views", new Set(["views"])],
  ["talk-attendance", new Set(["attendee", "attendees"])], ["attendance", new Set(["attendee", "attendees"])],
  ["article-search-clicks", new Set(["clicks"])], ["article-views", new Set(["views"])],
  ["articles-count", new Set(["items"])], ["books-count", new Set(["items"])], ["talks-count", new Set(["items"])],
  ["directory-outbound-clicks", new Set(["clicks"])], ["directory-views", new Set(["views"])],
  ["newsletter-email-opens", new Set(["opens"])], ["newsletter-email-verified-clicks", new Set(["clicks"])],
  ["newsletter-email-delivered", new Set(["delivered"])],
  ["newsletter-email-unique-opens", new Set(["opens"])],
  ["newsletter-email-unique-verified-clicks", new Set(["clicks"])],
  ["newsletter-emails-sent", new Set(["sent"])], ["newsletter-subscribers", new Set(["subscribers"])],
  ["ga4-new", new Set(["users"])], ["ga4-returning", new Set(["users"])], ["ga4-unassigned", new Set(["users"])],
  ["content-performance", new Set(["article-views", "post-impressions", "members-reached", "clicks", "followers", "sales", "learners", "views", "impressions", "people", "count"])],
]);

function validateObservationUnit(metric, unit) {
  const allowed = observationUnits.get(metric);
  if (allowed && !allowed.has(unit)) throw fail("invalid_observation", `${metric} does not accept unit ${unit}`);
}

function dateValue(value, label) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) throw fail("invalid_date", `${label} must be YYYY-MM-DD`);
  // PostgreSQL's `date` type has no year zero. Keep the writer's strict
  // calendar check aligned with the SQL casts while retaining year 0001 and
  // other proleptic-Gregorian dates that PostgreSQL accepts.
  if (value.startsWith("0000-")) throw fail("invalid_date", `${label} is not a calendar date`);
  const date = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) throw fail("invalid_date", `${label} is not a calendar date`);
  return value;
}

function instantValue(value, label, required = true) {
  if (value === null || value === undefined) {
    if (required) throw fail("invalid_instant", `${label} is required`);
    return null;
  }
  if (typeof value !== "string" || Number.isNaN(new Date(value).getTime())) throw fail("invalid_instant", `${label} must be an ISO instant`);
  return value;
}

function canonicalInstant(value) {
  if (value === null || value === undefined) return value;
  const raw = String(value);
  const utcText = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2}(?:\.\d+)?)$/u.exec(raw);
  const parsed = new Date(utcText ? `${utcText[1]}T${utcText[2]}Z` : raw);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toISOString();
}

function dateNow(now) {
  const value = typeof now === "function" ? now() : now ?? new Date();
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) throw fail("invalid_now", "now() must return a valid Date");
  return date;
}

function checkedText(value, label, max = 500) {
  if (typeof value !== "string" || !value || Buffer.byteLength(value) > max) throw fail("invalid_measurement", `${label} must be bounded text`);
  return value;
}

function measurementPath(value, label = "path") {
  if (value === null || value === undefined) return null;
  try {
    // Fact identity is the provider's literal path.  Publication ownership
    // normalizes trailing slashes at lookup time, but two literals may be
    // distinct storage facts (for example `/article/` and `/article`).
    const raw = checkedText(value, label, 1400);
    const parsed = new URL(raw, "https://audience.invalid");
    if (raw.startsWith("/")) {
      if (parsed.origin !== "https://audience.invalid" || /[\u0000-\u001f\u007f]/u.test(raw)) throw new Error("path");
      const queryOrFragment = raw.search(/[?#]/u);
      return (queryOrFragment === -1 ? raw : raw.slice(0, queryOrFragment)) || "/";
    }
    if (!raw.startsWith("https://")) throw new Error("path");
    return parsed.pathname || "/";
  }
  catch { throw fail("invalid_measurement", `${label} must be an absolute path`); }
}

function measurementLookupPath(value) {
  return value === null || value === undefined ? null : nativePathLookup(value, { maxBytes: 1400 });
}

function canonicalTimeZone(value) {
  const original = checkedText(value, "timeZone", 120);
  try {
    const canonical = new Intl.DateTimeFormat("en-US", { timeZone: original }).resolvedOptions().timeZone;
    if (!canonical) throw new Error("timezone");
    return { original, canonical };
  } catch { throw fail("invalid_timezone", `Unknown time zone: ${original}`); }
}

function selectorValue(value) {
  if (value === undefined || value === null) return {};
  if (typeof value !== "object" || Array.isArray(value) || Buffer.byteLength(JSON.stringify(value)) > 6000) {
    throw fail("invalid_selector", "scope.selector must be a bounded object");
  }
  if (/\b(?:password|token|secret|api[_-]?key|credential)\b/iu.test(JSON.stringify(value))) {
    throw fail("invalid_selector", "scope.selector cannot contain credentials");
  }
  return value;
}

function reportMetadata(input) {
  const metadata = {};
  for (const key of ["provenance", "facts", "unit", "granularity", "languageBasis"]) if (input[key] !== undefined) metadata[key] = structuredClone(input[key]);
  const serialized = JSON.stringify(metadata);
  if (Buffer.byteLength(serialized) > 32000 || /\b(?:password|token|secret|api[_-]?key|credential)\b/iu.test(serialized)) {
    throw fail("invalid_report", "report metadata must be bounded and credential-free");
  }
  return metadata;
}

function normalizeKind(value) {
  const kind = checkedText(value, "scope.kind", 100);
  const aliases = { arrivals: "inbound", clicks: "outbound", dailyTraffic: "traffic", dailySessions: "sessions" };
  return aliases[kind] ?? kind;
}

function normalizeScope(input) {
  if (!input || typeof input !== "object") throw fail("invalid_scope", "report.scope is required");
  const surfaceId = checkedText(input.surfaceId, "scope.surfaceId", 180);
  const provider = checkedText(input.provider ?? input.source ?? "provider", "scope.provider", 120);
  const kind = normalizeKind(input.kind ?? input.reportKind);
  const definitionVersion = input.definitionVersion === undefined ? 1 : input.definitionVersion;
  if (!Number.isSafeInteger(definitionVersion) || definitionVersion < 1) throw fail("invalid_scope", "scope.definitionVersion must be positive");
  const zone = canonicalTimeZone(input.timeZone ?? input.timezone ?? "UTC");
  const originalZone = input.originalTimeZone === undefined ? zone : canonicalTimeZone(input.originalTimeZone);
  if (originalZone.canonical !== zone.canonical) throw fail("invalid_timezone", "scope.originalTimeZone must identify the same canonical zone");
  const selector = selectorValue(input.selector);
  const selectorZoneValue = selector.timeZone ?? selector.timezone;
  if (provider === "ga4" && isGa4SeriesKind(kind) && selectorZoneValue !== undefined &&
      canonicalGa4TimeZone(selectorZoneValue) !== zone.canonical) {
    throw fail("invalid_timezone", "scope.selector.timeZone must identify the same canonical zone");
  }
  const identitySelector = { ...selector };
  delete identitySelector.backfillSince;
  const selectorFingerprint = digest(identitySelector);
  const capturedScopeId = input.identity === "captured" ? (input.capturedScopeId ?? input.id) : null;
  if (capturedScopeId !== null && (typeof capturedScopeId !== "string" || !/^[a-f0-9]{64}$/u.test(capturedScopeId))) {
    throw fail("invalid_scope", "captured scope identity must be a lowercase SHA-256 value");
  }
  const id = digest({ surfaceId, provider, kind, definitionVersion, timeZone: zone.canonical, selectorFingerprint,
    ...(capturedScopeId ? { capturedScopeId } : {}) });
  return { id, surfaceId, provider, kind, definitionVersion, timeZone: zone.canonical,
    originalTimeZone: originalZone.original, selectorFingerprint, selector: identitySelector,
    ...(capturedScopeId ? { identity: "captured", capturedScopeId } : {}) };
}

function reportBounds(report) {
  const rows = Array.isArray(report.rows) ? report.rows : [];
  const dates = rows.map((row) => row?.date).filter((value) => /^\d{4}-\d{2}-\d{2}$/u.test(value)).sort();
  const start = dateValue(report.start ?? dates[0], "report.start");
  const end = dateValue(report.end ?? dates.at(-1), "report.end");
  if (end <= start) throw fail("invalid_report", "report.end must be after report.start");
  return { start, end };
}

function normalizeCoverage(report, bounds) {
  const input = report.coverage ?? [{ start: bounds.start, end: bounds.end, status: report.status ?? "complete" }];
  if (!Array.isArray(input) || input.length > 500) throw fail("invalid_coverage", "report.coverage must be a bounded array");
  const segments = input.map((item) => {
    if (!item || typeof item !== "object") throw fail("invalid_coverage", "Invalid coverage segment");
    const start = dateValue(item.start, "coverage.start");
    const end = dateValue(item.end, "coverage.end");
    if (end <= start) throw fail("invalid_coverage", "coverage.end must be after coverage.start");
    const statuses = new Set(["complete", "partial", "unknown", "not-applicable", "failed"]);
    const status = item.status ?? "complete";
    if (!statuses.has(status)) throw fail("invalid_coverage", `Unsupported coverage status: ${status}`);
    return { start, end, status, reason: item.reason ?? null };
  }).sort((a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end));
  for (let index = 1; index < segments.length; index += 1) {
    if (segments[index - 1].end > segments[index].start) {
      throw fail("invalid_coverage", "coverage segments must not overlap");
    }
  }
  return segments;
}

function validateInstrumentationClaims(claims, label) {
  claims.forEach((claim, claimIndex) => {
    if (!claim || typeof claim !== "object" || Array.isArray(claim)) {
      throw fail("invalid_instrumentation", `${label}[${claimIndex}] must be an object`);
    }
    const prefix = `${label}[${claimIndex}]`;
    const start = dateValue(claim.start, `${prefix}.start`);
    const end = dateValue(claim.end, `${prefix}.end`);
    if (end <= start) throw fail("invalid_instrumentation", `${prefix}.end must be after ${prefix}.start`);
    if (claim.exceptions === undefined || claim.exceptions === null) return;
    if (!Array.isArray(claim.exceptions)) throw fail("invalid_instrumentation", `${prefix}.exceptions must be an array`);
    claim.exceptions.forEach((exception, exceptionIndex) => {
      if (!exception || typeof exception !== "object" || Array.isArray(exception)) {
        throw fail("invalid_instrumentation", `${prefix}.exceptions[${exceptionIndex}] must be an object`);
      }
      const exceptionPrefix = `${prefix}.exceptions[${exceptionIndex}]`;
      // An omitted bound inherits the half-open claim bound. Null remains
      // equivalent to omission for compatibility with the JSON/SQL reader.
      const exceptionStart = exception.start === undefined || exception.start === null
        ? start : dateValue(exception.start, `${exceptionPrefix}.start`);
      const exceptionEnd = exception.end === undefined || exception.end === null
        ? end : dateValue(exception.end, `${exceptionPrefix}.end`);
      if (exceptionEnd <= exceptionStart) throw fail("invalid_instrumentation", `${exceptionPrefix}.end must be after ${exceptionPrefix}.start`);
    });
  });
}

function validateInstrumentationQualifications(qualifications) {
  // Provider warning arrays and unrelated structured qualification fields are
  // intentionally opaque here. Only the date-bearing instrumentation
  // contract needs admission checks because readers cast these values to SQL
  // dates.
  if (Array.isArray(qualifications)) {
    const claimKeys = new Set(["start", "end", "section", "paths", "exceptions", "exhaustive"]);
    const claims = qualifications.filter((value) => value && typeof value === "object" && !Array.isArray(value) &&
      Object.keys(value).some((key) => claimKeys.has(key)));
    if (claims.length) validateInstrumentationClaims(claims, "qualifications");
    return;
  }
  if (!qualifications || typeof qualifications !== "object" || !Array.isArray(qualifications.instrumentation)) return;
  validateInstrumentationClaims(qualifications.instrumentation, "qualifications.instrumentation");
}

// Instrumentation scopes are report metadata, not fact identities. Canonicalize
// only the path-shaped values that the existing evaluator already admitted as
// slash-prefixed paths. Leave provider warnings, unrelated fields, and values
// the evaluator previously ignored byte-for-byte unchanged.
function normalizeInstrumentationScope(value) {
  if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//") || /[\u0000-\u001f\u007f]/u.test(value)) return value;
  // Persist the native pathname, not the lookup identity. The pathname keeps
  // a meaningful trailing slash in evidence while mergeInstrumentation uses
  // nativePathLookup below to match equivalent scope identities.
  try { return nativePathname(value, { maxBytes: 1300 }); }
  catch { return value; }
}

function normalizeInstrumentationQualifications(input) {
  const qualifications = structuredClone(input);
  const normalizeClaim = (claim) => {
    if (!claim || typeof claim !== "object" || Array.isArray(claim)) return claim;
    const result = { ...claim };
    if (Object.hasOwn(result, "section")) result.section = normalizeInstrumentationScope(result.section);
    if (Array.isArray(result.paths)) result.paths = result.paths.map(normalizeInstrumentationScope);
    if (Array.isArray(result.exceptions)) {
      result.exceptions = result.exceptions.map((exception) => {
        if (!exception || typeof exception !== "object" || Array.isArray(exception)) return exception;
        const normalized = { ...exception };
        if (Object.hasOwn(normalized, "path")) normalized.path = normalizeInstrumentationScope(normalized.path);
        if (Object.hasOwn(normalized, "section")) normalized.section = normalizeInstrumentationScope(normalized.section);
        return normalized;
      });
    }
    return result;
  };
  if (Array.isArray(qualifications)) return qualifications.map(normalizeClaim);
  if (!qualifications || typeof qualifications !== "object") return qualifications;
  if (Array.isArray(qualifications.instrumentation)) qualifications.instrumentation = qualifications.instrumentation.map(normalizeClaim);
  return qualifications;
}

function mergeInstrumentation(existing, replacement, start, end) {
  const oldRows = Array.isArray(existing) ? existing : [];
  const newRows = Array.isArray(replacement) ? replacement : [];
  const bounded = (row) => row && typeof row === "object" && typeof row.start === "string" && typeof row.end === "string" && row.end > row.start;
  // The claim is the covered scope, not the evidence details.  Keep this
  // stable across corrections that change exhaustive, exceptions, or reference,
  // and accept both historical section and paths representations.
  const scopeValue = (value) => {
    try { return normalizeCatalogPath(value) ?? "/"; }
    catch { return value.trim(); }
  };
  const scope = (row) => {
    const section = typeof row?.section === "string" && row.section.trim() ? [scopeValue(row.section)] : [];
    const paths = Array.isArray(row?.paths) ? [...new Set(row.paths.filter((value) => typeof value === "string" && value.trim()).map(scopeValue))].sort() : [];
    if (section.length) return { kind: "section", values: section };
    if (paths.length) return { kind: "paths", values: paths };
    return { kind: "section", values: ["/"] };
  };
  const details = (row) => stable(Object.fromEntries(Object.entries(row).filter(([key]) => key !== "start" && key !== "end")));
  const identity = (row) => stable({ scope: scope(row) });
  const scopeIdentities = (row) => {
    const value = scope(row);
    if (value.kind !== "paths") return [stable({ scope: value })];
    return value.values.map((path) => stable({ scope: { kind: "paths", values: [path] } }));
  };
  const pathValues = (row) => {
    const result = new Map();
    if (!Array.isArray(row?.paths)) return result;
    for (const value of row.paths) {
      if (typeof value !== "string" || !value.trim()) continue;
      const normalized = scopeValue(value);
      const values = result.get(normalized) ?? [];
      values.push(value);
      result.set(normalized, values);
    }
    return result;
  };
  const replacementWindows = new Map();
  for (const row of newRows.filter(bounded)) {
    for (const key of scopeIdentities(row)) {
      const windows = replacementWindows.get(key) ?? [];
      windows.push([row.start, row.end]);
      replacementWindows.set(key, windows);
    }
  }
  const explicitRetirement = replacement.length === 0;
  const subtract = (row, windows) => {
    let fragments = [row];
    for (const [left, right] of windows) {
      fragments = fragments.flatMap((fragment) => {
        if (fragment.end <= left || fragment.start >= right) return [fragment];
        return [
          ...(fragment.start < left ? [{ ...fragment, end: left }] : []),
          ...(fragment.end > right ? [{ ...fragment, start: right }] : []),
        ];
      });
    }
    return fragments;
  };
  const merged = [];
  for (const row of oldRows) {
    if (!bounded(row)) {
      merged.push(row);
      continue;
    }
    // A replacement supersedes the same evidence identity in each explicit
    // claim interval. Claim dates are independent from the report's fact
    // window, so a claim may extend beyond the acquired rows. Exact paths are
    // independent scopes even when a provider grouped them in one claim;
    // split only the affected paths so unrelated grouped evidence survives.
    if (explicitRetirement) {
      merged.push(...subtract(row, [[start, end]]));
      continue;
    }
    const value = scope(row);
    if (value.kind !== "paths") {
      const windows = replacementWindows.get(identity(row));
      if (windows?.length) merged.push(...subtract(row, windows));
      else merged.push({ ...row });
      continue;
    }
    const values = pathValues(row);
    const hasMatching = [...values.keys()].some((path) => replacementWindows.has(
      stable({ scope: { kind: "paths", values: [path] } }),
    ));
    if (!hasMatching) {
      merged.push({ ...row });
      continue;
    }
    for (const [path, rawValues] of values) {
      const windows = replacementWindows.get(stable({ scope: { kind: "paths", values: [path] } })) ?? [];
      const scoped = { ...row, paths: rawValues };
      merged.push(...(windows.length ? subtract(scoped, windows) : [scoped]));
    }
  }
  for (const row of newRows) if (bounded(row)) merged.push({ ...row });
  const deduped = new Map();
  for (const row of merged) {
    const key = `${identity(row)}\u0000${details(row)}\u0000${row.start}\u0000${row.end}`;
    deduped.set(key, row);
  }
  const result = [...deduped.values()].sort((a, b) => String(a.start ?? "").localeCompare(String(b.start ?? "")) ||
    String(a.end ?? "").localeCompare(String(b.end ?? "")));
  const compact = [];
  for (const row of result) {
    const prior = compact.at(-1);
    if (prior && identity(prior) === identity(row) && details(prior) === details(row) && prior.end >= row.start) prior.end = prior.end > row.end ? prior.end : row.end;
    else compact.push({ ...row });
  }
  return compact;
}

function mergedQualifications(existing, replacement, start, end) {
  const existingIsArray = Array.isArray(existing);
  const replacementIsArray = Array.isArray(replacement);
  const oldValue = existing && typeof existing === "object" && !existingIsArray ? existing : {};
  const nextValue = replacement && typeof replacement === "object" && !replacementIsArray ? replacement : {};
  const oldWarnings = existingIsArray ? existing : Array.isArray(oldValue.provider) ? oldValue.provider : [];
  const nextWarnings = replacementIsArray ? replacement : Array.isArray(nextValue.provider) ? nextValue.provider : [];
  // Two provider-only reports retain their established array contract. Once
  // structured evidence exists, provider warnings live beside it under the
  // explicit `provider` field rather than replacing instrumentation.
  if (existingIsArray && replacementIsArray) return [...new Set(replacement)];
  if (existingIsArray && !Object.keys(nextValue).length) return [...new Set(existing)];
  if (!Object.keys(oldValue).length && replacementIsArray) return [...new Set(replacement)];
  const result = { ...oldValue, ...nextValue };
  if (Object.hasOwn(nextValue, "partialDays") && Array.isArray(nextValue.partialDays)) {
    const retained = Array.isArray(oldValue.partialDays) ? oldValue.partialDays.filter((day) => day < start || day >= end) : [];
    const replacementDays = nextValue.partialDays.filter((day) => day >= start && day < end);
    result.partialDays = [...new Set([...retained, ...replacementDays])].sort();
  }
  if (replacementIsArray || Object.hasOwn(nextValue, "provider")) {
    if (nextWarnings.length) result.provider = [...new Set(nextWarnings)];
    else delete result.provider;
  } else if (oldWarnings.length) {
    result.provider = [...new Set(oldWarnings)];
  }
  if (Object.hasOwn(nextValue, "instrumentation") && Array.isArray(nextValue.instrumentation)) {
    result.instrumentation = mergeInstrumentation(oldValue.instrumentation, nextValue.instrumentation, start, end);
  }
  return result;
}

function normalizeReport(input) {
  if (!input || typeof input !== "object") throw fail("invalid_report", "report is required");
  const scope = normalizeScope(input.scope);
  const sliceKey = checkedText(input.sliceKey, "report.sliceKey", 200);
  const bounds = reportBounds(input);
  const coverage = normalizeCoverage(input, bounds);
  const qualifications = normalizeInstrumentationQualifications(input.qualifications ?? {});
  validateInstrumentationQualifications(qualifications);
  const observedAt = instantValue(input.observedAt, "report.observedAt");
  const status = input.status ?? (coverage.every((item) => item.status === "complete") ? "complete" : "partial");
  if (!["complete", "partial", "unknown", "failed"].includes(status)) throw fail("invalid_report", "Invalid report status");
  const rows = Array.isArray(input.rows) ? input.rows : [];
  if (rows.length > 100000) throw fail("invalid_report", "report.rows exceeds the bounded import limit");
  if (coverage.some((item) => item.start < bounds.start || item.end > bounds.end)) {
    throw fail("invalid_coverage", "coverage must stay within the report interval");
  }
  if (typedObservationKinds.has(scope.kind)) {
    for (const row of rows) {
      if (row?.kind === "observation") continue;
      const day = rowDate(row);
      if (day < bounds.start || day >= bounds.end) throw fail("invalid_row", "capture source date outside report");
    }
  }
  const explicitObservations = Array.isArray(input.observations) ? input.observations : rows.filter((row) => row?.kind === "observation");
  const observations = [...typedObservationInputs(scope.kind, rows, input.observedAt, { reportStatus: status, segments: coverage }), ...explicitObservations];
  const languageBasis = normalizeLanguageBasis(input.languageBasis);
  const normalized = { input, scope, sliceKey, start: bounds.start, end: bounds.end, coverage, languageBasis,
    languageBasisExplicit: input.languageBasis !== undefined,
    observedAt, status, incomingStatus: status, basis: input.basis ?? "provider", qualifications, metadata: reportMetadata(input), rows, observations };
  const boundedRows = normalizedRows(normalized);
  if (boundedRows.some(({ date }) => date < bounds.start || date >= bounds.end)) {
    throw fail("invalid_row", "dated measurement rows must stay within the report interval");
  }
  // Run all shape and bounded-value checks before a caller enters a write
  // transaction.  writeReport repeats normalization for its SQL mapping, but
  // provider failures must not consume transaction time or leave an open
  // transaction while malformed rows are discovered.
  const checked = observations.map(raw => observationValue(raw, { ...normalized, reportId: "validation" }));
  rejectDuplicateCaptures(scope.kind, checked);
  return normalized;
}

function normalizePublicationPaths(input) {
  if (input === undefined) return [];
  if (!Array.isArray(input) || input.length > 10000) throw fail("invalid_publication_paths", "publicationPaths must be a bounded array");
  const normalized = input.map((raw, index) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw fail("invalid_publication_path", `publicationPaths[${index}] must be an object`);
    const surfaceId = checkedText(raw.surfaceId ?? raw.sourceId, `publicationPaths[${index}].surfaceId`, 180);
    let path;
    try { path = normalizeCatalogPath(checkedText(raw.path, `publicationPaths[${index}].path`, 1400)); }
    catch { throw fail("invalid_publication_path", `publicationPaths[${index}].path must be an absolute path`); }
    const during = raw.validDuring && typeof raw.validDuring === "object" ? raw.validDuring : raw;
    const validStart = during.validStart ?? during.start ?? null;
    const validEnd = during.validEnd ?? during.end ?? null;
    if (validStart !== null && validStart !== undefined) dateValue(validStart, `publicationPaths[${index}].validStart`);
    if (validEnd !== null && validEnd !== undefined) dateValue(validEnd, `publicationPaths[${index}].validEnd`);
    if (validStart && validEnd && validEnd <= validStart) throw fail("invalid_publication_path", `publicationPaths[${index}] has an empty or reversed interval`);
    const publicationId = raw.publicationId === undefined || raw.publicationId === null ? null : checkedText(raw.publicationId, `publicationPaths[${index}].publicationId`, 500);
    const provenance = raw.provenance ?? {};
    if (!provenance || typeof provenance !== "object" || Array.isArray(provenance) || Buffer.byteLength(JSON.stringify(provenance)) > 16000 ||
        /\b(?:password|token|secret|api[_-]?key|credential)\b/iu.test(JSON.stringify(provenance))) {
      throw fail("invalid_publication_path", "Path provenance must be bounded and credential-free");
    }
    return { surfaceId, path, validStart: validStart ?? null, validEnd: validEnd ?? null, publicationId, provenance: structuredClone(provenance) };
  });
  const deduped = new Map();
  for (const row of normalized) {
    const key = stable([row.surfaceId, row.path, row.validStart, row.validEnd]);
    const prior = deduped.get(key);
    if (prior && prior.publicationId !== row.publicationId) throw fail("publication_path_conflict", "The same path interval has conflicting publication IDs");
    deduped.set(key, row);
  }
  const groups = new Map();
  for (const row of deduped.values()) (groups.get(`${row.surfaceId}\u0000${row.path}`) ?? groups.set(`${row.surfaceId}\u0000${row.path}`, []).get(`${row.surfaceId}\u0000${row.path}`)).push(row);
  for (const rows of groups.values()) {
    const finite = rows.filter((row) => row.validStart && row.validEnd).sort((left, right) => left.validStart.localeCompare(right.validStart) || left.validEnd.localeCompare(right.validEnd));
    for (let index = 1; index < finite.length; index += 1) {
      if (finite[index].validStart < finite[index - 1].validEnd) throw fail("publication_path_overlap", "Finite publication path intervals must not overlap");
    }
  }
  return [...deduped.values()];
}

function normalizePathCorrections(input) {
  if (input === undefined) return [];
  if (!Array.isArray(input) || input.length > 1000) throw fail("invalid_publication_path_corrections", "pathCorrections must be a bounded array");
  return input.map((raw, index) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw fail("invalid_publication_path_correction", `pathCorrections[${index}] must be an object`);
    const from = raw.from && typeof raw.from === "object" ? raw.from : raw;
    const to = raw.to && typeof raw.to === "object" ? raw.to : null;
    if (!to) throw fail("invalid_publication_path_correction", `pathCorrections[${index}].to is required`);
    const base = normalizePublicationPaths([{ ...raw, ...from, surfaceId: raw.surfaceId, path: raw.path, publicationId: from.publicationId }])[0];
    const replacement = normalizePublicationPaths([{ ...raw, ...to, surfaceId: raw.surfaceId, path: raw.path }])[0];
    if (!Number.isSafeInteger(raw.expectedRevision) || raw.expectedRevision < 1) throw fail("invalid_publication_path_correction", "expectedRevision must be a positive integer");
    return { surfaceId: base.surfaceId, path: base.path, from: base, to: replacement, expectedRevision: raw.expectedRevision };
  });
}

function rowDate(row) { return dateValue(row.date, "row.date"); }

function normalizeLanguage(value) {
  const language = value ?? "unassigned";
  if (!["en", "es", "unassigned"].includes(language)) throw fail("invalid_language", `Unsupported measurement language: ${language}`);
  return language;
}

function normalizeLanguageBasis(value) {
  const basis = value ?? "legacy";
  if (!["native", "path", "legacy"].includes(basis)) throw fail("invalid_language_basis", `Unsupported language basis: ${basis}`);
  return basis;
}

function rejectDuplicateMeasurementGrains(kind, rows) {
  if (!(kind === "traffic" || kind === "inbound" || kind === "outbound")) return;
  const seen = new Set();
  for (const row of rows) {
    const peer = kind === "inbound"
      ? [row.sourceId, row.medium, row.campaign]
      : kind === "outbound" ? [row.destinationId] : [];
    const key = stable([row.date, row.language, row.path, ...peer]);
    if (seen.has(key)) throw fail("duplicate_measurement_grain", `The ${kind} report contains the same storage grain more than once`);
    seen.add(key);
  }
}

function normalizedRows(report) {
  const kind = report.scope.kind;
  if (!["sessions", "traffic", "inbound", "outbound", "email", "emailActivity", "verified-signups", "signups", "subscriptionSignups"].includes(kind)) {
    // These families are represented by one observation per metric and
    // subject. Keeping their source rows out of a generic payload table is
    // what makes the typed observation path the only reader/writer.
    if (["postStats", "subscriptionStock", "counterSnapshot"].includes(kind)) return [];
    if (report.rows.every((row) => row?.kind === "observation")) return [];
    throw fail("unsupported_report_kind", `Unsupported report kind: ${kind}`);
  }
  const rows = report.rows.map((raw) => {
    if (!raw || typeof raw !== "object") throw fail("invalid_row", "Measurement row must be an object");
    const date = rowDate(raw);
    if (kind === "sessions") return { date, sessions: raw.sessions === null ? null : count(raw.sessions, "sessions") };
    if (kind === "traffic") return { date, language: normalizeLanguage(raw.language), languageBasis: normalizeLanguageBasis(raw.languageBasis ?? report.languageBasis), languageBasisExplicit: raw.languageBasis !== undefined || report.languageBasisExplicit, path: measurementPath(raw.path, "row.path"), views: raw.views === null ? null : count(raw.views, "views") };
    if (kind === "inbound") return { date, language: normalizeLanguage(raw.language), languageBasis: normalizeLanguageBasis(raw.languageBasis ?? report.languageBasis), languageBasisExplicit: raw.languageBasis !== undefined || report.languageBasisExplicit, path: measurementPath(raw.path, "row.path"), sourceId: raw.sourceId ?? null,
      medium: raw.medium ?? null, campaign: raw.campaign ?? null, sessions: raw.sessions === null ? null : count(raw.sessions, "sessions") };
    if (kind === "outbound") return { date, language: normalizeLanguage(raw.language), languageBasis: normalizeLanguageBasis(raw.languageBasis ?? report.languageBasis), languageBasisExplicit: raw.languageBasis !== undefined || report.languageBasisExplicit, path: measurementPath(raw.path, "row.path"), destinationId: raw.destinationId ?? null,
      clicks: raw.clicks === null ? null : count(raw.clicks, "clicks") };
    if (kind === "email" || kind === "emailActivity") return { date, observedAt: instantValue(raw.observedAt, "row.observedAt", false), opens: nullableCount(raw.opens, "opens"),
      uniqueOpens: nullableCount(raw.uniqueOpens, "uniqueOpens"), verifiedClicks: nullableCount(raw.verifiedClicks, "verifiedClicks"), uniqueVerifiedClicks: nullableCount(raw.uniqueVerifiedClicks, "uniqueVerifiedClicks") };
    if (kind === "verified-signups" || kind === "signups" || kind === "subscriptionSignups") return { date, language: normalizeLanguage(raw.language), coverage: kind === "subscriptionSignups"
        ? sourceCoverage({ date, coverage: raw.coverage }, report.coverage, report.incomingStatus ?? report.status)
        : effectiveObservationCoverage(raw.coverage, report.incomingStatus ?? report.status),
      value: nullableCount(kind === "subscriptionSignups" && Object.hasOwn(raw, "newSubscriptions") ? raw.newSubscriptions : raw.value, "value"), observedCount: nullableCount(raw.observedCount, "observedCount"), observedIntervals: raw.observedIntervals ?? [],
      statuses: kind === "subscriptionSignups" && raw.byStatus
        ? Object.entries(raw.byStatus).map(([status, value]) => ({ status, value }))
        : Array.isArray(raw.statuses ?? raw.statusBreakdown) ? structuredClone(raw.statuses ?? raw.statusBreakdown) : [],
      attributions: Array.isArray(raw.attributions ?? raw.attribution) ? structuredClone(raw.attributions ?? raw.attribution).map((item) => ({
        ...item,
        source: item.source ?? item.utm_source ?? null,
        medium: item.medium ?? item.utm_medium ?? null,
        campaign: item.campaign ?? item.utm_campaign ?? null,
        term: item.term ?? item.utm_term ?? null,
        content: item.content ?? item.utm_content ?? null,
        utmChannel: item.utmChannel ?? item.utm_channel ?? null,
        landingPage: item.landingPage ?? item.landing_page ?? null,
        value: item.value ?? item.subscriptions ?? item.count ?? null,
      })) : [] };
    throw fail("unsupported_report_kind", `Unsupported report kind: ${kind}`);
  });
  rejectDuplicateMeasurementGrains(kind, rows);
  return rows.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
}

const typedObservationKinds = new Set(["postStats", "subscriptionStock", "counterSnapshot"]);

function nextDate(value) {
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime())) return null;
  return new Date(parsed.getTime() + 86400000).toISOString().slice(0, 10);
}

function datePart(value) {
  if (typeof value !== "string") return null;
  const match = /^(\d{4}-\d{2}-\d{2})/u.exec(value);
  return match?.[1] ?? null;
}

function typedProvenance(kind, row, metricKey) {
  const provenance = { origin: "typed-report", family: kind, metricKey, sourceDate: row.date };
  for (const key of ["providerId", "contentId", "title", "publishedAt", "platform", "channel"]) {
    if (row[key] !== undefined && row[key] !== null) provenance[key] = row[key];
  }
  if (kind === "postStats" && row.platform === "email" && Object.hasOwn(row, "webViews")) provenance.reportedWebViews = row.webViews;
  return provenance;
}

function sourceCoverage(row, segments, status) {
  const segment = segments.find((part) => part.start <= row.date && row.date < part.end);
  const value = row.coverage ?? segment?.status ?? "unknown";
  return effectiveObservationCoverage(["complete", "partial"].includes(value) ? value : "unknown", status);
}

function typedObservationInputs(kind, rows, reportObservedAt, { reportStatus, segments }) {
  if (!typedObservationKinds.has(kind)) return [];
  const result = [];
  const add = (row, metric, unit, metricKey, value, {
    subjectKey = null, periodStart = row.date, periodEnd = nextDate(row.date), asOf = row.observedAt ?? reportObservedAt,
    language = null, coverage = sourceCoverage(row, segments, reportStatus)
  } = {}) => {
    const provenance = typedProvenance(kind, row, metricKey);
    const observedAt = instantValue(row.observedAt ?? reportObservedAt, `${kind}.${metricKey}.observedAt`);
    const normalizedAsOf = asOf === null ? null : instantValue(asOf, `${kind}.${metricKey}.asOf`);
    result.push({ metric, unit, value, subjectKey, language, basis: "snapshot", periodStart, periodEnd,
      asOf: normalizedAsOf, observedAt, coverage, provenance });
  };
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    if (kind === "subscriptionStock") {
      if (!Object.hasOwn(row, "activeSubscriptions")) continue;
      const asOf = row.observedAt ?? (row.date === datePart(reportObservedAt) ? reportObservedAt : null);
      const subjectKey = `subscription-stock:${row.date}:${canonicalInstant(asOf)}`;
      add(row, "newsletter-subscribers", "subscribers", "activeSubscriptions", row.activeSubscriptions,
        { subjectKey, periodStart: row.date, periodEnd: nextDate(row.date), asOf });
      continue;
    }
    const language = row.language === undefined || row.language === null ? null : normalizeLanguage(row.language);
    const platform = String(row.platform ?? "").toLowerCase();
    const channel = String(row.channel ?? "").toLowerCase();
    const emailApplicable = platform === "both" || platform.includes("email") || channel.includes("email") || (!platform && !channel && row.email !== undefined);
    const webApplicable = platform === "both" || platform.includes("web") || channel === "publication" || channel.includes("publication") ||
      (!platform && !channel && Object.hasOwn(row, "webViews"));
    const publishedDate = datePart(row.publishedAt) ?? row.date;
    const subjectKey = row.providerId ?? `legacy-post:${row.date}:${row.publishedAt ?? ""}:${row.title ?? ""}:${row.platform ?? ""}:${row.channel ?? ""}:${language ?? ""}`;
    const common = { periodStart: publishedDate, periodEnd: nextDate(publishedDate), language, subjectKey };
    if (kind === "postStats") {
      // Beehiiv returns webViews: 0 for an email-only send. That is source
      // evidence but not a web measurement for the edition.
      if (webApplicable && Object.hasOwn(row, "webViews")) {
        add(row, "content-performance", "article-views", "webViews", row.webViews, common);
      }
      const email = row.email && typeof row.email === "object" && !Array.isArray(row.email) ? row.email : {};
      if (emailApplicable) {
        for (const [field, metric, unit] of [
          ["delivered", "newsletter-email-delivered", "delivered"],
          ["opens", "newsletter-email-opens", "opens"],
          ["uniqueOpens", "newsletter-email-unique-opens", "opens"],
          ["verifiedClicks", "newsletter-email-verified-clicks", "clicks"],
          ["uniqueVerifiedClicks", "newsletter-email-unique-verified-clicks", "clicks"],
        ]) {
          if (Object.hasOwn(email, field)) add(row, metric, unit, `email.${field}`, email[field], common);
        }
      }
      continue;
    }
    const contentId = typeof row.contentId === "string" && row.contentId ? row.contentId : null;
    if (!Object.hasOwn(row, "views")) continue;
    add(row, "article-views", "views", "views", row.views,
      { ...common, subjectKey: contentId ?? `counter:${row.date}:${row.title ?? ""}`, language });
  }
  return result;
}

function count(value, label) {
  if (!Number.isSafeInteger(value) || value < 0) throw fail("invalid_count", `${label} must be a non-negative integer`);
  return value;
}

function nullableCount(value, label) { return value === null || value === undefined ? null : count(value, label); }

function effectiveObservationCoverage(value, status) {
  const coverage = value ?? "complete";
  if (status === "failed" || status === "unknown") return "unknown";
  return coverage;
}

function rejectDuplicateCaptures(kind, observations) {
  if (!typedObservationKinds.has(kind)) return;
  const ids = new Set();
  const keys = new Set();
  for (const observation of observations) {
    if (ids.has(observation.id) || keys.has(observation.naturalKey)) {
      throw fail("duplicate_measurement_grain", "Repeated observation in one capture");
    }
    ids.add(observation.id);
    keys.add(observation.naturalKey);
  }
}

function observationValue(raw, report, fallbackId = null) {
  if (!raw || typeof raw !== "object") throw fail("invalid_observation", "Observation must be an object");
  const metric = checkedText(raw.metric, "observation.metric", 180);
  const unit = checkedText(raw.unit, "observation.unit", 80);
  validateObservationUnit(metric, unit);
  const language = raw.language === undefined || raw.language === null ? null : normalizeLanguage(raw.language);
  const periodStart = raw.periodStart === undefined || raw.periodStart === null ? null : dateValue(raw.periodStart, "observation.periodStart");
  const periodEnd = raw.periodEnd === undefined || raw.periodEnd === null ? null : dateValue(raw.periodEnd, "observation.periodEnd");
  if (periodStart && periodEnd && periodEnd <= periodStart) throw fail("invalid_observation", "observation.periodEnd must be after periodStart");
  const asOf = instantValue(raw.asOf, "observation.asOf", false);
  const observedAt = instantValue(raw.observedAt ?? report.observedAt, "observation.observedAt");
  const value = raw.value === undefined ? raw.originalValue : raw.value;
  if (typedObservationKinds.has(report.scope?.kind)) nullableCount(value, metric);
  if (value !== null && value !== undefined && (typeof value !== "number" || !Number.isFinite(value) || value < 0)) throw fail("invalid_observation", "observation.value must be non-negative numeric");
  const subject = { publicationId: raw.publicationId ?? null, recordingId: raw.recordingId ?? null, bookId: raw.bookId ?? null, courseId: raw.courseId ?? null };
  if (Object.values(subject).filter((item) => item !== null).length > 1) throw fail("invalid_observation", "Only one observation subject is allowed");
  let provenance = raw.provenance ?? {};
  if (metric === "content-performance" && typeof provenance === "object" && !Array.isArray(provenance)) {
    provenance = { ...provenance };
    for (const field of ["source", "evidence", "measure", "timeZone"]) {
      if (typeof raw[field] === "string") provenance[field] = raw[field];
    }
  }
  if (typeof provenance !== "object" || Array.isArray(provenance) || Buffer.byteLength(JSON.stringify(provenance)) > 16000 ||
      /\b(?:password|token|secret|api[_-]?key|credential)\b/iu.test(JSON.stringify(provenance))) {
    throw fail("invalid_observation", "observation.provenance must be bounded and credential-free");
  }
  const subjectKey = raw.subjectKey ?? raw.subject_key ?? raw.provenance?.facts?.id ??
    ((raw.publicationId === undefined || raw.publicationId === null) ? raw.contentId : null) ??
    (raw.window !== undefined || raw.period !== undefined || raw.periodKey !== undefined
      ? `${raw.windowStart ?? raw.provenance?.windowStart ?? periodStart ?? ""}|${raw.window ?? raw.period ?? raw.periodKey}`
      : Array.isArray(raw.deliveryIds) && raw.deliveryIds.length ? `delivery:${[...new Set(raw.deliveryIds)].sort().join(",")}` : null);
  if (subjectKey !== null && subjectKey !== undefined) checkedText(subjectKey, "observation.subjectKey", 500);
  // The stable observation identity is independent of the report row that
  // currently carries it. Reports can be replaced while the same fact and
  // its correction/selection remain addressable.
  const natural = { metric, ...subject, language, basis: raw.basis ?? "period", periodStart, periodEnd, asOf };
  // The same provider subject and instant can occur in multiple publications
  // or selector definitions. Keep those captures separate across report scopes.
  const identity = { ...natural, subjectKey: subjectKey ?? null };
  if (typedObservationKinds.has(report.scope?.kind)) identity.scopeId = report.scope.id;
  const id = raw.id ?? fallbackId ?? `obs-${digest(identity).slice(0, 48)}`;
  return { id, subjectKey: subjectKey ?? null, reportId: report.reportId, metric, ...subject,
    language, basis: raw.basis ?? "period", originalValue: value ?? null, unit,
    periodStart, periodEnd, asOf, observedAt, provenance,
    coverage: effectiveObservationCoverage(raw.coverage, report.incomingStatus ?? report.status),
    deliveryIds: Array.isArray(raw.deliveryIds) ? [...new Set(raw.deliveryIds.map((id) => checkedText(id, "observation.deliveryIds", 200)))] : [], naturalKey: digest({ ...natural, subjectKey: subjectKey ?? null }) };
}

async function call(dataApi, operation, params = {}) { return dataApi(operation, params); }

async function begin(dataApi, readOnly = false) {
  const result = await call(dataApi, "BeginTransaction");
  if (!result?.transactionId) throw fail("transaction_failed", "Data API did not return transaction ID");
  if (readOnly) {
    try { await call(dataApi, "ExecuteStatement", { transactionId: result.transactionId, sql: "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY" }); }
    catch (error) { await rollback(dataApi, result.transactionId); throw error; }
  }
  return result.transactionId;
}

async function rollback(dataApi, transactionId) {
  try { if (transactionId) await call(dataApi, "RollbackTransaction", { transactionId }); } catch { /* preserve original error */ }
}

async function query(dataApi, transactionId, sql, values = []) {
  const result = await call(dataApi, "ExecuteStatement", { transactionId, sql, parameters: values });
  const rows = rowsOf(result);
  if (rows.length > maxRows) throw fail("result_too_large", "Measurement query exceeds the bounded read limit");
  return rows;
}

async function queryPaged(dataApi, transactionId, sql, values = [], pageSize = 64) {
  const result = [];
  for (let offset = 0; ; offset += pageSize) {
    const page = await query(dataApi, transactionId, `${sql} LIMIT ${pageSize} OFFSET ${offset}`, values);
    result.push(...page);
    if (page.length < pageSize) return result;
  }
}

async function execute(dataApi, transactionId, sql, values = {}) {
  return call(dataApi, "ExecuteStatement", { transactionId, sql,
    parameters: Object.entries(values).map(([name, value]) => param(name, value)) });
}

async function batch(dataApi, transactionId, sql, sets) {
  if (!sets.length) return;
  const maxRequestBytes = 3.5 * 1024 * 1024;
  let chunk = [];
  let bytes = 0;
  const encode = (set) => Object.entries(set).map(([name, value]) => param(name, value));
  const flush = async () => {
    if (!chunk.length) return;
    await call(dataApi, "BatchExecuteStatement", { transactionId, sql,
      parameterSets: chunk });
    chunk = [];
    bytes = 0;
  };
  for (const set of sets) {
    // The RDS Data API limits the serialized parameterSets envelope, not the
    // caller's normalized row.  Count the exact values that will be sent so a
    // large JSONB fact cannot push a batch over the request limit.
    const encoded = encode(set);
    const size = Buffer.byteLength(JSON.stringify(encoded));
    if (size > 64 * 1024) throw fail("row_too_large", "A measurement row exceeds the 64 KiB Data API bound");
    if (chunk.length >= 200 || bytes + size > maxRequestBytes) await flush();
    chunk.push(encoded);
    bytes += size;
  }
  await flush();
}

async function withRead(dataApi, fn) {
  const transactionId = await begin(dataApi, true);
  try { const result = await fn(transactionId); await call(dataApi, "CommitTransaction", { transactionId }); return result; }
  catch (error) { await rollback(dataApi, transactionId); throw error; }
}

async function withWrite(dataApi, fn, { command = null, hashValue = null } = {}) {
  return withOperationWrite({
    begin: () => begin(dataApi), fn,
    commit: (transactionId) => call(dataApi, "CommitTransaction", { transactionId }),
    rollback: (transactionId) => rollback(dataApi, transactionId),
    readReceipt: (operation, hash) => readReceipt(dataApi, operation, hash),
    command, hashValue
  });
}

async function state(dataApi, transactionId, lock = false) {
  const rows = await query(dataApi, transactionId,
    `SELECT config_revision, data_revision FROM ${ns}.catalog_state WHERE singleton = true${lock ? " FOR UPDATE" : ""}`);
  if (!rows[0]) throw fail("not_migrated", "Catalog migration has not been applied");
  return { configRevision: rows[0][0] ?? null, dataRevision: Number(rows[0][1] ?? 0) };
}

async function bump(dataApi, transactionId) {
  const rows = await query(dataApi, transactionId,
    `UPDATE ${ns}.catalog_state SET data_revision = data_revision + 1, measurement_revision = measurement_revision + 1, updated_at = clock_timestamp()
     WHERE singleton = true RETURNING data_revision`);
  return Number(rows[0]?.[0] ?? 0);
}

async function existingReceipt(dataApi, transactionId, command, hashValue) {
  if (!command.operationId) return null;
  const rows = await query(dataApi, transactionId,
    `SELECT payload_hash, result FROM ${ns}.operation_receipt WHERE operation_id = :operation_id FOR UPDATE`,
    [param("operation_id", command.operationId)]);
  if (!rows[0]) return null;
  if (rows[0][0] !== hashValue) throw fail("operation_id_conflict", "Operation ID was already used for different content");
  return json(rows[0][1], {});
}

async function readReceipt(dataApi, command, hashValue) {
  if (!command.operationId) return null;
  return withRead(dataApi, async (transactionId) => {
    const rows = await query(dataApi, transactionId,
      `SELECT payload_hash, result FROM ${ns}.operation_receipt WHERE operation_id = :operation_id`, [param("operation_id", command.operationId)]);
    if (!rows[0]) return null;
    if (rows[0][0] !== hashValue) throw fail("operation_id_conflict", "Operation ID was already used for different content");
    return json(rows[0][1], {});
  });
}

async function saveReceipt(dataApi, transactionId, command, hashValue, result) {
  if (!command.operationId) return result;
  // A replay must describe the original acquisition, even after a later refresh
  // has replaced that slice. Store its coverage once and omit provider payloads.
  const acquisition = command.action === "acquire" && result.report;
  const stored = {
    dataRevision: result.dataRevision,
    ...(acquisition ? { rowCount: result.rowCount, observationCount: result.observationCount } : {}),
    receipt: result.receipt,
    ...(result.failed ? { failed: true, error: result.error } : {}),
    ...(result.observation ? { observation: result.observation } : {}),
    ...(result.report ? { report: { id: result.report.id, scope: result.report.scope, sliceKey: result.report.sliceKey, revision: result.report.revision,
      ...(acquisition ? { observedAt: acquisition.observedAt, start: acquisition.start, end: acquisition.end,
        status: acquisition.status, coverage: acquisition.coverage } : {}) } } : {}),
    ...(Array.isArray(result.reports) ? { reports: result.reports.map((item) => ({ report: { id: item.report.id, scope: item.report.scope, sliceKey: item.report.sliceKey, revision: item.report.revision } })) } : {})
  };
  await execute(dataApi, transactionId,
    `INSERT INTO ${ns}.operation_receipt (operation_id, action, payload_hash, result)
     VALUES (:operation_id, :action, :payload_hash, CAST(:result AS jsonb))`,
    { operation_id: command.operationId, action: command.action, payload_hash: hashValue, result: JSON.stringify(stored) });
  return result;
}

function resultFor(action, operationId, revision, extra = {}) {
  return { ...extra, dataRevision: revision, receipt: { operationId: operationId ?? null, action } };
}

function expectedConfig(command, current) {
  if (command.expectedConfigRevision !== undefined && command.expectedConfigRevision !== current.configRevision) {
    throw fail("config_revision_conflict", "Measurement operation used a stale catalog configuration");
  }
}

async function ensureSurface(dataApi, transactionId, surfaceId) {
  await execute(dataApi, transactionId,
    `INSERT INTO ${ns}.surface (id) VALUES (:id) ON CONFLICT (id) DO UPDATE SET updated_at = clock_timestamp()`, { id: surfaceId });
}

async function ensureScope(dataApi, transactionId, scope) {
  await ensureSurface(dataApi, transactionId, scope.surfaceId);
  await execute(dataApi, transactionId,
    `INSERT INTO ${ns}.report_scope
      (id, surface_id, provider, report_kind, definition_version, time_zone, original_time_zone, selector_fingerprint, selector, captured_scope_id)
     VALUES (:id, :surface_id, :provider, :report_kind, :definition_version, :time_zone, :original_time_zone, :selector_fingerprint, CAST(:selector AS jsonb), :captured_scope_id)
     ON CONFLICT (id) DO UPDATE SET original_time_zone = EXCLUDED.original_time_zone, selector = EXCLUDED.selector, captured_scope_id = EXCLUDED.captured_scope_id`,
    { id: scope.id, surface_id: scope.surfaceId, provider: scope.provider, report_kind: scope.kind, definition_version: scope.definitionVersion,
      time_zone: scope.timeZone, original_time_zone: scope.originalTimeZone, selector_fingerprint: scope.selectorFingerprint, selector: JSON.stringify(scope.selector), captured_scope_id: scope.capturedScopeId ?? null });
}

async function loadReport(dataApi, transactionId, scope, sliceKey, lock = false) {
  const rows = await query(dataApi, transactionId,
    `SELECT r.id, r.slice_key, r.revision, r.observed_at, r.collected_at, r.period_start, r.period_end, r.status, r.basis, r.qualifications, r.metadata,
            s.id, s.surface_id, s.provider, s.report_kind, s.definition_version, s.time_zone, s.original_time_zone, s.selector, s.captured_scope_id
       FROM ${ns}.report r JOIN ${ns}.report_scope s ON s.id = r.scope_id
      WHERE r.scope_id = :scope_id AND r.slice_key = :slice_key${lock ? " FOR UPDATE" : ""}`,
    [param("scope_id", scope.id), param("slice_key", sliceKey)]);
  if (!rows[0]) return null;
  const row = rows[0];
  const metadata = json(row[10], {});
  return { id: row[0], sliceKey: row[1], revision: Number(row[2]), observedAt: canonicalInstant(row[3]), collectedAt: canonicalInstant(row[4]), start: row[5], end: row[6], status: row[7], basis: row[8], qualifications: json(row[9], {}), metadata,
    scope: { id: row[11], surfaceId: row[12], provider: row[13], kind: row[14], definitionVersion: Number(row[15]), timeZone: row[16], originalTimeZone: row[17], selector: json(row[18], {}), ...(row[19] ? { identity: "captured", capturedScopeId: row[19] } : {}) } };
}

async function loadCoverage(dataApi, transactionId, reportId) {
  const rows = await query(dataApi, transactionId,
    `SELECT start_day, end_day, status, reason FROM ${ns}.report_coverage WHERE report_id = :report_id ORDER BY start_day, end_day`,
    [param("report_id", reportId)]);
  return rows.map((row) => ({ start: row[0], end: row[1], status: row[2], ...(row[3] === null ? {} : { reason: row[3] }) }));
}

async function loadAttempt(dataApi, transactionId, scope, sliceKey) {
  const rows = await query(dataApi, transactionId,
    `SELECT last_attempt, last_success FROM ${ns}.report_attempt WHERE scope_id = :scope_id AND slice_key = :slice_key`,
    [param("scope_id", scope.id), param("slice_key", sliceKey)]);
  if (!rows[0]) return null;
  return { lastAttempt: json(rows[0][0]), lastSuccess: json(rows[0][1]) };
}

function outputReport(report, coverage) {
  return { id: report.id, scope: report.scope, sliceKey: report.sliceKey, revision: report.revision,
    observedAt: report.observedAt, collectedAt: report.collectedAt, start: report.start, end: report.end,
    status: report.status, basis: report.basis, qualifications: report.qualifications, ...report.metadata, coverage };
}

async function loadRows(dataApi, transactionId, report) {
  const kind = report.scope.kind;
  if (kind === "sessions") {
    return (await queryPaged(dataApi, transactionId, `SELECT day, sessions FROM ${ns}.daily_sessions WHERE report_id = :report_id ORDER BY day`, [param("report_id", report.id)])).map((row) => ({ date: row[0], sessions: row[1] === null ? null : Number(row[1]) }));
  }
  if (kind === "traffic") {
    return (await queryPaged(dataApi, transactionId, `SELECT day, language, language_basis, path, views, language_basis_explicit FROM ${ns}.daily_traffic WHERE report_id = :report_id ORDER BY day, language, path`, [param("report_id", report.id)] )).map((row) => ({ date: row[0], language: row[1], ...(row[2] && (row[2] !== "legacy" || row[5]) ? { languageBasis: row[2] } : {}), path: row[3], views: row[4] === null ? null : Number(row[4]) }));
  }
  if (kind === "inbound") {
    return (await queryPaged(dataApi, transactionId, `SELECT day, landing_path, language, language_basis, from_surface_id, medium, campaign, sessions, language_basis_explicit FROM ${ns}.daily_arrival WHERE report_id = :report_id ORDER BY day, landing_path, language, from_surface_id, medium, campaign`, [param("report_id", report.id)])).map((row) => ({ date: row[0], path: row[1], language: row[2], ...(row[3] && (row[3] !== "legacy" || row[8]) ? { languageBasis: row[3] } : {}), sourceId: row[4], medium: row[5], campaign: row[6], sessions: row[7] === null ? null : Number(row[7]) }));
  }
  if (kind === "outbound") {
    return (await queryPaged(dataApi, transactionId, `SELECT day, path, language, language_basis, to_surface_id, clicks, language_basis_explicit FROM ${ns}.daily_click WHERE report_id = :report_id ORDER BY day, path, language, to_surface_id`, [param("report_id", report.id)] )).map((row) => ({ date: row[0], path: row[1], language: row[2], ...(row[3] && (row[3] !== "legacy" || row[6]) ? { languageBasis: row[3] } : {}), destinationId: row[4], clicks: row[5] === null ? null : Number(row[5]) }));
  }
  if (kind === "email" || kind === "emailActivity") {
    return (await queryPaged(dataApi, transactionId, `SELECT day, observed_at, opens, unique_opens, verified_clicks, unique_verified_clicks FROM ${ns}.daily_email WHERE report_id = :report_id ORDER BY day`, [param("report_id", report.id)] )).map((row) => ({ date: row[0], observedAt: canonicalInstant(row[1]), opens: numberValue(row[2]), uniqueOpens: numberValue(row[3]), verifiedClicks: numberValue(row[4]), uniqueVerifiedClicks: numberValue(row[5]) }));
  }
  if (kind === "verified-signups" || kind === "signups" || kind === "subscriptionSignups") {
    const rows = await queryPaged(dataApi, transactionId, `SELECT day, language, value, observed_count, coverage FROM ${ns}.signup_day WHERE report_id = :report_id ORDER BY day, language`, [param("report_id", report.id)]);
    const intervals = await queryPaged(dataApi, transactionId, `SELECT day, start_at, end_at FROM ${ns}.signup_interval WHERE report_id = :report_id ORDER BY day, start_at`, [param("report_id", report.id)]);
    const statuses = await queryPaged(dataApi, transactionId, `SELECT day, status, value FROM ${ns}.signup_status WHERE report_id = :report_id ORDER BY day, status`, [param("report_id", report.id)]);
    const attributions = await queryPaged(dataApi, transactionId, `SELECT day, source, medium, campaign, term, content, utm_channel, landing_page, value FROM ${ns}.signup_attribution WHERE report_id = :report_id ORDER BY day, source, medium, campaign, utm_channel, landing_page`, [param("report_id", report.id)]);
    const byDay = new Map();
    for (const [day, start, end] of intervals) (byDay.get(day) ?? byDay.set(day, []).get(day)).push({ start, end });
    const statusByDay = new Map();
    for (const [day, status, value] of statuses) (statusByDay.get(day) ?? statusByDay.set(day, []).get(day)).push({ status, value: numberValue(value) });
    const attributionByDay = new Map();
    for (const [day, source, medium, campaign, term, content, utmChannel, landingPage, value] of attributions) (attributionByDay.get(day) ?? attributionByDay.set(day, []).get(day)).push({ source, medium, campaign, term, content, utmChannel, landingPage, value: numberValue(value),
      utm_source: source, utm_medium: medium, utm_campaign: campaign, utm_term: term, utm_content: content, utm_channel: utmChannel });
    return rows.map((row) => ({ date: row[0], language: row[1], value: numberValue(row[2]), observedCount: numberValue(row[3]), coverage: row[4], observedIntervals: byDay.get(row[0]) ?? [],
      statuses: statusByDay.get(row[0]) ?? [], attributions: attributionByDay.get(row[0]) ?? [] }));
  }
  if (typedObservationKinds.has(kind)) return typedRowsFromObservations(await loadObservations(dataApi, transactionId, report.id), kind);
  return [];
}

function typedRowsFromObservations(observations, kind) {
  const typed = observations.filter((item) => !item.retired && ["typed-report", "legacy-conversion"].includes(item.provenance?.origin));
  if (kind === "subscriptionStock") return typed
    .filter((item) => item.metric === "newsletter-subscribers")
    .map((item) => ({ date: item.provenance?.sourceDate ?? item.periodStart ?? datePart(item.asOf), observedAt: item.asOf ?? item.observedAt,
      activeSubscriptions: item.value, coverage: item.coverage }));
  if (kind === "counterSnapshot") return typed
    .filter((item) => item.metric === "article-views")
    .map((item) => ({ date: item.provenance?.sourceDate ?? item.periodStart ?? datePart(item.asOf), contentId: item.provenance?.contentId ?? item.subjectKey,
      title: item.provenance?.title, publishedAt: item.provenance?.publishedAt, language: item.language ?? "unassigned", observedAt: item.asOf ?? item.observedAt,
      views: item.value, coverage: item.coverage }));
  const groups = new Map();
  for (const item of typed) {
    const key = stable([item.provenance?.providerId ?? item.subjectKey ?? item.publicationId ?? item.id, item.provenance?.sourceDate,
      item.asOf, item.publicationId, item.language]);
    const row = groups.get(key) ?? { date: item.provenance?.sourceDate ?? item.periodStart ?? datePart(item.asOf),
      ...(item.provenance?.providerId ? { providerId: item.provenance.providerId } : {}),
      ...(item.provenance?.title ? { title: item.provenance.title } : {}), ...(item.provenance?.publishedAt ? { publishedAt: item.provenance.publishedAt } : {}),
      ...(item.provenance?.platform ? { platform: item.provenance.platform } : {}), ...(item.provenance?.channel ? { channel: item.provenance.channel } : {}),
      language: item.language, observedAt: item.asOf ?? item.observedAt, coverage: item.coverage };
    if (Object.hasOwn(item.provenance ?? {}, "reportedWebViews")) row.webViews = item.provenance.reportedWebViews;
    if (item.metric === "content-performance") row.webViews = item.value;
    if (["newsletter-email-delivered", "newsletter-email-opens", "newsletter-email-unique-opens", "newsletter-email-verified-clicks", "newsletter-email-unique-verified-clicks"].includes(item.metric)) {
      row.email ??= {};
      const field = { "newsletter-email-delivered": "delivered", "newsletter-email-opens": "opens", "newsletter-email-unique-opens": "uniqueOpens",
        "newsletter-email-verified-clicks": "verifiedClicks", "newsletter-email-unique-verified-clicks": "uniqueVerifiedClicks" }[item.metric];
      row.email[field] = item.value;
    }
    groups.set(key, row);
  }
  return [...groups.values()];
}

async function loadObservations(dataApi, transactionId, reportId) {
  const rows = await queryPaged(dataApi, transactionId,
    `SELECT id, subject_key, metric, publication_id, recording_id, book_id, course_id, language, basis, original_value, unit, period_start, period_end,
            as_of, observed_at, provenance, coverage, correction_set, corrected_value, correction_provenance, correction_by, correction_at, revision, retired_at
       FROM ${ns}.observation WHERE report_id = :report_id ORDER BY id`, [param("report_id", reportId)], 12);
  const observations = rows.map(observationOutput);
  if (observations.length) {
    const links = await queryPaged(dataApi, transactionId,
      `SELECT ad.observation_id, ad.delivery_id FROM ${ns}.attendance_delivery ad
        JOIN ${ns}.observation o ON o.id = ad.observation_id
       WHERE o.report_id = :report_id ORDER BY ad.observation_id, ad.delivery_id`, [param("report_id", reportId)]);
    const byId = new Map(observations.map((item) => [item.id, item]));
    for (const [observationId, deliveryId] of links) byId.get(observationId)?.deliveryIds.push(deliveryId);
  }
  return observations;
}

function observationOutput(row) {
  const corrected = Boolean(row[17]);
  return { id: row[0], subjectKey: row[1], metric: row[2], publicationId: row[3], recordingId: row[4], bookId: row[5], courseId: row[6], language: row[7], basis: row[8],
    originalValue: numberValue(row[9]), value: corrected ? numberValue(row[18]) : numberValue(row[9]), unit: row[10], periodStart: row[11], periodEnd: row[12],
    asOf: canonicalInstant(row[13]), observedAt: canonicalInstant(row[14]), provenance: json(row[15], {}), coverage: row[16], revision: Number(row[22]),
    correctionSet: corrected, correctedValue: corrected ? numberValue(row[18]) : null,
    correction: corrected ? { set: true, value: numberValue(row[18]), provenance: json(row[19], {}), by: row[20], at: canonicalInstant(row[21]) } : null,
    retired: row[23] !== null, retiredAt: canonicalInstant(row[23]), deliveryIds: [] };
}

async function loadSelections(dataApi, transactionId, observationId) {
  const rows = await query(dataApi, transactionId,
    `SELECT purpose, selected_at FROM ${ns}.public_selection WHERE observation_id = :observation_id ORDER BY purpose`, [param("observation_id", observationId)]);
  return rows.map((row) => ({ purpose: row[0], selectedAt: canonicalInstant(row[1]) }));
}

function mergeCoverage(existing, replacement, start, end) {
  const boundaries = [...new Set([start, end, ...existing.flatMap((item) => [item.start, item.end]), ...replacement.flatMap((item) => [item.start, item.end])])].sort();
  const segments = [];
  for (let index = 0; index < boundaries.length - 1; index += 1) {
    const left = boundaries[index];
    const right = boundaries[index + 1];
    if (left >= right) continue;
    const candidate = left >= start && right <= end
      ? replacement.find((item) => item.start <= left && item.end >= right)
      : existing.find((item) => item.start <= left && item.end >= right);
    if (!candidate) continue;
    const previous = segments.at(-1);
    if (previous && previous.end === left && previous.status === candidate.status && previous.reason === candidate.reason) previous.end = right;
    else segments.push({ start: left, end: right, status: candidate.status, reason: candidate.reason ?? null });
  }
  return segments;
}

function effectiveCoverage(status, coverage) {
  return coverage.map((item) => {
    const nextStatus = status === "failed" || status === "unknown" ? status : item.status;
    return nextStatus === item.status ? item : { ...item, status: nextStatus };
  });
}

function reportStatusForReplacement(existingStatus, incomingStatus, hasExterior) {
  if (!hasExterior) return incomingStatus;
  const usable = (status) => status === "complete" || status === "partial";
  if (usable(existingStatus) || usable(incomingStatus)) return existingStatus === "complete" && incomingStatus === "complete" ? "complete" : "partial";
  return existingStatus === "failed" && incomingStatus === "failed" ? "failed" : "unknown";
}

function observationNatural(row) {
  return digest({ subjectKey: row.subjectKey ?? null, metric: row.metric, publicationId: row.publicationId, recordingId: row.recordingId, bookId: row.bookId, courseId: row.courseId,
    language: row.language, basis: row.basis, periodStart: row.periodStart, periodEnd: row.periodEnd, asOf: row.asOf });
}

function observationSourceNatural(row) {
  return digest({ subjectKey: row.subjectKey ?? null, metric: row.metric, language: row.language, basis: row.basis,
    periodStart: row.periodStart, periodEnd: row.periodEnd, asOf: row.asOf });
}

async function applyPublicationPaths(dataApi, transactionId, rows, operationId = null, corrections = []) {
  if (!rows.length) return;
  const byGroup = new Map();
  for (const row of rows) (byGroup.get(`${row.surfaceId}\u0000${row.path}`) ?? byGroup.set(`${row.surfaceId}\u0000${row.path}`, []).get(`${row.surfaceId}\u0000${row.path}`)).push(row);
  const surfaces = [...new Set(rows.map((row) => row.surfaceId))];
  await batch(dataApi, transactionId,
    `INSERT INTO ${ns}.surface (id) VALUES (:id) ON CONFLICT (id) DO UPDATE SET updated_at = clock_timestamp()`,
    surfaces.map((id) => ({ id })));

  const publicationIds = [...new Set(rows.map((row) => row.publicationId).filter((id) => id !== null))];
  const publications = new Map();
  for (let offset = 0; offset < publicationIds.length; offset += 200) {
    const page = publicationIds.slice(offset, offset + 200);
    const names = page.map((_id, index) => `publication_${index}`);
    const found = await query(dataApi, transactionId,
      `SELECT id, source_id FROM ${ns}.publication WHERE id IN (${names.map((name) => `:${name}`).join(", ")}) FOR SHARE`,
      page.map((id, index) => param(names[index], id)));
    for (const [id, sourceId] of found) publications.set(id, sourceId);
  }
  for (const row of rows) {
    if (row.publicationId !== null && !publications.has(row.publicationId)) throw fail("publication_not_found", `Publication ${row.publicationId} was not found`);
    if (row.publicationId !== null && publications.get(row.publicationId) !== row.surfaceId) throw fail("publication_surface_mismatch", "Publication source does not match the path surface");
  }

  const existingByGroup = new Map();
  const groupKeys = [...byGroup.keys()];
  for (let offset = 0; offset < groupKeys.length; offset += 100) {
    const page = groupKeys.slice(offset, offset + 100);
    const terms = [];
    const values = [];
    for (const [index, key] of page.entries()) {
      const [surfaceId, path] = key.split("\u0000");
      const surfaceName = `surface_${index}`;
      const pathName = `path_${index}`;
      terms.push(`(:${surfaceName}, :${pathName})`);
      values.push(param(surfaceName, surfaceId), param(pathName, path));
    }
    const found = await query(dataApi, transactionId,
      `SELECT id, surface_id, path, valid_start, valid_end, publication_id, provenance, revision FROM ${ns}.publication_path WHERE (surface_id, path) IN (${terms.join(", ")}) FOR UPDATE`, values);
    for (const [id, surfaceId, path, validStart, validEnd, publicationId, provenance, revision] of found) {
      const key = `${surfaceId}\u0000${path}`;
      (existingByGroup.get(key) ?? existingByGroup.set(key, []).get(key)).push({ id: Number(id), surfaceId, path, validStart, validEnd, publicationId, provenance: json(provenance, {}), revision: Number(revision ?? 1), existing: true });
    }
  }
  const transitionRows = await reconcilePublicationPaths(dataApi, transactionId, [...existingByGroup.values()].flat(), rows, corrections);
  for (const prior of transitionRows) await execute(dataApi, transactionId,
    `INSERT INTO ${ns}.publication_path_history (path_id, surface_id, path, valid_start, valid_end, publication_id, provenance, revision, replacement_operation_id)
     VALUES (:path_id, :surface_id, :path, NULL, NULL, :publication_id, CAST(:provenance AS jsonb), :revision, :operation_id)`,
    { path_id: prior.id, surface_id: prior.surfaceId, path: prior.path, publication_id: prior.publicationId,
      provenance: JSON.stringify(prior.provenance ?? {}), revision: prior.revision, operation_id: operationId });
  for (const prior of transitionRows) {
    const replacement = rows.some((row) => row.surfaceId === prior.surfaceId && row.path === prior.path && row.validStart === null && row.validEnd === null && row.publicationId !== prior.publicationId);
    if (!replacement) await execute(dataApi, transactionId, `DELETE FROM ${ns}.publication_path WHERE id = :id`, { id: prior.id });
  }
  await batch(dataApi, transactionId,
    `INSERT INTO ${ns}.publication_path (surface_id, path, valid_start, valid_end, publication_id, provenance)
     VALUES (:surface_id, :path, CAST(:valid_start AS date), CAST(:valid_end AS date), :publication_id, CAST(:provenance AS jsonb))
     ON CONFLICT (surface_id, path, valid_start, valid_end) DO UPDATE SET publication_id = EXCLUDED.publication_id,
       provenance = CASE WHEN ${ns}.publication_path.publication_id = EXCLUDED.publication_id
         AND ${ns}.publication_path.provenance->>'type' IN ('archive', 'deployment-manifest', 'owner-record')
         AND COALESCE(EXCLUDED.provenance->>'type', EXCLUDED.provenance->>'source') IN ('discovery', 'listing') THEN ${ns}.publication_path.provenance ELSE EXCLUDED.provenance END,
       revision = ${ns}.publication_path.revision + 1, updated_at = clock_timestamp()`,
    rows.map((row) => ({ surface_id: row.surfaceId, path: row.path, valid_start: row.validStart, valid_end: row.validEnd, publication_id: row.publicationId, provenance: JSON.stringify(row.provenance ?? {}) })));
}

async function replacePublicationPathRows(dataApi, transactionId, corrections, operationId) {
  if (!corrections.length) return;
  const currentRows = [];
  const correctionKeys = new Set();
  for (const correction of corrections) {
    const correctionKey = `${correction.surfaceId}\u0000${correction.path}\u0000${correction.from.validStart ?? ""}\u0000${correction.from.validEnd ?? ""}`;
    if (correctionKeys.has(correctionKey)) throw fail("publication_path_correction_conflict", "The same publication path is corrected more than once");
    correctionKeys.add(correctionKey);
    const current = await query(dataApi, transactionId,
      `SELECT id, valid_start, valid_end, publication_id, provenance, revision
         FROM ${ns}.publication_path
        WHERE surface_id = :surface_id AND path = :path
          AND valid_start IS NOT DISTINCT FROM CAST(:valid_start AS date)
          AND valid_end IS NOT DISTINCT FROM CAST(:valid_end AS date)
        FOR UPDATE`, [param("surface_id", correction.surfaceId), param("path", correction.path),
      param("valid_start", correction.from.validStart), param("valid_end", correction.from.validEnd)]);
    if (!current[0] || Number(current[0][5]) !== correction.expectedRevision) throw fail("publication_path_revision_conflict", "Publication path was changed concurrently");
    if (correction.from.publicationId !== current[0][3]) throw fail("publication_path_identity", "Path correction does not match its current publication");
    if (correction.from.publicationId !== null) {
      const owner = await query(dataApi, transactionId, `SELECT source_id FROM ${ns}.publication WHERE id = :id`, [param("id", correction.from.publicationId)]);
      if (!owner[0]) throw fail("publication_not_found", "Current publication was not found");
      if (owner[0][0] !== correction.surfaceId) throw fail("publication_surface_mismatch", "Current publication does not belong to the path surface");
    }
    if (correction.to.publicationId !== null) {
      const owner = await query(dataApi, transactionId, `SELECT source_id FROM ${ns}.publication WHERE id = :id`, [param("id", correction.to.publicationId)]);
      if (!owner[0]) throw fail("publication_not_found", "Replacement publication was not found");
      if (owner[0][0] !== correction.surfaceId) throw fail("publication_surface_mismatch", "Replacement publication does not belong to the path surface");
    }
    currentRows.push({ correction, id: Number(current[0][0]), validStart: current[0][1], validEnd: current[0][2], publicationId: current[0][3], provenance: current[0][4], revision: Number(current[0][5]) });
  }
  const replacedIds = new Set(currentRows.map((row) => row.id));
  const routeKeys = [...new Set(currentRows.map(({ correction }) => `${correction.surfaceId}\u0000${correction.path}`))];
  const existing = [];
  for (const key of routeKeys) {
    const [surfaceId, path] = key.split("\u0000");
    const rows = await query(dataApi, transactionId,
      `SELECT id, valid_start, valid_end, publication_id FROM ${ns}.publication_path
        WHERE surface_id = :surface_id AND path = :path FOR UPDATE`, [param("surface_id", surfaceId), param("path", path)]);
    existing.push(...rows.map((row) => ({ id: Number(row[0]), surfaceId, path, validStart: row[1], validEnd: row[2], publicationId: row[3] })));
  }
  const finalByRoute = new Map();
  for (const row of existing) if (!replacedIds.has(row.id)) (finalByRoute.get(`${row.surfaceId}\u0000${row.path}`) ?? finalByRoute.set(`${row.surfaceId}\u0000${row.path}`, []).get(`${row.surfaceId}\u0000${row.path}`)).push(row);
  for (const row of currentRows) {
    const replacement = row.correction.to;
    const key = `${row.correction.surfaceId}\u0000${row.correction.path}`;
    (finalByRoute.get(key) ?? finalByRoute.set(key, []).get(key)).push({ id: row.id, surfaceId: row.correction.surfaceId, path: row.correction.path,
      validStart: replacement.validStart, validEnd: replacement.validEnd, publicationId: replacement.publicationId });
  }
  for (const rows of finalByRoute.values()) {
    const stateConflict = pathStateConflict(rows, { rejectExactDuplicate: true });
    if (stateConflict) throw fail(stateConflict.duplicate ? "publication_path_conflict" : "publication_path_overlap",
      stateConflict.duplicate ? "Replacement path interval already exists" : "Replacement path interval overlaps an existing association");
  }
  const currentCorrections = corrections.filter((correction) => pendingPathCorrection(correction.from, correction.to));
  if (currentCorrections.length) await reconcilePublicationPaths(dataApi, transactionId, existing,
    currentCorrections.map((correction) => ({ ...correction.to, surfaceId: correction.surfaceId, path: correction.path })), currentCorrections);
  for (const row of currentRows) {
    const { correction, id, validStart, validEnd, publicationId, provenance, revision } = row;
    const replacement = correction.to;
    await execute(dataApi, transactionId,
      `INSERT INTO ${ns}.publication_path_history (path_id, surface_id, path, valid_start, valid_end, publication_id, provenance, revision, replacement_operation_id)
       VALUES (:path_id, :surface_id, :path, CAST(:valid_start AS date), CAST(:valid_end AS date), :publication_id, CAST(:provenance AS jsonb), :revision, :operation_id)`,
      { path_id: id, surface_id: correction.surfaceId, path: correction.path, valid_start: validStart, valid_end: validEnd,
        publication_id: publicationId, provenance: String(provenance ?? "{}"), revision, operation_id: operationId ?? null });
    await execute(dataApi, transactionId,
      `UPDATE ${ns}.publication_path SET valid_start = CAST(:valid_start AS date), valid_end = CAST(:valid_end AS date),
         publication_id = :publication_id, provenance = CAST(:provenance AS jsonb), revision = revision + 1, updated_at = clock_timestamp()
       WHERE id = :id`,
      { id, valid_start: replacement.validStart, valid_end: replacement.validEnd, publication_id: replacement.publicationId,
        provenance: JSON.stringify(replacement.provenance ?? {}) });
  }
}

async function clearRowsInRange(dataApi, transactionId, report, start, end) {
  const id = report.id;
  if (report.scope.kind === "sessions") await execute(dataApi, transactionId, `DELETE FROM ${ns}.daily_sessions WHERE report_id = :id AND day >= CAST(:start AS date) AND day < CAST(:end AS date)`, { id, start, end });
  else if (report.scope.kind === "traffic") await execute(dataApi, transactionId, `DELETE FROM ${ns}.daily_traffic WHERE report_id = :id AND day >= CAST(:start AS date) AND day < CAST(:end AS date)`, { id, start, end });
  else if (report.scope.kind === "inbound") await execute(dataApi, transactionId, `DELETE FROM ${ns}.daily_arrival WHERE report_id = :id AND day >= CAST(:start AS date) AND day < CAST(:end AS date)`, { id, start, end });
  else if (report.scope.kind === "outbound") await execute(dataApi, transactionId, `DELETE FROM ${ns}.daily_click WHERE report_id = :id AND day >= CAST(:start AS date) AND day < CAST(:end AS date)`, { id, start, end });
  else if (report.scope.kind === "email" || report.scope.kind === "emailActivity") await execute(dataApi, transactionId, `DELETE FROM ${ns}.daily_email WHERE report_id = :id AND day >= CAST(:start AS date) AND day < CAST(:end AS date)`, { id, start, end });
  else if (report.scope.kind === "verified-signups" || report.scope.kind === "signups" || report.scope.kind === "subscriptionSignups") {
    await execute(dataApi, transactionId, `DELETE FROM ${ns}.signup_day WHERE report_id = :id AND day >= CAST(:start AS date) AND day < CAST(:end AS date)`, { id, start, end });
    await execute(dataApi, transactionId, `DELETE FROM ${ns}.signup_interval WHERE report_id = :id AND day >= CAST(:start AS date) AND day < CAST(:end AS date)`, { id, start, end });
    await execute(dataApi, transactionId, `DELETE FROM ${ns}.signup_status WHERE report_id = :id AND day >= CAST(:start AS date) AND day < CAST(:end AS date)`, { id, start, end });
    await execute(dataApi, transactionId, `DELETE FROM ${ns}.signup_attribution WHERE report_id = :id AND day >= CAST(:start AS date) AND day < CAST(:end AS date)`, { id, start, end });
  }
}

async function insertRows(dataApi, transactionId, report, rows) {
  const id = report.id;
  if (report.scope.kind === "sessions") return batch(dataApi, transactionId, `INSERT INTO ${ns}.daily_sessions (report_id, day, sessions) VALUES (:report_id, CAST(:day AS date), :sessions) ON CONFLICT (report_id, day) DO UPDATE SET sessions = EXCLUDED.sessions`, rows.map((row) => ({ report_id: id, day: row.date, sessions: row.sessions })));
  if (report.scope.kind === "traffic") return batch(dataApi, transactionId, `INSERT INTO ${ns}.daily_traffic (report_id, day, language, language_basis, path, lookup_path, views, language_basis_explicit) VALUES (:report_id, CAST(:day AS date), :language, :language_basis, :path, :lookup_path, :views, :language_basis_explicit) ON CONFLICT (report_id, day, language, path) DO UPDATE SET lookup_path = EXCLUDED.lookup_path, language_basis = EXCLUDED.language_basis, views = EXCLUDED.views, language_basis_explicit = EXCLUDED.language_basis_explicit`, rows.map((row) => ({ report_id: id, day: row.date, language: row.language, language_basis: row.languageBasis, path: row.path, lookup_path: measurementLookupPath(row.path), views: row.views, language_basis_explicit: row.languageBasisExplicit })));
  if (report.scope.kind === "inbound") return batch(dataApi, transactionId, `INSERT INTO ${ns}.daily_arrival (report_id, day, landing_path, landing_lookup_path, language, language_basis, from_surface_id, medium, campaign, sessions, language_basis_explicit) VALUES (:report_id, CAST(:day AS date), :path, :lookup_path, :language, :language_basis, :source_id, :medium, :campaign, :sessions, :language_basis_explicit) ON CONFLICT (report_id, day, landing_path, language, from_surface_id, medium, campaign) DO UPDATE SET landing_lookup_path = EXCLUDED.landing_lookup_path, language_basis = EXCLUDED.language_basis, sessions = EXCLUDED.sessions, language_basis_explicit = EXCLUDED.language_basis_explicit`, rows.map((row) => ({ report_id: id, day: row.date, path: row.path, lookup_path: measurementLookupPath(row.path), language: row.language, language_basis: row.languageBasis, source_id: row.sourceId, medium: row.medium, campaign: row.campaign, sessions: row.sessions, language_basis_explicit: row.languageBasisExplicit })));
  if (report.scope.kind === "outbound") return batch(dataApi, transactionId, `INSERT INTO ${ns}.daily_click (report_id, day, path, lookup_path, language, language_basis, to_surface_id, clicks, language_basis_explicit) VALUES (:report_id, CAST(:day AS date), :path, :lookup_path, :language, :language_basis, :destination_id, :clicks, :language_basis_explicit) ON CONFLICT (report_id, day, path, language, to_surface_id) DO UPDATE SET lookup_path = EXCLUDED.lookup_path, language_basis = EXCLUDED.language_basis, clicks = EXCLUDED.clicks, language_basis_explicit = EXCLUDED.language_basis_explicit`, rows.map((row) => ({ report_id: id, day: row.date, language: row.language, language_basis: row.languageBasis, path: row.path, lookup_path: measurementLookupPath(row.path), destination_id: row.destinationId, clicks: row.clicks, language_basis_explicit: row.languageBasisExplicit })));
  if (report.scope.kind === "email" || report.scope.kind === "emailActivity") return batch(dataApi, transactionId, `INSERT INTO ${ns}.daily_email (report_id, day, observed_at, opens, unique_opens, verified_clicks, unique_verified_clicks) VALUES (:report_id, CAST(:day AS date), CAST(:observed_at AS timestamptz), :opens, :unique_opens, :verified_clicks, :unique_verified_clicks) ON CONFLICT (report_id, day) DO UPDATE SET observed_at = EXCLUDED.observed_at, opens = EXCLUDED.opens, unique_opens = EXCLUDED.unique_opens, verified_clicks = EXCLUDED.verified_clicks, unique_verified_clicks = EXCLUDED.unique_verified_clicks`, rows.map((row) => ({ report_id: id, day: row.date, observed_at: row.observedAt, opens: row.opens, unique_opens: row.uniqueOpens, verified_clicks: row.verifiedClicks, unique_verified_clicks: row.uniqueVerifiedClicks })));
  if (report.scope.kind === "verified-signups" || report.scope.kind === "signups" || report.scope.kind === "subscriptionSignups") {
    await batch(dataApi, transactionId, `INSERT INTO ${ns}.signup_day (report_id, day, language, value, observed_count, coverage) VALUES (:report_id, CAST(:day AS date), :language, :value, :observed_count, :coverage) ON CONFLICT (report_id, day, language) DO UPDATE SET value = EXCLUDED.value, observed_count = EXCLUDED.observed_count, coverage = EXCLUDED.coverage`, rows.map((row) => ({ report_id: id, day: row.date, language: row.language, value: row.value, observed_count: row.observedCount, coverage: row.coverage })));
    const intervals = [];
    const statuses = [];
    const attributions = [];
    for (const row of rows) for (const interval of row.observedIntervals ?? []) intervals.push({
      report_id: id, day: row.date, start_at: instantValue(interval.start, "observedIntervals.start"), end_at: instantValue(interval.end, "observedIntervals.end")
    });
    for (const row of rows) for (const status of row.statuses ?? []) {
      if (!status || typeof status !== "object" || typeof status.status !== "string") throw fail("invalid_signup_status", "signup status requires status");
      statuses.push({ report_id: id, day: row.date, status: status.status, value: nullableCount(status.value ?? status.count, "signup status") });
    }
    for (const row of rows) for (const attribution of row.attributions ?? []) {
      if (!attribution || typeof attribution !== "object") throw fail("invalid_signup_attribution", "signup attribution must be an object");
      attributions.push({ report_id: id, day: row.date, source: attribution.source ?? null, medium: attribution.medium ?? null, campaign: attribution.campaign ?? null,
        term: attribution.term ?? null, content: attribution.content ?? null, utm_channel: attribution.utmChannel ?? attribution.utm_channel ?? null,
        landing_page: attribution.landingPage ?? attribution.landing_page ?? null,
        value: nullableCount(attribution.value ?? attribution.subscriptions ?? attribution.count, "signup attribution") });
    }
    await batch(dataApi, transactionId, `INSERT INTO ${ns}.signup_interval (report_id, day, start_at, end_at) VALUES (:report_id, CAST(:day AS date), CAST(:start_at AS timestamptz), CAST(:end_at AS timestamptz)) ON CONFLICT DO NOTHING`, intervals);
    await batch(dataApi, transactionId, `INSERT INTO ${ns}.signup_status (report_id, day, status, value) VALUES (:report_id, CAST(:day AS date), :status, :value)
      ON CONFLICT (report_id, day, status) DO UPDATE SET value = EXCLUDED.value`, statuses);
    await batch(dataApi, transactionId, `INSERT INTO ${ns}.signup_attribution (report_id, day, source, medium, campaign, term, content, utm_channel, landing_page, value)
      VALUES (:report_id, CAST(:day AS date), :source, :medium, :campaign, :term, :content, :utm_channel, :landing_page, :value)
      ON CONFLICT (report_id, day, source, medium, campaign, term, content, utm_channel, landing_page) DO UPDATE SET value = EXCLUDED.value`, attributions);
    return null;
  }
  return null;
}

async function insertObservations(dataApi, transactionId, report, inputs, existing = []) {
  const resolvedInputs = await resolveObservationSubjects(dataApi, transactionId, report, inputs);
  const currentByNatural = new Map(existing.map((item) => [observationNatural(item), item]));
  const currentBySource = new Map(existing.filter((item) => ["typed-report", "legacy-conversion"].includes(item.provenance?.origin))
    .map((item) => [observationSourceNatural(item), item]));
  const normalized = resolvedInputs.map((raw) => {
    const parsed = observationValue(raw, report);
    const prior = currentByNatural.get(parsed.naturalKey) ??
      (typedObservationKinds.has(report.scope.kind) ? currentBySource.get(observationSourceNatural(parsed)) : null);
    return { ...parsed, id: prior?.id ?? parsed.id };
  });
  rejectDuplicateCaptures(report.scope.kind, normalized);
  for (const row of normalized) {
    if (row.recordingId) await execute(dataApi, transactionId, `INSERT INTO ${ns}.recording (id) VALUES (:id) ON CONFLICT (id) DO NOTHING`, { id: row.recordingId });
    if (row.bookId) await execute(dataApi, transactionId, `INSERT INTO ${ns}.book (id) VALUES (:id) ON CONFLICT (id) DO NOTHING`, { id: row.bookId });
    if (row.courseId) await execute(dataApi, transactionId, `INSERT INTO ${ns}.course (id) VALUES (:id) ON CONFLICT (id) DO NOTHING`, { id: row.courseId });
  }
  await batch(dataApi, transactionId,
    `INSERT INTO ${ns}.observation
       (id, report_id, subject_key, metric, publication_id, recording_id, book_id, course_id, language, basis, original_value, unit, period_start, period_end,
        as_of, observed_at, provenance, coverage)
     VALUES (:id, :report_id, :subject_key, :metric, :publication_id, :recording_id, :book_id, :course_id, :language, :basis, :original_value, :unit, CAST(:period_start AS date), CAST(:period_end AS date),
        CAST(:as_of AS timestamptz), CAST(:observed_at AS timestamptz), CAST(:provenance AS jsonb), :coverage)
     ON CONFLICT (id) DO UPDATE SET report_id = EXCLUDED.report_id, subject_key = EXCLUDED.subject_key, metric = EXCLUDED.metric, publication_id = EXCLUDED.publication_id,
       recording_id = EXCLUDED.recording_id, book_id = EXCLUDED.book_id, course_id = EXCLUDED.course_id, language = EXCLUDED.language, basis = EXCLUDED.basis,
       original_value = EXCLUDED.original_value, unit = EXCLUDED.unit, period_start = EXCLUDED.period_start, period_end = EXCLUDED.period_end,
       as_of = EXCLUDED.as_of, observed_at = EXCLUDED.observed_at, provenance = EXCLUDED.provenance, coverage = EXCLUDED.coverage,
       retired_at = CASE WHEN ${ns}.observation.provenance->>'withdrawnByGap' = 'true'
          THEN NULL ELSE ${ns}.observation.retired_at END,
       revision = ${ns}.observation.revision + 1`,
    normalized.map((row) => ({ id: row.id, report_id: report.id, subject_key: row.subjectKey, metric: row.metric, publication_id: row.publicationId, recording_id: row.recordingId, book_id: row.bookId,
      course_id: row.courseId, language: row.language, basis: row.basis, original_value: row.originalValue, unit: row.unit, period_start: row.periodStart,
      period_end: row.periodEnd, as_of: row.asOf, observed_at: row.observedAt, provenance: JSON.stringify(row.provenance), coverage: row.coverage })));
  for (const row of normalized) {
    for (const deliveryId of row.deliveryIds) {
      await execute(dataApi, transactionId, `INSERT INTO ${ns}.delivery (id) VALUES (:id) ON CONFLICT (id) DO NOTHING`, { id: deliveryId });
      await execute(dataApi, transactionId, `INSERT INTO ${ns}.attendance_delivery (observation_id, delivery_id) VALUES (:observation_id, :delivery_id) ON CONFLICT DO NOTHING`, { observation_id: row.id, delivery_id: deliveryId });
    }
  }
  return normalized;
}

async function resolveObservationSubjects(dataApi, transactionId, report, inputs) {
  if (!typedObservationKinds.has(report.scope.kind) || !inputs.length) return inputs;
  const providerIds = [...new Set(inputs.map((row) => row?.provenance?.providerId).filter((value) => typeof value === "string" && value))];
  const contentIds = [...new Set(inputs.map((row) => row?.provenance?.contentId).filter((value) => typeof value === "string" && value))];
  if (!providerIds.length && !contentIds.length) return inputs;
  const clauses = [];
  const values = [param("surface_id", report.scope.surfaceId)];
  if (providerIds.length) {
    const placeholders = providerIds.map((value, index) => {
      const name = `provider_${index}`;
      values.push(param(name, value));
      return `:${name}`;
    });
    clauses.push(`p.provider_id IN (${placeholders.join(", ")})`);
  }
  if (contentIds.length) {
    const placeholders = contentIds.map((value, index) => {
      const name = `content_${index}`;
      values.push(param(name, value));
      return `:${name}`;
    });
    clauses.push(`p.origin_url IN (${placeholders.join(", ")})`);
  }
  const rows = await query(dataApi, transactionId,
    `SELECT p.id, p.provider_id, p.origin_url FROM ${ns}.publication p
      WHERE p.source_id = :surface_id AND (${clauses.join(" OR ")})`, values);
  const byProvider = new Map();
  const byContent = new Map();
  for (const [id, providerId, originUrl] of rows) {
    if (providerId !== null) byProvider.set(String(providerId), id);
    if (originUrl !== null) byContent.set(String(originUrl), id);
  }
  return inputs.map((row) => {
    if (!row || row.publicationId) return row;
    const providerId = row.provenance?.providerId;
    const contentId = row.provenance?.contentId;
    const publicationId = (providerId && byProvider.get(providerId)) ?? (contentId && byContent.get(contentId));
    return publicationId ? { ...row, publicationId } : row;
  });
}

async function validateReportSelections(dataApi, transactionId, reportId) {
  const rows = await query(dataApi, transactionId,
    `SELECT DISTINCT s.purpose FROM ${ns}.public_selection s
       JOIN ${ns}.observation o ON o.id = s.observation_id
      WHERE o.report_id = :report_id`, [param("report_id", reportId)]);
  for (const [purpose] of rows) await validateSelections(dataApi, transactionId, purpose);
}

async function writeCoverage(dataApi, transactionId, reportId, coverage) {
  await execute(dataApi, transactionId, `DELETE FROM ${ns}.report_coverage WHERE report_id = :report_id`, { report_id: reportId });
  await batch(dataApi, transactionId,
    `INSERT INTO ${ns}.report_coverage (report_id, start_day, end_day, status, reason) VALUES (:report_id, CAST(:start_day AS date), CAST(:end_day AS date), :status, :reason)`,
    coverage.map((item) => ({ report_id: reportId, start_day: item.start, end_day: item.end, status: item.status, reason: item.reason })));
}

async function rejectOverlappingSeries(dataApi, transactionId, normalized) {
  const { scope } = normalized;
  const newsletter = scope.provider === "beehiiv" && ["emailActivity", "subscriptionSignups"].includes(scope.kind);
  if (!newsletter && (scope.provider !== "ga4" || !isGa4SeriesKind(scope.kind))) return;
  const rows = await query(dataApi, transactionId,
    `SELECT r.id, r.scope_id, r.slice_key, r.period_start, r.period_end, s.selector, s.time_zone
       FROM ${ns}.report r JOIN ${ns}.report_scope s ON s.id = r.scope_id
      WHERE s.surface_id = :surface_id AND s.provider = :series_provider AND s.report_kind = :report_kind
        AND s.definition_version = :definition_version AND r.period_end > CAST(:period_start AS date)
        AND r.period_start < CAST(:period_end AS date)
        AND NOT (r.scope_id = :scope_id AND r.slice_key = :slice_key)
      FOR UPDATE`,
    [param("surface_id", scope.surfaceId), param("series_provider", scope.provider), param("report_kind", scope.kind), param("definition_version", scope.definitionVersion),
      param("period_start", normalized.start),
      param("period_end", normalized.end), param("scope_id", scope.id), param("slice_key", normalized.sliceKey)]);
  for (const row of rows) {
    const selector = json(row[5], {});
    const samePopulation = newsletter
      ? selector.publicationId === scope.selector.publicationId && selector.language === scope.selector.language
      : sameGa4Selector(scope.selector, selector, { leftTimeZone: scope.timeZone, rightTimeZone: row[6] });
    if (row[6] !== scope.timeZone || !samePopulation) continue;
    throw fail("report_interval_overlap", "A distinct report unit overlaps an existing semantic series interval", {
      reportId: row[0], scopeId: row[1], sliceKey: row[2], existingStart: row[3], existingEnd: row[4],
    });
  }
}

async function writeReport(dataApi, transactionId, normalized, expectedReportRevision, expectedConfigRevision) {
  const existing = await loadReport(dataApi, transactionId, normalized.scope, normalized.sliceKey, true);
  if (expectedReportRevision !== undefined && expectedReportRevision !== null && (!existing || existing.revision !== Number(expectedReportRevision))) {
    throw fail("report_revision_conflict", "Report was replaced concurrently");
  }
  if (expectedReportRevision === null && existing) throw fail("report_revision_conflict", "Report already exists");
  const outerStart = existing?.start && existing.start < normalized.start ? existing.start : normalized.start;
  const outerEnd = existing?.end && existing.end > normalized.end ? existing.end : normalized.end;
  // Subinterval replacement retains the exterior of this report. Validate its
  // resulting bounds, including a gap that could contain another report unit.
  await rejectOverlappingSeries(dataApi, transactionId, { ...normalized, start: outerStart, end: outerEnd });
  await ensureScope(dataApi, transactionId, normalized.scope);
  const reportId = existing?.id ?? `report-${digest({ scopeId: normalized.scope.id, sliceKey: normalized.sliceKey }).slice(0, 48)}`;
  const incomingStatus = normalized.incomingStatus ?? normalized.status;
  const incomingCoverage = effectiveCoverage(incomingStatus, normalized.coverage);
  const oldCoverage = existing ? await loadCoverage(dataApi, transactionId, reportId) : [];
  const oldObservations = existing ? await loadObservations(dataApi, transactionId, reportId) : [];
  const revision = existing ? existing.revision + 1 : 1;
  const qualifications = mergedQualifications(existing?.qualifications, normalized.qualifications, normalized.start, normalized.end);
  const mergedCoverage = mergeCoverage(oldCoverage, incomingCoverage, normalized.start, normalized.end);
  const hasExterior = Boolean(existing && (existing.start < normalized.start || existing.end > normalized.end));
  const storedStatus = reportStatusForReplacement(existing?.status, incomingStatus, hasExterior);
  const report = { ...normalized, reportId, id: reportId, status: storedStatus, coverage: mergedCoverage };
  await execute(dataApi, transactionId,
    `INSERT INTO ${ns}.report (id, scope_id, slice_key, revision, observed_at, period_start, period_end, status, basis, qualifications, metadata)
     VALUES (:id, :scope_id, :slice_key, :revision, CAST(:observed_at AS timestamptz), CAST(:period_start AS date), CAST(:period_end AS date), :status, :basis, CAST(:qualifications AS jsonb), CAST(:metadata AS jsonb))
     ON CONFLICT (id) DO UPDATE SET revision = EXCLUDED.revision, observed_at = EXCLUDED.observed_at, period_start = EXCLUDED.period_start,
       period_end = EXCLUDED.period_end, status = EXCLUDED.status, basis = EXCLUDED.basis, qualifications = EXCLUDED.qualifications, metadata = EXCLUDED.metadata, collected_at = clock_timestamp()`,
    { id: reportId, scope_id: normalized.scope.id, slice_key: normalized.sliceKey, revision, observed_at: normalized.observedAt,
      period_start: outerStart, period_end: outerEnd, status: storedStatus, basis: normalized.basis, qualifications: JSON.stringify(qualifications), metadata: JSON.stringify(normalized.metadata) });
  const stagedRows = normalizedRows(normalized);
  await clearRowsInRange(dataApi, transactionId, report, normalized.start, normalized.end);
  await insertRows(dataApi, transactionId, report, stagedRows);
  await writeCoverage(dataApi, transactionId, reportId, mergedCoverage);
  // A new capture does not erase older snapshots. An accepted gap explicitly
  // withdraws provider evidence for its source dates, never owner observations.
  if (typedObservationKinds.has(report.scope.kind) && oldObservations.length && incomingStatus !== "failed") {
    const gaps = oldObservations.filter((row) => {
      const day = row.provenance?.sourceDate;
      if (row.retired || !["typed-report", "legacy-conversion"].includes(row.provenance?.origin) ||
          !day || day < normalized.start || day >= normalized.end) return false;
      const segment = incomingCoverage.find((item) => item.start <= day && day < item.end);
      return !segment || ["unknown", "not-applicable"].includes(segment.status);
    });
    if (gaps.length) await execute(dataApi, transactionId,
      `UPDATE ${ns}.observation SET retired_at = clock_timestamp(), revision = revision + 1,
         provenance = provenance || '{"withdrawnByGap":true}'::jsonb
       WHERE report_id = :id AND id IN (SELECT jsonb_array_elements_text(CAST(:gaps AS jsonb)))`,
      { id: reportId, gaps: JSON.stringify(gaps.map((row) => row.id)) });
  }
  const inserted = await insertObservations(dataApi, transactionId, report, normalized.observations, oldObservations);
  return { report: await loadReport(dataApi, transactionId, normalized.scope, normalized.sliceKey), coverage: await loadCoverage(dataApi, transactionId, reportId),
    incomingStatus, rowCount: stagedRows.length, observationCount: inserted.length };
}

async function replaceReport(command, context, hashValue, action = "replace-report") {
  const normalized = normalizeReport(command.report);
  return withWrite(context.dataApi, async (transactionId) => {
    const current = await state(context.dataApi, transactionId, true);
    const replay = await existingReceipt(context.dataApi, transactionId, command, hashValue);
    if (replay) return replay;
    expectedConfig(command, current);
    const result = await writeReport(context.dataApi, transactionId, normalized, command.expectedReportRevision, current.configRevision);
    await validateReportSelections(context.dataApi, transactionId, result.report.id);
    const revision = await bump(context.dataApi, transactionId);
    const output = resultFor(action, command.operationId, revision, { report: outputReport(result.report, result.coverage), coverage: result.coverage,
      rowCount: result.rowCount, observationCount: result.observationCount });
    return saveReceipt(context.dataApi, transactionId, command, hashValue, output);
  }, { command, hashValue });
}

async function importReports(command, context, hashValue) {
  if (!Array.isArray(command.reports) || command.reports.length < 1 || command.reports.length > 100) throw fail("invalid_import", "import.reports must be a bounded non-empty array");
  const publicationPaths = normalizePublicationPaths(command.publicationPaths);
  const pathCorrections = normalizePathCorrections(command.pathCorrections);
  const normalizedReports = command.reports.map((item) => {
    const report = item.report ?? item;
    return { normalized: normalizeReport(report), expectedReportRevision: item.expectedReportRevision ?? report.expectedReportRevision };
  });
  return withWrite(context.dataApi, async (transactionId) => {
    const current = await state(context.dataApi, transactionId, true);
    const replay = await existingReceipt(context.dataApi, transactionId, command, hashValue);
    if (replay) return replay;
    expectedConfig(command, current);
    await replacePublicationPathRows(context.dataApi, transactionId, pathCorrections, command.operationId);
    await applyPublicationPaths(context.dataApi, transactionId, publicationPaths, command.operationId, pathCorrections);
    const changedSources = [...new Set([...publicationPaths, ...pathCorrections].map((row) => row.surfaceId))];
    if (changedSources.length) await batch(context.dataApi, transactionId,
      `UPDATE ${ns}.source_coverage SET generation = generation + 1 WHERE source_id = :source_id`,
      changedSources.map((source_id) => ({ source_id })));
    const results = [];
    for (const item of normalizedReports) {
      const result = await writeReport(context.dataApi, transactionId, item.normalized, item.expectedReportRevision, current.configRevision);
      results.push(result);
    }
    const observationsByReport = new Map();
    for (const raw of command.observations ?? []) {
      const target = raw.report ?? raw;
      const normalizedTarget = normalizeScope(target.scope);
      const sliceKey = checkedText(target.sliceKey, "observation.report.sliceKey", 200);
      const result = results.find((item) => item.report.scope.id === normalizedTarget.id && item.report.sliceKey === sliceKey);
      if (!result) throw fail("observation_report_not_found", "Imported observation references an unimported report");
      const parsed = observationValue(raw, { ...result.report, reportId: result.report.id, incomingStatus: result.incomingStatus });
      (observationsByReport.get(result.report.id) ?? observationsByReport.set(result.report.id, []).get(result.report.id)).push(raw);
    }
    for (const [reportId, observations] of observationsByReport) {
      const target = results.find((item) => item.report.id === reportId);
      await insertObservations(context.dataApi, transactionId, { ...target.report, reportId, incomingStatus: target.incomingStatus }, observations, await loadObservations(context.dataApi, transactionId, reportId));
    }
    for (const selection of command.selections ?? []) await selectOne(context.dataApi, transactionId, selection);
    // Validate the committed shape after embedded and top-level observations
    // have both been applied; neither an intermediate nor an earlier shape
    // proves that the selected evidence remains coherent.
    for (const result of results) await validateReportSelections(context.dataApi, transactionId, result.report.id);
    for (const purpose of [...new Set((command.selections ?? []).map((selection) => selection.purpose))]) {
      await validateSelections(context.dataApi, transactionId, purpose);
    }
    const revision = await bump(context.dataApi, transactionId);
    const all = results.length === 1 ? results[0] : null;
    const importedObservationCount = [...observationsByReport.values()].reduce((sum, rows) => sum + rows.length, 0);
    const output = resultFor("import", command.operationId, revision, { reports: results.map((item) => ({ report: outputReport(item.report, item.coverage), coverage: item.coverage,
      rowCount: item.rowCount, observationCount: item.observationCount })), importedObservationCount,
      publicationPathCount: publicationPaths.length,
      publicationPathCorrectionCount: pathCorrections.length,
      ...(all ? { report: outputReport(all.report, all.coverage), coverage: all.coverage, rowCount: all.rowCount, observationCount: all.observationCount + importedObservationCount } : {}) });
    return saveReceipt(context.dataApi, transactionId, command, hashValue, output);
  }, { command, hashValue });
}

async function acquire(command, context, hashValue) {
  if (typeof context.acquireReport !== "function") throw fail("invalid_acquisition", "acquire requires acquireReport");
  const replay = await readReceipt(context.dataApi, command, hashValue);
  const replayedFailure = replayFailure(replay);
  if (replayedFailure) throw replayedFailure;
  if (replay) return replay;
  const scope = normalizeScope(command.scope);
  const sliceKey = checkedText(command.sliceKey, "sliceKey", 200);
  const snapshot = await withRead(context.dataApi, async (transactionId) => {
    const current = await state(context.dataApi, transactionId);
    expectedConfig(command, current);
    const existing = await loadReport(context.dataApi, transactionId, scope, sliceKey);
    const obs = existing ? await loadObservations(context.dataApi, transactionId, existing.id) : [];
    return { configRevision: current.configRevision, reportRevision: existing?.revision ?? null, observationRevisions: obs.map((item) => [item.id, item.revision]), scope, sliceKey };
  });
  const providerCall = context.acquireReport;
  const acquiredAt = dateNow(context.now);
  let downloaded;
  try {
    downloaded = await Promise.resolve().then(() => providerCall(command.scope, sliceKey, {
      configRevision: snapshot.configRevision, scope: snapshot.scope, acquiredAt
    }));
  } catch (error) {
    await recordAcquisitionFailure(command, context, hashValue, snapshot, error);
    throw error;
  }
  let normalized;
  try { normalized = normalizeReport(downloaded); }
  catch (error) {
    await recordAcquisitionFailure(command, context, hashValue, snapshot, error);
    throw error;
  }
  if (normalized.scope.id !== snapshot.scope.id || normalized.sliceKey !== sliceKey) {
    const error = fail("invalid_acquisition", "Provider returned a different report identity");
    await recordAcquisitionFailure(command, context, hashValue, snapshot, error);
    throw error;
  }
  try {
    return await withWrite(context.dataApi, async (transactionId) => {
    const current = await state(context.dataApi, transactionId, true);
    const replay = await existingReceipt(context.dataApi, transactionId, command, hashValue);
    if (replay) return replay;
    expectedConfig(command, current);
    if (current.configRevision !== snapshot.configRevision) throw fail("config_revision_conflict", "Acquisition configuration changed while the provider was queried");
    const existing = await loadReport(context.dataApi, transactionId, scope, sliceKey, true);
    if ((existing?.revision ?? null) !== snapshot.reportRevision) throw fail("stale_acquisition", "Report changed while the provider was being queried");
    if (existing) {
      const currentObs = await loadObservations(context.dataApi, transactionId, existing.id);
      const byId = new Map(snapshot.observationRevisions);
      if (currentObs.some((item) => byId.get(item.id) !== item.revision)) throw fail("stale_acquisition", "Observation changed while the provider was being queried");
    }
    const result = await writeReport(context.dataApi, transactionId, normalized, snapshot.reportRevision, current.configRevision);
    await validateReportSelections(context.dataApi, transactionId, result.report.id);
    const success = { at: dateNow(context.now).toISOString(), status: "succeeded", reportRevision: result.report.revision };
    await execute(context.dataApi, transactionId,
      `INSERT INTO ${ns}.report_attempt (scope_id, slice_key, last_attempt, last_success)
       VALUES (:scope_id, :slice_key, CAST(:last_attempt AS jsonb), CAST(:last_success AS jsonb))
       ON CONFLICT (scope_id, slice_key) DO UPDATE SET last_attempt = EXCLUDED.last_attempt, last_success = EXCLUDED.last_success`,
      { scope_id: snapshot.scope.id, slice_key: snapshot.sliceKey, last_attempt: JSON.stringify(success), last_success: JSON.stringify(success) });
    const revision = await bump(context.dataApi, transactionId);
    const output = resultFor("acquire", command.operationId, revision, { report: outputReport(result.report, result.coverage), coverage: result.coverage,
      rowCount: result.rowCount, observationCount: result.observationCount });
    return saveReceipt(context.dataApi, transactionId, command, hashValue, output);
    }, { command, hashValue });
  } catch (error) {
    await recordAcquisitionFailure(command, context, hashValue, snapshot, error);
    throw error;
  }
}

function correctionProvenance(command) {
  const input = command.provenance ?? {};
  if (!input || typeof input !== "object" || Array.isArray(input) || Buffer.byteLength(JSON.stringify(input)) > 16000 ||
      /\b(?:password|token|secret|api[_-]?key|credential)\b/iu.test(JSON.stringify(input))) {
    throw fail("invalid_correction", "correction provenance must be bounded and credential-free");
  }
  if (command.reason === undefined) return input;
  const reason = checkedText(command.reason, "correction.reason", 2000);
  return input.reason === undefined ? { ...input, reason } : input;
}

async function correct(command, context, hashValue) {
  if (typeof command.observationId !== "string" || !command.observationId) throw fail("invalid_correction", "observationId is required");
  if (command.clear !== true && (typeof command.value !== "number" || !Number.isFinite(command.value) || command.value < 0)) throw fail("invalid_correction", "value must be non-negative numeric or clear=true");
  return withWrite(context.dataApi, async (transactionId) => {
    const current = await state(context.dataApi, transactionId, true);
    const replay = await existingReceipt(context.dataApi, transactionId, command, hashValue);
    if (replay) return replay;
    expectedConfig(command, current);
    const rows = await query(context.dataApi, transactionId, `SELECT o.revision, s.report_kind FROM ${ns}.observation o
      JOIN ${ns}.report r ON r.id = o.report_id JOIN ${ns}.report_scope s ON s.id = r.scope_id
      WHERE o.id = :id FOR UPDATE OF o`, [param("id", command.observationId)]);
    if (!rows[0]) throw fail("observation_not_found", "Observation was not found");
    if (!command.clear && typedObservationKinds.has(rows[0][1])) count(command.value, "correction");
    if (command.expectedRevision !== undefined && Number(command.expectedRevision) !== Number(rows[0][0])) throw fail("revision_conflict", "Observation was corrected concurrently");
    if (command.clear === true) await execute(context.dataApi, transactionId,
      `UPDATE ${ns}.observation SET correction_set = false, corrected_value = NULL, correction_provenance = NULL, correction_by = NULL, correction_at = NULL,
       revision = revision + 1 WHERE id = :id`, { id: command.observationId });
    else await execute(context.dataApi, transactionId,
      `UPDATE ${ns}.observation SET correction_set = true, corrected_value = :value, correction_provenance = CAST(:provenance AS jsonb), correction_by = current_user,
       correction_at = clock_timestamp(), revision = revision + 1 WHERE id = :id`, { id: command.observationId, value: command.value, provenance: JSON.stringify(correctionProvenance(command)) });
    const revision = await bump(context.dataApi, transactionId);
    const observation = await readObservation(context.dataApi, transactionId, command.observationId);
    const output = resultFor("correct", command.operationId, revision, { observation });
    return saveReceipt(context.dataApi, transactionId, command, hashValue, output);
  }, { command, hashValue });
}

async function retireObservation(command, context, hashValue) {
  if (typeof command.observationId !== "string" || !command.observationId) throw fail("invalid_retirement", "observationId is required");
  return withWrite(context.dataApi, async (transactionId) => {
    const current = await state(context.dataApi, transactionId, true);
    const replay = await existingReceipt(context.dataApi, transactionId, command, hashValue);
    if (replay) return replay;
    expectedConfig(command, current);
    const rows = await query(context.dataApi, transactionId,
      `SELECT revision, retired_at, report_id FROM ${ns}.observation WHERE id = :id FOR UPDATE`, [param("id", command.observationId)]);
    if (!rows[0]) throw fail("observation_not_found", "Observation was not found");
    const revision = Number(rows[0][0]);
    if (command.expectedRevision !== undefined && Number(command.expectedRevision) !== revision) throw fail("revision_conflict", "Observation was retired concurrently");
    let dataRevision = current.dataRevision;
    if (rows[0][1] === null) {
      await execute(context.dataApi, transactionId,
        `UPDATE ${ns}.observation SET retired_at = clock_timestamp(), revision = revision + 1 WHERE id = :id`, { id: command.observationId });
      await validateReportSelections(context.dataApi, transactionId, rows[0][2]);
      dataRevision = await bump(context.dataApi, transactionId);
    }
    // Retiring an observation keeps its public_selection and typed references.
    // The projection re-evaluates applicability using retiredAt while the
    // historical fact remains addressable for audit and later correction.
    const observation = await readObservation(context.dataApi, transactionId, command.observationId);
    const output = resultFor("retire", command.operationId, dataRevision, { observation });
    return saveReceipt(context.dataApi, transactionId, command, hashValue, output);
  }, { command, hashValue });
}

async function readObservation(dataApi, transactionId, id) {
  const rows = await query(dataApi, transactionId,
    `SELECT id, subject_key, metric, publication_id, recording_id, book_id, course_id, language, basis, original_value, unit, period_start, period_end,
            as_of, observed_at, provenance, coverage, correction_set, corrected_value, correction_provenance, correction_by, correction_at, revision, retired_at
       FROM ${ns}.observation WHERE id = :id`, [param("id", id)]);
  if (!rows[0]) throw fail("observation_not_found", "Observation was not found");
  const observation = observationOutput(rows[0]);
  const links = await query(dataApi, transactionId,
    `SELECT delivery_id FROM ${ns}.attendance_delivery WHERE observation_id = :id ORDER BY delivery_id`, [param("id", id)]);
  observation.deliveryIds = links.map(([deliveryId]) => deliveryId);
  return observation;
}

async function selectOne(dataApi, transactionId, selection) {
  if (!selection || typeof selection.observationId !== "string" || !selection.observationId || typeof selection.purpose !== "string" || !selection.purpose) throw fail("invalid_selection", "selection requires observationId and purpose");
  const found = await query(dataApi, transactionId, `SELECT id FROM ${ns}.observation WHERE id = :id`, [param("id", selection.observationId)]);
  if (!found[0]) throw fail("observation_not_found", "Selected observation was not found");
  if (selection.remove === true || selection.selected === false) await execute(dataApi, transactionId, `DELETE FROM ${ns}.public_selection WHERE observation_id = :id AND purpose = :purpose`, { id: selection.observationId, purpose: selection.purpose });
  else await execute(dataApi, transactionId, `INSERT INTO ${ns}.public_selection (observation_id, purpose) VALUES (:id, :purpose) ON CONFLICT (observation_id, purpose) DO NOTHING`, { id: selection.observationId, purpose: selection.purpose });
}

async function validateSelections(dataApi, transactionId, purpose) {
  const rows = await query(dataApi, transactionId,
    `SELECT o.id, o.metric, o.language, o.report_id, ad.delivery_id, o.period_start, o.as_of
       FROM ${ns}.public_selection s JOIN ${ns}.observation o ON o.id = s.observation_id
       LEFT JOIN ${ns}.attendance_delivery ad ON ad.observation_id = o.id
      WHERE s.purpose = :purpose AND o.retired_at IS NULL ORDER BY o.id, ad.delivery_id`, [param("purpose", purpose)]);
  const builder = rows.filter((row) => row[1] === "builder-article-views");
  if (builder.length && (new Set(builder.map((row) => row[0])).size !== 2 || new Set(builder.map((row) => row[3])).size !== 1 ||
      new Set(builder.map((row) => row[2])).size !== 2 || new Set(builder.map((row) => row[5])).size !== 1 ||
      new Set(builder.map((row) => canonicalInstant(row[6]) ?? null)).size !== 1 || !builder.some((row) => row[2] === "en") || !builder.some((row) => row[2] === "es"))) {
    throw fail("invalid_selection", "Builder public evidence must select a compatible EN/ES pair");
  }
  const attendance = rows.filter((row) => row[1] === "talk-attendance" || row[1] === "attendance");
  const owners = new Map();
  for (const [observationId, _metric, _language, _reportId, deliveryId] of attendance) {
    if (!deliveryId) throw fail("invalid_selection", "Attendance evidence must identify at least one delivery");
    const owner = owners.get(deliveryId);
    if (owner && owner !== observationId) throw fail("invalid_selection", "Attendance selections must use disjoint deliveries");
    owners.set(deliveryId, observationId);
  }
}

function replayFailure(replay) {
  if (!replay?.failed) return null;
  const error = fail(replay.error?.code ?? "acquisition_failed", "A failed acquisition operation was replayed");
  error.replayed = true;
  return error;
}

async function recordAcquisitionFailure(command, context, hashValue, snapshot, cause) {
  if (cause?.uncertainCommit || cause?.code === "TransportUncertain") return;
  try {
    await withWrite(context.dataApi, async (transactionId) => {
      const current = await state(context.dataApi, transactionId, true);
      if (current.configRevision !== snapshot.configRevision) return;
      const replay = await existingReceipt(context.dataApi, transactionId, command, hashValue);
      if (replay) return;
      await ensureScope(context.dataApi, transactionId, snapshot.scope);
      const attempt = { at: dateNow(context.now).toISOString(), status: "failed", code: cause?.code ?? "acquisition_failed" };
      await execute(context.dataApi, transactionId,
        `INSERT INTO ${ns}.report_attempt (scope_id, slice_key, last_attempt)
         VALUES (:scope_id, :slice_key, CAST(:last_attempt AS jsonb))
         ON CONFLICT (scope_id, slice_key) DO UPDATE SET last_attempt = EXCLUDED.last_attempt`,
        { scope_id: snapshot.scope.id, slice_key: snapshot.sliceKey, last_attempt: JSON.stringify(attempt) });
      const revision = await bump(context.dataApi, transactionId);
      const result = resultFor("acquire", command.operationId, revision, { failed: true, error: { code: attempt.code } });
      await saveReceipt(context.dataApi, transactionId, command, hashValue, result);
    }, { command, hashValue });
  } catch { /* preserve the provider or stale-acquisition error */ }
}

async function select(command, context, hashValue) {
  if (!Array.isArray(command.selections) || !command.selections.length) throw fail("invalid_selection", "select requires selections[]");
  return withWrite(context.dataApi, async (transactionId) => {
    const current = await state(context.dataApi, transactionId, true);
    const replay = await existingReceipt(context.dataApi, transactionId, command, hashValue);
    if (replay) return replay;
    expectedConfig(command, current);
    if (command.expectedDataRevision !== undefined && Number(command.expectedDataRevision) !== current.dataRevision) throw fail("data_revision_conflict", "Selection used a stale measurement revision");
    for (const selection of command.selections) await selectOne(context.dataApi, transactionId, selection);
    const purposes = [...new Set(command.selections.map((selection) => selection.purpose))];
    for (const purpose of purposes) await validateSelections(context.dataApi, transactionId, purpose);
    const revision = await bump(context.dataApi, transactionId);
    const output = resultFor("select", command.operationId, revision, { selections: command.selections });
    return saveReceipt(context.dataApi, transactionId, command, hashValue, output);
  }, { command, hashValue });
}

async function getReport(command, context) {
  const scope = normalizeScope(command.scope);
  const sliceKey = checkedText(command.sliceKey, "sliceKey", 200);
  return withRead(context.dataApi, async (transactionId) => {
    const report = await loadReport(context.dataApi, transactionId, scope, sliceKey);
    const attempt = await loadAttempt(context.dataApi, transactionId, scope, sliceKey);
    if (!report) {
      if (!attempt) throw fail("report_not_found", "Report was not found");
      return { report: null, coverage: [], rows: [], observations: [], ...attempt };
    }
    const coverage = await loadCoverage(context.dataApi, transactionId, report.id);
    return { report: outputReport(report, coverage), coverage, rows: await loadRows(context.dataApi, transactionId, report), observations: await loadObservations(context.dataApi, transactionId, report.id), ...(attempt ?? {}) };
  });
}

async function getObservation(command, context) {
  if (typeof command.id !== "string" || !command.id) throw fail("invalid_observation", "id is required");
  return withRead(context.dataApi, async (transactionId) => ({ observation: await readObservation(context.dataApi, transactionId, command.id), selections: await loadSelections(context.dataApi, transactionId, command.id) }));
}

async function status(_command, context) {
  return withRead(context.dataApi, async (transactionId) => {
    const current = await state(context.dataApi, transactionId);
    const reports = await query(context.dataApi, transactionId, `SELECT count(*) FROM ${ns}.report`);
    const observations = await query(context.dataApi, transactionId, `SELECT count(*) FROM ${ns}.observation`);
    const attempts = await query(context.dataApi, transactionId,
      `SELECT scope_id, slice_key, last_attempt, last_success FROM ${ns}.report_attempt ORDER BY scope_id, slice_key`);
    return { configRevision: current.configRevision, dataRevision: current.dataRevision, reports: Number(reports[0]?.[0] ?? 0), observations: Number(observations[0]?.[0] ?? 0),
      reportAttempts: attempts.map((row) => ({ scopeId: row[0], sliceKey: row[1], lastAttempt: json(row[2]), lastSuccess: json(row[3]) })) };
  });
}

export async function migrateMeasurements(dataApi, { production = false } = {}) {
  const schemaPath = fileURLToPath(new URL("./audience-measurements.sql", import.meta.url));
  const sql = await readFile(schemaPath, "utf8");
  const roles = production
    ? await readFile(fileURLToPath(new URL("./audience-production-roles.sql", import.meta.url)), "utf8")
    : "";
  const transactionId = await begin(dataApi);
  try {
    for (const statement of splitAudienceSql(`${sql}\n${roles}`)) await call(dataApi, "ExecuteStatement", { transactionId, sql: statement });
    const converted = await convertLegacyDailyFacts(dataApi, transactionId);
    await call(dataApi, "CommitTransaction", { transactionId });
    return { migrated: true, version: 5, converted };
  } catch (error) { await rollback(dataApi, transactionId); throw error; }
}

async function convertLegacyDailyFacts(dataApi, transactionId) {
  const [[exists]] = await query(dataApi, transactionId,
    `SELECT to_regclass('${ns}.daily_fact') IS NOT NULL`);
  if (!exists) return { reports: 0, rows: 0, observations: 0 };
  await execute(dataApi, transactionId, `LOCK TABLE ${ns}.daily_fact IN ACCESS EXCLUSIVE MODE`);
  const source = `FROM ${ns}.daily_fact d
    JOIN ${ns}.report r ON r.id = d.report_id
    JOIN ${ns}.report_scope s ON s.id = r.scope_id`;
  const counts = await query(dataApi, transactionId,
    `SELECT s.report_kind, count(*), count(DISTINCT d.report_id) ${source} GROUP BY 1`);
  for (const [kind] of counts) {
    if (!typedObservationKinds.has(kind) && !["emailActivity", "subscriptionSignups"].includes(kind)) {
      throw fail("unsupported_report_kind", "Resolve unmapped legacy facts before migration");
    }
  }
  // Convert daily series in place. Independent lateral expansions prevent
  // multiplying creations when a day contains both status and campaign rows.
  const signups = `WHERE s.report_kind = 'subscriptionSignups'`;
  await execute(dataApi, transactionId, `INSERT INTO ${ns}.daily_email
    (report_id, day, observed_at, opens, unique_opens, verified_clicks, unique_verified_clicks)
    SELECT d.report_id, d.day, (d.payload->>'observedAt')::timestamptz,
      (d.payload->>'opens')::bigint, (d.payload->>'uniqueOpens')::bigint,
      (d.payload->>'verifiedClicks')::bigint, (d.payload->>'uniqueVerifiedClicks')::bigint
    ${source} WHERE s.report_kind = 'emailActivity'`);
  await execute(dataApi, transactionId, `INSERT INTO ${ns}.signup_day
    (report_id, day, language, value, coverage)
    SELECT d.report_id, d.day, coalesce(d.payload->>'language', 'unassigned'),
      (d.payload->>'newSubscriptions')::bigint, coalesce(d.payload->>'coverage', c.status, 'unknown')
    ${source} LEFT JOIN ${ns}.report_coverage c ON c.report_id = d.report_id
      AND d.day >= c.start_day AND d.day < c.end_day ${signups}`);
  await execute(dataApi, transactionId, `INSERT INTO ${ns}.signup_status (report_id, day, status, value)
    SELECT d.report_id, d.day, entry.key, entry.value::bigint ${source}
    CROSS JOIN LATERAL jsonb_each_text(d.payload->'byStatus') entry ${signups}`);
  await execute(dataApi, transactionId, `INSERT INTO ${ns}.signup_attribution
    (report_id, day, source, medium, campaign, term, content, utm_channel, value)
    SELECT d.report_id, d.day, u->>'utm_source', u->>'utm_medium', u->>'utm_campaign',
      u->>'utm_term', u->>'utm_content', u->>'utm_channel', (u->>'subscriptions')::bigint
    ${source} CROSS JOIN LATERAL jsonb_array_elements(d.payload->'attribution') u ${signups}`);
  const rows = await queryPaged(dataApi, transactionId, `
    SELECT d.report_id, d.day, d.payload, r.observed_at, r.status, r.basis, r.period_start, r.period_end,
           s.id, s.surface_id, s.provider, s.report_kind, s.definition_version, s.time_zone, s.original_time_zone,
           s.selector, s.captured_scope_id, c.status
      ${source} LEFT JOIN ${ns}.report_coverage c ON c.report_id = d.report_id
        AND d.day >= c.start_day AND d.day < c.end_day
     WHERE s.report_kind IN ('subscriptionStock', 'postStats', 'counterSnapshot')
     ORDER BY d.report_id, d.day, d.fact_key`, [], 128);
  const byReport = new Map();
  for (const row of rows) {
    const [reportId, day, payload, observedAt, status, basis, periodStart, periodEnd, scopeId, surfaceId, provider, kind,
      definitionVersion, timeZone, originalTimeZone, selector, capturedScopeId] = row;
    const report = byReport.get(reportId) ?? {
      reportId, id: reportId, observedAt: canonicalInstant(observedAt), status, basis, start: periodStart, end: periodEnd,
      scope: { id: scopeId, surfaceId, provider, kind, definitionVersion: Number(definitionVersion), timeZone, originalTimeZone,
        selector: json(selector, {}), ...(capturedScopeId ? { identity: "captured", capturedScopeId } : {}) }, rows: []
    };
    report.rows.push({ date: day, coverage: row[17], ...json(payload, {}) });
    byReport.set(reportId, report);
  }
  let convertedObservations = 0;
  for (const report of byReport.values()) {
    const inputs = typedObservationInputs(report.scope.kind, report.rows, report.observedAt, { reportStatus: report.status, segments: [] }).map((item) => ({ ...item,
      provenance: { ...item.provenance, origin: "legacy-conversion" } }));
    const existing = await loadObservations(dataApi, transactionId, report.id);
    const inserted = await insertObservations(dataApi, transactionId, report, inputs, existing);
    convertedObservations += inserted.length;
  }
  await execute(dataApi, transactionId, `DROP TABLE ${ns}.daily_fact`);
  return { reports: counts.reduce((sum, row) => sum + Number(row[2]), 0),
    rows: counts.reduce((sum, row) => sum + Number(row[1]), 0), observations: convertedObservations };
}

const lookupBackfillTables = [
  { table: "daily_traffic", raw: "path", lookup: "lookup_path" },
  { table: "daily_arrival", raw: "landing_path", lookup: "landing_lookup_path" },
  { table: "daily_click", raw: "path", lookup: "lookup_path" },
];

export async function backfillPathLookups(dataApi, { batchSize = 200 } = {}) {
  if (typeof dataApi !== "function") throw fail("invalid_data_api", "backfillPathLookups requires dataApi(operation, params)");
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 500) throw fail("invalid_backfill", "batchSize must be between 1 and 500");
  const transactionId = await begin(dataApi);
  try {
    const tables = {};
    for (const { table, raw, lookup } of lookupBackfillTables) {
      let lastId = 0;
      let scannedRows = 0;
      let distinctPaths = 0;
      let updatedRows = 0;
      for (;;) {
        const candidates = await query(dataApi, transactionId,
          `SELECT id, ${raw} FROM ${ns}.${table}
            WHERE ${raw} IS NOT NULL AND ${lookup} IS NULL AND id > :last_id
            ORDER BY id LIMIT ${batchSize}`,
          [param("last_id", lastId)]);
        if (!candidates.length) break;
        scannedRows += candidates.length;
        lastId = Number(candidates[candidates.length - 1][0]);
        const mapping = new Map(candidates.map((row) => [String(row[1]), nativePathLookup(String(row[1]), { maxBytes: 1400 })]));
        const parameters = [];
        const values = [...mapping.entries()].map(([rawPath, lookupPath], index) => {
          const rawName = `raw_${index}`;
          const lookupName = `lookup_${index}`;
          parameters.push(param(rawName, rawPath), param(lookupName, lookupPath));
          return `(:${rawName}, :${lookupName})`;
        }).join(", ");
        const result = await call(dataApi, "ExecuteStatement", { transactionId,
          sql: `UPDATE ${ns}.${table} AS target SET ${lookup} = mapping.lookup_path
             FROM (VALUES ${values}) AS mapping(raw_path, lookup_path)
            WHERE target.${raw} = mapping.raw_path AND target.${lookup} IS NULL`, parameters });
        distinctPaths += mapping.size;
        updatedRows += Number(result.numberOfRecordsUpdated ?? 0);
      }
      const remaining = Number((await query(dataApi, transactionId,
        `SELECT count(*) FROM ${ns}.${table} WHERE ${raw} IS NOT NULL AND ${lookup} IS NULL`))[0]?.[0] ?? 0);
      const nullParity = Number((await query(dataApi, transactionId,
        `SELECT count(*) FROM ${ns}.${table} WHERE (${raw} IS NULL) <> (${lookup} IS NULL)`))[0]?.[0] ?? 0);
      if (remaining !== 0 || nullParity !== 0) throw fail("lookup_backfill_incomplete", `${table} lookup derivation is incomplete`);
      tables[table] = { scannedRows, distinctPaths, updatedRows, remaining, nullParity };
    }
    await call(dataApi, "CommitTransaction", { transactionId });
    return { action: "backfill-path-lookups", batchSize, tables };
  } catch (error) {
    await rollback(dataApi, transactionId);
    throw error;
  }
}

export async function runMeasurementStore(command, { dataApi, acquireReport, now = () => new Date(), production = false } = {}) {
  if (typeof dataApi !== "function") throw fail("invalid_data_api", "runMeasurementStore requires dataApi(operation, params)");
  if (!command || typeof command !== "object" || typeof command.action !== "string") throw fail("invalid_command", "Measurement action is required");
  const context = { dataApi, acquireReport, now, production };
  const hashValue = payloadHash(command);
  if (["import", "replace-report", "acquire", "correct", "select", "delegate", "retire"].includes(command.action) &&
      (typeof command.operationId !== "string" || !command.operationId.trim() || command.operationId.length > 200)) throw fail("invalid_operation_id", "A stable operationId is required for measurement writes");
  switch (command.action) {
    case "migrate": return migrateMeasurements(dataApi, { production });
    case "replace-report": return replaceReport(command, context, hashValue);
    case "import": return importReports(command, context, hashValue);
    case "delegate": return replaceReport({ ...command, report: command.report ?? command.measurement }, context, hashValue, "delegate");
    case "acquire": return acquire(command, context, hashValue);
    case "correct": return correct(command, context, hashValue);
    case "select": return select(command, context, hashValue);
    case "retire": return retireObservation(command, context, hashValue);
    case "get-report": return getReport(command, context);
    case "get-observation": return getObservation(command, context);
    case "status": return status(command, context);
    default: throw fail("unknown_action", `Unknown measurement action: ${command.action}`);
  }
}

export { canonicalTimeZone, normalizeScope, normalizeReport, observationValue };
