import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import forecast from "../infra/audience-forecast.cjs";
import { forecastInputsFromCatalog } from "../infra/audience-catalog-validation.mjs";

const repository = fileURLToPath(new URL("..", import.meta.url));
const forecastPath = "src/content/audience-forecast.json";
const catalogPaths = ["public/_content-stats/inputs.json", "src/content/articles.json", "src/content/talks.json",
  "src/content/books.json", "src/content/profile.json"];
const activity = { id: "fixture-scenario", type: "custom", surface: "personal-site", language: "es", title: "Escenario de prueba" };

function scenario(value, minutes) {
  return {
    activities: [activity],
    assumptions: [
      { activityId: activity.id, horizon: 30, kind: "traffic-rate", source: "personal-site", destination: "robot-runner",
        value, inputUnit: "views", outputUnit: "clicks", evidence: "Synthetic what-if" },
      { activityId: activity.id, horizon: 30, kind: "traffic-rate", source: "personal-site", destination: "donde-aprendo-aws",
        value: null, inputUnit: "views", outputUnit: "clicks", evidence: "Unknown in this fixture" },
      { activityId: "article:personal-site:es", horizon: 365, kind: "baseline", value: 0, unit: "views" }
    ],
    effort: [{ activityId: activity.id, minutes }, { activityId: "translation:personal-site:en-es", minutes: 15 }]
  };
}

function git(cwd, ...args) {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

function fixtureRepository(t) {
  const directory = mkdtempSync(join(tmpdir(), "audience-forecast-cut-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  git(directory, "init", "--quiet");
  for (const path of catalogPaths) {
    const destination = join(directory, path);
    mkdirSync(dirname(destination), { recursive: true });
    writeFileSync(destination, git(repository, "show", `HEAD:${path}`));
  }
  // Include content modules used by the real Git builder, but keep its data revision-bound.
  const videosPath = "src/content/videos.json";
  if (git(repository, "ls-tree", "--name-only", "HEAD", "--", videosPath).trim()) {
    writeFileSync(join(directory, videosPath), git(repository, "show", `HEAD:${videosPath}`));
  }
  cpSync(join(repository, "src/content"), join(directory, "src/content"), {
    recursive: true, filter: path => !path.endsWith(".json")
  });
  for (const location of ["scripts", "infra"]) cpSync(join(repository, location), join(directory, location), { recursive: true });
  return directory;
}

function writeScenario(directory, document) {
  writeFileSync(join(directory, forecastPath), JSON.stringify(document));
}

function commitScenario(directory, message) {
  git(directory, "add", "public", "src");
  git(directory, "-c", "user.name=Forecast fixture", "-c", "user.email=forecast@example.invalid",
    "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", "commit", "--quiet", "-m", message);
  return git(directory, "rev-parse", "HEAD").trim();
}

function build(directory, revision, previousRevision) {
  return spawnSync(process.execPath, ["scripts/build-audience-catalog-cut.mjs", "--include-measurements",
    "--revision", revision, ...(previousRevision ? ["--previous-revision", previousRevision] : [])], {
    cwd: directory, encoding: "utf8", maxBuffer: 4 * 1024 * 1024
  });
}

test("the Git catalog artifact carries matching forecast values, priorities and effort from the requested revision", (t) => {
  const directory = fixtureRepository(t);
  const first = scenario(0.25, 90);
  const second = scenario(1.25, 45);
  writeScenario(directory, first);
  const firstRevision = commitScenario(directory, "Record the initial forecast");
  writeScenario(directory, second);
  const secondRevision = commitScenario(directory, "Revise the rate and effort together");
  writeScenario(directory, scenario(9, 999));

  for (const [revision, previousRevision, expected] of [[firstRevision, null, first], [secondRevision, firstRevision, second]]) {
    const result = build(directory, revision, previousRevision);
    assert.equal(result.status, 0, result.stderr);
    const artifact = JSON.parse(result.stdout);
    assert.equal(artifact.revision, revision);
    assert.equal(artifact.previousRevision, previousRevision);
    const { activities, assumptions, effort, deliveries } = artifact.references;
    assert.deepEqual(activities.find(({ id }) => id === activity.id), activity);
    assert.deepEqual(assumptions.map(({ id, ...row }) => row),
      expected.assumptions, "priority, direction, compatible units and the explicit unknown survive serialization");
    assert.deepEqual(effort.map(({ id, ...row }) => row), expected.effort);
    assert.ok(deliveries.length, "forecast coefficients and the existing editorial references share one artifact");
  }
});

test("the Git catalog builder rejects an invalid scenario as a whole", (t) => {
  const directory = fixtureRepository(t);
  const input = scenario(0.25, 90);
  input.assumptions.push({ activityId: activity.id, horizon: 365, kind: "conversion-rate", destination: "robot-runner",
    value: 1.01, inputUnit: "people", outputUnit: "signups" });
  writeScenario(directory, input);
  const result = build(directory, commitScenario(directory, "Invalid conversion estimate"));
  assert.ok(Number.isInteger(result.status), result.error?.message);
  assert.notEqual(result.status, 0, "a rate above unity is invalid for conversions");
  assert.equal(result.stdout.trim(), "", "an invalid revision must not emit an importable artifact");
});

test("the Git builder rejects unsupported forecast fields", (t) => {
  const directory = fixtureRepository(t);
  const input = scenario(0.25, 90);
  input.assumptions[0].priority = 1;
  writeScenario(directory, input);
  const result = build(directory, commitScenario(directory, "Reject unsupported forecast fields"));
  assert.notEqual(result.status, 0);
  assert.equal(result.stdout.trim(), "");
});

test("the Git builder validates assumptions against maintained generated talk, book, and course activities", (t) => {
  const directory = fixtureRepository(t);
  const document = scenario(0.25, 90);
  const generatedTalk = "talk:reinvent-2026-agent-evaluations:com317-r1:prepared:in-person";
  document.assumptions.push(
    { activityId: generatedTalk, horizon: 30, kind: "baseline", value: 0, unit: "attendances" },
    { activityId: "book:nodejs-on-aws", horizon: 365, kind: "baseline", value: 0, unit: "views" },
    { activityId: "course:deploying-on-aws", horizon: 365, kind: "baseline", value: 0, unit: "views" }
  );
  document.effort.push({ activityId: generatedTalk, talkId: "reinvent-2026-agent-evaluations", deliveryId: "reinvent-2026-agent-evaluations/com317-r1",
    preparationMinutes: null, deliveryMinutes: 45, travelMinutes: 20, mode: "in-person" });
  writeScenario(directory, document);
  const result = build(directory, commitScenario(directory, "Use maintained generated activities"));
  assert.equal(result.status, 0, result.stderr);
  const artifact = JSON.parse(result.stdout);
  assert.ok(artifact.references.assumptions.some(({ activityId }) => activityId === generatedTalk));
  assert.ok(artifact.references.assumptions.some(({ activityId }) => activityId === "book:nodejs-on-aws"));
  assert.ok(artifact.references.assumptions.some(({ activityId }) => activityId === "course:deploying-on-aws"));
  assert.ok(artifact.references.effort.some(({ activityId, deliveryId }) => activityId === generatedTalk &&
    deliveryId === "reinvent-2026-agent-evaluations/com317-r1"));
});

test("a retired delivery stays in the catalog but is not a selectable generated activity", () => {
  const references = {
    talks: [{ id: "retired-talk", title: "Retired talk" }, { id: "active-talk", title: "Active talk" }],
    deliveries: [
      { id: "retired-talk/main", talkId: "retired-talk", kind: "talk", status: "retired", language: "en", delivery: null },
      { id: "active-talk/main", talkId: "active-talk", kind: "talk", status: "delivered", language: "en", delivery: null }
    ],
    recordings: [], books: [], courses: [], activities: [],
    assumptions: [{ id: "retired-baseline", activityId: "talk:retired-talk:main:prepared:online", horizon: 30,
      kind: "baseline", value: 0, unit: "attendances" }],
    effort: [{ id: "retired-effort", activityId: "talk:retired-talk:main:prepared:online", minutes: 45 }]
  };
  const { owner, configuration } = forecastInputsFromCatalog(references);
  assert.ok(configuration.curated.talks.some(({ id }) => id === "retired-talk/main"), "retired references remain readable");
  assert.equal(owner.forecast.assumptions[0].activityId, "talk:retired-talk:main:prepared:online",
    "retired assumptions remain preserved for historical reads");
  assert.deepEqual(owner.forecast.effort, [{ activityId: "talk:retired-talk:main:prepared:online", minutes: 45 }]);
  const activities = forecast.forecastActivities({ forecast: { activities: [] } }, configuration);
  assert.equal(activities.some(({ id }) => id.startsWith("talk:retired-talk:")), false);
  assert.equal(activities.some(({ id }) => id.startsWith("talk:active-talk:")), true);
});

test("custom talk deliveries and effort stay within their authoritative talk", () => {
  const references = {
    talks: [{ id: "talk-a", title: "Talk A" }, { id: "talk-b", title: "Talk B" }],
    deliveries: [
      { id: "talk-a/main", talkId: "talk-a", kind: "talk", status: "delivered", language: "en", delivery: null },
      { id: "talk-b/main", talkId: "talk-b", kind: "talk", status: "delivered", language: "en", delivery: null }
    ],
    recordings: [], books: [], courses: [],
    activities: [{ id: "custom-talk", type: "talk", surface: "talks", language: "en", title: "Custom",
      talkId: "talk-a", deliveryIds: ["talk-b/main"] }],
    assumptions: [], effort: [{ id: "cross-target", activityId: "custom-talk", talkId: "talk-a", deliveryId: "talk-b/main",
      preparationMinutes: null, deliveryMinutes: 30, travelMinutes: 0 }]
  };
  assert.throws(() => forecastInputsFromCatalog(references), /different talk|belongs|delivery/iu);
  const valid = structuredClone(references);
  valid.activities[0].deliveryIds = undefined;
  valid.effort = [];
  const adapted = forecastInputsFromCatalog(valid);
  assert.equal(adapted.configuration.curated.talks.find(({ id }) => id === "talk-a/main").talkId, "talk-a");
});

test("a measured recording keeps only the selected participations of its Git revision", async t => {
  const directory = fixtureRepository(t);
  const write = (path, value) => writeFileSync(join(directory, path), JSON.stringify(value));
  const config = JSON.parse(git(repository, "show", "HEAD:public/_content-stats/inputs.json"));
  const talkId = "cordoba-agent-economics-2026";
  const talk = JSON.parse(git(repository, "show", "HEAD:src/content/talks.json")).find(row => row.id === talkId);
  const videoId = "QLt6OAZhNxw";
  config.audienceReach.recordings = [{ videoId, talkIds: [talkId], scope: "attributable", language: "es", evidence: "Fixture clip" }];
  write("public/_content-stats/inputs.json", config);
  const path = "src/content/videos.json";
  rmSync(join(directory, path), { force: true });
  delete talk.videoId;
  talk.href = "https://www.youtube.com/watch?v=" + videoId;
  talk.recording = { href: talk.href, language: "es" };
  write("src/content/talks.json", [talk]);
  const legacy = commitScenario(directory, "Before the video catalog");
  delete talk.href;
  talk.videoId = videoId;
  talk.recording = { language: "es" };
  write("src/content/talks.json", [talk]);
  const missing = commitScenario(directory, "Dangling video selection");
  const clip = { href: "https://www.youtube.com/watch?v=" + videoId, language: "es", title: "Clip" };
  const talkKey = talkId + "/talk";
  const panelKey = talkId + "/certification-panel";
  write(path, [{ ...clip, deliveryIds: [panelKey] }]);
  const panel = commitScenario(directory, "Only the panel");
  write(path, [{ ...clip, deliveryIds: [talkKey] }]);
  const presentation = commitScenario(directory, "Only the presentation");
  write(path, [{ ...clip, deliveryIds: ["invalid/working-tree"] }]);

  for (const [label, revision, expected] of [
    ["historical revision", legacy, [talkKey, panelKey]],
    ["panel only", panel, [panelKey]],
    ["talk only", presentation, [talkKey]]
  ]) {
    await t.test(label, () => {
      const result = build(directory, revision);
      assert.equal(result.status, 0, result.stderr);
      const { references } = JSON.parse(result.stdout);
      assert.deepEqual(references.recordings.map(row => [row.videoId, row.deliveryIds.toSorted()]),
        [[videoId, expected.toSorted()]], revision);
      assert.deepEqual(references.deliveries.map(row => row.id).sort(), [talkKey, panelKey].sort());
    });
  }
  await t.test("missing catalog with an explicit selection", () => {
    const rejected = build(directory, missing);
    assert.notEqual(rejected.status, 0);
    assert.equal(rejected.stdout.trim(), "");
    assert.match(rejected.stderr, /videos\.json|QLt6OAZhNxw|cordoba-agent-economics-2026/i);
  });
});
