import assert from "node:assert/strict";
import test from "node:test";

import {
  acquisitionMonths,
  createProductionDataApi,
  measurementScopes,
  target
} from "../infra/audience-production-runtime.mjs";
import { acquireReport } from "../infra/audience-measurement-acquisition.cjs";

const clusterArn = "arn:aws:rds:us-east-1:719535286359:cluster:guilleojeda-audience-aurora-main";
const secretArn = "arn:aws:secretsmanager:us-east-1:719535286359:secret:guilleojeda-audience/collector-abcdef";
const roleArn = "arn:aws:iam::719535286359:role/guilleojeda-audience/collector";

function productionEnv(overrides = {}) {
  return {
    AUDIENCE_TARGET: "production",
    AUDIENCE_CATALOG_DATABASE: "audience_production",
    AUDIENCE_CATALOG_CLUSTER_ARN: clusterArn,
    AUDIENCE_CATALOG_SECRET_ARN: secretArn,
    AUDIENCE_ROLE_ARN: roleArn,
    STATS_BUCKET: "guilleojeda-site-bucket",
    STATS_OUTPUT_KEY: "content-stats/v1/current.json",
    ...overrides
  };
}

test("production runtime validates one explicit Aurora target and the public output destination", () => {
  assert.deepEqual(target(productionEnv()), {
    database: "audience_production",
    resourceArn: clusterArn,
    secretArn
  });
  assert.throws(() => target(productionEnv({ AUDIENCE_TARGET: "candidate" })), (error) =>
    error.code === "AUDIENCE_TARGET_INVALID" || error.code === "AUDIENCE_TARGET_MIXED");
  assert.throws(() => target(productionEnv({ AUDIENCE_CATALOG_DATABASE: "audience_candidate" })),
    (error) => error.code === "AUDIENCE_TARGET_INVALID");
});

test("production refresh expands configured provider selections into independent SQL report scopes", () => {
  const settings = {
    schemaVersion: 15,
    definitionVersion: 1,
    selectors: {
      personalAnalytics: { propertyId: "1", hostname: "guilleojeda.com", timeZone: "UTC" },
      newsletter: { publicationId: "pub-1", language: "en" },
      analytics: { id: "simple-aws", propertyId: "3", hostname: "newsletter.simpleaws.dev", timeZone: "UTC" },
      directoryAnalytics: { id: "donde-aprendo-aws", propertyId: "4", hostname: "dondeaprendoaws.com", timeZone: "UTC", outboundClicks: true },
      searchConsole: { id: "simple-aws", siteUrl: "sc-domain:simpleaws.dev", language: "en", articleUrlPattern: "^https://newsletter\\.simpleaws\\.dev/p/", availableSince: "2025-01-01" },
      audienceHistory: {
        "donde-aprendo-aws": {
          ga4: { propertyId: "2", hostname: "dondeaprendoaws.com", timeZone: "UTC" },
          signups: true
        },
        "robot-runner": {
          product: true
        },
        "simple-aws": {
          beehiiv: true
        },
        "cloudy-things": {
          hashnode: true
        }
      }
    }
  };
  const scopes = measurementScopes(settings, null, {
    recordings: [{ videoId: "abcdefghijk", language: "en", scope: "full-event" }]
  });
  assert.deepEqual(scopes.map(({ surfaceId, provider, kind }) => `${surfaceId}/${provider}/${kind}`), [
    "personal-site/ga4/traffic",
    "personal-site/ga4/sessions",
    "personal-site/ga4/inbound",
    "personal-site/ga4/outbound",
    "personal-site/ga4/visitors",
    "donde-aprendo-aws/ga4/traffic",
    "donde-aprendo-aws/ga4/sessions",
    "donde-aprendo-aws/ga4/inbound",
    "donde-aprendo-aws/ga4/outbound",
    "simple-aws/ga4/articleViews",
    "donde-aprendo-aws/ga4/directoryViews",
    "donde-aprendo-aws/ga4/directoryOutboundClicks",
    "simple-aws/search-console/articleSearchClicks",
    "donde-aprendo-aws/donde-aprendo-aws/verified-signups",
    "robot-runner/robot-api/robot-product",
    "simple-aws/beehiiv/subscriptionStock",
    "simple-aws/beehiiv/emailActivity",
    "simple-aws/beehiiv/subscriptionSignups",
    "simple-aws/beehiiv/postStats",
    "cloudy-things/hashnode/counterSnapshot",
    "youtube/youtube/recordings"
  ]);
});

test("production refresh plans personal visitors and every Beehiiv publication month without changing backfill units", () => {
  const fetchedMonths = ["2026-01", "2026-02", "2026-03"];
  assert.deepEqual(acquisitionMonths({ kind: "postStats", months: fetchedMonths },
    new Date("2026-03-17T12:00:00.000Z")), fetchedMonths);
  assert.deepEqual(acquisitionMonths({ kind: "postStats", months: fetchedMonths },
    new Date("2026-03-17T12:00:00.000Z"), "2026-02"), ["2026-02"]);
  const scopes = measurementScopes({ selectors: {
    personalAnalytics: { propertyId: "1", hostname: "guilleojeda.com", timeZone: "UTC" },
    audienceHistory: { "robot-runner": { ga4: { propertyId: "2", hostname: "robotrunner.io", timeZone: "UTC" } } }
  } });
  assert.equal(scopes.filter(({ surfaceId, kind }) => surfaceId === "personal-site" && kind === "visitors").length, 1);
  assert.equal(scopes.some(({ surfaceId, kind }) => surfaceId === "robot-runner" && kind === "visitors"), false);
});

test("public Google acquisition stores article views as typed SQL observations instead of an S3 aggregate", async () => {
  const report = await acquireReport({
    surfaceId: "simple-aws",
    provider: "ga4",
    kind: "articleViews",
    definitionVersion: 1,
    timeZone: "UTC",
    selector: {
      id: "simple-aws",
      propertyId: "123",
      language: "en",
      hostname: "newsletter.simpleaws.dev",
      articlePathPattern: "/p/[^/]+/?",
      timeZone: "UTC"
    }
  }, "2026-12", {
    now: new Date("2026-12-17T12:00:00.000Z"),
    readGoogleAccessToken: async () => "synthetic-token",
    fetch: async () => new Response(JSON.stringify({
      metricHeaders: [{ name: "screenPageViews", type: "TYPE_INTEGER" }],
      dimensionHeaders: [],
      rowCount: 1,
      rows: [{ metricValues: [{ value: "7" }] }],
      metadata: { timeZone: "UTC" }
    }), { status: 200, headers: { "content-type": "application/json" } })
  });
  assert.equal(report.rows.length, 0);
  assert.ok(report.observations.length > 0);
  assert.ok(report.observations.every((item) => item.metric === "article-views" && item.unit === "views"));
  assert.ok(report.observations.some((item) => item.period === "7d"));
});

test("refresh and backfill retain the imported verified-signups identity", () => {
  const source = "donde-aprendo-aws";
  const settings = { audienceHistory: { [source]: { signups: true } } };
  for (const requested of [null, source]) {
    const scopes = measurementScopes(settings, requested).filter(row => row.kind === "verified-signups");
    assert.equal(scopes.length, 1);
    assert.deepEqual(scopes[0].selector, { source, report: "verified-signups" });
  }
});

test("a cold transaction can encounter throttling while Aurora resumes", async () => {
  const failures = ["DatabaseResumingException", "ThrottlingException"];
  const client = { async send(command) {
    assert.equal(command.constructor.name, "BeginTransactionCommand");
    const name = failures.shift();
    if (name) throw Object.assign(new Error(), { name });
    return { transactionId: "ready" };
  } };
  const api = createProductionDataApi(productionEnv(), { client });
  assert.deepEqual(await api("BeginTransaction"), { transactionId: "ready" });
});

test("startup retries never replay a transaction, transport failure or interactive request", async () => {
  for (const [operation, params, name, options] of [
    ["CommitTransaction", { transactionId: "t" }, "ThrottlingException"],
    ["ExecuteStatement", { transactionId: "t" }, "DatabaseResumingException"],
    ["BeginTransaction", {}, "TimeoutError"],
    ["BeginTransaction", {}, "ThrottlingException", { abortSignal: new AbortController().signal }]
  ]) {
    let calls = 0;
    const failure = Object.assign(new Error(), { name });
    const client = { async send() { if (++calls === 1) throw failure; return {}; } };
    const api = createProductionDataApi(productionEnv(), { client });
    await assert.rejects(api(operation, params, options), error => error === failure);
    assert.equal(calls, 1);
  }
});
