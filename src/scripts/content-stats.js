const endpointPath = '/content-stats/v1/current.json';
const snapshotRequests = new Map();
const knownKinds = ['articles', 'talks', 'books', 'newsletter'];
const knownViewPeriods = ['7d', '30d', '90d', '12m', 'ytd', 'total'];
const knownSearchPeriods = ['7d', '30d', '90d', '12m', 'ytd'];
const knownDirectoryViewPeriods = ['7d', '30d', '90d', '12m', 'ytd', 'total'];
const knownDirectoryOutboundClickPeriods = ['7d', '30d', '90d', '12m', 'ytd', 'total'];
const knownNewsletterEmailPeriods = ['7d', '30d', '90d', '12m', 'ytd'];
const knownContentReachPeriods = ['total', '7d', '30d', '90d', '12m', 'ytd'];
const knownContentReachLanguages = ['en', 'es', 'all'];
const knownContentReachFormats = ['all', 'articles', 'recordings', 'attendance'];
// Payhip reports one counter per product. The product determines the unit.
const productMetrics = [
  { key: 'books', products: { 'payhip-aws-simple': 'AWS Made Simple and Fun', 'payhip-nodejs': 'Node.js on AWS' } },
  { key: 'course', products: { 'payhip-deploying': 'Deploying on AWS' } },
  { key: 'resources', products: { 'payhip-reading-lists': 'Simple AWS Reading Lists',
    'payhip-jargon': 'Cloud Architecture Jargon Simplified' } }
];
const knownContentReachOrderSources = new Set(productMetrics.flatMap(group => Object.keys(group.products)));
const allowedKeys = {
  document: ['groups', 'schemaVersion'],
  group: ['basis', 'collectedAt', 'counts', 'definitionVersion', 'scopeId', 'sources'],
  articleGroupV2: ['basis', 'collectedAt', 'counts', 'definitionVersion', 'records', 'scopeId', 'sources'],
  articleRecord: ['id', 'title', 'language', 'publishedAt', 'publications'],
  articlePublication: ['sourceId', 'title', 'publishedAt', 'url', 'emailOnly'],
  talksGroupV2: ['basis', 'collectedAt', 'counts', 'definitionVersion', 'occurrences', 'scopeId', 'sources'],
  talkOccurrence: ['delivery', 'language'],
  talkDelivery: ['earliest', 'latest'],
  counts: ['all', 'en', 'es'],
  source: ['id', 'label'],
  newsletterGroup: ['basis', 'collectedAt', 'definitionVersion', 'publication', 'scopeId', 'subscribers'],
  newsletterSentGroup: ['basis', 'collectedAt', 'definitionVersion', 'publication', 'scopeId', 'sent'],
  newsletterEmailGroup: ['definitionVersion', 'records'],
  newsletterEmailOpensRecord: ['basis', 'collectedAt', 'scopeId', 'publication', 'timeZone', 'startDate', 'endDate', 'opens'],
  newsletterEmailVerifiedClicksRecord: ['basis', 'collectedAt', 'scopeId', 'publication', 'timeZone', 'startDate', 'endDate', 'clicks'],
  videosGroupV1: ['definitionVersion', 'observedAt', 'languages'],
  videoLanguages: ['en', 'es', 'unassigned'],
  videoLanguage: ['sessions', 'other', 'events'],
  videoBucket: ['count', 'measured', 'views', 'partial'],
  publication: ['id', 'label', 'language'],
  articleViewsGroup: ['definitionVersion', 'records'],
  articleViewsRecord: ['basis', 'collectedAt', 'scopeId', 'publication', 'timeZone', 'startDate', 'endDate', 'views', 'qualifications'],
  builderArticleViewsV1: ['basis', 'collectedAt', 'definitionVersion', 'scopeId', 'source', 'startDate', 'views'],
  builderArticleViewsV2: ['basis', 'definitionVersion', 'observedAt', 'provenance', 'scopeId', 'source', 'startDate', 'views'],
  builderArticleViews: ['all', 'en', 'es'],
  articleSearchClicksGroup: ['definitionVersion', 'records'],
  articleSearchClicksRecord: ['basis', 'collectedAt', 'scopeId', 'publication', 'timeZone', 'startDate', 'endDate', 'clicks'],
  directoryViewsGroup: ['definitionVersion', 'records'],
  directoryViewsRecord: ['basis', 'collectedAt', 'scopeId', 'publication', 'timeZone', 'startDate', 'endDate', 'views', 'qualifications'],
  directoryOutboundClicksGroup: ['definitionVersion', 'records'],
  directoryOutboundClicksRecord: ['basis', 'collectedAt', 'scopeId', 'publication', 'timeZone', 'startDate', 'endDate', 'clicks', 'qualifications'],
  contentReachGroupV1: ['definitionVersion', 'results'],
  contentReachGroupV2: ['definitionVersion', 'results', 'eventRecordings'],
  contentReachResult: ['format', 'period', 'language', 'unit', 'views', 'coverage', 'interval', 'contributions'],
  contentReachTotalResult: ['format', 'period', 'language', 'unit', 'views', 'coverage', 'contributions'],
  contentReachV2Result: ['format', 'period', 'language', 'unit', 'value', 'coverage', 'interval', 'contributions'],
  contentReachV2TotalResult: ['format', 'period', 'language', 'unit', 'value', 'coverage', 'contributions'],
  contentReachV2ArticleResult: ['format', 'period', 'language', 'unit', 'value', 'views', 'coverage', 'interval', 'contributions'],
  contentReachV2ArticleTotalResult: ['format', 'period', 'language', 'unit', 'value', 'views', 'coverage', 'contributions'],
  contentReachKnownContribution: ['sourceId', 'language', 'views', 'basis', 'observedAt', 'startDate', 'endDate', 'timeZone', 'partial', 'qualifications'],
  contentReachUnknownContribution: ['sourceId', 'language', 'views', 'lastReport'],
  contentReachV2KnownContribution: ['format', 'sourceId', 'language', 'value', 'views', 'basis', 'observedAt', 'startDate', 'endDate', 'timeZone', 'windows', 'partial', 'qualifications'],
  contentReachV2UnknownContribution: ['format', 'sourceId', 'language', 'value', 'views', 'lastReport'],
  contentReachV2OrderContribution: ['format', 'sourceId', 'language', 'value', 'basis', 'observedAt'],
  contentReachV2OrderPeriodContribution: ['format', 'sourceId', 'language', 'value', 'basis', 'observedAt', 'startDate', 'endDate', 'timeZone', 'partial'],
  contentReachLastReport: ['startDate', 'endDate', 'timeZone', 'observedAt'],
  contentReachEventRecording: ['language', 'views', 'coverage', 'observedAt']
};
const supportedArticleSources = new Map([
  ['caylent', 'Caylent'],
  ['builder-center', 'AWS Builder Center'],
  ['simple-aws', 'Simple AWS'],
  ['cloudy-things', 'Cloudy Things'],
  ['donde-aprendo-aws', 'Dónde Aprendo AWS'],
  ['aws-for-engineers', 'AWS for Engineers'],
  ['dev-community', 'DEV Community'],
  ['linkedin-articles', 'LinkedIn'],
  ['spainclouds', 'SpainClouds'],
  ['hackernoon', 'HackerNoon']
]);
const supportedArticleSourceOrder = [...supportedArticleSources.keys()];
const supportedArticleSourceHosts = new Map([
  ['caylent', ['caylent.com']],
  ['builder-center', ['builder.aws.com']],
  ['simple-aws', ['newsletter.simpleaws.dev']],
  ['cloudy-things', ['blog.guilleojeda.com']],
  ['donde-aprendo-aws', ['dondeaprendoaws.com']],
  ['aws-for-engineers', ['awsforengineers.com']],
  ['dev-community', ['dev.to']],
  ['linkedin-articles', ['www.linkedin.com', 'es.linkedin.com']],
  ['spainclouds', ['spainclouds.com', 'www.spainclouds.com']],
  ['hackernoon', ['hackernoon.com']]
]);
const devReservedRouteRoots = new Set([
  'ahoy', 'api', 'admin', 'locale', 'magic_links', 'users', 'follows', 'agent_sessions', 'trending', 'trends',
  'twilio_tokens', 'poll_votes', 'survey', 'user_blocks', 'sidebars', 'profile_preview_cards', 'notifications',
  'internal', 'billboards', 'bb', 'display_ads', 'page', 'mod', 'settings', 'dashboard', 'leadership', 'curation',
  'embed', 'new', 'feed', 'tag', 't', 'top'
]);
const devReservedArticleSlugs = new Set(['admin', 'comments', 'members', 'moderate', 'series', 'settings']);
const devReservedRoutePairs = new Set([
  'r/mobile', 'stories/feed', 'co_author_invitations/candidates', 'tags/suggest', 'tags/bulk',
  'stripe_subscriptions/new', 'videos/new', 'subforems/new', 'credits/new', 'credits/purchase', 'podcasts/new',
  'user_subscriptions/subscribed', 'search/tags', 'search/usernames', 'search/feed_content', 'search/reactions',
  'followings/users', 'followings/tags', 'followings/organizations',
  'followings/podcasts', 'onboarding/tags', 'onboarding/users_and_organizations', 'onboarding/newsletter',
  'email_subscriptions/unsubscribe', 'async_info/base_data', 'async_info/navigation_links', 'auth_pass/iframe',
  'appeal/success', 'lead_submissions/check', 'p/welcome', 'p/editor_guide', 'p/publishing_from_rss_guide',
  'p/markdown_basics', 'readinglist/archive', 'following/latest', 'following/latest_less_filtered'
]);
const supportedCuratedSource = { id: 'website-inventory', label: 'Website inventory' };
const supportedNewsletter = { id: 'simple-aws', label: 'Simple AWS' };
const supportedEnglishNewsletter = { ...supportedNewsletter, language: 'en' };
const supportedBuilderArticleViewsSource = { id: 'builder-center', label: 'AWS Builder Center' };
const supportedDirectoryPublication = { id: 'donde-aprendo-aws', label: 'Dónde Aprendo AWS', language: 'es' };
function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hasOnlyKeys(value, keys) {
  return isRecord(value)
    && Object.keys(value).length === keys.length
    && keys.every((key) => Object.hasOwn(value, key));
}

function hasAllowedKeys(value, keys) {
  return isRecord(value) && Object.keys(value).every((key) => keys.includes(key));
}

function isSupportedTimestamp(value) {
  if (typeof value !== 'string') return false;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString() === value;
}

function isSupportedScope(value) {
  return typeof value === 'string'
    && value.length > 0
    && value.length <= 256
    && value.trim() === value
    && !/[\u0000-\u001f\u007f]/.test(value);
}

function isNonnegativeCount(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function validateVideoBucket(value) {
  if (!hasAllowedKeys(value, allowedKeys.videoBucket)
    || !isNonnegativeCount(value.count)
    || !isNonnegativeCount(value.measured)
    || value.measured > value.count
    || (Object.hasOwn(value, 'partial') && (value.partial !== true || value.measured === 0))) return false;

  if (value.measured > 0) return isNonnegativeCount(value.views);
  if (value.count > 0) return value.views === null;
  return value.views === 0;
}

function validateVideosGroup(value) {
  if (!hasOnlyKeys(value, allowedKeys.videosGroupV1)
    || value.definitionVersion !== 1
    || !(value.observedAt === null || isSupportedTimestamp(value.observedAt))
    || !hasOnlyKeys(value.languages, allowedKeys.videoLanguages)) return null;

  let totalCount = 0;
  let totalMeasured = 0;
  let totalViews = 0;
  for (const language of allowedKeys.videoLanguages) {
    const buckets = value.languages[language];
    if (!hasOnlyKeys(buckets, allowedKeys.videoLanguage)) return null;
    for (const bucketName of allowedKeys.videoLanguage) {
      const bucket = buckets[bucketName];
      if (!validateVideoBucket(bucket)) return null;
      totalCount += bucket.count;
      totalMeasured += bucket.measured;
      totalViews += bucket.views ?? 0;
    }
  }

  if (!isNonnegativeCount(totalCount) || !isNonnegativeCount(totalViews)
    || (value.observedAt === null) !== (totalMeasured === 0)) return null;
  return value;
}

function isSha256(value) {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
}

function isRealDateOnly(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function canonicalTimeZone(value) {
  if (typeof value !== 'string' || value.length === 0) return null;
  try {
    const resolved = new Intl.DateTimeFormat('en', { timeZone: value }).resolvedOptions().timeZone;
    return /^[+-]/.test(resolved) ? null : resolved;
  } catch {
    return null;
  }
}

function isSupportedTimeZone(value) {
  return canonicalTimeZone(value) !== null;
}

function hasSources(group, kind, allowArticleCoverageSubset = false) {
  const { sources } = group;
  if (!Array.isArray(sources) || sources.length === 0) return false;

  const ids = new Set();
  for (const source of sources) {
    if (!hasOnlyKeys(source, allowedKeys.source)
      || typeof source.id !== 'string'
      || ids.has(source.id)) return false;
    ids.add(source.id);

    if (kind === 'articles') {
      if (supportedArticleSources.get(source.id) !== source.label) return false;
    } else if (source.id !== supportedCuratedSource.id || source.label !== supportedCuratedSource.label) {
      return false;
    }
  }

  if (kind === 'articles') {
    const sourceIds = sources.map((source) => source.id);
    if (!allowArticleCoverageSubset
      && (sourceIds[0] !== 'caylent' || (sourceIds.length > 1 && sourceIds[1] !== 'builder-center'))) return false;
    let previousIndex = -1;
    for (const id of sourceIds) {
      const index = supportedArticleSourceOrder.indexOf(id);
      if (index <= previousIndex) return false;
      previousIndex = index;
    }
    return true;
  }
  return sources.length === 1 && ids.has(supportedCuratedSource.id);
}

function normalizeArticleTitle(title) {
  if (typeof title !== 'string') return '';
  return title.normalize('NFC').replace(/[\s\p{White_Space}]+/gu, ' ').trim().toLowerCase();
}

function articleDateInstant(value) {
  if (isRealDateOnly(value)) {
    const milliseconds = Date.parse(`${value}T00:00:00.000Z`);
    return Number.isFinite(milliseconds)
      ? { seconds: milliseconds / 1000, fraction: '' }
      : null;
  }
  if (typeof value !== 'string') return null;
  const match = value.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:\d{2})$/);
  if (!match || !isRealDateOnly(match[1])) return null;
  const [, date, hours, minutes, seconds, fraction = '', zone] = match;
  if (Number(hours) > 23 || Number(minutes) > 59 || Number(seconds) > 59) return null;
  if (zone !== 'Z') {
    const offset = zone.match(/^[+-](\d{2}):(\d{2})$/);
    const offsetHours = Number(offset[1]);
    const offsetMinutes = Number(offset[2]);
    if (offsetHours > 14 || offsetMinutes > 59 || (offsetHours === 14 && offsetMinutes !== 0)) return null;
  }

  const milliseconds = Date.parse(`${date}T${hours}:${minutes}:${seconds}${zone}`);
  return Number.isFinite(milliseconds)
    ? { seconds: milliseconds / 1000, fraction: fraction.replace(/0+$/, '') }
    : null;
}

function compareArticleDateInstants(left, right) {
  if (left.seconds !== right.seconds) return left.seconds < right.seconds ? -1 : 1;
  const precision = Math.max(left.fraction.length, right.fraction.length);
  for (let index = 0; index < precision; index += 1) {
    const leftDigit = left.fraction.charCodeAt(index) || 48;
    const rightDigit = right.fraction.charCodeAt(index) || 48;
    if (leftDigit !== rightDigit) return leftDigit < rightDigit ? -1 : 1;
  }
  return 0;
}

function compareArticlePublicationDates(left, right) {
  const leftInstant = articleDateInstant(left);
  const rightInstant = articleDateInstant(right);
  const instantOrder = compareArticleDateInstants(leftInstant, rightInstant);
  if (instantOrder !== 0) return instantOrder;
  return left < right ? -1 : left > right ? 1 : 0;
}

function isPublicArticlePath(sourceId, pathname) {
  if (sourceId === 'caylent') return /^\/blog\/.+/.test(pathname);
  if (sourceId === 'builder-center') return /^\/content\/[^/]+\/.+/.test(pathname);
  if (sourceId === 'simple-aws') return /^\/p\/[^/]+$/.test(pathname);
  if (sourceId === 'cloudy-things') {
    return /^\/[^/]+$/.test(pathname) && !['/archive', '/rss.xml', '/sitemap.xml', '/recommendations'].includes(pathname);
  }
  if (sourceId === 'donde-aprendo-aws' || sourceId === 'aws-for-engineers') return /^\/blog\/[^/]+$/.test(pathname);
  if (sourceId === 'dev-community') {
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
        devReservedRouteRoots.has(username) || devReservedArticleSlugs.has(slug) ||
        devReservedRoutePairs.has(`${username}/${slug}`)) {
      return false;
    }
    return !(username === 'a' && /^[0-9a-pA-P]+$/.test(slug));
  }
  if (sourceId === 'linkedin-articles') return /^\/pulse\/.+/.test(pathname);
  if (sourceId === 'spainclouds') return /^\/blog\/.+/.test(pathname);
  if (sourceId === 'hackernoon') return /^\/.+/.test(pathname);
  return false;
}

function isPublicArticleUrl(sourceId, value) {
  if (typeof value !== 'string' || value === '' || value.trim() !== value) return false;
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    return false;
  }
  const hosts = supportedArticleSourceHosts.get(sourceId);
  const pathname = parsed.pathname.replace(/\/+$/, '');
  return Array.isArray(hosts)
    && parsed.protocol === 'https:'
    && hosts.includes(parsed.hostname.toLowerCase())
    && parsed.username === ''
    && parsed.password === ''
    && parsed.port === ''
    && parsed.search === ''
    && parsed.hash === ''
    && pathname !== ''
    && !pathname.includes('//')
    && !/%(?:2f|5c)/i.test(pathname)
    && isPublicArticlePath(sourceId, pathname);
}

function validateArticlePublication(value, coverageSourceIds, collectedAt, identity) {
  if (!hasOnlyKeys(value, allowedKeys.articlePublication)
    || !supportedArticleSources.has(value.sourceId)
    || !coverageSourceIds.has(value.sourceId)
    || typeof value.title !== 'string'
    || normalizeArticleTitle(value.title) === ''
    || normalizeArticleTitle(value.title) !== identity
    || !(value.publishedAt === null || articleDateInstant(value.publishedAt) !== null)
    || (value.publishedAt !== null
      && compareArticleDateInstants(articleDateInstant(value.publishedAt), articleDateInstant(collectedAt)) > 0)
    || typeof value.emailOnly !== 'boolean') return false;

  if (value.sourceId === 'simple-aws') {
    if (value.emailOnly) return value.url === null;
    return value.url === null || isPublicArticleUrl(value.sourceId, value.url);
  }
  return value.emailOnly === false && isPublicArticleUrl(value.sourceId, value.url);
}

function validateArticleGroupV2(value) {
  if (!hasOnlyKeys(value, allowedKeys.articleGroupV2)
    || value.definitionVersion !== 2
    || value.basis !== 'cumulative'
    || !isSupportedTimestamp(value.collectedAt)
    || !isSupportedScope(value.scopeId)
    || !hasSources(value, 'articles', true)
    || !hasOnlyKeys(value.counts, allowedKeys.counts)
    || !isNonnegativeCount(value.counts.all)
    || !isNonnegativeCount(value.counts.en)
    || !isNonnegativeCount(value.counts.es)
    || value.counts.all !== value.counts.en + value.counts.es
    || !Array.isArray(value.records)) return null;

  const coverageSourceIds = new Set(value.sources.map(({ id }) => id));
  const recordIds = new Set();
  const articleIdentities = new Set();
  const counts = { all: value.records.length, en: 0, es: 0 };

  for (const record of value.records) {
    if (!hasOnlyKeys(record, allowedKeys.articleRecord)
      || !isSha256(record.id)
      || recordIds.has(record.id)
      || typeof record.title !== 'string'
      || normalizeArticleTitle(record.title) === ''
      || !['en', 'es'].includes(record.language)
      || !(record.publishedAt === null || articleDateInstant(record.publishedAt) !== null)
      || !Array.isArray(record.publications)
      || record.publications.length === 0) return null;

    const identity = normalizeArticleTitle(record.title);
    const articleIdentity = JSON.stringify([identity, record.language]);
    if (articleIdentities.has(articleIdentity)) return null;

    const uniquePublications = new Set();
    const publicationDates = [];
    for (const publication of record.publications) {
      if (!validateArticlePublication(publication, coverageSourceIds, value.collectedAt, identity)) return null;
      const publicationIdentity = JSON.stringify([
        publication.sourceId,
        publication.title,
        publication.publishedAt,
        publication.url,
        publication.emailOnly
      ]);
      if (uniquePublications.has(publicationIdentity)) return null;
      uniquePublications.add(publicationIdentity);
      if (publication.publishedAt !== null) publicationDates.push(publication.publishedAt);
    }

    const oldestPublicationDate = publicationDates.sort(compareArticlePublicationDates)[0] ?? null;
    if (record.publishedAt !== oldestPublicationDate) return null;
    recordIds.add(record.id);
    articleIdentities.add(articleIdentity);
    counts[record.language] += 1;
  }

  if (value.counts.all !== counts.all || value.counts.en !== counts.en || value.counts.es !== counts.es) return null;
  return value;
}

function validateTalksGroupV2(value) {
  if (!hasOnlyKeys(value, allowedKeys.talksGroupV2)
    || value.definitionVersion !== 2
    || value.basis !== 'cumulative'
    || !isSupportedTimestamp(value.collectedAt)
    || !isSupportedScope(value.scopeId)
    || !hasSources(value, 'talks')
    || !hasOnlyKeys(value.counts, allowedKeys.counts)
    || !isNonnegativeCount(value.counts.all)
    || !isNonnegativeCount(value.counts.en)
    || !isNonnegativeCount(value.counts.es)
    || !Array.isArray(value.occurrences)) return null;

  const counts = { all: value.occurrences.length, en: 0, es: 0 };
  const deliveryCutoff = dateInTimeZone(value.collectedAt, 'America/Argentina/Cordoba');
  for (const occurrence of value.occurrences) {
    if (!hasOnlyKeys(occurrence, allowedKeys.talkOccurrence)
      || !['en', 'es'].includes(occurrence.language)) return null;

    if (occurrence.delivery !== null) {
      if (!hasOnlyKeys(occurrence.delivery, allowedKeys.talkDelivery)
        || !isRealDateOnly(occurrence.delivery.earliest)
        || !isRealDateOnly(occurrence.delivery.latest)
        || occurrence.delivery.earliest > occurrence.delivery.latest
        || occurrence.delivery.earliest > deliveryCutoff) return null;
    }
    counts[occurrence.language] += 1;
  }

  if (value.counts.all !== counts.all || value.counts.en !== counts.en || value.counts.es !== counts.es) return null;
  return value;
}

function validateGroup(value, kind) {
  if (kind === 'articles' && value?.definitionVersion === 2) return validateArticleGroupV2(value);
  if (kind === 'talks' && value?.definitionVersion === 2) return validateTalksGroupV2(value);

  if (kind === 'newsletter') {
    if (!hasOnlyKeys(value, allowedKeys.newsletterGroup)
      || value.definitionVersion !== 1
      || value.basis !== 'current'
      || !isSupportedTimestamp(value.collectedAt)
      || !isSha256(value.scopeId)
      || !hasOnlyKeys(value.publication, allowedKeys.publication)
      || value.publication.id !== supportedNewsletter.id
      || value.publication.label !== supportedNewsletter.label
      || !['en', 'es'].includes(value.publication.language)
      || !isNonnegativeCount(value.subscribers)) return null;

    return value;
  }

  if (!hasOnlyKeys(value, allowedKeys.group)
    || value.definitionVersion !== 1
    || value.basis !== 'cumulative'
    || !isSupportedTimestamp(value.collectedAt)
    || !isSupportedScope(value.scopeId)
    || !hasSources(value, kind)) return null;

  const { counts } = value;
  if (!hasOnlyKeys(counts, allowedKeys.counts)
    || !isNonnegativeCount(counts.all)
    || !isNonnegativeCount(counts.en)
    || !isNonnegativeCount(counts.es)
    || counts.all !== counts.en + counts.es) return null;

  return value;
}

function validateNewsletterSentGroup(value) {
  if (!hasOnlyKeys(value, allowedKeys.newsletterSentGroup)
    || value.definitionVersion !== 1
    || value.basis !== 'cumulative'
    || !isSupportedTimestamp(value.collectedAt)
    || !isSha256(value.scopeId)
    || !hasOnlyKeys(value.publication, allowedKeys.publication)
    || value.publication.id !== supportedNewsletter.id
    || value.publication.label !== supportedNewsletter.label
    || value.publication.language !== 'en'
    || !isNonnegativeCount(value.sent)) return null;

  return value;
}

function validateBuilderArticleViews(value) {
  const isHistorical = hasOnlyKeys(value, allowedKeys.builderArticleViewsV1);
  const isManual = hasOnlyKeys(value, allowedKeys.builderArticleViewsV2);
  if ((!isHistorical && !isManual)
    || value.basis !== 'recorded-total'
    || (isHistorical && (value.definitionVersion !== 1 || !isSupportedTimestamp(value.collectedAt)))
    || (isManual && (value.definitionVersion !== 2
      || value.provenance !== 'manual'
      || !isSupportedTimestamp(value.observedAt)
      || Date.parse(value.observedAt) < Date.parse('2026-01-06T00:00:00.000Z')))
    || !isSha256(value.scopeId)
    || !hasOnlyKeys(value.source, allowedKeys.source)
    || value.source.id !== supportedBuilderArticleViewsSource.id
    || value.source.label !== supportedBuilderArticleViewsSource.label
    || value.startDate !== '2026-01-06'
    || !hasOnlyKeys(value.views, allowedKeys.builderArticleViews)
    || !isNonnegativeCount(value.views.all)
    || !isNonnegativeCount(value.views.en)
    || !isNonnegativeCount(value.views.es)
    || !Number.isSafeInteger(value.views.en + value.views.es)
    || value.views.all !== value.views.en + value.views.es) return null;

  return value;
}

function validateArticleViewsRecord(value, period) {
  const expectedBasis = period === 'total' ? 'recorded-total' : 'period';
  if (!hasOnlyKeys(value, allowedKeys.articleViewsRecord)
    || value.basis !== expectedBasis
    || !isSupportedTimestamp(value.collectedAt)
    || !isSha256(value.scopeId)
    || !hasOnlyKeys(value.publication, allowedKeys.publication)
    || value.publication.id !== supportedNewsletter.id
    || value.publication.label !== supportedNewsletter.label
    || value.publication.language !== 'en'
    || !isSupportedTimeZone(value.timeZone)
    || !isRealDateOnly(value.startDate)
    || !isRealDateOnly(value.endDate)
    || value.startDate > value.endDate
    || !isNonnegativeCount(value.views)
    || !Array.isArray(value.qualifications)
    || value.qualifications.some((qualification) => !['sampled', 'thresholding', 'other-row'].includes(qualification))
    || new Set(value.qualifications).size !== value.qualifications.length) return null;

  return value;
}

function validateArticleViews(value) {
  if (!hasOnlyKeys(value, allowedKeys.articleViewsGroup)
    || value.definitionVersion !== 1
    || !isRecord(value.records)
    || !hasAllowedKeys(value.records, knownViewPeriods)) return null;

  return Object.fromEntries(knownViewPeriods.map((period) => [
    period,
    Object.hasOwn(value.records, period) ? validateArticleViewsRecord(value.records[period], period) : null
  ]));
}

function validateArticleSearchClicksRecord(value, expectedBasis = 'period') {
  if (!hasOnlyKeys(value, allowedKeys.articleSearchClicksRecord)
    || value.basis !== expectedBasis
    || !isSupportedTimestamp(value.collectedAt)
    || !isSha256(value.scopeId)
    || !hasOnlyKeys(value.publication, allowedKeys.publication)
    || value.publication.id !== supportedNewsletter.id
    || value.publication.label !== supportedNewsletter.label
    || value.publication.language !== 'en'
    || value.timeZone !== 'America/Los_Angeles'
    || !isRealDateOnly(value.startDate)
    || !isRealDateOnly(value.endDate)
    || value.startDate > value.endDate
    || !isNonnegativeCount(value.clicks)) return null;

  if (expectedBasis === 'available-history') {
    const queryDay = dateOnlyToUtc(dateInTimeZone(value.collectedAt, value.timeZone));
    if (!queryDay || value.endDate !== utcDateOnly(addUtcDays(queryDay, -3))
      || value.startDate < utcDateOnly(addUtcMonths(queryDay, -16))) return null;
  }
  return value;
}

function validateArticleSearchClicks(value) {
  if (!hasOnlyKeys(value, allowedKeys.articleSearchClicksGroup)
    || ![1, 2].includes(value.definitionVersion)
    || !isRecord(value.records)) return null;

  const periods = value.definitionVersion === 2 ? [...knownSearchPeriods, 'total'] : knownSearchPeriods;
  if (!hasAllowedKeys(value.records, periods)) return null;
  return Object.fromEntries(periods.map((period) => [
    period,
    Object.hasOwn(value.records, period)
      ? validateArticleSearchClicksRecord(value.records[period], period === 'total' ? 'available-history' : 'period')
      : null
  ]));
}

function validateDirectoryViewsRecord(value, period) {
  const expectedBasis = period === 'total' ? 'recorded-total' : 'period';
  if (!hasOnlyKeys(value, allowedKeys.directoryViewsRecord)
    || value.basis !== expectedBasis
    || !isSupportedTimestamp(value.collectedAt)
    || !isSha256(value.scopeId)
    || !hasOnlyKeys(value.publication, allowedKeys.publication)
    || value.publication.id !== supportedDirectoryPublication.id
    || value.publication.label !== supportedDirectoryPublication.label
    || value.publication.language !== supportedDirectoryPublication.language
    || !isSupportedTimeZone(value.timeZone)
    || !isRealDateOnly(value.startDate)
    || !isRealDateOnly(value.endDate)
    || value.startDate > value.endDate
    || !isNonnegativeCount(value.views)
    || !Array.isArray(value.qualifications)
    || value.qualifications.some((qualification) => !['sampled', 'thresholding', 'other-row'].includes(qualification))
    || new Set(value.qualifications).size !== value.qualifications.length) return null;

  return value;
}

function validateDirectoryViews(value) {
  if (!hasOnlyKeys(value, allowedKeys.directoryViewsGroup)
    || value.definitionVersion !== 1
    || !isRecord(value.records)
    || !hasAllowedKeys(value.records, knownDirectoryViewPeriods)) return null;

  return Object.fromEntries(knownDirectoryViewPeriods.map((period) => [
    period,
    Object.hasOwn(value.records, period) ? validateDirectoryViewsRecord(value.records[period], period) : null
  ]));
}

function validateDirectoryOutboundClicksRecord(value, period) {
  const expectedBasis = period === 'total' ? 'recorded-total' : 'period';
  if (!hasOnlyKeys(value, allowedKeys.directoryOutboundClicksRecord)
    || value.basis !== expectedBasis
    || !isSupportedTimestamp(value.collectedAt)
    || !isSha256(value.scopeId)
    || !hasOnlyKeys(value.publication, allowedKeys.publication)
    || value.publication.id !== supportedDirectoryPublication.id
    || value.publication.label !== supportedDirectoryPublication.label
    || value.publication.language !== supportedDirectoryPublication.language
    || !isSupportedTimeZone(value.timeZone)
    || !isRealDateOnly(value.startDate)
    || !isRealDateOnly(value.endDate)
    || value.startDate > value.endDate
    || !isNonnegativeCount(value.clicks)
    || !Array.isArray(value.qualifications)
    || value.qualifications.some((qualification) => !['sampled', 'thresholding', 'other-row'].includes(qualification))
    || new Set(value.qualifications).size !== value.qualifications.length) return null;

  return value;
}

function validateDirectoryOutboundClicks(value) {
  if (!hasOnlyKeys(value, allowedKeys.directoryOutboundClicksGroup)
    || value.definitionVersion !== 1
    || !isRecord(value.records)
    || !hasAllowedKeys(value.records, knownDirectoryOutboundClickPeriods)) return null;

  return Object.fromEntries(knownDirectoryOutboundClickPeriods.map((period) => [
    period,
    Object.hasOwn(value.records, period) ? validateDirectoryOutboundClicksRecord(value.records[period], period) : null
  ]));
}

function validateNewsletterEmailRecord(value, metric, expectedBasis = 'period') {
  const keys = metric === 'opens'
    ? allowedKeys.newsletterEmailOpensRecord
    : allowedKeys.newsletterEmailVerifiedClicksRecord;
  if (!hasOnlyKeys(value, keys)
    || value.basis !== expectedBasis
    || !isSupportedTimestamp(value.collectedAt)
    || !isSha256(value.scopeId)
    || !hasOnlyKeys(value.publication, allowedKeys.publication)
    || value.publication.id !== supportedNewsletter.id
    || value.publication.label !== supportedNewsletter.label
    || value.publication.language !== 'en'
    || value.timeZone !== 'UTC'
    || !isRealDateOnly(value.startDate)
    || !isRealDateOnly(value.endDate)
    || value.startDate > value.endDate
    || !isNonnegativeCount(value[metric])) return null;

  if (expectedBasis === 'reported-history') {
    const queryDay = dateInTimeZone(value.collectedAt, 'UTC');
    const queryDate = dateOnlyToUtc(queryDay);
    if (!queryDate || value.endDate !== utcDateOnly(addUtcDays(queryDate, -3))) return null;
  }

  return value;
}

function validateNewsletterEmailFamily(value, metric) {
  if (!hasOnlyKeys(value, allowedKeys.newsletterEmailGroup)
    || ![1, 2].includes(value.definitionVersion)
    || !isRecord(value.records)
    || !hasAllowedKeys(value.records, value.definitionVersion === 2
      ? [...knownNewsletterEmailPeriods, 'total']
      : knownNewsletterEmailPeriods)) return null;

  const periods = value.definitionVersion === 2
    ? [...knownNewsletterEmailPeriods, 'total']
    : knownNewsletterEmailPeriods;

  const records = Object.fromEntries(periods.map((period) => [
    period,
    Object.hasOwn(value.records, period)
      ? validateNewsletterEmailRecord(value.records[period], metric, period === 'total' ? 'reported-history' : 'period')
      : null
  ]));
  Object.defineProperty(records, 'definitionVersion', { value: value.definitionVersion, enumerable: false });
  return Object.values(records).some(Boolean) || value.definitionVersion === 2 ? records : null;
}

function contentReachContributionSignature(contribution) {
  const stableJson = (value) => {
    if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
    if (isRecord(value)) {
      return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`;
    }
    return JSON.stringify(value);
  };
  return stableJson(contribution);
}

function validateContentReachLastReport(value) {
  return hasOnlyKeys(value, allowedKeys.contentReachLastReport)
    && isRealDateOnly(value.startDate)
    && isRealDateOnly(value.endDate)
    && value.startDate <= value.endDate
    && isSupportedTimeZone(value.timeZone)
    && isSupportedTimestamp(value.observedAt);
}

function validateContentReachContribution(value, period, language, interval) {
  if (!isRecord(value)
    || !hasAllowedKeys(value, value.views === null
      ? allowedKeys.contentReachUnknownContribution
      : allowedKeys.contentReachKnownContribution)
    || !supportedArticleSources.has(value.sourceId)
    || !['en', 'es'].includes(value.language)
    || !(value.views === null || isNonnegativeCount(value.views))) return null;
  if (language !== 'all' && value.language !== language) return null;

  if (value.views === null) {
    if (Object.hasOwn(value, 'lastReport') && !validateContentReachLastReport(value.lastReport)) return null;
    return value;
  }

  const expectedBases = period === 'total'
    ? ['recorded-total', 'cumulative', 'manual']
    : ['period'];
  if (!expectedBases.includes(value.basis)
    || !isSupportedTimestamp(value.observedAt)
    || (Object.hasOwn(value, 'partial') && typeof value.partial !== 'boolean')
    || (Object.hasOwn(value, 'qualifications')
      && (!Array.isArray(value.qualifications)
        || value.qualifications.some((qualification) => !['sampled', 'thresholding', 'other-row'].includes(qualification))
        || new Set(value.qualifications).size !== value.qualifications.length))) return null;

  const hasStartDate = Object.hasOwn(value, 'startDate');
  const hasEndDate = Object.hasOwn(value, 'endDate');
  const hasTimeZone = Object.hasOwn(value, 'timeZone');
  if (period !== 'total' && (!hasStartDate || !hasEndDate || !hasTimeZone)) return null;
  if (value.basis === 'period' || value.basis === 'recorded-total') {
    if (!hasStartDate || !hasEndDate || !hasTimeZone) return null;
  } else if (value.basis === 'manual') {
    if (!hasStartDate || hasEndDate || hasTimeZone) return null;
  } else if (hasStartDate || hasEndDate || hasTimeZone) {
    return null;
  }
  if (value.basis !== 'manual'
    && (hasStartDate !== hasEndDate || hasTimeZone !== (hasStartDate && hasEndDate))) return null;
  if (value.basis === 'manual' && !isRealDateOnly(value.startDate)) return null;
  if (value.basis !== 'manual' && hasStartDate
    && (!isRealDateOnly(value.startDate)
      || !isRealDateOnly(value.endDate)
      || value.startDate > value.endDate
      || !isSupportedTimeZone(value.timeZone))) return null;

  const qualifications = value.qualifications ?? [];
  const hasQualification = qualifications.length > 0;
  if ((hasQualification && value.partial !== true) || (value.partial === false && hasQualification)) return null;
  if (period !== 'total') {
    if (!interval || value.basis !== 'period'
      || value.startDate < interval.startDate
      || value.endDate > interval.endDate) return null;
    const isSubinterval = value.startDate !== interval.startDate || value.endDate !== interval.endDate;
    if (isSubinterval && value.partial !== true) return null;
  }
  return value;
}

function validateContentReachInterval(value, period) {
  return hasOnlyKeys(value, ['startDate', 'endDate'])
    && isRealDateOnly(value.startDate)
    && isRealDateOnly(value.endDate)
    && value.startDate === calendarPeriodStart(value.endDate, period);
}

function validateContentReachResult(value, period, language) {
  const keys = period === 'total'
    ? allowedKeys.contentReachTotalResult
    : allowedKeys.contentReachResult;
  if (!hasOnlyKeys(value, keys)
    || value.format !== 'articles'
    || value.period !== period
    || value.language !== language
    || value.unit !== 'views'
    || !(value.views === null || isNonnegativeCount(value.views))
    || !['complete', 'partial', 'unavailable'].includes(value.coverage)
    || !Array.isArray(value.contributions)) return null;

  if (period === 'total') {
    if (Object.hasOwn(value, 'interval')) return null;
  } else {
    if (value.interval === null) {
      if (period !== 'ytd' || value.coverage !== 'unavailable' || value.views !== null) return null;
    } else if (!validateContentReachInterval(value.interval, period)) {
      return null;
    }
  }

  const identities = new Set();
  let subtotal = 0;
  let knownCount = 0;
  let hasPartialContribution = false;
  for (const contribution of value.contributions) {
    const validated = validateContentReachContribution(
      contribution,
      period,
      language,
      value.interval
    );
    if (!validated) return null;
    const identity = `${validated.sourceId}/${validated.language}`;
    if (identities.has(identity)) return null;
    identities.add(identity);
    if (validated.views !== null) {
      if (subtotal > Number.MAX_SAFE_INTEGER - validated.views) return null;
      subtotal += validated.views;
      knownCount += 1;
      hasPartialContribution ||= validated.partial === true;
    }
  }

  const expectedCoverage = knownCount === 0
    ? 'unavailable'
    : (knownCount === value.contributions.length && !hasPartialContribution ? 'complete' : 'partial');
  const expectedViews = knownCount === 0 ? null : subtotal;
  if (value.coverage !== expectedCoverage || value.views !== expectedViews) return null;
  return value;
}

const contentReachV2SourceFormats = Object.freeze({
  articles: supportedArticleSources,
  recordings: new Map([['youtube', 'YouTube'], ['instagram', 'Instagram'], ['tiktok', 'TikTok']]),
  attendance: new Map([['talk-attendance', 'Talk attendance']]),
  orders: knownContentReachOrderSources
});
const contentReachV2Units = Object.freeze({
  articles: 'views',
  recordings: 'views',
  attendance: 'attendances',
  all: 'views-and-attendances'
});
const contentReachV2OrdersUnit = 'orders';
const contentReachV2AllOrdersUnit = 'views-attendances-and-orders';

function validateContentReachV2LastReport(value) {
  return validateContentReachLastReport(value);
}

function validateContentReachWindows(value) {
  if (!Array.isArray(value) || value.length === 0) return false;
  const seen = new Set();
  for (const window of value) {
    if (!hasOnlyKeys(window, ['startDate', 'endDate', 'timeZone'])
      || !isRealDateOnly(window.startDate)
      || !isRealDateOnly(window.endDate)
      || window.startDate > window.endDate
      || !isSupportedTimeZone(window.timeZone)) return false;
    const identity = `${window.startDate}/${window.endDate}/${window.timeZone}`;
    if (seen.has(identity)) return false;
    seen.add(identity);
  }
  return true;
}

function contentReachWindowsCoverInterval(windows, interval) {
  if (!validateContentReachWindows(windows) || !interval
    || new Set(windows.map(({ timeZone }) => canonicalTimeZone(timeZone))).size > 1) return false;
  let nextDate = interval.startDate;
  for (const window of windows.slice().sort((left, right) =>
    left.startDate.localeCompare(right.startDate) || left.endDate.localeCompare(right.endDate) ||
    left.timeZone.localeCompare(right.timeZone))) {
    if (window.startDate > nextDate) return false;
    if (window.endDate >= nextDate) {
      if (window.endDate >= interval.endDate) return true;
      nextDate = utcDateOnly(addUtcDays(dateOnlyToUtc(window.endDate), 1));
    }
  }
  return false;
}

function validateContentReachV2Contribution(value, resultFormat, resultLanguage, period, interval) {
  if (!isRecord(value) || !Object.hasOwn(contentReachV2SourceFormats, value.format)
    || (resultFormat !== 'all' && value.format !== resultFormat)
    || !['en', 'es', 'unassigned'].includes(value.language)
    || (resultLanguage !== 'all' && value.language !== resultLanguage)
    || !contentReachV2SourceFormats[value.format]?.has(value.sourceId)
    || !(value.value === null || isNonnegativeCount(value.value))) return null;

  if (value.format === 'orders') {
    if (value.language !== 'en' || value.value === null || !isSupportedTimestamp(value.observedAt)) return null;
    if (period === 'total') {
      if (!hasOnlyKeys(value, allowedKeys.contentReachV2OrderContribution) || value.basis !== 'cumulative') return null;
    } else {
      if (!hasAllowedKeys(value, allowedKeys.contentReachV2OrderPeriodContribution)
        || value.basis !== 'period'
        || !Object.hasOwn(value, 'startDate')
        || !Object.hasOwn(value, 'endDate')
        || !Object.hasOwn(value, 'timeZone')
        || !isRealDateOnly(value.startDate)
        || !isRealDateOnly(value.endDate)
        || value.startDate > value.endDate
        || !isSupportedTimeZone(value.timeZone)
        || (Object.hasOwn(value, 'partial') && value.partial !== true)
        || !interval
        || value.startDate < interval.startDate
        || value.endDate > interval.endDate) return null;
      const isSubinterval = value.startDate !== interval.startDate || value.endDate !== interval.endDate;
      if (isSubinterval && value.partial !== true) return null;
    }
    return value;
  }

  const isUnknown = value.value === null;
  const allowed = isUnknown
    ? allowedKeys.contentReachV2UnknownContribution
    : allowedKeys.contentReachV2KnownContribution;
  if (!hasAllowedKeys(value, allowed)) return null;

  if (value.format === 'articles') {
    if (!Object.hasOwn(value, 'views') || value.views !== value.value) return null;
  } else if (Object.hasOwn(value, 'views')) {
    return null;
  }

  if (isUnknown) {
    if (value.format !== 'articles' && Object.hasOwn(value, 'lastReport')) return null;
    if (Object.hasOwn(value, 'lastReport') && !validateContentReachV2LastReport(value.lastReport)) return null;
    return value;
  }

  const validBases = value.format === 'recordings'
    ? (period === 'total' ? ['cumulative', 'recorded-total', 'manual'] : ['period'])
    : ['period', 'recorded-total', 'cumulative', 'manual'];
  if (typeof value.basis !== 'string' || !validBases.includes(value.basis)
    || !isSupportedTimestamp(value.observedAt)
    || (Object.hasOwn(value, 'partial') && typeof value.partial !== 'boolean')
    || (Object.hasOwn(value, 'qualifications')
      && (!Array.isArray(value.qualifications)
        || value.qualifications.some((qualification) => !['sampled', 'thresholding', 'other-row'].includes(qualification))
        || new Set(value.qualifications).size !== value.qualifications.length))) return null;

  const hasStartDate = Object.hasOwn(value, 'startDate');
  const hasEndDate = Object.hasOwn(value, 'endDate');
  const hasTimeZone = Object.hasOwn(value, 'timeZone');
  const hasWindows = Object.hasOwn(value, 'windows');
  if (hasWindows && (value.format !== 'articles' || !['period', 'recorded-total'].includes(value.basis) ||
    !validateContentReachWindows(value.windows) || hasStartDate || hasEndDate || hasTimeZone)) return null;
  if (value.basis === 'manual' && value.format !== 'attendance') {
    if (!hasWindows && (!hasStartDate || (hasEndDate !== hasTimeZone) || !isRealDateOnly(value.startDate))) return null;
    if (hasEndDate && (!isRealDateOnly(value.endDate)
      || value.startDate > value.endDate
      || !isSupportedTimeZone(value.timeZone))) return null;
  } else {
    if (!hasWindows && (hasStartDate !== hasEndDate || hasTimeZone !== (hasStartDate && hasEndDate))) return null;
    if (value.format === 'attendance' && value.basis === 'manual' && !hasStartDate
      && value.partial !== true) return null;
    if (hasStartDate && (!isRealDateOnly(value.startDate)
      || !isRealDateOnly(value.endDate)
      || value.startDate > value.endDate
      || !isSupportedTimeZone(value.timeZone))) return null;
  }

  const qualifications = value.qualifications ?? [];
  if ((qualifications.length > 0 && value.partial !== true) || value.partial === false && qualifications.length > 0) return null;
  if (period !== 'total') {
    if (!interval || (!hasStartDate && !hasWindows)) return null;
    if (hasWindows && value.windows.some((window) =>
      window.startDate < interval.startDate || window.endDate > interval.endDate)) return null;
    if (hasStartDate && (value.startDate < interval.startDate || value.endDate > interval.endDate)) return null;
    const isSubinterval = hasWindows
      ? !contentReachWindowsCoverInterval(value.windows, interval)
      : value.startDate !== interval.startDate || value.endDate !== interval.endDate;
    if (isSubinterval && value.partial !== true) return null;
  }
  return value;
}

function validateContentReachV2EventRecording(value) {
  if (!isRecord(value) || !['en', 'es', 'unassigned'].includes(value.language)
    || (value.views !== null && !isNonnegativeCount(value.views))
    || !['complete', 'partial', 'unavailable'].includes(value.coverage)) return false;
  if (value.views === null) {
    return value.coverage === 'unavailable'
      && hasOnlyKeys(value, ['language', 'views', 'coverage']);
  }
  return hasOnlyKeys(value, allowedKeys.contentReachEventRecording)
    && value.coverage !== 'unavailable'
    && isSupportedTimestamp(value.observedAt);
}

function validateContentReachV2Result(value, period, language) {
  if (!isRecord(value) || (![...knownContentReachFormats, 'orders'].includes(value.format))
    || value.period !== period
    || value.language !== language
    || (value.format === 'orders'
      ? value.unit !== contentReachV2OrdersUnit
      : (value.format === 'all'
        ? ![contentReachV2Units.all, contentReachV2AllOrdersUnit].includes(value.unit)
        : value.unit !== contentReachV2Units[value.format]))
    || !(value.value === null || isNonnegativeCount(value.value))
    || !['complete', 'partial', 'unavailable'].includes(value.coverage)
    || !Array.isArray(value.contributions)) return null;

  const isArticle = value.format === 'articles';
  const keys = period === 'total'
    ? (isArticle ? allowedKeys.contentReachV2ArticleTotalResult : allowedKeys.contentReachV2TotalResult)
    : (isArticle ? allowedKeys.contentReachV2ArticleResult : allowedKeys.contentReachV2Result);
  if (!hasOnlyKeys(value, keys)) return null;
  if (isArticle ? value.views !== value.value : Object.hasOwn(value, 'views')) return null;

  if (period === 'total') {
    if (Object.hasOwn(value, 'interval')) return null;
  } else if (value.interval === null) {
    if (period !== 'ytd' || value.coverage !== 'unavailable' || value.value !== null) return null;
  } else if (!validateContentReachInterval(value.interval, period)) {
    return null;
  }

  const identities = new Set();
  let subtotal = 0;
  let knownCount = 0;
  let hasPartialContribution = false;
  for (const contribution of value.contributions) {
    const validated = validateContentReachV2Contribution(
      contribution,
      value.format,
      language,
      period,
      value.interval
    );
    if (!validated) return null;
    const identity = `${validated.format}/${validated.sourceId}/${validated.language}`;
    if (identities.has(identity)) return null;
    identities.add(identity);
    if (validated.value !== null) {
      if (subtotal > Number.MAX_SAFE_INTEGER - validated.value) return null;
      subtotal += validated.value;
      knownCount += 1;
      hasPartialContribution ||= validated.partial === true;
    }
  }

  const expectedCoverage = knownCount === 0
    ? 'unavailable'
    : (knownCount === value.contributions.length && !hasPartialContribution ? 'complete' : 'partial');
  const expectedValue = knownCount === 0 ? null : subtotal;
  if (value.coverage !== expectedCoverage || value.value !== expectedValue) return null;
  return value;
}

function validateContentReachV2(value) {
  if (!isRecord(value)
    || value.definitionVersion !== 2
    || !Array.isArray(value.results)
    || !hasAllowedKeys(value, allowedKeys.contentReachGroupV2)) return null;

  if (Object.hasOwn(value, 'eventRecordings')) {
    if (!Array.isArray(value.eventRecordings)
      || value.eventRecordings.length > 3) return null;
    const eventLanguages = new Set();
    for (const recording of value.eventRecordings) {
      if (!validateContentReachV2EventRecording(recording) || eventLanguages.has(recording.language)) return null;
      eventLanguages.add(recording.language);
    }
  }

  const resultMap = new Map();
  for (const result of value.results) {
    if (!knownContentReachPeriods.includes(result?.period)
      || !knownContentReachLanguages.includes(result?.language)
      || (![...knownContentReachFormats, 'orders'].includes(result?.format))) return null;
    const key = `${result.period}/${result.language}/${result.format}`;
    if (resultMap.has(key)) return null;
    const validated = validateContentReachV2Result(result, result.period, result.language);
    if (!validated) return null;
    resultMap.set(key, validated);
  }

  const orderResults = value.results.filter(({ format }) => format === 'orders');
  const orderPeriods = new Set(orderResults.map(({ period }) => period));
  const expectedResultCount = knownContentReachPeriods.length * knownContentReachLanguages.length * knownContentReachFormats.length
    + orderPeriods.size * knownContentReachLanguages.length;
  if (value.results.length !== expectedResultCount) return null;
  for (const period of orderPeriods) {
    if (knownContentReachLanguages.some((language) => !resultMap.has(`${period}/${language}/orders`))) return null;
  }
  for (const period of knownContentReachPeriods) {
    for (const language of knownContentReachLanguages) {
      const all = resultMap.get(`${period}/${language}/all`);
      const expectedAllUnit = orderPeriods.has(period)
        ? contentReachV2AllOrdersUnit : contentReachV2Units.all;
      if (all?.unit !== expectedAllUnit) return null;
    }
  }

  for (const period of knownContentReachPeriods) {
    for (const language of knownContentReachLanguages) {
      for (const format of knownContentReachFormats) {
        if (!resultMap.has(`${period}/${language}/${format}`)) return null;
      }
      const articles = resultMap.get(`${period}/${language}/articles`);
      const recordings = resultMap.get(`${period}/${language}/recordings`);
      const attendance = resultMap.get(`${period}/${language}/attendance`);
      const all = resultMap.get(`${period}/${language}/all`);
      const orders = orderPeriods.has(period) ? resultMap.get(`${period}/${language}/orders`) : null;
      const componentResults = [articles, recordings, attendance, ...(orders ? [orders] : [])];
      const componentContributions = componentResults.flatMap(({ contributions }) => contributions);
      const expectedContributions = new Map(componentContributions.map((contribution) => [
        `${contribution.format}/${contribution.sourceId}/${contribution.language}`,
        contentReachContributionSignature(contribution)
      ]));
      if (expectedContributions.size !== componentContributions.length) return null;
      const combinedContributions = new Map(all.contributions.map((contribution) => [
        `${contribution.format}/${contribution.sourceId}/${contribution.language}`,
        contentReachContributionSignature(contribution)
      ]));
      if (combinedContributions.size !== all.contributions.length
        || combinedContributions.size !== expectedContributions.size) return null;
      for (const [identity, signature] of expectedContributions) {
        if (combinedContributions.get(identity) !== signature) return null;
      }
      const values = componentResults.map(({ value }) => value);
      const expectedValue = values.every((item) => item === null)
        ? null
        : values.reduce((sum, item) => sum + (item ?? 0), 0);
      const combinedKnownValues = all.contributions.filter(({ value }) => value !== null);
      const combinedValue = combinedKnownValues.length === 0
        ? null
        : combinedKnownValues.reduce((sum, item) => sum + item.value, 0);
      if (all.value !== expectedValue || all.value !== combinedValue) return null;
    }
    for (const format of [...knownContentReachFormats.filter((item) => item !== 'all'), ...(orderPeriods.has(period) ? ['orders'] : [])]) {
      const english = resultMap.get(`${period}/en/${format}`);
      const spanish = resultMap.get(`${period}/es/${format}`);
      const all = resultMap.get(`${period}/all/${format}`);
      const expectedLanguageContributions = new Map();
      for (const contribution of [...english.contributions, ...spanish.contributions]) {
        if (contribution.language === 'unassigned') return null;
        const identity = `${contribution.sourceId}/${contribution.language}`;
        if (expectedLanguageContributions.has(identity)) return null;
        expectedLanguageContributions.set(identity, contentReachContributionSignature(contribution));
      }
      const allLanguageContributions = new Map();
      for (const contribution of all.contributions) {
        if (contribution.language === 'unassigned' && format === 'articles') return null;
        const identity = `${contribution.sourceId}/${contribution.language}`;
        if (allLanguageContributions.has(identity)) return null;
        allLanguageContributions.set(identity, contentReachContributionSignature(contribution));
      }
      for (const [identity, signature] of expectedLanguageContributions) {
        if (allLanguageContributions.get(identity) !== signature) return null;
      }
      if ([...expectedLanguageContributions.keys()].some((identity) => !allLanguageContributions.has(identity))) return null;
      const values = [english.value, spanish.value, ...all.contributions
        .filter(({ language }) => language === 'unassigned')
        .map(({ value }) => value)];
      const knownValues = values.filter((value) => value !== null);
      const expectedValue = knownValues.length === 0 ? null : knownValues.reduce((sum, value) => sum + value, 0);
      if (all.value !== expectedValue) return null;
    }
    if (period !== 'total') {
      const formats = [...knownContentReachFormats, ...(orderPeriods.has(period) ? ['orders'] : [])];
      const intervals = knownContentReachLanguages.flatMap((language) => formats.map((format) => {
        const result = resultMap.get(`${period}/${language}/${format}`);
        return result.interval ? `${result.interval.startDate}/${result.interval.endDate}` : null;
      }));
      if (intervals.some((interval) => interval !== intervals[0])) return null;
    }
  }

  const finiteEnds = new Set();
  for (const period of knownContentReachPeriods.filter((item) => item !== 'total')) {
    const interval = resultMap.get(`${period}/all/all`).interval;
    if (interval) finiteEnds.add(interval.endDate);
  }
  if (finiteEnds.size > 1) return null;

  return value;
}

function validateContentReach(value) {
  if (!isRecord(value)) return null;
  if (value.definitionVersion === 2) return validateContentReachV2(value);
  if (!hasOnlyKeys(value, allowedKeys.contentReachGroupV1)
    || value.definitionVersion !== 1
    || !Array.isArray(value.results)
    || value.results.length !== knownContentReachPeriods.length * knownContentReachLanguages.length) return null;

  const resultMap = new Map();
  for (const result of value.results) {
    if (!knownContentReachPeriods.includes(result?.period)
      || !knownContentReachLanguages.includes(result?.language)) return null;
    const key = `${result.period}/${result.language}`;
    if (resultMap.has(key)) return null;
    const validated = validateContentReachResult(result, result.period, result.language);
    if (!validated) return null;
    resultMap.set(key, validated);
  }

  const commonEnd = resultMap.get('7d/all').interval.endDate;
  for (const period of knownContentReachPeriods) {
    const english = resultMap.get(`${period}/en`);
    const spanish = resultMap.get(`${period}/es`);
    const all = resultMap.get(`${period}/all`);
    if (!english || !spanish || !all) return null;

    if ([english, spanish].some(({ interval }) => interval?.startDate !== all.interval?.startDate
      || interval?.endDate !== all.interval?.endDate)
      || (all.interval && all.interval.endDate !== commonEnd)) return null;

    const expectedContributions = new Map();
    for (const contribution of [...english.contributions, ...spanish.contributions]) {
      const key = `${contribution.sourceId}/${contribution.language}`;
      if (expectedContributions.has(key)) return null;
      expectedContributions.set(key, contentReachContributionSignature(contribution));
    }
    const allContributions = new Map();
    for (const contribution of all.contributions) {
      const key = `${contribution.sourceId}/${contribution.language}`;
      if (allContributions.has(key) || !expectedContributions.has(key)
        || expectedContributions.get(key) !== contentReachContributionSignature(contribution)) return null;
      allContributions.set(key, contentReachContributionSignature(contribution));
    }
    if (allContributions.size !== expectedContributions.size) return null;

    const expectedViews = english.views === null && spanish.views === null
      ? null
      : (english.views ?? 0) + (spanish.views ?? 0);
    if ((expectedViews !== null && !Number.isSafeInteger(expectedViews)) || all.views !== expectedViews) return null;
  }

  return value;
}

function validateSnapshot(value) {
  if (!isRecord(value)
    || !hasOnlyKeys(value, allowedKeys.document)
    || value.schemaVersion !== 1
    || !isRecord(value.groups)
    || !hasAllowedKeys(value.groups, [
      ...knownKinds,
      'builderArticleViews',
      'articleViews',
      'articleSearchClicks',
      'directoryViews',
      'directoryOutboundClicks',
      'newsletterEmailsSent',
      'newsletterEmailOpens',
      'newsletterEmailVerifiedClicks',
      'contentReach',
      'videos'
    ])) return null;

  const snapshot = {
    groups: Object.fromEntries(knownKinds.map((kind) => [
      kind,
      Object.hasOwn(value.groups, kind) ? validateGroup(value.groups[kind], kind) : null
    ])),
    builderArticleViews: Object.hasOwn(value.groups, 'builderArticleViews')
      ? validateBuilderArticleViews(value.groups.builderArticleViews)
      : null,
    newsletterEmailsSent: Object.hasOwn(value.groups, 'newsletterEmailsSent')
      ? validateNewsletterSentGroup(value.groups.newsletterEmailsSent)
      : null,
    articleViews: Object.hasOwn(value.groups, 'articleViews') ? validateArticleViews(value.groups.articleViews) : undefined,
    articleSearchClicks: Object.hasOwn(value.groups, 'articleSearchClicks')
      ? validateArticleSearchClicks(value.groups.articleSearchClicks)
      : undefined,
    directoryViews: Object.hasOwn(value.groups, 'directoryViews')
      ? validateDirectoryViews(value.groups.directoryViews)
      : undefined,
    directoryOutboundClicks: Object.hasOwn(value.groups, 'directoryOutboundClicks')
      ? validateDirectoryOutboundClicks(value.groups.directoryOutboundClicks)
      : undefined,
    newsletterEmailOpens: Object.hasOwn(value.groups, 'newsletterEmailOpens')
      ? validateNewsletterEmailFamily(value.groups.newsletterEmailOpens, 'opens')
      : null,
    newsletterEmailVerifiedClicks: Object.hasOwn(value.groups, 'newsletterEmailVerifiedClicks')
      ? validateNewsletterEmailFamily(value.groups.newsletterEmailVerifiedClicks, 'clicks')
      : null,
    contentReach: Object.hasOwn(value.groups, 'contentReach')
      ? validateContentReach(value.groups.contentReach)
      : null,
    videos: Object.hasOwn(value.groups, 'videos')
      ? validateVideosGroup(value.groups.videos)
      : undefined
  };
  return snapshot;
}

function formatCollectedDate(timestamp, locale, timeZone = 'UTC') {
  return new Intl.DateTimeFormat(locale, { dateStyle: 'long', timeZone }).format(new Date(timestamp));
}

async function loadSharedSnapshot(source) {
  let requestUrl;
  try {
    requestUrl = new URL(source, window.location.href);
    if (requestUrl.origin !== window.location.origin
      || requestUrl.pathname !== endpointPath
      || requestUrl.search
      || requestUrl.hash) return null;
  } catch {
    return null;
  }

  if (!snapshotRequests.has(requestUrl.href)) {
    snapshotRequests.set(requestUrl.href, (async () => {
      try {
        const response = await fetch(requestUrl.href, { headers: { Accept: 'application/json' } });
        if (!response.ok) return null;
        return validateSnapshot(await response.json());
      } catch {
        return null;
      }
    })());
  }
  return snapshotRequests.get(requestUrl.href);
}

function formatDateOnly(date, locale) {
  return new Intl.DateTimeFormat(locale, { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(`${date}T00:00:00.000Z`));
}

function dateInTimeZone(timestamp, timeZone) {
  const parts = new Intl.DateTimeFormat('en', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(new Date(timestamp));
  const values = Object.fromEntries(parts.filter(({ type }) => type !== 'literal').map(({ type, value }) => [type, value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function dateOnlyToUtc(date) {
  const value = new Date(`${date}T00:00:00.000Z`);
  return Number.isFinite(value.getTime()) ? value : null;
}

function utcDateOnly(value) {
  return value.toISOString().slice(0, 10);
}

function addUtcDays(date, days) {
  const result = new Date(date.getTime());
  result.setUTCDate(result.getUTCDate() + days);
  return result;
}

function addUtcMonths(date, months) {
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth() + months;
  const day = Math.min(date.getUTCDate(), new Date(Date.UTC(year, month + 1, 0)).getUTCDate());
  return new Date(Date.UTC(year, month, day));
}

function calendarPeriodStart(end, period) {
  if (period === 'ytd') return `${end.slice(0, 4)}-01-01`;
  const endDate = dateOnlyToUtc(end);
  if (!endDate) return null;
  if (period === '7d' || period === '30d' || period === '90d') {
    const days = { '7d': 6, '30d': 29, '90d': 89 }[period];
    return utcDateOnly(addUtcDays(endDate, -days));
  }
  if (period === '12m') {
    const dayAfter = addUtcDays(endDate, 1);
    return utcDateOnly(addUtcMonths(dayAfter, -12));
  }
  return null;
}

function inventoryPeriodBounds(asOf, period) {
  const end = dateInTimeZone(asOf, 'America/Argentina/Cordoba');
  if (period === 'total') return { start: null, end };
  const start = calendarPeriodStart(end, period);
  return start ? { start, end } : null;
}

function countEditorialPeriod(group, kind, period, interval, useInventoryFallback = false) {
  if (group?.definitionVersion !== 2 || (!interval && !useInventoryFallback)) return null;
  // Reach owns the effective coverage interval, including delayed provider cutoffs.
  const bounds = interval
    ? { start: interval.startDate, end: interval.endDate }
    : inventoryPeriodBounds(kind === 'talks' ? Date.now() : group.collectedAt, period);
  if (!bounds) return null;
  const counts = { en: 0, es: 0, all: 0 };
  const uncertain = { es: 0, en: 0 };
  const articles = kind === 'articles';
  for (const item of articles ? group.records : group.occurrences) {
    const date = articles ? item.publishedAt?.slice(0, 10) : item.delivery?.earliest;
    const end = articles ? date : item.delivery?.latest;
    if (date && date >= bounds.start && end <= bounds.end) {
      counts[item.language]++;
      counts.all++;
    } else if (!date || (date <= bounds.end && end >= bounds.start)) {
      uncertain[item.language]++;
    }
  }
  return { counts, bounds, uncertain };
}

function knownSum(values) {
  const measured = values.filter(Number.isSafeInteger);
  return measured.length ? measured.reduce((a, b) => a + b, 0) : null;
}

function publicationRows(result, formatDate) {
  const sources = new Map();
  for (const item of result?.contributions ?? []) {
    if (item.views === null) continue;
    const { sourceId, language } = item;
    if (!sources.has(sourceId)) {
      sources.set(sourceId, { label: supportedArticleSources.get(sourceId), values: {}, dates: {} });
    }
    const row = sources.get(sourceId);
    row.values[language] = item.views;
    row.values.all = (row.values.all ?? 0) + item.views;
    const range = ({ startDate, endDate }) => formatDate(startDate) + ' - ' + formatDate(endDate);
    if (item.windows) row.dates[language] = item.windows.map(range).join(', ');
    else if (item.basis === 'manual' || !item.endDate) row.dates[language] = formatDate(item.observedAt);
    else if (!result.interval || item.startDate !== result.interval.startDate || item.endDate !== result.interval.endDate) {
      row.dates[language] = range(item);
    }
  }
  return [...sources.values()].sort((a, b) => b.values.all - a.values.all);
}

function videoHistory(videos) {
  if (!videos) return null;
  const counts = { all: 0 };
  const rows = [];
  for (const type of ['sessions', 'other', 'events']) {
    const values = {};
    let count = 0;
    for (const [lang, buckets] of Object.entries(videos.languages)) {
      const item = buckets[type];
      counts[lang] = (counts[lang] ?? 0) + item.count;
      counts.all += item.count;
      count += item.count;
      values[lang] = item.views;
    }
    // An empty bucket is not a measured zero for a different, unmeasured video.
    values.all = count ? knownSum(Object.values(videos.languages)
      .filter(buckets => buckets[type].measured > 0).map(buckets => buckets[type].views)) : 0;
    rows.push({ count, values });
  }
  return { counts, rows };
}

const columns = ['es', 'en', 'all'];

function consumption(group, period) {
  const legacy = group?.definitionVersion === 1;
  const results = group?.results.filter(row => row.period === period) ?? [];
  const find = (format, language) => results.find(row => row.format === format && row.language === language);
  const values = format => Object.fromEntries(columns.map(lang => {
    const result = find(format, lang);
    return [lang, legacy ? result?.views : result?.value];
  }));
  const combined = legacy ? 'articles' : 'all';
  const total = find(combined, 'all');
  const orders = find('orders', 'all');
  const shares = values(combined);
  const extras = total?.contributions.filter(item => item.language === 'unassigned') ?? [];
  shares.unassigned = knownSum(extras.map(item => item.value));
  const mixedAttendance = extras.find(item => item.format === 'attendance')?.value;
  return { legacy, values, shares, mixedAttendance, articles: find('articles', 'all'), orders, interval: total?.interval };
}

function renderValue(element, value, copy) {
  if (Number.isSafeInteger(value)) {
    element.textContent = copy.number.format(value);
    return;
  }
  const dash = document.createElement('span');
  dash.setAttribute('aria-hidden', 'true');
  dash.textContent = '-';
  const text = document.createElement('span');
  text.className = 'sr-only';
  text.textContent = copy.missing;
  element.replaceChildren(dash, text);
}

function drawTable(table, rows, copy) {
  const body = table.tBodies[0];
  body.replaceChildren();
  for (const { label, note, values } of rows) {
    const tr = body.insertRow();
    const th = document.createElement('th');
    th.scope = 'row';
    th.textContent = label;
    if (note) {
      const small = document.createElement('small');
      small.textContent = note;
      th.append(small);
    }
    tr.append(th);
    for (const lang of columns) renderValue(tr.insertCell(), values?.[lang], copy);
  }
}

function statsCopy(locale) {
  const es = locale === 'es';
  const culture = es ? 'es-AR' : 'en-US';
  const dates = new Intl.DateTimeFormat(culture, {
    day: 'numeric', month: 'short', year: 'numeric', timeZone: 'America/Argentina/Cordoba'
  });
  const date = value => dates.format(new Date(value.length === 10 ? value + 'T12:00Z' : value));
  return {
    date, number: new Intl.NumberFormat(culture),
    range: (start, end) => date(start) + ' - ' + date(end),
    missing: es ? 'Sin datos' : 'No data',
    unavailable: es ? 'Las estadísticas no están disponibles.' : 'Statistics unavailable.',
    unit: es ? 'vistas y asistencias' : 'views and attendances',
    productUnit: es ? 'vistas, asistencias, copias vendidas e inscripciones'
      : 'views, attendances, copies sold, and enrollments',
    legacy: es ? 'vistas de artículos' : 'article views',
    unassigned: es ? 'Sin idioma' : 'Unassigned',
    uncertain: es ? 'Fecha incierta' : 'Uncertain date',
    attendanceNote: n => es
      ? (n === 1 ? 'asistencia' : 'asistencias') + ' sin desglose por idioma'
      : (n === 1 ? 'attendance' : 'attendances') + ' without a language breakdown',
    historical: es ? 'Acumuladas' : 'Lifetime',
    lifetime: es ? 'Acumuladas al ' : 'Lifetime through ',
    formats: es ? ['Vistas de artículos', 'Vistas de videos', 'Asistencias']
      : ['Article views', 'Video views', 'Attendances'],
    productLabels: es
      ? { books: 'Copias vendidas', course: 'Inscripciones al curso', resources: 'Vistas de recursos' }
      : { books: 'Book copies sold', course: 'Course enrollments', resources: 'Resource views' },
    productUnits: es
      ? { books: 'Copias vendidas', course: 'Inscripciones', resources: 'Vistas' }
      : { books: 'Book copies sold', course: 'Enrollments', resources: 'Views' },
    inventory: es ? ['Artículos', 'Charlas y sesiones', 'Videos', 'Libros']
      : ['Articles', 'Talks and sessions', 'Videos', 'Books'],
    types: es ? ['Sesiones', 'Otros videos', 'Eventos completos'] : ['Sessions', 'Other videos', 'Full events']
  };
}

function productBreakdown(result) {
  if (!result) return [];
  return productMetrics.flatMap(({ key, products }) => {
    const items = result.contributions.filter(item => Object.hasOwn(products, item.sourceId));
    if (!items.length) return [];
    const values = Object.fromEntries(columns.map(lang => [lang, knownSum(items
      .filter(item => lang === 'all' || item.language === lang).map(item => item.value))]));
    return [{ key, products, items, values }];
  });
}

function renderProducts(section, groups, copy) {
  const block = section.querySelector('[data-stats-block="orders"]');
  const table = section.querySelector('[data-stats-table="orders"]');
  if (!block || !table) return;
  const body = table.tBodies[0];
  body.replaceChildren();
  block.hidden = groups.length === 0;
  for (const { key, products, items } of groups) {
    for (const item of items) {
      const tr = body.insertRow();
      const th = document.createElement('th');
      th.scope = 'row';
      th.textContent = products[item.sourceId];
      const date = document.createElement('small');
      date.textContent = item.startDate && item.endDate
        ? copy.range(item.startDate, item.endDate) : copy.date(item.observedAt);
      th.append(date);
      tr.append(th);
      tr.insertCell().textContent = copy.productUnits[key];
      renderValue(tr.insertCell(), item.value, copy);
    }
  }
}

function formatDates(dates) {
  const { es, en } = dates;
  if (es && en && es !== en) return 'ES ' + es + ', EN ' + en;
  return es || en;
}

function renderHistory(section, snapshot, copy) {
  const { groups, videos } = snapshot;
  const history = videoHistory(videos);
  const catalog = ['articles', 'talks', 'videos', 'books'].map((key, i) => {
    const values = key === 'videos' ? history?.counts : groups[key]?.counts;
    renderValue(section.querySelector('[data-stats-overview-value="' + key + '"]'), values?.all, copy);
    const note = values?.unassigned ? copy.unassigned + ' ' + copy.number.format(values.unassigned) : '';
    return { label: copy.inventory[i], values, note };
  });
  renderValue(section.querySelector('[data-stats-overview-value="newsletter"]'), groups.newsletter?.subscribers, copy);
  const table = name => section.querySelector('[data-stats-table="' + name + '"]');
  drawTable(table('catalog'), catalog, copy);
  const videoBlock = section.querySelector('[data-stats-block="videos"]');
  videoBlock.hidden = !history;
  if (history) {
    const total = snapshot.contentReach?.results.find(row =>
      row.period === 'total' && row.format === 'recordings' && row.language === 'all');
    const social = total?.contributions.filter(row => row.sourceId !== 'youtube' && row.value !== null) ?? [];
    const commonDate = videos.observedAt && copy.date(videos.observedAt);
    const sameDate = commonDate && social.every(item => copy.date(item.observedAt) === commonDate);
    videoBlock.querySelector('[data-stats-date]').textContent = sameDate ? copy.lifetime + commonDate : copy.historical;
    const rows = history.rows.map(({ count, values }, i) => ({
      label: 'YouTube: ' + copy.types[i] + ' (' + copy.number.format(count) + ')', values,
      note: [sameDate ? '' : commonDate,
        values.unassigned > 0 ? copy.unassigned + ' ' + copy.number.format(values.unassigned) : ''].filter(Boolean).join(', ')
    }));
    for (const [platform, label] of contentReachV2SourceFormats.recordings) {
      if (platform === 'youtube') continue;
      const items = social.filter(row => row.sourceId === platform);
      if (!items.length) continue;
      rows.push({
        label,
        values: Object.fromEntries(columns.map(lang => [lang, knownSum(items
          .filter(item => lang === 'all' || item.language === lang).map(item => item.value))])),
        note: sameDate ? '' : copy.date(items.map(item => item.observedAt).sort()[0])
      });
    }
    drawTable(table('videos'), rows, copy);
  }
}

function renderPeriod(section, snapshot, copy, select) {
  const period = select.value;
  const { legacy, shares, mixedAttendance, values, articles, orders, interval } = consumption(snapshot.contentReach, period);
  const get = name => section.querySelector('[data-' + name + ']');
  const table = name => section.querySelector('[data-stats-table="' + name + '"]');
  const unit = legacy ? copy.legacy : Number.isSafeInteger(orders?.value)
    ? copy.productUnit : copy.unit;
  const total = shares.all;
  const when = interval ? copy.range(interval.startDate, interval.endDate) : select.selectedOptions[0].textContent;
  get('reach-value').textContent = total == null ? copy.missing : copy.number.format(total);
  get('reach-unit').hidden = total == null;
  get('reach-unit').textContent = total == null ? '' : unit;
  get('reach-status').textContent = when + ', ' + (total == null ? copy.unavailable : copy.number.format(total) + ' ' + unit);

  const bar = get('reach-bar');
  const parts = ['es', 'en', 'unassigned'];
  const measured = parts.map(lang => shares[lang]);
  bar.hidden = !total || shares.es == null || shares.en == null || knownSum(measured) !== total;
  parts.forEach((lang, i) => {
    const value = section.querySelector('[data-reach-share="' + lang + '"]');
    value.hidden = false;
    renderValue(value, shares[lang], copy);
    if (lang === 'unassigned') value.parentElement.hidden = shares[lang] == null;
    bar.children[i].style.flex = String(shares[lang] ?? 0);
  });
  const products = productBreakdown(orders);
  drawTable(table('reach'), [
    ...['articles', 'recordings', 'attendance'].map((format, i) => ({
      label: copy.formats[i], values: values(format)
    })),
    ...products.map(group => ({ label: copy.productLabels[group.key], values: group.values }))
  ], copy);
  renderProducts(section, products, copy);

  const note = get('stats-attendance-note');
  note.hidden = mixedAttendance == null;
  note.textContent = note.hidden ? '' : copy.number.format(mixedAttendance) + ' ' + copy.attendanceNote(mixedAttendance);

  const sources = publicationRows(articles, copy.date);
  for (const source of sources) source.note = formatDates(source.dates);
  const sourceBlock = section.querySelector('[data-stats-block="sources"]');
  sourceBlock.hidden = !sources.length;
  sourceBlock.querySelector('[data-stats-date]').textContent = interval ? when : '';
  drawTable(table('sources'), sources, copy);
  const activity = [];
  if (period !== 'total') {
    const useInventoryFallback = !snapshot.contentReach;
    for (const [i, kind] of ['articles', 'talks'].entries()) {
      const result = countEditorialPeriod(snapshot.groups[kind], kind, period, interval, useInventoryFallback);
      if (!result) continue;
      const { counts, bounds, uncertain } = result;
      const pending = Object.entries(uncertain).filter(([, n]) => n)
        .map(([lang, n]) => lang.toUpperCase() + ' ' + copy.number.format(n));
      let note = copy.range(bounds.start, bounds.end);
      if (pending.length) note += '. ' + copy.uncertain + ': ' + pending.join(', ');
      activity.push({ label: copy.inventory[i], values: counts, note });
    }
  }
  section.querySelector('[data-stats-block="activity"]').hidden = !activity.length;
  drawTable(table('activity'), activity, copy);
}

async function loadContentStats(section) {
  const select = section.querySelector('[data-reach-period]');
  const copy = statsCopy(section.dataset.statsLocale);
  for (const element of section.querySelectorAll('[data-stats-interactive]')) element.hidden = false;
  const snapshot = await loadSharedSnapshot(section.dataset.statsSource);
  // Preserve a fragment destination unless the visitor has already scrolled away.
  const anchor = document.querySelector('#content-stats ~ :target, #content-stats ~ * :target');
  const keepAnchorInPlace = anchor && Math.abs(anchor.getBoundingClientRect().top
    - parseFloat(window.getComputedStyle(anchor).scrollMarginTop)) < 1;
  for (const element of section.querySelectorAll('[aria-busy]')) element.setAttribute('aria-busy', 'false');
  for (const metric of section.querySelectorAll('[data-stats-overview-state]')) {
    metric.dataset.statsOverviewState = snapshot ? 'ready' : 'unavailable';
  }
  const status = section.querySelector('[data-reach-status]');
  status.classList.toggle('sr-only', Boolean(snapshot));
  if (snapshot) {
    renderHistory(section, snapshot, copy);
    const render = () => renderPeriod(section, snapshot, copy, select);
    select.value = 'total';
    render();
    select.addEventListener('change', render);
    select.disabled = false;
  } else {
    status.textContent = copy.unavailable;
    for (const element of section.querySelectorAll('.content-stats-reach-layout, .content-stats-overview-grid, details')) {
      element.hidden = true;
    }
  }
  if (keepAnchorInPlace) anchor.scrollIntoView({ behavior: 'instant' });
}

const articleCatalogCopy = {
  en: {
    unavailable: 'The full article list is unavailable. Browse the registered sources below.',
    legacyUnavailable: 'The full article list is unavailable. Browse the registered sources below.',
    empty: 'No articles are currently listed.',
    noResults: 'No articles match this content language.',
    noSearchResults: 'No articles match your search and content language.',
    unknownDate: 'Date unknown',
    onlyByEmail: 'Only by email',
    linkUnavailable: 'Link unavailable',
    published: 'Published',
    languages: { en: 'English', es: 'Spanish' },
    range: (start, end, total) => `Showing ${start}–${end} of ${total} articles`,
    emptyRange: () => 'Showing 0 of 0 articles'
  },
  es: {
    unavailable: 'No se puede mostrar la lista completa de artículos. Consulta las fuentes registradas abajo.',
    legacyUnavailable: 'No se puede mostrar la lista completa de artículos. Consulta las fuentes registradas abajo.',
    empty: 'No hay artículos para mostrar por ahora.',
    noResults: 'No hay artículos que coincidan con este idioma de contenido.',
    noSearchResults: 'No hay artículos que coincidan con la búsqueda y el idioma de contenido.',
    unknownDate: 'Fecha desconocida',
    onlyByEmail: 'Sólo por email',
    linkUnavailable: 'Enlace no disponible',
    published: 'Publicado',
    languages: { en: 'Inglés', es: 'Español' },
    range: (start, end, total) => `Mostrando ${start}–${end} de ${total} artículos`,
    emptyRange: () => 'Mostrando 0 de 0 artículos'
  }
};

const articleCatalogSorts = ['date-desc', 'date-asc', 'title-asc', 'title-desc', 'source-asc', 'source-desc'];
const articleCatalogLanguages = ['all', 'en', 'es'];
const articleCatalogPageSizes = [10, 20, 50];
const articleCatalogOwnParameters = ['q', 'lang', 'sort', 'size', 'page'];
const articleCatalogCollator = new Intl.Collator('es', { sensitivity: 'base' });

function getArticleCatalogElements(root) {
  const query = root.querySelector('[data-catalog-query]');
  const sort = root.querySelector('[data-catalog-sort]');
  const status = root.querySelector('[data-catalog-status]');
  const results = root.querySelector('[data-catalog-results]');
  const range = root.querySelector('[data-catalog-range]');
  const list = root.querySelector('[data-catalog-list]');
  const empty = root.querySelector('[data-catalog-empty]');
  const language = root.querySelector('[data-catalog-language]');
  const size = root.querySelector('[data-catalog-size]');
  const previous = root.querySelector('[data-catalog-previous]');
  const next = root.querySelector('[data-catalog-next]');
  const collectedDate = root.querySelector('[data-catalog-collected-date]');
  const coverage = root.querySelector('[data-catalog-coverage]');
  if (![query, sort, status, results, range, list, empty, language, size, previous, next, collectedDate, coverage].every(Boolean)) return null;

  return {
    root,
    query,
    sort,
    status,
    results,
    range,
    list,
    empty,
    language,
    size,
    previous,
    next,
    collectedDate,
    coverage,
    fallback: root.querySelector('[data-catalog-fallback]')
  };
}

function getArticleCatalogCopy(elements, locale) {
  const base = articleCatalogCopy[locale];
  const data = elements.root.dataset;
  return {
    unavailable: data.catalogUnavailable?.trim() || base.unavailable,
    legacyUnavailable: data.catalogLegacyUnavailable?.trim() || base.legacyUnavailable,
    empty: data.catalogEmpty?.trim() || base.empty,
    noResults: data.catalogNoResults?.trim() || base.noResults,
    noSearchResults: data.catalogNoSearchResults?.trim() || base.noSearchResults,
    unknownDate: data.catalogDateUnknown?.trim() || base.unknownDate,
    onlyByEmail: data.catalogOnlyByEmail?.trim() || base.onlyByEmail,
    linkUnavailable: data.catalogLinkUnavailable?.trim() || base.linkUnavailable,
    published: data.catalogPublished?.trim() || base.published,
    languages: {
      en: data.catalogLanguageEnglish?.trim() || base.languages.en,
      es: data.catalogLanguageSpanish?.trim() || base.languages.es
    },
    range: base.range,
    emptyRange: base.emptyRange
  };
}

function setArticleCatalogControlsDisabled(elements, disabled) {
  elements.query.disabled = disabled;
  elements.sort.disabled = disabled;
  elements.language.disabled = disabled;
  elements.size.disabled = disabled;
  elements.previous.disabled = true;
  elements.next.disabled = true;
  if (disabled) {
    elements.query.value = '';
    elements.sort.value = 'date-desc';
  }
}

function clearArticleCatalog(elements) {
  elements.list.replaceChildren();
  elements.results.hidden = true;
  elements.range.textContent = '';
  elements.empty.hidden = true;
  elements.collectedDate.textContent = '';
  elements.coverage.textContent = '';
}

function renderArticleCatalogUnavailable(elements, copy, legacy = false) {
  clearArticleCatalog(elements);
  setArticleCatalogControlsDisabled(elements, true);
  elements.status.textContent = legacy ? copy.legacyUnavailable : copy.unavailable;
  elements.status.hidden = false;
  elements.root.setAttribute('aria-busy', 'false');
  if (elements.fallback) elements.fallback.hidden = false;
}

function renderArticleCatalogLoading(elements, copy) {
  clearArticleCatalog(elements);
  setArticleCatalogControlsDisabled(elements, true);
  elements.status.textContent = elements.root.dataset.catalogLoading?.trim()
    || (elements.root.dataset.catalogLocale === 'es' ? 'Cargando artículos…' : 'Loading articles…');
  elements.status.hidden = false;
  elements.root.setAttribute('aria-busy', 'true');
  if (elements.fallback) elements.fallback.hidden = false;
}

function formatArticlePublicationDate(value, locale, copy) {
  if (value === null) return copy.unknownDate;
  return formatDateOnly(value.slice(0, 10), locale);
}

function createArticleDate(value, locale, copy, className = '') {
  const element = document.createElement(value === null ? 'span' : 'time');
  if (className) element.setAttribute('class', className);
  if (value !== null) element.setAttribute('datetime', value);
  element.textContent = formatArticlePublicationDate(value, locale, copy);
  return element;
}

function createArticleCatalogRow(record, locale, copy) {
  const row = document.createElement('li');
  row.setAttribute('class', 'article-catalog-record');
  row.dataset.catalogRecord = record.id;

  const heading = document.createElement('div');
  heading.setAttribute('class', 'article-catalog-record-heading');
  const title = document.createElement('h2');
  title.setAttribute('class', 'article-catalog-record-title');
  title.textContent = record.title.replace(/\s*\u00b7\s*/g, ' - ');
  const language = document.createElement('span');
  language.setAttribute('class', 'article-catalog-record-language');
  language.textContent = copy.languages[record.language];
  const date = createArticleDate(record.publishedAt, locale, copy, 'article-catalog-record-date');
  heading.appendChild(title);
  heading.appendChild(language);
  heading.appendChild(date);
  row.appendChild(heading);

  const publications = document.createElement('ul');
  publications.setAttribute('class', 'article-catalog-publications');
  for (const publication of record.publications) {
    const sourceLabel = supportedArticleSources.get(publication.sourceId);
    const item = document.createElement('li');
    item.setAttribute('class', 'article-catalog-publication');
    if (publication.url) {
      const link = document.createElement('a');
      link.setAttribute('href', publication.url);
      const publicationTitle = publication.title.replace(/\s*\u00b7\s*/g, ' - ');
      link.setAttribute('aria-label', `${sourceLabel}: ${publicationTitle}, ${copy.published} ${formatArticlePublicationDate(publication.publishedAt, locale, copy)}`);
      link.textContent = sourceLabel;
      item.appendChild(link);
    } else {
      const source = document.createElement('span');
      source.setAttribute('class', 'article-catalog-publication-source');
      source.textContent = sourceLabel;
      item.appendChild(source);
    }

    if (publication.emailOnly) {
      const emailOnly = document.createElement('span');
      emailOnly.setAttribute('class', 'article-catalog-publication-note');
      emailOnly.textContent = copy.onlyByEmail;
      item.appendChild(emailOnly);
    } else if (publication.url === null) {
      const unavailable = document.createElement('span');
      unavailable.setAttribute('class', 'article-catalog-publication-note');
      unavailable.textContent = copy.linkUnavailable;
      item.appendChild(unavailable);
    }

    item.appendChild(createArticleDate(publication.publishedAt, locale, copy, 'article-catalog-publication-date'));
    publications.appendChild(item);
  }
  row.appendChild(publications);
  return row;
}

function compareArticleCatalogTitles(left, right) {
  if (left.title < right.title) return -1;
  if (left.title > right.title) return 1;
  if (left.id < right.id) return -1;
  if (left.id > right.id) return 1;
  return 0;
}

function normalizeArticleCatalogQuery(value) {
  return String(value ?? '').replace(/^[\s\p{White_Space}]+|[\s\p{White_Space}]+$/gu, '');
}

function tokenizeArticleCatalogQuery(value) {
  return normalizeArticleCatalogQuery(value)
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .split(/[\s\p{White_Space}]+/gu)
    .filter(Boolean);
}

function articleCatalogRecordMatches(record, terms) {
  if (terms.length === 0) return true;
  const searchableText = [
    record.title,
    ...record.publications.map(({ sourceId }) => supportedArticleSources.get(sourceId) ?? '')
  ].map((value) => value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()).join(' ');
  return terms.every((term) => searchableText.includes(term));
}

function getArticleCatalogMinimumSource(record) {
  return record.publications
    .map(({ sourceId }) => supportedArticleSources.get(sourceId))
    .filter(Boolean)
    .sort((left, right) => articleCatalogCollator.compare(left, right) || (left < right ? -1 : left > right ? 1 : 0))[0] ?? '';
}

function compareArticleCatalogRecords(left, right, sort) {
  let primaryOrder = 0;
  if (sort === 'date-desc' || sort === 'date-asc') {
    const leftDate = articleDateInstant(left.publishedAt);
    const rightDate = articleDateInstant(right.publishedAt);
    if (leftDate === null && rightDate !== null) return 1;
    if (rightDate === null && leftDate !== null) return -1;
    if (leftDate !== null && rightDate !== null) {
      primaryOrder = compareArticleDateInstants(leftDate, rightDate);
      if (sort === 'date-desc') primaryOrder = -primaryOrder;
    }
  } else if (sort === 'title-asc' || sort === 'title-desc') {
    primaryOrder = articleCatalogCollator.compare(left.title, right.title);
    if (sort === 'title-desc') primaryOrder = -primaryOrder;
  } else {
    primaryOrder = articleCatalogCollator.compare(
      getArticleCatalogMinimumSource(left),
      getArticleCatalogMinimumSource(right)
    );
    if (sort === 'source-desc') primaryOrder = -primaryOrder;
  }
  return primaryOrder || compareArticleCatalogTitles(left, right);
}

function readArticleCatalogUrlState() {
  const url = new URL(window.location.href);
  const params = url.searchParams;
  const query = normalizeArticleCatalogQuery(params.get('q') ?? '');
  const languageValue = params.get('lang');
  const sortValue = params.get('sort');
  const sizeValue = params.get('size');
  const pageValue = params.get('page');
  const parsedPage = pageValue !== null && /^\d+$/u.test(pageValue) ? Number(pageValue) : NaN;
  return {
    view: {
      query,
      language: articleCatalogLanguages.includes(languageValue) ? languageValue : 'all',
      sort: articleCatalogSorts.includes(sortValue) ? sortValue : 'date-desc',
      size: articleCatalogPageSizes.find((size) => String(size) === sizeValue) ?? 10,
      page: Number.isSafeInteger(parsedPage) && parsedPage > 0 ? parsedPage : 1
    }
  };
}

function readArticleCatalogControls(elements, query = elements.query.value) {
  return {
    query: normalizeArticleCatalogQuery(query),
    language: articleCatalogLanguages.includes(elements.language.value) ? elements.language.value : 'all',
    sort: articleCatalogSorts.includes(elements.sort.value) ? elements.sort.value : 'date-desc',
    size: articleCatalogPageSizes.find((size) => String(size) === elements.size.value) ?? 10,
    page: 1
  };
}

function setArticleCatalogControls(elements, view) {
  elements.query.value = view.query.replace(/[\r\n]/gu, ' ');
  elements.language.value = view.language;
  elements.sort.value = view.sort;
  elements.size.value = String(view.size);
}

function writeArticleCatalogUrl(view, method) {
  const url = new URL(window.location.href);
  for (const parameter of articleCatalogOwnParameters) url.searchParams.delete(parameter);
  const query = normalizeArticleCatalogQuery(view.query);
  if (query) url.searchParams.append('q', query);
  if (view.language !== 'all') url.searchParams.append('lang', view.language);
  if (view.sort !== 'date-desc') url.searchParams.append('sort', view.sort);
  if (view.size !== 10) url.searchParams.append('size', String(view.size));
  if (view.page > 1) url.searchParams.append('page', String(view.page));

  if (url.href === window.location.href) return;
  window.history[method](null, '', url.href);
}

function updateArticleCatalogLanguageLink(locale) {
  const languageLink = document.querySelector('.lang-toggle');
  if (!languageLink) return;
  const url = new URL(window.location.href);
  url.pathname = locale === 'es' ? '/articles/' : '/es/articles/';
  languageLink.setAttribute('href', `${url.pathname}${url.search}${url.hash}`);
}

function renderArticleCatalogPage(elements, snapshot, locale, copy, view) {
  const group = snapshot.groups.articles;
  const terms = tokenizeArticleCatalogQuery(view.query);
  const filteredRecords = group.records
    .filter((record) => (view.language === 'all' || record.language === view.language)
      && articleCatalogRecordMatches(record, terms))
    .sort((left, right) => compareArticleCatalogRecords(left, right, view.sort));
  const pageCount = Math.ceil(filteredRecords.length / view.size);
  view.page = pageCount === 0 ? 1 : Math.max(1, Math.min(view.page, pageCount));
  const start = (view.page - 1) * view.size;
  const visibleRecords = filteredRecords.slice(start, start + view.size);

  elements.list.replaceChildren(...visibleRecords.map((record) => createArticleCatalogRow(record, locale, copy)));
  elements.empty.textContent = group.records.length === 0
    ? copy.empty
    : terms.length > 0 ? copy.noSearchResults : copy.noResults;
  elements.empty.hidden = filteredRecords.length !== 0;
  elements.range.textContent = filteredRecords.length === 0
    ? copy.emptyRange()
    : copy.range(start + 1, start + visibleRecords.length, filteredRecords.length);
  elements.previous.disabled = pageCount === 0 || view.page === 1;
  elements.next.disabled = pageCount === 0 || view.page >= pageCount;
  elements.results.hidden = false;
  return view;
}

async function loadArticleCatalog(root) {
  const elements = getArticleCatalogElements(root);
  if (!elements) return;
  const locale = root.dataset.catalogLocale === 'es' ? 'es' : 'en';
  const copy = getArticleCatalogCopy(elements, locale);
  renderArticleCatalogLoading(elements, copy);
  let restoreCatalogView = null;
  window.addEventListener('popstate', () => {
    if (restoreCatalogView) restoreCatalogView();
    else updateArticleCatalogLanguageLink(locale);
  });
  updateArticleCatalogLanguageLink(locale);

  const snapshot = await loadSharedSnapshot(root.dataset.catalogSource);
  const group = snapshot?.groups?.articles;
  if (!group || group.definitionVersion !== 2) {
    renderArticleCatalogUnavailable(elements, copy, group?.definitionVersion === 1);
    return;
  }

  elements.status.textContent = '';
  elements.status.hidden = true;
  elements.collectedDate.textContent = formatCollectedDate(group.collectedAt, locale);
  elements.coverage.textContent = group.sources.map(({ label }) => label).join(', ');
  setArticleCatalogControlsDisabled(elements, false);
  if (elements.fallback) elements.fallback.hidden = true;
  root.setAttribute('aria-busy', 'false');
  const restoreFromUrl = () => {
    const { view } = readArticleCatalogUrlState();
    setArticleCatalogControls(elements, view);
    renderArticleCatalogPage(elements, snapshot, locale, copy, view);
    writeArticleCatalogUrl(view, 'replaceState');
    updateArticleCatalogLanguageLink(locale);
    return view;
  };
  let currentView = restoreFromUrl();

  const commitControls = (method, query = currentView.query) => {
    const nextView = readArticleCatalogControls(elements, query);
    const sameControls = nextView.query === currentView.query
      && nextView.language === currentView.language
      && nextView.sort === currentView.sort
      && nextView.size === currentView.size;
    if (sameControls && nextView.page === currentView.page) return;
    renderArticleCatalogPage(elements, snapshot, locale, copy, nextView);
    writeArticleCatalogUrl(nextView, method);
    updateArticleCatalogLanguageLink(locale);
    currentView = nextView;
  };

  elements.query.addEventListener('input', () => commitControls('replaceState', elements.query.value));

  elements.language.addEventListener('change', () => {
    commitControls('pushState');
  });
  elements.sort.addEventListener('change', () => {
    commitControls('pushState');
  });
  elements.size.addEventListener('change', () => {
    commitControls('pushState');
  });
  elements.previous.addEventListener('click', () => {
    if (currentView.page <= 1) return;
    const nextView = { ...currentView, page: currentView.page - 1 };
    renderArticleCatalogPage(elements, snapshot, locale, copy, nextView);
    writeArticleCatalogUrl(nextView, 'pushState');
    updateArticleCatalogLanguageLink(locale);
    currentView = nextView;
  });
  elements.next.addEventListener('click', () => {
    if (elements.next.disabled) return;
    const nextView = { ...currentView, page: currentView.page + 1 };
    renderArticleCatalogPage(elements, snapshot, locale, copy, nextView);
    writeArticleCatalogUrl(nextView, 'pushState');
    updateArticleCatalogLanguageLink(locale);
    currentView = nextView;
  });
  restoreCatalogView = () => { currentView = restoreFromUrl(); };
}

const section = document.getElementById('content-stats');
if (section) void loadContentStats(section);
const articleCatalog = document.getElementById('article-catalog');
if (articleCatalog) void loadArticleCatalog(articleCatalog);
