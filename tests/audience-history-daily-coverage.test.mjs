import test from "node:test";
import assert from "node:assert/strict";
import { createAudienceHistoryQueries } from "../infra/audience-history-queries.mjs";

test("series and evidence use the same daily coverage even when the whole interval is partial", async () => {
  const range = { start: "2026-12-07", end: "2026-12-08", language: "all" };
  for (const sampled of [false, true]) {
    const next = sampled ? "partial" : "complete";
    const report = {
      id: "traffic", timeZone: "UTC", periodStart: range.start, periodEnd: "2026-12-09",
      status: sampled ? "partial" : "complete",
      qualifications: sampled ? ["partial-day-overlap", "sampled"] : ["partial-day-overlap"],
      coverage: [
        { start: range.start, end: range.end, status: "partial" },
        { start: range.end, end: "2026-12-09", status: next }
      ]
    };
    const group = { sourceId: "robot-runner", reportName: "traffic", reports: [report] };
    const query = createAudienceHistoryQueries({
      read: async (_, sql) => {
        if (sql.includes("count(*)")) return [[2]];
        if (sql.includes("day, language, path, views") || sql.includes("AS language")) return [
          [range.start, "es", "/", 18, "a", report.id],
          [range.end, "es", "/", 1, "b", report.id]
        ];
        return [];
      }
    });
    const options = { groups: [group], group, range, focus: group.sourceId };
    const series = await query.series("tx", options);
    const detail = await query.detail("tx", options);
    assert.equal(detail.coverage, "partial");
    assert.deepEqual(series.map(day => day.coverage.views), ["partial", next]);
    assert.deepEqual(detail.rows.map(row => row.coverage), ["partial", next]);
  }
});

test("series status follows the witness day instead of a whole-range quantity flag", async () => {
  const range = { start: "2026-12-07", end: "2026-12-09", language: "es" };
  const report = {
    id: "traffic", timeZone: "UTC", periodStart: range.start, periodEnd: "2026-12-10",
    status: "complete", coverage: [{ start: range.start, end: "2026-12-10", status: "complete" }]
  };
  const group = { sourceId: "robot-runner", reportName: "traffic", reports: [report] };
  const query = createAudienceHistoryQueries({ read: async (_, sql) => {
    if (sql.includes("WITH selected AS MATERIALIZED")) return [[JSON.stringify([
      [0, "2026-12-07", "es", null, "UTC", null, 1],
      [0, "2026-12-08", "es", null, "UTC", 0, 0]
    ])]];
    if (sql.includes("count(*)")) return [[0]];
    return [];
  } });
  const series = await query.series("tx", { groups: [group], range, focus: group.sourceId });
  assert.deepEqual(series.map(({ date, views, status }) => [date, views, status.views]), [
    ["2026-12-07", null, "unknown"],
    ["2026-12-08", 0, "complete"],
    ["2026-12-09", 0, "complete"]
  ]);
});

test("destination coverage includes days with zero arrivals for the same connection, language and zone", async () => {
  const range = { start: "2026-03-01", end: "2026-03-04", language: "all" };
  const zone = "UTC";
  const from = "personal-site";
  const to = "donde-aprendo-aws";
  const groups = ["inbound", "outbound"].map((reportName, index) => ({
    sourceId: index ? from : to, reportName,
    reports: [{ id: String(index), timeZone: zone, status: "complete",
      coverage: [{ start: range.start, end: index ? "2026-03-05" : "2026-03-03", status: "complete" }] }]
  }));
  const rows = [
    [0, range.start, "unassigned", from, zone, 57],
    [1, range.start, "unassigned", to, zone, 75],
    [1, "2026-03-02", "unassigned", to, zone, 11],
    [1, "2026-03-03", "unassigned", to, zone, 13],
    [1, "2026-03-02", "es", to, zone, 9]
  ];
  const query = createAudienceHistoryQueries({ read: async () => [[JSON.stringify(rows)]] });
  const { edges } = await query.directGraph("tx", { groups, range });
  const arrivals = edges.find(edge => edge.unit === "sessions");
  assert.equal(arrivals.value, 57);
  assert.equal(arrivals.observations.find(entry => entry.unit === "clicks").value, 86);
  assert.equal(arrivals.end, "2026-03-02");
  assert.equal(edges.find(edge => edge.unit === "clicks").value, 22);
});

test("an empty fully covered sessions report gives a visible zero denominator", async () => {
  const range = { start: "2026-03-01", end: "2026-03-01", language: "all" };
  const source = "personal-site";
  const groups = ["inbound", "outbound", "sessions"].map((reportName, index) => ({
    sourceId: source, reportName, reports: [{
      id: String(index), timeZone: "UTC", status: "complete",
      coverage: [{ start: range.start, end: "2026-03-02", status: "complete" }]
    }]
  }));
  const rows = [[0, range.start, "es", "search", "UTC", 4], [1, range.start, "es", "meetup", "UTC", 2]];
  const query = createAudienceHistoryQueries({ read: async () => [[JSON.stringify(rows)]] });
  const [path] = await query.paths("tx", { groups, range, source });
  assert.equal(path.denominator, 0);
  assert.equal(path.value, null);
  assert.equal(path.reason, "missing-positive-denominator");
});
