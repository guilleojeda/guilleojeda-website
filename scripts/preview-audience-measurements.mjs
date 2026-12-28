import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { dirname, extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { createCatalogDataApi } from "./audience-catalog.mjs";
import {
  projectConfirmedMeasurementSnapshot, readConfirmedMeasurementSnapshot
} from "../infra/audience-measurement-projection.mjs";
import { createAudienceHistoryHandler } from "../infra/audience-sql-history.mjs";
import { createAudienceForecastHandler } from "../infra/audience-sql-forecast.mjs";

const project = dirname(dirname(fileURLToPath(import.meta.url)));
const output = resolve(project, "dist");
const dashboard = resolve(project, "audience-dist");
const publicPath = "/content-stats/v1/current.json";
const candidateKey = "audience/candidate/v1/public/current.json";
const bucket = process.env.AUDIENCE_MEASUREMENTS_PUBLISH_BUCKET;
const database = process.env.AUDIENCE_CATALOG_DATABASE;
const disposable = /^audience_catalog_test_[a-z0-9_]{1,36}$/u.test(database ?? "");
const publicFixture = process.env.AUDIENCE_PREVIEW_PUBLIC_FIXTURE;
const port = Number(process.env.AUDIENCE_PREVIEW_PORT ?? 8765);
if (!(disposable ? Boolean(publicFixture) : database === "audience_candidate" && !publicFixture &&
    /^guilleojeda-website-audiencedatabucket-[a-z0-9]+$/u.test(bucket ?? "")) ||
    !Number.isSafeInteger(port) || port < 1024 || port > 65535) {
  throw new Error("Set the candidate database, private data bucket, and unprivileged preview port");
}

const siteRoutes = new Set(["/", "/es/", "/articles/", "/es/articles/",
  "/terms/", "/es/terms/", "/content-statistics/privacy/", "/es/content-statistics/privacy/"]);
const dashboardFiles = new Map([
  ["/dashboard/", "index.html"],
  ["/dashboard/audience-dashboard.js", "audience-dashboard.js"],
  ["/dashboard/dashboard.css", "dashboard.css"]
]);
const types = new Map([
  [".html", "text/html; charset=utf-8"], [".json", "application/json"],
  [".css", "text/css"], [".js", "text/javascript"], [".svg", "image/svg+xml"],
  [".png", "image/png"], [".jpg", "image/jpeg"], [".jpeg", "image/jpeg"],
  [".avif", "image/avif"], [".webp", "image/webp"], [".ico", "image/x-icon"],
  [".woff", "font/woff"], [".woff2", "font/woff2"]
]);

const s3 = disposable ? null : new S3Client({ region: "us-east-1", ignoreConfiguredEndpointUrls: true });
const dataApi = await createCatalogDataApi();
const host = `127.0.0.1:${port}`;

function abortReason(signal) {
  return signal.reason ?? new DOMException("The operation was aborted", "AbortError");
}

async function nextWithAbort(iterator, signal) {
  const next = iterator.next();
  let remove;
  const aborted = new Promise((_, reject) => {
    if (signal.aborted) {
      reject(abortReason(signal));
      return;
    }
    const onAbort = () => reject(abortReason(signal));
    remove = () => signal.removeEventListener("abort", onAbort);
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([next, aborted]);
  } catch (error) {
    next.catch(() => {});
    throw error;
  } finally {
    remove?.();
  }
}

async function bodyBytes(body, signal, byteLimit) {
  if (typeof body?.[Symbol.asyncIterator] === "function") {
    const iterator = body[Symbol.asyncIterator]();
    const chunks = [];
    let size = 0;
    try {
      for (;;) {
        const next = await nextWithAbort(iterator, signal);
        if (next.done) break;
        const chunk = Buffer.from(next.value);
        size += chunk.length;
        if (size > byteLimit) throw new Error("Candidate public body size is invalid");
        chunks.push(chunk);
      }
    } catch (error) {
      body.destroy?.();
      try { await iterator.return?.(); } catch { /* preserve the read failure */ }
      throw error;
    }
    return Buffer.concat(chunks);
  }
  if (typeof body?.transformToByteArray !== "function") throw new Error("Candidate public body is unreadable");
  const read = body.transformToByteArray();
  let remove;
  const aborted = new Promise((_, reject) => {
    if (signal.aborted) {
      reject(abortReason(signal));
      return;
    }
    const onAbort = () => reject(abortReason(signal));
    remove = () => signal.removeEventListener("abort", onAbort);
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    const bytes = await Promise.race([read, aborted]);
    const result = Buffer.from(bytes);
    if (result.length > byteLimit) throw new Error("Candidate public body size is invalid");
    return result;
  } catch (error) {
    read.catch(() => {});
    body.destroy?.();
    throw error;
  } finally {
    remove?.();
  }
}

async function readPublicObject({ abortSignal } = {}) {
  if (disposable) {
    const body = await readFile(publicFixture);
    if (!body.length || body.length > 4 * 1024 * 1024) throw new Error("Invalid fixture body size");
    return { body };
  }
  const timeout = AbortSignal.timeout(8_000);
  const signal = abortSignal ? AbortSignal.any([abortSignal, timeout]) : timeout;
  const response = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: candidateKey }), { abortSignal: signal });
  if (!response.ContentLength || response.ContentLength > 4 * 1024 * 1024) {
    response.Body?.destroy();
    throw new Error("Candidate public body size is invalid");
  }
  const body = await bodyBytes(response.Body, signal, 4 * 1024 * 1024);
  return { body, etag: response.ETag, publishedAt: response.LastModified?.toISOString() };
}

const history = createAudienceHistoryHandler({
  dataApi,
  async readPublished(options) {
    const { body, etag, publishedAt } = await readPublicObject(options);
    return { output: JSON.parse(body.toString("utf8")), etag, publishedAt };
  },
  async readConfirmed({ dataApi: requestDataApi, transactionId }) {
    const snapshot = await readConfirmedMeasurementSnapshot({ dataApi: requestDataApi, transactionId });
    return { output: projectConfirmedMeasurementSnapshot(snapshot), updatedAt: snapshot.updatedAt };
  }
});
const forecast = createAudienceForecastHandler({
  dataApi,
  onError(error) {
    const code = [error?.code, error?.name].find((value) => typeof value === "string" && /^[a-zA-Z0-9_-]{1,80}$/u.test(value));
    console.error("Candidate forecast failed", code ?? "unknown");
  }
});

function send(response, code, type, body, retryAfter) {
  response.writeHead(code, {
    "Cache-Control": "private, no-store",
    "Content-Type": type,
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    ...(retryAfter ? { "Retry-After": retryAfter } : {})
  });
  response.end(body);
}

const server = createServer(async (request, response) => {
  if (request.headers.host !== host || !request.url?.startsWith("/") ||
      ["cross-site", "same-site"].includes(request.headers["sec-fetch-site"])) {
    return send(response, 403, "text/plain", "Forbidden");
  }
  if (!["GET", "HEAD"].includes(request.method)) return send(response, 405, "text/plain", "Method not allowed");
  try {
    const url = new URL(request.url, `http://${host}`);
    if (url.origin !== `http://${host}` || request.url.startsWith("//")) {
      return send(response, 403, "text/plain", "Forbidden");
    }
    if (url.pathname === "/api/audience" || url.pathname === "/api/audience/forecast") {
      const handler = url.pathname === "/api/audience" ? history : forecast;
      const result = await handler({
        rawPath: url.pathname, rawQueryString: url.search.slice(1),
        requestContext: { http: { method: request.method } },
        queryStringParameters: Object.fromEntries(url.searchParams)
      });
      return send(response, result.statusCode, "application/json", result.body,
        result.headers?.["Retry-After"] ?? result.headers?.["retry-after"]);
    }
    if (url.pathname === "/api/audience/inputs" || url.pathname === "/api/audience/publish") {
      return send(response, 410, "application/json",
        request.method === "HEAD" ? "" : JSON.stringify({ error: "route-retired" }));
    }
    if (url.pathname === publicPath) {
      return send(response, 200, "application/json", (await readPublicObject()).body);
    }
    const dashboardFile = dashboardFiles.get(url.pathname);
    if (dashboardFile) {
      const body = await readFile(resolve(dashboard, dashboardFile));
      const contents = body;
      return send(response, 200, types.get(extname(dashboardFile)), contents);
    }
    if (siteRoutes.has(url.pathname)) {
      const body = await readFile(resolve(output, `.${url.pathname}index.html`));
      return send(response, 200, "text/html; charset=utf-8", body);
    }
    if (/^\/(?:_astro|images)\/[\w./-]+$|^\/favicon\.svg$/u.test(url.pathname) &&
        !url.pathname.split("/").some((part) => part === ".." || part === ".") && types.has(extname(url.pathname))) {
      const body = await readFile(resolve(output, `.${url.pathname}`));
      return send(response, 200, types.get(extname(url.pathname)), body);
    }
    return send(response, 404, "text/plain", "Not found");
  } catch (error) {
    const missing = error.code === "ENOENT" || error.name === "NoSuchKey";
    return send(response, missing ? 404 : 503, "text/plain",
      missing ? "Not found" : "Candidate data unavailable");
  }
});
server.listen(port, "127.0.0.1", () => {
  process.stdout.write(`http://${host}/dashboard/\n`);
});
