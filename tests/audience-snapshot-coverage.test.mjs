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

test("rejects conflicting, out-of-range or fractional provider captures", () => {
  const start = "2026-12-01", end = "2026-12-02";
  const scope = { surfaceId: "simple-aws", provider: "beehiiv", kind: "postStats",
    definitionVersion: 1, timeZone: "UTC", selector: { language: "en", publicationId: "pub_test" } };
  const input = rows => normalizeReport({ scope, sliceKey: "2026-12", start, end, observedAt: end + "T01:00:00.000Z", rows });
  const row = { date: start, platform: "both", providerId: "post_a", webViews: 10, email: { opens: null } };
  assert.throws(() => input([{ ...row, webViews: 1.5 }]), { code: "invalid_count" });
  assert.throws(() => input([{ ...row, date: end }]), { code: "invalid_row" });
  assert.throws(() => input([row, { ...row, webViews: 20 }]), { code: "duplicate_measurement_grain" });
  assert.deepEqual(input([row]).observations.map(item => item.value), [10, null]);
});
