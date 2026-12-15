const { createHash } = require("node:crypto");
const { isDeepStrictEqual } = require("node:util");
const { GetObjectCommand, PutObjectCommand, S3Client } = require("@aws-sdk/client-s3");
const { GetSecretValueCommand, SecretsManagerClient } = require("@aws-sdk/client-secrets-manager");
const { GetParameterCommand, SSMClient } = require("@aws-sdk/client-ssm");
const {
  addCalendarDays,
  addCalendarMonths,
  articleInventoryScopeFingerprint,
  awsForEngineersAnalytics,
  awsForEngineersReachPaths,
  directoryArticleViewsScopeFingerprint,
  directoryReachSelectionScopeFingerprint,
  isValidContentReachGroup,
  localDateAt,
  makeContentReach,
  reachPathsFromPublications,
  reachCloudyScopeId,
  scopeFingerprint,
  selectedAwsForEngineersReachPaths,
  selectedDondeReachPaths,
  supportedDirectoryViewRanges,
  supportedGoogleViewRanges,
  youtubeObservationCompatible,
  projectPrivateBuilder: sharedProjectPrivateBuilder
} = require("./audience-content-reach.cjs");
const {
  parsePersonalAnalyticsSelection,
  personalAnalyticsScopeFingerprint,
  personalHistoryRangeForMonth,
  validatePersonalHistory: validatePersonalHistoryDocument
} = require("./personal-analytics.cjs");
const { BUILDER_VIEWS_START_DATE, MAX_OWNER_INPUTS_BYTES, OWNER_INPUTS_KEY, validateOwnerInputs } = require("./audience-owner-inputs.cjs");
const { validateAudienceReachSelection, validVideoPublications } = require("./audience-reach-selector.cjs");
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

const s3 = new S3Client({});
const secretsManager = new SecretsManagerClient({});
const ssm = new SSMClient({});
const CONTENT_API_ENDPOINT = "https://cdn.builder.io/api/v3/content/blog-post";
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
const PAGE_SIZE = 10;
const MAX_CAYLENT_PAGES = 100;
const BUILDER_PAGE_SIZE = 50;
const MAX_BUILDER_PAGES = 20;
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
const SPEAKING_KINDS = new Set(["talk", "workshop", "training", "panel", "session"]);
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
const PERSONAL_HISTORY_PREFIX = "audience/v1/history/personal-site/";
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
const YOUTUBE_HISTORY_PREFIX = "audience/v1/history/youtube/";
const YOUTUBE_HISTORY_MAX_BYTES = 1024 * 1024;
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

function validateEnvironment(env) {
  const configuration = {
    bucket: requireString(env.STATS_BUCKET, "CONFIGURATION_INVALID"),
    inputKey: requireString(env.STATS_INPUT_KEY, "CONFIGURATION_INVALID"),
    outputKey: requireString(env.STATS_OUTPUT_KEY, "CONFIGURATION_INVALID"),
    stateBucket: requireString(env.STATS_STATE_BUCKET, "CONFIGURATION_INVALID"),
    stateKey: requireString(env.STATS_STATE_KEY, "CONFIGURATION_INVALID"),
    BEEHIIV_API_KEY_SECRET_ARN: env.BEEHIIV_API_KEY_SECRET_ARN,
    GOOGLE_OAUTH_PARAMETER_ARN: env.GOOGLE_OAUTH_PARAMETER_ARN,
    YOUTUBE_API_KEY_SECRET_ARN: env.YOUTUBE_API_KEY_SECRET_ARN,
    DONDE_SIGNUPS_SECRET_ARN: env.DONDE_SIGNUPS_SECRET_ARN,
    ROBOT_METRICS_SECRET_ARN: env.ROBOT_METRICS_SECRET_ARN
  };
  if (configuration.inputKey === configuration.outputKey ||
      configuration.stateBucket === configuration.bucket ||
      configuration.stateKey === configuration.inputKey ||
      configuration.stateKey === configuration.outputKey) {
    throw fail("CONFIGURATION_INVALID");
  }
  return configuration;
}

function validateAction(event) {
  if (event === undefined || event === null) return { action: "refresh" };
  if (!isObject(event)) throw fail("ACTION_INVALID");
  const schedulerFields = new Set([
    "account", "detail", "detail-type", "id", "region", "resources", "replay-name", "source", "time", "version"
  ]);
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
    if (!exactKeys(event, ["action", "source", "month"]) || !["personal-site", DONDE_SOURCE, ROBOT_SOURCE, SIMPLE_AWS_SOURCE, AFE_SOURCE, CLOUDY_SOURCE].includes(event.source) ||
        typeof event.month !== "string" || !/^\d{4}-(?:0[1-9]|1[0-2])$/.test(event.month) ||
        !isRealIsoDate(`${event.month}-01`)) {
      throw fail("ACTION_INVALID");
    }
    return { action, source: event.source, month: event.month };
  }
  throw fail("ACTION_INVALID");
}

async function bodyToString(body) {
  if (body == null) throw fail("INPUT_BODY_MISSING");
  if (typeof body.transformToString !== "function") throw fail("INPUT_BODY_UNREADABLE");
  try {
    const value = await body.transformToString();
    if (typeof value !== "string") throw fail("INPUT_BODY_UNREADABLE");
    return value;
  } catch {
    throw fail("INPUT_BODY_UNREADABLE");
  }
}

async function boundedStorageBodyToString(body, { maxBytes, tooLargeCode, readFailedCode }) {
  if (body && typeof body[Symbol.asyncIterator] === "function") {
    const chunks = [];
    let bytes = 0;
    try {
      for await (const chunk of body) {
        const buffer = Buffer.from(chunk);
        bytes += buffer.length;
        if (bytes > maxBytes) throw fail(tooLargeCode);
        chunks.push(buffer);
      }
      return Buffer.concat(chunks).toString("utf8");
    } catch (error) {
      if (error instanceof CollectorError) throw error;
      throw fail(readFailedCode);
    }
  }
  if (body && typeof body.transformToString === "function") {
    let raw;
    try { raw = await body.transformToString(); } catch { throw fail(readFailedCode); }
    if (typeof raw !== "string") throw fail(readFailedCode);
    if (Buffer.byteLength(raw, "utf8") > maxBytes) throw fail(tooLargeCode);
    return raw;
  }
  throw fail(readFailedCode);
}

async function readInput(bucket, key) {
  let response;
  try {
    response = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  } catch {
    throw fail("INPUT_READ_FAILED");
  }

  let raw;
  try {
    raw = await bodyToString(response && response.Body);
  } catch (error) {
    if (error instanceof CollectorError) throw error;
    throw fail("INPUT_BODY_UNREADABLE");
  }

  try {
    return JSON.parse(raw);
  } catch {
    throw fail("INPUT_JSON_INVALID");
  }
}

async function readAudienceOwnerInput(configuration, inputConfiguration, now) {
  let response;
  try {
    response = await s3.send(new GetObjectCommand({ Bucket: configuration.stateBucket, Key: OWNER_INPUTS_KEY }));
  } catch (error) {
    if (isNoSuchKey(error)) return { status: "unavailable", code: "OWNER_INPUTS_MISSING" };
    return { status: "unavailable", code: "OWNER_INPUTS_READ_FAILED" };
  }
  let raw;
  try {
    raw = await boundedStorageBodyToString(response?.Body, {
      maxBytes: MAX_OWNER_INPUTS_BYTES, tooLargeCode: "OWNER_INPUTS_TOO_LARGE", readFailedCode: "OWNER_INPUTS_READ_FAILED"
    });
  } catch (error) {
    return { status: "unavailable", code: error instanceof CollectorError ? error.code : "OWNER_INPUTS_READ_FAILED" };
  }
  let value;
  try { value = JSON.parse(raw); } catch {
    return { status: "unavailable", code: "OWNER_INPUTS_JSON_INVALID" };
  }
  try {
    validateOwnerInputs(value, { ...inputConfiguration, allowHistorical: true }, now);
    return { status: "read", value };
  } catch (error) {
    return { status: "unavailable", code: error?.code ?? "OWNER_INPUTS_INVALID" };
  }
}

function isObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function validateCaylentSource(source) {
  if (!isObject(source)) throw fail("INPUT_SCHEMA_INVALID");
  if (source.id !== "caylent") throw fail("SOURCE_UNSUPPORTED");
  const validated = {
    id: "caylent",
    authorId: requireString(source.authorId, "INPUT_SCHEMA_INVALID"),
    apiKey: requireString(source.apiKey, "INPUT_SCHEMA_INVALID"),
    language: requireString(source.language, "INPUT_SCHEMA_INVALID"),
    originality: requireString(source.originality, "INPUT_SCHEMA_INVALID")
  };
  if (!SUPPORTED_LANGUAGES.has(validated.language)) throw fail("LANGUAGE_UNSUPPORTED");
  if (validated.originality !== "original") throw fail("ORIGINALITY_POLICY_UNSUPPORTED");
  return validated;
}

function validateBuilderSource(source) {
  if (!isObject(source)) throw fail("INPUT_SCHEMA_INVALID");
  if (source.id !== "builder-center") throw fail("SOURCE_UNSUPPORTED");
  return {
    id: "builder-center",
    authorId: requireString(source.authorId, "INPUT_SCHEMA_INVALID")
  };
}

function validateCloudySource(source) {
  if (!isObject(source)) throw fail("INPUT_SCHEMA_INVALID");
  if (source.id !== "cloudy-things") throw fail("SOURCE_UNSUPPORTED");
  if (!exactKeys(source, ["id", "authorName", "language"])) throw fail("INPUT_SCHEMA_INVALID");
  const authorName = requireString(source.authorName, "INPUT_SCHEMA_INVALID");
  if (source.language !== "en") throw fail("LANGUAGE_UNSUPPORTED");
  return { id: "cloudy-things", authorName, language: "en" };
}

function validateDondeAprendoAwsSource(source) {
  if (!exactKeys(source, ["id"]) || source.id !== "donde-aprendo-aws") throw fail("INPUT_SCHEMA_INVALID");
  return { id: "donde-aprendo-aws" };
}

function validateAwsForEngineersSource(source) {
  if (!exactKeys(source, ["id"]) || source.id !== "aws-for-engineers") throw fail("INPUT_SCHEMA_INVALID");
  return { id: "aws-for-engineers" };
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
  if (typeof value === "string" && (isRealIsoDate(value) || articleInventoryInstant(value) !== null)) {
    return value;
  }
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
      DEV_RESERVED_ROUTE_PAIRS.has(`${username}/${slug}`)) {
    return false;
  }
  return !(username === "a" && /^[0-9a-pA-P]+$/.test(slug));
}

function normalizedArticleDestination(sourceId, value) {
  if (typeof value !== "string" || value === "" || value.trim() !== value) {
    throw fail("ARTICLE_INVENTORY_INVALID");
  }
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw fail("ARTICLE_INVENTORY_INVALID");
  }
  const allowedHosts = ARTICLE_SOURCE_HOSTS[sourceId];
  if (!allowedHosts || parsed.protocol !== "https:" || !allowedHosts.includes(parsed.hostname.toLowerCase()) ||
      parsed.username !== "" || parsed.password !== "" || parsed.port !== "" ||
      parsed.search !== "" || parsed.hash !== "") {
    throw fail("ARTICLE_INVENTORY_INVALID");
  }
  const pathname = parsed.pathname.replace(/\/+$/, "");
  if (pathname === "" || pathname.includes("//") || /%(?:2f|5c)/i.test(pathname)) {
    throw fail("ARTICLE_INVENTORY_INVALID");
  }
  const validPath = sourceId === "caylent" ? /^\/blog\/.+/.test(pathname)
    : sourceId === "builder-center" ? /^\/content\/[^/]+\/.+/.test(pathname)
      : sourceId === "simple-aws" ? /^\/p\/[^/]+$/.test(pathname)
        : sourceId === "cloudy-things" ? /^\/[^/]+$/.test(pathname) && !["/archive", "/rss.xml", "/sitemap.xml", "/recommendations"].includes(pathname)
          : sourceId === "donde-aprendo-aws" || sourceId === "aws-for-engineers"
            ? /^\/blog\/[^/]+$/.test(pathname)
            : sourceId === "dev-community" ? isDevPublicArticlePath(pathname)
              : sourceId === "linkedin-articles" ? /^\/pulse\/.+/.test(pathname)
                : sourceId === "spainclouds" ? /^\/blog\/.+/.test(pathname)
                  : sourceId === "hackernoon" || sourceId === "medium" ? /^\/.+/.test(pathname)
                    : false;
  if (!validPath) throw fail("ARTICLE_INVENTORY_INVALID");
  return `${parsed.origin}${pathname}`;
}

function validateArticleInventory(value, now) {
  if (!exactKeys(value, ["publications", "exclusions"]) ||
      !Array.isArray(value.publications) || !Array.isArray(value.exclusions)) {
    throw fail("ARTICLE_INVENTORY_INVALID");
  }
  const publicationsByKey = new Map();
  const publications = value.publications.map((record) => {
    if (!exactKeys(record, ["sourceId", "title", "language", "publishedAt", "url"]) ||
        !ARTICLE_MANUAL_SOURCE_IDS.includes(record.sourceId) ||
        typeof record.title !== "string" || typeof record.language !== "string" ||
        !SUPPORTED_LANGUAGES.has(record.language) ||
        !(record.publishedAt === null || typeof record.publishedAt === "string")) {
      throw fail("ARTICLE_INVENTORY_INVALID");
    }
    let identityTitle;
    let url;
    try {
      identityTitle = normalizedTitle(record.title);
      url = normalizedArticleDestination(record.sourceId, record.url);
    } catch {
      throw fail("ARTICLE_INVENTORY_INVALID");
    }
    if (record.publishedAt !== null) {
      if (articleInventoryInstant(record.publishedAt) === null || articleDateIsAfter(record.publishedAt, now)) {
        throw fail("ARTICLE_INVENTORY_INVALID");
      }
    }
    const key = `${record.sourceId}\u0000${url}`;
    if (publicationsByKey.has(key)) throw fail("ARTICLE_INVENTORY_INVALID");
    publicationsByKey.set(key, true);
    return {
      sourceId: record.sourceId,
      title: record.title,
      identityTitle,
      language: record.language,
      publishedAt: record.publishedAt,
      url,
      emailOnly: false
    };
  });

  const exclusionKeys = new Set();
  const exclusions = value.exclusions.map((record) => {
    if (!exactKeys(record, ["sourceId", "url"]) || !ARTICLE_INVENTORY_SOURCE_IDS.has(record.sourceId)) {
      throw fail("ARTICLE_INVENTORY_INVALID");
    }
    let url;
    try {
      url = normalizedArticleDestination(record.sourceId, record.url);
    } catch {
      throw fail("ARTICLE_INVENTORY_INVALID");
    }
    const key = `${record.sourceId}\u0000${url}`;
    if (exclusionKeys.has(key) || publicationsByKey.has(key)) throw fail("ARTICLE_INVENTORY_INVALID");
    exclusionKeys.add(key);
    return { sourceId: record.sourceId, url };
  });

  return { publications, exclusions, exclusionKeys };
}

function validateAnalyticsSelection(value) {
  const requiredKeys = ["id", "propertyId", "language", "hostname", "articlePathPattern", "timeZone"];
  const allowedKeys = value && Object.hasOwn(value, "recordedSince")
    ? [...requiredKeys, "recordedSince"]
    : requiredKeys;
  if (!exactKeys(value, allowedKeys) || value.id !== GOOGLE_ANALYTICS_PUBLICATION.id ||
      typeof value.propertyId !== "string" || !/^\d+$/.test(value.propertyId) ||
      value.language !== "en" || value.hostname !== GOOGLE_ANALYTICS_HOSTNAME ||
      value.articlePathPattern !== GOOGLE_ANALYTICS_PATH_PATTERN ||
      !isValidIanaTimeZone(value.timeZone)) {
    throw fail("ANALYTICS_CONFIGURATION_INVALID");
  }
  if (Object.hasOwn(value, "recordedSince") && !isRealIsoDate(value.recordedSince)) {
    throw fail("ANALYTICS_CONFIGURATION_INVALID");
  }
  return {
    id: GOOGLE_ANALYTICS_PUBLICATION.id,
    propertyId: value.propertyId,
    language: "en",
    hostname: GOOGLE_ANALYTICS_HOSTNAME,
    articlePathPattern: GOOGLE_ANALYTICS_PATH_PATTERN,
    timeZone: value.timeZone,
    ...(Object.hasOwn(value, "recordedSince") ? { recordedSince: value.recordedSince } : {})
  };
}

function validateSearchConsoleSelection(value, { allowHistoryMonths = false } = {}) {
  const hasHistoryMonths = isObject(value) && Object.hasOwn(value, "historyMonths");
  const expectedKeys = ["id", "siteUrl", "language", "articleUrlPattern", "availableSince"];
  if (allowHistoryMonths && hasHistoryMonths) expectedKeys.push("historyMonths");
  if (!exactKeys(value, expectedKeys) ||
      !allowHistoryMonths && hasHistoryMonths ||
      value.id !== GOOGLE_ANALYTICS_PUBLICATION.id ||
      value.siteUrl !== GOOGLE_SEARCH_SITE_URL ||
      value.language !== "en" ||
      value.articleUrlPattern !== GOOGLE_SEARCH_ARTICLE_URL_PATTERN ||
      !isRealIsoDate(value.availableSince) ||
      hasHistoryMonths && (!Number.isSafeInteger(value.historyMonths) ||
        value.historyMonths !== GOOGLE_SEARCH_HISTORY_MONTHS)) {
    throw fail("SEARCH_CONSOLE_CONFIGURATION_INVALID");
  }
  return {
    id: GOOGLE_ANALYTICS_PUBLICATION.id,
    siteUrl: GOOGLE_SEARCH_SITE_URL,
    language: "en",
    articleUrlPattern: GOOGLE_SEARCH_ARTICLE_URL_PATTERN,
    availableSince: value.availableSince,
    ...(hasHistoryMonths ? { historyMonths: GOOGLE_SEARCH_HISTORY_MONTHS } : {})
  };
}

function validateDirectoryAnalyticsSelection(value, outboundClicksEnabled = false, recordedSinceEnabled = false) {
  const expectedKeys = ["id", "propertyId", "hostname", "language", "timeZone"];
  if (outboundClicksEnabled) expectedKeys.push("outboundClicks");
  if (recordedSinceEnabled) expectedKeys.push("recordedSince");
  if (!exactKeys(value, expectedKeys) ||
      value.id !== DIRECTORY_ANALYTICS_PUBLICATION.id ||
      typeof value.propertyId !== "string" || !/^\d+$/.test(value.propertyId) ||
      value.hostname !== DIRECTORY_ANALYTICS_HOSTNAME || value.language !== "es" ||
      !isValidIanaTimeZone(value.timeZone) ||
      (outboundClicksEnabled && value.outboundClicks !== true) ||
      (recordedSinceEnabled && !isRealIsoDate(value.recordedSince))) {
    throw fail("DIRECTORY_ANALYTICS_CONFIGURATION_INVALID");
  }
  return {
    id: DIRECTORY_ANALYTICS_PUBLICATION.id,
    propertyId: value.propertyId,
    hostname: DIRECTORY_ANALYTICS_HOSTNAME,
    language: "es",
    timeZone: value.timeZone,
    ...(recordedSinceEnabled ? { recordedSince: value.recordedSince } : {})
  };
}

function validatePersonalAnalyticsSelection(value) {
  try {
    return parsePersonalAnalyticsSelection(value);
  } catch {
    throw fail("PERSONAL_ANALYTICS_CONFIGURATION_INVALID");
  }
}

function validateInput(input) {
  if (!isObject(input)) throw fail("INPUT_SCHEMA_INVALID");
  if (![1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15].includes(input.schemaVersion)) {
    throw fail("INPUT_VERSION_UNSUPPORTED");
  }
  if (input.schemaVersion === 15 && !Object.hasOwn(input, "audienceHistory")) {
    throw fail("INPUT_VERSION_UNSUPPORTED");
  }
  if (input.definitionVersion !== 1) throw fail("INPUT_VERSION_UNSUPPORTED");
  if (input.schemaVersion !== 10 && input.schemaVersion !== 11 && input.schemaVersion !== 12 &&
      input.schemaVersion !== 13 && input.schemaVersion !== 14 && input.schemaVersion !== 15 && Object.hasOwn(input, "newsletterEngagements")) {
    throw fail("INPUT_SCHEMA_INVALID");
  }
  if (Object.hasOwn(input, "newsletterEngagementRecordedSince") &&
      (input.schemaVersion !== 13 && input.schemaVersion !== 14 && input.schemaVersion !== 15 || input.newsletterEngagements !== true)) {
    throw fail("INPUT_SCHEMA_INVALID");
  }

  if (input.schemaVersion === 1) {
    return { schemaVersion: 1, sources: [validateCaylentSource(input.source)] };
  }

  const simpleAwsAllowed = input.schemaVersion === 4 || input.schemaVersion === 5 || input.schemaVersion === 6 ||
    input.schemaVersion === 7 || input.schemaVersion === 8 || input.schemaVersion === 9 ||
    input.schemaVersion === 10 || input.schemaVersion === 11 || input.schemaVersion === 12 || input.schemaVersion === 13 ||
    input.schemaVersion === 14 || input.schemaVersion === 15;
  if (!Array.isArray(input.sources)) {
    throw fail("INPUT_SCHEMA_INVALID");
  }
  const sourcesById = new Map();
  for (const source of input.sources) {
    if (!isObject(source) || typeof source.id !== "string") throw fail("INPUT_SCHEMA_INVALID");
    if (sourcesById.has(source.id)) throw fail("SOURCE_SET_INVALID");
    if (source.id === "caylent") sourcesById.set(source.id, validateCaylentSource(source));
    else if (source.id === "builder-center") sourcesById.set(source.id, validateBuilderSource(source));
    else if (source.id === "cloudy-things") sourcesById.set(source.id, validateCloudySource(source));
    else if (source.id === "donde-aprendo-aws") sourcesById.set(source.id, validateDondeAprendoAwsSource(source));
    else if (source.id === "aws-for-engineers") sourcesById.set(source.id, validateAwsForEngineersSource(source));
    else if (source.id === "simple-aws") {
      if (!simpleAwsAllowed || !exactKeys(source, ["id"])) throw fail("INPUT_SCHEMA_INVALID");
      sourcesById.set(source.id, { id: "simple-aws" });
    }
    else throw fail("SOURCE_UNSUPPORTED");
  }
  const hasSimpleAws = sourcesById.has("simple-aws");
  const hasCloudyThings = sourcesById.has("cloudy-things");
  const hasDondeAprendoAws = sourcesById.has("donde-aprendo-aws");
  const hasAwsForEngineers = sourcesById.has("aws-for-engineers");
  if (!sourcesById.has("caylent") || !sourcesById.has("builder-center")) {
    throw fail("SOURCE_SET_INVALID");
  }

  const configuredSources = (newsletterValue) => {
    const sources = [sourcesById.get("caylent"), sourcesById.get("builder-center")];
    if (!hasSimpleAws) {
      if (hasCloudyThings) sources.push(sourcesById.get("cloudy-things"));
      if (hasDondeAprendoAws) sources.push(sourcesById.get("donde-aprendo-aws"));
      if (hasAwsForEngineers) sources.push(sourcesById.get("aws-for-engineers"));
      return { sources, newsletter: newsletterValue };
    }
    const newsletter = validateNewsletterSelection(newsletterValue);
    if (newsletter.language !== "en") throw fail("NEWSLETTER_CONFIGURATION_INVALID");
    sources.push({
      id: "simple-aws",
      publicationId: newsletter.publicationId,
      language: newsletter.language
    });
    if (hasCloudyThings) sources.push(sourcesById.get("cloudy-things"));
    if (hasDondeAprendoAws) sources.push(sourcesById.get("donde-aprendo-aws"));
    if (hasAwsForEngineers) sources.push(sourcesById.get("aws-for-engineers"));
    return { sources, newsletter };
  };

  if (input.schemaVersion === 3 || input.schemaVersion === 4) {
    const expectedKeys = input.schemaVersion === 3
      ? ["schemaVersion", "definitionVersion", "sources", "curated"]
      : ["schemaVersion", "definitionVersion", "sources", "curated", "newsletter"];
    if (!exactKeys(input, expectedKeys) ||
        !isObject(input.curated) || !exactKeys(input.curated, ["talks", "books"])) {
      throw fail("INPUT_SCHEMA_INVALID");
    }
    const { sources, newsletter } = configuredSources(input.newsletter);
    return {
      schemaVersion: input.schemaVersion,
      sources,
      curated: input.curated,
      ...(input.schemaVersion === 4 ? { newsletter } : {})
    };
  }

  if (input.schemaVersion === 5) {
    if (!exactKeys(input, ["schemaVersion", "definitionVersion", "sources", "curated", "newsletter", "analytics"]) ||
        !isObject(input.curated) || !exactKeys(input.curated, ["talks", "books"])) {
      throw fail("INPUT_SCHEMA_INVALID");
    }
    const { sources, newsletter } = configuredSources(input.newsletter);
    return {
      schemaVersion: 5,
      sources,
      curated: input.curated,
      newsletter,
      analytics: validateAnalyticsSelection(input.analytics)
    };
  }

  if (input.schemaVersion === 6) {
    if (!exactKeys(input, ["schemaVersion", "definitionVersion", "sources", "curated", "newsletter", "analytics", "searchConsole"]) ||
        !isObject(input.curated) || !exactKeys(input.curated, ["talks", "books"])) {
      throw fail("INPUT_SCHEMA_INVALID");
    }
    const { sources, newsletter } = configuredSources(input.newsletter);
    return {
      schemaVersion: 6,
      sources,
      curated: input.curated,
      newsletter,
      analytics: validateAnalyticsSelection(input.analytics),
      searchConsole: validateSearchConsoleSelection(input.searchConsole)
    };
  }

  if (input.schemaVersion === 7 || input.schemaVersion === 8 || input.schemaVersion === 9) {
    const outboundClicksEnabled = input.schemaVersion === 8 ||
      input.schemaVersion === 9 && isObject(input.directoryAnalytics) && Object.hasOwn(input.directoryAnalytics, "outboundClicks");
    const recordedSinceEnabled = input.schemaVersion === 9;
    const hasNewsletter = Object.hasOwn(input, "newsletter");
    const hasAnalytics = Object.hasOwn(input, "analytics");
    const hasSearchConsole = Object.hasOwn(input, "searchConsole");
    const expectedKeys = ["schemaVersion", "definitionVersion", "sources", "curated", "directoryAnalytics"];
    if (hasNewsletter) expectedKeys.push("newsletter");
    if (hasAnalytics) expectedKeys.push("analytics");
    if (hasSearchConsole) expectedKeys.push("searchConsole");
    if (!exactKeys(input, expectedKeys) ||
        !isObject(input.curated) || !exactKeys(input.curated, ["talks", "books"]) ||
        !hasNewsletter && (hasAnalytics || hasSearchConsole) ||
        hasSearchConsole && !hasAnalytics) {
      throw fail("INPUT_SCHEMA_INVALID");
    }
    const { sources, newsletter } = configuredSources(input.newsletter);
    return {
      schemaVersion: input.schemaVersion,
      sources,
      curated: input.curated,
      ...(hasNewsletter ? { newsletter } : {}),
      ...(hasAnalytics ? { analytics: validateAnalyticsSelection(input.analytics) } : {}),
      ...(hasSearchConsole ? { searchConsole: validateSearchConsoleSelection(input.searchConsole) } : {}),
      directoryAnalytics: validateDirectoryAnalyticsSelection(input.directoryAnalytics, outboundClicksEnabled, recordedSinceEnabled),
      ...(outboundClicksEnabled ? { directoryOutboundClicks: true } : {})
    };
  }

  if (input.schemaVersion === 10) {
    const hasNewsletter = Object.hasOwn(input, "newsletter");
    const hasAnalytics = Object.hasOwn(input, "analytics");
    const hasSearchConsole = Object.hasOwn(input, "searchConsole");
    const hasDirectoryAnalytics = Object.hasOwn(input, "directoryAnalytics");
    const outboundClicksEnabled = hasDirectoryAnalytics && isObject(input.directoryAnalytics) &&
      Object.hasOwn(input.directoryAnalytics, "outboundClicks");
    const recordedSinceEnabled = hasDirectoryAnalytics && isObject(input.directoryAnalytics) &&
      Object.hasOwn(input.directoryAnalytics, "recordedSince");
    const expectedKeys = ["schemaVersion", "definitionVersion", "sources", "curated", "newsletter",
      "newsletterEngagements"];
    if (hasAnalytics) expectedKeys.push("analytics");
    if (hasSearchConsole) expectedKeys.push("searchConsole");
    if (hasDirectoryAnalytics) expectedKeys.push("directoryAnalytics");
    if (input.newsletterEngagements !== true ||
        !exactKeys(input, expectedKeys) ||
        !isObject(input.curated) || !exactKeys(input.curated, ["talks", "books"]) ||
        !hasNewsletter || hasSearchConsole && !hasAnalytics) {
      throw fail("INPUT_SCHEMA_INVALID");
    }
    const newsletterSelection = validateNewsletterSelection(input.newsletter);
    if (newsletterSelection.language !== "en") throw fail("NEWSLETTER_CONFIGURATION_INVALID");
    const { sources } = configuredSources(input.newsletter);
    return {
      schemaVersion: 10,
      sources,
      curated: input.curated,
      newsletter: newsletterSelection,
      newsletterEngagements: true,
      ...(hasAnalytics ? { analytics: validateAnalyticsSelection(input.analytics) } : {}),
      ...(hasSearchConsole ? { searchConsole: validateSearchConsoleSelection(input.searchConsole) } : {}),
      ...(hasDirectoryAnalytics ? {
        directoryAnalytics: validateDirectoryAnalyticsSelection(input.directoryAnalytics,
          outboundClicksEnabled, recordedSinceEnabled),
        ...(outboundClicksEnabled ? { directoryOutboundClicks: true } : {})
      } : {})
    };
  }

  if (input.schemaVersion === 11 || input.schemaVersion === 12 || input.schemaVersion === 13 ||
      input.schemaVersion === 14 || input.schemaVersion === 15) {
    const hasNewsletter = Object.hasOwn(input, "newsletter");
    const hasAnalytics = Object.hasOwn(input, "analytics");
    const hasSearchConsole = Object.hasOwn(input, "searchConsole");
    const hasDirectoryAnalytics = Object.hasOwn(input, "directoryAnalytics");
    const hasNewsletterEngagements = Object.hasOwn(input, "newsletterEngagements");
    const outboundClicksEnabled = hasDirectoryAnalytics && isObject(input.directoryAnalytics) &&
      Object.hasOwn(input.directoryAnalytics, "outboundClicks");
    const recordedSinceEnabled = hasDirectoryAnalytics && isObject(input.directoryAnalytics) &&
      Object.hasOwn(input.directoryAnalytics, "recordedSince");
    const expectedKeys = ["schemaVersion", "definitionVersion", "sources", "curated"];
    if (input.schemaVersion === 11) expectedKeys.push("builderArticleViews");
    if (input.schemaVersion === 12 || input.schemaVersion === 13 || input.schemaVersion === 14 || input.schemaVersion === 15) {
      expectedKeys.push("articleInventory");
    }
    if (input.schemaVersion === 13 || input.schemaVersion === 14 || input.schemaVersion === 15) expectedKeys.push("builderArticleDates");
    const hasPersonalAnalytics = Object.hasOwn(input, "personalAnalytics");
    if ((input.schemaVersion === 13 || input.schemaVersion === 14 || input.schemaVersion === 15) && hasPersonalAnalytics) {
      expectedKeys.push("personalAnalytics");
    }
    if (input.schemaVersion !== 13 && input.schemaVersion !== 14 && input.schemaVersion !== 15 && hasPersonalAnalytics) {
      throw fail("INPUT_SCHEMA_INVALID");
    }
    const hasAudienceReach = Object.hasOwn(input, "audienceReach");
    if (input.schemaVersion === 14 || input.schemaVersion === 15) expectedKeys.push("audienceReach");
    if (input.schemaVersion !== 14 && input.schemaVersion !== 15 && hasAudienceReach) throw fail("INPUT_SCHEMA_INVALID");
    const hasAudienceHistory = Object.hasOwn(input, "audienceHistory");
    if (input.schemaVersion === 15) expectedKeys.push("audienceHistory");
    if (input.schemaVersion !== 15 && hasAudienceHistory) throw fail("INPUT_SCHEMA_INVALID");
    const hasBuilderArticleViews = Object.hasOwn(input, "builderArticleViews");
    if ((input.schemaVersion === 12 || input.schemaVersion === 13) && hasBuilderArticleViews) {
      expectedKeys.push("builderArticleViews");
    }
    if (input.schemaVersion >= 14 && hasBuilderArticleViews) throw fail("INPUT_SCHEMA_INVALID");
    if (hasNewsletter) expectedKeys.push("newsletter");
    if (hasAnalytics) expectedKeys.push("analytics");
    if (hasSearchConsole) expectedKeys.push("searchConsole");
    if (hasDirectoryAnalytics) expectedKeys.push("directoryAnalytics");
    if (hasNewsletterEngagements) expectedKeys.push("newsletterEngagements");
    const hasNewsletterEngagementRecordedSince = Object.hasOwn(input, "newsletterEngagementRecordedSince");
    if (hasNewsletterEngagementRecordedSince) expectedKeys.push("newsletterEngagementRecordedSince");
    const hasCourses = input.schemaVersion === 15 && isObject(input.curated) && Object.hasOwn(input.curated, "courses");
    const hasVideos = input.schemaVersion === 15 && isObject(input.curated) && Object.hasOwn(input.curated, "videos");
    if (!exactKeys(input, expectedKeys) ||
        !isObject(input.curated) || !exactKeys(input.curated, ["talks", "books", ...(hasCourses ? ["courses"] : []), ...(hasVideos ? ["videos"] : [])]) ||
        hasVideos && !validVideoPublications(input.curated.videos) ||
        hasCourses && (!Array.isArray(input.curated.courses) || input.curated.courses.some((course) =>
          !exactKeys(course, ["id", "status", "language"]) || typeof course.id !== "string" || course.id.trim() === "" ||
          course.status !== "historical" || !SUPPORTED_LANGUAGES.has(course.language))) ||
        hasAnalytics && !hasNewsletter ||
        hasSearchConsole && (!hasNewsletter || !hasAnalytics) ||
        hasNewsletterEngagements && input.newsletterEngagements !== true ||
        (input.schemaVersion === 14 || input.schemaVersion === 15) && !hasAudienceReach) {
      throw fail("INPUT_SCHEMA_INVALID");
    }
    if (hasNewsletterEngagements && !hasNewsletter) throw fail("INPUT_SCHEMA_INVALID");
    if (hasNewsletterEngagementRecordedSince &&
        !isRealIsoDate(input.newsletterEngagementRecordedSince)) {
      throw fail("INPUT_SCHEMA_INVALID");
    }

    const newsletter = hasNewsletter ? validateNewsletterSelection(input.newsletter) : undefined;
    if (hasNewsletterEngagements && newsletter.language !== "en") {
      throw fail("NEWSLETTER_CONFIGURATION_INVALID");
    }
    const { sources } = configuredSources(newsletter);
    return {
      schemaVersion: input.schemaVersion,
      sources,
      curated: input.curated,
      ...(hasBuilderArticleViews ? { builderArticleViews: input.builderArticleViews } : {}),
      ...(input.schemaVersion >= 12 ? { articleInventory: input.articleInventory } : {}),
      ...(input.schemaVersion === 13 || input.schemaVersion === 14 || input.schemaVersion === 15
        ? { builderArticleDates: input.builderArticleDates } : {}),
      ...(input.schemaVersion === 14 || input.schemaVersion === 15 ? { audienceReach: (() => {
        try {
          const knownTalkIds = new Set(input.curated.talks.map(({ id }) => id.split("/")[0]));
          return validateAudienceReachSelection(input.audienceReach, { knownTalkIds });
        }
        catch { throw fail("INPUT_SCHEMA_INVALID"); }
      })() } : {}),
      ...((input.schemaVersion === 13 || input.schemaVersion === 14 || input.schemaVersion === 15) && hasPersonalAnalytics
        ? { personalAnalytics: validatePersonalAnalyticsSelection(input.personalAnalytics) } : {}),
      ...(input.schemaVersion === 15 ? { audienceHistory: (() => {
        try { return validateAudienceHistorySelection(input.audienceHistory); }
        catch { throw fail("AUDIENCE_HISTORY_CONFIGURATION_INVALID"); }
      })() } : {}),
      ...(hasNewsletter ? { newsletter } : {}),
      ...(hasNewsletterEngagements ? { newsletterEngagements: true } : {}),
      ...(hasNewsletterEngagementRecordedSince
        ? { newsletterEngagementRecordedSince: input.newsletterEngagementRecordedSince } : {}),
      ...(hasAnalytics ? { analytics: validateAnalyticsSelection(input.analytics) } : {}),
      ...(hasSearchConsole ? {
        searchConsole: validateSearchConsoleSelection(input.searchConsole, {
          allowHistoryMonths: input.schemaVersion === 13 || input.schemaVersion === 14 || input.schemaVersion === 15
        })
      } : {}),
      ...(hasDirectoryAnalytics ? {
        directoryAnalytics: validateDirectoryAnalyticsSelection(input.directoryAnalytics,
          outboundClicksEnabled, recordedSinceEnabled),
        ...(outboundClicksEnabled ? { directoryOutboundClicks: true } : {})
      } : {})
    };
  }

  // Always use a stable source order for public output and semantic scope.
  return {
    schemaVersion: 2,
    sources: [
      sourcesById.get("caylent"),
      sourcesById.get("builder-center"),
      ...(hasCloudyThings ? [sourcesById.get("cloudy-things")] : []),
      ...(hasDondeAprendoAws ? [sourcesById.get("donde-aprendo-aws")] : []),
      ...(hasAwsForEngineers ? [sourcesById.get("aws-for-engineers")] : [])
    ]
  };
}

function curatedScopeFingerprint(family, facts, datedTalks = false) {
  const selectors = facts.map((fact) => family === "talks"
    ? {
      id: fact.id,
      kind: fact.kind,
      status: fact.status,
      language: fact.language,
      ...(datedTalks ? { delivery: fact.delivery } : {})
    }
    : { id: fact.id, status: fact.status, language: fact.language })
    .sort((left, right) => left.id.localeCompare(right.id));
  const scope = {
    definitionVersion: 1,
    family,
    policy: family === "talks"
      ? datedTalks ? "delivered-speaking-inventory-v2" : "delivered-speaking-inventory-v1"
      : "published-books-inventory-v1",
    supportedLanguages: ["en", "es"],
    sources: [CURATED_SOURCE],
    facts: selectors
  };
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

function isCompatibleBuilderArticleViewsGroup(group, source) {
  if (group?.definitionVersion === 1) {
    return group.scopeId === builderArticleViewsV1ScopeFingerprint(source);
  }
  if (group?.definitionVersion === 2) {
    return group.scopeId === manualBuilderArticleViewsScopeFingerprint(source);
  }
  return false;
}

function validateManualBuilderArticleViews(value, now) {
  if (!exactKeys(value, ["observedAt", "views"]) ||
      typeof value.observedAt !== "string" ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value.observedAt)) {
    throw fail("BUILDER_VIEWS_INVALID");
  }
  const observedAt = Date.parse(value.observedAt);
  if (!Number.isFinite(observedAt) || new Date(observedAt).toISOString() !== value.observedAt ||
      observedAt < Date.parse(`${BUILDER_VIEWS_START_DATE}T00:00:00.000Z`) || observedAt > now ||
      !exactKeys(value.views, ["en", "es"])) {
    throw fail("BUILDER_VIEWS_INVALID");
  }
  const { en, es } = value.views;
  const all = en + es;
  if (!Number.isSafeInteger(en) || en < 0 || !Number.isSafeInteger(es) || es < 0 ||
      !Number.isSafeInteger(all)) {
    throw fail("BUILDER_VIEWS_INVALID");
  }
  return { observedAt: value.observedAt, views: { all, en, es } };
}

function makeBuilderArticleViewsGroup(source, observation) {
  return {
    definitionVersion: 2,
    basis: "recorded-total",
    provenance: "manual",
    observedAt: observation.observedAt,
    scopeId: manualBuilderArticleViewsScopeFingerprint(source),
    source: { id: "builder-center", label: SOURCE_LABELS["builder-center"] },
    startDate: BUILDER_VIEWS_START_DATE,
    views: observation.views
  };
}

function validateCuratedFacts(family, value, deliveryCutoff, includeMode, includeTitle) {
  if (!Array.isArray(value)) throw fail(`CURATED_${family.toUpperCase()}_INVALID`);
  const datedTalks = deliveryCutoff !== null;
  const facts = [];
  const ids = new Set();
  for (const fact of value) {
    const hasTitle = includeTitle && family === "talks" && isObject(fact) && Object.hasOwn(fact, "title");
    const expectedKeys = family === "talks"
      ? ["id", "kind", "status", "language", ...(datedTalks ? ["delivery"] : []), ...(hasTitle ? ["title"] : [])]
      : ["id", "status", "language"];
    if (!exactKeys(fact, expectedKeys)) throw fail(`CURATED_${family.toUpperCase()}_INVALID`);
    if (hasTitle && (typeof fact.title !== "string" || !fact.title.trim() || fact.title.length > 512 ||
        /[\u0000-\u001f\u007f]/u.test(fact.title))) throw fail("CURATED_TALKS_INVALID");
    const id = requireString(fact.id, `CURATED_${family.toUpperCase()}_INVALID`);
    if (ids.has(id) || datedTalks && id !== fact.id) throw fail(`CURATED_${family.toUpperCase()}_INVALID`);
    ids.add(id);

    const status = requireString(fact.status, `CURATED_${family.toUpperCase()}_INVALID`);
    const kind = family === "talks"
      ? requireString(fact.kind, `CURATED_${family.toUpperCase()}_INVALID`)
      : undefined;
    if (family === "talks" && (!TALK_KINDS.has(kind) || !TALK_STATUSES.has(status))) {
      throw fail("CURATED_TALKS_INVALID");
    }
    if (family === "books" && !BOOK_STATUSES.has(status)) throw fail("CURATED_BOOKS_INVALID");
    const language = fact.language === null
      ? null
      : requireString(fact.language, `CURATED_${family.toUpperCase()}_INVALID`);
    let delivery = null;
    if (datedTalks) {
      const hasMode = isObject(fact.delivery) && Object.hasOwn(fact.delivery, "mode");
      if (fact.delivery !== null && (!exactKeys(fact.delivery, ["earliest", "latest", ...(hasMode && includeMode ? ["mode"] : [])]) ||
          hasMode && !["in-person", "online"].includes(fact.delivery.mode) ||
          !isRealIsoDate(fact.delivery.earliest) || !isRealIsoDate(fact.delivery.latest) ||
          fact.delivery.earliest > fact.delivery.latest ||
          status === "delivered" && fact.delivery.earliest > deliveryCutoff)) {
        throw fail("CURATED_TALKS_INVALID");
      }
      delivery = fact.delivery === null ? null : {
        earliest: fact.delivery.earliest,
        latest: fact.delivery.latest
      };
    }
    facts.push(family === "talks"
      ? { id, kind, status, language, ...(datedTalks ? { delivery } : {}) }
      : { id, status, language });
  }
  return facts;
}

function deriveCuratedGroup(family, value, collectedAt, { datedTalks = false, includeMode = false, includeTitle = false } = {}) {
  const deliveryCutoff = datedTalks ? localDateAt(EDITORIAL_TIME_ZONE, collectedAt) : null;
  const facts = validateCuratedFacts(family, value, deliveryCutoff, includeMode, includeTitle);
  const counts = { all: 0, en: 0, es: 0 };
  const occurrences = [];
  for (const fact of facts) {
    const eligible = family === "talks"
      ? fact.status === "delivered" && SPEAKING_KINDS.has(fact.kind)
      : fact.status === "published";
    if (!eligible || !SUPPORTED_LANGUAGES.has(fact.language)) continue;
    counts[fact.language] += 1;
    counts.all += 1;
    if (datedTalks) occurrences.push({ language: fact.language, delivery: fact.delivery });
  }
  const group = makeGroup({
    sources: [CURATED_SOURCE],
    counts,
    collectedAt,
    scopeId: curatedScopeFingerprint(family, facts, datedTalks)
  });
  return datedTalks
    ? { ...group, definitionVersion: 2, occurrences }
    : group;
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

function makeNewsletterGroup(selection, subscribers, collectedAt) {
  return {
    definitionVersion: 1,
    basis: "current",
    collectedAt,
    scopeId: newsletterScopeFingerprint(selection),
    publication: { ...NEWSLETTER_PUBLICATION, language: selection.language },
    subscribers
  };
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

function makeNewsletterEmailsSentGroup(selection, sent, collectedAt) {
  return {
    definitionVersion: 1,
    basis: "cumulative",
    collectedAt,
    scopeId: newsletterEmailsSentScopeFingerprint(selection),
    publication: { ...NEWSLETTER_PUBLICATION, language: "en" },
    sent
  };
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

async function collectNewsletter(selection, env) {
  const apiKey = await readBeehiivApiKey(env);
  const url = `${BEEHIIV_API_ENDPOINT}${encodeURIComponent(selection.publicationId)}?expand=stats`;
  const envelope = await fetchJson(url, selection.id, 1, {
    headers: { accept: "application/json", authorization: `Bearer ${apiKey}` },
    redirect: "error"
  });
  if (!isObject(envelope) || !isObject(envelope.data) || envelope.data.id !== selection.publicationId ||
      !isObject(envelope.data.stats)) {
    throw fail("NEWSLETTER_RESPONSE_INVALID");
  }
  const observedAt = new Date().toISOString();
  const subscribers = envelope.data.stats.active_subscriptions;
  const validSubscribers = Number.isSafeInteger(subscribers) && subscribers >= 0;
  const result = {
    newsletter: validSubscribers
      ? makeNewsletterGroup(selection, subscribers, observedAt)
      : null,
    newsletterFailure: validSubscribers ? null : "NEWSLETTER_RESPONSE_INVALID"
  };

  if (selection.language === "en") {
    const sent = envelope.data.stats.total_sent;
    const validSent = Number.isSafeInteger(sent) && sent >= 0;
    result.newsletterEmailsSent = validSent
      ? makeNewsletterEmailsSentGroup(selection, sent, observedAt)
      : null;
    result.newsletterEmailsSentFailure = validSent ? null : "NEWSLETTER_RESPONSE_INVALID";
  }
  return result;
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
        return await requestNewsletterEngagementChunk(selection, apiKey, chunk);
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

async function collectNewsletterEngagements(value, env, recordedSince) {
  const historyEnabled = recordedSince !== undefined;
  const definitionVersion = historyEnabled ? 2 : 1;
  let selection;
  let apiKey;
  let setupError;
  try {
    selection = validateNewsletterSelection(value);
    apiKey = await readBeehiivApiKey(env);
  } catch (error) {
    if (!(error instanceof CollectorError)) throw error;
    setupError = error;
  }

  // Keep one UTC anchor for all finite and historical activity ranges. The
  // credential read is deliberately complete before this instant is sampled.
  const activityCollectedAt = new Date().toISOString();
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
      const rows = await requestNewsletterEngagementChunk(selection, apiKey, chunk);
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
    failedChunks,
    rowsByDate,
    collectedAt: activityCollectedAt
  } : undefined;
  return { opens, verifiedClicks, historyState, activityNow };
}

function contentApiUrl(source, offset) {
  const params = new URLSearchParams();
  params.set("apiKey", source.apiKey);
  params.set("query.data.authors.author.id", source.authorId);
  params.set("limit", String(PAGE_SIZE));
  params.set("offset", String(offset));
  params.set("includeRefs", "true");
  params.set("noTargeting", "true");
  params.set("sort.data.publishedDate", "-1");
  params.set("fields", [
    "id",
    "published",
    "startDate",
    "endDate",
    "data.title",
    "data.publishedDate",
    "data.url",
    "data.authors"
  ].join(","));
  return `${CONTENT_API_ENDPOINT}?${params.toString()}`;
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
      if (options.maxDecodedBytes === undefined) return await response.json();
      const tooLargeCode = options.tooLargeCode ?? "SOURCE_BODY_TOO_LARGE";
      const readFailedCode = options.readFailedCode ?? "SOURCE_BODY_READ_FAILED";
      let raw;
      if (response.body && typeof response.body.getReader === "function") {
        raw = await readBoundedBody(response, {
          maxBytes: options.maxDecodedBytes, tooLargeCode, readFailedCode
        });
      } else if (typeof response.text === "function") {
        raw = await response.text();
        if (Buffer.byteLength(raw, "utf8") > options.maxDecodedBytes) throw fail(tooLargeCode);
      } else {
        throw fail(readFailedCode);
      }
      try { return JSON.parse(raw); } catch { throw fail("SOURCE_JSON_INVALID"); }
    } catch (error) {
      if (error instanceof CollectorError) throw error;
      throw fail("SOURCE_JSON_INVALID");
    }
  }

  throw fail("SOURCE_NETWORK_FAILED");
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

async function requestGoogleReport(analytics, accessToken, range, collectedAt) {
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
    redirect: "error"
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

async function requestDirectoryGoogleReport(analytics, accessToken, range, collectedAt) {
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
    redirect: "error"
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

async function requestDirectoryArticleGoogleReport(analytics, accessToken, range, collectedAt, paths) {
  const publication = analytics.id === AWS_FOR_ENGINEERS_ANALYTICS_PUBLICATION.id
    ? AWS_FOR_ENGINEERS_ANALYTICS_PUBLICATION : DIRECTORY_ANALYTICS_PUBLICATION;
  const url = `${GOOGLE_ANALYTICS_ENDPOINT}${analytics.propertyId}:runReport`;
  const body = {
    dateRanges: [{ startDate: range.startDate, endDate: range.endDate }],
    metrics: [{ name: "screenPageViews" }],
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
              fieldName: "pagePath",
              inListFilter: { values: paths.slice().sort(), caseSensitive: true }
            }
          }
        ]
      }
    }
  };
  const response = await fetchJson(url, publication.id, `articles-${range.period}`, {
    method: "POST",
    headers: {
      accept: "application/json",
      "content-type": "application/json",
      authorization: `Bearer ${accessToken}`
    },
    body: JSON.stringify(body),
    redirect: "error"
  });
  const result = validateGoogleReport(response, analytics, "screenPageViews");
  return {
    basis: range.period === "total" ? "recorded-total" : "period",
    collectedAt,
    scopeId: directoryArticleViewsScopeFingerprint(analytics, range.period, paths),
    publication: { ...publication, language: analytics.language },
    timeZone: analytics.timeZone,
    startDate: range.startDate,
    endDate: range.endDate,
    views: result.value,
    qualifications: result.qualifications
  };
}

async function requestDirectoryOutboundClickReport(analytics, accessToken, range, collectedAt) {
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
    redirect: "error"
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

function audienceHistoryMonths(selection, now, requestedMonth) {
  const localDate = localDateAt(selection.timeZone, now);
  const closedEnd = addCalendarDays(localDate, -3);
  const current = closedEnd.slice(0, 7);
  const months = requestedMonth ? [requestedMonth] : [current];
  if (!requestedMonth && closedEnd.slice(8) <= "03") months.push(addCalendarMonths(`${current}-01`, -1));
  return [...new Set(months)].map((month) => {
    const range = audienceHistoryRange(selection, month, now);
    return range ? { month, range } : null;
  }).filter(Boolean);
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

function validDondeInventory(value) {
  return isObject(value) && exactKeys(value, ["verifiedCount", "observedAt"]) && Number.isSafeInteger(value.verifiedCount) &&
    value.verifiedCount >= 0 && isCanonicalCollectedAt(value.observedAt);
}

async function collectDondeInventory(env, now, previous) {
  const month = addCalendarDays(utcDateAt(now), -1).slice(0, 7);
  try {
    const { response, observedAt } = await requestDondeSignupReport(env, month, now);
    const next = { verifiedCount: response.inventory?.verifiedCount, observedAt: response.inventory?.observedAt };
    if (!validDondeInventory(next) || next.observedAt > observedAt) throw fail("DONDE_SIGNUP_INVENTORY_INVALID");
    return previous?.observedAt > next.observedAt ? previous : next;
  } catch (error) {
    if (!(error instanceof CollectorError)) throw error;
    log("warn", { event: "content_stats_donde_inventory_pending", code: error.code });
    return previous;
  }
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

async function collectArticleViews(analytics, accessToken, collectedAt, now) {
  const ranges = supportedGoogleViewRanges(analytics, now);
  return collectGooglePeriods(ranges, (range) => requestGoogleReport(analytics, accessToken, range, collectedAt));
}

async function collectDirectoryViews(analytics, accessToken, collectedAt, now) {
  const ranges = supportedDirectoryViewRanges(analytics, now);
  return collectGooglePeriods(ranges, (range) => requestDirectoryGoogleReport(analytics, accessToken, range, collectedAt));
}

async function collectDirectoryArticleViews(analytics, accessToken, collectedAt, now, paths) {
  const ranges = supportedDirectoryViewRanges(analytics, now);
  if (paths.length === 0) return { group: null, failedPeriods: [], eligiblePeriods: [] };
  return collectGooglePeriods(ranges,
    (range) => requestDirectoryArticleGoogleReport(analytics, accessToken, range, collectedAt, paths));
}

async function collectDirectoryOutboundClicks(analytics, accessToken, collectedAt, now) {
  const ranges = supportedDirectoryViewRanges(analytics, now);
  return collectGooglePeriods(ranges, (range) => requestDirectoryOutboundClickReport(analytics, accessToken, range, collectedAt));
}

function personalHistoryMonthRange(month, timeZone, now, { recordedSince, activationDate, historical } = {}) {
  return personalHistoryRangeForMonth({ timeZone, recordedSince, activationDate, historical }, month, now);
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

function isValidPersonalHistory(value, month) {
  return validatePersonalHistoryDocument(value, month);
}

function personalHistoryKey(month) {
  return `${PERSONAL_HISTORY_PREFIX}${month}.json`;
}

async function readPersonalHistory(env, month) {
  let response;
  try {
    response = await s3.send(new GetObjectCommand({ Bucket: env.stateBucket, Key: personalHistoryKey(month) }));
  } catch (error) {
    if (isNoSuchKey(error)) return { missing: true, etag: null, value: null };
    throw fail("HISTORY_READ_FAILED");
  }
  if (!response || typeof response.ETag !== "string" || response.ETag.trim() === "") throw fail("HISTORY_READ_FAILED");
  const raw = await boundedStorageBodyToString(response.Body, {
    maxBytes: PERSONAL_HISTORY_MAX_BYTES,
    tooLargeCode: "HISTORY_TOO_LARGE",
    readFailedCode: "HISTORY_READ_FAILED"
  });
  let value;
  try { value = JSON.parse(raw); } catch { return { missing: false, etag: response.ETag, value: null }; }
  return { missing: false, etag: response.ETag, value };
}

async function putPersonalHistory(env, month, value, prior) {
  const intendedBody = JSON.stringify(value);
  if (Buffer.byteLength(intendedBody, "utf8") > PERSONAL_HISTORY_MAX_BYTES) throw fail("HISTORY_TOO_LARGE");
  const condition = prior.missing ? { IfNoneMatch: "*" } : { IfMatch: prior.etag };
  const command = new PutObjectCommand({
    Bucket: env.stateBucket,
    Key: personalHistoryKey(month),
    Body: intendedBody,
    ContentType: "application/json",
    ...condition
  });
  try {
    await s3.send(command);
    return { status: "stored" };
  } catch (error) {
    if (isStateConflict(error)) return { status: "conflict" };
    try {
      const response = await s3.send(new GetObjectCommand({ Bucket: env.stateBucket, Key: personalHistoryKey(month) }));
      const storedBody = await boundedStorageBodyToString(response?.Body, {
        maxBytes: PERSONAL_HISTORY_MAX_BYTES,
        tooLargeCode: "HISTORY_TOO_LARGE",
        readFailedCode: "HISTORY_READ_FAILED"
      });
      if (storedBody === intendedBody) return { status: "stored" };
    } catch {
      // The historical write remains unconfirmed until a complete matching readback is available.
    }
    throw fail("HISTORY_WRITE_FAILED");
  }
}

function youtubeHistoryKey(month) {
  return `${YOUTUBE_HISTORY_PREFIX}${month}.json`;
}

function isValidYoutubeHistoryObservation(row, month) {
  return isObject(row) && exactKeys(row, ["videoId", "scope", "language", "views", "observedAt", "source", "basis"]) &&
    YOUTUBE_VIDEO_ID_PATTERN.test(row.videoId) && ["attributable", "full-event"].includes(row.scope) &&
    ["en", "es", "unassigned"].includes(row.language) && Number.isSafeInteger(row.views) && row.views >= 0 &&
    isCanonicalCollectedAt(row.observedAt) && row.observedAt.slice(0, 7) === month &&
    row.source === "youtube" && row.basis === "cumulative";
}

async function readYoutubeHistory(env, month) {
  let response;
  try {
    response = await s3.send(new GetObjectCommand({ Bucket: env.stateBucket, Key: youtubeHistoryKey(month) }));
  } catch (error) {
    if (isNoSuchKey(error)) return { missing: true, etag: null, value: null };
    throw fail("HISTORY_READ_FAILED");
  }
  if (!response || typeof response.ETag !== "string" || response.ETag.trim() === "") throw fail("HISTORY_READ_FAILED");
  const raw = await boundedStorageBodyToString(response.Body, {
    maxBytes: YOUTUBE_HISTORY_MAX_BYTES, tooLargeCode: "HISTORY_TOO_LARGE", readFailedCode: "HISTORY_READ_FAILED"
  });
  let value;
  try { value = JSON.parse(raw); } catch { throw fail("HISTORY_JSON_INVALID"); }
  const observationKeys = Array.isArray(value?.observations)
    ? value.observations.map((row) => `${row?.videoId ?? ""}\u0000${row?.observedAt ?? ""}`) : [];
  if (!isObject(value) || value.schemaVersion !== 1 || value.source !== "youtube" || value.month !== month ||
      !Array.isArray(value.observations) || value.observations.some((row) => !isValidYoutubeHistoryObservation(row, month)) ||
      new Set(observationKeys).size !== observationKeys.length) {
    throw fail("HISTORY_SCHEMA_INVALID");
  }
  return { missing: false, etag: response.ETag, value };
}

async function putYoutubeHistory(env, month, observations, prior) {
  const merged = [...(prior.value?.observations ?? []), ...observations];
  const byKey = new Map();
  for (const row of merged) byKey.set(`${row.videoId}\u0000${row.observedAt}`, row);
  const value = {
    schemaVersion: 1,
    source: "youtube",
    month,
    observations: [...byKey.values()].sort((left, right) =>
      left.observedAt.localeCompare(right.observedAt) || left.videoId.localeCompare(right.videoId))
  };
  const intendedBody = JSON.stringify(value);
  if (Buffer.byteLength(intendedBody, "utf8") > YOUTUBE_HISTORY_MAX_BYTES) throw fail("HISTORY_TOO_LARGE");
  const condition = prior.missing ? { IfNoneMatch: "*" } : { IfMatch: prior.etag };
  try {
    await s3.send(new PutObjectCommand({
      Bucket: env.stateBucket, Key: youtubeHistoryKey(month), Body: intendedBody,
      ContentType: "application/json", ...condition
    }));
    return { status: "stored", value };
  } catch (error) {
    if (isStateConflict(error)) return { status: "conflict", value: prior.value };
    try {
      const response = await s3.send(new GetObjectCommand({ Bucket: env.stateBucket, Key: youtubeHistoryKey(month) }));
      const body = await boundedStorageBodyToString(response?.Body, {
        maxBytes: YOUTUBE_HISTORY_MAX_BYTES, tooLargeCode: "HISTORY_TOO_LARGE", readFailedCode: "HISTORY_READ_FAILED"
      });
      if (body === intendedBody) return { status: "stored", value };
    } catch {
      // An uncertain historical write is not confirmed without exact readback.
    }
    throw fail("HISTORY_WRITE_FAILED");
  }
}

function personalHistoryMonthsToCollect(selection, now, requestedMonth) {
  const localToday = localDateAt(selection.timeZone, now);
  const closedEnd = addCalendarDays(localToday, -3);
  const currentMonth = closedEnd.slice(0, 7);
  const months = requestedMonth ? [requestedMonth] : [currentMonth];
  if (!requestedMonth && currentMonth !== "0000-00" && closedEnd.slice(8) <= "03") {
    const previous = addCalendarMonths(`${currentMonth}-01`, -1).slice(0, 7);
    months.push(previous);
  }
  if (!requestedMonth && selection.historical) {
    for (let month = selection.historical.startDate.slice(0, 7); month <= selection.historical.endDate.slice(0, 7);
      month = addCalendarMonths(`${month}-01`, 1).slice(0, 7)) {
      months.push(month);
    }
  }
  if (!requestedMonth && selection.activationDate && selection.activationDate <= closedEnd) {
    months.push(selection.activationDate.slice(0, 7));
  }
  return [...new Set(months)].map((month) => {
    const range = personalHistoryMonthRange(month, selection.timeZone, now, {
      recordedSince: selection.recordedSince,
      activationDate: selection.activationDate,
      historical: selection.historical
    });
    return range ? { month, range } : null;
  }).filter(Boolean);
}

function personalHistoryLogOutcome(outcome) {
  const status = outcome.status === "deferred" || outcome.status === "conflict" ? "pending" : outcome.status;
  return {
    month: outcome.month,
    ...(outcome.startDate ? { startDate: outcome.startDate } : {}),
    ...(outcome.endDate ? { endDate: outcome.endDate } : {}),
    ...(outcome.scopeId ? { scopeId: outcome.scopeId } : {}),
    status,
    ...(outcome.code ? { code: outcome.code } : {}),
    ...(outcome.families ? { families: outcome.families } : {})
  };
}

function personalHistoryFamilyTelemetry(kinds, outcomes, reports, priorReports, persistenceStatus, fallbackCode) {
  const byKind = new Map(outcomes.map((outcome) => [outcome.kind, outcome]));
  return Object.fromEntries(kinds.map((kind) => {
    const outcome = byKind.get(kind);
    const report = outcome?.report;
    const finalReport = reports[kind];
    const priorReport = priorReports[kind];
    const code = outcome?.error?.code ?? fallbackCode;
    if (finalReport && report && finalReport === report && persistenceStatus === "stored") {
      return [kind, { status: "stored", observedAt: report.observedAt }];
    }
    if (finalReport && priorReport && finalReport === priorReport) {
      return [kind, { status: "retained", observedAt: priorReport.observedAt, ...(code ? { code } : {}) }];
    }
    return [kind, { status: "pending", ...(code ? { code } : {}) }];
  }));
}

async function collectPersonalHistorySlice(selection, env, month, range, context, force) {
  const slice = { month, startDate: range.startDate, endDate: range.endDate, scopeId: personalAnalyticsScopeFingerprint(selection) };
  const kinds = ["traffic", "inbound", "outbound", "sessions"];
  if (typeof context?.getRemainingTimeInMillis === "function" &&
      context.getRemainingTimeInMillis() < PERSONAL_HISTORY_RESERVE_MS) {
    return {
      ...slice, status: "deferred",
      families: personalHistoryFamilyTelemetry(kinds, [], {}, {}, "pending")
    };
  }
  const prior = await readPersonalHistory(env, month);
  const priorIsValid = prior.value && isValidPersonalHistory(prior.value, month);
  const priorScopeMatches = priorIsValid && prior.value.scopeId === slice.scopeId;
  const priorScopeMismatch = prior.value && prior.value.scopeId !== slice.scopeId;
  const priorReports = priorScopeMatches ? prior.value.reports : {};
  const completeHistoricalSlice = priorScopeMatches &&
    kinds.every((kind) => {
      const report = prior.value.reports[kind];
      return report && report.startDate === range.startDate && report.endDate === range.endDate;
    });
  if (range.partial === true && !force && completeHistoricalSlice) {
    return {
      ...slice, status: "retained",
      families: personalHistoryFamilyTelemetry(kinds, [], priorReports, priorReports, "retained")
    };
  }
  let accessToken;
  try {
    accessToken = await readGoogleAccessToken(env);
  } catch (error) {
    if (!(error instanceof CollectorError)) throw error;
    return {
      ...slice, status: "pending", code: error.code,
      families: personalHistoryFamilyTelemetry(kinds, [], priorReports, priorReports, "pending", error.code)
    };
  }
  const collectedAt = new Date().toISOString();
  const outcomes = await Promise.all(kinds.map(async (kind) => {
    try {
      return { kind, report: await requestPersonalHistoryReport(
        selection, accessToken, range, kind, collectedAt, range.partial === true, range.partialDays ?? []
      ) };
    } catch (error) {
      if (!(error instanceof CollectorError)) throw error;
      return { kind, error };
    }
  }));
  const reports = {};
  for (const { kind, report } of outcomes) {
    const priorReport = priorReports[kind];
    // An invocation with an older cutoff must not replace a newer, broader report.
    if (priorReport && (!report || priorReport.startDate < range.startDate || priorReport.endDate > range.endDate)) {
      reports[kind] = priorReport;
    } else if (report) {
      reports[kind] = report;
    }
  }
  const failed = outcomes.some(({ error }) => error);
  const hasNewReport = outcomes.some(({ kind, report }) => report && reports[kind] === report);
  if ((priorScopeMismatch && failed) || !hasNewReport) {
    const code = outcomes.find(({ error }) => error)?.error?.code;
    return {
      ...slice, status: failed ? "pending" : "retained",
      ...(code ? { code } : {}),
      families: personalHistoryFamilyTelemetry(kinds, outcomes, reports, priorReports, "pending")
    };
  }
  const history = {
    schemaVersion: 1,
    source: "personal-site",
    month,
    scopeId: slice.scopeId,
    timeZone: selection.timeZone,
    reports
  };
  if (!isValidPersonalHistory(history, month)) throw fail("HISTORY_SCHEMA_INVALID");
  const result = await putPersonalHistory(env, month, history, prior);
  return {
    ...slice, ...result,
    families: personalHistoryFamilyTelemetry(kinds, outcomes, reports, priorReports, result.status)
  };
}

async function collectPersonalHistory(selection, env, now, context, requestedMonth) {
  const slices = personalHistoryMonthsToCollect(selection, now, requestedMonth);
  const outcomes = [];
  for (const { month, range } of slices) {
    try {
      outcomes.push(await collectPersonalHistorySlice(selection, env, month, range, context, requestedMonth !== undefined));
    } catch (error) {
      if (!(error instanceof CollectorError) || requestedMonth) throw error;
      outcomes.push({ month, startDate: range.startDate, endDate: range.endDate,
        scopeId: personalAnalyticsScopeFingerprint(selection), status: "pending", code: error.code });
    }
  }
  return outcomes;
}

function currentYoutubeFacts(selectors, priorFacts) {
  const facts = [];
  for (const selector of selectors) {
    const prior = (priorFacts ?? []).find((fact) => youtubeObservationCompatible(fact, selector));
    if (prior) facts.push({ ...prior });
  }
  return facts;
}

async function collectYoutubeRecordings(configuration, env, state, collectedAt, action) {
  const selectors = configuration.audienceReach?.recordings ?? [];
  const priorFacts = Array.isArray(state?.recordings) ? state.recordings : [];
  const facts = currentYoutubeFacts(selectors, priorFacts);
  if (action === "publish" || selectors.length === 0 ||
      typeof env.YOUTUBE_API_KEY_SECRET_ARN !== "string" || env.YOUTUBE_API_KEY_SECRET_ARN.trim() === "") {
    return { recordings: facts, historyRows: [], providerAvailable: false };
  }
  const ids = selectors.filter(({ scope }) => scope !== "unverified").map(({ videoId }) => videoId);
  if (ids.length === 0) return { recordings: facts, historyRows: [], providerAvailable: false };

  let providerRows;
  try {
    const key = await readYoutubeApiKey(env);
    providerRows = await fetchYoutubeViews(ids, key);
  } catch (error) {
    if (!(error instanceof CollectorError)) throw error;
    return {
      recordings: facts.map((fact) => ({ ...fact, partial: true })),
      historyRows: [], providerAvailable: false, failureCode: error.code
    };
  }

  const byVideoId = new Map(providerRows.map((row) => [row.videoId, row.views]));
  const next = [];
  for (const selector of selectors) {
    const previous = facts.find((fact) => fact.videoId === selector.videoId);
    if (byVideoId.has(selector.videoId)) {
      next.push({
        videoId: selector.videoId,
        scope: selector.scope,
        language: selector.language,
        views: byVideoId.get(selector.videoId),
        observedAt: collectedAt,
        source: "youtube",
        basis: "cumulative"
      });
    } else if (previous) {
      next.push({ ...previous, partial: true });
    }
  }
  const historyRows = providerRows.map(({ videoId, views }) => {
    const selector = selectors.find((item) => item.videoId === videoId);
    return {
      videoId,
      scope: selector.scope,
      language: selector.language,
      views,
      observedAt: collectedAt,
      source: "youtube",
      basis: "cumulative"
    };
  });
  return { recordings: next, historyRows, providerAvailable: true };
}

async function persistYoutubeHistory(env, rows) {
  if (!rows.length) return { status: "not-needed" };
  const byMonth = new Map();
  for (const row of rows) {
    const month = row.observedAt.slice(0, 7);
    if (!/^\d{4}-(?:0[1-9]|1[0-2])$/.test(month)) continue;
    if (!byMonth.has(month)) byMonth.set(month, []);
    byMonth.get(month).push(row);
  }
  const outcomes = [];
  for (const [month, monthRows] of byMonth) {
    try {
      const prior = await readYoutubeHistory(env, month);
      outcomes.push({ month, ...(await putYoutubeHistory(env, month, monthRows, prior)) });
    } catch (error) {
      if (!(error instanceof CollectorError)) throw error;
      outcomes.push({ month, status: "pending", code: error.code });
      log("warn", { event: "content_stats_youtube_history_pending", month, code: error.code });
    }
  }
  return outcomes;
}

function audienceHistoryKey(source, month) {
  return `audience/v1/history/${source}/${month}.json`;
}

function isValidAudienceHistoryReport(report) {
  return isObject(report) && typeof report.scopeId === "string" && /^[a-f0-9]{64}$/.test(report.scopeId) &&
    typeof report.timeZone === "string" && isRealIsoDate(report.startDate) && isRealIsoDate(report.endDate) &&
    report.startDate <= report.endDate && isCanonicalCollectedAt(report.observedAt) && Array.isArray(report.rows) &&
    report.rows.length <= PERSONAL_HISTORY_MAX_ROWS;
}

function isValidAudienceHistory(value, source, month) {
  if (!isObject(value) || value.schemaVersion !== 1 || value.source !== source || value.month !== month ||
      !isObject(value.reports) || Object.keys(value.reports).length === 0) return false;
  if (source === DONDE_SOURCE && Object.hasOwn(value.reports, "verified-signups") &&
      !validateDondeSignupHistory({ ...value, reports: { "verified-signups": value.reports["verified-signups"] } }, month)) return false;
  return Object.values(value.reports).every(isValidAudienceHistoryReport);
}

async function readAudienceHistory(env, source, month) {
  let response;
  try {
    response = await s3.send(new GetObjectCommand({ Bucket: env.stateBucket, Key: audienceHistoryKey(source, month) }));
  } catch (error) {
    if (isNoSuchKey(error)) return { missing: true, etag: null, value: null };
    throw fail("HISTORY_READ_FAILED");
  }
  if (!response || typeof response.ETag !== "string" || response.ETag.trim() === "") throw fail("HISTORY_READ_FAILED");
  const raw = await boundedStorageBodyToString(response.Body, {
    maxBytes: PERSONAL_HISTORY_MAX_BYTES, tooLargeCode: "HISTORY_TOO_LARGE", readFailedCode: "HISTORY_READ_FAILED"
  });
  let value;
  try { value = JSON.parse(raw); } catch { return { missing: false, etag: response.ETag, value: null }; }
  return { missing: false, etag: response.ETag, value: isValidAudienceHistory(value, source, month) ? value : null };
}

async function putAudienceHistory(env, source, month, value, prior) {
  const intendedBody = JSON.stringify(value);
  if (Buffer.byteLength(intendedBody, "utf8") > PERSONAL_HISTORY_MAX_BYTES) throw fail("HISTORY_TOO_LARGE");
  if (prior.value && JSON.stringify(prior.value) === intendedBody) return { status: "retained", value: prior.value };
  const condition = prior.missing ? { IfNoneMatch: "*" } : { IfMatch: prior.etag };
  try {
    await s3.send(new PutObjectCommand({ Bucket: env.stateBucket, Key: audienceHistoryKey(source, month), Body: intendedBody,
      ContentType: "application/json", ...condition }));
    return { status: "stored", value };
  } catch (error) {
    if (isStateConflict(error)) return { status: "conflict", value: prior.value };
    try {
      const response = await s3.send(new GetObjectCommand({ Bucket: env.stateBucket, Key: audienceHistoryKey(source, month) }));
      const body = await boundedStorageBodyToString(response?.Body, {
        maxBytes: PERSONAL_HISTORY_MAX_BYTES, tooLargeCode: "HISTORY_TOO_LARGE", readFailedCode: "HISTORY_READ_FAILED"
      });
      if (body === intendedBody) return { status: "stored", value };
    } catch {
      // An uncertain write remains pending until a complete exact readback exists.
    }
    throw fail("HISTORY_WRITE_FAILED");
  }
}

function mergeAudienceHistory(source, month, prior, candidates) {
  const priorValue = isValidAudienceHistory(prior.value, source, month) ? prior.value : null;
  const reports = { ...(priorValue?.reports ?? {}) };
  let changed = false;
  for (const [name, candidate] of Object.entries(candidates)) {
    if (!candidate) continue;
    const previous = reports[name];
    const report = mergeEditorialSnapshots(name, previous, candidate);
    if (previous && JSON.stringify(previous) === JSON.stringify(report)) continue;
    if (previous?.status && previous.status !== "unknown" && report.status === "unknown") continue;
    if (previous && (previous.endDate > report.endDate ||
        previous.endDate === report.endDate && Date.parse(previous.observedAt) > Date.parse(report.observedAt))) continue;
    reports[name] = report;
    changed = true;
  }
  if (!changed) return { value: priorValue, changed: false };
  return { value: { schemaVersion: 1, source, month, reports }, changed: true };
}

function mergeEditorialSnapshots(name, previous, current) {
  if (!previous || previous.scopeId !== current.scopeId ||
      (name !== "counterSnapshot" && name !== "subscriptionStock")) return current;
  const date = current.endDate;
  const sameDay = previous.rows.some((row) => row.date === date && row.observedAt >= current.observedAt);
  if (sameDay || previous.endDate > date) return previous;
  if (previous.endDate === date && previous.status === "complete" && current.status === "partial") return previous;
  return { ...current, startDate: previous.startDate,
    rows: [...previous.rows.filter((row) => row.date !== date), ...current.rows] };
}

function editorialScopeForReport(source, name, newsletter) {
  if (source === "cloudy-things" && name === "counterSnapshot") return editorialHistoryScopeId(source);
  if (source === "simple-aws" && newsletter &&
      ["postStats", "emailActivity", "subscriptionSignups", "subscriptionStock"].includes(name)) {
    return editorialHistoryScopeId(source, newsletter);
  }
  return null;
}

async function collectEditorialHistoryReports({ source, selection, newsletter, env, month, now, context,
  articleCollection, groups, newsletterEngagementHistoryState, publicationSource, backfill = false }) {
  const budgetAllows = () => typeof context?.getRemainingTimeInMillis !== "function" ||
    context.getRemainingTimeInMillis() >= PERSONAL_HISTORY_RESERVE_MS;
  if (!budgetAllows()) return {};
  const bounds = editorialMonthBounds(month);
  const observedAt = new Date(now).toISOString();
  const today = observedAt.slice(0, 10);
  const currentMonth = today.slice(0, 7) === month;
  const reports = {};
  const collect = async (name, load) => {
    if (!budgetAllows()) return;
    try {
      const report = await load();
      if (report) reports[name] = { ...report, scopeId: editorialScopeForReport(source, name, newsletter) };
    } catch (error) {
      if (!(error instanceof CollectorError) && !(error instanceof EditorialHistoryError)) throw error;
      log("warn", { event: "content_stats_editorial_history_pending", source, month, report: name, code: error.code });
    }
  };

  if (source === "cloudy-things" && selection.hashnode === true && currentMonth) {
    await collect("counterSnapshot", async () => {
      const records = articleCollection?.reachSources?.[source]?.records ?? (backfill && publicationSource
        ? (await collectCloudyThings(publicationSource, now, { includeViews: true })).reachRecords : null);
      if (!records?.length) return null;
      const known = records.filter((row) => row.views !== null);
      if (!known.length) return null;
      const coverage = known.length === records.length ? "complete" : "partial";
      const result = makeCloudyCounterSnapshot(known, { month, observedAt, coverage });
      return { ...result, timeZone: "UTC", startDate: today, endDate: today,
        rows: result.rows.map((row) => ({ ...row, date: today, observedAt })) };
    });
  }
  if (source !== "simple-aws" || selection.beehiiv !== true || !newsletter) return reports;
  const startDate = selection.beehiivBackfillSince > bounds.startDate
    ? selection.beehiivBackfillSince : bounds.startDate;
  if (startDate > bounds.endDate) return reports;

  const finalPostDate = bounds.endDate < today ? bounds.endDate : today;
  if (finalPostDate >= startDate) await collect("postStats", async () => {
    const posts = articleCollection?.reachSources?.[source]?.postStats ?? (backfill && publicationSource
      ? (await collectSimpleAws(publicationSource, now, env, { catalogMetadata: true, includeStats: true })).postStats : null);
    if (!posts) return null;
    const coverage = posts.some(({ publishedAt, coverage }) => publishedAt.startsWith(month) && coverage !== "complete")
      ? "partial" : "complete";
    const report = buildBeehiivPostStatsReport(posts.filter(({ publishedAt }) => publishedAt.slice(0, 10) >= startDate),
      { month, observedAt, coverage, language: newsletter.language });
    return { ...report, startDate, endDate: finalPostDate,
      rows: report.rows.map((row) => ({ ...row, date: row.publishedAt.slice(0, 10) })) };
  });

  const stock = groups?.newsletter;
  if (currentMonth && stock?.collectedAt?.slice(0, 10) === today && Number.isSafeInteger(stock.subscribers)) {
    await collect("subscriptionStock", async () => {
      const report = makeBeehiivSubscriptionStock({ activeSubscriptions: stock.subscribers, observedAt: stock.collectedAt });
      return { ...report, startDate: today, endDate: today,
        rows: [{ date: today, observedAt: report.observedAt, activeSubscriptions: stock.subscribers }] };
    });
  }

  const emailEnd = historyEndDate(now) < bounds.endDate ? historyEndDate(now) : bounds.endDate;
  if (emailEnd >= startDate) await collect("emailActivity", async () => {
    const shared = newsletterEngagementHistoryState;
    const interval = { startDate, endDate: emailEnd };
    const sharedFailure = shared?.failedChunks.some(({ startDate, endDate }) =>
      startDate <= interval.endDate && endDate >= interval.startDate);
    const rows = shared && shared.selection.publicationId === newsletter.publicationId &&
      shared.finiteStart <= interval.startDate && shared.historyEnd >= interval.endDate && !sharedFailure
      ? [...shared.rowsByDate.values()].filter(({ date }) => date >= interval.startDate && date <= interval.endDate)
      : await requestNewsletterEngagementChunk(newsletter, await readBeehiivApiKey(env), {
        ...interval, numberOfDays: Math.floor((Date.parse(emailEnd) - Date.parse(startDate)) / 86_400_000) + 1
      });
    const expectedDays = Math.floor((Date.parse(emailEnd) - Date.parse(startDate)) / 86_400_000) + 1;
    const coverage = rows.length === 0 ? "unknown" : rows.length === expectedDays &&
      rows.every((row) => isValidBeehiivEventCount(row.total_opens) && isValidBeehiivEventCount(row.total_verified_clicks))
      ? "complete" : "partial";
    return { ...buildBeehiivEmailActivityReport(rows, { month, observedAt, coverage }), startDate, endDate: emailEnd };
  });

  const closed = addCalendarDays(today, -1);
  const signupEnd = closed < bounds.endDate ? closed : bounds.endDate;
  if (signupEnd >= startDate) await collect("subscriptionSignups", async () => {
    const apiKey = await readBeehiivApiKey(env);
    const data = await collectBeehiivSubscriptionRows({ month, endDate: signupEnd,
      requestCursor: ({ cursor, creationDate, limit }) => {
        if (creationDate < startDate) return { data: [], limit, has_more: false, next_cursor: null };
        if (!budgetAllows()) throw fail("HISTORY_DEFERRED");
        const url = beehiivSubscriptionsRequest({ publicationId: newsletter.publicationId, cursor, creationDate, limit });
        return fetchJson(url, "simple-aws-subscriptions", creationDate, {
          headers: { accept: "application/json", authorization: `Bearer ${apiKey}` }, redirect: "error",
          noRedirectRetry: true, timeoutMs: 10_000, maxDecodedBytes: MAX_DECODED_SOURCE_BODY_BYTES
        });
      }
    });
    if (data.truncated) throw fail("BEEHIIV_SUBSCRIPTIONS_TRUNCATED");
    // Deleted subscriptions may not be accessible. The day is closed, but its total is a lower bound.
    const report = aggregateBeehiivSubscriptions(data.rows, { month, observedAt, coverage: "partial" });
    return { ...report, startDate, endDate: signupEnd };
  });
  return reports;
}

async function collectDondeHistorySlice(selection, env, month, now, context) {
  if (typeof context?.getRemainingTimeInMillis === "function" &&
      context.getRemainingTimeInMillis() < PERSONAL_HISTORY_RESERVE_MS) {
    return { month, status: "deferred" };
  }
  const range = selection.ga4 ? audienceHistoryRange(selection.ga4, month, now) : null;
  const prior = await readAudienceHistory(env, DONDE_SOURCE, month);
  const compatibleReports = prior.value ? Object.fromEntries(Object.entries(prior.value.reports).filter(([name, report]) =>
    name === "verified-signups" ? selection.signups === true
      : selection.ga4 && report.scopeId === ga4ScopeFingerprint(DONDE_SOURCE, name, selection.ga4))) : null;
  const compatiblePrior = compatibleReports && Object.keys(compatibleReports).length > 0
    ? { ...prior, value: { ...prior.value, reports: compatibleReports } } : { ...prior, value: null };
  const candidates = {};
  let accessToken;
  if (selection.ga4 && range) {
    try {
      accessToken = await readGoogleAccessToken(env);
      const reports = ["traffic", "sessions", "inbound", "outbound"];
      const outcomes = await Promise.all(reports.map(async (report) => {
        try {
          return [report, await requestAudienceHistoryReport(selection.ga4, accessToken, range, report, new Date().toISOString(), DONDE_SOURCE, context)];
        } catch (error) {
          return [report, null, error instanceof CollectorError ? error.code : "ANALYTICS_REPORT_FAILED"];
        }
      }));
      for (const [report, value] of outcomes) if (value) candidates[report] = value;
    } catch (error) {
      if (!(error instanceof CollectorError)) throw error;
    }
  }
  if (selection.signups === true) {
    try {
      const { response, observedAt, endDate } = await requestDondeSignupReport(env, month, now);
      try {
        candidates["verified-signups"] = normalizeDondeSignupHistory(response, month, { observedAt, endDate }).reports["verified-signups"];
      } catch {
        throw fail("DONDE_SIGNUPS_REPORT_INVALID");
      }
    } catch (error) {
      if (!(error instanceof CollectorError)) throw error;
    }
  }
  const merged = mergeAudienceHistory(DONDE_SOURCE, month, compatiblePrior, candidates);
  if (!merged.changed) {
    return { month, status: Object.keys(candidates).length > 0 ? "retained" : "pending", value: prior.value };
  }
  const result = await putAudienceHistory(env, DONDE_SOURCE, month, merged.value, compatiblePrior);
  return { month, ...result, range };
}

async function collectDondeAudienceHistory(selection, env, now, context, requestedMonth) {
  const months = new Set(selection.ga4 ? audienceHistoryMonths(selection.ga4, now, requestedMonth).map(({ month }) => month) : []);
  if (selection.signups === true) months.add(requestedMonth ?? addCalendarDays(utcDateAt(now), -1).slice(0, 7));
  const outcomes = [];
  for (const month of months) {
    try {
      outcomes.push(await collectDondeHistorySlice(selection, env, month, now, context));
    } catch (error) {
      if (!(error instanceof CollectorError)) throw error;
      outcomes.push({ month, status: "pending", code: error.code });
    }
  }
  return outcomes;
}

async function collectGa4AudienceHistory(source, selection, env, now, context, requestedMonth, options = {}) {
  const months = selection ? audienceHistoryMonths(selection, now, requestedMonth) : (() => {
    const closedEnd = addCalendarDays(utcDateAt(now), -3);
    const current = closedEnd.slice(0, 7);
    const values = requestedMonth ? [requestedMonth] : [current];
    if (!requestedMonth && closedEnd.slice(8) <= "03") values.push(addCalendarMonths(`${current}-01`, -1));
    if (!requestedMonth && current !== utcDateAt(now).slice(0, 7)) values.push(utcDateAt(now).slice(0, 7));
    return values.map((month) => ({ month, range: null }));
  })();
  // Beehiiv can retain older history than this property's GA4 reports. Its
  // bounded backfill must still run when GA4 has no range for the same month.
  if (requestedMonth && options.editorialSelection?.beehiiv === true &&
      options.editorialSelection.beehiivBackfillSince &&
      requestedMonth >= options.editorialSelection.beehiivBackfillSince.slice(0, 7) &&
      requestedMonth <= addCalendarDays(utcDateAt(now), -3).slice(0, 7) &&
      !months.some(({ month }) => month === requestedMonth)) {
    months.push({ month: requestedMonth, range: null });
  }
  if (selection && options.editorial === true && !requestedMonth) {
    const currentMonth = utcDateAt(now).slice(0, 7);
    if (!months.some(({ month }) => month === currentMonth)) months.push({ month: currentMonth, range: null });
  }
  const outcomes = [];
  for (const { month, range } of months) {
    if (typeof context?.getRemainingTimeInMillis === "function" &&
        context.getRemainingTimeInMillis() < PERSONAL_HISTORY_RESERVE_MS) {
      outcomes.push({ month, status: "deferred" });
      continue;
    }
    const prior = await readAudienceHistory(env, source, month);
    const candidates = {};
    if (selection && range) {
      try {
        const token = await readGoogleAccessToken(env);
        for (const report of ["traffic", "sessions", "inbound", "outbound"]) {
          try {
            candidates[report] = await requestAudienceHistoryReport(selection, token, range, report,
              new Date().toISOString(), source, context);
          } catch (error) {
            if (!(error instanceof CollectorError)) continue;
          }
        }
      } catch (error) {
        if (!(error instanceof CollectorError)) throw error;
      }
    }
    if (options.editorial === true) {
      const editorial = await collectEditorialHistoryReports({
        source, selection: options.editorialSelection ?? selection, newsletter: options.newsletter, env, month, now, context,
        articleCollection: options.articleCollection, groups: options.groups,
        newsletterEngagementHistoryState: options.newsletterEngagementHistoryState,
        publicationSource: options.publicationSource, backfill: requestedMonth !== undefined
      });
      if (editorial && isObject(editorial)) {
        Object.assign(candidates, editorial);
      }
    }
    const compatibleReports = prior.value ? Object.fromEntries(Object.entries(prior.value.reports).filter(([name, report]) => {
      const editorialScope = ["postStats", "emailActivity", "subscriptionSignups", "subscriptionStock", "counterSnapshot"]
        .includes(name) ? editorialScopeForReport(source, name, options.newsletter) : null;
      return editorialScope ? report.scopeId === editorialScope : Boolean(selection) &&
        report.scopeId === ga4ScopeFingerprint(source, name, selection);
    })) : null;
    const compatiblePrior = compatibleReports && Object.keys(compatibleReports).length > 0
      ? { ...prior, value: { ...prior.value, reports: compatibleReports } } : { ...prior, value: null };
    const merged = mergeAudienceHistory(source, month, compatiblePrior, candidates);
    if (!merged.changed) {
      outcomes.push({ month, status: Object.keys(candidates).length > 0 ? "retained" : "pending" });
      continue;
    }
    outcomes.push({ month, ...(await putAudienceHistory(env, source, month, merged.value, compatiblePrior)) });
  }
  return outcomes;
}

async function collectRobotProduct(selection, env, previous, action) {
  if (action === "publish" || selection?.product !== true) return previous;
  try {
    const key = await readRobotMetricsApiKey(env);
    const response = await fetchJson(ROBOT_METRICS_ENDPOINT, ROBOT_SOURCE, "product", {
      headers: { accept: "application/json", "x-api-key": key }, redirect: "error",
      maxDecodedBytes: MAX_DECODED_SOURCE_BODY_BYTES,
      tooLargeCode: "SOURCE_BODY_TOO_LARGE", readFailedCode: "SOURCE_BODY_READ_FAILED"
    });
    let next;
    try { next = normalizeRobotProduct(response); } catch { throw fail("ROBOT_METRICS_INVALID"); }
    if (Date.parse(next.asOf) > Date.now() || Date.parse(next.generatedAt) > Date.now()) throw fail("ROBOT_METRICS_INVALID");
    if (previous && Date.parse(next.asOf) < Date.parse(previous.asOf)) return previous;
    return next;
  } catch (error) {
    if (!(error instanceof CollectorError)) throw error;
    return previous;
  }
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

async function requestGoogleSearchReport(searchConsole, accessToken, range, collectedAt) {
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
    redirect: "error"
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

async function collectArticleSearchClicks(searchConsole, accessToken, collectedAt, now) {
  const historyEnabled = searchConsole.historyMonths !== undefined;
  const ranges = supportedGoogleSearchRanges(searchConsole, now);
  return collectGooglePeriods(ranges, (range) => requestGoogleSearchReport(searchConsole, accessToken, range, collectedAt), {
    definitionVersion: historyEnabled ? 2 : 1
  });
}

async function collectGoogleMetrics(configuration, env, collectedAt, now, directoryArticlePaths = [], engineersArticlePaths = []) {
  const supportsDirectoryAnalytics = configuration.schemaVersion === 7 || configuration.schemaVersion === 8 ||
    configuration.schemaVersion === 9 || configuration.schemaVersion === 10 || configuration.schemaVersion === 11 ||
    configuration.schemaVersion === 12 || configuration.schemaVersion === 13 || configuration.schemaVersion === 14 || configuration.schemaVersion === 15;
  const directoryEnabled = supportsDirectoryAnalytics && configuration.directoryAnalytics !== undefined;
  const directoryOutboundClicksEnabled = configuration.directoryOutboundClicks === true && directoryEnabled;
  const articleViewsEnabled = configuration.analytics !== undefined;
  const viewsRanges = articleViewsEnabled ? supportedGoogleViewRanges(configuration.analytics, now) : [];
  const viewsEligiblePeriods = viewsRanges.map(({ period }) => period);
  const directoryRanges = directoryEnabled ? supportedDirectoryViewRanges(configuration.directoryAnalytics, now) : [];
  const directoryEligiblePeriods = directoryRanges.map(({ period }) => period);
  const directoryArticleEnabled = directoryEnabled && directoryArticlePaths.length > 0;
  const directoryArticleEligiblePeriods = directoryArticleEnabled ? directoryEligiblePeriods : [];
  const outboundClickRanges = directoryOutboundClicksEnabled ? directoryRanges : [];
  const outboundClickEligiblePeriods = outboundClickRanges.map(({ period }) => period);
  const searchRanges = (configuration.schemaVersion === 6 || configuration.schemaVersion === 7 || configuration.schemaVersion === 8 ||
    configuration.schemaVersion === 9 || configuration.schemaVersion === 10 || configuration.schemaVersion === 11 ||
    configuration.schemaVersion === 12 || configuration.schemaVersion === 13 || configuration.schemaVersion === 14 || configuration.schemaVersion === 15) &&
    configuration.searchConsole !== undefined
    ? supportedGoogleSearchRanges(configuration.searchConsole, now)
    : [];
  const searchEligiblePeriods = searchRanges.map(({ period }) => period);
  const emptyViews = { group: null, failedPeriods: [], eligiblePeriods: viewsEligiblePeriods };
  const emptyDirectory = { group: null, failedPeriods: [], eligiblePeriods: directoryEligiblePeriods };
  const emptyDirectoryArticle = { group: null, failedPeriods: [], eligiblePeriods: directoryArticleEligiblePeriods };
  const emptyOutboundClicks = { group: null, failedPeriods: [], eligiblePeriods: outboundClickEligiblePeriods };
  const emptySearch = { group: null, failedPeriods: [], eligiblePeriods: searchEligiblePeriods };
  const engineers = awsForEngineersAnalytics(configuration);
  const engineersPeriods = engineers && engineersArticlePaths.length
    ? supportedDirectoryViewRanges(engineers, now).map(({ period }) => period) : [];
  const emptyEngineers = { group: null, failedPeriods: [], eligiblePeriods: engineersPeriods };
  if (viewsEligiblePeriods.length === 0 && directoryEligiblePeriods.length === 0 &&
      outboundClickEligiblePeriods.length === 0 && searchEligiblePeriods.length === 0 &&
      directoryArticleEligiblePeriods.length === 0 && engineersPeriods.length === 0) {
    return {
      articleViews: emptyViews,
      directoryViews: emptyDirectory,
      directoryArticleViews: emptyDirectoryArticle,
      engineersArticleViews: emptyEngineers,
      directoryOutboundClicks: emptyOutboundClicks,
      articleSearchClicks: emptySearch
    };
  }

  let accessToken;
  try {
    accessToken = await readGoogleAccessToken(env);
  } catch (error) {
    if (!(error instanceof CollectorError)) throw error;
    const failure = error.code;
    return {
      articleViews: viewsEligiblePeriods.length > 0
        ? { ...emptyViews, failedPeriods: viewsEligiblePeriods, failureCode: failure }
        : emptyViews,
      directoryViews: directoryEligiblePeriods.length > 0
        ? { ...emptyDirectory, failedPeriods: directoryEligiblePeriods, failureCode: failure }
        : emptyDirectory,
      directoryOutboundClicks: outboundClickEligiblePeriods.length > 0
        ? { ...emptyOutboundClicks, failedPeriods: outboundClickEligiblePeriods, failureCode: failure }
        : emptyOutboundClicks,
      directoryArticleViews: directoryArticleEligiblePeriods.length > 0
        ? { ...emptyDirectoryArticle, failedPeriods: directoryArticleEligiblePeriods, failureCode: failure }
        : emptyDirectoryArticle,
      engineersArticleViews: engineersPeriods.length > 0
        ? { ...emptyEngineers, failedPeriods: engineersPeriods, failureCode: failure }
        : emptyEngineers,
      articleSearchClicks: searchEligiblePeriods.length > 0
        ? { ...emptySearch, failedPeriods: searchEligiblePeriods, failureCode: failure }
        : emptySearch
    };
  }

  const articleViews = viewsEligiblePeriods.length > 0
    ? await collectArticleViews(configuration.analytics, accessToken, collectedAt, now)
    : emptyViews;
  const directoryViews = directoryEligiblePeriods.length > 0
    ? await collectDirectoryViews(configuration.directoryAnalytics, accessToken, collectedAt, now)
    : emptyDirectory;
  const directoryArticleViews = directoryArticleEligiblePeriods.length > 0
    ? await collectDirectoryArticleViews(
      configuration.directoryAnalytics, accessToken, collectedAt, now, directoryArticlePaths)
    : emptyDirectoryArticle;
  const directoryOutboundClicks = outboundClickEligiblePeriods.length > 0
    ? await collectDirectoryOutboundClicks(configuration.directoryAnalytics, accessToken, collectedAt, now)
    : emptyOutboundClicks;
  const articleSearchClicks = searchEligiblePeriods.length > 0
    ? await collectArticleSearchClicks(configuration.searchConsole, accessToken, collectedAt, now)
    : emptySearch;
  const engineersArticleViews = engineersPeriods.length > 0
    ? await collectDirectoryArticleViews(engineers, accessToken, collectedAt, now, engineersArticlePaths)
    : emptyEngineers;
  return { articleViews, directoryViews, directoryArticleViews, directoryOutboundClicks, articleSearchClicks, engineersArticleViews };
}

function publicationOnlyGoogleMetrics(configuration, now) {
  const resultFor = (ranges) => {
    const eligiblePeriods = ranges.map(({ period }) => period);
    return { group: null, eligiblePeriods, failedPeriods: eligiblePeriods };
  };
  return {
    articleViews: resultFor(configuration.analytics ? supportedGoogleViewRanges(configuration.analytics, now) : []),
    directoryViews: resultFor(configuration.directoryAnalytics
      ? supportedDirectoryViewRanges(configuration.directoryAnalytics, now) : []),
    directoryArticleViews: resultFor([]),
    directoryOutboundClicks: resultFor(configuration.directoryOutboundClicks && configuration.directoryAnalytics
      ? supportedDirectoryViewRanges(configuration.directoryAnalytics, now) : []),
    articleSearchClicks: resultFor(configuration.searchConsole
      ? supportedGoogleSearchRanges(configuration.searchConsole, now) : [])
  };
}

async function fetchCaylentPage(source, offset, page, { fetch: fetchImpl } = {}) {
  const envelope = await fetchJson(contentApiUrl(source, offset), source.id, page, { fetch: fetchImpl });
  if (!isObject(envelope) || !Array.isArray(envelope.results)) throw fail("SOURCE_ENVELOPE_INVALID");
  return envelope.results;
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
  catalogMetadata = false, includeStats = false, fetch: fetchImpl, readBeehiivApiKey: readApiKey
} = {}) {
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
          try { postStats.push(normalizeBeehiivHistoryPost(record, { language: source.language })); }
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

function matchingCaylentAuthor(record, authorId) {
  const authors = record.data.authors;
  if (!Array.isArray(authors) || authors.length === 0) throw fail("ELIGIBLE_RECORD_INVALID");
  let matches = false;
  for (const item of authors) {
    if (!isObject(item) || !isObject(item.author)) throw fail("ELIGIBLE_RECORD_INVALID");
    const id = requireString(item.author.id, "ELIGIBLE_RECORD_INVALID");
    if (id === authorId) matches = true;
  }
  return matches;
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

function eligibleCaylentPublication(record, source, now) {
  if (!isObject(record)) throw fail("SOURCE_RECORD_INVALID");
  if (typeof record.published !== "string" || record.published.trim() === "") throw fail("SOURCE_RECORD_INVALID");
  if (record.published !== "published") return null;
  if (!isObject(record.data)) throw fail("ELIGIBLE_RECORD_INVALID");
  if (!matchingCaylentAuthor(record, source.authorId)) return null;

  const startDate = parseDate(record.startDate, { optional: true });
  if (record.startDate !== undefined && record.startDate !== null && startDate === null) {
    throw fail("ELIGIBLE_RECORD_INVALID");
  }
  const endDate = parseDate(record.endDate, { optional: true });
  if (record.endDate !== undefined && record.endDate !== null && endDate === null) {
    throw fail("ELIGIBLE_RECORD_INVALID");
  }
  if (startDate !== null && now < startDate) return null;
  if (endDate !== null && now >= endDate) return null;

  const publishedDate = parseDate(record.data.publishedDate);
  if (publishedDate === null) throw fail("ELIGIBLE_RECORD_INVALID");
  if (publishedDate > now) return null;

  const id = requireString(record.id, "ELIGIBLE_RECORD_INVALID");
  const url = normalizedCaylentUrl(record.data.url);
  const identityTitle = normalizedTitle(record.data.title);
  return {
    sourceId: source.id,
    providerId: id,
    title: record.data.title,
    identityTitle,
    language: source.language,
    publishedAt: publicArticleDate(record.data.publishedDate, publishedDate),
    url,
    emailOnly: false
  };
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

async function collectCaylent(source, now, { fetch: fetchImpl } = {}) {
  const publications = [];
  let pages = 0;
  for (let page = 0; page < MAX_CAYLENT_PAGES; page += 1) {
    const records = await fetchCaylentPage(source, page * PAGE_SIZE, page + 1, { fetch: fetchImpl });
    pages += 1;
    for (const record of records) {
      const publication = eligibleCaylentPublication(record, source, now);
      if (publication) publications.push(publication);
    }
    if (records.length < PAGE_SIZE) return { publications, pages };
  }
  throw fail("SOURCE_PAGE_CAP_REACHED");
}

async function collectBuilderCenter(source, now, builderArticleDates, { fetch: fetchImpl } = {}) {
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

function articleCatalogRecords(publications) {
  return sharedProjectCatalog(publications).records;
}

async function collectPublications(sources, now, env, articleInventory, builderArticleDates,
  { reachMode = false, includeBeehiivStats = false } = {}) {
  const automaticPublications = [];
  const pagesBySource = {};
  const reachSources = {};
  const sourceFailures = {};
  for (const source of sources) {
    let result;
    try {
      if (source.id === "caylent") result = await collectCaylent(source, now);
      else if (source.id === "builder-center") result = await collectBuilderCenter(source, now, builderArticleDates);
      else if (source.id === "simple-aws") {
        result = await collectSimpleAws(source, now, env, {
          catalogMetadata: articleInventory !== undefined, includeStats: includeBeehiivStats
        });
      }
      else if (source.id === "cloudy-things") {
        result = await collectCloudyThings(source, now, { includeViews: reachMode });
      }
      else if (source.id === "donde-aprendo-aws") result = await collectDondeAprendoAws(source, now);
      else if (source.id === "aws-for-engineers") result = await collectAwsForEngineers(source, now);
      else throw fail("SOURCE_UNSUPPORTED");
    } catch (error) {
      const code = error instanceof CollectorError ? error.code : "COLLECTION_FAILED";
      log("warn", { event: "content_stats_source_collection_failed", sourceId: source.id, code });
      if (!reachMode) throw error;
      sourceFailures[source.id] = code;
      continue;
    }
    pagesBySource[source.id] = result.pages;
    automaticPublications.push(...result.publications);
    if (reachMode && result.reachRecords) reachSources[source.id] = { records: result.reachRecords };
    if (reachMode && result.postStats) reachSources[source.id] = { postStats: result.postStats };
    if (reachMode && result.indexConfirmed) reachSources[source.id] = result;
  }

  const exclusionKeys = articleInventory?.exclusionKeys ?? new Set();
  const excludedSources = new Set([...exclusionKeys].map((key) => key.slice(0, key.indexOf("\u0000"))));
  const publications = [];
  for (const publication of automaticPublications) {
    if (excludedSources.has(publication.sourceId)) {
      if (typeof publication.url !== "string") throw fail("ARTICLE_INVENTORY_SOURCE_URL_UNAVAILABLE");
      let normalizedUrl;
      try {
        normalizedUrl = normalizedArticleDestination(publication.sourceId, publication.url);
      } catch {
        throw fail("ARTICLE_INVENTORY_SOURCE_URL_UNAVAILABLE");
      }
      if (exclusionKeys.has(`${publication.sourceId}\u0000${normalizedUrl}`)) continue;
    }
    publications.push(publication);
  }

  const manualSourceIds = new Set();
  for (const publication of articleInventory?.publications ?? []) {
    if (exclusionKeys.has(`${publication.sourceId}\u0000${publication.url}`)) continue;
    manualSourceIds.add(publication.sourceId);
    publications.push(publication);
  }

  const records = articleCatalogRecords(publications);
  const counts = {
    all: records.length,
    en: records.filter(({ language }) => language === "en").length,
    es: records.filter(({ language }) => language === "es").length
  };
  return {
    counts,
    records,
    pagesBySource,
    publications,
    manualSourceIds: ARTICLE_MANUAL_SOURCE_IDS.filter((sourceId) => manualSourceIds.has(sourceId)),
    ...(reachMode ? { reachSources, sourceFailures } : {})
  };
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
      apiKey: requireString(selector.apiKey, "INPUT_SCHEMA_INVALID"),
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
  const providerId = requireString(publication.providerId, "SOURCE_RECORD_INVALID");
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
    presence: "present"
  };
}

async function acquireCatalogPublications(source, {
  fetch: fetchImpl = globalThis.fetch,
  now = new Date(),
  readBeehiivApiKey: readApiKey,
  builderArticleDates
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
    result = await collectCaylent(normalized, nowMilliseconds, { fetch: fetchImpl });
  } else if (normalized.id === "builder-center") {
    result = await collectBuilderCenter(normalized, nowMilliseconds, datesByArticleId, { fetch: fetchImpl });
  } else if (normalized.id === "simple-aws") {
    const resolveApiKey = async (providerSource) => {
      if (typeof readApiKey === "function") {
        return requireString(await readApiKey(providerSource), "NEWSLETTER_CREDENTIAL_INVALID");
      }
      return requireString(providerSource.apiKey, "NEWSLETTER_CREDENTIAL_INVALID");
    };
    result = await collectSimpleAws(normalized, nowMilliseconds, {}, {
      catalogMetadata: true,
      fetch: fetchImpl,
      readBeehiivApiKey: resolveApiKey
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

function makeGroup({ sources, counts, collectedAt, scopeId }) {
  return {
    definitionVersion: 1,
    basis: "cumulative",
    collectedAt,
    scopeId,
    sources: sources.map(({ id, label }) => ({ id, label })),
    counts
  };
}

function makeArticleGroup(sources, counts, collectedAt, {
  scopeId,
  manualSourceIds = [],
  definitionVersion = 1,
  records
} = {}) {
  const sourceIds = new Set([...sources.map(({ id }) => id), ...manualSourceIds]);
  const orderedSources = ARTICLE_SOURCE_ORDER.filter((id) => sourceIds.has(id));
  const group = makeGroup({
    sources: orderedSources.map((id) => ({ id, label: SOURCE_LABELS[id] })),
    counts,
    collectedAt,
    scopeId: scopeId ?? scopeFingerprint(sources)
  });
  if (definitionVersion === 2) {
    return { ...group, definitionVersion: 2, records };
  }
  return group;
}

function makeOutput(groups) {
  const order = [
    "articles", "talks", "books", "newsletter", "newsletterEmailsSent", "articleViews", "directoryViews",
    "directoryOutboundClicks", "articleSearchClicks", "newsletterEmailOpens", "newsletterEmailVerifiedClicks",
    "builderArticleViews", "contentReach"
  ];
  const ordered = {};
  for (const family of order) if (Object.hasOwn(groups, family)) ordered[family] = groups[family];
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
  const supportedFamilies = new Set(["articles", "talks", "books", "newsletter", "newsletterEmailsSent", "articleViews", "directoryViews", "directoryOutboundClicks", "articleSearchClicks", "newsletterEmailOpens", "newsletterEmailVerifiedClicks", "builderArticleViews", "contentReach"]);
  if (families.length < 1 || families.some((family) => !supportedFamilies.has(family))) {
    throw fail("OUTPUT_SCHEMA_INVALID");
  }
  for (const family of families) {
    const valid = family === "contentReach"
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

function isNoSuchKey(error) {
  return error && (error.name === "NoSuchKey" || error.Code === "NoSuchKey");
}

async function readPreviousAggregate(bucket, key, invalidFamilies = []) {
  let response;
  try {
    response = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  } catch (error) {
    if (isNoSuchKey(error)) return null;
    throw fail("OUTPUT_READ_FAILED");
  }

  let raw;
  try {
    raw = await bodyToString(response && response.Body);
  } catch {
    throw fail("OUTPUT_READ_FAILED");
  }
  let previous;
  try {
    previous = JSON.parse(raw);
  } catch {
    throw fail("OUTPUT_JSON_INVALID");
  }
  if (!exactKeys(previous, ["schemaVersion", "groups"]) || previous.schemaVersion !== 1 ||
      !isObject(previous.groups) || Object.keys(previous.groups).length === 0) {
    throw fail("OUTPUT_SCHEMA_INVALID");
  }
  const supportedFamilies = new Set(["articles", "talks", "books", "newsletter", "newsletterEmailsSent", "articleViews", "directoryViews", "directoryOutboundClicks", "articleSearchClicks", "newsletterEmailOpens", "newsletterEmailVerifiedClicks", "builderArticleViews", "contentReach"]);
  if (Object.keys(previous.groups).some((family) => !supportedFamilies.has(family))) {
    throw fail("OUTPUT_SCHEMA_INVALID");
  }
  const groups = {};
  for (const family of supportedFamilies) {
    if (!Object.hasOwn(previous.groups, family)) continue;
    if (family === "contentReach") continue;
    if (family === "articleViews") {
      const sanitized = sanitizeArticleViewsGroup(previous.groups[family]);
      if (sanitized) groups[family] = sanitized;
      continue;
    }
    if (family === "builderArticleViews") {
      const sanitized = sanitizeBuilderArticleViewsGroup(previous.groups[family]);
      if (sanitized) groups[family] = sanitized;
      else invalidFamilies.push(family);
      continue;
    }
    if (family === "directoryViews") {
      const sanitized = sanitizeDirectoryViewsGroup(previous.groups[family]);
      if (sanitized) groups[family] = sanitized;
      continue;
    }
    if (family === "directoryOutboundClicks") {
      const sanitized = sanitizeDirectoryOutboundClicksGroup(previous.groups[family]);
      if (sanitized) groups[family] = sanitized;
      continue;
    }
    if (family === "articleSearchClicks") {
      const sanitized = sanitizeArticleSearchClicksGroup(previous.groups[family]);
      if (sanitized) groups[family] = sanitized;
      continue;
    }
    if (family === "newsletterEmailOpens" || family === "newsletterEmailVerifiedClicks") {
      const sanitized = sanitizeNewsletterEngagementGroup(previous.groups[family],
        family === "newsletterEmailOpens" ? "opens" : "clicks");
      if (sanitized) groups[family] = sanitized;
      continue;
    }
    if (family === "newsletterEmailsSent") {
      const sanitized = sanitizeNewsletterEmailsSentGroup(previous.groups[family]);
      if (sanitized) groups[family] = sanitized;
      continue;
    }
    const valid = family === "newsletter"
      ? isValidNewsletterGroup(previous.groups[family])
      : isValidGroup(previous.groups[family], family);
    if (valid) groups[family] = previous.groups[family];
  }
  return groups;
}

async function putOutput(bucket, key, output) {
  const intendedBody = JSON.stringify(output);
  try {
    await s3.send(new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: intendedBody,
      ContentType: "application/json",
      CacheControl: OUTPUT_CACHE_CONTROL
    }));
  } catch {
    try {
      const response = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
      if (await bodyToString(response && response.Body) === intendedBody) return;
    } catch {
      // The write remains uncertain unless the complete intended object is readable.
    }
    throw fail("OUTPUT_WRITE_FAILED");
  }
}

function isStateConflict(error) {
  const status = error && error.$metadata && error.$metadata.httpStatusCode;
  return status === 409 || status === 412 ||
    error && ["ConditionalRequestConflict", "PreconditionFailed"].includes(error.name) ||
    error && ["ConditionalRequestConflict", "PreconditionFailed"].includes(error.Code);
}

function validateCurrentYoutubeFacts(value) {
  if (!Array.isArray(value)) throw fail("STATE_SCHEMA_INVALID");
  const ids = new Set();
  for (const fact of value) {
    if (!isObject(fact) || !exactKeys(fact, ["videoId", "scope", "language", "views", "observedAt", ...(fact.partial === undefined ? [] : ["partial"]), ...(fact.source === undefined ? [] : ["source"]), ...(fact.basis === undefined ? [] : ["basis"])]) ||
        !YOUTUBE_VIDEO_ID_PATTERN.test(fact.videoId) || ids.has(fact.videoId) ||
        !["attributable", "full-event"].includes(fact.scope) || !["en", "es", "unassigned"].includes(fact.language) ||
        !Number.isSafeInteger(fact.views) || fact.views < 0 || !isCanonicalCollectedAt(fact.observedAt) ||
        fact.partial !== undefined && typeof fact.partial !== "boolean" ||
        fact.source !== undefined && fact.source !== "youtube" || fact.basis !== undefined && fact.basis !== "cumulative") {
      throw fail("STATE_SCHEMA_INVALID");
    }
    ids.add(fact.videoId);
  }
  return value;
}

async function readCurrentState(env) {
  let response;
  try {
    response = await s3.send(new GetObjectCommand({ Bucket: env.stateBucket, Key: env.stateKey }));
  } catch (error) {
    if (isNoSuchKey(error)) return { missing: true, etag: null, groups: null };
    throw fail("STATE_READ_FAILED");
  }

  if (!response || typeof response.ETag !== "string" || response.ETag.trim() === "") {
    throw fail("STATE_READ_FAILED");
  }
  let raw;
  try {
    raw = await bodyToString(response.Body);
  } catch {
    throw fail("STATE_READ_FAILED");
  }

  let state;
  try {
    state = JSON.parse(raw);
  } catch {
    throw fail("STATE_JSON_INVALID");
  }
  if (!exactKeys(state, ["schemaVersion", "updatedAt", "groups", ...(Object.hasOwn(state, "articleReachFacts") ? ["articleReachFacts"] : []), ...(Object.hasOwn(state, "recordings") ? ["recordings"] : []), ...(Object.hasOwn(state, "audienceCurrent") ? ["audienceCurrent"] : [])]) || state.schemaVersion !== 1 ||
      typeof state.updatedAt !== "string" || !Number.isFinite(Date.parse(state.updatedAt)) ||
      new Date(Date.parse(state.updatedAt)).toISOString() !== state.updatedAt || !isObject(state.groups)) {
    throw fail("STATE_SCHEMA_INVALID");
  }
  try {
    validateOutput({ schemaVersion: 1, groups: state.groups });
  } catch {
    throw fail("STATE_SCHEMA_INVALID");
  }
  if (state.articleReachFacts !== undefined) validateArticleReachFacts(state.articleReachFacts);
  if (state.recordings !== undefined) validateCurrentYoutubeFacts(state.recordings);
  if (state.audienceCurrent !== undefined && (!isObject(state.audienceCurrent) ||
      Object.entries(state.audienceCurrent).some(([source, entry]) => !isObject(entry) || (source === ROBOT_SOURCE
        ? !exactKeys(entry, ["product"]) || !validateRobotProduct(entry.product)
        : source !== DONDE_SOURCE || !exactKeys(entry, ["inventory"]) || !validDondeInventory(entry.inventory))))) {
    throw fail("STATE_SCHEMA_INVALID");
  }
  return { missing: false, etag: response.ETag, groups: state.groups,
    ...(state.articleReachFacts === undefined ? {} : { articleReachFacts: state.articleReachFacts }),
    ...(state.recordings === undefined ? {} : { recordings: state.recordings }),
    ...(state.audienceCurrent === undefined ? {} : { audienceCurrent: state.audienceCurrent }), raw };
}

async function putCurrentState(env, state, groups, updatedAt, articleReachFacts, recordings, audienceCurrent) {
  const intendedBody = JSON.stringify({ schemaVersion: 1, updatedAt, groups,
    ...(articleReachFacts === undefined ? {} : { articleReachFacts }),
    ...(recordings === undefined ? {} : { recordings }),
    ...(audienceCurrent === undefined ? {} : { audienceCurrent }) });
  const condition = state.missing ? { IfNoneMatch: "*" } : { IfMatch: state.etag };
  try {
    await s3.send(new PutObjectCommand({
      Bucket: env.stateBucket,
      Key: env.stateKey,
      Body: intendedBody,
      ContentType: "application/json",
      ...condition
    }));
    return;
  } catch (error) {
    if (isStateConflict(error)) throw fail("STATE_CONFLICT");
  }

  try {
    const response = await s3.send(new GetObjectCommand({ Bucket: env.stateBucket, Key: env.stateKey }));
    if (await bodyToString(response && response.Body) === intendedBody) return;
  } catch {
    // An uncertain conditional write is accepted only when the complete intended body is readable.
  }
  throw fail("STATE_WRITE_FAILED");
}

async function persistAndPublish(output, env, state, action, collectedAt, articleReachFacts, recordings, audienceCurrent, { omitBuilder = false } = {}) {
  const privateGroups = Object.fromEntries(Object.entries(output.groups).filter(([family]) =>
    family !== "contentReach" && !(omitBuilder && family === "builderArticleViews")));
  const stateChanged = state.missing || !isDeepStrictEqual(state.groups, privateGroups) ||
    !isDeepStrictEqual(state.articleReachFacts, articleReachFacts) ||
    !isDeepStrictEqual(state.recordings, recordings) ||
    !isDeepStrictEqual(state.audienceCurrent, audienceCurrent);
  if (action === "refresh" || stateChanged) {
    await putCurrentState(env, state, privateGroups, collectedAt, articleReachFacts, recordings, audienceCurrent);
  }
  log("info", {
    event: "content_stats_state_committed",
    action,
    stateCommitted: true,
    publicationPending: true
  });
  try {
    await putOutput(env.bucket, env.outputKey, output);
  } catch (error) {
    if (error instanceof CollectorError && error.code === "OUTPUT_WRITE_FAILED") {
      log("error", {
        event: "content_stats_publication_pending",
        action,
        code: error.code,
        stateCommitted: true,
        publicationPending: true
      });
    }
    throw error;
  }
}

async function collectLegacy(configuration, env, collectedAt, now, state, action) {
  if (action === "publish") {
    const prior = state.groups && state.groups.articles;
    if (!prior || prior.definitionVersion !== 1 ||
        prior.scopeId !== scopeFingerprint(configuration.sources)) throw fail("STATE_NOT_FOUND");
    const output = makeOutput({ articles: prior });
    validateOutput(output);
    await persistAndPublish(output, env, state, action, collectedAt);
    return { status: "published", collectedAt, count: prior.counts.all };
  }
  const collection = await collectPublications(configuration.sources, now, env);
  const groups = { articles: makeArticleGroup(configuration.sources, collection.counts, collectedAt) };
  const output = makeOutput(groups);
  validateOutput(output);
  await persistAndPublish(output, env, state, action, collectedAt);
  log("info", {
    event: "content_stats_collection_succeeded",
    sourceIds: configuration.sources.map(({ id }) => id),
    pagesBySource: collection.pagesBySource,
    publicationCount: collection.publications.length,
    counts: collection.counts,
    collectedAt
  });
  return { status: "published", collectedAt, count: collection.counts.all };
}

async function collectIndependentGroups(configuration, env, collectedAt, now, context, state, action, stateMissing) {
  const publishOnly = action === "publish";
  const reachEnabled = configuration.schemaVersion >= 13;
  const groups = {};
  const failures = {};
  const retainedFamilies = new Set();
  const builderSource = configuration.sources.find(({ id }) => id === "builder-center");
  let articleCollection;
  let articleInventory;
  let builderArticleDates;
  let currentArticleScopeId;
  if (configuration.schemaVersion !== 12 && configuration.schemaVersion !== 13 && configuration.schemaVersion !== 14 && configuration.schemaVersion !== 15) {
    currentArticleScopeId = scopeFingerprint(configuration.sources);
  }
  let articleViewsResult;
  let directoryViewsResult;
  let directoryArticleViewsResult;
  let engineersArticleViewsResult;
  let directoryOutboundClicksResult;
  let articleSearchClicksResult;
  let newsletterEmailOpensResult;
  let newsletterEmailVerifiedClicksResult;
  let newsletterEngagementHistoryState;
  let newsletterEngagementNow = now;
  let articleReachFacts;
  let ownerInput;
  let publishedGroups;
  let recordings = state.recordings;
  let audienceCurrent = state.audienceCurrent;
  let youtubeHistoryRows = [];
  if (configuration.schemaVersion >= 14) {
    ownerInput = await readAudienceOwnerInput(env, configuration, new Date(now));
    if (ownerInput.status !== "read") {
      try {
        publishedGroups = await readPreviousAggregate(env.bucket, env.outputKey);
      } catch (error) {
        if (!(error instanceof CollectorError)) throw error;
        publishedGroups = null;
        log("warn", { event: "content_stats_owner_input_fallback_unavailable", code: error.code });
      }
      log("warn", { event: "content_stats_owner_input_unavailable", code: ownerInput.code });
    }
    const youtube = await collectYoutubeRecordings(configuration, env, state, collectedAt, action);
    recordings = youtube.recordings;
    youtubeHistoryRows = youtube.historyRows;
    if (youtube.failureCode) log("warn", { event: "content_stats_youtube_collection_failed", code: youtube.failureCode });
  }
  if (configuration.schemaVersion === 15 && configuration.audienceHistory?.[ROBOT_SOURCE]?.product === true) {
    const priorRobot = audienceCurrent?.[ROBOT_SOURCE] ?? {};
    const product = await collectRobotProduct(configuration.audienceHistory[ROBOT_SOURCE], env, priorRobot.product, action);
    if (product) audienceCurrent = { ...(audienceCurrent ?? {}), [ROBOT_SOURCE]: { ...priorRobot, product } };
  }
  if (action === "refresh" && configuration.schemaVersion === 15 && configuration.audienceHistory?.[DONDE_SOURCE]?.signups === true) {
    const inventory = await collectDondeInventory(env, now, audienceCurrent?.[DONDE_SOURCE]?.inventory);
    if (inventory) audienceCurrent = { ...(audienceCurrent ?? {}), [DONDE_SOURCE]: { inventory } };
  }
  if (publishOnly) {
    try {
      if (configuration.schemaVersion === 12 || configuration.schemaVersion === 13 || configuration.schemaVersion === 14 || configuration.schemaVersion === 15) {
        articleInventory = validateArticleInventory(configuration.articleInventory, now);
        if (configuration.schemaVersion === 13 || configuration.schemaVersion === 14 || configuration.schemaVersion === 15) {
          builderArticleDates = validateBuilderArticleDates(configuration.builderArticleDates, now);
        }
        currentArticleScopeId = articleInventoryScopeFingerprint(configuration.sources, articleInventory, builderArticleDates);
      } else {
        currentArticleScopeId = scopeFingerprint(configuration.sources);
      }
      failures.articles = "PUBLISH_ONLY";
    } catch (error) {
      if (!(error instanceof CollectorError)) throw error;
      failures.articles = error.code;
    }
  } else {
    try {
      if (configuration.schemaVersion === 12 || configuration.schemaVersion === 13 || configuration.schemaVersion === 14 || configuration.schemaVersion === 15) {
        articleInventory = validateArticleInventory(configuration.articleInventory, now);
        if (configuration.schemaVersion === 13 || configuration.schemaVersion === 14 || configuration.schemaVersion === 15) {
          builderArticleDates = validateBuilderArticleDates(configuration.builderArticleDates, now);
        }
        currentArticleScopeId = articleInventoryScopeFingerprint(configuration.sources, articleInventory, builderArticleDates);
        articleCollection = await collectPublications(configuration.sources, now, env, articleInventory, builderArticleDates,
          { reachMode: reachEnabled, includeBeehiivStats: configuration.audienceHistory?.["simple-aws"]?.beehiiv === true });
        if (!reachEnabled || Object.keys(articleCollection.sourceFailures ?? {}).length === 0) {
          const articleGroup = makeArticleGroup(configuration.sources, articleCollection.counts, collectedAt, {
            scopeId: currentArticleScopeId,
            manualSourceIds: articleCollection.manualSourceIds,
            definitionVersion: 2,
            records: articleCollection.records
          });
          if (!isValidArticleCatalogGroup(articleGroup)) throw fail("ARTICLE_CATALOG_INVALID");
          groups.articles = articleGroup;
        } else {
          failures.articles = Object.values(articleCollection.sourceFailures)[0] ?? "COLLECTION_FAILED";
        }
      } else {
        articleCollection = await collectPublications(configuration.sources, now, env);
        groups.articles = makeArticleGroup(configuration.sources, articleCollection.counts, collectedAt);
      }
    } catch (error) {
      if (!(error instanceof CollectorError)) throw error;
      failures.articles = error.code;
    }
  }

  const currentDondeIndex = configuration.directoryAnalytics && articleCollection?.reachSources?.["donde-aprendo-aws"];
  const currentDondePaths = currentDondeIndex?.indexConfirmed === true
    ? reachPathsFromPublications(currentDondeIndex.publications) : null;
  const currentSelectedDondePaths = selectedDondeReachPaths(currentDondePaths ?? [], articleInventory);
  const engineersAnalytics = awsForEngineersAnalytics(configuration);
  const engineersIndex = engineersAnalytics && articleCollection?.reachSources?.[AWS_FOR_ENGINEERS_ANALYTICS_PUBLICATION.id];
  const engineersPaths = engineersIndex?.indexConfirmed === true ? awsForEngineersReachPaths(engineersIndex.publications) : null;
  const selectedEngineersPaths = selectedAwsForEngineersReachPaths(engineersPaths ?? [], articleInventory);

  for (const family of ["talks", "books"]) {
    try {
      const derived = deriveCuratedGroup(family, configuration.curated[family], collectedAt, {
        datedTalks: (configuration.schemaVersion === 13 || configuration.schemaVersion === 14 || configuration.schemaVersion === 15) && family === "talks",
        includeMode: configuration.schemaVersion >= 14,
        includeTitle: configuration.schemaVersion === 15
      });
      const previous = state.groups && state.groups[family];
      if (publishOnly && previous && previous.scopeId === derived.scopeId) {
        const comparableDerived = { ...derived, collectedAt: previous.collectedAt };
        groups[family] = JSON.stringify(comparableDerived) === JSON.stringify(previous) ? previous : derived;
      } else {
        groups[family] = derived;
      }
    } catch (error) {
      if (!(error instanceof CollectorError)) throw error;
      failures[family] = error.code;
    }
  }

  if (configuration.schemaVersion === 11 ||
      (configuration.schemaVersion === 12 || configuration.schemaVersion === 13) && configuration.builderArticleViews !== undefined) {
    try {
      const observation = validateManualBuilderArticleViews(configuration.builderArticleViews, now);
      groups.builderArticleViews = makeBuilderArticleViewsGroup(builderSource, observation);
    } catch (error) {
      if (!(error instanceof CollectorError)) throw error;
      failures.builderArticleViews = error.code;
    }
  }

  if (configuration.schemaVersion >= 14) {
    const builderProjection = sharedProjectPrivateBuilder(configuration, ownerInput, publishedGroups ?? {});
    if (builderProjection.group) groups.builderArticleViews = builderProjection.group;
  }

  if (configuration.schemaVersion === 4 || configuration.schemaVersion === 5 || configuration.schemaVersion === 6 ||
      ((configuration.schemaVersion === 7 || configuration.schemaVersion === 8 || configuration.schemaVersion === 9 || configuration.schemaVersion === 10) &&
        configuration.newsletter !== undefined) ||
      (configuration.schemaVersion === 11 || configuration.schemaVersion === 12 || configuration.schemaVersion === 13 || configuration.schemaVersion === 14 || configuration.schemaVersion === 15) && configuration.newsletter !== undefined) {
    let newsletterSelection;
    try {
      newsletterSelection = validateNewsletterSelection(configuration.newsletter);
      if (publishOnly) {
        failures.newsletter = "PUBLISH_ONLY";
        if (newsletterSelection.language === "en") failures.newsletterEmailsSent = "PUBLISH_ONLY";
      } else {
        const newsletter = await collectNewsletter(newsletterSelection, env);
        if (newsletter.newsletter) groups.newsletter = newsletter.newsletter;
        else failures.newsletter = newsletter.newsletterFailure;
        if (newsletterSelection.language === "en") {
          if (newsletter.newsletterEmailsSent) groups.newsletterEmailsSent = newsletter.newsletterEmailsSent;
          else failures.newsletterEmailsSent = newsletter.newsletterEmailsSentFailure;
        }
      }
    } catch (error) {
      if (!(error instanceof CollectorError)) throw error;
      failures.newsletter = error.code;
      if (newsletterSelection?.language === "en") failures.newsletterEmailsSent = error.code;
    }
  }

  if (configuration.newsletterEngagements === true) {
    const historyEnabled = configuration.newsletterEngagementRecordedSince !== undefined;
    if (publishOnly) {
      const eligiblePeriods = newsletterEngagementRanges(now).map(({ period }) => period);
      newsletterEmailOpensResult = {
        group: null,
        eligiblePeriods,
        failedPeriods: eligiblePeriods,
        historyFailed: historyEnabled
      };
      newsletterEmailVerifiedClicksResult = {
        group: null,
        eligiblePeriods,
        failedPeriods: eligiblePeriods,
        historyFailed: historyEnabled
      };
    } else {
      const result = await collectNewsletterEngagements(
        configuration.newsletter, env, configuration.newsletterEngagementRecordedSince);
      newsletterEmailOpensResult = result.opens;
      newsletterEmailVerifiedClicksResult = result.verifiedClicks;
      newsletterEngagementHistoryState = result.historyState;
      newsletterEngagementNow = result.activityNow;
    }
    if (newsletterEmailOpensResult.group) groups.newsletterEmailOpens = newsletterEmailOpensResult.group;
    if (newsletterEmailOpensResult.failedPeriods.length > 0) {
      failures.newsletterEmailOpens = newsletterEmailOpensResult.failureCode ??
        (publishOnly ? "PUBLISH_ONLY" : "BEEHIIV_ENGAGEMENT_REPORT_FAILED");
    }
    if (newsletterEmailVerifiedClicksResult.group) {
      groups.newsletterEmailVerifiedClicks = newsletterEmailVerifiedClicksResult.group;
    }
    if (newsletterEmailVerifiedClicksResult.failedPeriods.length > 0) {
      failures.newsletterEmailVerifiedClicks = newsletterEmailVerifiedClicksResult.failureCode ??
        (publishOnly ? "PUBLISH_ONLY" : "BEEHIIV_ENGAGEMENT_REPORT_FAILED");
    }
  }

  if (publishOnly && (configuration.analytics !== undefined || configuration.searchConsole !== undefined ||
      configuration.directoryAnalytics !== undefined)) {
    const googleMetrics = publicationOnlyGoogleMetrics(configuration, now);
    articleViewsResult = googleMetrics.articleViews;
    directoryViewsResult = googleMetrics.directoryViews;
    directoryArticleViewsResult = googleMetrics.directoryArticleViews;
    directoryOutboundClicksResult = googleMetrics.directoryOutboundClicks;
    articleSearchClicksResult = googleMetrics.articleSearchClicks;
    for (const [family, result, code] of [
      ["articleViews", articleViewsResult, "PUBLISH_ONLY"],
      ["directoryViews", directoryViewsResult, "PUBLISH_ONLY"],
      ["directoryArticleViews", directoryArticleViewsResult, "PUBLISH_ONLY"],
      ["directoryOutboundClicks", directoryOutboundClicksResult, "PUBLISH_ONLY"],
      ["articleSearchClicks", articleSearchClicksResult, "PUBLISH_ONLY"]
    ]) {
      if (result.failedPeriods.length > 0) failures[family] = code;
    }
  } else if (!publishOnly && (configuration.analytics !== undefined || configuration.searchConsole !== undefined ||
      configuration.directoryAnalytics !== undefined || selectedEngineersPaths.length > 0)) {
    try {
      const googleMetrics = await collectGoogleMetrics(configuration, env, collectedAt, now, currentSelectedDondePaths, selectedEngineersPaths);
      articleViewsResult = googleMetrics.articleViews;
      directoryViewsResult = googleMetrics.directoryViews;
      directoryArticleViewsResult = googleMetrics.directoryArticleViews;
      engineersArticleViewsResult = googleMetrics.engineersArticleViews;
      directoryOutboundClicksResult = googleMetrics.directoryOutboundClicks;
      articleSearchClicksResult = googleMetrics.articleSearchClicks;
      if (articleViewsResult?.group) groups.articleViews = articleViewsResult.group;
      if (articleViewsResult?.failedPeriods.length > 0) {
        failures.articleViews = articleViewsResult.failureCode ?? "ANALYTICS_REPORT_FAILED";
      }
      if (directoryViewsResult?.group) groups.directoryViews = directoryViewsResult.group;
      if (directoryViewsResult?.failedPeriods.length > 0) {
        failures.directoryViews = directoryViewsResult.failureCode ?? "DIRECTORY_ANALYTICS_REPORT_FAILED";
      }
      if (directoryArticleViewsResult?.failedPeriods.length > 0) {
        failures.directoryArticleViews = directoryArticleViewsResult.failureCode ?? "DIRECTORY_ARTICLE_ANALYTICS_REPORT_FAILED";
      }
      if (engineersArticleViewsResult?.failedPeriods.length > 0) {
        failures.engineersArticleViews = engineersArticleViewsResult.failureCode ?? "ANALYTICS_REPORT_FAILED";
      }
      if (directoryOutboundClicksResult?.group) groups.directoryOutboundClicks = directoryOutboundClicksResult.group;
      if (directoryOutboundClicksResult?.failedPeriods.length > 0) {
        failures.directoryOutboundClicks = directoryOutboundClicksResult.failureCode ?? "DIRECTORY_OUTBOUND_CLICKS_REPORT_FAILED";
      }
      if (articleSearchClicksResult?.group) groups.articleSearchClicks = articleSearchClicksResult.group;
      if (articleSearchClicksResult?.failedPeriods.length > 0) {
        failures.articleSearchClicks = articleSearchClicksResult.failureCode ?? "SEARCH_CONSOLE_REPORT_FAILED";
      }
    } catch (error) {
      if (!(error instanceof CollectorError)) throw error;
      if (configuration.analytics !== undefined) {
        articleViewsResult = {
          group: null,
          failedPeriods: [],
          eligiblePeriods: supportedGoogleViewRanges(configuration.analytics, now).map(({ period }) => period)
        };
        articleViewsResult.failedPeriods = articleViewsResult.eligiblePeriods;
        failures.articleViews = error.code;
      }
      if (configuration.directoryAnalytics !== undefined) {
        directoryViewsResult = {
          group: null,
          failedPeriods: [],
          eligiblePeriods: supportedDirectoryViewRanges(configuration.directoryAnalytics, now).map(({ period }) => period)
        };
        directoryViewsResult.failedPeriods = directoryViewsResult.eligiblePeriods;
        failures.directoryViews = error.code;
      }
      if (currentSelectedDondePaths.length > 0) {
        directoryArticleViewsResult = {
          group: null,
          failedPeriods: [],
          eligiblePeriods: supportedDirectoryViewRanges(configuration.directoryAnalytics, now).map(({ period }) => period)
        };
        directoryArticleViewsResult.failedPeriods = directoryArticleViewsResult.eligiblePeriods;
        failures.directoryArticleViews = error.code;
      }
      if (configuration.directoryOutboundClicks === true) {
        directoryOutboundClicksResult = {
          group: null,
          failedPeriods: [],
          eligiblePeriods: supportedDirectoryViewRanges(configuration.directoryAnalytics, now).map(({ period }) => period)
        };
        directoryOutboundClicksResult.failedPeriods = directoryOutboundClicksResult.eligiblePeriods;
        failures.directoryOutboundClicks = error.code;
      }
      if (configuration.searchConsole !== undefined) {
        articleSearchClicksResult = {
          group: null,
          failedPeriods: [],
          eligiblePeriods: supportedGoogleSearchRanges(configuration.searchConsole, now).map(({ period }) => period)
        };
        articleSearchClicksResult.failedPeriods = articleSearchClicksResult.eligiblePeriods;
        if (articleSearchClicksResult.failedPeriods.length > 0) failures.articleSearchClicks = error.code;
      }
    }
  }

  if (newsletterEngagementHistoryState) {
    const history = await completeNewsletterEngagementHistory(newsletterEngagementHistoryState, context);
    for (const [result, historyResult, family] of [
      [newsletterEmailOpensResult, history.opens, "newsletterEmailOpens"],
      [newsletterEmailVerifiedClicksResult, history.verifiedClicks, "newsletterEmailVerifiedClicks"]
    ]) {
      if (historyResult.record) {
        result.group ??= { definitionVersion: 2, records: {} };
        result.group.records.total = historyResult.record;
      } else if (historyResult.failureCode) {
        result.historyFailed = true;
        result.failureCode ??= historyResult.failureCode;
        failures[family] = historyResult.failureCode;
      }
      if (result.group) groups[family] = result.group;
      if (result.failedPeriods.length > 0) failures[family] = result.failureCode ?? "BEEHIIV_ENGAGEMENT_REPORT_FAILED";
    }
  }

  if (reachEnabled && articleInventory && !(publishOnly && configuration.schemaVersion >= 14)) {
    const previousReachFacts = state.articleReachFacts;
    const nextFacts = {};
    const cloudySource = articleCollection?.reachSources?.["cloudy-things"];
    const cloudyScope = reachCloudyScopeId(configuration);
    if (cloudySource) {
      nextFacts.cloudy = {
        scopeId: cloudyScope,
        observedAt: collectedAt,
        complete: true,
        records: cloudySource.records.map(({ url, views }) => ({ url, views }))
          .sort((left, right) => compareArticleStrings(left.url, right.url))
      };
    } else if (previousReachFacts?.cloudy?.scopeId === cloudyScope) {
      nextFacts.cloudy = previousReachFacts.cloudy;
    }

    const prior = previousReachFacts?.donde;
    const directorySelected = configuration.directoryAnalytics && configuration.sources.some(({ id }) => id === "donde-aprendo-aws");
    if (currentDondePaths !== null) {
      const scopeId = directoryReachSelectionScopeFingerprint(configuration.directoryAnalytics, currentDondePaths);
      const reports = { ...directoryArticleViewsResult?.group?.records };
      if (currentSelectedDondePaths.length > 0 && prior?.scopeId === scopeId) {
        for (const [period, priorReport] of Object.entries(prior.reports)) {
          if (!reports[period] && priorReport.scopeId === directoryArticleViewsScopeFingerprint(
            configuration.directoryAnalytics, period, currentSelectedDondePaths)) {
            reports[period] = priorReport;
          }
        }
      }
      nextFacts.donde = {
        scopeId, observedAt: collectedAt, paths: currentDondePaths, reports, indexConfirmed: true
      };
    } else if (directorySelected && prior?.scopeId === directoryReachSelectionScopeFingerprint(
      configuration.directoryAnalytics, prior?.paths ?? [])) {
      nextFacts.donde = publishOnly ? prior : { ...prior, indexConfirmed: false };
    }
    const priorEngineers = previousReachFacts?.awsForEngineers;
    if (engineersPaths !== null) {
      const scopeId = directoryReachSelectionScopeFingerprint(engineersAnalytics, engineersPaths);
      const reports = { ...engineersArticleViewsResult?.group?.records };
      if (selectedEngineersPaths.length > 0 && priorEngineers?.scopeId === scopeId) {
        for (const [period, report] of Object.entries(priorEngineers.reports)) {
          if (!reports[period] && report.scopeId === directoryArticleViewsScopeFingerprint(engineersAnalytics, period, selectedEngineersPaths)) {
            reports[period] = report;
          }
        }
      }
      nextFacts.awsForEngineers = { scopeId, observedAt: collectedAt, paths: engineersPaths, reports, indexConfirmed: true };
    } else if (engineersAnalytics && priorEngineers?.scopeId === directoryReachSelectionScopeFingerprint(engineersAnalytics, priorEngineers?.paths ?? [])) {
      nextFacts.awsForEngineers = { ...priorEngineers, indexConfirmed: false };
    }
    articleReachFacts = Object.keys(nextFacts).length > 0 ? { definitionVersion: 1, ...nextFacts } : undefined;
    if (articleReachFacts !== undefined) validateArticleReachFacts(articleReachFacts);
  } else if (reachEnabled) {
    articleReachFacts = state.articleReachFacts;
  }
  if (publishOnly && configuration.schemaVersion >= 14) articleReachFacts = state.articleReachFacts;

  const freshFamilies = Object.keys(groups);
  if (freshFamilies.length === 0 && !publishOnly) throw fail("NO_SUCCESSFUL_GROUPS");

  let previousGroups = state.groups;
  const retainUnselectedBuilderViews = configuration.schemaVersion >= 3 && configuration.schemaVersion <= 10 ||
    (configuration.schemaVersion === 12 || configuration.schemaVersion === 13) && configuration.builderArticleViews === undefined;
  if ((Object.keys(failures).length > 0 || retainUnselectedBuilderViews) && previousGroups === null && stateMissing) {
    const invalidPreviousFamilies = [];
    previousGroups = await readPreviousAggregate(env.bucket, env.outputKey, invalidPreviousFamilies);
    if (retainUnselectedBuilderViews && !previousGroups?.builderArticleViews &&
        invalidPreviousFamilies.includes("builderArticleViews")) {
      failures.builderArticleViews = "BUILDER_VIEWS_PREVIOUS_INVALID";
    }
  }
  if (retainUnselectedBuilderViews) {
    if (isCompatibleBuilderArticleViewsGroup(previousGroups?.builderArticleViews, builderSource)) {
      groups.builderArticleViews = previousGroups.builderArticleViews;
      retainedFamilies.add("builderArticleViews");
    }
  }
  if (previousGroups) {
    for (const family of Object.keys(failures)) {
        if (family === "directoryArticleViews") continue;
        if (family === "articleViews" || family === "directoryViews" || family === "directoryOutboundClicks" ||
            family === "articleSearchClicks" || family === "newsletterEmailOpens" ||
            family === "newsletterEmailVerifiedClicks") {
          const result = family === "articleViews"
            ? articleViewsResult
            : family === "directoryViews" ? directoryViewsResult
              : family === "directoryOutboundClicks" ? directoryOutboundClicksResult
                : family === "articleSearchClicks" ? articleSearchClicksResult
                  : family === "newsletterEmailOpens" ? newsletterEmailOpensResult : newsletterEmailVerifiedClicksResult;
          const prior = previousGroups[family];
          const eligiblePeriods = new Set(result?.eligiblePeriods ?? []);
          const timeZone = family === "articleViews"
            ? configuration.analytics.timeZone
            : family === "directoryViews" || family === "directoryOutboundClicks"
              ? configuration.directoryAnalytics.timeZone
              : family === "newsletterEmailOpens" || family === "newsletterEmailVerifiedClicks" ? "UTC" : GOOGLE_SEARCH_TIME_ZONE;
          const familyNow = family === "newsletterEmailOpens" || family === "newsletterEmailVerifiedClicks"
            ? newsletterEngagementNow : now;
          const currentYtdStart = `${(timeZone === "UTC" ? new Date(familyNow).toISOString().slice(0, 10)
            : localDateAt(timeZone, familyNow)).slice(0, 4)}-01-01`;
          const records = { ...(groups[family]?.records ?? {}) };
          const search = family === "articleSearchClicks" ? configuration.searchConsole : undefined;
          const searchHistoryEnabled = search?.historyMonths !== undefined;
          const searchPeriodScope = search && articleSearchClicksScopeFingerprint(search);
          const newsletterHistoryEnabled = family === "newsletterEmailOpens" || family === "newsletterEmailVerifiedClicks"
            ? configuration.newsletterEngagementRecordedSince !== undefined : false;
          const newsletterSelection = family === "newsletterEmailOpens" || family === "newsletterEmailVerifiedClicks"
            ? configuration.newsletter : undefined;
          const newsletterProviderMetric = family === "newsletterEmailOpens" ? "total_opens" : "total_verified_clicks";
          const newsletterFiniteScope = newsletterSelection &&
            newsletterEngagementScopeFingerprint(newsletterSelection, family, newsletterProviderMetric);
          for (const period of result?.failedPeriods ?? []) {
            if (!eligiblePeriods.has(period) || !prior || !Object.hasOwn(prior.records, period)) continue;
            const priorRecord = prior.records[period];
            const recordedSince = family === "articleViews"
              ? configuration.analytics?.recordedSince
              : family === "directoryViews" || family === "directoryOutboundClicks"
                ? configuration.directoryAnalytics?.recordedSince : undefined;
            if (recordedSince !== undefined && priorRecord.startDate < recordedSince) continue;
            if (search && period === "total") {
              if (!searchHistoryEnabled || !isCompatibleSearchHistoryRecord(priorRecord, search)) {
                continue;
              }
            } else {
              if (period === "ytd" && priorRecord.startDate !== currentYtdStart) continue;
              if (family === "articleViews" &&
                  priorRecord.scopeId !== articleViewsScopeFingerprint(configuration.analytics, period)) continue;
              if (family === "directoryViews" &&
                  priorRecord.scopeId !== directoryViewsScopeFingerprint(configuration.directoryAnalytics, period)) continue;
              if (family === "directoryOutboundClicks" &&
                  priorRecord.scopeId !== directoryOutboundClicksScopeFingerprint(configuration.directoryAnalytics, period)) continue;
              if (search && (priorRecord.scopeId !== searchPeriodScope || priorRecord.startDate < search.availableSince)) continue;
              if (newsletterFiniteScope && priorRecord.scopeId !== newsletterFiniteScope) continue;
            }
            records[period] = priorRecord;
          }
          if (newsletterHistoryEnabled && result?.historyFailed && prior &&
              isCompatibleNewsletterHistoryRecord(
                prior.records.total,
                newsletterSelection,
                family,
                newsletterProviderMetric,
                configuration.newsletterEngagementRecordedSince,
                familyNow
              )) {
            records.total = prior.records.total;
          }
          if (Object.keys(records).length > 0) {
            groups[family] = {
              definitionVersion: newsletterHistoryEnabled || searchHistoryEnabled ? 2 : 1,
              records
            };
          }
        } else if (previousGroups[family]) {
          if (family === "articles") {
            const inventoryAware = configuration.schemaVersion === 12 || configuration.schemaVersion === 13 || configuration.schemaVersion === 14 || configuration.schemaVersion === 15;
            const compatible = currentArticleScopeId !== undefined &&
              (inventoryAware || previousGroups.articles.definitionVersion === 1) &&
              previousGroups.articles.scopeId === currentArticleScopeId;
            if (compatible) {
              groups.articles = previousGroups.articles;
              retainedFamilies.add(family);
            }
          } else if (family === "builderArticleViews") {
            if (isCompatibleBuilderArticleViewsGroup(previousGroups.builderArticleViews, builderSource)) {
              groups.builderArticleViews = previousGroups.builderArticleViews;
              retainedFamilies.add(family);
            }
          } else if (family === "newsletter") {
            if (configuration.newsletter &&
                previousGroups.newsletter.scopeId === newsletterScopeFingerprint(configuration.newsletter)) {
              groups.newsletter = previousGroups.newsletter;
              retainedFamilies.add(family);
            }
          } else if (family === "newsletterEmailsSent") {
            if (configuration.newsletter &&
                previousGroups.newsletterEmailsSent.scopeId === newsletterEmailsSentScopeFingerprint(configuration.newsletter)) {
              groups.newsletterEmailsSent = previousGroups.newsletterEmailsSent;
              retainedFamilies.add(family);
            }
          } else if (family === "talks" && configuration.schemaVersion === 13) {
            // Invalid input13 delivery facts cannot prove that a prior Talks projection is compatible.
          } else if (family === "talks" && configuration.schemaVersion < 13 &&
              previousGroups.talks.definitionVersion !== 1) {
            // Legacy inputs emit Talks v1 and must not retain a newer dated projection.
          } else {
            groups[family] = previousGroups[family];
            retainedFamilies.add(family);
          }
        }
    }
  }

  if (reachEnabled && articleInventory) {
    groups.contentReach = makeContentReach(configuration, groups, articleInventory, articleReachFacts, now, {
      ...(configuration.schemaVersion >= 14 ? { ownerInput, recordings, builderRetained: ownerInput?.status !== "read" && Boolean(groups.builderArticleViews) } : {})
    });
  }
  const output = makeOutput(groups);
  validateOutput(output);
  let publicationError;
  try {
    await persistAndPublish(output, env, state, action, collectedAt, articleReachFacts, recordings, audienceCurrent,
      { omitBuilder: configuration.schemaVersion >= 14 });
  } catch (error) {
    if (!(error instanceof CollectorError) || error.code !== "OUTPUT_WRITE_FAILED" ||
        action !== "refresh" || configuration.personalAnalytics === undefined) throw error;
    publicationError = error;
  }
  let personalHistory;
  if (action === "refresh" && configuration.personalAnalytics !== undefined) {
    try {
      personalHistory = await collectPersonalHistory(configuration.personalAnalytics, env, now, context);
    } catch (error) {
      if (!(error instanceof CollectorError)) throw error;
      personalHistory = [{ status: "pending", code: error.code }];
      log("warn", {
        event: "content_stats_personal_history_pending",
        ...(error.code ? { code: error.code } : {})
      });
    }
  }
  if (configuration.schemaVersion >= 14 && action === "refresh") {
    await persistYoutubeHistory(env, youtubeHistoryRows);
  }
  let audienceHistory;
  let robotGa4History;
  let editorialHistory;
  if (configuration.schemaVersion === 15 && action === "refresh" && configuration.audienceHistory?.[DONDE_SOURCE]) {
    try {
      audienceHistory = await collectDondeAudienceHistory(configuration.audienceHistory[DONDE_SOURCE], env, now, context);
    } catch (error) {
      if (!(error instanceof CollectorError)) throw error;
      audienceHistory = [{ status: "pending", code: error.code }];
    }
  }
  if (configuration.schemaVersion === 15 && action === "refresh" && configuration.audienceHistory?.[ROBOT_SOURCE]?.ga4) {
    try {
      robotGa4History = await collectGa4AudienceHistory(ROBOT_SOURCE,
        configuration.audienceHistory[ROBOT_SOURCE].ga4, env, now, context);
    } catch (error) {
      if (!(error instanceof CollectorError)) throw error;
      robotGa4History = [{ status: "pending", code: error.code }];
    }
  }
  if (configuration.schemaVersion === 15 && action === "refresh") {
    for (const source of [SIMPLE_AWS_SOURCE, AFE_SOURCE, CLOUDY_SOURCE]) {
      const selected = configuration.audienceHistory?.[source];
      if (!selected || !(selected.ga4 || selected.beehiiv || selected.hashnode)) continue;
      try {
        const outcomes = await collectGa4AudienceHistory(source, selected.ga4, env, now, context, undefined, {
          editorial: true,
          newsletter: configuration.newsletter,
          editorialSelection: selected,
          articleCollection,
          groups,
          newsletterEngagementHistoryState,
          publicationSource: configuration.sources.find(({ id }) => id === source)
        });
        (editorialHistory ??= {})[source] = outcomes;
      } catch (error) {
        if (!(error instanceof CollectorError)) throw error;
        (editorialHistory ??= {})[source] = [{ status: "pending", code: error.code }];
      }
    }
  }
  log("info", {
    event: "content_stats_collection_succeeded",
    sourceIds: configuration.sources.map(({ id }) => id),
    pagesBySource: articleCollection?.pagesBySource ?? {},
    ...(articleCollection ? { publicationCount: articleCollection.publications.length } : {}),
    families: Object.fromEntries(Object.entries(groups).map(([family, group]) => [family, {
      ...(group.counts ? { counts: group.counts } : {}),
      ...(Object.hasOwn(group, "subscribers") ? { subscribers: group.subscribers } : {}),
      ...(group.records ? { periods: Object.keys(group.records) } : {
        collectedAt: group.collectedAt,
        scopeId: group.scopeId
      }),
      retained: retainedFamilies.has(family) || Object.hasOwn(failures, family)
    }])),
    familyFailures: failures,
    ...(personalHistory ? { personalHistory: personalHistory.map(personalHistoryLogOutcome) } : {}),
    ...(audienceHistory ? { audienceHistory: audienceHistory.map(({ month, status, code }) => ({ month, status, ...(code ? { code } : {}) })) } : {}),
    ...(robotGa4History ? { robotGa4History: robotGa4History.map(({ month, status, code }) => ({ month, status, ...(code ? { code } : {}) })) } : {}),
    ...(editorialHistory ? { editorialHistory: Object.fromEntries(Object.entries(editorialHistory).map(([source, outcomes]) =>
      [source, outcomes.map(({ month, status, code }) => ({ month, status, ...(code ? { code } : {}) }))])) } : {}),
    collectedAt
  });
  const result = { status: "published", collectedAt };
  if (groups.articles) result.count = groups.articles.counts.all;
  if (publicationError) throw publicationError;
  return result;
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
  return measurementReport(resultScope, sliceKey, payload, {
    startDate: observedAt.slice(0, 10), endDate: observedAt.slice(0, 10), observedAt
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
      catalogMetadata: true, includeStats: true, fetch: fetchImpl, readBeehiivApiKey: () => key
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
  if (scope.provider === "ga4") return acquireGa4Measurement(scope, sliceKey, env, nowValue, options);
  if ([DONDE_SOURCE, "donde"].includes(scope.provider)) return acquireDondeSignupMeasurement(scope, sliceKey, env, nowValue, options);
  if ([ROBOT_SOURCE, "robot", "robot-metrics", "robot-api"].includes(scope.provider)) return acquireRobotProductMeasurement(scope, sliceKey, env, nowValue, options);
  if (scope.provider === "youtube") return acquireYoutubeMeasurement(scope, sliceKey, env, nowValue, options);
  if (scope.provider === "beehiiv") return acquireBeehiivMeasurement(scope, sliceKey, env, nowValue, options);
  if (scope.provider === "hashnode") return acquireHashnodeMeasurement(scope, sliceKey, nowValue, options);
  throw fail("MEASUREMENT_PROVIDER_UNSUPPORTED");
}

async function handler(event, context) {
  let sourceIds = ["caylent"];
  let action = "refresh";
  let actionDetails = { action: "refresh" };
  try {
    actionDetails = validateAction(event);
    action = actionDetails.action;
    const env = validateEnvironment(process.env || {});
    // Bind the candidate to the private version before it can read an older selection.
    const state = action === "backfill" ? null : await readCurrentState(env);
    const input = await readInput(env.bucket, env.inputKey);
    const configuration = validateInput(input);
    sourceIds = configuration.sources.map(({ id }) => id);
    if (action === "backfill") {
      const collectedAt = new Date().toISOString();
      const now = Date.parse(collectedAt);
      if (actionDetails.source === DONDE_SOURCE) {
        const selection = configuration.audienceHistory?.[DONDE_SOURCE];
        if (!selection || (selection.signups !== true && selection.ga4 === undefined)) {
          throw fail("AUDIENCE_HISTORY_CONFIGURATION_INVALID");
        }
        const outcomes = await collectDondeAudienceHistory(selection, env, now, context, actionDetails.month);
        const result = outcomes[0] ?? { status: "pending", month: actionDetails.month };
        log("info", { event: "content_stats_audience_history_backfill", source: DONDE_SOURCE,
          month: actionDetails.month, status: result.status, ...(result.code ? { code: result.code } : {}) });
        return { status: result.status, month: actionDetails.month };
      }
      if (actionDetails.source === ROBOT_SOURCE) {
        const selection = configuration.audienceHistory?.[ROBOT_SOURCE]?.ga4;
        if (!selection) throw fail("AUDIENCE_HISTORY_CONFIGURATION_INVALID");
        const outcomes = await collectGa4AudienceHistory(ROBOT_SOURCE, selection, env, now, context, actionDetails.month);
        const result = outcomes[0] ?? { status: "pending", month: actionDetails.month };
        log("info", { event: "content_stats_audience_history_backfill", source: ROBOT_SOURCE,
          month: actionDetails.month, status: result.status, ...(result.code ? { code: result.code } : {}) });
        return { status: result.status, month: actionDetails.month };
      }
      if ([SIMPLE_AWS_SOURCE, AFE_SOURCE, CLOUDY_SOURCE].includes(actionDetails.source)) {
        const selection = configuration.audienceHistory?.[actionDetails.source];
        if (!selection || !(selection.ga4 || selection.beehiiv || selection.hashnode)) {
          throw fail("AUDIENCE_HISTORY_CONFIGURATION_INVALID");
        }
        const outcomes = await collectGa4AudienceHistory(actionDetails.source, selection.ga4, env, now, context,
          actionDetails.month, {
            editorial: true,
            editorialSelection: selection,
            newsletter: configuration.newsletter,
            publicationSource: configuration.sources.find(({ id }) => id === actionDetails.source),
            backfill: true
          });
        const result = outcomes[0] ?? { status: "pending", month: actionDetails.month };
        log("info", { event: "content_stats_audience_history_backfill", source: actionDetails.source,
          month: actionDetails.month, status: result.status, ...(result.code ? { code: result.code } : {}) });
        return { status: result.status, month: actionDetails.month };
      }
      if (configuration.personalAnalytics === undefined) throw fail("PERSONAL_ANALYTICS_CONFIGURATION_INVALID");
      const outcomes = await collectPersonalHistory(configuration.personalAnalytics, env, now, context, actionDetails.month);
      const result = outcomes[0] ?? { status: "pending", month: actionDetails.month };
      log("info", {
        event: "content_stats_personal_history_backfill",
        ...personalHistoryLogOutcome(result)
      });
      return { status: result.status, month: actionDetails.month };
    }
    if (action === "publish" && state.missing) throw fail("STATE_NOT_FOUND");

    const collectedAt = new Date().toISOString();
    const now = Date.parse(collectedAt);
    return configuration.schemaVersion === 3 || configuration.schemaVersion === 4 || configuration.schemaVersion === 5 ||
      configuration.schemaVersion === 6 || configuration.schemaVersion === 7 || configuration.schemaVersion === 8 ||
      configuration.schemaVersion === 9 || configuration.schemaVersion === 10 || configuration.schemaVersion === 11 ||
      configuration.schemaVersion === 12 || configuration.schemaVersion === 13 || configuration.schemaVersion === 14 || configuration.schemaVersion === 15
      ? await collectIndependentGroups(configuration, env, collectedAt, now, context, state, action, state.missing)
      : await collectLegacy(configuration, env, collectedAt, now, state, action);
  } catch (error) {
    const code = error instanceof CollectorError ? error.code : "COLLECTION_FAILED";
    log("error", { event: "content_stats_collection_failed", action, sourceIds, code });
    if (error instanceof CollectorError) throw error;
    throw fail(code);
  }
}

// Reuse the collector's canonical public-output verifier for the Aurora
// candidate instead of maintaining a second nested schema implementation.
module.exports = { acquireCatalogPublications, acquireMeasurementReport, handler, validateOutput };
