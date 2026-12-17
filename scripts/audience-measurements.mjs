import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { S3Client } from "@aws-sdk/client-s3";
import { createCatalogDataApi } from "./audience-catalog.mjs";
import { acquireReport as defaultAcquireReport } from "../infra/audience-measurement-acquisition.cjs";
import { readConfirmedMeasurementSnapshot } from "../infra/audience-measurement-projection.mjs";
import { runMeasurementStore } from "../infra/audience-measurement-store.mjs";
import { readPublicationHistory } from "../infra/audience-publication-history.mjs";
import { resolveMeasurementTarget, resolveMigrationTarget, resolvePublicationTarget, validateAudienceTargetBinding, validateOperatorWrite } from "../infra/audience-target.mjs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { publishAudienceMeasurements } = require("../infra/audience-measurements.cjs");

const actions = new Set([
  "migrate", "import", "delegate", "replace-report", "acquire", "acquire-batch", "correct", "retire", "select",
  "get-report", "get-observation", "get-publication-history", "status", "publish"
]);
const mutatingActions = new Set(["import", "delegate", "replace-report", "acquire", "acquire-batch", "correct", "retire", "select", "publish"]);

function failure(code, cause) {
  const error = new Error(code, cause ? { cause } : undefined);
  error.code = code;
  return error;
}

function safeErrorCode(error) {
  const label = error?.code ?? error?.name;
  return typeof label === "string" && /^[A-Za-z][A-Za-z0-9_]{1,80}$/u.test(label) ? label : "MEASUREMENT_FAILED";
}

export async function createMeasurementDataApi(env = process.env) {
  return createCatalogDataApi(env, { kind: "measurements" });
}

async function publishCandidate(dataApi, { now, env }) {
  const destination = resolvePublicationTarget(env);
  const { bucket, key } = destination;
  const s3 = new S3Client({ region: "us-east-1", maxAttempts: 1, ignoreConfiguredEndpointUrls: true });
  try {
    const result = await publishAudienceMeasurements({
      readSnapshot: () => readConfirmedMeasurementSnapshot({ dataApi }),
      s3,
      bucket,
      key,
      now: typeof now === "function" ? now() : now
    });
    return { action: "publish", target: destination.target, bucket, key, sha256: result.sha256, confirmed: result.confirmed };
  } finally {
    s3.destroy();
  }
}

export async function runAudienceMeasurements(command, {
  dataApi,
  acquireReport = defaultAcquireReport,
  now,
  env = process.env,
  fetch = globalThis.fetch
} = {}) {
  if (!command || typeof command !== "object" || !actions.has(command.action)) throw failure("MEASUREMENT_COMMAND_INVALID");
  const migration = command.action === "migrate";
  const target = env.AUDIENCE_CATALOG_DATABASE
    ? (migration ? resolveMigrationTarget(env) : resolveMeasurementTarget(env))
    : null;
  if (mutatingActions.has(command.action)) validateOperatorWrite(target, env);
  const boundTarget = command.target ?? command.cut?.target;
  if (boundTarget) validateAudienceTargetBinding(boundTarget, { env, kind: migration ? "migration" : "measurements" });
  const client = dataApi ?? (migration ? await createCatalogDataApi(env, { kind: "migration" }) : await createMeasurementDataApi(env));
  if (command.action === "publish") return publishCandidate(client, { now, env });
  if (command.action === "get-publication-history") return readPublicationHistory(command, client);
  const acquirer = typeof acquireReport === "function"
    ? (scope, sliceKey, options) => acquireReport(scope, sliceKey, { ...options, env, fetch, now })
    : undefined;
  const context = { dataApi: client, acquireReport: acquirer, now, production: target?.target === "production" };
  if (command.action !== "acquire-batch") return runMeasurementStore(command, context);
  const { reports, expectedConfigRevision } = command;
  if (!Array.isArray(reports) || reports.length < 1 || reports.length > 20 || reports.some((report) =>
      !report?.scope || typeof report.sliceKey !== "string" || typeof report.operationId !== "string" ||
      !report.operationId.trim()) || new Set(reports.map((report) => report.operationId)).size !== reports.length) {
    throw failure("MEASUREMENT_BATCH_INVALID");
  }
  const outcomes = [];
  for (const { scope, sliceKey, operationId } of reports) {
    try {
      const result = await runMeasurementStore({ action: "acquire", scope, sliceKey, operationId, expectedConfigRevision }, context);
      outcomes.push({ operationId, sliceKey, status: "succeeded", ...result });
    } catch (error) {
      outcomes.push({ operationId, sliceKey, status: "failed", error: { code: safeErrorCode(error) } });
    }
  }
  return { action: command.action, outcomes };
}

async function main() {
  try {
    const input = [];
    let bytes = 0;
    for await (const chunk of process.stdin) {
      bytes += chunk.length;
      if (bytes > 16 * 1024 * 1024) throw failure("MEASUREMENT_INPUT_TOO_LARGE");
      input.push(chunk);
    }
    const command = JSON.parse(Buffer.concat(input).toString("utf8"));
    const result = await runAudienceMeasurements(command);
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } catch (error) {
    process.stderr.write(`${JSON.stringify({ error: { code: safeErrorCode(error) } })}\n`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
