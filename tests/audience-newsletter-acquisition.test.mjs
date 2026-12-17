import assert from "node:assert/strict";
import test from "node:test";

import {
  acquireNewsletterReport,
  createNewsletterAcquirer,
  newsletterPublicScopes,
  newsletterPublicSliceKeys
} from "../infra/audience-newsletter-acquisition.mjs";
import { buildConfirmedPublicSnapshot, projectConfirmedMeasurementSnapshot } from "../infra/audience-measurement-projection.mjs";
import {
  acquireNewsletterEngagement,
  acquireNewsletterSnapshot,
  newsletterEngagementHistoryScopeFingerprint,
  newsletterEngagementScopeFingerprint
} from "../infra/content-stats-collector.cjs";

const now = new Date("2026-12-17T12:00:00.000Z");
const selector = { publicationId: "pub_fixture", language: "en" };

function publicConfiguration() {
  return {
    newsletter: selector,
    sources: [{ id: "simple-aws", acquisition: "automatic", selector: { ...selector } }],
    articleInventory: { publications: [], exclusions: [] },
    curated: { talks: [], books: [] }
  };
}

test("newsletter scopes expose the four SQL public families and stable period keys", () => {
  assert.deepEqual(newsletterPublicScopes(selector).map((scope) => scope.kind), [
    "newsletter-subscribers", "newsletter-emails-sent", "newsletter-email-opens", "newsletter-email-verified-clicks"
  ]);
  assert.deepEqual(newsletterPublicSliceKeys("newsletter-subscribers", now), ["current"]);
  assert.deepEqual(newsletterPublicSliceKeys("newsletter-email-opens", now), ["7d", "30d", "90d", "12m", "ytd"]);
  assert.deepEqual(newsletterPublicSliceKeys("newsletter-email-opens", now, { recordedSince: "2026-12-08" }), [
    "7d", "30d", "90d", "12m", "ytd", "total"
  ]);
});

test("provider counters become independent typed observations for stock and sent", async () => {
  const scopes = newsletterPublicScopes(selector);
  const cache = new Map();
  const options = {
    now,
    cache,
    acquireSnapshot: async () => ({ observedAt: now.toISOString(), subscribers: 42564, sent: 1892875 })
  };
  const stock = await acquireNewsletterReport(scopes[0], "current", options);
  const sent = await acquireNewsletterReport(scopes[1], "current", options);
  assert.equal(stock.status, "complete");
  assert.equal(stock.observations[0].metric, "newsletter-subscribers");
  assert.equal(stock.observations[0].unit, "subscribers");
  assert.equal(stock.observations[0].value, 42564);
  assert.equal(sent.observations[0].metric, "newsletter-emails-sent");
  assert.equal(sent.observations[0].unit, "sent");
  assert.equal(sent.observations[0].value, 1892875);
  assert.equal(cache.size, 1, "stock and sent share one provider snapshot");
});

test("a missing public group yields no replacement observation", async () => {
  const scope = newsletterPublicScopes(selector)[2];
  const report = await acquireNewsletterReport(scope, "7d", {
    now,
    acquireEngagement: async () => ({ observedAt: now.toISOString(), opens: { records: {} }, verifiedClicks: { records: {} } })
  });
  assert.equal(report.status, "partial");
  assert.deepEqual(report.observations, undefined);
});

test("an unavailable long range does not suppress an available shorter range", async () => {
  const scope = newsletterPublicScopes(selector)[2];
  const acquire = createNewsletterAcquirer({
    now,
    acquireEngagement: async () => ({
      observedAt: now.toISOString(),
      opens: { records: { "7d": { basis: "period", collectedAt: now.toISOString(), scopeId: "a".repeat(64), startDate: "2026-12-08", endDate: "2026-12-14", opens: 55 } } },
      verifiedClicks: { records: {} }
    })
  });
  const short = await acquire(scope, "7d");
  const long = await acquire(scope, "12m");
  assert.equal(short.status, "complete");
  assert.equal(short.observations[0].value, 55);
  assert.equal(long.status, "partial");
  assert.equal(long.observations, undefined);
});

test("confirmed projection consumes all four newsletter observations", async () => {
  const scopes = newsletterPublicScopes(selector);
  const options = {
    now,
    acquireSnapshot: async () => ({ observedAt: now.toISOString(), subscribers: 42564, sent: 1892875 }),
    acquireEngagement: async () => ({
      observedAt: now.toISOString(),
      opens: { records: { "7d": { basis: "period", collectedAt: now.toISOString(), scopeId: "a".repeat(64), startDate: "2026-12-08", endDate: "2026-12-14", opens: 77 } } },
      verifiedClicks: { records: { "7d": { basis: "period", collectedAt: now.toISOString(), scopeId: "b".repeat(64), startDate: "2026-12-08", endDate: "2026-12-14", clicks: 4 } } }
    })
  };
  const reports = [
    await acquireNewsletterReport(scopes[0], "current", options),
    await acquireNewsletterReport(scopes[1], "current", options),
    await acquireNewsletterReport(scopes[2], "7d", options),
    await acquireNewsletterReport(scopes[3], "7d", options)
  ].map((report, index) => ({ ...report, scope: { ...report.scope, id: `${String(index + 1).repeat(64)}` } }));
  const snapshot = {
    schemaVersion: 15,
    configuration: publicConfiguration(),
    catalog: { sources: publicConfiguration().sources, publications: [], references: {} },
    sources: publicConfiguration().sources,
    reports,
    observations: reports.flatMap((report) => report.observations ?? []),
    selections: [],
    publications: []
  };
  const projected = buildConfirmedPublicSnapshot(snapshot, { now });
  const published = projectConfirmedMeasurementSnapshot(snapshot, { now });
  assert.equal(projected.groups.newsletter.subscribers, 42564);
  assert.equal(projected.groups.newsletterEmailsSent.sent, 1892875);
  assert.equal(projected.groups.newsletterEmailOpens.records["7d"].opens, 77);
  assert.equal(projected.groups.newsletterEmailVerifiedClicks.records["7d"].clicks, 4);
  assert.equal(published.groups.newsletterEmailsSent.sent, 1892875);
  assert.equal(published.groups.newsletterEmailVerifiedClicks.records["7d"].clicks, 4);
});

test("collector snapshot adapter keeps the provider boundary and never returns the API key", async () => {
  const report = await acquireNewsletterSnapshot(selector, {}, now, {
    readBeehiivApiKey: async () => "fixture-key",
    fetch: async (url, init) => {
      assert.match(String(url), /api\.beehiiv\.com\/v2\/publications\/pub_fixture\?expand=stats$/u);
      assert.equal(init.headers.authorization, "Bearer fixture-key");
      return new Response(JSON.stringify({ data: { id: "pub_fixture", stats: { active_subscriptions: 12, total_sent: 34 } } }), {
        status: 200,
        headers: { "content-type": "application/json" }
      });
    }
  });
  assert.deepEqual(report, { observedAt: now.toISOString(), subscribers: 12, sent: 34 });
  assert.doesNotMatch(JSON.stringify(report), /fixture-key/u);
});

test("collector engagement adapter preserves rolling and reported-history records", async () => {
  const report = await acquireNewsletterEngagement(selector, {}, now, {
    recordedSince: "2025-12-01",
    readBeehiivApiKey: async () => "fixture-key",
    fetch: async (url) => {
      const parsed = new URL(url);
      const start = parsed.searchParams.get("start_date");
      const days = Number(parsed.searchParams.get("number_of_days"));
      const rows = Array.from({ length: days }, (_, index) => {
        const date = new Date(`${start}T00:00:00.000Z`);
        date.setUTCDate(date.getUTCDate() + index);
        return { date: date.toISOString().slice(0, 10), total_opens: 1, total_verified_clicks: 2 };
      });
      return new Response(JSON.stringify({ publication_id: selector.publicationId, granularity: "day", email_type: "post",
        start_date: start, number_of_days: days, data: rows }), { status: 200,
        headers: { "content-type": "application/json" } });
    }
  });
  assert.equal(report.opens.records["12m"].opens, 365);
  assert.equal(report.verifiedClicks.records.ytd.clicks, 2 * 348);
  assert.equal(report.opens.records.total.basis, "reported-history");
  assert.equal(report.opens.records.total.opens, 379);
  assert.equal(report.opens.records.total.scopeId.length, 64);
  assert.equal(report.opens.records["12m"].scopeId,
    newsletterEngagementScopeFingerprint(selector, "newsletterEmailOpens", "total_opens"));
  assert.equal(report.opens.records.total.scopeId,
    newsletterEngagementHistoryScopeFingerprint(selector, "newsletterEmailOpens", "total_opens", "2025-12-01"));
  assert.notEqual(report.opens.records.total.scopeId, report.opens.records["12m"].scopeId,
    "history and rolling records keep distinct legacy scope fingerprints");
});

test("SQL adapter uses collector records for 12m, ytd, and total instead of monthly completeness", async () => {
  const scope = newsletterPublicScopes(selector)[2];
  const groups = {
    observedAt: now.toISOString(),
    opens: { records: {
      "12m": { basis: "period", collectedAt: now.toISOString(), scopeId: "a".repeat(64), startDate: "2025-12-15", endDate: "2026-12-14", opens: 365 },
      ytd: { basis: "period", collectedAt: now.toISOString(), scopeId: "a".repeat(64), startDate: "2026-01-01", endDate: "2026-12-14", opens: 348 },
      total: { basis: "reported-history", collectedAt: now.toISOString(), scopeId: "b".repeat(64), startDate: "2025-12-01", endDate: "2026-12-14", opens: 379 }
    }},
    verifiedClicks: { records: {
      "12m": { basis: "period", collectedAt: now.toISOString(), scopeId: "c".repeat(64), startDate: "2025-12-15", endDate: "2026-12-14", clicks: 730 },
      ytd: { basis: "period", collectedAt: now.toISOString(), scopeId: "c".repeat(64), startDate: "2026-01-01", endDate: "2026-12-14", clicks: 696 },
      total: { basis: "reported-history", collectedAt: now.toISOString(), scopeId: "d".repeat(64), startDate: "2025-12-01", endDate: "2026-12-14", clicks: 758 }
    }}
  };
  const acquire = createNewsletterAcquirer({ now, acquireEngagement: async () => groups });
  for (const [kind, expected] of [["newsletter-email-opens", [365, 348, 379]], ["newsletter-email-verified-clicks", [730, 696, 758]]]) {
    const selected = newsletterPublicScopes(selector).find((item) => item.kind === kind);
    for (const [period, value] of [["12m", expected[0]], ["ytd", expected[1]], ["total", expected[2]]]) {
      const report = await acquire(selected, period);
      assert.equal(report.status, "complete");
      assert.equal(report.observations[0].value, value);
      assert.equal(report.observations[0].provenance.scopeId.length, 64);
    }
  }
  assert.equal(scope.kind, "newsletter-email-opens");
});

test("a later missing period retains the original date of each newsletter measurement", async () => {
  const scope = newsletterPublicScopes(selector)[2];
  const old = "2026-12-16T12:00:00.000Z";
  const prior = await acquireNewsletterReport(scope, "7d", { now: new Date(old),
    acquireEngagement: async () => ({ opens: { records: { "7d": {
      basis: "period", collectedAt: old, scopeId: "a".repeat(64),
      startDate: "2026-12-07", endDate: "2026-12-13", opens: 77
    } } } }) });
  const later = await acquireNewsletterReport(scope, "7d", { now: new Date("2026-12-17T12:00:00.000Z"),
    acquireEngagement: async () => ({ opens: { records: {} } }) });
  const report = { ...later, scope: { ...scope, id: "a".repeat(64) }, observations: prior.observations };
  const projected = buildConfirmedPublicSnapshot({ configuration: publicConfiguration(), reports: [report] });
  const record = projected.groups.newsletterEmailOpens.records["7d"];
  assert.equal(record.opens, 77);
  assert.equal(record.endDate, "2026-12-13");
  assert.equal(record.collectedAt, old);
});
