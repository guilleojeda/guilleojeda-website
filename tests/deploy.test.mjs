import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";

import {
  contentTypeFor,
  runDeployment,
  smokeCheck,
  validateDeploymentConfig
} from "../scripts/deploy.mjs";

function deploymentEnv(distDir, commitSha = "sha-current") {
  return {
    AWS_REGION: "us-east-1",
    AWS_ROLE_ARN: "arn:aws:iam::719535286359:role/site-deployer",
    S3_BUCKET: "site-bucket",
    CLOUDFRONT_DISTRIBUTION_ID: "EDFDVBD6EXAMPLE",
    SITE_URL: "https://d111111abcdef8.cloudfront.net",
    GITHUB_SHA: commitSha,
    GITHUB_REF: "refs/heads/main",
    DIST_DIR: distDir
  };
}

function smokeFiles(directory) {
  return new Map([
    ["/", join(directory, "index.html")],
    ["/es/", join(directory, "es", "index.html")],
    ["/taskonomics/", join(directory, "taskonomics", "index.html")],
    ["/es/taskonomics/", join(directory, "es", "taskonomics", "index.html")],
    ["/terms/", join(directory, "terms", "index.html")],
    ["/es/terms/", join(directory, "es", "terms", "index.html")],
    ["/__phase1-missing-marker__", join(directory, "404.html")]
  ]);
}

function writeSmokeArtifacts(directory, bodies = {}) {
  for (const folder of ["taskonomics", "es/taskonomics", "terms", "es/terms"]) {
    mkdirSync(join(directory, folder), { recursive: true });
  }
  writeFileSync(join(directory, "index.html"), bodies.english || "<html lang=\"en\">current</html>");
  writeFileSync(join(directory, "es", "index.html"), bodies.spanish || "<html lang=\"es\">current</html>");
  writeFileSync(join(directory, "taskonomics", "index.html"), bodies.taskonomics || "<html lang=\"en\">taskonomics current</html>");
  writeFileSync(join(directory, "es", "taskonomics", "index.html"), bodies.taskonomicsSpanish || "<html lang=\"es\">taskonomics current</html>");
  writeFileSync(join(directory, "terms", "index.html"), "<html lang=\"en\">terms</html>");
  writeFileSync(join(directory, "es", "terms", "index.html"), "<html lang=\"es\">términos</html>");
  writeFileSync(join(directory, "404.html"), bodies.notFound || "<html>404 current</html>");
}

test("missing deployment configuration fails before any command can mutate AWS", async () => {
  let commandCount = 0;
  await assert.rejects(
    () => runDeployment({
      env: { GITHUB_SHA: "sha-current", DIST_DIR: "/does/not/matter" },
      run: async () => {
        commandCount += 1;
        throw new Error("command should not run");
      }
    }),
    /Missing required deployment configuration: AWS_REGION, AWS_ROLE_ARN, S3_BUCKET, CLOUDFRONT_DISTRIBUTION_ID, SITE_URL/
  );
  assert.equal(commandCount, 0);
});

test("a superseded main commit is skipped before the first S3 command", async () => {
  const directory = mkdtempSync(join(tmpdir(), "site-deploy-stale-"));
  try {
    writeSmokeArtifacts(directory);
    const calls = [];
    const result = await runDeployment({
      env: deploymentEnv(directory, "old-commit"),
      run: async (command, args) => {
        calls.push({ command, args });
        return { stdout: "new-commit\trefs/heads/main\n", stderr: "" };
      }
    });

    assert.deepEqual(result, {
      status: "superseded",
      commitSha: "old-commit",
      currentMainSha: "new-commit",
      uploaded: 0
    });
    assert.deepEqual(calls.map(({ command }) => command), ["git"]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("publication uploads immutable assets first, revalidating files second, then invalidates and checks all public smoke-test URLs", async () => {
  const directory = mkdtempSync(join(tmpdir(), "site-deploy-publish-"));
  try {
    mkdirSync(join(directory, "_astro"));
    mkdirSync(join(directory, "media"));
    writeFileSync(join(directory, "_astro", "site.deadbeef.js"), "console.log('asset');");
    writeFileSync(join(directory, "_astro", "taskonomics-font.deadbeef.ttf"), "font");
    writeFileSync(join(directory, "media", "taskonomics.deadbeef.png"), "image");
    writeSmokeArtifacts(directory, {
      english: "<html lang=\"en\">current</html>",
      spanish: "<html lang=\"es\">current</html>",
      taskonomics: "<html lang=\"en\">taskonomics current</html>",
      taskonomicsSpanish: "<html lang=\"es\">taskonomics current</html>",
      notFound: "<html>404 current /es/</html>"
    });
    writeFileSync(join(directory, "robots.txt"), "User-agent: *");

    const calls = [];
    const run = async (command, args) => {
      calls.push({ command, args });
      if (command === "git") {
        return { stdout: "sha-current\trefs/heads/main\n", stderr: "" };
      }
      if (command === "aws" && args[0] === "cloudfront" && args[1] === "create-invalidation") {
        return { stdout: JSON.stringify({ Invalidation: { Id: "I123" } }), stderr: "" };
      }
      return { stdout: "", stderr: "" };
    };
    const liveBodies = smokeFiles(directory);
    const fetchFn = async (url) => {
      const artifactPath = liveBodies.get(url.pathname);
      return {
        status: url.pathname === "/__phase1-missing-marker__" ? 404 : 200,
        text: async () => readFileSync(artifactPath, "utf8")
      };
    };

    const result = await runDeployment({ env: deploymentEnv(directory), run, fetchFn });
    const uploads = calls.filter(({ command, args }) => command === "aws" && args[0] === "s3" && args[1] === "cp");
    const assets = ["_astro/site.deadbeef.js", "_astro/taskonomics-font.deadbeef.ttf", "media/taskonomics.deadbeef.png"];
    const mutable = ["404.html", "es/index.html", "es/taskonomics/index.html", "es/terms/index.html", "index.html", "taskonomics/index.html", "terms/index.html", "robots.txt"];
    const destinations = keys => keys.map(key => "s3://site-bucket/" + key).sort();
    const uploaded = uploads.map(({ args }) => args[3]);
    assert.deepEqual(uploaded.slice(0, assets.length).sort(), destinations(assets));
    assert.deepEqual(uploaded.slice(assets.length).sort(), destinations(mutable));
    for (const [index, { args }] of uploads.entries()) {
      const cache = index < assets.length ? "public,max-age=31536000,immutable" : "public,max-age=0,must-revalidate";
      assert.equal(args[args.indexOf("--cache-control") + 1], cache);
    }
    assert.ok(calls.some(({ command, args }) => command === "aws" && args[0] === "cloudfront" && args[1] === "wait"));
    assert.ok(calls.every(({ args }) => !args.includes("--delete")));
    assert.equal(result.status, "published");
    assert.equal(result.invalidationId, "I123");
    assert.equal(result.smoke.length, liveBodies.size);
    assert.deepEqual(Object.fromEntries(result.smoke.map(({ path, status }) => [path, status])), {
      "/": 200,
      "/es/": 200,
      "/taskonomics/": 200,
      "/es/taskonomics/": 200,
      "/terms/": 200,
      "/es/terms/": 200,
      "/__phase1-missing-marker__": 404
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("smoke checks reject stale content on every checked page, including the 404", async t => {
  const directory = mkdtempSync(join(tmpdir(), "site-deploy-smoke-"));
  try {
    writeSmokeArtifacts(directory, {
      english: "<html lang=\"en\">current</html>",
      spanish: "<html lang=\"es\">current</html>",
      taskonomics: "<html lang=\"en\">taskonomics current</html>",
      taskonomicsSpanish: "<html lang=\"es\">taskonomics current</html>",
      notFound: "<html>404 current /es/</html>"
    });
    const artifacts = smokeFiles(directory);
    const siteUrl = "https://d111111abcdef8.cloudfront.net";

    for (const stalePath of artifacts.keys()) {
      await t.test(stalePath, async () => {
        await assert.rejects(
          () => smokeCheck({
            siteUrl,
            distDir: directory,
            fetchFn: async (url) => ({
              status: url.pathname === "/__phase1-missing-marker__" ? 404 : 200,
              text: async () => url.pathname === stalePath
                ? (stalePath === "/__phase1-missing-marker__" ? "404" : "<html>stale page</html>")
                : readFileSync(artifacts.get(url.pathname), "utf8")
            })
          }),
          { message: `${stalePath} response body did not match the exact build artifact ${artifacts.get(stalePath)}` }
        );
      });
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

for (const path of ["taskonomics/index.html", "es/taskonomics/index.html", "terms/index.html", "es/terms/index.html"]) {
  test(`missing ${path} stops publication before the first AWS call`, async () => {
    const directory = mkdtempSync(join(tmpdir(), "site-deploy-missing-smoke-artifact-"));
    try {
      writeSmokeArtifacts(directory);
      rmSync(join(directory, path));
      const calls = [];
      const publication = runDeployment({
        env: deploymentEnv(directory),
        run: async (command, args) => {
          if (command === "git") return { stdout: "sha-current\trefs/heads/main\n", stderr: "" };
          calls.push([command, ...args]);
          throw new Error("Attempted publication without a required page");
        }
      });
      const error = await publication.catch(reason => reason);
      assert.deepEqual(calls, []);
      assert.equal(error.message, "Required smoke-test artifact is missing: " + join(directory, path));
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
}

test("font assets use the browser MIME type required by the Taskonomics export", () => {
  assert.equal(contentTypeFor("_astro/taskonomics-font.deadbeef.ttf"), "font/ttf");
});

test("deployment validation rejects a non-main ref", () => {
  assert.throws(
    () => validateDeploymentConfig({
      AWS_REGION: "us-east-1",
      AWS_ROLE_ARN: "arn:aws:iam::719535286359:role/site-deployer",
      S3_BUCKET: "site-bucket",
      CLOUDFRONT_DISTRIBUTION_ID: "EDFDVBD6EXAMPLE",
      SITE_URL: "https://d111111abcdef8.cloudfront.net",
      GITHUB_SHA: "sha-current",
      GITHUB_REF: "refs/heads/feature"
    }),
    /restricted to refs\/heads\/main/
  );
});
