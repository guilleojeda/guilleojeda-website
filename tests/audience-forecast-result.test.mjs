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
