import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

// Operator-only acceptance test. It uses the real RDS Data API client, but only
// when an explicitly disposable catalog database is selected. The test never
// performs AWS control-plane operations and never talks to a provider.
const enabled = process.env.RUN_AUDIENCE_MEASUREMENTS_ACCEPTANCE === "1";
const options = {
  skip: enabled
    ? false
    : "Set RUN_AUDIENCE_MEASUREMENTS_ACCEPTANCE=1 and use an empty, disposable catalog database",
  timeout: 15 * 60 * 1000,
};
const moduleUrl = new URL("../../scripts/audience-measurements.mjs", import.meta.url);
const firstConfigRevision = "f".repeat(40);
const nowValue = "2026-12-12T12:00:00.000Z";
const reportObservedAt = "2026-01-04T15:00:00.000Z";
const publicationUrl = "https://simpleaws.dev/p/phase3-measurement-fixture";

function scope(kind, timeZone, selector = {}, provider = "ga4") {
  return {
    surfaceId: "simple-aws",
    provider,
    kind,
    definitionVersion: 1,
    timeZone,
    selector,
  };
}

function report(scopeValue, rows, overrides = {}) {
  return {
    scope: scopeValue,
    sliceKey: "2026-01",
    start: "2026-01-01",
    end: "2026-01-04",
    observedAt: reportObservedAt,
    coverage: [{ start: "2026-01-01", end: "2026-01-04", status: "complete" }],
    rows,
    ...overrides,
  };
}

function dailySessions(day, value) {
  return { date: day, sessions: value };
}

function dailyArrival(index, value = 1) {
  const day = `2026-01-${String((index % 3) + 1).padStart(2, "0")}`;
  return {
    date: day,
    path: `/phase3/inbound/${index}`,
    language: index % 2 === 0 ? "en" : "es",
    sourceId: "personal-site",
    medium: "email",
    campaign: `phase3-${index}`,
    sessions: value,
  };
}

function observationRow(publicationId, value, overrides = {}) {
  return {
    kind: "observation",
    metric: "article-views",
    publicationId,
    language: "en",
    value,
    unit: "views",
    periodStart: "2026-01-01",
    periodEnd: "2026-01-04",
    asOf: "2026-01-04T12:00:00.000Z",
    observedAt: "2026-01-04T12:00:00.000Z",
    basis: "period",
    provenance: { source: "phase3-fixture", reference: "article-views" },
    coverage: "complete",
    ...overrides,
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

function isWrite(operation, params, result) {
  return Boolean(params.transactionId && (
    result?.numberOfRecordsUpdated > 0 ||
    result?.updateResults?.length > 0 ||
    /\b(?:insert\s+into|update\s+\S+\s+set|delete\s+from|merge\s+into)\b/iu.test(params.sql ?? "")
  ));
}

function receipt(result, operationId) {
  assert.ok(result?.receipt && typeof result.receipt === "object", "mutation must return a receipt");
  assert.equal(result.receipt.operationId, operationId);
  return result.receipt;
}

function reportWitness(result, label) {
  assert.ok(result?.report && typeof result.report === "object", `${label} must return report`);
  assert.ok(Array.isArray(result.coverage), `${label} must return coverage`);
  assert.ok(Array.isArray(result.rows), `${label} must return rows`);
  assert.ok(Array.isArray(result.observations), `${label} must return observations`);
  return result;
}

function rowsByDay(witness) {
  return new Map(witness.rows.map((row) => [row.date, row.sessions]));
}

function arrivalsByPath(rows) {
  return Object.fromEntries(rows.map((row) => [row.path, row]));
}

function selectionPurposes(result) {
  assert.ok(Array.isArray(result.selections), "get-observation must return selections");
  return result.selections.map(({ purpose }) => purpose).sort();
}

function heldAcquisition(run, command, dataApi, now, payload) {
  const entered = Promise.withResolvers();
  const provider = Promise.withResolvers();
  const outcome = run(command, {
    dataApi,
    now,
    acquireReport: async () => {
      entered.resolve();
      return provider.promise;
    },
  }).catch((error) => error);
  return {
    arrived: Promise.race([
      entered.promise,
      outcome.then((value) => {
        assert.fail(`acquisition finished before requesting its provider: ${resultError(value)?.code ?? "unexpected success"}`);
      }),
    ]),
    release: () => provider.resolve(payload),
    outcome,
  };
}

async function makeCommitResponseLostApi(client, { onCommit } = {}) {
  const committedWriteTransactions = new Set();
  let lostCommit = false;
  const call = async (operation, params) => {
    const result = await client(operation, params);
    if (isWrite(operation, params, result)) committedWriteTransactions.add(params.transactionId);
    if (operation === "CommitTransaction" && committedWriteTransactions.has(params.transactionId) && !lostCommit) {
      lostCommit = true;
      await onCommit?.();
      throw Object.assign(new Error("transport lost after real CommitTransaction"), { code: "TransportUncertain" });
    }
    return result;
  };
  return { call, wasLost: () => lostCommit };
}

function makeRollbackAtCommitApi(client, { assertPending }) {
  const writes = new Set();
  let interrupted = false;
  const call = async (operation, params) => {
    if (operation !== "CommitTransaction" || interrupted || !writes.has(params.transactionId)) {
      const result = await client(operation, params);
      if (isWrite(operation, params, result)) writes.add(params.transactionId);
      return result;
    }
    await assertPending();
    interrupted = true;
    try {
      await client("ExecuteStatement", {
        resourceArn: params.resourceArn,
        secretArn: params.secretArn,
        database: process.env.AUDIENCE_CATALOG_DATABASE,
        transactionId: params.transactionId,
        sql: "SELECT 1 / 0",
      });
      assert.fail("the injected SQL fault must fail the active transaction");
    } catch (error) {
      const expected = error.code === "TransactionExecutionFailed" ||
        error.name === "DatabaseErrorException" && /division by zero/i.test(error.message);
      if (!expected) throw error;
    } finally {
      await client("RollbackTransaction", params);
    }
    throw Object.assign(new Error("forced rollback at the real commit boundary"), { code: "ForcedRollback" });
  };
  return { call, wasInterrupted: () => interrupted };
}

test("F3 measurements preserve reports, observations, selections, and transaction receipts", options, async (t) => {
  const database = process.env.AUDIENCE_CATALOG_DATABASE ?? "";
  assert.match(database, /^audience_catalog_test_[a-z0-9_]+$/u,
    "use a dedicated catalog test database for measurement acceptance");

  const measurements = await import(moduleUrl.href);
  assert.equal(typeof measurements.runAudienceMeasurements, "function",
    "scripts/audience-measurements.mjs must export runAudienceMeasurements");
  const { createCatalogDataApi, runCatalog } = await import("../../scripts/audience-catalog.mjs");
  const catalogDataApi = await createCatalogDataApi(process.env);
  const independentDataApi = await createCatalogDataApi(process.env);
  const measurementDataApi = catalogDataApi;
  const independentMeasurementDataApi = independentDataApi;
  const now = () => new Date(nowValue);
  const runCatalogCommand = (command, dataApi = catalogDataApi) =>
    runCatalog(command, { dataApi, now });
  const run = (command, dataApi = measurementDataApi) =>
    measurements.runAudienceMeasurements(command, { dataApi, now });
  const read = (command) => run(command, independentMeasurementDataApi);
  const status = () => read({ action: "status" });
  const getReport = (scopeValue, sliceKey = "2026-01") => read({ action: "get-report", scope: scopeValue, sliceKey });
  const getObservation = (id) => read({ action: "get-observation", id });

  await runCatalogCommand({ action: "migrate" });
  assert.equal((await runCatalogCommand({ action: "status" })).configRevision, null,
    "the acceptance database must be empty before the phase-2 fixture is loaded");
  const catalogArtifact = {
    revision: firstConfigRevision,
    previousRevision: null,
    sources: [{
      id: "simple-aws",
      acquisition: "automatic",
      language: "en",
      selector: { publicationId: "phase3-measurement-fixture" },
    }],
    references: {
      talks: [], deliveries: [], recordings: [], books: [], courses: [],
      activities: [], assumptions: [], effort: [],
    },
  };
  await runCatalogCommand({
    action: "config",
    operationId: "f3-config",
    expectedConfigRevision: null,
    artifact: catalogArtifact,
  });
  await runCatalogCommand({
    action: "add",
    operationId: "f3-add-publication",
    publication: {
      sourceId: "simple-aws",
      providerId: "phase3-measurement-fixture",
      title: "Phase 3 measurement fixture",
      language: "en",
      publishedAt: "2026-01-01",
      url: publicationUrl,
      channel: "web",
    },
  });
  const publication = (await runCatalogCommand({
    action: "get", sourceId: "simple-aws", providerId: "phase3-measurement-fixture",
  })).publication;
  assert.ok(publication?.id, "the measurement must use a publication identity from the catalog");
  await runCatalogCommand({
    action: "add",
    operationId: "f3-add-unselected-publication",
    publication: {
      sourceId: "simple-aws",
      providerId: "phase3-unselected-fixture",
      title: "Phase 3 unselected measurement fixture",
      language: "en",
      publishedAt: "2026-01-01",
      url: "https://simpleaws.dev/p/phase3-unselected-fixture",
      channel: "web",
    },
  });
  const unselectedPublication = (await runCatalogCommand({
    action: "get", sourceId: "simple-aws", providerId: "phase3-unselected-fixture",
  })).publication;

  await run({ action: "migrate" });
  const robotScope = {
    id: "b".repeat(64), surfaceId: "robot-runner", provider: "robot-api", kind: "robot-product",
    definitionVersion: 1, timeZone: "UTC", selector: { source: "robot-runner", report: "product" },
  };
  const robotObservation = (metric, unit, window, value, asOf, observedAt) => ({
    id: `robot-${metric}-${window}-${asOf}`, subjectKey: `${window}|${asOf}`, metric, value, unit, window,
    period: window, periodKey: window, periodStart: asOf.slice(0, 10), periodEnd: new Date(Date.parse(asOf) + 86_400_000).toISOString().slice(0, 10),
    asOf, observedAt, basis: "current", provenance: { source: "current-state", family: "robot-product", scopeId: robotScope.id, period: window, window, generatedAt: observedAt }, coverage: "complete",
  });
  const robotReport = (sliceKey, asOf, observedAt, value) => ({
    scope: robotScope, sliceKey, start: asOf.slice(0, 10), end: `${new Date(Date.parse(asOf) + 86_400_000).toISOString().slice(0, 10)}`,
    observedAt, coverage: [{ start: asOf.slice(0, 10), end: new Date(Date.parse(asOf) + 86_400_000).toISOString().slice(0, 10), status: "complete" }], rows: [],
    qualifications: ["fixture-qualified"], provenance: { source: "robot-fixture", reference: sliceKey }, facts: { windowCount: 1 }, unit: "mixed", granularity: "snapshot",
    observations: [robotObservation("robot-registered-users", "users", "total", value, asOf, observedAt)],
  });
  const robotPast = await run({ action: "replace-report", operationId: "f3-robot-past", expectedConfigRevision: firstConfigRevision,
    expectedReportRevision: null, report: robotReport("2026-11", "2026-11-30T12:00:00.000Z", "2026-11-30T12:00:01.000Z", 17) });
  const robotFresh = await measurements.runAudienceMeasurements({ action: "acquire", operationId: "f3-robot-fresh", expectedConfigRevision: firstConfigRevision,
    scope: robotScope, sliceKey: "2026-12" }, { dataApi: measurementDataApi, now, acquireReport: async () => robotReport("2026-12", "2026-12-12T12:00:00.000Z", "2026-12-12T12:00:01.000Z", 18) });
  receipt(robotPast, "f3-robot-past");
  receipt(robotFresh, "f3-robot-fresh");
  const freshRobotReport = await getReport(robotScope, "2026-12");
  assert.equal(freshRobotReport.observations[0].value, 18);
  assert.deepEqual(freshRobotReport.report.provenance, { source: "robot-fixture", reference: "2026-12" });
  assert.deepEqual(freshRobotReport.report.facts, { windowCount: 1 });
  assert.deepEqual(freshRobotReport.report.qualifications, ["fixture-qualified"]);
  assert.equal(freshRobotReport.report.unit, "mixed");
  assert.equal(freshRobotReport.report.granularity, "snapshot");
  assert.equal((await getReport(robotScope, "2026-11")).observations[0].value, 17, "fresh Robot acquisition retains prior slices");
  const initialStatus = await status();
  assert.equal(initialStatus.configRevision, firstConfigRevision,
    "measurement writes must use the active catalog configuration revision");
  const outOfRangeScope = scope("sessions", "UTC", { propertyId: "out-of-range" });
  await expectCode(() => run({
    action: "replace-report", operationId: "f3-out-of-range-daily-row", expectedConfigRevision: firstConfigRevision,
    expectedReportRevision: null,
    report: report(outOfRangeScope, [dailySessions("2026-01-03", 99)], {
      sliceKey: "out-of-range", start: "2026-01-01", end: "2026-01-02",
      coverage: [{ start: "2026-01-01", end: "2026-01-02", status: "complete" }],
    }),
  }), /invalid|interval|row/iu, "daily row outside its replacement interval");
  await expectCode(() => getReport(outOfRangeScope, "out-of-range"), /not|missing|report/iu,
    "out-of-range daily row must not create a report");
  const invalidUnitScope = scope("observation", "UTC", { source: "owner", metric: "talk-attendance" }, "owner");
  await expectCode(() => run({
    action: "replace-report", operationId: "f3-invalid-public-unit", expectedConfigRevision: firstConfigRevision,
    expectedReportRevision: null,
    report: report(invalidUnitScope, [], {
      sliceKey: "invalid-unit", start: "2026-01-01", end: "2026-01-02", observedAt: "2026-01-02T12:00:00.000Z",
      observations: [{ metric: "talk-attendance", value: 7, unit: "USD", observedAt: "2026-01-02T12:00:00.000Z", provenance: { source: "fixture" }, coverage: "complete" }],
    }),
  }), /invalid|unit/iu, "public metric with an incompatible unit");
  await expectCode(() => getReport(invalidUnitScope, "invalid-unit"), /not|missing|report/iu,
    "incompatible public unit must not create a report");
  const directoryScope = scope("directory-views", "UTC", { propertyId: "directory" });
  await expectCode(() => run({
    action: "replace-report", operationId: "f3-invalid-directory-unit", expectedConfigRevision: firstConfigRevision,
    expectedReportRevision: null,
    report: report(directoryScope, [], {
      sliceKey: "invalid-unit", observations: [{ metric: "directory-views", value: 7, unit: "USD",
        observedAt: "2026-01-02T12:00:00.000Z", provenance: { source: "fixture" }, coverage: "complete" }],
    }),
  }), /invalid|unit/iu, "directory views cannot take a monetary value");
  await expectCode(() => getReport(directoryScope, "invalid-unit"), /not|missing|report/iu);
  const catalogBaseline = await runCatalogCommand({ action: "status" });
  assert.equal(initialStatus.dataRevision, catalogBaseline.dataRevision,
    "measurement status must share the catalog data revision invalidation signal");

  const sessionsScope = scope("sessions", "UTC", {
    propertyId: "343213463",
    hostname: "simpleaws.dev",
  });
  const firstSessions = await run({
    action: "replace-report",
    operationId: "f3-sessions-first",
    expectedConfigRevision: firstConfigRevision,
    expectedReportRevision: null,
    report: report(sessionsScope, [
      dailySessions("2026-01-01", 3),
      dailySessions("2026-01-02", 4),
      dailySessions("2026-01-03", 5),
    ]),
  });
  receipt(firstSessions, "f3-sessions-first");
  assert.equal(firstSessions.report.revision, 1);
  const firstSessionsWitness = reportWitness(await getReport(sessionsScope), "first sessions report");
  assert.deepEqual(Object.fromEntries(rowsByDay(firstSessionsWitness)), {
    "2026-01-01": 3, "2026-01-02": 4, "2026-01-03": 5,
  });

  const beforeInvalidPatch = await status();
  const invalidPatch = {
    action: "replace-report", operationId: "f3-sessions-invalid-subinterval", expectedConfigRevision: firstConfigRevision,
    expectedReportRevision: firstSessions.report.revision,
    report: report(sessionsScope, [dailySessions("2026-01-01", 99), dailySessions("2026-01-02", 40)], {
      start: "2026-01-02", end: "2026-01-03",
      coverage: [{ start: "2026-01-02", end: "2026-01-03", status: "complete" }],
    }),
  };
  await expectCode(() => run(invalidPatch), /invalid|interval|row/iu, "a patch cannot overwrite an earlier day");
  assert.equal((await status()).dataRevision, beforeInvalidPatch.dataRevision);
  assert.deepEqual(reportWitness(await getReport(sessionsScope), "sessions after rejected patch"), firstSessionsWitness);

  await expectCode(() => run({
    ...invalidPatch, operationId: "f3-sessions-overlapping-coverage",
    report: report(sessionsScope, [dailySessions("2026-01-02", 40)], {
      coverage: [
        { start: "2026-01-02", end: "2026-01-03", status: "partial" },
        { start: "2026-01-01", end: "2026-01-04", status: "complete" },
      ],
    }),
  }), /invalid_coverage/u, "overlapping coverage must preserve the original report");
  assert.equal((await status()).dataRevision, beforeInvalidPatch.dataRevision);
  assert.deepEqual(reportWitness(await getReport(sessionsScope), "sessions after rejected coverage"), firstSessionsWitness);

  const patchedSessions = await run({
    action: "replace-report",
    operationId: "f3-sessions-subinterval",
    expectedConfigRevision: firstConfigRevision,
    expectedReportRevision: firstSessions.report.revision,
    report: report(sessionsScope, [dailySessions("2026-01-02", 40)], {
      start: "2026-01-02",
      end: "2026-01-03",
      coverage: [{ start: "2026-01-02", end: "2026-01-03", status: "complete" }],
    }),
  });
  receipt(patchedSessions, "f3-sessions-subinterval");
  assert.equal(patchedSessions.report.revision, 2,
    "replacing a subinterval must advance the report revision once");
  const patchedSessionsWitness = reportWitness(await getReport(sessionsScope), "patched sessions report");
  assert.deepEqual(Object.fromEntries(rowsByDay(patchedSessionsWitness)), {
    "2026-01-01": 3, "2026-01-02": 40, "2026-01-03": 5,
  }, "rows outside the corrected subinterval must survive");

  const articleScopeAlias = scope("article-views", "US/Eastern", {}, "owner");
  const firstArticle = await run({
    action: "replace-report",
    operationId: "f3-article-first",
    expectedConfigRevision: firstConfigRevision,
    expectedReportRevision: null,
    report: report(articleScopeAlias, [
      observationRow(publication.id, 42),
      observationRow(unselectedPublication.id, 7),
    ]),
  });
  receipt(firstArticle, "f3-article-first");
  const firstArticleWitness = reportWitness(await getReport(articleScopeAlias), "first article report");
  assert.equal(firstArticleWitness.report.scope.originalTimeZone, "US/Eastern",
    "the imported zone spelling survives normalization");
  assert.equal(firstArticleWitness.observations.length, 2);
  const observationId = firstArticleWitness.observations.find(({ publicationId }) => publicationId === publication.id).id;
  const unselectedObservationId = firstArticleWitness.observations
    .find(({ publicationId }) => publicationId === unselectedPublication.id).id;
  assert.ok(observationId, "replace-report must return a stable observation identity");
  assert.ok(unselectedObservationId, "unselected observations must remain addressable");

  const selectionBefore = (await status()).dataRevision;
  const selected = await run({
    action: "select",
    operationId: "f3-select-article",
    expectedConfigRevision: firstConfigRevision,
    expectedDataRevision: selectionBefore,
    selections: [{ observationId, purpose: "public-reach" }],
  });
  receipt(selected, "f3-select-article");
  const selectedObservation = await getObservation(observationId);
  assert.equal(selectedObservation.observation.value, 42);
  assert.equal(selectedObservation.observation.originalValue, 42);
  assert.deepEqual(selectionPurposes(selectedObservation), ["public-reach"]);
  await expectCode(() => run({
    action: "select",
    operationId: "f3-select-stale",
    expectedConfigRevision: firstConfigRevision,
    expectedDataRevision: selectionBefore,
    selections: [{ observationId, purpose: "public-reach" }],
  }), /conflict|revision|stale|concurrent/iu, "stale selection revision");

  const corrected = await run({
    action: "correct",
    operationId: "f3-correct-article",
    expectedConfigRevision: firstConfigRevision,
    observationId,
    expectedRevision: selectedObservation.observation.revision,
    value: 39,
    provenance: { source: "owner", reference: "f3-correction" },
  });
  receipt(corrected, "f3-correct-article");
  const correctedObservation = await getObservation(observationId);
  assert.equal(correctedObservation.observation.originalValue, 42);
  assert.equal(correctedObservation.observation.value, 39);
  assert.deepEqual(selectionPurposes(correctedObservation), ["public-reach"],
    "correcting a selected observation must not withdraw its selection");

  const cleared = await run({
    action: "correct",
    operationId: "f3-clear-article",
    expectedConfigRevision: firstConfigRevision,
    observationId,
    expectedRevision: correctedObservation.observation.revision,
    clear: true,
  });
  receipt(cleared, "f3-clear-article");
  const clearedObservation = await getObservation(observationId);
  assert.equal(clearedObservation.observation.originalValue, 42);
  assert.equal(clearedObservation.observation.value, 42,
    "clearing a correction must restore the provider value");
  assert.deepEqual(selectionPurposes(clearedObservation), ["public-reach"]);

  await run({
    action: "correct",
    operationId: "f3-correct-before-reacquisition",
    expectedConfigRevision: firstConfigRevision,
    observationId,
    expectedRevision: clearedObservation.observation.revision,
    value: 38,
    provenance: { source: "owner", reference: "f3-correction-still-active" },
  });
  const articleScopeCanonical = scope("article-views", "America/New_York", {}, "owner");
  const replacedArticle = await run({
    action: "replace-report",
    operationId: "f3-article-canonical-alias",
    expectedConfigRevision: firstConfigRevision,
    expectedReportRevision: firstArticle.report.revision,
    report: report(articleScopeCanonical, [
      observationRow(publication.id, 43),
      observationRow(unselectedPublication.id, 8),
    ]),
  });
  receipt(replacedArticle, "f3-article-canonical-alias");
  assert.equal(replacedArticle.report.revision, firstArticle.report.revision + 1,
    "equivalent IANA zones must address one report rather than create a second scope");
  const canonicalArticleWitness = reportWitness(await getReport(articleScopeCanonical), "canonical article report");
  assert.equal(canonicalArticleWitness.report.scope.timeZone, "America/New_York");
  assert.equal(canonicalArticleWitness.observations.find(({ publicationId }) => publicationId === publication.id).id,
    observationId, "a report replacement must retain observation identity");
  assert.equal(canonicalArticleWitness.observations.find(({ publicationId }) => publicationId === unselectedPublication.id).id,
    unselectedObservationId, "an unselected observation must retain identity and remain stored");
  const replacedObservation = await getObservation(observationId);
  assert.equal(replacedObservation.observation.originalValue, 43);
  assert.equal(replacedObservation.observation.value, 38,
    "reacquisition keeps the active correction while updating the source value");
  assert.deepEqual(selectionPurposes(replacedObservation), ["public-reach"],
    "report replacement must preserve selected evidence");
  await run({
    action: "correct",
    operationId: "f3-clear-after-reacquisition",
    expectedConfigRevision: firstConfigRevision,
    observationId,
    expectedRevision: replacedObservation.observation.revision,
    clear: true,
  });
  assert.equal((await getObservation(observationId)).observation.value, 43,
    "withdrawing a correction reveals the latest origin");

  const independentScope = scope("inbound", "UTC", {
    propertyId: "343213463",
    hostname: "simpleaws.dev",
  });
  const independentReport = await run({
    action: "replace-report",
    operationId: "f3-independent-report",
    expectedConfigRevision: firstConfigRevision,
    expectedReportRevision: null,
    report: report(independentScope, [dailyArrival(0, 9)]),
  });
  receipt(independentReport, "f3-independent-report");

  const staleExpectedRevision = (await getReport(sessionsScope)).report.revision;
  const concurrent = [
    [measurementDataApi, "f3-sessions-concurrent-a", 50],
    [independentMeasurementDataApi, "f3-sessions-concurrent-b", 60],
  ].map(async ([dataApi, operationId, value]) => Promise.resolve().then(() => run({
    action: "replace-report",
    operationId,
    expectedConfigRevision: firstConfigRevision,
    expectedReportRevision: staleExpectedRevision,
    report: report(sessionsScope, [dailySessions("2026-01-03", value)], {
      start: "2026-01-03",
      end: "2026-01-04",
      coverage: [{ start: "2026-01-03", end: "2026-01-04", status: "complete" }],
    }),
  }, dataApi)).catch((error) => error));
  const concurrentResults = await Promise.all(concurrent);
  const concurrentFailures = concurrentResults.filter((value) => resultError(value)?.code);
  assert.equal(concurrentFailures.length, 1,
    "two independent writes from one report revision must have exactly one winner");
  assert.match(resultError(concurrentFailures[0]).code, /conflict|revision|stale|concurrent/iu);
  const concurrentWinner = concurrentResults.find((value) => !resultError(value)?.code);
  assert.ok(concurrentWinner?.report, "one concurrent report replacement must commit");
  assert.deepEqual((await getReport(independentScope)).rows, [dailyArrival(0, 9)],
    "an independent report must not be changed by another report replacement");
  const afterConcurrent = reportWitness(await getReport(sessionsScope), "concurrent sessions report");
  assert.ok([50, 60].includes(rowsByDay(afterConcurrent).get("2026-01-03")));
  assert.equal(afterConcurrent.report.revision, staleExpectedRevision + 1);

  const uncertainSlice = "2026-02";
  const uncertainCommand = {
    action: "replace-report",
    operationId: "f3-uncertain-commit",
    expectedConfigRevision: firstConfigRevision,
    expectedReportRevision: null,
    report: report(sessionsScope, [dailySessions("2026-02-01", 13)], {
      sliceKey: uncertainSlice,
      start: "2026-02-01",
      end: "2026-02-02",
      observedAt: "2026-02-02T15:00:00.000Z",
      coverage: [{ start: "2026-02-01", end: "2026-02-02", status: "complete" }],
    }),
  };
  const beforeUncertain = await status();
  const uncertain = await makeCommitResponseLostApi(catalogDataApi);
  const uncertainResult = await run(uncertainCommand, uncertain.call).catch((error) => error);
  assert.ok(uncertain.wasLost(), "the test must lose a real commit response after SQL commit");
  const afterUncertain = await status();
  assert.equal(afterUncertain.dataRevision, beforeUncertain.dataRevision + 1,
    "the commit persists exactly one shared revision despite the lost response");
  const freshMeasurements = await import(`${moduleUrl.href}?replay=${Date.now()}`);
  const freshDataApi = await createCatalogDataApi(process.env);
  const replay = await freshMeasurements.runAudienceMeasurements(uncertainCommand, {
    dataApi: freshDataApi,
    now,
  });
  const replayReceipt = receipt(replay, uncertainCommand.operationId);
  if (resultError(uncertainResult)?.code) assert.match(resultError(uncertainResult).code, /transport|uncertain|timeout|network/iu);
  else receipt(uncertainResult, uncertainCommand.operationId);
  assert.deepEqual(replayReceipt, uncertainResult?.receipt ?? replayReceipt,
    "replay must recover the receipt of the committed operation");
  const replayAgain = await freshMeasurements.runAudienceMeasurements(uncertainCommand, {
    dataApi: freshDataApi,
    now,
  });
  assert.deepEqual(receipt(replayAgain, uncertainCommand.operationId), replayReceipt);
  assert.equal((await status()).dataRevision, afterUncertain.dataRevision,
    "replaying the same committed operation must not bump data revision twice");
  assert.equal((await getReport(sessionsScope, uncertainSlice)).report.revision, 1);
  const changedUncertain = structuredClone(uncertainCommand);
  changedUncertain.report.rows[0].sessions = 14;
  await expectCode(
    () => freshMeasurements.runAudienceMeasurements(changedUncertain, { dataApi: freshDataApi, now }),
    /operation|id|content|payload|replay|idempot/iu,
    "same operation ID with different content",
  );
  assert.equal((await status()).dataRevision, afterUncertain.dataRevision);

  const importScope = independentScope;
  const seedRows = Array.from({ length: 3470 }, (_, index) => dailyArrival(index, index + 2));
  const seeded = await run({
    action: "replace-report",
    operationId: "f3-seed-large-report",
    expectedConfigRevision: firstConfigRevision,
    expectedReportRevision: independentReport.report.revision,
    report: report(importScope, seedRows),
  });
  const previousLarge = reportWitness(await getReport(importScope), "original large report");
  assert.equal(previousLarge.rows.length, 3470);
  assert.deepEqual(arrivalsByPath(previousLarge.rows), arrivalsByPath(seedRows));
  const independentSessions = await getReport(sessionsScope);
  const importObservationId = "f3-import-observation";
  const importObservationSlice = "2026-02";
  const importedRows = seedRows.map((row) => ({ ...row, sessions: row.sessions + 3000 }));
  const importCommand = {
    action: "import",
    operationId: "f3-import-atomic",
    expectedConfigRevision: firstConfigRevision,
    reports: [
      { ...report(importScope, importedRows), expectedReportRevision: seeded.report.revision },
      report(articleScopeCanonical, [], {
        sliceKey: importObservationSlice,
        start: "2026-02-04",
        end: "2026-02-07",
        observedAt: "2026-02-07T12:00:00.000Z",
        coverage: [{ start: "2026-02-04", end: "2026-02-07", status: "complete" }],
        expectedReportRevision: null,
      }),
    ],
    observations: [{
      ...observationRow(publication.id, 17, {
        id: importObservationId, periodStart: "2026-02-04", periodEnd: "2026-02-07",
        asOf: "2026-02-07T12:00:00.000Z", observedAt: "2026-02-07T12:00:00.000Z"
      }),
      report: { scope: articleScopeCanonical, sliceKey: importObservationSlice },
    }],
    publicationPaths: [{
      surfaceId: "simple-aws", path: "/phase3/imported-history", publicationId: publication.id,
      validStart: "2026-01-01", validEnd: "2026-02-01",
    }],
    selections: [
      { observationId, purpose: "public-reach" },
      { observationId: importObservationId, purpose: "public-reach" },
    ],
  };
  const beforeFailedImport = await status();
  const failedImport = makeRollbackAtCommitApi(catalogDataApi, {
    assertPending: async () => {
      assert.deepEqual(await getReport(importScope), previousLarge,
        "an independent reader still sees the complete previous report while replacement is uncommitted");
      await expectCode(() => getObservation(importObservationId), /not|missing|observation/iu,
        "uncommitted imported observation");
    },
  });
  await expectCode(() => run(importCommand, failedImport.call), /rollback|forced|transaction|commit/iu,
    "atomic import rollback");
  assert.ok(failedImport.wasInterrupted(), "the failure must occur at the actual commit boundary");
  assert.equal((await status()).dataRevision, beforeFailedImport.dataRevision,
    "a failed import must not advance data revision");
  assert.deepEqual(await getReport(importScope), previousLarge,
    "rollback restores all prior rows, header, revision and coverage");
  await expectCode(() => getObservation(importObservationId), /not|missing|observation/iu,
    "rolled-back imported observation");

  const evidence = { batchCalls: 0, batchRequestBytes: 0, largestBatchRequestBytes: 0 };
  const measuredApi = async (operation, params) => {
    if (operation === "BatchExecuteStatement") {
      const bytes = Buffer.byteLength(JSON.stringify(params));
      evidence.batchCalls++;
      evidence.batchRequestBytes += bytes;
      evidence.largestBatchRequestBytes = Math.max(evidence.largestBatchRequestBytes, bytes);
    }
    return catalogDataApi(operation, params);
  };
  const startedAt = performance.now();
  const imported = await run(importCommand, measuredApi);
  evidence.replacementMilliseconds = Math.round(performance.now() - startedAt);
  receipt(imported, importCommand.operationId);
  const importedWitness = reportWitness(await getReport(importScope), "imported report");
  assert.equal(importedWitness.rows.length, 3470,
    "the atomic import must support the approved 3,470-row report replacement scale");
  assert.deepEqual(arrivalsByPath(importedWitness.rows), arrivalsByPath(importedRows));
  const importedObservation = await getObservation(importObservationId);
  assert.equal(importedObservation.observation.value, 17);
  assert.equal(importedObservation.observation.originalValue, 17);
  assert.deepEqual(selectionPurposes(importedObservation), ["public-reach"]);
  const pathTransaction = (await measurementDataApi("BeginTransaction", {})).transactionId;
  const pathRows = (await measurementDataApi("ExecuteStatement", {
    transactionId: pathTransaction,
    sql: `SELECT surface_id, path, valid_start, valid_end, publication_id FROM audience_catalog.publication_path WHERE surface_id = :surface_id AND path = :path`,
    parameters: [
      { name: "surface_id", value: { stringValue: "simple-aws" } },
      { name: "path", value: { stringValue: "/phase3/imported-history" } },
    ],
  })).records ?? [];
  await measurementDataApi("RollbackTransaction", { transactionId: pathTransaction });
  assert.equal(pathRows.length, 1, "import writes the publication path atomically with its reports");
  assert.equal(pathRows[0][4].stringValue, publication.id);
  const retired = await run({
    action: "retire",
    operationId: "f3-retire-imported-observation",
    expectedConfigRevision: firstConfigRevision,
    observationId: importObservationId,
    expectedRevision: importedObservation.observation.revision,
  });
  receipt(retired, "f3-retire-imported-observation");
  assert.equal(retired.observation.retired, true, "retire must set retired_at rather than clearing a correction");
  assert.equal((await getObservation(importObservationId)).observation.retired, true);
  assert.deepEqual(selectionPurposes(await getObservation(importObservationId)), ["public-reach"],
    "retirement must retain the historical selection for applicability reevaluation");
  assert.deepEqual(await getReport(sessionsScope), independentSessions,
    "the large import must not alter an independent report family");
  const rowsHash = (rows) => createHash("sha256").update(JSON.stringify(rows.map(({ path, sessions }) =>
    [path, sessions]).sort(([left], [right]) => left.localeCompare(right)))).digest("hex");
  console.log(JSON.stringify({ operation: "replace-3470-arrivals", ...evidence, rows: importedWitness.rows.length,
    originalRowsSha256: rowsHash(previousLarge.rows), newRowsSha256: rowsHash(importedWitness.rows), rollbackVerified: true }));

  const concurrentPayload = report(articleScopeCanonical, [
    observationRow(publication.id, 45),
    observationRow(unselectedPublication.id, 8),
  ]);
  const acquireArticle = (operationId) => ({
    action: "acquire",
    operationId,
    expectedConfigRevision: firstConfigRevision,
    scope: articleScopeCanonical,
    sliceKey: concurrentPayload.sliceKey,
  });
  const unselectedBeforeRace = await getObservation(unselectedObservationId);
  const pendingRefresh = heldAcquisition(measurements.runAudienceMeasurements,
    acquireArticle("f3-article-refresh-race"), measurementDataApi, now, concurrentPayload);
  await pendingRefresh.arrived;
  const correction = { source: "owner", reference: "correction-during-download" };
  try {
    const observed = await getObservation(observationId);
    await run({
      action: "correct",
      operationId: "f3-correct-during-download",
      expectedConfigRevision: firstConfigRevision,
      observationId,
      expectedRevision: observed.observation.revision,
      value: 37,
      provenance: correction,
    }, independentMeasurementDataApi);
  } finally {
    pendingRefresh.release();
  }
  const refreshResult = await pendingRefresh.outcome;
  if (resultError(refreshResult)?.code) {
    assert.match(resultError(refreshResult).code, /conflict|revision|stale|concurrent/iu);
    const retained = (await getObservation(observationId)).observation;
    assert.equal(retained.originalValue, 43);
    assert.equal(retained.value, 37);
    let providerCalls = 0;
    const reapplied = await measurements.runAudienceMeasurements(acquireArticle("f3-article-refresh-refetched"), {
      dataApi: measurementDataApi,
      now,
      acquireReport: async () => {
        providerCalls += 1;
        return concurrentPayload;
      },
    });
    receipt(reapplied, "f3-article-refresh-refetched");
    assert.equal(providerCalls, 1, "a stale download must be reacquired to apply it");
  } else receipt(refreshResult, "f3-article-refresh-race");
  const afterRefreshRace = await getObservation(observationId);
  assert.equal(afterRefreshRace.observation.originalValue, 45);
  assert.equal(afterRefreshRace.observation.value, 37);
  assert.deepEqual(afterRefreshRace.observation.correction?.provenance, correction);
  assert.deepEqual(selectionPurposes(afterRefreshRace), ["public-reach"]);
  const unselectedAfterRace = await getObservation(unselectedObservationId);
  assert.equal(unselectedAfterRace.observation.id, unselectedBeforeRace.observation.id);
  assert.equal(unselectedAfterRace.observation.value, unselectedBeforeRace.observation.value);
  assert.deepEqual(unselectedAfterRace.selections, unselectedBeforeRace.selections);

  const stalePayload = report(sessionsScope, [dailySessions("2026-01-01", 999)]);
  const pendingConfig = heldAcquisition(measurements.runAudienceMeasurements, {
    action: "acquire",
    operationId: "f3-stale-provider-result",
    expectedConfigRevision: firstConfigRevision,
    scope: sessionsScope,
    sliceKey: stalePayload.sliceKey,
  }, measurementDataApi, now, stalePayload);
  await pendingConfig.arrived;
  const nextConfigRevision = "e".repeat(40);
  try {
    await runCatalogCommand({
      action: "config",
      operationId: "f3-new-config-during-acquisition",
      expectedConfigRevision: firstConfigRevision,
      artifact: { ...catalogArtifact, revision: nextConfigRevision, previousRevision: firstConfigRevision },
    }, independentDataApi);
  } finally {
    pendingConfig.release();
  }
  await expectCode(() => pendingConfig.outcome, /config|revision|stale|concurrent/iu,
    "the acquisition started under the superseded configuration");
  assert.equal((await status()).configRevision, nextConfigRevision);
  assert.deepEqual(await getReport(sessionsScope), independentSessions,
    "an already downloaded report cannot overwrite earlier evidence under a different config revision");

  const failureBefore = await getReport(sessionsScope);
  const successfulScope = { ...sessionsScope, surfaceId: "f3-other-source" };
  const batchRequest = {
    action: "acquire-batch", expectedConfigRevision: nextConfigRevision,
    reports: [
      { scope: sessionsScope, sliceKey: "2026-01", operationId: "f3-batch-page-failed" },
      { scope: successfulScope, sliceKey: "2026-01", operationId: "f3-batch-sibling-succeeded" },
    ],
  };
  let attempted = 0;
  const batchContext = { dataApi: measurementDataApi, now,
    async acquireReport(acquiredScope, sliceKey) {
      attempted++;
      const firstPage = [dailySessions("2026-01-01", 505)];
      if (acquiredScope.surfaceId === sessionsScope.surfaceId) {
        await Promise.resolve(firstPage);
        throw Object.assign(new Error("provider next page failed"), { code: "PROVIDER_NEXT_PAGE_FAILED" });
      }
      return report(acquiredScope, firstPage, { sliceKey });
    } };
  const batch = await measurements.runAudienceMeasurements(batchRequest, batchContext);
  assert.deepEqual(batch.outcomes.map((entry) => entry.status), ["failed", "succeeded"]);
  assert.equal(batch.outcomes[0].error.code, "PROVIDER_NEXT_PAGE_FAILED");
  const failureAfter = await getReport(sessionsScope);
  assert.deepEqual(failureAfter.rows, failureBefore.rows);
  assert.equal(failureAfter.report.observedAt, failureBefore.report.observedAt);
  assert.equal(failureAfter.report.revision, failureBefore.report.revision);
  assert.equal(failureAfter.lastAttempt.code, "PROVIDER_NEXT_PAGE_FAILED");
  assert.equal(failureAfter.lastSuccess, null);
  assert.deepEqual((await getReport(successfulScope)).rows, [dailySessions("2026-01-01", 505)]);
  assert.ok((await status()).reportAttempts.some((attempt) => attempt.lastAttempt?.status === "failed" &&
    attempt.lastAttempt.code === "PROVIDER_NEXT_PAGE_FAILED" && attempt.lastAttempt.at));
  const replayedBatch = await measurements.runAudienceMeasurements(batchRequest, batchContext);
  assert.deepEqual(replayedBatch.outcomes.map((entry) => entry.status), ["failed", "succeeded"]);
  assert.equal(attempted, 2, "recovery reads both receipts without downloading either report again");
  await measurements.runAudienceMeasurements({ ...batchRequest.reports[0], action: "acquire",
    expectedConfigRevision: nextConfigRevision, operationId: "f3-batch-page-recovered" }, {
    ...batchContext, acquireReport: async () => report(sessionsScope, [dailySessions("2026-01-01", 12)])
  });
  const recovered = await getReport(sessionsScope);
  assert.equal(recovered.report.revision, failureBefore.report.revision + 1);
  assert.deepEqual(recovered.rows, [dailySessions("2026-01-01", 12)]);

  t.diagnostic(`phase 3 measurement acceptance started at ${nowValue}; database: ${database}`);
});
