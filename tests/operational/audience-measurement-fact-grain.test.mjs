import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import test from "node:test";
import { createAudienceHistoryHandler } from "../../infra/audience-sql-history.mjs";
import { backfillPathLookups, normalizeReport } from "../../infra/audience-measurement-store.mjs";
import { instrumentationCoverageSql } from "../../infra/audience-instrumentation.mjs";
import { nativePathLookup } from "../../infra/audience-path-lookup.mjs";
import { normalizePath } from "../../infra/audience-catalog-store.mjs";
import { createCatalogDataApi, runCatalog } from "../../scripts/audience-catalog.mjs";
import { runAudienceMeasurements } from "../../scripts/audience-measurements.mjs";

const enabled = process.env.RUN_AUDIENCE_MEASUREMENTS_ACCEPTANCE === "1";
const source = "fact-grain-site";
const configRevision = "a".repeat(40);
const baseScope = (kind, unit = "literal") => ({ surfaceId: source, provider: "ga4", kind, definitionVersion: 1, timeZone: "UTC", selector: { fixture: `fact-grain:${unit}` } });
const report = (scope, sliceKey, rows, qualifications) => ({
  scope, sliceKey, start: "2026-01-01", end: "2026-01-02", observedAt: "2026-02-01T00:00:00Z",
  coverage: [{ start: "2026-01-01", end: "2026-01-02", status: "complete" }], rows,
  ...(qualifications === undefined ? {} : { qualifications }),
});

function rowsFor(kind, pathValues, peerValues = []) {
  return pathValues.map(([path, value], index) => ({ date: "2026-01-01", path, language: "en", languageBasis: "native",
    ...(kind === "inbound" ? { sourceId: peerValues[index] ?? null, medium: null, campaign: null, sessions: value } :
      kind === "outbound" ? { destinationId: peerValues[index] ?? null, clicks: value } : { views: value }) }));
}

function sortPathPairs(rows) {
  return [...rows].sort(([leftPath, leftValue], [rightPath, rightValue]) =>
    String(leftPath ?? "").localeCompare(String(rightPath ?? "")) || Number(leftValue ?? -Infinity) - Number(rightValue ?? -Infinity));
}

function days(start, end) {
  const result = [];
  for (let day = start; day < end; day = new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10)) result.push(day);
  return result;
}

function forecastEvent(query) {
  const rawQueryString = new URLSearchParams(query).toString();
  return { version: "2.0", routeKey: "$default", rawPath: "/api/audience/forecast", path: "/api/audience/forecast", rawQueryString,
    headers: { accept: "application/json" }, queryStringParameters: query,
    requestContext: { http: { method: "GET", path: "/api/audience/forecast", protocol: "HTTP/1.1" } } };
}

function historyEvent(query) {
  const rawQueryString = new URLSearchParams(query).toString();
  return { version: "2.0", routeKey: "$default", rawPath: "/api/audience", path: "/api/audience", rawQueryString,
    headers: { accept: "application/json" }, queryStringParameters: query,
    requestContext: { http: { method: "GET", path: "/api/audience", protocol: "HTTP/1.1" } } };
}

async function writeSql(dataApi, sql, parameters = []) {
  const transactionId = (await dataApi("BeginTransaction", {})).transactionId;
  try {
    const result = await dataApi("ExecuteStatement", { transactionId, sql, parameters });
    await dataApi("CommitTransaction", { transactionId });
    return result;
  } catch (error) {
    await dataApi("RollbackTransaction", { transactionId }).catch(() => undefined);
    throw error;
  }
}

function sqlCell(value) {
  if (!value || value.isNull) return null;
  return value.stringValue ?? value.longValue ?? value.doubleValue ?? value.booleanValue ?? null;
}

async function readSql(dataApi, sql, parameters = []) {
  const result = await writeSql(dataApi, sql, parameters);
  return (result.records ?? []).map((row) => row.map(sqlCell));
}

function sqlParameter(name, value) {
  return { name, value: value === null ? { isNull: true } : { stringValue: String(value) } };
}

test("path lookup matches catalog native URL semantics without changing raw facts", () => {
  for (const literal of ["/fact/quote\"", "/fact/angle<", "/fact/español", "/fact/a/../b/", "/fact/query?discard=1", "/fact/#discard", "/"]) {
    assert.equal(nativePathLookup(literal, { maxBytes: 1400 }), normalizePath(literal), literal);
  }
  assert.equal(nativePathLookup("/fact/quote\"", { maxBytes: 1400 }), "/fact/quote%22");
  assert.equal(nativePathLookup("/fact/quote%22", { maxBytes: 1400 }), nativePathLookup("/fact/quote\"", { maxBytes: 1400 }));
});

test("instrumentation admission canonicalizes exact scopes while preserving non-scope metadata", () => {
  const input = report(baseScope("traffic", "instrumentation-normalization"), "instrumentation-normalization", [
    { date: "2026-01-01", path: "/fact/español", language: "en", views: 1 },
  ], { instrumentation: [{ start: "2026-01-01", end: "2026-01-02", section: "/fact/español", paths: ["/fact/español", "https://ignored.example/x"],
    exceptions: [{ path: "/fact/español", section: "/fact/angle<" }], reference: "probe", exhaustive: true, provenance: { owner: "test" } }], unrelated: { path: "/fact/español" } });
  const normalized = normalizeReport(input).qualifications;
  assert.equal(normalized.instrumentation[0].section, "/fact/espa%C3%B1ol");
  assert.deepEqual(normalized.instrumentation[0].paths, ["/fact/espa%C3%B1ol", "https://ignored.example/x"]);
  assert.deepEqual(normalized.instrumentation[0].exceptions, [{ path: "/fact/espa%C3%B1ol", section: "/fact/angle%3C" }]);
  assert.equal(normalized.instrumentation[0].reference, "probe");
  assert.deepEqual(normalized.instrumentation[0].provenance, { owner: "test" });
  assert.deepEqual(normalized.unrelated, { path: "/fact/español" });

  const array = report(baseScope("traffic", "instrumentation-array"), "instrumentation-array", [
    { date: "2026-01-01", path: "/fact/español", language: "en", views: 1 },
  ], [{ start: "2026-01-01", end: "2026-01-02", paths: ["/fact/español"], exceptions: [{ path: "/fact/español" }], reference: "array", exhaustive: true }, "provider-warning"]);
  const normalizedArray = normalizeReport(array).qualifications;
  assert.equal(normalizedArray[0].paths[0], "/fact/espa%C3%B1ol");
  assert.equal(normalizedArray[0].exceptions[0].path, "/fact/espa%C3%B1ol");
  assert.equal(normalizedArray[1], "provider-warning");
});

test("daily fact storage keeps literal path grains, rejects exact duplicates, and merges provider qualifications", { skip: !enabled, timeout: 600000 }, async () => {
  assert.match(process.env.AUDIENCE_CATALOG_DATABASE ?? "", /^audience_catalog_test_/u, "only a disposable catalog database may run this acceptance");
  const dataApi = await createCatalogDataApi();
  const readApi = await createCatalogDataApi();
  const run = (command, api = dataApi) => runAudienceMeasurements(command, { dataApi: api });
  const catalog = (command) => runCatalog(command, { dataApi });
  const lookupEvidence = [];
  await catalog({ action: "migrate" });
  await run({ action: "migrate" });
  await catalog({ action: "config", operationId: "fact-grain-config", expectedConfigRevision: null, artifact: {
    revision: configRevision, previousRevision: null, sources: [{ id: source, acquisition: "manual", language: "en",
      selector: { propertyId: "fact-grain-property", hostname: "fact-grain.example", timeZone: "UTC", recordedSince: "2026-01-01" } }],
    references: { talks: [], deliveries: [], recordings: [], books: [], courses: [],
      activities: [{ id: "article:fact-grain-site:en", type: "article", surface: source, language: "en", title: "Fact grain article" }],
      assumptions: [], effort: [] },
  } });

  const sqlCoverage = instrumentationCoverageSql({ qualificationsSql: ":qualifications", pathSql: "CAST(:path AS text)", daySql: "CAST(:day AS date)" });
  const readCoverage = (qualifications, path) => readSql(dataApi, sqlCoverage, [
    sqlParameter("qualifications", JSON.stringify(qualifications)), sqlParameter("path", path), sqlParameter("day", "2026-01-01"),
  ]).then(([row]) => ({ covered: row[0], vetoed: row[1] }));
  const qualificationRows = rowsFor("traffic", [["/fact/español", 1]]);
  const exactScope = baseScope("traffic", "instrumentation-sql-exact");
  const exactQualifications = { instrumentation: [{ start: "2026-01-01", end: "2026-01-02", paths: ["/fact/español"], reference: "exact", exhaustive: true }] };
  await run({ action: "replace-report", operationId: "fact-instrumentation-sql-exact", expectedConfigRevision: configRevision,
    expectedReportRevision: null, report: report(exactScope, "instrumentation-sql-exact", qualificationRows, exactQualifications) });
  const exactStored = await run({ action: "get-report", scope: exactScope, sliceKey: "instrumentation-sql-exact" }, readApi);
  assert.equal(exactStored.report.qualifications.instrumentation[0].paths[0], "/fact/espa%C3%B1ol");
  assert.deepEqual(await readCoverage(exactStored.report.qualifications, "/fact/espa%C3%B1ol"), { covered: true, vetoed: false }, "SQL exact claim matches encoded fact after admission normalization");

  const arrayScope = baseScope("traffic", "instrumentation-sql-array");
  const arrayQualifications = [{ start: "2026-01-01", end: "2026-01-02", paths: ["/fact/español"], reference: "array", exhaustive: true }, "provider-warning"];
  await run({ action: "replace-report", operationId: "fact-instrumentation-sql-array", expectedConfigRevision: configRevision,
    expectedReportRevision: null, report: report(arrayScope, "instrumentation-sql-array", qualificationRows, arrayQualifications) });
  const arrayStored = await run({ action: "get-report", scope: arrayScope, sliceKey: "instrumentation-sql-array" }, readApi);
  assert.equal(arrayStored.report.qualifications[0].paths[0], "/fact/espa%C3%B1ol");
  assert.deepEqual(await readCoverage(arrayStored.report.qualifications, "/fact/espa%C3%B1ol"), { covered: true, vetoed: false }, "SQL array claim matches encoded fact after admission normalization");

  const exceptionScope = baseScope("traffic", "instrumentation-sql-exception");
  const exceptionQualifications = { instrumentation: [{ start: "2026-01-01", end: "2026-01-02", section: "/fact", exceptions: [{ path: "/fact/español" }], reference: "exception", exhaustive: true }] };
  await run({ action: "replace-report", operationId: "fact-instrumentation-sql-exception", expectedConfigRevision: configRevision,
    expectedReportRevision: null, report: report(exceptionScope, "instrumentation-sql-exception", qualificationRows, exceptionQualifications) });
  const exceptionStored = await run({ action: "get-report", scope: exceptionScope, sliceKey: "instrumentation-sql-exception" }, readApi);
  assert.equal(exceptionStored.report.qualifications.instrumentation[0].exceptions[0].path, "/fact/espa%C3%B1ol");
  assert.deepEqual(await readCoverage(exceptionStored.report.qualifications, "/fact/espa%C3%B1ol"), { covered: false, vetoed: true }, "SQL exact exception vetoes encoded fact after admission normalization");

  for (const kind of ["traffic", "inbound", "outbound"]) {
    const scope = baseScope(kind);
    const metric = kind === "traffic" ? "views" : kind === "inbound" ? "sessions" : "clicks";
    const rows = rowsFor(kind, [["/article/", 3], ["/article", 7]]);
    await run({ action: "replace-report", operationId: `fact-grain-${kind}`, expectedConfigRevision: configRevision,
      expectedReportRevision: null, report: report(scope, "literal", rows) });
    const saved = await run({ action: "get-report", scope, sliceKey: "literal" }, readApi);
    assert.deepEqual(saved.rows.map((row) => [row.path, row[metric]]), [["/article", 7], ["/article/", 3]], `${kind} preserves literal path facts`);
    assert.equal(saved.rows.reduce((sum, row) => sum + (row[metric] ?? 0), 0), 10, `${kind} keeps the combined total`);

    const specialScope = baseScope(kind, "special-literals");
    const specialRows = rowsFor(kind, [
      ["/fact/quote\"", 11], ["/fact/quote%22", 13], ["/fact/angle<", 17], ["/fact/angle%3C", 19],
      ["/fact/español", 31], ["/fact/espa%C3%B1ol", 37], ["/fact/query?discard=1", 23], ["/fact/fragment#discard", 29],
    ]);
    const specialReport = report(specialScope, "special-literals", specialRows);
    const firstSpecial = await run({ action: "replace-report", operationId: `fact-grain-special-${kind}`, expectedConfigRevision: configRevision,
      expectedReportRevision: null, report: specialReport });
    const expectedSpecial = sortPathPairs([
      ["/fact/angle<", 17], ["/fact/angle%3C", 19], ["/fact/fragment", 29], ["/fact/query", 23],
      ["/fact/quote\"", 11], ["/fact/quote%22", 13], ["/fact/español", 31], ["/fact/espa%C3%B1ol", 37],
    ]);
    const savedSpecial = await run({ action: "get-report", scope: specialScope, sliceKey: "special-literals" }, readApi);
    assert.deepEqual(sortPathPairs(savedSpecial.rows.map((row) => [row.path, row[metric]])), expectedSpecial,
      `${kind} preserves literal and already encoded special path facts while removing query and fragment material independent of database collation`);
    const factTable = kind === "traffic" ? "daily_traffic" : kind === "inbound" ? "daily_arrival" : "daily_click";
    const rawColumn = kind === "inbound" ? "landing_path" : "path";
    const lookupColumn = kind === "inbound" ? "landing_lookup_path" : "lookup_path";
    await writeSql(dataApi, `UPDATE audience_catalog.${factTable} SET ${lookupColumn} = NULL WHERE report_id = :report_id`, [sqlParameter("report_id", savedSpecial.report.id)]);
    const backfill = await backfillPathLookups(dataApi, { batchSize: 2 });
    assert.equal(backfill.tables[factTable].updatedRows, expectedSpecial.length, `${kind} bounded backfill derives every lookup path`);
    const backfillReplay = await backfillPathLookups(dataApi, { batchSize: 2 });
    assert.equal(backfillReplay.tables[factTable].updatedRows, 0, `${kind} lookup backfill is idempotent`);
    const lookupRows = await readSql(dataApi,
      `SELECT ${rawColumn}, ${lookupColumn} FROM audience_catalog.${factTable} WHERE report_id = :report_id ORDER BY ${rawColumn}`,
      [sqlParameter("report_id", savedSpecial.report.id)]);
    assert.equal(lookupRows.length, expectedSpecial.length, `${kind} backfill preserves raw fact row count`);
    assert.ok(lookupRows.every(([raw, lookup]) => lookup === new URL(raw, "https://audience-path-lookup.invalid").pathname.replace(/\/+$/u, "") || (lookup === "/" && raw === "/")),
      `${kind} lookup uses the native URL pathname operation`);
    lookupEvidence.push({ kind, rawRows: lookupRows.length, firstBackfill: backfill.tables[factTable], replay: backfillReplay.tables[factTable] });
    if (process.env.AUDIENCE_PATH_LOOKUP_EVIDENCE_PATH) writeFileSync(process.env.AUDIENCE_PATH_LOOKUP_EVIDENCE_PATH, `${JSON.stringify(lookupEvidence, null, 2)}\n`);
    const replacementCommand = { action: "replace-report", operationId: `fact-grain-special-replace-${kind}`, expectedConfigRevision: configRevision,
      expectedReportRevision: firstSpecial.report.revision, report: specialReport };
    const replacedSpecial = await run(replacementCommand);
    const replayedSpecial = await run(replacementCommand);
    assert.equal(replayedSpecial.dataRevision, replacedSpecial.dataRevision, `${kind} exact replacement receipt is idempotent`);
    const afterSpecial = await run({ action: "get-report", scope: specialScope, sliceKey: "special-literals" }, readApi);
    assert.deepEqual(sortPathPairs(afterSpecial.rows.map((row) => [row.path, row[metric]])), expectedSpecial,
      `${kind} exact replacement preserves special path key/value grains`);
    assert.deepEqual(afterSpecial.coverage, savedSpecial.coverage, `${kind} exact replacement preserves coverage`);

    const nullRows = rowsFor(kind, [["/unknown/", null], ["/unknown", 7]]);
    const nullScope = baseScope(kind, "null-and-known");
    await run({ action: "replace-report", operationId: `fact-grain-null-${kind}`, expectedConfigRevision: configRevision,
      expectedReportRevision: null, report: report(nullScope, "null-and-known", nullRows) });
    const savedNull = await run({ action: "get-report", scope: nullScope, sliceKey: "null-and-known" }, readApi);
    assert.deepEqual(savedNull.rows.map((row) => [row.path, row[metric]]), [["/unknown", 7], ["/unknown/", null]], `${kind} retains null and known grains`);

    if (kind === "inbound") {
      const peerScope = baseScope(kind, "peer-grain");
      await run({ action: "replace-report", operationId: "fact-grain-inbound-peer", expectedConfigRevision: configRevision,
        expectedReportRevision: null, report: report(peerScope, "peer-grain", [
          { date: "2026-01-01", path: "/article/", language: "en", languageBasis: "native", sourceId: "source-a", medium: "email", campaign: "spring", sessions: 3 },
          { date: "2026-01-01", path: "/article", language: "en", languageBasis: "native", sourceId: "source-b", medium: "social", campaign: "summer", sessions: 7 },
        ]) });
      const peer = await run({ action: "get-report", scope: peerScope, sliceKey: "peer-grain" }, readApi);
      assert.deepEqual(peer.rows.map((row) => [row.sourceId, row.medium, row.campaign, row.sessions]), [["source-b", "social", "summer", 7], ["source-a", "email", "spring", 3]], "inbound peer dimensions remain part of storage grain");
    }
    if (kind === "outbound") {
      const peerScope = baseScope(kind, "peer-grain");
      await run({ action: "replace-report", operationId: "fact-grain-outbound-peer", expectedConfigRevision: configRevision,
        expectedReportRevision: null, report: report(peerScope, "peer-grain", [
          { date: "2026-01-01", path: "/article/", language: "en", languageBasis: "native", destinationId: "surface-a", clicks: 3 },
          { date: "2026-01-01", path: "/article", language: "en", languageBasis: "native", destinationId: "surface-b", clicks: 7 },
        ]) });
      const peer = await run({ action: "get-report", scope: peerScope, sliceKey: "peer-grain" }, readApi);
      assert.deepEqual(peer.rows.map((row) => [row.destinationId, row.clicks]), [["surface-b", 7], ["surface-a", 3]], "outbound destination remains part of storage grain");
    }

    const duplicateRows = rowsFor(kind, [["/duplicate", 1], ["/duplicate", 1]], kind === "inbound" ? ["same", "same"] : kind === "outbound" ? ["same", "same"] : []);
    const duplicateScope = baseScope(kind, "duplicate");
    await assert.rejects(() => run({ action: "replace-report", operationId: `fact-grain-duplicate-${kind}`, expectedConfigRevision: configRevision,
      expectedReportRevision: null, report: report(duplicateScope, "duplicate", duplicateRows) }), (error) => error.code === "duplicate_measurement_grain");
    await assert.rejects(() => run({ action: "get-report", scope: duplicateScope, sliceKey: "duplicate" }, readApi), /report|missing|not found/iu);
  }

  const nullPathScope = baseScope("traffic", "null-path");
  const nullPath = await run({ action: "replace-report", operationId: "fact-grain-null-path", expectedConfigRevision: configRevision,
    expectedReportRevision: null, report: report(nullPathScope, "null-path", [
      { date: "2026-01-01", path: null, language: "en", languageBasis: "native", views: 5 },
      { date: "2026-01-01", path: "/", language: "en", languageBasis: "native", views: 7 },
    ]) });
  const nullPathRead = await run({ action: "get-report", scope: nullPathScope, sliceKey: "null-path" }, readApi);
  assert.deepEqual(nullPathRead.rows.map((row) => [row.path, row.views]), [["/", 7], [null, 5]], "NULL path remains a separate raw fact");
  const rootPathHistory = await run({ action: "get-publication-history", expectedDataRevision: nullPath.dataRevision, surfaceId: source, path: "/",
    start: "2026-01-01", end: "2026-01-02", limit: 20 }, readApi);
  assert.deepEqual(rootPathHistory.rows.map((row) => [row.path, row.value]), [["/", 7]], "NULL path does not become root ownership");

  const scope = baseScope("traffic", "qualification");
  const initialClaims = { instrumentation: [{ start: "2026-01-01", end: "2026-01-02", section: "/article", reference: "initial", exhaustive: true }] };
  const first = await run({ action: "replace-report", operationId: "fact-qualification-initial", expectedConfigRevision: configRevision,
    expectedReportRevision: null, report: report(scope, "qualification", rowsFor("traffic", [["/article", 1]]), initialClaims) });
  const warning = await run({ action: "replace-report", operationId: "fact-qualification-warning", expectedConfigRevision: configRevision,
    expectedReportRevision: first.report.revision, report: report(scope, "qualification", rowsFor("traffic", [["/article", 2]]), ["sampled"]) });
  const afterWarning = await run({ action: "get-report", scope, sliceKey: "qualification" }, readApi);
  assert.deepEqual(afterWarning.report.qualifications, { instrumentation: initialClaims.instrumentation, provider: ["sampled"] }, "provider warning does not erase instrumentation");
  const corrected = await run({ action: "replace-report", operationId: "fact-qualification-correction", expectedConfigRevision: configRevision,
    expectedReportRevision: warning.report.revision, report: report(scope, "qualification", rowsFor("traffic", [["/article", 3]]), {
      instrumentation: [{ start: "2026-01-01", end: "2026-01-02", section: "/article", reference: "corrected", exhaustive: false }],
    }) });
  const correctedRead = await run({ action: "get-report", scope, sliceKey: "qualification" }, readApi);
  assert.equal(correctedRead.report.qualifications.instrumentation[0].reference, "corrected");
  assert.deepEqual(correctedRead.report.qualifications.provider, ["sampled"], "object continuation preserves provider warning");
  const nextWarning = await run({ action: "replace-report", operationId: "fact-qualification-next-warning", expectedConfigRevision: configRevision,
    expectedReportRevision: corrected.report.revision, report: report(scope, "qualification", rowsFor("traffic", [["/article", 4]]), ["thresholding"]) });
  assert.deepEqual((await run({ action: "get-report", scope, sliceKey: "qualification" }, readApi)).report.qualifications,
    { instrumentation: correctedRead.report.qualifications.instrumentation, provider: ["thresholding"] }, "object to array continuation preserves both channels");
  const replay = await run({ action: "replace-report", operationId: "fact-qualification-next-warning", expectedConfigRevision: configRevision,
    expectedReportRevision: corrected.report.revision, report: report(scope, "qualification", rowsFor("traffic", [["/article", 4]]), ["thresholding"]) });
  assert.equal(replay.dataRevision, nextWarning.dataRevision, "qualification replay is idempotent");

  const history = await run({ action: "get-publication-history", expectedDataRevision: replay.dataRevision, surfaceId: source, path: "/article/",
    start: "2026-01-01", end: "2026-01-02", limit: 20 }, readApi);
  assert.equal(history.totalRows, 3, "history path lookup canonicalizes only ownership/filter comparison");
  assert.deepEqual(history.rows.map((row) => row.path), ["/article", "/article", "/article/"]);

  await catalog({ action: "add", operationId: "fact-grain-forecast-publication", publication: {
    sourceId: source, providerId: "fact-grain-article", title: "Fact grain article", language: "en",
    publishedAt: "2026-01-01", url: "https://fact-grain.example/forecast/español",
  } });
  const publication = (await catalog({ action: "get", sourceId: source, providerId: "fact-grain-article" }, readApi)).publication;
  assert.ok(publication.id, "forecast publication has a stable catalog identity");
  const forecastPath = "/forecast/español";
  const forecastEncodedPath = nativePathLookup(forecastPath, { maxBytes: 1400 });
  await catalog({ action: "import", operationId: "fact-grain-forecast-route", publications: [], publicationPaths: [{
    surfaceId: source, path: forecastPath, publicationId: publication.id, validStart: "2026-01-01", validEnd: "2027-01-01",
    provenance: { type: "fact-grain-test", reference: "canonical-owner" },
  }] });

  const forecastScope = { surfaceId: source, provider: "ga4", kind: "traffic", definitionVersion: 1, timeZone: "UTC",
    selector: { propertyId: "fact-grain-property", hostname: "fact-grain.example", recordedSince: "2026-01-01" } };
  const forecastDays = days("2026-01-01", "2027-01-01");
  const forecastTrafficRows = forecastDays.flatMap((date) => [
    { date, path: `${forecastPath}/`, language: "en", languageBasis: "native", views: 3 },
    { date, path: forecastEncodedPath, language: "en", languageBasis: "native", views: 7 },
  ]);
  const forecastOutboundRows = forecastDays.map((date) => ({ date, path: `${forecastPath}/`, language: "en", languageBasis: "native", destinationId: "surface-b", clicks: 1 }));
  const forecastInboundRows = forecastDays.map((date) => ({ date, path: `${forecastPath}/`, language: "en", languageBasis: "native", sourceId: "surface-a", medium: "email", campaign: "fact-grain", sessions: 2 }));
  const forecastReport = (kind, sliceKey, rows, qualifications) => ({ scope: { ...forecastScope, kind }, sliceKey, start: "2026-01-01", end: "2027-01-01",
    observedAt: "2027-01-02T00:00:00Z", coverage: [{ start: "2026-01-01", end: "2027-01-01", status: "complete" }], rows,
    ...(qualifications === undefined ? {} : { qualifications }) });
  const forecastImport = await run({ action: "import", operationId: "fact-grain-forecast-reports", expectedConfigRevision: configRevision,
    reports: [
      { report: forecastReport("traffic", "forecast-traffic", forecastTrafficRows, { instrumentation: [{ start: "2026-01-01", end: "2027-01-01", section: "/", exhaustive: true }] }), expectedReportRevision: null },
      { report: forecastReport("outbound", "forecast-outbound", forecastOutboundRows, { instrumentation: [{ start: "2026-01-01", end: "2027-01-01", section: "/", exhaustive: true }] }), expectedReportRevision: null },
      { report: forecastReport("inbound", "forecast-inbound", forecastInboundRows), expectedReportRevision: null },
    ], observations: [], selections: [] });
  assert.ok(forecastImport.dataRevision > replay.dataRevision, "forecast report import advances the same catalog data revision");
  const forecastTraffic = await run({ action: "get-report", scope: forecastScope, sliceKey: "forecast-traffic" }, readApi);
  assert.equal(forecastTraffic.rows.filter((row) => row.date === "2026-01-01").reduce((sum, row) => sum + row.views, 0), 10, "raw aliases survive the forecast CLI roundtrip");
  const forecastOutbound = await run({ action: "get-report", scope: { ...forecastScope, kind: "outbound" }, sliceKey: "forecast-outbound" }, readApi);
  const forecastInbound = await run({ action: "get-report", scope: { ...forecastScope, kind: "inbound" }, sliceKey: "forecast-inbound" }, readApi);
  assert.deepEqual([forecastOutbound.rows[0].path, forecastOutbound.rows[0].clicks], [`${forecastPath}/`, 1], "outbound keeps its raw path through import");
  assert.deepEqual([forecastInbound.rows[0].path, forecastInbound.rows[0].sessions], [`${forecastPath}/`, 2], "inbound keeps its raw path through import");

  const publicationHistoryById = await run({ action: "get-publication-history", expectedDataRevision: forecastImport.dataRevision,
    publicationId: publication.id, start: "2026-01-01", end: "2026-01-31", limit: 200 }, readApi);
  assert.equal(publicationHistoryById.totalRows, 60, "CLI publication detail includes both raw path facts for every day");
  assert.equal(publicationHistoryById.rows.reduce((sum, row) => sum + (row.value ?? 0), 0), 300, "CLI publication detail credits both raw aliases");
  assert.deepEqual(new Set(publicationHistoryById.rows.map((row) => row.path)), new Set([forecastEncodedPath, `${forecastPath}/`]));

  const historyHandler = createAudienceHistoryHandler({ dataApi: readApi, now: () => new Date("2027-02-01T12:00:00Z"), cursorKey: Buffer.alloc(32, 7) });
  const historySummaryResponse = await historyHandler(historyEvent({ start: "2026-01-01", end: "2026-01-30", language: "en" }));
  assert.equal(historySummaryResponse.statusCode, 200, `History summary must succeed: ${historySummaryResponse.body}`);
  const historySummary = JSON.parse(historySummaryResponse.body);
  const historyVersions = Object.fromEntries(["configRevision", "dataRevision", "calculationVersion"].map((key) => [key, String(historySummary.versions[key])]));
  const articleResponse = await historyHandler(historyEvent({ start: "2026-01-01", end: "2026-01-30", language: "en", panel: "article", source,
    publicationId: publication.id, ...historyVersions }));
  assert.equal(articleResponse.statusCode, 200, `History article detail must succeed: ${articleResponse.body}`);
  const articleDetail = JSON.parse(articleResponse.body);
  assert.equal(articleDetail.totals.views, 300, "History article detail credits raw aliases consistently");
  assert.equal(articleDetail.series.filter((row) => row.date === "2026-01-01").reduce((sum, row) => sum + (row.views ?? 0), 0), 10);

  await run({ action: "replace-report", operationId: "fact-grain-forecast-roundtrip", expectedConfigRevision: configRevision,
    expectedReportRevision: forecastTraffic.report.revision, report: { ...forecastTraffic.report, rows: forecastTraffic.rows, coverage: forecastTraffic.coverage } });
  const roundtrip = await run({ action: "get-report", scope: forecastScope, sliceKey: "forecast-traffic" }, readApi);
  assert.deepEqual(roundtrip.rows.filter((row) => row.date === "2026-01-01").map((row) => [row.path, row.views]), [[forecastEncodedPath, 7], [`${forecastPath}/`, 3]], "get-report to replace-report preserves raw fact identity");
  const forecastModule = await import(`../../infra/audience-sql-forecast.mjs?factGrain=${Date.now()}`);
  let forecastError;
  const handler = forecastModule.createAudienceForecastHandler({ dataApi: readApi, now: () => new Date("2027-02-01T12:00:00Z"), onError: (error) => { forecastError = error; } });
  const response = await handler(forecastEvent({ horizon: "30", language: "en", metric: "reach", sort: "total", surface: source }));
  assert.equal(response.statusCode, 200, `forecast request should succeed: ${forecastError?.stack ?? response.body}`);
  const forecastPayload = JSON.parse(response.body);
  const forecastActivity = forecastPayload.activities.find((item) => item.id === "article:fact-grain-site:en");
  assert.ok(forecastActivity, "forecast reads the configured article");
  assert.equal(forecastActivity.baseline.value, 300, "forecast credits both raw path aliases once per day");
  assert.equal(forecastActivity.baseline.evidence.sampleSize, 1, "forecast exposes one sample per article window");
  const response365 = await handler(forecastEvent({ horizon: "365", language: "en", metric: "reach", sort: "total", surface: source }));
  assert.equal(response365.statusCode, 200, `365-day forecast request should succeed: ${response365.body}`);
  const forecast365 = JSON.parse(response365.body);
  const forecast365Activity = forecast365.activities.find((item) => item.id === "article:fact-grain-site:en");
  const forecast365Versions = Object.fromEntries(["configRevision", "dataRevision", "calculationVersion"].map((key) => [key, String(forecast365.versions[key])]));
  const forecast365DetailResponse = await handler(forecastEvent({ horizon: "365", language: "en", metric: "reach", sort: "total", surface: source,
    activityId: "article:fact-grain-site:en", ...forecast365Versions }));
  const forecast365Detail = JSON.parse(forecast365DetailResponse.body);
  const forecast365DetailActivity = forecast365Detail.activities.find((item) => item.id === "article:fact-grain-site:en");
  assert.equal(forecast365Activity.baseline.value, 3650, `365-day cohort credits the same canonical Unicode article once: ${JSON.stringify(forecast365DetailActivity?.baseline?.evidence)}`);
  assert.equal(forecast365Activity.baseline.evidence.sampleSize, 1, "365-day cohort exposes one sample for the finite ownership segment");

  const nullTrafficRows = roundtrip.rows.map((row) => row.date === "2026-01-15" && row.path === forecastEncodedPath ? { ...row, views: null } : row);
  const nullReplacement = await run({ action: "replace-report", operationId: "fact-grain-forecast-null-cell", expectedConfigRevision: configRevision,
    expectedReportRevision: roundtrip.report.revision, report: { ...roundtrip.report, rows: nullTrafficRows, coverage: roundtrip.coverage } });
  const afterNull = await run({ action: "get-report", scope: forecastScope, sliceKey: "forecast-traffic" }, readApi);
  assert.equal(afterNull.rows.length, 730, "a null correction does not duplicate or drop raw facts");
  assert.deepEqual(afterNull.rows.filter((row) => row.date === "2026-01-15").map((row) => [row.path, row.views]), [[forecastEncodedPath, null], [`${forecastPath}/`, 3]]);
  assert.equal(afterNull.rows.reduce((sum, row) => sum + (row.views ?? 0), 0), 3643, "known total excludes only the explicit null cell");
  assert.equal(afterNull.rows.filter((row) => row.views === null).length, 1, "the explicit null remains visible as partial evidence");

  const nullPublicationHistory = await run({ action: "get-publication-history", expectedDataRevision: nullReplacement.dataRevision,
    publicationId: publication.id, start: "2026-01-01", end: "2026-01-31", limit: 200 }, readApi);
  assert.equal(nullPublicationHistory.totalRows, 60);
  assert.equal(nullPublicationHistory.rows.reduce((sum, row) => sum + (row.value ?? 0), 0), 293, "CLI detail keeps the known total after a null correction");
  assert.equal(nullPublicationHistory.rows.filter((row) => row.value === null).length, 1, "CLI detail retains the null fact");

  const nullHistorySummaryResponse = await historyHandler(historyEvent({ start: "2026-01-01", end: "2026-01-30", language: "en" }));
  assert.equal(nullHistorySummaryResponse.statusCode, 200);
  const nullHistorySummary = JSON.parse(nullHistorySummaryResponse.body);
  const nullHistoryVersions = Object.fromEntries(["configRevision", "dataRevision", "calculationVersion"].map((key) => [key, String(nullHistorySummary.versions[key])]));
  const nullArticleResponse = await historyHandler(historyEvent({ start: "2026-01-01", end: "2026-01-30", language: "en", panel: "article", source,
    publicationId: publication.id, ...nullHistoryVersions }));
  assert.equal(nullArticleResponse.statusCode, 200, `History article detail after null correction must succeed: ${nullArticleResponse.body}`);
  const nullArticle = JSON.parse(nullArticleResponse.body);
  assert.equal(nullArticle.totals.views, 293, "History detail preserves the known subtotal after a null correction");
  assert.equal(nullArticle.status.views, "partial", "the known subtotal does not certify a complete article window");
  const nullArticleTrafficSeries = nullArticle.series.filter((row) => (row.path === forecastEncodedPath || row.path === `${forecastPath}/`) &&
    Object.hasOwn(row, "views") && !Object.hasOwn(row, "clicks") && !Object.hasOwn(row, "inbound"));
  assert.equal(nullArticleTrafficSeries.reduce((sum, row) => sum + (row.views ?? 0), 0), 293, "History detail exposes the known total");
  assert.equal(nullArticleTrafficSeries.filter((row) => row.views === null).length, 1, "History detail retains explicit partial evidence");

  const afterNullForecastResponse = await handler(forecastEvent({ horizon: "30", language: "en", metric: "reach", sort: "total", surface: source }));
  assert.equal(afterNullForecastResponse.statusCode, 200, `forecast after null correction should succeed: ${afterNullForecastResponse.body}`);
  const afterNullForecast = JSON.parse(afterNullForecastResponse.body);
  const afterNullSummaryActivity = afterNullForecast.activities.find((item) => item.id === "article:fact-grain-site:en");
  assert.equal(afterNullSummaryActivity.baseline.value, null, "strict forecast does not turn an incomplete member into zero");
  assert.equal(afterNullSummaryActivity.baseline.evidence.sampleSize, 0, "strict forecast excludes the incomplete member");
  const afterNullVersions = Object.fromEntries(["configRevision", "dataRevision", "calculationVersion"].map((key) => [key, String(afterNullForecast.versions[key])]));
  const afterNullDetailedResponse = await handler(forecastEvent({ horizon: "30", language: "en", metric: "reach", sort: "total", surface: source,
    activityId: "article:fact-grain-site:en", ...afterNullVersions }));
  assert.equal(afterNullDetailedResponse.statusCode, 200, `detailed forecast after null correction should succeed: ${afterNullDetailedResponse.body}`);
  const afterNullDetailed = JSON.parse(afterNullDetailedResponse.body);
  const afterNullActivity = afterNullDetailed.activities.find((item) => item.id === "article:fact-grain-site:en");
  assert.ok(afterNullActivity.baseline.evidence.exclusions.some((item) => item.reason === "partial"), "strict forecast records the partial exclusion");
});
