import assert from "node:assert/strict";
import test from "node:test";
import { readPublicationHistory } from "../infra/audience-publication-history.mjs";
import { coverageForDay, groupCoverage } from "../infra/audience-history-queries.mjs";

test("publication history keeps raw values and effective dated coverage per scope", async () => {
  const calls = [];
  const inputs = [];
  const api = async (operation, input) => {
    if (operation === "BeginTransaction") return { transactionId: "tx" };
    if (operation === "CommitTransaction" || operation === "RollbackTransaction") return {};
    calls.push(input.sql);
    inputs.push(input);
    if (input.sql.startsWith("SET TRANSACTION")) return { records: [] };
    if (input.sql.startsWith("SELECT data_revision")) return { records: [[{ longValue: 1 }]] };
    if (input.sql.includes("SELECT count(*) FROM facts")) return { records: [[{ longValue: 1 }]] };
    if (input.sql.includes("SELECT day, surface_id")) return { records: [[
      { stringValue: "2026-01-01" }, { stringValue: "site" }, { stringValue: "/article" },
      { stringValue: "publication" }, { stringValue: "en" }, { stringValue: "views" },
      { longValue: 7 }, { stringValue: "report" }, { longValue: 1 }, { stringValue: "scope" },
      { stringValue: input.sql.includes("report_coverage") ? "complete" : "complete" },
      { booleanValue: input.sql.includes("partialDays") }
    ]] };
    if (input.sql.includes("FROM audience_catalog.publication_path p WHERE")) return { records: [] };
    throw new Error(`Unexpected SQL: ${input.sql}`);
  };
  const result = await readPublicationHistory({ surfaceId: "site", path: "/article", start: "2026-01-01", end: "2026-01-02" }, api);
  assert.equal(result.rows[0].value, 7);
  assert.equal(result.rows[0].coverage, "partial");
  assert.equal(result.rows[0].quantityStatus, "partial");
  assert.equal(result.rows[0].reason, "coverage-partial");
  assert.equal(calls.some((sql) => sql.includes("sum(value)")), false);
  assert.ok(calls.some((sql) => sql.includes("t.lookup_path = :path_lookup")));
  assert.ok(calls.some((sql) => sql.includes("p.path = :path_lookup")));
  assert.ok(calls.some((sql) => sql.includes("partialDays")));
  assert.equal(calls.some((sql) => sql.includes("regexp_replace")), false);
  const lookupParameter = inputs.flatMap((input) => input.parameters ?? []).find(({ name }) => name === "path_lookup");
  assert.equal(lookupParameter?.value?.stringValue, "/article");
  assert.equal(groupCoverage({ reports: [{ status: "complete", coverage: [{ start: "2026-01-01", end: "2026-01-02", status: "complete" }], qualifications: { partialDays: ["2026-01-01"] } }] },
    { start: "2026-01-01", end: "2026-01-01" }), "partial",
    "History applies the same partialDays override to the same dated fact");
  assert.equal(groupCoverage({ reports: [{ status: "unknown", coverage: [{ start: "2026-01-01", end: "2026-01-02", status: "complete" }] }] },
    { start: "2026-01-01", end: "2026-01-01" }), "complete",
    "a header unknown does not downgrade a complete dated day");
  for (const [segmentStatus, expected] of [[null, "partial"], ["complete", "partial"], ["partial", "partial"],
    ["unknown", "unknown"], ["failed", "unknown"], ["not-applicable", "unknown"]]) {
    assert.equal(coverageForDay(segmentStatus, true), expected, `partialDays policy for ${segmentStatus ?? "missing"} segment`);
  }
});
