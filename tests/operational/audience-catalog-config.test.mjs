import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

const enabled = process.env.RUN_AUDIENCE_CATALOG_ACCEPTANCE === "1";
const options = {
  skip: enabled ? false : "Set RUN_AUDIENCE_CATALOG_ACCEPTANCE=1 and use an empty, disposable catalog database",
  timeout: 300_000
};

const firstRevision = "a".repeat(40);
const nextRevision = "b".repeat(40);
const day = "2026-01-03";
const simpleAws = {
  id: "simple-aws",
  acquisition: "automatic",
  language: "en",
  selector: { publicationId: "pub_fixture" }
};
const caylent = {
  id: "caylent", acquisition: "automatic", language: "en",
  selector: { authorId: "fixture-author", apiKey: "fixture-public-builder-key", originality: "original" }
};
const talk = { id: "catalog-talk", title: "AWS delivery" };
const delivery = {
  id: "catalog-delivery", talkId: talk.id, kind: "talk", status: "delivered",
  language: "en", mode: "online", earliest: day, latest: day
};
const activity = { id: "catalog-activity", label: "Write an AWS article", kind: "article" };
const assumption = { id: "catalog-assumption", activityId: activity.id, rate: "0.12" };
const effort = { id: "catalog-effort", activityId: activity.id, hours: "2.25" };

function artifact(revision, previousRevision, selector, references = {}) {
  return {
    revision, previousRevision,
    sources: [{ ...simpleAws, selector: { publicationId: selector } }, caylent],
    references: {
      talks: [], deliveries: [], recordings: [], books: [], courses: [],
      activities: [], assumptions: [], effort: [], ...references
    }
  };
}

test("catalog config and import commit complete revisions and reject partial effects", options, async () => {
  const database = process.env.AUDIENCE_CATALOG_DATABASE ?? "";
  assert.match(database, /^audience_catalog_test_[a-z0-9_]+$/u);
  const { createCatalogDataApi, runCatalog } = await import("../../scripts/audience-catalog.mjs");
  const dataApi = await createCatalogDataApi();
  const independentDataApi = await createCatalogDataApi();
  const run = (command, api = dataApi) => runCatalog(command, { dataApi: api });
  const read = (command) => run(command, independentDataApi);
  const configure = (config, operationId = randomUUID()) => ({
    action: "config", operationId, expectedConfigRevision: config.previousRevision, artifact: config
  });

  await run({ action: "migrate" });
  assert.equal((await read({ action: "status" })).configRevision, null, "run against a newly created database");
  const prior = artifact(firstRevision, null, "pub_prior", {
    talks: [talk], deliveries: [delivery], activities: [activity], assumptions: [assumption], effort: [effort]
  });
  const next = artifact(nextRevision, firstRevision, "pub_next", {
    talks: [{ ...talk, title: "Updated AWS delivery" }], activities: [activity],
    assumptions: [{ ...assumption, rate: "0.19" }], effort: [{ ...effort, hours: "3.5" }]
  });
  await run(configure(prior));

  function assertConfig(status, config) {
    assert.equal(status.configRevision, config.revision);
    assert.deepEqual(
      status.sources.find((source) => source.id === simpleAws.id).selector,
      config.sources[0].selector
    );
    for (const [kind, records] of Object.entries(config.references)) {
      const actual = status.references[kind];
      assert.deepEqual(actual.map(({ id }) => id), records.map(({ id }) => id), kind);
      for (const [index, reference] of records.entries()) {
        for (const [field, value] of Object.entries(reference)) {
          assert.deepEqual(actual[index][field], value, `${kind}/${reference.id}/${field}`);
        }
      }
    }
  }

  function failBeforeCommit(assertPending) {
    let writeCount = 0;
    let interrupted = false;
    return {
      wasInterrupted: () => interrupted,
      call: async (operation, params) => {
        if (operation !== "CommitTransaction" || interrupted || writeCount === 0) {
          const result = await dataApi(operation, params);
          if (params.transactionId && operation === "ExecuteStatement") {
            writeCount += result.numberOfRecordsUpdated ||
              Number(/\b(?:insert\s+into|update\s+\S+\s+set|delete\s+from)\b/iu.test(params.sql ?? ""));
          } else if (params.transactionId && operation === "BatchExecuteStatement") {
            writeCount += result.updateResults?.length ?? 0;
          }
          return result;
        }
        assert.ok(params.transactionId);
        await assertPending();
        interrupted = true;
        // Force an actual PostgreSQL rollback before the caller sends commit.
        try {
          await dataApi("ExecuteStatement", {
            resourceArn: params.resourceArn, secretArn: params.secretArn,
            database, transactionId: params.transactionId, sql: "SELECT 1 / 0"
          });
        } finally {
          await dataApi("RollbackTransaction", params);
        }
        throw new Error("expected PostgreSQL to reject division by zero");
      }
    };
  }

  const before = await read({ action: "status" });
  assertConfig(before, prior);
  const change = configure(next);
  const failedConfig = failBeforeCommit(async () => assertConfig(await read({ action: "status" }), prior));
  await assert.rejects(run(change, failedConfig.call));
  assert.ok(failedConfig.wasInterrupted(), "the error occurred at the actual commit boundary");
  const afterFailure = await read({ action: "status" });
  assertConfig(afterFailure, prior);
  assert.equal(afterFailure.dataRevision, before.dataRevision);

  const applied = await run(change);
  const afterChange = await read({ action: "status" });
  assertConfig(afterChange, next);
  const historic = await read({ action: "status", includeInactiveReferences: true });
  assert.equal(historic.references.deliveries.find(({ id }) => id === delivery.id)?.active, false);
  assert.equal(historic.references.deliveries.find(({ id }) => id === delivery.id)?.talkId, talk.id);
  assert.notEqual(afterChange.dataRevision, before.dataRevision);
  assert.deepEqual(await run(change), applied);
  await assert.rejects(run(configure(prior)));
  await assert.rejects(run(configure({ ...prior, previousRevision: nextRevision })),
    "even quoting the current expected revision cannot reactivate a retired artifact");
  const invalidReference = artifact("e".repeat(40), nextRevision, "pub_invalid", {
    talks: [talk], deliveries: [{ ...delivery, talkId: "nonexistent-talk" }]
  });
  await assert.rejects(run(configure(invalidReference)), "a config with broken reference links cannot become active");
  assertConfig(await read({ action: "status" }), next);
  assert.equal((await read({ action: "status" })).dataRevision, afterChange.dataRevision);

  const importRequest = {
    action: "import", operationId: randomUUID(), expectedConfigRevision: nextRevision,
    cut: {
      at: "2026-01-04T12:00:00.000Z", gitRevision: nextRevision,
      objects: [{ name: "protected-input", sha256: "c".repeat(64) }],
      sourceStatus: {}
    },
    publications: [{
      sourceId: simpleAws.id, providerId: "post_fixture_email", title: "Email edition",
      language: "en", publishedAt: day, url: null, channel: "email", presence: "present", policy: "include"
    }],
    exclusions: []
  };
  const inconsistent = structuredClone(importRequest);
  inconsistent.publications.push({
    ...importRequest.publications[0], title: "Contradictory origin for the same edition"
  });
  await assert.rejects(run(inconsistent));
  assert.deepEqual((await read({ action: "export" })).records, []);
  assert.equal((await read({ action: "status" })).dataRevision, afterChange.dataRevision);

  const assertNoImport = async () => {
    assert.deepEqual((await read({ action: "list" })).publications, []);
    assert.deepEqual((await read({ action: "export" })).records, []);
    assert.equal((await read({ action: "status" })).dataRevision, afterChange.dataRevision);
  };
  const failedImport = failBeforeCommit(assertNoImport);
  await assert.rejects(run(importRequest, failedImport.call));
  assert.ok(failedImport.wasInterrupted());
  await assertNoImport();

  const imported = await run(importRequest);
  const edition = (await read({
    action: "get", sourceId: simpleAws.id, providerId: importRequest.publications[0].providerId
  })).publication;
  assert.equal(edition.title, "Email edition");
  assert.ok(edition.id);
  const exported = await read({ action: "export" });
  assert.deepEqual(exported.counts, { all: 1, en: 1, es: 0 });
  assert.deepEqual(exported.records[0].publications, [{
    sourceId: simpleAws.id, title: edition.title, publishedAt: day, url: null, emailOnly: true
  }]);
  const afterImport = await read({ action: "status" });
  assert.notEqual(afterImport.dataRevision, afterChange.dataRevision);
  assert.deepEqual(await run(importRequest), imported);
  assert.equal((await read({ action: "status" })).dataRevision, afterImport.dataRevision);

  function caylentOrigin(id, slug) {
    return {
      id, published: "published",
      data: {
        url: `/blog/${slug}`, title: `Caylent ${id}`, publishedDate: day,
        authors: [{ author: { id: caylent.selector.authorId } }]
      }
    };
  }
  const a = caylentOrigin("identity-a", "identity-a");
  const b = caylentOrigin("identity-b", "identity-b");
  const unrelated = caylentOrigin("identity-unrelated", "identity-unrelated");
  function discoverCaylent(results, operationId) {
    return runCatalog({ action: "discover", sourceId: caylent.id, operationId }, {
      dataApi,
      now: () => new Date("2026-01-05T12:00:00Z"),
      fetch: async (input) => {
        const url = new URL(String(input));
        assert.equal(url.hostname, "cdn.builder.io");
        assert.equal(url.pathname, "/api/v3/content/blog-post");
        return new Response(JSON.stringify({ results }), { headers: { "Content-Type": "application/json" } });
      }
    });
  }
  const byId = (providerId) => read({ action: "get", sourceId: caylent.id, providerId });
  const byUrl = (slug) => read({ action: "get", sourceId: caylent.id, url: `https://caylent.com/blog/${slug}` });
  await discoverCaylent([a, b], randomUUID());
  const beforeA = await byId(a.id);
  const beforeB = await byId(b.id);
  assert.notEqual(beforeA.publication.id, beforeB.publication.id);
  assert.equal((await byUrl("identity-b")).publication.id, beforeB.publication.id);
  const { counts: beforeCounts, records: beforeRecords } = await read({ action: "export" });
  const collision = { ...a, data: { ...a.data, url: b.data.url } };
  await assert.rejects(discoverCaylent([unrelated, collision], randomUUID()),
    "provider ID A and URL B must reject the association rather than merge the fichas");
  assert.deepEqual(await byId(a.id), beforeA);
  assert.deepEqual(await byId(b.id), beforeB);
  assert.equal((await byUrl("identity-a")).publication.id, beforeA.publication.id);
  assert.equal((await byUrl("identity-b")).publication.id, beforeB.publication.id);
  const { counts: afterCounts, records: afterRecords } = await read({ action: "export" });
  assert.deepEqual(afterCounts, beforeCounts);
  assert.deepEqual(afterRecords, beforeRecords);
  const collisionStatus = (await read({ action: "status" })).sourceStatus[caylent.id];
  assert.equal(collisionStatus.lastAttempt.status, "failed");
  assert.equal(collisionStatus.lastAttempt.code, "identity_collision");
  assert.deepEqual((await read({ action: "list" })).publications.map(row => row.id).sort(),
    [edition.id, beforeA.publication.id, beforeB.publication.id].sort(), "no part of the rejected list is installed");
});
