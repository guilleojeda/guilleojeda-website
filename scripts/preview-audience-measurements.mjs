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

const project = dirname(dirname(fileURLToPath(import.meta.url)));
const output = resolve(project, "dist");
const dashboard = resolve(project, "audience-dist");
const publicPath = "/content-stats/v1/current.json";
const candidateKey = "audience/candidate/v1/public/current.json";
const bucket = process.env.AUDIENCE_MEASUREMENTS_PUBLISH_BUCKET;
const port = Number(process.env.AUDIENCE_PREVIEW_PORT ?? 8765);
if (!/^guilleojeda-website-audiencedatabucket-[a-z0-9]+$/u.test(bucket ?? "") ||
    process.env.AUDIENCE_CATALOG_DATABASE !== "audience_candidate" ||
    !Number.isSafeInteger(port) || port < 1024 || port > 65535) {
  throw new Error("Set the candidate database, private data bucket, and unprivileged preview port");
}

const siteRoutes = new Set(["/", "/es/", "/articles/", "/es/articles/",
  "/content-statistics/privacy/", "/es/content-statistics/privacy/"]);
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

const s3 = new S3Client({ region: "us-east-1", ignoreConfiguredEndpointUrls: true });
const dataApi = await createCatalogDataApi();
const host = `127.0.0.1:${port}`;

async function readPublicObject() {
  const response = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: candidateKey }),
    { abortSignal: AbortSignal.timeout(8_000) });
  if (!response.ContentLength || response.ContentLength > 4 * 1024 * 1024) {
    response.Body?.destroy();
    throw new Error("Candidate public body size is invalid");
  }
  const body = Buffer.from(await response.Body.transformToByteArray());
  return { body, etag: response.ETag, publishedAt: response.LastModified?.toISOString() };
}

const handler = createAudienceHistoryHandler({
  dataApi,
  async readPublished() {
    const { body, etag, publishedAt } = await readPublicObject();
    return { output: JSON.parse(body.toString("utf8")), etag, publishedAt };
  },
  async readConfirmed({ transactionId }) {
    const snapshot = await readConfirmedMeasurementSnapshot({ dataApi, transactionId });
    return { output: projectConfirmedMeasurementSnapshot(snapshot), updatedAt: snapshot.updatedAt };
  }
});

function send(response, code, type, body) {
  response.writeHead(code, {
    "Cache-Control": "private, no-store",
    "Content-Type": type,
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff"
  });
  response.end(body);
}

const server = createServer(async (request, response) => {
  if (request.headers.host !== host || !request.url?.startsWith("/") ||
      ["cross-site", "same-site"].includes(request.headers["sec-fetch-site"])) {
    return send(response, 403, "text/plain", "Forbidden");
  }
  if (request.method !== "GET") return send(response, 405, "text/plain", "Method not allowed");
  try {
    const url = new URL(request.url, `http://${host}`);
    if (url.origin !== `http://${host}` || request.url.startsWith("//")) {
      return send(response, 403, "text/plain", "Forbidden");
    }
    if (url.pathname === "/api/audience") {
      const result = await handler({
        rawPath: url.pathname, rawQueryString: url.search.slice(1),
        requestContext: { http: { method: "GET" } },
        queryStringParameters: Object.fromEntries(url.searchParams)
      });
      return send(response, result.statusCode, "application/json", result.body);
    }
    if (url.pathname === publicPath) {
      return send(response, 200, "application/json", (await readPublicObject()).body);
    }
    const dashboardFile = dashboardFiles.get(url.pathname);
    if (dashboardFile) {
      const body = await readFile(resolve(dashboard, dashboardFile));
      const contents = dashboardFile === "index.html"
        ? body.toString("utf8").replace(" data-audience-dashboard ", " data-audience-dashboard data-audience-history-only ")
        : body;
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
