import assert from "node:assert/strict";
import test from "node:test";

const enabled = process.env.RUN_AUDIENCE_CATALOG_ACCEPTANCE === "1";
const moduleUrl = new URL("../../scripts/audience-catalog.mjs", import.meta.url);

test("publication path provenance allows public api-key slugs and rejects credential material", {
  skip: enabled ? false : "Set RUN_AUDIENCE_CATALOG_ACCEPTANCE=1 for the operator run",
}, async () => {
  const module = await import(`${moduleUrl.href}?path-provenance=${Date.now()}`);
  const dataApi = await module.createCatalogDataApi(process.env);
  const configRevision = "7".repeat(40);
  const source = { id: "f6-provenance", acquisition: "manual", language: "en", selector: {} };
  const run = (command) => module.runCatalog(command, { dataApi });
  await run({ action: "migrate" });
  await run({ action: "config", operationId: "f6-provenance-config", expectedConfigRevision: null,
    artifact: { revision: configRevision, previousRevision: null, sources: [source],
      references: { talks: [], deliveries: [], recordings: [], books: [], courses: [], activities: [], assumptions: [], effort: [] } } });

  const publication = { id: "f6-api-key-slug", sourceId: source.id, providerId: "f6-api-key-slug",
    title: "AWS Comprehend API key phrase extraction", language: "en", publishedAt: "2026-01-01",
    url: "https://awsforengineers.com/blog/aws-comprehend-api-key-phrase-extraction/", channel: "web" };
  const publicProvenance = {
    type: "archive",
    reference: "e22364689e85189fab6f7403ac81aba1895b4a7c:src/posts/aws-comprehend-api-key-phrase-extraction.html",
    url: publication.url,
    publishedAt: "2024-11-30T18:44:56.839000+00:00",
  };
  const publicPath = { surfaceId: source.id, path: "/blog/aws-comprehend-api-key-phrase-extraction",
    publicationId: publication.id, validStart: null, validEnd: null, provenance: publicProvenance };
  const imported = await run({ action: "import", operationId: "f6-provenance-public-slug", expectedConfigRevision: configRevision,
    publications: [publication], publicationPaths: [publicPath] });
  assert.equal(imported.imported, 1);
  const stored = await run({ action: "get", id: publication.id });
  assert.equal(stored.publication.publicationPaths.length, 1);
  assert.equal(stored.publication.publicationPaths[0].path, publicPath.path);
  assert.deepEqual(stored.publication.publicationPaths[0].provenance, publicProvenance);

  const rejected = [
    { label: "credential field", provenance: { type: "archive", apiKey: "real-secret" } },
    { label: "URL userinfo", provenance: { type: "archive", url: "https://owner:real-secret@example.com/article" } },
    { label: "token query value", provenance: { type: "archive", url: "https://example.com/article?token=real-secret" } },
    { label: "secret assignment", provenance: { type: "archive", reference: "token=real-secret" } },
    { label: "access token", provenance: { type: "archive", reference: "AKIAIOSFODNN7EXAMPLE" } },
  ];
  for (const [index, item] of rejected.entries()) {
    await assert.rejects(() => run({ action: "import", operationId: `f6-provenance-reject-${index}`,
      expectedConfigRevision: configRevision, publications: [], publicationPaths: [{ ...publicPath, path: `/blog/rejected-${index}`, provenance: item.provenance }] }),
    (error) => error?.code === "invalid_publication_path", `${item.label} must be rejected`);
  }
});
