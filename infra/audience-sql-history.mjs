import { randomBytes } from "node:crypto";
import { validateOutput } from "./content-stats-collector.cjs";
import { stable, catalogFamilies, digest, createAudienceHistoryQueries, decodeCursor, encodeCursor, groupCoverage } from "./audience-history-queries.mjs";

const DEFAULT_SCHEMA = "audience_catalog";
const DEFAULT_BUDGET_MS = 25_000;
const REVISION_PATTERN = /^[a-f0-9]{40}$/u;

function object(value) { return Boolean(value) && typeof value === "object" && !Array.isArray(value); }
function date(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}
function addDays(value, days) { return new Date(Date.parse(`${value}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10); }
function publicValue(value) {
  if (!object(value)) return null;
  if (object(value.output)) return value.output;
  if (object(value.public)) return value.public;
  if (object(value.value) && object(value.value.groups)) return value.value;
  return value;
}
function validPublic(value) {
  const output = publicValue(value);
  if (!output || !object(output)) return null;
  try { validateOutput(output); return output; } catch { return null; }
}
function comparePublication(published, confirmed, checkedAt) {
  const served = validPublic(published);
  const current = validPublic(confirmed);
  const comparison = { status: served && current ? stable(served) === stable(current) ? "up-to-date" : "pending" : "unverified",
    currentAt: confirmed?.updatedAt ?? confirmed?.committedAt, publishedAt: published?.publishedAt ?? published?.modifiedAt,
    checkedAt, ...(published?.etag ? { etag: published.etag } : {}) };
  if (current?.groups?.contentReach) comparison.confirmedReach = current.groups.contentReach;
  return comparison;
}
function publicSummary(published) {
  const output = validPublic(published);
  return output?.groups?.contentReach ? { groups: { contentReach: output.groups.contentReach } } : null;
}
function headers(extra = {}) { return { "content-type": "application/json", "cache-control": "private, no-store", ...extra }; }
function defaultRange(now, language = "all") {
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Argentina/Cordoba" }).format(new Date(now));
  const end = addDays(today, -3);
  return { start: addDays(end, -29), end, language };
}
function cursorKeyFromEnvironment() {
  if (process.env.AUDIENCE_CURSOR_KEY === undefined) {
    // Ephemeral single-process readers are useful in disposable tests only.
    if (process.env.AUDIENCE_CATALOG_DATABASE === "audience_candidate") throw new Error("Set AUDIENCE_CURSOR_KEY");
    return randomBytes(32);
  }
  const key = Buffer.from(process.env.AUDIENCE_CURSOR_KEY, "base64url");
  if (key.length < 16) throw Object.assign(new Error("invalid cursor key"), { code: "invalid_cursor_key" });
  return key;
}

function parseQuery(event, now) {
  const query = event?.queryStringParameters ?? {};
  const raw = new URLSearchParams(event?.rawQueryString ?? "");
  const allowed = new Set(["start", "end", "language", "history", "panel", "configRevision", "dataRevision", "calculationVersion", "source", "destination", "report", "publicationId"]);
  if (!object(query) || Object.keys(query).some((key) => !allowed.has(key)) || [...raw.keys()].some((key) => raw.getAll(key).length !== 1 || !allowed.has(key))) return null;
  const panel = query.panel;
  if (panel !== undefined && !["surface", "connection", "paths", "report", "article", "publication"].includes(panel)) return null;
  const revisionKeys = ["configRevision", "dataRevision", "calculationVersion"];
  const hasRevisions = revisionKeys.some((key) => Object.hasOwn(query, key));
  if (hasRevisions && revisionKeys.some((key) => !Object.hasOwn(query, key))) return null;
  if (query.configRevision !== undefined && !REVISION_PATTERN.test(query.configRevision)) return null;
  if (query.dataRevision !== undefined && !/^\d+$/u.test(query.dataRevision)) return null;
  if (query.calculationVersion !== undefined && !/^\d+$/u.test(query.calculationVersion)) return null;
  const id = (value) => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(value);
  for (const key of ["source", "destination", "report", "publicationId"]) if (query[key] !== undefined && !id(query[key])) return null;
  if (query.history !== undefined && (typeof query.history !== "string" || query.history.length < 20 || query.history.length > 8192)) return null;
  if (!panel && (query.source !== undefined || query.destination !== undefined || query.report !== undefined || query.publicationId !== undefined || hasRevisions)) return null;
  if (panel === "publication" && (!hasRevisions || ["start", "end", "language", "history", "source", "destination", "report", "publicationId"].some((key) => Object.hasOwn(query, key)))) return null;
  if (panel && panel !== "publication" && (!hasRevisions || query.source === undefined || !Object.hasOwn(query, "language"))) return null;
  if (panel === "article" && query.publicationId === undefined) return null;
  if (panel !== "article" && query.publicationId !== undefined) return null;
  if (panel === "connection" && query.destination === undefined || panel !== "connection" && query.destination !== undefined) return null;
  if (panel === "report" && query.report === undefined || panel !== "report" && query.report !== undefined) return null;
  if (panel === "publication") return { panel, expected: { configRevision: query.configRevision, dataRevision: Number(query.dataRevision), calculationVersion: Number(query.calculationVersion) } };
  const bounded = Object.hasOwn(query, "start") || Object.hasOwn(query, "end");
  if (query.history && (!bounded || !query.language || panel && !["paths", "report", "article"].includes(panel))) return null;
  if (panel && !bounded) return null;
  const language = query.language ?? "all";
  if (!bounded) return ["all", "en", "es"].includes(language) ? defaultRange(now, language) : null;
  if (!["all", "en", "es"].includes(language) || !date(query.start) || !date(query.end) || query.start > query.end) return null;
  const span = (Number(query.end.slice(0, 4)) - Number(query.start.slice(0, 4))) * 12 + Number(query.end.slice(5, 7)) - Number(query.start.slice(5, 7)) + 1;
  if (span > 12) return null;
  return { start: query.start, end: query.end, language, ...(panel ? { panel } : {}), ...(query.history ? { history: query.history } : {}),
    ...(query.source ? { source: query.source } : {}), ...(query.destination ? { destination: query.destination } : {}), ...(query.report ? { report: query.report } : {}),
    ...(query.publicationId ? { publicationId: query.publicationId } : {}),
    ...(hasRevisions ? { expected: { configRevision: query.configRevision, dataRevision: Number(query.dataRevision), calculationVersion: Number(query.calculationVersion) } } : {}) };
}

function transientResponse(error) {
  if (["history-report-not-found", "history-changed", "invalid-history-cursor"].includes(error?.code)) return { statusCode: error.statusCode, headers: headers(), body: JSON.stringify({ error: error.code ?? "history-unavailable" }) };
  const wake = error?.name === "DatabaseResumingException" || error?.code === "database-resuming";
  const busy = error?.name === "ThrottlingException" || error?.name === "TooManyRequestsException" || error?.code === "database-busy";
  const code = wake ? "database-resuming" : busy ? "database-busy" : error?.code === "not_migrated" ? "not_migrated" : "history-unavailable";
  return { statusCode: wake || busy ? 503 : 500, headers: headers(wake || busy ? { "retry-after": "1" } : {}), body: JSON.stringify({ error: code }) };
}

export function createAudienceHistoryHandler({ dataApi, readPublished = async () => null, readConfirmed, now = () => new Date(),
  schema = process.env.AUDIENCE_MEASUREMENT_SCHEMA ?? DEFAULT_SCHEMA, pageSize, pageBytes, cursorKey = cursorKeyFromEnvironment() } = {}) {
  if (typeof dataApi !== "function") throw Object.assign(new Error("dataApi is required"), { code: "invalid_data_api" });
  return async function handler(event, context = {}) {
    const method = event?.requestContext?.http?.method ?? event?.httpMethod;
    if (method !== "GET" && method !== "HEAD") return { statusCode: 405, headers: headers(), body: JSON.stringify({ error: "method-not-allowed" }) };
    let query = parseQuery(event, now());
    if (!query) return { statusCode: 400, headers: headers(), body: JSON.stringify({ error: "invalid-date-range-or-language" }) };
    if (method === "HEAD") return { statusCode: 200, headers: headers(), body: "" };
    const limits = { rows: pageSize ?? 200, bytes: pageBytes ?? 48 * 1024 };
    const cursor = query.history ? decodeCursor(query.history, cursorKey) : null;
    if (query.history) {
      if (!cursor || !cursor.state || !cursor.source || !cursor.report) {
        return { statusCode: 400, headers: headers(), body: JSON.stringify({ error: "invalid-history-cursor" }) };
      }
      const panel = cursor.report === "paths" ? "paths" : cursor.report === "article" ? "article" : "report";
      if (cursor.range.start !== query.start || cursor.range.end !== query.end || cursor.range.language !== query.language ||
          cursor.limits?.rows !== limits.rows || cursor.limits?.bytes !== limits.bytes ||
          query.panel && (query.panel !== panel || query.source !== cursor.source || panel === "report" && query.report !== cursor.report || panel === "article" && query.publicationId !== cursor.publicationId) ||
          query.expected && stable(query.expected) !== stable(cursor.state)) {
        return { statusCode: 409, headers: headers(), body: JSON.stringify({ error: "history-changed" }) };
      }
      query = { ...query, panel, source: cursor.source, ...(panel === "article" ? { publicationId: cursor.publicationId } : { report: cursor.report }), expected: cursor.state };
    }
    const remaining = Number(context?.getRemainingTimeInMillis?.());
    const budget = Number.isFinite(remaining) ? Math.min(remaining, DEFAULT_BUDGET_MS) : DEFAULT_BUDGET_MS;
    if (budget <= 250) return transientResponse(new Error());
    const controller = new AbortController();
    const deadline = performance.now() + budget;
    const timer = setTimeout(() => controller.abort(), Math.max(1, budget - 250));
    const requestApi = (operation, input, options = {}) => dataApi(operation, input, { ...options, abortSignal: options.abortSignal ? AbortSignal.any([options.abortSignal, controller.signal]) : controller.signal });
    let transactionId;
    try {
      const began = await requestApi("BeginTransaction", {});
      if (!began?.transactionId) throw Object.assign(new Error("transaction failed"), { code: "transaction_failed" });
      transactionId = began.transactionId;
      await requestApi("ExecuteStatement", { transactionId, sql: "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY", parameters: [] });
      const queries = createAudienceHistoryQueries({ dataApi: requestApi, schema, pageSize, pageBytes });
      const state = await queries.loadState(transactionId);
      if (query.expected && (state.configRevision !== query.expected.configRevision || state.dataRevision !== query.expected.dataRevision || state.calculationVersion !== query.expected.calculationVersion)) {
        await requestApi("CommitTransaction", { transactionId }); transactionId = null;
        return { statusCode: 409, headers: headers(), body: JSON.stringify({ error: "history-changed" }) };
      }
      let payload;
      let confirmed = null;
      if (query.panel === "publication") {
        if (typeof readConfirmed === "function") confirmed = await readConfirmed({ dataApi: requestApi, transactionId, range: query, state, reports: [], sources: [] });
        payload = { versions: { configRevision: state.configRevision, dataRevision: state.dataRevision, calculationVersion: state.calculationVersion } };
      } else {
        const range = { start: query.start, end: query.end, language: query.language };
        const versions = { configRevision: state.configRevision, dataRevision: state.dataRevision, calculationVersion: state.calculationVersion };
        const { source, report, panel, language } = query;
        const inventory = panel === "report" && (report === "articles" || catalogFamilies[report] === source);
        const loadedReports = inventory ? [] : await queries.loadReports(transactionId, range);
        const groups = inventory ? [] : queries.groups(loadedReports, await queries.loadSettings(transactionId), { includeArticleReach: panel === "article" });
        const selection = { groups, range, language };
        const page = (ordered, key, family) => {
          const index = cursor ? ordered.findIndex(row => key(row) === cursor.position) : -1;
          if (cursor && index < 0) throw Object.assign(new Error(), { code: "history-changed", statusCode: 409 });
          const offset = index + 1;
          const rows = [];
          let bytes = 2;
          for (const row of ordered.slice(offset, offset + limits.rows)) {
            bytes += Buffer.byteLength(JSON.stringify(row)) + 1;
            if (rows.length && bytes > limits.bytes) break;
            rows.push(row);
          }
          const nextCursor = offset + rows.length < ordered.length ? encodeCursor({
            v: 1, source, report: family, range, state: versions, limits, position: key(rows.at(-1))
          }, cursorKey) : null;
          return { rows, page: { totalRows: ordered.length, nextCursor, version: digest({ source, family, range, versions }) } };
        };
        payload = { range, versions };
        if (inventory) {
          const items = await queries.inventory(transactionId, report, language, source);
          Object.assign(payload, { source, report, basis: "catalog", total: items.length, unit: "items", coverage: "complete",
            ...page(items, item => item.id, report) });
        } else if (panel === "article") {
          const selectedGroups = groups.filter((group) => group.sourceId === source &&
            ["traffic", "inbound", "outbound", "article-reach", "observation"].includes(group.reportName));
          const detail = await queries.article(transactionId, { source, publicationId: query.publicationId, range, language,
            position: cursor?.position, total: cursor?.total, totalRows: cursor?.totalRows, version: cursor?.version, selectedGroups });
          if (detail.page.nextCursor) detail.page.nextCursor = encodeCursor({ ...detail.page.nextCursor, state: versions, limits }, cursorKey);
          Object.assign(payload, { panel, source, publicationId: query.publicationId, ...detail });
        } else if (panel === "report") {
          const group = groups.find(item => item.sourceId === source && item.reportName === report);
          if (!group) throw Object.assign(new Error(), { code: "history-report-not-found", statusCode: 404 });
          const detail = await queries.detail(transactionId, { group, range, language, position: cursor?.position,
            total: cursor?.total, totalRows: cursor?.totalRows, version: cursor?.version,
            quantityUncertain: cursor?.quantityUncertain, quantityStatus: cursor?.quantityStatus });
          if (detail.page.nextCursor) {
            detail.page.nextCursor = encodeCursor({ ...detail.page.nextCursor, state: versions, limits }, cursorKey);
          }
          Object.assign(payload, { source, report }, detail);
        } else if (panel === "paths") {
          const paths = await queries.paths(transactionId, { ...selection, source });
          Object.assign(payload, { source, ...page(paths, row => JSON.stringify([row.source, row.via, row.destination]), "paths") });
        } else if (panel === "connection") {
          const destination = query.destination;
          selection.groups = groups.filter(item => item.sourceId === source && item.reportName === "outbound" ||
            item.sourceId === destination && item.reportName === "inbound");
          const graph = await queries.directGraph(transactionId, selection);
          const matching = graph.edges.filter(item => item.source === source && item.destination === destination);
          Object.assign(payload, matching[0], { source, destination, observations: matching.flatMap(item => item.observations) });
        } else {
          const focus = source ?? "personal-site";
          const focused = groups.filter(item => item.sourceId === focus);
          if (panel) selection.groups = focused;
          else selection.sources = await queries.loadSources(transactionId);
          const graph = await queries.directGraph(transactionId, selection);
          const series = await queries.series(transactionId, { ...selection, focus });
          const coverage = Object.fromEntries(focused.map(item => [item.reportName, groupCoverage(item, range)]));
          Object.assign(payload, { focus, coverage, graph, series, growth: queries.growth(series) });
          if (panel) payload.source = source;
        }
      }
      await requestApi("CommitTransaction", { transactionId }); transactionId = null;
      if (query.panel === "publication") {
        let published = null;
        try { published = await readPublished({ abortSignal: controller.signal }); } catch { published = null; }
        payload.publicComparison = comparePublication(published, confirmed, now().toISOString());
        payload.publicSummary = publicSummary(published);
      }
      return { statusCode: 200, headers: headers(), body: JSON.stringify(payload) };
    } catch (error) {
      if (transactionId) { try { await dataApi("RollbackTransaction", { transactionId }, { abortSignal: AbortSignal.timeout(Math.max(1, Math.min(2000, Math.floor(deadline - performance.now()) - 25))) }); } catch { /* preserve original */ } }
      return transientResponse(error);
    } finally { clearTimeout(timer); }
  };
}
