import assert from "node:assert/strict";
import test from "node:test";
import { createCatalogDataApi, runCatalog } from "../../scripts/audience-catalog.mjs";
import { runAudienceMeasurements } from "../../scripts/audience-measurements.mjs";

const enabled = process.env.RUN_AUDIENCE_MEASUREMENTS_ACCEPTANCE === "1";
const source = "personal-site";
const configRevision = "a".repeat(40);
const scope = { surfaceId: source, provider: "ga4", kind: "traffic", definitionVersion: 1, timeZone: "UTC", selector: { fixture: "instrumentation-correction" } };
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
  scope, sliceKey, start, end, observedAt: "2026-02-01T12:00:00Z",
  coverage: [{ start, end, status: "complete" }],
  ...(qualifications === undefined ? {} : { qualifications }), rows,
});
const initialQualifications = {
  instrumentation: [
    { start: "2026-01-01", end: "2026-01-06", section: "/articles/", reference: "positive-articles", exhaustive: true },
    { start: "2026-01-01", end: "2026-01-06", section: "/else", reference: "positive-else", exhaustive: true },
  ],
};

test("instrumentation corrections replace one claim window and preserve independent claims", { skip: !enabled, timeout: 600000 }, async () => {
  const dataApi = await createCatalogDataApi();
  const readApi = await createCatalogDataApi();
  const run = (command, api = dataApi) => runAudienceMeasurements(command, { dataApi: api });
  const catalog = (command) => runCatalog(command, { dataApi });
  const get = (sliceKey = "instrumentation") => run({ action: "get-report", scope, sliceKey }, readApi);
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
