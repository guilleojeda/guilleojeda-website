import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { CALCULATION_VERSION } from "../../infra/audience-calculation-version.mjs";
import { readArticleViewObservations } from "../../infra/audience-sql-forecast-observations.mjs";

// Operator-only Phase 4 acceptance. The local phase-3 runner supplies an
// isolated PostgreSQL Data API adapter. No AWS control-plane or provider call
// belongs in this test.
//
// RUN_AUDIENCE_MEASUREMENTS_ACCEPTANCE=1 node --test --test-concurrency=1 \
//   tests/operational/audience-sql-forecast.test.mjs
const enabled = process.env.RUN_AUDIENCE_MEASUREMENTS_ACCEPTANCE === "1";
const options = {
  skip: enabled ? false : "Set RUN_AUDIENCE_MEASUREMENTS_ACCEPTANCE=1 and use a disposable forecast database",
  timeout: 30 * 60 * 1000,
};

const databasePattern = /^audience_catalog_test_[a-z0-9_]+$/u;
const configRevision = "a".repeat(40);
const componentRevision = "c".repeat(40);
const staleRevision = "b".repeat(40);
const now = new Date("2027-01-05T12:00:00.000Z");
const zone = "America/Argentina/Cordoba";

function scope(surfaceId, kind, selector = {}, timeZone = zone, provider = "ga4") {
  return {
    surfaceId,
    provider,
    kind,
    definitionVersion: 1,
    timeZone,
    selector,
  };
}

function report(scopeValue, sliceKey, start, end, rows, coverage = [{ start, end, status: "complete" }]) {
  return {
    scope: scopeValue,
    sliceKey,
    start,
    end,
    observedAt: "2027-01-02T12:00:00.000Z",
    coverage,
    ...(["traffic", "outbound"].includes(scopeValue.kind) ? {
      qualifications: { instrumentation: [{ start, end, section: "/", reference: "verified-" + sliceKey, exhaustive: true }] },
    } : {}),
    rows,
  };
}

function days(start, endExclusive) {
  const result = [];
  for (let date = start; date < endExclusive;) {
    result.push(date);
    date = new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  }
  return result;
}

function catalogArtifact() {
  const article = (id, surface, title, language = "en") => ({
    id,
    type: "article",
    surface,
    language,
    title,
  });
  const activities = [
    article("article:personal-site:en", "personal-site", "Forecast fixture article"),
    article("article:caylent:en", "caylent", "Forecast fixture zero"),
    article("article:cloudy-things:en", "cloudy-things", "Forecast fixture incomplete and undated"),
    article("article:donde-aprendo-aws:es", "donde-aprendo-aws", "Phase 6 conditional Dónde article", "es"),
    article("article:aws-for-engineers:en", "aws-for-engineers", "Phase 6 conditional AWS article"),
    {
      id: "talk:forecast-fixture:prepared:in-person",
      type: "talk",
      surface: "talks",
      language: "en",
      title: "Forecast fixture talk",
      talkId: "forecast-fixture-talk",
      deliveryIds: ["forecast-fixture-delivery-a", "forecast-fixture-delivery-b"],
      mode: "in-person",
      prepared: true,
    },
    {
      id: "talk:forecast-fixture:new:in-person",
      type: "talk",
      surface: "talks",
      language: "en",
      title: "Forecast fixture talk",
      talkId: "forecast-fixture-talk",
      deliveryIds: ["forecast-fixture-delivery-a", "forecast-fixture-delivery-b"],
      mode: "in-person",
      prepared: false,
    },
    {
      id: "talk:forecast-fixture:mode-sample",
      type: "talk",
      surface: "talks",
      language: "en",
      title: "Forecast fixture talk, in person",
      talkId: "forecast-fixture-talk",
      mode: "in-person",
      prepared: false,
    },
    {
      id: "talk:forecast-fixture:online-sample",
      type: "talk",
      surface: "talks",
      language: "en",
      title: "Forecast fixture talk, online",
      talkId: "forecast-fixture-talk",
      deliveryId: "forecast-fixture-online",
      mode: "online",
      prepared: true,
    },
  ];
  const rate = (id, horizon, destination = "donde-aprendo-aws", source = "personal-site") => ({
    id,
    activityId: "article:personal-site:en",
    horizon,
    kind: "traffic-rate",
    source,
    destination,
    value: 0.2,
    inputUnit: "views",
    outputUnit: "clicks",
    evidence: "phase4-disposable-cohort",
  });
  return {
    revision: configRevision,
    previousRevision: null,
    sources: [
      { id: "personal-site", acquisition: "manual", language: null, selector: {
        propertyId: "424203315", hostname: "guilleojeda.com", timeZone: zone, recordedSince: "2025-12-31",
      } },
      { id: "caylent", acquisition: "manual", language: "en", selector: { propertyId: "424203315", hostname: "caylent.dev", timeZone: zone, recordedSince: "2026-01-01" } },
      { id: "cloudy-things", acquisition: "manual", language: "en", selector: { propertyId: "424203315", hostname: "cloudythings.dev", timeZone: zone, recordedSince: "2026-01-01" } },
      { id: "donde-aprendo-aws", acquisition: "manual", language: "es", selector: {
        propertyId: "424203315", hostname: "dondeaprendoaws.com", timeZone: zone,
        recordedSince: "2024-10-31",
      } },
      { id: "aws-for-engineers", acquisition: "manual", language: "en", selector: {
        propertyId: "424203315", hostname: "awsforengineers.com", timeZone: zone,
        recordedSince: "2024-10-31",
      } },
      { id: "talks", acquisition: "manual", language: null, selector: {} },
    ],
    references: {
      talks: [{ id: "forecast-fixture-talk", title: "Forecast fixture talk" },
        { id: "another-fixture-talk", title: "Another talk" }],
      deliveries: [
        { id: "forecast-fixture-delivery-a", talkId: "forecast-fixture-talk", status: "delivered", language: "en", delivery: { earliest: "2026-01-01", latest: "2026-01-01", mode: "in-person" } },
        { id: "forecast-fixture-delivery-b", talkId: "forecast-fixture-talk", status: "delivered", language: "en", delivery: { earliest: "2026-01-02", latest: "2026-01-02", mode: "in-person" } },
        { id: "forecast-fixture-online", talkId: "forecast-fixture-talk", status: "delivered", language: "en", delivery: { earliest: "2026-01-02", latest: "2026-01-02", mode: "online" } },
        { id: "another-fixture-delivery", talkId: "another-fixture-talk", status: "delivered", language: "en", delivery: { earliest: "2026-01-02", latest: "2026-01-02", mode: "in-person" } },
        { id: "another-fixture-unknown-mode", talkId: "another-fixture-talk", status: "delivered", language: "en", delivery: { earliest: "2026-01-02", latest: "2026-01-02" } },
      ],
      recordings: [],
      books: [],
      courses: [],
      activities,
      assumptions: [
        rate("forecast-rate-30", 30),
        rate("forecast-rate-365", 365),
        rate("forecast-rate-unobserved-30", 30, "meetup"),
        rate("forecast-rate-unobserved-365", 365, "meetup"),
        rate("forecast-rate-second-hop-30", 30, "hackernoon", "robot-runner"),
      ],
      effort: [
        { id: "forecast-effort-article", activityId: "article:personal-site:en", minutes: 60 },
      ],
    },
    measurement: {
      schemaVersion: 15,
      definitionVersion: 1,
      selectors: {
        "personal-site": { ga4: { propertyId: "424203315", hostname: "guilleojeda.com", timeZone: zone, recordedSince: "2025-12-31" } },
        caylent: { ga4: { propertyId: "424203315", hostname: "caylent.dev", timeZone: zone, recordedSince: "2026-01-01" } },
        "cloudy-things": { ga4: { propertyId: "424203315", hostname: "cloudythings.dev", timeZone: zone, recordedSince: "2026-01-01" } },
        "donde-aprendo-aws": { ga4: { propertyId: "424203315", hostname: "dondeaprendoaws.com", timeZone: zone, recordedSince: "2024-10-31" } },
        "aws-for-engineers": { ga4: { propertyId: "424203315", hostname: "awsforengineers.com", timeZone: zone, recordedSince: "2024-10-31" } },
      },
    },
  };
}

function staleArtifact() {
  return { ...catalogArtifact(), revision: staleRevision, previousRevision: null };
}

function componentArtifact() {
  const artifact = structuredClone(catalogArtifact());
  artifact.revision = componentRevision;
  artifact.previousRevision = configRevision;
  artifact.references.effort = [
    { id: "forecast-effort-article", activityId: "article:personal-site:en", minutes: 60 },
    { id: "phase6-effort-donde", activityId: "article:donde-aprendo-aws:es", minutes: 30 },
    { id: "phase6-effort-aws", activityId: "article:aws-for-engineers:en", minutes: 60 },
    { id: "forecast-effort-talk-prepared-a", activityId: "talk:forecast-fixture:prepared:in-person", talkId: "forecast-fixture-talk", deliveryId: "forecast-fixture-delivery-a", preparationMinutes: null, deliveryMinutes: 30, travelMinutes: 20, mode: "in-person" },
    { id: "forecast-effort-talk-prepared-b", activityId: "talk:forecast-fixture:prepared:in-person", talkId: "forecast-fixture-talk", deliveryId: "forecast-fixture-delivery-b", preparationMinutes: null, deliveryMinutes: 60, travelMinutes: 40, mode: "in-person" },
    { id: "forecast-effort-talk-new-preparation", activityId: "talk:forecast-fixture:new:in-person", talkId: "forecast-fixture-talk", deliveryId: null, preparationMinutes: 90, deliveryMinutes: null, travelMinutes: null, mode: "in-person" },
    { id: "forecast-effort-talk-new-a", activityId: "talk:forecast-fixture:new:in-person", talkId: "forecast-fixture-talk", deliveryId: "forecast-fixture-delivery-a", preparationMinutes: null, deliveryMinutes: 30, travelMinutes: 20, mode: "in-person" },
    { id: "forecast-effort-talk-new-b", activityId: "talk:forecast-fixture:new:in-person", talkId: "forecast-fixture-talk", deliveryId: "forecast-fixture-delivery-b", preparationMinutes: null, deliveryMinutes: 60, travelMinutes: 40, mode: "in-person" },
    { id: "forecast-effort-online", activityId: "talk:forecast-fixture:online-sample", talkId: "forecast-fixture-talk", deliveryId: "forecast-fixture-online", preparationMinutes: null, deliveryMinutes: 30, travelMinutes: 0, mode: "online" },
  ];
  return artifact;
}

function trafficRows() {
  const result = [];
  for (const [index, date] of days("2025-12-31", "2026-12-31").entries()) {
    const path = index < 5 ? "/fixture/article-old" : "/fixture/article";
    const views = index === 0 ? 10 : 5;
    result.push({ date, language: "en", path, views });
    result.push({ date, language: "en", path: "/fixture/article-b", views: 5 });
  }
  result.push({ date: "2026-12-31", language: "en", path: "/fixture/article", views: 999 });
  result.push({ date: "2026-12-31", language: "en", path: "/fixture/article-b", views: 999 });
  return result;
}

function outboundRows() {
  const result = [];
  for (const [index, date] of days("2025-12-31", "2026-12-31").entries()) {
    const path = index < 5 ? "/fixture/article-old" : "/fixture/article";
    result.push({ date, language: "en", path, destinationId: "donde-aprendo-aws", clicks: index === 0 ? 2 : 1 });
    result.push({ date, language: "en", path: "/fixture/article-b", destinationId: "donde-aprendo-aws", clicks: 1 });
    result.push({ date, language: "en", path, destinationId: "robot-runner", clicks: 1 });
  }
  result.push({ date: "2026-12-31", language: "en", path: "/fixture/article", destinationId: "donde-aprendo-aws", clicks: 999 });
  result.push({ date: "2026-12-31", language: "en", path: "/fixture/article-b", destinationId: "donde-aprendo-aws", clicks: 999 });
  return result;
}

function incompleteRows() {
  return days("2026-01-01", "2026-01-30").flatMap((date) => [
    { date, language: "en", path: "/fixture/incomplete", views: 3 },
    { date, language: "en", path: "/fixture/undated", views: 7 },
  ]);
}

// An archive corroborates the current URL and publication instant only.
// Instrumentation and ownership are independently attested for later pieces.
const sites = [
  ["donde-aprendo-aws", "es", "dondeaprendoaws.com", 1, 2],
  ["aws-for-engineers", "en", "awsforengineers.com", 0, 10],
];
const pieces = sites.flatMap(([sourceId, language, host]) => [
  ["strict", "2025-12-31"], ["zero", "2025-12-31"],
  ["conditional", "2024-11-01"], ["before-threshold", "2024-11-01T01:04:00.000Z"],
  ["pending", "2024-11-02"], ["changed", "2024-11-02"], ["outside", "2025-12-31"],
].map(([name, publishedAt]) => ({
  providerId: sourceId + "-" + name, title: sourceId + " " + name, sourceId, language,
  publishedAt, url: "https://" + host + (name === "outside" ? "/" : "/fixture/") + name, channel: "web",
})));

function phase6Reports([surface, language, hostname, measured, estimated]) {
  const traffic = [];
  for (const date of days("2024-10-31", "2025-11-02")) {
    if (date >= "2024-11-02") {
      traffic.push({ date, language, path: date < "2024-11-07" ? "/fixture/former" : "/fixture/changed", views: 101 });
    }
    for (const name of ["conditional", "before-threshold", "pending"]) {
      if (name === "conditional" && date < "2024-11-01" || name === "pending" && date < "2024-11-02") continue;
      traffic.push({ date, language, path: "/fixture/" + name, views: estimated });
    }
  }
  for (const date of days("2025-12-31", "2027-01-01")) {
    traffic.push({ date, language, path: "/fixture/strict", views: measured });
    // No daily rows for /zero. Only exhaustive coverage makes those zeros.
  }
  const clicks = days("2025-12-31", "2026-01-30").flatMap(date => [
    { date, language, path: "/fixture/strict", destinationId: "personal-site", clicks: 2 },
    { date, language, path: "/fixture/zero", destinationId: "robot-runner", clicks: 1 },
  ]);
  return [["traffic", "2024-10-31", "2027-01-01", traffic], ["outbound", "2025-12-31", "2026-01-30", clicks]]
    .map(([kind, start, end, rows]) => ({
      expectedReportRevision: null,
      report: {
        ...report(scope(surface, kind, { propertyId: "424203315", hostname }), surface + "-" + kind, start, end, rows),
        qualifications: { instrumentation: [{ start: "2025-12-31", end, section: "/fixture/",
          reference: "deployment-2025-12-31", exhaustive: true }] },
      },
    }));
}

function attendanceReports() {
  const attendanceScope = scope("talks", "observation", { source: "owner", metric: "talk-attendance" });
  const reportValue = report(attendanceScope, "forecast-attendance", "2026-01-01", "2026-01-03", [], [
    { start: "2026-01-01", end: "2026-01-03", status: "complete" },
  ]);
  const observations = [
    {
      id: "forecast-attendance-a",
      metric: "talk-attendance",
      value: 60,
      unit: "attendees",
      periodStart: null,
      periodEnd: null,
      asOf: null,
      observedAt: "2026-01-02T12:00:00.000Z",
      basis: "snapshot",
      deliveryIds: ["forecast-fixture-delivery-a"],
      provenance: { source: "phase4-disposable-cohort", reference: "talk-attendance-a" },
      coverage: "complete",
      report: { scope: attendanceScope, sliceKey: "forecast-attendance" },
    },
    {
      id: "forecast-attendance-b",
      metric: "talk-attendance",
      value: 120,
      unit: "attendees",
      periodStart: null,
      periodEnd: null,
      asOf: null,
      observedAt: "2026-01-03T12:00:00.000Z",
      basis: "snapshot",
      deliveryIds: ["forecast-fixture-delivery-b"],
      provenance: { source: "phase4-disposable-cohort", reference: "talk-attendance-b" },
      coverage: "complete",
      report: { scope: attendanceScope, sliceKey: "forecast-attendance" },
    },
  ];
  observations.push(
    { ...observations[1], id: "another-fixture-attendance", value: 600, deliveryIds: ["another-fixture-delivery"] },
    { ...observations[1], id: "another-fixture-attendance-unknown-mode", value: 130, deliveryIds: ["another-fixture-unknown-mode"] });
  return { report: reportValue, observations };
}

function event(query, method = "GET") {
  const rawQueryString = new URLSearchParams(query).toString();
  return {
    version: "2.0",
    routeKey: "$default",
    rawPath: "/api/audience/forecast",
    path: "/api/audience/forecast",
    rawQueryString,
    headers: { accept: "application/json" },
    queryStringParameters: query,
    requestContext: { http: { method, path: "/api/audience/forecast", protocol: "HTTP/1.1" } },
  };
}

function payload(response) {
  assert.equal(response.statusCode, 200, `forecast request should succeed: ${response.body}`);
  assert.match(response.headers["cache-control"], /private/);
  assert.match(response.headers["cache-control"], /no-store/);
  return JSON.parse(response.body);
}

function activityOf(value, id) {
  const activity = value.activities?.find((candidate) => candidate.id === id);
  assert.ok(activity, `forecast response must include ${id}`);
  return activity;
}

function resultOf(value, activityId, sort = "total") {
  const reference = value.rankings?.[sort]?.find((candidate) => candidate.activityId === activityId);
  assert.ok(reference, `forecast ranking must reference ${activityId}`);
  const result = value.results?.find((candidate) => candidate.resultId === reference.resultId);
  assert.ok(result, `forecast result must resolve ${reference.resultId}`);
  return result;
}

function queryFor({ horizon, surface = "personal-site", metric = "reach", language = "en", articleBasis }) {
  return { horizon: String(horizon), language, metric, sort: "total", surface,
    ...(articleBasis === undefined ? {} : { articleBasis }) };
}

test("F4 SQL forecast reads guarded config, closed cohorts, compatible branches, and talk evidence", options, async (t) => {
  assert.match(process.env.AUDIENCE_CATALOG_DATABASE ?? "", databasePattern,
    "use a dedicated local audience_catalog_test_* database; never run this proof against production");

  const catalog = await import("../../scripts/audience-catalog.mjs");
  const measurements = await import("../../scripts/audience-measurements.mjs");
  const dataApi = await catalog.createCatalogDataApi(process.env);
  const readApi = await catalog.createCatalogDataApi(process.env);
  const runCatalog = (command, api = dataApi) => catalog.runCatalog(command, { dataApi: api });
  const runMeasurements = (command, api = dataApi) => measurements.runAudienceMeasurements(command, { dataApi: api });

  await runCatalog({ action: "migrate" });
  await runMeasurements({ action: "migrate" });
  const before = await runCatalog({ action: "status" }, readApi);
  assert.equal(before.configRevision, null, "forecast fixture must start from a new catalog");

  const artifact = catalogArtifact();
  const configured = await runCatalog({
    action: "config",
    operationId: `f4-config-${randomUUID()}`,
    expectedConfigRevision: null,
    artifact,
  });
  assert.equal(configured.configRevision, configRevision);

  await assert.rejects(
    () => runCatalog({
      action: "config",
      operationId: `f4-stale-${randomUUID()}`,
      expectedConfigRevision: null,
      artifact: staleArtifact(),
    }),
    (error) => error.code === "config_revision_conflict",
    "a stale config revision is rejected before forecast data can be changed",
  );
  await assert.rejects(
    () => runCatalog({
      action: "config",
      operationId: `f4-replay-stale-${randomUUID()}`,
      expectedConfigRevision: configRevision,
      artifact: { ...artifact, previousRevision: configRevision },
    }),
    (error) => error.code === "stale_config",
    "a previously applied revision cannot be reactivated",
  );

  const configuredReadback = await runCatalog({ action: "status" }, readApi);
  const savedActivity = configuredReadback.references.activities.find(({ id }) => id === "article:personal-site:en");
  assert.deepEqual(
    { id: savedActivity.id, surface: savedActivity.surface, language: savedActivity.language, type: savedActivity.type },
    { id: "article:personal-site:en", surface: "personal-site", language: "en", type: "article" },
    "activity configuration is read back from SQL, not a test-local copy",
  );
  const savedRate = configuredReadback.references.assumptions.find(({ id }) => id === "forecast-rate-30");
  assert.deepEqual(
    { horizon: savedRate.horizon, value: savedRate.value, inputUnit: savedRate.inputUnit, outputUnit: savedRate.outputUnit },
    { horizon: 30, value: 0.2, inputUnit: "views", outputUnit: "clicks" },
    "owned forecast assumptions retain their horizon and compatible units",
  );
  const savedEffort = configuredReadback.references.effort.find(({ id }) => id === "forecast-effort-article");
  assert.equal(savedEffort.minutes, 60, "owned effort is read back from SQL");
  t.diagnostic(JSON.stringify({ configRevision, dataRevision: configuredReadback.dataRevision, fixture: "phase4-cohorts" }));

  const publications = new Map();
  for (const item of [
    {
      providerId: "forecast-article",
      title: "Forecast fixture article",
      sourceId: "personal-site",
      language: "en",
      publishedAt: "2026-01-01T01:30:00.000Z",
      url: "https://guilleojeda.com/fixture/article",
      aliases: ["https://guilleojeda.com/fixture/article-old"],
    },
    {
      providerId: "forecast-article-b",
      title: "Forecast fixture article B",
      sourceId: "personal-site",
      language: "en",
      publishedAt: "2026-01-01T01:30:00.000Z",
      url: "https://guilleojeda.com/fixture/article-b",
    },
    {
      providerId: "forecast-zero",
      title: "Forecast fixture zero",
      sourceId: "caylent",
      language: "en",
      publishedAt: "2026-01-01",
      url: "https://caylent.dev/p/fixture/zero",
    },
    {
      providerId: "forecast-incomplete",
      title: "Forecast fixture incomplete",
      sourceId: "cloudy-things",
      language: "en",
      publishedAt: "2026-01-01",
      url: "https://cloudythings.dev/p/fixture/incomplete",
    },
    {
      providerId: "forecast-undated",
      title: "Forecast fixture undated",
      sourceId: "cloudy-things",
      language: "en",
      publishedAt: null,
      url: "https://cloudythings.dev/p/fixture/undated",
    },
    ...pieces,
  ]) {
    await runCatalog({
      action: "add",
      operationId: `f4-publication-${item.providerId}-${randomUUID()}`,
      publication: item,
    });
    const readback = await runCatalog({ action: "get", sourceId: item.sourceId, providerId: item.providerId }, readApi);
    publications.set(item.providerId, readback.publication.id);
  }

  const attendance = attendanceReports();

  await runMeasurements({
    action: "import",
    operationId: `f4-import-${randomUUID()}`,
    expectedConfigRevision: configRevision,
    reports: [
      {
        report: report(scope("personal-site", "traffic", { propertyId: "424203315", hostname: "guilleojeda.com" }), "forecast-traffic", "2025-12-31", "2027-01-01", trafficRows()),
        expectedReportRevision: null,
      },
      {
        report: report(scope("personal-site", "outbound", { propertyId: "424203315", hostname: "guilleojeda.com" }), "forecast-outbound", "2025-12-31", "2027-01-01", outboundRows()),
        expectedReportRevision: null,
      },
      {
        report: report(scope("cloudy-things", "traffic", { propertyId: "424203315", hostname: "cloudythings.dev" }), "forecast-incomplete", "2026-01-01", "2026-01-31", incompleteRows(), [
          { start: "2026-01-01", end: "2026-01-30", status: "complete" },
        ]),
        expectedReportRevision: null,
      },
      {
        report: report(scope("caylent", "traffic", { propertyId: "424203315", hostname: "caylent.dev" }), "forecast-zero", "2026-01-01", "2027-01-01", []),
        expectedReportRevision: null,
      },
      ...sites.flatMap(phase6Reports),
      { report: attendance.report, expectedReportRevision: null },
    ],
    observations: attendance.observations,
    publicationPaths: [
      { surfaceId: "personal-site", path: "/fixture/article-old", publicationId: publications.get("forecast-article"), validStart: "2025-12-31", validEnd: "2026-01-05" },
      { surfaceId: "personal-site", path: "/fixture/article", publicationId: publications.get("forecast-article"), validStart: "2026-01-05", validEnd: "2027-01-01" },
      { surfaceId: "personal-site", path: "/fixture/article-b", publicationId: publications.get("forecast-article-b"), validStart: "2025-12-31", validEnd: "2027-01-01" },
      { surfaceId: "caylent", path: "/fixture/zero", publicationId: publications.get("forecast-zero"), validStart: "2026-01-01", validEnd: "2027-01-01" },
      { surfaceId: "cloudy-things", path: "/fixture/incomplete", publicationId: publications.get("forecast-incomplete"), validStart: "2026-01-01", validEnd: "2026-02-01" },
      { surfaceId: "cloudy-things", path: "/fixture/undated", publicationId: publications.get("forecast-undated"), validStart: "2026-01-01", validEnd: "2026-02-01" },
      ...pieces.filter(piece => piece.url.endsWith("/changed")).map(piece => ({
        surfaceId: piece.sourceId, path: "/fixture/former", publicationId: publications.get(piece.providerId),
        validStart: "2024-11-02", validEnd: "2024-11-07", provenance: { type: "deployment-manifest", reference: "former" },
      })),
      ...pieces.map(piece => {
        const path = new URL(piece.url).pathname;
        const confirmed = ["/fixture/strict", "/fixture/zero", "/outside"].includes(path);
        const provenance = confirmed ? { type: "deployment-manifest", reference: "deployment-2025-12-31" }
          : path === "/fixture/pending" ? { type: "listing", reference: "current-listing" }
          : { type: "archive", reference: "migration", url: piece.url, publishedAt: piece.publishedAt };
        return { surfaceId: piece.sourceId, path, publicationId: publications.get(piece.providerId),
          validStart: confirmed ? "2025-12-31" : null, validEnd: confirmed ? "2027-01-01" : null, provenance };
      }),
    ],
    selections: [],
  });

  const seededAttendance = await runMeasurements({ action: "get-observation", id: "forecast-attendance-b" }, readApi);
  assert.equal(seededAttendance.observation.value, 120, "the forecast fixture reads back an unselected attendance observation");
  const seededTraffic = await runMeasurements({ action: "get-report", scope: scope("personal-site", "traffic", { propertyId: "424203315", hostname: "guilleojeda.com" }), sliceKey: "forecast-traffic" }, readApi);
  assert.equal(seededTraffic.rows.length, trafficRows().length, "the complete cohort rows are readable before route execution");
  assert.equal(seededTraffic.coverage[0].status, "complete");

  // This is intentionally a real import of the future SQL reader. On the
  // baseline branch the dynamic import fails with ERR_MODULE_NOT_FOUND,
  // which is the expected missing-route/product signal. Do not replace it
  // with a test stub: the acceptance must exercise the delivered module.
  const forecast = await import(`../../infra/audience-sql-forecast.mjs?f4=${Date.now()}`);
  assert.equal(typeof forecast.createAudienceForecastHandler, "function",
    "infra/audience-sql-forecast.mjs must export createAudienceForecastHandler");
  await runCatalog({
    action: "config",
    operationId: `f4-components-${randomUUID()}`,
    expectedConfigRevision: configRevision,
    artifact: componentArtifact(),
  });
  const componentReadback = await runCatalog({ action: "status" }, readApi);
  assert.equal(componentReadback.configRevision, componentRevision);
  assert.equal(componentReadback.references.effort.find(({ id }) => id === "forecast-effort-talk-new-preparation").preparationMinutes, 90,
    "component effort is read back after the second verified revision");
  const handler = forecast.createAudienceForecastHandler({ dataApi: readApi, now: () => now,
    onError: (error) => t.diagnostic(error.message) });

  async function selectedPayload({ horizon, surface, language, activityId, articleBasis }) {
    const base = queryFor({ horizon, surface, metric: "reach", language, articleBasis });
    const summary = payload(await handler(event(base)));
    return payload(await handler(event({ ...base, activityId, configRevision: summary.versions.configRevision,
      dataRevision: String(summary.versions.dataRevision), calculationVersion: String(summary.versions.calculationVersion ?? CALCULATION_VERSION) })));
  }

  async function importPathWitnesses(publicationPaths) {
    const currentReport = await runMeasurements({ action: "get-report",
      scope: scope("donde-aprendo-aws", "traffic", { propertyId: "424203315", hostname: "dondeaprendoaws.com" }),
      sliceKey: "donde-aprendo-aws-traffic" }, readApi);
    assert.ok(currentReport.report, "path witness imports retain a real report revision");
    const currentCatalog = await runCatalog({ action: "status" }, readApi);
    return runMeasurements({ action: "import", operationId: `f6-path-witness-${randomUUID()}`,
      expectedConfigRevision: currentCatalog.configRevision, publicationPaths,
      reports: [{ report: { ...currentReport.report, rows: currentReport.rows, coverage: currentReport.coverage },
        expectedReportRevision: currentReport.report.revision }] });
  }

  async function importTrafficQualifications(qualifications) {
    const currentReport = await runMeasurements({ action: "get-report",
      scope: scope("donde-aprendo-aws", "traffic", { propertyId: "424203315", hostname: "dondeaprendoaws.com" }),
      sliceKey: "donde-aprendo-aws-traffic" }, readApi);
    assert.ok(currentReport.report, "qualification replacement retains a real report revision");
    const currentCatalog = await runCatalog({ action: "status" }, readApi);
    return runMeasurements({ action: "import", operationId: `f6-qualification-update-${randomUUID()}`,
      expectedConfigRevision: currentCatalog.configRevision,
      reports: [{ report: { ...currentReport.report, rows: currentReport.rows, coverage: currentReport.coverage, qualifications },
        expectedReportRevision: currentReport.report.revision }] });
  }

  // Phase 6 article contract: strict is the default and never treats the
  // continuity window as measured.  Estimated mode is an explicit private
  // what-if over raw traffic only, with route/date/coverage evidence.
  const phase6Query = ({ horizon, surface, language, articleBasis }) => event(queryFor({
    horizon, surface, articleBasis, metric: "reach", language,
  }));
  await t.test("strict samples include only measured zeros at both ages", async () => {
    const strictDonde30 = await selectedPayload({ horizon: 30, surface: "donde-aprendo-aws", language: "es",
      activityId: "article:donde-aprendo-aws:es" });
    const strictDondeArticle = activityOf(strictDonde30, "article:donde-aprendo-aws:es");
    assert.equal(strictDonde30.query.articleBasis ?? "strict", "strict");
    assert.equal(strictDondeArticle.baseline.value, 15,
      "strict Dónde baseline averages the measured 30-view cohort and covered zero");
    assert.equal(strictDondeArticle.baseline.sampleSize, 2);
    assert.deepEqual(strictDondeArticle.baseline.evidence.samples.map(({ value }) => value).sort((a, b) => a - b), [0, 30]);
    const strictDonde365 = await selectedPayload({ horizon: 365, surface: "donde-aprendo-aws", language: "es",
      activityId: "article:donde-aprendo-aws:es" });
    assert.equal(activityOf(strictDonde365, "article:donde-aprendo-aws:es").baseline.value, 182.5,
      "strict annual cohort uses the closed 365-day window, not a 30-day multiple");
  });

  await t.test("exhaustive destination coverage and zero denominators", async () => {
    const result = await selectedPayload({ horizon: 30, surface: "donde-aprendo-aws", language: "es",
      activityId: "article:donde-aprendo-aws:es" });
    const strictDondeArticle = activityOf(result, "article:donde-aprendo-aws:es");
    const strictDondeClicks = strictDondeArticle.baseline.evidence.outboundRates;
    assert.equal(strictDondeClicks.find(({ destination }) => destination === "personal-site")?.value, 2,
      "click rate uses the independent click numerator and matching view denominator");
    const sharedRate = strictDondeClicks.find(({ destination }) => destination === "robot-runner");
    assert.equal(sharedRate?.value, 1, "both articles have exhaustive destination coverage");
    assert.equal(sharedRate?.numerator, 30);
    assert.equal(sharedRate?.denominator, 30);
    const strictAws = await selectedPayload({ horizon: 30, surface: "aws-for-engineers", language: "en",
      activityId: "article:aws-for-engineers:en" });
    const zeroClickRate = activityOf(strictAws, "article:aws-for-engineers:en").baseline.evidence.outboundRates.find(({ destination }) => destination === "robot-runner");
    assert.equal(zeroClickRate?.value, null, "clicks on a zero-view article remain an unknown rate");
    assert.equal(zeroClickRate?.numerator, 30);
    assert.equal(zeroClickRate?.denominator, 0);
  });

  await t.test("a covered host and verified URL alone cannot prove a zero outside the instrumented section", async () => {
    const result = await selectedPayload({ horizon: 30, surface: "donde-aprendo-aws", language: "es",
      activityId: "article:donde-aprendo-aws:es" });
    const stats = activityOf(result, "article:donde-aprendo-aws:es").baseline.evidence;
    assert.ok(stats.exclusions.some(row => row.publicationId === publications.get("donde-aprendo-aws-outside")
      && /instrument|coverage/u.test(row.reason)));
  });

  await t.test("article statistics preserve sum, median and verified zero count", async () => {
    const result = payload(await handler(phase6Query({ horizon: 30, surface: "donde-aprendo-aws", language: "es" })));
    const stats = activityOf(result, "article:donde-aprendo-aws:es").baseline.evidence;
    assert.deepEqual([stats.sum, stats.median, stats.zeros], [30, 15, 1]);
  });

  await t.test("positive route witnesses preserve compatible archive estimates and only strictify a fully accredited window", async () => {
    const conditionalId = publications.get("donde-aprendo-aws-conditional");
    const before = await selectedPayload({ horizon: 30, surface: "donde-aprendo-aws", language: "es",
      activityId: "article:donde-aprendo-aws:es", articleBasis: "estimated" });
    const beforeArticle = activityOf(before, "article:donde-aprendo-aws:es");
    const beforeSample = beforeArticle.baseline.evidence.samples.find(({ publicationId }) => publicationId === conditionalId);
    assert.equal(beforeSample?.value, 60);
    assert.equal(beforeSample?.basis, "conditional");

    // AFE/deployment evidence after the 2025 cohort must not turn its
    // corroborated archive continuity into a changed or strict sample.
    await importPathWitnesses([{
        surfaceId: "donde-aprendo-aws", path: "/fixture/conditional", publicationId: conditionalId,
        validStart: "2026-10-27", validEnd: "2026-11-01",
        provenance: { type: "deployment-manifest", reference: "afe-positive-witness", url: "https://dondeaprendoaws.com/fixture/conditional" },
      }]);
    const afterFuture = await selectedPayload({ horizon: 30, surface: "donde-aprendo-aws", language: "es",
      activityId: "article:donde-aprendo-aws:es", articleBasis: "estimated" });
    const afterFutureArticle = activityOf(afterFuture, "article:donde-aprendo-aws:es");
    const afterFutureSample = afterFutureArticle.baseline.evidence.samples.find(({ publicationId }) => publicationId === conditionalId);
    assert.equal(afterFutureSample?.value, beforeSample?.value, "future same-URL evidence does not alter the older cohort value");
    assert.equal(afterFutureSample?.basis, "conditional", "a future witness does not accredit the older window");

    // Evidence covering only part of the window confirms those days while the
    // archive and complete host report supply the residual conditional days.
    await importPathWitnesses([{
        surfaceId: "donde-aprendo-aws", path: "/fixture/conditional", publicationId: conditionalId,
        validStart: "2024-11-10", validEnd: "2024-11-15",
        provenance: { type: "deployment-manifest", reference: "afe-partial-witness", url: "https://dondeaprendoaws.com/fixture/conditional" },
      }]);
    const afterPartial = await selectedPayload({ horizon: 30, surface: "donde-aprendo-aws", language: "es",
      activityId: "article:donde-aprendo-aws:es", articleBasis: "estimated" });
    const afterPartialArticle = activityOf(afterPartial, "article:donde-aprendo-aws:es");
    const afterPartialSample = afterPartialArticle.baseline.evidence.samples.find(({ publicationId }) => publicationId === conditionalId);
    assert.equal(afterPartialSample?.value, beforeSample?.value, "partial same-URL evidence keeps the full conditional cohort");
    assert.equal(afterPartialSample?.basis, "conditional", "residual archive days keep the conditional label");
    assert.equal(afterPartialArticle.baseline.value, beforeArticle.baseline.value);

    const strictAfterPartial = await selectedPayload({ horizon: 30, surface: "donde-aprendo-aws", language: "es",
      activityId: "article:donde-aprendo-aws:es" });
    assert.equal(activityOf(strictAfterPartial, "article:donde-aprendo-aws:es").baseline.value, 15,
      "partial finite evidence does not turn an unaccredited strict cohort into a sample");
  });

  await t.test("private estimates use only corroborated historical pieces and preserve strict results", async () => {
    const estimatedDonde30 = await selectedPayload({ horizon: 30, surface: "donde-aprendo-aws", language: "es",
      activityId: "article:donde-aprendo-aws:es", articleBasis: "estimated" });
    const estimatedDondeArticle = activityOf(estimatedDonde30, "article:donde-aprendo-aws:es");
    assert.equal(estimatedDonde30.query.articleBasis, "estimated");
    assert.equal(estimatedDondeArticle.baseline.value, 30,
      "estimated Dónde combines the conditional 60-view piece with the compatible strict 30/0 piece");
    assert.equal(estimatedDondeArticle.baseline.status, "estimated");
    assert.equal(estimatedDondeArticle.baseline.sampleSize, 3);
    assert.equal(estimatedDondeArticle.baseline.evidence.basis, "conditional");
    assert.equal(estimatedDondeArticle.baseline.evidence.activationDate, "2024-11-01");
    assert.ok(estimatedDondeArticle.baseline.evidence.samples.some(({ publicationId, basis }) =>
      publicationId === publications.get("donde-aprendo-aws-conditional") && basis === "conditional"));
    assert.deepEqual(estimatedDondeArticle.baseline.evidence.samples.map(({ value }) => value).sort((left, right) => left - right), [0, 30, 60]);
    assert.ok(estimatedDondeArticle.baseline.evidence.outboundRates.every(({ sampleSize }) => sampleSize === 2),
      "estimated click rates use only the compatible strict pieces");
    assert.ok(estimatedDondeArticle.baseline.evidence.exclusions.some(row =>
      row.publicationId === publications.get("donde-aprendo-aws-changed") && /path|route|alias|change/u.test(row.reason)));
    assert.ok(estimatedDondeArticle.baseline.evidence.exclusions.some(({ reason, contentId }) =>
      /threshold|history/u.test(reason) && contentId?.includes("before-threshold")));
    assert.ok(estimatedDondeArticle.baseline.evidence.exclusions.some(({ reason, contentId }) =>
      /path|attribution|ownership/u.test(reason) && contentId?.includes("pending")));

    const estimatedDonde365 = await selectedPayload({ horizon: 365, surface: "donde-aprendo-aws", language: "es",
      activityId: "article:donde-aprendo-aws:es", articleBasis: "estimated" });
    assert.equal(activityOf(estimatedDonde365, "article:donde-aprendo-aws:es").baseline.value, 365,
      "annual estimate combines its conditional piece with compatible strict evidence");

    const strictAll = payload(await handler(event(queryFor({ horizon: 30, surface: "all", language: "en" }))));
    const estimatedAll = payload(await handler(event(queryFor({ horizon: 30, surface: "all", language: "en", articleBasis: "estimated" }))));
    const strictRanking = strictAll.rankings.total.filter(({ activityId, rank }) => activityId.startsWith("article:") && rank !== null).map(({ activityId }) => activityId);
    const estimatedRanking = estimatedAll.rankings.total.filter(({ activityId, rank }) => activityId.startsWith("article:") && rank !== null).map(({ activityId }) => activityId);
    assert.ok(strictRanking.includes("article:aws-for-engineers:en"));
    assert.ok(estimatedRanking.includes("article:personal-site:en"));
    assert.equal(strictRanking[0], "article:personal-site:en",
      "strict comparison ranks the measured personal-site article above the smaller strict AWS cohort");
    assert.equal(estimatedRanking[0], "article:personal-site:en",
      "comparison ranking prefers compatible strict evidence and adds conditional pieces only where needed");
    assert.equal(activityOf(estimatedAll, "article:personal-site:en").baseline.value, 152.5,
      "switching article basis does not replace independent measured activity baselines");

    const estimatedAws = await selectedPayload({ horizon: 30, surface: "aws-for-engineers", language: "en",
      activityId: "article:aws-for-engineers:en", articleBasis: "estimated" });
    const estimatedAwsArticle = activityOf(estimatedAws, "article:aws-for-engineers:en");
    assert.equal(estimatedAwsArticle.baseline.value, 100,
      "estimated AWS combines the conditional 300-view piece with compatible strict zeros");
    assert.equal(estimatedAwsArticle.baseline.evidence.activationDate, "2024-11-01");
    const row = resultOf(estimatedAll, estimatedAwsArticle.id);
    assert.equal(row.status, "estimated");
    assert.equal(row.value, 100);
    assert.equal(row.perHour, row.value);

    for (const articleBasis of ["invalid", "strict", "estimated"]) {
      const response = await handler(event(queryFor({ horizon: 30, surface: "donde-aprendo-aws", metric: "reach", language: "es",
        articleBasis })));
      if (articleBasis === "invalid") assert.equal(response.statusCode, 400, "unknown article basis is rejected");
      else assert.equal(response.statusCode, 200, `article basis ${articleBasis} is accepted`);
    }
    const again = payload(await handler(phase6Query({ horizon: 30, surface: "donde-aprendo-aws", language: "es" })));
    assert.equal(activityOf(again, "article:donde-aprendo-aws:es").baseline.value, 15);
    assert.deepEqual(again.versions, estimatedDonde30.versions);
  });

  await t.test("a conditional view denominator labels its measured outbound rate and branch", async (t) => {
    const conditionalId = publications.get("aws-for-engineers-conditional");
    const conditionalReadback = await runCatalog({ action: "get", sourceId: "aws-for-engineers", providerId: "aws-for-engineers-conditional" }, readApi);
    const pendingPath = conditionalReadback.publication.publicationPaths.find(({ path }) => path === "/fixture/conditional");
    assert.ok(pendingPath && pendingPath.validStart === null && pendingPath.validEnd === null);
    const currentCatalog = await runCatalog({ action: "status" }, readApi);
    const trafficScope = scope("aws-for-engineers", "traffic", { propertyId: "424203315", hostname: "awsforengineers.com" });
    const trafficStored = await runMeasurements({ action: "get-report", scope: trafficScope, sliceKey: "aws-for-engineers-traffic" }, readApi);
    const conditionalTrafficRows = trafficStored.rows.map((row) => row.path === "/fixture/conditional" &&
      row.date >= "2024-11-01" && row.date < "2024-12-01" ? { ...row, views: 100 } : row);
    await runMeasurements({ action: "import", operationId: `f6-conditional-rate-path-${randomUUID()}`,
      expectedConfigRevision: currentCatalog.configRevision, pathCorrections: [{
        surfaceId: "aws-for-engineers", path: "/fixture/conditional", expectedRevision: pendingPath.revision,
        from: { publicationId: conditionalId, validStart: null, validEnd: null },
        to: { publicationId: conditionalId, validStart: "2024-11-01", validEnd: "2024-12-01",
          provenance: { type: "archive", reference: "conditional-rate-path", url: "https://awsforengineers.com/fixture/conditional", publishedAt: "2024-11-01" } },
      }], reports: [{ report: { ...trafficStored.report, rows: conditionalTrafficRows, coverage: trafficStored.coverage },
        expectedReportRevision: trafficStored.report.revision }] });
    const outboundScope = scope("aws-for-engineers", "outbound", { propertyId: "424203315", hostname: "awsforengineers.com" });
    const conditionalReport = report(outboundScope, "conditional-rate-outbound", "2024-11-01", "2024-12-01",
      days("2024-11-01", "2024-12-01").map((date) => ({ date, language: "en", path: "/fixture/conditional",
        destinationId: "conditional-destination", clicks: 10 })));
    conditionalReport.qualifications = { instrumentation: [{ start: "2024-11-01", end: "2024-12-01",
      section: "/fixture/conditional", reference: "conditional-rate-outbound", exhaustive: true }] };
    const currentCatalogAfterPath = await runCatalog({ action: "status" }, readApi);
    await runMeasurements({ action: "import", operationId: `f6-conditional-rate-${randomUUID()}`,
      expectedConfigRevision: currentCatalogAfterPath.configRevision, reports: [{ report: conditionalReport, expectedReportRevision: null }] });

    const strict = activityOf(await selectedPayload({ horizon: 30, surface: "aws-for-engineers", language: "en",
      activityId: "article:aws-for-engineers:en", articleBasis: "strict" }), "article:aws-for-engineers:en");
    const strictRate = strict.baseline.evidence.outboundRates.find(({ destination }) => destination === "conditional-destination");
    const separateClicks = strict.baseline.evidence.rateExclusions.find(row =>
      row.destination === "conditional-destination" && row.publicationId === conditionalId);
    assert.deepEqual([separateClicks?.knownValue, separateClicks?.unit], [300, "clicks"]);
    // The two strict pieces have exhaustive coverage and zero views and clicks for this destination.
    await t.test("only the strict pairs contribute to the undefined zero-denominator rate", () => {
      assert.deepEqual([strictRate?.status, strictRate?.value, strictRate?.sampleSize, strictRate?.denominator, strictRate?.numerator],
        ["unknown", null, 2, 0, 0]);
    });

    const estimated = activityOf(await selectedPayload({ horizon: 30, surface: "aws-for-engineers", language: "en",
      activityId: "article:aws-for-engineers:en", articleBasis: "estimated" }), "article:aws-for-engineers:en");
    const estimatedRate = estimated.baseline.evidence.outboundRates.find(({ destination }) => destination === "conditional-destination");
    assert.equal(estimatedRate?.value, 0.1);
    assert.equal(estimatedRate?.status, "estimated");
    assert.equal(estimatedRate?.basis, "conditional");
    assert.equal(estimatedRate?.source, "ga4");
    assert.equal(estimatedRate?.numerator, 300);
    assert.equal(estimatedRate?.denominator, 3000);
    const edge = estimated.forecast.edges.find(({ destination }) => destination === "conditional-destination");
    assert.equal(edge?.status, "estimated");
    assert.equal(edge?.basis, "conditional");
    assert.equal(edge?.rateStatus, "estimated");
    assert.equal(edge?.provenance?.kind, "automatic");
    assert.equal(edge?.measuredRate?.status, "estimated");

    const trafficAfterConditional = await runMeasurements({ action: "get-report", scope: trafficScope,
      sliceKey: "aws-for-engineers-traffic" }, readApi);
    const strictTrafficRows = trafficAfterConditional.rows.map((row) => row.path === "/fixture/strict" &&
      row.date >= "2025-12-31" && row.date < "2026-01-30" ? { ...row, views: 50 } : row);
    await runMeasurements({ action: "replace-report", operationId: `f6-conditional-rate-strict-views-${randomUUID()}`,
      expectedConfigRevision: currentCatalogAfterPath.configRevision, expectedReportRevision: trafficAfterConditional.report.revision,
      report: { ...trafficAfterConditional.report, rows: strictTrafficRows, coverage: trafficAfterConditional.coverage } });
    const strictBefore = await runMeasurements({ action: "get-report", scope: outboundScope,
      sliceKey: "aws-for-engineers-outbound" }, readApi);
    const strictRows = days("2025-12-31", "2026-01-30").map((date) => ({ date, language: "en", path: "/fixture/strict",
      destinationId: "conditional-destination", clicks: 5 }));
    const strictByDate = new Map(strictRows.map((row) => [row.date, row]));
    const expandedOutbound = { ...strictBefore.report,
      rows: strictBefore.rows.map((row) => row.path === "/fixture/strict" ? strictByDate.get(row.date) ?? row : row),
      coverage: strictBefore.coverage,
      qualifications: { ...strictBefore.report.qualifications, instrumentation: [
        { start: "2025-12-31", end: "2026-01-30", section: "/fixture/strict",
          reference: "conditional-rate-strict-outbound", exhaustive: true },
        { start: "2025-12-31", end: "2026-01-30", paths: ["/fixture/zero"],
          reference: "conditional-rate-strict-only", exhaustive: false },
      ] } };
    const mixedCatalog = await runCatalog({ action: "status" }, readApi);
    await runMeasurements({ action: "replace-report", operationId: `f6-conditional-rate-strict-clicks-${randomUUID()}`,
      expectedConfigRevision: mixedCatalog.configRevision, expectedReportRevision: strictBefore.report.revision,
      report: expandedOutbound });
    const mixed = activityOf(await selectedPayload({ horizon: 30, surface: "aws-for-engineers", language: "en",
      activityId: "article:aws-for-engineers:en", articleBasis: "estimated" }), "article:aws-for-engineers:en");
    const mixedRate = mixed.baseline.evidence.outboundRates.find(({ destination }) => destination === "conditional-destination");
    assert.equal(mixedRate?.status, "estimated");
    assert.equal(mixedRate?.numerator, 450);
    assert.equal(mixedRate?.denominator, 4500);

    const conditionalStored = await runMeasurements({ action: "get-report", scope: outboundScope,
      sliceKey: "conditional-rate-outbound" }, readApi);
    const nullRows = conditionalStored.rows.map((row, index) => index === 0 ? { ...row, clicks: null } : row);
    await runMeasurements({ action: "replace-report", operationId: `f6-conditional-rate-null-${randomUUID()}`,
      expectedConfigRevision: mixedCatalog.configRevision, expectedReportRevision: conditionalStored.report.revision,
      report: { ...conditionalStored.report, rows: nullRows, coverage: conditionalStored.coverage } });
    const nullEstimated = activityOf(await selectedPayload({ horizon: 30, surface: "aws-for-engineers", language: "en",
      activityId: "article:aws-for-engineers:en", articleBasis: "estimated" }), "article:aws-for-engineers:en");
    const nullRate = nullEstimated.baseline.evidence.outboundRates.find(({ destination }) => destination === "conditional-destination");
    assert.equal(nullRate?.status, "complete", "an explicit null removes only the conditional piece and leaves the strict denominator");
    assert.equal(nullRate?.sampleSize, 1);
    assert.equal(nullRate?.numerator, 150);
    assert.equal(nullRate?.denominator, 1500);
    assert.equal(Object.hasOwn(nullRate ?? {}, "basis"), false);
  });

  const thirty = await selectedPayload({ horizon: 30, surface: "personal-site", language: "en", activityId: "article:personal-site:en" });
  assert.ok(thirty.surfaces.includes("cloudy-things") && thirty.surfaces.includes("talks"),
    "the complete surface filter is independent of the current result's language or surface");
  const thirtyArticle = activityOf(thirty, "article:personal-site:en");
  assert.equal(thirtyArticle.baseline.value, 152.5, "30-day cohort averages two dated pieces through the effective alias path");
  assert.equal(thirtyArticle.baseline.sampleSize, 2, "both eligible publications remain independent cohort samples");
  assert.deepEqual((thirtyArticle.baseline.evidence?.samples ?? []).map(({ value }) => value).sort((a, b) => a - b), [150, 155]);
  assert.deepEqual(thirtyArticle.baseline.evidence.outboundRates.find(({ destination }) => destination === "meetup"), {
    destination: "meetup", value: 0, status: "complete", unit: "clicks-per-view", inputUnit: "views", outputUnit: "clicks",
    sampleSize: 2, numerator: 0, denominator: 305, source: "ga4", languageBases: [], languageBasis: "selection"
  }, "a configured destination with no outbound rows uses the common exhaustive denominator once");
  assert.equal(thirtyArticle.baseline.evidence.outboundRates.some(({ destination }) => destination === "hackernoon"), false,
    "a second-hop traffic-rate assumption does not create a direct root destination");
  assert.equal(resultOf(thirty, thirtyArticle.id).value, 152.5);
  assert.equal(resultOf(thirty, thirtyArticle.id).effortHours, 1, "article effort is read back in hours");
  const thirtyBranch = thirtyArticle.forecast.edges.find(({ destination }) => destination === "donde-aprendo-aws");
  assert.ok(thirtyBranch, "a compatible outbound branch is preserved");
  assert.equal(thirtyBranch.value, 30.5, "30-day outbound rate is 0.2 views to clicks");
  assert.equal(thirtyBranch.inputUnit, "views");
  assert.equal(thirtyBranch.outputUnit, "clicks");
  const observedBranch = thirtyArticle.forecast.edges.find(({ destination }) => destination === "robot-runner");
  assert.equal(observedBranch?.value, 15, "an observed branch uses its independent SQL numerator and denominator");
  assert.equal(observedBranch?.numerator, 30);
  assert.equal(observedBranch?.denominator, 305);
  assert.match(JSON.stringify(observedBranch?.provenance ?? observedBranch), /observed|ga4|fixture/iu);
  assert.equal(thirtyArticle.forecast.edges.some(({ destination }) => destination === "caylent"), false,
    "a destination with no compatible outbound evidence is not invented as a branch");

  const threeSixtyFive = await selectedPayload({ horizon: 365, surface: "personal-site", language: "en", activityId: "article:personal-site:en" });
  const annualArticle = activityOf(threeSixtyFive, "article:personal-site:en");
  assert.equal(annualArticle.baseline.value, 1827.5, "365-day cohort uses the closed local publication window");
  assert.deepEqual(annualArticle.baseline.evidence.outboundRates.find(({ destination }) => destination === "meetup"), {
    destination: "meetup", value: 0, status: "complete", unit: "clicks-per-view", inputUnit: "views", outputUnit: "clicks",
    sampleSize: 2, numerator: 0, denominator: 3655, source: "ga4", languageBases: [], languageBasis: "selection"
  }, "the annual configured destination reuses the same common denominator");
  assert.equal(resultOf(threeSixtyFive, annualArticle.id).value, 1827.5);
  assert.equal(annualArticle.forecast.edges.find(({ destination }) => destination === "donde-aprendo-aws")?.value, 365.5);

  const zeroPayload = payload(await handler(event(queryFor({ horizon: 30, surface: "caylent" }))));
  const zero = activityOf(zeroPayload, "article:caylent:en");
  assert.equal(zero.baseline.value, 0, "complete coverage with no facts is a closed measured zero");
  assert.equal(zero.baseline.status, "complete");
  assert.equal(resultOf(zeroPayload, zero.id).value, 0);

  for (const providerId of ["forecast-no-path", "forecast-undated-path"]) {
    await runCatalog({ action:"add", operationId:`f4-${providerId}-${randomUUID()}`, publication:{
      providerId, title:providerId, sourceId:"caylent", language:"en", publishedAt:"2026-01-01",
      url:`https://caylent.dev/p/fixture/${providerId}` } });
  }
  const undatedPath = await runCatalog({ action:"get", sourceId:"caylent", providerId:"forecast-undated-path" }, readApi);
  const zeroBefore = await runMeasurements({ action:"get-report",
    scope:scope("caylent", "traffic", { propertyId:"424203315", hostname:"caylent.dev" }), sliceKey:"forecast-zero" }, readApi);
  await runMeasurements({ action:"import", operationId:`f4-unknown-path-${randomUUID()}`, expectedConfigRevision:componentRevision,
    reports:[{ expectedReportRevision:zeroBefore.report.revision,
      report:report(scope("caylent", "traffic", { propertyId:"424203315", hostname:"caylent.dev" }),
        "forecast-zero", "2026-01-01", "2027-01-01", []) }],
    publicationPaths:[{ surfaceId:"caylent", path:"/p/fixture/forecast-undated-path", publicationId:undatedPath.publication.id }] });
  const verifiedZero = activityOf(await selectedPayload({ horizon: 30, surface: "caylent", language: "en", activityId: "article:caylent:en" }), "article:caylent:en");
  assert.equal(verifiedZero.baseline.value, 0);
  assert.equal(verifiedZero.baseline.sampleSize, 1, "only the verified route supplies a measured zero");
  for (const id of ["forecast-no-path", "forecast-undated-path"]) assert.ok(verifiedZero.baseline.evidence.exclusions.some(
    ({ contentId, reason }) => contentId?.endsWith(id) && /path|attribution/u.test(reason)), "route uncertainty is visible");

  {
    const excludedPayload = await selectedPayload({ horizon: 30, surface: "cloudy-things", language: "en", activityId: "article:cloudy-things:en" });
    const excluded = activityOf(excludedPayload, "article:cloudy-things:en");
    assert.equal(excluded.baseline.value, null, "incomplete and undated pieces cannot become forecast samples");
    assert.equal(excluded.baseline.status, "unknown");
    assert.match(JSON.stringify(excluded.baseline.evidence ?? excluded.baseline), /incomplete|undated|coverage|published|date/iu,
      "the excluded sample exposes why the cohort was excluded");
  }

  const talkPayload = payload(await handler(event(queryFor({ horizon: 30, surface: "talks" }))));
  const preparedTalk = activityOf(talkPayload, "talk:forecast-fixture:prepared:in-person");
  const newTalk = activityOf(talkPayload, "talk:forecast-fixture:new:in-person");
  assert.equal(preparedTalk.baseline.value, 180, "talk attendance sums the two delivery-specific observations once");
  assert.equal(newTalk.baseline.value, 180);
  assert.equal(resultOf(talkPayload, preparedTalk.id).effortHours, 2.5, "prepared talk excludes shared preparation");
  assert.equal(resultOf(talkPayload, newTalk.id).effortHours, 4, "new talk includes preparation and per-delivery effort");
  assert.equal(resultOf(talkPayload, newTalk.id).perHour, 45);
  const byTalkPayload = await selectedPayload({ horizon: 30, surface: "talks", language: "en",
    activityId: "talk:forecast-fixture:mode-sample" });
  const byTalk = activityOf(byTalkPayload, "talk:forecast-fixture:mode-sample");
  assert.equal(byTalk.baseline.value, 90, "a generic selection averages only deliveries that belong to its talk");
  assert.deepEqual(byTalk.baseline.evidence.samples.map(({ value }) => value).sort((a, b) => a - b), [60, 120]);
  assert.equal(byTalk.baseline.basis, "observed", "attendance baselines retain measured provenance");
  assert.equal(byTalkPayload.results.find(({ activityId, metric }) => activityId === byTalk.id && metric === "reach")?.basis, "observed",
    "canonical attendance results do not fall back to owner assumptions");
  const online = activityOf(talkPayload, "talk:forecast-fixture:online-sample");
  assert.equal(online.baseline.value, null, "online never borrows the in-person cohort");
  assert.equal(resultOf(talkPayload, online.id).effortHours, 0.5, "the online delivery has no travel time");
  for (const mode of ["in-person", "online"]) {
    const unknownMode = activityOf(await selectedPayload({ horizon: 30, surface: "talks", language: "en",
      activityId: `talk:another-fixture-unknown-mode:new:${mode}` }), `talk:another-fixture-unknown-mode:new:${mode}`);
    assert.equal(unknownMode.baseline.value, null, "an observation with no verified mode cannot supply a typed activity");
    assert.equal(unknownMode.baseline.evidence.exclusions[0]?.reason, "delivery-mode-unverified");
  }
  const modeObservation = await runMeasurements({ action:"get-observation", id:"another-fixture-attendance-unknown-mode" }, readApi);
  const observedModeReport = attendanceReports();
  observedModeReport.observations.at(-1).provenance = { source:"owner", facts:{ mode:"online" } };
  const attendanceReportBeforeMode = await runMeasurements({ action:"get-report", scope:observedModeReport.report.scope,
    sliceKey:observedModeReport.report.sliceKey }, readApi);
  await runMeasurements({ action:"import", operationId:`f4-attendance-mode-${randomUUID()}`,
    expectedConfigRevision:componentRevision,
    reports:[{ expectedReportRevision:attendanceReportBeforeMode.report.revision, report:observedModeReport.report }],
    observations:observedModeReport.observations });
  assert.equal((await runMeasurements({ action:"get-observation", id:modeObservation.observation.id }, readApi)).observation.value, 130);
  const modeForecast = payload(await handler(event(queryFor({ horizon:30, surface:"talks" }))));
  const verifiedOnline = activityOf(await selectedPayload({ horizon: 30, surface: "talks", language: "en",
    activityId: "talk:another-fixture-unknown-mode:new:online" }), "talk:another-fixture-unknown-mode:new:online");
  assert.equal(verifiedOnline.baseline.value, 130, "compatible observation provenance can establish a missing modality");
  assert.equal(verifiedOnline.baseline.evidence.samples[0]?.mode, "online");
  assert.equal(activityOf(modeForecast, "talk:another-fixture-unknown-mode:new:in-person").baseline.value, null);

  const attendanceBefore = await runMeasurements({ action: "get-observation", id: "forecast-attendance-b" }, readApi);
  await runMeasurements({
    action: "correct",
    operationId: `f4-correct-${randomUUID()}`,
    expectedConfigRevision: componentRevision,
    observationId: "forecast-attendance-b",
    expectedRevision: attendanceBefore.observation.revision,
    value: 115,
    provenance: { source: "owner", reference: "phase4-correction" },
  });
  const correctedTalkPayload = payload(await handler(event(queryFor({ horizon: 30, surface: "talks" }))));
  const correctedTalk = activityOf(correctedTalkPayload, newTalk.id);
  assert.equal(correctedTalk.baseline.value, 175, "the unchanged query sees the corrected observation");
  assert.equal(resultOf(correctedTalkPayload, newTalk.id).value, 175);
  assert.equal(resultOf(correctedTalkPayload, newTalk.id).effortHours, 4, "correction changes reach and comparison, not effort");
  assert.equal(resultOf(correctedTalkPayload, newTalk.id).perHour, 43.75);
  const collective = attendanceReports();
  for (const observation of collective.observations.slice(0, 2)) {
    const previous = await runMeasurements({ action:"get-observation", id:observation.id }, readApi);
    await runMeasurements({ action:"retire", operationId:`f4-retire-${randomUUID()}`, expectedConfigRevision:componentRevision,
      observationId:observation.id, expectedRevision:previous.observation.revision });
  }
  const oldAttendanceReport = await runMeasurements({ action:"get-report", scope:collective.report.scope,
    sliceKey:collective.report.sliceKey }, readApi);
  await runMeasurements({ action:"import", operationId:`f4-collective-${randomUUID()}`, expectedConfigRevision:componentRevision,
    reports:[{ expectedReportRevision:oldAttendanceReport.report.revision, report:collective.report }],
    observations:[{
      ...collective.observations[1], id:"forecast-attendance-collective", value:180,
      deliveryIds:["forecast-fixture-delivery-a", "forecast-fixture-delivery-b"]
    }] });
  const collectiveTalk = activityOf(await selectedPayload({ horizon: 30, surface: "talks", language: "en", activityId: newTalk.id }), newTalk.id);
  assert.equal(collectiveTalk.baseline.value, null, "a collective observation cannot provide individual samples");
  assert.equal(collectiveTalk.baseline.sampleSize, 0);
  assert.equal(collectiveTalk.baseline.evidence.exclusions.filter(({ reason }) => reason === "collective-attendance").length, 2);

  const articleQuery = event(queryFor({ horizon: 30 }));
  const articleId = "article:personal-site:en";
  const changedRevision = "d".repeat(40);
  const changedConfig = componentArtifact();
  Object.assign(changedConfig, { revision: changedRevision, previousRevision: componentRevision });
  changedConfig.references.assumptions.find(({ id }) => id === "forecast-rate-30").value = 0.5;
  changedConfig.references.effort.find(({ id }) => id === "forecast-effort-article").minutes = 30;

  const invalidConfig = structuredClone(changedConfig);
  invalidConfig.references.assumptions.push({ id: "forecast-invalid-conversion", activityId: articleId,
    horizon: 30, kind: "conversion-rate", destination: "robot-runner", value: 1.5,
    inputUnit: "people", outputUnit: "accounts" });
  await assert.rejects(() => runCatalog({ action: "config", operationId: `f4-invalid-${randomUUID()}`,
    expectedConfigRevision: componentRevision, artifact: invalidConfig }), { code: "invalid_config" });
  const afterRejectedConfig = payload(await handler(articleQuery));
  assert.equal(afterRejectedConfig.versions.configRevision, componentRevision);
  assert.equal(activityOf(afterRejectedConfig, articleId).baseline.value, 152.5);

  async function readAcross(change) {
    let stateRead;
    let release;
    const stateReady = new Promise((resolve) => { stateRead = resolve; });
    const released = new Promise((resolve) => { release = resolve; });
    const handlerWithPause = forecast.createAudienceForecastHandler({ now: () => now,
      dataApi: async (operation, input, sdkOptions) => {
        const result = await readApi(operation, input, sdkOptions);
        if (operation === "ExecuteStatement" && /SELECT config_revision, data_revision FROM/u.test(input.sql)) {
          stateRead();
          await released;
        }
        return result;
      }
    });
    const result = handlerWithPause(articleQuery);
    try {
      await Promise.race([stateReady, result.then((response) => { throw new Error(`Forecast did not read its snapshot: ${response.statusCode}`); })]);
      await change();
    } finally {
      release();
    }
    return [payload(await result), payload(await handler(articleQuery))];
  }

  const [inFlightConfig, afterConfig] = await readAcross(() => runCatalog({ action: "config",
    operationId: `f4-valid-${randomUUID()}`, expectedConfigRevision: componentRevision, artifact: changedConfig }));
  assert.equal(inFlightConfig.versions.configRevision, componentRevision);
  assert.equal(afterConfig.versions.configRevision, changedRevision);
  function forecastValues(result) {
    const activity = activityOf(result, articleId);
    return { base: activity.baseline.value,
      clicks: activity.forecast.edges.find(({ destination }) => destination === "donde-aprendo-aws").value,
      evidenceDenominator: activity.forecast.edges.find(({ destination }) => destination === "robot-runner").denominator,
      perHour: resultOf(result, articleId, "per-hour").perHour };
  }
  assert.deepEqual(forecastValues(inFlightConfig), { base:152.5, clicks:30.5, evidenceDenominator:305, perHour:152.5 });
  assert.deepEqual(forecastValues(afterConfig), { base:152.5, clicks:76.25, evidenceDenominator:305, perHour:305 });

  const trafficScope = scope("personal-site", "traffic", { propertyId: "424203315", hostname: "guilleojeda.com" });
  const trafficBefore = await runMeasurements({ action: "get-report", scope: trafficScope, sliceKey: "forecast-traffic" }, readApi);
  const [inFlightReport, afterReport] = await readAcross(() => runMeasurements({ action: "replace-report",
    operationId: `f4-replace-${randomUUID()}`, expectedConfigRevision: changedRevision, expectedReportRevision: trafficBefore.report.revision,
    report: report(trafficScope, "forecast-traffic", "2025-12-31", "2026-01-01", [
      { date: "2025-12-31", language: "en", path: "/fixture/article-old", views: 50 },
      { date: "2025-12-31", language: "en", path: "/fixture/article-b", views: 5 },
    ]) }));
  assert.deepEqual(inFlightReport.versions, afterConfig.versions);
  assert.equal(afterReport.versions.configRevision, changedRevision);
  assert.ok(afterReport.versions.dataRevision > inFlightReport.versions.dataRevision);
  assert.deepEqual(forecastValues(inFlightReport), { base:152.5, clicks:76.25, evidenceDenominator:305, perHour:305 });
  assert.deepEqual(forecastValues(afterReport), { base:172.5, clicks:86.25, evidenceDenominator:345, perHour:345 });

  const inboundScope = scope("caylent", "inbound", { propertyId:"424203315", hostname:"caylent.dev" });
  await runMeasurements({ action:"replace-report", operationId:`f4-inbound-${randomUUID()}`,
    expectedConfigRevision:changedRevision, expectedReportRevision:null,
    report:report(inboundScope, "forecast-inbound-gap", "2025-12-31", "2026-01-05", [
      { date:"2026-01-03", language:"en", path:"/landing", sourceId:"personal-site", sessions:7 },
    ]) });
  const afterArrival = activityOf(await selectedPayload({ horizon: 30, surface: "personal-site", language: "en", activityId: articleId }), articleId);
  const arrival = afterArrival.baseline.evidence.arrivals.find(({ destination }) => destination === "caylent");
  assert.equal(arrival.value, 7, "overlapping source cohort windows count the same inbound day only once");
  assert.equal(arrival.unit, "sessions");
  assert.equal(arrival.completeDays, 5);
  assert.equal(arrival.unknownDays, 25, "missing report days remain in the requested window as unknown");
  assert.equal(arrival.status, "partial");
  assert.equal(afterArrival.forecast.edges.some(({ destination }) => destination === "caylent"), false,
    "a destination's arrivals do not identify a referring publication and cannot become a forecast rate");

  await t.test("arrival context keeps disjoint admitted windows and independent source/destination zones", async () => {
    const { forecastInputsFromCatalog } = await import("../../infra/audience-catalog-validation.mjs");
    const { readForecastArrivals } = await import("../../infra/audience-sql-forecast-arrivals.mjs");
    const stored = await runMeasurements({ action: "get-report", scope: inboundScope, sliceKey: "forecast-inbound-gap" }, readApi);
    const broadReport = { ...stored.report, start: "2026-01-01", end: "2026-05-01", rows: [
      { date: "2026-01-03", language: "en", languageBasis: "native", path: "/landing", sourceId: "personal-site", sessions: 7 },
      { date: "2026-01-03", language: "en", languageBasis: "path", path: "/landing-other", sourceId: "personal-site", sessions: null },
      { date: "2026-03-05", language: "en", path: "/landing", sourceId: "personal-site", sessions: 0 },
      { date: "2026-04-01", language: "en", path: "/landing", sourceId: "personal-site", sessions: 0 },
    ], coverage: [{ start: "2026-01-01", end: "2026-05-01", status: "complete" }] };
    await runMeasurements({ action: "replace-report", operationId: `arrival-context-${randomUUID()}`,
      expectedConfigRevision: changedRevision, expectedReportRevision: stored.report.revision, report: broadReport });
    try {
      const component = componentArtifact();
      const { configuration: configured } = forecastInputsFromCatalog(component.references, component.sources, component.measurement);
      const configuration = structuredClone(configured);
      configuration.ga4Selections["personal-site"].timeZone = "UTC";
      const read = async (sql, parameters) => {
        const response = await readApi("ExecuteStatement", { sql, parameters, includeResultMetadata: false });
        const value = (cell) => cell?.isNull ? null : cell?.stringValue ?? cell?.longValue ?? cell?.doubleValue ?? cell?.booleanValue ?? null;
        return (response.records ?? []).map((row) => row.map(value));
      };
      const arrivals = await readForecastArrivals({
        read,
        table: (name) => `"audience_catalog"."${name}"`,
        activities: [{ id: articleId, type: "article", surface: "personal-site", language: "en" }],
        configuration,
        horizon: 30,
        windows: [
          { activityId: articleId, source: "personal-site", language: "en", start: "2026-01-01", end: "2026-01-31" },
          { activityId: articleId, source: "personal-site", language: "en", start: "2026-03-01", end: "2026-03-31" },
          { activityId: articleId, source: "personal-site", language: "en", start: "2026-03-15", end: "2026-04-14" },
        ],
      });
      const arrival = arrivals.get(articleId).get("caylent");
      assert.deepEqual({ value: arrival.value, status: arrival.status, quantityStatus: arrival.quantityStatus, coverage: arrival.coverage },
        { value: 7, status: "partial", quantityStatus: "partial", coverage: "complete" });
      assert.deepEqual({ timeZone: arrival.timeZone, windowTimeZone: arrival.windowTimeZone,
        languageRole: arrival.languageRole, languageBases: arrival.languageBases, languageBasis: arrival.languageBasis,
        population: arrival.population, period: arrival.period }, {
        timeZone: "America/Cordoba",
        windowTimeZone: "UTC",
        languageRole: "landing-content",
        languageBases: ["legacy", "native", "path"],
        languageBasis: "mixed",
        population: { kind: "destination-referral-sessions", source: "personal-site", destination: "caylent", referringArticle: "unidentified" },
        period: { intervals: [{ start: "2026-01-01", endExclusive: "2026-01-31" }, { start: "2026-03-01", endExclusive: "2026-04-14" }] },
      });
    } finally {
      const current = await runMeasurements({ action: "get-report", scope: inboundScope, sliceKey: "forecast-inbound-gap" }, readApi);
      await runMeasurements({ action: "replace-report", operationId: `arrival-context-restore-${randomUUID()}`,
        expectedConfigRevision: changedRevision, expectedReportRevision: current.report.revision,
        report: { ...stored.report, start: "2025-12-31", end: "2026-05-01", rows: stored.rows,
          coverage: [{ start: "2025-12-31", end: "2026-01-05", status: "complete" }] } });
    }
  });

  await t.test("a domain alias keeps destination arrivals in the existing forecast evidence", async () => {
    const stored = await runMeasurements({ action: "get-report", scope: inboundScope, sliceKey: "forecast-inbound-gap" }, readApi);
    await runMeasurements({ action: "replace-report", operationId: `history-alias-in-${randomUUID()}`,
      expectedConfigRevision: changedRevision, expectedReportRevision: stored.report.revision,
      report: report(inboundScope, "forecast-inbound-gap", "2025-12-31", "2026-01-05", [
        { date: "2026-01-03", language: "en", path: "/landing", sourceId: "personal-site", sessions: 2 },
        { date: "2026-01-03", language: "en", path: "/another", sourceId: "guilleojeda.com", sessions: 5 }
      ]) });
    const updated = activityOf(await selectedPayload({ horizon: 30, surface: "personal-site", language: "en", activityId: articleId }), articleId);
    const destinations = updated.baseline.evidence.arrivals.filter((item) => item.destination === "caylent");
    assert.equal(destinations.length, 1);
    assert.equal(destinations[0].value, 7);
    assert.equal(destinations[0].status, "partial");
    assert.ok(!updated.forecast.edges.some((item) => item.destination === "caylent"),
      "identifying a referring site still does not identify a referring publication");
  });

  await t.test("arrival SQL preserves raw language witnesses and capture coverage", async () => {
    const replaceInbound = async (rows, captureStatus) => {
      const stored = await runMeasurements({ action: "get-report", scope: inboundScope, sliceKey: "forecast-inbound-gap" }, readApi);
      return runMeasurements({ action: "replace-report", operationId: `arrival-witness-${randomUUID()}`,
        expectedConfigRevision: changedRevision, expectedReportRevision: stored.report.revision,
        report: report(inboundScope, "forecast-inbound-gap", "2025-12-31", "2026-01-30", rows,
          [{ start: "2025-12-31", end: "2026-01-30", status: captureStatus }]) });
    };
    const arrivalFor = async () => activityOf(await selectedPayload({ horizon: 30, surface: "personal-site", language: "en", activityId: articleId }), articleId)
      .baseline.evidence.arrivals.find(({ destination }) => destination === "caylent");

    await replaceInbound([
      { date: "2026-01-03", language: "en", path: "/landing", sourceId: "personal-site", sessions: 2 },
      { date: "2026-01-03", language: "en", path: "/another", sourceId: "guilleojeda.com", sessions: 3 },
      { date: "2026-01-03", language: "en", path: "/third", sourceId: "www.guilleojeda.com", sessions: 2 },
      { date: "2026-01-03", language: "unassigned", path: "/landing", sourceId: "personal-site", sessions: 1 },
    ], "complete");
    let arrival = await arrivalFor();
    assert.deepEqual({ value: arrival.value, status: arrival.status, quantityStatus: arrival.quantityStatus, coverage: arrival.coverage },
      { value: 7, status: "partial", quantityStatus: "partial", coverage: "complete" },
      "complete capture keeps the EN subtotal while unassigned positive evidence remains partial");

    await replaceInbound([
      { date: "2026-01-03", language: "en", path: "/landing", sourceId: "personal-site", sessions: 0 },
      { date: "2026-01-03", language: "en", path: "/another", sourceId: "personal-site", sessions: null },
      { date: "2026-01-03", language: "en", path: "/third", sourceId: "personal-site", sessions: 7 },
    ], "complete");
    arrival = await arrivalFor();
    assert.deepEqual({ value: arrival.value, status: arrival.status, quantityStatus: arrival.quantityStatus, coverage: arrival.coverage },
      { value: 7, status: "partial", quantityStatus: "partial", coverage: "complete" },
      "selected zero, null, and positive rows retain the positive subtotal and null witness");

    await replaceInbound([{ date: "2026-01-03", language: "en", path: "/landing", sourceId: "personal-site", sessions: 7 }], "unknown");
    arrival = await arrivalFor();
    assert.deepEqual({ value: arrival.value, status: arrival.status, quantityStatus: arrival.quantityStatus, coverage: arrival.coverage },
      { value: 7, status: "partial", quantityStatus: "partial", coverage: "unknown" },
      "unknown capture does not erase a known positive subtotal");

    await replaceInbound([], "partial");
    arrival = await arrivalFor();
    assert.deepEqual({ value: arrival.value, status: arrival.status, quantityStatus: arrival.quantityStatus, coverage: arrival.coverage },
      { value: null, status: "unknown", quantityStatus: "unknown", coverage: "partial" },
      "partial capture never turns absence into a zero");

    await replaceInbound([{ date: "2026-01-03", language: "en", path: "/landing", sourceId: "personal-site", sessions: 0 }], "complete");
    arrival = await arrivalFor();
    assert.deepEqual({ value: arrival.value, status: arrival.status, quantityStatus: arrival.quantityStatus, coverage: arrival.coverage },
      { value: 0, status: "complete", quantityStatus: "complete", coverage: "complete" },
      "a selected complete raw zero remains a measured zero");
  });

  await t.test("a click destination alias shares one observed numerator and one denominator", async () => {
    const outboundScope = scope("personal-site", "outbound", { propertyId: "424203315", hostname: "guilleojeda.com" });
    const stored = await runMeasurements({ action: "get-report", scope: outboundScope, sliceKey: "forecast-outbound" }, readApi);
    const clicks = outboundRows();
    for (const row of clicks) {
      if (row.destinationId === "robot-runner" && row.date === "2026-01-03") row.destinationId = "robotrunner.io";
    }
    await runMeasurements({ action: "replace-report", operationId: `history-alias-out-${randomUUID()}`,
      expectedConfigRevision: changedRevision, expectedReportRevision: stored.report.revision,
      report: report(outboundScope, "forecast-outbound", "2025-12-31", "2027-01-01", clicks) });
    const updated = activityOf(await selectedPayload({ horizon: 30, surface: "personal-site", language: "en", activityId: articleId }), articleId);
    const rates = updated.baseline.evidence.outboundRates.filter((row) =>
      ["robot-runner", "robotrunner.io"].includes(row.destination));
    assert.deepEqual(rates.map((item) => [item.destination, item.numerator, item.denominator]),
      [["robot-runner", 30, 345]]);
    assert.deepEqual(updated.forecast.edges.filter((item) => ["robot-runner", "robotrunner.io"].includes(item.destination))
      .map((item) => [item.destination, item.value]), [["robot-runner", 15]]);
  });

  await t.test("an explicit null under a destination alias removes one population member only", async () => {
    const outboundScope = scope("personal-site", "outbound", { propertyId: "424203315", hostname: "guilleojeda.com" });
    const stored = await runMeasurements({ action: "get-report", scope: outboundScope, sliceKey: "forecast-outbound" }, readApi);
    const clicks = outboundRows();
    for (const row of clicks) {
      if (row.destinationId === "robot-runner" && row.date === "2026-01-03") {
        row.destinationId = "robotrunner.io";
        row.clicks = null;
      }
    }
    await runMeasurements({ action: "replace-report", operationId: `history-alias-null-${randomUUID()}`,
      expectedConfigRevision: changedRevision, expectedReportRevision: stored.report.revision,
      report: report(outboundScope, "forecast-outbound", "2025-12-31", "2027-01-01", clicks) });
    const updated = activityOf(await selectedPayload({ horizon: 30, surface: "personal-site", language: "en", activityId: articleId }), articleId);
    const rate = updated.baseline.evidence.outboundRates.find(({ destination }) => destination === "robot-runner");
    assert.equal(rate?.sampleSize, 1, "one explicit null removes only its publication from the destination denominator");
    assert.equal(rate?.denominator, 150, "the remaining publication contributes its own views once");
    assert.equal(rate?.numerator, 0);
    assert.equal(rate?.value, 0);
    assert.ok(updated.baseline.evidence.rateExclusions?.some(({ destination, reason }) => destination === "robot-runner" && reason === "mismatched-coverage"));
  });

  const languageScope = scope("caylent", "traffic", { propertyId: "424203315", hostname: "caylent.dev" });
  const reusedPath = "/fixture/shared-path";
  const cutPaths = [];
  for (const [id, language, date, path, start, end] of [
    ["language-en", "en", "2025-01-01", "/fixture/language-en", "2025-01-01", "2025-12-31"],
    ["language-es", "es", "2026-01-01", "/fixture/language-es", "2026-01-01", "2026-12-31"],
    ["reuse-first", "es", "2026-02-01", reusedPath, "2026-02-01", "2026-02-20"],
    ["reuse-second", "es", "2026-05-01", reusedPath, "2026-05-01", "2026-05-31"],
  ]) {
    // Distinct canonical URLs are necessary for two publications to own the same
    // analytics path at different times. The path history carries that identity.
    await runCatalog({ action: "add", operationId: `f4-${id}-${randomUUID()}`, publication: {
      providerId:id, title:id, sourceId:"caylent", language, publishedAt:date, url:`https://caylent.dev/canonical/${id}`
    } });
    const { publication } = await runCatalog({ action:"get", sourceId:"caylent", providerId:id }, readApi);
    cutPaths.push({ surfaceId:"caylent", path, publicationId:publication.id, validStart:start, validEnd:end });
    if (id === "reuse-first") cutPaths.push({ surfaceId:"caylent", path:"/canonical/reuse-first",
      publicationId:publication.id, validStart:end, validEnd:"2026-03-03" });
  }
  const trafficControl = report(languageScope, "forecast-flows", "2025-01-01", "2027-01-01", [
    { date:"2025-01-15", language:"en", path:"/fixture/language-en", views:90 },
    { date:"2026-01-15", language:"es", path:"/fixture/language-es", views:30 },
    { date:"2026-01-15", language:"en", path:"/fixture/language-es", views:900 },
    { date:"2026-02-15", language:"es", path:reusedPath, views:10 },
    { date:"2026-02-25", language:"es", path:reusedPath, views:999 },
    { date:"2026-05-15", language:"es", path:reusedPath, views:30 },
  ], [
    { start:"2025-01-01", end:"2025-12-31", status:"complete" },
    { start:"2025-12-31", end:"2026-01-01", status:"partial", reason:"fixture-open-last-day" },
    { start:"2026-01-01", end:"2027-01-01", status:"complete" },
  ]);
  const languageConfig = structuredClone(changedConfig);
  languageConfig.revision = "e".repeat(40);
  languageConfig.previousRevision = changedRevision;
  languageConfig.measurement.selectors.caylent.ga4.recordedSince = "2025-01-01";
  languageConfig.sources.find(({ id }) => id === "caylent").selector.recordedSince = "2025-01-01";
  await runCatalog({ action:"config", operationId:`f4-case-config-${randomUUID()}`,
    expectedConfigRevision:changedRevision, artifact:languageConfig });
  const previousCaylent = await runMeasurements({ action:"get-report", scope:languageScope, sliceKey:"forecast-zero" }, readApi);
  await runMeasurements({ action:"import", operationId:`f4-language-paths-${randomUUID()}`, expectedConfigRevision:languageConfig.revision,
    publicationPaths:cutPaths, reports:[{ expectedReportRevision:previousCaylent.report.revision,
      report:{ ...trafficControl, sliceKey:"forecast-zero" } }] });
  const readCaylent = async (horizon, language) => selectedPayload({ horizon, surface: "caylent", language,
    activityId: `article:caylent:${language}` });
  const english = await readCaylent(30, "en");
  const spanish = await readCaylent(30, "es");
  const bothEn = await readCaylent(30, "en");
  const bothEs = await readCaylent(30, "es");
  assert.ok(english.activities.every(({ language }) => language === "en"));
  assert.ok(spanish.activities.every(({ language }) => language === "es"));
  const samples = (result, language) => activityOf(result, `article:caylent:${language}`).baseline.evidence.samples;
  const fixtureSamples = (list, ids) => list.filter(({ contentId }) => ids.some((id) => contentId?.includes(id))).map(({ value }) => value).sort((a,b) => a-b);
  t.diagnostic(JSON.stringify({ english: activityOf(english, "article:caylent:en").baseline,
    spanish: activityOf(spanish, "article:caylent:es").baseline }));
  assert.deepEqual(fixtureSamples(samples(english, "en"), ["language-en"]), [90]);
  assert.deepEqual(fixtureSamples(samples(spanish, "es"), ["language-es"]), [30]);
  assert.deepEqual(fixtureSamples(samples(bothEn, "en"), ["language-en"]), [90]);
  assert.deepEqual(fixtureSamples(samples(bothEs, "es"), ["language-es"]), [30]);
  const reused = fixtureSamples(samples(spanish, "es"), ["reuse-first","reuse-second"]);
  assert.deepEqual(reused, [10,30], "disjoint ownership means one shared route yields two samples and excludes 999");
  assert.equal(reused.reduce((total, value) => total + value, 0) / reused.length, 20);
  const annualCoverage = activityOf(await readCaylent(365, "en"), "article:caylent:en").baseline.evidence;
  assert.ok(annualCoverage.exclusions.some(({ contentId, reason }) => contentId?.includes("language-en") && /partial|coverage/u.test(reason)),
    "the partial final day excludes the first-year sample without invalidating its first 30 days");

  const cloudy = async (horizon) => activityOf(await selectedPayload({ horizon, surface: "cloudy-things", language: "en",
    activityId: "article:cloudy-things:en" }), "article:cloudy-things:en");
  const nativeOutboundScope = scope("cloudy-things", "outbound", { propertyId:"424203315", hostname:"cloudythings.dev" });
  await runMeasurements({ action:"replace-report", operationId:`f4-outbound-gap-${randomUUID()}`,
    expectedConfigRevision:languageConfig.revision, expectedReportRevision:null,
    report:report(nativeOutboundScope, "forecast-native-outbound", "2026-01-01", "2026-01-31", [
      { date:"2026-01-05", language:"en", path:"/fixture/incomplete", destinationId:"personal-site", clicks:9 },
    ]) });
  const incompleteTraffic = await cloudy(30);
  assert.equal(incompleteTraffic.baseline.value, null);
  const knownClicks = incompleteTraffic.baseline.evidence.outboundRates?.find(({ destination }) => destination === "personal-site");
  const checkUnmatchedClicks = (article, rate) => {
    const outside = article.baseline.evidence.rateExclusions.find(row =>
      row.destination === "personal-site" && row.publicationId === publications.get("forecast-incomplete"));
    assert.deepEqual([outside?.knownValue, outside?.unit], [9, "clicks"]);
    assert.deepEqual([rate.status, rate.value, rate.sampleSize, rate.denominator], ["unknown", null, 0, null]);
    assert.ok(rate.numerator == null || rate.numerator === 0, "no matched pair supplies a positive numerator");
  };
  await t.test("clicks without compatible views remain outside the empty rate sample", () =>
    checkUnmatchedClicks(incompleteTraffic, knownClicks));
  assert.equal(knownClicks.denominator, null);
  assert.equal(knownClicks.status, "unknown");
  const partialClickEvidence = incompleteTraffic.baseline.evidence.rateExclusions?.find(({ destination }) => destination === "personal-site");
  assert.equal(partialClickEvidence?.knownValue, 9, "a known partial click amount remains visible outside the rate sample");
  assert.equal(partialClickEvidence?.value, 9);
  assert.equal(partialClickEvidence?.unit, "clicks");
  assert.equal(incompleteTraffic.forecast.edges.some(({ destination }) => destination === "personal-site"), false);

  await t.test("partial traffic keeps a positive view total with an aliased null row", async () => {
    const trafficScope = scope("cloudy-things", "traffic", { propertyId: "424203315", hostname: "cloudythings.dev" });
    const stored = await runMeasurements({ action: "get-report", scope: trafficScope, sliceKey: "forecast-incomplete" }, readApi);
    const aliasPath = { surfaceId: "cloudy-things", path: "/fixture/incomplete-shadow",
      publicationId: publications.get("forecast-incomplete"), validStart: "2026-01-01", validEnd: "2026-02-01" };
    const partialReport = report(trafficScope, "forecast-incomplete", "2026-01-01", "2026-01-31", [
      { date: "2026-01-01", language: "en", path: "/fixture/incomplete", views: 9 },
      { date: "2026-01-01", language: "en", path: "/fixture/incomplete-shadow", views: null },
    ], [{ start: "2026-01-01", end: "2026-01-02", status: "partial" }]);
    partialReport.qualifications = { instrumentation: [{ start: "2026-01-01", end: "2026-01-31",
      section: "/fixture/incomplete", reference: "partial-view-alias", exhaustive: true }] };
    const currentCatalog = await runCatalog({ action: "status" }, readApi);
    await runMeasurements({ action: "import", operationId: `f6-partial-view-alias-${randomUUID()}`,
      expectedConfigRevision: currentCatalog.configRevision, publicationPaths: [aliasPath],
      reports: [{ report: partialReport, expectedReportRevision: stored.report.revision }] });
    try {
      const partial = await cloudy(30);
      const evidence = partial.baseline.evidence;
      assert.equal(partial.baseline.value, null, "partial traffic is not a complete article sample");
      const viewExclusion = evidence.exclusions.find(({ publicationId, unit }) => publicationId === publications.get("forecast-incomplete") && unit === "views");
      assert.equal(viewExclusion?.knownValue, 9, "positive partial views remain visible despite the aliased null row");
      assert.equal(viewExclusion?.value, 9);
      assert.equal(viewExclusion?.unit, "views");
    } finally {
      const latest = await runMeasurements({ action: "get-report", scope: trafficScope, sliceKey: "forecast-incomplete" }, readApi);
      await runMeasurements({ action: "replace-report", operationId: `f6-partial-view-restore-${randomUUID()}`,
        expectedConfigRevision: currentCatalog.configRevision, expectedReportRevision: latest.report.revision,
        report: { ...stored.report, rows: stored.rows, coverage: stored.coverage, qualifications: stored.report.qualifications } });
    }
  });

  const nativeScope = scope("cloudy-things", "observation", { source:"owner", metric:"content-performance" }, zone, "owner");
  const nativeReport = report(nativeScope, "forecast-native", "2026-01-01", "2027-01-01", []);
  await runMeasurements({ action:"import", operationId:`f4-native-${randomUUID()}`, expectedConfigRevision:languageConfig.revision,
    reports:[{ expectedReportRevision:null, report:nativeReport }], observations:[
      { id:"native-compatible", metric:"content-performance", language:"en", unit:"article-views", value:72,
        publicationId:publications.get("forecast-incomplete"), basis:"snapshot", periodStart:"2026-01-01", periodEnd:"2026-01-31",
        observedAt:"2026-02-01T12:00:00.000Z", provenance:{ source:"owner", timeZone:zone },
        report:{ scope:nativeScope, sliceKey:nativeReport.sliceKey } },
      { id:"native-current", metric:"content-performance", language:"en", unit:"article-views", value:99999,
        publicationId:publications.get("forecast-incomplete"), basis:"cumulative", periodStart:"2026-01-01", periodEnd:"2027-01-01",
        observedAt:"2027-01-02T12:00:00.000Z", provenance:{ source:"owner" },
        report:{ scope:nativeScope, sliceKey:nativeReport.sliceKey } },
    ] });
  const knownNative = await runMeasurements({ action:"get-observation", id:"native-compatible" }, readApi);
  await runMeasurements({ action:"correct", operationId:`f4-native-correct-${randomUUID()}`, expectedConfigRevision:languageConfig.revision,
    observationId:"native-compatible", expectedRevision:knownNative.observation.revision, value:75,
    provenance:{ source:"owner", reference:"fixture-corrected-views" } });
  assert.equal((await cloudy(30)).baseline.value, 75, "the corrected, age-aligned native observation supplies missing GA4 evidence");
  assert.equal((await cloudy(365)).baseline.value, null, "the cumulative current count never enters the annual cohort");
  assert.equal((await runMeasurements({ action:"get-observation", id:"native-current" }, readApi)).observation.value, 99999,
    "excluding the cumulative count from age samples preserves the underlying measurement");
  const nativeBranches = await cloudy(30);
  const uncoveredTraffic = nativeBranches.baseline.evidence.outboundRates.find(({ destination }) => destination === "personal-site");
  await t.test("a native view sample alone does not move incompatible clicks into the rate", () =>
    checkUnmatchedClicks(nativeBranches, uncoveredTraffic));
  assert.equal(uncoveredTraffic.value, null, "an owner cohort does not make incompatible GA4 traffic complete");
  assert.equal(uncoveredTraffic.status, "unknown");
  assert.equal(nativeBranches.forecast.edges.some(({ destination }) => destination === "personal-site"), false,
    "the graph must not propagate a rate from an incomplete denominator");

  await importTrafficQualifications({ instrumentation: [
    { start: "2025-12-31", end: "2027-01-01", section: "/fixture/", reference: "verified-positive", exhaustive: true },
    { start: "2025-12-31", end: "2027-01-01", section: "/fixture/", reference: "explicit-exception", exhaustive: true,
      exceptions: [{ path: "/fixture/strict" }] },
  ] });
  const strictExceptionQualification = await selectedPayload({ horizon: 30, surface: "donde-aprendo-aws", language: "es",
    activityId: "article:donde-aprendo-aws:es" });
  const strictExceptionEvidence = activityOf(strictExceptionQualification, "article:donde-aprendo-aws:es").baseline.evidence;
  assert.equal(strictExceptionEvidence.samples.some(({ publicationId }) => publicationId === publications.get("donde-aprendo-aws-strict")), false,
    "an applicable path exception vetoes the overlapping positive section");
  assert.deepEqual(strictExceptionEvidence.samples.map(({ value }) => value), [0],
    "an unaffected strict zero remains independently accredited");

  await importTrafficQualifications({ instrumentation: [
    { start: "2025-12-31", end: "2027-01-01", section: "/fixture/", reference: "verified-positive", exhaustive: true },
    { start: "2025-12-31", end: "2027-01-01", section: "/fixture/", reference: "explicit-withdrawal", exhaustive: false },
  ] });
  const strictNegativeQualification = await selectedPayload({ horizon: 30, surface: "donde-aprendo-aws", language: "es",
    activityId: "article:donde-aprendo-aws:es" });
  assert.equal(activityOf(strictNegativeQualification, "article:donde-aprendo-aws:es").baseline.value, null,
    "an applicable exhaustive=false qualification vetoes an overlapping positive section");
  const estimatedNegativeQualification = await selectedPayload({ horizon: 30, surface: "donde-aprendo-aws", language: "es",
    activityId: "article:donde-aprendo-aws:es", articleBasis: "estimated" });
  assert.equal(activityOf(estimatedNegativeQualification, "article:donde-aprendo-aws:es").baseline.value, 60,
    "conditional views still use corroborated archive continuity when instrumentation is explicitly withdrawn");

  await importTrafficQualifications({ instrumentation: [
    { start: "2024-11-01", end: "2024-12-01", section: "/", reference: "historic-positive", exhaustive: true },
    { start: "2024-11-01", end: "2024-12-01", section: "/", reference: "historic-route-exception", exhaustive: true,
      exceptions: [{ path: "/fixture/conditional" }] },
  ] });
  for (const horizon of [30, 365]) {
    const historicException = await selectedPayload({ horizon, surface: "donde-aprendo-aws", language: "es",
      activityId: "article:donde-aprendo-aws:es", articleBasis: "estimated" });
    const historicExceptionEvidence = activityOf(historicException, "article:donde-aprendo-aws:es").baseline.evidence;
    assert.equal(historicExceptionEvidence.samples.some(({ publicationId }) => publicationId === publications.get("donde-aprendo-aws-conditional")), false,
      `a route exception in the ${horizon}-day conditional window vetoes estimated continuity`);
  }

  await importTrafficQualifications({ instrumentation: [
    { start: "2024-11-01", end: "2024-12-01", section: "/fixture/", reference: "historic-section-withdrawal", exhaustive: false },
  ] });
  for (const horizon of [30, 365]) {
    const historicWithdrawal = await selectedPayload({ horizon, surface: "donde-aprendo-aws", language: "es",
      activityId: "article:donde-aprendo-aws:es", articleBasis: "estimated" });
    const historicWithdrawalEvidence = activityOf(historicWithdrawal, "article:donde-aprendo-aws:es").baseline.evidence;
    assert.equal(historicWithdrawalEvidence.samples.some(({ publicationId }) => publicationId === publications.get("donde-aprendo-aws-conditional")), false,
      `an explicit section withdrawal in the ${horizon}-day conditional window vetoes estimated continuity`);
  }

  // A later finite association by another publication is still a route
  // conflict for the historical candidate. The reader must not infer through
  // an owner change merely because that interval is outside this cohort.
  await runCatalog({ action: "add", operationId: `f6-owner-conflict-${randomUUID()}`, publication: {
    providerId: "donde-aprendo-aws-conflict-owner", title: "Dónde conflicting route owner",
    sourceId: "donde-aprendo-aws", language: "es", publishedAt: "2026-12-01",
    url: "https://dondeaprendoaws.com/fixture/conflict-owner", channel: "web",
  } });
  const conflictOwner = await runCatalog({ action: "get", sourceId: "donde-aprendo-aws", providerId: "donde-aprendo-aws-conflict-owner" }, readApi);
  await importPathWitnesses([{
      surfaceId: "donde-aprendo-aws", path: "/fixture/conditional", publicationId: conflictOwner.publication.id,
      validStart: "2027-02-01", validEnd: "2027-02-08",
      provenance: { type: "deployment-manifest", reference: "other-owner" },
    }]);
  const conflictResult = await selectedPayload({ horizon: 30, surface: "donde-aprendo-aws", language: "es",
    activityId: "article:donde-aprendo-aws:es", articleBasis: "estimated" });
  const conflictEvidence = activityOf(conflictResult, "article:donde-aprendo-aws:es").baseline.evidence;
  assert.equal(conflictEvidence.samples.some(({ publicationId }) => publicationId === publications.get("donde-aprendo-aws-conditional")), false,
    "a historical candidate is not inferred through a later owner of the same route");
  assert.ok(conflictEvidence.exclusions.some(({ publicationId, reason }) => publicationId === publications.get("donde-aprendo-aws-conditional")
    && /path|history|changed/u.test(reason)));

  await t.test("partial and zero route aliases require every active path", async () => {
    const personalScope = scope("personal-site", "traffic", { propertyId: "424203315", hostname: "guilleojeda.com" });
    const caylentScope = scope("caylent", "traffic", { propertyId: "424203315", hostname: "caylent.dev" });
    const personalStored = await runMeasurements({ action: "get-report", scope: personalScope, sliceKey: "forecast-traffic" }, readApi);
    const caylentStored = await runMeasurements({ action: "get-report", scope: caylentScope, sliceKey: "forecast-zero" }, readApi);
    const currentCatalog = await runCatalog({ action: "status" }, readApi);
    const personalAlias = { surfaceId: "personal-site", path: "/fixture/article-shadow",
      publicationId: publications.get("forecast-article"), validStart: "2026-01-01", validEnd: "2027-01-01" };
    const caylentAlias = { surfaceId: "caylent", path: "/p/fixture/zero-shadow",
      publicationId: publications.get("forecast-zero"), validStart: "2026-01-01", validEnd: "2027-01-01" };
    await runMeasurements({ action: "import", operationId: `f6-route-alias-paths-${randomUUID()}`,
      expectedConfigRevision: currentCatalog.configRevision, publicationPaths: [personalAlias, caylentAlias],
      reports: [
        { report: { ...personalStored.report, rows: personalStored.rows, coverage: personalStored.coverage }, expectedReportRevision: personalStored.report.revision },
        { report: { ...caylentStored.report, rows: caylentStored.rows, coverage: caylentStored.coverage }, expectedReportRevision: caylentStored.report.revision },
      ] });
    const personalAfterPaths = await runMeasurements({ action: "get-report", scope: personalScope, sliceKey: "forecast-traffic" }, readApi);
    const caylentAfterPaths = await runMeasurements({ action: "get-report", scope: caylentScope, sliceKey: "forecast-zero" }, readApi);
    const personalReport = report(personalScope, "forecast-traffic", "2025-12-31", "2027-01-01", trafficRows(), [
      { start: "2025-12-31", end: "2027-01-01", status: "complete" },
    ]);
    personalReport.qualifications = { instrumentation: [
      { start: "2025-12-31", end: "2027-01-01", section: "/", reference: "alias-broad", exhaustive: true },
      { start: "2025-12-31", end: "2027-01-01", paths: ["/fixture/article-old", "/fixture/article-shadow"],
        reference: "alias-withdrawal", exhaustive: false },
    ] };
    const caylentReport = report(caylentScope, "forecast-zero", "2026-01-01", "2027-01-01", [], [
      { start: "2026-01-01", end: "2027-01-01", status: "complete" },
    ]);
    caylentReport.qualifications = { instrumentation: [
      { start: "2026-01-01", end: "2027-01-01", section: "/", reference: "zero-broad", exhaustive: true },
      { start: "2026-01-01", end: "2027-01-01", paths: ["/p/fixture/zero-shadow"], reference: "zero-withdrawal", exhaustive: false },
    ] };
    await runMeasurements({ action: "replace-report", operationId: `f6-route-alias-qualifications-${randomUUID()}`,
      expectedConfigRevision: currentCatalog.configRevision, expectedReportRevision: personalAfterPaths.report.revision,
      report: personalReport });
    await runMeasurements({ action: "replace-report", operationId: `f6-route-zero-qualifications-${randomUUID()}`,
      expectedConfigRevision: currentCatalog.configRevision, expectedReportRevision: caylentAfterPaths.report.revision,
      report: caylentReport });
    for (const horizon of [30, 365]) {
      const partial = activityOf(await selectedPayload({ horizon, surface: "personal-site", language: "en", activityId: "article:personal-site:en" }), "article:personal-site:en");
      assert.equal(partial.baseline.evidence.samples.some(({ publicationId }) => publicationId === publications.get("forecast-article")), false,
        `an uncovered historical alias excludes the ${horizon}-day article sample`);
      assert.ok(partial.baseline.evidence.exclusions.some(({ publicationId, reason }) => publicationId === publications.get("forecast-article") && /coverage|instrument/u.test(reason)));
      const zero = activityOf(await selectedPayload({ horizon, surface: "caylent", language: "en", activityId: "article:caylent:en" }), "article:caylent:en");
      assert.equal(zero.baseline.evidence.samples.some(({ publicationId }) => publicationId === publications.get("forecast-zero")), false,
        `an uncovered alias prevents a ${horizon}-day confirmed zero`);
    }
  });

  await t.test("native article observations require the active report selector and usable status", async () => {
    const activeSelector = { propertyId: "424203315", hostname: "guilleojeda.com" };
    const oldSelectorScope = scope("personal-site", "observation", { propertyId: "old-property", hostname: "guilleojeda.com" }, zone, "ga4");
    const activeSelectorScope = scope("personal-site", "observation", activeSelector, zone, "ga4");
    const failedSelectorReport = report(activeSelectorScope, "native-reader-failed", "2026-01-01", "2026-02-01", []);
    failedSelectorReport.status = "failed";
    await runMeasurements({ action: "import", operationId: `native-reader-selector-${randomUUID()}`, expectedConfigRevision: languageConfig.revision,
      reports: [
        { expectedReportRevision: null, report: report(oldSelectorScope, "native-reader-old", "2026-01-01", "2026-02-01", []) },
        { expectedReportRevision: null, report: report(activeSelectorScope, "native-reader-active", "2026-01-01", "2026-02-01", []) },
        { expectedReportRevision: null, report: failedSelectorReport },
      ], observations: [
        { id: "native-reader-old-observation", metric: "content-performance", language: "en", unit: "article-views", value: 999,
          publicationId: publications.get("forecast-article-b"), periodStart: "2025-12-31", periodEnd: "2026-01-30",
          observedAt: "2026-02-03T12:00:00Z", provenance: { source: "old-selector" },
          report: { scope: oldSelectorScope, sliceKey: "native-reader-old" } },
        { id: "native-reader-active-observation", metric: "content-performance", language: "en", unit: "article-views", value: 11,
          publicationId: publications.get("forecast-article-b"), periodStart: "2025-12-31", periodEnd: "2026-01-30",
          observedAt: "2026-02-01T12:00:00Z", provenance: { source: "active-selector" },
          report: { scope: activeSelectorScope, sliceKey: "native-reader-active" } },
        { id: "native-reader-failed-observation", metric: "content-performance", language: "en", unit: "article-views", value: 888,
          publicationId: publications.get("forecast-article-b"), periodStart: "2025-12-31", periodEnd: "2026-01-30",
          observedAt: "2026-02-04T12:00:00Z", provenance: { source: "failed-selector" },
          report: { scope: activeSelectorScope, sliceKey: "native-reader-failed" } },
      ] });
    const selected = activityOf(await selectedPayload({ horizon: 30, surface: "personal-site", language: "en",
      activityId: "article:personal-site:en" }), "article:personal-site:en");
    const evidence = selected.baseline.evidence;
    const articleB = evidence.samples.find(({ publicationId }) => publicationId === publications.get("forecast-article-b"));
    assert.equal(articleB?.observationId, "native-reader-active-observation",
      "the active GA4 selector supplies the article observation");
    assert.equal(articleB?.value, 11);
    assert.equal(evidence.samples.some(({ observationId }) => observationId === "native-reader-old-observation"), false,
      "an observation from the replaced selector cannot win by recency");
    assert.equal(evidence.samples.some(({ observationId }) => observationId === "native-reader-failed-observation"), false,
      "an observation in a failed report cannot win by recency");
  });

  await t.test("article observations mature only at the exclusive age-window end", async () => {
    const maturityScope = scope("personal-site", "observation", { source: "owner", metric: "content-performance" }, zone, "owner");
    const maturityReport = report(maturityScope, "native-reader-maturity", "2026-01-01", "2027-01-02", []);
    await runMeasurements({ action: "import", operationId: `native-reader-maturity-${randomUUID()}`, expectedConfigRevision: languageConfig.revision,
      reports: [{ expectedReportRevision: null, report: maturityReport }], observations: [
        { id: "native-reader-immature-30", metric: "content-performance", language: "en", unit: "article-views", value: 77,
          publicationId: publications.get("forecast-article-b"), periodStart: "2025-12-31", periodEnd: "2026-01-30",
          observedAt: "2026-01-29T09:00:00-03:00", provenance: { source: "owner", timeZone: zone },
          report: { scope: maturityScope, sliceKey: maturityReport.sliceKey } },
        { id: "native-reader-mature-30", metric: "content-performance", language: "en", unit: "article-views", value: 88,
          publicationId: publications.get("forecast-article"), periodStart: "2025-12-31", periodEnd: "2026-01-30",
          observedAt: "2026-01-30T00:00:00-03:00", provenance: { source: "owner", timeZone: zone },
          report: { scope: maturityScope, sliceKey: maturityReport.sliceKey } },
        { id: "native-reader-immature-365", metric: "content-performance", language: "en", unit: "article-views", value: 177,
          publicationId: publications.get("forecast-article-b"), periodStart: "2025-12-31", periodEnd: "2026-12-31",
          observedAt: "2026-12-30T09:00:00-03:00", provenance: { source: "owner", timeZone: zone },
          report: { scope: maturityScope, sliceKey: maturityReport.sliceKey } },
        { id: "native-reader-mature-365", metric: "content-performance", language: "en", unit: "article-views", value: 188,
          publicationId: publications.get("forecast-article"), periodStart: "2025-12-31", periodEnd: "2026-12-31",
          observedAt: "2026-12-31T00:00:00-03:00", provenance: { source: "owner", timeZone: zone },
          report: { scope: maturityScope, sliceKey: maturityReport.sliceKey } },
      ] });
    for (const [horizon, immatureId, matureId] of [[30, "native-reader-immature-30", "native-reader-mature-30"], [365, "native-reader-immature-365", "native-reader-mature-365"]]) {
      const selected = activityOf(await selectedPayload({ horizon, surface: "personal-site", language: "en",
        activityId: "article:personal-site:en" }), "article:personal-site:en");
      const evidence = selected.baseline.evidence;
      assert.equal(evidence.samples.some(({ observationId }) => observationId === immatureId), false,
        `${horizon}-day observation captured before the exclusive end is not a sample`);
      assert.equal(evidence.samples.some(({ observationId }) => observationId === matureId), true,
        `${horizon}-day observation captured at the exclusive end is a sample`);
      assert.ok(evidence.exclusions.some(({ observationId, reason }) => observationId === immatureId && reason === "observed-before-interval-end"),
        `${horizon}-day immature observation remains visible as bounded evidence`);
    }
  });

  await t.test("selected forecast activities bound publication observation reads to their surfaces", async () => {
    const statements = [];
    const boundedReader = async (operation, input, options) => {
      if (operation === "ExecuteStatement") statements.push(input);
      return readApi(operation, input, options);
    };
    const boundedForecast = forecast.createAudienceForecastHandler({ dataApi: boundedReader, now: () => now });
    const result = payload(await boundedForecast(event(queryFor({ horizon: 30, surface: "personal-site", language: "en" }))));
    assert.ok(result.surfaces.includes("donde-aprendo-aws"), "global surface metadata remains complete");
    const publicationRead = statements.find(({ sql }) => /FROM "audience_catalog"\."publication"/u.test(sql));
    assert.ok(publicationRead, "the selected forecast reads its publication inventory");
    const surfaceValues = publicationRead.parameters.filter(({ name }) => name.startsWith("surface_")
      && name !== "surface_undefined").map(({ value }) => value?.stringValue ?? value?.longValue ?? value?.doubleValue ?? null);
    assert.deepEqual(surfaceValues, ["personal-site"],
      "unrelated configured surfaces do not enter the selected publication observation query");
  });

  await t.test("article observation selector reads stay under the ExecuteStatement limit for 200 publications", async () => {
    let captured;
    const publications = Array.from({ length: 200 }, (_, index) => ({
      id: `native-reader-publication-${index}`,
      source: "personal-site",
      language: "en",
      publishedAt: "2026-01-01",
      url: `https://guilleojeda.com/native-reader/${index}`,
      timeZone: zone,
      selector: { propertyId: "424203315", hostname: "guilleojeda.com" },
    }));
    const observations = await readArticleViewObservations({
      read: async (sql, parameters) => { captured = { sql, parameters }; return []; },
      table: (name) => `"audience_catalog"."${name}"`,
      publications,
      horizon: 30,
      now: new Date("2027-01-05T12:00:00Z"),
    });
    assert.equal(observations.size, 200);
    assert.ok(captured, "the batched observation query was generated");
    assert.ok(Buffer.byteLength(captured.sql, "utf8") < 65_536,
      "200-publication observation SQL stays below the ExecuteStatement 65,536-byte limit");
    assert.match(captured.sql, /selected_publications/u);
    assert.match(captured.sql, /jsonb_to_recordset/u);
    assert.match(captured.sql, /rs\.provider <> 'ga4'/u);
    assert.match(captured.sql, /rs\.status IN|r\.status IN/u);
    assert.equal(captured.parameters.length, 1,
      "the compact selected-publications CTE carries one bounded JSON context");
    assert.equal(captured.parameters[0].name, "publication_context");
    const context = JSON.parse(captured.parameters[0].value.stringValue);
    assert.equal(context.length, publications.length,
      "the selected-publications context retains every publication identity");
  });

  await t.test("web articles without a URL remain visible as forecast exclusions", async () => {
    for (const source of ["personal-site", "aws-for-engineers"]) {
      const providerId = `forecast-missing-url-${source}`;
      await runCatalog({ action: "add", operationId: randomUUID(), publication: {
        providerId, sourceId: source, title: "Missing web URL", language: "en", channel: "web",
        publishedAt: "2026-01-01", url: null,
      } }, dataApi);
      const saved = await runCatalog({ action: "get", sourceId: source, providerId }, readApi);
      assert.equal(saved.publication.url, null, "the catalog retains the missing URL");
      for (const horizon of [30, 365]) {
        for (const articleBasis of source === "aws-for-engineers" ? ["strict", "estimated"] : ["strict"]) {
          const selected = activityOf(await selectedPayload({ horizon, surface: source, language: "en", articleBasis,
            activityId: `article:${source}:en` }), `article:${source}:en`);
          const evidence = selected.baseline.evidence;
          assert.equal(evidence.samples.some(({ publicationId }) => publicationId === saved.publication.id), false,
            "missing URL is not a measured zero or comparable daily sample");
          const missing = evidence.exclusions.find(({ publicationId, reason }) =>
            publicationId === saved.publication.id && reason === "content-path-invalid");
          assert.ok(missing, `${source} ${horizon} ${articleBasis} explains the missing web path by publication ID`);
          assert.equal(missing.startDate, "2026-01-01");
          assert.equal(missing.endDate, horizon === 30 ? "2026-01-30" : "2026-12-31");
        }
      }
    }
  });

  const invalid = await handler(event({ horizon: "31", language: "en", metric: "reach", sort: "total", surface: "personal-site" }));
  assert.equal(invalid.statusCode, 400, "the SQL route preserves current production query validation");
  const post = await handler(event(queryFor({ horizon: 30 }), "POST"));
  assert.equal(post.statusCode, 405, "forecast remains a GET/HEAD-only route");
  const head = await handler(event(queryFor({ horizon: 30 }), "HEAD"));
  assert.equal(head.statusCode, 200);
  assert.equal(head.body, "", "HEAD response remains bodyless");
});
