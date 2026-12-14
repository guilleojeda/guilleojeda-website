import test from "node:test";
import assert from "node:assert/strict";
import { createCatalogDataApi, runCatalog } from "../../scripts/audience-catalog.mjs";
import { runCatalogStore } from "../../infra/audience-catalog-store.mjs";
import { runAudienceMeasurements } from "../../scripts/audience-measurements.mjs";
import { buildMeasurementImportPlan, normalizeMeasurementCut } from "../../scripts/build-audience-measurement-cut.mjs";

const enabled = process.env.RUN_AUDIENCE_CATALOG_ACCEPTANCE === "1";

test("recycled route identity keeps URL-only writes out and reconciles successor discovery", { skip: enabled ? false : "Set RUN_AUDIENCE_CATALOG_ACCEPTANCE=1 for the disposable PostgreSQL acceptance" }, async () => {
  const api = await createCatalogDataApi();
  assert.match(process.env.AUDIENCE_CATALOG_DATABASE ?? "", /^audience_catalog_test_[a-z0-9_]+$/u, "acceptance must use a disposable guarded database");
  const run = (command) => runCatalog(command, { dataApi: api });
  const source = "builder-center";
  await run({ action: "migrate" });
  await run({ action: "config", operationId: "identity-transition-config", expectedConfigRevision: null,
    artifact: { revision: "c".repeat(40), previousRevision: null,
      sources: [{ id: source, acquisition: "automatic", selector: { authorId: "identity-transition" } }],
      references: { talks: [], deliveries: [], recordings: [], books: [], courses: [], activities: [], assumptions: [], effort: [] } } });
  const url = "https://builder.aws.com/content/identity-transition";
  const a = { id: "identity-a", sourceId: source, providerId: "identity-provider-a", title: "A", language: "en", publishedAt: "2026-01-01", url };
  const b = { id: "identity-b", sourceId: source, providerId: "identity-provider-b", title: "B", language: "en", publishedAt: "2026-02-01", url };
  const claim = (publicationId, validStart, validEnd) => ({ surfaceId: source, path: "/content/identity-transition", publicationId,
    validStart, validEnd, provenance: { type: "deployment-manifest", reference: "identity-transition" } });
  await run({ action: "import", operationId: "identity-a", publications: [a], publicationPaths: [claim(a.id, "2026-01-01", "2026-02-01"),
    { ...claim(a.id, null, null), provenance: { source: "discovery", observedAt: "2026-01-01T12:00:00Z" } }] });
  await run({ action: "import", operationId: "identity-b", publications: [b], publicationPaths: [claim(b.id, "2026-02-01", "2026-03-01")] });
  const archivedA = (await run({ action: "get", id: a.id })).publication;
  assert.equal(archivedA.publicationPaths.some((row) => row.validStart === null && row.validEnd === null), false, "proven transfer archives the old pending association");
  assert.equal(archivedA.publicationPathHistory.filter((row) => row.publicationId === a.id).length, 1);
  const measurement = (command) => runAudienceMeasurements(command, { dataApi: api });
  await measurement({ action: "migrate" });
  const report = { scope: { surfaceId: source, provider: "ga4", kind: "traffic", definitionVersion: 1, timeZone: "UTC", selector: { propertyId: "identity-transition", hostname: "builder.aws.com" } }, sliceKey: "2026-02", start: "2026-02-01", end: "2026-03-01", observedAt: "2026-03-02T12:00:00Z", status: "complete", rows: [] };
  const firstExport = await run({ action: "list" });
  const firstCut = normalizeMeasurementCut({ catalog: firstExport, history: {}, ownerInputs: { observations: [], publicSelection: null, effort: [] }, protectedInput: {} });
  const firstRoutePaths = firstCut.publicationPaths.filter((row) => row.path === "/content/identity-transition");
  assert.deepEqual(firstRoutePaths.map(({ publicationId, validStart, validEnd }) => ({ publicationId, validStart, validEnd })), [
    { publicationId: a.id, validStart: "2026-01-01", validEnd: "2026-02-01" },
    { publicationId: b.id, validStart: "2026-02-01", validEnd: "2026-03-01" }
  ], "list to cut preserves both dated owners instead of flattening them into unknown pending");
  const firstPlan = buildMeasurementImportPlan(firstCut);
  assert.deepEqual(firstPlan.publicationPaths.filter((row) => row.path === "/content/identity-transition"), firstRoutePaths);
  await measurement({ action: "import", operationId: "identity-full-cut-replay", reports: [report], publicationPaths: firstPlan.publicationPaths, observations: [], selections: [] });
  const firstReadback = (await run({ action: "list" })).publications.flatMap((row) => row.publicationPaths ?? []).filter((row) => row.path === "/content/identity-transition");
  assert.deepEqual(firstReadback.map(({ publicationId, validStart, validEnd }) => ({ publicationId, validStart, validEnd })), firstRoutePaths.map(({ publicationId, validStart, validEnd }) => ({ publicationId, validStart, validEnd })));
  const before = (await run({ action: "get", id: b.id })).publication;
  await assert.rejects(() => run({ action: "import", operationId: "identity-url-only", publications: [{ sourceId: source, title: "URL-only", language: "en", publishedAt: "2026-01-01", url }] }), { code: "identity_required" });
  const after = (await run({ action: "get", id: b.id })).publication;
  assert.deepEqual({ id: after.id, title: after.title, publishedAt: after.publishedAt }, { id: before.id, title: before.title, publishedAt: before.publishedAt });
  await assert.rejects(() => run({ action: "import", operationId: "identity-id-provider-mismatch", publications: [{ ...b, providerId: a.providerId, title: "Contradictory stable identity" }] }), { code: "identity_collision" });
  const discovery = await runCatalogStore({ action: "discover", operationId: "identity-discovery", sourceId: source }, {
    dataApi: api, acquire: async () => ({ publications: [b], pages: 1 }), now: () => new Date("2026-03-01T12:00:00Z") });
  assert.equal(discovery.receipt.operationId, "identity-discovery");
  const successor = (await run({ action: "get", id: b.id })).publication;
  const predecessor = (await run({ action: "get", id: a.id })).publication;
  assert.equal(successor.publicationPaths.find((row) => row.validStart === null && row.validEnd === null)?.publicationId, b.id);
  assert.equal(predecessor.publicationPathHistory.filter((row) => row.publicationId === a.id).length, 1);
  await runCatalogStore({ action: "discover", operationId: "identity-discovery-full-feed", sourceId: source }, {
    dataApi: api, acquire: async () => ({ publications: [a, b], pages: 1 }), now: () => new Date("2026-03-01T13:00:00Z") });
  assert.equal((await run({ action: "get", sourceId: source, url })).publication.id, b.id, "a source listing both stable IDs preserves the proven current owner");
  assert.equal((await run({ action: "get", id: a.id })).publication.publicationPaths.some((row) => row.validStart === null && row.validEnd === null), false);
  const completeExport = await run({ action: "list" });
  const completeCut = normalizeMeasurementCut({ catalog: completeExport, history: {}, ownerInputs: { observations: [], publicSelection: null, effort: [] }, protectedInput: {} });
  const completeRoutePaths = completeCut.publicationPaths.filter((row) => row.path === "/content/identity-transition");
  assert.deepEqual(completeRoutePaths.map(({ publicationId, validStart, validEnd }) => ({ publicationId, validStart, validEnd })), [
    { publicationId: a.id, validStart: "2026-01-01", validEnd: "2026-02-01" },
    { publicationId: b.id, validStart: "2026-02-01", validEnd: "2026-03-01" },
    { publicationId: b.id, validStart: null, validEnd: null }
  ]);
  await measurement({ action: "import", operationId: "identity-complete-cut-replay", reports: [report], publicationPaths: buildMeasurementImportPlan(completeCut).publicationPaths, observations: [], selections: [] });
  assert.equal((await run({ action: "get", sourceId: source, path: "/content/identity-transition" })).publication.id, b.id);
  await run({ action: "import", operationId: "identity-a-history", publications: [{ ...a, title: "Historical A" }] });
  assert.equal((await run({ action: "get", id: a.id })).publication.title, "Historical A");
  assert.equal((await run({ action: "get", sourceId: source, url })).publication.id, b.id);
  const c = { id: "identity-c", sourceId: source, providerId: "identity-provider-c", title: "C", language: "en", publishedAt: "2026-03-01", url };
  await run({ action: "import", operationId: "identity-c", publications: [c], publicationPaths: [claim(c.id, "2026-03-01", "2026-04-01")] });
  assert.equal((await run({ action: "get", sourceId: source, url })).publication.id, c.id, "a third explicit dated succession creates C instead of merging it");
  assert.deepEqual((await run({ action: "get", id: c.id })).publication.providerKeys, [c.providerId]);
  const d = { id: "identity-d", sourceId: source, title: "D manual identity", language: "en", publishedAt: "2026-04-01", url };
  await run({ action: "import", operationId: "identity-d", publications: [d], publicationPaths: [claim(d.id, "2026-04-01", "2026-05-01")] });
  assert.equal((await run({ action: "get", sourceId: source, url })).publication.id, d.id, "an explicit ID is sufficient for a dated manual succession");
  assert.deepEqual((await run({ action: "get", id: d.id })).publication.providerKeys, [], "manual ID-only identity does not invent a provider key");
  await run({ action: "import", operationId: "identity-c-historical-reimport", publications: [{ ...c, title: "Historical C reimport" }],
    publicationPaths: [claim(c.id, "2026-03-01", "2026-04-01")] });
  assert.equal((await run({ action: "get", sourceId: source, url })).publication.id, d.id, "reimporting C history cannot reclaim current D lookup");
  await run({ action: "import", operationId: "identity-a-historical-path", publications: [{ ...a, title: "Historical A with old path" }],
    publicationPaths: [claim(a.id, "2026-01-01", "2026-02-01")] });
  assert.equal((await run({ action: "get", id: a.id })).publication.title, "Historical A with old path");
  assert.equal((await run({ action: "get", sourceId: source, url })).publication.id, d.id, "historical A path refresh cannot reclaim D lookup");
  const predecessorX = { id: "identity-predecessor-x", sourceId: source, providerId: "identity-provider-x", title: "Older X", language: "en", publishedAt: "2025-12-01", url };
  await run({ action: "import", operationId: "identity-predecessor-x", publications: [predecessorX], publicationPaths: [claim(predecessorX.id, "2025-12-01", "2026-01-01")] });
  assert.equal((await run({ action: "get", sourceId: source, url })).publication.id, d.id, "new historical predecessor keeps the current lookup");
  assert.equal((await run({ action: "get", id: predecessorX.id })).publication.title, predecessorX.title);
  const e = { sourceId: source, providerId: "identity-provider-e", title: "E provider-only", language: "en", publishedAt: "2026-05-01", url };
  await run({ action: "import", operationId: "identity-e", publications: [e], publicationPaths: [claim(e.providerId, "2026-05-01", "2026-06-01")] });
  const providerOnly = (await run({ action: "get", sourceId: source, providerId: e.providerId })).publication;
  assert.notEqual(providerOnly.id, d.id);
  assert.equal((await run({ action: "get", sourceId: source, url })).publication.id, providerOnly.id, "provider-only succession gets its own ID and current lookup");
  assert.equal(providerOnly.publicationPaths.find((row) => row.validStart === "2026-05-01")?.publicationId, providerOnly.id);
  const aliasBefore = (await run({ action: "get", id: providerOnly.id })).publication;
  await assert.rejects(() => run({ action: "import", operationId: "identity-ambiguous-alias-only", publications: [{ sourceId: source,
    title: "Ambiguous alias", language: "en", url: "https://builder.aws.com/content/new-canonical", aliases: [url] }] }), { code: "identity_required" });
  assert.deepEqual((await run({ action: "get", id: providerOnly.id })).publication, aliasBefore);
  const unrelated = { id: "identity-unrelated", sourceId: source, providerId: "identity-unrelated-provider", title: "Unrelated", language: "en", url: "https://builder.aws.com/content/unrelated" };
  await run({ action: "import", operationId: "identity-unrelated", publications: [unrelated] });
  const unrelatedBefore = (await run({ action: "get", id: unrelated.id })).publication;
  await assert.rejects(() => run({ action: "import", operationId: "identity-unrelated-alias", publications: [{ ...unrelated, aliases: [url] }] }), { code: "identity_collision" });
  assert.deepEqual((await run({ action: "get", id: unrelated.id })).publication, unrelatedBefore);
  const legacy = { id: "identity-legacy-url", sourceId: source, title: "URL first", language: "en", url: "https://builder.aws.com/content/legacy-url" };
  await run({ action: "import", operationId: "identity-legacy-url", publications: [legacy] });
  await run({ action: "import", operationId: "identity-legacy-enrich", publications: [{ ...legacy, id: undefined, providerId: "identity-legacy-provider", title: "Provider enriched" }] });
  assert.equal((await run({ action: "get", sourceId: source, providerId: "identity-legacy-provider" })).publication.id, legacy.id, "provider enriches an unambiguous URL-only record");
  const ambiguousUrl = "https://builder.aws.com/content/ambiguous-path-reference";
  const ambiguousPublications = ["a", "b"].map((suffix) => ({ id: `identity-ambiguous-ref-${suffix}`, sourceId: source,
    providerId: `identity-ambiguous-ref-provider-${suffix}`, title: `Ambiguous reference ${suffix}`, language: "en", publishedAt: "2026-01-01", url: ambiguousUrl }));
  await assert.rejects(() => run({ action: "import", operationId: "identity-ambiguous-reference", publications: ambiguousPublications,
    publicationPaths: [
      { ...claim(ambiguousUrl, "2026-01-01", "2026-02-01"), path: "/content/ambiguous-path-reference" },
      { ...claim(ambiguousUrl, "2026-02-01", "2026-03-01"), path: "/content/ambiguous-path-reference" }
    ] }), { code: "publication_path_identity" });
  for (const publication of ambiguousPublications) await assert.rejects(() => run({ action: "get", id: publication.id }), { code: "publication_not_found" });
  const historicalA = (await run({ action: "get", id: a.id })).publication;
  await assert.rejects(() => run({ action: "edit", operationId: "identity-clear-recycled", id: a.id, expectedRevision: historicalA.revision,
    clear: ["url"], changes: {}, provenance: { reference: "identity-transition-clear" } }), { code: "identity_collision" });
  const historicalAAfterClear = (await run({ action: "get", id: a.id })).publication;
  assert.deepEqual({ id: historicalAAfterClear.id, title: historicalAAfterClear.title, url: historicalAAfterClear.url, revision: historicalAAfterClear.revision },
    { id: historicalA.id, title: historicalA.title, url: historicalA.url, revision: historicalA.revision }, "rejected clear leaves A unchanged");

  const batchRoute = (prefix) => {
    const batchUrl = `https://builder.aws.com/content/${prefix}`;
    const first = { id: `${prefix}-a`, sourceId: source, providerId: `${prefix}-provider-a`, title: `${prefix} A`, language: "en", publishedAt: "2026-01-01", url: batchUrl };
    const second = { id: `${prefix}-b`, sourceId: source, providerId: `${prefix}-provider-b`, title: `${prefix} B`, language: "en", publishedAt: "2026-02-01", url: batchUrl };
    const path = (publicationId, validStart, validEnd) => ({ surfaceId: source, path: `/content/${prefix}`, publicationId, validStart, validEnd,
      provenance: { type: "deployment-manifest", reference: `identity-${prefix}` } });
    return { first, second, paths: [path(first.id, "2026-01-01", "2026-02-01"), path(second.id, "2026-02-01", "2026-03-01")] };
  };
  const forwardBatch = batchRoute("identity-batch-forward");
  await run({ action: "import", operationId: "identity-batch-forward", publications: [forwardBatch.first, forwardBatch.second], publicationPaths: forwardBatch.paths });
  assert.equal((await run({ action: "get", sourceId: source, url: forwardBatch.first.url })).publication.id, forwardBatch.second.id);
  assert.deepEqual((await run({ action: "get", id: forwardBatch.first.id })).publication.providerKeys, [forwardBatch.first.providerId]);
  assert.deepEqual((await run({ action: "get", id: forwardBatch.second.id })).publication.providerKeys, [forwardBatch.second.providerId]);
  const reverseBatch = batchRoute("identity-batch-reverse");
  await run({ action: "import", operationId: "identity-batch-reverse", publications: [reverseBatch.second, reverseBatch.first], publicationPaths: reverseBatch.paths });
  assert.equal((await run({ action: "get", sourceId: source, url: reverseBatch.first.url })).publication.id, reverseBatch.second.id);
  assert.deepEqual((await run({ action: "get", id: reverseBatch.first.id })).publication.providerKeys, [reverseBatch.first.providerId]);
  assert.deepEqual((await run({ action: "get", id: reverseBatch.second.id })).publication.providerKeys, [reverseBatch.second.providerId]);

  const correctionA = { id: "identity-correction-a", sourceId: source, providerId: "identity-correction-provider-a", title: "Correction A", language: "en", publishedAt: "2026-01-01", url: "https://builder.aws.com/content/identity-correction" };
  const correctionB = { id: "identity-correction-b", sourceId: source, providerId: "identity-correction-provider-b", title: "Correction B", language: "en", publishedAt: "2026-02-01" };
  const correctionPath = { surfaceId: source, path: "/content/identity-correction", publicationId: correctionA.id, validStart: null, validEnd: null, provenance: { source: "discovery", observedAt: "2026-02-01T12:00:00Z" } };
  await run({ action: "import", operationId: "identity-correction-seed", publications: [correctionA], publicationPaths: [correctionPath] });
  await run({ action: "import", operationId: "identity-correction-target", publications: [correctionB] });
  await measurement({ action: "import", operationId: "identity-measurement-correction", reports: [report], pathCorrections: [{ surfaceId: source, path: correctionPath.path, from: correctionPath, to: { ...correctionPath, publicationId: correctionB.id, provenance: { type: "owner-record", reference: "identity-transition-correction" } }, expectedRevision: 1 }], observations: [], selections: [] });
  assert.equal((await run({ action: "get", sourceId: source, path: correctionPath.path })).publication.id, correctionB.id, "measurement pending correction transfers the path lookup");
  assert.equal((await run({ action: "get", id: correctionA.id })).publication.publicationPathHistory.length, 1);
  const exported = await run({ action: "list" });
  const cut = normalizeMeasurementCut({ catalog: exported, history: {}, ownerInputs: { observations: [], publicSelection: null, effort: [] }, protectedInput: {} });
  const cutPath = cut.publicationPaths.find((row) => row.path === correctionPath.path && row.validStart === null && row.validEnd === null);
  assert.equal(cutPath.publicationId, correctionB.id, "the measurement cut must not resurrect the archived A pending row");
  await measurement({ action: "import", operationId: "identity-cut-replay", reports: [report], publicationPaths: [cutPath], observations: [], selections: [] });
  assert.equal((await run({ action: "get", sourceId: source, path: correctionPath.path })).publication.id, correctionB.id);
  const raceUrl = "https://builder.aws.com/content/identity-race";
  const raceA = { id: "identity-race-a", sourceId: source, providerId: "identity-race-provider-a", title: "Race A", language: "en", publishedAt: "2026-01-01", url: raceUrl };
  const raceB = { id: "identity-race-b", sourceId: source, providerId: "identity-race-provider-b", title: "Race B", language: "en", publishedAt: "2026-01-01", url: raceUrl };
  const races = await Promise.allSettled([
    run({ action: "import", operationId: "identity-race-a", publications: [raceA] }),
    run({ action: "import", operationId: "identity-race-b", publications: [raceB] })
  ]);
  assert.equal(races.filter((result) => result.status === "fulfilled").length, 1, "the catalog lock admits one first writer");
  assert.equal(races.filter((result) => result.status === "rejected").length, 1, "the competing writer is rejected");
  const raceCurrent = (await run({ action: "get", sourceId: source, url: raceUrl })).publication;
  assert.ok([raceA.id, raceB.id].includes(raceCurrent.id));
  const raceLoser = raceCurrent.id === raceA.id ? raceB.id : raceA.id;
  await assert.rejects(() => run({ action: "get", id: raceLoser }), { code: "publication_not_found" });

  const ambiguousA = { id: "identity-ambiguous-a", sourceId: source, providerId: "identity-ambiguous-provider-a", title: "Ambiguous A", language: "en", publishedAt: "2026-01-01", url: "https://builder.aws.com/content/identity-ambiguous-a" };
  const ambiguousB = { id: "identity-ambiguous-b", sourceId: source, providerId: "identity-ambiguous-provider-b", title: "Ambiguous B", language: "en", publishedAt: "2026-01-01", url: "https://builder.aws.com/content/identity-ambiguous-b" };
  await run({ action: "import", operationId: "identity-ambiguous-seed", publications: [ambiguousA, ambiguousB] });
  await assert.rejects(() => run({ action: "import", operationId: "identity-ambiguous-url-alias", publications: [{ sourceId: source, title: "Ambiguous URL alias", language: "en", publishedAt: "2026-01-02", url: ambiguousA.url, aliases: [ambiguousB.url] }] }), { code: "identity_collision" });
  assert.equal((await run({ action: "get", id: ambiguousA.id })).publication.title, ambiguousA.title, "ambiguous URL and alias leaves both owners unchanged");
  assert.equal((await run({ action: "get", id: ambiguousB.id })).publication.title, ambiguousB.title);

  const duplicateA = { id: "identity-duplicate-a", sourceId: source, providerId: "identity-duplicate-provider-a", title: "Duplicate A", language: "en", publishedAt: "2026-01-01", url: "https://builder.aws.com/content/identity-duplicate" };
  const duplicateB = { id: "identity-duplicate-b", sourceId: source, providerId: "identity-duplicate-provider-b", title: "Duplicate B", language: "en", publishedAt: "2026-02-01" };
  const duplicateC = { id: "identity-duplicate-c", sourceId: source, providerId: "identity-duplicate-provider-c", title: "Duplicate C", language: "en", publishedAt: "2026-03-01" };
  const duplicateFrom = { surfaceId: source, path: "/content/identity-duplicate", publicationId: duplicateA.id, validStart: null, validEnd: null,
    provenance: { source: "discovery", observedAt: "2026-01-01T12:00:00Z" } };
  await run({ action: "import", operationId: "identity-duplicate-seed", publications: [duplicateA], publicationPaths: [duplicateFrom] });
  await run({ action: "import", operationId: "identity-duplicate-targets", publications: [duplicateB, duplicateC] });
  const duplicateBefore = (await run({ action: "get", id: duplicateA.id })).publication;
  const duplicateCommand = { action: "import", operationId: "identity-duplicate-correction", reports: [report], pathCorrections: [
    { surfaceId: source, path: duplicateFrom.path, from: duplicateFrom, to: { ...duplicateFrom, publicationId: duplicateB.id, provenance: { type: "owner-record", reference: "duplicate-b" } }, expectedRevision: 1 },
    { surfaceId: source, path: duplicateFrom.path, from: duplicateFrom, to: { ...duplicateFrom, publicationId: duplicateC.id, provenance: { type: "owner-record", reference: "duplicate-c" } }, expectedRevision: 1 }
  ], observations: [], selections: [] };
  await assert.rejects(() => measurement(duplicateCommand), { code: "publication_path_correction_conflict" });
  const duplicateAfterReject = (await run({ action: "get", id: duplicateA.id })).publication;
  assert.deepEqual({ revision: duplicateAfterReject.publicationPaths.find((row) => row.path === duplicateFrom.path)?.revision, history: duplicateAfterReject.publicationPathHistory.length },
    { revision: duplicateBefore.publicationPaths.find((row) => row.path === duplicateFrom.path)?.revision, history: duplicateBefore.publicationPathHistory.length }, "duplicate correction rolls back path state and history");
  await measurement({ ...duplicateCommand, pathCorrections: [duplicateCommand.pathCorrections[0]] });
  assert.equal((await run({ action: "get", sourceId: source, path: duplicateFrom.path })).publication.id, duplicateB.id, "a valid retry with the same operation ID is accepted after rejected duplicate input");

  const measurementUrl = "https://builder.aws.com/content/measurement-succession";
  const measurementA = { id: "identity-measurement-a", sourceId: source, providerId: "identity-measurement-provider-a", title: "Measurement A", language: "en", url: measurementUrl };
  const measurementB = { id: "identity-measurement-b", sourceId: source, providerId: "identity-measurement-provider-b", title: "Measurement B", language: "en" };
  const routeClaim = (id, start, end) => ({ ...claim(id, start, end), path: "/content/measurement-succession" });
  await run({ action: "import", operationId: "identity-measurement-a", publications: [measurementA],
    publicationPaths: [routeClaim(measurementA.id, "2026-01-01", "2026-02-01"), routeClaim(measurementA.id, null, null)] });
  await run({ action: "import", operationId: "identity-measurement-b", publications: [measurementB] });
  const measurementSuccessor = routeClaim(measurementB.id, "2026-02-01", "2026-03-01");
  await measurement({ action: "import", operationId: "identity-measurement-finite-transfer", reports: [report],
    publicationPaths: [measurementSuccessor], observations: [], selections: [] });
  assert.equal((await run({ action: "get", sourceId: source, url: measurementUrl })).publication.id, measurementB.id, "ordinary measurement succession shares the key transition");
  const previousA = (await run({ action: "get", id: measurementA.id })).publication;
  assert.equal(previousA.publicationPaths.some((row) => row.validStart === null && row.validEnd === null), false);
  assert.equal(previousA.publicationPathHistory.length, 1);
  await runCatalogStore({ action: "discover", operationId: "identity-measurement-discovery", sourceId: source }, {
    dataApi: api, acquire: async () => ({ publications: [{ ...measurementB, url: measurementUrl }], pages: 1 }), now: () => new Date("2026-03-02T12:00:00Z") });
  const currentB = (await run({ action: "get", id: measurementB.id })).publication;
  const pendingB = currentB.publicationPaths.find((row) => row.validStart === null && row.validEnd === null);
  await measurement({ action: "import", operationId: "identity-measurement-current-override", reports: [report], observations: [], selections: [],
    pathCorrections: [{ surfaceId: source, path: measurementSuccessor.path, from: pendingB, expectedRevision: pendingB.revision,
      to: { ...pendingB, publicationId: measurementA.id, provenance: { type: "owner-record", reference: "current-owner-correction" } } }] });
  await run({ action: "import", operationId: "identity-measurement-historical-reimport", publications: [{ ...measurementB, url: measurementUrl }], publicationPaths: [measurementSuccessor] });
  assert.equal((await run({ action: "get", sourceId: source, url: measurementUrl })).publication.id, measurementA.id, "historical finite reimport preserves the explicit current correction");
  await runCatalogStore({ action: "discover", operationId: "identity-measurement-historical-discovery", sourceId: source }, {
    dataApi: api, acquire: async () => ({ publications: [{ ...measurementB, url: measurementUrl }], pages: 1 }), now: () => new Date("2026-03-03T12:00:00Z") });
  assert.equal((await run({ action: "get", sourceId: source, url: measurementUrl })).publication.id, measurementA.id, "an ordinary listing cannot undo the explicit current correction with an old dated interval");
});

test("identity enrichment and route-only writes preserve the shared lookup contract", { skip: enabled ? false : "Set RUN_AUDIENCE_CATALOG_ACCEPTANCE=1" }, async (t) => {
  assert.match(process.env.AUDIENCE_CATALOG_DATABASE ?? "", /^audience_catalog_test_[a-z0-9_]+$/u);
  const api = await createCatalogDataApi();
  const run = (command) => runCatalog(command, { dataApi: api });
  const measurement = (command) => runAudienceMeasurements(command, { dataApi: api });
  await run({ action: "migrate" });
  await measurement({ action: "migrate" });
  const previous = await run({ action: "status" });
  const source = "identity-focused";
  await run({ action: "config", operationId: "identity-focused-config", expectedConfigRevision: previous.configRevision,
    artifact: { revision: "e".repeat(40), previousRevision: previous.configRevision,
      sources: [{ id: source, acquisition: "manual", selector: {} }],
      references: { talks: [], deliveries: [], recordings: [], books: [], courses: [], activities: [], assumptions: [], effort: [] } } });
  await t.test("provider enrichment retains a never-recycled URL identity", async () => {
    const original = { id: "identity-focused-legacy", sourceId: source, title: "URL first", language: "en", url: "https://identity.example/legacy" };
    await run({ action: "import", operationId: "identity-focused-legacy", publications: [original] });
    await run({ action: "import", operationId: "identity-focused-enrich", publications: [{ ...original, id: undefined, providerId: "focused-provider", title: "Enriched" }] });
    const byProvider = (await run({ action: "get", sourceId: source, providerId: "focused-provider" })).publication;
    assert.equal(byProvider.id, original.id);
    assert.equal((await run({ action: "get", sourceId: source, url: original.url })).publication.id, original.id);
    assert.equal((await run({ action: "get", id: original.id })).publication.title, "Enriched");
  });
  await t.test("the measurement writer transfers current keys on a proven finite succession", async () => {
    const url = "https://identity.example/route-only";
    const a = { id: "identity-focused-a", sourceId: source, providerId: "focused-a", title: "A", language: "en", url };
    const b = { id: "identity-focused-b", sourceId: source, providerId: "focused-b", title: "B", language: "en" };
    const claim = (id, start, end) => ({ surfaceId: source, path: "/route-only", publicationId: id, validStart: start, validEnd: end,
      provenance: { type: "owner-record", reference: "focused-transition" } });
    await run({ action: "import", operationId: "identity-focused-a", publications: [a], publicationPaths: [claim(a.id, "2026-01-01", "2026-02-01"), claim(a.id, null, null)] });
    await run({ action: "import", operationId: "identity-focused-b", publications: [b] });
    const report = { scope: { surfaceId: source, provider: "ga4", kind: "traffic", definitionVersion: 1, timeZone: "UTC", selector: { hostname: "identity.example" } },
      sliceKey: "focused", start: "2026-02-01", end: "2026-03-01", observedAt: "2026-03-02T12:00:00Z", status: "complete", rows: [] };
    await measurement({ action: "import", operationId: "identity-focused-measurement", reports: [report], observations: [], selections: [], publicationPaths: [claim(b.id, "2026-02-01", "2026-03-01")] });
    assert.equal((await run({ action: "get", sourceId: source, url })).publication.id, b.id);
    assert.equal((await run({ action: "get", sourceId: source, path: "/route-only" })).publication.id, b.id);
    const predecessor = (await run({ action: "get", id: a.id })).publication;
    assert.equal(predecessor.publicationPaths.some((row) => row.validStart === null && row.validEnd === null), false);
    assert.equal(predecessor.publicationPathHistory.length, 1);
    const unknown = claim(null, null, null);
    unknown.path = "/unknown";
    await run({ action: "import", operationId: "identity-focused-unknown", publications: [], publicationPaths: [unknown] });
    await measurement({ action: "import", operationId: "identity-focused-resolve-unknown", reports: [report], observations: [], selections: [],
      pathCorrections: [{ surfaceId: source, path: unknown.path, from: unknown, expectedRevision: 1,
        to: { ...unknown, publicationId: b.id, provenance: { type: "owner-record", reference: "resolve-unknown" } } }] });
    assert.equal((await run({ action: "get", sourceId: source, path: unknown.path })).publication.id, b.id, "explicit current correction establishes the previously unknown lookup");
    const forcedUrl = "https://identity.example/forced";
    const forcedA = { ...a, id: "identity-focused-force-a", providerId: "focused-force-a", url: forcedUrl };
    const forcedB = { ...b, id: "identity-focused-force-b", providerId: "focused-force-b" };
    const forcedC = { ...b, id: "identity-focused-force-c", providerId: "focused-force-c", title: "Explicit current C" };
    const forcedClaim = (id, start, end) => ({ ...claim(id, start, end), path: "/forced" });
    await run({ action: "import", operationId: "identity-focused-force-seed", publications: [forcedA, forcedB, forcedC],
      publicationPaths: [forcedClaim(forcedA.id, "2026-01-01", "2026-02-01"), forcedClaim(forcedA.id, null, null)] });
    await run({ action: "import", operationId: "identity-focused-force-current", publications: [{ ...forcedB, url: forcedUrl }],
      publicationPaths: [forcedClaim(forcedB.id, "2026-02-01", "2026-03-01")],
      pathCorrections: [{ surfaceId: source, path: "/forced", from: forcedClaim(forcedA.id, null, null), expectedRevision: 1,
        to: { ...forcedClaim(forcedC.id, null, null), provenance: { type: "owner-record", reference: "explicit-current-wins" } } }] });
    assert.equal((await run({ action: "get", sourceId: source, url: forcedUrl })).publication.id, forcedC.id, "an explicit current correction wins while dated history is imported in the same transaction");
  });
});
