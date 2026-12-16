import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

const enabled = process.env.RUN_AUDIENCE_MEASUREMENTS_ACCEPTANCE === "1";
const options = {
  skip: enabled ? false : "Set RUN_AUDIENCE_MEASUREMENTS_ACCEPTANCE=1 and use a disposable forecast database",
  timeout: 20 * 60 * 1000,
};
const databasePattern = /^audience_catalog_test_[a-z0-9_]+$/u;
const start = "2026-01-01";
const end = "2026-01-31";
const now = new Date("2027-04-01T12:00:00.000Z");

const sources = {
  strict: { id: "personal-site", language: "en", hostname: "guilleojeda.com", activityId: "article:personal-site:en" },
  uncorroborated: { id: "aws-for-engineers", language: "en", hostname: "awsforengineers.com", activityId: "article:aws-for-engineers:en" },
  conditional: { id: "donde-aprendo-aws", language: "es", hostname: "dondeaprendoaws.com", activityId: "article:donde-aprendo-aws:es" },
};

const cases = {
  strictPartial: { key: "strict-partial", source: sources.strict, title: "Strict partial", path: "/context/strict-partial", publishedAt: start, validEnd: "2026-01-16", provenance: "archive" },
  conditionalRoute: { key: "conditional-route", source: sources.conditional, title: "Conditional route", path: "/context/conditional-route", publishedAt: start, validEnd: "2026-01-16", pending: true, provenance: "archive" },
  conditionalCapture: { key: "conditional-capture", source: sources.conditional, title: "Conditional capture", path: "/context/conditional-capture", publishedAt: start, validEnd: end, provenance: "archive" },
  uncorroboratedCapture: { key: "uncorroborated-capture", source: sources.uncorroborated, title: "Uncorroborated capture", path: "/context/uncorroborated-capture", publishedAt: start, validEnd: end, provenance: "deployment" },
  clickPartial: { key: "click-partial", source: sources.conditional, title: "Partial clicks", path: "/context/click-partial", publishedAt: start, validEnd: end, provenance: "archive" },
  clickControl: { key: "click-control", source: sources.strict, title: "Click control", path: "/context/click-control", publishedAt: start, validEnd: end, provenance: "archive" },
};

function selector(hostname) { return { propertyId: "424203315", hostname, timeZone: "UTC", recordedSince: "2026-01-01" }; }
function scope(source, kind) { return { surfaceId: source.id, provider: "ga4", kind, definitionVersion: 1, timeZone: "UTC", selector: selector(source.hostname) }; }
function coverage(mode) {
  return mode === "partial" ? [{ start, end: "2026-01-16", status: "complete" }, { start: "2026-01-16", end, status: "partial" }]
    : [{ start, end, status: "complete" }];
}
function report(source, kind, rows, mode = "complete", instrumentation = []) {
  return { scope: scope(source, kind), sliceKey: `context-${source.id}-${kind}`, start, end,
    observedAt: "2027-03-31T12:00:00.000Z", status: mode === "partial" ? "partial" : "complete", coverage: coverage(mode),
    qualifications: { instrumentation }, rows };
}
function artifact() {
  return {
    revision: "c".repeat(40), previousRevision: null,
    sources: Object.values(sources).map(source => ({ id: source.id, acquisition: "manual", language: null, selector: selector(source.hostname) })),
    references: { talks: [], deliveries: [], recordings: [], books: [], courses: [], effort: [], assumptions: [],
      activities: Object.values(sources).map(source => ({ id: source.activityId, type: "article", surface: source.id, language: source.language, title: source.id })) },
    measurement: { schemaVersion: 15, definitionVersion: 1,
      selectors: Object.fromEntries(Object.values(sources).map(source => [source.id, { ga4: selector(source.hostname) }])) },
  };
}
function publication(caseValue) {
  return { providerId: `context-${caseValue.key}`, title: caseValue.title, sourceId: caseValue.source.id,
    language: caseValue.source.language, publishedAt: caseValue.publishedAt, url: `https://${caseValue.source.hostname}${caseValue.path}`, channel: "web" };
}
function pathRows(publicationIds) {
  return Object.values(cases).flatMap(caseValue => {
    const base = { surfaceId: caseValue.source.id, path: caseValue.path, publicationId: publicationIds.get(caseValue.key), validStart: start, validEnd: caseValue.validEnd,
      provenance: caseValue.provenance === "archive"
        ? { type: "archive", url: `https://${caseValue.source.hostname}${caseValue.path}`, publishedAt: caseValue.publishedAt }
        : { type: "deployment-manifest", reference: `context-${caseValue.key}` } };
    return caseValue.pending ? [base, { ...base, validStart: null, validEnd: null, provenance: { type: "deployment-manifest", reference: "pending-context-route" } }] : [base];
  });
}
function trafficRows() {
  return [
    { date: start, language: "en", path: cases.strictPartial.path, views: 7 },
    { date: start, language: "es", path: cases.conditionalRoute.path, views: 7 },
    { date: start, language: "unassigned", path: cases.conditionalRoute.path, views: null },
    { date: start, language: "es", path: cases.conditionalCapture.path, views: 7 },
    { date: start, language: "unassigned", path: cases.conditionalCapture.path, views: null },
    { date: start, language: "en", path: cases.uncorroboratedCapture.path, views: 7 },
    { date: start, language: "unassigned", path: cases.uncorroboratedCapture.path, views: null },
    { date: start, language: "es", path: cases.clickPartial.path, views: 7 },
    { date: start, language: "en", path: cases.clickControl.path, views: 7 },
  ];
}
function outboundRows() {
  return [
    { date: start, language: "es", path: cases.clickPartial.path, destinationId: "robot-runner", clicks: 5 },
    { date: start, language: "unassigned", path: cases.clickPartial.path, destinationId: "robot-runner", clicks: 5 },
    { date: "2026-01-02", language: "es", path: cases.clickPartial.path, destinationId: "robot-runner", clicks: null },
    { date: start, language: "en", path: cases.clickControl.path, destinationId: "robot-runner", clicks: 5 },
  ];
}
function event(query) {
  return { version: "2.0", routeKey: "$default", rawPath: "/api/audience/forecast", path: "/api/audience/forecast",
    rawQueryString: new URLSearchParams(query).toString(), headers: { accept: "application/json" }, queryStringParameters: query,
    requestContext: { http: { method: "GET", path: "/api/audience/forecast", protocol: "HTTP/1.1" } } };
}
function body(response) { assert.equal(response.statusCode, 200, response.body); return JSON.parse(response.body); }
function measurement(activity, publicationId) {
  const evidence = activity.baseline.evidence;
  const rows = [...(evidence.samples ?? []), ...(evidence.exclusions ?? [])]
    .filter(row => row.publicationId === publicationId && row.evidenceKind !== "rate-exclusion");
  assert.equal(rows.length, 1, `one complete evidence row for ${publicationId}`);
  return rows[0];
}
function numericValue(row) { return row.value ?? row.knownValue; }
function assertQuantity(row, expected, label) {
  assert.equal(numericValue(row), expected.value, `${label}: selected subtotal`);
  assert.equal(row.quantityStatus, expected.quantityStatus, `${label}: quantity status`);
  assert.equal(row.coverage, expected.coverage, `${label}: coverage`);
  assert.equal(row.basis ?? "observed", expected.basis, `${label}: basis`);
}
async function selectedActivity(handler, source, activityId, articleBasis) {
  const query = { horizon: "30", language: source.language, metric: "reach", sort: "total", surface: source.id, articleBasis };
  const summary = body(await handler(event(query)));
  const versions = Object.fromEntries(Object.entries(summary.versions).map(([key, value]) => [key, String(value)]));
  return body(await handler(event({ ...query, activityId, ...versions }))).activities.find(({ id }) => id === activityId);
}

test("cohort SQL keeps article, capture, route and click context independent", options, async () => {
  assert.match(process.env.AUDIENCE_CATALOG_DATABASE ?? "", databasePattern);
  const catalog = await import("../../scripts/audience-catalog.mjs");
  const measurements = await import("../../scripts/audience-measurements.mjs");
  const runCatalog = (command, api) => catalog.runCatalog(command, { dataApi: api });
  const runMeasurements = (command, api) => measurements.runAudienceMeasurements(command, { dataApi: api });
  const writer = await catalog.createCatalogDataApi(process.env);
  const reader = await catalog.createCatalogDataApi(process.env);
  await runCatalog({ action: "migrate" }, writer);
  await runMeasurements({ action: "migrate" }, writer);
  await runCatalog({ action: "config", operationId: `context-config-${randomUUID()}`, expectedConfigRevision: null, artifact: artifact() }, writer);
  const publications = Object.values(cases).map(publication);
  await runCatalog({ action: "import", operationId: `context-publications-${randomUUID()}`, publications }, writer);
  const publicationIds = new Map();
  for (const item of publications) {
    const saved = await runCatalog({ action: "get", sourceId: item.sourceId, providerId: item.providerId }, reader);
    publicationIds.set(item.providerId.replace("context-", ""), saved.publication.id);
  }
  const rows = trafficRows();
  const strictClaim = [{ start, end, paths: [cases.strictPartial.path], reference: "strict-context", exhaustive: true }];
  const clickClaim = [{ start, end, paths: [cases.clickControl.path], reference: "click-context", exhaustive: true }];
  const conditionalRouteClaim = [{ start, end, paths: [cases.conditionalRoute.path], reference: "conditional-route-context", exhaustive: true }];
  const reportList = [
    { report: report(sources.strict, "traffic", rows.filter(row => [cases.strictPartial.path, cases.clickControl.path].includes(row.path)), "complete", strictClaim), expectedReportRevision: null },
    { report: report(sources.strict, "outbound", outboundRows().filter(row => row.path === cases.clickControl.path), "complete", clickClaim), expectedReportRevision: null },
    { report: report(sources.uncorroborated, "traffic", rows.filter(row => row.path === cases.uncorroboratedCapture.path), "complete"), expectedReportRevision: null },
    { report: report(sources.uncorroborated, "outbound", []), expectedReportRevision: null },
    { report: report(sources.conditional, "traffic", rows.filter(row => [cases.conditionalRoute.path, cases.conditionalCapture.path, cases.clickPartial.path].includes(row.path)), "complete", conditionalRouteClaim), expectedReportRevision: null },
    { report: report(sources.conditional, "outbound", outboundRows().filter(row => row.path === cases.clickPartial.path), "complete"), expectedReportRevision: null },
  ];
  const config = await runCatalog({ action: "status" }, reader);
  await runMeasurements({ action: "import", operationId: `context-reports-${randomUUID()}`, expectedConfigRevision: config.configRevision,
    publicationPaths: pathRows(publicationIds), reports: reportList }, writer);

  const forecast = await import(`../../infra/audience-sql-forecast.mjs?context=${Date.now()}`);
  const handler = forecast.createAudienceForecastHandler({ dataApi: reader, now: () => now });
  const findings = [];
  const check = async (label, callback) => {
    try { await callback(); } catch (error) { findings.push(`${label}: ${error.message}`); }
  };
  await check("strict finite 15/30", async () => {
    const activity = await selectedActivity(handler, sources.strict, sources.strict.activityId, "strict");
    assertQuantity(measurement(activity, publicationIds.get(cases.strictPartial.key)),
      { value: 7, quantityStatus: "partial", coverage: "partial", basis: "observed" }, "strict finite 15/30");
  });
  await check("estimated finite capture partial without corroboration", async () => {
    const activity = await selectedActivity(handler, sources.uncorroborated, sources.uncorroborated.activityId, "estimated");
    assertQuantity(measurement(activity, publicationIds.get(cases.uncorroboratedCapture.key)),
      { value: 7, quantityStatus: "partial", coverage: "partial", basis: "observed" }, "estimated finite capture partial without corroboration");
  });
  await check("estimated finite plus pending route", async () => {
    const activity = await selectedActivity(handler, sources.conditional, sources.conditional.activityId, "estimated");
    assertQuantity(measurement(activity, publicationIds.get(cases.conditionalRoute.key)),
      { value: 7, quantityStatus: "partial", coverage: "complete", basis: "conditional" }, "estimated finite plus pending route");
  });
  await check("null unassigned traffic keeps canonical unresolved measurement", async () => {
    const publicationId = publicationIds.get(cases.conditionalRoute.key);
    const activity = await selectedActivity(handler, sources.conditional, sources.conditional.activityId, "estimated");
    const unresolved = measurement(activity, publicationId).unresolvedMeasurement;
    assert.ok(unresolved, "unassigned null traffic exposes unresolvedMeasurement");
    assert.equal(unresolved.language, "unassigned", "unresolved measurement keeps its language");
    assert.equal(unresolved.unit, "views", "unresolved measurement keeps its unit");
    assert.equal(unresolved.population, `article:${sources.conditional.id}:${publicationId}:unassigned`, "unresolved measurement keeps its population");
    assert.equal(unresolved.value, null, "unresolved null traffic has a null value");
    assert.equal(Object.hasOwn(unresolved, "knownValue"), false, "unresolved null traffic does not fabricate knownValue 0");
  });
  await check("estimated capture dependency", async () => {
    const activity = await selectedActivity(handler, sources.conditional, sources.conditional.activityId, "estimated");
    assertQuantity(measurement(activity, publicationIds.get(cases.conditionalCapture.key)),
      { value: 7, quantityStatus: "partial", coverage: "complete", basis: "conditional" }, "estimated capture dependency");
  });
  await check("partial clicks retain independent context", async () => {
    const activity = await selectedActivity(handler, sources.conditional, sources.conditional.activityId, "estimated");
    const clickPartialId = publicationIds.get(cases.clickPartial.key);
    assert.equal(numericValue(measurement(activity, clickPartialId)), 7, "complete views preserve their selected subtotal");
    const clickPartialRate = activity.baseline.evidence.rateExclusions?.find(row => row.publicationId === clickPartialId && row.destination === "robot-runner");
    assert.ok(clickPartialRate, "partial clicks retain an independent rate exclusion");
    assert.equal(clickPartialRate.knownValue, 5, "partial clicks retain their known subtotal");
    assert.equal(clickPartialRate.coverage, "partial", "partial click capture does not borrow view coverage");
  });
  await check("partial click unresolved measurement keeps independent context", async () => {
    const activity = await selectedActivity(handler, sources.conditional, sources.conditional.activityId, "estimated");
    const clickPartialId = publicationIds.get(cases.clickPartial.key);
    const clickPartialRate = activity.baseline.evidence.rateExclusions?.find(row => row.publicationId === clickPartialId && row.destination === "robot-runner");
    assert.ok(clickPartialRate, "partial clicks retain a rate exclusion for unresolved context");
    const unresolved = clickPartialRate.unresolvedMeasurement;
    assert.ok(unresolved, "partial clicks expose an independent unresolved measurement");
    assert.equal(unresolved.value, 5, "unresolved clicks keep their value");
    assert.equal(unresolved.quantityStatus, "partial", "unresolved clicks keep their quantity status");
    assert.equal(unresolved.basis, "observed", "unresolved clicks keep their observed basis");
    assert.equal(unresolved.language, "unassigned", "unresolved clicks keep their language");
    assert.deepEqual(unresolved.languageBases, ["legacy"], "unresolved clicks keep their origin basis");
    assert.equal(unresolved.unit, "clicks", "unresolved clicks keep their unit");
    assert.equal(unresolved.population, `article:${sources.conditional.id}:${clickPartialId}:unassigned`, "unresolved clicks keep their population");
    assert.equal(unresolved.coverage, "partial", "unresolved clicks keep their partial coverage");
    assert.equal(unresolved.knownValue, 5, "unresolved clicks keep their known subtotal");
  });
  await check("complete clicks retain independent capture", async () => {
    const activity = await selectedActivity(handler, sources.strict, sources.strict.activityId, "strict");
    const clickControlId = publicationIds.get(cases.clickControl.key);
    const clickControlRate = activity.baseline.evidence.rateExclusions?.find(row => row.publicationId === clickControlId && row.destination === "robot-runner");
    assert.ok(clickControlRate, "complete clicks remain represented when views are incomplete");
    assert.equal(clickControlRate.knownValue, 5, "complete clicks retain their own known subtotal");
    assert.equal(clickControlRate.coverage, "complete", "click capture does not inherit incomplete view coverage");
    assert.equal(clickControlRate.reason, "missing-compatible-traffic", "view incompatibility is the rate reason");
  });
  await check("incomplete views retain their own coverage", async () => {
    const activity = await selectedActivity(handler, sources.strict, sources.strict.activityId, "strict");
    const clickControlId = publicationIds.get(cases.clickControl.key);
    assert.equal(measurement(activity, clickControlId).coverage, "partial", "incomplete views retain their own coverage");
  });
  assert.deepEqual(findings, [], findings.join("\n"));
});
