import assert from "node:assert/strict";
import test from "node:test";

import {
  buildAudienceFinalCut,
  buildAudienceMigrationPlan,
  normalizeAudienceFinalCut,
  reconcileAudienceFinalCut
} from "../scripts/build-audience-final-cut.mjs";
import {
  buildCatalogMigrationPlan,
  captureStableAudienceSet,
  normalizeAudienceCatalogCut,
  reconcileAudienceCatalogCut,
  validateAudienceCutTarget
} from "../scripts/build-audience-catalog-cut.mjs";
import { normalizeMeasurementCut } from "../scripts/build-audience-measurement-cut.mjs";

const target = {
  environment: "candidate",
  account: "719535286359",
  region: "us-east-1",
  database: "audience_candidate",
  role: "audience-catalog-operator",
  schemaVersion: 1,
  bucket: "guilleojeda-website-audiencedatabucket-test",
  key: "audience/candidate/v1/public/current.json"
};

const artifact = {
  revision: "a".repeat(40),
  previousRevision: null,
  sources: [],
  references: {
    talks: [], deliveries: [], recordings: [], books: [], courses: [],
    activities: [], assumptions: [], effort: []
  }
};

function publication(id, providerId, title, url) {
  return {
    id, sourceId: "simple-aws", providerId, title, language: "en",
    publishedAt: "2026-12-01", url, channel: "web", presence: "present", policy: "include"
  };
}

function catalogSnapshot() {
  return {
    publications: [
      publication("p-1", "provider-1", "First article", "https://example.test/first"),
      publication("p-2", "provider-2", "Second article", "https://example.test/second")
    ],
    exclusions: []
  };
}

test("final cut is revision-bound, target-bound and deterministic", () => {
  const cut = buildAudienceFinalCut({
    catalogArtifact: artifact,
    catalogSnapshot: catalogSnapshot(),
    target,
    capture: {
      capturedAtUTC: "2026-12-16T12:00:00.000Z",
      finishedAtUTC: "2026-12-16T12:00:01.000Z",
      objects: { catalog: { sha256: "b".repeat(64), bytes: 12 } }
    }
  });
  assert.equal(cut.schemaVersion, 1);
  assert.equal(cut.git.revision, artifact.revision);
  assert.deepEqual(cut.catalog.snapshot.counts, { all: 2, en: 2, es: 0 });
  assert.match(cut.fingerprint, /^[0-9a-f]{64}$/u);
  assert.deepEqual(validateAudienceCutTarget(target), target);
  const same = buildAudienceFinalCut({
    catalogArtifact: artifact,
    catalogSnapshot: { publications: catalogSnapshot().publications.slice().reverse(), exclusions: [] },
    target,
    capture: cut.capture
  });
  assert.equal(same.fingerprint, cut.fingerprint, "provider order does not change a normalized cut");
});

test("target validation accepts the reviewed resolver shape and rejects environment crossover", () => {
  const resolved = validateAudienceCutTarget({
    target: "test",
    account: "719535286359",
    database: "audience_catalog_test_release",
    roleArn: "arn:aws:iam::719535286359:role/audience-catalog-operator",
    schemaVersion: 1,
    bucket: target.bucket,
    key: target.key
  });
  assert.equal(resolved.environment, undefined);
  assert.equal(resolved.target, "test");
  assert.equal(resolved.role, resolved.roleArn);
  assert.throws(() => validateAudienceCutTarget({ ...target, environment: "production", database: "audience_candidate" }));
});

test("production target validation requires the real measurement migration and destination", () => {
  const production = {
    environment: "production",
    account: "719535286359",
    region: "us-east-1",
    database: "audience_production",
    role: "arn:aws:iam::719535286359:role/guilleojeda-audience-operator",
    schemaVersion: 5,
    bucket: "guilleojeda-website-sitebucket-prod123",
    key: "content-stats/v1/current.json",
  };
  assert.deepEqual(validateAudienceCutTarget(production), production);
  assert.throws(() => validateAudienceCutTarget({ ...production, schemaVersion: 4 }));
  assert.throws(() => validateAudienceCutTarget({ ...production, role: "offline-replay" }));
  assert.throws(() => validateAudienceCutTarget({ ...production, bucket: "unrelated-bucket" }));
});

test("catalog reconciliation reports identity changes and equal-total row substitutions", () => {
  const expected = normalizeAudienceCatalogCut(catalogSnapshot());
  const observed = structuredClone(expected);
  observed.publications[0].providerId = "provider-replaced";
  observed.publications[1].title = "First article";
  const result = reconcileAudienceCatalogCut(expected, observed);
  assert.equal(result.ok, false);
  assert.ok(result.differences.some((item) => item.reason === "identity-changed" && item.expected.id === "p-1"));
  assert.ok(result.differences.some((item) => item.reason === "content-changed" || item.reason === "metadata-changed"));
});

test("capture retries the complete read after a mid-capture change and stops after an unstable retry", async () => {
  const sequence = [{ revision: 1 }, { revision: 2 }, { revision: 3 }, { revision: 3 }];
  let reads = 0;
  const captured = await captureStableAudienceSet(async () => ({ value: sequence[reads++] }), {
    label: "catalog", maxAttempts: 2
  });
  assert.equal(captured.recaptured, true);
  assert.equal(captured.attempts, 2);

  await assert.rejects(
    captureStableAudienceSet(async () => ({ value: { revision: ++reads } }), { label: "measurements", maxAttempts: 2 }),
    (error) => error.code === "AUDIENCE_CUT_RECAPTURE_REQUIRED"
  );
});

test("migration plan keeps config and import IDs stable and excludes excluded rows", () => {
  const snapshot = catalogSnapshot();
  snapshot.publications.push({ ...publication("excluded", "provider-excluded", "Excluded", "https://example.test/excluded"), policy: "exclude", policyReason: "owner" });
  const plan = buildCatalogMigrationPlan({ artifact, catalog: snapshot, operationPrefix: "final" });
  assert.equal(plan.config.operationId, "final-config");
  assert.equal(plan.import.operationId, "final-import");
  assert.equal(plan.import.publications.length, 2);
  assert.equal(plan.import.exclusions.length, 1);
  assert.equal(plan.import.expectedConfigRevision, artifact.revision);
});

test("final reconciliation includes catalog differences and does not trust matching counts", () => {
  const expected = buildAudienceFinalCut({ catalogArtifact: artifact, catalogSnapshot: catalogSnapshot(), target });
  const observed = structuredClone(expected);
  observed.catalog.snapshot.publications[0].title = "Changed title";
  const result = reconcileAudienceFinalCut(expected, observed);
  assert.equal(result.ok, false);
  assert.ok(result.differences.some((item) => item.path.startsWith("catalog.publications.")));
});

test("final reconciliation rejects a tampered fingerprint even when rows are unchanged", () => {
  const expected = buildAudienceFinalCut({ catalogArtifact: artifact, catalogSnapshot: catalogSnapshot(), target });
  const observed = structuredClone(expected);
  observed.fingerprint = "f".repeat(64);
  const result = reconcileAudienceFinalCut(expected, observed);
  assert.equal(result.ok, false);
  assert.ok(result.differences.some((item) => item.reason === "fingerprint-invalid"));
});

test("combined migration plan passes the exact config revision to measurement import batches", () => {
  const normalized = normalizeAudienceFinalCut({ catalogArtifact: artifact, catalogSnapshot: catalogSnapshot(), target });
  const plan = buildAudienceMigrationPlan({ finalCut: normalized, operationPrefix: "release" });
  assert.equal(plan.catalog.config.operationId, "release-config");
  assert.equal(plan.measurements, null);
});

test("measurement cut admits the captured YouTube observation history as recording facts", () => {
  const cut = normalizeMeasurementCut({
    protectedInput: { schemaVersion: 15, sources: [], curated: { talks: [], books: [], courses: [] } },
    history: [{
      key: "audience/v1/history/youtube/2026-12.json",
      value: {
        source: "youtube", month: "2026-12",
        observations: [{
          videoId: "video-1", scope: "attributable", language: "en", views: 12,
          observedAt: "2026-12-16T12:00:00.000Z", basis: "cumulative"
        }]
      }
    }],
    ownerInputs: {}, current: null, publicSnapshot: null
  });
  const report = cut.reports.find((item) => item.scope?.surfaceId === "youtube");
  assert.equal(report.scope.kind, "recordings");
  assert.equal(report.observations[0].metric, "recording-views");
  assert.equal(report.observations[0].recordingId, "video-1");
  assert.equal(report.observations[0].value, 12);
});

test("independently fingerprinted cuts reconcile all private content in both directions", () => {
  const snapshot = catalogSnapshot();
  const metadata = {
    correction: { provenance: { source: "owner" } },
    providerKeys: ["one", "two"], paths: ["/one", "/two"],
    publicationPaths: [{ path: "/origin", validStart: "2026-01-01" }],
    publicationPathHistory: [{ path: "/previous", provenance: { source: "owner" } }],
    newsletterPromotions: [{ campaign: "prior" }]
  };
  Object.assign(snapshot.publications[0], metadata);
  const build = (catalogSnapshot, catalogArtifact = artifact) =>
    buildAudienceFinalCut({ catalogArtifact, catalogSnapshot, target });
  const original = build(snapshot);
  const reordered = structuredClone(snapshot);
  reordered.publications[0].providerKeys.reverse();
  assert.equal(reconcileAudienceFinalCut(original, build(reordered)).ok, true);
  for (const field of Object.keys(metadata)) {
    const changed = structuredClone(snapshot);
    delete changed.publications[0][field];
    for (const pair of [[original, build(changed)], [build(changed), original]]) {
      const result = reconcileAudienceFinalCut(...pair);
      assert.equal(result.ok, false, field);
      assert.ok(result.differences.some(d => d.fields?.includes(field)), field);
    }
  }
  const config = structuredClone(artifact);
  config.references.effort = [{ talkId: "example", preparationMinutes: 900 }];
  assert.equal(reconcileAudienceFinalCut(original, build(snapshot, config)).ok, false);
  assert.equal(reconcileAudienceFinalCut(original, build(snapshot)).ok, true);
});

test("shared routes require disjoint dated owners and cannot replace permanent identity", () => {
  const rows = catalogSnapshot().publications;
  for (const [i, row] of rows.entries()) {
    row.url = "https://example.test/shared";
    row.paths = ["/shared"];
    row.publicationPaths = [{ publicationId: row.id, surfaceId: row.sourceId, path: "/shared",
      validStart: i ? "2026-02-01" : "2026-01-01", validEnd: i ? "2026-03-01" : "2026-02-01",
      provenance: { source: "owner" } }];
  }
  const compare = () => reconcileAudienceCatalogCut(rows, structuredClone(rows).reverse());
  assert.equal(compare().ok, true);
  rows[1].publicationPaths[0].validStart = "2026-01-31";
  assert.equal(compare().ok, false);
  rows[1].publicationPaths[0].validStart = "2026-02-01";
  rows[1].providerId = rows[0].providerId;
  assert.equal(compare().ok, false);
});
