import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import test from "node:test";
import vm from "node:vm";
import { bundleLambda } from "../scripts/render-infra.mjs";

const sourcePath = new URL("../infra/content-stats-collector.cjs", import.meta.url);
const source = bundleLambda(fileURLToPath(sourcePath));
const requireFromHere = createRequire(import.meta.url);

function record(overrides = {}) {
  return {
    id: "synthetic-article",
    published: "published",
    ...overrides,
    data: {
      title: "Synthetic article title",
      url: "/blog/synthetic-article",
      publishedDate: Date.now() - 60_000,
      authors: [{ author: { id: "owner", value: { name: "Synthetic Author" } } }],
      ...overrides.data
    }
  };
}

function invokeWith(records) {
  const stateBucket = "validation-audience-data-bucket";
  const stateKey = "audience/v1/current.json";
  const objects = new Map([[
    "_content-stats/inputs.json",
    JSON.stringify({
      schemaVersion: 1,
      definitionVersion: 1,
      source: { id: "caylent", authorId: "owner", apiKey: "test-key", language: "en", originality: "original" }
    })
  ]]);
  const putCalls = [];
  class GetObjectCommand {
    constructor(input) { this.input = input; }
  }
  class PutObjectCommand {
    constructor(input) { this.input = input; }
  }
  class GetSecretValueCommand {
    constructor(input) { this.input = input; }
  }
  class GetParameterCommand {
    constructor(input) { this.input = input; }
  }
  class S3Client {
    async send(command) {
      if (command instanceof GetObjectCommand) {
        assert.equal(command.input.Bucket, command.input.Key === stateKey ? stateBucket : "test-bucket");
        const body = objects.get(command.input.Key);
        if (body === undefined) {
          const error = new Error("Synthetic object is absent");
          error.name = "NoSuchKey";
          throw error;
        }
        return {
          Body: { transformToString: async () => body },
          ETag: `"${createHash("sha256").update(body).digest("hex")}"`
        };
      }
      if (command instanceof PutObjectCommand) {
        const current = objects.get(command.input.Key);
        const etag = current === undefined ? null : `"${createHash("sha256").update(current).digest("hex")}"`;
        if (command.input.IfNoneMatch === "*" && current !== undefined ||
            command.input.IfMatch !== undefined && command.input.IfMatch !== etag) {
          const error = new Error("Synthetic condition failed");
          error.name = "PreconditionFailed";
          error.$metadata = { httpStatusCode: 412 };
          throw error;
        }
        if (command.input.Bucket === "test-bucket") putCalls.push(command.input);
        else {
          assert.equal(command.input.Bucket, stateBucket);
          assert.equal(command.input.Key, stateKey);
        }
        objects.set(command.input.Key, command.input.Body);
        return { ETag: `"${createHash("sha256").update(command.input.Body).digest("hex")}"` };
      }
      throw new Error("Unexpected S3 command");
    }
  }
  class SecretsManagerClient {
    async send() {
      throw new Error("Unexpected Secrets Manager command for legacy input");
    }
  }
  class SSMClient {
    async send() {
      throw new Error("Unexpected SSM command for legacy input");
    }
  }

  const moduleObject = { exports: {} };
  const sandbox = {
    module: moduleObject,
    exports: moduleObject.exports,
    require(name) {
      if (name === "@aws-sdk/client-s3") return { S3Client, GetObjectCommand, PutObjectCommand };
      if (name === "@aws-sdk/client-secrets-manager") return { SecretsManagerClient, GetSecretValueCommand };
      if (name === "@aws-sdk/client-ssm") return { SSMClient, GetParameterCommand };
      return requireFromHere(name);
    },
    process: { env: {
      STATS_BUCKET: "test-bucket",
      STATS_INPUT_KEY: "_content-stats/inputs.json",
      STATS_OUTPUT_KEY: "content-stats/v1/current.json",
      STATS_STATE_BUCKET: stateBucket,
      STATS_STATE_KEY: stateKey
    } },
    fetch: async (input) => {
      const url = new URL(String(input));
      return { ok: true, status: 200, json: async () => ({ results: Number(url.searchParams.get("offset")) === 0 ? records : [] }) };
    },
    AbortSignal,
    URL,
    URLSearchParams,
    console: { info() {}, warn() {}, error() {} }
  };
  vm.runInNewContext(source, sandbox, { filename: sourcePath.pathname });
  return { handler: moduleObject.exports.handler, putCalls };
}

test("eligible records require a secure Caylent blog URL", async () => {
  const validHarness = invokeWith([record()]);
  await validHarness.handler({}, {});
  assert.equal(validHarness.putCalls.length, 1, "a valid Caylent blog record must publish successfully");

  const invalidUrls = [
    "https://other.example/blog/synthetic-article",
    "http://caylent.com/blog/synthetic-article",
    "https://user:password@caylent.com/blog/synthetic-article",
    "/insights/synthetic-article",
    "/blog/"
  ];

  for (const url of invalidUrls) {
    const harness = invokeWith([record({ data: { url } })]);
    await assert.rejects(
      () => harness.handler({}, {}),
      (error) => error.code === "ELIGIBLE_RECORD_INVALID"
    );
    assert.equal(harness.putCalls.length, 0, `invalid article URL must prevent publication: ${url}`);
  }
});

test("published and schedule timestamps must be representable Date values", async () => {
  const validHarness = invokeWith([record()]);
  await validHarness.handler({}, {});
  assert.equal(validHarness.putCalls.length, 1, "a valid published record must publish successfully");

  const invalidRecords = [
    record({ data: { publishedDate: 8_640_000_000_000_001 } }),
    record({ startDate: Number.MAX_SAFE_INTEGER }),
    record({ endDate: 8_640_000_000_000_001 })
  ];

  for (const item of invalidRecords) {
    const harness = invokeWith([item]);
    await assert.rejects(
      () => harness.handler({}, {}),
      (error) => error.code === "ELIGIBLE_RECORD_INVALID"
    );
    assert.equal(harness.putCalls.length, 0, "an unrepresentable date must prevent publication");
  }
});
