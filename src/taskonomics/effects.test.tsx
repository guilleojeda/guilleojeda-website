// @vitest-environment jsdom
import { createElement } from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import App from './App';

afterEach(cleanup);

const category = 'Downstream consequences';
const categories = ['AI model usage', 'Finding information', 'Infrastructure', 'Automated checks', 'Human work', 'Corrections & fallback', category, 'Additional costs'];
const labels = ['Actual / expected incidents', 'Incremental cost per incident', 'Additional remediation cost'] as const;
type Label = typeof labels[number];

function selectMode(mode: 'Per task' | 'Monthly') {
  fireEvent.click(screen.getByRole('radio', { name: mode }));
}

function renderMonthly() {
  render(createElement(App));
  selectMode('Monthly');
}

function group() {
  return within(screen.getByRole('group', { name: category }));
}
function row(index = 1) {
  return within(group().getByRole('group', { name: `Consequence ${index}` }));
}
function field(label: Label, index = 1) {
  const name = label === labels[0]
    ? /^Actual \/ expected incidents per (?:task|month)$/i
    : label === labels[2]
      ? /^Additional remediation cost per (?:task|month)$/i
      : label;
  return row(index).getByRole('spinbutton', { name }) as HTMLInputElement;
}
function change(label: Label, value: string, index = 1) {
  const input = field(label, index);
  fireEvent.change(input, { target: { value } });
  return input;
}
function fill(incidents: string, price: string, fixed: string, index = 1) {
  const current = row(index);
  for (const label of ['Incident basis', 'Remediation basis']) {
    const basis = current.getByRole('combobox', { name: label });
    if ((basis as HTMLSelectElement).value !== 'month') fireEvent.change(basis, { target: { value: 'month' } });
  }
  change(labels[0], incidents, index);
  change(labels[1], price, index);
  change(labels[2], fixed, index);
}
function open() {
  const controls = group();
  const toggle = controls.queryByRole('button', { name: /^(?:Show details|Monthly details)$/i });
  if (toggle) fireEvent.click(toggle);
  const addItems = controls.queryByRole('button', { name: 'Add items' });
  if (addItems) fireEvent.click(addItems);
}
function add() {
  fireEvent.click(group().getByRole('button', { name: 'Add consequence' }));
}
function remove(index: number) {
  fireEvent.click(row(index).getByRole('button', { name: 'Remove consequence' }));
}
function results() {
  return within(screen.getByRole('region', { name: 'Results' }));
}
function money(label: string) {
  return results().getByLabelText(label, { exact: true }).textContent?.trim() ?? '';
}
function cost() {
  return group().getByLabelText('Cost per month', { exact: true }).textContent?.trim() ?? '';
}
function unresolved(subtotal = '$7,900.00') {
  expect(cost()).toBe('—');
  expect(money('Known subtotal')).toBe(subtotal);
  expect(results().queryByLabelText('Monthly cost', { exact: true })).toBeNull();
  expect(money('Cost per accepted task')).not.toMatch(/\d|NaN|Infinity/);
}
function status(text: string) {
  expect(group().getAllByText(text).length).toBeGreaterThan(0);
}
function attachedError(input: HTMLInputElement) {
  expect(input.getAttribute('aria-invalid')).toBe('true');
  const alerts = (input.getAttribute('aria-describedby')?.split(/\s+/) ?? [])
    .map(id => document.getElementById(id)).filter(element => element?.getAttribute('role') === 'alert');
  expect(alerts).toHaveLength(1);
  expect(alerts[0]?.textContent?.trim()).toBeTruthy();
}
function workItems(value: string) {
  fireEvent.change(screen.getByRole('spinbutton', { name: /^Tasks per month(?:\s*\(N\))?$/i }), { target: { value } });
}
function accepted(value: string) {
  fireEvent.change(screen.getByRole('spinbutton', { name: /^(?:Accepted tasks per month|Expected accepted tasks\/month)(?:\s*\(A\))?$/i }), { target: { value } });
}
function laborRate(value: string) {
  if (!screen.queryByRole('spinbutton', { name: /hourly labor cost/i })) {
    fireEvent.click(screen.getByRole('button', { name: /^Manual comparison$/i }));
  }
  fireEvent.change(screen.getByRole('spinbutton', { name: /hourly labor cost/i }), { target: { value } });
}
function freshZeroCosts() {
  render(createElement(App));
  fireEvent.click(screen.getByRole('button', { name: 'Start blank' }));
  selectMode('Per task');
  for (const name of categories) {
    fireEvent.change(within(screen.getByRole('group', { name })).getByRole('spinbutton', { name: 'Cost per task' }), { target: { value: '0' } });
  }
  selectMode('Monthly');
  workItems('2');
  accepted('2');
}
function example(currency = '$') {
  expect(money('Monthly cost')).toBe(currency + '8,000.00');
  expect(money('Cost per accepted task')).toBe(currency + '84.21');
  expect(money('Manual labor baseline per accepted task')).toBe(currency + '400.00');
}

test('the report consequence opens with three numeric inputs and preserves its existing estimate', () => {
  renderMonthly();
  example();
  open();
  expect(field(labels[0]).value).toBe('1');
  expect(field(labels[1]).value).toBe('100');
  expect(field(labels[2]).value).toBe('0');
  for (const label of labels) {
    expect(field(label).type).toBe('number');
    expect(field(label).step).toBe('any');
  }
  expect(row().getAllByRole('spinbutton')).toHaveLength(4);
  expect(row().getByRole('spinbutton', { name: 'Share attributable to this workload (%)' })).toBeTruthy();
  expect(row().queryByRole('textbox')).toBeNull();
  expect(row().getByRole('combobox', { name: 'Incident basis' })).toBeTruthy();
  expect(row().getByRole('combobox', { name: 'Remediation basis' })).toBeTruthy();
  expect(group().getByRole('button', { name: /^Hide details$/i })).toBeTruthy();
  expect(cost()).toBe('$100.00');
  expect(group().getByLabelText('Downstream consequences contribution').textContent).toBe('1.3% of total');
  expect(screen.queryByText(/illustrative example/i)).toBeNull();
  example();
});

test('fractional expected incidents, incremental prices and fixed-only costs do not depend on workflow counts or labor rates', () => {
  renderMonthly();
  open();
  fill('2.5', '40', '10');
  add();
  fill('0.25', '200', '5', 2);
  expect(cost()).toBe('$165.00');
  expect(money('Monthly cost')).toBe('$8,065.00');
  expect(money('Cost per accepted task')).toBe('$84.89');
  add();
  fill('0', '0', '25', 3);
  expect(cost()).toBe('$190.00');
  expect(money('Monthly cost')).toBe('$8,090.00');
  workItems('200');
  accepted('50');
  expect(cost()).toBe('$190.00');
  expect(field(labels[0]).value).toBe('2.5');
  expect(money('Cost per accepted task')).toBe('$170.80');
  laborRate('70');
  expect(cost()).toBe('$190.00');
  expect(money('Monthly cost')).toBe('$11,340.00');
  expect(money('Manual labor baseline per accepted task')).toBe('$560.00');
  fireEvent.change(screen.getByRole('spinbutton', { name: /manual hours per accepted task/i }), { target: { value: '-1' } });
  expect(money('Monthly cost')).toBe('$11,340.00');
  laborRate('-1');
  expect(cost()).toBe('$190.00');
  expect(results().queryByLabelText('Monthly cost')).toBeNull();
  expect(results().queryByLabelText('Manual labor baseline per accepted task')).toBeNull();
  laborRate('50');
  expect(cost()).toBe('$190.00');
  expect(money('Monthly cost')).toBe('$8,540.00');
  for (const value of ['', '-1']) {
    workItems(value);
    expect(cost()).toBe('$190.00');
    expect(results().queryByLabelText('Monthly cost')).toBeNull();
    expect(money('Cost per accepted task')).not.toMatch(/\d|NaN|Infinity/);
  }
  workItems('200');
  for (const value of ['', '-1', '201']) {
    accepted(value);
    expect(cost()).toBe('$190.00');
    expect(money('Monthly cost')).toBe('$8,540.00');
    expect(money('Cost per accepted task')).not.toMatch(/\d|NaN|Infinity/);
  }
  accepted('0');
  expect(money('Monthly cost')).toBe('$8,540.00');
  expect(money('Cost per accepted task')).toBe('—');
  expect(results().getByText(/No accepted tasks/)).toBeTruthy();
  accepted('95');
  expect(money('Cost per accepted task')).toBe('$89.89');
});

test('blank consequences withhold the whole category and removal preserves remaining drafts, IDs and errors', () => {
  renderMonthly();
  open();
  fill('2.5', '40', '10');
  add();
  unresolved();
  fill('0.25', '200', '5', 2);
  add();
  fill('0', '0', '25', 3);
  expect(cost()).toBe('$190.00');
  const thirdFixed = change(labels[2], '-1', 3);
  fireEvent.blur(thirdFixed);
  attachedError(thirdFixed);
  remove(2);
  expect(field(labels[2], 2)).toBe(thirdFixed);
  attachedError(thirdFixed);
  unresolved();
  change(labels[2], '25', 2);
  expect(cost()).toBe('$135.00');
  expect(money('Monthly cost')).toBe('$8,035.00');
  remove(1);
  expect(field(labels[2])).toBe(thirdFixed);
  expect(field(labels[2]).value).toBe('25');
  expect(cost()).toBe('$25.00');
  expect(money('Cost per accepted task')).toBe('$83.42');
  const lastRemove = row().queryByRole('button', { name: 'Remove consequence' });
  expect(lastRemove === null || lastRemove.matches(':disabled')).toBe(true);
  add();
  change(labels[2], '-1');
  fireEvent.blur(thirdFixed);
  status('Needs correction');
  unresolved();
  change(labels[2], '25');
  status('Needs input');
  remove(2);
  expect(cost()).toBe('$25.00');
});

test('calculated consequences retain their drafts through collapse and exclusion, then recover from active errors', () => {
  renderMonthly();
  open();
  example();
  fill('2', '250', '25');
  fireEvent.click(group().getByRole('button', { name: 'Hide details' }));
  accepted('50');
  expect(cost()).toBe('$525.00');
  expect(money('Monthly cost')).toBe('$8,425.00');
  expect(money('Cost per accepted task')).toBe('$168.50');
  fireEvent.click(group().getByRole('button', { name: 'Show details' }));
  expect(field(labels[2]).value).toBe('25');
  const fixed = change(labels[2], '-1');
  fireEvent.blur(fixed);
  attachedError(fixed);
  unresolved();
  const excluded = group().getByRole('checkbox', { name: /doesn.t apply/i });
  fireEvent.click(excluded);
  expect(cost()).toBe('$0.00');
  expect(money('Monthly cost')).toBe('$7,900.00');
  for (const label of labels) expect(field(label).matches(':disabled')).toBe(true);
  expect(group().getByRole('button', { name: 'Add consequence' }).matches(':disabled')).toBe(true);
  expect(group().queryByRole('alert')).toBeNull();
  fireEvent.click(excluded);
  attachedError(fixed);
  unresolved();
  change(labels[2], '25');
  accepted('95');
  expect(cost()).toBe('$525.00');
  expect(money('Cost per accepted task')).toBe('$88.68');
});

test('incident and fixed remediation bases remain independent when only incident activity scales with N', () => {
  renderMonthly();
  open();
  const incidentBasis = row().getByRole('combobox', { name: 'Incident basis' });
  const remediationBasis = row().getByRole('combobox', { name: 'Remediation basis' });
  expect((incidentBasis as HTMLSelectElement).value).toBe('month');
  expect((remediationBasis as HTMLSelectElement).value).toBe('month');

  change(labels[2], '25');
  expect(field(labels[2]).value).toBe('25');
  expect(cost()).toBe('$125.00');
  expect(money('Monthly cost')).toBe('$8,025.00');

  // This scenario is intended to scale incident activity at $1 per incident.
  change(labels[1], '1');
  expect(cost()).toBe('$26.00');
  expect(money('Monthly cost')).toBe('$7,926.00');

  fireEvent.change(incidentBasis, { target: { value: 'task' } });
  expect(field(labels[0]).value).toBe('0.01');
  expect(field(labels[2]).value).toBe('25');
  expect((remediationBasis as HTMLSelectElement).value).toBe('month');
  expect(cost()).toBe('$26.00');
  expect(money('Monthly cost')).toBe('$7,926.00');

  change(labels[0], '2');
  expect(cost()).toBe('$225.00');
  expect(money('Monthly cost')).toBe('$8,125.00');
  workItems('200');
  expect(cost()).toBe('$425.00');
  expect(field(labels[0]).value).toBe('2');
  expect(field(labels[2]).value).toBe('25');
  expect((remediationBasis as HTMLSelectElement).value).toBe('month');
  expect(money('Monthly cost')).toBe('$8,775.00');
});

test.each(labels)('%s is required even with zero multipliers, accepts decimals and shows an attached error after blur', label => {
  freshZeroCosts();
  open();
  fill('0', '0', '0');
  expect(cost()).toBe('$0.00');
  expect(money('Cost per accepted task')).toBe('$0.00');
  const input = change(label, '-1');
  expect(input.getAttribute('aria-invalid')).not.toBe('true');
  status('Needs correction');
  unresolved('$0.00');
  fireEvent.blur(input);
  attachedError(input);
  expect(input.value).toBe('-1');
  change(label, '0.5');
  expect(input.getAttribute('aria-invalid')).not.toBe('true');
  expect(cost()).toBe(label === labels[2] ? '$0.50' : '$0.00');
  change(label, '');
  unresolved('$0.00');
  status('Needs input');
  expect(group().queryByRole('alert')).toBeNull();
  change(label, '0');
  expect(cost()).toBe('$0.00');
});

test('native unfinished consequence input survives collapse and exclusion, then replacement and reset clear it', () => {
  renderMonthly();
  open();
  const incidents = field(labels[0]);
  Object.defineProperty(incidents, 'validity', { configurable: true, value: { badInput: true } });
  fireEvent.input(incidents, { target: { value: '' } });
  fireEvent.blur(incidents);
  attachedError(incidents);
  unresolved();
  fireEvent.click(group().getByRole('button', { name: 'Hide details' }));
  status('Needs correction');
  fireEvent.click(group().getByRole('button', { name: 'Show details' }));
  expect(field(labels[0])).toBe(incidents);
  const excluded = group().getByRole('checkbox', { name: /doesn.t apply/i });
  fireEvent.click(excluded);
  expect(incidents.matches(':disabled')).toBe(true);
  expect(cost()).toBe('$0.00');
  fireEvent.click(excluded);
  expect(field(labels[0])).toBe(incidents);
  attachedError(incidents);
  selectMode('Per task');
  const replacement = group().getByRole('spinbutton', { name: 'Cost per task' }) as HTMLInputElement;
  fireEvent.change(replacement, { target: { value: '2' } });
  selectMode('Monthly');
  expect(group().queryByRole('spinbutton', { name: labels[0] })).toBeNull();
  expect(replacement.value).toBe('2');
  expect(money('Monthly cost')).toBe('$8,100.00');
  fireEvent.click(screen.getByRole('button', { name: 'Start blank' }));
  selectMode('Monthly');
  open();
  expect(field(labels[0])).not.toBe(incidents);
  expect(field(labels[0]).validity.badInput).toBe(false);
  expect(field(labels[0]).value).toBe('');
  expect(group().queryByRole('alert')).toBeNull();
});

test('fresh and report-example actions reset consequence entries, validation, sources and exclusions while retaining currency', () => {
  renderMonthly();
  open();
  fill('2.5', '40', '10');
  add();
  fill('0', '0', '-1', 2);
  fireEvent.blur(field(labels[2], 2));
  attachedError(field(labels[2], 2));
  fireEvent.click(group().getByRole('checkbox', { name: /doesn.t apply/i }));
  fireEvent.change(screen.getByRole('combobox', { name: 'Currency' }), { target: { value: 'EUR' } });
  fireEvent.click(screen.getByRole('button', { name: 'Start blank' }));
  selectMode('Per task');
  expect((screen.getByRole('combobox', { name: 'Currency' }) as HTMLSelectElement).value).toBe('EUR');
  expect((group().getByRole('spinbutton', { name: 'Cost per task' }) as HTMLInputElement).value).toBe('');
  expect((group().getByRole('checkbox', { name: /doesn.t apply/i }) as HTMLInputElement).checked).toBe(false);
  selectMode('Monthly');
  open();
  expect(group().getAllByRole('group', { name: /^Consequence \d+$/ })).toHaveLength(1);
  for (const label of labels) expect(field(label).value).toBe('');
  expect(screen.queryAllByRole('alert')).toHaveLength(0);
  expect(screen.queryByText(/illustrative example/i)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Restore example' }));
  selectMode('Monthly');
  expect(group().getByRole('button', { name: 'Show details' })).toBeTruthy();
  open();
  expect(field(labels[0]).value).toBe('1');
  expect(field(labels[1]).value).toBe('100');
  expect(field(labels[2]).value).toBe('0');
  expect(cost()).toBe('€100.00');
  expect(screen.queryByText(/illustrative example/i)).toBeNull();
  example('€');
});

test('incident products, fixed costs, category sums and CVO retain precision until display', () => {
  freshZeroCosts();
  open();
  fill('0.2', '0.02', '0');
  add();
  fill('0.2', '0.02', '0', 2);
  expect(cost()).toBe('$0.01');
  expect(money('Monthly cost')).toBe('$0.01');
  expect(money('Cost per accepted task')).toBe('$0.004');
  remove(2);
  change(labels[2], '0.004');
  expect(cost()).toBe('$0.01');
  expect(money('Cost per accepted task')).toBe('$0.004');
  fill('0.3', '0.033', '0');
  expect(cost()).toBe('$0.01');
  expect(money('Cost per accepted task')).toBe('$0.00495');
});

test('finite incident amounts remain usable and overflowing products, row additions and category sums recover', () => {
  renderMonthly();
  open();
  fill('1e308', '1', '0');
  expect(Number(cost().replace(/[$,]/g, '')) / 1e308).toBeCloseTo(1, 12);
  change(labels[1], '2');
  unresolved();
  expect(group().getByRole('alert').textContent).toMatch(/range|too large/i);
  fill('1', '1e308', '1e308');
  unresolved();
  expect(group().getByRole('alert').textContent).toMatch(/range|too large/i);
  change(labels[2], '0');
  expect(Number(cost().replace(/[$,]/g, '')) / 1e308).toBeCloseTo(1, 12);
  add();
  fill('1', '1e308', '0', 2);
  unresolved();
  expect(group().getByRole('alert').textContent).toMatch(/range|too large/i);
  remove(2);
  expect(Number(cost().replace(/[$,]/g, '')) / 1e308).toBeCloseTo(1, 12);
  fill('0', '1e308', '25');
  expect(cost()).toBe('$25.00');
  expect(group().queryByRole('alert')).toBeNull();
});

test('all seven detailed calculators keep independent controls through the shared workload and exclusions', () => {
  renderMonthly();
  const detailedCategories = categories.filter(name => name !== 'Additional costs');
  for (const name of detailedCategories) {
    fireEvent.click(within(screen.getByRole('group', { name })).getByRole('button', { name: 'Show details' }));
  }
  const targets = detailedCategories.map(name => within(screen.getByRole('group', { name }))
    .getByRole('button', { name: 'Hide details' }).getAttribute('aria-controls'));
  expect(targets.every(Boolean)).toBe(true);
  expect(new Set(targets).size).toBe(7);
  for (const target of targets) expect(document.getElementById(target ?? '')).toBeTruthy();
  const ids = Array.from(document.querySelectorAll('[id]'), element => element.id);
  expect(new Set(ids).size).toBe(ids.length);
  example();
  workItems('200');
  expect(cost()).toBe('$100.00');
  expect(money('Monthly cost')).toBe('$8,450.00');
  laborRate('60');
  expect(money('Monthly cost')).toBe('$9,850.00');
  expect(money('Cost per accepted task')).toBe('$103.68');
  fill('2', '250', '25');
  expect(cost()).toBe('$525.00');
  expect(money('Monthly cost')).toBe('$10,275.00');
  expect(money('Cost per accepted task')).toBe('$108.16');
  workItems('300');
  laborRate('70');
  expect(field(labels[0]).value).toBe('2');
  expect(cost()).toBe('$525.00');
  expect(money('Monthly cost')).toBe('$12,125.00');
  expect(money('Cost per accepted task')).toBe('$127.63');
  expect(money('Manual labor baseline per accepted task')).toBe('$560.00');
  for (const name of [category, 'AI model usage', 'Corrections & fallback']) {
    const fields = within(screen.getByRole('group', { name }));
    const excluded = fields.getByRole('checkbox', { name: /doesn.t apply/i });
    fireEvent.click(excluded);
    fireEvent.click(excluded);
    expect(fields.getByRole('button', { name: 'Hide details' })).toBeTruthy();
  }
  expect(money('Monthly cost')).toBe('$12,125.00');
  expect(money('Cost per accepted task')).toBe('$127.63');
});
