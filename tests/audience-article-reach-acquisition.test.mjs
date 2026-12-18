import assert from "node:assert/strict";
import test from "node:test";

import reach from "../infra/audience-content-reach.cjs";
import {
  acquireLiveArticleReachReports,
  buildArticleReachReports,
  buildLiveArticleReachRequest
} from "../infra/audience-article-reach-acquisition.mjs";
import { normalizeReport } from "../infra/audience-measurement-store.mjs";

const paths = ["/blog/aws", "/blog/aws/"];
const selector = { id: "donde-aprendo-aws", language: "es", propertyId: "123",
  hostname: "dondeaprendoaws.com", timeZone: "America/Buenos_Aires" };
const oldSevenDay = {
  scopeId: "1960d51b9fe79a0e5fbd8d30684b704a14c62075270e616cfef3f309b267834b",
  timeZone: selector.timeZone, startDate: "2026-12-07", endDate: "2026-12-13",
  collectedAt: "2026-12-16T12:15:00.000Z", views: 17, basis: "period", qualifications: []
};

test("a fresh provider period becomes an SQL article-reach report", () => {
  const [report] = buildArticleReachReports({
    sourceId: "donde-aprendo-aws", selector, paths,
    provider: { group: { records: { "7d": oldSevenDay } } }
  });
  const sqlReport = normalizeReport(report);
  assert.equal(report.scope.kind, "article-reach");
  assert.equal(report.sliceKey, "7d");
  assert.equal(sqlReport.observations[0].metric, "article-views");
  assert.equal(sqlReport.observations[0].value, oldSevenDay.views);
  assert.equal(sqlReport.observations[0].periodEnd, "2026-12-14");
  assert.equal(sqlReport.metadata.facts.pathCount, paths.length);
  assert.equal(sqlReport.observations[0].provenance.family, "articleReachFacts");
});

test("live acquisition honors sliceKey and preserves the shared real scope ID", async () => {
  const requests = [];
  const result = await acquireLiveArticleReachReports({
    sourceId: "donde-aprendo-aws", selector, paths, sliceKey: "7d",
    now: "2026-12-17T12:00:00.000Z", accessToken: "runtime-only-token",
    fetch: async (url, options) => {
      requests.push({ url, body: JSON.parse(options.body) });
      return { ok: true, status: 200, json: async () => ({
        metricHeaders: [{ name: "screenPageViews", type: "TYPE_INTEGER" }],
        dimensionHeaders: [], rowCount: 1, rows: [{ metricValues: [{ value: "17" }] }],
        metadata: { timeZone: "America/Buenos_Aires" }
      }) };
    }
  });
  assert.deepEqual(result.eligiblePeriods, ["7d"]);
  assert.deepEqual(result.failedPeriods, []);
  assert.equal(requests.length, 1, "sliceKey prevents unrelated provider requests");
  assert.deepEqual(requests[0].body.dateRanges, [{ startDate: "2026-12-08", endDate: "2026-12-14" }]);
  assert.deepEqual(requests[0].body.metrics, [{ name: "screenPageViews" }]);
  assert.equal(result.group.records["7d"].scopeId, oldSevenDay.scopeId,
    "the live report ID matches the retained reference report");
  assert.equal(result.group.records["7d"].scopeId,
    reach.directoryArticleViewsScopeFingerprint(selector, "7d", paths));
  const prepared = buildLiveArticleReachRequest({ sourceId: "donde-aprendo-aws", selector, paths, sliceKey: "7d", now: "2026-12-17T12:00:00.000Z" });
  assert.deepEqual(prepared.body, requests[0].body);
  assert.equal(prepared.scope.id, result.group.records["7d"].scopeId);
  assert.doesNotMatch(JSON.stringify(result), /runtime-only-token/);
});

test("article reach rejects credentials in selectors and unsupported sources", () => {
  assert.throws(() => buildArticleReachReports({
    sourceId: "aws-for-engineers", selector: { propertyId: "424128490", apiKey: "not-for-a-test" },
    paths: ["/blog/example"], provider: { records: {} }
  }), /credentials/);
  assert.throws(() => buildArticleReachReports({
    sourceId: "retired-source", selector: {}, paths: ["/blog/example"], provider: { records: {} }
  }), /unsupported article reach source/);
});

test("a GA4 selector keeps finite windows that overlap tracking and marks the wider public period partial", async () => {
  const engineersSelector = {
    id: "aws-for-engineers", language: "en", propertyId: "424128490",
    hostname: "awsforengineers.com", timeZone: "UTC", recordedSince: "2026-11-01"
  };
  const now = "2026-12-18T12:00:00.000Z";
  const paths = ["/blog/aws-for-engineers"];
  const ranges = reach.supportedGoogleViewRanges(engineersSelector, now);
  assert.deepEqual(ranges.map(({ period, startDate, endDate }) => ({ period, startDate, endDate })), [
    { period: "7d", startDate: "2026-12-09", endDate: "2026-12-15" },
    { period: "30d", startDate: "2026-11-16", endDate: "2026-12-15" },
    { period: "90d", startDate: "2026-11-01", endDate: "2026-12-15" },
    { period: "12m", startDate: "2026-11-01", endDate: "2026-12-15" },
    { period: "ytd", startDate: "2026-11-01", endDate: "2026-12-15" },
    { period: "total", startDate: "2026-11-01", endDate: "2026-12-15" }
  ]);

  const requests = [];
  const acquired = await acquireLiveArticleReachReports({
    sourceId: "aws-for-engineers", selector: engineersSelector, paths, now,
    accessToken: "runtime-only-token",
    fetch: async (_url, options) => {
      const body = JSON.parse(options.body);
      requests.push(body.dateRanges[0]);
      return { ok: true, status: 200, json: async () => ({
        metricHeaders: [{ name: "screenPageViews", type: "TYPE_INTEGER" }],
        dimensionHeaders: [], rowCount: 1, rows: [{ metricValues: [{ value: body.dateRanges[0].startDate === "2026-11-01" ? "3714" : "2042" }] }],
        metadata: { timeZone: "UTC" }
      }) };
    }
  });
  assert.equal(acquired.failedPeriods.length, 0);
  assert.equal(requests.length, 6);
  assert.equal(acquired.group.records["90d"].views, 3714);
  assert.equal(Object.hasOwn(acquired.group.records["90d"], "status"), false);
  assert.equal(acquired.group.records["30d"].views, 2042);
  const reports = buildArticleReachReports({
    sourceId: "aws-for-engineers", selector: engineersSelector, paths, provider: acquired
  });
  assert.equal(reports.find(({ sliceKey }) => sliceKey === "30d").status, "complete");
  // The provider covered the actual request in full, only the wider display window is partial.
  for (const key of ["90d", "12m", "ytd"]) {
    const report = normalizeReport(reports.find(({ sliceKey }) => sliceKey === key));
    assert.equal(report.status, "complete");
    assert.equal(report.observations[0].coverage, "complete");
    assert.deepEqual([report.start, report.end], ["2026-11-01", "2026-12-16"]);
  }

  const projected = reach.makeContentReach({
    sources: [{ id: "caylent", authorId: "fixture", language: "en" },
      { id: "builder-center", authorId: "fixture", language: "en" }, { id: "aws-for-engineers" }],
    audienceHistory: { "aws-for-engineers": { ga4: engineersSelector } }
  }, {}, { publications: [{ sourceId: "aws-for-engineers", language: "en",
    title: "AWS for Engineers", publishedAt: "2026-01-01", url: "https://awsforengineers.com/blog/aws-for-engineers/" }], exclusions: [] },
  { awsForEngineers: { paths, indexConfirmed: true, reports: acquired.group.records } }, new Date(now));
  const projectedPeriod = (period) => projected.results.find((row) => row.period === period && row.language === "en");
  const projectedThirty = projectedPeriod("30d");
  const projectedNinety = projectedPeriod("90d");
  const thirtyContribution = projectedThirty.contributions.find(({ sourceId }) => sourceId === "aws-for-engineers");
  const ninetyContribution = projectedNinety.contributions.find(({ sourceId }) => sourceId === "aws-for-engineers");
  assert.equal(thirtyContribution.views, 2042);
  assert.deepEqual([thirtyContribution.startDate, thirtyContribution.endDate], ["2026-11-16", "2026-12-15"]);
  assert.equal(Object.hasOwn(thirtyContribution, "partial"), false);
  assert.equal(ninetyContribution.views, 3714);
  assert.deepEqual([ninetyContribution.startDate, ninetyContribution.endDate], ["2026-11-01", "2026-12-15"]);
  assert.equal(ninetyContribution.partial, true);
  assert.equal(reach.isValidContentReachGroup(projected), true);
});
