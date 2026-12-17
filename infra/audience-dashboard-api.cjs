const { GetObjectCommand, S3Client } = require("@aws-sdk/client-s3");
const { createAudienceHistoryHandler } = require("./audience-sql-history.mjs");
const { createAudienceForecastHandler } = require("./audience-sql-forecast.mjs");
const {
  projectConfirmedMeasurementSnapshot,
  readConfirmedMeasurementSnapshot
} = require("./audience-measurement-projection.mjs");

const { resolveReaderTarget, resolvePublicationTarget, AUDIENCE_REGION } = require("./audience-target.mjs");

const PUBLIC_KEY = "content-stats/v1/current.json";
const PUBLIC_LIMIT = 4 * 1024 * 1024;
const RDS_OPERATIONS = new Set([
  "BeginTransaction", "ExecuteStatement", "CommitTransaction", "RollbackTransaction"
]);
const RETIRED_ROUTES = new Set(["/api/audience/inputs", "/api/audience/publish"]);

function json(statusCode, body, headers = {}) {
  return {
    statusCode,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "private, no-store",
      ...headers
    },
    body: body === undefined ? "" : JSON.stringify(body)
  };
}

function retired(method) {
  if (method === "HEAD") return json(410);
  if (method === "GET") return json(410, { error: "route-retired" });
  return json(410, { error: "route-retired" }, { allow: "GET, HEAD" });
}

function environment() {
  const env = process.env;
  try {
    const selected = resolveReaderTarget(env);
    const publication = resolvePublicationTarget({ ...env, STATS_OUTPUT_KEY: PUBLIC_KEY }, { kind: "reader" });
    if (selected?.target !== "production" || env.AUDIENCE_MEASUREMENT_SCHEMA !== "audience_read" ||
        !env.AUDIENCE_CURSOR_KEY || Buffer.from(env.AUDIENCE_CURSOR_KEY, "base64url").length < 32) {
      throw new Error("Invalid reader configuration");
    }
    return { ...selected, schema: env.AUDIENCE_MEASUREMENT_SCHEMA,
      publicBucket: publication.bucket, publicKey: publication.key, region: AUDIENCE_REGION };
  } catch (cause) {
    throw Object.assign(new Error("Audience SQL target unavailable", { cause }), {
      code: "audience-sql-target-unavailable"
    });
  }
}

function createDataApi(target) {
  let client;
  let operations;
  function setup() {
    if (client) return;
    const rds = require("@aws-sdk/client-rds-data");
    operations = {
      BeginTransaction: rds.BeginTransactionCommand,
      ExecuteStatement: rds.ExecuteStatementCommand,
      CommitTransaction: rds.CommitTransactionCommand,
      RollbackTransaction: rds.RollbackTransactionCommand
    };
    client = new rds.RDSDataClient({ region: target.region, maxAttempts: 1,
      ignoreConfiguredEndpointUrls: true });
  }
  return async (operation, input = {}, { abortSignal } = {}) => {
    if (!RDS_OPERATIONS.has(operation)) {
      const error = new Error("Unsupported audience SQL operation");
      error.code = "audience-sql-operation-invalid";
      throw error;
    }
    setup();
    const Command = operations[operation];
    const request = { ...input, resourceArn: target.resourceArn, secretArn: target.secretArn };
    if (operation === "CommitTransaction" || operation === "RollbackTransaction") delete request.database;
    else request.database = target.database;
    return client.send(new Command(request), abortSignal ? { abortSignal } : undefined);
  };
}

function abortError(signal) {
  return signal?.reason ?? new DOMException("The operation was aborted", "AbortError");
}

async function nextWithAbort(iterator, signal) {
  const next = iterator.next();
  if (!signal) return next;
  let remove;
  const aborted = new Promise((_, reject) => {
    if (signal.aborted) {
      reject(abortError(signal));
      return;
    }
    const onAbort = () => reject(abortError(signal));
    remove = () => signal.removeEventListener("abort", onAbort);
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try { return await Promise.race([next, aborted]); }
  catch (error) { next.catch?.(() => {}); throw error; }
  finally { remove?.(); }
}

async function readBody(body, signal) {
  if (!body || typeof body[Symbol.asyncIterator] !== "function") {
    const read = typeof body?.transformToByteArray === "function"
      ? body.transformToByteArray()
      : typeof body?.transformToString === "function" ? body.transformToString() : null;
    if (!read) throw new Error("Public object body is unreadable");
    let remove;
    const aborted = new Promise((_, reject) => {
      if (signal?.aborted) {
        reject(abortError(signal));
        return;
      }
      if (!signal) return;
      const onAbort = () => reject(abortError(signal));
      remove = () => signal.removeEventListener("abort", onAbort);
      signal.addEventListener("abort", onAbort, { once: true });
    });
    try {
      const bytes = await (signal ? Promise.race([read, aborted]) : read);
      const value = Buffer.from(bytes);
      if (!value.length || value.length > PUBLIC_LIMIT) throw new Error("Public object body is invalid");
      return value;
    } catch (error) {
      read.catch?.(() => {});
      body.destroy?.();
      throw error;
    } finally {
      remove?.();
    }
  }
  const iterator = body[Symbol.asyncIterator]();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const next = await nextWithAbort(iterator, signal);
      if (next.done) break;
      const chunk = Buffer.from(next.value);
      size += chunk.length;
      if (size > PUBLIC_LIMIT) throw new Error("Public object body is invalid");
      chunks.push(chunk);
    }
  } catch (error) {
    body.destroy?.();
    try { await iterator.return?.(); } catch { /* preserve the original read failure */ }
    throw error;
  }
  const result = Buffer.concat(chunks);
  if (!result.length) throw new Error("Public object body is invalid");
  return result;
}

function createPublicReader(target) {
  const client = new S3Client({ region: target.region, ignoreConfiguredEndpointUrls: true });
  return async ({ abortSignal } = {}) => {
    if (!target.publicBucket) throw new Error("Public bucket is not configured");
    const response = await client.send(new GetObjectCommand({ Bucket: target.publicBucket, Key: target.publicKey }),
      abortSignal ? { abortSignal } : undefined);
    if (response.ContentLength !== undefined && response.ContentLength > PUBLIC_LIMIT) {
      response.Body?.destroy?.();
      throw new Error("Public object body is invalid");
    }
    const body = await readBody(response.Body, abortSignal);
    return {
      output: JSON.parse(body.toString("utf8")),
      etag: response.ETag,
      publishedAt: response.LastModified?.toISOString()
    };
  };
}

function createHandlers(target, dataApi) {
  const readPublished = createPublicReader(target);
  const history = createAudienceHistoryHandler({
    dataApi,
    schema: target.schema,
    async readPublished(options) {
      return readPublished(options);
    },
    async readConfirmed({ dataApi: requestDataApi, transactionId }) {
      const snapshot = await readConfirmedMeasurementSnapshot({
        dataApi: requestDataApi,
        transactionId,
        schema: target.schema
      });
      return {
        output: projectConfirmedMeasurementSnapshot(snapshot),
        updatedAt: snapshot.updatedAt ?? snapshot.committedAt
      };
    }
  });
  const forecast = createAudienceForecastHandler({ dataApi, schema: target.schema });
  return { history, forecast };
}

let handlers;
let target;
function sqlHandlers() {
  target ??= environment();
  if (!handlers) handlers = createHandlers(target, createDataApi(target));
  return handlers;
}

async function handler(event, context = {}) {
  const path = event?.rawPath ?? event?.requestContext?.http?.path;
  const method = event?.requestContext?.http?.method ?? event?.httpMethod;
  if (RETIRED_ROUTES.has(path)) return retired(method);
  if (path === "/api/audience") {
    if (method !== "GET" && method !== "HEAD") return json(405, { error: "method-not-allowed" }, { allow: "GET, HEAD" });
    try { return await sqlHandlers().history(event, context); }
    catch (error) {
      if (error?.code === "audience-sql-target-unavailable") return json(503, { error: "history-unavailable" });
      return json(500, { error: "history-unavailable" });
    }
  }
  if (path === "/api/audience/forecast") {
    if (method !== "GET" && method !== "HEAD") return json(405, { error: "method-not-allowed" }, { allow: "GET, HEAD" });
    try { return await sqlHandlers().forecast(event, context); }
    catch (error) {
      if (error?.code === "audience-sql-target-unavailable") return json(503, { error: "forecast-unavailable" });
      return json(500, { error: "forecast-unavailable" });
    }
  }
  return json(404, { error: "route-not-found" });
}

module.exports = { handler };
