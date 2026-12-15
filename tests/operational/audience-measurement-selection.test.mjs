import assert from "node:assert/strict";
import test from "node:test";

// Operator-only proof for the manual selection controls in the Phase 3 plan.
// The local runner supplies an isolated PostgreSQL Data API adapter. No AWS or
// provider calls are permitted by this test.
const enabled = process.env.RUN_AUDIENCE_MEASUREMENTS_ACCEPTANCE === "1";
const options = {
  skip: enabled ? false : "Set RUN_AUDIENCE_MEASUREMENTS_ACCEPTANCE=1 and use a disposable measurement database",
  timeout: 10 * 60 * 1000,
};
const moduleUrl = new URL("../../scripts/audience-measurements.mjs", import.meta.url);
const configRevision = "a".repeat(40);

function scope(metric) {
  return {
    surfaceId: metric === "builder-article-views" ? "builder-center" : "owner",
    provider: "owner",
    kind: "observation",
    definitionVersion: 1,
    timeZone: "UTC",
    selector: { source: metric === "builder-article-views" ? "builder-center" : "owner", metric },
  };
}

function observationReport(scopeValue, sliceKey, start, end, observedAt, observations) {
  return {
    scope: scopeValue,
    sliceKey,
    start,
    end,
    observedAt,
    coverage: [{ start, end, status: "complete" }],
    rows: [],
    observations,
  };
}

function builderObservation(id, language, value, startDate, observedAt) {
  return {
    id,
    metric: "builder-article-views",
    language,
    value,
    unit: "views",
    periodStart: startDate,
    periodEnd: null,
    asOf: observedAt,
    observedAt,
    basis: "snapshot",
    provenance: { source: "owner", observationId: id },
    coverage: "complete",
  };
}

function attendanceObservation(id, count, deliveryIds, observedAt) {
  return {
    id,
    metric: "talk-attendance",
    value: count,
    unit: "attendees",
    periodStart: null,
    periodEnd: null,
    asOf: null,
    observedAt,
    basis: "snapshot",
    deliveryIds,
    provenance: { source: "owner", evidence: `selection-proof/${id}` },
    coverage: "complete",
  };
}

function resultError(value) {
  return value?.error ?? value;
}

async function expectCode(call, pattern, label) {
  const value = await Promise.resolve().then(call).catch((error) => error);
  const error = resultError(value);
  assert.ok(error?.code, `${label} must expose error.code`);
  assert.match(error.code, pattern, label);
  return error.code;
}

function receipt(result, operationId) {
  assert.equal(result?.receipt?.operationId, operationId, "mutation must return its operation receipt");
  return result.receipt;
}

test("F3 manual Builder pair and attendance overlap controls rollback atomically", options, async () => {
  assert.match(process.env.AUDIENCE_CATALOG_DATABASE ?? "", /^audience_catalog_test_[a-z0-9_]+$/u,
    "use a dedicated local database; never run this proof against production");

  const measurements = await import(moduleUrl.href);
  const catalog = await import("../../scripts/audience-catalog.mjs");
  const dataApi = await catalog.createCatalogDataApi(process.env);
  const readApi = await catalog.createCatalogDataApi(process.env);
  const run = (command, api = dataApi) => measurements.runAudienceMeasurements(command, { dataApi: api });
  const read = (command) => run(command, readApi);
  const status = () => read({ action: "status" });
  const getObservation = (id) => read({ action: "get-observation", id });

  await catalog.runCatalog({ action: "migrate" }, { dataApi });
  await catalog.runCatalog({
    action: "config",
    operationId: "selection-proof-config",
    expectedConfigRevision: null,
    artifact: {
      revision: configRevision,
      previousRevision: null,
      sources: [{ id: "builder-center", acquisition: "manual", language: null, selector: { authorId: "selection-proof" } }],
      references: { talks: [], deliveries: [], recordings: [], books: [], courses: [], activities: [], assumptions: [], effort: [] },
    },
  }, { dataApi });
  await run({ action: "migrate" });

  const builderScope = scope("builder-article-views");
  const builderA = [
    builderObservation("builder-proof-a-en", "en", 31, "2026-06-01", "2026-06-02T12:00:00.000Z"),
    builderObservation("builder-proof-a-es", "es", 17, "2026-06-01", "2026-06-02T12:00:00.000Z"),
  ];
  const builderB = [
    builderObservation("builder-proof-b-en", "en", 43, "2026-07-01", "2026-07-02T12:00:00.000Z"),
    builderObservation("builder-proof-b-es", "es", 29, "2026-07-01", "2026-07-02T12:00:00.000Z"),
  ];
  await run({
    action: "replace-report", operationId: "selection-proof-builder-a", expectedConfigRevision: configRevision,
    expectedReportRevision: null,
    report: observationReport(builderScope, "builder-2026-06", "2026-06-01", "2026-06-02", "2026-06-02T12:00:00.000Z", builderA),
  });
  await run({
    action: "replace-report", operationId: "selection-proof-builder-b", expectedConfigRevision: configRevision,
    expectedReportRevision: null,
    report: observationReport(builderScope, "builder-2026-07", "2026-07-01", "2026-07-02", "2026-07-02T12:00:00.000Z", builderB),
  });

  const firstBuilderRevision = (await status()).dataRevision;
  const selectedA = await run({
    action: "select", operationId: "selection-proof-builder-select-a", expectedConfigRevision: configRevision,
    expectedDataRevision: firstBuilderRevision,
    selections: builderA.map(({ id }) => ({ observationId: id, purpose: "public-reach" })),
  });
  receipt(selectedA, "selection-proof-builder-select-a");
  let selectedRevision = selectedA.dataRevision;
  for (const row of builderA) assert.deepEqual((await getObservation(row.id)).selections.map(({ purpose }) => purpose), ["public-reach"]);

  const builderBeforeImport = await read({ action: "get-report", scope: builderScope, sliceKey: "builder-2026-06" });
  const englishBeforeImport = await getObservation(builderA[0].id);
  const spanishBeforeImport = await getObservation(builderA[1].id);
  const stateBeforeImport = await status();
  await expectCode(() => run({
    action: "import", operationId: "selection-proof-top-level-builder-mismatch", expectedConfigRevision: configRevision,
    reports: [{ expectedReportRevision: builderBeforeImport.report.revision,
      report: observationReport(builderScope, "builder-2026-06", "2026-06-01", "2026-06-02", "2026-06-02T12:00:00.000Z", []) }],
    observations: [{ ...builderA[0], periodStart: "2026-05-01",
      report: { scope: builderScope, sliceKey: "builder-2026-06" } }],
  }), /invalid|selection|pair/iu, "top-level imported observations must preserve the selected Builder pair");
  assert.deepEqual(await status(), stateBeforeImport, "invalid top-level import must preserve the committed revision");
  assert.deepEqual(await read({ action: "get-report", scope: builderScope, sliceKey: "builder-2026-06" }), builderBeforeImport,
    "invalid top-level import must roll back the replaced report");
  assert.deepEqual(await getObservation(builderA[0].id), englishBeforeImport, "invalid top-level import must preserve English and its selection");
  assert.deepEqual(await getObservation(builderA[1].id), spanishBeforeImport, "invalid top-level import must preserve Spanish and its selection");
  const receiptRows = await readApi("ExecuteStatement", { sql: "SELECT count(*) FROM audience_catalog.operation_receipt WHERE operation_id = :id",
    parameters: [{ name: "id", value: { stringValue: "selection-proof-top-level-builder-mismatch" } }] });
  assert.equal(Number(receiptRows.records[0][0].longValue ?? receiptRows.records[0][0].stringValue), 0,
    "invalid top-level import must not save a success receipt");

  const coherentImport = {
    action: "import", operationId: "selection-proof-top-level-builder-coherent", expectedConfigRevision: configRevision,
    reports: [{ expectedReportRevision: builderBeforeImport.report.revision,
      report: observationReport(builderScope, "builder-2026-06", "2026-06-01", "2026-06-02", "2026-06-02T12:00:00.000Z",
        [{ ...builderA[0], periodStart: "2026-05-01" }]) }],
    observations: builderA.map((row) => ({ ...row, report: { scope: builderScope, sliceKey: "builder-2026-06" } })),
  };
  const coherentResult = await run(coherentImport);
  selectedRevision = coherentResult.dataRevision;
  assert.equal((await getObservation(builderA[0].id)).observation.periodStart, "2026-06-01", "final English evidence is coherent");
  assert.equal((await getObservation(builderA[1].id)).observation.periodStart, "2026-06-01", "final Spanish evidence is coherent");
  const coherentReplay = await run(coherentImport);
  assert.deepEqual(coherentReplay.receipt, coherentResult.receipt, "coherent import recovers the same receipt");
  assert.equal(coherentReplay.dataRevision, selectedRevision, "coherent replay does not advance the revision");

  await expectCode(() => run({
    action: "select", operationId: "selection-proof-builder-partial", expectedConfigRevision: configRevision,
    expectedDataRevision: selectedRevision,
    selections: [{ observationId: builderA[1].id, purpose: "public-reach", remove: true }],
  }), /invalid|selection|pair/iu, "partial Builder pair rejection");
  assert.equal((await status()).dataRevision, selectedRevision, "partial-pair rejection must not advance data revision");
  assert.deepEqual((await getObservation(builderA[1].id)).selections.map(({ purpose }) => purpose), ["public-reach"],
    "partial-pair rejection must retain both prior selections");

  await expectCode(() => run({
    action: "select", operationId: "selection-proof-builder-mixed", expectedConfigRevision: configRevision,
    expectedDataRevision: selectedRevision,
    selections: [
      { observationId: builderA[1].id, purpose: "public-reach", remove: true },
      { observationId: builderB[1].id, purpose: "public-reach" },
    ],
  }), /invalid|selection|pair/iu, "mixed-capture Builder pair rejection");
  assert.equal((await status()).dataRevision, selectedRevision, "mixed-pair rejection must not advance data revision");
  for (const row of builderA) assert.deepEqual((await getObservation(row.id)).selections.map(({ purpose }) => purpose), ["public-reach"]);
  assert.deepEqual((await getObservation(builderB[1].id)).selections, [], "mixed-pair rollback must not select the other capture");

  const selectedB = await run({
    action: "select", operationId: "selection-proof-builder-select-b", expectedConfigRevision: configRevision,
    expectedDataRevision: selectedRevision,
    selections: [
      ...builderA.map(({ id }) => ({ observationId: id, purpose: "public-reach", remove: true })),
      ...builderB.map(({ id }) => ({ observationId: id, purpose: "public-reach" })),
    ],
  });
  receipt(selectedB, "selection-proof-builder-select-b");
  for (const row of builderA) assert.deepEqual((await getObservation(row.id)).selections, []);
  for (const row of builderB) assert.deepEqual((await getObservation(row.id)).selections.map(({ purpose }) => purpose), ["public-reach"]);

  const withdrawn = await run({
    action: "select", operationId: "selection-proof-builder-withdraw", expectedConfigRevision: configRevision,
    expectedDataRevision: selectedB.dataRevision,
    selections: builderB.map(({ id }) => ({ observationId: id, purpose: "public-reach", remove: true })),
  });
  receipt(withdrawn, "selection-proof-builder-withdraw");
  for (const row of builderB) {
    const witness = await getObservation(row.id);
    assert.deepEqual(witness.selections, [], "withdrawal must remove both public selections");
    assert.equal(witness.observation.value, row.value, "withdrawal must retain private evidence");
  }

  await expectCode(() => run({
    action: "select", operationId: "selection-proof-wrong-merge-version", expectedConfigRevision: configRevision,
    expectedDataRevision: selectedB.dataRevision,
    selections: [{ observationId: builderA[0].id, purpose: "public-reach" }],
  }), /revision|stale|concurrent/iu, "wrong Builder merge version");
  assert.equal((await status()).dataRevision, withdrawn.dataRevision, "wrong merge version must not advance data revision");
  assert.deepEqual((await getObservation(builderA[0].id)).selections, [], "wrong merge version must preserve withdrawal");

  const attendanceScope = scope("talk-attendance");
  const attendance = [
    attendanceObservation("attendance-proof-a", 12, ["delivery-proof-a", "delivery-proof-b"], "2026-08-01T12:00:00.000Z"),
    attendanceObservation("attendance-proof-overlap", 8, ["delivery-proof-b", "delivery-proof-c"], "2026-08-02T12:00:00.000Z"),
  ];
  await run({
    action: "replace-report", operationId: "selection-proof-attendance-a", expectedConfigRevision: configRevision,
    expectedReportRevision: null,
    report: observationReport(attendanceScope, "attendance-2026-08-a", "2026-08-01", "2026-08-02", "2026-08-02T12:00:00.000Z", [attendance[0]]),
  });
  await run({
    action: "replace-report", operationId: "selection-proof-attendance-overlap-report", expectedConfigRevision: configRevision,
    expectedReportRevision: null,
    report: observationReport(attendanceScope, "attendance-2026-08-overlap", "2026-08-02", "2026-08-03", "2026-08-03T12:00:00.000Z", [attendance[1]]),
  });
  const attendanceBefore = await status();
  const selectedAttendance = await run({
    action: "select", operationId: "selection-proof-attendance-select-a", expectedConfigRevision: configRevision,
    expectedDataRevision: attendanceBefore.dataRevision,
    selections: [{ observationId: attendance[0].id, purpose: "public-reach" }],
  });
  receipt(selectedAttendance, "selection-proof-attendance-select-a");
  const attendanceRevision = selectedAttendance.dataRevision;
  assert.deepEqual((await getObservation(attendance[0].id)).selections.map(({ purpose }) => purpose), ["public-reach"]);

  await expectCode(() => run({
    action: "select", operationId: "selection-proof-attendance-overlap", expectedConfigRevision: configRevision,
    expectedDataRevision: attendanceRevision,
    selections: [{ observationId: attendance[1].id, purpose: "public-reach" }],
  }), /invalid|selection|delivery|overlap|disjoint/iu, "overlapping attendance rejection");
  assert.equal((await status()).dataRevision, attendanceRevision, "overlap rejection must rollback the data revision");
  assert.deepEqual((await getObservation(attendance[0].id)).selections.map(({ purpose }) => purpose), ["public-reach"],
    "overlap rejection must retain the existing attendance selection");
  assert.deepEqual((await getObservation(attendance[1].id)).selections, [],
    "overlap rejection must rollback the attempted attendance selection");
});

test("F3 overlapping attendance selection rolls back without changing the prior selection", options, async () => {
  const measurements = await import(`${moduleUrl.href}?attendance=${Date.now()}`);
  const catalog = await import("../../scripts/audience-catalog.mjs");
  const dataApi = await catalog.createCatalogDataApi(process.env);
  const readApi = await catalog.createCatalogDataApi(process.env);
  const run = (command, api = dataApi) => measurements.runAudienceMeasurements(command, { dataApi: api });
  const read = (command) => run(command, readApi);
  const status = () => read({ action: "status" });
  const getObservation = (id) => read({ action: "get-observation", id });

  await catalog.runCatalog({ action: "migrate" }, { dataApi });
  const catalogStatus = await catalog.runCatalog({ action: "status" }, { dataApi: readApi });
  if (catalogStatus.configRevision === null) {
    await catalog.runCatalog({
      action: "config",
      operationId: "selection-proof-attendance-config",
      expectedConfigRevision: null,
      artifact: {
        revision: configRevision,
        previousRevision: null,
        sources: [{ id: "builder-center", acquisition: "manual", language: null, selector: { authorId: "selection-proof" } }],
        references: { talks: [], deliveries: [], recordings: [], books: [], courses: [], activities: [], assumptions: [], effort: [] },
      },
    }, { dataApi });
  }
  await run({ action: "migrate" });

  const attendance = [
    attendanceObservation("attendance-proof-second-a", 12, ["delivery-proof-second-a", "delivery-proof-second-b"], "2026-09-01T12:00:00.000Z"),
    attendanceObservation("attendance-proof-second-overlap", 8, ["delivery-proof-second-b", "delivery-proof-second-c"], "2026-09-02T12:00:00.000Z"),
  ];
  await run({
    action: "replace-report", operationId: "selection-proof-attendance-second-a", expectedConfigRevision: configRevision,
    expectedReportRevision: null,
    report: observationReport(scope("talk-attendance"), "attendance-2026-09-second-a", "2026-09-01", "2026-09-02", "2026-09-02T12:00:00.000Z", [attendance[0]]),
  });
  await run({
    action: "replace-report", operationId: "selection-proof-attendance-second-overlap", expectedConfigRevision: configRevision,
    expectedReportRevision: null,
    report: observationReport(scope("talk-attendance"), "attendance-2026-09-second-overlap", "2026-09-02", "2026-09-03", "2026-09-03T12:00:00.000Z", [attendance[1]]),
  });
  const before = await status();
  const selected = await run({
    action: "select", operationId: "selection-proof-attendance-second-select", expectedConfigRevision: configRevision,
    expectedDataRevision: before.dataRevision,
    selections: [{ observationId: attendance[0].id, purpose: "public-reach" }],
  });
  receipt(selected, "selection-proof-attendance-second-select");
  const selectedRevision = selected.dataRevision;

  await expectCode(() => run({
    action: "select", operationId: "selection-proof-attendance-second-wrong-version", expectedConfigRevision: configRevision,
    expectedDataRevision: before.dataRevision,
    selections: [{ observationId: attendance[1].id, purpose: "public-reach" }],
  }), /revision|stale|concurrent/iu, "wrong attendance merge version");
  assert.equal((await status()).dataRevision, selectedRevision, "wrong merge version must preserve data revision");
  assert.deepEqual((await getObservation(attendance[0].id)).selections.map(({ purpose }) => purpose), ["public-reach"]);

  await expectCode(() => run({
    action: "select", operationId: "selection-proof-attendance-second-select-overlap", expectedConfigRevision: configRevision,
    expectedDataRevision: selectedRevision,
    selections: [{ observationId: attendance[1].id, purpose: "public-reach" }],
  }), /invalid|selection|delivery|overlap|disjoint/iu, "overlapping attendance rejection");
  assert.equal((await status()).dataRevision, selectedRevision, "overlap rejection must not advance data revision");
  assert.deepEqual((await getObservation(attendance[0].id)).selections.map(({ purpose }) => purpose), ["public-reach"],
    "overlap rejection must retain the prior attendance selection");
  assert.deepEqual((await getObservation(attendance[1].id)).selections, [],
    "overlap rejection must rollback the attempted selection");
});
