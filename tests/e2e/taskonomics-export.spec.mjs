import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';

const locales = [
  {
    name: 'English',
    path: '/taskonomics/?mode=monthly',
    language: 'en',
  },
  {
    name: 'Spanish',
    path: '/es/taskonomics/?mode=monthly',
    language: 'es',
  },
];

const amountPattern = value => new RegExp(value);

for (const locale of locales) {
  test(`${locale.name}: example, Gateway and simulation export their real content`, async ({ page, context }, info) => {
    await installExportTextCapture(page);
    const results = await openTaskonomics(page, locale);
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], {
      origin: new URL(page.url()).origin,
    });

    await expectOutput(results, /^Monthly cost$|^Costo mensual$/i, '8[.,]000');
    await expectOutput(results, /^Cost per accepted task$|^Costo por tarea aceptada$/i, '84[.,]21');

    const gateway = await addMonthlyGateway(page);
    const operations = gateway.getByRole('spinbutton', {
      name: /(?:gateway.*(?:operations|operaciones).*(?:month|mes)|(?:operations|operaciones).*gateway.*(?:month|mes))/i,
    });
    await operations.fill('1000000');
    await expectOutput(results, /^Monthly cost$|^Costo mensual$/i, '8[.,]005');
    await expectOutput(results, /^Cost per accepted task$|^Costo por tarea aceptada$/i, '84[.,]26');

    const whatIf = results.locator('summary').filter({ hasText: /what\s*if|qu[ée]\s*pas|simul/i }).first();
    await expect(whatIf).toBeVisible();
    await whatIf.click();
    const reduceModel = results.getByRole('button', {
      name: /(?:model|modelo).*(?:50)|(?:50).*(?:model|modelo)/i,
    }).first();
    await expect(reduceModel).toBeVisible();
    await reduceModel.click();
    await expectOutput(results, /(?:Hypothetical|Hipot[ée]t|Simulad).*(?:Monthly cost|Costo mensual)|(?:Monthly cost|Costo mensual).*(?:Hypothetical|Hipot[ée]t|Simulad)/i, '7[.,]905');
    await expectOutput(results, /(?:Hypothetical|Hipot[ée]t|Simulad).*(?:accepted task|tarea aceptada)|(?:accepted task|tarea aceptada).*(?:Hypothetical|Hipot[ée]t|Simulad)/i, '83[.,]21');
    await expectOutput(results, /^Monthly cost$|^Costo mensual$/i, '8[.,]005');

    const clipboard = () => page.evaluate(() => navigator.clipboard.readText());
    await page.evaluate(() => {
      window.__taskonomicsExportText = [];
      return navigator.clipboard.writeText('stale clipboard value');
    });
    await results.getByRole('button', { name: /copy|copiar/i }).first().click();
    await expect.poll(clipboard).toMatch(/Taskonomics/i);
    const copied = await clipboard();

    await page.evaluate(() => { window.__taskonomicsExportText = []; });
    const downloaded = await downloadPng(page, results, info, `${locale.language}-gateway-simulation.png`);
    for (const text of [copied, downloaded.text]) {
      expect(text).toContain('AgentCore Gateway');
      expect(text).toMatch(locale.language === 'es' ? /operaciones ordinarias/i : /ordinary gateway operations/i);
      expect(text).toMatch(locale.language === 'es' ? /0,005.*1[.]?000 operaciones/i : /0\.005.*1,000 operations/i);
      expect(text).toMatch(/2026-11-16|November 16, 2026|16 de noviembre de 2026/i);
      expect(text).toContain('us-east-1');
      expect(text).toContain('https://aws.amazon.com/bedrock/agentcore/pricing/');
      expect(text).toContain('USD');
      expect(text).toMatch(locale.language === 'es' ? /costo mensual/i : /monthly cost/i);
      expect(text).toMatch(locale.language === 'es' ? /hipotétic|simulad/i : /hypothetical/i);
      for (const amount of (locale.language === 'es'
        ? ['8.005,00', '84,26', '7.905,00', '83,21']
        : ['8,005.00', '84.26', '7,905.00', '83.21'])) expect(text).toContain(amount);
    }
    expect(downloaded.text).toContain('Taskonomics');
    expect(downloaded.text).toMatch(/Caylent/i);
  });

  test(`${locale.name}: invalid comparisons do not leak into an otherwise exportable estimate`, async ({ page, context }, info) => {
    await installExportTextCapture(page);
    const results = await openTaskonomics(page, locale);
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(page.url()).origin });
    const es = locale.language === 'es';
    await results.locator('summary').filter({ hasText: es ? /simular cambios/i : /what if/i }).click();
    await results.getByRole('button', { name: es ? /modelo.*50/i : /model cost.*50/i }).click();
    await results.getByRole('button', { name: es ? /personalizad/i : /custom comparison/i }).click();
    await results.getByRole('spinbutton', { name: es ? /(?:cambio|variación).*modelo/i : /model cost change/i }).fill('101');
    const invalid = es ? /hipotétic|simulad[ao]|83,16/i : /hypothetical|83\.16/i;
    await page.evaluate(() => navigator.clipboard.writeText(''));
    await results.getByRole('button', { name: es ? /copiar/i : /copy/i }).click();
    const read = () => page.evaluate(() => navigator.clipboard.readText());
    await expect.poll(read).toContain(es ? '84,21' : '84.21');
    expect(await read()).not.toMatch(invalid);
    const { text } = await downloadPng(page, results, info, `${locale.language}-actual-only.png`);
    expect(text).toContain(es ? '84,21' : '84.21');
    expect(text).not.toMatch(invalid);
  });

  test(`${locale.name}: PNG gives localized credit and links back to the original publication`, async ({ page }, info) => {
    await installExportTextCapture(page);
    const results = await openTaskonomics(page, locale);
    const { text } = await downloadPng(page, results, info, `${locale.language}-attribution.png`);
    expect(text).not.toMatch(/Taskonomics by Caylent/i);
    expect(text).toMatch(/caylent\.com\/taskonomics/i);
    expect(text).toMatch(locale.language === 'es'
      ? /(?:cread[ao]|publicad[ao]|se creó|versión original).*Caylent/i
      : /(?:created|published|original).*Caylent/i);
  });

  test(`${locale.name}: a pending PNG keeps its captured snapshot after editing`, async ({ page, context }, info) => {
    await installExportTextCapture(page);
    await installDelayedPng(page);
    const results = await openTaskonomics(page, locale);
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], {
      origin: new URL(page.url()).origin,
    });
    const gateway = await addMonthlyGateway(page);
    const operations = gateway.getByRole('spinbutton', {
      name: /(?:gateway.*(?:operations|operaciones).*(?:month|mes)|(?:operations|operaciones).*gateway.*(?:month|mes))/i,
    });
    await operations.fill('1000000');
    await expectOutput(results, /^Monthly cost$|^Costo mensual$/i, '8[.,]005');

    await page.evaluate(() => { window.__taskonomicsExportText = []; });
    const downloadButton = downloadAction(results);
    await page.evaluate(() => { window.__taskonomicsDelayNextFont = true; });
    const downloadPromise = page.waitForEvent('download');
    await downloadButton.click();
    await expect(downloadButton).toBeDisabled();
    await expect.poll(() => page.evaluate(() => document.documentElement.dataset.taskonomicsExportPending)).toBe('yes');

    await operations.fill('2000000');
    await expectOutput(results, /^Monthly cost$|^Costo mensual$/i, '8[.,]010');
    await results.getByRole('button', { name: /copy|copiar/i }).first().click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toMatch(/8[.,]010/);

    await page.evaluate(() => window.dispatchEvent(new Event('taskonomics-release-export')));
    const download = await downloadPromise;
    const file = await saveAndValidatePng(page, download, info, `${locale.language}-snapshot-before-edit.png`);
    expect(file.text).toContain('AgentCore Gateway');
    expect(file.text).toMatch(/(?:ordinary gateway operations|operaciones ordinarias)/i);
    expect(file.text).toMatch(/0[.,]005/);
    expect(file.text).toMatch(amountPattern('8[.,]005'));
    expect(file.text).not.toMatch(amountPattern('8[.,]010'));
    await expect(downloadButton).toBeEnabled();
    await expect(results.getByRole('status').filter({ hasText: /download|descarg/i })).toHaveCount(0);
  });

  test(`${locale.name}: PNG failure is visible and retry downloads a real file`, async ({ page, context }, info) => {
    await installExportTextCapture(page);
    await installFirstCanvasFailure(page);
    const results = await openTaskonomics(page, locale);
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], {
      origin: new URL(page.url()).origin,
    });
    const downloadButton = downloadAction(results);
    let downloads = 0;
    page.on('download', () => { downloads += 1; });

    await downloadButton.click();
    await expect(results.getByRole('alert')).toBeVisible();
    expect(downloads).toBe(0);
    await expect(downloadButton).toBeEnabled();

    await page.evaluate(() => { window.__taskonomicsExportText = []; });
    const retry = await downloadPng(page, results, info, `${locale.language}-retry.png`);
    expect(downloads).toBe(1);
    expect(retry.text).toContain('Taskonomics');
    await expect(results.getByRole('alert')).toHaveCount(0);
  });

  test(`${locale.name}: denied clipboard offers manual copy and recovers after editing`, async ({ page, context }) => {
    await installDeniedClipboard(page);
    const results = await openTaskonomics(page, locale);
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], {
      origin: new URL(page.url()).origin,
    });

    const copyButton = results.getByRole('button', { name: /copy|copiar/i }).first();
    await copyButton.click();
    await expect(results.getByRole('status').filter({ hasText: /copy failed|clipboard unavailable|copia fallida|no se pudo copiar|portapapeles/i }).first()).toBeVisible();
    const fallback = results.getByRole('textbox').first();
    await expect(fallback).toBeVisible();
    await expect(fallback).toHaveAttribute('readonly', '');
    await expect(fallback).toBeFocused();
    const snapshot = await fallback.inputValue();
    expect(await fallback.evaluate(element => [element.selectionStart, element.selectionEnd])).toEqual([0, snapshot.length]);
    await fallback.press('ControlOrMeta+C');
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(snapshot);

    const accepted = page.getByRole('spinbutton', {
      name: /(?:accepted.*(?:month|mes)|aceptad.*mes)/i,
    }).first();
    await accepted.fill('90');
    await expect(fallback).toHaveCount(0);
    await copyButton.click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toMatch(/88[.,]89/);
    await expect(results.getByRole('status').filter({ hasText: /estimate copied|estimaci[oó]n copiada|resumen copiado/i }).first()).toBeVisible();
  });

  for (const action of ['clipboard', 'PNG']) {
    test(`${locale.name}: late ${action} rejection leaves the new estimate and focus intact`, async ({ page, context }, info) => {
      const copy = action === 'clipboard';
      if (copy) {
        await installDelayedClipboard(page);
      } else {
        await installExportTextCapture(page);
        await installDelayedPng(page);
      }
      const results = await openTaskonomics(page, locale);
      const downloads = [];
      page.on('download', file => downloads.push(file));
      if (copy) {
        await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(page.url()).origin });
      } else {
        await page.evaluate(() => { window.__taskonomicsDelayNextFont = true; });
      }
      const button = copy ? results.getByRole('button', { name: /copy|copiar/i }).first() : downloadAction(results);
      await button.click();
      await expect(button).toBeDisabled();
      await expect.poll(() => page.evaluate(() => document.documentElement.dataset.taskonomicsExportPending)).toBe('yes');
      const accepted = page.getByRole('spinbutton', { name: /^(?:accepted tasks|tareas aceptadas)/i }).first();
      await accepted.fill('90');
      await expectOutput(results, /^Cost per accepted task$|^Costo por tarea aceptada$/i, '88[.,]89');
      await expect(accepted).toBeFocused();
      await page.evaluate(async () => {
        window.dispatchEvent(new Event('taskonomics-reject'));
        // Let the rejection handlers and React focus effects run before testing their absence.
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      });
      expect(await page.evaluate(() => document.documentElement.dataset.taskonomicsExportPending)).toBe('rejected');
      await expect(accepted).toBeFocused();
      await expect(results.getByRole('alert')).toHaveCount(0);
      await expect(results.getByRole('textbox')).toHaveCount(0);
      await expect(results.getByRole('status').filter({ hasText: /copy|copi|clipboard|portapapeles|descarg|download|failed|fall[oó]|error/i })).toHaveCount(0);
      expect(downloads).toHaveLength(0);
      await expect(button).toBeEnabled();
      const current = locale.language === 'es' ? '88,89' : '88.89';
      if (copy) {
        await page.evaluate(() => navigator.clipboard.writeText(''));
        await button.click();
        await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain(current);
      } else {
        const { text } = await downloadPng(page, results, info, `${locale.language}-after-rejection.png`);
        expect(text).toContain(current);
        expect(downloads).toHaveLength(1);
      }
    });
  }

  test(`${locale.name}: late clipboard completion cannot confirm an edited snapshot`, async ({ page, context }) => {
    await installDelayedClipboard(page);
    const results = await openTaskonomics(page, locale);
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], {
      origin: new URL(page.url()).origin,
    });

    const copyButton = results.getByRole('button', { name: /copy|copiar/i }).first();
    await copyButton.click();
    await expect(copyButton).toBeDisabled();
    await expect(results.getByRole('status').filter({ hasText: /copying|copiando/i }).first()).toBeVisible();

    const edited = page.getByRole('group', { name: /Additional costs|Costos adicionales/i })
      .getByRole('spinbutton', { name: /cost per task|costo por tarea/i }).first();
    await edited.fill('0.0001');
    await expectOutput(results, /^Cost per accepted task$|^Costo por tarea aceptada$/i, '84[.,]21');
    await expect(edited).toBeFocused();

    await page.evaluate(() => window.dispatchEvent(new Event('taskonomics-release-clipboard')));
    await expect.poll(() => page.evaluate(() => document.documentElement.dataset.writeFinished)).toBe('yes');
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toMatch(/Taskonomics/);
    await expect(copyButton).toBeEnabled();
    await expect(results.getByRole('status').filter({ hasText: /copy|copi|failed|fallid|error|copiad/i })).toHaveCount(0);
    await expect(edited).toBeFocused();
    await expect(results.getByRole('textbox')).toHaveCount(0);
  });
}

async function openTaskonomics(page, locale) {
  const response = await page.goto(locale.path);
  expect(response).not.toBeNull();
  if (!response) throw new Error(`No response for ${locale.path}`);
  expect(response.status()).toBe(200);
  const results = page.getByRole('region', { name: /results|resultados/i }).first();
  await expect(results).toBeVisible();
  return results;
}

function output(results, name) {
  return results.getByLabel(name).first();
}

async function expectOutput(results, name, value) {
  await expect(output(results, name)).toContainText(new RegExp(value));
}

function downloadAction(results) {
  return results.getByRole('button', { name: /download|descarg|export|png/i }).first();
}

async function addMonthlyGateway(page) {
  const infrastructure = page.getByRole('group', { name: /^(?:Infrastructure|Infraestructura)$/i }).first();
  const details = infrastructure.getByRole('button', {
    name: /show details|monthly details|mostrar detalles|detalles mensuales/i,
  }).first();
  if (await details.count()) await details.click();
  const awsDisclosure = infrastructure.locator('summary').filter({
    hasText: /use AWS services|usar servicios (?:de )?AWS/i,
  }).first();
  if (await awsDisclosure.count()) {
    const parent = awsDisclosure.locator('..');
    if (await parent.getAttribute('open') === null) await awsDisclosure.click();
  }
  const picker = infrastructure.getByRole('combobox', {
    name: /AWS service|servicio (?:de )?AWS/i,
  }).first();
  const gatewayOption = picker.locator('option').filter({ hasText: /AgentCore Gateway/i }).first();
  await expect(gatewayOption).toHaveCount(1);
  const value = await gatewayOption.getAttribute('value');
  expect(value).not.toBeNull();
  if (value === null) throw new Error('The AgentCore Gateway option must have a value.');
  await picker.selectOption(value);
  await infrastructure.getByRole('button', { name: /add.*(?:aws )?service|agregar.*servicio/i }).click();

  const gateway = infrastructure.getByRole('group', { name: /AgentCore Gateway/i }).last();
  await expect(gateway).toBeVisible();
  const basis = gateway.getByRole('combobox').first();
  const monthlyOption = basis.locator('option').filter({ hasText: /(?:per month|monthly|por mes|mensual|total mensual)/i }).first();
  await expect(monthlyOption).toHaveCount(1);
  const monthlyValue = await monthlyOption.getAttribute('value');
  expect(monthlyValue).not.toBeNull();
  if (monthlyValue === null) throw new Error('The monthly Gateway basis must have a value.');
  await basis.selectOption(monthlyValue);
  return gateway;
}

async function downloadPng(page, results, info, filename) {
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    downloadAction(results).click(),
  ]);
  return saveAndValidatePng(page, download, info, filename);
}

async function saveAndValidatePng(page, download, info, filename) {
  expect(download.suggestedFilename()).toMatch(/\.png$/i);
  expect(await download.failure()).toBeNull();
  const path = info.outputPath(filename);
  await download.saveAs(path);
  const bytes = await readFile(path);
  expect([...bytes.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
  expect(bytes.readUInt32BE(16)).toBe(1200);
  expect(bytes.readUInt32BE(20)).toBeGreaterThan(0);
  const decoded = await page.evaluate(async data => {
    const bitmap = await createImageBitmap(new Blob([new Uint8Array(data)], { type: 'image/png' }));
    const dimensions = { width: bitmap.width, height: bitmap.height };
    bitmap.close();
    return dimensions;
  }, [...bytes]);
  expect(decoded.width).toBe(1200);
  expect(decoded.height).toBe(bytes.readUInt32BE(20));
  return { path, text: await exportText(page) };
}

async function installExportTextCapture(page) {
  await page.addInitScript(() => {
    window.__taskonomicsExportText = [];
    const original = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (text, x, y, maxWidth) {
      window.__taskonomicsExportText.push(String(text));
      if (maxWidth === undefined) return original.call(this, text, x, y);
      return original.call(this, text, x, y, maxWidth);
    };
  });
}

async function exportText(page) {
  return page.evaluate(() => (window.__taskonomicsExportText || []).join(' ').replace(/\s+/g, ' '));
}

async function installDelayedPng(page) {
  await page.addInitScript(() => {
    const fonts = document.fonts;
    if (!fonts) return;
    const original = fonts.load.bind(fonts);
    Object.defineProperty(fonts, 'load', {
      configurable: true,
      value: (...options) => {
        if (!window.__taskonomicsDelayNextFont) return original(...options);
        window.__taskonomicsDelayNextFont = false;
        document.documentElement.dataset.taskonomicsExportPending = 'yes';
        return new Promise((resolve, reject) => {
          window.addEventListener('taskonomics-reject', () => {
            reject(new Error('Delayed failure'));
            document.documentElement.dataset.taskonomicsExportPending = 'rejected';
          }, { once: true });
          window.addEventListener('taskonomics-release-export', async () => {
            try {
              resolve(await original(...options));
            } catch (error) {
              reject(error);
            }
          }, { once: true });
        });
      },
    });
  });
}

async function installDelayedClipboard(page) {
  await page.addInitScript(() => {
    const clipboard = navigator.clipboard;
    if (!clipboard) return;
    const write = clipboard.writeText.bind(clipboard);
    let delay = true;
    Object.defineProperty(navigator.clipboard, 'writeText', {
      configurable: true,
      value: text => {
        if (!delay) return write(text);
        delay = false;
        document.documentElement.dataset.taskonomicsExportPending = 'yes';
        return new Promise((resolve, reject) => {
          window.addEventListener('taskonomics-reject', () => {
            reject(new Error('Delayed failure'));
            document.documentElement.dataset.taskonomicsExportPending = 'rejected';
          }, { once: true });
          window.addEventListener('taskonomics-release-clipboard', async () => {
            try {
              await write(text);
              resolve();
              document.documentElement.dataset.writeFinished = "yes";
            } catch (error) {
              reject(error);
            }
          }, { once: true });
        });
      },
    });
  });
}

async function installFirstCanvasFailure(page) {
  await page.addInitScript(() => {
    const original = HTMLCanvasElement.prototype.getContext;
    let fail = true;
    Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
      configurable: true,
      value: function (type, ...options) {
        if (fail && type === '2d') {
          fail = false;
          return null;
        }
        return original.call(this, type, ...options);
      },
    });
  });
}

async function installDeniedClipboard(page) {
  await page.addInitScript(() => {
    const clipboard = navigator.clipboard;
    if (!clipboard) return;
    const write = clipboard.writeText.bind(clipboard);
    let deny = true;
    Object.defineProperty(navigator.clipboard, 'writeText', {
      configurable: true,
      value: text => {
        if (deny) {
          deny = false;
          return Promise.reject(new DOMException('Clipboard permission denied', 'NotAllowedError'));
        }
        return write(text);
      },
    });
  });
}
