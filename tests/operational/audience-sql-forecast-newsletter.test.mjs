import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

// Operator-only Phase 7 acceptance. The test uses the real SQL catalog,
// measurement import and forecast reader on one disposable PostgreSQL
// database. It does not call Beehiiv or an AWS control-plane API.
//
// RUN_AUDIENCE_MEASUREMENTS_ACCEPTANCE=1 node --test --test-concurrency=1 \
//   tests/operational/audience-sql-forecast-newsletter.test.mjs
const enabled = process.env.RUN_AUDIENCE_MEASUREMENTS_ACCEPTANCE === "1";
const options = {
  skip: enabled ? false : "Set RUN_AUDIENCE_MEASUREMENTS_ACCEPTANCE=1 and use a disposable forecast database",
  timeout: 30 * 60 * 1000,
};

const databasePattern = /^audience_catalog_test_[a-z0-9_]+$/u;
const configRevision = "7".repeat(40);
const now = new Date("2027-01-05T12:00:00.000Z");
const zone = "UTC";
const sourceId = "simple-aws";
const activityId = "newsletter:simple-aws:en";
const postStatsSelector = { publicationId: "simple-aws-beehiiv", language: "en" };
const postStatsScope = {
  surfaceId: sourceId,
  provider: "beehiiv",
  kind: "postStats",
  definitionVersion: 1,
  timeZone: zone,
  selector: postStatsSelector,
};
const observedAt = "2027-01-04T12:00:00.000Z";

function catalogArtifact() {
  const selector = {
    propertyId: "424203315",
    hostname: "newsletter.simpleaws.dev",
    timeZone: zone,
    recordedSince: "2025-01-01",
  };
  return {
    revision: configRevision,
    previousRevision: null,
    sources: [{
      id: sourceId,
      acquisition: "automatic",
      language: "en",
      selector: { publicationId: postStatsSelector.publicationId },
    }],
    references: {
      talks: [],
      deliveries: [],
      recordings: [],
      books: [],
      courses: [],
      activities: [{ id: activityId, type: "newsletter", surface: sourceId, language: "en", title: "Simple AWS" }],
      assumptions: [],
      effort: [{ id: "simple-aws-effort", activityId, minutes: 60 }],
    },
    measurement: {
      schemaVersion: 15,
      definitionVersion: 1,
      selectors: { [sourceId]: { ga4: selector }, newsletter: { id: sourceId, ...postStatsSelector },
        audienceHistory: { [sourceId]: { beehiiv: true, ga4: selector } } },
    },
  };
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

function queryFor(horizon) {
  return { horizon: String(horizon), language: "en", metric: "reach", sort: "total", surface: sourceId };
}

function body(response) {
  assert.equal(response.statusCode, 200, `forecast request should succeed: ${response.body}`);
  return JSON.parse(response.body);
}

function activityOf(value) {
  const activity = value.activities?.find((candidate) => candidate.id === activityId);
  assert.ok(activity, `forecast response must include ${activityId}`);
  return activity;
}

function postRow({ providerId, date, title, platform, channel, webViews, email = {} }) {
  return {
    date,
    ...(providerId === undefined ? {} : { providerId }),
    publishedAt: `${date}T12:00:00.000Z`,
    title,
    language: "en",
    platform,
    channel,
    webViews,
    email,
    coverage: "complete",
    observedAt,
  };
}

function reportFor(sliceKey, rows) {
  const [year, month] = sliceKey.split("-").map(Number);
  const start = `${sliceKey}-01`;
  const end = new Date(Date.UTC(year, month, 1)).toISOString().slice(0, 10);
  return { scope: postStatsScope, sliceKey, start, end, observedAt,
    coverage: [{ start, end, status: "complete" }], rows };
}

function observation({ id, publicationId, value, periodStart, periodEnd, sliceKey, basis = "snapshot", asOf = null }) {
  return {
    id,
    report: { scope: postStatsScope, sliceKey },
    metric: "content-performance",
    publicationId,
    language: "en",
    basis,
    value,
    unit: "article-views",
    periodStart,
    periodEnd,
    ...(asOf === null ? {} : { asOf }),
    observedAt,
    provenance: { source: "beehiiv", timeZone: zone },
    coverage: "complete",
  };
}

test("F7 SQL forecast keeps Simple AWS editions and promotions distinct", options, async (t) => {
  assert.match(process.env.AUDIENCE_CATALOG_DATABASE ?? "", databasePattern,
    "use a dedicated local audience_catalog_test_* database; never run this proof against production");

  const catalog = await import("../../scripts/audience-catalog.mjs");
  const measurements = await import("../../scripts/audience-measurements.mjs");
  const forecast = await import(`../../infra/audience-sql-forecast.mjs?f7newsletter=${Date.now()}`);
  const writer = await catalog.createCatalogDataApi(process.env);
  const reader = await catalog.createCatalogDataApi(process.env);
  const runCatalog = (command, api = writer) => catalog.runCatalog(command, { dataApi: api });
  const runMeasurements = (command, api = writer) => measurements.runAudienceMeasurements(command, { dataApi: api });

  await runCatalog({ action: "migrate" });
  await runMeasurements({ action: "migrate" });
  assert.equal((await runCatalog({ action: "status" }, reader)).configRevision, null,
    "newsletter acceptance must start from a new catalog");
  await runCatalog({ action: "config", operationId: `f7-config-${randomUUID()}`, expectedConfigRevision: null,
    artifact: catalogArtifact() });

  const publications = [
    {
      providerId: "post-shared",
      sourceId,
      title: "Shared issue",
      language: "en",
      publishedAt: "2026-12-01T12:00:00.000Z",
      url: "https://newsletter.simpleaws.dev/p/shared-issue",
      channel: "both",
    },
    {
      providerId: "post-linked-web",
      sourceId,
      title: "Linked issue",
      language: "en",
      publishedAt: "2026-01-01T12:00:00.000Z",
      url: "https://newsletter.simpleaws.dev/p/linked-issue",
      channel: "web",
    },
    {
      providerId: "post-linked-promo-a",
      sourceId,
      title: "Linked issue",
      language: "en",
      publishedAt: "2026-01-02T12:00:00.000Z",
      url: null,
      channel: "email",
    },
    {
      providerId: "post-linked-promo-b",
      sourceId,
      title: "Linked issue",
      language: "en",
      publishedAt: "2026-01-03T12:00:00.000Z",
      url: null,
      channel: "email",
    },
    {
      providerId: "post-near-web",
      sourceId,
      title: "Near match",
      language: "en",
      publishedAt: "2025-01-01T12:00:00.000Z",
      url: "https://newsletter.simpleaws.dev/p/near-match",
      channel: "web",
    },
    {
      providerId: "post-near-email",
      sourceId,
      title: "Near match",
      language: "en",
      publishedAt: "2025-01-01T12:00:00.000Z",
      url: null,
      channel: "email",
    },
    {
      providerId: "post-email-only",
      sourceId,
      title: "Email only issue",
      language: "en",
      publishedAt: "2025-02-01T12:00:00.000Z",
      url: null,
      channel: "email",
    },
  ];
  await runCatalog({ action: "import", operationId: `f7-publications-${randomUUID()}`,
    expectedConfigRevision: configRevision, publications });

  const publicationByProvider = new Map();
  for (const item of publications) {
    const result = await runCatalog({ action: "get", sourceId, providerId: item.providerId }, reader);
    assert.ok(result.publication, `catalog must return ${item.providerId}`);
    publicationByProvider.set(item.providerId, result.publication);
  }
  const shared = publicationByProvider.get("post-shared");
  const linked = publicationByProvider.get("post-linked-web");
  const linkedPromoA = publicationByProvider.get("post-linked-promo-a");
  const linkedPromoB = publicationByProvider.get("post-linked-promo-b");
  const nearWeb = publicationByProvider.get("post-near-web");
  const nearEmail = publicationByProvider.get("post-near-email");
  const emailOnly = publicationByProvider.get("post-email-only");
  assert.equal(shared.channel, "both", "one Beehiiv ID shared by web and email is one edition");
  assert.equal(shared.providerId, "post-shared");
  assert.equal(linkedPromoA.url, null);
  assert.equal(emailOnly.url, null);

  const archiveProvenance = (reference) => ({ type: "edition-archive", reference });
  await runCatalog({ action: "import", operationId: `f7-promotions-${randomUUID()}`,
    expectedConfigRevision: configRevision,
    publications: [],
    newsletterPromotions: [
      { publicationId: linked.id, promotionId: linkedPromoA.id, provenance: archiveProvenance("linked-a"), expectedRevision: 0 },
      { publicationId: linked.id, promotionId: linkedPromoB.id, provenance: archiveProvenance("linked-b"), expectedRevision: 0 },
    ] });

  const linkedAfterRelation = (await runCatalog({ action: "get", sourceId, providerId: linked.providerId }, reader)).publication;
  const reports = [
    reportFor("2026-12", [
      // Shared provider ID: web and email are one edition. Email counters are
      // retained in this row but never added to the web-view cohort.
      postRow({ providerId: shared.providerId, date: "2026-12-01", title: shared.title, platform: "both",
        channel: "publication-and-email-promotion", webViews: 810, email: { opens: 80, verifiedClicks: 12 } }),
    ]),
    reportFor("2026-01", [
      postRow({ providerId: linked.providerId, date: "2026-01-01", title: linked.title, platform: "web",
        channel: "publication", webViews: 910 }),
      postRow({ providerId: linkedPromoA.providerId, date: "2026-01-02", title: linkedPromoA.title, platform: "email",
        channel: "email-promotion", webViews: null, email: { opens: 30, verifiedClicks: 7 } }),
      postRow({ providerId: linkedPromoB.providerId, date: "2026-01-03", title: linkedPromoB.title, platform: "email",
        channel: "email-promotion", webViews: null, email: { opens: 20, verifiedClicks: 5 } }),
    ]),
    reportFor("2025-01", [
      postRow({ providerId: nearWeb.providerId, date: "2025-01-01", title: nearWeb.title, platform: "web",
        channel: "publication", webViews: 90 }),
      postRow({ providerId: nearEmail.providerId, date: "2025-01-01", title: nearEmail.title, platform: "email",
        channel: "email-promotion", webViews: null, email: { opens: 50, verifiedClicks: 9 } }),
    ]),
    reportFor("2025-02", [postRow({ providerId: emailOnly.providerId, date: "2025-02-01", title: emailOnly.title, platform: "email",
      channel: "email-promotion", webViews: null, email: { opens: 40, verifiedClicks: 8 } })]),
    reportFor("2025-03", [
      // This legacy row deliberately lacks providerId. It remains readable as
      // source evidence but cannot be attributed to a catalog publication.
      postRow({ date: "2025-03-01", title: "Legacy Beehiiv row", platform: "email",
        channel: "email-promotion", webViews: null, email: { opens: 11, verifiedClicks: 2 } }),
    ]),
  ];
  const observations = [
    observation({ id: "obs-post-shared-30", publicationId: shared.id, value: 100,
      periodStart: "2026-12-01", periodEnd: "2026-12-31", sliceKey: "2026-12" }),
    observation({ id: "obs-post-linked-365", publicationId: linked.id, value: 200,
      periodStart: "2026-01-01", periodEnd: "2027-01-01", sliceKey: "2026-01" }),
    observation({ id: "obs-unpaired", publicationId: nearWeb.id, value: 700,
      periodStart: "2025-01-01", periodEnd: "2025-01-31", sliceKey: "2025-01" }),
    observation({ id: "obs-post-shared-cumulative", publicationId: shared.id, value: 999,
      periodStart: null, periodEnd: null, sliceKey: "2026-12", basis: "cumulative", asOf: "2027-01-03T12:00:00.000Z" }),
  ];
  await runMeasurements({ action: "import", operationId: `f7-post-stats-${randomUUID()}`,
    expectedConfigRevision: configRevision,
    reports: reports.map((report) => ({ report, expectedReportRevision: null })),
    observations });

  for (const report of reports) {
    const importedReport = await runMeasurements({ action: "get-report", scope: postStatsScope, sliceKey: report.sliceKey }, reader);
    assert.equal(importedReport.report.start, report.start, `${report.sliceKey} report start remains bounded`);
    assert.equal(importedReport.report.end, report.end, `${report.sliceKey} report end remains bounded`);
    assert.deepEqual(importedReport.coverage, report.coverage, `${report.sliceKey} coverage remains bounded`);
  }
  await t.test("post counters become typed observations with identity, including unattributed legacy evidence", async () => {
    const read = async sliceKey => (await runMeasurements({ action: "get-report", scope: postStatsScope, sliceKey }, reader)).observations;
    const december = await read("2026-12");
    assert.ok(december.some(row => row.publicationId === shared.id && row.value === 810 &&
      (row.providerId ?? row.provenance?.providerId) === shared.providerId));
    const january = await read("2026-01");
    for (const [send, opens, clicks] of [[linkedPromoA, 30, 7], [linkedPromoB, 20, 5]]) {
      const counters = january.filter(row => row.publicationId === send.id);
      assert.deepEqual(counters.map(row => row.value).sort((a, b) => a - b), [clicks, opens]);
      assert.ok(counters.every(row => (row.providerId ?? row.provenance?.providerId) === send.providerId));
    }
    const legacy = await read("2025-03");
    assert.deepEqual(legacy.map(row => row.value).sort((a, b) => a - b), [2, 11]);
    assert.ok(legacy.every(row => !row.publicationId && !(row.providerId ?? row.provenance?.providerId)));
  });

  const handler = forecast.createAudienceForecastHandler({ dataApi: reader, now: () => now,
    onError: (error) => t.diagnostic(error.message) });
  async function selected(horizon) {
    const query = queryFor(horizon);
    const summary = body(await handler(event(query)));
    return body(await handler(event({ ...query, activityId,
      configRevision: summary.versions.configRevision,
      dataRevision: String(summary.versions.dataRevision),
      calculationVersion: String(summary.versions.calculationVersion) })));
  }

  await t.test("a combined issue contributes once and unpaired web measurements do not produce editions", async () => {
    const response = await selected(30);
    const thirty = activityOf(response);
    const ranking = response.rankings.total.find(row => row.activityId === activityId);
    const result = response.results.find(row => row.resultId === ranking.resultId);
    assert.deepEqual([result.value, result.effortHours, result.perHour], [100, 1, 100]);
    assert.equal(thirty.baseline.value, 100);
    assert.equal(thirty.baseline.sampleSize, 1);
    assert.deepEqual(thirty.baseline.evidence.samples.map(row => [row.publicationId, row.value]), [[shared.id, 100]]);
    assert.ok(thirty.baseline.evidence.exclusions.some(({ observationId, reason }) =>
      observationId === "obs-post-shared-cumulative" && /cumulative|age-aligned|window/u.test(reason)));
    assert.ok(thirty.baseline.evidence.exclusions.some(row => row.publicationId === nearWeb.id && row.reason),
      "a matching title and date cannot qualify unpaired web views");
    const original = (await runMeasurements({ action: "get-observation", id: "obs-post-shared-30" }, reader)).observation;
    await runMeasurements({ action: "correct", operationId: "f7-correct", expectedConfigRevision: configRevision,
      observationId: original.id, expectedRevision: original.revision, value: 130,
      provenance: { source: "owner", reference: "f7-shared-correction" } });
    const corrected = activityOf(await selected(30));
    assert.equal(corrected.baseline.value, 130);
    assert.equal(corrected.baseline.sampleSize, 1);
    assert.deepEqual(corrected.baseline.evidence.samples.map(row => [row.publicationId, row.value, row.correction.value]),
      [[shared.id, 130, 130]]);
  });

  await t.test("Beehiiv rediscovery preserves promotion evidence and the single forecast sample", async () => {
    const { runCatalogStore } = await import("../../infra/audience-catalog-store.mjs");
    const { default: collector } = await import("../../infra/content-stats-collector.cjs");
    const data = publications.map(item => ({
      id: item.providerId, platform: item.channel, status: "confirmed", web_url: item.url,
      title: item.providerId === linked.providerId ? "Linked issue revised" : item.title,
      publish_date: Date.parse(item.publishedAt) / 1000,
    }));
    const discovery = await runCatalogStore({ action: "discover", operationId: "f7-rediscover", sourceId }, {
      dataApi: writer, now: () => now,
      acquire: source => collector.acquireCatalogPublications(source, {
        now, readBeehiivApiKey: async () => "fixture-key",
        fetch: async () => new Response(JSON.stringify({ data, limit: 100, page: 1,
          total_results: data.length, total_pages: 1 }), { headers: { "content-type": "application/json" } }),
      }),
    });
    const replay = await runCatalogStore({ action: "discover", operationId: "f7-rediscover", sourceId }, {
      dataApi: writer, now: () => now, acquire: () => assert.fail("replay contacted the provider")
    });
    const expectedMonths = [...new Set(publications.map(item => item.publishedAt.slice(0, 7)))].sort();
    assert.deepEqual(discovery.publicationMonths, expectedMonths);
    assert.deepEqual(replay.publicationMonths, expectedMonths);
    const refreshed = (await runCatalog({ action: "get", sourceId, url: linked.url }, reader)).publication;
    assert.equal(refreshed.id, linked.id);
    assert.equal(refreshed.title, "Linked issue revised", "discovery must apply the updated provider title");
    const annual = activityOf(await selected(365)).baseline;
    assert.deepEqual([annual.value, annual.sampleSize], [200, 1]);
    assert.deepEqual(annual.evidence.samples.map(row => row.publicationId), [linked.id]);
    assert.ok(Array.isArray(refreshed.newsletterPromotions), "verified links must survive rediscovery");
    const links = record => record.newsletterPromotions.map(({ promotionId, revision, provenance }) =>
      [promotionId, revision, provenance.reference]).sort();
    assert.deepEqual(links(refreshed), links(linkedAfterRelation));
    assert.deepEqual(links(refreshed).map(([id, , reference]) => [id, reference]),
      [[linkedPromoA.id, "linked-a"], [linkedPromoB.id, "linked-b"]].sort());
    for (const item of [linkedPromoA, linkedPromoB]) {
      const send = (await runCatalog({ action: "get", sourceId, providerId: item.providerId }, reader)).publication;
      assert.deepEqual([send.id, send.url], [item.id, null]);
    }
  });

  await t.test("two, one and zero verified promotions change the same annual edition", async () => {
    const annual = async () => activityOf(await selected(365)).baseline;
    const checkLinked = async () => {
      const baseline = await annual();
      assert.deepEqual([baseline.value, baseline.sampleSize], [200, 1]);
      assert.deepEqual(baseline.evidence.samples.map(row => [row.publicationId, row.value]), [[linked.id, 200]]);
    };
    await checkLinked();
    assert.ok(Array.isArray(linkedAfterRelation.newsletterPromotions));
    assert.deepEqual(linkedAfterRelation.newsletterPromotions.map(row => row.promotionId).sort(),
      [linkedPromoA.id, linkedPromoB.id].sort());
    for (const send of [linkedPromoB, linkedPromoA]) {
      const current = (await runCatalog({ action: "get", id: linked.id }, reader)).publication;
      const link = current.newsletterPromotions.find(row => row.promotionId === send.id);
      await runCatalog({ action: "import", operationId: "f7-remove-" + send.id, expectedConfigRevision: configRevision,
        publications: [], newsletterPromotions: [{ publicationId: null, promotionId: send.id,
          provenance: archiveProvenance("withdrawn"), expectedRevision: link.revision }] });
      if (send === linkedPromoB) await checkLinked();
    }
    const unpaired = await annual();
    assert.equal(unpaired.value, null);
    assert.equal(unpaired.sampleSize, 0);
    assert.ok(unpaired.evidence.exclusions.some(row => row.publicationId === linked.id && row.reason));
    assert.equal((await runCatalog({ action: "get", id: emailOnly.id }, reader)).publication.url, null);
  });
});
