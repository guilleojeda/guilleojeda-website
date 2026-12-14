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
        if (sql.includes("day, language, path, views")) return [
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
