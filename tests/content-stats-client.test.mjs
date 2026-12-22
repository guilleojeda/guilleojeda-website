import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { JSDOM } from 'jsdom';
import { contentReachGroup, contentReachPeriods, recordedReachGroup } from './fixtures/content-reach.mjs';

const clientSource = readFileSync(new URL('../src/scripts/content-stats.js', import.meta.url), 'utf8');
const testingSource = `${clientSource}\n;globalThis.__statsTesting = { validateSnapshot, countEditorialPeriod, validateContentReach };`;
const collectedAt = '2026-12-05T12:00:00.000Z';
const articleSource = { id: 'caylent', label: 'Caylent' };
const websiteSource = { id: 'website-inventory', label: 'Website inventory' };
const newsletterPublication = { id: 'simple-aws', label: 'Simple AWS', language: 'en' };
const articleDestination = (slug) => `https://caylent.com/blog/${slug}`;

function articleRecord(index, { language = index % 2 ? 'en' : 'es', publishedAt = '2026-12-01', title = `Fixture article ${index}` } = {}) {
  return {
    id: index.toString(16).padStart(64, '0'),
    title,
    language,
    publishedAt,
    publications: [{ sourceId: articleSource.id, title, publishedAt, url: articleDestination(`fixture-${index}`), emailOnly: false }]
  };
}

function articleGroup(records = [articleRecord(1), articleRecord(2)]) {
  return {
    definitionVersion: 2,
    basis: 'cumulative',
    collectedAt,
    scopeId: 'a'.repeat(64),
    sources: [articleSource],
    counts: {
      all: records.length,
      en: records.filter(({ language }) => language === 'en').length,
      es: records.filter(({ language }) => language === 'es').length
    },
    records
  };
}

function talksGroup(occurrences = [
  { language: 'en', delivery: { earliest: '2026-12-03', latest: '2026-12-03' } },
  { language: 'es', delivery: { earliest: '2026-12-02', latest: '2026-12-02' } }
]) {
  return {
    definitionVersion: 2,
    basis: 'cumulative',
    collectedAt,
    scopeId: 'b'.repeat(64),
    sources: [websiteSource],
    counts: {
      all: occurrences.length,
      en: occurrences.filter(({ language }) => language === 'en').length,
      es: occurrences.filter(({ language }) => language === 'es').length
    },
    occurrences
  };
}

function baseSnapshot({ reach = recordedReachGroup(), records, videos = true } = {}) {
  const groups = {
    articles: articleGroup(records),
    talks: talksGroup(),
    books: {
      definitionVersion: 1,
      basis: 'cumulative',
      collectedAt,
      scopeId: 'c'.repeat(64),
      sources: [websiteSource],
      counts: { all: 3, en: 2, es: 1 }
    },
    newsletter: {
      definitionVersion: 1,
      basis: 'current',
      collectedAt,
      scopeId: 'd'.repeat(64),
      publication: newsletterPublication,
      subscribers: 27
    },
    contentReach: reach
  };
  if (videos) {
    groups.videos = {
      definitionVersion: 1,
      observedAt: '2026-12-05T12:00:00.000Z',
      languages: {
        en: {
          sessions: { count: 2, measured: 2, views: 20 },
          other: { count: 1, measured: 1, views: 30 },
          events: { count: 0, measured: 0, views: 0 }
        },
        es: {
          sessions: { count: 1, measured: 1, views: 11 },
          other: { count: 1, measured: 1, views: 12 },
          events: { count: 1, measured: 1, views: 13 }
        },
        unassigned: {
          sessions: { count: 1, measured: 1, views: 14 },
          other: { count: 0, measured: 0, views: 0 },
          events: { count: 0, measured: 0, views: 0 }
        }
      }
    };
  }
  return { schemaVersion: 1, groups };
}

function setReachIntervals(data, intervals) {
  for (const [period, interval] of Object.entries(intervals)) {
    for (const result of data.groups.contentReach.results.filter((item) => item.period === period)) {
      result.interval = structuredClone(interval);
      for (const contribution of result.contributions) {
        if (contribution.startDate) contribution.startDate = interval.startDate;
        if (contribution.endDate) contribution.endDate = interval.endDate;
      }
    }
  }
}

function catalogPublication({ sourceId = 'caylent', title, publishedAt = '2024-01-01', url, emailOnly = false } = {}) {
  const slug = String(title ?? 'fixture article').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  return {
    sourceId,
    title: title ?? 'Fixture article',
    publishedAt,
    url: url === undefined ? articleDestination(slug || 'article') : url,
    emailOnly
  };
}

function catalogRecord(index, { title = `Article ${index}`, language = index % 2 ? 'en' : 'es', publishedAt = '2024-01-01', publications } = {}) {
  return {
    id: index.toString(16).padStart(64, '0'),
    title,
    language,
    publishedAt,
    publications: publications ?? [catalogPublication({ title, publishedAt })]
  };
}

function catalogSnapshot(records) {
  return baseSnapshot({ records });
}

function tableMarkup(name) {
  return `<table data-stats-table="${name}"><thead><tr><th scope="col">Name</th><th scope="col">ES</th><th scope="col">EN</th><th scope="col">Total</th></tr></thead><tbody></tbody></table>`;
}

function statsMarkup(locale) {
  const labels = locale === 'es'
    ? [['total', 'Total histórico'], ['7d', 'Últimos 7 días'], ['30d', 'Últimos 30 días'], ['90d', 'Últimos 90 días'], ['12m', 'Últimos 12 meses'], ['ytd', 'Año en curso']]
    : [['total', 'All time'], ['7d', 'Last 7 days'], ['30d', 'Last 30 days'], ['90d', 'Last 90 days'], ['12m', 'Last 12 months'], ['ytd', 'Year to date']];
  return `<section id="content-stats" data-stats-source="/content-stats/v1/current.json" data-stats-locale="${locale}">
    <select data-reach-period disabled>${labels.map(([value, label]) => `<option value="${value}">${label}</option>`).join('')}</select>
    <p data-reach-status></p><p data-stats-attendance-note hidden></p><strong data-reach-value></strong><span data-reach-unit></span>
    <div data-reach-bar hidden><span></span><span></span><span></span></div>
    <div data-reach-share="es"></div><div data-reach-share="en"></div><div><span data-reach-share="unassigned"></span></div>
    ${tableMarkup('reach')}<div data-stats-block="sources"><span data-stats-date></span>${tableMarkup('sources')}</div><div data-stats-block="activity">${tableMarkup('activity')}</div><div data-stats-block="orders">${tableMarkup('orders')}</div>${tableMarkup('catalog')}<div data-stats-block="videos"><span data-stats-date></span>${tableMarkup('videos')}</div>
    ${['articles', 'talks', 'videos', 'books', 'newsletter'].map((kind) => `<span data-stats-overview-value="${kind}">Loading…</span>`).join('')}
  </section>`;
}

function catalogMarkup(locale) {
  return `<section id="article-catalog" data-catalog-source="/content-stats/v1/current.json" data-catalog-locale="${locale}">
    <input data-catalog-query type="search"><select data-catalog-sort><option value="date-desc">Date</option><option value="date-asc">Date</option><option value="title-asc">Title</option><option value="title-desc">Title</option><option value="source-asc">Source</option><option value="source-desc">Source</option></select>
    <select data-catalog-language><option value="all">All</option><option value="en">English</option><option value="es">Spanish</option></select><select data-catalog-size><option value="10">10</option><option value="20">20</option><option value="50">50</option></select>
    <span data-catalog-collected-date></span><span data-catalog-coverage></span><p data-catalog-status>Loading articles…</p>
    <div data-catalog-results hidden><span data-catalog-range></span><ol data-catalog-list></ol></div><p data-catalog-empty hidden></p><p data-catalog-fallback></p>
    <button type="button" data-catalog-previous disabled>Previous</button><button type="button" data-catalog-next disabled>Next</button>
  </section>`;
}

function createPage({ now = collectedAt, locale = 'en', data = baseSnapshot(), includeStats = true, includeCatalog = false, fetchError, responseOk = true, jsonError, fetchGate, url = 'https://guilleojeda.com/', hashTarget } = {}) {
  const dom = new JSDOM(`<!doctype html><html lang="${locale}"><body><a class="lang-toggle" href="${locale === 'es' ? '/' : '/es/'}">Language</a>${includeStats ? statsMarkup(locale) : ''}${includeCatalog ? catalogMarkup(locale) : ''}${hashTarget ? `<div id="${hashTarget}" style="scroll-margin-top: 0"></div>` : ''}</body></html>`, { url, pretendToBeVisual: true });
  const { window } = dom;
  const { document } = window;
  const fetchCalls = [];
  const historyCalls = [];
  for (const method of ['pushState', 'replaceState']) {
    const original = window.history[method].bind(window.history);
    window.history[method] = (state, title, nextUrl) => {
      historyCalls.push({ method, state, title, url: nextUrl === null ? null : String(nextUrl), href: new URL(nextUrl ?? window.location.href, window.location.href).href });
      return original(state, title, nextUrl);
    };
  }
  const fetchImpl = async (requestUrl, options) => {
    fetchCalls.push({ url: String(requestUrl), options });
    if (fetchError) throw fetchError;
    if (fetchGate) await fetchGate;
    return { ok: responseOk, json: async () => { if (jsonError) throw jsonError; return data; } };
  };
  window.fetch = fetchImpl;
  window.getComputedStyle = () => ({ scrollMarginTop: '0px' });
  const target = hashTarget ? document.getElementById(hashTarget) : null;
  const page = { scrolls: [] };
  if (target) {
    target.getBoundingClientRect = () => ({ top: 0 });
    target.scrollIntoView = (options) => { page.scrolls.push(options.behavior); };
  }
  for (const element of document.querySelectorAll('select, input, button')) {
    element.dispatch = (name) => element.dispatchEvent(new window.Event(name, { bubbles: false }));
  }
  const context = {
    document, window, location: window.location, history: window.history, URL, URLSearchParams,
    Date: class extends Date { static now() { return Date.parse(now); } },
    fetch: fetchImpl, Intl, setTimeout, clearTimeout, console
  };
  vm.runInNewContext(testingSource, context, { filename: 'src/scripts/content-stats.js' });
  const section = document.getElementById('content-stats');
  const catalogRoot = document.getElementById('article-catalog');
  const catalog = catalogRoot ? {
    root: catalogRoot,
    query: catalogRoot.querySelector('[data-catalog-query]'), sort: catalogRoot.querySelector('[data-catalog-sort]'),
    language: catalogRoot.querySelector('[data-catalog-language]'), size: catalogRoot.querySelector('[data-catalog-size]'),
    collectedDate: catalogRoot.querySelector('[data-catalog-collected-date]'), coverage: catalogRoot.querySelector('[data-catalog-coverage]'),
    status: catalogRoot.querySelector('[data-catalog-status]'), results: catalogRoot.querySelector('[data-catalog-results]'),
    range: catalogRoot.querySelector('[data-catalog-range]'), list: catalogRoot.querySelector('[data-catalog-list]'),
    empty: catalogRoot.querySelector('[data-catalog-empty]'), previous: catalogRoot.querySelector('[data-catalog-previous]'), next: catalogRoot.querySelector('[data-catalog-next]')
  } : null;
  Object.assign(page, {
    dom, window, document, location: window.location, history: window.history, historyCalls, section, catalog, data,
    testing: context.__statsTesting,
    periodSelector: section?.querySelector('[data-reach-period]'),
    reach: section ? {
      value: section.querySelector('[data-reach-value]'), unit: section.querySelector('[data-reach-unit]'), status: section.querySelector('[data-reach-status]'),
      bar: section.querySelector('[data-reach-bar]'),
      shares: Object.fromEntries(['es', 'en', 'unassigned'].map((lang) => [lang, section.querySelector(`[data-reach-share="${lang}"]`)])),
      tables: Object.fromEntries(['reach', 'sources', 'activity', 'orders', 'catalog', 'videos'].map((name) => [name, section.querySelector(`[data-stats-table="${name}"]`)]))
    } : null,
    overview: section ? Object.fromEntries(['articles', 'talks', 'videos', 'books', 'newsletter'].map((kind) => [kind, section.querySelector(`[data-stats-overview-value="${kind}"]`)])) : null,
    langToggle: document.querySelector('.lang-toggle'),
    fetchCalls,
    get fetchCount() { return fetchCalls.length; },
    async settle() { await new Promise((resolve) => setImmediate(resolve)); await new Promise((resolve) => setImmediate(resolve)); }
  });
  return page;
}

function tableRows(table) {
  return [...table.tBodies[0].rows].map((row) => [...row.cells].map((cell) => cell.textContent.trim()));
}

function rowFor(table, label) {
  return [...table.tBodies[0].rows].find((row) => row.cells[0].textContent.startsWith(label));
}

function visibleNumbers(row) {
  return [...row.cells].slice(1).map((cell) => cell.textContent.trim());
}

function catalogRecordIds(page) {
  return [...page.catalog.list.children].map((row) => row.dataset.catalogRecord);
}

function setCatalogQuery(page, value) {
  page.catalog.query.value = value;
  page.catalog.query.dispatch('input');
}

function snapshotWithProductOrders() {
  const data = structuredClone(baseSnapshot());
  const group = data.groups.contentReach;
  const observedAt = '2026-12-08T12:00:00.000Z';
  const products = [
    ['payhip-reading-lists', 2541],
    ['payhip-deploying', 212],
    ['payhip-aws-simple', 1724],
    ['payhip-nodejs', 170],
    ['payhip-jargon', 1930]
  ].map(([sourceId, value]) => ({
    format: 'orders', sourceId, language: 'en', value, basis: 'cumulative', observedAt
  }));
  const orderTotal = products.reduce((sum, row) => sum + row.value, 0);
  for (const row of group.results.filter(({ period, format }) => period === 'total' && format === 'all')) {
    row.unit = 'views-attendances-and-orders';
    if (row.language !== 'es') {
      row.contributions.push(...products.map((item) => ({ ...item })));
      row.value += orderTotal;
    }
  }
  group.results.push(
    { format: 'orders', period: 'total', language: 'en', unit: 'orders', value: orderTotal,
      coverage: 'complete', contributions: products.map((item) => ({ ...item })) },
    { format: 'orders', period: 'total', language: 'es', unit: 'orders', value: null,
      coverage: 'unavailable', contributions: [] },
    { format: 'orders', period: 'total', language: 'all', unit: 'orders', value: orderTotal,
      coverage: 'complete', contributions: products.map((item) => ({ ...item })) }
  );
  return data;
}

function snapshotWithPeriodProductOrders({ omitSourceId } = {}) {
  const data = snapshotWithProductOrders();
  const period = '7d';
  const interval = data.groups.contentReach.results.find(({ period: candidate, format, language }) =>
    candidate === period && format === 'all' && language === 'all').interval;
  const products = [
    ['payhip-reading-lists', 0],
    ['payhip-deploying', 12],
    ['payhip-aws-simple', 3],
    ['payhip-nodejs', 4],
    ['payhip-jargon', 8]
  ].filter(([sourceId]) => sourceId !== omitSourceId).map(([sourceId, value]) => ({
    format: 'orders', sourceId, language: 'en', value, basis: 'period',
    observedAt: '2026-12-08T12:00:00.000Z', ...interval,
    timeZone: 'America/Argentina/Cordoba',
    ...(sourceId === 'payhip-reading-lists' ? {
      startDate: '2026-12-02', endDate: interval.endDate, partial: true
    } : {})
  }));
  const orderTotal = products.reduce((sum, row) => sum + row.value, 0);
  for (const row of data.groups.contentReach.results.filter(({ period: candidate, format }) =>
    candidate === period && format === 'all')) {
    row.unit = 'views-attendances-and-orders';
    if (row.language !== 'es') {
      row.contributions.push(...products.map((item) => ({ ...item })));
      row.value += orderTotal;
    }
  }
  data.groups.contentReach.results.push(
    { format: 'orders', period, language: 'en', unit: 'orders', value: orderTotal,
      coverage: 'partial', interval: structuredClone(interval), contributions: products.map((item) => ({ ...item })) },
    { format: 'orders', period, language: 'es', unit: 'orders', value: null,
      coverage: 'unavailable', interval: structuredClone(interval), contributions: [] },
    { format: 'orders', period, language: 'all', unit: 'orders', value: orderTotal,
      coverage: 'partial', interval: structuredClone(interval), contributions: products.map((item) => ({ ...item })) }
  );
  return data;
}

test('jsdom renders one shared snapshot into the redesigned homepage contract', async () => {
  for (const locale of ['en', 'es']) {
    const page = createPage({ locale });
    assert.equal(page.periodSelector.disabled, true);
    await page.settle();
    assert.equal(page.fetchCount, 1);
    assert.equal(page.periodSelector.disabled, false);
    assert.equal(page.periodSelector.value, 'total');
    assert.equal(page.overview.articles.textContent, '2');
    assert.equal(page.overview.talks.textContent, '2');
    assert.equal(page.overview.books.textContent, '3');
    assert.equal(page.overview.newsletter.textContent, '27');
    assert.equal(page.overview.videos.textContent, '7');
    assert.equal(page.reach.value.textContent, '177');
    assert.match(page.reach.unit.textContent, locale === 'es' ? /vistas y asistencias/ : /views and attendances/);
    assert.equal(page.reach.bar.hidden, false);
    assert.deepEqual(visibleNumbers(rowFor(page.reach.tables.reach, locale === 'es' ? 'Vistas' : 'Article')), ['0', '150', '150']);
    assert.equal(page.reach.tables.activity.tBodies[0].rows.length, 0);
    assert.equal(page.fetchCalls[0].url, 'https://guilleojeda.com/content-stats/v1/current.json');
  }
});

test('the five Payhip counters map to three lifetime metrics without changing the total', async () => {
  for (const locale of ['en', 'es']) {
    const page = createPage({ locale, data: snapshotWithProductOrders() });
    await page.settle();
    assert.equal(page.reach.value.textContent, '6,754'.replace(',', locale === 'es' ? '.' : ','));
    const es = locale === 'es';
    assert.match(page.reach.unit.textContent, es ? /copias vendidas e inscripciones/ : /copies sold, and enrollments/);
    const expected = es ? [['Copias vendidas','1.894'], ['Inscripciones al curso','212'], ['Vistas de recursos','4.471']]
      : [['Book copies sold','1,894'], ['Course enrollments','212'], ['Resource views','4,471']];
    for (const [label, count] of expected) {
      assert.deepEqual(visibleNumbers(rowFor(page.reach.tables.reach, label)), [es ? '-Sin datos' : '-No data', count, count]);
    }
    const orderTable = page.reach.tables.orders;
    assert.equal(orderTable.tBodies[0].rows.length, 5);
    assert.match(orderTable.textContent, /Simple AWS Reading Lists/);
    assert.match(orderTable.textContent, /Dec 8|8(?: de)? dic/);
    page.periodSelector.value = '7d';
    page.periodSelector.dispatch('change');
    assert.equal(page.reach.value.textContent, '203');
    for (const [label] of expected) assert.equal(rowFor(page.reach.tables.reach, label), undefined);
    assert.equal(orderTable.tBodies[0].rows.length, 0);
  }
});

test('finite Payhip history appears with measured zeros and its own dates', async () => {
  for (const locale of ['en', 'es']) {
    const page = createPage({ locale, data: snapshotWithPeriodProductOrders() });
    await page.settle();
    page.periodSelector.value = '7d';
    page.periodSelector.dispatch('change');
    assert.equal(page.reach.value.textContent, '230');
    assert.match(page.reach.unit.textContent, locale === 'es'
      ? /vistas, asistencias, copias vendidas e inscripciones/
      : /views, attendances, copies sold, and enrollments/);
    assert.deepEqual(visibleNumbers(rowFor(page.reach.tables.reach, locale === 'es' ? 'Copias vendidas' : 'Book copies sold')),
      [locale === 'es' ? '-Sin datos' : '-No data', '7', '7']);
    assert.equal(page.reach.tables.orders.tBodies[0].rows.length, 5);
    assert.match(page.reach.tables.orders.textContent, /0/);
    assert.match(page.reach.tables.orders.textContent, locale === 'es' ? /2.*dic.*5.*dic/ : /Dec 2.*Dec 5/);
    assert.doesNotMatch(page.reach.tables.orders.textContent, locale === 'es' ? /8.*dic/ : /Dec 8/);
  }
});

test('finite product detail does not turn an absent product into zero', async () => {
  const page = createPage({ data: snapshotWithPeriodProductOrders({ omitSourceId: 'payhip-jargon' }) });
  await page.settle();
  page.periodSelector.value = '7d';
  page.periodSelector.dispatch('change');
  assert.equal(page.reach.tables.orders.tBodies[0].rows.length, 4);
  assert.doesNotMatch(page.reach.tables.orders.textContent, /Cloud Architecture Jargon Simplified/);
});

test('the client rejects malformed Payhip order rows and contributions', () => {
  const page = createPage();
  const invalidCases = [
    (data) => { data.groups.contentReach.results.find(({ format, language }) => format === 'orders' && language === 'en').contributions[0].sourceId = 'other'; },
    (data) => { data.groups.contentReach.results.find(({ format, language }) => format === 'orders' && language === 'en').contributions[0].views = 1; },
    (data) => { data.groups.contentReach.results.find(({ format, language }) => format === 'orders' && language === 'en').contributions[0].observedAt = '2026-12-08T12:00:00Z'; },
    (data) => { data.groups.contentReach.results.find(({ format, language, period }) => format === 'all' && language === 'all' && period === 'total').unit = 'views-and-attendances'; }
  ];
  for (const mutate of invalidCases) {
    const data = snapshotWithProductOrders();
    mutate(data);
    assert.equal(page.testing.validateSnapshot(data).contentReach, null);
  }
  for (const mutate of [
    (data) => { const row = data.groups.contentReach.results.find(({ period, format, language }) => period === '7d' && format === 'orders' && language === 'en'); delete row.contributions[0].partial; },
    (data) => { const row = data.groups.contentReach.results.find(({ period, format, language }) => period === '7d' && format === 'orders' && language === 'en'); row.contributions[0].basis = 'cumulative'; },
    (data) => { const row = data.groups.contentReach.results.find(({ period, format, language }) => period === '7d' && format === 'orders' && language === 'en'); row.contributions[0].partial = false; }
  ]) {
    const data = snapshotWithPeriodProductOrders();
    mutate(data);
    assert.equal(page.testing.validateSnapshot(data).contentReach, null);
  }
});

test('period selection updates total, matrix, publication rows and editorial windows synchronously', async () => {
  const page = createPage();
  await page.settle();
  page.periodSelector.focus();
  page.periodSelector.value = '7d';
  page.periodSelector.dispatch('change');
  assert.equal(page.fetchCount, 1);
  assert.equal(page.document.activeElement, page.periodSelector);
  assert.equal(page.reach.value.textContent, '203');
  assert.deepEqual(visibleNumbers(rowFor(page.reach.tables.reach, 'Article')), ['99', '100', '199']);
  assert.equal(page.reach.tables.activity.tBodies[0].rows.length, 2);
  assert.match(page.reach.tables.activity.tBodies[0].textContent, /Nov|nov|Dec|dic/);
  assert.ok(page.reach.tables.sources.tBodies[0].rows.length > 0);
});

test('editorial windows use Córdoba dates inclusively and preserve unknown deliveries', async () => {
  const records = [
    articleRecord(10, { language: 'en', publishedAt: '2026-12-05' }),
    articleRecord(11, { language: 'es', publishedAt: '2026-11-29' }),
    articleRecord(12, { language: 'en', publishedAt: null, title: 'Undated article' })
  ];
  records[2].publications[0].publishedAt = null;
  const data = baseSnapshot({ records });
  data.groups.talks = talksGroup([
    { language: 'en', delivery: { earliest: '2026-12-05', latest: '2026-12-05' } },
    { language: 'es', delivery: null }
  ]);
  const page = createPage({ data });
  await page.settle();
  page.periodSelector.value = '7d';
  page.periodSelector.dispatch('change');
  const rows = tableRows(page.reach.tables.activity);
  assert.equal(rows.length, 2);
  assert.match(rows[0][0], /Uncertain date: EN 1/);
  assert.match(rows[1][0], /Uncertain date: ES 1/);
  assert.deepEqual(rows.map((row) => row.slice(1, 4)), [['1', '1', '2'], ['0', '1', '1']]);
});

test('measured zeros stay zero while missing reach cells use a localized accessible dash', async () => {
  const page = createPage({ data: baseSnapshot({ reach: recordedReachGroup(0) }), locale: 'es' });
  await page.settle();
  assert.equal(page.reach.value.textContent, '173');
  const attendance = rowFor(page.reach.tables.reach, 'Asistencia');
  assert.deepEqual(visibleNumbers(attendance), ['0', '-Sin datos', '0']);
  assert.match(attendance.cells[2].textContent, /Sin datos/);
  assert.equal(attendance.cells[2].querySelector('[aria-hidden="true"]').textContent, '-');
});

test('invalid root data leaves one unavailable message without fabricated values or broken navigation', async () => {
  const page = createPage({ data: { schemaVersion: 2, groups: {} } });
  await page.settle();
  assert.equal(page.fetchCount, 1);
  assert.match(page.reach.status.textContent, /unavailable|no disponible/i);
  assert.equal(page.reach.value.textContent, '');
  assert.equal(page.periodSelector.disabled, true);
  assert.ok(page.langToggle);
});

test('invalid optional families are isolated by the validator after removed metrics leave the homepage', () => {
  const page = createPage();
  const snapshot = structuredClone(page.data);
  for (const name of ['directoryViews', 'directoryOutboundClicks', 'articleViews', 'articleSearchClicks', 'newsletterEmailOpens', 'newsletterEmailVerifiedClicks', 'newsletterEmailsSent']) {
    snapshot.groups[name] = { definitionVersion: 99 };
  }
  const validated = page.testing.validateSnapshot(snapshot);
  assert.ok(validated);
  assert.equal(validated.contentReach.definitionVersion, 2);
  for (const name of ['directoryViews', 'directoryOutboundClicks', 'articleViews', 'articleSearchClicks', 'newsletterEmailOpens', 'newsletterEmailVerifiedClicks', 'newsletterEmailsSent']) assert.equal(validated[name], null, name);
  assert.equal(validated.groups.articles.definitionVersion, 2);
});

test('removed metric contracts still validate independently without presentation fixtures', () => {
  const page = createPage();
  const snapshot = structuredClone(page.data);
  const starts = { '7d': '2026-11-30', '30d': '2026-11-06', '90d': '2026-09-07', '12m': '2025-12-06', ytd: '2026-01-01' };
  const records = Object.fromEntries(Object.entries(starts).map(([period, startDate], index) => [period, {
    basis: 'period', collectedAt: `2026-12-0${5 + index}T00:00:00.000Z`, scopeId: String.fromCharCode(101 + index).repeat(64),
    publication: newsletterPublication, timeZone: 'America/Argentina/Cordoba', startDate, endDate: '2026-12-05', views: index + 1, qualifications: []
  }]));
  snapshot.groups.articleViews = { definitionVersion: 1, records: { ...records, total: { ...records['12m'], basis: 'recorded-total', startDate: '2026-01-06', views: 9 } } };
  snapshot.groups.newsletterEmailsSent = { definitionVersion: 1, basis: 'cumulative', collectedAt, scopeId: 'e'.repeat(64), publication: newsletterPublication, sent: 9 };
  const validated = page.testing.validateSnapshot(snapshot);
  assert.ok(validated.articleViews);
  assert.equal(validated.articleViews['7d'].views, 1);
  assert.equal(validated.newsletterEmailsSent.sent, 9);
  snapshot.groups.articleViews.records['7d'].views = '1';
  assert.equal(page.testing.validateSnapshot(snapshot).articleViews['7d'], null);
});

test('catalog uses the shared request, local filtering, safe text and stable pagination', async () => {
  const records = [
    catalogRecord(1, { title: 'Café guide', language: 'en', publishedAt: '2024-05-01' }),
    catalogRecord(2, { title: 'Guía de AWS', language: 'es', publishedAt: '2024-04-01' }),
    catalogRecord(3, { title: '<img src=x onerror=alert(1)> sample', language: 'en', publishedAt: null, publications: [catalogPublication({ title: '<img src=x onerror=alert(1)> sample', publishedAt: null })] })
  ];
  const page = createPage({ data: catalogSnapshot(records), includeCatalog: true });
  await page.settle();
  assert.equal(page.fetchCount, 1);
  assert.equal(page.catalog.query.disabled, false);
  assert.equal(page.catalog.list.children.length, 3);
  assert.equal(page.catalog.list.querySelector('h2').textContent, 'Café guide');
  assert.ok(page.catalog.list.textContent.includes('<img src=x onerror=alert(1)> sample'));
  setCatalogQuery(page, 'guia');
  assert.deepEqual(catalogRecordIds(page), [records[1].id]);
  page.catalog.language.value = 'es';
  page.catalog.language.dispatch('change');
  assert.deepEqual(catalogRecordIds(page), [records[1].id]);
  assert.equal(page.fetchCount, 1);
});

test('catalog URL state preserves unrelated query and fragment while native controls push local state', async () => {
  const records = Array.from({ length: 21 }, (_, index) => catalogRecord(20 + index, { title: `Research ${index}`, language: index % 2 ? 'en' : 'es', publishedAt: `2024-01-${String(index + 1).padStart(2, '0')}` }));
  const page = createPage({ data: catalogSnapshot(records), includeCatalog: true, url: 'https://guilleojeda.com/articles/?utm=one&utm=two#catalog' });
  await page.settle();
  setCatalogQuery(page, 'Research 1');
  page.catalog.sort.value = 'title-desc';
  page.catalog.sort.dispatch('change');
  page.catalog.size.value = '20';
  page.catalog.size.dispatch('change');
  assert.equal(new URL(page.location.href).searchParams.get('q'), 'Research 1');
  assert.deepEqual(new URL(page.location.href).searchParams.getAll('utm'), ['one', 'two']);
  assert.equal(new URL(page.location.href).hash, '#catalog');
  assert.equal(page.historyCalls.at(-1).method, 'pushState');
  assert.equal(page.fetchCount, 1);
});

test('catalog language links retain live filters, unknown parameters and fragment', async () => {
  const page = createPage({ data: catalogSnapshot([catalogRecord(40, { title: 'Language link', language: 'en' })]), includeCatalog: true, url: 'https://guilleojeda.com/articles/?keep=x#catalog' });
  await page.settle();
  setCatalogQuery(page, 'Language');
  page.catalog.language.value = 'en';
  page.catalog.language.dispatch('change');
  const alternate = new URL(page.langToggle.href, page.location.href);
  assert.equal(alternate.pathname, '/es/articles/');
  assert.equal(alternate.searchParams.get('q'), 'Language');
  assert.equal(alternate.searchParams.get('lang'), 'en');
  assert.equal(alternate.searchParams.get('keep'), 'x');
  assert.equal(alternate.hash, '#catalog');
});

test('catalog failed requests keep the current language URL and disable controls', async () => {
  const url = 'https://guilleojeda.com/articles/?q=retained&keep=x#retain';
  const page = createPage({ includeCatalog: true, includeStats: false, fetchError: new Error('failed'), url });
  await page.settle();
  assert.equal(page.catalog.query.disabled, true);
  assert.equal(page.location.href, url);
  assert.equal(new URL(page.langToggle.href, page.location.href).pathname, '/es/articles/');
  assert.equal(new URL(page.langToggle.href, page.location.href).searchParams.get('q'), 'retained');
});

test('shared loading preserves a late videos anchor only when it remains at its scroll position', async () => {
  let release;
  const page = createPage({ hashTarget: 'videos', url: 'https://guilleojeda.com/#videos', fetchGate: new Promise((resolve) => { release = resolve; }) });
  release();
  await page.settle();
  assert.deepEqual(page.scrolls, ['instant']);
  let lateRelease;
  const latePage = createPage({ hashTarget: 'videos', url: 'https://guilleojeda.com/#videos', fetchGate: new Promise((resolve) => { lateRelease = resolve; }) });
  latePage.document.getElementById('videos').getBoundingClientRect = () => ({ top: 12 });
  lateRelease();
  await latePage.settle();
  assert.deepEqual(latePage.scrolls, []);
});

test('invalid reach arithmetic leaves the article catalog usable', async () => {
  const data = baseSnapshot();
  const result = data.groups.contentReach.results.find(({ format, period, language }) => format === 'all' && period === 'total' && language === 'all');
  result.value += 1;
  const page = createPage({ data, includeCatalog: true });
  await page.settle();
  assert.match(page.reach.status.textContent, /unavailable|no disponible/i);
  assert.equal(page.reach.value.textContent, 'No data');
  assert.equal(page.catalog.results.hidden, false, 'healthy catalog remains available when reach is malformed');
  assert.equal(page.catalog.list.children.length, 2);
});

test('invalid reach keeps editorial period activity on its independent inventory clock', async () => {
  const data = baseSnapshot();
  data.groups.contentReach.results[0].value += 1;
  const page = createPage({ data });
  await page.settle();
  page.periodSelector.value = '7d';
  page.periodSelector.dispatch('change');
  assert.match(page.reach.status.textContent, /unavailable/i);
  assert.deepEqual(tableRows(page.reach.tables.activity).map((row) => row.slice(1)), [['1', '1', '2'], ['1', '1', '2']]);
});

test('all six reporting periods are exposed by the one period control', () => {
  const page = createPage();
  assert.deepEqual([...page.periodSelector.options].map(({ value }) => value), ['total', ...contentReachPeriods.filter((period) => period !== 'total')]);
});

function snapshotWithMixedArticleWindows() {
  const data = baseSnapshot({ reach: recordedReachGroup() });
  const windows = [
    { startDate: '2026-11-01', endDate: '2026-11-10', timeZone: 'America/Argentina/Cordoba' },
    { startDate: '2026-11-11', endDate: '2026-11-20', timeZone: 'UTC' }
  ];
  for (const result of data.groups.contentReach.results.filter(({ period, format, language }) =>
    period === 'total' && format === 'articles' && ['en', 'all'].includes(language))) {
    const contribution = result.contributions.find(({ sourceId, language: contributionLanguage }) =>
      sourceId === 'simple-aws' && contributionLanguage === 'en');
    Object.assign(contribution, { windows: structuredClone(windows) });
    delete contribution.startDate;
    delete contribution.endDate;
    delete contribution.timeZone;
  }
  for (const result of data.groups.contentReach.results.filter(({ period, format, language }) =>
    period === 'total' && format === 'all' && ['en', 'all'].includes(language))) {
    const contribution = result.contributions.find(({ format: contributionFormat, sourceId, language: contributionLanguage }) =>
      contributionFormat === 'articles' && sourceId === 'simple-aws' && contributionLanguage === 'en');
    Object.assign(contribution, { windows: structuredClone(windows) });
    delete contribution.startDate;
    delete contribution.endDate;
    delete contribution.timeZone;
  }
  return data;
}

test('article history preserves separate reporting windows across time zones', async () => {
  const page = createPage({ data: snapshotWithMixedArticleWindows() });
  await page.settle();
  assert.match(page.reach.tables.sources.textContent, /Nov 1, 2026 - Nov 10, 2026, Nov 11, 2026 - Nov 20, 2026/);
});

test('the local calendar clamps leap-day starts and includes January 1', async () => {
  const dates = ['2023-02-28', '2023-02-27', '2024-01-01', '2023-12-31'];
  const data = baseSnapshot({ records: dates.map((publishedAt, i) => articleRecord(i + 1, { publishedAt })) });
  data.groups.talks = talksGroup(dates.map(date => ({ language: 'en', delivery: { earliest: date, latest: date } })));
  data.groups.articles.collectedAt = data.groups.talks.collectedAt = '2024-02-29T02:59:00.000Z';
  setReachIntervals(data, {
    '7d': { startDate: '2024-02-22', endDate: '2024-02-28' },
    '30d': { startDate: '2024-01-30', endDate: '2024-02-28' },
    '90d': { startDate: '2023-12-01', endDate: '2024-02-28' },
    '12m': { startDate: '2023-02-28', endDate: '2024-02-28' },
    ytd: { startDate: '2024-01-01', endDate: '2024-02-28' }
  });
  const page = createPage({ data, now: data.groups.talks.collectedAt });
  await page.settle();
  for (const [period, count] of [['12m', '3'], ['ytd', '1']]) {
    page.periodSelector.value = period;
    page.periodSelector.dispatch('change');
    assert.deepEqual(tableRows(page.reach.tables.activity).map(row => row.at(-1)), [count, count]);
  }
});

test('filtered editorial activity uses the actual reach interval across a year boundary', async () => {
  const now = '2027-01-02T12:00:00.000Z';
  const data = baseSnapshot({ records: [
    articleRecord(20, { language: 'en', publishedAt: '2026-12-31' }),
    articleRecord(21, { language: 'es', publishedAt: '2027-01-01' })
  ] });
  data.groups.articles.collectedAt = now;
  data.groups.talks = talksGroup([
    { language: 'en', delivery: { earliest: '2026-12-31', latest: '2026-12-31' } },
    { language: 'es', delivery: { earliest: '2027-01-01', latest: '2027-01-01' } }
  ]);
  data.groups.talks.collectedAt = now;
  setReachIntervals(data, {
    '7d': { startDate: '2026-12-25', endDate: '2026-12-31' },
    '30d': { startDate: '2026-12-02', endDate: '2026-12-31' },
    '90d': { startDate: '2026-10-03', endDate: '2026-12-31' },
    '12m': { startDate: '2026-01-01', endDate: '2026-12-31' },
    ytd: { startDate: '2026-01-01', endDate: '2026-12-31' }
  });
  const page = createPage({ data, now });
  await page.settle();
  page.periodSelector.value = 'ytd';
  page.periodSelector.dispatch('change');
  const rows = tableRows(page.reach.tables.activity);
  assert.deepEqual(rows.map(row => row.slice(1)), [['0', '1', '1'], ['0', '1', '1']]);
  assert.match(rows[0][0], /Jan 1, 2026 - Dec 31, 2026/);
  assert.match(rows[1][0], /Jan 1, 2026 - Dec 31, 2026/);
  assert.equal(page.overview.articles.textContent, '2');
  assert.equal(page.overview.talks.textContent, '2');
  page.periodSelector.value = 'total';
  page.periodSelector.dispatch('change');
  assert.match(page.reach.tables.sources.textContent, /May 2, 2023 - Dec 4, 2026/);
});

test('finite editorial detail separates undated and boundary-spanning sessions from confirmed counts', async () => {
  const data = baseSnapshot();
  data.groups.talks = talksGroup([
    { language: 'es', delivery: null },
    { language: 'en', delivery: { earliest: '2026-11-28', latest: '2026-11-30' } },
    { language: 'en', delivery: { earliest: '2026-11-25', latest: '2026-11-28' } }
  ]);
  const page = createPage({ data, locale: 'es' });
  await page.settle();
  page.periodSelector.value = '7d';
  page.periodSelector.dispatch('change');
  const row = tableRows(page.reach.tables.activity)[1];
  assert.deepEqual(row.slice(1), ['0', '0', '0']);
  assert.match(row[0], /Fecha incierta: ES 1, EN 1/);
  page.periodSelector.value = '30d';
  page.periodSelector.dispatch('change');
  const wider = tableRows(page.reach.tables.activity)[1];
  assert.deepEqual(wider.slice(1), ['0', '2', '2']);
  assert.match(wider[0], /Fecha incierta: ES 1$/);
});

test('social platforms contribute to video views only, with one count for the same video', async () => {
  const data = baseSnapshot();
  for (const row of data.groups.contentReach.results) {
    if (row.period !== 'total' || row.language === 'en' || !['recordings', 'all'].includes(row.format)) continue;
    for (const [sourceId, value] of [['instagram', 43], ['tiktok', 89]]) {
      row.value += value;
      row.contributions.push({ format: 'recordings', language: 'es', sourceId, value, basis: 'cumulative',
        observedAt: '2026-12-07T15:45:00.000Z' });
    }
  }
  const page = createPage({ data });
  await page.settle();
  assert.deepEqual(visibleNumbers(rowFor(page.reach.tables.reach, 'Video')), ['143', '7', '155']);
  assert.match(page.reach.tables.videos.textContent, /Instagram.*43.*TikTok.*89/);
  assert.equal(page.overview.videos.textContent, '7');
  page.periodSelector.value = '7d';
  page.periodSelector.dispatch('change');
  assert.equal(page.reach.value.textContent, '203');
});
