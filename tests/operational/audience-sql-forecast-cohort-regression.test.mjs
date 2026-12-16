import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

const enabled = process.env.RUN_AUDIENCE_MEASUREMENTS_ACCEPTANCE === "1";
const options = {
  skip: enabled ? false : "Set RUN_AUDIENCE_MEASUREMENTS_ACCEPTANCE=1 and use a disposable forecast database",
  timeout: 20 * 60 * 1000,
};
const databasePattern = /^audience_catalog_test_[a-z0-9_]+$/u;
const configRevision = "e".repeat(40);
const activityId = "article:personal-site:en";
const selector = { propertyId: "424203315", hostname: "guilleojeda.com", timeZone: "UTC", recordedSince: "2026-01-01" };

function scope(kind) {
  return { surfaceId: "personal-site", provider: "ga4", kind, definitionVersion: 1, timeZone: "UTC", selector };
}

function report(kind, sliceKey, rows, qualifications) {
  return {
    scope: scope(kind), sliceKey, start: "2026-01-01", end: "2027-04-01",
    observedAt: "2027-04-02T00:00:00.000Z",
    coverage: [{ start: "2026-01-01", end: "2027-04-01", status: "complete" }],
    qualifications: { instrumentation: qualifications }, rows,
  };
}

function event(query, method = "GET") {
  const rawQueryString = new URLSearchParams(query).toString();
  return { version: "2.0", routeKey: "$default", rawPath: "/api/audience/forecast", path: "/api/audience/forecast",
    rawQueryString, headers: { accept: "application/json" }, queryStringParameters: query,
    requestContext: { http: { method, path: "/api/audience/forecast", protocol: "HTTP/1.1" } } };
}

function body(response) {
  assert.equal(response.statusCode, 200, response.body);
  return JSON.parse(response.body);
}

function artifact() {
  return {
    revision: configRevision,
    previousRevision: null,
    sources: [{ id: "personal-site", acquisition: "manual", language: null, selector }],
    references: {
      talks: [], deliveries: [], recordings: [], books: [], courses: [], effort: [],
      activities: [{ id: activityId, type: "article", surface: "personal-site", language: "en", title: "Cohort regression" }],
      assumptions: [],
    },
    measurement: { schemaVersion: 15, definitionVersion: 1, selectors: { "personal-site": { ga4: selector } } },
  };
}

function trafficRows() {
  return [
    { date: "2026-01-01", language: "en", path: "/a", views: 1 },
    { date: "2026-01-10", language: "en", path: "/b", views: 10 },
  ];
}

function outboundRows() {
  return [
    { date: "2026-01-02", language: "en", path: "/a", destinationId: "robot-runner", clicks: 10 },
    { date: "2026-02-05", language: "en", path: "/a", destinationId: "robot-runner", clicks: 900 },
    ...Array.from({ length: 101 }, (_, index) => ({ date: "2026-01-15", language: "en", path: "/unowned",
      destinationId: `irrelevant-${index}`, clicks: 1 })),
  ];
}

function selectedQuery(horizon, articleBasis) {
  return { horizon: String(horizon), language: "en", metric: "reach", sort: "total", surface: "personal-site",
    ...(articleBasis ? { articleBasis } : {}) };
}

test("forecast cohorts keep own windows, route aliases and sparse destinations bounded", options, async (t) => {
  assert.match(process.env.AUDIENCE_CATALOG_DATABASE ?? "", databasePattern);
  const catalog = await import("../../scripts/audience-catalog.mjs");
  const measurements = await import("../../scripts/audience-measurements.mjs");
  const runCatalog = (command, api) => catalog.runCatalog(command, { dataApi: api });
  const runMeasurements = (command, api) => measurements.runAudienceMeasurements(command, { dataApi: api });
  const writer = await catalog.createCatalogDataApi(process.env);
  const reader = await catalog.createCatalogDataApi(process.env);
  await runCatalog({ action: "migrate" }, writer);
  await runMeasurements({ action: "migrate" }, writer);
  await runCatalog({ action: "config", operationId: `f6-regression-config-${randomUUID()}`, expectedConfigRevision: null,
    artifact: artifact() }, writer);
  const publicationIds = new Map();
  for (const publication of [
    { providerId: "regression-a", title: "A", sourceId: "personal-site", language: "en", publishedAt: "2026-01-01", url: "https://guilleojeda.com/a" },
    { providerId: "regression-b", title: "B", sourceId: "personal-site", language: "en", publishedAt: "2026-01-10", url: "https://guilleojeda.com/b" },
    { providerId: "regression-zero", title: "Zero", sourceId: "personal-site", language: "en", publishedAt: "2026-01-01", url: "https://guilleojeda.com/zero" },
  ]) {
    await runCatalog({ action: "add", operationId: `f6-regression-publication-${randomUUID()}`, publication }, writer);
    const saved = await runCatalog({ action: "get", sourceId: publication.sourceId, providerId: publication.providerId }, reader);
    publicationIds.set(publication.providerId, saved.publication.id);
  }
  const broad = [
    { start: "2026-01-01", end: "2027-04-01", section: "/", reference: "regression-broad", exhaustive: true },
    { start: "2026-01-01", end: "2027-04-01", section: "/", reference: "regression-broad-secondary", exhaustive: true },
    { start: "2026-01-01", end: "2027-04-01", paths: ["/a"], reference: "regression-specific", exhaustive: true },
  ];
  const paths = [
    { surfaceId: "personal-site", path: "/a", publicationId: publicationIds.get("regression-a"), validStart: "2026-01-01", validEnd: "2028-01-01" },
    { surfaceId: "personal-site", path: "/b", publicationId: publicationIds.get("regression-b"), validStart: "2026-01-10", validEnd: "2028-01-01" },
    { surfaceId: "personal-site", path: "/zero", publicationId: publicationIds.get("regression-zero"), validStart: "2026-01-01", validEnd: "2028-01-01" },
    { surfaceId: "personal-site", path: "/shadow-a", publicationId: publicationIds.get("regression-a"), validStart: "2026-01-01", validEnd: "2028-01-01" },
  ];
  const trafficReport = report("traffic", "cohort-regression-traffic", trafficRows(), broad);
  const outboundReport = report("outbound", "cohort-regression-outbound", outboundRows(), broad);
  const config = await runCatalog({ action: "status" }, reader);
  await runMeasurements({ action: "import", operationId: `f6-regression-import-${randomUUID()}`,
    expectedConfigRevision: config.configRevision, publicationPaths: paths,
    reports: [{ report: trafficReport, expectedReportRevision: null }, { report: outboundReport, expectedReportRevision: null }] }, writer);
  const forecast = await import(`../../infra/audience-sql-forecast.mjs?f6reg=${Date.now()}`);
  const cohortRows = [];
  const baseReader = reader;
  const dataApi = async (operation, input, sdkOptions) => {
    const result = await baseReader(operation, input, sdkOptions);
    if (operation === "ExecuteStatement" && input?.sql?.includes("outbound_grouped")) {
      cohortRows.push(result.records?.length ?? 0);
    }
    return result;
  };
  const handler = forecast.createAudienceForecastHandler({ dataApi, now: () => new Date("2027-04-01T12:00:00.000Z") });
  async function selected(horizon, articleBasis) {
    const query = selectedQuery(horizon, articleBasis);
    const summary = body(await handler(event(query)));
    return body(await handler(event({ ...query, activityId, configRevision: summary.versions.configRevision,
      dataRevision: String(summary.versions.dataRevision), calculationVersion: String(summary.versions.calculationVersion) })));
  }
  function selectedActivity(result) {
    const value = result.activities.find((item) => item.id === activityId);
    assert.ok(value);
    return value;
  }
  for (const [horizon, expected] of [[30, { numerator: 10, denominator: 11, value: 10 / 11 }], [365, { numerator: 910, denominator: 11, value: 910 / 11 }]]) {
    const activity = selectedActivity(await selected(horizon));
    const rate = activity.baseline.evidence.outboundRates.find(({ destination }) => destination === "robot-runner");
    assert.deepEqual({ numerator: rate?.numerator, denominator: rate?.denominator, value: rate?.value }, expected,
      `the ${horizon}-day destination rate uses only facts inside each publication window`);
    assert.equal(activity.baseline.evidence.outboundRates.some(({ destination }) => destination.startsWith("irrelevant-")), false);
    if (horizon === 30) {
      const qualificationReferences = new Set((activity.baseline.evidence.qualifications ?? []).map(({ reference }) => reference));
      assert.ok(qualificationReferences.has("regression-broad"), "caller retains broad instrumentation evidence");
      assert.ok(qualificationReferences.has("regression-broad-secondary"), "caller retains a second applicable broad claim");
      assert.ok(qualificationReferences.has("regression-specific"), "caller retains the more specific applicable claim");
    }
  }
  assert.ok(cohortRows.length > 0);
  assert.ok(Math.max(...cohortRows) <= 7, `cohort SQL rows stayed sparse: ${cohortRows.join(",")}`);

  await t.test("valid samples and rates retain mixed language provenance", async () => {
    const currentTraffic = await runMeasurements({ action: "get-report", scope: scope("traffic"), sliceKey: "cohort-regression-traffic" }, reader);
    const currentOutbound = await runMeasurements({ action: "get-report", scope: scope("outbound"), sliceKey: "cohort-regression-outbound" }, reader);
    const config = await runCatalog({ action: "status" }, reader);
    const originalTraffic = { ...currentTraffic.report, rows: currentTraffic.rows, coverage: currentTraffic.coverage };
    const originalOutbound = { ...currentOutbound.report, rows: currentOutbound.rows, coverage: currentOutbound.coverage };
    const applyVariant = async (trafficRows, outboundRows) => {
      const storedTraffic = await runMeasurements({ action: "get-report", scope: scope("traffic"), sliceKey: "cohort-regression-traffic" }, reader);
      const storedOutbound = await runMeasurements({ action: "get-report", scope: scope("outbound"), sliceKey: "cohort-regression-outbound" }, reader);
      await runMeasurements({ action: "replace-report", operationId: `f6-mixed-language-traffic-${randomUUID()}`,
        expectedConfigRevision: config.configRevision, expectedReportRevision: storedTraffic.report.revision,
        report: { ...storedTraffic.report, rows: trafficRows, coverage: storedTraffic.coverage, qualifications: { instrumentation: broad } } }, writer);
      await runMeasurements({ action: "replace-report", operationId: `f6-mixed-language-outbound-${randomUUID()}`,
        expectedConfigRevision: config.configRevision, expectedReportRevision: storedOutbound.report.revision,
        report: { ...storedOutbound.report, rows: outboundRows, coverage: storedOutbound.coverage, qualifications: { instrumentation: broad } } }, writer);
    };
    const trafficFor = ({ a = [], b = [] } = {}) => currentTraffic.rows.map((row) => {
      if (row.path === "/a" && row.date === "2026-01-01") return { ...row, languageBasis: "native", views: 11 };
      return row;
    }).concat(a, b);
    const outboundFor = ({ a = [], b = [] } = {}) => currentOutbound.rows.map((row) => {
      if (row.path === "/a" && row.date === "2026-01-02" && row.destinationId === "robot-runner") {
        return { ...row, languageBasis: "native" };
      }
      return row;
    }).concat(a, b);
    try {
      const variants = [
        {
          name: "same-day",
          traffic: trafficFor({ a: [{ date: "2026-01-01", language: "en", languageBasis: "path", path: "/shadow-a", views: 12 }] }),
          outbound: outboundFor({ a: [{ date: "2026-01-02", language: "en", languageBasis: "path", path: "/shadow-a", destinationId: "robot-runner", clicks: 12 }] }),
          sample: { value: 23, languageBases: ["native", "path"], languageBasis: "mixed" },
        },
        {
          name: "different-days",
          traffic: trafficFor({ a: [{ date: "2026-01-02", language: "en", languageBasis: "path", path: "/shadow-a", views: 12 }] }),
          outbound: outboundFor({ a: [{ date: "2026-01-03", language: "en", languageBasis: "path", path: "/shadow-a", destinationId: "robot-runner", clicks: 12 }] }),
          sample: { value: 23, languageBases: ["native", "path"], languageBasis: "mixed" },
        },
        {
          name: "cross-piece-rate",
          traffic: trafficFor({ a: [{ date: "2026-01-01", language: "en", languageBasis: "path", path: "/shadow-a", views: 12 }] }),
          outbound: outboundFor({ b: [{ date: "2026-01-11", language: "en", languageBasis: "path", path: "/b", destinationId: "robot-runner", clicks: 12 }] }),
          sample: { value: 23, languageBases: ["native", "path"], languageBasis: "mixed" },
          secondSample: { value: 10, languageBases: ["legacy"], languageBasis: "legacy" },
        },
      ];
      for (const variant of variants) {
        await applyVariant(variant.traffic, variant.outbound);
        const activity = selectedActivity(await selected(30));
        const sample = activity.baseline.evidence.samples.find(({ publicationId }) => publicationId === publicationIds.get("regression-a"));
        assert.deepEqual({ value: sample?.value, languageBases: sample?.languageBases, languageBasis: sample?.languageBasis }, variant.sample, variant.name);
        const zeroSample = activity.baseline.evidence.samples.find(({ publicationId }) => publicationId === publicationIds.get("regression-zero"));
        assert.deepEqual({ value: zeroSample?.value, languageBases: zeroSample?.languageBases, languageBasis: zeroSample?.languageBasis },
          { value: 0, languageBases: [], languageBasis: "selection" }, variant.name + " empty language origin");
        if (variant.secondSample) {
          const second = activity.baseline.evidence.samples.find(({ publicationId }) => publicationId === publicationIds.get("regression-b"));
          assert.deepEqual({ value: second?.value, languageBases: second?.languageBases, languageBasis: second?.languageBasis }, variant.secondSample, variant.name + " denominator origin");
        }
        const rate = activity.baseline.evidence.outboundRates.find(({ destination }) => destination === "robot-runner");
        assert.deepEqual({ numerator: rate?.numerator, denominator: rate?.denominator, languageBases: rate?.languageBases, languageBasis: rate?.languageBasis },
          { numerator: 22, denominator: 33, languageBases: ["native", "path"], languageBasis: "mixed" }, variant.name + " rate");
        assert.equal(activity.baseline.evidence.outboundRates.some(({ destination }) => destination.startsWith("irrelevant-")), false,
          variant.name + " excludes other destinations");
      }
      const readRequestedRate = async (destination) => {
        const query = { ...selectedQuery(30), metric: "growth", destination };
        const summary = body(await handler(event(query)));
        const detail = body(await handler(event({ ...query, activityId, configRevision: summary.versions.configRevision,
          dataRevision: String(summary.versions.dataRevision), calculationVersion: String(summary.versions.calculationVersion) })));
        return selectedActivity(detail).baseline.evidence.outboundRates.find((row) => row.destination === destination);
      };
      const emptyRate = await readRequestedRate("empty-destination");
      assert.deepEqual({ value: emptyRate?.value, languageBases: emptyRate?.languageBases, languageBasis: emptyRate?.languageBasis },
        { value: 0, languageBases: [], languageBasis: "selection" }, "configured destination without clicks keeps selection origin");
      const storedOutbound = await runMeasurements({ action: "get-report", scope: scope("outbound"), sliceKey: "cohort-regression-outbound" }, reader);
      await runMeasurements({ action: "replace-report", operationId: `f6-mixed-language-zero-${randomUUID()}`,
        expectedConfigRevision: config.configRevision, expectedReportRevision: storedOutbound.report.revision,
        report: { ...storedOutbound.report, rows: [...storedOutbound.rows,
          { date: "2026-01-02", language: "en", languageBasis: "native", path: "/a", destinationId: "zero-language", clicks: 0 },
          { date: "2026-01-02", language: "en", languageBasis: "path", path: "/shadow-a", destinationId: "zero-language", clicks: 0 }],
          coverage: storedOutbound.coverage, qualifications: { instrumentation: broad } } }, writer);
      const explicitZeroRate = await readRequestedRate("zero-language");
      assert.deepEqual({ value: explicitZeroRate?.value, languageBases: explicitZeroRate?.languageBases, languageBasis: explicitZeroRate?.languageBasis },
        { value: 0, languageBases: ["native", "path"], languageBasis: "mixed" }, "explicit zero keeps its recorded origins");
    } finally {
      const storedTraffic = await runMeasurements({ action: "get-report", scope: scope("traffic"), sliceKey: "cohort-regression-traffic" }, reader);
      const storedOutbound = await runMeasurements({ action: "get-report", scope: scope("outbound"), sliceKey: "cohort-regression-outbound" }, reader);
      await runMeasurements({ action: "replace-report", operationId: `f6-mixed-language-restore-traffic-${randomUUID()}`,
        expectedConfigRevision: config.configRevision, expectedReportRevision: storedTraffic.report.revision, report: originalTraffic }, writer);
      await runMeasurements({ action: "replace-report", operationId: `f6-mixed-language-restore-outbound-${randomUUID()}`,
        expectedConfigRevision: config.configRevision, expectedReportRevision: storedOutbound.report.revision, report: originalOutbound }, writer);
    }
    const restored = selectedActivity(await selected(30));
    const restoredSample = restored.baseline.evidence.samples.find(({ publicationId }) => publicationId === publicationIds.get("regression-a"));
    const restoredRate = restored.baseline.evidence.outboundRates.find(({ destination }) => destination === "robot-runner");
    assert.equal(restoredSample?.value, 1, "original A view is restored before following cases");
    assert.deepEqual({ numerator: restoredRate?.numerator, denominator: restoredRate?.denominator }, { numerator: 10, denominator: 11 },
      "original rate is restored before following cases");
  });

  await t.test("excluded cohort quantities retain selected and unresolved language evidence", async () => {
    const currentTraffic = await runMeasurements({ action: "get-report", scope: scope("traffic"), sliceKey: "cohort-regression-traffic" }, reader);
    const currentOutbound = await runMeasurements({ action: "get-report", scope: scope("outbound"), sliceKey: "cohort-regression-outbound" }, reader);
    const config = await runCatalog({ action: "status" }, reader);
    const publicationId = publicationIds.get("regression-a");
    const variants = [
      { name: "selected-positive-unassigned-null", selectedViews: 7, unassignedViews: null, selectedClicks: 7, unassignedClicks: null,
        expectedStatus: "partial", expectedKnownValue: 7, expectedValue: 7, expectedUnresolvedValue: undefined },
      { name: "selected-positive-unassigned-positive", selectedViews: 7, unassignedViews: 5, selectedClicks: 7, unassignedClicks: 5,
        expectedStatus: "partial", expectedKnownValue: 7, expectedValue: 7, expectedUnresolvedValue: 5 },
      { name: "selected-zero-unassigned-null", selectedViews: 0, unassignedViews: null, selectedClicks: 0, unassignedClicks: null,
        expectedStatus: "unknown", expectedKnownValue: 0, expectedValue: null, expectedUnresolvedValue: undefined },
      { name: "selected-null", selectedViews: null, unassignedViews: undefined, selectedClicks: null, unassignedClicks: undefined,
        expectedStatus: "unknown", expectedKnownValue: undefined, expectedValue: null, expectedUnresolvedValue: undefined },
      { name: "selected-absent-unassigned-positive", selectedViews: undefined, unassignedViews: 5, selectedClicks: undefined, unassignedClicks: 5,
        expectedStatus: "unknown", expectedKnownValue: undefined, expectedValue: null, expectedUnresolvedValue: 5, expectedLanguageBases: [] },
      { name: "partial-capture-unassigned-null", selectedViews: 7, unassignedViews: null, selectedClicks: 7, unassignedClicks: null,
        partialCapture: true, expectedStatus: "partial", expectedKnownValue: 7, expectedValue: 7, expectedUnresolvedValue: undefined },
      { name: "partial-capture-unassigned-positive", selectedViews: 7, unassignedViews: 5, selectedClicks: 7, unassignedClicks: 5,
        partialCapture: true, expectedStatus: "partial", expectedKnownValue: 7, expectedValue: 7, expectedUnresolvedValue: 5 },
    ];
    const replaceReports = async (variant) => {
      const trafficRows = currentTraffic.rows.map((row) => row.path === "/a" && row.date === "2026-01-01"
        ? variant.selectedViews === undefined ? null : { ...row, languageBasis: "native", views: variant.selectedViews } : row).filter(Boolean);
      if (variant.unassignedViews !== undefined) trafficRows.push({ date: "2026-01-01", language: "unassigned", path: "/a", views: variant.unassignedViews });
      const outboundRows = currentOutbound.rows.map((row) => row.path === "/a" && row.date === "2026-01-02" && row.destinationId === "robot-runner"
        ? variant.selectedClicks === undefined ? null : { ...row, languageBasis: "native", clicks: variant.selectedClicks } : row).filter(Boolean);
      if (variant.unassignedClicks !== undefined) outboundRows.push({ date: "2026-01-02", language: "unassigned", path: "/a", destinationId: "robot-runner", clicks: variant.unassignedClicks });
      const storedTraffic = await runMeasurements({ action: "get-report", scope: scope("traffic"), sliceKey: "cohort-regression-traffic" }, reader);
      const storedOutbound = await runMeasurements({ action: "get-report", scope: scope("outbound"), sliceKey: "cohort-regression-outbound" }, reader);
      const partialCoverage = [{ start: "2026-01-01", end: "2026-01-30", status: "complete" },
        { start: "2026-01-30", end: "2027-04-01", status: "partial" }];
      await runMeasurements({ action: "replace-report", operationId: `f6-exclusion-context-traffic-${variant.name}-${randomUUID()}`,
        expectedConfigRevision: config.configRevision, expectedReportRevision: storedTraffic.report.revision,
        report: { ...storedTraffic.report, rows: trafficRows, coverage: variant.partialCapture ? partialCoverage : storedTraffic.coverage, qualifications: { instrumentation: broad } } }, writer);
      await runMeasurements({ action: "replace-report", operationId: `f6-exclusion-context-outbound-${variant.name}-${randomUUID()}`,
        expectedConfigRevision: config.configRevision, expectedReportRevision: storedOutbound.report.revision,
        report: { ...storedOutbound.report, rows: outboundRows, coverage: variant.partialCapture ? partialCoverage : storedOutbound.coverage, qualifications: { instrumentation: broad } } }, writer);
    };
    try {
      for (const variant of variants) {
        await replaceReports(variant);
        const activity = selectedActivity(await selected(30));
        const trafficExclusion = activity.baseline.evidence.exclusions.find(({ publicationId: id, evidenceKind }) => id === publicationId && !evidenceKind);
        assert.ok(trafficExclusion, `${variant.name} retains the traffic exclusion`);
        assert.equal(trafficExclusion.knownValue, variant.expectedKnownValue, `${variant.name} traffic known witness`);
        assert.deepEqual({ language: trafficExclusion.language, timeZone: trafficExclusion.timeZone, period: trafficExclusion.period,
          population: trafficExclusion.population },
        { language: "en", timeZone: "UTC", period: { start: "2026-01-01", endExclusive: "2026-01-31" },
          population: `article:personal-site:${publicationId}:en` }, `${variant.name} traffic owns its context`);
        assert.equal(typeof trafficExclusion.observedAt, "string", `${variant.name} traffic keeps observedAt`);
        if (variant.expectedStatus) assert.equal(trafficExclusion.quantityStatus, variant.expectedStatus, `${variant.name} traffic status`);
        else assert.equal(Object.hasOwn(trafficExclusion, "quantityStatus"), false, `${variant.name} null traffic has no fabricated decision`);
        if (variant.expectedStatus) assert.equal(trafficExclusion.value, variant.expectedValue, `${variant.name} traffic decision value`);
        assert.deepEqual(trafficExclusion.languageBases, variant.expectedLanguageBases ?? ["native"], `${variant.name} selected origin stays scoped`);
        const trafficUnresolved = trafficExclusion.unresolvedMeasurement;
        assert.equal(Object.hasOwn(trafficExclusion, "unresolvedLanguageBases"), false, `${variant.name} does not emit a parallel unresolved origin alias`);
        assert.equal(Object.hasOwn(trafficExclusion, "unresolvedValue"), false, `${variant.name} does not emit a parallel unresolved value alias`);
        if (variant.unassignedViews === undefined) assert.equal(trafficUnresolved, undefined, `${variant.name} has no fabricated unresolved measurement`);
        else {
          assert.ok(trafficUnresolved, `${variant.name} exposes an independent unresolved measurement`);
          assert.deepEqual(trafficUnresolved.languageBases, ["legacy"], `${variant.name} unresolved origin stays separate`);
          assert.equal(trafficUnresolved.language, "unassigned", `${variant.name} unresolved language stays explicit`);
          assert.equal(trafficUnresolved.unit, "views", `${variant.name} unresolved unit stays explicit`);
          assert.equal(trafficUnresolved.population, `article:personal-site:${publicationId}:unassigned`, `${variant.name} unresolved population stays independent`);
          if (variant.expectedUnresolvedValue === undefined) {
            assert.equal(trafficUnresolved.value, null, `${variant.name} null unresolved subtotal stays null`);
            assert.equal(Object.hasOwn(trafficUnresolved, "knownValue"), false, `${variant.name} null unresolved subtotal has no fabricated zero`);
          } else assert.equal(trafficUnresolved.knownValue, variant.expectedUnresolvedValue, `${variant.name} unresolved subtotal`);
        }
        const rateExclusion = activity.baseline.evidence.rateExclusions?.find(({ publicationId: id }) => id === publicationId);
        assert.ok(rateExclusion, `${variant.name} retains the rate exclusion`);
        assert.equal(rateExclusion.knownValue, variant.expectedKnownValue, `${variant.name} rate known witness`);
        assert.deepEqual({ contentId: rateExclusion.contentId, startDate: rateExclusion.startDate, endDate: rateExclusion.endDate,
          language: rateExclusion.language, timeZone: rateExclusion.timeZone, period: rateExclusion.period,
          population: rateExclusion.population },
        { contentId: "https://guilleojeda.com/a", startDate: "2026-01-01", endDate: "2026-01-30", language: "en", timeZone: "UTC",
          period: { start: "2026-01-01", endExclusive: "2026-01-31" }, population: `article:personal-site:${publicationId}:en` }, `${variant.name} rate owns its context`);
        assert.equal(typeof rateExclusion.observedAt, "string", `${variant.name} rate keeps observedAt`);
        assert.deepEqual(rateExclusion.languageBases, variant.expectedLanguageBases ?? ["native"], `${variant.name} rate selected origin stays scoped`);
        const rateUnresolved = rateExclusion.unresolvedMeasurement;
        assert.equal(Object.hasOwn(rateExclusion, "unresolvedLanguageBases"), false, `${variant.name} rate does not emit a parallel unresolved origin alias`);
        assert.equal(Object.hasOwn(rateExclusion, "unresolvedValue"), false, `${variant.name} rate does not emit a parallel unresolved value alias`);
        if (variant.unassignedClicks !== undefined) {
          assert.ok(rateUnresolved, `${variant.name} exposes an independent unresolved measurement`);
          assert.deepEqual(rateUnresolved.languageBases, ["legacy"], `${variant.name} rate unresolved origin stays separate`);
          assert.equal(rateUnresolved.language, "unassigned", `${variant.name} rate unresolved language`);
          assert.equal(rateUnresolved.population, `article:personal-site:${publicationId}:unassigned`, `${variant.name} rate unresolved population stays independent`);
          assert.equal(rateUnresolved.value, variant.expectedUnresolvedValue ?? null, `${variant.name} unresolved measurement value`);
          assert.equal(rateUnresolved.coverage, variant.partialCapture ? "partial" : "complete", `${variant.name} unresolved measurement coverage`);
        } else assert.equal(rateUnresolved, undefined, `${variant.name} has no fabricated unresolved measurement`);
      }
    } finally {
      const storedTraffic = await runMeasurements({ action: "get-report", scope: scope("traffic"), sliceKey: "cohort-regression-traffic" }, reader);
      const storedOutbound = await runMeasurements({ action: "get-report", scope: scope("outbound"), sliceKey: "cohort-regression-outbound" }, reader);
      await runMeasurements({ action: "replace-report", operationId: `f6-exclusion-context-restore-traffic-${randomUUID()}`,
        expectedConfigRevision: config.configRevision, expectedReportRevision: storedTraffic.report.revision,
        report: { ...currentTraffic.report, rows: currentTraffic.rows, coverage: currentTraffic.coverage } }, writer);
      await runMeasurements({ action: "replace-report", operationId: `f6-exclusion-context-restore-outbound-${randomUUID()}`,
        expectedConfigRevision: config.configRevision, expectedReportRevision: storedOutbound.report.revision,
        report: { ...currentOutbound.report, rows: currentOutbound.rows, coverage: currentOutbound.coverage } }, writer);
    }
    const restored = selectedActivity(await selected(30));
    assert.equal(restored.baseline.evidence.samples.find(({ publicationId: id }) => id === publicationId)?.value, 1, "F2 fixture restores A");
  });

  const currentTraffic = await runMeasurements({ action: "get-report", scope: scope("traffic"), sliceKey: "cohort-regression-traffic" }, reader);
  const currentOutbound = await runMeasurements({ action: "get-report", scope: scope("outbound"), sliceKey: "cohort-regression-outbound" }, reader);
  const aliasPaths = [...paths, { surfaceId: "personal-site", path: "/partial-a", publicationId: publicationIds.get("regression-a"), validStart: "2026-01-01", validEnd: "2028-01-01" },
    { surfaceId: "personal-site", path: "/zero-shadow", publicationId: publicationIds.get("regression-zero"), validStart: "2026-01-01", validEnd: "2028-01-01" }];
  await runMeasurements({ action: "import", operationId: `f6-regression-alias-paths-${randomUUID()}`,
    expectedConfigRevision: config.configRevision, publicationPaths: aliasPaths,
    reports: [{ report: { ...currentTraffic.report, rows: currentTraffic.rows, coverage: currentTraffic.coverage }, expectedReportRevision: currentTraffic.report.revision },
      { report: { ...currentOutbound.report, rows: currentOutbound.rows, coverage: currentOutbound.coverage }, expectedReportRevision: currentOutbound.report.revision }] }, writer);
  const latestTraffic = await runMeasurements({ action: "get-report", scope: scope("traffic"), sliceKey: "cohort-regression-traffic" }, reader);
  const latestOutbound = await runMeasurements({ action: "get-report", scope: scope("outbound"), sliceKey: "cohort-regression-outbound" }, reader);
  const withdrawn = [{ start: "2026-01-01", end: "2027-04-01", section: "/", reference: "regression-broad-2", exhaustive: true },
    { start: "2026-01-01", end: "2027-04-01", paths: ["/partial-a", "/zero-shadow"], reference: "regression-negative", exhaustive: false }];
  await runMeasurements({ action: "replace-report", operationId: `f6-regression-alias-negative-${randomUUID()}`,
    expectedConfigRevision: config.configRevision, expectedReportRevision: latestTraffic.report.revision,
    report: { ...latestTraffic.report, rows: latestTraffic.rows, coverage: latestTraffic.coverage, qualifications: { instrumentation: withdrawn } } }, writer);
  await runMeasurements({ action: "replace-report", operationId: `f6-regression-outbound-restore-${randomUUID()}`,
    expectedConfigRevision: config.configRevision, expectedReportRevision: latestOutbound.report.revision,
    report: { ...latestOutbound.report, rows: latestOutbound.rows, coverage: latestOutbound.coverage, qualifications: { instrumentation: broad } } }, writer);
  for (const horizon of [30, 365]) {
    const activity = selectedActivity(await selected(horizon));
    assert.equal(activity.baseline.evidence.samples.some(({ publicationId }) => publicationId === publicationIds.get("regression-a")), false,
      `partial route alias excludes A from ${horizon}-day samples`);
    assert.ok(activity.baseline.evidence.exclusions.some(({ publicationId, reason }) => publicationId === publicationIds.get("regression-a") && /coverage|instrument/u.test(reason)));
    assert.equal(activity.baseline.evidence.samples.some(({ publicationId }) => publicationId === publicationIds.get("regression-zero")), false,
      `simultaneous alias prevents a ${horizon}-day confirmed zero`);
  }

  await testNativeObservationUniverse({ runCatalog, runMeasurements, reader, writer, handler, selectedActivity, activityId, publicationIds });

});

async function testNativeObservationUniverse({ runCatalog, runMeasurements, reader, writer, handler, selectedActivity, activityId, publicationIds }) {
  const nativePublication = { providerId: "regression-native", title: "Native observations", sourceId: "personal-site",
    language: "en", publishedAt: "2025-01-01", url: "https://guilleojeda.com/native" };
  await runCatalog({ action: "add", operationId: `f6-native-publication-${randomUUID()}`, publication: nativePublication }, writer);
  const nativeSaved = await runCatalog({ action: "get", sourceId: nativePublication.sourceId, providerId: nativePublication.providerId }, reader);
  publicationIds.set(nativePublication.providerId, nativeSaved.publication.id);
  const observationScope = { surfaceId: "personal-site", provider: "owner", kind: "observation", definitionVersion: 1,
    timeZone: "UTC", selector: { source: "owner", metric: "content-performance" } };
  const observations = [
    { id: "regression-native-valid-30", publicationId: nativeSaved.publication.id, metric: "content-performance", language: "en",
      unit: "article-views", value: 42, basis: "snapshot", periodStart: "2025-01-01", periodEnd: "2025-01-31",
      asOf: "2025-01-30T00:00:00.000Z", observedAt: "2025-02-02T00:00:00.000Z", coverage: "complete", provenance: { source: "owner", payload: "valid-30" },
      report: { scope: observationScope, sliceKey: "native-universe" } },
    { id: "regression-native-valid-365", publicationId: nativeSaved.publication.id, metric: "content-performance", language: "en",
      unit: "article-views", value: 420, basis: "snapshot", periodStart: "2025-01-01", periodEnd: "2026-01-01",
      asOf: "2026-01-01T00:00:00.000Z", observedAt: "2026-02-02T00:00:00.000Z", coverage: "complete", provenance: { source: "owner", payload: "valid-365" },
      report: { scope: observationScope, sliceKey: "native-universe" } },
    ...[30, 365].flatMap((partialHorizon) => {
      const periodEnd = partialHorizon === 30 ? "2025-01-31" : "2026-01-01";
      const observedAt = partialHorizon === 30 ? "2025-02-02T00:00:00.000Z" : "2026-02-02T00:00:00.000Z";
      const base = { publicationId: nativeSaved.publication.id, metric: "content-performance", language: "en", unit: "article-views",
        basis: "snapshot", periodStart: "2025-01-01", periodEnd, observedAt, coverage: "partial",
        provenance: { source: "owner", payload: `partial-${partialHorizon}` }, report: { scope: observationScope, sliceKey: "native-universe" } };
      return [
        { ...base, id: `regression-native-partial-${partialHorizon}-positive`, subjectKey: `regression-native-partial-${partialHorizon}-positive`, value: 13 },
        { ...base, id: `regression-native-partial-${partialHorizon}-zero`, subjectKey: `regression-native-partial-${partialHorizon}-zero`, value: 0 },
        { ...base, id: `regression-native-partial-${partialHorizon}-null`, subjectKey: `regression-native-partial-${partialHorizon}-null`, value: null },
        { ...base, id: `regression-native-partial-${partialHorizon}-corrected`, subjectKey: `regression-native-partial-${partialHorizon}-corrected`, value: 2 },
        { ...base, id: `regression-native-partial-${partialHorizon}-cleared-null`, subjectKey: `regression-native-partial-${partialHorizon}-cleared-null`, value: null },
        { ...base, id: `regression-native-partial-${partialHorizon}-future`, subjectKey: `regression-native-partial-${partialHorizon}-future`, value: 13,
          observedAt: "2099-01-01T00:00:00.000Z" },
      ];
    }),
    ...Array.from({ length: 105 }, (_, index) => ({ id: `regression-native-rejected-${index}`,
      publicationId: nativeSaved.publication.id, metric: "content-performance", language: "en", unit: "article-views", value: 99999,
      basis: "cumulative", periodStart: "2025-01-01", periodEnd: "2025-01-31", observedAt: "2026-02-04T00:00:00.000Z",
      asOf: new Date(Date.UTC(2025, 0, index + 1)).toISOString(), coverage: "complete", provenance: { source: "owner", payload: "x".repeat(900) },
      report: { scope: observationScope, sliceKey: "native-universe" } })),
  ];
  const status = await runCatalog({ action: "status" }, reader);
  await runMeasurements({ action: "import", operationId: `f6-native-universe-${randomUUID()}`, expectedConfigRevision: status.configRevision,
    reports: [{ report: { scope: observationScope, sliceKey: "native-universe", start: "2025-01-01", end: "2026-03-01",
      observedAt: "2026-02-05T00:00:00.000Z", coverage: [{ start: "2025-01-01", end: "2026-03-01", status: "complete" }], rows: [] }, expectedReportRevision: null }], observations }, writer);
  const nativeReport = await runMeasurements({ action: "get-report", scope: observationScope, sliceKey: "native-universe" }, reader);
  for (const correctedId of ["regression-native-partial-30-corrected", "regression-native-partial-365-corrected",
    "regression-native-partial-30-cleared-null", "regression-native-partial-365-cleared-null"]) {
    const correctedInput = nativeReport.observations.find(({ id }) => id === correctedId);
    const corrected = await runMeasurements({ action: "correct", operationId: `f6-native-partial-correction-${correctedId}-${randomUUID()}`, expectedConfigRevision: status.configRevision,
      observationId: correctedInput.id, expectedRevision: correctedInput.revision, value: 7,
      provenance: { source: "owner", reference: "native-partial-correction" } }, writer);
    if (correctedId.endsWith("-cleared-null")) {
      await assert.rejects(runMeasurements({ action: "correct", operationId: `f6-native-invalid-null-${randomUUID()}`,
        expectedConfigRevision: status.configRevision, observationId: correctedInput.id,
        expectedRevision: corrected.observation.revision, value: null }, writer), { code: "invalid_correction" });
      await runMeasurements({ action: "correct", operationId: `f6-native-partial-clear-${correctedId}-${randomUUID()}`,
        expectedConfigRevision: status.configRevision, observationId: correctedInput.id,
        expectedRevision: corrected.observation.revision, clear: true }, writer);
    }
  }
  for (const horizon of [30, 365]) for (const articleBasis of ["strict", "estimated"]) {
    const query = selectedQuery(horizon, articleBasis);
    const summary = body(await handler(event(query)));
    const summaryActivity = summary.activities.find((item) => item.id === activityId);
    assert.equal(Object.hasOwn(summaryActivity.baseline.evidence, "exclusions"), false, "compact summary omits native detail arrays");
    const versions = Object.fromEntries(Object.entries(summary.versions).map(([key, value]) => [key, String(value)]));
    let page = body(await handler(event({ ...query, activityId, ...versions })));
    const all = [];
    while (true) {
      const evidence = selectedActivity(page).baseline.evidence;
      all.push(...evidence.exclusions);
      const cursor = evidence.evidencePage.nextCursor;
      if (!cursor) break;
      page = body(await handler(event({ ...query, activityId, evidenceCursor: cursor })));
    }
    const native = all.filter(({ publicationId }) => publicationId === nativeSaved.publication.id);
    assert.equal(native.length, 118, `${articleBasis}/${horizon} preserves every rejected native observation and age mismatch`);
    assert.equal(native.filter(({ reason }) => reason === "cumulative-counter-not-age-aligned").length, 105,
      "all cumulative observations remain visible");
    assert.equal(new Set(native.map(({ observationId }) => observationId).filter(Boolean)).size, 118, "native observations are not duplicated across pages");
    assert.equal(selectedActivity(page).baseline.evidence.exclusionTotal, all.length, "final page retains full exclusion total");
    const partialPrefix = `regression-native-partial-${horizon}-`;
    const partial = new Map(native.filter(({ observationId }) => observationId?.startsWith(partialPrefix)).map((row) => [row.observationId, row]));
    assert.equal(partial.get(`${partialPrefix}positive`)?.reason, "observation-partial", `${articleBasis}/${horizon} reports partial positive evidence`);
    assert.equal(partial.get(`${partialPrefix}positive`)?.knownValue, 13, `${articleBasis}/${horizon} preserves partial positive known value`);
    assert.deepEqual({ language: partial.get(`${partialPrefix}positive`)?.language, timeZone: partial.get(`${partialPrefix}positive`)?.timeZone,
      period: partial.get(`${partialPrefix}positive`)?.period, status: partial.get(`${partialPrefix}positive`)?.status },
    { language: "en", timeZone: "UTC", period: { start: "2025-01-01", endExclusive: horizon === 30 ? "2025-01-31" : "2026-01-01" }, status: "partial" },
    `${articleBasis}/${horizon} keeps native partial context and shared status`);
    assert.equal(partial.get(`${partialPrefix}zero`)?.knownValue, 0, `${articleBasis}/${horizon} preserves partial zero known value`);
    assert.equal(partial.get(`${partialPrefix}zero`)?.value, null, `${articleBasis}/${horizon} keeps zero subtotal separate from unknown total`);
    assert.equal(Object.hasOwn(partial.get(`${partialPrefix}null`) ?? {}, "knownValue"), false,
      `${articleBasis}/${horizon} does not fabricate a partial null known value`);
    assert.equal(partial.get(`${partialPrefix}corrected`)?.knownValue, 7,
      `${articleBasis}/${horizon} uses the corrected effective partial value`);
    assert.equal(partial.get(`${partialPrefix}corrected`)?.correction?.value, 7,
      `${articleBasis}/${horizon} retains partial correction provenance`);
    assert.ok(partial.has(`${partialPrefix}cleared-null`), "the cleared correction remains visible as the original null");
    assert.equal(Object.hasOwn(partial.get(`${partialPrefix}cleared-null`), "knownValue"), false,
      `${articleBasis}/${horizon} returns to unknown after clearing a correction of a null observation`);
    assert.equal(partial.get(`${partialPrefix}future`)?.reason, "observed-in-future");
    assert.equal(Object.hasOwn(partial.get(`${partialPrefix}future`), "knownValue"), false,
      `${articleBasis}/${horizon} does not present future observations as known partial measurements`);
    assert.equal(partial.get(`${partialPrefix}positive`)?.unit, "article-views", `${articleBasis}/${horizon} retains partial native unit`);
    assert.equal(partial.get(`${partialPrefix}positive`)?.basis, "snapshot", `${articleBasis}/${horizon} retains partial native basis`);
    const sample = selectedActivity(body(await handler(event({ ...query, activityId, ...versions })))).baseline.evidence.samples
      .find(({ publicationId }) => publicationId === nativeSaved.publication.id);
    assert.equal(sample?.value, horizon === 30 ? 42 : 420, `${articleBasis}/${horizon} keeps the valid native sample`);
  }
}

test("estimated cohorts retain a fully confirmed article with simultaneous aliases", options, async () => {
  assert.match(process.env.AUDIENCE_CATALOG_DATABASE ?? "", databasePattern);
  const catalog = await import("../../scripts/audience-catalog.mjs");
  const measurements = await import("../../scripts/audience-measurements.mjs");
  const runCatalog = (command, api) => catalog.runCatalog(command, { dataApi: api });
  const runMeasurements = (command, api) => measurements.runAudienceMeasurements(command, { dataApi: api });
  const writer = await catalog.createCatalogDataApi(process.env);
  const reader = await catalog.createCatalogDataApi(process.env);
  const revision = "f".repeat(40);
  const source = "donde-aprendo-aws";
  const selector = { propertyId: "424203316", hostname: "dondeaprendoaws.com", timeZone: "UTC", recordedSince: "2026-01-01" };
  const activityId = "article:donde-aprendo-aws:en";
  const scopeFor = (kind) => ({ surfaceId: source, provider: "ga4", kind, definitionVersion: 1, timeZone: "UTC", selector });
  const pathOf = (url) => new URL(url).pathname;
  const reportFor = (scopeValue, sliceKey, rows) => ({ scope: scopeValue, sliceKey, start: "2026-01-01", end: "2027-04-01",
    observedAt: "2027-03-31T12:00:00.000Z", coverage: [{ start: "2026-01-01", end: "2027-04-01", status: "complete" }],
    qualifications: { instrumentation: [{ start: "2026-01-01", end: "2027-04-01", section: "/", reference: "estimated-alias", exhaustive: true }] }, rows });
  const eventFor = (query) => ({ version: "2.0", routeKey: "$default", rawPath: "/api/audience/forecast", path: "/api/audience/forecast",
    rawQueryString: new URLSearchParams(query).toString(), queryStringParameters: query,
    requestContext: { http: { method: "GET", path: "/api/audience/forecast", protocol: "HTTP/1.1" } } });
  const readBody = (response) => { assert.equal(response.statusCode, 200, response.body); return JSON.parse(response.body); };
  await runCatalog({ action: "migrate" }, writer); await runMeasurements({ action: "migrate" }, writer);
  const priorConfig = await runCatalog({ action: "status" }, reader);
  await runCatalog({ action: "config", operationId: `native-alias-config-${randomUUID()}`, expectedConfigRevision: priorConfig.configRevision,
    artifact: { revision, previousRevision: priorConfig.configRevision, sources: [{ id: source, acquisition: "manual", language: null, selector }],
      references: { talks: [], deliveries: [], recordings: [], books: [], courses: [], assumptions: [], effort: [],
        activities: [{ id: activityId, type: "article", surface: source, language: "en", title: "Estimated alias" }] },
      measurement: { schemaVersion: 15, definitionVersion: 1, selectors: { [source]: { ga4: selector } } } } }, writer);
  const publicationIds = new Map();
  for (const publication of [
    { providerId: "native-alias-a", title: "A", sourceId: source, language: "en", publishedAt: "2026-01-01", url: "https://dondeaprendoaws.com/a" },
    { providerId: "native-alias-b", title: "B", sourceId: source, language: "en", publishedAt: "2026-01-10", url: "https://dondeaprendoaws.com/b" },
    { providerId: "native-alias-zero", title: "Zero", sourceId: source, language: "en", publishedAt: "2026-01-01", url: "https://dondeaprendoaws.com/zero" },
  ]) {
    await runCatalog({ action: "add", operationId: `native-alias-publication-${randomUUID()}`, publication }, writer);
    publicationIds.set(publication.providerId, (await runCatalog({ action: "get", sourceId: source, providerId: publication.providerId }, reader)).publication.id);
  }
  const paths = [
    { surfaceId: source, path: "/a", publicationId: publicationIds.get("native-alias-a"), validStart: "2026-01-01", validEnd: "2028-01-01" },
    { surfaceId: source, path: "/shadow-a", publicationId: publicationIds.get("native-alias-a"), validStart: "2026-01-01", validEnd: "2028-01-01" },
    { surfaceId: source, path: "/b", publicationId: publicationIds.get("native-alias-b"), validStart: "2026-01-10", validEnd: "2028-01-01" },
    { surfaceId: source, path: "/zero", publicationId: publicationIds.get("native-alias-zero"), validStart: "2026-01-01", validEnd: "2028-01-01" },
  ];
  const traffic = reportFor(scopeFor("traffic"), "native-alias-traffic", [
    { date: "2026-01-01", language: "en", path: "/a", views: 1 },
    { date: "2026-01-10", language: "en", path: "/b", views: 10 },
  ]);
  const outbound = reportFor(scopeFor("outbound"), "native-alias-outbound", [
    { date: "2026-01-02", language: "en", path: "/a", destinationId: "robot-runner", clicks: 10 },
  ]);
  const config = await runCatalog({ action: "status" }, reader);
  await runMeasurements({ action: "import", operationId: `native-alias-import-${randomUUID()}`, expectedConfigRevision: config.configRevision,
    publicationPaths: paths, reports: [{ report: traffic, expectedReportRevision: null }, { report: outbound, expectedReportRevision: null }] }, writer);
  const forecast = await import(`../../infra/audience-sql-forecast.mjs?nativeAlias=${Date.now()}`);
  const handler = forecast.createAudienceForecastHandler({ dataApi: reader, now: () => new Date("2027-04-01T12:00:00.000Z") });
  const selected = async (horizon, articleBasis) => {
    const query = { horizon: String(horizon), language: "en", metric: "reach", sort: "total", surface: source, articleBasis };
    const summary = readBody(await handler(eventFor(query)));
    const versions = Object.fromEntries(Object.entries(summary.versions).map(([key, value]) => [key, String(value)]));
    return readBody(await handler(eventFor({ ...query, activityId, ...versions }))).activities.find(({ id }) => id === activityId);
  };
  for (const horizon of [30, 365]) {
    const strict = await selected(horizon, "strict");
    const estimated = await selected(horizon, "estimated");
    const values = (activity) => activity.baseline.evidence.samples.map(({ publicationId, value }) => ({ publicationId, value }));
    assert.deepEqual(values(estimated), values(strict), `estimated ${horizon}-day evidence keeps all confirmed aliases`);
    assert.equal(estimated.baseline.status, "complete", `estimated ${horizon}-day all-strict status stays complete`);
    assert.equal(estimated.baseline.evidence.articleBasis, "estimated", "selected article basis remains in evidence metadata");
    assert.equal(estimated.baseline.evidence.basis, "strict", "actual all-strict evidence basis remains strict");
    assert.equal(Object.hasOwn(estimated.baseline.evidence, "activationDate"), false, "all-strict evidence has no continuity activation date");
    assert.deepEqual(values(estimated).map(({ value }) => value).sort((a, b) => a - b), [0, 1, 10]);
    const rate = estimated.baseline.evidence.outboundRates.find(({ destination }) => destination === "robot-runner");
    assert.deepEqual({ numerator: rate?.numerator, denominator: rate?.denominator }, { numerator: 10, denominator: 11 });
  }
});

test("estimated cohorts keep strict pre-threshold facts and page-wide conditional status", options, async () => {
  assert.match(process.env.AUDIENCE_CATALOG_DATABASE ?? "", databasePattern);
  const catalog = await import("../../scripts/audience-catalog.mjs");
  const measurements = await import("../../scripts/audience-measurements.mjs");
  const runCatalog = (command, api) => catalog.runCatalog(command, { dataApi: api });
  const runMeasurements = (command, api) => measurements.runAudienceMeasurements(command, { dataApi: api });
  const writer = await catalog.createCatalogDataApi(process.env);
  const reader = await catalog.createCatalogDataApi(process.env);
  const source = "donde-aprendo-aws";
  const activityId = "article:donde-aprendo-aws:en";
  const selector = { propertyId: "424203315", hostname: "dondeaprendoaws.com", timeZone: "UTC", recordedSince: "2024-01-01" };
  const scopeFor = (kind) => ({ surfaceId: source, provider: "ga4", kind, definitionVersion: 1, timeZone: "UTC", selector });
  const pathOf = (url) => new URL(url).pathname;
  const dayList = (start, count) => Array.from({ length: count }, (_, index) => {
    const day = new Date(`${start}T00:00:00.000Z`);
    day.setUTCDate(day.getUTCDate() + index);
    return day.toISOString().slice(0, 10);
  });
  const reportFor = (scopeValue, sliceKey, start, rows) => ({ scope: scopeValue, sliceKey, start, end: "2027-04-01",
    observedAt: "2027-03-31T12:00:00.000Z", coverage: [{ start, end: "2027-04-01", status: "complete" }],
    qualifications: { instrumentation: [{ start, end: "2027-04-01", section: "/", reference: "strict-before-threshold", exhaustive: true }] }, rows });
  const eventFor = (query) => ({ version: "2.0", routeKey: "$default", rawPath: "/api/audience/forecast", path: "/api/audience/forecast",
    rawQueryString: new URLSearchParams(query).toString(), queryStringParameters: query,
    requestContext: { http: { method: "GET", path: "/api/audience/forecast", protocol: "HTTP/1.1" } } });
  const readBody = (response) => { assert.equal(response.statusCode, 200, response.body); return JSON.parse(response.body); };
  await runCatalog({ action: "migrate" }, writer); await runMeasurements({ action: "migrate" }, writer);
  const priorConfig = await runCatalog({ action: "status" }, reader);
  await runCatalog({ action: "config", operationId: `native-threshold-config-${randomUUID()}`, expectedConfigRevision: priorConfig.configRevision,
    artifact: { revision: "a".repeat(40), previousRevision: priorConfig.configRevision,
      sources: [{ id: source, acquisition: "manual", language: null, selector }],
      references: { talks: [], deliveries: [], recordings: [], books: [], courses: [], assumptions: [], effort: [],
        activities: [{ id: activityId, type: "article", surface: source, language: "en", title: "Threshold evidence" }] },
      measurement: { schemaVersion: 15, definitionVersion: 1, selectors: { [source]: { ga4: selector } } } } }, writer);

  const publicationIds = new Map();
  const addPublication = async (publication) => {
    await runCatalog({ action: "import", operationId: `native-threshold-publication-${randomUUID()}`,
      publications: [{ id: publication.providerId, ...publication }] }, writer);
    const saved = await runCatalog({ action: "get", sourceId: source, providerId: publication.providerId }, reader);
    publicationIds.set(publication.providerId, saved.publication.id);
    return saved.publication;
  };
  await addPublication({ providerId: "native-threshold-a", title: "A", sourceId: source, language: "en", publishedAt: "2026-01-01", url: "https://dondeaprendoaws.com/threshold/a" });
  await addPublication({ providerId: "native-threshold-b", title: "B", sourceId: source, language: "en", publishedAt: "2026-01-10", url: "https://dondeaprendoaws.com/threshold/b" });
  const preThreshold = await addPublication({ providerId: "native-threshold-strict", title: "Before activation", sourceId: source,
    language: "en", publishedAt: "2024-10-01", url: "https://dondeaprendoaws.com/threshold/pre-strict" });
  const preThresholdId = preThreshold.id;

  // Stable fixture IDs place the conditional member after every strict
  // member, so page one cannot hide whether the aggregate uses an estimate.
  const priorMax = [...publicationIds.values()].sort().at(-1);
  const conditional = await addPublication({ providerId: "zz-native-threshold-conditional", title: "Conditional", sourceId: source,
    language: "en", publishedAt: "2026-02-01", url: "https://dondeaprendoaws.com/threshold/conditional" });
  assert.ok(conditional.id > priorMax, "the conditional member follows the strict sample IDs");
  const conditionalId = conditional.id;
  const prePending = await addPublication({ providerId: "native-threshold-pending", title: "Before activation pending", sourceId: source,
    language: "en", publishedAt: "2024-10-15", url: "https://dondeaprendoaws.com/threshold/pre-pending" });

  const paths = [
    { surfaceId: source, path: "/threshold/a", publicationId: publicationIds.get("native-threshold-a"), validStart: "2026-01-01", validEnd: "2028-01-01" },
    { surfaceId: source, path: "/threshold/b", publicationId: publicationIds.get("native-threshold-b"), validStart: "2026-01-10", validEnd: "2028-01-01" },
    { surfaceId: source, path: "/threshold/pre-strict", publicationId: preThresholdId, validStart: "2024-10-01", validEnd: "2028-01-01" },
    { surfaceId: source, path: pathOf(conditional.url), publicationId: conditionalId, validStart: null, validEnd: null,
      provenance: { type: "archive", url: conditional.url, publishedAt: "2026-02-01" } },
    { surfaceId: source, path: "/threshold/pre-pending", publicationId: prePending.id, validStart: null, validEnd: null },
  ];
  const trafficRows = [
    { date: "2026-01-01", language: "en", path: "/threshold/a", views: 1 },
    { date: "2026-01-10", language: "en", path: "/threshold/b", views: 10 },
    ...dayList("2024-10-01", 365).map((date) => ({ date, language: "en", path: "/threshold/pre-strict", views: 7 })),
    ...dayList("2026-02-01", 365).map((date) => ({ date, language: "en", path: pathOf(conditional.url), views: 2 })),
  ];
  const outboundRows = [
    { date: "2026-01-02", language: "en", path: "/threshold/a", destinationId: "robot-runner", clicks: 10 },
    ...dayList("2026-02-01", 365).map((date) => ({ date, language: "en", path: pathOf(conditional.url), destinationId: "robot-runner", clicks: 0 })),
  ];
  const trafficReport = reportFor(scopeFor("traffic"), "native-threshold-traffic", "2024-01-01", trafficRows);
  const outboundReport = reportFor(scopeFor("outbound"), "native-threshold-outbound", "2026-01-01", outboundRows);
  const config = await runCatalog({ action: "status" }, reader);
  await runMeasurements({ action: "import", operationId: `native-threshold-import-${randomUUID()}`, expectedConfigRevision: config.configRevision,
    publicationPaths: paths, reports: [{ report: trafficReport, expectedReportRevision: null }, { report: outboundReport, expectedReportRevision: null }] }, writer);
  const forecast = await import(`../../infra/audience-sql-forecast.mjs?nativeThreshold=${Date.now()}`);
  const handler = forecast.createAudienceForecastHandler({ dataApi: reader, now: () => new Date("2027-04-01T12:00:00.000Z") });
  const selected = async (horizon, articleBasis, detail = {}) => {
    const query = { horizon: String(horizon), language: "en", metric: "reach", sort: "total", surface: source, articleBasis };
    const summary = readBody(await handler(eventFor(query)));
    const versions = Object.fromEntries(Object.entries(summary.versions).map(([key, value]) => [key, String(value)]));
    return readBody(await handler(eventFor({ ...query, activityId, ...versions, ...detail }))).activities.find(({ id }) => id === activityId);
  };
  const pageAfter = async (query, cursor) => readBody(await handler(eventFor({ ...query, activityId, evidenceCursor: cursor }))).activities
    .find(({ id }) => id === activityId);

  for (const horizon of [30, 365]) {
    const strict = await selected(horizon, "strict");
    const estimated = await selected(horizon, "estimated");
    const strictPre = strict.baseline.evidence.samples.find(({ publicationId }) => publicationId === preThresholdId);
    const estimatedPre = estimated.baseline.evidence.samples.find(({ publicationId }) => publicationId === preThresholdId);
    assert.equal(strictPre?.value, horizon === 30 ? 210 : 2555, `strict retains the complete pre-threshold ${horizon}-day sample`);
    assert.equal(estimatedPre?.value, strictPre?.value, `estimated retains fully strict pre-threshold ${horizon}-day evidence`);
    assert.equal(estimatedPre?.basis, "strict", "pre-threshold admission is labeled strict, not inferred");
    assert.equal(estimated.baseline.evidence.articleBasis, "estimated", "selected estimated scenario survives the response metadata");
    assert.equal(estimated.baseline.evidence.basis, "conditional", "mixed evidence is labeled by the admitted conditional member");
    assert.equal(estimated.baseline.status, "estimated");
    assert.equal(estimated.baseline.evidence.samples.some(({ publicationId }) => publicationId === prePending.id), false,
      "unverified pre-threshold evidence remains excluded");
    assert.ok(estimated.baseline.evidence.exclusions.some(({ publicationId, reason }) => publicationId === prePending.id && reason === "estimated-before-threshold"));
    const conditionalSample = estimated.baseline.evidence.samples.find(({ publicationId }) => publicationId === conditionalId);
    assert.equal(conditionalSample?.basis, "conditional", "the pending post-threshold route uses continuity only");
    const strictRate = strict.baseline.evidence.outboundRates.find(({ destination }) => destination === "robot-runner");
    const estimatedRate = estimated.baseline.evidence.outboundRates.find(({ destination }) => destination === "robot-runner");
    assert.equal(estimatedRate?.status, strictRate?.status, "pending conditional views do not enter the independent click population");
    assert.equal(estimatedRate?.numerator, strictRate?.numerator, "conditional admission does not invent clicks");
    assert.equal(estimatedRate?.denominator, strictRate?.denominator, "click denominator keeps its own finite-route evidence");

    const query = { horizon: String(horizon), language: "en", metric: "reach", sort: "total", surface: source, articleBasis: "estimated" };
    const first = await selected(horizon, "estimated", { evidenceLimit: "1" });
    assert.equal(first.baseline.evidence.evidencePage.limit, 1);
    assert.equal(first.baseline.evidence.samples.some(({ publicationId }) => publicationId === conditionalId), false,
      "conditional member is beyond the first evidence page");
    assert.equal(first.baseline.evidence.basis, "conditional", "aggregate basis does not depend on the current page");
    let page = first;
    let conditionalSeen = false;
    while (page.baseline.evidence.evidencePage.nextCursor) {
      page = await pageAfter(query, page.baseline.evidence.evidencePage.nextCursor);
      conditionalSeen ||= page.baseline.evidence.samples.some(({ publicationId }) => publicationId === conditionalId);
      assert.equal(page.baseline.evidence.basis, "conditional", "each page retains full-cut actual basis");
    }
    assert.equal(conditionalSeen, true, "the later evidence page contains the conditional member");
  }
});

test("mixed finite and pending routes never borrow pending facts into strict evidence", options, async () => {
  assert.match(process.env.AUDIENCE_CATALOG_DATABASE ?? "", databasePattern);
  const catalog = await import("../../scripts/audience-catalog.mjs");
  const measurements = await import("../../scripts/audience-measurements.mjs");
  const runCatalog = (command, api) => catalog.runCatalog(command, { dataApi: api });
  const runMeasurements = (command, api) => measurements.runAudienceMeasurements(command, { dataApi: api });
  const writer = await catalog.createCatalogDataApi(process.env);
  const reader = await catalog.createCatalogDataApi(process.env);
  const source = "donde-aprendo-aws";
  const activityId = "article:donde-aprendo-aws:mixed-route-review";
  const selector = { propertyId: "424203317", hostname: "dondeaprendoaws.com", timeZone: "UTC", recordedSince: "2026-01-01" };
  const scopeFor = (kind) => ({ surfaceId: source, provider: "ga4", kind, definitionVersion: 1, timeZone: "UTC", selector });
  const dayList = (start, count) => Array.from({ length: count }, (_, index) => {
    const day = new Date(`${start}T00:00:00.000Z`);
    day.setUTCDate(day.getUTCDate() + index);
    return day.toISOString().slice(0, 10);
  });
  const eventFor = (query) => ({ version: "2.0", routeKey: "$default", rawPath: "/api/audience/forecast", path: "/api/audience/forecast",
    rawQueryString: new URLSearchParams(query).toString(), queryStringParameters: query,
    requestContext: { http: { method: "GET", path: "/api/audience/forecast", protocol: "HTTP/1.1" } } });
  const readBody = (response) => { assert.equal(response.statusCode, 200, response.body); return JSON.parse(response.body); };
  await runCatalog({ action: "migrate" }, writer); await runMeasurements({ action: "migrate" }, writer);
  const priorConfig = await runCatalog({ action: "status" }, reader);
  const revision = "b".repeat(40);
  await runCatalog({ action: "config", operationId: `mixed-route-config-${randomUUID()}`, expectedConfigRevision: priorConfig.configRevision,
    artifact: { revision, previousRevision: priorConfig.configRevision, sources: [{ id: source, acquisition: "manual", language: "en", selector }],
      references: { talks: [], deliveries: [], recordings: [], books: [], courses: [], assumptions: [], effort: [],
        activities: [{ id: activityId, type: "article", surface: source, language: "en", title: "Mixed route review" }] },
      measurement: { schemaVersion: 15, definitionVersion: 1, selectors: { [source]: { ga4: selector } } } } }, writer);

  const publications = [
    { id: "mixed-route-publication", providerId: "mixed-route-publication", title: "Current route", sourceId: source, language: "en",
      publishedAt: "2026-01-01", url: "https://dondeaprendoaws.com/mixed-route/new", channel: "web" },
    { id: "mixed-route-disjoint", providerId: "mixed-route-disjoint", title: "Disjoint owner", sourceId: source, language: "en",
      publishedAt: "2026-01-01", url: "https://dondeaprendoaws.com/mixed-route/reassign", channel: "web" },
    { id: "mixed-route-next-owner", providerId: "mixed-route-next-owner", title: "Later owner", sourceId: source, language: "en",
      publishedAt: "2027-01-01", url: "https://dondeaprendoaws.com/mixed-route/next", channel: "web" },
    { id: "mixed-route-conflict", providerId: "mixed-route-conflict", title: "Confirmed alias owner", sourceId: source, language: "en",
      publishedAt: "2026-01-01", url: "https://dondeaprendoaws.com/mixed-route/conflict-current", channel: "web" },
    { id: "mixed-route-conflict-other", providerId: "mixed-route-conflict-other", title: "Later current owner", sourceId: source, language: "en",
      publishedAt: "2026-01-16", url: "https://dondeaprendoaws.com/mixed-route/conflict-other", channel: "web" },
    { id: "mixed-route-bridge-30", providerId: "mixed-route-bridge-30", title: "Thirty day bridge", sourceId: source, language: "en",
      publishedAt: "2026-01-01", url: "https://dondeaprendoaws.com/mixed-route/bridge30-current", channel: "web" },
    { id: "mixed-route-bridge-365", providerId: "mixed-route-bridge-365", title: "Annual bridge", sourceId: source, language: "en",
      publishedAt: "2026-01-01", url: "https://dondeaprendoaws.com/mixed-route/bridge365-current", channel: "web" },
  ];
  for (const publication of publications) {
    await runCatalog({ action: "import", operationId: `mixed-route-publication-${publication.id}`,
      publications: [{ ...publication }] }, writer);
  }
  const paths = [
    { surfaceId: source, path: "/mixed-route/old", publicationId: "mixed-route-publication", validStart: "2026-01-01", validEnd: "2028-01-01",
      provenance: { type: "deployment-manifest", reference: "mixed-old" } },
    { surfaceId: source, path: "/mixed-route/new", publicationId: "mixed-route-publication", validStart: null, validEnd: null,
      provenance: { type: "archive", reference: "mixed-current", url: "https://dondeaprendoaws.com/mixed-route/new", publishedAt: "2026-01-01" } },
    { surfaceId: source, path: "/mixed-route/reassign", publicationId: "mixed-route-disjoint", validStart: "2026-01-01", validEnd: "2027-01-01",
      provenance: { type: "deployment-manifest", reference: "mixed-reassign-old" } },
    { surfaceId: source, path: "/mixed-route/reassign", publicationId: "mixed-route-next-owner", validStart: "2027-01-01", validEnd: "2028-01-01",
      provenance: { type: "deployment-manifest", reference: "mixed-reassign-next" } },
    { surfaceId: source, path: "/mixed-route/conflict-current", publicationId: "mixed-route-conflict", validStart: "2026-01-01", validEnd: "2026-01-16",
      provenance: { type: "deployment-manifest", reference: "mixed-conflict-current" } },
    { surfaceId: source, path: "/mixed-route/conflict-old", publicationId: "mixed-route-conflict", validStart: "2026-01-01", validEnd: "2028-01-01",
      provenance: { type: "deployment-manifest", reference: "mixed-conflict-old" } },
    { surfaceId: source, path: "/mixed-route/conflict-current", publicationId: "mixed-route-conflict-other", validStart: "2026-01-16", validEnd: "2028-01-01",
      provenance: { type: "deployment-manifest", reference: "mixed-conflict-other" } },
    { surfaceId: source, path: "/mixed-route/bridge30-current", publicationId: "mixed-route-bridge-30", validStart: "2026-01-01", validEnd: "2026-01-16",
      provenance: { type: "deployment-manifest", reference: "mixed-bridge30-current" } },
    { surfaceId: source, path: "/mixed-route/bridge30-current", publicationId: "mixed-route-bridge-30", validStart: null, validEnd: null,
      provenance: { type: "archive", reference: "mixed-bridge30-current" } },
    { surfaceId: source, path: "/mixed-route/bridge30-old", publicationId: "mixed-route-bridge-30", validStart: "2026-01-16", validEnd: "2027-01-01",
      provenance: { type: "deployment-manifest", reference: "mixed-bridge30-old" } },
    { surfaceId: source, path: "/mixed-route/bridge365-current", publicationId: "mixed-route-bridge-365", validStart: "2026-01-01", validEnd: "2026-07-03",
      provenance: { type: "deployment-manifest", reference: "mixed-bridge365-current" } },
    { surfaceId: source, path: "/mixed-route/bridge365-current", publicationId: "mixed-route-bridge-365", validStart: null, validEnd: null,
      provenance: { type: "archive", reference: "mixed-bridge365-current" } },
    { surfaceId: source, path: "/mixed-route/bridge365-old", publicationId: "mixed-route-bridge-365", validStart: "2026-07-03", validEnd: "2027-01-01",
      provenance: { type: "deployment-manifest", reference: "mixed-bridge365-old" } },
  ];
  const qualifications = [{ start: "2026-01-01", end: "2027-04-01", section: "/", reference: "mixed-route-instrumentation", exhaustive: true }];
  const reportFor = (kind, rows) => ({ scope: scopeFor(kind), sliceKey: `mixed-route-${kind}`, start: "2026-01-01", end: "2027-04-01",
    observedAt: "2027-03-31T12:00:00.000Z", coverage: [{ start: "2026-01-01", end: "2027-04-01", status: "complete" }],
    qualifications: { instrumentation: qualifications }, rows });
  const trafficRows = [
    { date: "2026-01-02", language: "en", path: "/mixed-route/old", views: 10 },
    { date: "2026-01-02", language: "en", path: "/mixed-route/new", views: 90 },
    { date: "2026-01-04", language: "en", path: "/mixed-route/new", views: 0 },
    { date: "2026-01-02", language: "en", path: "/mixed-route/reassign", views: 20 },
    ...dayList("2026-01-01", 15).map((date) => ({ date, language: "en", path: "/mixed-route/bridge30-current", views: 2 })),
    ...dayList("2026-01-16", 15).map((date) => ({ date, language: "en", path: "/mixed-route/bridge30-old", views: 3 })),
    ...dayList("2026-01-16", 15).map((date) => ({ date, language: "en", path: "/mixed-route/bridge30-current", views: 90 })),
    ...dayList("2026-01-01", 183).map((date) => ({ date, language: "en", path: "/mixed-route/bridge365-current", views: 1 })),
    ...dayList("2026-07-03", 182).map((date) => ({ date, language: "en", path: "/mixed-route/bridge365-old", views: 2 })),
    ...dayList("2026-07-03", 182).map((date) => ({ date, language: "en", path: "/mixed-route/bridge365-current", views: 90 })),
    ...dayList("2026-01-01", 15).map((date) => ({ date, language: "en", path: "/mixed-route/conflict-current", views: 4 })),
    ...dayList("2026-01-16", 15).map((date) => ({ date, language: "en", path: "/mixed-route/conflict-old", views: 6 })),
  ];
  const outboundRows = [
    { date: "2026-01-02", language: "en", path: "/mixed-route/old", destinationId: "robot-runner", clicks: 1 },
    { date: "2026-01-02", language: "en", path: "/mixed-route/new", destinationId: "robot-runner", clicks: 9 },
    { date: "2026-01-04", language: "en", path: "/mixed-route/new", destinationId: "robot-runner", clicks: 0 },
    ...dayList("2026-01-16", 15).map((date) => ({ date, language: "en", path: "/mixed-route/bridge30-old", destinationId: "robot-runner", clicks: 1 })),
    ...dayList("2026-01-16", 15).map((date) => ({ date, language: "en", path: "/mixed-route/bridge30-current", destinationId: "robot-runner", clicks: 9 })),
    ...dayList("2026-07-03", 182).map((date) => ({ date, language: "en", path: "/mixed-route/bridge365-old", destinationId: "robot-runner", clicks: 1 })),
    ...dayList("2026-07-03", 182).map((date) => ({ date, language: "en", path: "/mixed-route/bridge365-current", destinationId: "robot-runner", clicks: 9 })),
  ];
  const config = await runCatalog({ action: "status" }, reader);
  await runMeasurements({ action: "import", operationId: `mixed-route-measurements-${randomUUID()}`, expectedConfigRevision: config.configRevision,
    publicationPaths: paths, reports: [{ report: reportFor("traffic", trafficRows), expectedReportRevision: null },
      { report: reportFor("outbound", outboundRows), expectedReportRevision: null }] }, writer);
  const forecast = await import(`../../infra/audience-sql-forecast.mjs?mixedRoute=${Date.now()}`);
  const handler = forecast.createAudienceForecastHandler({ dataApi: reader, now: () => new Date("2027-04-01T12:00:00.000Z") });
  const findings = [];
  const checkEqual = (actual, expected, message) => {
    try { assert.deepEqual(actual, expected); } catch { findings.push(`${message}: ${JSON.stringify(actual)} !== ${JSON.stringify(expected)}`); }
  };
  const selected = async (horizon, articleBasis, detail = {}) => {
    const query = { horizon: String(horizon), language: "en", metric: "reach", sort: "total", surface: source, articleBasis };
    const summary = readBody(await handler(eventFor(query)));
    const versions = Object.fromEntries(Object.entries(summary.versions).map(([key, value]) => [key, String(value)]));
    return readBody(await handler(eventFor({ ...query, activityId, ...versions, ...detail }))).activities.find(({ id }) => id === activityId);
  };
  for (const horizon of [30, 365]) {
    const strict = await selected(horizon, "strict");
    const estimated = await selected(horizon, "estimated");
    const strictEvidence = strict.baseline.evidence;
    const estimatedEvidence = estimated.baseline.evidence;
    const strictCurrent = strictEvidence.samples.find(({ publicationId }) => publicationId === "mixed-route-publication");
    const estimatedCurrent = estimatedEvidence.samples.find(({ publicationId }) => publicationId === "mixed-route-publication");
    const strictDisjoint = strictEvidence.samples.find(({ publicationId }) => publicationId === "mixed-route-disjoint");
    const estimatedDisjoint = estimatedEvidence.samples.find(({ publicationId }) => publicationId === "mixed-route-disjoint");
    const estimatedBridge30 = estimatedEvidence.samples.find(({ publicationId }) => publicationId === "mixed-route-bridge-30");
    const estimatedBridge365 = estimatedEvidence.samples.find(({ publicationId }) => publicationId === "mixed-route-bridge-365");
    const estimatedConflict = estimatedEvidence.samples.find(({ publicationId }) => publicationId === "mixed-route-conflict");
    checkEqual(strictCurrent?.value, 10, `strict ${horizon}-day traffic keeps only the finite /old route`);
    checkEqual(estimatedCurrent?.value, 10, `estimated ${horizon}-day traffic does not borrow pending /new facts`);
    checkEqual(estimatedCurrent?.basis, "strict", "pending alias is not admitted as strict evidence");
    checkEqual(strictDisjoint?.value, 20, `strict ${horizon}-day disjoint reassignment retains own route facts`);
    checkEqual(estimatedDisjoint?.value, 20, `estimated ${horizon}-day disjoint reassignment retains own dated owner`);
    checkEqual(estimatedBridge30?.value, 75, `estimated ${horizon}-day bridge keeps finite facts and excludes pending current facts`);
    checkEqual(estimatedBridge365?.value, horizon === 30 ? 30 : 547, `estimated ${horizon}-day bridge keeps its own finite route days`);
    checkEqual(estimatedConflict?.value, 150, `estimated ${horizon}-day strict facts survive a disjoint current-path owner`);
    const rate = estimatedEvidence.outboundRates.find(({ destination }) => destination === "robot-runner");
    checkEqual({ numerator: rate?.numerator, denominator: rate?.denominator, status: rate?.status },
      { numerator: horizon === 30 ? 16 : 198, denominator: horizon === 30 ? 285 : 802, status: "complete" },
      `estimated ${horizon}-day clicks use finite route ownership only`);
    const first = await selected(horizon, "estimated", { evidenceLimit: "1" });
    assert.equal(first.baseline.evidence.evidencePage.limit, 1);
    let pages = 1;
    let page = first;
    while (page.baseline.evidence.evidencePage.nextCursor) {
      const cursor = page.baseline.evidence.evidencePage.nextCursor;
      page = readBody(await handler(eventFor({ horizon: String(horizon), language: "en", metric: "reach", sort: "total", surface: source,
        articleBasis: "estimated", activityId, evidenceCursor: cursor }))).activities.find(({ id }) => id === activityId);
      pages += 1;
    }
    assert.ok(pages >= 1, "full evidence pagination remains resumable");
  }

  const beforePartialTraffic = await runMeasurements({ action: "get-report", scope: scopeFor("traffic"), sliceKey: "mixed-route-traffic" }, reader);
  const partialConfig = await runCatalog({ action: "status" }, reader);
  await runMeasurements({ action: "replace-report", operationId: `mixed-route-partial-instrumentation-${randomUUID()}`, expectedConfigRevision: partialConfig.configRevision,
    expectedReportRevision: beforePartialTraffic.report.revision,
    report: { ...beforePartialTraffic.report, rows: beforePartialTraffic.rows, qualifications: { instrumentation: [] } } }, writer);
  const partialWithoutNull = await selected(30, "estimated");
  const partialWithoutNullViews = partialWithoutNull.baseline.evidence.exclusions.find(({ publicationId, contentId, evidenceKind }) =>
    publicationId === "mixed-route-publication" && contentId === "https://dondeaprendoaws.com/mixed-route/new" && evidenceKind !== "rate-exclusion");
  checkEqual(partialWithoutNullViews?.knownValue, 10, "partial traffic without nulls preserves its known quantity");
  const partialWithoutNullClicks = partialWithoutNull.baseline.evidence.rateExclusions.find(({ publicationId, destination }) =>
    publicationId === "mixed-route-publication" && destination === "robot-runner");
  checkEqual(partialWithoutNullClicks?.knownValue, 1, "partial clicks without nulls preserve their known quantity");
  const afterPartialTraffic = await runMeasurements({ action: "get-report", scope: scopeFor("traffic"), sliceKey: "mixed-route-traffic" }, reader);
  await runMeasurements({ action: "replace-report", operationId: `mixed-route-partial-instrumentation-restore-${randomUUID()}`, expectedConfigRevision: partialConfig.configRevision,
    expectedReportRevision: afterPartialTraffic.report.revision,
    report: { ...afterPartialTraffic.report, rows: afterPartialTraffic.rows, qualifications: { instrumentation: qualifications } } }, writer);

  const currentTraffic = await runMeasurements({ action: "get-report", scope: scopeFor("traffic"), sliceKey: "mixed-route-traffic" }, reader);
  const currentOutbound = await runMeasurements({ action: "get-report", scope: scopeFor("outbound"), sliceKey: "mixed-route-outbound" }, reader);
  const latestConfig = await runCatalog({ action: "status" }, reader);
  await runMeasurements({ action: "replace-report", operationId: `mixed-route-null-${randomUUID()}`, expectedConfigRevision: latestConfig.configRevision,
    expectedReportRevision: currentTraffic.report.revision,
    report: { ...currentTraffic.report, rows: [...currentTraffic.rows, { date: "2026-01-03", language: "en", path: "/mixed-route/new", views: null }], coverage: currentTraffic.coverage } }, writer);
  const afterNullTraffic = await runMeasurements({ action: "get-report", scope: scopeFor("traffic"), sliceKey: "mixed-route-traffic" }, reader);
  await runMeasurements({ action: "replace-report", operationId: `mixed-route-null-clicks-${randomUUID()}`, expectedConfigRevision: latestConfig.configRevision,
    expectedReportRevision: currentOutbound.report.revision,
    report: { ...currentOutbound.report, rows: [...currentOutbound.rows, { date: "2026-01-03", language: "en", path: "/mixed-route/new", destinationId: "robot-runner", clicks: null }], coverage: currentOutbound.coverage } }, writer);
  const afterNull = await selected(30, "estimated");
  checkEqual(afterNull.baseline.evidence.samples.find(({ publicationId }) => publicationId === "mixed-route-publication")?.value, 10,
    "a pending null does not taint the finite alias view sample");
  checkEqual(afterNull.baseline.evidence.outboundRates.find(({ destination }) => destination === "robot-runner")?.numerator, 16,
    "a pending null does not taint the finite alias click numerator");
  assert.ok(afterNullTraffic.rows.some(({ path, views }) => path === "/mixed-route/new" && views === null), "the null fact remains stored");
  const latestTrafficWithPending = await runMeasurements({ action: "get-report", scope: scopeFor("traffic"), sliceKey: "mixed-route-traffic" }, reader);
  await runMeasurements({ action: "replace-report", operationId: `mixed-route-null-known-views-${randomUUID()}`, expectedConfigRevision: latestConfig.configRevision,
    expectedReportRevision: latestTrafficWithPending.report.revision,
    report: { ...latestTrafficWithPending.report, rows: [...latestTrafficWithPending.rows,
      { date: "2026-01-03", language: "en", path: "/mixed-route/old", views: null }], coverage: latestTrafficWithPending.coverage } }, writer);
  const latestOutboundWithPending = await runMeasurements({ action: "get-report", scope: scopeFor("outbound"), sliceKey: "mixed-route-outbound" }, reader);
  await runMeasurements({ action: "replace-report", operationId: `mixed-route-null-known-clicks-${randomUUID()}`, expectedConfigRevision: latestConfig.configRevision,
    expectedReportRevision: latestOutboundWithPending.report.revision,
    report: { ...latestOutboundWithPending.report, rows: [...latestOutboundWithPending.rows,
      { date: "2026-01-03", language: "en", path: "/mixed-route/old", destinationId: "robot-runner", clicks: null }], coverage: latestOutboundWithPending.coverage } }, writer);
  for (const horizon of [30, 365]) {
    const knownPartial = await selected(horizon, "estimated");
    const knownViewExclusion = knownPartial.baseline.evidence.exclusions.find(({ publicationId, contentId, evidenceKind }) =>
      publicationId === "mixed-route-publication" && contentId === "https://dondeaprendoaws.com/mixed-route/new" && evidenceKind !== "rate-exclusion");
    checkEqual(knownViewExclusion?.knownValue, 10, `estimated ${horizon}-day partial views preserve the known quantity`);
    const knownClickExclusion = knownPartial.baseline.evidence.rateExclusions.find(({ publicationId, destination }) =>
      publicationId === "mixed-route-publication" && destination === "robot-runner");
    checkEqual(knownClickExclusion?.knownValue, 1, `estimated ${horizon}-day partial clicks preserve the known quantity`);
  }
  const partialCases = ["known-zero", "all-null", "no-proof"];
  const beforePartialCases = new Map();
  for (const horizon of [30, 365]) for (const basis of ["strict", "estimated"]) {
    beforePartialCases.set(`${horizon}/${basis}`, await selected(horizon, basis));
  }
  await runCatalog({ action: "import", operationId: `partial-quantity-catalog-${randomUUID()}`,
    publications: partialCases.map((name) => ({ id: `partial-quantity-${name}`, providerId: `partial-quantity-${name}`,
      title: `Partial quantity ${name}`, sourceId: source, language: "en", publishedAt: "2026-01-01",
      url: `https://dondeaprendoaws.com/partial-quantity/${name}`, channel: "web" })),
    publicationPaths: partialCases.filter((name) => name !== "no-proof").map((name) => ({ surfaceId: source,
      path: `/partial-quantity/${name}`, publicationId: `partial-quantity-${name}`, validStart: "2026-01-01", validEnd: "2027-01-01",
      provenance: { type: "deployment-manifest", reference: `partial-quantity-${name}` } })) }, writer);
  for (const kind of ["traffic", "outbound"]) {
    const stored = await runMeasurements({ action: "get-report", scope: scopeFor(kind), sliceKey: `mixed-route-${kind}` }, reader);
    const metric = kind === "traffic" ? "views" : "clicks";
    const fact = (name, date, value, languageBasis) => ({ date, language: "en", languageBasis,
      path: `/partial-quantity/${name}`, [metric]: value, ...(kind === "outbound" ? { destinationId: "robot-runner" } : {}) });
    await runMeasurements({ action: "replace-report", operationId: `partial-quantity-${kind}-${randomUUID()}`,
      expectedConfigRevision: latestConfig.configRevision, expectedReportRevision: stored.report.revision,
      report: { ...stored.report, rows: [...stored.rows,
        fact("known-zero", "2026-01-01", 0, "path"), fact("known-zero", "2026-01-02", null, "native"),
        fact("all-null", "2026-01-01", null, "native")], coverage: stored.coverage } }, writer);
  }
  for (const horizon of [30, 365]) for (const basis of ["strict", "estimated"]) {
    const before = beforePartialCases.get(`${horizon}/${basis}`);
    const page = await selected(horizon, basis);
    const evidence = page.baseline.evidence;
    const excluded = new Map(evidence.exclusions.filter((row) => row.evidenceKind !== "rate-exclusion").map((row) => [row.publicationId, row]));
    const clicks = new Map((evidence.rateExclusions ?? []).filter((row) => row.destination === "robot-runner").map((row) => [row.publicationId, row]));
    for (const name of partialCases) {
      const id = `partial-quantity-${name}`;
      assert.ok(excluded.has(id), `${basis}/${horizon} actually returns ${name}'s exclusion`);
      assert.equal(evidence.samples.some((row) => row.publicationId === id), false, `${name} never enters the cohort`);
    }
    const zero = excluded.get("partial-quantity-known-zero");
    assert.equal(zero.knownValue, 0, `${basis}/${horizon} retains an observed zero alongside a null`);
    assert.equal(zero.unit, "views");
    assert.equal(zero.completeDays, horizon); assert.equal(zero.attributedDays, horizon);
    const nullOnly = excluded.get("partial-quantity-all-null");
    assert.equal(nullOnly.completeDays, horizon); assert.equal(nullOnly.attributedDays, horizon);
    assert.equal(Object.hasOwn(nullOnly, "knownValue"), false, "a closed, fully covered all-null window stays unknown");
    assert.equal(Object.hasOwn(excluded.get("partial-quantity-no-proof"), "knownValue"), false,
      "an unproven route with no facts is not a measured zero");
    assert.ok(clicks.has("partial-quantity-known-zero")); assert.ok(clicks.has("partial-quantity-all-null"));
    assert.equal(clicks.get("partial-quantity-known-zero").knownValue, 0);
    assert.equal(clicks.get("partial-quantity-known-zero").unit, "clicks");
    assert.equal(Object.hasOwn(clicks.get("partial-quantity-all-null"), "knownValue"), false);
    assert.equal(page.baseline.sampleSize, before.baseline.sampleSize, "partial values never enlarge the sample");
    const rate = (value) => value.baseline.evidence.outboundRates.find((row) => row.destination === "robot-runner");
    for (const key of ["value", "numerator", "denominator", "sampleSize"]) assert.equal(rate(page)?.[key], rate(before)?.[key],
      `${basis}/${horizon} partial values do not change rate ${key}`);
    let paged = await selected(horizon, basis, { evidenceLimit: "1" });
    const allExclusions = [...paged.baseline.evidence.exclusions];
    while (paged.baseline.evidence.evidencePage.nextCursor) {
      paged = readBody(await handler(eventFor({ horizon: String(horizon), language: "en", metric: "reach", sort: "total", surface: source,
        articleBasis: basis, activityId, evidenceCursor: paged.baseline.evidence.evidencePage.nextCursor }))).activities.find(({ id }) => id === activityId);
      allExclusions.push(...paged.baseline.evidence.exclusions);
    }
    assert.equal(allExclusions.find((row) => row.publicationId === "partial-quantity-known-zero" && row.evidenceKind !== "rate-exclusion")?.knownValue, 0,
      "last-page access preserves the partial known zero");
  }
  assert.deepEqual(findings, [], findings.join("; "));
});

test("native GA4 article observations use the complete active semantic selector", options, async () => {
  const { runCatalog, createCatalogDataApi } = await import("../../scripts/audience-catalog.mjs");
  const { runAudienceMeasurements } = await import("../../scripts/audience-measurements.mjs");
  const { createAudienceForecastHandler } = await import("../../infra/audience-sql-forecast.mjs");
  const api = await createCatalogDataApi(process.env);
  const catalog = (command) => runCatalog(command, { dataApi: api });
  const measurements = (command) => runAudienceMeasurements(command, { dataApi: api });
  await catalog({ action: "migrate" });
  await measurements({ action: "migrate" });
  const active = { ...selector, propertyId: "424203319" };
  const config = artifact();
  const prior = await catalog({ action: "status" });
  config.revision = "7".repeat(40);
  config.previousRevision = prior.configRevision;
  config.sources[0].selector = active;
  config.measurement.selectors["personal-site"].ga4 = active;
  await catalog({ action: "config", operationId: randomUUID(), expectedConfigRevision: prior.configRevision, artifact: config });
  const ids = [];
  for (const key of ["semantic-active", "semantic-inactive-only"]) {
    await catalog({ action: "add", operationId: randomUUID(), publication: {
      providerId: key, title: key, sourceId: "personal-site", language: "en", publishedAt: "2026-01-01",
      url: `https://guilleojeda.com/public/${key}`,
    } });
    ids.push((await catalog({ action: "get", sourceId: "personal-site", providerId: key })).publication.id);
  }
  const entries = [];
  const addReport = (kind, selected, key, value, publications, observedAt) => {
    const reportScope = { surfaceId: "personal-site", provider: "ga4", kind, definitionVersion: 1, timeZone: "UTC", selector: selected };
    entries.push({ expectedReportRevision: null, report: {
      scope: reportScope, sliceKey: key, start: "2026-01-01", end: "2027-01-01", observedAt,
      coverage: [{ start: "2026-01-01", end: "2027-01-01", status: "complete" }], rows: [],
      observations: publications.flatMap((publicationId) => [30, 365].map((horizon) => ({
        id: `${key}-${publicationId}-${horizon}`, publicationId, metric: "content-performance", language: "en",
        unit: "article-views", value, basis: "snapshot", periodStart: "2026-01-01",
        periodEnd: horizon === 30 ? "2026-01-31" : "2027-01-01", observedAt, coverage: "complete",
        provenance: { source: "ga4", timeZone: "UTC" },
      }))),
    } });
  };
  addReport("article-reach", { ...active, id: "captured-bookkeeping", recordedSince: "2025-01-01", timeZone: "Etc/UTC" },
    "semantic-compatible", 11, [ids[0]], "2027-02-01T12:00:00Z");
  for (const kind of ["article-reach", "observation"]) {
    for (const [index, difference] of [{ pathFilter: "/private/*" }, { exclusion: "another-population" }, { legacyScopeId: "incompatible" }].entries()) {
      addReport(kind, { ...active, ...difference }, `semantic-inactive-${kind}-${index}`, 999, ids, "2027-03-01T12:00:00Z");
    }
  }
  await measurements({ action: "import", operationId: randomUUID(), expectedConfigRevision: config.revision, reports: entries });
  const handler = createAudienceForecastHandler({ dataApi: api, now: () => new Date("2027-04-01T12:00:00Z") });
  const selected = async (horizon) => {
    const query = selectedQuery(horizon);
    const summary = body(await handler(event(query)));
    const versions = Object.fromEntries(Object.entries(summary.versions).map(([key, value]) => [key, String(value)]));
    const detail = body(await handler(event({ ...query, ...versions, activityId }))).activities.find(({ id }) => id === activityId);
    const compact = summary.activities.find(({ id }) => id === activityId);
    for (const key of ["value", "status", "unit"]) assert.equal(detail.baseline[key], compact.baseline[key], `summary and detail share ${key}`);
    return detail;
  };
  for (const horizon of [30, 365]) {
    const evidence = (await selected(horizon)).baseline.evidence;
    assert.equal(evidence.samples.find(({ publicationId }) => publicationId === ids[0])?.value, 11,
      `${horizon}-day active observation preserves bookkeeping and canonical timezone equivalence`);
    assert.equal(evidence.samples.some(({ publicationId }) => publicationId === ids[1]), false,
      `${horizon}-day observation from another population cannot fabricate a sample`);
    assert.equal(evidence.samples.some(({ observationId }) => observationId?.startsWith("semantic-inactive-")), false);
  }
  const fallbackPath = "/public/semantic-inactive-only";
  await measurements({ action: "import", operationId: randomUUID(), expectedConfigRevision: config.revision,
    publicationPaths: [{ surfaceId: "personal-site", publicationId: ids[1], path: fallbackPath,
      validStart: "2026-01-01", validEnd: "2028-01-01", provenance: { reference: "semantic-fallback-route" } }],
    reports: [{ expectedReportRevision: null, report: {
      scope: { surfaceId: "personal-site", provider: "ga4", kind: "traffic", definitionVersion: 1, timeZone: "UTC", selector: active },
      sliceKey: "semantic-daily-fallback", start: "2026-01-01", end: "2027-01-01", observedAt: "2027-01-02T12:00:00Z",
      coverage: [{ start: "2026-01-01", end: "2027-01-01", status: "complete" }],
      qualifications: { instrumentation: [{ start: "2026-01-01", end: "2027-01-01", paths: [fallbackPath],
        reference: "semantic-fallback-instrumentation", exhaustive: true }] },
      rows: [{ date: "2026-01-01", language: "en", path: fallbackPath, views: 5 }],
    } }],
  });
  for (const horizon of [30, 365]) {
    const evidence = (await selected(horizon)).baseline.evidence;
    const fallback = evidence.samples.find(({ publicationId }) => publicationId === ids[1]);
    assert.equal(fallback?.value, 5, `${horizon}-day compatible daily evidence remains available`);
    assert.equal(fallback.observationId, undefined, "inactive native observations do not displace the daily cohort");
  }
  const manual = structuredClone(config);
  manual.revision = "8".repeat(40); manual.previousRevision = config.revision;
  manual.sources[0].selector = null; manual.measurement.selectors = {};
  await catalog({ action: "config", operationId: randomUUID(), expectedConfigRevision: config.revision, artifact: manual });
  entries.length = 0;
  addReport("observation", {}, "semantic-no-configured-selector", 888, [ids[0]], "2027-03-02T12:00:00Z");
  await measurements({ action: "import", operationId: randomUUID(), expectedConfigRevision: manual.revision, reports: entries });
  for (const horizon of [30, 365]) {
    const evidence = (await selected(horizon)).baseline.evidence;
    assert.equal(evidence.samples.some(({ publicationId }) => ids.includes(publicationId)), false,
      `${horizon}-day GA4 observation requires an actual configured GA4 selector`);
  }
});

test("the same five articles give 29 known clicks, a 20/40 rate and effort-dependent efficiency", options, async () => {
  assert.match(process.env.AUDIENCE_CATALOG_DATABASE ?? "", databasePattern);
  const { runCatalog, createCatalogDataApi } = await import("../../scripts/audience-catalog.mjs");
  const { runAudienceMeasurements } = await import("../../scripts/audience-measurements.mjs");
  const { createAudienceHistoryHandler } = await import("../../infra/audience-sql-history.mjs");
  const { createAudienceForecastHandler } = await import("../../infra/audience-sql-forecast.mjs");
  const dataApi = await createCatalogDataApi(process.env);
  const catalog = (command) => runCatalog(command, { dataApi });
  const measurements = (command) => runAudienceMeasurements(command, { dataApi });
  await catalog({ action: "migrate" });
  await measurements({ action: "migrate" });
  const active = { ...selector, propertyId: "424203325" };
  const source = "personal-site";
  // Other tests have independent English observations on this site.
  const spanishAction = "article:personal-site:es";
  async function setEffort(minutes, revision) {
    const config = artifact();
    config.references.activities = [{ id: spanishAction, type: "article", surface: source, language: "es", title: "Spanish articles" }];
    config.previousRevision = (await catalog({ action: "status" })).configRevision;
    config.revision = revision;
    config.sources[0].selector = active;
    config.measurement.selectors[source].ga4 = active;
    config.references.effort = [{ id: "five-articles", activityId: spanishAction, minutes }];
    await catalog({ action: "config", operationId: randomUUID(), expectedConfigRevision: config.previousRevision, artifact: config });
  }
  const revision = "4".repeat(40);
  await setEffort(120, revision);
  const paths = [];
  const date = "2026-01-01";
  const end = "2026-01-31";
  const views = [10, 30, 0, 60, null];
  const clicks = [15, 5, null, null, 9];
  for (const i of views.keys()) {
    const providerId = "five-articles-" + i;
    const path = "/" + providerId;
    await catalog({ action: "add", operationId: randomUUID(), publication: { sourceId: source, providerId,
      title: providerId, language: "es", publishedAt: date, url: "https://guilleojeda.com" + path, channel: "web" } });
    const { publication } = await catalog({ action: "get", sourceId: source, providerId });
    paths.push({ surfaceId: source, publicationId: publication.id, path, validStart: date, validEnd: end,
      provenance: { type: "owner-record", reference: "five-article-control" } });
  }
  const reports = ["traffic", "outbound"].map(kind => ({
    expectedReportRevision: null, report: {
      scope: { ...scope(kind), selector: active }, sliceKey: "five-" + kind, start: date, end,
      observedAt: "2026-02-03T12:00:00Z", coverage: [{ start: date, end, status: "complete" }],
      qualifications: { instrumentation: [{ start: date, end, paths: paths.map(p => p.path), exhaustive: true, reference: "five-article-control" }] },
      rows: paths.map(({ path }, i) => ({ date, path, language: "es", languageBasis: "native",
        ...(kind === "traffic" ? { views: views[i] } : { destinationId: "robot-runner", clicks: clicks[i] }) })),
    }
  }));
  await measurements({ action: "import", operationId: randomUUID(), expectedConfigRevision: revision, publicationPaths: paths, reports });
  const history = createAudienceHistoryHandler({ dataApi, cursorKey: Buffer.from("five-article-history") });
  const read = async query => body(await history({ ...event(query), rawPath: "/api/audience", path: "/api/audience" }));
  const forecast = createAudienceForecastHandler({ dataApi, now: () => new Date("2026-02-05T12:00:00Z") });
  const query = { ...selectedQuery(30), language: "es" };
  async function verify(perHour) {
    const range = { start: date, end: "2026-01-30", language: "es" };
    const summary = await read(range);
    const outbound = await read({ ...range, panel: "report", source, report: "outbound", ...summary.versions });
    assert.deepEqual([outbound.total, outbound.status], [29, "partial"]);
    const comparison = body(await forecast(event(query)));
    assert.ok(comparison.forecastEvidenceCursor);
    const detail = event({ ...query, activityId: spanishAction, ...comparison.versions,
      evidenceLimit: "100", evidenceCursor: comparison.forecastEvidenceCursor });
    const detailResponse = body(await forecast(detail));
    const article = detailResponse.activities.find(a => a.id === spanishAction);
    const { baseline } = article;
    const { sum, median, zeros, samples, outboundRates } = baseline.evidence;
    assert.deepEqual([baseline.sampleSize, sum, baseline.value, median, zeros], [4, 100, 25, 20, 1]);
    assert.deepEqual(new Set(samples.map(s => s.publicationId)), new Set(paths.slice(0, 4).map(p => p.publicationId)));
    const rate = outboundRates.find(r => r.destination === "robot-runner");
    assert.deepEqual([rate.sampleSize, rate.numerator, rate.denominator, rate.value, rate.unit], [2, 20, 40, 0.5, "clicks-per-view"]);
    const branch = article.forecast.edges.find(e => e.destination === "robot-runner");
    assert.deepEqual([branch.value, branch.outputUnit], [12.5, "clicks"]);
    const reference = comparison.rankings["per-hour"].find(r => r.activityId === spanishAction);
    const row = comparison.results.find(r => r.resultId === reference?.resultId);
    assert.ok(row, "the per-hour ordering resolves its result reference");
    const detailResult = detailResponse.results.find(r => r.resultId === detailResponse.rankings.total.find(r => r.activityId === spanishAction)?.resultId);
    assert.deepEqual([detailResult?.value, row.value, row.unit, row.perHour],
      [25, 25, "views", perHour]);
    return detail;
  }
  const first = await verify(12.5);
  await setEffort(60, "5".repeat(40));
  const stale = await forecast(first);
  assert.equal(stale.statusCode, 409);
  assert.deepEqual(Object.keys(JSON.parse(stale.body)), ["error"]);
  await verify(25);
});
