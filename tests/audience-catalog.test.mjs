import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

const modulePath = new URL("../infra/audience-catalog.cjs", import.meta.url);

async function catalog() {
  const { default: api } = await import(modulePath);
  return api;
}

const id = (key, language) => createHash("sha256")
  .update(JSON.stringify([key, language])).digest("hex");

function publication(id, sourceId, title, language, publishedAt, url, evidence = {}) {
  return {
    id, sourceId, title, language, publishedAt, url, channel: "web",
    presence: "present", policy: "include", ...evidence
  };
}

const accented = "Café AWS";
const esId = id("café aws", "es");
const enId = id("café aws", "en");
const newsletter = "https://newsletter.simpleaws.dev/p/cafe-aws";
const dated = "2025-03-01T21:00:00.123456700-03:00";
const earlier = "2025-03-02T00:00:00.123456600Z";

test("the catalog uses content language and normalized title without changing private identity or precision", async () => {
  const { projectCatalog } = await catalog();
  const rows = [
    publication("spanish-caylent", "caylent", accented, "es", dated, "https://caylent.com/blog/cafe-aws"),
    publication("spanish-dev", "dev-community", "Cafe\u0301   AWS", "es", earlier,
      "https://dev.to/guilleojeda/cafe-aws-1", { providerId: "private-id", aliases: ["private-alias"] }),
    publication("english-edition", "simple-aws", accented, "en", "2025-04-01", newsletter,
      { channel: "both", providerId: "post-web-email" }),
    publication("english-email", "simple-aws", accented, "en", "2025-04-02", null,
      { channel: "email", providerId: "post-email" }),
    publication("spanish-unaccented", "dev-community", "Cafe AWS", "es", null, "https://dev.to/guilleojeda/cafe-aws-2"),
    publication("spanish-punctuated", "dev-community", "Café AWS!", "es", null, "https://dev.to/guilleojeda/cafe-aws-3"),
    publication("pending", "caylent", "Idioma pendiente", null, null, "https://caylent.com/blog/unknown"),
    publication("excluded", "dev-community", "Excluido", "es", null, "https://dev.to/guilleojeda/excluded", { policy: "exclude" }),
    publication("missing", "caylent", "No está en el inventario completo", "es", null,
      "https://caylent.com/blog/absent", { presence: "absent", policy: "automatic" })
  ];
  const before = structuredClone(rows);
  const { records, counts } = projectCatalog([...rows, structuredClone(rows[0])]);
  assert.deepEqual(counts, { all: 4, en: 1, es: 3 });
  assert.deepEqual(new Set(records.map(r => r.id)), new Set([esId, enId, id("cafe aws", "es"), id("café aws!", "es")]));
  assert.deepEqual(records.find(r => r.id === esId), {
    id: esId, title: accented, language: "es", publishedAt: earlier,
    publications: [
      { sourceId: "caylent", title: accented, publishedAt: dated, url: rows[0].url, emailOnly: false },
      { sourceId: "dev-community", title: rows[1].title, publishedAt: earlier, url: rows[1].url, emailOnly: false }
    ]
  });
  assert.deepEqual(records.find(r => r.id === enId).publications, [
    { sourceId: "simple-aws", title: accented, publishedAt: "2025-04-02", url: null, emailOnly: true },
    { sourceId: "simple-aws", title: accented, publishedAt: "2025-04-01", url: newsletter, emailOnly: false }
  ]);
  for (const record of records) {
    assert.deepEqual(Object.keys(record).sort(), ["id", "language", "publications", "publishedAt", "title"]);
    for (const copy of record.publications) {
      assert.deepEqual(Object.keys(copy).sort(), ["emailOnly", "publishedAt", "sourceId", "title", "url"]);
    }
  }
  assert.deepEqual(rows, before);
});

test("public article rows exclude verified promotions and standalone Simple AWS nonarticles", async () => {
  const { publicArticleRows } = await import("../infra/audience-catalog-public.cjs");
  const rows = [
    { id: "web-edition", sourceId: "simple-aws", title: "Christmas Node.js on AWS", language: "en",
      publishedAt: "2023-12-22", url: "https://newsletter.simpleaws.dev/p/christmas-node", channel: "web" },
    { id: "linked-edition", sourceId: "simple-aws", title: "Linked edition", language: "en",
      publishedAt: "2025-01-01", url: "https://newsletter.simpleaws.dev/p/linked-edition", channel: "web",
      newsletterPromotions: [{ promotionId: "linked-promotion" }] },
    { id: "linked-promotion", sourceId: "simple-aws", title: "Email: Linked edition", language: "en",
      publishedAt: "2025-01-02", url: null, channel: "email" },
    { id: "lambda-web-functions", sourceId: "simple-aws", title: "Email: Lambda Web Functions part 2", language: "en",
      publishedAt: "2026-12-01", url: null, channel: "email" },
    { id: "architecting-lambda", sourceId: "simple-aws", title: "Email: Architecting with AWS Lambda", language: "en",
      publishedAt: "2023-10-08", url: null, channel: "email" },
    { id: "dynamodb-2025", sourceId: "simple-aws", title: "Email: DynamoDB Database Design in 2025", language: "en",
      publishedAt: "2025-11-29", url: null, channel: "email" },
    { id: "no-issue", sourceId: "simple-aws", title: "No Simple AWS for this week and the next", language: "en",
      publishedAt: "2023-11-24", url: null, channel: "email" },
    { id: "christmas-aws", sourceId: "simple-aws", title: "Christmas AWS Made Simple and Fun", language: "en",
      publishedAt: "2023-12-23", url: null, channel: "email" },
    { id: "christmas-node", sourceId: "simple-aws", title: "Christmas Node.js on AWS", language: "en",
      publishedAt: "2023-12-23", url: null, channel: "email" },
    { id: "dr-email", sourceId: "simple-aws", title: "Data Loss, Replication and Disaster Recovery on AWS", language: "en",
      publishedAt: "2023-09-01", url: null, channel: "email", policy: "include" },
    { id: "same-channel", sourceId: "simple-aws", title: "Email: Architecting with AWS Lambda", language: "en",
      publishedAt: "2023-10-09", url: "https://newsletter.simpleaws.dev/p/architecting-lambda", channel: "both" },
    { id: "other-source", sourceId: "builder-center", title: "Christmas AWS Made Simple and Fun", language: "en",
      publishedAt: "2023-12-23", url: "https://builder.aws/content/christmas", channel: "web" }
  ];
  const before = structuredClone(rows);
  const filtered = publicArticleRows(rows);
  assert.deepEqual(filtered.map(({ id }) => id), [
    "web-edition", "linked-edition", "dr-email", "same-channel", "other-source"
  ]);
  assert.deepEqual(rows, before, "classification does not mutate catalog rows or private metadata");
});

test("Simple AWS sends cannot create article identities or extra destinations before or after reconciliation", async () => {
  const { projectCatalog } = await catalog();
  const rows = [];
  for (const [slug, title, sendTitle, date, sent] of [
    ["disaster-recovery-strategies-aws", "Disaster Recovery and Business Continuity on AWS",
      "Disaster Recovery and Business Continuity on AWS", "2023-09-09", "2023-09-09"],
    ["aurora-global-database-disaster-recovery-aws", "Aurora Global Database for Disaster Recovery on AWS",
      "Simple AWS: Aurora Global Databases for Disaster Recovery", "2023-09-15", "2023-09-16"]
  ]) {
    rows.push(publication(slug, "simple-aws", title, "en", date, "https://newsletter.simpleaws.dev/p/" + slug),
      publication(slug + "-send", "simple-aws", sendTitle, "en", sent, null, { channel: "email", policy: "automatic" }));
  }
  const original = publication("original", "simple-aws", "Original issue by email", "en", "2026-12-22", null,
    { channel: "email", policy: "include" });
  const expected = projectCatalog([rows[0], rows[2], original]);
  assert.equal(expected.counts.all, 3);
  assert.deepEqual(projectCatalog([...rows, original]), expected);
  for (const index of [0, 2]) {
    const send = rows[index + 1];
    rows[index].newsletterPromotions = [{ promotionId: send.id }];
    send.policy = "include"; // Legacy acquisitions could already carry include.
    send.title = "Renamed teaser " + index;
  }
  assert.deepEqual(projectCatalog([...rows, original]), expected);
  assert.equal(projectCatalog([original]).records[0].publications[0].emailOnly, true);
});

test("migration comparison detects replaced identity and changed metadata even when all counts agree", async () => {
  const { reconcileCatalog } = await catalog();
  const publications = [
    publication("internal", "simple-aws", "AWS by email", "en", "2025-01-01", null, {
      channel: "email", providerId: "beehiiv-1"
    }),
    publication("legacy-builder", "builder-center", "AWS online", "es", "2025-01-02",
      "https://builder.aws.com/content/id-2/aws-online", { providerId: "/content/id-2" })
  ];
  const baseline = {
    publications,
    records: publications.map(item => ({
      id: id(item.title.toLowerCase(), item.language), title: item.title, language: item.language,
      publishedAt: item.publishedAt, publications: [{
        sourceId: item.sourceId, title: item.title, publishedAt: item.publishedAt,
        url: item.url, emailOnly: item.channel === "email"
      }]
    })),
    counts: { all: 2, en: 1, es: 1 }
  };
  const identical = structuredClone(baseline);
  assert.equal(reconcileCatalog({ baseline, candidate: identical }).ok, true);
  identical.publications[0].providerId = "different-beehiiv-id";
  const replaced = reconcileCatalog({ baseline, candidate: identical });
  assert.equal(replaced.ok, false);
  assert.ok(replaced.differences.some(row => row.sourceId === "simple-aws"));

  const changedDate = structuredClone(baseline);
  changedDate.records[1].publications[0].publishedAt = "2025-01-03";
  const changed = reconcileCatalog({ baseline, candidate: changedDate });
  assert.equal(changed.ok, false);
  assert.ok(changed.differences.some(row => row.sourceId === "builder-center"));
  const bothMissing = structuredClone(baseline);
  bothMissing.publications[0].providerId = null;
  assert.equal(reconcileCatalog({ baseline: bothMissing, candidate: structuredClone(bothMissing) }).ok, false,
    "a title alone cannot recover the identity of an edition without URL");
});
