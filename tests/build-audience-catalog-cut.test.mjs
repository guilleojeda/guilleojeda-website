import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

import {
  buildAudienceCatalogConfig,
  summarizeAudienceCatalogConfig
} from "../scripts/build-audience-catalog-cut.mjs";

const repository = fileURLToPath(new URL("..", import.meta.url));

test("the Git catalog artifact is revision-bound, credential-free, and preserves editorial exclusions", () => {
  const revision = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: repository, encoding: "utf8"
  }).trim();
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

  const serialized = JSON.stringify(artifact);
  assert.doesNotMatch(serialized, /apiKey|secret|token|credential|password/iu);
  assert.equal(artifact.references.talks.length, 41);
  assert.equal(artifact.references.deliveries.length, 43);
  const recordings = JSON.parse(execFileSync("git", ["show", `${revision}:public/_content-stats/inputs.json`], {
    cwd: repository, encoding: "utf8"
  })).audienceReach.recordings;
  assert.deepEqual(artifact.references.recordings.map(({ id, videoId, scope, language, talkIds }) =>
    ({ id, videoId, scope, language, talkIds })), recordings.map(({ videoId, scope, language, talkIds }) =>
    ({ id: videoId, videoId, scope, language, talkIds })));
  assert.ok(artifact.references.recordings.every(({ deliveryIds }) => deliveryIds.length > 0));
  assert.equal(artifact.references.assumptions.length, 0);
  assert.equal(artifact.references.effort.length, 0);

  assert.deepEqual(summarizeAudienceCatalogConfig(artifact).emptyReferences, ["assumptions", "effort"]);
});
