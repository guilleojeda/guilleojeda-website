import { setTimeout as sleep } from "node:timers/promises";
import { randomBytes } from "node:crypto";
import forecast from "./audience-forecast.cjs";
import { forecastInputsFromCatalog } from "./audience-catalog-validation.mjs";
import { readForecastBaselines } from "./audience-sql-forecast-cohorts.mjs";
import { readAttendanceBaselines } from "./audience-sql-forecast-observations.mjs";
import { readForecastArrivals } from "./audience-sql-forecast-arrivals.mjs";
import { stable, decodeCursor, encodeCursor } from "./audience-history-queries.mjs";
import { CALCULATION_VERSION } from "./audience-calculation-version.mjs";

const requestBudgetMs = 30_000;
const cleanupReserveMs = 750;
// Reserve time for the SET round trip and transport before starting a read.
const statementSetupReserveMs = 1_000;
// Keep the Data API transport from aborting before PostgreSQL can cancel.
const statementTransportReserveMs = 500;
// Avoid admitting a full calculation late in an attempt spent resuming.
const queryBudgetAfterResumeMs = 18_000;
const pageSize = 80;
const maxConfigRows = 10_000;
class ForecastDeadline extends Error {
  constructor(message, cause) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "ForecastDeadline";
  }
}

function cursorKeyFromEnvironment() {
  if (process.env.AUDIENCE_CURSOR_KEY === undefined) {
    if (process.env.AUDIENCE_CATALOG_DATABASE === "audience_candidate") throw new Error("Set AUDIENCE_CURSOR_KEY");
    return randomBytes(32);
  }
  const key = Buffer.from(process.env.AUDIENCE_CURSOR_KEY, "base64url");
  if (key.length < 16) throw Object.assign(new Error("invalid cursor key"), { code: "invalid_cursor_key" });
  return key;
}

function forecastChanged(message = "Forecast evidence belongs to another data cut") {
  return Object.assign(new Error(message), { code: "forecast-changed", statusCode: 409 });
}

function forecastCursorInvalid(message = "Forecast evidence cursor is invalid") {
  return Object.assign(new Error(message), { code: "invalid-forecast-cursor", statusCode: 400 });
}

function forecastFilter(query) {
  return { horizon: query.horizon, language: query.language, metric: query.metric, sort: query.sort,
    surface: query.surface ?? null, destination: query.destination ?? null };
}

function sameVersions(left, right) {
  return Boolean(left && right) && left.configRevision === right.configRevision &&
    Number(left.dataRevision) === Number(right.dataRevision) && Number(left.calculationVersion) === Number(right.calculationVersion);
}

function validateForecastCursor(query, cursor) {
  const initial = cursor?.kind === "forecast-cut";
  if (!cursor || !["forecast-cut", "forecast-evidence"].includes(cursor.kind) || !cursor.versions || !cursor.position ||
      initial && query.activityId === undefined || !initial && !cursor.activityId ||
      !Number.isInteger(cursor.position.page) || initial && cursor.position.page !== 1 || !initial && cursor.position.page < 2 ||
      !Number.isInteger(cursor.position.limit) || cursor.position.limit < 1 || cursor.position.limit > 100 ||
      !cursor.filter || typeof cursor.basis !== "string" || !cursor.range || cursor.horizon !== query.horizon ||
      cursor.range.horizon !== query.horizon || cursor.range.language !== query.language ||
      typeof cursor.cutAt !== "string" || Number.isNaN(Date.parse(cursor.cutAt))) throw forecastCursorInvalid();
  if (!initial && query.activityId !== cursor.activityId || query.articleBasis !== undefined && query.articleBasis !== cursor.basis ||
      query.expected && !sameVersions(query.expected, cursor.versions) || stable(forecastFilter(query)) !== stable(cursor.filter) ||
      query.evidenceLimit !== undefined && query.evidenceLimit !== cursor.position.limit) throw forecastChanged();
  query.expected ??= cursor.versions;
  query.articleBasis = cursor.basis;
  query.evidencePage = cursor.position.page;
  query.evidenceLimit = cursor.position.limit;
  query.cutAt = cursor.cutAt;
  return query;
}

function attachEvidenceCursor(baselines, query, versions, cutAt, cursorKey) {
  if (!query.activityId) return;
  const page = baselines.get(query.activityId)?.evidence?.evidencePage;
  if (!page) return;
  const nextPage = [page.samples?.nextPage, page.exclusions?.nextPage].filter(Number.isInteger).sort((left, right) => left - right)[0];
  if (!nextPage) return;
  const nextCursor = encodeCursor({ v: 1, kind: "forecast-evidence", basis: query.articleBasis ?? "strict", activityId: query.activityId,
    range: { horizon: query.horizon, language: query.language }, horizon: query.horizon,
    filter: forecastFilter(query), versions, cutAt: cutAt.toISOString(), position: { page: nextPage, limit: page.limit } }, cursorKey);
  page.nextCursor = nextCursor;
  if (page.samples?.nextPage) page.samples.nextCursor = nextCursor;
  if (page.exclusions?.nextPage) page.exclusions.nextCursor = nextCursor;
}

function initialEvidenceCursor(query, versions, cutAt, cursorKey) {
  return encodeCursor({ v: 1, kind: "forecast-cut", basis: query.articleBasis ?? "strict",
    range: { horizon: query.horizon, language: query.language }, horizon: query.horizon,
    filter: forecastFilter(query), versions, cutAt: cutAt.toISOString(), position: { page: 1, limit: 100 } }, cursorKey);
}

function value(field) {
  return field?.stringValue ?? field?.longValue ?? field?.doubleValue ?? field?.booleanValue ?? null;
}

function send(statusCode, body, headers = {}) {
  return { statusCode, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "private, no-store", ...headers },
    body: body === undefined ? "" : JSON.stringify(body) };
}

function evidenceBounds(baselines) {
  let startDate;
  let endDate;
  for (const { evidence } of baselines.values()) {
    for (const sample of evidence?.samples ?? []) {
      if (sample.startDate && (!startDate || sample.startDate < startDate)) startDate = sample.startDate;
      if (sample.endDate && (!endDate || sample.endDate > endDate)) endDate = sample.endDate;
    }
    if (evidence?.startDate && (!startDate || evidence.startDate < startDate)) startDate = evidence.startDate;
    if (evidence?.endDate && (!endDate || evidence.endDate > endDate)) endDate = evidence.endDate;
  }
  return { startDate: startDate ?? null, endDate: endDate ?? null };
}

function compactEvidence(evidence) {
  if (!evidence || typeof evidence !== "object" || Array.isArray(evidence)) return evidence;
  const { samples, exclusions, pathEvidence, qualifications, rateExclusions, arrivals, ...summary } = evidence;
  if (summary.measured?.evidence) summary.measured = { ...summary.measured, evidence: compactEvidence(summary.measured.evidence) };
  return summary;
}

function compactForecastResult(result, selectedActivityId) {
  if (!Array.isArray(result?.activities)) return result;
  const results = [];
  const activities = result.activities.map((activity) => {
    const canonical = activity.forecast?.result;
    const canonicalResults = Array.isArray(activity.forecast?.results)
      ? activity.forecast.results : canonical ? [canonical] : [];
    results.push(...canonicalResults);
    const forecastValue = activity.forecast;
    // Result values and efficiency live once in the comparison result list.
    // Activities retain a reference so existing Forecast consumers can still
    // identify the selected result without reconstructing it locally.
    const forecastWithoutResult = forecastValue && typeof forecastValue === "object"
      ? Object.fromEntries(Object.entries(forecastValue).filter(([key]) => key !== "result" && key !== "results" && key !== "efficiency"))
      : forecastValue;
    const compactActivity = { ...activity,
      ...(forecastWithoutResult ? { forecast: {
        ...forecastWithoutResult,
        ...(canonical ? { resultRef: { resultId: canonical.resultId } } : {})
      } } : {}) };
    if (canonicalResults.length && compactActivity.forecast) {
      const refs = new Map(canonicalResults.map((item) => [item.resultId, { resultRef: { resultId: item.resultId } }]));
      const reach = canonicalResults.find((item) => item.metric === "reach");
      const people = canonicalResults.find((item) => item.metric === "new-people");
      const growth = canonicalResults.filter((item) => item.metric === "growth");
      if (reach) compactActivity.forecast.reach = refs.get(reach.resultId);
      if (people) compactActivity.forecast.newPeople = refs.get(people.resultId);
      if (growth.length) compactActivity.forecast.growth = Object.fromEntries(growth.map((item) => [item.destination, refs.get(item.resultId)]));
      if (canonical) {
        compactActivity.forecast.resultRef = { resultId: canonical.resultId };
      }
      delete compactActivity.effortHours;
    }
    if (compactActivity.baseline?.evidence && (!selectedActivityId || activity.id !== selectedActivityId)) compactActivity.baseline = {
      ...compactActivity.baseline, evidence: compactEvidence(compactActivity.baseline.evidence)
    };
    return compactActivity;
  });
  const { ranking: _legacyRanking, rankingRefs: _legacyRankingRefs, ...candidateResult } = result;
  return { ...candidateResult, activities, results };
}

async function configPages(read, sql) {
  const result = [];
  for (let offset = 0; offset < maxConfigRows; offset += pageSize) {
    const page = await read(`${sql} LIMIT ${pageSize} OFFSET ${offset}`);
    result.push(...page);
    if (page.length < pageSize) return result;
  }
  throw new Error("Forecast configuration exceeded its row bound");
}

async function loadConfig(read, table) {
  const [[configRevision, dataRevision] = []] = await read(
    `SELECT config_revision, data_revision FROM ${table("catalog_state")} WHERE singleton = true`);
  if (!configRevision) throw new Error("Forecast configuration unavailable");
  const sourceRows = await configPages(read,
    `SELECT source_id, language, selector FROM ${table("source_config")} WHERE active ORDER BY ordinal, source_id`);
  const referenceRows = await configPages(read,
    `SELECT kind, payload FROM ${table("config_reference")} WHERE active ORDER BY kind, ordinal, reference_id`);
  const sources = sourceRows.map(([id, language, selector]) => ({ id, language, selector: JSON.parse(selector) }));
  const references = Object.assign(Object.create(null), {
    talks: [], deliveries: [], recordings: [], books: [], courses: [], activities: [], assumptions: [], effort: []
  });
  let settings;
  for (const [kind, payload] of referenceRows) {
    const row = JSON.parse(payload);
    if (kind === "measurement") settings = row;
    else references[kind]?.push(row);
  }
  return { versions: { configRevision, dataRevision: Number(dataRevision), calculationVersion: CALCULATION_VERSION },
    ...forecastInputsFromCatalog(references, sources, settings) };
}

function budgetFor(context) {
  const started = performance.now();
  return () => Math.floor(Math.min(requestBudgetMs - (performance.now() - started),
    context?.getRemainingTimeInMillis?.() ?? requestBudgetMs));
}

export function createAudienceForecastHandler({ dataApi, now = () => new Date(), schema = "audience_catalog", onError,
  cursorKey = cursorKeyFromEnvironment() } = {}) {
  if (typeof dataApi !== "function" || !/^[a-z_][a-z0-9_]*$/u.test(schema)) throw new Error("Invalid forecast reader");
  const table = (name) => `"${schema}"."${name}"`;

  return async function handler(event, context) {
    const method = event?.requestContext?.http?.method ?? event?.httpMethod;
    if (method !== "GET" && method !== "HEAD") return send(405, { error: "method-not-allowed" }, { Allow: "GET, HEAD" });
    let query = forecast.requestCandidateForecast(event);
    if (!query) return send(400, { error: "invalid-forecast-query" });
    if ((query.activityId !== undefined || query.evidencePage !== undefined || query.evidenceLimit !== undefined) &&
        !query.evidenceCursor && (!query.expected || query.evidencePage !== undefined && query.evidencePage > 1) ||
        query.evidenceCursor && query.evidencePage !== undefined) return send(400, { error: "invalid-forecast-query" });
    if (query.evidenceCursor) {
      const cursor = decodeCursor(query.evidenceCursor, cursorKey);
      if (!cursor) return send(400, { error: "invalid-forecast-cursor" });
      try { query = validateForecastCursor(query, cursor); }
      catch (error) { return send(error.statusCode ?? 409, { error: error.code ?? "forecast-changed" }); }
    } else if (query.activityId) {
      query.evidencePage ??= 1;
      query.evidenceLimit ??= 100;
    }
    if (method === "HEAD") return send(200);

    const remaining = budgetFor(context);
    const call = async (operation, input, reserve = cleanupReserveMs) => {
      const available = remaining() - reserve;
      if (available <= 0) throw new ForecastDeadline("Forecast deadline reached");
      const abortSignal = AbortSignal.timeout(available);
      try {
        return await dataApi(operation, input, { abortSignal });
      } catch (error) {
        const isBodyReset = error?.code === "ECONNRESET" && error?.$metadata?.httpStatusCode === 200;
        const isAbort = error?.name === "AbortError" || error?.name === "TimeoutError" || error === abortSignal.reason || isBodyReset;
        if (!abortSignal.aborted || !isAbort) throw error;
        throw new ForecastDeadline("Forecast transport deadline reached", error);
      }
    };
    let transactionId;
    let resuming = false;
    const rollback = async () => {
      if (!transactionId) return;
      try { await call("RollbackTransaction", { transactionId }, 50); } catch { /* Data API may already have closed it */ }
    };
    const retryResponse = () => send(503, { error: resuming ? "database-resuming" : "database-busy" }, { "Retry-After": "2" });
    try {
      let backoff = 1000;
      while (transactionId === undefined) {
        try {
          ({ transactionId } = await call("BeginTransaction", {}));
          if (!transactionId) throw new Error("Forecast transaction unavailable");
        } catch (error) {
          // A browser retry can reach Data API while the writer is still waking
          // and see a throttle before it sees any resume signal of its own.
          const wakeSignal = error.name === "DatabaseResumingException";
          if (!wakeSignal && error.name !== "ThrottlingException") throw error;
          resuming ||= wakeSignal;
          if (remaining() <= backoff + cleanupReserveMs + queryBudgetAfterResumeMs) {
            return retryResponse();
          }
          await sleep(backoff);
          backoff = Math.min(backoff * 2, 5000);
        }
      }
      if (resuming && remaining() <= cleanupReserveMs + queryBudgetAfterResumeMs) {
        throw new ForecastDeadline("Forecast deadline reached after resume");
      }

      const execute = (sql, parameters = []) => call("ExecuteStatement", { transactionId, sql, parameters });
      await execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
      let configuredStatementTimeoutMs = 0;
      const safeStatementRemaining = () => Math.floor(remaining() - cleanupReserveMs - statementTransportReserveMs);
      const statementBudget = () => safeStatementRemaining() - statementSetupReserveMs;
      const ensureStatementTimeout = async () => {
        const safeRemaining = safeStatementRemaining();
        if (configuredStatementTimeoutMs > 0 && configuredStatementTimeoutMs <= safeRemaining) return;
        const available = statementBudget();
        if (available <= 0) throw new ForecastDeadline("Forecast deadline reached");
        await execute(`SET LOCAL statement_timeout = ${available}`);
        configuredStatementTimeoutMs = available;
        // The setup reserve absorbs ordinary SET latency. If it was consumed,
        // close without starting a read whose server timeout is no longer safe.
        if (configuredStatementTimeoutMs > safeStatementRemaining()) {
          throw new ForecastDeadline("Forecast deadline reached while configuring statement timeout");
        }
      };
      const read = async (sql, parameters) => {
        // Data API transport abort may precede server-side cancellation. Set a
        // timeout safe for this statement before every read whose remaining
        // request budget has fallen below the previous setting.
        await ensureStatementTimeout();
        if (configuredStatementTimeoutMs > safeStatementRemaining()) {
          throw new ForecastDeadline("Forecast deadline reached while starting statement");
        }
        let result;
        try {
          result = await execute(sql, parameters);
        } catch (error) {
          if (error?.name === "StatementTimeoutException") {
            throw new ForecastDeadline("Forecast SQL statement deadline reached", error);
          }
          throw error;
        }
        if (!Array.isArray(result?.records)) throw new Error("Forecast read did not return rows");
        return result.records.map((row) => row.map(value));
      };
      const { configuration, owner, versions } = await loadConfig(read, table);
      if (query.expected && (versions.configRevision !== query.expected.configRevision ||
          versions.dataRevision !== query.expected.dataRevision ||
          versions.calculationVersion !== query.expected.calculationVersion)) {
        await call("CommitTransaction", { transactionId });
        transactionId = undefined;
        return send(409, { error: "forecast-changed" });
      }
      const catalogActivities = forecast.forecastActivities(owner, configuration);
      const surfaces = [...new Set(catalogActivities.map(({ surface }) => surface))].sort();
      const activities = catalogActivities.filter((activity) =>
        (!query.surface || activity.surface === query.surface) && (query.language === "all" || activity.language === query.language) &&
        (!query.activityId || activity.id === query.activityId));
      const cutAt = query.cutAt ? new Date(query.cutAt) : now();
      // Custom activities use owner assumptions, not article or attendance samples.
      // Preserve the single selected row for the evidence cursor contract.
      const evidenceActivities = query.activityId ? activities : activities.filter(activity => activity.type !== "custom");
      const inputs = { read, table, activities: evidenceActivities, configuration, owner, horizon: query.horizon, now: cutAt,
        requestedDestination: query.destination };
      const { baselines, observedAssumptions, windows } = await readForecastBaselines({ ...inputs, articleBasis: query.articleBasis ?? "strict",
        evidencePage: query.evidencePage, evidenceLimit: query.evidenceLimit });
      const attendance = await readAttendanceBaselines(inputs);
      for (const [activity, baseline] of attendance) baselines.set(activity, baseline);
      // Arrival evidence is only exposed on an explicitly selected detail
      // response. Summary responses compact it away and never use it for
      // forecast arithmetic, so avoid issuing the bounded arrival query for
      // every action in the comparison universe.
      if (query.activityId) {
        for (const [activity, destinations] of await readForecastArrivals({ ...inputs, windows })) {
          if (!destinations.size) continue;
          const targets = new Set(windows.filter((window) => window.activityId === activity)
            .flatMap((window) => window.activityIds ?? [window.activityId]));
          for (const target of targets) if (baselines.get(target)) baselines.get(target).evidence.arrivals = [...destinations.values()];
        }
      }
      attachEvidenceCursor(baselines, query, versions, cutAt, cursorKey);
      await call("CommitTransaction", { transactionId });
      transactionId = undefined;
      const result = forecast.calculateForecast({ query, activities, owner, baselines, observedAssumptions });
      const otherSort = query.sort === "total" ? "per-hour" : "total";
      const otherRanking = forecast.rankForecast(result.activities, { ...query, sort: otherSort });
      const responseResult = compactForecastResult(result, query.activityId);
      const rankingRefs = {
        [query.sort]: result.rankingRefs ?? forecast.rankingReferences(result.ranking ?? []),
        [otherSort]: forecast.rankingReferences(otherRanking)
      };
      return send(200, { query, ...responseResult, versions, surfaces, cutAt: cutAt.toISOString(),
        ...(query.activityId ? {} : { forecastEvidenceCursor: initialEvidenceCursor(query, versions, cutAt, cursorKey) }),
        evidenceBounds: evidenceBounds(baselines), rankings: rankingRefs });
    } catch (error) {
      await rollback();
      if (error.code === "forecast-changed") return send(409, { error: "forecast-changed" });
      if (error.code === "invalid-forecast-cursor") return send(400, { error: "invalid-forecast-cursor" });
      if (error.name === "ThrottlingException" || error instanceof ForecastDeadline) return retryResponse();
      try { onError?.(error); } catch { /* Reporting must not change the private error response. */ }
      return send(500, { error: "forecast-unavailable" });
    }
  };
}
