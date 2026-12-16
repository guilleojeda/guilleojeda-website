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
const contentReachCopy = {
  en: {
    unavailable: 'Recorded views and attendance are unavailable.',
    loading: 'Loading recorded views and attendance…',
    units: { views: 'views', attendances: 'attendances', 'views-and-attendances': 'views and attendances' },
    languages: { all: 'All languages', en: 'English', es: 'Spanish', unassigned: 'Unassigned' },
    formats: { all: 'All formats', articles: 'Articles', recordings: 'Recordings', attendance: 'Attendance' },
    periods: {
      total: 'Recorded total',
      '7d': 'Last 7 days',
      '30d': 'Last 30 days',
      '90d': 'Last 90 days',
      '12m': 'Last 12 months',
      ytd: 'Year to date'
    },
    coverage: { complete: 'Complete coverage', partial: 'Partial coverage', unavailable: 'No data' },
    observed: 'Observed',
    range: 'Reporting interval',
    windows: 'Reporting windows',
    from: 'Tracking starts',
    basis: {
      period: 'period report',
      'recorded-total': 'recorded total',
      cumulative: 'cumulative counter',
      manual: 'manual observation'
    },
    unknown: 'No data',
    lastReport: 'Last compatible report',
    eventRecordings: 'Full-event recordings',
    eventRecording: 'recorded views',
    eventObserved: 'Observed',
    eventCoverage: 'Coverage',
    sources: { youtube: 'YouTube', 'talk-attendance': 'Talk attendance' },
    qualifications: { sampled: 'sampled', thresholding: 'thresholding', 'other-row': 'other row' },
    partial: 'partial',
    announce: (value, unit, coverage, language, period) => `${value} ${unit}, ${coverage}, ${language}, ${period}`
  },
  es: {
    unavailable: 'Las vistas y asistencias registradas no están disponibles.',
    loading: 'Cargando vistas y asistencias registradas…',
    units: { views: 'vistas', attendances: 'asistencias', 'views-and-attendances': 'vistas y asistencias' },
    languages: { all: 'Ambos', en: 'Inglés', es: 'Español', unassigned: 'Sin idioma asignado' },
    formats: { all: 'Todos los formatos', articles: 'Artículos', recordings: 'Grabaciones', attendance: 'Asistencia' },
    periods: {
      total: 'Total registrado',
      '7d': 'Últimos 7 días',
      '30d': 'Últimos 30 días',
      '90d': 'Últimos 90 días',
      '12m': 'Últimos 12 meses',
      ytd: 'Año hasta la fecha'
    },
    coverage: { complete: 'Cobertura completa', partial: 'Cobertura parcial', unavailable: 'Sin datos' },
    observed: 'Observación',
    range: 'Intervalo informado',
    windows: 'Intervalos informados',
    from: 'Inicio del registro',
    basis: {
      period: 'reporte del período',
      'recorded-total': 'total registrado',
      cumulative: 'contador acumulado',
      manual: 'observación manual'
    },
    unknown: 'Sin datos',
    lastReport: 'Último reporte compatible',
    eventRecordings: 'Grabaciones de eventos completos',
    eventRecording: 'vistas registradas',
    eventObserved: 'Observación',
    eventCoverage: 'Cobertura',
    sources: { youtube: 'YouTube', 'talk-attendance': 'Asistencia de charlas' },
    qualifications: { sampled: 'muestreo', thresholding: 'umbral', 'other-row': 'otras filas' },
    partial: 'parcial',
    announce: (value, unit, coverage, language, period) => `${value} ${unit}, ${coverage}, ${language}, ${period}`
  }
};
// Keep Forem's reserved route collisions aligned with the build and collector validators.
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
const newsletterEmailMetricLabels = {
  en: { opens: 'Email opens', clicks: 'Verified email clicks' },
  es: { opens: 'Aperturas de emails', clicks: 'Clics verificados en emails' }
};
const videosCopy = {
  en: {
    noData: 'No data',
    partial: 'Partial coverage',
    languageNote: (count) => `Only videos with a confirmed language are shown. ${count} unassigned ${count === 1 ? 'video appears' : 'videos appear'} only under All.`,
    recordingCount: (count) => `${new Intl.NumberFormat('en').format(count)} ${count === 1 ? 'session recording' : 'session recordings'}`,
    historical: 'historical total'
  },
  es: {
    noData: 'Sin datos',
    partial: 'Cobertura parcial',
    languageNote: (count) => `Solo se incluyen videos con idioma confirmado. ${count} ${count === 1 ? 'video sin idioma asignado aparece' : 'videos sin idioma asignado aparecen'} solo en Todos.`,
    recordingCount: (count) => `${new Intl.NumberFormat('es').format(count)} ${count === 1 ? 'grabación de sesión' : 'grabaciones de sesiones'}`,
    historical: 'total histórico'
  }
};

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
  recordings: new Map([['youtube', 'YouTube']]),
  attendance: new Map([['talk-attendance', 'Talk attendance']])
});
const contentReachV2Units = Object.freeze({
  articles: 'views',
  recordings: 'views',
  attendance: 'attendances',
  all: 'views-and-attendances'
});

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
  if (!isRecord(value) || !['articles', 'recordings', 'attendance'].includes(value.format)
    || (resultFormat !== 'all' && value.format !== resultFormat)
    || !['en', 'es', 'unassigned'].includes(value.language)
    || (resultLanguage !== 'all' && value.language !== resultLanguage)
    || !contentReachV2SourceFormats[value.format]?.has(value.sourceId)
    || !(value.value === null || isNonnegativeCount(value.value))) return null;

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
    ? ['cumulative', 'recorded-total', 'manual']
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
  if (!isRecord(value) || !knownContentReachFormats.includes(value.format)
    || value.period !== period
    || value.language !== language
    || value.unit !== contentReachV2Units[value.format]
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
    || value.results.length !== knownContentReachPeriods.length * knownContentReachLanguages.length * knownContentReachFormats.length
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
      || !knownContentReachFormats.includes(result?.format)) return null;
    const key = `${result.period}/${result.language}/${result.format}`;
    if (resultMap.has(key)) return null;
    const validated = validateContentReachV2Result(result, result.period, result.language);
    if (!validated) return null;
    resultMap.set(key, validated);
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
      const componentContributions = [...articles.contributions, ...recordings.contributions, ...attendance.contributions];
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
      const values = [articles, recordings, attendance].map(({ value }) => value);
      const expectedValue = values.every((item) => item === null)
        ? null
        : values.reduce((sum, item) => sum + (item ?? 0), 0);
      const combinedKnownValues = all.contributions.filter(({ value }) => value !== null);
      const combinedValue = combinedKnownValues.length === 0
        ? null
        : combinedKnownValues.reduce((sum, item) => sum + item.value, 0);
      if (all.value !== expectedValue || all.value !== combinedValue) return null;
    }
    for (const format of ['articles', 'recordings', 'attendance']) {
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
      const intervals = knownContentReachLanguages.flatMap((language) => knownContentReachFormats.map((format) => {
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
  // Dated Talks identify current aggregates with no data from a configured source.
  snapshot.hasDatedTalks = snapshot.groups.talks?.definitionVersion === 2;
  snapshot.newsletterEmailFamiliesPresent = {
    newsletterEmailOpens: Object.hasOwn(value.groups, 'newsletterEmailOpens'),
    newsletterEmailVerifiedClicks: Object.hasOwn(value.groups, 'newsletterEmailVerifiedClicks')
  };
  return snapshot;
}

function getNewsletterEmailElements(section, attribute, family, valueField) {
  const selector = `[data-stats-newsletter-email-${attribute}]`;
  const region = section.querySelector(selector);
  if (!region) return null;

  return {
    region,
    family,
    valueField,
    attributePrefix: `data-stats-newsletter-email-${attribute}`,
    label: region.querySelector('h4'),
    status: region.querySelector(`[data-stats-newsletter-email-${attribute}-status]`),
    results: region.querySelector(`[data-stats-newsletter-email-${attribute}-results]`),
    value: region.querySelector(`[data-stats-newsletter-email-${attribute}-value]`),
    historyLabel: region.querySelector(`[data-stats-newsletter-email-${attribute}-history-label]`),
    coverage: region.querySelector(`[data-stats-newsletter-email-${attribute}-coverage]`),
    interval: region.querySelector(`[data-stats-newsletter-email-${attribute}-interval]`),
    collectedDate: region.querySelector(`[data-stats-newsletter-email-${attribute}-collected-date]`)
  };
}

function getNewsletterSentElements(section) {
  const region = section.querySelector('[data-stats-newsletter-sent]');
  if (!region) return null;

  return {
    region,
    attributePrefix: 'data-stats-newsletter-sent',
    heading: region.querySelector('#content-stats-newsletter-sent-title'),
    status: region.querySelector('[data-stats-newsletter-sent-status]'),
    results: region.querySelector('[data-stats-newsletter-sent-results]'),
    value: region.querySelector('[data-stats-newsletter-sent-value]'),
    totalLabel: region.querySelector('[data-stats-newsletter-sent-label]'),
    coverage: region.querySelector('[data-stats-newsletter-sent-coverage]'),
    collectedDate: region.querySelector('[data-stats-newsletter-sent-collected-date]')
  };
}

function getElements(section) {
  const reportStatus = section.querySelector('[data-stats-report-status]');
  const contentReachRegion = section.querySelector('[data-content-reach]');
  const contentReach = contentReachRegion ? {
    region: contentReachRegion,
    language: contentReachRegion.querySelector('[data-reach-language]'),
    format: contentReachRegion.querySelector('[data-reach-format]'),
    period: contentReachRegion.querySelector('[data-reach-period]'),
    value: contentReachRegion.querySelector('[data-reach-value]'),
    unit: contentReachRegion.querySelector('[data-reach-unit]'),
    formatSummary: (() => {
      const region = contentReachRegion.querySelector('[data-reach-format-summary]');
      if (!region) return null;
      return {
        region,
        values: Object.fromEntries(['articles', 'recordings', 'attendance'].map((format) => [format, {
          value: region.querySelector(`[data-reach-format-summary-value="${format}"]`),
          unit: region.querySelector(`[data-reach-format-summary-unit="${format}"]`)
        }]))
      };
    })(),
    coverage: contentReachRegion.querySelector('[data-reach-coverage]'),
    interval: contentReachRegion.querySelector('[data-reach-interval]'),
    eventRecordings: contentReachRegion.querySelector('[data-reach-event-recordings]'),
    eventRecordingsList: contentReachRegion.querySelector('[data-reach-event-recordings-list]'),
    contributions: contentReachRegion.querySelector('[data-reach-contributions]'),
    status: contentReachRegion.querySelector('[data-reach-status]')
  } : null;
  const cards = Object.fromEntries(knownKinds.map((kind) => {
    const card = section.querySelector(`[data-stats-kind="${kind}"]`);
    if (!card) return [kind, null];
    const countLabel = card.querySelector('[data-stats-count-label]');
    return [kind, {
      card,
      status: card.querySelector('[data-stats-status]'),
      results: card.querySelector('[data-stats-results]'),
      count: card.querySelector('[data-stats-count]'),
      countLabel,
      baseCountLabel: countLabel?.textContent ?? '',
      coverage: card.querySelector('[data-stats-coverage]'),
      collectedDate: card.querySelector('[data-stats-collected-date]'),
      uncertaintyLive: card.querySelector('[data-stats-inventory-uncertainty-live]')
    }];
  }));

  const videosRegion = section.querySelector('[data-stats-videos]');
  const videos = videosRegion ? {
    region: videosRegion,
    status: videosRegion.querySelector('[data-stats-videos-status]'),
    results: videosRegion.querySelector('[data-stats-videos-results]'),
    count: videosRegion.querySelector('[data-stats-videos-count]'),
    totalViews: videosRegion.querySelector('[data-stats-videos-total-views]'),
    coverage: videosRegion.querySelector('[data-stats-videos-coverage]'),
    sessions: videosRegion.querySelector('[data-stats-videos-sessions]'),
    other: videosRegion.querySelector('[data-stats-videos-other]'),
    events: videosRegion.querySelector('[data-stats-videos-events]'),
    observed: videosRegion.querySelector('[data-stats-videos-observed]')
  } : null;
  const talksVideoReach = section.querySelector('[data-stats-talks-video-reach]');
  const talksVideo = talksVideoReach ? {
    region: talksVideoReach,
    recordingsValue: talksVideoReach.querySelector('[data-stats-talks-recordings-value]'),
    recordingsNote: talksVideoReach.querySelector('[data-stats-talks-recordings-note]')
  } : null;

  const viewsRegion = section.querySelector('[data-stats-views]');
  const views = viewsRegion ? {
    region: viewsRegion,
    status: viewsRegion.querySelector('[data-stats-views-status]'),
    results: viewsRegion.querySelector('[data-stats-views-results]'),
    value: viewsRegion.querySelector('[data-stats-views-value]'),
    coverage: viewsRegion.querySelector('[data-stats-views-coverage]'),
    interval: viewsRegion.querySelector('[data-stats-views-interval]'),
    collectedDate: viewsRegion.querySelector('[data-stats-views-collected-date]'),
    qualifications: viewsRegion.querySelector('[data-stats-views-qualifications]')
  } : null;

  const builderViewsRegion = section.querySelector('[data-stats-builder-views]');
  const builderViews = builderViewsRegion ? {
    region: builderViewsRegion,
    status: builderViewsRegion.querySelector('[data-stats-builder-views-status]'),
    result: builderViewsRegion.querySelector('[data-stats-builder-views-result]'),
    value: builderViewsRegion.querySelector('[data-stats-builder-views-value]'),
    coverage: builderViewsRegion.querySelector('[data-stats-builder-views-coverage]'),
    since: builderViewsRegion.querySelector('[data-stats-builder-views-since]'),
    collectedDate: builderViewsRegion.querySelector('[data-stats-builder-views-collected-date]'),
    provenance: builderViewsRegion.querySelector('[data-stats-builder-views-provenance]')
  } : null;

  const searchRegion = section.querySelector('[data-stats-search]');
  const search = searchRegion ? {
    region: searchRegion,
    status: searchRegion.querySelector('[data-stats-search-status]'),
    results: searchRegion.querySelector('[data-stats-search-results]'),
    value: searchRegion.querySelector('[data-stats-search-value]'),
    unit: searchRegion.querySelector('[data-stats-search-unit]'),
    baseUnit: searchRegion.querySelector('[data-stats-search-unit]')?.textContent ?? '',
    coverage: searchRegion.querySelector('[data-stats-search-coverage]'),
    interval: searchRegion.querySelector('[data-stats-search-interval]'),
    collectedLabel: searchRegion.querySelector('[data-stats-search-collected-label]'),
    baseCollectedLabel: searchRegion.querySelector('[data-stats-search-collected-label]')?.textContent ?? '',
    collectedDate: searchRegion.querySelector('[data-stats-search-collected-date]')
  } : null;

  const directoryViewsRegion = section.querySelector('[data-stats-directory-views]');
  const directoryViews = directoryViewsRegion ? {
    region: directoryViewsRegion,
    status: directoryViewsRegion.querySelector('[data-stats-directory-views-status]'),
    results: directoryViewsRegion.querySelector('[data-stats-directory-views-results]'),
    value: directoryViewsRegion.querySelector('[data-stats-directory-views-value]'),
    coverage: directoryViewsRegion.querySelector('[data-stats-directory-views-coverage]'),
    interval: directoryViewsRegion.querySelector('[data-stats-directory-views-interval]'),
    collectedDate: directoryViewsRegion.querySelector('[data-stats-directory-views-collected-date]'),
    qualifications: directoryViewsRegion.querySelector('[data-stats-directory-views-qualifications]')
  } : null;

  const directoryOutboundClicksRegion = section.querySelector('[data-stats-directory-outbound-clicks]');
  const directoryOutboundClicks = directoryOutboundClicksRegion ? {
    card: directoryViewsRegion,
    region: directoryOutboundClicksRegion,
    status: directoryOutboundClicksRegion.querySelector('[data-stats-directory-outbound-clicks-status]'),
    results: directoryOutboundClicksRegion.querySelector('[data-stats-directory-outbound-clicks-results]'),
    value: directoryOutboundClicksRegion.querySelector('[data-stats-directory-outbound-clicks-value]'),
    coverage: directoryOutboundClicksRegion.querySelector('[data-stats-directory-outbound-clicks-coverage]'),
    interval: directoryOutboundClicksRegion.querySelector('[data-stats-directory-outbound-clicks-interval]'),
    collectedDate: directoryOutboundClicksRegion.querySelector('[data-stats-directory-outbound-clicks-collected-date]'),
    qualifications: directoryOutboundClicksRegion.querySelector('[data-stats-directory-outbound-clicks-qualifications]')
  } : null;

  return {
    reportStatus,
    contentReach,
    cards,
    overviewRegion: section.querySelector('[data-stats-overview]'),
    overview: Object.fromEntries(knownKinds.map((kind) => [
      kind,
      section.querySelector(`[data-stats-overview-value="${kind}"]`)
    ])),
    selector: section.querySelector('[data-stats-language]'),
    periodSelector: section.querySelector('[data-stats-period]'),
    videosLanguageNote: section.querySelector('[data-stats-videos-language-note]'),
    totalOption: section.querySelector('[data-stats-period]')?.querySelector('[value="total"]') ?? null,
    newsletterEmailsSent: getNewsletterSentElements(section),
    newsletterEmailOpens: getNewsletterEmailElements(section, 'opens', 'newsletterEmailOpens', 'opens'),
    newsletterEmailVerifiedClicks: getNewsletterEmailElements(section, 'verified-clicks', 'newsletterEmailVerifiedClicks', 'clicks'),
    videos,
    talksVideo,
    views,
    builderViews,
    search,
    directoryViews,
    directoryOutboundClicks
  };
}

function getLocale(section) {
  return section.dataset.statsLocale === 'es' ? 'es' : 'en';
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

function inventoryPeriodBounds(collectedAt, period) {
  const end = dateInTimeZone(collectedAt, 'America/Argentina/Cordoba');
  if (period === 'total') return { start: null, end };
  const start = calendarPeriodStart(end, period);
  return start ? { start, end } : null;
}

function localizeSource(source, locale) {
  if (source.id === supportedCuratedSource.id && locale === 'es') return 'Inventario del sitio web';
  return source.label;
}

function renderOverviewLoading(locale, elements) {
  for (const kind of knownKinds) {
    const value = elements.overview[kind];
    if (value) {
      value.textContent = locale === 'es' ? 'Cargando…' : 'Loading…';
      value.setAttribute('data-stats-overview-state', 'loading');
    }
  }
  elements.overviewRegion?.setAttribute('aria-busy', 'true');
}

function renderOverview(snapshot, locale, elements) {
  for (const kind of knownKinds) {
    const value = elements.overview[kind];
    if (!value) continue;

    const group = snapshot?.groups?.[kind];
    const count = kind === 'newsletter' ? group?.subscribers : group?.counts?.all;
    if (Number.isSafeInteger(count)) {
      value.textContent = new Intl.NumberFormat(locale).format(count);
      value.setAttribute('data-stats-overview-state', 'value');
    } else {
      value.textContent = locale === 'es' ? 'No disponible' : 'Unavailable';
      value.setAttribute('data-stats-overview-state', 'unavailable');
    }
  }
  elements.overviewRegion?.setAttribute('aria-busy', 'false');
}

function contentReachElementsReady(elements) {
  const reach = elements.contentReach;
  return Boolean(reach?.region && reach.language && reach.period && reach.value
    && reach.coverage && reach.contributions && reach.status);
}

function clearContentReach(reach) {
  reach.value.textContent = '';
  if (reach.unit) reach.unit.hidden = true;
  if (reach.formatSummary?.region) {
    reach.formatSummary.region.hidden = true;
    for (const { value, unit } of Object.values(reach.formatSummary.values)) {
      if (value) value.textContent = '';
      if (unit) unit.textContent = '';
    }
  }
  reach.coverage.textContent = '';
  if (reach.interval) {
    reach.interval.textContent = '';
    reach.interval.hidden = true;
  }
  reach.contributions.replaceChildren();
  if (reach.eventRecordingsList) reach.eventRecordingsList.replaceChildren();
  if (reach.eventRecordings) reach.eventRecordings.hidden = true;
}

function renderContentReachLoading(reach, locale) {
  clearContentReach(reach);
  reach.language.disabled = true;
  if (reach.format) reach.format.disabled = true;
  reach.period.disabled = true;
  reach.status.textContent = contentReachCopy[locale].loading;
  reach.status.setAttribute('data-reach-state', 'loading');
  reach.status.hidden = false;
  reach.region.setAttribute('aria-busy', 'true');
}

function renderContentReachUnavailable(reach, locale, { disableControls = true } = {}) {
  clearContentReach(reach);
  reach.language.disabled = disableControls;
  if (reach.format) reach.format.disabled = disableControls;
  reach.period.disabled = disableControls;
  const message = reach.region.dataset.reachUnavailable?.trim() || contentReachCopy[locale].unavailable;
  reach.status.textContent = message;
  reach.status.setAttribute('data-reach-state', 'unavailable');
  reach.status.hidden = false;
  reach.coverage.textContent = message;
  reach.region.setAttribute('aria-busy', 'false');
}

function contentReachContributionDates(contribution, locale, copy) {
  const details = [];
  if (Array.isArray(contribution.windows)) {
    details.push(`${copy.windows}: ${contribution.windows.map((window) =>
      `${formatDateOnly(window.startDate, locale)} – ${formatDateOnly(window.endDate, locale)}, ${window.timeZone}`).join(' - ')}`);
  } else if (Object.hasOwn(contribution, 'startDate') && Object.hasOwn(contribution, 'endDate')) {
    details.push(`${copy.range}: ${formatDateOnly(contribution.startDate, locale)} – ${formatDateOnly(contribution.endDate, locale)}, ${contribution.timeZone}`);
  } else if (Object.hasOwn(contribution, 'startDate')) {
    details.push(`${copy.from}: ${formatDateOnly(contribution.startDate, locale)}`);
  }
  if (Object.hasOwn(contribution, 'lastReport')) {
    const report = contribution.lastReport;
    details.push(`${copy.lastReport}: ${formatDateOnly(report.startDate, locale)} – ${formatDateOnly(report.endDate, locale)}, ${report.timeZone} - ${copy.observed}: ${formatCollectedDate(report.observedAt, locale)}`);
  }
  if (Object.hasOwn(contribution, 'observedAt')) {
    details.push(`${copy.observed}: ${formatCollectedDate(contribution.observedAt, locale)}`);
  }
  if (Object.hasOwn(contribution, 'basis')) details.push(copy.basis[contribution.basis] || contribution.basis);
  if (contribution.partial === true) details.push(copy.partial);
  if (Array.isArray(contribution.qualifications) && contribution.qualifications.length > 0) {
    details.push(contribution.qualifications.map((qualification) => copy.qualifications[qualification] || qualification).join(', '));
  }
  return details.join(' - ');
}

function renderContentReachContribution(contribution, locale) {
  const copy = contentReachCopy[locale];
  const row = document.createElement('li');
  row.className = 'content-stats-reach-contribution';

  const value = document.createElement('span');
  value.className = 'content-stats-reach-contribution-value';
  const source = copy.sources[contribution.sourceId]
    || supportedArticleSources.get(contribution.sourceId)
    || contribution.sourceId;
  const languageLabel = copy.languages[contribution.language] || contribution.language;
  const contributionValue = Object.hasOwn(contribution, 'value') ? contribution.value : contribution.views;
  const unit = contribution.format === 'attendance' ? copy.units.attendances : copy.units.views;
  const number = contributionValue === null ? copy.unknown : `${new Intl.NumberFormat(locale).format(contributionValue)} ${unit}`;
  value.textContent = `${source}, ${languageLabel}: ${number}`;
  row.appendChild(value);

  const details = contentReachContributionDates(contribution, locale, copy);
  if (details) {
    const meta = document.createElement('span');
    meta.className = 'content-stats-reach-contribution-meta';
    meta.textContent = details;
    row.appendChild(meta);
  }
  return row;
}

function renderContentReachEventRecordings(reach, group, selectedLanguage, selectedPeriod, locale) {
  if (!reach.eventRecordings || !Array.isArray(group?.eventRecordings)) return;
  const list = reach.eventRecordingsList || reach.eventRecordings;
  list.replaceChildren();
  reach.eventRecordings.hidden = true;
  if (selectedPeriod !== 'total') return;
  const records = group.eventRecordings.filter((recording) =>
    selectedLanguage === 'all' || recording.language === selectedLanguage);
  if (records.length === 0) return;
  const copy = contentReachCopy[locale];
  list.replaceChildren(...records.map((recording) => {
    const row = document.createElement('li');
    const language = copy.languages[recording.language] || recording.language;
    const value = recording.views === null
      ? copy.unknown
      : `${new Intl.NumberFormat(locale).format(recording.views)} ${copy.eventRecording}`;
    const coverage = copy.coverage[recording.coverage] || recording.coverage;
    const observation = recording.observedAt
      ? ` - ${copy.eventObserved}: ${formatCollectedDate(recording.observedAt, locale)}`
      : '';
    row.textContent = `${language}: ${value} - ${copy.eventCoverage}: ${coverage}${observation}`;
    return row;
  }));
  reach.eventRecordings.hidden = false;
}

function renderContentReachFormatSummary(reach, group, selectedLanguage, selectedPeriod, locale) {
  const summary = reach.formatSummary;
  if (!summary?.region) return;
  summary.region.hidden = true;
  if (group.definitionVersion !== 2 || reach.format?.value !== 'all') return;

  const rows = ['articles', 'recordings', 'attendance'].map((format) => group.results.find(({ period, language, format: rowFormat }) =>
    period === selectedPeriod && language === selectedLanguage && rowFormat === format));
  if (rows.some((row) => !row)) return;

  const copy = contentReachCopy[locale];
  rows.forEach((row, index) => {
    const format = ['articles', 'recordings', 'attendance'][index];
    const fields = summary.values[format];
    if (!fields) return;
    const value = Object.hasOwn(row, 'value') ? row.value : row.views;
    if (fields.value) fields.value.textContent = value === null
      ? copy.unknown
      : new Intl.NumberFormat(locale).format(value);
    if (fields.unit) fields.unit.textContent = value === null
      ? ''
      : copy.units[row.unit] || row.unit;
  });
  summary.region.hidden = false;
}

function renderContentReach(snapshot, locale, elements) {
  if (!contentReachElementsReady(elements)) return;
  const reach = elements.contentReach;
  const group = snapshot?.contentReach;
  if (!group) {
    renderContentReachUnavailable(reach, locale);
    return;
  }

  const selectedLanguage = knownContentReachLanguages.includes(reach.language.value)
    ? reach.language.value : 'all';
  const selectedFormat = reach.format && knownContentReachFormats.includes(reach.format.value)
    ? reach.format.value : 'all';
  const selectedPeriod = knownContentReachPeriods.includes(reach.period.value)
    ? reach.period.value : 'total';
  const effectiveFormat = group.definitionVersion === 1 ? 'articles' : selectedFormat;
  const result = group.results.find(({ period, language, format }) => period === selectedPeriod
    && language === selectedLanguage && format === effectiveFormat);
  if (!result) {
    renderContentReachUnavailable(reach, locale, { disableControls: false });
    return;
  }

  const copy = contentReachCopy[locale];
  const coverage = copy.coverage[result.coverage];
  const periodLabel = copy.periods[selectedPeriod];
  const languageLabel = copy.languages[selectedLanguage];
  reach.language.disabled = false;
  if (reach.format) reach.format.disabled = group.definitionVersion === 1;
  reach.period.disabled = false;
  const value = Object.hasOwn(result, 'value') ? result.value : result.views;
  const unit = copy.units[result.unit] || result.unit;
  reach.value.textContent = value === null ? '' : new Intl.NumberFormat(locale).format(value);
  if (reach.unit) {
    reach.unit.textContent = unit;
    reach.unit.hidden = value === null;
  }
  reach.coverage.textContent = coverage;
  if (reach.interval && result.interval) {
    reach.interval.textContent = `${copy.range}: ${formatDateOnly(result.interval.startDate, locale)} – ${formatDateOnly(result.interval.endDate, locale)}`;
    reach.interval.hidden = false;
  } else if (reach.interval) {
    reach.interval.textContent = '';
    reach.interval.hidden = true;
  }
  renderContentReachFormatSummary(reach, group, selectedLanguage, selectedPeriod, locale);
  reach.contributions.replaceChildren(...result.contributions.map((contribution) =>
    renderContentReachContribution(contribution, locale)));
  renderContentReachEventRecordings(reach, group, selectedLanguage, selectedPeriod, locale);
  reach.status.textContent = value === null
    ? `${copy.unavailable} ${languageLabel}, ${periodLabel}.`
    : copy.announce(new Intl.NumberFormat(locale).format(value), unit, coverage, languageLabel, periodLabel);
  reach.status.setAttribute('data-reach-state', 'ready');
  reach.status.hidden = false;
  reach.region.setAttribute('aria-busy', 'false');
}

const editorialUnavailableCopy = {
  en: {
    noPeriodData: 'No data for this period.',
    recordedTotal: 'Recorded total',
    articleUncertain: (count) => `${count} ${count === 1 ? 'article is' : 'articles are'} without a date.`,
    talkUncertain: (count) => `${count} ${count === 1 ? 'talk or session has' : 'talks or sessions have'} an uncertain date.`
  },
  es: {
    noPeriodData: 'No hay datos para este período.',
    recordedTotal: 'Total registrado',
    articleUncertain: (count) => `${count} ${count === 1 ? 'artículo está' : 'artículos están'} sin fecha.`,
    talkUncertain: (count) => `${count} ${count === 1 ? 'charla o sesión tiene' : 'charlas o sesiones tienen'} una fecha incierta.`
  }
};

function clearEditorialMetadata(elements) {
  if (elements.uncertaintyLive) {
    elements.uncertaintyLive.textContent = '';
    elements.uncertaintyLive.hidden = true;
  }
}

function editorialLiveSentence(elements, locale, count, intervalLabel, uncertaintyText = '') {
  const summary = `${new Intl.NumberFormat(locale).format(count)} ${elements.baseCountLabel}, ${intervalLabel}`;
  return uncertaintyText ? `${summary}. ${uncertaintyText}` : summary;
}

function renderEditorialUnavailable(elements, locale) {
  elements.card.hidden = false;
  elements.results.hidden = true;
  elements.count.textContent = '';
  elements.countLabel.textContent = elements.baseCountLabel;
  elements.coverage.textContent = '';
  elements.collectedDate.textContent = '';
  clearEditorialMetadata(elements);
  const noPeriodData = elements.card.dataset.statsPeriodUnavailable?.trim()
    || editorialUnavailableCopy[locale].noPeriodData;
  elements.status.textContent = noPeriodData;
  elements.status.hidden = false;
  elements.card.setAttribute('aria-busy', 'false');
  return `${elements.baseCountLabel}: ${noPeriodData}`;
}

function articleRecordDate(record) {
  return record.publishedAt === null ? null : record.publishedAt.slice(0, 10);
}

function inInclusiveRange(date, bounds) {
  return date !== null && date >= bounds.start && date <= bounds.end;
}

function countEditorialPeriod(group, kind, language, bounds) {
  let count = 0;
  let uncertain = 0;
  const matchesLanguage = (value) => language === 'all' || value === language;

  if (kind === 'articles') {
    for (const record of group.records) {
      if (!matchesLanguage(record.language)) continue;
      const date = articleRecordDate(record);
      if (date === null) uncertain += 1;
      else if (inInclusiveRange(date, bounds)) count += 1;
    }
    return { count, uncertain };
  }

  for (const occurrence of group.occurrences) {
    if (!matchesLanguage(occurrence.language)) continue;
    if (occurrence.delivery === null) {
      uncertain += 1;
      continue;
    }
    const { earliest, latest } = occurrence.delivery;
    if (earliest >= bounds.start && latest <= bounds.end) count += 1;
    else if (earliest <= bounds.end && latest >= bounds.start) uncertain += 1;
  }
  return { count, uncertain };
}

function renderEditorialGroup(group, locale, language, elements, kind, period) {
  if (period !== 'total' && group.definitionVersion !== 2) {
    return renderEditorialUnavailable(elements, locale);
  }

  const bounds = inventoryPeriodBounds(group.collectedAt, period);
  if (!bounds) {
    return renderEditorialUnavailable(elements, locale);
  }

  const result = period === 'total'
    ? { count: group.counts[language], uncertain: 0 }
    : countEditorialPeriod(group, kind, language, bounds);
  const coverage = group.sources.map((source) => localizeSource(source, locale)).join(', ');
  const collectionDate = formatDateOnly(bounds.end, locale);
  renderCount(result.count, coverage, collectionDate, locale, elements);
  const intervalLabel = period === 'total'
    ? `${editorialUnavailableCopy[locale].recordedTotal} - ${collectionDate}`
    : `${formatDateOnly(bounds.start, locale)} – ${collectionDate}`;
  elements.countLabel.textContent = `${elements.baseCountLabel}, ${intervalLabel}`;
  const uncertaintyText = result.uncertain > 0
    ? (kind === 'articles'
      ? editorialUnavailableCopy[locale].articleUncertain(result.uncertain)
      : editorialUnavailableCopy[locale].talkUncertain(result.uncertain))
    : '';
  if (elements.uncertaintyLive) {
    elements.uncertaintyLive.textContent = uncertaintyText;
    elements.uncertaintyLive.hidden = result.uncertain === 0;
  }
  return editorialLiveSentence(elements, locale, result.count, intervalLabel, uncertaintyText);
}

function renderGroup(group, locale, language, elements, kind, period) {
  if ((kind === 'articles' || kind === 'talks') && group) {
    return renderEditorialGroup(group, locale, language, elements, kind, period);
  }
  const count = group.counts[language];
  const coverage = group.sources.map((source) => localizeSource(source, locale)).join(', ');
  renderCount(count, coverage, formatCollectedDate(group.collectedAt, locale), locale, elements);
  return null;
}

function renderCount(count, coverage, collectionDate, locale, elements) {
  elements.card.hidden = false;
  elements.count.textContent = new Intl.NumberFormat(locale).format(count);
  elements.coverage.textContent = coverage;
  elements.collectedDate.textContent = collectionDate;
  elements.results.hidden = false;
  elements.status.hidden = true;
  elements.status.textContent = '';
  elements.card.setAttribute('aria-busy', 'false');
}

function renderUnavailable(elements) {
  elements.card.hidden = false;
  elements.results.hidden = true;
  elements.count.textContent = '';
  elements.countLabel.textContent = elements.baseCountLabel;
  elements.coverage.textContent = '';
  elements.collectedDate.textContent = '';
  clearEditorialMetadata(elements);
  elements.status.textContent = elements.card.dataset.statsUnavailable?.trim() || 'Statistics are temporarily unavailable.';
  elements.status.hidden = false;
  elements.card.setAttribute('aria-busy', 'false');
  return elements.status.textContent;
}

function clearNewsletterSubscriber(elements, hidden = false) {
  elements.results.hidden = true;
  elements.count.textContent = '';
  elements.coverage.textContent = '';
  elements.collectedDate.textContent = '';
  elements.status.hidden = hidden;
  elements.status.textContent = '';
}

function renderNewsletter(snapshot, locale, language, elements) {
  const subscriber = snapshot?.groups?.newsletter ?? null;
  const sent = snapshot?.newsletterEmailsSent ?? null;
  const opens = snapshot?.newsletterEmailOpens ?? null;
  const verifiedClicks = snapshot?.newsletterEmailVerifiedClicks ?? null;
  // Input13/current-format snapshots use Talks v2. Legacy snapshots retain
  // their previous unavailable-card behavior when Beehiiv data is absent.
  const supportedLanguages = [
    ...(subscriber ? [subscriber.publication.language] : []),
    ...(sent ? ['en'] : []),
    ...(opens || verifiedClicks ? ['en'] : [])
  ];
  const hasSupportedNewsletterData = supportedLanguages.length > 0;
  const hasApplicableNewsletterData = language === 'all' || supportedLanguages.includes(language);

  const hideNewsletter = (language === 'es' && snapshot?.hasDatedTalks && !hasSupportedNewsletterData)
    || (language !== 'all' && hasSupportedNewsletterData && !hasApplicableNewsletterData);
  if (hideNewsletter) {
    elements.card.hidden = true;
    clearNewsletterSubscriber(elements, true);
    elements.card.setAttribute('aria-busy', 'false');
    return;
  }

  elements.card.hidden = false;
  const subscriberApplies = subscriber
    && (language === 'all' || subscriber.publication.language === language);
  if (subscriberApplies) {
    renderCount(subscriber.subscribers, subscriber.publication.label,
      formatCollectedDate(subscriber.collectedAt, locale), locale, elements);
  } else if (subscriber) {
    clearNewsletterSubscriber(elements, true);
    elements.card.setAttribute('aria-busy', 'false');
  } else {
    renderUnavailable(elements);
  }
}

function summarizeVideos(buckets) {
  const result = { count: 0, measured: 0, views: 0, partial: false };
  for (const bucket of buckets) {
    result.count += bucket.count;
    result.measured += bucket.measured;
    result.views += bucket.views ?? 0;
    result.partial ||= bucket.partial === true || bucket.measured < bucket.count;
  }
  return result;
}

function renderVideos(group, locale, language, { videos, talksVideo, videosLanguageNote }) {
  if (!videos) return;
  videos.region.setAttribute('aria-busy', 'false');
  videos.status.hidden = Boolean(group);
  videos.results.hidden = !group;
  if (talksVideo) talksVideo.region.hidden = !group;
  if (videosLanguageNote) videosLanguageNote.hidden = true;
  if (!group) {
    videos.status.textContent = videos.region.dataset.statsVideosUnavailable;
    return;
  }

  const copy = videosCopy[locale];
  const numbers = new Intl.NumberFormat(locale === 'es' ? 'es-AR' : 'en');
  const selected = language === 'all' ? Object.values(group.languages) : [group.languages[language]];
  const buckets = Object.fromEntries(allowedKeys.videoLanguage.map(key =>
    [key, summarizeVideos(selected.map(row => row[key]))]));
  const total = summarizeVideos(Object.values(buckets));
  function showViews(element, bucket) {
    const available = bucket.count === 0 || bucket.measured > 0;
    element.textContent = available ? numbers.format(bucket.views) : '-';
    element.setAttribute('aria-label', available ? element.textContent : copy.noData);
  }

  if (videosLanguageNote && language !== 'all') {
    const unassigned = summarizeVideos(Object.values(group.languages.unassigned)).count;
    videosLanguageNote.hidden = unassigned === 0;
    videosLanguageNote.textContent = unassigned ? copy.languageNote(unassigned) : '';
  }

  videos.count.textContent = numbers.format(total.count);
  showViews(videos.totalViews, total);
  for (const key of allowedKeys.videoLanguage) showViews(videos[key], buckets[key]);
  videos.coverage.textContent = total.count && !total.measured ? copy.noData
    : total.partial ? `${copy.partial} (${total.measured}/${total.count})` : '';
  videos.coverage.hidden = !videos.coverage.textContent;
  videos.observed.textContent = group.observedAt === null
    ? copy.noData
    : formatCollectedDate(group.observedAt, locale, 'America/Argentina/Cordoba');

  if (talksVideo) {
    const { sessions } = buckets;
    showViews(talksVideo.recordingsValue, sessions);
    const coverage = sessions.count && !sessions.measured ? copy.noData
      : sessions.partial ? copy.partial : '';
    talksVideo.recordingsNote.textContent = [copy.recordingCount(sessions.count), copy.historical, coverage]
      .filter(Boolean).join(', ');
  }
}

function renderAll(snapshot, locale, language, elements, refreshFixed = true) {
  const groups = snapshot?.groups ?? null;
  const period = knownViewPeriods.includes(elements.periodSelector?.value) ? elements.periodSelector.value : '12m';
  const editorialStatuses = [];
  for (const kind of knownKinds) {
    if (kind === 'newsletter') continue;
    if (kind === 'books' && !refreshFixed) continue;
    const card = elements.cards[kind];
    const group = groups?.[kind];
    if (!card || !group) {
      if (card) {
        const status = renderUnavailable(card);
        if (kind === 'articles' || kind === 'talks') editorialStatuses.push(status);
      }
      continue;
    }
    const status = renderGroup(group, locale, language, card, kind, period);
    if (status) editorialStatuses.push(status);
  }
  const newsletter = elements.cards.newsletter;
  if (newsletter && refreshFixed) renderNewsletter(snapshot, locale, language, newsletter);
  return editorialStatuses;
}

function newsletterEmailElementsReady(elements) {
  return Boolean(elements?.region && elements.status && elements.results && elements.value
    && elements.coverage && elements.interval && elements.collectedDate);
}

function clearNewsletterEmailResult(elements) {
  elements.value.textContent = '';
  if (elements.historyLabel) elements.historyLabel.hidden = true;
  elements.coverage.textContent = '';
  elements.interval.textContent = '';
  elements.collectedDate.textContent = '';
}

function newsletterEmailUnavailableFallback(locale, valueField) {
  if (valueField === 'opens') {
    return locale === 'es' ? 'Datos de aperturas de emails: no disponibles.' : 'Email open data are unavailable.';
  }
  return locale === 'es'
    ? 'Datos de clics verificados en emails: no disponibles.'
    : 'Verified email click data are unavailable.';
}

function renderNewsletterEmailLoading(elements) {
  if (!newsletterEmailElementsReady(elements)) return;
  elements.region.hidden = false;
  elements.results.hidden = true;
  clearNewsletterEmailResult(elements);
  elements.status.hidden = false;
}

function renderNewsletterEmailUnavailable(elements, locale, hidden = false, availability = null) {
  if (!newsletterEmailElementsReady(elements)) return;
  elements.region.hidden = hidden;
  elements.results.hidden = true;
  clearNewsletterEmailResult(elements);
  const genericCopy = elements.region.getAttribute(`${elements.attributePrefix}-unavailable`)?.trim()
    || newsletterEmailUnavailableFallback(locale, elements.valueField);
  const statusText = availability?.reason === 'missing' && availability.periodUnavailable
    ? locale === 'es' ? 'Sin datos para este período.' : 'No data for this period.'
    : activityUnavailableCopy(locale, availability, genericCopy);
  elements.status.textContent = hidden ? '' : statusText;
  elements.status.hidden = hidden;
  return hidden ? null : statusText;
}

function renderNewsletterEmailMetric(snapshot, locale, language, period, elements) {
  if (!newsletterEmailElementsReady(elements)) return null;
  if (language === 'es') {
    renderNewsletterEmailUnavailable(elements, locale, true);
    return null;
  }

  const records = snapshot?.[elements.family];
  const hasHistoryRecord = records && Object.hasOwn(records, 'total');
  const periodUnavailable = records?.definitionVersion === 2
    || snapshot?.newsletterEmailFamiliesPresent?.[elements.family] === false;
  const availability = period === 'total'
    ? (hasHistoryRecord && records.total
      ? classifyActivityAvailability(records, language, period, ['total'])
      : {
          reason: periodUnavailable || !records ? 'missing' : 'unsupported-total',
          periodUnavailable
        })
    : (() => {
        const result = classifyActivityAvailability(records, language, period, knownNewsletterEmailPeriods);
        return result && periodUnavailable ? { ...result, periodUnavailable } : result;
      })();
  if (availability) {
    const statusText = renderNewsletterEmailUnavailable(elements, locale, false, availability);
    const label = elements.label?.textContent?.trim()
      || newsletterEmailMetricLabels[locale][elements.valueField];
    return `${label}: ${statusText}`;
  }
  const record = records?.[period];

  const startDate = formatDateOnly(record.startDate, locale);
  const endDate = formatDateOnly(record.endDate, locale);
  const isHistory = period === 'total' && record.basis === 'reported-history';
  if (elements.historyLabel) elements.historyLabel.hidden = !isHistory;
  elements.region.hidden = false;
  const formattedValue = new Intl.NumberFormat(locale).format(record[elements.valueField]);
  elements.value.textContent = formattedValue;
  elements.coverage.textContent = record.publication.label;
  elements.interval.textContent = `${startDate} – ${endDate}, ${record.timeZone}`;
  elements.collectedDate.textContent = formatCollectedDate(record.collectedAt, locale);
  elements.results.hidden = false;
  elements.status.hidden = true;
  elements.status.textContent = '';
  const label = elements.label?.textContent?.trim()
    || newsletterEmailMetricLabels[locale][elements.valueField];
  const historyLabel = isHistory ? elements.historyLabel?.textContent?.trim() : '';
  const basis = historyLabel || record.publication.label;
  return `${label}, ${formattedValue} (${basis})`;
}

function renderNewsletterEmail(snapshot, locale, language, elements, period) {
  return [
    renderNewsletterEmailMetric(snapshot, locale, language, period, elements.newsletterEmailOpens),
    renderNewsletterEmailMetric(snapshot, locale, language, period, elements.newsletterEmailVerifiedClicks)
  ].filter(Boolean);
}

function newsletterSentElementsReady(elements) {
  return Boolean(elements?.region && elements.status && elements.results
    && elements.value && elements.coverage && elements.collectedDate);
}

function clearNewsletterSentResult(elements) {
  elements.value.textContent = '';
  elements.coverage.textContent = '';
  elements.collectedDate.textContent = '';
}

function renderNewsletterSentLoading(elements) {
  if (!newsletterSentElementsReady(elements)) return;
  elements.region.hidden = false;
  elements.results.hidden = true;
  clearNewsletterSentResult(elements);
  elements.status.hidden = false;
}

function renderNewsletterSentUnavailable(elements, locale, hidden = false, message = null) {
  if (!newsletterSentElementsReady(elements)) return null;
  elements.region.hidden = hidden;
  elements.results.hidden = true;
  clearNewsletterSentResult(elements);
  const statusText = hidden
    ? ''
    : message
      || elements.region.getAttribute(`${elements.attributePrefix}-unavailable`)?.trim()
      || (locale === 'es' ? 'El total informado de emails enviados no está disponible.' : 'The reported emails-sent total is unavailable.');
  elements.status.textContent = statusText;
  elements.status.hidden = hidden;
  return statusText;
}

function renderNewsletterSent(snapshot, locale, language, elements, newsletterCard, period = '12m') {
  if (!newsletterSentElementsReady(elements)) return null;
  if (language === 'es' || newsletterCard?.hidden) {
    renderNewsletterSentUnavailable(elements, locale, true);
    return null;
  }

  const group = snapshot?.newsletterEmailsSent;
  if (snapshot && period !== 'total') {
    const message = elements.region.getAttribute(`${elements.attributePrefix}-period-unavailable`)?.trim()
      || (locale === 'es' ? 'Envíos del período no disponibles.' : 'Sends for this period are unavailable.');
    return renderNewsletterSentUnavailable(elements, locale, false, message);
  }

  if (!group) return renderNewsletterSentUnavailable(elements, locale);

  elements.region.hidden = false;
  const formattedSent = new Intl.NumberFormat(locale).format(group.sent);
  const totalLabel = elements.totalLabel?.textContent?.trim()
    || (locale === 'es' ? 'Acumulado de Beehiiv' : 'Beehiiv cumulative total');
  elements.value.textContent = formattedSent;
  elements.coverage.textContent = group.publication.label;
  elements.collectedDate.textContent = formatCollectedDate(group.collectedAt, locale);
  elements.results.hidden = false;
  elements.status.hidden = true;
  elements.status.textContent = '';
  const heading = elements.heading?.textContent?.trim()
    || (locale === 'es' ? 'Emails enviados' : 'Emails sent');
  return `${heading}, ${formattedSent} (${totalLabel})`;
}

function builderViewsElementsReady(elements) {
  const builderViews = elements.builderViews;
  return Boolean(builderViews?.region && builderViews.status && builderViews.result
    && builderViews.value && builderViews.coverage && builderViews.since && builderViews.collectedDate && builderViews.provenance);
}

function clearBuilderViewsResult(builderViews) {
  builderViews.value.textContent = '';
  builderViews.coverage.textContent = '';
  builderViews.since.textContent = '';
  builderViews.collectedDate.textContent = '';
  builderViews.provenance.textContent = '';
}

function renderBuilderViewsLoading(builderViews) {
  builderViews.region.hidden = false;
  builderViews.result.hidden = true;
  clearBuilderViewsResult(builderViews);
  builderViews.status.hidden = false;
  builderViews.region.setAttribute('aria-busy', 'true');
}

function renderBuilderViewsUnavailable(elements, locale) {
  const { builderViews } = elements;
  builderViews.region.hidden = false;
  builderViews.result.hidden = true;
  clearBuilderViewsResult(builderViews);
  builderViews.status.textContent = builderViews.region.dataset.statsBuilderViewsUnavailable?.trim()
    || (locale === 'es'
      ? 'Las vistas registradas de Builder Center no están disponibles.'
      : 'Builder Center recorded views are unavailable.');
  builderViews.status.hidden = false;
  builderViews.region.setAttribute('aria-busy', 'false');
}

function renderBuilderViews(snapshot, locale, language, elements) {
  if (!builderViewsElementsReady(elements)) return;

  const group = snapshot?.builderArticleViews;
  if (!group) {
    renderBuilderViewsUnavailable(elements, locale);
    return;
  }

  const builderViews = elements.builderViews;
  builderViews.region.hidden = false;
  builderViews.value.textContent = new Intl.NumberFormat(locale).format(group.views[language]);
  builderViews.coverage.textContent = group.source.label;
  builderViews.since.textContent = formatDateOnly(group.startDate, locale);
  const observedAt = group.definitionVersion === 1 ? group.collectedAt : group.observedAt;
  builderViews.collectedDate.textContent = formatCollectedDate(observedAt, locale);
  builderViews.provenance.textContent = group.definitionVersion === 1
    ? builderViews.region.dataset.statsBuilderViewsAutomaticProvenance?.trim()
      || (locale === 'es' ? 'Observación automática histórica' : 'Automatic historical observation')
    : builderViews.region.dataset.statsBuilderViewsManualProvenance?.trim()
      || (locale === 'es' ? 'Mantenimiento manual' : 'Manually maintained');
  builderViews.result.hidden = false;
  builderViews.status.hidden = true;
  builderViews.status.textContent = '';
  builderViews.region.setAttribute('aria-busy', 'false');
}

const qualificationCopy = {
  en: {
    sampled: 'Estimated from a sample',
    thresholding: 'Google may withhold some data',
    'other-row': 'Some activity may be missing'
  },
  es: {
    sampled: 'Estimado a partir de una muestra',
    thresholding: 'Google puede omitir parte de los datos',
    'other-row': 'Puede faltar parte de la actividad'
  }
};

function viewsElementsReady(elements) {
  const views = elements.views;
  return Boolean(elements.periodSelector && elements.totalOption && views?.region && views.status && views.results
    && views.value && views.coverage && views.interval && views.collectedDate && views.qualifications);
}

function classifyActivityAvailability(records, language, period, supportedPeriods, fallbackPublication) {
  const selectedRecord = records?.[period] ?? null;
  const coverageRecord = selectedRecord ?? Object.values(records ?? {}).find(Boolean);
  const publication = coverageRecord?.publication ?? fallbackPublication;
  if (!publication) return { reason: 'missing' };
  if (language !== 'all' && publication.language !== language) {
    return { reason: 'language', publication };
  }
  if (!supportedPeriods.includes(period)) return { reason: 'unsupported-total' };
  if (!selectedRecord) return { reason: 'missing', period };
  return null;
}

function classifyGa4Availability(snapshot, records, language, period, supportedPeriods, publication) {
  // An omitted family is undefined. An invalid family is null and keeps the generic state.
  const fallbackPublication = snapshot?.hasDatedTalks && records !== null ? publication : undefined;
  return classifyActivityAvailability(records, language, period, supportedPeriods, fallbackPublication);
}

function classifySearchAvailability(records, language, period) {
  if (period === 'total' && records && Object.hasOwn(records, 'total')) {
    if (records.total) return classifyActivityAvailability(records, language, period, ['total']);
    const availability = classifyActivityAvailability(records, language, period, knownSearchPeriods);
    return availability.reason === 'missing' ? { reason: 'unsupported-total' } : availability;
  }
  return classifyActivityAvailability(records, language, period, knownSearchPeriods);
}

function activityUnavailableCopy(locale, availability, genericCopy) {
  if (availability?.reason === 'language') {
    const publication = availability.publication;
    const language = locale === 'es'
      ? publication.language === 'en' ? 'inglés' : 'español'
      : publication.language === 'en' ? 'English' : 'Spanish';
    return locale === 'es'
      ? `Esta métrica solo cubre artículos de ${publication.label} en ${language}.`
      : `This metric only covers ${publication.label} articles in ${language}.`;
  }
  if (availability?.reason === 'unsupported-total') {
    return locale === 'es'
      ? 'Esta métrica no ofrece un total registrado.'
      : 'This metric does not offer a recorded total.';
  }
  return genericCopy;
}

function missingActivityCopy(locale, period) {
  return period === 'total'
    ? (locale === 'es' ? 'Total no disponible.' : 'Total unavailable.')
    : (locale === 'es' ? 'Sin datos para este período.' : 'No data for this period.');
}

function googleActivityUnavailableCopy(locale, availability, genericCopy) {
  if (availability?.reason === 'missing' && availability.period) {
    return missingActivityCopy(locale, availability.period);
  }
  return activityUnavailableCopy(locale, availability, genericCopy);
}

function clearViewsResult(views) {
  views.value.textContent = '';
  views.coverage.textContent = '';
  views.interval.textContent = '';
  views.collectedDate.textContent = '';
  views.qualifications.textContent = '';
  views.qualifications.hidden = true;
}

function renderViewsUnavailable(elements, locale, availability) {
  const { views } = elements;
  views.results.hidden = true;
  clearViewsResult(views);
  views.status.textContent = googleActivityUnavailableCopy(
    locale,
    availability,
    views.region.dataset.statsViewsUnavailable?.trim()
      || (locale === 'es' ? 'Datos de vistas de páginas: no disponibles.' : 'Page view data are unavailable.')
  );
  views.status.hidden = false;
}

function renderViewsLoading(views) {
  views.results.hidden = true;
  clearViewsResult(views);
  views.status.hidden = false;
}

function updateRecordedTotalAvailability(snapshot, language, elements) {
  const { periodSelector, totalOption } = elements;
  if (!periodSelector || !totalOption) return;

  const articlesTotalSupported = Number.isSafeInteger(snapshot?.groups?.articles?.counts?.[language]);
  const talksTotalSupported = Number.isSafeInteger(snapshot?.groups?.talks?.counts?.[language]);
  const articleTotalSupported = language !== 'es' && Boolean(snapshot?.articleViews?.total);
  const searchTotalSupported = language !== 'es' && Boolean(snapshot?.articleSearchClicks?.total);
  const directoryTotalSupported = language !== 'en'
    && Boolean(snapshot?.directoryViews?.total || snapshot?.directoryOutboundClicks?.total);
  const newsletterSentTotalSupported = language !== 'es' && Boolean(snapshot?.newsletterEmailsSent);
  const newsletterEmailHistoryTotalSupported = language !== 'es'
    && Boolean(snapshot?.newsletterEmailOpens?.total || snapshot?.newsletterEmailVerifiedClicks?.total);
  const totalSupported = articlesTotalSupported || talksTotalSupported || articleTotalSupported
    || searchTotalSupported || directoryTotalSupported || newsletterSentTotalSupported
    || newsletterEmailHistoryTotalSupported;
  totalOption.disabled = !totalSupported;
  if (!totalSupported && periodSelector.value === 'total') periodSelector.value = '12m';
}

function renderViews(snapshot, locale, language, elements) {
  if (!viewsElementsReady(elements)) return;

  const { periodSelector, views } = elements;
  const records = snapshot?.articleViews;
  const period = knownViewPeriods.includes(periodSelector.value) ? periodSelector.value : '12m';
  const availability = classifyGa4Availability(snapshot, records, language, period, knownViewPeriods, supportedEnglishNewsletter);
  if (availability) {
    renderViewsUnavailable(elements, locale, availability);
    return;
  }
  const record = records?.[period];

  const startDate = formatDateOnly(record.startDate, locale);
  const endDate = formatDateOnly(record.endDate, locale);
  const interval = period === 'total'
    ? (locale === 'es' ? `Vistas desde ${startDate} - ${endDate}, ${record.timeZone}` : `Views since ${startDate} - ${endDate}, ${record.timeZone}`)
    : `${startDate} – ${endDate}, ${record.timeZone}`;
  const qualifications = record.qualifications.map((qualification) => qualificationCopy[locale][qualification]);

  views.value.textContent = new Intl.NumberFormat(locale).format(record.views);
  views.coverage.textContent = record.publication.label;
  views.interval.textContent = interval;
  views.collectedDate.textContent = formatCollectedDate(record.collectedAt, locale);
  views.qualifications.textContent = qualifications.join(', ');
  views.qualifications.hidden = qualifications.length === 0;
  views.results.hidden = false;
  views.status.hidden = true;
  views.status.textContent = '';
}

function searchElementsReady(elements) {
  const search = elements.search;
  return Boolean(elements.periodSelector && search?.region && search.status && search.results
    && search.value && search.unit && search.coverage && search.interval
    && search.collectedLabel && search.collectedDate);
}

function clearSearchResult(search) {
  search.value.textContent = '';
  search.coverage.textContent = '';
  search.interval.textContent = '';
  search.collectedDate.textContent = '';
}

function searchHistoryCopy(locale, search) {
  const history = search.region.dataset.statsSearchHistoryUnit?.trim()
    || (locale === 'es' ? 'Historial disponible en Search Console' : 'Available Search Console history');
  const unit = search.baseUnit || (locale === 'es' ? 'clics' : 'clicks');
  return {
    unit: `${unit} - ${history}`,
    collectedLabel: search.region.dataset.statsSearchLastValidQuery?.trim()
      || (locale === 'es' ? 'Última consulta válida' : 'Last valid query')
  };
}

function searchPeriodCopy(locale, search) {
  return {
    unit: search.baseUnit || (locale === 'es' ? 'clics' : 'clicks'),
    collectedLabel: search.baseCollectedLabel || (locale === 'es' ? 'Última actualización' : 'Last updated')
  };
}

function renderSearchLabels(locale, search, history) {
  const copy = history ? searchHistoryCopy(locale, search) : searchPeriodCopy(locale, search);
  if (search.unit) search.unit.textContent = copy.unit;
  if (search.collectedLabel) search.collectedLabel.textContent = copy.collectedLabel;
}

function renderSearchUnavailable(elements, locale, availability, period, supportsHistory) {
  const { search } = elements;
  search.results.hidden = true;
  clearSearchResult(search);
  renderSearchLabels(locale, search, false);
  const genericCopy = search.region.dataset.statsSearchUnavailable?.trim()
    || (locale === 'es' ? 'Datos de clics de búsqueda: no disponibles.' : 'Search click data are unavailable.');
  const missing = availability.reason === 'missing' || availability.reason === 'unsupported-total';
  search.status.textContent = supportsHistory && missing
    ? missingActivityCopy(locale, period)
    : activityUnavailableCopy(locale, availability, genericCopy);
  search.status.hidden = false;
}

function renderSearchLoading(search) {
  search.results.hidden = true;
  clearSearchResult(search);
  search.status.hidden = false;
}

function renderSearch(snapshot, locale, language, elements) {
  if (!searchElementsReady(elements)) return;

  const { periodSelector, search } = elements;
  const records = snapshot?.articleSearchClicks;
  const period = periodSelector.value === 'total'
    ? 'total'
    : knownSearchPeriods.includes(periodSelector.value) ? periodSelector.value : '12m';
  const currentSearchOmitted = records === undefined && snapshot?.hasDatedTalks;
  const availability = currentSearchOmitted && language === 'es'
    ? { reason: 'language', publication: supportedEnglishNewsletter }
    : classifySearchAvailability(records, language, period);
  if (availability) {
    const supportsHistory = currentSearchOmitted || Boolean(records && Object.hasOwn(records, 'total'));
    renderSearchUnavailable(elements, locale, availability, period, supportsHistory);
    return;
  }
  const record = records?.[period];
  const isHistory = period === 'total' && record?.basis === 'available-history';

  const startDate = formatDateOnly(record.startDate, locale);
  const endDate = formatDateOnly(record.endDate, locale);
  renderSearchLabels(locale, search, isHistory);
  search.value.textContent = new Intl.NumberFormat(locale).format(record.clicks);
  search.coverage.textContent = record.publication.label;
  search.interval.textContent = `${startDate} – ${endDate}, ${record.timeZone}`;
  search.collectedDate.textContent = formatCollectedDate(record.collectedAt, locale, record.timeZone);
  search.results.hidden = false;
  search.status.hidden = true;
  search.status.textContent = '';
}

function directoryViewsElementsReady(elements) {
  const directoryViews = elements.directoryViews;
  return Boolean(elements.periodSelector && directoryViews?.region && directoryViews.status && directoryViews.results
    && directoryViews.value && directoryViews.coverage && directoryViews.interval
    && directoryViews.collectedDate && directoryViews.qualifications);
}

function clearDirectoryViewsResult(directoryViews) {
  directoryViews.value.textContent = '';
  directoryViews.coverage.textContent = '';
  directoryViews.interval.textContent = '';
  directoryViews.collectedDate.textContent = '';
  directoryViews.qualifications.textContent = '';
  directoryViews.qualifications.hidden = true;
}

function renderDirectoryViewsUnavailable(elements, locale, hidden = false, availability = null) {
  const { directoryViews } = elements;
  directoryViews.region.hidden = hidden;
  directoryViews.results.hidden = true;
  clearDirectoryViewsResult(directoryViews);
  directoryViews.status.textContent = hidden ? '' : googleActivityUnavailableCopy(
    locale,
    availability,
    directoryViews.region.dataset.statsDirectoryViewsUnavailable?.trim()
      || (locale === 'es'
        ? 'Datos de vistas de páginas de Dónde Aprendo AWS: no disponibles.'
        : 'Dónde Aprendo AWS page view data are unavailable.')
  );
  directoryViews.status.hidden = hidden;
  directoryViews.region.setAttribute('aria-busy', 'false');
}

function renderDirectoryViewsLoading(directoryViews) {
  directoryViews.region.hidden = false;
  directoryViews.results.hidden = true;
  clearDirectoryViewsResult(directoryViews);
  directoryViews.status.hidden = false;
  directoryViews.region.setAttribute('aria-busy', 'true');
}

function renderDirectoryViews(snapshot, locale, language, elements) {
  if (!directoryViewsElementsReady(elements)) return;

  const { directoryViews, periodSelector } = elements;
  if (language === 'en') {
    renderDirectoryViewsUnavailable(elements, locale, true);
    return;
  }

  const period = knownDirectoryViewPeriods.includes(periodSelector.value) ? periodSelector.value : '12m';
  const records = snapshot?.directoryViews;
  const availability = classifyGa4Availability(snapshot, records, language, period, knownDirectoryViewPeriods, supportedDirectoryPublication);
  if (availability) {
    renderDirectoryViewsUnavailable(elements, locale, false, availability);
    return;
  }
  const record = records?.[period];

  const startDate = formatDateOnly(record.startDate, locale);
  const endDate = formatDateOnly(record.endDate, locale);
  const qualifications = record.qualifications.map((qualification) => qualificationCopy[locale][qualification]);
  directoryViews.region.hidden = false;
  directoryViews.value.textContent = new Intl.NumberFormat(locale).format(record.views);
  directoryViews.coverage.textContent = record.publication.label;
  directoryViews.interval.textContent = `${startDate} – ${endDate}, ${record.timeZone}`;
  directoryViews.collectedDate.textContent = formatCollectedDate(record.collectedAt, locale);
  directoryViews.qualifications.textContent = qualifications.join(', ');
  directoryViews.qualifications.hidden = qualifications.length === 0;
  directoryViews.results.hidden = false;
  directoryViews.status.hidden = true;
  directoryViews.status.textContent = '';
  directoryViews.region.setAttribute('aria-busy', 'false');
}

function directoryOutboundClicksElementsReady(elements) {
  const clicks = elements.directoryOutboundClicks;
  return Boolean(elements.periodSelector && clicks?.card && clicks.region && clicks.status && clicks.results
    && clicks.value && clicks.coverage && clicks.interval && clicks.collectedDate && clicks.qualifications);
}

function clearDirectoryOutboundClicksResult(clicks) {
  clicks.value.textContent = '';
  clicks.coverage.textContent = '';
  clicks.interval.textContent = '';
  clicks.collectedDate.textContent = '';
  clicks.qualifications.textContent = '';
  clicks.qualifications.hidden = true;
}

function renderDirectoryOutboundClicksUnavailable(elements, locale, hidden = false, availability = null) {
  const { directoryOutboundClicks: clicks } = elements;
  clicks.region.hidden = hidden;
  clicks.results.hidden = true;
  clearDirectoryOutboundClicksResult(clicks);
  clicks.status.textContent = hidden ? '' : googleActivityUnavailableCopy(
    locale,
    availability,
    clicks.card.dataset.statsDirectoryOutboundClicksUnavailable?.trim()
      || (locale === 'es'
        ? 'Datos de clics en enlaces externos de Dónde Aprendo AWS: no disponibles.'
        : 'Dónde Aprendo AWS external link click data are unavailable.')
  );
  clicks.status.hidden = hidden;
}

function renderDirectoryOutboundClicksLoading(clicks) {
  clicks.region.hidden = false;
  clicks.results.hidden = true;
  clearDirectoryOutboundClicksResult(clicks);
  clicks.status.hidden = false;
}

function renderDirectoryOutboundClicks(snapshot, locale, language, elements) {
  if (!directoryOutboundClicksElementsReady(elements)) return;

  const { directoryOutboundClicks: clicks, periodSelector } = elements;
  if (language === 'en') {
    renderDirectoryOutboundClicksUnavailable(elements, locale, true);
    return;
  }

  const period = knownDirectoryOutboundClickPeriods.includes(periodSelector.value) ? periodSelector.value : '12m';
  const records = snapshot?.directoryOutboundClicks;
  const availability = classifyGa4Availability(snapshot, records, language, period, knownDirectoryOutboundClickPeriods, supportedDirectoryPublication);
  if (availability) {
    renderDirectoryOutboundClicksUnavailable(elements, locale, false, availability);
    return;
  }
  const record = records?.[period];

  const startDate = formatDateOnly(record.startDate, locale);
  const endDate = formatDateOnly(record.endDate, locale);
  const qualifications = record.qualifications.map((qualification) => qualificationCopy[locale][qualification]);
  clicks.region.hidden = false;
  clicks.value.textContent = new Intl.NumberFormat(locale).format(record.clicks);
  clicks.coverage.textContent = record.publication.label;
  clicks.interval.textContent = `${startDate} – ${endDate}, ${record.timeZone}`;
  clicks.collectedDate.textContent = formatCollectedDate(record.collectedAt, locale);
  clicks.qualifications.textContent = qualifications.join(', ');
  clicks.qualifications.hidden = qualifications.length === 0;
  clicks.results.hidden = false;
  clicks.status.hidden = true;
  clicks.status.textContent = '';
}

function updateReportLiveStatus(elements, text) {
  if (!elements.reportStatus || elements.reportStatus.textContent === text) return;
  elements.reportStatus.textContent = text;
}

function renderReport(snapshot, locale, language, elements, { refreshFixed = true } = {}) {
  updateRecordedTotalAvailability(snapshot, language, elements);
  const period = knownViewPeriods.includes(elements.periodSelector?.value) ? elements.periodSelector.value : '12m';
  const editorialStatuses = renderAll(snapshot, locale, language, elements, refreshFixed);
  if (refreshFixed) renderVideos(snapshot?.videos, locale, language, elements);
  const newsletterSentStatus = renderNewsletterSent(
    snapshot,
    locale,
    language,
    elements.newsletterEmailsSent,
    elements.cards.newsletter?.card,
    period
  );
  if (refreshFixed) {
    renderBuilderViews(snapshot, locale, language, elements);
  }
  const newsletterEmailStatuses = renderNewsletterEmail(snapshot, locale, language, elements, period);
  renderViews(snapshot, locale, language, elements);
  renderSearch(snapshot, locale, language, elements);
  renderDirectoryViews(snapshot, locale, language, elements);
  renderDirectoryOutboundClicks(snapshot, locale, language, elements);
  updateReportLiveStatus(elements, [...editorialStatuses, newsletterSentStatus, ...newsletterEmailStatuses]
    .filter(Boolean)
    .join(' - '));
}

async function loadContentStats(section) {
  const elements = getElements(section);
  const cardsReady = knownKinds.every((kind) => {
    const card = elements.cards[kind];
    return card?.card && card.status && card.results && card.count && card.countLabel
      && card.coverage && card.collectedDate;
  });
  if (!elements.selector || !cardsReady) return;

  const locale = getLocale(section);
  elements.selector.disabled = false;
  renderOverviewLoading(locale, elements);
  if (contentReachElementsReady(elements)) renderContentReachLoading(elements.contentReach, locale);
  for (const kind of knownKinds) {
    const card = elements.cards[kind];
    card.status.hidden = false;
    card.card.setAttribute('aria-busy', 'true');
  }
  if (newsletterSentElementsReady(elements.newsletterEmailsSent)) renderNewsletterSentLoading(elements.newsletterEmailsSent);
  if (newsletterEmailElementsReady(elements.newsletterEmailOpens)) renderNewsletterEmailLoading(elements.newsletterEmailOpens);
  if (newsletterEmailElementsReady(elements.newsletterEmailVerifiedClicks)) renderNewsletterEmailLoading(elements.newsletterEmailVerifiedClicks);
  if (elements.videos) {
    elements.videos.status.hidden = false;
    elements.videos.region.setAttribute('aria-busy', 'true');
  }
  if (builderViewsElementsReady(elements)) renderBuilderViewsLoading(elements.builderViews);
  if (viewsElementsReady(elements)) renderViewsLoading(elements.views);
  if (searchElementsReady(elements)) renderSearchLoading(elements.search);
  if (directoryViewsElementsReady(elements)) renderDirectoryViewsLoading(elements.directoryViews);
  if (directoryOutboundClicksElementsReady(elements)) renderDirectoryOutboundClicksLoading(elements.directoryOutboundClicks);

  const snapshot = await loadSharedSnapshot(section.dataset.statsSource);

  // The first results can push a fragment below the fold. Respect any scroll since navigation.
  const hash = window.location.hash;
  const anchor = hash === '#videos' || hash === '#tools' ? document.getElementById(hash.slice(1)) : null;
  const keepAnchorInPlace = anchor && Math.abs(anchor.getBoundingClientRect().top
    - parseFloat(window.getComputedStyle(anchor).scrollMarginTop)) < 1;
  renderOverview(snapshot, locale, elements);
  if (contentReachElementsReady(elements)) renderContentReach(snapshot, locale, elements);
  const hasPeriodControl = elements.periodSelector && (snapshot?.groups?.articles || snapshot?.groups?.talks
    || snapshot?.newsletterEmailsSent
    || newsletterEmailElementsReady(elements.newsletterEmailOpens)
    || newsletterEmailElementsReady(elements.newsletterEmailVerifiedClicks)
    || viewsElementsReady(elements) || searchElementsReady(elements)
    || directoryViewsElementsReady(elements) || directoryOutboundClicksElementsReady(elements));
  const renderSelection = () => renderReport(snapshot, locale, elements.selector.value, elements, { refreshFixed: true });
  const renderPeriod = () => renderReport(snapshot, locale, elements.selector.value, elements, { refreshFixed: false });
  renderSelection();
  if (keepAnchorInPlace) anchor.scrollIntoView({ behavior: 'instant' });
  elements.selector.addEventListener('change', renderSelection);
  if (contentReachElementsReady(elements) && snapshot?.contentReach) {
    const renderReachSelection = () => renderContentReach(snapshot, locale, elements);
    elements.contentReach.language.addEventListener('change', renderReachSelection);
    elements.contentReach.format?.addEventListener('change', renderReachSelection);
    elements.contentReach.period.addEventListener('change', renderReachSelection);
  }
  if (hasPeriodControl) {
    elements.periodSelector.disabled = !snapshot;
    elements.periodSelector.addEventListener('change', renderPeriod);
  }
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
