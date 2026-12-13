import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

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
