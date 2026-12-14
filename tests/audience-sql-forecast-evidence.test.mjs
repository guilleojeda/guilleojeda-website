import assert from "node:assert/strict";
import test from "node:test";
import { createAudienceForecastHandler } from "../infra/audience-sql-forecast.mjs";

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
    if (sql.includes("daily_arrival")) return { records: [] };
    if (sql.includes("WITH selectors")) {
      groupedCalls += 1;
      const selected = new Set((input.parameters ?? []).filter(({ name }) => /^w_\d+_publicationId$/u.test(name))
        .map(({ value }) => scalar(value)));
      return { records: ids.filter((id) => selected.has(id)).map((id) => [
        typed("traffic"), typed(activityIds[0]), typed(id), { isNull: true }, typed(Number(id.split("-").at(-1)) + 1), typed(30), typed(30), typed(0), typed(0), typed(0), typed(30),
        typed("2027-01-01T00:00:00.000Z"), typed(30), typed(1), typed(1), typed(false), typed(true), typed(JSON.stringify([[{ start: "2025-01-01", end: "2027-01-01", section: "/", reference: "large", exhaustive: true }]])), typed("legacy"), typed("[]")
      ]) };
    }
    throw new Error(`unexpected SQL in large fixture: ${sql.slice(0, 100)}`);
  };
  reader.groupedCalls = () => groupedCalls;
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
  const summaryHandler = await createAudienceForecastHandler({ dataApi: largeForecastReader(), cursorKey: key, now: () => clock });
  const summary = await summaryHandler(request(base));
  assert.equal(summary.statusCode, 200, summary.body);
  const summaryBody = JSON.parse(summary.body);
  assert.match(summaryBody.forecastEvidenceCursor, /\./u);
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
  const article = body.activities.find(({ id }) => id === "article:personal-site:en");
  assert.equal(Object.hasOwn(article.baseline.evidence, "samples"), false, "comparison omits unselected sample rows");
  assert.equal(Object.hasOwn(article.baseline.evidence, "exclusions"), false, "comparison omits unselected exclusions");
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
