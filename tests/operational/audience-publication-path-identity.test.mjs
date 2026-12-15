import assert from "node:assert/strict";
import test from "node:test";
import { createCatalogDataApi, runCatalog } from "../../scripts/audience-catalog.mjs";
import { runAudienceMeasurements } from "../../scripts/audience-measurements.mjs";

const enabled = process.env.RUN_AUDIENCE_MEASUREMENTS_ACCEPTANCE === "1";
const source = "path-identity-site";
const configRevision = "c".repeat(40);
const scope = { surfaceId: source, provider: "ga4", kind: "traffic", definitionVersion: 1, timeZone: "UTC", selector: { fixture: "path-identity" } };
const report = (sliceKey, path = "/same") => ({ scope: { ...scope, selector: { fixture: `path-identity:${sliceKey}` } }, sliceKey, start: "2026-01-01", end: "2026-01-03", observedAt: "2026-02-01T00:00:00Z", coverage: [{ start: "2026-01-01", end: "2026-01-03", status: "complete" }], rows: [{ date: "2026-01-01", path, language: "en", languageBasis: "native", views: 1 }] });
const pathClaim = (publicationId, path = "/same", provenance = { type: "owner-record", reference: "initial" }) => ({ surfaceId: source, path, publicationId, validStart: "2026-01-01", validEnd: "2026-01-31", provenance });

test("publication path identity cannot change through ordinary measurement or catalog import", { skip: !enabled, timeout: 600000 }, async () => {
  const dataApi = await createCatalogDataApi();
  const catalog = (command) => runCatalog(command, { dataApi });
  const measurements = (command) => runAudienceMeasurements(command, { dataApi });
  await catalog({ action: "migrate" });
  await measurements({ action: "migrate" });
  await catalog({ action: "config", operationId: "path-identity-config", expectedConfigRevision: null, artifact: {
    revision: configRevision, previousRevision: null, sources: [{ id: source, acquisition: "manual", language: "en", selector: {} }],
    references: { talks: [], deliveries: [], recordings: [], books: [], courses: [], activities: [], assumptions: [], effort: [] },
  } });
  const add = async (providerId, url) => {
    await catalog({ action: "add", operationId: `path-identity-add-${providerId}`, publication: { sourceId: source, providerId, title: providerId, language: "en", publishedAt: "2026-01-01", url } });
    return (await catalog({ action: "get", sourceId: source, providerId })).publication;
  };
  const ownerA = await add("owner-a", "https://path-identity.example/a");
  const ownerB = await add("owner-b", "https://path-identity.example/b");
  const initial = pathClaim(ownerA.id);
  await catalog({ action: "import", operationId: "path-identity-seed", expectedConfigRevision: configRevision, publications: [], publicationPaths: [initial] });
  await measurements({ action: "import", operationId: "path-identity-measurement-seed", expectedConfigRevision: configRevision, reports: [{ report: report("same") }], publicationPaths: [initial], observations: [], selections: [] });

  const openEnded = { ...pathClaim(ownerA.id, "/open-ended"), validEnd: null };
  const pending = { ...pathClaim(ownerA.id, "/pending"), validStart: null, validEnd: null };
  await catalog({ action: "import", operationId: "path-identity-open-seed", expectedConfigRevision: configRevision, publications: [], publicationPaths: [openEnded, pending] });
  await measurements({ action: "import", operationId: "path-identity-open-measurement-seed", expectedConfigRevision: configRevision, reports: [{ report: report("open-ended", "/open-ended") }], publicationPaths: [openEnded, pending], observations: [], selections: [] });
  for (const [label, claim] of [["open", openEnded], ["pending", pending]]) {
    const reassignment = { ...claim, publicationId: ownerB.id };
    await assert.rejects(() => measurements({ action: "import", operationId: `path-identity-${label}-measurement-reassign`, expectedConfigRevision: configRevision, reports: [{ report: report(`${label}-reassign`, claim.path) }], publicationPaths: [reassignment], observations: [], selections: [] }),
      (error) => /publication_path_identity|overlap/iu.test(error.code ?? error.message));
    await assert.rejects(() => catalog({ action: "import", operationId: `path-identity-${label}-catalog-reassign`, expectedConfigRevision: configRevision, publications: [], publicationPaths: [reassignment] }),
      (error) => /publication_path_identity|overlap/iu.test(error.code ?? error.message));
  }

  const ordinaryMeasurement = { action: "import", operationId: "path-identity-measurement-reassign", expectedConfigRevision: configRevision, reports: [{ report: report("ordinary-measurement") }], publicationPaths: [pathClaim(ownerB.id)], observations: [], selections: [] };
  await assert.rejects(() => measurements(ordinaryMeasurement), (error) => /publication_path_identity|overlap/iu.test(error.code ?? error.message));
  const afterMeasurementReject = (await catalog({ action: "get", sourceId: source, providerId: "owner-a" })).publication;
  assert.equal(afterMeasurementReject.publicationPaths.find((item) => item.path === "/same")?.publicationId, ownerA.id, "failed measurement import must not reassign the path");
  await assert.rejects(() => catalog({ action: "import", operationId: "path-identity-catalog-reassign", expectedConfigRevision: configRevision, publications: [], publicationPaths: [pathClaim(ownerB.id)] }),
    (error) => /publication_path_identity|overlap/iu.test(error.code ?? error.message));

  await assert.rejects(() => measurements({ action: "import", operationId: "path-identity-batch-conflict", expectedConfigRevision: configRevision, reports: [{ report: report("batch-conflict", "/new") }], publicationPaths: [pathClaim(ownerB.id), pathClaim(ownerB.id, "/new")], observations: [], selections: [] }),
    (error) => /publication_path_identity|overlap/iu.test(error.code ?? error.message));
  const batchState = await catalog({ action: "get", sourceId: source, providerId: "owner-b" });
  assert.ok(!batchState.publication.publicationPaths.some((item) => item.path === "/new"), "a rejected path batch must not partially insert another path");

  const raceA = measurements({ action: "import", operationId: "path-identity-race-a", expectedConfigRevision: configRevision, reports: [{ report: report("race", "/race") }], publicationPaths: [pathClaim(ownerA.id, "/race")], observations: [], selections: [] });
  const raceB = measurements({ action: "import", operationId: "path-identity-race-b", expectedConfigRevision: configRevision, reports: [{ report: report("race-b", "/race") }], publicationPaths: [pathClaim(ownerB.id, "/race")], observations: [], selections: [] });
  const race = await Promise.allSettled([raceA, raceB]);
  assert.equal(race.filter((item) => item.status === "fulfilled").length, 1, "only one concurrent first owner may win");
  assert.equal(race.filter((item) => item.status === "rejected").length, 1, "the losing concurrent owner must reject");

  const beforeCorrection = (await catalog({ action: "get", sourceId: source, providerId: "owner-a" })).publication.publicationPaths.find((item) => item.path === "/same");
  const correction = { surfaceId: source, path: "/same", expectedRevision: beforeCorrection.revision, from: { ...beforeCorrection }, to: { ...beforeCorrection, publicationId: ownerB.id, provenance: { source: "owner", reference: "reviewed-path-correction" } } };
  const correctedCatalog = await catalog({ action: "import", operationId: "path-identity-catalog-correction", expectedConfigRevision: configRevision, publications: [], pathCorrections: [correction], publicationPaths: [correction.to] });
  assert.equal(correctedCatalog.receipt.operationId, "path-identity-catalog-correction");
  const correctionReplay = await catalog({ action: "import", operationId: "path-identity-catalog-correction", expectedConfigRevision: configRevision, publications: [], pathCorrections: [correction], publicationPaths: [correction.to] });
  assert.deepEqual(correctionReplay, correctedCatalog, "catalog correction replay must return its receipt");
  const ownerAAfterCatalog = (await catalog({ action: "get", sourceId: source, providerId: "owner-a" })).publication;
  assert.ok(ownerAAfterCatalog.publicationPathHistory.length >= 1, "catalog correction must retain path history");
  const ownerBAfterCatalog = (await catalog({ action: "get", sourceId: source, providerId: "owner-b" })).publication;
  assert.equal(ownerBAfterCatalog.publicationPaths.find((item) => item.path === "/same")?.publicationId, ownerB.id);

  const afterCatalogCorrection = ownerBAfterCatalog.publicationPaths.find((item) => item.path === "/same");
  const measurementCorrection = { surfaceId: source, path: "/same", expectedRevision: afterCatalogCorrection.revision, from: { ...afterCatalogCorrection }, to: { ...afterCatalogCorrection, publicationId: ownerA.id, provenance: { source: "owner", reference: "reviewed-measurement-correction" } } };
  const correctedMeasurement = await measurements({ action: "import", operationId: "path-identity-measurement-correction", expectedConfigRevision: configRevision, reports: [{ report: report("legitimate-correction") }], pathCorrections: [measurementCorrection], observations: [], selections: [] });
  const measurementReplay = await measurements({ action: "import", operationId: "path-identity-measurement-correction", expectedConfigRevision: configRevision, reports: [{ report: report("legitimate-correction") }], pathCorrections: [measurementCorrection], observations: [], selections: [] });
  assert.equal(measurementReplay.dataRevision, correctedMeasurement.dataRevision, "measurement correction replay must not advance the revision");
  const ownerAAfterMeasurement = (await catalog({ action: "get", sourceId: source, providerId: "owner-a" })).publication;
  assert.equal(ownerAAfterMeasurement.publicationPaths.find((item) => item.path === "/same")?.publicationId, ownerA.id);
  const ownerBAfterMeasurement = (await catalog({ action: "get", sourceId: source, providerId: "owner-b" })).publication;
  assert.ok(ownerBAfterMeasurement.publicationPathHistory.length >= 1, "measurement correction must retain path history");
  await assert.rejects(() => measurements({ action: "import", operationId: "path-identity-stale-correction", expectedConfigRevision: configRevision, reports: [{ report: report("stale-correction") }], pathCorrections: [{ ...measurementCorrection, expectedRevision: 1 }], observations: [], selections: [] }),
    (error) => /publication_path_revision_conflict|revision/iu.test(error.code ?? error.message));
});
