const { createHash } = require("node:crypto");

const CONTENT_REACH_PERIODS = Object.freeze(["total", "7d", "30d", "90d", "12m", "ytd"]);
const SUPPORTED_LANGUAGES = new Set(["en", "es"]);
const ARTICLE_IDENTITY_POLICY = "title-language-v1";
const ARTICLE_SOURCE_ORDER = Object.freeze([
  "caylent", "builder-center", "simple-aws", "cloudy-things", "donde-aprendo-aws",
  "aws-for-engineers", "dev-community", "linkedin-articles", "spainclouds", "hackernoon"
]);
const SOURCE_LABELS = Object.freeze({
  caylent: "Caylent",
  "builder-center": "AWS Builder Center",
  "simple-aws": "Simple AWS",
  "cloudy-things": "Cloudy Things",
  "donde-aprendo-aws": "Dónde Aprendo AWS",
  "aws-for-engineers": "AWS for Engineers",
  "dev-community": "DEV Community",
  "linkedin-articles": "LinkedIn",
  spainclouds: "SpainClouds",
  hackernoon: "HackerNoon"
});
const GOOGLE_VIEW_QUALIFICATIONS = new Set(["sampled", "thresholding", "other-row"]);
const EDITORIAL_TIME_ZONE = "America/Argentina/Cordoba";
const BUILDER_VIEWS_START_DATE = "2026-01-06";
const DONDE_APRENDO_ORIGIN = "https://dondeaprendoaws.com";

function isObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function exactKeys(value, expected) {
  if (!isObject(value)) return false;
  const actual = Object.keys(value).sort();
  const sortedExpected = expected.slice().sort();
  return actual.length === sortedExpected.length && actual.every((key, index) => key === sortedExpected[index]);
}

function isValidIanaTimeZone(value) {
  if (typeof value !== "string" || value.trim() === "") return false;
  try {
    const resolvedTimeZone = new Intl.DateTimeFormat("en-US", { timeZone: value }).resolvedOptions().timeZone;
    return !/^[+-]/.test(resolvedTimeZone);
  } catch {
    return false;
  }
}

function isRealIsoDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function isCanonicalCollectedAt(value) {
  if (typeof value !== "string") return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}

function normalizedTitle(value) {
  if (typeof value !== "string") throw new Error("invalid article title");
  const normalized = value.normalize("NFC")
    .replace(/^[\s\p{White_Space}]+|[\s\p{White_Space}]+$/gu, "")
    .replace(/[\s\p{White_Space}]+/gu, " ")
    .toLowerCase();
  if (normalized === "") throw new Error("invalid article title");
  return normalized;
}

function formatIsoDate(year, month, day) {
  const date = new Date(0);
  date.setUTCHours(0, 0, 0, 0);
  date.setUTCFullYear(year, month - 1, day);
  return date.toISOString().slice(0, 10);
}

function addCalendarDays(value, days) {
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(0);
  date.setUTCHours(0, 0, 0, 0);
  date.setUTCFullYear(year, month - 1, day + days);
  return date.toISOString().slice(0, 10);
}

function addCalendarMonths(value, months) {
  const [year, month, day] = value.split("-").map(Number);
  const monthIndex = year * 12 + month - 1 + months;
  const targetYear = Math.floor(monthIndex / 12);
  const targetMonth = monthIndex - targetYear * 12 + 1;
  const firstOfTargetMonth = new Date(0);
  firstOfTargetMonth.setUTCHours(0, 0, 0, 0);
  firstOfTargetMonth.setUTCFullYear(targetYear, targetMonth, 0);
  const targetDay = Math.min(day, firstOfTargetMonth.getUTCDate());
  return formatIsoDate(targetYear, targetMonth, targetDay);
}

function localDateAt(timeZone, timestamp) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(new Date(timestamp));
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return `${String(values.year).padStart(4, "0")}-${values.month}-${values.day}`;
}

function supportedGoogleViewRanges(analytics, now) {
  const collectionDate = localDateAt(analytics.timeZone, now);
  const endDate = addCalendarDays(collectionDate, -3);
  const twelveMonthAnchor = addCalendarDays(endDate, 1);
  const rangeByPeriod = {
    "7d": { startDate: addCalendarDays(endDate, -6), endDate },
    "30d": { startDate: addCalendarDays(endDate, -29), endDate },
    "90d": { startDate: addCalendarDays(endDate, -89), endDate },
    "12m": { startDate: addCalendarMonths(twelveMonthAnchor, -12), endDate }
  };
  const yearStart = `${collectionDate.slice(0, 4)}-01-01`;
  if (yearStart <= endDate) rangeByPeriod.ytd = { startDate: yearStart, endDate };
  if (analytics.recordedSince !== undefined && analytics.recordedSince <= endDate) {
    rangeByPeriod.total = { startDate: analytics.recordedSince, endDate };
  }
  return ["7d", "30d", "90d", "12m", "ytd", "total"]
    .filter((period) => Object.hasOwn(rangeByPeriod, period))
    .filter((period) => period === "total" || analytics.recordedSince === undefined ||
      rangeByPeriod[period].startDate >= analytics.recordedSince)
    .map((period) => ({ period, ...rangeByPeriod[period] }));
}

function supportedDirectoryViewRanges(analytics, now) {
  return supportedGoogleViewRanges(analytics, now);
}

function scopeFingerprint(sources) {
  const sourceSelectors = sources.map((source) => {
    if (source.id === "caylent") return { id: source.id, authorId: source.authorId, language: source.language };
    if (source.id === "simple-aws") {
      return { id: source.id, publicationId: source.publicationId, language: source.language };
    }
    if (source.id === "cloudy-things") {
      return { id: source.id, authorName: source.authorName, language: source.language };
    }
    if (source.id === "donde-aprendo-aws") return { id: source.id };
    if (source.id === "aws-for-engineers") return { id: source.id };
    return { id: source.id, authorId: source.authorId };
  }).sort((left, right) => left.id.localeCompare(right.id));
  const scope = {
    definitionVersion: 1,
    identityPolicy: ARTICLE_IDENTITY_POLICY,
    supportedLanguages: ["en", "es"],
    sources: sourceSelectors
  };
  return createHash("sha256").update(JSON.stringify(scope)).digest("hex");
}

function articleInventoryScopeFingerprint(sources, articleInventory, builderArticleDates) {
  const publications = (articleInventory?.publications ?? []).map(({ sourceId, identityTitle, title, language, publishedAt, url }) => ({
    title: identityTitle ?? normalizedTitle(title),
    language,
    publishedAt,
    sourceId,
    url
  })).sort((left, right) => JSON.stringify([
    left.title, left.language, left.publishedAt, left.sourceId, left.url
  ]).localeCompare(JSON.stringify([
    right.title, right.language, right.publishedAt, right.sourceId, right.url
  ])));
  const exclusions = (articleInventory?.exclusions ?? []).map(({ sourceId, url }) => ({ sourceId, url }))
    .sort((left, right) => `${left.sourceId}\u0000${left.url}`.localeCompare(`${right.sourceId}\u0000${right.url}`));
  const scope = {
    definitionVersion: 1,
    sourceScopeId: scopeFingerprint(sources),
    articleInventory: { publications, exclusions }
  };
  const entries = builderArticleDates instanceof Map
    ? [...builderArticleDates.entries()]
    : Array.isArray(builderArticleDates)
      ? builderArticleDates.map(({ articleId, publishedAt }) => [articleId, publishedAt])
      : null;
  if (entries !== null) {
    scope.builderArticleDates = entries
      .map(([articleId, publishedAt]) => ({ articleId, publishedAt }))
      .sort((left, right) => left.articleId.localeCompare(right.articleId));
  }
  return createHash("sha256").update(JSON.stringify(scope)).digest("hex");
}

function manualBuilderArticleViewsScopeFingerprint(source) {
  const scope = {
    definitionVersion: 2,
    family: "builderArticleViews",
    policy: "builder-center-manual-recorded-total-v1",
    source: { id: "builder-center", label: SOURCE_LABELS["builder-center"] },
    providerAuthorId: source.authorId,
    metric: "recorded-views",
    basis: "recorded-total",
    startDate: BUILDER_VIEWS_START_DATE,
    supportedLanguages: ["en", "es"]
  };
  return createHash("sha256").update(JSON.stringify(scope)).digest("hex");
}

function builderArticleViewsV1ScopeFingerprint(source) {
  const scope = {
    definitionVersion: 1,
    family: "builderArticleViews",
    policy: "builder-center-eligible-publication-views-v1",
    source: { id: "builder-center", label: SOURCE_LABELS["builder-center"] },
    providerAuthorId: source.authorId,
    metric: "viewsCount",
    basis: "recorded-total",
    startDate: BUILDER_VIEWS_START_DATE,
    supportedLanguages: ["en", "es"]
  };
  return createHash("sha256").update(JSON.stringify(scope)).digest("hex");
}

function directoryArticleViewsScopeFingerprint(analytics, period, paths) {
  const scope = {
    definitionVersion: 1,
    family: "contentReach",
    metric: "screenPageViews",
    publication: {
      id: analytics.id,
      propertyId: analytics.propertyId,
      language: analytics.language,
      hostname: analytics.hostname
    },
    paths: paths.slice().sort(),
    timeZone: analytics.timeZone,
    ...(period === "total" ? { recordedSince: analytics.recordedSince } : {})
  };
  return createHash("sha256").update(JSON.stringify(scope)).digest("hex");
}

function articleViewsScopeFingerprint(analytics, period) {
  const scope = {
    definitionVersion: 1,
    family: "articleViews",
    metric: "screenPageViews",
    publication: {
      id: analytics.id,
      propertyId: analytics.propertyId,
      language: analytics.language,
      hostname: analytics.hostname,
      articlePathPattern: analytics.articlePathPattern
    },
    timeZone: analytics.timeZone,
    ...(period === "total" ? { recordedSince: analytics.recordedSince } : {})
  };
  return createHash("sha256").update(JSON.stringify(scope)).digest("hex");
}

function reachCloudyScopeId(configuration) {
  const source = configuration.sources.find(({ id }) => id === "cloudy-things");
  return source ? scopeFingerprint([source]) : null;
}

function directoryReachSelectionScopeFingerprint(analytics, paths) {
  if (!analytics) return null;
  return createHash("sha256").update(JSON.stringify({
    definitionVersion: 1,
    propertyId: analytics.propertyId,
    hostname: analytics.hostname,
    language: analytics.language,
    timeZone: analytics.timeZone,
    paths: paths.slice().sort()
  })).digest("hex");
}

function normalizedDondeReachPath(value) {
  let parsed;
  try { parsed = new URL(value); } catch { return null; }
  if (parsed.origin !== DONDE_APRENDO_ORIGIN || !/^\/blog\/[^/]+\/$/.test(parsed.pathname)) return null;
  return parsed.pathname.replace(/\/$/, "");
}

function reachPathsFromPublications(publications) {
  const paths = new Set();
  for (const publication of publications ?? []) {
    const path = normalizedDondeReachPath(publication.url);
    if (path) {
      paths.add(path);
      paths.add(`${path}/`);
    }
  }
  return [...paths].sort();
}

function excludedReachUrls(articleInventory, sourceId) {
  return new Set((articleInventory?.exclusions ?? [])
    .filter((item) => item.sourceId === sourceId)
    .map((item) => item.url));
}

function selectedDondeReachPaths(fullPaths, articleInventory) {
  const excluded = excludedReachUrls(articleInventory, "donde-aprendo-aws");
  return fullPaths.filter((path) => !excluded.has(`${DONDE_APRENDO_ORIGIN}${path.replace(/\/$/, "")}`));
}

function reachSourceLanguages(configuration, articleInventory, groups) {
  const languages = new Map();
  for (const source of configuration.sources) {
    const defaults = source.id === "builder-center" ? ["en", "es"]
      : source.id === "donde-aprendo-aws" ? ["es"] : [source.language ?? "en"];
    languages.set(source.id, new Set(defaults));
  }
  for (const publication of articleInventory?.publications ?? []) {
    if (!languages.has(publication.sourceId)) languages.set(publication.sourceId, new Set());
    languages.get(publication.sourceId).add(publication.language);
  }
  for (const record of groups.articles?.records ?? []) {
    for (const publication of record.publications ?? []) {
      if (!languages.has(publication.sourceId)) languages.set(publication.sourceId, new Set());
      languages.get(publication.sourceId).add(record.language);
    }
  }
  return [...languages.entries()]
    .flatMap(([sourceId, sourceLanguages]) => [...sourceLanguages].map((language) => ({ sourceId, language })))
    .sort((left, right) => ARTICLE_SOURCE_ORDER.indexOf(left.sourceId) - ARTICLE_SOURCE_ORDER.indexOf(right.sourceId) ||
      left.language.localeCompare(right.language));
}

function reachReportContribution(sourceId, language, record, period, interval, limited = false) {
  const unknown = { sourceId, language, views: null };
  if (!record) return unknown;
  const { startDate, endDate, timeZone, collectedAt: observedAt } = record;
  if (period !== "total" && (!interval || startDate < interval.startDate || endDate !== interval.endDate)) {
    return { ...unknown, lastReport: { startDate, endDate, timeZone, observedAt } };
  }
  const result = {
    sourceId, language, views: record.views, basis: record.basis, observedAt, startDate, endDate, timeZone
  };
  if (limited || (interval && startDate > interval.startDate)) result.partial = true;
  if (record.qualifications?.length > 0) {
    result.partial = true;
    result.qualifications = record.qualifications.slice();
  }
  return result;
}

function reachBuilderContribution(group, language, period) {
  if (period !== "total" || group?.definitionVersion !== 2) return { sourceId: "builder-center", language, views: null };
  const views = group.views?.[language];
  if (!Number.isSafeInteger(views) || views < 0) return { sourceId: "builder-center", language, views: null };
  return { sourceId: "builder-center", language, views, basis: "manual", observedAt: group.observedAt,
    startDate: group.startDate };
}

function reachCloudyContribution(facts, configuration, language, articleInventory) {
  const unknown = { sourceId: "cloudy-things", language, views: null };
  if (!facts || facts.scopeId !== reachCloudyScopeId(configuration) || facts.complete !== true) return unknown;
  const exclusions = excludedReachUrls(articleInventory, "cloudy-things");
  let views = 0;
  let hasKnown = false;
  let hasUnknown = false;
  for (const record of facts.records) {
    if (exclusions.has(record.url)) continue;
    if (record.views === null) hasUnknown = true;
    else {
      views += record.views;
      hasKnown = true;
    }
  }
  if (!hasKnown || !Number.isSafeInteger(views)) return unknown;
  return { ...unknown, views, basis: "cumulative", observedAt: facts.observedAt, ...(hasUnknown ? { partial: true } : {}) };
}

function reachResult(period, language, interval, contributions) {
  const known = contributions.filter(({ views }) => views !== null);
  const views = known.length ? known.reduce((sum, row) => sum + row.views, 0) : null;
  const complete = known.length === contributions.length && known.every(({ partial }) => partial !== true);
  return { format: "articles", period, language, unit: "views", views,
    coverage: views === null ? "unavailable" : complete ? "complete" : "partial",
    ...(period === "total" ? {} : { interval }), contributions };
}

function makeContentReach(configuration, groups, articleInventory, facts, now) {
  const sourceLanguages = reachSourceLanguages(configuration, articleInventory, groups);
  const ranges = new Map(supportedGoogleViewRanges({ timeZone: EDITORIAL_TIME_ZONE }, now)
    .map(({ period, startDate, endDate }) => [period, { startDate, endDate }]));
  const includeBuilder = excludedReachUrls(articleInventory, "builder-center").size === 0;
  const includeSimple = excludedReachUrls(articleInventory, "simple-aws").size === 0;
  const donde = facts?.donde;
  const selectedPaths = selectedDondeReachPaths(donde?.paths ?? [], articleInventory);
  const results = [];
  for (const period of CONTENT_REACH_PERIODS) {
    const interval = ranges.get(period) ?? null;
    const contributions = sourceLanguages.map(({ sourceId, language }) => {
      if (sourceId === "simple-aws" && language === "en" && includeSimple) {
        const record = groups.articleViews?.records?.[period];
        return reachReportContribution(sourceId, language, record, period, interval);
      }
      if (sourceId === "builder-center" && includeBuilder) {
        return reachBuilderContribution(groups.builderArticleViews, language, period);
      }
      if (sourceId === "cloudy-things" && language === "en" && period === "total") {
        return reachCloudyContribution(facts?.cloudy, configuration, language, articleInventory);
      }
      if (sourceId === "donde-aprendo-aws" && language === "es" && configuration.directoryAnalytics && selectedPaths.length) {
        const report = donde.reports[period];
        const scopeId = directoryArticleViewsScopeFingerprint(configuration.directoryAnalytics, period, selectedPaths);
        if (report?.scopeId === scopeId) {
          return reachReportContribution(sourceId, language, report, period, interval, !donde.indexConfirmed);
        }
      }
      return { sourceId, language, views: null };
    });
    const english = contributions.filter(({ language }) => language === "en");
    const spanish = contributions.filter(({ language }) => language === "es");
    results.push(reachResult(period, "en", interval, english), reachResult(period, "es", interval, spanish),
      reachResult(period, "all", interval, [...english, ...spanish]));
  }
  return { definitionVersion: 1, results };
}

function reachContributionValid(value) {
  if (!isObject(value) || !ARTICLE_SOURCE_ORDER.includes(value.sourceId) ||
      !SUPPORTED_LANGUAGES.has(value.language) || !Object.hasOwn(value, "views")) return false;
  if (value.views === null) {
    if (!exactKeys(value, ["sourceId", "language", "views", ...(Object.hasOwn(value, "lastReport") ? ["lastReport"] : [])])) return false;
    if (Object.hasOwn(value, "lastReport")) {
      const last = value.lastReport;
      if (!exactKeys(last, ["startDate", "endDate", "timeZone", "observedAt"]) ||
          !isRealIsoDate(last.startDate) || !isRealIsoDate(last.endDate) || last.startDate > last.endDate ||
          !isValidIanaTimeZone(last.timeZone) || !isCanonicalCollectedAt(last.observedAt)) return false;
    }
    return true;
  }
  const dated = value.basis === "period" || value.basis === "recorded-total";
  if (!Number.isSafeInteger(value.views) || value.views < 0 ||
      !exactKeys(value, ["sourceId", "language", "views", "basis", "observedAt",
        ...(dated ? ["startDate", "endDate", "timeZone"] : value.basis === "manual" ? ["startDate"] : []),
        ...(Object.hasOwn(value, "partial") ? ["partial"] : []),
        ...(Object.hasOwn(value, "qualifications") ? ["qualifications"] : [])]) ||
      !["period", "recorded-total", "cumulative", "manual"].includes(value.basis) ||
      !isCanonicalCollectedAt(value.observedAt)) return false;
  if (dated && (!isRealIsoDate(value.startDate) || !isRealIsoDate(value.endDate) ||
      value.startDate > value.endDate || !isValidIanaTimeZone(value.timeZone))) return false;
  if (value.basis === "manual" && !isRealIsoDate(value.startDate)) return false;
  if (Object.hasOwn(value, "partial") && typeof value.partial !== "boolean") return false;
  if (Object.hasOwn(value, "qualifications")) {
    if (!Array.isArray(value.qualifications) || (value.qualifications.length > 0 && value.partial !== true) ||
        value.qualifications.some((item, index) =>
          !GOOGLE_VIEW_QUALIFICATIONS.has(item) || value.qualifications.indexOf(item) !== index)) return false;
  }
  return true;
}

function isValidContentReachGroup(group) {
  if (!exactKeys(group, ["definitionVersion", "results"]) || group.definitionVersion !== 1 ||
      !Array.isArray(group.results) || group.results.length !== 18) return false;
  const seen = new Set();
  for (const result of group.results) {
    if (!isObject(result) || !CONTENT_REACH_PERIODS.includes(result.period) ||
        !["en", "es", "all"].includes(result.language) || result.format !== "articles" || result.unit !== "views" ||
        !Object.hasOwn(result, "views") || !["complete", "partial", "unavailable"].includes(result.coverage) ||
        !Array.isArray(result.contributions)) return false;
    const key = `${result.period}/${result.language}`;
    if (seen.has(key)) return false;
    seen.add(key);
    if (result.views !== null && (!Number.isSafeInteger(result.views) || result.views < 0)) return false;
    const finite = result.period !== "total";
    if (finite) {
      if (result.interval !== null && (!isObject(result.interval) || !exactKeys(result.interval, ["startDate", "endDate"]) ||
          !isRealIsoDate(result.interval.startDate) || !isRealIsoDate(result.interval.endDate) ||
          result.interval.startDate > result.interval.endDate)) return false;
      if (result.interval === null && result.period !== "ytd") return false;
    } else if (Object.hasOwn(result, "interval")) return false;
    const expectedKeys = ["format", "period", "language", "unit", "views", "coverage", "contributions"];
    if (finite) expectedKeys.push("interval");
    if (!exactKeys(result, expectedKeys)) return false;
    const contributionIds = new Set();
    for (const contribution of result.contributions) {
      if (!reachContributionValid(contribution)) return false;
      if (result.language !== "all" && contribution.language !== result.language) return false;
      const identity = `${contribution.sourceId}/${contribution.language}`;
      if (contributionIds.has(identity)) return false;
      contributionIds.add(identity);
      if (contribution.views !== null) {
        if (finite && (contribution.basis !== "period" || !result.interval ||
            contribution.startDate < result.interval.startDate || contribution.endDate !== result.interval.endDate ||
            (contribution.startDate > result.interval.startDate && contribution.partial !== true))) return false;
        if (!finite && contribution.basis === "period") return false;
      }
    }
    const derived = reachResult(result.period, result.language, result.interval, result.contributions);
    if (result.views !== derived.views || result.coverage !== derived.coverage) return false;
  }
  return seen.size === 18;
}

function sourceSelectorsFromInput(input) {
  if (!isObject(input) || !Array.isArray(input.sources)) return null;
  const newsletter = isObject(input.newsletter) ? input.newsletter : null;
  const sources = [];
  const seen = new Set();
  for (const source of input.sources) {
    if (!isObject(source) || typeof source.id !== "string" || seen.has(source.id)) return null;
    seen.add(source.id);
    if (source.id === "simple-aws") {
      const publicationId = source.publicationId ?? newsletter?.publicationId;
      const language = source.language ?? newsletter?.language ?? "en";
      if (typeof publicationId !== "string" || publicationId === "" || !SUPPORTED_LANGUAGES.has(language)) return null;
      sources.push({ id: source.id, publicationId, language });
    } else if (source.id === "caylent") {
      if (typeof source.authorId !== "string" || typeof source.language !== "string") return null;
      sources.push({ id: source.id, authorId: source.authorId, language: source.language });
    } else if (source.id === "builder-center") {
      if (typeof source.authorId !== "string") return null;
      sources.push({ id: source.id, authorId: source.authorId });
    } else if (source.id === "cloudy-things") {
      if (typeof source.authorName !== "string" || source.language !== "en") return null;
      sources.push({ id: source.id, authorName: source.authorName, language: "en" });
    } else if (["donde-aprendo-aws", "aws-for-engineers"].includes(source.id)) {
      sources.push({ id: source.id });
    } else {
      sources.push({ id: source.id, language: source.language });
    }
  }
  return sources;
}

function normalizedAnalytics(value, expectedId, expectedLanguage) {
  if (!isObject(value) || typeof value.id !== "string" || value.id !== expectedId ||
      typeof value.propertyId !== "string" || !/^\d+$/.test(value.propertyId) ||
      value.language !== expectedLanguage || typeof value.hostname !== "string" ||
      !isValidIanaTimeZone(value.timeZone)) return null;
  return {
    id: value.id,
    propertyId: value.propertyId,
    language: value.language,
    hostname: value.hostname,
    ...(value.articlePathPattern === undefined ? {} : { articlePathPattern: value.articlePathPattern }),
    timeZone: value.timeZone,
    ...(value.recordedSince === undefined ? {} : { recordedSince: value.recordedSince })
  };
}

function currentReportCompatible(record, period, ranges) {
  if (!isObject(record) || typeof record.scopeId !== "string") return false;
  const range = ranges.get(period);
  if (!range) return false;
  return record.startDate === range.startDate && record.endDate === range.endDate;
}

function currentCompatibility(configuration, current, now) {
  const groups = current?.groups;
  if (!isObject(groups)) return false;
  const builder = configuration.sources.find(({ id }) => id === "builder-center");
  const builderGroup = groups.builderArticleViews;
  if (builderGroup && builder) {
    const acceptedBuilderScopes = new Set([
      manualBuilderArticleViewsScopeFingerprint(builder), builderArticleViewsV1ScopeFingerprint(builder)
    ]);
    if (!acceptedBuilderScopes.has(builderGroup.scopeId)) return false;
  }

  const analytics = configuration.analytics;
  const articleViews = groups.articleViews;
  if (articleViews?.records && Object.keys(articleViews.records).length > 0) {
    if (!analytics || typeof analytics.articlePathPattern !== "string") return false;
    const ranges = new Map(supportedGoogleViewRanges(analytics, now)
      .map(({ period, startDate, endDate }) => [period, { startDate, endDate }]));
    for (const [period, record] of Object.entries(articleViews.records)) {
      if (!articleViewsScopeFingerprint || record.scopeId !== articleViewsScopeFingerprint(analytics, period) ||
          !currentReportCompatible(record, period, ranges)) return false;
    }
  }

  const facts = current.articleReachFacts;
  if (groups.articles?.scopeId && (facts?.cloudy || facts?.donde?.indexConfirmed === true)) {
    const expectedArticleScope = articleInventoryScopeFingerprint(
      configuration.sources, configuration.articleInventory, configuration.builderArticleDates
    );
    if (groups.articles.scopeId !== expectedArticleScope) return false;
  }
  if (facts?.cloudy) {
    const cloudySource = configuration.sources.find(({ id }) => id === "cloudy-things");
    if (!cloudySource || facts.cloudy.scopeId !== scopeFingerprint([cloudySource])) return false;
  }
  if (facts?.donde) {
    const donde = facts.donde;
    const directory = configuration.directoryAnalytics;
    if (!directory) {
      return Object.keys(donde.reports ?? {}).length === 0;
    }
    if (donde.scopeId !== directoryReachSelectionScopeFingerprint(directory, donde.paths ?? [])) return false;
    const selectedPaths = selectedDondeReachPaths(donde.paths ?? [], configuration.articleInventory);
    const ranges = new Map(supportedDirectoryViewRanges(directory, now)
      .map(({ period, startDate, endDate }) => [period, { startDate, endDate }]));
    for (const [period, report] of Object.entries(donde.reports ?? {})) {
      if (report.scopeId !== directoryArticleViewsScopeFingerprint(directory, period, selectedPaths) ||
          !currentReportCompatible(report, period, ranges)) return false;
    }
  }
  return true;
}

function stableSerialize(value) {
  if (Array.isArray(value)) return `[${value.map(stableSerialize).join(",")}]`;
  if (!value || typeof value !== "object") return JSON.stringify(value);
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableSerialize(value[key])}`).join(",")}}`;
}

function publishedComparisonTimestamp(group, fallback) {
  const ends = new Set((group.results ?? [])
    .filter(({ period, interval }) => period !== "total" && interval && isRealIsoDate(interval.endDate))
    .map(({ interval }) => interval.endDate));
  if (ends.size !== 1) return fallback;
  const endDate = [...ends][0];
  const cutoffDate = addCalendarDays(endDate, 3);
  const timestamp = Date.parse(`${cutoffDate}T12:00:00.000Z`);
  return Number.isFinite(timestamp) ? timestamp : fallback;
}

// Returns null unless the protected selection and every available current-scope
// report can support the same projection cut. The caller owns publication IO.
function projectConfirmedContentReach(input, current, publishedContentReach, now) {
  try {
    if (!isObject(input) || input.schemaVersion !== 13 || input.definitionVersion !== 1 ||
        !isObject(current) || !isObject(publishedContentReach) || !isValidContentReachGroup(publishedContentReach)) return null;
    const sources = sourceSelectorsFromInput(input);
    if (!sources || !sources.some(({ id }) => id === "caylent") ||
        !sources.some(({ id }) => id === "builder-center")) return null;
    const articleInventory = input.articleInventory;
    if (!isObject(articleInventory) || !Array.isArray(articleInventory.publications) ||
        !Array.isArray(articleInventory.exclusions)) return null;
    const configuration = {
      schemaVersion: input.schemaVersion,
      sources,
      articleInventory,
      analytics: input.analytics === undefined ? undefined
        : normalizedAnalytics(input.analytics, "simple-aws", "en"),
      directoryAnalytics: input.directoryAnalytics === undefined ? undefined
        : normalizedAnalytics(input.directoryAnalytics, "donde-aprendo-aws", "es")
    };
    configuration.builderArticleDates = input.builderArticleDates;
    if (input.analytics !== undefined && !configuration.analytics) return null;
    if (input.directoryAnalytics !== undefined && !configuration.directoryAnalytics) return null;
    const timestamp = now instanceof Date
      ? now.getTime()
      : typeof now === "number" || typeof now === "string" ? Date.parse(now) : NaN;
    if (!Number.isFinite(timestamp)) return null;
    const comparisonTimestamp = publishedComparisonTimestamp(publishedContentReach, timestamp);
    if (!currentCompatibility(configuration, current, comparisonTimestamp)) return null;
    const groups = current.groups;
    const projection = makeContentReach(configuration, groups, articleInventory, current.articleReachFacts,
      comparisonTimestamp);
    if (!isValidContentReachGroup(projection)) return null;
    const status = stableSerialize(projection) === stableSerialize(publishedContentReach) ? "up-to-date" : "pending";
    return { projection, compatible: true, verified: true, status };
  } catch {
    return null;
  }
}

module.exports = {
  addCalendarDays,
  addCalendarMonths,
  articleInventoryScopeFingerprint,
  articleViewsScopeFingerprint,
  builderArticleViewsV1ScopeFingerprint,
  directoryArticleViewsScopeFingerprint,
  directoryReachSelectionScopeFingerprint,
  excludedReachUrls,
  formatIsoDate,
  isValidContentReachGroup,
  localDateAt,
  makeContentReach,
  manualBuilderArticleViewsScopeFingerprint,
  normalizedDondeReachPath,
  projectConfirmedContentReach,
  reachCloudyScopeId,
  reachPathsFromPublications,
  scopeFingerprint,
  selectedDondeReachPaths,
  supportedDirectoryViewRanges,
  supportedGoogleViewRanges
};
