const { createHash } = require("node:crypto");
const { BUILDER_VIEWS_START_DATE, attendanceDeliveryCompatible, canonicalTimeZone, calendarDateInTimeZone,
  contentObservationDateCompatible, isAttendanceDelivery } = require("./audience-owner-inputs.cjs");
const { YOUTUBE_ID_PATTERN, RECORDING_LANGUAGES, RECORDING_SCOPES } = require("./audience-reach-selector.cjs");

const CONTENT_REACH_PERIODS = Object.freeze(["total", "7d", "30d", "90d", "12m", "ytd"]);
const SUPPORTED_LANGUAGES = new Set(["en", "es"]);
const REACH_LANGUAGES = ["en", "es", "all"];
const CONTRIBUTION_LANGUAGES = ["en", "es", "unassigned"];
const REACH_UNITS = Object.freeze({
  all: "views-and-attendances",
  articles: "views",
  recordings: "views",
  attendance: "attendances"
});
const ORDER_PRODUCTS = new Set([
  "payhip-reading-lists", "payhip-deploying", "payhip-aws-simple", "payhip-nodejs", "payhip-jargon"
]);

function reachUnit(format, period, hasOrders) {
  if (hasOrders) {
    if (format === "all") return "views-attendances-and-orders";
    if (format === "orders") return "orders";
  }
  return REACH_UNITS[format];
}

const ARTICLE_IDENTITY_POLICY = "title-language-v1";
const ARTICLE_SOURCE_ORDER = Object.freeze([
  "caylent", "builder-center", "simple-aws", "cloudy-things", "donde-aprendo-aws",
  "aws-for-engineers", "dev-community", "linkedin-articles", "spainclouds", "hackernoon"
]);
const MANUAL_ARTICLE_SOURCES = new Set(ARTICLE_SOURCE_ORDER.filter((source) => source !== "builder-center"));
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
const DONDE_APRENDO_ORIGIN = "https://dondeaprendoaws.com";
const AWS_FOR_ENGINEERS_SOURCE = "aws-for-engineers";
const AWS_FOR_ENGINEERS_ORIGIN = "https://awsforengineers.com";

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
  return canonicalTimeZone(value) !== null;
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
  return calendarDateInTimeZone(timestamp, timeZone);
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
      rangeByPeriod[period].endDate >= analytics.recordedSince)
    .map((period) => {
      const range = rangeByPeriod[period];
      const startDate = period !== "total" && analytics.recordedSince !== undefined
        ? range.startDate < analytics.recordedSince ? analytics.recordedSince : range.startDate
        : range.startDate;
      return { period, startDate, endDate: range.endDate };
    });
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

function normalizedDondeReachPath(value, origin = DONDE_APRENDO_ORIGIN) {
  let parsed;
  try { parsed = new URL(value); } catch { return null; }
  const pathPattern = origin === DONDE_APRENDO_ORIGIN ? /^\/blog\/[^/]+\/$/ : /^\/blog\/[^/]+\/?$/;
  if (parsed.origin !== origin || !pathPattern.test(parsed.pathname)) return null;
  return parsed.pathname.replace(/\/$/, "");
}

function cloudyReachPaths(publications) {
  const paths = new Set();
  for (const row of publications) {
    if (row.sourceId !== "cloudy-things" || !URL.canParse(row.url)) continue;
    const url = new URL(row.url);
    if (url.origin !== "https://blog.guilleojeda.com" || !/^\/[^/]+\/?$/u.test(url.pathname)) continue;
    const path = url.pathname.replace(/\/$/u, "");
    paths.add(path);
    paths.add(path + "/");
  }
  return [...paths].sort();
}

function reachPathsFromPublications(publications, origin = DONDE_APRENDO_ORIGIN) {
  const paths = new Set();
  for (const publication of publications ?? []) {
    const path = normalizedDondeReachPath(publication.url, origin);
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

function awsForEngineersAnalytics(configuration) {
  const selector = configuration.audienceHistory?.[AWS_FOR_ENGINEERS_SOURCE]?.ga4;
  // Query the entire verified GA4 history for the current article paths in
  // one request. Private daily reports keep their original collection dates.
  return selector && normalizedAnalytics({ ...selector, id: AWS_FOR_ENGINEERS_SOURCE, language: "en",
    recordedSince: selector.backfillSince ?? selector.recordedSince }, AWS_FOR_ENGINEERS_SOURCE, "en");
}

function awsForEngineersReachPaths(publications) {
  return reachPathsFromPublications(publications, AWS_FOR_ENGINEERS_ORIGIN);
}

function selectedAwsForEngineersReachPaths(fullPaths, articleInventory) {
  const excluded = excludedReachUrls(articleInventory, AWS_FOR_ENGINEERS_SOURCE);
  return fullPaths.filter((path) => !excluded.has(`${AWS_FOR_ENGINEERS_ORIGIN}${path.replace(/\/$/, "")}`));
}

function contentPerformanceSelectedRows(ownerInput, sourceId, language) {
  const value = ownerInput?.status === "read" ? ownerInput.value
    : ownerInput?.observations && ownerInput?.publicSelection ? ownerInput : null;
  if (!value) return [];
  const selectedIds = new Set(Array.isArray(value.publicSelection.contentPerformance)
    ? value.publicSelection.contentPerformance : []);
  return (value.observations ?? []).filter((row) => selectedIds.has(row.id) &&
    row.metric === "content-performance" && row.measure === "article-views" &&
    row.sourceId === sourceId && row.language === language && contentObservationDateCompatible(row));
}

// The first element is the count on startDate. Only a complete, reconciled
// series can answer a question about part of a measured interval.
function dailySlice(row, interval) {
  const { dailyValues, startDate, endDate } = row;
  if (!interval || !Array.isArray(dailyValues) || !isRealIsoDate(startDate) || !isRealIsoDate(endDate) ||
      startDate > interval.endDate || endDate < interval.startDate ||
      addCalendarDays(startDate, dailyValues.length - 1) !== endDate ||
      !dailyValues.every(knownCount) || dailyValues.reduce((sum, n) => sum + n, 0) !== row.value) return null;
  const start = startDate < interval.startDate ? interval.startDate : startDate;
  const end = endDate > interval.endDate ? interval.endDate : endDate;
  const offset = (day) => (Date.parse(day) - Date.parse(startDate)) / 86400000;
  const value = dailyValues.slice(offset(start), offset(end) + 1).reduce((sum, n) => sum + n, 0);
  return { startDate: start, endDate: end, value };
}

function contentPerformanceContribution(ownerInput, articleInventory, sourceId, language, period, interval) {
  if (!MANUAL_ARTICLE_SOURCES.has(sourceId)) return null;
  const selected = contentPerformanceSelectedRows(ownerInput, sourceId, language);
  if (!selected.length) return null;
  const excluded = excludedReachUrls(articleInventory, sourceId);
  const publications = (articleInventory?.publications ?? []).filter((publication) => isObject(publication) &&
    publication.sourceId === sourceId && (publication.language === language ||
      selected.some((row) => row.publicationId && row.publicationId === publication.id)) &&
    typeof publication.url === "string" && publication.url !== "" && !excluded.has(publication.url));
  const subjectKey = (publication) => publication.id ?? publication.url;
  const byContent = new Map();
  for (const row of selected) {
    const publication = publications.find((publication) => row.publicationId
      ? publication.id === row.publicationId : publication.url === row.contentId && publication.language === language);
    if (!publication) continue;
    const key = subjectKey(publication);
    const current = byContent.get(key) ?? [];
    current.push(row);
    byContent.set(key, current);
  }
  const compareRows = (left, right) =>
    Number(right.coverage === "complete") - Number(left.coverage === "complete") ||
    right.observedAt.localeCompare(left.observedAt) || right.endDate.localeCompare(left.endDate) ||
    right.startDate.localeCompare(left.startDate) || left.id.localeCompare(right.id);
  const overlaps = (left, right) => left.startDate <= right.endDate && right.startDate <= left.endDate;
  const reportScope = (row) => JSON.stringify([
    row.scopeId ?? row.provenance?.scopeId ?? null,
    row.source,
    canonicalTimeZone(row.timeZone) ?? row.timeZone
  ]);
  const candidateRows = publications.map((publication) => {
    let candidates = (byContent.get(subjectKey(publication)) ?? [])
      .filter((row) => row.startDate !== null && row.endDate !== null);
    if (period !== "total") {
      candidates = candidates.flatMap((row) => {
        if (!interval) return [];
        if (row.startDate >= interval.startDate && row.endDate <= interval.endDate) return [row];
        const slice = dailySlice(row, interval);
        return slice ? [{ ...row, ...slice }] : [];
      });
    }
    return candidates;
  });
  const selectDisjoint = (rows) => {
    const groups = new Map();
    for (const row of rows) {
      // The entered source describes the report definition. Keep one source
      // definition and timezone together, rather than summing incompatible
      // reports just because their calendar dates do not overlap.
      const key = reportScope(row);
      const group = groups.get(key) ?? [];
      group.push(row);
      groups.set(key, group);
    }
    const selectedGroup = [...groups.entries()]
      .map(([key, group]) => ({ key, rows: group.slice().sort(compareRows) }))
      .sort((left, right) => compareRows(left.rows[0], right.rows[0]) || left.key.localeCompare(right.key))[0];
    if (!selectedGroup) return { selected: [], candidates: [], incompatibleRows: [] };
    const selected = [];
    for (const row of selectedGroup.rows) {
      if (!selected.some((prior) => overlaps(prior, row))) selected.push(row);
    }
    return {
      selected: selected.sort((left, right) => left.startDate.localeCompare(right.startDate) ||
        left.endDate.localeCompare(right.endDate) || left.id.localeCompare(right.id)),
      candidates: selectedGroup.rows,
      incompatibleRows: rows.filter((row) => reportScope(row) !== selectedGroup.key)
    };
  };
  const selections = candidateRows.map(selectDisjoint);
  const selectedByArticle = selections.map(({ selected }) => selected);
  const candidateByArticle = selections.map(({ candidates }) => candidates);
  const knownArticles = selectedByArticle.filter((rows) => rows.length > 0);
  const known = knownArticles.flat();
  if (!known.length) return { sourceId, language, views: null };
  const views = known.reduce((sum, row) => sum + row.value, 0);
  if (!Number.isSafeInteger(views)) return { sourceId, language, views: null };
  const coversRange = (rows, rangeStart, rangeEnd) => {
    if (!rows.length || !rangeStart || !rangeEnd) return false;
    let nextDate = rangeStart;
    for (const row of rows) {
      if (row.startDate > nextDate) return false;
      if (row.endDate >= nextDate) {
        if (row.endDate >= rangeEnd) return true;
        nextDate = addCalendarDays(row.endDate, 1);
      }
    }
    return false;
  };
  const candidateBounds = (rows) => ({
    startDate: rows.map((row) => row.startDate).sort()[0],
    endDate: rows.map((row) => row.endDate).sort().at(-1)
  });
  const hasCoverageGap = (rows, candidates) => {
    if (period !== "total") return !coversRange(rows, interval?.startDate, interval?.endDate);
    const bounds = candidateBounds(candidates);
    return !coversRange(rows, bounds.startDate, bounds.endDate);
  };
  const windowsByZone = new Map();
  for (const row of known) {
    const canonicalZone = canonicalTimeZone(row.timeZone) ?? row.timeZone;
    const windows = windowsByZone.get(canonicalZone) ?? [];
    windows.push({ startDate: row.startDate, endDate: row.endDate, timeZone: row.timeZone });
    windowsByZone.set(canonicalZone, windows);
  }
  const windows = [...windowsByZone.values()].flatMap((values) => {
    const merged = [];
    for (const window of values.sort((left, right) => left.startDate.localeCompare(right.startDate) ||
      left.endDate.localeCompare(right.endDate))) {
      const prior = merged.at(-1);
      if (prior && window.startDate <= addCalendarDays(prior.endDate, 1)) {
        if (window.endDate > prior.endDate) prior.endDate = window.endDate;
      } else {
        merged.push({ ...window });
      }
    }
    return merged;
  }).sort((left, right) => left.startDate.localeCompare(right.startDate) ||
    left.endDate.localeCompare(right.endDate) || left.timeZone.localeCompare(right.timeZone));
  const mixedTimeZones = windowsByZone.size > 1;
  const incompatibleScopeGap = selections.some(({ selected, incompatibleRows }) => {
    if (!selected.length) return false;
    const selectedStart = selected.map((row) => row.startDate).sort()[0];
    const selectedEnd = selected.map((row) => row.endDate).sort().at(-1);
    return incompatibleRows.some((row) => row.startDate < selectedStart || row.endDate > selectedEnd);
  });
  const partial = knownArticles.length !== publications.length || known.some((row) => row.coverage !== "complete") ||
    selectedByArticle.some((rows, index) => rows.length > 0 && hasCoverageGap(rows, candidateByArticle[index])) ||
    incompatibleScopeGap ||
    period !== "total" && mixedTimeZones;
  const dateFields = windows.length === 1
    ? { startDate: windows[0].startDate, endDate: windows[0].endDate, timeZone: windows[0].timeZone }
    : { windows };
  return {
    sourceId, language, views,
    basis: period === "total" ? "recorded-total" : "period",
    observedAt: known.map((row) => row.observedAt).sort().at(-1),
    ...dateFields,
    ...(partial ? { partial: true } : {})
  };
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

function reachBuilderContribution(group, language, period, retained) {
  if (period !== "total" || group?.definitionVersion !== 2) return { sourceId: "builder-center", language, views: null };
  const views = group.views?.[language];
  if (!Number.isSafeInteger(views) || views < 0) return { sourceId: "builder-center", language, views: null };
  return { sourceId: "builder-center", language, views, basis: "manual", observedAt: group.observedAt,
    startDate: group.startDate, ...(retained ? { partial: true } : {}) };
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
  // Public article reach is an admitted-source subtotal, not the private
  // full-population quantity. A known zero therefore remains a useful value
  // when another admitted source is still unknown; the outer coverage records
  // that the subtotal is partial. The private calculator deliberately treats
  // zero plus null as unknown because its population entitlement differs.
  const views = known.length ? known.reduce((sum, row) => sum + row.views, 0) : null;
  const complete = known.length === contributions.length && known.every(({ partial }) => !partial);
  return { format: "articles", period, language, unit: "views", views,
    coverage: views === null ? "unavailable" : complete ? "complete" : "partial",
    ...(period === "total" ? {} : { interval }), contributions };
}

function makeContentReach(configuration, groups, articleInventory, facts, now, options = {}) {
  const counterHistory = options.counterHistory ?? facts?.counterHistory;
  const sourceLanguages = reachSourceLanguages(configuration, articleInventory, groups);
  const selectionInventory = withConfirmedArticleDestinations(configuration, groups.articles, articleInventory);
  const ranges = new Map(supportedGoogleViewRanges({ timeZone: EDITORIAL_TIME_ZONE }, now)
    .map(({ period, startDate, endDate }) => [period, { startDate, endDate }]));
  const includeBuilder = excludedReachUrls(articleInventory, "builder-center").size === 0;
  const includeSimple = excludedReachUrls(articleInventory, "simple-aws").size === 0;
  const donde = facts?.donde;
  const selectedPaths = selectedDondeReachPaths(donde?.paths ?? [], articleInventory);
  const engineers = facts?.awsForEngineers;
  const engineersAnalytics = awsForEngineersAnalytics(configuration);
  const engineersPaths = selectedAwsForEngineersReachPaths(engineers?.paths ?? [], articleInventory);
  const results = [];
  for (const period of CONTENT_REACH_PERIODS) {
    const interval = ranges.get(period) ?? null;
    const contributions = sourceLanguages.map(({ sourceId, language }) => {
      const manual = () => contentPerformanceContribution(options.ownerInput, selectionInventory, sourceId, language, period, interval);
      if (sourceId === "simple-aws" && language === "en" && includeSimple) {
        const record = groups.articleViews?.records?.[period];
        const automatic = reachReportContribution(sourceId, language, record, period, interval);
        if (automatic.views !== null) return automatic;
        return manual() ?? automatic;
      }
      if (sourceId === "builder-center" && includeBuilder) {
        if (period === "total") return reachBuilderContribution(groups.builderArticleViews, language, period, options.builderRetained);
        const historical = historicalArticleContribution(counterHistory, articleInventory, sourceId, language, interval);
        return historical.views !== null ? historical : { sourceId, language, views: null };
      }
      if (sourceId === "cloudy-things" && language === "en" && period === "total") {
        const automatic = reachCloudyContribution(facts?.cloudy, configuration, language, articleInventory);
        if (automatic.views !== null) return automatic;
        return manual() ?? automatic;
      }
      if (sourceId === "cloudy-things" && language === "en") {
        const report = facts?.cloudyAnalytics?.reports?.[period];
        if (report) {
          const automatic = reachReportContribution(sourceId, language, report, period, interval);
          if (automatic.views !== null) return automatic;
        }
        const historical = historicalArticleContribution(counterHistory, articleInventory, sourceId, language, interval);
        if (historical.views !== null) return historical;
        return manual() ?? { sourceId, language, views: null };
      }
      if (sourceId === "donde-aprendo-aws" && language === "es" && configuration.directoryAnalytics && selectedPaths.length) {
        const report = donde.reports[period];
        const scopeId = directoryArticleViewsScopeFingerprint(configuration.directoryAnalytics, period, selectedPaths);
        if (report?.scopeId === scopeId) {
          const automatic = reachReportContribution(sourceId, language, report, period, interval, !donde.indexConfirmed);
          if (automatic.views !== null) return automatic;
          return manual() ?? automatic;
        }
      }
      if (sourceId === AWS_FOR_ENGINEERS_SOURCE && language === "en" && engineersAnalytics && engineersPaths.length) {
        const report = engineers.reports[period];
        if (report?.scopeId === directoryArticleViewsScopeFingerprint(engineersAnalytics, period, engineersPaths)) {
          const automatic = reachReportContribution(sourceId, language, report, period, interval, !engineers.indexConfirmed);
          return automatic.views !== null ? automatic : manual() ?? automatic;
        }
      }
      if (period !== "total") {
        const historical = historicalArticleContribution(counterHistory, articleInventory, sourceId, language, interval);
        if (historical.views !== null) return historical;
      }
      return manual() ?? { sourceId, language, views: null };
    });
    const english = contributions.filter(({ language }) => language === "en");
    const spanish = contributions.filter(({ language }) => language === "es");
    results.push(reachResult(period, "en", interval, english), reachResult(period, "es", interval, spanish),
      reachResult(period, "all", interval, [...english, ...spanish]));
  }
  return configuration.audienceReach
    ? makeRecordedReach(configuration, results, { ...options, counterHistory })
    : { definitionVersion: 1, results };
}

function builderPairValid(group, scopeId) {
  return exactKeys(group, ["definitionVersion", "basis", "provenance", "observedAt", "scopeId", "source", "startDate", "views"]) &&
    group.definitionVersion === 2 && group.basis === "recorded-total" && group.provenance === "manual" &&
    group.scopeId === scopeId && group.startDate === BUILDER_VIEWS_START_DATE && isCanonicalCollectedAt(group.observedAt) &&
    group.observedAt.slice(0, 10) >= group.startDate &&
    exactKeys(group.source, ["id", "label"]) && group.source.id === "builder-center" &&
    group.source.label === SOURCE_LABELS["builder-center"] && exactKeys(group.views, ["all", "en", "es"]) &&
    Object.values(group.views).every(knownCount) && group.views.en + group.views.es === group.views.all;
}

function projectPrivateBuilder(configuration, ownerInput, publishedGroups) {
  const source = configuration.sources.find(({ id }) => id === "builder-center");
  const result = { group: undefined, retained: false };
  if (!source || excludedReachUrls(configuration.articleInventory, "builder-center").size) return result;
  const scopeId = manualBuilderArticleViewsScopeFingerprint(source);
  if (ownerInput?.status !== "read") {
    const prior = publishedGroups?.builderArticleViews;
    if (builderPairValid(prior, scopeId)) return { group: prior, retained: true };
    return result;
  }
  const input = ownerInput.value;
  const record = input.observations.find(({ id }) => id === input.publicSelection.builderArticleViews);
  if (!record || record.metric !== "builder-article-views" || record.scopeId !== scopeId) return result;
  const { en, es } = record.views;
  const group = {
    definitionVersion: 2, basis: "recorded-total", provenance: "manual",
    observedAt: record.observedAt, scopeId, source: { id: "builder-center", label: SOURCE_LABELS["builder-center"] },
    startDate: record.startDate, views: { all: en + es, en, es }
  };
  return builderPairValid(group, scopeId) ? { group, retained: false } : result;
}

function knownCount(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function historyCaptureInstant(row) {
  const value = row?.observedAt;
  if (!isCanonicalCollectedAt(value)) return null;
  return Date.parse(value);
}

function historyCaptureDate(row, timeZone) {
  const instant = historyCaptureInstant(row);
  if (!Number.isFinite(instant) || !isValidIanaTimeZone(timeZone)) return null;
  return localDateAt(timeZone, instant);
}

/*
 * A cumulative counter can support a finite period only when two compatible
 * captures bracket an actually observed part of that period. This helper is
 * deliberately conservative: captures must be inside the requested period,
 * only subjects present in both captures are subtracted, and a decrease is a
 * reset or correction rather than a negative view count.
 */
function cumulativeHistoryContribution(rows, { sourceId, language, interval } = {}) {
  const unknown = { sourceId, language, views: null };
  if (!Array.isArray(rows) || !interval || !isRealIsoDate(interval.startDate) || !isRealIsoDate(interval.endDate)) {
    return unknown;
  }
  const bySubject = new Map();
  for (const row of rows) {
    if (!isObject(row) || row.sourceId !== sourceId || row.language !== language || !knownCount(row.value)) continue;
    const timeZone = row.timeZone ?? EDITORIAL_TIME_ZONE;
    const instant = historyCaptureInstant(row);
    const date = historyCaptureDate(row, timeZone);
    if (!Number.isFinite(instant) || !date || date < interval.startDate || date > interval.endDate) continue;
    const scopeKey = typeof row.scopeKey === "string" && row.scopeKey !== "" ? row.scopeKey : sourceId;
    const subject = typeof row.subjectKey === "string" && row.subjectKey !== "" ? row.subjectKey : null;
    if (!subject) continue;
    const scopes = bySubject.get(subject) ?? new Map();
    const captures = scopes.get(scopeKey) ?? [];
    captures.push({ ...row, timeZone, scopeKey, instant, date });
    scopes.set(scopeKey, captures);
    bySubject.set(subject, scopes);
  }
  const pairs = [];
  for (const [subject, scopes] of bySubject) {
    const candidates = [];
    for (const captures of scopes.values()) {
      captures.sort((left, right) => left.instant - right.instant || String(left.id ?? "").localeCompare(String(right.id ?? "")));
      const unique = [];
      const conflicts = new Set();
      for (const capture of captures) {
        const prior = unique.at(-1);
        if (prior && prior.instant === capture.instant) {
          // A repeated import of the same subject/capture is harmless only
          // when the counter agrees. Conflicting values cannot be projected.
          if (prior.value !== capture.value) conflicts.add(capture.instant);
          else continue;
        }
        unique.push(capture);
      }
      const usable = unique.filter((capture) => !conflicts.has(capture.instant));
      const inInterval = usable.filter((capture) => capture.date >= interval.startDate && capture.date <= interval.endDate);
      if (inInterval.length < 2) continue;
      // A reset invalidates the subject's period. Do not choose a later
      // baseline and silently hide the decrease.
      if (inInterval.some((capture, index) => index > 0 && capture.value < inInterval[index - 1].value)) continue;
      const firstDate = inInterval[0].date;
      const start = inInterval.filter((capture) => capture.date === firstDate).at(-1);
      const end = inInterval.at(-1);
      if (!start || !end || start.instant >= end.instant) continue;
      candidates.push({ subject, start, end });
    }
    // A subject can retain more than one compatible scope after a provider
    // migration. Select one longest comparable interval, never both.
    candidates.sort((left, right) => (right.end.instant - right.start.instant) -
      (left.end.instant - left.start.instant) || right.end.instant - left.end.instant);
    if (candidates[0]) pairs.push(candidates[0]);
  }
  if (!pairs.length) return unknown;
  const value = pairs.reduce((sum, pair) => sum + pair.end.value - pair.start.value, 0);
  if (!knownCount(value)) return unknown;
  const timeZones = new Set(pairs.map(({ end }) => end.timeZone));
  if (timeZones.size !== 1) return unknown;
  const startDate = pairs.map(({ start }) => start.date).sort()[0];
  const endDate = pairs.map(({ end }) => end.date).sort().at(-1);
  if (!startDate || !endDate || startDate > endDate) return unknown;
  const observedAt = pairs.map(({ end }) => end.observedAt).sort().at(-1);
  return {
    sourceId, language, views: value, basis: "period", observedAt,
    startDate, endDate, timeZone: [...timeZones][0],
    // Point-in-time cumulative captures never prove the full reporting
    // interval. Keep the measured window explicit and partial.
    partial: true
  };
}

function historicalArticleContribution(counterHistory, articleInventory, sourceId, language, interval) {
  const rows = counterHistory?.articles;
  if (!Array.isArray(rows)) return { sourceId, language, views: null };
  const excluded = excludedReachUrls(articleInventory, sourceId);
  const filtered = rows.filter((row) => !row.contentId || !excluded.has(row.contentId));
  return cumulativeHistoryContribution(filtered, { sourceId, language, interval });
}

function validReachWindows(windows) {
  if (!Array.isArray(windows) || windows.length === 0) return false;
  const seen = new Set();
  for (const window of windows) {
    if (!exactKeys(window, ["startDate", "endDate", "timeZone"]) ||
        !isRealIsoDate(window.startDate) || !isRealIsoDate(window.endDate) ||
        window.startDate > window.endDate || !isValidIanaTimeZone(window.timeZone)) return false;
    // Keep raw window identity for backward-compatible public snapshots.  Zone
    // aliases are equivalent only for coverage and scope comparisons below.
    const identity = `${window.startDate}/${window.endDate}/${window.timeZone}`;
    if (seen.has(identity)) return false;
    seen.add(identity);
  }
  return true;
}

function reachWindowsCoverRange(windows, rangeStart, rangeEnd) {
  if (!validReachWindows(windows) || !rangeStart || !rangeEnd ||
      new Set(windows.map(({ timeZone }) => canonicalTimeZone(timeZone) ?? timeZone)).size > 1) return false;
  let nextDate = rangeStart;
  for (const window of windows.slice().sort((left, right) =>
    left.startDate.localeCompare(right.startDate) || left.endDate.localeCompare(right.endDate) ||
    left.timeZone.localeCompare(right.timeZone))) {
    if (window.startDate > nextDate) return false;
    if (window.endDate >= nextDate) {
      if (window.endDate >= rangeEnd) return true;
      nextDate = addCalendarDays(window.endDate, 1);
    }
  }
  return false;
}

function selectedObservations(ownerInput, selection) {
  if (ownerInput?.status !== "read") return [];
  const ids = new Set(ownerInput.value.publicSelection[selection]);
  return ownerInput.value.observations.filter(({ id }) => ids.has(id));
}

function youtubeObservationCompatible(fact, selector) {
  return isObject(fact) && fact.videoId === selector.videoId && fact.scope === selector.scope &&
    fact.language === selector.language && knownCount(fact.views) && isCanonicalCollectedAt(fact.observedAt);
}

function recordingFacts(configuration, ownerInput, recordings) {
  const selectors = new Map(configuration.audienceReach.recordings.map((row) => [row.videoId, row]));
  const byId = new Map(recordings.filter((row) => {
    const selector = selectors.get(row?.videoId);
    return selector && youtubeObservationCompatible(row, selector);
  }).map((row) => [row.videoId, row]));
  for (const row of selectedObservations(ownerInput, "recordingViews")) {
    if (row.observedAt > (byId.get(row.videoId)?.observedAt ?? "")) byId.set(row.videoId, row);
  }
  return configuration.audienceReach.recordings.map((selector) => {
    const observation = byId.get(selector.videoId);
    return {
      scope: selector.scope, language: selector.language,
      deliveryIds: selector.deliveryIds, talkIds: selector.talkIds,
      ...(observation ? { value: observation.views, observedAt: observation.observedAt, partial: observation.partial === true } : { value: null })
    };
  });
}

const VIDEO_CATEGORIES = ["sessions", "other", "events"];

// Publish disjoint buckets. A single recording can cover several deliveries,
// but its cumulative counter belongs to the catalog exactly once.
function makeVideoStats(configuration, ownerInput, recordings = []) {
  const sessions = (configuration.curated?.talks ?? []).filter(isAttendanceDelivery);
  const deliveryIds = new Set(sessions.map(row => row.id));
  const talkIds = new Set(sessions.map(row => row.id.split("/")[0]));
  const languages = Object.fromEntries(CONTRIBUTION_LANGUAGES.map(language => [language,
    Object.fromEntries(VIDEO_CATEGORIES.map(key => [key, { count: 0, measured: 0, views: 0 }]))
  ]));
  let observedAt = null;
  // SQL catalog references can identify a recording without its
  // public selector. Keep those references available to other consumers.
  const publicRecordings = configuration.audienceReach.recordings.filter(row => isObject(row) &&
    typeof row.videoId === "string" && YOUTUBE_ID_PATTERN.test(row.videoId) &&
    RECORDING_LANGUAGES.has(row.language) && RECORDING_SCOPES.has(row.scope));
  const videoConfiguration = { ...configuration,
    audienceReach: { ...configuration.audienceReach, recordings: publicRecordings } };
  for (const row of recordingFacts(videoConfiguration, ownerInput, recordings)) {
    // Older protected inputs linked recordings only to the parent talk.
    const linked = row.deliveryIds
      ? row.deliveryIds.some(id => deliveryIds.has(id))
      : row.talkIds?.some(id => talkIds.has(id));
    const key = row.scope === "full-event" ? "events"
      : row.scope === "attributable" && linked ? "sessions" : "other";
    const bucket = languages[row.language][key];
    bucket.count++;
    if (row.value === null) {
      if (!bucket.measured) bucket.views = null;
      continue;
    }
    bucket.measured++;
    bucket.views = (bucket.views ?? 0) + row.value;
    if (row.partial) bucket.partial = true;
    if (!observedAt || row.observedAt < observedAt) observedAt = row.observedAt;
  }
  return { definitionVersion: 1, observedAt, languages };
}

function isValidVideoStats(group) {
  if (!exactKeys(group, ["definitionVersion", "observedAt", "languages"]) || group.definitionVersion !== 1 ||
      !exactKeys(group.languages, CONTRIBUTION_LANGUAGES)) return false;
  let count = 0, measured = 0, views = 0;
  for (const language of Object.values(group.languages)) {
    if (!exactKeys(language, VIDEO_CATEGORIES)) return false;
    for (const row of Object.values(language)) {
      if (!exactKeys(row, ["count", "measured", "views", ...(row?.partial === true ? ["partial"] : [])]) ||
          !knownCount(row.count) || !knownCount(row.measured) || row.measured > row.count ||
          (row.measured === 0 && row.partial) ||
          (row.measured ? !knownCount(row.views) : row.views !== (row.count ? null : 0))) return false;
      count += row.count;
      measured += row.measured;
      views += row.views ?? 0;
    }
  }
  return knownCount(count) && knownCount(views) &&
    (measured ? isCanonicalCollectedAt(group.observedAt) : group.observedAt === null);
}

function attendanceFacts(talks, ownerInput) {
  const eligible = talks.filter(isAttendanceDelivery);
  const deliveries = new Map(eligible.map((talk) => [talk.id, talk]));
  const observations = selectedObservations(ownerInput, "talkAttendance").flatMap((row) => {
    const targets = row.deliveryIds.map((id) => deliveries.get(id));
    if (targets.some((talk) => !attendanceDeliveryCompatible(talk, row.observedAt))) return [];
    const languages = new Set(targets.map(({ language }) => language));
    const language = languages.size === 1 && SUPPORTED_LANGUAGES.has(targets[0].language) ? targets[0].language : "unassigned";
    const dated = targets.every(({ delivery }) => delivery);
    const startDate = dated ? targets.map(({ delivery }) => delivery.earliest).sort()[0] : undefined;
    const endDate = dated ? targets.map(({ delivery }) => delivery.latest).sort().at(-1) : undefined;
    return [{ ...row, language, startDate, endDate }];
  }).sort((a, b) => Number(b.coverage === "complete") - Number(a.coverage === "complete") ||
    b.observedAt.localeCompare(a.observedAt) || a.id.localeCompare(b.id));
  // Choose one consistent set of observations before splitting it by period or language.
  // Otherwise the same delivery could contribute to mutually incompatible subtotals.
  const used = new Set();
  const selected = observations.filter((row) => {
    if (row.deliveryIds.some((id) => used.has(id))) return false;
    row.deliveryIds.forEach((id) => used.add(id));
    return true;
  });
  return { eligible, selected };
}

function recordingContribution(recordings, language, total, interval, counterHistory) {
  const rows = recordings.filter((row) => row.language === language);
  if (rows.length === 0) return null;
  const unknown = { format: "recordings", sourceId: "youtube", language, value: null };
  if (!total) {
    const historical = (counterHistory?.recordings ?? []).filter((row) => row.scope === "attributable");
    const delta = cumulativeHistoryContribution(historical, {
      sourceId: "youtube", language, interval
    });
    if (delta.views !== null) {
      return { format: "recordings", sourceId: "youtube", language, value: delta.views,
        basis: delta.basis, observedAt: delta.observedAt, startDate: delta.startDate,
        endDate: delta.endDate, timeZone: delta.timeZone, partial: true };
    }
    return unknown;
  }
  const known = rows.filter((row) => row.scope === "attributable" && knownCount(row.value));
  if (!known.length) return unknown;
  const value = known.reduce((sum, item) => sum + item.value, 0);
  if (!knownCount(value)) return unknown;
  // An attributable recording whose spoken language is still unassigned can
  // belong to either language subtotal. Keep its views in Both, but qualify a
  // known English/Spanish subtotal rather than claiming complete coverage.
  const unassignedAttributable = language !== "unassigned" && recordings.some((row) =>
    row.language === "unassigned" && row.scope === "attributable");
  return { ...unknown, value, basis: "cumulative", observedAt: known.map((row) => row.observedAt).sort()[0],
    ...(known.length < rows.length || known.some((row) => row.partial) || unassignedAttributable ? { partial: true } : {}) };
}

function attendanceContribution(attendance, language, interval, total) {
  const belongs = ({ language: item }) => (SUPPORTED_LANGUAGES.has(item) ? item : "unassigned") === language;
  const inPeriod = (row) => total || interval && row.startDate >= interval.startDate && row.endDate <= interval.endDate;
  const selected = attendance.selected.filter((row) => belongs(row) && (total ||
    interval && row.startDate >= interval.startDate && row.endDate <= interval.endDate));
  const eligible = attendance.eligible.filter((row) => belongs(row) && (total ||
    interval && (!row.delivery || row.delivery.latest >= interval.startDate && row.delivery.earliest <= interval.endDate)));
  const unassignedSelected = language !== "unassigned" && attendance.selected.some((row) =>
    row.language === "unassigned" && inPeriod(row));
  const unassignedEligible = language !== "unassigned" && attendance.eligible.some((row) =>
    !SUPPORTED_LANGUAGES.has(row.language) && (total || interval &&
      (!row.delivery || row.delivery.latest >= interval.startDate && row.delivery.earliest <= interval.endDate)));
  if (eligible.length === 0 && selected.length === 0) return null;
  const unknown = { format: "attendance", sourceId: "talk-attendance", language, value: null };
  if (!selected.length) return unknown;
  const value = selected.reduce((sum, row) => sum + row.count, 0);
  if (!knownCount(value)) return unknown;
  const visited = new Set(selected.flatMap(({ deliveryIds }) => deliveryIds));
  const dated = selected.every(({ startDate }) => startDate);
  const startDate = dated ? selected.map((row) => row.startDate).sort()[0] : undefined;
  const endDate = dated ? selected.map((row) => row.endDate).sort().at(-1) : undefined;
  // A mixed-language receipt is intentionally counted only in Both. It still
  // means a known English/Spanish subtotal could change once the receipt is
  // split, so qualify that subtotal while keeping the measured value intact.
  const unassignedPotential = unassignedSelected || unassignedEligible;
  const partial = eligible.some(({ id }) => !visited.has(id)) || selected.some((row) => row.coverage !== "complete") ||
    !dated || (!total && (startDate !== interval.startDate || endDate !== interval.endDate)) || unassignedPotential;
  return { ...unknown, value, basis: "manual", observedAt: selected.map((row) => row.observedAt).sort()[0],
    ...(dated ? { startDate, endDate, timeZone: EDITORIAL_TIME_ZONE } : {}), ...(partial ? { partial: true } : {}) };
}

function recordedResult(format, period, language, interval, contributions, hasOrders = false) {
  const known = contributions.filter(({ value }) => knownCount(value));
  const sum = known.reduce((total, row) => total + row.value, 0);
  const value = known.length && knownCount(sum) ? sum : null;
  const coverage = value === null ? "unavailable"
    : known.length === contributions.length && known.every(({ partial }) => !partial) ? "complete" : "partial";
  return { format, period, language, unit: reachUnit(format, period, hasOrders), value, coverage,
    ...(format === "articles" ? { views: value } : {}), ...(period !== "total" ? { interval } : {}), contributions };
}

function productContributions(orders, period, interval) {
  if (period === "total") return orders.filter(row => row.basis === "cumulative");
  return orders.flatMap(row => {
    if (row.basis !== "period") return [];
    const slice = dailySlice(row, interval);
    if (!slice) return [];
    const { dailyValues, ...fields } = row;
    const partial = slice.startDate !== interval.startDate || slice.endDate !== interval.endDate;
    return [{ ...fields, ...slice, ...(partial ? { partial: true } : {}) }];
  });
}

function makeRecordedReach(configuration, articleResults, options) {
  const recordings = recordingFacts(configuration, options.ownerInput, options.recordings ?? []);
  const attributable = recordings.filter(({ scope }) => scope !== "full-event");
  const attendance = attendanceFacts(options.talkFacts ?? configuration.curated?.talks ?? [], options.ownerInput);
  const results = articleResults.flatMap((article) => {
    const { language, period, interval } = article;
    const languages = language === "all" ? CONTRIBUTION_LANGUAGES : [language];
    const articleRows = article.contributions.map((row) => ({ ...row, format: "articles", value: row.views }));
    const recordingRows = languages.map((code) => recordingContribution(attributable, code, period === "total", interval,
      options.counterHistory)).filter(Boolean);
    if (period === "total") {
      recordingRows.push(...(options.socialViews ?? []).filter(item => languages.includes(item.language)));
    }
    const attendanceRows = languages.map((code) => attendanceContribution(attendance, code, interval, period === "total")).filter(Boolean);
    const products = productContributions(options.orders ?? [], period, interval);
    const hasOrders = products.length > 0;
    const orderRows = products.filter((item) => languages.includes(item.language));
    return [
      recordedResult("articles", period, language, interval, articleRows),
      recordedResult("recordings", period, language, interval, recordingRows),
      recordedResult("attendance", period, language, interval, attendanceRows),
      ...(hasOrders ? [recordedResult("orders", period, language, interval, orderRows, true)] : []),
      recordedResult("all", period, language, interval, [...articleRows, ...recordingRows, ...attendanceRows, ...orderRows], hasOrders)
    ];
  });
  const eventRecordings = CONTRIBUTION_LANGUAGES.flatMap((language) => {
    const rows = recordings.filter((row) => row.scope === "full-event" && row.language === language);
    if (!rows.length) return [];
    const known = rows.filter(({ value }) => knownCount(value));
    const sum = known.reduce((total, row) => total + row.value, 0);
    if (!known.length || !knownCount(sum)) return [{ language, views: null, coverage: "unavailable" }];
    const coverage = known.length === rows.length && known.every(({ partial }) => !partial) ? "complete" : "partial";
    return [{ language, views: sum, coverage, observedAt: known.map((row) => row.observedAt).sort()[0] }];
  });
  return { definitionVersion: 2, results, ...(eventRecordings.length ? { eventRecordings } : {}) };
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
  const hasWindows = Object.hasOwn(value, "windows");
  if (hasWindows && (!dated || !validReachWindows(value.windows) ||
      ["startDate", "endDate", "timeZone"].some((key) => Object.hasOwn(value, key)))) return false;
  if (!Number.isSafeInteger(value.views) || value.views < 0 ||
      !exactKeys(value, ["sourceId", "language", "views", "basis", "observedAt",
        ...(hasWindows ? ["windows"] : dated ? ["startDate", "endDate", "timeZone"] :
          value.basis === "manual" ? ["startDate"] : []),
        ...(Object.hasOwn(value, "partial") ? ["partial"] : []),
        ...(Object.hasOwn(value, "qualifications") ? ["qualifications"] : [])]) ||
      !["period", "recorded-total", "cumulative", "manual"].includes(value.basis) ||
      !isCanonicalCollectedAt(value.observedAt)) return false;
  if (dated && !hasWindows && (!isRealIsoDate(value.startDate) || !isRealIsoDate(value.endDate) ||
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
  if (group?.definitionVersion === 2) return isValidRecordedReach(group);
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
        const hasWindows = Object.hasOwn(contribution, "windows");
        const inInterval = hasWindows
          ? contribution.windows.every((window) => window.startDate >= result.interval?.startDate &&
            window.endDate <= result.interval?.endDate)
          : result.interval && contribution.startDate >= result.interval.startDate &&
            contribution.endDate <= result.interval.endDate;
        const coversInterval = hasWindows
          ? reachWindowsCoverRange(contribution.windows, result.interval?.startDate, result.interval?.endDate)
          : result.interval && contribution.startDate === result.interval.startDate &&
            contribution.endDate === result.interval.endDate;
        if (finite && (contribution.basis !== "period" || !result.interval || !inInterval ||
            (!coversInterval && contribution.partial !== true))) return false;
        if (!finite && contribution.basis === "period") return false;
      }
    }
    const derived = reachResult(result.period, result.language, result.interval, result.contributions);
    if (result.views !== derived.views || result.coverage !== derived.coverage) return false;
  }
  return seen.size === 18;
}

function contributionMatchesPeriod(contribution, period, interval) {
  if (contribution.value === null) return true;
  if (period === "total") return contribution.basis !== "period";
  if (!interval) return false;
  const { startDate, endDate, partial, basis } = contribution;
  const hasWindows = Object.hasOwn(contribution, "windows");
  if (hasWindows && contribution.format !== "articles") return false;
  const inInterval = hasWindows
    ? contribution.windows.every((window) => window.startDate >= interval.startDate && window.endDate <= interval.endDate)
    : startDate >= interval.startDate && endDate <= interval.endDate;
  if (!inInterval) return false;
  const coversInterval = hasWindows
    ? reachWindowsCoverRange(contribution.windows, interval.startDate, interval.endDate)
    : startDate === interval.startDate && endDate === interval.endDate;
  if (contribution.format === "articles") {
    return basis === "period" && (coversInterval || partial === true);
  }
  return Boolean((hasWindows || startDate && endDate) && (basis === "manual" || basis === "period") &&
    (partial === true || coversInterval));
}

function recordedContributionValid(row) {
  if (!isObject(row) || !CONTRIBUTION_LANGUAGES.includes(row.language)) return false;
  const { format, value, ...fields } = row;
  if (format === "articles") return fields.views === value && reachContributionValid(fields);
  if (format === "orders") {
    if (!ORDER_PRODUCTS.has(row.sourceId) || row.language !== "en" || !knownCount(value) ||
        !isCanonicalCollectedAt(row.observedAt)) return false;
    const keys = ["format", "sourceId", "language", "value", "basis", "observedAt"];
    if (row.basis === "cumulative") return exactKeys(row, keys);
    return row.basis === "period" && isRealIsoDate(row.startDate) && row.startDate <= row.endDate &&
      contentObservationDateCompatible(row) &&
      exactKeys(row, [...keys, "startDate", "endDate", "timeZone", ...(row.partial === true ? ["partial"] : [])]);
  }
  if (!["recordings", "attendance"].includes(format)) return false;
  if (format === "recordings" ? !["youtube", "instagram", "tiktok"].includes(row.sourceId)
    : row.sourceId !== "talk-attendance") return false;
  const base = ["format", "sourceId", "language", "value"];
  if (value === null) return exactKeys(row, base);
  if (!knownCount(value) || !isCanonicalCollectedAt(row.observedAt)) return false;
  const hasDates = ["startDate", "endDate", "timeZone"].some((key) => Object.hasOwn(row, key));
  if (hasDates && (!isRealIsoDate(row.startDate) || !isRealIsoDate(row.endDate) ||
      row.startDate > row.endDate || !isValidIanaTimeZone(row.timeZone))) return false;
  if (format === "attendance" && row.basis === "manual" && !hasDates && row.partial !== true) return false;
  const bases = format === "recordings" ? ["cumulative", "recorded-total", "manual", "period"] : ["manual", "recorded-total", "period"];
  return bases.includes(row.basis) && (!Object.hasOwn(row, "partial") || typeof row.partial === "boolean") &&
    exactKeys(row, [...base, "basis", "observedAt", ...(hasDates ? ["startDate", "endDate", "timeZone"] : []),
      ...(Object.hasOwn(row, "partial") ? ["partial"] : [])]);
}

function recordedEventContextValid(rows) {
  if (!Array.isArray(rows) || rows.length > CONTRIBUTION_LANGUAGES.length) return false;
  const languages = new Set();
  for (const row of rows) {
    if (!isObject(row) || !CONTRIBUTION_LANGUAGES.includes(row.language) || languages.has(row.language)) return false;
    const fields = ["language", "views", "coverage"];
    if (row.views === null) {
      if (row.coverage !== "unavailable" || !exactKeys(row, fields)) return false;
    } else if (!knownCount(row.views) || !["complete", "partial"].includes(row.coverage) ||
        !isCanonicalCollectedAt(row.observedAt) || !exactKeys(row, [...fields, "observedAt"])) return false;
    languages.add(row.language);
  }
  return true;
}

function isValidRecordedReach(group) {
  const hasContext = Object.hasOwn(group, "eventRecordings");
  if (!exactKeys(group, ["definitionVersion", "results", ...(hasContext ? ["eventRecordings"] : [])]) ||
      !Array.isArray(group.results) ||
      (hasContext && !recordedEventContextValid(group.eventRecordings))) return false;
  const rows = new Map();
  const intervals = new Map();
  const formats = Object.keys(REACH_UNITS);
  const orderPeriods = new Set(group.results.filter(row => row?.format === "orders").map(row => row.period));
  const count = CONTENT_REACH_PERIODS.length * formats.length + orderPeriods.size;
  if (group.results.length !== count * REACH_LANGUAGES.length) return false;
  for (const row of group.results) {
    if (!isObject(row)) return false;
    const { format, period, language, interval, unit, value, coverage, contributions } = row;
    const finite = period !== "total";
    if ((!formats.includes(format) && format !== "orders") || !CONTENT_REACH_PERIODS.includes(period) || !REACH_LANGUAGES.includes(language) ||
        unit !== reachUnit(format, period, orderPeriods.has(period)) || !Array.isArray(contributions) || (value !== null && !knownCount(value))) return false;
    const fields = ["format", "period", "language", "unit", "value", "coverage", "contributions"];
    if (!exactKeys(row, [...fields, ...(format === "articles" ? ["views"] : []), ...(finite ? ["interval"] : [])]) ||
        (format === "articles" && row.views !== value)) return false;
    if (finite && interval !== null && (!exactKeys(interval, ["startDate", "endDate"]) || !isRealIsoDate(interval.startDate) ||
      !isRealIsoDate(interval.endDate) || interval.startDate > interval.endDate)) return false;
    if (finite && interval === null && period !== "ytd") return false;
    if (intervals.has(period) && stableSerialize(intervals.get(period)) !== stableSerialize(interval)) return false;
    intervals.set(period, interval);
    const identities = new Set();
    const comparable = [];
    for (const item of contributions) {
      if (!recordedContributionValid(item) || (format !== "all" && item.format !== format) ||
          (language !== "all" && item.language !== language) || !contributionMatchesPeriod(item, period, interval)) return false;
      const id = `${item.format}/${item.sourceId}/${item.language}`;
      if (identities.has(id)) return false;
      identities.add(id);
      comparable.push({ language: item.language, encoded: stableSerialize(item) });
    }
    const key = `${period}/${language}/${format}`;
    if (rows.has(key)) return false;
    const expected = recordedResult(format, period, language, interval, contributions);
    if (expected.coverage !== coverage || expected.value !== value ||
        (value === null && contributions.some(({ value }) => knownCount(value)))) return false;
    rows.set(key, comparable);
  }
  const anchor = publishedComparisonTimestamp(group, NaN);
  if (!Number.isFinite(anchor)) return false;
  const expectedWindows = new Map(supportedGoogleViewRanges({ timeZone: EDITORIAL_TIME_ZONE }, anchor)
    .map(({ period, startDate, endDate }) => [period, { startDate, endDate }]));
  for (const period of CONTENT_REACH_PERIODS) {
    if (period !== "total" && stableSerialize(intervals.get(period)) !== stableSerialize(expectedWindows.get(period) ?? null)) return false;
    const periodFormats = orderPeriods.has(period) ? [...formats, "orders"] : formats;
    for (const language of REACH_LANGUAGES) {
      const key = `${period}/${language}/`;
      const independent = periodFormats.filter((format) => format !== "all").flatMap((format) => rows.get(key + format));
      if (!sameContributions(rows.get(key + "all"), independent)) return false;
    }
    for (const format of periodFormats) {
      const assigned = rows.get(`${period}/all/${format}`).filter(({ language }) => language !== "unassigned");
      const byLanguage = [...rows.get(`${period}/en/${format}`), ...rows.get(`${period}/es/${format}`)];
      if (!sameContributions(assigned, byLanguage)) return false;
    }
  }
  return true;
}

function sameContributions(left, right) {
  const ordered = (rows) => JSON.stringify(rows.map(({ encoded }) => encoded).sort());
  return ordered(left) === ordered(right);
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

function withConfirmedArticleDestinations(configuration, catalog, inventory = configuration.articleInventory) {
  const sources = sourceSelectorsFromInput(configuration);
  if (!sources || !isObject(inventory) || catalog?.definitionVersion !== 2 || !Array.isArray(catalog.records) ||
      catalog.scopeId !== articleInventoryScopeFingerprint(sources, inventory, configuration.builderArticleDates)) return inventory;
  const activeSources = new Set(sources.map(({ id }) => id));
  const exclusions = new Set((inventory.exclusions ?? []).map(({ sourceId, url }) => `${sourceId}\u0000${url}`));
  const publications = new Map((inventory.publications ?? []).map((item) => [
    `${item.sourceId}\u0000${item.url}\u0000${item.language}`, item
  ]));
  for (const record of catalog.records) {
    if (!SUPPORTED_LANGUAGES.has(record?.language) || !Array.isArray(record.publications)) continue;
    for (const publication of record.publications) {
      if (!MANUAL_ARTICLE_SOURCES.has(publication?.sourceId) || !activeSources.has(publication.sourceId) ||
          publication.emailOnly !== false || typeof publication.url !== "string" || !publication.url.startsWith("https://") ||
          exclusions.has(`${publication.sourceId}\u0000${publication.url}`)) continue;
      const { sourceId, url, title, publishedAt } = publication;
      const key = `${sourceId}\u0000${url}\u0000${record.language}`;
      if (!publications.has(key)) publications.set(key, { sourceId, url, title, publishedAt, language: record.language });
    }
  }
  return { ...inventory, publications: [...publications.values()] };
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

function currentReportComparable(configuration, record, period, ranges) {
  if (configuration.schemaVersion === 13) return currentReportCompatible(record, period, ranges);
  // A provider-free publish may carry a report from before the selected cut.
  // It remains comparable: the projection labels mismatched windows as a last report.
  return isRealIsoDate(record.startDate) && isRealIsoDate(record.endDate) && record.startDate <= record.endDate;
}

function currentCompatibility(configuration, current, now) {
  const groups = current?.groups;
  if (!isObject(groups)) return false;
  const builder = configuration.sources.find(({ id }) => id === "builder-center");
  const builderGroup = groups.builderArticleViews;
  if (configuration.schemaVersion === 13 && builderGroup && builder) {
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
      if (record.scopeId !== articleViewsScopeFingerprint(analytics, period) ||
          !currentReportComparable(configuration, record, period, ranges)) return false;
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
          !currentReportComparable(configuration, report, period, ranges)) return false;
    }
  }
  return true;
}

function stableSerialize(value) {
  if (Array.isArray(value)) return `[${value.map(stableSerialize).join(",")}]`;
  if (!value || typeof value !== "object") return JSON.stringify(value);
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableSerialize(value[key])}`).join(",")}}`;
}

function comparisonTimestamp(group, current, fallback) {
  const ends = new Set((group?.results ?? [])
    .filter(({ period, interval }) => period !== "total" && interval && isRealIsoDate(interval.endDate))
    .map(({ interval }) => interval.endDate));
  // A newer observation advances the comparison. The wall clock alone does not.
  const reportFamilies = [current.groups?.articleViews?.records, current.articleReachFacts?.donde?.reports,
    current.articleReachFacts?.awsForEngineers?.reports];
  const reportEnds = reportFamilies.flatMap((reports) => Object.entries(reports ?? {})
    .filter(([period, report]) => period !== "total" && isRealIsoDate(report?.endDate))
    .map(([, report]) => report.endDate));
  const endDate = [...ends, ...reportEnds].sort().at(-1);
  if (!endDate) return fallback;
  const cutoffDate = addCalendarDays(endDate, 3);
  const timestamp = Date.parse(`${cutoffDate}T12:00:00.000Z`);
  return Number.isFinite(timestamp) ? timestamp : fallback;
}

// Keep validation of already-published v2 snapshots independent of the
// producer's current-state comparison helper. The reader needs only the
// published group's common cutoff, while projection can also consider newer
// confirmed current reports.
function publishedComparisonTimestamp(group, fallback) {
  return comparisonTimestamp(group, { groups: {} }, fallback);
}

// Returns null unless the protected selection and every available current-scope
// report can support the same projection cut. The caller owns publication IO.
function projectConfirmedContentReach(input, current, publishedContentReach, now, { ownerInput, publishedBuilder } = {}) {
  try {
    if (!isObject(input) || ![13, 14, 15].includes(input.schemaVersion) || input.definitionVersion !== 1 ||
        !isObject(current) || (publishedContentReach && !isValidContentReachGroup(publishedContentReach))) return null;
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
      curated: input.curated,
      audienceReach: input.schemaVersion >= 14 ? input.audienceReach : undefined,
      audienceHistory: input.schemaVersion === 15 ? input.audienceHistory : undefined,
      analytics: input.analytics === undefined ? undefined
        : normalizedAnalytics(input.analytics, "simple-aws", "en"),
      directoryAnalytics: input.directoryAnalytics === undefined ? undefined
        : normalizedAnalytics(input.directoryAnalytics, "donde-aprendo-aws", "es")
    };
    configuration.builderArticleDates = input.builderArticleDates;
    if (input.analytics !== undefined && !configuration.analytics) return null;
    if (input.directoryAnalytics !== undefined && !configuration.directoryAnalytics) return null;
    const timestamp = now instanceof Date ? now.getTime() : typeof now === "number" ? now : Date.parse(now);
    if (!Number.isFinite(timestamp)) return null;
    const cut = comparisonTimestamp(publishedContentReach, current, Date.parse(current.updatedAt) || timestamp);
    if (!currentCompatibility(configuration, current, cut)) return null;
    let groups = current.groups;
    let builderChanged = false;
    if (configuration.audienceReach) {
      if (ownerInput?.status !== "read") return null;
      const { group } = projectPrivateBuilder(configuration, ownerInput);
      groups = { ...groups, builderArticleViews: group };
      builderChanged = stableSerialize(group) !== stableSerialize(publishedBuilder);
    }
    const projection = makeContentReach(configuration, groups, articleInventory, current.articleReachFacts,
      cut, { ownerInput, recordings: current.recordings, orders: current.orders, socialViews: current.socialViews });
    if (!isValidContentReachGroup(projection)) return null;
    const status = !publishedContentReach ? "unverified"
      : !builderChanged && contentReachComparisonValue(projection) === contentReachComparisonValue(publishedContentReach)
        ? "up-to-date" : "pending";
    return { projection, compatible: true, verified: true, status };
  } catch {
    return null;
  }
}

function contentReachComparisonValue(group) {
  if (group.definitionVersion !== 2) return stableSerialize(group);
  const results = group.results.map((row) => ({ ...row,
    contributions: row.contributions.map(stableSerialize).sort()
  })).map(stableSerialize).sort();
  const eventRecordings = (group.eventRecordings ?? []).map(stableSerialize).sort();
  return stableSerialize({ definitionVersion: 2, results, eventRecordings });
}

module.exports = {
  addCalendarDays,
  addCalendarMonths,
  articleInventoryScopeFingerprint,
  articleViewsScopeFingerprint,
  awsForEngineersAnalytics,
  awsForEngineersReachPaths,
  cloudyReachPaths,
  builderArticleViewsV1ScopeFingerprint,
  directoryArticleViewsScopeFingerprint,
  directoryReachSelectionScopeFingerprint,
  excludedReachUrls,
  formatIsoDate,
  isValidContentReachGroup,
  isValidVideoStats,
  makeVideoStats,
  localDateAt,
  makeContentReach,
  recordedContributionValid,
  manualBuilderArticleViewsScopeFingerprint,
  normalizedDondeReachPath,
  selectedAwsForEngineersReachPaths,
  projectConfirmedContentReach,
  projectPrivateBuilder,
  reachCloudyScopeId,
  reachPathsFromPublications,
  scopeFingerprint,
  selectedDondeReachPaths,
  supportedDirectoryViewRanges,
  supportedGoogleViewRanges,
  withConfirmedArticleDestinations,
  youtubeObservationCompatible
};
