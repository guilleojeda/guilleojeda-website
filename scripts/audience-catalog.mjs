import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import * as rds from "@aws-sdk/client-rds-data";
import { GetSecretValueCommand, SecretsManagerClient } from "@aws-sdk/client-secrets-manager";
import { GetCallerIdentityCommand, STSClient } from "@aws-sdk/client-sts";
import { runCatalogStore } from "../infra/audience-catalog-store.mjs";
import { callerRoleMatches, resolveCatalogTarget, validateAudienceTargetBinding, AUDIENCE_ACCOUNT, validateOperatorWrite, AUDIENCE_REGION } from "../infra/audience-target.mjs";

const secretArn = /^arn:aws:secretsmanager:us-east-1:719535286359:secret:[a-zA-Z0-9/_+=.@-]+$/u;
const rdsSecretArn = /^arn:aws:secretsmanager:us-east-1:719535286359:secret:rds!cluster-[a-zA-Z0-9-]+$/u;
const requestOptions = { region: AUDIENCE_REGION, maxAttempts: 1, ignoreConfiguredEndpointUrls: true };
const actions = new Set(["migrate", "config", "import", "list", "search", "get", "add", "edit", "discover", "status", "export"]);
const mutations = new Set(["config", "import", "add", "edit", "discover"]);
const operations = {
  BeginTransaction: rds.BeginTransactionCommand,
  BatchExecuteStatement: rds.BatchExecuteStatementCommand,
  ExecuteStatement: rds.ExecuteStatementCommand,
  CommitTransaction: rds.CommitTransactionCommand,
  RollbackTransaction: rds.RollbackTransactionCommand
};

function failure(code, cause) {
  return Object.assign(new Error(code, { cause }), { code });
}

function statementTarget(operation, destination, params) {
  const { database, resourceArn, secretArn } = destination;
  const input = { ...params, resourceArn, secretArn };
  if (operation === "CommitTransaction" || operation === "RollbackTransaction") delete input.database;
  else input.database = database;
  return input;
}

export async function createCatalogDataApi(env = process.env, { kind = "catalog" } = {}) {
  const destination = resolveCatalogTarget(env, { kind });
  if (!destination) throw failure("CATALOG_TARGET_INVALID");
  const sts = new STSClient(requestOptions);
  try {
    const identity = await sts.send(new GetCallerIdentityCommand({}));
    if (identity.Account !== AUDIENCE_ACCOUNT) throw failure("CATALOG_ACCOUNT_INVALID");
    if (!callerRoleMatches(identity.Arn, destination.roleArn)) throw failure("CATALOG_ROLE_INVALID");
  } finally {
    sts.destroy();
  }
  const client = new rds.RDSDataClient(requestOptions);
  return async (operation, params, { abortSignal } = {}) => {
    const Command = operations[operation];
    if (!Command) throw failure("CATALOG_OPERATION_INVALID");
    const input = statementTarget(operation, destination, params);
    // Interactive readers own the end-to-end deadline and classify resume failures.
    if (abortSignal) return client.send(new Command(input), { abortSignal });
    const stop = performance.now() + 90_000;
    let delay = 1000;
    for (;;) {
      try {
        return await client.send(new Command(input), { abortSignal: AbortSignal.timeout(30_000) });
      } catch (error) {
        // The service rejects a call during resume before running SQL. Transport failures are uncertain.
        if (input.transactionId || error.name !== "DatabaseResumingException" || performance.now() + delay >= stop) throw error;
        await sleep(delay);
        delay = Math.min(delay * 2, 5000);
      }
    }
  };
}

async function beehiivApiKey(env) {
  const SecretId = env.AUDIENCE_CATALOG_BEEHIIV_SECRET_ARN;
  if (!secretArn.test(SecretId ?? "")) throw failure("NEWSLETTER_CREDENTIAL_INVALID");
  const client = new SecretsManagerClient(requestOptions);
  try {
    const { SecretString } = await client.send(new GetSecretValueCommand({ SecretId }), { abortSignal: AbortSignal.timeout(10_000) });
    const { apiKey } = JSON.parse(SecretString);
    if (typeof apiKey !== "string" || !apiKey.trim()) throw failure("NEWSLETTER_CREDENTIAL_INVALID");
    return apiKey;
  } catch (error) {
    throw failure("NEWSLETTER_CREDENTIAL_INVALID", error);
  } finally {
    client.destroy();
  }
}

export async function runCatalog(command, { dataApi, fetch = globalThis.fetch, now = () => new Date(), env = process.env } = {}) {
  if (!command || !actions.has(command.action)) throw failure("CATALOG_COMMAND_INVALID");
  if (mutations.has(command.action) && (typeof command.operationId !== "string" ||
      !/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,179}$/u.test(command.operationId))) throw failure("CATALOG_OPERATION_ID_INVALID");
  const kind = command.action === "migrate" ? "migration" : "catalog";
  const destination = env.AUDIENCE_CATALOG_DATABASE ? resolveCatalogTarget(env, { kind }) : null;
  if (mutations.has(command.action)) validateOperatorWrite(destination, env);
  const boundTarget = command.target ?? command.cut?.target;
  if (boundTarget) validateAudienceTargetBinding(boundTarget, { env, kind });
  const client = dataApi ?? await createCatalogDataApi(env, { kind });
  const send = destination
    ? (operation, input) => client(operation, statementTarget(operation, destination, input))
    : client;
  return runCatalogStore(command, {
    dataApi: send,
    now,
    async acquire(source, _config, { acquiredAt } = {}) {
      const { default: collector } = await import("../infra/content-stats-collector.cjs");
      const selected = source.id === "caylent" && !source.selector?.apiKey
        ? { ...source, selector: { ...source.selector, apiKey: env.AUDIENCE_CATALOG_CAYLENT_KEY } }
        : source;
      return collector.acquireCatalogPublications(selected, { fetch, now: acquiredAt ?? now(), readBeehiivApiKey: () => beehiivApiKey(env) });
    }
  });
}

async function main() {
  try {
    const input = [];
    let bytes = 0;
    for await (const chunk of process.stdin) {
      bytes += chunk.length;
      if (bytes > 16 * 1024 * 1024) throw failure("CATALOG_INPUT_TOO_LARGE");
      input.push(chunk);
    }
    const command = JSON.parse(Buffer.concat(input).toString("utf8"));
    const result = await runCatalog(command);
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } catch (error) {
    const label = error.code ?? error.name;
    // Command input, SQL, provider requests and raw AWS messages can contain private data.
    const code = typeof label === "string" && /^[A-Za-z][A-Za-z0-9_]{1,80}$/u.test(label) ? label : "CATALOG_FAILED";
    process.stderr.write(`${JSON.stringify({ error: { code } })}\n`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
