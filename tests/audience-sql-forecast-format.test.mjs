import assert from "node:assert/strict";
import test from "node:test";
import { readForecastBaselines } from "../infra/audience-sql-forecast-cohorts.mjs";

test("format approximation shares age windows without crediting original or translation classification", async () => {
  const original = { id: "article:format-fixture:en", type: "article", surface: "format-fixture", language: "en", title: "Original" };
  const translation = { id: "translation:format-fixture:en-es", type: "translation", surface: "format-fixture", language: "es",
    sourceLanguage: "en", targetLanguage: "es", title: "Translation" };
  const selector = { propertyId: "424203315", hostname: "format-fixture.test", timeZone: "UTC", recordedSince: "2026-01-01" };
  const publication = ["format-publication", "format-fixture", "en", "2026-01-01T00:00:00Z",
    "https://format-fixture.test/article", "present", "include", "web"];
  const groupedTraffic = ["traffic", original.id, publication[0], null, 42, 30, 30, 0, 0, 0, 30,
    "2027-02-01T00:00:00Z", 30, 1, 1, false, true, [], null, [], 30, 1, 0, null, [], [], 0, false];
  const groupedOutboundCoverage = ["outbound", original.id, publication[0], null, 0, 30, 30, 0, 0, 0, 30,
    null, null, 1, 1, false, true, [], null, [], null, 0, 0, null, [], [], 0, false];
  const groupedOutboundFact = ["outbound", original.id, publication[0], "robot-runner", 4, 30, 30, 0, 0, 0, 30,
    null, null, 1, 1, false, true, [], null, [], null, 1, 0, null, ["native"], [], 0, false];
  const nativeObservation = ["native-observation", publication[0], "en", "snapshot", 99, "article-views", "2026-01-01", "2026-01-31",
    "2027-02-02T00:00:00Z", JSON.stringify({ source: "owner" }), "complete", false, null, null, null, null];
  let groupedReads = 0;
  const read = async (sql) => {
    if (sql.includes('FROM "audience_catalog"."publication"')) return [publication];
    if (sql.includes("WITH selected_publications")) return [nativeObservation];
    if (sql.includes("WITH selectors")) {
      groupedReads += 1;
      return [groupedTraffic, groupedOutboundCoverage, groupedOutboundFact];
    }
    throw new Error(`Unexpected forecast SQL: ${sql.slice(0, 100)}`);
  };

  const { baselines, windows } = await readForecastBaselines({
    read,
    activities: [original, translation],
    configuration: { ga4Selections: { "format-fixture": selector } },
    horizon: 30,
    now: new Date("2027-02-15T00:00:00Z"),
  });

  assert.equal(groupedReads, 1, "the source article and translation share one grouped SQL window");
  assert.deepEqual(windows, [{ activityId: original.id, publicationId: publication[0], source: publication[1], language: "en",
    start: "2026-01-01", end: "2026-01-31", activityIds: [original.id] }]);

  const originalBaseline = baselines.get(original.id);
  assert.deepEqual({ value: originalBaseline.value, status: originalBaseline.status, basis: originalBaseline.evidence.basis },
    { value: 99, status: "complete", basis: "strict" });
  assert.deepEqual(originalBaseline.evidence.formatApproximation, {
    format: "article", classification: "unverified", role: "original", sampleLanguage: "en"
  });
  assert.equal(Object.hasOwn(originalBaseline.evidence.samples[0], "basis"), false,
    "measured original samples do not claim a translated or original classification");

  const translationBaseline = baselines.get(translation.id);
  assert.deepEqual({ value: translationBaseline.value, status: translationBaseline.status, basis: translationBaseline.evidence.basis },
    { value: 42, status: "estimated", basis: "format" });
  assert.deepEqual(translationBaseline.evidence.formatApproximation, {
    format: "article", classification: "unverified", role: "translation", sampleLanguage: "en", targetLanguage: "es"
  });
  assert.equal(translationBaseline.evidence.samples[0].source, "ga4",
    "a source-language native observation is not silently credited as translation performance");
  assert.equal(translationBaseline.evidence.samples[0].basis, "format");
  assert.equal(translationBaseline.evidence.samples[0].startDate, "2026-01-01");
  assert.equal(translationBaseline.evidence.samples[0].endDate, "2026-01-30");
  assert.deepEqual(translationBaseline.evidence.outboundRates.map(({ destination, value, status, basis }) =>
    ({ destination, value, status, basis })),
  [{ destination: "robot-runner", value: 4 / 42, status: "estimated", basis: "format" }],
  "an accessible source rate remains an explicit format estimate");
});

test("a Simple AWS translation keeps the verified-edition gate", async () => {
  const translation = { id: "translation:simple-aws:en-es", type: "translation", surface: "simple-aws", language: "es",
    sourceLanguage: "en", targetLanguage: "es", title: "Newsletter translation" };
  const selector = { propertyId: "424203315", hostname: "simple-aws.test", timeZone: "UTC", recordedSince: "2026-01-01" };
  const publications = [
    ["web-edition", "simple-aws", "en", "2026-01-01T00:00:00Z", "https://simple-aws.test/article", "present", "include", "web"],
    ["email-send", "simple-aws", "en", "2026-01-01T00:00:00Z", "https://simple-aws.test/article", "present", "include", "email"],
  ];
  const read = async (sql) => {
    if (sql.includes('FROM "audience_catalog"."newsletter_promotion"')) return [];
    if (sql.includes('FROM "audience_catalog"."publication"')) return publications;
    if (sql.includes("WITH selected_publications")) return [];
    throw new Error(`Unexpected forecast SQL without an eligible edition: ${sql.slice(0, 100)}`);
  };
  const { baselines } = await readForecastBaselines({ read, activities: [translation],
    configuration: { ga4Selections: { "simple-aws": selector } }, horizon: 30, now: new Date("2027-02-15T00:00:00Z") });
  const evidence = baselines.get(translation.id).evidence;
  assert.equal(baselines.get(translation.id).status, "unknown");
  assert.equal(evidence.samples.length, 0);
  assert.deepEqual(evidence.exclusions.map(({ reason }) => reason), ["newsletter-edition-unverified", "newsletter-edition-unverified"]);
});

test("a translation retains conditional capture in the sample, aggregate and canonical reach", async () => {
  const { default: forecast } = await import("../infra/audience-forecast.cjs");
  const surface = "donde-aprendo-aws";
  const original = { id: "article:donde-aprendo-aws:es", type: "article", surface, language: "es", title: "Original" };
  const translation = { id: "translation:donde-aprendo-aws:es-en", type: "translation", surface, language: "en",
    sourceLanguage: "es", targetLanguage: "en", title: "Translation" };
  const activities = [original, translation];
  const read = async sql => {
    if (sql.includes("SELECT id, source_id")) return [["one", surface, "es", "2026-01-01",
      "https://dondeaprendoaws.com/one", "present", "include", "web"]];
    if (sql.includes("WITH selected_publications")) return [];
    if (sql.includes("WITH selectors")) return [["traffic", original.id, "one", null, 100, 30, 30, 0, 0, 0, 30,
      "2027-02-01T00:00:00.000Z", 0, 1, 0, false, true, "[]", "path", "[]", 0, 1, 0, null, [], [], 0, true]];
    throw new Error(sql.slice(0, 80));
  };
  const { baselines } = await readForecastBaselines({ read, activities,
    configuration: { ga4Selections: { [surface]: { propertyId: "1", hostname: "dondeaprendoaws.com",
      timeZone: "UTC", recordedSince: "2025-01-01" } } },
    horizon: 30, now: new Date("2027-03-01T00:00:00Z"), articleBasis: "estimated" });
  const { evidence } = baselines.get(translation.id);
  assert.equal(evidence.formatApproximation.role, "translation");
  assert.equal(evidence.samples[0].basis, "conditional");
  assert.equal(evidence.activationDate, "2024-11-01");
  assert.equal(evidence.coverage, "partial");
  const result = forecast.calculateForecast({ activities, baselines, query: {
    view: "comparison", horizon: 30, language: "all", metric: "reach", articleBasis: "estimated"
  } }).activities.find(row => row.id === translation.id).forecast.result;
  assert.deepEqual([result.value, result.basis, result.coverage, result.status], [100, "conditional", "partial", "estimated"]);
});
