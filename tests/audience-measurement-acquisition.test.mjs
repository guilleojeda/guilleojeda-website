import assert from "node:assert/strict";
import test from "node:test";

import { acquireReport } from "../infra/audience-measurement-acquisition.cjs";
import { normalizeMeasurementCut } from "../scripts/build-audience-measurement-cut.mjs";

const now = new Date("2026-01-10T12:00:00.000Z");

function response(body) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

test("GA4 acquisition sends the active semantic selector and closes the requested month at D-3", async () => {
  const calls = [];
  const scope = {
    surfaceId: "personal-site",
    provider: "ga4",
    kind: "traffic",
    definitionVersion: 1,
    timeZone: "UTC",
    selector: {
      hostname: "guilleojeda.com",
      propertyId: "424203315",
      timeZone: "UTC",
      recordedSince: "2026-01-01",
    },
  };
  const report = await acquireReport(scope, "2026-01", {
    env: {},
    now,
    readGoogleAccessToken: async () => "fixture-token",
    fetch: async (url, init) => {
      calls.push({ url: String(url), init });
      const body = JSON.parse(init.body);
      assert.deepEqual(body.dateRanges, [{ startDate: "2026-01-01", endDate: "2026-01-07" }]);
      assert.deepEqual(body.dimensions.map(({ name }) => name), ["date", "pagePath"]);
      assert.match(init.headers.authorization, /^Bearer fixture-token$/u);
      return response({
        metricHeaders: [{ name: "screenPageViews", type: "TYPE_INTEGER" }],
        dimensionHeaders: [{ name: "date" }, { name: "pagePath" }],
        rowCount: 1,
        rows: [{
          dimensionValues: [{ value: "20260101" }, { value: "/es/acquisition-fixture" }],
          metricValues: [{ value: "7" }],
        }],
        metadata: { timeZone: "UTC" },
      });
    },
  });

  assert.equal(calls.length, 1);
  assert.equal(report.scope.provider, "ga4");
  assert.deepEqual(report.scope.selector, scope.selector);
  assert.equal(report.start, "2026-01-01");
  assert.equal(report.end, "2026-01-08", "the report end is exclusive after the finished D-3 day");
  assert.deepEqual(report.rows, [{ date: "2026-01-01", language: "es", languageBasis: "path", path: "/es/acquisition-fixture", views: 7 }]);
  assert.doesNotMatch(JSON.stringify(report), /fixture-token/u);
});

test("Beehiiv acquisition reads the ARN-backed credential through the injected boundary and returns a complete snapshot", async () => {
  const calls = [];
  const scope = {
    surfaceId: "simple-aws",
    provider: "beehiiv",
    kind: "subscriptionStock",
    definitionVersion: 1,
    timeZone: "UTC",
    selector: { publicationId: "pub_fixture", language: "en" },
  };
  const report = await acquireReport(scope, "2026-01", {
    env: {},
    now,
    readBeehiivApiKey: async () => "fixture-key",
    fetch: async (url, init) => {
      calls.push({ url: String(url), init });
      assert.equal(init.headers.authorization, "Bearer fixture-key");
      assert.match(String(url), /api\.beehiiv\.com\/v2\/publications\/pub_fixture\?expand=stats$/u);
      return response({ data: { id: "pub_fixture", stats: { active_subscriptions: 12 } } });
    },
  });

  assert.equal(calls.length, 1);
  assert.equal(report.scope.provider, "beehiiv");
  assert.equal(report.scope.kind, "subscriptionStock");
  assert.equal(report.start, "2026-01-10");
  assert.equal(report.end, "2026-01-11");
  assert.deepEqual(report.rows, [{ date: "2026-01-10", activeSubscriptions: 12 }]);
  assert.equal(report.coverage[0].status, "complete");
  assert.doesNotMatch(JSON.stringify(report), /fixture-key/u);

  const imported = normalizeMeasurementCut({
    history: { "simple-aws": { "2026-01": {
      schemaVersion: 1,
      source: "simple-aws",
      month: "2026-01",
      reports: { subscriptionStock: {
        selector: report.scope.selector,
        timeZone: report.scope.timeZone,
        startDate: report.start,
        endDate: "2026-01-10",
        observedAt: report.observedAt,
        status: report.coverage[0].status,
        coverage: report.coverage,
        rows: report.rows,
      } },
    } } },
    ownerInputs: {},
    protectedInput: {},
  });
  assert.equal(imported.reports[0].scope.provider, "beehiiv");
  assert.equal(imported.reports[0].scope.kind, "subscriptionStock");
  assert.deepEqual(imported.reports[0].rows, report.rows);

  const nextReport = await acquireReport(scope, "2026-01", {
    env: {},
    now: new Date("2026-01-11T12:00:00.000Z"),
    readBeehiivApiKey: async () => "fixture-key",
    fetch: async () => response({ data: { id: "pub_fixture", stats: { active_subscriptions: 13 } } }),
  });
  assert.notEqual(nextReport.observedAt, report.observedAt);
  assert.deepEqual(nextReport.rows, [{ date: "2026-01-11", activeSubscriptions: 13 }]);
});

test("Beehiiv email acquisition uses a finished D-3 subinterval and preserves partial coverage", async () => {
  let calls = 0;
  const scope = {
    surfaceId: "simple-aws",
    provider: "beehiiv",
    kind: "emailActivity",
    definitionVersion: 1,
    timeZone: "UTC",
    selector: { publicationId: "pub_fixture", language: "en" },
  };
  const report = await acquireReport(scope, "2026-01", {
    env: {},
    now,
    readBeehiivApiKey: async () => "fixture-key",
    fetch: async (url, init) => {
      calls += 1;
      assert.equal(init.headers.authorization, "Bearer fixture-key");
      const parsed = new URL(url);
      assert.equal(parsed.searchParams.get("start_date"), "2026-01-01");
      assert.equal(parsed.searchParams.get("number_of_days"), "7");
      assert.equal(parsed.searchParams.get("granularity"), "day");
      return response({
        publication_id: "pub_fixture",
        granularity: "day",
        email_type: "post",
        start_date: "2026-01-01",
        number_of_days: 7,
        data: [
          { date: "2026-01-01", total_opens: 4, total_verified_clicks: 1 },
          { date: "2026-01-07", total_opens: 0, total_verified_clicks: 0 },
        ],
      });
    },
  });

  assert.equal(calls, 1);
  assert.equal(report.start, "2026-01-01");
  assert.equal(report.end, "2026-01-08");
  assert.equal(report.coverage[0].status, "partial");
  assert.deepEqual(report.rows, [
    { date: "2026-01-01", opens: 4, uniqueOpens: null, verifiedClicks: 1, uniqueVerifiedClicks: null },
    { date: "2026-01-07", opens: 0, uniqueOpens: null, verifiedClicks: 0, uniqueVerifiedClicks: null },
  ]);
});

test("Robot product acquisition accepts provider time just after the pre-request capture", async () => {
  const capturedAt = new Date(Date.now() - 1_000);
  const generatedAt = new Date(capturedAt.getTime() + 500);
  const scope = {
    surfaceId: "robot-runner",
    provider: "robot-runner",
    kind: "product",
    definitionVersion: 1,
    timeZone: "UTC",
    selector: { source: "robot-runner", report: "product" },
  };
  const report = await acquireReport(scope, generatedAt.toISOString().slice(0, 7), {
    env: {},
    now: capturedAt,
    afterFetchNow: () => new Date(generatedAt.getTime() + 100),
    readRobotMetricsApiKey: async () => "fixture-robot-key",
    fetch: async (_url, init) => {
      assert.equal(init.headers["x-api-key"], "fixture-robot-key");
      return response({
        asOf: capturedAt.toISOString(),
        generatedAt: generatedAt.toISOString(),
        registeredUsers: 3,
        newUsers: { hours24: 1, days3: 2, days7: 3 },
        activeUsers: { hours24: 1, days3: 1, days7: 2 },
        bedrockCostUsd: { hours24: 0, days3: 0.1, days7: 0.2 },
      });
    },
  });

  assert.equal(report.scope.provider, "robot-runner");
  assert.equal(report.rows[0].date, capturedAt.toISOString().slice(0, 10));
  assert.equal(report.rows[0].registeredUsers, 3);
  assert.doesNotMatch(JSON.stringify(report), /fixture-robot-key/u);
});

test("Robot product typed acquisition emits the same bounded window observations as imported history", async () => {
  const asOf = "2026-12-12T12:00:00.000Z";
  const generatedAt = "2026-12-12T12:00:01.000Z";
  const scope = {
    id: "a".repeat(64), surfaceId: "robot-runner", provider: "robot-api", kind: "robot-product",
    definitionVersion: 1, timeZone: "UTC", selector: { source: "robot-runner", report: "product" },
  };
  const report = await acquireReport(scope, "2026-12", {
    env: {}, now: new Date("2026-12-12T12:00:02.000Z"),
    readRobotMetricsApiKey: async () => "fixture-robot-key",
    fetch: async () => response({
      asOf, generatedAt, registeredUsers: 18,
      newUsers: { hours24: 0, days3: null, days7: 4 },
      activeUsers: { hours24: null, days3: 0, days7: 2 },
      bedrockCostUsd: { hours24: 0, days3: 0.1, days7: null },
    }),
  });
  assert.equal(report.scope.provider, "robot-api");
  assert.equal(report.scope.kind, "robot-product");
  assert.deepEqual(report.rows, []);
  assert.equal(report.observations.length, 10);
  assert.deepEqual(report.observations.find((item) => item.metric === "robot-newUsers" && item.window === "days3"), {
    id: report.observations.find((item) => item.metric === "robot-newUsers" && item.window === "days3").id,
    metric: "robot-newUsers", subjectKey: "2026-12-09T12:00:00.000Z|days3", value: null, unit: "users", window: "days3",
    period: "days3", periodKey: "days3", periodStart: "2026-12-12", periodEnd: "2026-12-13", asOf,
    observedAt: generatedAt, basis: "current", provenance: {
      source: "current-state", family: "robot-product", scopeId: scope.id, period: "days3", window: "days3",
      windowStart: "2026-12-09T12:00:00.000Z", windowEnd: asOf, generatedAt,
    }, coverage: "complete",
  });
  assert.equal(report.observations.find((item) => item.metric === "robot-bedrockCostUsd" && item.window === "days7").value, null);
});

test("Robot GA4 intervals keep their finished monthly boundaries and rows separate", async () => {
  const scope = {
    surfaceId: "robot-runner",
    provider: "ga4",
    kind: "sessions",
    definitionVersion: 1,
    timeZone: "UTC",
    selector: {
      propertyId: "343213463",
      hostname: "robotrunner.io",
      timeZone: "UTC",
      recordedSince: "2026-01-01",
    },
  };
  const calls = [];
  const fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    calls.push(body.dateRanges[0]);
    const day = body.dateRanges[0].startDate.replaceAll("-", "");
    return response({
      dimensionHeaders: [{ name: "date" }],
      metricHeaders: [{ name: "sessions", type: "TYPE_INTEGER" }],
      rowCount: 1,
      rows: [{ dimensionValues: [{ value: day }], metricValues: [{ value: "8" }] }],
      metadata: { timeZone: "UTC" },
    });
  };
  const first = await acquireReport(scope, "2026-01", {
    env: {}, now: new Date("2026-01-10T12:00:00.000Z"),
    readGoogleAccessToken: async () => "fixture-token", fetch,
  });
  const second = await acquireReport(scope, "2026-02", {
    env: {}, now: new Date("2026-02-10T12:00:00.000Z"),
    readGoogleAccessToken: async () => "fixture-token", fetch,
  });

  assert.deepEqual(calls, [
    { startDate: "2026-01-01", endDate: "2026-01-07" },
    { startDate: "2026-02-01", endDate: "2026-02-07" },
  ]);
  assert.deepEqual(first.rows, [{ date: "2026-01-01", sessions: 8 }]);
  assert.deepEqual(second.rows, [{ date: "2026-02-01", sessions: 8 }]);
  assert.equal(first.end, "2026-01-08");
  assert.equal(second.end, "2026-02-08");
});

test("Robot GA4 acquisition splits the known partial day and preserves report qualifications for history", async () => {
  const scope = {
    surfaceId: "robot-runner",
    provider: "ga4",
    kind: "traffic",
    definitionVersion: 1,
    timeZone: "UTC",
    selector: {
      propertyId: "343213463",
      hostname: "robotrunner.io",
      timeZone: "UTC",
      recordedSince: "2026-12-07",
    },
  };
  const report = await acquireReport(scope, "2026-12", {
    env: {},
    now: new Date("2026-12-11T12:00:00.000Z"),
    readGoogleAccessToken: async () => "fixture-token",
    fetch: async (_url, init) => {
      const body = JSON.parse(init.body);
      assert.deepEqual(body.dateRanges, [{ startDate: "2026-12-07", endDate: "2026-12-08" }]);
      return response({
        dimensionHeaders: [{ name: "date" }, { name: "pagePath" }, { name: "customEvent:content_language" }],
        metricHeaders: [{ name: "screenPageViews", type: "TYPE_INTEGER" }],
        rowCount: 2,
        rows: [
          { dimensionValues: [{ value: "20261207" }, { value: "/" }, { value: "en" }], metricValues: [{ value: "3" }] },
          { dimensionValues: [{ value: "20261208" }, { value: "/" }, { value: "en" }], metricValues: [{ value: "4" }] },
        ],
        metadata: { timeZone: "UTC" },
      });
    },
  });

  assert.equal(report.status, "complete");
  assert.deepEqual(report.qualifications, ["partial-day-overlap"]);
  assert.deepEqual(report.partialDays, ["2026-12-07"]);
  assert.deepEqual(report.coverage, [
    { start: "2026-12-07", end: "2026-12-08", status: "partial" },
    { start: "2026-12-08", end: "2026-12-09", status: "complete" },
  ]);

  const imported = normalizeMeasurementCut({
    history: { "robot-runner": { "2026-12": {
      schemaVersion: 1,
      source: "robot-runner",
      month: "2026-12",
      reports: {
        traffic: {
          selector: report.scope.selector,
          timeZone: report.scope.timeZone,
          startDate: report.start,
          endDate: "2026-12-08",
          observedAt: report.observedAt,
          status: report.status,
          qualifications: report.qualifications,
          partialDays: report.partialDays,
          coverage: report.coverage,
          rows: report.rows,
        },
      },
    } } },
    ownerInputs: {},
    protectedInput: {},
  });
  assert.deepEqual(imported.historicalReports[0].qualifications, ["partial-day-overlap"]);
  assert.deepEqual(imported.historicalReports[0].coverage, report.coverage);
});

test("GA4 provider qualifications stay report-level when coverage is globally sampled", async () => {
  const scope = {
    surfaceId: "robot-runner",
    provider: "ga4",
    kind: "sessions",
    definitionVersion: 1,
    timeZone: "UTC",
    selector: {
      propertyId: "343213463",
      hostname: "robotrunner.io",
      timeZone: "UTC",
      recordedSince: "2026-01-01",
    },
  };
  const report = await acquireReport(scope, "2026-01", {
    env: {},
    now: new Date("2026-01-10T12:00:00.000Z"),
    readGoogleAccessToken: async () => "fixture-token",
    fetch: async () => response({
      dimensionHeaders: [{ name: "date" }],
      metricHeaders: [{ name: "sessions", type: "TYPE_INTEGER" }],
      rowCount: 1,
      rows: [{ dimensionValues: [{ value: "20260101" }], metricValues: [{ value: "8" }] }],
      metadata: { timeZone: "UTC", samplingMetadatas: [{ samplesReadCount: "1" }] },
    }),
  });

  assert.equal(report.status, "partial");
  assert.deepEqual(report.qualifications, ["sampled"]);
  assert.deepEqual(report.coverage, [{ start: "2026-01-01", end: "2026-01-08", status: "partial" }]);
});

test("Robot traffic retains provider-wide and day-local qualifications together", async () => {
  const scope = {
    surfaceId: "robot-runner",
    provider: "ga4",
    kind: "traffic",
    definitionVersion: 1,
    timeZone: "UTC",
    selector: {
      propertyId: "343213463",
      hostname: "robotrunner.io",
      timeZone: "UTC",
      recordedSince: "2026-12-07",
    },
  };
  const report = await acquireReport(scope, "2026-12", {
    env: {},
    now: new Date("2026-12-11T12:00:00.000Z"),
    readGoogleAccessToken: async () => "fixture-token",
    fetch: async () => response({
      dimensionHeaders: [{ name: "date" }, { name: "pagePath" }, { name: "customEvent:content_language" }],
      metricHeaders: [{ name: "screenPageViews", type: "TYPE_INTEGER" }],
      rowCount: 2,
      rows: [
        { dimensionValues: [{ value: "20261207" }, { value: "/" }, { value: "en" }], metricValues: [{ value: "3" }] },
        { dimensionValues: [{ value: "20261208" }, { value: "/" }, { value: "en" }], metricValues: [{ value: "4" }] },
      ],
      metadata: { timeZone: "UTC", dataLossFromOtherRow: true },
    }),
  });

  assert.equal(report.status, "partial");
  assert.deepEqual(report.qualifications, ["other-row", "partial-day-overlap"]);
  assert.deepEqual(report.partialDays, ["2026-12-07"]);
  assert.deepEqual(report.coverage, [{ start: "2026-12-07", end: "2026-12-09", status: "partial" }]);
});

test("Hashnode rejects a failed page without returning a valid prefix snapshot", async () => {
  const scope = {
    surfaceId: "cloudy-things",
    provider: "hashnode",
    kind: "counterSnapshot",
    definitionVersion: 1,
    timeZone: "UTC",
    selector: { authorName: "Guillermo Ojeda", language: "en" },
  };
  let page = 0;
  await assert.rejects(
    () => acquireReport(scope, "2026-01", {
      env: {}, now: new Date("2026-01-10T12:00:00.000Z"),
      fetch: async () => {
        page += 1;
        if (page === 1) return response({ data: { user: {
          username: "GuilleOjeda", name: "Guillermo Ojeda",
          posts: { edges: [{ node: { title: "Old", url: "https://blog.guilleojeda.com/old", publishedAt: "2025-01-01T00:00:00.000Z", views: 5 } }], pageInfo: { hasNextPage: true, endCursor: "cursor-1" } },
        } } });
        return response({ errors: [{ message: "synthetic second page failure" }] });
      },
    }),
    (error) => /^CLOUDY_/u.test(error?.code ?? "")
  );
  assert.equal(page, 2);
});

test("Hashnode snapshot dates use capture day while retaining older publication dates", async () => {
  const scope = {
    surfaceId: "cloudy-things",
    provider: "hashnode",
    kind: "counterSnapshot",
    definitionVersion: 1,
    timeZone: "UTC",
    selector: { authorName: "Guillermo Ojeda", language: "en" },
  };
  const capturedAt = new Date("2026-01-10T12:00:00.000Z");
  const report = await acquireReport(scope, "2026-01", {
    env: {}, now: capturedAt,
    fetch: async () => response({ data: { user: {
      username: "GuilleOjeda", name: "Guillermo Ojeda",
      posts: { edges: [{ node: {
        title: "Old publication",
        url: "https://blog.guilleojeda.com/old-publication",
        publishedAt: "2025-01-01T00:00:00.000Z",
        views: 5,
      } }], pageInfo: { hasNextPage: false, endCursor: null } },
    } } }),
  });

  assert.equal(report.start, "2026-01-10");
  assert.equal(report.end, "2026-01-11");
  assert.deepEqual(report.rows, [{
    date: "2026-01-10",
    observedAt: capturedAt.toISOString(),
    contentId: "https://blog.guilleojeda.com/old-publication",
    title: "Old publication",
    language: "en",
    publishedAt: "2025-01-01T00:00:00.000Z",
    views: 5,
  }]);
});

test("YouTube snapshots retain recording language and attribution scope on the capture day", async () => {
  const scope = {
    surfaceId: "youtube",
    provider: "youtube",
    kind: "recordings",
    definitionVersion: 1,
    timeZone: "UTC",
    selector: {
      recordings: [{ videoId: "QKM876A_AM4", language: "es", scope: "attributable" }],
    },
  };
  const report = await acquireReport(scope, "2026-01", {
    env: {}, now: new Date("2026-01-10T12:00:00.000Z"),
    readYoutubeApiKey: async () => "fixture-youtube-key",
    fetch: async (url, init) => {
      const parsed = new URL(url);
      assert.equal(parsed.searchParams.get("id"), "QKM876A_AM4");
      assert.equal(parsed.searchParams.get("part"), "statistics");
      assert.equal(parsed.searchParams.get("key"), "fixture-youtube-key");
      return response({ items: [{ id: "QKM876A_AM4", statistics: { viewCount: "19" } }] });
    },
  });

  assert.equal(report.start, "2026-01-10");
  assert.equal(report.end, "2026-01-11");
  assert.deepEqual(report.rows, []);
  assert.equal(report.observations.length, 1);
  assert.deepEqual(report.observations[0], {
    id: report.observations[0].id,
    metric: "recording-views",
    recordingId: "QKM876A_AM4",
    subjectKey: "recording:QKM876A_AM4",
    language: "es",
    value: 19,
    unit: "views",
    periodStart: "2026-01-10",
    periodEnd: "2026-01-11",
    asOf: "2026-01-10T12:00:00.000Z",
    observedAt: "2026-01-10T12:00:00.000Z",
    basis: "cumulative",
    provenance: { source: "youtube", videoId: "QKM876A_AM4", scopeId: null },
    coverage: "complete"
  });
});

test("personal GA4 visitors keep the actual observation window, exclusions and partial coverage", async () => {
  const scope = {
    surfaceId: "personal-site", provider: "ga4", kind: "visitors", definitionVersion: 1, timeZone: "UTC",
    selector: { hostname: "guilleojeda.com", propertyId: "424203315", timeZone: "UTC", recordedSince: "2026-01-01" }
  };
  let body;
  const report = await acquireReport(scope, "2026-01", {
    env: {}, now, readGoogleAccessToken: async () => "fixture-token",
    fetch: async (url, init) => {
      assert.match(String(url), /properties\/424203315:runReport/);
      body = JSON.parse(init.body);
      return response({
        dimensionHeaders: [{ name: "newVsReturning" }],
        metricHeaders: [{ name: "totalUsers", type: "TYPE_INTEGER" }],
        rowCount: 2, metadata: { timeZone: "UTC", subjectToThresholding: true },
        rows: ["new", "returning"].map((value, i) => ({
          dimensionValues: [{ value }], metricValues: [{ value: String([7, 4][i]) }]
        }))
      });
    }
  });
  assert.deepEqual(body.dateRanges, [{ startDate: "2026-01-01", endDate: "2026-01-07" }]);
  assert.deepEqual(body.dimensions, [{ name: "newVsReturning" }]);
  assert.deepEqual(body.metrics, [{ name: "totalUsers" }]);
  const filters = body.dimensionFilter.andGroup.expressions;
  assert.ok(filters.some(({ filter }) => filter?.fieldName === "hostName" &&
    filter.stringFilter.matchType === "EXACT" && filter.stringFilter.value === "guilleojeda.com"));
  const excluded = filters.find(({ notExpression }) => notExpression?.filter.fieldName === "sessionCampaignName");
  assert.deepEqual(excluded.notExpression.filter.inListFilter.values.slice().sort(),
    ["phase3-verify-20261208-en", "phase3-verify-20261208-es"]);
  assert.equal(report.status, "partial");
  assert.ok(report.qualifications.includes("thresholding"));
  assert.deepEqual(report.observations.map(({ metric, value, periodStart, periodEnd, unit, coverage }) =>
    [metric, value, periodStart, periodEnd, unit, coverage]).sort(), [
    ["ga4-new", 7, "2026-01-01", "2026-01-08", "users", "partial"],
    ["ga4-returning", 4, "2026-01-01", "2026-01-08", "users", "partial"]
  ]);
  assert.doesNotMatch(JSON.stringify(report), /fixture-token/);
});

for (const [source, hostname, path, basis] of [
  ["personal-site", "guilleojeda.com", "/es/aws", "path"],
  ["donde-aprendo-aws", "dondeaprendoaws.com", "/blog/aws", "path"],
  ["robot-runner", "robotrunner.io", "/jugar", "native"]
]) {
  test(`candidate GA4 keeps the basis of article language through import for ${source}`, async () => {
    const selector = { propertyId: "424203315", hostname, timeZone: "UTC", recordedSince: "2026-01-01" };
    const reports = {};
    for (const kind of ["traffic", "inbound", "outbound"]) {
      const scope = { surfaceId: source, provider: "ga4", kind, definitionVersion: 1, timeZone: "UTC", selector };
      const report = await acquireReport(scope, "2026-01", {
        env: {}, now, readGoogleAccessToken: async () => "fixture-token",
        fetch: async (_, init) => {
          const { dimensions, metrics } = JSON.parse(init.body);
          const values = { date: "20260101", pagePath: path, landingPage: path,
            sessionSource: "google", sessionMedium: "organic", sessionCampaignName: "news",
            linkDomain: "meetup.com", "customEvent:content_language": "es" };
          assert.equal(dimensions.some(d => d.name === "customEvent:content_language"), basis === "native");
          return response({ dimensionHeaders: dimensions, metricHeaders: [{ ...metrics[0], type: "TYPE_INTEGER" }],
            metadata: { timeZone: "UTC" }, rowCount: 1, rows: [{
              dimensionValues: dimensions.map(({ name }) => ({ value: values[name] })), metricValues: [{ value: "7" }]
            }] });
        }
      });
      assert.equal(report.rows[0].language, "es");
      assert.equal(report.rows[0].path, path);
      reports[kind] = { ...report, selector, timeZone: "UTC", startDate: "2026-01-01", endDate: "2026-01-07" };
    }
    const stored = JSON.parse(JSON.stringify({
      schemaVersion: 1, source, month: "2026-01", reports
    }));
    const cut = normalizeMeasurementCut({ history: { [source]: { "2026-01": stored } }, ownerInputs: {}, protectedInput: {} });
    assert.equal(cut.historicalReports.length, 3);
    for (const report of [...Object.values(stored.reports), ...cut.historicalReports]) {
      assert.equal(report.rows[0].languageBasis ?? report.languageBasis, basis);
    }
  });
}

function beehiivStatsPost(id, platform, opens) {
  return {
    id, platform, status: "confirmed", title: "Identical issue title",
    publish_date: Date.parse("2026-01-02T23:59:00Z") / 1000,
    stats: {
      ...(platform === "email" ? {} : { web: { views: 21 } }),
      ...(platform === "web" ? {} : { email: { opens, verified_clicks: 4 } }),
    },
    content: "private-body-canary",
  };
}

function acquirePostStats(posts) {
  return acquireReport({
    surfaceId: "simple-aws", provider: "beehiiv", kind: "postStats",
    definitionVersion: 1, timeZone: "UTC", selector: { publicationId: "pub_fixture", language: "en" },
  }, "2026-01", {
    env: {}, now, readBeehiivApiKey: async () => "fixture-key",
    fetch: async () => response({ data: posts, limit: 100, page: 1, total_results: posts.length, total_pages: 1 }),
  });
}

function importPostStats(report) {
  return normalizeMeasurementCut({
    history: { "simple-aws": { "2026-01": {
      schemaVersion: 1, source: "simple-aws", month: "2026-01",
      reports: { postStats: {
        selector: report.scope.selector, timeZone: "UTC", startDate: report.start, end: report.end,
        observedAt: report.observedAt, coverage: report.coverage, rows: report.rows,
      } },
    } } },
    ownerInputs: {}, protectedInput: {},
  }).reports[0].rows;
}

test("F7 Beehiiv post identity survives candidate acquisition without URLs or raw provider content", async () => {
  const report = await acquirePostStats([
    beehiivStatsPost("post_combined", "both", 14), beehiivStatsPost("post_article", "web"),
    beehiivStatsPost("post_send", "email", 0),
  ]);
  assert.doesNotMatch(JSON.stringify(report), /fixture-key|private-body-canary/u);
  const facts = rows => rows.map(row =>
    [row.providerId, row.platform, row.publishedAt, row.webViews, row.email.opens ?? null]).sort();
  const expected = [
    ["post_article", "web", "2026-01-02T23:59:00.000Z", 21, null],
    ["post_combined", "both", "2026-01-02T23:59:00.000Z", 21, 14],
    ["post_send", "email", "2026-01-02T23:59:00.000Z", null, 0],
  ];
  assert.deepEqual(facts(report.rows), expected);
  assert.deepEqual(facts(importPostStats(report)), expected);
});

test("F4 Beehiiv postStats shares one complete provider fetch across publication months", async () => {
  const cache = new Map();
  const january = beehiivStatsPost("post_january", "email", 8);
  const february = { ...beehiivStatsPost("post_february", "both", 11),
    publish_date: Date.parse("2026-02-03T12:00:00Z") / 1000 };
  let calls = 0;
  const scope = {
    surfaceId: "simple-aws", provider: "beehiiv", kind: "postStats",
    definitionVersion: 1, timeZone: "UTC", selector: { publicationId: "pub_fixture", language: "en" }
  };
  const options = {
    env: {}, now: new Date("2026-03-10T12:00:00.000Z"), cache,
    readBeehiivApiKey: async () => "fixture-key",
    fetch: async (url) => {
      calls += 1;
      assert.equal(new URL(url).searchParams.get("expand[]"), "stats");
      return response({ data: [january, february], limit: 100, page: 1, total_results: 2, total_pages: 1 });
    }
  };
  const januaryReport = await acquireReport(scope, "2026-01", options);
  const februaryReport = await acquireReport(scope, "2026-02", options);
  assert.equal(calls, 1, "all monthly reports reuse the one complete Beehiiv page set");
  assert.deepEqual(januaryReport.rows.map(({ providerId }) => providerId), ["post_january"]);
  assert.deepEqual(februaryReport.rows.map(({ providerId }) => providerId), ["post_february"]);
  assert.equal(januaryReport.rows[0].publishedAt.slice(0, 7), "2026-01");
  assert.equal(februaryReport.rows[0].publishedAt.slice(0, 7), "2026-02");
  assert.notEqual(januaryReport.observedAt, januaryReport.rows[0].publishedAt,
    "publication date remains separate from the observation timestamp");
});

test("F7 distinct Beehiiv sends may share every descriptive field", async () => {
  const report = await acquirePostStats([beehiivStatsPost("post_b", "email", 5), beehiivStatsPost("post_a", "email", 3)]);
  assert.deepEqual(report.rows.map(row => [row.providerId, row.email.opens]).sort(), [["post_a", 3], ["post_b", 5]]);
});

test("F7 cut normalization preserves independent send IDs and never invents one for legacy rows", async () => {
  const report = await acquirePostStats([beehiivStatsPost("post_a", "email", 3)]);
  const { providerId, ...legacy } = report.rows[0];
  assert.deepEqual(importPostStats({ ...report, rows: [legacy] }), [legacy]);
  const rows = ["post_a", "post_b"].map(id => ({ ...legacy, providerId: id }));
  assert.deepEqual(importPostStats({ ...report, rows }).map(row => row.providerId).sort(), ["post_a", "post_b"]);
});

test("F7 a changed title does not make a repeated provider ID a second post", async () => {
  const post = beehiivStatsPost("post_once", "email", 8);
  await assert.rejects(acquirePostStats([post, { ...post, title: "New title" }]),
    error => error.code === "BEEHIIV_POST_ID_REPEATED");
});
