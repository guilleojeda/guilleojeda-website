import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createAudienceHistoryHandler } from "../../infra/audience-sql-history.mjs";
import { projectConfirmedMeasurementSnapshot, readConfirmedMeasurementSnapshot } from "../../infra/audience-measurement-projection.mjs";

const enabled = process.env.RUN_AUDIENCE_MEASUREMENTS_ACCEPTANCE === "1";
const options = {
  skip: enabled ? false : "Set RUN_AUDIENCE_MEASUREMENTS_ACCEPTANCE=1 and use a disposable measurement database",
  timeout: 20 * 60 * 1000,
};
const configRevision = "f7".repeat(20);
const now = new Date("2027-01-05T12:00:00.000Z");
const videoId = "QKM876A_AM4";

function event(query, path = "/api/audience") {
  const rawQueryString = new URLSearchParams(query).toString();
  return { version: "2.0", routeKey: "$default", rawPath: path, path, rawQueryString,
    headers: { accept: "application/json" }, queryStringParameters: query,
    requestContext: { http: { method: "GET", path, protocol: "HTTP/1.1" } } };
}

function scope(surfaceId, kind, selector = {}) {
  return { surfaceId, provider: kind === "recordings" ? "youtube" : kind === "postStats" ? "beehiiv" : "owner",
    kind, definitionVersion: 1, timeZone: "UTC", selector };
}

function catalogArtifact() {
  return {
    revision: configRevision,
    previousRevision: null,
    sources: [
      { id: "caylent", acquisition: "manual", language: "en", selector: {} },
      { id: "builder-center", acquisition: "manual", language: null, selector: {} },
      { id: "donde-aprendo-aws", acquisition: "manual", language: "es", selector: {} },
      { id: "simple-aws", acquisition: "manual", language: "en", selector: {} },
    ],
    references: {
      talks: [{ id: "com317", title: "COM317", language: "es", status: "delivered" }],
      deliveries: [{ id: "com317/r1", talkId: "com317", kind: "talk", language: "es", status: "delivered",
        delivery: { earliest: "2026-12-01", latest: "2026-12-01" } }],
      recordings: [{ id: "recording-com317", videoId, talkIds: ["com317"], deliveryIds: ["com317/r1"],
        language: "es", scope: "attributable", evidence: "owner recording catalog" }],
      books: [], courses: [],
      activities: [
        { id: "article:retro:es", type: "article", surface: "donde-aprendo-aws", language: "es", title: "Artículo retrospectivo" },
        { id: "newsletter:simple-aws:en", type: "newsletter", surface: "simple-aws", language: "en", title: "Simple AWS" },
      ],
      assumptions: [],
      effort: [{ id: "article-effort", activityId: "article:retro:es", minutes: 60 },
        { id: "newsletter-effort", activityId: "newsletter:simple-aws:en", minutes: 60 }],
    },
    measurement: { schemaVersion: 15, definitionVersion: 1, selectors: {
      newsletter: { id: "simple-aws", publicationId: "simple-aws-edition", language: "en" },
      audienceReach: { builderAuthority: "private", recordings: [{ videoId, language: "es", scope: "attributable" }] },
    } },
  };
}

function report(scopeValue, sliceKey, start, end, observedAt) {
  return { scope: scopeValue, sliceKey, start, end, observedAt,
    coverage: [{ start, end, status: "complete" }], rows: [] };
}

function observation({ id, report: reportValue, metric, value, unit, publicationId, recordingId, language, measure, basis = "period" }) {
  return { id, report: { scope: reportValue.scope, sliceKey: reportValue.sliceKey }, metric, value, unit,
    ...(publicationId ? { publicationId } : {}), ...(recordingId ? { recordingId, subjectKey: `recording:${recordingId}` } : {}),
    ...(language ? { language } : {}), ...(measure ? { measure } : {}), basis,
    periodStart: recordingId ? "2026-12-21" : "2026-11-01", periodEnd: recordingId ? "2026-12-22" : "2026-12-01", asOf: recordingId ? "2026-12-21T12:00:00.000Z" : null,
    observedAt: recordingId ? "2026-12-21T12:00:00.000Z" : "2026-12-02T12:00:00.000Z", provenance: recordingId
      ? { source: "youtube", videoId: recordingId, scopeId: null }
      : { source: reportValue.scope.provider, reference: id }, coverage: "complete" };
}

function resultRows(body, format, language = "all") {
  return body.groups.contentReach.results.filter((row) => row.format === format && row.language === language && row.period === "total");
}

function valueOf(body, format, language = "all") {
  const rows = resultRows(body, format, language);
  assert.equal(rows.length, 1, `one ${format}/${language} total row`);
  return rows[0].value;
}

function fakeS3({ body, fail = false } = {}) {
  let stored = body;
  const calls = [];
  return { calls, get body() { return stored; }, s3: { async send(command) {
    const name = command?.constructor?.name ?? "";
    calls.push(name);
    if (/GetObjectCommand/u.test(name)) {
      if (stored === undefined) { const error = new Error("missing"); error.name = "NoSuchKey"; throw error; }
      return { Body: { transformToString: async () => stored } };
    }
    if (/PutObjectCommand/u.test(name)) {
      if (fail) { const error = new Error("synthetic S3 outage"); error.name = "ServiceUnavailable"; throw error; }
      stored = typeof command.input.Body === "string" ? command.input.Body : Buffer.from(command.input.Body).toString("utf8");
      return { ETag: '"f7-etag"' };
    }
    throw new Error(`unexpected S3 command ${name}`);
  } } };
}

test("F7 retrospective article, edition, and recording corrections converge in History, Forecast, Comparison, and JSON", options, async (t) => {
  assert.match(process.env.AUDIENCE_CATALOG_DATABASE ?? "", /^audience_catalog_test_[a-z0-9_]+$/u);
  const catalog = await import("../../scripts/audience-catalog.mjs");
  const measurements = await import("../../scripts/audience-measurements.mjs");
  const forecast = await import(`../../infra/audience-sql-forecast.mjs?f7retro=${Date.now()}`);
  const publisher = await import("../../infra/audience-measurements.cjs");
  const writer = await catalog.createCatalogDataApi(process.env);
  const reader = await catalog.createCatalogDataApi(process.env);
  const runCatalog = (command, api = writer) => catalog.runCatalog(command, { dataApi: api });
  const runMeasurements = (command, api = writer) => measurements.runAudienceMeasurements(command, { dataApi: api });

  await runCatalog({ action: "migrate" });
  await runMeasurements({ action: "migrate" });
  await runCatalog({ action: "config", operationId: `f7-config-${randomUUID()}`, expectedConfigRevision: null,
    artifact: catalogArtifact() });

  await runCatalog({ action: "add", operationId: `f7-article-${randomUUID()}`, publication: {
    sourceId: "donde-aprendo-aws", providerId: "retro-article", title: "Artículo retrospectivo", language: "es",
    publishedAt: "2026-11-01", url: "https://dondeaprendoaws.com/blog/retro-article", channel: "web" } }, reader);
  const article = (await runCatalog({ action: "get", sourceId: "donde-aprendo-aws", providerId: "retro-article" }, reader)).publication;
  await runCatalog({ action: "add", operationId: `f7-edition-${randomUUID()}`, publication: {
    sourceId: "simple-aws", providerId: "simple-aws-edition", title: "Retro edition", language: "en",
    publishedAt: "2026-11-01", url: "https://newsletter.simpleaws.dev/p/retro-edition", channel: "both" } }, reader);
  const edition = (await runCatalog({ action: "get", sourceId: "simple-aws", providerId: "simple-aws-edition" }, reader)).publication;
  assert.ok(article?.id && edition?.id, "catalog must return both retrospective publications");

  const articleReport = report(scope("donde-aprendo-aws", "observation", { source: "owner" }), "retro-article", "2026-11-01", "2026-12-01", "2026-12-02T12:00:00.000Z");
  const editionReport = report(scope("simple-aws", "postStats", { publicationId: "simple-aws-edition", language: "en" }), "2026-11", "2026-11-01", "2026-12-01", "2026-12-02T12:00:00.000Z");
  const recordingReport = report(scope("youtube", "recordings", { recordings: [{ videoId, language: "es", scope: "attributable" }] }), "2026-12", "2026-12-21", "2026-12-22", "2026-12-21T12:00:00.000Z");
  const articleObs = observation({ id: "retro-article-observation", report: articleReport, metric: "content-performance", value: 123,
    unit: "article-views", publicationId: article.id, language: "es", measure: "article-views" });
  const editionObs = observation({ id: "retro-edition-observation", report: editionReport, metric: "content-performance", value: 200,
    unit: "article-views", publicationId: edition.id, language: "en", measure: "article-views" });
  const recordingObs = observation({ id: "retro-recording-observation", report: recordingReport, metric: "recording-views", value: 42,
    unit: "views", recordingId: videoId, language: "es", basis: "cumulative" });
  const status = await runCatalog({ action: "status" }, reader);
  await runMeasurements({ action: "import", operationId: `f7-import-${randomUUID()}`, expectedConfigRevision: status.configRevision,
    reports: [{ report: articleReport, expectedReportRevision: null }, { report: editionReport, expectedReportRevision: null },
      { report: recordingReport, expectedReportRevision: null }], observations: [articleObs, editionObs, recordingObs] });
  const afterImport = await runMeasurements({ action: "status" }, reader);
  await runMeasurements({ action: "select", operationId: `f7-select-${randomUUID()}`, expectedConfigRevision: status.configRevision,
    expectedDataRevision: afterImport.dataRevision, selections: [
      { observationId: articleObs.id, purpose: "content-performance" },
      { observationId: editionObs.id, purpose: "content-performance" },
      { observationId: recordingObs.id, purpose: "recording-views" },
    ] });

  const readSnapshot = () => readConfirmedMeasurementSnapshot({ dataApi: reader });
  const project = async () => projectConfirmedMeasurementSnapshot(await readSnapshot(), { now });
  const initial = await project();
  assert.equal(valueOf(initial, "articles", "es"), 123, "initial article reaches public JSON");
  assert.equal(valueOf(initial, "articles", "en"), 200, "initial edition reaches public JSON");
  assert.equal(valueOf(initial, "recordings", "es"), 42, "initial recording reaches public JSON");

  const forecastHandler = forecast.createAudienceForecastHandler({ dataApi: reader, now: () => now,
    onError: (error) => t.diagnostic(error.message) });
  const forecastQuery = { horizon: "30", language: "en", metric: "reach", sort: "total", surface: "simple-aws" };
  const forecastResponse = await forecastHandler(event(forecastQuery, "/api/audience/forecast"));
  assert.equal(forecastResponse.statusCode, 200);
  const forecastBody = JSON.parse(forecastResponse.body);
  const editionActivity = forecastBody.activities.find((row) => row.id === "newsletter:simple-aws:en");
  assert.ok(editionActivity, "forecast exposes the edition activity");
  const selectedForecastResponse = await forecastHandler(event({ ...forecastQuery, activityId: editionActivity.id,
    configRevision: forecastBody.versions.configRevision, dataRevision: String(forecastBody.versions.dataRevision),
    calculationVersion: String(forecastBody.versions.calculationVersion) }, "/api/audience/forecast"));
  assert.equal(selectedForecastResponse.statusCode, 200, selectedForecastResponse.body);
  const selectedForecast = JSON.parse(selectedForecastResponse.body);
  const editionRanking = selectedForecast.rankings.total.find((row) => row.activityId === editionActivity.id);
  const editionResult = selectedForecast.results.find((row) => row.resultId === editionRanking.resultId);
  assert.equal(editionResult.value, 200, "forecast initially uses the edition observation");

  const published = fakeS3();
  await publisher.publishAudienceMeasurements({ readSnapshot, s3: published.s3,
    bucket: "f7-private-bucket", key: "audience/rehearsal/f7/current.json", now });
  const servedInitial = published.body;
  assert.equal(valueOf(JSON.parse(servedInitial), "articles", "es"), 123);

  const history = createAudienceHistoryHandler({ dataApi: reader,
    readPublished: async () => ({ output: JSON.parse(published.body), etag: '"f7-etag"', publishedAt: now.toISOString() }),
    readConfirmed: async ({ transactionId }) => {
      const snapshot = await readConfirmedMeasurementSnapshot({ dataApi: reader, transactionId });
      return { output: projectConfirmedMeasurementSnapshot(snapshot, { now }), updatedAt: snapshot.updatedAt };
    }, now: () => now });
  const graphResponse = await history(event({ start: "2026-12-01", end: "2027-01-01", language: "all" }));
  assert.equal(graphResponse.statusCode, 200, graphResponse.body);
  const graph = JSON.parse(graphResponse.body);
  const versions = Object.fromEntries(["configRevision", "dataRevision", "calculationVersion"]
    .map((key) => [key, String(graph.versions[key])]));
  const comparisonResponse = await history(event({ panel: "publication", ...versions }));
  assert.equal(comparisonResponse.statusCode, 200, comparisonResponse.body);
  const comparison = JSON.parse(comparisonResponse.body);
  assert.equal(comparison.publicComparison.status, "up-to-date");
  assert.equal(comparison.publicComparison.confirmedReach.results.find((row) => row.format === "recordings" && row.language === "es" && row.period === "total").value, 42);

  const currentRows = async () => {
    const values = [];
    for (const id of [articleObs.id, editionObs.id, recordingObs.id]) values.push((await runMeasurements({ action: "get-observation", id }, reader)).observation);
    return values;
  };
  for (const [id, value, reference] of [[articleObs.id, 99, "f7 article correction"], [editionObs.id, 175, "f7 edition correction"], [recordingObs.id, 33, "f7 recording correction"]]) {
    const current = (await runMeasurements({ action: "get-observation", id }, reader)).observation;
    const result = await runMeasurements({ action: "correct", operationId: `f7-correct-${id}`, expectedConfigRevision: status.configRevision,
      observationId: id, expectedRevision: current.revision, value, provenance: { source: "owner", reference } });
    assert.equal(result.receipt.operationId, `f7-correct-${id}`);
  }
  const corrected = await project();
  assert.equal(valueOf(corrected, "articles", "es"), 99, "article correction reaches projection");
  assert.equal(valueOf(corrected, "articles", "en"), 175, "edition correction reaches projection");
  assert.equal(valueOf(corrected, "recordings", "es"), 33, "recording correction reaches projection");
  const correctedRows = await currentRows();
  assert.deepEqual(correctedRows.map((row) => [row.originalValue, row.value, row.correction?.value]), [[123, 99, 99], [200, 175, 175], [42, 33, 33]]);

  const staleResponse = await history(event({ panel: "publication", ...versions }));
  assert.equal(staleResponse.statusCode, 409, "old comparison version is rejected after retrospective corrections");
  const correctedGraphResponse = await history(event({ start: "2026-12-01", end: "2027-01-01", language: "all" }));
  const correctedGraph = JSON.parse(correctedGraphResponse.body);
  const correctedVersions = Object.fromEntries(["configRevision", "dataRevision", "calculationVersion"]
    .map((key) => [key, String(correctedGraph.versions[key])]));
  const pendingResponse = await history(event({ panel: "publication", ...correctedVersions }));
  assert.equal(pendingResponse.statusCode, 200);
  const pending = JSON.parse(pendingResponse.body);
  assert.equal(pending.publicComparison.status, "pending");
  assert.equal(pending.publicComparison.confirmedReach.results.find((row) => row.format === "articles" && row.language === "es" && row.period === "total").views, 99);
  assert.equal(pending.publicSummary.groups.contentReach.results.find((row) => row.format === "recordings" && row.language === "es" && row.period === "total").value, 42);

  const failed = fakeS3({ body: servedInitial, fail: true });
  await assert.rejects(() => publisher.publishAudienceMeasurements({ readSnapshot, s3: failed.s3,
    bucket: "f7-private-bucket", key: "audience/rehearsal/f7/current.json", now }), (error) => error.code === "OUTPUT_WRITE_FAILED");
  assert.equal(failed.body, servedInitial, "failed publication leaves the old JSON served");
  const retry = fakeS3({ body: servedInitial });
  await publisher.publishAudienceMeasurements({ readSnapshot, s3: retry.s3,
    bucket: "f7-private-bucket", key: "audience/rehearsal/f7/current.json", now });
  assert.equal(valueOf(JSON.parse(retry.body), "articles", "es"), 99);
  assert.equal(valueOf(JSON.parse(retry.body), "articles", "en"), 175);
  assert.equal(valueOf(JSON.parse(retry.body), "recordings", "es"), 33);

  const selectedArticle = await history(event({ panel: "article", source: "donde-aprendo-aws", publicationId: article.id,
    language: "es", start: "2026-11-01", end: "2026-12-01", ...correctedVersions }));
  assert.equal(selectedArticle.statusCode, 200, selectedArticle.body);
  const articleDetail = JSON.parse(selectedArticle.body);
  const correctedArticleDetail = articleDetail.observations.find((row) => row.id === articleObs.id);
  assert.equal(correctedArticleDetail.value, 99, "History article detail reads the corrected observation");
  assert.equal(correctedArticleDetail.coverage, "complete");
  await t.test("all three corrected records are retained with original value, correction, selection, and coverage", async () => {
    const rows = await currentRows();
    assert.ok(rows.every((row) => row.correction?.set && row.coverage === "complete"));
    const selected = [];
    for (const id of [articleObs.id, editionObs.id, recordingObs.id]) {
      const read = await runMeasurements({ action: "get-observation", id }, reader);
      assert.ok(read.selections.length > 0);
      selected.push(id);
    }
    assert.deepEqual([...new Set(selected)].sort(), [articleObs.id, editionObs.id, recordingObs.id].sort());
  });
});
