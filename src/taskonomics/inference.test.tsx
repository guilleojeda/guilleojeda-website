// @vitest-environment jsdom
import { createElement } from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import App from './App';

afterEach(cleanup);

const otherCategories = [
  'Finding information',
  'Infrastructure',
  'Automated checks',
  'Human work',
  'Corrections & fallback',
  'Downstream consequences',
  'Additional costs',
] as const;
const calculateName = /^Show details$/i;
const detailsName = /^(?:Show|Hide) details$/i;
const inputTokens = /^Uncached input tokens per call$/i;
const outputTokens = /^Output tokens per call$/i;
const totalInputTokens = /^Total uncached input tokens per (?:task|month)$/i;
const totalOutputTokens = /^Total output tokens per (?:task|month)$/i;

function selectMode(mode: 'Per task' | 'Monthly') {
  fireEvent.click(screen.getByRole('radio', { name: mode }));
}

function renderMonthly() {
  render(createElement(App));
  selectMode('Monthly');
}

function ai() {
  return within(screen.getByRole('group', { name: 'AI model usage' }));
}

function entry(index = 1) {
  return within(ai().getByRole('group', { name: new RegExp('^Usage(?: entry)? ' + index + '$', 'i') }));
}

function input(label: string | RegExp, index = 1) {
  return entry(index).getByRole('spinbutton', { name: label }) as HTMLInputElement;
}

function currencyPrefix(label: string | RegExp, index = 1) {
  return input(label, index).parentElement?.querySelector('.currency-prefix')?.textContent?.trim() ?? null;
}

function enter(label: string | RegExp, value: string, index = 1) {
  const control = input(label, index);
  fireEvent.change(control, { target: { value } });
  return control;
}

function choose(label: string, option: string | RegExp, index = 1) {
  const control = entry(index).getByRole('combobox', { name: label });
  const selected = within(control).getByRole('option', { name: option }) as HTMLOptionElement;
  fireEvent.change(control, { target: { value: selected.value } });
}

function pickModel(name: string, option?: RegExp) {
  const namePattern = name.replaceAll('.', '\\.');
  choose('Model', new RegExp('^(?:Amazon )?' + namePattern + '$'));
  if (option) choose('Pricing option', option);
}

function chooseMeasuredMonthly(index = 1) {
  choose('Token quantities', /^Measured totals$/i, index);
  choose('Usage basis', /^Monthly total$/i, index);
}

function openCalculation() {
  const controls = ai();
  const details = controls.queryByRole('button', { name: calculateName });
  if (details) fireEvent.click(details);
  const addItems = controls.queryByRole('button', { name: 'Add items' });
  if (addItems) fireEvent.click(addItems);
}

function openExample() {
  renderMonthly();
  openCalculation();
}

function measured(index = 1, quantity = '1000000', price = '3', output = '500000', outputPrice = '10') {
  chooseMeasuredMonthly(index);
  enter(totalInputTokens, quantity, index);
  enter('Uncached input price', price, index);
  enter(totalOutputTokens, output, index);
  enter('Output price', outputPrice, index);
}

function money(label: string) {
  return within(screen.getByRole('region', { name: 'Results' }))
    .getByLabelText(label, { exact: true }).textContent?.trim();
}

function expectEstimate(model: string, total: string, cvo: string) {
  expect(ai().getByLabelText('Cost per month', { exact: true }).textContent?.trim()).toBe(model);
  expect(money('Monthly cost')).toBe(total);
  expect(money('Cost per accepted task')).toBe(cvo);
}

function expectModelCost(amount: number) {
  const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
  expect(ai().getByLabelText('Cost per month', { exact: true }).textContent?.trim()).toBe(usd.format(amount));
}

function expectUnresolved(knownSubtotal = '$7,800.00') {
  expect(money('Known subtotal')).toBe(knownSubtotal);
  const results = within(screen.getByRole('region', { name: 'Results' }));
  expect(results.queryByLabelText('Monthly cost', { exact: true })).toBeNull();
  expect(money('Cost per accepted task')).not.toMatch(/\d|NaN|Infinity/);
  expect(ai().getByLabelText('Cost per month', { exact: true }).textContent).not.toMatch(/\d|NaN|Infinity/);
}

function zeroOtherCosts() {
  selectMode('Per task');
  for (const category of otherCategories) {
    const group = within(screen.getByRole('group', { name: category }));
    fireEvent.change(group.getByRole('spinbutton', { name: 'Cost per task' }), { target: { value: '0' } });
  }
  selectMode('Monthly');
}

function expectAttachedError(control: HTMLInputElement) {
  expect(control.getAttribute('aria-invalid')).toBe('true');
  const ids = control.getAttribute('aria-describedby')?.split(/\s+/) ?? [];
  const alerts = ids.map(id => document.getElementById(id))
    .filter(element => element?.getAttribute('role') === 'alert');
  expect(alerts).toHaveLength(1);
  expect(alerts[0]?.textContent?.trim()).toBeTruthy();
}

test('the expanded report model entry exposes its complete calculation inputs', () => {
  openExample();
  expect(input('Calls per task').value).toBe('25');
  expect(input(inputTokens).value).toBe('20000');
  expect(input(outputTokens).value).toBe('5000');
  expect(input('Uncached input price').value).toBe('2');
  expect(input('Output price').value).toBe('8');
  expect((entry().getByRole('checkbox', { name: 'Include cache reads' }) as HTMLInputElement).checked).toBe(false);
  expectEstimate('$200.00', '$8,000.00', '$84.21');
  expect(money('Manual labor baseline per accepted task')).toBe('$400.00');
  expect(screen.queryByText(/illustrative example/i)).toBeNull();
  for (const category of otherCategories) {
    const group = within(screen.getByRole('group', { name: category }));
    expect(group.getByRole('button', { name: category === 'Additional costs' ? 'Add items' : detailsName })).toBeTruthy();
  }
});

test('generation identifies uncached input while embeddings retain their ordinary input labels', () => {
  openExample();
  expect(input('Uncached input tokens per call').value).toBe('20000');
  expect(input('Uncached input price').value).toBe('2');
  choose('Token quantities', /^Measured totals$/i);
  expect(input(/^Total uncached input tokens per (?:task|month)$/i).value).toBe('50000000');

  choose('Token quantities', /^Average per call$/i);
  pickModel('Titan Text Embeddings V2');
  expect(input('Input tokens per call').value).toBe('20000');
  expect(entry().getByRole('status', { name: 'Input price' }).textContent).toContain('per 1M tokens');
  expect(entry().queryByRole('spinbutton', { name: 'Uncached input tokens per call' })).toBeNull();
});

test('Haiku prompt bands count uncached and cached input per call, with measured totals left manual', () => {
  openExample();
  pickModel('Claude Haiku 5.5', /^Global.*(?:up to|≤)\s*100K/i);
  fireEvent.click(entry().getByText('Pricing details', { selector: 'summary' }));
  expect(entry().getByText(/all input tokens in each prompt.*uncached input.*cache.read.*cache.write.*separate usage row/i)).toBeTruthy();

  fireEvent.click(entry().getByRole('checkbox', { name: 'Include cache reads' }));
  choose('Call basis', /^Total calls per month$/i);
  enter('Calls per month', '100');
  enter('Uncached input tokens per call', '50000');
  enter('Cache-read tokens per call', '60000');
  enter('Output tokens per call', '1000');
  const options = entry().getByRole('combobox', { name: 'Pricing option' });
  const shortBand = within(options).getByRole('option', { name: /Global.*(?:up to|≤)\s*100K/i }) as HTMLOptionElement;
  const longBand = within(options).getByRole('option', { name: /Global.*Over 100K/i }) as HTMLOptionElement;
  expect(shortBand.disabled).toBe(true);
  expect(longBand.disabled).toBe(false);
  const bandIssue = entry().getByRole('alert');
  expect(bandIssue.textContent).toMatch(/110,000.*prompt/i);
  expect(options.getAttribute('aria-invalid')).toBe('true');
  expect(options.getAttribute('aria-describedby')?.split(/\s+/)).toContain(bandIssue.id);
  expect(bandIssue.closest('.pricing-option-field')).toBeTruthy();
  expectUnresolved();

  fireEvent.change(options, { target: { value: longBand.value } });
  expectModelCost(3.05);
  enter('Uncached input tokens per call', '40000');
  expect(shortBand.disabled).toBe(false);
  expect(longBand.disabled).toBe(true);
  expectUnresolved();
  fireEvent.change(options, { target: { value: shortBand.value } });
  expectModelCost(0.51);

  chooseMeasuredMonthly();
  enter(/^Total uncached input tokens per (?:task|month)$/i, '200000');
  enter(/^Total cache-read tokens per (?:task|month)$/i, '0');
  enter(/^Total output tokens per (?:task|month)$/i, '500000');
  expect(shortBand.disabled).toBe(false);
  expect(longBand.disabled).toBe(false);
  expect((options as HTMLSelectElement).value).toBe(shortBand.value);
  expectModelCost(0.27);

  choose('Token quantities', /^Average per call$/i);
  fireEvent.click(entry().getByRole('checkbox', { name: 'Include cache writes' }));
  enter('Cache-write tokens per call', '1');
  expect(shortBand.disabled).toBe(true);
  expectUnresolved();
});

test.each([false, true])('Other keeps Haiku usage and leaves rejected band prices blank (with missing cache usage: %s)', missingCacheUsage => {
  openExample();
  pickModel('Claude Haiku 5.5', /^Global.*Up to 100K/i);
  enter('Calls per task', '1');
  enter(inputTokens, '150000');
  enter(outputTokens, '1000');
  expectUnresolved();
  if (missingCacheUsage) {
    fireEvent.click(entry().getByRole('checkbox', { name: 'Include cache reads' }));
    expect(input('Cache-read tokens per call').value).toBe('');
  }

  pickModel('Other');
  expect(input('Calls per task').value).toBe('1');
  expect(input(inputTokens).value).toBe('150000');
  expect(input(outputTokens).value).toBe('1000');
  expect(input('Uncached input price').value).toBe('');
  expect(input('Output price').value).toBe('');
  expectUnresolved();
  if (missingCacheUsage) {
    expect(input('Cache-read price').value).toBe('');
    enter('Cache-read tokens per call', '0');
    enter('Cache-read price', '0.05');
  }

  enter('Uncached input price', '0.5');
  expectUnresolved();
  enter('Output price', '2.5');
  expectModelCost(7.75);
});

test('projected call and measured token fields describe their authored basis accessibly', () => {
  openExample();
  choose('Call basis', /^Total calls per month$/i);
  const calls = input('Calls per month');
  const callHintId = calls.getAttribute('aria-describedby')?.split(/\s+/).find(id => id.endsWith('-hint'));
  expect(calls.value).toBe('2500');
  expect(callHintId && document.getElementById(callHintId)?.textContent).toMatch(/projected from per task using the task count/i);

  chooseMeasuredMonthly();
  choose('Usage basis', /^Per task$/i);
  const measuredInput = input(/^Total uncached input tokens per task$/i);
  const quantityHintId = measuredInput.getAttribute('aria-describedby')?.split(/\s+/).find(id => id.endsWith('-hint'));
  expect(measuredInput.value).toBe('500000');
  expect(quantityHintId && document.getElementById(quantityHintId)?.textContent).toMatch(/projected from monthly total using the task count/i);
  fireEvent.change(screen.getByRole('spinbutton', { name: 'Tasks per month' }), { target: { value: '200' } });
  expect(measuredInput.value).toBe('250000');
  choose('Usage basis', /^Monthly total$/i);
  expect(input(/^Total uncached input tokens per month$/i).value).toBe('50000000');
});

test('a model can become a known cost while keeping its share and moving focus to the replacement amount', () => {
  openExample();
  const usage = entry();
  fireEvent.click(usage.getByText('Allocate a shared cost', { selector: 'summary' }));
  const share = enter('Share attributable to this workload (%)', '25');
  const shareValidity = { badInput: true };
  Object.defineProperty(share, 'validity', { configurable: true, value: shareValidity });
  fireEvent.input(share, { target: { value: '' } });
  fireEvent.blur(share);
  expectAttachedError(share);
  fireEvent.click(usage.getByRole('button', { name: 'Use a known cost' }));

  const known = within(ai().getByRole('group', { name: 'Known cost 1' }));
  const amount = known.getByRole('spinbutton', { name: 'Cost per month' }) as HTMLInputElement;
  expect(document.activeElement).toBe(amount);
  const knownShare = known.getByRole('spinbutton', { name: 'Share attributable to this workload (%)' }) as HTMLInputElement;
  expect(knownShare.value).toBe('25');
  expectAttachedError(knownShare);
  expect(ai().queryByRole('group', { name: /^Usage(?: entry)? 1$/i })).toBeNull();
  expect(ai().getByRole('group', { name: 'Known cost 1' })).toBeTruthy();

  fireEvent.change(knownShare, { target: { value: '24' } });
  expect(knownShare.hasAttribute('aria-invalid')).toBe(false);
  fireEvent.change(knownShare, { target: { value: '25' } });
  expect(knownShare.value).toBe('25');
  fireEvent.change(amount, { target: { value: '100' } });
  expect(amount.value).toBe('100');
  expectModelCost(25);
});

test('adding usage after a bill replacement keeps the bill and the new model independent', () => {
  openExample();
  const addUsage = ai().getByRole('button', { name: 'Add usage' });
  fireEvent.click(addUsage);
  choose('Call basis', /^Total calls per month$/i, 2);
  fireEvent.click(entry(2).getByRole('button', { name: 'Use a known cost' }));
  const known = within(ai().getByRole('group', { name: 'Known cost 1' }));
  const bill = known.getByRole('spinbutton', { name: 'Cost per month' });
  fireEvent.change(bill, { target: { value: '50' } });
  expectModelCost(250);

  fireEvent.click(addUsage);
  fireEvent.change(bill, { target: { value: '60' } });
  expectUnresolved();
  expect(input('Calls per task', 2).value).toBe('');
  measured(2);
  expectModelCost(268);
  fireEvent.click(known.getByRole('button', { name: 'Remove item' }));
  expectModelCost(208);

  fireEvent.click(entry(2).getByRole('button', { name: 'Remove usage' }));
  fireEvent.click(addUsage);
  expect(input('Calls per task', 2).value).toBe('');
  expectUnresolved();
});

test('collapse and view switches retain the formula until a task amount deliberately replaces it', () => {
  renderMonthly();
  fireEvent.click(ai().getByRole('button', { name: calculateName }));
  enter('Calls per task', '50');
  expectEstimate('$400.00', '$8,200.00', '$86.32');
  fireEvent.click(ai().getByRole('button', { name: /^Hide details$/i }));
  expect(ai().queryByRole('spinbutton', { name: 'Calls per task' })).toBeNull();
  fireEvent.change(screen.getByRole('spinbutton', { name: 'Tasks per month' }), { target: { value: '200' } });
  expectEstimate('$800.00', '$8,850.00', '$93.16');
  fireEvent.click(ai().getByRole('button', { name: /^Show details$/i }));
  expect(input('Calls per task').value).toBe('50');
  fireEvent.change(screen.getByRole('spinbutton', { name: 'Tasks per month' }), { target: { value: '100' } });
  selectMode('Per task');
  const taskAmount = ai().getByRole('spinbutton', { name: 'Cost per task' }) as HTMLInputElement;
  fireEvent.change(taskAmount, { target: { value: '123' } });
  fireEvent.blur(taskAmount);
  selectMode('Monthly');
  expect(money('Monthly cost')).toBe('$20,100.00');
  expect(money('Cost per accepted task')).toBe('$211.58');
  expect(ai().queryByRole('spinbutton', { name: 'Calls per task' })).toBeNull();
  expect((ai().getByRole('spinbutton', { name: 'Cost per task' }) as HTMLInputElement).value).toBe('123');
});

test('total calls replace per-item calls and unchanged task projections keep the authored monthly source', () => {
  openExample();
  enter('Calls per task', '-1');
  choose('Call basis', /^Total calls per month$/i);
  expect(input('Calls per month').value).toBe('');
  expectUnresolved();
  fireEvent.change(screen.getByRole('spinbutton', { name: 'Tasks per month' }), { target: { value: '200' } });
  enter('Calls per month', '5000');
  expectEstimate('$400.00', '$8,450.00', '$88.95');
  choose('Call basis', /^Per task$/i);
  expect(input('Calls per task').value).toBe('25');
  expectEstimate('$400.00', '$8,450.00', '$88.95');
  enter('Calls per task', '25');
  expectEstimate('$400.00', '$8,450.00', '$88.95');
  choose('Call basis', /^Total calls per month$/i);
  expect(input('Calls per month').value).toBe('5000');
});

test('an invalid task amount replaces the detailed source and stays invalid after a view switch', () => {
  renderMonthly();
  selectMode('Per task');
  const taskAmount = ai().getByRole('spinbutton', { name: 'Cost per task' }) as HTMLInputElement;
  fireEvent.change(taskAmount, { target: { value: '-1' } });
  fireEvent.blur(taskAmount);
  expectAttachedError(taskAmount);
  selectMode('Monthly');
  expect(ai().queryByRole('spinbutton', { name: 'Calls per task' })).toBeNull();
  const monthlyAmount = document.getElementById('ai-model-usage-cost-total') as HTMLInputElement;
  expect(monthlyAmount).not.toBe(taskAmount);
  expect(monthlyAmount.value).toBe('-1');
  expectAttachedError(monthlyAmount);
  expect(ai().queryAllByRole('alert').length).toBeGreaterThan(0);
  expect(money('Cost per accepted task')).not.toMatch(/\d|NaN|Infinity/);
});

test('measured token totals replace derived usage and do not depend on calls or N', () => {
  openExample();
  enter('Calls per task', '-1');
  chooseMeasuredMonthly();
  expect(input(totalInputTokens).value).toBe('50000000');
  expect(input(totalOutputTokens).value).toBe('12500000');
  expectEstimate('$200.00', '$8,000.00', '$84.21');
  fireEvent.change(screen.getByRole('spinbutton', { name: 'Tasks per month' }), { target: { value: '' } });
  expect(ai().getByLabelText('Cost per month', { exact: true }).textContent?.trim()).toBe('$200.00');
  expect(within(screen.getByRole('region', { name: 'Results' })).queryByLabelText('Monthly cost', { exact: true })).toBeNull();
  expect(money('Cost per accepted task')).not.toMatch(/\d|NaN|Infinity/);
  choose('Token quantities', /^Average per call$/i);
  expectUnresolved('$7,100.00');
  fireEvent.change(screen.getByRole('spinbutton', { name: 'Tasks per month' }), { target: { value: '100' } });
  enter('Calls per task', '25');
  expectEstimate('$200.00', '$8,000.00', '$84.21');
});

test('accepted tasks do not reduce model usage incurred on unsuccessful work', () => {
  openExample();
  fireEvent.change(screen.getByRole('spinbutton', { name: 'Accepted tasks per month' }), { target: { value: '50' } });
  expectEstimate('$200.00', '$8,000.00', '$160.00');
  fireEvent.change(screen.getByRole('spinbutton', { name: 'Accepted tasks per month' }), { target: { value: '0' } });
  expect(money('Monthly cost')).toBe('$8,000.00');
  expect(money('Cost per accepted task')).toBe('—');
  expect(screen.getByRole('region', { name: 'Results' }).textContent).toContain('No accepted tasks');
});

test.each(['Average per call', 'Measured totals'] as const)('distinct cache charges and mixed price units are added once with %s', mode => {
  openExample();
  if (mode === 'Measured totals') chooseMeasuredMonthly();
  else choose('Token quantities', new RegExp('^' + mode + '$', 'i'));
  fireEvent.click(entry().getByRole('checkbox', { name: 'Include cache reads' }));
  fireEvent.click(entry().getByRole('checkbox', { name: 'Include cache writes' }));
  expectUnresolved();
  const measuredMode = mode === 'Measured totals';
  enter(measuredMode ? /^Total cache-read tokens per (?:task|month)$/i : /^Cache-read tokens per call$/i, measuredMode ? '25000000' : '10000');
  enter(measuredMode ? /^Total cache-write tokens per (?:task|month)$/i : /^Cache-write tokens per call$/i, measuredMode ? '10000000' : '4000');
  choose('Uncached input price unit', /^per 1K tokens$/i);
  enter('Uncached input price', '0.002');
  choose('Cache-read price unit', /^per token$/i);
  enter('Cache-read price', '0.0000002');
  choose('Cache-write price unit', /^per 1K tokens$/i);
  enter('Cache-write price', '0.0025');
  expectEstimate('$230.00', '$8,030.00', '$84.53');
});

test('input, output, and cache prices display the selected currency without changing numeric fields', () => {
  openExample();
  const inputPrice = input('Uncached input price');
  expect(currencyPrefix('Uncached input price')).toBe('$');
  expect(currencyPrefix('Output price')).toBe('$');
  expect(inputPrice.type).toBe('number');
  expect(inputPrice.step).toBe('any');
  expect(inputPrice.value).toBe('2');
  expect(currencyPrefix('Calls per task')).toBeNull();
  expect(currencyPrefix(inputTokens)).toBeNull();

  fireEvent.change(screen.getByRole('combobox', { name: 'Currency' }), { target: { value: 'EUR' } });
  expect(currencyPrefix('Uncached input price')).toBe('€');
  expect(currencyPrefix('Output price')).toBe('€');
  fireEvent.click(entry().getByRole('checkbox', { name: 'Include cache reads' }));
  fireEvent.click(entry().getByRole('checkbox', { name: 'Include cache writes' }));
  choose('Cache-read price unit', /^per token$/i);
  choose('Cache-write price unit', /^per 1K tokens$/i);
  enter(/^Cache-read tokens per call$/i, '10000');
  enter('Cache-read price', '0.0000002');
  enter(/^Cache-write tokens per call$/i, '4000');
  const cacheReadPrice = input('Cache-read price');
  const cacheWritePrice = input('Cache-write price');
  expect(currencyPrefix('Cache-read price')).toBe('€');
  expect(currencyPrefix('Cache-write price')).toBe('€');
  expect(currencyPrefix(/^Cache-read tokens per call$/i)).toBeNull();
  expect(cacheReadPrice.type).toBe('number');
  expect(cacheReadPrice.step).toBe('any');
  expect(Number(cacheReadPrice.value)).toBeCloseTo(0.0000002, 15);
  expect(cacheWritePrice.type).toBe('number');
  enter('Cache-write price', '0.0025');
  expectEstimate('€230.00', '€8,030.00', '€84.53');
});

test('additional usage entries are active, sum different rates, and retain the correct entries on removal', () => {
  openExample();
  fireEvent.click(ai().getByRole('button', { name: /^Add usage(?: entry)?$/i }));
  expectUnresolved();
  measured(2);
  expectEstimate('$208.00', '$8,008.00', '$84.29');
  fireEvent.change(screen.getByRole('spinbutton', { name: 'Tasks per month' }), { target: { value: '200' } });
  expectEstimate('$408.00', '$8,458.00', '$89.03');
  fireEvent.change(screen.getByRole('spinbutton', { name: 'Tasks per month' }), { target: { value: '100' } });
  fireEvent.click(ai().getByRole('button', { name: /^Add usage(?: entry)?$/i }));
  measured(3, '2000000', '2', '0', '0');
  expectEstimate('$212.00', '$8,012.00', '$84.34');
  fireEvent.click(entry(2).getByRole('button', { name: /^Remove usage(?: entry)?(?: 2)?$/i }));
  expect(input(totalInputTokens, 2).value).toBe('2000000');
  expectEstimate('$204.00', '$8,004.00', '$84.25');
  fireEvent.click(entry(2).getByRole('button', { name: /^Remove usage(?: entry)?(?: 2)?$/i }));
  expectEstimate('$200.00', '$8,000.00', '$84.21');
});

test('an unknown detailed price remains incomplete without a required-field alert and recovers', () => {
  openExample();
  const price = enter('Uncached input price', '');
  fireEvent.blur(price);
  expectUnresolved();
  expect(ai().queryAllByRole('alert')).toHaveLength(0);
  enter('Uncached input price', '2');
  expectEstimate('$200.00', '$8,000.00', '$84.21');
});

test.each(['quantity', 'price'] as const)('an explicit zero %s is a known zero model cost', kind => {
  openExample();
  chooseMeasuredMonthly();
  if (kind === 'quantity') {
    enter(totalInputTokens, '0');
    enter(totalOutputTokens, '0');
  } else {
    enter('Uncached input price', '0');
    enter('Output price', '0');
  }
  expectEstimate('$0.00', '$7,800.00', '$82.11');
});

test.each([
  ['Calls per task', '25'],
  [inputTokens, '20000'],
  ['Output price', '8'],
] as const)('a negative %s withholds results immediately, has one local error after blur, and recovers', (label, recovery) => {
  openExample();
  const control = enter(label, '-1');
  expectUnresolved();
  expect(control.getAttribute('aria-invalid')).not.toBe('true');
  fireEvent.blur(control);
  expectAttachedError(control);
  expect(ai().getAllByRole('alert')).toHaveLength(1);
  enter(label, recovery);
  expect(control.getAttribute('aria-invalid')).not.toBe('true');
  expect(ai().queryAllByRole('alert')).toHaveLength(0);
  expectEstimate('$200.00', '$8,000.00', '$84.21');
});

test.each([
  ['total calls', '1.5'],
  ['measured tokens', '1.5'],
  ['total calls', '9007199254740992'],
  ['measured tokens', '9007199254740992'],
] as const)('unsupported whole-count %s %s are rejected while averages remain decimal', (kind, value) => {
  openExample();
  if (kind === 'total calls') choose('Call basis', /^Total calls per month$/i);
  else chooseMeasuredMonthly();
  const control = enter(kind === 'total calls' ? 'Calls per month' : totalInputTokens, value);
  expect(control.step).toBe('1');
  fireEvent.blur(control);
  expectAttachedError(control);
  expectUnresolved();
  enter(kind === 'total calls' ? 'Calls per month' : totalInputTokens, kind === 'total calls' ? '2500' : '50000000');
  expectEstimate('$200.00', '$8,000.00', '$84.21');
});

test.each([
  { usage: 'calls', monthly: 'Calls per month', task: 'Calls per task', replacement: '0.015', modelCost: 0.12 },
  { usage: 'measured tokens', monthly: 'Total uncached input tokens per month', task: 'Total uncached input tokens per task', replacement: '10000', modelCost: 102 },
  { usage: 'reranking', monthly: 'Search units per month', task: 'Search units per task', replacement: '4', modelCost: 0.80 },
])('an invalid monthly count for $usage carries its error into the task view and accepts a replacement', ({ usage, monthly, task, replacement, modelCost }) => {
  openExample();
  if (usage === 'calls') choose('Call basis', 'Total calls per month');
  else if (usage === 'measured tokens') chooseMeasuredMonthly();
  else {
    pickModel('Cohere Rerank 3.5');
    choose('Usage basis', 'Monthly total');
  }
  const invalid = enter(monthly, '1.5');
  fireEvent.blur(invalid);
  expectAttachedError(invalid);
  expectUnresolved();

  choose(usage === 'calls' ? 'Call basis' : 'Usage basis', 'Per task');
  const taskField = input(task);
  expect(taskField.value).toBe('');
  expectAttachedError(taskField);
  expect(entry().getByRole('alert').textContent).toMatch(/correct the monthly total.*enter a per-task quantity here/i);
  expectUnresolved();
  enter(task, replacement);
  expect(taskField.hasAttribute('aria-invalid')).toBe(false);
  expectModelCost(modelCost);
});

test('a monthly projection explains an invalid per-task model input', () => {
  openExample();
  fireEvent.blur(enter('Calls per task', '-1'));
  choose('Call basis', 'Total calls per month');
  const projected = input('Calls per month');
  expect(projected.value).toBe('');
  expectAttachedError(projected);
  expect(entry().getByRole('alert').textContent).toMatch(/correct the per-task quantity.*enter a monthly quantity here/i);
  expectUnresolved();
  enter('Calls per month', '2500');
  expectEstimate('$200.00', '$8,000.00', '$84.21');
});

test('replacing an unfinished source clears its native buffer even when the projection is empty', () => {
  openExample();
  fireEvent.change(screen.getByRole('spinbutton', { name: 'Tasks per month' }), { target: { value: '' } });
  const perTask = input('Calls per task');
  Object.defineProperty(perTask, 'validity', { configurable: true, value: { badInput: true } });
  fireEvent.input(perTask, { target: { value: '' } });
  fireEvent.blur(perTask);
  expectAttachedError(perTask);
  choose('Call basis', 'Total calls per month');

  const resetNativeValue = vi.spyOn(perTask, 'value', 'set');
  try {
    enter('Calls per month', '27');
    expect(resetNativeValue).toHaveBeenCalledWith('');
  } finally {
    resetNativeValue.mockRestore();
  }
});

test('fractional averages retain their precision instead of rounding to whole calls or tokens', () => {
  openExample();
  zeroOtherCosts();
  fireEvent.change(screen.getByRole('spinbutton', { name: 'Tasks per month' }), { target: { value: '4' } });
  fireEvent.change(screen.getByRole('spinbutton', { name: 'Accepted tasks per month' }), { target: { value: '2' } });
  enter('Calls per task', '1.5');
  enter(inputTokens, '0.5');
  enter(outputTokens, '0');
  enter('Output price', '0');
  choose('Uncached input price unit', /^per token$/i);
  enter('Uncached input price', '1');
  expectEstimate('$3.00', '$3.00', '$1.50');
});

test('token charges and CVO retain precision until displayed', () => {
  openExample();
  zeroOtherCosts();
  fireEvent.change(screen.getByRole('spinbutton', { name: 'Tasks per month' }), { target: { value: '1' } });
  fireEvent.change(screen.getByRole('spinbutton', { name: 'Accepted tasks per month' }), { target: { value: '1' } });
  choose('Uncached input price unit', /^per token$/i);
  choose('Output price unit', /^per token$/i);
  measured(1, '2', '0.002', '2', '0.002');
  // Two $0.004 charges make $0.008, displayed as $0.01 only after summing.
  expectEstimate('$0.01', '$0.01', '$0.01');
  fireEvent.change(screen.getByRole('spinbutton', { name: 'Tasks per month' }), { target: { value: '2' } });
  fireEvent.change(screen.getByRole('spinbutton', { name: 'Accepted tasks per month' }), { target: { value: '2' } });
  measured(1, '1', '0.0099', '0', '0');
  // $0.0099 / 2 is $0.00495, not the $0.005 produced from its rounded display.
  expectEstimate('$0.01', '$0.01', '$0.00495');
});

test('optional cache drafts can be disabled and restored without blocking the active formula', () => {
  openExample();
  const include = entry().getByRole('checkbox', { name: 'Include cache reads' });
  fireEvent.click(include);
  enter(/^Cache-read tokens per call$/i, '10000');
  const price = enter('Cache-read price', '-1');
  fireEvent.blur(price);
  expectAttachedError(price);
  expectUnresolved();
  fireEvent.click(include);
  expectEstimate('$200.00', '$8,000.00', '$84.21');
  expect(ai().queryAllByRole('alert')).toHaveLength(0);
  fireEvent.click(include);
  expect(input('Cache-read price').value).toBe('-1');
  expectUnresolved();
  enter('Cache-read price', '0.2');
  expectEstimate('$205.00', '$8,005.00', '$84.26');
});

test('exclusion preserves invalid detailed drafts, and re-including restores their error', () => {
  openExample();
  const price = enter('Uncached input price', '-1');
  fireEvent.blur(price);
  const excluded = ai().getByRole('checkbox', { name: /doesn.t apply/i });
  fireEvent.click(excluded);
  expect(money('Monthly cost')).toBe('$7,800.00');
  expect(money('Cost per accepted task')).toBe('$82.11');
  expect(ai().queryAllByRole('alert')).toHaveLength(0);
  expect(ai().getAllByRole('spinbutton').every(control => (control as HTMLInputElement).disabled)).toBe(true);
  fireEvent.click(excluded);
  expect(input('Uncached input price').value).toBe('-1');
  expectUnresolved();
  expect(input('Uncached input price').value).toBe('-1');
  expectUnresolved();
  enter('Uncached input price', '2');
  expectEstimate('$200.00', '$8,000.00', '$84.21');
});

test('a collapsed unresolved formula has a visible correction state and reopens its associated error', () => {
  openExample();
  const price = enter('Uncached input price', '-1');
  fireEvent.blur(price);
  fireEvent.click(ai().getByRole('button', { name: /^Hide details$/i }));
  expectUnresolved();
  expect(ai().getByText(/^Needs correction$/i).closest('[hidden]')).toBeNull();
  fireEvent.click(ai().getByRole('button', { name: /^Show details$/i }));
  expectAttachedError(input('Uncached input price'));
});

test('native malformed inference input remains invalid until corrected or deliberately cleared', () => {
  openExample();
  const price = input('Uncached input price');
  const validity = { badInput: true };
  Object.defineProperty(price, 'validity', { configurable: true, value: validity });
  fireEvent.input(price, { target: { value: '' } });
  expectUnresolved();
  expect(price.getAttribute('aria-invalid')).not.toBe('true');
  fireEvent.blur(price);
  expectAttachedError(price);
  validity.badInput = false;
  fireEvent.input(price, { target: { value: '' } });
  expectUnresolved();
  expect(ai().queryAllByRole('alert')).toHaveLength(0);
  fireEvent.click(ai().getByRole('button', { name: /^Hide details$/i }));
  expect(ai().getByText('Needs input')).toBeTruthy();
  fireEvent.click(ai().getByRole('button', { name: /^Show details$/i }));
  enter('Uncached input price', '2');
  expectEstimate('$200.00', '$8,000.00', '$84.21');
});

test.each(['calls', 'charge', 'sum'] as const)('a non-finite detailed %s reports its range and recovers', kind => {
  openExample();
  if (kind === 'calls') {
    enter('Calls per task', '1e308');
  } else {
    choose('Call basis', /^Total calls per month$/i);
    enter('Calls per month', '1');
    enter(inputTokens, '1e308');
    enter(outputTokens, '0');
    enter('Output price', '0');
    choose('Uncached input price unit', /^per token$/i);
    enter('Uncached input price', kind === 'charge' ? '10' : '1');
    if (kind === 'sum') {
      fireEvent.click(ai().getByRole('button', { name: /^Add usage(?: entry)?$/i }));
      choose('Call basis', /^Total calls per month$/i, 2);
      enter('Calls per month', '1', 2);
      enter(inputTokens, '1e308', 2);
      enter(outputTokens, '0', 2);
      enter('Output price', '0', 2);
      choose('Uncached input price unit', /^per token$/i, 2);
      enter('Uncached input price', '1', 2);
    }
  }
  expectUnresolved();
  expect(ai().getByRole('alert').textContent).toMatch(/range|too large/i);
  fireEvent.click(screen.getByRole('button', { name: /Start blank/i }));
  fireEvent.click(screen.getByRole('button', { name: /restore example/i }));
  selectMode('Monthly');
  fireEvent.click(ai().getByRole('button', { name: /^Show details$/i }));
  expectEstimate('$200.00', '$8,000.00', '$84.21');
});

test('fresh and example actions reset detailed assumptions and sources while preserving currency', () => {
  openExample();
  fireEvent.change(screen.getByRole('combobox', { name: 'Currency' }), { target: { value: 'EUR' } });
  fireEvent.click(ai().getByRole('button', { name: /^Add usage(?: entry)?$/i }));
  measured(2);
  fireEvent.click(entry().getByRole('checkbox', { name: 'Include cache reads' }));
  fireEvent.click(entry().getByRole('checkbox', { name: 'Include cache writes' }));
  choose('Uncached input price unit', /^per 1K tokens$/i);
  const price = enter('Cache-read price', '-1');
  fireEvent.blur(price);
  fireEvent.click(ai().getByRole('checkbox', { name: /doesn.t apply/i }));
  fireEvent.click(screen.getByRole('button', { name: /Start blank/i }));
  selectMode('Per task');
  expect((ai().getByRole('spinbutton', { name: /^Cost per task$/i }) as HTMLInputElement).value).toBe('');
  expect(ai().queryAllByRole('alert')).toHaveLength(0);
  expect((screen.getByRole('combobox', { name: 'Currency' }) as HTMLSelectElement).value).toBe('EUR');
  selectMode('Monthly');
  openCalculation();
  expect(input('Calls per task').value).toBe('');
  expect(input(inputTokens).value).toBe('');
  expect(input('Uncached input price').value).toBe('');
  expect(input('Output price').value).toBe('');
  expect(ai().queryByRole('group', { name: /^Usage(?: entry)? 2$/i })).toBeNull();
  expect((entry().getByRole('checkbox', { name: 'Include cache reads' }) as HTMLInputElement).checked).toBe(false);
  expect((entry().getByRole('checkbox', { name: 'Include cache writes' }) as HTMLInputElement).checked).toBe(false);
  expect((ai().getByRole('checkbox', { name: /doesn.t apply/i }) as HTMLInputElement).checked).toBe(false);
  choose('Call basis', /^Total calls per month$/i);
  expect(input('Calls per month').value).toBe('');
  chooseMeasuredMonthly();
  expect(input(totalInputTokens).value).toBe('');
  expect(input(totalOutputTokens).value).toBe('');
  fireEvent.click(screen.getByRole('button', { name: /restore example/i }));
  selectMode('Per task');
  expect((ai().getByRole('spinbutton', { name: /^Cost per task$/i }) as HTMLInputElement).value).toBe('2');
  selectMode('Monthly');
  openCalculation();
  expect(input('Calls per task').value).toBe('25');
  expect(input('Uncached input price').value).toBe('2');
  expectEstimate('€200.00', '€8,000.00', '€84.21');
  expect(money('Manual labor baseline per accepted task')).toBe('€400.00');
});

describe('Bedrock catalog', () => {
  const geo = /US geographic/i;
  const global = /Global/i;
  const other = /^Other(?:\b|$)/i;
  const generation: Array<{
    model: string;
    option?: RegExp;
    inputRate: number;
    outputRate: number;
    cache?: readonly [read: number, write5m: number, write1h?: number];
  }> = [
    // Independently transcribed USD rates per million tokens from the AWS offer files in research.md.
    { model: 'Nova Micro', inputRate: 0.035, outputRate: 0.14, cache: [0.00875, 0] },
    { model: 'Nova Lite', inputRate: 0.06, outputRate: 0.24, cache: [0.015, 0] },
    { model: 'Nova Pro', inputRate: 0.8, outputRate: 3.2, cache: [0.2, 0] },
    { model: 'Nova 2 Lite', option: geo, inputRate: 0.33, outputRate: 2.75, cache: [0.0825, 0] },
    { model: 'Nova 2 Lite', option: global, inputRate: 0.30, outputRate: 2.50, cache: [0.075, 0] },
    { model: 'Claude Haiku 5.5', option: /US geographic.*(?:up to|≤)\s*100K/i, inputRate: 0.11, outputRate: 0.55, cache: [0.011, 0.1375, 0.22] },
    { model: 'Claude Haiku 5.5', option: /Global.*(?:up to|≤)\s*100K/i, inputRate: 0.10, outputRate: 0.50, cache: [0.010, 0.125, 0.20] },
    { model: 'Claude Haiku 5.5', option: /US geographic.*(?:above|over|>)\s*100K/i, inputRate: 0.55, outputRate: 2.75, cache: [0.055, 0.6875, 1.10] },
    { model: 'Claude Haiku 5.5', option: /Global.*(?:above|over|>)\s*100K/i, inputRate: 0.50, outputRate: 2.50, cache: [0.050, 0.625, 1.00] },
    { model: 'Claude Sonnet 5.5', option: geo, inputRate: 2.20, outputRate: 11, cache: [0.11, 2.75, 4.40] },
    { model: 'Claude Sonnet 5.5', option: global, inputRate: 2, outputRate: 10, cache: [0.10, 2.50, 4.00] },
    { model: 'Claude Opus 5.5', option: geo, inputRate: 4.40, outputRate: 22, cache: [0.22, 5.50, 8.80] },
    { model: 'Claude Opus 5.5', option: global, inputRate: 4, outputRate: 20, cache: [0.20, 5, 8] },
    { model: 'Mistral Large 3', inputRate: 0.50, outputRate: 1.50 },
  ];
  const embeddings = [
    ['Titan Text Embeddings V2', 0.02],
    ['Cohere Embed English v3', 0.10],
    ['Cohere Embed Multilingual v3', 0.10],
  ] as const;
  const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

  function pickModel(name: string, option?: RegExp) {
    const namePattern = name.replaceAll('.', '\\.');
    choose('Model', new RegExp('^(?:Amazon )?' + namePattern + '$'));
    if (option) choose('Pricing option', option);
  }

  function selectedModel() {
    return (entry().getByRole('combobox', { name: 'Model' }) as HTMLSelectElement)
      .selectedOptions[0]?.textContent?.trim();
  }

  function expectQuote(label: string, rate: number, unit = '1M tokens') {
    const quote = entry().getByRole('status', { name: label }).textContent ?? '';
    const value = quote.match(/\$\s*(\d+(?:\.\d+)?)/)?.[1];
    expect(Number(value)).toBe(rate);
    expect(quote).toContain(unit);
    expect(entry().queryByRole('spinbutton', { name: label })).toBeNull();
  }

  function expectModelCost(amount: number) {
    expect(ai().getByLabelText('Cost per month', { exact: true }).textContent?.trim()).toBe(usd.format(amount));
  }

  function currency(value: string) {
    fireEvent.change(screen.getByRole('combobox', { name: 'Currency' }), { target: { value } });
  }

  test('opens the original manual example and groups the twelve supported Bedrock models', () => {
    render(createElement(App));
    expect(money('Cost per accepted task')).toBe('$84.21');
    expect(screen.queryByRole('combobox', { name: 'Model' })).toBeNull();
    selectMode('Monthly');
    openCalculation();
    const model = entry().getByRole('combobox', { name: 'Model' }) as HTMLSelectElement;
    expect(selectedModel()).toMatch(other);
    const presets = Array.from(model.options).filter(option => !option.disabled && !other.test(option.text));
    expect(presets.every(option => option.parentElement?.tagName === 'OPTGROUP')).toBe(true);
    expect(presets.map(option => option.text.replace(/^Amazon /, '')).sort()).toEqual([
      ...new Set(generation.map(fixture => fixture.model)),
      ...embeddings.map(([name]) => name),
      'Cohere Rerank 3.5',
    ].sort());
    expect(input('Uncached input price').value).toBe('2');
    expect(input('Output price').value).toBe('8');
    expectEstimate('$200.00', '$8,000.00', '$84.21');
  });

  test.each(generation)('prices $model ($option) with the verified meters', ({ model, option, inputRate, outputRate, cache }) => {
    openExample();
    if (model === 'Claude Haiku 5.5' && option?.test('Over 100K')) enter(inputTokens, '100001');
    pickModel(model, option);
    expectQuote('Uncached input price', inputRate);
    expectQuote('Output price', outputRate);
    chooseMeasuredMonthly();
    enter(totalInputTokens, '2000000');
    enter(totalOutputTokens, '500000');
    // Quantities cover many requests. Even Haiku's short-prompt band can have millions of monthly tokens.
    const uncachedAndOutput = inputRate * 2 + outputRate / 2;
    expectModelCost(uncachedAndOutput);
    if (cache) {
      const [read, write5m, write1h] = cache;
      fireEvent.click(entry().getByRole('checkbox', { name: 'Include cache reads' }));
      fireEvent.click(entry().getByRole('checkbox', { name: 'Include cache writes' }));
      enter(/^Total cache-read tokens per month$/i, '1000000');
      enter(/^Total cache-write tokens per month$/i, '1000000');
      if (write1h !== undefined) choose('Cache write duration', /^5 minutes$/i);
      expectQuote('Cache-read price', read);
      expectQuote('Cache-write price', write5m);
      expectModelCost(uncachedAndOutput + read + write5m);
      if (write1h !== undefined) {
        choose('Cache write duration', /^1 hour$/i);
        expectQuote('Cache-write price', write1h);
        expectQuote('Cache-read price', read);
        expectModelCost(uncachedAndOutput + read + write1h);
      } else {
        expect(entry().queryByRole('option', { name: '1 hour' })).toBeNull();
      }
    }
  });

  test.each(embeddings)('prices %s with input tokens and no output or cache charges', (model, rate) => {
    openExample();
    pickModel(model);
    expectQuote('Input price', rate);
    chooseMeasuredMonthly();
    enter(/^Total input tokens per month$/i, '10000000');
    expect(entry().queryByRole('spinbutton', { name: totalOutputTokens })).toBeNull();
    expect(entry().queryByRole('checkbox', { name: /Include cache/ })).toBeNull();
    expect(entry().queryByRole('status', { name: 'Output price' })).toBeNull();
    expectModelCost(rate * 10);
    choose('Model', other);
    expect(input(/^Total input tokens per month$/i).value).toBe('10000000');
    expect(Number(input('Input price').value)).toBe(rate);
    expect(entry().queryByRole('spinbutton', { name: /output (?:price|tokens)/i })).toBeNull();
    expectModelCost(rate * 10);
  });

  test('reranking uses billed search units and preserves their authored basis and manual fallback', () => {
    openExample();
    pickModel('Cohere Rerank 3.5');
    expectQuote('Search unit price', 0.002, 'search unit');
    expect(entry().queryByRole('combobox', { name: 'Token quantities' })).toBeNull();
    expect(entry().queryByRole('spinbutton', { name: /tokens/i })).toBeNull();
    expect(input('Search units per task').value).toBe('');
    expectUnresolved();
    enter('Search units per task', '4');
    expectModelCost(0.80);
    choose('Usage basis', 'Monthly total');
    const projectedMonth = entry().getByRole('spinbutton', {
      name: 'Search units per month', description: /projected from per task/i,
    }) as HTMLInputElement;
    expect(projectedMonth.value).toBe('400');
    enter('Search units per month', '600');
    expectModelCost(1.20);
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Tasks per month' }), { target: { value: '200' } });
    expectModelCost(1.20);
    const partial = enter('Search units per month', '600.5');
    fireEvent.blur(partial);
    expectAttachedError(partial);
    expectUnresolved('$8,050.00');
    enter('Search units per month', '600');
    choose('Usage basis', 'Per task');
    const projectedTask = entry().getByRole('spinbutton', {
      name: 'Search units per task', description: /projected from monthly total/i,
    }) as HTMLInputElement;
    expect(projectedTask.value).toBe('3');
    expectModelCost(1.20);
    choose('Model', other);
    expect(input('Search units per task').value).toBe('3');
    expect(Number(input('Search unit price').value)).toBe(0.002);
    enter('Search unit price', '0.003');
    expectModelCost(1.80);
  });

  test('reranking retains unfinished native quantity edits and validates its manual price locally', () => {
    openExample();
    pickModel('Cohere Rerank 3.5');
    enter('Search units per task', '0.125');
    choose('Usage basis', 'Monthly total');
    const projection = input('Search units per month');
    expect(projection.value).toBe('12.5');
    expect(projection.validity.stepMismatch).toBe(false);
    const quantity = enter('Search units per month', '400');
    const quantityValidity = { badInput: true };
    Object.defineProperty(quantity, 'validity', { configurable: true, value: quantityValidity });
    fireEvent.input(quantity, { target: { value: '' } });
    fireEvent.blur(quantity);
    expectAttachedError(quantity);
    expectUnresolved();

    pickModel('Titan Text Embeddings V2');
    expect(entry().queryByRole('spinbutton', { name: 'Search units per month' })).toBeNull();
    expectModelCost(1);
    pickModel('Cohere Rerank 3.5');
    expect(input('Search units per month')).toBe(quantity);
    expect(quantity.validity.badInput).toBe(true);
    expectAttachedError(quantity);
    quantityValidity.badInput = false;
    enter('Search units per month', '400');
    expectModelCost(0.80);

    choose('Model', other);
    const price = input('Search unit price');
    expect(currencyPrefix('Search unit price')).toBe('$');
    const priceValidity = { badInput: true };
    Object.defineProperty(price, 'validity', { configurable: true, value: priceValidity });
    fireEvent.input(price, { target: { value: '' } });
    fireEvent.blur(price);
    expectAttachedError(price);
    expectUnresolved();
    priceValidity.badInput = false;
    enter('Search unit price', '0.003');
    expect(price.hasAttribute('aria-invalid')).toBe(false);
    expectModelCost(1.20);
  });

  test('changing a route keeps quantities and quotes the correct N. Virginia source and profile', () => {
    openExample();
    pickModel('Nova 2 Lite', geo);
    expectModelCost(50.875);
    const options = entry().getByRole('combobox', { name: 'Pricing option' });
    expect(within(options).queryByRole('option', { name: /in.region|Batch|Flex|Priority/i })).toBeNull();
    choose('Pricing option', global);
    expect(input('Calls per task').value).toBe('25');
    expect(input(inputTokens).value).toBe('20000');
    expect(input(outputTokens).value).toBe('5000');
    expectEstimate('$46.25', '$7,846.25', '$82.59');
    fireEvent.click(entry().getByText('Pricing details', { selector: 'summary' }));
    for (const detail of [/us-east-1|N\. Virginia/i, /global\.amazon\.nova-2-lite-v1:0/i, /Standard/i, /(?:Checked|Effective)/i]) {
      expect(entry().getAllByText(detail).length).toBeGreaterThan(0);
    }
    expect(entry().getAllByRole('link').some(link => /^https:\/\/(?:aws\.amazon\.com|pricing\.us-east-1\.amazonaws\.com)\//.test(link.getAttribute('href') ?? ''))).toBe(true);
    choose('Model', other);
    expect(input(inputTokens).value).toBe('20000');
    expect(input(outputTokens).value).toBe('5000');
    expect(Number(input('Uncached input price').value)).toBe(0.30);
    expect(Number(input('Output price').value)).toBe(2.50);
    expectEstimate('$46.25', '$7,846.25', '$82.59');
    enter('Uncached input price', '1');
    expectEstimate('$81.25', '$7,881.25', '$82.96');
  });

  test('unsupported retained cache usage is unresolved until explicitly corrected', () => {
    openExample();
    pickModel('Claude Sonnet 5.5', global);
    fireEvent.click(entry().getByRole('checkbox', { name: 'Include cache writes' }));
    enter('Cache-write tokens per call', '5000');
    choose('Cache write duration', /^1 hour$/i);
    expectModelCost(275);
    pickModel('Nova 2 Lite', global);
    expect(input('Cache-write tokens per call').value).toBe('5000');
    const duration = entry().getByRole('combobox', { name: 'Cache write duration' });
    expect(duration.getAttribute('aria-invalid')).toBe('true');
    expect(entry().getByRole('alert').textContent).toMatch(/(?:cache|duration).*(?:Other|5 minutes)/i);
    expectUnresolved();
    choose('Cache write duration', /^5 minutes$/i);
    expectQuote('Cache-write price', 0);
    expectModelCost(46.25);
    enter('Cache-write tokens per call', '');
    expectUnresolved();
    enter('Cache-write tokens per call', '5000');
    pickModel('Mistral Large 3');
    expectUnresolved();
    expect(input('Cache-write tokens per call').value).toBe('5000');
    const enabled = entry().getByRole('checkbox', { name: 'Include cache writes' });
    expect((enabled as HTMLInputElement).checked).toBe(true);
    fireEvent.click(enabled);
    expectModelCost(43.75);
  });

  test('an unsupported cache-write duration has one accessible recovery beside its selector', () => {
    openExample();
    pickModel('Claude Sonnet 5.5', global);
    fireEvent.click(entry().getByRole('checkbox', { name: 'Include cache writes' }));
    enter('Cache-write tokens per call', '5000');
    choose('Cache write duration', /^1 hour$/i);
    pickModel('Nova 2 Lite', global);

    const duration = entry().getByRole('combobox', { name: 'Cache write duration' });
    const describedBy = duration.getAttribute('aria-describedby')?.split(/\s+/) ?? [];
    const recovery = describedBy.map(id => document.getElementById(id)).find(element => element?.getAttribute('role') === 'alert');
    expect(duration.getAttribute('aria-invalid')).toBe('true');
    expect(recovery?.textContent).toMatch(/unpriced.*5 minutes/i);
    expect(recovery?.parentElement?.className).toMatch(/cache-duration/i);
    expect(entry().getAllByRole('alert')).toHaveLength(1);

    choose('Cache write duration', /^5 minutes$/i);
    expect(duration.hasAttribute('aria-invalid')).toBe(false);
    expect(entry().queryAllByRole('alert')).toHaveLength(0);
    expectModelCost(46.25);
  });

  test('a currency mismatch retains the USD preset and offers blank manual prices in EUR', () => {
    openExample();
    pickModel('Claude Sonnet 5.5', global);
    expectEstimate('$225.00', '$8,025.00', '$84.47');
    currency('EUR');
    expect(selectedModel()).toBe('Claude Sonnet 5.5');
    expectQuote('Uncached input price', 2);
    expect(entry().getByRole('alert').textContent).toMatch(/USD.*EUR|EUR.*USD/i);
    expect(input(inputTokens).value).toBe('20000');
    expectUnresolved('€7,800.00');
    currency('USD');
    expectEstimate('$225.00', '$8,025.00', '$84.47');
    currency('EUR');
    choose('Model', other);
    expect(input(inputTokens).value).toBe('20000');
    expect(input(outputTokens).value).toBe('5000');
    expect(input('Uncached input price').value).toBe('');
    expect(input('Output price').value).toBe('');
    expect(currencyPrefix('Uncached input price')).toBe('€');
    enter('Uncached input price', '1');
    enter('Output price', '3');
    expectEstimate('€87.50', '€7,887.50', '€83.03');
    currency('USD');
    expect(selectedModel()).toMatch(other);
    expectEstimate('$87.50', '$7,887.50', '$83.03');
  });

  test('reset clears catalog entries and returns the example to Other in the selected currency', () => {
    openExample();
    pickModel('Nova Pro');
    currency('EUR');
    fireEvent.click(screen.getByRole('button', { name: 'Start blank' }));
    selectMode('Monthly');
    openCalculation();
    expect(selectedModel()).toMatch(other);
    expect(input(inputTokens).value).toBe('');
    expect(input('Uncached input price').value).toBe('');
    fireEvent.click(screen.getByRole('button', { name: 'Restore example' }));
    selectMode('Monthly');
    openCalculation();
    expect(selectedModel()).toMatch(other);
    expect(input('Uncached input price').value).toBe('2');
    expect(input('Output price').value).toBe('8');
    expectEstimate('€200.00', '€8,000.00', '€84.21');
  });
});
