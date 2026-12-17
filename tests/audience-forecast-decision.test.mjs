import assert from "node:assert/strict";
import test from "node:test";
import forecast from "../infra/audience-forecast.cjs";

const simpleAws = {
  id: "newsletter:simple-aws:en",
  type: "newsletter",
  surface: "simple-aws",
  language: "en",
  title: "Simple AWS",
};

function calculate({ activity, assumptions = [], query = {}, baseline = { value: 200, status: "complete", unit: "views" }, effort = [] }) {
  const request = { horizon: 30, language: "all", metric: "reach", sort: "total", ...query };
  forecast.validateForecastInputs({ activities: [activity], assumptions, effort });
  return forecast.calculateForecast({
    query: request,
    activities: [activity],
    owner: { forecast: { assumptions, effort } },
    baselines: new Map([[activity.id, baseline]]),
  }).activities[0];
}

function edge(row, source, destination) {
  return row.forecast.edges.find((item) => item.source === source && item.destination === destination);
}

test("the approved 200/20/5/4 flow keeps the fixed origin and calculable branches when one rate is missing", () => {
  const assumptions = [
    { activityId: simpleAws.id, horizon: 30, kind: "traffic-rate", source: "simple-aws", destination: "personal-site", value: 0.1, inputUnit: "views", outputUnit: "visits", basis: "owner-assumption" },
    { activityId: simpleAws.id, horizon: 30, kind: "traffic-rate", source: "personal-site", destination: "robot-runner", value: 0.25, inputUnit: "visits", outputUnit: "visits", basis: "owner-assumption" },
    { activityId: simpleAws.id, horizon: 30, kind: "traffic-rate", source: "personal-site", destination: "simple-aws", value: 0.2, inputUnit: "visits", outputUnit: "visits", basis: "owner-assumption" },
    { activityId: simpleAws.id, horizon: 30, kind: "traffic-rate", source: "personal-site", destination: "donde-aprendo-aws", value: null, inputUnit: "visits", outputUnit: "visits", basis: "owner-assumption" },
  ];

  const row = calculate({ activity: simpleAws, assumptions });

  assert.deepEqual(
    [row.forecast.reach.value, row.forecast.reach.status, row.forecast.status],
    [200, "complete", "partial"],
    "the source remains an inclusive fixed total while the unresolved branch marks the graph partial",
  );
  assert.deepEqual(
    [edge(row, "simple-aws", "personal-site").value, edge(row, "simple-aws", "personal-site").outputUnit, ["complete", "estimated"].includes(edge(row, "simple-aws", "personal-site").status)],
    [20, "visits", true],
  );
  assert.deepEqual(
    [edge(row, "personal-site", "robot-runner").value, edge(row, "personal-site", "robot-runner").outputUnit, ["complete", "estimated"].includes(edge(row, "personal-site", "robot-runner").status)],
    [5, "visits", true],
  );
  assert.deepEqual(
    [edge(row, "personal-site", "simple-aws").value, edge(row, "personal-site", "simple-aws").outputUnit, ["complete", "estimated"].includes(edge(row, "personal-site", "simple-aws").status)],
    [4, "visits", true],
    "a return is shown as its own visits edge and does not feed the fixed source again",
  );
  assert.deepEqual(
    [edge(row, "personal-site", "donde-aprendo-aws").value, edge(row, "personal-site", "donde-aprendo-aws").status],
    [null, "unknown"],
  );
  assert.deepEqual(
    [row.forecast.newPeople.value, row.forecast.newPeople.status],
    [null, "unknown"],
    "views alone do not invent a people count",
  );
});

test("people union and destination growth stay independent when the overlap is removed", () => {
  const activity = {
    id: "article:independent-decision:en",
    type: "article",
    surface: "simple-aws",
    language: "en",
    title: "Independent decision",
  };
  const assumptions = [
    { activityId: activity.id, horizon: 30, kind: "reach-people", source: "simple-aws", value: 120, unit: "people", basis: "owner-assumption" },
    { activityId: activity.id, horizon: 30, kind: "reach-people", source: "personal-site", value: 100, unit: "people", basis: "owner-assumption" },
    { activityId: activity.id, horizon: 30, kind: "overlap", source: "simple-aws", destination: "personal-site", value: 60, unit: "people", basis: "owner-assumption" },
    { activityId: activity.id, horizon: 30, kind: "new-fraction", value: 0.25, basis: "owner-assumption" },
    { activityId: activity.id, horizon: 30, kind: "eligible-people", destination: "robot-runner", value: 4, unit: "people", basis: "owner-assumption" },
    { activityId: activity.id, horizon: 30, kind: "conversion-rate", destination: "robot-runner", value: 0.25, inputUnit: "people", outputUnit: "signups", basis: "owner-assumption" },
  ];

  const complete = calculate({ activity, assumptions, query: { metric: "new-people" }, baseline: { value: 200, status: "complete", unit: "views" } });
  assert.deepEqual(
    [complete.forecast.newPeople.value, complete.forecast.newPeople.status !== "unknown", complete.forecast.newPeople.reached.value],
    [40, true, 160],
  );
  assert.deepEqual(
    [complete.forecast.growth["robot-runner"].value, complete.forecast.growth["robot-runner"].status !== "unknown"],
    [1, true],
    "eligible people and conversion remain a separate growth calculation",
  );

  const withoutOverlap = calculate({
    activity,
    assumptions: assumptions.filter((row) => row.kind !== "overlap"),
    query: { metric: "new-people" },
    baseline: { value: 200, status: "complete", unit: "views" },
  });
  assert.deepEqual(
    [withoutOverlap.forecast.newPeople.value, withoutOverlap.forecast.newPeople.status, withoutOverlap.forecast.newPeople.reached.reason],
    [null, "partial", "missing-overlap"],
    "without the overlap the two-source union is not silently treated as a sum",
  );
  assert.deepEqual(
    [withoutOverlap.forecast.growth["robot-runner"].value, withoutOverlap.forecast.growth["robot-runner"].status !== "unknown"],
    [1, true],
    "removing the people overlap does not remove an independently supported growth result",
  );
});

test("a tool improvement uses incremental reach and does not credit the tool baseline again", () => {
  const activity = {
    id: "tool-improvement:robot-runner",
    type: "tool-improvement",
    surface: "robot-runner",
    language: "unassigned",
    title: "Improve Robot Runner",
  };
  const row = calculate({
    activity,
    query: { language: "all" },
    assumptions: [
      { activityId: activity.id, horizon: 30, kind: "incremental-reach", value: 12, unit: "visits", basis: "owner-assumption" },
    ],
    baseline: { value: 999, status: "complete", unit: "visits" },
    effort: [{ activityId: activity.id, minutes: 120 }],
  });

  assert.equal(row.baseline.value, 999, "the existing tool baseline remains context");
  assert.deepEqual(
    [row.forecast.reach.value, row.forecast.reach.status !== "unknown", row.forecast.reach.unit],
    [12, true, "visits"],
  );
  assert.equal(row.forecast.result.unit, "visits", "the canonical improvement result keeps its incremental unit");
  assert.deepEqual(
    [row.forecast.result.value, row.forecast.result.effortHours, row.forecast.result.perHour],
    [12, 2, 6],
    "effort applies to the improvement result rather than the tool's existing traffic",
  );
});
