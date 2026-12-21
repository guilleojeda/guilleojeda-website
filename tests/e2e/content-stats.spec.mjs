import { expect, test } from '@playwright/test';
import { publicStats } from '../fixtures/public-stats.mjs';

const endpoint = '/content-stats/v1/current.json';
const table = (root, kind) => root.locator('table[data-stats-table="' + kind + '"]');
const metric = (root, kind) => root.locator('[data-stats-overview-value="' + kind + '"]');
const share = (root, language) => root.locator('[data-reach-share="' + language + '"]');
const hero = (root) => root.locator('[data-reach-value]');
const bar = (root) => root.locator('[data-reach-bar]');
const unavailable = /no (hay datos|disponible|están disponibles|se pueden mostrar)|unavailable|no data/i;

async function open(page, path, data, now = '2026-12-08T01:00:00Z') {
  await page.clock.setFixedTime(new Date(now));
  const requests = [];
  await page.route(endpoint, (route) => {
    requests.push(route.request().url());
    return route.fulfill({ json: data });
  });
  await page.goto(path + '#content-stats');
  const root = page.locator('#content-stats');
  await expect(root.locator('select:enabled').first()).toBeEnabled();
  return { root, requests };
}

async function checkRows(target, expected, missing) {
  await expect(target).toBeVisible();
  const rows = target.locator('tbody tr');
  await expect(rows).toHaveCount(expected.length);
  for (const [i, values] of expected.entries()) {
    const cells = rows.nth(i).getByRole('cell');
    await expect(cells).toHaveCount(3);
    for (const [j, value] of values.entries()) {
      const cell = cells.nth(j);
      if (value === null) {
        await expect(cell).toHaveAccessibleName(missing);
        await expect(cell).toContainText('-');
      } else {
        await expect(cell).toHaveText(String(value));
      }
    }
  }
}

// ES, EN, combined. The five unassigned plays are included once in the lifetime total.
const periods = [
  ['7d', 379, [279, 100], [99, 100, 199], [[1, 0, 1], [1, 0, 1]]],
  ['30d', 201, [99, 102], [99, 102, 201], [[1, 1, 2], [1, 1, 2]]],
  ['90d', 104, [null, 104], [null, 104, 104], [[1, 1, 2], [1, 2, 3]]],
  ['12m', 106, [null, 106], [null, 106, 106], [[1, 2, 3], [1, 2, 3]]],
  ['ytd', 108, [null, 108], [null, 108, 108], [[1, 1, 2], [1, 2, 3]]],
  ['total', 365, [203, 157], [12, 150, 162], null]
];

for (const path of ['/es/', '/']) {
  const es = path === '/es/';
  const missing = es ? /sin datos/i : /no data/i;
  const unit = es ? 'vistas y asistencias' : 'views and attendances';
  const more = es ? 'Más estadísticas' : 'More statistics';
  test(path + ' one period controls consumption and publication detail, never career figures', async ({ page }) => {
    const { root, requests } = await open(page, path, publicStats());
    const period = root.locator('select');
    expect(await period.count()).toBe(1);
    await expect(period).toHaveAccessibleName(es ? 'Período' : 'Period');
    await expect(period).toHaveValue('total');
    await expect(period.locator('option:checked')).toHaveText(es ? 'Total histórico' : 'All time');
    expect(await period.locator('option').evaluateAll((xs) => xs.map((x) => x.value))).toEqual(
      ['total', '7d', '30d', '90d', '12m', 'ytd']);
    const matrix = table(root, 'reach');
    const detail = root.locator('details');
    const sources = table(detail, 'sources');
    const activity = table(detail, 'activity');
    const summary = detail.locator('summary');
    await expect(detail).toHaveCount(1);
    await expect(summary).toHaveText(more);
    await expect(detail).toHaveJSProperty('open', false);
    await expect(hero(root)).toHaveText('365');
    await expect(root.getByText(unit, { exact: true })).toBeVisible();
    await expect(matrix.getByRole('columnheader')).toHaveText(es
      ? ['Formato', 'Español', 'Inglés', 'Total'] : ['Format', 'Spanish', 'English', 'Total']);
    await expect(matrix.getByRole('rowheader')).toHaveText(es
      ? ['Vistas de artículos', 'Vistas de videos', 'Asistencias'] : ['Article views', 'Video views', 'Attendances']);
    await checkRows(matrix, [[12, 150, 162], [11, 7, 23], [180, null, 180]], missing);
    await expect(bar(root)).toBeVisible();
    await expect(share(root, 'unassigned')).toContainText('5');
    await expect(root.getByText(es ? /Sin idioma/ : /Unassigned/).first()).toBeVisible();
    await expect(root.getByRole('heading', { name: es ? 'Trayectoria' : 'Overall figures' })).toBeVisible();
    await expect(root.getByRole('link', { name: es ? 'Privacidad' : 'Privacy' })).toHaveAttribute(
      'href', path + 'content-statistics/privacy/');
    const catalog = root.getByRole('link', { name: es ? /Ver artículos/ : /Browse articles/ });
    await expect(catalog).toHaveAttribute('href', path + 'articles/');
    await summary.focus();
    await page.keyboard.press('Enter');
    await expect(detail).toHaveJSProperty('open', true);
    await expect(root).not.toContainText(/alcance registrado|recorded reach|cobertura parcial|partial coverage|unique people|personas únicas|SpainClouds|clics|clicks|emails sent|emails enviados|aperturas|email opens|directory traffic|tráfico del directorio/i);
    const url = page.url();
    await period.focus();
    for (const [key, total, languages, articles, editorial] of periods) {
      await period.selectOption(key);
      await expect(period).toBeFocused();
      await expect(detail).toHaveJSProperty('open', true);
      await expect(hero(root)).toHaveText(String(total));
      const status = root.getByRole('status');
      await expect(status).toContainText(String(total));
      await expect(status).toContainText(unit);
      for (const [i, lang] of ['es', 'en'].entries()) {
        const value = share(root, lang);
        if (languages[i] === null) await expect(value).toContainText(missing);
        else await expect(value).toContainText(String(languages[i]));
      }
      const lifetime = key === 'total';
      const absent = [null, null, null];
      await checkRows(matrix, [articles, lifetime ? [11, 7, 23] : absent,
        lifetime || key === '7d' ? [180, null, 180] : absent], missing);
      for (const [kind, count] of Object.entries({ articles: 4, talks: 3, videos: 5, books: 2,
        newsletter: es ? '42.562' : '42,562' })) {
        await expect(metric(root, kind)).toHaveText(String(count));
      }
      await checkRows(table(detail, 'catalog'), [[2, 2, 4], [1, 2, 3], [3, 1, 5], [0, 2, 2]], missing);
      await checkRows(table(detail, 'videos'), [[11, 7, 18], [null, 0, 5], [56, 0, 56]], missing);
      await expect(root.getByText(es ? /Eventos completos/i : /Full events/i)).toHaveCount(1);
      await expect(detail).toContainText(es ? 'Acumuladas al' : 'Lifetime through');
      await expect(detail).toContainText(es ? 'Catálogo completo' : 'Full catalog');
      if (lifetime) {
        await expect(activity).toBeHidden();
        await checkRows(sources, [[null, 110, 110], [12, 15, 27], [null, 25, 25]], missing);
        await expect(sources.getByRole('rowheader')).toHaveText([/Simple AWS/, /Builder Center/, /Cloudy Things/]);
        const builder = sources.getByRole('rowheader').nth(1);
        await expect(builder).toContainText(/16/);
        await expect(builder).toContainText(/25/);
      } else {
        await expect(share(root, 'unassigned')).toBeHidden();
        await checkRows(activity, editorial, missing);
        const rows = [[null, articles[1], articles[1]]];
        if (articles[0] !== null) rows.push([99, null, 99]);
        await checkRows(sources, rows, missing);
        await expect(sources.getByRole('rowheader')).toHaveText(rows.length === 2
          ? [/Simple AWS/, /Dónde Aprendo AWS/] : [/Simple AWS/]);
        if (key === '7d') {
          await expect(activity.getByRole('rowheader').first()).toContainText(es ? /2 (?:de )?dic.*8 (?:de )?dic/i : /Dec 2.*Dec 8/i);
          await expect(activity.getByRole('rowheader').last()).toContainText(es ? /1 (?:de )?dic.*7 (?:de )?dic/i : /Dec 1.*Dec 7/i);
          await expect(detail).toContainText(es ? /29 (?:de )?nov.*5 (?:de )?dic/i : /Nov 29.*Dec 5/i);
        }
      }
      expect(page.url()).toBe(url);
      expect(requests).toHaveLength(1);
    }
    await page.goto(await catalog.getAttribute('href'));
    const language = page.locator('[data-catalog-language]');
    await expect(language).toHaveValue('all');
    await language.selectOption('es');
    await expect(page.locator('[data-catalog-list] > li')).toHaveCount(2);
    expect(requests).toHaveLength(2);
  });

  test(path + ' zero, missing total, then restoration without stale detail', async ({ page }) => {
    const { root, requests } = await open(page, path, publicStats('empty'));
    const period = root.locator('select');
    expect(await period.count()).toBe(1);
    await root.locator('summary').click();
    await period.selectOption('7d');
    await expect(hero(root)).toHaveText('0');
    await expect(bar(root)).toBeHidden();
    await checkRows(table(root, 'sources'), [[null, 0, 0]], missing);
    await period.selectOption('30d');
    await expect(root.getByRole('status')).toContainText(unavailable);
    await expect(hero(root)).not.toHaveText(/\d/);
    await expect(bar(root)).toBeHidden();
    await expect(table(root, 'sources').locator('tbody tr:visible')).toHaveCount(0);
    await checkRows(table(root, 'reach'), Array(3).fill([null, null, null]), missing);
    await checkRows(table(root, 'activity'), [[1, 1, 2], [1, 1, 2]], missing);
    await period.selectOption('total');
    await expect(hero(root)).toHaveText('365');
    await expect(bar(root)).toBeVisible();
    expect(requests).toHaveLength(1);
  });

  test(path + ' separates book sales, course enrollments and resource views only in lifetime statistics', async ({ page }) => {
    const es = path === '/es/';
    const { root, requests } = await open(page, path, publicStats('orders'));
    const labels = es ? ['Copias vendidas', 'Inscripciones al curso', 'Vistas de recursos']
      : ['Book copies sold', 'Course enrollments', 'Resource views'];
    const total = es ? '6.942' : '6,942';
    const books = es ? '1.894' : '1,894';
    const resources = es ? '4.471' : '4,471';
    await expect(hero(root)).toHaveText(total);
    await expect(root).not.toContainText(/pedidos|orders/i);
    await checkRows(table(root, 'reach'), [[12, 150, 162], [11, 7, 23], [180, null, 180],
      [null, books, books], [null, 212, 212], [null, resources, resources]], es ? /sin datos/i : /no data/i);
    for (const name of labels) await expect(table(root, 'reach').getByRole('rowheader', { name })).toBeVisible();
    await root.locator('summary').click();
    const detail = table(root, 'orders');
    await expect(detail.locator('tbody tr')).toHaveCount(5);
    for (const [name, label] of [['Simple AWS Reading Lists', es ? 'Vistas' : 'Views'],
      ['Cloud Architecture Jargon Simplified', es ? 'Vistas' : 'Views'], ['AWS Made Simple and Fun', labels[0]],
      ['Node.js on AWS', labels[0]], ['Deploying on AWS', es ? 'Inscripciones' : 'Enrollments']]) {
      await expect(detail.getByRole('row').filter({ hasText: name })).toContainText(label);
    }
    await expect(detail).toContainText(es ? /8 (de )?dic/ : 'Dec 8');
    await root.locator('select').selectOption('7d');
    await expect(hero(root)).toHaveText('379');
    await expect(table(root, 'reach').getByRole('rowheader')).toHaveCount(3);
    await expect(detail).toBeHidden();
    await root.locator('select').selectOption('total');
    await expect(hero(root)).toHaveText(total);
    await expect(detail.locator('tbody tr')).toHaveCount(5);
    expect(requests).toHaveLength(1);
  });
}

test('a damaged inventory does not erase consumption or other career figures', async ({ page }) => {
  const data = publicStats();
  data.groups.articles.counts.all = 99;
  const { root } = await open(page, '/', data);
  await expect(hero(root)).toHaveText('365');
  await expect(metric(root, 'talks')).toHaveText('3');
  await expect(metric(root, 'articles')).not.toHaveText(/\d/);
  expect(await root.locator('select').count()).toBe(1);
  await root.locator('summary').click();
  await expect(table(root, 'sources')).toContainText('110');
});

test('bad reach is isolated from the catalog and editorial period selection', async ({ page }) => {
  const data = publicStats();
  data.groups.contentReach.results[0].value = 999;
  const { root } = await open(page, '/es/', data);
  await expect(metric(root, 'articles')).toHaveText('4');
  expect(await root.locator('select').count()).toBe(1);
  await expect(root.getByRole('status')).toContainText(unavailable);
  await expect(bar(root)).toBeHidden();
  await root.locator('summary').click();
  await root.locator('select').selectOption('7d');
  await checkRows(table(root, 'activity'), [[1, 0, 1], [1, 0, 1]], /sin datos/i);
});

test('a historical articles-only response is labeled as such', async ({ page }) => {
  const { root } = await open(page, '/', publicStats('legacy'));
  expect(await root.locator('select').count()).toBe(1);
  await expect(hero(root)).toHaveText('150');
  expect(await root.innerText()).not.toMatch(/views and attendances/i);
  await expect(root.getByText(/article views/i).first()).toBeVisible();
  await root.locator('select').selectOption('7d');
  await expect(hero(root)).toHaveText('199');
  await expect(root.getByRole('status')).toContainText(/article views/i);
});

test('one notice, usable links and recovery on reload after a failed request', async ({ page }) => {
  let calls = 0;
  await page.route(endpoint, (route) => ++calls === 1 ? route.abort() : route.fulfill({ json: publicStats() }));
  await page.goto('/es/#content-stats');
  const root = page.locator('#content-stats');
  await expect(root.getByText(unavailable).first()).toBeVisible();
  expect(await root.getByText(unavailable).count()).toBe(1);
  const values = root.locator('[data-reach-value]:visible, [data-reach-share]:visible, [data-stats-overview-value]:visible, td:visible');
  expect((await values.allInnerTexts()).join(' ')).not.toMatch(/\d/);
  await expect(root.locator('a[href="/es/articles/"]')).toBeVisible();
  await expect(root.locator('a[href="/es/content-statistics/privacy/"]')).toBeVisible();
  await page.reload();
  await expect(hero(root)).toHaveText('365');
  expect(calls).toBe(2);
});

test('the static shell keeps its JavaScript notice and navigation', async ({ browser, baseURL }) => {
  const page = await browser.newPage({ javaScriptEnabled: false, baseURL });
  try {
    for (const path of ['/es/', '/']) {
      await page.goto(path);
      const root = page.locator('#content-stats');
      await expect(root.getByText(/JavaScript/i).first()).toBeVisible();
      await expect(root.locator('h2')).toBeVisible();
      expect(await root.innerText()).not.toMatch(/Loading|Cargando|Trayectoria|Overall figures/i);
      await expect(root.locator('select:visible, table:visible, details:visible, dl:visible')).toHaveCount(0);
      expect(await root.locator('a[href="' + path + 'articles/"]').isVisible()).toBe(true);
      await expect(root.locator('a[href="' + path + 'content-statistics/privacy/"]')).toBeVisible();
    }
  } finally {
    await page.close();
  }
});

for (const path of ['/es/', '/']) {
  test(path + ' mixed attendance stays distinct from unassigned video plays in the selected detail', async ({ page }) => {
    const data = publicStats();
    for (const row of data.groups.contentReach.results) {
      if (row.language !== 'all' || !['attendance', 'all'].includes(row.format)
        || !['total', '7d'].includes(row.period)) continue;
      const receipt = row.contributions.find(c => c.format === 'attendance' && c.value !== null);
      row.contributions.push({ ...receipt, language: 'unassigned', value: 20 });
      row.value += 20;
    }
    const { root } = await open(page, path, data);
    await root.locator('summary').click();
    const note = root.locator('[data-stats-attendance-note]');
    for (const [period, total, extra] of [['total', 385, 25], ['7d', 399, 20], ['30d', 201, null], ['total', 385, 25]]) {
      await root.locator('select').selectOption(period);
      await expect(hero(root)).toHaveText(String(total));
      if (extra === null) {
        await expect(note).toBeHidden();
        await expect(share(root, 'unassigned')).toBeHidden();
      } else {
        await expect(share(root, 'unassigned')).toHaveText(String(extra));
        await expect(table(root, 'reach').locator('tbody tr').last().locator('td')).toHaveText(['180', /No data|Sin datos/i, '200']);
        await expect(root.locator('details [data-stats-attendance-note]')).toBeVisible();
        await expect(note).toHaveText(path === '/' ? '20 attendances without a language breakdown' : '20 asistencias sin desglose por idioma');
      }
    }
  });
}

test('talk periods advance in Córdoba without republishing the inventory', async ({ page }) => {
  const data = publicStats();
  const { root } = await open(page, '/es/', data, '2027-01-01T02:59:00Z');
  const period = root.locator('select');
  const row = table(root, 'activity').locator('tbody tr').last();
  await root.locator('summary').click();
  await period.selectOption('ytd');
  await expect(row.locator('td')).toHaveText(['1', '2', '3']);
  await page.clock.setFixedTime(new Date('2027-01-01T03:00:00Z'));
  await period.selectOption('7d');
  await expect(row.locator('td')).toHaveText(['0', '0', '0']);
  await period.selectOption('ytd');
  await expect(row.locator('td')).toHaveText(['0', '0', '0']);
  await expect(row.locator('th')).toContainText(/1 de ene.*2027.*1 de ene.*2027/);
  await page.clock.setFixedTime(new Date('2027-01-04T12:00:00Z'));
  await period.selectOption('30d');
  await expect(row.locator('td')).toHaveText(['0', '0', '0']);
  await expect(metric(root, 'talks')).toHaveText('3');
});

for (const id of ['talks', 'videos', 'tools', 'certifications', 'about']) {
  test('late statistics preserve #' + id, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 720 });
    let release;
    const wait = new Promise(resolve => { release = resolve; });
    await page.route(endpoint, async route => {
      await wait;
      await route.fulfill({ json: publicStats() });
    });
    await page.goto('/es/#' + id);
    await page.evaluate(() => document.fonts.ready);
    const offset = () => page.locator('#' + id).evaluate(el =>
      Math.abs(el.getBoundingClientRect().top - parseFloat(getComputedStyle(el).scrollMarginTop)));
    await expect.poll(offset).toBeLessThan(1);
    release();
    await expect(page.locator('#content-stats select')).toBeEnabled();
    await expect.poll(offset, { timeout: 2000 }).toBeLessThan(1);
  });
}
