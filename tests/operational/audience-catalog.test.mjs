import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import test from "node:test";

// Operator-only: point to a newly created disposable database and inject the
// Data API target and credentials through the delivery environment. This test
// makes no AWS CLI calls.
// RUN_AUDIENCE_CATALOG_ACCEPTANCE=1 node --test --test-concurrency=1 \
//   tests/operational/audience-catalog.test.mjs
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

function publication(result) {
  assert.ok(result?.publication && typeof result.publication === "object", "get must return publication");
  return result.publication;
}

function receipt(result, operationId) {
  assert.ok(result?.receipt && typeof result.receipt === "object", "mutation must return a receipt");
  if (result.receipt.operationId !== undefined) assert.equal(result.receipt.operationId, operationId);
  return result.receipt;
}

async function errorCode(call, label) {
  const result = await Promise.resolve().then(call).catch((error) => error);
  const error = result?.error ?? result;
  assert.ok(error?.code, `${label} must expose error.code`);
  return error.code;
}

test("F2 catalog identity, coverage, races, and uncertain commit replay", {
  skip: enabled ? false : "Set RUN_AUDIENCE_CATALOG_ACCEPTANCE=1 for the operator run",
  timeout: 15 * 60 * 1000,
}, async (t) => {
  const module = await import(moduleUrl.href);
  assert.equal(typeof module.runCatalog, "function", "scripts/audience-catalog.mjs must export runCatalog");
  assert.equal(typeof module.createCatalogDataApi, "function", "scripts/audience-catalog.mjs must export createCatalogDataApi");
  assert.match(process.env.AUDIENCE_CATALOG_DATABASE ?? "", /^audience_catalog_test_[a-z0-9_]+$/,
    "use a dedicated catalog test database");

  const client = await module.createCatalogDataApi(process.env);
  assert.equal(typeof client, "function", "createCatalogDataApi must return dataApi(operation, params)");
  const calls = [];
  let loseNextCommit = false;
  let lostCommit = false;
  const writesByTransaction = new Set();
  const dataApi = async (operation, params) => {
    calls.push({ operation, params });
    const result = await client(operation, params);
    if (params.transactionId && (result.numberOfRecordsUpdated > 0 || result.updateResults?.length > 0 ||
      /\b(?:insert\s+into|update\s+\S+\s+set|delete\s+from)\b/iu.test(params.sql ?? ""))) {
      writesByTransaction.add(params.transactionId);
    }
    if (loseNextCommit && operation === "CommitTransaction" && writesByTransaction.has(params.transactionId)) {
      loseNextCommit = false;
      lostCommit = true;
      const error = new Error("transport lost after real CommitTransaction");
      error.code = "TransportUncertain";
      throw error;
    }
    return result;
  };

  const nowValue = "2026-12-12T12:00:00.000Z";
  const now = () => new Date(nowValue);
  const pages = new Map();
  let holdFetch = false;
  let releaseFetch;
  let arrivedResolve = () => {};
  let arrived = Promise.resolve();
  const fetch = async (input) => {
    const url = new URL(String(input));
    assert.equal(url.hostname, "api.builder.aws.com", "discover must use the Builder wire contract");
    assert.match(url.pathname, /^\/cs\/v2\/articles\/user\//, "discover must use the author-filtered Builder list");
    const value = pages.get(url.searchParams.get("cursor") ?? "");
    if (holdFetch && !releaseFetch) {
      arrivedResolve();
      await new Promise((resolve) => { releaseFetch = resolve; });
    }
    return typeof value === "function" ? value() : value instanceof Response
      ? value : response(value ?? { articles: [], resultsSize: 0 });
  };
  const invoke = (command, runner = module.runCatalog) => runner(command, { dataApi, fetch, now });
  const mutate = async (command) => receipt(await invoke(command), command.operationId);
  const get = async (selector) => publication(await invoke({ action: "get", ...selector }));
  const discover = (operationId) => mutate({ action: "discover", operationId, sourceId: "builder-center" });
  const setPages = (first, second) => {
    pages.set("", { articles: first, ...(second === undefined ? {} : { cursor: "f2-page-2" }), resultsSize: first.length });
    if (second !== undefined) pages.set("f2-page-2", second);
  };
  const builder = { id: "builder-center", acquisition: "automatic", selector: { authorId } };
  const dev = { id: "dev-community", acquisition: "manual", selector: {} };
  const config = (revision, previousRevision, sources) => mutate({
    action: "config", operationId: `f2-config-${revision}`, expectedConfigRevision: previousRevision,
    artifact: { revision, previousRevision, sources, references: {
      talks: [], deliveries: [], recordings: [], books: [], courses: [], activities: [], assumptions: [], effort: []
    } }
  });
  const firstRevision = "c".repeat(40);
  const status = () => invoke({ action: "status" });
  const view = () => invoke({ action: "export" });
  const builderStatus = async () => (await status()).sourceStatus[builder.id];

  async function overlapDiscovery(operationId, write) {
    holdFetch = true;
    releaseFetch = undefined;
    arrived = new Promise((resolve) => { arrivedResolve = resolve; });
    const inFlight = invoke({ action: "discover", operationId, sourceId: builder.id }).catch((error) => error);
    const wait = new AbortController();
    try {
      assert.equal(await Promise.race([
        arrived.then(() => true), sleep(60_000, false, { signal: wait.signal }), inFlight.then(() => false)
      ]), true, "the first discovery must reach the wire before the other operation starts");
      await write();
    } finally {
      wait.abort();
      holdFetch = false;
      releaseFetch?.();
    }
    return inFlight;
  }

  await invoke({ action: "migrate" });
  assert.equal((await status()).configRevision, null, "use a fresh disposable database");
  await config(firstRevision, null, [builder, dev]);
  const empty = await invoke({ action: "export" });
  assert.deepEqual(empty.counts, { all: 0, en: 0, es: 0 }, "migrated catalog must start empty");
  assert.deepEqual(empty.records, []);
  const initialStatus = await invoke({ action: "status" });
  for (const key of ["configRevision", "dataRevision", "references", "sourceStatus"]) {
    assert.ok(Object.hasOwn(initialStatus, key), `status must return ${key}`);
  }

  const delegatedId = "f2-delegated";
  const delegatedUrl = "https://builder.aws.com/content/f2-delegated/old-url";
  const delegated = {
    action: "add", operationId: "f2-add-delegated",
    publication: { sourceId: "builder-center", title: "Delegated Builder publication", language: "en",
      publishedAt: "2026-12-10", url: delegatedUrl, channel: "web" },
  };
  await mutate(delegated);
  const delegatedRecordId = (await get({ sourceId: "builder-center", url: delegatedUrl })).id;
  assert.ok(delegatedRecordId);

  setPages([builderArticle(delegatedId, delegated.publication.title, "old-url")], { articles: [], resultsSize: 0 });
  await discover("f2-discover-delegated");
  assert.equal((await get({ id: delegatedRecordId })).id, delegatedRecordId, "delegated and detected must be one ficha");
  assert.equal((await get({ sourceId: "builder-center", providerId: `/content/${delegatedId}` })).id, delegatedRecordId);
  assert.equal((await invoke({ action: "export" })).records.length, 1);
  assert.equal((await get({ id: delegatedRecordId })).publishedAt, delegated.publication.publishedAt,
    "omitting the original date in the provider listing preserves its delegated value");

  setPages([builderArticle(delegatedId, delegated.publication.title, "new-url")]);
  await discover("f2-discover-url-change");
  assert.equal((await get({ id: delegatedRecordId })).url, "https://builder.aws.com/content/f2-delegated/new-url");
  assert.equal((await get({ sourceId: "builder-center", url: delegatedUrl })).id, delegatedRecordId,
    "the previous URL must remain an alias");
  assert.equal((await get({ sourceId: builder.id, path: new URL(delegatedUrl).pathname })).id, delegatedRecordId);
  const siblingUrl = "https://dev.to/guilleojeda/f2-same-title";
  await mutate({ action: "add", operationId: "f2-add-independent",
    publication: { ...delegated.publication, sourceId: dev.id, url: siblingUrl } });
  const sibling = await get({ sourceId: dev.id, url: siblingUrl });
  assert.notEqual(sibling.id, delegatedRecordId, "title does not determine private identity");
  assert.deepEqual(new Set((await invoke({ action: "search", text: delegated.publication.title })).publications.map(row => row.id)),
    new Set([delegatedRecordId, sibling.id]));
  const shared = (await view()).records.find(({ title }) => title === delegated.publication.title);
  assert.equal(shared.publications.length, 2, "matching public grouping leaves both destinations intact");

  const excludedUrl = "https://builder.aws.com/content/f2-excluded/excluded";
  const excluded = {
    action: "add", operationId: "f2-add-excluded",
    publication: { sourceId: "builder-center", title: "Provider title before correction", language: "en",
      publishedAt: "2026-12-09", url: excludedUrl, channel: "web" },
  };
  await mutate(excluded);
  const excludedId = (await get({ sourceId: "builder-center", url: excludedUrl })).id;
  setPages(
    [builderArticle(delegatedId, delegated.publication.title, "new-url")],
    { articles: [builderArticle("f2-excluded", excluded.publication.title, "excluded")], resultsSize: 1 },
  );
  await discover("f2-discover-excluded-seed");
  const excludedRevision = (await get({ id: excludedId })).revision;
  await mutate({ action: "edit", operationId: "f2-exclude-publication", id: excludedId,
    expectedRevision: excludedRevision, changes: { policy: "exclude" } });

  const prefixOnlyUrl = "https://builder.aws.com/content/f2-prefix-only/prefix";
  const coverageBeforeFailure = await builderStatus();
  assert.ok(coverageBeforeFailure.lastSuccess);
  setPages(
    [builderArticle(delegatedId, delegated.publication.title, "new-url"), builderArticle("f2-prefix-only", "Only on failed prefix page", "prefix")],
    () => response({ error: "synthetic intermediate page outage" }, 503),
  );
  const failedCode = await errorCode(() => discover("f2-discover-intermediate-failure"), "intermediate page discovery");
  assert.match(failedCode, /source|discover|fetch|page|unavailable|coverage/i);
  assert.equal((await get({ id: excludedId })).presence, "present");
  assert.equal((await get({ id: excludedId })).policy, "exclude");
  assert.match(await errorCode(() => get({ sourceId: "builder-center", url: prefixOnlyUrl }), "partial prefix publication"), /not|unknown|missing|publication|key/i);
  const coverageAfterFailure = await builderStatus();
  assert.equal(coverageAfterFailure.lastAttempt.status, "failed");
  assert.deepEqual(coverageAfterFailure.lastSuccess, coverageBeforeFailure.lastSuccess);
  assert.deepEqual(await get({ id: sibling.id }), sibling, "a failing source preserves independent rows");

  setPages(
    [builderArticle(delegatedId, delegated.publication.title, "new-url")],
    { articles: [], resultsSize: 0 },
  );
  await discover("f2-discover-complete-absence");
  assert.equal((await get({ id: excludedId })).presence, "absent");
  setPages(
    [builderArticle(delegatedId, delegated.publication.title, "new-url")],
    { articles: [builderArticle("f2-excluded", excluded.publication.title, "excluded")], resultsSize: 1 },
  );
  await discover("f2-discover-reappearance");
  assert.deepEqual(
    (({ id, presence, policy }) => ({ id, presence, policy }))(await get({ id: excludedId })),
    { id: excludedId, presence: "present", policy: "exclude" },
  );

  const beforeRace = await get({ id: excludedId });
  await mutate({ action: "edit", operationId: "f2-override-delegated-date", id: delegatedRecordId,
    expectedRevision: (await get({ id: delegatedRecordId })).revision, changes: { publishedAt: "2026-12-08" } });
  setPages(
    [builderArticle(delegatedId, delegated.publication.title, "new-url")],
    { articles: [builderArticle("f2-excluded", "Stale provider title", "excluded")], resultsSize: 1 },
  );
  const raceResult = await overlapDiscovery("f2-discover-race", async () => {
    await mutate({ action: "edit", operationId: "f2-edit-race", id: excludedId,
      expectedRevision: beforeRace.revision, changes: { title: "Manual title correction" } });
  });
  if (raceResult?.error?.code || raceResult?.code) {
    assert.match((raceResult.error ?? raceResult).code, /conflict|revision|stale|concurrent/i);
    await discover("f2-discover-race-retry");
  } else receipt(raceResult, "f2-discover-race");
  const afterRace = await get({ id: excludedId });
  assert.equal(afterRace.title, "Manual title correction", "discovery must not overwrite a concurrent edit");
  const coveredDate = await get({ id: delegatedRecordId });
  assert.equal(coveredDate.publishedAt, "2026-12-08");
  await mutate({ action: "edit", operationId: "f2-clear-delegated-date", id: delegatedRecordId,
    expectedRevision: coveredDate.revision, clear: ["publishedAt"] });
  assert.equal((await get({ id: delegatedRecordId })).publishedAt, delegated.publication.publishedAt,
    "discovery must keep the original date separate from a newer override");
  await mutate({ action: "edit", operationId: "f2-clear-title-correction", id: excludedId,
    expectedRevision: afterRace.revision, changes: {}, clear: ["title"] });
  assert.equal((await get({ id: excludedId })).title, "Stale provider title");
  const unknown = await get({ id: excludedId });
  await mutate({ action: "edit", operationId: "f2-edit-unknown-language", id: excludedId,
    expectedRevision: unknown.revision, changes: { language: null } });
  assert.equal((await get({ id: excludedId })).language, null, "null must persist as explicit unknown");
  assert.ok((await invoke({ action: "search", text: "Stale provider title" })).publications.some(row => row.id === excludedId));

  const pending = { ...sibling, title: "Language still unverified" };
  await mutate({ action: "edit", operationId: "f2-edit-pending-language", id: sibling.id,
    expectedRevision: sibling.revision, changes: { title: pending.title, language: null } });
  const pendingSearch = await invoke({ action: "search", text: pending.title });
  assert.equal(pendingSearch.publications.find(row => row.id === sibling.id)?.language, null);
  assert.ok(!(await view()).records.some(row => row.title === pending.title), "a title with no language cannot enter public counts");
  const pendingRow = await get({ id: sibling.id });
  await mutate({ action: "edit", operationId: "f2-restore-language", id: sibling.id,
    expectedRevision: pendingRow.revision, changes: {}, clear: ["language"] });
  const splitRow = await get({ id: sibling.id });
  assert.equal(splitRow.language, sibling.language);
  const separated = (await view()).records;
  assert.equal(separated.find(row => row.title === pending.title).publications.length, 1);
  assert.equal(separated.find(row => row.title === shared.title).publications.length, 1);
  await mutate({ action: "edit", operationId: "f2-restore-title", id: sibling.id,
    expectedRevision: splitRow.revision, changes: {}, clear: ["title"] });
  assert.equal((await get({ id: sibling.id })).title, shared.title);
  assert.equal((await get({ id: delegatedRecordId })).id, delegatedRecordId);
  const regrouped = (await view()).records.find(row => row.id === shared.id);
  assert.deepEqual(regrouped.publications.map(row => row.sourceId).sort(), [builder.id, dev.id].sort());

  setPages([builderArticle(delegatedId, "Older acquired title", "new-url"),
    builderArticle("f2-excluded", "Stale provider title", "excluded")]);
  const olderDiscovery = await overlapDiscovery("f2-older-acquisition", async () => {
    setPages([builderArticle(delegatedId, "Newer acquired title", "new-url"),
      builderArticle("f2-excluded", "Stale provider title", "excluded")]);
    await discover("f2-newer-acquisition");
  });
  const olderError = olderDiscovery?.error?.code ?? olderDiscovery?.code;
  if (olderError !== undefined) assert.match(olderError, /conflict|revision|stale|concurrent/i);
  else receipt(olderDiscovery, "f2-older-acquisition");
  assert.equal((await get({ id: delegatedRecordId })).title, "Newer acquired title", "an older snapshot cannot undo a newer generation");

  const nextRevision = "d".repeat(40);
  setPages([builderArticle(delegatedId, "Title from superseded author selection", "new-url")]);
  await overlapDiscovery("f2-superseded-selection", async () => {
    await config(nextRevision, firstRevision, [
      { ...builder, selector: { authorId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" } }, dev
    ]);
    setPages([], () => response({ error: "new selection could not be fetched" }, 503));
  });
  assert.notEqual((await get({ id: delegatedRecordId })).title, "Title from superseded author selection");
  assert.equal((await status()).configRevision, nextRevision);
  assert.equal((await builderStatus()).completeForActiveSelection, false, "old success does not cover the new selector");
  await errorCode(() => discover("f2-new-selection-fails"), "new selection failed");
  assert.equal((await builderStatus()).completeForActiveSelection, false);
  assert.ok((await status()).sourceStatus[dev.id] !== undefined, "coverage is source specific");
  assert.equal((await get({ id: excludedId })).policy, "exclude");

  const uncertain = {
    action: "add", operationId: "f2-uncertain-commit",
    publication: { sourceId: "builder-center", title: "Committed once despite lost response", language: "en",
      publishedAt: "2026-12-08", url: "https://builder.aws.com/content/f2-uncertain/uncertain", channel: "web" },
  };
  const beforeUncertain = await status();
  loseNextCommit = true;
  const uncertainResult = await invoke(uncertain).catch((error) => error);
  if (uncertainResult?.error?.code || uncertainResult?.code) {
    assert.match((uncertainResult.error ?? uncertainResult).code, /transport|uncertain|timeout|network/i);
  } else receipt(uncertainResult, uncertain.operationId);
  assert.ok(lostCommit, "the test must withhold a real write commit's success response");
  const restarted = await import(`${moduleUrl.href}?replay=${Date.now()}`);
  const freshClient = await module.createCatalogDataApi(process.env);
  const beforeReplay = await restarted.runCatalog({ action: "status" }, { dataApi: freshClient });
  assert.notEqual(beforeReplay.dataRevision, beforeUncertain.dataRevision, "a lost response still leaves the committed change visible");
  const replay = await restarted.runCatalog(uncertain, { dataApi: freshClient, fetch, now });
  const replayReceipt = receipt(replay, uncertain.operationId);
  const replayAgain = await restarted.runCatalog(uncertain, { dataApi: freshClient, fetch, now });
  assert.deepEqual(receipt(replayAgain, uncertain.operationId), replayReceipt, "replay receipt must identify the same committed payload");
  assert.equal((await invoke({ action: "status" })).dataRevision, beforeReplay.dataRevision, "replay must not apply twice");
  const committed = await get({ sourceId: "builder-center", url: uncertain.publication.url });
  assert.equal(committed.title, uncertain.publication.title);
  const changed = structuredClone(uncertain);
  changed.publication.title = "Different content for same operation";
  assert.match(await errorCode(() => restarted.runCatalog(changed, { dataApi, fetch, now }), "same operation with changed content"), /operation|id|content|payload|replay|idempot/i);
  assert.equal((await status()).dataRevision, beforeReplay.dataRevision);
  assert.deepEqual(await get({ id: committed.id }), committed);

  await mutate({ action: "add", operationId: "f2-add-legacy-path",
    publication: { sourceId: dev.id, providerId: "old-route", path: "/legacy-route/", title: "Backed route", language: "en" } });
  const pathTarget = await get({ sourceId: dev.id, providerId: "old-route" });
  assert.equal((await get({ sourceId: dev.id, path: "/legacy-route" })).id, pathTarget.id);
  await errorCode(() => invoke({ action: "edit", operationId: "f2-invalid-date", id: pathTarget.id,
    expectedRevision: pathTarget.revision, changes: { publishedAt: "2026-02-30T12:00:00Z" } }), "invalid original date");
  assert.deepEqual(await get({ id: pathTarget.id }), pathTarget);
  t.diagnostic(`catalog acceptance started at ${nowValue}; data API calls: ${calls.length}`);
});
