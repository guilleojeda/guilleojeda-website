import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

import { operationId } from "../infra/audience-production-runtime.mjs";
import { renderInfra } from "../scripts/render-infra.mjs";

const require = createRequire(import.meta.url);
const collector = require("../infra/content-stats-collector.cjs");
const measurements = await import("../infra/audience-measurement-store.mjs");

function valueOf(value) {
  if (!value || value.isNull) return null;
  return value.stringValue ?? value.longValue ?? value.booleanValue ?? value.doubleValue;
}

function parametersOf(params) {
  return Object.fromEntries((params.parameters ?? []).map(({ name, value }) => [name, valueOf(value)]));
}

function fakeMeasurementApi({ commitResponse = "after" } = {}) {
  let nextTransaction = 0;
  let dataRevision = 0;
  let lost = false;
  const receipts = new Map();
  const transactions = new Map();
  const calls = [];
  const commit = (transactionId) => {
    const transaction = transactions.get(transactionId);
    if (!transaction) throw new Error(`unknown transaction ${transactionId}`);
    if (!lost) {
      lost = true;
      if (commitResponse === "before") {
        transactions.delete(transactionId);
        throw Object.assign(new Error("SDK request timed out before commit reached the database"), { name: "TimeoutError" });
      }
      dataRevision = transaction.dataRevision;
      if (transaction.receipt) receipts.set(transaction.receipt.operationId, transaction.receipt);
      transaction.committed = true;
      throw Object.assign(new Error("SDK request timed out after the database committed"), { name: "TimeoutError" });
    }
    dataRevision = transaction.dataRevision;
    if (transaction.receipt) receipts.set(transaction.receipt.operationId, transaction.receipt);
    transaction.committed = true;
    transactions.delete(transactionId);
    return {};
  };
  const api = async (operation, params = {}) => {
    calls.push({ operation, params });
    if (operation === "BeginTransaction") {
      const transactionId = `tx-${++nextTransaction}`;
      transactions.set(transactionId, { dataRevision, receipt: null, committed: false });
      return { transactionId };
    }
    if (operation === "RollbackTransaction") {
      const transaction = transactions.get(params.transactionId);
      if (transaction && !transaction.committed) transactions.delete(params.transactionId);
      return {};
    }
    if (operation === "CommitTransaction") return commit(params.transactionId);
    if (operation === "BatchExecuteStatement") return { updateResults: [] };
    if (operation !== "ExecuteStatement") throw new Error(`unexpected operation ${operation}`);
    const transaction = transactions.get(params.transactionId);
    const sql = params.sql ?? "";
    const values = parametersOf(params);
    if (/^SET TRANSACTION/iu.test(sql)) return {};
    if (/SELECT config_revision, data_revision/iu.test(sql)) {
      return { records: [[{ stringValue: "cfg" }, { longValue: transaction?.dataRevision ?? dataRevision }]] };
    }
    if (/SELECT payload_hash, result FROM audience_catalog\.operation_receipt/iu.test(sql)) {
      const receipt = receipts.get(values.operation_id);
      return receipt ? { records: [[{ stringValue: receipt.payloadHash }, { stringValue: JSON.stringify(receipt.result) }]] } : { records: [] };
    }
    if (/SELECT id FROM audience_catalog\.observation/iu.test(sql)) return { records: [[{ stringValue: values.id ?? "obs-1" }]] };
    if (/SELECT o\.id, o\.metric/iu.test(sql)) return { records: [] };
    if (/UPDATE audience_catalog\.catalog_state SET data_revision/iu.test(sql)) {
      transaction.dataRevision += 1;
      return { records: [[{ longValue: transaction.dataRevision }]] };
    }
    if (/INSERT INTO audience_catalog\.operation_receipt/iu.test(sql)) {
      const result = JSON.parse(values.result);
      transaction.receipt = { operationId: values.operation_id, payloadHash: values.payload_hash, result };
      return { numberOfRecordsUpdated: 1 };
    }
    return { numberOfRecordsUpdated: 1 };
  };
  return { api, calls, revision: () => dataRevision };
}

function selectCommand(operationIdValue) {
  return {
    action: "select",
    operationId: operationIdValue,
    selections: [{ observationId: "obs-1", purpose: "public" }]
  };
}

test("Scheduler occurrence IDs are stable across duplicate delivery and separate refresh from backfill", () => {
  const scheduled = { action: "refresh", id: "daily-2026-12-18T12:15:00Z" };
  assert.deepEqual(collector.validateAction(scheduled), { action: "refresh" });
  assert.equal(collector.operationSeedFor(scheduled, { awsRequestId: "retry-1" }), scheduled.id);
  assert.equal(collector.operationSeedFor(scheduled, { awsRequestId: "retry-2" }), scheduled.id);

  const refresh = operationId(scheduled.id, "refresh", "traffic", "personal-site", "2026-12");
  const duplicateRefresh = operationId(scheduled.id, "refresh", "traffic", "personal-site", "2026-12");
  const backfill = operationId(scheduled.id, "backfill", "traffic", "personal-site", "2026-12");
  assert.equal(refresh, duplicateRefresh, "duplicate Scheduler deliveries must share the operation ID");
  assert.notEqual(refresh, backfill, "refresh and backfill must remain independent operations");
  assert.throws(() => collector.validateAction({ action: "refresh", id: "" }), (error) => error.code === "ACTION_INVALID");
});

test("measurement receipt recovers a commit response lost after persistence without a second revision", async () => {
  const { api, calls, revision } = fakeMeasurementApi({ commitResponse: "after" });
  const command = selectCommand("f5-after-commit");
  const first = await measurements.runMeasurementStore(command, { dataApi: api });
  const second = await measurements.runMeasurementStore(command, { dataApi: api });
  assert.deepEqual(second.receipt, first.receipt);
  assert.equal(first.dataRevision, 1);
  assert.equal(revision(), 1);
  assert.equal(calls.filter(({ operation }) => operation === "CommitTransaction").length, 3,
    "the lost commit, read-receipt transaction, and explicit replay are observable");
});

test("measurement retries the same operation ID when the uncertain commit did not persist", async () => {
  const { api, revision } = fakeMeasurementApi({ commitResponse: "before" });
  const command = selectCommand("f5-before-commit");
  const result = await measurements.runMeasurementStore(command, { dataApi: api });
  const replay = await measurements.runMeasurementStore(command, { dataApi: api });
  assert.deepEqual(replay.receipt, result.receipt);
  assert.equal(result.dataRevision, 1);
  assert.equal(revision(), 1, "retry after an absent receipt commits exactly once");
});

test("the rendered schedule carries Scheduler's native occurrence substitution", () => {
  const schedule = Object.values(JSON.parse(renderInfra()).Resources).find((item) => item.Type === "AWS::Scheduler::Schedule");
  assert.equal(schedule.Properties.Target.Input, '{"action":"refresh","id":"daily-<aws.scheduler.scheduled-time>"}');
});
