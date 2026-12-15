import assert from "node:assert/strict";
import test from "node:test";
import { createCatalogDataApi, runCatalog } from "../../scripts/audience-catalog.mjs";
import { runAudienceMeasurements } from "../../scripts/audience-measurements.mjs";
import { normalizeReport } from "../../infra/audience-measurement-store.mjs";
import { instrumentationCoverage } from "../../infra/audience-instrumentation.mjs";
import { createAudienceForecastHandler } from "../../infra/audience-sql-forecast.mjs";

const enabled = process.env.RUN_AUDIENCE_MEASUREMENTS_ACCEPTANCE === "1";
const source = "personal-site";
const configRevision = "a".repeat(40);
const scope = { surfaceId: source, provider: "ga4", kind: "traffic", definitionVersion: 1, timeZone: "UTC", selector: { fixture: "instrumentation-correction" } };
const scopeFor = (sliceKey) => ({ ...scope, selector: { fixture: `${scope.selector.fixture}:${sliceKey}` } });
const rowsFor = (start, end) => {
  const rows = [];
  const prefix = start.slice(0, 8);
  for (let day = Number(start.slice(-2)); day < Number(end.slice(-2)); day += 1) {
    const date = `${prefix}${String(day).padStart(2, "0")}`;
    rows.push({ date, path: "/articles/post", language: "en", languageBasis: "native", views: day });
    rows.push({ date, path: "/else/post", language: "en", languageBasis: "native", views: day + 100 });
  }
  return rows;
};
const report = (sliceKey, start, end, qualifications, rows = rowsFor(start, end)) => ({
  scope: scopeFor(sliceKey), sliceKey, start, end, observedAt: "2026-02-01T12:00:00Z",
  coverage: [{ start, end, status: "complete" }],
  ...(qualifications === undefined ? {} : { qualifications }), rows,
});
const receiptCount = async (dataApi, operationId) => {
  const result = await dataApi("ExecuteStatement", { sql: "SELECT count(*) FROM audience_catalog.operation_receipt WHERE operation_id = :operation_id",
    parameters: [{ name: "operation_id", value: { stringValue: operationId } }] });
  const value = result.records?.[0]?.[0];
  return Number(value?.longValue ?? value?.stringValue ?? 0);
};
const initialQualifications = {
  instrumentation: [
    { start: "2026-01-01", end: "2026-01-06", section: "/articles/", reference: "positive-articles", exhaustive: true },
    { start: "2026-01-01", end: "2026-01-06", section: "/else", reference: "positive-else", exhaustive: true },
  ],
};

test("admission keeps native trailing-slash evidence while equivalent identities remain canonical", () => {
  const normalized = normalizeReport(report("scope-identity", "2026-01-01", "2026-01-02", {
    instrumentation: [
      { start: "2026-01-01", end: "2026-01-02", section: "/articles/", reference: "section", exhaustive: true },
      { start: "2026-01-01", end: "2026-01-02", paths: ["/a/", "/a"], reference: "paths", exhaustive: true },
    ],
  })).qualifications.instrumentation;
  assert.equal(normalized[0].section, "/articles/");
  assert.deepEqual(normalized[1].paths, ["/a/", "/a"]);
});

test("instrumentation corrections replace one claim window and preserve independent claims", { skip: !enabled, timeout: 600000 }, async () => {
  const dataApi = await createCatalogDataApi();
  const readApi = await createCatalogDataApi();
  const run = (command, api = dataApi) => runAudienceMeasurements(command, { dataApi: api });
  const catalog = (command) => runCatalog(command, { dataApi });
  const get = (sliceKey = "instrumentation") => run({ action: "get-report", scope: scopeFor(sliceKey), sliceKey }, readApi);
  await catalog({ action: "migrate" });
  await run({ action: "migrate" });
  await catalog({ action: "config", operationId: "instrumentation-config", expectedConfigRevision: null, artifact: {
    revision: configRevision, previousRevision: null,
    sources: [{ id: source, acquisition: "manual", language: "en", selector: {} }],
    references: { talks: [], deliveries: [], recordings: [], books: [], courses: [], activities: [], assumptions: [], effort: [] },
  } });

  const first = await run({ action: "replace-report", operationId: "instrumentation-positive", expectedConfigRevision: configRevision,
    expectedReportRevision: null, report: report("instrumentation", "2026-01-01", "2026-01-06", initialQualifications) });
  const initial = await get();
  assert.equal(initial.report.revision, first.report.revision);
  assert.equal(initial.rows.length, 10);
  const factsBefore = initial.rows.map(({ date, path, views }) => ({ date, path, views }));

  const omitted = await run({ action: "replace-report", operationId: "instrumentation-omitted", expectedConfigRevision: configRevision,
    expectedReportRevision: first.report.revision, report: report("instrumentation", "2026-01-03", "2026-01-04") });
  const afterOmission = await get();
  assert.deepEqual(afterOmission.rows.map(({ date, path, views }) => ({ date, path, views })), factsBefore,
    "an acquisition without instrumentation must preserve the facts");
  assert.deepEqual(afterOmission.report.qualifications, initial.report.qualifications,
    "omitting instrumentation must preserve both independent claims");

  const correction = await run({ action: "replace-report", operationId: "instrumentation-correction", expectedConfigRevision: configRevision,
    expectedReportRevision: omitted.report.revision, report: report("instrumentation", "2026-01-01", "2026-01-06", {
      instrumentation: [{ start: "2026-01-03", end: "2026-01-04", section: "/articles", reference: "corrected-articles", exhaustive: false, exceptions: [{ path: "/articles/post" }] }],
    }) });
  const corrected = await get();
  const correctedClaims = corrected.report.qualifications.instrumentation;
  assert.deepEqual(correctedClaims, [
    { start: "2026-01-01", end: "2026-01-03", section: "/articles/", reference: "positive-articles", exhaustive: true },
    { start: "2026-01-01", end: "2026-01-06", section: "/else", reference: "positive-else", exhaustive: true },
    { start: "2026-01-03", end: "2026-01-04", section: "/articles", reference: "corrected-articles", exhaustive: false, exceptions: [{ path: "/articles/post" }] },
    { start: "2026-01-04", end: "2026-01-06", section: "/articles/", reference: "positive-articles", exhaustive: true },
  ], "correction must replace only the /articles claim in the one-day window");
  assert.deepEqual(corrected.rows.map(({ date, path, views }) => ({ date, path, views })), factsBefore);

  const retired = await run({ action: "replace-report", operationId: "instrumentation-retire", expectedConfigRevision: configRevision,
    expectedReportRevision: correction.report.revision, report: report("instrumentation", "2026-01-04", "2026-01-05", { instrumentation: [] }) });
  const retiredRead = await get();
  assert.deepEqual(retiredRead.report.qualifications.instrumentation, [
    { start: "2026-01-01", end: "2026-01-03", section: "/articles/", reference: "positive-articles", exhaustive: true },
    { start: "2026-01-01", end: "2026-01-04", section: "/else", reference: "positive-else", exhaustive: true },
    { start: "2026-01-03", end: "2026-01-04", section: "/articles", reference: "corrected-articles", exhaustive: false, exceptions: [{ path: "/articles/post" }] },
    { start: "2026-01-05", end: "2026-01-06", section: "/else", reference: "positive-else", exhaustive: true },
    { start: "2026-01-05", end: "2026-01-06", section: "/articles/", reference: "positive-articles", exhaustive: true },
  ], "explicit empty instrumentation must retire all claims only for that day");
  assert.deepEqual(retiredRead.rows.map(({ date, path, views }) => ({ date, path, views })), factsBefore);

  const extended = await run({ action: "replace-report", operationId: "instrumentation-extended", expectedConfigRevision: configRevision,
    expectedReportRevision: null, report: report("instrumentation-extended", "2026-12-01", "2026-12-10", {
      instrumentation: [{ start: "2026-10-28", end: "2026-12-14", section: "/articles", reference: "extended-proof", exhaustive: true }],
    }) });
  await run({ action: "replace-report", operationId: "instrumentation-extended-acquisition", expectedConfigRevision: configRevision,
    expectedReportRevision: extended.report.revision, report: report("instrumentation-extended", "2026-12-10", "2026-12-14") });
  const extendedRead = await get("instrumentation-extended");
  assert.deepEqual(extendedRead.report.qualifications.instrumentation, [
    { start: "2026-10-28", end: "2026-12-14", section: "/articles", reference: "extended-proof", exhaustive: true },
  ], "a claim may extend beyond the current and later fact windows");

  const pathFormat = await run({ action: "replace-report", operationId: "instrumentation-path-format", expectedConfigRevision: configRevision,
    expectedReportRevision: null, report: report("instrumentation-path-format", "2026-01-01", "2026-01-06", {
      instrumentation: [{ start: "2026-01-01", end: "2026-01-06", paths: ["/articles/", "/articles/"], reference: "paths-positive", exhaustive: true }],
    }) });
  const pathCorrection = await run({ action: "replace-report", operationId: "instrumentation-path-correction", expectedConfigRevision: configRevision,
    expectedReportRevision: pathFormat.report.revision, report: report("instrumentation-path-format", "2026-01-01", "2026-01-06", {
      instrumentation: [{ start: "2026-01-03", end: "2026-01-04", paths: ["/articles"], reference: "paths-corrected", exhaustive: false }],
    }) });
  const pathRead = await get("instrumentation-path-format");
  assert.deepEqual(pathRead.report.qualifications.instrumentation, [
    { start: "2026-01-01", end: "2026-01-03", paths: ["/articles/", "/articles/"], reference: "paths-positive", exhaustive: true },
    { start: "2026-01-03", end: "2026-01-04", paths: ["/articles"], reference: "paths-corrected", exhaustive: false },
    { start: "2026-01-04", end: "2026-01-06", paths: ["/articles/", "/articles/"], reference: "paths-positive", exhaustive: true },
  ], "paths claims must be corrected by normalized path scope and retain exterior fragments");
  const pathReplay = await run({ action: "replace-report", operationId: "instrumentation-path-correction", expectedConfigRevision: configRevision,
    expectedReportRevision: pathFormat.report.revision, report: report("instrumentation-path-format", "2026-01-01", "2026-01-06", {
      instrumentation: [{ start: "2026-01-03", end: "2026-01-04", paths: ["/articles"], reference: "paths-corrected", exhaustive: false }],
    }) });
  assert.equal(pathReplay.dataRevision, pathCorrection.dataRevision, "paths correction replay must not advance the revision");
  const sectionCollision = await run({ action: "replace-report", operationId: "instrumentation-section-not-paths", expectedConfigRevision: configRevision,
    expectedReportRevision: pathCorrection.report.revision, report: report("instrumentation-path-format", "2026-01-01", "2026-01-06", {
      instrumentation: [{ start: "2026-01-03", end: "2026-01-04", section: "/articles", reference: "section-independent", exhaustive: false }],
    }) });
  const collisionRead = await get("instrumentation-path-format");
  assert.ok(collisionRead.report.qualifications.instrumentation.some((claim) => Array.isArray(claim.paths) && claim.reference === "paths-positive"));
  assert.ok(collisionRead.report.qualifications.instrumentation.some((claim) => claim.section === "/articles" && claim.reference === "section-independent"));
  assert.equal(sectionCollision.report.revision, pathCorrection.report.revision + 1);

  const replay = await run({ action: "replace-report", operationId: "instrumentation-retire", expectedConfigRevision: configRevision,
    expectedReportRevision: correction.report.revision, report: report("instrumentation", "2026-01-04", "2026-01-05", { instrumentation: [] }) });
  assert.deepEqual(replay.receipt, retired.receipt, "replaying the same retirement must return the original receipt");
  assert.equal(replay.dataRevision, retired.dataRevision, "replaying the same retirement must not advance the revision");
  assert.equal(replay.report.revision, retired.report.revision, "replaying the same retirement must not rewrite the report");
  await assert.rejects(() => run({ action: "replace-report", operationId: "instrumentation-stale", expectedConfigRevision: configRevision,
    expectedReportRevision: correction.report.revision, report: report("instrumentation", "2026-01-04", "2026-01-05", { instrumentation: [] }) }),
  (error) => /report_revision_conflict|concurrent|revision/iu.test(error.code ?? error.message));
});

test("grouped exact paths correct independently without losing evidence", { skip: !enabled, timeout: 600000 }, async () => {
  const dataApi = await createCatalogDataApi();
  const readApi = await createCatalogDataApi();
  const run = (command, api = dataApi) => runAudienceMeasurements(command, { dataApi: api });
  const groupedScope = { ...scope, selector: { propertyId: "424203315", hostname: "guilleojeda.com", timeZone: "UTC", recordedSince: "2026-01-01" } };
  const get = () => run({ action: "get-report", scope: groupedScope, sliceKey: "grouped-paths" }, readApi);
  const catalog = (command) => runCatalog(command, { dataApi });
  await catalog({ action: "migrate" });
  await run({ action: "migrate" });
  const previous = await catalog({ action: "status" });
  await catalog({ action: "config", operationId: "grouped-config", expectedConfigRevision: previous.configRevision, artifact: {
    revision: "b".repeat(40), previousRevision: previous.configRevision,
    sources: [{ id: source, acquisition: "manual", language: "en", selector: groupedScope.selector }],
    references: { talks: [], deliveries: [], recordings: [], books: [], courses: [], effort: [], assumptions: [],
      activities: [{ id: "article:personal-site:en", type: "article", surface: source, language: "en", title: "Grouped proof" }] },
    measurement: { schemaVersion: 15, definitionVersion: 1, selectors: { [source]: { ga4: groupedScope.selector } } },
  } });
  await catalog({ action: "add", operationId: "grouped-publication", publication: { id: "grouped-zero", sourceId: source,
    providerId: "grouped-zero", title: "Measured zero", language: "en", publishedAt: "2026-01-01", url: "https://guilleojeda.com/zero", channel: "web" } });
  await catalog({ action: "import", operationId: "grouped-route", publications: [], publicationPaths: [{ surfaceId: source,
    path: "/zero", publicationId: "grouped-zero", validStart: "2026-01-01", validEnd: "2026-02-01",
    provenance: { type: "owner-record", reference: "grouped-route" } }] });
  const facts = [
    { date: "2026-01-01", path: "/a", language: "en", languageBasis: "native", views: 1 },
    { date: "2026-01-01", path: "/zero", language: "en", languageBasis: "native", views: 0 },
    { date: "2026-01-15", path: "/b", language: "en", languageBasis: "native", views: 2 },
    { date: "2026-01-25", path: "/c", language: "en", languageBasis: "native", views: 3 },
  ];
  const factsForCompare = facts.map(({ date, path, views }) => ({ date, path, views }));
  const makeReport = (qualifications, overrides = {}) => {
    const start = overrides.start ?? "2026-01-01";
    const end = overrides.end ?? "2026-02-01";
    return {
      scope: groupedScope, sliceKey: "grouped-paths", start, end, observedAt: "2026-02-01T12:00:00Z",
      coverage: [{ start, end, status: "complete" }], qualifications, rows: facts, ...overrides,
    };
  };
  const initial = {
    instrumentation: [
      { start: "2026-01-01", end: "2026-02-01", paths: ["/a/", "/b", "/a", "/zero"], reference: "grouped-old", exhaustive: false,
        exceptions: [{ path: "/a", reference: "a-exception" }] },
      { start: "2026-01-01", end: "2026-02-01", paths: ["/c"], reference: "single-old", exhaustive: false },
      { start: "2026-01-01", end: "2026-02-01", paths: ["/e", "/f"], reference: "regroup-old", exhaustive: false },
      { start: "2026-01-01", end: "2026-02-01", section: "/section", reference: "section-old", exhaustive: false },
    ],
  };
  const seeded = await run({ action: "replace-report", operationId: "grouped-seed", expectedReportRevision: null,
    report: makeReport(initial) });
  const correction = { action: "replace-report", operationId: "grouped-correction", expectedReportRevision: seeded.report.revision,
    report: makeReport({ instrumentation: [
      { start: "2026-01-10", end: "2026-01-20", paths: ["/a"], reference: "a-corrected", exhaustive: true,
        exceptions: [{ path: "/a", start: "2026-01-12", end: "2026-01-13", reference: "a-corrected-exception" }] },
      { start: "2026-01-10", end: "2026-01-20", paths: ["/c/", "/d", "/c"], reference: "single-to-grouped", exhaustive: true },
      { start: "2026-01-10", end: "2026-01-20", paths: ["/f", "/e/", "/f"], reference: "regrouped", exhaustive: true },
      { start: "2026-01-01", end: "2026-02-01", paths: ["/zero"], reference: "zero-corrected", exhaustive: true },
    ] }) };
  const corrected = await run(correction);
  const correctedRead = await get();
  const forecast = createAudienceForecastHandler({ dataApi: readApi, cursorKey: Buffer.alloc(32, 7), now: () => new Date("2026-03-05T00:00:00Z") });
  const query = { horizon: "30", surface: source, language: "en", metric: "reach", sort: "total" };
  const response = await forecast({ queryStringParameters: query, rawQueryString: new URLSearchParams(query).toString(), requestContext: { http: { method: "GET" } } });
  assert.equal(response.statusCode, 200, response.body);
  const baseline = JSON.parse(response.body).activities.find((item) => item.id === "article:personal-site:en").baseline;
  assert.equal(baseline.value, 0, "correcting one grouped path must reach the actual strict forecast as a measured zero");
  assert.equal(baseline.status, "complete");
  assert.equal(baseline.evidence.sampleSize, 1);
  const claims = correctedRead.report.qualifications.instrumentation;
  const groupedOld = claims.filter((claim) => claim.reference === "grouped-old");
  assert.deepEqual(groupedOld, [
    { start: "2026-01-01", end: "2026-01-10", paths: ["/a/", "/a"], reference: "grouped-old", exhaustive: false,
      exceptions: [{ path: "/a", reference: "a-exception" }] },
    { start: "2026-01-01", end: "2026-02-01", paths: ["/b"], reference: "grouped-old", exhaustive: false,
      exceptions: [{ path: "/a", reference: "a-exception" }] },
    { start: "2026-01-20", end: "2026-02-01", paths: ["/a/", "/a"], reference: "grouped-old", exhaustive: false,
      exceptions: [{ path: "/a", reference: "a-exception" }] },
  ], "one exact path correction must retain the grouped claim's other path, details, and exterior bounds");
  assert.equal(claims.filter((claim) => claim.reference === "single-old").length, 2,
    "a single path correction keeps both exterior fragments");
  const regroupedOld = claims.filter((claim) => claim.reference === "regroup-old");
  assert.equal(regroupedOld.length, 4, "reordered and duplicated normalized paths identify each old exact path");
  assert.ok(regroupedOld.every((claim) => claim.end <= "2026-01-10" || claim.start >= "2026-01-20"),
    "reordered and duplicated normalized paths must replace the old scope only inside the correction window");
  assert.deepEqual(claims.find((claim) => claim.reference === "regrouped"),
    { start: "2026-01-10", end: "2026-01-20", paths: ["/f", "/e/", "/f"], reference: "regrouped", exhaustive: true });
  assert.deepEqual(claims.find((claim) => claim.reference === "section-old"), initial.instrumentation[3],
    "a section claim remains independent from exact path corrections");
  assert.deepEqual(correctedRead.rows.map(({ date, path, views }) => ({ date, path, views })), factsForCompare,
    "instrumentation corrections must not alter stored facts");
  assert.deepEqual(correctedRead.coverage, [{ start: "2026-01-01", end: "2026-02-01", status: "complete" }],
    "instrumentation corrections must retain the report coverage");
  assert.deepEqual(correctedRead.report.qualifications.instrumentation.find((claim) => claim.reference === "a-corrected"),
    correction.report.qualifications.instrumentation[0], "replacement details and exceptions must be retained");
  assert.deepEqual(instrumentationCoverage(correctedRead.report.qualifications, "/a", "2026-01-15"), { covered: true, vetoed: false },
    "the corrected exact path must be covered during its replacement window");
  assert.deepEqual(instrumentationCoverage(correctedRead.report.qualifications, "/b", "2026-01-15"), { covered: false, vetoed: true },
    "the uncorrected grouped path must retain its veto");
  assert.deepEqual(instrumentationCoverage(correctedRead.report.qualifications, "/c", "2026-01-15"), { covered: true, vetoed: false },
    "a single path can be corrected to a regrouped exact-path claim");

  const omitted = await run({ action: "replace-report", operationId: "grouped-omission", expectedReportRevision: corrected.report.revision,
    report: makeReport({ provider: ["provider-warning"] }, { start: "2026-01-15", end: "2026-01-16", rows: [facts.find((row) => row.path === "/b")] }) });
  const omittedRead = await get();
  assert.deepEqual(omittedRead.report.qualifications.instrumentation, claims,
    "omitting instrumentation must preserve every existing claim");
  const retirement = { action: "replace-report", operationId: "grouped-retirement", expectedReportRevision: omitted.report.revision,
    report: makeReport({ instrumentation: [] }, { start: "2026-01-15", end: "2026-01-16", rows: [facts.find((row) => row.path === "/b")] }) };
  const retired = await run(retirement);
  const replay = await run(retirement);
  assert.deepEqual(replay.receipt, retired.receipt, "replaying an explicit grouped retirement must return its receipt");
  assert.equal(replay.dataRevision, retired.dataRevision, "replaying an explicit grouped retirement must not advance the revision");
  const retiredRead = await get();
  assert.deepEqual(retiredRead.rows.map(({ date, path, views }) => ({ date, path, views })), factsForCompare,
    "retiring instrumentation must not delete facts");
  assert.deepEqual(instrumentationCoverage(retiredRead.report.qualifications, "/b", "2026-01-15"), { covered: false, vetoed: false },
    "explicit retirement must remove every scope only inside its window");
  assert.deepEqual(instrumentationCoverage(retiredRead.report.qualifications, "/b", "2026-01-14"), { covered: false, vetoed: true },
    "explicit retirement must retain the exterior claim bounds");
});

test("instrumentation dates are admitted before mutation and valid leap claims keep forecast usable", { skip: !enabled, timeout: 600000 }, async () => {
  const dataApi = await createCatalogDataApi();
  const readApi = await createCatalogDataApi();
  const run = (command, api = dataApi) => runAudienceMeasurements(command, { dataApi: api });
  const catalog = (command) => runCatalog(command, { dataApi });
  const dateSelector = { propertyId: "424203315", hostname: "guilleojeda.com", timeZone: "UTC", recordedSince: "2024-01-01" };
  const dateScope = { ...scope, selector: dateSelector };
  const get = () => run({ action: "get-report", scope: dateScope, sliceKey: "date-validation" }, readApi);
  const maybeGet = async () => {
    try { return await get(); }
    catch (error) { if (error.code === "report_not_found") return null; throw error; }
  };
  await catalog({ action: "migrate" });
  await run({ action: "migrate" });
  const previousCatalog = await catalog({ action: "status" });
  const dateConfigRevision = "c".repeat(40);
  await catalog({ action: "config", operationId: "instrumentation-date-config", expectedConfigRevision: previousCatalog.configRevision, artifact: {
    revision: dateConfigRevision, previousRevision: previousCatalog.configRevision,
    sources: [{ id: source, acquisition: "manual", language: "en", selector: dateSelector }],
    references: { talks: [], deliveries: [], recordings: [], books: [], courses: [], effort: [], assumptions: [],
      activities: [{ id: "article:personal-site:en", type: "article", surface: source, language: "en", title: "Leap proof" }] },
    measurement: { schemaVersion: 15, definitionVersion: 1, selectors: { [source]: { ga4: dateSelector } } },
  } });
  await catalog({ action: "add", operationId: "instrumentation-date-publication", publication: { id: "instrumentation-date-publication", sourceId: source,
    providerId: "instrumentation-date-provider", title: "Leap proof", language: "en", publishedAt: "2024-02-28", url: "https://guilleojeda.com/articles/post", channel: "web" } });
  await catalog({ action: "import", operationId: "instrumentation-date-route", publications: [], publicationPaths: [{ surfaceId: source,
    path: "/articles/post", publicationId: "instrumentation-date-publication", validStart: "2024-02-28", validEnd: "2024-04-01",
    provenance: { type: "owner-record", reference: "instrumentation-date" } }] });

  const rows = [
    { date: "2024-02-28", path: "/articles/post", language: "en", languageBasis: "native", views: 1 },
    { date: "2024-03-01", path: "/articles/post", language: "en", languageBasis: "native", views: 2 },
  ];
  const dateReport = (qualifications) => ({ ...report("date-validation", "2024-02-28", "2024-03-03", qualifications, rows), scope: dateScope });
  const statusBeforeImport = await run({ action: "status" }, readApi);
  const reportBeforeImport = await maybeGet();
  const invalidFirstImport = {
    action: "import", operationId: "instrumentation-invalid-first-import", expectedConfigRevision: dateConfigRevision,
    reports: [{ expectedReportRevision: null, report: dateReport({ instrumentation: [{ start: "0000-02-29", end: "2024-03-01", section: "/", exhaustive: true }] }) }],
  };
  await assert.rejects(() => run(invalidFirstImport), (error) => ["invalid_date", "invalid_instrumentation"].includes(error.code));
  assert.deepEqual(await run({ action: "status" }, readApi), statusBeforeImport,
    "an invalid first import must not change revisions, facts, coverage, or attempts");
  assert.deepEqual(await maybeGet(), reportBeforeImport, "an invalid first import must not create a report");
  assert.equal(await receiptCount(readApi, invalidFirstImport.operationId), 0, "an invalid first import must not save a receipt");
  const invalidRawArrayImport = {
    action: "import", operationId: "instrumentation-invalid-raw-array-import", expectedConfigRevision: dateConfigRevision,
    reports: [{ expectedReportRevision: null, report: dateReport([{ start: "2026-01-32", end: "2026-03-01", section: "/", exhaustive: true }]) }],
  };
  await assert.rejects(() => run(invalidRawArrayImport), (error) => ["invalid_date", "invalid_instrumentation"].includes(error.code));
  assert.deepEqual(await run({ action: "status" }, readApi), statusBeforeImport,
    "an invalid raw-array import must preserve the untouched state");
  assert.deepEqual(await maybeGet(), reportBeforeImport, "an invalid raw-array import must not create a report");
  assert.equal(await receiptCount(readApi, invalidRawArrayImport.operationId), 0, "an invalid raw-array import must not save a receipt");

  const validQualifications = { instrumentation: [
    { start: "0001-01-01", end: "0001-01-02", section: "/legacy", reference: "year-one-proof", exhaustive: true },
    { start: "2024-02-29", end: "2024-03-02", section: "/", reference: "leap-proof", exhaustive: true,
      exceptions: [{ path: "/outside" }, { path: "/articles/post", start: "2024-03-01" }] },
  ] };
  const seedCommand = { action: "replace-report", operationId: "instrumentation-valid-leap", expectedConfigRevision: dateConfigRevision,
    expectedReportRevision: null, report: dateReport(validQualifications) };
  const seeded = await run(seedCommand);
  const seededRead = await get();
  const factsBeforeReplacement = seededRead.rows.map(({ date, path, views }) => ({ date, path, views }));
  const stateBeforeReplacement = await run({ action: "status" }, readApi);
  assert.equal(await receiptCount(readApi, seedCommand.operationId), 1, "the valid seed must save exactly one receipt");
  assert.deepEqual(seededRead.report.qualifications, validQualifications, "leap claim and omitted exception bounds must be retained");

  const assertRejectedWithoutMutation = async (operationId, qualifications, expectedCode = "invalid_date") => {
    const command = { action: "replace-report", operationId, expectedConfigRevision: dateConfigRevision,
      expectedReportRevision: seeded.report.revision, report: dateReport(qualifications) };
    const reportBefore = await get();
    const statusBefore = await run({ action: "status" }, readApi);
    await assert.rejects(() => run(command), (error) => [expectedCode, "invalid_date", "invalid_instrumentation"].includes(error.code));
    assert.deepEqual(await run({ action: "status" }, readApi), statusBefore,
      `${operationId} must not change revisions, facts, or coverage`);
    const reportAfter = await get();
    assert.deepEqual(reportAfter, reportBefore, `${operationId} must preserve the report and facts`);
    assert.deepEqual(reportAfter.rows.map(({ date, path, views }) => ({ date, path, views })), factsBeforeReplacement);
    assert.equal(await receiptCount(readApi, operationId), 0, `${operationId} must not save a receipt`);
    assert.deepEqual(await run({ action: "status" }, readApi), stateBeforeReplacement,
      `${operationId} must leave the measurement state unchanged`);
  };
  await assertRejectedWithoutMutation("instrumentation-invalid-impossible", {
    instrumentation: [{ start: "2024-02-30", end: "2024-03-01", section: "/", exhaustive: true }],
  });
  await assertRejectedWithoutMutation("instrumentation-invalid-format", {
    instrumentation: [{ start: "2024-2-29", end: "2024-03-01", section: "/", exhaustive: true }],
  });
  await assertRejectedWithoutMutation("instrumentation-invalid-order", {
    instrumentation: [{ start: "2024-03-02", end: "2024-03-01", section: "/", exhaustive: true }],
  }, "invalid_instrumentation");
  await assertRejectedWithoutMutation("instrumentation-invalid-exception", {
    instrumentation: [{ start: "2024-02-29", end: "2024-03-02", section: "/", exhaustive: true,
      exceptions: [{ path: "/articles/post", start: "2024-02-30" }] }],
  });

  const forecast = createAudienceForecastHandler({ dataApi: readApi, cursorKey: Buffer.alloc(32, 7), now: () => new Date("2024-05-01T00:00:00Z") });
  const query = { horizon: "30", surface: source, language: "en", metric: "reach", sort: "total" };
  const response = await forecast({ queryStringParameters: query, rawQueryString: new URLSearchParams(query).toString(), requestContext: { http: { method: "GET" } } });
  assert.equal(response.statusCode, 200, response.body);
});
