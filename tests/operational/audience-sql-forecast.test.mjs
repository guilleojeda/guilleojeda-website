import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

// Operator-only Phase 4 acceptance. The local phase-3 runner supplies an
// isolated PostgreSQL Data API adapter. No AWS control-plane or provider call
// belongs in this test.
//
// RUN_AUDIENCE_MEASUREMENTS_ACCEPTANCE=1 node --test --test-concurrency=1 \
//   tests/operational/audience-sql-forecast.test.mjs
const enabled = process.env.RUN_AUDIENCE_MEASUREMENTS_ACCEPTANCE === "1";
const options = {
  skip: enabled ? false : "Set RUN_AUDIENCE_MEASUREMENTS_ACCEPTANCE=1 and use a disposable forecast database",
  timeout: 20 * 60 * 1000,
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
  const article = (id, surface, title) => ({
    id,
    type: "article",
    surface,
    language: "en",
    title,
  });
  const activities = [
    article("article:personal-site:en", "personal-site", "Forecast fixture article"),
    article("article:caylent:en", "caylent", "Forecast fixture zero"),
    article("article:cloudy-things:en", "cloudy-things", "Forecast fixture incomplete and undated"),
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
  ];
  const rate = (id, horizon) => ({
    id,
    activityId: "article:personal-site:en",
    horizon,
    kind: "traffic-rate",
    source: "personal-site",
    destination: "donde-aprendo-aws",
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
      { id: "talks", acquisition: "manual", language: null, selector: {} },
    ],
    references: {
      talks: [{ id: "forecast-fixture-talk", title: "Forecast fixture talk" }],
      deliveries: [
        { id: "forecast-fixture-delivery-a", talkId: "forecast-fixture-talk", delivery: { earliest: "2026-01-01", latest: "2026-01-01", mode: "in-person" } },
        { id: "forecast-fixture-delivery-b", talkId: "forecast-fixture-talk", delivery: { earliest: "2026-01-02", latest: "2026-01-02", mode: "in-person" } },
      ],
      recordings: [],
      books: [],
      courses: [],
      activities,
      assumptions: [
        rate("forecast-rate-30", 30),
        rate("forecast-rate-365", 365),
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
    { id: "forecast-effort-talk-prepared-a", activityId: "talk:forecast-fixture:prepared:in-person", talkId: "forecast-fixture-talk", deliveryId: "forecast-fixture-delivery-a", preparationMinutes: null, deliveryMinutes: 30, travelMinutes: 20, mode: "in-person" },
    { id: "forecast-effort-talk-prepared-b", activityId: "talk:forecast-fixture:prepared:in-person", talkId: "forecast-fixture-talk", deliveryId: "forecast-fixture-delivery-b", preparationMinutes: null, deliveryMinutes: 60, travelMinutes: 40, mode: "in-person" },
    { id: "forecast-effort-talk-new-preparation", activityId: "talk:forecast-fixture:new:in-person", talkId: "forecast-fixture-talk", deliveryId: null, preparationMinutes: 90, deliveryMinutes: null, travelMinutes: null, mode: "in-person" },
    { id: "forecast-effort-talk-new-a", activityId: "talk:forecast-fixture:new:in-person", talkId: "forecast-fixture-talk", deliveryId: "forecast-fixture-delivery-a", preparationMinutes: null, deliveryMinutes: 30, travelMinutes: 20, mode: "in-person" },
    { id: "forecast-effort-talk-new-b", activityId: "talk:forecast-fixture:new:in-person", talkId: "forecast-fixture-talk", deliveryId: "forecast-fixture-delivery-b", preparationMinutes: null, deliveryMinutes: 60, travelMinutes: 40, mode: "in-person" },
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

function queryFor({ horizon, surface = "personal-site", metric = "reach" }) {
  return { horizon: String(horizon), language: "en", metric, sort: "total", surface };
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
  const handler = forecast.createAudienceForecastHandler({ dataApi: readApi, now: () => now });

  const thirty = payload(await handler(event(queryFor({ horizon: 30 }))));
  assert.deepEqual(thirty.query, { horizon: 30, language: "en", metric: "reach", sort: "total", surface: "personal-site" });
  const thirtyArticle = activityOf(thirty, "article:personal-site:en");
  assert.equal(thirtyArticle.baseline.value, 152.5, "30-day cohort averages two dated pieces through the effective alias path");
  assert.equal(thirtyArticle.baseline.sampleSize, 2, "both eligible publications remain independent cohort samples");
  assert.deepEqual((thirtyArticle.baseline.evidence?.samples ?? []).map(({ value }) => value).sort((a, b) => a - b), [150, 155]);
  assert.equal(thirtyArticle.forecast.reach.value, 152.5);
  assert.equal(thirtyArticle.effortHours, 1, "article effort is read back in hours");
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

  const threeSixtyFive = payload(await handler(event(queryFor({ horizon: 365 }))));
  const annualArticle = activityOf(threeSixtyFive, "article:personal-site:en");
  assert.equal(annualArticle.baseline.value, 1827.5, "365-day cohort uses the closed local publication window");
  assert.equal(annualArticle.forecast.reach.value, 1827.5);
  assert.equal(annualArticle.forecast.edges.find(({ destination }) => destination === "donde-aprendo-aws")?.value, 365.5);

  const zero = activityOf(payload(await handler(event(queryFor({ horizon: 30, surface: "caylent" })))), "article:caylent:en");
  assert.equal(zero.baseline.value, 0, "complete coverage with no facts is a closed measured zero");
  assert.equal(zero.baseline.status, "complete");
  assert.equal(zero.forecast.reach.value, 0);

  {
    const excludedPayload = payload(await handler(event(queryFor({ horizon: 30, surface: "cloudy-things" }))));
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
  assert.equal(preparedTalk.effortHours, 2.5, "prepared talk excludes shared preparation");
  assert.equal(newTalk.effortHours, 4, "new talk includes preparation and per-delivery effort");
  assert.equal(talkPayload.ranking.find(({ id }) => id === newTalk.id)?.perHour, 45);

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
  assert.equal(correctedTalk.forecast.reach.value, 175);
  assert.equal(correctedTalk.effortHours, 4, "correction changes reach and comparison, not effort");
  assert.equal(correctedTalkPayload.ranking.find(({ id }) => id === newTalk.id)?.perHour, 43.75);

  const invalid = await handler(event({ horizon: "31", language: "en", metric: "reach", sort: "total", surface: "personal-site" }));
  assert.equal(invalid.statusCode, 400, "the SQL route preserves current production query validation");
  const post = await handler(event(queryFor({ horizon: 30 }), "POST"));
  assert.equal(post.statusCode, 405, "forecast remains a GET/HEAD-only route");
  const head = await handler(event(queryFor({ horizon: 30 }), "HEAD"));
  assert.equal(head.statusCode, 200);
  assert.equal(head.body, "", "HEAD response remains bodyless");
});
