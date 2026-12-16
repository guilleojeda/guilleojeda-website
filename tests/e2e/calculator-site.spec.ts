import { expect, test, type Locator, type Page } from '@playwright/test';

test.describe('estimate modes:', () => {
  const names = ['AI model usage', 'Finding information', 'Infrastructure', 'Automated checks', 'Human work', 'Corrections & fallback', 'Downstream consequences', 'Additional costs'];
  const row = (page: Page, name: string) => page.getByRole('group', { name, exact: true });
  const amount = (page: Page, name: string) => row(page, name).getByRole('spinbutton', { name: /^(?:Cost per task|Cost per month|Amount|Quick estimate)$/i });
  const cvo = (page: Page) => page.getByRole('region', { name: 'Results', exact: true }).getByLabel('Cost per accepted task', { exact: true });
  const mode = (page: Page, name: string) => page.getByRole('radio', { name, exact: true });

  for (const width of [1200, 320]) {
    test(`compact and expanded views remain usable with local errors at ${width}px`, async ({ page }, info) => {
      const errors = watchBrowserErrors(page);
      await page.setViewportSize({ width, height: 844 });
      await page.goto('/taskonomics/');
      if (width === 320) await page.evaluate(() => {
        const sheet = Array.from(document.styleSheets).find(candidate => candidate.href && new URL(candidate.href).origin === location.origin);
        if (!sheet) throw new Error('The application stylesheet must load.');
        sheet.insertRule('html { scrollbar-gutter: stable; }', 0);
      });
      await expect(mode(page, 'Per task')).toBeChecked();
      await expect(page.getByRole('spinbutton', { name: 'Tasks per month', exact: true })).toHaveCount(0);
      await expect(row(page, 'Additional costs').locator('summary').filter({ hasText: /^Share$/ })).toBeHidden();
      await expect(cvo(page)).toHaveText('$84.21');
      await page.screenshot({ path: info.outputPath(`default-task-${width}.png`), fullPage: true });
      await mode(page, 'Per task').focus();
      await page.keyboard.press('ArrowRight');
      await expect(mode(page, 'Monthly')).toBeChecked();
      await expect(page.getByRole('spinbutton', { name: 'Tasks per month', exact: true })).toHaveValue('100');
      await row(page, 'Finding information').getByRole('button', { name: /^(?:Monthly details|Show (?:calculation|items|details))$/i }).click();
      const charge = row(page, 'Finding information').getByRole('group', { name: 'Charge 1', exact: true });
      const usage = charge.getByRole('spinbutton', { name: /^(?:Requests per task|Requests per work item)$/i });
      await usage.fill('-1');
      await usage.blur();
      await assertAttachedFieldError(page, usage);
      await expect(cvo(page)).toHaveText('—');
      await assertReadableType(page);
      expect(await page.locator('body').evaluate(element => element.scrollWidth)).toBeLessThanOrEqual(await page.evaluate(() => document.documentElement.clientWidth));
      if (width === 320) expect(await page.locator('main').evaluate(element => element.getBoundingClientRect().width)).toBe(305);
      await page.screenshot({ path: info.outputPath(`monthly-error-${width}.png`), fullPage: true });
      await usage.fill('10');
      await expect(cvo(page)).toHaveText('$84.21');
      await mode(page, 'Per task').click();
      await expect(amount(page, 'Finding information')).toHaveValue('1');
      const summary = page.locator('summary').filter({ hasText: /^Manual comparison/ });
      await summary.click();
      const hours = page.getByRole('spinbutton', { name: /Manual hours/i });
      const rate = page.getByRole('spinbutton', { name: /Hourly labor cost/i });
      const hourBox = await hours.boundingBox();
      const rateBox = await rate.boundingBox();
      if (!hourBox || !rateBox) throw new Error('The manual comparison fields must be visible.');
      if (Math.abs(hourBox.x - rateBox.x) > 10) expect(Math.abs(hourBox.y - rateBox.y)).toBeLessThanOrEqual(1);
      await assertCurrencyPrefixSpacing(amount(page, 'Additional costs'));
      await page.screenshot({ path: info.outputPath(`per-task-${width}.png`), fullPage: true });
      expect(errors).toEqual([]);
    });
  }

  test('unfinished native detail survives view changes, collapse and exclusion until reset', async ({ page }) => {
    await page.goto('/taskonomics/');
    await row(page, 'AI model usage').getByRole('button', { name: 'Monthly details', exact: true }).click();
    const calls = row(page, 'AI model usage').getByRole('spinbutton', { name: 'Calls per task', exact: true });
    const handle = await calls.elementHandle();
    if (!handle) throw new Error('The detailed native input must exist.');
    await calls.press('ControlOrMeta+A');
    await calls.press('e');
    expect(await calls.evaluate(element => (element as HTMLInputElement).validity.badInput)).toBe(true);
    const quantityMode = row(page, 'AI model usage').getByRole('combobox', { name: 'Token quantities', exact: true });
    await quantityMode.selectOption('measured');
    expect(await handle.evaluate(element => element.isConnected)).toBe(true);
    await quantityMode.selectOption('average');
    expect(await calls.evaluate(element => (element as HTMLInputElement).validity.badInput)).toBe(true);
    await mode(page, 'Per task').click();
    await expect(cvo(page)).toHaveText('—');
    await mode(page, 'Monthly').click();
    const show = row(page, 'AI model usage').getByRole('button', { name: /^Show (?:calculation|items|details)$/i });
    if (await show.isVisible()) await show.click();
    expect(await handle.evaluate(element => element.isConnected)).toBe(true);
    expect(await calls.evaluate(element => (element as HTMLInputElement).validity.badInput)).toBe(true);
    await row(page, 'AI model usage').getByRole('button', { name: /^Hide (?:calculation|items|details)$/i }).click();
    const exclusion = row(page, 'AI model usage').getByRole('checkbox', { name: /doesn.t apply/i });
    await exclusion.check();
    await expect(cvo(page)).toHaveText('$82.11');
    await exclusion.uncheck();
    await expect(cvo(page)).toHaveText('—');
    await row(page, 'AI model usage').getByRole('button', { name: /^Show (?:calculation|items|details)$/i }).click();
    expect(await calls.evaluate(element => (element as HTMLInputElement).validity.badInput)).toBe(true);
    await page.getByRole('button', { name: 'Restore example', exact: true }).click();
    await expect(cvo(page)).toHaveText('$84.21');
    await row(page, 'AI model usage').getByRole('button', { name: 'Monthly details', exact: true }).click();
    await expect(calls).toHaveValue('25');
    expect(await calls.evaluate(element => (element as HTMLInputElement).validity.badInput)).toBe(false);
  });

  for (const width of [1200, 320]) test(`an unfinished total allocation stays local and survives view changes at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.goto('/taskonomics/');
    await mode(page, 'Monthly').click();
    const additional = row(page, 'Additional costs');
    await additional.locator('summary').filter({ hasText: /^Share$/ }).click();
    const share = additional.getByRole('spinbutton', { name: 'Share attributable to this workload (%)', exact: true });
    const help = additional.getByRole('button', { name: 'About Additional costs', exact: true });
    await help.click();
    const helpId = await help.getAttribute('aria-controls');
    if (!helpId) throw new Error('Category help must identify its content.');
    const helpBox = await page.locator(`[id=${JSON.stringify(helpId)}]`).boundingBox();
    const shareBox = await share.boundingBox();
    const rowBox = await additional.boundingBox();
    if (!helpBox || !shareBox || !rowBox) throw new Error('Help and allocation must be visible.');
    expect(helpBox.y + helpBox.height).toBeLessThanOrEqual(shareBox.y);
    expect(Math.abs(shareBox.x + shareBox.width - rowBox.x - rowBox.width)).toBeLessThanOrEqual(1);
    await help.click();
    const handle = await share.elementHandle();
    if (!handle) throw new Error('The allocation input must exist.');
    await share.press('ControlOrMeta+A');
    await share.press('e');
    expect(await share.evaluate(element => (element as HTMLInputElement).validity.badInput)).toBe(true);
    await share.blur();
    await assertAttachedFieldError(page, share);
    await expect(cvo(page)).toHaveText('—');
    await mode(page, 'Per task').click();
    expect(await handle.evaluate(element => element.isConnected)).toBe(true);
    await expect(share).toBeHidden();
    await mode(page, 'Monthly').click();
    expect(await share.evaluate(element => (element as HTMLInputElement).validity.badInput)).toBe(true);
    await assertAttachedFieldError(page, share);
    await share.fill('100');
    await expect(cvo(page)).toHaveText('$84.21');
    await expect(share).not.toHaveAttribute('aria-invalid', 'true');
  });

  test('monthly shared costs project once and a task edit discards that old allocation', async ({ page }) => {
    const requests: string[] = [];
    await page.goto('/taskonomics/');
    await page.evaluate(() => document.fonts.ready);
    page.on('request', request => requests.push(request.url()));
    await page.getByRole('button', { name: 'Start blank', exact: true }).click();
    for (const name of names) await amount(page, name).fill(name === 'AI model usage' ? '1' : '0');
    await page.getByRole('spinbutton', { name: 'Acceptance (%)', exact: true }).fill('80');
    await mode(page, 'Monthly').click();
    await page.getByRole('spinbutton', { name: 'Tasks per month', exact: true }).fill('1000');
    const additional = row(page, 'Additional costs');
    const basis = additional.getByRole('combobox', { name: /^(?:Cost|Amount) basis$/i });
    const monthlyOption = await basis.getByRole('option', { name: /(?:per month|\/month)$/i }).getAttribute('value');
    if (monthlyOption === null) throw new Error('The monthly cost basis must be selectable.');
    await basis.selectOption(monthlyOption);
    await amount(page, 'Additional costs').fill('200');
    await expect(cvo(page)).toHaveText('$1.50');
    await mode(page, 'Per task').click();
    await expect(amount(page, 'Additional costs')).toHaveValue('0.2');
    await amount(page, 'Additional costs').press('ControlOrMeta+a');
    await amount(page, 'Additional costs').pressSequentially('0.20');
    await mode(page, 'Monthly').click();
    await expect(amount(page, 'Additional costs')).toHaveValue('200');
    await mode(page, 'Per task').click();
    await amount(page, 'Additional costs').fill('2');
    await expect(cvo(page)).toHaveText('$3.75');
    await mode(page, 'Monthly').click();
    await expect(result(page, 'Monthly cost')).toHaveText('$3,000.00');
    expect(requests).toEqual([]);
  });

  test('retyping a calculated cost preserves its breakdown and monthly measurements', async ({ page }) => {
    await page.goto('/taskonomics/');
    const human = row(page, 'Human work');
    const monthlyDetails = human.getByRole('button', { name: 'Monthly details', exact: true });
    await monthlyDetails.click();
    const activity = human.getByRole('group', { name: 'Activity 1', exact: true });
    const basis = activity.getByRole('combobox', { name: 'Activity basis', exact: true });
    await basis.selectOption({ label: 'Per task' });
    await mode(page, 'Per task').check();
    const rollup = amount(page, 'Human work');
    await expect(rollup).toHaveValue('50');
    await rollup.press('ControlOrMeta+a');
    await rollup.pressSequentially('5');
    await expect(cvo(page)).toHaveText('$36.84');
    await rollup.pressSequentially('0');
    await expect(cvo(page)).toHaveText('$84.21');
    await expect(page.getByRole('button', { name: 'Restore example', exact: true })).toHaveCount(0);
    const comparison = page.locator('details.what-if');
    await comparison.getByText('What if?', { exact: true }).click();
    await comparison.getByRole('button', { name: 'Model cost −50%', exact: true }).click();
    await rollup.press('ControlOrMeta+a');
    await rollup.pressSequentially('5e');
    await expect(cvo(page)).toHaveText('—');
    await expect(comparison.getByText(/comparison paused/i)).toBeVisible();
    await rollup.pressSequentially('1');
    await expect(comparison.getByLabel('Hypothetical cost per accepted task', { exact: true })).toHaveText('$83.16');
    await monthlyDetails.click();
    await expect(activity.getByRole('spinbutton', { name: 'Activities per task', exact: true })).toHaveValue('1');
    await workItems(page).fill('200');
    await expect(cvo(page)).toHaveText('$88.95');
    await expect(activity.getByRole('spinbutton', { name: 'Activities per task', exact: true })).toHaveValue('0.5');

    await mode(page, 'Per task').check();
    await human.getByRole('button', { name: 'About Human work', exact: true }).click();
    await expect(human.getByText(/editing this amount replaces/i)).toBeVisible();
    await rollup.fill('40');
    await mode(page, 'Monthly').check();
    await expect(activity).toHaveCount(0);
    await expect(cvo(page)).toHaveText('$120.53');
  });

  test('retyping a projected activity keeps the measured monthly count fixed', async ({ page }) => {
    await openMonthly(page);
    const human = row(page, 'Human work');
    await showDetails(human);
    const activity = human.getByRole('group', { name: 'Activity 1', exact: true });
    const basis = activity.getByRole('combobox', { name: 'Activity basis', exact: true });
    await basis.selectOption({ label: 'Monthly total' });
    await activity.getByRole('spinbutton', { name: 'Activities per month', exact: true }).fill('1200');
    await basis.selectOption({ label: 'Per task' });
    const perTask = activity.getByRole('spinbutton', { name: 'Activities per task', exact: true });
    await expect(perTask).toHaveValue('12');
    await perTask.press('ControlOrMeta+a');
    await perTask.pressSequentially('12');
    await workItems(page).fill('200');
    await expect(perTask).toHaveValue('6');
    await expect(human.getByLabel('Cost per month', { exact: true })).toHaveText('$60,000.00');
    await expect(cvo(page)).toHaveText('$667.89');
  });

  test('an unresolved share leaves the attributed Per task amount open for entry', async ({ page }) => {
    await openMonthly(page);
    const additional = row(page, 'Additional costs');
    await amount(page, 'Additional costs').fill('50');
    await additional.locator('summary').filter({ hasText: /^Share$/ }).click();
    await additional.getByRole('spinbutton', { name: 'Share attributable to this workload (%)', exact: true }).fill('');
    await mode(page, 'Per task').check();
    const attributed = amount(page, 'Additional costs');
    await expect(cvo(page)).toHaveText('—');
    await expect(attributed).toHaveValue('');
    await attributed.fill('50.00');
    await expect(cvo(page)).toHaveText('$136.84');
    await mode(page, 'Monthly').check();
    await expect(result(page, 'Monthly cost')).toHaveText('$13,000.00');
  });

  test('converted known-cost totals and items identify their authored periods', async ({ page }) => {
    await openMonthly(page);
    const retrieval = row(page, 'Finding information');
    await showDetails(retrieval);
    const known = retrieval.getByRole('group', { name: 'Known cost 1', exact: true });
    await known.getByRole('combobox', { name: 'Cost basis', exact: true }).selectOption({ label: 'Per task' });
    const converted = known.getByRole('spinbutton', { name: 'Cost per task', exact: true });
    await expect(converted).toHaveValue('0.5');
    await expect(converted).toHaveAccessibleDescription(/calculated from the monthly amount/i);

    const additional = row(page, 'Additional costs');
    const basis = additional.getByRole('combobox', { name: 'Cost basis', exact: true });
    await basis.selectOption({ label: 'Per month' });
    await amount(page, 'Additional costs').fill('200');
    await basis.selectOption({ label: 'Per task' });
    await expect(amount(page, 'Additional costs')).toHaveAccessibleDescription(/calculated from the monthly amount/i);
    await workItems(page).fill('200');
    await expect(converted).toHaveValue('0.25');
    await expect(amount(page, 'Additional costs')).toHaveValue('1');
    await expect(result(page, 'Monthly cost')).toHaveText('$8,650.00');
  });

  test('changing the basis commits a partial edit when the focused editor is replaced', async ({ page }) => {
    await openMonthly(page);
    await page.getByText('What if?', { exact: true }).click();
    const panel = page.locator('details.what-if');
    const retrieval = row(page, 'Finding information');
    await showDetails(retrieval);
    const known = retrieval.getByRole('group', { name: 'Known cost 1', exact: true });
    const basis = known.getByRole('combobox', { name: 'Cost basis', exact: true });
    await basis.selectOption({ label: 'Per task' });
    const perTask = known.getByRole('spinbutton', { name: 'Cost per task', exact: true });
    await perTask.press('ControlOrMeta+a');
    await perTask.pressSequentially('-1');
    await expect(panel.getByText(/comparison paused/i)).toBeVisible();
    await basis.selectOption({ label: 'Per month' });
    await expect(panel).toHaveCount(0);
    await expect(cvo(page)).toHaveText('—');
    await basis.selectOption({ label: 'Per task' });
    await expect(perTask).toHaveValue('-1');
    await perTask.fill('0.5');
    await workItems(page).fill('200');
    await expect(retrieval.getByLabel('Cost per month', { exact: true })).toHaveText('$200.00');
  });

  test('fractional expected acceptance is retained while entering a measured fractional count is invalid', async ({ page }) => {
    await page.goto('/taskonomics/');
    const acceptance = page.getByRole('spinbutton', { name: 'Acceptance (%)', exact: true });
    await acceptance.press('ControlOrMeta+A');
    await acceptance.press('e');
    expect(await acceptance.evaluate(element => (element as HTMLInputElement).validity.badInput)).toBe(true);
    await acceptance.blur();
    await assertAttachedFieldError(page, acceptance);
    await expect(cvo(page)).toHaveText('—');
    await page.getByRole('spinbutton', { name: 'Acceptance (%)', exact: true }).fill('50');
    await expect(acceptance).not.toHaveAttribute('aria-invalid', 'true');
    await expect(cvo(page)).toHaveText('$160.00');
    await mode(page, 'Monthly').click();
    await page.getByRole('spinbutton', { name: 'Tasks per month', exact: true }).fill('3');
    const expected = page.getByRole('spinbutton', { name: /^Expected accepted tasks(?: per |\/)month$/i });
    await expect(expected).toHaveValue('1.5');
    await expect(expected).not.toHaveAttribute('aria-invalid', 'true');
    expect(await expected.evaluate(element => (element as HTMLInputElement).validity.valid)).toBe(true);
    await mode(page, 'Per task').click();
    await mode(page, 'Monthly').click();
    await expect(expected).toHaveValue('1.5');
    await expected.fill('1.2');
    const actual = page.getByRole('spinbutton', { name: /^Accepted tasks(?: per |\/)month$/i });
    await actual.blur();
    await assertAttachedFieldError(page, actual);
    await expect(cvo(page)).toHaveText('—');
    await actual.fill('2');
    await expect(actual).toHaveValue('2');
    await expect(cvo(page)).not.toHaveText('—');
  });
});

const categories = [
  /AI model usage/i,
  /finding information/i,
  /infrastructure/i,
  /automated checks/i,
  /human work/i,
  /corrections(?: and manual fallback| & fallback)/i,
  /downstream consequences/i,
  /additional costs/i,
] as const;
const detailedCategories = categories.slice(0, 7);

const serviceCategories = [
  { name: 'Finding information', usage: 'Requests per task' },
  { name: 'Infrastructure', usage: 'Actions per task' },
  { name: 'Automated checks', usage: 'Checks per task' },
] as const;

async function selectMode(page: Page, mode: 'Per task' | 'Monthly' = 'Monthly') {
  await page.getByRole('radio', { name: mode, exact: true }).check();
}

async function openMonthly(page: Page) {
  await page.goto('/taskonomics/');
  await selectMode(page, 'Monthly');
}

async function startBlankMonthly(page: Page) {
  await page.getByRole('button', { name: /^Start blank$/i }).click();
  await selectMode(page, 'Monthly');
  for (const category of categories) {
    await costGroup(page, category).getByRole('combobox', { name: 'Cost basis', exact: true }).selectOption({ label: 'Per month' });
  }
}

async function restoreExampleMonthly(page: Page) {
  await page.getByRole('button', { name: /^Restore example$/i }).click();
  await selectMode(page, 'Monthly');
}

function result(page: Page, label: string) {
  return page.getByRole('region', { name: 'Results', exact: true }).getByLabel(label, { exact: true });
}

function workItems(page: Page) {
  return page.getByRole('spinbutton', { name: /^Tasks per month(?:\s*\(N\))?$/i });
}

function acceptedOutcomes(page: Page) {
  return page.getByRole('spinbutton', { name: /^(?:Accepted tasks(?: per month)?|Expected accepted tasks\/month)(?:\s*\(A\))?$/i });
}

function costGroup(page: Page, category: RegExp) {
  return page.getByRole('group', { name: category });
}

function downstreamGroup(page: Page) {
  return costGroup(page, /^Downstream consequences$/i);
}

function consequence(category: Locator, name: string) {
  return category.getByRole('group', { name, exact: true });
}

function consequenceField(row: Locator, label: string) {
  const name = /^Actual \/ expected incidents$/i.test(label)
    ? /^Actual \/ expected incidents per (?:task|month)$/i
    : /^Additional remediation cost$/i.test(label)
      ? /^Additional remediation cost per (?:task|month)$/i
      : label;
  return row.getByRole('spinbutton', { name, exact: true });
}

async function useMonthlyTotal(page: Page, category: RegExp) {
  const group = costGroup(page, category);
  await showDetails(group, false);
  const useTotal = group.getByRole('button', { name: 'Use total instead', exact: true });
  if (await useTotal.count()) await useTotal.click();
  await group.getByRole('combobox', { name: 'Cost basis', exact: true }).selectOption({ label: 'Per month' });
  return group.getByRole('spinbutton', { name: 'Cost per month', exact: true });
}

async function showDetails(group: Locator, addBlankItems = true) {
  const toggle = group.getByRole('button', { name: /^(?:Show details|Monthly details)$/i });
  if (await toggle.count()) await toggle.click();
  if (addBlankItems) {
    const addItems = group.getByRole('button', { name: 'Add items', exact: true });
    if (await addItems.count()) await addItems.click();
  }
}

function serviceGroup(page: Page, category: string) {
  return page.getByRole('group', { name: category, exact: true });
}

function serviceGroups(page: Page): [Locator, Locator, Locator] {
  return [
    serviceGroup(page, serviceCategories[0].name),
    serviceGroup(page, serviceCategories[1].name),
    serviceGroup(page, serviceCategories[2].name),
  ];
}

function serviceCharge(category: Locator, index: number) {
  return category.getByRole('group', { name: `Charge ${index}`, exact: true });
}

async function assertCurrencyPrefixSpacing(input: Locator) {
  const spacing = await input.evaluate(element => {
    const prefix = element.parentElement?.querySelector('.currency-prefix');
    if (!prefix) throw new Error('The monetary input must show its currency.');
    const prefixBox = prefix.getBoundingClientRect();
    const inputBox = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return {
      prefixRight: prefixBox.right,
      textStart: inputBox.left + parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft),
      prefixTop: prefixBox.top,
      prefixBottom: prefixBox.bottom,
      inputTop: inputBox.top,
      inputBottom: inputBox.bottom,
    };
  });
  expect(spacing.prefixRight).toBeLessThanOrEqual(spacing.textStart);
  expect(spacing.prefixTop).toBeGreaterThanOrEqual(spacing.inputTop);
  expect(spacing.prefixBottom).toBeLessThanOrEqual(spacing.inputBottom);
}

function manualTotal(page: Page, category: RegExp) {
  return costGroup(page, category).getByRole('spinbutton', { name: /^(?:Cost per task|Cost per month)$/i });
}

function manualComparison(page: Page) {
  return page.getByRole('button', { name: /manual.*(?:baseline|comparison)|compare.*manual/i });
}

function watchBrowserErrors(page: Page) {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  page.on('requestfailed', request => errors.push(`${request.url()}: ${request.failure()?.errorText}`));
  return errors;
}

async function reserveScrollbarSpace(page: Page) {
  await page.evaluate(() => {
    const stylesheet = Array.from(document.styleSheets).find(candidate => (
      candidate.href && new URL(candidate.href).origin === window.location.origin
    ));
    if (!stylesheet) throw new Error('The same-origin application stylesheet must be available.');
    stylesheet.insertRule('html { scrollbar-gutter: stable; }', 0);
  });
}

async function assertAttachedFieldError(page: Page, input: Locator) {
  await expect(input).toHaveAttribute('aria-invalid', 'true');
  const describedBy = await input.getAttribute('aria-describedby');
  expect(describedBy).toBeTruthy();
  let errorId: string | undefined;
  for (const id of describedBy?.split(/\s+/) ?? []) {
    const describedElement = page.locator(`[id=${JSON.stringify(id)}]`);
    if (await describedElement.getAttribute('role') === 'alert') {
      errorId = id;
      break;
    }
  }
  expect(errorId).toBeTruthy();
  const error = page.locator(`[id=${JSON.stringify(errorId)}]`);
  await expect(error).toHaveRole('alert');
  await expect(error).toBeVisible();
  const inputBounds = await input.boundingBox();
  const errorBounds = await error.boundingBox();
  if (!inputBounds || !errorBounds) throw new Error('The field and its error must be visible.');
  expect(errorBounds.y).toBeGreaterThanOrEqual(inputBounds.y + inputBounds.height);
  return error;
}

async function assertDisclosureOpensByKeyboard(trigger: Locator) {
  await trigger.focus();
  await trigger.press('Enter');
  const tagName = await trigger.evaluate(element => element.tagName.toLowerCase());
  if (tagName === 'summary') {
    await expect(trigger.locator('xpath=..')).toHaveAttribute('open', '');
  } else {
    await expect(trigger).toHaveAttribute('aria-expanded', 'true');
  }
}

async function textRects(locator: Locator) {
  return locator.evaluate(element => {
    const range = document.createRange();
    range.selectNodeContents(element);
    return Array.from(range.getClientRects()).map(rect => ({
      left: rect.left,
      right: rect.right,
      top: rect.top,
      bottom: rect.bottom,
    }));
  });
}

async function assertCategoryHelpPlacement(category: Locator, targetId: string, help: Locator) {
  const order = await category.evaluate((row, controlledId) => {
    const children = Array.from(row.children);
    const position = (element: Element | null) => element ? children.indexOf(element) : -1;
    return {
      main: position(row.querySelector('.cost-row-main')),
      help: position(row.querySelector('.cost-help')),
      actions: position(row.querySelector('.inference-actions')),
      form: position(row.querySelector(`#${CSS.escape(controlledId)}`)),
    };
  }, targetId);
  expect(order.help).toBe(order.main + 1);
  expect(order.help).toBeGreaterThanOrEqual(0);
  if (order.actions >= 0) expect(order.help).toBeLessThan(order.actions);
  expect(order.help).toBeLessThan(order.form);

  const triggerBounds = await category.getByRole('button', { name: /^About /i }).boundingBox();
  const helpBounds = await help.boundingBox();
  if (!triggerBounds || !helpBounds) throw new Error('The category help and its trigger must have measurable positions.');
  expect(helpBounds.y).toBeGreaterThanOrEqual(triggerBounds.y + triggerBounds.height);
  expect(helpBounds.y - triggerBounds.y - triggerBounds.height).toBeLessThan(120);
}

async function assertReadableType(page: Page) {
  const sizes = await page.evaluate(() => {
    const checks = [
      { kind: 'primary', minimum: 14, selector: '.cost-name, .checkbox-label, .field-with-error label, .inference-select, .inference-entry legend, .currency-select, .calculate-button, .text-button, .add-usage, .add-consequence, .disclosure summary, .usage-help summary, .primary-result h3, input:not([type="checkbox"]), select' },
      { kind: 'supporting', minimum: 12, selector: '.costs-heading > span, .workload-note, .field-error, .cost-contribution, .cost-help, .result-status, .result-error, .primary-result p, .result-fact span, .baseline-result > span, .baseline-result p, .result-note, .disclosure-content, .inference-status, .inference-heading, .inference-currency, .labor-shared-rate, .usage-help, .calculated-amount > span, .cost-row-derived, .cost-row-source-note, .rollup-guidance, .basis-projection-note, .detail-source-actions p' },
    ];
    return checks.flatMap(({ kind, minimum, selector }) => Array.from(document.querySelectorAll(selector)).map(element => ({
      kind,
      minimum,
      selector: element.tagName.toLowerCase() + (element instanceof HTMLElement ? `.${Array.from(element.classList).join('.')}` : ''),
      size: Number.parseFloat(getComputedStyle(element).fontSize),
      text: element.textContent?.trim().slice(0, 60) ?? '',
    })));
  });
  expect(sizes.length).toBeGreaterThan(0);
  expect(sizes.filter(item => item.size < item.minimum)).toEqual([]);
}

for (const width of [1200, 390, 320]) {
  test(`category help stays beside its trigger and type stays readable at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await openMonthly(page);

    let secondHelp: Locator | undefined;
    for (const [index, categoryName] of detailedCategories.entries()) {
      const category = costGroup(page, categoryName);
      const trigger = category.getByRole('button', { name: /^About /i });
      const helpId = await trigger.getAttribute('aria-controls');
      const targetId = await category.getByRole('button', { name: 'Show details', exact: true }).getAttribute('aria-controls');
      expect(helpId).toBeTruthy();
      expect(targetId).toBeTruthy();
      if (!helpId || !targetId) throw new Error('Category help and calculation controls must name their targets.');
      const help = page.locator(`#${helpId}`);

      await expect(trigger).toHaveAttribute('aria-expanded', 'false');
      await expect(help).toBeHidden();
      await trigger.click();
      await expect(trigger).toHaveAttribute('aria-expanded', 'true');
      await expect(help).toBeVisible();
      await assertCategoryHelpPlacement(category, targetId, help);

      if (index === 1) secondHelp = help;
      await showDetails(category);
      const detail = page.locator(`#${targetId}`);
      await expect(detail).toBeVisible();
      await expect(help).toBeVisible();
      await assertCategoryHelpPlacement(category, targetId, help);
      let mountedControls = await detail.locator('input, select').count();
      expect(mountedControls).toBeGreaterThan(0);

      if (categoryName.test('Downstream consequences')) {
        await category.getByRole('button', { name: 'Add consequence', exact: true }).click();
        await expect(consequence(category, 'Consequence 2')).toBeVisible();
        await expect(help).toBeVisible();
        await assertCategoryHelpPlacement(category, targetId, help);
        mountedControls = await detail.locator('input, select').count();
      }

      await category.getByRole('button', { name: 'Hide details', exact: true }).click();
      await expect(detail).toBeHidden();
      await expect(detail.locator('input, select')).toHaveCount(mountedControls);
      await expect(help).toBeVisible();
      await assertCategoryHelpPlacement(category, targetId, help);

      await trigger.click();
      await expect(help).toBeHidden();
      await showDetails(category);
      await expect(detail).toBeVisible();
      await expect(help).toBeHidden();
      await trigger.click();
      await expect(help).toBeVisible();
      await assertCategoryHelpPlacement(category, targetId, help);
      await trigger.click();
      await expect(help).toBeHidden();
    }

    if (!secondHelp) throw new Error('At least two category help controls must be available.');
    const firstTrigger = costGroup(page, /^AI model usage$/i).getByRole('button', { name: /^About /i });
    const secondTrigger = costGroup(page, /^Finding information$/i).getByRole('button', { name: /^About /i });
    await firstTrigger.click();
    await secondTrigger.click();
    await firstTrigger.click();
    await expect(secondHelp).toBeVisible();
    await expect(secondTrigger).toHaveAttribute('aria-expanded', 'true');
    await secondTrigger.click();

    await workItems(page).fill('');
    await workItems(page).pressSequentially('-');
    await workItems(page).blur();
    await expect(workItems(page)).toHaveAttribute('aria-invalid', 'true');
    await assertReadableType(page);
  });
}

test('the production page opens with working inputs and reload restores them without a provenance banner', async ({ page }) => {
  const errors = watchBrowserErrors(page);
  const response = await page.goto('/taskonomics/');
  expect(response?.status()).toBe(200);
  await expect(page).toHaveTitle(/Taskonomics/);
  await expect(page.getByRole('heading', { level: 1, name: 'Taskonomics' })).toBeVisible();
  await expect(page.getByText(/100 reports.*95 accepted.*8 manual hours per report/i)).toHaveCount(0);
  await expect(page.getByText(/^Illustrative example/)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Start blank' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Restore example' })).toHaveCount(0);
  await expect(page.locator('.example-actions')).not.toContainText('↗');
  await expect(page.getByRole('radio', { name: 'Per task', exact: true })).toBeChecked();
  await expect(page.getByRole('spinbutton', { name: 'Tasks per month', exact: true })).toHaveCount(0);
  await expect(page.getByRole('spinbutton', { name: 'Acceptance (%)', exact: true })).toHaveValue('95');
  await expect(result(page, 'Cost per task')).toHaveText('$80.00');
  await expect(result(page, 'Cost per accepted task')).toHaveText('$84.21');
  await expect(result(page, 'Manual labor baseline per accepted task')).toHaveText('$400.00');
  await expect(page.getByLabel('Measurement period', { exact: true })).toHaveCount(0);

  await page.getByRole('spinbutton', { name: 'Acceptance (%)', exact: true }).fill('90');
  await expect(result(page, 'Cost per accepted task')).toHaveText('$88.89');
  await page.reload();
  await expect(page.getByRole('radio', { name: 'Per task', exact: true })).toBeChecked();
  await expect(page.getByRole('spinbutton', { name: 'Tasks per month', exact: true })).toHaveCount(0);
  await expect(page.getByRole('spinbutton', { name: 'Acceptance (%)', exact: true })).toHaveValue('95');
  await expect(result(page, 'Cost per task')).toHaveText('$80.00');
  await expect(result(page, 'Cost per accepted task')).toHaveText('$84.21');
  expect(errors).toEqual([]);
});

test('retyping a projected 29% keeps the 29 observed acceptances as volume changes', async ({ page }) => {
  const errors = watchBrowserErrors(page);
  await openMonthly(page);
  await acceptedOutcomes(page).fill('29');
  await selectMode(page, 'Per task');
  const acceptance = page.getByRole('spinbutton', { name: 'Acceptance (%)', exact: true });
  await expect(acceptance).toHaveValue('29');
  await expect(result(page, 'Acceptance')).toHaveText('29%');
  await acceptance.press('ControlOrMeta+a');
  await acceptance.pressSequentially('2');
  await expect(result(page, 'Cost per accepted task')).toHaveText('$4,000.00');
  await acceptance.pressSequentially('9');
  await selectMode(page, 'Monthly');
  const accepted = page.getByRole('spinbutton', { name: 'Accepted tasks per month', exact: true });
  await workItems(page).fill('200');
  await expect(accepted).toHaveValue('29');
  await expect(result(page, 'Monthly cost')).toHaveText('$8,450.00');
  await expect(result(page, 'Cost per accepted task')).toHaveText('$291.38');
  await selectMode(page, 'Per task');
  await expect(acceptance).toHaveValue('14.5');
  await acceptance.fill('30');
  await selectMode(page, 'Monthly');
  const expected = page.getByRole('spinbutton', { name: 'Expected accepted tasks/month', exact: true });
  await expect(expected).toHaveValue('60');
  await workItems(page).fill('300');
  await expect(expected).toHaveValue('90');
  expect(errors).toEqual([]);
});

test('retyping a projected expected count keeps the authored rate as volume changes', async ({ page }) => {
  await page.goto('/taskonomics/');
  await page.getByRole('spinbutton', { name: 'Acceptance (%)', exact: true }).fill('29');
  await selectMode(page, 'Monthly');
  const projected = page.getByRole('spinbutton', { name: 'Expected accepted tasks/month', exact: true });
  await expect(projected).toHaveValue('29');
  await projected.press('ControlOrMeta+a');
  await projected.pressSequentially('29');
  await page.keyboard.press('Tab');
  await expect(projected).toHaveValue('29');

  await workItems(page).fill('200');
  await expect(projected).toHaveValue('58');
  await expect(result(page, 'Cost per accepted task')).toHaveText('$145.69');
  await projected.fill('40');
  const actual = page.getByRole('spinbutton', { name: 'Accepted tasks per month', exact: true });
  await expect(actual).toHaveValue('40');
  await workItems(page).fill('300');
  await expect(actual).toHaveValue('40');
});

test('editing and fresh or restored estimates retain their actions without a provenance banner', async ({ page }) => {
  const errors = watchBrowserErrors(page);
  await openMonthly(page);
  await expect(result(page, 'Cost per accepted task')).toHaveText('$84.21');

  await acceptedOutcomes(page).fill('90');
  await expect(result(page, 'Cost per accepted task')).toHaveText('$88.89');
  await expect(page.getByText(/^Your estimate(?: · edited example)?$/)).toHaveCount(0);
  await expect(page.getByText(/100 reports.*95 accepted.*8 manual hours per report/i)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Restore example' })).toBeVisible();
  const automatedChecks = costGroup(page, /automated checks/i).getByRole('checkbox', { name: /doesn.t apply/i });
  await automatedChecks.focus();
  await automatedChecks.press('Space');
  await expect(automatedChecks).toBeChecked();
  await expect(result(page, 'Monthly cost')).toHaveText('$7,900.00');
  await expect(result(page, 'Cost per accepted task')).toHaveText('$87.78');
  await automatedChecks.press('Space');
  await expect(automatedChecks).not.toBeChecked();
  await expect(result(page, 'Monthly cost')).toHaveText('$8,000.00');
  await acceptedOutcomes(page).fill('0');
  await expect(result(page, 'Monthly cost')).toHaveText('$8,000.00');
  await expect(result(page, 'Accepted tasks')).toHaveText('0');
  await expect(page.getByRole('region', { name: 'Results', exact: true }).getByText(/No accepted tasks/)).toHaveCount(1);
  await expect(result(page, 'Cost per accepted task')).toHaveText('—');
  await acceptedOutcomes(page).fill('95');
  await expect(result(page, 'Cost per accepted task')).toHaveText('$84.21');

  await page.getByLabel(/^Currency$/i).selectOption('CAD');
  await automatedChecks.check();
  await startBlankMonthly(page);
  await expect(page.getByRole('button', { name: 'Restore example' })).toBeVisible();
  await expect(page.getByLabel(/^Currency$/i)).toHaveValue('CAD');
  await expect(workItems(page)).toHaveValue('');
  await expect(acceptedOutcomes(page)).toHaveValue('');
  for (const category of categories) {
    await expect(manualTotal(page, category)).toHaveValue('');
    await expect(costGroup(page, category).getByRole('checkbox', { name: /doesn.t apply/i })).not.toBeChecked();
  }
  await expect(result(page, 'Manual labor baseline per accepted task')).toHaveCount(0);
  await expect(page.getByText(/incomplete/i).first()).toBeVisible();
  await expect(result(page, 'Cost per accepted task')).not.toContainText(/\d|NaN|Infinity/);
  await expect(page.getByRole('alert')).toHaveCount(0);
  await manualComparison(page).click();
  await expect(page.getByRole('spinbutton', { name: /hourly labor cost/i })).toHaveValue('');
  await expect(page.getByRole('spinbutton', { name: /manual hours per accepted task/i })).toHaveValue('');
  await manualComparison(page).click();
  await expect(page.getByRole('spinbutton', { name: /hourly labor cost/i })).toHaveCount(0);

  const malformedCount = workItems(page);
  await malformedCount.pressSequentially('-');
  await malformedCount.blur();
  await assertAttachedFieldError(page, malformedCount);
  await restoreExampleMonthly(page);
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(page.getByLabel(/^Currency$/i)).toHaveValue('CAD');
  await expect(workItems(page)).toHaveValue('100');
  await expect(acceptedOutcomes(page)).toHaveValue('95');
  await expect(result(page, 'Monthly cost')).toHaveText('CA$8,000.00');
  await expect(result(page, 'Cost per accepted task')).toHaveText('CA$84.21');
  await expect(result(page, 'Manual labor baseline per accepted task')).toHaveText('CA$400.00');
  expect(errors).toEqual([]);
});

test('help and secondary action hit areas stay at least 40px and separate at 320px', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 900 });
  await openMonthly(page);
  await startBlankMonthly(page);

  const targets = page.locator('.help-button:visible, .text-button:visible, .calculate-button:visible, .add-usage:visible');
  const boxes = await targets.evaluateAll(elements => elements.map(element => {
    const { x, y, width, height } = element.getBoundingClientRect();
    return { x, y, width, height };
  }));
  expect(boxes.length).toBeGreaterThan(0);
  for (const box of boxes) {
    expect(box.width).toBeGreaterThanOrEqual(40);
    expect(box.height).toBeGreaterThanOrEqual(40);
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(320);
  }
  for (let first = 0; first < boxes.length; first += 1) {
    for (let second = first + 1; second < boxes.length; second += 1) {
      const a = boxes[first];
      const b = boxes[second];
      if (!a || !b) throw new Error('Every visible action must have measurable geometry.');
      const overlapX = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
      const overlapY = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
      expect(overlapX > 0 && overlapY > 0).toBe(false);
    }
  }
});

test('counts and costs reject alphabetic typing and paste while retaining fractional money precision', async ({ page, context }) => {
  const errors = watchBrowserErrors(page);
  await openMonthly(page);
  const siteOrigin = new URL(page.url()).origin;
  await startBlankMonthly(page);
  const items = workItems(page);
  await items.focus();
  await items.pressSequentially('abc');
  await expect(items).toHaveValue('');
  await items.pressSequentially('-');
  await expect(items).toHaveValue('');
  await items.blur();
  await assertAttachedFieldError(page, items);
  await expect(result(page, 'Cost per accepted task')).not.toContainText(/\d|NaN|Infinity/);
  await items.fill('2');
  await expect(items).not.toHaveAttribute('aria-invalid', 'true');
  await items.fill('');
  await expect(items).not.toHaveAttribute('aria-invalid', 'true');
  await items.pressSequentially('-');
  await items.blur();
  await assertAttachedFieldError(page, items);
  await items.press('Backspace');
  await expect(items).not.toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByRole('alert')).toHaveCount(0);
  await items.pressSequentially('-');
  await items.blur();
  await assertAttachedFieldError(page, items);
  await startBlankMonthly(page);
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(items).toHaveValue('');
  await expect(items).not.toHaveAttribute('aria-invalid', 'true');

  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: siteOrigin });
  await page.evaluate(async () => navigator.clipboard.writeText('letters'));
  await items.press('ControlOrMeta+V');
  await expect(items).toHaveValue('');
  await page.evaluate(async () => navigator.clipboard.writeText('2'));
  await items.press('ControlOrMeta+V');
  await expect(items).toHaveValue('2');

  await items.fill('2');
  await acceptedOutcomes(page).fill('2');
  const firstCost = manualTotal(page, categories[0]);
  await firstCost.pressSequentially('1e');
  await expect(firstCost).toHaveValue('');
  await firstCost.blur();
  await assertAttachedFieldError(page, firstCost);
  await expect(result(page, 'Cost per accepted task')).not.toContainText(/\d|NaN|Infinity/);
  await firstCost.fill('1e999');
  await firstCost.blur();
  await assertAttachedFieldError(page, firstCost);
  await expect(result(page, 'Cost per accepted task')).not.toContainText(/\d|NaN|Infinity/);
  await firstCost.fill('0.004');
  await expect(firstCost).not.toHaveAttribute('aria-invalid', 'true');
  await firstCost.focus();
  await firstCost.fill('');
  await firstCost.pressSequentially('abc');
  await expect(firstCost).toHaveValue('');
  await page.evaluate(async () => navigator.clipboard.writeText('letters'));
  await firstCost.press('ControlOrMeta+V');
  await expect(firstCost).toHaveValue('');

  await page.evaluate(async () => navigator.clipboard.writeText('0.004'));
  await firstCost.press('ControlOrMeta+V');
  await expect(firstCost).toHaveValue('0.004');
  await manualTotal(page, categories[1]).fill('0.004');
  for (const category of categories.slice(2)) await manualTotal(page, category).fill('0');
  await expect(firstCost).toHaveValue('0.004');
  await expect(result(page, 'Monthly cost')).toHaveText('$0.01');

  await items.fill('2.5');
  await items.blur();
  await assertAttachedFieldError(page, items);
  await expect(result(page, 'Cost per accepted task')).not.toContainText(/\d|NaN|Infinity/);
  await items.fill('2');
  await expect(items).not.toHaveAttribute('aria-invalid', 'true');
  await expect(result(page, 'Cost per accepted task')).toHaveText('$0.004');
  expect(errors).toEqual([]);
});

test('native numeric controls preserve negative, leading-decimal, and exponent entry while typing', async ({ page }) => {
  const errors = watchBrowserErrors(page);
  await openMonthly(page);
  await startBlankMonthly(page);
  const items = workItems(page);
  const accepted = acceptedOutcomes(page);
  await items.fill('2');
  await accepted.fill('2');
  await items.fill('');
  await items.focus();
  await items.pressSequentially('-1');
  await expect.poll(async () => Number(await items.inputValue())).toBe(-1);
  await items.blur();
  await assertAttachedFieldError(page, items);
  await items.fill('2');
  await expect(items).not.toHaveAttribute('aria-invalid', 'true');

  const firstCost = manualTotal(page, categories[0]);
  await firstCost.focus();
  await firstCost.pressSequentially('.5');
  await expect.poll(async () => Number(await firstCost.inputValue())).toBe(0.5);
  for (const category of categories.slice(1)) await manualTotal(page, category).fill('0');
  await expect(result(page, 'Monthly cost')).toHaveText('$0.50');
  await expect(result(page, 'Cost per accepted task')).toHaveText('$0.25');

  const secondCost = manualTotal(page, categories[1]);
  await secondCost.fill('');
  await secondCost.focus();
  await secondCost.pressSequentially('1e3');
  await expect.poll(async () => Number(await secondCost.inputValue())).toBe(1000);
  await expect(result(page, 'Monthly cost')).toHaveText('$1,000.50');
  await expect(result(page, 'Cost per accepted task')).toHaveText('$500.25');
  expect(errors).toEqual([]);
});

for (const width of [1200, 320, 390]) {
  test(`results and field errors stay with their controls at ${width}px`, async ({ page }) => {
    const errors = watchBrowserErrors(page);
    await page.setViewportSize({ width, height: 900 });
    await openMonthly(page);
    // Compare validation layout after the bundled font has settled.
    await page.evaluate(() => document.fonts.ready);

    const results = page.getByRole('region', { name: 'Results', exact: true });
    const items = workItems(page);
    const resultBounds = await results.boundingBox();
    const itemsBounds = await items.boundingBox();
    const cvoBounds = await result(page, 'Cost per accepted task').boundingBox();
    if (!resultBounds || !itemsBounds || !cvoBounds) throw new Error('The summary and assumptions must be visible.');
    if (width >= 900) {
      const sideBySide = resultBounds.x + resultBounds.width <= itemsBounds.x
        || itemsBounds.x + itemsBounds.width <= resultBounds.x;
      const sameVerticalArea = resultBounds.y < itemsBounds.y + itemsBounds.height
        && resultBounds.y + resultBounds.height > itemsBounds.y;
      expect(sideBySide).toBe(true);
      expect(sameVerticalArea).toBe(true);
    } else {
      expect(cvoBounds.y).toBeLessThan(itemsBounds.y);
    }

    const accepted = acceptedOutcomes(page);
    const workloadHeading = page.getByRole('heading', { name: /your workload/i });
    const workloadBefore = await workloadHeading.boundingBox();
    const unrelatedBounds = await page.getByLabel(/^Currency$/i).boundingBox();
    const itemsBefore = await items.boundingBox();
    if (!workloadBefore || !unrelatedBounds || !itemsBefore) throw new Error('The workload heading and assumption controls must be visible.');
    await accepted.fill('101');
    await accepted.blur();
    const acceptedError = await assertAttachedFieldError(page, accepted);
    const acceptedBounds = await accepted.boundingBox();
    const workloadAfter = await workloadHeading.boundingBox();
    const itemsAfter = await items.boundingBox();
    const unrelatedAfter = await page.getByLabel(/^Currency$/i).boundingBox();
    if (!acceptedBounds || !workloadAfter || !itemsAfter || !unrelatedAfter) throw new Error('The invalid and neighboring fields must remain visible.');
    expect(itemsAfter.x - workloadAfter.x).toBeCloseTo(itemsBefore.x - workloadBefore.x, 0);
    expect(itemsAfter.y - workloadAfter.y).toBeCloseTo(itemsBefore.y - workloadBefore.y, 0);
    expect(unrelatedAfter.x - workloadAfter.x).toBeCloseTo(unrelatedBounds.x - workloadBefore.x, 0);
    expect(unrelatedAfter.y - workloadAfter.y).toBeCloseTo(unrelatedBounds.y - workloadBefore.y, 0);
    const errorBounds = await acceptedError.boundingBox();
    if (!errorBounds) throw new Error('The accepted-outcomes error must be visible.');
    expect(errorBounds.y).toBeGreaterThanOrEqual(acceptedBounds.y + acceptedBounds.height);
    expect(errorBounds.x).toBeGreaterThanOrEqual(acceptedBounds.x - 8);
    expect(errorBounds.x).toBeLessThan(acceptedBounds.x + acceptedBounds.width);

    await accepted.fill('95');
    await expect(accepted).not.toHaveAttribute('aria-invalid', 'true');
    await expect(acceptedError).toBeHidden();
    if (width >= 900) {
      await page.setViewportSize({ width, height: 620 });
      const downstreamCost = await useMonthlyTotal(page, categories[6]);
      await downstreamCost.scrollIntoViewIfNeeded();
      await downstreamCost.fill('200');
      await expect(result(page, 'Cost per accepted task')).toHaveText('$85.26');
      const summaryWhileEditing = await results.boundingBox();
      if (!summaryWhileEditing) throw new Error('The summary must remain visible while editing a lower cost.');
      expect(summaryWhileEditing.y).toBeGreaterThanOrEqual(0);
      expect(summaryWhileEditing.y + summaryWhileEditing.height).toBeLessThanOrEqual(620);
    }
    const dimensions = await page.locator('html').evaluate(element => ({
      content: element.scrollWidth,
      viewport: element.clientWidth,
    }));
    expect(dimensions.content).toBeLessThanOrEqual(dimensions.viewport);
    expect(errors).toEqual([]);
  });
}

test('the 320px iframe layout fits a 305px content area beside a permanent scrollbar', async ({ page }) => {
  const errors = watchBrowserErrors(page);
  await page.setViewportSize({ width: 320, height: 844 });
  await openMonthly(page);
  await page.evaluate(() => {
    const stylesheet = Array.from(document.styleSheets).find(candidate => (
      candidate.href && new URL(candidate.href).origin === window.location.origin
    ));
    if (!stylesheet) throw new Error('The same-origin application stylesheet must be available.');
    stylesheet.insertRule('html { scrollbar-gutter: stable; }', 0);
  });
  for (const category of categories) await useMonthlyTotal(page, category);

  const dimensions = await page.evaluate(() => ({
    viewport: window.innerWidth,
    usable: document.querySelector('main')?.getBoundingClientRect().width ?? 0,
    document: document.documentElement.scrollWidth,
  }));
  expect(dimensions).toEqual({ viewport: 320, usable: 305, document: 305 });
  await expect(result(page, 'Cost per accepted task')).toHaveText('$84.21');
  const cvoLines = await result(page, 'Cost per accepted task').evaluate(element => {
    const range = document.createRange();
    range.selectNodeContents(element);
    return range.getClientRects().length;
  });
  expect(cvoLines).toBe(1);

  const visibleTextBounds = await page.locator('main').evaluate(root => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const bounds: Array<{ text: string; left: number; right: number }> = [];
    let node = walker.nextNode();
    while (node) {
      const text = node.textContent?.trim() ?? '';
      const parent = node.parentElement;
      if (text && parent && !parent.closest('[hidden]')) {
        const range = document.createRange();
        range.selectNodeContents(node);
        for (const rect of range.getClientRects()) {
          if (rect.width > 0 && rect.height > 0) bounds.push({ text, left: rect.left, right: rect.right });
        }
      }
      node = walker.nextNode();
    }
    return bounds;
  });
  expect(visibleTextBounds.length).toBeGreaterThan(0);
  expect(visibleTextBounds.filter(rect => rect.left < 0 || rect.right > dimensions.usable)).toEqual([]);

  const controls = [
    workItems(page),
    acceptedOutcomes(page),
    page.getByLabel('Currency', { exact: true }),
    ...categories.map(category => manualTotal(page, category)),
  ];
  for (const control of controls) {
    const box = await control.boundingBox();
    if (!box) throw new Error('Every numeric control must remain visible beside the scrollbar.');
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(dimensions.usable);
  }
  expect(errors).toEqual([]);
});

for (const width of [320, 390, 1200]) {
  test(`a large finite manual baseline stays readable without overflow at ${width}px`, async ({ page }) => {
    const errors = watchBrowserErrors(page);
    await page.setViewportSize({ width, height: 844 });
    await openMonthly(page);
    if (width === 320) {
      await page.evaluate(() => {
        const stylesheet = Array.from(document.styleSheets).find(candidate => (
          candidate.href && new URL(candidate.href).origin === window.location.origin
        ));
        if (!stylesheet) throw new Error('The same-origin application stylesheet must be available.');
        stylesheet.insertRule('html { scrollbar-gutter: stable; }', 0);
      });
    }

    await manualComparison(page).click();
    await page.getByRole('spinbutton', { name: /hourly labor cost/i }).fill('1e25');
    await page.getByRole('spinbutton', { name: /manual hours per accepted task/i }).fill('1e25');
    const results = page.getByRole('region', { name: 'Results', exact: true });
    const baseline = result(page, 'Manual labor baseline per accepted task');
    await expect(baseline).toContainText(/\.00/);
    const baselineBounds = await baseline.boundingBox();
    if (!baselineBounds) throw new Error('The calculated manual baseline must remain visible.');
    const resultRects = await textRects(baseline);
    expect(resultRects.length).toBeGreaterThan(1);
    for (const rect of resultRects) {
      expect(rect.left).toBeGreaterThanOrEqual(baselineBounds.x - 1);
      expect(rect.right).toBeLessThanOrEqual(baselineBounds.x + baselineBounds.width + 1);
      expect(rect.left).toBeGreaterThanOrEqual(0);
      expect(rect.right).toBeLessThanOrEqual(width);
    }

    const baselineLabel = results.getByText('Manual comparison', { exact: true });
    const labelBounds = await baselineLabel.boundingBox();
    if (!labelBounds) throw new Error('The manual baseline label must remain visible.');
    if (width < 900) {
      expect(labelBounds.x + labelBounds.width).toBeLessThanOrEqual(baselineBounds.x);
      for (const rect of resultRects) expect(rect.right).toBeCloseTo(baselineBounds.x + baselineBounds.width, 0);
    } else {
      expect(baselineBounds.y).toBeGreaterThanOrEqual(labelBounds.y + labelBounds.height);
      for (const rect of resultRects) expect(rect.left).toBeCloseTo(baselineBounds.x, 0);
      const formula = results.getByText(/hours ×/i);
      const formulaBounds = await formula.boundingBox();
      if (!formulaBounds) throw new Error('The operating-cost comparison explanation must remain visible.');
      const formulaRects = await textRects(formula);
      for (const rect of formulaRects) {
        expect(rect.left).toBeGreaterThanOrEqual(formulaBounds.x - 1);
        expect(rect.right).toBeLessThanOrEqual(formulaBounds.x + formulaBounds.width + 1);
        expect(rect.right).toBeLessThanOrEqual(width);
      }
    }

    const metrics = await page.evaluate(() => ({
      viewport: window.innerWidth,
      content: document.querySelector('main')?.getBoundingClientRect().width ?? 0,
      document: document.documentElement.scrollWidth,
    }));
    expect(metrics.document).toBeLessThanOrEqual(metrics.viewport);
    expect(metrics.content).toBeLessThanOrEqual(metrics.viewport);
    expect(resultRects.filter(rect => rect.right > metrics.content)).toEqual([]);
    expect(errors).toEqual([]);
  });
}

for (const width of [390, 320]) {
  test(`known-subtotal contribution text stays readable inside cost rows at ${width}px`, async ({ page }) => {
    const errors = watchBrowserErrors(page);
    await page.setViewportSize({ width, height: 900 });
    await openMonthly(page);
    const humanCost = await useMonthlyTotal(page, /human work/i);
    await humanCost.fill('');
    await humanCost.blur();
    await expect(result(page, 'Known subtotal')).toHaveText('$3,000.00');
    const longContribution = costGroup(page, /corrections/i).getByLabel(/contribution$/i);
    await expect(longContribution).toHaveText(/known subtotal/i);

    for (const category of categories) {
      const caption = costGroup(page, category).getByLabel(/contribution$/i);
      const captionBounds = await caption.boundingBox();
      if (!captionBounds) throw new Error('Every cost contribution must remain visible.');
      const textBounds = await caption.evaluate(element => {
        const range = document.createRange();
        range.selectNodeContents(element);
        return Array.from(range.getClientRects()).map(rect => ({
          left: rect.left,
          right: rect.right,
          top: rect.top,
          bottom: rect.bottom,
        }));
      });
      expect(textBounds.length).toBeGreaterThan(0);
      for (const rect of textBounds) {
        expect(rect.left).toBeGreaterThanOrEqual(captionBounds.x - 1);
        expect(rect.right).toBeLessThanOrEqual(captionBounds.x + captionBounds.width + 1);
        expect(rect.left).toBeGreaterThanOrEqual(0);
        expect(rect.right).toBeLessThanOrEqual(width);
      }
    }
    const dimensions = await page.locator('html').evaluate(element => ({
      content: element.scrollWidth,
      viewport: element.clientWidth,
    }));
    expect(dimensions.content).toBeLessThanOrEqual(dimensions.viewport);
    expect(errors).toEqual([]);
  });
}

test('cost and optional baseline errors are announced beside the field after blur and clear after correction', async ({ page }) => {
  const errors = watchBrowserErrors(page);
  await openMonthly(page);

  const humanCost = await useMonthlyTotal(page, /human work/i);
  await humanCost.fill('-1');
  await expect(humanCost).not.toHaveAttribute('aria-invalid', 'true');
  await humanCost.blur();
  const costError = await assertAttachedFieldError(page, humanCost);
  await humanCost.fill('5000');
  await expect(humanCost).not.toHaveAttribute('aria-invalid', 'true');
  await expect(costError).toBeHidden();
  const correctionCost = await useMonthlyTotal(page, /corrections/i);
  await correctionCost.fill('2000');

  const comparison = manualComparison(page);
  await assertDisclosureOpensByKeyboard(comparison);
  const rate = page.getByRole('spinbutton', { name: /hourly labor cost/i });
  await rate.fill('-1');
  await expect(rate).not.toHaveAttribute('aria-invalid', 'true');
  await rate.blur();
  const baselineError = await assertAttachedFieldError(page, rate);
  await expect(result(page, 'Cost per accepted task')).toHaveText('$84.21');
  await rate.fill('50');
  await expect(rate).not.toHaveAttribute('aria-invalid', 'true');
  await expect(baselineError).toBeHidden();
  expect(errors).toEqual([]);
});

test('help and methodology disclosures work from the keyboard, and help is available by touch', async ({ page }) => {
  const errors = watchBrowserErrors(page);
  await openMonthly(page);
  const actions = costGroup(page, categories[2]);
  const help = actions.getByRole('button', { name: /^About /i });
  await assertDisclosureOpensByKeyboard(help);

  const methodology = page.getByRole('button', { name: /methodology|how.*(?:calculate|work)|formula/i });
  await assertDisclosureOpensByKeyboard(methodology);
  expect(errors).toEqual([]);
});

test.describe('touch interaction', () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  test('a cost definition can be opened with a touch target', async ({ page }) => {
    const errors = watchBrowserErrors(page);
    await openMonthly(page);
    const help = costGroup(page, categories[2]).getByRole('button', { name: /^About /i });
    await help.tap();
    const tagName = await help.evaluate(element => element.tagName.toLowerCase());
    if (tagName === 'summary') await expect(help.locator('xpath=..')).toHaveAttribute('open', '');
    else await expect(help).toHaveAttribute('aria-expanded', 'true');
    expect(errors).toEqual([]);
  });
});

for (const width of [320, 390]) {
  test(`a long monetary result remains readable without horizontal overflow at ${width}px`, async ({ page }) => {
    const errors = watchBrowserErrors(page);
    await page.setViewportSize({ width, height: 900 });
    await openMonthly(page);
    await startBlankMonthly(page);
    await workItems(page).fill('1');
    await acceptedOutcomes(page).fill('1');
    await manualTotal(page, categories[0]).fill('1234567890123.45');
    for (const category of categories.slice(1)) await manualTotal(page, category).fill('0');
    await expect(result(page, 'Monthly cost')).toHaveText('$1,234,567,890,123.45');
    await expect(result(page, 'Cost per accepted task')).toHaveText('$1,234,567,890,123.45');
    const dimensions = await page.locator('html').evaluate(element => ({
      content: element.scrollWidth,
      viewport: element.clientWidth,
    }));
    expect(dimensions.content).toBeLessThanOrEqual(dimensions.viewport);
    expect(errors).toEqual([]);
  });
}

test('numeric changes do not trigger network requests and fonts load from the site origin', async ({ page }) => {
  const requests: string[] = [];
  page.on('request', request => requests.push(`${request.resourceType()} ${request.url()}`));
  await openMonthly(page);
  await page.waitForLoadState('networkidle');
  await page.evaluate(async () => { await document.fonts.ready; });
  const siteOrigin = new URL(page.url()).origin;
  const initialRequests = requests.length;
  await acceptedOutcomes(page).fill('90');
  await (await useMonthlyTotal(page, categories[0])).fill('250.75');
  await page.getByRole('group', { name: categories[3] }).getByRole('checkbox', { name: /doesn.t apply/i }).check();
  await expect(result(page, 'Cost per accepted task')).toHaveText('$88.34');
  await page.waitForLoadState('networkidle');
  expect(requests.slice(initialRequests)).toEqual([]);
  expect(requests.every(request => {
    const url = request.slice(request.indexOf(' ') + 1);
    return url.startsWith('data:') || url.startsWith('blob:') || new URL(url).origin === siteOrigin;
  })).toBe(true);
});

test.describe('detailed inference', () => {
  function model(page: Page) {
    return costGroup(page, /^AI model usage$/i);
  }

  function usage(page: Page) {
    return model(page).getByRole('group', { name: /^Usage(?: entry)? 1$/i });
  }

  function quantity(page: Page, name: string | RegExp) {
    return usage(page).getByRole('spinbutton', { name, exact: true });
  }

  async function open(page: Page) {
    await openMonthly(page);
    await model(page).getByRole('button', { name: /^Show details$/i }).click();
  }

  for (const width of [1200, 320]) {
    test('Bedrock catalog: native controls and currency recovery at ' + width + 'px', async ({ page }, info) => {
      const errors = watchBrowserErrors(page);
      await page.setViewportSize({ width, height: 844 });
      await open(page);
      if (width === 320) await reserveScrollbarSpace(page);
      await page.evaluate(() => document.fonts.ready);
      const requests: string[] = [];
      page.on('request', request => requests.push(request.url()));
      const picker = usage(page).getByRole('combobox', { name: 'Model', exact: true });
      await expect(picker).toBeVisible();
      await picker.selectOption({ label: 'Nova 2 Lite' });
      await usage(page).getByRole('combobox', { name: 'Pricing option', exact: true }).selectOption({ label: 'Global' });
      await usage(page).getByRole('checkbox', { name: 'Include cache reads', exact: true }).check();
      const cached = quantity(page, 'Cache-read tokens per call');
      await cached.fill('1000');
      const quote = usage(page).getByRole('status', { name: 'Cache-read price', exact: true });
      await expect(quote).toHaveText(/\$0\.0750*\s*(?:per|\/)\s*1M tokens/i);
      await expect(model(page).getByLabel('Cost per month', { exact: true })).toHaveText('$46.44');
      await usage(page).locator('summary').filter({ hasText: /^Pricing details$/ }).press('Enter');
      await expect(usage(page).getByText(/global\.amazon\.nova-2-lite-v1:0/)).toBeVisible();

      await cached.fill('');
      await cached.pressSequentially('e');
      await cached.blur();
      await assertAttachedFieldError(page, cached);
      await expect(result(page, 'Cost per accepted task')).toHaveText('—');
      await page.getByRole('radio', { name: 'Per task', exact: true }).check();
      await expect(picker).toBeHidden();
      await page.getByRole('radio', { name: 'Monthly', exact: true }).check();
      expect(await cached.evaluate(element => (element as HTMLInputElement).validity.badInput)).toBe(true);
      await cached.fill('1000');
      await expect(model(page).getByLabel('Cost per month', { exact: true })).toHaveText('$46.44');

      const currency = page.getByRole('combobox', { name: 'Currency', exact: true });
      await currency.selectOption('EUR');
      await expect(usage(page).getByRole('alert')).toHaveText(/USD.*EUR|EUR.*USD/i);
      await expect(quote).toHaveText(/\$0\.0750*\s*(?:per|\/)\s*1M tokens/i);
      await expect(result(page, 'Known subtotal')).toHaveText('€7,800.00');
      await expect(result(page, 'Cost per accepted task')).toHaveText('—');
      const dimensions = await page.evaluate(() => ({
        usable: document.querySelector('main')?.getBoundingClientRect().width ?? 0,
        document: document.documentElement.scrollWidth,
      }));
      if (width === 320) expect(dimensions.usable).toBe(305);
      expect(dimensions.document).toBeLessThanOrEqual(dimensions.usable);
      for (const control of await usage(page).locator('input[type="number"]:visible, select:visible').all()) {
        const box = await control.boundingBox();
        if (!box) throw new Error('Bedrock controls must be rendered.');
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(dimensions.usable);
        expect(await control.evaluate(element => parseFloat(getComputedStyle(element).fontSize))).toBeGreaterThanOrEqual(14);
      }
      for (const rect of await textRects(quote)) {
        expect(rect.left).toBeGreaterThanOrEqual(0);
        expect(rect.right).toBeLessThanOrEqual(dimensions.usable);
      }
      await page.screenshot({ path: info.outputPath('bedrock-currency-' + width + '.png'), fullPage: true });
      await picker.selectOption({ label: 'Other' });
      await expect(quantity(page, 'Uncached input tokens per call')).toHaveValue('20000');
      await expect(quantity(page, 'Uncached input price')).toHaveValue('');
      await expect(quantity(page, 'Output price')).toHaveValue('');
      await expect(quantity(page, 'Cache-read price')).toHaveValue('');
      await quantity(page, 'Uncached input price').fill('1');
      await quantity(page, 'Output price').fill('3');
      await quantity(page, 'Cache-read price').fill('0.1');
      await assertCurrencyPrefixSpacing(quantity(page, 'Uncached input price'));
      await expect(result(page, 'Monthly cost')).toHaveText('€7,887.75');
      await expect(result(page, 'Cost per accepted task')).toHaveText('€83.03');
      expect(requests).toEqual([]);
      expect(errors).toEqual([]);
    });
  }

  test('a monthly total deliberately replaces detailed model usage', async ({ page }) => {
    const errors = watchBrowserErrors(page);
    await openMonthly(page);
    const trigger = model(page).getByRole('button', { name: /^Show details$/i });
    await trigger.click();
    await expect(quantity(page, 'Calls per task')).toHaveValue('25');
    await expect(model(page).getByLabel('Cost per month', { exact: true })).toHaveText('$200.00');
    await expect(result(page, 'Monthly cost')).toHaveText('$8,000.00');
    const total = await useMonthlyTotal(page, /^AI model usage$/i);
    await expect(total).toHaveValue('200');
    await total.fill('123');
    await expect(result(page, 'Monthly cost')).toHaveText('$7,923.00');
    await expect(result(page, 'Cost per accepted task')).toHaveText('$83.40');
    await expect(model(page).getByRole('group', { name: /^Usage 1$/i })).toHaveCount(0);
    await expect(total).toHaveValue('123');
    expect(errors).toEqual([]);
  });

  test('measured totals, separate cache charges and billing units work without input-driven requests', async ({ page }) => {
    const errors = watchBrowserErrors(page);
    const requests: string[] = [];
    page.on('request', request => requests.push(request.url()));
    await open(page);
    await page.waitForLoadState('networkidle');
    const loadedRequests = requests.length;
    await usage(page).getByRole('combobox', { name: 'Token quantities', exact: true }).selectOption({ label: 'Measured totals' });
    await usage(page).getByRole('combobox', { name: 'Usage basis', exact: true }).selectOption({ label: 'Monthly total' });
    await expect(quantity(page, /^Total uncached input tokens per month$/i)).toHaveValue('50000000');
    await expect(quantity(page, /^Total output tokens per month$/i)).toHaveValue('12500000');
    await usage(page).getByRole('checkbox', { name: 'Include cache reads', exact: true }).check();
    await usage(page).getByRole('checkbox', { name: 'Include cache writes', exact: true }).check();
    await quantity(page, /^Total cache-read tokens per month$/i).fill('25000000');
    await quantity(page, /^Total cache-write tokens per month$/i).fill('10000000');
    await usage(page).getByRole('combobox', { name: 'Uncached input price unit', exact: true }).selectOption({ label: 'per 1K tokens' });
    await quantity(page, 'Uncached input price').fill('0.002');
    await usage(page).getByRole('combobox', { name: 'Cache-read price unit', exact: true }).selectOption({ label: 'per token' });
    await quantity(page, 'Cache-read price').fill('0.0000002');
    await usage(page).getByRole('combobox', { name: 'Cache-write price unit', exact: true }).selectOption({ label: 'per 1K tokens' });
    await quantity(page, 'Cache-write price').fill('0.0025');
    await workItems(page).fill('200');
    await expect(model(page).getByLabel('Cost per month', { exact: true })).toHaveText('$230.00');
    await expect(result(page, 'Monthly cost')).toHaveText('$8,280.00');
    await expect(result(page, 'Cost per accepted task')).toHaveText('$87.16');
    await page.waitForLoadState('networkidle');
    expect(requests.slice(loadedRequests)).toEqual([]);
    expect(errors).toEqual([]);
  });

  for (const { kind, label } of [
    { kind: 'measured tokens', label: 'Total uncached input tokens' },
    { kind: 'reranking', label: 'Search units' },
  ]) {
    test('keeps unfinished native text in its own usage basis for ' + kind, async ({ page }) => {
      await open(page);
      if (kind === 'reranking') {
        await usage(page).getByRole('combobox', { name: 'Model', exact: true }).selectOption({ label: 'Cohere Rerank 3.5' });
      } else {
        await usage(page).getByRole('combobox', { name: 'Token quantities', exact: true }).selectOption({ label: 'Measured totals' });
      }
      const basis = usage(page).getByRole('combobox', { name: 'Usage basis', exact: true });
      await basis.selectOption({ label: 'Monthly total' });
      const monthly = quantity(page, label + ' per month');
      const task = quantity(page, label + ' per task');
      await monthly.fill('');
      await monthly.pressSequentially('2e');
      await monthly.blur();
      await assertAttachedFieldError(page, monthly);

      await basis.selectOption({ label: 'Per task' });
      await expect(task).toHaveValue('');
      await expect(task).toHaveAccessibleDescription(/correct the monthly total/i);
      expect(await task.evaluate(input => (input as HTMLInputElement).validity.badInput)).toBe(false);
      await basis.selectOption({ label: 'Monthly total' });
      expect(await monthly.evaluate(input => (input as HTMLInputElement).validity.badInput)).toBe(true);
      await basis.selectOption({ label: 'Per task' });
      await task.pressSequentially('2');
      await task.blur();
      await expect(task).toHaveValue('2');
      await expect(task).not.toHaveAttribute('aria-invalid', 'true');
      await basis.selectOption({ label: 'Monthly total' });
      await expect(monthly).toHaveValue('200');
      await expect(monthly).toHaveAccessibleDescription(/projected from per task/i);
    });
  }

  test('clears replaced native model text when a projection has no task count', async ({ page }) => {
    await open(page);
    const tasks = page.getByRole('spinbutton', { name: 'Tasks per month', exact: true });
    await tasks.fill('');
    const basis = usage(page).getByRole('combobox', { name: 'Call basis', exact: true });
    const task = quantity(page, 'Calls per task');
    const monthly = quantity(page, 'Calls per month');
    await task.fill('');
    await task.pressSequentially('2e');
    await task.blur();
    await assertAttachedFieldError(page, task);
    await basis.selectOption({ label: 'Total calls per month' });
    await monthly.fill('27');
    await monthly.blur();
    await basis.selectOption({ label: 'Per task' });
    await expect(task).toHaveValue('');
    expect(await task.evaluate(input => (input as HTMLInputElement).validity.badInput)).toBe(false);
    await task.pressSequentially('2');
    await task.blur();
    await expect(task).toHaveValue('2');
    await tasks.fill('100');
    await basis.selectOption({ label: 'Total calls per month' });
    await expect(monthly).toHaveValue('200');
  });

  test('native decimal entry, paste and malformed drafts survive collapse and recover without coercion', async ({ page, context }) => {
    const errors = watchBrowserErrors(page);
    await open(page);
    const price = quantity(page, 'Uncached input price');
    await expect(price).toHaveAttribute('type', 'number');
    await expect(price).toHaveAttribute('inputmode', 'decimal');
    await expect(price).toHaveAttribute('step', 'any');
    await price.fill('');
    await price.pressSequentially('abc');
    await expect(price).toHaveValue('');
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(page.url()).origin });
    await page.evaluate(async () => navigator.clipboard.writeText('letters'));
    await price.press('ControlOrMeta+V');
    await expect(price).toHaveValue('');
    await page.evaluate(async () => navigator.clipboard.writeText('0.004'));
    await price.press('ControlOrMeta+V');
    await expect(price).toHaveValue('0.004');
    await price.fill('');
    await price.pressSequentially('-');
    await price.blur();
    await assertAttachedFieldError(page, price);
    await expect(result(page, 'Cost per accepted task')).not.toContainText(/\d|NaN|Infinity/);
    await model(page).getByRole('button', { name: 'Hide details', exact: true }).click();
    await expect(model(page).getByText('Needs correction', { exact: true })).toBeVisible();
    await model(page).getByRole('button', { name: 'Show details', exact: true }).press('Enter');
    expect(await price.evaluate(element => (element as HTMLInputElement).validity.badInput)).toBe(true);
    await price.press('Backspace');
    await expect(price).not.toHaveAttribute('aria-invalid', 'true');
    await price.pressSequentially('.5');
    expect(Number(await price.inputValue())).toBe(0.5);
    await expect(result(page, 'Monthly cost')).toHaveText('$7,925.00');
    await expect(result(page, 'Cost per accepted task')).toHaveText('$83.42');
    await quantity(page, 'Calls per task').fill('');
    await quantity(page, 'Calls per task').pressSequentially('1.5');
    await expect(quantity(page, 'Calls per task')).toHaveValue('1.5');
    await quantity(page, 'Calls per task').fill('25');
    await price.fill('2');
    await usage(page).getByRole('combobox', { name: 'Token quantities', exact: true }).selectOption({ label: 'Measured totals' });
    await usage(page).getByRole('combobox', { name: 'Usage basis', exact: true }).selectOption({ label: 'Monthly total' });
    const monthlyTokens = quantity(page, /^Total uncached input tokens per month$/i);
    await expect(monthlyTokens).toHaveAttribute('step', '1');
    await monthlyTokens.fill('1.5');
    await monthlyTokens.blur();
    await assertAttachedFieldError(page, monthlyTokens);
    await monthlyTokens.fill('50000000');
    await expect(result(page, 'Cost per accepted task')).toHaveText('$84.21');
    const monthlyTotal = await useMonthlyTotal(page, /^AI model usage$/i);
    await expect(monthlyTotal).toHaveValue('200');
    await monthlyTotal.fill('');
    await monthlyTotal.pressSequentially('-');
    await monthlyTotal.blur();
    await assertAttachedFieldError(page, monthlyTotal);
    await expect(model(page).getByRole('group', { name: /^Usage 1$/i })).toHaveCount(0);
    await startBlankMonthly(page);
    await restoreExampleMonthly(page);
    await model(page).getByRole('button', { name: /^Show details$/i }).click();
    await expect(quantity(page, 'Uncached input price')).toHaveValue('2');
    expect(await quantity(page, 'Uncached input price').evaluate(element => (element as HTMLInputElement).validity.badInput)).toBe(false);
    await expect(result(page, 'Cost per accepted task')).toHaveText('$84.21');
    expect(errors).toEqual([]);
  });

  for (const width of [1200, 390, 320]) {
    test('the expanded form and field-local errors fit the approved layout at ' + width + 'px', async ({ page }) => {
      const errors = watchBrowserErrors(page);
      await page.setViewportSize({ width, height: 844 });
      await open(page);
      if (width === 320) await reserveScrollbarSpace(page);
      const price = quantity(page, 'Uncached input price');
      await price.fill('-1');
      await price.blur();
      const error = await assertAttachedFieldError(page, price);
      const fieldBox = await price.boundingBox();
      const errorBox = await error.boundingBox();
      if (!fieldBox || !errorBox) throw new Error('The price and its error must be rendered.');
      expect(errorBox.x).toBeGreaterThanOrEqual(fieldBox.x - 1);
      expect(errorBox.x + errorBox.width).toBeLessThanOrEqual(fieldBox.x + fieldBox.width + 1);
      await price.fill('2');
      await expect(error).toBeHidden();
      await usage(page).getByRole('checkbox', { name: 'Include cache writes', exact: true }).check();
      await quantity(page, 'Cache-write tokens per call').fill('4000');
      await quantity(page, 'Cache-write price').fill('2.5');
      await expect(result(page, 'Monthly cost')).toHaveText('$8,025.00');
      await price.fill('10000000000');
      await expect(model(page).getByLabel('Cost per month', { exact: true })).toHaveText('$500,000,000,125.00');
      await expect(result(page, 'Monthly cost')).toHaveText('$500,000,007,925.00');
      const dimensions = await page.evaluate(() => ({
        usable: document.querySelector('main')?.getBoundingClientRect().width ?? 0,
        document: document.documentElement.scrollWidth,
      }));
      expect(dimensions.document).toBeLessThanOrEqual(dimensions.usable);
      for (const control of await model(page).locator('input:visible, select:visible, button:visible').all()) {
        const box = await control.boundingBox();
        if (!box) throw new Error('Expanded inference controls must remain visible.');
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(dimensions.usable);
      }
      for (const rect of await textRects(model(page).getByLabel('Cost per month', { exact: true }))) {
        expect(rect.left).toBeGreaterThanOrEqual(0);
        expect(rect.right).toBeLessThanOrEqual(dimensions.usable);
      }
      expect(errors).toEqual([]);
    });
  }

  test.describe('touch interaction', () => {
    test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

    test('the calculator can be opened and collapsed by touch', async ({ page }) => {
      await openMonthly(page);
      await model(page).getByRole('button', { name: /^Show details$/i }).tap();
      await expect(quantity(page, 'Calls per task')).toBeVisible();
      await expect(result(page, 'Cost per accepted task')).toHaveText('$84.21');
      await model(page).getByRole('button', { name: 'Hide details', exact: true }).tap();
      await expect(quantity(page, 'Calls per task')).toBeHidden();
      await expect(model(page).getByRole('button', { name: 'Show details', exact: true })).toBeVisible();
    });
  });
});

async function addAwsService(category: Locator, label: string) {
  await showDetails(category, false);
  const chooser = category.locator('summary').filter({ hasText: /^Use AWS services$/ });
  await expect(chooser).toBeVisible();
  if (await chooser.locator('xpath=..').getAttribute('open') === null) await assertDisclosureOpensByKeyboard(chooser);
  const picker = category.getByRole('combobox', { name: 'AWS service', exact: true });
  await expect(picker.getByRole('option', { name: label, exact: true })).toHaveCount(1);
  await picker.selectOption({ label });
  await category.getByRole('button', { name: 'Add AWS service', exact: true }).click();
  return category.getByRole('group', { name: label, exact: true });
}

test('configured Guardrails rejects unsupported policy counts and recovers after correction', async ({ page }) => {
  await openMonthly(page);
  const guardrails = await addAwsService(serviceGroup(page, 'Automated checks'), 'Bedrock Guardrails');
  await guardrails.getByRole('combobox', { name: 'Check direction', exact: true }).selectOption({ label: 'Output' });
  await guardrails.getByRole('combobox', { name: 'Usage basis', exact: true }).selectOption({ label: 'Monthly total' });
  await guardrails.getByRole('checkbox', { name: 'Automated Reasoning', exact: true }).check();
  await guardrails.getByRole('spinbutton', { name: 'Checks per month', exact: true }).fill('100000');
  await guardrails.getByRole('spinbutton', { name: 'Automated Reasoning characters per check', exact: true }).fill('1001');
  const policies = guardrails.getByRole('spinbutton', { name: 'Automated Reasoning policies per check', exact: true });
  for (const count of ['0', '3']) {
    await policies.fill(count);
    await policies.blur();
    await expect(policies).toHaveAccessibleDescription('Enter 1 or 2 policies per check.');
    await expect(result(page, 'Cost per accepted task')).toHaveText('—');
  }
  await policies.fill('2');
  await expect(policies).not.toHaveAttribute('aria-invalid', 'true');
  await expect(result(page, 'Monthly cost')).toHaveText('$8,068.00');
  await expect(result(page, 'Cost per accepted task')).toHaveText('$84.93');
});

test.describe('native editor context regressions', () => {
  async function startNativeExponent(page: Page, input: Locator) {
    await input.fill('');
    await input.pressSequentially('2e');
    await input.blur();
    await expect.poll(() => input.evaluate(element => (element as HTMLInputElement).validity.badInput)).toBe(true);
    await assertAttachedFieldError(page, input);
  }

  test('known cost switches from an unfinished monthly amount to an independent per-task edit', async ({ page }) => {
    await openMonthly(page);
    const finding = serviceGroup(page, 'Finding information');
    await showDetails(finding, false);
    const known = finding.getByRole('group', { name: 'Known cost 1', exact: true });
    const basis = known.getByRole('combobox', { name: 'Cost basis', exact: true });
    await basis.selectOption({ label: 'Per month' });
    const monthly = known.getByRole('spinbutton', { name: 'Cost per month', exact: true });
    await startNativeExponent(page, monthly);

    await basis.selectOption({ label: 'Per task' });
    const perTask = known.getByRole('spinbutton', { name: 'Cost per task', exact: true });
    await expect(perTask).toHaveValue('');
    await perTask.pressSequentially('2');
    await expect(perTask).toHaveValue('2');
    await expect(result(page, 'Monthly cost')).toHaveText('$8,150.00');

    await basis.selectOption({ label: 'Per month' });
    await expect(monthly).toHaveValue('200');
    expect(await monthly.evaluate(element => (element as HTMLInputElement).validity.badInput)).toBe(false);
  });

  test('an additional-cost total switches basis without carrying its unfinished input', async ({ page }) => {
    await openMonthly(page);
    const additional = serviceGroup(page, 'Additional costs');
    const basis = additional.getByRole('combobox', { name: /basis/i });
    await basis.selectOption({ label: 'Per month' });
    const monthly = additional.getByRole('spinbutton', { name: 'Cost per month', exact: true });
    await startNativeExponent(page, monthly);

    await basis.selectOption({ label: 'Per task' });
    const perTask = additional.getByRole('spinbutton', { name: 'Cost per task', exact: true });
    await expect(perTask).toHaveValue('');
    await perTask.pressSequentially('2');
    await expect(perTask).toHaveValue('2');
    await expect(result(page, 'Monthly cost')).toHaveText('$8,200.00');

    await basis.selectOption({ label: 'Per month' });
    await expect(monthly).toHaveValue('200');
    expect(await monthly.evaluate(element => (element as HTMLInputElement).validity.badInput)).toBe(false);
  });

  test('the quick task total and monthly editor keep invalid native text in their own fields', async ({ page }) => {
    await openMonthly(page);
    const additional = serviceGroup(page, 'Additional costs');
    await additional.getByRole('combobox', { name: /basis/i }).selectOption({ label: 'Per task' });
    const monthlyEditor = additional.getByRole('spinbutton', { name: 'Cost per task', exact: true });
    await startNativeExponent(page, monthlyEditor);

    await selectMode(page, 'Per task');
    const quick = additional.getByRole('spinbutton', { name: 'Cost per task', exact: true });
    await expect(quick).toHaveValue('');
    await quick.fill('3');
    await expect(result(page, 'Cost per task')).toHaveText('$83.00');
    await selectMode(page, 'Monthly');
    await expect(monthlyEditor).toHaveValue('3');
    expect(await monthlyEditor.evaluate(element => (element as HTMLInputElement).validity.badInput)).toBe(false);

    await selectMode(page, 'Per task');
    await quick.fill('');
    await quick.pressSequentially('3e');
    await quick.blur();
    await expect.poll(() => quick.evaluate(element => (element as HTMLInputElement).validity.badInput)).toBe(true);
    await assertAttachedFieldError(page, quick);
    await selectMode(page, 'Monthly');
    await expect(monthlyEditor).toHaveValue('');
    await monthlyEditor.fill('4');
    await expect(result(page, 'Monthly cost')).toHaveText('$8,400.00');
    await selectMode(page, 'Per task');
    await expect(quick).toHaveValue('4');
    expect(await quick.evaluate(element => (element as HTMLInputElement).validity.badInput)).toBe(false);
  });

  test('a malformed edit replaces the invalid total in the other view', async ({ page }) => {
    await openMonthly(page);
    const additional = serviceGroup(page, 'Additional costs');
    const basis = additional.getByRole('combobox', { name: 'Cost basis', exact: true });
    await basis.selectOption('month');
    await startNativeExponent(page, additional.getByRole('spinbutton', { name: 'Cost per month', exact: true }));

    await selectMode(page, 'Per task');
    const taskAmount = additional.getByRole('spinbutton', { name: 'Cost per task', exact: true });
    await taskAmount.pressSequentially('e');
    await taskAmount.blur();
    await selectMode(page, 'Monthly');
    await expect(basis).toHaveValue('task');
    await expect(taskAmount).toHaveValue('');
    expect(await taskAmount.evaluate(element => (element as HTMLInputElement).validity.badInput)).toBe(false);

    await taskAmount.pressSequentially('e');
    await taskAmount.blur();
    await selectMode(page, 'Per task');
    expect(await taskAmount.evaluate(element => (element as HTMLInputElement).validity.badInput)).toBe(false);
    await taskAmount.pressSequentially('2');
    await expect(result(page, 'Cost per task')).toHaveText('$82.00');
    await selectMode(page, 'Monthly');
    await expect(taskAmount).toHaveValue('2');
    await expect(result(page, 'Monthly cost')).toHaveText('$8,200.00');
  });

  test('a malformed acceptance edit clears the buffer in the other basis', async ({ page }) => {
    await page.goto('/taskonomics/');
    const rate = page.getByRole('spinbutton', { name: 'Acceptance (%)', exact: true });
    await startNativeExponent(page, rate);
    await selectMode(page, 'Monthly');
    await page.getByRole('spinbutton', { name: 'Expected accepted tasks/month', exact: true }).pressSequentially('e');
    const count = page.getByRole('spinbutton', { name: 'Accepted tasks per month', exact: true });
    await expect(count).toBeVisible();
    expect(await count.evaluate(element => (element as HTMLInputElement).validity.badInput)).toBe(true);
    await count.blur();

    await selectMode(page, 'Per task');
    expect(await rate.evaluate(element => (element as HTMLInputElement).validity.badInput)).toBe(false);
    await rate.pressSequentially('e');
    await rate.blur();
    await selectMode(page, 'Monthly');
    const expected = page.getByRole('spinbutton', { name: 'Expected accepted tasks/month', exact: true });
    await expect(expected).toHaveValue('');
    expect(await expected.evaluate(element => (element as HTMLInputElement).validity.badInput)).toBe(false);
    await expected.fill('95');
    await expect(result(page, 'Cost per accepted task')).toHaveText('$84.21');
  });

  test('monthly Gateway usage switches to a per-task replacement cleanly', async ({ page }) => {
    await openMonthly(page);
    await page.getByRole('spinbutton', { name: 'Tasks per month', exact: true }).fill('1000000');
    const infrastructure = serviceGroup(page, 'Infrastructure');
    const gateway = await addAwsService(infrastructure, 'AgentCore Gateway');
    const basis = gateway.getByRole('combobox', { name: 'Usage basis', exact: true });
    await basis.selectOption({ label: 'Monthly total' });
    const monthly = gateway.getByRole('spinbutton', { name: 'Ordinary Gateway operations per month', exact: true });
    await startNativeExponent(page, monthly);

    await basis.selectOption({ label: 'Per task' });
    const perTask = gateway.getByRole('spinbutton', { name: 'Ordinary Gateway operations per task', exact: true });
    await expect(perTask).toHaveValue('');
    await perTask.pressSequentially('2');
    await expect(perTask).toHaveValue('2');
    await expect(infrastructure.getByLabel('Cost per month', { exact: true })).toHaveText('$1,000,410.00');

    await basis.selectOption({ label: 'Monthly total' });
    await expect(monthly).toHaveValue('2000000');
    expect(await monthly.evaluate(element => (element as HTMLInputElement).validity.badInput)).toBe(false);
  });

  test('generic measured usage stays blank when an invalid monthly total is viewed per task', async ({ page }) => {
    await openMonthly(page);
    const finding = serviceGroup(page, 'Finding information');
    await showDetails(finding, false);
    const charge = serviceCharge(finding, 1);
    const basis = charge.getByRole('combobox', { name: 'Usage basis', exact: true });
    await basis.selectOption({ label: 'Monthly total' });
    const monthly = charge.getByRole('spinbutton', { name: 'Billable quantity per month', exact: true });
    await monthly.fill('2');
    await monthly.fill('');
    await monthly.pressSequentially('2e');
    await monthly.blur();
    await expect.poll(() => monthly.evaluate(element => (element as HTMLInputElement).validity.badInput)).toBe(true);
    await assertAttachedFieldError(page, monthly);

    await basis.selectOption({ label: 'Per task' });
    const perTask = charge.getByRole('spinbutton', { name: 'Requests per task', exact: true });
    await expect(perTask).toHaveValue('');
    await expect(perTask).toHaveAttribute('aria-invalid', 'true');
    await perTask.fill('2');
    await expect(perTask).toHaveValue('2');
    await expect(finding.getByLabel('Cost per month', { exact: true })).toHaveText('$60.00');
  });

  test('generic manual price units retain their own unfinished rate and normalize the replacement', async ({ page }) => {
    await openMonthly(page);
    const finding = serviceGroup(page, 'Finding information');
    await showDetails(finding, false);
    const charge = serviceCharge(finding, 1);
    await charge.getByRole('spinbutton', { name: 'Requests per task', exact: true }).fill('2');
    const priceUnit = charge.getByRole('combobox', { name: 'Price unit', exact: true });
    await priceUnit.selectOption({ label: 'per 1M units' });
    const price = charge.getByRole('spinbutton', { name: 'Unit price', exact: true });
    await startNativeExponent(page, price);

    await priceUnit.selectOption({ label: 'per 1K units' });
    await expect(price).toHaveValue('');
    await price.pressSequentially('2');
    await expect(price).toHaveValue('2');
    await expect(finding.getByLabel('Cost per month', { exact: true })).toHaveText('$50.40');

    await priceUnit.selectOption({ label: 'per 1M units' });
    await expect(price).toHaveValue('2000');
    expect(await price.evaluate(element => (element as HTMLInputElement).validity.badInput)).toBe(false);
  });

  test('Runtime seconds switch to hours without carrying unfinished usage', async ({ page }) => {
    await openMonthly(page);
    const infrastructure = serviceGroup(page, 'Infrastructure');
    const runtime = await addAwsService(infrastructure, 'AgentCore Runtime');
    await runtime.getByRole('combobox', { name: 'Runtime pricing', exact: true }).selectOption('v2');
    const units = runtime.getByRole('combobox', { name: 'Resource time unit', exact: true });
    await units.selectOption('3600');
    const seconds = runtime.getByRole('spinbutton', { name: 'vCPU-seconds per task', exact: true });
    await startNativeExponent(page, seconds);

    await units.selectOption('1');
    const hours = runtime.getByRole('spinbutton', { name: 'vCPU-hours per task', exact: true });
    await expect(hours).toHaveValue('');
    await hours.pressSequentially('2');
    await expect(hours).toHaveValue('2');
    await runtime.getByRole('spinbutton', { name: 'Memory GB-hours per task', exact: true }).fill('0');
    await expect(infrastructure.getByLabel('Cost per month', { exact: true })).toHaveText('$525.52');

    await units.selectOption('3600');
    await expect(seconds).toHaveValue('7200');
    expect(await seconds.evaluate(element => (element as HTMLInputElement).validity.badInput)).toBe(false);
  });

  test('manual model prices switch units without carrying unfinished rate text', async ({ page }) => {
    await openMonthly(page);
    const ai = serviceGroup(page, 'AI model usage');
    await showDetails(ai, false);
    const usage = ai.getByRole('group', { name: 'Usage 1', exact: true });
    await usage.getByRole('combobox', { name: 'Model', exact: true }).selectOption({ label: 'Other' });
    const inputPriceUnit = usage.getByRole('combobox', { name: 'Uncached input price unit', exact: true });
    await inputPriceUnit.selectOption('1000000');
    const perMillion = usage.getByRole('spinbutton', { name: 'Uncached input price', exact: true });
    await startNativeExponent(page, perMillion);

    await inputPriceUnit.selectOption('1000');
    await expect(perMillion).toHaveValue('');
    await perMillion.pressSequentially('2');
    await expect(perMillion).toHaveValue('2');
    await usage.getByRole('spinbutton', { name: 'Calls per task', exact: true }).fill('1');
    await usage.getByRole('spinbutton', { name: 'Uncached input tokens per call', exact: true }).fill('1000');
    await usage.getByRole('spinbutton', { name: 'Output tokens per call', exact: true }).fill('0');
    await usage.getByRole('spinbutton', { name: 'Output price', exact: true }).fill('0');
    await expect(ai.getByLabel('Cost per month', { exact: true })).toHaveText('$200.00');

    await inputPriceUnit.selectOption('1000000');
    await expect(perMillion).toHaveValue('2000');
    expect(await perMillion.evaluate(element => (element as HTMLInputElement).validity.badInput)).toBe(false);
  });

  test('remediation amount switches from monthly to per task without carrying its unfinished text', async ({ page }) => {
    await openMonthly(page);
    const downstream = downstreamGroup(page);
    await showDetails(downstream, false);
    const item = consequence(downstream, 'Consequence 1');
    const basis = item.getByRole('combobox', { name: 'Remediation basis', exact: true });
    await basis.selectOption({ label: 'Monthly total' });
    const monthly = consequenceField(item, 'Additional remediation cost');
    await startNativeExponent(page, monthly);

    await basis.selectOption({ label: 'Per task' });
    const perTask = consequenceField(item, 'Additional remediation cost');
    await expect(perTask).toHaveValue('');
    await perTask.pressSequentially('2');
    await expect(perTask).toHaveValue('2');
    await expect(downstream.getByLabel('Cost per month', { exact: true })).toHaveText('$300.00');

    await basis.selectOption({ label: 'Monthly total' });
    await expect(monthly).toHaveValue('200');
    expect(await monthly.evaluate(element => (element as HTMLInputElement).validity.badInput)).toBe(false);
  });

  test('labor external fees switch from monthly to per task without carrying unfinished money', async ({ page }) => {
    await openMonthly(page);
    const corrections = costGroup(page, /^Corrections & fallback$/i);
    await showDetails(corrections, false);
    const rework = corrections.getByRole('group', { name: 'Rework 1', exact: true });
    await rework.getByRole('combobox', { name: 'Work type', exact: true }).selectOption({ label: 'External fee' });
    const basis = rework.getByRole('combobox', { name: 'Fee basis', exact: true });
    const monthly = rework.getByRole('spinbutton', { name: 'Fee amount per month', exact: true });
    await startNativeExponent(page, monthly);

    await basis.selectOption({ label: 'Per task' });
    const perTask = rework.getByRole('spinbutton', { name: 'Fee amount per task', exact: true });
    await expect(perTask).toHaveValue('');
    await perTask.pressSequentially('2');
    await expect(perTask).toHaveValue('2');
    await expect(corrections.getByLabel('Cost per month', { exact: true })).toHaveText('$200.00');

    await basis.selectOption({ label: 'Monthly total' });
    await expect(monthly).toHaveValue('200');
    expect(await monthly.evaluate(element => (element as HTMLInputElement).validity.badInput)).toBe(false);
  });

  test('invalid measured labor count is blank in its per-task projection and can be replaced', async ({ page }) => {
    await openMonthly(page);
    const human = costGroup(page, /^Human work$/i);
    await showDetails(human, false);
    const activity = human.getByRole('group', { name: 'Activity 1', exact: true });
    const basis = activity.getByRole('combobox', { name: 'Activity basis', exact: true });
    await basis.selectOption({ label: 'Monthly total' });
    const monthly = activity.getByRole('spinbutton', { name: 'Activities per month', exact: true });
    await monthly.fill('1.5');
    await monthly.blur();
    await assertAttachedFieldError(page, monthly);

    await basis.selectOption({ label: 'Per task' });
    const perTask = activity.getByRole('spinbutton', { name: 'Activities per task', exact: true });
    await expect(perTask).toHaveValue('');
    await expect(perTask).toHaveAttribute('aria-invalid', 'true');
    await perTask.fill('0.0150');
    await expect(perTask).toHaveValue('0.0150');
    await expect(perTask).not.toHaveAttribute('aria-invalid', 'true');
    await expect(result(page, 'Cost per accepted task')).not.toHaveText('—');
  });
});

test('an equivalent fractional Gateway rollup retains usage and inventory, while a new amount replaces both', async ({ page }) => {
  await page.goto('/taskonomics/');
  await page.getByRole('button', { name: 'Start blank', exact: true }).click();
  await selectMode(page, 'Monthly');
  const volume = page.getByRole('spinbutton', { name: 'Tasks per month', exact: true });
  await volume.fill('1000');
  await page.getByRole('spinbutton', { name: 'Expected accepted tasks/month', exact: true }).fill('800');
  const infrastructure = serviceGroup(page, 'Infrastructure');
  for (const name of ['AI model usage', 'Finding information', 'Automated checks', 'Human work', 'Corrections & fallback', 'Downstream consequences', 'Additional costs']) {
    await serviceGroup(page, name).getByRole('checkbox', { name: "Doesn't apply", exact: true }).check();
  }
  const gateway = await addAwsService(infrastructure, 'AgentCore Gateway');
  const operations = gateway.getByRole('spinbutton', { name: 'Ordinary Gateway operations per task', exact: true });
  const inventory = gateway.getByRole('spinbutton', { name: 'Indexed tools for the full month', exact: true });
  await operations.fill('2');
  await gateway.getByRole('checkbox', { name: 'Include tool indexing', exact: true }).check();
  await inventory.fill('100');
  await expect(result(page, 'Monthly cost')).toHaveText('$0.03');

  await selectMode(page, 'Per task');
  const rollup = infrastructure.getByRole('spinbutton', { name: 'Cost per task', exact: true });
  await expect(rollup).toHaveValue('0.00003');
  await rollup.press('ControlOrMeta+A');
  await rollup.press('Backspace');
  await rollup.pressSequentially('0.00003');
  await selectMode(page, 'Monthly');
  await expect(operations).toHaveValue('2');
  await expect(inventory).toHaveValue('100');
  await volume.fill('2000');
  await expect(result(page, 'Monthly cost')).toHaveText('$0.04');
  await expect(result(page, 'Cost per accepted task')).toHaveText('$0.00005');

  await selectMode(page, 'Per task');
  await rollup.fill('0.00005');
  await selectMode(page, 'Monthly');
  await expect(gateway).toHaveCount(0);
  await expect(result(page, 'Monthly cost')).toHaveText('$0.10');
});

for (const width of [1200, 320]) {
  test(`AWS helpers: native editing and disclosed prices at ${width}px`, async ({ page }, info) => {
    const errors = watchBrowserErrors(page);
    await page.setViewportSize({ width, height: 844 });
    await page.goto('/taskonomics/');
    await expect(result(page, 'Cost per accepted task')).toHaveText('$84.21');
    await expect(page.getByRole('combobox', { name: 'AWS service', exact: true })).toHaveCount(0);
    if (width === 320) await reserveScrollbarSpace(page);
    await page.evaluate(() => document.fonts.ready);
    const requests: string[] = [];
    page.on('request', request => requests.push(request.url()));

    await selectMode(page, 'Monthly');
    const infrastructure = serviceGroup(page, 'Infrastructure');
    const gateway = await addAwsService(infrastructure, 'AgentCore Gateway');
    const operations = gateway.getByRole('spinbutton', { name: 'Ordinary Gateway operations per task', exact: true });
    await gateway.getByRole('checkbox', { name: 'Include semantic tool searches', exact: true }).check();
    await gateway.getByRole('spinbutton', { name: 'Semantic tool-search calls per task', exact: true }).fill('100');
    await gateway.getByRole('checkbox', { name: 'Include tool indexing', exact: true }).check();
    await gateway.getByRole('spinbutton', { name: 'Indexed tools for the full month', exact: true }).fill('250');
    await operations.fill('2000');
    await expect(result(page, 'Monthly cost')).toHaveText('$8,001.30');
    await expect(result(page, 'Cost per accepted task')).toHaveText('$84.22');

    await operations.fill('');
    await operations.pressSequentially('e');
    await operations.blur();
    await assertAttachedFieldError(page, operations);
    await expect(result(page, 'Cost per accepted task')).toHaveText('—');
    await selectMode(page, 'Per task');
    await expect(operations).toBeHidden();
    await selectMode(page, 'Monthly');
    await infrastructure.getByRole('button', { name: 'Hide details', exact: true }).click();
    await expect(operations).toBeHidden();
    await showDetails(infrastructure, false);
    const exclude = infrastructure.getByRole('checkbox', { name: /doesn.t apply/i });
    await exclude.check();
    await expect(result(page, 'Monthly cost')).toHaveText('$7,500.00');
    await exclude.uncheck();
    if (!await operations.isVisible()) await showDetails(infrastructure, false);
    expect(await operations.evaluate(input => (input as HTMLInputElement).validity.badInput)).toBe(true);
    await assertAttachedFieldError(page, operations);
    await operations.fill('2000');
    await assertDisclosureOpensByKeyboard(gateway.locator('summary').filter({ hasText: /^Pricing details$/ }));
    const quote = gateway.getByText(/\$0\.005[^\n]*1,?000/i).first();
    await expect(quote).toBeVisible();
    const currency = page.getByRole('combobox', { name: 'Currency', exact: true });
    await currency.selectOption('EUR');
    await expect(gateway.getByRole('alert')).toHaveText(/USD.*EUR|EUR.*USD/i);
    await expect(quote).toBeVisible();
    await expect(result(page, 'Known subtotal')).toHaveText('€7,500.00');
    await currency.selectOption('USD');
    await expect(operations).toHaveValue('2000');
    await expect(result(page, 'Monthly cost')).toHaveText('$8,001.30');

    const guardrails = await addAwsService(serviceGroup(page, 'Automated checks'), 'Bedrock Guardrails');
    await guardrails.getByRole('combobox', { name: 'Guardrails API', exact: true }).selectOption({ label: 'Configured Guardrails' });
    await guardrails.getByRole('combobox', { name: 'Check direction', exact: true }).selectOption({ label: 'Output' });
    await guardrails.getByRole('combobox', { name: 'Usage basis', exact: true }).selectOption({ label: 'Monthly total' });
    await guardrails.getByRole('checkbox', { name: 'Contextual grounding', exact: true }).check();
    await guardrails.getByRole('combobox', { name: 'Text usage', exact: true }).selectOption({ label: 'Characters per check' });
    await guardrails.getByRole('spinbutton', { name: 'Checks per month', exact: true }).fill('1000');
    for (const [label, value] of [['Source', '600'], ['Query', '400'], ['Response', '1']] as const) {
      await guardrails.getByRole('spinbutton', { name: `${label} characters per check`, exact: true }).fill(value);
    }
    await expect(result(page, 'Monthly cost')).toHaveText('$8,001.50');
    await assertDisclosureOpensByKeyboard(guardrails.locator('summary').filter({ hasText: /^Pricing details$/ }));
    const usable = await page.locator('main').evaluate(main => main.getBoundingClientRect().width);
    if (width === 320) expect(usable).toBe(305);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(usable);
    for (const helper of [gateway, guardrails]) {
      for (const control of await helper.locator('input[type="number"]:visible, select:visible, summary:visible').all()) {
        const box = await control.boundingBox();
        if (!box) throw new Error('Revealed AWS controls must be rendered.');
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(usable);
        expect(await control.evaluate(element => parseFloat(getComputedStyle(element).fontSize))).toBeGreaterThanOrEqual(14);
      }
    }
    await assertReadableType(page);
    await page.screenshot({ path: info.outputPath(`aws-services-${width}.png`), fullPage: true });
    expect(requests).toEqual([]);
    expect(errors).toEqual([]);
  });
}

for (const width of [1200, 320]) {
  test(`memory and retrieval: native entries and custom model handoff at ${width}px`, async ({ page }, info) => {
    const errors = watchBrowserErrors(page);
    await page.setViewportSize({ width, height: 844 });
    await page.goto('/taskonomics/');
    await expect(result(page, 'Cost per accepted task')).toHaveText('$84.21');
    if (width === 320) await reserveScrollbarSpace(page);
    await page.evaluate(() => document.fonts.ready);
    const requests: string[] = [];
    page.on('request', request => requests.push(request.url()));

    await selectMode(page, 'Monthly');
    const finding = serviceGroup(page, 'Finding information');
    const kb = await addAwsService(finding, 'Bedrock Knowledge Base');
    const rawData = kb.getByRole('spinbutton', { name: 'Raw indexed data (GB-month)', exact: true });
    const retrieval = kb.getByRole('combobox', { name: 'Retrieval option', exact: true });
    await rawData.fill('2');
    await kb.getByRole('spinbutton', { name: 'Retrieve calls per task', exact: true }).fill('20');
    await expect(result(page, 'Monthly cost')).toHaveText('$8,012.00');
    const kbPricing = kb.locator('summary').filter({ hasText: /^Pricing details$/ });
    await assertDisclosureOpensByKeyboard(kbPricing);
    for (const inclusion of [/pars(?:er|ing)/i, /embedding/i, /rerank/i, /included/i]) {
      await expect(kbPricing.locator('xpath=..')).toContainText(inclusion);
    }
    await kbPricing.press('Enter');

    const memory = await addAwsService(finding, 'AgentCore Memory');
    const writes = memory.getByRole('spinbutton', { name: 'Events written per task', exact: true });
    await memory.getByRole('spinbutton', { name: 'Typical written event size (KB)', exact: true }).fill('8');
    await memory.getByRole('spinbutton', { name: 'Events read per task', exact: true }).fill('500');
    await memory.getByRole('spinbutton', { name: 'Typical read event size (KB)', exact: true }).fill('100');
    await writes.pressSequentially('e');
    await writes.blur();
    await assertAttachedFieldError(page, writes);
    await expect(result(page, 'Cost per accepted task')).toHaveText('—');
    await expect(result(page, 'Known subtotal')).toHaveText('$7,900.00');
    await expect(result(page, 'Monthly cost')).toHaveCount(0);
    await selectMode(page, 'Per task');
    await expect(writes).toBeHidden();
    await selectMode(page, 'Monthly');
    await showDetails(finding, false);
    expect(await writes.evaluate(input => (input as HTMLInputElement).validity.badInput)).toBe(true);
    await assertAttachedFieldError(page, writes);
    const memoryMeter = memory.getByRole('combobox', { name: 'Short-term usage', exact: true });
    await memoryMeter.selectOption({ label: 'Billed GB' });
    await expect(writes).toBeHidden();
    await memory.getByRole('spinbutton', { name: 'Billable GB written per task', exact: true }).fill('0');
    await memory.getByRole('spinbutton', { name: 'Billable GB read per task', exact: true }).fill('0');
    await expect(result(page, 'Monthly cost')).toHaveText('$8,012.00');
    await memoryMeter.selectOption({ label: 'Typical events' });
    expect(await writes.evaluate(input => (input as HTMLInputElement).validity.badInput)).toBe(true);
    await assertAttachedFieldError(page, writes);
    await writes.fill('1000');
    await expect(result(page, 'Monthly cost')).toHaveText('$8,013.84');
    const memoryPricing = memory.locator('summary').filter({ hasText: /^Pricing details$/ });
    await assertDisclosureOpensByKeyboard(memoryPricing);
    for (const explanation of [/estimat/i, /12\s*(?:KB|[–-]\s*64\s*KB)/i, /64\s*KB/i, /decimal|1,?000,?000\s*KB/i]) {
      await expect(memoryPricing.locator('xpath=..')).toContainText(explanation);
    }

    await retrieval.selectOption({ label: 'Custom agentic retrieval' });
    await expect(rawData).toHaveValue('2');
    await kb.getByRole('combobox', { name: 'Usage basis', exact: true }).selectOption({ label: 'Monthly total' });
    await kb.getByRole('spinbutton', { name: 'Underlying Retrieve calls per month', exact: true }).fill('3000');
    await expect(result(page, 'Monthly cost')).toHaveText('$8,014.84');

    const models = serviceGroup(page, 'AI model usage');
    await showDetails(models, false);
    const existingInput = models.getByRole('group', { name: 'Usage 1', exact: true })
      .getByRole('spinbutton', { name: 'Uncached input tokens per call', exact: true });
    await existingInput.fill('');
    await existingInput.pressSequentially('e');
    await existingInput.blur();
    await assertAttachedFieldError(page, existingInput);
    const addModel = kb.getByRole('button', { name: 'Add custom agentic model usage', exact: true });
    await expect(addModel).toBeHidden();
    await assertDisclosureOpensByKeyboard(kb.locator('summary').filter({ hasText: /^Separate charges$/ }));
    await addModel.press('Enter');
    const usage = models.getByRole('group', { name: 'Usage 2', exact: true });
    await expect(usage.getByRole('combobox', { name: 'Model', exact: true })).toBeFocused();
    expect(await existingInput.evaluate(input => (input as HTMLInputElement).validity.badInput)).toBe(true);
    await assertAttachedFieldError(page, existingInput);
    await existingInput.fill('20000');
    for (const [label, value] of [
      ['Calls per task', '10'], ['Uncached input tokens per call', '1000'], ['Output tokens per call', '200'],
      ['Uncached input price', '2'], ['Output price', '8'],
    ] as const) {
      await usage.getByRole('spinbutton', { name: label, exact: true }).fill(value);
    }
    await expect(result(page, 'Monthly cost')).toHaveText('$8,018.44');
    await expect(result(page, 'Cost per accepted task')).toHaveText('$84.40');
    await selectMode(page, 'Per task');
    await expect(result(page, 'Cost per accepted task')).toHaveText('$84.40');
    await selectMode(page, 'Monthly');
    await showDetails(finding, false);
    await assertDisclosureOpensByKeyboard(kbPricing);
    const usable = await page.locator('main').evaluate(main => main.getBoundingClientRect().width);
    if (width === 320) expect(usable).toBe(305);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(usable);
    for (const control of await finding.locator('input[type="number"]:visible, select:visible, summary:visible, button:visible').all()) {
      const box = await control.boundingBox();
      if (!box) throw new Error('Revealed retrieval controls must be rendered.');
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(usable);
    }
    await assertReadableType(page);
    await page.screenshot({ path: info.outputPath(`memory-and-retrieval-${width}.png`), fullPage: true });
    expect(requests).toEqual([]);
    expect(errors).toEqual([]);
  });
}

test.describe('detailed service costs', () => {
  async function openService(page: Page, name: string) {
    const category = serviceGroup(page, name);
    await showDetails(category);
    return category;
  }

  async function openAllServices(page: Page): Promise<[Locator, Locator, Locator]> {
    const [retrieval, tools, checks] = serviceGroups(page);
    for (const category of [retrieval, tools, checks]) await showDetails(category);
    return [retrieval, tools, checks];
  }

  function calculatedCost(category: Locator) {
    return category.getByLabel('Cost per month', { exact: true });
  }

  test('the three service calculators use the worked example, shared N, and deliberate total replacement', async ({ page }) => {
    const errors = watchBrowserErrors(page);
    const requests: string[] = [];
    page.on('request', request => requests.push(request.url()));
    await openMonthly(page);
    await page.waitForLoadState('networkidle');
    const loadedRequests = requests.length;

    for (const [name, copy] of [
      ['Finding information', 'Separately billed embedding models belong under AI model usage.'],
      ['Infrastructure', 'Do not add a bundled bill when its component charges are already included elsewhere.'],
      ['Automated checks', 'Human review belongs under Human work; separately billed model judges belong under AI model usage.'],
    ] as const) {
      const category = serviceGroup(page, name);
      const help = category.getByRole('button', { name: /about|help|definition/i }).first();
      await expect(help).toHaveAttribute('aria-expanded', 'false');
      const controlled = await help.getAttribute('aria-controls');
      expect(controlled).toBeTruthy();
      await help.click();
      await expect(help).toHaveAttribute('aria-expanded', 'true');
      if (!controlled) throw new Error('Service help must identify its disclosure content.');
      await expect(page.locator(`#${controlled}`)).toBeVisible();
      await expect(page.locator(`#${controlled}`)).toContainText(copy);
    }

    const retrieval = serviceGroup(page, 'Finding information');
    await expect(costGroup(page, /^AI model usage$/i).getByRole('button', { name: 'Show details', exact: true })).toBeVisible();
    for (const category of [/^Human work$/i, /^Corrections & fallback$/i]) {
      await expect(costGroup(page, category).getByRole('button', { name: 'Show details', exact: true })).toBeVisible();
    }
    await expect(downstreamGroup(page).getByRole('button', { name: /^Show details$/i })).toBeVisible();
    const categories = await openAllServices(page);
    const controls = await Promise.all(categories.map(category => category.getByRole('button', { name: 'Hide details', exact: true }).getAttribute('aria-controls')));
    expect(controls.every(Boolean)).toBe(true);
    expect(new Set(controls).size).toBe(3);
    for (const id of controls) {
      if (!id) throw new Error('Every service calculator must identify its controlled form.');
      await expect(page.locator(`#${id}`)).toBeVisible();
    }

    const retrievalCharge = serviceCharge(retrieval, 1);
    const toolsCharge = serviceCharge(serviceGroup(page, 'Infrastructure'), 1);
    const checks = serviceGroup(page, 'Automated checks');
    const checksCharge = serviceCharge(checks, 1);
    for (const charge of [retrievalCharge, toolsCharge, checksCharge]) {
      await expect(charge.getByRole('combobox', { name: 'Usage basis', exact: true }).locator('option:checked')).toHaveText('Per task');
      await expect(charge.getByRole('combobox', { name: 'Price unit', exact: true }).locator('option:checked')).toHaveText('per unit');
    }
    await expect(retrieval.getByRole('group', { name: /^Charge \d+$/ })).toHaveCount(1);
    await expect(serviceGroup(page, 'Infrastructure').getByRole('group', { name: /^Charge \d+$/ })).toHaveCount(1);
    await expect(checks.getByRole('group', { name: /^Charge \d+$/ })).toHaveCount(1);
    await expect(retrieval.getByRole('group', { name: 'Known cost 1', exact: true })).toBeVisible();
    await expect(serviceGroup(page, 'Infrastructure').getByRole('group', { name: 'Known cost 1', exact: true })).toBeVisible();
    await expect(retrievalCharge.getByRole('spinbutton', { name: 'Requests per task', exact: true })).toHaveValue('10');
    await expect(retrievalCharge.getByRole('spinbutton', { name: 'Unit price', exact: true })).toHaveValue('0.05');
    await expect(toolsCharge.getByRole('spinbutton', { name: 'Actions per task', exact: true })).toHaveValue('10');
    await expect(toolsCharge.getByRole('spinbutton', { name: 'Unit price', exact: true })).toHaveValue('0.1');
    await expect(checksCharge.getByRole('spinbutton', { name: 'Checks per task', exact: true })).toHaveValue('50');
    await expect(checksCharge.getByRole('spinbutton', { name: 'Billable units per check', exact: true })).toHaveValue('1');
    await expect(checksCharge.getByRole('spinbutton', { name: 'Unit price', exact: true })).toHaveValue('0.02');
    for (const category of [retrieval, serviceGroup(page, 'Infrastructure')]) {
      const fixedCost = category.getByRole('group', { name: 'Known cost 1', exact: true });
      await expect(fixedCost.getByRole('combobox', { name: 'Cost basis', exact: true }).locator('option:checked')).toHaveText('Per month');
      await expect(fixedCost.getByRole('spinbutton', { name: 'Cost per month', exact: true })).toHaveValue(category === retrieval ? '50' : '400');
      await fixedCost.locator('summary').filter({ hasText: 'Allocate a shared cost' }).click();
      await expect(fixedCost.getByRole('spinbutton', { name: 'Share attributable to this workload (%)', exact: true })).toHaveValue('100');
    }

    await expect(calculatedCost(retrieval)).toHaveText('$100.00');
    await expect(calculatedCost(serviceGroup(page, 'Infrastructure'))).toHaveText('$500.00');
    await expect(calculatedCost(checks)).toHaveText('$100.00');
    await expect(result(page, 'Monthly cost')).toHaveText('$8,000.00');
    await expect(result(page, 'Cost per accepted task')).toHaveText('$84.21');

    const tools = serviceGroup(page, 'Infrastructure');
    const excluded = tools.getByRole('checkbox', { name: /doesn.t apply/i });
    await excluded.check();
    await expect(calculatedCost(tools)).toHaveText('$0.00');
    await expect(toolsCharge.getByRole('spinbutton', { name: 'Actions per task', exact: true })).toBeDisabled();
    await expect(result(page, 'Monthly cost')).toHaveText('$7,500.00');
    await excluded.uncheck();
    await expect(calculatedCost(tools)).toHaveText('$500.00');
    await expect(result(page, 'Monthly cost')).toHaveText('$8,000.00');

    const checkUnit = checksCharge.getByRole('combobox', { name: 'Price unit', exact: true });
    await checkUnit.selectOption({ label: 'per 1M units' });
    await checksCharge.getByRole('spinbutton', { name: 'Unit price', exact: true }).fill('20000');
    await expect(calculatedCost(checks)).toHaveText('$100.00');
    await checkUnit.selectOption({ label: 'per unit' });
    await checksCharge.getByRole('spinbutton', { name: 'Unit price', exact: true }).fill('0.02');

    await workItems(page).fill('200');
    await expect(calculatedCost(retrieval)).toHaveText('$150.00');
    await expect(calculatedCost(serviceGroup(page, 'Infrastructure'))).toHaveText('$600.00');
    await expect(calculatedCost(checks)).toHaveText('$200.00');
    await expect(result(page, 'Monthly cost')).toHaveText('$8,450.00');
    await expect(result(page, 'Cost per accepted task')).toHaveText('$88.95');

    const inference = costGroup(page, /^AI model usage$/i);
    await inference.getByRole('button', { name: 'Show details', exact: true }).click();
    const inferenceId = await inference.getByRole('button', { name: 'Hide details', exact: true }).getAttribute('aria-controls');
    expect(inferenceId).toBeTruthy();
    expect(new Set([...controls, inferenceId]).size).toBe(4);
    await expect(inference.getByLabel('Cost per month', { exact: true })).toHaveText('$400.00');
    await expect(result(page, 'Monthly cost')).toHaveText('$8,450.00');
    await expect(result(page, 'Cost per accepted task')).toHaveText('$88.95');

    for (const category of categories) {
      const id = await category.getByRole('button', { name: 'Hide details', exact: true }).getAttribute('aria-controls');
      await category.getByRole('button', { name: 'Hide details', exact: true }).click();
      if (!id) throw new Error('A service calculator must expose its collapsed form.');
      await expect(page.locator(`#${id}`)).toBeHidden();
    }
    await expect(result(page, 'Monthly cost')).toHaveText('$8,450.00');
    await tools.getByRole('button', { name: 'Show details', exact: true }).click();
    await expect(serviceCharge(tools, 1)).toBeVisible();
    await expect(calculatedCost(tools)).toHaveText('$600.00');
    await tools.getByRole('button', { name: 'Hide details', exact: true }).click();
    const total = await useMonthlyTotal(page, /^Finding information$/i);
    await expect(total).toHaveValue('150');
    await total.fill('123');
    await expect(result(page, 'Monthly cost')).toHaveText('$8,423.00');
    await expect(result(page, 'Cost per accepted task')).toHaveText('$88.66');
    await expect(retrieval.getByRole('group', { name: /^Charge \d+$/ })).toHaveCount(0);
    await expect(total).toHaveValue('123');
    await page.waitForLoadState('networkidle');
    expect(requests.slice(loadedRequests)).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('total usage, allocated shares, native numeric errors, and basis drafts remain independent', async ({ page, context }) => {
    const errors = watchBrowserErrors(page);
    await openMonthly(page);
    const retrieval = await openService(page, 'Finding information');
    const first = serviceCharge(retrieval, 1);
    const basis = first.getByRole('combobox', { name: 'Usage basis', exact: true });
    await basis.selectOption({ label: 'Monthly total' });
    const requestsPerItem = first.getByRole('spinbutton', { name: 'Requests per task', exact: true });
    await expect(requestsPerItem).toBeHidden();
    const quantity = first.getByRole('spinbutton', { name: 'Billable quantity per month', exact: true });
    const price = first.getByRole('spinbutton', { name: 'Unit price', exact: true });
    const priceUnit = first.getByRole('combobox', { name: 'Price unit', exact: true });
    await quantity.fill('1001');
    await quantity.fill('1000');
    await priceUnit.selectOption({ label: 'per 1K units' });
    await price.fill('50');
    await expect(calculatedCost(retrieval)).toHaveText('$100.00');
    await workItems(page).fill('200');
    await expect(calculatedCost(retrieval)).toHaveText('$100.00');

    await basis.selectOption({ label: 'Per task' });
    await expect(first.getByRole('spinbutton', { name: 'Requests per task', exact: true })).toHaveValue('5');
    await expect(first.getByRole('spinbutton', { name: 'Unit price', exact: true })).toHaveValue('50');
    await expect(priceUnit.locator('option:checked')).toHaveText('per 1K units');
    await expect(calculatedCost(retrieval)).toHaveText('$100.00');
    await basis.selectOption({ label: 'Monthly total' });
    await expect(quantity).toHaveValue('1000');
    await expect(price).toHaveValue('50');
    await expect(priceUnit.locator('option:checked')).toHaveText('per 1K units');

    const fixedCost = retrieval.getByRole('group', { name: 'Known cost 1', exact: true });
    await fixedCost.locator('summary').filter({ hasText: 'Allocate a shared cost' }).click();
    const allocation = fixedCost.getByRole('spinbutton', { name: 'Share attributable to this workload (%)', exact: true });
    await expect(allocation).toHaveAttribute('type', 'number');
    await expect(allocation).toHaveAttribute('min', '0');
    await expect(allocation).toHaveAttribute('max', '100');
    await expect(allocation).toHaveAttribute('step', 'any');
    await allocation.fill('50.5');
    await expect(calculatedCost(retrieval)).toHaveText('$75.25');
    await expect(result(page, 'Monthly cost')).toHaveText('$8,375.25');
    await allocation.fill('0');
    await expect(calculatedCost(retrieval)).toHaveText('$50.00');
    await allocation.fill('100');
    await expect(calculatedCost(retrieval)).toHaveText('$100.00');
    await allocation.fill('101');
    await allocation.blur();
    await assertAttachedFieldError(page, allocation);
    await expect(result(page, 'Known subtotal')).toHaveText('$8,300.00');
    await expect(result(page, 'Cost per accepted task')).not.toContainText(/\d|NaN|Infinity/);
    await allocation.fill('100');
    await expect(result(page, 'Monthly cost')).toHaveText('$8,400.00');

    const tools = await openService(page, 'Infrastructure');
    const malformedPrice = serviceCharge(tools, 1).getByRole('spinbutton', { name: 'Unit price', exact: true });
    await expect(malformedPrice).toHaveAttribute('type', 'number');
    await expect(malformedPrice).toHaveAttribute('inputmode', 'decimal');
    await expect(malformedPrice).toHaveAttribute('step', 'any');
    const origin = new URL(page.url()).origin;
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
    await malformedPrice.fill('');
    await malformedPrice.pressSequentially('abc');
    await expect(malformedPrice).toHaveValue('');
    await page.evaluate(async () => navigator.clipboard.writeText('letters'));
    await malformedPrice.press('ControlOrMeta+V');
    await expect(malformedPrice).toHaveValue('');
    await page.evaluate(async () => navigator.clipboard.writeText('0.1'));
    await malformedPrice.press('ControlOrMeta+V');
    await expect(malformedPrice).toHaveValue('0.1');
    await malformedPrice.fill('');
    await malformedPrice.pressSequentially('1e');
    await malformedPrice.blur();
    await assertAttachedFieldError(page, malformedPrice);
    await expect(result(page, 'Known subtotal')).toHaveText('$7,800.00');
    await workItems(page).fill('100');
    const toolsForm = await tools.getByRole('button', { name: 'Hide details', exact: true }).getAttribute('aria-controls');
    await tools.getByRole('button', { name: 'Hide details', exact: true }).click();
    if (!toolsForm) throw new Error('The service details must stay mounted while collapsed.');
    await expect(page.locator(`#${toolsForm}`)).toBeHidden();
    await tools.getByRole('button', { name: 'Show details', exact: true }).press('Enter');
    expect(await malformedPrice.evaluate(element => (element as HTMLInputElement).validity.badInput)).toBe(true);
    await malformedPrice.fill('0.1');
    await expect(calculatedCost(tools)).toHaveText('$500.00');
    await expect(result(page, 'Monthly cost')).toHaveText('$8,000.00');
    expect(errors).toEqual([]);
  });

  test('fresh estimates and new charges clear drafts, and removing the first row keeps later charge identity', async ({ page }) => {
    const errors = watchBrowserErrors(page);
    await openMonthly(page);
    await startBlankMonthly(page);
    await workItems(page).fill('100');
    await acceptedOutcomes(page).fill('95');
    const categories = serviceGroups(page);
    for (const [category, service] of [
      [categories[0], serviceCategories[0]],
      [categories[1], serviceCategories[1]],
      [categories[2], serviceCategories[2]],
    ] as const) {
      await expect(category.getByRole('button', { name: 'Add items', exact: true })).toBeVisible();
      await expect(category.getByRole('button', { name: 'Use total instead', exact: true })).toHaveCount(0);
      const firstCharge = serviceCharge(category, 1);
      await expect(firstCharge).toHaveCount(0);
      await showDetails(category);
      await expect(category.getByRole('group', { name: /^Charge \d+$/ })).toHaveCount(1);
      await expect(firstCharge.getByRole('combobox', { name: 'Usage basis', exact: true }).locator('option:checked')).toHaveText('Per task');
      await expect(firstCharge.getByRole('combobox', { name: 'Price unit', exact: true }).locator('option:checked')).toHaveText('per unit');
      await expect(firstCharge.getByRole('spinbutton', { name: service.usage, exact: true })).toHaveValue('');
      await expect(firstCharge.getByRole('spinbutton', { name: 'Unit price', exact: true })).toHaveValue('');
    }
    for (const category of categories) {
      await expect(category.getByRole('button', { name: 'Use total instead', exact: true })).toBeVisible();
      await expect(category.getByRole('button', { name: 'Hide details', exact: true })).toBeVisible();
      await expect(category.getByLabel('Cost per month', { exact: true })).toHaveText('—');
    }
    const [retrieval, , checks] = categories;
    const first = serviceCharge(retrieval, 1);
    await expect(first.getByRole('spinbutton', { name: 'Requests per task', exact: true })).toHaveValue('');
    await expect(serviceCharge(checks, 1).getByRole('spinbutton', { name: 'Billable units per check', exact: true })).toHaveValue('');
    const firstBasis = first.getByRole('combobox', { name: 'Usage basis', exact: true });
    await firstBasis.selectOption({ label: 'Allocated bill' });
    await expect(first.getByRole('spinbutton', { name: 'Bill amount per month', exact: true })).toHaveValue('');
    await first.locator('summary').filter({ hasText: 'Allocate a shared cost' }).click();
    await expect(first.getByRole('spinbutton', { name: 'Share attributable to this workload (%)', exact: true })).toHaveValue('100');
    await firstBasis.selectOption({ label: 'Per task' });
    await retrieval.getByRole('button', { name: 'Add charge', exact: true }).click();
    await retrieval.getByRole('button', { name: 'Add charge', exact: true }).click();
    await expect(retrieval.getByRole('group', { name: /^Charge \d+$/ })).toHaveCount(3);
    const third = serviceCharge(retrieval, 3);
    await expect(third).toBeVisible();
    await expect(third.getByRole('combobox', { name: 'Usage basis', exact: true }).locator('option:checked')).toHaveText('Per task');
    await expect(third.getByRole('combobox', { name: 'Price unit', exact: true }).locator('option:checked')).toHaveText('per unit');
    await expect(third.getByRole('spinbutton', { name: 'Requests per task', exact: true })).toHaveValue('');
    await expect(third.getByRole('spinbutton', { name: 'Unit price', exact: true })).toHaveValue('');
    await third.getByRole('combobox', { name: 'Usage basis', exact: true }).selectOption({ label: 'Allocated bill' });
    await expect(third.getByRole('spinbutton', { name: 'Bill amount per month', exact: true })).toHaveValue('');
    await third.locator('summary').filter({ hasText: 'Allocate a shared cost' }).click();
    const thirdShare = third.getByRole('spinbutton', { name: 'Share attributable to this workload (%)', exact: true });
    await expect(thirdShare).toHaveValue('100');
    await thirdShare.fill('37.5');
    await third.getByRole('combobox', { name: 'Usage basis', exact: true }).selectOption({ label: 'Per task' });
    await third.getByRole('spinbutton', { name: 'Requests per task', exact: true }).fill('7');
    await third.getByRole('spinbutton', { name: 'Unit price', exact: true }).fill('1');
    await first.getByRole('button', { name: 'Remove charge', exact: true }).click();
    const remaining = retrieval.getByRole('group', { name: /^Charge \d+$/ });
    await expect(remaining).toHaveCount(2);
    const retained = remaining.last();
    await expect(retained.getByRole('spinbutton', { name: 'Requests per task', exact: true })).toHaveValue('7');
    await expect(retained.getByRole('spinbutton', { name: 'Unit price', exact: true })).toHaveValue('1');
    await retained.getByRole('combobox', { name: 'Usage basis', exact: true }).selectOption({ label: 'Allocated bill' });
    await expect(retained.getByRole('spinbutton', { name: 'Share attributable to this workload (%)', exact: true })).toHaveValue('37.5');
    await retained.getByRole('combobox', { name: 'Usage basis', exact: true }).selectOption({ label: 'Per task' });
    const unfinishedPrice = retained.getByRole('spinbutton', { name: 'Unit price', exact: true });
    await unfinishedPrice.fill('');
    await unfinishedPrice.pressSequentially('1e');
    await unfinishedPrice.blur();
    await assertAttachedFieldError(page, unfinishedPrice);

    await startBlankMonthly(page);
    for (const service of serviceCategories) {
      const category = serviceGroup(page, service.name);
      await expect(category.getByRole('button', { name: 'Add items', exact: true })).toBeVisible();
      await expect(category.getByRole('button', { name: 'Use total instead', exact: true })).toHaveCount(0);
      await showDetails(category);
      await expect(category.getByRole('group', { name: /^Charge \d+$/ })).toHaveCount(1);
      const resetCharge = serviceCharge(category, 1);
      await expect(resetCharge).toBeVisible();
      await expect(resetCharge.getByRole('spinbutton', { name: service.usage, exact: true })).toHaveValue('');
      await expect(resetCharge.getByRole('spinbutton', { name: 'Unit price', exact: true })).toHaveValue('');
      expect(await resetCharge.getByRole('spinbutton', { name: 'Unit price', exact: true }).evaluate(element => (element as HTMLInputElement).validity.badInput)).toBe(false);
    }
    await restoreExampleMonthly(page);
    const [exampleRetrieval, exampleTools, exampleChecks] = await openAllServices(page);
    await expect(exampleRetrieval.getByRole('group', { name: /^Charge \d+$/ })).toHaveCount(1);
    await expect(exampleTools.getByRole('group', { name: /^Charge \d+$/ })).toHaveCount(1);
    await expect(exampleChecks.getByRole('group', { name: /^Charge \d+$/ })).toHaveCount(1);
    await expect(serviceCharge(exampleRetrieval, 1).getByRole('spinbutton', { name: 'Requests per task', exact: true })).toHaveValue('10');
    await expect(serviceCharge(exampleRetrieval, 1).getByRole('spinbutton', { name: 'Unit price', exact: true })).toHaveValue('0.05');
    await expect(serviceCharge(exampleTools, 1).getByRole('spinbutton', { name: 'Actions per task', exact: true })).toHaveValue('10');
    await expect(serviceCharge(exampleTools, 1).getByRole('spinbutton', { name: 'Unit price', exact: true })).toHaveValue('0.1');
    await expect(serviceCharge(exampleChecks, 1).getByRole('spinbutton', { name: 'Checks per task', exact: true })).toHaveValue('50');
    await expect(serviceCharge(exampleChecks, 1).getByRole('spinbutton', { name: 'Billable units per check', exact: true })).toHaveValue('1');
    await expect(serviceCharge(exampleChecks, 1).getByRole('spinbutton', { name: 'Unit price', exact: true })).toHaveValue('0.02');
    for (const category of [exampleRetrieval, exampleTools]) {
      const known = category.getByRole('group', { name: 'Known cost 1', exact: true });
      await known.locator('summary').filter({ hasText: 'Allocate a shared cost' }).click();
      await expect(known.getByRole('spinbutton', { name: 'Share attributable to this workload (%)', exact: true })).toHaveValue('100');
    }
    await expect(calculatedCost(exampleRetrieval)).toHaveText('$100.00');
    await expect(calculatedCost(exampleTools)).toHaveText('$500.00');
    await expect(calculatedCost(exampleChecks)).toHaveText('$100.00');
    expect(errors).toEqual([]);
  });

  test('human and rework share rates, retain custom drafts, and support monthly total replacement', async ({ page }) => {
    const errors = watchBrowserErrors(page);
    const requests: string[] = [];
    page.on('request', request => requests.push(request.url()));
    await openMonthly(page);
    await page.waitForLoadState('networkidle');
    const loadedRequests = requests.length;
    const human = costGroup(page, /^Human work$/i);
    const rework = costGroup(page, /^Corrections(?: and manual fallback| & fallback)$/i);

    await showDetails(human);
    await rework.getByRole('button', { name: 'Show details', exact: true }).click();
    await expect(human.getByLabel('Cost per month', { exact: true })).toHaveText('$5,000.00');
    await expect(rework.getByLabel('Cost per month', { exact: true })).toHaveText('$2,000.00');
    await expect(result(page, 'Monthly cost')).toHaveText('$8,000.00');

    const humanEntry = human.getByRole('group', { name: 'Activity 1', exact: true });
    await human.getByRole('button', { name: 'Edit shared hourly rate', exact: true }).click();
    const sharedRate = page.getByRole('spinbutton', { name: /hourly labor cost/i });
    await expect(sharedRate).toHaveCount(1);
    await expect.poll(() => sharedRate.evaluate(element => document.activeElement === element)).toBe(true);
    await sharedRate.fill('60');
    await expect(human.getByLabel('Cost per month', { exact: true })).toHaveText('$6,000.00');
    await expect(rework.getByLabel('Cost per month', { exact: true })).toHaveText('$2,400.00');
    await expect(result(page, 'Monthly cost')).toHaveText('$9,400.00');
    await expect(result(page, 'Cost per accepted task')).toHaveText('$98.95');
    await expect(result(page, 'Manual labor baseline per accepted task')).toHaveText('$480.00');

    await humanEntry.getByRole('combobox', { name: 'Hourly rate', exact: true }).selectOption({ label: 'Custom rate' });
    await humanEntry.getByRole('spinbutton', { name: 'Custom hourly rate', exact: true }).fill('80');
    await expect(result(page, 'Monthly cost')).toHaveText('$11,400.00');
    await sharedRate.fill('70');
    await expect(result(page, 'Monthly cost')).toHaveText('$11,800.00');
    await expect(result(page, 'Cost per accepted task')).toHaveText('$124.21');
    await expect(result(page, 'Manual labor baseline per accepted task')).toHaveText('$560.00');
    await humanEntry.getByRole('combobox', { name: 'Hourly rate', exact: true }).selectOption({ label: 'Shared rate' });
    await expect(human.getByLabel('Cost per month', { exact: true })).toHaveText('$7,000.00');
    await humanEntry.getByRole('combobox', { name: 'Hourly rate', exact: true }).selectOption({ label: 'Custom rate' });
    await expect(humanEntry.getByRole('spinbutton', { name: 'Custom hourly rate', exact: true })).toHaveValue('80');
    await humanEntry.getByRole('combobox', { name: 'Hourly rate', exact: true }).selectOption({ label: 'Shared rate' });
    await expect(human.getByLabel('Cost per month', { exact: true })).toHaveText('$7,000.00');
    await expect(result(page, 'Monthly cost')).toHaveText('$10,800.00');

    const excluded = human.getByRole('checkbox', { name: /doesn.t apply/i });
    await excluded.check();
    await expect(humanEntry.getByRole('spinbutton', { name: 'Activities per month', exact: true })).toBeDisabled();
    await expect(result(page, 'Monthly cost')).toHaveText('$3,800.00');
    await excluded.uncheck();
    await expect(result(page, 'Monthly cost')).toHaveText('$10,800.00');
    const humanTotal = await useMonthlyTotal(page, /^Human work$/i);
    await expect(humanTotal).toHaveValue('7000');
    await humanTotal.fill('5100');
    await expect(result(page, 'Monthly cost')).toHaveText('$8,900.00');
    await expect(human.getByRole('group', { name: 'Activity 1', exact: true })).toHaveCount(0);
    await expect(humanTotal).toHaveValue('5100');

    await startBlankMonthly(page);
    await restoreExampleMonthly(page);
    for (const categoryName of categories.slice(0, 6)) {
      const detailedCategory = costGroup(page, categoryName);
      await detailedCategory.getByRole('button', { name: 'Show details', exact: true }).click();
    }
    const detailTargets = await Promise.all(categories.slice(0, 6).map(categoryName => (
      costGroup(page, categoryName).getByRole('button', { name: 'Hide details', exact: true }).getAttribute('aria-controls')
    )));
    expect(detailTargets.every(Boolean)).toBe(true);
    expect(new Set(detailTargets).size).toBe(6);
    await workItems(page).fill('200');
    await expect(result(page, 'Monthly cost')).toHaveText('$8,450.00');
    await expect(result(page, 'Cost per accepted task')).toHaveText('$88.95');
    await human.getByRole('button', { name: 'Edit shared hourly rate', exact: true }).click();
    await sharedRate.fill('60');
    await expect(result(page, 'Monthly cost')).toHaveText('$9,850.00');
    await expect(result(page, 'Cost per accepted task')).toHaveText('$103.68');
    await expect(result(page, 'Manual labor baseline per accepted task')).toHaveText('$480.00');
    await expect(downstreamGroup(page).getByRole('button', { name: /^Show details$/i })).toBeVisible();
    expect(requests).toHaveLength(loadedRequests);
    expect(errors).toEqual([]);
  });

  test('equivalent labor entries round to the same cost per accepted task', async ({ page }) => {
    await page.goto('/taskonomics/');
    await page.getByRole('button', { name: 'Start blank', exact: true }).click();
    await selectMode(page, 'Monthly');
    await workItems(page).fill('1000');
    await acceptedOutcomes(page).fill('1000');

    const human = costGroup(page, /^Human work$/i);
    for (const category of categories.filter(category => !category.test('Human work'))) {
      await costGroup(page, category).getByRole('checkbox', { name: "Doesn't apply", exact: true }).check();
    }
    await showDetails(human);
    await human.getByRole('button', { name: 'Edit shared hourly rate', exact: true }).click();
    await page.getByRole('spinbutton', { name: /hourly labor cost/i }).fill('17.30');

    const activity = (index: number) => human.getByRole('group', { name: 'Activity ' + index, exact: true });
    for (const index of [1, 2, 3]) {
      if (index > 1) await human.getByRole('button', { name: 'Add activity', exact: true }).click();
      await activity(index).getByRole('spinbutton', { name: 'Activities per task', exact: true }).fill('1');
      await activity(index).getByRole('spinbutton', { name: 'Minutes per item', exact: true }).fill('1');
    }
    await expect(result(page, 'Monthly cost')).toHaveText('$865.00');
    await expect.soft(result(page, 'Cost per accepted task')).toHaveText('$0.87');

    for (const index of [3, 2]) {
      await activity(index).getByRole('button', { name: 'Remove activity', exact: true }).click();
    }
    await activity(1).getByRole('spinbutton', { name: 'Minutes per item', exact: true }).fill('3');
    await expect(result(page, 'Monthly cost')).toHaveText('$865.00');
    await expect(result(page, 'Cost per accepted task')).toHaveText('$0.87');
  });

  test('labor rates use native typing and paste, retain unfinished buffers through rate changes, and reset cleanly', async ({ page, context }) => {
    const errors = watchBrowserErrors(page);
    await openMonthly(page);
    const origin = new URL(page.url()).origin;
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
    await startBlankMonthly(page);
    const human = costGroup(page, /^Human work$/i);
    await showDetails(human);
    const activity = human.getByRole('group', { name: 'Activity 1', exact: true });
    await activity.getByRole('combobox', { name: 'Hourly rate', exact: true }).selectOption({ label: 'Custom rate' });
    const rate = activity.getByRole('spinbutton', { name: 'Custom hourly rate', exact: true });
    await rate.focus();
    await rate.pressSequentially('abc');
    await expect(rate).toHaveValue('');
    await page.evaluate(async () => navigator.clipboard.writeText('letters'));
    await rate.press('ControlOrMeta+V');
    await expect(rate).toHaveValue('');
    await page.evaluate(async () => navigator.clipboard.writeText('0.004'));
    await rate.press('ControlOrMeta+V');
    await expect(rate).toHaveValue('0.004');

    await rate.fill('');
    await rate.focus();
    await rate.pressSequentially('1e');
    await expect.poll(() => rate.evaluate(element => (element as HTMLInputElement).validity.badInput)).toBe(true);
    await rate.blur();
    await assertAttachedFieldError(page, rate);
    await activity.getByRole('combobox', { name: 'Hourly rate', exact: true }).selectOption({ label: 'Shared rate' });
    await activity.getByRole('combobox', { name: 'Hourly rate', exact: true }).selectOption({ label: 'Custom rate' });
    await expect.poll(() => rate.evaluate(element => (element as HTMLInputElement).validity.badInput)).toBe(true);
    await rate.fill('0.004');
    await expect(rate).not.toHaveAttribute('aria-invalid', 'true');
    await expect(page.getByRole('alert')).toHaveCount(0);

    await rate.fill('');
    await rate.pressSequentially('1e');
    await expect.poll(() => rate.evaluate(element => (element as HTMLInputElement).validity.badInput)).toBe(true);
    await startBlankMonthly(page);
    await showDetails(human);
    await activity.getByRole('combobox', { name: 'Hourly rate', exact: true }).selectOption({ label: 'Custom rate' });
    const resetRate = activity.getByRole('spinbutton', { name: 'Custom hourly rate', exact: true });
    await expect(resetRate).toHaveValue('');
    await expect.poll(() => resetRate.evaluate(element => (element as HTMLInputElement).validity.badInput)).toBe(false);
    await expect(resetRate).not.toHaveAttribute('aria-invalid', 'true');

    await restoreExampleMonthly(page);
    await showDetails(human);
    await human.getByRole('button', { name: 'Edit shared hourly rate', exact: true }).click();
    const sharedRate = page.getByRole('spinbutton', { name: /hourly labor cost/i });
    await sharedRate.fill('50');
    await sharedRate.press('End');
    await sharedRate.pressSequentially('e');
    await expect.poll(() => sharedRate.evaluate(element => (element as HTMLInputElement).validity.badInput)).toBe(true);
    await sharedRate.blur();
    await assertAttachedFieldError(page, sharedRate);
    await page.getByRole('button', { name: /^Manual comparison$/i }).click();
    await expect(human.getByLabel('Cost per month', { exact: true })).toHaveText('—');
    await expect(human).toContainText('Needs correction');
    await human.getByRole('button', { name: 'Edit shared hourly rate', exact: true }).click();
    await expect.poll(() => sharedRate.evaluate(element => (element as HTMLInputElement).validity.badInput)).toBe(true);
    await sharedRate.fill('60');
    await expect(human.getByLabel('Cost per month', { exact: true })).toHaveText('$6,000.00');
    await expect(result(page, 'Monthly cost')).toHaveText('$9,400.00');
    await expect(result(page, 'Manual labor baseline per accepted task')).toHaveText('$480.00');
    expect(errors).toEqual([]);
  });

  for (const width of [1200, 390, 320]) {
    test(`human and rework fields, local errors, currency prefixes, and inherited rates fit at ${width}px`, async ({ page }) => {
      const errors = watchBrowserErrors(page);
      await page.setViewportSize({ width, height: 900 });
      await openMonthly(page);
      if (width === 320) {
        await page.evaluate(() => {
          const stylesheet = Array.from(document.styleSheets).find(candidate => (
            candidate.href && new URL(candidate.href).origin === window.location.origin
          ));
          if (!stylesheet) throw new Error('The same-origin application stylesheet must be available.');
          stylesheet.insertRule('html { scrollbar-gutter: stable; }', 0);
        });
        await expect.poll(() => page.evaluate(() => ({
          viewport: window.innerWidth,
          usable: document.querySelector('main')?.getBoundingClientRect().width ?? 0,
          document: document.documentElement.scrollWidth,
        }))).toEqual({ viewport: 320, usable: 305, document: 305 });
      }
      const human = costGroup(page, /^Human work$/i);
      const rework = costGroup(page, /^Corrections(?: and manual fallback| & fallback)$/i);
      await showDetails(human);
      await showDetails(rework);
      const activity = human.getByRole('group', { name: 'Activity 1', exact: true });
      const reworkEntry = rework.getByRole('group', { name: 'Rework 1', exact: true });
      await activity.getByRole('combobox', { name: 'Hourly rate', exact: true }).selectOption({ label: 'Custom rate' });
      const customRate = activity.getByRole('spinbutton', { name: 'Custom hourly rate', exact: true });
      await customRate.fill('-1');
      await customRate.blur();
      const error = await assertAttachedFieldError(page, customRate);
      const rateBounds = await customRate.boundingBox();
      const errorBounds = await error.boundingBox();
      if (!rateBounds || !errorBounds) throw new Error('The custom-rate error must stay with its input.');
      expect(errorBounds.y).toBeGreaterThanOrEqual(rateBounds.y + rateBounds.height);
      expect(errorBounds.x).toBeGreaterThanOrEqual(rateBounds.x - 1);
      expect(errorBounds.x + errorBounds.width).toBeLessThanOrEqual(rateBounds.x + rateBounds.width + 1);
      await customRate.fill('80');
      await expect(customRate).not.toHaveAttribute('aria-invalid', 'true');

      await reworkEntry.getByRole('combobox', { name: 'Work type', exact: true }).selectOption({ label: 'External fee' });
      const fee = reworkEntry.getByRole('spinbutton', { name: 'Fee amount per month', exact: true });
      await fee.fill('-1');
      await fee.blur();
      await assertAttachedFieldError(page, fee);
      await fee.fill('125');
      await expect(fee).not.toHaveAttribute('aria-invalid', 'true');
      for (const currency of ['USD', 'EUR']) {
        await page.getByRole('combobox', { name: 'Currency', exact: true }).selectOption(currency);
        await assertCurrencyPrefixSpacing(customRate);
        await assertCurrencyPrefixSpacing(fee);
      }

      await page.getByRole('combobox', { name: 'Currency', exact: true }).selectOption('USD');
      await activity.getByRole('combobox', { name: 'Hourly rate', exact: true }).selectOption({ label: 'Shared rate' });
      await human.getByRole('button', { name: 'Edit shared hourly rate', exact: true }).click();
      await page.getByRole('spinbutton', { name: /hourly labor cost/i }).fill('1000000000000');
      const activityGroup = human.getByRole('group', { name: 'Activity 1', exact: true });
      const inheritedRate = activityGroup.getByLabel('Shared hourly rate', { exact: true });
      await expect(inheritedRate).toBeVisible();
      await expect(inheritedRate).toContainText('$1,000,000,000,000.00');
      const rowBounds = await activityGroup.boundingBox();
      const inheritedBounds = await inheritedRate.boundingBox();
      if (!rowBounds || !inheritedBounds) throw new Error('The inherited rate and its row must remain visible.');
      expect(inheritedBounds.x).toBeGreaterThanOrEqual(rowBounds.x - 1);
      expect(inheritedBounds.x + inheritedBounds.width).toBeLessThanOrEqual(rowBounds.x + rowBounds.width + 1);
      for (const rect of await textRects(inheritedRate)) {
        expect(rect.left).toBeGreaterThanOrEqual(rowBounds.x - 1);
        expect(rect.right).toBeLessThanOrEqual(rowBounds.x + rowBounds.width + 1);
      }
      await expect(calculatedCost(human)).toHaveText('$100,000,000,000,000.00');
      const dimensions = await page.locator('html').evaluate(element => ({
        content: element.scrollWidth,
        viewport: element.clientWidth,
      }));
      expect(dimensions.content).toBeLessThanOrEqual(dimensions.viewport);
      for (const control of await page.locator('main input:visible, main select:visible, main button:visible').all()) {
        const box = await control.boundingBox();
        if (!box) throw new Error('Every visible labor control must have a layout box.');
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(width === 320 ? 305 : width);
      }
      expect(errors).toEqual([]);
    });
  }

  for (const width of [1200, 390, 320]) {
    test(`expanded service forms, attached errors, and long results fit at ${width}px`, async ({ page }) => {
      const errors = watchBrowserErrors(page);
      await page.setViewportSize({ width, height: 900 });
      await openMonthly(page);
      if (width === 320) {
        await page.evaluate(() => {
          const stylesheet = Array.from(document.styleSheets).find(candidate => (
            candidate.href && new URL(candidate.href).origin === window.location.origin
          ));
          if (!stylesheet) throw new Error('The same-origin application stylesheet must be available.');
          stylesheet.insertRule('html { scrollbar-gutter: stable; }', 0);
        });
        await expect.poll(() => page.evaluate(() => ({
          viewport: window.innerWidth,
          usable: document.querySelector('main')?.getBoundingClientRect().width ?? 0,
          document: document.documentElement.scrollWidth,
        }))).toEqual({ viewport: 320, usable: 305, document: 305 });
      }
      const categories = await openAllServices(page);
      const [retrieval, tools, checks] = categories;
      for (const currency of ['USD', 'EUR']) {
        await page.getByRole('combobox', { name: 'Currency', exact: true }).selectOption(currency);
        for (const category of categories) {
          await assertCurrencyPrefixSpacing(serviceCharge(category, 1).getByRole('spinbutton', { name: 'Unit price', exact: true }));
        }
        for (const category of [retrieval, tools]) {
          await assertCurrencyPrefixSpacing(category.getByRole('group', { name: 'Known cost 1', exact: true }).getByRole('spinbutton', { name: 'Cost per month', exact: true }));
        }
      }
      await page.getByRole('combobox', { name: 'Currency', exact: true }).selectOption('USD');
      const fixedCost = retrieval.getByRole('group', { name: 'Known cost 1', exact: true });
      await fixedCost.locator('summary').filter({ hasText: 'Allocate a shared cost' }).click();
      const share = fixedCost.getByRole('spinbutton', { name: 'Share attributable to this workload (%)', exact: true });
      await share.fill('101');
      await share.blur();
      const shareError = await assertAttachedFieldError(page, share);
      const shareBounds = await share.boundingBox();
      const errorBounds = await shareError.boundingBox();
      if (!shareBounds || !errorBounds) throw new Error('The allocation and its error must be visible.');
      expect(errorBounds.x).toBeGreaterThanOrEqual(shareBounds.x - 1);
      expect(errorBounds.x + errorBounds.width).toBeLessThanOrEqual(shareBounds.x + shareBounds.width + 1);
      await share.fill('100');

      for (const { category, service, expectedAmount } of [
        { category: retrieval, service: serviceCategories[0], expectedAmount: '$1,000,000,000,050.00' },
        { category: tools, service: serviceCategories[1], expectedAmount: '$1,000,000,000,400.00' },
        { category: checks, service: serviceCategories[2], expectedAmount: '$1,000,000,000,000.00' },
      ]) {
        const charge = serviceCharge(category, 1);
        await charge.getByRole('spinbutton', { name: service.usage, exact: true }).fill('10000000000');
        await charge.getByRole('spinbutton', { name: 'Unit price', exact: true }).fill('1');
        if (service.name === 'Automated checks') {
          await charge.getByRole('spinbutton', { name: 'Billable units per check', exact: true }).fill('1');
        }
        await expect(calculatedCost(category)).toHaveText(expectedAmount);
        const amount = category.getByLabel('Cost per month', { exact: true });
        const amountBounds = await amount.boundingBox();
        if (!amountBounds) throw new Error('Every service total must remain visible.');
        for (const rect of await textRects(amount)) {
          expect(rect.left).toBeGreaterThanOrEqual(amountBounds.x - 1);
          expect(rect.right).toBeLessThanOrEqual(amountBounds.x + amountBounds.width + 1);
        }
        for (const control of await category.locator('input:visible, select:visible, button:visible').all()) {
          const box = await control.boundingBox();
          if (!box) throw new Error('Expanded service controls must remain visible.');
          expect(box.x).toBeGreaterThanOrEqual(0);
          expect(box.x + box.width).toBeLessThanOrEqual(width === 320 ? 305 : width);
        }
      }
      await expect(result(page, 'Monthly cost')).toHaveText('$3,000,000,007,750.00');
      const dimensions = await page.locator('html').evaluate(element => ({
        content: element.scrollWidth,
        viewport: element.clientWidth,
      }));
      expect(dimensions.content).toBeLessThanOrEqual(dimensions.viewport);
      expect(errors).toEqual([]);
    });
  }

  test.describe('touch interaction', () => {
    test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

    test('service, labor and downstream calculators open and collapse by touch', async ({ page }) => {
      const errors = watchBrowserErrors(page);
      await openMonthly(page);
      for (const service of serviceCategories) {
        const category = serviceGroup(page, service.name);
        await category.getByRole('button', { name: 'Show details', exact: true }).tap();
        await expect(serviceCharge(category, 1)).toBeVisible();
        await expect(category.getByRole('button', { name: 'Hide details', exact: true })).toBeVisible();
        await category.getByRole('button', { name: 'Hide details', exact: true }).tap();
        await expect(category.getByRole('button', { name: 'Show details', exact: true })).toBeVisible();
      }
      for (const categoryName of [/^Human work$/i, /^Corrections(?: and manual fallback| & fallback)$/i]) {
        const category = costGroup(page, categoryName);
        await category.getByRole('button', { name: 'Show details', exact: true }).tap();
        await expect(category.getByRole('group', { name: /^(?:Activity|Rework) 1$/i })).toBeVisible();
        await category.getByRole('button', { name: 'Hide details', exact: true }).tap();
        await expect(category.getByRole('button', { name: 'Show details', exact: true })).toBeVisible();
      }
      const downstream = downstreamGroup(page);
      await downstream.getByRole('button', { name: 'Show details', exact: true }).tap();
      await expect(consequence(downstream, 'Consequence 1')).toBeVisible();
      await downstream.getByRole('button', { name: 'Hide details', exact: true }).tap();
      await expect(downstream.getByRole('button', { name: 'Show details', exact: true })).toBeVisible();
      await expect(result(page, 'Cost per accepted task')).toHaveText('$84.21');
      expect(errors).toEqual([]);
    });
  });
});

test.describe('detailed downstream consequences', () => {
  test('consequence details, shared workload, and all seven detailed categories work together', async ({ page }) => {
    const errors = watchBrowserErrors(page);
    const requests: string[] = [];
    page.on('request', request => requests.push(request.url()));
    await openMonthly(page);
    await page.waitForLoadState('networkidle');
    const loadedRequests = requests.length;

    const downstream = downstreamGroup(page);
    await expect(result(page, 'Monthly cost')).toHaveText('$8,000.00');
    await expect(result(page, 'Cost per accepted task')).toHaveText('$84.21');

    await showDetails(downstream);
    const first = consequence(downstream, 'Consequence 1');
    await expect(consequenceField(first, 'Actual / expected incidents')).toHaveValue('1');
    await expect(consequenceField(first, 'Incremental cost per incident')).toHaveValue('100');
    await expect(consequenceField(first, 'Additional remediation cost')).toHaveValue('0');
    await expect(downstream.getByLabel('Cost per month', { exact: true })).toHaveText('$100.00');

    const add = downstream.getByRole('button', { name: 'Add consequence', exact: true });
    await consequenceField(first, 'Actual / expected incidents').fill('2.5');
    await consequenceField(first, 'Incremental cost per incident').fill('40');
    await consequenceField(first, 'Additional remediation cost').fill('10');
    await add.click();
    const second = consequence(downstream, 'Consequence 2');
    await second.getByRole('combobox', { name: 'Incident basis', exact: true }).selectOption({ label: 'Monthly total' });
    await consequenceField(second, 'Actual / expected incidents').fill('0.25');
    await consequenceField(second, 'Incremental cost per incident').fill('200');
    await consequenceField(second, 'Additional remediation cost').fill('5');
    await expect(downstream.getByLabel('Cost per month', { exact: true })).toHaveText('$165.00');
    await expect(result(page, 'Monthly cost')).toHaveText('$8,065.00');
    await expect(result(page, 'Cost per accepted task')).toHaveText('$84.89');

    await startBlankMonthly(page);
    await restoreExampleMonthly(page);
    const detailGroups = detailedCategories.map(category => costGroup(page, category));
    for (const category of detailGroups) {
      await category.getByRole('button', { name: /^Show details$/i }).click();
    }
    const detailTargets = await Promise.all(detailGroups.map(category => (
      category.getByRole('button', { name: 'Hide details', exact: true }).getAttribute('aria-controls')
    )));
    expect(detailTargets.every(Boolean)).toBe(true);
    expect(new Set(detailTargets).size).toBe(7);
    for (const id of detailTargets) {
      if (!id) throw new Error('Every cost calculator must identify its detailed form.');
      await expect(page.locator(`#${id}`)).toBeVisible();
    }

    const effects = downstreamGroup(page);
    const exampleConsequence = consequence(effects, 'Consequence 1');
    await expect(consequenceField(exampleConsequence, 'Actual / expected incidents')).toHaveValue('1');
    await expect(consequenceField(exampleConsequence, 'Incremental cost per incident')).toHaveValue('100');
    await expect(consequenceField(exampleConsequence, 'Additional remediation cost')).toHaveValue('0');
    await workItems(page).fill('200');
    const human = costGroup(page, /^Human work$/i);
    await human.getByRole('button', { name: 'Edit shared hourly rate', exact: true }).click();
    const sharedRate = page.getByRole('spinbutton', { name: /hourly labor cost/i });
    await sharedRate.fill('60');
    await expect(effects.getByLabel('Cost per month', { exact: true })).toHaveText('$100.00');
    await expect(result(page, 'Monthly cost')).toHaveText('$9,850.00');
    await expect(result(page, 'Cost per accepted task')).toHaveText('$103.68');
    await expect(result(page, 'Manual labor baseline per accepted task')).toHaveText('$480.00');

    await consequenceField(exampleConsequence, 'Actual / expected incidents').fill('2');
    await consequenceField(exampleConsequence, 'Incremental cost per incident').fill('250');
    await consequenceField(exampleConsequence, 'Additional remediation cost').fill('25');
    await expect(effects.getByLabel('Cost per month', { exact: true })).toHaveText('$525.00');
    await expect(result(page, 'Monthly cost')).toHaveText('$10,275.00');
    await expect(result(page, 'Cost per accepted task')).toHaveText('$108.16');

    await workItems(page).fill('300');
    await expect(effects.getByLabel('Cost per month', { exact: true })).toHaveText('$525.00');
    await expect(result(page, 'Monthly cost')).toHaveText('$10,725.00');
    await expect(result(page, 'Cost per accepted task')).toHaveText('$112.89');
    await workItems(page).fill('');
    await expect(effects.getByLabel('Cost per month', { exact: true })).toHaveText('$525.00');
    await expect(result(page, 'Cost per accepted task')).not.toContainText(/\d|NaN|Infinity/);
    await workItems(page).fill('-1');
    await workItems(page).blur();
    await assertAttachedFieldError(page, workItems(page));
    await expect(effects.getByLabel('Cost per month', { exact: true })).toHaveText('$525.00');
    await workItems(page).fill('300');
    await expect(workItems(page)).not.toHaveAttribute('aria-invalid', 'true');
    await expect(result(page, 'Cost per accepted task')).toHaveText('$112.89');
    await sharedRate.fill('70');
    await expect(effects.getByLabel('Cost per month', { exact: true })).toHaveText('$525.00');
    await expect(result(page, 'Monthly cost')).toHaveText('$12,125.00');
    await expect(result(page, 'Cost per accepted task')).toHaveText('$127.63');
    await expect(result(page, 'Manual labor baseline per accepted task')).toHaveText('$560.00');
    await acceptedOutcomes(page).fill('0');
    await expect(result(page, 'Monthly cost')).toHaveText('$12,125.00');
    await expect(result(page, 'Accepted tasks')).toHaveText('0');
    await expect(page.getByRole('region', { name: 'Results', exact: true }).getByText(/No accepted tasks/)).toHaveCount(1);
    await expect(result(page, 'Cost per accepted task')).toHaveText('—');
    await acceptedOutcomes(page).fill('95');
    await expect(result(page, 'Cost per accepted task')).toHaveText('$127.63');

    await page.waitForLoadState('networkidle');
    expect(requests.slice(loadedRequests)).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('native decimal typing, paste, row removal, source changes, exclusion, and reset preserve drafts', async ({ page, context }) => {
    const errors = watchBrowserErrors(page);
    await openMonthly(page);
    const currency = page.getByLabel('Currency', { exact: true });
    await currency.selectOption('CAD');
    await startBlankMonthly(page);
    const downstream = downstreamGroup(page);
    await expect(manualTotal(page, /^Downstream consequences$/i)).toHaveValue('');
    await expect(downstream.getByRole('button', { name: /^Add items$/i })).toBeVisible();
    await expect(downstream.getByRole('checkbox', { name: /doesn.t apply/i })).not.toBeChecked();
    await expect(page.getByRole('alert')).toHaveCount(0);

    await showDetails(downstream);
    await expect(downstream.getByRole('group', { name: /^Consequence \d+$/ })).toHaveCount(1);
    let first = consequence(downstream, 'Consequence 1');
    const count = consequenceField(first, 'Actual / expected incidents');
    const unitCost = consequenceField(first, 'Incremental cost per incident');
    const fixedCost = consequenceField(first, 'Additional remediation cost');
    await expect(count).toHaveValue('');
    await expect(unitCost).toHaveValue('');
    await expect(fixedCost).toHaveValue('');
    await expect(count).toHaveAttribute('type', 'number');
    await expect(count).toHaveAttribute('min', '0');
    await expect(count).toHaveAttribute('step', 'any');
    await expect(unitCost).toHaveAttribute('step', 'any');
    await expect(fixedCost).toHaveAttribute('step', 'any');

    await workItems(page).fill('1');
    await acceptedOutcomes(page).fill('1');
    for (const category of categories.filter((_, index) => index !== 6)) await manualTotal(page, category).fill('0');
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(page.url()).origin });
    await count.focus();
    await count.pressSequentially('abc');
    await expect(count).toHaveValue('');
    await page.evaluate(async () => navigator.clipboard.writeText('letters'));
    await unitCost.press('ControlOrMeta+V');
    await expect(unitCost).toHaveValue('');
    await count.pressSequentially('2.5');
    await page.evaluate(async () => navigator.clipboard.writeText('40.5'));
    await unitCost.press('ControlOrMeta+V');
    await fixedCost.fill('0.25');
    await expect(count).toHaveValue('2.5');
    await expect(unitCost).toHaveValue('40.5');
    await expect(fixedCost).toHaveValue('0.25');
    await expect(downstream.getByLabel('Cost per month', { exact: true })).toHaveText('CA$101.50');
    await expect(result(page, 'Monthly cost')).toHaveText('CA$101.50');

    await downstream.getByRole('button', { name: 'Add consequence', exact: true }).click();
    const second = consequence(downstream, 'Consequence 2');
    const secondCount = consequenceField(second, 'Actual / expected incidents');
    await secondCount.fill('0');
    await consequenceField(second, 'Incremental cost per incident').fill('0');
    await consequenceField(second, 'Additional remediation cost').fill('25');
    await expect(downstream.getByLabel('Cost per month', { exact: true })).toHaveText('CA$126.50');
    await downstream.getByRole('button', { name: 'Add consequence', exact: true }).click();
    const blank = consequence(downstream, 'Consequence 3');
    await expect(consequenceField(blank, 'Actual / expected incidents')).toHaveValue('');
    await expect(result(page, 'Cost per accepted task')).not.toContainText(/\d|NaN|Infinity/);
    await blank.getByRole('button', { name: 'Remove consequence', exact: true }).click();
    await expect(downstream.getByLabel('Cost per month', { exact: true })).toHaveText('CA$126.50');

    await downstream.getByRole('button', { name: 'Add consequence', exact: true }).click();
    const third = consequence(downstream, 'Consequence 3');
    const thirdCount = consequenceField(third, 'Actual / expected incidents');
    const thirdUnitCost = consequenceField(third, 'Incremental cost per incident');
    const thirdFixedCost = consequenceField(third, 'Additional remediation cost');
    await thirdUnitCost.fill('5');
    await thirdFixedCost.fill('0');
    await thirdCount.pressSequentially('1e');
    await expect.poll(() => thirdCount.evaluate(element => (element as HTMLInputElement).validity.badInput)).toBe(true);
    await thirdCount.blur();
    const malformedError = await assertAttachedFieldError(page, thirdCount);
    const malformedId = await thirdCount.getAttribute('id');
    const malformedDescription = await thirdCount.getAttribute('aria-describedby');
    await downstream.getByRole('button', { name: 'Add consequence', exact: true }).click();
    const fourth = consequence(downstream, 'Consequence 4');
    const fourthCount = consequenceField(fourth, 'Actual / expected incidents');
    const fourthId = await fourthCount.getAttribute('id');
    await fourthCount.fill('0');
    await consequenceField(fourth, 'Incremental cost per incident').fill('0');
    await consequenceField(fourth, 'Additional remediation cost').fill('0');
    await downstream.getByRole('button', { name: 'Add consequence', exact: true }).click();
    const fifth = consequence(downstream, 'Consequence 5');
    await expect(downstream).toContainText('Needs correction');
    await expect(result(page, 'Cost per accepted task')).not.toContainText(/\d|NaN|Infinity/);
    await fifth.getByRole('button', { name: 'Remove consequence', exact: true }).click();
    await expect(result(page, 'Cost per accepted task')).not.toContainText(/\d|NaN|Infinity/);

    await second.getByRole('button', { name: 'Remove consequence', exact: true }).click();
    if (!malformedId || !fourthId || !malformedDescription) throw new Error('Consequence fields must have stable ids and error associations.');
    const malformedById = page.locator(`[id=${JSON.stringify(malformedId)}]`);
    const fourthById = page.locator(`[id=${JSON.stringify(fourthId)}]`);
    await expect(malformedById).toHaveAttribute('aria-describedby', malformedDescription);
    await expect(malformedError).toBeVisible();
    await expect.poll(() => malformedById.evaluate(element => (element as HTMLInputElement).validity.badInput)).toBe(true);
    await expect(fourthById).toHaveValue('0');

    await consequence(downstream, 'Consequence 1').getByRole('button', { name: 'Remove consequence', exact: true }).click();
    await expect(malformedById).toHaveAttribute('aria-describedby', malformedDescription);
    await expect(malformedError).toBeVisible();
    await expect(fourthById).toHaveValue('0');
    await expect.poll(() => malformedById.evaluate(element => (element as HTMLInputElement).validity.badInput)).toBe(true);
    const hide = downstream.getByRole('button', { name: 'Hide details', exact: true });
    const detailTarget = await hide.getAttribute('aria-controls');
    await hide.click();
    await expect.poll(() => malformedById.evaluate(element => (element as HTMLInputElement).validity.badInput)).toBe(true);
    if (!detailTarget) throw new Error('The detailed form must expose its collapse target.');
    await expect(page.locator(`#${detailTarget}`)).toBeHidden();
    await showDetails(downstream);
    await expect(malformedById).toHaveAttribute('aria-invalid', 'true');
    const excluded = downstream.getByRole('checkbox', { name: /doesn.t apply/i });
    await excluded.check();
    await expect(result(page, 'Monthly cost')).toHaveText('CA$0.00');
    await expect(malformedById).toBeDisabled();
    await excluded.uncheck();
    await expect(malformedById).toBeEnabled();
    await expect(malformedById).toHaveAttribute('aria-invalid', 'true');
    await expect.poll(() => malformedById.evaluate(element => (element as HTMLInputElement).validity.badInput)).toBe(true);
    await malformedById.fill('2');
    await expect(downstream.getByLabel('Cost per month', { exact: true })).toHaveText('CA$10.00');
    await expect(result(page, 'Monthly cost')).toHaveText('CA$10.00');
    await expect(malformedError).toBeHidden();

    const total = await useMonthlyTotal(page, /^Downstream consequences$/i);
    await expect(total).toHaveValue('10');
    await total.fill('20');
    await expect(result(page, 'Monthly cost')).toHaveText('CA$20.00');
    await expect(downstream.getByRole('group', { name: /^Consequence \d+$/ })).toHaveCount(0);
    await expect(malformedById).toHaveCount(0);
    await excluded.check();
    await expect(result(page, 'Monthly cost')).toHaveText('CA$0.00');
    await excluded.uncheck();
    await expect(result(page, 'Monthly cost')).toHaveText('CA$20.00');

    await startBlankMonthly(page);
    await expect(currency).toHaveValue('CAD');
    await expect(workItems(page)).toHaveValue('');
    await expect(acceptedOutcomes(page)).toHaveValue('');
    await expect(manualTotal(page, /^Downstream consequences$/i)).toHaveValue('');
    await expect(downstream.getByRole('checkbox', { name: /doesn.t apply/i })).not.toBeChecked();
    await expect(downstream.getByRole('button', { name: /^Add items$/i })).toBeVisible();
    await expect(page.getByRole('alert')).toHaveCount(0);
    await downstream.getByRole('button', { name: 'Add items', exact: true }).click();
    await expect(downstream.getByRole('group', { name: /^Consequence \d+$/ })).toHaveCount(1);
    first = consequence(downstream, 'Consequence 1');
    await expect(consequenceField(first, 'Actual / expected incidents')).toHaveValue('');
    await expect(consequenceField(first, 'Incremental cost per incident')).toHaveValue('');
    await expect(consequenceField(first, 'Additional remediation cost')).toHaveValue('');
    await expect(consequenceField(first, 'Actual / expected incidents')).not.toHaveAttribute('aria-invalid', 'true');
    await expect.poll(() => consequenceField(first, 'Actual / expected incidents').evaluate(element => (element as HTMLInputElement).validity.badInput)).toBe(false);
    await downstream.getByRole('button', { name: 'Hide details', exact: true }).click();
    expect(errors).toEqual([]);
  });

  for (const width of [1200, 390, 320]) {
    test(`detailed inputs, local errors, currency prefixes, and long results fit at ${width}px`, async ({ page }) => {
      const errors = watchBrowserErrors(page);
      await page.setViewportSize({ width, height: 900 });
      await openMonthly(page);
      if (width === 320) {
        await page.evaluate(() => {
          const stylesheet = Array.from(document.styleSheets).find(candidate => (
            candidate.href && new URL(candidate.href).origin === window.location.origin
          ));
          if (!stylesheet) throw new Error('The same-origin application stylesheet must be available.');
          stylesheet.insertRule('html { scrollbar-gutter: stable; }', 0);
        });
        await expect.poll(() => page.evaluate(() => ({
          viewport: window.innerWidth,
          usable: document.querySelector('main')?.getBoundingClientRect().width ?? 0,
          document: document.documentElement.scrollWidth,
        }))).toEqual({ viewport: 320, usable: 305, document: 305 });
      }

      await startBlankMonthly(page);
      await workItems(page).fill('1');
      await acceptedOutcomes(page).fill('1');
      for (const category of categories.filter((_, index) => index !== 6)) await manualTotal(page, category).fill('0');
      const downstream = downstreamGroup(page);
      await showDetails(downstream);
      const first = consequence(downstream, 'Consequence 1');
      const count = consequenceField(first, 'Actual / expected incidents');
      const unitCost = consequenceField(first, 'Incremental cost per incident');
      const fixedCost = consequenceField(first, 'Additional remediation cost');
      const usableWidth = width === 320 ? 305 : width;
      await count.fill('-1');
      await count.blur();
      const error = await assertAttachedFieldError(page, count);
      const countBounds = await count.boundingBox();
      const errorBounds = await error.boundingBox();
      if (!countBounds || !errorBounds) throw new Error('The consequence input and its error must remain visible.');
      expect(errorBounds.y).toBeGreaterThanOrEqual(countBounds.y + countBounds.height);
      expect(errorBounds.x).toBeGreaterThanOrEqual(countBounds.x - 1);
      expect(errorBounds.x + errorBounds.width).toBeLessThanOrEqual(countBounds.x + countBounds.width + 1);

      await count.fill('1');
      await unitCost.fill('12.5');
      await fixedCost.fill('-1');
      await fixedCost.blur();
      const fixedError = await assertAttachedFieldError(page, fixedCost);
      const fixedBounds = await fixedCost.boundingBox();
      const fixedErrorBounds = await fixedError.boundingBox();
      if (!fixedBounds || !fixedErrorBounds) throw new Error('The remediation error must remain with its monetary input.');
      expect(fixedErrorBounds.y).toBeGreaterThanOrEqual(fixedBounds.y + fixedBounds.height);
      expect(fixedErrorBounds.x).toBeGreaterThanOrEqual(fixedBounds.x - 1);
      expect(fixedErrorBounds.x + fixedErrorBounds.width).toBeLessThanOrEqual(fixedBounds.x + fixedBounds.width + 1);
      for (const currency of ['USD', 'CAD']) {
        await page.getByRole('combobox', { name: 'Currency', exact: true }).selectOption(currency);
        await assertCurrencyPrefixSpacing(unitCost);
        await assertCurrencyPrefixSpacing(fixedCost);
      }
      await page.getByRole('combobox', { name: 'Currency', exact: true }).selectOption('USD');

      await count.fill('1');
      await unitCost.fill('1234567890123.45');
      await fixedCost.fill('0');
      await expect(fixedCost).not.toHaveAttribute('aria-invalid', 'true');
      await expect(downstream.getByLabel('Cost per month', { exact: true })).toHaveText('$1,234,567,890,123.45');
      await expect(result(page, 'Monthly cost')).toHaveText('$1,234,567,890,123.45');
      await expect(result(page, 'Cost per accepted task')).toHaveText('$1,234,567,890,123.45');

      for (const control of await downstream.locator('input:visible, select:visible, button:visible').all()) {
        const box = await control.boundingBox();
        if (!box) throw new Error('Every detailed consequence control must remain visible.');
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(usableWidth);
      }
      for (const label of ['Cost per month', 'Monthly cost', 'Cost per accepted task']) {
        for (const rect of await textRects(label === 'Cost per month' ? downstream.getByLabel(label, { exact: true }) : result(page, label))) {
          expect(rect.left).toBeGreaterThanOrEqual(0);
          expect(rect.right).toBeLessThanOrEqual(usableWidth);
        }
      }
      const dimensions = await page.locator('html').evaluate(element => ({
        content: element.scrollWidth,
        viewport: element.clientWidth,
      }));
      expect(dimensions.content).toBeLessThanOrEqual(dimensions.viewport);
      expect(errors).toEqual([]);
    });
  }
});

test.describe('estimate insight and sharing', () => {
  test('insight, previews and native copied text use the active estimate without changing it', async ({ page, context }) => {
    const errors = watchBrowserErrors(page);
    await openMonthly(page);
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(page.url()).origin });
    const results = page.getByRole('region', { name: 'Results', exact: true });
    const mix = results.getByRole('group', { name: 'Where the cost goes', exact: true });
    await expect(mix).toContainText('87.5%');
    await expect(mix).toContainText('2.5%');
    await expect(mix).toContainText('10%');
    await expect(results.getByText('The largest cost category is Human work, at 62.5% of this estimate.')).toBeVisible();
    const disclosure = results.locator('summary').filter({ hasText: /^What if\?$/ });
    await expect(disclosure.locator('..')).not.toHaveAttribute('open');
    const copy = results.getByRole('button', { name: 'Copy estimate', exact: true });
    const clipboard = () => page.evaluate(() => navigator.clipboard.readText());
    await copy.click();
    await expect.poll(clipboard).toContain('Taskonomics');
    const original = await clipboard();
    expect(original).toMatch(/USD/);
    expect(original).toMatch(/illustrative.*example/i);
    expect(original).toMatch(/Tasks per month[^\n]*100/i);
    expect(original).toMatch(/Accepted tasks[^\n]*95/i);
    expect(original).toContain('$8,000.00');
    expect(original).toContain('$84.21');
    expect(original).toContain('$400.00');
    for (const cost of ['AI model usage', 'Finding information', 'Infrastructure', 'Automated checks', 'Human work', 'Corrections & fallback', 'Downstream consequences', 'Additional costs']) {
      expect(original).toContain(cost);
    }
    expect(original).toMatch(/same[^\n]*(?:period|window)/i);
    expect(original).not.toMatch(/hypothetical/i);

    await disclosure.press('Enter');
    await expect(results.getByRole('button', { name: 'Original', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await results.getByRole('button', { name: 'Human work −20%', exact: true }).click();
    await expect(result(page, 'Hypothetical monthly cost')).toHaveText('$7,000.00');
    await expect(result(page, 'Hypothetical cost per accepted task')).toHaveText('$73.68');
    await expect(result(page, 'Monthly cost')).toHaveText('$8,000.00');
    await expect(result(page, 'Cost per accepted task')).toHaveText('$84.21');
    const human = costGroup(page, /^Human work$/i);
    await human.getByRole('button', { name: /^Show details$/i }).click();
    await expect(human.getByLabel('Cost per month', { exact: true })).toHaveText('$5,000.00');
    await results.getByRole('button', { name: 'Model cost −50%', exact: true }).click();
    await expect(result(page, 'Hypothetical monthly cost')).toHaveText('$7,900.00');
    await expect(result(page, 'Hypothetical cost per accepted task')).toHaveText('$83.16');

    const model = costGroup(page, /^AI model usage$/i);
    await model.getByRole('button', { name: 'Show details', exact: true }).click();
    await expect(model.getByLabel('Cost per month', { exact: true })).toHaveText('$200.00');
    await model.getByRole('spinbutton', { name: 'Calls per task', exact: true }).fill('50');
    await model.getByRole('button', { name: 'Hide details', exact: true }).click();
    await expect(result(page, 'Monthly cost')).toHaveText('$8,200.00');
    await expect(result(page, 'Cost per accepted task')).toHaveText('$86.32');
    await expect(result(page, 'Hypothetical monthly cost')).toHaveText('$8,000.00');
    await expect(result(page, 'Hypothetical cost per accepted task')).toHaveText('$84.21');
    await copy.click();
    await expect.poll(clipboard).toContain('$8,200.00');
    const compared = await clipboard();
    expect(compared).toMatch(/hypothetical/i);
    expect(compared).toMatch(/AI model usage[^\n]*\$400\.00/);
    expect(compared).toContain('$86.32');
    expect(compared).toContain('$84.21');

    await model.getByRole('checkbox', { name: /doesn.t apply/i }).check();
    await expect(result(page, 'Monthly cost')).toHaveText('$7,800.00');
    await expect(result(page, 'Hypothetical monthly cost')).toHaveText('$7,800.00');
    await copy.click();
    await expect.poll(clipboard).toMatch(/AI model usage[^\n]*(?:exclud|doesn.t apply)[^\n]*\$0\.00/i);
    await restoreExampleMonthly(page);
    await expect(disclosure.locator('..')).not.toHaveAttribute('open');
    await expect(result(page, 'Hypothetical cost per accepted task')).toHaveCount(0);
    await expect(result(page, 'Cost per accepted task')).toHaveText('$84.21');
    await copy.click();
    await expect.poll(clipboard).toBe(original);
    expect(errors).toEqual([]);
  });

  test('a denied clipboard write exposes selected text for manual copy and recovers after editing', async ({ page, context }) => {
    const errors = watchBrowserErrors(page);
    await page.addInitScript(() => {
      const write = navigator.clipboard.writeText.bind(navigator.clipboard);
      let first = true;
      Object.defineProperty(navigator.clipboard, 'writeText', {
        configurable: true,
        value: (text: string) => {
          if (first) {
            first = false;
            return Promise.reject(new DOMException('Clipboard permission denied', 'NotAllowedError'));
          }
          return write(text);
        },
      });
    });
    await openMonthly(page);
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(page.url()).origin });
    // Start with different clipboard contents so manual copy must actually replace them.
    await workItems(page).press('ControlOrMeta+A');
    await workItems(page).press('ControlOrMeta+C');
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('100');
    const results = page.getByRole('region', { name: 'Results', exact: true });
    await results.getByRole('button', { name: 'Copy estimate', exact: true }).click();
    const text = results.getByRole('textbox');
    await expect(text).toBeVisible();
    await expect(text).toBeFocused();
    await expect(text).toHaveAttribute('readonly');
    const snapshot = await text.inputValue();
    expect(await text.evaluate((element: HTMLTextAreaElement) => [element.selectionStart, element.selectionEnd])).toEqual([0, snapshot.length]);
    await text.press('ControlOrMeta+C');
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(snapshot);
    await acceptedOutcomes(page).fill('90');
    await page.getByRole('combobox', { name: 'Currency', exact: true }).selectOption('CAD');
    await expect(text).toHaveCount(0);
    await results.getByRole('button', { name: 'Copy estimate', exact: true }).click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain('CA$88.89');
    const current = await page.evaluate(() => navigator.clipboard.readText());
    expect(current).toMatch(/CAD/);
    expect(current).toMatch(/Accepted tasks[^\n]*90/i);
    expect(current).toMatch(/edited.*example/i);
    expect(errors).toEqual([]);
  });

  for (const width of [1200, 390, 320]) {
    test(`expanded comparison and manual copy remain readable with reduced motion at ${width}px`, async ({ page }) => {
      const errors = watchBrowserErrors(page);
      await page.setViewportSize({ width, height: width === 1200 ? 620 : 844 });
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.addInitScript(() => {
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
      });
      await openMonthly(page);
      if (width === 320) {
        await page.evaluate(() => {
          const stylesheet = Array.from(document.styleSheets).find(candidate => (
            candidate.href && new URL(candidate.href).origin === window.location.origin
          ));
          if (!stylesheet) throw new Error('The same-origin application stylesheet must be available.');
          stylesheet.insertRule('html { scrollbar-gutter: stable; }', 0);
        });
        expect(await page.locator('main').evaluate(element => element.getBoundingClientRect().width)).toBe(305);
      }
      const results = page.getByRole('region', { name: 'Results', exact: true });
      const disclosure = results.locator('summary').filter({ hasText: /^What if\?$/ });
      await disclosure.press('Enter');
      const choice = results.getByRole('button', { name: 'Human work −20%', exact: true });
      await choice.click();
      await expect(result(page, 'Hypothetical cost per accepted task')).toHaveText('$73.68');
      await results.getByRole('button', { name: 'Copy estimate', exact: true }).click();
      await expect(results.getByRole('textbox')).toBeFocused();
      const usable = await page.locator('html').evaluate(element => element.clientWidth);
      for (const control of await results.locator('summary, button, textarea').all()) {
        await control.scrollIntoViewIfNeeded();
        const box = await control.boundingBox();
        if (!box) throw new Error('Result controls must remain reachable.');
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(usable);
        expect(box.y).toBeGreaterThanOrEqual(0);
        expect(box.y).toBeLessThan(width === 1200 ? 620 : 844);
        expect(await control.evaluate(element => parseFloat(getComputedStyle(element).fontSize))).toBeGreaterThanOrEqual(14);
      }
      for (const output of await results.locator('output').all()) {
        for (const rect of await textRects(output)) {
          expect(rect.left).toBeGreaterThanOrEqual(0);
          expect(rect.right).toBeLessThanOrEqual(usable);
        }
      }
      expect(await results.locator('*').evaluateAll(elements => elements.filter(element => {
        const style = getComputedStyle(element);
        return style.animationName !== 'none' && style.animationDuration.split(',').some(duration => parseFloat(duration) > 0);
      }).length)).toBe(0);
      expect(await choice.evaluate(element => getComputedStyle(element).transitionDuration)).toBe('0s');
      const dimensions = await page.locator('html').evaluate(element => ({ content: element.scrollWidth, viewport: element.clientWidth }));
      expect(dimensions.content).toBeLessThanOrEqual(dimensions.viewport);
      // The new preview must also preserve the existing long-money guarantee.
      for (const category of categories) await useMonthlyTotal(page, category);
      await workItems(page).fill('1');
      await acceptedOutcomes(page).fill('1');
      await manualTotal(page, categories[0]).fill('1234567890123.45');
      for (const category of categories.slice(1)) await manualTotal(page, category).fill('0');
      await disclosure.press('Enter');
      await results.getByRole('button', { name: 'Model cost −50%', exact: true }).click();
      await expect(result(page, 'Hypothetical monthly cost')).toHaveText('$617,283,945,061.73');
      await expect(result(page, 'Hypothetical cost per accepted task')).toHaveText('$617,283,945,061.73');
      for (const output of await results.locator('output').all()) {
        for (const rect of await textRects(output)) {
          expect(rect.left).toBeGreaterThanOrEqual(0);
          expect(rect.right).toBeLessThanOrEqual(usable);
        }
      }
      expect(await page.locator('html').evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
      await startBlankMonthly(page);
      await expect(results.getByRole('textbox')).toHaveCount(0);
      await restoreExampleMonthly(page);
      await expect(disclosure.locator('..')).not.toHaveAttribute('open');
      await expect(result(page, 'Cost per accepted task')).toHaveText('$84.21');
      expect(errors).toEqual([]);
    });
  }
});

test.describe('publication polish', () => {
  for (const width of [1200, 320]) {
    test(`currency-marked inference prices remain numeric and readable at ${width}px`, async ({ page }) => {
      const errors = watchBrowserErrors(page);
      await page.setViewportSize({ width, height: 844 });
      await openMonthly(page);
      const inference = costGroup(page, categories[0]);
      await inference.getByRole('button', { name: 'Show details', exact: true }).click();
      await inference.getByRole('checkbox', { name: 'Include cache reads', exact: true }).check();
      await inference.getByRole('checkbox', { name: 'Include cache writes', exact: true }).check();
      for (const [currency, symbol] of [['USD', '$'], ['CAD', 'CA$']] as const) {
        await page.getByRole('combobox', { name: 'Currency', exact: true }).selectOption(currency);
        for (const name of ['Uncached input price', 'Output price', 'Cache-read price', 'Cache-write price']) {
          const field = inference.getByRole('spinbutton', { name, exact: true });
          await expect(field).toHaveAttribute('type', 'number');
          await expect(field.locator('..').locator('.currency-prefix')).toHaveText(symbol);
          await assertCurrencyPrefixSpacing(field);
        }
      }
      const quantity = inference.getByRole('spinbutton', { name: 'Uncached input tokens per call', exact: true });
      await expect(quantity.locator('..').locator('.currency-prefix')).toHaveCount(0);
      await expect(quantity).toHaveValue('20000');
      expect(await page.locator('html').evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
      expect(errors).toEqual([]);
    });
  }

  for (const width of [1200, 390, 320]) {
    test(`manual comparison keeps wrapped labels above aligned inputs at ${width}px`, async ({ page }) => {
      const errors = watchBrowserErrors(page);
      await page.setViewportSize({ width, height: 844 });
      await openMonthly(page);
      const humanTotal = await useMonthlyTotal(page, /human work/i);
      await humanTotal.fill('5000');
      const correctionsTotal = await useMonthlyTotal(page, /corrections/i);
      await correctionsTotal.fill('2000');
      await manualComparison(page).click();
      await page.evaluate(() => document.fonts.ready);
      const hourly = page.getByRole('spinbutton', { name: 'Hourly labor cost (including employment overhead)', exact: true });
      const hours = page.getByRole('spinbutton', { name: 'Manual hours per accepted task', exact: true });
      const beforeRate = await hourly.boundingBox();
      const beforeHours = await hours.boundingBox();
      const beforeGrid = await page.locator('.baseline-grid').boundingBox();
      if (!beforeRate || !beforeHours || !beforeGrid) throw new Error('Both comparison inputs must be visible.');
      expect(beforeHours.x).toBeGreaterThan(beforeRate.x);
      expect(beforeRate.y).toBeCloseTo(beforeHours.y, 1);
      await hourly.fill('-1');
      await hours.focus();
      const error = await assertAttachedFieldError(page, hourly);
      const afterRate = await hourly.boundingBox();
      const afterHours = await hours.boundingBox();
      const afterGrid = await page.locator('.baseline-grid').boundingBox();
      const errorBox = await error.boundingBox();
      if (!afterRate || !afterHours || !afterGrid || !errorBox) throw new Error('Inputs and their local error must remain visible.');
      expect(afterRate.y).toBeCloseTo(afterHours.y, 1);
      // Compare within the form: native focus scrolls, and the optional result above it can change height.
      expect(afterHours.y - afterGrid.y).toBeCloseTo(beforeHours.y - beforeGrid.y, 1);
      expect(errorBox.x).toBeGreaterThanOrEqual(afterRate.x - 1);
      expect(errorBox.x + errorBox.width).toBeLessThanOrEqual(afterRate.x + afterRate.width + 1);
      await expect(result(page, 'Cost per accepted task')).toHaveText('$84.21');
      await hourly.fill('50');
      await expect(error).toBeHidden();
      const recoveredRate = await hourly.boundingBox();
      const recoveredHours = await hours.boundingBox();
      if (!recoveredRate || !recoveredHours) throw new Error('The corrected inputs must remain visible.');
      expect(recoveredRate.y).toBeCloseTo(recoveredHours.y, 1);
      await expect(result(page, 'Manual labor baseline per accepted task')).toHaveText('$400.00');
      expect(await page.locator('html').evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
      expect(errors).toEqual([]);
    });
  }

  test('the driver identifies the largest individual cost category when a pooled group is larger', async ({ page }) => {
    await openMonthly(page);
  const values = ['100', '700', '500', '200', '1000', '0', '100', '0'];
  for (const [index, value] of values.entries()) await (await useMonthlyTotal(page, categories[index]!)).fill(value);
    await expect(result(page, 'Monthly cost')).toHaveText('$2,600.00');
    const results = page.getByRole('region', { name: 'Results', exact: true });
    await expect(results.getByText('The largest cost category is Human work, at 38.5% of this estimate.')).toBeVisible();
    await expect(results.getByText(/largest cost (?:group|category) is Other/i)).toHaveCount(0);
    await costGroup(page, categories[4]).getByRole('checkbox', { name: /doesn.t apply/i }).check();
    await expect(result(page, 'Monthly cost')).toHaveText('$1,600.00');
    await expect(results.getByText('The largest cost category is Finding information, at 43.8% of this estimate.')).toBeVisible();
  });
});
