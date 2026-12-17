import assert from "node:assert/strict";
import test from "node:test";
import { acquisitionMonths } from "../infra/audience-production-runtime.mjs";

test("daily refresh closes December before moving on to partial January reports", () => {
  const ga = { kind: "traffic", timeZone: "America/Argentina/Cordoba" };
  assert.deepEqual(acquisitionMonths(ga, new Date("2027-01-04T01:00Z")), ["2026-12"]);
  assert.deepEqual(acquisitionMonths(ga, new Date("2027-01-04T12:15Z")), ["2026-12", "2027-01"]);
  assert.deepEqual(acquisitionMonths(ga, new Date("2027-01-07T12:15Z")), ["2027-01"]);
  assert.deepEqual(acquisitionMonths({kind:"emailActivity"}, new Date("2027-01-03T12:15Z")), ["2026-12"]);
  assert.deepEqual(acquisitionMonths({kind:"verified-signups"}, new Date("2027-01-01T12:15Z")), ["2026-12"]);
  assert.deepEqual(acquisitionMonths({kind:"subscriptionSignups"}, new Date("2027-01-02T12:15Z")), ["2026-12", "2027-01"]);
});

test("historical backfill never labels a fresh snapshot or rolling public period as a past month", () => {
  const now = new Date("2027-01-02T12:15Z");
  for (const kind of ["subscriptionStock","articleViews","directoryViews","directoryOutboundClicks","articleSearchClicks","recordings","robot-product","counterSnapshot"]) {
    assert.deepEqual(acquisitionMonths({kind}, now, "2026-11"), []);
    assert.deepEqual(acquisitionMonths({kind}, now), ["2027-01"]);
  }
  assert.deepEqual(acquisitionMonths({kind:"sessions"}, now, "2026-11"), ["2026-11"]);
});
