import assert from "node:assert/strict";
import test from "node:test";

const forecastQuery = { horizon: "365", surface: "personal-site", language: "es", metric: "reach", sort: "per-hour" };

function request(method = "GET", query = forecastQuery, rawQueryString = new URLSearchParams(query).toString()) {
  return {
    version: "2.0",
    rawPath: "/api/audience/forecast",
    rawQueryString,
    queryStringParameters: query,
    requestContext: { http: { method } }
  };
}

async function createHandler(options) {
  const { createAudienceForecastHandler } = await import("../infra/audience-sql-forecast.mjs");
  return createAudienceForecastHandler(options);
}

function responseHeaders(response) {
  return new Headers(response.headers);
}

test("the candidate forecast refuses writes and ambiguous filters before contacting the database", async () => {
  let calls = 0;
  const forecast = await createHandler({ dataApi: async () => { calls += 1; } });
  const badRequests = [
    request("GET", { ...forecastQuery, horizon: "90" }),
    request("GET", { ...forecastQuery, metric: "growth" }),
    request("GET", { ...forecastQuery, language: "unknown" }),
    request("GET", forecastQuery, `${new URLSearchParams(forecastQuery)}&surface=talks`)
  ];
  for (const event of badRequests) assert.equal((await forecast(event)).statusCode, 400);
  assert.equal((await forecast(request("PUT"))).statusCode, 405);
  assert.equal(calls, 0);
});

test("a forecast with a nearly exhausted request budget signals resume without returning data", async () => {
  let begins = 0;
  let remaining = 30_000;
  const forecast = await createHandler({
    async dataApi(operation) {
      assert.equal(operation, "BeginTransaction");
      begins += 1;
      remaining = 100;
      throw Object.assign(new Error("Private connection details"), { name: "DatabaseResumingException" });
    }
  });
  const response = await forecast(request(), { getRemainingTimeInMillis: () => remaining });
  assert.equal(response.statusCode, 503);
  const headers = responseHeaders(response);
  assert.match(headers.get("Cache-Control") ?? "", /\bno-store\b/u);
  assert.match(headers.get("Retry-After") ?? "", /^[1-9]\d*$/u);
  assert.deepEqual(JSON.parse(response.body), { error: "database-resuming" });
  assert.equal(begins, 1, "do not start another transaction in the exhausted budget");
});

test("a failed forecast rolls its read transaction back and distinguishes a permanent error from resume", async () => {
  const ended = [];
  let statements = 0;
  const forecast = await createHandler({
    async dataApi(operation, input) {
      if (operation === "BeginTransaction") return { transactionId: "fixture-forecast-transaction" };
      assert.equal(input.transactionId, "fixture-forecast-transaction");
      if (["CommitTransaction", "RollbackTransaction"].includes(operation)) {
        ended.push(operation);
        return {};
      }
      assert.equal(operation, "ExecuteStatement");
      statements += 1;
      if (statements === 1) return { records: [] };
      throw new Error("Credentials and statement details must stay private");
    }
  });
  const response = await forecast(request(), { getRemainingTimeInMillis: () => 30_000 });
  assert.equal(response.statusCode, 500);
  assert.equal(responseHeaders(response).get("Retry-After"), null);
  assert.doesNotMatch(response.body, /credentials|statement details|database-resuming/iu);
  assert.deepEqual(ended, ["RollbackTransaction"]);
});

test("the forecast cancels a stalled transport and closes the read transaction within the request budget", { timeout: 6000 }, async () => {
  const transactions = [];
  let statements = 0;
  let cancelled = false;
  const forecast = await createHandler({
    async dataApi(operation, input, { abortSignal } = {}) {
      if (operation === "BeginTransaction") return { transactionId: "stalled-forecast-transaction" };
      assert.equal(input.transactionId, "stalled-forecast-transaction");
      if (operation === "RollbackTransaction" || operation === "CommitTransaction") {
        assert.equal(abortSignal?.aborted ?? false, false, "cleanup has time after the query abort");
        transactions.push(operation);
        return {};
      }
      assert.equal(operation, "ExecuteStatement");
      statements += 1;
      if (statements === 1) return { records: [] };
      assert.ok(abortSignal instanceof AbortSignal, "the actual SDK call is cancellable");
      await new Promise((_, reject) => {
        const abort = () => {
          cancelled = true;
          reject(new DOMException("Private statement details", "AbortError"));
        };
        if (abortSignal.aborted) abort();
        else abortSignal.addEventListener("abort", abort, { once: true });
      });
    }
  });
  const budget = 5000;
  const started = performance.now();
  const keepAlive = setTimeout(() => {}, budget);
  let response;
  try {
    response = await forecast(request(), { getRemainingTimeInMillis: () => Math.max(0, budget - (performance.now() - started)) });
  } finally {
    clearTimeout(keepAlive);
  }
  assert.ok(performance.now() - started < budget, "the caller receives the failure before its deadline");
  assert.equal(cancelled, true);
  assert.deepEqual(transactions, ["RollbackTransaction"]);
  assert.ok(response.statusCode >= 500 && response.statusCode <= 599);
  assert.doesNotMatch(response.body, /private statement details|database-resuming/iu);
});
