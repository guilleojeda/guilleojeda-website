import assert from "node:assert/strict";
import test from "node:test";
import { normalizeReport } from "../infra/audience-measurement-store.mjs";

test("a dated provider capture inherits the evidence for its own day", () => {
  const start = "2026-12-01", middle = "2026-12-02", end = "2026-12-03";
  const scope = { surfaceId: "simple-aws", provider: "beehiiv", kind: "subscriptionStock",
    definitionVersion: 1, timeZone: "UTC", selector: { language: "en", publicationId: "pub_test" } };
  const report = normalizeReport({ scope, sliceKey: "2026-12", start, end, observedAt: end + "T01:00:00.000Z",
    coverage: [{ start, end: middle, status: "complete" }, { start: middle, end, status: "partial" }],
    rows: [{ date: start, activeSubscriptions: 70 }, { date: middle, activeSubscriptions: 80 }] });
  assert.deepEqual(report.observations.map(row => row.coverage), ["complete", "partial"]);
});
