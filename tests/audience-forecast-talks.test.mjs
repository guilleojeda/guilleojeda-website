import assert from "node:assert/strict";
import test from "node:test";
import forecast from "../infra/audience-forecast.cjs";
import { futureTalkActivities } from "../infra/audience-forecast-talks.mjs";
import { readAttendanceBaselines } from "../infra/audience-sql-forecast-observations.mjs";

const deliveries = [
  { id: "talk-a/one", talkId: "talk-a", status: "delivered", language: "en", title: "Talk A", delivery: { mode: "in-person" } },
  { id: "talk-a/two", talkId: "talk-a", status: "delivered", language: "en", title: "Talk A", delivery: { mode: "in-person" } },
  { id: "talk-a/online", talkId: "talk-a", status: "delivered", language: "en", title: "Talk A", delivery: { mode: "online" } },
  { id: "talk-a/es", talkId: "talk-a", status: "delivered", language: "es", title: "Charla A", delivery: { mode: "in-person" } },
  { id: "talk-b/one", talkId: "talk-b", status: "delivered", language: "en", title: "Talk B", delivery: { mode: "in-person" } },
];

test("future talk choices group by talk, language, mode, and preparation without changing fixed rows", () => {
  const legacy = { id: "talk:talk-a:one:prepared:in-person", type: "talk", surface: "talks", language: "en",
    title: "Talk A · ONE", talkId: "talk-a", deliveryId: "talk-a/one", mode: "in-person", prepared: true };
  const configured = { id: "saved-talk-a", type: "talk", surface: "talks", language: "en", title: "Saved",
    talkId: "talk-a", deliveryIds: ["talk-a/one", "talk-a/two"], mode: "in-person", prepared: false };
  const article = { id: "article:example:en", type: "article", surface: "example", language: "en", title: "Article" };
  const futureId = "talk:talk-a:en:new:in-person";
  const result = futureTalkActivities([article, legacy, configured], { curated: { deliveries } },
    { talkActionId: futureId, talkCount: 2, deliveryMinutes: 60, travelMinutes: 30,
      sampleIds: ["talk-a/one", "talk-b/one"] },
    { forecast: { activities: [configured], assumptions: [{ activityId: legacy.id }] } });

  assert.equal(result[0], article, "non-talk activities are untouched");
  assert.equal(result.find((row) => row.id === legacy.id), legacy, "a legacy ID referenced by the owner remains stable");
  assert.equal(result.find((row) => row.id === configured.id), configured, "configured variants remain untouched");
  const future = result.filter((row) => row.id.startsWith("talk:talk-a:en:") && row.id !== legacy.id);
  assert.deepEqual(future.map((row) => [row.prepared, row.mode]).sort(),
    [[false, "in-person"], [false, "online"], [true, "in-person"], [true, "online"]]);
  for (const row of future) {
    assert.equal(row.deliveryId, undefined, "future rows do not select one historical delivery");
    assert.equal(row.deliveryIds, undefined, "future count does not become a fixed sample population");
    assert.deepEqual(row.comparableDeliveries.map(({ id }) => id), row.mode === "online"
      ? ["talk-a/online"] : ["talk-a/one", "talk-a/two"]);
    if (row.id === futureId) {
      assert.equal(row.talkCount, 2);
      assert.equal(row.deliveryMinutes, 60);
      assert.equal(row.travelMinutes, 30);
      assert.deepEqual(row.sampleIds, ["talk-a/one"], "sample selection cannot borrow another talk");
    } else {
      assert.equal(row.talkCount, 1);
      assert.equal(row.deliveryMinutes, undefined);
      assert.equal(row.sampleIds, undefined);
    }
  }
  assert.ok(result.some((row) => row.id === "talk:talk-a:es:new:in-person"), "other language remains selectable");
  assert.ok(result.some((row) => row.id === "talk:talk-b:en:new:in-person"), "another talk remains selectable");
});

test("comparable future talk IDs average historical observations independently of future count", async () => {
  const activity = { id: "talk:talk-a:en:new:in-person", type: "talk", surface: "talks", language: "en",
    title: "Talk A", talkId: "talk-a", mode: "in-person", prepared: false,
    comparableDeliveries: [{ id: "talk-a/one", title: "Talk A", language: "en", mode: "in-person", date: "2027-01-01" },
      { id: "talk-a/two", title: "Talk A", language: "en", mode: "in-person", date: "2027-01-02" }],
    sampleIds: ["talk-a/one"], talkCount: 2 };
  const rows = [
    ["attendance-a", "talk-a/one", 1, "en", "snapshot", 60, "attendees", null, null, null, "2027-01-02T12:00:00.000Z", "{}", "complete", false, null, null, null, null],
    ["attendance-b", "talk-a/two", 1, "en", "snapshot", 120, "attendees", null, null, null, "2027-01-02T12:00:00.000Z", "{}", "complete", false, null, null, null, null],
  ];
  const result = await readAttendanceBaselines({
    read: async () => rows,
    table: (name) => `audience_catalog.${name}`,
    activities: [activity],
    configuration: { curated: { deliveries } },
    horizon: 30,
  });
  const baseline = result.get(activity.id);
  assert.equal(baseline.value, 60, "future count does not multiply the selected historical sample");
  assert.equal(baseline.sampleSize, 1);
  assert.deepEqual(baseline.evidence.comparable, ["talk-a/one"]);
});

test("catalog delivery metadata prevents mode borrowing and non-delivered rows from becoming samples", () => {
  const configuration = { curated: { deliveries: [
    { id: "talk-c/scheduled", talkId: "talk-c", status: "scheduled", language: "en", delivery: { mode: "online" } },
    { id: "talk-d/unknown", talkId: "talk-d", status: "delivered", language: "en", delivery: {} },
  ] } };
  const generatedRows = [
    { id: "legacy-c", type: "talk", surface: "talks", language: "en", title: "C", talkId: "talk-c",
      deliveryId: "talk-c/scheduled", mode: "in-person", prepared: false },
    { id: "legacy-d", type: "talk", surface: "talks", language: "en", title: "D", talkId: "talk-d",
      deliveryId: "talk-d/unknown", mode: "in-person", prepared: false },
  ];
  const result = futureTalkActivities(generatedRows, configuration, {}, {});
  const scheduled = result.find(({ id }) => id === "talk:talk-c:en:new:online");
  assert.ok(scheduled, "a scheduled talk can remain a future action");
  assert.deepEqual(scheduled.comparableDeliveries, [], "scheduled delivery is not historical evidence");
  const unknown = result.filter(({ id }) => id.startsWith("talk:talk-d:en:"));
  assert.equal(unknown.length, 4, "unknown mode keeps both future preparation choices available");
  assert.ok(unknown.every(({ comparableDeliveries }) => comparableDeliveries.length === 0),
    "unknown mode does not attribute the delivery to either choice");
});

test("catalog dates and modes win over generated occurrence metadata", () => {
  const canonical = { id: "talk-e/one", talkId: "talk-e", status: "delivered", language: "en",
    delivery: { earliest: "2026-12-01", latest: "2026-12-01", mode: "online" }, title: "Catalog title" };
  const generated = { id: "legacy-e", type: "talk", surface: "talks", language: "en",
    title: "Catalog title · ONE · 2026-12-01", talkId: "talk-e", deliveryId: canonical.id,
    mode: "in-person", prepared: true };
  const result = futureTalkActivities([generated], { curated: { deliveries: [canonical] } }, {}, {});
  const online = result.find(({ id }) => id === "talk:talk-e:en:prepared:online");
  assert.deepEqual(online.comparableDeliveries, [{ id: canonical.id, title: generated.title,
    language: "en", mode: "online", date: "2026-12-01" }]);
  assert.deepEqual(result.find(({ id }) => id === "talk:talk-e:en:prepared:in-person").comparableDeliveries, [],
    "a generated in-person label cannot override the catalog online mode");
});

test("future talk effort charges preparation once and applies delivery count overrides", () => {
  const activity = { id: "talk:talk-f:en:new:in-person", type: "talk", surface: "talks", language: "en",
    title: "Talk F", talkId: "talk-f", mode: "in-person", prepared: false,
    comparableDeliveries: [], talkCount: 2, deliveryMinutes: 60, travelMinutes: 30 };
  const owner = { effort: [{ talkId: "talk-f", deliveryId: null, preparationMinutes: 900,
    deliveryMinutes: null, travelMinutes: null }], forecast: { effort: [] } };
  const result = forecast.calculateForecast({ query: { horizon: 30, language: "en", metric: "reach", sort: "total" },
    activities: [activity], owner, baselines: new Map([[activity.id, { value: 90, status: "complete", unit: "attendances" }]]) });
  assert.equal(result.activities[0].baseline.value, 90);
  assert.equal(result.activities[0].forecast.reach.value, 180);
  assert.equal(result.ranking[0].perHour, 10);
  assert.equal(result.ranking[0].effortHours, 18, "15 hours preparation plus two 90-minute deliveries");

  const online = { ...activity, id: "talk:talk-f:en:new:online", mode: "online", travelMinutes: 30 };
  const onlineResult = forecast.calculateForecast({ query: { horizon: 30, language: "en", metric: "reach", sort: "total" },
    activities: [online], owner, baselines: new Map([[online.id, { value: 90, status: "complete", unit: "attendances" }]]) });
  assert.equal(onlineResult.ranking[0].effortHours, 17, "online travel remains zero");

  const prepared = { ...activity, id: "talk:talk-f:en:prepared:in-person", prepared: true };
  const preparedResult = forecast.calculateForecast({ query: { horizon: 30, language: "en", metric: "reach", sort: "total" },
    activities: [prepared], owner, baselines: new Map([[prepared.id, { value: 90, status: "complete", unit: "attendances" }]]) });
  assert.equal(preparedResult.ranking[0].effortHours, 3, "prepared delivery charges no preparation");
});

test("the candidate offers both modes without any delivery history", () => {
  const input = forecast.forecastActivities({}, {});
  const talks = futureTalkActivities(input).filter(row => row.type === "talk");
  assert.deepEqual(talks.map(row => row.id), input.filter(row => row.type === "talk").map(row => row.id));
  assert.equal(talks.length, 4);
  assert.ok(talks.every(row => row.comparableDeliveries.length === 0));
});
