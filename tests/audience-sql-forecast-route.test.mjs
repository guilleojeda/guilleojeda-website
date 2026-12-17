import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { encodeCursor } from "../infra/audience-history-queries.mjs";

const require = createRequire(import.meta.url);
const { requestCandidateForecast, requestForecast } = require("../infra/audience-forecast.cjs");

const forecastQuery = { horizon: "365", surface: "personal-site", language: "es", metric: "reach", sort: "per-hour" };
const forecastVersions = { configRevision: "a".repeat(40), dataRevision: "7", calculationVersion: "2" };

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

test("the operative forecast parser rejects candidate-only article basis and evidence selectors", () => {
  const event = request("GET", { ...forecastQuery, ...forecastVersions, articleBasis: "estimated", activityId: "article:personal-site:en" });
  assert.equal(requestForecast(event), null);
  const candidate = requestCandidateForecast(event);
  assert.equal(candidate.articleBasis, "estimated");
  assert.equal(candidate.activityId, "article:personal-site:en");
  assert.equal(candidate.evidencePage, undefined);
});

test("forecast evidence cursors are portable across handlers and stale cuts stop before aggregation", async () => {
  const key = Buffer.from("forecast-cursor-key-01234567890123456789");
  const filter = { horizon: 365, language: "es", metric: "reach", sort: "per-hour", surface: "personal-site", destination: null };
  const token = encodeCursor({ v: 1, kind: "forecast-evidence", basis: "strict", activityId: "article:personal-site:en",
    range: { horizon: 365, language: "es" }, horizon: 365, filter,
    versions: { configRevision: "a".repeat(40), dataRevision: 7, calculationVersion: 2 }, cutAt: "2027-01-01T12:00:00.000Z",
    position: { page: 2, limit: 100 } }, key);
  const makeReader = (operations) => async (operation, input) => {
    operations.push({ operation, sql: input?.sql ?? "" });
    if (operation === "BeginTransaction") return { transactionId: "forecast-cursor" };
    if (operation === "CommitTransaction" || operation === "RollbackTransaction") return {};
    if (input?.sql?.startsWith("SET ")) return { records: [] };
    if (input?.sql?.includes('"catalog_state"')) return { records: [[{ stringValue: "b".repeat(40) }, { longValue: 8 }]] };
    return { records: [] };
  };
  const event = request("GET", { ...forecastQuery, activityId: "article:personal-site:en", evidenceCursor: token });
  for (const operations of [[], []]) {
    const handler = await createHandler({ dataApi: makeReader(operations), cursorKey: key });
    const response = await handler(event);
    assert.equal(response.statusCode, 409);
    assert.deepEqual(JSON.parse(response.body), { error: "forecast-changed" });
    assert.ok(operations.some(({ operation }) => operation === "CommitTransaction"));
    assert.equal(operations.some(({ sql }) => sql.includes("publication")), false, "stale cursor stops before cohort aggregation");
  }
  let calls = 0;
  const invalid = await (await createHandler({ cursorKey: key, dataApi: async () => { calls += 1; } }))(
    request("GET", { ...forecastQuery, activityId: "article:personal-site:en", evidenceCursor: `${token}tampered` }));
  assert.equal(invalid.statusCode, 400);
  assert.equal(calls, 0, "tampered cursor is rejected before SQL");
});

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

test("a forecast that is resuming treats subsequent Data API throttling as retryable", async () => {
  let begins = 0;
  let remaining = 30_000;
  const forecast = await createHandler({
    async dataApi(operation) {
      assert.equal(operation, "BeginTransaction");
      begins += 1;
      if (begins === 1) throw Object.assign(new Error("database is still waking"), { name: "DatabaseResumingException" });
      remaining = 1_000;
      throw Object.assign(new Error("Data API request was throttled"), { name: "ThrottlingException" });
    }
  });
  const response = await forecast(request(), { getRemainingTimeInMillis: () => remaining });
  assert.equal(begins, 2);
  assert.equal(response.statusCode, 503);
  assert.equal(responseHeaders(response).get("Retry-After"), "2");
  assert.deepEqual(JSON.parse(response.body), { error: "database-resuming" });
});

test("a forecast recognizes when a resumed database leaves too little time for the query", async () => {
  let remaining = 30_000;
  let began = false;
  const operations = [];
  const forecast = await createHandler({
    async dataApi(operation) {
      operations.push(operation);
      if (operation === "RollbackTransaction") return {};
      assert.equal(operation, "BeginTransaction");
      if (!began) {
        began = true;
        throw Object.assign(new Error("database is still waking"), { name: "DatabaseResumingException" });
      }
      remaining = 1_000;
      return { transactionId: "late-resume" };
    }
  });
  const response = await forecast(request(), { getRemainingTimeInMillis: () => remaining });
  assert.deepEqual(operations, ["BeginTransaction", "BeginTransaction", "RollbackTransaction"]);
  assert.equal(response.statusCode, 503);
  assert.equal(responseHeaders(response).get("Retry-After"), "2");
  assert.deepEqual(JSON.parse(response.body), { error: "database-resuming" });
});

test("a forecast can start after an initial throttle on a fresh browser request", async () => {
  const operations = [];
  const forecast = await createHandler({
    async dataApi(operation, { sql }) {
      operations.push(operation);
      if (operations.length === 1) throw Object.assign(new Error("Data API request was throttled"), { name: "ThrottlingException" });
      if (operation === "BeginTransaction") return { transactionId: "resumed-before-retry" };
      if (sql?.includes('"catalog_state"')) return { records: [[{ stringValue: "test-revision" }, { longValue: 1 }]] };
      return { records: [] };
    }
  });
  const response = await forecast(request());
  assert.equal(response.statusCode, 200);
  assert.equal(JSON.parse(response.body).versions.configRevision, "test-revision");
  assert.deepEqual(operations.slice(0, 2), ["BeginTransaction", "BeginTransaction"]);
  assert.equal(operations.at(-1), "CommitTransaction");
});

test("a fresh browser retry keeps recovering from persistent initial throttling without calling it database resume", async () => {
  const forecast = await createHandler({
    async dataApi(operation) {
      assert.equal(operation, "BeginTransaction");
      throw Object.assign(new Error("Data API request was throttled"), { name: "ThrottlingException" });
    }
  });
  const response = await forecast(request(), { getRemainingTimeInMillis: () => 19_000 });
  assert.equal(response.statusCode, 503);
  assert.equal(responseHeaders(response).get("Retry-After"), "2");
  assert.deepEqual(JSON.parse(response.body), { error: "database-busy" });
});

test("a forecast rolls back a throttled read before asking the browser to retry", async () => {
  const operations = [];
  const forecast = await createHandler({
    async dataApi(operation) {
      operations.push(operation);
      if (operation === "BeginTransaction") return { transactionId: "throttled-read" };
      if (operation === "ExecuteStatement") throw Object.assign(new Error("Data API request was throttled"), { name: "ThrottlingException" });
      return {};
    }
  });
  const response = await forecast(request());
  assert.deepEqual(operations, ["BeginTransaction", "ExecuteStatement", "RollbackTransaction"]);
  assert.equal(response.statusCode, 503);
  assert.equal(responseHeaders(response).get("Retry-After"), "2");
  assert.deepEqual(JSON.parse(response.body), { error: "database-busy" });
});

test("a read that reaches its budget after a wake signal rolls back and preserves resume recovery", async () => {
  let remaining = 30_000;
  const operations = [];
  const forecast = await createHandler({
    async dataApi(operation, { sql }) {
      operations.push(operation);
      if (operations.length === 1) throw Object.assign(new Error("database is still waking"), { name: "DatabaseResumingException" });
      if (operation === "BeginTransaction") return { transactionId: "resumed-read" };
      if (sql?.startsWith("SET LOCAL")) remaining = 700;
      return { records: [] };
    }
  });
  const response = await forecast(request(), { getRemainingTimeInMillis: () => remaining });
  assert.equal(response.statusCode, 503);
  assert.deepEqual(JSON.parse(response.body), { error: "database-resuming" });
  assert.deepEqual(operations.slice(0, 2), ["BeginTransaction", "BeginTransaction"]);
  assert.equal(operations.at(-1), "RollbackTransaction");
  assert.ok(operations.slice(2, -1).every((operation) => operation === "ExecuteStatement"));
});

test("a resumed forecast can finish safe reads after its budget drops below the resume admission threshold", async () => {
  let begins = 0;
  let remaining = 30_000;
  let catalogReads = 0;
  const forecast = await createHandler({
    async dataApi(operation, input) {
      if (operation === "BeginTransaction") {
        begins += 1;
        if (begins === 1) throw Object.assign(new Error("database is still waking"), { name: "DatabaseResumingException" });
        return { transactionId: "resumed-safe-reads" };
      }
      if (operation === "RollbackTransaction" || operation === "CommitTransaction") return {};
      assert.equal(operation, "ExecuteStatement");
      const sql = input?.sql ?? "";
      if (sql.includes('"catalog_state"')) {
        catalogReads += 1;
        if (catalogReads === 1) remaining = 6_000;
        return { records: [[{ stringValue: "resumed-safe-revision" }, { longValue: 1 }]] };
      }
      return { records: [] };
    }
  });
  const response = await forecast(request(), { getRemainingTimeInMillis: () => remaining });
  assert.equal(response.statusCode, 200, response.body);
  assert.equal(begins, 2);
  assert.ok(catalogReads >= 1);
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

test("a PostgreSQL timeout from a handler-bounded read is retryable without a prior resume signal", async () => {
  const operations = [];
  const forecast = await createHandler({
    async dataApi(operation, input) {
      operations.push([operation, input?.sql ?? ""]);
      if (operation === "BeginTransaction") return { transactionId: "derived-timeout" };
      if (operation === "RollbackTransaction" || operation === "CommitTransaction") return {};
      if (input.sql.startsWith("SET LOCAL statement_timeout")) return { records: [] };
      if (input.sql.includes('"catalog_state"')) {
        throw Object.assign(new Error("server timeout detail"), { name: "StatementTimeoutException" });
      }
      return { records: [] };
    }
  });
  const response = await forecast(request(), { getRemainingTimeInMillis: () => 30_000 });
  assert.equal(response.statusCode, 503);
  assert.deepEqual(JSON.parse(response.body), { error: "database-busy" });
  assert.equal(operations.at(-1)?.[0], "RollbackTransaction");
});

test("a timeout before a handler-bounded read remains a private server error", async () => {
  const forecast = await createHandler({
    async dataApi(operation, input) {
      if (operation === "BeginTransaction") return { transactionId: "foreign-timeout" };
      if (operation === "RollbackTransaction" || operation === "CommitTransaction") return {};
      if (input.sql.startsWith("SET LOCAL statement_timeout")) {
        throw Object.assign(new Error("setup timeout detail"), { name: "StatementTimeoutException" });
      }
      return { records: [] };
    }
  });
  const response = await forecast(request(), { getRemainingTimeInMillis: () => 30_000 });
  assert.equal(response.statusCode, 500);
  assert.deepEqual(JSON.parse(response.body), { error: "forecast-unavailable" });
});

test("an unrelated timeout error during a read remains a private server error", async () => {
  const forecast = await createHandler({
    async dataApi(operation, input) {
      if (operation === "BeginTransaction") return { transactionId: "foreign-read-timeout" };
      if (operation === "RollbackTransaction" || operation === "CommitTransaction") return {};
      if (input.sql.includes('"catalog_state"')) throw Object.assign(new Error("foreign timeout"), { name: "TimeoutError" });
      return { records: [] };
    }
  });
  const response = await forecast(request(), { getRemainingTimeInMillis: () => 30_000 });
  assert.equal(response.statusCode, 500);
  assert.deepEqual(JSON.parse(response.body), { error: "forecast-unavailable" });
});

test("an external deadline code is not treated as a handler-owned budget expiry", async () => {
  const forecast = await createHandler({
    async dataApi(operation, input) {
      if (operation === "BeginTransaction") return { transactionId: "foreign-deadline" };
      if (operation === "RollbackTransaction" || operation === "CommitTransaction") return {};
      if (input.sql.includes('"catalog_state"')) {
        throw Object.assign(new Error("foreign deadline"), { code: "forecast-deadline" });
      }
      return { records: [] };
    }
  });
  const response = await forecast(request(), { getRemainingTimeInMillis: () => 30_000 });
  assert.equal(response.statusCode, 500);
  assert.deepEqual(JSON.parse(response.body), { error: "forecast-unavailable" });
});

test("a permanent provider error after the handler signal expires remains private", async () => {
  const forecast = await createHandler({
    async dataApi(operation, input, { abortSignal } = {}) {
      if (operation === "BeginTransaction") return { transactionId: "late-provider-error" };
      if (operation === "RollbackTransaction" || operation === "CommitTransaction") return {};
      if (input.sql.includes('"catalog_state"')) {
        await new Promise((resolve) => {
          if (abortSignal.aborted) resolve();
          else abortSignal.addEventListener("abort", resolve, { once: true });
        });
        throw new Error("provider access denied after transport deadline");
      }
      return { records: [] };
    }
  });
  const response = await forecast(request(), { getRemainingTimeInMillis: () => 4_600 });
  assert.equal(response.statusCode, 500);
  assert.deepEqual(JSON.parse(response.body), { error: "forecast-unavailable" });
});

test("a body connection reset after the handler signal expires is retryable", async () => {
  const forecast = await createHandler({
    async dataApi(operation, input, { abortSignal } = {}) {
      if (operation === "BeginTransaction") return { transactionId: "body-reset" };
      if (operation === "RollbackTransaction" || operation === "CommitTransaction") return {};
      if (input.sql.includes('"catalog_state"')) {
        await new Promise((resolve) => {
          if (abortSignal.aborted) resolve();
          else abortSignal.addEventListener("abort", resolve, { once: true });
        });
        throw Object.assign(new Error("body destroyed by handler signal"), {
          code: "ECONNRESET",
          $metadata: { httpStatusCode: 200 }
        });
      }
      return { records: [] };
    }
  });
  const response = await forecast(request(), { getRemainingTimeInMillis: () => 4_600 });
  assert.equal(response.statusCode, 503);
  assert.deepEqual(JSON.parse(response.body), { error: "database-busy" });
});

test("a connection reset before the handler signal expires remains private", async () => {
  const forecast = await createHandler({
    async dataApi(operation, input) {
      if (operation === "BeginTransaction") return { transactionId: "early-body-reset" };
      if (operation === "RollbackTransaction" || operation === "CommitTransaction") return {};
      if (input.sql.includes('"catalog_state"')) {
        throw Object.assign(new Error("unrelated body reset"), {
          code: "ECONNRESET",
          $metadata: { httpStatusCode: 200 }
        });
      }
      return { records: [] };
    }
  });
  const response = await forecast(request(), { getRemainingTimeInMillis: () => 30_000 });
  assert.equal(response.statusCode, 500);
  assert.deepEqual(JSON.parse(response.body), { error: "forecast-unavailable" });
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
  assert.equal(response.statusCode, 503);
  assert.deepEqual(JSON.parse(response.body), { error: "database-busy" });
  assert.doesNotMatch(response.body, /private statement details|database-resuming/iu);
});

test("a legitimate six second SQL statement fits the thirty second request budget", { timeout: 12_000 }, async () => {
  let statementTimeout = null;
  let delayedRead = false;
  const forecast = await createHandler({
    async dataApi(operation, input, { abortSignal } = {}) {
      if (operation === "BeginTransaction") return { transactionId: "slow-but-valid" };
      if (operation === "RollbackTransaction" || operation === "CommitTransaction") return {};
      assert.equal(operation, "ExecuteStatement");
      const sql = input?.sql ?? "";
      if (sql.startsWith("SET LOCAL statement_timeout")) {
        statementTimeout = Number(sql.match(/(\d+)$/u)?.[1]);
        return { records: [] };
      }
      if (sql.includes('"catalog_state"')) {
        delayedRead = true;
        await new Promise((resolve, reject) => {
          const timer = setTimeout(resolve, 6_000);
          const abort = () => { clearTimeout(timer); reject(new DOMException("transport cancelled", "AbortError")); };
          if (abortSignal?.aborted) abort();
          else abortSignal?.addEventListener("abort", abort, { once: true });
          setTimeout(() => {
            if (statementTimeout !== null && statementTimeout <= 6_000) {
              clearTimeout(timer);
              reject(Object.assign(new Error("statement timeout"), { name: "StatementTimeoutException" }));
            }
          }, 5_000);
        });
        return { records: [[{ stringValue: "slow-revision" }, { longValue: 1 }]] };
      }
      return { records: [] };
    }
  });
  const started = performance.now();
  const response = await forecast(request(), { getRemainingTimeInMillis: () => Math.max(0, 30_000 - (performance.now() - started)) });
  assert.equal(delayedRead, true);
  assert.equal(response.statusCode, 200, response.body);
  assert.ok(performance.now() - started < 30_000);
  assert.ok(statementTimeout > 6_000, `statement timeout should follow the remaining budget: ${statementTimeout}`);
});

test("each later SQL statement receives a timeout that fits the reduced remaining budget", async () => {
  let remaining = 30_000;
  let catalogReads = 0;
  const statementTimeouts = [];
  const forecast = await createHandler({
    async dataApi(operation, input) {
      if (operation === "BeginTransaction") return { transactionId: "shrinking-budget" };
      if (operation === "RollbackTransaction" || operation === "CommitTransaction") return {};
      assert.equal(operation, "ExecuteStatement");
      const sql = input?.sql ?? "";
      if (sql.startsWith("SET LOCAL statement_timeout")) {
        statementTimeouts.push(Number(sql.match(/(\d+)$/u)?.[1]));
        return { records: [] };
      }
      if (sql.includes('"catalog_state"')) {
        catalogReads += 1;
        if (catalogReads === 1) remaining = 6_000;
        return { records: [[{ stringValue: "shrinking-revision" }, { longValue: 1 }]] };
      }
      return { records: [] };
    }
  });
  const response = await forecast(request(), { getRemainingTimeInMillis: () => remaining });
  assert.equal(response.statusCode, 200, response.body);
  assert.ok(statementTimeouts.length >= 2, `expected a refreshed timeout, got ${statementTimeouts.join(",")}`);
  assert.ok(statementTimeouts[1] < statementTimeouts[0], `timeout did not shrink: ${statementTimeouts.join(",")}`);
  assert.ok(statementTimeouts.every((timeout) => timeout > 0 && timeout <= 30_000));
});

test("an asynchronous timeout setup still permits a read within a short remaining budget", { timeout: 5_000 }, async () => {
  const started = performance.now();
  const operations = [];
  const statementTimeouts = [];
  const forecast = await createHandler({
    async dataApi(operation, input) {
      operations.push([operation, input?.sql ?? ""]);
      if (operation === "BeginTransaction") return { transactionId: "async-setup" };
      if (operation === "RollbackTransaction" || operation === "CommitTransaction") return {};
      assert.equal(operation, "ExecuteStatement");
      if (input.sql.startsWith("SET LOCAL statement_timeout")) {
        statementTimeouts.push(Number(input.sql.match(/(\d+)$/u)?.[1]));
        await new Promise((resolve) => setTimeout(resolve, 20));
        return { records: [] };
      }
      if (input.sql.includes('"catalog_state"')) {
        return { records: [[{ stringValue: "async-revision" }, { longValue: 1 }]] };
      }
      return { records: [] };
    }
  });
  const response = await forecast(request(), { getRemainingTimeInMillis: () => Math.max(0, 5_000 - (performance.now() - started)) });
  assert.equal(response.statusCode, 200, response.body);
  assert.equal(statementTimeouts.length, 1, "a safe timeout is reused instead of creating a SET storm");
  assert.ok(statementTimeouts[0] > 0);
  assert.equal(operations.at(-1)?.[0], "CommitTransaction");
});

test("timeout setup that consumes its reserve closes without starting a read", { timeout: 5_000 }, async () => {
  const started = performance.now();
  const operations = [];
  const forecast = await createHandler({
    async dataApi(operation, input) {
      operations.push([operation, input?.sql ?? ""]);
      if (operation === "BeginTransaction") return { transactionId: "setup-exhausted" };
      if (operation === "RollbackTransaction" || operation === "CommitTransaction") return {};
      assert.equal(operation, "ExecuteStatement");
      if (input.sql.startsWith("SET LOCAL statement_timeout")) {
        await new Promise((resolve) => setTimeout(resolve, 1_200));
        return { records: [] };
      }
      return { records: [] };
    }
  });
  const response = await forecast(request(), {
    getRemainingTimeInMillis: () => Math.max(0, 5_000 - (performance.now() - started))
  });
  assert.equal(response.statusCode, 503);
  assert.deepEqual(JSON.parse(response.body), { error: "database-busy" });
  assert.equal(operations.filter(([, sql]) => sql && !sql.startsWith("SET ")).length, 0,
    "no read starts after timeout setup consumes its reserve");
  assert.equal(operations.at(-1)?.[0], "RollbackTransaction");
});

test("a late budget rejects the read and leaves enough time to close the transaction", { timeout: 7_000 }, async () => {
  const budget = 3_650;
  const started = performance.now();
  const operations = [];
  let statementTimeout = 0;
  let readStarted = false;
  let rollbackFinished = false;
  let rollbackAborted = false;
  const forecast = await createHandler({
    async dataApi(operation, input, { abortSignal } = {}) {
      operations.push(operation);
      if (operation === "BeginTransaction") return { transactionId: "late-cleanup" };
      if (operation === "CommitTransaction") return {};
      if (operation === "RollbackTransaction") {
        await new Promise((resolve, reject) => {
          const timer = setTimeout(resolve, 1_200);
          abortSignal?.addEventListener("abort", () => {
            clearTimeout(timer);
            rollbackAborted = true;
            reject(new DOMException("rollback transport aborted", "AbortError"));
          }, { once: true });
        });
        rollbackFinished = true;
        return {};
      }
      assert.equal(operation, "ExecuteStatement");
      const sql = input?.sql ?? "";
      if (sql.startsWith("SET TRANSACTION")) {
        return { records: [] };
      }
      if (sql.startsWith("SET LOCAL statement_timeout")) {
        statementTimeout = Number(sql.match(/(\d+)$/u)?.[1]);
        await new Promise((resolve) => setTimeout(resolve, 336));
        return { records: [] };
      }
      if (sql.includes('"catalog_state"')) {
        readStarted = true;
        await new Promise((resolve) => setTimeout(resolve, statementTimeout + 850));
        throw Object.assign(new Error("server statement timeout"), { name: "StatementTimeoutException" });
      }
      return { records: [] };
    }
  });
  const response = await forecast(request(), {
    getRemainingTimeInMillis: () => Math.max(0, budget - (performance.now() - started))
  });
  assert.equal(response.statusCode, 503);
  assert.equal(rollbackFinished, true, "rollback completes before the request deadline");
  assert.equal(rollbackAborted, false, "cleanup is not abandoned after a late read budget");
  assert.equal(readStarted, false, "the handler refuses a read that cannot leave cleanup time");
  assert.deepEqual(operations.at(-1), "RollbackTransaction");
});

test("the expanded cleanup budget still admits a safe read and closes normally", { timeout: 7_000 }, async () => {
  const operations = [];
  let readStarted = false;
  let statementTimeout = 0;
  const forecast = await createHandler({
    async dataApi(operation, input) {
      operations.push(operation);
      if (operation === "BeginTransaction") return { transactionId: "safe-cleanup" };
      if (operation === "CommitTransaction" || operation === "RollbackTransaction") return {};
      assert.equal(operation, "ExecuteStatement");
      const sql = input?.sql ?? "";
      if (sql.startsWith("SET LOCAL statement_timeout")) {
        statementTimeout = Number(sql.match(/(\d+)$/u)?.[1]);
        return { records: [] };
      }
      if (sql.includes('"catalog_state"')) {
        readStarted = true;
        return { records: [[{ stringValue: "safe-cleanup-revision" }, { longValue: 1 }]] };
      }
      return { records: [] };
    }
  });
  const response = await forecast(request(), { getRemainingTimeInMillis: () => 6_500 });
  assert.equal(response.statusCode, 200, response.body);
  assert.equal(readStarted, true);
  assert.ok(statementTimeout > 0);
  assert.equal(operations.at(-1), "CommitTransaction");
});

test("a safe boundary budget lets PostgreSQL cancel the read before rollback", { timeout: 7_000 }, async () => {
  const budget = 5_391;
  const started = performance.now();
  let statementTimeout = 0;
  let readStarted = false;
  let serverCancelled = false;
  let transportAborted = false;
  let rollbackFinished = false;
  let rollbackAborted = false;
  const forecast = await createHandler({
    async dataApi(operation, input, { abortSignal } = {}) {
      if (operation === "BeginTransaction") return { transactionId: "boundary-cleanup" };
      if (operation === "CommitTransaction") return {};
      if (operation === "RollbackTransaction") {
        await new Promise((resolve, reject) => {
          const timer = setTimeout(resolve, 1_200);
          abortSignal?.addEventListener("abort", () => {
            clearTimeout(timer);
            rollbackAborted = true;
            reject(new DOMException("rollback transport aborted", "AbortError"));
          }, { once: true });
        });
        rollbackFinished = true;
        return {};
      }
      assert.equal(operation, "ExecuteStatement");
      const sql = input?.sql ?? "";
      if (sql.startsWith("SET TRANSACTION")) return { records: [] };
      if (sql.startsWith("SET LOCAL statement_timeout")) {
        statementTimeout = Number(sql.match(/(\d+)$/u)?.[1]);
        await new Promise((resolve) => setTimeout(resolve, 336));
        return { records: [] };
      }
      if (sql.includes('"catalog_state"')) {
        readStarted = true;
        await new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            serverCancelled = true;
            reject(Object.assign(new Error("server statement timeout"), { name: "StatementTimeoutException" }));
          }, statementTimeout + 850);
          const abort = () => {
            if (serverCancelled) return;
            clearTimeout(timer);
            transportAborted = true;
            reject(new DOMException("transport aborted before server cancellation", "AbortError"));
          };
          if (abortSignal?.aborted) abort();
          else abortSignal?.addEventListener("abort", abort, { once: true });
        });
      }
      return { records: [] };
    }
  });
  const response = await forecast(request(), {
    getRemainingTimeInMillis: () => Math.max(0, budget - (performance.now() - started))
  });
  assert.equal(response.statusCode, 503);
  assert.equal(readStarted, true);
  assert.ok(statementTimeout > 1_000 && statementTimeout < 2_000);
  assert.equal(serverCancelled, true, "the server timeout wins before transport cancellation");
  assert.equal(transportAborted, false, "the SDK signal does not abort the active SQL first");
  assert.equal(rollbackFinished, true, "rollback completes after server cancellation");
  assert.equal(rollbackAborted, false);
});

test("transport reserve prevents a client abort from racing an active PostgreSQL statement", { timeout: 5_000 }, async () => {
  const budget = 5_391;
  const started = performance.now();
  let statementTimeout = 0;
  let serverRunning = false;
  let transportAborted = false;
  let rollbackObservedWhileRunning = false;
  const forecast = await createHandler({
    async dataApi(operation, input, { abortSignal } = {}) {
      if (operation === "BeginTransaction") return { transactionId: "transport-race" };
      if (operation === "RollbackTransaction") {
        rollbackObservedWhileRunning = serverRunning;
        return {};
      }
      if (operation === "CommitTransaction") return {};
      assert.equal(operation, "ExecuteStatement");
      const sql = input?.sql ?? "";
      if (sql.startsWith("SET LOCAL statement_timeout")) {
        statementTimeout = Number(sql.match(/(\d+)$/u)?.[1]);
        return { records: [] };
      }
      if (sql.includes('"catalog_state"')) {
        return { records: [[{ stringValue: "transport-race-revision" }, { longValue: 1 }]] };
      }
      if (sql.includes('"source_config"')) {
        serverRunning = true;
        await new Promise((resolve, reject) => {
          let serverCancelled = false;
          const serverTimer = setTimeout(() => {
            serverRunning = false;
            serverCancelled = true;
            reject(Object.assign(new Error("server statement timeout"), { name: "StatementTimeoutException" }));
          }, 200 + statementTimeout);
          const abort = () => {
            if (serverCancelled) return;
            transportAborted = true;
            reject(new DOMException("transport aborted before server cancellation", "AbortError"));
          };
          if (abortSignal?.aborted) abort();
          else abortSignal?.addEventListener("abort", abort, { once: true });
          void serverTimer;
        });
      }
      return { records: [] };
    }
  });
  const response = await forecast(request(), {
    getRemainingTimeInMillis: () => Math.max(0, budget - (performance.now() - started))
  });
  await new Promise((resolve) => setTimeout(resolve, 1_000));
  assert.ok(response.statusCode >= 500 && response.statusCode <= 599);
  assert.ok(statementTimeout > 0);
  assert.equal(transportAborted, false, "the client does not abort an active server statement");
  assert.equal(serverRunning, false, "the server statement is no longer active");
  assert.equal(rollbackObservedWhileRunning, false, "rollback follows server cancellation");
});

test("the private article scenario is explicit, bounded and preserved through a cold start", async () => {
  const params = { ...forecastQuery, surface: "donde-aprendo-aws", articleBasis: "estimated" };
  let calls = 0;
  const handler = await createHandler({ async dataApi(operation) {
    assert.equal(operation, "BeginTransaction");
    calls++;
    throw Object.assign(new Error("wake"), { name: "DatabaseResumingException" });
  } });
  for (const invalid of [
    request("GET", { ...params, articleBasis: "guess" }),
    request("GET", { ...params, ...forecastVersions }, new URLSearchParams({ ...params, ...forecastVersions }) + "&articleBasis=strict"),
    request("GET", { ...params, assumeClicks: "1" }),
    request("GET", { ...params, ...forecastVersions, evidencePage: "2" }),
    request("GET", { ...params, ...forecastVersions, activityId: "article:personal-site:en", evidenceLimit: "101" })
  ]) assert.equal((await handler(invalid)).statusCode, 400);
  assert.equal(calls, 0);
  for (const articleBasis of ["strict", "estimated"]) {
    const before = calls;
    const response = await handler(request("GET", { ...params, articleBasis }),
      { getRemainingTimeInMillis: () => calls === before ? 30000 : 100 });
    assert.equal(response.statusCode, 503);
    assert.equal(JSON.parse(response.body).error, "database-resuming");
    assert.equal(calls, before + 1);
  }
});

test("selected article evidence pages are bounded and never widen comparison detail", async () => {
  let calls = 0;
  const handler = await createHandler({ dataApi: async (operation) => {
    assert.equal(operation, "BeginTransaction");
    calls += 1;
    throw Object.assign(new Error("wake"), { name: "DatabaseResumingException" });
  } });
  const response = await handler(request("GET", { ...forecastQuery, ...forecastVersions, activityId: "article:personal-site:en", evidencePage: "1", evidenceLimit: "100" }),
    { getRemainingTimeInMillis: () => 30_000 });
  assert.equal(response.statusCode, 503);
  assert.equal(JSON.parse(response.body).error, "database-resuming");
  assert.ok(calls > 0);
});

test("the general forecast includes 500 YouTube publications alongside generated scenarios", async () => {
  const videos = Array.from({ length: 500 }, (_, index) => ({
    id: "video:youtube:" + String(index).padStart(11, "0"), title: "Publication " + index,
    type: "custom", surface: "youtube", language: "es"
  }));
  const activityId = videos.at(-1).id;
  const row = (kind, payload) => [{ stringValue: kind }, { stringValue: JSON.stringify(payload) }];
  const references = [
    ...videos.map(video => row("activities", video)),
    row("assumptions", { id: "baseline", activityId, kind: "baseline", value: 120, unit: "views", horizon: 30 }),
    row("effort", { id: "time", activityId, minutes: 120 })
  ];
  const handler = await createHandler({
    async dataApi(operation, { sql }) {
      if (operation === "BeginTransaction") return { transactionId: "publication-limit" };
      if (sql?.includes('"catalog_state"')) return { records: [[{ stringValue: "a".repeat(40) }, { longValue: 1 }]] };
      if (sql?.includes('"config_reference"')) {
        const [, limit, offset] = sql.match(/LIMIT (\d+) OFFSET (\d+)/);
        return { records: references.slice(Number(offset), Number(offset) + Number(limit)) };
      }
      return { records: [] };
    }
  });
  const query = { horizon: "30", metric: "reach", language: "all", sort: "per-hour" };
  const response = await handler(request("GET", query));
  assert.equal(response.statusCode, 200, response.body);
  const body = JSON.parse(response.body);
  const { activities, results, rankings, forecastEvidenceCursor } = body;
  assert.equal(Object.hasOwn(body, "ranking"), false,
    "candidate comparisons expose references instead of a second numeric ranking array");
  assert.ok(activities.some(activity => activity.type === "talk"));
  assert.deepEqual(activities.filter(activity => activity.surface === "youtube").map(activity => activity.id).sort(),
    videos.map(video => video.id));
  const lastRef = rankings[query.sort].find(item => item.activityId === activityId);
  assert.ok(lastRef, "the generated publication remains in the selected comparison ordering");
  assert.ok(lastRef.resultId, "the comparison reference identifies the canonical result");
  assert.equal(Object.hasOwn(lastRef, "value"), false, "ranking references do not copy the result value");
  assert.equal(Object.hasOwn(lastRef, "perHour"), false, "ranking references do not copy efficiency");
  const last = results.find(item => item.resultId === lastRef.resultId);
  assert.ok(last, "the ranking reference resolves through the canonical result list");
  assert.equal(last.value, 120);
  assert.equal(last.perHour, 60);
  const detail = await handler(request("GET", { ...query, activityId, evidenceCursor: forecastEvidenceCursor }));
  assert.equal(detail.statusCode, 200, detail.body);
  assert.deepEqual(JSON.parse(detail.body).activities.map(item => item.id), [activityId]);
});

function candidateFixtureReader(operations, assumptions = []) {

  const rows = [
    ["activities", { id: "custom:one", type: "custom", surface: "manual", language: "en", title: "One" }],
    ["assumptions", { id: "baseline-one", activityId: "custom:one", horizon: 30, kind: "baseline", value: 10, unit: "views" }],
    ...assumptions.map((row, i) => ["assumptions", { ...row, id: "dependency-" + i }]),
    ["effort", { id: "effort-one", activityId: "custom:one", minutes: 60 }],
  ].map(([kind, value]) => [{ stringValue: kind }, { stringValue: JSON.stringify(value) }]);
  return async (operation, input = {}) => {
    operations.push({ operation, sql: input.sql ?? "" });
    if (operation === "BeginTransaction") return { transactionId: "candidate-fixture" };
    if (operation === "CommitTransaction" || operation === "RollbackTransaction") return {};
    if (input.sql?.startsWith("SET ")) return { records: [] };
    if (input.sql?.includes('"catalog_state"')) return { records: [[{ stringValue: "b".repeat(40) }, { longValue: 1 }]] };
    if (input.sql?.includes('"source_config"')) return { records: [] };
    if (input.sql?.includes('"config_reference"')) {
      const match = input.sql.match(/LIMIT (\d+) OFFSET (\d+)/u);
      const [, limit, offset] = match ?? [null, 80, 0];
      return { records: rows.slice(Number(offset), Number(offset) + Number(limit)) };
    }
    return { records: [] };
  };
}

test("candidate choices return the catalog without calculating cohorts", async () => {
  const operations = [];
  const handler = await createHandler({ dataApi: candidateFixtureReader(operations), now: () => new Date("2027-01-01T12:00:00.000Z") });
  const response = await handler(request("GET", { ...forecastQuery, horizon: "30", view: "choices" }));
  assert.equal(response.statusCode, 200, response.body);
  const body = JSON.parse(response.body);
  assert.ok(body.activities.some(({ id }) => id === "custom:one"));
  assert.equal(Object.hasOwn(body, "results"), false);
  assert.equal(Object.hasOwn(body, "rankings"), false);
  assert.equal(operations.some(({ sql }) => /publication|observation|cohort/iu.test(sql)), false);
});

test("candidate comparison ranks the flat result universe and strips graph edges", async () => {
  const operations = [];
  const handler = await createHandler({ dataApi: candidateFixtureReader(operations), now: () => new Date("2027-01-01T12:00:00.000Z") });
  const response = await handler(request("GET", { ...forecastQuery, horizon: "30", language: "en", surface: "manual", view: "comparison" }));
  assert.equal(response.statusCode, 200, response.body);
  const body = JSON.parse(response.body);
  assert.match(body.forecastEvidenceCursor, /\./u);
  assert.ok(body.results.some(({ activityId, value }) => activityId === "custom:one" && value === 10));
  const growth = body.results.filter(row => row.activityId === "custom:one" && row.metric === "growth");
  assert.deepEqual(growth.map(row => [row.destination, row.value, row.status, row.unit]), [
    ["robot-runner", null, "unknown", "accounts"],
    ["donde-aprendo-aws", null, "unknown", "accounts"],
    ["simple-aws", null, "unknown", "signups"]
  ]);
  for (const sort of ["total", "per-hour"]) {
    assert.ok(Array.isArray(body.rankings[sort]));
    for (const reference of body.rankings[sort]) {
      assert.ok(body.results.some(({ resultId }) => resultId === reference.resultId));
      assert.equal(Object.hasOwn(reference, "value"), false);
    }
  }
  assert.equal(body.activities.some(({ forecast }) => Object.hasOwn(forecast ?? {}, "edges")), false);
  const detail = await handler(request("GET", { ...forecastQuery, horizon: "30", language: "en", surface: "manual", view: "forecast",
    activityId: "custom:one", evidenceCursor: body.forecastEvidenceCursor }));
  assert.equal(detail.statusCode, 200, detail.body);
  assert.equal(JSON.parse(detail.body).cutAt, body.cutAt, "forecast detail keeps the comparison cut");
});

test("candidate forecast limits calculation to one action and binds its signed detail cursor", async () => {
  const operations = [];
  const key = Buffer.from("candidate-forecast-key-01234567890123456789");
  const handler = await createHandler({ dataApi: candidateFixtureReader(operations), cursorKey: key,
    now: () => new Date("2027-01-01T12:00:00.000Z") });
  const initial = await handler(request("GET", { ...forecastQuery, horizon: "30", language: "en", surface: "manual", view: "forecast", activityId: "custom:one" }));
  assert.equal(initial.statusCode, 200, initial.body);
  const initialBody = JSON.parse(initial.body);
  assert.deepEqual(initialBody.activities.map(({ id }) => id), ["custom:one"]);
  assert.match(initialBody.forecastEvidenceCursor, /\./u);
  const detail = await handler(request("GET", { ...forecastQuery, horizon: "30", language: "en", surface: "manual", view: "forecast", activityId: "custom:one",
    evidenceCursor: initialBody.forecastEvidenceCursor }));
  assert.equal(detail.statusCode, 200, detail.body);
  const detailBody = JSON.parse(detail.body);
  assert.equal(detailBody.cutAt, initialBody.cutAt);
  assert.deepEqual(detailBody.activities.map(({ id }) => id), ["custom:one"]);
});

test("candidate talk options are typed before they enter the signed cut", async () => {
  const operations = [];
  const key = Buffer.from("candidate-talk-key-012345678901234567890");
  const handler = await createHandler({ dataApi: candidateFixtureReader(operations), cursorKey: key,
    now: () => new Date("2027-01-01T12:00:00.000Z") });
  const initial = await handler(request("GET", { ...forecastQuery, horizon: "30", language: "en", surface: "manual",
    view: "forecast", activityId: "custom:one", talkActionId: "talk:com317:new:in-person", talkCount: "2",
    deliveryMinutes: "60", travelMinutes: "30", sampleIds: JSON.stringify(["talk/delivery-a", "talk/delivery-b"]) }));
  assert.equal(initial.statusCode, 200, initial.body);
  const body = JSON.parse(initial.body);
  assert.deepEqual(body.query.sampleIds, ["talk/delivery-a", "talk/delivery-b"]);
  assert.equal(body.query.talkCount, 2);
  assert.equal(body.query.deliveryMinutes, 60);
  assert.equal(body.query.travelMinutes, 30);
  const changed = await handler(request("GET", { ...forecastQuery, horizon: "30", language: "en", surface: "manual",
    view: "forecast", activityId: "custom:one", evidenceCursor: body.forecastEvidenceCursor,
    sampleIds: JSON.stringify(["talk/delivery-b", "talk/delivery-a"]) }));
  assert.equal(changed.statusCode, 409);
});

test("both SQL decision views preserve the inputs behind audience and growth results", async () => {
  const activity = { id: "custom:one" };
  const assumptions = [
    { activityId: activity.id, horizon: 30, kind: "reach-people", source: "simple-aws", value: 120, unit: "people", basis: "owner-assumption" },
    { activityId: activity.id, horizon: 30, kind: "reach-people", source: "personal-site", value: 100, unit: "people", basis: "owner-assumption" },
    { activityId: activity.id, horizon: 30, kind: "overlap", source: "simple-aws", destination: "personal-site", value: 60, unit: "people", basis: "owner-assumption" },
    { activityId: activity.id, horizon: 30, kind: "new-fraction", value: 0.25, basis: "owner-assumption" },
    { activityId: activity.id, horizon: 30, kind: "eligible-people", destination: "robot-runner", value: 4, unit: "people", basis: "owner-assumption" },
    { activityId: activity.id, horizon: 30, kind: "conversion-rate", destination: "robot-runner", value: 0.25, inputUnit: "people", outputUnit: "signups", basis: "owner-assumption" },
  ];
  const handler = await createHandler({ dataApi: candidateFixtureReader([], assumptions) });
  for (const view of ["forecast", "comparison"]) {
    const response = await handler(request("GET", { ...forecastQuery, horizon: "30", language: "en", surface: "manual",
      view, ...(view === "forecast" ? { activityId: activity.id } : {}) }));
    assert.equal(response.statusCode, 200, response.body);
    const { results } = JSON.parse(response.body);
    const people = results.find(row => row.activityId === activity.id && row.definition.subject === "people-reach");
    const fresh = results.find(row => row.activityId === activity.id && row.metric === "new-people");
    const growth = results.find(row => row.activityId === activity.id && row.destination === "robot-runner");
    assert.deepEqual([people.value, fresh.value, growth.value], [160, 40, 1]);
    assert.deepEqual(people.contributions.map(row => row.value), [120, 100]);
    assert.equal(people.overlaps[0].value, 60);
    assert.equal(fresh.fraction, 0.25);
    assert.deepEqual([growth.eligiblePeople, growth.conversionRate], [4, 0.25]);
  }
});
