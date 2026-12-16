// @vitest-environment jsdom
import { createElement } from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import App from './App';

afterEach(cleanup);

const forms = [
  { name: 'Human work', row: 'Activity', add: 'Add activity', remove: 'Remove activity', items: 'Activities per month', taskItems: 'Activities per task', minutes: 'Minutes per item', itemValue: '100', cost: '$5,000.00', subtotal: '$3,000.00', quickTotal: '$3,123.00' },
  { name: 'Corrections & fallback', row: 'Rework', add: 'Add rework', remove: 'Remove activity', items: 'Corrections per month', taskItems: 'Corrections per task', minutes: 'Extra minutes per item', itemValue: '20', cost: '$2,000.00', subtotal: '$6,000.00', quickTotal: '$6,123.00' },
] as const;
type LaborForm = typeof forms[number];
const human = forms[0];
const rework = forms[1];
const allCategories = ['AI model usage', 'Finding information', 'Infrastructure', 'Automated checks', human.name, rework.name, 'Downstream consequences', 'Additional costs'];

function selectMode(mode: 'Per task' | 'Monthly') {
  fireEvent.click(screen.getByRole('radio', { name: mode }));
}

function renderMonthly() {
  render(createElement(App));
  selectMode('Monthly');
}

function group(form: LaborForm) {
  return within(screen.getByRole('group', { name: form.name }));
}
function row(form: LaborForm, index = 1) {
  return within(group(form).getByRole('group', { name: form.row + ' ' + index }));
}
function field(form: LaborForm, label: string, index = 1) {
  const current = row(form, index);
  if (label === form.items || label === 'Fallbacks per month' || label === 'Remaining minutes per item' || label === 'Extra minutes per item') {
    const basis = current.getByRole('combobox', { name: 'Activity basis' });
    if ((basis as HTMLSelectElement).value !== 'month') fireEvent.change(basis, { target: { value: 'month' } });
  } else if (label === 'Fee amount') {
    const basis = current.getByRole('combobox', { name: 'Fee basis' });
    if ((basis as HTMLSelectElement).value !== 'month') fireEvent.change(basis, { target: { value: 'month' } });
  }
  const name = label === form.items ? /^(?:Activities|Corrections) per (?:task|month)$/i
    : label === 'Fallbacks per month' ? /^Fallbacks per (?:task|month)$/i
      : label === 'Fee amount' ? /^Fee amount per (?:task|month)$/i
        : label;
  return current.getByRole('spinbutton', { name }) as HTMLInputElement;
}
function set(form: LaborForm, label: string, value: string, index = 1) {
  const input = field(form, label, index);
  fireEvent.change(input, { target: { value } });
  return input;
}
function choose(form: LaborForm, label: string, option: string, index = 1) {
  const select = row(form, index).getByRole('combobox', { name: label });
  const selected = within(select).getByRole('option', { name: option }) as HTMLOptionElement;
  fireEvent.change(select, { target: { value: selected.value } });
}
function selected(form: LaborForm, label: string, index = 1) {
  const select = row(form, index).getByRole('combobox', { name: label }) as HTMLSelectElement;
  return select.selectedOptions[0]?.textContent;
}
function open(form: LaborForm) {
  const controls = group(form);
  const toggle = controls.queryByRole('button', { name: /^(?:Show details|Monthly details)$/i });
  if (toggle) fireEvent.click(toggle);
  const addItems = controls.queryByRole('button', { name: 'Add items' });
  if (addItems) fireEvent.click(addItems);
}
function add(form: LaborForm) {
  fireEvent.click(group(form).getByRole('button', { name: form.add }));
}
function remove(form: LaborForm, index: number) {
  fireEvent.click(row(form, index).getByRole('button', { name: form.remove }));
}
function result() {
  return within(screen.getByRole('region', { name: 'Results' }));
}
function money(label: string) {
  return result().getByLabelText(label, { exact: true }).textContent?.trim() ?? '';
}
function cost(form: LaborForm) {
  return group(form).getByLabelText('Cost per month', { exact: true }).textContent?.trim() ?? '';
}
function status(form: LaborForm, text: string) {
  expect(group(form).getAllByText(text).length).toBeGreaterThan(0);
}
function unresolved(form: LaborForm, subtotal: string = form.subtotal) {
  expect(cost(form)).toBe('—');
  expect(money('Known subtotal')).toBe(subtotal);
  expect(result().queryByLabelText('Monthly cost', { exact: true })).toBeNull();
  expect(money('Cost per accepted task')).not.toMatch(/\d|NaN|Infinity/);
}
function workItems(value: string) {
  fireEvent.change(screen.getByRole('spinbutton', { name: /^Tasks per month(?:\s*\(N\))?$/i }), { target: { value } });
}
function accepted(value: string) {
  fireEvent.change(screen.getByRole('spinbutton', { name: /^(?:Accepted tasks per month|Expected accepted tasks\/month)(?:\s*\(A\))?$/i }), { target: { value } });
}
function sharedEditor() {
  if (!screen.queryByRole('spinbutton', { name: /hourly labor cost/i })) {
    fireEvent.click(screen.getByRole('button', { name: /^Manual comparison$/i }));
  }
  return screen.getByRole('spinbutton', { name: /hourly labor cost/i }) as HTMLInputElement;
}
function sharedRate(value: string) {
  const editor = sharedEditor();
  fireEvent.change(editor, { target: { value } });
  return editor;
}
function manualHours(value: string) {
  sharedEditor();
  const input = screen.getByRole('spinbutton', { name: /manual hours per accepted task/i });
  fireEvent.change(input, { target: { value } });
}
function custom(form: LaborForm, value: string, index = 1) {
  choose(form, 'Hourly rate', 'Custom rate', index);
  return set(form, 'Custom hourly rate', value, index);
}

test('added human work and rework fields have independent labels and custom rates', () => {
  renderMonthly();
  open(human);
  open(rework);
  add(human);
  add(rework);
  const reviewRate = custom(human, '65', 2);
  const correctionRate = custom(rework, '120', 2);
  const correctionSelector = row(rework, 2).getByRole('combobox', { name: 'Hourly rate' }) as HTMLSelectElement;
  expect(correctionSelector.labels?.[0]?.control).toBe(correctionSelector);
  expect(reviewRate.labels?.[0]?.control).toBe(reviewRate);
  expect(correctionRate.labels?.[0]?.control).toBe(correctionRate);
  expect(reviewRate.value).toBe('65');
  expect(correctionRate.value).toBe('120');
});

function attachedError(input: HTMLInputElement) {
  expect(input.getAttribute('aria-invalid')).toBe('true');
  const errors = (input.getAttribute('aria-describedby')?.split(/\s+/) ?? [])
    .map(id => document.getElementById(id)).filter(element => element?.getAttribute('role') === 'alert');
  expect(errors).toHaveLength(1);
  expect(errors[0]?.textContent?.trim()).toBeTruthy();
}
function freshZeroCosts() {
  render(createElement(App));
  fireEvent.click(screen.getByRole('button', { name: 'Start blank' }));
  selectMode('Per task');
  for (const name of allCategories) {
    const quick = within(screen.getByRole('group', { name })).getByRole('spinbutton', { name: 'Cost per task' });
    fireEvent.change(quick, { target: { value: '0' } });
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

test('the two labor calculators open the illustrative report without changing its costs', () => {
  renderMonthly();
  example();
  for (const name of allCategories) {
    const controls = within(screen.getByRole('group', { name }));
    expect(controls.getByRole('button', { name: name === 'Additional costs' ? 'Add items' : /^Show details$/i })).toBeTruthy();
  }
  for (const form of forms) {
    open(form);
    expect(field(form, form.items).value).toBe(form.itemValue);
    expect(selected(form, 'Hourly rate')).toBe('Shared rate');
    expect(row(form).getByLabelText('Shared hourly rate').textContent).toContain('$50.00');
    expect(row(form).queryByRole('spinbutton', { name: 'Custom hourly rate' })).toBeNull();
    expect(cost(form)).toBe(form.cost);
  }
  expect(field(human, human.minutes).value).toBe('60');
  expect(field(rework, rework.minutes).value).toBe('120');
  expect(selected(rework, 'Work type')).toBe('Correction');
  expect(row(human).queryByRole('combobox', { name: 'Work type' })).toBeNull();
  expect(screen.queryByText(/illustrative example/i)).toBeNull();
  example();
});

test('human and correction activity bases project equivalent monthly counts without repricing', () => {
  renderMonthly();
  open(human);
  open(rework);
  example();
  choose(human, 'Activity basis', 'Per task');
  choose(rework, 'Activity basis', 'Per task');
  expect(field(human, human.taskItems).value).toBe('1');
  expect(field(rework, rework.taskItems).value).toBe('0.2');
  expect(cost(human)).toBe('$5,000.00');
  expect(cost(rework)).toBe('$2,000.00');
  expect(money('Monthly cost')).toBe('$8,000.00');
  choose(human, 'Activity basis', 'Monthly total');
  choose(rework, 'Activity basis', 'Monthly total');
  expect(field(human, human.items).value).toBe('100');
  expect(field(rework, rework.items).value).toBe('20');
  example();
});

test('shared edits focus the one editor and update inherited labor while custom rates stay independent', async () => {
  renderMonthly();
  forms.forEach(open);
  fireEvent.click(row(human).getByRole('button', { name: 'Edit shared hourly rate' }));
  const editor = sharedEditor();
  await waitFor(() => expect(document.activeElement).toBe(editor));
  expect(screen.getAllByRole('spinbutton', { name: /hourly labor cost/i })).toHaveLength(1);
  sharedRate('60');
  expect(cost(human)).toBe('$6,000.00');
  expect(cost(rework)).toBe('$2,400.00');
  expect(money('Monthly cost')).toBe('$9,400.00');
  expect(money('Cost per accepted task')).toBe('$98.95');
  expect(money('Manual labor baseline per accepted task')).toBe('$480.00');

  custom(human, '80');
  expect(money('Monthly cost')).toBe('$11,400.00');
  expect(money('Cost per accepted task')).toBe('$120.00');
  sharedRate('70');
  expect(cost(human)).toBe('$8,000.00');
  expect(cost(rework)).toBe('$2,800.00');
  expect(money('Monthly cost')).toBe('$11,800.00');
  expect(money('Cost per accepted task')).toBe('$124.21');
  expect(money('Manual labor baseline per accepted task')).toBe('$560.00');

  choose(human, 'Hourly rate', 'Shared rate');
  expect(cost(human)).toBe('$7,000.00');
  expect(money('Monthly cost')).toBe('$10,800.00');
  expect(money('Cost per accepted task')).toBe('$113.68');
  choose(human, 'Hourly rate', 'Custom rate');
  expect(field(human, 'Custom hourly rate').value).toBe('80');
  expect(cost(human)).toBe('$8,000.00');
  fireEvent.click(row(rework).getByRole('button', { name: 'Edit shared hourly rate' }));
  await waitFor(() => expect(document.activeElement).toBe(editor));
  expect(screen.getAllByRole('spinbutton', { name: /hourly labor cost/i })).toHaveLength(1);
});

test.each(forms)('$name retains explicit labor counts through collapse and N/A validation', form => {
  renderMonthly();
  open(form);
  fireEvent.click(group(form).getByRole('button', { name: 'Hide details' }));
  workItems('200');
  expect(cost(form)).toBe(form.cost);
  expect(money('Monthly cost')).toBe('$8,450.00');
  accepted('50');
  expect(money('Cost per accepted task')).toBe('$169.00');
  for (const missingOrInvalid of ['', '-1']) {
    workItems(missingOrInvalid);
    expect(cost(form)).toBe(form.cost);
    expect(result().queryByLabelText('Monthly cost')?.textContent ?? '').not.toMatch(/\d|NaN|Infinity/);
    expect(money('Cost per accepted task')).not.toMatch(/\d|NaN|Infinity/);
  }
  workItems('200');
  accepted('0');
  expect(money('Monthly cost')).toBe('$8,450.00');
  expect(money('Cost per accepted task')).toBe('—');
  expect(screen.getByRole('region', { name: 'Results' }).textContent).toContain('No accepted tasks');
  accepted('95');
  fireEvent.click(group(form).getByRole('button', { name: 'Show details' }));
  expect(field(form, form.items).value).toBe(form.itemValue);
  expect(cost(form)).toBe(form.cost);
  workItems('100');
  example();
});

test('human activities add separate rates and retain values and errors after middle/first removal', () => {
  renderMonthly();
  open(human);
  sharedRate('60');
  set(human, human.items, '4');
  set(human, human.minutes, '7.5');
  add(human);
  unresolved(human, '$3,400.00');
  set(human, human.items, '3', 2);
  set(human, human.minutes, '20', 2);
  custom(human, '90', 2);
  expect(cost(human)).toBe('$120.00');
  expect(money('Monthly cost')).toBe('$3,520.00');
  expect(money('Cost per accepted task')).toBe('$37.05');
  add(human);
  set(human, human.items, '1', 3);
  custom(human, '0', 3);
  const thirdMinutes = set(human, human.minutes, '-1', 3);
  fireEvent.blur(thirdMinutes);
  attachedError(thirdMinutes);
  remove(human, 2);
  expect(field(human, human.items, 2).value).toBe('1');
  expect(field(human, human.minutes, 2)).toBe(thirdMinutes);
  attachedError(field(human, human.minutes, 2));
  unresolved(human, '$3,400.00');
  set(human, human.minutes, '0', 2);
  expect(cost(human)).toBe('$30.00');
  remove(human, 1);
  expect(field(human, human.items).value).toBe('1');
  expect(cost(human)).toBe('$0.00');
  const lastRemove = row(human).queryByRole('button', { name: human.remove });
  expect(lastRemove === null || lastRemove.matches(':disabled')).toBe(true);
});

test('correction, fallback and external fees retain distinct drafts and sum only their active work', () => {
  renderMonthly();
  open(rework);
  sharedRate('60');
  set(rework, rework.items, '10');
  set(rework, rework.minutes, '30');
  add(rework);
  choose(rework, 'Work type', 'Manual fallback', 2);
  set(rework, 'Fallbacks per month', '5', 2);
  set(rework, 'Remaining minutes per item', '120', 2);
  custom(rework, '90', 2);
  add(rework);
  choose(rework, 'Work type', 'External fee', 3);
  set(rework, 'Fee amount', '125', 3);
  expect(cost(rework)).toBe('$1,325.00');
  expect(money('Monthly cost')).toBe('$8,325.00');
  expect(money('Cost per accepted task')).toBe('$87.63');

  sharedRate('80');
  expect(cost(rework)).toBe('$1,425.00');
  expect(money('Monthly cost')).toBe('$10,425.00');
  expect(money('Cost per accepted task')).toBe('$109.74');
  sharedRate('60');
  choose(rework, 'Work type', 'Manual fallback');
  expect(field(rework, 'Fallbacks per month').value).toBe('');
  expect(field(rework, 'Remaining minutes per item').value).toBe('');
  set(rework, 'Fallbacks per month', '2');
  set(rework, 'Remaining minutes per item', '15');
  expect(cost(rework)).toBe('$1,055.00');
  choose(rework, 'Work type', 'Correction');
  expect(field(rework, rework.items).value).toBe('10');
  expect(field(rework, rework.minutes).value).toBe('30');
  choose(rework, 'Work type', 'Correction', 2);
  expect(field(rework, rework.items, 2).value).toBe('');
  set(rework, rework.items, '1', 2);
  set(rework, rework.minutes, '60', 2);
  expect(selected(rework, 'Hourly rate', 2)).toBe('Custom rate');
  expect(field(rework, 'Custom hourly rate', 2).value).toBe('90');
  expect(cost(rework)).toBe('$515.00');
  choose(rework, 'Work type', 'Manual fallback', 2);
  expect(field(rework, 'Fallbacks per month', 2).value).toBe('5');
  expect(cost(rework)).toBe('$1,325.00');
  remove(rework, 2);
  expect(field(rework, 'Fee amount', 2).value).toBe('125');
  expect(cost(rework)).toBe('$425.00');
  remove(rework, 1);
  open(human);
  custom(human, '60');
  sharedRate('-1');
  expect(cost(rework)).toBe('$125.00');
  expect(money('Monthly cost')).toBe('$7,125.00');
  expect(money('Cost per accepted task')).toBe('$75.00');
  expect(result().queryByLabelText('Manual labor baseline per accepted task')).toBeNull();
  fireEvent.click(group(rework).getByRole('checkbox', { name: /doesn.t apply/i }));
  expect(field(rework, 'Fee amount').matches(':disabled')).toBe(true);
  expect(cost(rework)).toBe('$0.00');
  fireEvent.click(group(rework).getByRole('checkbox', { name: /doesn.t apply/i }));
  expect(field(rework, 'Fee amount').value).toBe('125');
  expect(cost(rework)).toBe('$125.00');
});

test.each(forms)('$name exclusion preserves custom-rate drafts and their errors', form => {
  renderMonthly();
  open(form);
  const rate = custom(form, '-1');
  fireEvent.blur(rate);
  attachedError(rate);
  unresolved(form);
  const excluded = group(form).getByRole('checkbox', { name: /doesn.t apply/i });
  fireEvent.click(excluded);
  expect(cost(form)).toBe('$0.00');
  expect(rate.matches(':disabled')).toBe(true);
  expect(group(form).queryByRole('alert')).toBeNull();
  fireEvent.click(excluded);
  expect(field(form, 'Custom hourly rate')).toBe(rate);
  attachedError(rate);
  unresolved(form);
  set(form, 'Custom hourly rate', '50');
  expect(cost(form)).toBe(form.cost);
  example();
});

test.each(forms)('$name requires all active values, validates whole counts, and recovers from field-local errors', form => {
  freshZeroCosts();
  open(form);
  custom(form, '');
  const items = set(form, form.items, '-1');
  fireEvent.blur(items);
  attachedError(items);
  status(form, 'Needs correction');
  unresolved(form, '$0.00');
  set(form, form.items, '0');
  status(form, 'Needs input');
  set(form, form.minutes, '0');
  unresolved(form, '$0.00');
  set(form, 'Custom hourly rate', '0');
  expect(cost(form)).toBe('$0.00');
  expect(money('Monthly cost')).toBe('$0.00');
  expect(money('Cost per accepted task')).toBe('$0.00');
  expect(items.type).toBe('number');
  expect(items.step).toBe('1');
  for (const invalidCount of ['0.5', '9007199254740992']) {
    set(form, form.items, invalidCount);
    fireEvent.blur(items);
    attachedError(items);
    expect(items.value).toBe(invalidCount);
  }
  set(form, form.items, '0');
  const minutes = set(form, form.minutes, '-1');
  expect(minutes.step).toBe('any');
  expect(minutes.getAttribute('aria-invalid')).not.toBe('true');
  fireEvent.blur(minutes);
  attachedError(minutes);
  set(form, form.minutes, '0.5');
  expect(minutes.getAttribute('aria-invalid')).not.toBe('true');
  const rate = set(form, 'Custom hourly rate', '-1');
  expect(rate.step).toBe('any');
  fireEvent.blur(rate);
  attachedError(rate);
  set(form, 'Custom hourly rate', '1');
  set(form, form.minutes, '');
  unresolved(form, '$0.00');
  expect(group(form).queryByRole('alert')).toBeNull();
  set(form, form.minutes, '0');
  expect(cost(form)).toBe('$0.00');
});

test('external fee is decimal money and ignores invalid inactive labor and rate drafts', () => {
  renderMonthly();
  open(rework);
  open(human);
  custom(human, '50');
  const count = set(rework, rework.items, '-1');
  fireEvent.blur(count);
  custom(rework, '-1');
  choose(rework, 'Work type', 'External fee');
  unresolved(rework);
  set(rework, 'Fee amount', '0');
  sharedRate('-1');
  expect(cost(rework)).toBe('$0.00');
  expect(money('Monthly cost')).toBe('$6,000.00');
  const fee = set(rework, 'Fee amount', '-0.5');
  expect(fee.type).toBe('number');
  expect(fee.step).toBe('any');
  fireEvent.blur(fee);
  attachedError(fee);
  expect(fee.value).toBe('-0.5');
  set(rework, 'Fee amount', '0.125');
  expect(cost(rework)).toBe('$0.13');
  expect(money('Cost per accepted task')).toBe('$63.16');
  set(rework, 'Fee amount', '');
  unresolved(rework);
  expect(group(rework).queryByRole('alert')).toBeNull();
  set(rework, 'Fee amount', '125');
  choose(rework, 'Work type', 'Correction');
  unresolved(rework);
  status(rework, 'Needs correction');
  choose(rework, 'Work type', 'External fee');
  expect(field(rework, 'Fee amount').value).toBe('125');
  expect(cost(rework)).toBe('$125.00');
});

test('a shared rate is required only by active inheriting labor, including zero-quantity rows', () => {
  renderMonthly();
  forms.forEach(open);
  const rate = sharedRate('');
  expect(cost(human)).toBe('—');
  expect(cost(rework)).toBe('—');
  expect(money('Known subtotal')).toBe('$1,000.00');
  sharedRate('0');
  expect(cost(human)).toBe('$0.00');
  expect(cost(rework)).toBe('$0.00');
  expect(money('Monthly cost')).toBe('$1,000.00');
  sharedRate('-1');
  fireEvent.blur(rate);
  attachedError(rate);
  expect(money('Known subtotal')).toBe('$1,000.00');
  set(human, human.items, '0');
  expect(cost(human)).toBe('—');
  sharedRate('60');
  expect(cost(human)).toBe('$0.00');
  expect(cost(rework)).toBe('$2,400.00');
  expect(money('Monthly cost')).toBe('$3,400.00');
});

test('custom-rate categories remain complete with a missing or invalid shared rate', () => {
  renderMonthly();
  forms.forEach(open);
  custom(human, '80');
  custom(rework, '40');
  for (const value of ['-1', '']) {
    sharedRate(value);
    expect(cost(human)).toBe('$8,000.00');
    expect(cost(rework)).toBe('$1,600.00');
    expect(money('Monthly cost')).toBe('$10,600.00');
    expect(money('Cost per accepted task')).toBe('$111.58');
    expect(result().queryByLabelText('Manual labor baseline per accepted task')).toBeNull();
  }
});

test('invalid or missing manual hours and baseline-only overflow do not invalidate inherited labor', () => {
  renderMonthly();
  forms.forEach(open);
  for (const hours of ['-1', '', '1e308']) {
    manualHours(hours);
    expect(cost(human)).toBe('$5,000.00');
    expect(cost(rework)).toBe('$2,000.00');
    expect(money('Monthly cost')).toBe('$8,000.00');
    expect(money('Cost per accepted task')).toBe('$84.21');
    expect(result().queryByLabelText('Manual labor baseline per accepted task')).toBeNull();
  }
  manualHours('8');
  example();
});

test('fresh and example actions reset every labor draft, validation state and exclusion while retaining currency', () => {
  renderMonthly();
  forms.forEach(open);
  const invalidItems = set(human, human.items, '0.5');
  fireEvent.blur(invalidItems);
  custom(human, '80');
  add(human);
  choose(rework, 'Work type', 'Manual fallback');
  set(rework, 'Fallbacks per month', '5');
  set(rework, 'Remaining minutes per item', '20');
  custom(rework, '40');
  choose(rework, 'Work type', 'External fee');
  set(rework, 'Fee amount', '125');
  fireEvent.click(group(rework).getByRole('checkbox', { name: /doesn.t apply/i }));
  fireEvent.change(screen.getByRole('combobox', { name: 'Currency' }), { target: { value: 'EUR' } });
  fireEvent.click(screen.getByRole('button', { name: 'Start blank' }));
  selectMode('Per task');
  for (const form of forms) {
    expect((group(form).getByRole('checkbox', { name: /doesn.t apply/i }) as HTMLInputElement).checked).toBe(false);
    expect((group(form).getByRole('spinbutton', { name: 'Cost per task' }) as HTMLInputElement).value).toBe('');
  }
  selectMode('Monthly');
  for (const form of forms) {
    open(form);
    expect(group(form).getAllByRole('group', { name: new RegExp('^' + form.row + ' [0-9]+$') })).toHaveLength(1);
    expect(field(form, form.items).value).toBe('');
    expect(field(form, form.minutes).value).toBe('');
    expect(selected(form, 'Hourly rate')).toBe('Shared rate');
    choose(form, 'Hourly rate', 'Custom rate');
    expect(field(form, 'Custom hourly rate').value).toBe('');
    choose(form, 'Hourly rate', 'Shared rate');
  }
  selectMode('Monthly');
  expect(sharedEditor().value).toBe('');
  expect((screen.getByRole('combobox', { name: 'Currency' }) as HTMLSelectElement).value).toBe('EUR');
  expect(selected(rework, 'Work type')).toBe('Correction');
  choose(rework, 'Work type', 'Manual fallback');
  expect(field(rework, 'Fallbacks per month').value).toBe('');
  expect(field(rework, 'Remaining minutes per item').value).toBe('');
  choose(rework, 'Work type', 'External fee');
  expect(field(rework, 'Fee amount').value).toBe('');
  expect(screen.queryAllByRole('alert')).toHaveLength(0);
  fireEvent.click(screen.getByRole('button', { name: 'Restore example' }));
  selectMode('Monthly');
  for (const form of forms) open(form);
  expect(field(human, human.items).value).toBe('100');
  expect(field(human, human.minutes).value).toBe('60');
  expect(field(rework, rework.items).value).toBe('20');
  expect(field(rework, rework.minutes).value).toBe('120');
  expect(selected(rework, 'Work type')).toBe('Correction');
  expect(selected(human, 'Hourly rate')).toBe('Shared rate');
  expect(sharedEditor().value).toBe('50');
  expect(screen.queryByText(/illustrative example/i)).toBeNull();
  example('€');
});

test('labor sums and CVO use unrounded fractional time and rates', () => {
  freshZeroCosts();
  open(human);
  set(human, human.items, '1');
  set(human, human.minutes, '0.24');
  custom(human, '1');
  add(human);
  set(human, human.items, '1', 2);
  set(human, human.minutes, '0.24', 2);
  custom(human, '1', 2);
  expect(cost(human)).toBe('$0.01');
  expect(money('Monthly cost')).toBe('$0.01');
  expect(money('Cost per accepted task')).toBe('$0.004');
  remove(human, 2);
  set(human, human.minutes, '0.594');
  expect(cost(human)).toBe('$0.01');
  expect(money('Cost per accepted task')).toBe('$0.00495');
});

test.each(forms)('$name normalizes finite extreme labor and recovers from charge and category overflow', form => {
  renderMonthly();
  open(form);
  set(form, form.items, '1');
  set(form, form.minutes, '1e308');
  custom(form, '10');
  expect(Number(cost(form).replace(/[$,]/g, '')) / (1e308 / 6)).toBeCloseTo(1, 12);
  set(form, 'Custom hourly rate', '1e308');
  unresolved(form);
  expect(group(form).getByRole('alert').textContent).toMatch(/range|too large/i);
  set(form, form.minutes, '60');
  expect(Number(cost(form).replace(/[$,]/g, '')) / 1e308).toBeCloseTo(1, 12);
  add(form);
  set(form, form.items, '1', 2);
  set(form, form.minutes, '60', 2);
  custom(form, '1e308', 2);
  unresolved(form);
  expect(group(form).getByRole('alert').textContent).toMatch(/range|too large/i);
  remove(form, 2);
  expect(Number(cost(form).replace(/[$,]/g, '')) / 1e308).toBeCloseTo(1, 12);
  set(form, 'Custom hourly rate', '0');
  expect(cost(form)).toBe('$0.00');
  expect(group(form).queryByRole('alert')).toBeNull();
});

test('native unfinished labor input survives type, rate, collapse and exclusion, then replacement and reset clear it', () => {
  renderMonthly();
  open(rework);
  const minutes = field(rework, rework.minutes);
  Object.defineProperty(minutes, 'validity', { configurable: true, value: { badInput: true } });
  fireEvent.input(minutes, { target: { value: '' } });
  fireEvent.blur(minutes);
  attachedError(minutes);
  unresolved(rework);
  choose(rework, 'Work type', 'External fee');
  set(rework, 'Fee amount', '125');
  choose(rework, 'Work type', 'Correction');
  expect(field(rework, rework.minutes)).toBe(minutes);
  attachedError(minutes);
  fireEvent.click(group(rework).getByRole('button', { name: 'Hide details' }));
  fireEvent.click(group(rework).getByRole('button', { name: 'Show details' }));
  expect(field(rework, rework.minutes).validity.badInput).toBe(true);
  const excluded = group(rework).getByRole('checkbox', { name: /doesn.t apply/i });
  fireEvent.click(excluded);
  expect(minutes.matches(':disabled')).toBe(true);
  fireEvent.click(excluded);
  expect(field(rework, rework.minutes)).toBe(minutes);
  attachedError(minutes);
  selectMode('Per task');
  const replacement = group(rework).getByRole('spinbutton', { name: 'Cost per task' }) as HTMLInputElement;
  fireEvent.change(replacement, { target: { value: '3' } });
  selectMode('Monthly');
  expect(group(rework).queryByRole('spinbutton', { name: rework.minutes })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Start blank' }));
  selectMode('Monthly');
  open(rework);
  expect(field(rework, rework.minutes)).not.toBe(minutes);
  expect(field(rework, rework.minutes).validity.badInput).toBe(false);
  expect(field(rework, rework.minutes).value).toBe('');
  expect(group(rework).queryByRole('alert')).toBeNull();

  open(human);
  choose(human, 'Hourly rate', 'Custom rate');
  const customRate = field(human, 'Custom hourly rate');
  Object.defineProperty(customRate, 'validity', { configurable: true, value: { badInput: true } });
  fireEvent.input(customRate, { target: { value: '' } });
  fireEvent.blur(customRate);
  attachedError(customRate);
  choose(human, 'Hourly rate', 'Shared rate');
  expect(customRate.disabled).toBe(true);
  expect(customRate.validity.badInput).toBe(true);
  choose(human, 'Hourly rate', 'Custom rate');
  expect(field(human, 'Custom hourly rate')).toBe(customRate);
  attachedError(customRate);
});

test('six detailed calculators have unique targets and respond only to their actual shared inputs', () => {
  renderMonthly();
  for (const name of allCategories.slice(0, 6)) {
    fireEvent.click(within(screen.getByRole('group', { name })).getByRole('button', { name: 'Show details' }));
  }
  const targets = allCategories.slice(0, 6).map(name => within(screen.getByRole('group', { name }))
    .getByRole('button', { name: 'Hide details' }).getAttribute('aria-controls'));
  expect(targets.every(Boolean)).toBe(true);
  expect(new Set(targets).size).toBe(6);
  for (const target of targets) expect(document.getElementById(target ?? '')).toBeTruthy();
  const ids = Array.from(document.querySelectorAll('[id]'), element => element.id);
  expect(new Set(ids).size).toBe(ids.length);
  workItems('200');
  expect(cost(human)).toBe('$5,000.00');
  expect(cost(rework)).toBe('$2,000.00');
  expect(money('Monthly cost')).toBe('$8,450.00');
  expect(money('Cost per accepted task')).toBe('$88.95');
  sharedRate('60');
  expect(cost(human)).toBe('$6,000.00');
  expect(cost(rework)).toBe('$2,400.00');
  expect(money('Monthly cost')).toBe('$9,850.00');
  expect(money('Cost per accepted task')).toBe('$103.68');
  expect(money('Manual labor baseline per accepted task')).toBe('$480.00');
  expect(field(human, human.items).value).toBe('100');
  expect(field(rework, rework.items).value).toBe('20');
  accepted('50');
  expect(money('Monthly cost')).toBe('$9,850.00');
  expect(money('Cost per accepted task')).toBe('$197.00');
});

