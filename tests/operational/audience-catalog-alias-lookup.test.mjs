import assert from "node:assert/strict";
import test from "node:test";
import { createCatalogDataApi, runCatalog } from "../../scripts/audience-catalog.mjs";

const enabled = process.env.RUN_AUDIENCE_CATALOG_ACCEPTANCE === "1";
const source = "alias-lookup-site";
const revision = "d".repeat(40);

test("explicit URL and path aliases resolve after a stable provider URL change", { skip: !enabled, timeout: 600000 }, async () => {
  assert.match(process.env.AUDIENCE_CATALOG_DATABASE ?? "", /^audience_catalog_test_[a-z0-9_]+$/u);
  const dataApi = await createCatalogDataApi();
  const run = (command) => runCatalog(command, { dataApi });
  await run({ action: "migrate" });
  await run({ action: "config", operationId: "alias-lookup-config", expectedConfigRevision: null, artifact: {
    revision, previousRevision: null, sources: [{ id: source, acquisition: "manual", language: "en", selector: {} }, { id: "alias-other-site", acquisition: "manual", language: "en", selector: {} }],
    references: { talks: [], deliveries: [], recordings: [], books: [], courses: [], activities: [], assumptions: [], effort: [] },
  } });
  const oldUrl = "https://alias-lookup.example/old";
  const newUrl = "https://alias-lookup.example/new";
  await run({ action: "add", operationId: "alias-lookup-initial", publication: { sourceId: source, providerId: "stable-provider", title: "Stable article", language: "en", publishedAt: "2026-01-01", url: oldUrl } });
  const before = (await run({ action: "get", sourceId: source, providerId: "stable-provider" })).publication;
  await run({ action: "add", operationId: "alias-lookup-url-change", publication: { sourceId: source, providerId: "stable-provider", title: "Stable article", language: "en", publishedAt: "2026-01-01", url: newUrl, aliases: [oldUrl] } });
  const byId = (await run({ action: "get", id: before.id })).publication;
  const byOldUrl = (await run({ action: "get", sourceId: source, url: oldUrl })).publication;
  const byOldPath = (await run({ action: "get", sourceId: source, path: "/old" })).publication;
  const byNewUrl = (await run({ action: "get", sourceId: source, url: newUrl })).publication;
  assert.equal(byId.id, before.id);
  assert.equal(byOldUrl.id, before.id, "an explicit secondary URL alias must resolve");
  assert.equal(byOldPath.id, before.id, "an explicit secondary path alias must resolve");
  assert.equal(byNewUrl.id, before.id, "the current URL must still resolve");
  assert.equal(byId.url, newUrl);
  assert.ok(byId.aliases.includes(oldUrl));
  await run({ action: "add", operationId: "alias-lookup-other-owner", publication: { sourceId: "alias-other-site", providerId: "other-owner", title: "Other article", language: "en", publishedAt: "2026-01-01", url: oldUrl } });
  await assert.rejects(() => run({ action: "get", url: oldUrl }), (error) => error.code === "identity_ambiguous", "an alias shared across sources must remain ambiguous without sourceId");
});
