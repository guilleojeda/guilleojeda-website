import assert from "node:assert/strict";
import test from "node:test";
import collector from "../infra/content-stats-collector.cjs";

const receipt = { operationId: "collector-refresh-abc", action: "acquire" };
const measurement = {
  source: "donde-aprendo-aws", kind: "directoryViews", sliceKey: "2026-12",
  status: "succeeded", receipt, dataRevision: 341, observationCount: 5,
  report: { status: "partial", observedAt: "2026-12-17T12:15:00Z",
    scope: { selector: "private-selector" }, coverage: [{ status: "partial", start: "2026-12-01", end: "2026-12-18" }] }
};
const catalog = { source: "caylent", status: "succeeded", dataRevision: 340, count: 40,
  receipt: { operationId: "collector-discover-abc", action: "discover" } };
const summary = (unit, discovery = catalog) => collector.collectionSummary(
  { action: "refresh", catalog: [discovery], measurements: [unit],
    publication: { confirmed: true, sha256: "a".repeat(64) } }, "request-1");

test("a confirmed publication with a retained interval exposes partial coverage and both receipts", () => {
  const record = summary(measurement);
  assert.equal(record.event, "content_stats_production_collection_partial");
  assert.equal(record.requestId, "request-1");
  assert.equal(record.catalog[0].operationId, catalog.receipt.operationId);
  assert.equal(record.catalog[0].count, 40);
  const row = record.measurements[0];
  assert.equal(row.operationId, receipt.operationId);
  assert.equal(row.sliceKey, "2026-12");
  assert.equal(row.reportStatus, "partial");
  assert.equal(row.observedAt, measurement.report.observedAt);
  assert.deepEqual(row.coverage, measurement.report.coverage);
  assert.equal(row.observationCount, 5);
  assert.ok(!JSON.stringify(record).includes("private-selector"));
});

test("catalog failures, missing receipts and incomplete subranges cannot look like full collection", () => {
  const unit = { ...measurement, report: { ...measurement.report, status: "complete", coverage: [{status: "complete"}] } };
  assert.equal(summary(unit).event, "content_stats_production_collection_succeeded");
  for (const record of [
    summary(unit, { source: "caylent", status: "failed", code: "CATALOG_ACQUISITION_FAILED" }),
    summary({ ...unit, receipt: undefined }), summary({ ...unit, status: "failed" }),
    summary({ ...unit, report: { ...unit.report, coverage: [{status:"partial"}] } })
  ]) assert.equal(record.event, "content_stats_production_collection_partial");
});
