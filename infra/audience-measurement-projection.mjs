import { createHash } from "node:crypto";
import { isEligibleCatalogRow, projectCatalog, publicArticleRows } from "./audience-catalog-public.cjs";
import { PUBLIC_FAMILIES, projectPublicSnapshot } from "./audience-measurements.cjs";
import { cloudyReachPaths, awsForEngineersAnalytics, directoryArticleViewsScopeFingerprint, selectedDondeReachPaths, selectedAwsForEngineersReachPaths,
  articleInventoryScopeFingerprint, awsForEngineersReachPaths, recordedContributionValid,
  manualBuilderArticleViewsScopeFingerprint, reachCloudyScopeId, reachPathsFromPublications } from "./audience-content-reach.cjs";
import { BUILDER_VIEWS_START_DATE } from "./audience-owner-inputs.cjs";
import { isGa4SelectorKind, sameGa4Selector } from "./audience-ga4-semantic-selector.mjs";

/*
 * Phase 3 has three deliberately separate boundaries:
 *
 *   SQL snapshot -> this module -> public JSON
 *
 * The SQL snapshot is made by readConfirmedMeasurementSnapshot in one
 * repeatable-read transaction.  The pure projector is also usable by the
 * local parity and correction tests without a database.  Neither function
 * accepts the previous public object as input.  A previous object can be a
 * comparison witness, but it is never a source of data.
 */

export { PUBLIC_FAMILIES };

const RECORD_FAMILIES = new Set([
  "articleViews", "directoryViews", "directoryOutboundClicks", "articleSearchClicks",
  "newsletterEmailOpens", "newsletterEmailVerifiedClicks"
]);
const PUBLIC_OBSERVATION_UNITS = Object.freeze({
  newsletter: new Set(["subscribers"]),
  newsletterEmailsSent: new Set(["sent"]),
  articleViews: new Set(["views"]),
  directoryViews: new Set(["views"]),
  directoryOutboundClicks: new Set(["clicks"]),
  articleSearchClicks: new Set(["clicks"]),
  newsletterEmailOpens: new Set(["opens"]),
  newsletterEmailVerifiedClicks: new Set(["clicks"])
});
const PERIODS = new Set(["7d", "30d", "90d", "12m", "ytd", "total"]);
const SUPPORTED_LANGUAGES = new Set(["en", "es"]);
const SPEAKING_KINDS = new Set(["talk", "workshop", "training", "panel", "session"]);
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
const EDITORIAL_TIME_ZONE = "America/Argentina/Cordoba";
const NEWSLETTER_PUBLICATION = Object.freeze({ id: "simple-aws", label: "Simple AWS", language: "en" });
const SQL_DEFAULT_SCHEMA = "audience_catalog";
import { summarizeQuantity } from "./audience-measurement.cjs";
// Publication reads only report headers, coverage, catalog rows, and the
// bounded observation set. Daily history belongs to the private history
// handler and must not be pulled into the public publication transaction.
const MAX_ROWS = 20_000;

function isObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function clone(value) {
  return value === undefined ? undefined : structuredClone(value);
}

function stable(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stable(value[key])}`).join(",")}}`;
}

function digest(value) {
  return createHash("sha256").update(stable(value)).digest("hex");
}

function sourceSelectionFingerprint(source) {
  return digest({ acquisition: source.acquisition, language: source.language ?? null,
    selector: source.selector ?? {} });
}

function error(code, message) {
  const result = new Error(message);
  result.code = code;
  return result;
}

function validDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function validInstant(value) {
  if (typeof value !== "string") return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}

function count(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function numberOrNull(value) {
  if (value === null || value === undefined) return null;
  const result = Number(value);
  return Number.isFinite(result) ? result : null;
}

function text(value, fallback = null) {
  return typeof value === "string" && value !== "" ? value : fallback;
}

function parseJson(value, fallback = null) {
  if (value === null || value === undefined) return fallback;
  if (typeof value === "object") return value;
  try { return JSON.parse(value); } catch { return fallback; }
}

function dateOnly(value) {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === "string") return value.slice(0, 10);
  return value;
}

function canonicalInstant(value) {
  if (value === null || value === undefined) return value;
  // RDS Data API returns timestamptz text as a bare UTC timestamp in some
  // responses.  JavaScript otherwise interprets that form in the process
  // timezone, which would shift the projection clock on the operator host.
  const sqlUtc = typeof value === "string" &&
    /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d+)?$/u.test(value)
    ? `${value.replace(" ", "T")}Z` : value;
  const parsed = new Date(sqlUtc);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toISOString();
}

function previousDay(value) {
  if (!validDate(value)) return value;
  const date = new Date(`${value}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
}

function maxInstant(values, fallback = null) {
  const valid = values.filter(validInstant).sort();
  return valid.at(-1) ?? fallback;
}

function localDateAt(timeZone, value) {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" })
    .formatToParts(new Date(value));
  const fields = Object.fromEntries(parts.map(({ type, value: part }) => [type, part]));
  return `${fields.year}-${fields.month}-${fields.day}`;
}

function effectiveObservationValue(observation) {
  if (observation?.retired === true || observation?.retiredAt) return null;
  if (observation?.correction?.set === true || observation?.correctionSet === true) {
    return numberOrNull(observation.correctedValue ?? observation.correction?.value ?? observation.value);
  }
  return numberOrNull(observation?.originalValue ?? observation?.value);
}

function reportScope(report) {
  const scope = report?.scope ?? {};
  return {
    id: text(scope.id ?? report.scopeId),
    surfaceId: text(scope.surfaceId ?? report.surfaceId),
    provider: text(scope.provider ?? report.provider),
    kind: text(scope.kind ?? scope.reportKind ?? report.reportKind ?? report.kind),
    definitionVersion: Number(scope.definitionVersion ?? report.definitionVersion ?? 1),
    timeZone: text(scope.timeZone ?? scope.timezone ?? report.timeZone, "UTC"),
    selector: isObject(scope.selector) ? scope.selector : isObject(report.selector) ? report.selector : {},
    compatibility: text(scope.compatibility ?? report.compatibility)
  };
}

function reportDate(report, key, fallback = null) {
  return dateOnly(report?.[key] ?? report?.[key === "periodStart" ? "start" : "end"] ?? fallback);
}

function selectedMap(snapshot) {
  const result = new Map();
  for (const item of snapshot.selections ?? []) {
    if (typeof item?.observationId !== "string" || typeof item?.purpose !== "string") continue;
    const purposes = result.get(item.observationId) ?? new Set();
    purposes.add(item.purpose);
    result.set(item.observationId, purposes);
  }
  const publicSelection = snapshot.publicSelection ?? snapshot.ownerInput?.value?.publicSelection;
  if (isObject(publicSelection)) {
    for (const [purpose, value] of Object.entries(publicSelection)) {
      const ids = Array.isArray(value) ? value : value ? [value] : [];
      for (const id of ids) {
        if (typeof id !== "string") continue;
        const purposes = result.get(id) ?? new Set();
        purposes.add(purpose === "builderArticleViews" ? "public-reach" : purpose);
        result.set(id, purposes);
      }
    }
  }
  return result;
}

function reportObservations(snapshot) {
  const result = [];
  for (const report of snapshot.reports ?? []) {
    const reportRows = Array.isArray(report.observations) ? report.observations : [];
    for (const observation of reportRows) result.push({ ...observation, report });
  }
  const byId = new Map(result.map((item) => [item.id, item]));
  for (const observation of snapshot.observations ?? []) {
    if (!observation || typeof observation !== "object") continue;
    if (observation.id && byId.has(observation.id)) continue;
    const report = (snapshot.reports ?? []).find((candidate) => candidate.id === observation.reportId ||
      candidate.report?.id === observation.reportId);
    result.push({ ...observation, report });
  }
  return result;
}

function reportRows(snapshot) {
  const result = [];
  for (const report of snapshot.reports ?? []) {
    for (const row of report.rows ?? []) result.push({ ...row, report });
  }
  return result;
}

function metadata(report, item = {}) {
  const scope = reportScope(report);
  const facts = isObject(report?.facts) ? report.facts : isObject(report?.qualifications?.facts) ? report.qualifications.facts : {};
  const provenance = isObject(item.provenance) ? item.provenance : {};
  const selector = isObject(scope.selector) ? scope.selector : {};
  return {
    ...facts,
    ...selector,
    ...provenance,
    scopeId: provenance.scopeId ?? item.scopeId ?? scope.id,
    // collected_at can be assigned by the SQL import transaction when the
    // captured report omitted it. The provider observation is the stable
    // measurement clock for public parity.
    collectedAt: provenance.collectedAt ?? item.collectedAt ?? item.observedAt ?? report.observedAt ?? report.collectedAt,
    observedAt: item.observedAt ?? report.observedAt,
    timeZone: provenance.timeZone ?? item.timeZone ?? report.originalTimeZone ?? scope.timeZone,
    basis: provenance.basis ?? item.basis ?? report.basis,
    startDate: provenance.startDate ?? item.startDate ?? item.periodStart ?? report.periodStart ?? report.start,
    endDate: provenance.endDate ?? item.endDate ?? item.periodEnd ?? report.periodEnd ?? report.end,
    period: provenance.period ?? item.period ?? report.sliceKey,
    qualifications: provenance.qualifications ?? item.qualifications ?? report.qualifications
  };
}

// A manual content observation can be valid for one provider definition but
// not another. Keep the complete report identity with the owner row so the
// reach projector cannot merge incompatible captures merely because they
// share a publication and timezone. The value is private projection context
// and is never copied into the public contribution object.
function observationScopeId(report, item = {}) {
  const scope = reportScope(report);
  const provenance = isObject(item.provenance) ? item.provenance : {};
  return scope.id ?? provenance.scopeId;
}

function familyFrom(report, item = {}) {
  const scope = reportScope(report);
  const meta = metadata(report, item);
  const explicit = meta.publicFamily ?? meta.family ?? item.publicFamily ?? report?.publicFamily;
  if (PUBLIC_FAMILIES.includes(explicit)) return explicit;
  // Item counters are private evidence. Cloudy contributes only through
  // the dedicated per-subject reach projection, never a period aggregate.
  if (scope.kind === "postStats" || scope.kind === "counterSnapshot") return null;
  if (scope.kind === "subscriptionStock") return "newsletter";
  const metric = String(item.metric ?? meta.metric ?? scope.kind ?? "").toLowerCase()
    .replaceAll("_", "-");
  if (metric.includes("builder") && metric.includes("view")) return "builderArticleViews";
  if (metric.includes("directory") && metric.includes("outbound")) return "directoryOutboundClicks";
  if (metric.includes("article") && metric.includes("search")) return "articleSearchClicks";
  if (metric.includes("directory") && metric.includes("view")) return "directoryViews";
  if (metric.includes("article") && metric.includes("view")) return "articleViews";
  if (metric.includes("verified") && (metric.includes("click") || metric.includes("email"))) return "newsletterEmailVerifiedClicks";
  if (metric.includes("email") && (metric.includes("open") || metric === "opens")) return "newsletterEmailOpens";
  if (metric.includes("subscriber") || metric.includes("subscription-stock")) return "newsletter";
  if (metric.includes("sent") || metric.includes("post-stat")) return "newsletterEmailsSent";
  if (metric === "traffic" || metric === "screenpageviews") {
    const source = String(scope.surfaceId ?? meta.publicationId ?? "");
    if (source === "donde-aprendo-aws" || meta.publication?.id === "donde-aprendo-aws") return "directoryViews";
    if (meta.articlePathPattern || meta.articleUrlPattern || source === "simple-aws") return "articleViews";
  }
  if (metric.includes("outbound") || metric === "clicks") return "directoryOutboundClicks";
  if (metric.includes("search")) return "articleSearchClicks";
  return null;
}

function activeSelectorFor(family, surfaceId, configuration, item = {}) {
  if (family === "articleSearchClicks") return configuration.searchConsole;
  if (["newsletter", "newsletterEmailsSent", "newsletterEmailOpens", "newsletterEmailVerifiedClicks"].includes(family)) {
    const newsletter = configuration.newsletter;
    return newsletter ? { publicationId: newsletter.publicationId, language: newsletter.language } : undefined;
  }
  if (["articleViews", "directoryViews", "directoryOutboundClicks"].includes(family)) {
    const currentState = item?.provenance?.source === "current-state" || item?.provenance?.family === family && item?.provenance?.source === "google";
    const publicSelector = family === "articleViews" && configuration.analytics?.id === surfaceId
      ? configuration.analytics
      : ["directoryViews", "directoryOutboundClicks"].includes(family) && configuration.directoryAnalytics?.id === surfaceId
        ? configuration.directoryAnalytics : undefined;
    const historySelector = configuration.audienceHistory?.[surfaceId]?.ga4;
    return currentState ? publicSelector ?? historySelector : historySelector ?? publicSelector;
  }
  if (surfaceId === "cloudy-things") {
    const source = configuration.sources.find((candidate) => candidate.id === surfaceId);
    if (!source) return undefined;
    return { ...(isObject(source.selector) ? source.selector : {}),
      ...(source.language ? { language: source.language } : {}) };
  }
  return undefined;
}

function reportUsesActiveSelector(report, family, configuration, item = {}) {
  const scope = reportScope(report);
  // Import marks a captured scope incompatible when its population no longer
  // matches the active configuration. Keep that decision authoritative for
  // every consumer, including public projection.
  if (scope.compatibility === "incompatible") return false;
  if (scope.provider === "ga4" && isGa4SelectorKind(scope.kind) && scope.definitionVersion !== 1) return false;
  const expected = activeSelectorFor(family, scope.surfaceId, configuration, item);
  if (scope.provider === "ga4" && isGa4SelectorKind(scope.kind)) {
    // GA4 scope identity is shared with History and acquisition. Compare the
    // semantic selector, including canonical time-zone equivalence, instead
    // of treating a selector as a loose set of optional fields.
    if (!expected) return false;
    // The shared comparator ignores only identity and acquisition-window
    // metadata. Keep language and every captured provider filter: they are
    // dimensions of the saved GA4 population, not presentation metadata.
    return sameGa4Selector(expected, scope.selector, {
      leftTimeZone: expected.timeZone ?? expected.timezone,
      rightTimeZone: scope.timeZone
    });
  }
  if (!expected) return true;
  const actual = scope.selector;
  if (["newsletter", "newsletterEmailsSent", "newsletterEmailOpens", "newsletterEmailVerifiedClicks"].includes(family)) {
    return actual.publicationId === expected.publicationId && actual.language === expected.language;
  }
  if (scope.surfaceId === "cloudy-things") {
    // Cloudy is not a GA4 family and therefore has no property/hostname
    // selector.  Its author and language selector still define the captured
    // population and must be compared before using a typed counter.
    return stable(actual) === stable(expected);
  }
  // A period report legitimately omits active range-only fields such as
  // recordedSince/backfillSince. Every field emitted by the captured scope
  // must still match the active selector, so a replacement property or host
  // cannot let a higher-revision historical report win. The old import path
  // marks incompatible scopes explicitly, handled above.
  const requiredKeys = family === "articleSearchClicks"
    ? ["siteUrl", "language", "articleUrlPattern"]
    : ["propertyId", "hostname"];
  if (requiredKeys.some((key) => actual[key] === undefined)) return false;
  const expectedKeys = new Set(Object.keys(expected));
  return Object.entries(actual).every(([key, value]) =>
    key === "backfillSince" && expected[key] === undefined
      ? true : expectedKeys.has(key) && stable(value) === stable(expected[key]));
}

function periodFrom(report, item = {}) {
  const meta = metadata(report, item);
  const candidate = item.period ?? item.periodKey ?? meta.period ?? report?.period ?? report?.sliceKey;
  if (typeof candidate === "string" && PERIODS.has(candidate)) return candidate;
  return null;
}

function recordValue(family, item) {
  if (family === "newsletterEmailOpens") return numberOrNull(item.opens ?? item.value ?? item.totalOpens ?? item.openCount);
  if (family === "newsletterEmailVerifiedClicks") return numberOrNull(item.clicks ?? item.value ?? item.verifiedClicks ?? item.totalVerifiedClicks);
  if (family === "directoryOutboundClicks" || family === "articleSearchClicks") {
    return numberOrNull(item.clicks ?? item.value ?? item.totalClicks);
  }
  return numberOrNull(item.views ?? item.clicks ?? item.value ?? item.observedCount ?? item.sessions);
}

function publicObservationUnitIsValid(family, observation) {
  const allowed = PUBLIC_OBSERVATION_UNITS[family];
  // Header and provider-row paths have no observation unit. Typed public
  // observations are required to carry the family unit because an absent or
  // incompatible SQL unit cannot safely be interpreted as a public value.
  return !allowed || allowed.has(observation?.unit);
}

function sourceInfo(sourceId, language = "en") {
  return { id: sourceId, label: SOURCE_LABELS[sourceId] ?? sourceId, language };
}

function publicSources(sources, family) {
  if (family === "articles") {
    const ids = [...new Set((sources ?? []).map((source) => source?.id).filter((id) => ARTICLE_SOURCE_ORDER.includes(id)))];
    ids.sort((left, right) => ARTICLE_SOURCE_ORDER.indexOf(left) - ARTICLE_SOURCE_ORDER.indexOf(right));
    return ids.map((id) => ({ id, label: SOURCE_LABELS[id] }));
  }
  return [{ id: "website-inventory", label: "Website inventory" }];
}

function summaryScope(family, facts, fallback) {
  return fallback ?? digest({ definitionVersion: 1, family, facts });
}

function curatedScope(family, facts, datedTalks) {
  const selectors = facts.map((fact) => family === "talks"
    ? { id: fact.id, kind: fact.kind, status: fact.status, language: fact.language,
      ...(datedTalks ? { delivery: fact.delivery } : {}) }
    : { id: fact.id, status: fact.status, language: fact.language })
    .sort((left, right) => left.id.localeCompare(right.id));
  const scope = { definitionVersion: 1, family,
    policy: family === "talks"
      ? datedTalks ? "delivered-speaking-inventory-v2" : "delivered-speaking-inventory-v1"
      : "published-books-inventory-v1",
    supportedLanguages: ["en", "es"], sources: [{ id: "website-inventory", label: "Website inventory" }], facts: selectors };
  return createHash("sha256").update(JSON.stringify(scope)).digest("hex");
}

function activeCatalogPublications(publications, sources) {
  const fingerprints = new Map((sources ?? []).filter((source) => source?.id)
    .map((source) => [source.id, sourceSelectionFingerprint(source)]));
  return (publications ?? []).filter((publication) => {
    const expected = fingerprints.get(publication?.sourceId);
    return expected && (publication.sourceSelection === null || publication.sourceSelection === undefined ||
      publication.sourceSelection === expected);
  });
}

function collectedAtFor(snapshot, reports, observations) {
  if (snapshot.collectedAt) return snapshot.collectedAt;
  // Inventory counters are the catalog cutoff. Provider report timestamps
  // can be later because their imports finish independently, and must not
  // move curated eligibility or catalog collectedAt forward.
  const inventoryTimes = reports.filter((report) => report?.scope?.surfaceId === "website-inventory" &&
    ["articles-count", "talks-count", "books-count"].includes(report.scope.kind))
    .map((report) => report.observedAt ?? report.collectedAt);
  if (inventoryTimes.some(validInstant)) return maxInstant(inventoryTimes);
  return maxInstant([
    ...reports.map((item) => item.observedAt ?? item.collectedAt),
    ...observations.map((item) => item.observedAt)
  ], validInstant(snapshot.now) ? snapshot.now : new Date().toISOString());
}

function curatedGroups(snapshot, catalog, collectedAt) {
  // Git-owned inventories change when a configuration is confirmed. The
  // initial load preserves the imported cutoff, later revisions own theirs.
  const editorial = validInstant(snapshot.configAppliedAt);
  if (editorial) collectedAt = snapshot.configAppliedAt;
  const references = catalog.references ?? {};
  const deliveries = Array.isArray(references.deliveries) ? references.deliveries : [];
  const talks = deliveries.length ? deliveries : Array.isArray(references.talks) ? references.talks : [];
  const books = Array.isArray(references.books) ? references.books : [];
  const cutoff = localDateAt(EDITORIAL_TIME_ZONE, collectedAt);
  const derivedTalks = talks.filter((item) => item?.status === "delivered" && SPEAKING_KINDS.has(item.kind) &&
    SUPPORTED_LANGUAGES.has(item.language) && (!item.delivery || item.delivery.earliest <= cutoff));
  const derivedBooks = books.filter((item) => item?.status === "published" && SUPPORTED_LANGUAGES.has(item.language));
  const counts = (rows) => ({ all: rows.length, en: rows.filter((item) => item.language === "en").length, es: rows.filter((item) => item.language === "es").length });
  const talksFacts = talks.map((item) => ({ id: item.id, kind: item.kind, status: item.status, language: item.language,
    ...(item.delivery === undefined ? {} : { delivery: item.delivery ? { earliest: item.delivery.earliest, latest: item.delivery.latest } : null }) }));
  const occurrences = derivedTalks.map((item) => ({ language: item.language,
    delivery: item.delivery ? { earliest: item.delivery.earliest, latest: item.delivery.latest } : null }));
  const talksGroup = {
    definitionVersion: deliveries.length ? 2 : 1,
    basis: "cumulative",
    collectedAt,
    scopeId: (editorial ? null : snapshot.groupMetadata?.talks?.scopeId) ?? curatedScope("talks", talksFacts, deliveries.length > 0),
    sources: publicSources([], "talks"),
    counts: counts(derivedTalks),
    ...(deliveries.length ? { occurrences } : {})
  };
  const booksGroup = {
    definitionVersion: 1,
    basis: "cumulative",
    collectedAt,
    scopeId: (editorial ? null : snapshot.groupMetadata?.books?.scopeId) ?? curatedScope("books", books, false),
    sources: publicSources([], "books"),
    counts: counts(derivedBooks)
  };
  return { talks: talks.length ? talksGroup : undefined, books: books.length ? booksGroup : undefined };
}

function articleGroup(snapshot, catalog, configuration, collectedAt) {
  const rows = activeCatalogPublications(catalog.publications ?? snapshot.publications, configuration.sources)
    .filter((row) => row && row.language);
  if (!rows.length) return undefined;
  // A partial refresh cannot advance the inventory beyond its oldest active source.
  const automatic = (catalog.sources ?? []).filter(source => source.acquisition === "automatic");
  const timestamps = automatic.map(source => {
    const success = catalog.lastSuccess?.[source.id];
    return success?.complete && success.selectorFingerprint === sourceSelectionFingerprint(source) ? success.at : null;
  });
  if (timestamps.length && timestamps.every(validInstant)) collectedAt = maxInstant([collectedAt, timestamps.sort()[0]]);
  const projected = projectCatalog(publicArticleRows(rows));
  const sourceIds = publicSources(catalog.sources ?? snapshot.sources, "articles");
  const computedScope = configuration?.articleInventory
    ? articleInventoryScopeFingerprint(configuration.sources, configuration.articleInventory, configuration.builderArticleDates)
    : null;
  return {
    definitionVersion: 2,
    basis: "cumulative",
    collectedAt,
    scopeId: (timestamps.some(validInstant) || validInstant(snapshot.configAppliedAt) ? null : snapshot.groupMetadata?.articles?.scopeId) ?? computedScope ?? digest({ family: "articles", sources: sourceIds, records: projected.records }),
    sources: sourceIds,
    counts: projected.counts,
    records: projected.records
  };
}

function sourcePublication(meta, family) {
  if (family === "newsletter" || family === "newsletterEmailsSent" ||
      family === "newsletterEmailOpens" || family === "newsletterEmailVerifiedClicks") {
    return { ...NEWSLETTER_PUBLICATION };
  }
  if (isObject(meta.publication)) return { ...meta.publication };
  const id = meta.publicationId ?? meta.sourceId ??
    (family === "directoryViews" || family === "directoryOutboundClicks" ? "donde-aprendo-aws" : "simple-aws");
  const language = meta.language ?? (id === "donde-aprendo-aws" ? "es" : "en");
  return { id, label: SOURCE_LABELS[id] ?? id, language };
}

function newsletterScopeId(publicationId, language = "en") {
  const scope = {
    definitionVersion: 1,
    family: "newsletter",
    policy: "beehiiv-active-subscribers-v1",
    publication: { id: "simple-aws", label: "Simple AWS", language },
    providerPublicationId: publicationId
  };
  return createHash("sha256").update(JSON.stringify(scope)).digest("hex");
}

function recordFrom(family, report, item, valueOverride = undefined) {
  const meta = metadata(report, item);
  const period = periodFrom(report, item);
  if (!period) return null;
  const value = valueOverride === undefined ? recordValue(family, item) : valueOverride;
  if (!count(value)) return null;
  const collectedAt = meta.collectedAt;
  const scopeId = meta.scopeId;
  if (!validInstant(collectedAt) || typeof scopeId !== "string" || !/^[a-f0-9]{64}$/u.test(scopeId)) return null;
  const result = {
    basis: meta.basis ?? (period === "total" ? "recorded-total" : "period"),
    collectedAt,
    scopeId,
    publication: sourcePublication(meta, family),
    timeZone: meta.timeZone ?? "UTC",
    startDate: dateOnly(item.provenance?.startDate ?? item.startDate ?? item.periodStart ?? meta.startDate),
    endDate: previousDay(dateOnly(item.provenance?.endDate ?? item.endDate ?? item.periodEnd ?? meta.endDate))
  };
  if (!validDate(result.startDate) || !validDate(result.endDate) || result.startDate > result.endDate) return null;
  const qualifications = meta.qualifications;
  if (["articleViews", "directoryViews", "directoryOutboundClicks"].includes(family)) {
    result.qualifications = Array.isArray(qualifications) ? [...new Set(qualifications)].sort() : [];
  } else if (Array.isArray(qualifications) && qualifications.length) result.qualifications = [...new Set(qualifications)].sort();
  if (family === "newsletterEmailOpens") result.opens = value;
  else if (family === "newsletterEmailVerifiedClicks" || family === "directoryOutboundClicks" || family === "articleSearchClicks") result.clicks = value;
  else result.views = value;
  return { period, result, revision: Number(report?.revision ?? item.revision ?? 0), observedAt: meta.observedAt ?? collectedAt };
}

function metricGroups(snapshot, reports, observations, configuration) {
  const grouped = new Map();
  const add = (family, item, report, valueOverride) => {
    if (!RECORD_FAMILIES.has(family)) return;
    const converted = recordFrom(family, report, item, valueOverride);
    if (!converted) return;
    const familyMap = grouped.get(family) ?? new Map();
    const previous = familyMap.get(converted.period);
    // Revisions are local to a report. A new month starts again at one.
    if (!previous || converted.observedAt > previous.observedAt ||
        converted.observedAt === previous.observedAt && converted.revision > previous.revision) familyMap.set(converted.period, converted);
    grouped.set(family, familyMap);
  };
  for (const report of reports) {
    const family = familyFrom(report);
    for (const row of report.rows ?? []) {
      const rowFamily = family ?? familyFrom(report, row);
      if (reportUsesActiveSelector(report, rowFamily, configuration, row)) add(rowFamily, row, report);
    }
  }
  for (const observation of observations) {
    if (observation.retired === true || observation.retiredAt) continue;
    if (metadata(observation.report, observation).family === "articleReachFacts") continue;
    const family = familyFrom(observation.report, observation);
    if (publicObservationUnitIsValid(family, observation) &&
        reportUsesActiveSelector(observation.report, family, configuration, observation)) {
      add(family, observation, observation.report, effectiveObservationValue(observation));
    }
  }
  return Object.fromEntries([...grouped.entries()].map(([family, records]) => [family, {
    definitionVersion: (family.startsWith("newsletterEmail") || family === "articleSearchClicks") && records.has("total") ? 2 : 1,
    records: Object.fromEntries([...records.entries()].sort(([left], [right]) => left.localeCompare(right)).map(([period, item]) => [period, item.result]))
  }]));
}

function latestReport(reports, predicate) {
  return reports.filter(predicate).sort((left, right) =>
    String(right.observedAt ?? "").localeCompare(String(left.observedAt ?? "")) ||
    Number(right.revision ?? 0) - Number(left.revision ?? 0) ||
    String(right.id ?? "").localeCompare(String(left.id ?? "")))[0] ?? null;
}

function isCounterObservation(row, metric) {
  return row.metric === metric && ["snapshot", "cumulative"].includes(row.basis);
}

function cloudyFactsFromCounterSnapshot(reports, configuration, cutoff = null) {
  const candidates = reports.filter((candidate) => candidate?.scope?.surfaceId === "cloudy-things" &&
    candidate.scope.kind === "counterSnapshot" &&
    reportUsesActiveSelector(candidate, "cloudyCounterSnapshot", configuration));
  if (!candidates.length) return null;

  const publications = new Map((configuration.articleInventory?.publications ?? [])
    .filter((row) => row?.sourceId === "cloudy-things" && typeof row.id === "string")
    .map((row) => [row.id, row]));
  const isContentUrl = (value) => {
    if (typeof value !== "string") return false;
    try {
      const url = new URL(value);
      return url.protocol === "https:" && !url.username && !url.password;
    } catch { return false; }
  };
  const captureAt = (row, report) => {
    const value = row?.asOf ?? row?.observedAt ?? report?.observedAt;
    return validInstant(value) ? value : null;
  };
  const valueOf = (row) => numberOrNull(row?.views ?? row?.value ?? row?.observedCount);
  const urlOf = (row, report) => {
    const publicationId = row?.publicationId ?? row?.provenance?.publicationId;
    const catalogUrl = publications.get(publicationId)?.url;
    const meta = metadata(report, row);
    return [catalogUrl, row?.contentId, meta.contentId, row?.subjectKey,
      row?.provenance?.contentId].find(isContentUrl) ?? null;
  };
  const bySubject = new Map();
  for (const report of candidates) {
    const typed = (report.observations ?? []).filter((row) => {
      return isCounterObservation(row, "article-views") &&
        publicObservationUnitIsValid("articleViews", { ...row, unit: row.unit === "article-views" ? "views" : row.unit });
    });
    // During the transition, an old report may still have rows but no typed
    // observations. Once a report has typed rows, those are authoritative and
    // raw provider payloads must not create a second contribution.
    const inputs = report.observations?.length ? typed : (report.rows ?? []).filter((row) =>
      typeof row?.contentId === "string" && row.contentId && valueOf(row) !== null);
    for (const row of inputs) {
      if (row.retired || row.retiredAt || row.publicationId && !publications.has(row.publicationId)) continue;
      const url = urlOf(row, report);
      const value = typed.length ? effectiveObservationValue(row) : valueOf(row);
      const observedAt = captureAt(row, report);
      if (!url || value === null || !observedAt || cutoff && observedAt > cutoff) continue;
      const subject = row.publicationId ?? row.provenance?.publicationId ?? url;
      const prior = bySubject.get(subject);
      const revision = Number(row.revision ?? report.revision ?? 0);
      if (!prior || observedAt > prior.observedAt || observedAt === prior.observedAt && revision > prior.revision) {
        bySubject.set(subject, { url, views: value, observedAt, revision,
          complete: (report.status === undefined || report.status === "complete") &&
            (row.coverage === undefined || row.coverage === "complete") });
      }
    }
  }
  if (!bySubject.size) return null;
  const selected = [...bySubject.values()];
  return {
    scopeId: reachCloudyScopeId(configuration),
    observedAt: maxInstant(selected.map((row) => row.observedAt)),
    complete: selected.every((row) => row.complete),
    records: selected.sort((left, right) => left.url.localeCompare(right.url))
      .map(({ url, views }) => ({ url, views }))
  };
}

/* Current-state article reach is imported as typed article-reach reports so
 * the public projector never needs the prior JSON. Reconstruct only the
 * narrow fact shape consumed by makeContentReach; provider rows and private
 * provenance stay in the SQL snapshot and are not serialized. */
function counterHistoryScopeKey(report, selectorOverride = undefined) {
  const scope = reportScope(report);
  return digest({ surfaceId: scope.surfaceId, provider: scope.provider, kind: scope.kind,
    definitionVersion: scope.definitionVersion, timeZone: scope.timeZone,
    selector: selectorOverride ?? scope.selector });
}

function counterHistoryFromRows(observations, selections, configuration) {
  const publications = configuration.articleInventory?.publications ?? [];
  const activePublications = new Map(publications.map(row => [row.id, row]));
  const publicationByUrl = new Map(publications.filter((row) => typeof row.url === "string")
    .map((row) => [row.url, row.id]));
  const recordingSelectorsMap = recordingSelectors(configuration);
  const selectedForPublic = (row) => {
    const selected = selections.get(row.id) ?? new Set();
    return selected.has("public-reach") || selected.has("content-performance") ||
      selected.has("builderArticleViews") || selected.has("builder-article-views");
  };
  const articleSubjectKey = (row, report) => {
    const meta = metadata(report, row);
    const contentId = [row.provenance?.contentId, meta.contentId, row.contentId, row.subjectKey]
      .find((candidate) => typeof candidate === "string" && candidate !== "");
    return { contentId, subjectKey: row.publicationId ?? publicationByUrl.get(contentId) ?? contentId };
  };
  const selectedManualSubjects = new Map();
  const selectedBuilderLanguages = new Set();
  for (const row of observations) {
    const report = row?.report;
    const scope = reportScope(report);
    if (!selectedForPublic(row)) continue;
    if (scope.surfaceId === "builder-center" && row.metric === "builder-article-views") {
      selectedBuilderLanguages.add(row.language);
    } else if (ARTICLE_SOURCE_ORDER.includes(scope.surfaceId) && scope.provider === "owner" &&
        scope.kind === "observation" && row.metric === "content-performance") {
      const subject = articleSubjectKey(row, report).subjectKey;
      if (subject) selectedManualSubjects.set(`${scope.surfaceId}\u0000${subject}`, report.observedAt ?? row.observedAt ?? row.asOf);
    }
  }
  const articles = [];
  const recordings = [];
  for (const row of observations) {
    if (!row || row.retired === true || row.retiredAt || !["snapshot", "cumulative"].includes(row.basis)) continue;
    const report = row.report;
    const scope = reportScope(report);
    const value = effectiveObservationValue(row);
    if (value === null || !count(value)) continue;
    const meta = metadata(report, row);
    const sourceId = scope.surfaceId;
    const sourceCapture = sourceId === "youtube" ? row.asOf ?? row.observedAt ?? report?.observedAt
      : scope.kind === "counterSnapshot" ? row.asOf ?? row.observedAt ?? report?.observedAt
        : report?.observedAt ?? row.observedAt ?? row.asOf;
    if (!validInstant(sourceCapture)) continue;
    const coverage = row.coverage ?? report?.status ?? "complete";
    if (sourceId === "youtube" && scope.provider === "youtube" && scope.kind === "recordings" &&
        row.metric === "recording-views" && row.unit === "views") {
      const videoId = row.recordingId ?? meta.videoId ?? row.provenance?.videoId;
      const selector = recordingSelectorsMap.get(videoId);
      if (!selector || row.provenance?.videoId && row.provenance.videoId !== videoId ||
          row.language !== null && row.language !== undefined && row.language !== selector.language || selector.scope === "full-event" ||
          row.provenance?.source !== undefined && row.provenance.source !== "youtube") continue;
      // A catalog refresh can add another video to the report selector. That
      // must not make two captures of this unchanged video incomparable.
      // The report selector may be a migrated legacyScopeId or a list of all
      // videos. Row-level provenance plus the active recording selector is the
      // comparable identity; other videos must not split this subject's scope.
      const subjectSelector = { videoId, language: selector.language, scope: selector.scope };
      recordings.push({ sourceId: "youtube", subjectKey: videoId, videoId, language: selector.language,
        scope: selector.scope, value, observedAt: sourceCapture, timeZone: scope.timeZone,
        scopeKey: counterHistoryScopeKey(report, subjectSelector), coverage });
      continue;
    }
    if (!ARTICLE_SOURCE_ORDER.includes(sourceId)) continue;
    const scopeKey = counterHistoryScopeKey(report);
    if (sourceId === "builder-center" && row.metric === "builder-article-views" && row.unit === "views") {
      const builder = configuration.sources.find((source) => source.id === "builder-center");
      const expectedScope = builder ? manualBuilderArticleViewsScopeFingerprint(builder) : null;
      const capturedScope = row.provenance?.scopeId ?? meta.scopeId ?? scope.id;
      if (!builder || capturedScope !== expectedScope || !selectedBuilderLanguages.has(row.language) ||
          !SUPPORTED_LANGUAGES.has(row.language)) continue;
      articles.push({ sourceId, subjectKey: `builder:${row.language}`, language: row.language, value,
        observedAt: sourceCapture, timeZone: scope.timeZone, scopeKey, coverage });
      continue;
    }
    const cloudy = sourceId === "cloudy-things" && row.metric === "article-views" && row.unit === "views" && scope.kind === "counterSnapshot" &&
      reportUsesActiveSelector(report, "cloudyCounterSnapshot", configuration, row);
    const manual = scope.provider === "owner" && scope.kind === "observation" &&
      row.metric === "content-performance" && row.unit === "article-views" &&
      scope.selector?.source === sourceId;
    if (!cloudy && !manual) continue;
    const { contentId, subjectKey } = articleSubjectKey(row, report);
    const selectedAt = selectedManualSubjects.get(`${sourceId}\u0000${subjectKey}`);
    if (manual && (!selectedAt || sourceCapture > selectedAt)) continue;
    const publication = activePublications.get(subjectKey);
    if (publication?.sourceId !== sourceId) continue;
    const language = row.language ?? meta.language ?? (sourceId === "cloudy-things" ? "en" : null);
    if (language !== publication.language || !SUPPORTED_LANGUAGES.has(language)) continue;
    articles.push({ sourceId, subjectKey: String(subjectKey), contentId, language, value,
      observedAt: sourceCapture, timeZone: scope.timeZone ?? EDITORIAL_TIME_ZONE, scopeKey, coverage });
  }
  return { articles, recordings };
}

function confirmedArticleReachFacts(snapshot, reports, configuration, observations, selectionsById) {
  const counterHistory = counterHistoryFromRows(observations, selectionsById, configuration);
  // An empty placeholder from an older cut is not evidence. Rebuild it from
  // typed reports so the F7 counter observations remain usable; preserve a
  // non-empty confirmed fact object supplied by the caller.
  if (isObject(snapshot.articleReachFacts) && Object.keys(snapshot.articleReachFacts)
    .some((key) => key !== "definitionVersion")) {
    return { ...clone(snapshot.articleReachFacts), counterHistory };
  }
  const inventory = configuration.articleInventory;
  const publications = inventory?.publications ?? [];
  const dondePaths = reachPathsFromPublications(publications.filter(row => row.sourceId === "donde-aprendo-aws"));
  const engineersPaths = awsForEngineersReachPaths(publications.filter(row => row.sourceId === "aws-for-engineers"));
  const selections = {
    cloudyAnalytics: [configuration.audienceHistory?.["cloudy-things"]?.articleAnalytics, cloudyReachPaths(publications)],
    donde: [configuration.directoryAnalytics, selectedDondeReachPaths(dondePaths, inventory)],
    awsForEngineers: [awsForEngineersAnalytics(configuration), selectedAwsForEngineersReachPaths(engineersPaths, inventory)]
  };
  const facts = {};
  const publicationPaths = Array.isArray(snapshot.catalog?.publicationPaths)
    ? snapshot.catalog.publicationPaths : Array.isArray(snapshot.publicationPaths) ? snapshot.publicationPaths : [];
  const isContentUrl = (value) => {
    if (typeof value !== "string") return false;
    try { const url = new URL(value); return ["https:", "http:"].includes(url.protocol) && !url.username && !url.password; }
    catch { return false; }
  };
  const historicalContentId = (row, report, meta) => {
    const explicit = [meta.contentId, row.contentId, row.subjectKey].find(isContentUrl);
    if (explicit) return explicit;
    // A current catalog URL is not evidence for an older measurement. A
    // path can recover an old destination only when its dated ownership
    // record carries a historical URL witness.
    const publicationId = row.publicationId ?? meta.publicationId;
    if (!publicationId) return null;
    const day = meta.startDate ?? row.periodStart ?? report.periodStart;
    const end = meta.endDate ?? row.periodEnd ?? report.periodEnd;
    const paths = publicationPaths.filter((candidate) => candidate.publicationId === publicationId &&
      candidate.surfaceId === reportScope(report).surfaceId &&
      typeof candidate.validStart === "string" && typeof candidate.validEnd === "string" &&
      typeof day === "string" && day >= candidate.validStart && day < candidate.validEnd &&
      (typeof end !== "string" || end <= candidate.validEnd) && (!row.path || candidate.path === row.path));
    const witnesses = new Set(paths.map((path) => path.provenance?.url ?? path.provenance?.canonicalUrl ?? path.provenance?.destination).filter(isContentUrl));
    return witnesses.size === 1 ? [...witnesses][0] : null;
  };
  const sourceName = (sourceId) => sourceId === "cloudy-things" ? "cloudy"
    : sourceId === "donde-aprendo-aws" ? "donde"
      : sourceId === "aws-for-engineers" ? "awsForEngineers" : null;
  for (const report of reports) {
    if (reportScope(report).kind !== "article-reach") continue;
    const sourceId = reportScope(report).surfaceId;
    const name = sourceId === "cloudy-things" && reportScope(report).provider === "ga4"
      ? "cloudyAnalytics" : sourceName(sourceId);
    if (name === "cloudyAnalytics" && (!selections[name][0] || !selections[name][1].length || report.sliceKey === "total")) continue;
    if (!name) continue;
    const reportScopeId = metadata(report, report.observations?.[0] ?? {}).scopeId ?? reportScope(report).id;
    const entry = facts[name] ?? (facts[name] = { scopeId: reportScopeId, observedAt: report.observedAt,
      complete: report.status === "complete", records: [], reports: {} });
    entry.scopeId ??= reportScopeId;
    entry.observedAt = maxInstant([entry.observedAt, report.observedAt], entry.observedAt);
    if (report.status !== "complete") entry.complete = false;
    const period = report.sliceKey;
    const rows = report.observations ?? [];
    const currentRows = rows.filter((row) => {
      const meta = metadata(report, row);
      return meta.family === "articleReachFacts" && (period === "current" || meta.period === "current") &&
        publicObservationUnitIsValid("articleViews", row) &&
        historicalContentId(row, report, meta);
    });
    if (currentRows.length) {
      entry.records.push(...currentRows.map((row) => {
        const meta = metadata(report, row);
        const url = historicalContentId(row, report, meta);
        return { url,
          views: effectiveObservationValue(row) };
      }).filter((row) => row.url));
    } else if (period && period !== "current") {
      const row = rows.find((candidate) => metadata(report, candidate).family === "articleReachFacts" &&
        publicObservationUnitIsValid("articleViews", candidate));
      if (row) {
        const meta = metadata(report, row);
        const scopeId = meta.scopeId ?? reportScope(report).id;
        const [selector, paths] = selections[name] ?? [];
        if (selector && directoryArticleViewsScopeFingerprint(selector, period, paths) !== scopeId) continue;
        const observedAt = row.observedAt ?? report.observedAt;
        if (entry.reports[period]?.observedAt >= observedAt) continue;
        entry.reports[period] = {
          scopeId, observedAt,
          collectedAt: meta.collectedAt ?? report.collectedAt,
          basis: meta.basis ?? report.basis,
          views: effectiveObservationValue(row),
          startDate: meta.startDate ?? row.periodStart ?? report.periodStart,
          endDate: previousDay(meta.endDate ?? row.periodEnd ?? report.periodEnd),
          timeZone: meta.timeZone ?? reportScope(report).timeZone,
          qualifications: Array.isArray(meta.qualifications) ? meta.qualifications : []
        };
      }
    }
  }
  // An explicit snapshot cutoff is authoritative when present.  Most SQL
  // snapshots omit it and are already repeatable-read cuts, so in that case
  // the newest valid capture per Cloudy subject is selected below.
  const counterFacts = cloudyFactsFromCounterSnapshot(reports, configuration,
    validInstant(snapshot.collectedAt) ? snapshot.collectedAt : null);
  if (counterFacts && (!facts.cloudy || counterFacts.observedAt >= facts.cloudy.observedAt)) {
    facts.cloudy = counterFacts;
  }
  if (facts.donde) {
    facts.donde.paths = dondePaths;
    facts.donde.indexConfirmed = facts.donde.paths.length > 0;
  }
  if (facts.awsForEngineers) {
    facts.awsForEngineers.paths = engineersPaths;
    facts.awsForEngineers.indexConfirmed = facts.awsForEngineers.paths.length > 0;
  }
  return Object.keys(facts).length ? { definitionVersion: 1, ...facts, counterHistory } :
    (counterHistory.articles.length || counterHistory.recordings.length ? { definitionVersion: 1, counterHistory } : {});
}

function ownerObservationUnitIsValid(observation, metric, meta) {
  const unit = typeof observation.unit === "string" ? observation.unit.toLowerCase() : "";
  if (metric.includes("builder") && metric.includes("view")) return unit === "views";
  if (observation.recordingId || metric.includes("recording") || metric.includes("youtube")) return unit === "views";
  if (Array.isArray(observation.deliveryIds) && observation.deliveryIds.length > 0 ||
      observation.deliveryId || metric.includes("attendance")) return unit === "attendee" || unit === "attendees";
  if (metric.includes("content") || observation.contentId || meta.measure) {
    const measure = String(observation.measure ?? meta.measure ?? "").toLowerCase();
    // SQL keeps the owner measure in unit. Older imports did not retain the
    // top-level measure field, so article-views is the only unambiguous
    // measure we can recover from unit alone. Do not let an unrelated unit
    // such as USD become a public view contribution.
    return measure !== "" && (unit === measure || measure === "article-views" && unit === "views") ||
      measure === "" && (unit === "article-views" || unit === "views");
  }
  return false;
}

function recordingSelectors(configuration) {
  return new Map((configuration?.audienceReach?.recordings ?? [])
    .filter((recording) => typeof recording?.videoId === "string" && recording.videoId)
    .map((recording) => [recording.videoId, recording]));
}

function automatedRecordingObservation(observation, configuration, selectors) {
  const report = observation?.report;
  const scope = reportScope(report);
  if (scope.surfaceId !== "youtube" || scope.provider !== "youtube" || scope.kind !== "recordings") return false;
  const meta = metadata(report, observation);
  const videoId = observation.recordingId ?? meta.videoId ?? observation.provenance?.videoId;
  const selector = selectors.get(videoId);
  if (!selector || !ownerObservationUnitIsValid(observation, String(observation.metric ?? "").toLowerCase(), meta)) return false;
  // A recordings report has one provider row per configured video. Its
  // legacy report scope may no longer hash to the active catalog (for
  // example, after adding videos), but row-level provenance still identifies
  // the automated source and must not be discarded as a manual selection.
  if (observation.provenance?.source !== undefined && observation.provenance.source !== "youtube") return false;
  if (observation.provenance?.videoId !== undefined && observation.provenance.videoId !== videoId) return false;
  return true;
}

// One piece can have a different counter on each platform. The post key
// identifies the counter, while the catalog recording fixes scope and language.
function selectedSocialViews(observations, selections, selectors) {
  const latest = new Map();
  for (const row of observations) {
    if (row.metric !== "social-video-views" || !selections.get(row.id)?.has(row.metric)) continue;
    const scope = reportScope(row.report ?? {});
    const { surfaceId } = scope;
    const recording = selectors.get(row.recordingId);
    const value = effectiveObservationValue(row);
    if (!["instagram", "tiktok"].includes(surfaceId) || scope.kind !== "observation" ||
        scope.provider !== "owner" || scope.definitionVersion !== 1 || scope.selector.source !== surfaceId ||
        scope.selector.metric !== row.metric || row.unit !== "views" || row.basis !== "cumulative" ||
        !row.subjectKey || recording?.scope !== "attributable" || recording.language !== row.language ||
        !validInstant(row.observedAt) || !count(value)) continue;
    const key = surfaceId + "/" + row.subjectKey;
    const previous = latest.get(key);
    if (!previous || row.observedAt > previous.observedAt ||
        row.observedAt === previous.observedAt && row.id > previous.id) {
      latest.set(key, { ...row, sourceId: surfaceId, value });
    }
  }
  const groups = new Map();
  for (const { sourceId, language, observedAt, value, coverage } of latest.values()) {
    const key = sourceId + "/" + language;
    const group = groups.get(key) ?? { format: "recordings", sourceId, language, observedAt, basis: "cumulative", value: 0 };
    group.value += value;
    if (observedAt < group.observedAt) group.observedAt = observedAt;
    if (coverage !== "complete") group.partial = true;
    groups.set(key, group);
  }
  return [...groups.values()].sort((a, b) => a.sourceId.localeCompare(b.sourceId) || a.language.localeCompare(b.language));
}

// Select the latest lifetime counter and the latest explicitly dated
// series independently. A lifetime counter alone cannot establish timing.
function selectedProductOrders(observations, selections) {
  const latest = new Map();
  for (const row of observations) {
    if (row.metric !== "product-orders" || !selections.get(row.id)?.has("product-orders")) continue;
    const scope = reportScope(row.report ?? {});
    if (scope.provider !== "owner" || scope.kind !== "observation" || scope.surfaceId !== "books" ||
        scope.selector.source !== "payhip" || scope.selector.metric !== row.metric || scope.definitionVersion !== 1 ||
        row.unit !== "orders" || row.retired || row.retiredAt) continue;
    const item = { format: "orders", sourceId: row.subjectKey, language: row.language,
      value: effectiveObservationValue(row), basis: row.basis, observedAt: row.observedAt };
    if (item.basis === "period") {
      if (row.coverage !== "complete" || !Array.isArray(row.provenance?.dailyValues)) continue;
      item.startDate = row.periodStart;
      item.endDate = previousDay(row.periodEnd);
      item.timeZone = scope.timeZone;
    }
    if (!recordedContributionValid(item)) continue;
    if (item.basis === "period") item.dailyValues = row.provenance.dailyValues;
    const key = item.sourceId + "/" + item.basis;
    const previous = latest.get(key);
    if (!previous || item.observedAt > previous.observedAt) latest.set(key, item);
  }
  return [...latest.values()].sort((a, b) => a.sourceId.localeCompare(b.sourceId));
}

function selectedObservationRows(snapshot, observations, selections, configuration) {
  const publicationsById = new Map(activeCatalogPublications(
    snapshot.catalog?.publications ?? snapshot.publications ?? [], configuration.sources
  ).map((row) => [row.id, applyPublicationOverrides(row)]));
  const selectors = recordingSelectors(configuration);
  const selected = () => observations.filter((observation) => {
    const purposes = selections.get(observation.id) ?? new Set();
    return ["public-reach", "content-performance", "recording-views", "talk-attendance", "builderArticleViews", "builder-article-views"]
      .some((purpose) => purposes.has(purpose));
  });
  const ownerRows = [];
  const selectedRows = [];
  const selectedIds = new Set();
  for (const observation of [...selected(), ...observations.filter((item) =>
    automatedRecordingObservation(item, configuration, selectors))]) {
    if (observation.metric === "social-video-views" || observation?.id && selectedIds.has(observation.id)) continue;
    if (observation?.id) selectedIds.add(observation.id);
    selectedRows.push(observation);
  }
  const builderRows = new Map();
  const builderSource = configuration?.sources?.find((source) => source?.id === "builder-center");
  const builderScopeId = builderSource ? manualBuilderArticleViewsScopeFingerprint(builderSource) : null;
  for (const observation of selectedRows) {
    const metric = String(observation.metric ?? "").toLowerCase();
    if (!metric.includes("builder") || !metric.includes("view")) continue;
    const meta = metadata(observation.report, observation);
    if (!builderScopeId || meta.scopeId !== builderScopeId || !ownerObservationUnitIsValid(observation, metric, meta)) continue;
    const baseId = observation.provenance?.observationId ?? String(observation.id).replace(/:(?:en|es)$/u, "");
    const rows = builderRows.get(baseId) ?? [];
    rows.push(observation);
    builderRows.set(baseId, rows);
  }
  for (const [id, rows] of builderRows) {
    const views = { en: null, es: null };
    for (const row of rows) if (SUPPORTED_LANGUAGES.has(row.language)) views[row.language] = effectiveObservationValue(row);
    if (!count(views.en) || !count(views.es)) continue;
    const first = rows[0];
    const meta = metadata(first.report, first);
    ownerRows.push({ id, metric: "builder-article-views", scopeId: meta.scopeId,
      observedAt: maxInstant(rows.map((row) => row.observedAt), first.observedAt),
      startDate: meta.startDate ?? first.periodStart ?? BUILDER_VIEWS_START_DATE,
      views, provenance: "manual" });
  }
  for (const observation of selectedRows) {
    const value = effectiveObservationValue(observation);
    if (value === null) continue;
    const meta = metadata(observation.report, observation);
    const metric = String(observation.metric ?? "").toLowerCase();
    if (metric.includes("builder") && metric.includes("view")) {
      continue;
    } else if (!ownerObservationUnitIsValid(observation, metric, meta)) {
      continue;
    } else if (observation.recordingId || metric.includes("recording") || metric.includes("youtube")) {
      const videoId = observation.recordingId ?? meta.videoId ?? observation.provenance?.videoId;
      if (!selectors.has(videoId)) continue;
      ownerRows.push({ id: observation.id, metric: "recording-views", videoId,
        views: value, observedAt: observation.observedAt, language: observation.language ?? meta.language ?? "unassigned",
        scope: meta.scope ?? "attributable", ...(observation.coverage !== "complete" ? { partial: true } : {}) });
    } else if (Array.isArray(observation.deliveryIds) && observation.deliveryIds.length > 0 ||
        observation.deliveryId || metric.includes("attendance")) {
      const deliveryIds = observation.deliveryIds ?? (observation.deliveryId ? [observation.deliveryId] : []);
      ownerRows.push({ id: observation.id, metric: "talk-attendance", deliveryIds, count: value,
        observedAt: observation.observedAt, source: "confirmed SQL observation", evidence: "confirmed SQL observation",
        coverage: observation.coverage ?? "complete" });
    } else if (metric.includes("content") || observation.contentId || meta.measure) {
      const publication = observation.publicationId ? publicationsById.get(observation.publicationId) : null;
      if (observation.publicationId && (!publication || !isEligibleCatalogRow(publication) || !publication.url)) continue;
      const sourceId = meta.sourceId ?? observation.sourceId ?? observation.report?.scope?.surfaceId;
      if (publication && publication.sourceId !== sourceId) continue;
      ownerRows.push({ id: observation.id, metric: "content-performance",
        sourceId,
        ...(publication ? { publicationId: publication.id } : {}),
        // This URL is the canonical projector's lookup key. The stored
        // observation and its original measured URL remain unchanged.
        contentId: publication?.url ?? meta.contentId ?? observation.contentId ?? observation.subjectKey,
        measure: meta.measure ?? observation.measure ?? "article-views", language: observation.language ?? meta.language,
        ...(observation.basis === "period" && observation.coverage === "complete" &&
          Array.isArray(observation.provenance?.dailyValues) ? { dailyValues: observation.provenance.dailyValues } : {}),
        value, startDate: dateOnly(observation.startDate ?? observation.periodStart),
        // Owner captures keep the inclusive endDate alongside the normalized
        // exclusive periodEnd.  Prefer that original boundary when present;
        // otherwise convert SQL's exclusive periodEnd back to an inclusive
        // date for the shared owner-input contract.
        endDate: dateOnly(observation.endDate ?? previousDay(dateOnly(observation.periodEnd))),
        timeZone: observation.timeZone ?? meta.timeZone ?? EDITORIAL_TIME_ZONE, observedAt: observation.observedAt,
        scopeId: observationScopeId(observation.report, observation),
        source: observation.provenance?.source ?? observation.source ?? "confirmed SQL observation",
        evidence: observation.provenance?.evidence ?? observation.evidence ?? "confirmed SQL observation",
        coverage: observation.coverage ?? "complete" });
    }
  }
  return ownerRows;
}

function publicSelectionArray(selections, purpose) {
  return [...selections.entries()].filter(([, values]) => values.has(purpose) ||
    purpose === "public-reach" && (values.has("content-performance") || values.has("recording-views") ||
      values.has("talk-attendance") || values.has("builderArticleViews") || values.has("builder-article-views"))).map(([id]) => id);
}

function buildConfiguration(snapshot, catalog) {
  const references = catalog.references ?? {};
  // Phase 2 catalog artifacts used a top-level measurement value; the SQL
  // catalog stores the same value as references.measurement[0].  Accept both
  // at this adapter boundary so the canonical projector sees one contract.
  const measurementReferences = [
    ...(Array.isArray(references.measurement) ? references.measurement : []),
    ...(isObject(catalog.measurement) ? [catalog.measurement] : [])
  ];
  const persisted = measurementReferences.find((item) => item?.id === "settings" || item?.referenceId === "settings") ?? measurementReferences[0] ?? {};
  const persistedConfiguration = isObject(persisted.configuration) ? persisted.configuration
    : isObject(persisted.input) ? persisted.input : {
      ...persisted,
      ...(isObject(persisted.selectors) ? persisted.selectors : {})
    };
  const given = isObject(snapshot.configuration) ? snapshot.configuration : persistedConfiguration;
  const deliveries = Array.isArray(references.deliveries) ? references.deliveries : [];
  const talks = deliveries.length ? deliveries : references.talks ?? [];
  const configuredSources = given.sources ?? catalog.sources ?? snapshot.sources ?? [];
  const publications = activeCatalogPublications(
    catalog.publications ?? snapshot.publications ?? given.articleInventory?.publications ?? [],
    configuredSources
  );
  const authoritativeCatalog = Array.isArray(catalog.publications) || Array.isArray(snapshot.publications);
  const exclusionUrls = (row) => {
    const urls = new Set(typeof row.url === "string" ? [row.url] : []);
    // Cloudy's current discovery identifies a post by its original URL.
    // Automatic counters retain that identity after an editorial URL edit.
    if (row.sourceId === "cloudy-things" && typeof row.providerId === "string") {
      try {
        const original = new URL(row.providerId);
        if (original.origin === "https://blog.guilleojeda.com" && !original.username && !original.password) urls.add(row.providerId);
      } catch { /* A provider identifier is not necessarily a URL. */ }
    }
    return [...urls].map((url) => ({ sourceId: row.sourceId, url }));
  };
  // The catalog can retain historical rows that are not public inventory
  // candidates (for example Medium copies without a language).  The
  // canonical reach projector uses inventory languages as sort keys, so pass
  // only the same supported-language population used by projectCatalog.
  const articleInventory = authoritativeCatalog ? {
    publications: publications.map(applyPublicationOverrides).filter((row) =>
      ARTICLE_SOURCE_ORDER.includes(row?.sourceId) && isEligibleCatalogRow(row)),
    exclusions: publications.map(applyPublicationOverrides).filter((row) => !isEligibleCatalogRow(row))
      .filter((row) => ARTICLE_SOURCE_ORDER.includes(row?.sourceId)).flatMap(exclusionUrls)
  } : given.articleInventory ?? catalog.articleInventory ?? { publications: [], exclusions: [] };
  return {
    schemaVersion: given.schemaVersion ?? snapshot.schemaVersion ?? 15,
    // Keep non-public catalog sources (currently the legacy Medium source)
    // out of the canonical reach input.  They are valid catalog metadata but
    // have no public reach contribution family and would create an invalid
    // contribution identity in the shared projector.
    sources: configuredSources.filter((source) => ARTICLE_SOURCE_ORDER.includes(source?.id))
      .map((source) => ({ ...source, ...(isObject(source?.selector) ? source.selector : {}) })),
    articleInventory,
    curated: { ...(given.curated ?? {}), talks },
    audienceReach: given.audienceReach ?? (Array.isArray(references.recordings)
      ? { builderAuthority: "private", recordings: references.recordings }
      : undefined),
    audienceHistory: given.audienceHistory,
    newsletter: given.newsletter,
    analytics: given.analytics,
    directoryAnalytics: given.directoryAnalytics,
    searchConsole: given.searchConsole
  };
}

function buildConfirmedPublicSnapshotInput(snapshot) {
  if (!isObject(snapshot)) throw error("INVALID_MEASUREMENT_SNAPSHOT", "confirmed measurement snapshot is required");
  const catalog = snapshot.catalog ?? {};
  const reports = Array.isArray(snapshot.reports) ? snapshot.reports : [];
  const observations = reportObservations(snapshot);
  const selections = selectedMap(snapshot);
  const collectedAt = collectedAtFor(snapshot, reports, observations);
  const configuration = buildConfiguration(snapshot, catalog);
  const inventoryMetadata = {};
  for (const report of reports) {
    if (report?.scope?.surfaceId !== "website-inventory") continue;
    const family = { "articles-count": "articles", "talks-count": "talks", "books-count": "books" }[report.scope.kind];
    if (family && !inventoryMetadata[family]) {
      inventoryMetadata[family] = { scopeId: metadata(report, report.observations?.[0] ?? {}).scopeId ?? report.scope.id };
    }
  }
  const groupSnapshot = { ...snapshot, groupMetadata: { ...(snapshot.groupMetadata ?? {}), ...inventoryMetadata } };
  const groups = {};
  const articles = articleGroup(groupSnapshot, catalog, configuration, collectedAt);
  if (articles) groups.articles = articles;
  const curated = curatedGroups(groupSnapshot, catalog, collectedAt);
  if (curated.talks) groups.talks = curated.talks;
  if (curated.books) groups.books = curated.books;
  const recordGroups = metricGroups(snapshot, reports, observations, configuration);
  for (const family of RECORD_FAMILIES) if (recordGroups[family]) groups[family] = recordGroups[family];

  // A date-only stock count is effective on its source day. Do not turn
  // the later import time into a new capture or invent a provider timestamp.
  const captureKey = (row) => row.asOf ??
    (row.metric === "newsletter-subscribers" ? row.periodStart : null) ?? row.observedAt ?? "";
  const scalar = (family, key) => {
    const candidates = observations.filter((item) => familyFrom(item.report, item) === family &&
      (item.report?.scope?.kind !== "subscriptionStock" ||
        isCounterObservation(item, "newsletter-subscribers") && !["partial", "unknown"].includes(item.coverage) &&
        (!validInstant(snapshot.collectedAt) || captureKey(item) <= snapshot.collectedAt)) &&
      publicObservationUnitIsValid(family, item) &&
      reportUsesActiveSelector(item.report, family, configuration, item) &&
      !item.retired && !item.retiredAt && effectiveObservationValue(item) !== null).sort((left, right) =>
      // A stock observation is a snapshot, so its provider `asOf` instant is
      // the quantity clock.  Import time and SQL revision only break ties and
      // must not let a late-arriving older saldo replace a newer one.
      captureKey(right).localeCompare(captureKey(left)) ||
      String(right.observedAt ?? "").localeCompare(String(left.observedAt ?? "")) ||
      Number(right.revision ?? 0) - Number(left.revision ?? 0));
    let item = candidates[0] ?? null;
    let report = item?.report ?? null;
    let meta = item ? metadata(report, item) : null;
    let value = item ? effectiveObservationValue(item) : null;
    let stockRow = null;
    let stockReport = null;
    if (family === "newsletter") {
      stockReport = latestReport(reports, (candidate) => candidate?.scope?.surfaceId === "simple-aws" &&
        candidate.scope.kind === "subscriptionStock" && !candidate.observations?.length &&
        reportUsesActiveSelector(candidate, family, configuration) &&
        (!configuration.newsletter ||
          candidate.scope.selector?.publicationId === configuration.newsletter.publicationId &&
          candidate.scope.selector?.language === configuration.newsletter.language));
      stockRow = stockReport?.rows?.slice().sort((left, right) =>
        String(right.asOf ?? right.observedAt ?? right.date ?? "").localeCompare(String(left.asOf ?? left.observedAt ?? left.date ?? "")) ||
        String(right.date ?? "").localeCompare(String(left.date ?? "")))[0] ?? null;
      const stockTime = stockRow?.asOf ?? stockRow?.observedAt ?? stockReport?.observedAt;
      if (stockRow && Number.isSafeInteger(stockRow.activeSubscriptions) &&
          (!item || String(stockTime ?? "") >= captureKey(item))) {
        report = stockReport;
        meta = metadata(report, stockRow);
        value = stockRow.activeSubscriptions;
        item = stockRow;
      }
    }
    if (value === null || value === undefined) return;
    const publication = sourcePublication(meta, family);
    const newsletterSelector = configuration.newsletter ?? reportScope(report).selector ?? stockReport?.scope?.selector ?? {};
    const scopeId = family === "newsletter"
      ? newsletterScopeId(meta.publicationId ?? newsletterSelector.publicationId,
        meta.language ?? newsletterSelector.language ?? "en")
      : meta.scopeId ?? reportScope(report).id;
    groups[family] = {
      definitionVersion: 1,
      basis: family === "newsletter" ? "current" : "cumulative",
      collectedAt: meta.collectedAt ?? collectedAt,
      scopeId: scopeId ?? digest({ family, publication }),
      publication,
      [key]: value
    };
  };
  scalar("newsletter", "subscribers");
  scalar("newsletterEmailsSent", "sent");

  const ownerRows = selectedObservationRows(snapshot, observations, selections, configuration);
  const recordingSelectorMap = recordingSelectors(configuration);
  for (const row of ownerRows) if (row.metric === "recording-views") {
    const selector = recordingSelectorMap.get(row.videoId);
    if (selector) {
      row.scope = selector.scope;
      row.language = selector.language;
    }
  }
  const ownerInput = {
      status: "read",
      value: {
        schemaVersion: 1,
        observations: ownerRows,
        publicSelection: {
          // SQL selections target the validated language children (id:en and
          // id:es), while selectedObservationRows has already paired those
          // children into the base public owner record.
          builderArticleViews: ownerRows.find((item) => item.metric === "builder-article-views")?.id ?? null,
          contentPerformance: [...selections.entries()].filter(([, values]) => values.has("content-performance") || values.has("public-reach"))
            .map(([id]) => id).filter((id) => ownerRows.some((row) => row.id === id && row.metric === "content-performance")),
          recordingViews: [...selections.entries()].filter(([, values]) => values.has("recording-views") || values.has("public-reach"))
            .map(([id]) => id).filter((id) => ownerRows.some((row) => row.id === id && row.metric === "recording-views")),
          talkAttendance: [...selections.entries()].filter(([, values]) => values.has("talk-attendance") || values.has("public-reach"))
            .map(([id]) => id).filter((id) => ownerRows.some((row) => row.id === id && row.metric === "talk-attendance"))
        }
      }
    };
  const recordingsByVideo = new Map();
  for (const row of ownerRows.filter((item) => item.metric === "recording-views")) {
    const previous = recordingsByVideo.get(row.videoId);
    if (!previous || String(row.observedAt ?? "") > String(previous.observedAt ?? "") ||
        String(row.observedAt ?? "") === String(previous.observedAt ?? "") && String(row.id ?? "") > String(previous.id ?? "")) {
      recordingsByVideo.set(row.videoId, row);
    }
  }
  const recordings = [...recordingsByVideo.values()].map((row) => ({
    videoId: row.videoId, scope: row.scope, language: row.language, views: row.views, observedAt: row.observedAt,
    ...(row.partial ? { partial: true } : {})
  }));
  const orderedGroups = {};
  for (const family of PUBLIC_FAMILIES) if (groups[family] !== undefined) orderedGroups[family] = groups[family];
  return {
    ...snapshot,
    configuration,
    groups: orderedGroups,
    articleInventory: configuration.articleInventory,
    articleReachFacts: confirmedArticleReachFacts(snapshot, reports, configuration, observations, selections),
    ownerInput,
    recordings,
    orders: selectedProductOrders(observations, selections),
    socialViews: selectedSocialViews(observations, selections, recordingSelectorMap),
    groupMetadata: { ...(snapshot.groupMetadata ?? {}), ...inventoryMetadata }
  };
}

export function projectConfirmedMeasurementSnapshot(snapshot, { now = new Date() } = {}) {
  return projectPublicSnapshot(buildConfirmedPublicSnapshotInput(snapshot), { now });
}

// Short aliases keep the boundary discoverable to the CLI and publisher while
// retaining the explicit name for callers that need to distinguish it from a
// legacy S3/public projection.
export const projectConfirmedPublicSnapshot = projectConfirmedMeasurementSnapshot;
export const projectMeasurementSnapshot = projectConfirmedMeasurementSnapshot;
export const buildConfirmedPublicSnapshot = buildConfirmedPublicSnapshotInput;
export const readConfirmed = readConfirmedMeasurementSnapshot;

function awsValue(value) {
  if (value === null || value === undefined) return { isNull: true };
  if (typeof value === "boolean") return { booleanValue: value };
  if (typeof value === "number" && Number.isSafeInteger(value)) return { longValue: value };
  if (typeof value === "number") return { doubleValue: value };
  return { stringValue: String(value) };
}

function parameter(name, value) { return { name, value: awsValue(value) }; }

function cell(value) {
  if (!value || value.isNull) return null;
  if (value.stringValue !== undefined) return value.stringValue;
  if (value.longValue !== undefined) return Number(value.longValue);
  if (value.doubleValue !== undefined) return Number(value.doubleValue);
  if (value.booleanValue !== undefined) return value.booleanValue;
  return value.blobValue ?? null;
}

function rowsOf(result) {
  return (result?.records ?? []).map((row) => row.map(cell));
}

function quoteIdentifier(value) {
  if (typeof value !== "string" || !/^[a-z_][a-z0-9_]{0,62}$/u.test(value)) throw error("INVALID_SCHEMA", "invalid SQL schema");
  return `"${value}"`;
}

async function sql(dataApi, transactionId, statement, values = []) {
  const result = await dataApi("ExecuteStatement", {
    transactionId, sql: statement, parameters: values, includeResultMetadata: false
  });
  const resultRows = rowsOf(result);
  if (resultRows.length > MAX_ROWS) throw error("MEASUREMENT_RESULT_TOO_LARGE", "measurement snapshot exceeds the bounded read limit");
  return resultRows;
}

// Larger metadata batches leave time for S3 readback after SQL commits.
async function sqlPaged(dataApi, transactionId, statement, values = []) {
  const pageSize = 256;
  const result = [];
  for (let offset = 0; ; offset += pageSize) {
    const page = await sql(dataApi, transactionId, `${statement} LIMIT ${pageSize} OFFSET ${offset}`, values);
    result.push(...page);
    if (page.length < pageSize) return result;
  }
}

function readStateRow(row) {
  return { configRevision: row?.[0] ?? null, dataRevision: Number(row?.[1] ?? 0), measurementRevision: Number(row?.[2] ?? 0), updatedAt: canonicalInstant(row?.[3] ?? null) };
}

function mapCatalogPublication(row) {
  return { id: row[0], sourceId: row[1], providerId: row[2], title: row[3], language: row[4], publishedAt: row[5], url: row[6],
    channel: row[7], presence: row[8], policy: row[9], policyReason: row[10], sourceSelection: row[11],
    titleOverrideSet: Boolean(row[12]), titleOverride: row[13], languageOverrideSet: Boolean(row[14]), languageOverride: row[15],
    publishedAtOverrideSet: Boolean(row[16]), publishedAtOverride: row[17], urlOverrideSet: Boolean(row[18]), urlOverride: row[19] };
}

function applyPublicationOverrides(row) {
  return { ...row,
    title: row.titleOverrideSet ? row.titleOverride : row.title,
    language: row.languageOverrideSet ? row.languageOverride : row.language,
    publishedAt: row.publishedAtOverrideSet ? row.publishedAtOverride : row.publishedAt,
    url: row.urlOverrideSet ? row.urlOverride : row.url
  };
}

function mapObservation(row, deliveries, selections) {
  // SQL order includes subject_key before metric and coverage before the
  // correction columns. Keep this mapping explicit because the subject key
  // carries current article-reach URLs when no catalog publication FK exists.
  const corrected = Boolean(row[18]);
  const quantity = summarizeQuantity({ selectedCount: 1, knownSum: corrected ? numberOrNull(row[19]) : numberOrNull(row[10]),
    hasNull: (corrected ? row[19] : row[10]) === null || (corrected ? row[19] : row[10]) === undefined,
    unassignedKnownSum: row[8] === "unassigned" && (corrected ? numberOrNull(row[19]) : numberOrNull(row[10])) !== null
      ? (corrected ? numberOrNull(row[19]) : numberOrNull(row[10])) : 0,
    unassignedHasNull: row[8] === "unassigned" && (corrected ? row[19] : row[10]) == null,
    language: row[8] ?? "unassigned", coverage: row[17] ?? "unknown", unit: row[11], absenceEntitled: false });
  const asOf = canonicalInstant(row[14]);
  const observation = {
    id: row[0], reportId: row[1], subjectKey: row[2], metric: row[3], publicationId: row[4], recordingId: row[5], bookId: row[6], courseId: row[7],
    language: row[8], basis: row[9], originalValue: numberOrNull(row[10]), value: corrected ? numberOrNull(row[19]) : numberOrNull(row[10]),
    correctedValue: corrected ? numberOrNull(row[19]) : null, unit: row[11], periodStart: dateOnly(row[12]), periodEnd: dateOnly(row[13]),
    asOf, observedAt: canonicalInstant(row[15]), provenance: parseJson(row[16], {}), coverage: row[17],
    quantityStatus: quantity.quantityStatus, status: quantity.quantityStatus, reason: quantity.reasons[0] ?? null,
    correctionSet: corrected, correction: corrected ? { set: true, value: numberOrNull(row[19]), provenance: parseJson(row[20], {}), by: row[21], at: canonicalInstant(row[22]) } : null,
    revision: Number(row[23] ?? 1), retiredAt: row[24]
  };
  observation.deliveryIds = deliveries.get(observation.id) ?? [];
  observation.selections = selections.get(observation.id) ?? [];
  return observation;
}

function mapReport(row, coverage) {
  const qualifications = parseJson(row[10], {});
  const metadata = parseJson(row[11], {});
  return { id: row[0], scope: { id: row[1], surfaceId: row[12], provider: row[13], kind: row[14], definitionVersion: Number(row[15] ?? 1),
    timeZone: row[16], originalTimeZone: row[17], selector: parseJson(row[18], {}) }, sliceKey: row[2], revision: Number(row[3] ?? 1), observedAt: canonicalInstant(row[4]), collectedAt: canonicalInstant(row[5]),
    periodStart: dateOnly(row[6]), periodEnd: dateOnly(row[7]), status: row[8], basis: row[9], qualifications,
    ...(isObject(metadata) ? metadata : {}), coverage, rows: [], observations: [] };
}

async function beginRead(dataApi) {
  const result = await dataApi("BeginTransaction", {});
  if (!result?.transactionId) throw error("MEASUREMENT_TRANSACTION_FAILED", "read transaction was not created");
  try {
    await dataApi("ExecuteStatement", { transactionId: result.transactionId,
      sql: "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY", parameters: [] });
    return result.transactionId;
  } catch (cause) {
    try { await dataApi("RollbackTransaction", { transactionId: result.transactionId }); } catch { /* preserve cause */ }
    throw cause;
  }
}

/*
 * Read all inputs needed by the projector while the caller's transaction is
 * still open.  Passing transactionId is preferred for the history handler,
 * which already owns a REPEATABLE READ transaction.  If omitted, this helper
 * owns and closes one transaction itself.
 */
export async function readConfirmedMeasurementSnapshot({ dataApi, transactionId, schema = SQL_DEFAULT_SCHEMA,
  configuration, articleReachFacts } = {}) {
  if (typeof dataApi !== "function") throw error("INVALID_DATA_API", "dataApi is required");
  const ns = quoteIdentifier(schema);
  const ownTransaction = !transactionId;
  const tx = transactionId ?? await beginRead(dataApi);
  try {
    const stateRows = await sql(dataApi, tx, `SELECT config_revision, data_revision, measurement_revision, updated_at,
      (SELECT applied_at FROM ${ns}."config_revision_history" WHERE revision = config_revision AND previous_revision IS NOT NULL)
      FROM ${ns}."catalog_state" WHERE singleton = true`);
    if (!stateRows[0]) throw error("MEASUREMENT_NOT_MIGRATED", "catalog state is unavailable");
    const state = { ...readStateRow(stateRows[0]), configAppliedAt: canonicalInstant(stateRows[0][4] ?? null) };
    const sourceRows = await sqlPaged(dataApi, tx, `SELECT s.source_id, s.acquisition, s.language, s.selector, c.last_success
      FROM ${ns}."source_config" s LEFT JOIN ${ns}."source_coverage" c USING (source_id)
      WHERE s.active = true ORDER BY s.ordinal, s.source_id`);
    const referenceRows = await sqlPaged(dataApi, tx, `SELECT kind, reference_id, payload, active FROM ${ns}."config_reference" WHERE active = true ORDER BY kind, ordinal, reference_id`);
    const sources = sourceRows.map((row) => ({ id: row[0], acquisition: row[1], language: row[2], selector: parseJson(row[3], {}) }));
    const references = {};
    for (const row of referenceRows) (references[row[0]] ??= []).push({ ...parseJson(row[2], { id: row[1] }), active: Boolean(row[3]) });
    const publicationRows = await sqlPaged(dataApi, tx, `SELECT p.id, p.source_id, p.provider_id, p.origin_title, p.origin_language, p.origin_published_at, p.origin_url, p.channel, p.presence, p.policy, p.policy_reason, p.last_seen_selector,
      title_override_set, title_override, language_override_set, language_override, published_at_override_set, published_at_override,
      url_override_set, url_override FROM ${ns}."publication" p
      WHERE NOT (p.source_id = 'simple-aws' AND EXISTS (
        SELECT 1 FROM ${ns}."newsletter_promotion" promotion
        WHERE promotion.promotion_id = p.id AND promotion.active = true
      )) ORDER BY p.id`);
    const publications = publicationRows.map((row) => applyPublicationOverrides(mapCatalogPublication(row)));
    const pathRows = await sqlPaged(dataApi, tx,
      `SELECT surface_id, path, publication_id, valid_start, valid_end, provenance, revision FROM ${ns}."publication_path" ORDER BY id`);
    const publicationPaths = pathRows.map(([surfaceId, path, publicationId, validStart, validEnd, provenance, revision]) =>
      ({ surfaceId, path, publicationId, validStart: dateOnly(validStart), validEnd: dateOnly(validEnd),
        provenance: parseJson(provenance, {}), revision: Number(revision) }));
    const reportRows = await sqlPaged(dataApi, tx, `SELECT r.id, r.scope_id, r.slice_key, r.revision, r.observed_at, r.collected_at, r.period_start, r.period_end, r.status, r.basis, r.qualifications, r.metadata,
      s.surface_id, s.provider, s.report_kind, s.definition_version, s.time_zone, s.original_time_zone, s.selector
      FROM ${ns}."report" r JOIN ${ns}."report_scope" s ON s.id = r.scope_id ORDER BY r.id`);
    const coverageRows = await sqlPaged(dataApi, tx,
      `SELECT c.report_id, c.start_day, c.end_day, c.status, c.reason
       FROM ${ns}."report_coverage" c JOIN ${ns}."report" r ON r.id = c.report_id
       ORDER BY c.report_id, c.start_day`);
    const coverageByReport = new Map();
    for (const row of coverageRows) (coverageByReport.get(row[0]) ?? coverageByReport.set(row[0], []).get(row[0])).push({ start: dateOnly(row[1]), end: dateOnly(row[2]), status: row[3], reason: row[4] });
    const reports = reportRows.map((row) => mapReport(row, coverageByReport.get(row[0]) ?? []));
    const reportById = new Map(reports.map((report) => [report.id, report]));
    // F7 facts are observations, not an opaque JSON payload.  Do not read
    // daily_fact here: besides retaining a second representation, that path
    // could pull provider identifiers and private provenance into a confirmed
    // snapshot.  History has its own typed readers for daily activity.
    const deliveryRows = await sqlPaged(dataApi, tx, `SELECT observation_id, delivery_id FROM ${ns}."attendance_delivery" ORDER BY observation_id, delivery_id`);
    const deliveries = new Map();
    for (const row of deliveryRows) (deliveries.get(row[0]) ?? deliveries.set(row[0], []).get(row[0])).push(row[1]);
    const selectionRows = await sqlPaged(dataApi, tx, `SELECT observation_id, purpose, selected_at FROM ${ns}."public_selection" ORDER BY observation_id, purpose`);
    const selections = new Map();
    for (const row of selectionRows) (selections.get(row[0]) ?? selections.set(row[0], []).get(row[0])).push({ purpose: row[1], selectedAt: row[2] });
    const observationRows = await sqlPaged(dataApi, tx, `SELECT id, report_id, subject_key, metric, publication_id, recording_id, book_id, course_id, language, basis, original_value, unit, period_start, period_end,
      as_of, observed_at, provenance, coverage, correction_set, corrected_value, correction_provenance, correction_by, correction_at, revision, retired_at
      FROM ${ns}."observation" ORDER BY id`);
    const observations = observationRows.map((row) => {
      return mapObservation(row, deliveries, selections);
    });
    for (const observation of observations) reportById.get(observation.reportId)?.observations.push(observation);
    const lastSuccess = Object.fromEntries(sourceRows.map(row => [row[0], parseJson(row[4], null)]));
    const catalog = { ...state, sources, references, publications, publicationPaths, lastSuccess };
    const snapshot = { ...state, catalog, sources, references, publications, reports, observations,
      selections: selectionRows.map((row) => ({ observationId: row[0], purpose: row[1], selectedAt: row[2] })),
      ...(configuration ? { configuration: clone(configuration) } : {}),
      ...(articleReachFacts ? { articleReachFacts: clone(articleReachFacts) } : {}) };
    if (ownTransaction) await dataApi("CommitTransaction", { transactionId: tx });
    // Return the confirmed SQL snapshot already shaped for the canonical
    // public projector. It still retains reports, observations, and catalog
    // metadata for private comparison, but `groups` contains only values
    // derived above from those SQL facts. The publisher calls
    // projectPublicSnapshot once over this input.
    return buildConfirmedPublicSnapshotInput(snapshot);
  } catch (cause) {
    if (ownTransaction) { try { await dataApi("RollbackTransaction", { transactionId: tx }); } catch { /* preserve cause */ } }
    throw cause;
  }
}

export default {
  PUBLIC_FAMILIES,
  buildConfirmedPublicSnapshot,
  projectConfirmedMeasurementSnapshot,
  projectConfirmedPublicSnapshot,
  projectMeasurementSnapshot,
  readConfirmed,
  readConfirmedMeasurementSnapshot
};
