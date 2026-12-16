import test from "node:test";
import assert from "node:assert/strict";
import {
  createCatalogDataApi,
  runCatalog,
} from "../../scripts/audience-catalog.mjs";
import { runAudienceMeasurements } from "../../scripts/audience-measurements.mjs";
import { createAudienceHistoryHandler } from "../../infra/audience-sql-history.mjs";
import { createAudienceForecastHandler } from "../../infra/audience-sql-forecast.mjs";
import {readConfirmedMeasurementSnapshot} from "../../infra/audience-measurement-projection.mjs";
const enabled = process.env.RUN_AUDIENCE_MEASUREMENTS_ACCEPTANCE === "1";
const revision = "a".repeat(40);
const source = "donde-aprendo-aws";
const selector = {
  propertyId: "424203315",
  hostname: "dondeaprendoaws.com",
  timeZone: "UTC",
  recordedSince: "2026-01-01",
};
const arrivalSource = "personal-site";
const arrivalSelector = {
  propertyId: "999000111",
  hostname: "guilleojeda.com",
  timeZone: "UTC",
  recordedSince: "2026-01-01",
};
function event(query, forecast = false) {
  return {
    rawPath: forecast ? "/api/audience/forecast" : "/api/audience",
    rawQueryString: new URLSearchParams(query).toString(),
    queryStringParameters: query,
    requestContext: { http: { method: "GET" } },
  };
}
const body = (r) => JSON.parse(r.body);
test(
  "one dated boundary correction reaches catalog, CLI history, article detail and forecast",
  { skip: !enabled, timeout: 600000 },
  async () => {
    assert.match(
      process.env.AUDIENCE_CATALOG_DATABASE ?? "",
      /^audience_catalog_test_[a-z0-9_]+$/,
    );
    const api = await createCatalogDataApi();
    const reader = await createCatalogDataApi();
    const catalog = (c, a = api) => runCatalog(c, { dataApi: a });
    const measurements = (c, a = api) =>
      runAudienceMeasurements(c, { dataApi: a });
    await catalog({ action: "migrate" });
    await measurements({ action: "migrate" });
    await catalog({
      action: "config",
      operationId: "boundary-config",
      expectedConfigRevision: null,
      artifact: {
        revision,
        previousRevision: null,
        sources: [
          { id: source, acquisition: "manual", language: "en", selector },
          { id: arrivalSource, acquisition: "manual", language: null, selector: arrivalSelector },
        ],
        references: {
          talks: [],
          deliveries: [],
          recordings: [],
          books: [],
          courses: [],
          assumptions: [],
          effort: [],
          activities: [
            {
              id: "article:" + source + ":en",
              type: "article",
              surface: source,
              language: "en",
              title: "Boundary article",
            },
            {
              id: "article:" + arrivalSource + ":en",
              type: "article",
              surface: arrivalSource,
              language: "en",
              title: "Arrival English article",
            },
            {
              id: "article:" + arrivalSource + ":es",
              type: "article",
              surface: arrivalSource,
              language: "es",
              title: "Arrival Spanish article",
            },
          ],
        },
        measurement: {
          schemaVersion: 15,
          definitionVersion: 1,
          directoryAnalytics: { id: source, ...selector },
          selectors: { [source]: { ga4: selector }, [arrivalSource]: { ga4: arrivalSelector } },
        },
      },
    });
    const ids = [];
    for (const name of ["a", "b"]) {
      await catalog({
        action: "add",
        operationId: "boundary-" + name,
        publication: {
          sourceId: source,
          providerId: name,
          title: "Article " + name,
          language: "en",
          publishedAt: "2026-01-01",
          url: "https://dondeaprendoaws.com/" + name,
          channel: "web",
        },
      });
      ids.push(
        (
          await catalog(
            { action: "get", sourceId: source, providerId: name },
            reader,
          )
        ).publication.id,
      );
    }
    const extraIds = {};
    for (const name of ["zero", "pending", "click-only"]) {
      await catalog({
        action: "add",
        operationId: "boundary-" + name,
        publication: {
          sourceId: source,
          providerId: name,
          title: "Article " + name,
          language: "en",
          publishedAt: "2026-01-01",
          url: "https://dondeaprendoaws.com/" + name,
          channel: "web",
        },
      });
      extraIds[name] = (
        await catalog(
          { action: "get", sourceId: source, providerId: name },
          reader,
        )
      ).publication.id;
    }
    const provenance = {
      type: "deployment-manifest",
      reference: "verified-boundary-manifest",
    };
    const paths = [
      {
        surfaceId: source,
        path: "/shared",
        publicationId: ids[0],
        validStart: "2026-01-01",
        validEnd: "2026-01-03",
        provenance,
      },
      {
        surfaceId: source,
        path: "/shared",
        publicationId: ids[1],
        validStart: "2026-01-03",
        validEnd: "2026-01-31",
        provenance,
      },
      ...ids.map((id, i) => ({
        surfaceId: source,
        path: i ? "/b" : "/a",
        publicationId: id,
        validStart: "2026-01-01",
        validEnd: "2026-01-31",
        provenance: {...provenance,url:"https://dondeaprendoaws.com/historical-"+(i?"b":"a")},
      })),
      {
        surfaceId: source,
        path: "/zero",
        publicationId: extraIds.zero,
        validStart: "2026-01-01",
        validEnd: "2026-01-31",
        provenance: {...provenance,url:"https://dondeaprendoaws.com/zero"},
      },
      {
        surfaceId: source,
        path: "/click-only",
        publicationId: extraIds["click-only"],
        validStart: "2026-01-01",
        validEnd: "2026-01-31",
        provenance: {...provenance,url:"https://dondeaprendoaws.com/click-only"},
      },
    ];
    const report = {
      scope: {
        surfaceId: source,
        provider: "ga4",
        kind: "traffic",
        definitionVersion: 1,
        timeZone: "UTC",
        selector,
      },
      sliceKey: "boundary-january",
      start: "2026-01-01",
      end: "2026-01-31",
      observedAt: "2026-02-04T12:00:00Z",
      coverage: [
        { start: "2026-01-01", end: "2026-01-31", status: "complete" },
      ],
      qualifications: {
        instrumentation: [
          {
            start: "2026-01-01",
            end: "2026-01-31",
            section: "/",
            reference: "verified-boundary-manifest",
            exhaustive: true,
          },
          {
            start: "2026-01-01",
            end: "2026-01-31",
            section: "/click-only",
            reference: "explicit-withdrawal",
            exhaustive: false,
            exceptions: [{ path: "/click-only" }],
          },
        ],
      },
      rows: [11, 12, 13, 14].map((views, i) => ({
        date: "2026-01-0" + (i + 1),
        path: "/shared",
        language: "en",
        languageBasis: "native",
        views,
      })),
    };
    const clickReport = {
      scope: {
        surfaceId: source,
        provider: "ga4",
        kind: "outbound",
        definitionVersion: 1,
        timeZone: "UTC",
        selector,
      },
      sliceKey: "boundary-january-outbound",
      start: "2026-01-01",
      end: "2026-01-31",
      observedAt: "2026-02-04T12:00:00Z",
      coverage: [
        { start: "2026-01-01", end: "2026-01-31", status: "complete" },
      ],
      qualifications: {
        instrumentation: [{
          start: "2026-01-01",
          end: "2026-01-31",
          section: "/",
          reference: "verified-boundary-manifest",
          exhaustive: true,
        }],
      },
      rows: Array.from({ length: 205 }, (_, index) => ({
        date: "2026-01-02",
        path: "/click-only",
        language: "en",
        languageBasis: "native",
        destinationId: index === 0 ? "meetup" : index % 3 === 0 ? "Meetup_" + index : index % 3 === 1 ? "meetup-" + index : "meetup_" + index,
        clicks: index === 0 ? 9 : 0,
      })),
    };
    const retiredSelectorReport = {
      scope: {
        surfaceId: source,
        provider: "ga4",
        kind: "traffic",
        definitionVersion: 1,
        timeZone: "UTC",
        selector: { ...selector, propertyId: "999999999" },
      },
      sliceKey: "boundary-retired-selector",
      start: "2026-01-01",
      end: "2026-01-31",
      observedAt: "2026-02-04T12:00:00Z",
      coverage: [{ start: "2026-01-01", end: "2026-01-31", status: "complete" }],
      rows: [{ date: "2026-01-01", path: "/click-only", language: "en", languageBasis: "native", views: 500 }],
    };
    const observationReport = {
      scope: {
        surfaceId: source,
        provider: "collector",
        kind: "article-reach",
        definitionVersion: 1,
        timeZone: "UTC",
        selector: {},
      },
      sliceKey: "boundary-january-observations",
      start: "2026-01-01",
      end: "2026-01-31",
      observedAt: "2026-02-04T12:00:00Z",
      coverage: [
        { start: "2026-01-01", end: "2026-01-31", status: "complete" },
      ],
      observations: [
        {
          id: "boundary-click-only-observation",
          metric: "content-performance",
          subjectKey: extraIds["click-only"],
          publicationId: extraIds["click-only"],
          language: "en",
          basis: "period",
          value: 17,
          unit: "views",
          periodStart: "2026-01-02",
          periodEnd: "2026-01-03",
          observedAt: "2026-02-04T12:00:00Z",
          provenance: { source: "fixture", reference: "boundary-observation" },
          coverage: "complete",
        },
        ...["en", "es", null].map((language) => ({
          id: "boundary-language-observation-" + (language ?? "unknown"),
          metric: "content-performance",
          subjectKey: ids[1],
          publicationId: ids[1],
          language,
          basis: "period",
          value: language === "en" ? 30 : language === "es" ? 40 : 50,
          unit: "views",
          periodStart: "2026-01-01",
          periodEnd: "2026-01-31",
          observedAt: "2026-02-04T12:00:00Z",
          provenance: { source: "fixture", reference: "boundary-language-observation" },
          coverage: "complete",
        })),
      ],
    };
    const inboundReport = {
      scope: {
        surfaceId: source,
        provider: "ga4",
        kind: "inbound",
        definitionVersion: 1,
        timeZone: "UTC",
        selector,
      },
      sliceKey: "boundary-january-inbound",
      start: "2026-01-01",
      end: "2026-01-31",
      observedAt: "2026-02-04T12:00:00Z",
      coverage: [{ start: "2026-01-01", end: "2026-01-31", status: "complete" }],
      qualifications: { instrumentation: [{ start: "2026-01-01", end: "2026-01-31", section: "/", exhaustive: true }] },
      rows: [{ date: "2026-01-03", path: "/click-only", language: "en", languageBasis: "native", sourceId: "google", medium: "organic", campaign: null, sessions: 4 }],
    };
    const retiredObservationReport = {
      scope: { surfaceId: source, provider: "ga4", kind: "article-reach", definitionVersion: 1, timeZone: "UTC", selector: { ...selector, propertyId: "999999999" } },
      sliceKey: "boundary-retired-observation",
      start: "2026-01-01",
      end: "2026-01-31",
      observedAt: "2026-02-04T12:00:00Z",
      coverage: [{ start: "2026-01-01", end: "2026-01-31", status: "complete" }],
      observations: [{ id: "boundary-retired-observation", metric: "content-performance", subjectKey: extraIds["click-only"], publicationId: extraIds["click-only"], language: "en", basis: "period", value: 999, unit: "views", periodStart: "2026-01-02", periodEnd: "2026-01-03", observedAt: "2026-02-04T12:00:00Z", provenance: { source: "retired-selector" }, coverage: "complete" }],
    };
    await measurements({
      action: "import",
      operationId: "boundary-facts",
      expectedConfigRevision: revision,
      reports: [
        { report, expectedReportRevision: null },
        { report: retiredSelectorReport, expectedReportRevision: null },
        { report: clickReport, expectedReportRevision: null },
        { report: inboundReport, expectedReportRevision: null },
        { report: observationReport, expectedReportRevision: null },
        { report: retiredObservationReport, expectedReportRevision: null },
      ],
      publicationPaths: paths,
    });
    const cursorKey = Buffer.from("boundary-article-cursor-key");
    const history = createAudienceHistoryHandler({ dataApi: reader, cursorKey });
    const other = createAudienceHistoryHandler({
      dataApi: await createCatalogDataApi(),
      cursorKey,
    });
    const forecast = createAudienceForecastHandler({
      dataApi: reader,
      now: () => new Date("2026-02-05T12:00:00Z"),
    });
    const range = { start: "2026-01-01", end: "2026-01-30", language: "all" };
    async function cut() {
      const r = await history(event(range));
      assert.equal(r.statusCode, 200, r.body);
      return body(r).data ?? body(r);
    }
    async function totals(current) {
      const values = [];
      for (const id of ids) {
        const r = await history(
          event({
            ...range,
            panel: "article",
            source,
            publicationId: id,
            ...current.versions,
          }),
        );
        assert.equal(r.statusCode, 200, r.body);
        values.push((body(r).data ?? body(r)).totals.views);
      }
      return values;
    }
    async function samples() {
      const query = {horizon:"30",surface:source,language:"en",metric:"reach",sort:"total"};
      const summary = await forecast(event(query,true));
      assert.equal(summary.statusCode,200,summary.body);
      const r = await forecast(event({...query,activityId:"article:"+source+":en",...body(summary).versions},true));
      assert.equal(r.statusCode, 200, r.body);
      const result = body(r).activities.find(x=>x.id==="article:"+source+":en");
      return new Map(result.baseline.evidence.samples.map(x=>[x.publicationId,x.value]));
    }
    const before = await cut();
    assert.deepEqual(await totals(before), [23, 27]);
    let initial = await samples();
    assert.deepEqual(
      ids.map((id) => initial.get(id)),
      [23, 27],
    );
    // Reverse replacement order must still validate the same final partition.
    const command = {
      action: "import",
      operationId: "boundary-move",
      expectedConfigRevision: revision,
      publications: [],
      pathCorrections: [
        {
          surfaceId: source,
          path: "/shared",
          expectedRevision: 1,
          from: paths[1],
          to: { ...paths[1], validStart: "2026-01-02" },
        },
        {
          surfaceId: source,
          path: "/shared",
          expectedRevision: 1,
          from: paths[0],
          to: { ...paths[0], validEnd: "2026-01-02" },
        },
      ],
    };
    const applied = await catalog(command);
    const replay = await catalog(command);
    assert.deepEqual(replay, applied);
    const stale = await other(
      event({
        ...range,
        panel: "article",
        source,
        publicationId: ids[0],
        ...before.versions,
      }),
    );
    assert.equal(stale.statusCode, 409, stale.body);
    const after = await cut();
    assert.deepEqual(await totals(after), [11, 39]);
    let updated = await samples();
    assert.deepEqual(
      ids.map((id) => updated.get(id)),
      [11, 39],
    );
    for (let i = 0; i < ids.length; i++) {
      const cli = await measurements(
        {
          action: "get-publication-history",
          publicationId: ids[i],
          start: "2026-01-01",
          end: "2026-01-31",
          expectedDataRevision: after.versions.dataRevision,
        },
        reader,
      );
      assert.equal(
        cli.rows.reduce((n, x) => n + Number(x.value ?? 0), 0),
        i ? 39 : 11,
      );
    }
    const route = await measurements(
      {
        action: "get-publication-history",
        surfaceId: source,
        path: "/shared",
        start: "2026-01-01",
        end: "2026-01-31",
        expectedDataRevision: after.versions.dataRevision,
      },
      reader,
    );
    assert.equal(
      route.rows.reduce((n, x) => n + Number(x.value ?? 0), 0),
      50,
    );
    const preserved = await measurements(
      { action: "get-report", scope: report.scope, sliceKey: report.sliceKey },
      reader,
    );
    assert.deepEqual(preserved.rows, report.rows);
    const mixedReport = {
      ...report,
      rows: [
        ...report.rows,
        {
          date: "2026-01-01",
          path: "/b",
          language: "en",
          languageBasis: "path",
          views: 5,
        },
        {
          date: "2026-01-02",
          path: "/b",
          language: "en",
          languageBasis: "legacy",
          views: 7,
        },
      ],
    };
    await measurements({
      action: "replace-report",
      operationId: "boundary-language-report",
      expectedConfigRevision: revision,
      expectedReportRevision: preserved.report.revision,
      report: mixedReport,
    });
    const owner = (await catalog({ action: "get", id: ids[1] }, reader))
      .publication;
    await catalog({
      action: "edit",
      operationId: "boundary-language-correction",
      id: ids[1],
      expectedRevision: owner.revision,
      changes: { language: "es" },
      provenance: {
        source: "owner",
        reference: "verified-language-correction",
      },
    });
    let languageCut = await cut();
    const byLanguage = {};
    const articleByLanguage = {};
    for (const language of ["all", "en", "es"]) {
      const res = await other(
        event({
          ...range,
          language,
          panel: "article",
          source,
          publicationId: ids[1],
          ...languageCut.versions,
        }),
      );
      assert.equal(res.statusCode, 200, res.body);
      const article = body(res).data ?? body(res);
      byLanguage[language] = article.totals.views;
      articleByLanguage[language] = article;
    }
    const assertEvidenceIdentity = (rows, family) => {
      assert.ok(rows.length > 0, `${family} identity fixture is populated`);
      assert.ok(rows.every((row) => typeof row.rowId === "number" || typeof row.rowId === "string"),
        `${family} HTTP evidence retains its persisted fact identity`);
      assert.equal(new Set(rows.map((row) => JSON.stringify([row.reportId, row.rowId]))).size, rows.length,
        `${family} distinct facts have distinct identities within the cut`);
    };
    assertEvidenceIdentity(articleByLanguage.all.series, "traffic");
    assertEvidenceIdentity(articleByLanguage.all.observations, "observation");
    assert.deepEqual(
      byLanguage,
      { all: 51, en: 46, es: 5 },
      "only path-inferred language follows the corrected publication",
    );
    assert.deepEqual(
      articleByLanguage.all.observations.map(({ id, language, value }) => ({ id, language, value })),
      [
        { id: "boundary-language-observation-en", language: "en", value: 30 },
        { id: "boundary-language-observation-es", language: "es", value: 40 },
        { id: "boundary-language-observation-unknown", language: "unassigned", value: 50 },
      ],
      "all-language article detail retains assigned and unknown native observations",
    );
    assert.deepEqual(
      articleByLanguage.en.observations.map(({ id, language, value }) => ({ id, language, value })),
      [{ id: "boundary-language-observation-en", language: "en", value: 30 }],
      "English article detail filters observations by native language",
    );
    assert.deepEqual(
      articleByLanguage.es.observations.map(({ id, language, value }) => ({ id, language, value })),
      [{ id: "boundary-language-observation-es", language: "es", value: 40 }],
      "Spanish article detail filters observations by native language",
    );
    assert.equal(articleByLanguage.all.page.totalRows, articleByLanguage.all.series.length + 3,
      "all-language article totals count assigned and unknown observations");
    assert.equal(articleByLanguage.en.page.totalRows, articleByLanguage.en.series.length + 1,
      "English article totals count only its observation");
    assert.equal(articleByLanguage.es.page.totalRows, articleByLanguage.es.series.length + 1,
      "Spanish article totals count only its observation");
    const summaryResponse = await other(
      event({ ...range, language: "all" }),
    );
    assert.equal(summaryResponse.statusCode, 200, summaryResponse.body);
    const summary = body(summaryResponse).data ?? body(summaryResponse);
    const summaryTraffic = summary.graph.nodes
      .find((node) => node.id === source).metrics
      .find((metric) => metric.label === "traffic");
    assert.ok(summaryTraffic,JSON.stringify(summary.graph.nodes));
    assert.equal(summaryTraffic.value, 62, "summary uses effective language without dropping path facts");
    assert.deepEqual(
      { en: summaryTraffic.breakdown.en.value, es: summaryTraffic.breakdown.es.value },
      { en: 57, es: 5 },
      "summary language totals resolve path facts without relabeling legacy rows",
    );

    const surfaceResponse = await other(
      event({ ...range, language: "all", panel: "surface", source, ...languageCut.versions }),
    );
    assert.equal(surfaceResponse.statusCode, 200, surfaceResponse.body);
    const surface = body(surfaceResponse).data ?? body(surfaceResponse);
    assert.equal(
      surface.series.reduce((total, row) => total + Number(row.views ?? 0), 0),
      62,
      "surface series uses the same effective language totals",
    );

    const reportResponse = await other(
      event({ ...range, language: "all", panel: "report", source, report: "traffic", ...languageCut.versions }),
    );
    assert.equal(reportResponse.statusCode, 200, reportResponse.body);
    const reportDetail = body(reportResponse).data ?? body(reportResponse);
    assert.equal(reportDetail.total, 62, "traffic evidence total uses effective language");
    assert.deepEqual(
      reportDetail.rows.filter((row) => row.path === "/b").map((row) => row.language),
      ["es", "en"],
      "report detail preserves native and legacy language while resolving path language",
    );
    const nullOwner = (await catalog({ action: "get", id: ids[1] }, reader)).publication;
    await catalog({
      action: "edit",
      operationId: "boundary-language-unknown",
      id: ids[1],
      expectedRevision: nullOwner.revision,
      changes: { language: null },
      provenance: { source: "owner", reference: "verified-language-unknown" },
    });
    languageCut = await cut();
    const nullLanguageResponse = await other(event({
      ...range,
      language: "all",
      panel: "article",
      source,
      publicationId: ids[1],
      ...languageCut.versions,
    }));
    assert.equal(nullLanguageResponse.statusCode, 200, nullLanguageResponse.body);
    const nullLanguageArticle = body(nullLanguageResponse).data ?? body(nullLanguageResponse);
    assert.equal(nullLanguageArticle.totals.views, 51);
    assert.deepEqual(
      nullLanguageArticle.series.filter((row) => row.path === "/b").map((row) => ({ basis: row.languageBasis, language: row.language, views: row.views })),
      [
        { basis: "path", language: "unassigned", views: 5 },
        { basis: "legacy", language: "en", views: 7 },
      ],
      "an explicit null correction makes path-inferred facts unknown while preserving legacy facts",
    );
    assert.equal(nullLanguageArticle.series.filter((row) => row.path === "/shared").every((row) => row.language === "en"), true,
      "native facts retain their source language after the owner becomes unknown");
    const nullSummaryResponse = await other(event({ ...range, language: "all" }));
    assert.equal(nullSummaryResponse.statusCode, 200, nullSummaryResponse.body);
    const nullSummary = body(nullSummaryResponse).data ?? body(nullSummaryResponse);
    const nullSummaryTraffic = nullSummary.graph.nodes.find((node) => node.id === source).metrics.find((metric) => metric.label === "traffic");
    assert.equal(nullSummaryTraffic.value, 62);
    assert.deepEqual({ en: nullSummaryTraffic.breakdown.en.value, unassigned: nullSummaryTraffic.breakdown.unassigned.value }, { en: 57, unassigned: 5 },
      "global history uses unassigned for an explicitly unknown owner language");
    const zeroResponse = await other(
      event({
        ...range,
        language: "all",
        panel: "article",
        source,
        publicationId: extraIds.zero,
        ...languageCut.versions,
      }),
    );
    assert.equal(zeroResponse.statusCode, 200, zeroResponse.body);
    const zeroArticle = body(zeroResponse).data ?? body(zeroResponse);
    assert.equal(zeroArticle.totals.views, 0, "a complete owned route can accredit a real zero");
    assert.equal(zeroArticle.coverage.status, "complete");

    const pendingResponse = await other(
      event({
        ...range,
        language: "all",
        panel: "article",
        source,
        publicationId: extraIds.pending,
        ...languageCut.versions,
      }),
    );
    assert.equal(pendingResponse.statusCode, 200, pendingResponse.body);
    const pendingArticle = body(pendingResponse).data ?? body(pendingResponse);
    assert.equal(pendingArticle.totals.views, null, "a host-complete report without an owned route is unknown, not zero");
    assert.equal(pendingArticle.coverage.status, "unknown");

    const clickResponse = await other(
      event({
        ...range,
        language: "all",
        panel: "article",
        source,
        publicationId: extraIds["click-only"],
        ...languageCut.versions,
      }),
    );
    assert.equal(clickResponse.statusCode, 200, clickResponse.body);
    const clickArticle = body(clickResponse).data ?? body(clickResponse);
    assert.equal(clickArticle.totals.views, null, "a route exception keeps views unknown even when the host report is complete");
    assert.equal(clickArticle.totals.inbound, 4);
    assert.equal(clickArticle.totals.clicks, 9);
    assert.equal(clickArticle.clickCoverage.status, "complete");
    assert.equal(clickArticle.coverage.clicks.status, "complete");
    assert.equal(clickArticle.series.some((row) => row.views === null && typeof row.clicks === "number"), true,
      "click-only evidence remains visible without fabricating a daily view row");
    assert.equal(clickArticle.clicks.some((row) => row.date === "2026-01-02"), true,
      "daily click evidence is returned independently");
    assert.equal(clickArticle.clicks.length, 200, "the first article page is bounded without truncating the click stream");
    assert.equal(clickArticle.page.totalRows, 207, "page totals include all inbound, click and observation evidence");
    assert.ok(clickArticle.page.nextCursor, "long click evidence exposes a continuation cursor");
    const clickNextResponse = await history(
      event({
        ...range,
        language: "all",
        panel: "article",
        source,
        publicationId: extraIds["click-only"],
        history: clickArticle.page.nextCursor,
        ...languageCut.versions,
      }),
    );
    assert.equal(clickNextResponse.statusCode, 200, clickNextResponse.body);
    const clickNext = body(clickNextResponse).data ?? body(clickNextResponse);
    assertEvidenceIdentity([...clickArticle.clicks, ...clickNext.clicks], "click");
    assertEvidenceIdentity(clickNext.inbound, "inbound");
    assert.equal(clickNext.clicks.length, 5, "the continuation returns the remaining clicks");
    assert.equal(clickNext.observations.length, 1, "the same cursor reaches the dated observation after daily facts");
    assert.equal(clickNext.inbound.length, 1, "the same cursor reaches independent inbound evidence");
    assert.deepEqual(
      clickNext.observations.map((observation) => ({ id: observation.id, value: observation.value, unit: observation.unit, periodStart: observation.periodStart })),
      [{ id: "boundary-click-only-observation", value: 17, unit: "views", periodStart: "2026-01-02" }],
      "dated publication observations remain separate from daily traffic",
    );
    assert.equal([...clickArticle.clicks, ...clickNext.clicks].some((row) => row.clicks === 9), true,
      "the independently measured click value remains visible across pages");
    assert.equal(new Set([...clickArticle.clicks, ...clickNext.clicks].map((row) => row.destinationId)).size, 205,
      "click destinations remain distinct across pages");
    const finalHistory = await measurements(
      {
        action: "get-publication-history",
        publicationId: ids[1],
        start: "2026-01-01",
        end: "2026-01-31",
        expectedDataRevision: languageCut.versions.dataRevision,
      },
      reader,
    );
    const languageTotals = finalHistory.rows.reduce((result, row) => {
      result[row.language] =
        (result[row.language] ?? 0) + Number(row.value ?? 0);
      return result;
    }, {});
    assert.deepEqual(
      languageTotals,
      { en: 46, unassigned: 5 },
      "CLI and HTTP resolve the same historical fact language",
    );
    const priorOrphan = await measurements({action:"get-report",scope:report.scope,sliceKey:report.sliceKey},reader);
    await measurements({action:"replace-report",operationId:"boundary-orphan-report",expectedConfigRevision:revision,expectedReportRevision:priorOrphan.report.revision,report:{...mixedReport,rows:[...mixedReport.rows,{date:"2026-01-01",path:"/orphan",language:"en",languageBasis:"native",views:215}]}});
    const orphan = await measurements({action:"get-publication-history",surfaceId:source,path:"/orphan",start:"2026-01-01",end:"2026-01-31"},reader);
    assert.equal(orphan.rows.reduce((n,row)=>n+(row.value??0),0),215,"route facts remain queryable without a publication owner");
    assert.equal(orphan.rows[0].publicationId,null);
    await measurements({action:"import",operationId:"boundary-reach-witness",expectedConfigRevision:revision,reports:[{expectedReportRevision:null,report:{scope:{surfaceId:source,provider:"collector",kind:"article-reach",definitionVersion:1,timeZone:"UTC",selector:{}},sliceKey:"current",start:"2026-01-01",end:"2026-01-02",observedAt:"2026-02-04T12:00:00Z",coverage:[{start:"2026-01-01",end:"2026-01-02",status:"complete"}],observations:[{id:"boundary-reach-observation",metric:"article-views",subjectKey:ids[0],publicationId:ids[0],value:8,unit:"views",observedAt:"2026-02-04T12:00:00Z",periodStart:"2026-01-01",periodEnd:"2026-01-02",provenance:{family:"articleReachFacts",period:"current"},coverage:"complete"}]}}]});
    const publicInput = await readConfirmedMeasurementSnapshot({dataApi:reader});
    assert.deepEqual(publicInput.articleReachFacts.donde.records,[{url:"https://dondeaprendoaws.com/historical-a",views:8}],"SQL public projection reads historical route witnesses in the same snapshot");

    // Arrival language is resolved from the destination article only for a
    // finite, confirmed path owner. Native and legacy labels remain facts of
    // the arrival report, and the referring surface is never treated as an
    // article identity.
    const arrivalPublications = {};
    for (const [language, path] of [["en", "/arrival-en"], ["es", "/arrival-es"]]) {
      await catalog({
        action: "add",
        operationId: `arrival-publication-${language}`,
        publication: {
          sourceId: arrivalSource,
          providerId: `arrival-${language}`,
          title: `Arrival ${language}`,
          language,
          publishedAt: "2026-01-01",
          url: `https://guilleojeda.com${path}`,
          channel: "web",
        },
      });
      arrivalPublications[language] = (await catalog({
        action: "get",
        sourceId: arrivalSource,
        providerId: `arrival-${language}`,
      }, reader)).publication.id;
    }
    await catalog({
      action: "add",
      operationId: "arrival-destination-publication",
      publication: {
        sourceId: source,
        providerId: "arrival-target",
        title: "Arrival target",
        language: "es",
        publishedAt: "2026-01-01",
        url: "https://dondeaprendoaws.com/arrival-target",
        channel: "web",
      },
    });
    const arrivalDestinationId = (await catalog({
      action: "get",
      sourceId: source,
      providerId: "arrival-target",
    }, reader)).publication.id;
    const arrivalDays = (start, count) => Array.from({ length: count }, (_, index) =>
      new Date(Date.parse(`${start}T00:00:00Z`) + index * 86_400_000).toISOString().slice(0, 10));
    const arrivalTrafficScope = {
      surfaceId: arrivalSource,
      provider: "ga4",
      kind: "traffic",
      definitionVersion: 1,
      timeZone: "UTC",
      selector: arrivalSelector,
    };
    const arrivalInboundScope = {
      surfaceId: source,
      provider: "ga4",
      kind: "inbound",
      definitionVersion: 1,
      timeZone: "UTC",
      selector,
    };
    const priorArrivalInbound = await measurements({ action: "get-report", scope: arrivalInboundScope,
      sliceKey: inboundReport.sliceKey }, reader);
    const firstYearDays = arrivalDays("2026-01-01", 365);
    const arrivalTrafficRows = firstYearDays.flatMap((date) => [
      { date, path: "/arrival-en", language: "en", languageBasis: "native", views: 1 },
      { date, path: "/arrival-es", language: "es", languageBasis: "native", views: 1 },
    ]);
    await measurements({
      action: "import",
      operationId: "arrival-language-facts",
      expectedConfigRevision: revision,
      reports: [
        {
          expectedReportRevision: null,
          report: {
            scope: arrivalTrafficScope,
            sliceKey: "arrival-language-traffic",
            start: "2026-01-01",
            end: "2027-01-01",
            observedAt: "2027-01-02T00:00:00Z",
            coverage: [{ start: "2026-01-01", end: "2027-01-01", status: "complete" }],
            qualifications: { instrumentation: [{ start: "2026-01-01", end: "2027-01-01", section: "/", exhaustive: true }] },
            rows: arrivalTrafficRows,
          },
        },
        {
          expectedReportRevision: priorArrivalInbound.report.revision,
          report: {
            scope: arrivalInboundScope,
            sliceKey: inboundReport.sliceKey,
            start: "2026-01-01",
            end: "2027-01-03",
            observedAt: "2027-01-02T00:00:00Z",
            coverage: [{ start: "2026-01-01", end: "2027-01-03", status: "complete" }],
            qualifications: { instrumentation: [{ start: "2026-01-01", end: "2027-01-03", section: "/", exhaustive: true }] },
            rows: [
              ...priorArrivalInbound.rows,
              { date: "2026-01-01", path: "/arrival-target", language: "es", languageBasis: "path", languageBasisExplicit: true, sourceId: arrivalSource, medium: "referral", campaign: "arrival-path", sessions: 5 },
              { date: "2026-01-01", path: "/arrival-target", language: "en", languageBasis: "native", languageBasisExplicit: true, sourceId: arrivalSource, medium: "referral", campaign: "arrival-native", sessions: 2 },
              { date: "2026-01-01", path: "/arrival-target", language: "es", languageBasis: "legacy", languageBasisExplicit: true, sourceId: arrivalSource, medium: "referral", campaign: "arrival-legacy", sessions: 2 },
              { date: "2027-01-01", path: "/arrival-target", language: "es", languageBasis: "path", languageBasisExplicit: true, sourceId: arrivalSource, medium: "referral", campaign: "arrival-endpoint", sessions: 1 },
              { date: "2027-01-02", path: "/arrival-unowned", language: "es", languageBasis: "path", languageBasisExplicit: true, sourceId: arrivalSource, medium: "referral", campaign: "arrival-unowned", sessions: 3 },
            ],
          },
        },
      ],
      publicationPaths: [
        { surfaceId: arrivalSource, path: "/arrival-en", publicationId: arrivalPublications.en, validStart: "2026-01-01", validEnd: "2027-01-01" },
        { surfaceId: arrivalSource, path: "/arrival-es", publicationId: arrivalPublications.es, validStart: "2026-01-01", validEnd: "2027-01-01" },
        { surfaceId: source, path: "/arrival-target", publicationId: arrivalDestinationId, validStart: "2026-01-01", validEnd: "2027-01-01" },
      ],
    });
    const rawArrivalReport = await measurements({
      action: "get-report",
      scope: arrivalInboundScope,
      sliceKey: inboundReport.sliceKey,
    }, reader);
    const rawArrivalRows = rawArrivalReport.rows.filter(({ date }) => date === "2026-01-01");
    assert.equal(rawArrivalRows.reduce((total, row) => total + Number(row.sessions ?? 0), 0), 9,
      "the CLI report preserves the nine raw arrival sessions");
    assert.deepEqual(Object.fromEntries(rawArrivalRows.map(({ language, languageBasis, sessions }) =>
      [languageBasis, { language, sessions }])), {
      native: { language: "en", sessions: 2 },
      legacy: { language: "es", sessions: 2 },
      path: { language: "es", sessions: 5 },
    });
    const arrivalRange = { start: "2026-01-01", end: "2026-01-30", language: "all" };
    const arrivalForecast = createAudienceForecastHandler({
      dataApi: reader,
      now: () => new Date("2027-02-05T12:00:00Z"),
    });
    const readHistoryCut = async (range = arrivalRange) => {
      const response = await history(event(range));
      assert.equal(response.statusCode, 200, response.body);
      return body(response);
    };
    const historyArrival = (cut, range = arrivalRange) => {
      const edge = cut.graph.edges.find(({ source: edgeSource, destination }) =>
        edgeSource === arrivalSource && destination === source);
      assert.ok(edge, `history arrival edge exists for ${range.start}`);
      const observation = edge.observations.find(({ unit }) => unit === "sessions");
      return { ...edge, ...observation,
        breakdown: Object.fromEntries((observation.breakdown ?? []).map(({ language, ...measurement }) => [language, measurement])) };
    };
    const readForecastArrival = async (horizon, language, activityLanguage, expected = undefined) => {
      const query = { horizon: String(horizon), language, metric: "reach", sort: "total", surface: arrivalSource };
      const summaryResponse = await arrivalForecast(event(query, true));
      assert.equal(summaryResponse.statusCode, 200, summaryResponse.body);
      const summary = body(summaryResponse);
      const detailResponse = await arrivalForecast(event({
        ...query,
        activityId: `article:${arrivalSource}:${activityLanguage}`,
        ...(expected ?? summary.versions),
      }, true));
      assert.equal(detailResponse.statusCode, 200, detailResponse.body);
      const activity = body(detailResponse).activities.find(({ id }) => id === `article:${arrivalSource}:${activityLanguage}`);
      assert.ok(activity, `forecast includes ${activityLanguage} for ${language}`);
      const evidence = activity.baseline?.evidence?.arrivals ?? [];
      const arrival = evidence.find(({ destination }) => destination === source);
      assert.ok(arrival, `forecast arrival evidence exists for ${horizon}/${language}/${activityLanguage}`);
      assert.equal(arrival.unit, "sessions");
      assert.equal(arrival.status, "complete");
      return { summary, detail: body(detailResponse), arrival };
    };
    const beforeHistory = await readHistoryCut();
    const beforeEdge = historyArrival(beforeHistory);
    assert.equal(beforeEdge.value, 9);
    assert.deepEqual({ en: beforeEdge.breakdown.en.value, es: beforeEdge.breakdown.es.value }, { en: 2, es: 7 },
      "History keeps native English and path plus legacy Spanish before correction");
    const beforeForecast = {};
    for (const horizon of [30, 365]) {
      beforeForecast[horizon] = {};
      for (const [language, activityLanguage] of [["en", "en"], ["es", "es"], ["all", "en"], ["all", "es"]]) {
        beforeForecast[horizon][`${language}-${activityLanguage}`] =
          await readForecastArrival(horizon, language, activityLanguage);
      }
      assert.deepEqual({
        en: beforeForecast[horizon]["en-en"].arrival.value,
        es: beforeForecast[horizon]["es-es"].arrival.value,
        allEn: beforeForecast[horizon]["all-en"].arrival.value,
        allEs: beforeForecast[horizon]["all-es"].arrival.value,
      }, { en: 2, es: 7, allEn: 2, allEs: 7 },
      `Forecast preserves native and legacy language for the ${horizon}-day cut`);
      assert.equal(beforeForecast[horizon]["en-en"].arrival.value + beforeForecast[horizon]["es-es"].arrival.value, 9);
    }
    const destinationBefore = (await catalog({ action: "get", id: arrivalDestinationId }, reader)).publication;
    await catalog({
      action: "edit",
      operationId: "arrival-language-edit",
      id: arrivalDestinationId,
      expectedRevision: destinationBefore.revision,
      changes: { language: "en" },
      provenance: { source: "owner", reference: "arrival-language-correction" },
    });
    const staleHistory = await history(event({ ...arrivalRange, panel: "surface", source, ...beforeHistory.versions }));
    assert.equal(staleHistory.statusCode, 409, staleHistory.body);
    const staleForecast = await arrivalForecast(event({
      horizon: "30", language: "en", metric: "reach", sort: "total", surface: arrivalSource,
      activityId: `article:${arrivalSource}:en`, ...beforeForecast[30]["en-en"].summary.versions,
    }, true));
    assert.equal(staleForecast.statusCode, 409, staleForecast.body);
    const afterHistory = await readHistoryCut();
    const afterEdge = historyArrival(afterHistory);
    assert.equal(afterEdge.value, 9);
    assert.deepEqual({ en: afterEdge.breakdown.en.value, es: afterEdge.breakdown.es.value }, { en: 7, es: 2 },
      "History relabels only path-derived sessions after the destination correction");
    for (const horizon of [30, 365]) {
      const after = {};
      for (const [language, activityLanguage] of [["en", "en"], ["es", "es"], ["all", "en"], ["all", "es"]]) {
        after[`${language}-${activityLanguage}`] =
          await readForecastArrival(horizon, language, activityLanguage);
      }
      assert.deepEqual({
        en: after["en-en"].arrival.value,
        es: after["es-es"].arrival.value,
        allEn: after["all-en"].arrival.value,
        allEs: after["all-es"].arrival.value,
      }, { en: 7, es: 2, allEn: 7, allEs: 2 },
      `Forecast relabels only path-derived sessions for the ${horizon}-day cut`);
      assert.equal(after["en-en"].arrival.value + after["es-es"].arrival.value, 9);
    }
    const endpoint = await readHistoryCut({ start: "2027-01-01", end: "2027-01-01", language: "all" });
    const endpointEdge = historyArrival(endpoint, { start: "2027-01-01", end: "2027-01-01" });
    assert.equal(endpointEdge.value, 1);
    assert.deepEqual({ value: endpointEdge.breakdown.es.value, status: endpointEdge.breakdown.es.status }, { value: 1, status: "complete" },
      "the exclusive path end keeps the endpoint arrival on its stored language");
    const unowned = await readHistoryCut({ start: "2027-01-02", end: "2027-01-02", language: "all" });
    const unownedEdge = historyArrival(unowned, { start: "2027-01-02", end: "2027-01-02" });
    assert.equal(unownedEdge.value, 3);
    assert.deepEqual({ value: unownedEdge.breakdown.es.value, status: unownedEdge.breakdown.es.status }, { value: 3, status: "complete" },
      "a path without an owner keeps its stored language instead of inheriting a listing");


  },
);
