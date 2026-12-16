// @vitest-environment jsdom
import { createElement } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import App from './App';

// These scenarios exercise the approved estimate contract through the real App.
// Labels may be repaired without changing the actions, arithmetic or forbidden effects.
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const categories = [
  'AI model usage', 'Finding information', 'Infrastructure', 'Automated checks',
  'Human work', 'Corrections & fallback', 'Downstream consequences', 'Additional costs',
] as const;
type Category = typeof categories[number];
type Scope = ReturnType<typeof within>;

const group = (name: Category) => within(screen.getByRole('group', { name }));
const results = () => within(screen.getByRole('region', { name: 'Results' }));
const numeric = (scope: Scope, name: string | RegExp) => scope.getByRole('spinbutton', { name }) as HTMLInputElement;
const amount = (name: Category) => numeric(group(name), /^(?:Cost per task|Cost per month|Amount|Quick estimate)$/i);
const cvo = () => results().getByLabelText('Cost per accepted task', { exact: true }).textContent?.trim();
const spend = (basis: 'task' | 'month') => results().getByLabelText(basis === 'task' ? 'Cost per task' : 'Monthly cost', { exact: true }).textContent?.trim();

function edit(input: HTMLElement, value: string) {
  fireEvent.change(input, { target: { value } });
  fireEvent.blur(input);
}
function mode(name: 'Per task' | 'Monthly') {
  fireEvent.click(screen.getByRole('radio', { name }));
}
function choose(scope: Scope, label: string | RegExp, option: string | RegExp) {
  const select = scope.getByRole('combobox', { name: label });
  const choice = within(select).getByRole('option', { name: option }) as HTMLOptionElement;
  fireEvent.change(select, { target: { value: choice.value } });
}
function fresh(costs: readonly string[] = ['0', '0', '0', '0', '0', '0', '0', '0'], acceptance = '80') {
  render(createElement(App));
  fireEvent.click(screen.getByRole('button', { name: 'Start blank' }));
  expect((screen.getByRole('radio', { name: 'Per task' }) as HTMLInputElement).checked).toBe(true);
  categories.forEach((name, index) => edit(amount(name), costs[index]!));
  edit(screen.getByRole('spinbutton', { name: /^Acceptance \(%\)$/i }), acceptance);
}
function monthly(n: string, a?: string) {
  mode('Monthly');
  edit(screen.getByRole('spinbutton', { name: /^Tasks per month$/i }), n);
  if (a !== undefined) edit(screen.getByRole('spinbutton', { name: /^(?:Expected )?Accepted tasks(?: per |\/)month$/i }), a);
}
function totalBasis(name: Category, basis: 'task' | 'month') {
  choose(group(name), /^(?:Cost|Amount) basis$/i, basis === 'task' ? /(?:per task|\/task)$/i : /(?:per month|\/month)$/i);
}
function openDetails(name: Category) {
  const fields = group(name);
  const show = fields.queryByRole('button', { name: /^(?:Monthly details|Show (?:calculation|items|details)|Calculate(?: in detail)?)$/i });
  if (show) fireEvent.click(show);
  else expect(fields.getByRole('button', { name: /^Hide (?:calculation|items|details)$/i })).toBeTruthy();
}
function subtotal(expected: string) {
  expect(results().getByLabelText('Known subtotal', { exact: true }).textContent?.trim()).toBe(expected);
  expect(cvo()).toBe('—');
}
function mixed() {
  fresh(['1', '0', '0', '0', '0', '0', '0', '0']);
  monthly('1000', '800');
  totalBasis('Additional costs', 'month');
  edit(amount('Additional costs'), '200');
}
function setShare(fields: Scope, value: string) {
  const label = /(?:share attributable|workload share|workflow share)/i;
  if (!fields.queryByRole('spinbutton', { name: label })) {
    fireEvent.click(fields.queryByRole('button', { name: /(?:share|allocat)/i })
      ?? fields.getByText(/share|allocat/i, { selector: 'summary' }));
  }
  edit(numeric(fields, label), value);
}
function share(name: Category, value: string) { setShare(group(name), value); }
function excluded(name: Category) {
  fireEvent.click(group(name).getByRole('checkbox', { name: /doesn.t apply/i }));
}
function whatIf() { fireEvent.click(results().getByText('What if?', { selector: 'summary' })); }
function clipboard(writeText: (text: string) => Promise<void>) {
  vi.stubGlobal('navigator', Object.assign(Object.create(navigator) as Navigator, { clipboard: { writeText } }));
}
afterEach(() => vi.unstubAllGlobals());

test('copied custom corrections describe both CVOs and preserve the manual labor baseline in both views', async () => {
  render(createElement(App));
  const copied: string[] = [];
  clipboard(async text => { copied.push(text); });
  whatIf();
  fireEvent.click(results().getByRole('button', { name: 'Custom comparison' }));
  edit(results().getByRole('slider', { name: 'Model cost change' }), '-50');
  edit(results().getByRole('slider', { name: 'Correction cost change' }), '-10');
  expect(results().getByLabelText('Hypothetical cost per accepted task').textContent).toBe('$81.05');
  fireEvent.click(results().getByRole('button', { name: 'Copy estimate' }));
  await waitFor(() => expect(copied).toHaveLength(1));
  expect(copied[0]).toContain('Metric: Cost per Verified Outcome (CVO).');
  expect(copied[0]).toContain('correction cost change -10%');
  expect(copied[0]).toContain('Hypothetical Corrections & fallback: $18.00 per task.');
  expect(copied[0]).toContain('Manual labor baseline: $400.00 per accepted task');
  mode('Monthly');
  edit(results().getByRole('slider', { name: 'Correction cost change' }), '10');
  fireEvent.click(results().getByRole('button', { name: 'Copy estimate' }));
  await waitFor(() => expect(copied).toHaveLength(2));
  expect(copied[1]).toContain('Cost per accepted task: $84.21');
  expect(copied[1]).toContain('Hypothetical cost per accepted task: $85.26');
  expect(copied[1]).toContain('Hypothetical Corrections & fallback: $2,200.00 per month.');
  expect(cvo()).toBe('$84.21');
});

test('the report opens as eight compact task amounts and keeps its economics in both views', () => {
  render(createElement(App));
  expect((screen.getByRole('radio', { name: 'Per task' }) as HTMLInputElement).checked).toBe(true);
  expect(screen.queryByRole('spinbutton', { name: /^Tasks per month$/i })).toBeNull();
  expect(numeric(screen, /^Acceptance \(%\)$/i).value).toBe('95');
  expect(categories.map(name => Number(amount(name).value))).toEqual([2, 1, 5, 1, 50, 20, 1, 0]);
  expect(spend('task')).toBe('$80.00');
  expect(cvo()).toBe('$84.21');
  expect(results().getByLabelText(/Manual labor baseline per accepted (?:task|outcome)/).textContent?.trim()).toBe('$400.00');
  expect(screen.queryByText(/Illustrative example.*100 reports/)).toBeNull();
  for (const label of ['Task', 'Acceptance standard', 'Measurement period']) expect(screen.queryByLabelText(label)).toBeNull();
  for (let turn = 0; turn < 5; turn++) {
    mode('Monthly');
    expect(numeric(screen, /^Tasks per month$/i).value).toBe('100');
    expect(numeric(screen, /^Accepted tasks(?: per |\/)month$/i).value).toBe('95');
    expect(spend('month')).toBe('$8,000.00');
    expect(cvo()).toBe('$84.21');
    mode('Per task');
    expect(spend('task')).toBe('$80.00');
    expect(cvo()).toBe('$84.21');
  }
});

test('a fresh task estimate needs no fabricated volume, baseline or monthly counts', () => {
  fresh(['1', '2', '3', '4', '5', '6', '7', '8']);
  expect(spend('task')).toBe('$36.00');
  expect(cvo()).toBe('$45.00');
  mode('Monthly');
  expect(numeric(screen, /^Tasks per month$/i).value).toBe('');
  expect(cvo()).toBe('$45.00');
  expect(results().queryByLabelText('Monthly cost')?.textContent?.trim() ?? '—').toBe('—');
  mode('Per task');
  expect(amount('Additional costs').value).toBe('8');
  expect(cvo()).toBe('$45.00');
});

test('zero per-task costs keep a valid unit result without inventing monthly costs at unknown volume', async () => {
  fresh();
  expect(cvo()).toBe('$0.00');
  mode('Monthly');
  expect(numeric(screen, /^Tasks per month$/i).value).toBe('');
  expect(results().queryByLabelText('Monthly cost', { exact: true })).toBeNull();
  expect(results().getByLabelText('Known subtotal', { exact: true }).textContent?.trim()).toBe('$0.00');
  expect(results().getByText('Complete all cost entries to see the mix.', { exact: true })).toBeTruthy();
  expect(results().queryByLabelText('AI model usage share', { exact: true })).toBeNull();

  const copied: string[] = [];
  clipboard(async text => { copied.push(text); });
  const copy = () => fireEvent.click(results().getByRole('button', { name: /^Copy estimate$/ }));
  copy();
  await waitFor(() => expect(copied).toHaveLength(1));
  expect(copied[0]).not.toMatch(/(?:Tasks per month|Monthly cost):/i);
  expect(copied[0]).toContain('Cost per accepted task: $0.00');

  mode('Per task');
  expect(cvo()).toBe('$0.00');
  copy();
  await waitFor(() => expect(copied).toHaveLength(2));
  expect(copied[1]).not.toMatch(/(?:Tasks per month|Monthly cost):/i);

  mode('Monthly');
  edit(numeric(screen, /^Tasks per month$/i), '0');
  expect(results().getByLabelText('Monthly cost', { exact: true }).textContent?.trim()).toBe('$0.00');
  expect(numeric(screen, /^Tasks per month$/i).value).toBe('0');
});

test('monthly availability follows active authored bills and preserves their known subtotal', () => {
  fresh();
  mode('Monthly');
  totalBasis('Additional costs', 'month');
  edit(amount('Additional costs'), '10');
  edit(amount('Additional costs'), '0');
  expect(results().getByLabelText('Monthly cost', { exact: true }).textContent?.trim()).toBe('$0.00');

  excluded('Additional costs');
  expect(results().queryByLabelText('Monthly cost', { exact: true })).toBeNull();
  excluded('Additional costs');
  edit(amount('Additional costs'), '200');
  edit(amount('AI model usage'), '1');
  expect(results().queryByLabelText('Monthly cost', { exact: true })).toBeNull();
  expect(results().getByLabelText('Known subtotal', { exact: true }).textContent?.trim()).toBe('$200.00');
  expect(cvo()).toBe('—');

  edit(numeric(screen, /^Tasks per month$/i), '0');
  expect(results().getByLabelText('Monthly cost', { exact: true }).textContent?.trim()).toBe('$200.00');
  expect(numeric(screen, /^Tasks per month$/i).value).toBe('0');
  expect(cvo()).toBe('—');
});

test('consequence copy retains authored incident price, remediation basis and workload share', async () => {
  fresh();
  monthly('100', '100');
  fireEvent.click(group('Downstream consequences').getByRole('button', { name: /^Add items$/ }));
  const consequence = within(group('Downstream consequences').getByRole('group', { name: 'Consequence 1' }));
  edit(numeric(consequence, /^Actual \/ expected incidents per task$/i), '1');
  edit(numeric(consequence, /^Incremental cost per incident$/i), '1');
  edit(numeric(consequence, /^Additional remediation cost per month$/i), '200');
  share('Downstream consequences', '50');
  expect(spend('month')).toBe('$150.00');

  const copied: string[] = [];
  clipboard(async text => { copied.push(text); });
  const copy = () => fireEvent.click(results().getByRole('button', { name: /^Copy estimate$/ }));
  copy();
  await waitFor(() => expect(copied).toHaveLength(1));
  expect(copied[0]).toContain('incidents 1 per task');
  expect(copied[0]).toContain('incremental cost $1 per incident');
  expect(copied[0]).toContain('remediation $200 per month');
  expect(copied[0]).toContain('Workload share 50%.');

  edit(numeric(consequence, /^Incremental cost per incident$/i), '0.5');
  edit(numeric(consequence, /^Additional remediation cost per month$/i), '250');
  expect(spend('month')).toBe('$150.00');
  copy();
  await waitFor(() => expect(copied).toHaveLength(2));
  expect(copied[1]).not.toBe(copied[0]);
  expect(copied[1]).toContain('incremental cost $0.5 per incident');
  expect(copied[1]).toContain('remediation $250 per month');

  monthly('200', '200');
  expect(spend('month')).toBe('$175.00');
});

test('real and hypothetical cost-per-outcome range errors stay distinct from zero acceptance', async () => {
  fresh(['1e308', '0', '0', '0', '0', '0', '0', '0'], '100');
  expect(cvo()).not.toBe('—');
  whatIf();
  fireEvent.click(results().getByRole('button', { name: /^Custom comparison$/ }));
  edit(results().getByRole('slider', { name: /^Hypothetical acceptance \(%\)$/ }), '1');
  expect(results().getByLabelText('Hypothetical cost per accepted task', { exact: true }).textContent?.trim()).toBe('—');
  expect(results().getByRole('alert').textContent).toMatch(/too large.*supported range/i);
  expect(results().queryByText(/no accepted tasks/i)).toBeNull();

  const copied: string[] = [];
  clipboard(async text => { copied.push(text); });
  fireEvent.click(results().getByRole('button', { name: /^Copy estimate$/ }));
  await waitFor(() => expect(copied).toHaveLength(1));
  expect(copied[0]).toMatch(/Hypothetical cost per accepted task:.*too large.*supported range/i);

  edit(screen.getByRole('spinbutton', { name: /^Acceptance \(%\)$/i }), '1');
  expect(cvo()).toBe('—');
  expect(results().getByRole('alert').textContent).toMatch(/too large.*supported range/i);
  expect(results().queryByRole('button', { name: /^Copy estimate$/ })).toBeNull();
  expect(results().queryByRole('button', { name: /^Download scorecard$/ })).toBeNull();

  edit(screen.getByRole('spinbutton', { name: /^Acceptance \(%\)$/i }), '0');
  expect(cvo()).toBe('—');
  expect(results().getByText(/No accepted tasks; cost per accepted task is undefined\./i)).toBeTruthy();
  expect(results().queryByRole('alert')).toBeNull();
  fireEvent.click(results().getByRole('button', { name: /^Copy estimate$/ }));
  await waitFor(() => expect(copied).toHaveLength(2));
  expect(copied[1]).toContain('Not defined (zero acceptance)');

  edit(screen.getByRole('spinbutton', { name: /^Acceptance \(%\)$/i }), '1');
  edit(amount('AI model usage'), '1');
  expect(cvo()).toBe('$100.00');
  expect(results().queryByRole('alert')).toBeNull();
});

test('the mixed-charge worked example includes a monthly charge exactly once in both views', () => {
  mixed();
  expect(spend('month')).toBe('$1,200.00');
  expect(cvo()).toBe('$1.50');
  for (let turn = 0; turn < 5; turn++) {
    mode('Per task');
    expect(Number(amount('Additional costs').value)).toBe(0.2);
    expect(spend('task')).toBe('$1.20');
    expect(cvo()).toBe('$1.50');
    mode('Monthly');
    expect(amount('Additional costs').value).toBe('200');
    expect(spend('month')).toBe('$1,200.00');
    expect(cvo()).toBe('$1.50');
  }
});

test.each(categories)('%s can use a monthly total and be projected without source replacement', name => {
  fresh();
  monthly('100', '80');
  totalBasis(name, 'month');
  edit(amount(name), '400');
  expect(spend('month')).toBe('$400.00');
  expect(cvo()).toBe('$5.00');
  mode('Per task');
  expect(Number(amount(name).value)).toBe(4);
  fireEvent.focus(amount(name));
  fireEvent.blur(amount(name));
  mode('Monthly');
  expect(amount(name).value).toBe('400');
  edit(numeric(screen, /^Tasks per month$/i), '200');
  expect(spend('month')).toBe('$400.00');
  mode('Per task');
  expect(Number(amount(name).value)).toBe(2);
});

test('allocation applies once and a changed rollup replaces only its own amount and share', () => {
  mixed();
  edit(amount('Additional costs'), '800');
  share('Additional costs', '25');
  expect(spend('month')).toBe('$1,200.00');
  mode('Per task');
  edit(amount('Additional costs'), '0.20'); // Numerically unchanged: retain 800/month at 25%.
  mode('Monthly');
  expect(amount('Additional costs').value).toBe('800');
  expect(numeric(group('Additional costs'), /(?:share attributable|workload share|workflow share)/i).value).toBe('25');
  mode('Per task');
  edit(amount('Additional costs'), '2');
  expect(spend('task')).toBe('$3.00');
  expect(cvo()).toBe('$3.75');
  mode('Monthly');
  expect(spend('month')).toBe('$3,000.00');
  edit(numeric(screen, /^Tasks per month$/i), '2000');
  expect(spend('month')).toBe('$6,000.00'); // Replacement is 2/task, not 2/month or the old bill.
  expect(amount('AI model usage').value).toBe('1');
});

test('Additional items sum mixed bases and their own shares without also charging a parent total', () => {
  fresh();
  monthly('1000');
  const additional = () => group('Additional costs');
  fireEvent.click(additional().getByRole('button', { name: /^Add items$/i }));
  const first = within(additional().getByRole('group', { name: /^(?:Charge|Item) 1$/i }));
  choose(first, /^(?:Cost|Amount) basis$/i, /(?:per task|\/task)$/i);
  edit(numeric(first, /^(?:Cost|Amount|Bill amount)(?: per task| per month)?$/i), '1');
  fireEvent.click(additional().getByRole('button', { name: /^Add (?:charge|item)$/i }));
  expect(cvo()).toBe('—');
  const second = within(additional().getByRole('group', { name: /^(?:Charge|Item) 2$/i }));
  choose(second, /^(?:Cost|Amount) basis$/i, /(?:per month|\/month)$/i);
  edit(numeric(second, /^(?:Cost|Amount|Bill amount)(?: per task| per month)?$/i), '800');
  setShare(second, '25');
  expect(spend('month')).toBe('$1,200.00');
  expect(cvo()).toBe('$1.50');
  mode('Per task');
  edit(amount('Additional costs'), '1.20');
  mode('Monthly');
  openDetails('Additional costs');
  expect(additional().getAllByRole('group', { name: /^(?:Charge|Item) \d+$/i })).toHaveLength(2);
  expect(numeric(second, /^(?:Cost|Amount|Bill amount)(?: per task| per month)?$/i).value).toBe('800');
  mode('Per task');
  edit(amount('Additional costs'), '2');
  mode('Monthly');
  expect(spend('month')).toBe('$2,000.00');
  expect(additional().queryByRole('group', { name: /^(?:Charge|Item) 1$/i })).toBeNull();
});

test('unchanged calculated task amounts keep detail; a real edit deletes only that category detail', () => {
  render(createElement(App));
  edit(amount('AI model usage'), '2.00');
  openDetails('AI model usage');
  expect(numeric(group('AI model usage'), /^Calls per task$/i).value).toBe('25');
  mode('Per task');
  edit(amount('AI model usage'), '4');
  expect(spend('task')).toBe('$82.00');
  mode('Monthly');
  expect(spend('month')).toBe('$8,200.00');
  expect(group('AI model usage').queryByRole('group', { name: /^Usage 1$/i })).toBeNull();
  openDetails('Finding information');
  expect(group('Finding information').getAllByRole('group', { name: /^(?:Charge|Known cost) \d+$/i })).toHaveLength(2);
  fireEvent.click(group('AI model usage').getByRole('button', { name: /^Add items$/i }));
  expect(numeric(group('AI model usage'), /^Calls per task$/i).value).toBe('');
  expect(cvo()).toBe('—'); // Old report inputs must not resurrect.
});

test.each(['', '-1'])('clearing or invalidating a derived rollup (%j) immediately replaces its old valid source', value => {
  render(createElement(App));
  edit(amount('AI model usage'), value);
  subtotal('$78.00');
  mode('Monthly');
  expect(cvo()).toBe('—');
  expect(group('AI model usage').queryByRole('group', { name: /^Usage 1$/i })).toBeNull();
  mode('Per task');
  edit(amount('AI model usage'), '2');
  expect(cvo()).toBe('$84.21');
});

test('Use total captures the unrounded detailed amount; a new breakdown starts blank', () => {
  render(createElement(App));
  openDetails('AI model usage');
  edit(numeric(group('AI model usage'), /^Uncached input price$/), '2.123456789');
  fireEvent.click(group('AI model usage').getByRole('button', { name: /^Use total(?: instead)?$/i }));
  mode('Per task');
  expect(Number(amount('AI model usage').value)).toBeCloseTo(2.0617283945, 10);
  mode('Monthly');
  fireEvent.click(group('AI model usage').getByRole('button', { name: /^Add items$/i }));
  expect(numeric(group('AI model usage'), /^Calls per task$/i).value).toBe('');
  expect(cvo()).toBe('—');
});

test('count authority survives rounded percentage display and meaningful rate edits become expected counts', () => {
  fresh(['1', '0', '0', '0', '0', '0', '0', '0']);
  monthly('100', '29');
  mode('Per task');
  const acceptance = numeric(screen, 'Acceptance (%)');
  expect(acceptance.value).toBe('29');
  fireEvent.focus(acceptance);
  fireEvent.input(acceptance, { target: { value: '2' }, inputType: 'insertText', data: '2' });
  expect(cvo()).toBe('$50.00');
  fireEvent.input(acceptance, { target: { value: '29' }, inputType: 'insertText', data: '9' });
  fireEvent.blur(acceptance);
  monthly('200');
  expect(numeric(screen, 'Accepted tasks per month').value).toBe('29');
  expect(cvo()).toBe('$6.90');

  monthly('3', '1');
  expect(cvo()).toBe('$3.00');
  for (let turn = 0; turn < 8; turn++) { mode('Per task'); mode('Monthly'); }
  expect(numeric(screen, /^Accepted tasks(?: per |\/)month$/i).value).toBe('1');
  edit(numeric(screen, /^Tasks per month$/i), '6');
  expect(numeric(screen, /^Accepted tasks(?: per |\/)month$/i).value).toBe('1');
  expect(cvo()).toBe('$6.00');
  mode('Per task');
  edit(numeric(screen, /^Acceptance \(%\)$/i), '50');
  monthly('3');
  const expected = numeric(screen, /^Expected accepted tasks(?: per |\/)month$/i);
  expect(Number(expected.value)).toBe(1.5);
  expect(cvo()).toBe('$2.00');
  edit(expected, '1.50'); // Formatting alone must not claim an actual fractional count.
  expect(numeric(screen, /^Expected accepted tasks(?: per |\/)month$/i)).toBeTruthy();
  edit(expected, '2');
  expect(numeric(screen, /^Accepted tasks(?: per |\/)month$/i).value).toBe('2');
  expect(cvo()).toBe('$1.50');
});

test.each(['', '0', '-1', '1.5'])('invalid or unavailable N=%j blocks only results that depend on monthly volume', n => {
  fresh(['1', '0', '0', '0', '0', '0', '0', '0']);
  monthly(n);
  expect(cvo()).toBe('$1.25');
  if (n === '0') expect(spend('month')).toBe('$0.00');
  else expect(results().queryByLabelText('Monthly cost')?.textContent?.trim() ?? '—').toBe('—');
  totalBasis('Additional costs', 'month');
  edit(amount('Additional costs'), '200');
  expect(cvo()).toBe('—');
  monthly('1000');
  expect(spend('month')).toBe('$1,200.00');
  expect(cvo()).toBe('$1.50');
});

test('zero observed acceptance and zero acceptance rate retain spending with undefined CVO', () => {
  fresh(['1', '0', '0', '0', '0', '0', '0', '0'], '0');
  expect(spend('task')).toBe('$1.00');
  expect(cvo()).toBe('—');
  const rate = numeric(screen, 'Acceptance (%)');
  fireEvent.focus(rate);
  edit(rate, '80');
  monthly('100', '0');
  expect(spend('month')).toBe('$100.00');
  expect(cvo()).toBe('—');
  expect(results().getAllByText(/(?:undefined|not defined|no accepted|zero accept)/i)).toHaveLength(1);
  edit(numeric(screen, /^Tasks per month$/i), '0');
  expect(spend('month')).toBe('$0.00');
  expect(cvo()).toBe('—'); // Observed A=0 stays undefined, unlike a positive rate at N=0.
  mode('Per task');
  edit(numeric(screen, /^Acceptance \(%\)$/i), '80');
  expect(cvo()).toBe('$1.25');
});

test('a known monthly-only bill remains known without volume, while its allocation stays unresolved', () => {
  fresh();
  mode('Monthly');
  totalBasis('Additional costs', 'month');
  edit(amount('Additional costs'), '200');
  const known = results().queryByLabelText('Monthly cost')?.textContent?.trim();
  if (known && known !== '—') expect(known).toBe('$200.00');
  else expect(results().getByLabelText('Known subtotal').textContent?.trim()).toBe('$200.00');
  expect(cvo()).toBe('—');
  expect(results().getByText(/positive task count.*allocate monthly costs/i)).toBeTruthy();
  edit(numeric(screen, /^Tasks per month$/i), '0');
  expect(spend('month')).toBe('$200.00');
  expect(cvo()).toBe('—');
  excluded('Additional costs');
  expect(cvo()).toBe('$0.00'); // A rate-based, zero task-cost estimate needs no invented volume.
  excluded('Additional costs');
  monthly('1000');
  expect(cvo()).toBe('$0.25');
  expect(results().queryByText(/positive task count.*allocate monthly costs/i)).toBeNull();
});

test.each(['-1', '1.5', '101', '9007199254740992'])('actual accepted count %s is rejected and can recover', accepted => {
  fresh(['1', '0', '0', '0', '0', '0', '0', '0']);
  monthly('100', accepted);
  expect(cvo()).toBe('—');
  const input = numeric(screen, /^Accepted tasks(?: per |\/)month$/i);
  expect(input.getAttribute('aria-invalid')).toBe('true');
  edit(input, '80');
  expect(cvo()).toBe('$1.25');
  expect(input.getAttribute('aria-invalid')).not.toBe('true');
});

test.each(['-1', '100.01'])('acceptance percentage %s is rejected without clamping', percent => {
  fresh(['1', '0', '0', '0', '0', '0', '0', '0'], percent);
  const input = numeric(screen, /^Acceptance \(%\)$/i);
  expect(input.value).toBe(percent);
  expect(input.getAttribute('aria-invalid')).toBe('true');
  expect(cvo()).toBe('—');
  edit(input, '12.5');
  expect(cvo()).toBe('$8.00');
});

test('blank, zero, exclusion and invalid values remain distinct across mode changes', () => {
  fresh(['1', '0', '0', '0', '0', '0', '0', '']);
  subtotal('$1.00');
  excluded('Additional costs');
  expect(cvo()).toBe('$1.25');
  mode('Monthly'); mode('Per task');
  excluded('Additional costs');
  expect(amount('Additional costs').value).toBe('');
  subtotal('$1.00');
  edit(amount('Additional costs'), '-1');
  expect(amount('Additional costs').getAttribute('aria-invalid')).toBe('true');
  subtotal('$1.00');
  excluded('Additional costs');
  expect(cvo()).toBe('$1.25');
  excluded('Additional costs');
  edit(amount('Additional costs'), '0');
  expect(cvo()).toBe('$1.25');
});

test('measured monthly activity and fixed bills stay monthly while task activity scales', () => {
  render(createElement(App));
  monthly('200'); // Keep observed A=95, do not silently scale the actual acceptance count.
  expect(spend('month')).toBe('$8,450.00');
  expect(cvo()).toBe('$88.95');
  openDetails('Finding information');
  expect(group('Finding information').getAllByRole('group', { name: /^(?:Charge|Known cost) \d+$/ })).toHaveLength(2);
  openDetails('Human work');
  expect(numeric(group('Human work'), /^(?:Items needing this work|Activities per month)$/).value).toBe('100');
  mode('Per task');
  expect(Number(amount('Human work').value)).toBe(25);
  expect(Number(amount('AI model usage').value)).toBe(2);
  expect(Number(amount('Finding information').value)).toBe(0.75);
});

test('usage and unit selectors project an authored quantity without changing the source or price', () => {
  render(createElement(App));
  openDetails('AI model usage');
  const model = group('AI model usage');
  for (let turn = 0; turn < 5; turn++) {
    choose(model, /^Uncached input price unit$/i, /per 1K tokens/i);
    expect(Number(numeric(model, /^Uncached input price$/).value)).toBe(0.002);
    expect(spend('month')).toBe('$8,000.00');
    choose(model, /^Uncached input price unit$/i, /per 1M tokens/i);
    expect(Number(numeric(model, /^Uncached input price$/).value)).toBe(2);
  }
  choose(model, /^(?:Call|Usage) basis$/i, /(?:total calls|monthly total)/i);
  expect(Number(numeric(model, /^(?:Total calls|Calls per month)$/i).value)).toBe(2500);
  choose(model, /^(?:Call|Usage) basis$/i, /(?:per task|\/task)/i);
  expect(numeric(model, /^Calls per task$/).value).toBe('25');
  expect(cvo()).toBe('$84.21');
});

test('fractional expected labor activity can be authored per task without making actual counts fractional', () => {
  render(createElement(App));
  openDetails('Human work');
  choose(group('Human work'), /^(?:Activity|Usage) basis$/i, /(?:per task|\/task)/i);
  edit(numeric(group('Human work'), /^(?:Activities per task|Items needing this work)$/i), '0.1');
  expect(spend('month')).toBe('$3,500.00'); // 10 * 1h * 50 + 3,000 other costs.
  monthly('200');
  expect(spend('month')).toBe('$4,450.00'); // 20 * 1h * 50 + 3,450 other costs.
  mode('Per task');
  expect(Number(amount('Human work').value)).toBe(5);
});

test('corrections and consequences distinguish task frequencies from measured monthly totals', () => {
  render(createElement(App));
  openDetails('Corrections & fallback');
  choose(group('Corrections & fallback'), /^(?:Activity|Usage) basis$/i, /(?:per task|\/task)/i);
  edit(numeric(group('Corrections & fallback'), /^(?:Corrections per task|Items needing correction)$/i), '0.1');
  expect(spend('month')).toBe('$7,000.00');
  openDetails('Downstream consequences');
  choose(group('Downstream consequences'), /^(?:Incident|Usage) basis$/i, /(?:per task|\/task)/i);
  // 0.01 is the unchanged monthly projection; make a genuine task edit first.
  edit(numeric(group('Downstream consequences'), /^(?:Incidents per task|Actual \/ expected incidents(?: per (?:task|month))?)$/i), '0.02');
  expect(spend('month')).toBe('$7,100.00');
  edit(numeric(group('Downstream consequences'), /^(?:Incidents per task|Actual \/ expected incidents(?: per (?:task|month))?)$/i), '0.01');
  expect(spend('month')).toBe('$7,000.00');
  monthly('200');
  expect(spend('month')).toBe('$8,550.00');
  mode('Per task');
  expect(Number(amount('Corrections & fallback').value)).toBe(10);
  expect(Number(amount('Downstream consequences').value)).toBe(1);
});

test('zero rates do not excuse missing active usage, and allocation boundaries are validated', () => {
  render(createElement(App));
  openDetails('Finding information');
  const charge = within(group('Finding information').getByRole('group', { name: /^Charge 1$/i }));
  edit(numeric(charge, /^Unit price$/i), '0');
  edit(numeric(charge, /^Requests per task$/i), '');
  subtotal('$7,900.00');
  edit(numeric(charge, /^Requests per task$/i), '0');
  expect(spend('month')).toBe('$7,950.00');
  mode('Per task');
  edit(amount('Additional costs'), '1');
  mode('Monthly');
  share('Additional costs', '101');
  expect(cvo()).toBe('—');
  share('Additional costs', '0');
  expect(spend('month')).toBe('$7,950.00');
  share('Additional costs', '100');
  expect(spend('month')).toBe('$8,050.00');
});

test('new active entries make a whole category unknown; removing them preserves existing entries', () => {
  render(createElement(App));
  openDetails('Finding information');
  const finding = group('Finding information');
  fireEvent.click(finding.getByRole('button', { name: /^Add (?:charge|item)$/i }));
  expect(cvo()).toBe('—');
  expect(results().getByLabelText('Known subtotal').textContent?.trim()).toBe('$7,900.00');
  const charges = finding.getAllByRole('group', { name: /^(?:Charge|Known cost) \d+$/i });
  expect(charges).toHaveLength(3);
  fireEvent.click(within(finding.getByRole('group', { name: /^Charge 2$/i })).getByRole('button', { name: /^Remove (?:charge|item)$/i }));
  expect(cvo()).toBe('$84.21');
  expect(finding.getAllByRole('group', { name: /^(?:Charge|Known cost) \d+$/i })).toHaveLength(2);
});

test('shared and custom labor rates remain independent from manual totals and manual baseline hours', () => {
  render(createElement(App));
  openDetails('Human work');
  choose(group('Human work'), /^Hourly rate$/i, /^Custom rate$/i);
  edit(numeric(group('Human work'), /^Custom hourly rate$/i), '60');
  expect(spend('month')).toBe('$9,000.00');
  fireEvent.click(screen.getByText(/^Manual comparison/, { selector: 'summary' }));
  edit(numeric(screen, /Hourly labor cost/i), '100');
  expect(spend('month')).toBe('$11,000.00'); // Custom human=6,000; shared rework=4,000; other=1,000.
  expect(results().getByLabelText(/Manual labor baseline per accepted (?:task|outcome)/).textContent?.trim()).toBe('$800.00');
  edit(numeric(screen, /Manual hours/i), '');
  expect(cvo()).toBe('$115.79');
  mode('Per task');
  edit(amount('Human work'), '50');
  mode('Monthly');
  edit(numeric(screen, /Hourly labor cost/i), '50');
  expect(spend('month')).toBe('$8,000.00');
});

test('Additional costs participates in the largest-category insight, not a pooled driver', () => {
  fresh(['1', '0', '0', '0', '0', '0', '0', '3']);
  expect(results().getByText('The largest cost category is Additional costs, at 75% of this estimate.')).toBeTruthy();
  excluded('Additional costs');
  expect(results().getByText('The largest cost category is AI model usage, at 100% of this estimate.')).toBeTruthy();
});

test('tiny positive amounts stay visibly positive and overflowing derived amounts can recover', () => {
  fresh(['0.000075', '0', '0', '0', '0', '0', '0', '0'], '100');
  expect(spend('task')).toBe('$0.000075');
  expect(cvo()).toBe('$0.000075');
  edit(amount('AI model usage'), '0.00000001');
  expect(cvo()).toMatch(/<\s*\$0\.000001/);
  edit(amount('AI model usage'), '1e308');
  edit(amount('Infrastructure'), '1e308');
  expect(cvo()).toBe('—');
  expect(results().getByText(/too large|supported range/i)).toBeTruthy();
  edit(amount('Infrastructure'), '0');
  edit(amount('AI model usage'), '1');
  expect(cvo()).toBe('$1.00');
});

test('task-only comparisons preserve actual inputs and survive an equivalent mode switch', () => {
  fresh(['2', '1', '0', '0', '5', '2', '0', '1']);
  whatIf();
  fireEvent.click(results().getByRole('button', { name: 'Make the model free' }));
  expect(results().getByLabelText(/Hypothetical cost per accepted (?:task|outcome)/).textContent?.trim()).toBe('$11.25');
  fireEvent.click(results().getByRole('button', { name: 'Custom comparison' }));
  edit(results().getByRole('slider', { name: 'Model cost change' }), '-50');
  edit(results().getByRole('slider', { name: /^Hypothetical acceptance \(%\)$/i }), '50');
  expect(results().getByLabelText(/Hypothetical cost per accepted (?:task|outcome)/).textContent?.trim()).toBe('$20.00');
  expect(cvo()).toBe('$13.75');
  expect(amount('AI model usage').value).toBe('2');
  const acceptance = numeric(screen, 'Acceptance (%)');
  edit(acceptance, '');
  expect(results().getByText('What if?', { selector: 'summary' }).closest('details')?.open).toBe(true);
  expect(results().getByRole<HTMLInputElement>('slider', { name: 'Hypothetical acceptance (%)' }).value).toBe('50');
  edit(acceptance, '80');
  mode('Monthly');
  expect(cvo()).toBe('$13.75');
  expect(results().getByLabelText(/Hypothetical cost per accepted (?:task|outcome)/).textContent?.trim()).toBe('$20.00');
  edit(numeric(screen, 'Expected accepted tasks/month'), '5');
  expect(cvo()).toBe('—');
  expect(results().getByText('What if?', { selector: 'summary' }).closest('details')?.open).toBe(true);
  expect(results().getByRole<HTMLInputElement>('slider', { name: 'Hypothetical acceptance (%)' }).value).toBe('50');
  mode('Per task');
  edit(numeric(screen, 'Acceptance (%)'), '80');
  expect(cvo()).toBe('$13.75');
  expect(results().getByLabelText('Hypothetical cost per accepted task').textContent?.trim()).toBe('$20.00');
  mode('Monthly');
  edit(numeric(screen, /^Tasks per month$/i), '100');
  expect(results().getByRole('button', { name: 'Original' }).getAttribute('aria-pressed')).toBe('true');
});

test('free-model arithmetic retains small costs, including Additional costs, under a dominant model amount', () => {
  fresh(['1e30', '1', '1', '1', '1', '1', '1', '1'], '100');
  whatIf();
  fireEvent.click(results().getByRole('button', { name: 'Make the model free' }));
  expect(results().getByLabelText(/Hypothetical cost per accepted (?:task|outcome)/).textContent?.trim()).toBe('$7.00');
});

test('count-authored hypothetical acceptance survives rate projection without rounding back into its source', () => {
  fresh(['1', '0', '0', '0', '0', '0', '0', '1']);
  monthly('3', '1');
  whatIf();
  fireEvent.click(results().getByRole('button', { name: 'Custom comparison' }));
  edit(results().getByRole('slider', { name: 'Model cost change' }), '-50');
  edit(results().getByRole('slider', { name: /^Hypothetical accepted (?:tasks|outcomes)$/i }), '2');
  for (let turn = 0; turn < 5; turn++) {
    mode('Per task');
    expect(results().getByLabelText(/Hypothetical cost per accepted (?:task|outcome)/).textContent?.trim()).toBe('$2.25');
    mode('Monthly');
    expect((results().getByRole('slider', { name: /^Hypothetical accepted (?:tasks|outcomes)$/i }) as HTMLInputElement).value).toBe('2');
    expect(cvo()).toBe('$6.00');
  }
});

test('rate-authored monthly comparisons label fractional accepted counts as expected', () => {
  fresh(['1', '0', '0', '0', '0', '0', '0', '0'], '50');
  monthly('3');
  whatIf();
  fireEvent.click(results().getByRole('button', { name: 'Custom comparison' }));
  expect(results().getByText('Expected accepted tasks/month: 1.5 (calculated from the rate).')).toBeTruthy();
  edit(results().getByRole('slider', { name: 'Hypothetical acceptance (%)' }), '75');
  expect(results().getByText('Expected accepted tasks/month: 2.25 (calculated from the rate).')).toBeTruthy();
  expect(cvo()).toBe('$2.00');
  expect(results().getByLabelText('Hypothetical cost per accepted task').textContent).toBe('$1.33');
  mode('Per task'); mode('Monthly');
  expect((results().getByRole('slider', { name: 'Hypothetical acceptance (%)' }) as HTMLInputElement).value).toBe('75');
  expect(numeric(screen, 'Expected accepted tasks/month').value).toBe('1.5');
});

test('human-work preset reduces normal work only, including its monthly allocation', () => {
  fresh(['0', '0', '0', '0', '5', '2', '0', '1'], '100');
  monthly('100');
  totalBasis('Human work', 'month');
  edit(amount('Human work'), '500');
  whatIf();
  fireEvent.click(results().getByRole('button', { name: 'Human work −20%' }));
  expect(results().getByLabelText(/Hypothetical cost per accepted (?:task|outcome)/).textContent?.trim()).toBe('$7.00');
  mode('Per task');
  expect(results().getByLabelText(/Hypothetical cost per accepted (?:task|outcome)/).textContent?.trim()).toBe('$7.00');
  expect(cvo()).toBe('$8.00');
});

test('copying a task-only estimate includes eight costs and its real rate without invented counts', async () => {
  const write = vi.fn<(text: string) => Promise<void>>().mockResolvedValue();
  clipboard(write);
  fresh(['1', '0', '0', '0', '0', '0', '0', '0.000075']);
  await act(async () => { fireEvent.click(results().getByRole('button', { name: 'Copy estimate' })); });
  expect(write).toHaveBeenCalledOnce();
  const text = write.mock.calls[0]![0];
  expect(text).toContain('80%');
  expect(text).toContain('$1.25');
  expect(text).toContain('$0.000075');
  for (const category of categories) expect(text).toContain(category);
  expect(text).not.toMatch(/(?:Tasks per month|Work items|Accepted tasks per month):\s*\d/i);
  expect(text).not.toMatch(/(?:Monthly cost|Total operating cost):\s*\$/i);
  expect(text).toMatch(/(?:Your estimate|fresh (?:user-entered )?estimate)/i);
  expect(results().getByRole('button', { name: 'Download scorecard' })).toBeTruthy();
});

test('copy shows the entered monthly bill and its applied share under a per-task result', async () => {
  const write = vi.fn<(text: string) => Promise<void>>().mockResolvedValue();
  clipboard(write);
  mixed();
  edit(amount('Additional costs'), '400');
  share('Additional costs', '50');
  mode('Per task');
  expect(cvo()).toBe('$1.50');
  await act(async () => { fireEvent.click(results().getByRole('button', { name: 'Copy estimate' })); });
  const text = write.mock.calls[0]![0];
  expect(text).toContain('Additional costs: $0.20 per task');
  expect(text).toMatch(/Additional costs[^\n]*\$400(?:\.00)? per month[^\n]*Workload share 50%/i);
  excluded('Additional costs');
  await act(async () => { fireEvent.click(results().getByRole('button', { name: 'Copy estimate' })); });
  expect(write.mock.calls[1]![0]).not.toMatch(/\$400(?:\.00)? per month|Workload share 50%/i);
});

test('copy retains an authored monthly amount when the cost breakdown rounds it', async () => {
  const write = vi.fn<(text: string) => Promise<void>>().mockResolvedValue();
  clipboard(write);
  mixed();
  edit(amount('Additional costs'), '0.0000002');
  await act(async () => { fireEvent.click(results().getByRole('button', { name: 'Copy estimate' })); });
  expect(write.mock.calls[0]![0]).toContain('Additional costs: < $0.000001 per month');
  expect(write.mock.calls[0]![0]).toContain('entered total $0.0000002 per month');
  mode('Per task');
  await act(async () => { fireEvent.click(results().getByRole('button', { name: 'Copy estimate' })); });
  expect(write.mock.calls[1]![0]).toContain('entered total $0.0000002 per month');
});

test('a positive acceptance below display rounding remains distinguishable from zero', () => {
  fresh(['1', '0', '0', '0', '0', '0', '0', '0'], '0.01');
  expect(cvo()).toBe('$10,000.00');
  expect(results().getByLabelText('Acceptance', { exact: true }).textContent).toBe('0.01%');
  monthly('2000', '1');
  mode('Per task');
  expect(cvo()).toBe('$2,000.00');
  expect(results().getByLabelText('Acceptance', { exact: true }).textContent).toBe('0.05%');
  edit(numeric(screen, 'Acceptance (%)'), '0.0000001');
  expect(cvo()).toBe('$1,000,000,000.00');
  expect(results().getByLabelText('Acceptance', { exact: true }).textContent).toBe('< 0.000001%');
  edit(numeric(screen, 'Acceptance (%)'), '0');
  expect(cvo()).toBe('—');
  expect(results().getByLabelText('Acceptance', { exact: true }).textContent).toBe('0%');
});

test('copy of the report identifies its manual model prices and billing units', async () => {
  const write = vi.fn<(text: string) => Promise<void>>().mockResolvedValue();
  clipboard(write);
  render(createElement(App));
  await act(async () => { fireEvent.click(results().getByRole('button', { name: 'Copy estimate' })); });
  expect(write).toHaveBeenCalledOnce();
  const text = write.mock.calls[0]![0];
  expect(text).toContain('$84.21');
  expect(text).toMatch(/(?:manual|Other)[^\n]*(?:prices|rates)/i);
  expect(text).toMatch(/Input(?: price)?[^\n]*\$2(?:\.0+)?[^\n]*(?:1M|million)/i);
  expect(text).toMatch(/Output(?: price)?[^\n]*\$8(?:\.0+)?[^\n]*(?:1M|million)/i);
  openDetails('AI model usage');
  const model = group('AI model usage');
  choose(model, /^Uncached input price unit$/i, /per 1K tokens/i);
  const convertedPrice = model.getByRole('spinbutton', {
    name: 'Uncached input price', description: /from the saved price per 1M tokens.*editing uses per 1K tokens/i,
  }) as HTMLInputElement;
  expect(convertedPrice.value).toBe('0.002');
  await act(async () => { fireEvent.click(results().getByRole('button', { name: 'Copy estimate' })); });
  const projected = write.mock.calls.at(-1)![0];
  expect(projected).toContain('$84.21');
  expect(projected).toMatch(/Input(?: price)?[^\n]*\$2(?:\.0+)?[^\n]*(?:1M|million)/i);
  mode('Per task');
  edit(amount('AI model usage'), '4');
  await act(async () => { fireEvent.click(results().getByRole('button', { name: 'Copy estimate' })); });
  const replaced = write.mock.calls.at(-1)![0];
  expect(replaced).toContain('$86.32');
  expect(replaced).not.toMatch(/Input(?: price)?[^\n]*\$2(?:\.0+)?[^\n]*(?:1M|million)/i);
});

test('copy preserves the separate bases of measured model quantities after a projected edit', async () => {
  const write = vi.fn<(text: string) => Promise<void>>().mockResolvedValue();
  clipboard(write);
  fresh();
  monthly('100');
  const model = group('AI model usage');
  fireEvent.click(model.getByRole('button', { name: 'Add items' }));
  choose(model, 'Token quantities', 'Measured totals');
  edit(numeric(model, 'Total uncached input tokens per task'), '100');
  edit(numeric(model, 'Total output tokens per task'), '200');
  for (const token of ['Uncached input', 'Output']) {
    choose(model, `${token} price unit`, /^per token$/i);
    edit(numeric(model, `${token} price`), '2');
  }
  expect(spend('month')).toBe('$60,000.00');
  choose(model, 'Usage basis', 'Monthly total');
  edit(numeric(model, 'Total uncached input tokens per month'), '11000');
  expect(numeric(model, 'Total output tokens per month').value).toBe('20000');
  expect(spend('month')).toBe('$62,000.00');
  await act(async () => { fireEvent.click(results().getByRole('button', { name: 'Copy estimate' })); });
  expect(write.mock.calls[0]![0]).toContain('uncached input per month; output per task');
  expect(write.mock.calls[0]![0]).toContain('Cost per accepted task: $775.00');
});

test('a monthly bill with zero observed tasks can be copied without inventing a rate or task allocation', async () => {
  const write = vi.fn<(text: string) => Promise<void>>().mockResolvedValue();
  clipboard(write);
  fresh();
  monthly('1', '1');
  totalBasis('Additional costs', 'month');
  edit(amount('Additional costs'), '200');
  monthly('0', '0');
  expect(spend('month')).toBe('$200.00');
  expect(cvo()).toBe('—');
  await act(async () => { fireEvent.click(results().getByRole('button', { name: 'Copy estimate' })); });
  const text = write.mock.calls[0]![0];
  expect(text).toContain('Monthly cost: $200.00');
  expect(text).toContain('Tasks per month: 0');
  expect(text).toContain('Accepted tasks/month: 0');
  expect(text).not.toContain('Cost per task:');
  expect(text).not.toMatch(/Acceptance: (?:null|0%)/);
  expect(results().getByRole('button', { name: 'Download scorecard' })).toBeTruthy();
});

test('model bills coexist with usage and replacing the last usage omits its stale price assumptions', async () => {
  const write = vi.fn<(text: string) => Promise<void>>().mockResolvedValue();
  clipboard(write);
  render(createElement(App));
  openDetails('AI model usage');
  const model = group('AI model usage');
  fireEvent.click(model.getByRole('button', { name: 'Add known cost' }));
  const bill = within(model.getByRole('group', { name: 'Known cost 1' }));
  edit(numeric(bill, 'Cost per month'), '50');
  expect(spend('month')).toBe('$8,050.00');
  await act(async () => { fireEvent.click(results().getByRole('button', { name: 'Copy estimate' })); });
  expect(write.mock.calls.at(-1)![0]).toContain('Other / manual model prices');
  fireEvent.click(model.getByRole('button', { name: 'Remove usage' }));
  expect(spend('month')).toBe('$7,850.00');
  expect(numeric(bill, 'Cost per month').value).toBe('50');
  expect(model.getByRole('button', { name: 'Add usage' })).toBeTruthy();
  await act(async () => { fireEvent.click(results().getByRole('button', { name: 'Copy estimate' })); });
  expect(write.mock.calls.at(-1)![0]).not.toContain('Other / manual model prices');
});

test('copy reflects expected versus actual counts and exclusions without stale completion feedback', async () => {
  let complete: (() => void) | undefined;
  const write = vi.fn<(text: string) => Promise<void>>().mockImplementation(() => new Promise<void>(resolve => { complete = resolve; }));
  clipboard(write);
  fresh(['1', '0', '0', '0', '0', '0', '0', '0'], '50');
  monthly('3');
  excluded('Additional costs');
  fireEvent.click(results().getByRole('button', { name: 'Copy estimate' }));
  const text = write.mock.calls[0]![0];
  expect(text).toMatch(/Expected accepted tasks(?: per |\/)month[^\n]*1\.5/i);
  expect(text).toMatch(/Additional costs[^\n]*(?:excluded|doesn.t apply)/i);
  mode('Per task');
  await act(async () => { complete?.(); });
  expect(results().queryByText('Estimate copied.')).toBeNull();
  expect(cvo()).toBe('$2.00');
});

test('Bedrock catalog: stored rates, manual usage and a shared bill use one estimate', () => {
  render(createElement(App));
  openDetails('AI model usage');
  const model = group('AI model usage');
  const first = within(model.getByRole('group', { name: 'Usage 1' }));
  choose(first, 'Model', 'Claude Sonnet 5.5');
  choose(first, 'Pricing option', /Global/i);
  setShare(first, '50');
  fireEvent.click(model.getByRole('button', { name: 'Add usage' }));
  const second = within(model.getByRole('group', { name: 'Usage 2' }));
  edit(numeric(second, 'Calls per task'), '1');
  edit(numeric(second, 'Uncached input tokens per call'), '1000');
  choose(second, 'Uncached input price unit', /^per token$/i);
  edit(numeric(second, 'Uncached input price'), '0.004');
  edit(numeric(second, 'Output tokens per call'), '0');
  edit(numeric(second, 'Output price'), '0');
  fireEvent.click(model.getByRole('button', { name: 'Add known cost' }));
  const bill = within(model.getByRole('group', { name: 'Known cost 1' }));
  edit(numeric(bill, 'Cost per month'), '50');

  // $225 × 50% + $400 + $50 in model usage, with $7,800 of other costs.
  expect(spend('month')).toBe('$8,362.50');
  expect(cvo()).toBe('$88.03');
  whatIf();
  fireEvent.click(results().getByRole('button', { name: 'Model cost −50%' }));
  expect(results().getByLabelText('Hypothetical monthly cost', { exact: true }).textContent).toBe('$8,081.25');
  expect(cvo()).toBe('$88.03');
  mode('Per task');
  expect(cvo()).toBe('$88.03');
  edit(amount('AI model usage'), '5.6250');
  mode('Monthly');
  expect(spend('month')).toBe('$8,362.50');
  expect((first.getByRole('combobox', { name: 'Model' }) as HTMLSelectElement)
    .selectedOptions[0]?.textContent).toBe('Claude Sonnet 5.5');
  expect(numeric(bill, 'Cost per month').value).toBe('50');
  mode('Per task');
  edit(amount('AI model usage'), '2');
  mode('Monthly');
  expect(model.queryByRole('group', { name: 'Usage 1' })).toBeNull();
  expect(model.queryByRole('group', { name: 'Known cost 1' })).toBeNull();
  expect(spend('month')).toBe('$8,000.00');
  expect(cvo()).toBe('$84.21');
});

test('Bedrock catalog: task-only copy follows the active model even when its price is unchanged', async () => {
  let finishFirstCopy: (() => void) | undefined;
  const write = vi.fn<(text: string) => Promise<void>>()
    .mockImplementationOnce(() => new Promise(resolve => { finishFirstCopy = resolve; }))
    .mockResolvedValue();
  clipboard(write);
  fresh();
  mode('Monthly');
  const model = group('AI model usage');
  fireEvent.click(model.getByRole('button', { name: 'Add items' }));
  choose(model, 'Model', 'Cohere Embed English v3');
  edit(numeric(model, 'Calls per task'), '2');
  edit(numeric(model, 'Input tokens per call'), '1000');
  mode('Per task');
  expect(spend('task')).toBe('$0.0002');
  expect(cvo()).toBe('$0.00025');
  mode('Monthly');
  fireEvent.click(results().getByRole('button', { name: 'Copy estimate' }));
  const first = write.mock.calls[0]![0];
  expect(first).toContain('Cohere Embed English v3');
  expect(first).toMatch(/Input[^\n]*\$0\.10*\b[^\n]*1M/i);
  expect(first).toMatch(/(?:checked|effective)[^\n]*20\d{2}/i);
  expect(first).toMatch(/AWS|Amazon Bedrock/i);
  expect(first).toContain('https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonBedrockFoundationModels/20261109224312/us-east-1/index.json');
  expect(first).not.toMatch(/Output price|Monthly cost:|Tasks per month:/i);

  // Finish the old copy after a same-cost pricing change within the same result view.
  choose(model, 'Model', 'Cohere Embed Multilingual v3');
  expect(cvo()).toBe('$0.00025');
  await act(async () => { finishFirstCopy?.(); });
  expect(results().queryByText('Estimate copied.')).toBeNull();
  await act(async () => { fireEvent.click(results().getByRole('button', { name: 'Copy estimate' })); });
  const updated = write.mock.calls.at(-1)![0];
  expect(updated).toContain('Cohere Embed Multilingual v3');
  expect(updated).not.toContain('Cohere Embed English v3');
  expect(updated).toContain('$0.00025');
  expect(updated).not.toMatch(/Monthly cost:|Tasks per month:/i);
  excluded('AI model usage');
  await act(async () => { fireEvent.click(results().getByRole('button', { name: 'Copy estimate' })); });
  expect(write.mock.calls.at(-1)![0]).not.toMatch(/Cohere|Input price/i);
  excluded('AI model usage');
  mode('Per task');
  edit(amount('AI model usage'), '2');
  await act(async () => { fireEvent.click(results().getByRole('button', { name: 'Copy estimate' })); });
  expect(write.mock.calls.at(-1)![0]).toContain('$2.50');
  expect(write.mock.calls.at(-1)![0]).not.toMatch(/Cohere|Input price/i);
});

function awsChooser(category: Category) {
  const row = group(category);
  const show = row.queryByRole('button', { name: /^(?:Show details|Monthly details)$/i });
  if (show) fireEvent.click(show);
  const summary = row.getByText('Use AWS services', { selector: 'summary', exact: true });
  const disclosure = summary.closest('details')!;
  if (!disclosure.open) fireEvent.click(summary);
  return within(disclosure);
}

function awsItem(category: Category, name: string) {
  return within(group(category).getByRole('group', { name: new RegExp('^' + name + '(?: \\d+)?$') }));
}

function addAwsService(category: Category, name: string) {
  const chooser = awsChooser(category);
  choose(chooser, 'AWS service', name);
  fireEvent.click(chooser.getByRole('button', { name: 'Add AWS service' }));
  return awsItem(category, name);
}

test('AWS helpers: the optional chooser is category-local and browsing leaves the report intact', () => {
  render(createElement(App));
  expect(cvo()).toBe('$84.21');
  expect(screen.queryByRole('combobox', { name: 'AWS service' })).toBeNull();
  mode('Monthly');
  const placements = [
    ['Finding information', ['AgentCore Memory', 'AgentCore Web Answer', 'AgentCore Web Search', 'Bedrock Knowledge Base', 'OpenSearch Serverless']],
    ['Infrastructure', ['AgentCore Browser', 'AgentCore Code Interpreter', 'AgentCore Gateway', 'AgentCore Identity', 'AgentCore Runtime']],
    ['Automated checks', ['AgentCore Policy', 'Bedrock Guardrails']],
  ] as const;

  for (const [category, expected] of placements) {
    const chooser = awsChooser(category);
    const select = chooser.getByRole('combobox', { name: 'AWS service' }) as HTMLSelectElement;
    const names = Array.from(select.options).filter(option => option.value !== '' && !option.disabled).map(option => option.text);
    expect(names.sort()).toEqual([...expected]);
    choose(chooser, 'AWS service', expected[0]);
    expect(spend('month')).toBe('$8,000.00');
  }
  openDetails('AI model usage');
  expect(group('AI model usage').queryByText('Use AWS services', { exact: true })).toBeNull();
  mode('Per task');
  expect(screen.queryByRole('combobox', { name: 'AWS service' })).toBeNull();
  expect(cvo()).toBe('$84.21');
});

test('AWS helpers: task-only usage stays shareable, and a monthly bill needs volume to allocate', async () => {
  const write = vi.fn<(text: string) => Promise<void>>().mockResolvedValue();
  clipboard(write);
  // The $1 task total is deliberately replaced when the first AWS item is added.
  fresh(['0', '1', '0', '0', '0', '0', '0', '0']);
  mode('Monthly');
  const search = addAwsService('Finding information', 'AgentCore Web Search');
  edit(numeric(search, 'Search queries per task'), '80');
  expect(cvo()).toBe('$0.70');
  expect(results().queryByLabelText('Monthly cost', { exact: true })).toBeNull();
  mode('Per task');
  expect(spend('task')).toBe('$0.56');
  expect(cvo()).toBe('$0.70');
  await act(async () => { fireEvent.click(results().getByRole('button', { name: 'Copy estimate' })); });
  const task = write.mock.calls.at(-1)![0];
  expect(task).toContain('AgentCore Web Search');
  expect(task).toMatch(/\$7(?:\.00)?[^\n]*1,?000[^\n]*quer/i);
  expect(task).toMatch(/quer[^\n]*per task/i);
  expect(task).not.toMatch(/Tasks per month:|Monthly cost:/i);

  mode('Monthly');
  const info = group('Finding information');
  fireEvent.click(info.getByRole('button', { name: 'Add known cost' }));
  const bill = within(info.getByRole('group', { name: 'Known cost 1' }));
  edit(numeric(bill, 'Cost per month'), '200');
  expect(cvo()).toBe('—');
  monthly('0');
  expect(spend('month')).toBe('$200.00');
  expect(cvo()).toBe('—');
  monthly('1000');
  expect(spend('month')).toBe('$760.00');
  expect(cvo()).toBe('$0.95');
  fireEvent.click(search.getByRole('button', { name: 'Remove item' }));
  expect(numeric(bill, 'Cost per month').value).toBe('200');
  expect(spend('month')).toBe('$200.00');
  expect(cvo()).toBe('$0.25');
  await act(async () => { fireEvent.click(results().getByRole('button', { name: 'Copy estimate' })); });
  expect(write.mock.calls.at(-1)![0]).not.toContain('AgentCore Web Search');
});

test('AWS helpers: currency recovery replaces just the selected service and applies its share once', () => {
  render(createElement(App));
  mode('Monthly');
  const gateway = addAwsService('Infrastructure', 'AgentCore Gateway');
  edit(numeric(gateway, 'Ordinary Gateway operations per task'), '200000');
  setShare(gateway, '50');
  const currency = screen.getByRole('combobox', { name: 'Currency' });
  expect(spend('month')).toBe('$8,050.00');
  fireEvent.change(currency, { target: { value: 'EUR' } });
  expect(gateway.getByRole('alert').textContent).toMatch(/USD.*EUR|EUR.*USD/i);
  subtotal('€7,500.00');
  fireEvent.click(gateway.getByText('Pricing details', { selector: 'summary' }));
  expect(gateway.getAllByText(/\$0\.005[^\n]*1,?000/i).length).toBeGreaterThan(0);
  expect(gateway.getAllByText(/N\. Virginia|us-east-1/i).length).toBeGreaterThan(0);
  expect(gateway.getAllByRole('link').some(link => link.getAttribute('href') === 'https://aws.amazon.com/bedrock/agentcore/pricing/')).toBe(true);

  fireEvent.change(currency, { target: { value: 'USD' } });
  expect(numeric(gateway, 'Ordinary Gateway operations per task').value).toBe('200000');
  expect(spend('month')).toBe('$8,050.00');
  fireEvent.change(currency, { target: { value: 'EUR' } });
  fireEvent.click(gateway.getByRole('button', { name: 'Use a known cost' }));

  const infrastructure = group('Infrastructure');
  expect(infrastructure.queryByRole('group', { name: /^AgentCore Gateway/ })).toBeNull();
  const replacement = within(infrastructure.getByRole('group', { name: 'Known cost 2' }));
  const billed = numeric(replacement, 'Cost per month');
  expect(billed.value).toBe('');
  expect(billed.parentElement?.querySelector('.currency-prefix')?.textContent).toBe('€');
  edit(billed, '200');
  expect(spend('month')).toBe('€8,100.00');
  expect(cvo()).toBe('€85.26');
  expect(infrastructure.getByRole('group', { name: 'Charge 1' })).toBeTruthy();
  expect(numeric(within(infrastructure.getByRole('group', { name: 'Known cost 1' })), 'Cost per month').value).toBe('400');
});

test('AWS helpers: equivalent rollup edits preserve details and deliberate replacement drops only its price references', async () => {
  const write = vi.fn<(text: string) => Promise<void>>().mockResolvedValue();
  clipboard(write);
  render(createElement(App));
  mode('Monthly');
  const gateway = addAwsService('Infrastructure', 'AgentCore Gateway');
  edit(numeric(gateway, 'Ordinary Gateway operations per task'), '200000');
  const search = addAwsService('Finding information', 'AgentCore Web Search');
  choose(search, 'Usage basis', 'Monthly total');
  edit(numeric(search, 'Search queries per month'), '1000');
  expect(spend('month')).toBe('$8,107.00');
  whatIf();
  fireEvent.click(results().getByRole('button', { name: 'Model cost −50%' }));
  expect(results().getByLabelText('Hypothetical monthly cost', { exact: true }).textContent).toBe('$8,007.00');
  expect(spend('month')).toBe('$8,107.00');
  mode('Per task');
  expect(amount('Infrastructure').value).toBe('6');
  edit(amount('Infrastructure'), '6.00');
  mode('Monthly');
  expect(numeric(gateway, 'Ordinary Gateway operations per task').value).toBe('200000');
  await act(async () => { fireEvent.click(results().getByRole('button', { name: 'Copy estimate' })); });
  const before = write.mock.calls.at(-1)![0];
  expect(before).toContain('AgentCore Gateway');
  expect(before).toContain('AgentCore Web Search');
  expect(before).toMatch(/checked[^\n]*20\d{2}/i);
  expect(before).toContain('https://aws.amazon.com/bedrock/agentcore/pricing/');
  excluded('Infrastructure');
  expect(spend('month')).toBe('$7,507.00');
  await act(async () => { fireEvent.click(results().getByRole('button', { name: 'Copy estimate' })); });
  expect(write.mock.calls.at(-1)![0]).not.toContain('AgentCore Gateway');
  expect(write.mock.calls.at(-1)![0]).toContain('AgentCore Web Search');
  excluded('Infrastructure');
  expect(spend('month')).toBe('$8,107.00');
  expect(numeric(gateway, 'Ordinary Gateway operations per task').value).toBe('200000');
  mode('Per task');
  edit(amount('Infrastructure'), '2');
  mode('Monthly');
  expect(spend('month')).toBe('$7,707.00');
  expect(group('Infrastructure').queryByRole('group', { name: /^AgentCore Gateway/ })).toBeNull();
  expect(numeric(search, 'Search queries per month').value).toBe('1000');
  await act(async () => { fireEvent.click(results().getByRole('button', { name: 'Copy estimate' })); });
  expect(write.mock.calls.at(-1)![0]).not.toContain('AgentCore Gateway');
  expect(write.mock.calls.at(-1)![0]).toContain('AgentCore Web Search');
  const info = group('Finding information');
  fireEvent.click(info.getByRole('button', { name: 'Use total instead' }));
  choose(info, 'Cost basis', 'Per month');
  edit(numeric(info, 'Cost per month'), '50');
  expect(spend('month')).toBe('$7,650.00');
  await act(async () => { fireEvent.click(results().getByRole('button', { name: 'Copy estimate' })); });
  expect(write.mock.calls.at(-1)![0]).not.toContain('AgentCore Web Search');

  fireEvent.click(screen.getByRole('button', { name: 'Start blank' }));
  expect(cvo()).toBe('—');
  mode('Monthly');
  expect(group('Finding information').queryByRole('group', { name: /^AgentCore Web Search/ })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Restore example' }));
  expect(cvo()).toBe('$84.21');
});

test('AWS helpers: broad infrastructure categories label known costs and give concrete examples', () => {
  render(createElement(App));
  mode('Monthly');
  openDetails('Infrastructure');
  const infrastructure = group('Infrastructure');
  fireEvent.click(infrastructure.getByRole('button', { name: 'Add known cost' }));
  const first = within(infrastructure.getByRole('group', { name: 'Known cost 2' }));
  const selector = first.getByRole('combobox', { name: 'Infrastructure category' }) as HTMLSelectElement;
  const broad = [
    ['APIs and events', /API Gateway.*SQS/i],
    ['Observability', /CloudWatch.*X-Ray/i],
    ['Audio and language processing', /Transcribe.*Comprehend/i],
    ['Supporting charges', /storage.*(?:network|data transfer)/i],
    ['Execution and orchestration', /Lambda.*Step Functions/i],
    ['State and caching', /DynamoDB.*(?:ElastiCache|Valkey)/i],
  ] as const;
  expect(Array.from(selector.options, option => option.text).sort()).toEqual([...broad.map(([label]) => label), 'Other'].sort());
  edit(numeric(first, 'Cost per month'), '24');
  for (const [label, example] of broad) {
    choose(first, 'Infrastructure category', label);
    expect(first.getByText(example)).toBeTruthy();
    expect(numeric(first, 'Cost per month').value).toBe('24');
    expect(spend('month')).toBe('$8,024.00');
  }

  fireEvent.click(infrastructure.getByRole('button', { name: 'Add known cost' }));
  const second = within(infrastructure.getByRole('group', { name: 'Known cost 3' }));
  choose(second, 'Infrastructure category', 'Supporting charges');
  choose(second, 'Cost basis', 'Per task');
  edit(numeric(second, 'Cost per task'), '1');
  expect(spend('month')).toBe('$8,124.00');
  mode('Per task');
  expect(amount('Infrastructure').value).toBe('6.24');
  mode('Monthly');
  expect(selector.selectedOptions[0]?.text).toBe('State and caching');
  expect(numeric(second, 'Cost per task').value).toBe('1');
});

test('AWS helpers: paid external tools reuse manual usage and retain their name', async () => {
  const write = vi.fn<(text: string) => Promise<void>>().mockResolvedValue();
  clipboard(write);
  render(createElement(App));
  mode('Monthly');
  openDetails('Infrastructure');
  const infrastructure = group('Infrastructure');
  fireEvent.click(infrastructure.getByRole('button', { name: 'Add charge' }));
  const paid = within(infrastructure.getByRole('group', { name: 'Charge 2' }));
  edit(paid.getByRole('textbox', { name: 'Tool or API name' }), 'Report lookups');
  edit(numeric(paid, 'Actions per task'), '2.5');
  edit(numeric(paid, 'Unit price'), '0.02');
  expect(spend('month')).toBe('$8,005.00');
  mode('Per task');
  expect(amount('Infrastructure').value).toBe('5.05');
  mode('Monthly');
  expect((paid.getByRole('textbox', { name: 'Tool or API name' }) as HTMLInputElement).value).toBe('Report lookups');
  await act(async () => { fireEvent.click(results().getByRole('button', { name: 'Copy estimate' })); });
  expect(write.mock.calls.at(-1)![0]).toMatch(/Report lookups[^\n]*\$0\.02 per unit[^\n]*usage per task/i);
});

test('AWS helpers: unfinished operations, inventory and share stay invalid until edited, then sharing uses the recovered share', async () => {
  const write = vi.fn<(text: string) => Promise<void>>().mockResolvedValue();
  clipboard(write);
  render(createElement(App));
  mode('Monthly');
  const gateway = addAwsService('Infrastructure', 'AgentCore Gateway');
  const operations = numeric(gateway, 'Ordinary Gateway operations per task');
  edit(operations, '200000');
  fireEvent.click(gateway.getByRole('checkbox', { name: 'Include tool indexing' }));
  const indexed = numeric(gateway, 'Indexed tools for the full month');
  edit(indexed, '500');
  setShare(gateway, '50');
  const shareInput = numeric(gateway, /Share attributable/);
  expect(spend('month')).toBe('$8,050.05');

  for (const [input, value] of [[operations, '200000'], [indexed, '500'], [shareInput, '50']] as const) {
    const validity = { badInput: true };
    Object.defineProperty(input, 'validity', { configurable: true, value: validity });
    fireEvent.input(input, { target: { value: '' } });
    fireEvent.blur(input);
    expect(input.getAttribute('aria-invalid')).toBe('true');
    subtotal('$7,500.00');
    validity.badInput = false;
    edit(input, value);
    expect(input.getAttribute('aria-invalid')).not.toBe('true');
    expect(spend('month')).toBe('$8,050.05');
  }

  await act(async () => { fireEvent.click(results().getByRole('button', { name: 'Copy estimate' })); });
  expect(write.mock.calls.at(-1)![0]).toMatch(/AgentCore Gateway[^\n]*Workload share 50%/);
});

test('AWS helpers: derived overflow is explained in the affected category and clears on recovery', () => {
  render(createElement(App));
  mode('Monthly');
  const runtime = addAwsService('Infrastructure', 'AgentCore Runtime');
  choose(runtime, 'Resource time unit', 'Hours');
  const vcpu = numeric(runtime, 'vCPU-hours per task');
  edit(vcpu, '1e308');
  edit(numeric(runtime, 'Memory GB-hours per task'), '0');
  const infrastructure = group('Infrastructure');
  expect(infrastructure.getByRole('alert').textContent).toMatch(/too large for the supported range/i);
  subtotal('$7,500.00');

  edit(vcpu, '1');
  expect(infrastructure.queryByRole('alert')).toBeNull();
  expect(spend('month')).toBe('$8,012.76');
});

test('manual currency amounts keep their numbers, while reset clears new data and restores coherent detail', () => {
  mixed();
  fireEvent.change(screen.getByRole('combobox', { name: 'Currency' }), { target: { value: 'EUR' } });
  expect(spend('month')).toBe('€1,200.00');
  mode('Per task');
  expect(cvo()).toBe('€1.50');
  fireEvent.click(screen.getByRole('button', { name: 'Start blank' }));
  expect((screen.getByRole('radio', { name: 'Per task' }) as HTMLInputElement).checked).toBe(true);
  categories.forEach(name => expect(amount(name).value).toBe(''));
  expect(numeric(screen, /^Acceptance \(%\)$/i).value).toBe('');
  mode('Monthly');
  expect(numeric(screen, /^Tasks per month$/i).value).toBe('');
  fireEvent.click(screen.getByRole('button', { name: 'Restore example' }));
  expect((screen.getByRole('radio', { name: 'Per task' }) as HTMLInputElement).checked).toBe(true);
  expect(cvo()).toBe('€84.21');
  expect(amount('Additional costs').value).toBe('0');
  openDetails('Finding information');
  expect(group('Finding information').getAllByRole('group', { name: /^(?:Charge|Known cost) \d+$/i })).toHaveLength(2);
  expect(spend('month')).toBe('€8,000.00');
});
