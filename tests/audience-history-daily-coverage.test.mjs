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
      [0, "2026-12-07", "es", null, "UTC", null, 1, 1],
      [0, "2026-12-08", "es", null, "UTC", 0, 0, 1]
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
    [0, range.start, "unassigned", from, zone, 57, 0, 1],
    [1, range.start, "unassigned", to, zone, 75, 0, 1],
    [1, "2026-03-02", "unassigned", to, zone, 11, 0, 1],
    [1, "2026-03-03", "unassigned", to, zone, 13, 0, 1],
    [1, "2026-03-02", "es", to, zone, 9, 0, 1]
  ];
  const query = createAudienceHistoryQueries({ read: async () => [[JSON.stringify(rows)]] });
  const { edges } = await query.directGraph("tx", { groups, range });
  const arrivals = edges.find(edge => edge.observations.some(entry => entry.unit === "sessions"));
  const arrival = arrivals.observations.find(entry => entry.unit === "sessions");
  assert.equal(arrival.value, 57);
  assert.equal(arrivals.observations.find(entry => entry.unit === "clicks").value, 86);
  assert.equal(arrival.periodEnd, "2026-03-01", "the arrival observation keeps its own interval");
  const separate = edges.find(edge => edge.observations.every(entry => entry.unit === "clicks"));
  assert.equal(separate.observations[0].value, 22);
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
  const rows = [[0, range.start, "es", "search", "UTC", 4, 0, 1], [1, range.start, "es", "meetup", "UTC", 2, 0, 1]];
  const query = createAudienceHistoryQueries({ read: async () => [[JSON.stringify(rows)]] });
  const [path] = await query.paths("tx", { groups, range, source });
  assert.equal(path.denominator, 0);
  assert.equal(path.value, null);
  assert.equal(path.reason, "missing-positive-denominator");
});

test("an identified-language null denominator invalidates every dependent path without hiding direct facts", async () => {
  for (const language of ["es", "en"]) {
    const range = { start: "2026-01-01", end: "2026-01-01", language };
    const group = (reportName) => ({ sourceId: "site", reportName, reports: [{ id: reportName,
      scopeId: reportName, revision: 1, provider: "ga4", definitionVersion: 1, selector: {}, status: "complete",
      timeZone: "UTC", periodStart: "2026-01-01", periodEnd: "2026-01-02",
      coverage: [{ start: "2026-01-01", end: "2026-01-02", status: "complete" }] }] });
    const groups = [group("inbound"), group("outbound")];
    const rows = [
      [0, "2026-01-01", language, "source-a", "UTC", 3, 0, 1],
      [0, "2026-01-01", language, "source-b", "UTC", 4, 0, 1],
      [0, "2026-01-01", language, "source-c", "UTC", null, 1, 1],
      [1, "2026-01-01", language, "destination", "UTC", 5, 0, 1]
    ];
    const query = createAudienceHistoryQueries({ read: async (_transactionId, sql) =>
      sql.includes("jsonb_to_recordset") ? [[JSON.stringify(rows)]] : [] });
    const graph = await query.directGraph("tx", { groups, range, focus: "site" });
    const inboundMetric = graph.nodes.find(({ id }) => id === "site")?.metrics.find(({ report }) => report === "inbound");
    assert.deepEqual({ value: inboundMetric?.value, status: inboundMetric?.status, quantityStatus: inboundMetric?.quantityStatus },
      { value: 7, status: "partial", quantityStatus: "partial" });
    const directValues = graph.graph?.edges ?? graph.edges;
    assert.deepEqual(directValues.flatMap(({ observations }) => observations ?? [])
      .filter(({ metric }) => ["inbound", "outbound"].includes(metric)).map(({ metric, value }) => [metric, value]).sort(),
      [["inbound", 3], ["inbound", 4], ["outbound", 5]]);
    const paths = await query.paths("tx", { groups, range, language, source: "site" });
    assert.equal(paths.length, 2);
    assert.ok(paths.every(({ value, reason, coverage }) => value === null && reason === "missing-compatible-cohort" && coverage === "partial"));
  }
});

test("unassigned uncertainty on an unrelated origin does not block identified-language paths", async () => {
  const range = { start: "2026-01-01", end: "2026-01-01", language: "es" };
  const group = (reportName) => ({ sourceId: "site", reportName, reports: [{ id: reportName,
    scopeId: reportName, revision: 1, provider: "ga4", definitionVersion: 1, selector: {}, status: "complete",
    timeZone: "UTC", periodStart: "2026-01-01", periodEnd: "2026-01-02",
    coverage: [{ start: "2026-01-01", end: "2026-01-02", status: "complete" }] }] });
  const groups = [group("inbound"), group("outbound")];
  const rows = [
    [0, "2026-01-01", "es", "source-a", "UTC", 3, 0, 1],
    [0, "2026-01-01", "es", "source-b", "UTC", 4, 0, 1],
    [0, "2026-01-01", "unassigned", "source-c", "UTC", null, 1, 1],
    [1, "2026-01-01", "es", "destination", "UTC", 5, 0, 1]
  ];
  const query = createAudienceHistoryQueries({ read: async (_transactionId, sql) =>
    sql.includes("jsonb_to_recordset") ? [[JSON.stringify(rows)]] : [] });
  const paths = await query.paths("tx", { groups, range, language: "es", source: "site" });
  assert.deepEqual(paths.map(({ source, value, reason, coverage }) => ({ source, value, reason, coverage })), [
    { source: "source-a", value: 15 / 7, reason: null, coverage: "complete" },
    { source: "source-b", value: 20 / 7, reason: null, coverage: "complete" }
  ]);
});

test("growth does not turn a partial endpoint into an exact change", () => {
  const query = createAudienceHistoryQueries({ read: async () => [] });
  const partial = query.growth([
    { date: "2026-01-01", views: 7, status: { views: "partial" } },
    { date: "2026-01-02", views: 9, status: { views: "complete" } }
  ]).views;
  assert.deepEqual(partial.change,
    { value: null, unit: "views", status: "unknown", quantityStatus: "unknown", basis: "derived", reason: "incomplete-endpoint" });
  assert.deepEqual(partial.rate,
    { value: null, unit: "ratio", status: "unknown", quantityStatus: "unknown", basis: "derived", reason: "incomplete-endpoint" });
  assert.deepEqual({ date: partial.firstEndpoint.date, value: partial.firstEndpoint.value,
    status: partial.firstEndpoint.status, coverage: partial.firstEndpoint.coverage },
  { date: "2026-01-01", value: 7, status: "partial", coverage: "unknown" });
  const complete = query.growth([
    { date: "2026-01-01", views: 7, status: { views: "complete" } },
    { date: "2026-01-02", views: 9, status: { views: "complete" } }
  ]).views;
  assert.deepEqual({ change: complete.change, rate: complete.rate }, {
    change: { value: 2, unit: "views", status: "complete", quantityStatus: "complete", basis: "derived", reason: null },
    rate: { value: 2 / 7, unit: "ratio", status: "complete", quantityStatus: "complete", basis: "derived", reason: null }
  });
  const zero = query.growth([
    { date: "2026-01-01", views: 0, coverage: { views: "complete" }, status: { views: "complete" },
      language: "all", timeZone: { views: "UTC" }, population: { views: "population" } },
    { date: "2026-01-02", views: 9, coverage: { views: "complete" }, status: { views: "complete" },
      language: "all", timeZone: { views: "UTC" }, population: { views: "population" } }
  ]).views;
  assert.deepEqual({ change: zero.change.value, changeStatus: zero.change.status,
    rate: zero.rate.value, rateStatus: zero.rate.status, rateReason: zero.rate.reason },
  { change: 9, changeStatus: "complete", rate: null, rateStatus: "unknown", rateReason: "zero-denominator" });
  const finalUnknown = query.growth([
    { date: "2026-01-01", views: 7, coverage: { views: "complete" }, status: { views: "complete" } },
    { date: "2026-01-02", views: null, coverage: { views: "partial" }, status: { views: "unknown" } }
  ]).views;
  assert.deepEqual({ first: finalUnknown.firstEndpoint.value, last: finalUnknown.lastEndpoint.value,
    change: finalUnknown.change.value, rate: finalUnknown.rate.value,
    lastDate: finalUnknown.lastEndpoint.date, reason: finalUnknown.change.reason },
  { first: 7, last: null, change: null, rate: null, lastDate: "2026-01-02", reason: "incomplete-endpoint" });
  const incompatible = query.growth([
    { date: "2026-01-01", views: 1, coverage: { views: "complete" }, status: { views: "complete" },
      timeZone: { views: "UTC" }, population: { views: "first" } },
    { date: "2026-01-02", views: 2, coverage: { views: "complete" }, status: { views: "complete" },
      timeZone: { views: "UTC" }, population: { views: "second" } }
  ]).views;
  assert.deepEqual({ change: incompatible.change.value, rate: incompatible.rate.value,
    changeReason: incompatible.change.reason, rateReason: incompatible.rate.reason },
  { change: null, rate: null, changeReason: "incompatible-population", rateReason: "incompatible-population" });
});

test("article language measurements retain the certainty of each component", async () => {
  const group = { sourceId: "site", reportName: "traffic", reports: [{ id: "r", scopeId: "s", revision: 1,
    reportKind: "traffic", surfaceId: "site", status: "complete", timeZone: "UTC",
    coverage: [{ start: "2026-01-01", end: "2026-01-02", status: "complete" }],
    qualifications: { instrumentation: [{ start: "2026-01-01", end: "2026-01-02", section: "/", exhaustive: true }] } }] };
  const run = async (nullLanguage) => {
    const query = createAudienceHistoryQueries({ pageSize: 1, read: async (_transactionId, sql) => {
      if (sql.includes("SELECT id, source_id, provider_id, origin_title")) return [["publication", "site", "provider", "Article", "es", "2026-01-01", "https://site.test/article", "web", "present", "include", null, null, false, null, false, null, false, null, false, null, null, null, null, 1]];
      if (sql.includes("SELECT path, valid_start")) return [["/article", "2026-01-01", "2026-01-02", "publication", {}, 1]];
      if (sql.includes("SELECT t.day,")) return [["2026-01-01", "es", "native", "/article", 7, "r", 1, "2026-01-01", "2026-01-02", {}, 1],
        ["2026-01-01", "en", "native", "/article", 9, "r", 2, "2026-01-01", "2026-01-02", {}, 1]];
      if (sql.includes("SELECT a.day,") || sql.includes("SELECT c.day,") || sql.includes("SELECT o.id,")) return [];
      if (sql.includes("SELECT count(*) FILTER")) return sql.includes("sum(t.views)") ? [[3, 16, 1, 0, null]] : [[0, null, 0, 0, null]];
      if (sql.includes("AS language, count(*), sum(t.views)")) return [["es", nullLanguage === "es" ? 2 : 1, 7, nullLanguage === "es" ? 1 : 0],
        ["en", nullLanguage === "en" ? 2 : 1, 9, nullLanguage === "en" ? 1 : 0]];
      if (sql.includes("SELECT count(*)")) return [[0]];
      throw new Error(`Unexpected SQL: ${sql}`);
    } });
    return query.article("tx", { source: "site", publicationId: "publication", range: { start: "2026-01-01", end: "2026-01-01", language: "all" },
      language: "all", selectedGroups: [group] });
  };
  const englishNull = (await run("en")).totals.byLanguage;
  const spanishNull = (await run("es")).totals.byLanguage;
  assert.deepEqual({ value: englishNull.es.value, status: englishNull.es.status }, { value: 7, status: "complete" });
  assert.deepEqual({ value: englishNull.en.value, status: englishNull.en.status }, { value: 9, status: "partial" });
  assert.deepEqual({ value: spanishNull.es.value, status: spanishNull.es.status }, { value: 7, status: "partial" });
  assert.deepEqual({ value: spanishNull.en.value, status: spanishNull.en.status }, { value: 9, status: "complete" });
});
