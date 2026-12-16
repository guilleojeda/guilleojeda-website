import assert from "node:assert/strict";
import test from "node:test";

const enabled = process.env.RUN_AUDIENCE_MEASUREMENTS_ACCEPTANCE === "1";
const options = {
  skip: enabled ? false : "Set RUN_AUDIENCE_MEASUREMENTS_ACCEPTANCE=1 and use a disposable measurement database",
  timeout: 10 * 60 * 1000,
};
const moduleUrl = new URL("../../scripts/audience-measurements.mjs", import.meta.url);
const configRevision = "d".repeat(40);

function scope() {
  return {
    surfaceId: "simple-aws",
    provider: "ga4",
    kind: "traffic",
    definitionVersion: 1,
    timeZone: "UTC",
    selector: { propertyId: "publication-history-proof" },
  };
}

function report(rows, reportScope = scope(), sliceKey = "2026-01", coverage = [{ start: "2026-01-01", end: "2026-01-05", status: "complete" }], qualifications = undefined) {
  return {
    scope: reportScope,
    sliceKey,
    start: "2026-01-01",
    end: "2026-01-05",
    observedAt: "2026-01-06T12:00:00.000Z",
    coverage,
    ...(qualifications === undefined ? {} : { qualifications }),
    rows,
  };
}

function specialRows() {
  return [
    ["2026-01-01", 21, "/special/quote\""], ["2026-01-03", 22, "/special/quote%22"],
    ["2026-01-01", 23, "/special/angle<"], ["2026-01-03", 24, "/special/angle%3C"],
    ["2026-01-01", 25, "/special/unicode/ñ"], ["2026-01-03", 26, "/special/unicode/%C3%B1"],
  ].map(([date, views, path]) => ({ date, language: "en", languageBasis: "native", path, views }));
}

function trafficRows(values) {
  return values.map(([date, views, language = "en", languageBasis = "native"]) =>
    ({ date, language, languageBasis, path: "/com317", views }));
}

function publicationPaths(publicationIds) {
  return [
    { surfaceId: "simple-aws", path: "/com317", publicationId: publicationIds.get("com317-piece-a"), validStart: "2026-01-01", validEnd: "2026-01-03" },
    { surfaceId: "simple-aws", path: "/com317", publicationId: publicationIds.get("com317-piece-b"), validStart: "2026-01-03", validEnd: "2026-01-05" },
    { surfaceId: "simple-aws", path: "/com317", publicationId: publicationIds.get("com317-piece-uncertain"), validStart: null, validEnd: null },
  ];
}

function keys(rows) {
  return rows.map((row) => `${row.date}/${row.publicationId}/${row.language}/${row.value}`);
}

test("F3 publication history maps disjoint paths, uncertain associations, and unique continuation", options, async () => {
  const measurements = await import(moduleUrl.href);
  const catalog = await import("../../scripts/audience-catalog.mjs");
  const dataApi = await catalog.createCatalogDataApi(process.env);
  const readApi = await catalog.createCatalogDataApi(process.env);
  const run = (command, api = dataApi) => measurements.runAudienceMeasurements(command, { dataApi: api });

  await catalog.runCatalog({ action: "migrate" }, { dataApi });
  await catalog.runCatalog({
    action: "config", operationId: "publication-history-config", expectedConfigRevision: null,
    artifact: {
      revision: configRevision,
      previousRevision: null,
      sources: [{ id: "simple-aws", acquisition: "manual", language: "en", selector: {} }],
      references: { talks: [], deliveries: [], recordings: [], books: [], courses: [], activities: [], assumptions: [], effort: [] },
    },
  }, { dataApi });
  const publicationIds = new Map();
  for (const [providerId, title, url] of [
    ["com317-piece-a", "COM317 piece A", "https://simpleaws.dev/p/com317-a"],
    ["com317-piece-b", "COM317 piece B", "https://simpleaws.dev/p/com317-b"],
    ["com317-piece-uncertain", "COM317 uncertain piece", "https://simpleaws.dev/p/com317-uncertain"],
  ]) {
    await catalog.runCatalog({
      action: "add", operationId: `publication-history-${providerId}`,
      publication: { sourceId: "simple-aws", providerId, title, language: "en", publishedAt: "2025-12-01", url, channel: "web" },
    }, { dataApi });
    const publication = await catalog.runCatalog({ action: "get", sourceId: "simple-aws", providerId }, { dataApi });
    publicationIds.set(providerId, publication.publication.id);
  }
  await run({ action: "migrate" });
  await run({
    action: "import", operationId: "publication-history-report-and-paths", expectedConfigRevision: configRevision,
    reports: [{ expectedReportRevision: null, report: report(trafficRows([["2026-01-01", 11], ["2026-01-02", 12], ["2026-01-03", 13], ["2026-01-04", 14]])) }],
    publicationPaths: publicationPaths(publicationIds),
  });
  await catalog.runCatalog({
    action: "add", operationId: "publication-history-special", publication: {
      sourceId: "simple-aws", providerId: "special-path-piece", title: "Special path piece", language: "en",
      publishedAt: "2025-12-01", url: "https://simpleaws.dev/p/special-path",
    },
  }, { dataApi });
  const specialPublication = await catalog.runCatalog({ action: "get", sourceId: "simple-aws", providerId: "special-path-piece" }, { dataApi });
  const specialPublicationId = specialPublication.publication.id;
  await catalog.runCatalog({
    action: "add", operationId: "publication-history-coverage", publication: {
      sourceId: "simple-aws", providerId: "coverage-piece", title: "Coverage piece", language: "en",
      publishedAt: "2025-12-01", url: "https://simpleaws.dev/p/coverage-piece",
    },
  }, { dataApi });
  const coveragePublication = await catalog.runCatalog({ action: "get", sourceId: "simple-aws", providerId: "coverage-piece" }, { dataApi });
  const coveragePublicationId = coveragePublication.publication.id;
  await catalog.runCatalog({
    action: "import", operationId: "publication-history-special-paths", publications: [], publicationPaths: [
      ...["/special/quote%22", "/special/angle%3C", "/special/unicode/%C3%B1"].map((path) => ({
        surfaceId: "simple-aws", path, publicationId: specialPublicationId, validStart: "2026-01-01", validEnd: "2026-01-03",
      })),
      { surfaceId: "simple-aws", path: "/coverage", publicationId: coveragePublicationId, validStart: "2026-01-01", validEnd: "2026-01-04" },
      { surfaceId: "simple-aws", path: "/coverage-nonarray", publicationId: coveragePublicationId, validStart: "2026-01-01", validEnd: "2026-01-02" },
    ],
  }, { dataApi });
  const specialScope = { ...scope(), selector: { propertyId: "publication-history-special" } };
  await run({
    action: "import", operationId: "publication-history-special-report", expectedConfigRevision: configRevision,
    reports: [{ expectedReportRevision: null, report: report(specialRows(), specialScope, "special") }],
  });
  const coverageNonArrayScope = { ...scope(), selector: { propertyId: "publication-history-nonarray-coverage" } };
  await run({
    action: "import", operationId: "publication-history-nonarray-coverage", expectedConfigRevision: configRevision,
    reports: [{ expectedReportRevision: null, report: report([
      { date: "2026-01-01", language: "en", languageBasis: "native", path: "/coverage-nonarray", views: 8 },
    ], coverageNonArrayScope, "nonarray-coverage", [
      { start: "2026-01-01", end: "2026-01-02", status: "complete" },
    ], { partialDays: { day: "2026-01-01" } }) }],
  });
  const coverageScope = { ...scope(), selector: { propertyId: "publication-history-effective-coverage" } };
  await run({
    action: "import", operationId: "publication-history-effective-coverage", expectedConfigRevision: configRevision,
    reports: [{ expectedReportRevision: null, report: report([
      { date: "2026-01-01", language: "en", languageBasis: "native", path: "/coverage", views: 7 },
      { date: "2026-01-03", language: "en", languageBasis: "native", path: "/coverage", views: null },
    ], coverageScope, "effective-coverage", [
      { start: "2026-01-01", end: "2026-01-03", status: "complete" },
      { start: "2026-01-03", end: "2026-01-04", status: "unknown", reason: "missing-provider-day" },
    ], { partialDays: ["2026-01-01"] }) }],
  });
  const pieceAId = publicationIds.get("com317-piece-a");
  const pieceBId = publicationIds.get("com317-piece-b");
  const uncertainId = publicationIds.get("com317-piece-uncertain");
  const revision = (await run({ action: "status" }, readApi)).dataRevision;

  const query = (command) => run({ action: "get-publication-history", expectedDataRevision: revision, ...command }, readApi);
  for (const { rawPath, encodedPath, expected } of [
    { rawPath: "/special/quote\"", encodedPath: "/special/quote%22", expected: [["/special/quote\"", 21, specialPublicationId], ["/special/quote%22", 22, null]] },
    { rawPath: "/special/angle<", encodedPath: "/special/angle%3C", expected: [["/special/angle<", 23, specialPublicationId], ["/special/angle%3C", 24, null]] },
    { rawPath: "/special/unicode/ñ", encodedPath: "/special/unicode/%C3%B1", expected: [["/special/unicode/ñ", 25, specialPublicationId], ["/special/unicode/%C3%B1", 26, null]] },
  ]) {
    const byRawPath = await query({ surfaceId: "simple-aws", path: rawPath, start: "2026-01-01", end: "2026-01-04", limit: 10 });
    const byEncodedPath = await query({ surfaceId: "simple-aws", path: encodedPath, start: "2026-01-01", end: "2026-01-04", limit: 10 });
    assert.deepEqual(byRawPath.rows.map(({ path, value, publicationId }) => [path, value, publicationId]), expected,
      "raw path lookup preserves both raw facts and temporal ownerlessness");
    assert.deepEqual(byEncodedPath.rows, byRawPath.rows, "raw and encoded path commands share the native lookup key");
  }
  const effectiveCoverage = await query({ surfaceId: "simple-aws", path: "/coverage", start: "2026-01-01", end: "2026-01-04", limit: 10 });
  assert.deepEqual(effectiveCoverage.rows.map(({ date, value, status, coverage, reason }) => ({ date, value, status, coverage, reason })), [
    { date: "2026-01-01", value: 7, status: "partial", coverage: "partial", reason: "coverage-partial" },
    { date: "2026-01-03", value: null, status: "unknown", coverage: "unknown", reason: "null-quantity" },
  ], "CLI applies dated coverage without erasing raw values");
  const nonArrayCoverage = await query({ surfaceId: "simple-aws", path: "/coverage-nonarray", start: "2026-01-01", end: "2026-01-02", limit: 10 });
  assert.deepEqual(nonArrayCoverage.rows.map(({ value, status, coverage }) => ({ value, status, coverage })),
    [{ value: 8, status: "complete", coverage: "complete" }],
    "a non-array partialDays qualification is ignored like History");
  const specialPublicationHistory = await query({ publicationId: specialPublicationId, start: "2026-01-01", end: "2026-01-04", limit: 10 });
  assert.equal(specialPublicationHistory.totalRows, 3, "publication lookup keeps only facts inside each route interval");
  assert.deepEqual(specialPublicationHistory.rows.map(({ path, value }) => [path, value]), [
    ["/special/angle<", 23], ["/special/quote\"", 21], ["/special/unicode/ñ", 25],
  ]);
  const isolated = await query({ surfaceId: "other-surface", path: "/special/quote%22", start: "2026-01-01", end: "2026-01-04", limit: 10 });
  assert.equal(isolated.totalRows, 0, "path lookup remains surface-scoped");
  const beforeOverlap = await query({ surfaceId: "simple-aws", path: "/com317", start: "2026-01-01", end: "2026-01-05", limit: 10 });
  await assert.rejects(
    () => run({
      action: "import", operationId: "publication-history-overlap-rejected", expectedConfigRevision: configRevision,
      reports: [{ expectedReportRevision: 1, report: report(trafficRows([["2026-01-01", 11], ["2026-01-02", 12], ["2026-01-03", 13], ["2026-01-04", 14]])) }],
      publicationPaths: [{ surfaceId: "simple-aws", path: "/com317", publicationId: pieceAId, validStart: "2026-01-02", validEnd: "2026-01-04" }],
    }),
    (error) => error.code === "publication_path_overlap",
    "an overlapping confirmed path interval must be rejected",
  );
  assert.equal((await run({ action: "status" }, readApi)).dataRevision, revision, "rejected path import must not advance dataRevision");
  const afterOverlap = await query({ surfaceId: "simple-aws", path: "/com317", start: "2026-01-01", end: "2026-01-05", limit: 10 });
  assert.deepEqual(afterOverlap, beforeOverlap, "rejected path import must leave the path history unchanged");

  const first = await query({ surfaceId: "simple-aws", path: "/com317", start: "2026-01-01", end: "2026-01-05", limit: 2 });
  assert.equal(first.totalRows, 4);
  assert.deepEqual(keys(first.rows), [`2026-01-01/${pieceAId}/en/11`, `2026-01-02/${pieceAId}/en/12`]);
  assert.ok(Array.isArray(first.next) && first.next.length === 6, "first page has an opaque six-part continuation");
  assert.deepEqual(first.uncertainAssociations, [{
    surfaceId: "simple-aws", path: "/com317", publicationId: uncertainId, validStart: null, validEnd: null,
    provenance: {}, revision: 1,
  }]);

  const second = await query({
    surfaceId: "simple-aws", path: "/com317", start: "2026-01-01", end: "2026-01-05", limit: 2,
    after: first.next,
  });
  assert.deepEqual(keys(second.rows), [`2026-01-03/${pieceBId}/en/13`, `2026-01-04/${pieceBId}/en/14`]);
  assert.equal(second.next, null, "the continuation terminates without duplicate rows");
  assert.equal(new Set([...first.rows, ...second.rows].map((row) => `${row.date}/${row.publicationId}`)).size, 4);

  const publicationPage = await query({ publicationId: pieceBId, start: "2026-01-03", end: "2026-01-05", limit: 10 });
  assert.equal(publicationPage.totalRows, 2);
  assert.deepEqual(publicationPage.rows.map((row) => Number(row.value)), [13, 14]);
  assert.ok(publicationPage.rows.every((row) => row.publicationId === pieceBId));

  await run({
    action: "replace-report", operationId: "publication-history-report-correction", expectedConfigRevision: configRevision,
    expectedReportRevision: 1,
    report: report(trafficRows([["2026-01-01", 11], ["2026-01-02", 12], ["2026-01-03", 30], ["2026-01-04", 14]])),
  });
  await assert.rejects(
    () => run({ action: "get-publication-history", expectedDataRevision: revision,
      surfaceId: "simple-aws", path: "/com317", start: "2026-01-01", end: "2026-01-05", limit: 2, after: first.next }, readApi),
    (error) => error.code === "revision_conflict",
    "a continuation from an older data revision must be rejected",
  );
  const currentRevision = (await run({ action: "status" }, readApi)).dataRevision;
  const refreshed = await run({ action: "get-publication-history", expectedDataRevision: currentRevision,
    surfaceId: "simple-aws", path: "/com317", start: "2026-01-01", end: "2026-01-05", limit: 2 }, readApi);
  const refreshedTail = await run({ action: "get-publication-history", expectedDataRevision: currentRevision,
    surfaceId: "simple-aws", path: "/com317", start: "2026-01-01", end: "2026-01-05", limit: 2, after: refreshed.next }, readApi);
  assert.deepEqual(refreshedTail.rows.map((row) => Number(row.value)), [30, 14]);

  await run({
    action: "replace-report", operationId: "publication-history-effective-language-collision", expectedConfigRevision: configRevision,
    expectedReportRevision: 2,
    report: report(trafficRows([
      ["2026-01-01", 11], ["2026-01-01", 12, "es", "path"], ["2026-01-02", 12],
      ["2026-01-03", 30], ["2026-01-04", 14],
    ])),
  });
  const collisionRevision = (await run({ action: "status" }, readApi)).dataRevision;
  for (const selector of [{ publicationId: pieceAId }, { surfaceId: "simple-aws", path: "/com317" }]) {
    const query = { action: "get-publication-history", expectedDataRevision: collisionRevision,
      ...selector, start: "2026-01-01", end: "2026-01-03", limit: 1 };
    const collisionFirst = await run(query, readApi);
    assert.equal(collisionFirst.totalRows, 3, "effective-language collision retains both persisted facts");
    assert.deepEqual(collisionFirst.rows.map((row) => [row.date, Number(row.value)]), [["2026-01-01", 11]]);
    const collisionSecond = await run({ ...query, after: collisionFirst.next }, readApi);
    assert.deepEqual(collisionSecond.rows.map((row) => [row.date, Number(row.value)]), [["2026-01-01", 12]],
      "continuation returns the other fact on the same date, not a later equal-valued row");
    const collisionThird = await run({ ...query, after: collisionSecond.next }, readApi);
    assert.deepEqual(collisionThird.rows.map((row) => [row.date, Number(row.value)]), [["2026-01-02", 12]]);
    assert.equal(collisionThird.next, null);
    assert.equal([...collisionFirst.rows, ...collisionSecond.rows, ...collisionThird.rows]
      .reduce((sum, row) => sum + Number(row.value), 0), 35);
  }

});
