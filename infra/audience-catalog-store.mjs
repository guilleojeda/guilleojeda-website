import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { pathStateConflict, pendingPathCorrection, routeOwnerAfterClaims } from "./audience-publication-path-identity.mjs";
import { validCatalogDate, validateCatalogReferences } from "./audience-catalog-validation.mjs";
import { nativePathLookup } from "./audience-path-lookup.mjs";
import publicCatalog from "./audience-catalog-public.cjs";
import { withOperationWrite } from "./audience-operation-retry.mjs";
import { splitAudienceSql } from "./audience-sql-script.mjs";

const ns = "audience_catalog";
const referenceKinds = ["talks", "deliveries", "recordings", "books", "courses", "activities", "assumptions", "effort"];
const maxRows = 10000;
const readPageSize = 80;

function fail(code, message, details) {
  const e = new Error(message);
  e.code = code;
  if (details !== undefined) e.details = details;
  return e;
}

function stable(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stable(value[key])}`).join(",")}}`;
}

function digest(value) {
  return createHash("sha256").update(stable(value)).digest("hex");
}

function awsValue(item) {
  if (item === null || item === undefined) return { isNull: true };
  if (typeof item === "boolean") return { booleanValue: item };
  if (typeof item === "number" && Number.isInteger(item)) return { longValue: item };
  if (typeof item === "number") return { doubleValue: item };
  return { stringValue: String(item) };
}

function param(name, item) { return { name, value: awsValue(item) }; }
function jsonParam(name, item) { return param(name, JSON.stringify(item ?? null)); }

function cell(item) {
  if (!item || item.isNull) return null;
  if (item.stringValue !== undefined) return item.stringValue;
  if (item.longValue !== undefined) return Number(item.longValue);
  if (item.doubleValue !== undefined) return Number(item.doubleValue);
  if (item.booleanValue !== undefined) return item.booleanValue;
  return item.blobValue ?? null;
}

function resultRows(result) {
  return (result?.records ?? []).map((record) => record.map(cell));
}

function parseJson(item, fallback = null) {
  if (item === null || item === undefined) return fallback;
  if (typeof item === "object") return item;
  try { return JSON.parse(item); } catch { return fallback; }
}

function dateNow(now) {
  const value = typeof now === "function" ? now() : new Date();
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) throw fail("invalid_now", "now() must return a valid Date");
  return date;
}

function normalizeUrl(input) {
  if (input === null || input === undefined) return null;
  if (typeof input !== "string" || !input || Buffer.byteLength(input) > 1200) throw fail("invalid_url", "Invalid article URL");
  try {
    const url = new URL(input);
    if (url.protocol !== "https:" || url.username || url.password) throw new Error("Invalid destination");
    url.hash = "";
    return url.toString();
  } catch { throw fail("invalid_url", "Article URLs require HTTPS without user information"); }
}

function normalizePath(input) {
  if (input === null || input === undefined) return null;
  try { return nativePathLookup(input, { maxBytes: 1300 }); }
  catch { throw fail("invalid_path", "Invalid article path"); }
}

function checkedLanguage(input) {
  if (input === null || input === undefined || input === "") return null;
  if (input !== "en" && input !== "es") throw fail("invalid_language", `Unsupported language: ${input}`);
  return input;
}

function sourceValue(source) {
  if (!source || typeof source !== "object" || typeof source.id !== "string" || !source.id.trim()) {
    throw fail("invalid_source", "Source id is required");
  }
  if (!['automatic', 'manual'].includes(source.acquisition)) throw fail("invalid_source", `Invalid acquisition: ${source.id}`);
  const selector = source.selector ?? {};
  if (!selector || typeof selector !== "object" || Array.isArray(selector) ||
      Buffer.byteLength(JSON.stringify(selector)) > 4500) throw fail("invalid_source", "Invalid selector");
  return { id: source.id, acquisition: source.acquisition, language: checkedLanguage(source.language), selector };
}

function sourceFingerprint(source) {
  return digest({ acquisition: source.acquisition, language: source.language, selector: source.selector });
}

function checkedTitle(title) {
  try {
    if (typeof title !== "string" || Buffer.byteLength(title) > 1500) throw new Error();
    publicCatalog.normalizeCatalogTitle(title);
    return title;
  } catch { throw fail("invalid_publication", "A bounded nonempty title is required"); }
}

function publicationValue(item, current = {}) {
  if (!item || typeof item !== "object") throw fail("invalid_publication", "Publication must be an object");
  if (typeof item.sourceId !== "string" || !item.sourceId) throw fail("invalid_publication", "sourceId is required");
  const title = checkedTitle(item.title);
  const channel = item.channel ?? (item.emailOnly === true ? "email" : current.channel ?? "web");
  if (!['web', 'email', 'both'].includes(channel)) throw fail("invalid_channel", `Invalid channel: ${channel}`);
  const policy = item.policy ?? current.policy ?? (item.sourceId === "simple-aws" ? "automatic" : "include");
  if (!['include', 'exclude', 'automatic'].includes(policy)) throw fail("invalid_policy", `Invalid policy: ${policy}`);
  const presence = item.presence ?? current.presence ?? "present";
  if (!['present', 'absent'].includes(presence)) throw fail("invalid_presence", `Invalid presence: ${presence}`);
  const providerId = item.providerId ?? current.providerId ?? null;
  if (providerId !== null && (typeof providerId !== "string" || !providerId.trim() || Buffer.byteLength(providerId) > 1200)) {
    throw fail("invalid_provider_id", "providerId must be bounded text or null");
  }
  const language = item.language === undefined ? checkedLanguage(current.language) : checkedLanguage(item.language);
  const publishedAt = item.publishedAt === undefined ? (current.publishedAt ?? null) : item.publishedAt;
  if (!validCatalogDate(publishedAt)) throw fail("invalid_date", "publishedAt must be an ISO date or timestamp");
  const url = normalizeUrl(item.url === undefined ? current.url : item.url);
  const aliases = [...new Set((Array.isArray(item.aliases) ? item.aliases : (current.aliases ?? []))
    .map(normalizeUrl).filter(Boolean))];
  if (!providerId && !url) throw fail("identity_required", "A stable provider key or URL is required");
  const policyReason = item.policyReason ?? current.policyReason ?? null;
  if (policyReason !== null && (typeof policyReason !== "string" || Buffer.byteLength(policyReason) > 1500)) {
    throw fail("invalid_policy", "Editorial reason must be bounded text or null");
  }
  return { id: item.id ?? current.id ?? null, sourceId: item.sourceId, providerId,
    title, language, publishedAt, url, channel, presence, policy,
    policyReason, aliases,
    path: normalizePath(item.path === undefined ? url : item.path) };
}

function keyEntries(item) {
  const entries = [];
  if (item.providerId) entries.push({ kind: "provider", value: item.providerId, current: true });
  if (item.url) entries.push({ kind: "url", value: item.url, current: true });
  const path = normalizePath(item.path ?? item.url);
  if (path) entries.push({ kind: "path", value: path, current: true });
  for (const alias of item.aliases ?? []) {
    entries.push({ kind: "url", value: alias, current: false });
    const aliasPath = normalizePath(alias);
    if (aliasPath) entries.push({ kind: "path", value: aliasPath, current: false });
  }
  const seen = new Set();
  return entries.filter((entry) => {
    const key = `${entry.kind}\u0000${entry.value}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function pathDate(value, label) {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) throw fail("invalid_publication_path", `${label} must be YYYY-MM-DD`);
  const date = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) throw fail("invalid_publication_path", `${label} is not a calendar date`);
  return value;
}

const credentialQueryKey = /^(?:api[-_ ]?key|access[-_ ]?token|token|secret|password|credential|private[-_ ]?key)$/iu;
const credentialAssignment = /(?:^|[\s{[;,?&])(?:api[-_ ]?key|access[-_ ]?token|token|secret|password|credential|private[-_ ]?key)\s*[:=]\s*["']?[^\s"',;}]+/iu;
const accessTokenValue = /\b(?:AKIA|ASIA|AIDA|AROA|AGPA|ANPA|ANVA)[0-9A-Z]{16}\b|\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{20,}|sk-(?:proj|live|test)-[A-Za-z0-9_-]{20,}|hf_[A-Za-z0-9_-]{20,})\b|\bBearer\s+[A-Za-z0-9._~+/=-]{20,}/u;

function credentialLikeString(value) {
  if (typeof value !== "string") return false;
  if (credentialAssignment.test(value) || accessTokenValue.test(value)) return true;
  if (!/^https?:\/\//iu.test(value)) return false;
  try {
    const url = new URL(value);
    if (url.username || url.password) return true;
    for (const [key, queryValue] of url.searchParams) {
      if (credentialQueryKey.test(key) && queryValue) return true;
    }
  } catch {
    return false;
  }
  return false;
}

function hasCredentialValue(value) {
  if (typeof value === "string") return credentialLikeString(value);
  if (!value || typeof value !== "object") return false;
  if (Array.isArray(value)) return value.some(hasCredentialValue);
  return Object.entries(value).some(([key, child]) =>
    credentialQueryKey.test(key) || hasCredentialValue(child));
}

function pathProvenance(value) {
  const provenance = value ?? {};
  if (!provenance || typeof provenance !== "object" || Array.isArray(provenance) ||
      Buffer.byteLength(JSON.stringify(provenance)) > 16000 || hasCredentialField(provenance) || hasCredentialValue(provenance)) {
    throw fail("invalid_publication_path", "Path provenance must be bounded and credential-free");
  }
  return structuredClone(provenance);
}

function normalizePublicationPaths(input, listing = false) {
  if (input === undefined) return [];
  if (!Array.isArray(input) || input.length > maxRows) throw fail("invalid_publication_paths", "publicationPaths must be a bounded array");
  const normalized = input.map((raw, index) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw fail("invalid_publication_path", `publicationPaths[${index}] must be an object`);
    const surfaceId = typeof raw.surfaceId === "string" && raw.surfaceId ? raw.surfaceId : raw.sourceId;
    if (typeof surfaceId !== "string" || !surfaceId || Buffer.byteLength(surfaceId) > 180) throw fail("invalid_publication_path", `publicationPaths[${index}].surfaceId is required`);
    const path = normalizePath(raw.path);
    if (!path) throw fail("invalid_publication_path", `publicationPaths[${index}].path is required`);
    const during = raw.validDuring && typeof raw.validDuring === "object" ? raw.validDuring : raw;
    const validStart = pathDate(during.validStart ?? during.start, `publicationPaths[${index}].validStart`);
    const validEnd = pathDate(during.validEnd ?? during.end, `publicationPaths[${index}].validEnd`);
    if (validStart && validEnd && validEnd <= validStart) throw fail("invalid_publication_path", `publicationPaths[${index}] has an empty or reversed interval`);
    const publicationId = raw.publicationId === undefined || raw.publicationId === null ? null : String(raw.publicationId);
    if (publicationId !== null && (!publicationId || Buffer.byteLength(publicationId) > 500)) throw fail("invalid_publication_path", "publicationId must be bounded text or null");
    return { surfaceId, path, validStart, validEnd, publicationId, provenance: pathProvenance(raw.provenance) };
  });
  const seen = new Map();
  const alternatives = [];
  for (const row of normalized) {
    const key = `${row.surfaceId}\u0000${row.path}\u0000${row.validStart ?? ""}\u0000${row.validEnd ?? ""}`;
    const prior = seen.get(key);
    if (prior && prior.publicationId !== row.publicationId) {
      // A listing may repeat a retired slug. Resolve its stable IDs and the
      // current key in the transaction before retaining an undated claim.
      if (listing && row.validStart === null && row.validEnd === null) { alternatives.push(row); continue; }
      throw fail("publication_path_conflict", "The same path interval has conflicting publication IDs");
    }
    seen.set(key, row);
  }
  const groups = new Map();
  for (const row of seen.values()) (groups.get(`${row.surfaceId}\u0000${row.path}`) ?? groups.set(`${row.surfaceId}\u0000${row.path}`, []).get(`${row.surfaceId}\u0000${row.path}`)).push(row);
  for (const rows of groups.values()) {
    const finite = rows.filter((row) => row.validStart && row.validEnd).sort((a, b) => a.validStart.localeCompare(b.validStart) || a.validEnd.localeCompare(b.validEnd));
    for (let index = 1; index < finite.length; index += 1) {
      if (finite[index].validStart < finite[index - 1].validEnd) throw fail("publication_path_overlap", "Finite publication path intervals overlap");
    }
  }
  return [...seen.values(), ...alternatives];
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

function promotionProvenance(value, index) {
  const provenance = pathProvenance(value);
  const evidenceType = provenance.type ?? provenance.source;
  if (!Object.keys(provenance).length || typeof provenance.reference !== "string" || !provenance.reference.trim() ||
      typeof evidenceType !== "string" || !evidenceType.trim()) {
    throw fail("invalid_newsletter_promotion", `newsletterPromotions[${index}].provenance must identify evidence`);
  }
  return provenance;
}

function normalizeNewsletterPromotions(input) {
  if (input === undefined) return [];
  if (!Array.isArray(input) || input.length > maxRows) {
    throw fail("invalid_newsletter_promotions", "newsletterPromotions must be a bounded array");
  }
  return input.map((raw, index) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw fail("invalid_newsletter_promotion", `newsletterPromotions[${index}] must be an object`);
    }
    const promotionId = raw.promotionId;
    if (typeof promotionId !== "string" || !promotionId.trim() || Buffer.byteLength(promotionId) > 500) {
      throw fail("invalid_newsletter_promotion", `newsletterPromotions[${index}].promotionId is required`);
    }
    const publicationId = raw.publicationId === null ? null : raw.publicationId;
    if (publicationId !== null && (typeof publicationId !== "string" || !publicationId.trim() || Buffer.byteLength(publicationId) > 500)) {
      throw fail("invalid_newsletter_promotion", `newsletterPromotions[${index}].publicationId must be a catalog ID or null`);
    }
    if (!Number.isSafeInteger(raw.expectedRevision) || raw.expectedRevision < 0) {
      throw fail("invalid_newsletter_promotion", `newsletterPromotions[${index}].expectedRevision must be a nonnegative integer`);
    }
    return { publicationId, promotionId, expectedRevision: raw.expectedRevision,
      provenance: promotionProvenance(raw.provenance, index) };
  });
}

function publicRow(row, keys, paths = [], pathHistory = [], newsletterPromotions = []) {
  const title = row.titleOverrideSet ? row.titleOverride : row.originTitle;
  const language = row.languageOverrideSet ? row.languageOverride : row.originLanguage;
  const publishedAt = row.publishedAtOverrideSet ? row.publishedAtOverride : row.originPublishedAt;
  const url = row.urlOverrideSet ? row.urlOverride : row.originUrl;
  const related = keys.filter((item) => item.publicationId === row.id);
  const provider = related.find((item) => item.keyKind === "provider");
  const publicationPaths = paths.filter((item) => item.publicationId === row.id);
  const publicationPathHistory = pathHistory.filter((item) => item.publicationId === row.id);
  return { id: row.id, sourceId: row.sourceId, providerId: row.providerId ?? provider?.keyValue ?? null,
    title, language, publishedAt, url, channel: row.channel, presence: row.presence, policy: row.policy,
    policyReason: row.policyReason ?? null, sourceSelection: row.lastSeenSelector,
    providerKeys: related.filter((item) => item.keyKind === "provider").map((item) => item.keyValue),
    revision: Number(row.revision ?? 1), aliases: related.filter((item) => item.keyKind === "url" && item.keyValue !== url).map((item) => item.keyValue),
    paths: [...new Set([...related.filter((item) => item.keyKind === "path").map((item) => item.keyValue), ...publicationPaths.map((item) => item.path)])],
    publicationPaths,
    publicationPathHistory,
    newsletterPromotions: newsletterPromotions.filter((item) => item.active !== false && item.publicationId === row.id)
      .map(({ publicationId, promotionId, provenance, revision }) => ({ publicationId, promotionId, provenance, revision })),
    ...(row.correctionProvenance && Object.keys(row.correctionProvenance).length ? { correction: { provenance: row.correctionProvenance, by: row.correctionBy ?? null, at: row.correctionAt ?? null } } : {}) };
}

async function call(dataApi, operation, params = {}) { return dataApi(operation, params); }

async function begin(dataApi, readOnly = false) {
  const result = await call(dataApi, "BeginTransaction");
  if (!result?.transactionId) throw fail("transaction_failed", "Data API did not return a transaction ID");
  if (readOnly) {
    try {
      await call(dataApi, "ExecuteStatement", { transactionId: result.transactionId,
        sql: "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY" });
    } catch (error) {
      await rollback(dataApi, result.transactionId);
      throw error;
    }
  }
  return result.transactionId;
}

async function rollback(dataApi, transactionId) {
  try { if (transactionId) await call(dataApi, "RollbackTransaction", { transactionId }); } catch { /* retain original */ }
}

async function readRows(dataApi, transactionId, sql, parameters = []) {
  const response = await call(dataApi, "ExecuteStatement", { transactionId, sql, parameters, includeResultMetadata: false });
  const result = resultRows(response);
  if (result.length > maxRows) throw fail("result_too_large", "Catalog result exceeds the bounded Data API read limit");
  return result;
}

async function readPages(dataApi, transactionId, orderedSql, parameters) {
  const rows = [];
  for (let offset = 0; ; offset += readPageSize) {
    // The enclosing transaction fixes the snapshot and each caller supplies a unique order.
    const page = await readRows(dataApi, transactionId,
      `${orderedSql} LIMIT ${readPageSize} OFFSET ${offset}`, parameters);
    rows.push(...page);
    if (rows.length > maxRows) throw fail("result_too_large", "Catalog exceeds the supported row count");
    if (page.length < readPageSize) return rows;
  }
}

async function execute(dataApi, transactionId, sql, values = {}) {
  return call(dataApi, "ExecuteStatement", { transactionId, sql,
    parameters: Object.entries(values).map(([name, item]) => param(name, item)) });
}

async function batch(dataApi, transactionId, sql, sets) {
  if (!sets.length) return { updateResults: [] };
  return call(dataApi, "BatchExecuteStatement", { transactionId, sql,
    parameterSets: sets.map((set) => Object.entries(set).map(([name, item]) => param(name, item))) });
}

async function batchChunks(dataApi, transactionId, sql, sets, size = 200) {
  for (let offset = 0; offset < sets.length; offset += size) {
    await batch(dataApi, transactionId, sql, sets.slice(offset, offset + size));
  }
}

async function withRead(dataApi, fn) {
  const transactionId = await begin(dataApi, true);
  try { const value = await fn(transactionId); await call(dataApi, "CommitTransaction", { transactionId }); return value; }
  catch (cause) { await rollback(dataApi, transactionId); throw cause; }
}

async function withWrite(dataApi, fn, { command = null, hashValue = null } = {}) {
  return withOperationWrite({
    begin: () => begin(dataApi, false), fn,
    commit: (transactionId) => call(dataApi, "CommitTransaction", { transactionId }),
    rollback: (transactionId) => rollback(dataApi, transactionId),
    readReceipt: (operation, hash) => receiptRead(dataApi, operation, hash),
    command, hashValue
  });
}

async function state(dataApi, transactionId, lock = false) {
  const result = await readRows(dataApi, transactionId,
    `SELECT config_revision, data_revision, last_import FROM ${ns}.catalog_state WHERE singleton = true${lock ? " FOR UPDATE" : ""}`);
  if (!result[0]) throw fail("not_migrated", "Catalog migration has not been applied");
  return { configRevision: result[0][0], dataRevision: Number(result[0][1] ?? 0), lastImport: parseJson(result[0][2]) };
}

async function bump(dataApi, transactionId) {
  const result = await readRows(dataApi, transactionId,
    `UPDATE ${ns}.catalog_state SET data_revision = data_revision + 1, updated_at = clock_timestamp()
      WHERE singleton = true RETURNING config_revision, data_revision`);
  return { configRevision: result[0]?.[0] ?? null, dataRevision: Number(result[0]?.[1] ?? 0) };
}

async function existingReceipt(dataApi, transactionId, command, payloadHash) {
  if (!command.operationId) return null;
  const result = await readRows(dataApi, transactionId,
    `SELECT payload_hash, result FROM ${ns}.operation_receipt WHERE operation_id = :operation_id FOR UPDATE`,
    [param("operation_id", command.operationId)]);
  if (!result[0]) return null;
  if (result[0][0] !== payloadHash) throw fail("operation_id_conflict", "Operation ID was already used for different content");
  return parseJson(result[0][1], {});
}

async function saveReceipt(dataApi, transactionId, command, payloadHash, result) {
  if (!command.operationId) return result;
  await execute(dataApi, transactionId,
    `INSERT INTO ${ns}.operation_receipt (operation_id, action, payload_hash, result)
      VALUES (:operation_id, :action, :payload_hash, CAST(:result AS jsonb))`,
    { operation_id: command.operationId, action: command.action, payload_hash: payloadHash, result: JSON.stringify(result) });
  return result;
}

async function loadPublications(dataApi, transactionId, sourceId = null, publicationId = null) {
  const suffix = publicationId !== null ? " WHERE p.id = :publication_id" : sourceId === null ? "" : " WHERE p.source_id = :source_id";
  const params = publicationId !== null ? [param("publication_id", publicationId)] : sourceId === null ? [] : [param("source_id", sourceId)];
  const pubRows = await readPages(dataApi, transactionId,
    `SELECT p.id, p.source_id, p.provider_id, p.origin_title, p.origin_language, p.origin_published_at,
      p.origin_url, p.channel, p.presence, p.policy, p.policy_reason, p.last_seen_selector, p.title_override_set, p.title_override,
      p.language_override_set, p.language_override, p.published_at_override_set, p.published_at_override,
      p.url_override_set, p.url_override, p.revision, p.correction_provenance, p.correction_by, p.correction_at
      FROM ${ns}.publication p${suffix} ORDER BY p.id`, params);
  return pubRows.map((row) => ({ id: row[0], sourceId: row[1], providerId: row[2], originTitle: row[3],
      originLanguage: row[4], originPublishedAt: row[5], originUrl: row[6], channel: row[7], presence: row[8], policy: row[9], policyReason: row[10], lastSeenSelector: row[11],
      titleOverrideSet: Boolean(row[12]), titleOverride: row[13], languageOverrideSet: Boolean(row[14]), languageOverride: row[15],
      publishedAtOverrideSet: Boolean(row[16]), publishedAtOverride: row[17], urlOverrideSet: Boolean(row[18]), urlOverride: row[19],
      revision: Number(row[20] ?? 1), correctionProvenance: parseJson(row[21], {}), correctionBy: row[22], correctionAt: row[23] }));
}

async function loadRows(dataApi, transactionId, sourceId = null) {
  const publications = await loadPublications(dataApi, transactionId, sourceId);
  const params = sourceId === null ? [] : [param("source_id", sourceId)];
  const keyRows = await readPages(dataApi, transactionId,
    `SELECT k.source_id, k.key_kind, k.key_value, k.publication_id, k.is_current FROM ${ns}.publication_key k
      ${sourceId === null ? "" : "WHERE k.source_id = :source_id"} ORDER BY k.source_id, k.key_kind, k.key_value`, params);
  const pathRows = await readPages(dataApi, transactionId,
    `SELECT pp.surface_id, pp.path, pp.valid_start, pp.valid_end, pp.publication_id, pp.provenance, pp.revision
       FROM ${ns}.publication_path pp
       LEFT JOIN ${ns}.publication p ON p.id = pp.publication_id
      ${sourceId === null ? "" : "WHERE p.source_id = :source_id"}
      ORDER BY pp.surface_id, pp.path, pp.valid_start NULLS FIRST, pp.valid_end NULLS FIRST, pp.id`, params);
  const pathHistoryRows = await readPages(dataApi, transactionId,
    `SELECT h.path_id, h.surface_id, h.path, h.valid_start, h.valid_end, h.publication_id, h.provenance, h.revision,
            h.replaced_at, h.replacement_operation_id
       FROM ${ns}.publication_path_history h
       LEFT JOIN ${ns}.publication p ON p.id = h.publication_id
      ${sourceId === null ? "" : "WHERE p.source_id = :source_id"}
      ORDER BY h.surface_id, h.path, h.replaced_at, h.id`, params);
  const newsletterPromotionRows = await readPages(dataApi, transactionId,
    `SELECT r.publication_id, r.promotion_id, r.provenance, r.active, r.withdrawal_provenance, r.revision
       FROM ${ns}.newsletter_promotion r
       JOIN ${ns}.publication promotion ON promotion.id = r.promotion_id
      ${sourceId === null ? "" : "WHERE promotion.source_id = :source_id"}
      ORDER BY r.publication_id, r.promotion_id`, params);
  return {
    publications,
    keys: keyRows.map((row) => ({ sourceId: row[0], keyKind: row[1], keyValue: row[2], publicationId: row[3], isCurrent: Boolean(row[4]) })),
    publicationPaths: pathRows.map((row) => ({ surfaceId: row[0], path: row[1], validStart: row[2], validEnd: row[3], publicationId: row[4], provenance: parseJson(row[5], {}), revision: Number(row[6] ?? 1) })),
    publicationPathHistory: pathHistoryRows.map((row) => ({ pathId: Number(row[0]), surfaceId: row[1], path: row[2], validStart: row[3], validEnd: row[4], publicationId: row[5], provenance: parseJson(row[6], {}), revision: Number(row[7] ?? 1), replacedAt: row[8], operationId: row[9] })),
    newsletterPromotions: newsletterPromotionRows.map((row) => ({ publicationId: row[0], promotionId: row[1], provenance: parseJson(row[2], {}), active: Boolean(row[3]), withdrawalProvenance: parseJson(row[4], null), revision: Number(row[5] ?? 1) }))
  };
}

function routeForKey(key) {
  return key.kind === "provider" ? null : key.kind === "path" ? key.value : normalizePath(key.value);
}

function routeOwners(existing, sourceId, path) {
  return new Set([...existing.publicationPaths, ...existing.publicationPathHistory]
    .filter((row) => row.surfaceId === sourceId && row.path === path && row.publicationId)
    .map((row) => row.publicationId));
}

function resolveIdentityPlan(items, existing) {
  const byId = new Map(existing.publications.map((row) => [row.id, row]));
  const byKey = new Map(existing.keys.map((row) => [`${row.sourceId}\u0000${row.keyKind}\u0000${row.keyValue}`, row.publicationId]));
  const providers = new Map();
  const anonymous = new Map();
  const lookupOwners = (item) => new Set(keyEntries(item).filter((key) => key.kind !== "provider")
    .map((key) => byKey.get(`${item.sourceId}\u0000${key.kind}\u0000${key.value}`)).filter(Boolean));
  const recycled = (item) => keyEntries(item).some((key) => key.kind !== "provider" && routeOwners(existing, item.sourceId, routeForKey(key)).size > 1);
  // Resolve stable identities for the whole batch against the same snapshot.
  const providerGroups = new Map();
  const explicitItems = new Map();
  for (const item of items) {
    if (item.id) {
      const previous = explicitItems.get(item.id);
      if (previous && digest(previous) !== digest(item)) throw fail("identity_collision", "Publication ID has conflicting metadata in the batch");
      explicitItems.set(item.id, item);
    }
    if (!item.providerId) continue;
    const key = `${item.sourceId}\u0000${item.providerId}`;
    (providerGroups.get(key) ?? providerGroups.set(key, []).get(key)).push(item);
  }
  for (const [key, group] of providerGroups) {
    const item = group[0];
    const known = byKey.get(`${item.sourceId}\u0000provider\u0000${item.providerId}`);
    const explicit = new Set(group.map((row) => row.id).filter(Boolean));
    if (explicit.size > 1 || known && explicit.size && !explicit.has(known)) throw fail("identity_collision", "ID and provider identify different publications");
    let owner = known ?? [...explicit][0];
    if (!owner) {
      const lookups = new Set(group.flatMap((row) => [...lookupOwners(row)]));
      const one = lookups.size === 1 ? [...lookups][0] : null;
      owner = one && group.every((row) => !recycled(row)) && !byId.get(one)?.providerId ? one : randomUUID();
    }
    providers.set(key, owner);
  }
  return items.map((item) => {
    const known = item.id ? byId.get(item.id) : null;
    if (known && known.sourceId !== item.sourceId) throw fail("identity_collision", "Publication ID belongs to another source");
    const providerOwner = item.providerId ? providers.get(`${item.sourceId}\u0000${item.providerId}`) : null;
    if (item.id && providerOwner && item.id !== providerOwner) throw fail("identity_collision", "ID and provider identify different publications");
    const stableOwner = item.id ?? providerOwner;
    if (stableOwner) {
      const current = byId.get(stableOwner);
      if (current?.providerId && item.providerId && current.providerId !== item.providerId) throw fail("identity_collision", "Provider identity cannot be transferred");
      return { item, existingId: current ? stableOwner : null, id: stableOwner };
    }
    if (recycled(item)) throw fail("identity_required", "A recycled URL or alias requires a stable publication identity");
    const lookups = lookupOwners(item);
    if (lookups.size > 1) throw fail("identity_collision", "URL and aliases identify different publications");
    const owner = [...lookups][0];
    if (owner) return { item, existingId: owner, id: owner };
    const key = `${item.sourceId}\u0000${item.url}`;
    if (!anonymous.has(key)) anonymous.set(key, randomUUID());
    return { item, existingId: null, id: anonymous.get(key) };
  });
}

function projectedPathState(existingRows, corrections) {
  const rows = existingRows.slice();
  const changed = new Set();
  for (const correction of corrections) {
    const key = `${correction.surfaceId}\u0000${correction.path}\u0000${correction.from.validStart ?? ""}\u0000${correction.from.validEnd ?? ""}`;
    if (changed.has(key)) throw fail("publication_path_correction_conflict", "The same path is corrected more than once");
    changed.add(key);
    const index = rows.findIndex((row) => row.surfaceId === correction.surfaceId && row.path === correction.path &&
      row.validStart === correction.from.validStart && row.validEnd === correction.from.validEnd);
    if (index < 0 || rows[index].revision !== correction.expectedRevision) throw fail("publication_path_revision_conflict", "Path was changed concurrently");
    if (rows[index].publicationId !== correction.from.publicationId) throw fail("publication_path_identity", "Correction does not match the current owner");
    rows.splice(index, 1, { ...correction.to, surfaceId: correction.surfaceId, path: correction.path });
  }
  return rows;
}

function publicationKeyPlan(applied, existing, claims, corrections) {
  const publications = new Map(existing.publications.map((row) => [row.id, row]));
  for (const { publication } of applied) publications.set(publication.id, publication);
  const previousKeys = new Map(existing.keys.map((row) => [`${row.sourceId}\u0000${row.keyKind}\u0000${row.keyValue}`, row]));
  const paths = projectedPathState(existing.publicationPaths, corrections);
  const proposed = claims.map((claim) => {
    const id = mapsPublicationClaim(claim, applied, publications);
    if (claim.publicationId && !id) throw fail("publication_path_identity", "Path references an unknown publication");
    if (id && publications.get(id)?.sourceId !== claim.surfaceId) throw fail("publication_surface_mismatch", "Publication belongs to another surface");
    return { ...claim, publicationId: id };
  });
  const candidates = new Map();
  for (const { publication } of applied) for (const key of keyEntries(publication)) {
    const compound = `${publication.sourceId}\u0000${key.kind}\u0000${key.value}`;
    const group = candidates.get(compound) ?? { sourceId: publication.sourceId, key, owners: new Set() };
    group.owners.add(publication.id);
    candidates.set(compound, group);
  }
  const plan = [];
  for (const [compound, { sourceId, key, owners }] of candidates) {
    const prior = previousKeys.get(compound);
    let owner = prior?.publicationId ?? null;
    if (key.kind === "provider") {
      if (owners.size !== 1 || owner && !owners.has(owner)) throw fail("identity_collision", "Provider is claimed by different publications");
      owner = [...owners][0];
    } else {
      const path = routeForKey(key);
      const before = paths.filter((row) => row.surfaceId === sourceId && row.path === path);
      const incoming = proposed.filter((row) => row.surfaceId === sourceId && row.path === path);
      const finite = [...before, ...incoming].filter((row) => row.validStart && row.validEnd);
      if (pathStateConflict(finite)) throw fail("publication_path_overlap", "Publication path intervals conflict");
      if (!owner && owners.size > 1 && [...owners].some((candidate) => !before.some((row) => row.publicationId === candidate && row.validStart && row.validEnd) &&
        !incoming.some((row) => row.publicationId === candidate && row.validStart && row.validEnd && Object.keys(row.provenance).length))) {
        throw fail("identity_collision", "Shared URL requires dated succession evidence for every publication");
      }
      const explicit = corrections.find((row) => row.surfaceId === sourceId && row.path === path &&
        row.from.publicationId === owner && pendingPathCorrection(row.from, row.to));
      if (explicit) owner = explicit.to.publicationId;
      const historical = routeOwners(existing, sourceId, path);
      let target = explicit ? owner : owner ? routeOwnerAfterClaims(owner, before, incoming)
        : owners.size === 1 ? [...owners][0] : routeOwnerAfterClaims(null, before, incoming);
      if (!target || !owner && !owners.has(target)) throw fail("identity_collision", "Shared URL has no unambiguous dated owner");
      for (const candidate of owners) {
        if (candidate === owner || candidate === target || historical.has(candidate)) continue;
        const supported = incoming.filter((row) => row.publicationId === candidate && row.validStart && row.validEnd && Object.keys(row.provenance).length);
        if (explicit && supported.length) continue;
        const predecessor = supported.some((row) => finite.some((later) => later.publicationId && later.publicationId !== candidate && later.validStart >= row.validEnd));
        if (!predecessor) throw fail(historical.size > 1 && !existing.publications.some((row) => row.id === candidate)
          ? "identity_required" : "identity_collision", "URL or alias belongs to another publication without succession evidence");
      }
      // The target must actually claim this key. Evidence for another alias
      // never grants permission over every alias supplied by the batch.
      if (owner && !owners.has(target)) target = owner;
      owner = target;
    }
    const claimant = applied.find(({ publication }) => publication.id === owner)?.publication;
    const entry = claimant ? keyEntries(claimant).find((item) => item.kind === key.kind && item.value === key.value) : null;
    plan.push({ source_id: sourceId, key_kind: key.kind, key_value: key.value, publication_id: owner,
      is_current: entry?.current ?? prior?.isCurrent ?? false });
  }
  return plan;
}

async function applyPublications(dataApi, transactionId, items, {
  sourceId = null, markAbsent = false, acquired = false, selectorFingerprint = null, selections, importSeed = false,
  publicationPaths = [], pathCorrections = [], deferPublicationPaths = false, operationId = null
} = {}) {
  const existing = await loadRows(dataApi, transactionId, sourceId);
  const raw = items.map((item) => publicationValue(item));
  const routeRows = (await lockedPathRows(dataApi, transactionId, publicationPaths)).map(routeRowValue);
  const identityPlan = resolveIdentityPlan(raw, existing);
  const applied = [];
  for (const { item: candidate, existingId: plannedExistingId, id: plannedId } of identityPlan) {
    const existingId = plannedExistingId;
    const current = existingId ? existing.publications.find((row) => row.id === existingId) : undefined;
    const currentKeys = existingId ? existing.keys.filter((key) => key.publicationId === existingId) : [];
    const currentOrigin = current ? { id: current.id, sourceId: current.sourceId, providerId: current.providerId,
      title: current.originTitle, language: current.originLanguage, publishedAt: current.originPublishedAt,
      url: current.originUrl, channel: current.channel, presence: current.presence, policy: current.policy,
      policyReason: current.policyReason, aliases: currentKeys.filter((key) => key.keyKind === "url").map((key) => key.keyValue) } : {};
    const candidateForSource = acquired && current
      ? { ...candidate,
        ...(candidate.publishedAt === null ? { publishedAt: undefined } : {}),
        ...(candidate.language === null ? { language: undefined } : {}),
        policy: current.policy }
      : candidate;
    const item = publicationValue(candidateForSource, currentOrigin);
    const publication = { ...item, id: plannedId };
    if (current && publication.id !== current.id) throw fail("identity_collision", "Publication id changed unexpectedly");
    applied.push({ publication, current });
  }
  const keyPlan = publicationKeyPlan(applied, existing, publicationPaths, pathCorrections);
  const publicationsById = new Map(existing.publications.map((row) => [row.id, row]));
  const currentPaths = new Map(keyPlan.filter((row) => row.key_kind === "path").map((row) => [`${row.source_id}\u0000${row.key_value}`, row.publication_id]));
  // Listings can retain an old slug after reuse. Refresh that stable piece's
  // metadata without recreating its retired undated association.
  const pathsToApply = acquired ? publicationPaths.filter((claim) => {
    if (claim.validStart !== null || claim.validEnd !== null) return true;
    const id = mapsPublicationClaim(claim, applied, publicationsById);
    const owner = currentPaths.get(`${claim.surfaceId}\u0000${claim.path}`);
    return !owner || owner === id || !routeOwners(existing, claim.surfaceId, claim.path).has(id);
  }) : publicationPaths;
  if (markAbsent && sourceId) {
    const seen = new Set(applied.filter(({ publication }) => publication.sourceId === sourceId).map(({ publication }) => publication.id));
    const missing = existing.publications.filter((item) => item.sourceId === sourceId && !seen.has(item.id));
    await batchChunks(dataApi, transactionId,
      `UPDATE ${ns}.publication SET presence = 'absent', updated_at = clock_timestamp(), revision = revision + 1
        WHERE id = :id AND source_id = :source_id AND presence <> 'absent'
          AND (CAST(:selector_fingerprint AS text) IS NULL OR last_seen_selector = CAST(:selector_fingerprint AS text))`,
      missing.map((item) => ({ id: item.id, source_id: sourceId, selector_fingerprint: selectorFingerprint })));
  }
  await batchChunks(dataApi, transactionId,
    `INSERT INTO ${ns}.publication (id, source_id, provider_id, origin_title, origin_language, origin_published_at,
      origin_url, channel, presence, policy, policy_reason, last_seen_selector)
      VALUES (:id, :source_id, :provider_id, :origin_title, :origin_language, :origin_published_at,
        :origin_url, :channel, :presence, :policy, :policy_reason, :last_seen_selector)
      ON CONFLICT (id) DO UPDATE SET source_id = EXCLUDED.source_id,
        provider_id = COALESCE(EXCLUDED.provider_id, publication.provider_id),
        origin_title = EXCLUDED.origin_title,
        origin_language = EXCLUDED.origin_language,
        origin_published_at = EXCLUDED.origin_published_at,
        origin_url = EXCLUDED.origin_url,
        channel = EXCLUDED.channel, presence = EXCLUDED.presence, policy = EXCLUDED.policy, policy_reason = EXCLUDED.policy_reason,
        last_seen_selector = COALESCE(EXCLUDED.last_seen_selector, publication.last_seen_selector),
        revision = publication.revision + 1, updated_at = clock_timestamp()`,
    applied.map(({ publication }) => ({ id: publication.id, source_id: publication.sourceId,
      provider_id: publication.providerId, origin_title: publication.title, origin_language: publication.language,
      origin_published_at: publication.publishedAt, origin_url: publication.url, channel: publication.channel,
      presence: publication.presence, policy: publication.policy, policy_reason: publication.policyReason,
      last_seen_selector: selectorFingerprint ?? (importSeed ? selections.get(publication.sourceId) : null) ?? null })));
  await batchChunks(dataApi, transactionId,
    `INSERT INTO ${ns}.publication_key (source_id, key_kind, key_value, publication_id, is_current)
      VALUES (:source_id, :key_kind, :key_value, :publication_id, :is_current)
      ON CONFLICT (source_id, key_kind, key_value) DO UPDATE SET publication_id = EXCLUDED.publication_id,
        is_current = EXCLUDED.is_current`,
    keyPlan);
  if (!deferPublicationPaths) await applyPublicationPaths(dataApi, transactionId, pathsToApply, applied, routeRows, existing, operationId, pathCorrections);
  return { applied: applied.map(({ publication }) => publication), existing };
}

async function lockedPathRows(dataApi, transactionId, paths) {
  const routes = [...new Map(paths.map((item) => [`${item.surfaceId}\u0000${item.path}`, item])).values()];
  if (!routes.length) return [];
  const values = {};
  const terms = routes.map((item, index) => {
    values[`surface_${index}`] = item.surfaceId;
    values[`path_${index}`] = item.path;
    return `(surface_id = :surface_${index} AND path = :path_${index})`;
  });
  return readRows(dataApi, transactionId,
    `SELECT id, surface_id, path, valid_start, valid_end, publication_id, provenance, revision
       FROM ${ns}.publication_path WHERE ${terms.join(" OR ")} FOR UPDATE`, Object.entries(values).map(([name, value]) => param(name, value)));
}

function routeRowValue(row) {
  return { id: Number(row[0]), surfaceId: row[1], path: row[2], validStart: row[3], validEnd: row[4],
    publicationId: row[5], provenance: parseJson(row[6], {}), revision: Number(row[7] ?? 1) };
}

// Both writers use the same dated transition to move lookup keys. Facts stay
// on their routes; providers remain permanent and are never transferred.
export async function reconcilePublicationPaths(dataApi, transactionId, existingRows, proposedRows, corrections = []) {
  if (!proposedRows.length) return [];
  const routes = [...new Map(proposedRows.map((row) => [`${row.surfaceId}\u0000${row.path}`, row])).values()];
  const values = [];
  const terms = routes.map((row, index) => {
    values.push(param(`surface_${index}`, row.surfaceId), param(`path_${index}`, row.path));
    return `(source_id = :surface_${index} AND key_value = :path_${index})`;
  });
  const keys = await readRows(dataApi, transactionId,
    `SELECT source_id, key_value, publication_id, is_current FROM ${ns}.publication_key
     WHERE key_kind = 'path' AND (${terms.join(" OR ")}) FOR UPDATE`, values);
  const current = new Map(keys.map(([sourceId, path, owner, isCurrent]) => [`${sourceId}\u0000${path}`, { owner, isCurrent }]));
  const changes = new Map();
  const retired = [];
  for (const route of routes) {
    const compound = `${route.surfaceId}\u0000${route.path}`;
    const before = existingRows.filter((row) => row.surfaceId === route.surfaceId && row.path === route.path);
    const incoming = proposedRows.filter((row) => row.surfaceId === route.surfaceId && row.path === route.path);
    const prior = current.get(compound);
    const owner = prior?.owner ?? null;
    const explicit = corrections.find((row) => row.surfaceId === route.surfaceId && row.path === route.path && pendingPathCorrection(row.from, row.to));
    const target = explicit ? explicit.to.publicationId : owner ? routeOwnerAfterClaims(owner, before, incoming) : null;
    const currentClaim = target && incoming.some((row) => row.publicationId === target && Object.keys(row.provenance ?? {}).length &&
      (row.validStart === null && row.validEnd === null || row.validStart && row.validEnd));
    const replaced = currentClaim ? before.filter((row) => row.validStart === null && row.validEnd === null && row.publicationId !== target) : [];
    const ids = new Set(replaced.map((row) => row.id));
    const conflict = pathStateConflict([...before.filter((row) => !ids.has(row.id)), ...incoming]);
    if (conflict) throw fail(conflict.previous ? "publication_path_overlap" : "publication_path_identity", "Publication path associations conflict");
    retired.push(...replaced);
    if (target && target !== prior?.owner) changes.set(compound, { route, owner, target, isCurrent: prior?.isCurrent ?? false });
  }
  if (!changes.size) return retired;
  const owners = [...new Set([...changes.values()].map((row) => row.owner).filter(Boolean))];
  const related = [];
  for (let start = 0; start < owners.length; start += 80) {
    const chunk = owners.slice(start, start + 80);
    const placeholders = chunk.map((id, index) => `:owner_${index}`);
    related.push(...await readPages(dataApi, transactionId,
      `SELECT source_id, key_kind, key_value, publication_id, is_current FROM ${ns}.publication_key
       WHERE key_kind IN ('url', 'path') AND publication_id IN (${placeholders.join(", ")})
       ORDER BY source_id, key_kind, key_value`, chunk.map((id, index) => param(`owner_${index}`, id))));
  }
  const updates = new Map();
  for (const { route, target, isCurrent } of changes.values()) updates.set(`${route.surfaceId}\u0000path\u0000${route.path}`,
    { source_id: route.surfaceId, key_kind: "path", key_value: route.path, publication_id: target, is_current: isCurrent });
  for (const [sourceId, kind, value, owner, isCurrent] of related) {
    const path = kind === "path" ? value : normalizePath(value);
    const change = changes.get(`${sourceId}\u0000${path}`);
    if (change?.owner !== owner) continue;
    updates.set(`${sourceId}\u0000${kind}\u0000${value}`, { source_id: sourceId, key_kind: kind, key_value: value,
      publication_id: change.target, is_current: Boolean(isCurrent) });
  }
  await batchChunks(dataApi, transactionId,
    `INSERT INTO ${ns}.publication_key (source_id, key_kind, key_value, publication_id, is_current)
     VALUES (:source_id, :key_kind, :key_value, :publication_id, :is_current)
     ON CONFLICT (source_id, key_kind, key_value) DO UPDATE SET publication_id = EXCLUDED.publication_id,
       is_current = EXCLUDED.is_current`, [...updates.values()]);
  return retired;
}

function mapsPublicationClaim(claim, applied, existing = new Map()) {
  if (!claim.publicationId) return null;
  const exact = applied.find(({ publication }) => claim.publicationId === publication.id)?.publication ?? existing.get(claim.publicationId);
  if (exact) return exact.id;
  // Keep both stored and incoming aliases: refreshing a URL must preserve
  // its identity, while reusing it for another publication stays ambiguous.
  const publications = [...applied.map(({ publication }) => publication), ...existing.values()]
    .filter((publication) => publication.sourceId === claim.surfaceId);
  const byProvider = new Set(publications.filter((publication) => publication.providerId === claim.publicationId)
    .map((publication) => publication.id));
  if (byProvider.size > 1) throw fail("publication_path_identity", "A provider publication reference is ambiguous for this surface");
  if (byProvider.size === 1) return [...byProvider][0];
  const byUrl = new Set(publications
    .filter((publication) => (publication.url ?? publication.originUrl) === claim.publicationId)
    .map((publication) => publication.id));
  if (byUrl.size > 1) throw fail("publication_path_identity", "A recycled URL is an ambiguous publication reference");
  if (byUrl.size === 1) return [...byUrl][0];
  return null;
}

async function applyPublicationPaths(dataApi, transactionId, paths, applied, lockedRows, loaded = { publications: [] }, operationId = null, corrections = []) {
  if (!paths.length) return;
  const rows = lockedRows;
  const grouped = new Map();
  const existingPublications = new Map(loaded.publications.map((publication) => [publication.id, publication]));
  for (const path of paths) {
    const publicationId = mapsPublicationClaim(path, applied, existingPublications);
    if (path.publicationId && !publicationId) throw fail("publication_path_identity", `Path references an unimported publication: ${path.publicationId}`);
    if (publicationId) {
      const publication = applied.find(({ publication: item }) => item.id === publicationId)?.publication ?? existingPublications.get(publicationId);
      if (!publication || publication.sourceId !== path.surfaceId) throw fail("publication_surface_mismatch", "Publication does not belong to the path surface");
    }
    const claim = { ...path, publicationId };
    (grouped.get(`${claim.surfaceId}\u0000${claim.path}`) ?? grouped.set(`${claim.surfaceId}\u0000${claim.path}`, []).get(`${claim.surfaceId}\u0000${claim.path}`)).push(claim);
  }
  const transitionRows = await reconcilePublicationPaths(dataApi, transactionId, rows, [...grouped.values()].flat(), corrections);
  for (const prior of transitionRows) {
    await execute(dataApi, transactionId,
      `INSERT INTO ${ns}.publication_path_history (path_id, surface_id, path, valid_start, valid_end, publication_id, provenance, revision, replacement_operation_id)
       VALUES (:path_id, :surface_id, :path, NULL, NULL, :publication_id, CAST(:provenance AS jsonb), :revision, :operation_id)`,
      { path_id: prior.id, surface_id: prior.surfaceId, path: prior.path, publication_id: prior.publicationId,
        provenance: JSON.stringify(prior.provenance ?? {}), revision: prior.revision, operation_id: operationId });
    const replacement = paths.some((row) => row.surfaceId === prior.surfaceId && row.path === prior.path && row.validStart === null && row.validEnd === null);
    if (!replacement) await execute(dataApi, transactionId, `DELETE FROM ${ns}.publication_path WHERE id = :id`, { id: prior.id });
  }
  const sets = paths.map((claim) => {
    const publicationId = mapsPublicationClaim(claim, applied, existingPublications);
    return { surface_id: claim.surfaceId, path: claim.path, valid_start: claim.validStart, valid_end: claim.validEnd,
      publication_id: publicationId, provenance: JSON.stringify(claim.provenance) };
  });
  await batchChunks(dataApi, transactionId,
    `INSERT INTO ${ns}.publication_path (surface_id, path, valid_start, valid_end, publication_id, provenance)
      VALUES (:surface_id, :path, CAST(:valid_start AS date), CAST(:valid_end AS date), :publication_id, CAST(:provenance AS jsonb))
      ON CONFLICT (surface_id, path, valid_start, valid_end) DO UPDATE SET publication_id = EXCLUDED.publication_id,
        provenance = CASE WHEN ${ns}.publication_path.publication_id = EXCLUDED.publication_id
          AND ${ns}.publication_path.provenance->>'type' IN ('archive', 'deployment-manifest', 'owner-record')
          AND COALESCE(EXCLUDED.provenance->>'type', EXCLUDED.provenance->>'source') IN ('discovery', 'listing') THEN ${ns}.publication_path.provenance ELSE EXCLUDED.provenance END,
        revision = ${ns}.publication_path.revision + 1, updated_at = clock_timestamp()`, sets);
}

async function replacePublicationPathRows(dataApi, transactionId, corrections, operationId) {
  if (!corrections.length) return;
  const currentRows = [];
  const correctionKeys = new Set();
  for (const correction of corrections) {
    const correctionKey = `${correction.surfaceId}\u0000${correction.path}\u0000${correction.from.validStart ?? ""}\u0000${correction.from.validEnd ?? ""}`;
    if (correctionKeys.has(correctionKey)) throw fail("publication_path_correction_conflict", "The same publication path is corrected more than once");
    correctionKeys.add(correctionKey);
    const current = await readRows(dataApi, transactionId,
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
      const owner = await readRows(dataApi, transactionId, `SELECT source_id FROM ${ns}.publication WHERE id = :id`, [param("id", correction.from.publicationId)]);
      if (!owner[0]) throw fail("publication_not_found", "Current publication was not found");
      if (owner[0][0] !== correction.surfaceId) throw fail("publication_surface_mismatch", "Current publication does not belong to the path surface");
    }
    if (correction.to.publicationId !== null) {
      const owner = await readRows(dataApi, transactionId, `SELECT source_id FROM ${ns}.publication WHERE id = :id`, [param("id", correction.to.publicationId)]);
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
    const rows = await readRows(dataApi, transactionId,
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

async function applyNewsletterPromotions(dataApi, transactionId, links) {
  if (!links.length) return;
  const promotionIds = new Set();
  for (const link of links) {
    if (promotionIds.has(link.promotionId)) {
      throw fail("newsletter_promotion_conflict", "A promotion is assigned more than once in one import");
    }
    promotionIds.add(link.promotionId);
  }

  // Lock every referenced publication in one stable order.  This serializes
  // competing assignments even when a promotion has no relationship row yet,
  // so a unique-key race cannot turn into an ambiguous partial import.
  const publicationIds = [...new Set(links.flatMap((link) => [link.promotionId, link.publicationId].filter(Boolean)))].sort();
  const idValues = publicationIds.map((id, index) => param(`publication_${index}`, id));
  const idPlaceholders = publicationIds.map((_, index) => `:publication_${index}`);
  const publicationRows = await readRows(dataApi, transactionId,
    `SELECT id, source_id, channel FROM ${ns}.publication
      WHERE id IN (${idPlaceholders.join(", ")}) ORDER BY id FOR UPDATE`, idValues);
  const publications = new Map(publicationRows.map((row) => [row[0], { id: row[0], sourceId: row[1], channel: row[2] }]));
  for (const link of links) {
    const promotion = publications.get(link.promotionId);
    if (!promotion) throw fail("publication_not_found", `Promotion publication was not found: ${link.promotionId}`);
    if (link.publicationId !== null && !publications.has(link.publicationId)) {
      throw fail("publication_not_found", `Edition publication was not found: ${link.publicationId}`);
    }
  }

  const promotionValues = [...promotionIds].sort().map((id, index) => param(`promotion_${index}`, id));
  const promotionPlaceholders = [...promotionIds].sort().map((_, index) => `:promotion_${index}`);
  const relationRows = await readRows(dataApi, transactionId,
    `SELECT promotion_id, publication_id, provenance, active, withdrawal_provenance, revision
       FROM ${ns}.newsletter_promotion
      WHERE promotion_id IN (${promotionPlaceholders.join(", ")})
      ORDER BY promotion_id FOR UPDATE`, promotionValues);
  const currentByPromotion = new Map(relationRows.map((row) => [row[0], {
    promotionId: row[0], publicationId: row[1], provenance: parseJson(row[2], {}), active: Boolean(row[3]),
    withdrawalProvenance: parseJson(row[4], null), revision: Number(row[5] ?? 1)
  }]));

  for (const link of links) {
    const promotion = publications.get(link.promotionId);
    const current = currentByPromotion.get(link.promotionId);
    if (promotion.channel !== "email") {
      throw fail("invalid_newsletter_promotion_channel", "A promotion must use an email publication");
    }
    if (link.publicationId === null) {
      if (!current || !current.active) throw fail("newsletter_promotion_not_found", "Cannot withdraw an unassigned promotion");
      if (current.revision !== link.expectedRevision) {
        throw fail("newsletter_promotion_revision_conflict", "Promotion relationship was changed concurrently");
      }
      continue;
    }
    const publication = publications.get(link.publicationId);
    if (publication.id === promotion.id) throw fail("invalid_newsletter_promotion", "An edition cannot promote itself");
    if (publication.sourceId !== promotion.sourceId) {
      throw fail("newsletter_promotion_source_mismatch", "Edition and promotion must belong to the same source");
    }
    if (!['web', 'both'].includes(publication.channel)) {
      throw fail("invalid_newsletter_publication_channel", "A newsletter edition must have a web channel");
    }
    if (link.expectedRevision === 0) {
      if (current) throw fail("newsletter_promotion_revision_conflict", "Promotion is already assigned");
    } else if (!current || current.revision !== link.expectedRevision) {
      throw fail("newsletter_promotion_revision_conflict", "Promotion relationship was changed concurrently");
    }
  }

  for (const link of links) {
    if (link.publicationId === null) {
      await execute(dataApi, transactionId,
        `UPDATE ${ns}.newsletter_promotion
            SET active = false, provenance = CAST(:provenance AS jsonb),
                withdrawal_provenance = CAST(:provenance AS jsonb),
                revision = revision + 1, updated_at = clock_timestamp()
          WHERE promotion_id = :promotion_id AND revision = :expected_revision AND active = true`,
        { promotion_id: link.promotionId, provenance: JSON.stringify(link.provenance), expected_revision: link.expectedRevision });
      continue;
    }
    const current = currentByPromotion.get(link.promotionId);
    if (current) {
      await execute(dataApi, transactionId,
        `UPDATE ${ns}.newsletter_promotion
            SET publication_id = :publication_id, active = true, provenance = CAST(:provenance AS jsonb),
                revision = revision + 1, updated_at = clock_timestamp()
          WHERE promotion_id = :promotion_id AND revision = :expected_revision`,
        { publication_id: link.publicationId, promotion_id: link.promotionId,
          provenance: JSON.stringify(link.provenance), expected_revision: link.expectedRevision });
    } else {
      await execute(dataApi, transactionId,
        `INSERT INTO ${ns}.newsletter_promotion (promotion_id, publication_id, provenance)
         VALUES (:promotion_id, :publication_id, CAST(:provenance AS jsonb))`,
        { promotion_id: link.promotionId, publication_id: link.publicationId, provenance: JSON.stringify(link.provenance) });
    }
  }
}

async function loadConfiguration(dataApi, transactionId, includeInactive = false) {
  const current = await state(dataApi, transactionId);
  const sourceRows = await readPages(dataApi, transactionId,
    `SELECT source_id, acquisition, language, selector FROM ${ns}.source_config
      WHERE active = true ORDER BY ordinal, source_id`, []);
  const referenceRows = await readPages(dataApi, transactionId,
    `SELECT kind, reference_id, payload, active FROM ${ns}.config_reference
      ${includeInactive ? "" : "WHERE active = true"} ORDER BY kind, ordinal, reference_id`, []);
  const sources = sourceRows.map((row) => ({ id: row[0], acquisition: row[1], language: row[2], selector: parseJson(row[3], {}) }));
  const references = Object.fromEntries(referenceKinds.map((kind) => [kind, []]));
  for (const row of referenceRows) {
    if (!references[row[0]]) references[row[0]] = [];
    references[row[0]].push({ ...parseJson(row[2], { id: row[1] }), active: Boolean(row[3]) });
  }
  return { ...current, sources, references };
}

async function readPublications(dataApi, transactionId, sourceId = null) {
  const loaded = await loadRows(dataApi, transactionId, sourceId);
  const byId = new Map();
  for (const key of loaded.keys) byId.set(key.publicationId, [...(byId.get(key.publicationId) ?? []), key]);
  return loaded.publications.map((row) => publicRow(row, byId.get(row.id) ?? [], loaded.publicationPaths, loaded.publicationPathHistory, loaded.newsletterPromotions));
}

function operationResult(action, operationId, revision, extra = {}) {
  return { ...extra, ...(revision ?? {}), receipt: { operationId: operationId ?? null, action } };
}

function payloadHash(command) {
  const copy = structuredClone(command ?? {});
  delete copy.operationId;
  return digest(copy);
}

async function migrate(dataApi) {
  const schemaPath = fileURLToPath(new URL("./audience-catalog-store.sql", import.meta.url));
  const sql = await readFile(schemaPath, "utf8");
  const transactionId = await begin(dataApi);
  try {
    for (const statement of splitAudienceSql(sql)) await call(dataApi, "ExecuteStatement", { transactionId, sql: statement });
    await call(dataApi, "CommitTransaction", { transactionId });
    return { migrated: true, version: 1 };
  } catch (cause) { await rollback(dataApi, transactionId); throw cause; }
}

function hasCredentialField(value) {
  return value !== null && typeof value === "object" && Object.entries(value).some(([key, child]) =>
    /api.?key|secret|token|credential|password|private.?key/iu.test(key) || hasCredentialField(child));
}

function validateArtifact(command) {
  const artifact = command.artifact;
  if (!artifact || typeof artifact !== "object" || !/^[0-9a-f]{40}$/u.test(artifact.revision ?? "")) {
    throw fail("invalid_config", "artifact.revision must be a 40 character hexadecimal SHA");
  }
  const expected = command.expectedConfigRevision ?? artifact.previousRevision ?? null;
  if (artifact.previousRevision !== undefined && artifact.previousRevision !== expected) {
    throw fail("config_revision_conflict", "artifact.previousRevision differs from expectedConfigRevision");
  }
  const sources = (artifact.sources ?? []).map(sourceValue);
  if (new Set(sources.map((source) => source.id)).size !== sources.length) throw fail("invalid_config", "Duplicate source id");
  const measurement = artifact.measurement;
  if (measurement !== undefined && (!measurement || Array.isArray(measurement) ||
      !Number.isSafeInteger(measurement.schemaVersion) || measurement.schemaVersion < 14 ||
      !Number.isSafeInteger(measurement.definitionVersion) || measurement.definitionVersion < 1 ||
      !measurement.selectors || typeof measurement.selectors !== "object" || Array.isArray(measurement.selectors) ||
      Buffer.byteLength(JSON.stringify(measurement)) > 8192 || hasCredentialField(measurement))) {
    throw fail("invalid_config", "Measurement selectors must be bounded and credential-free");
  }
  validateCatalogReferences(artifact.references, { sources, settings: measurement });
  const references = {};
  for (const kind of referenceKinds) {
    const records = artifact.references?.[kind] ?? [];
    if (!Array.isArray(records)) throw fail("invalid_config", `${kind} references must be an array`);
    references[kind] = records.map((record, ordinal) => {
      if (!record || typeof record !== "object" || typeof record.id !== "string" || !record.id) {
        throw fail("invalid_config", `${kind} reference id is required`);
      }
      return { record, ordinal };
    });
    if (new Set(references[kind].map(({ record }) => record.id)).size !== references[kind].length) {
      throw fail("invalid_config", `Duplicate reference id in ${kind}`);
    }
  }
  return { artifact, expected, sources, references };
}

function importCut(cut, command, configRevision) {
  if (!cut || typeof cut !== "object") return null;
  if (cut.gitRevision !== undefined && !/^[0-9a-f]{40}$/u.test(cut.gitRevision)) throw fail("invalid_import", "cut.gitRevision must be a SHA");
  if (cut.at !== undefined && !validCatalogDate(cut.at)) throw fail("invalid_import", "cut.at must be an ISO date or timestamp");
  const objects = cut.objects ?? [];
  if (!Array.isArray(objects) || objects.length > 40) throw fail("invalid_import", "cut.objects is too large");
  for (const object of objects) if (!object || typeof object.name !== "string" || object.name.length > 200 ||
      !/^[0-9a-f]{64}$/u.test(object.sha256 ?? "")) {
    throw fail("invalid_import", "Each cut object needs a name and SHA-256");
  }
  const sourceStatus = cut.sourceStatus ?? {};
  if (!sourceStatus || typeof sourceStatus !== "object" || Array.isArray(sourceStatus) || Object.keys(sourceStatus).length > 100) {
    throw fail("invalid_import", "cut.sourceStatus is invalid");
  }
  const provenance = { operationId: command.operationId ?? null, gitRevision: cut.gitRevision ?? null, at: cut.at ?? null,
    objects: objects.map(({ name, sha256, etag, key, bucket }) => ({ name, sha256, etag, key, bucket })), sourceStatus, configRevision };
  if (Buffer.byteLength(JSON.stringify(provenance)) > 16 * 1024) throw fail("invalid_import", "Import provenance exceeds the supported record size");
  return provenance;
}

async function configure(command, context, hashValue) {
  const { artifact, expected, sources, references } = validateArtifact(command);
  return withWrite(context.dataApi, async (transactionId) => {
    const current = await state(context.dataApi, transactionId, true);
    const replay = await existingReceipt(context.dataApi, transactionId, command, hashValue);
    if (replay) return replay;
    if (current.configRevision !== expected) throw fail("config_revision_conflict", "Catalog configuration is newer than this operation");
    if (current.configRevision === artifact.revision) throw fail("stale_config", "This configuration revision is already active");
    const historical = await readRows(context.dataApi, transactionId,
      `SELECT revision FROM ${ns}.config_revision_history WHERE revision = :revision`, [param("revision", artifact.revision)]);
    if (historical[0]) throw fail("stale_config", "A previously applied configuration revision cannot be reactivated");
    if (!artifact.measurement) {
      const active = await readRows(context.dataApi, transactionId,
        `SELECT 1 FROM ${ns}.config_reference WHERE kind = 'measurement' AND reference_id = 'settings' AND active`);
      if (active.length) throw fail("invalid_config", "An active measurement candidate requires measurement selectors");
    }
    await execute(context.dataApi, transactionId,
      `INSERT INTO ${ns}.config_revision_history (revision, previous_revision) VALUES (:revision, :previous_revision)`,
      { revision: artifact.revision, previous_revision: expected });
    await execute(context.dataApi, transactionId, `UPDATE ${ns}.source_config SET active = false, updated_at = clock_timestamp()`);
    await batchChunks(context.dataApi, transactionId,
      `INSERT INTO ${ns}.source_config (source_id, acquisition, language, selector, active, ordinal)
       VALUES (:source_id, :acquisition, :language, CAST(:selector AS jsonb), true, :ordinal)
       ON CONFLICT (source_id) DO UPDATE SET acquisition = EXCLUDED.acquisition, language = EXCLUDED.language,
         selector = EXCLUDED.selector, active = true, ordinal = EXCLUDED.ordinal, updated_at = clock_timestamp()`,
      sources.map((source, ordinal) => ({ source_id: source.id, acquisition: source.acquisition, language: source.language,
        selector: JSON.stringify(source.selector), ordinal })));
    await execute(context.dataApi, transactionId, `UPDATE ${ns}.config_reference SET active = false, updated_at = clock_timestamp()`);
    for (const kind of referenceKinds) await batchChunks(context.dataApi, transactionId,
      `INSERT INTO ${ns}.config_reference (kind, reference_id, payload, active, ordinal)
       VALUES (:kind, :reference_id, CAST(:payload AS jsonb), true, :ordinal)
       ON CONFLICT (kind, reference_id) DO UPDATE SET payload = EXCLUDED.payload, active = true,
         ordinal = EXCLUDED.ordinal, updated_at = clock_timestamp()`,
      references[kind].map(({ record, ordinal }) => ({ kind, reference_id: record.id, payload: JSON.stringify(record), ordinal })));
    if (artifact.measurement) await execute(context.dataApi, transactionId,
      `INSERT INTO ${ns}.config_reference (kind, reference_id, payload, active, ordinal)
       VALUES ('measurement', 'settings', CAST(:payload AS jsonb), true, 0)
       ON CONFLICT (kind, reference_id) DO UPDATE SET payload = EXCLUDED.payload, active = true,
         updated_at = clock_timestamp()`, { payload: JSON.stringify(artifact.measurement) });
    for (const source of sources) await execute(context.dataApi, transactionId,
      `INSERT INTO ${ns}.source_coverage (source_id, selector_fingerprint, config_revision, complete_for_active_selection)
       VALUES (:source_id, :selector_fingerprint, :config_revision, false)
       ON CONFLICT (source_id) DO UPDATE SET selector_fingerprint = EXCLUDED.selector_fingerprint,
         config_revision = EXCLUDED.config_revision,
         complete_for_active_selection = source_coverage.selector_fingerprint = EXCLUDED.selector_fingerprint AND source_coverage.complete_for_active_selection,
         updated_at = clock_timestamp()`,
      { source_id: source.id, selector_fingerprint: sourceFingerprint(source), config_revision: artifact.revision });
    await execute(context.dataApi, transactionId,
      `UPDATE ${ns}.catalog_state SET config_revision = :config_revision, updated_at = clock_timestamp() WHERE singleton = true`,
      { config_revision: artifact.revision });
    const revision = await bump(context.dataApi, transactionId);
    const result = operationResult("config", command.operationId, { configRevision: artifact.revision, dataRevision: revision.dataRevision });
    return saveReceipt(context.dataApi, transactionId, command, hashValue, result);
  }, { command, hashValue });
}

async function importCatalog(command, context, hashValue, options = {}) {
  if (!Array.isArray(command.publications)) throw fail("invalid_import", "import requires publications[]");
  const publicationPaths = normalizePublicationPaths(command.publicationPaths, Boolean(options.acquisition));
  const pathCorrections = normalizePathCorrections(command.pathCorrections);
  const newsletterPromotions = normalizeNewsletterPromotions(command.newsletterPromotions);
  const cut = command.cut ?? null;
  const cutForReceipt = importCut(cut, command, command.expectedConfigRevision ?? null);
  const input = [...command.publications, ...(command.exclusions ?? []).map((item) => ({ ...item, policy: "exclude", policyReason: item.reason ?? item.policyReason ?? null }))];
  const normalized = input.map((item) => publicationValue(item));
  const duplicate = new Map();
  for (const item of normalized) for (const key of keyEntries(item)) {
    const identityKey = `${item.sourceId}\u0000${key.kind}\u0000${key.value}`;
    const content = digest(item);
    const prior = duplicate.get(identityKey);
    if (prior && prior.content !== content && (key.kind === "provider" || prior.claim === (item.id ?? item.providerId ?? item.url))) {
      throw fail("identity_collision", `Conflicting duplicate ${key.value}`);
    }
    duplicate.set(identityKey, { content, claim: item.id ?? item.providerId ?? item.url });
  }
  return withWrite(context.dataApi, async (transactionId) => {
    const current = await state(context.dataApi, transactionId, true);
    const replay = await existingReceipt(context.dataApi, transactionId, command, hashValue);
    if (replay) return replay;
    if (command.expectedConfigRevision !== undefined && command.expectedConfigRevision !== current.configRevision) {
      throw fail("config_revision_conflict", "Import was prepared against an old configuration");
    }
    if (cut?.gitRevision && cut.gitRevision !== current.configRevision) throw fail("stale_config", "Import cut does not match active configuration");
    const configured = new Set((await readRows(context.dataApi, transactionId,
      `SELECT source_id FROM ${ns}.source_config WHERE active = true`)).map(([sourceId]) => sourceId));
    for (const item of normalized) if (!configured.has(item.sourceId)) {
      throw fail("unknown_source", `Source is not active: ${item.sourceId}`);
    }
    for (const sourceId of [...new Set([...publicationPaths, ...pathCorrections].map((item) => item.surfaceId))]) {
      if (!configured.has(sourceId)) throw fail("unknown_source", `Source is not active: ${sourceId}`);
    }
    let nextGeneration = null;
    if (options.acquisition && options.sourceId) {
      const prior = await readRows(context.dataApi, transactionId,
        `SELECT generation, last_success->>'generation' FROM ${ns}.source_coverage WHERE source_id = :source_id FOR UPDATE`,
        [param("source_id", options.sourceId)]);
      const priorGeneration = Number(prior[0]?.[0] ?? 0);
      nextGeneration = options.acquisition.generation ?? null;
      if (options.acquisition.expectedGeneration !== undefined && priorGeneration !== Number(options.acquisition.expectedGeneration)) {
        throw fail("stale_acquisition", "Acquisition generation is older than the latest committed source result");
      }
    }
    const selections = new Map((await readRows(context.dataApi, transactionId,
      `SELECT source_id, selector_fingerprint FROM ${ns}.source_coverage`)).map(row => [row[0], row[1]]));
    const applied = await applyPublications(context.dataApi, transactionId, normalized,
      { sourceId: options.sourceId ?? null, markAbsent: options.complete === true, acquired: Boolean(options.acquisition),
        selectorFingerprint: options.acquisition?.selectorFingerprint ?? null, selections, importSeed: Boolean(cutForReceipt), publicationPaths, pathCorrections,
        deferPublicationPaths: pathCorrections.length > 0, operationId: command.operationId });
    await replacePublicationPathRows(context.dataApi, transactionId, pathCorrections, command.operationId);
    if (pathCorrections.length && publicationPaths.length) {
      const correctedRoutes = (await lockedPathRows(context.dataApi, transactionId, publicationPaths)).map(routeRowValue);
      await applyPublicationPaths(context.dataApi, transactionId, publicationPaths, applied.applied.map((publication) => ({ publication })), correctedRoutes, applied.existing, command.operationId, pathCorrections);
    }
    await applyNewsletterPromotions(context.dataApi, transactionId, newsletterPromotions);
    if (options.acquisition && options.sourceId) {
      const stamp = { at: dateNow(context.now).toISOString(), status: "succeeded", count: applied.applied.length,
        complete: options.complete === true, pages: options.acquisition.pages, generation: nextGeneration, configRevision: current.configRevision,
        selectorFingerprint: options.acquisition.selectorFingerprint };
      await execute(context.dataApi, transactionId,
        `INSERT INTO ${ns}.source_coverage (source_id, selector_fingerprint, config_revision, last_attempt, last_success, complete_for_active_selection)
         VALUES (:source_id, :selector_fingerprint, :config_revision, CAST(:last_attempt AS jsonb), CAST(:last_success AS jsonb), :complete)
         ON CONFLICT (source_id) DO UPDATE SET selector_fingerprint = EXCLUDED.selector_fingerprint,
           config_revision = EXCLUDED.config_revision, last_attempt = EXCLUDED.last_attempt, last_success = EXCLUDED.last_success,
           generation = ${ns}.source_coverage.generation + 1, complete_for_active_selection = EXCLUDED.complete_for_active_selection,
           updated_at = clock_timestamp()`,
        { source_id: options.sourceId, selector_fingerprint: options.acquisition.selectorFingerprint,
          config_revision: current.configRevision, last_attempt: JSON.stringify(stamp), last_success: JSON.stringify(stamp),
          complete: options.complete === true });
    }
    if (cutForReceipt) {
      await execute(context.dataApi, transactionId,
        `UPDATE ${ns}.catalog_state SET last_import = CAST(:last_import AS jsonb), updated_at = clock_timestamp() WHERE singleton = true`,
        { last_import: JSON.stringify({ ...cutForReceipt, configRevision: current.configRevision }) });
    }
    const changedSources = [...new Set([...normalized.map((item) => item.sourceId), ...publicationPaths.map((item) => item.surfaceId), ...pathCorrections.map((item) => item.surfaceId)])];
    if (!options.acquisition) await batchChunks(context.dataApi, transactionId,
      `UPDATE ${ns}.source_coverage SET generation = generation + 1 WHERE source_id = :source_id`,
      changedSources.map(source_id => ({ source_id })));
    const revision = await bump(context.dataApi, transactionId);
    // A replay skips discovery. Retain the same publication months so it can
    // resume unfinished counter reports without re-reading a changed catalog.
    const result = operationResult(command.action, command.operationId, revision, {
      imported: applied.applied.length, count: applied.applied.length,
      ...(options.acquisition && options.sourceId === "simple-aws" ? {
        publicationMonths: [...new Set(normalized.flatMap(item => item.publishedAt ? [item.publishedAt.slice(0, 7)] : []))].sort()
      } : {})
    });
    return saveReceipt(context.dataApi, transactionId, command, hashValue, result);
  }, { command, hashValue });
}

async function add(command, context, hashValue) {
  if (!command.publication) throw fail("invalid_publication", "add requires publication");
  return importCatalog({ ...command, publications: [command.publication], exclusions: [] }, context, hashValue);
}

async function edit(command, context, hashValue) {
  if (typeof command.id !== "string" || !command.id || !Number.isSafeInteger(command.expectedRevision) || command.expectedRevision < 1) {
    throw fail("invalid_edit", "edit requires id and expectedRevision");
  }
  const changes = command.changes ?? {};
  if (typeof changes !== "object" || Array.isArray(changes) || !Array.isArray(command.clear ?? [])) throw fail("invalid_edit", "Invalid corrections");
  const clear = new Set(command.clear ?? []);
  const fields = ["title", "language", "publishedAt", "url"];
  for (const key of clear) if (!fields.includes(key) || Object.hasOwn(changes, key)) throw fail("invalid_edit", "Invalid correction withdrawal");
  const allowed = new Set([...fields, "channel", "presence", "policy", "policyReason"]);
  for (const key of Object.keys(changes)) if (!allowed.has(key)) throw fail("invalid_edit", `Unsupported edit field: ${key}`);
  if (Object.hasOwn(changes, "title")) checkedTitle(changes.title);
  if (Object.hasOwn(changes, "policyReason") && changes.policyReason !== null &&
      (typeof changes.policyReason !== "string" || Buffer.byteLength(changes.policyReason) > 1500)) throw fail("invalid_policy", "Invalid editorial reason");
  const correctionProvenance = pathProvenance(command.provenance);
  return withWrite(context.dataApi, async (transactionId) => {
    const current = await state(context.dataApi, transactionId, true);
    const replay = await existingReceipt(context.dataApi, transactionId, command, hashValue);
    if (replay) return replay;
    const [row] = await loadPublications(context.dataApi, transactionId, null, command.id);
    if (!row) throw fail("publication_not_found", `Publication not found: ${command.id}`);
    if (row.revision !== Number(command.expectedRevision)) throw fail("revision_conflict", "Publication was edited concurrently");
    if (clear.has("url") && row.originUrl) {
      const restoredUrl = normalizeUrl(row.originUrl);
      const owner = await readRows(context.dataApi, transactionId,
        `SELECT publication_id FROM ${ns}.publication_key
         WHERE source_id = :source_id AND key_kind = 'url' AND key_value = :key_value FOR UPDATE`,
        [param("source_id", row.sourceId), param("key_value", restoredUrl)]);
      if (owner[0] && owner[0][0] !== command.id) throw fail("identity_collision", "The original URL belongs to another publication");
      const restoredPath = normalizePath(restoredUrl);
      const pathOwner = await readRows(context.dataApi, transactionId,
        `SELECT publication_id FROM ${ns}.publication_key
         WHERE source_id = :source_id AND key_kind = 'path' AND key_value = :key_value FOR UPDATE`,
        [param("source_id", row.sourceId), param("key_value", restoredPath)]);
      if (pathOwner[0] && pathOwner[0][0] !== command.id) throw fail("identity_collision", "The original path belongs to another publication");
    }
    const setters = [];
    const values = { id: command.id };
    const correctionColumns = {
      title: ["title_override_set", "title_override", "title_override_by", "title_override_at"],
      language: ["language_override_set", "language_override", "language_override_by", "language_override_at"],
      publishedAt: ["published_at_override_set", "published_at_override", "published_at_override_by", "published_at_override_at"],
      url: ["url_override_set", "url_override", "url_override_by", "url_override_at"]
    };
    for (const [field, columns] of Object.entries(correctionColumns)) {
      if (clear.has(field)) { setters.push(`${columns[0]} = false`, `${columns[1]} = NULL`, `${columns[2]} = current_user`, `${columns[3]} = clock_timestamp()`); continue; }
      if (Object.hasOwn(changes, field)) {
        const item = field === "language" ? checkedLanguage(changes[field]) : field === "url" ? normalizeUrl(changes[field]) : changes[field];
        if (field === "publishedAt" && !validCatalogDate(item)) throw fail("invalid_date", "publishedAt must be an ISO date or timestamp");
        setters.push(`${columns[0]} = true`, `${columns[1]} = :${field}`, `${columns[2]} = current_user`, `${columns[3]} = clock_timestamp()`); values[field] = item;
      }
    }
    for (const field of ["channel", "presence", "policy"]) if (Object.hasOwn(changes, field)) {
      setters.push(`${field} = :${field}`); values[field] = changes[field];
    }
    if (Object.hasOwn(changes, "policyReason")) { setters.push("policy_reason = :policyReason"); values.policyReason = changes.policyReason; }
    if (Object.hasOwn(changes, "url")) {
      const url = normalizeUrl(changes.url);
      if (url) {
        const owner = await readRows(context.dataApi, transactionId,
          `SELECT publication_id FROM ${ns}.publication_key
           WHERE source_id = :source_id AND key_kind = 'url' AND key_value = :key_value FOR UPDATE`,
          [param("source_id", row.sourceId), param("key_value", url)]);
        if (owner[0] && owner[0][0] !== command.id) throw fail("identity_collision", "URL belongs to another publication");
        await execute(context.dataApi, transactionId,
          `INSERT INTO ${ns}.publication_key (source_id, key_kind, key_value, publication_id, is_current)
           VALUES (:source_id, 'url', :key_value, :id, true)
           ON CONFLICT (source_id, key_kind, key_value) DO UPDATE SET publication_id = EXCLUDED.publication_id, is_current = true`,
          { source_id: row.sourceId, key_value: url, id: command.id });
        const path = normalizePath(url);
        if (path) {
          const pathOwner = await readRows(context.dataApi, transactionId,
            `SELECT publication_id FROM ${ns}.publication_key
             WHERE source_id = :source_id AND key_kind = 'path' AND key_value = :key_value FOR UPDATE`,
            [param("source_id", row.sourceId), param("key_value", path)]);
          if (pathOwner[0] && pathOwner[0][0] !== command.id) throw fail("identity_collision", "Path belongs to another publication");
          await execute(context.dataApi, transactionId,
            `INSERT INTO ${ns}.publication_key (source_id, key_kind, key_value, publication_id, is_current)
             VALUES (:source_id, 'path', :key_value, :id, true)
             ON CONFLICT (source_id, key_kind, key_value) DO UPDATE SET publication_id = EXCLUDED.publication_id, is_current = true`,
            { source_id: row.sourceId, key_value: path, id: command.id });
        }
      }
    }
    if (!setters.length) throw fail("invalid_edit", "edit has no changes");
    setters.push("correction_provenance = CAST(:correction_provenance AS jsonb)", "correction_by = current_user", "correction_at = clock_timestamp()",
      "revision = revision + 1", "updated_at = clock_timestamp()");
    values.correction_provenance = JSON.stringify(correctionProvenance);
    await execute(context.dataApi, transactionId, `UPDATE ${ns}.publication SET ${setters.join(", ")} WHERE id = :id`, values);
    if (Object.hasOwn(changes, "url") || clear.has("url")) {
      await execute(context.dataApi, transactionId,
        `UPDATE ${ns}.source_coverage SET generation = generation + 1 WHERE source_id = :source_id`,
        { source_id: row.sourceId });
    }
    const revision = await bump(context.dataApi, transactionId);
    const result = operationResult("edit", command.operationId, revision, { id: command.id });
    return saveReceipt(context.dataApi, transactionId, command, hashValue, result);
  }, { command, hashValue });
}

async function receiptRead(dataApi, command, hashValue) {
  if (!command.operationId) return null;
  return withRead(dataApi, async (transactionId) => {
    const result = await readRows(dataApi, transactionId,
      `SELECT payload_hash, result FROM ${ns}.operation_receipt WHERE operation_id = :operation_id`,
      [param("operation_id", command.operationId)]);
    if (!result[0]) return null;
    if (result[0][0] !== hashValue) throw fail("operation_id_conflict", "Operation ID was already used for different content");
    return parseJson(result[0][1], null);
  });
}

async function recordFailure(context, snapshot, cause) {
  try {
    await withWrite(context.dataApi, async (transactionId) => {
      const current = await state(context.dataApi, transactionId, true);
      if (current.configRevision !== snapshot.config.configRevision) return;
      const coverage = await readRows(context.dataApi, transactionId,
        `SELECT generation FROM ${ns}.source_coverage WHERE source_id = :source_id FOR UPDATE`,
        [param("source_id", snapshot.source.id)]);
      if (Number(coverage[0]?.[0] ?? 0) !== Number(snapshot.sourceGeneration ?? 0)) return;
      const failure = { at: dateNow(context.now).toISOString(), status: "failed", code: cause?.code ?? "acquisition_failed" };
      await execute(context.dataApi, transactionId,
        `INSERT INTO ${ns}.source_coverage (source_id, selector_fingerprint, config_revision, last_attempt, complete_for_active_selection)
         VALUES (:source_id, :selector_fingerprint, :config_revision, CAST(:last_attempt AS jsonb), false)
         ON CONFLICT (source_id) DO UPDATE SET selector_fingerprint = EXCLUDED.selector_fingerprint,
           config_revision = EXCLUDED.config_revision, last_attempt = EXCLUDED.last_attempt,
           complete_for_active_selection = false, updated_at = clock_timestamp()`,
        { source_id: snapshot.source.id, selector_fingerprint: sourceFingerprint(snapshot.source), config_revision: current.configRevision,
          last_attempt: JSON.stringify(failure) });
      await bump(context.dataApi, transactionId);
    });
  } catch { /* status is useful but never masks the provider error */ }
}

async function discover(command, context, hashValue) {
  if (!command.sourceId || typeof context.acquire !== "function") throw fail("invalid_discover", "discover requires sourceId and acquire");
  const replay = await receiptRead(context.dataApi, command, hashValue);
  if (replay) return replay;
  const snapshot = await withRead(context.dataApi, async (transactionId) => {
    const config = await loadConfiguration(context.dataApi, transactionId);
    const source = config.sources.find((item) => item.id === command.sourceId);
    if (!source || source.acquisition !== "automatic") throw fail("unknown_source", `Source is not automatic: ${command.sourceId}`);
    const coverage = await readRows(context.dataApi, transactionId,
      `SELECT generation FROM ${ns}.source_coverage WHERE source_id = :source_id`,
      [param("source_id", command.sourceId)]);
    const existing = ["builder-center", "caylent"].includes(command.sourceId)
      ? await loadPublications(context.dataApi, transactionId, command.sourceId)
      : [];
    // Missing dates from discovery preserve the stored origin and any editorial override.
    const knownBuilderIds = new Set(existing
      .filter(row => row.originPublishedAt || row.publishedAtOverrideSet)
      .map(row => row.providerId ?? row.originUrl?.match(/^https:\/\/builder\.aws\.com(\/content\/[^/]+)\//u)?.[1])
      .filter(Boolean));
    const knownCaylentPublications = command.sourceId === "caylent"
      ? existing.filter(row => row.originUrl).map(row => ({ url: row.originUrl, providerId: row.providerId ?? null }))
      : [];
    return { config, source, sourceGeneration: Number(coverage[0]?.[0] ?? 0), knownBuilderIds, knownCaylentPublications };
  });
  const acquiredAt = dateNow(context.now);
  let acquired;
  try {
    acquired = await context.acquire(snapshot.source, snapshot.config, {
      acquiredAt,
      knownBuilderIds: snapshot.knownBuilderIds,
      knownCaylentPublications: snapshot.knownCaylentPublications
    });
    if (!acquired || !Array.isArray(acquired.publications) || !Number.isSafeInteger(acquired.pages) || acquired.pages < 1 ||
        acquired.publications.some(item => item.sourceId !== command.sourceId)) throw fail("invalid_acquisition", "Invalid complete source result");
    const publicationPaths = acquired.publications.filter((item) => item.url).map((item) => ({
      surfaceId: command.sourceId, path: normalizePath(item.url), publicationId: item.id ?? item.providerId ?? item.url,
      validStart: null, validEnd: null,
      provenance: { source: "discovery", selectorFingerprint: sourceFingerprint(snapshot.source), observedAt: acquiredAt.toISOString() }
    }));
    return await importCatalog({ ...command, publications: acquired.publications, exclusions: [], publicationPaths,
      expectedConfigRevision: snapshot.config.configRevision }, context, hashValue, {
      sourceId: command.sourceId, complete: true, acquisition: { selectorFingerprint: sourceFingerprint(snapshot.source),
        generation: acquiredAt.toISOString(), pages: acquired.pages, expectedGeneration: snapshot.sourceGeneration }
    });
  } catch (cause) {
    if (cause.code && !cause.uncertainCommit && !["stale_acquisition", "config_revision_conflict", "operation_id_conflict", "TransportUncertain"].includes(cause.code)) {
      await recordFailure(context, snapshot, cause);
    }
    throw cause;
  }
}

async function listPublications(command, context, search = null) {
  return withRead(context.dataApi, async (transactionId) => {
    const current = await state(context.dataApi, transactionId);
    const publications = await readPublications(context.dataApi, transactionId);
    let result = publications;
    if (search !== null) {
      const needle = String(search).toLocaleLowerCase();
      result = publications.filter((item) => [item.title, item.url, item.sourceId, ...item.providerKeys, ...item.aliases, ...item.paths]
        .some((field) => field && String(field).toLocaleLowerCase().includes(needle)));
    }
    return { publications: result, configRevision: current.configRevision, dataRevision: current.dataRevision };
  });
}

async function getPublication(command, context) {
  return withRead(context.dataApi, async (transactionId) => {
    const sourceId = command.sourceId ?? null;
    const loaded = await loadRows(context.dataApi, transactionId, sourceId);
    const byId = new Map();
    for (const key of loaded.keys) byId.set(key.publicationId, [...(byId.get(key.publicationId) ?? []), key]);
    const publications = loaded.publications.map((row) => publicRow(row, byId.get(row.id) ?? [], loaded.publicationPaths, loaded.publicationPathHistory, loaded.newsletterPromotions));
    const url = command.url ? normalizeUrl(command.url) : null;
    const path = command.path ? normalizePath(command.path) : null;
    const ownerForKey = (kind, value) => {
      // A key has one owner per source; a proven transfer updates that owner.
      const owners = new Set(loaded.keys.filter((key) => key.keyKind === kind && key.keyValue === value)
        .map((key) => key.publicationId));
      if (owners.size > 1) throw fail("identity_ambiguous", "Publication selector matches more than one source");
      return owners.values().next().value ?? null;
    };
    const urlOwner = url ? ownerForKey("url", url) : null;
    const pathOwner = path ? ownerForKey("path", path) : null;
    const matches = publications.filter((item) => (command.id && item.id === command.id)
      || (command.providerId && item.providerKeys.includes(command.providerId))
      || (url && urlOwner === item.id)
      || (path && pathOwner === item.id));
    if (!matches.length) throw fail("publication_not_found", "Publication was not found");
    if (matches.length > 1) throw fail("identity_ambiguous", "Publication selector matches more than one publication");
    return { publication: matches[0] };
  });
}

async function exportCatalog(context) {
  return withRead(context.dataApi, async (transactionId) => {
    const config = await loadConfiguration(context.dataApi, transactionId);
    const selections = new Map(config.sources.map(source => [source.id, sourceFingerprint(source)]));
    const publications = (await readPublications(context.dataApi, transactionId))
      .filter(({ sourceId, sourceSelection }) => selections.has(sourceId) &&
        (sourceSelection === null || sourceSelection === selections.get(sourceId)));
    const projected = publicCatalog.projectCatalog(publications);
    return { ...projected, configRevision: config.configRevision, dataRevision: config.dataRevision };
  });
}

async function status(command, context) {
  return withRead(context.dataApi, async (transactionId) => {
    const config = await loadConfiguration(context.dataApi, transactionId, Boolean(command.includeInactiveReferences));
    const coverage = await readRows(context.dataApi, transactionId,
      `SELECT source_id, generation, selector_fingerprint, config_revision, last_attempt, last_success, complete_for_active_selection
       FROM ${ns}.source_coverage ORDER BY source_id`);
    const sourceStatus = Object.fromEntries(coverage.map((row) => [row[0], { generation: Number(row[1] ?? 0), selectorFingerprint: row[2], configRevision: row[3],
      lastAttempt: parseJson(row[4]), lastSuccess: parseJson(row[5]), completeForActiveSelection: Boolean(row[6]) }]));
    for (const source of config.sources) if (!sourceStatus[source.id]) sourceStatus[source.id] = {
      generation: 0, selectorFingerprint: sourceFingerprint(source), configRevision: config.configRevision,
      lastAttempt: null, lastSuccess: null, completeForActiveSelection: false,
    };
    return { configRevision: config.configRevision, dataRevision: config.dataRevision, lastImport: config.lastImport,
      sources: config.sources, references: config.references, sourceStatus };
  });
}

export async function runCatalogStore(command, { dataApi, acquire, now = () => new Date() } = {}) {
  if (typeof dataApi !== "function") throw fail("invalid_data_api", "runCatalogStore requires dataApi(operation, params)");
  if (!command || typeof command !== "object" || typeof command.action !== "string") throw fail("invalid_command", "Catalog action is required");
  if (["config", "import", "add", "edit", "discover"].includes(command.action) &&
      (typeof command.operationId !== "string" || !command.operationId.trim() || command.operationId.length > 200)) {
    throw fail("invalid_operation_id", "A stable operationId is required for catalog writes");
  }
  const context = { dataApi, acquire, now };
  const hashValue = payloadHash(command);
  switch (command.action) {
    case "migrate": return migrate(dataApi);
    case "config": return configure(command, context, hashValue);
    case "import": return importCatalog(command, context, hashValue);
    case "add": return add(command, context, hashValue);
    case "edit": return edit(command, context, hashValue);
    case "discover": return discover(command, context, hashValue);
    case "list": return listPublications(command, context);
    case "search": return listPublications(command, context, command.text ?? "");
    case "get": return getPublication(command, context);
    case "export": return exportCatalog(context);
    case "status": return status(command, context);
    default: throw fail("unknown_action", `Unknown catalog action: ${command.action}`);
  }
}

export { normalizePath, normalizeUrl, stable };
