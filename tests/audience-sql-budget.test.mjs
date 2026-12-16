import assert from "node:assert/strict";
import test from "node:test";
import { AudienceSqlDeadline, createAudienceSqlBudget } from "../infra/audience-sql-budget.mjs";

const executeInput = { transactionId: "tx", sql: "SELECT 1", parameters: [] };

test("shared SQL budget configures and reads with an operation signal", async () => {
  const calls = [];
  const budget = createAudienceSqlBudget({
    context: { getRemainingTimeInMillis: () => 30_000 },
    async dataApi(operation, input, options) {
      calls.push({ operation, input, signal: options.abortSignal });
      return { records: input.sql.startsWith("SET LOCAL") ? [] : [[{ longValue: 1 }]] };
    }
  });
  try {
    const result = await budget.read(executeInput);
    assert.deepEqual(result.records, [[{ longValue: 1 }]]);
    assert.equal(calls.length, 2);
    assert.match(calls[0].input.sql, /^SET LOCAL statement_timeout = \d+$/u);
    assert.deepEqual(calls[1].input.parameters, executeInput.parameters);
    assert.notEqual(calls[1].signal, budget.querySignal, "SQL uses an operation signal, not the work signal");
  } finally {
    budget.dispose();
  }
});

test("shared SQL budget rejects before unsafe SQL when cleanup cannot fit", async () => {
  let calls = 0;
  const budget = createAudienceSqlBudget({
    context: { getRemainingTimeInMillis: () => 3_500 },
    async dataApi() {
      calls++;
      return { records: [] };
    }
  });
  try {
    await assert.rejects(budget.read(executeInput), AudienceSqlDeadline);
    assert.equal(calls, 0, "no SET or SELECT starts without a safe close budget");
  } finally {
    budget.dispose();
  }
});

test("shared SQL close remains available after the query work signal expires", async () => {
  let closeSignal;
  const budget = createAudienceSqlBudget({
    queryBudgetMs: 20,
    context: { getRemainingTimeInMillis: () => 5_000 },
    async dataApi(operation, input, options) {
      if (operation === "RollbackTransaction") closeSignal = options.abortSignal;
      return {};
    }
  });
  try {
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.equal(budget.querySignal.aborted, true);
    await budget.close("RollbackTransaction", { transactionId: "tx" });
    assert.equal(closeSignal.aborted, false, "close does not reuse the expired query signal");
  } finally {
    budget.dispose();
  }
});

test("a slow Data API setup with ample time left can serve consecutive reads safely", async () => {
  let remaining = 30_000;
  const calls = [];
  const budget = createAudienceSqlBudget({
    context: { getRemainingTimeInMillis: () => remaining },
    async dataApi(operation, input) {
      calls.push(input.sql);
      remaining -= input.sql.startsWith("SET LOCAL") ? 2_100 : 350;
      return { records: [] };
    }
  });
  try {
    await budget.read(executeInput);
    await budget.read(executeInput);
    assert.equal(calls.length, 3);
    assert.ok(Number(calls[0].split(" = ")[1]) <= remaining - 3_000);
  } finally {
    budget.dispose();
  }
});
