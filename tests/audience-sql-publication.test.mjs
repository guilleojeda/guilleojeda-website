import assert from "node:assert/strict";
import test from "node:test";
import { createAudienceHistoryHandler } from "../infra/audience-sql-history.mjs";
import { CALCULATION_VERSION } from "../infra/audience-calculation-version.mjs";
import { projectPublicSnapshot } from "../infra/audience-measurements.cjs";
import { validateOutput } from "../infra/content-stats-collector.cjs";

const checkedAt = "2026-12-12T12:00:00.000Z";
const updatedAt = "2026-12-11T19:00:00.000Z";
const publishedAt = "2026-12-10T14:00:00.000Z";
const versions = { configRevision: "c".repeat(40), dataRevision: 17, calculationVersion: CALCULATION_VERSION };
const query = { panel: "publication", configRevision: versions.configRevision,
  dataRevision: String(versions.dataRevision), calculationVersion: String(versions.calculationVersion) };

function request(params, method = "GET", raw = new URLSearchParams(params).toString()) {
  return { rawPath: "/api/audience", rawQueryString: raw, queryStringParameters: params,
    requestContext: { http: { method } } };
}

function projection(es = 5) {
  const groups = {
    talks: { definitionVersion: 1, basis: "cumulative", collectedAt: publishedAt,
      scopeId: "b".repeat(64), sources: [{ id: "website-inventory", label: "Website inventory" }],
      counts: { all: 0, en: 0, es: 0 } },
    builderArticleViews: { definitionVersion: 2, basis: "recorded-total", provenance: "manual",
      observedAt: "2026-12-10T12:00:00.000Z", scopeId: "a".repeat(64),
      source: { id: "builder-center", label: "AWS Builder Center" },
      startDate: "2026-01-06", views: { en: 7, es, all: es + 7 } }
  };
  return projectPublicSnapshot({ groups, configuration: { schemaVersion: 14,
    sources: [{ id: "builder-center", authorId: "fixture-builder-author" }],
    curated: { talks: [] }, audienceReach: { recordings: [] } },
    articleInventory: { publications: ["en", "es"].map((language) => ({ language,
      sourceId: "builder-center", url: `https://builder.aws/content/${language}` })), exclusions: [] }
  }, { now: checkedAt });
}

function setup({ served = projection(), confirmed = projection(), readPublished, readConfirmed, dataApi } = {}) {
  const reads = { published: 0, confirmed: 0, operations: [], closed: [] };
  const handler = createAudienceHistoryHandler({
    now: () => new Date(checkedAt),
    async dataApi(operation, input, options) {
      reads.operations.push(operation);
      if (dataApi) return dataApi(operation, input, options);
      if (operation === "BeginTransaction") return { transactionId: "tx" };
      if (operation === "CommitTransaction" || operation === "RollbackTransaction") {
        reads.closed.push(input.transactionId);
        return {};
      }
      if (input.sql.includes("catalog_state")) {
        return { records: [[{ stringValue: versions.configRevision }, { longValue: versions.dataRevision }]] };
      }
      return { records: [] };
    },
    async readPublished(options) {
      reads.published++;
      if (readPublished) return readPublished(options);
      return { output: served, etag: '"object-1"', publishedAt };
    },
    async readConfirmed(options) {
      reads.confirmed++;
      if (readConfirmed) return readConfirmed(options);
      return { output: confirmed, updatedAt };
    }
  });
  return { handler, reads };
}

test("SQL history answers without touching the publisher or S3 and identifies the comparison cut", async () => {
  const { handler, reads } = setup();
  const response = await handler(request({ language: "es" }));
  assert.equal(response.statusCode, 200);
  const data = JSON.parse(response.body);
  assert.deepEqual([reads.confirmed, reads.published], [0, 0], "the graph must not wait on either public reader");
  assert.ok(Array.isArray(data.graph.edges));
  assert.deepEqual(data.range, { start: "2026-11-10", end: "2026-12-09", language: "es" });
  for (const [key, value] of Object.entries(versions)) assert.equal(data.versions[key], value, key);
  assert.ok(!("publicComparison" in data) && !("publicSummary" in data));
});

test("publication checks require the entire unambiguous revision before doing any work", async () => {
  const { handler, reads } = setup();
  const invalid = [{ ...query, dataRevision: "-1" }, { ...query, panel: "unknown" },
    { ...query, history: "next" }, { ...query, configRevision: "bad" }, { ...query, calculationVersion: "1.5" }];
  for (const key of Object.keys(versions)) {
    const incomplete = { ...query };
    delete incomplete[key];
    invalid.push(incomplete);
  }
  for (const params of invalid) assert.equal((await handler(request(params))).statusCode, 400);
  assert.equal((await handler(request(query, "GET", new URLSearchParams(query) + "&dataRevision=18"))).statusCode, 400);
  assert.equal((await handler(request(query, "PUT"))).statusCode, 405);
  const head = await handler(request(query, "HEAD"));
  assert.equal(head.statusCode, 200);
  assert.equal(head.body, "");
  assert.deepEqual([reads.operations, reads.confirmed, reads.published], [[], 0, 0]);
});

test("publication compares full canonical objects but only delivers both reach cuts and their provenance", async () => {
  const confirmed = projection();
  const reordered = { groups: Object.fromEntries(Object.entries(confirmed.groups).reverse()), schemaVersion: 1 };
  const changedScope = structuredClone(confirmed);
  changedScope.groups.talks.scopeId = "e".repeat(64);
  const changedDate = structuredClone(confirmed);
  changedDate.groups.talks.collectedAt = "2026-12-09T14:00:00.000Z";
  const missingGroup = structuredClone(confirmed);
  delete missingGroup.groups.talks;
  for (const [served, status, es] of [[reordered, "up-to-date", 5], [changedScope, "pending", 5],
    [changedDate, "pending", 5], [missingGroup, "pending", 5], [projection(0), "pending", 0]]) {
    validateOutput(served);
    const { handler, reads } = setup({ served, confirmed });
    const response = await handler(request(query));
    assert.equal(response.statusCode, 200, response.body.slice(0, 150));
    assert.match(new Headers(response.headers).get("cache-control"), /no-store/);
    const { publicComparison, publicSummary, versions: returned } = JSON.parse(response.body);
    assert.equal(publicComparison.status, status);
    for (const [key, value] of Object.entries(versions)) assert.equal(returned[key], value, key);
    assert.equal(publicComparison.currentAt, updatedAt);
    assert.equal(publicComparison.publishedAt, publishedAt);
    assert.equal(publicComparison.checkedAt, checkedAt);
    assert.equal(publicComparison.etag, '"object-1"');
    assert.deepEqual(Object.keys(publicSummary.groups), ["contentReach"]);
    assert.deepEqual(publicComparison.confirmedReach, confirmed.groups.contentReach);
    assert.deepEqual(publicSummary.groups.contentReach, served.groups.contentReach);
    const spanish = publicSummary.groups.contentReach.results.find((r) =>
      r.language === "es" && r.period === "total" && r.format === "articles");
    assert.equal(spanish.value, es);
    assert.doesNotMatch(response.body, /"scopeId"|"sourceHistory"|"graph"|"ownerInput"|"records"|"counts"/);
    assert.deepEqual([reads.published, reads.confirmed, reads.closed], [1, 1, ["tx"]]);
  }
});

test("publication refuses a changed data, configuration or calculation revision without returning a new cut", async () => {
  for (const stale of [{ configRevision: "a".repeat(40) }, { dataRevision: "16" }, { calculationVersion: String(CALCULATION_VERSION - 1) }]) {
    const { handler, reads } = setup();
    const response = await handler(request({ ...query, ...stale }));
    assert.equal(response.statusCode, 409, JSON.stringify(stale));
    assert.deepEqual(JSON.parse(response.body), { error: "history-changed" });
    assert.equal(reads.closed.length, reads.operations.filter((op) => op === "BeginTransaction").length);
  }
});

test("unreadable or invalid publication never hides the confirmed reach or supplies an apparent zero", async () => {
  const confirmed = projection();
  const bad = structuredClone(confirmed);
  bad.groups.contentReach.results[0].privateEvidence = "private-bad-object";
  for (const readPublished of [async () => { throw new Error("private-s3-failure"); },
    async () => ({ output: bad }), async () => null]) {
    const { handler } = setup({ readPublished, confirmed });
    const response = await handler(request(query));
    assert.equal(response.statusCode, 200);
    const data = JSON.parse(response.body);
    assert.equal(data.publicComparison.status, "unverified");
    assert.deepEqual(data.publicComparison.confirmedReach, confirmed.groups.contentReach);
    assert.equal(data.publicSummary ?? null, null);
    assert.doesNotMatch(response.body, /private-s3-failure|private-bad-object/);
  }
});

test("publication distinguishes wake-up and capacity retries from a permanent query failure", async () => {
  for (const [name, reason] of [["DatabaseResumingException", "database-resuming"],
    ["ThrottlingException", "database-busy"], ["AccessDeniedException", null]]) {
    let remaining = 30_000;
    const { handler, reads } = setup({ dataApi: async () => {
      remaining = 100;
      throw Object.assign(new Error("private-data-error"), { name });
    } });
    const response = await handler(request(query), { getRemainingTimeInMillis: () => remaining });
    assert.equal(reads.operations.length, 1);
    assert.equal(response.statusCode, reason ? 503 : 500);
    const headers = new Headers(response.headers);
    assert.match(headers.get("cache-control"), /no-store/);
    if (reason) {
      assert.match(headers.get("retry-after"), /^[1-9]\d*$/);
      assert.deepEqual(JSON.parse(response.body), { error: reason });
    } else assert.equal(headers.has("retry-after"), false);
    assert.doesNotMatch(response.body, /private-data-error|AccessDenied|confirmedReach/);
  }
});

test("a stalled projection can be cancelled within the caller's budget and rolls back the reader", { timeout: 7000 }, async () => {
  const budget = 5000;
  const started = performance.now();
  const ended = [];
  let stalled = false;
  let cancelled = false;
  const { handler } = setup({
    async dataApi(operation, { transactionId, sql }, { abortSignal } = {}) {
      if (operation === "BeginTransaction") return { transactionId: "publication-tx" };
      if (operation === "RollbackTransaction" || operation === "CommitTransaction") {
        ended.push([operation, transactionId, Boolean(abortSignal?.aborted)]);
        return {};
      }
      if (sql === "SELECT 1 /* projection */") {
        stalled = true;
        if (!abortSignal) throw new Error("uncancellable private read");
        await new Promise((_, reject) => {
          const stop = () => {
            cancelled = true;
            reject(new DOMException("private timeout details", "AbortError"));
          };
          if (abortSignal.aborted) stop();
          else abortSignal.addEventListener("abort", stop, { once: true });
        });
      }
      return { records: sql.includes("catalog_state")
        ? [[{ stringValue: versions.configRevision }, { longValue: versions.dataRevision }]] : [] };
    },
    readConfirmed: ({ dataApi, transactionId }) =>
      dataApi("ExecuteStatement", { transactionId, sql: "SELECT 1 /* projection */", parameters: [] })
  });
  const keepAlive = setTimeout(() => {}, budget);
  let response;
  try {
    response = await handler(request(query), {
      getRemainingTimeInMillis: () => Math.max(0, Math.floor(budget - (performance.now() - started)))
    });
  } finally {
    clearTimeout(keepAlive);
  }
  assert.equal(stalled, true, "the request reached the projection");
  assert.equal(cancelled, true);
  assert.ok(performance.now() - started < budget);
  assert.deepEqual(ended, [["RollbackTransaction", "publication-tx", false]]);
  assert.ok(response.statusCode >= 500 && response.statusCode < 600);
  assert.doesNotMatch(response.body, /database-resuming|private|confirmedReach|up-to-date/i);
});

test("History rejects an unsafe read and confirms rollback before the deadline", { timeout: 7_000 }, async () => {
  const budget = 3_650;
  const started = performance.now();
  let readStarted = false;
  let rollbackFinished = false;
  let rollbackAborted = false;
  const { handler } = setup({
    async dataApi(operation, input, { abortSignal } = {}) {
      if (operation === "BeginTransaction") return { transactionId: "history-late" };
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
      const sql = input?.sql ?? "";
      if (sql.includes("catalog_state")) {
        readStarted = true;
        await new Promise((resolve) => {
          if (abortSignal?.aborted) resolve();
          else abortSignal?.addEventListener("abort", resolve, { once: true });
        });
        throw new DOMException("private history read timeout", "AbortError");
      }
      return { records: [] };
    }
  });
  const response = await handler(request({ language: "es" }), {
    getRemainingTimeInMillis: () => Math.max(0, budget - (performance.now() - started))
  });
  assert.ok(performance.now() - started < budget);
  assert.equal(rollbackFinished, true, "rollback is confirmed before the response");
  assert.equal(rollbackAborted, false, "rollback is not abandoned at the old work deadline");
  assert.equal(readStarted, false, "no unsafe SQL read starts");
  assert.equal(response.statusCode, 503);
  assert.deepEqual(JSON.parse(response.body), { error: "database-busy" });
});

test("History admits the boundary read, observes server cancellation, and closes", { timeout: 7_000 }, async () => {
  const budget = 5_391;
  const started = performance.now();
  let statementTimeout = 0;
  let readStarted = false;
  let serverCancelled = false;
  let transportAborted = false;
  let rollbackFinished = false;
  let rollbackAborted = false;
  const { handler } = setup({
    async dataApi(operation, input, { abortSignal } = {}) {
      if (operation === "BeginTransaction") return { transactionId: "history-boundary" };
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
      const sql = input?.sql ?? "";
      if (sql.startsWith("SET LOCAL statement_timeout")) {
        statementTimeout = Number(sql.match(/(\d+)$/u)?.[1]);
        await new Promise((resolve) => setTimeout(resolve, 336));
        return { records: [] };
      }
      if (sql.includes("catalog_state")) {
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
      if (sql.includes("catalog_state")) return { records: [] };
      return { records: [] };
    }
  });
  const response = await handler(request({ language: "es" }), {
    getRemainingTimeInMillis: () => Math.max(0, budget - (performance.now() - started))
  });
  assert.equal(response.statusCode, 503);
  assert.equal(readStarted, true);
  assert.ok(statementTimeout > 1_000 && statementTimeout < 2_000);
  assert.equal(serverCancelled, true);
  assert.equal(transportAborted, false);
  assert.equal(rollbackFinished, true);
  assert.equal(rollbackAborted, false);
});

const historyRange = { start: "2026-09-08", end: "2026-12-06", language: "all" };
const selected = { ...historyRange, ...query, source: "personal-site" };
const historyQueries = [
  { ...selected, panel: "surface" },
  { ...selected, panel: "paths" },
  { ...selected, panel: "connection", destination: "simple-aws" },
  { ...selected, panel: "report", report: "traffic" }
];

test("all History details require an explicit selection, range and revision, with no write path", async () => {
  for (const params of historyQueries) {
    const { handler, reads } = setup();
    for (const key of Object.keys(params)) {
      const incomplete = { ...params };
      delete incomplete[key];
      assert.equal((await handler(request(incomplete))).statusCode, 400, params.panel + " missing " + key);
    }
    assert.equal((await handler(request(params, "GET", new URLSearchParams(params) + "&source=unrelated"))).statusCode, 400);
    assert.equal((await handler(request(params, "POST"))).statusCode, 405);
    const head = await handler(request(params, "HEAD"));
    assert.deepEqual([head.statusCode, head.body], [200, ""]);
    assert.deepEqual([reads.operations, reads.published, reads.confirmed], [[], 0, 0]);
  }
});

test("a changed cut invalidates every dependent history read before it exposes any evidence", async () => {
  for (const params of historyQueries) {
    for (const stale of [{ configRevision: "e".repeat(40) }, { dataRevision: "16" }, { calculationVersion: String(CALCULATION_VERSION - 1) }]) {
      const { handler, reads } = setup();
      const response = await handler(request({ ...params, ...stale }));
      assert.equal(response.statusCode, 409, params.panel + " " + JSON.stringify(stale));
      assert.deepEqual(JSON.parse(response.body), { error: "history-changed" });
      assert.match(new Headers(response.headers).get("cache-control"), /no-store/);
      assert.equal(reads.closed.length, reads.operations.filter((op) => op === "BeginTransaction").length);
      assert.deepEqual([reads.published, reads.confirmed], [0, 0]);
    }
  }
});

test("History and its details distinguish cold, busy and permanent failures without consulting S3", async () => {
  for (const params of [historyRange, ...historyQueries]) {
    for (const [name, reason] of [["DatabaseResumingException", "database-resuming"],
      ["ThrottlingException", "database-busy"], ["AccessDeniedException", null]]) {
      const { handler, reads } = setup({ async dataApi() {
        throw Object.assign(new Error("private-message"), { name });
      } });
      const response = await handler(request(params), { getRemainingTimeInMillis: () => 4000 });
      assert.equal(response.statusCode, reason ? 503 : 500);
      const headers = new Headers(response.headers);
      assert.match(headers.get("cache-control"), /no-store/);
      if (reason) {
        assert.match(headers.get("retry-after"), /^[1-9]\d*$/);
        assert.deepEqual(JSON.parse(response.body), { error: reason });
      } else assert.equal(headers.has("retry-after"), false);
      assert.doesNotMatch(response.body, /private-message|AccessDenied|confirmedReach/);
      assert.deepEqual([reads.confirmed, reads.published], [0, 0]);
    }
  }
});

test("article history rejects ambiguous identity, stale cuts and forecast assumptions", async () => {
  const { handler, reads } = setup();
  const params = { ...query, panel: "article", source: "donde-aprendo-aws", publicationId: "article-a",
    language: "es", start: "2026-01-01", end: "2026-01-31" };
  for (const field of ["publicationId", "source", ...Object.keys(versions)]) {
    const incomplete = { ...params };
    delete incomplete[field];
    assert.equal((await handler(request(incomplete))).statusCode, 400, field);
  }
  for (const bad of [request(params, "GET", new URLSearchParams(params) + "&publicationId=article-b"),
    request({ ...params, articleBasis: "estimated" }), request({ ...query, articleBasis: "estimated" })]) {
    assert.equal((await handler(bad)).statusCode, 400);
  }
  assert.equal((await handler(request(params, "POST"))).statusCode, 405);
  assert.deepEqual(reads.operations, []);
  const stale = await handler(request({ ...params, dataRevision: "16" }));
  assert.equal(stale.statusCode, 409);
  assert.deepEqual(JSON.parse(stale.body), { error: "history-changed" });
  assert.deepEqual(reads.closed, ["tx"]);
  assert.equal(reads.published + reads.confirmed, 0);
});
