import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url);
const { acquireCatalogPublications, acquireMeasurementReport } =
  require("../infra/content-stats-collector.cjs");

function json(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" }
  });
}

function source(id, selector = {}) {
  return { acquisition: "automatic", id, selector };
}

test("catalog selectors reject credentials and unknown fields before provider access", async () => {
  let calls = 0;
  await assert.rejects(
    () => acquireCatalogPublications(source("donde-aprendo-aws", { apiKey: "must-not-be-accepted" }), {
      fetch: async () => { calls += 1; return json({}); }
    }),
    (error) => error.code === "INPUT_SCHEMA_INVALID"
  );
  assert.equal(calls, 0);
});
test("Builder adapter rejects malformed pagination metadata before accepting articles", async () => {
  await assert.rejects(
    () => acquireCatalogPublications(source("builder-center", { authorId: "author" }), {
      fetch: async () => json({ resultsSize: 1, articles: [] })
    }),
    (error) => error.code === "BUILDER_ENVELOPE_INVALID"
  );
});

test("Beehiiv adapter rejects inconsistent page totals", async () => {
  await assert.rejects(
    () => acquireCatalogPublications(source("simple-aws", {
      publicationId: "publication", language: "en"
    }), {
      readBeehiivApiKey: async () => "key",
      fetch: async () => json({
        data: [],
        limit: 100,
        page: 1,
        total_results: 1,
        total_pages: 1
      })
    }),
    (error) => error.code === "BEEHIIV_PAGINATION_INVALID"
  );
});

test("Hashnode adapter rejects GraphQL errors without returning a valid prefix", async () => {
  await assert.rejects(
    () => acquireCatalogPublications(source("cloudy-things", {
      authorName: "Guillermo Ojeda", language: "en"
    }), {
      fetch: async () => json({ errors: [{ message: "synthetic provider failure" }] })
    }),
    (error) => error.code === "CLOUDY_GRAPHQL_ERRORS"
  );
});

test("measurement selectors reject embedded provider credentials", async () => {
  await assert.rejects(
    () => acquireMeasurementReport({
      scope: {
        surfaceId: "personal-site",
        provider: "ga4",
        kind: "traffic",
        definitionVersion: 1,
        timeZone: "UTC",
        selector: {
          propertyId: "123",
          hostname: "guilleojeda.com",
          timeZone: "UTC",
          accessToken: "must-not-be-accepted"
        }
      },
      sliceKey: "2026-12"
    }, {
      readGoogleAccessToken: async () => "token",
      fetch: async () => json({})
    }),
    (error) => error.code === "MEASUREMENT_SELECTOR_INVALID"
  );
});

test("measurement command validates its month before contacting providers", async () => {
  let calls = 0;
  await assert.rejects(
    () => acquireMeasurementReport({
      scope: {
        surfaceId: "personal-site",
        provider: "ga4",
        kind: "traffic",
        definitionVersion: 1,
        timeZone: "UTC",
        selector: {}
      },
      sliceKey: "2026-13"
    }, {
      readGoogleAccessToken: async () => { calls += 1; return "token"; }
    }),
    (error) => error.code === "MEASUREMENT_SLICE_INVALID"
  );
  assert.equal(calls, 0);
});
