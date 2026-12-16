import assert from "node:assert/strict";
import test from "node:test";
import forecast from "../infra/audience-forecast.cjs";
import { createAudienceForecastHandler } from "../infra/audience-sql-forecast.mjs";
import { readArticleViewObservations } from "../infra/audience-sql-forecast-observations.mjs";

test("arrival admission preserves acquisition bounds separately from selector comparison", async () => {
  const { readForecastArrivals } = await import("../infra/audience-sql-forecast-arrivals.mjs");
  const activity = { id: "article:personal-site:en", type: "article", surface: "personal-site", language: "en" };
  const selected = { propertyId: "424203315", hostname: "guilleojeda.com", timeZone: "UTC" };
  for (const [horizon, end] of [[30, "2026-01-31"], [365, "2027-01-01"]]) {
    for (const dates of [{ recordedSince: "2026-01-02" }, { historyRecordedSince: "2026-01-02" },
      { recordedSince: "2026-02-01", backfillSince: "2026-01-02" }]) {
      let reads = 0;
      const result = await readForecastArrivals({ read: async () => { reads += 1; return []; }, table: (name) => `audience_catalog.${name}`,
        activities: [activity], configuration: { ga4Selections: { "personal-site": { ...selected, ...dates } } }, horizon,
        windows: [{ source: "personal-site", language: "en", start: "2026-01-01", end }] });
      assert.equal(reads, 0, "semantic matching must not admit a source window before its acquisition bound");
      assert.equal(result.get(activity.id).size, 0);
    }
    let reads = 0;
    await readForecastArrivals({ read: async () => { reads += 1; return []; }, table: (name) => `audience_catalog.${name}`,
      activities: [activity], configuration: { ga4Selections: { "personal-site": { ...selected, recordedSince: "2026-02-01", backfillSince: "2025-12-01" } } },
      horizon, windows: [{ source: "personal-site", language: "en", start: "2026-01-01", end }] });
    assert.equal(reads, 1, "an explicit earlier backfill retains its established precedence");
  }
});

test("arrival quantity status does not turn an unproven partial zero into a measured zero", async () => {
  const { readForecastArrivals } = await import("../infra/audience-sql-forecast-arrivals.mjs");
  const activity = { id: "article:personal-site:en", type: "article", surface: "personal-site", language: "en" };
  const configuration = { ga4Selections: { "personal-site": {
    propertyId: "424203315", hostname: "guilleojeda.com", timeZone: "UTC", recordedSince: "2026-01-01"
  } } };
  const window = { source: "personal-site", language: "en", start: "2026-01-01", end: "2026-01-31" };
  const run = (row) => readForecastArrivals({ read: async () => [row], table: (name) => `audience_catalog.${name}`,
    activities: [activity], configuration, horizon: 30, windows: [window] });
  const partialAbsentZero = (value, status, selectedCount, completeDays, partialDays, unknownDays) => [
    activity.id, "caylent", "personal-site", "en", value, status, 30, completeDays, partialDays, unknownDays, 0,
    null, "2026-01-01", "2026-01-31", selectedCount
  ];
  const partial = (await run(partialAbsentZero(0, "partial", 0, 0, 0, 30))).get(activity.id).get("caylent");
  assert.deepEqual({ value: partial.value, status: partial.status, quantityStatus: partial.quantityStatus, coverage: partial.coverage },
    { value: null, status: "unknown", quantityStatus: "unknown", coverage: "partial" });
  const explicitCompleteZero = (await run(partialAbsentZero(0, "complete", 1, 30, 0, 0))).get(activity.id).get("caylent");
  assert.deepEqual({ value: explicitCompleteZero.value, status: explicitCompleteZero.status, quantityStatus: explicitCompleteZero.quantityStatus },
    { value: 0, status: "complete", quantityStatus: "complete" });
});

test("arrival quantity reasons stay separate from the attribution limitation", async () => {
  const { readForecastArrivals } = await import("../infra/audience-sql-forecast-arrivals.mjs");
  const activity = { id: "article:personal-site:en", type: "article", surface: "personal-site", language: "en" };
  const configuration = { ga4Selections: { "personal-site": {
    propertyId: "424203315", hostname: "guilleojeda.com", timeZone: "UTC", recordedSince: "2026-01-01"
  } } };
  const result = await readForecastArrivals({
    read: async () => [[activity.id, "caylent", "personal-site", "en", 7, "complete", 30, 30, 0, 0, 1,
      "2026-02-01T00:00:00Z", "2026-01-01", "2026-01-31", 2, 0, false]],
    table: (name) => `audience_catalog.${name}`,
    activities: [activity], configuration, horizon: 30,
    windows: [{ source: "personal-site", language: "en", start: "2026-01-01", end: "2026-01-31" }]
  });
  const arrival = result.get(activity.id).get("caylent");
  assert.equal(arrival.value, 7);
  assert.equal(arrival.status, "partial");
  assert.equal(arrival.quantityStatus, "partial");
  assert.equal(arrival.coverage, "complete");
  assert.deepEqual(arrival.reasons, ["null-quantity"],
    "the shared quantity decision retains the null witness");
  assert.equal(arrival.reason, "arrival-lacks-article-attribution",
    "the legacy reason remains the separate attribution limitation");
});

test("attendance means stay complete for valid generic deliveries while explicit totals stay partial", async () => {
  const { readAttendanceBaselines } = await import("../infra/audience-sql-forecast-observations.mjs");
  const rows = [
    ["attendance-a", "delivery-a", 1, "en", "snapshot", 60, "attendees", null, null, null, "2027-01-02T12:00:00.000Z", "{}", "complete", false, null, null, null, null],
  ];
  const records = {
    curated: { deliveries: [
      { id: "delivery-a", talkId: "talk-1", status: "delivered", language: "en", delivery: { mode: "in-person" } },
      { id: "delivery-b", talkId: "talk-1", status: "delivered", language: "en", delivery: { mode: "in-person" } },
    ] }
  };
  const read = async () => rows;
  const generic = (await readAttendanceBaselines({ read, table: (name) => `audience_catalog.${name}`,
    activities: [{ id: "talk:generic", type: "talk", talkId: "talk-1", language: "en", mode: "in-person" }],
    configuration: records, horizon: 30 })).get("talk:generic");
  assert.deepEqual({ value: generic.value, status: generic.status, quantityStatus: generic.evidence.quantityStatus, coverage: generic.evidence.coverage },
    { value: 60, status: "complete", quantityStatus: "complete", coverage: "complete" });
  const explicit = (await readAttendanceBaselines({ read, table: (name) => `audience_catalog.${name}`,
    activities: [{ id: "talk:explicit", type: "talk", talkId: "talk-1", language: "en", mode: "in-person", deliveryIds: ["delivery-a", "delivery-b"] }],
    configuration: records, horizon: 30 })).get("talk:explicit");
  assert.deepEqual({ value: explicit.value, status: explicit.status, quantityStatus: explicit.evidence.quantityStatus, coverage: explicit.evidence.coverage },
    { value: 60, status: "partial", quantityStatus: "partial", coverage: "partial" });

  const zeroRows = [[
    "attendance-zero", "delivery-a", 1, "en", "snapshot", 0, "attendees", null, null, null,
    "2027-01-02T12:00:00.000Z", "{}", "complete", false, null, null, null, null
  ]];
  const zeroRead = async () => zeroRows;
  const genericZeroActivity = { id: "talk:generic-zero", type: "talk", surface: "talks", talkId: "talk-1", language: "en", mode: "in-person" };
  const fixedZeroActivity = { ...genericZeroActivity, id: "talk:fixed-zero", deliveryIds: ["delivery-a", "delivery-b"] };
  const zeroBaselines = await readAttendanceBaselines({ read: zeroRead, table: (name) => `audience_catalog.${name}`,
    activities: [genericZeroActivity, fixedZeroActivity], configuration: records, horizon: 30 });
  const genericZero = zeroBaselines.get(genericZeroActivity.id);
  assert.deepEqual({ value: genericZero.value, status: genericZero.status, basis: genericZero.basis,
    quantityStatus: genericZero.evidence.quantityStatus },
    { value: 0, status: "complete", basis: "observed", quantityStatus: "complete" });
  const fixedZero = zeroBaselines.get(fixedZeroActivity.id);
  assert.deepEqual({ value: fixedZero.value, status: fixedZero.status, basis: fixedZero.basis,
    quantityStatus: fixedZero.evidence.quantityStatus, coverage: fixedZero.evidence.coverage },
    { value: null, status: "partial", basis: "observed", quantityStatus: "unknown", coverage: "partial" });
  const calculated = forecast.calculateForecast({ query: { horizon: 30, language: "en", metric: "reach", sort: "total" },
    activities: [genericZeroActivity, fixedZeroActivity], baselines: zeroBaselines });
  const genericResult = calculated.activities.find(({ id }) => id === genericZeroActivity.id).forecast.result;
  const fixedResult = calculated.activities.find(({ id }) => id === fixedZeroActivity.id).forecast.result;
  assert.deepEqual({ value: genericResult.value, status: genericResult.status, basis: genericResult.basis },
    { value: 0, status: "complete", basis: "observed" });
  assert.deepEqual({ value: fixedResult.value, status: fixedResult.status, quantityStatus: fixedResult.quantityStatus, basis: fixedResult.basis },
    { value: null, status: "unknown", quantityStatus: "unknown", basis: "observed" });
});

test("article observations use one bounded JSON context and retain paged identities", async () => {
  const publications = Array.from({ length: 705 }, (_, index) => ({
    id: `observation-publication-${index}`,
    source: index % 2 ? "donde-aprendo-aws" : "personal-site",
    language: "en",
    publishedAt: "2026-01-01",
    url: `https://guilleojeda.com/observation/${index}`,
    timeZone: index % 2 ? "America/Argentina/Cordoba" : "UTC",
    selector: index === 69 ? {} : {
      propertyId: "424203315",
      hostname: index % 2 ? "dondeaprendoaws.com" : "guilleojeda.com",
    },
  }));
  const rows = publications.slice(0, 70).map((publication, index) => {
    const language = index === 3 ? "es" : "en";
    const coverage = index === 4 ? "partial" : "complete";
    const correctionSet = index === 0;
    return [
      `observation-${index}`, publication.id, language, "period", index === 2 ? null : index === 1 ? 0 : 99,
      "article-views", "2026-01-01", "2026-01-31", "2026-02-02T12:00:00.000Z", JSON.stringify({ source: "fixture" }),
      coverage, correctionSet, correctionSet ? 7 : null, correctionSet ? JSON.stringify({ source: "fixture-correction" }) : null,
      correctionSet ? "owner" : null, correctionSet ? "2026-02-03T12:00:00.000Z" : null,
    ];
  });
  const calls = [];
  const read = async (sql, parameters) => {
    calls.push({ sql, parameters });
    const offset = Number(sql.match(/OFFSET (\d+)/u)?.[1] ?? 0);
    return rows.slice(offset, offset + 32);
  };
  const result = await readArticleViewObservations({
    read, table: (name) => `audience_catalog.${name}`, publications, horizon: 30,
    now: new Date("2027-01-05T12:00:00.000Z"),
  });

  assert.equal(result.size, publications.length, "every selected publication keeps an identity result");
  assert.equal(calls.length, 3, "70 rows use three 32-row pages in one context");
  assert.ok(calls.every(({ sql }) => Buffer.byteLength(sql, "utf8") < 65_536),
    "the JSON rowset keeps SQL below the ExecuteStatement byte limit");
  assert.ok(calls.every(({ sql }) => /jsonb_to_recordset/u.test(sql)), "the reader uses PostgreSQL JSON rowset expansion");
  assert.ok(calls.every(({ sql }) => !/\bVALUES\b/u.test(sql)), "the reader does not expand one SQL VALUES expression per publication");
  assert.ok(calls.every(({ parameters }) => parameters.length === 1 && parameters[0].name === "publication_context"),
    "each page binds one bounded publication context instead of per-column parameters");
  const context = JSON.parse(calls[0].parameters[0].value.stringValue);
  assert.equal(context.length, publications.length, "the complete selected population travels in one context");
  assert.deepEqual(context[0], {
    publication_id: publications[0].id, source_id: "personal-site", time_zone: "UTC",
    selector_json: { hostname: "guilleojeda.com", propertyId: "424203315" },
  });
  assert.equal(context.at(-1).publication_id, publications.at(-1).id);
  assert.equal(context[69].selector_json, null, "an invalid selector remains unmatched rather than widening the population");

  const corrected = result.get(publications[0].id).sample;
  assert.deepEqual({ value: corrected.value, observationId: corrected.observationId, correction: corrected.correction?.value },
    { value: 7, observationId: "observation-0", correction: 7 });
  assert.equal(result.get(publications[1].id).sample.value, 0, "a measured zero remains a sample");
  assert.equal(result.get(publications[2].id).exclusions[0].reason, "value-null", "null values remain exclusions");
  assert.equal(result.get(publications[3].id).exclusions[0].reason, "language-mismatch", "native language matching is unchanged");
  assert.equal(result.get(publications[4].id).exclusions[0].reason, "observation-partial", "coverage exclusions remain visible");
});

test("article observation contexts reject an oversized row and partition bounded rows before reading", async () => {
  const table = (name) => `audience_catalog.${name}`;
  const makePublication = (id, source) => ({ id, source, language: "en", publishedAt: "2025-01-01",
    url: `https://example.test/${id.slice(0, 8)}`, timeZone: "UTC" });
  let calls = 0;
  await assert.rejects(
    readArticleViewObservations({
      read: async () => { calls += 1; return []; }, table,
      publications: [makePublication("p".repeat(512 * 1024), "source")], horizon: 365,
      now: new Date("2026-01-01T00:00:00.000Z")
    }),
    (error) => error?.code === "invalid_publications"
  );
  assert.equal(calls, 0, "an oversized serialized row is rejected before read");

  const parameters = [];
  await readArticleViewObservations({
    read: async (_sql, bound) => {
      const context = bound.find(({ name }) => name === "publication_context")?.value?.stringValue;
      assert.equal(typeof context, "string");
      parameters.push({ bytes: Buffer.byteLength(context, "utf8"), rows: JSON.parse(context).length });
      return [];
    }, table,
    publications: [makePublication("publication-a", "a".repeat(300_000)), makePublication("publication-b", "b".repeat(300_000))],
    horizon: 365, now: new Date("2026-01-01T00:00:00.000Z")
  });
  assert.deepEqual(parameters.map(({ rows }) => rows), [1, 1], "large bounded rows partition before Data API reads");
  assert.ok(parameters.every(({ bytes }) => bytes <= 512 * 1024), "each context stays within the byte bound");
});

function typed(value) {
  if (value === null || value === undefined) return { isNull: true };
  if (typeof value === "boolean") return { booleanValue: value };
  if (Number.isInteger(value)) return { longValue: value };
  if (typeof value === "number") return { doubleValue: value };
  return { stringValue: String(value) };
}

function scalar(value) { return value?.stringValue ?? value?.longValue ?? value?.doubleValue ?? value?.booleanValue ?? null; }

function request(query) {
  return { version: "2.0", rawPath: "/api/audience/forecast", rawQueryString: new URLSearchParams(query).toString(),
    queryStringParameters: query, requestContext: { http: { method: "GET" } } };
}

function largeForecastReader({ variants = false, unknownDate = false } = {}) {
  const ids = Array.from({ length: 205 }, (_, index) => `large-publication-${index}`);
  const activityIds = ["article:personal-site:en", ...(variants ? ["newsletter:personal-site:en"] : [])];
  let groupedCalls = 0;
  let arrivalCalls = 0;
  const reader = async (operation, input) => {
    if (operation === "BeginTransaction") return { transactionId: "large-forecast" };
    if (operation === "CommitTransaction" || operation === "RollbackTransaction") return {};
    const sql = input?.sql ?? "";
    if (sql.startsWith("SET ")) return { records: [] };
    if (sql.includes('"catalog_state"')) return { records: [[typed("c".repeat(40)), typed(11)]] };
    if (sql.includes('"source_config"')) return { records: [[typed("personal-site"), typed("en"), typed(JSON.stringify({
      propertyId: "424203315", hostname: "guilleojeda.com", timeZone: "America/Argentina/Cordoba", recordedSince: "2024-01-01"
    }))]] };
    if (sql.includes('"config_reference"')) return { records: [
      ...activityIds.map((activityId) => [typed("activities"), typed(JSON.stringify({ id: activityId, type: activityId.startsWith("newsletter:") ? "newsletter" : "article",
        surface: "personal-site", language: "en", title: "Large fixture" }))]),
      ...activityIds.map((activityId) => [typed("effort"), typed(JSON.stringify({ id: `large-effort-${activityId}`, activityId, minutes: 60 }))])
    ] };
    if (sql.includes("SELECT id, source_id") && sql.includes('"publication"')) {
      return { records: ids.map((id, index) => [typed(id), typed("personal-site"), typed("en"), typed(unknownDate && index === 0 ? null : "2025-01-01"),
        typed(`https://guilleojeda.com/large/${index}`), typed("present"), typed("include"), typed("web")]) };
    }
    if (sql.includes("o.metric = 'content-performance'")) return { records: [] };
    if (sql.includes("daily_arrival")) { arrivalCalls += 1; return { records: [] }; }
    if (sql.includes("WITH selectors")) {
      groupedCalls += 1;
      const selected = new Set((input.parameters ?? []).filter(({ name }) => /^w_\d+_publicationId$/u.test(name))
        .map(({ value }) => scalar(value)));
      return { records: ids.filter((id) => selected.has(id)).map((id) => [
        typed("traffic"), typed(activityIds[0]), typed(id), { isNull: true }, typed(Number(id.split("-").at(-1)) + 1), typed(30), typed(30), typed(0), typed(0), typed(0), typed(30),
        typed("2027-01-01T00:00:00.000Z"), typed(30), typed(1), typed(1), typed(false), typed(true), typed(JSON.stringify([[{ start: "2025-01-01", end: "2027-01-01", section: "/", reference: "large", exhaustive: true }]])), typed("legacy"), typed("[]"), typed(30), typed(1), typed(0), typed(null), typed("[]"), typed("[]"), typed(0), typed(false)
      ]) };
    }
    throw new Error(`unexpected SQL in large fixture: ${sql.slice(0, 100)}`);
  };
  reader.groupedCalls = () => groupedCalls;
  reader.arrivalCalls = () => arrivalCalls;
  return reader;
}

test("selected forecast evidence paginates complete samples and exclusions beyond the response page", async () => {
  const { paginateEvidence } = await import("../infra/audience-sql-forecast-cohorts.mjs");
  const samples = Array.from({ length: 205 }, (_, index) => ({ publicationId: `sample-${index}` }));
  const exclusions = Array.from({ length: 240 }, (_, index) => ({ publicationId: `excluded-${index}` }));

  const first = paginateEvidence(samples, exclusions, 1, 100);
  assert.equal(first.samples.length, 100);
  assert.equal(first.exclusions.length, 100);
  assert.equal(first.samplesPage.total, 205);
  assert.equal(first.exclusionsPage.total, 240);
  assert.equal(first.samplesPage.nextPage, 2);
  assert.equal(first.exclusionsPage.nextPage, 2);

  const second = paginateEvidence(samples, exclusions, 2, 100);
  assert.deepEqual(second.samples.map(({ publicationId }) => publicationId),
    Array.from({ length: 100 }, (_, index) => `sample-${index + 100}`));
  assert.deepEqual(second.exclusions.map(({ publicationId }) => publicationId),
    Array.from({ length: 100 }, (_, index) => `excluded-${index + 100}`));
  assert.equal(second.samplesPage.nextPage, 3);
  assert.equal(second.exclusionsPage.nextPage, 3);

  const last = paginateEvidence(samples, exclusions, 3, 100);
  assert.equal(last.samples.length, 5);
  assert.equal(last.exclusions.length, 40);
  assert.equal(last.samplesPage.nextPage, null);
  assert.equal(last.exclusionsPage.nextPage, null);
});

test("evidence pages split oversized lists by bytes without skipping items", async () => {
  const { paginateEvidence } = await import("../infra/audience-sql-forecast-cohorts.mjs");
  const exclusions = Array.from({ length: 105 }, (_, index) => ({ publicationId: `large-${index}`, reason: "observation-partial",
    provenance: "x".repeat(900) }));
  const pages = [];
  let firstLength;
  for (let page = 1; ; page += 1) {
    const current = paginateEvidence([], exclusions, page, 100);
    if (page === 1) firstLength = current.exclusions.length;
    pages.push(...current.exclusions);
    if (current.exclusionsPage.nextPage === null) break;
  }
  assert.ok(firstLength < 100, "the byte envelope, rather than count alone, bounds the first page");
  assert.equal(pages.length, exclusions.length);
  assert.deepEqual(pages.map(({ publicationId }) => publicationId), exclusions.map(({ publicationId }) => publicationId));
});

test("an evidence item beyond the soft page budget occupies one page and does not skip the next page", async () => {
  const { paginateEvidence } = await import("../infra/audience-sql-forecast-cohorts.mjs");
  const samples = [{ publicationId: "oversize", provenance: "x".repeat(49 * 1024) }, { publicationId: "following" }];
  const first = paginateEvidence(samples, [], 1, 100);
  assert.deepEqual(first.samples.map(({ publicationId }) => publicationId), ["oversize"]);
  assert.equal(first.samplesPage.total, 2);
  assert.equal(first.samplesPage.nextPage, 2);
  const second = paginateEvidence(samples, [], 2, 100);
  assert.deepEqual(second.samples.map(({ publicationId }) => publicationId), ["following"]);
  assert.equal(second.samplesPage.nextPage, null);
});

test("an item that misses the first-page budget by the JSON delimiters still makes progress", async () => {
  const { paginateEvidence } = await import("../infra/audience-sql-forecast-cohorts.mjs");
  const base = { publicationId: "edge", provenance: "" };
  const targetBytes = 48 * 1024 - 1;
  base.provenance = "x".repeat(targetBytes - Buffer.byteLength(JSON.stringify(base), "utf8"));
  assert.equal(Buffer.byteLength(JSON.stringify(base), "utf8"), targetBytes);
  const samples = [base, { publicationId: "after-edge" }];
  const first = paginateEvidence(samples, [], 1, 100);
  assert.deepEqual(first.samples.map(({ publicationId }) => publicationId), ["edge"]);
  assert.equal(first.samplesPage.nextPage, 2);
  const second = paginateEvidence(samples, [], 2, 100);
  assert.deepEqual(second.samples.map(({ publicationId }) => publicationId), ["after-edge"]);
  assert.equal(second.samplesPage.nextPage, null);
});

test("unknown publication date has one structural exclusion and a reconciled paginated total", async () => {
  const key = Buffer.from("large-forecast-cursor-key-012345678901234567");
  const base = { horizon: "30", language: "en", metric: "reach", sort: "total", surface: "personal-site" };
  const makeHandler = () => createAudienceForecastHandler({ dataApi: largeForecastReader({ unknownDate: true }), cursorKey: key,
    now: () => new Date("2027-01-01T12:00:00.000Z") });
  const summary = await makeHandler()(request(base));
  assert.equal(summary.statusCode, 200, summary.body);
  const cursor = JSON.parse(summary.body).forecastEvidenceCursor;
  const first = await makeHandler()(request({ ...base, activityId: "article:personal-site:en", evidenceCursor: cursor, evidenceLimit: "100" }));
  assert.equal(first.statusCode, 200, first.body);
  const firstEvidence = JSON.parse(first.body).activities[0].baseline.evidence;
  const all = [...firstEvidence.exclusions];
  let nextCursor = firstEvidence.evidencePage.nextCursor;
  while (nextCursor) {
    const response = await makeHandler()(request({ ...base, activityId: "article:personal-site:en", evidenceCursor: nextCursor }));
    assert.equal(response.statusCode, 200, response.body);
    const evidence = JSON.parse(response.body).activities[0].baseline.evidence;
    all.push(...evidence.exclusions);
    nextCursor = evidence.evidencePage.nextCursor;
  }
  assert.equal(all.length, 1);
  assert.equal(firstEvidence.exclusionTotal, 1);
  assert.equal(all[0].publicationId, "large-publication-0");
  assert.equal(all[0].reason, "publication-date-invalid");
  assert.equal(Object.hasOwn(all[0], "observationId"), false);
});

test("the HTTP candidate reader paginates a complete 205-row selected universe across two handler instances", async () => {
  const key = Buffer.from("large-forecast-cursor-key-012345678901234567");
  const base = { horizon: "30", language: "en", metric: "reach", sort: "total", surface: "personal-site" };
  let clock = new Date("2027-01-01T12:00:00.000Z");
  const summaryReader = largeForecastReader();
  const summaryHandler = await createAudienceForecastHandler({ dataApi: summaryReader, cursorKey: key, now: () => clock });
  const summary = await summaryHandler(request(base));
  assert.equal(summary.statusCode, 200, summary.body);
  const summaryBody = JSON.parse(summary.body);
  assert.match(summaryBody.forecastEvidenceCursor, /\./u);
  assert.equal(summaryReader.arrivalCalls(), 0, "comparison summaries do not execute unused arrival evidence queries");
  const detailReader = largeForecastReader();
  const detailHandler = await createAudienceForecastHandler({ dataApi: detailReader, cursorKey: key, now: () => clock });
  const detail = await detailHandler(request({ ...base, activityId: "article:personal-site:en", ...summaryBody.versions }));
  assert.equal(detail.statusCode, 200, detail.body);
  assert.ok(detailReader.arrivalCalls() > 0, "selected detail retains the arrival evidence query");
  const first = await createAudienceForecastHandler({ dataApi: largeForecastReader(), cursorKey: key, now: () => {
    clock = new Date("2027-01-02T12:00:00.000Z");
    return clock;
  } })(request({ ...base, activityId: "article:personal-site:en", evidenceCursor: summaryBody.forecastEvidenceCursor, evidenceLimit: "100" }));
  assert.equal(first.statusCode, 200, first.body);
  const firstBody = JSON.parse(first.body);
  assert.equal(firstBody.cutAt, summaryBody.cutAt, "the first detail keeps the compact response cut across a clock boundary");
  assert.equal(firstBody.activities.length, 1, "selected detail does not widen to all actions");
  const firstEvidence = firstBody.activities[0].baseline.evidence;
  assert.equal(firstEvidence.samples.length, 100);
  assert.equal(firstEvidence.sampleTotal, 205);
  assert.equal(firstEvidence.sum, 205 * 103);
  assert.equal(firstEvidence.mean, 103);
  const orderedIds = Array.from({ length: 205 }, (_, index) => `large-publication-${index}`).sort();
  assert.deepEqual(firstEvidence.samples.map(({ publicationId }) => publicationId), orderedIds.slice(0, 100));
  assert.equal(firstEvidence.evidencePage.samples.nextPage, 2);
  assert.equal(firstEvidence.evidencePage.samples.nextCursor, firstEvidence.evidencePage.nextCursor);
  assert.match(firstEvidence.evidencePage.nextCursor, /\./u);

  const second = await createAudienceForecastHandler({ dataApi: largeForecastReader(), cursorKey: key, now: () => new Date("2027-01-01T12:00:00.000Z") })(
    request({ horizon: "30", language: "en", metric: "reach", sort: "total", surface: "personal-site", activityId: "article:personal-site:en",
      evidenceCursor: firstEvidence.evidencePage.nextCursor }));
  assert.equal(second.statusCode, 200, second.body);
  const secondEvidence = JSON.parse(second.body).activities[0].baseline.evidence;
  assert.equal(secondEvidence.samples.length, 100);
  assert.deepEqual(secondEvidence.samples.map(({ publicationId }) => publicationId), orderedIds.slice(100, 200));
  assert.equal(secondEvidence.evidencePage.samples.nextPage, 3);

  const third = await createAudienceForecastHandler({ dataApi: largeForecastReader(), cursorKey: key, now: () => new Date("2027-01-01T12:00:00.000Z") })(
    request({ horizon: "30", language: "en", metric: "reach", sort: "total", surface: "personal-site", activityId: "article:personal-site:en",
      evidenceCursor: secondEvidence.evidencePage.nextCursor }));
  assert.equal(third.statusCode, 200, third.body);
  const thirdEvidence = JSON.parse(third.body).activities[0].baseline.evidence;
  assert.equal(thirdEvidence.samples.length, 5);
  assert.deepEqual(thirdEvidence.samples.map(({ publicationId }) => publicationId), orderedIds.slice(200));
  assert.equal(thirdEvidence.evidencePage.samples.nextPage, null);
});

test("same-surface language variants share the bounded cohort SQL batches", async () => {
  const key = Buffer.from("large-forecast-cursor-key-012345678901234567");
  const reader = largeForecastReader({ variants: true });
  const response = await createAudienceForecastHandler({ dataApi: reader, cursorKey: key, now: () => new Date("2027-01-01T12:00:00.000Z") })(
    request({ horizon: "30", language: "en", metric: "reach", sort: "total", surface: "personal-site" }));
  assert.equal(response.statusCode, 200, response.body);
  const body = JSON.parse(response.body);
  assert.ok(body.activities.length >= 2);
  assert.ok(Array.isArray(body.results), "comparison exposes canonical results once");
  assert.ok(Array.isArray(body.rankings.total), "comparison exposes the selected ordering as references");
  assert.equal(Object.hasOwn(body.rankings.total[0] ?? {}, "value"), false, "ranking references do not copy result quantities");
  assert.equal(Object.hasOwn(body.rankings.total[0] ?? {}, "perHour"), false, "ranking references do not copy efficiency");
  const article = body.activities.find(({ id }) => id === "article:personal-site:en");
  assert.equal(Object.hasOwn(article.baseline.evidence, "samples"), false, "comparison omits unselected sample rows");
  assert.equal(Object.hasOwn(article.baseline.evidence, "exclusions"), false, "comparison omits unselected exclusions");
  assert.ok(article.forecast.reach.resultRef?.resultId, "selected activity measure points at its canonical result");
  assert.equal(Object.hasOwn(article.forecast.reach, "value"), false, "selected activity does not copy its result value");
  assert.equal(article.baseline.evidence.sampleTotal, 205);
  assert.equal(reader.groupedCalls(), 3, "205 publications use three SQL batches, not one set per variant");
});

test('ranking labels historical article evidence only when that evidence is present',async()=>{
 const {default:forecast}=await import('../infra/audience-forecast.cjs');
 const query={metric:'reach',sort:'total',language:'all',horizon:30};
 const make=(id,evidence)=>({id,effortHours:1,baseline:{status:'estimated',evidence},forecast:{reach:{value:10,status:'estimated',unit:'views'}}});
 const rows=forecast.rankForecast([make('tool:manual',{basis:'owner-assumption'}),make('article:manual',{basis:'owner-assumption',measured:{evidence:{articleBasis:'strict'}}})],query);
 assert.equal(rows.find(row=>row.id==='tool:manual').articleBasis,undefined,'a manual tool assumption is not article history');
 assert.equal(rows.find(row=>row.id==='article:manual').articleBasis,'strict','the measured reference keeps its actual basis under an owner override');
});

test("conditional rates and branches retain dependency status through overrides, cycles, zeros and partials", async () => {
  const { default: forecast } = await import("../infra/audience-forecast.cjs");
  const activity = { id: "article:conditional:en", type: "article", surface: "conditional", language: "en", title: "Conditional" };
  const query = { horizon: 30, language: "en", metric: "reach", sort: "total" };
  const rate = (destination, value, extra = {}) => ({ activityId: activity.id, horizon: 30, kind: "traffic-rate",
    source: "conditional", destination, value, inputUnit: "views", outputUnit: "clicks", ...extra });
  const baseline = (status = "complete") => ({ value: 100, status, unit: "views",
    evidence: { basis: status === "estimated" ? "conditional" : "strict", outboundRates: [
      { destination: "robot-runner", value: 0.1, status: "estimated", basis: "conditional", inputUnit: "views", outputUnit: "clicks",
        sampleSize: 1, numerator: 10, denominator: 100, source: "ga4" },
    ] } });
  const observed = rate("robot-runner", 0.1, { basis: "observed-ga4", status: "estimated" });
  const calculate = (base, ownerRows = [], observedRows = [observed]) => forecast.calculateForecast({ query, activities: [activity],
    owner: { forecast: { assumptions: ownerRows } }, baselines: new Map([[activity.id, base]]), observedAssumptions: observedRows });
  assert.throws(() => forecast.forecastDocument({ activities: [activity], assumptions: [observed], effort: [] }),
    (error) => error.code === "FORECAST_ASSUMPTION_INVALID", "conditional status is internal observed metadata, not an editable assumption");

  const conditional = calculate(baseline()).activities[0];
  const conditionalEdge = conditional.forecast.edges.find(({ destination }) => destination === "robot-runner");
  assert.equal(conditionalEdge.value, 10);
  assert.equal(conditionalEdge.status, "estimated");
  assert.equal(conditionalEdge.basis, "conditional");
  assert.equal(conditionalEdge.rateStatus, "estimated");
  assert.equal(conditionalEdge.provenance.kind, "automatic");
  assert.equal(conditionalEdge.measuredRate.status, "estimated");

  const override = calculate(baseline(), [rate("robot-runner", 0.2, { basis: "owner-assumption" })]).activities[0];
  const overrideEdge = override.forecast.edges.find(({ destination }) => destination === "robot-runner");
  assert.equal(overrideEdge.value, 20);
  assert.equal(overrideEdge.status, "complete", "a manual rate replaces the automatic conditional state");
  assert.equal(overrideEdge.basis, "owner-assumption");
  assert.equal(overrideEdge.rateStatus, "complete");
  assert.equal(overrideEdge.measuredRate.status, "estimated", "the replaced automatic reference remains visible");

  const estimatedRoot = calculate(baseline("estimated"), [rate("robot-runner", 0.2, { basis: "owner-assumption" })]).activities[0];
  const estimatedRootEdge = estimatedRoot.forecast.edges.find(({ destination }) => destination === "robot-runner");
  assert.equal(estimatedRoot.forecast.reach.status, "estimated");
  assert.equal(estimatedRootEdge.status, "estimated", "an estimated origin conditions a complete override");
  assert.equal(estimatedRootEdge.rateStatus, "complete");
  const estimatedRanking = forecast.rankForecast([{ ...estimatedRoot, effortHours: 2 }], { ...query, sort: "per-hour" });
  assert.equal(estimatedRanking[0].status, "estimated");
  assert.equal(estimatedRanking[0].rank, 1);
  assert.equal(estimatedRanking[0].perHour, 50);

  const cycle = calculate(baseline(), [rate("conditional", 0.25, { source: "robot-runner", basis: "owner-assumption", inputUnit: "clicks", outputUnit: "views" })]).activities[0];
  const cycleEdge = cycle.forecast.edges.find(({ source, destination }) => source === "conditional" && destination === "robot-runner");
  const returnEdge = cycle.forecast.edges.find(({ source, destination }) => source === "robot-runner" && destination === "conditional");
  assert.equal(cycleEdge.status, "estimated");
  assert.equal(returnEdge.status, "estimated", "conditional dependency propagates through a stable return cycle");

  const zero = calculate(baseline(), [], [rate("zero-destination", 0, { basis: "observed-ga4", status: "complete" })]).activities[0];
  const zeroEdge = zero.forecast.edges.find(({ destination }) => destination === "zero-destination");
  assert.equal(zeroEdge.value, 0);
  assert.equal(zeroEdge.status, "complete", "a complete zero rate remains independent of conditional provenance");
  assert.equal(zeroEdge.rateStatus, "complete");

  const completeZeroOrigin = calculate({ ...baseline(), value: 0 }, [], [rate("zero-origin", 0.1, { basis: "observed-ga4", status: "estimated" })]).activities[0];
  const completeZeroEdge = completeZeroOrigin.forecast.edges.find(({ destination }) => destination === "zero-origin");
  assert.equal(completeZeroEdge.value, 0);
  assert.equal(completeZeroEdge.status, "complete", "a complete zero origin is independent of a positive estimated rate");
  assert.equal(completeZeroEdge.basis, "observed-ga4");
  assert.equal(completeZeroEdge.rateStatus, "estimated");

  const estimatedZeroOrigin = calculate({ ...baseline("estimated"), value: 0 }, [rate("estimated-zero-origin", 0.1, { basis: "owner-assumption" })]).activities[0];
  const estimatedZeroEdge = estimatedZeroOrigin.forecast.edges.find(({ destination }) => destination === "estimated-zero-origin");
  assert.equal(estimatedZeroEdge.value, 0);
  assert.equal(estimatedZeroEdge.status, "estimated", "an estimated zero origin keeps its conditional branch status");

  const partialZeroChain = calculate({ ...baseline("partial"), value: 100 }, [
    rate("partial-zero-chain", 0),
    rate("partial-zero-chain-end", 0.2, { source: "partial-zero-chain", inputUnit: "clicks", outputUnit: "clicks" }),
  ], []).activities[0];
  const partialZeroEdge = partialZeroChain.forecast.edges.find(({ destination }) => destination === "partial-zero-chain");
  const partialZeroEnd = partialZeroChain.forecast.edges.find(({ destination }) => destination === "partial-zero-chain-end");
  assert.equal(partialZeroEdge.status, "complete");
  assert.equal(partialZeroEnd.value, 0);
  assert.equal(partialZeroEnd.status, "complete", "a complete zero cuts a partial origin from its positive descendants");

  const partialPositiveChain = calculate({ ...baseline("partial"), value: 100 }, [
    rate("partial-positive-chain", 0.2),
    rate("partial-positive-chain-end", 0.5, { source: "partial-positive-chain", inputUnit: "clicks", outputUnit: "clicks" }),
  ], []).activities[0];
  assert.equal(partialPositiveChain.forecast.edges.find(({ destination }) => destination === "partial-positive-chain").status, "partial");
  assert.equal(partialPositiveChain.forecast.edges.find(({ destination }) => destination === "partial-positive-chain-end").status, "partial");

  const partialEstimatedZeroChain = calculate({ ...baseline("partial"), value: 100 }, [
    rate("partial-estimated-zero-end", 0.2, { source: "partial-estimated-zero", inputUnit: "clicks", outputUnit: "clicks" }),
  ], [rate("partial-estimated-zero", 0, { basis: "observed-ga4", status: "estimated" })]).activities[0];
  const partialEstimatedZero = partialEstimatedZeroChain.forecast.edges.find(({ destination }) => destination === "partial-estimated-zero");
  const partialEstimatedZeroEnd = partialEstimatedZeroChain.forecast.edges.find(({ destination }) => destination === "partial-estimated-zero-end");
  assert.equal(partialEstimatedZero.value, 0);
  assert.equal(partialEstimatedZero.status, "partial");
  assert.equal(partialEstimatedZeroEnd.value, 0);
  assert.equal(partialEstimatedZeroEnd.status, "partial", "an estimated zero does not erase the partial input in its descendants");
  assert.equal(partialEstimatedZeroEnd.basis, "conditional");

  const partialZeroWithUnknown = calculate({ ...baseline("partial"), value: 100 }, [], [
    rate("partial-zero-with-unknown", 0, { basis: "observed-ga4" }),
    rate("partial-zero-with-unknown-end", 0.2, { source: "partial-zero-with-unknown", basis: "observed-ga4",
      status: "estimated", inputUnit: "clicks", outputUnit: "clicks" }),
    rate("partial-zero-with-unknown", null, { source: "other-source", basis: "observed-ga4" }),
  ]).activities[0];
  const partialZeroUnknownEnd = partialZeroWithUnknown.forecast.edges.find(({ destination }) => destination === "partial-zero-with-unknown-end");
  assert.equal(partialZeroUnknownEnd.value, 0);
  assert.equal(partialZeroUnknownEnd.status, "partial");
  assert.equal(partialZeroUnknownEnd.basis, "conditional", "an unknown input prevents a zero from cutting the conditional branch");

  const estimatedZeroRate = calculate(baseline(), [
    rate("estimated-zero-downstream", 0.2, { source: "estimated-zero-rate", basis: "owner-assumption",
      inputUnit: "clicks", outputUnit: "clicks" }),
  ], [rate("estimated-zero-rate", 0, { basis: "observed-ga4", status: "estimated" })]).activities[0];
  const estimatedZeroRateEdge = estimatedZeroRate.forecast.edges.find(({ destination }) => destination === "estimated-zero-rate");
  assert.equal(estimatedZeroRateEdge.status, "estimated", "a positive origin keeps a zero estimated rate conditional");
  assert.equal(estimatedZeroRateEdge.basis, "conditional");

  const estimatedZeroDownstreamEdge = estimatedZeroRate.forecast.edges.find(({ destination }) => destination === "estimated-zero-downstream");
  assert.equal(estimatedZeroDownstreamEdge.value, 0);
  assert.equal(estimatedZeroDownstreamEdge.status, "estimated", "a downstream result keeps an estimated zero rate conditional");
  assert.equal(estimatedZeroDownstreamEdge.basis, "conditional");

  const unknownZeroRate = calculate(baseline(), [rate("unknown-zero-descendant", 0.2, {
    source: "unknown-zero-destination", inputUnit: "clicks", outputUnit: "clicks",
  })], [rate("unknown-zero-destination", 0, {
    source: "unknown-zero-source", basis: "observed-ga4", status: "estimated",
  })]).activities[0];
  const unknownZeroEdge = unknownZeroRate.forecast.edges.find(({ destination }) => destination === "unknown-zero-destination");
  assert.equal(unknownZeroEdge.value, 0, "an estimated zero rate remains numerically zero with an unknown source");
  assert.equal(unknownZeroEdge.status, "estimated");
  assert.equal(unknownZeroEdge.rateStatus, "estimated");
  const unknownZeroDescendant = unknownZeroRate.forecast.edges.find(({ destination }) => destination === "unknown-zero-descendant");
  assert.equal(unknownZeroDescendant.value, 0, "a zero estimate remains the numeric seed of its descendants");
  assert.equal(unknownZeroDescendant.status, "estimated");
  assert.equal(unknownZeroDescendant.basis, "conditional");

  const independentUnknownZero = calculate(baseline(), [rate("independent-zero-descendant", 0.2, {
    source: "independent-zero", inputUnit: "clicks", outputUnit: "clicks",
  })], [rate("independent-zero", 0, { source: "unknown-source", basis: "observed-ga4" })]).activities[0];
  const independentZeroDescendant = independentUnknownZero.forecast.edges.find(({ destination }) => destination === "independent-zero-descendant");
  assert.equal(independentZeroDescendant.value, 0, "an independent zero rate stays a known zero even with an unknown source");
  assert.equal(independentZeroDescendant.status, "complete");

  const unreachable = calculate(baseline(), [], [rate("unreachable-destination", 0.1, { source: "unreachable", basis: "observed-ga4", status: "estimated" })]).activities[0];
  const unreachableEdge = unreachable.forecast.edges.find(({ destination }) => destination === "unreachable-destination");
  assert.equal(unreachableEdge.value, null);
  assert.equal(unreachableEdge.status, "unknown", "an estimated rate does not seed an unreachable source");
  assert.equal(unreachableEdge.rateStatus, "estimated", "source absence does not erase the rate's own status");

  const partial = calculate({ ...baseline("partial"), evidence: { ...baseline("partial").evidence, basis: "conditional" } }).activities[0];
  const partialEdge = partial.forecast.edges.find(({ destination }) => destination === "robot-runner");
  assert.equal(partialEdge.status, "partial");
  assert.equal(partialEdge.basis, "conditional", "partial and conditional properties are both retained");
});

test("a destination null removes only the conditional denominator piece and restores a complete rate", async () => {
  const { readForecastBaselines } = await import("../infra/audience-sql-forecast-cohorts.mjs");
  const activityId = "article:donde-aprendo-aws:es";
  const target = "conditional-destination";
  const publications = [
    ["conditional-publication", "donde-aprendo-aws", "es", "2026-01-01", "https://dondeaprendoaws.com/conditional", "present", "include", "web"],
    ["strict-publication", "donde-aprendo-aws", "es", "2026-01-01", "https://dondeaprendoaws.com/strict", "present", "include", "web"],
  ];
  const grouped = (nullConditional) => {
    const row = (family, publicationId, destination, value, nullCount, finiteRouteDays, finitePathCount, instrumentedDays, attributedDays) => [
      family, activityId, publicationId, destination, value, 30, 30, 0, 0, nullCount, attributedDays,
      "2027-02-01T00:00:00.000Z", finiteRouteDays, 1, finitePathCount, false, true, "[]", "path", "[]", instrumentedDays,
      0, 0, null, [], [], 0, finiteRouteDays === 0
    ];
    return [
      row("traffic", "conditional-publication", null, 100, 0, 0, 0, 0, 30),
      row("traffic", "strict-publication", null, 10, 0, 30, 1, 30, 30),
      row("outbound", "conditional-publication", null, 0, 0, 0, 0, 0, 30),
      row("outbound", "strict-publication", null, 0, 0, 30, 1, 0, 30),
      row("outbound", "conditional-publication", target, 10, nullConditional ? 1 : 0, 0, 0, 0, 30),
      row("outbound", "strict-publication", target, 1, 0, 30, 1, 0, 30),
    ];
  };
  const run = async (nullConditional) => {
    const read = async (sql) => {
      if (sql.includes('SELECT id, source_id')) return publications;
      if (sql.includes("o.metric = 'content-performance'")) return [];
      if (sql.includes("WITH selectors")) return grouped(nullConditional);
      throw new Error(`unexpected forecast SQL: ${sql.slice(0, 80)}`);
    };
    const { baselines, observedAssumptions } = await readForecastBaselines({ read,
      activities: [{ id: activityId, type: "article", surface: "donde-aprendo-aws", language: "es", title: "Conditional" }],
      configuration: { ga4Selections: { "donde-aprendo-aws": { propertyId: "1", hostname: "dondeaprendoaws.com", timeZone: "UTC", recordedSince: "2025-01-01" } } },
      horizon: 30, now: new Date("2027-03-01T00:00:00.000Z"), articleBasis: "estimated" });
    return { evidence: baselines.get(activityId).evidence, observedAssumptions };
  };
  const conditional = await run(false);
  const conditionalRate = conditional.evidence.outboundRates.find(({ destination }) => destination === target);
  assert.equal(conditionalRate.value, 11 / 110);
  assert.equal(conditionalRate.status, "estimated");
  assert.equal(conditionalRate.basis, "conditional");
  assert.equal(conditional.observedAssumptions.find(({ destination }) => destination === target).status, "estimated");
  const nullConditional = await run(true);
  const completeRate = nullConditional.evidence.outboundRates.find(({ destination }) => destination === target);
  assert.equal(completeRate.value, 1 / 10);
  assert.equal(completeRate.status, "complete");
  assert.equal(Object.hasOwn(completeRate, "basis"), false, "removing the conditional piece restores a complete rate");
});

test("a corroborated conditional absent zero keeps quantity certainty separate from capture basis", async () => {
  const { readForecastBaselines } = await import("../infra/audience-sql-forecast-cohorts.mjs");
  const activityId = "article:donde-aprendo-aws:es";
  const publicationId = "conditional-zero-publication";
  const row = [
    "traffic", activityId, publicationId, null, 0, 30, 30, 0, 0, 0, 30,
    "2027-02-01T00:00:00.000Z", 0, 1, 0, false, true, "[]", "path", "[]", 0,
    0, 0, null, [], [], 0, true
  ];
  const read = async (sql) => {
    if (sql.includes("SELECT id, source_id")) {
      return [[publicationId, "donde-aprendo-aws", "es", "2026-01-01", "https://dondeaprendoaws.com/conditional-zero", "present", "include", "web"]];
    }
    if (sql.includes("o.metric = 'content-performance'")) return [];
    if (sql.includes("WITH selectors")) return [row];
    throw new Error(`unexpected forecast SQL: ${sql.slice(0, 80)}`);
  };
  const { baselines } = await readForecastBaselines({ read,
    activities: [{ id: activityId, type: "article", surface: "donde-aprendo-aws", language: "es", title: "Conditional zero" }],
    configuration: { ga4Selections: { "donde-aprendo-aws": { propertyId: "1", hostname: "dondeaprendoaws.com", timeZone: "UTC", recordedSince: "2025-01-01" } } },
    horizon: 30, now: new Date("2027-03-01T00:00:00.000Z"), articleBasis: "estimated" });
  const baseline = baselines.get(activityId);
  const sample = baseline.evidence.samples[0];
  assert.deepEqual({ value: sample.value, quantityStatus: sample.quantityStatus, basis: sample.basis, coverage: sample.coverage },
    { value: 0, quantityStatus: "complete", basis: "conditional", coverage: "complete" });
  assert.equal(baseline.evidence.quantityStatus, "complete");
  assert.equal(baseline.evidence.coverage, "partial", "conditional capture coverage stays independent from quantity certainty");
});

test("excluded cohort quantities keep attribution basis and capture coverage independent", async () => {
  const { readForecastBaselines } = await import("../infra/audience-sql-forecast-cohorts.mjs");
  const activityId = "article:aws-for-engineers:en";
  const publication = ["article-a", "aws-for-engineers", "en", "2026-01-01", "https://aws-for-engineers.example/a", "present", "include", "web"];
  const configuration = { ga4Selections: { "aws-for-engineers": { propertyId: "1", hostname: "aws-for-engineers.example", timeZone: "UTC", recordedSince: "2025-01-01" } } };
  const row = ({ value, nullCount = 0, attributedDays = 30, finiteRouteDays = 30, finitePathCount = 1, pathCount = 1, corroborated = true, instrumentedDays = 30,
    unresolvedCount = 0, unresolvedValue = null, unassignedLanguageBases = [], requiresConditionalRoute = false }) => [
    "traffic", activityId, "article-a", null, value, 30, 30, 0, 0, nullCount, attributedDays, "2027-03-01T00:00:00.000Z",
    finiteRouteDays, pathCount, finitePathCount, false, corroborated, [], null, [], instrumentedDays, 1, unresolvedCount, unresolvedValue, ["native"], unassignedLanguageBases, 0, requiresConditionalRoute
  ];
  const outboundCoverage = ["outbound", activityId, "article-a", null, 0, 30, 30, 0, 0, 0, 30, "2027-03-01T00:00:00.000Z",
    30, 1, 1, false, true, [], null, [], 30, 0, 0, null, [], [], 0];
  const outboundFact = ["outbound", activityId, "article-a", "robot-runner", 5, 30, 30, 0, 0, 0, 30, "2027-03-01T00:00:00.000Z",
    30, 1, 1, false, true, [], null, [], 30, 1, 0, null, ["native"], [], 0];
  const run = async (trafficRow, articleBasis = "strict") => {
    const read = async (sql) => {
      if (sql.includes("SELECT id, source_id")) return [publication];
      if (sql.includes("o.metric = 'content-performance'")) return [];
      if (sql.includes("WITH selectors")) return [trafficRow, outboundCoverage, outboundFact];
      throw new Error(`unexpected forecast SQL: ${sql.slice(0, 80)}`);
    };
    const result = await readForecastBaselines({ read, activities: [{ id: activityId, type: "article", surface: "aws-for-engineers", language: "en" }],
      configuration, horizon: 30, now: new Date("2027-03-01T00:00:00.000Z"), articleBasis });
    return result.baselines.get(activityId).evidence;
  };
  const conditional = await run(row({ value: 7, nullCount: 1, finiteRouteDays: 0, finitePathCount: 0, requiresConditionalRoute: true }), "estimated");
  const conditionalExclusion = conditional.exclusions.find((item) => item.evidenceKind !== "rate-exclusion");
  assert.deepEqual({ value: conditionalExclusion.value, knownValue: conditionalExclusion.knownValue, status: conditionalExclusion.quantityStatus,
    coverage: conditionalExclusion.coverage, basis: conditionalExclusion.basis },
  { value: 7, knownValue: 7, status: "partial", coverage: "complete", basis: "conditional" });
  const conditionalClick = conditional.rateExclusions.find(({ destination }) => destination === "robot-runner");
  assert.deepEqual({ value: conditionalClick.value, knownValue: conditionalClick.knownValue,
    status: conditionalClick.quantityStatus, coverage: conditionalClick.coverage, basis: conditionalClick.basis },
  { value: 5, knownValue: 5, status: "complete", coverage: "complete", basis: "observed" },
  "independent complete clicks retain their own certainty when views are incomplete");

  const instrumentGap = await run(row({ value: 7, attributedDays: 0, instrumentedDays: 0 }));
  const instrumentExclusion = instrumentGap.exclusions.find((item) => item.evidenceKind !== "rate-exclusion");
  assert.deepEqual({ value: instrumentExclusion.value, knownValue: instrumentExclusion.knownValue, status: instrumentExclusion.quantityStatus,
    coverage: instrumentExclusion.coverage, basis: instrumentExclusion.basis },
  { value: 7, knownValue: 7, status: "partial", coverage: "partial", basis: "observed" });

  const unverified = await run(row({ value: 7, attributedDays: 0, finiteRouteDays: 0, finitePathCount: 0, corroborated: false,
    unresolvedCount: 1, unresolvedValue: 5, unassignedLanguageBases: ["legacy"], requiresConditionalRoute: true }), "estimated");
  const unverifiedExclusion = unverified.exclusions.find((item) => item.evidenceKind !== "rate-exclusion");
  assert.deepEqual({ value: unverifiedExclusion.value, knownValue: unverifiedExclusion.knownValue, status: unverifiedExclusion.quantityStatus,
    coverage: unverifiedExclusion.coverage, basis: unverifiedExclusion.basis, population: unverifiedExclusion.population },
  { value: 7, knownValue: 7, status: "partial", coverage: "unknown", basis: "observed", population: "path:aws-for-engineers:/a:en" });
  assert.equal(unverifiedExclusion.unresolvedMeasurement.population, "path:aws-for-engineers:/a:unassigned",
    "a path subtotal keeps its own path population for unresolved evidence");
});

test("finite strict route facts keep article identity when the route covers only part of the window", async () => {
  const { readForecastBaselines } = await import("../infra/audience-sql-forecast-cohorts.mjs");
  const activityId = "article:personal-site:en";
  const publication = ["finite-partial", "personal-site", "en", "2026-01-01", "https://guilleojeda.com/finite-partial", "present", "include", "web"];
  const trafficRow = ["traffic", activityId, "finite-partial", null, 7, 30, 30, 0, 0, 0, 15, "2027-03-01T00:00:00.000Z",
    15, 1, 1, false, true, [], null, [], 30, 1, 0, null, ["native"], [], 0, false];
  const read = async (sql) => {
    if (sql.includes("SELECT id, source_id")) return [publication];
    if (sql.includes("o.metric = 'content-performance'")) return [];
    if (sql.includes("WITH selectors")) return [trafficRow];
    throw new Error(`unexpected forecast SQL: ${sql.slice(0, 80)}`);
  };
  const result = await readForecastBaselines({ read,
    activities: [{ id: activityId, type: "article", surface: "personal-site", language: "en" }],
    configuration: { ga4Selections: { "personal-site": { propertyId: "1", hostname: "guilleojeda.com", timeZone: "UTC", recordedSince: "2025-01-01" } } },
    horizon: 30, now: new Date("2027-03-01T00:00:00.000Z") });
  const exclusion = result.baselines.get(activityId).evidence.exclusions.find((item) => item.publicationId === "finite-partial");
  assert.deepEqual({ value: exclusion.value, status: exclusion.quantityStatus, coverage: exclusion.coverage,
    basis: exclusion.basis, population: exclusion.population },
  { value: 7, status: "partial", coverage: "partial", basis: "observed", population: "article:personal-site:finite-partial:en" });
  const estimated = await readForecastBaselines({ read,
    activities: [{ id: activityId, type: "article", surface: "personal-site", language: "en" }],
    configuration: { ga4Selections: { "personal-site": { propertyId: "1", hostname: "guilleojeda.com", timeZone: "UTC", recordedSince: "2025-01-01" } } },
    horizon: 30, now: new Date("2027-03-01T00:00:00.000Z"), articleBasis: "estimated" });
  const estimatedExclusion = estimated.baselines.get(activityId).evidence.exclusions.find((item) => item.publicationId === "finite-partial");
  assert.equal(estimatedExclusion.basis, "observed", "a finite partial route does not inherit conditional basis");
});

test("conditional article exclusion keeps conditional coverage independent from capture instrumentation", async () => {
  const { readForecastBaselines } = await import("../infra/audience-sql-forecast-cohorts.mjs");
  const activityId = "article:aws-for-engineers:en";
  const publication = ["conditional-capture", "aws-for-engineers", "en", "2026-01-01", "https://aws-for-engineers.example/conditional-capture", "present", "include", "web"];
  const trafficRow = ["traffic", activityId, "conditional-capture", null, 7, 30, 30, 0, 0, 1, 30, "2027-03-01T00:00:00.000Z",
    0, 1, 0, false, true, [], null, [], 0, 1, 0, null, ["native"], [], 0, true];
  const read = async (sql) => {
    if (sql.includes("SELECT id, source_id")) return [publication];
    if (sql.includes("o.metric = 'content-performance'")) return [];
    if (sql.includes("WITH selectors")) return [trafficRow];
    throw new Error(`unexpected forecast SQL: ${sql.slice(0, 80)}`);
  };
  const result = await readForecastBaselines({ read,
    activities: [{ id: activityId, type: "article", surface: "aws-for-engineers", language: "en" }],
    configuration: { ga4Selections: { "aws-for-engineers": { propertyId: "1", hostname: "aws-for-engineers.example", timeZone: "UTC", recordedSince: "2025-01-01" } } },
    horizon: 30, now: new Date("2027-03-01T00:00:00.000Z"), articleBasis: "estimated" });
  const exclusion = result.baselines.get(activityId).evidence.exclusions.find((item) => item.publicationId === "conditional-capture");
  assert.deepEqual({ value: exclusion.value, status: exclusion.quantityStatus, coverage: exclusion.coverage,
    basis: exclusion.basis, population: exclusion.population },
  { value: 7, status: "partial", coverage: "complete", basis: "conditional", population: "article:aws-for-engineers:conditional-capture:en" });
});

test("click exclusion uses its own attributed capture coverage", async () => {
  const { readForecastBaselines } = await import("../infra/audience-sql-forecast-cohorts.mjs");
  const activityId = "article:personal-site:en";
  const publication = ["click-gap", "personal-site", "en", "2026-01-01", "https://guilleojeda.com/click-gap", "present", "include", "web"];
  const trafficRow = ["traffic", activityId, "click-gap", null, 7, 30, 30, 0, 0, 0, 30, "2027-03-01T00:00:00.000Z",
    30, 1, 1, false, true, [], null, [], 30, 1, 0, null, ["native"], [], 0, false];
  const outboundCoverage = ["outbound", activityId, "click-gap", null, 0, 30, 30, 0, 0, 0, 0, "2027-03-01T00:00:00.000Z",
    30, 1, 1, false, true, [], null, [], 0, 0, 0, null, [], [], 0, false];
  const outboundFact = ["outbound", activityId, "click-gap", "robot-runner", 5, 30, 30, 0, 0, 0, 0, "2027-03-01T00:00:00.000Z",
    30, 1, 1, false, true, [], null, [], 0, 1, 0, null, ["native"], [], 0, false];
  const read = async (sql) => {
    if (sql.includes("SELECT id, source_id")) return [publication];
    if (sql.includes("o.metric = 'content-performance'")) return [];
    if (sql.includes("WITH selectors")) return [trafficRow, outboundCoverage, outboundFact];
    throw new Error(`unexpected forecast SQL: ${sql.slice(0, 80)}`);
  };
  const result = await readForecastBaselines({ read,
    activities: [{ id: activityId, type: "article", surface: "personal-site", language: "en" }],
    configuration: { ga4Selections: { "personal-site": { propertyId: "1", hostname: "guilleojeda.com", timeZone: "UTC", recordedSince: "2025-01-01" } } },
    horizon: 30, now: new Date("2027-03-01T00:00:00.000Z") });
  const exclusion = result.baselines.get(activityId).evidence.rateExclusions.find(({ destination }) => destination === "robot-runner");
  assert.deepEqual({ value: exclusion.value, knownValue: exclusion.knownValue, status: exclusion.quantityStatus,
    coverage: exclusion.coverage, basis: exclusion.basis, population: exclusion.population },
  { value: 5, knownValue: 5, status: "partial", coverage: "partial", basis: "observed", population: "article:personal-site:click-gap:en" });
});
