const { createHash } = require("node:crypto");
const { GetSecretValueCommand, SecretsManagerClient } = require("@aws-sdk/client-secrets-manager");
const { GetParameterCommand, SSMClient } = require("@aws-sdk/client-ssm");
const {
  addCalendarDays,
  addCalendarMonths,
  isValidContentReachGroup,
  isValidVideoStats,
  localDateAt,
  supportedDirectoryViewRanges,
  supportedGoogleViewRanges,
} = require("./audience-content-reach.cjs");
const {
  parsePersonalAnalyticsSelection,
  personalHistoryRangeForMonth
} = require("./personal-analytics.cjs");
const { BUILDER_VIEWS_START_DATE } = require("./audience-owner-inputs.cjs");
const {
  DONDE_SOURCE,
  ROBOT_SOURCE,
  AFE_SOURCE,
  SIMPLE_AWS_SOURCE,
  CLOUDY_SOURCE,
  ROBOT_METRICS_ENDPOINT,
  ga4ScopeFingerprint,
  normalizeDondeSignupHistory,
  normalizeGa4Rows,
  normalizeRobotProduct,
  validateRobotProduct,
  validateAudienceHistorySelection,
  validateDondeSignupHistory,
  utcDateAt
} = require("./audience-history.cjs");
const {
  aggregateBeehiivSubscriptions,
  beehiivSubscriptionsRequest,
  buildBeehiivEmailActivityReport,
  buildBeehiivPostStatsReport,
  collectBeehiivSubscriptionRows,
  EditorialHistoryError,
  historyScopeId: editorialHistoryScopeId,
  makeBeehiivSubscriptionStock,
  makeCloudyCounterSnapshot,
  monthBounds: editorialMonthBounds,
  normalizeBeehiivPost: normalizeBeehiivHistoryPost
} = require("./audience-editorial-history.cjs");
const {
  compareCatalogDates: sharedCompareCatalogDates,
  compareCatalogPublications: sharedCompareCatalogPublications,
  normalizeCatalogTitle: sharedNormalizeCatalogTitle,
  preciseCatalogTimestamp,
  projectCatalog: sharedProjectCatalog
} = require("./audience-catalog-public.cjs");

const compareArticleDates = sharedCompareCatalogDates;
const compareArticlePublications = sharedCompareCatalogPublications;

const secretsManager = new SecretsManagerClient({});
const ssm = new SSMClient({});
const CAYLENT_BLOG_ENDPOINT = "https://caylent.com/blog";
const CAYLENT_AUTHOR_NAME = "Guille Ojeda";
const BUILDER_API_ENDPOINT = "https://api.builder.aws.com/cs/v2/articles/user/";
const CLOUDY_ARTICLE_ORIGIN = "https://blog.guilleojeda.com";
const CLOUDY_ARTICLE_HOST = "blog.guilleojeda.com";
const CLOUDY_HASHNODE_ENDPOINT = "https://gql-beta.hashnode.com/";
const CLOUDY_HASHNODE_USERNAME = "GuilleOjeda";
const CLOUDY_HASHNODE_QUERY = [
  "query CloudyUserPosts($username: String!, $after: String) {",
  "  user(username: $username) {",
  "    username",
  "    name",
  "    posts(first: 25, after: $after) {",
  "      edges { node { title url publishedAt } }",
  "      pageInfo { hasNextPage endCursor }",
  "    }",
  "  }",
  "}"
].join("\n");
const CLOUDY_HASHNODE_REACH_QUERY = CLOUDY_HASHNODE_QUERY.replace(
  "title url publishedAt }",
  "title url publishedAt views }"
);
const DONDE_APRENDO_INDEX_URL = "https://dondeaprendoaws.com/article-index.json";
const DONDE_APRENDO_ORIGIN = "https://dondeaprendoaws.com";
const DONDE_APRENDO_AUTHOR = Object.freeze({ name: "Guille Ojeda", url: "https://guilleojeda.com/es/" });
// Caylent rounds this query to its next page-size bucket. A high single-page
// request keeps the declared total and all cards in one bounded response,
// including inventories larger than the former 48-item cut.
const CAYLENT_PAGE_SIZE = 1000;
const BUILDER_PAGE_SIZE = 50;
const MAX_BUILDER_PAGES = 20;
const BUILDER_ARTICLE_PAGE_CONCURRENCY = 8;
const BEEHIIV_POST_PAGE_SIZE = 100;
const MAX_BEEHIIV_POST_PAGES = 5;
const MAX_CLOUDY_PAGES = 10;
const MAX_DECODED_SOURCE_BODY_BYTES = 1024 * 1024;
const REQUEST_TIMEOUT_MS = 10_000;
const MAX_TRANSIENT_RETRIES = 1;
const OUTPUT_CACHE_CONTROL = "public,max-age=0,must-revalidate";
const SUPPORTED_LANGUAGES = new Set(["en", "es"]);
const ARTICLE_IDENTITY_POLICY = "title-language-v1";
const TALK_KINDS = new Set([
  "talk",
  "workshop",
  "training",
  "panel",
  "session",
  "hosting",
  "podcast",
  "commentary",
  "conversation",
  "unknown"
]);
const TALK_STATUSES = new Set(["delivered", "scheduled", "unknown"]);
const BOOK_STATUSES = new Set(["published", "in-progress", "unknown"]);
const EDITORIAL_TIME_ZONE = "America/Argentina/Cordoba";
const CURATED_SOURCE = Object.freeze({ id: "website-inventory", label: "Website inventory" });
const NEWSLETTER_PUBLICATION = Object.freeze({ id: "simple-aws", label: "Simple AWS" });
const BEEHIIV_API_ENDPOINT = "https://api.beehiiv.com/v2/publications/";
const GOOGLE_OAUTH_ENDPOINT = "https://oauth2.googleapis.com/token";
const GOOGLE_ANALYTICS_ENDPOINT = "https://analyticsdata.googleapis.com/v1beta/properties/";
const GOOGLE_VIEWS_PERIODS = Object.freeze(["7d", "30d", "90d", "12m", "ytd", "total"]);
const CONTENT_REACH_PERIODS = Object.freeze(["total", "7d", "30d", "90d", "12m", "ytd"]);
const DIRECTORY_VIEWS_PERIODS = Object.freeze(["7d", "30d", "90d", "12m", "ytd", "total"]);
const GOOGLE_SEARCH_PERIODS = Object.freeze(["7d", "30d", "90d", "12m", "ytd"]);
const GOOGLE_SEARCH_HISTORY_MONTHS = 16;
const NEWSLETTER_ENGAGEMENT_PERIODS = Object.freeze(["7d", "30d", "90d", "12m", "ytd"]);
const GOOGLE_VIEW_QUALIFICATIONS = new Set(["sampled", "thresholding", "other-row"]);
const GOOGLE_ANALYTICS_PUBLICATION = Object.freeze({ id: "simple-aws", label: "Simple AWS" });
const PERSONAL_ANALYTICS_HOSTNAME = "guilleojeda.com";
const PERSONAL_ANALYTICS_SOURCE = Object.freeze({ id: "personal-site", label: "Guille Ojeda website" });
const PERSONAL_HISTORY_RESERVE_MS = 40_000;
const PERSONAL_HISTORY_MAX_ROWS = 10_000;
const PERSONAL_HISTORY_MAX_BYTES = 1024 * 1024;
// These are the two campaign names used only by the phase-3 production
// measurement checks.  They are deliberately exact so a legitimate campaign
// with a similar name remains part of the owner's history.
const PERSONAL_VERIFICATION_CAMPAIGNS = Object.freeze([
  "phase3-verify-20261208-en",
  "phase3-verify-20261208-es"
]);
const YOUTUBE_MAX_IDS_PER_REQUEST = 50;
const YOUTUBE_VIDEO_ID_PATTERN = /^[A-Za-z0-9_-]{11}$/;
const GOOGLE_ANALYTICS_HOSTNAME = "newsletter.simpleaws.dev";
const GOOGLE_ANALYTICS_PATH_PATTERN = "/p/[^/]+/?";
const GOOGLE_SEARCH_SITE_URL = "sc-domain:simpleaws.dev";
const GOOGLE_SEARCH_ARTICLE_URL_PATTERN = String.raw`(?-i)^https://newsletter\.simpleaws\.dev/p/[^/?#]+/?$`;
const GOOGLE_SEARCH_TIME_ZONE = "America/Los_Angeles";
const DIRECTORY_ANALYTICS_PUBLICATION = Object.freeze({ id: "donde-aprendo-aws", label: "Dónde Aprendo AWS" });
const AWS_FOR_ENGINEERS_ANALYTICS_PUBLICATION = Object.freeze({ id: "aws-for-engineers", label: "AWS for Engineers" });
const DIRECTORY_ANALYTICS_HOSTNAME = "dondeaprendoaws.com";
const AWS_FOR_ENGINEERS_ORIGIN = "https://awsforengineers.com";
const AWS_FOR_ENGINEERS_INDEX_URL = `${AWS_FOR_ENGINEERS_ORIGIN}/article-index.json`;
// The host-level GA4 control for Dónde had no row on this day in both
// corroborated 365-day probes. Keep the gap explicit instead of treating a
// missing article row as a measured zero.
const GA4_EVIDENCED_HOST_COVERAGE_GAPS = Object.freeze({
  [DONDE_SOURCE]: Object.freeze(["2026-07-26"])
});
const AWS_FOR_ENGINEERS_AUTHOR = Object.freeze({
  name: "Guille Ojeda",
  url: `${AWS_FOR_ENGINEERS_ORIGIN}/authors/guille-ojeda/`
});
const ARTICLE_MANUAL_SOURCE_IDS = Object.freeze([
  "dev-community", "linkedin-articles", "spainclouds", "hackernoon"
]);
const ARTICLE_SOURCE_ORDER = Object.freeze([
  "caylent", "builder-center", "simple-aws", "cloudy-things", "donde-aprendo-aws",
  "aws-for-engineers", ...ARTICLE_MANUAL_SOURCE_IDS
]);
const ARTICLE_INVENTORY_SOURCE_IDS = new Set([
  ...ARTICLE_SOURCE_ORDER, "medium"
]);
const ARTICLE_SOURCE_HOSTS = Object.freeze({
  caylent: ["caylent.com"],
  "builder-center": ["builder.aws.com"],
  "simple-aws": ["newsletter.simpleaws.dev"],
  "cloudy-things": ["blog.guilleojeda.com"],
  "donde-aprendo-aws": ["dondeaprendoaws.com"],
  "aws-for-engineers": ["awsforengineers.com"],
  "dev-community": ["dev.to"],
  "linkedin-articles": ["www.linkedin.com", "es.linkedin.com"],
  spainclouds: ["spainclouds.com", "www.spainclouds.com"],
  hackernoon: ["hackernoon.com"],
  medium: ["medium.com"]
});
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
// Forem maps these route roots, exact route pairs, and article suffixes before the generic article route.
const DEV_RESERVED_ROUTE_ROOTS = new Set([
  "ahoy", "api", "admin", "locale", "magic_links", "users", "follows", "agent_sessions", "trending", "trends",
  "twilio_tokens", "poll_votes", "survey", "user_blocks", "sidebars", "profile_preview_cards", "notifications",
  "internal", "billboards", "bb", "display_ads", "page", "mod", "settings", "dashboard", "leadership", "curation",
  "embed", "new", "feed", "tag", "t", "top"
]);
const DEV_RESERVED_ARTICLE_SLUGS = new Set(["admin", "comments", "members", "moderate", "series", "settings"]);
const DEV_RESERVED_ROUTE_PAIRS = new Set([
  "r/mobile", "stories/feed", "co_author_invitations/candidates", "tags/suggest", "tags/bulk",
  "stripe_subscriptions/new", "videos/new", "subforems/new", "credits/new", "credits/purchase", "podcasts/new",
  "user_subscriptions/subscribed", "search/tags", "search/usernames", "search/feed_content", "search/reactions",
  "followings/users", "followings/tags", "followings/organizations",
  "followings/podcasts", "onboarding/tags", "onboarding/users_and_organizations", "onboarding/newsletter",
  "email_subscriptions/unsubscribe", "async_info/base_data", "async_info/navigation_links", "auth_pass/iframe",
  "appeal/success", "lead_submissions/check", "p/welcome", "p/editor_guide", "p/publishing_from_rss_guide",
  "p/markdown_basics", "readinglist/archive", "following/latest", "following/latest_less_filtered"
]);

class CollectorError extends Error {
  constructor(code) {
    super("Content statistics collection failed");
    this.name = "ContentStatsCollectorError";
    this.code = code;
  }
}

function fail(code) {
  return new CollectorError(code);
}

function log(level, record) {
  try {
    console[level](JSON.stringify(record));
  } catch {
    // Logging must not change the collection or publication result.
  }
}

function requireString(value, code) {
  if (typeof value !== "string" || value.trim() === "") throw fail(code);
  return value.trim();
}

function validateAction(event) {
  if (event === undefined || event === null) return { action: "refresh" };
  if (!isObject(event)) throw fail("ACTION_INVALID");
  const schedulerFields = new Set([
    "account", "detail", "detail-type", "id", "region", "resources", "replay-name", "source", "time", "version"
  ]);
  if (event.id !== undefined && (typeof event.id !== "string" || !event.id.trim() || event.id.length > 200)) throw fail("ACTION_INVALID");
  const requestedAction = Object.hasOwn(event, "action") ? event.action : "refresh";
  for (const key of Object.keys(event)) {
    if (key !== "action" && !(requestedAction === "backfill" && (key === "source" || key === "month")) &&
        !schedulerFields.has(key)) throw fail("ACTION_INVALID");
  }
  if (event.detail !== undefined && (!isObject(event.detail) || Object.keys(event.detail).length > 0)) {
    throw fail("ACTION_INVALID");
  }
  const action = requestedAction;
  if (action === "refresh" || action === "publish") return { action };
  if (action === "backfill") {
    if (!exactKeys(event, event.id === undefined ? ["action", "source", "month"] : ["action", "source", "month", "id"]) || !["personal-site", DONDE_SOURCE, ROBOT_SOURCE, SIMPLE_AWS_SOURCE, AFE_SOURCE, CLOUDY_SOURCE].includes(event.source) ||
        typeof event.month !== "string" || !/^\d{4}-(?:0[1-9]|1[0-2])$/.test(event.month) ||
        !isRealIsoDate(`${event.month}-01`)) {
      throw fail("ACTION_INVALID");
    }
    return { action, source: event.source, month: event.month };
  }
  throw fail("ACTION_INVALID");
}

function operationSeedFor(event, context, now = new Date()) {
  // Scheduler substitutes <aws.scheduler.scheduled-time> in the configured
  // event.id. The substituted instant is the occurrence identity, so retries
  // remain stable even when they cross a local midnight boundary.
  if (event?.id) return event.id;
  if (context?.awsRequestId) return `request:${context.awsRequestId}`;
  return `request:${new Date(now).toISOString()}`;
}

function isObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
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

function articleInventoryInstant(value) {
  if (isRealIsoDate(value)) return Date.parse(`${value}T00:00:00.000Z`);
  if (typeof value !== "string") return null;
  const match = value.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(Z|[+-]\d{2}:\d{2})$/);
  if (!match || !isRealIsoDate(match[1])) return null;
  const [, , hours, minutes, seconds, zone] = match;
  if (Number(hours) > 23 || Number(minutes) > 59 || Number(seconds) > 59) return null;
  if (zone !== "Z") {
    const offset = zone.match(/^[+-](\d{2}):(\d{2})$/);
    const offsetHours = Number(offset[1]);
    const offsetMinutes = Number(offset[2]);
    if (offsetHours > 14 || offsetMinutes > 59 || (offsetHours === 14 && offsetMinutes !== 0)) return null;
  }
  const instant = Date.parse(value);
  return Number.isFinite(instant) ? instant : null;
}

function publicArticleDate(value, parsedTimestamp) {
  if (typeof value === "number" || typeof value === "string" && /^-?\d+$/.test(value)) {
    return new Date(parsedTimestamp).toISOString();
  }
  if (typeof value === "string" && (isRealIsoDate(value) || articleInventoryInstant(value) !== null)) return value;
  return new Date(parsedTimestamp).toISOString();
}

function isDevPublicArticlePath(pathname) {
  const match = pathname.match(/^\/([^/]+)\/([^/]+)$/);
  if (!match) return false;
  let username;
  let slug;
  try {
    username = decodeURIComponent(match[1]);
    slug = decodeURIComponent(match[2]);
  } catch {
    return false;
  }
  if (!/^[A-Za-z0-9_-]+$/.test(username) || !/^[a-z0-9_-]+$/.test(slug) ||
      DEV_RESERVED_ROUTE_ROOTS.has(username) || DEV_RESERVED_ARTICLE_SLUGS.has(slug) ||
      DEV_RESERVED_ROUTE_PAIRS.has(`${username}/${slug}`)) return false;
  return !(username === "a" && /^[0-9a-pA-P]+$/.test(slug));
}

function normalizedArticleDestination(sourceId, value) {
  if (typeof value !== "string" || value === "" || value.trim() !== value) throw fail("ARTICLE_INVENTORY_INVALID");
  let parsed;
  try { parsed = new URL(value); } catch { throw fail("ARTICLE_INVENTORY_INVALID"); }
  const allowedHosts = ARTICLE_SOURCE_HOSTS[sourceId];
  if (!allowedHosts || parsed.protocol !== "https:" || !allowedHosts.includes(parsed.hostname.toLowerCase()) ||
      parsed.username !== "" || parsed.password !== "" || parsed.port !== "" ||
      parsed.search !== "" || parsed.hash !== "") throw fail("ARTICLE_INVENTORY_INVALID");
  const pathname = parsed.pathname.replace(/\/+$/, "");
  if (pathname === "" || pathname.includes("//") || /%(?:2f|5c)/i.test(pathname)) throw fail("ARTICLE_INVENTORY_INVALID");
  const validPath = sourceId === "caylent" ? /^\/blog\/.+/.test(pathname)
    : sourceId === "builder-center" ? /^\/content\/[^/]+\/.+/.test(pathname)
      : sourceId === "simple-aws" ? /^\/p\/[^/]+$/.test(pathname)
        : sourceId === "cloudy-things" ? /^\/[^/]+$/.test(pathname) &&
          !["/archive", "/rss.xml", "/sitemap.xml", "/recommendations"].includes(pathname)
          : sourceId === "donde-aprendo-aws" || sourceId === "aws-for-engineers"
            ? /^\/blog\/[^/]+$/.test(pathname)
            : sourceId === "dev-community" ? isDevPublicArticlePath(pathname)
              : sourceId === "linkedin-articles" ? /^\/pulse\/.+/.test(pathname)
                : sourceId === "spainclouds" ? /^\/blog\/.+/.test(pathname)
                  : sourceId === "hackernoon" || sourceId === "medium" ? /^\/.+/.test(pathname) : false;
  if (!validPath) throw fail("ARTICLE_INVENTORY_INVALID");
  return `${parsed.origin}${pathname}`;
}

function validateBuilderArticleDates(value, now) {
  if (!Array.isArray(value)) throw fail("BUILDER_ARTICLE_DATES_INVALID");
  const datesByArticleId = new Map();
  for (const fact of value) {
    if (!exactKeys(fact, ["articleId", "publishedAt"]) ||
        typeof fact.articleId !== "string" || !/^\/content\/[^/?#]+$/.test(fact.articleId) ||
        /%(?:2f|5c)/i.test(fact.articleId) ||
        new URL(fact.articleId, "https://builder.aws.com").pathname !== fact.articleId ||
        typeof fact.publishedAt !== "string" || articleInventoryInstant(fact.publishedAt) === null ||
        articleDateIsAfter(fact.publishedAt, now) || datesByArticleId.has(fact.articleId)) {
      throw fail("BUILDER_ARTICLE_DATES_INVALID");
    }
    datesByArticleId.set(fact.articleId, fact.publishedAt);
  }
  return datesByArticleId;
}

function validateNewsletterSelection(value) {
  if (!exactKeys(value, ["id", "publicationId", "language"]) || value.id !== NEWSLETTER_PUBLICATION.id) {
    throw fail("NEWSLETTER_CONFIGURATION_INVALID");
  }
  const publicationId = requireString(value.publicationId, "NEWSLETTER_CONFIGURATION_INVALID");
  const language = requireString(value.language, "NEWSLETTER_CONFIGURATION_INVALID");
  if (!SUPPORTED_LANGUAGES.has(language)) throw fail("NEWSLETTER_CONFIGURATION_INVALID");
  return { id: NEWSLETTER_PUBLICATION.id, publicationId, language };
}

async function readBeehiivApiKey(env) {
  if (env.beehiivApiKeyPromise) return env.beehiivApiKeyPromise;
  env.beehiivApiKeyPromise = (async () => {
    const secretId = requireString(env.BEEHIIV_API_KEY_SECRET_ARN, "NEWSLETTER_CREDENTIAL_INVALID");
    let response;
    try {
      response = await secretsManager.send(new GetSecretValueCommand({ SecretId: secretId }));
    } catch {
      throw fail("NEWSLETTER_CREDENTIAL_INVALID");
    }

    if (!isObject(response) || typeof response.SecretString !== "string" || response.SecretString.trim() === "") {
      throw fail("NEWSLETTER_CREDENTIAL_INVALID");
    }
    let secret;
    try {
      secret = JSON.parse(response.SecretString);
    } catch {
      throw fail("NEWSLETTER_CREDENTIAL_INVALID");
    }
    if (!isObject(secret) || typeof secret.apiKey !== "string" || secret.apiKey.trim() === "") {
      throw fail("NEWSLETTER_CREDENTIAL_INVALID");
    }
    return secret.apiKey;
  })();
  return env.beehiivApiKeyPromise;
}

async function readYoutubeApiKey(env) {
  if (env.youtubeApiKeyPromise) return env.youtubeApiKeyPromise;
  env.youtubeApiKeyPromise = (async () => {
    if (typeof env.YOUTUBE_API_KEY_SECRET_ARN !== "string" || env.YOUTUBE_API_KEY_SECRET_ARN.trim() === "") {
      throw fail("YOUTUBE_CREDENTIAL_UNAVAILABLE");
    }
    let response;
    try {
      response = await secretsManager.send(new GetSecretValueCommand({ SecretId: env.YOUTUBE_API_KEY_SECRET_ARN.trim() }));
    } catch {
      throw fail("YOUTUBE_CREDENTIAL_INVALID");
    }
    if (!isObject(response) || typeof response.SecretString !== "string" || response.SecretString.trim() === "") {
      throw fail("YOUTUBE_CREDENTIAL_INVALID");
    }
    let secret;
    try { secret = JSON.parse(response.SecretString); } catch { throw fail("YOUTUBE_CREDENTIAL_INVALID"); }
    if (!isObject(secret) || typeof secret.apiKey !== "string" || secret.apiKey.trim() === "") {
      throw fail("YOUTUBE_CREDENTIAL_INVALID");
    }
    return secret.apiKey.trim();
  })();
  return env.youtubeApiKeyPromise;
}

async function readAudienceApiKey(env, envName, errorCode, { allowPlainKey = false } = {}) {
  const key = `${envName}Promise`;
  if (env[key]) return env[key];
  env[key] = (async () => {
    if (typeof env[envName] !== "string" || env[envName].trim() === "") throw fail(errorCode);
    let response;
    try {
      response = await secretsManager.send(new GetSecretValueCommand({ SecretId: env[envName].trim() }));
    } catch {
      throw fail(errorCode);
    }
    if (!isObject(response) || typeof response.SecretString !== "string" || response.SecretString.trim() === "") {
      throw fail(errorCode);
    }
    const raw = response.SecretString.trim();
    let secret;
    try { secret = JSON.parse(raw); } catch {
      if (allowPlainKey && /^[A-Za-z0-9_-]+$/.test(raw)) return raw;
      throw fail(errorCode);
    }
    if (!isObject(secret) || typeof secret.apiKey !== "string" || secret.apiKey.trim() === "") throw fail(errorCode);
    return secret.apiKey.trim();
  })();
  return env[key];
}

async function readDondeSignupsApiKey(env) {
  return readAudienceApiKey(env, "DONDE_SIGNUPS_SECRET_ARN", "DONDE_SIGNUPS_CREDENTIAL_INVALID", { allowPlainKey: true });
}

async function readRobotMetricsApiKey(env) {
  return readAudienceApiKey(env, "ROBOT_METRICS_SECRET_ARN", "ROBOT_METRICS_CREDENTIAL_INVALID");
}

function validateYoutubeResponse(value, expectedIds) {
  if (!isObject(value) || !Array.isArray(value.items)) throw fail("YOUTUBE_RESPONSE_INVALID");
  const seen = new Set();
  const invalid = new Set();
  const rows = [];
  for (const item of value.items) {
    if (!isObject(item) || typeof item.id !== "string" || !expectedIds.has(item.id) ||
        !YOUTUBE_VIDEO_ID_PATTERN.test(item.id)) continue;
    if (seen.has(item.id)) {
      invalid.add(item.id);
      continue;
    }
    seen.add(item.id);
    if (!isObject(item.statistics) || typeof item.statistics.viewCount !== "string" ||
        !/^\d+$/.test(item.statistics.viewCount)) {
      invalid.add(item.id);
      continue;
    }
    const views = Number(item.statistics.viewCount);
    if (!Number.isSafeInteger(views)) {
      invalid.add(item.id);
      continue;
    }
    rows.push({ videoId: item.id, views });
  }
  return rows.filter(({ videoId }) => !invalid.has(videoId));
}

async function fetchYoutubeViews(videoIds, apiKey, { fetch: fetchImpl } = {}) {
  const rows = [];
  for (let offset = 0; offset < videoIds.length; offset += YOUTUBE_MAX_IDS_PER_REQUEST) {
    const batch = videoIds.slice(offset, offset + YOUTUBE_MAX_IDS_PER_REQUEST);
    const url = new URL("https://www.googleapis.com/youtube/v3/videos");
    url.searchParams.set("part", "statistics");
    url.searchParams.set("id", batch.join(","));
    url.searchParams.set("key", apiKey);
    const response = await fetchJson(url.toString(), "youtube", offset / YOUTUBE_MAX_IDS_PER_REQUEST + 1,
      { fetch: fetchImpl });
    rows.push(...validateYoutubeResponse(response, new Set(batch)));
  }
  return rows;
}


// SQL newsletter acquisition needs the two publication-level counters that
// the public collector already reads together. Keep this provider boundary
// separate from the legacy output group so callers can materialize each
// counter as an independent SQL observation without reading or writing S3.
async function acquireNewsletterSnapshot(selectionValue, env = {}, now = Date.now(), options = {}) {
  const selection = validateNewsletterSelection({ id: NEWSLETTER_PUBLICATION.id, ...selectionValue });
  const apiKey = options.readBeehiivApiKey
    ? await options.readBeehiivApiKey(env)
    : await readBeehiivApiKey(env);
  const envelope = await fetchJson(`${BEEHIIV_API_ENDPOINT}${encodeURIComponent(selection.publicationId)}?expand=stats`,
    selection.id, 1, {
      headers: { accept: "application/json", authorization: `Bearer ${apiKey}` },
      redirect: "error",
      fetch: options.fetch
    });
  if (!isObject(envelope) || !isObject(envelope.data) || envelope.data.id !== selection.publicationId ||
      !isObject(envelope.data.stats)) throw fail("NEWSLETTER_RESPONSE_INVALID");
  const stats = envelope.data.stats;
  const subscribers = Number.isSafeInteger(stats.active_subscriptions) && stats.active_subscriptions >= 0
    ? stats.active_subscriptions : null;
  const sent = Number.isSafeInteger(stats.total_sent) && stats.total_sent >= 0 ? stats.total_sent : null;
  const capturedAt = new Date(now);
  if (Number.isNaN(capturedAt.getTime())) throw fail("MEASUREMENT_NOW_INVALID");
  return { observedAt: capturedAt.toISOString(), subscribers, sent };
}

function newsletterScopeFingerprint(selection) {
  const scope = {
    definitionVersion: 1,
    family: "newsletter",
    policy: "beehiiv-active-subscribers-v1",
    publication: { ...NEWSLETTER_PUBLICATION, language: selection.language },
    providerPublicationId: selection.publicationId
  };
  return createHash("sha256").update(JSON.stringify(scope)).digest("hex");
}

function newsletterEmailsSentScopeFingerprint(selection) {
  const scope = {
    definitionVersion: 1,
    family: "newsletterEmailsSent",
    policy: "beehiiv-publication-total-sent-v1",
    publication: { ...NEWSLETTER_PUBLICATION, language: "en" },
    providerPublicationId: selection.publicationId,
    source: { providerMetric: "total_sent" }
  };
  return createHash("sha256").update(JSON.stringify(scope)).digest("hex");
}

function newsletterEngagementScopeFingerprint(selection, family, providerMetric) {
  const scope = {
    definitionVersion: 1,
    family,
    policy: "beehiiv-post-email-reported-daily-events-v1",
    publication: { ...NEWSLETTER_PUBLICATION, language: "en" },
    providerPublicationId: selection.publicationId,
    source: { emailType: "post", granularity: "day", providerMetric, timeZone: "UTC" }
  };
  return createHash("sha256").update(JSON.stringify(scope)).digest("hex");
}

function newsletterEngagementHistoryScopeFingerprint(selection, family, providerMetric, recordedSince) {
  const scope = {
    definitionVersion: 2,
    family,
    policy: "beehiiv-post-email-reported-daily-events-history-v2",
    recordedSince,
    publication: { ...NEWSLETTER_PUBLICATION, language: "en" },
    providerPublicationId: selection.publicationId,
    source: { emailType: "post", granularity: "day", providerMetric, timeZone: "UTC" }
  };
  return createHash("sha256").update(JSON.stringify(scope)).digest("hex");
}

function newsletterEngagementRanges(now) {
  const collectionDate = new Date(now).toISOString().slice(0, 10);
  const endDate = addCalendarDays(collectionDate, -3);
  const anchor = addCalendarDays(endDate, 1);
  const byPeriod = {
    "7d": { startDate: addCalendarDays(endDate, -6), endDate },
    "30d": { startDate: addCalendarDays(endDate, -29), endDate },
    "90d": { startDate: addCalendarDays(endDate, -89), endDate },
    "12m": { startDate: addCalendarMonths(anchor, -12), endDate }
  };
  const yearStart = `${collectionDate.slice(0, 4)}-01-01`;
  if (yearStart <= endDate) byPeriod.ytd = { startDate: yearStart, endDate };
  return NEWSLETTER_ENGAGEMENT_PERIODS
    .filter((period) => Object.hasOwn(byPeriod, period))
    .map((period) => ({ period, ...byPeriod[period] }));
}

function newsletterEngagementChunksForRange(startDate, endDate) {
  const chunks = [];
  for (let start = startDate; start <= endDate;) {
    const remaining = Math.floor((Date.parse(`${endDate}T00:00:00.000Z`) - Date.parse(`${start}T00:00:00.000Z`)) / 86_400_000) + 1;
    const numberOfDays = Math.min(31, remaining);
    chunks.push({ startDate: start, endDate: addCalendarDays(start, numberOfDays - 1), numberOfDays });
    start = addCalendarDays(start, numberOfDays);
  }
  return chunks;
}

function newsletterEngagementChunks(ranges) {
  const startDate = ranges.reduce((earliest, range) => range.startDate < earliest ? range.startDate : earliest,
    ranges[0].startDate);
  const endDate = ranges.reduce((latest, range) => range.endDate > latest ? range.endDate : latest,
    ranges[0].endDate);
  return newsletterEngagementChunksForRange(startDate, endDate);
}

async function requestNewsletterEngagementChunk(selection, apiKey, chunk, { fetch: fetchImpl } = {}) {
  const url = new URL(`${BEEHIIV_API_ENDPOINT}${encodeURIComponent(selection.publicationId)}/engagements`);
  url.searchParams.set("start_date", chunk.startDate);
  url.searchParams.set("number_of_days", String(chunk.numberOfDays));
  url.searchParams.set("granularity", "day");
  url.searchParams.set("email_type", "post");
  const envelope = await fetchJson(url.toString(), "simple-aws-email-engagements", chunk.startDate, {
    headers: { accept: "application/json", authorization: `Bearer ${apiKey}` },
    redirect: "error",
    noRedirectRetry: true,
    timeoutMs: 5_000,
    fetch: fetchImpl
  });
  const boundaryDate = addCalendarDays(chunk.startDate, chunk.numberOfDays);
  if (!isObject(envelope) || envelope.publication_id !== selection.publicationId ||
      envelope.granularity !== "day" || envelope.email_type !== "post" ||
      envelope.start_date !== chunk.startDate || envelope.number_of_days !== chunk.numberOfDays ||
      !Array.isArray(envelope.data) || envelope.data.length > 32 ||
      envelope.data.length > chunk.numberOfDays + 1) {
    throw fail("BEEHIIV_ENGAGEMENT_RESPONSE_INVALID");
  }

  const dates = new Set();
  const rows = [];
  for (const row of envelope.data) {
    if (!isObject(row) || !isRealIsoDate(row.date) || row.date < chunk.startDate || row.date > boundaryDate || dates.has(row.date)) {
      throw fail("BEEHIIV_ENGAGEMENT_RESPONSE_INVALID");
    }
    dates.add(row.date);
    if (row.date < chunk.endDate || row.date === chunk.endDate) rows.push(row);
  }
  return rows;
}

function isValidBeehiivEventCount(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function retainedNewsletterEngagementRow(row) {
  return {
    date: row.date,
    total_opens: row.total_opens,
    total_verified_clicks: row.total_verified_clicks
  };
}

function evaluateNewsletterEngagementInterval({ startDate, endDate, rowsByDate, providerMetric,
  failedChunks = [], complete = true }) {
  const hasChunkFailure = !complete || failedChunks.some(({ startDate: chunkStart, endDate: chunkEnd }) =>
    chunkStart <= endDate && startDate <= chunkEnd);
  if (hasChunkFailure) return { failureCode: "BEEHIIV_ENGAGEMENT_REPORT_FAILED" };

  let total = 0;
  let rowCount = 0;
  for (let date = startDate; date <= endDate; date = addCalendarDays(date, 1)) {
    const row = rowsByDate.get(date);
    if (!row) continue;
    const value = row[providerMetric];
    if (!isValidBeehiivEventCount(value)) {
      return { failureCode: "BEEHIIV_ENGAGEMENT_METRIC_INVALID" };
    }
    const next = total + value;
    if (!Number.isSafeInteger(next)) {
      return { failureCode: "BEEHIIV_ENGAGEMENT_METRIC_INVALID" };
    }
    total = next;
    rowCount += 1;
  }
  if (rowCount === 0) return { failureCode: "BEEHIIV_ENGAGEMENT_REPORT_EMPTY" };
  return { total };
}

function makeNewsletterEngagementMetricResult({ selection, family, valueKey, providerMetric, ranges,
  rowsByDate, failedChunks, collectedAt, definitionVersion = 1 }) {
  const records = {};
  const failedPeriods = [];
  let failureCode;
  for (const range of ranges) {
    const evaluation = evaluateNewsletterEngagementInterval({
      startDate: range.startDate,
      endDate: range.endDate,
      rowsByDate,
      providerMetric,
      failedChunks
    });
    if (evaluation.failureCode) {
      failedPeriods.push(range.period);
      failureCode ??= evaluation.failureCode;
      continue;
    }
    records[range.period] = {
      basis: "period",
      collectedAt,
      scopeId: newsletterEngagementScopeFingerprint(selection, family, providerMetric),
      publication: { ...NEWSLETTER_PUBLICATION, language: "en" },
      timeZone: "UTC",
      startDate: range.startDate,
      endDate: range.endDate,
      [valueKey]: evaluation.total
    };
  }
  return {
    group: Object.keys(records).length > 0 ? { definitionVersion, records } : null,
    failedPeriods,
    eligiblePeriods: ranges.map(({ period }) => period),
    ...(failureCode ? { failureCode } : {})
  };
}

function historyEndDate(now) {
  return addCalendarDays(new Date(now).toISOString().slice(0, 10), -3);
}

function isCompatibleNewsletterHistoryRecord(record, selection, family, providerMetric, recordedSince, now) {
  const valueKey = family === "newsletterEmailOpens" ? "opens" : "clicks";
  if (!isValidNewsletterEngagementRecord(record, valueKey, "reported-history") ||
      record.startDate !== recordedSince ||
      record.scopeId !== newsletterEngagementHistoryScopeFingerprint(selection, family, providerMetric, recordedSince)) {
    return false;
  }
  const collected = Date.parse(record.collectedAt);
  return collected <= now && record.endDate === historyEndDate(collected);
}

function makeNewsletterEngagementHistoryRecord({ selection, family, valueKey, providerMetric,
  recordedSince, endDate, total, collectedAt }) {
  return {
    basis: "reported-history",
    collectedAt,
    scopeId: newsletterEngagementHistoryScopeFingerprint(selection, family, providerMetric, recordedSince),
    publication: { ...NEWSLETTER_PUBLICATION, language: "en" },
    timeZone: "UTC",
    startDate: recordedSince,
    endDate,
    [valueKey]: total
  };
}

function historyMetricResult({ selection, family, valueKey, providerMetric, recordedSince, historyEnd,
  rowsByDate, collectedAt, historyComplete }) {
  if (recordedSince > historyEnd) return { record: null };
  const evaluation = evaluateNewsletterEngagementInterval({
    startDate: recordedSince,
    endDate: historyEnd,
    rowsByDate,
    providerMetric,
    complete: historyComplete
  });
  if (evaluation.failureCode) return { record: null, failureCode: evaluation.failureCode };
  return {
    record: makeNewsletterEngagementHistoryRecord({
      selection, family, valueKey, providerMetric, recordedSince, endDate: historyEnd,
      total: evaluation.total, collectedAt
    })
  };
}

async function completeNewsletterEngagementHistory(state, context) {
  const { selection, recordedSince, historyEnd, finiteStart, apiKey, failedChunks, rowsByDate, collectedAt } = state;
  const historyChunks = recordedSince < finiteStart
    ? newsletterEngagementChunksForRange(recordedSince, addCalendarDays(finiteStart, -1))
    : [];
  let historyComplete = !failedChunks.some(({ startDate, endDate }) =>
    startDate <= historyEnd && recordedSince <= endDate);
  for (let index = 0; historyComplete && index < historyChunks.length; index += 4) {
    if (typeof context?.getRemainingTimeInMillis === "function" &&
        context.getRemainingTimeInMillis() < 40_000) {
      historyComplete = false;
      break;
    }
    const batch = historyChunks.slice(index, index + 4);
    const outcomes = await Promise.all(batch.map(async (chunk) => {
      try {
        return await requestNewsletterEngagementChunk(selection, apiKey, chunk, { fetch: state.fetch });
      } catch (error) {
        if (!(error instanceof CollectorError)) throw error;
        return null;
      }
    }));
    if (outcomes.includes(null)) {
      historyComplete = false;
      break;
    }
    for (const rows of outcomes) {
      for (const row of rows) {
        rowsByDate.set(row.date, retainedNewsletterEngagementRow(row));
      }
    }
  }

  const opens = historyMetricResult({
    selection, family: "newsletterEmailOpens", valueKey: "opens", providerMetric: "total_opens",
    recordedSince, historyEnd, rowsByDate, collectedAt, historyComplete
  });
  const verifiedClicks = historyMetricResult({
    selection, family: "newsletterEmailVerifiedClicks", valueKey: "clicks",
    providerMetric: "total_verified_clicks", recordedSince, historyEnd, rowsByDate, collectedAt,
    historyComplete
  });
  return { opens, verifiedClicks };
}

function newsletterEngagementFailureResult(code, ranges, historyEnabled) {
  const eligiblePeriods = ranges.map(({ period }) => period);
  return {
    group: null,
    failedPeriods: eligiblePeriods,
    eligiblePeriods,
    failureCode: code,
    ...(historyEnabled ? { historyFailed: true } : {})
  };
}

async function collectNewsletterEngagements(value, env, recordedSince, options = {}) {
  const historyEnabled = recordedSince !== undefined;
  const definitionVersion = historyEnabled ? 2 : 1;
  let selection;
  let apiKey;
  let setupError;
  try {
    selection = validateNewsletterSelection(value);
    apiKey = options.readBeehiivApiKey
      ? await options.readBeehiivApiKey(env)
      : await readBeehiivApiKey(env);
  } catch (error) {
    if (!(error instanceof CollectorError)) throw error;
    setupError = error;
  }

  // Keep one UTC anchor for all finite and historical activity ranges. The
  // credential read is deliberately complete before this instant is sampled.
  const activityDate = options.now === undefined ? new Date() : options.now instanceof Date ? options.now : new Date(options.now);
  if (Number.isNaN(activityDate.getTime())) throw fail("MEASUREMENT_NOW_INVALID");
  const activityCollectedAt = activityDate.toISOString();
  const activityNow = Date.parse(activityCollectedAt);
  const ranges = newsletterEngagementRanges(activityNow);
  if (setupError) {
    return {
      opens: newsletterEngagementFailureResult(setupError.code, ranges, historyEnabled),
      verifiedClicks: newsletterEngagementFailureResult(setupError.code, ranges, historyEnabled),
      activityNow
    };
  }

  const chunks = newsletterEngagementChunks(ranges);
  const rowsByDate = new Map();
  const failedChunks = [];
  let failureCode;
  for (const chunk of chunks) {
    try {
      const rows = await requestNewsletterEngagementChunk(selection, apiKey, chunk, { fetch: options.fetch });
      for (const row of rows) {
        rowsByDate.set(row.date, retainedNewsletterEngagementRow(row));
      }
    } catch (error) {
      if (!(error instanceof CollectorError)) throw error;
      failedChunks.push(chunk);
      failureCode ??= error.code;
    }
  }

  const opens = makeNewsletterEngagementMetricResult({
    selection, family: "newsletterEmailOpens", valueKey: "opens", providerMetric: "total_opens",
    ranges, rowsByDate, failedChunks, collectedAt: activityCollectedAt, definitionVersion
  });
  const verifiedClicks = makeNewsletterEngagementMetricResult({
    selection, family: "newsletterEmailVerifiedClicks", valueKey: "clicks", providerMetric: "total_verified_clicks",
    ranges, rowsByDate, failedChunks, collectedAt: activityCollectedAt, definitionVersion
  });
  if (failureCode) {
    opens.failureCode ??= failureCode;
    verifiedClicks.failureCode ??= failureCode;
  }
  const historyState = historyEnabled ? {
    selection,
    recordedSince,
    historyEnd: historyEndDate(activityNow),
    finiteStart: ranges.reduce((earliest, range) => range.startDate < earliest ? range.startDate : earliest,
      ranges[0].startDate),
    apiKey,
    fetch: options.fetch,
    failedChunks,
    rowsByDate,
    collectedAt: activityCollectedAt
  } : undefined;
  return { opens, verifiedClicks, historyState, activityNow };
}

// Public SQL acquisition reuses the same finite and historical range
// evaluator as the legacy public collector. The returned groups retain their
// established scope IDs and reported-history semantics; callers only need to
// materialize the selected record as a typed SQL observation.
async function acquireNewsletterEngagement(selectionValue, env = {}, now = Date.now(), options = {}) {
  const selection = validateNewsletterSelection({ id: NEWSLETTER_PUBLICATION.id, ...selectionValue });
  const result = await collectNewsletterEngagements(selection, env, options.recordedSince, {
    ...options,
    now,
    readBeehiivApiKey: options.readBeehiivApiKey
  });
  if (result.historyState) {
    const history = await completeNewsletterEngagementHistory(result.historyState, options.context);
    for (const [key, value] of [["opens", history.opens.record], ["verifiedClicks", history.verifiedClicks.record]]) {
      if (!value) continue;
      const current = result[key].group;
      result[key].group = {
        definitionVersion: 2,
        records: { ...(current?.records ?? {}), total: value }
      };
    }
  }
  return {
    observedAt: new Date(result.activityNow).toISOString(),
    opens: result.opens.group,
    verifiedClicks: result.verifiedClicks.group,
    ...(result.opens.failureCode ? { opensFailure: result.opens.failureCode } : {}),
    ...(result.verifiedClicks.failureCode ? { verifiedClicksFailure: result.verifiedClicks.failureCode } : {})
  };
}

function caylentBlogUrl() {
  const url = new URL(CAYLENT_BLOG_ENDPOINT);
  url.searchParams.set("author", CAYLENT_AUTHOR_NAME);
  url.searchParams.set("limit", String(CAYLENT_PAGE_SIZE));
  return url.toString();
}

function isTransientStatus(status) {
  return status === 408 || status === 425 || status === 429 || (status >= 500 && status <= 599);
}

async function fetchJson(url, sourceId, page, options = {}) {
  const fetchImpl = options.fetch ?? globalThis.fetch;
  if (typeof fetchImpl !== "function") throw fail("SOURCE_NETWORK_FAILED");
  for (let attempt = 0; attempt <= MAX_TRANSIENT_RETRIES; attempt += 1) {
    let response;
    try {
      const requestOptions = {
        method: options.method ?? "GET",
        headers: options.headers ?? { accept: "application/json" },
        signal: AbortSignal.timeout(options.timeoutMs ?? REQUEST_TIMEOUT_MS)
      };
      if (Object.hasOwn(options, "body")) requestOptions.body = options.body;
      if (options.redirect !== undefined) requestOptions.redirect = options.redirect;
      response = await fetchImpl(url, requestOptions);
    } catch (error) {
      if (options.noRedirectRetry === true && options.redirect === "error" && isRejectedRedirect(error)) {
        throw fail("SOURCE_REDIRECT_REJECTED");
      }
      if (attempt < MAX_TRANSIENT_RETRIES) {
        log("warn", { event: "content_stats_source_retry", sourceId, page, reason: "network" });
        continue;
      }
      throw fail("SOURCE_NETWORK_FAILED");
    }

    const status = response && response.status;
    if (!response || typeof response.ok !== "boolean" || !Number.isInteger(status)) {
      throw fail("SOURCE_RESPONSE_INVALID");
    }
    if (!response.ok) {
      if (isTransientStatus(status) && attempt < MAX_TRANSIENT_RETRIES) {
        log("warn", { event: "content_stats_source_retry", sourceId, page, status });
        continue;
      }
      throw fail(`SOURCE_HTTP_${status}`);
    }

    try {
      if (options.responseType === "text") {
        return await readResponseText(response, options);
      }
      if (options.maxDecodedBytes === undefined) return await response.json();
      const raw = await readResponseText(response, options);
      try { return JSON.parse(raw); } catch { throw fail("SOURCE_JSON_INVALID"); }
    } catch (error) {
      if (error instanceof CollectorError) throw error;
      throw fail("SOURCE_JSON_INVALID");
    }
  }

  throw fail("SOURCE_NETWORK_FAILED");
}

async function fetchText(url, sourceId, page, options = {}) {
  return fetchJson(url, sourceId, page, {
    ...options,
    headers: options.headers ?? { accept: "text/html" },
    maxDecodedBytes: options.maxDecodedBytes ?? MAX_DECODED_SOURCE_BODY_BYTES,
    responseType: "text"
  });
}

async function readResponseText(response, options = {}) {
  const maxDecodedBytes = options.maxDecodedBytes ?? MAX_DECODED_SOURCE_BODY_BYTES;
  const tooLargeCode = options.tooLargeCode ?? "SOURCE_BODY_TOO_LARGE";
  const readFailedCode = options.readFailedCode ?? "SOURCE_BODY_READ_FAILED";
  let raw;
  if (response.body && typeof response.body.getReader === "function") {
    raw = await readBoundedBody(response, {
      maxBytes: maxDecodedBytes, tooLargeCode, readFailedCode
    });
  } else if (typeof response.text === "function") {
    raw = await response.text();
    if (Buffer.byteLength(raw, "utf8") > maxDecodedBytes) throw fail(tooLargeCode);
  } else {
    throw fail(readFailedCode);
  }
  if (typeof raw !== "string") throw fail(readFailedCode);
  return raw;
}

function isRejectedRedirect(error) {
  let current = error;
  for (let depth = 0; depth < 4 && current; depth += 1) {
    if (typeof current.message === "string" && /unexpected redirect/i.test(current.message)) return true;
    current = current.cause;
  }
  return false;
}

function supportedGoogleSearchRanges(searchConsole, now) {
  const collectionDate = localDateAt(GOOGLE_SEARCH_TIME_ZONE, now);
  const endDate = addCalendarDays(collectionDate, -3);
  const rangeByPeriod = {
    "7d": { startDate: addCalendarDays(endDate, -6), endDate },
    "30d": { startDate: addCalendarDays(endDate, -29), endDate },
    "90d": { startDate: addCalendarDays(endDate, -89), endDate },
    "12m": { startDate: addCalendarMonths(addCalendarDays(endDate, 1), -12), endDate }
  };
  const yearStart = `${collectionDate.slice(0, 4)}-01-01`;
  if (yearStart <= endDate) rangeByPeriod.ytd = { startDate: yearStart, endDate };

  const ordinaryRanges = GOOGLE_SEARCH_PERIODS
    .filter((period) => Object.hasOwn(rangeByPeriod, period))
    .filter((period) => rangeByPeriod[period].startDate >= searchConsole.availableSince)
    .map((period) => ({ period, ...rangeByPeriod[period] }));

  const history = googleSearchHistoryRange(searchConsole, collectionDate, endDate);
  return history ? [...ordinaryRanges, history] : ordinaryRanges;
}

function googleSearchHistoryRange(searchConsole, collectionDate, endDate) {
  if (searchConsole.historyMonths === undefined) return null;
  const earliestStart = addCalendarMonths(collectionDate, -searchConsole.historyMonths);
  const startDate = searchConsole.availableSince > earliestStart ? searchConsole.availableSince : earliestStart;
  return startDate <= endDate ? { period: "total", startDate, endDate } : null;
}

async function readGoogleOAuthCredentials(env) {
  const parameterArn = requireString(env.GOOGLE_OAUTH_PARAMETER_ARN, "ANALYTICS_CREDENTIAL_INVALID");
  let response;
  try {
    response = await ssm.send(new GetParameterCommand({ Name: parameterArn, WithDecryption: true }));
  } catch {
    throw fail("ANALYTICS_CREDENTIAL_INVALID");
  }

  const parameter = response && response.Parameter;
  if (!isObject(parameter) || typeof parameter.Name !== "string" || parameter.Name.trim() === "" ||
      (parameter.ARN !== undefined && parameter.ARN !== parameterArn) || parameter.Type !== "SecureString" ||
      typeof parameter.Value !== "string" || parameter.Value.trim() === "" ||
      Buffer.byteLength(parameter.Value, "utf8") > 4096) {
    throw fail("ANALYTICS_CREDENTIAL_INVALID");
  }

  let credentials;
  try {
    credentials = JSON.parse(parameter.Value);
  } catch {
    throw fail("ANALYTICS_CREDENTIAL_INVALID");
  }
  if (!exactKeys(credentials, ["clientId", "clientSecret", "refreshToken"])) {
    throw fail("ANALYTICS_CREDENTIAL_INVALID");
  }
  try {
    return {
      clientId: requireString(credentials.clientId, "ANALYTICS_CREDENTIAL_INVALID"),
      clientSecret: requireString(credentials.clientSecret, "ANALYTICS_CREDENTIAL_INVALID"),
      refreshToken: requireString(credentials.refreshToken, "ANALYTICS_CREDENTIAL_INVALID")
    };
  } catch {
    throw fail("ANALYTICS_CREDENTIAL_INVALID");
  }
}

async function refreshGoogleAccessToken(credentials, { fetch: fetchImpl } = {}) {
  const form = new URLSearchParams({
    grant_type: "refresh_token",
    client_id: credentials.clientId,
    client_secret: credentials.clientSecret,
    refresh_token: credentials.refreshToken
  });
  let response;
  try {
    response = await fetchJson(GOOGLE_OAUTH_ENDPOINT, "simple-aws", 1, {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/x-www-form-urlencoded"
      },
      fetch: fetchImpl,
      body: form.toString(),
      redirect: "error"
    });
  } catch {
    throw fail("ANALYTICS_CREDENTIAL_INVALID");
  }
  if (!isObject(response) || typeof response.access_token !== "string" || response.access_token.trim() === "" ||
      typeof response.token_type !== "string" || response.token_type.toLowerCase() !== "bearer" ||
      !Number.isSafeInteger(response.expires_in) || response.expires_in <= 0) {
    throw fail("ANALYTICS_CREDENTIAL_INVALID");
  }
  return response.access_token.trim();
}

async function readGoogleAccessToken(env, { fetch: fetchImpl } = {}) {
  const cacheKey = fetchImpl ? "googleAccessTokenCustomPromise" : "googleAccessTokenPromise";
  if (env[cacheKey]) return env[cacheKey];
  env[cacheKey] = (async () => {
    const credentials = await readGoogleOAuthCredentials(env);
    return refreshGoogleAccessToken(credentials, { fetch: fetchImpl });
  })();
  return env[cacheKey];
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

function directoryViewsScopeFingerprint(analytics, period) {
  const scope = {
    definitionVersion: 1,
    family: "directoryViews",
    metric: "screenPageViews",
    publication: {
      id: analytics.id,
      propertyId: analytics.propertyId,
      language: analytics.language,
      hostname: analytics.hostname
    },
    timeZone: analytics.timeZone,
    ...(period === "total" ? { recordedSince: analytics.recordedSince } : {})
  };
  return createHash("sha256").update(JSON.stringify(scope)).digest("hex");
}

function directoryOutboundClicksScopeFingerprint(analytics, period) {
  const scope = {
    definitionVersion: 1,
    family: "directoryOutboundClicks",
    metric: "eventCount",
    filter: { eventName: "click", outbound: "true" },
    publication: {
      id: analytics.id,
      propertyId: analytics.propertyId,
      language: analytics.language,
      hostname: analytics.hostname
    },
    timeZone: analytics.timeZone,
    ...(period === "total" ? { recordedSince: analytics.recordedSince } : {})
  };
  return createHash("sha256").update(JSON.stringify(scope)).digest("hex");
}

function articleSearchClicksScopeFingerprint(searchConsole) {
  const scope = {
    definitionVersion: 1,
    family: "articleSearchClicks",
    metric: "clicks",
    publication: {
      id: searchConsole.id,
      siteUrl: searchConsole.siteUrl,
      language: searchConsole.language,
      articleUrlPattern: searchConsole.articleUrlPattern
    },
    searchType: "web",
    timeZone: GOOGLE_SEARCH_TIME_ZONE
  };
  return createHash("sha256").update(JSON.stringify(scope)).digest("hex");
}

function articleSearchHistoryScopeFingerprint(searchConsole) {
  const scope = {
    definitionVersion: 2,
    family: "articleSearchClicks",
    metric: "clicks",
    publication: {
      id: searchConsole.id,
      siteUrl: searchConsole.siteUrl,
      language: searchConsole.language,
      articleUrlPattern: searchConsole.articleUrlPattern
    },
    searchType: "web",
    dataState: "final",
    aggregationType: "auto",
    historyMonths: searchConsole.historyMonths,
    timeZone: GOOGLE_SEARCH_TIME_ZONE
  };
  return createHash("sha256").update(JSON.stringify(scope)).digest("hex");
}

function isCompatibleSearchHistoryRecord(record, searchConsole) {
  if (record.scopeId !== articleSearchHistoryScopeFingerprint(searchConsole)) return false;
  const collected = Date.parse(record.collectedAt);
  if (collected > Date.now()) return false;
  const collectionDate = localDateAt(GOOGLE_SEARCH_TIME_ZONE, collected);
  const range = googleSearchHistoryRange(searchConsole, collectionDate, addCalendarDays(collectionDate, -3));
  return range !== null && record.startDate === range.startDate && record.endDate === range.endDate;
}

function validateGoogleReport(response, analytics, expectedMetricName) {
  if (!isObject(response) || !Array.isArray(response.metricHeaders) || response.metricHeaders.length !== 1 ||
      !exactKeys(response.metricHeaders[0], ["name", "type"]) ||
      response.metricHeaders[0].name !== expectedMetricName || response.metricHeaders[0].type !== "TYPE_INTEGER" ||
      (response.dimensionHeaders !== undefined &&
        (!Array.isArray(response.dimensionHeaders) || response.dimensionHeaders.length !== 0)) ||
      response.rowCount !== 1 || !Array.isArray(response.rows) || response.rows.length !== 1 ||
      !exactKeys(response.rows[0], ["metricValues"]) || !Array.isArray(response.rows[0].metricValues) ||
      response.rows[0].metricValues.length !== 1 || !exactKeys(response.rows[0].metricValues[0], ["value"]) ||
      typeof response.rows[0].metricValues[0].value !== "string" ||
      !/^(?:0|[1-9]\d*)$/.test(response.rows[0].metricValues[0].value)) {
    throw fail("ANALYTICS_REPORT_INVALID");
  }

  const value = Number(response.rows[0].metricValues[0].value);
  if (!Number.isSafeInteger(value) || value < 0) throw fail("ANALYTICS_REPORT_INVALID");

  const metadata = response.metadata;
  if (!isObject(metadata) || metadata.timeZone !== analytics.timeZone) {
    throw fail("ANALYTICS_REPORT_INVALID");
  }
  if (Object.hasOwn(metadata, "subjectToThresholding") && typeof metadata.subjectToThresholding !== "boolean") {
    throw fail("ANALYTICS_REPORT_INVALID");
  }
  if (Object.hasOwn(metadata, "dataLossFromOtherRow") && typeof metadata.dataLossFromOtherRow !== "boolean") {
    throw fail("ANALYTICS_REPORT_INVALID");
  }
  if (Object.hasOwn(metadata, "samplingMetadatas") &&
      (!Array.isArray(metadata.samplingMetadatas) || metadata.samplingMetadatas.some((item) => !isObject(item)))) {
    throw fail("ANALYTICS_REPORT_INVALID");
  }
  if (Object.hasOwn(metadata, "dataTruncationReasons") &&
      (!Array.isArray(metadata.dataTruncationReasons) || metadata.dataTruncationReasons.some((reason) => typeof reason !== "string"))) {
    throw fail("ANALYTICS_REPORT_INVALID");
  }
  if (Object.hasOwn(metadata, "dataTruncationDateRanges") &&
      (!Array.isArray(metadata.dataTruncationDateRanges) || metadata.dataTruncationDateRanges.some((range) =>
        !exactKeys(range, ["startDate", "endDate"]) || !isRealIsoDate(range.startDate) || !isRealIsoDate(range.endDate) ||
        range.startDate > range.endDate))) {
    throw fail("ANALYTICS_REPORT_INVALID");
  }
  if (Object.hasOwn(metadata, "dataTruncationDate") && !isRealIsoDate(metadata.dataTruncationDate)) {
    throw fail("ANALYTICS_REPORT_INVALID");
  }
  if (Object.hasOwn(metadata, "emptyReason") && typeof metadata.emptyReason !== "string") {
    throw fail("ANALYTICS_REPORT_INVALID");
  }
  if ((metadata.dataTruncationReasons?.length ?? 0) > 0 ||
      (metadata.dataTruncationDateRanges?.length ?? 0) > 0 ||
      Object.hasOwn(metadata, "dataTruncationDate") ||
      (metadata.emptyReason !== undefined && metadata.emptyReason !== "")) {
    throw fail("ANALYTICS_REPORT_UNAVAILABLE");
  }

  const qualifications = [];
  if ((metadata.samplingMetadatas?.length ?? 0) > 0) qualifications.push("sampled");
  if (metadata.subjectToThresholding === true) qualifications.push("thresholding");
  if (metadata.dataLossFromOtherRow === true) qualifications.push("other-row");
  return { value, qualifications };
}

async function requestGoogleReport(analytics, accessToken, range, collectedAt, { fetch: fetchImpl } = {}) {
  const url = `${GOOGLE_ANALYTICS_ENDPOINT}${analytics.propertyId}:runReport`;
  const body = {
    dateRanges: [{ startDate: range.startDate, endDate: range.endDate }],
    metrics: [{ name: "screenPageViews" }],
    dimensionFilter: {
      andGroup: {
        expressions: [
          { filter: { fieldName: "hostName", stringFilter: { matchType: "EXACT", value: analytics.hostname, caseSensitive: true } } },
          { filter: { fieldName: "pagePath", stringFilter: { matchType: "FULL_REGEXP", value: analytics.articlePathPattern, caseSensitive: true } } }
        ]
      }
    }
  };
  const response = await fetchJson(url, "simple-aws", range.period, {
    method: "POST",
    headers: {
      accept: "application/json",
      "content-type": "application/json",
      authorization: `Bearer ${accessToken}`
    },
    body: JSON.stringify(body),
    redirect: "error", fetch: fetchImpl
  });
  const result = validateGoogleReport(response, analytics, "screenPageViews");
  return {
    basis: range.period === "total" ? "recorded-total" : "period",
    collectedAt,
    scopeId: articleViewsScopeFingerprint(analytics, range.period),
    publication: { ...GOOGLE_ANALYTICS_PUBLICATION, language: analytics.language },
    timeZone: analytics.timeZone,
    startDate: range.startDate,
    endDate: range.endDate,
    views: result.value,
    qualifications: result.qualifications
  };
}

async function requestDirectoryGoogleReport(analytics, accessToken, range, collectedAt, { fetch: fetchImpl } = {}) {
  const url = `${GOOGLE_ANALYTICS_ENDPOINT}${analytics.propertyId}:runReport`;
  const body = {
    dateRanges: [{ startDate: range.startDate, endDate: range.endDate }],
    metrics: [{ name: "screenPageViews" }],
    dimensionFilter: {
      andGroup: {
        expressions: [{
          filter: {
            fieldName: "hostName",
            stringFilter: { matchType: "EXACT", value: analytics.hostname, caseSensitive: true }
          }
        }]
      }
    }
  };
  const response = await fetchJson(url, "donde-aprendo-aws", range.period, {
    method: "POST",
    headers: {
      accept: "application/json",
      "content-type": "application/json",
      authorization: `Bearer ${accessToken}`
    },
    body: JSON.stringify(body),
    redirect: "error", fetch: fetchImpl
  });
  const result = validateGoogleReport(response, analytics, "screenPageViews");
  return {
    basis: range.period === "total" ? "recorded-total" : "period",
    collectedAt,
    scopeId: directoryViewsScopeFingerprint(analytics, range.period),
    publication: { ...DIRECTORY_ANALYTICS_PUBLICATION, language: analytics.language },
    timeZone: analytics.timeZone,
    startDate: range.startDate,
    endDate: range.endDate,
    views: result.value,
    qualifications: result.qualifications
  };
}

async function requestDirectoryOutboundClickReport(analytics, accessToken, range, collectedAt, { fetch: fetchImpl } = {}) {
  const url = `${GOOGLE_ANALYTICS_ENDPOINT}${analytics.propertyId}:runReport`;
  const body = {
    dateRanges: [{ startDate: range.startDate, endDate: range.endDate }],
    metrics: [{ name: "eventCount" }],
    dimensionFilter: {
      andGroup: {
        expressions: [
          {
            filter: {
              fieldName: "hostName",
              stringFilter: { matchType: "EXACT", value: analytics.hostname, caseSensitive: true }
            }
          },
          {
            filter: {
              fieldName: "eventName",
              stringFilter: { matchType: "EXACT", value: "click", caseSensitive: true }
            }
          },
          {
            filter: {
              fieldName: "outbound",
              stringFilter: { matchType: "EXACT", value: "true", caseSensitive: true }
            }
          }
        ]
      }
    }
  };
  const response = await fetchJson(url, "donde-aprendo-aws", range.period, {
    method: "POST",
    headers: {
      accept: "application/json",
      "content-type": "application/json",
      authorization: `Bearer ${accessToken}`
    },
    body: JSON.stringify(body),
    redirect: "error", fetch: fetchImpl
  });
  const result = validateGoogleReport(response, analytics, "eventCount");
  return {
    basis: range.period === "total" ? "recorded-total" : "period",
    collectedAt,
    scopeId: directoryOutboundClicksScopeFingerprint(analytics, range.period),
    publication: { ...DIRECTORY_ANALYTICS_PUBLICATION, language: analytics.language },
    timeZone: analytics.timeZone,
    startDate: range.startDate,
    endDate: range.endDate,
    clicks: result.value,
    qualifications: result.qualifications
  };
}

function audienceHistoryRange(selection, month, now) {
  const monthStart = `${month}-01`;
  const monthEnd = addCalendarDays(`${addCalendarMonths(`${month}-01`, 1)}-01`, -1);
  const closedEnd = addCalendarDays(localDateAt(selection.timeZone, now), -3);
  const endDate = monthEnd < closedEnd ? monthEnd : closedEnd;
  const recordedSince = selection.backfillSince ?? selection.historyRecordedSince ?? selection.recordedSince;
  const startDate = recordedSince > monthStart ? recordedSince : monthStart;
  return startDate <= endDate ? { startDate, endDate } : null;
}

function ga4HistoryPartialDays(source, selection, range, rows) {
  const partialDays = [];
  // The first observed host day proves recorded activity, not the exact time
  // tracking began. Preserve that uncertainty without discarding later days.
  if (selection.backfillSince && range.startDate <= selection.backfillSince &&
      range.endDate >= selection.backfillSince) partialDays.push(selection.backfillSince);
  if (source === ROBOT_SOURCE &&
      "2026-12-07" >= range.startDate && "2026-12-07" <= range.endDate) {
    partialDays.push("2026-12-07");
  }
  if (source === DONDE_SOURCE && selection.hostname === DIRECTORY_ANALYTICS_HOSTNAME) {
    for (const day of GA4_EVIDENCED_HOST_COVERAGE_GAPS[source] ?? []) {
      if (day >= range.startDate && day <= range.endDate && !rows.some((row) => row.date === day)) partialDays.push(day);
    }
  }
  return partialDays.sort();
}

function audienceHistoryReportBody(selection, range, report, source = DONDE_SOURCE) {
  const languageDimension = source === ROBOT_SOURCE ? ["customEvent:content_language"] : [];
  const definitions = {
    traffic: { dimensions: ["date", "pagePath", ...languageDimension], metric: "screenPageViews" },
    sessions: { dimensions: ["date"], metric: "sessions" },
    inbound: { dimensions: ["date", "landingPage", "sessionSource", "sessionMedium", "sessionCampaignName", ...languageDimension], metric: "sessions" },
    outbound: { dimensions: ["date", "pagePath", "linkDomain", ...languageDimension], metric: "eventCount" }
  };
  const definition = definitions[report];
  const expressions = [{ filter: { fieldName: "hostName", stringFilter: { matchType: "EXACT", value: selection.hostname, caseSensitive: true } } }];
  if (report === "outbound") expressions.push(
    { filter: { fieldName: "eventName", stringFilter: { matchType: "EXACT", value: "click", caseSensitive: true } } },
    { filter: { fieldName: "outbound", stringFilter: { matchType: "EXACT", value: "true", caseSensitive: true } } }
  );
  return {
    dateRanges: [{ startDate: range.startDate, endDate: range.endDate }],
    limit: PERSONAL_HISTORY_MAX_ROWS,
    dimensions: definition.dimensions.map((name) => ({ name })),
    metrics: [{ name: definition.metric }],
    dimensionFilter: { andGroup: { expressions } }
  };
}

async function requestAudienceHistoryReport(selection, accessToken, range, report, collectedAt, source = DONDE_SOURCE, context,
  { preservePeers = false } = {}) {
  try {
    return await requestAudienceHistoryRange(selection, accessToken, range, report, collectedAt, source, context, { preservePeers });
  } catch (error) {
    if (!(error instanceof CollectorError) || error.code !== "ANALYTICS_REPORT_TOO_LARGE" ||
        range.startDate === range.endDate) throw error;
    // Daily dimensions make these halves disjoint. Both must succeed before
    // replacing the monthly report; a successful prefix is never confirmed.
    const days = Math.floor((Date.parse(range.endDate) - Date.parse(range.startDate)) / 86_400_000);
    const midpoint = addCalendarDays(range.startDate, Math.floor(days / 2));
    const first = await requestAudienceHistoryReport(selection, accessToken,
      { startDate: range.startDate, endDate: midpoint }, report, collectedAt, source, context, { preservePeers });
    const second = await requestAudienceHistoryReport(selection, accessToken,
      { startDate: addCalendarDays(midpoint, 1), endDate: range.endDate }, report, collectedAt, source, context, { preservePeers });
    const rows = [...first.rows, ...second.rows];
    if (rows.length > PERSONAL_HISTORY_MAX_ROWS) throw fail("ANALYTICS_REPORT_TOO_LARGE");
    const qualifications = [...new Set([...(first.qualifications ?? []), ...(second.qualifications ?? [])])];
    const partialDays = [...(first.partialDays ?? []), ...(second.partialDays ?? [])];
    return { ...first, endDate: range.endDate, rows,
      status: first.status === "complete" && second.status === "complete" ? "complete" : "partial",
      ...(qualifications.length ? { qualifications } : {}), ...(partialDays.length ? { partialDays } : {}) };
  }
}

async function requestAudienceHistoryRange(selection, accessToken, range, report, collectedAt, source, context,
  { preservePeers = false } = {}) {
  if (typeof context?.getRemainingTimeInMillis === "function" &&
      context.getRemainingTimeInMillis() < PERSONAL_HISTORY_RESERVE_MS) throw fail("HISTORY_DEFERRED");
  const body = audienceHistoryReportBody(selection, range, report, source);
  const response = await fetchJson(`${GOOGLE_ANALYTICS_ENDPOINT}${selection.propertyId}:runReport`, source, report, {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json", authorization: `Bearer ${accessToken}` },
    body: JSON.stringify(body), redirect: "error", fetch: context?.fetch, maxDecodedBytes: PERSONAL_HISTORY_MAX_BYTES,
    tooLargeCode: "ANALYTICS_REPORT_TOO_LARGE", readFailedCode: "ANALYTICS_REPORT_BODY_READ_FAILED"
  });
  if (!isObject(response) || !isObject(response.metadata) || response.metadata.timeZone !== selection.timeZone) {
    throw fail("ANALYTICS_REPORT_INVALID");
  }
  if (Number.isSafeInteger(response.rowCount) && response.rowCount > PERSONAL_HISTORY_MAX_ROWS) {
    throw fail("ANALYTICS_REPORT_TOO_LARGE");
  }
  const normalized = normalizeGa4Rows(response, { ...range, report, source, preservePeer: preservePeers });
  const partialDays = ga4HistoryPartialDays(source, selection, range, normalized.rows);
  const qualifications = [...normalized.qualifications];
  // The first Robot day is partial for every report, but the duplicate
  // pageview caveat is meaningful only for traffic. Keep this note out of
  // sessions, inbound, and outbound while still exposing their partial day.
  if (source === ROBOT_SOURCE && report === "traffic" && partialDays.includes("2026-12-07")) {
    qualifications.push("partial-day-overlap");
  }
  if (source === DONDE_SOURCE && partialDays.some((day) =>
      GA4_EVIDENCED_HOST_COVERAGE_GAPS[source]?.includes(day))) {
    qualifications.push("missing-host-coverage");
  }
  return {
    startDate: range.startDate,
    endDate: range.endDate,
    observedAt: collectedAt,
    // A partial day is carried in `partialDays` so day-level consumers can
    // exclude only that date while complete report-wide coverage remains
    // usable for the rest of the interval.
    status: normalized.qualifications.length > 0 ? "partial" : "complete",
    rows: normalized.rows,
    ...(qualifications.length > 0 ? { qualifications } : {}),
    ...(partialDays.length > 0 ? { partialDays } : {}),
    scopeId: ga4ScopeFingerprint(source, report, selection),
    timeZone: selection.timeZone
  };
}

function requestDondeSignupReport(env, month, now, options = {}) {
  env.dondeSignupReports ??= new Map();
  const cacheKey = `${month}\u0000${options.fetch || options.readApiKey ? "custom" : "default"}`;
  if (!env.dondeSignupReports.has(cacheKey)) env.dondeSignupReports.set(cacheKey, fetchDondeSignupReport(env, month, now, options));
  return env.dondeSignupReports.get(cacheKey);
}

async function fetchDondeSignupReport(env, month, now, { fetch: fetchImpl, readApiKey } = {}) {
  const currentDate = utcDateAt(now);
  const monthEnd = addCalendarDays(`${addCalendarMonths(`${month}-01`, 1)}-01`, -1);
  const requestEnd = monthEnd < currentDate ? addCalendarDays(monthEnd, 1) : currentDate;
  const startDate = `${month}-01`;
  if (startDate >= requestEnd) throw fail("DONDE_SIGNUPS_RANGE_EMPTY");
  const key = readApiKey ? await readApiKey(env) : await readDondeSignupsApiKey(env);
  const response = await fetchJson(`${DONDE_APRENDO_ORIGIN}/api/internal/audience-metrics/?start=${encodeURIComponent(startDate)}&end=${encodeURIComponent(requestEnd)}`,
    DONDE_SOURCE, "verified-signups", {
      headers: { accept: "application/json", "x-api-key": key }, redirect: "error", fetch: fetchImpl,
      maxDecodedBytes: MAX_DECODED_SOURCE_BODY_BYTES,
      tooLargeCode: "SOURCE_BODY_TOO_LARGE", readFailedCode: "SOURCE_BODY_READ_FAILED"
    });
  if (response?.schemaVersion !== 1 || response.reportingTimezone !== "UTC" || response.accountLanguage !== "unassigned" ||
      !isObject(response.range) || response.range.start !== startDate || response.range.end !== requestEnd ||
      !isRealIsoDate(response.range.start) || !isRealIsoDate(response.range.end) || response.range.start >= response.range.end) {
    throw fail("DONDE_SIGNUPS_REPORT_INVALID");
  }
  const generatedAt = response.generatedAt;
  if (typeof generatedAt !== "string" || !isCanonicalCollectedAt(generatedAt) || Date.parse(generatedAt) > Date.now()) {
    throw fail("DONDE_SIGNUPS_REPORT_INVALID");
  }
  const endDate = addCalendarDays(response.range.end, -1);
  return { response, observedAt: generatedAt, endDate };
}

async function collectGooglePeriods(ranges, requestRecord, { definitionVersion = 1 } = {}) {
  const eligiblePeriods = ranges.map(({ period }) => period);
  if (ranges.length === 0) return { group: null, failedPeriods: [], eligiblePeriods };
  // Keep concurrency within one fixed, bounded family; callers still run families sequentially.
  const outcomes = await Promise.allSettled(ranges.map(async (range) => requestRecord(range)));
  const records = {};
  const failedPeriods = [];
  let failureCode;
  for (let index = 0; index < ranges.length; index += 1) {
    const outcome = outcomes[index];
    const period = ranges[index].period;
    if (outcome.status === "fulfilled") {
      records[period] = outcome.value;
    } else {
      const { reason: error } = outcome;
      if (!(error instanceof CollectorError)) throw error;
      failedPeriods.push(period);
      failureCode ??= error.code;
    }
  }

  return {
    group: Object.keys(records).length > 0 ? { definitionVersion, records } : null,
    failedPeriods,
    eligiblePeriods,
    ...(failureCode ? { failureCode } : {})
  };
}

async function collectArticleViews(analytics, accessToken, collectedAt, now, { fetch: fetchImpl } = {}) {
  const ranges = supportedGoogleViewRanges(analytics, now);
  return collectGooglePeriods(ranges, (range) => requestGoogleReport(analytics, accessToken, range, collectedAt, { fetch: fetchImpl }));
}

async function collectDirectoryViews(analytics, accessToken, collectedAt, now, { fetch: fetchImpl } = {}) {
  const ranges = supportedDirectoryViewRanges(analytics, now);
  return collectGooglePeriods(ranges, (range) => requestDirectoryGoogleReport(analytics, accessToken, range, collectedAt, { fetch: fetchImpl }));
}

async function collectDirectoryOutboundClicks(analytics, accessToken, collectedAt, now, { fetch: fetchImpl } = {}) {
  const ranges = supportedDirectoryViewRanges(analytics, now);
  return collectGooglePeriods(ranges, (range) => requestDirectoryOutboundClickReport(analytics, accessToken, range, collectedAt, { fetch: fetchImpl }));
}

// The personal selector's historical interval is the proven window used by
// the four route reports. Visitors can be recovered separately for an older
// month when the operator has a dated GA4 result, without relabelling that
// month as tracked traffic or changing the active selector.
function personalVisitorHistoryMonthRange(selection, month, now) {
  const current = personalHistoryRangeForMonth(selection, month, now);
  if (current) return current;
  const historicalStart = selection.historical?.startDate;
  const monthStart = `${month}-01`;
  const monthEnd = addCalendarDays(addCalendarMonths(`${month}-01`, 1), -1);
  const closedEnd = addCalendarDays(localDateAt(selection.timeZone, now), -3);
  if (!historicalStart || monthEnd >= historicalStart || monthStart > closedEnd) return null;
  return { startDate: monthStart, endDate: monthEnd < closedEnd ? monthEnd : closedEnd, partial: true };
}

function personalHistoryReportBody(selection, accessToken, range, kind) {
  const definitions = {
    traffic: {
      dimensions: ["date", "pagePath"],
      metrics: ["screenPageViews"]
    },
    inbound: {
      dimensions: ["date", "landingPage", "sessionSource", "sessionMedium", "sessionCampaignName"],
      metrics: ["sessions"]
    },
    outbound: {
      dimensions: ["date", "pagePath", "linkDomain"],
      metrics: ["eventCount"]
    },
    sessions: {
      dimensions: ["date"],
      metrics: ["sessions"]
    },
    visitors: {
      dimensions: ["newVsReturning"],
      metrics: ["totalUsers"]
    }
  };
  const definition = definitions[kind];
  const expressions = [{
    filter: {
      fieldName: "hostName",
      stringFilter: { matchType: "EXACT", value: selection.hostname, caseSensitive: true }
    }
  }];
  if (kind === "outbound") {
    expressions.push(
      { filter: { fieldName: "eventName", stringFilter: { matchType: "EXACT", value: "click", caseSensitive: true } } },
      { filter: { fieldName: "outbound", stringFilter: { matchType: "EXACT", value: "true", caseSensitive: true } } }
    );
  }
  expressions.push({
    notExpression: {
      filter: {
        fieldName: "sessionCampaignName",
        inListFilter: { values: PERSONAL_VERIFICATION_CAMPAIGNS, caseSensitive: true }
      }
    }
  });
  return {
    dateRanges: [{ startDate: range.startDate, endDate: range.endDate }],
    limit: PERSONAL_HISTORY_MAX_ROWS,
    dimensions: definition.dimensions.map((name) => ({ name })),
    metrics: definition.metrics.map((name) => ({ name })),
    dimensionFilter: { andGroup: { expressions } }
  };
}

function validatePersonalDimensionReport(response, selection, kind) {
  const definitions = {
    traffic: { dimensions: ["date", "pagePath"], metric: "screenPageViews" },
    inbound: { dimensions: ["date", "landingPage", "sessionSource", "sessionMedium", "sessionCampaignName"], metric: "sessions" },
    outbound: { dimensions: ["date", "pagePath", "linkDomain"], metric: "eventCount" },
    sessions: { dimensions: ["date"], metric: "sessions" },
    visitors: { dimensions: ["newVsReturning"], metric: "totalUsers" }
  };
  const definition = definitions[kind];
  let responseBytes;
  try { responseBytes = Buffer.byteLength(JSON.stringify(response), "utf8"); } catch { throw fail("ANALYTICS_REPORT_INVALID"); }
  const emptyReportShape = isObject(response) && !Object.hasOwn(response, "rows") && !Object.hasOwn(response, "rowCount");
  if (responseBytes > PERSONAL_HISTORY_MAX_BYTES || !isObject(response) || !Array.isArray(response.metricHeaders) || response.metricHeaders.length !== 1 ||
      !exactKeys(response.metricHeaders[0], ["name", "type"]) || response.metricHeaders[0].name !== definition.metric ||
      response.metricHeaders[0].type !== "TYPE_INTEGER" || !Array.isArray(response.dimensionHeaders) ||
      response.dimensionHeaders.length !== definition.dimensions.length ||
      response.dimensionHeaders.some((header, index) => !exactKeys(header, ["name"]) || header.name !== definition.dimensions[index]) ||
      !emptyReportShape && (!Number.isSafeInteger(response.rowCount) || response.rowCount < 0 ||
        response.rowCount > PERSONAL_HISTORY_MAX_ROWS || !Array.isArray(response.rows) || response.rows.length !== response.rowCount)) {
    throw fail("ANALYTICS_REPORT_INVALID");
  }
  const metadata = response.metadata;
  if (!isObject(metadata) || metadata.timeZone !== selection.timeZone) throw fail("ANALYTICS_REPORT_INVALID");
  if (Object.hasOwn(metadata, "subjectToThresholding") && typeof metadata.subjectToThresholding !== "boolean" ||
      Object.hasOwn(metadata, "dataLossFromOtherRow") && typeof metadata.dataLossFromOtherRow !== "boolean" ||
      Object.hasOwn(metadata, "samplingMetadatas") && (!Array.isArray(metadata.samplingMetadatas) ||
        metadata.samplingMetadatas.some((item) => !isObject(item)))) {
    throw fail("ANALYTICS_REPORT_INVALID");
  }
  if (metadata.dataLossFromOtherRow === true || metadata.subjectToThresholding === true ||
      (metadata.samplingMetadatas?.length ?? 0) > 0) {
    // The rows are usable, but the report must remain visibly partial.
  }
  const qualifications = [];
  if ((metadata.samplingMetadatas?.length ?? 0) > 0) qualifications.push("sampled");
  if (metadata.subjectToThresholding === true) qualifications.push("thresholding");
  if (metadata.dataLossFromOtherRow === true) qualifications.push("other-row");
  const rows = (emptyReportShape ? [] : response.rows).map((row) => {
    if (!isObject(row) || !Array.isArray(row.dimensionValues) || row.dimensionValues.length !== definition.dimensions.length ||
        row.dimensionValues.some((value) => !isObject(value) || !exactKeys(value, ["value"]) || typeof value.value !== "string") ||
        !Array.isArray(row.metricValues) || row.metricValues.length !== 1 ||
        !isObject(row.metricValues[0]) || !exactKeys(row.metricValues[0], ["value"]) ||
        typeof row.metricValues[0].value !== "string" || !/^(?:0|[1-9]\d*)$/.test(row.metricValues[0].value)) {
      throw fail("ANALYTICS_REPORT_INVALID");
    }
    const value = Number(row.metricValues[0].value);
    if (!Number.isSafeInteger(value) || value < 0) throw fail("ANALYTICS_REPORT_INVALID");
    return { dimensions: row.dimensionValues.map(({ value: dimension }) => dimension), value };
  });
  return { rows, qualifications };
}

function normalizedPersonalPath(value) {
  if (typeof value !== "string" || value.trim() !== value || value === "") return null;
  if (["(not set)", "(none)", "(unknown)", "(direct)"].includes(value.toLowerCase())) return null;
  let parsed;
  try { parsed = new URL(value, "https://guilleojeda.com"); } catch { return null; }
  if (parsed.origin !== "https://guilleojeda.com" || parsed.pathname.includes("//")) return null;
  const path = parsed.pathname === "" ? "/" : parsed.pathname;
  return path.length > 1 ? path.replace(/\/+$/, "") || "/" : path;
}

function personalLanguage(path) {
  return path === "/es" || path.startsWith("/es/") ? "es" : "en";
}

function normalizedPersonalToken(value, fallback = "unknown") {
  if (typeof value !== "string" || value === "" || value === "(not set)" || value === "(direct)") return fallback;
  return /^[A-Za-z0-9._-]{1,128}$/.test(value) ? value : fallback;
}

function withPersonalLanguageBasis(row, path) {
  return { ...row, languageBasis: path ? "path" : "legacy" };
}

function personalSourceId(source) {
  const value = String(source ?? "").trim().toLowerCase();
  const known = {
    "simple-aws": "simple-aws", simpleaws: "simple-aws", "newsletter.simpleaws.dev": "simple-aws", "simpleaws.dev": "simple-aws",
    "dondeaprendoaws.com": "donde-aprendo-aws", "www.dondeaprendoaws.com": "donde-aprendo-aws", "donde-aprendo-aws": "donde-aprendo-aws",
    "robotrunner.io": "robot-runner", "robotrunner.guilleojeda.com": "robot-runner", "www.robotrunner.guilleojeda.com": "robot-runner", "robot-runner": "robot-runner",
    "blog.guilleojeda.com": "cloudy-things", "cloudy-things": "cloudy-things",
    "builder.aws.com": "builder-center", "builder-center": "builder-center",
    caylent: "caylent", "caylent.com": "caylent", "www.caylent.com": "caylent",
    "linkedin.com": "linkedin-articles", "www.linkedin.com": "linkedin-articles", "es.linkedin.com": "linkedin-articles",
    "linkedin": "linkedin-articles",
    "dev.to": "dev-community", "www.dev.to": "dev-community", "awsforengineers.com": "aws-for-engineers",
    "www.awsforengineers.com": "aws-for-engineers", "spainclouds.com": "spainclouds", "www.spainclouds.com": "spainclouds",
    "hackernoon.com": "hackernoon", "www.hackernoon.com": "hackernoon", medium: "medium", "medium.com": "medium",
    "www.medium.com": "medium", google: "search", "google.com": "search", "www.google.com": "search",
    bing: "search", "bing.com": "search", "www.bing.com": "search", duckduckgo: "search",
    "duckduckgo.com": "search", "www.duckduckgo.com": "search", search: "search"
  };
  return known[value] ?? (value === "" || value === "(direct)" ? "direct" : "external");
}

function personalDestinationId(domain) {
  const value = String(domain ?? "").trim().toLowerCase().replace(/^www\./, "");
  return personalSourceId(value);
}

function safePersonalPeer(value, fallback) {
  if (typeof value !== "string" || value.length > 128) return fallback;
  return ["(direct)", "(not set)", "(none)", "(unknown)"].includes(value) ||
    /^[A-Za-z0-9._-]{1,128}$/.test(value) ? value : fallback;
}

function normalizePersonalRows(kind, reportRows, { preservePeers = false } = {}) {
  const merged = new Map();
  for (const row of reportRows) {
    if (kind === "visitors") {
      const population = row.dimensions[0];
      const metric = population === "new" ? "ga4-new" : population === "returning" ? "ga4-returning" : "ga4-unassigned";
      // These are unique users per population. Never add duplicate buckets.
      if (merged.has(metric)) throw fail("ANALYTICS_REPORT_INVALID");
      merged.set(metric, { metric, value: row.value });
      continue;
    }
    const [rawDate, ...dimensions] = row.dimensions;
    if (!/^\d{8}$/.test(rawDate)) throw fail("ANALYTICS_REPORT_INVALID");
    const date = `${rawDate.slice(0, 4)}-${rawDate.slice(4, 6)}-${rawDate.slice(6, 8)}`;
    if (!isRealIsoDate(date)) throw fail("ANALYTICS_REPORT_INVALID");
    let normalized;
    if (kind === "traffic") {
      const path = normalizedPersonalPath(dimensions[0]);
      normalized = withPersonalLanguageBasis({ date, language: path ? personalLanguage(path) : "unassigned", path, views: row.value }, path);
    } else if (kind === "inbound") {
      const path = normalizedPersonalPath(dimensions[0]);
      const sourceId = preservePeers ? safePersonalPeer(dimensions[1], "unknown") : personalSourceId(dimensions[1]);
      normalized = withPersonalLanguageBasis({
        date, language: path ? personalLanguage(path) : "unassigned", path, sourceId,
        medium: normalizedPersonalToken(dimensions[2], "unknown"), campaign: normalizedPersonalToken(dimensions[3], "unknown"),
        sessions: row.value
      }, path);
    } else if (kind === "outbound") {
      const path = normalizedPersonalPath(dimensions[0]);
      const destinationId = preservePeers ? safePersonalPeer(dimensions[1], "external") : personalDestinationId(dimensions[1]);
      normalized = withPersonalLanguageBasis({ date, language: path ? personalLanguage(path) : "unassigned", path, destinationId, clicks: row.value }, path);
    } else {
      normalized = { date, sessions: row.value };
    }
    const identity = Object.entries(normalized)
      .filter(([key]) => key !== "views" && key !== "sessions" && key !== "clicks" && key !== "languageBasis")
      .map(([key, value]) => `${key}=${value}`).join("\u0000");
    const previous = merged.get(identity);
    if (previous) {
      const valueKey = kind === "traffic" ? "views" : kind === "inbound" ? "sessions" : kind === "outbound" ? "clicks" : "sessions";
      previous[valueKey] += normalized[valueKey];
      if (!Number.isSafeInteger(previous[valueKey])) throw fail("ANALYTICS_REPORT_INVALID");
    } else merged.set(identity, normalized);
  }
  const rows = [...merged.values()].sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)));
  return rows;
}

async function requestPersonalHistoryReport(selection, accessToken, range, kind, collectedAt, partial = false, partialDays = [],
  { fetch: fetchImpl, preservePeers = false } = {}) {
  const url = `${GOOGLE_ANALYTICS_ENDPOINT}${selection.propertyId}:runReport`;
  const body = personalHistoryReportBody(selection, accessToken, range, kind);
  const response = await fetchJson(url, "personal-site", kind, {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json", authorization: `Bearer ${accessToken}` },
    body: JSON.stringify(body),
    redirect: "error",
    fetch: fetchImpl,
    maxDecodedBytes: PERSONAL_HISTORY_MAX_BYTES,
    tooLargeCode: "ANALYTICS_REPORT_TOO_LARGE",
    readFailedCode: "ANALYTICS_REPORT_BODY_READ_FAILED"
  });
  const result = validatePersonalDimensionReport(response, selection, kind);
  const normalized = normalizePersonalRows(kind, result.rows, { preservePeers });
  const rows = normalized
    .filter((row) => kind === "visitors" || row.date >= range.startDate && row.date <= range.endDate);
  const status = partial || result.qualifications.length > 0 ? "partial" : "complete";
  // GA4 omits zero rows. Only an entirely measured window can prove
  // that an omitted population has zero users.
  const completeWindow = status === "complete" && partialDays.length === 0;
  if (kind === "visitors" && completeWindow) {
    for (const metric of ["ga4-new", "ga4-returning", "ga4-unassigned"]) {
      if (!rows.some(row => row.metric === metric)) rows.push({ metric, value: 0 });
    }
  }
  const observations = kind === "visitors" ? rows.map((row) => ({
    id: `${row.metric}:${range.startDate}:${range.endDate}`,
    metric: row.metric,
    subjectKey: `${range.startDate}|${range.endDate}|${row.metric}`,
    value: row.value,
    unit: "users",
    period: "period",
    periodKey: "period",
    periodStart: range.startDate,
    periodEnd: addCalendarDays(range.endDate, 1),
    asOf: null,
    observedAt: collectedAt,
    basis: "period",
    provenance: { source: "ga4", population: row.metric.slice("ga4-".length) },
    coverage: completeWindow ? "complete" : "partial"
  })) : [];
  return {
    startDate: range.startDate,
    endDate: range.endDate,
    observedAt: collectedAt,
    status,
    rows: kind === "visitors" ? [] : rows,
    ...(observations.length ? { observations } : {}),
    ...(status === "complete" && partialDays.length > 0 ? { partialDays: partialDays.slice() } : {}),
    ...(result.qualifications.length > 0 ? { qualifications: result.qualifications } : {})
  };
}

function validateSearchConsoleResponse(response) {
  if (!isObject(response) || response.responseAggregationType !== "byPage" ||
      !Array.isArray(response.rows) || response.rows.length !== 1 || !isObject(response.rows[0])) {
    throw fail("SEARCH_CONSOLE_REPORT_INVALID");
  }
  const row = response.rows[0];
  if (Object.hasOwn(row, "keys") && (!Array.isArray(row.keys) || row.keys.length !== 0) ||
      !Object.hasOwn(row, "clicks") || !Number.isSafeInteger(row.clicks) || row.clicks < 0) {
    throw fail("SEARCH_CONSOLE_REPORT_INVALID");
  }
  const metadata = response.metadata;
  if (metadata !== undefined && !isObject(metadata)) throw fail("SEARCH_CONSOLE_REPORT_INVALID");
  if (metadata && (Object.hasOwn(metadata, "first_incomplete_date") ||
      Object.hasOwn(metadata, "first_incomplete_hour"))) {
    throw fail("SEARCH_CONSOLE_REPORT_UNAVAILABLE");
  }
  return { clicks: row.clicks };
}

async function requestGoogleSearchReport(searchConsole, accessToken, range, collectedAt, { fetch: fetchImpl } = {}) {
  const url = `https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(searchConsole.siteUrl)}/searchAnalytics/query`;
  const body = {
    startDate: range.startDate,
    endDate: range.endDate,
    type: "web",
    dataState: "final",
    aggregationType: "auto",
    dimensionFilterGroups: [{
      groupType: "and",
      filters: [{
        dimension: "page",
        operator: "includingRegex",
        expression: searchConsole.articleUrlPattern
      }]
    }]
  };
  const response = await fetchJson(url, "simple-aws-search", range.period, {
    method: "POST",
    headers: {
      accept: "application/json",
      "content-type": "application/json",
      authorization: `Bearer ${accessToken}`
    },
    body: JSON.stringify(body),
    redirect: "error", fetch: fetchImpl
  });
  const result = validateSearchConsoleResponse(response);
  const history = range.period === "total";
  return {
    basis: history ? "available-history" : "period",
    collectedAt,
    scopeId: history
      ? articleSearchHistoryScopeFingerprint(searchConsole)
      : articleSearchClicksScopeFingerprint(searchConsole),
    publication: { ...GOOGLE_ANALYTICS_PUBLICATION, language: searchConsole.language },
    timeZone: GOOGLE_SEARCH_TIME_ZONE,
    startDate: range.startDate,
    endDate: range.endDate,
    clicks: result.clicks
  };
}

async function collectArticleSearchClicks(searchConsole, accessToken, collectedAt, now, { fetch: fetchImpl } = {}) {
  const historyEnabled = searchConsole.historyMonths !== undefined;
  const ranges = supportedGoogleSearchRanges(searchConsole, now);
  return collectGooglePeriods(ranges, (range) => requestGoogleSearchReport(searchConsole, accessToken, range, collectedAt, { fetch: fetchImpl }), {
    definitionVersion: historyEnabled ? 2 : 1
  });
}

function decodeCaylentHtml(value) {
  return value
    .replace(/&(?:amp|lt|gt|quot|apos|nbsp);/giu, (entity) => ({
      "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&apos;": "'", "&nbsp;": " "
    }[entity.toLowerCase()] ?? entity))
    .replace(/&#x([0-9a-f]+);/giu, (entity, code) => {
      const value = Number.parseInt(code, 16);
      return Number.isSafeInteger(value) && value <= 0x10ffff ? String.fromCodePoint(value) : entity;
    })
    .replace(/&#(\d+);/gu, (entity, code) => {
      const value = Number(code);
      return Number.isSafeInteger(value) && value <= 0x10ffff ? String.fromCodePoint(value) : entity;
    });
}

function parseCaylentBlogPage(html, now) {
  if (typeof html !== "string" || html.trim() === "") throw fail("SOURCE_ENVELOPE_INVALID");
  const transport = html.replaceAll(String.raw`\"`, '"');
  const filter = transport.match(/"filters":\{"query":"","author":"([^"]+)","category":"","type":"","limit":(\d+)\},"total":(\d+)/u);
  if (!filter || filter[1] !== CAYLENT_AUTHOR_NAME || Number(filter[2]) < CAYLENT_PAGE_SIZE) {
    throw fail("SOURCE_ENVELOPE_INVALID");
  }
  const total = Number(filter[3]);
  if (!Number.isSafeInteger(total) || total < 0) throw fail("SOURCE_ENVELOPE_INVALID");
  if (total > Number(filter[2])) throw fail("SOURCE_PAGE_CAP_REACHED");

  const cards = [];
  // Match inside one link. A preceding navigation link can otherwise steal
  // the first article's title and date while preserving the expected count.
  const links = /<a\b[^>]*\bhref="(\/blog\/[^"?#]+)"[^>]*>([\s\S]*?)<\/a>/giu;
  for (const [, path, body] of html.matchAll(links)) {
    const match = body.match(/<h3\b[^>]*>([\s\S]*?)<\/h3>[\s\S]*?<time\b[^>]*\bdateTime="([^"]+)"[^>]*>/iu);
    if (!match) continue;
    const title = decodeCaylentHtml(match[1].replace(/<[^>]*>/gu, "")).trim();
    const publishedAt = requireString(match[2], "SOURCE_RECORD_INVALID");
    if (!title || articleInventoryInstant(publishedAt) === null) throw fail("SOURCE_RECORD_INVALID");
    if (cards.some((card) => card.path === path)) throw fail("SOURCE_RECORD_INVALID");
    cards.push({ path, title, publishedAt });
  }
  if (cards.length !== total) throw fail("SOURCE_ENVELOPE_INVALID");

  const publications = cards.map(({ path, title, publishedAt }) => {
    const url = normalizedCaylentUrl(`https://caylent.com${path}`);
    const parsedTimestamp = articleInventoryInstant(publishedAt);
    if (parsedTimestamp === null || parsedTimestamp > now) throw fail("SOURCE_RECORD_INVALID");
    return {
      sourceId: "caylent",
      providerId: null,
      title,
      identityTitle: normalizedTitle(title),
      language: "en",
      publishedAt,
      url,
      emailOnly: false
    };
  });
  return { publications, pages: 1 };
}

async function fetchCaylentPage(source, now, { fetch: fetchImpl } = {}) {
  const html = await fetchText(caylentBlogUrl(), source.id, 1, {
    fetch: fetchImpl,
    redirect: "error",
    noRedirectRetry: true
  });
  return parseCaylentBlogPage(html, now);
}

async function fetchBuilderPage(source, cursor, page, { fetch: fetchImpl } = {}) {
  const url = new URL(`${BUILDER_API_ENDPOINT}${encodeURIComponent(source.authorId)}`);
  url.searchParams.set("pageSize", String(BUILDER_PAGE_SIZE));
  if (cursor !== "") url.searchParams.set("cursor", cursor);
  const envelope = await fetchJson(url.toString(), source.id, page, { fetch: fetchImpl });
  if (!isObject(envelope) || !Array.isArray(envelope.articles)) throw fail("BUILDER_ENVELOPE_INVALID");
  if (!Number.isSafeInteger(envelope.resultsSize) || envelope.resultsSize < 0 ||
      envelope.resultsSize !== envelope.articles.length) {
    throw fail("BUILDER_ENVELOPE_INVALID");
  }
  if (Object.hasOwn(envelope, "cursor") && typeof envelope.cursor !== "string") {
    throw fail("BUILDER_ENVELOPE_INVALID");
  }
  return { articles: envelope.articles, nextCursor: envelope.cursor ?? "" };
}

async function fetchBeehiivPostsPage(source, apiKey, page, includeStats = false, { fetch: fetchImpl } = {}) {
  const url = new URL(`${BEEHIIV_API_ENDPOINT}${encodeURIComponent(source.publicationId)}/posts`);
  url.searchParams.set("status", "confirmed");
  url.searchParams.set("platform", "all");
  url.searchParams.set("hidden_from_feed", "all");
  url.searchParams.set("limit", String(BEEHIIV_POST_PAGE_SIZE));
  url.searchParams.set("page", String(page));
  url.searchParams.set("order_by", "publish_date");
  url.searchParams.set("direction", "asc");
  if (includeStats) url.searchParams.set("expand[]", "stats");
  return fetchJson(url.toString(), source.id, page, {
    headers: { accept: "application/json", authorization: `Bearer ${apiKey}` },
    redirect: "error", fetch: fetchImpl
  });
}

function validateBeehiivPostsPage(envelope, requestedPage) {
  if (!isObject(envelope) || !Array.isArray(envelope.data) ||
      !Number.isSafeInteger(envelope.limit) || envelope.limit !== BEEHIIV_POST_PAGE_SIZE ||
      !Number.isSafeInteger(envelope.page) || envelope.page !== requestedPage ||
      !Number.isSafeInteger(envelope.total_results) || envelope.total_results < 0 ||
      !Number.isSafeInteger(envelope.total_pages) || envelope.total_pages < 0) {
    throw fail("BEEHIIV_PAGINATION_INVALID");
  }

  const expectedPages = envelope.total_results === 0
    ? 0
    : Math.ceil(envelope.total_results / BEEHIIV_POST_PAGE_SIZE);
  if (envelope.total_pages !== expectedPages) throw fail("BEEHIIV_PAGINATION_INVALID");

  const expectedRows = envelope.total_results === 0
    ? 0
    : Math.min(BEEHIIV_POST_PAGE_SIZE, envelope.total_results - (requestedPage - 1) * BEEHIIV_POST_PAGE_SIZE);
  if (expectedRows < 0 || envelope.data.length !== expectedRows) throw fail("BEEHIIV_PAGINATION_INVALID");
  return {
    totalResults: envelope.total_results,
    totalPages: envelope.total_pages
  };
}

function eligibleBeehiivPublication(record, source, now, { catalogMetadata = false } = {}) {
  if (!isObject(record)) throw fail("BEEHIIV_POST_INVALID");

  const providerId = requireString(record.id, "BEEHIIV_POST_INVALID");
  const identityTitle = normalizedTitle(record.title);
  const status = record.status;
  if (typeof status !== "string" || !["confirmed", "draft", "archived"].includes(status)) {
    throw fail("BEEHIIV_POST_INVALID");
  }
  if (!["web", "email", "both"].includes(record.platform)) throw fail("BEEHIIV_POST_INVALID");
  if (!Number.isSafeInteger(record.publish_date)) throw fail("BEEHIIV_POST_INVALID");

  const publishedAt = record.publish_date * 1000;
  if (!Number.isFinite(new Date(publishedAt).getTime())) throw fail("BEEHIIV_POST_INVALID");
  if (status !== "confirmed" || publishedAt > now) return null;

  const emailOnly = record.platform === "email";
  let url = null;
  if (!emailOnly && record.web_url !== undefined && record.web_url !== null) {
    if (typeof record.web_url !== "string") {
      if (catalogMetadata) throw fail("BEEHIIV_POST_INVALID");
    } else if (catalogMetadata) {
      try {
        url = normalizedArticleDestination(source.id, record.web_url);
      } catch {
        throw fail("BEEHIIV_POST_INVALID");
      }
    } else {
      url = record.web_url;
    }
  }

  return {
    sourceId: source.id,
    providerId,
    title: record.title,
    identityTitle,
    language: source.language,
    publishedAt: new Date(publishedAt).toISOString(),
    url,
    channel: record.platform,
    emailOnly
  };
}

async function collectSimpleAws(source, now, env, {
  catalogMetadata = false, includeStats = false, includePostId = false, fetch: fetchImpl, readBeehiivApiKey: readApiKey, cache
} = {}) {
  if (cache instanceof Map) {
    const cacheKey = `beehiiv-posts:${source.publicationId}:${source.language ?? ""}:${now}`;
    const cached = cache.get(cacheKey);
    if (cached) return cached;
    const pending = collectSimpleAws(source, now, env, {
      catalogMetadata, includeStats, includePostId, fetch: fetchImpl, readBeehiivApiKey: readApiKey
    });
    // Keep a rejected promise for this invocation too. A failed complete page
    // set must not be retried once per historical month in the same refresh.
    cache.set(cacheKey, pending);
    return pending;
  }
  const apiKey = readApiKey
    ? await readApiKey(source)
    : await readBeehiivApiKey(env);
  const publications = [];
  const providerIds = new Set();
  const postStats = [];
  let statsAvailable = includeStats;
  let totalResults = null;
  let totalPages = null;
  let collectedRows = 0;

  let page = 1;
  while (true) {
    let envelope;
    try {
      envelope = await fetchBeehiivPostsPage(source, apiKey, page, statsAvailable, { fetch: fetchImpl });
    } catch (error) {
      if (!statsAvailable || !(error instanceof CollectorError)) throw error;
      statsAvailable = false;
      envelope = await fetchBeehiivPostsPage(source, apiKey, page, false, { fetch: fetchImpl });
    }
    const pagination = validateBeehiivPostsPage(envelope, page);

    if (totalResults === null) {
      totalResults = pagination.totalResults;
      totalPages = pagination.totalPages;
      if (totalPages > MAX_BEEHIIV_POST_PAGES) throw fail("BEEHIIV_PAGE_CAP_REACHED");
    } else if (pagination.totalResults !== totalResults || pagination.totalPages !== totalPages) {
      throw fail("BEEHIIV_PAGINATION_INVALID");
    }

    for (const record of envelope.data) {
      if (!isObject(record)) throw fail("BEEHIIV_POST_INVALID");
      const providerId = requireString(record.id, "BEEHIIV_POST_INVALID");
      if (providerIds.has(providerId)) throw fail("BEEHIIV_POST_ID_REPEATED");
      providerIds.add(providerId);
      collectedRows += 1;
      const publication = eligibleBeehiivPublication(record, source, now, { catalogMetadata });
      if (publication) {
        publications.push(publication);
        if (statsAvailable && isObject(record.stats)) {
          try {
            const stats = normalizeBeehiivHistoryPost(record, { language: source.language });
            if (includePostId) stats.providerId = providerId;
            postStats.push(stats);
          }
          catch { statsAvailable = false; }
        }
      }
    }

    if (totalPages === 0 || page === totalPages) break;
    page += 1;
  }

  if (totalResults === null || collectedRows !== totalResults || providerIds.size !== totalResults) {
    throw fail("BEEHIIV_PAGINATION_INVALID");
  }
  return { publications, pages: totalPages === 0 ? 1 : totalPages,
    ...(statsAvailable && postStats.length === publications.length ? { postStats } : {}) };
}

function normalizedCloudyArticleUrl(value) {
  if (typeof value !== "string" || value === "" || value.trim() !== value) {
    throw fail("CLOUDY_RECORD_INVALID");
  }
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw fail("CLOUDY_RECORD_INVALID");
  }
  if (parsed.protocol !== "https:" || parsed.username !== "" || parsed.password !== "") {
    throw fail("CLOUDY_RECORD_INVALID");
  }

  const pathname = parsed.pathname.replace(/\/+$/, "");
  if (pathname === "" || pathname === "/" || pathname.includes("//") || /%(?:2f|5c)/i.test(pathname)) {
    throw fail("CLOUDY_RECORD_INVALID");
  }
  const isCloudyArticle = parsed.hostname.toLowerCase() === CLOUDY_ARTICLE_HOST;
  if (isCloudyArticle) {
    const reserved = new Set(["/archive", "/rss.xml", "/sitemap.xml", "/recommendations"]);
    if (parsed.port !== "" || parsed.search !== "" || parsed.hash !== "" ||
        !/^\/[^/]+$/.test(pathname) || reserved.has(pathname)) {
      throw fail("CLOUDY_RECORD_INVALID");
    }
    return { url: `${CLOUDY_ARTICLE_ORIGIN}${pathname}`, isCloudyArticle: true };
  }

  return {
    url: `${parsed.origin}${pathname}${parsed.search}${parsed.hash}`,
    isCloudyArticle: false
  };
}

function parseCloudyPublishedDate(value) {
  if (typeof value !== "string") return null;
  const match = value.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?(Z|[+-]\d{2}:\d{2})$/);
  if (!match || !isRealIsoDate(match[1])) return null;
  if (Number(match[2]) > 23 || Number(match[3]) > 59 || Number(match[4]) > 59) return null;
  const offset = match[6];
  if (offset !== "Z") {
    const offsetMatch = offset.match(/^[+-](\d{2}):(\d{2})$/);
    if (!offsetMatch || Number(offsetMatch[1]) > 23 || Number(offsetMatch[2]) > 59) return null;
  }
  const parsed = Date.parse(value);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function normalizedCloudyAuthorName(value) {
  if (typeof value !== "string") throw fail("CLOUDY_USER_INVALID");
  const normalized = value.replace(/[\s\p{White_Space}]+/gu, " ").trim();
  if (normalized === "") throw fail("CLOUDY_USER_INVALID");
  return normalized;
}

function parseCloudyHashnodeResponse(envelope, { includeViews = false } = {}) {
  if (!isObject(envelope) || !Object.hasOwn(envelope, "data") ||
      Object.keys(envelope).some((key) => key !== "data" && key !== "extensions") ||
      (Object.hasOwn(envelope, "extensions") && !isObject(envelope.extensions)) ||
      !isObject(envelope.data) || !exactKeys(envelope.data, ["user"])) {
    throw fail("CLOUDY_RESPONSE_INVALID");
  }
  const user = envelope.data.user;
  if (!isObject(user) || !exactKeys(user, ["username", "name", "posts"])) {
    throw fail("CLOUDY_USER_INVALID");
  }
  if (user.username !== CLOUDY_HASHNODE_USERNAME) throw fail("CLOUDY_USERNAME_INVALID");
  const authorName = normalizedCloudyAuthorName(user.name);
  const posts = user.posts;
  if (!isObject(posts) || !exactKeys(posts, ["edges", "pageInfo"]) || !Array.isArray(posts.edges)) {
    throw fail("CLOUDY_CONNECTION_INVALID");
  }
  const pageInfo = posts.pageInfo;
  if (!isObject(pageInfo) || !exactKeys(pageInfo, ["hasNextPage", "endCursor"]) ||
      typeof pageInfo.hasNextPage !== "boolean" ||
      !(pageInfo.endCursor === null || (typeof pageInfo.endCursor === "string" && pageInfo.endCursor.trim() !== ""))) {
    throw fail("CLOUDY_PAGINATION_INVALID");
  }

  const records = posts.edges.map((edge) => {
    const nodeKeys = ["title", "url", "publishedAt"];
    if (!isObject(edge) || !exactKeys(edge, ["node"]) ||
        !isObject(edge.node) ||
        !nodeKeys.every((key) => Object.hasOwn(edge.node, key)) ||
        Object.keys(edge.node).some((key) => !nodeKeys.includes(key) && !(includeViews && key === "views"))) {
      throw fail("CLOUDY_RECORD_INVALID");
    }
    let identityTitle;
    try {
      identityTitle = normalizedTitle(edge.node.title);
    } catch {
      throw fail("CLOUDY_RECORD_INVALID");
    }
    const destination = normalizedCloudyArticleUrl(edge.node.url);
    const publishedAtInstant = parseCloudyPublishedDate(edge.node.publishedAt);
    if (publishedAtInstant === null) throw fail("CLOUDY_DATE_INVALID");
    const views = Number.isSafeInteger(edge.node.views) && edge.node.views >= 0 ? edge.node.views : null;
    return {
      title: edge.node.title,
      identityTitle,
      ...destination,
      publishedAt: edge.node.publishedAt,
      publishedAtInstant,
      ...(includeViews ? { views } : {})
    };
  });

  return {
    authorName,
    records,
    hasNextPage: pageInfo.hasNextPage,
    endCursor: pageInfo.endCursor
  };
}

async function readBoundedBody(response, { maxBytes = MAX_DECODED_SOURCE_BODY_BYTES, tooLargeCode, readFailedCode }) {
  if (response?.body && typeof response.body.getReader === "function") {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    const chunks = [];
    let bytes = 0;
    try {
      while (true) {
        const result = await reader.read();
        if (result.done) break;
        const text = decoder.decode(result.value, { stream: true });
        bytes += Buffer.byteLength(text, "utf8");
        if (bytes > maxBytes) {
          await reader.cancel();
          throw fail(tooLargeCode);
        }
        chunks.push(text);
      }
      const tail = decoder.decode();
      bytes += Buffer.byteLength(tail, "utf8");
      if (bytes > maxBytes) throw fail(tooLargeCode);
      chunks.push(tail);
      return chunks.join("");
    } catch (error) {
      if (error instanceof CollectorError) throw error;
      try { await reader.cancel(); } catch { /* best effort */ }
      throw fail(readFailedCode);
    }
  }

  throw fail(readFailedCode);
}

async function fetchCloudyHashnodePage(after, page, { includeViews = false, fetch: fetchImpl } = {}) {
  const requestFetch = fetchImpl ?? globalThis.fetch;
  if (typeof requestFetch !== "function") throw fail("SOURCE_NETWORK_FAILED");
  const body = JSON.stringify({
    query: includeViews ? CLOUDY_HASHNODE_REACH_QUERY : CLOUDY_HASHNODE_QUERY,
    variables: { username: CLOUDY_HASHNODE_USERNAME, after }
  });
  for (let attempt = 0; attempt <= MAX_TRANSIENT_RETRIES; attempt += 1) {
    let response;
    try {
      response = await requestFetch(CLOUDY_HASHNODE_ENDPOINT, {
        method: "POST",
        headers: { accept: "application/json", "content-type": "application/json" },
        body,
        redirect: "error",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
      });
    } catch (error) {
      if (isRejectedRedirect(error)) throw fail("SOURCE_REDIRECT_REJECTED");
      if (attempt < MAX_TRANSIENT_RETRIES) {
        log("warn", { event: "content_stats_source_retry", sourceId: "cloudy-things", page, reason: "network" });
        continue;
      }
      throw fail("SOURCE_NETWORK_FAILED");
    }
    if (!response || typeof response.ok !== "boolean" || !Number.isInteger(response.status)) {
      throw fail("SOURCE_RESPONSE_INVALID");
    }
    if (!response.ok) {
      if (isTransientStatus(response.status) && attempt < MAX_TRANSIENT_RETRIES) {
        log("warn", { event: "content_stats_source_retry", sourceId: "cloudy-things", page, status: response.status });
        continue;
      }
      throw fail(`SOURCE_HTTP_${response.status}`);
    }

    let raw;
    try {
      raw = await readBoundedBody(response, {
        tooLargeCode: "CLOUDY_BODY_TOO_LARGE",
        readFailedCode: "CLOUDY_BODY_READ_FAILED"
      });
    } catch (error) {
      if (error instanceof CollectorError && error.code === "CLOUDY_BODY_READ_FAILED" &&
          attempt < MAX_TRANSIENT_RETRIES) {
        log("warn", { event: "content_stats_source_retry", sourceId: "cloudy-things", page, reason: "body" });
        continue;
      }
      throw error;
    }

    let envelope;
    try {
      envelope = JSON.parse(raw);
    } catch {
      throw fail("CLOUDY_JSON_INVALID");
    }
    if (isObject(envelope) && Object.hasOwn(envelope, "errors")) {
      if (!Array.isArray(envelope.errors) || envelope.errors.length === 0) {
        throw fail("CLOUDY_RESPONSE_INVALID");
      }
      const allInternal = envelope.errors.every((error) => isObject(error) && isObject(error.extensions) &&
        error.extensions.code === "INTERNAL_SERVER_ERROR");
      if (allInternal && attempt < MAX_TRANSIENT_RETRIES) {
        log("warn", { event: "content_stats_source_retry", sourceId: "cloudy-things", page, reason: "graphql" });
        continue;
      }
      throw fail("CLOUDY_GRAPHQL_ERRORS");
    }
    return envelope;
  }
  throw fail("SOURCE_NETWORK_FAILED");
}

async function fetchNativeArticleIndex({ url, sourceId, errorPrefix, fetch: fetchImpl }) {
  const requestFetch = fetchImpl ?? globalThis.fetch;
  if (typeof requestFetch !== "function") throw fail("SOURCE_NETWORK_FAILED");
  for (let attempt = 0; attempt <= MAX_TRANSIENT_RETRIES; attempt += 1) {
    let response;
    try {
      response = await requestFetch(url, {
        method: "GET",
        headers: { accept: "application/json" },
        redirect: "error",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
      });
    } catch (error) {
      if (isRejectedRedirect(error)) throw fail("SOURCE_REDIRECT_REJECTED");
      if (attempt < MAX_TRANSIENT_RETRIES) {
        log("warn", { event: "content_stats_source_retry", sourceId, page: 1, reason: "network" });
        continue;
      }
      throw fail("SOURCE_NETWORK_FAILED");
    }

    if (!response || typeof response.ok !== "boolean" || !Number.isInteger(response.status)) {
      throw fail("SOURCE_RESPONSE_INVALID");
    }
    if (!response.ok) {
      if (isTransientStatus(response.status) && attempt < MAX_TRANSIENT_RETRIES) {
        log("warn", { event: "content_stats_source_retry", sourceId, page: 1, status: response.status });
        continue;
      }
      throw fail(`SOURCE_HTTP_${response.status}`);
    }

    let raw;
    try {
      raw = await readBoundedBody(response, {
        tooLargeCode: `${errorPrefix}_BODY_TOO_LARGE`,
        readFailedCode: `${errorPrefix}_BODY_READ_FAILED`
      });
    } catch (error) {
      if (error instanceof CollectorError && error.code === `${errorPrefix}_BODY_READ_FAILED` &&
          attempt < MAX_TRANSIENT_RETRIES) {
        log("warn", { event: "content_stats_source_retry", sourceId, page: 1, reason: "body" });
        continue;
      }
      throw error;
    }

    try {
      return JSON.parse(raw);
    } catch {
      throw fail(`${errorPrefix}_INDEX_JSON_INVALID`);
    }
  }

  throw fail("SOURCE_NETWORK_FAILED");
}

function fetchDondeAprendoIndex({ fetch: fetchImpl } = {}) {
  return fetchNativeArticleIndex({
    url: DONDE_APRENDO_INDEX_URL,
    sourceId: "donde-aprendo-aws",
    errorPrefix: "DONDE",
    fetch: fetchImpl
  });
}

function fetchAwsForEngineersIndex({ fetch: fetchImpl } = {}) {
  return fetchNativeArticleIndex({
    url: AWS_FOR_ENGINEERS_INDEX_URL,
    sourceId: "aws-for-engineers",
    errorPrefix: "AWS_FOR_ENGINEERS",
    fetch: fetchImpl
  });
}

async function collectCloudyThings(source, now, { includeViews = false, fetch: fetchImpl } = {}) {
  const publications = [];
  const reachRecords = [];
  const seenCursors = new Set();
  const seenUrls = new Set();
  const sourceAuthorName = source.authorName;
  let after = null;

  for (let page = 1; page <= MAX_CLOUDY_PAGES; page += 1) {
    const envelope = await fetchCloudyHashnodePage(after, page, { includeViews, fetch: fetchImpl });
    const parsed = parseCloudyHashnodeResponse(envelope, { includeViews });
    const authorMatches = parsed.authorName === sourceAuthorName;
    for (const record of parsed.records) {
      if (seenUrls.has(record.url)) throw fail("CLOUDY_URL_REPEATED");
      seenUrls.add(record.url);
      if (!record.isCloudyArticle || !authorMatches || record.publishedAtInstant > now) continue;
      publications.push({
        sourceId: source.id,
        providerId: record.url,
        title: record.title,
        identityTitle: record.identityTitle,
        language: source.language,
        publishedAt: record.publishedAt,
        url: record.url,
        emailOnly: false
      });
      if (includeViews) {
        reachRecords.push({ url: record.url, views: record.views, title: record.title,
          publishedAt: record.publishedAt, language: source.language });
      }
    }

    if (!parsed.hasNextPage) {
      return {
        publications,
        pages: page,
        ...(includeViews ? { reachRecords } : {})
      };
    }
    if (parsed.records.length === 0) throw fail("CLOUDY_PAGINATION_INVALID");
    if (page === MAX_CLOUDY_PAGES) throw fail("CLOUDY_PAGE_CAP_REACHED");
    const nextCursor = parsed.endCursor;
    if (nextCursor === null || seenCursors.has(nextCursor)) throw fail("CLOUDY_CURSOR_REPEATED");
    seenCursors.add(nextCursor);
    after = nextCursor;
  }

  throw fail("CLOUDY_PAGE_CAP_REACHED");
}

function normalizedDondeAprendoArticleUrl(value) {
  if (typeof value !== "string" || value.trim() !== value || value === "") throw fail("DONDE_RECORD_INVALID");
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw fail("DONDE_RECORD_INVALID");
  }
  if (parsed.href !== value || parsed.origin !== DONDE_APRENDO_ORIGIN ||
      parsed.username !== "" || parsed.password !== "" || parsed.search !== "" || parsed.hash !== "" ||
      !/^\/blog\/[^/]+\/$/.test(parsed.pathname) || /%(?:2f|5c)/i.test(parsed.pathname)) {
    throw fail("DONDE_RECORD_INVALID");
  }
  return value;
}

function normalizedDondeAprendoAuthorUrl(value) {
  if (value === null) return null;
  if (typeof value !== "string" || value.trim() !== value || value === "") throw fail("DONDE_AUTHOR_INVALID");
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw fail("DONDE_AUTHOR_INVALID");
  }
  if (parsed.protocol !== "https:" || parsed.username !== "" || parsed.password !== "") {
    throw fail("DONDE_AUTHOR_INVALID");
  }
  return value;
}

function validateDondeAprendoIndex(envelope, now) {
  if (!exactKeys(envelope, ["schemaVersion", "source", "articles"]) ||
      envelope.schemaVersion !== 1 ||
      !exactKeys(envelope.source, ["id", "label"]) ||
      envelope.source.id !== "donde-aprendo-aws" ||
      envelope.source.label !== SOURCE_LABELS["donde-aprendo-aws"] ||
      !Array.isArray(envelope.articles)) {
    throw fail("DONDE_INDEX_INVALID");
  }

  const today = new Date(now).toISOString().slice(0, 10);
  const seenUrls = new Map();
  const publications = [];
  for (const article of envelope.articles) {
    if (!exactKeys(article, ["title", "language", "publishedAt", "url", "author"]) ||
        article.language !== "es" || !isRealIsoDate(article.publishedAt) ||
        !exactKeys(article.author, ["name", "url"])) {
      throw fail("DONDE_RECORD_INVALID");
    }

    const identityTitle = normalizedTitle(article.title);
    const url = normalizedDondeAprendoArticleUrl(article.url);
    const authorName = requireString(article.author.name, "DONDE_AUTHOR_INVALID");
    const authorUrl = normalizedDondeAprendoAuthorUrl(article.author.url);
    const metadata = JSON.stringify([article.title, article.language, article.publishedAt, authorName, authorUrl]);
    const previousMetadata = seenUrls.get(url);
    if (previousMetadata !== undefined) {
      if (previousMetadata !== metadata) throw fail("DONDE_URL_CONTRADICTORY");
      continue;
    }
    seenUrls.set(url, metadata);

    if (authorName !== DONDE_APRENDO_AUTHOR.name) continue;
    if (authorUrl !== DONDE_APRENDO_AUTHOR.url) throw fail("DONDE_AUTHOR_INVALID");
    if (article.publishedAt > today) continue;

    publications.push({
      sourceId: "donde-aprendo-aws",
      providerId: url,
      title: article.title,
      identityTitle,
      language: "es",
      url,
      publishedAt: article.publishedAt,
      emailOnly: false
    });
  }
  return publications;
}

async function collectDondeAprendoAws(source, now, { fetch: fetchImpl } = {}) {
  const envelope = await fetchDondeAprendoIndex({ fetch: fetchImpl });
  const publications = validateDondeAprendoIndex(envelope, now);
  return { publications, pages: 1, indexConfirmed: true };
}

function normalizedAwsForEngineersArticleUrl(value) {
  if (typeof value !== "string" || value.trim() !== value || value === "") throw fail("AWS_FOR_ENGINEERS_RECORD_INVALID");
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw fail("AWS_FOR_ENGINEERS_RECORD_INVALID");
  }
  if (parsed.href !== value || parsed.origin !== AWS_FOR_ENGINEERS_ORIGIN ||
      parsed.username !== "" || parsed.password !== "" || parsed.search !== "" || parsed.hash !== "" ||
      !/^\/blog\/[^/]+\/$/.test(parsed.pathname) || /%(?:2f|5c)/i.test(parsed.pathname)) {
    throw fail("AWS_FOR_ENGINEERS_RECORD_INVALID");
  }
  return value;
}

function normalizedAwsForEngineersAuthorUrl(value) {
  if (value === null) return null;
  if (typeof value !== "string" || value.trim() !== value || value === "") {
    throw fail("AWS_FOR_ENGINEERS_AUTHOR_INVALID");
  }
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw fail("AWS_FOR_ENGINEERS_AUTHOR_INVALID");
  }
  if (parsed.href !== value || !["https:", "http:"].includes(parsed.protocol) ||
      parsed.username !== "" || parsed.password !== "") {
    throw fail("AWS_FOR_ENGINEERS_AUTHOR_INVALID");
  }
  return value;
}

function parseAwsForEngineersTimestamp(value) {
  if (typeof value !== "string") return null;
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:\d{2})$/);
  if (!match) return null;

  const [, yearText, monthText, dayText, hourText, minuteText, secondText, fraction = "", zone] = match;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const hour = Number(hourText);
  const minute = Number(minuteText);
  const second = Number(secondText);
  if (hour > 23 || minute > 59 || second > 59) return null;

  const local = new Date(0);
  local.setUTCFullYear(year, month - 1, day);
  local.setUTCHours(hour, minute, second, 0);
  if (!Number.isFinite(local.getTime()) ||
      local.getUTCFullYear() !== year || local.getUTCMonth() !== month - 1 || local.getUTCDate() !== day ||
      local.getUTCHours() !== hour || local.getUTCMinutes() !== minute || local.getUTCSeconds() !== second) {
    return null;
  }

  let offsetMinutes = 0;
  if (zone !== "Z") {
    const offset = zone.match(/^([+-])(\d{2}):(\d{2})$/);
    const offsetHours = Number(offset[2]);
    const offsetRemainder = Number(offset[3]);
    if (offsetHours > 14 || offsetRemainder > 59 || (offsetHours === 14 && offsetRemainder !== 0)) return null;
    offsetMinutes = (offsetHours * 60 + offsetRemainder) * (offset[1] === "+" ? 1 : -1);
  }

  const utcMilliseconds = local.getTime() - offsetMinutes * 60_000;
  if (!Number.isSafeInteger(utcMilliseconds)) return null;
  const nanosecondFraction = BigInt(fraction.slice(0, 9).padEnd(9, "0") || "0");
  return {
    nanoseconds: BigInt(utcMilliseconds) * 1_000_000n + nanosecondFraction,
    subNanosecondDigits: fraction.slice(9),
    subNanosecondRemainderNonzero: /[1-9]/.test(fraction.slice(9))
  };
}

function awsForEngineersPublicationIsCurrent(value, now, today) {
  if (isRealIsoDate(value)) return value <= today;
  const timestamp = parseAwsForEngineersTimestamp(value);
  if (timestamp === null) throw fail("AWS_FOR_ENGINEERS_RECORD_INVALID");
  const cutoffNanoseconds = BigInt(now) * 1_000_000n;
  return timestamp.nanoseconds < cutoffNanoseconds ||
    timestamp.nanoseconds === cutoffNanoseconds && !timestamp.subNanosecondRemainderNonzero;
}

function validateAwsForEngineersIndex(envelope, now) {
  if (!exactKeys(envelope, ["schemaVersion", "source", "articles"]) ||
      envelope.schemaVersion !== 1 ||
      !exactKeys(envelope.source, ["id", "label"]) ||
      envelope.source.id !== "aws-for-engineers" ||
      envelope.source.label !== SOURCE_LABELS["aws-for-engineers"] ||
      !Array.isArray(envelope.articles)) {
    throw fail("AWS_FOR_ENGINEERS_INDEX_INVALID");
  }

  const today = new Date(now).toISOString().slice(0, 10);
  const seenUrls = new Map();
  const publications = [];
  for (const article of envelope.articles) {
    if (!exactKeys(article, ["title", "language", "publishedAt", "url", "author"]) ||
        article.language !== "en" || typeof article.publishedAt !== "string" ||
        !exactKeys(article.author, ["name", "url"])) {
      throw fail("AWS_FOR_ENGINEERS_RECORD_INVALID");
    }

    const identityTitle = normalizedTitle(article.title);
    const url = normalizedAwsForEngineersArticleUrl(article.url);
    const authorName = requireString(article.author.name, "AWS_FOR_ENGINEERS_AUTHOR_INVALID");
    if (article.author.name !== authorName) throw fail("AWS_FOR_ENGINEERS_AUTHOR_INVALID");
    const authorUrl = normalizedAwsForEngineersAuthorUrl(article.author.url);
    const isCurrent = awsForEngineersPublicationIsCurrent(article.publishedAt, now, today);
    const metadata = JSON.stringify([article.title, article.language, article.publishedAt, authorName, authorUrl]);
    const previousMetadata = seenUrls.get(url);
    if (previousMetadata !== undefined) {
      if (previousMetadata !== metadata) throw fail("AWS_FOR_ENGINEERS_URL_CONTRADICTORY");
      continue;
    }
    seenUrls.set(url, metadata);

    if (authorName !== AWS_FOR_ENGINEERS_AUTHOR.name) continue;
    if (authorUrl !== AWS_FOR_ENGINEERS_AUTHOR.url) throw fail("AWS_FOR_ENGINEERS_AUTHOR_INVALID");
    if (!isCurrent) continue;

    publications.push({
      sourceId: "aws-for-engineers",
      providerId: url,
      title: article.title,
      identityTitle,
      language: "en",
      url,
      publishedAt: article.publishedAt,
      emailOnly: false
    });
  }
  return publications;
}

async function collectAwsForEngineers(source, now, { fetch: fetchImpl } = {}) {
  const envelope = await fetchAwsForEngineersIndex({ fetch: fetchImpl });
  const publications = validateAwsForEngineersIndex(envelope, now);
  return { publications, pages: 1, indexConfirmed: true };
}

function parseDate(value, { optional = false } = {}) {
  if (optional && (value === undefined || value === null)) return null;
  if (typeof value === "number") return isValidDateTimestamp(value) ? value : null;
  if (typeof value !== "string" || value.trim() === "") return null;

  const normalized = value.trim();
  if (/^-?\d+$/.test(normalized)) {
    const numeric = Number(normalized);
    return isValidDateTimestamp(numeric) ? numeric : null;
  }
  const parsed = Date.parse(normalized);
  return isValidDateTimestamp(parsed) ? parsed : null;
}

function isValidDateTimestamp(value) {
  if (!Number.isSafeInteger(value)) return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.getTime() === value;
}

function normalizedTitle(value) {
  try {
    return sharedNormalizeCatalogTitle(value);
  } catch {
    throw fail("ELIGIBLE_TITLE_INVALID");
  }
}

function normalizedCaylentUrl(value) {
  if (typeof value !== "string" || value.trim() === "") throw fail("ELIGIBLE_RECORD_INVALID");
  let parsed;
  try {
    parsed = new URL(value.trim(), "https://caylent.com");
  } catch {
    throw fail("ELIGIBLE_RECORD_INVALID");
  }
  if (parsed.protocol !== "https:" || parsed.hostname.toLowerCase() !== "caylent.com" ||
      parsed.username !== "" || parsed.password !== "") {
    throw fail("ELIGIBLE_RECORD_INVALID");
  }
  const pathname = parsed.pathname.replace(/\/+$/, "");
  if (!pathname.startsWith("/blog/") || pathname.length <= "/blog/".length) {
    throw fail("ELIGIBLE_RECORD_INVALID");
  }
  return `https://caylent.com${pathname}`;
}

function normalizedBuilderArticleId(value) {
  const articleId = requireString(value, "ELIGIBLE_RECORD_INVALID");
  if (!/^\/content\/[^/?#]+$/.test(articleId)) throw fail("ELIGIBLE_RECORD_INVALID");
  return articleId;
}

function normalizedBuilderUrl(articleIdValue, uriValue) {
  const articleId = normalizedBuilderArticleId(articleIdValue);
  const uri = requireString(uriValue, "ELIGIBLE_RECORD_INVALID");
  let parsed;
  try {
    parsed = new URL(uri, "https://builder.aws.com");
  } catch {
    throw fail("ELIGIBLE_RECORD_INVALID");
  }
  if (parsed.protocol !== "https:" || parsed.hostname.toLowerCase() !== "builder.aws.com" ||
      parsed.username !== "" || parsed.password !== "") {
    throw fail("ELIGIBLE_RECORD_INVALID");
  }
  const pathname = parsed.pathname.replace(/\/+$/, "");
  const requiredPrefix = `${articleId}/`;
  if (!pathname.startsWith(requiredPrefix) || pathname.length <= requiredPrefix.length) {
    throw fail("ELIGIBLE_RECORD_INVALID");
  }
  return `https://builder.aws.com${pathname}`;
}

function htmlAttribute(tag, name) {
  const expression = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i");
  const match = tag.match(expression);
  return match ? match.slice(1).find(value => value !== undefined) ?? null : null;
}

function builderArticleDateFromHtml(html, now) {
  if (typeof html !== "string") return null;
  const values = [];
  for (const match of html.matchAll(/<meta\b[^>]*>/giu)) {
    const tag = match[0];
    const property = htmlAttribute(tag, "property");
    const name = htmlAttribute(tag, "name");
    if (property !== "article:published_time" && name !== "article:published_time") continue;
    const value = htmlAttribute(tag, "content");
    if (value === null || articleInventoryInstant(value) === null || articleDateIsAfter(value, now)) return null;
    values.push(value);
  }
  if (values.length === 0 || new Set(values).size !== 1) return null;
  return values[0];
}

async function acquireBuilderArticleDate(publication, now, { fetch: fetchImpl } = {}) {
  const html = await fetchText(publication.url, "builder-center-article", publication.providerId, {
    fetch: fetchImpl,
    redirect: "error",
    noRedirectRetry: true
  });
  return builderArticleDateFromHtml(html, now);
}

function eligibleBuilderPublication(record, source, now, builderArticleDates) {
  if (!isObject(record)) throw fail("SOURCE_RECORD_INVALID");
  const status = requireString(record.status, "BUILDER_RECORD_INVALID");
  if (status !== "LIVE") return null;
  if (!isObject(record.author)) throw fail("BUILDER_RECORD_INVALID");
  const authorId = requireString(record.author.creatorId, "BUILDER_RECORD_INVALID");
  if (authorId !== source.authorId) return null;

  const language = requireString(record.locale, "BUILDER_RECORD_INVALID");
  if (!SUPPORTED_LANGUAGES.has(language)) return null;
  const publishedAt = parseDate(record.lastPublishedAt);
  if (publishedAt === null) throw fail("BUILDER_RECORD_INVALID");
  if (publishedAt > now) return null;

  const identityTitle = normalizedTitle(record.title);
  const articleId = normalizedBuilderArticleId(record.articleId);
  const url = normalizedBuilderUrl(articleId, record.uri);
  return {
    sourceId: source.id,
    providerId: articleId,
    title: record.title,
    identityTitle,
    language,
    publishedAt: builderArticleDates?.get(articleId) ?? null,
    url,
    emailOnly: false
  };
}

async function collectCaylent(source, now, { fetch: fetchImpl, knownCaylentPublications = [] } = {}) {
  const live = await fetchCaylentPage(source, now, { fetch: fetchImpl });
  const knownByUrl = new Map();
  for (const previous of knownCaylentPublications) {
    if (!isObject(previous) || typeof previous.url !== "string" || previous.url === "") continue;
    if (knownByUrl.has(previous.url) && knownByUrl.get(previous.url) !== (previous.providerId ?? null)) {
      throw fail("SOURCE_INVENTORY_INVALID");
    }
    knownByUrl.set(previous.url, previous.providerId ?? null);
  }
  const liveUrls = new Set(live.publications.map((publication) => publication.url));
  for (const previousUrl of knownByUrl.keys()) {
    if (!liveUrls.has(previousUrl)) throw fail("SOURCE_INVENTORY_INCOMPLETE");
  }
  return {
    pages: live.pages,
    publications: live.publications.map(publication => ({ ...publication, providerId: knownByUrl.get(publication.url) ?? null }))
  };
}

async function collectBuilderCenter(source, now, builderArticleDates, { fetch: fetchImpl, knownArticleIds } = {}) {
  const publications = [];
  const requestedCursors = new Set();
  let cursor = "";

  for (let page = 0; page < MAX_BUILDER_PAGES; page += 1) {
    if (requestedCursors.has(cursor)) throw fail("BUILDER_CURSOR_REPEATED");
    requestedCursors.add(cursor);
    const { articles, nextCursor } = await fetchBuilderPage(source, cursor, page + 1, { fetch: fetchImpl });
    for (const record of articles) {
      const publication = eligibleBuilderPublication(record, source, now, builderArticleDates);
      if (publication) publications.push(publication);
    }

    if (nextCursor === "") {
      for (let offset = 0; offset < publications.length; offset += BUILDER_ARTICLE_PAGE_CONCURRENCY) {
        const batch = publications.slice(offset, offset + BUILDER_ARTICLE_PAGE_CONCURRENCY);
        await Promise.all(batch.map(async (publication) => {
          if (knownArticleIds?.has(publication.providerId) || builderArticleDates?.has(publication.providerId)) return;
          try {
            publication.publishedAt = await acquireBuilderArticleDate(publication, now, { fetch: fetchImpl });
          } catch {
            // The listing remains usable when an article page is unavailable or
            // does not expose the authoritative metadata. Aurora preserves an
            // existing trusted/manual date for null acquisitions.
          }
        }));
      }
      return {
        publications,
        pages: page + 1
      };
    }
    if (requestedCursors.has(nextCursor)) throw fail("BUILDER_CURSOR_REPEATED");
    if (page === MAX_BUILDER_PAGES - 1) throw fail("BUILDER_PAGE_CAP_REACHED");
    cursor = nextCursor;
  }

  throw fail("BUILDER_PAGE_CAP_REACHED");
}

function compareArticleStrings(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function articleDateIsAfter(value, cutoffMilliseconds) {
  const timestamp = preciseCatalogTimestamp(value);
  if (timestamp === null) return false;
  const cutoffNanoseconds = BigInt(cutoffMilliseconds) * 1_000_000n;
  return timestamp.nanoseconds > cutoffNanoseconds ||
    timestamp.nanoseconds === cutoffNanoseconds && /[1-9]/.test(timestamp.subNanosecondDigits);
}

/*
 * Catalog acquisition is deliberately separate from the Lambda handler.  The
 * handler keeps its existing S3/state/publication contract, while the catalog
 * CLI can run one source with an injected network and credential boundary.
 * The provider-specific parsers above remain the single extraction path for
 * both callers.
 */
function catalogSource(source) {
  if (!isObject(source) || source.acquisition !== "automatic" || typeof source.id !== "string") {
    throw fail("SOURCE_UNSUPPORTED");
  }
  const selector = source.selector === undefined ? {} : source.selector;
  if (!isObject(selector)) throw fail("INPUT_SCHEMA_INVALID");
  const language = source.language ?? selector.language;

  if (source.id === "caylent") {
    const originality = selector.originality ?? "original";
    if (originality !== "original") throw fail("ORIGINALITY_POLICY_UNSUPPORTED");
    if (!SUPPORTED_LANGUAGES.has(language)) throw fail("LANGUAGE_UNSUPPORTED");
    return {
      id: source.id,
      authorId: requireString(selector.authorId, "INPUT_SCHEMA_INVALID"),
      language: requireString(language, "INPUT_SCHEMA_INVALID"),
      originality
    };
  }
  if (source.id === "builder-center") {
    return {
      id: source.id,
      authorId: requireString(selector.authorId, "INPUT_SCHEMA_INVALID")
    };
  }
  if (source.id === "simple-aws") {
    if (language !== undefined && !SUPPORTED_LANGUAGES.has(language)) throw fail("LANGUAGE_UNSUPPORTED");
    return {
      id: source.id,
      publicationId: requireString(selector.publicationId, "INPUT_SCHEMA_INVALID"),
      language: requireString(language ?? "en", "INPUT_SCHEMA_INVALID"),
      ...(selector.apiKey === undefined ? {} : { apiKey: requireString(selector.apiKey, "INPUT_SCHEMA_INVALID") })
    };
  }
  if (source.id === "cloudy-things") {
    if ((language ?? "en") !== "en") throw fail("LANGUAGE_UNSUPPORTED");
    return {
      id: source.id,
      authorName: requireString(selector.authorName, "INPUT_SCHEMA_INVALID"),
      language: "en"
    };
  }
  if (source.id === "donde-aprendo-aws" || source.id === "aws-for-engineers") {
    if (Object.keys(selector).length !== 0) throw fail("INPUT_SCHEMA_INVALID");
    const expectedLanguage = source.id === "donde-aprendo-aws" ? "es" : "en";
    if (language !== undefined && language !== expectedLanguage) throw fail("LANGUAGE_UNSUPPORTED");
    return { id: source.id };
  }
  throw fail("SOURCE_UNSUPPORTED");
}

function catalogTimeValue(value) {
  if (value instanceof Date) return value.getTime();
  if (typeof value === "number") return value;
  if (typeof value === "string") return Date.parse(value);
  return NaN;
}

function catalogPublicationRecord(publication) {
  const providerId = publication.sourceId === "caylent" &&
    (publication.providerId === null || publication.providerId === undefined)
    ? null : requireString(publication.providerId, "SOURCE_RECORD_INVALID");
  const title = requireString(publication.title, "SOURCE_RECORD_INVALID");
  const language = publication.language === null || publication.language === undefined
    ? null : requireString(publication.language, "LANGUAGE_UNSUPPORTED");
  if (language !== null && !SUPPORTED_LANGUAGES.has(language)) throw fail("LANGUAGE_UNSUPPORTED");
  if (publication.publishedAt !== null && publication.publishedAt !== undefined &&
      (typeof publication.publishedAt !== "string" || articleInventoryInstant(publication.publishedAt) === null)) {
    throw fail("SOURCE_RECORD_INVALID");
  }
  const channel = publication.channel ?? (publication.emailOnly === true ? "email" : "web");
  if (!["web", "email", "both"].includes(channel)) throw fail("SOURCE_RECORD_INVALID");
  const url = publication.url === null || publication.url === undefined
    ? null : requireString(publication.url, "SOURCE_RECORD_INVALID");
  return {
    sourceId: publication.sourceId,
    providerId,
    title,
    language,
    publishedAt: publication.publishedAt ?? null,
    url,
    channel,
    ...(publication.sourceId === "simple-aws" ? { policy: "automatic" } : {}),
    presence: "present"
  };
}

async function acquireCatalogPublications(source, {
  fetch: fetchImpl = globalThis.fetch,
  now = new Date(),
  readBeehiivApiKey: readApiKey,
  builderArticleDates,
  knownBuilderIds,
  knownCaylentPublications,
  cache
} = {}) {
  const normalized = catalogSource(source);
  const nowValue = typeof now === "function" ? await now() : now;
  const nowMilliseconds = catalogTimeValue(nowValue);
  if (!Number.isSafeInteger(nowMilliseconds) || nowMilliseconds < 0) throw fail("NOW_INVALID");
  if (typeof fetchImpl !== "function") throw fail("SOURCE_NETWORK_FAILED");

  const sourceSelector = isObject(source.selector) ? source.selector : {};
  const dateOverrides = normalized.id === "builder-center"
    ? builderArticleDates ?? sourceSelector.builderArticleDates ?? [] : [];
  const datesByArticleId = normalized.id === "builder-center"
    ? validateBuilderArticleDates(dateOverrides, nowMilliseconds) : undefined;

  let result;
  if (normalized.id === "caylent") {
    result = await collectCaylent(normalized, nowMilliseconds, {
      fetch: fetchImpl, knownCaylentPublications
    });
  } else if (normalized.id === "builder-center") {
    result = await collectBuilderCenter(normalized, nowMilliseconds, datesByArticleId, {
      fetch: fetchImpl, knownArticleIds: knownBuilderIds
    });
  } else if (normalized.id === "simple-aws") {
    const resolveApiKey = async (providerSource) => {
      if (typeof readApiKey === "function") {
        return requireString(await readApiKey(providerSource), "NEWSLETTER_CREDENTIAL_INVALID");
      }
      return requireString(providerSource.apiKey, "NEWSLETTER_CREDENTIAL_INVALID");
    };
    result = await collectSimpleAws(normalized, nowMilliseconds, {}, {
      catalogMetadata: true,
      // A production refresh uses the same complete Beehiiv response for the
      // catalog and postStats. Direct catalog callers retain the cheaper
      // metadata-only request when no invocation cache is supplied.
      includeStats: cache instanceof Map,
      includePostId: cache instanceof Map,
      fetch: fetchImpl,
      readBeehiivApiKey: resolveApiKey,
      cache
    });
  } else if (normalized.id === "cloudy-things") {
    result = await collectCloudyThings(normalized, nowMilliseconds, { fetch: fetchImpl });
  } else if (normalized.id === "donde-aprendo-aws") {
    result = await collectDondeAprendoAws(normalized, nowMilliseconds, { fetch: fetchImpl });
  } else {
    result = await collectAwsForEngineers(normalized, nowMilliseconds, { fetch: fetchImpl });
  }

  return {
    publications: result.publications.map(catalogPublicationRecord),
    pages: result.pages
  };
}

function exactKeys(value, expected) {
  if (!isObject(value)) return false;
  const actual = Object.keys(value).sort();
  const sortedExpected = expected.slice().sort();
  return actual.length === sortedExpected.length && actual.every((key, index) => key === sortedExpected[index]);
}

const PUBLIC_FAMILIES = Object.freeze([
  "articles", "talks", "books", "newsletter", "newsletterEmailsSent", "articleViews", "directoryViews",
  "directoryOutboundClicks", "articleSearchClicks", "newsletterEmailOpens", "newsletterEmailVerifiedClicks",
  "builderArticleViews", "contentReach", "videos"
]);

function makeOutput(groups) {
  const ordered = {};
  for (const family of PUBLIC_FAMILIES) if (Object.hasOwn(groups, family)) ordered[family] = groups[family];
  for (const [family, value] of Object.entries(groups)) if (!Object.hasOwn(ordered, family)) ordered[family] = value;
  return { schemaVersion: 1, groups: ordered };
}

function validSourceList(sources, family) {
  if (!Array.isArray(sources)) return false;
  if (family === "articles") {
    if (sources.length === 0) return false;
    const orderedIds = ARTICLE_SOURCE_ORDER;
    const seen = new Set();
    let previousIndex = -1;
    for (const source of sources) {
      if (!exactKeys(source, ["id", "label"]) ||
          typeof source.id !== "string" ||
          SOURCE_LABELS[source.id] !== source.label ||
          seen.has(source.id)) return false;
      const index = orderedIds.indexOf(source.id);
      if (index < 0 || index <= previousIndex) return false;
      seen.add(source.id);
      previousIndex = index;
    }
    return sources[0].id === "caylent" &&
      (sources.length === 1 || sources[1].id === "builder-center");
  }
  return sources.length === 1 && exactKeys(sources[0], ["id", "label"]) &&
    sources[0].id === CURATED_SOURCE.id && sources[0].label === CURATED_SOURCE.label;
}

function isValidArticleCatalogGroup(group) {
  if (!exactKeys(group, ["definitionVersion", "basis", "collectedAt", "scopeId", "sources", "counts", "records"]) ||
      group.definitionVersion !== 2 || group.basis !== "cumulative" || !Array.isArray(group.records)) {
    return false;
  }
  if (typeof group.collectedAt !== "string") return false;
  const collected = Date.parse(group.collectedAt);
  if (!Number.isFinite(collected) || new Date(collected).toISOString() !== group.collectedAt) return false;
  if (typeof group.scopeId !== "string" || !/^[a-f0-9]{64}$/.test(group.scopeId)) return false;
  if (!validSourceList(group.sources, "articles")) return false;
  if (!exactKeys(group.counts, ["all", "en", "es"])) return false;
  for (const count of Object.values(group.counts)) {
    if (!Number.isSafeInteger(count) || count < 0) return false;
  }
  if (!Number.isSafeInteger(group.counts.en + group.counts.es) ||
      group.counts.all !== group.counts.en + group.counts.es ||
      group.counts.all !== group.records.length) {
    return false;
  }

  const coveredSources = new Set(group.sources.map(({ id }) => id));
  const recordIds = new Set();
  const identities = new Set();
  const derivedCounts = { en: 0, es: 0 };
  let previousId = "";
  for (const record of group.records) {
    if (!exactKeys(record, ["id", "title", "language", "publishedAt", "publications"]) ||
        typeof record.id !== "string" || !/^[a-f0-9]{64}$/.test(record.id) ||
        !SUPPORTED_LANGUAGES.has(record.language) || !Array.isArray(record.publications) ||
        record.publications.length === 0 ||
        !(record.publishedAt === null || typeof record.publishedAt === "string")) {
      return false;
    }

    let identityTitle;
    try {
      identityTitle = normalizedTitle(record.title);
    } catch {
      return false;
    }
    const identityKey = JSON.stringify([identityTitle, record.language]);
    const expectedId = createHash("sha256").update(identityKey).digest("hex");
    if (record.id !== expectedId || record.id <= previousId || recordIds.has(record.id) || identities.has(identityKey)) {
      return false;
    }
    previousId = record.id;
    recordIds.add(record.id);
    identities.add(identityKey);
    derivedCounts[record.language] += 1;

    const publications = [];
    const publicationKeys = new Set();
    for (const publication of record.publications) {
      if (!exactKeys(publication, ["sourceId", "title", "publishedAt", "url", "emailOnly"]) ||
          typeof publication.sourceId !== "string" || !coveredSources.has(publication.sourceId) ||
          typeof publication.title !== "string" || typeof publication.emailOnly !== "boolean" ||
          !(publication.publishedAt === null || typeof publication.publishedAt === "string") ||
          !(publication.url === null || typeof publication.url === "string")) {
        return false;
      }
      let publicationIdentity;
      try {
        publicationIdentity = normalizedTitle(publication.title);
      } catch {
        return false;
      }
      if (publicationIdentity !== identityTitle) return false;
      if (publication.publishedAt !== null) {
        if (articleInventoryInstant(publication.publishedAt) === null ||
            articleDateIsAfter(publication.publishedAt, collected)) return false;
      }
      if (publication.url === null) {
        if (publication.sourceId !== "simple-aws") return false;
      } else {
        try {
          normalizedArticleDestination(publication.sourceId, publication.url);
        } catch {
          return false;
        }
      }
      if (publication.emailOnly && (publication.sourceId !== "simple-aws" || publication.url !== null)) {
        return false;
      }
      if (publication.sourceId !== "simple-aws" && publication.emailOnly) return false;

      const publicMetadataKey = JSON.stringify([
        publication.sourceId,
        publication.title,
        publication.publishedAt,
        publication.url,
        publication.emailOnly
      ]);
      if (publicationKeys.has(publicMetadataKey)) return false;
      publicationKeys.add(publicMetadataKey);
      publications.push(publication);
    }

    const orderedPublications = publications.slice().sort(compareArticlePublications);
    if (publications.some((publication, index) => publication !== orderedPublications[index])) return false;
    if (record.title !== orderedPublications[0].title) return false;

    let minimumPublishedAt = null;
    for (const publication of publications) {
      if (publication.publishedAt !== null &&
          (minimumPublishedAt === null || compareArticleDates(publication.publishedAt, minimumPublishedAt) < 0)) {
        minimumPublishedAt = publication.publishedAt;
      }
    }
    if (record.publishedAt !== minimumPublishedAt) return false;
  }
  return derivedCounts.en === group.counts.en && derivedCounts.es === group.counts.es;
}

function isValidTalksV2Group(group) {
  if (!exactKeys(group, ["definitionVersion", "basis", "collectedAt", "scopeId", "sources", "counts", "occurrences"]) ||
      group.definitionVersion !== 2 || group.basis !== "cumulative" || !Array.isArray(group.occurrences)) {
    return false;
  }
  if (typeof group.collectedAt !== "string") return false;
  const collected = Date.parse(group.collectedAt);
  if (!Number.isFinite(collected) || new Date(collected).toISOString() !== group.collectedAt ||
      typeof group.scopeId !== "string" || !/^[a-f0-9]{64}$/.test(group.scopeId) ||
      !validSourceList(group.sources, "talks") || !exactKeys(group.counts, ["all", "en", "es"])) {
    return false;
  }
  if (!Object.values(group.counts).every((count) => Number.isSafeInteger(count) && count >= 0) ||
      !Number.isSafeInteger(group.counts.en + group.counts.es) ||
      group.counts.all !== group.counts.en + group.counts.es ||
      group.counts.all !== group.occurrences.length) {
    return false;
  }

  const occurrenceCounts = { en: 0, es: 0 };
  const deliveryCutoff = localDateAt(EDITORIAL_TIME_ZONE, collected);
  for (const occurrence of group.occurrences) {
    if (!exactKeys(occurrence, ["language", "delivery"]) || !SUPPORTED_LANGUAGES.has(occurrence.language)) {
      return false;
    }
    if (occurrence.delivery !== null &&
        (!exactKeys(occurrence.delivery, ["earliest", "latest"]) ||
          !isRealIsoDate(occurrence.delivery.earliest) || !isRealIsoDate(occurrence.delivery.latest) ||
          occurrence.delivery.earliest > occurrence.delivery.latest ||
          occurrence.delivery.earliest > deliveryCutoff)) {
      return false;
    }
    occurrenceCounts[occurrence.language] += 1;
  }
  return occurrenceCounts.en === group.counts.en && occurrenceCounts.es === group.counts.es;
}

function isValidGroup(group, family) {
  if (family === "articles" && isValidArticleCatalogGroup(group)) return true;
  if (family === "talks" && isValidTalksV2Group(group)) return true;
  if (!exactKeys(group, ["definitionVersion", "basis", "collectedAt", "scopeId", "sources", "counts"])) {
    return false;
  }
  if (group.definitionVersion !== 1 || group.basis !== "cumulative") return false;
  if (typeof group.collectedAt !== "string") return false;
  const collected = Date.parse(group.collectedAt);
  if (!Number.isFinite(collected) || new Date(collected).toISOString() !== group.collectedAt) return false;
  if (typeof group.scopeId !== "string" || !/^[a-f0-9]{64}$/.test(group.scopeId)) return false;
  if (!validSourceList(group.sources, family)) return false;
  if (!exactKeys(group.counts, ["all", "en", "es"])) return false;
  for (const count of Object.values(group.counts)) {
    if (!Number.isSafeInteger(count) || count < 0) return false;
  }
  return group.counts.all === group.counts.en + group.counts.es;
}

function isValidNewsletterGroup(group) {
  if (!exactKeys(group, ["definitionVersion", "basis", "collectedAt", "scopeId", "publication", "subscribers"])) {
    return false;
  }
  if (group.definitionVersion !== 1 || group.basis !== "current") return false;
  if (typeof group.collectedAt !== "string") return false;
  const collected = Date.parse(group.collectedAt);
  if (!Number.isFinite(collected) || new Date(collected).toISOString() !== group.collectedAt) return false;
  if (typeof group.scopeId !== "string" || !/^[a-f0-9]{64}$/.test(group.scopeId)) return false;
  if (!exactKeys(group.publication, ["id", "label", "language"]) ||
      group.publication.id !== NEWSLETTER_PUBLICATION.id || group.publication.label !== NEWSLETTER_PUBLICATION.label ||
      !SUPPORTED_LANGUAGES.has(group.publication.language)) {
    return false;
  }
  return Number.isSafeInteger(group.subscribers) && group.subscribers >= 0;
}

function isValidBuilderArticleViewsViews(views) {
  if (!exactKeys(views, ["all", "en", "es"])) return false;
  for (const count of Object.values(views)) {
    if (!Number.isSafeInteger(count) || count < 0) return false;
  }
  const languageTotal = views.en + views.es;
  return Number.isSafeInteger(languageTotal) && views.all === languageTotal;
}

function isValidBuilderArticleViewsV1(group) {
  if (!exactKeys(group, ["definitionVersion", "basis", "collectedAt", "scopeId", "source", "startDate", "views"]) ||
      group.definitionVersion !== 1 || group.basis !== "recorded-total" || typeof group.collectedAt !== "string") {
    return false;
  }
  const collected = Date.parse(group.collectedAt);
  if (!Number.isFinite(collected) || new Date(collected).toISOString() !== group.collectedAt ||
      typeof group.scopeId !== "string" || !/^[a-f0-9]{64}$/.test(group.scopeId) ||
      !exactKeys(group.source, ["id", "label"]) ||
      group.source.id !== "builder-center" || group.source.label !== SOURCE_LABELS["builder-center"] ||
      group.startDate !== BUILDER_VIEWS_START_DATE || !isValidBuilderArticleViewsViews(group.views)) {
    return false;
  }
  return true;
}

function isValidBuilderArticleViewsV2(group) {
  if (!exactKeys(group, ["definitionVersion", "basis", "provenance", "observedAt", "scopeId", "source", "startDate", "views"]) ||
      group.definitionVersion !== 2 || group.basis !== "recorded-total" || group.provenance !== "manual" ||
      typeof group.observedAt !== "string") {
    return false;
  }
  const observedAt = Date.parse(group.observedAt);
  if (!Number.isFinite(observedAt) || new Date(observedAt).toISOString() !== group.observedAt ||
      observedAt < Date.parse(`${BUILDER_VIEWS_START_DATE}T00:00:00.000Z`) || observedAt > Date.now() ||
      typeof group.scopeId !== "string" || !/^[a-f0-9]{64}$/.test(group.scopeId) ||
      !exactKeys(group.source, ["id", "label"]) ||
      group.source.id !== "builder-center" || group.source.label !== SOURCE_LABELS["builder-center"] ||
      group.startDate !== BUILDER_VIEWS_START_DATE || !isValidBuilderArticleViewsViews(group.views)) {
    return false;
  }
  return true;
}

function isValidBuilderArticleViewsGroup(group) {
  return isValidBuilderArticleViewsV1(group) || isValidBuilderArticleViewsV2(group);
}

function sanitizeBuilderArticleViewsGroup(group) {
  return isValidBuilderArticleViewsGroup(group) ? group : null;
}

function isValidNewsletterEmailsSentGroup(group) {
  if (!exactKeys(group, ["definitionVersion", "basis", "collectedAt", "scopeId", "publication", "sent"]) ||
      group.definitionVersion !== 1 || group.basis !== "cumulative" || typeof group.collectedAt !== "string") {
    return false;
  }
  const collected = Date.parse(group.collectedAt);
  if (!Number.isFinite(collected) || new Date(collected).toISOString() !== group.collectedAt ||
      typeof group.scopeId !== "string" || !/^[a-f0-9]{64}$/.test(group.scopeId) ||
      !exactKeys(group.publication, ["id", "label", "language"]) ||
      group.publication.id !== NEWSLETTER_PUBLICATION.id || group.publication.label !== NEWSLETTER_PUBLICATION.label ||
      group.publication.language !== "en") {
    return false;
  }
  return Number.isSafeInteger(group.sent) && group.sent >= 0;
}

function sanitizeNewsletterEmailsSentGroup(group) {
  return isValidNewsletterEmailsSentGroup(group) ? group : null;
}

function isValidNewsletterEngagementRecord(record, valueKey, basis = "period") {
  if (!exactKeys(record, ["basis", "collectedAt", "scopeId", "publication", "timeZone", "startDate", "endDate", valueKey]) ||
      record.basis !== basis || typeof record.collectedAt !== "string") {
    return false;
  }
  const collected = Date.parse(record.collectedAt);
  if (!Number.isFinite(collected) || new Date(collected).toISOString() !== record.collectedAt ||
      typeof record.scopeId !== "string" || !/^[a-f0-9]{64}$/.test(record.scopeId) ||
      !exactKeys(record.publication, ["id", "label", "language"]) ||
      record.publication.id !== NEWSLETTER_PUBLICATION.id || record.publication.label !== NEWSLETTER_PUBLICATION.label ||
      record.publication.language !== "en" || record.timeZone !== "UTC" ||
      !isRealIsoDate(record.startDate) || !isRealIsoDate(record.endDate) || record.startDate > record.endDate) {
    return false;
  }
  return Number.isSafeInteger(record[valueKey]) && record[valueKey] >= 0;
}

function sanitizeNewsletterEngagementGroup(group, valueKey) {
  if (!exactKeys(group, ["definitionVersion", "records"]) || ![1, 2].includes(group.definitionVersion) ||
      !isObject(group.records)) {
    return null;
  }
  const records = {};
  for (const period of NEWSLETTER_ENGAGEMENT_PERIODS) {
    if (Object.hasOwn(group.records, period) &&
        isValidNewsletterEngagementRecord(group.records[period], valueKey, "period")) {
      records[period] = group.records[period];
    }
  }
  if (group.definitionVersion === 2 && Object.hasOwn(group.records, "total") &&
      isValidNewsletterEngagementRecord(group.records.total, valueKey, "reported-history")) {
    records.total = group.records.total;
  }
  return Object.keys(records).length > 0 ? { definitionVersion: group.definitionVersion, records } : null;
}

function isValidNewsletterEngagementGroup(group, valueKey) {
  if (!exactKeys(group, ["definitionVersion", "records"]) || ![1, 2].includes(group.definitionVersion) ||
      !isObject(group.records) || Object.keys(group.records).length === 0) {
    return false;
  }
  return Object.entries(group.records).every(([period, record]) =>
    (NEWSLETTER_ENGAGEMENT_PERIODS.includes(period)
      ? isValidNewsletterEngagementRecord(record, valueKey, "period")
      : group.definitionVersion === 2 && period === "total" &&
        isValidNewsletterEngagementRecord(record, valueKey, "reported-history")));
}

function isValidArticleViewRecord(record, period) {
  if (!exactKeys(record, ["basis", "collectedAt", "scopeId", "publication", "timeZone", "startDate", "endDate", "views", "qualifications"])) {
    return false;
  }
  if (record.basis !== (period === "total" ? "recorded-total" : "period")) return false;
  if (typeof record.collectedAt !== "string") return false;
  const collected = Date.parse(record.collectedAt);
  if (!Number.isFinite(collected) || new Date(collected).toISOString() !== record.collectedAt) return false;
  if (typeof record.scopeId !== "string" || !/^[a-f0-9]{64}$/.test(record.scopeId)) return false;
  if (!exactKeys(record.publication, ["id", "label", "language"]) ||
      record.publication.id !== GOOGLE_ANALYTICS_PUBLICATION.id ||
      record.publication.label !== GOOGLE_ANALYTICS_PUBLICATION.label || record.publication.language !== "en") {
    return false;
  }
  if (!isValidIanaTimeZone(record.timeZone) || !isRealIsoDate(record.startDate) || !isRealIsoDate(record.endDate) ||
      record.startDate > record.endDate) {
    return false;
  }
  if (!Number.isSafeInteger(record.views) || record.views < 0 || !Array.isArray(record.qualifications)) return false;
  const qualifications = new Set();
  for (const qualification of record.qualifications) {
    if (typeof qualification !== "string" || !GOOGLE_VIEW_QUALIFICATIONS.has(qualification) || qualifications.has(qualification)) {
      return false;
    }
    qualifications.add(qualification);
  }
  return true;
}

function sanitizeArticleViewsGroup(group) {
  if (!exactKeys(group, ["definitionVersion", "records"]) || group.definitionVersion !== 1 || !isObject(group.records)) {
    return null;
  }
  const records = {};
  for (const period of GOOGLE_VIEWS_PERIODS) {
    if (Object.hasOwn(group.records, period) && isValidArticleViewRecord(group.records[period], period)) {
      records[period] = group.records[period];
    }
  }
  return Object.keys(records).length > 0 ? { definitionVersion: 1, records } : null;
}

function isValidArticleViewsGroup(group) {
  if (!exactKeys(group, ["definitionVersion", "records"]) || group.definitionVersion !== 1 ||
      !isObject(group.records) || Object.keys(group.records).length === 0) {
    return false;
  }
  return Object.entries(group.records).every(([period, record]) =>
    GOOGLE_VIEWS_PERIODS.includes(period) && isValidArticleViewRecord(record, period));
}

function isValidDirectoryViewRecord(record, period) {
  if (!DIRECTORY_VIEWS_PERIODS.includes(period)) return false;
  if (!exactKeys(record, ["basis", "collectedAt", "scopeId", "publication", "timeZone", "startDate", "endDate", "views", "qualifications"])) {
    return false;
  }
  const expectedBasis = period === "total" ? "recorded-total" : "period";
  if (record.basis !== expectedBasis || typeof record.collectedAt !== "string") return false;
  const collected = Date.parse(record.collectedAt);
  if (!Number.isFinite(collected) || new Date(collected).toISOString() !== record.collectedAt) return false;
  if (typeof record.scopeId !== "string" || !/^[a-f0-9]{64}$/.test(record.scopeId)) return false;
  if (!exactKeys(record.publication, ["id", "label", "language"]) ||
      record.publication.id !== DIRECTORY_ANALYTICS_PUBLICATION.id ||
      record.publication.label !== DIRECTORY_ANALYTICS_PUBLICATION.label ||
      record.publication.language !== "es") {
    return false;
  }
  if (!isValidIanaTimeZone(record.timeZone) || !isRealIsoDate(record.startDate) ||
      !isRealIsoDate(record.endDate) || record.startDate > record.endDate ||
      !Number.isSafeInteger(record.views) || record.views < 0 || !Array.isArray(record.qualifications)) {
    return false;
  }
  const qualifications = new Set();
  for (const qualification of record.qualifications) {
    if (typeof qualification !== "string" || !GOOGLE_VIEW_QUALIFICATIONS.has(qualification) || qualifications.has(qualification)) {
      return false;
    }
    qualifications.add(qualification);
  }
  return true;
}

function sanitizeDirectoryViewsGroup(group) {
  if (!exactKeys(group, ["definitionVersion", "records"]) || group.definitionVersion !== 1 || !isObject(group.records)) {
    return null;
  }
  const records = {};
  for (const period of DIRECTORY_VIEWS_PERIODS) {
    if (Object.hasOwn(group.records, period) && isValidDirectoryViewRecord(group.records[period], period)) {
      records[period] = group.records[period];
    }
  }
  return Object.keys(records).length > 0 ? { definitionVersion: 1, records } : null;
}

function isValidDirectoryViewsGroup(group) {
  if (!exactKeys(group, ["definitionVersion", "records"]) || group.definitionVersion !== 1 ||
      !isObject(group.records) || Object.keys(group.records).length === 0) {
    return false;
  }
  return Object.entries(group.records).every(([period, record]) =>
    DIRECTORY_VIEWS_PERIODS.includes(period) && isValidDirectoryViewRecord(record, period));
}

function isValidDirectoryOutboundClickRecord(record, period) {
  if (!DIRECTORY_VIEWS_PERIODS.includes(period)) return false;
  if (!exactKeys(record, ["basis", "collectedAt", "scopeId", "publication", "timeZone", "startDate", "endDate", "clicks", "qualifications"])) {
    return false;
  }
  const expectedBasis = period === "total" ? "recorded-total" : "period";
  if (record.basis !== expectedBasis || typeof record.collectedAt !== "string") return false;
  const collected = Date.parse(record.collectedAt);
  if (!Number.isFinite(collected) || new Date(collected).toISOString() !== record.collectedAt) return false;
  if (typeof record.scopeId !== "string" || !/^[a-f0-9]{64}$/.test(record.scopeId)) return false;
  if (!exactKeys(record.publication, ["id", "label", "language"]) ||
      record.publication.id !== DIRECTORY_ANALYTICS_PUBLICATION.id ||
      record.publication.label !== DIRECTORY_ANALYTICS_PUBLICATION.label ||
      record.publication.language !== "es") {
    return false;
  }
  if (!isValidIanaTimeZone(record.timeZone) || !isRealIsoDate(record.startDate) ||
      !isRealIsoDate(record.endDate) || record.startDate > record.endDate ||
      !Number.isSafeInteger(record.clicks) || record.clicks < 0 || !Array.isArray(record.qualifications)) {
    return false;
  }
  const qualifications = new Set();
  for (const qualification of record.qualifications) {
    if (typeof qualification !== "string" || !GOOGLE_VIEW_QUALIFICATIONS.has(qualification) || qualifications.has(qualification)) {
      return false;
    }
    qualifications.add(qualification);
  }
  return true;
}

function sanitizeDirectoryOutboundClicksGroup(group) {
  if (!exactKeys(group, ["definitionVersion", "records"]) || group.definitionVersion !== 1 || !isObject(group.records)) {
    return null;
  }
  const records = {};
  for (const period of DIRECTORY_VIEWS_PERIODS) {
    if (Object.hasOwn(group.records, period) && isValidDirectoryOutboundClickRecord(group.records[period], period)) {
      records[period] = group.records[period];
    }
  }
  return Object.keys(records).length > 0 ? { definitionVersion: 1, records } : null;
}

function isValidDirectoryOutboundClicksGroup(group) {
  if (!exactKeys(group, ["definitionVersion", "records"]) || group.definitionVersion !== 1 ||
      !isObject(group.records) || Object.keys(group.records).length === 0) {
    return false;
  }
  return Object.entries(group.records).every(([period, record]) =>
    DIRECTORY_VIEWS_PERIODS.includes(period) && isValidDirectoryOutboundClickRecord(record, period));
}

function isValidArticleSearchRecord(record, period) {
  if (!exactKeys(record, ["basis", "collectedAt", "scopeId", "publication", "timeZone", "startDate", "endDate", "clicks"])) {
    return false;
  }
  if (period === "total" ? record.basis !== "available-history" : record.basis !== "period") return false;
  if (typeof record.collectedAt !== "string") return false;
  const collected = Date.parse(record.collectedAt);
  if (!Number.isFinite(collected) || new Date(collected).toISOString() !== record.collectedAt) return false;
  if (typeof record.scopeId !== "string" || !/^[a-f0-9]{64}$/.test(record.scopeId)) return false;
  if (!exactKeys(record.publication, ["id", "label", "language"]) ||
      record.publication.id !== GOOGLE_ANALYTICS_PUBLICATION.id ||
      record.publication.label !== GOOGLE_ANALYTICS_PUBLICATION.label ||
      record.publication.language !== "en") {
    return false;
  }
  if (record.timeZone !== GOOGLE_SEARCH_TIME_ZONE || !isRealIsoDate(record.startDate) ||
      !isRealIsoDate(record.endDate) || record.startDate > record.endDate) {
    return false;
  }
  return Number.isSafeInteger(record.clicks) && record.clicks >= 0;
}

function sanitizeArticleSearchClicksGroup(group) {
  if (!exactKeys(group, ["definitionVersion", "records"]) ||
      ![1, 2].includes(group.definitionVersion) || !isObject(group.records)) {
    return null;
  }
  const records = {};
  for (const period of GOOGLE_SEARCH_PERIODS) {
    if (Object.hasOwn(group.records, period) && isValidArticleSearchRecord(group.records[period], period)) {
      records[period] = group.records[period];
    }
  }
  if (group.definitionVersion === 2 && Object.hasOwn(group.records, "total") &&
      isValidArticleSearchRecord(group.records.total, "total")) {
    records.total = group.records.total;
  }
  return Object.keys(records).length > 0 ? { definitionVersion: group.definitionVersion, records } : null;
}

function isValidArticleSearchClicksGroup(group) {
  if (!exactKeys(group, ["definitionVersion", "records"]) || ![1, 2].includes(group.definitionVersion) ||
      !isObject(group.records) || Object.keys(group.records).length === 0) {
    return false;
  }
  return Object.entries(group.records).every(([period, record]) =>
    (GOOGLE_SEARCH_PERIODS.includes(period) || group.definitionVersion === 2 && period === "total") &&
      isValidArticleSearchRecord(record, period));
}

function isCanonicalCollectedAt(value) {
  if (typeof value !== "string") return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}

function validateArticleReachFacts(value) {
  if (!isObject(value) || !exactKeys(value, ["definitionVersion", ...(Object.hasOwn(value, "cloudy") ? ["cloudy"] : []),
    ...(Object.hasOwn(value, "donde") ? ["donde"] : []),
    ...(Object.hasOwn(value, "awsForEngineers") ? ["awsForEngineers"] : [])]) || value.definitionVersion !== 1) {
    throw fail("STATE_SCHEMA_INVALID");
  }
  if (!Object.hasOwn(value, "cloudy") && !Object.hasOwn(value, "donde") && !Object.hasOwn(value, "awsForEngineers")) {
    throw fail("STATE_SCHEMA_INVALID");
  }
  if (value.cloudy !== undefined) {
    const cloudy = value.cloudy;
    if (!exactKeys(cloudy, ["scopeId", "observedAt", "complete", "records"]) ||
        typeof cloudy.scopeId !== "string" || !/^[a-f0-9]{64}$/.test(cloudy.scopeId) ||
        !isCanonicalCollectedAt(cloudy.observedAt) || typeof cloudy.complete !== "boolean" ||
        !Array.isArray(cloudy.records)) throw fail("STATE_SCHEMA_INVALID");
    let previous = "";
    for (const record of cloudy.records) {
      if (!exactKeys(record, ["url", "views"]) || typeof record.url !== "string" ||
          record.url <= previous || record.views !== null && (!Number.isSafeInteger(record.views) || record.views < 0)) {
        throw fail("STATE_SCHEMA_INVALID");
      }
      try {
        if (normalizedArticleDestination("cloudy-things", record.url) !== record.url) throw fail("STATE_SCHEMA_INVALID");
      } catch { throw fail("STATE_SCHEMA_INVALID"); }
      previous = record.url;
    }
  }
  for (const [donde, publication, language] of [[value.donde, DIRECTORY_ANALYTICS_PUBLICATION, "es"],
    [value.awsForEngineers, AWS_FOR_ENGINEERS_ANALYTICS_PUBLICATION, "en"]]) {
    if (donde === undefined) continue;
    if (!exactKeys(donde, ["scopeId", "observedAt", "paths", "reports", "indexConfirmed"]) ||
        typeof donde.scopeId !== "string" || !/^[a-f0-9]{64}$/.test(donde.scopeId) ||
        !isCanonicalCollectedAt(donde.observedAt) || !Array.isArray(donde.paths) || !isObject(donde.reports) ||
        typeof donde.indexConfirmed !== "boolean") {
      throw fail("STATE_SCHEMA_INVALID");
    }
    let previousPath = "";
    for (const path of donde.paths) {
      if (typeof path !== "string" || path <= previousPath || !/^\/blog\/[^/]+\/?$/.test(path)) throw fail("STATE_SCHEMA_INVALID");
      previousPath = path;
    }
    for (const [period, report] of Object.entries(donde.reports)) {
      if (!CONTENT_REACH_PERIODS.includes(period) || !isValidDirectoryArticleReachReport(report, publication, language) ||
          report.basis !== (period === "total" ? "recorded-total" : "period")) {
        throw fail("STATE_SCHEMA_INVALID");
      }
    }
  }
  return value;
}

function isValidDirectoryArticleReachReport(record, publication, language) {
  if (!exactKeys(record, ["basis", "collectedAt", "scopeId", "publication", "timeZone", "startDate", "endDate",
    "views", "qualifications"]) || !["period", "recorded-total"].includes(record.basis) ||
      !isCanonicalCollectedAt(record.collectedAt) || typeof record.scopeId !== "string" || !/^[a-f0-9]{64}$/.test(record.scopeId) ||
      !exactKeys(record.publication, ["id", "label", "language"]) || record.publication.id !== publication.id ||
      record.publication.label !== publication.label || record.publication.language !== language ||
      !isValidIanaTimeZone(record.timeZone) || !isRealIsoDate(record.startDate) || !isRealIsoDate(record.endDate) ||
      record.startDate > record.endDate || !Number.isSafeInteger(record.views) || record.views < 0 ||
      !Array.isArray(record.qualifications)) return false;
  return record.qualifications.every((item, index) => GOOGLE_VIEW_QUALIFICATIONS.has(item) && record.qualifications.indexOf(item) === index);
}

function validateOutput(output) {
  if (!exactKeys(output, ["schemaVersion", "groups"]) || output.schemaVersion !== 1 ||
      !isObject(output.groups)) {
    throw fail("OUTPUT_SCHEMA_INVALID");
  }
  const families = Object.keys(output.groups);
  if (families.length < 1 || families.some((family) => !PUBLIC_FAMILIES.includes(family))) {
    throw fail("OUTPUT_SCHEMA_INVALID");
  }
  for (const family of families) {
    const valid = family === "videos"
      ? isValidVideoStats(output.groups[family])
      : family === "contentReach"
      ? isValidContentReachGroup(output.groups[family])
      : family === "newsletter"
      ? isValidNewsletterGroup(output.groups[family])
      : family === "newsletterEmailsSent"
        ? isValidNewsletterEmailsSentGroup(output.groups[family])
      : family === "articleViews"
        ? isValidArticleViewsGroup(output.groups[family])
        : family === "builderArticleViews"
          ? isValidBuilderArticleViewsGroup(output.groups[family])
        : family === "directoryViews"
          ? isValidDirectoryViewsGroup(output.groups[family])
          : family === "directoryOutboundClicks"
            ? isValidDirectoryOutboundClicksGroup(output.groups[family])
            : family === "articleSearchClicks"
              ? isValidArticleSearchClicksGroup(output.groups[family])
              : family === "newsletterEmailOpens"
                ? isValidNewsletterEngagementGroup(output.groups[family], "opens")
                : family === "newsletterEmailVerifiedClicks"
                  ? isValidNewsletterEngagementGroup(output.groups[family], "clicks")
                  : isValidGroup(output.groups[family], family);
    if (!valid) {
      throw fail("OUTPUT_SCHEMA_INVALID");
    }
  }
}

function measurementMonth(value) {
  if (typeof value !== "string" || !/^\d{4}-(?:0[1-9]|1[0-2])$/.test(value) || !isRealIsoDate(`${value}-01`)) {
    throw fail("MEASUREMENT_SLICE_INVALID");
  }
  return value;
}

function measurementSelection(scope, key = "selector") {
  const value = scope?.[key];
  if (!isObject(value)) throw fail("MEASUREMENT_SELECTOR_INVALID");
  const sensitive = new Set(["apiKey", "accessToken", "clientId", "clientSecret", "refreshToken", "secretArn"]);
  const visit = (item) => {
    if (!item || typeof item !== "object") return;
    for (const [name, child] of Object.entries(item)) {
      if (sensitive.has(name)) throw fail("MEASUREMENT_SELECTOR_INVALID");
      visit(child);
    }
  };
  visit(value);
  return JSON.parse(JSON.stringify(value));
}

function measurementScope(scope, provider, kind, selector, timeZone) {
  if (!isObject(scope) || typeof scope.surfaceId !== "string" || scope.surfaceId.trim() === "" ||
      typeof scope.definitionVersion !== "number" || !Number.isSafeInteger(scope.definitionVersion) ||
      scope.definitionVersion < 1 || typeof scope.kind !== "string" || scope.kind !== kind ||
      typeof scope.provider !== "string" ||
      !(scope.provider === provider || provider === DONDE_SOURCE && scope.provider === "donde" ||
        provider === ROBOT_SOURCE && ["robot", "robot-metrics"].includes(scope.provider) ||
        provider === "robot-api" && scope.provider === "robot-api") ||
      typeof timeZone !== "string" || !isValidIanaTimeZone(timeZone)) {
    throw fail("MEASUREMENT_SCOPE_INVALID");
  }
  return {
    ...(typeof scope.id === "string" ? { id: scope.id } : {}),
    surfaceId: scope.surfaceId,
    provider,
    kind,
    definitionVersion: scope.definitionVersion,
    timeZone,
    selector
  };
}

function measurementReport(scope, sliceKey, payload, { startDate, endDate, observedAt, status = "complete",
  qualifications = [], partialDays = [], observations = [], facts } = {}) {
  if (!isRealIsoDate(startDate) || !isRealIsoDate(endDate) || startDate > endDate ||
      !isCanonicalCollectedAt(observedAt) ||
      !Array.isArray(payload) || payload.length > PERSONAL_HISTORY_MAX_ROWS ||
      !["complete", "partial", "unknown"].includes(status) ||
      !Array.isArray(qualifications) || qualifications.some((item) => typeof item !== "string") ||
      !Array.isArray(partialDays) || partialDays.some((item) => !isRealIsoDate(item)) ||
      !Array.isArray(observations)) {
    throw fail("MEASUREMENT_REPORT_INVALID");
  }
  const providerQualifications = [...new Set(qualifications)].sort();
  const rowStatuses = new Map();
  for (const row of payload) {
    if (!isObject(row) || !isRealIsoDate(row.date) ||
        !["complete", "partial", "unknown"].includes(row.coverage)) continue;
    rowStatuses.set(row.date, row.coverage);
  }
  const observedPartialDays = [...rowStatuses.entries()]
    .filter(([, rowStatus]) => rowStatus === "partial")
    .map(([date]) => date);
  const coveredPartialDays = [...new Set([...partialDays, ...observedPartialDays])].sort();
  if (coveredPartialDays.some((day) => day < startDate || day > endDate)) throw fail("MEASUREMENT_REPORT_INVALID");
  const partialSet = new Set(coveredPartialDays);
  const hasDayExceptions = coveredPartialDays.length > 0 || [...rowStatuses.values()].some((value) => value !== "complete");
  const dayLocalQualifications = new Set(["partial-day-overlap", "missing-host-coverage"]);
  const providerWideQualification = providerQualifications.some((item) => !dayLocalQualifications.has(item));
  const exclusiveEnd = addCalendarDays(endDate, 1);
  const coverage = [];
  for (let day = startDate; day < exclusiveEnd; day = addCalendarDays(day, 1)) {
    const rowStatus = rowStatuses.get(day);
    const dayStatus = partialSet.has(day) ? "partial"
      : providerWideQualification && status === "partial" ? rowStatus === "unknown" ? "unknown" : "partial"
        : rowStatus ?? (hasDayExceptions && status === "partial" ? "complete" : status);
    const previous = coverage.at(-1);
    if (previous?.status === dayStatus && previous.end === day) previous.end = addCalendarDays(day, 1);
    else coverage.push({ start: day, end: addCalendarDays(day, 1), status: dayStatus });
  }
  return {
    scope,
    sliceKey,
    start: startDate,
    end: exclusiveEnd,
    observedAt,
    basis: "provider",
    status,
    ...(providerQualifications.length ? { qualifications: providerQualifications } : {}),
    ...(coveredPartialDays.length ? { partialDays: coveredPartialDays } : {}),
    ...(observations.length ? { observations: structuredClone(observations) } : {}),
    ...(facts !== undefined ? { facts: structuredClone(facts) } : {}),
    coverage,
    rows: payload
  };
}

function measurementProviderContext(options = {}) {
  return {
    getRemainingTimeInMillis: options.context?.getRemainingTimeInMillis,
    fetch: options.fetch ?? options.context?.fetch
  };
}

async function acquireGa4Measurement(scope, sliceKey, env, now, options) {
  const source = scope.surfaceId;
  const kind = scope.kind;
  const selector = measurementSelection(scope);
  let selection;
  if (source === "personal-site") {
    try { selection = parsePersonalAnalyticsSelection(selector); } catch { throw fail("PERSONAL_ANALYTICS_CONFIGURATION_INVALID"); }
  } else {
    try { selection = validateAudienceHistorySelection({ [source]: { ga4: selector } })[source].ga4; }
    catch { throw fail("AUDIENCE_HISTORY_CONFIGURATION_INVALID"); }
  }
  const range = source === "personal-site"
    ? kind === "visitors" ? personalVisitorHistoryMonthRange(selection, sliceKey, now)
      : personalHistoryRangeForMonth(selection, sliceKey, now)
    : audienceHistoryRange(selection, sliceKey, now);
  if (!range) throw fail("MEASUREMENT_RANGE_EMPTY");
  const token = options.readGoogleAccessToken
    ? await options.readGoogleAccessToken(env)
    : await readGoogleAccessToken(env, { fetch: options.fetch ?? options.context?.fetch });
  const collectedAt = new Date(now).toISOString();
  const context = measurementProviderContext(options);
  if (source === "personal-site") {
    if (!["traffic", "sessions", "inbound", "outbound", "visitors"].includes(kind)) throw fail("MEASUREMENT_REPORT_UNSUPPORTED");
    const report = await requestPersonalHistoryReport(selection, token, range, kind, collectedAt,
      range.partial === true, range.partialDays ?? [], { ...context, preservePeers: true });
    const resultScope = measurementScope(scope, "ga4", kind, selection, selection.timeZone);
    return measurementReport(resultScope, sliceKey, report.rows, {
      startDate: report.startDate, endDate: report.endDate, observedAt: report.observedAt,
      status: report.status, qualifications: report.qualifications ?? [], partialDays: report.partialDays ?? [],
      observations: report.observations ?? [], facts: report.facts
    });
  }
  if (!["traffic", "sessions", "inbound", "outbound"].includes(kind)) throw fail("MEASUREMENT_REPORT_UNSUPPORTED");
  const report = await requestAudienceHistoryReport(selection, token, range, kind, collectedAt, source, context,
    { preservePeers: true });
  const resultScope = measurementScope(scope, "ga4", kind, selection, selection.timeZone);
  return measurementReport(resultScope, sliceKey, report.rows, {
    startDate: report.startDate, endDate: report.endDate, observedAt: report.observedAt,
    status: report.status, qualifications: report.qualifications ?? [], partialDays: report.partialDays ?? [], facts: report.facts
  });
}

async function acquireDondeSignupMeasurement(scope, sliceKey, env, now, options) {
  if (scope.surfaceId !== DONDE_SOURCE || scope.kind !== "verified-signups") throw fail("MEASUREMENT_SCOPE_INVALID");
  const selector = measurementSelection(scope);
  const legacySelector = exactKeys(selector, ["source", "report"]) &&
    selector.source === DONDE_SOURCE && selector.report === "verified-signups";
  if (Object.keys(selector).length !== 0 && !legacySelector) throw fail("MEASUREMENT_SELECTOR_INVALID");
  const { response, observedAt, endDate } = await fetchDondeSignupReport(env, sliceKey, now,
    { ...measurementProviderContext(options), readApiKey: options.readDondeSignupsApiKey });
  let normalized;
  try { normalized = normalizeDondeSignupHistory(response, sliceKey, { observedAt, endDate }).reports["verified-signups"]; }
  catch { throw fail("DONDE_SIGNUPS_REPORT_INVALID"); }
  const status = normalized.rows.every((row) => row.coverage === "complete") ? "complete"
    : normalized.rows.some((row) => row.coverage === "partial") ? "partial" : "unknown";
  const resultScope = measurementScope(scope, scope.provider, "verified-signups", selector, "UTC");
  return measurementReport(resultScope, sliceKey, normalized.rows, {
    startDate: normalized.startDate, endDate: normalized.endDate, observedAt: normalized.observedAt, status
  });
}

function robotProductObservationRows(scope, product) {
  const day = product.asOf.slice(0, 10);
  const reportScopeId = typeof scope.id === "string" ? scope.id : createHash("sha256").update(JSON.stringify([ROBOT_SOURCE, product.asOf])).digest("hex");
  const windows = [
    ["robot-registered-users", "users", "total", product.registeredUsers],
    ...["newUsers", "activeUsers", "bedrockCostUsd"].flatMap((family) =>
      Object.entries(product[family]).map(([window, value]) => [
        `robot-${family}`, family === "bedrockCostUsd" ? "USD" : "users", window, value
      ])),
  ];
  return windows.map(([metric, unit, window, value]) => {
    const hours = { hours24: 24, days3: 72, days7: 168 }[window];
    const windowStart = hours ? new Date(Date.parse(product.asOf) - hours * 60 * 60 * 1000).toISOString() : null;
    return {
      id: createHash("sha256").update(JSON.stringify(["current", ROBOT_SOURCE, metric, window, product.asOf])).digest("hex"),
      metric, subjectKey: `${windowStart ?? ""}|${window}`, value, unit, window, period: window, periodKey: window,
      periodStart: day, periodEnd: addCalendarDays(day, 1), asOf: product.asOf, observedAt: product.generatedAt, basis: "current",
      provenance: { source: "current-state", family: "robot-product", scopeId: reportScopeId, period: window, window,
        windowStart, windowEnd: product.asOf, generatedAt: product.generatedAt }, coverage: "complete"
    };
  });
}

async function acquireRobotProductMeasurement(scope, sliceKey, env, now, options) {
  if (scope.surfaceId !== ROBOT_SOURCE || !["product", "robot-product"].includes(scope.kind)) throw fail("MEASUREMENT_SCOPE_INVALID");
  const selector = measurementSelection(scope);
  const legacySelector = exactKeys(selector, ["source", "report"]) &&
    selector.source === ROBOT_SOURCE && selector.report === "product";
  if (Object.keys(selector).length !== 0 && !legacySelector) throw fail("MEASUREMENT_SELECTOR_INVALID");
  const key = options.readRobotMetricsApiKey
    ? await options.readRobotMetricsApiKey(env)
    : await readRobotMetricsApiKey(env);
  const response = await fetchJson(ROBOT_METRICS_ENDPOINT, ROBOT_SOURCE, "product", {
    headers: { accept: "application/json", "x-api-key": key }, redirect: "error",
    fetch: options.fetch ?? options.context?.fetch, maxDecodedBytes: MAX_DECODED_SOURCE_BODY_BYTES,
    tooLargeCode: "SOURCE_BODY_TOO_LARGE", readFailedCode: "SOURCE_BODY_READ_FAILED"
  });
  let product;
  try { product = normalizeRobotProduct(response); } catch { throw fail("ROBOT_METRICS_INVALID"); }
  // `generatedAt` is produced by the provider after the request begins.  A
  // pre-request capture can therefore be a few milliseconds older than a
  // valid response.  Re-read the clock after the response while retaining the
  // future-timestamp guard. Tests may supply the post-fetch clock explicitly.
  const postFetchNow = options.afterFetchNow === undefined ? Date.now()
    : typeof options.afterFetchNow === "function" ? new Date(options.afterFetchNow()).getTime()
      : new Date(options.afterFetchNow).getTime();
  const effectiveNow = Number.isFinite(postFetchNow) ? Math.max(now, postFetchNow) : now;
  if (Date.parse(product.asOf) > effectiveNow || Date.parse(product.generatedAt) > effectiveNow) {
    throw fail("ROBOT_METRICS_INVALID");
  }
  const observedDay = product.asOf.slice(0, 10);
  if (sliceKey !== observedDay.slice(0, 7)) throw fail("MEASUREMENT_RANGE_EMPTY");
  const typed = scope.kind === "robot-product";
  const resultKind = typed ? "robot-product" : "product";
  const resultProvider = scope.provider === "robot-api" ? "robot-api" : scope.provider;
  const resultScope = measurementScope(scope, resultProvider, resultKind, selector, "UTC");
  const report = measurementReport(resultScope, sliceKey, typed ? [] : [{ date: observedDay, ...product }], {
    startDate: observedDay, endDate: observedDay, observedAt: product.generatedAt
  });
  if (typed) report.observations = robotProductObservationRows(scope, product);
  return report;
}

function publicGoogleObservation(scope, family, period, record, valueKey, unit) {
  const startDate = record.startDate;
  const endDate = record.endDate;
  const observedAt = record.collectedAt;
  if (!isRealIsoDate(startDate) || !isRealIsoDate(endDate) || startDate > endDate ||
      !isCanonicalCollectedAt(observedAt) || !Number.isSafeInteger(record[valueKey]) || record[valueKey] < 0) {
    throw fail("GOOGLE_REPORT_INVALID");
  }
  const metric = family === "articleViews" ? "article-views"
    : family === "directoryViews" ? "directory-views" : "directory-outbound-clicks";
  return {
    id: createHash("sha256").update(JSON.stringify([scope.surfaceId, scope.provider, scope.kind, period, record.scopeId])).digest("hex"),
    metric,
    subjectKey: period,
    value: record[valueKey],
    unit,
    period,
    periodKey: period,
    periodStart: startDate,
    periodEnd: addCalendarDays(endDate, 1),
    asOf: observedAt,
    observedAt,
    basis: record.basis ?? "period",
    provenance: {
      source: "google",
      family,
      period,
      scopeId: record.scopeId,
      publication: record.publication,
      timeZone: record.timeZone,
      ...(record.qualifications?.length ? { qualifications: record.qualifications } : {})
    },
    coverage: record.qualifications?.length ? "partial" : "complete"
  };
}

function searchConsoleObservation(scope, period, record) {
  if (!isRealIsoDate(record.startDate) || !isRealIsoDate(record.endDate) || record.startDate > record.endDate ||
      !isCanonicalCollectedAt(record.collectedAt) || !Number.isSafeInteger(record.clicks) || record.clicks < 0) {
    throw fail("SEARCH_CONSOLE_REPORT_INVALID");
  }
  return {
    id: createHash("sha256").update(JSON.stringify([scope.surfaceId, scope.provider, scope.kind, period, record.scopeId])).digest("hex"),
    metric: "article-search-clicks",
    subjectKey: period,
    value: record.clicks,
    unit: "clicks",
    period,
    periodKey: period,
    periodStart: record.startDate,
    periodEnd: addCalendarDays(record.endDate, 1),
    asOf: record.collectedAt,
    observedAt: record.collectedAt,
    basis: record.basis ?? "period",
    provenance: {
      source: "search-console",
      family: "articleSearchClicks",
      period,
      scopeId: record.scopeId,
      publication: record.publication,
      timeZone: record.timeZone
    },
    coverage: "complete"
  };
}

function reportForPublicRecords(scope, sliceKey, records, { family, valueKey, unit, now, failedPeriods = [] }) {
  const entries = Object.entries(records ?? {});
  const observations = entries.map(([period, record]) => publicGoogleObservation(scope, family, period, record, valueKey, unit));
  const startDate = `${sliceKey}-01`;
  const endDate = new Date(Date.parse(`${sliceKey}-01T00:00:00.000Z`));
  endDate.setUTCMonth(endDate.getUTCMonth() + 1);
  endDate.setUTCDate(0);
  const latest = new Date(now).toISOString().slice(0, 10);
  const end = sliceKey === latest.slice(0, 7) ? latest : endDate.toISOString().slice(0, 10);
  const resultScope = measurementScope(scope, "ga4", scope.kind, measurementSelection(scope), scope.timeZone ?? "UTC");
  return measurementReport(resultScope, sliceKey, [], {
    startDate, endDate: end, observedAt: new Date(now).toISOString(),
    status: failedPeriods.length > 0 ? (observations.length ? "partial" : "unknown")
      : observations.length === entries.length ? "complete" : observations.length ? "partial" : "unknown",
    observations
  });
}

async function acquirePublicGoogleMeasurement(scope, sliceKey, env, now, options) {
  const selector = measurementSelection(scope);
  const family = scope.kind === "articleViews" ? "articleViews"
    : scope.kind === "directoryViews" ? "directoryViews" : "directoryOutboundClicks";
  if ((family === "articleViews" && scope.surfaceId !== SIMPLE_AWS_SOURCE) ||
      (family !== "articleViews" && scope.surfaceId !== DONDE_SOURCE)) throw fail("MEASUREMENT_SCOPE_INVALID");
  let token;
  try {
    token = options.readGoogleAccessToken
      ? await options.readGoogleAccessToken(env)
      : await readGoogleAccessToken(env, { fetch: options.fetch ?? options.context?.fetch });
  }
  catch (error) { if (error instanceof CollectorError) throw error; throw fail("ANALYTICS_CREDENTIAL_INVALID"); }
  const collectedAt = new Date(now).toISOString();
  const result = family === "articleViews"
    ? await collectArticleViews(selector, token, collectedAt, now, { fetch: options.fetch ?? options.context?.fetch })
    : family === "directoryViews"
      ? await collectDirectoryViews(selector, token, collectedAt, now, { fetch: options.fetch ?? options.context?.fetch })
      : await collectDirectoryOutboundClicks(selector, token, collectedAt, now, { fetch: options.fetch ?? options.context?.fetch });
  if (!result.group && result.failedPeriods?.length) throw fail(result.failureCode ?? "GOOGLE_REPORT_FAILED");
  if (!result.group && result.eligiblePeriods?.length === 0) throw fail("MEASUREMENT_RANGE_EMPTY");
  return reportForPublicRecords(scope, sliceKey, result.group?.records, {
    family, valueKey: family === "directoryOutboundClicks" ? "clicks" : "views", unit: family === "directoryOutboundClicks" ? "clicks" : "views", now,
    failedPeriods: result.failedPeriods
  });
}

async function acquireSearchConsoleMeasurement(scope, sliceKey, env, now, options) {
  if (scope.surfaceId !== SIMPLE_AWS_SOURCE || scope.kind !== "articleSearchClicks") throw fail("MEASUREMENT_SCOPE_INVALID");
  const selector = measurementSelection(scope);
  let token;
  try {
    token = options.readGoogleAccessToken
      ? await options.readGoogleAccessToken(env)
      : await readGoogleAccessToken(env, { fetch: options.fetch ?? options.context?.fetch });
  }
  catch (error) { if (error instanceof CollectorError) throw error; throw fail("ANALYTICS_CREDENTIAL_INVALID"); }
  const collectedAt = new Date(now).toISOString();
  const result = await collectArticleSearchClicks(selector, token, collectedAt, now, { fetch: options.fetch ?? options.context?.fetch });
  if (!result.group && result.failedPeriods?.length) throw fail(result.failureCode ?? "SEARCH_CONSOLE_REPORT_FAILED");
  if (!result.group && result.eligiblePeriods?.length === 0) throw fail("MEASUREMENT_RANGE_EMPTY");
  const entries = Object.entries(result.group?.records ?? {});
  const observations = entries.map(([period, record]) => searchConsoleObservation(scope, period, record));
  const startDate = `${sliceKey}-01`;
  const monthEnd = new Date(Date.parse(`${sliceKey}-01T00:00:00.000Z`));
  monthEnd.setUTCMonth(monthEnd.getUTCMonth() + 1);
  monthEnd.setUTCDate(0);
  const currentDay = new Date(now).toISOString().slice(0, 10);
  const endDate = sliceKey === currentDay.slice(0, 7) ? currentDay : monthEnd.toISOString().slice(0, 10);
  const resultScope = measurementScope(scope, "search-console", "articleSearchClicks", selector, GOOGLE_SEARCH_TIME_ZONE);
  return measurementReport(resultScope, sliceKey, [], {
    startDate, endDate, observedAt: collectedAt,
    status: observations.length === entries.length ? "complete" : observations.length ? "partial" : "unknown", observations
  });
}

async function acquireYoutubeMeasurement(scope, sliceKey, env, now, options) {
  if (scope.surfaceId !== "youtube" || scope.kind !== "recordings") throw fail("MEASUREMENT_SCOPE_INVALID");
  const selector = measurementSelection(scope);
  const requested = Array.isArray(selector.videoIds) ? selector.videoIds.slice()
    : selector.videoId ? [selector.videoId] : Array.isArray(selector.recordings) ? selector.recordings.map((row) => row.videoId) : [];
  if (requested.length === 0 || requested.some((id) => typeof id !== "string" || !YOUTUBE_VIDEO_ID_PATTERN.test(id)) ||
      new Set(requested).size !== requested.length) throw fail("MEASUREMENT_SELECTOR_INVALID");
  const key = options.readYoutubeApiKey
    ? await options.readYoutubeApiKey(env)
    : await readYoutubeApiKey(env);
  const rows = await fetchYoutubeViews(requested, key, measurementProviderContext(options));
  if (rows.length !== requested.length) throw fail("YOUTUBE_REPORT_INCOMPLETE");
  const byId = new Map(rows.map((row) => [row.videoId, row.views]));
  const recordingMetadata = new Map((Array.isArray(selector.recordings) ? selector.recordings : [])
    .filter((row) => isObject(row) && typeof row.videoId === "string")
    .map((row) => [row.videoId, row]));
  const observedAt = new Date(now).toISOString();
  if (sliceKey !== observedAt.slice(0, 7)) throw fail("MEASUREMENT_RANGE_EMPTY");
  const payload = requested.map((videoId) => {
    const metadata = recordingMetadata.get(videoId);
    return {
      date: observedAt.slice(0, 10),
      videoId,
      ...(metadata?.language === undefined ? {} : { language: metadata.language }),
      ...(metadata?.scope === undefined ? {} : { scope: metadata.scope }),
      views: byId.get(videoId)
    };
  });
  const resultScope = measurementScope(scope, "youtube", "recordings", selector, "UTC");
  const observations = payload.map((row) => ({
    id: createHash("sha256").update(JSON.stringify(["youtube", row.videoId, observedAt])).digest("hex"),
    metric: "recording-views",
    recordingId: row.videoId,
    subjectKey: `recording:${row.videoId}`,
    ...(row.language === undefined ? {} : { language: row.language }),
    value: row.views,
    unit: "views",
    periodStart: row.date,
    periodEnd: addCalendarDays(row.date, 1),
    asOf: observedAt,
    observedAt,
    basis: "cumulative",
    provenance: { source: "youtube", videoId: row.videoId, scopeId: resultScope.id ?? null },
    coverage: "complete"
  }));
  return measurementReport(resultScope, sliceKey, [], {
    startDate: observedAt.slice(0, 10), endDate: observedAt.slice(0, 10), observedAt, observations
  });
}

function newsletterSelectionFromScope(scope) {
  const selector = measurementSelection(scope);
  try {
    return { selector, newsletter: validateNewsletterSelection({ id: NEWSLETTER_PUBLICATION.id, ...selector }) };
  } catch { throw fail("NEWSLETTER_CONFIGURATION_INVALID"); }
}

async function acquireBeehiivMeasurement(scope, sliceKey, env, now, options) {
  if (scope.surfaceId !== SIMPLE_AWS_SOURCE) throw fail("MEASUREMENT_SCOPE_INVALID");
  const { selector, newsletter } = newsletterSelectionFromScope(scope);
  const source = { id: SIMPLE_AWS_SOURCE, publicationId: newsletter.publicationId, language: newsletter.language };
  const key = options.readBeehiivApiKey
    ? await options.readBeehiivApiKey(env)
    : await readBeehiivApiKey(env);
  const fetchImpl = options.fetch ?? options.context?.fetch;
  const collectedAt = new Date(now).toISOString();
  const bounds = editorialMonthBounds(sliceKey);
  if (scope.kind === "subscriptionStock") {
    if (sliceKey !== collectedAt.slice(0, 7)) throw fail("MEASUREMENT_RANGE_EMPTY");
    const envelope = await fetchJson(`${BEEHIIV_API_ENDPOINT}${encodeURIComponent(newsletter.publicationId)}?expand=stats`,
      "simple-aws", 1, { headers: { accept: "application/json", authorization: `Bearer ${key}` }, redirect: "error", fetch: fetchImpl });
    const count = envelope?.data?.id === newsletter.publicationId && isObject(envelope.data.stats)
      ? envelope.data.stats.active_subscriptions : null;
    if (!Number.isSafeInteger(count) || count < 0) throw fail("NEWSLETTER_RESPONSE_INVALID");
    const resultScope = measurementScope(scope, "beehiiv", scope.kind, selector, "UTC");
    return measurementReport(resultScope, sliceKey, [{ date: collectedAt.slice(0, 10), activeSubscriptions: count }], {
      startDate: collectedAt.slice(0, 10), endDate: collectedAt.slice(0, 10), observedAt: collectedAt
    });
  }
  if (scope.kind === "emailActivity") {
    const endDate = bounds.endDate < historyEndDate(now) ? bounds.endDate : historyEndDate(now);
    if (bounds.startDate > endDate) throw fail("MEASUREMENT_RANGE_EMPTY");
    const rows = [];
    for (const chunk of newsletterEngagementChunksForRange(bounds.startDate, endDate)) {
      rows.push(...await requestNewsletterEngagementChunk(newsletter, key, chunk, { fetch: fetchImpl }));
    }
    const expectedDays = Math.floor((Date.parse(endDate) - Date.parse(bounds.startDate)) / 86_400_000) + 1;
    const complete = rows.length === expectedDays && rows.every((row) => isValidBeehiivEventCount(row.total_opens) &&
      isValidBeehiivEventCount(row.total_verified_clicks));
    const resultScope = measurementScope(scope, "beehiiv", scope.kind, selector, "UTC");
    const normalizedRows = rows.map((row) => ({
      date: row.date,
      opens: row.total_opens,
      uniqueOpens: row.unique_opens ?? row.unique_opens_count ?? null,
      verifiedClicks: row.total_verified_clicks,
      uniqueVerifiedClicks: row.unique_verified_clicks ?? null,
    }));
    return measurementReport(resultScope, sliceKey, normalizedRows, {
      startDate: bounds.startDate, endDate, observedAt: collectedAt, status: complete ? "complete" : "partial"
    });
  }
  if (scope.kind === "subscriptionSignups") {
    const endDate = bounds.endDate < addCalendarDays(new Date(now).toISOString().slice(0, 10), -1)
      ? bounds.endDate : addCalendarDays(new Date(now).toISOString().slice(0, 10), -1);
    if (bounds.startDate > endDate) throw fail("MEASUREMENT_RANGE_EMPTY");
    const data = await collectBeehiivSubscriptionRows({ month: sliceKey, endDate, requestCursor: ({ cursor, creationDate, limit }) => {
      const url = beehiivSubscriptionsRequest({ publicationId: newsletter.publicationId, cursor, creationDate, limit });
      return fetchJson(url, "simple-aws-subscriptions", creationDate, {
        headers: { accept: "application/json", authorization: `Bearer ${key}` }, redirect: "error", fetch: fetchImpl,
        noRedirectRetry: true, timeoutMs: REQUEST_TIMEOUT_MS, maxDecodedBytes: MAX_DECODED_SOURCE_BODY_BYTES
      });
    } });
    if (data.truncated) throw fail("BEEHIIV_SUBSCRIPTIONS_TRUNCATED");
    const report = aggregateBeehiivSubscriptions(data.rows, { month: sliceKey, observedAt: collectedAt, coverage: "complete" });
    const resultScope = measurementScope(scope, "beehiiv", scope.kind, selector, "UTC");
    return measurementReport(resultScope, sliceKey, report.rows, {
      startDate: report.startDate, endDate, observedAt: report.observedAt, status: report.status
    });
  }
  if (scope.kind === "postStats") {
    const result = await collectSimpleAws(source, now, env, {
      catalogMetadata: true, includeStats: true, includePostId: true, fetch: fetchImpl,
      readBeehiivApiKey: () => key, cache: options.cache
    });
    if (!Array.isArray(result.postStats)) throw fail("BEEHIIV_POST_STATS_UNAVAILABLE");
    const report = buildBeehiivPostStatsReport(result.postStats, {
      month: sliceKey, observedAt: collectedAt, coverage: "complete", language: newsletter.language
    });
    const resultScope = measurementScope(scope, "beehiiv", scope.kind, selector, "UTC");
    return measurementReport(resultScope, sliceKey, report.rows.map((row) => ({ ...row, date: row.publishedAt.slice(0, 10) })), {
      startDate: report.startDate, endDate: bounds.endDate, observedAt: report.observedAt, status: report.rows.length ? "complete" : "partial"
    });
  }
  throw fail("MEASUREMENT_REPORT_UNSUPPORTED");
}

async function acquireHashnodeMeasurement(scope, sliceKey, now, options) {
  if (scope.surfaceId !== CLOUDY_SOURCE || scope.kind !== "counterSnapshot") throw fail("MEASUREMENT_SCOPE_INVALID");
  const selector = measurementSelection(scope);
  const legacySelector = exactKeys(selector, ["source", "report"]) &&
    selector.source === CLOUDY_SOURCE && selector.report === "counterSnapshot";
  const semanticSelector = (exactKeys(selector, ["authorName"]) || exactKeys(selector, ["authorName", "language"])) &&
    selector.authorName === "Guillermo Ojeda" && (selector.language === undefined || selector.language === "en");
  if (!legacySelector && !semanticSelector) throw fail("MEASUREMENT_SELECTOR_INVALID");
  const source = { id: CLOUDY_SOURCE, authorName: semanticSelector ? selector.authorName : "Guillermo Ojeda", language: "en" };
  const observedAt = new Date(now).toISOString();
  if (sliceKey !== observedAt.slice(0, 7)) throw fail("MEASUREMENT_RANGE_EMPTY");
  const result = await collectCloudyThings(source, now, { includeViews: true, fetch: options.fetch ?? options.context?.fetch });
  const rows = result.reachRecords ?? [];
  const report = makeCloudyCounterSnapshot(rows, { month: sliceKey, observedAt, coverage: "complete" });
  const resultScope = measurementScope(scope, "hashnode", scope.kind, selector, "UTC");
  const captureDate = observedAt.slice(0, 10);
  // This is a cumulative snapshot taken on captureDate.  The article's
  // publication date remains payload provenance; it is not the measurement
  // day and must not place an old article outside the snapshot interval.
  const snapshotRows = report.rows.map((row) => ({ ...row, date: captureDate, observedAt }));
  return measurementReport(resultScope, sliceKey, snapshotRows, {
    startDate: captureDate, endDate: captureDate, observedAt: report.observedAt, status: report.status
  });
}

async function acquireMeasurementReport(command, options = {}) {
  if (!isObject(command) || !isObject(command.scope)) throw fail("MEASUREMENT_COMMAND_INVALID");
  const sliceKey = measurementMonth(command.sliceKey);
  const scope = command.scope;
  // Provider helpers memoize credential promises on their environment object.
  // Lambda receives a plain configuration object, while the CLI passes
  // process.env, whose setters coerce Promise values to strings.  Isolate one
  // plain invocation object so candidate calls cannot poison process.env or
  // reuse a stringified promise on the next report.
  const env = { ...(options.env ?? process.env) };
  const nowValue = options.now === undefined ? Date.now() : options.now instanceof Date ? options.now.getTime() :
    typeof options.now === "function" ? new Date(options.now()).getTime() : new Date(options.now).getTime();
  if (!Number.isFinite(nowValue)) throw fail("MEASUREMENT_NOW_INVALID");
  if (["articleViews", "directoryViews", "directoryOutboundClicks"].includes(scope.kind)) {
    return acquirePublicGoogleMeasurement(scope, sliceKey, env, nowValue, options);
  }
  if (scope.kind === "articleSearchClicks") {
    return acquireSearchConsoleMeasurement(scope, sliceKey, env, nowValue, options);
  }
  if (scope.provider === "ga4") return acquireGa4Measurement(scope, sliceKey, env, nowValue, options);
  if ([DONDE_SOURCE, "donde"].includes(scope.provider)) return acquireDondeSignupMeasurement(scope, sliceKey, env, nowValue, options);
  if ([ROBOT_SOURCE, "robot", "robot-metrics", "robot-api"].includes(scope.provider)) return acquireRobotProductMeasurement(scope, sliceKey, env, nowValue, options);
  if (scope.provider === "youtube") return acquireYoutubeMeasurement(scope, sliceKey, env, nowValue, options);
  if (scope.provider === "beehiiv") return acquireBeehiivMeasurement(scope, sliceKey, env, nowValue, options);
  if (scope.provider === "hashnode") return acquireHashnodeMeasurement(scope, sliceKey, nowValue, options);
  throw fail("MEASUREMENT_PROVIDER_UNSUPPORTED");
}

// A publication can succeed using older observations after a partial acquisition.
// Keep receipts and measured intervals in the private log, without provider selectors.
function collectionSummary(result, requestId) {
  const unit = ({ source, status, code, receipt, dataRevision }) => ({
    source, status, code, operationId: receipt?.operationId, dataRevision
  });
  const catalog = (result.catalog ?? []).map(item => ({ ...unit(item), count: item.count }));
  const measurements = (result.measurements ?? []).map(item => ({
    ...unit(item), kind: item.kind, sliceKey: item.sliceKey,
    reportStatus: item.report?.status, observedAt: item.report?.observedAt,
    coverage: item.report?.coverage?.map(({ start, end, status }) => ({ start, end, status })),
    rowCount: item.rowCount, observationCount: item.observationCount
  }));
  const accepted = item => item.status === "succeeded" && Boolean(item.operationId);
  const complete = catalog.every(accepted) && measurements.every(item =>
    accepted(item) && item.reportStatus === "complete" && item.coverage?.length &&
    item.coverage.every(range => range.status === "complete"));
  return {
    event: complete ? "content_stats_production_collection_succeeded" : "content_stats_production_collection_partial",
    requestId, action: result.action ?? "publish", source: result.source, month: result.month,
    publication: result.publication ?? result, catalog, measurements
  };
}

async function runProductionAction(actionDetails, event, context) {
  const runtime = await import("./audience-production-runtime.mjs");
  const env = { ...(process.env || {}) };
  // A new backfill can legitimately correct a previously acquired month.
  const operationSeed = operationSeedFor(event, context);
  const outputBucket = env.STATS_BUCKET ?? env.AUDIENCE_PUBLIC_BUCKET;
  const result = await runtime.runProductionCollector({
    action: actionDetails.action,
    ...(actionDetails.month ? { month: actionDetails.month } : {}),
    ...(actionDetails.source ? { source: actionDetails.source } : {}),
    operationSeed,
    env,
    outputBucket,
    outputKey: env.STATS_OUTPUT_KEY ?? "content-stats/v1/current.json",
    getAccessToken: () => readGoogleAccessToken(env),
    acquireCatalog: (source, options = {}) => acquireCatalogPublications(source, {
      fetch: options.fetch,
      now: options.now,
      knownBuilderIds: options.knownBuilderIds,
      knownCaylentPublications: options.knownCaylentPublications,
      readBeehiivApiKey: () => readBeehiivApiKey(env),
      cache: options.cache
    }),
    acquireMeasurement: (scope, sliceKey, options = {}) => acquireMeasurementReport({ scope, sliceKey }, {
      ...options,
      env,
      fetch: options.fetch,
      now: options.now
    })
  });
  log("info", collectionSummary(result, context?.awsRequestId));
  return result;
}

async function handler(event, context) {
  let action = "refresh";
  let actionDetails = { action: "refresh" };
  try {
    actionDetails = validateAction(event);
    action = actionDetails.action;
    return await runProductionAction(actionDetails, event, context);
  } catch (error) {
    const code = error instanceof CollectorError ? error.code : "COLLECTION_FAILED";
    log("error", { event: "content_stats_collection_failed", action, code });
    if (error instanceof CollectorError) throw error;
    throw fail(code);
  }
}

// Reuse the collector's canonical public-output verifier for the Aurora
// candidate instead of maintaining a second nested schema implementation.
module.exports = {
  collectionSummary,
  PUBLIC_FAMILIES,
  acquireCatalogPublications,
  acquireMeasurementReport,
  acquireNewsletterEngagement,
  acquireNewsletterSnapshot,
  newsletterEmailsSentScopeFingerprint,
  newsletterEngagementHistoryScopeFingerprint,
  newsletterEngagementScopeFingerprint,
  newsletterScopeFingerprint,
  handler,
  operationSeedFor,
  validateAction,
  validateOutput
};
