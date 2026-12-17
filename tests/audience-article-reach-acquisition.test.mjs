import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";

import reach from "../infra/audience-content-reach.cjs";
import {
  acquireLiveArticleReachReports,
  buildArticleReachReports,
  buildLiveArticleReachRequest
} from "../infra/audience-article-reach-acquisition.mjs";
import { normalizeReport } from "../infra/audience-measurement-store.mjs";

const evidenceRoot = fileURLToPath(new URL("../../evidence/delivery-aurora-phase9/", import.meta.url));

async function readJson(relativePath) {
  return JSON.parse(await readFile(`${evidenceRoot}${relativePath}`, "utf8"));
}

const state = await readJson("reference/state.json");
const traffic = await readJson("reports/donde-aprendo-aws-traffic.json");
const paths = state.articleReachFacts.donde.paths;
const selector = { ...traffic.scope.selector, id: "donde-aprendo-aws", language: "es" };
const oldSevenDay = state.articleReachFacts.donde.reports["7d"];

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
