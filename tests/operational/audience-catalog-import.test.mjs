import assert from "node:assert/strict";
import test from "node:test";

const enabled = process.env.RUN_AUDIENCE_CATALOG_ACCEPTANCE === "1";
const moduleUrl = new URL("../../scripts/audience-catalog.mjs", import.meta.url);
const authorId = "251f1678-ab8f-4f22-afb9-1ee13511c7ee";

function builderArticle(id, title, slug, publishedAt = "2026-12-11T12:00:00.000Z") {
  const articleId = `/content/${id}`;
  return {
    articleId, uri: `${articleId}/${slug}`, title, status: "LIVE", locale: "en",
    author: { creatorId: authorId, alias: "guilleojeda" }, lastPublishedAt: Date.parse(publishedAt),
  };
}

function response(value, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
}

function receipt(result, operationId) {
  assert.ok(result?.receipt && typeof result.receipt === "object", "mutation must return a receipt");
  assert.equal(result.receipt.operationId, operationId);
  return result.receipt;
}

function pathCore(row) {
  return {
    surfaceId: row.surfaceId, path: row.path, publicationId: row.publicationId,
    validStart: row.validStart ?? null, validEnd: row.validEnd ?? null,
  };
}

function pathCores(rows) {
  return (rows ?? []).map(pathCore).sort((left, right) =>
    JSON.stringify(left).localeCompare(JSON.stringify(right)));
}

test("F6 article catalog keeps publication_path history through import, correction, discovery, conflict, concurrency, and replay", {
  skip: enabled ? false : "Set RUN_AUDIENCE_CATALOG_ACCEPTANCE=1 for the operator run",
  timeout: 15 * 60 * 1000,
}, async (t) => {
  assert.match(process.env.AUDIENCE_CATALOG_DATABASE ?? "", /^audience_catalog_test_[a-z0-9_]+$/u);
  const module = await import(`${moduleUrl.href}?f6=${Date.now()}`);
  assert.equal(typeof module.runCatalog, "function", "the catalog JSON CLI is the acceptance interface");
  const dataApi = await module.createCatalogDataApi(process.env);
  const readApi = await module.createCatalogDataApi(process.env);
  const run = (command, api = dataApi, options = {}) => module.runCatalog(command, { dataApi: api, ...options });
  const read = (command) => run(command, readApi);
  const mutate = async (command, api = dataApi, options = {}) => {
    const result = await run(command, api, options);
    receipt(result, command.operationId);
    return result;
  };

  const configRevision = "6".repeat(40);
  const articleSource = { id: "f6-articles", acquisition: "manual", language: "en", selector: {} };
  const otherSource = { id: "f6-other-site", acquisition: "manual", language: "en", selector: {} };
  const builderSource = { id: "builder-center", acquisition: "automatic", selector: { authorId } };
  const configure = {
    action: "config", operationId: "f6-config", expectedConfigRevision: null,
    artifact: {
      revision: configRevision, previousRevision: null,
      sources: [articleSource, otherSource, builderSource,
        { id: "simple-aws", acquisition: "automatic", language: "en", selector: { publicationId: "pub_fixture" } }],
      references: { talks: [], deliveries: [], recordings: [], books: [], courses: [], activities: [], assumptions: [], effort: [] },
    },
  };
  await run({ action: "migrate" });
  await mutate(configure);

  await t.test("import records finite and uncertain route ownership without merging publication IDs", async () => {
    const first = {
      id: "f6-piece-a", sourceId: articleSource.id, providerId: "f6-provider-a", title: "Shared route first edition",
      language: "en", publishedAt: "2026-01-01", url: "https://articles.example.test/blog/shared", channel: "web",
    };
    const evidence = { type: "deployment-manifest", reference: "f6-catalog-cut" };
    const firstPaths = [
      { surfaceId: articleSource.id, path: "/blog/shared", publicationId: first.id, validStart: "2026-01-01", validEnd: "2026-02-01",
        provenance: evidence },
      { surfaceId: articleSource.id, path: "/blog/unresolved", publicationId: first.id, validStart: null, validEnd: null,
        provenance: { type: "pending-route", reference: "f6-unresolved" } },
    ];
    const otherCopy = {
      id: "f6-piece-other", sourceId: otherSource.id, providerId: "f6-provider-other", title: "Other surface same path",
      language: "en", publishedAt: "2026-01-01", url: "https://other.example.test/blog/shared", channel: "web",
    };
    const otherPath = { surfaceId: otherSource.id, path: "/blog/shared", publicationId: otherCopy.id,
      validStart: "2026-01-01", validEnd: "2026-02-01", provenance: evidence };
    const command = {
      action: "import", operationId: "f6-import-first", expectedConfigRevision: configRevision,
      cut: {
        gitRevision: configRevision, at: "2026-02-01T12:00:00.000Z",
        objects: [{ name: "catalog-manifest", sha256: "a".repeat(64), key: "catalog.json", bucket: "candidate" }],
        sourceStatus: {},
      },
      publications: [first, otherCopy], publicationPaths: [...firstPaths, otherPath],
    };
    await mutate(command);
    const saved = (await read({ action: "get", id: first.id })).publication;
    assert.ok(Array.isArray(saved.publicationPaths) && saved.publicationPaths.length >= firstPaths.length,
      "get must expose nonempty publication_path rows");
    assert.deepEqual(pathCores(saved.publicationPaths), pathCores(firstPaths),
      "get must expose finite, uncertain and evidence-linked path ownership from the same catalog identity");
    assert.ok(saved.publicationPaths.some((row) => row.provenance?.reference === evidence.reference),
      "a dated route must retain its evidence reference");
    const savedOther = (await read({ action: "get", id: otherCopy.id })).publication;
    assert.deepEqual(pathCores(savedOther.publicationPaths), pathCores([otherPath]),
      "the same path on another surface must retain a separate publication identity");

  });

  await t.test("provider path references stay source-scoped and exact IDs win", async () => {
    const providerA = {
      id: "f6-provider-scope-a-id", sourceId: articleSource.id, providerId: "f6-shared-provider", title: "Provider scoped article A",
      language: "en", publishedAt: "2026-04-01", url: "https://articles.example.test/blog/provider-scope", channel: "web",
    };
    const providerB = {
      id: "f6-provider-scope-b-id", sourceId: otherSource.id, providerId: "f6-shared-provider", title: "Provider scoped article B",
      language: "en", publishedAt: "2026-04-01", url: "https://other.example.test/blog/provider-scope", channel: "web",
    };
    const evidence = { type: "deployment-manifest", reference: "f6-provider-scope" };
    const paths = [
      { surfaceId: providerA.sourceId, path: "/blog/provider-scope", publicationId: providerA.providerId,
        validStart: "2026-04-01", validEnd: "2026-05-01", provenance: evidence },
      { surfaceId: providerB.sourceId, path: "/blog/provider-scope", publicationId: providerB.providerId,
        validStart: "2026-04-01", validEnd: "2026-05-01", provenance: evidence },
    ];
    await mutate({ action: "import", operationId: "f6-provider-scope-reversed", expectedConfigRevision: configRevision,
      publications: [providerB, providerA], publicationPaths: [paths[1], paths[0]] });
    assert.equal((await read({ action: "get", id: providerA.id })).publication.publicationPaths[0].surfaceId, articleSource.id);
    assert.equal((await read({ action: "get", id: providerB.id })).publication.publicationPaths[0].surfaceId, otherSource.id);

    const refreshed = { ...providerA, url: "https://articles.example.test/blog/provider-scope-refreshed" };
    await mutate({ action: "import", operationId: "f6-provider-scope-refreshed-url", expectedConfigRevision: configRevision,
      publications: [refreshed, providerB], publicationPaths: [{ surfaceId: refreshed.sourceId,
        path: "/blog/provider-scope-refreshed", publicationId: refreshed.url,
        validStart: "2026-05-01", validEnd: "2026-06-01", provenance: evidence }] });
    const savedRefresh = (await read({ action: "get", id: providerA.id })).publication;
    assert.equal(savedRefresh.url, refreshed.url, "a stored publication must retain its newly imported URL");
    assert.ok(savedRefresh.publicationPaths.some((row) => row.path === "/blog/provider-scope-refreshed" && row.publicationId === providerA.id),
      "a path may reference the new URL without stale stored metadata hiding it");

    const globalA = { id: "f6-provider-scope-global-id", sourceId: articleSource.id, providerId: "f6-provider-scope-global-a",
      title: "Global ID article A", language: "en", publishedAt: "2026-05-01", url: "https://articles.example.test/blog/global-id", channel: "web" };
    const globalB = { id: "f6-provider-scope-global-b", sourceId: otherSource.id, providerId: globalA.id,
      title: "Global ID article B", language: "en", publishedAt: "2026-05-01", url: "https://other.example.test/blog/global-id", channel: "web" };
    const globalIdPaths = [
      { surfaceId: globalA.sourceId, path: "/blog/global-id", publicationId: globalA.providerId,
        validStart: "2026-05-01", validEnd: "2026-06-01", provenance: { ...evidence, reference: "f6-provider-scope-global-a" } },
      { surfaceId: globalB.sourceId, path: "/blog/global-id", publicationId: globalB.id,
        validStart: "2026-05-01", validEnd: "2026-06-01", provenance: { ...evidence, reference: "f6-provider-scope-global-b" } },
    ];
    await mutate({ action: "import", operationId: "f6-provider-scope-global-ids", expectedConfigRevision: configRevision,
      publications: [globalB, globalA], publicationPaths: [globalIdPaths[1], globalIdPaths[0]] });
    const exactIdPaths = [
      { surfaceId: globalA.sourceId, path: "/blog/global-id-exact", publicationId: globalA.id,
        validStart: "2026-06-01", validEnd: "2026-07-01", provenance: { ...evidence, reference: "f6-provider-scope-exact-a" } },
      { surfaceId: globalB.sourceId, path: "/blog/global-id-exact", publicationId: globalB.id,
        validStart: "2026-06-01", validEnd: "2026-07-01", provenance: { ...evidence, reference: "f6-provider-scope-exact-b" } },
    ];
    await mutate({ action: "import", operationId: "f6-provider-scope-exact-ids", expectedConfigRevision: configRevision,
      publications: [], publicationPaths: [exactIdPaths[1], exactIdPaths[0]] });
    for (const publication of [globalA, globalB]) {
      const saved = (await read({ action: "get", id: publication.id })).publication;
      assert.ok(saved.publicationPaths.some((row) => row.path === "/blog/global-id-exact" && row.publicationId === publication.id));
    }

    const before = await read({ action: "status" });
    const beforeForeign = (await read({ action: "get", id: globalB.id })).publication;
    await assert.rejects(() => run({ action: "import", operationId: "f6-provider-scope-foreign-id", expectedConfigRevision: configRevision,
      publications: [], publicationPaths: [{ surfaceId: globalB.sourceId, path: "/blog/provider-scope-foreign",
        publicationId: globalA.id, validStart: "2026-07-01", validEnd: "2026-08-01", provenance: { ...evidence, reference: "f6-provider-scope-foreign" } }] }),
    (error) => error?.code === "publication_surface_mismatch");
    assert.equal((await read({ action: "status" })).dataRevision, before.dataRevision,
      "a foreign global ID must roll back the whole path import and receipt");
    const afterForeign = (await read({ action: "get", id: globalB.id })).publication;
    assert.deepEqual(pathCores(afterForeign.publicationPaths), pathCores(beforeForeign.publicationPaths));
    await assert.rejects(() => read({ action: "get", sourceId: globalB.sourceId, path: "/blog/provider-scope-foreign" }),
      (error) => /not.?found|missing|publication/i.test(error.code ?? ""));
  });

  await t.test("proven route succession changes the current key but rejects unproven overlap", async () => {
    const evidence = { type: "deployment-manifest", reference: "f6-succession-cut" };
    const first = {
      id: "f6-successor-a", sourceId: articleSource.id, providerId: "f6-successor-provider-a", title: "First route owner",
      language: "en", publishedAt: "2026-01-01", url: "https://articles.example.test/blog/succession", channel: "web",
    };
    await mutate({ action: "import", operationId: "f6-import-successor-a", expectedConfigRevision: configRevision,
      publications: [first], publicationPaths: [{ surfaceId: articleSource.id, path: "/blog/succession",
        publicationId: first.id, validStart: "2026-01-01", validEnd: "2026-02-01", provenance: evidence }] });
    const second = { ...first, id: "f6-successor-b", providerId: "f6-successor-provider-b", title: "Successor route owner",
      publishedAt: "2026-02-01" };
    await mutate({ action: "import", operationId: "f6-import-successor-b", expectedConfigRevision: configRevision,
      publications: [second], publicationPaths: [{ surfaceId: articleSource.id, path: "/blog/succession",
        publicationId: second.id, validStart: "2026-02-01", validEnd: "2026-03-01", provenance: evidence }] });
    assert.notEqual((await read({ action: "get", id: first.id })).publication.id,
      (await read({ action: "get", id: second.id })).publication.id);
    assert.equal((await read({ action: "get", sourceId: articleSource.id, url: first.url })).publication.id, second.id);
    const { reconcileAudienceCatalogCut } = await import("../../scripts/build-audience-catalog-cut.mjs");
    const readOwners = async () => (await read({ action: "list" })).publications.filter(row => [first.id, second.id].includes(row.id));
    const owners = await readOwners();
    assert.equal(owners.length, 2);
    assert.deepEqual(reconcileAudienceCatalogCut(owners, await readOwners()).differences, []);
    await assert.rejects(() => run({ action: "import", operationId: "f6-import-successor-overlap", expectedConfigRevision: configRevision,
      publications: [{ ...second, id: "f6-successor-c", providerId: "f6-successor-provider-c", title: "Unproven reuse" }],
      publicationPaths: [{ surfaceId: articleSource.id, path: "/blog/succession", publicationId: "f6-successor-c",
        validStart: "2026-01-15", validEnd: "2026-02-15", provenance: evidence }] }),
    (error) => /conflict|overlap|succession|identity/i.test(error.code ?? ""));
    await assert.rejects(() => read({ action: "get", id: "f6-successor-c" }),
      (error) => /not.?found|missing|publication/i.test(error.code ?? ""));
  });

  await t.test("conflicting path claims are rejected as one import", async () => {
    const first = { id: "f6-conflict-a", sourceId: articleSource.id, providerId: "f6-conflict-provider-a",
      title: "Conflict path A", language: "en", publishedAt: "2026-01-01",
      url: "https://articles.example.test/blog/conflict-a", channel: "web" };
    const second = { id: "f6-conflict-b", sourceId: articleSource.id, providerId: "f6-conflict-provider-b",
      title: "Conflict path B", language: "en", publishedAt: "2026-01-02",
      url: "https://articles.example.test/blog/conflict-b", channel: "web" };
    const path = { surfaceId: articleSource.id, path: "/blog/conflict", validStart: "2026-01-01", validEnd: "2026-02-01",
      provenance: { type: "deployment-manifest", reference: "f6-conflict-cut" } };
    await assert.rejects(() => run({ action: "import", operationId: "f6-import-path-conflict", expectedConfigRevision: configRevision,
      publications: [first, second], publicationPaths: [{ ...path, publicationId: first.id }, { ...path, publicationId: second.id }] }),
    (error) => /conflict|overlap|identity/i.test(error.code ?? ""),
    "the same route interval cannot be attributed to two publications");
    await assert.rejects(() => read({ action: "get", id: first.id }),
      (error) => /not.?found|missing|publication/i.test(error.code ?? ""));
    await assert.rejects(() => read({ action: "get", id: second.id }),
      (error) => /not.?found|missing|publication/i.test(error.code ?? ""));
  });

  await t.test("corrections retain route evidence", async () => {
    const correctionPublication = {
      id: "f6-correction-piece", sourceId: articleSource.id, providerId: "f6-correction-provider",
      title: "Correction source title", language: "en", publishedAt: "2026-01-01",
      url: "https://articles.example.test/blog/correction", channel: "web",
    };
    await mutate({ action: "import", operationId: "f6-import-correction", expectedConfigRevision: configRevision,
      publications: [correctionPublication], publicationPaths: [{ surfaceId: articleSource.id, path: "/blog/correction",
        publicationId: correctionPublication.id, validStart: "2026-01-01", validEnd: null,
        provenance: { type: "deployment-manifest", reference: "f6-correction-cut" } }] });
    const before = (await read({ action: "get", id: correctionPublication.id })).publication;
    const correctionEvidence = { source: "owner", reference: "f6-correction" };
    await mutate({ action: "edit", operationId: "f6-correct-title", id: before.id, expectedRevision: before.revision,
      provenance: correctionEvidence, changes: { title: "Corrected article title", publishedAt: "2026-01-02" } });
    const corrected = (await read({ action: "get", id: before.id })).publication;
    assert.equal(corrected.title, "Corrected article title");
    assert.equal(corrected.publishedAt, "2026-01-02");
    assert.deepEqual(corrected.correction?.provenance, correctionEvidence,
      "a dated correction must retain its evidence reference");
    assert.deepEqual(pathCores(corrected.publicationPaths), pathCores(before.publicationPaths),
      "a metadata correction must not rewrite or drop publication_path history");
    await mutate({ action: "edit", operationId: "f6-clear-title", id: before.id, expectedRevision: corrected.revision,
      provenance: correctionEvidence, changes: {}, clear: ["title", "publishedAt"] });
    const restored = (await read({ action: "get", id: before.id })).publication;
    assert.equal(restored.title, before.title);
    assert.equal(restored.publishedAt, before.publishedAt);
    assert.deepEqual(pathCores(restored.publicationPaths), pathCores(before.publicationPaths));

  });

  await t.test("concurrent corrections use one publication revision", async () => {
    const publication = {
      id: "f6-concurrent-piece", sourceId: articleSource.id, providerId: "f6-concurrent-provider",
      title: "Concurrent source title", language: "en", publishedAt: "2026-01-01",
      url: "https://articles.example.test/blog/concurrent", channel: "web",
    };
    await mutate({ action: "import", operationId: "f6-import-concurrent", expectedConfigRevision: configRevision,
      publications: [publication], publicationPaths: [{ surfaceId: articleSource.id, path: "/blog/concurrent",
        publicationId: publication.id, validStart: "2026-01-01", validEnd: null,
        provenance: { type: "deployment-manifest", reference: "f6-concurrent-cut" } }] });
    const before = (await read({ action: "get", id: publication.id })).publication;
    const first = run({ action: "edit", operationId: "f6-concurrent-a", id: before.id, expectedRevision: before.revision,
      provenance: { source: "owner", reference: "f6-concurrent-a" }, changes: { title: "Concurrent correction A" } });
    const second = run({ action: "edit", operationId: "f6-concurrent-b", id: before.id, expectedRevision: before.revision,
      provenance: { source: "owner", reference: "f6-concurrent-b" }, changes: { title: "Concurrent correction B" } });
    const outcomes = await Promise.allSettled([first, second]);
    assert.equal(outcomes.filter((item) => item.status === "fulfilled").length, 1,
      "concurrent edits against one publication revision must commit only one intent");
    assert.equal(outcomes.filter((item) => item.status === "rejected").length, 1,
      "the losing edit must report a revision conflict");
    const final = (await read({ action: "get", id: before.id })).publication;
    assert.match(final.title, /^Concurrent correction [AB]$/u);
    assert.deepEqual(pathCores(final.publicationPaths), pathCores(before.publicationPaths));
  });

  await t.test("discovery uses the same identity and route history", async () => {
    const pages = new Map();
    pages.set("", { articles: [builderArticle("f6-discovered", "Discovered article", "f6-discovered")], resultsSize: 1 });
    const fetch = async (input) => {
      const url = new URL(String(input));
      assert.equal(url.hostname, "api.builder.aws.com");
      assert.match(url.pathname, /^\/cs\/v2\/articles\/user\//u);
      return response(pages.get(url.searchParams.get("cursor") ?? "") ?? { articles: [], resultsSize: 0 });
    };
    const discoverCommand = { action: "discover", operationId: "f6-discover", sourceId: builderSource.id };
    const discovered = await run(discoverCommand, dataApi, { fetch });
    receipt(discovered, discoverCommand.operationId);
    assert.ok(discovered.imported >= 1, "discovery must commit provider publications through the catalog import path");
    const saved = (await read({ action: "get", sourceId: builderSource.id, providerId: "/content/f6-discovered" })).publication;
    assert.equal(saved.id, (await read({ action: "get", sourceId: builderSource.id, url: "https://builder.aws.com/content/f6-discovered/f6-discovered" })).publication.id,
      "provider ID and URL discovery must resolve the same publication identity");
    assert.ok(Array.isArray(saved.publicationPaths) && saved.publicationPaths.length > 0,
      "discovery must emit nonempty path history through the catalog interface");
    assert.ok(saved.publicationPaths.some(row => row.publicationId === saved.id &&
      row.path === "/content/f6-discovered/f6-discovered" && row.validStart == null && row.validEnd == null),
    "a single listing cannot establish continuous ownership");

  });

  await t.test("an import replay returns one receipt and one data revision", async () => {
    const replayCommand = {
      action: "import", operationId: "f6-replay-import", expectedConfigRevision: configRevision,
      publications: [{ id: "f6-replay", sourceId: otherSource.id, providerId: "f6-replay-provider", title: "Replay once",
        language: "en", publishedAt: "2026-03-01", url: "https://other.example.test/replay", channel: "web" }],
      publicationPaths: [{ surfaceId: otherSource.id, path: "/replay", publicationId: "f6-replay", validStart: "2026-03-01", validEnd: null,
        provenance: { type: "owner-record", reference: "f6-replay" } }],
    };
    const before = (await read({ action: "status" })).dataRevision;
    const applied = await mutate(replayCommand);
    const replayed = await mutate(replayCommand);
    assert.deepEqual(replayed, applied, "repeating an import after an uncertain response must return the original receipt");
    assert.equal((await read({ action: "status" })).dataRevision, before + 1,
      "an idempotent import replay must not advance the catalog revision twice");
  });

  await t.test("F7 promotion corrections are atomic, exclusive, replayable and reversible without a URL", async () => {
    const publication = (id, channel) => ({
      id, channel, sourceId: "simple-aws", providerId: "post_" + id, url: null,
      publishedAt: "2026-01-02T12:00:00.000Z", language: "en", title: "Same day and title",
    });
    const [a, b, send, other] = ["f7-a", "f7-b", "f7-send", "f7-other"];
    const command = (operationId, newsletterPromotions, publications = []) => ({
      action: "import", operationId, expectedConfigRevision: configRevision,
      publications, publicationPaths: [], newsletterPromotions,
    });
    const link = (publicationId, promotionId, expectedRevision, reference) => ({
      publicationId, promotionId, expectedRevision, provenance: { type: "edition-archive", reference },
    });
    const links = async id => (await read({ action: "get", id })).publication.newsletterPromotions;
    const revision = async () => (await read({ action: "status" })).dataRevision;
    await mutate(command("f7-base", [], [
      publication(a, "web"), publication(b, "web"), publication(send, "email"), publication(other, "email"),
    ]));
    const exportedSends = async () => (await read({ action: "export" })).records
      .flatMap(row => row.publications).filter(item => item.sourceId === "simple-aws" && item.emailOnly);
    assert.deepEqual(await exportedSends(), [], "unreviewed sends remain private before linking");
    const before = await revision();
    const assign = command("f7-assign", [link(a, send, 0, "archive-a"), link(a, other, 0, "archive-second")]);
    const applied = await mutate(assign);
    assert.deepEqual(await mutate(assign), applied);
    assert.equal(await revision(), before + 1);
    const original = await links(a);
    assert.ok(Array.isArray(original), "get must include the verified promotion relationships");
    assert.deepEqual(original.map(row => [row.publicationId, row.promotionId, row.provenance.reference]).sort(),
      [[a, other, "archive-second"], [a, send, "archive-a"]]);
    assert.deepEqual(await links(b), []);
    const version = id => original.find(row => row.promotionId === id).revision;
    assert.ok([send, other].every(id => Number.isSafeInteger(version(id)) && version(id) > 0));
    const move = link(b, send, version(send), "corrected-archive");
    await assert.rejects(run(command("f7-stale-batch", [move, link(b, other, 0, "stale-archive")])),
      error => /conflict|stale/i.test(error.code));
    assert.equal(await revision(), before + 1);
    assert.deepEqual(await links(a), original);
    assert.deepEqual(await links(b), []);
    const fix = command("f7-fix", [move]);
    const fixed = await mutate(fix);
    assert.deepEqual(await mutate(fix), fixed);
    assert.deepEqual(await mutate(assign), applied, "late replay must not restore the old association");
    assert.equal(await revision(), before + 2);
    assert.deepEqual(await links(a), original.filter(row => row.promotionId === other));
    const moved = await links(b);
    assert.equal(moved.length, 1);
    assert.equal(moved[0].promotionId, send);
    assert.equal(moved[0].publicationId, b);
    assert.equal(moved[0].provenance.reference, "corrected-archive");
    assert.ok(moved[0].revision > version(send));
    await mutate(command("f7-unlink", [link(null, send, moved[0].revision, "withdrawn-archive")]));
    assert.deepEqual(await links(b), []);
    assert.deepEqual(await links(a), original.filter(row => row.promotionId === other));
    assert.equal((await read({ action: "get", id: send })).publication.providerId, "post_" + send);
    assert.equal(await revision(), before + 3);
    assert.deepEqual(await exportedSends(), [], "withdrawing a link does not approve an original");
    const unlinked = (await read({ action: "get", id: send })).publication;
    await mutate({ action: "edit", operationId: "classify-original", id: send,
      expectedRevision: unlinked.revision, changes: { policy: "include" },
      provenance: { type: "edition-archive", reference: "Reviewed complete email-only article" } });
    assert.equal((await exportedSends()).length, 1, "a verified email article remains eligible");
  });
});
