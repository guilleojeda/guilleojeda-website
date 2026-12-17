import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import forecast from "../infra/audience-forecast.cjs";
import { forecastInputsFromCatalog, validateCatalogReferences } from "../infra/audience-catalog-validation.mjs";

const repository = fileURLToPath(new URL("..", import.meta.url));
const forecastPath = "src/content/audience-forecast.json";
const referencePaths = ["src/content/talks.json", "src/content/books.json", "src/content/profile.json"];
const activity = { id: "fixture-scenario", type: "custom", surface: "personal-site", language: "es", title: "Escenario de prueba" };
const youtubeId = "AaBbCcDdEe0";

function independentVideo(videoId, title, language = "es") {
  return { publication: true, href: `https://www.youtube.com/watch?v=${videoId}`, title, language };
}

function videoActivity(videoId, title, language = "es") {
  return { id: `video:youtube:${videoId}`, type: "custom", surface: "youtube", language, title };
}

function catalogReferences(overrides = {}) {
  return {
    talks: [], deliveries: [], recordings: [], books: [], courses: [], activities: [], assumptions: [], effort: [],
    ...overrides
  };
}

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

function fixtureContentInputs() {
  try {
    return git(repository, "show", "3851855:public/_content-stats/inputs.json");
  } catch {
    const config = JSON.parse(git(repository, "show", "HEAD:src/content/audience-config.json"));
    return JSON.stringify({
      schemaVersion: 15,
      definitionVersion: 1,
      sources: config.sources,
      ...config.selectors,
      audienceReach: { builderAuthority: "private", recordings: [] }
    });
  }
}

function fixtureArticles() {
  try {
    return git(repository, "show", "3851855:src/content/articles.json");
  } catch {
    return JSON.stringify({ publications: [], exclusions: [] });
  }
}

function fixtureRepository(t) {
  const directory = mkdtempSync(join(tmpdir(), "audience-forecast-cut-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  git(directory, "init", "--quiet");
  for (const path of referencePaths) {
    const destination = join(directory, path);
    mkdirSync(dirname(destination), { recursive: true });
    writeFileSync(destination, git(repository, "show", `HEAD:${path}`));
  }
  const inputDestination = join(directory, "public/_content-stats/inputs.json");
  mkdirSync(dirname(inputDestination), { recursive: true });
  writeFileSync(inputDestination, fixtureContentInputs());
  const articlesDestination = join(directory, "src/content/articles.json");
  mkdirSync(dirname(articlesDestination), { recursive: true });
  writeFileSync(articlesDestination, fixtureArticles());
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

// Replace standalone publications only. Their measurements come from these same rows.
function writePublications(directory, publications) {
  const videos = JSON.parse(git(repository, "show", "HEAD:src/content/videos.json"));
  const linked = videos.filter(({ deliveryIds }) => Array.isArray(deliveryIds));
  writeFileSync(join(directory, "src/content/videos.json"), JSON.stringify([...linked, ...publications]));
}

function videoIdFor(index) {
  return `V${index.toString(36).toUpperCase().padStart(10, "0")}`;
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

test("the Git catalog binds independent video activities and their scenario to the requested revision", (t) => {
  const directory = fixtureRepository(t);
  const firstVideo = independentVideo(youtubeId, "Factura de AWS", "es");
  const secondVideoId = "QqWwEeRrTt7";
  const generatedId = `video:youtube:${youtubeId}`;
  const firstScenario = {
    activities: [],
    assumptions: [{ activityId: generatedId, horizon: 30, kind: "baseline", value: 0, unit: "views" }],
    effort: [{ activityId: generatedId, minutes: 25 }]
  };
  writePublications(directory, [firstVideo]);
  writeScenario(directory, firstScenario);
  const firstRevision = commitScenario(directory, "Add an independent video and its forecast references");

  const secondVideo = independentVideo(youtubeId, "Factura de AWS, versión corregida", "en");
  const addedVideo = independentVideo(secondVideoId, "AWS billing overview", "en");
  const secondScenario = {
    activities: [],
    assumptions: [{ activityId: generatedId, horizon: 30, kind: "baseline", value: 12, unit: "views" }],
    effort: [{ activityId: generatedId, minutes: 45 }]
  };
  writePublications(directory, [secondVideo, addedVideo]);
  writeScenario(directory, secondScenario);
  const secondRevision = commitScenario(directory, "Update the independent video and add another");

  // A later uncommitted state must not leak into either revision's export.
  const uncommittedVideoId = "NnMmLlKkJj8";
  writePublications(directory, [independentVideo(uncommittedVideoId, "Working tree only")]);
  writeScenario(directory, { activities: [], assumptions: [], effort: [] });

  for (const [revision, expectedTitle, expectedLanguage, expectedValue, expectedEffort, expectedIds] of [
    [firstRevision, firstVideo.title, "es", 0, 25, [youtubeId]],
    [secondRevision, secondVideo.title, "en", 12, 45, [youtubeId, secondVideoId]]
  ]) {
    const result = build(directory, revision);
    assert.equal(result.status, 0, result.stderr);
    const artifact = JSON.parse(result.stdout);
    assert.equal(artifact.revision, revision);
    assert.equal(artifact.references.activities.some(({ id }) => id === `video:youtube:${uncommittedVideoId}`), false,
      "the exporter must not include a video that is only present in the working tree");
    const videoActivities = artifact.references.activities.filter(({ id }) => expectedIds.some((videoId) =>
      id === `video:youtube:${videoId}`));
    const expectedActivities = [
      { id: `video:youtube:${youtubeId}`, title: expectedTitle, language: expectedLanguage },
      ...(expectedIds.includes(secondVideoId)
        ? [{ id: `video:youtube:${secondVideoId}`, title: addedVideo.title, language: addedVideo.language }]
        : [])
    ];
    assert.deepEqual(videoActivities.map(({ id, title, language }) => ({ id, title, language })), expectedActivities);
    const savedAssumption = artifact.references.assumptions.find(({ activityId }) => activityId === generatedId);
    assert.equal(savedAssumption.value, expectedValue);
    assert.equal(artifact.references.effort.find(({ activityId }) => activityId === generatedId).minutes, expectedEffort);

    const { owner, configuration } = forecastInputsFromCatalog(artifact.references);
    const imported = forecast.forecastActivities(owner, configuration)
      .filter(({ id }) => expectedIds.some((videoId) => id === `video:youtube:${videoId}`));
    assert.deepEqual(imported.map(({ id, title, language }) => ({ id, title, language })), expectedActivities);
    assert.deepEqual(owner.forecast.activities.filter(({ id }) => expectedIds.some((videoId) =>
      id === `video:youtube:${videoId}`)), videoActivities);
    assert.equal(owner.forecast.assumptions.find(({ activityId }) => activityId === generatedId).value, expectedValue);
    assert.equal(owner.forecast.effort.find(({ activityId }) => activityId === generatedId).minutes, expectedEffort);
  }
});

test("the forecast scenario cannot claim the reserved video activity prefix", (t) => {
  const directory = fixtureRepository(t);
  const reserved = { id: "video:youtube:ZzYyXxWwVv9", type: "custom", surface: "youtube", language: "es",
    title: "Manually claimed video activity" };
  writeScenario(directory, { activities: [reserved], assumptions: [], effort: [] });
  const result = build(directory, commitScenario(directory, "Try to claim a generated video ID"));
  assert.notEqual(result.status, 0, "the prefix remains reserved even before a video uses this ID");
  assert.equal(result.stdout.trim(), "", "a conflicting scenario must not produce a partial catalog artifact");
});

test("independent recording references require their active generated activity and keep other links strict", () => {
  const videoId = "AaBbCcDdEe0";
  const independentRecording = {
    id: videoId, videoId, talkIds: [], deliveryIds: [], language: "es", scope: "attributable"
  };
  const activityRef = videoActivity(videoId, "Independent publication");
  const valid = catalogReferences({ recordings: [independentRecording], activities: [activityRef] });

  const checked = validateCatalogReferences(valid);
  assert.deepEqual(checked.rows.activities, [activityRef]);
  const { owner, configuration } = forecastInputsFromCatalog(valid);
  assert.deepEqual(owner.forecast.activities, [activityRef]);
  assert.ok(forecast.forecastActivities(owner, configuration).some(({ id }) => id === activityRef.id),
    "the forecast engine consumes the validated independent video activity");

  const missingActivity = catalogReferences({ recordings: [independentRecording] });
  assert.throws(() => validateCatalogReferences(missingActivity));

  const inactiveActivity = catalogReferences({ recordings: [independentRecording],
    activities: [{ ...activityRef, active: false }] });
  assert.throws(() => forecastInputsFromCatalog(inactiveActivity));

  const mismatchedActivities = [
    [{ ...activityRef, id: "video:youtube:ZzYyXxWwVv9" }],
    [{ ...activityRef, surface: "personal-site" }],
    [{ ...activityRef, language: "en" }],
    [{ ...activityRef, language: undefined }],
    [{ ...activityRef, title: " " }],
    [{ ...activityRef, type: "article" }]
  ];
  for (const activities of mismatchedActivities) {
    assert.throws(() => validateCatalogReferences(catalogReferences({ recordings: [independentRecording], activities })));
  }
  assert.throws(() => validateCatalogReferences(catalogReferences({
    recordings: [{ ...independentRecording, id: "short", videoId: "short" }],
    activities: [videoActivity("short", "Invalid video ID")]
  })));

  const unknownParticipation = catalogReferences({ recordings: [{ ...independentRecording,
    deliveryIds: ["unknown-talk/unknown-occurrence"] }], activities: [activityRef] });
  assert.throws(() => validateCatalogReferences(unknownParticipation), undefined,
    "empty lists are allowed for a valid independent video, but unknown participation references still fail");
});

test("the Git catalog exports a measured independent video with empty talk and participation links", (t) => {
  const directory = fixtureRepository(t);
  const videoId = "AaBbCcDdEe0";
  writePublications(directory, [{
    ...independentVideo(videoId, "Factura de AWS"),
    evidence: "Fixture measurement for an independent publication"
  }]);
  writeScenario(directory, { activities: [], assumptions: [], effort: [] });
  const revision = commitScenario(directory, "Measure an independent video");

  const result = build(directory, revision);
  assert.equal(result.status, 0, result.stderr);
  const references = JSON.parse(result.stdout).references;
  const recording = references.recordings.find(({ videoId: id }) => id === videoId);
  assert.deepEqual(recording.talkIds, []);
  assert.deepEqual(recording.deliveryIds, []);
  assert.ok(references.activities.some(({ id }) => id === `video:youtube:${videoId}`));

  const { owner, configuration } = forecastInputsFromCatalog(references);
  assert.ok(forecast.forecastActivities(owner, configuration).some(({ id }) => id === `video:youtube:${videoId}`));
});

test("the candidate rejects a materialized SQL reference over 4500 bytes", () => {
  const occurrenceIds = Array.from({ length: 20 }, (_, index) => {
    const suffix = `${String(index).padStart(2, "0")}${"x".repeat(243)}`;
    return `talk/${suffix}`;
  });
  const deliveries = occurrenceIds.map((id) => ({ id, talkId: "talk", kind: "talk", status: "delivered",
    language: "en", delivery: null }));
  const recording = { id: "AaBbCcDdEe0", videoId: "AaBbCcDdEe0", talkIds: ["talk"],
    deliveryIds: occurrenceIds, language: "en", scope: "attributable" };
  assert.ok(Buffer.byteLength(JSON.stringify(recording)) > 4500);
  const references = catalogReferences({ talks: [{ id: "talk", title: "Talk" }], deliveries, recordings: [recording] });
  assert.throws(() => validateCatalogReferences(references), /record size|4500|bytes/i);
  recording.deliveryIds = occurrenceIds.slice(0, 16);
  assert.ok(Buffer.byteLength(JSON.stringify(recording)) < 4500);
  assert.doesNotThrow(() => validateCatalogReferences(references));
});

test("the candidate combines generated video and configured forecast activities at the 500 activity limit", (t) => {
  const directory = fixtureRepository(t);
  const video = independentVideo(videoIdFor(0), "Publication");
  writePublications(directory, [video]);
  const document = scenario(0.25, 90);
  document.activities.push(...Array.from({ length: 498 }, (_, index) =>
    ({ ...activity, id: "fixture-activity-" + index })));
  writeScenario(directory, document);
  const atLimit = commitScenario(directory, "Use one generated video and 499 configured activities");

  const accepted = build(directory, atLimit);
  assert.equal(accepted.status, 0, accepted.stderr);
  const references = JSON.parse(accepted.stdout).references;
  const { owner } = forecastInputsFromCatalog(references);
  assert.equal(owner.forecast.activities.length, 500);
  assert.equal(owner.forecast.activities.filter(({ id }) => id.startsWith("video:youtube:")).length, 1);
  assert.ok(references.recordings.some(({ id }) => id === videoIdFor(0)),
    "the generated activity also has its automatically generated measurement reference");

  document.activities.push({ ...activity, id: "one-too-many" });
  writeScenario(directory, document);
  const overLimit = commitScenario(directory, "Exceed the combined activity limit");
  const rejected = build(directory, overLimit);
  assert.notEqual(rejected.status, 0);
  assert.match(rejected.stderr, /forecast|activity/i);
  assert.equal(rejected.stdout.trim(), "", "the builder rejects the whole cut without truncating its activities");
});

test("the full automatic recording catalog accepts 100 videos and rejects 101 without truncation", (t) => {
  const directory = fixtureRepository(t);
  const linked = JSON.parse(git(repository, "show", "HEAD:src/content/videos.json"))
    .filter(({ deliveryIds }) => Array.isArray(deliveryIds));
  const publications = Array.from({ length: 100 - linked.length }, (_, index) =>
    independentVideo(videoIdFor(index), "Publication " + index));
  writePublications(directory, publications);
  writeScenario(directory, { activities: [], assumptions: [], effort: [] });
  const atLimit = commitScenario(directory, "Measure every video at the recording limit");
  const accepted = build(directory, atLimit);
  assert.equal(accepted.status, 0, accepted.stderr);
  const recordings = JSON.parse(accepted.stdout).references.recordings;
  assert.equal(recordings.length, 100);
  assert.equal(new Set(recordings.map(({ id }) => id)).size, 100);

  writePublications(directory, [...publications, independentVideo(videoIdFor(100), "One too many")]);
  const overLimit = commitScenario(directory, "Exceed the recording limit");
  const rejected = build(directory, overLimit);
  assert.notEqual(rejected.status, 0);
  assert.match(rejected.stderr, /at most 100/);
  assert.equal(rejected.stdout.trim(), "");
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

test("the Git cut assigns writing, issue and preparation estimates without inventing travel or delivery effort", t => {
  const directory = fixtureRepository(t);
  const talkId = "reinvent-2026-agent-evaluations";
  const talk = "talk:" + talkId + ":com317-r1:new:in-person";
  const effort = [
    { activityId: "article:aws-for-engineers:en", minutes: 15 },
    { activityId: "article:donde-aprendo-aws:es", minutes: 15 },
    { activityId: "newsletter:simple-aws:en", minutes: 480 },
    { activityId: talk, talkId, deliveryId: null, preparationMinutes: 900, deliveryMinutes: null, travelMinutes: null }
  ];
  writeScenario(directory, { activities: [], assumptions: [], effort });
  const cut = build(directory, commitScenario(directory, "Keep preparation separate from delivery"));
  assert.equal(cut.status, 0, cut.stderr);
  const { owner, configuration } = forecastInputsFromCatalog(JSON.parse(cut.stdout).references);
  assert.deepEqual(owner.forecast.effort.find(row => row.activityId === talk), effort[3]);
  const activities = forecast.forecastActivities(owner, configuration);
  const { ranking } = forecast.calculateForecast({ query: { horizon: 30, language: "all", metric: "reach" }, owner, activities });
  const hours = id => ranking.find(row => row.id === id)?.effortHours;
  assert.deepEqual(effort.map(row => hours(row.activityId)), [0.25, 0.25, 8, null]);
  assert.equal(hours("translation:aws-for-engineers:en-es"), null);
  assert.equal(hours("article:aws-for-engineers:es"), null);
});

test("default preparation is charged once per talk and never fills in travel or delivery", t => {
  const directory = fixtureRepository(t);
  writeScenario(directory, { activities: [], assumptions: [], effort: [], talkPreparationMinutes: 900 });
  const cut = build(directory, commitScenario(directory, "Apply the owner's preparation estimate"));
  assert.equal(cut.status, 0, cut.stderr);
  const { references } = JSON.parse(cut.stdout);
  const { owner } = forecastInputsFromCatalog(references);
  assert.deepEqual(owner.effort.map(e => e.talkId).sort(), references.talks.map(t => t.id).sort());
  assert.ok(owner.effort.length > 0);
  for (const row of owner.effort) {
    assert.deepEqual([row.deliveryId, row.preparationMinutes, row.deliveryMinutes, row.travelMinutes], [null, 900, null, null]);
  }
  writeScenario(directory, { activities: [], assumptions: [], effort: [], talkPreparationMinutes: -1 });
  assert.notEqual(build(directory, commitScenario(directory, "Reject negative effort")).status, 0);
});
