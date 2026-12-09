import assert from "node:assert/strict";
import test from "node:test";
import {
  parsePersonalAnalyticsSelection,
  personalAnalyticsScopeFingerprint,
  personalHistoryRangeForMonth,
  validatePersonalHistory
} from "../infra/personal-analytics.cjs";

const base = {
  propertyId: "987654321",
  hostname: "guilleojeda.com",
  timeZone: "America/Argentina/Cordoba",
  recordedSince: "2026-12-01"
};

test("personal historical selector keeps a proven partial range separate from live D-3 coverage", () => {
  const selection = parsePersonalAnalyticsSelection({
    ...base,
    activationDate: "2026-11-30",
    historical: { startDate: "2026-09-01", endDate: "2026-09-25" }
  });
  assert.deepEqual(personalHistoryRangeForMonth(selection, "2026-09", Date.parse("2027-01-05T12:00:00Z")), {
    startDate: "2026-09-01", endDate: "2026-09-25", partial: true
  });
  assert.deepEqual(personalHistoryRangeForMonth(selection, "2026-12", Date.parse("2027-01-05T12:00:00Z")), {
    startDate: "2026-12-01", endDate: "2026-12-31", partial: false
  });
  assert.deepEqual(personalHistoryRangeForMonth(selection, "2026-11", Date.parse("2027-01-05T12:00:00Z")), {
    startDate: "2026-11-30", endDate: "2026-11-30", partial: false, partialDays: ["2026-11-30"]
  });
  const activationSelection = parsePersonalAnalyticsSelection({
    ...base,
    activationDate: "2026-12-08",
    recordedSince: "2026-12-09"
  });
  assert.deepEqual(personalHistoryRangeForMonth(activationSelection, "2026-12", Date.parse("2026-12-15T12:00:00Z")), {
    startDate: "2026-12-08", endDate: "2026-12-12", partial: false, partialDays: ["2026-12-08"]
  });
  assert.deepEqual(personalHistoryRangeForMonth(selection, "2027-01", Date.parse("2027-01-05T12:00:00Z")), {
    startDate: "2027-01-01", endDate: "2027-01-02", partial: false
  });
  assert.notEqual(personalAnalyticsScopeFingerprint(selection), personalAnalyticsScopeFingerprint(base));
});

test("personal historical and activation selectors reject overlap or unverifiable activation days", () => {
  assert.throws(() => parsePersonalAnalyticsSelection({
    ...base,
    activationDate: "2026-11-29"
  }), /PERSONAL_ANALYTICS_CONFIGURATION_INVALID/);
  assert.throws(() => parsePersonalAnalyticsSelection({
    ...base,
    historical: { startDate: "2026-11-01", endDate: "2026-12-01" }
  }), /PERSONAL_ANALYTICS_CONFIGURATION_INVALID/);
  assert.throws(() => parsePersonalAnalyticsSelection({
    ...base,
    recordedSince: "2027-01-01",
    activationDate: "2026-12-31",
    historical: { startDate: "2026-12-01", endDate: "2026-12-30" }
  }), /PERSONAL_ANALYTICS_CONFIGURATION_INVALID/);
});

test("partial historical reports retain their interval and measured rows without filling the gap", () => {
  const value = {
    schemaVersion: 1,
    source: "personal-site",
    month: "2026-09",
    scopeId: "a".repeat(64),
    timeZone: base.timeZone,
    reports: {
      traffic: {
        startDate: "2026-09-01", endDate: "2026-09-25", observedAt: "2026-12-08T12:00:00.000Z",
        status: "partial", rows: [{ date: "2026-09-25", language: "en", path: "/", views: 56 }]
      },
      sessions: {
        startDate: "2026-09-01", endDate: "2026-09-25", observedAt: "2026-12-08T12:00:00.000Z",
        status: "partial", rows: [{ date: "2026-09-25", sessions: 48 }]
      },
      inbound: {
        startDate: "2026-09-01", endDate: "2026-09-25", observedAt: "2026-12-08T12:00:00.000Z",
        status: "partial", rows: []
      },
      outbound: {
        startDate: "2026-09-01", endDate: "2026-09-25", observedAt: "2026-12-08T12:00:00.000Z",
        status: "partial", rows: [{
          date: "2026-09-25", language: "en", path: "/", destinationId: "simple-aws", clicks: 11
        }]
      }
    }
  };
  assert.equal(validatePersonalHistory(value, "2026-09"), true);
  assert.equal(value.reports.traffic.rows.some(({ date }) => date === "2026-09-26"), false);
  value.reports.traffic.status = "complete";
  value.reports.traffic.partialDays = ["2026-09-25"];
  assert.equal(validatePersonalHistory(value, "2026-09"), true);
});
