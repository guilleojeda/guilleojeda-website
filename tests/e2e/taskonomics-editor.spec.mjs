import { expect, test, webkit } from '@playwright/test';

const locales = [
  { name: 'English', path: '/taskonomics/', decimal: '0.5', pastedDecimal: '0.004' },
  { name: 'Spanish', path: '/es/taskonomics/', decimal: '0,5', pastedDecimal: '0,004' },
];

const labels = {
  taskMode: /Per task|Por tarea/i,
  monthlyMode: /Monthly|Mensual/i,
  cvo: /^(?:Cost per accepted task|Costo por tarea aceptada|Costo por resultado aceptado)$/i,
  monthlyCost: /^(?:Monthly cost|Costo mensual)$/i,
  acceptance: /^(?:Acceptance|Aceptación)\s*\(%\)/i,
  tasksPerMonth: /^(?:Tasks per month|Tareas por mes)(?:\s*\([A-Z]\))?$/i,
  expectedAccepted: /^(?:Expected accepted tasks|Tareas aceptadas esperadas)(?:\s*(?:per|por)\s*(?:month|mes)|\s*\/\s*(?:month|mes))?$/i,
  acceptedPerMonth: /^(?:Accepted tasks|Tareas aceptadas)(?:\s*(?:per|por)\s*(?:month|mes)|\s*\/\s*(?:month|mes))?$/i,
  model: /^(?:AI model usage|Uso del modelo de IA|Uso de modelos?(?: de)? IA|Uso del modelo)$/i,
  human: /^(?:Human work|Trabajo humano)$/i,
  modelPrice: /^(?:Uncached input price|Precio de entrada sin cache|Precio de entrada sin caché)$/i,
  callsPerTask: /^(?:Calls per task|Llamadas por tarea)$/i,
  activityBasis: /^(?:Activity basis|Base de actividad)$/i,
  monthlyActivity: /^(?:Activities per month|Actividades por mes|Actividades mensuales)$/i,
  taskActivity: /^(?:Activities per task|Actividades por tarea)$/i,
  costPerTask: /^(?:Cost per task|Costo por tarea)$/i,
  startBlank: /^(?:Start blank|Empezar en blanco)$/i,
  restoreExample: /^(?:Restore example|Restaurar ejemplo)$/i,
  exclusion: /(?:Doesn't apply|No aplica|No corresponde)/i,
};

function results(page) {
  return page.getByRole('region', { name: /^(?:Results|Resultados)$/i }).first();
}

function output(page, label) {
  return results(page).getByLabel(label).first();
}

function field(scope, label) {
  return scope.getByRole('spinbutton', { name: label }).first();
}

function category(page, label) {
  return page.getByRole('group', { name: label }).first();
}

function mode(page, label) {
  return page.getByRole('radio', { name: label }).first();
}

function canonicalNumber(value) {
  const cleaned = value.replace(/\u2212/g, '-').replace(/[^\d,.-]/g, '');
  const lastDot = cleaned.lastIndexOf('.');
  const lastComma = cleaned.lastIndexOf(',');
  const separator = lastDot > lastComma ? '.' : lastComma > lastDot ? ',' : null;
  if (!separator) return cleaned;

  const separatorIndex = cleaned.lastIndexOf(separator);
  const sign = cleaned.startsWith('-') ? '-' : '';
  const unsigned = cleaned.replace(/-/g, '');
  const unsignedIndex = separatorIndex - (sign ? 1 : 0);
  const integer = unsigned.slice(0, unsignedIndex).replace(/[.,]/g, '') || '0';
  const fraction = unsigned.slice(unsignedIndex + 1).replace(/[.,]/g, '');
  return `${sign}${integer}.${fraction}`;
}

function normalizeDecimal(value) {
  return value.replace(/\s/g, '').replace(',', '.');
}

async function expectMoney(locator, expected) {
  const expectedNumber = canonicalNumber(expected);
  await expect.poll(async () => canonicalNumber(await locator.innerText())).toBe(expectedNumber);
}

async function openEstimate(page, locale, query = '') {
  const response = await page.goto(`${locale.path}${query}`);
  expect(response?.status()).toBe(200);
  await expect(page.getByRole('heading', { level: 1, name: /Taskonomics/i })).toBeVisible();
  await expect(results(page)).toBeVisible();
}

async function openDetails(scope) {
  const hide = scope.getByRole('button', {
    name: /^(?:Hide|Ocultar) (?:details|calculation|items|detalles|cálculo|elementos)/i,
  }).first();
  if (await hide.count()) return;

  const show = scope.getByRole('button', {
    name: /^(?:Show|Monthly|Mostrar|Ver|Detalles) (?:details|calculation|items|detalles|cálculo|elementos|mensuales)/i,
  }).first();
  await expect(show).toBeVisible();
  await show.click();
}

async function chooseOption(select, pattern) {
  const option = select.getByRole('option').filter({ hasText: pattern }).first();
  const value = await option.getAttribute('value');
  expect(value).not.toBeNull();
  await select.selectOption(value);
}

async function expectAttachedFieldError(page, input) {
  await expect(input).toHaveAttribute('aria-invalid', 'true');
  const describedBy = await input.getAttribute('aria-describedby');
  expect(describedBy).toBeTruthy();
  let attachedError;
  for (const id of describedBy.split(/\s+/)) {
    const element = page.locator(`[id=${JSON.stringify(id)}]`);
    if (await element.getAttribute('role') === 'alert') {
      attachedError = element;
      break;
    }
  }
  expect(attachedError).toBeTruthy();
  await expect(attachedError).toHaveRole('alert');
  await expect(attachedError).toBeVisible();
  return attachedError;
}

async function putClipboard(page, value) {
  await page.evaluate(text => navigator.clipboard.writeText(text), value);
}

async function exerciseDecimalEditor(page, context, locale) {
  await openEstimate(page, locale);
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(page.url()).origin });

  const model = category(page, labels.model);
  await openDetails(model);
  const price = field(model, labels.modelPrice);
  await expect(price).toHaveAttribute('inputmode', /^(?:decimal|numeric)$/i);
  await expect(price).toHaveAttribute('type', 'text');

  await price.fill('2');
  await price.press('ControlOrMeta+A');
  await putClipboard(page, 'letters');
  await price.press('ControlOrMeta+V');
  await expect(price).toHaveValue('2');

  await price.press('ControlOrMeta+A');
  await putClipboard(page, locale.pastedDecimal);
  await price.press('ControlOrMeta+V');
  expect(normalizeDecimal(await price.inputValue())).toBe('0.004');

  const mixed = locale.name === 'Spanish' ? '1,5.2' : '1.5,2';
  await price.fill('2');
  await price.press('ControlOrMeta+A');
  await putClipboard(page, mixed);
  await price.press('ControlOrMeta+V');
  await expect(price).toHaveValue('2');

  await price.fill('');
  await price.pressSequentially('2e');
  await price.blur();
  await expect(price).toHaveValue('2e');
  await expectAttachedFieldError(page, price);
  await expect(output(page, labels.cvo)).toHaveText(/—|incomplete|incompleta|correction|corrección/i);

  await price.fill('');
  await price.pressSequentially(locale.decimal);
  await price.blur();
  expect(normalizeDecimal(await price.inputValue())).toBe('0.5');
  await expect(price).not.toHaveAttribute('aria-invalid', 'true');
  await expectMoney(output(page, labels.cvo), '83.42');

  if (locale.name === 'Spanish') {
    await price.fill('1,500');
    await price.blur();
    expect(normalizeDecimal(await price.inputValue())).toMatch(/^1[.]50*$/);
    await expectMoney(output(page, labels.cvo), '83.95');
  }

  await price.fill('5e-1');
  await price.blur();
  await expectMoney(output(page, labels.cvo), '83.42');
  await price.fill('2');
  await price.press('ArrowUp');
  await expect(price).toHaveValue('3');
  await expectMoney(output(page, labels.cvo), '84.74');
  await price.press('ArrowDown');
  await expect(price).toHaveValue('2');
  await expectMoney(output(page, labels.cvo), '84.21');
}

async function exerciseInvalidDraft(page, locale) {
  await openEstimate(page, locale);
  const model = category(page, labels.model);
  await openDetails(model);
  const calls = field(model, labels.callsPerTask);
  await calls.fill('');
  await calls.pressSequentially('2e');
  await calls.blur();
  await expect(calls).toHaveValue('2e');
  await expectAttachedFieldError(page, calls);
  await expect(output(page, labels.cvo)).toHaveText(/—|incomplete|incompleta|correction|corrección/i);

  await mode(page, labels.taskMode).check();
  await expect(output(page, labels.cvo)).toHaveText(/—|incomplete|incompleta|correction|corrección/i);
  await mode(page, labels.monthlyMode).check();
  await openDetails(model);
  await expect(calls).toHaveValue('2e');

  const excluded = model.getByRole('checkbox', { name: labels.exclusion }).first();
  await excluded.check();
  await expect(calls).toBeDisabled();
  await expectMoney(output(page, labels.cvo), '82.11');
  await excluded.uncheck();
  await expect(calls).toBeEnabled();
  await expect(calls).toHaveValue('2e');
  await expectAttachedFieldError(page, calls);
  await expect(output(page, labels.cvo)).toHaveText(/—|incomplete|incompleta|correction|corrección/i);

  await calls.fill('25');
  await expect(calls).not.toHaveAttribute('aria-invalid', 'true');
  await expectMoney(output(page, labels.cvo), '84.21');
}

async function exerciseAcceptanceProjection(page, locale) {
  await openEstimate(page, locale);
  const acceptance = field(page, labels.acceptance);
  await acceptance.fill('50');
  await mode(page, labels.monthlyMode).check();
  const tasks = field(page, labels.tasksPerMonth);
  await tasks.fill('3');

  const accepted = field(page, labels.expectedAccepted);
  await expect(accepted).toHaveValue(/^1[.,]5$/);
  await expect(accepted).not.toHaveAttribute('aria-invalid', 'true');

  // Editing the projection changes its authority from a rate to an observed count.
  await accepted.fill('1.2');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('spinbutton', { name: labels.expectedAccepted })).toHaveCount(0);
  const observedAccepted = field(page, labels.acceptedPerMonth);
  await expect(observedAccepted).toHaveValue(/^1[.,]2$/);
  await expectAttachedFieldError(page, observedAccepted);
  await expect(output(page, labels.cvo)).toHaveText(/—|incomplete|incompleta|correction|corrección/i);

  await mode(page, labels.taskMode).check();
  await mode(page, labels.monthlyMode).check();
  await expect(observedAccepted).toHaveValue(/^1[.,]2$/);

  await observedAccepted.fill('2');
  await expect(observedAccepted).not.toHaveAttribute('aria-invalid', 'true');
  await expectMoney(output(page, labels.cvo), '3781.75');
}

async function exerciseBreakdownEditor(page, locale) {
  await openEstimate(page, locale, '?mode=monthly');
  const tasks = field(page, labels.tasksPerMonth);
  await tasks.fill('100');

  const human = category(page, labels.human);
  await openDetails(human);
  const activity = human.getByRole('group', { name: /^(?:Activity|Actividad) 1$/i }).first();
  const basis = activity.getByRole('combobox', { name: labels.activityBasis }).first();
  await chooseOption(basis, /Monthly total|Total mensual|Por mes/i);
  const monthlyActivities = field(activity, labels.monthlyActivity);
  await monthlyActivities.fill('1200');
  await chooseOption(basis, /Per task|Por tarea/i);
  const taskActivities = field(activity, labels.taskActivity);
  await expect(taskActivities).toHaveValue('12');

  await tasks.fill('200');
  await expect(taskActivities).toHaveValue('6');
  await chooseOption(basis, /Monthly total|Total mensual|Por mes/i);
  await expect(monthlyActivities).toHaveValue('1200');
  await chooseOption(basis, /Per task|Por tarea/i);
  await expect(taskActivities).toHaveValue('6');

  await tasks.fill('100');
  await mode(page, labels.taskMode).check();
  const rollup = field(human, labels.costPerTask);
  await rollup.fill('40');
  await expect(human.getByRole('group', { name: /^(?:Activity|Actividad) 1$/i })).toHaveCount(0);

  await mode(page, labels.monthlyMode).check();
  await expect(field(human, labels.costPerTask)).toHaveValue('40');
  await expectMoney(output(page, labels.monthlyCost), '7000.00');
  await expectMoney(output(page, labels.cvo), '73.68');
  const model = category(page, labels.model);
  await openDetails(model);
  await expect(field(model, labels.callsPerTask)).toHaveValue('25');
}

async function exerciseResetEditor(page, locale) {
  await openEstimate(page, locale);
  await page.getByRole('button', { name: labels.startBlank }).click();
  await expect(mode(page, labels.taskMode)).toBeChecked();
  await expect(field(page, labels.acceptance)).toHaveValue('');
  await expect(output(page, labels.cvo)).toHaveText(/—|incomplete|incompleta/i);

  await page.getByRole('button', { name: labels.restoreExample }).click();
  await expect(mode(page, labels.taskMode)).toBeChecked();
  await expectMoney(output(page, labels.cvo), '84.21');
  await expect(field(page, labels.acceptance)).toHaveValue('95');
}

test('WebKit keeps the Spanish decimal comma and applies its fractional value', async ({ baseURL }) => {
  // Linux WebKit rejects the Chromium scrollbar flag set by the shared launch options.
  const browser = await webkit.launch({ args: [] });
  try {
    const page = await browser.newPage({ baseURL, locale: 'es-AR', viewport: { width: 390, height: 844 } });
    await openEstimate(page, locales[1]);
    const model = category(page, labels.model);
    await openDetails(model);
    const price = field(model, labels.modelPrice);
    await expect(price).toHaveAttribute('inputmode', 'decimal');
    await price.fill('');
    await price.pressSequentially('0,5');
    expect(normalizeDecimal(await price.inputValue())).toBe('0.5');
    await expectMoney(output(page, labels.cvo), '83.42');
  } finally {
    await browser.close();
  }
});

test.describe('Taskonomics editor acceptance', () => {
  test('both public routes enter the same example, support both modes, and honor the monthly URL', async ({ page }) => {
    const snapshots = [];

    for (const locale of locales) {
      await openEstimate(page, locale);
      await expect(mode(page, labels.taskMode)).toBeChecked();
      await expectMoney(output(page, labels.cvo), '84.21');

      await mode(page, labels.monthlyMode).check();
      expect(new URL(page.url()).search).toBe('');
      await expectMoney(output(page, labels.monthlyCost), '8000.00');
      await expectMoney(output(page, labels.cvo), '84.21');

      const accepted = field(page, labels.acceptedPerMonth);
      await accepted.fill('90');
      await expectMoney(output(page, labels.cvo), '88.89');
      snapshots.push({ monthly: canonicalNumber(await output(page, labels.monthlyCost).innerText()), cvo: canonicalNumber(await output(page, labels.cvo).innerText()) });

      await openEstimate(page, locale, '?mode=monthly');
      await expect(mode(page, labels.monthlyMode)).toBeChecked();
      await expectMoney(output(page, labels.monthlyCost), '8000.00');
      await expectMoney(output(page, labels.cvo), '84.21');
    }

    expect(snapshots[0]).toEqual(snapshots[1]);
  });

  for (const locale of locales) {
    test(`${locale.name}: decimal keyboard and paste use one localized draft grammar without coercion`, async ({ page, context }) => {
      await exerciseDecimalEditor(page, context, locale);
    });

    test(`${locale.name}: invalid drafts keep their text through mode changes and exclusion, then recover`, async ({ page }) => {
      await exerciseInvalidDraft(page, locale);
    });

    test(`${locale.name}: arrow keys recover whole counts and respect fractional inputs and bounds`, async ({ page }) => {
      await openEstimate(page, locale, '?mode=monthly');
      const count = field(page, labels.acceptedPerMonth);
      const cvo = output(page, labels.cvo);
      for (const [whole, key] of [['94', 'ArrowUp'], ['95', 'ArrowDown']]) {
        await count.fill(whole + locale.decimal.slice(1));
        await count.blur();
        await expectAttachedFieldError(page, count);
        await count.press(key);
        await expect(count).toHaveValue('95');
        await expect(count).toHaveAttribute('aria-valuenow', '95');
        await expect(count).not.toHaveAttribute('aria-invalid', 'true');
        await expectMoney(cvo, '84.21');
      }
      await count.fill('');
      await expect(count).not.toHaveAttribute('aria-valuenow');
      await count.press('ArrowUp');
      await expect(count).toHaveValue('1');
      await expectMoney(cvo, '8000.00');
      await count.fill('');
      await count.press('ArrowDown');
      await expect(count).toHaveValue('0');
      await count.fill('-3');
      await count.press('ArrowDown');
      await expect(count).toHaveValue('-3');
      await count.press('ArrowUp');
      await expect(count).toHaveValue('0');
      await mode(page, labels.taskMode).check();
      const rate = field(page, labels.acceptance);
      await rate.fill(locale.decimal);
      await rate.press('ArrowUp');
      await expect(rate).toHaveValue('1' + locale.decimal.slice(1));
      await rate.fill('100');
      await rate.press('ArrowUp');
      await expect(rate).toHaveValue('100');
    });

    test(`${locale.name}: fractional expected acceptance is projected while an observed fraction is rejected`, async ({ page }) => {
      await exerciseAcceptanceProjection(page, locale);
    });

    test(`${locale.name}: projected breakdowns preserve measurements and explicit totals replace one category`, async ({ page }) => {
      await exerciseBreakdownEditor(page, locale);
    });

    test(`${locale.name}: start blank clears the editor and restore returns the example`, async ({ page }) => {
      await exerciseResetEditor(page, locale);
    });
  }
});
