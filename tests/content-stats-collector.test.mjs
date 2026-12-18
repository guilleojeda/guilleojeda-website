import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

// The production handler now delegates persistence to Aurora SQL and the
// shared publisher. Provider behavior is tested through these exported
// adapters, while SQL projection and publication are covered by the Aurora
// and measurement-store suites. No legacy S3 state harness is used here.

const require = createRequire(import.meta.url);
const {
  acquireCatalogPublications,
  acquireMeasurementReport,
  handler,
  validateOutput
} = require("../infra/content-stats-collector.cjs");

const now = new Date("2026-12-17T12:00:00.000Z");

function json(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" }
  });
}

function caylentRecord(overrides = {}) {
  return {
    id: "caylent-1",
    published: "published",
    data: {
      title: "A Caylent article",
      url: "https://caylent.com/blog/a-caylent-article",
      publishedDate: "2026-12-01T12:00:00.000Z",
      authors: [{ author: { id: "author-1" } }]
    },
    ...overrides
  };
}

function source(id, selector = {}) {
  return { acquisition: "automatic", id, selector };
}

test("Caylent catalog acquisition uses the exported adapter and closes pagination", async () => {
  const result = await acquireCatalogPublications(source("caylent", {
    authorId: "author-1", apiKey: "caylent-key", language: "en"
  }), {
    now,
    fetch: async (url) => Number(new URL(url).searchParams.get("offset")) === 0
      ? json({ results: [caylentRecord()] }) : json({ results: [] })
  });

  assert.equal(result.pages, 1);
  assert.deepEqual(result.publications, [{
    sourceId: "caylent",
    providerId: "caylent-1",
    title: "A Caylent article",
    language: "en",
    publishedAt: "2026-12-01T12:00:00.000Z",
    url: "https://caylent.com/blog/a-caylent-article",
    channel: "web",
    presence: "present"
  }]);
});
test("Builder catalog acquisition preserves the provider article identity", async () => {
  const result = await acquireCatalogPublications(source("builder-center", { authorId: "builder-author" }), {
    now,
    fetch: async () => json({
      resultsSize: 1,
      articles: [{
        status: "LIVE",
        author: { creatorId: "builder-author" },
        locale: "es",
        lastPublishedAt: "2026-11-30T12:00:00.000Z",
        title: "Builder article",
        articleId: "/content/builder-1",
        uri: "https://builder.aws.com/content/builder-1/builder-article"
      }]
    })
  });

  assert.equal(result.pages, 1);
  assert.deepEqual(result.publications, [{
    sourceId: "builder-center",
    providerId: "/content/builder-1",
    title: "Builder article",
    language: "es",
    publishedAt: null,
    url: "https://builder.aws.com/content/builder-1/builder-article",
    channel: "web",
    presence: "present"
  }]);
});

test("Builder catalog acquisition reads only a nonfuture article:published_time", async () => {
  const pageRequests = [];
  const result = await acquireCatalogPublications(source("builder-center", { authorId: "builder-author" }), {
    now,
    fetch: async (url) => {
      const parsed = new URL(url);
      if (parsed.hostname === "api.builder.aws.com") {
        const articles = [
          {
            status: "LIVE", author: { creatorId: "builder-author" }, locale: "en",
            articleId: "/content/builder-dated", uri: "https://builder.aws.com/content/builder-dated/builder-dated",
            lastPublishedAt: "2026-11-30T12:00:00.000Z", title: "Dated Builder article"
          },
          {
            status: "LIVE", author: { creatorId: "builder-author" }, locale: "es",
            articleId: "/content/builder-missing", uri: "https://builder.aws.com/content/builder-missing/builder-missing",
            lastPublishedAt: "2026-11-30T12:00:00.000Z", title: "Missing Builder article"
          },
          {
            status: "LIVE", author: { creatorId: "builder-author" }, locale: "en",
            articleId: "/content/builder-future", uri: "https://builder.aws.com/content/builder-future/builder-future",
            lastPublishedAt: "2026-11-30T12:00:00.000Z", title: "Future Builder article"
          },
          {
            status: "LIVE", author: { creatorId: "builder-author" }, locale: "en",
            articleId: "/content/builder-future-listing", uri: "https://builder.aws.com/content/builder-future-listing/builder-future-listing",
            lastPublishedAt: "2026-12-18T12:00:00.000Z", title: "Future listing article"
          }
        ];
        return json({ resultsSize: articles.length, articles });
      }
      pageRequests.push(parsed.pathname);
      if (parsed.pathname.endsWith("builder-dated")) {
        return new Response('<meta content="2026-12-14T09:30:00.000Z" property="article:published_time">', {
          status: 200, headers: { "content-type": "text/html" }
        });
      }
      if (parsed.pathname.endsWith("builder-future")) {
        return new Response('<meta property="article:published_time" content="2026-12-18T09:30:00.000Z">', {
          status: 200, headers: { "content-type": "text/html" }
        });
      }
      return new Response("unavailable", { status: 503 });
    }
  });

  assert.deepEqual(result.publications.map(({ providerId, publishedAt }) => ({ providerId, publishedAt })), [
    { providerId: "/content/builder-dated", publishedAt: "2026-12-14T09:30:00.000Z" },
    { providerId: "/content/builder-missing", publishedAt: null },
    { providerId: "/content/builder-future", publishedAt: null }
  ]);
  assert.ok(pageRequests.includes("/content/builder-dated/builder-dated"));
  assert.ok(pageRequests.includes("/content/builder-future/builder-future"));
  assert.ok(!pageRequests.includes("/content/builder-future-listing/builder-future-listing"));
});

test("Builder catalog acquisition does not replace a trusted date with page metadata", async () => {
  for (const persisted of [true, false]) {
    const requests = [];
    const result = await acquireCatalogPublications(source("builder-center", {
      authorId: "builder-author",
      builderArticleDates: persisted ? [] : [{ articleId: "/content/builder-trusted", publishedAt: "2026-12-10" }]
    }), {
      now,
      knownBuilderIds: persisted ? new Set(["/content/builder-trusted"]) : new Set(),
      fetch: async (url) => {
        requests.push(new URL(url).hostname);
        return json({ resultsSize: 1, articles: [{
          status: "LIVE", author: { creatorId: "builder-author" }, locale: "en",
          articleId: "/content/builder-trusted", uri: "https://builder.aws.com/content/builder-trusted/builder-trusted",
          lastPublishedAt: "2026-11-30T12:00:00.000Z", title: "Trusted Builder article"
        }] });
      }
    });
    assert.deepEqual(requests, ["api.builder.aws.com"]);
    assert.equal(result.publications[0].publishedAt, persisted ? null : "2026-12-10");
  }
});

test("Beehiiv catalog acquisition uses the injected credential boundary and rejects drafts", async () => {
  let authorization;
  const result = await acquireCatalogPublications(source("simple-aws", {
    publicationId: "pub-1", language: "en"
  }), {
    now,
    readBeehiivApiKey: async () => "beehiiv-key",
    fetch: async (_url, init) => {
      authorization = init.headers.authorization;
      return json({
        data: [{
          id: "post-1",
          title: "Confirmed post",
          status: "confirmed",
          platform: "web",
          publish_date: Math.floor(Date.parse("2026-12-02T00:00:00.000Z") / 1000),
          web_url: "https://newsletter.simpleaws.dev/p/confirmed-post"
        }],
        limit: 100,
        page: 1,
        total_results: 1,
        total_pages: 1
      });
    }
  });

  assert.equal(authorization, "Bearer beehiiv-key");
  assert.equal(result.pages, 1);
  assert.equal(result.publications[0].providerId, "post-1");
  assert.equal(result.publications[0].channel, "web");
  assert.equal(result.publications[0].url, "https://newsletter.simpleaws.dev/p/confirmed-post");
});

test("production Beehiiv catalog and postStats share one expanded page set", async () => {
  const cache = new Map();
  const posts = [
    {
      id: "post-jan", title: "January post", status: "confirmed", platform: "email",
      publish_date: Math.floor(Date.parse("2026-01-02T00:00:00.000Z") / 1000),
      stats: { email: { opens: 4, verified_clicks: 1 } }
    },
    {
      id: "post-feb", title: "February post", status: "confirmed", platform: "web",
      publish_date: Math.floor(Date.parse("2026-02-02T00:00:00.000Z") / 1000),
      web_url: "https://newsletter.simpleaws.dev/p/february-post",
      stats: { web: { views: 9 } }
    }
  ];
  let calls = 0;
  const fetch = async url => {
    calls += 1;
    assert.equal(new URL(url).searchParams.get("expand[]"), "stats");
    return json({ data: posts, limit: 100, page: 1, total_results: posts.length, total_pages: 1 });
  };
  const sourceValue = source("simple-aws", { publicationId: "pub-1", language: "en" });
  const catalog = await acquireCatalogPublications(sourceValue, {
    now, cache, fetch, readBeehiivApiKey: async () => "beehiiv-key"
  });
  assert.equal(catalog.publications.length, 2);
  const report = await acquireMeasurementReport({
    scope: { surfaceId: "simple-aws", provider: "beehiiv", kind: "postStats", definitionVersion: 1,
      timeZone: "UTC", selector: { publicationId: "pub-1", language: "en" } }, sliceKey: "2026-02"
  }, { now, cache, fetch, readBeehiivApiKey: async () => "beehiiv-key" });
  assert.equal(calls, 1);
  assert.deepEqual(report.rows.map(({ providerId }) => providerId), ["post-feb"]);
  assert.deepEqual(catalog.publications.map(item => item.publishedAt.slice(0, 7)), ["2026-01", "2026-02"]);
});

test("native article indexes use their exported adapters and retain language", async () => {
  const indexes = new Map([
    ["donde-aprendo-aws", {
      schemaVersion: 1,
      source: { id: "donde-aprendo-aws", label: "Dónde Aprendo AWS" },
      articles: [{
        title: "Artículo",
        language: "es",
        publishedAt: "2026-12-02",
        url: "https://dondeaprendoaws.com/blog/articulo/",
        author: { name: "Guille Ojeda", url: "https://guilleojeda.com/es/" }
      }]
    }],
    ["aws-for-engineers", {
      schemaVersion: 1,
      source: { id: "aws-for-engineers", label: "AWS for Engineers" },
      articles: [{
        title: "An article",
        language: "en",
        publishedAt: "2026-12-02",
        url: "https://awsforengineers.com/blog/an-article/",
        author: { name: "Guille Ojeda", url: "https://awsforengineers.com/authors/guille-ojeda/" }
      }]
    }]
  ]);
  const fetch = async (url) => json(indexes.get(new URL(url).hostname === "dondeaprendoaws.com"
    ? "donde-aprendo-aws" : "aws-for-engineers"));

  const donde = await acquireCatalogPublications(source("donde-aprendo-aws"), { now, fetch });
  const engineers = await acquireCatalogPublications(source("aws-for-engineers"), { now, fetch });
  assert.equal(donde.publications[0].language, "es");
  assert.equal(engineers.publications[0].language, "en");
  assert.equal(donde.publications[0].url, "https://dondeaprendoaws.com/blog/articulo/");
});

test("Hashnode catalog acquisition follows opaque cursors and excludes foreign destinations", async () => {
  let requests = 0;
  const result = await acquireCatalogPublications(source("cloudy-things", {
    authorName: "Guillermo Ojeda", language: "en"
  }), {
    now,
    fetch: async (_url, init) => {
      requests += 1;
      const after = JSON.parse(init.body).variables.after;
      if (after === null) return json({
        data: { user: {
          username: "GuilleOjeda", name: "Guillermo Ojeda",
          posts: { edges: [{ node: {
            title: "Cloudy article", url: "https://blog.guilleojeda.com/cloudy-article",
            publishedAt: "2026-12-01T00:00:00.000Z"
          } }], pageInfo: { hasNextPage: true, endCursor: "opaque-cursor" } }
        } }
      });
      return json({
        data: { user: {
          username: "GuilleOjeda", name: "Guillermo Ojeda",
          posts: { edges: [{ node: {
            title: "Foreign article", url: "https://example.com/foreign",
            publishedAt: "2026-12-01T00:00:00.000Z"
          } }], pageInfo: { hasNextPage: false, endCursor: null } }
        } }
      });
    }
  });

  assert.equal(requests, 2);
  assert.equal(result.pages, 2);
  assert.deepEqual(result.publications.map(({ providerId, language }) => ({ providerId, language })), [{
    providerId: "https://blog.guilleojeda.com/cloudy-article",
    language: "en"
  }]);
});

test("catalog adapters reject malformed provider records without publishing a prefix", async () => {
  await assert.rejects(
    () => acquireCatalogPublications(source("caylent", {
      authorId: "author-1", apiKey: "key", language: "en"
    }), {
      now,
      fetch: async () => json({ results: [caylentRecord({
        data: { ...caylentRecord().data, url: "http://caylent.com/blog/insecure" }
      })] })
    }),
    (error) => error.code === "ELIGIBLE_RECORD_INVALID"
  );
});

test("Dónde signup acquisition returns typed dated rows through the exported adapter", async () => {
  const report = await acquireMeasurementReport({
    scope: {
      surfaceId: "donde-aprendo-aws",
      provider: "donde-aprendo-aws",
      kind: "verified-signups",
      definitionVersion: 1,
      timeZone: "UTC",
      selector: {}
    },
    sliceKey: "2026-12"
  }, {
    now,
    readDondeSignupsApiKey: async () => "signup-key",
    fetch: async (_url, init) => {
      assert.equal(init.headers["x-api-key"], "signup-key");
      return json({
        schemaVersion: 1,
        reportingTimezone: "UTC",
        accountLanguage: "unassigned",
        range: { start: "2026-12-01", end: "2026-12-17" },
        generatedAt: "2026-12-17T00:00:00.000Z",
        daily: [{ date: "2026-12-16", status: "complete", count: 3 }]
      });
    }
  });

  assert.equal(report.rows.length, 16);
  assert.equal(report.rows.at(-1).value, 3);
  assert.equal(report.rows.at(-1).coverage, "complete");
});

test("Search Console acquisition emits typed observations for each supported period", async () => {
  const report = await acquireMeasurementReport({
    scope: {
      surfaceId: "simple-aws",
      provider: "search-console",
      kind: "articleSearchClicks",
      definitionVersion: 1,
      timeZone: "America/Los_Angeles",
      selector: {
        id: "simple-aws",
        siteUrl: "sc-domain:simpleaws.dev",
        language: "en",
        articleUrlPattern: "^https://newsletter\\.simpleaws\\.dev/p/[^/?#]+/?$",
        availableSince: "2025-06-20"
      }
    },
    sliceKey: "2026-12"
  }, {
    now,
    readGoogleAccessToken: async () => "google-token",
    fetch: async (_url, init) => {
      assert.equal(init.headers.authorization, "Bearer google-token");
      return json({ responseAggregationType: "byPage", rows: [{ keys: [], clicks: 4 }] });
    }
  });

  assert.ok(report.observations.length > 0);
  assert.ok(report.observations.every((observation) => observation.metric === "article-search-clicks"));
  assert.ok(report.observations.every((observation) => observation.unit === "clicks"));
});

test("public Analytics adapters emit independent observations for articles and directory families", async () => {
  const definitions = [
    ["simple-aws", "articleViews", "UTC", "screenPageViews", "article-views"],
    ["donde-aprendo-aws", "directoryViews", "America/Argentina/Buenos_Aires", "screenPageViews", "directory-views"],
    ["donde-aprendo-aws", "directoryOutboundClicks", "America/Argentina/Buenos_Aires", "eventCount", "directory-outbound-clicks"]
  ];
  for (const [surfaceId, kind, timeZone, metricName, observationMetric] of definitions) {
    const selector = surfaceId === "simple-aws"
      ? { id: surfaceId, propertyId: "123", language: "en", hostname: "newsletter.simpleaws.dev",
        articlePathPattern: "/p/[^/]+/?", timeZone }
      : { id: surfaceId, propertyId: "456", language: "es", hostname: "dondeaprendoaws.com", timeZone,
        ...(kind === "directoryOutboundClicks" ? { outboundClicks: true } : {}) };
    const report = await acquireMeasurementReport({
      scope: { surfaceId, provider: "ga4", kind, definitionVersion: 1, timeZone, selector },
      sliceKey: "2026-12"
    }, {
      now,
      readGoogleAccessToken: async () => "google-token",
      fetch: async (_url, init) => {
        assert.equal(init.headers.authorization, "Bearer google-token");
        return json({
          metricHeaders: [{ name: metricName, type: "TYPE_INTEGER" }],
          dimensionHeaders: [], rowCount: 1,
          rows: [{ metricValues: [{ value: "7" }] }],
          metadata: { timeZone }
        });
      }
    });
    assert.ok(report.observations.length > 0);
    assert.ok(report.observations.every((observation) => observation.metric === observationMetric));
  }
});

test("collector output validation rejects legacy aggregate state and unknown families", () => {
  assert.throws(() => validateOutput({
    schemaVersion: 1,
    groups: { legacyState: { value: 1 } }
  }), (error) => error.code === "OUTPUT_SCHEMA_INVALID");
  assert.throws(() => validateOutput({
    schemaVersion: 1,
    groups: {}
  }), (error) => error.code === "OUTPUT_SCHEMA_INVALID");
});

test("legacy action input does not activate an S3 fallback handler", async () => {
  await assert.rejects(
    () => handler({ action: "refresh", source: "unsupported-source", month: "2026-12" }, {}),
    (error) => error.code === "ACTION_INVALID"
  );
});
