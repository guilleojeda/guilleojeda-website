import { expect, test } from '@playwright/test';

const caylent = 'https://caylent.com/taskonomics';
const publicOrigin = process.env.SITE_URL || 'https://guilleojeda.com';
const toolLink = (page, path) => page.locator(`#tools a[href="${path}"]`);

async function open(page, path) {
  const response = await page.goto(path);
  expect(response?.status(), path).toBe(200);
}

for (const locale of ['en', 'es']) {
  const es = locale === 'es';
  const home = es ? '/es/' : '/';
  const path = home + 'taskonomics/';
  const other = es ? '/taskonomics/' : '/es/taskonomics/';
  const title = es ? 'Herramientas' : 'Tools';
  const monthly = es ? 'Mensual' : 'Monthly';
  const perTask = es ? 'Por tarea' : 'Per task';
  const acceptance = es ? /^Aceptación/i : /^Acceptance/i;
  const cvo = es ? 'Costo por tarea aceptada' : 'Cost per accepted task';
  const example = es ? /84,21/ : /84\.21/;
  const resetWarning = es ? /perder|reinici|descartar/i : /lose|reset|discard|lost/i;
  const restart = es ? /recargar|recargá|volver a cargar|reintentar/i : /reload|refresh|try again/i;
  const credit = es ? /(?:creó|creada).*para Caylent.*caylent\.com\/taskonomics.*Caylent.*autoriz.*(?:expresamente|explícitamente).*recreación/is
                    : /created.*for Caylent.*caylent\.com\/taskonomics.*Caylent.*explicitly authori[sz]ed.*recreation/is;

  test(`${locale} monthly controls stay separate after editing at intermediate widths`, async ({ page }) => {
    await open(page, path + '?mode=monthly');
    await page.locator('#tasks-per-month').fill('200');
    await expect(page.getByLabel(cvo, { exact: true })).toHaveText(/88[.,]95/);
    const controls = page.locator([
      '.example-actions button', '.mode-switch label', '#currency', '.workload-grid input',
      '.workload-grid .field-label-text', '.acceptance-help-button', '.result-actions summary',
      '.result-export-actions button',
    ].join(', '));
    for (const width of [320, 425, 540, 681, 768, 1024, 1081, 1320]) {
      await page.setViewportSize({ width, height: 900 });
      const collisions = await controls.evaluateAll(elements => {
        const visible = elements.filter(element => element.getClientRects().length);
        const pairs = [];
        for (const [i, a] of visible.entries()) {
          const x = a.getBoundingClientRect();
          for (const b of visible.slice(i + 1)) {
            const y = b.getBoundingClientRect();
            if (x.left < y.right && x.right > y.left && x.top < y.bottom && x.bottom > y.top) {
              pairs.push([a.id || a.innerText, b.id || b.innerText]);
            }
          }
        }
        return pairs;
      });
      expect(collisions, `overlap at ${width}px`).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${width}px`).toBe(true);
    }
  });

  test.describe(`${locale} static navigation`, () => {
    test.use({ javaScriptEnabled: false });

    test('both menus lead to the local tool after Videos, including from secondary pages', async ({ page }) => {
      for (const pagePath of [home, home + 'articles/', home + 'content-statistics/privacy/', path]) {
        await open(page, pagePath);
        const links = page.locator(`header nav a[href="${home}#tools"]`);
        expect(await links.allTextContents(), pagePath).toEqual([title, title]);
        if (pagePath !== path) await expect(page.locator(`a[href="${caylent}"]`)).toHaveCount(0);
        if (pagePath === home) {
          await expect(page.locator('#videos ~ #tools').getByRole('heading', { name: title })).toBeVisible();
          await expect(toolLink(page, path)).toBeVisible();
        }
      }
    });

    test('the tool page has a localized static shell, credit and a working alternate', async ({ page }) => {
      await open(page, path);
      await expect(page.locator('html')).toHaveAttribute('lang', locale);
      await expect(page).toHaveTitle(/Taskonomics/);
      await expect(page.locator('main')).toHaveCount(1);
      await expect(page.locator('h1')).toHaveText('Taskonomics');
      await expect(page.locator('main iframe')).toHaveCount(0);
      await expect(page.locator('link[rel=canonical]')).toHaveAttribute('href', new URL(path, publicOrigin).href);
      for (const [lang, target] of [['en','/taskonomics/'],['es','/es/taskonomics/'],['x-default','/taskonomics/']]) {
        await expect(page.locator(`link[hreflang="${lang}"]`)).toHaveAttribute('href', new URL(target, publicOrigin).href);
      }
      await expect(page.locator('main')).toContainText(/JavaScript/i);
      await expect(page.locator('main')).toContainText(credit);
      await expect(page.locator(`main a[href="${caylent}"]`)).toBeVisible();
      await expect(page.locator('body > footer')).not.toContainText(/taskonomics/i);
      await expect(page.getByText(example)).toHaveCount(0);
      const skip = page.locator('.skip-link');
      const destination = await skip.getAttribute('href');
      expect(destination).toMatch(/^#.+/);
      await expect(page.locator(destination)).toBeVisible();
      await page.locator('header .lang-toggle').click();
      expect(new URL(page.url()).pathname).toBe(other);
      await expect(page.locator('html')).toHaveAttribute('lang', es ? 'en' : 'es');
    });
  });

  for (const width of [1280, 320]) {
    test(`${locale} visitor enters from the menu at ${width}px and returns to Tools`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await open(page, home);
      const useMenu = async () => {
        if (width === 320) await page.locator('header .mobile-nav summary').press('Enter');
        const link = page.getByRole('navigation').getByRole('link', { name: title, exact: true });
        await link.press('Enter');
        await expect(page).toHaveURL(new URL(home + '#tools', page.url()).href);
        await expect(toolLink(page, path)).toBeInViewport();
      };
      expect(await toolLink(page, path).count()).toBeGreaterThan(0);
      await useMenu();
      await toolLink(page, path).press('Enter');
      await expect(page.getByLabel(cvo, { exact: true })).toHaveText(example);
      await expect(page.locator('main')).toContainText(credit);
      await expect(page.locator('html')).toHaveAttribute('lang', locale);
      expect(new URL(page.url()).pathname).toBe(path);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await useMenu();
    });
  }

  test(`${locale} startup failure leaves localized help and a real route for recovery`, async ({ page }) => {
    const blockScript = route => route.request().resourceType() === 'script' ? route.abort() : route.continue();
    await page.route('**/*', blockScript);
    await open(page, path);
    await expect(page.locator('main')).toContainText(restart);
    await expect(page.getByText(example)).toHaveCount(0);
    await expect(page.locator(`main a[href="${caylent}"]`)).toBeVisible();
    await page.unroute('**/*', blockScript);
    await page.reload();
    await expect(page.getByLabel(cvo, { exact: true })).toHaveText(example);
  });

  test(`${locale} mode is initial only, language change discards edits only after confirmation`, async ({ page }) => {
    await open(page, path + '?mode=monthly');
    await expect(page.getByRole('radio', { name: monthly, exact: true })).toBeChecked();
    await page.getByRole('radio', { name: perTask, exact: true }).check();
    await page.getByRole('spinbutton', { name: acceptance }).fill('80');
    const value = page.getByLabel(cvo, { exact: true });
    await expect(value).toHaveText(/100[.,]00/);
    expect(new URL(page.url()).search).toBe('?mode=monthly');
    const toggle = page.locator('header .lang-toggle');
    const messages = [];
    page.once('dialog', async dialog => { messages.push(dialog.message()); await dialog.dismiss(); });
    await toggle.click();
    expect(messages).toEqual([expect.stringMatching(resetWarning)]);
    await expect(value).toHaveText(/100[.,]00/);
    await expect(toggle).toHaveAttribute('href', other);
    await expect(page.getByRole('spinbutton', { name: acceptance })).toHaveValue('80');
    await page.getByRole('radio', { name: monthly, exact: true }).check();
    await expect(value).toHaveText(/100[.,]00/);
    const opened = page.context().waitForEvent('page');
    await toggle.click({ modifiers: ['ControlOrMeta'] });
    const popup = await opened;
    await popup.waitForLoadState();
    await expect(popup).toHaveURL(new URL(other + '?mode=monthly', page.url()).href);
    await popup.close();
    await expect(value).toHaveText(/100[.,]00/);
    page.once('dialog', async dialog => { messages.push(dialog.message()); await dialog.accept(); });
    await toggle.click();
    expect(messages).toHaveLength(2);
    await expect(page).toHaveURL(new URL(other + '?mode=monthly', page.url()).href);
    await expect(page.getByRole('radio', { name: es ? 'Monthly' : 'Mensual', exact: true })).toBeChecked();
    await expect(page.getByLabel(es ? 'Cost per accepted task' : 'Costo por tarea aceptada', { exact: true })).toHaveText(es ? /84\.21/ : /84,21/);
    await expect(page.getByRole('spinbutton', { name: es ? /^Accepted tasks/i : /^Tareas aceptadas/i })).toHaveValue('95');
  });

  for (const state of ['blank', 'comparison']) {
    test(`${locale} language switch protects ${state} and reload restores the example`, async ({ page }) => {
      await open(page, path + '?mode=unknown');
      await expect(page.getByRole('radio', { name: perTask, exact: true })).toBeChecked();
      const value = page.getByLabel(cvo, { exact: true });
      if (state === 'blank') {
        await page.getByRole('button', { name: es ? /Empezar en blanco/i : /Start blank/i }).click();
      } else {
        await page.locator('summary').filter({ hasText: es ? /Simular cambios/i : /What if/i }).click();
        await page.getByRole('button', { name: es ? /modelo.*50/i : /Model cost.*50/i }).click();
      }
      const pending = [];
      page.once('dialog', async dialog => { pending.push(dialog.message()); await dialog.dismiss(); });
      await page.locator('header .lang-toggle').click();
      expect(pending).toEqual([expect.stringMatching(resetWarning)]);
      if (state === 'blank') await expect(page.getByRole('spinbutton', { name: acceptance })).toHaveValue('');
      else await expect(page.locator('main')).toContainText(/83[.,]16/);
      await page.reload();
      await expect(value).toHaveText(example);
      await expect(page.getByRole('spinbutton', { name: acceptance })).toHaveValue('95');
    });
  }
}

// Run the real production-origin consent logic against only the locally built files.
// No requests reach production or GA. Browser actions remain real.
for (const locale of ['en', 'es']) {
  test(`${locale} edits and exports remain private with and without measurement`, async ({ page, context, baseURL }) => {
    const es = locale === 'es';
    const path = es ? '/es/taskonomics/' : '/taskonomics/';
    const origin = 'https://guilleojeda.com';
    const calls = [];
    const tags = [];
    await context.route('**/*', async route => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.hostname === 'www.googletagmanager.com' && url.pathname === '/gtag/js') {
        tags.push(req.url());
        return route.fulfill({ contentType: 'text/javascript', body: '' });
      }
      const asset = url.pathname === '/favicon.svg' || url.pathname.startsWith('/_astro/');
      if (url.origin === origin && req.method() === 'GET' && !url.search && (url.pathname === path || asset)) {
        const response = await context.request.get(new URL(url.pathname, baseURL).href, { maxRedirects: 0 });
        return route.fulfill({ response });
      }
      calls.push([req.method(), req.url(), req.postData()]);
      return route.abort();
    });
    const data = () => page.evaluate(() => ({
      events: (window.dataLayer || []).map(args => Array.from(args)).filter(a => a[0] === 'event'),
      local: Object.entries(localStorage),
      session: Object.entries(sessionStorage),
      cookies: document.cookie,
      url: location.href,
    }));
    await open(page, origin + path);
    const rate = page.getByRole('spinbutton', { name: es ? /^Aceptación/i : /^Acceptance/i });
    await rate.fill('80');
    const cvo = page.getByLabel(es ? 'Costo por tarea aceptada' : 'Cost per accepted task', { exact: true });
    await expect(cvo).toHaveText(/100[.,]00/);
    expect(tags).toHaveLength(0);
    expect(await data()).toEqual({ events: [], local: [], session: [], cookies: '', url: origin + path });
    await page.locator('[data-measurement-accept]').click();
    await expect.poll(() => tags.length).toBe(1);
    const before = await data();
    expect(before.local).toEqual([['guilleojeda.measurement-consent', 'granted']]);
    expect(before.events).toEqual([['event', 'page_view', expect.objectContaining({
      page_path: path, content_language: locale, page_location: origin + path,
    })]]);
    await rate.fill('64');
    await expect(cvo).toHaveText(/125[.,]00/);
    await page.getByRole('button', { name: es ? /Copiar resumen/i : /Copy estimate/i }).click();
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: es ? /Descargar.*PNG/i : /Download scorecard|Download PNG/i }).click();
    expect(await (await download).failure()).toBeNull();
    await page.getByRole('radio', { name: es ? 'Mensual' : 'Monthly', exact: true }).check();
    await expect(cvo).toHaveText(/125[.,]00/);
    expect(await data()).toEqual(before);
    expect(tags).toHaveLength(1);
    expect(calls).toEqual([]);
  });
}
