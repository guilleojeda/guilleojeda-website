import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import test from "node:test";

import { buildConfirmedPublicSnapshot, projectConfirmedMeasurementSnapshot } from "../infra/audience-measurement-projection.mjs";
import { normalizeScope } from "../infra/audience-measurement-store.mjs";

const requireFromTest = createRequire(import.meta.url);
const { manualBuilderArticleViewsScopeFingerprint } = requireFromTest("../infra/audience-content-reach.cjs");
let measurements;
let measurementLoadError;
try {
  measurements = requireFromTest("../infra/audience-measurements.cjs");
} catch (error) {
  measurementLoadError = error;
}

/*
 * Phase 3 public projection contract
 *
 * publishAudienceMeasurements reads one repeatable Aurora snapshot and writes
 * the compatible public aggregate to S3.  The reader-side input is deliberately
 * small and typed at this boundary:
 *
 * {
 *   dataRevision, configRevision,
 *   configuration, groups, articleInventory, articleReachFacts,
 *   recordings, ownerInput
 * }
 *
 * `groups` contains the already confirmed public families.  The publisher may
 * derive contentReach from the same configuration/catalog/facts/observations,
 * but it must never serialize the configuration, owner input, or raw evidence.
 * It receives an S3 client as `s3`; the fake below accepts the SDK command
 * shape without making an AWS call.
 */

const BUCKET = "audience-aurora-public-test";
const KEY = "content-stats/v1/current.json";
const NOW = "2026-12-12T12:00:00.000Z";
const DATA_REVISION = 17;
const CONFIG_REVISION = "c".repeat(40);
const PRIVATE_CANARIES = [
  "owner-only-observation-id",
  "private-attendance-evidence",
  "provider-secret-must-not-escape"
];

function noSuchKey() {
  const error = new Error("object does not exist");
  error.name = "NoSuchKey";
  error.Code = "NoSuchKey";
  return error;
}

function s3Error(message = "synthetic S3 failure") {
  const error = new Error(message);
  error.name = "ServiceUnavailable";
  return error;
}

function talks({ includeOld = false } = {}) {
  const rows = [
    { id: "talk/en-live", status: "delivered", kind: "talk", language: "en",
      delivery: { earliest: "2026-12-01", latest: "2026-12-01" } },
    { id: "talk/es-live", status: "delivered", kind: "talk", language: "es",
      delivery: { earliest: "2026-12-02", latest: "2026-12-02" } },
    { id: "talk/en-group", status: "delivered", kind: "talk", language: "en",
      delivery: { earliest: "2026-12-03", latest: "2026-12-03" } },
    { id: "talk/es-group", status: "delivered", kind: "talk", language: "es",
      delivery: { earliest: "2026-12-04", latest: "2026-12-04" } },
    // No observation is supplied for this delivery, so attendance stays partial.
    { id: "talk/en-unmeasured", status: "delivered", kind: "talk", language: "en",
      delivery: { earliest: "2026-12-05", latest: "2026-12-05" } }
  ];
  if (includeOld) rows.push(
    { id: "talk/en-old", status: "delivered", kind: "talk", language: "en",
      delivery: { earliest: "2026-10-01", latest: "2026-10-01" } }
  );
  return rows;
}

function fixtureSnapshot({ dataRevision = DATA_REVISION, configRevision = CONFIG_REVISION,
  builderViews = { all: 12, en: 7, es: 5 }, privateCanary = true, forgedGroup = false,
  includeFullEvent = false, includeOldAttendance = false } = {}) {
  const attendance = {
    id: "attendance-grouped",
    metric: "talk-attendance",
    deliveryIds: ["talk/en-group", "talk/es-group"],
    count: 12,
    observedAt: "2026-12-10T12:00:00.000Z",
    source: privateCanary ? "owner-only-observation-id" : "owner report",
    evidence: privateCanary ? "private-attendance-evidence" : "receipt",
    coverage: "complete"
  };
  const oldAttendance = {
    id: "attendance-old",
    metric: "talk-attendance",
    deliveryIds: ["talk/en-old"],
    count: 99,
    observedAt: "2026-10-02T12:00:00.000Z",
    source: "owner report",
    evidence: "old receipt",
    coverage: "complete"
  };
  const talkFacts = talks({ includeOld: includeOldAttendance });
  const configuration = {
    schemaVersion: 14,
    sources: [{ id: "builder-center", authorId: "fixture-builder-author" }],
    curated: { talks: talkFacts },
    audienceReach: { recordings: [
      { videoId: "EngVideo001", language: "en", scope: "attributable" },
      // The missing fact proves known values remain partial, not zero.
      { videoId: "EngVideo002", language: "en", scope: "attributable" },
      { videoId: "EsZero00001", language: "es", scope: "attributable" },
      ...(includeFullEvent ? [{ videoId: "FullEvent01", language: "es", scope: "full-event" }] : [])
    ] },
    ...(privateCanary ? { providerToken: "provider-secret-must-not-escape" } : {})
  };
  const talksGroup = {
    definitionVersion: 1,
    basis: "cumulative",
    collectedAt: "2026-12-10T12:00:00.000Z",
    scopeId: "b".repeat(64),
    sources: [{ id: "website-inventory", label: "Website inventory" }],
    counts: { all: 0, en: 0, es: 0 },
    ...(forgedGroup ? { privateField: "must-be-rejected" } : {})
  };
  return {
    dataRevision,
    configRevision,
    configuration,
    groups: {
      talks: talksGroup,
      builderArticleViews: {
        definitionVersion: 2,
        basis: "recorded-total",
        provenance: "manual",
        observedAt: "2026-12-10T12:00:00.000Z",
        scopeId: "a".repeat(64),
        source: { id: "builder-center", label: "AWS Builder Center" },
        startDate: "2026-01-06",
        views: builderViews
      }
    },
    articleInventory: {
      publications: [
        { sourceId: "builder-center", url: "https://builder.aws/content/eng", language: "en" },
        { sourceId: "builder-center", url: "https://builder.aws/content/es", language: "es" }
      ],
      exclusions: []
    },
    articleReachFacts: {},
    recordings: [
      { videoId: "EngVideo001", language: "en", scope: "attributable", views: 10,
        observedAt: "2026-12-10T12:00:00.000Z" },
      { videoId: "EsZero00001", language: "es", scope: "attributable", views: 0,
        observedAt: "2026-12-10T12:00:00.000Z" },
      ...(includeFullEvent ? [{ videoId: "FullEvent01", language: "es", scope: "full-event", views: 999,
        observedAt: "2026-12-10T12:00:00.000Z" }] : [])
    ],
    ownerInput: {
      status: "read",
      value: {
        schemaVersion: 1,
        observations: [attendance, ...(includeOldAttendance ? [oldAttendance] : [])],
        publicSelection: {
          builderArticleViews: null,
          contentPerformance: [],
          recordingViews: [],
          talkAttendance: [attendance.id, ...(includeOldAttendance ? [oldAttendance.id] : [])]
        },
        effort: []
      }
    }
  };
}

function builderProjectionSnapshot({ authorId = "builder-author-new", scopeId, unit = "views" } = {}) {
  const source = { id: "builder-center", authorId };
  const activeScopeId = manualBuilderArticleViewsScopeFingerprint(source);
  const capturedScopeId = scopeId ?? activeScopeId;
  const report = {
    id: "builder-owner-report",
    scope: {
      id: capturedScopeId, surfaceId: "builder-center", provider: "owner", kind: "observation",
      definitionVersion: 1, timeZone: "UTC", selector: { source: "builder-center", metric: "builder-article-views" }
    },
    sliceKey: "owner/builder-views", observedAt: NOW, collectedAt: NOW,
    periodStart: "2026-01-06", periodEnd: "2026-01-07", status: "complete", rows: [],
    observations: ["en", "es"].map((language, index) => ({
      id: `builder-owner:${language}`, metric: "builder-article-views", language, value: index ? 0 : 21,
      originalValue: index ? 0 : 21, unit, periodStart: "2026-01-06", periodEnd: null,
      observedAt: NOW, provenance: { source: "owner", scopeId: capturedScopeId }, coverage: "complete"
    }))
  };
  return {
    now: NOW,
    configuration: { schemaVersion: 15, sources: [source], audienceReach: { builderAuthority: "private", recordings: [] },
      articleInventory: { publications: [], exclusions: [] } },
    reports: [report], observations: [],
    selections: report.observations.map((observation) => ({ observationId: observation.id, purpose: "public-reach" }))
  };
}

function publisher() {
  assert.equal(measurementLoadError, undefined,
    "Phase 3 requires infra/audience-measurements.cjs; a missing module is an expected red feature failure");
  assert.equal(typeof measurements?.publishAudienceMeasurements, "function",
    "Phase 3 exports publishAudienceMeasurements");
  return measurements.publishAudienceMeasurements;
}

function makeS3({ body, putMode = "normal", putBody, readBody } = {}) {
  let storedBody = body;
  let putAttempted = false;
  const calls = [];
  const s3 = {
    async send(command) {
      const input = command?.input ?? {};
      const name = command?.constructor?.name ?? "";
      if (input.Bucket !== BUCKET || input.Key !== KEY) {
        throw new Error(`unexpected public destination ${input.Bucket}/${input.Key}`);
      }
      calls.push({ name, input: { ...input } });
      if (/GetObjectCommand/.test(name)) {
        if (storedBody === undefined) throw noSuchKey();
        return { Body: { transformToString: async () => putAttempted && readBody !== undefined
          ? readBody : storedBody } };
      }
      if (/PutObjectCommand/.test(name)) {
        const intended = typeof input.Body === "string"
          ? input.Body : Buffer.from(input.Body ?? "").toString("utf8");
        putAttempted = true;
        if (putMode === "fail-before-apply") throw s3Error();
        if (putMode === "wrong-readback") {
          // The write response is lost and the subsequent GET is inconsistent,
          // while the previously served object remains intact.
          throw s3Error("write response lost before applying object");
        }
        storedBody = putMode === "apply-then-throw" ? intended : (putBody ?? intended);
        if (putMode === "apply-then-throw") throw s3Error("lost Put response");
        return { ETag: '"synthetic-etag"' };
      }
      throw new Error(`unexpected S3 command ${name}`);
    }
  };
  return {
    s3,
    calls,
    get body() { return storedBody; }
  };
}

function readSnapshot(snapshot) {
  let reads = 0;
  return {
    readSnapshot: async () => {
      reads += 1;
      return structuredClone(snapshot);
    },
    get reads() { return reads; }
  };
}

function parseBody(harness) {
  assert.equal(typeof harness.body, "string", "the publisher stores a JSON body");
  return JSON.parse(harness.body);
}

function row(snapshot, format, language, period = "total") {
  return snapshot.groups.contentReach.results.find((candidate) =>
    candidate.format === format && candidate.language === language && candidate.period === period);
}

test("phase 3 publishes the supported public groups from one Aurora snapshot", async () => {
  const publishAudienceMeasurements = publisher();
  const snapshot = fixtureSnapshot();
  const harness = makeS3();
  const reader = readSnapshot(snapshot);

  await publishAudienceMeasurements({ ...reader, ...harness,
    bucket: BUCKET, key: KEY, now: NOW });
  assert.equal(reader.reads, 1, "the public projection uses one transaction-consistent snapshot");

  const calls = harness.calls.map(({ name }) => name);
  assert.ok(calls.includes("PutObjectCommand"), "initial publication writes the destination");
  const put = harness.calls.find(({ name }) => name === "PutObjectCommand")?.input;
  assert.ok(put, "the fake observed a PutObject command");
  assert.equal(put.Bucket, BUCKET);
  assert.equal(put.Key, KEY);
  assert.equal(put.ContentType, "application/json");
  const metadata = Object.fromEntries(Object.entries(put.Metadata ?? {}).map(([name, value]) => [
    name.toLowerCase().replaceAll("_", "-"), String(value)
  ]));
  assert.equal(metadata["data-revision"] ?? metadata.datarevision, String(DATA_REVISION));
  assert.equal(metadata["config-revision"] ?? metadata.configrevision, CONFIG_REVISION);
  const bodyBytes = typeof put.Body === "string" ? put.Body : Buffer.from(put.Body ?? "");
  const bodyHash = createHash("sha256").update(bodyBytes).digest("hex");
  assert.equal(metadata.sha256 ?? metadata["content-sha256"] ?? metadata["body-sha256"] ?? metadata.bodysha256, bodyHash,
    "object metadata identifies the exact public bytes");

  const publicSnapshot = parseBody(harness);
  assert.deepEqual(Object.keys(publicSnapshot).sort(), ["groups", "schemaVersion"]);
  assert.equal(publicSnapshot.schemaVersion, 1);
  assert.deepEqual(Object.keys(publicSnapshot.groups).sort(), ["builderArticleViews", "contentReach", "talks", "videos"]);
  assert.deepEqual(publicSnapshot.groups.builderArticleViews, snapshot.groups.builderArticleViews);
  assert.deepEqual(publicSnapshot.groups.talks, snapshot.groups.talks,
    "an existing valid public count family survives the Aurora projection unchanged");
  const reach = publicSnapshot.groups.contentReach;
  assert.equal(reach.definitionVersion, 2);
  assert.equal(reach.results.length, 72, "EN, ES and Both contain four formats over six periods");
  assert.deepEqual(new Set(reach.results.map(({ format }) => format)),
    new Set(["articles", "recordings", "attendance", "all"]));
  assert.deepEqual(new Set(reach.results.map(({ language }) => language)), new Set(["en", "es", "all"]));
  assert.deepEqual(new Set(reach.results.map(({ unit }) => unit)),
    new Set(["views", "attendances", "views-and-attendances"]));

  assert.equal(row(publicSnapshot, "articles", "en").value, 7);
  assert.equal(row(publicSnapshot, "articles", "es").value, 5);
  assert.equal(row(publicSnapshot, "articles", "all").value, 12);
  assert.equal(row(publicSnapshot, "recordings", "en").value, 10);
  assert.equal(row(publicSnapshot, "recordings", "es").value, 0,
    "a reported zero remains a measured zero");
  assert.equal(row(publicSnapshot, "attendance", "all").value, 12,
    "one attendance receipt for two deliveries is counted once");
  assert.equal(row(publicSnapshot, "all", "all").value, 34,
    "the combined total adds article views, recording views and grouped attendance once");

  const body = harness.body;
  for (const privateValue of PRIVATE_CANARIES) {
    assert.equal(body.includes(privateValue), false, `public bytes omit ${privateValue}`);
  }
  assert.equal(body.includes("deliveryIds"), false, "public bytes omit attendance delivery identities");
  assert.equal(body.includes("videoId"), false, "public bytes omit recording identities");
});

test("the public article group removes Simple AWS promotions without losing web copies, email articles, or private analytics", () => {
  const snapshot = fixtureSnapshot({ privateCanary: false });
  const caylentSource = { id: "caylent", acquisition: "manual", language: "en", selector: {} };
  const builderSource = { id: "builder-center", acquisition: "manual", language: "en", selector: {} };
  const simpleSource = { id: "simple-aws", acquisition: "automatic", language: "en",
    selector: { publicationId: "fixture-publication" } };
  snapshot.configuration.sources = [caylentSource, builderSource, simpleSource];
  snapshot.configuration.articleInventory = { publications: [], exclusions: [] };
  const rows = [
    { id: "web-edition", sourceId: "simple-aws", title: "Linked edition", language: "en",
      publishedAt: "2025-01-01", url: "https://newsletter.simpleaws.dev/p/linked-edition", channel: "web",
      newsletterPromotions: [{ promotionId: "promotion-email" }] },
    { id: "promotion-email", sourceId: "simple-aws", title: "Email: Linked edition", language: "en",
      publishedAt: "2025-01-02", url: null, channel: "email" },
    { id: "email-article", sourceId: "simple-aws", title: "Data Loss, Replication and Disaster Recovery on AWS", language: "en",
      publishedAt: "2023-09-01", url: null, channel: "email", policy: "include" },
    { id: "nonarticle", sourceId: "simple-aws", title: "Christmas AWS Made Simple and Fun", language: "en",
      publishedAt: "2023-12-23", url: null, channel: "email" },
    { id: "same-channel", sourceId: "simple-aws", title: "Christmas AWS Made Simple and Fun", language: "en",
      publishedAt: "2023-12-24", url: "https://newsletter.simpleaws.dev/p/christmas", channel: "both" },
    { id: "new-notice", sourceId: "simple-aws", title: "This week in AWS", language: "en",
      publishedAt: "2025-01-03", url: null, channel: "email", policy: "automatic" }
  ];
  snapshot.catalog = { sources: snapshot.configuration.sources, publications: rows, references: {} };
  const privateObservation = {
    id: "private-simple-aws-observation", metric: "content-performance", publicationId: "web-edition",
    sourceId: "simple-aws", language: "en", value: 7, originalValue: 7, unit: "article-views",
    periodStart: "2025-01-01", periodEnd: "2025-01-02", observedAt: NOW, coverage: "complete",
    provenance: { sourceId: "simple-aws", contentId: rows[0].url, measure: "article-views" }
  };
  snapshot.reports = [{ id: "private-simple-aws-report",
    scope: { id: "s".repeat(64), surfaceId: "simple-aws", provider: "owner", kind: "observation",
      definitionVersion: 1, timeZone: "UTC", selector: {} }, observedAt: NOW, status: "complete",
    observations: [privateObservation] }];
  snapshot.selections = [{ observationId: privateObservation.id, purpose: "content-performance" }];

  const projected = buildConfirmedPublicSnapshot(snapshot);
  assert.deepEqual(projected.groups.articles.counts, { all: 3, en: 3, es: 0 });
  const simpleCopies = projected.groups.articles.records.flatMap(({ publications }) => publications)
    .filter(({ sourceId }) => sourceId === "simple-aws");
  assert.deepEqual(simpleCopies.map(({ title, url }) => [title, url]), [
    ["Linked edition", rows[0].url],
    ["Data Loss, Replication and Disaster Recovery on AWS", null],
    ["Christmas AWS Made Simple and Fun", rows[4].url]
  ]);
  assert.ok(projected.ownerInput.value.observations.some(({ id }) => id === privateObservation.id),
    "private content-performance selection remains available after public catalog classification");
  const publicSnapshot = projectConfirmedMeasurementSnapshot(snapshot, { now: new Date(NOW) });
  assert.deepEqual(publicSnapshot.groups.articles.counts, { all: 3, en: 3, es: 0 },
    "the normal public projection carries the classified article count");
});

test("phase 3 preserves known subtotals while marking failed or incomplete coverage partial", async () => {
  const publishAudienceMeasurements = publisher();
  const harness = makeS3();
  const reader = readSnapshot(fixtureSnapshot());
  await publishAudienceMeasurements({ ...reader, ...harness,
    bucket: BUCKET, key: KEY, now: NOW });
  assert.equal(reader.reads, 1);
  const publicSnapshot = parseBody(harness);

  assert.equal(row(publicSnapshot, "recordings", "en").coverage, "partial",
    "a missing compatible recording fact does not become zero");
  assert.equal(row(publicSnapshot, "recordings", "en").value, 10);
  assert.equal(row(publicSnapshot, "attendance", "all").coverage, "partial",
    "an unobserved eligible delivery leaves grouped attendance partial");
  assert.equal(row(publicSnapshot, "attendance", "all").value, 12);
  assert.equal(row(publicSnapshot, "all", "all").coverage, "partial",
    "known combined totals remain visible with an explicit coverage limit");
});

test("phase 3 accepts a lost Put only after exact readback and never replaces the served body on failure", async () => {
  const publishAudienceMeasurements = publisher();
  const initialSnapshot = fixtureSnapshot();
  const initial = makeS3();
  const initialReader = readSnapshot(initialSnapshot);
  await publishAudienceMeasurements({ ...initialReader, ...initial,
    bucket: BUCKET, key: KEY, now: NOW });
  assert.equal(initialReader.reads, 1);
  const previousBody = initial.body;

  const lostPut = makeS3({ body: previousBody, putMode: "apply-then-throw" });
  const lostReader = readSnapshot(fixtureSnapshot({ builderViews: { all: 13, en: 8, es: 5 } }));
  await publishAudienceMeasurements({ ...lostReader,
    ...lostPut, bucket: BUCKET, key: KEY, now: NOW });
  assert.equal(lostReader.reads, 1);
  assert.ok(lostPut.calls.some(({ name }) => name === "GetObjectCommand"),
    "a lost Put is resolved by reading the exact destination body");
  assert.notEqual(lostPut.body, previousBody, "an applied but unanswered Put is accepted after exact readback");
  assert.equal(row(parseBody(lostPut), "articles", "all").value, 13);

  for (const putMode of ["wrong-readback", "fail-before-apply"]) {
    const failed = makeS3({ body: previousBody, putMode,
      ...(putMode === "wrong-readback" ? { readBody: '{"wrong":"snapshot"}' } : {}) });
    const failedReader = readSnapshot(fixtureSnapshot({ builderViews: { all: 99, en: 60, es: 39 } }));
    await assert.rejects(
      () => publishAudienceMeasurements({ ...failedReader,
        ...failed, bucket: BUCKET, key: KEY, now: NOW }),
      (error) => /write|publish|S3|OUTPUT/i.test(`${error.code ?? ""} ${error.message}`),
      `${putMode} is not reported as a confirmed publication`
    );
    assert.equal(failedReader.reads, 1);
    assert.ok(failed.calls.some(({ name }) => name === "GetObjectCommand"),
      `${putMode} attempts readback at the exact destination`);
    assert.equal(failed.body, previousBody, `${putMode} leaves the previously served body intact`);
  }
});

test("phase 3 recomputes the current transaction after a failed publication instead of retrying stale bytes", async () => {
  const publishAudienceMeasurements = publisher();
  let current = fixtureSnapshot({ builderViews: { all: 12, en: 7, es: 5 } });
  const failed = makeS3({ putMode: "fail-before-apply" });
  const failedReader = readSnapshot(current);
  await assert.rejects(
    () => publishAudienceMeasurements({ ...failedReader, ...failed,
      bucket: BUCKET, key: KEY, now: NOW }),
    (error) => /write|publish|S3|OUTPUT/i.test(`${error.code ?? ""} ${error.message}`)
  );

  current = fixtureSnapshot({ dataRevision: DATA_REVISION + 1,
    builderViews: { all: 22, en: 11, es: 11 } });
  const recovered = makeS3({ body: undefined });
  const recoveredReader = readSnapshot(current);
  await publishAudienceMeasurements({ ...recoveredReader, ...recovered,
    bucket: BUCKET, key: KEY, now: NOW });
  assert.equal(failedReader.reads, 1);
  assert.equal(recoveredReader.reads, 1);
  const body = parseBody(recovered);
  assert.equal(row(body, "articles", "all").value, 22,
    "recovery reads and projects the new confirmed snapshot");
  const recoveredPut = recovered.calls.find(({ name }) => name === "PutObjectCommand")?.input;
  const recoveredMetadata = Object.fromEntries(Object.entries(recoveredPut?.Metadata ?? {}).map(([name, value]) => [
    name.toLowerCase().replaceAll("_", "-"), String(value)
  ]));
  assert.equal(recoveredMetadata["data-revision"] ?? recoveredMetadata.datarevision, String(DATA_REVISION + 1));
});

test("phase 3 keeps full-event recording context separate and does not reuse lifetime facts in finite windows", async () => {
  const publishAudienceMeasurements = publisher();
  const harness = makeS3();
  const reader = readSnapshot(fixtureSnapshot({ includeFullEvent: true, includeOldAttendance: true }));
  await publishAudienceMeasurements({ ...reader, ...harness, bucket: BUCKET, key: KEY, now: NOW });
  assert.equal(reader.reads, 1);
  const publicSnapshot = parseBody(harness);
  const reach = publicSnapshot.groups.contentReach;

  assert.deepEqual(reach.eventRecordings, [{
    language: "es", views: 999, coverage: "complete", observedAt: "2026-12-10T12:00:00.000Z"
  }], "full-event views remain context, not attributable recording reach");
  assert.equal(row(publicSnapshot, "recordings", "es").value, 0,
    "full-event views are not added to attributable Spanish recordings");
  assert.equal(row(publicSnapshot, "articles", "all", "7d").value, null,
    "recorded-total Builder views do not become a seven-day value");
  assert.equal(row(publicSnapshot, "recordings", "all", "7d").value, null,
    "lifetime recording facts do not become a seven-day value");
  assert.equal(row(publicSnapshot, "attendance", "all", "7d").value, 12,
    "finite attendance excludes the old delivery but keeps the in-window group once");
  assert.equal(row(publicSnapshot, "attendance", "all", "total").value, 111,
    "the recorded total retains the separately selected old attendance");
});

test("phase 3 rejects a private field on a supported public family before writing", async () => {
  const publishAudienceMeasurements = publisher();
  const forged = makeS3();
  await assert.rejects(
    () => publishAudienceMeasurements({ ...readSnapshot(fixtureSnapshot({ forgedGroup: true })), ...forged,
      bucket: BUCKET, key: KEY, now: NOW }),
    (error) => /schema|invalid|public|group/i.test(`${error.code ?? ""} ${error.message}`),
    "a forged field on a supplied public group fails closed before publication"
  );
  assert.equal(forged.calls.some(({ name }) => name === "PutObjectCommand"), false);
});

test("phase 3 rejects a nested private field through the canonical public validator", async () => {
  const publishAudienceMeasurements = publisher();
  const forged = makeS3();
  const snapshot = fixtureSnapshot();
  snapshot.groups.talks.sources = snapshot.groups.talks.sources.map((source) => ({
    ...source,
    privateEvidence: "must-be-rejected"
  }));
  await assert.rejects(
    () => publishAudienceMeasurements({ ...readSnapshot(snapshot), ...forged,
      bucket: BUCKET, key: KEY, now: NOW }),
    (error) => /schema|invalid|public|group/i.test(`${error.code ?? ""} ${error.message}`),
    "nested private data on a supported family fails closed before publication"
  );
  assert.equal(forged.calls.some(({ name }) => name === "PutObjectCommand"), false);
});

test("phase 3 withdraws Builder views instead of retaining a legacy group", async () => {
  const publishAudienceMeasurements = publisher();
  const harness = makeS3();
  const snapshot = fixtureSnapshot({ privateCanary: false });
  snapshot.configuration.audienceReach.builderAuthority = "private";
  snapshot.ownerInput.value.publicSelection.builderArticleViews = null;
  await publishAudienceMeasurements({ ...readSnapshot(snapshot), ...harness,
    bucket: BUCKET, key: KEY, now: NOW });
  const publicSnapshot = parseBody(harness);
  assert.equal(Object.hasOwn(publicSnapshot.groups, "builderArticleViews"), false,
    "an explicit owner withdrawal omits stale Builder bytes");
});

test("phase 3 rejects a precomputed-only snapshot before any public write", async () => {
  const publishAudienceMeasurements = publisher();
  const harness = makeS3();
  const complete = fixtureSnapshot();
  const publicGroups = measurements.projectPublicSnapshot(complete, { now: NOW }).groups;
  const partial = {
    dataRevision: complete.dataRevision,
    configRevision: complete.configRevision,
    groups: publicGroups
  };
  await assert.rejects(
    () => publishAudienceMeasurements({ ...readSnapshot(partial), ...harness,
      bucket: BUCKET, key: KEY, now: NOW }),
    (error) => /projection|snapshot|content reach|invalid/i.test(`${error.code ?? ""} ${error.message}`),
    "precomputed public groups cannot stand in for the confirmed candidate snapshot"
  );
  assert.equal(harness.calls.some(({ name }) => name === "PutObjectCommand"), false,
    "partial candidate validation fails before S3 publication");
});

test("phase 3 excludes aggregates from an obsolete directory property", () => {
  const snapshot = fixtureSnapshot();
  snapshot.configuration.directoryAnalytics = {
    id: "donde-aprendo-aws", propertyId: "new", hostname: "example.com", language: "es"
  };
  const report = (propertyId, views, revision, unit = "views") => ({
    scope: { id: "a".repeat(64), surfaceId: "donde-aprendo-aws", kind: "directory-views",
      selector: { propertyId, hostname: "example.com" } },
    periodStart: "2026-12-01", periodEnd: "2026-12-12", observedAt: NOW, revision,
      observations: [{ id: propertyId, value: views, unit, period: "total", provenance: { source: "current-state" } }]
  });
  const obsolete = report("old", 987, 9);
  snapshot.reports = [obsolete];
  assert.equal(buildConfirmedPublicSnapshot(snapshot).groups.directoryViews, undefined);
  snapshot.reports = [report("new", 987, 9, "USD")];
  assert.equal(buildConfirmedPublicSnapshot(snapshot).groups.directoryViews, undefined,
    "an active directory observation with a non-view unit is not published");
  snapshot.reports.push(report("new", 123, 1));
  assert.equal(buildConfirmedPublicSnapshot(snapshot).groups.directoryViews.records.total.views, 123);
});

test("unsupported GA4 observation definitions stay out of the public projection", () => {
  const snapshot = fixtureSnapshot();
  snapshot.configuration.directoryAnalytics = {
    id: "donde-aprendo-aws", propertyId: "12345", hostname: "dondeaprendoaws.com", language: "es", timeZone: "UTC"
  };
  snapshot.configuration.audienceHistory = {
    "donde-aprendo-aws": { ga4: snapshot.configuration.directoryAnalytics }
  };
  snapshot.reports = [{ id: "unsupported-directory", observedAt: NOW, periodStart: "2026-01-01", periodEnd: "2026-01-02",
    sliceKey: "total", scope: { id: "a".repeat(64), surfaceId: "donde-aprendo-aws", provider: "ga4", kind: "observation",
      definitionVersion: 2, timeZone: "UTC", selector: snapshot.configuration.directoryAnalytics },
    status: "complete", observations: [{ id: "unsupported-directory-row", metric: "directory-views", value: 123,
      unit: "views", period: "total", coverage: "complete", language: "es" }] }];
  assert.equal(buildConfirmedPublicSnapshot(snapshot).groups.directoryViews, undefined);
});

test("GA4 public projection compares the active population semantically", () => {
  const snapshot = fixtureSnapshot();
  const active = { id: "donde-aprendo-aws", propertyId: "12345", hostname: "dondeaprendoaws.com", language: "es", timeZone: "UTC" };
  snapshot.configuration.directoryAnalytics = active;
  snapshot.configuration.audienceHistory = { "donde-aprendo-aws": { ga4: active } };
  const report = (selector, scopeChanges = {}) => ({ id: "directory-ga4", observedAt: NOW, periodStart: "2026-01-01", periodEnd: "2026-01-02",
    sliceKey: "total", scope: { id: "b".repeat(64), surfaceId: "donde-aprendo-aws", provider: "ga4", kind: "observation",
      definitionVersion: 1, timeZone: "UTC", selector, ...scopeChanges }, status: "complete",
    observations: [{ id: "directory-ga4-row", metric: "directory-views", value: 123, unit: "views", period: "total", coverage: "complete", language: "es" }] });
  const admitted = normalizeScope({ surfaceId: "donde-aprendo-aws", provider: "ga4", kind: "observation", definitionVersion: 1,
    timeZone: "UTC", selector: { propertyId: "12345", hostname: "dondeaprendoaws.com", language: "es", timeZone: "Etc/UTC" } });
  snapshot.reports = [report(admitted.selector, { id: admitted.id, timeZone: admitted.timeZone })];
  assert.equal(buildConfirmedPublicSnapshot(snapshot).groups.directoryViews.records.total.views, 123);
  snapshot.reports = [report({ propertyId: "12345", hostname: "dondeaprendoaws.com", timeZone: "UTC" })];
  assert.equal(buildConfirmedPublicSnapshot(snapshot).groups.directoryViews, undefined,
    "an omitted captured language cannot be filled from configuration metadata");
  snapshot.reports = [report({ propertyId: "12345", hostname: "dondeaprendoaws.com", language: "en", timeZone: "UTC" })];
  assert.equal(buildConfirmedPublicSnapshot(snapshot).groups.directoryViews, undefined,
    "a captured language filter cannot be replaced by the configured language");
  snapshot.reports = [report({ propertyId: "12345", hostname: "dondeaprendoaws.com", language: "es", pathFilter: "/other/*", timeZone: "UTC" })];
  assert.equal(buildConfirmedPublicSnapshot(snapshot).groups.directoryViews, undefined,
    "an unknown captured filter remains part of the population identity");
  snapshot.reports = [report({ propertyId: "12345", hostname: "dondeaprendoaws.com", language: "es", timeZone: "America/New_York" })];
  assert.equal(buildConfirmedPublicSnapshot(snapshot).groups.directoryViews, undefined,
    "a distinct captured timezone is not equivalent to the configured population");
  snapshot.reports = [report({ propertyId: "12345", hostname: "dondeaprendoaws.com", language: "es", timeZone: "UTC" }, { compatibility: "incompatible" })];
  assert.equal(buildConfirmedPublicSnapshot(snapshot).groups.directoryViews, undefined);
});

test("public article reach keeps a dated URL witness and does not inherit a current URL", () => {
  const snapshot = fixtureSnapshot({ privateCanary: false });
  snapshot.articleReachFacts = null;
  const oldUrl = "https://dondeaprendoaws.com/blog/old-route";
  const currentUrl = "https://dondeaprendoaws.com/blog/current-route";
  snapshot.configuration.sources = [{ id: "donde-aprendo-aws", language: "es", selector: {} }];
  snapshot.configuration.articleInventory = { publications: [{ sourceId: "donde-aprendo-aws", title: "Reused route", publishedAt: "2026-01-01", url: currentUrl, language: "es" }], exclusions: [] };
  snapshot.catalog = {
    sources: snapshot.configuration.sources,
    publications: [{ id: "pub-reused", sourceId: "donde-aprendo-aws", title: "Reused route", publishedAt: "2026-01-01", url: currentUrl, language: "es" }],
    publicationPaths: [{ surfaceId: "donde-aprendo-aws", path: "/blog/old-route", publicationId: "pub-reused",
      validStart: "2026-01-01", validEnd: "2026-02-01", provenance: { type: "archive", url: oldUrl }, revision: 2 }],
    references: {}
  };
  snapshot.reports = [{ id: "reach-reused", observedAt: NOW, periodStart: "2026-01-01", periodEnd: "2026-01-02", sliceKey: "current",
    scope: { id: "r".repeat(64), surfaceId: "donde-aprendo-aws", provider: "owner", kind: "article-reach", definitionVersion: 1, timeZone: "UTC", selector: {} },
    observations: [{ id: "reach-reused-fact", metric: "article-views", subjectKey: "pub-reused", publicationId: "pub-reused", value: 8, unit: "views",
      observedAt: NOW, provenance: { family: "articleReachFacts", period: "current" }, coverage: "complete" }] }];
  const projected = buildConfirmedPublicSnapshot(snapshot);
  assert.deepEqual(projected.articleReachFacts.donde.records, [{ url: oldUrl, views: 8 }]);
  assert.notEqual(projected.articleReachFacts.donde.records[0].url, currentUrl);
});

test("phase 3 keeps the latest subscriber snapshot when an older slice is revised", () => {
  const snapshot = fixtureSnapshot();
  const selector = { publicationId: "publication", language: "en" };
  snapshot.configuration.newsletter = selector;
  const report = (day, activeSubscriptions, revision) => ({
    scope: { surfaceId: "simple-aws", kind: "subscriptionStock", selector },
    observedAt: `${day}T12:00:00.000Z`, revision,
    rows: [{ date: day, activeSubscriptions }]
  });
  snapshot.reports = [report("2026-12-10", 70, 1), report("2026-11-10", 40, 2)];
  assert.equal(buildConfirmedPublicSnapshot(snapshot).groups.newsletter.subscribers, 70);
});

test("phase 3 excludes a selected Builder pair captured for a previous author", () => {
  const previousScopeId = manualBuilderArticleViewsScopeFingerprint({ id: "builder-center", authorId: "builder-author-old" });
  const snapshot = builderProjectionSnapshot({ scopeId: previousScopeId });
  const input = buildConfirmedPublicSnapshot(snapshot);
  assert.equal(input.ownerInput.value.publicSelection.builderArticleViews, null,
    "a selected observation from the previous Builder owner is not rebound to the active scope");
  assert.deepEqual(input.ownerInput.value.observations, []);
});

test("phase 3 does not map a Builder observation with an attendance unit to public views", () => {
  const input = buildConfirmedPublicSnapshot(builderProjectionSnapshot({ unit: "attendees" }));
  assert.equal(input.ownerInput.value.publicSelection.builderArticleViews, null,
    "invalid units fail closed at the public mapping boundary");
  assert.deepEqual(input.ownerInput.value.observations, []);
});

test("the SQL projection admits configured automated YouTube rows while retaining manual recording selection semantics", () => {
  const snapshot = fixtureSnapshot({ privateCanary: false });
  const automatedReport = {
    id: "youtube-automated-report",
    scope: {
      id: "y".repeat(64), surfaceId: "youtube", provider: "youtube", kind: "recordings",
      definitionVersion: 1, timeZone: "UTC", selector: { legacyScopeId: "old-youtube-scope" },
      compatibility: "incompatible"
    },
    observedAt: "2026-12-11T12:00:00.000Z", status: "complete", rows: [], observations: [
      { id: "youtube-eng-1", metric: "recording-views", recordingId: "EngVideo001", value: 10,
        unit: "views", observedAt: "2026-12-11T12:00:00.000Z", coverage: "complete",
        provenance: { source: "youtube", videoId: "EngVideo001", scope: "attributable", language: "en" } },
      { id: "youtube-eng-2", metric: "recording-views", recordingId: "EngVideo002", value: 42,
        unit: "views", observedAt: "2026-12-11T12:00:00.000Z", coverage: "complete",
        provenance: { source: "youtube", videoId: "EngVideo002", scope: "attributable", language: "en" } }
    ]
  };
  // An explicit owner selection remains valid and wins only when it is newer
  // than the automated fact for the same recording.
  const manualReport = {
    id: "youtube-manual-report",
    scope: { id: "m".repeat(64), surfaceId: "owner", provider: "owner", kind: "observation",
      definitionVersion: 1, timeZone: "UTC", selector: {} },
    observedAt: "2026-12-12T12:00:00.000Z", status: "complete", rows: [], observations: [
      { id: "manual-eng-1", metric: "recording-views", recordingId: "EngVideo001", value: 11,
        unit: "views", observedAt: "2026-12-12T12:00:00.000Z", coverage: "complete",
        provenance: { source: "owner", videoId: "EngVideo001", scope: "attributable", language: "en" } }
    ]
  };
  snapshot.reports = [automatedReport, manualReport];
  snapshot.observations = [];
  snapshot.selections = [{ observationId: "manual-eng-1", purpose: "recording-views" }];

  const confirmed = buildConfirmedPublicSnapshot(snapshot);
  // This fixture has no catalog inventory because the test isolates recording
  // admission. Retain its already-valid public groups while exercising the
  // canonical confirmed projection.
  confirmed.groups = snapshot.groups;
  const projected = measurements.projectPublicSnapshot(confirmed, { now: NOW });
  const total = projected.groups.contentReach.results.find(({ format, language, period }) =>
    format === "recordings" && language === "en" && period === "total");
  assert.equal(total.value, 53, "the newer manual fact replaces EngVideo001 and the automated EngVideo002 remains");
  assert.equal(total.coverage, "complete", "the configured English recording population is fully measured");
  const spanish = projected.groups.contentReach.results.find(({ format, language, period }) =>
    format === "recordings" && language === "es" && period === "total");
  assert.equal(spanish.coverage, "unavailable", "an unmeasured configured language remains unknown, not zero");
  assert.deepEqual(projected.groups.videos.languages.en.other, { count: 2, measured: 2, views: 53 },
    "automated rows contribute to video statistics without a public_selection row");
  assert.equal(JSON.stringify(projected).includes("youtube-eng-1"), false,
    "private observation identifiers do not enter the public projection");
});

test('selected publication metrics survive URL succession and obey current exclusion',async()=>{
 const {projectConfirmedMeasurementSnapshot}=await import('../infra/audience-measurement-projection.mjs');
 const x=builderProjectionSnapshot();
 delete x.configuration.articleInventory;
 const dev={id:'dev-community',acquisition:'manual',language:'en',selector:{username:'guille'}};
 x.configuration.sources.unshift({id:'caylent',acquisition:'manual',language:'en',selector:{}});
 x.configuration.sources.push(dev);
 const a={id:'pub-a',sourceId:'dev-community',providerId:'123',title:'A',language:'en',publishedAt:'2026-01-01',url:'https://dev.to/guille/a',channel:'web',presence:'present',policy:'include'};
 x.catalog={sources:x.configuration.sources,publications:[a],references:{}};
 const observation={id:'obs-a',metric:'content-performance',publicationId:'pub-a',subjectKey:'pub-a|article-views',language:'en',value:23,originalValue:23,unit:'article-views',periodStart:'2026-01-01',periodEnd:'2026-02-01',observedAt:'2026-02-02T12:00:00.000Z',coverage:'complete',provenance:{sourceId:'dev-community',contentId:'https://dev.to/guille/a',measure:'article-views'}};
 x.reports.push({id:'owner-dev',scope:{surfaceId:'dev-community',provider:'owner',kind:'observation',definitionVersion:1,timeZone:'UTC',selector:{}},sliceKey:'owner-dev',observedAt:observation.observedAt,periodStart:observation.periodStart,periodEnd:observation.periodEnd,status:'complete',observations:[observation]});
 x.selections.push({observationId:'obs-a',purpose:'content-performance'});
 const project=()=>projectConfirmedMeasurementSnapshot(x,{now:new Date(NOW)});
 const contribution=(value,source)=>value.groups.contentReach.results.find(r=>r.format==='articles'&&r.language==='en'&&r.period==='total').contributions.find(r=>r.sourceId===source)?.views??null;
 const before=project();assert.equal(contribution(before,'dev-community'),23);assert.equal(contribution(before,'builder-center'),21);
 x.catalog.publicationPaths=[{surfaceId:'dev-community',path:'/guille/a',publicationId:'pub-a',validStart:'2026-01-02',validEnd:'2026-02-01',provenance:{type:'archive',url:a.url}}];
 assert.equal(contribution(project(),'dev-community'),23,'independent piece observation does not change when daily route ownership changes');
 a.url='https://dev.to/guille/renamed-a';
 assert.equal(contribution(project(),'dev-community'),23,'permanent publication identity survives URL correction');
 a.language='es';assert.equal(contribution(project(),'dev-community'),23,'native observation language survives a current catalog language correction');a.language='en';
 observation.correctionSet=true;observation.correctedValue=11;assert.equal(contribution(project(),'dev-community'),11,'the selected native observation changes only through its own correction');observation.correctionSet=false;observation.correctedValue=null;
 x.catalog.publications.push({...a,id:'pub-b',providerId:'456',title:'B',url:'https://dev.to/guille/a'});
 a.policy='exclude';
 x.configuration.articleInventory={publications:[{...a,policy:'include'}],exclusions:[]};
 const excluded=project();assert.equal(contribution(excluded,'dev-community'),null,'old URL assigned to another piece must not revive excluded A');assert.equal(contribution(excluded,'builder-center'),21);
 assert.equal(observation.provenance.contentId,'https://dev.to/guille/a','projection does not rewrite stored evidence');
});

test('incompatible manual definitions are not summed as one complete publication', async () => {
  const { projectConfirmedMeasurementSnapshot } = await import('../infra/audience-measurement-projection.mjs');
  const snapshot = builderProjectionSnapshot();
  delete snapshot.configuration.articleInventory;
  snapshot.configuration.sources.unshift({ id: 'caylent', acquisition: 'manual', language: 'en', selector: {} });
  const dev = { id: 'dev-community', acquisition: 'manual', language: 'en', selector: { username: 'guille' } };
  snapshot.configuration.sources.push(dev);
  const publication = {
    id: 'dev-definition-publication', sourceId: 'dev-community', providerId: 'dev-definition-1',
    title: 'Definition boundary', language: 'en', publishedAt: '2026-01-01',
    url: 'https://dev.to/guille/definition-boundary', channel: 'web', presence: 'present', policy: 'include'
  };
  snapshot.catalog = { sources: snapshot.configuration.sources, publications: [publication], references: {} };
  const first = {
    id: 'dev-definition-first', metric: 'content-performance', publicationId: publication.id,
    subjectKey: `${publication.id}|article-views`, language: 'en', value: 10, originalValue: 10,
    unit: 'article-views', periodStart: '2026-11-01', periodEnd: '2026-11-11',
    observedAt: '2026-11-12T12:00:00.000Z', coverage: 'complete',
    source: 'DEV dashboard cumulative before migration',
    provenance: { sourceId: 'dev-community', contentId: publication.url, measure: 'article-views' }
  };
  const second = {
    ...first, id: 'dev-definition-second', value: 20, originalValue: 20,
    periodStart: '2026-11-11', periodEnd: '2026-11-21',
    observedAt: '2026-11-22T12:00:00.000Z',
    source: 'DEV dashboard cumulative after migration'
  };
  snapshot.reports.push(
    { id: 'dev-definition-report-1', scope: { id: 'dev-definition-same', surfaceId: 'dev-community', provider: 'owner', kind: 'observation', definitionVersion: 1, timeZone: 'UTC', selector: { definition: 'dashboard-cumulative' } }, sliceKey: 'dev-definition-1', observedAt: first.observedAt, status: 'complete', observations: [first] },
    { id: 'dev-definition-report-2', scope: { id: 'dev-definition-same', surfaceId: 'dev-community', provider: 'owner', kind: 'observation', definitionVersion: 1, timeZone: 'UTC', selector: { definition: 'dashboard-cumulative' } }, sliceKey: 'dev-definition-2', observedAt: second.observedAt, status: 'complete', observations: [second] }
  );
  snapshot.selections.push(
    { observationId: first.id, purpose: 'content-performance' },
    { observationId: second.id, purpose: 'content-performance' }
  );
  const projected = projectConfirmedMeasurementSnapshot(snapshot, { now: new Date(NOW) });
  const contribution = projected.groups.contentReach.results.find(({ format, language, period }) =>
    format === 'articles' && language === 'en' && period === 'total').contributions.find(({ sourceId }) => sourceId === 'dev-community');
  assert.equal(contribution.views, 20);
  assert.equal(contribution.partial, true);
});

test('automatic Cloudy counters obey an exclusion after the catalog URL changes',async()=>{
 const {default:acquisition}=await import('../infra/audience-measurement-acquisition.cjs');
 const {projectConfirmedMeasurementSnapshot}=await import('../infra/audience-measurement-projection.mjs');
 const x=builderProjectionSnapshot();delete x.configuration.articleInventory;
 x.configuration.sources.unshift({id:'caylent',acquisition:'manual',language:'en',selector:{}});
 const source={id:'cloudy-things',acquisition:'manual',language:'en',selector:{authorName:'Guillermo Ojeda'}};x.configuration.sources.push(source);
 const urls=['https://blog.guilleojeda.com/original-a','https://blog.guilleojeda.com/control-b'];
 const pubs=urls.map((url,i)=>({id:'cloudy-'+i,sourceId:'cloudy-things',providerId:url,title:'Cloudy '+i,language:'en',publishedAt:'2025-01-01',url,channel:'web',presence:'present',policy:'include'}));
 x.catalog={sources:x.configuration.sources,publications:pubs,references:{}};
 const report=await acquisition.acquireReport({surfaceId:'cloudy-things',provider:'hashnode',kind:'counterSnapshot',definitionVersion:1,timeZone:'UTC',selector:{authorName:'Guillermo Ojeda',language:'en'}},'2026-12',{env:{},now:new Date(NOW),fetch:async()=>new Response(JSON.stringify({data:{user:{username:'GuilleOjeda',name:'Guillermo Ojeda',posts:{edges:urls.map((url,i)=>({node:{title:'Cloudy '+i,url,publishedAt:'2025-01-01T00:00:00.000Z',views:i?7:23}})),pageInfo:{hasNextPage:false,endCursor:null}}}}}),{status:200,headers:{'content-type':'application/json'}})});
 x.reports.push(report);
 const views=()=>projectConfirmedMeasurementSnapshot(x,{now:new Date(NOW)}).groups.contentReach.results.find(r=>r.format==='articles'&&r.language==='en'&&r.period==='total').contributions.find(r=>r.sourceId==='cloudy-things').views;
 assert.equal(views(),30);pubs[0].url='https://blog.guilleojeda.com/renamed-a';assert.equal(views(),30);
 pubs[0].policy='exclude';assert.equal(views(),7,'only excluded permanent A is removed; included automatic B remains');
});

test("subscriber snapshots cannot be replaced by later period totals", () => {
  const snapshot = fixtureSnapshot();
  const selector = { publicationId: "publication", language: "en" };
  snapshot.configuration.newsletter = selector;
  snapshot.reports = [{ scope: { surfaceId: "simple-aws", kind: "subscriptionStock", selector },
    observedAt: NOW, observations: ["snapshot", "period"].map((basis, index) => ({
      id: "stock-" + index, metric: "newsletter-subscribers", unit: "subscribers", basis,
      observedAt: index ? NOW : "2026-11-01T00:00:00.000Z", value: index ? 7 : 100
    })) }];
  assert.equal(buildConfirmedPublicSnapshot(snapshot).groups.newsletter.subscribers, 100);
});

test("Cloudy snapshot excludes later period counts with the same unit", () => {
  const snapshot = builderProjectionSnapshot();
  const url = "https://blog.guilleojeda.com/one";
  const selector = {authorName:"Guillermo Ojeda",language:"en"};
  snapshot.configuration.sources.push({id:"cloudy-things",acquisition:"manual",language:"en",selector});
  snapshot.reports.push({scope:{surfaceId:"cloudy-things",kind:"counterSnapshot",selector},observedAt:NOW,
    observations:["snapshot","period"].map((basis,index)=>({
      id:"views-"+index, metric:"article-views",unit:"views",basis,subjectKey:url,
      observedAt:index?NOW:"2026-11-01T00:00:00.000Z",value:index?7:100
    }))});
  const facts=buildConfirmedPublicSnapshot(snapshot).articleReachFacts;
  assert.equal(facts.cloudy.records[0].views,100);
  assert.equal(facts.cloudy.complete,true);
  snapshot.reports.at(-1).observations[0].coverage = "partial";
  assert.equal(buildConfirmedPublicSnapshot(snapshot).articleReachFacts.cloudy.complete,false);
});

test("a delayed stock import keeps the original day when the provider supplied no capture time", () => {
  const snapshot = fixtureSnapshot();
  const selector = { publicationId: "publication", language: "en" };
  snapshot.configuration.newsletter = selector;
  const stock = { metric: "newsletter-subscribers", unit: "subscribers", basis: "snapshot" };
  snapshot.reports = [{ scope: { surfaceId: "simple-aws", kind: "subscriptionStock", selector },
    observedAt: NOW, observations: [
      { ...stock, id: "recent", asOf: "2026-11-10T10:00:00.000Z", observedAt: "2026-11-10T10:00:00.000Z", value: 70 },
      { ...stock, id: "late", asOf: null, periodStart: "2026-11-01", observedAt: NOW, value: 140 }
    ] }];
  assert.equal(buildConfirmedPublicSnapshot(snapshot).groups.newsletter.subscribers, 70);
});

test("a new public GA4 report keeps each observation's actual window across monthly refreshes", () => {
  const snapshot = builderProjectionSnapshot();
  const selector = {id:"simple-aws", propertyId:"123", hostname:"example.org", timeZone:"UTC", articlePathPattern:"/p/.*"};
  snapshot.configuration.analytics = selector;
  snapshot.configuration.audienceHistory = {"simple-aws":{ga4:{...selector,articlePathPattern:undefined}}};
  function report(id, date, revision, value, propertyId = "123") {
    const observedAt = date + "T12:00:00.000Z";
    return { id, observedAt, revision, periodStart:"2026-12-01",periodEnd:"2026-12-17",
      scope:{surfaceId:"simple-aws",provider:"ga4",kind:"articleViews",selector:{...selector,propertyId},timeZone:"UTC",definitionVersion:1},
      observations:[{id,metric:"article-views",value,unit:"views",basis:"period",observedAt,
        periodStart:"2026-12-07",periodEnd:"2026-12-14",
        provenance:{family:"articleViews",source:"google",period:"7d",scopeId:"f".repeat(64)}}]};
  }
  snapshot.reports.push(report("older","2026-12-15",9,44),report("fresh","2026-12-16",1,39),report("wrong","2026-12-17",10,100,"999"));
  const record = buildConfirmedPublicSnapshot(snapshot).groups.articleViews.records["7d"];
  assert.equal(record.views,39);
  assert.equal(record.startDate,"2026-12-07");
  assert.equal(record.endDate,"2026-12-13");
});

test("article freshness follows the oldest confirmed source and ignores later failed attempts", () => {
  const snapshot = builderProjectionSnapshot();
  const sources = ["donde-aprendo-aws", "aws-for-engineers"].map((id, index) =>
    ({ id, acquisition: "automatic", language: index ? "en" : "es", selector: {} }));
  const lastSuccess = {};
  snapshot.catalog = { sources, lastSuccess, publications: [{
    id: "pub-article", sourceId: sources[0].id, title: "AWS", language: "es",
    url: "https://dondeaprendoaws.com/blog/aws/", publishedAt: "2025-01-01",
    channel: "web", presence: "present", policy: "include"
  }] };
  snapshot.configuration.sources = sources;
  const cutoff = () => buildConfirmedPublicSnapshot(snapshot).groups.articles.collectedAt;
  const initial = cutoff();
  for (const { id, acquisition, language, selector } of sources) {
    lastSuccess[id] = { complete: true, at: "2026-12-14T13:00:00.000Z",
      selectorFingerprint: createHash("sha256").update(JSON.stringify({ acquisition, language, selector })).digest("hex") };
  }
  assert.equal(cutoff(), "2026-12-14T13:00:00.000Z");
  lastSuccess[sources[0].id].at = "2026-12-15T13:00:00.000Z";
  assert.equal(cutoff(), "2026-12-14T13:00:00.000Z");
  sources[1].selector = { author: "changed" };
  assert.equal(cutoff(), initial);
});

test("reach selects the latest observation for the current set of article paths in either SQL order", () => {
  const snapshot = fixtureSnapshot({ privateCanary: false });
  snapshot.articleReachFacts = null;
  const selector = { id: "donde-aprendo-aws", language: "es", propertyId: "123", hostname: "dondeaprendoaws.com", timeZone: "UTC", recordedSince: "2025-01-01" };
  snapshot.configuration.directoryAnalytics = selector;
  const url = "https://dondeaprendoaws.com/blog/aws/";
  snapshot.configuration.articleInventory = { publications: [{ sourceId: selector.id, url, language: "es" }], exclusions: [] };
  const { directoryArticleViewsScopeFingerprint } = requireFromTest("../infra/audience-content-reach.cjs");
  const report = (day, value, paths = ["/blog/aws", "/blog/aws/"]) => {
    const observedAt = "2026-12-" + day + "T12:00:00.000Z";
    const scopeId = directoryArticleViewsScopeFingerprint(selector, "total", paths);
    return { id: String(value), sliceKey: "total", observedAt, periodStart: "2025-01-01", periodEnd: "2026-12-09",
      scope: { id: String(value), surfaceId: selector.id, provider: "ga4", kind: "article-reach", timeZone: "UTC" },
      observations: [{ metric: "article-views", value, unit: "views", observedAt, provenance: { scopeId, family: "articleReachFacts" } }] };
  };
  snapshot.reports = [report("11", 18665), report("10", 18649), report("12", 99, ["/other"])];
  for (const reports of [snapshot.reports, snapshot.reports.slice().reverse()]) {
    assert.equal(buildConfirmedPublicSnapshot({ ...snapshot, reports }).articleReachFacts.donde.reports.total.views, 18665);
  }
});

test("new editorial configuration advances only editorial inventory and its scope", () => {
  const snapshot = builderProjectionSnapshot();
  const old = "2026-12-10T12:00:00.000Z";
  const applied = "2026-12-17T12:00:00.000Z";
  snapshot.catalog = { references: {
    deliveries: [{ id: "new", kind: "talk", language: "en", status: "delivered",
      delivery: { earliest: "2026-12-16", latest: "2026-12-16" } }],
    books: [{ id: "new-book", language: "es", status: "published" }]
  } };
  snapshot.reports.push(...["talks", "books"].map(family => ({
    observedAt: old, scope: { id: "f".repeat(64), surfaceId: "website-inventory", kind: family + "-count" }
  })));
  assert.equal(buildConfirmedPublicSnapshot(snapshot).groups.talks.counts.all, 0);
  snapshot.configAppliedAt = applied;
  const { talks, books } = buildConfirmedPublicSnapshot(snapshot).groups;
  assert.deepEqual(talks.counts, { all: 1, en: 1, es: 0 });
  assert.equal(talks.occurrences[0].delivery.earliest, "2026-12-16");
  for (const group of [talks, books]) {
    assert.equal(group.collectedAt, applied);
    assert.notEqual(group.scopeId, "f".repeat(64));
  }
});

test("AWS for Engineers requests one continuous range from verified history without changing the private selector", () => {
  const { awsForEngineersAnalytics, supportedGoogleViewRanges } = requireFromTest("../infra/audience-content-reach.cjs");
  const ga4 = Object.freeze({ propertyId: "12345", hostname: "awsforengineers.com", timeZone: "America/Buenos_Aires",
    recordedSince: "2026-11-01", historyRecordedSince: "2025-09-01", backfillSince: "2024-01-22" });
  const selector = awsForEngineersAnalytics({ audienceHistory: { "aws-for-engineers": { ga4 } } });
  const ranges = supportedGoogleViewRanges(selector, Date.parse("2026-12-21T14:00:00Z"));
  assert.equal(ranges.find(r => r.period === "total").startDate, "2024-01-22");
  assert.equal(ranges.find(r => r.period === "12m").startDate, "2025-12-19");
});

test("selected product orders contribute only the latest counter to English and combined lifetime totals", async () => {
  const { projectConfirmedMeasurementSnapshot } = await import("../infra/audience-measurement-projection.mjs");
  const { isValidContentReachGroup } = requireFromTest("../infra/audience-content-reach.cjs");
  const snapshot = builderProjectionSnapshot();
  snapshot.catalog = { references: { books: [{ id: "book", language: "en" }], talks: [] } };
  const project = () => projectConfirmedMeasurementSnapshot(snapshot, { now: new Date(NOW) }).groups.contentReach;
  const before = project();
  const example = { id: "current", metric: "product-orders", subjectKey: "payhip-nodejs", language: "en",
    value: 11, observedAt: NOW, unit: "orders", basis: "cumulative", coverage: "complete" };
  const observations = [
    example,
    { ...example, id: "old", observedAt: "2025-01-01T00:00:00.000Z", value: 9 },
    { ...example, id: "zero", subjectKey: "payhip-jargon", correctionSet: true, correctedValue: 0 },
    { ...example, id: "other", subjectKey: "payhip-deploying", value: 42 },
    { ...example, id: "visits", subjectKey: "payhip-reading-lists", unit: "views" },
    { ...example, id: "retired", subjectKey: "payhip-aws-simple", retired: true },
    { ...example, id: "unknown", subjectKey: "private" }
  ];
  snapshot.reports.push({ id: "orders", scope: { surfaceId: "books", provider: "owner", kind: "observation",
    selector: { source: "payhip", metric: example.metric } }, observations });
  assert.deepEqual(project(), before);
  for (const {id} of observations) snapshot.selections.push({ observationId: id, purpose: "product-orders" });
  const actual = project();
  assert.equal(isValidContentReachGroup(actual), true);
  const find = (format, language, group = actual) => group.results.find(r =>
    r.format === format && r.period === "total" && r.language === language);
  for (const language of ["all", "en", "es"]) {
    const expected = language === "es" ? null : 53;
    assert.equal(find("orders", language).value, expected);
    const old = find("all", language, before).value;
    assert.equal(find("all", language).value, expected === null ? old : old + expected);
  }
  assert.deepEqual(find("orders", "en").contributions.map(r => r.value), [42, 0, 11]);
  assert.deepEqual(actual.results.filter(r => r.period !== "total"), before.results.filter(r => r.period !== "total"));
  find("orders", "en").contributions[0].sales = 33;
  assert.equal(isValidContentReachGroup(actual), false);
});

test("selected social views count each post once and never replace the YouTube counter or inflate inventory", () => {
  const snapshot = fixtureSnapshot({ privateCanary: false });
  snapshot.reports = [];
  snapshot.observations = [];
  snapshot.selections = [];
  const add = (source, id, value, fields = {}) => {
    const metric = "social-video-views";
    snapshot.reports.push({ id, scope: { surfaceId: source, provider: "owner", kind: "observation",
      selector: { source, metric } }, observations: [{ id, metric, recordingId: "EngVideo001", subjectKey: "private-post",
        language: "en", basis: "cumulative", unit: "views", coverage: "complete", observedAt: NOW, value, ...fields }] });
    snapshot.selections.push({ observationId: id, purpose: metric });
  };
  const project = () => measurements.projectPublicSnapshot({ ...buildConfirmedPublicSnapshot(snapshot), groups: snapshot.groups }, { now: NOW });
  const before = project();
  add("instagram", "old", 11, { observedAt: "2025-01-01T00:00:00.000Z" });
  add("instagram", "new", 43);
  add("tiktok", "current", 99, { correctionSet: true, correctedValue: 89 });
  add("tiktok", "zero", 0, { subjectKey: "second-post" });
  add("instagram", "removed", 20, { subjectKey: "gone", retired: true });
  add("tiktok", "unknown", 1337, { recordingId: "Unknown0000", subjectKey: "missing" });
  add("youtube", "unwanted", 500);
  add("instagram", "unselected", 25, { subjectKey: "unselected" });
  snapshot.selections.pop();
  const after = project();
  assert.deepEqual(after.groups.videos, before.groups.videos);
  for (const row of after.groups.contentReach.results) {
    const prior = before.groups.contentReach.results.find(x => x.period === row.period && x.language === row.language && x.format === row.format);
    if (row.period === "total" && row.language !== "es" && ["recordings", "all"].includes(row.format)) {
      assert.equal(row.value, (prior.value ?? 0) + 132);
      assert.deepEqual(row.contributions.filter(x => ["instagram", "tiktok"].includes(x.sourceId)).map(x => x.value), [43,89]);
    } else assert.deepEqual(row, prior);
  }
  assert.ok(!JSON.stringify(after).includes("private-post"));
});

test("Cloudy Things uses GA4 for the current article paths in each window and keeps Hashnode lifetime separate", async () => {
  const { buildArticleReachReports, buildLiveArticleReachRequest } = await import("../infra/audience-article-reach-acquisition.mjs");
  const snapshot = builderProjectionSnapshot();
  const sourceId = "cloudy-things";
  snapshot.configuration.sources.unshift({ id: "caylent", acquisition: "manual", language: "en", selector: {} });
  const selector = { id: sourceId, language: "en", hostname: "blog.guilleojeda.com", propertyId: "123", timeZone: "America/Cordoba" };
  const source = { id: sourceId, acquisition: "automatic", language: "en", selector: { authorName: "Guillermo Ojeda" } };
  snapshot.configuration.sources.push(source);
  snapshot.configuration.audienceHistory = { [sourceId]: { hashnode: true, articleAnalytics: selector } };
  const url = "https://blog.guilleojeda.com/original";
  const publication = { id: "published", sourceId, providerId: url, title: "Cloudy", language: "en",
    publishedAt: "2025-01-01", url, channel: "web", presence: "present", policy: "include" };
  snapshot.catalog = { sources: snapshot.configuration.sources, publications: [publication], references: {} };
  const paths = ["/original", "/original/"];
  const input = { sourceId, selector, paths, now: new Date(NOW), sliceKey: "7d" };
  const { scope, range } = buildLiveArticleReachRequest(input);
  const record = { ...range, scopeId: scope.id, basis: "period", timeZone: selector.timeZone, views: 42,
    qualifications: [], collectedAt: NOW };
  snapshot.reports.push(...buildArticleReachReports({ ...input, provider: { group: { records: { "7d": record } } } }));
  const view = period => projectConfirmedMeasurementSnapshot(snapshot, { now: new Date(NOW) }).groups.contentReach.results
    .find(x => x.period === period && x.language === "en" && x.format === "articles").contributions.find(x => x.sourceId === sourceId)?.value;
  assert.equal(view("7d"), 42);
  assert.equal(view("total"), null);
  publication.url += "-changed";
  assert.equal(view("7d"), null);
});

test("verified daily article and product counts follow the moving window without prorating aggregates", async () => {
  const { projectConfirmedMeasurementSnapshot } = await import("../infra/audience-measurement-projection.mjs");
  const { isValidContentReachGroup } = requireFromTest("../infra/audience-content-reach.cjs");
  const snapshot = builderProjectionSnapshot();
  delete snapshot.configuration.articleInventory;
  snapshot.configuration.sources.unshift({ id: "caylent", acquisition: "manual", language: "en", selector: {} });
  const article = { id: "a1", sourceId: "caylent", providerId: "p1", title: "Article", language: "en",
    publishedAt: "2025-01-01", url: "https://caylent.com/blog/a1", channel: "web", presence: "present", policy: "include" };
  snapshot.catalog = { sources: snapshot.configuration.sources, publications: [article], references: {} };
  function add(id, surfaceId, source, metric, values, fields) {
    const observation = { id, metric, language: "en", value: 15, basis: "period", observedAt: NOW, coverage: "complete",
      periodStart: "2026-12-03", periodEnd: "2026-12-11", ...fields,
      provenance: { source, dailyValues: values, timeZone: "UTC", ...(surfaceId === "caylent" ?
        { measure: "article-views", contentId: article.url } : {}) } };
    snapshot.reports.push({ id: "report-" + id, scope: { surfaceId, provider: "owner", kind: "observation",
      timeZone: "UTC", selector: { source, metric } }, status: "complete", observedAt: NOW, observations: [observation] });
    snapshot.selections.push({ observationId: id, purpose: metric });
    return observation;
  }
  const articleRow = add("a", "caylent", "caylent", "content-performance", [5,1,2,0,0,0,0,7],
    { publicationId: article.id, unit: "article-views" });
  const product = add("b", "books", "payhip", "product-orders", [11,0,0,0,0,0,0,4],
    { subjectKey: "payhip-nodejs", unit: "orders" });
  const project = (now = NOW) => projectConfirmedMeasurementSnapshot(snapshot, { now: new Date(now) }).groups.contentReach;
  const find = (g, period, format, language = "en") => g.results.find(r => r.format === format && r.language === language && r.period === period);
  const cay = (g,p) => find(g,p,"articles").contributions.find(c => c.sourceId === "caylent")?.value;
  const today = project();
  assert.equal(cay(today,"total"),15);
  assert.equal(cay(today,"7d"),8);
  assert.equal(find(today,"7d","orders").value,11);
  assert.equal(find(today,"7d","orders","es").value,null);
  assert.equal(find(today,"total","orders"),undefined);
  assert.equal(isValidContentReachGroup(today),true);
  const tomorrow = project("2026-12-13T12:00:00.000Z");
  assert.equal(cay(tomorrow,"7d"),10);
  assert.equal(find(tomorrow,"7d","orders").value,4);
  assert.equal(find(tomorrow,"30d","orders").coverage,"partial");
  assert.equal(JSON.stringify(tomorrow).includes("dailyValues"),false);
  const later = project("2026-12-21T12:00:00.000Z");
  assert.equal(find(later,"7d","orders"),undefined);
  product.provenance.dailyValues = [15,0,0,0,0,0,0,0];
  assert.equal(find(project("2026-12-13T12:00:00.000Z"),"7d","orders").value,0);
  for (const invalid of [[15], [0,0,0,0,0,0,0,1], [-1,0,0,0,0,0,0,16]]) {
    product.provenance.dailyValues = articleRow.provenance.dailyValues = invalid;
    const result = project();
    assert.equal(find(result,"7d","orders"),undefined);
    assert.equal(cay(result,"7d"),null);
    assert.equal(cay(result,"total"),15);
  }
});
