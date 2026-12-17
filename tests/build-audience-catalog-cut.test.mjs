import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

import {
  buildAudienceCatalogConfig,
  summarizeAudienceCatalogConfig
} from "../scripts/build-audience-catalog-cut.mjs";

const repository = fileURLToPath(new URL("..", import.meta.url));
const headHasLegacyLists = ["public/_content-stats/inputs.json", "src/content/articles.json"].some((path) =>
  execFileSync("git", ["ls-tree", "--name-only", "HEAD", "--", path], {
    cwd: repository, encoding: "utf8"
  }).trim() !== "");
let legacyRevision;
try {
  legacyRevision = execFileSync("git", ["rev-parse", "3851855"], {
    cwd: repository, encoding: "utf8"
  }).trim();
} catch {
  legacyRevision = null;
}

test("the legacy Git catalog artifact is revision-bound, credential-free, and preserves editorial exclusions", {
  skip: legacyRevision ? false : "the pre-cut revision is not available in this checkout"
}, () => {
  // Keep this assertion on the pre-cut import explicitly.  Once the cutover
  // commit removes the duplicated lists, HEAD must exercise the post-cut path
  // below instead of silently falling back to those files.
  const revision = legacyRevision;
  const artifact = buildAudienceCatalogConfig({ revision });

  assert.equal(artifact.revision, revision);
  assert.equal(artifact.previousRevision, null, "a fresh catalog candidate has no prior loaded config revision");
  assert.deepEqual(Object.keys(artifact).sort(), ["previousRevision", "references", "revision", "sources"]);
  assert.deepEqual(Object.keys(artifact.references).sort(), [
    "activities", "assumptions", "books", "courses", "deliveries", "effort", "recordings", "talks"
  ]);

  const sourceIds = artifact.sources.map(({ id }) => id);
  assert.deepEqual(sourceIds.slice(0, 6), [
    "caylent", "builder-center", "simple-aws", "cloudy-things", "donde-aprendo-aws", "aws-for-engineers"
  ]);
  assert.ok(sourceIds.includes("medium"), "the excluded Medium source remains represented in the Git cut");
  const medium = artifact.sources.find(({ id }) => id === "medium");
  assert.equal(medium.acquisition, "manual");
  assert.equal(medium.selector.inventoryPath, "src/content/articles.json");
  assert.deepEqual(Object.keys(medium.selector), ["inventoryPath"]);

  assert.equal(artifact.references.talks.length, 41);
  assert.equal(artifact.references.deliveries.length, 43);
  const recordingsConfig = JSON.parse(execFileSync("git", ["show", `${revision}:public/_content-stats/inputs.json`], {
    cwd: repository, encoding: "utf8"
  })).audienceReach;
  const videos = JSON.parse(execFileSync("git", ["show", `${revision}:src/content/videos.json`], {
    cwd: repository, encoding: "utf8"
  }));
  const recordings = recordingsConfig.recordings ?? videos.map(row => {
    const url = new URL(row.href);
    return {
      videoId: url.searchParams.get("v") ?? url.pathname.split("/").at(-1),
      talkIds: [...new Set((row.deliveryIds ?? []).map(id => id.slice(0, id.lastIndexOf("/"))))],
      scope: row.fullEvent ? "full-event" : row.attribution ?? "attributable",
      language: row.language ?? "unassigned"
    };
  });
  assert.deepEqual(artifact.references.recordings.map(({ id, videoId, scope, language, talkIds }) =>
    ({ id, videoId, scope, language, talkIds })), recordings.map(({ videoId, scope, language, talkIds }) =>
    ({ id: videoId, videoId, scope, language, talkIds })));
  const byId = new Map(videos.map(row => {
    const url = new URL(row.href);
    return [url.searchParams.get("v") ?? url.pathname.split("/").at(-1), row];
  }));
  const activities = new Map(artifact.references.activities.map(row => [row.id, row]));
  const editorialTitles = new Set();
  for (const [id, row] of byId) {
    if (row.publication !== true) continue;
    const activity = activities.get("video:youtube:" + id);
    assert.equal(activity?.title, row.title);
    assert.equal(activity.surface, "youtube");
    editorialTitles.add(activity);
  }
  // A verified public title can legitimately discuss tokens or AWS Secrets Manager.
  const serialized = JSON.stringify(artifact, function (key, value) {
    return key === "title" && editorialTitles.has(this) ? undefined : value;
  });
  assert.doesNotMatch(serialized, /apiKey|secret|token|credential|password/iu);
  for (const { videoId, talkIds, deliveryIds } of artifact.references.recordings) {
    const row = byId.get(videoId);
    if (row?.publication === true) {
      assert.deepEqual([talkIds, deliveryIds], [[], []]);
    } else {
      assert.ok(deliveryIds.length > 0);
      assert.deepEqual(deliveryIds.toSorted(), row.deliveryIds.toSorted());
    }
  }
  assert.equal(artifact.references.assumptions.length, 0);
  const { effort, talks } = artifact.references;
  assert.equal(effort.length, talks.length + 3);
  assert.deepEqual(effort.filter(row => row.talkId).map(row => [
    row.talkId, row.preparationMinutes, row.deliveryId, row.deliveryMinutes, row.travelMinutes
  ]), talks.map(talk => [talk.id, 900, null, null, null]));
  assert.deepEqual(effort.filter(row => row.activityId).map(row => [row.activityId, row.minutes]), [
    ["article:aws-for-engineers:en", 15],
    ["article:donde-aprendo-aws:es", 15],
    ["newsletter:simple-aws:en", 480]
  ]);

  assert.deepEqual(summarizeAudienceCatalogConfig(artifact).emptyReferences, ["assumptions"]);
});

test("a post-cut Git revision uses selectors and SQL catalog identity without publication rows", {
  skip: headHasLegacyLists ? "HEAD is still the pre-cut revision" : false
}, () => {
  const revision = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: repository, encoding: "utf8"
  }).trim();
  const artifact = buildAudienceCatalogConfig({ revision, includeMeasurements: true });
  assert.equal(artifact.revision, revision);
  assert.equal(Object.hasOwn(artifact, "publications"), false);
  const manual = artifact.sources.filter(({ acquisition }) => acquisition === "manual");
  assert.deepEqual(manual.map(({ id }) => id), ["dev-community", "hackernoon", "linkedin-articles", "medium"]);
  assert.ok(manual.every(({ selector }) => selector.catalog === "audience-catalog"));
  assert.ok(manual.every(({ selector }) => !Object.hasOwn(selector, "inventoryPath")));
  assert.deepEqual(Object.keys(artifact.measurement.selectors).sort(), [
    "analytics", "audienceHistory", "directoryAnalytics", "newsletter",
    "newsletterEngagementRecordedSince", "newsletterEngagements", "personalAnalytics", "searchConsole"
  ]);
});
