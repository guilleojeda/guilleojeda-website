// @vitest-environment jsdom
import { createElement } from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import App from './App';

afterEach(cleanup);

function group(name: string) {
  return within(screen.getByRole('group', { name }));
}

function numeric(scope: ReturnType<typeof within>, name: string | RegExp) {
  return scope.getByRole('spinbutton', { name }) as HTMLInputElement;
}

function edit(input: HTMLInputElement, value: string) {
  fireEvent.change(input, { target: { value } });
  fireEvent.blur(input);
}

function select(scope: ReturnType<typeof within>, name: string | RegExp, option: string) {
  fireEvent.change(scope.getByRole('combobox', { name }), { target: { value: option } });
}

function openMonthlyDetails(name: string) {
  const category = group(name);
  const monthly = category.queryByRole('button', { name: 'Monthly details' });
  const show = category.queryByRole('button', { name: 'Show details' });
  if (monthly) fireEvent.click(monthly);
  else if (show) fireEvent.click(show);
  return category;
}

function expectAttachedError(input: HTMLInputElement) {
  expect(input.getAttribute('aria-invalid')).toBe('true');
  const ids = input.getAttribute('aria-describedby')?.split(/\s+/) ?? [];
  const errors = ids.map(id => document.getElementById(id))
    .filter(element => element?.getAttribute('role') === 'alert');
  expect(errors).toHaveLength(1);
  expect(errors[0]?.textContent?.trim()).toBeTruthy();
}

function enterNativeIncomplete(input: HTMLInputElement, recovery: string) {
  const validity = { badInput: true };
  Object.defineProperty(input, 'validity', { configurable: true, value: validity });
  fireEvent.input(input, { target: { value: '' } });
  expect(input.getAttribute('aria-invalid')).not.toBe('true');
  fireEvent.blur(input);
  expectAttachedError(input);

  validity.badInput = false;
  fireEvent.input(input, { target: { value: '' } });
  expect(input.getAttribute('aria-invalid')).not.toBe('true');
  edit(input, recovery);
  expect(input.getAttribute('aria-invalid')).not.toBe('true');
}

function startBlankMonthly(tasks: string) {
  render(createElement(App));
  fireEvent.click(screen.getByRole('button', { name: 'Start blank' }));
  fireEvent.click(screen.getByRole('radio', { name: 'Monthly' }));
  edit(numeric(screen, /^Tasks per month$/), tasks);
}

test('typing an equivalent projected known cost keeps its authored monthly basis', () => {
  startBlankMonthly('100');
  const category = group('Additional costs');
  fireEvent.click(category.getByRole('button', { name: 'Add items' }));
  const item = within(category.getByRole('group', { name: 'Item 1' }));
  select(item, 'Cost basis', 'month');
  edit(numeric(item, 'Cost per month'), '600');

  select(item, 'Cost basis', 'task');
  const perTask = numeric(item, 'Cost per task');
  expect(perTask.value).toBe('6');
  edit(perTask, '6.00');
  edit(numeric(screen, /^Tasks per month$/), '200');

  select(item, 'Cost basis', 'month');
  expect(numeric(item, 'Cost per month').value).toBe('600');
  expect(category.getByLabelText('Cost per month').textContent?.trim()).toBe('$600.00');
});

test('changing modes commits a new rollup even when focus has not moved', () => {
  render(createElement(App));
  const human = group('Human work');
  const rollup = numeric(human, 'Cost per task');
  fireEvent.focus(rollup);
  fireEvent.input(rollup, { target: { value: '4' }, inputType: 'insertText', data: '4' });
  fireEvent.input(rollup, { target: { value: '40' }, inputType: 'insertText', data: '0' });
  expect(screen.getByLabelText('Cost per accepted task').textContent).toBe('$73.68');
  fireEvent.click(screen.getByRole('radio', { name: 'Monthly' }));
  expect(human.getByRole('button', { name: 'Add items' })).toBeTruthy();
  expect(numeric(human, 'Cost per task').value).toBe('40');
  expect(human.queryByText('Activity 1', { exact: true })).toBeNull();
});

test('deleting and re-entering a value differs from inserting a complete new amount', () => {
  render(createElement(App));
  const human = group('Human work');
  const rollup = numeric(human, 'Cost per task');
  fireEvent.focus(rollup);
  fireEvent.input(rollup, { target: { value: '' }, inputType: 'deleteContentBackward' });
  expect(screen.getByLabelText('Cost per accepted task').textContent).toBe('—');
  fireEvent.input(rollup, { target: { value: '50' }, inputType: 'insertText', data: '50' });
  expect(screen.queryByRole('button', { name: 'Restore example' })).toBeNull();

  fireEvent.input(rollup, { target: { value: '5' }, inputType: 'insertText', data: '5' });
  fireEvent.input(rollup, { target: { value: '5' }, inputType: 'insertFromPaste', data: '5' });
  fireEvent.input(rollup, { target: { value: '50' }, inputType: 'insertText', data: null });
  fireEvent.click(human.getByRole('button', { name: 'Monthly details' }));
  expect(human.getByRole('button', { name: 'Add items' })).toBeTruthy();
});

test('a blank acceptance field can be authored with sequential input', () => {
  render(createElement(App));
  fireEvent.click(screen.getByRole('button', { name: 'Start blank' }));
  const rate = numeric(screen, 'Acceptance (%)');
  expect(rate.value).toBe('');
  fireEvent.focus(rate);
  fireEvent.input(rate, { target: { value: '8' }, inputType: 'insertText', data: '8' });
  fireEvent.input(rate, { target: { value: '80' }, inputType: 'insertText', data: '0' });
  fireEvent.blur(rate);
  expect(rate.value).toBe('80');
  expect(screen.getByLabelText('Acceptance', { exact: true }).textContent).toBe('80%');
});

test('editing incidents in per-task view preserves independent monthly remediation', () => {
  startBlankMonthly('100');
  const category = group('Downstream consequences');
  fireEvent.click(category.getByRole('button', { name: 'Add items' }));
  const consequence = within(category.getByRole('group', { name: 'Consequence 1' }));
  select(consequence, 'Incident basis', 'month');
  edit(numeric(consequence, 'Actual / expected incidents per month'), '1');
  edit(numeric(consequence, 'Incremental cost per incident'), '100');
  select(consequence, 'Remediation basis', 'month');
  edit(numeric(consequence, 'Additional remediation cost per month'), '500');
  expect(category.getByLabelText('Cost per month').textContent?.trim()).toBe('$600.00');

  select(consequence, 'Incident basis', 'task');
  edit(numeric(consequence, 'Actual / expected incidents per task'), '0.02');
  expect(category.getByLabelText('Cost per month').textContent?.trim()).toBe('$700.00');
  edit(numeric(screen, /^Tasks per month$/), '200');
  expect(category.getByLabelText('Cost per month').textContent?.trim()).toBe('$900.00');

  select(consequence, 'Remediation basis', 'task');
  expect(numeric(consequence, 'Additional remediation cost per task').value).toBe('2.5');
});

test('measured model-token basis edits leave sibling totals on their authored basis', () => {
  startBlankMonthly('100');
  const category = group('AI model usage');
  fireEvent.click(category.getByRole('button', { name: 'Add items' }));
  const usage = within(category.getByRole('group', { name: 'Usage 1' }));
  select(usage, 'Token quantities', 'measured');
  select(usage, 'Usage basis', 'month');
  select(usage, /Input price unit/i, '1');
  select(usage, /Output price unit/i, '1');
  edit(numeric(usage, /Input price/i), '1');
  edit(numeric(usage, /Output price/i), '1');
  edit(numeric(usage, /Total uncached input tokens per month/i), '1000');
  edit(numeric(usage, /Total output tokens per month/i), '2000');

  select(usage, 'Usage basis', 'task');
  expect(numeric(usage, /Total uncached input tokens per task/i).value).toBe('10');
  edit(numeric(usage, /Total uncached input tokens per task/i), '20');
  select(usage, 'Usage basis', 'month');
  expect(numeric(usage, /Total output tokens per month/i).value).toBe('2000');
  expect(category.getByRole('status', { name: 'Cost per month' }).textContent?.trim()).toBe('$4,000.00');

  edit(numeric(screen, /^Tasks per month$/), '200');
  expect(numeric(usage, /Total output tokens per month/i).value).toBe('2000');
  expect(category.getByRole('status', { name: 'Cost per month' }).textContent?.trim()).toBe('$6,000.00');
});

test('automated-check projections include billable units and price-unit blur keeps the authored rate', () => {
  startBlankMonthly('100');
  const category = group('Automated checks');
  fireEvent.click(category.getByRole('button', { name: 'Add items' }));
  const charge = within(category.getByRole('group', { name: 'Charge 1' }));
  edit(numeric(charge, 'Checks per task'), '50');
  enterNativeIncomplete(numeric(charge, 'Billable units per check'), '2');
  edit(numeric(charge, 'Unit price'), '0.02');
  expect(category.getByRole('status', { name: 'Cost per month' }).textContent?.trim()).toBe('$200.00');

  select(charge, 'Usage basis', 'total-usage');
  const monthlyQuantity = numeric(charge, 'Billable quantity per month');
  expect(monthlyQuantity.value).toBe('10000');
  expect(monthlyQuantity.getAttribute('aria-describedby')?.split(/\s+/)).toContain(`${monthlyQuantity.id}-hint`);
  expect(document.getElementById(`${monthlyQuantity.id}-hint`)?.textContent).toBe(
    'Calculated from per-task checks and billable units per check. Editing this quantity uses the monthly basis.',
  );
  edit(numeric(screen, /^Tasks per month$/), '200');
  expect(numeric(charge, 'Billable quantity per month').value).toBe('20000');
  expect(category.getByRole('status', { name: 'Cost per month' }).textContent?.trim()).toBe('$400.00');

  select(charge, 'Price unit', '1000');
  const projectedRate = numeric(charge, 'Unit price');
  expect(projectedRate.value).toBe('20');
  fireEvent.focus(projectedRate);
  fireEvent.blur(projectedRate);
  select(charge, 'Price unit', '1');
  expect(numeric(charge, 'Unit price').value).toBe('0.02');
  expect(category.getByRole('status', { name: 'Cost per month' }).textContent?.trim()).toBe('$400.00');
});

test('automated-check projections handle zero multipliers and finite-number boundaries', () => {
  startBlankMonthly('100');
  const category = group('Automated checks');
  fireEvent.click(category.getByRole('button', { name: 'Add items' }));
  const charge = within(category.getByRole('group', { name: 'Charge 1' }));
  edit(numeric(charge, 'Checks per task'), '1');
  edit(numeric(charge, 'Billable units per check'), '0');
  edit(numeric(charge, 'Unit price'), '1');
  select(charge, 'Usage basis', 'total-usage');
  expect(numeric(charge, 'Billable quantity per month').value).toBe('0');
  edit(numeric(charge, 'Billable quantity per month'), '1');

  select(charge, 'Usage basis', 'per-item');
  expect(numeric(charge, 'Checks per task').value).toBe('');
  expect(category.getByRole('status', { name: 'Cost per month' }).textContent?.trim()).toBe('$1.00');

  edit(numeric(charge, 'Billable units per check'), '1e-320');
  select(charge, 'Usage basis', 'total-usage');
  edit(numeric(charge, 'Billable quantity per month'), '1');
  select(charge, 'Usage basis', 'per-item');
  expect(numeric(charge, 'Checks per task').value).toBe('');
  expect(category.getByRole('status', { name: 'Cost per month' }).textContent?.trim()).toBe('$1.00');

  fireEvent.click(screen.getByRole('button', { name: 'Start blank' }));
  fireEvent.click(screen.getByRole('radio', { name: 'Monthly' }));
  edit(numeric(screen, /^Tasks per month$/), '100');
  const blankCategory = group('Automated checks');
  fireEvent.click(blankCategory.getByRole('button', { name: 'Add items' }));
  const blankCharge = within(blankCategory.getByRole('group', { name: 'Charge 1' }));
  edit(numeric(blankCharge, 'Checks per task'), '1e308');
  edit(numeric(blankCharge, 'Billable units per check'), '10');
  edit(numeric(blankCharge, 'Unit price'), '1');
  select(blankCharge, 'Usage basis', 'total-usage');
  expect(numeric(blankCharge, 'Billable quantity per month').value).toBe('');
  expect(blankCategory.getByRole('alert').textContent).toMatch(/range|too large/i);
  select(blankCharge, 'Usage basis', 'per-item');
  edit(numeric(blankCharge, 'Checks per task'), '1');
  expect(blankCategory.queryByRole('alert')).toBeNull();
});

test('known costs and labor activities can be removed without clearing surviving item drafts', () => {
  startBlankMonthly('100');
  const additional = group('Additional costs');
  fireEvent.click(additional.getByRole('button', { name: 'Add items' }));
  const first = within(additional.getByRole('group', { name: 'Item 1' }));
  select(first, 'Cost basis', 'month');
  edit(numeric(first, 'Cost per month'), '100');
  fireEvent.click(additional.getByRole('button', { name: 'Add item' }));
  const second = within(additional.getByRole('group', { name: 'Item 2' }));
  select(second, 'Cost basis', 'month');
  edit(numeric(second, 'Cost per month'), '200');
  fireEvent.click(first.getByRole('button', { name: 'Remove item' }));
  const remainingKnown = within(additional.getByRole('group', { name: 'Item 1' }));
  expect(numeric(remainingKnown, 'Cost per month').value).toBe('200');
  expect(remainingKnown.queryByRole('button', { name: 'Remove item' })).toBeNull();
  expect(additional.getByRole('status', { name: 'Cost per month' }).textContent?.trim()).toBe('$200.00');

  const human = group('Human work');
  fireEvent.click(human.getByRole('button', { name: 'Add items' }));
  const firstActivity = within(human.getByRole('group', { name: 'Activity 1' }));
  fireEvent.click(human.getByRole('button', { name: 'Add activity' }));
  const secondActivity = within(human.getByRole('group', { name: 'Activity 2' }));
  edit(numeric(secondActivity, 'Activities per task'), '0.25');
  fireEvent.click(firstActivity.getByRole('button', { name: 'Remove activity' }));
  const remainingActivity = within(human.getByRole('group', { name: 'Activity 1' }));
  expect(numeric(remainingActivity, 'Activities per task').value).toBe('0.25');
  expect(remainingActivity.queryByRole('button', { name: 'Remove activity' })).toBeNull();
});

test('a mixed category can remove and re-add its last usage without losing a known bill', () => {
  render(createElement(App));
  const category = group('Finding information');
  fireEvent.click(category.getByRole('button', { name: 'Monthly details' }));
  const knownBill = within(category.getByRole('group', { name: 'Known cost 1' }));
  expect(numeric(knownBill, 'Cost per month').value).toBe('50');

  const usage = within(category.getByRole('group', { name: 'Charge 1' }));
  fireEvent.click(usage.getByRole('button', { name: 'Remove charge' }));
  expect(category.getByRole('button', { name: 'Add charge' })).toBeTruthy();
  expect(numeric(within(category.getByRole('group', { name: 'Known cost 1' })), 'Cost per month').value).toBe('50');

  fireEvent.click(category.getByRole('button', { name: 'Add charge' }));
  expect(category.getByRole('group', { name: 'Charge 1' })).toBeTruthy();
  expect(numeric(within(category.getByRole('group', { name: 'Charge 1' })), 'Requests per task').value).toBe('');
  expect(numeric(within(category.getByRole('group', { name: 'Known cost 1' })), 'Cost per month').value).toBe('50');
  expect(category.getAllByRole('group', { name: /^Known cost \d+$/ })).toHaveLength(1);
});

test.each(['', '0'])('Use total keeps a computable task amount at monthly workload %j', tasks => {
  render(createElement(App));
  fireEvent.click(screen.getByRole('button', { name: 'Start blank' }));
  edit(numeric(screen, /^Acceptance \(%\)$/), '80');
  for (const name of ['Finding information', 'Infrastructure', 'Automated checks', 'Human work', 'Corrections & fallback', 'Downstream consequences', 'Additional costs']) {
    edit(numeric(group(name), 'Cost per task'), '0');
  }

  const category = group('AI model usage');
  fireEvent.click(category.getByRole('button', { name: 'Monthly details' }));
  edit(numeric(screen, /^Tasks per month$/), tasks);
  fireEvent.click(category.getByRole('button', { name: 'Add items' }));
  const usage = within(category.getByRole('group', { name: 'Usage 1' }));
  edit(numeric(usage, 'Calls per task'), '25');
  edit(numeric(usage, 'Uncached input tokens per call'), '20000');
  edit(numeric(usage, 'Output tokens per call'), '5000');
  edit(numeric(usage, /Input price/i), '2');
  edit(numeric(usage, /Output price/i), '8');

  expect(category.getByLabelText('Cost per month').textContent?.trim()).toBe(tasks === '0' ? '$0.00' : '—');
  expect(cvoText()).toBe('$2.50');
  fireEvent.click(category.getByRole('button', { name: 'Use total instead' }));
  expect(cvoText()).toBe('$2.50');
  expect(numeric(category, 'Cost per task').value).toBe('2');
  expect(screen.getByRole('region', { name: 'Results' }).querySelector('[aria-label="Cost per accepted task"]')?.textContent?.trim()).toBe('$2.50');

  edit(numeric(screen, /^Tasks per month$/), '100');
  expect(screen.getByRole('region', { name: 'Results' }).querySelector('[aria-label="Monthly cost"]')?.textContent?.trim()).toBe('$200.00');
  expect(screen.getByRole('region', { name: 'Results' }).querySelector('[aria-label="Cost per accepted task"]')?.textContent?.trim()).toBe('$2.50');
});

test('a labor calculator can add activity after its last usage is removed beside a known cost', () => {
  render(createElement(App));
  const human = openMonthlyDetails('Human work');
  fireEvent.click(human.getByRole('button', { name: 'Add known cost' }));
  const known = within(human.getByRole('group', { name: 'Known cost 1' }));
  edit(numeric(known, 'Cost per month'), '5');

  const activity = within(human.getByRole('group', { name: 'Activity 1' }));
  fireEvent.click(activity.getByRole('button', { name: 'Remove activity' }));
  expect(numeric(within(human.getByRole('group', { name: 'Known cost 1' })), 'Cost per month').value).toBe('5');
  expect(human.getByRole('button', { name: 'Add activity' })).toBeTruthy();
  fireEvent.click(human.getByRole('button', { name: 'Add activity' }));
  expect(human.getByRole('group', { name: 'Activity 1' })).toBeTruthy();
  expect(numeric(within(human.getByRole('group', { name: 'Known cost 1' })), 'Cost per month').value).toBe('5');
});

test('native amount and share drafts recover across the detailed cost forms', () => {
  render(createElement(App));
  const ai = openMonthlyDetails('AI model usage');
  const usage = within(ai.getByRole('group', { name: 'Usage 1' }));
  enterNativeIncomplete(numeric(usage, 'Calls per task'), '25');
  select(usage, 'Token quantities', 'measured');
  enterNativeIncomplete(numeric(usage, /Total uncached input tokens per month/i), '50000000');
  const aiShare = within(ai.getByRole('group', { name: 'Usage 1' }));
  fireEvent.click(aiShare.getByText('Allocate a shared cost', { selector: 'summary' }));
  enterNativeIncomplete(numeric(aiShare, /Share attributable to this workload/), '100');

  const finding = openMonthlyDetails('Finding information');
  const charge = within(finding.getByRole('group', { name: 'Charge 1' }));
  enterNativeIncomplete(numeric(charge, 'Requests per task'), '10');
  enterNativeIncomplete(numeric(charge, 'Unit price'), '0.05');
  const known = within(finding.getByRole('group', { name: 'Known cost 1' }));
  select(known, 'Cost basis', 'task');
  expect(numeric(known, 'Cost per task').value).toBe('0.5');
  select(known, 'Cost basis', 'month');
  expect(numeric(known, 'Cost per month').value).toBe('50');
  enterNativeIncomplete(numeric(known, 'Cost per month'), '50');
  fireEvent.click(known.getByText('Allocate a shared cost', { selector: 'summary' }));
  enterNativeIncomplete(numeric(known, /Share attributable to this workload/), '100');
  fireEvent.click(charge.getByText('Allocate a shared cost', { selector: 'summary' }));
  enterNativeIncomplete(numeric(charge, /Share attributable to this workload/), '100');

  const human = openMonthlyDetails('Human work');
  const activity = within(human.getByRole('group', { name: 'Activity 1' }));
  fireEvent.click(activity.getByRole('button', { name: 'Edit shared hourly rate' }));
  expect(document.activeElement).toBe(screen.getByRole('spinbutton', { name: /hourly labor cost/i }));
  fireEvent.click(activity.getByText('Allocate a shared cost', { selector: 'summary' }));
  enterNativeIncomplete(numeric(activity, /Share attributable to this workload/), '100');

  const consequences = openMonthlyDetails('Downstream consequences');
  const consequence = within(consequences.getByRole('group', { name: 'Consequence 1' }));
  fireEvent.click(consequence.getByText('Allocate a shared cost', { selector: 'summary' }));
  enterNativeIncomplete(numeric(consequence, /Share attributable to this workload/), '100');

  const total = group('Additional costs');
  select(total, 'Cost basis', 'month');
  fireEvent.click(total.getByText('Share', { selector: 'summary' }));
  enterNativeIncomplete(numeric(total, /Share attributable to this workload/), '100');
  expect(screen.getByRole('region', { name: 'Results' }).querySelector('[aria-label="Cost per accepted task"]')?.textContent?.trim()).toBe('$84.21');
});

test('an acceptance rate over 100 percent stays in the rate source and shows its blur error', () => {
  render(createElement(App));
  fireEvent.click(screen.getByRole('button', { name: 'Start blank' }));
  const acceptance = numeric(screen, /^Acceptance \(%\)$/);
  edit(acceptance, '100.01');
  expect(acceptance.value).toBe('100.01');
  expect(acceptance.getAttribute('aria-invalid')).toBe('true');
  expect(document.getElementById('acceptance-rate-error')?.textContent).toBe('Enter a rate from 0 to 100%.');

  fireEvent.click(screen.getByRole('radio', { name: 'Monthly' }));
  fireEvent.click(screen.getByRole('radio', { name: 'Per task' }));
  expect(numeric(screen, /^Acceptance \(%\)$/).value).toBe('100.01');
  expect(document.getElementById('acceptance-rate-error')?.textContent).toBe('Enter a rate from 0 to 100%.');
});

test('a total-source allocation keeps its native share buffer across estimate modes', () => {
  render(createElement(App));
  fireEvent.click(screen.getByRole('radio', { name: 'Monthly' }));
  const categoryElement = screen.getByRole('group', { name: 'Additional costs' });
  const category = group('Additional costs');
  const allocation = category.getByText('Share', { selector: 'summary' });
  fireEvent.click(allocation);
  const share = numeric(category, 'Share attributable to this workload (%)');
  const sharePanel = category.getByText('Share', { selector: 'summary' }).closest('.cost-row-share');
  expect(sharePanel).not.toBeNull();
  expect((sharePanel as HTMLElement).hidden).toBe(false);
  fireEvent.click(category.getByRole('button', { name: 'About Additional costs' }));
  const categoryHelp = document.getElementById('additional-costs-help-copy');
  expect(categoryHelp).not.toBeNull();
  expect(categoryHelp!.compareDocumentPosition(sharePanel as HTMLElement) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
  const validity = { badInput: true };
  Object.defineProperty(share, 'validity', { configurable: true, value: validity });
  fireEvent.input(share, { target: { value: '' } });
  expect(share.getAttribute('aria-invalid')).not.toBe('true');
  fireEvent.blur(share);
  expectAttachedError(share);
  const panel = share.closest('details');
  expect(panel?.open).toBe(true);

  fireEvent.click(screen.getByRole('radio', { name: 'Per task' }));
  expect(categoryElement.querySelector('.cost-row-share')).toBe(sharePanel);
  expect((sharePanel as HTMLElement).hidden).toBe(true);
  expect(sharePanel?.querySelector('input')).toBe(share);
  expect(panel?.open).toBe(true);
  fireEvent.click(screen.getByRole('radio', { name: 'Monthly' }));
  expect(numeric(category, 'Share attributable to this workload (%)')).toBe(share);
  expect((sharePanel as HTMLElement).hidden).toBe(false);
  expect(share.validity.badInput).toBe(true);
  expectAttachedError(share);

  validity.badInput = false;
  fireEvent.input(share, { target: { value: '' } });
  expect(share.getAttribute('aria-invalid')).not.toBe('true');
  edit(share, '100');
  expect(screen.getByRole('region', { name: 'Results' }).querySelector('[aria-label="Cost per accepted task"]')?.textContent?.trim()).toBe('$84.21');
});

test('known rows report their share of the known subtotal while incomplete rows stay unassigned', () => {
  render(createElement(App));
  fireEvent.click(screen.getByRole('button', { name: 'Start blank' }));
  fireEvent.click(screen.getByRole('radio', { name: 'Monthly' }));
  const values: Record<string, string> = {
    'Finding information': '0',
    Infrastructure: '0',
    'Automated checks': '0',
    'Human work': '0',
    'Corrections & fallback': '2000',
    'Downstream consequences': '0',
    'Additional costs': '1000',
  };
  for (const [name, value] of Object.entries(values)) {
    const category = group(name);
    select(category, 'Cost basis', 'month');
    edit(numeric(category, 'Cost per month'), value);
  }

  const correction = group('Corrections & fallback');
  expect(correction.getByLabelText('Corrections & fallback contribution').textContent?.trim()).toBe('66.7% of known subtotal');
  expect(group('AI model usage').getByLabelText('AI model usage contribution').textContent?.trim()).toBe('—');
  expect(screen.getByRole('region', { name: 'Results' }).textContent).toContain('$3,000.00');
});

test('native acceptance input blocks and then restores a valid zero-cost CVO', () => {
  render(createElement(App));
  fireEvent.click(screen.getByRole('button', { name: 'Start blank' }));
  for (const name of ['AI model usage', 'Finding information', 'Infrastructure', 'Automated checks', 'Human work', 'Corrections & fallback', 'Downstream consequences', 'Additional costs']) {
    edit(numeric(group(name), 'Cost per task'), '0');
  }

  const acceptance = numeric(screen, /^Acceptance \(%\)$/);
  enterNativeIncomplete(acceptance, '80');
  expect(screen.getByRole('region', { name: 'Results' }).querySelector('[aria-label="Cost per accepted task"]')?.textContent?.trim()).toBe('$0.00');
});

test('accepted-count edits that exceed workload volume invalidate the prior accepted-cost result', () => {
  render(createElement(App));
  fireEvent.click(screen.getByRole('radio', { name: 'Monthly' }));
  const tasks = numeric(screen, /^Tasks per month$/);
  expect(tasks.value).toBe('100');
  const accepted = numeric(screen, /^Accepted tasks per month$/);
  edit(accepted, '101');
  expect(accepted.getAttribute('aria-invalid')).toBe('true');
  expect(cvoText()).toBe('—');
  expect(document.getElementById('accepted-tasks-error')?.textContent).toBe('Accepted tasks cannot exceed tasks per month.');
});

test('a touched workload exposes an invalid unchanged accepted count', () => {
  render(createElement(App));
  fireEvent.click(screen.getByRole('radio', { name: 'Monthly' }));
  const tasks = numeric(screen, /^Tasks per month$/);
  expect(tasks.value).toBe('100');
  edit(tasks, '50');
  const accepted = numeric(screen, /^Accepted tasks per month$/);
  expect(accepted.value).toBe('95');
  expectAttachedError(accepted);
  expect(document.getElementById('accepted-tasks-error')?.textContent).toBe('Accepted tasks cannot exceed tasks per month.');
});

test('a native invalid expected-count projection blocks CVO and recovers as an observed count', () => {
  startBlankMonthly('100');
  const categoryNames = ['AI model usage', 'Finding information', 'Infrastructure', 'Automated checks', 'Human work', 'Corrections & fallback', 'Downstream consequences', 'Additional costs'];
  for (const name of categoryNames) {
    const category = group(name);
    select(category, 'Cost basis', 'month');
    edit(numeric(category, 'Cost per month'), name === 'Additional costs' ? '100' : '0');
  }

  fireEvent.click(screen.getByRole('radio', { name: 'Per task' }));
  edit(numeric(screen, /^Acceptance \(%\)$/), '80');
  fireEvent.click(screen.getByRole('radio', { name: 'Monthly' }));
  const expected = numeric(screen, /^Expected accepted tasks\/month$/);
  expect(expected.value).toBe('80');
  enterNativeIncomplete(expected, '70');
  expect(cvoText()).toBe('$1.43');
});

test('Use total preserves an unknown source as blank and native task edits replace details', () => {
  startBlankMonthly('100');
  const category = group('Additional costs');
  fireEvent.click(category.getByRole('button', { name: 'Add items' }));
  fireEvent.click(category.getByRole('button', { name: 'Use total instead' }));
  expect(numeric(category, 'Cost per month').value).toBe('');
  expect(category.getByText('Needs input')).toBeTruthy();

  fireEvent.click(category.getByRole('button', { name: 'Add items' }));
  fireEvent.click(screen.getByRole('radio', { name: 'Per task' }));
  const taskCost = numeric(category, 'Cost per task');
  enterNativeIncomplete(taskCost, '5');
  expect(category.getByRole('button', { name: 'Monthly details' })).toBeTruthy();

  fireEvent.click(screen.getByRole('radio', { name: 'Monthly' }));
  expect(numeric(category, 'Cost per task').value).toBe('5');
  expect(screen.getByRole('region', { name: 'Results' }).querySelector('[aria-label="Known subtotal"]')?.textContent?.trim()).toBe('$500.00');
});

test('a native invalid monthly rollup waits for blur and recovers', () => {
  startBlankMonthly('100');
  const category = group('Additional costs');
  select(category, 'Cost basis', 'month');
  const monthlyCost = numeric(category, 'Cost per month');
  enterNativeIncomplete(monthlyCost, '10');
  expect(monthlyCost.value).toBe('10');
  expect(screen.getByRole('region', { name: 'Results' }).querySelector('[aria-label="Known subtotal"]')?.textContent?.trim()).toBe('$10.00');
});

test('native invalid model prices and their average quantities recover independently', () => {
  startBlankMonthly('100');
  const ai = group('AI model usage');
  fireEvent.click(ai.getByRole('button', { name: 'Add items' }));
  const usage = within(ai.getByRole('group', { name: 'Usage 1' }));
  enterNativeIncomplete(numeric(usage, 'Uncached input tokens per call'), '1000');
  enterNativeIncomplete(numeric(usage, 'Uncached input price'), '2');
  expect(numeric(usage, 'Uncached input tokens per call').value).toBe('1000');
  expect(numeric(usage, 'Uncached input price').value).toBe('2');
});

test('external fee activity projects a task-authored amount into the monthly view', () => {
  startBlankMonthly('100');
  const category = group('Corrections & fallback');
  fireEvent.click(category.getByRole('button', { name: 'Add items' }));
  const rework = within(category.getByRole('group', { name: 'Rework 1' }));
  select(rework, 'Work type', 'External fee');
  select(rework, 'Fee basis', 'task');
  edit(numeric(rework, 'Fee amount per task'), '5');
  select(rework, 'Fee basis', 'month');
  expect(rework.getByText(/Calculated from the per-task amount/)).toBeTruthy();
  expect(numeric(rework, 'Fee amount per month').value).toBe('500');
});

function cvoText() {
  return screen.getByRole('region', { name: 'Results' }).querySelector('[aria-label="Cost per accepted task"]')?.textContent?.trim();
}
