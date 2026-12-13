import { setTimeout as sleep } from "node:timers/promises";
import forecast from "./audience-forecast.cjs";
import { forecastInputsFromCatalog } from "./audience-catalog-validation.mjs";
import { readForecastBaselines } from "./audience-sql-forecast-cohorts.mjs";
import { readAttendanceBaselines } from "./audience-sql-forecast-observations.mjs";
import { readForecastArrivals } from "./audience-sql-forecast-arrivals.mjs";

const requestBudgetMs = 30_000;
const cleanupReserveMs = 750;
// The full-year comparison took up to 17.6 s with an already awake writer.
const queryBudgetAfterResumeMs = 18_000;
const maxStatementMs = 5_000;
const pageSize = 80;
const maxConfigRows = 10_000;
const calculationVersion = 1;

class ForecastDeadline extends Error {}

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
  return { versions: { configRevision, dataRevision: Number(dataRevision), calculationVersion },
    ...forecastInputsFromCatalog(references, sources, settings) };
}

function budgetFor(context) {
  const started = performance.now();
  return () => Math.floor(Math.min(requestBudgetMs - (performance.now() - started),
    context?.getRemainingTimeInMillis?.() ?? requestBudgetMs));
}

export function createAudienceForecastHandler({ dataApi, now = () => new Date(), schema = "audience_catalog", onError } = {}) {
  if (typeof dataApi !== "function" || !/^[a-z_][a-z0-9_]*$/u.test(schema)) throw new Error("Invalid forecast reader");
  const table = (name) => `"${schema}"."${name}"`;

  return async function handler(event, context) {
    const method = event?.requestContext?.http?.method ?? event?.httpMethod;
    if (method !== "GET" && method !== "HEAD") return send(405, { error: "method-not-allowed" }, { Allow: "GET, HEAD" });
    const query = forecast.requestForecast(event);
    if (!query) return send(400, { error: "invalid-forecast-query" });
    if (method === "HEAD") return send(200);

    const remaining = budgetFor(context);
    const call = (operation, input, reserve = cleanupReserveMs) => {
      const available = remaining() - reserve;
      if (available <= 0) throw new ForecastDeadline("Forecast deadline reached");
      return dataApi(operation, input, { abortSignal: AbortSignal.timeout(available) });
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
      const statementMs = Math.min(maxStatementMs, remaining() - cleanupReserveMs - 250);
      if (statementMs <= 0) throw new ForecastDeadline("Forecast deadline reached");
      await execute(`SET LOCAL statement_timeout = ${statementMs}`);
      const read = async (sql, parameters) => {
        // Data API transport abort may precede server-side cancellation. Start
        // a read only while PostgreSQL itself can still time it out safely.
        if (remaining() <= statementMs + cleanupReserveMs) throw new ForecastDeadline("Forecast deadline reached");
        const result = await execute(sql, parameters);
        if (!Array.isArray(result?.records)) throw new Error("Forecast read did not return rows");
        return result.records.map((row) => row.map(value));
      };
      const { configuration, owner, versions } = await loadConfig(read, table);
      const catalogActivities = forecast.forecastActivities(owner, configuration);
      const surfaces = [...new Set(catalogActivities.map(({ surface }) => surface))].sort();
      const activities = catalogActivities.filter((activity) =>
        (!query.surface || activity.surface === query.surface) && (query.language === "all" || activity.language === query.language));
      const cutAt = now();
      const inputs = { read, table, activities, configuration, horizon: query.horizon, now: cutAt };
      const { baselines, observedAssumptions, windows } = await readForecastBaselines(inputs);
      const attendance = await readAttendanceBaselines(inputs);
      for (const [activity, baseline] of attendance) baselines.set(activity, baseline);
      for (const [activity, destinations] of await readForecastArrivals({ ...inputs, windows })) {
        if (destinations.size) baselines.get(activity).evidence.arrivals = [...destinations.values()];
      }
      await call("CommitTransaction", { transactionId });
      transactionId = undefined;
      const result = forecast.calculateForecast({ query, activities, owner, baselines, observedAssumptions });
      const otherSort = query.sort === "total" ? "per-hour" : "total";
      return send(200, { query, ...result, versions, surfaces, cutAt: cutAt.toISOString(), evidenceBounds: evidenceBounds(baselines), rankings: {
        [query.sort]: result.ranking, [otherSort]: forecast.rankForecast(result.activities, { ...query, sort: otherSort })
      } });
    } catch (error) {
      await rollback();
      if (error.name === "ThrottlingException" || (resuming && (
        error instanceof ForecastDeadline || ["AbortError", "TimeoutError"].includes(error.name)
          && remaining() <= cleanupReserveMs + 100
      ))) return retryResponse();
      try { onError?.(error); } catch { /* Reporting must not change the private error response. */ }
      return send(500, { error: "forecast-unavailable" });
    }
  };
}
