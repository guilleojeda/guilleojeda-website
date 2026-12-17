import assert from "node:assert/strict";
import test from "node:test";
import forecast from "../infra/audience-forecast.cjs";

const activity = { id: "article:result:en", type: "article", surface: "result", language: "en", title: "Result" };

test("a forecast computes one identified result and comparison order uses references", () => {
  const query = { horizon: 30, language: "en", metric: "reach", sort: "total" };
  const calculated = forecast.calculateForecast({ query, activities: [activity], owner: { forecast: { effort: [
    { activityId: activity.id, minutes: 120 },
  ] } }, baselines: new Map([[activity.id, { value: 40, status: "complete", unit: "views" }]]) });
  const row = calculated.activities[0];
  const result = row.forecast.result;
  assert.equal(result.resultId, "forecast:article:result:en:30:en:reach::views:strict");
  assert.deepEqual({ value: result.value, status: result.status, unit: result.unit, effortHours: result.effortHours, perHour: result.perHour },
    { value: 40, status: "complete", unit: "views", effortHours: 2, perHour: 20 });
  assert.deepEqual(calculated.rankingRefs, [{ activityId: activity.id, resultId: result.resultId, rank: 1 }]);
  assert.equal(calculated.ranking[0].resultId, result.resultId);
  assert.equal(calculated.ranking[0].perHour, 20);
});

test("different destinations do not share a comparison rank group", () => {
  const make = (id, destination) => ({ id, type: "article", surface: "result", language: "en", title: id });
  const activities = [make("article:a", "a"), make("article:b", "b")];
  const rows = activities.map((item, index) => ({ activityId: item.id, horizon: 30, kind: "eligible-people", destination: index ? "other" : "target", value: 10, unit: "people" }));
  rows.push({ activityId: activities[0].id, horizon: 30, kind: "conversion-rate", destination: "target", value: 0.5, inputUnit: "people", outputUnit: "signups" });
  const owner = { forecast: { assumptions: rows } };
  const query = { horizon: 30, language: "en", metric: "growth", destination: "target", sort: "total" };
  const calculated = forecast.calculateForecast({ query, activities, owner });
  const rankable = calculated.ranking.filter(({ rank }) => rank !== null);
  assert.equal(rankable.length, 1);
  assert.equal(rankable[0].id, "article:a");
});

test("result basis follows each outcome's dependencies instead of the article baseline", () => {
  const activity = { id: "article:independent:en", type: "article", surface: "independent", language: "en", title: "Independent" };
  const owner = { forecast: { assumptions: [
    { activityId: activity.id, horizon: 30, kind: "combined-people", value: 100, unit: "people", basis: "owner-assumption" },
    { activityId: activity.id, horizon: 30, kind: "new-fraction", value: 0.5, basis: "owner-assumption" },
    { activityId: activity.id, horizon: 30, kind: "new-fraction", source: "other-surface", value: 0.1, basis: "conditional" },
    { activityId: activity.id, horizon: 30, kind: "eligible-people", destination: "robot-runner", value: 40, unit: "people", basis: "owner-assumption" },
    { activityId: activity.id, horizon: 30, kind: "conversion-rate", destination: "robot-runner", value: 0.25, inputUnit: "people", outputUnit: "signups", basis: "owner-assumption" },
  ] } };
  const calculated = forecast.calculateForecast({
    query: { horizon: 30, language: "en", metric: "reach", sort: "total" }, activities: [activity], owner,
    baselines: new Map([[activity.id, { value: 100, status: "complete", unit: "views", evidence: { basis: "strict", coverage: "complete" } }]])
  });
  const results = calculated.activities[0].forecast.results;
  assert.equal(results.find(({ metric }) => metric === "reach").basis, "strict");
  assert.equal(results.find(({ metric }) => metric === "new-people").basis, "owner-assumption");
  assert.equal(results.find(({ metric }) => metric === "growth")?.basis, "owner-assumption");
});

test("missing independent outcomes do not inherit the article baseline", () => {
  const activity = { id: "article:missing-outcome:en", type: "article", surface: "missing-outcome", language: "en", title: "Missing outcome" };
  const owner = { forecast: { assumptions: [] } };
  const calculated = forecast.calculateForecast({
    query: { horizon: 30, language: "en", metric: "growth", destination: "absent", sort: "total" }, activities: [activity], owner,
    baselines: new Map([[activity.id, { value: 25, status: "estimated", unit: "views", evidence: { basis: "conditional", coverage: "partial", quantityStatus: "complete" } }]])
  });
  const result = calculated.activities[0].forecast.result;
  assert.deepEqual({ value: result.value, status: result.status, basis: result.basis, quantityStatus: result.quantityStatus, coverage: result.coverage },
    { value: null, status: "unknown", basis: "unknown", quantityStatus: "unknown", coverage: "unknown" });
});

test("unknown baseline coverage remains unknown in the canonical result", () => {
  const activity = { id: "article:missing:en", type: "article", surface: "missing", language: "en", title: "Missing" };
  const result = forecast.calculateForecast({
    query: { horizon: 30, language: "en", metric: "reach", sort: "total" }, activities: [activity],
    baselines: new Map([[activity.id, { value: null, status: "unknown", unit: "views", evidence: { basis: "strict", coverage: "unknown" } }]])
  }).activities[0].forecast.result;
  assert.equal(result.value, null);
  assert.equal(result.status, "unknown");
  assert.equal(result.quantityStatus, "unknown");
  assert.equal(result.coverage, "unknown");
  assert.equal(result.basis, "strict");
});

test("conditional cohort certainty stays separate from capture coverage and scenario", () => {
  const activity = { id: "article:conditional:en", type: "article", surface: "conditional", language: "en", title: "Conditional" };
  const make = (query, baseline) => forecast.calculateForecast({ query, activities: [activity],
    baselines: new Map([[activity.id, baseline]]) }).activities[0].forecast.result;
  const strictInEstimatedScenario = make({ horizon: 30, language: "en", metric: "reach", sort: "total", articleBasis: "estimated" },
    { value: 25, status: "complete", unit: "views", evidence: { basis: "strict", coverage: "complete", quantityStatus: "complete" } });
  assert.deepEqual({ basis: strictInEstimatedScenario.basis, quantityStatus: strictInEstimatedScenario.quantityStatus, coverage: strictInEstimatedScenario.coverage },
    { basis: "strict", quantityStatus: "complete", coverage: "complete" });
  const conditionalMean = make({ horizon: 30, language: "en", metric: "reach", sort: "total", articleBasis: "estimated" },
    { value: 25, status: "estimated", unit: "views", evidence: { basis: "conditional", coverage: "partial", quantityStatus: "complete" } });
  assert.deepEqual({ basis: conditionalMean.basis, status: conditionalMean.status, quantityStatus: conditionalMean.quantityStatus, coverage: conditionalMean.coverage },
    { basis: "conditional", status: "estimated", quantityStatus: "complete", coverage: "partial" });
  const conditionalPartial = make({ horizon: 30, language: "en", metric: "reach", sort: "total", articleBasis: "estimated" },
    { value: 25, status: "partial", unit: "views", evidence: { basis: "conditional", coverage: "partial", quantityStatus: "partial" } });
  assert.deepEqual({ status: conditionalPartial.status, quantityStatus: conditionalPartial.quantityStatus, coverage: conditionalPartial.coverage },
    { status: "partial", quantityStatus: "partial", coverage: "partial" });
});

test("a partial quantity cannot rank even when its graph and source report are complete", () => {
  const query = { horizon: 30, language: "all", metric: "reach", sort: "total" };
  const owner = { forecast: { effort: [{ activityId: activity.id, minutes: 60 }] } };
  const baselines = new Map([[activity.id, { value: 7, unit: "views", status: "complete",
    quantityStatus: "partial", coverage: "complete" }]]);
  const { activities, ranking } = forecast.calculateForecast({ query, activities: [activity], owner, baselines });
  const result = activities[0].forecast.result;
  assert.equal(result.value, 7);
  assert.equal(result.quantityStatus, "partial");
  assert.equal(ranking[0].rank, null);
  assert.equal(forecast.rankForecast(activities, { ...query, sort: "per-hour" })[0].rank, null);
});

test("estimated people and exposure remain distinct identified reach outcomes before a new fraction is supplied", () => {
  const query = { horizon: 30, language: "all", metric: "reach", sort: "total" };
  const owner = { forecast: { assumptions: [
    { activityId: activity.id, horizon: 30, kind: "combined-people", value: 160, unit: "people" }
  ], effort: [{ activityId: activity.id, minutes: 180 }] } };
  const baselines = new Map([[activity.id, { value: 200, unit: "views", status: "complete" }]]);
  const { activities } = forecast.calculateForecast({ query, activities: [activity], owner, baselines });
  const results = activities[0].forecast.results;
  const reach = results.filter(r => r.metric === "reach");
  assert.deepEqual(reach.map(r => [r.unit, r.value, r.perHour]).sort(), [["people", 160, 160/3], ["views", 200, 200/3]]);
  assert.equal(new Set(reach.map(r => r.resultId)).size, 2);
  assert.equal(results.find(r => r.metric === "new-people").value, null);
});

test("comparison uses unrounded values, stable ties and independent hours for two real writing estimates", () => {
  const a = "article:aws-for-engineers:en", b = "article:donde-aprendo-aws:es";
  const entries = [[a, 1527/62, 15], [b, 103/43, 15], ["z", 3.001, null], ["a", 3, 0], ["b", 3, 30], ["zero", 0, 60]];
  const query = { horizon: 30, language: "all", metric: "reach", sort: "total", articleBasis: "estimated" };
  const activities = entries.map(([id]) => ({ ...activity, id, language: id === b ? "es" : "en", surface: id.split(":")[1] || "result" }));
  const baselines = new Map(entries.map(([id, value]) => [id, { value, status: "estimated", unit: "views",
    quantityStatus: "complete", coverage: "complete", basis: "conditional" }]));
  const owner = { forecast: { effort: entries.filter(([, , m]) => m !== null).map(([activityId,, minutes]) => ({ activityId, minutes })) } };
  const result = forecast.calculateForecast({ query, activities, baselines, owner });
  const ranks = rows => rows.filter(r => r.rank !== null).map(r => [r.id, r.rank]);
  assert.deepEqual(ranks(result.ranking), [[a,1],["z",2],["a",3],["b",4],[b,5],["zero",6]]);
  const hourly = forecast.rankForecast(result.activities, { ...query, sort: "per-hour" });
  assert.deepEqual(ranks(hourly), [[a,1],[b,2],["b",3],["zero",4]]);
  for (const [id, value] of entries.slice(0,2)) {
    const row = hourly.find(r => r.id === id);
    assert.equal(row.perHour, value * 4);
    assert.equal(row.resultId, result.ranking.find(r => r.id === id).resultId);
  }
  for (const id of ["a","z"]) assert.equal(hourly.find(r => r.id === id).perHour, null);
});

test("canonical result ranking keeps units and unranked results in every definition group", () => {
  const result = (activityId, unit, value, extra = {}) => ({
    activityId,
    resultId: `forecast:${activityId}:${unit}`,
    metric: "reach",
    unit,
    value,
    status: "complete",
    quantityStatus: "complete",
    effortHours: 1,
    definition: { metric: "reach", unit, destination: null, horizon: 30, scenario: "strict" },
    ...extra,
  });
  const refs = forecast.rankResults([
    result("article:views:a", "views", 100),
    result("article:views:b", "views", 50, { quantityStatus: "partial" }),
    result("article:people:a", "people", 75),
    result("article:people:b", "people", null, { status: "unknown", quantityStatus: "unknown" }),
  ], "total");
  assert.deepEqual(refs, [
    { activityId: "article:people:a", resultId: "forecast:article:people:a:people", rank: 1 },
    { activityId: "article:people:b", resultId: "forecast:article:people:b:people", rank: null },
    { activityId: "article:views:a", resultId: "forecast:article:views:a:views", rank: 1 },
    { activityId: "article:views:b", resultId: "forecast:article:views:b:views", rank: null },
  ]);
});

test("canonical subjects distinguish same-unit people reach and comparable attendance", () => {
  const peopleActivity = { ...activity, id: "article:people-root", surface: "people-root" };
  const people = forecast.calculateForecast({
    query: { horizon: 30, language: "en", metric: "reach", sort: "total" }, activities: [peopleActivity],
    baselines: new Map([[peopleActivity.id, { value: 20, status: "complete", unit: "people" }]])
  }).activities[0].forecast.results.filter(({ metric }) => metric === "reach");
  assert.equal(new Set(people.map(({ resultId }) => resultId)).size, 2);
  assert.deepEqual(people.map(({ definition }) => definition.subject), ["exposure-people", "people-reach"]);

  const talk = { id: "talk:comparable", type: "talk", surface: "talks", language: "en", title: "Comparable talk" };
  const comparable = forecast.calculateForecast({
    query: { horizon: 30, language: "en", metric: "reach", sort: "total" }, activities: [talk],
    baselines: new Map([[talk.id, { value: 90, status: "complete", unit: "attendances",
      evidence: { comparable: ["delivery-a", "delivery-b"] } }]])
  }).activities[0].forecast.result;
  assert.equal(comparable.definition.subject, "attendance-per-comparable-session");
  const fixed = forecast.calculateForecast({
    query: { horizon: 30, language: "en", metric: "reach", sort: "total" }, activities: [talk],
    baselines: new Map([[talk.id, { value: 180, status: "complete", unit: "attendances",
      evidence: { selected: ["delivery-a", "delivery-b"] } }]])
  }).activities[0].forecast.result;
  assert.equal(fixed.definition.subject, "attendance-fixed-total");
  assert.notEqual(comparable.resultId, fixed.resultId);
});

test("ranking reuses canonical efficiency instead of recalculating it", () => {
  const calculated = forecast.calculateForecast({
    query: { horizon: 30, language: "en", metric: "reach", sort: "per-hour" }, activities: [activity],
    owner: { forecast: { effort: [{ activityId: activity.id, minutes: 120 }] } },
    baselines: new Map([[activity.id, { value: 40, status: "complete", unit: "views" }]])
  });
  const row = calculated.activities[0];
  const canonical = row.forecast.result;
  assert.equal(canonical.perHour, 20);
  row.effortHours = 99;
  assert.equal(forecast.rankForecast(calculated.activities, { horizon: 30, language: "en", metric: "reach", sort: "per-hour" })[0].perHour, 20);

  const refs = forecast.rankResults([
    { ...canonical, perHour: 7 },
    { ...canonical, activityId: "article:result:other", resultId: "forecast:other", value: 100, perHour: 1 },
  ], "per-hour");
  assert.equal(refs.find(({ activityId }) => activityId === activity.id).rank, 1,
    "the canonical per-hour value remains authoritative");
  assert.equal(refs.find(({ activityId }) => activityId === "article:result:other").rank, 2);
});

test("withdrawing a new fraction cannot withdraw independent reached people or their rank", () => {
  for (const inputs of [
    [{ kind: "combined-people", value: 160 }],
    [{ kind: "reach-people", source: "result", value: 120 },
      { kind: "reach-people", source: "other", value: 100 },
      { kind: "overlap", source: "result", destination: "other", value: 60 }]
  ]) {
    let prior;
    for (const fraction of [undefined, null, 0.25, null]) {
      const assumptions = inputs.map(row => ({ ...row, activityId: activity.id, horizon: 30, unit: "people", basis: "owner-assumption" }));
      if (fraction !== undefined) assumptions.push({ activityId: activity.id, horizon: 30, kind: "new-fraction", value: fraction });
      const query = { horizon: 30, language: "all", metric: "reach", sort: "total" };
      const { results } = forecast.calculateForecast({ query, activities: [activity],
        owner: { forecast: { assumptions } } }).activities[0].forecast;
      const reach = results.find(row => row.definition.subject === "people-reach");
      assert.equal(reach.value, 160);
      assert.deepEqual(reach, prior ?? reach);
      assert.equal(forecast.rankResults(results).find(row => row.resultId === reach.resultId).rank, 1);
      assert.equal(results.find(row => row.metric === "new-people").value, fraction === 0.25 ? 40 : null);
      prior = reach;
    }
  }
});
