import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { audienceReachSelectionFromVideos, checkMeasuredVideos, resolveVideos } from '../src/content/videos.mjs';
import audienceReachSelector from '../infra/audience-reach-selector.cjs';

const { validateAudienceReachSelection } = audienceReachSelector;

const TALK_KINDS = new Set([
  'talk',
  'workshop',
  'training',
  'panel',
  'session',
  'hosting',
  'podcast',
  'commentary',
  'conversation',
  'unknown'
]);
const TALK_STATUSES = new Set(['delivered', 'scheduled', 'unknown']);
const BOOK_STATUSES = new Set(['published', 'in-progress', 'unknown']);
const COURSE_STATUSES = new Set(['published', 'historical']);
const LANGUAGES = new Set(['en', 'es', null]);
const ARTICLE_SOURCE_IDS = new Set(['caylent', 'builder-center', 'simple-aws', 'cloudy-things', 'donde-aprendo-aws', 'aws-for-engineers']);
const REQUIRED_ARTICLE_SOURCE_IDS = ['caylent', 'builder-center'];
const BUILDER_VIEWS_START_AT = '2026-01-06T00:00:00.000Z';
const MANUAL_ARTICLE_SOURCE_IDS = new Set(['dev-community', 'linkedin-articles', 'hackernoon']);
const EXCLUSION_SOURCE_HOSTS = Object.freeze({
  caylent: ['caylent.com'],
  'builder-center': ['builder.aws.com'],
  'simple-aws': ['newsletter.simpleaws.dev'],
  'cloudy-things': ['blog.guilleojeda.com'],
  'donde-aprendo-aws': ['dondeaprendoaws.com'],
  'aws-for-engineers': ['awsforengineers.com'],
  'dev-community': ['dev.to'],
  'linkedin-articles': ['www.linkedin.com', 'es.linkedin.com'],
  hackernoon: ['hackernoon.com'],
  medium: ['medium.com']
});
// These Forem routes precede the generic public username/slug article route.
const DEV_RESERVED_ROUTE_ROOTS = new Set([
  'ahoy', 'api', 'admin', 'locale', 'magic_links', 'users', 'follows', 'agent_sessions', 'trending', 'trends',
  'twilio_tokens', 'poll_votes', 'survey', 'user_blocks', 'sidebars', 'profile_preview_cards', 'notifications',
  'internal', 'billboards', 'bb', 'display_ads', 'page', 'mod', 'settings', 'dashboard', 'leadership', 'curation',
  'embed', 'new', 'feed', 'tag', 't', 'top'
]);
const DEV_RESERVED_ARTICLE_SLUGS = new Set(['admin', 'comments', 'members', 'moderate', 'series', 'settings']);
const DEV_RESERVED_ROUTE_PAIRS = new Set([
  'r/mobile', 'stories/feed', 'co_author_invitations/candidates', 'tags/suggest', 'tags/bulk',
  'stripe_subscriptions/new', 'videos/new', 'subforems/new', 'credits/new', 'credits/purchase', 'podcasts/new',
  'user_subscriptions/subscribed', 'search/tags', 'search/usernames', 'search/feed_content', 'search/reactions',
  'followings/users', 'followings/tags', 'followings/organizations',
  'followings/podcasts', 'onboarding/tags', 'onboarding/users_and_organizations', 'onboarding/newsletter',
  'email_subscriptions/unsubscribe', 'async_info/base_data', 'async_info/navigation_links', 'auth_pass/iframe',
  'appeal/success', 'lead_submissions/check', 'p/welcome', 'p/editor_guide', 'p/publishing_from_rss_guide',
  'p/markdown_basics', 'readinglist/archive', 'following/latest', 'following/latest_less_filtered'
]);

function invalid(message) {
  throw new Error(`Invalid content statistics input: ${message}`);
}

function assertObject(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid(`${label} must be an object`);
}

function assertNonEmptyString(value, label) {
  if (typeof value !== 'string' || value.trim() === '') invalid(`${label} must be a non-empty string`);
}

function assertLanguage(value, label) {
  if (!LANGUAGES.has(value)) invalid(`${label} must be en, es, or null`);
}

function isRealCalendarDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function articlePublicationInstant(value, label) {
  if (typeof value !== 'string') invalid(`${label} must be a real date, explicit-timezone timestamp, or null`);
  if (isRealCalendarDate(value)) return Date.parse(`${value}T00:00:00.000Z`);
  const match = value.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(Z|[+-]\d{2}:\d{2})$/);
  if (!match || !isRealCalendarDate(match[1])) invalid(`${label} must be a real date or explicit-timezone timestamp`);
  const [, , hours, minutes, seconds, zone] = match;
  if (Number(hours) > 23 || Number(minutes) > 59 || Number(seconds) > 59) {
    invalid(`${label} must be a real date or explicit-timezone timestamp`);
  }
  if (zone !== 'Z') {
    const offset = zone.match(/^[+-](\d{2}):(\d{2})$/);
    const offsetHours = Number(offset[1]);
    const offsetMinutes = Number(offset[2]);
    if (offsetHours > 14 || offsetMinutes > 59 || (offsetHours === 14 && offsetMinutes !== 0)) {
      invalid(`${label} must be a real date or explicit-timezone timestamp`);
    }
  }
  const instant = Date.parse(value);
  if (!Number.isFinite(instant)) invalid(`${label} must be a real date or explicit-timezone timestamp`);
  return instant;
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
  return !(username === 'a' && /^[0-9a-pA-P]+$/.test(slug));
}

function isArticleDestinationPath(sourceId, pathname) {
  if (sourceId === 'caylent') return /^\/blog\/.+/.test(pathname);
  if (sourceId === 'builder-center') return /^\/content\/[^/]+\/.+/.test(pathname);
  if (sourceId === 'simple-aws') return /^\/p\/[^/]+$/.test(pathname);
  if (sourceId === 'cloudy-things') {
    return /^\/[^/]+$/.test(pathname) && !['/archive', '/rss.xml', '/sitemap.xml', '/recommendations'].includes(pathname);
  }
  if (sourceId === 'donde-aprendo-aws' || sourceId === 'aws-for-engineers') {
    return /^\/blog\/[^/]+$/.test(pathname);
  }
  if (sourceId === 'dev-community') return isDevPublicArticlePath(pathname);
  if (sourceId === 'linkedin-articles') return /^\/pulse\/.+/.test(pathname);
  if (sourceId === 'hackernoon' || sourceId === 'medium') return /^\/.+/.test(pathname);
  return false;
}

function normalizedArticleDestination(sourceId, value, label) {
  assertNonEmptyString(value, label);
  if (value.trim() !== value) invalid(`${label} must be a canonical public URL`);
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    invalid(`${label} must be a canonical public URL`);
  }
  const hosts = EXCLUSION_SOURCE_HOSTS[sourceId];
  if (!hosts || parsed.protocol !== 'https:' || !hosts.includes(parsed.hostname.toLowerCase()) ||
      parsed.username !== '' || parsed.password !== '' || parsed.port !== '' ||
      parsed.search !== '' || parsed.hash !== '' || parsed.pathname === '/') {
    invalid(`${label} must use the public URL host for ${sourceId} without credentials, query, fragment, or alternate port`);
  }
  const pathname = parsed.pathname.replace(/\/+$/, '');
  if (pathname === '' || pathname.includes('//') || /%(?:2f|5c)/i.test(pathname)) {
    invalid(`${label} must identify a public article destination`);
  }
  if (!isArticleDestinationPath(sourceId, pathname)) {
    invalid(`${label} must identify an article path for ${sourceId}`);
  }
  return `${parsed.origin}${pathname}`;
}

function projectArticles(articles) {
  assertObject(articles, 'articles');
  if (Object.keys(articles).sort().join(',') !== 'exclusions,publications' ||
      !Array.isArray(articles.publications) || !Array.isArray(articles.exclusions)) {
    invalid('articles must contain only publication and exclusion arrays');
  }

  const publicationUrls = new Set();
  const publications = articles.publications.map((record, index) => {
    assertObject(record, `article publication ${index}`);
    if (Object.keys(record).sort().join(',') !== 'language,publishedAt,sourceId,title,url' ||
        !MANUAL_ARTICLE_SOURCE_IDS.has(record.sourceId)) {
      invalid(`article publication ${index} must use a supported individually maintained source and exact fields`);
    }
    if (typeof record.title !== 'string' || !/[^\s\p{White_Space}]/u.test(record.title)) {
      invalid(`article publication ${index} title must contain non-whitespace text`);
    }
    if (!['en', 'es'].includes(record.language)) invalid(`article publication ${index} language must be en or es`);
    if (record.publishedAt !== null) {
      const publishedAt = articlePublicationInstant(record.publishedAt, `article publication ${index} publishedAt`);
      if (publishedAt > Date.now()) invalid(`article publication ${index} cannot be future-dated`);
    }
    const destination = normalizedArticleDestination(record.sourceId, record.url, `article publication ${index} url`);
    const key = `${record.sourceId}\u0000${destination}`;
    if (publicationUrls.has(key)) invalid(`duplicate article publication destination at index ${index}`);
    publicationUrls.add(key);
    return {
      sourceId: record.sourceId,
      title: record.title,
      language: record.language,
      publishedAt: record.publishedAt,
      url: record.url
    };
  });

  const exclusionUrls = new Set();
  const exclusions = articles.exclusions.map((record, index) => {
    assertObject(record, `article exclusion ${index}`);
    if (Object.keys(record).sort().join(',') !== 'reason,sourceId,title,url' ||
        !Object.hasOwn(EXCLUSION_SOURCE_HOSTS, record.sourceId)) {
      invalid(`article exclusion ${index} must use a known source and exact editorial fields`);
    }
    assertNonEmptyString(record.title, `article exclusion ${index} title`);
    assertNonEmptyString(record.reason, `article exclusion ${index} reason`);
    const destination = normalizedArticleDestination(record.sourceId, record.url, `article exclusion ${index} url`);
    const key = `${record.sourceId}\u0000${destination}`;
    if (exclusionUrls.has(key)) invalid(`duplicate article exclusion destination at index ${index}`);
    if (publicationUrls.has(key)) invalid(`article destination cannot be both included and excluded`);
    exclusionUrls.add(key);
    return { sourceId: record.sourceId, url: record.url };
  });

  return { publications, exclusions };
}

function validateArticleConfig(articleConfig) {
  assertObject(articleConfig, 'articleConfig');
  if (articleConfig.schemaVersion !== 2) invalid(`unsupported article schema version ${articleConfig.schemaVersion}`);
  if (articleConfig.definitionVersion !== 1) invalid(`unsupported article definition version ${articleConfig.definitionVersion}`);
  if (!Array.isArray(articleConfig.sources)) invalid('articleConfig.sources must be an array');

  const sourceIds = new Set();
  for (const [index, source] of articleConfig.sources.entries()) {
    assertObject(source, `article source ${index}`);
    assertNonEmptyString(source.id, `article source ${index} id`);
    if (!ARTICLE_SOURCE_IDS.has(source.id)) invalid(`unsupported article source ID ${source.id}`);
    if (sourceIds.has(source.id)) invalid(`duplicate article source ID ${source.id}`);
    if (source.id === 'simple-aws'
      && (Object.keys(source).length !== 1 || !Object.hasOwn(source, 'id'))) {
      invalid('Simple AWS article source must contain only its id');
    }
    if (source.id === 'donde-aprendo-aws'
      && (Object.keys(source).length !== 1 || !Object.hasOwn(source, 'id'))) {
      invalid('Dónde Aprendo AWS article source must contain only its id');
    }
    if (source.id === 'aws-for-engineers'
      && (Object.keys(source).length !== 1 || !Object.hasOwn(source, 'id'))) {
      invalid('AWS for Engineers article source must contain only its id');
    }
    if (source.id === 'cloudy-things') {
      const keys = Object.keys(source).sort();
      if (keys.join(',') !== 'authorName,id,language') {
        invalid('Cloudy Things article source must contain only its author and language selectors');
      }
      assertNonEmptyString(source.authorName, `article source ${index} authorName`);
      if (source.language !== 'en') invalid('Cloudy Things article source requires English language');
    }
    sourceIds.add(source.id);
  }

  for (const requiredId of REQUIRED_ARTICLE_SOURCE_IDS) {
    if (!sourceIds.has(requiredId)) invalid(`article sources must include ${requiredId}`);
  }
  return sourceIds;
}

function projectTalks(talks, includeDelivery = false, includeMode = false, includeTitle = false) {
  if (!Array.isArray(talks)) invalid('talks must be an array');

  const deliveryCutoff = includeDelivery ? new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'America/Argentina/Cordoba', year: 'numeric', month: '2-digit', day: '2-digit'
  }).format() : null;
  const recordIds = new Set();
  const factIds = new Set();
  return talks.flatMap((record, recordIndex) => {
    assertObject(record, `talk record ${recordIndex}`);
    assertNonEmptyString(record.id, `talk record ${recordIndex} id`);
    if (recordIds.has(record.id)) invalid(`duplicate talk record ID ${record.id}`);
    recordIds.add(record.id);
    if (!Array.isArray(record.occurrences) || record.occurrences.length === 0) {
      invalid(`talk record ${record.id} is missing occurrence metadata`);
    }
    const title = record.title?.en;
    if (includeTitle && title !== undefined && (typeof title !== 'string' || !title.trim() ||
        title.length > 512 || /[\u0000-\u001f\u007f]/u.test(title))) {
      invalid(`invalid title for ${record.id}`);
    }

    const occurrenceIds = new Set();
    return record.occurrences.map((occurrence, occurrenceIndex) => {
      assertObject(occurrence, `${record.id} occurrence ${occurrenceIndex}`);
      assertNonEmptyString(occurrence.id, `${record.id} occurrence ${occurrenceIndex} id`);
      if (occurrenceIds.has(occurrence.id)) invalid(`duplicate occurrence ID ${record.id}/${occurrence.id}`);
      occurrenceIds.add(occurrence.id);
      if (!TALK_KINDS.has(occurrence.kind)) invalid(`invalid occurrence kind for ${record.id}/${occurrence.id}`);
      if (!TALK_STATUSES.has(occurrence.status)) invalid(`invalid occurrence status for ${record.id}/${occurrence.id}`);
      if (!Object.hasOwn(occurrence, 'language')) invalid(`missing occurrence language for ${record.id}/${occurrence.id}`);
      assertLanguage(occurrence.language, `${record.id}/${occurrence.id} language`);

      const id = `${record.id}/${occurrence.id}`;
      if (includeDelivery && id !== id.trim()) invalid(`occurrence fact ID ${id} has surrounding whitespace`);
      if (factIds.has(id)) invalid(`duplicate occurrence fact ID ${id}`);
      factIds.add(id);
      const delivery = includeDelivery && Object.hasOwn(occurrence, 'delivery')
        ? projectDelivery(occurrence.delivery, id, includeMode) : null;
      if (occurrence.status === 'delivered' && delivery && delivery.earliest > deliveryCutoff) {
        invalid(`${id} delivery cannot be wholly in the future`);
      }
      return {
        id,
        kind: occurrence.kind,
        status: occurrence.status,
        language: occurrence.language,
        ...(includeDelivery ? { delivery } : {}),
        ...(includeTitle && title !== undefined ? { title: title.trim() } : {})
      };
    });
  });
}

function projectBooks(books) {
  if (!Array.isArray(books)) invalid('books must be an array');

  const bookIds = new Set();
  return books.map((book, index) => {
    assertObject(book, `book record ${index}`);
    assertNonEmptyString(book.id, `book record ${index} id`);
    if (bookIds.has(book.id)) invalid(`duplicate book ID ${book.id}`);
    bookIds.add(book.id);
    assertObject(book.publication, `book ${book.id} publication metadata`);
    if (!BOOK_STATUSES.has(book.publication.status)) invalid(`invalid publication status for ${book.id}`);
    if (!Object.hasOwn(book.publication, 'language')) invalid(`missing publication language for ${book.id}`);
    assertLanguage(book.publication.language, `${book.id} publication language`);
    return { id: book.id, status: book.publication.status, language: book.publication.language };
  });
}

function projectCourses(courses) {
  if (!Array.isArray(courses)) invalid('courses must be an array');
  const courseIds = new Set();
  return courses.map((course, index) => {
    assertObject(course, `course record ${index}`);
    if (Object.keys(course).sort().join(',') !== 'id,language,status' ||
        course.id !== 'deploying-on-aws' || courseIds.has(course.id) ||
        !COURSE_STATUSES.has(course.status) || course.language !== 'en') {
      invalid(`invalid course record ${index}`);
    }
    courseIds.add(course.id);
    return { id: course.id, status: course.status, language: course.language };
  });
}

function projectNewsletter(newsletter) {
  assertObject(newsletter, 'newsletter');
  const keys = Object.keys(newsletter).sort();
  if (keys.join(',') !== 'id,language,publicationId') invalid('newsletter must contain only id, publicationId, and language');
  if (newsletter.id !== 'simple-aws') invalid('unsupported newsletter id');
  assertNonEmptyString(newsletter.publicationId, 'newsletter publicationId');
  if (!['en', 'es'].includes(newsletter.language)) invalid('newsletter language must be en or es');
  return { id: newsletter.id, publicationId: newsletter.publicationId, language: newsletter.language };
}

function isRealDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  if (year < 1 || month < 1 || month > 12 || day < 1) return false;
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const daysInMonth = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day <= daysInMonth[month - 1];
}

function addCalendarDays(value, days) {
  const date = new Date(`${value}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function isTimeZone(value) {
  if (typeof value !== 'string' || value.trim() === '') return false;
  try {
    const resolvedTimeZone = new Intl.DateTimeFormat('en', { timeZone: value }).resolvedOptions().timeZone;
    return !/^[+-]/.test(resolvedTimeZone);
  } catch {
    return false;
  }
}

function projectAnalytics(analytics) {
  assertObject(analytics, 'analytics');
  const keys = Object.keys(analytics).sort();
  const requiredKeys = ['articlePathPattern', 'hostname', 'id', 'language', 'propertyId', 'timeZone'];
  const expectedKeys = Object.hasOwn(analytics, 'recordedSince')
    ? [...requiredKeys, 'recordedSince'].sort()
    : requiredKeys;
  if (keys.join(',') !== expectedKeys.join(',')) invalid('analytics must contain only the supported selectors and optional recordedSince');
  if (analytics.id !== 'simple-aws') invalid('unsupported analytics publication id');
  if (typeof analytics.propertyId !== 'string' || !/^\d+$/.test(analytics.propertyId)) {
    invalid('analytics propertyId must be a decimal string');
  }
  if (analytics.language !== 'en') invalid('analytics language must be en');
  if (analytics.hostname !== 'newsletter.simpleaws.dev') invalid('unsupported analytics hostname');
  if (analytics.articlePathPattern !== '/p/[^/]+/?') invalid('unsupported analytics article path pattern');
  if (!isTimeZone(analytics.timeZone)) invalid('analytics timeZone must be a valid IANA time zone');
  if (Object.hasOwn(analytics, 'recordedSince') && !isRealDate(analytics.recordedSince)) {
    invalid('analytics recordedSince must be a real YYYY-MM-DD date');
  }

  const result = {
    id: analytics.id,
    propertyId: analytics.propertyId,
    language: analytics.language,
    hostname: analytics.hostname,
    articlePathPattern: analytics.articlePathPattern,
    timeZone: analytics.timeZone
  };
  if (Object.hasOwn(analytics, 'recordedSince')) result.recordedSince = analytics.recordedSince;
  return result;
}

function projectSearchConsole(searchConsole, allowHistory = false) {
  assertObject(searchConsole, 'searchConsole');
  const keys = Object.keys(searchConsole).sort();
  const baseKeys = ['availableSince', 'articleUrlPattern', 'id', 'language', 'siteUrl'].sort();
  const historyKeys = [...baseKeys, 'historyMonths'].sort();
  if (keys.join(',') !== baseKeys.join(',') && (!allowHistory || keys.join(',') !== historyKeys.join(','))) {
    invalid('searchConsole must contain only the supported selectors and history boundary');
  }
  if (searchConsole.id !== 'simple-aws') invalid('unsupported searchConsole publication id');
  if (searchConsole.siteUrl !== 'sc-domain:simpleaws.dev') invalid('unsupported searchConsole site property');
  if (searchConsole.language !== 'en') invalid('searchConsole language must be en');
  if (searchConsole.articleUrlPattern !== String.raw`(?-i)^https://newsletter\.simpleaws\.dev/p/[^/?#]+/?$`) {
    invalid('unsupported searchConsole article URL pattern');
  }
  if (!isRealDate(searchConsole.availableSince)) {
    invalid('searchConsole availableSince must be a real YYYY-MM-DD date');
  }
  if (allowHistory && Object.hasOwn(searchConsole, 'historyMonths') && searchConsole.historyMonths !== 16) {
    invalid('searchConsole historyMonths must be the literal 16-month opt-in');
  }

  const result = {
    id: searchConsole.id,
    siteUrl: searchConsole.siteUrl,
    language: searchConsole.language,
    articleUrlPattern: searchConsole.articleUrlPattern,
    availableSince: searchConsole.availableSince
  };
  if (allowHistory && Object.hasOwn(searchConsole, 'historyMonths')) result.historyMonths = 16;
  return result;
}

function projectDirectoryAnalytics(directoryAnalytics) {
  assertObject(directoryAnalytics, 'directoryAnalytics');
  const keys = Object.keys(directoryAnalytics).sort();
  const requiredKeys = ['hostname', 'id', 'language', 'propertyId', 'timeZone'];
  const hasOutboundClicks = Object.hasOwn(directoryAnalytics, 'outboundClicks');
  const hasRecordedSince = Object.hasOwn(directoryAnalytics, 'recordedSince');
  const expectedKeys = [
    ...requiredKeys,
    ...(hasOutboundClicks ? ['outboundClicks'] : []),
    ...(hasRecordedSince ? ['recordedSince'] : [])
  ].sort();
  if (keys.join(',') !== expectedKeys.join(',')) {
    invalid('directoryAnalytics must contain only the supported directory scope selectors and optional outboundClicks flag and recordedSince date');
  }
  if (directoryAnalytics.id !== 'donde-aprendo-aws') invalid('unsupported directoryAnalytics publication id');
  if (typeof directoryAnalytics.propertyId !== 'string' || !/^\d+$/.test(directoryAnalytics.propertyId)) {
    invalid('directoryAnalytics propertyId must be a decimal string');
  }
  if (directoryAnalytics.hostname !== 'dondeaprendoaws.com') {
    invalid('unsupported directoryAnalytics hostname');
  }
  if (directoryAnalytics.language !== 'es') invalid('directoryAnalytics language must be es');
  if (!isTimeZone(directoryAnalytics.timeZone)) {
    invalid('directoryAnalytics timeZone must be a valid IANA time zone');
  }
  if (hasOutboundClicks && directoryAnalytics.outboundClicks !== true) {
    invalid('directoryAnalytics outboundClicks must be the literal true opt-in');
  }
  if (hasRecordedSince && !isRealDate(directoryAnalytics.recordedSince)) {
    invalid('directoryAnalytics recordedSince must be a real YYYY-MM-DD date');
  }

  const result = {
    id: directoryAnalytics.id,
    propertyId: directoryAnalytics.propertyId,
    hostname: directoryAnalytics.hostname,
    language: directoryAnalytics.language,
    timeZone: directoryAnalytics.timeZone
  };
  if (hasOutboundClicks) result.outboundClicks = true;
  if (hasRecordedSince) result.recordedSince = directoryAnalytics.recordedSince;
  return result;
}

function projectPersonalAnalytics(personalAnalytics) {
  assertObject(personalAnalytics, 'personalAnalytics');
  const keys = Object.keys(personalAnalytics).sort();
  const requiredKeys = ['hostname', 'propertyId', 'timeZone'];
  const optionalKeys = ['activationDate', 'historical', 'recordedSince']
    .filter((key) => Object.hasOwn(personalAnalytics, key));
  const expectedKeys = [...requiredKeys, ...optionalKeys].sort();
  if (keys.join(',') !== expectedKeys.join(',')) {
    invalid('personalAnalytics must contain only the supported personal site selectors and optional coverage fields');
  }
  if (typeof personalAnalytics.propertyId !== 'string' || !/^\d+$/.test(personalAnalytics.propertyId)) {
    invalid('personalAnalytics propertyId must be a decimal string');
  }
  if (personalAnalytics.hostname !== 'guilleojeda.com') {
    invalid('unsupported personalAnalytics hostname');
  }
  if (!isTimeZone(personalAnalytics.timeZone)) {
    invalid('personalAnalytics timeZone must be a valid IANA time zone');
  }
  if (Object.hasOwn(personalAnalytics, 'recordedSince') && !isRealDate(personalAnalytics.recordedSince)) {
    invalid('personalAnalytics recordedSince must be a real YYYY-MM-DD date');
  }
  if (Object.hasOwn(personalAnalytics, 'activationDate')) {
    if (!isRealDate(personalAnalytics.activationDate) || !isRealDate(personalAnalytics.recordedSince) ||
        addCalendarDays(personalAnalytics.activationDate, 1) !== personalAnalytics.recordedSince) {
      invalid('personalAnalytics activationDate must be exactly the day before recordedSince');
    }
  }
  if (Object.hasOwn(personalAnalytics, 'historical')) {
    assertObject(personalAnalytics.historical, 'personalAnalytics historical range');
    const liveBoundary = personalAnalytics.activationDate ?? personalAnalytics.recordedSince;
    if (Object.keys(personalAnalytics.historical).sort().join(',') !== 'endDate,startDate' ||
        !isRealDate(personalAnalytics.historical.startDate) || !isRealDate(personalAnalytics.historical.endDate) ||
        personalAnalytics.historical.startDate > personalAnalytics.historical.endDate ||
        !isRealDate(personalAnalytics.recordedSince) || personalAnalytics.historical.endDate >= personalAnalytics.recordedSince ||
        personalAnalytics.historical.endDate.slice(0, 7) >= liveBoundary.slice(0, 7) ||
        personalAnalytics.historical.startDate.slice(0, 7) !== personalAnalytics.historical.endDate.slice(0, 7)) {
      invalid('personalAnalytics historical range must precede recordedSince');
    }
  }
  const result = {
    propertyId: personalAnalytics.propertyId,
    hostname: personalAnalytics.hostname,
    timeZone: personalAnalytics.timeZone
  };
  if (Object.hasOwn(personalAnalytics, 'recordedSince')) result.recordedSince = personalAnalytics.recordedSince;
  if (Object.hasOwn(personalAnalytics, 'activationDate')) result.activationDate = personalAnalytics.activationDate;
  if (Object.hasOwn(personalAnalytics, 'historical')) {
    result.historical = {
      startDate: personalAnalytics.historical.startDate,
      endDate: personalAnalytics.historical.endDate
    };
  }
  return result;
}

const AUDIENCE_HISTORY_SOURCE_ORDER = [
  'donde-aprendo-aws',
  'robot-runner',
  'simple-aws',
  'cloudy-things',
  'aws-for-engineers'
];
const AUDIENCE_HISTORY_SOURCE_IDS = new Set(AUDIENCE_HISTORY_SOURCE_ORDER);
const AUDIENCE_HISTORY_HOSTS = Object.freeze({
  'donde-aprendo-aws': 'dondeaprendoaws.com',
  'robot-runner': 'robotrunner.guilleojeda.com',
  'simple-aws': 'newsletter.simpleaws.dev',
  'aws-for-engineers': 'awsforengineers.com'
});
// The maintained profile records this course as no longer available. Keep its
// stable identity in the protected input without presenting it as current.
const HISTORICAL_COURSES = Object.freeze([
  Object.freeze({ id: 'deploying-on-aws', status: 'historical', language: 'en' })
]);

function projectAudienceHistoryAnalytics(value, sourceId) {
  assertObject(value, `audienceHistory.${sourceId}.ga4`);
  const expectedKeys = ['hostname', 'propertyId', 'recordedSince', 'timeZone'];
  const hasPrivateStart = sourceId === 'aws-for-engineers' && Object.hasOwn(value, 'historyRecordedSince');
  if (hasPrivateStart) expectedKeys.push('historyRecordedSince');
  const hasBackfillStart = Object.hasOwn(value, 'backfillSince');
  if (hasBackfillStart) expectedKeys.push('backfillSince');
  if (Object.keys(value).sort().join(',') !== expectedKeys.sort().join(',')) {
    invalid(`audienceHistory.${sourceId}.ga4 has unexpected or missing fields`);
  }
  if (typeof value.propertyId !== 'string' || !/^\d+$/.test(value.propertyId)) {
    invalid(`audienceHistory.${sourceId}.ga4 propertyId must be a decimal string`);
  }
  if (value.hostname !== AUDIENCE_HISTORY_HOSTS[sourceId]) {
    invalid(`audienceHistory.${sourceId}.ga4 hostname is not the verified source host`);
  }
  if (!isTimeZone(value.timeZone)) {
    invalid(`audienceHistory.${sourceId}.ga4 timeZone must be a valid IANA time zone`);
  }
  if (!isRealDate(value.recordedSince)) {
    invalid(`audienceHistory.${sourceId}.ga4 recordedSince must be a real YYYY-MM-DD date`);
  }
  if (hasPrivateStart && (!isRealDate(value.historyRecordedSince) || value.historyRecordedSince > value.recordedSince)) {
    invalid(`audienceHistory.${sourceId}.ga4 historyRecordedSince must be a real date on or before recordedSince`);
  }
  if (hasBackfillStart && (!isRealDate(value.backfillSince) ||
      value.backfillSince > (value.historyRecordedSince ?? value.recordedSince))) {
    invalid(`audienceHistory.${sourceId}.ga4 backfillSince must be a real date on or before the existing history start`);
  }
  return {
    propertyId: value.propertyId,
    hostname: value.hostname,
    timeZone: value.timeZone,
    recordedSince: value.recordedSince,
    ...(hasPrivateStart ? { historyRecordedSince: value.historyRecordedSince } : {}),
    ...(hasBackfillStart ? { backfillSince: value.backfillSince } : {})
  };
}

function projectAudienceHistory(value, sourceIds, hasNewsletter) {
  assertObject(value, 'audienceHistory');
  const result = {};
  for (const [sourceId, selection] of Object.entries(value)) {
    if (!AUDIENCE_HISTORY_SOURCE_IDS.has(sourceId)) {
      invalid(`unsupported audienceHistory source ${sourceId}`);
    }
    assertObject(selection, `audienceHistory.${sourceId}`);
    if (sourceId !== 'robot-runner' && !sourceIds.has(sourceId)) {
      invalid(`audienceHistory.${sourceId} requires the matching maintained article source`);
    }

    if (sourceId === 'donde-aprendo-aws') {
      const keys = Object.keys(selection).sort();
      if (keys.some((key) => !['ga4', 'signups'].includes(key)) ||
          keys.length === 0 || Object.hasOwn(selection, 'signups') && selection.signups !== true ||
          !Object.hasOwn(selection, 'ga4') && !Object.hasOwn(selection, 'signups')) {
        invalid('audienceHistory.donde-aprendo-aws must select GA4 and/or verified signups');
      }
      result[sourceId] = {
        ...(Object.hasOwn(selection, 'ga4') ? { ga4: projectAudienceHistoryAnalytics(selection.ga4, sourceId) } : {}),
        ...(Object.hasOwn(selection, 'signups') ? { signups: selection.signups === true } : {})
      };
      continue;
    }

    if (sourceId === 'robot-runner') {
      const keys = Object.keys(selection).sort();
      if (keys.some((key) => !['ga4', 'product'].includes(key)) ||
          keys.length === 0 || Object.hasOwn(selection, 'product') && selection.product !== true ||
          !Object.hasOwn(selection, 'ga4') && !Object.hasOwn(selection, 'product')) {
        invalid('audienceHistory.robot-runner must select GA4 and/or product metrics');
      }
      result[sourceId] = {
        ...(Object.hasOwn(selection, 'ga4') ? { ga4: projectAudienceHistoryAnalytics(selection.ga4, sourceId) } : {}),
        ...(Object.hasOwn(selection, 'product') ? { product: selection.product === true } : {})
      };
      continue;
    }

    if (sourceId === 'simple-aws') {
      const keys = Object.keys(selection).sort();
      if (!hasNewsletter || keys.some((key) => !['beehiiv', 'ga4', 'beehiivBackfillSince'].includes(key)) ||
          keys.length === 0 || Object.hasOwn(selection, 'beehiiv') && selection.beehiiv !== true ||
          Object.hasOwn(selection, 'beehiivBackfillSince') &&
            (selection.beehiiv !== true || !isRealDate(selection.beehiivBackfillSince)) ||
          !Object.hasOwn(selection, 'ga4') && !Object.hasOwn(selection, 'beehiiv')) {
        invalid('audienceHistory.simple-aws requires the existing newsletter and selects Beehiiv and/or GA4');
      }
      result[sourceId] = {
        ...(Object.hasOwn(selection, 'ga4') ? { ga4: projectAudienceHistoryAnalytics(selection.ga4, sourceId) } : {}),
        ...(Object.hasOwn(selection, 'beehiiv') ? { beehiiv: selection.beehiiv === true } : {}),
        ...(Object.hasOwn(selection, 'beehiivBackfillSince') ? { beehiivBackfillSince: selection.beehiivBackfillSince } : {})
      };
      continue;
    }

    if (sourceId === 'cloudy-things') {
      if (Object.keys(selection).sort().join(',') !== 'hashnode' || selection.hashnode !== true) {
        invalid('audienceHistory.cloudy-things must select the existing Hashnode report with hashnode: true');
      }
      result[sourceId] = { hashnode: true };
      continue;
    }

    const keys = Object.keys(selection).sort();
    if (keys.join(',') !== 'ga4') {
      invalid('audienceHistory.aws-for-engineers must contain only its GA4 selector');
    }
    result[sourceId] = { ga4: projectAudienceHistoryAnalytics(selection.ga4, sourceId) };
  }
  return result;
}

function projectBuilderArticleViews(value) {
  assertObject(value, 'builderArticleViews');
  if (Object.keys(value).sort().join(',') !== 'observedAt,views') {
    invalid('builderArticleViews must contain only observedAt and views');
  }
  if (typeof value.observedAt !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value.observedAt)) {
    invalid('builderArticleViews observedAt must be a canonical UTC ISO timestamp with milliseconds');
  }
  const observedAt = Date.parse(value.observedAt);
  if (!Number.isFinite(observedAt) || new Date(observedAt).toISOString() !== value.observedAt ||
      observedAt < Date.parse(BUILDER_VIEWS_START_AT) || observedAt > Date.now()) {
    invalid('builderArticleViews observedAt must be real, no earlier than 2026-01-06, and not in the future');
  }
  assertObject(value.views, 'builderArticleViews views');
  if (Object.keys(value.views).sort().join(',') !== 'en,es') {
    invalid('builderArticleViews views must contain only en and es');
  }
  const { en, es } = value.views;
  if (!Number.isSafeInteger(en) || en < 0 || !Number.isSafeInteger(es) || es < 0 ||
      !Number.isSafeInteger(en + es)) {
    invalid('builderArticleViews language totals and their sum must be safe nonnegative integers');
  }
  return { observedAt: value.observedAt, views: { en, es } };
}

function projectBuilderArticleDates(value) {
  if (!Array.isArray(value)) invalid('builderArticleDates must be an array');

  const articleIds = new Set();
  return value.map((record, index) => {
    assertObject(record, `builder article date ${index}`);
    if (Object.keys(record).sort().join(',') !== 'articleId,publishedAt') {
      invalid(`builder article date ${index} must contain only articleId and publishedAt`);
    }
    assertNonEmptyString(record.articleId, `builder article date ${index} articleId`);
    if (!/^\/content\/[^/?#]+$/.test(record.articleId) || /%(?:2f|5c)/i.test(record.articleId)
      || new URL(record.articleId, 'https://builder.aws.com').pathname !== record.articleId) {
      invalid(`builder article date ${index} articleId must be a canonical Builder article ID`);
    }
    if (articleIds.has(record.articleId)) {
      invalid(`duplicate Builder article ID ${record.articleId}`);
    }
    articleIds.add(record.articleId);

    const publishedAt = articlePublicationInstant(record.publishedAt, `builder article date ${index} publishedAt`);
    if (publishedAt > Date.now()) invalid(`builder article date ${index} cannot be future-dated`);
    return { articleId: record.articleId, publishedAt: record.publishedAt };
  });
}

function projectDelivery(value, label, includeMode) {
  if (value === null) return null;
  assertObject(value, `${label} delivery`);
  const hasMode = Object.hasOwn(value, 'mode');
  const expectedKeys = hasMode ? 'earliest,latest,mode' : 'earliest,latest';
  if (Object.keys(value).sort().join(',') !== expectedKeys) {
    invalid(`${label} delivery must contain only earliest, latest, and optional mode`);
  }
  if (!isRealDate(value.earliest) || !isRealDate(value.latest)) {
    invalid(`${label} delivery bounds must be real calendar dates`);
  }
  if (value.earliest > value.latest) invalid(`${label} delivery bounds cannot be reversed`);
  if (hasMode && !['online', 'in-person'].includes(value.mode)) {
    invalid(`${label} delivery mode must be online or in-person`);
  }
  return {
    earliest: value.earliest,
    latest: value.latest,
    ...(includeMode && hasMode ? { mode: value.mode } : {})
  };
}

function projectAudienceReach(value, talks) {
  assertObject(value, 'audienceReach');
  const knownTalkIds = new Set(talks.map((talk) => talk?.id).filter((id) => typeof id === 'string'));
  try {
    return validateAudienceReachSelection(value, { knownTalkIds });
  } catch (error) {
    if (error?.name === 'AudienceReachSelectorError') invalid(error.message.replace(/^Invalid audience reach selector: /, ''));
    throw error;
  }
}

function containsTalkDeliveryEvidence(talks) {
  if (!Array.isArray(talks)) return false;
  return talks.some((record) => record && typeof record === 'object' && !Array.isArray(record) &&
    Array.isArray(record.occurrences) && record.occurrences.some((occurrence) =>
      occurrence && typeof occurrence === 'object' && !Array.isArray(occurrence) &&
      Object.hasOwn(occurrence, 'delivery')));
}

export function buildContentStatsInputs(source) {
  return buildContentStatsProjection(source).input;
}

export function buildContentStatsProjection({ articleConfig, talks, books, articles, videos } = {}) {
  const sourceIds = validateArticleConfig(articleConfig);
  const hasNewsletter = Object.hasOwn(articleConfig, 'newsletter');
  const hasAnalytics = Object.hasOwn(articleConfig, 'analytics');
  const hasSearchConsole = Object.hasOwn(articleConfig, 'searchConsole');
  const hasDirectoryAnalytics = Object.hasOwn(articleConfig, 'directoryAnalytics');
  const hasDirectoryRecordedSince = hasDirectoryAnalytics
    && articleConfig.directoryAnalytics
    && Object.hasOwn(articleConfig.directoryAnalytics, 'recordedSince');
  const hasDirectoryOutboundClicks = hasDirectoryAnalytics
    && articleConfig.directoryAnalytics
    && Object.hasOwn(articleConfig.directoryAnalytics, 'outboundClicks');
  const hasNewsletterEngagements = Object.hasOwn(articleConfig, 'newsletterEngagements');
  const hasNewsletterHistory = Object.hasOwn(articleConfig, 'newsletterEngagementRecordedSince');
  const hasBuilderArticleViews = Object.hasOwn(articleConfig, 'builderArticleViews');
  const hasArticleInventory = articles !== undefined;
  const hasBuilderArticleDates = Object.hasOwn(articleConfig, 'builderArticleDates');
  const hasPersonalAnalytics = Object.hasOwn(articleConfig, 'personalAnalytics');
  const audienceReachSetting = articleConfig.audienceReach;
  if (Object.hasOwn(articleConfig, 'audienceReach') &&
      (!audienceReachSetting || typeof audienceReachSetting !== 'object' || Array.isArray(audienceReachSetting) ||
       !['private', undefined].includes(audienceReachSetting.builderAuthority) ||
       !Object.keys(audienceReachSetting).every(key => ['builderAuthority', 'recordings'].includes(key)))) {
    invalid('audienceReach must contain private builderAuthority and optional historical recordings');
  }
  const hasLegacyAudienceReach = Object.hasOwn(audienceReachSetting ?? {}, 'recordings');
  const catalogHasMeasurementMetadata = Array.isArray(videos) && videos.some(video => video && typeof video === 'object' &&
    (Object.hasOwn(video, 'evidence') || Object.hasOwn(video, 'attribution')));
  if (hasLegacyAudienceReach && catalogHasMeasurementMetadata) {
    invalid('videos.json and historical audienceReach.recordings cannot both select recordings');
  }
  const hasAudienceReach = videos !== undefined || hasLegacyAudienceReach;
  const hasAudienceHistory = Object.hasOwn(articleConfig, 'audienceHistory');
  const hasTalkDelivery = containsTalkDeliveryEvidence(talks);
  const hasDatedInventory = hasBuilderArticleDates || hasTalkDelivery;
  if (hasDatedInventory && !hasArticleInventory) {
    invalid('dated input requires articleInventory');
  }
  if (hasPersonalAnalytics && !hasDatedInventory) {
    invalid('personalAnalytics requires compatible protected input13 evidence');
  }
  if (hasAudienceReach && !hasDatedInventory) {
    invalid('audienceReach requires compatible protected input13 evidence');
  }
  if (hasAudienceReach && hasBuilderArticleViews) {
    invalid('audienceReach private Builder authority cannot be combined with builderArticleViews');
  }
  if (hasAudienceHistory && (!hasAudienceReach || !hasDatedInventory)) {
    invalid('audienceHistory requires compatible protected input14 evidence');
  }
  if (hasNewsletterEngagements && articleConfig.newsletterEngagements !== true) {
    invalid('newsletterEngagements must be the literal true opt-in');
  }
  if (hasAnalytics && !hasNewsletter) invalid('analytics requires the existing newsletter selection');
  if (hasSearchConsole && (!hasNewsletter || !hasAnalytics)) {
    invalid('searchConsole requires the existing newsletter and analytics selections');
  }
  if (sourceIds.has('simple-aws') && !hasNewsletter) {
    invalid('Simple AWS article source requires the existing newsletter selection');
  }

  const newsletter = hasNewsletter ? projectNewsletter(articleConfig.newsletter) : null;
  if (hasNewsletterEngagements && !newsletter) {
    invalid('newsletterEngagements requires the existing English newsletter selection');
  }
  if (hasNewsletterEngagements && newsletter.language !== 'en') {
    invalid('newsletterEngagements requires an English newsletter selection');
  }
  if (hasNewsletterHistory) {
    if (!isRealCalendarDate(articleConfig.newsletterEngagementRecordedSince)) {
      invalid('newsletterEngagementRecordedSince must be a real ISO UTC day');
    }
    if (!hasDatedInventory || !hasNewsletterEngagements) {
      invalid('newsletterEngagementRecordedSince requires input13 and English newsletter engagement');
    }
  }
  if (sourceIds.has('simple-aws') && newsletter.language !== 'en') {
    invalid('Simple AWS article source requires an English newsletter selection');
  }
  const directoryAnalytics = hasDirectoryAnalytics
    ? projectDirectoryAnalytics(articleConfig.directoryAnalytics)
    : null;
  const builderArticleViews = hasBuilderArticleViews
    ? projectBuilderArticleViews(articleConfig.builderArticleViews)
    : null;
  const builderArticleDates = hasDatedInventory
    ? projectBuilderArticleDates(hasBuilderArticleDates ? articleConfig.builderArticleDates : [])
    : null;
  const articleInventory = hasArticleInventory ? projectArticles(articles) : null;
  const personalAnalytics = hasPersonalAnalytics ? projectPersonalAnalytics(articleConfig.personalAnalytics) : null;
  const legacyAudienceReach = hasLegacyAudienceReach ? projectAudienceReach(articleConfig.audienceReach, talks) : null;
  const audienceHistory = hasAudienceHistory
    ? projectAudienceHistory(articleConfig.audienceHistory, sourceIds, hasNewsletter)
    : null;
  const courses = hasAudienceHistory ? projectCourses(HISTORICAL_COURSES) : null;

  const projectedTalks = projectTalks(talks, hasDatedInventory, hasAudienceReach, hasAudienceHistory);
  // Historical revisions predate video selections. Never reconstruct a missing modern catalog.
  if (videos === undefined && talks.some(talk => Object.hasOwn(talk, 'videoId'))) {
    invalid('missing videos.json for selected videos');
  }
  const videosById = videos === undefined ? undefined : resolveVideos(talks, videos);
  const knownTalkIds = new Set(talks.map(talk => talk?.id).filter(id => typeof id === 'string'));
  const audienceReach = legacyAudienceReach ?? (videosById
    ? audienceReachSelectionFromVideos(videosById, knownTalkIds)
    : null);
  if (videosById && legacyAudienceReach) checkMeasuredVideos(videosById, legacyAudienceReach.recordings);
  const publications = [];
  for (const [videoId, video] of videosById ?? []) {
    if (video.publication) publications.push({ videoId, title: video.title, language: video.language });
  }
  if (publications.length && !hasAudienceHistory) invalid('video publications require protected input version 15');

  const input = {
    schemaVersion: hasAudienceHistory ? 15
      : hasAudienceReach ? 14
      : hasDatedInventory ? 13
      : hasArticleInventory ? 12
      : hasBuilderArticleViews ? 11
      : hasNewsletterEngagements ? 10
      : hasDirectoryRecordedSince ? 9
      : hasDirectoryOutboundClicks ? 8
        : hasDirectoryAnalytics ? 7
          : hasSearchConsole ? 6
            : hasAnalytics ? 5
              : hasNewsletter ? 4 : 3,
    definitionVersion: 1,
    sources: structuredClone(articleConfig.sources),
    curated: {
      talks: projectedTalks,
      books: projectBooks(books),
      ...(courses ? { courses } : {}),
      ...(publications.length ? { videos: publications } : {})
    },
    ...(newsletter ? { newsletter } : {}),
    ...(hasNewsletterEngagements ? { newsletterEngagements: true } : {}),
    ...(hasNewsletterHistory ? { newsletterEngagementRecordedSince: articleConfig.newsletterEngagementRecordedSince } : {}),
    ...(hasAnalytics ? { analytics: projectAnalytics(articleConfig.analytics) } : {}),
    ...(hasSearchConsole ? {
      searchConsole: projectSearchConsole(articleConfig.searchConsole, hasDatedInventory)
    } : {}),
    ...(directoryAnalytics ? { directoryAnalytics } : {}),
    ...(builderArticleViews ? { builderArticleViews } : {}),
    ...(articleInventory ? { articleInventory } : {}),
    ...(builderArticleDates ? { builderArticleDates } : {}),
    ...(personalAnalytics ? { personalAnalytics } : {}),
    ...(audienceReach ? { audienceReach } : {}),
    ...(audienceHistory ? { audienceHistory } : {})
  };
  return { input, videosById };
}

function readJson(relativePath) {
  return JSON.parse(readFileSync(new URL(relativePath, import.meta.url), 'utf8'));
}

function buildFromMaintainedContent() {
  return buildContentStatsInputs({
    articleConfig: readJson('../public/_content-stats/inputs.json'),
    talks: readJson('../src/content/talks.json'),
    videos: readJson('../src/content/videos.json'),
    books: readJson('../src/content/books.json'),
    articles: readJson('../src/content/articles.json')
  });
}

function writeBuiltInputs() {
  const outputPath = fileURLToPath(new URL('../dist/_content-stats/inputs.json', import.meta.url));
  mkdirSync(dirname(outputPath), { recursive: true });
  const body = `${JSON.stringify(buildFromMaintainedContent(), null, 2)}\n`;
  const bytes = Buffer.byteLength(body);
  if (bytes > 4 * 1024 * 1024) invalid(`protected input exceeds the dashboard's 4 MiB limit (${bytes} bytes)`);
  writeFileSync(outputPath, body);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) writeBuiltInputs();
