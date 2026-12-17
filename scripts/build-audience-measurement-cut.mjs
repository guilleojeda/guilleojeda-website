#!/usr/bin/env node

/* Normalize the protected S3 history, owner document, current state, and
 * public witness into the phase-3 SQL import cut. This command is read-only:
 * capture is performed by the operator and supplied as a manifest directory.
 */

import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { DONDE_SIGNUP_SCOPE, ga4ScopeFingerprint } = require("../infra/audience-history.cjs");
const { historyScopeId } = require("../infra/audience-editorial-history.cjs");
const { personalAnalyticsScopeFingerprint } = require("../infra/personal-analytics.cjs");

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/u;
const ISO_MONTH = /^\d{4}-(?:0[1-9]|1[0-2])$/u;
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u;
const SENSITIVE_KEY = /(?:api.?key|secret|token|credential|password|private.?key)/iu;
const GA4_KINDS = new Set(["traffic", "sessions", "inbound", "outbound", "visitors"]);
const UNITS = { traffic: "views", sessions: "sessions", inbound: "sessions", outbound: "clicks",
  visitors: "users", "verified-signups": "signups", postStats: "views", emailActivity: "email-events",
  subscriptionSignups: "subscriptions", subscriptionStock: "subscriptions", counterSnapshot: "views" };
const GRANULARITIES = { traffic: "day-path-language", sessions: "day", inbound: "day-path-source-language",
  outbound: "day-path-destination-language", visitors: "period-population", "verified-signups": "day", postStats: "publication-snapshot",
  emailActivity: "day", subscriptionSignups: "day", subscriptionStock: "day-snapshot",
  counterSnapshot: "publication-snapshot" };

function isObject(value) { return Boolean(value) && typeof value === "object" && !Array.isArray(value); }
function clone(value) { return value === undefined ? undefined : structuredClone(value); }
function requireObject(value, label) { if (!isObject(value)) throw new TypeError(`${label} must be an object`); return value; }
function isDate(value) { if (typeof value !== "string" || !ISO_DATE.test(value)) return false; const d = new Date(`${value}T00:00:00.000Z`); return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === value; }
function isInstant(value) { return typeof value === "string" && ISO_INSTANT.test(value) && Number.isFinite(Date.parse(value)); }
function nextDay(value) { const d = new Date(`${value}T00:00:00.000Z`); d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10); }
function stable(value) { if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`; if (!value || typeof value !== "object") return JSON.stringify(value); return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stable(value[key])}`).join(",")}}`; }
function digest(value) { return createHash("sha256").update(stable(value)).digest("hex"); }
function sanitize(value) { if (Array.isArray(value)) return value.map(sanitize); if (!value || typeof value !== "object") return value; return Object.fromEntries(Object.entries(value).filter(([key]) => !SENSITIVE_KEY.test(key)).map(([key, child]) => [key, sanitize(child)])); }
function assertSafe(value, path = "cut") { if (Array.isArray(value)) return value.forEach((item, index) => assertSafe(item, `${path}[${index}]`)); if (!value || typeof value !== "object") return; for (const [key, child] of Object.entries(value)) { if (SENSITIVE_KEY.test(key)) throw new Error(`Sensitive key ${path}.${key} is not allowed`); assertSafe(child, `${path}.${key}`); } }
function canonicalZone(value) { if (typeof value !== "string") return value; try { return new Intl.DateTimeFormat("en-US", { timeZone: value }).resolvedOptions().timeZone; } catch { return value; } }

function selectorFor(sourceId, kind, report, input, { historical = false } = {}) {
  // A legacy GA4 selector is not authoritative for an imported report. The
  // active audience-history configuration must be checked against its
  // production scope fingerprint; otherwise a stale selector can silently
  // promote an incompatible scope.
  if (isObject(report.selector) && !(historical && GA4_KINDS.has(kind))) return clone(report.selector);
  if (kind === "verified-signups") return { source: sourceId, report: kind };
  if (["postStats", "emailActivity", "subscriptionSignups", "subscriptionStock"].includes(kind) && isObject(input?.newsletter)) {
    return { publicationId: input.newsletter.publicationId, language: input.newsletter.language };
  }
  if (kind === "counterSnapshot") {
    const source = Array.isArray(input?.sources) ? input.sources.find((item) => item?.id === sourceId) : null;
    if (typeof source?.authorName === "string" && typeof source?.language === "string") return { authorName: source.authorName, language: source.language };
    return { source: sourceId, report: kind };
  }
  let selection = input?.audienceHistory?.[sourceId]?.ga4;
  if (sourceId === "personal-site") selection = input?.personalAnalytics;
  // Public aggregate selectors are not acquisition identities for imported
  // history. If the active history selector is absent, preserve the captured
  // scope as incompatible instead of rebadging it with analytics fallback.
  if (!isObject(selection)) return historical ? undefined : { source: sourceId, report: kind };
  return Object.fromEntries(Object.entries(selection).filter(([key]) => key !== "backfillSince").map(([key, value]) => [key, clone(value)]));
}

function providerFor(sourceId, kind, report) {
  if (GA4_KINDS.has(kind)) return "ga4";
  if (kind === "verified-signups") return sourceId;
  if (kind === "counterSnapshot") return sourceId === "cloudy-things" ? "hashnode" : sourceId;
  if (["postStats", "emailActivity", "subscriptionSignups", "subscriptionStock"].includes(kind)) return "beehiiv";
  return typeof report.provider === "string" ? report.provider : sourceId;
}

function expectedHistoricalScopeId(sourceId, kind, selector, input) {
  if (!isObject(selector)) return null;
  if (GA4_KINDS.has(kind)) {
    if (sourceId === "personal-site") return personalAnalyticsScopeFingerprint(selector);
    return ga4ScopeFingerprint(sourceId, kind, selector);
  }
  if (kind === "verified-signups" && sourceId === "donde-aprendo-aws" && input?.audienceHistory?.[sourceId]?.signups === true) return DONDE_SIGNUP_SCOPE;
  if (["postStats", "emailActivity", "subscriptionSignups", "subscriptionStock"].includes(kind) && isObject(input?.newsletter)) {
    return historyScopeId(sourceId, { publicationId: input.newsletter.publicationId, language: input.newsletter.language });
  }
  if (kind === "counterSnapshot" && sourceId === "cloudy-things" && input?.audienceHistory?.[sourceId]?.hashnode === true) return historyScopeId(sourceId, {});
  return null;
}

function normalizeScope(sourceId, kind, report, input, capturedScopeId) {
  const configuredSelector = selectorFor(sourceId, kind, report, input, { historical: true });
  const expectedScopeId = expectedHistoricalScopeId(sourceId, kind, configuredSelector, input);
  const captured = typeof capturedScopeId === "string" && capturedScopeId.trim() !== "" ? capturedScopeId : null;
  const compatible = !captured || (expectedScopeId !== null && captured === expectedScopeId);
  const selector = compatible ? (configuredSelector ?? selectorFor(sourceId, kind, report, input) ?? { source: sourceId, report: kind })
    : { legacyScopeId: captured };
  const originalTimeZone = report.timeZone ?? selector?.timeZone ?? "UTC";
  const timeZone = canonicalZone(originalTimeZone);
  const id = captured ?? expectedScopeId ?? digest({ definitionVersion: 1, source: sourceId, report: kind, selector });
  return { id, surfaceId: sourceId, provider: providerFor(sourceId, kind, report), kind,
    definitionVersion: Number.isSafeInteger(report.definitionVersion) ? report.definitionVersion : 1,
    timeZone, selector, ...(originalTimeZone !== timeZone ? { originalTimeZone } : {}),
    ...(!compatible ? { compatibility: "incompatible", capturedScopeId: captured, expectedScopeId, reason: "active-selector-mismatch" } : {}) };
}

function rowIdentity(row, kind) {
  if (kind === "postStats" && row.providerId !== undefined) {
    if (typeof row.providerId !== "string" || !row.providerId.trim()) throw new Error("Invalid Beehiiv post ID");
    return stable([row.providerId, row.observedAt ?? null]);
  }
  const fields = ["date", "language", "path", "sourceId", "medium", "campaign", "destinationId", "contentId",
    "publicationId", "videoId", "deliveryId", "metric", "day", "periodStart", "periodEnd", "startDate", "endDate",
    "title", "publishedAt", "platform", "channel", "observedAt", "population"];
  const keys = fields.filter((key) => Object.hasOwn(row, key));
  return keys.length ? stable(Object.fromEntries(keys.map((key) => [key, row[key]]))) : stable(row);
}

function normalizeRows(rows, label, kind) {
  if (rows === undefined) return [];
  if (!Array.isArray(rows)) throw new TypeError(`${label}.rows must be an array`);
  const seen = new Set();
  const result = rows.map((row, index) => {
    requireObject(row, `${label}.rows[${index}]`);
    const clean = sanitize(row);
    const languageBasis = row.languageBasis ?? row.language_basis;
    if (["native", "path", "legacy"].includes(languageBasis)) clean.languageBasis = languageBasis;
    const key = rowIdentity(clean, kind);
    if (seen.has(key)) throw new Error(`${label} contains duplicate row identity`);
    seen.add(key);
    return clean;
  });
  return result.sort((a, b) => rowIdentity(a, kind).localeCompare(rowIdentity(b, kind)));
}

function inferBounds(report, month) {
  const start = report.startDate ?? report.start;
  const endInclusive = report.endDate;
  const startDate = isDate(start) ? start : isDate(`${month}-01`) ? `${month}-01` : null;
  const end = isDate(endInclusive) ? nextDay(endInclusive) : isDate(report.end) ? report.end : null;
  if (!startDate || !end || startDate >= end) throw new TypeError("historical report has invalid date bounds");
  return { start: startDate, end };
}

function coverageFor(report, rows, start, end) {
  if (Array.isArray(report.coverage) && report.coverage.length) {
    const intervals = sanitize(report.coverage).map((item, index) => { requireObject(item, `coverage[${index}]`); if (!isDate(item.start) || !isDate(item.end) || item.start < start || item.end > end || item.start >= item.end || !["complete", "partial", "unknown", "unavailable"].includes(item.status)) throw new TypeError("invalid coverage interval"); return item; }).sort((a, b) => `${a.start}/${a.end}`.localeCompare(`${b.start}/${b.end}`));
    for (let index = 1; index < intervals.length; index += 1) if (intervals[index - 1].end > intervals[index].start) throw new TypeError("overlapping coverage intervals");
    return intervals;
  }
  const rowStatus = new Map(); for (const row of rows) if (isDate(row.date) && typeof row.coverage === "string") rowStatus.set(row.date, row.coverage);
  const status = report.status ?? "complete"; const partial = new Set(Array.isArray(report.partialDays) ? report.partialDays : []); const result = [];
  for (let date = start; date < end; date = nextDay(date)) { const dayStatus = partial.has(date) ? "partial" : rowStatus.get(date) ?? status; const previous = result.at(-1); if (previous?.status === dayStatus && previous.end === date) previous.end = nextDay(date); else result.push({ start: date, end: nextDay(date), status: dayStatus }); }
  return result;
}

function reportFacts(report) {
  const structural = new Set(["scopeId", "timeZone", "startDate", "endDate", "start", "end", "observedAt", "status", "rows", "observations", "partialDays", "qualifications", "basis", "coverage", "sliceKey", "definitionVersion", "provider", "kind", "selector"]);
  const facts = Object.fromEntries(Object.entries(sanitize(report)).filter(([key]) => !structural.has(key)));
  return Object.keys(facts).length ? facts : undefined;
}

function normalizeReport(sourceId, month, kind, report, input, provenance, capturedScopeId) {
  requireObject(report, `${sourceId}/${kind}/${month}`); const { start, end } = inferBounds(report, month); if (report.observedAt !== undefined && !isInstant(report.observedAt)) throw new TypeError(`${sourceId}/${kind}/${month}.observedAt must be canonical`); const rows = normalizeRows(report.rows, `${sourceId}/${kind}/${month}`, kind); for (const row of rows) if (row.date !== undefined && (!isDate(row.date) || row.date < start || row.date >= end)) throw new TypeError(`${sourceId}/${kind}/${month} row date is outside report bounds`); const scope = normalizeScope(sourceId, kind, report, input, capturedScopeId ?? report.scopeId);
  const result = { id: digest(["report", scope.id, kind, month]), scope, sliceKey: report.sliceKey ?? month, start, end, observedAt: isInstant(report.observedAt) ? report.observedAt : null, coverage: coverageFor(report, rows, start, end), rows, ...(Array.isArray(report.observations) ? { observations: sanitize(report.observations) } : {}), unit: UNITS[kind] ?? report.unit ?? "unknown", granularity: GRANULARITIES[kind] ?? report.granularity ?? "provider-defined", provenance: { source: "s3-history", sourceId, report: kind, sliceKey: month, ...(provenance?.key ? { objectKey: provenance.key } : {}), ...(provenance?.ETag ? { etag: provenance.ETag } : {}), ...(provenance?.sha256 ? { sha256: provenance.sha256 } : {}), ...(provenance?.bytes !== undefined ? { bytes: provenance.bytes } : {}) } };
  if (typeof report.status === "string") result.status = report.status; if (typeof report.basis === "string") result.basis = report.basis; if (Array.isArray(report.qualifications)) result.qualifications = clone(report.qualifications); if (isInstant(report.asOf)) result.asOf = report.asOf; const facts = reportFacts(report); if (facts) result.facts = facts;
  return result;
}

function youtubeReport(value, entry) {
  const sourceId = value.source;
  const month = value.month;
  const observations = value.observations.map((row, index) => {
    requireObject(row, `${entry.key}.observations[${index}]`);
    if (typeof row.videoId !== "string" || !row.videoId.trim()) throw new TypeError(`${entry.key}.observations[${index}].videoId is required`);
    if (!Number.isSafeInteger(row.views) || row.views < 0) throw new TypeError(`${entry.key}.observations[${index}].views must be a non-negative integer`);
    if (!isInstant(row.observedAt)) throw new TypeError(`${entry.key}.observations[${index}].observedAt must be canonical`);
    const language = row.language === "unassigned" ? null : row.language ?? null;
    return {
      recordingId: row.videoId,
      metric: "recording-views",
      language,
      value: row.views,
      unit: "views",
      asOf: row.observedAt,
      observedAt: row.observedAt,
      basis: row.basis ?? "cumulative",
      provenance: {
        source: "youtube",
        videoId: row.videoId,
        scope: row.scope ?? null,
        language: row.language ?? "unassigned"
      }
    };
  });
  const observedAt = observations.map((row) => row.observedAt).sort().at(-1);
  return {
    scopeId: digest({ definitionVersion: 1, source: sourceId, report: "recordings" }),
    timeZone: "UTC",
    startDate: `${month}-01`,
    endDate: new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10),
    observedAt,
    status: "complete",
    basis: "cumulative",
    observations
  };
}

function historyEntries(history) {
  if (Array.isArray(history)) return history.map((entry, index) => isObject(entry) && Object.hasOwn(entry, "value") && Object.hasOwn(entry, "key") ? entry : { value: entry, key: `history-${String(index + 1).padStart(3, "0")}.json` });
  if (!isObject(history)) return []; const entries = []; for (const [sourceId, months] of Object.entries(history)) for (const [month, value] of Object.entries(requireObject(months, `history.${sourceId}`))) entries.push({ value, key: `audience/v1/history/${sourceId}/${month}.json` }); return entries;
}

function reportsFromHistory(inputs) {
  const reports = []; const byIdentity = new Map();
  for (const entry of historyEntries(inputs.history)) {
    const value = requireObject(entry.value, `history ${entry.key}`);
    const sourceId = typeof value.source === "string" ? value.source : null;
    const month = typeof value.month === "string" ? value.month : null;
    if (!sourceId || !month || !ISO_MONTH.test(month)) throw new TypeError(`history ${entry.key} has invalid source/month`);
    const reportEntries = value.reports === undefined && sourceId === "youtube" && Array.isArray(value.observations)
      ? [["recordings", youtubeReport(value, entry)]]
      : Object.entries(requireObject(value.reports, `${entry.key}.reports`));
    if (!reportEntries.length) throw new TypeError(`${entry.key}.reports must not be empty`);
    for (const [kind, report] of reportEntries) {
      const normalized = normalizeReport(sourceId, month, kind, report, inputs.protectedInput, entry, value.scopeId);
      const key = `${normalized.scope.surfaceId}/${normalized.scope.kind}/${normalized.scope.id}/${normalized.sliceKey}`;
      const prior = byIdentity.get(key);
      if (prior && stable(prior) !== stable(normalized)) throw new Error(`Conflicting historical report for ${key}`);
      if (!prior) { byIdentity.set(key, normalized); reports.push(normalized); }
    }
  }
  return reports.sort((a, b) => `${a.scope.surfaceId}/${a.scope.kind}/${a.sliceKey}/${a.scope.id}`.localeCompare(`${b.scope.surfaceId}/${b.scope.kind}/${b.sliceKey}/${b.scope.id}`));
}

function selectionRows(selection) { if (!isObject(selection)) return []; const result = []; const add = (value, purpose) => { const ids = Array.isArray(value) ? value : value == null ? [] : [value]; for (const id of ids) if (typeof id === "string" && id.trim()) result.push({ observationId: id, purpose }); }; add(selection.builderArticleViews, "public-reach"); add(selection.contentPerformance, "content-performance"); add(selection.recordingViews, "public-reach"); add(selection.talkAttendance, "public-reach"); return result; }
function catalogRows(inputs) {
  const catalog = inputs.catalog ?? inputs.catalogue ?? inputs.catalogSnapshot ?? inputs.publicCatalogue;
  if (!isObject(catalog)) return [];
  const rows = [
    ...(Array.isArray(catalog.publications) ? catalog.publications : []),
    ...(Array.isArray(catalog.rows) ? catalog.rows : []),
    ...(Array.isArray(catalog.copies) ? catalog.copies : [])
  ];
  const byId = new Map(rows.filter((row) => isObject(row) && typeof (row.id ?? row.publicationId) === "string" && (row.id ?? row.publicationId).trim()).map((row) => [row.id ?? row.publicationId, { ...row, id: row.id ?? row.publicationId, sourceId: row.sourceId ?? row.source_id }]));
  const keys = Array.isArray(catalog.keys) ? catalog.keys : [];
  for (const key of keys) {
    const publicationId = key?.publicationId ?? key?.publication_id;
    const sourceId = key?.sourceId ?? key?.source_id;
    const keyValue = key?.keyValue ?? key?.key_value;
    if (!isObject(key) || typeof publicationId !== "string" || typeof sourceId !== "string" || typeof keyValue !== "string") continue;
    const row = byId.get(publicationId);
    if (!row) continue;
    row.aliases = [...new Set([...(Array.isArray(row.aliases) ? row.aliases : []), keyValue])];
  }
  return [...byId.values()];
}

function catalogIdentityValues(row) {
  return [row.providerId, row.url, row.path, row.canonicalUrl, row.canonicalPath,
    ...(Array.isArray(row.aliases) ? row.aliases : []), ...(Array.isArray(row.sourceAliases) ? row.sourceAliases : []),
    ...(Array.isArray(row.identityAliases) ? row.identityAliases : []), ...(Array.isArray(row.paths) ? row.paths : [])]
    .filter((value) => typeof value === "string" && value.trim());
}

function publicationPathsForCatalog(inputs) {
  const rows = catalogRows(inputs);
  const candidates = new Map();
  for (const row of rows) {
    if (typeof row.sourceId !== "string" || typeof row.id !== "string") continue;
    const paths = Array.isArray(row.publicationPaths) && row.publicationPaths.length > 0
      ? row.publicationPaths
      : (Array.isArray(row.paths) ? row.paths : []);
    for (const item of paths) {
      const path = typeof item === "string" ? item : item?.path;
      if (typeof path !== "string" || !path.startsWith("/")) continue;
      const surfaceId = typeof item === "object" && typeof item.surfaceId === "string" ? item.surfaceId : row.sourceId;
      const during = isObject(item?.validDuring) ? item.validDuring : isObject(item) ? item : {};
      const validStart = during.validStart ?? during.start ?? null;
      const validEnd = during.validEnd ?? during.end ?? null;
      if ((validStart !== null && !isDate(validStart)) || (validEnd !== null && !isDate(validEnd)) || validStart && validEnd && validEnd <= validStart) throw new TypeError(`catalog path interval is invalid for ${row.id}`);
      const key = `${surfaceId}\u0000${path}`;
      const entries = candidates.get(key) ?? new Map(); const intervals = entries.get(row.id) ?? [];
      intervals.push({ validStart, validEnd, ...(isObject(item) && isObject(item.provenance) ? { provenance: clone(item.provenance) } : {}), ...(isObject(item) && Number.isSafeInteger(item.revision) ? { revision: item.revision } : {}) });
      entries.set(row.id, intervals); candidates.set(key, entries);
    }
  }
  const result = [];
  for (const [key, entries] of candidates) {
    const [surfaceId, path] = key.split("\u0000");
    const byInterval = new Map();
    for (const [publicationId, intervals] of entries) for (const interval of intervals) {
      const intervalKey = `${interval.validStart ?? ""}\u0000${interval.validEnd ?? ""}`;
      const ids = byInterval.get(intervalKey) ?? new Set(); ids.add(publicationId); byInterval.set(intervalKey, ids);
    }
    for (const [intervalKey, ids] of byInterval) {
      const [validStart, validEnd] = intervalKey.split("\u0000");
      const owner = ids.size === 1 ? [...ids][0] : null;
      const ownerInterval = owner ? entries.get(owner)?.find((interval) => (interval.validStart ?? null) === (validStart || null) && (interval.validEnd ?? null) === (validEnd || null)) : null;
      result.push({ surfaceId, path, validStart: validStart || null, validEnd: validEnd || null, publicationId: owner,
        ...(ownerInterval?.provenance ? { provenance: clone(ownerInterval.provenance) } : {}),
        ...(ownerInterval?.revision !== undefined ? { revision: ownerInterval.revision } : {}) });
    }
  }
  const unique = new Map(result.map((row) => [`${row.surfaceId}\u0000${row.path}\u0000${row.validStart ?? ""}\u0000${row.validEnd ?? ""}`, row]));
  return [...unique.values()].sort((left, right) => `${left.surfaceId}\u0000${left.path}\u0000${left.validStart ?? "\uffff"}`.localeCompare(`${right.surfaceId}\u0000${right.path}\u0000${right.validStart ?? "\uffff"}`));
}

function publicationPathCoverage(inputs, paths) {
  const routes = new Map();
  for (const row of catalogRows(inputs)) {
    if (typeof row.sourceId !== "string" || typeof row.id !== "string") continue;
    for (const item of Array.isArray(row.paths) ? row.paths : []) {
      const path = typeof item === "string" ? item : item?.path;
      if (typeof path !== "string" || !path.startsWith("/")) continue;
      const key = `${row.sourceId}\u0000${path}`; const ids = routes.get(key) ?? new Set(); ids.add(row.id); routes.set(key, ids);
    }
  }
  const imported = new Set(paths.map((row) => `${row.surfaceId}\u0000${row.path}`));
  return { candidateRoutes: routes.size, importedRoutes: imported.size, ambiguousRoutes: [...routes.values()].filter((ids) => ids.size > 1).length, importedPaths: paths.length, unresolvedPaths: paths.filter((row) => row.publicationId === null).length, unknownValidity: paths.filter((row) => row.validStart === null && row.validEnd === null).length };
}

function resolveContentPublication(observation, rows, catalogConfigured) {
  const candidates = rows.filter((row) => row.sourceId === observation.sourceId && catalogIdentityValues(row).includes(observation.contentId));
  if (candidates.length > 1) throw new Error(`CONTENT_PUBLICATION_AMBIGUOUS:${observation.id}`);
  if (candidates.length === 1) return { ...clone(observation), publicationId: candidates[0].id,
    provenance: { ...(isObject(observation.provenance) ? observation.provenance : {}), contentId: observation.contentId, publicationId: candidates[0].id, subjectResolution: "catalog-identity" } };
  const catalogBound = new Set(["caylent", "builder-center", "simple-aws", "cloudy-things", "donde-aprendo-aws", "aws-for-engineers", "dev-community", "medium", "spainclouds", "hackernoon"]);
  if (catalogConfigured && catalogBound.has(observation.sourceId)) throw new Error(`CONTENT_PUBLICATION_UNRESOLVED:${observation.sourceId}:${observation.contentId}`);
  return { ...clone(observation), provenance: { ...(isObject(observation.provenance) ? observation.provenance : {}), contentId: observation.contentId, subjectResolution: catalogConfigured ? "external-alias-unresolved" : "catalog-unavailable" } };
}

function normalizeOwnerObservation(observation, inputs) {
  if (observation.metric !== "content-performance") return sanitize(observation);
  const resolved = resolveContentPublication(sanitize(observation), catalogRows(inputs), isObject(inputs.catalog ?? inputs.catalogue ?? inputs.catalogSnapshot ?? inputs.publicCatalogue));
  const result = { ...resolved };
  if (typeof resolved.endDate === "string" && isDate(resolved.endDate)) {
    result.periodEnd = nextDay(resolved.endDate);
    result.provenance = { ...(result.provenance ?? {}), sourcePeriodEndInclusive: resolved.endDate, periodEndConvention: "exclusive" };
  }
  if (typeof resolved.startDate === "string" && isDate(resolved.startDate)) result.periodStart = resolved.startDate;
  return result;
}

function ownerCut(inputs) { const owner = isObject(inputs.ownerInputs) ? inputs.ownerInputs : {}; const observations = Array.isArray(owner.observations) ? owner.observations.map((item, index) => { const value = normalizeOwnerObservation(requireObject(item, `owner observation ${index}`), inputs); if (typeof value.id !== "string" || !value.id.trim()) throw new TypeError("owner observation IDs must be stable"); return value; }) : []; const ids = new Set(); for (const item of observations) { if (ids.has(item.id)) throw new Error(`duplicate owner observation ${item.id}`); ids.add(item.id); } const publicSelection = sanitize(isObject(owner.publicSelection) ? owner.publicSelection : {}); return { observations, publicSelection, selectionRows: selectionRows(publicSelection), effort: sanitize(Array.isArray(owner.effort) ? owner.effort : []) }; }
function captureMetadata(manifest) { if (!isObject(manifest)) return undefined; const result = {}; for (const key of ["capturedAtUTC", "finishedAtUTC", "dashboardAnonymousStatus"]) if (manifest[key] !== undefined) result[key] = manifest[key]; if (isObject(manifest.objects)) result.objects = Object.fromEntries(Object.entries(manifest.objects).map(([name, value]) => [name, Object.fromEntries(["key", "file", "sha256", "bytes", "ETag", "ContentLength"].filter((key) => value?.[key] !== undefined).map((key) => [key, value[key]]))])); if (Array.isArray(manifest.history)) result.history = manifest.history.map((value) => Object.fromEntries(["key", "file", "sha256", "bytes", "ETag", "ContentLength"].filter((key) => value?.[key] !== undefined).map((key) => [key, value[key]]))); return Object.keys(result).length ? result : undefined; }

const CURRENT_GROUP_SPECS = {
  articleViews: ["simple-aws", "article-views", "views", "ga4"],
  directoryViews: ["donde-aprendo-aws", "directory-views", "views", "ga4"],
  directoryOutboundClicks: ["donde-aprendo-aws", "directory-outbound-clicks", "clicks", "ga4"],
  articleSearchClicks: ["simple-aws", "article-search-clicks", "clicks", "search-console"],
  newsletterEmailOpens: ["simple-aws", "newsletter-email-opens", "opens", "beehiiv"],
  newsletterEmailVerifiedClicks: ["simple-aws", "newsletter-email-verified-clicks", "clicks", "beehiiv"]
};

function currentDateBounds(record) {
  const start = record.startDate ?? record.date;
  const endInclusive = record.endDate ?? record.date;
  if (!isDate(start) || !isDate(endInclusive)) throw new TypeError("current measurement record has invalid dates");
  return { start, end: nextDay(endInclusive) };
}

function currentObservation({ id, metric, value, unit, record, start, end, sourceId, family, period, facts }) {
  const endInclusive = record.endDate ?? record.date;
  const subjectKey = `${sourceId}|${record.scopeId ?? family}|${period}`;
  const provenance = { source: "current-state", sourceId, family, period, ...(record.scopeId ? { scopeId: record.scopeId } : {}),
    ...(Array.isArray(record.qualifications) ? { qualifications: clone(record.qualifications) } : {}),
    ...(isDate(endInclusive) ? { sourcePeriodEndInclusive: endInclusive, periodEndConvention: "exclusive" } : {}),
    ...(facts ? { facts: clone(facts) } : {}) };
  return { id, metric, subjectKey, value: value ?? null, unit, period, periodKey: period, periodStart: start, periodEnd: end, asOf: record.asOf ?? record.collectedAt ?? record.observedAt ?? null,
    observedAt: record.observedAt ?? record.collectedAt ?? record.asOf, basis: record.basis ?? "current", ...(Array.isArray(record.qualifications) ? { qualifications: clone(record.qualifications) } : {}), provenance, coverage: record.coverage ?? (record.qualifications?.length ? "partial" : "complete") };
}

function currentReport({ sourceId, provider, kind, scopeId, selector, period, record, observations = [], facts, capturedScopeId = null }) {
  const bounds = currentDateBounds(record);
  const status = record.status ?? record.coverage ?? ((record.qualifications?.length || facts?.complete === false) ? "partial" : "complete");
  const originalTimeZone = record.timeZone ?? selector?.timeZone ?? "UTC";
  const timeZone = canonicalZone(originalTimeZone);
  return { id: digest(["current-report", sourceId, kind, scopeId, period]), scope: { id: scopeId ?? digest({ sourceId, provider, kind, selector }), surfaceId: sourceId, provider, kind, definitionVersion: record.definitionVersion ?? 1, timeZone, ...(originalTimeZone !== timeZone ? { originalTimeZone } : {}), selector: selector ?? { source: sourceId, family: kind }, ...(capturedScopeId ? { identity: "captured", capturedScopeId } : {}) }, sliceKey: period, start: bounds.start, end: bounds.end, observedAt: record.collectedAt ?? record.observedAt ?? record.asOf, status, basis: record.basis ?? "current", ...(record.qualifications !== undefined ? { qualifications: clone(record.qualifications) } : {}), ...(facts ? { facts: clone(facts) } : {}), coverage: [{ start: bounds.start, end: bounds.end, status }], rows: [], observations };
}

function currentArticleReachFacts(facts, recordCount) {
  const paths = Array.isArray(facts?.paths) ? facts.paths.filter((path) => typeof path === "string").slice().sort() : [];
  return { recordCount, reportCount: isObject(facts?.reports) ? Object.keys(facts.reports).length : 0, pathCount: Array.isArray(facts?.paths) ? paths.length : null, ...(paths.length ? { pathsDigest: digest(paths) } : {}), ...(typeof facts?.indexConfirmed === "boolean" ? { indexConfirmed: facts.indexConfirmed } : {}) };
}

function activeCurrentSelector(sourceId, family, provider, protectedInput, record) {
  if (provider === "beehiiv") {
    const newsletter = protectedInput?.newsletter;
    if (isObject(newsletter)) return { publicationId: newsletter.publicationId, language: newsletter.language };
  }
  if (provider === "search-console" && isObject(protectedInput?.searchConsole)) {
    return Object.fromEntries(Object.entries(protectedInput.searchConsole).filter(([key]) => key !== "id").map(([key, value]) => [key, clone(value)]));
  }
  if (provider === "ga4") {
    if (sourceId === "simple-aws" && family === "articleViews" && isObject(protectedInput?.analytics)) return clone(protectedInput.analytics);
    if (sourceId === "donde-aprendo-aws" && ["directoryViews", "directoryOutboundClicks"].includes(family) && isObject(protectedInput?.directoryAnalytics)) return clone(protectedInput.directoryAnalytics);
    const history = protectedInput?.audienceHistory?.[sourceId]?.ga4;
    if (isObject(history)) return Object.fromEntries(Object.entries(history).filter(([key]) => key !== "backfillSince").map(([key, value]) => [key, clone(value)]));
  }
  return record?.publication ?? { source: sourceId, family };
}

function currentPublicationId(sourceId, contentId, rows) {
  const matches = rows.filter((row) => row.sourceId === sourceId && catalogIdentityValues(row).includes(contentId));
  if (matches.length > 1) throw new Error(`CONTENT_PUBLICATION_AMBIGUOUS:current:${sourceId}:${digest(contentId)}`);
  return matches[0]?.id ?? null;
}

function robotWindowBounds(asOf, window) {
  if (window === "total") return { start: null, end: asOf };
  const hours = { hours24: 24, days3: 72, days7: 168, days30: 720 }[window];
  if (!hours) return { start: null, end: asOf };
  return { start: new Date(Date.parse(asOf) - hours * 60 * 60 * 1000).toISOString(), end: asOf };
}

/** Convert collector current-state facts into typed snapshot reports. The
 * current group object remains diagnostic only; projections consume these
 * reports and their observations. */
export function normalizeCurrentMeasurementReports(current, protectedInput = {}, catalogInput = undefined) {
  if (current === null || current === undefined) return [];
  requireObject(current, "current state");
  const currentCatalogRows = catalogRows(catalogInput ?? {});
  const reports = [];
  for (const [family, spec] of Object.entries(CURRENT_GROUP_SPECS)) {
    const group = current.groups?.[family];
    if (!isObject(group) || !isObject(group.records)) continue;
    const [sourceId, kind, valueKey, provider] = spec;
    for (const [period, record] of Object.entries(group.records)) {
      if (!isObject(record)) continue;
      const { start, end } = currentDateBounds(record);
      const observation = currentObservation({ id: digest(["current", family, period, record.scopeId]), metric: kind, value: record[valueKey], unit: valueKey, record, start, end, sourceId, family, period });
      reports.push(currentReport({ sourceId, provider, kind, scopeId: record.scopeId, selector: activeCurrentSelector(sourceId, family, provider, protectedInput, record), period, record, observations: [observation] }));
    }
  }
  for (const [family, kind, valueKey, provider, sourceId] of [
    ["newsletter", "newsletter-subscribers", "subscribers", "beehiiv", "simple-aws"],
    ["newsletterEmailsSent", "newsletter-emails-sent", "sent", "beehiiv", "simple-aws"]
  ]) {
    const record = current.groups?.[family];
    if (!isObject(record) || !isDate((record.collectedAt ?? "").slice(0, 10))) continue;
    const day = record.collectedAt.slice(0, 10); const snapshot = { ...record, startDate: day, endDate: day, observedAt: record.collectedAt };
    reports.push(currentReport({ sourceId, provider, kind, scopeId: record.scopeId, selector: activeCurrentSelector(sourceId, family, provider, protectedInput, snapshot), period: "current", record: snapshot,
      observations: [currentObservation({ id: digest(["current", family, record.scopeId, day]), metric: kind, value: record[valueKey], unit: valueKey, record: snapshot, start: day, end: nextDay(day), sourceId, family, period: "current" })] }));
  }
  for (const [family, group] of Object.entries(current.groups ?? {})) {
    if (!["articles", "talks", "books"].includes(family) || !isObject(group?.counts)) continue;
    const sourceId = "website-inventory"; const day = (group.collectedAt ?? "").slice(0, 10); if (!isDate(day)) continue;
    const metric = `${family}-count`; const observations = ["en", "es", "all"].filter((language) => Number.isSafeInteger(group.counts[language])).map((language) => ({ id: digest(["current", family, group.scopeId, language]), metric, subjectKey: `${sourceId}|${group.scopeId}|${language}`, ...(language === "all" ? { language: null } : { language }), value: group.counts[language], unit: "items", period: "current", periodKey: "current", periodStart: day, periodEnd: nextDay(day), asOf: group.collectedAt, observedAt: group.collectedAt, basis: "current", provenance: { source: "current-state", family, language, scopeId: group.scopeId }, coverage: "complete" }));
    reports.push(currentReport({ sourceId, provider: "catalog", kind: metric, scopeId: group.scopeId, selector: { family }, period: "current", record: { ...group, startDate: day, endDate: day, observedAt: group.collectedAt }, observations }));
  }
  for (const [sourceName, facts] of Object.entries(current.articleReachFacts ?? {})) {
    if (!isObject(facts) || (!Array.isArray(facts.records) && !isObject(facts.reports)) || !isInstant(facts.observedAt)) continue;
    const sourceId = sourceName === "cloudy" ? "cloudy-things" : sourceName === "donde" ? "donde-aprendo-aws" : sourceName === "awsForEngineers" ? "aws-for-engineers" : sourceName;
    const records = Array.isArray(facts.records) ? facts.records : [];
    const day = facts.observedAt.slice(0, 10); const observations = records.filter((row) => isObject(row) && typeof row.url === "string").map((row) => { const publicationId = currentPublicationId(sourceId, row.url, currentCatalogRows); const factsSummary = currentArticleReachFacts(facts, records.length); return { id: digest(["current", sourceName, facts.scopeId, row.url]), metric: "article-views", ...(publicationId ? { publicationId } : {}), subjectKey: publicationId ?? row.url, contentId: row.url, value: row.views, unit: "views", period: "current", periodKey: "current", periodStart: day, periodEnd: nextDay(day), asOf: facts.observedAt, observedAt: facts.observedAt, basis: "current", provenance: { source: "current-state", family: "articleReachFacts", sourceId, scopeId: facts.scopeId, contentId: row.url, period: "current", ...(publicationId ? { publicationId } : {}), facts: factsSummary }, coverage: facts.complete === true ? "complete" : "partial" }; });
    const reachFacts = currentArticleReachFacts(facts, observations.length);
    if (observations.length) reports.push(currentReport({ sourceId, provider: "collector", kind: "article-reach", scopeId: facts.scopeId, capturedScopeId: facts.scopeId, selector: { source: sourceId }, period: "current", record: { ...facts, startDate: day, endDate: day, observedAt: facts.observedAt }, facts: reachFacts, observations }));
    for (const [period, record] of Object.entries(facts.reports ?? {})) if (isObject(record)) { const value = record.views; if (value === undefined) continue; const { start, end } = currentDateBounds(record); reports.push(currentReport({ sourceId, provider: "ga4", kind: "article-reach", scopeId: record.scopeId, capturedScopeId: record.scopeId, selector: record.publication, period, record, facts: reachFacts, observations: [currentObservation({ id: digest(["current", sourceName, period, record.scopeId]), metric: "article-views", value, unit: "views", record, start, end, sourceId, family: "articleReachFacts", period, facts: reachFacts })] })); }
  }
  const audienceCurrent = current.audienceCurrent ?? {};
  const inventory = audienceCurrent["donde-aprendo-aws"]?.inventory;
  if (isObject(inventory) && isInstant(inventory.observedAt)) {
    const day = inventory.observedAt.slice(0, 10); const record = { ...inventory, startDate: day, endDate: day, observedAt: inventory.observedAt };
    reports.push(currentReport({ sourceId: "donde-aprendo-aws", provider: "accounts", kind: "verified-signups-current", scopeId: digest(["current", "donde-aprendo-aws", "verified-signups"]), selector: { source: "donde-aprendo-aws", metric: "verified-signups" }, period: "current", record, observations: [currentObservation({ id: digest(["current", "donde-aprendo-aws", "verified-signups", day]), metric: "verified-signups", value: inventory.verifiedCount, unit: "signups", record, start: day, end: nextDay(day), sourceId: "donde-aprendo-aws", family: "audienceCurrent", period: "current" })] }));
  }
  const robot = audienceCurrent["robot-runner"]?.product;
  if (isObject(robot) && isInstant(robot.asOf) && isInstant(robot.generatedAt)) {
    const day = robot.asOf.slice(0, 10); const scopeId = digest(["current", "robot-runner", robot.asOf]); const observations = [{ metric: "robot-registered-users", value: robot.registeredUsers, unit: "users", window: "total" }, ...["newUsers", "activeUsers", "bedrockCostUsd"].flatMap((family) => Object.entries(robot[family] ?? {}).map(([window, value]) => ({ metric: `robot-${family}`, value, unit: family === "bedrockCostUsd" ? "USD" : "users", window })))].map((item) => { const window = item.window ?? "total"; const windowBounds = robotWindowBounds(robot.asOf, window); return { id: digest(["current", "robot-runner", item.metric, window, robot.asOf]), metric: item.metric, subjectKey: `${windowBounds.start ?? ""}|${window}`, value: item.value, unit: item.unit, window, period: window, periodKey: window, periodStart: day, periodEnd: nextDay(day), asOf: robot.asOf, observedAt: robot.generatedAt, basis: "current", provenance: { source: "current-state", family: "robot-product", scopeId, period: window, window, windowStart: windowBounds.start, windowEnd: windowBounds.end, generatedAt: robot.generatedAt }, coverage: "complete" }; });
    reports.push(currentReport({ sourceId: "robot-runner", provider: "robot-api", kind: "robot-product", scopeId, selector: { source: "robot-runner", report: "product" }, period: "current", record: { ...robot, startDate: day, endDate: day, observedAt: robot.generatedAt }, observations }));
  }
  return reports;
}

export function normalizeMeasurementCut(input) {
  requireObject(input, "measurement inputs"); const protectedInput = input.protectedInput ?? input.input ?? {}; const owner = ownerCut({ ...input, ownerInputs: input.ownerInputs ?? input.owner }); const reports = reportsFromHistory({ ...input, protectedInput }); const current = input.current ?? input.state ?? null; const currentReports = normalizeCurrentMeasurementReports(current, protectedInput, input); const publicWitness = input.publicSnapshot ?? input.public ?? null; const publicationPaths = publicationPathsForCatalog(input);
  if (current !== null && current !== undefined && !isObject(current)) throw new TypeError("current state must be an object or null"); if (publicWitness !== null && publicWitness !== undefined && !isObject(publicWitness)) throw new TypeError("public snapshot must be an object or null");
  const reportsByFamily = Object.fromEntries([...reports.reduce((counts, report) => { const key = `${report.scope.surfaceId}/${report.scope.kind}`; counts.set(key, (counts.get(key) ?? 0) + 1); return counts; }, new Map())].sort(([a], [b]) => a.localeCompare(b)));
  const currentReportsByFamily = Object.fromEntries([...currentReports.reduce((counts, report) => { const key = `${report.scope.surfaceId}/${report.scope.kind}`; counts.set(key, (counts.get(key) ?? 0) + 1); return counts; }, new Map())].sort(([a], [b]) => a.localeCompare(b)));
  const catalogRevision = [input.catalog?.revision, input.catalog?.configRevision, input.catalog?.dataRevision].find((value) => typeof value === "string") ?? null; const publicationPathCoverageValue = publicationPathCoverage(input, publicationPaths);
  const result = { schemaVersion: 1, catalogRevision, reports, currentReports, observations: owner.observations, publicSelection: owner.publicSelection, selectionRows: owner.selectionRows, effort: owner.effort, publicationPaths, publicationPathCoverage: publicationPathCoverageValue, current: isObject(current) ? sanitize(current) : null, publicWitness: isObject(publicWitness) ? sanitize(publicWitness) : null, coverage: { reports: reports.length, rows: reports.reduce((sum, report) => sum + report.rows.length, 0), currentReports: currentReports.length, currentObservations: currentReports.reduce((sum, report) => sum + report.observations.length, 0), observations: owner.observations.length, selected: owner.selectionRows.length, publicationPaths: publicationPaths.length, currentFamilies: Object.keys(current?.groups ?? {}).sort(), publicFamilies: Object.keys(publicWitness?.groups ?? {}).sort(), reportsByFamily, currentReportsByFamily } };
  result.historicalReports = reports;
  result.reports = [...reports, ...currentReports];
  result.coverage.reports = result.reports.length;
  const capture = captureMetadata(input.captureManifest); if (capture) result.capture = capture; assertSafe(result); return result;
}

function canonical(value) { if (Array.isArray(value)) return value.map(canonical).sort((a, b) => stable(a).localeCompare(stable(b))); if (!value || typeof value !== "object") return value; return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, child]) => [key, canonical(child)])); }
function reportKey(report) { return `${report.scope?.surfaceId}/${report.scope?.kind}/${report.scope?.id}/${report.sliceKey}`; }
export function reconcileMeasurementCut(expected, observed) {
  requireObject(expected, "expected measurement cut");
  requireObject(observed, "observed measurement cut");
  const differences = [];
  const compare = (path, left, right) => {
    if (stable(left) !== stable(right)) differences.push({ path, expected: left, observed: right });
  };
  function compareRows(path, left, right, identity, compareItem = compare) {
    function index(rows, side) {
      const entries = new Map();
      for (const row of rows ?? []) {
        const key = identity(row);
        if (entries.has(key)) differences.push({ path: path + "." + key, reason: "duplicate-" + side });
        entries.set(key, row);
      }
      return entries;
    }
    const a = index(left, "expected");
    const b = index(right, "observed");
    for (const key of new Set([...a.keys(), ...b.keys()])) {
      const comparePair = a.has(key) && b.has(key) ? compareItem : compare;
      comparePair(path + "." + key, a.get(key), b.get(key));
    }
  }
  const fields = (left, right) => new Set([...Object.keys(left), ...Object.keys(right)]);
  compareRows("reports", expected.reports, observed.reports, reportKey, (path, left, right) => {
    for (const field of fields(left, right)) {
      if (field === "rows") {
        compareRows(path + ".rows", left.rows, right.rows, row => rowIdentity(row, left.scope.kind));
      } else {
        compare(path + "." + field, left[field], right[field]);
      }
    }
  });
  compareRows("observations", expected.observations, observed.observations, item => item.id);
  for (const field of fields(expected, observed)) {
    // These lists duplicate reports. Capture timestamps belong to the final-cut manifest.
    if (["reports", "observations", "currentReports", "historicalReports", "capture"].includes(field)) continue;
    compare(field, canonical(expected[field]), canonical(observed[field]));
  }
  return { ok: differences.length === 0, differences };
}

function ownerReportFor(observation) {
  const observedAt = observation.observedAt;
  const day = typeof observation.startDate === "string" && isDate(observation.startDate) ? observation.startDate : observedAt?.slice(0, 10);
  if (!day || !isDate(day)) throw new TypeError(`owner observation ${observation.id} has no report date`);
  const scopeId = typeof observation.scopeId === "string" ? observation.scopeId : digest({ source: observation.sourceId ?? "owner", metric: observation.metric });
  const originalTimeZone = observation.timeZone ?? "UTC";
  const timeZone = canonicalZone(originalTimeZone);
  const report = { scope: { id: scopeId, surfaceId: observation.sourceId ?? "owner", provider: "owner", kind: "observation", definitionVersion: 1, timeZone, ...(originalTimeZone !== timeZone ? { originalTimeZone } : {}), selector: { source: observation.sourceId ?? "owner", metric: observation.metric } }, sliceKey: `owner/${observation.id}`, start: day, end: nextDay(day), observedAt, status: "complete", coverage: [{ start: day, end: nextDay(day), status: observation.coverage ?? "complete" }], rows: [] };
  const entries = [];
  if (observation.metric === "builder-article-views" && isObject(observation.views)) {
    for (const language of ["en", "es"]) if (observation.views[language] !== undefined) entries.push({ id: `${observation.id}:${language}`, metric: observation.metric, language, value: observation.views[language], unit: "views", periodStart: observation.startDate, periodEnd: null, asOf: observedAt, observedAt, basis: "snapshot", provenance: { source: "owner", observationId: observation.id, scopeId: observation.scopeId }, coverage: "complete" });
  } else if (observation.metric === "talk-attendance") entries.push({ id: observation.id, metric: observation.metric, subjectKey: `delivery:${[...(observation.deliveryIds ?? [])].sort().join(",")}`, value: observation.count, unit: "attendees", periodStart: null, periodEnd: null, asOf: null, observedAt, basis: "snapshot", deliveryIds: observation.deliveryIds, provenance: { source: observation.source, evidence: observation.evidence }, coverage: observation.coverage });
  else if (observation.metric === "recording-views") entries.push({ id: observation.id, metric: observation.metric, subjectKey: `recording:${observation.videoId}`, recordingId: observation.videoId, value: observation.views, unit: "views", periodStart: null, periodEnd: null, asOf: null, observedAt, basis: "snapshot", provenance: { source: observation.source, evidence: observation.evidence }, coverage: "complete" });
  else { const entry = { ...clone(observation), subjectKey: observation.subjectKey ?? `${observation.publicationId ?? observation.contentId ?? observation.id}|${observation.measure ?? observation.metric}`, value: observation.value, unit: observation.measure ?? observation.unit ?? "count", basis: observation.basis ?? "snapshot", asOf: observation.asOf ?? null, periodStart: observation.periodStart ?? observation.startDate ?? null, periodEnd: observation.periodEnd ?? (isDate(observation.endDate) ? nextDay(observation.endDate) : observation.endDate ?? null) }; if (observation.metric === "content-performance") entry.provenance = { ...(isObject(observation.provenance) ? observation.provenance : {}), ...(typeof observation.source === "string" ? { source: observation.source } : {}), ...(typeof observation.evidence === "string" ? { evidence: observation.evidence } : {}), ...(typeof observation.measure === "string" ? { measure: observation.measure } : {}), ...(typeof observation.timeZone === "string" ? { timeZone: observation.timeZone } : {}) }; entries.push(entry); }
  report.observations = entries;
  return { report, observationIds: entries.map((entry) => entry.id) };
}

/* Build bounded import commands without silently dropping unsupported family
 * kinds. The caller can inspect unsupportedKinds before executing a batch. */
export function buildMeasurementImportPlan(cut, { expectedConfigRevision, batchSize = 100, operationPrefix = "audience-cut" } = {}) {
  requireObject(cut, "measurement cut"); if (!Array.isArray(cut.reports)) throw new TypeError("measurement cut reports must be an array"); if (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > 100) throw new TypeError("batchSize must be 1..100");
  const supportedKinds = new Set(["sessions", "traffic", "inbound", "outbound", "email", "verified-signups", "signups", "postStats", "emailActivity", "subscriptionSignups", "subscriptionStock", "counterSnapshot", "recordings", "observation", "article-reach", "article-search-clicks", "article-views", "articles-count", "books-count", "directory-outbound-clicks", "directory-views", "newsletter-email-opens", "newsletter-email-verified-clicks", "newsletter-emails-sent", "newsletter-subscribers", "robot-product", "talks-count", "verified-signups-current"]); const currentReports = (Array.isArray(cut.currentReports) ? cut.currentReports : []).map(clone); const currentKeys = new Set(currentReports.map(reportKey)); const historicalReports = (Array.isArray(cut.historicalReports) ? cut.historicalReports : cut.reports.filter((report) => !currentKeys.has(reportKey(report)))).map(clone); const reports = [...historicalReports, ...currentReports]; const ownerReports = []; const selectionRows = []; const selectedKeys = new Set();
  for (const observation of cut.observations ?? []) { const item = ownerReportFor(observation); ownerReports.push(item.report); for (const selected of (cut.selectionRows ?? []).filter((row) => row.observationId === observation.id)) for (const id of item.observationIds) { const key = `${selected.purpose}/${id}`; if (!selectedKeys.has(key)) { selectedKeys.add(key); selectionRows.push({ observationId: id, purpose: selected.purpose }); } } }
  supportedKinds.add("visitors");
  const allReports = [...reports, ...ownerReports]; const unsupportedKinds = [...new Set(allReports.filter((report) => !supportedKinds.has(report.scope?.kind)).map((report) => report.scope?.kind))].sort(); const batches = [];
  const addReportBatches = (items, label) => { for (let index = 0; index < items.length; index += batchSize) batches.push({ action: "import", operationId: `${operationPrefix}-${label}-${String(Math.floor(index / batchSize) + 1).padStart(4, "0")}`, ...(expectedConfigRevision === undefined ? {} : { expectedConfigRevision }), reports: items.slice(index, index + batchSize) }); };
  addReportBatches(historicalReports, "history"); addReportBatches(currentReports, "current");
  const publicationPaths = Array.isArray(cut.publicationPaths) ? cut.publicationPaths.map(clone) : [];
  const ownerBatch = { action: "import", operationId: `${operationPrefix}-owner-0001`, ...(expectedConfigRevision === undefined ? {} : { expectedConfigRevision }), reports: ownerReports, selections: selectionRows, ...(publicationPaths.length ? { publicationPaths } : {}) };
  batches.push(ownerBatch);
  return { batches, ownerBatch, publicationPaths, unsupportedKinds, reportCount: allReports.length, historicalReportCount: historicalReports.length, currentReportCount: currentReports.length, ownerReportCount: ownerReports.length, selectionRows };
}

function readJson(path, label, metadata = undefined) { try { const raw = readFileSync(path, "utf8"); if (metadata?.sha256) { const actual = createHash("sha256").update(raw, "utf8").digest("hex"); if (actual !== metadata.sha256) throw new Error(`${label} SHA-256 does not match the capture manifest`); } return JSON.parse(raw); } catch (error) { throw new Error(`Unable to read ${label} at ${path}`, { cause: error }); } }
function safePath(directory, file, label) { const base = resolve(directory); const path = resolve(directory, file); const rel = relative(base, path); if (!rel || rel.startsWith("..") || isAbsolute(rel)) throw new Error(`${label} escapes capture directory`); return path; }
export function loadCaptureBundle(manifestPath, captureDirectory) { const manifest = readJson(manifestPath, "capture manifest"); requireObject(manifest, "capture manifest"); const directory = captureDirectory ?? resolve(manifestPath, ".."); const objects = requireObject(manifest.objects, "capture manifest.objects"); const readObject = (name, fallback) => { const entry = objects[name] ?? {}; const file = entry.file ?? fallback; return { value: readJson(safePath(directory, file, name), name, entry), metadata: entry }; }; const input = readObject("input", "input.json"); const owner = readObject("owner", "owner.json"); const state = readObject("state", "state.json"); const publicSnapshot = readObject("public", "public.json"); if (!Array.isArray(manifest.history)) throw new TypeError("capture manifest.history must be an array"); const history = manifest.history.map((entry, index) => { requireObject(entry, `manifest.history[${index}]`); if (typeof entry.file !== "string") throw new TypeError("history manifest entry requires file"); return { value: readJson(safePath(directory, entry.file, `history ${entry.file}`), `history ${entry.file}`, entry), key: entry.key ?? entry.file, metadata: entry }; }); return { protectedInput: input.value, ownerInputs: owner.value, current: state.value, publicSnapshot: publicSnapshot.value, history, captureManifest: manifest }; }

function arg(argv, name) { const i = argv.indexOf(name); if (i < 0) return undefined; if (!argv[i + 1]) throw new Error(`${name} requires a value`); return argv[i + 1]; }
function cli(argv) { const manifest = arg(argv, "--manifest"); const output = arg(argv, "--output"); const planOutput = arg(argv, "--plan-output"); const reconcile = arg(argv, "--reconcile"); if (reconcile) { const observed = arg(argv, "--observed"); if (!observed) throw new Error("--reconcile requires --observed"); const result = reconcileMeasurementCut(readJson(resolve(process.cwd(), reconcile), "expected cut"), readJson(resolve(process.cwd(), observed), "observed cut")); process.stdout.write(`${JSON.stringify(result, null, 2)}\n`); if (!result.ok) process.exitCode = 2; return; } if (!manifest) throw new Error("--manifest is required"); const captureDir = arg(argv, "--capture-dir"); const catalogPath = arg(argv, "--catalog"); const batchSizeValue = arg(argv, "--batch-size"); const batchSize = batchSizeValue === undefined ? 100 : Number(batchSizeValue); const expectedConfigRevision = arg(argv, "--expected-config-revision"); const operationPrefix = arg(argv, "--operation-prefix") ?? "audience-cut"; const bundle = loadCaptureBundle(resolve(process.cwd(), manifest), captureDir ? resolve(process.cwd(), captureDir) : undefined); if (catalogPath) bundle.catalog = readJson(resolve(process.cwd(), catalogPath), "catalog artifact"); const cut = normalizeMeasurementCut(bundle); const plan = buildMeasurementImportPlan(cut, { batchSize, operationPrefix, ...(expectedConfigRevision === undefined ? {} : { expectedConfigRevision }) }); const serialized = `${JSON.stringify(cut, null, 2)}\n`; if (output) writeFileSync(resolve(process.cwd(), output), serialized, { mode: 0o600 }); else process.stdout.write(serialized); if (planOutput) writeFileSync(resolve(process.cwd(), planOutput), `${JSON.stringify(plan, null, 2)}\n`, { mode: 0o600 }); process.stderr.write(`${JSON.stringify({ ...cut.coverage, outputSha256: digest(cut), reportCount: plan.reportCount, historicalReportCount: plan.historicalReportCount, currentReportCount: plan.currentReportCount, ownerReportCount: plan.ownerReportCount, selectionRows: plan.selectionRows.length, publicationPaths: plan.publicationPaths.length, batches: plan.batches.length, unsupportedKinds: plan.unsupportedKinds })}\n`); }
if (process.argv[1] === fileURLToPath(import.meta.url)) { try { cli(process.argv.slice(2)); } catch (error) { process.stderr.write(`${error?.message ?? error}\n`); process.exitCode = 1; } }
