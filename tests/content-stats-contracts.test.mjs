import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { contentReachGroup } from './fixtures/content-reach.mjs';
import {
  collectedAt,
  caylent,
  builderCenter,
  simpleAws,
  devCommunity,
  linkedinArticles,
  hackerNoon,
  automaticArticleSources,
  individualArticleSources,
  snapshot,
  threeGroupSnapshot,
  snapshotWithNewsletter
} from './fixtures/content-inventory.mjs';

const clientSource = readFileSync(new URL('../src/scripts/content-stats.js', import.meta.url), 'utf8');

const articleViewPeriods = ['7d', '30d', '90d', '12m', 'ytd', 'total'];
const articleSearchPeriods = ['7d', '30d', '90d', '12m', 'ytd'];
const directoryViewPeriods = ['7d', '30d', '90d', '12m', 'ytd'];
const directoryOutboundClickPeriods = ['7d', '30d', '90d', '12m', 'ytd'];
const newsletterEmailPeriods = ['7d', '30d', '90d', '12m', 'ytd'];
const newsletterEmailMetricSpecs = [
  { group: 'newsletterEmailOpens', metric: 'opens', region: 'emailOpens', label: { en: /email opens?/i, es: /aperturas? de emails?/i }, unit: { en: /^opens?$/i, es: /^aperturas?$/i } },
  { group: 'newsletterEmailVerifiedClicks', metric: 'clicks', region: 'emailVerifiedClicks', label: { en: /verified email clicks?/i, es: /clics? verificados? en emails?/i }, unit: { en: /^clicks?$/i, es: /^clics?$/i } }
];
const newsletterEmailFacts = {
  '7d': { value: 7, collectedAt: '2026-09-08T00:00:00.000Z', startDate: '2026-09-01', endDate: '2026-09-07' },
  '30d': { value: 30, collectedAt: '2026-09-09T00:00:00.000Z', startDate: '2026-08-09', endDate: '2026-09-07' },
  '90d': { value: 90, collectedAt: '2026-09-10T00:00:00.000Z', startDate: '2026-06-10', endDate: '2026-09-07' },
  '12m': { value: 1200, collectedAt: '2026-09-11T00:00:00.000Z', startDate: '2025-09-08', endDate: '2026-09-07' },
  ytd: { value: 800, collectedAt: '2026-09-12T00:00:00.000Z', startDate: '2026-01-01', endDate: '2026-09-07' }
};
const directoryViewPeriodFacts = {
  '7d': { views: 17, collectedAt: '2026-09-03T00:00:00.000Z', startDate: '2026-08-25', endDate: '2026-08-31', qualifications: ['sampled'] },
  '30d': { views: 47, collectedAt: '2026-09-04T00:00:00.000Z', startDate: '2026-08-02', endDate: '2026-08-31', qualifications: ['thresholding'] },
  '90d': { views: 147, collectedAt: '2026-09-05T00:00:00.000Z', startDate: '2026-06-03', endDate: '2026-08-31', qualifications: ['other-row'] },
  '12m': { views: 1470, collectedAt: '2026-09-06T00:00:00.000Z', startDate: '2025-09-01', endDate: '2026-08-31', qualifications: ['sampled', 'thresholding', 'other-row'] },
  ytd: { views: 970, collectedAt: '2026-09-07T00:00:00.000Z', startDate: '2026-01-01', endDate: '2026-08-31', qualifications: [] },
  total: { views: 24378, collectedAt: '2026-09-07T00:00:00.000Z', startDate: '2024-01-21', endDate: '2026-08-31', qualifications: ['sampled'] }
};

const directoryOutboundClickPeriodFacts = {
  '7d': { clicks: 6, collectedAt: '2026-09-03T00:00:00.000Z', startDate: '2026-08-25', endDate: '2026-08-31', qualifications: ['other-row'] },
  '30d': { clicks: 41, collectedAt: '2026-09-04T00:00:00.000Z', startDate: '2026-08-02', endDate: '2026-08-31', qualifications: ['sampled'] },
  '90d': { clicks: 206, collectedAt: '2026-09-05T00:00:00.000Z', startDate: '2026-06-03', endDate: '2026-08-31', qualifications: ['thresholding'] },
  '12m': { clicks: 3111, collectedAt: '2026-09-06T00:00:00.000Z', startDate: '2025-09-01', endDate: '2026-08-31', qualifications: ['sampled', 'other-row'] },
  ytd: { clicks: 1901, collectedAt: '2026-09-07T00:00:00.000Z', startDate: '2026-01-01', endDate: '2026-08-31', qualifications: ['thresholding'] },
  total: { clicks: 2272, collectedAt: '2026-09-07T00:00:00.000Z', startDate: '2024-01-21', endDate: '2026-08-31', qualifications: ['other-row'] }
};

const articleViewPeriodFacts = {
  '7d': { views: 7, collectedAt: '2026-09-03T00:00:00.000Z', startDate: '2026-08-25', endDate: '2026-08-31', qualifications: ['sampled'] },
  '30d': { views: 30, collectedAt: '2026-09-03T00:00:00.000Z', startDate: '2026-08-02', endDate: '2026-08-31', qualifications: ['thresholding'] },
  '90d': { views: 90, collectedAt: '2026-09-03T00:00:00.000Z', startDate: '2026-06-03', endDate: '2026-08-31', qualifications: ['other-row'] },
  '12m': { views: 1200, collectedAt: '2026-09-04T00:00:00.000Z', startDate: '2025-09-01', endDate: '2026-08-31', qualifications: ['sampled', 'thresholding', 'other-row'] },
  ytd: { views: 800, collectedAt: '2026-09-05T00:00:00.000Z', startDate: '2026-01-01', endDate: '2026-08-31', qualifications: [] },
  total: { views: 3000, collectedAt: '2026-09-06T00:00:00.000Z', startDate: '2026-04-15', endDate: '2026-08-31', qualifications: ['sampled', 'other-row'] }
};

const articleSearchPeriodFacts = {
  '7d': { clicks: 7, collectedAt: '2026-09-03T00:00:00.000Z', startDate: '2026-08-25', endDate: '2026-08-31' },
  '30d': { clicks: 30, collectedAt: '2026-09-03T00:00:00.000Z', startDate: '2026-08-02', endDate: '2026-08-31' },
  '90d': { clicks: 90, collectedAt: '2026-09-03T00:00:00.000Z', startDate: '2026-06-03', endDate: '2026-08-31' },
  '12m': { clicks: 1200, collectedAt: '2026-09-04T00:00:00.000Z', startDate: '2025-09-01', endDate: '2026-08-31' },
  ytd: { clicks: 800, collectedAt: '2026-09-05T00:00:00.000Z', startDate: '2026-01-01', endDate: '2026-08-31' }
};

function newsletterSentGroup({
  sent = 4321,
  collectedAt: groupCollectedAt = '2026-09-01T00:00:00.000Z',
  scopeId = 'f'.repeat(64),
  publication = { ...simpleAws, language: 'en' },
  definitionVersion = 1,
  basis = 'cumulative'
} = {}) {
  return { definitionVersion, basis, collectedAt: groupCollectedAt, scopeId, publication, sent };
}

function builderArticleViewsGroup({
  views = { all: 120, en: 72, es: 48 },
  collectedAt: groupCollectedAt = '2026-09-16T00:00:00.000Z',
  scopeId = '9'.repeat(64),
  source = { ...builderCenter },
  startDate = '2026-01-06',
  definitionVersion = 1,
  basis = 'recorded-total'
} = {}) {
  return { definitionVersion, basis, collectedAt: groupCollectedAt, scopeId, source, startDate, views };
}

function manualBuilderArticleViewsGroup({
  views = { all: 83, en: 31, es: 52 },
  observedAt = '2026-10-22T17:30:00.000Z',
  scopeId = '8'.repeat(64)
} = {}) {
  return {
    definitionVersion: 2,
    basis: 'recorded-total',
    provenance: 'manual',
    observedAt,
    scopeId,
    source: { ...builderCenter },
    startDate: '2026-01-06',
    views
  };
}

function newsletterEmailRecord(metric, period, overrides = {}) {
  const facts = newsletterEmailFacts[period];
  const scopeCharacter = 'abcde'[newsletterEmailPeriods.indexOf(period)];
  return {
    basis: 'period',
    collectedAt: facts.collectedAt,
    scopeId: scopeCharacter.repeat(64),
    publication: { id: 'simple-aws', label: 'Simple AWS', language: 'en' },
    timeZone: 'UTC',
    startDate: facts.startDate,
    endDate: facts.endDate,
    [metric]: facts.value,
    ...overrides
  };
}

function newsletterEmailRecords(metric) {
  return Object.fromEntries(newsletterEmailPeriods.map((period) => [period, newsletterEmailRecord(metric, period)]));
}

function snapshotWithNewsletterEngagements({ data = snapshotWithNewsletter(), opens = newsletterEmailRecords('opens'), clicks = newsletterEmailRecords('clicks') } = {}) {
  data.groups.newsletterEmailOpens = { definitionVersion: 1, records: opens };
  data.groups.newsletterEmailVerifiedClicks = { definitionVersion: 1, records: clicks };
  return data;
}

function directoryViewsRecord(period, overrides = {}) {
  const facts = directoryViewPeriodFacts[period];
  return {
    basis: period === 'total' ? 'recorded-total' : 'period',
    collectedAt: facts.collectedAt,
    scopeId: (period === 'total' ? 'e' : 'd').repeat(64),
    publication: { id: 'donde-aprendo-aws', label: 'Dónde Aprendo AWS', language: 'es' },
    timeZone: 'America/Buenos_Aires',
    startDate: facts.startDate,
    endDate: facts.endDate,
    views: facts.views,
    qualifications: [...facts.qualifications],
    ...overrides
  };
}

function directoryViewsRecords() {
  return Object.fromEntries(directoryViewPeriods.map((period) => [period, directoryViewsRecord(period)]));
}

function snapshotWithDirectoryViews({ data = snapshotWithArticleSearchClicks(), records = directoryViewsRecords(), definitionVersion = 1 } = {}) {
  data.groups.directoryViews = { definitionVersion, records };
  return data;
}

function directoryOutboundClicksRecord(period, overrides = {}) {
  const facts = directoryOutboundClickPeriodFacts[period];
  return {
    basis: period === 'total' ? 'recorded-total' : 'period',
    collectedAt: facts.collectedAt,
    scopeId: (period === 'total' ? 'b' : 'a').repeat(64),
    publication: { id: 'donde-aprendo-aws', label: 'Dónde Aprendo AWS', language: 'es' },
    timeZone: 'America/Buenos_Aires',
    startDate: facts.startDate,
    endDate: facts.endDate,
    clicks: facts.clicks,
    qualifications: [...facts.qualifications],
    ...overrides
  };
}

function directoryOutboundClicksRecords() {
  return Object.fromEntries(directoryOutboundClickPeriods.map((period) => [period, directoryOutboundClicksRecord(period)]));
}

function snapshotWithDirectoryOutboundClicks({
  data = snapshotWithDirectoryViews(),
  records = directoryOutboundClicksRecords(),
  definitionVersion = 1
} = {}) {
  data.groups.directoryOutboundClicks = { definitionVersion, records };
  return data;
}

function articleViewsRecord(period, overrides = {}) {
  const facts = articleViewPeriodFacts[period];
  return {
    basis: period === 'total' ? 'recorded-total' : 'period',
    collectedAt: facts.collectedAt,
    scopeId: (period === 'total' ? 'c' : 'b').repeat(64),
    publication: { ...simpleAws, language: 'en' },
    timeZone: 'America/Argentina/Cordoba',
    startDate: facts.startDate,
    endDate: facts.endDate,
    views: facts.views,
    qualifications: [...facts.qualifications],
    ...overrides
  };
}

function articleViewsRecords() {
  return Object.fromEntries(articleViewPeriods.map((period) => [period, articleViewsRecord(period)]));
}

function snapshotWithArticleViews({ records = articleViewsRecords(), definitionVersion = 1, legacy = false } = {}) {
  const data = snapshotWithNewsletter({ legacy });
  data.groups.articleViews = { definitionVersion, records };
  return data;
}

function articleSearchRecord(period, overrides = {}) {
  const facts = articleSearchPeriodFacts[period];
  return {
    basis: 'period',
    collectedAt: facts.collectedAt,
    scopeId: 'd'.repeat(64),
    publication: { ...simpleAws, language: 'en' },
    timeZone: 'America/Los_Angeles',
    startDate: facts.startDate,
    endDate: facts.endDate,
    clicks: facts.clicks,
    ...overrides
  };
}

function articleSearchRecords() {
  return Object.fromEntries(articleSearchPeriods.map((period) => [period, articleSearchRecord(period)]));
}

function snapshotWithArticleSearchClicks({ records = articleSearchRecords(), definitionVersion = 1, includeViews = true } = {}) {
  const data = includeViews ? snapshotWithArticleViews() : snapshotWithNewsletter();
  data.groups.articleSearchClicks = { definitionVersion, records };
  return data;
}

function snapshotWithIndividualArticleSources({
  sources = individualArticleSources,
  automaticSources = automaticArticleSources,
  counts = { all: 618, en: 398, es: 220 },
  collectedAt = '2026-10-26T16:00:00.000Z'
} = {}) {
  const data = snapshotWithArticleSearchClicks();
  data.groups.articles.sources = [...automaticSources, ...sources];
  data.groups.articles.counts = { ...counts };
  data.groups.articles.collectedAt = collectedAt;
  data.groups.articles.definitionVersion = 1;
  delete data.groups.articles.records;
  return data;
}

// These public families remain part of the shared input after their cards retire.
const validate = vm.runInNewContext(clientSource + '\nvalidateSnapshot', {
  URL, document: { getElementById: () => null }
});

const invalidNewsletterSentGroups = [
  ['manual definition with legacy automatic fields', (group) => { group.definitionVersion = 2; }],
  ['period basis', (group) => { group.basis = 'recorded-total'; }],
  ['noncanonical collection timestamp', (group) => { group.collectedAt = '2026-09-01T00:00:00Z'; }],
  ['nonlowercase scope hash', (group) => { group.scopeId = 'F'.repeat(64); }],
  ['malformed scope hash', (group) => { group.scopeId = 'not-a-sha256'; }],
  ['wrong publication id', (group) => { group.publication.id = 'other'; }],
  ['wrong publication label', (group) => { group.publication.label = 'Other'; }],
  ['wrong publication language', (group) => { group.publication.language = 'es'; }],
  ['negative sent value', (group) => { group.sent = -1; }],
  ['fractional sent value', (group) => { group.sent = 1.5; }],
  ['unsafe sent value', (group) => { group.sent = Number.MAX_SAFE_INTEGER + 1; }],
  ['string sent value', (group) => { group.sent = '4321'; }],
  ['null sent value', (group) => { group.sent = null; }],
  ['boolean true sent value', (group) => { group.sent = true; }],
  ['boolean false sent value', (group) => { group.sent = false; }],
  ['missing sent field', (group) => { delete group.sent; }],
  ['period field', (group) => { group.period = '12m'; }],
  ['activity date field', (group) => { group.startDate = '2026-08-01'; }],
  ['timezone field', (group) => { group.timeZone = 'UTC'; }],
  ['records field', (group) => { group.records = {}; }],
  ['provider identifier', (group) => { group.publication.providerId = 'secret-provider-id'; }],
  ['other unexpected field', (group) => { group.future = true; }]
];

for (const [description, mutate] of invalidNewsletterSentGroups) {
  test('newsletterSentGroup rejects ' + description, () => {
    const data = snapshotWithNewsletter();
    const group = data.groups.newsletterEmailsSent = newsletterSentGroup();
    assert.ok(validate(data).newsletterEmailsSent);
    mutate(group);
    const result = validate(data);
    assert.equal(result.newsletterEmailsSent, null);
    assert.equal(result.groups.newsletter.subscribers, 27);
  });
}

const invalidBuilderArticleViewsGroups = [
  ['future definition version', (group) => { group.definitionVersion = 2; }],
  ['wrong basis', (group) => { group.basis = 'cumulative'; }],
  ['noncanonical collection timestamp', (group) => { group.collectedAt = '2026-09-16T00:00:00Z'; }],
  ['nonlowercase scope hash', (group) => { group.scopeId = 'A'.repeat(64); }],
  ['malformed scope hash', (group) => { group.scopeId = 'builder-center'; }],
  ['wrong source id', (group) => { group.source.id = 'other'; }],
  ['wrong source label', (group) => { group.source.label = 'Other'; }],
  ['provider identifier in source', (group) => { group.source.providerId = 'private-id'; }],
  ['wrong tracking start date', (group) => { group.startDate = '2026-01-07'; }],
  ['mismatched language sum', (group) => { group.views.all = 121; }],
  ['negative language value', (group) => { group.views.en = -1; }],
  ['fractional language value', (group) => { group.views.es = 1.5; }],
  ['unsafe integer language value', (group) => { group.views.en = Number.MAX_SAFE_INTEGER + 1; }],
  ['string language value', (group) => { group.views.es = '48'; }],
  ['missing language value', (group) => { delete group.views.es; }],
  ['extra field in group', (group) => { group.providerId = 'private-id'; }],
  ['extra field in language counts', (group) => { group.views.fr = 1; }]
];

for (const [description, mutate] of invalidBuilderArticleViewsGroups) {
  test('builderArticleViewsGroup rejects ' + description, () => {
    const data = snapshotWithNewsletter();
    const group = data.groups.builderArticleViews = builderArticleViewsGroup();
    assert.ok(validate(data).builderArticleViews);
    mutate(group);
    const result = validate(data);
    assert.equal(result.builderArticleViews, null);
    assert.equal(result.groups.newsletter.subscribers, 27);
  });
}

const invalidManualBuilderGroups = [
  ['unsupported definition version', (group) => { group.definitionVersion = 3; }],
  ['wrong basis', (group) => { group.basis = 'period'; }],
  ['automatic provenance on the manual definition', (group) => { group.provenance = 'automatic'; }],
  ['missing provenance', (group) => { delete group.provenance; }],
  ['missing observation date', (group) => { delete group.observedAt; }],
  ['impossible observation date', (group) => { group.observedAt = '2026-02-30T17:30:00.000Z'; }],
  ['noncanonical observation date', (group) => { group.observedAt = '2026-10-22T17:30:00Z'; }],
  ['observation before the tracking boundary', (group) => { group.observedAt = '2026-01-05T23:59:59.999Z'; }],
  ['collector date substituted for observation', (group) => { delete group.observedAt; group.collectedAt = '2026-10-23T00:00:00.000Z'; }],
  ['additional collector timestamp', (group) => { group.collectedAt = '2026-10-23T00:00:00.000Z'; }],
  ['wrong source', (group) => { group.source.id = 'simple-aws'; }],
  ['malformed scope', (group) => { group.scopeId = 'manual'; }],
  ['mismatched All total', (group) => { group.views.all += 1; }],
  ['negative language value', (group) => { group.views.en = -1; group.views.all = 51; }],
  ['fractional language value', (group) => { group.views.en = 1.5; group.views.all = 53.5; }],
  ['string language value', (group) => { group.views.es = '52'; }],
  ['missing language value', (group) => { delete group.views.es; }],
  ['unsafe language sum', (group) => { group.views = { all: Number.MAX_SAFE_INTEGER + 1, en: Number.MAX_SAFE_INTEGER, es: 1 }; }],
  ['private field', (group) => { group.providerResponse = { private: 'fixture-only' }; }]
];

for (const [description, mutate] of invalidManualBuilderGroups) {
  test('manualBuilderArticleViewsGroup rejects ' + description, () => {
    const data = snapshotWithNewsletter();
    const group = data.groups.builderArticleViews = manualBuilderArticleViewsGroup();
    assert.ok(validate(data).builderArticleViews);
    mutate(group);
    const result = validate(data);
    assert.equal(result.builderArticleViews, null);
    assert.equal(result.groups.newsletter.subscribers, 27);
  });
}

for (const [description, updateFamily] of [
  ['unknown family key', (family) => ({ ...family, provider: 'Google Analytics' })],
  ['unknown period key', (family) => ({ ...family, records: { ...family.records, lifetime: family.records.total } })],
  ['malformed period map', (family) => ({ ...family, records: [] })]
]) {
  test('articleViews family ' + description, () => {
    const data = snapshotWithArticleViews();
    data.groups.articleViews = updateFamily(data.groups.articleViews);
    const result = validate(data);
    assert.ok(result.groups.articles);
    assert.equal(result.articleViews, null);
  });
}

for (const [description, value] of [
  ['boolean', true],
  ['null', null],
  ['string', '1200'],
  ['negative', -1],
  ['fractional', 1.5],
  ['unsafe integer', Number.MAX_SAFE_INTEGER + 1],
  ['missing', undefined]
]) {
  test('articleViews counter ' + description, () => {
    const data = snapshotWithArticleViews();
    if (value === undefined) delete data.groups.articleViews.records['12m'].views;
    else data.groups.articleViews.records['12m'].views = value;
    const result = validate(data);
    assert.ok(result.groups.articles);
    assert.equal(result.articleViews['12m'], null);
    assert.ok(result.articleViews['30d']);
  });
}

for (const [description, updateRecord] of [
  ['wrong basis', (record) => ({ ...record, basis: 'recorded-total' })],
  ['noncanonical collection timestamp', (record) => ({ ...record, collectedAt: '2026-09-04T00:00:00Z' })],
  ['invalid scope hash', (record) => ({ ...record, scopeId: 'not-a-sha256' })],
  ['invalid timezone', (record) => ({ ...record, timeZone: 'Not/AZone' })],
  ['invalid start date', (record) => ({ ...record, startDate: '2026-02-30' })],
  ['reversed interval', (record) => ({ ...record, startDate: '2026-09-01', endDate: '2026-08-31' })],
  ['unsupported publication language', (record) => ({ ...record, publication: { ...record.publication, language: 'fr' } })],
  ['missing publication language', (record) => ({ ...record, publication: { id: 'simple-aws', label: 'Simple AWS' } })],
  ['wrong publication identity', (record) => ({ ...record, publication: { ...record.publication, id: 'other-publication' } })],
  ['wrong publication label', (record) => ({ ...record, publication: { ...record.publication, label: 'Other publication' } })],
  ['duplicate qualification', (record) => ({ ...record, qualifications: ['sampled', 'sampled'] })],
  ['unsupported qualification', (record) => ({ ...record, qualifications: ['provider-warning'] })],
  ['provider property identifier', (record) => ({ ...record, propertyId: '373694636' })]
]) {
  test('articleViews period ' + description, () => {
    const data = snapshotWithArticleViews();
    data.groups.articleViews.records['12m'] = updateRecord(data.groups.articleViews.records['12m']);
    const result = validate(data);
    assert.ok(result.groups.articles);
    assert.equal(result.articleViews['12m'], null);
    assert.ok(result.articleViews['30d']);
  });
}

for (const [description, sources, automaticSources = automaticArticleSources] of [
  ...individualArticleSources.map((source) => [`single ${source.label} selection`, [source]]),
  ['a partial DEV Community and HackerNoon selection', [devCommunity, hackerNoon]],
  ['individual articles beside only Caylent and Builder', [devCommunity], [caylent, builderCenter]]
]) {
  test('articles accepts ' + description, () => {
    const collectedAt = '2026-10-26T16:00:00.000Z';
    const data = snapshotWithIndividualArticleSources({ sources, automaticSources, collectedAt });
    const result = validate(data);
    assert.ok(result.groups.articles);
  });
}

for (const [description, sources] of [
  ['unknown platform', [...automaticArticleSources, { id: 'unknown-platform', label: 'Unknown Platform' }]],
  ['duplicate individual platform', [...automaticArticleSources, devCommunity, { ...devCommunity }]],
  ['misordered individual platforms', [...automaticArticleSources, linkedinArticles, devCommunity]],
  ['wrong individual platform label', [...automaticArticleSources, { ...devCommunity, label: 'DEV' }]],
  ['excluded Medium platform', [...automaticArticleSources, { id: 'medium', label: 'Medium' }]]
]) {
  test('articles rejects ' + description, () => {
    const collectedAt = '2026-10-26T16:00:00.000Z';
    const data = snapshotWithArticleSearchClicks();
    data.groups.articles.sources = sources;
    data.groups.articles.collectedAt = collectedAt;
    const result = validate(data);
    assert.equal(result.groups.articles, null);
    assert.ok(result.groups.talks);
  });
}

for (const [description, extraSource] of [
  ['unknown Simple AWS ID', [{ id: 'simpleaws', label: 'Simple AWS' }]],
  ['wrong Simple AWS label', [{ id: 'simple-aws', label: 'AWS Simple' }]],
  ['duplicate Simple AWS source', [{ id: 'simple-aws', label: 'Simple AWS' }, { id: 'simple-aws', label: 'Simple AWS' }]],
  ['private Simple AWS field', [{ id: 'simple-aws', label: 'Simple AWS', apiKey: 'synthetic-private-key' }]]
]) {
  test('articles rejects ' + description, () => {
    const data = snapshotWithArticleSearchClicks();
    data.groups.articles.sources = [caylent, builderCenter, ...extraSource];
    const result = validate(data);
    assert.equal(result.groups.articles, null);
    assert.ok(result.groups.talks);
  });
}

for (const [description, invalidKind, updateGroup] of [
  ['Books using an article source', 'books', (group) => ({ ...group, sources: [caylent] })],
  ['Talks using a future definition', 'talks', (group) => ({ ...group, definitionVersion: 3 })]
]) {
  test('curated rejects ' + description, () => {
    const data = threeGroupSnapshot();
    data.groups[invalidKind] = updateGroup(data.groups[invalidKind]);
    const result = validate(data);
    assert.equal(result.groups[invalidKind], null);
    assert.ok(result.groups.articles);
  });
}

for (const [description, subscribers] of [
  ['boolean', true],
  ['null', null],
  ['string', '27'],
  ['negative', -1],
  ['fractional', 27.5],
  ['unsafe integer', Number.MAX_SAFE_INTEGER + 1],
  ['missing', undefined]
]) {
  test('newsletter subscribers ' + description, () => {
    const data = snapshotWithNewsletter();
    if (subscribers === undefined) delete data.groups.newsletter.subscribers;
    else data.groups.newsletter.subscribers = subscribers;
    const result = validate(data);
    assert.equal(result.groups.newsletter, null);
    assert.ok(result.groups.talks);
  });
}

for (const [description, updateGroup] of [
  ['future definition version', (group) => ({ ...group, definitionVersion: 2 })],
  ['non-current basis', (group) => ({ ...group, basis: 'cumulative' })],
  ['invalid collection date', (group) => ({ ...group, collectedAt: 'not-a-date' })],
  ['non-canonical collection date', (group) => ({ ...group, collectedAt: '2026-08-01T00:00:00Z' })],
  ['invalid scope hash', (group) => ({ ...group, scopeId: 'not-a-sha256' })],
  ['cumulative counts payload', (group) => ({ ...group, counts: { all: 27, en: 27, es: 0 } })],
  ['unsupported source language', (group) => ({ ...group, publication: { ...group.publication, language: 'fr' } })],
  ['missing source language', (group) => ({ ...group, publication: { id: 'simple-aws', label: 'Simple AWS' } })],
  ['wrong publication identity', (group) => ({ ...group, publication: { ...group.publication, id: 'other-publication' } })],
  ['wrong publication label', (group) => ({ ...group, publication: { ...group.publication, label: 'Other publication' } })]
]) {
  test('newsletter rejects ' + description, () => {
    const data = snapshotWithNewsletter();
    data.groups.newsletter = updateGroup(data.groups.newsletter);
    const result = validate(data);
    assert.equal(result.groups.newsletter, null);
    assert.ok(result.groups.talks);
  });
}

test('directoryOutboundClicks validation', () => {
  const cases = [
    ['unsupported definition version', (group) => { group.definitionVersion = 2; }],
    ['private property field', (group) => { group.propertyId = '424203315'; }],
    ['unknown record key', (group) => { group.records.lifetime = directoryOutboundClicksRecord('12m'); }],
    ['malformed record map', (group) => { group.records = []; }]
  ];

  for (const [description, mutate] of cases) {
    const data = snapshotWithDirectoryOutboundClicks();
    mutate(data.groups.directoryOutboundClicks);
    const result = validate(data);
    assert.ok(result.groups.articles);
    assert.equal(result.directoryOutboundClicks, null, description);
  }
});

test('directoryOutboundClicks periods', () => {
  const cases = [
    ['wrong basis', (record) => { record.basis = 'recorded-total'; }],
    ['noncanonical collection timestamp', (record) => { record.collectedAt = '2026-09-06T00:00:00Z'; }],
    ['invalid scope hash', (record) => { record.scopeId = 'not-a-sha256'; }],
    ['wrong publication identity', (record) => { record.publication.id = 'simple-aws'; }],
    ['wrong publication label', (record) => { record.publication.label = 'Simple AWS'; }],
    ['wrong publication language', (record) => { record.publication.language = 'en'; }],
    ['invalid timezone', (record) => { record.timeZone = 'Not/AZone'; }],
    ['invalid interval', (record) => { record.startDate = '2026-02-30'; }],
    ['unsafe click count', (record) => { record.clicks = Number.MAX_SAFE_INTEGER + 1; }],
    ['missing qualifications', (record) => { delete record.qualifications; }],
    ['duplicate qualification', (record) => { record.qualifications = ['sampled', 'sampled']; }],
    ['provider qualification', (record) => { record.qualifications = ['provider-warning']; }],
    ['private host field', (record) => { record.hostname = 'dondeaprendoaws.com'; }]
  ];

  for (const [description, mutate] of cases) {
    const data = snapshotWithDirectoryOutboundClicks();
    mutate(data.groups.directoryOutboundClicks.records['12m']);
    const result = validate(data);
    assert.ok(result.groups.articles);
    assert.equal(result.directoryOutboundClicks['12m'], null, description);
    assert.ok(result.directoryOutboundClicks['30d']);
  }
});

test('directoryViews validation', () => {
  const cases = [
    ['wrong publication identity', (group) => {
      group.records['12m'].publication = { id: 'simple-aws', label: 'Simple AWS', language: 'es' };
    }, true],
    ['wrong publication language', (group) => {
      group.records['12m'].publication.language = 'en';
    }, true],
    ['private provider field', (group) => {
      group.records['12m'].propertyId = '424203315';
    }, true],
    ['unknown record key', (group) => {
      group.records.lifetime = directoryViewsRecord('12m');
    }, false],
    ['unknown directory group field', (group) => {
      group.hostname = 'dondeaprendoaws.com';
    }, false]
  ];

  for (const [description, mutate, periodOnly] of cases) {
    const data = snapshotWithDirectoryViews();
    mutate(data.groups.directoryViews);
    const result = validate(data);
    assert.ok(result.groups.articles);
    if (!periodOnly) { assert.equal(result.directoryViews, null, description); continue; }
    assert.equal(result.directoryViews['12m'], null, description);
    assert.ok(result.directoryViews['30d']);
  }
});

test('articleSearchClicks validation', () => {
  const invalidRecordCases = [
    ['unsafe clicks', { clicks: Number.MAX_SAFE_INTEGER + 1 }],
    ['string clicks', { clicks: '1200' }],
    ['negative clicks', { clicks: -1 }],
    ['invalid interval date', { startDate: '2026-02-30' }],
    ['wrong timezone', { timeZone: 'America/New_York' }],
    ['wrong basis', { basis: 'recorded-total' }],
    ['invalid scope hash', { scopeId: 'not-a-sha256' }],
    ['extra provider field', { query: 'private search query' }]
  ];

  for (const [description, changes] of invalidRecordCases) {
    const data = snapshotWithArticleSearchClicks();
    Object.assign(data.groups.articleSearchClicks.records['12m'], changes);
    const result = validate(data);
    assert.ok(result.groups.articles);
    assert.equal(result.articleSearchClicks['12m'], null, description);
    assert.ok(result.articleSearchClicks['30d']);
  }
});

for (const spec of newsletterEmailMetricSpecs) {
  test(spec.group + ' isolates invalid periods and groups', () => {
    const invalidRecordCases = [
      ['wrong basis', { basis: 'recorded-total' }],
      ['wrong timezone', { timeZone: 'America/Los_Angeles' }],
      ['invalid collection timestamp', { collectedAt: '2026-09-11T00:00:00Z' }],
      ['invalid interval date', { startDate: '2026-02-30' }],
      ['reversed interval', { startDate: '2026-09-08', endDate: '2026-09-07' }],
      ['invalid scope hash', { scopeId: 'not-a-sha256' }],
      ['wrong publication', { publication: { id: 'other', label: 'Simple AWS', language: 'en' } }],
      ['wrong content language', { publication: { id: 'simple-aws', label: 'Simple AWS', language: 'es' } }],
      ['negative metric', { [spec.metric]: -1 }],
      ['fractional metric', { [spec.metric]: 1.5 }],
      ['unsafe integer metric', { [spec.metric]: Number.MAX_SAFE_INTEGER + 1 }],
      ['string metric', { [spec.metric]: '1200' }],
      ['null metric', { [spec.metric]: null }],
      ['boolean metric', { [spec.metric]: true }],
      ['unexpected record key', { qualifications: [] }]
    ];

    for (const [description, changes] of invalidRecordCases) {
      const data = snapshotWithNewsletterEngagements();
      Object.assign(data.groups[spec.group].records['12m'], changes);
      const result = validate(data);
      assert.equal(result[spec.group]['12m'], null, description);
      assert.ok(result[spec.group]['30d']);
      assert.ok(result[newsletterEmailMetricSpecs.find(x => x !== spec).group]['12m']);
    }
    for (const [description, mutate] of [
      ['unknown period key', (group) => { group.records.total = newsletterEmailRecord(spec.metric, '12m'); }],
      ['unknown group key', (group) => { group.future = true; }],
      ['unsupported definition version', (group) => { group.definitionVersion = 3; }]
    ]) {
      const data = snapshotWithNewsletterEngagements();
      mutate(data.groups[spec.group]);
      assert.equal(validate(data)[spec.group], null, description);
    }
  });
}

const invalidSnapshots = [
  ['unknown source', snapshot({ sources: [caylent, { id: 'unknown', label: 'Unknown' }] })],
  ['duplicate source', snapshot({ sources: [caylent, { ...caylent }] })],
  ['mislabeled source', snapshot({ sources: [{ id: 'caylent', label: 'AWS Builder Center' }] })],
  ['Builder Center only', snapshot({ sources: [builderCenter] })],
  ['unsupported document schema', snapshot({ schemaVersion: 99 })],
  ['unsupported article definition', snapshot({ definitionVersion: 2 })]
];

for (const [description, data] of invalidSnapshots) {
  test(description, () => assert.ok(!validate(data)?.groups.articles));
}

const unknownRootGroupSnapshot = snapshotWithNewsletter();
unknownRootGroupSnapshot.groups.newsletters = unknownRootGroupSnapshot.groups.books;
const unknownRootGroupWithViewsSnapshot = snapshotWithArticleViews();
unknownRootGroupWithViewsSnapshot.groups.newsletters = unknownRootGroupWithViewsSnapshot.groups.books;

const invalidDocuments = [
  ['unsupported root schema', { ...threeGroupSnapshot(), schemaVersion: 2 }],
  ['unknown group key beside valid newsletter', unknownRootGroupSnapshot],
  ['unknown group key beside valid article views', unknownRootGroupWithViewsSnapshot],
  ['malformed fetch response', null]
];

for (const [description, data] of invalidDocuments) {
  test(description, () => assert.equal(validate(data), null));
}

function newsletterEmailHistoryRecord(metric, overrides = {}) {
  const observedAt = metric === 'opens' ? '2026-11-16T20:30:00.000Z' : '2026-11-17T21:45:00.000Z';
  return newsletterEmailRecord(metric, '12m', {
    basis: 'reported-history',
    collectedAt: observedAt,
    scopeId: (metric === 'opens' ? 'f' : 'e').repeat(64),
    startDate: '2022-11-13',
    endDate: metric === 'opens' ? '2026-11-13' : '2026-11-14',
    [metric]: metric === 'opens' ? 762757 : 30261,
    ...overrides
  });
}

function newsletterEmailHistoryRecords(metric, { total = true } = {}) {
  const records = newsletterEmailRecords(metric);
  if (total) records.total = newsletterEmailHistoryRecord(metric);
  return records;
}

function snapshotWithNewsletterReportedHistory({
  data = snapshotWithNewsletter(),
  opens = newsletterEmailHistoryRecords('opens'),
  clicks = newsletterEmailHistoryRecords('clicks')
} = {}) {
  data.groups.newsletterEmailOpens = { definitionVersion: 2, records: opens };
  data.groups.newsletterEmailVerifiedClicks = { definitionVersion: 2, records: clicks };
  return data;
}


test('each email history total needs its own three-day UTC cutoff', () => {
  const valid = snapshotWithNewsletterReportedHistory();
  assert.equal(validate(valid).newsletterEmailOpens.total.opens, 762757);
  assert.equal(validate(valid).newsletterEmailVerifiedClicks.total.clicks, 30261);
  for (const [description, mutate] of [
    ['non-real start date', (record) => { record.startDate = '2022-02-30'; }],
    ['reversed bounds', (record) => { record.startDate = '2026-11-14'; record.endDate = '2026-11-13'; }],
    ['end not three days before UTC observation', (record) => { record.endDate = '2026-11-12'; }],
    ['non-UTC timezone', (record) => { record.timeZone = 'America/Los_Angeles'; }]
  ]) {
    const records = newsletterEmailHistoryRecords('opens');
    mutate(records.total);
    const result = validate(snapshotWithNewsletterReportedHistory({ opens: records }));
    assert.equal(result.newsletterEmailOpens.total, null, description);
    assert.ok(result.newsletterEmailOpens['7d']);
    assert.equal(result.newsletterEmailVerifiedClicks.total.clicks, 30261);
  }
});

const invalidTalks = [
  ['missing occurrences', (group) => { delete group.occurrences; }],
  ['mismatched language counts with the same All total', (group) => { group.counts.en += 1; group.counts.es -= 1; }],
  ['unsupported occurrence language', (group) => { group.occurrences[0].language = 'fr'; }],
  ['impossible delivery date', (group) => { group.occurrences[0].delivery.earliest = '2026-02-30'; group.occurrences[0].delivery.latest = '2026-02-30'; }],
  ['timestamp instead of date-only bound', (group) => { group.occurrences[0].delivery.earliest = '2026-11-16T00:00:00Z'; }],
  ['reversed delivery bounds', (group) => { group.occurrences[0].delivery = { earliest: '2026-11-17', latest: '2026-11-16' }; }],
  ['delivery after the local collection day', (group) => { group.occurrences[0].delivery = { earliest: '2026-11-17', latest: '2026-11-17' }; }],
  ['public occurrence identifier', (group) => { group.occurrences[0].id = 'public-id'; }],
  ['unexpected Talks group field', (group) => { group.providerPayload = {}; }]
];

for (const [description, mutate] of invalidTalks) {
  test('talks reject ' + description, () => {
    const data = snapshotWithNewsletter();
    mutate(data.groups.talks);
    const result = validate(data);
    assert.equal(result.groups.talks, null);
    assert.ok(result.groups.articles);
  });
}

const invalidContentReachCases = [
  ['an unexpected private field', (group) => { group.privateInputKey = 'must not be public'; }],
  ['an unknown definition', (group) => { group.definitionVersion = 2; }],
  ['a 30-day interval labeled as seven days', (group) => {
    for (const cell of group.results.filter(({ period }) => period === '7d')) {
      cell.interval.startDate = '2026-11-06';
      for (const row of cell.contributions.filter(({ views }) => views !== null)) row.startDate = cell.interval.startDate;
    }
  }],
  ['a finite period with a different cutoff', (group) => {
    for (const cell of group.results.filter(({ period }) => period === '7d')) {
      cell.interval = { startDate: '2026-11-28', endDate: '2026-12-04' };
      for (const row of cell.contributions.filter(({ views }) => views !== null)) Object.assign(row, cell.interval);
    }
  }],
  ['a duplicate source-language identity', (group) => {
    const spanishTotal = group.results.find(({ period, language }) => period === 'total' && language === 'es');
    const allTotal = group.results.find(({ period, language }) => period === 'total' && language === 'all');
    const duplicateUnknown = structuredClone(spanishTotal.contributions.find(({ sourceId }) => sourceId === 'donde-aprendo-aws'));
    spanishTotal.contributions.push(duplicateUnknown);
    allTotal.contributions.push(structuredClone(duplicateUnknown));
  }],
  ['an All subtotal that contradicts its language cells', (group) => {
    const allTotal = group.results.find(({ period, language }) => period === 'total' && language === 'all');
    const simpleAws = allTotal.contributions.find(({ sourceId }) => sourceId === 'simple-aws');
    simpleAws.views += 1;
    allTotal.views = allTotal.contributions.reduce((sum, { views }) => sum + (views ?? 0), 0);
  }],
  ['an arithmetic overflow in a language subtotal', (group) => {
    const englishTotal = group.results.find(({ period, language }) => period === 'total' && language === 'en');
    const allTotal = group.results.find(({ period, language }) => period === 'total' && language === 'all');
    for (const cell of [englishTotal, allTotal]) {
      cell.contributions.find(({ sourceId, language }) => sourceId === 'builder-center' && language === 'en').views = Number.MAX_SAFE_INTEGER;
      cell.contributions.find(({ sourceId, language }) => sourceId === 'simple-aws' && language === 'en').views = 1;
      cell.contributions.find(({ sourceId, language }) => sourceId === 'cloudy-things' && language === 'en').views = 0;
    }
    englishTotal.views = Number.MAX_SAFE_INTEGER;
    allTotal.views = Number.MAX_SAFE_INTEGER;
  }]
];

for (const [description, mutate] of invalidContentReachCases) {
  test('article reach rejects ' + description, () => {
    const data = snapshotWithNewsletter();
    data.groups.contentReach = contentReachGroup();
    mutate(data.groups.contentReach);
    const result = validate(data);
    assert.equal(result.contentReach, null);
    assert.ok(result.groups.articles);
  });
}

function videoBucket({ count = 0, measured = count, views = measured > 0 ? count * 10 : count > 0 ? null : 0, partial = false } = {}) {
  const bucket = { count, measured, views };
  if (partial) bucket.partial = true;
  return bucket;
}

function videosGroup({ observedAt = '2026-12-15T00:00:00.000Z', languages } = {}) {
  return {
    definitionVersion: 1,
    observedAt,
    languages: languages ?? {
      en: {
        sessions: videoBucket({ count: 2, views: 178 }),
        other: videoBucket({ count: 1, views: 579 }),
        events: videoBucket()
      },
      es: {
        sessions: videoBucket({ count: 1, views: 109 }),
        other: videoBucket(),
        events: videoBucket({ count: 1, views: 56 })
      },
      unassigned: {
        sessions: videoBucket({ count: 1, views: 20 }),
        other: videoBucket({ count: 1, views: 30 }),
        events: videoBucket()
      }
    }
  };
}

function snapshotWithVideos({ data = snapshotWithNewsletter(), group = videosGroup() } = {}) {
  data.groups.videos = group;
  return data;
}

test('invalid videos groups are isolated from existing statistics and older snapshots', () => {
  const invalidCases = [
    ['unexpected group field', (group) => ({ ...group, privateField: true })],
    ['partial without measured observations', (group) => ({
      ...group,
      languages: {
        ...group.languages,
        en: { ...group.languages.en, sessions: videoBucket({ count: 1, measured: 0, views: null, partial: true }) }
      }
    })],
    ['wrong empty views value', (group) => ({
      ...group,
      languages: {
        ...group.languages,
        en: { ...group.languages.en, sessions: { count: 0, measured: 0, views: null } }
      }
    })],
    ['count arithmetic overflow', (group) => ({
      ...group,
      languages: {
        en: { sessions: videoBucket({ count: Number.MAX_SAFE_INTEGER, views: 1 }), other: videoBucket(), events: videoBucket() },
        es: { sessions: videoBucket({ count: 1 }), other: videoBucket(), events: videoBucket() },
        unassigned: { sessions: videoBucket(), other: videoBucket(), events: videoBucket() }
      },
      observedAt: '2026-12-15T00:00:00.000Z'
    })]
  ];
  for (const [description, mutate] of invalidCases) {
    const result = validate(snapshotWithVideos({ group: mutate(videosGroup()) }));
    assert.equal(result.videos, null, description);
    assert.ok(result.groups.articles, description);
  }
  const legacy = validate(snapshot());
  assert.equal(legacy.videos, undefined);
  assert.ok(legacy.groups.articles);
});

test('video history keeps partial observations and never fills missing views with zero', () => {
  const history = vm.runInNewContext(clientSource + '\nvideoHistory', {
    URL, document: { getElementById: () => null }
  });
  for (const views of [7, 0, null]) {
    const group = videosGroup();
    for (const language of Object.values(group.languages)) {
      language.sessions = videoBucket();
    }
    group.languages.en.sessions = videoBucket({
      count: 2, measured: views === null ? 0 : 1, views, partial: views !== null
    });
    const validated = validate(snapshotWithVideos({ group }));
    assert.ok(validated.videos);
    const sessions = history(validated.videos).rows[0];
    assert.equal(sessions.count, 2);
    assert.equal(sessions.values.all, views);
    assert.equal(sessions.values.en, views);
  }
});
