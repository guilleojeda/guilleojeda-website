// @vitest-environment jsdom
import { createElement } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import App from './App';

afterEach(cleanup);

const categories = [
  'AI model usage',
  'Finding information',
  'Infrastructure',
  'Automated checks',
  'Human work',
  'Corrections & fallback',
  'Downstream consequences',
  'Additional costs',
] as const;

type Category = typeof categories[number];

function field(label: string | RegExp) {
  const name = label === 'Tasks per month (N)' ? /^Tasks per month(?: \(N\))?$/
    : label === 'Accepted tasks per month (A)' ? /^(?:Accepted tasks per month|Expected accepted tasks\/month)(?: \(A\))?$/
      : label;
  return screen.getByLabelText(name, { selector: 'input, select' });
}

function selectMode(mode: 'Per task' | 'Monthly') {
  fireEvent.click(screen.getByRole('radio', { name: mode }));
}

function renderMonthly() {
  render(createElement(App));
  selectMode('Monthly');
}

function enter(label: string | RegExp, value: string) {
  if (/hourly labor|manual hours/i.test(String(label))) openManualComparison();
  fireEvent.change(field(label), { target: { value } });
  fireEvent.blur(field(label));
}

function markNativeBadInput(input: HTMLElement, value: string) {
  Object.defineProperty(input, 'validity', { configurable: true, value: { badInput: true } });
  fireEvent.input(input, { target: { value } });
}

function card(name: Category) {
  return within(screen.getByRole('group', { name }));
}

function estimate(name: Category) {
  const inputs = card(name).getAllByRole('spinbutton', { name: /^Cost per task$/i, hidden: true });
  const taskInput = inputs.find(input => input.id.endsWith('-cost-per-task'));
  if (!taskInput) throw new Error(`No per-task cost input for ${name}.`);
  return taskInput;
}

function setEstimate(name: Category, value: string) {
  const monthly = (screen.getByRole('radio', { name: 'Monthly' }) as HTMLInputElement).checked;
  if (monthly) selectMode('Per task');
  const input = estimate(name);
  fireEvent.change(input, { target: { value } });
  fireEvent.blur(input);
  if (monthly) selectMode('Monthly');
}

function renderFresh() {
  render(createElement(App));
  fireEvent.click(screen.getByRole('button', { name: /Start blank/i }));
  selectMode('Monthly');
}

function openManualComparison() {
  const summary = screen.getByText(/^Manual comparison/, { selector: 'summary' });
  if (!summary.closest('details')?.open) fireEvent.click(summary);
}

function openMethodology() {
  fireEvent.click(screen.getByText(/how this estimate works/i, { selector: 'summary' }));
}

function enterTaskAmounts(values: readonly string[] = ['0.1', '0.2', '0.3', '0.4', '0.5', '0.6', '0.7', '0']) {
  expect(values).toHaveLength(categories.length);
  const monthly = (screen.getByRole('radio', { name: 'Monthly' }) as HTMLInputElement).checked;
  if (monthly) selectMode('Per task');
  categories.forEach((name, index) => {
    const input = estimate(name);
    fireEvent.change(input, { target: { value: values[index] ?? '' } });
    fireEvent.blur(input);
  });
  if (monthly) selectMode('Monthly');
}

function enterQuickCosts(values: readonly string[] = ['0.1', '0.2', '0.3', '0.4', '0.5', '0.6', '0.7', '0']) {
  enterTaskAmounts(values);
  enter('Tasks per month (N)', '10');
  enter('Accepted tasks per month (A)', '8');
}

function enterMonthlyTotals(values: readonly (string | null)[]) {
  expect(values).toHaveLength(categories.length);
  selectMode('Per task');
  enter('Acceptance (%)', '80');
  selectMode('Monthly');
  categories.forEach((name, index) => {
    const group = card(name);
    fireEvent.change(group.getByRole('combobox', { name: 'Cost basis' }), { target: { value: 'month' } });
    const value = values[index];
    if (value !== null) fireEvent.change(group.getByRole('spinbutton', { name: 'Cost per month' }), { target: { value } });
  });
}

function results() {
  return within(screen.getByRole('region', { name: 'Results' }));
}

function costMix() {
  return within(results().getByRole('group', { name: 'Where the cost goes' }));
}

function stubClipboard(clipboard: Pick<Clipboard, 'writeText'> | undefined) {
  const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: clipboard });
  return () => {
    if (original) Object.defineProperty(navigator, 'clipboard', original);
    else Reflect.deleteProperty(navigator, 'clipboard');
  };
}

function expectMoney(label: string, expected: string) {
  expect(results().getByLabelText(label).textContent?.trim()).toBe(expected);
}

function expectNoCvo() {
  expectMoney('Cost per accepted task', '—');
}

function expectUnresolved(subtotal: string) {
  expectMoney('Known subtotal', subtotal);
  expect(results().queryByLabelText('Monthly cost')?.textContent ?? '').not.toMatch(/\d|NaN|Infinity/);
  expectNoCvo();
}

function expectIncomplete(subtotal: string) {
  expectUnresolved(subtotal);
  expect(results().getAllByText(/incomplete/i).length).toBeGreaterThan(0);
}

function expectInvalid(subtotal: string) {
  expectUnresolved(subtotal);
  expect(results().getAllByText(/check|correct|invalid/i).length).toBeGreaterThan(0);
}

test('opens in Per task with the eight category amounts and no monthly count controls', () => {
  render(createElement(App));
  expect((screen.getByRole('radio', { name: 'Per task' }) as HTMLInputElement).checked).toBe(true);
  expect((field('Acceptance (%)') as HTMLInputElement).value).toBe('95');
  expect(screen.queryByRole('spinbutton', { name: /Tasks per month/i })).toBeNull();
  expect(screen.queryByRole('spinbutton', { name: /Accepted tasks per month/i })).toBeNull();
  expect(screen.queryByText(/100 reports.*95 accepted.*8 manual hours per report/i)).toBeNull();
  expect(screen.queryByText(/^Your estimate(?: · edited example)?$/i)).toBeNull();
  expect(screen.getByRole('button', { name: 'Start blank' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Restore example' })).toBeNull();
  expectMoney('Cost per task', '$80.00');
  expectMoney('Cost per accepted task', '$84.21');
  expectMoney('Manual labor baseline per accepted task', '$400.00');
  expect(results().queryByLabelText('Known subtotal')).toBeNull();
  expect(card('Human work').getByText(/62\.5\s?%/)).toBeTruthy();
  expect(card('AI model usage').getByRole('button', { name: 'Monthly details' })).toBeTruthy();
  categories.slice(1, 4).forEach(name => {
    expect(card(name).getByRole('button', { name: 'Monthly details' })).toBeTruthy();
  });
  categories.slice(4, 6).forEach(name => {
    expect(card(name).getByRole('button', { name: 'Monthly details' })).toBeTruthy();
  });
  expect(card('Downstream consequences').getByRole('button', { name: 'Monthly details' })).toBeTruthy();
  expect((estimate('AI model usage') as HTMLInputElement).value).toBe('2');
  expect((estimate('Finding information') as HTMLInputElement).value).toBe('1');
  expect((estimate('Infrastructure') as HTMLInputElement).value).toBe('5');
  expect((estimate('Automated checks') as HTMLInputElement).value).toBe('1');
  expect((estimate('Human work') as HTMLInputElement).value).toBe('50');
  expect((estimate('Corrections & fallback') as HTMLInputElement).value).toBe('20');
  expect((estimate('Downstream consequences') as HTMLInputElement).value).toBe('1');
  expect((estimate('Additional costs') as HTMLInputElement).value).toBe('0');
});

test('the provenance story stays hidden while example, blank, and restore actions remain available', () => {
  const { container } = render(createElement(App));
  selectMode('Monthly');
  const noVisibleProvenance = () => {
    expect(container.querySelector('.provenance')).toBeNull();
    expect(screen.queryByText(/illustrative example/i)).toBeNull();
    expect(screen.queryByText(/^Your estimate(?: · edited example)?$/i)).toBeNull();
  };

  noVisibleProvenance();
  expect(screen.getByRole('button', { name: 'Start blank' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Restore example' })).toBeNull();
  enter('Tasks per month (N)', '99');
  noVisibleProvenance();
  expect(screen.getByRole('button', { name: 'Restore example' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Restore example' }));
  selectMode('Monthly');
  expect((field('Tasks per month (N)') as HTMLInputElement).value).toBe('100');
  noVisibleProvenance();
  fireEvent.click(screen.getByRole('button', { name: 'Start blank' }));
  selectMode('Monthly');
  expect((field('Tasks per month (N)') as HTMLInputElement).value).toBe('');
  expect(screen.getByRole('button', { name: 'Restore example' })).toBeTruthy();
  noVisibleProvenance();
});

test('the report result explains the cost mix and offers a what-if comparison and copy action', () => {
  renderMonthly();
  const mix = results().queryByRole('group', { name: 'Where the cost goes' });
  expect.soft(mix).not.toBeNull();
  if (mix) {
    expect.soft(within(mix).getByText('The largest cost category is Human work, at 62.5% of this estimate.')).toBeTruthy();
    expect.soft(within(mix).getByLabelText('Human work and corrections share').textContent?.trim()).toBe('87.5%');
    expect.soft(within(mix).getByLabelText('AI model usage share').textContent?.trim()).toBe('2.5%');
    expect.soft(within(mix).getByLabelText('Other operating costs share').textContent?.trim()).toBe('10%');
  }
  expect.soft(results().queryByText('What if?', { selector: 'summary' })).not.toBeNull();
  expect.soft(results().queryByRole('button', { name: 'Copy estimate' })).not.toBeNull();
});

test('cost mix follows the active detailed source and excluded categories', () => {
  renderMonthly();
  const model = card('AI model usage');
  fireEvent.click(model.getByRole('button', { name: 'Show details' }));
  fireEvent.change(model.getByRole('spinbutton', { name: 'Calls per task' }), { target: { value: '50' } });
  expectMoney('Monthly cost', '$8,200.00');
  expect(model.getByLabelText('Cost per month').textContent?.trim()).toBe('$400.00');
  expect(costMix().getByLabelText('AI model usage share').textContent?.trim()).toBe('4.9%');

  fireEvent.click(card('Human work').getByRole('checkbox', { name: /doesn.t apply/i }));
  fireEvent.click(card('Corrections & fallback').getByRole('checkbox', { name: /doesn.t apply/i }));
  expectMoney('Monthly cost', '$1,200.00');
  expect(costMix().getByLabelText('Human work and corrections share').textContent?.trim()).toBe('0%');
  expect(costMix().getByLabelText('AI model usage share').textContent?.trim()).toBe('33.3%');
  expect(costMix().getByLabelText('Other operating costs share').textContent?.trim()).toBe('66.7%');
  expect(costMix().getByText('The largest cost category is Infrastructure, at 41.7% of this estimate.')).toBeTruthy();
});

test('incomplete, invalid, and overflowing costs withhold the cost mix', () => {
  renderMonthly();
  setEstimate('Finding information', '');
  expect(costMix().getByText('Complete all cost entries to see the mix.')).toBeTruthy();
  expect(costMix().queryByLabelText('Human work and corrections share')).toBeNull();

  setEstimate('Finding information', '-1');
  expect(costMix().getByText('Complete all cost entries to see the mix.')).toBeTruthy();

  setEstimate('Human work', '1e308');
  setEstimate('Corrections & fallback', '1e308');
  expect(results().getByText(/too large|supported range/i)).toBeTruthy();
  expect(costMix().getByText('Complete all cost entries to see the mix.')).toBeTruthy();
});

test('what-if changes are hypothetical, use effective detailed costs, and closing resets to original', () => {
  renderMonthly();
  expectMoney('Monthly cost', '$8,000.00');
  expectMoney('Cost per accepted task', '$84.21');
  const disclosure = results().getByText('What if?', { selector: 'summary' });
  expect(disclosure.closest('details')?.open).toBe(false);
  fireEvent.click(disclosure);

  fireEvent.click(results().getByRole('button', { name: 'Model cost −50%' }));
  expect(results().getByLabelText('Hypothetical monthly cost').textContent?.trim()).toBe('$7,900.00');
  expect(results().getByLabelText('Hypothetical cost per accepted task').textContent?.trim()).toBe('$83.16');
  expectMoney('Monthly cost', '$8,000.00');
  expectMoney('Cost per accepted task', '$84.21');
  expect(card('AI model usage').getByLabelText('Cost per month').textContent?.trim()).toBe('$200.00');

  fireEvent.click(card('AI model usage').getByRole('button', { name: 'Show details' }));
  fireEvent.change(card('AI model usage').getByRole('spinbutton', { name: 'Calls per task' }), { target: { value: '50' } });
  expectMoney('Monthly cost', '$8,200.00');
  expect(results().getByLabelText('Hypothetical monthly cost').textContent?.trim()).toBe('$8,000.00');
  expect(results().getByLabelText('Hypothetical cost per accepted task').textContent?.trim()).toBe('$84.21');
  expect(card('AI model usage').getByLabelText('Cost per month').textContent?.trim()).toBe('$400.00');

  fireEvent.click(card('AI model usage').getByRole('checkbox', { name: /doesn.t apply/i }));
  expectMoney('Monthly cost', '$7,800.00');
  expect(results().getByLabelText('Hypothetical monthly cost').textContent?.trim()).toBe('$7,800.00');
  expect(results().getByLabelText('Hypothetical cost per accepted task').textContent?.trim()).toBe('$82.11');
  expect(results().getByText(/Only model usage changes; other costs and acceptance stay fixed\./i)).toBeTruthy();

  fireEvent.click(results().getByRole('button', { name: 'Human work −20%' }));
  expect(results().getByLabelText('Hypothetical monthly cost').textContent?.trim()).toBe('$6,800.00');
  expect(results().getByLabelText('Hypothetical cost per accepted task').textContent?.trim()).toBe('$71.58');
  fireEvent.click(results().getByRole('button', { name: 'Original' }));
  expect(results().getByRole('button', { name: 'Original' }).getAttribute('aria-pressed')).toBe('true');
  expect(results().queryByLabelText('Hypothetical monthly cost')).toBeNull();
  fireEvent.click(results().getByRole('button', { name: 'Human work −20%' }));
  fireEvent.click(disclosure);
  expect(disclosure.closest('details')?.open).toBe(false);
  expect(results().queryByLabelText('Hypothetical monthly cost')).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: 'Start blank' }));
  fireEvent.click(screen.getByRole('button', { name: 'Restore example' }));
  fireEvent.click(results().getByText('What if?', { selector: 'summary' }));
  expect(results().getByRole('button', { name: 'Original' }).getAttribute('aria-pressed')).toBe('true');
  expect(results().queryByLabelText('Hypothetical monthly cost')).toBeNull();
});

test('what-if preview is hidden when accepted tasks are zero while valid zero estimates remain copyable', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  const restoreClipboard = stubClipboard({ writeText });
  try {
    renderMonthly();
    enter('Accepted tasks per month (A)', '0');
    expectNoCvo();
    expect(results().queryByText('What if?', { selector: 'summary' })).toBeNull();
    fireEvent.click(results().getByRole('button', { name: 'Copy estimate' }));
    await screen.findByText('Estimate copied.');
    const snapshot = String(writeText.mock.calls[0]?.[0]);
    expect(snapshot).toContain('Accepted tasks/month: 0');
    expect(snapshot).toContain('Cost per accepted task: Not defined (zero acceptance)');
  } finally {
    restoreClipboard();
  }
});

test('copy snapshot uses effective values, provenance, assumptions, exclusions, and optional baseline', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  const restoreClipboard = stubClipboard({ writeText });
  try {
    renderMonthly();
    fireEvent.click(results().getByRole('button', { name: 'Copy estimate' }));
    await screen.findByText('Estimate copied.');
    const exampleSnapshot = String(writeText.mock.calls[0]?.[0]);
    expect(exampleSnapshot).toContain('Provenance: Illustrative report example; values are not published provider prices.');
    expect(exampleSnapshot).toContain('Tasks per month: 100');
    expect(exampleSnapshot).toContain('Accepted tasks/month: 95');
    expect(exampleSnapshot).toContain('AI model usage: $200.00');
    expect(exampleSnapshot).toContain('Downstream consequences: $100.00');
    expect(exampleSnapshot).toContain('Monthly cost: $8,000.00');
    expect(exampleSnapshot).toContain('Cost per accepted task: $84.21');
    expect(exampleSnapshot).toContain('Manual labor baseline: $400.00 per accepted task (8 hours per task × $50.00 per hour).');
    expect(exampleSnapshot).toContain('Count all costs for the same work and period.');

    enter('Accepted tasks per month (A)', '0');
    fireEvent.click(card('Human work').getByRole('checkbox', { name: /doesn.t apply/i }));
    enter(/manual hours per (?:accepted )?task/i, '-1');
    expect(results().getByRole('button', { name: 'Copy estimate' })).toBeTruthy();
    fireEvent.click(results().getByRole('button', { name: 'Copy estimate' }));
    await screen.findByText('Estimate copied.');
    const editedSnapshot = String(writeText.mock.calls[1]?.[0]);
    expect(editedSnapshot).toContain('Provenance: Edited estimate based on the illustrative report example.');
    expect(editedSnapshot).toContain('Human work — Excluded (doesn’t apply): $0.00');
    expect(editedSnapshot).not.toContain('Manual labor baseline:');
    expect(editedSnapshot).toContain('Cost per accepted task: Not defined (zero acceptance)');
  } finally {
    restoreClipboard();
  }
});

test('fresh estimates can be copied after completion without claiming an illustrative example', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  const restoreClipboard = stubClipboard({ writeText });
  try {
    renderFresh();
    enterQuickCosts();
    fireEvent.click(results().getByRole('button', { name: 'Copy estimate' }));
    await screen.findByText('Estimate copied.');
    const snapshot = String(writeText.mock.calls[0]?.[0]);
    expect(snapshot).toContain('Provenance: Fresh user-entered estimate.');
    expect(snapshot).toContain('Monthly cost: $28.00');
    expect(snapshot).not.toContain('Manual labor baseline:');
  } finally {
    restoreClipboard();
  }
});

test('copy failure exposes a selected read-only snapshot and resets feedback after an estimate edit', async () => {
  const writeText = vi.fn().mockRejectedValue(new Error('permission denied'));
  const restoreClipboard = stubClipboard({ writeText });
  try {
    renderMonthly();
    fireEvent.click(results().getByRole('button', { name: 'Copy estimate' }));
    const fallback = await screen.findByRole('textbox', { name: 'Estimate text to copy' }) as HTMLTextAreaElement;
    expect(await screen.findByText(/Copy failed.*selected for manual copying/i)).toBeTruthy();
    expect(fallback.readOnly).toBe(true);
    expect(document.activeElement).toBe(fallback);
    expect(fallback.selectionStart).toBe(0);
    expect(fallback.selectionEnd).toBe(fallback.value.length);
    expect(fallback.value).toContain('Monthly cost: $8,000.00');

    setEstimate('Human work', '40');
    expect(results().queryByText(/Copy failed|Clipboard unavailable|Estimate copied|Copying estimate/i)).toBeNull();
    expect(results().queryByRole('textbox', { name: 'Estimate text to copy' })).toBeNull();
  } finally {
    restoreClipboard();
  }
});

test('missing clipboard support exposes and selects the manual copy fallback', async () => {
  const restoreClipboard = stubClipboard(undefined);
  try {
    renderMonthly();
    fireEvent.click(results().getByRole('button', { name: 'Copy estimate' }));
    const fallback = await screen.findByRole('textbox', { name: 'Estimate text to copy' }) as HTMLTextAreaElement;
    expect(await screen.findByText(/Clipboard unavailable.*selected for manual copying/i)).toBeTruthy();
    expect(fallback.readOnly).toBe(true);
    expect(document.activeElement).toBe(fallback);
    expect(fallback.selectionStart).toBe(0);
    expect(fallback.selectionEnd).toBe(fallback.value.length);
  } finally {
    restoreClipboard();
  }
});

test('a late clipboard success cannot confirm a snapshot after its estimate changes', async () => {
  let resolveWrite: (() => void) | undefined;
  const pendingWrite = new Promise<void>(resolve => { resolveWrite = resolve; });
  const writeText = vi.fn(() => pendingWrite);
  const restoreClipboard = stubClipboard({ writeText });
  try {
    renderMonthly();
    fireEvent.click(results().getByRole('button', { name: 'Copy estimate' }));
    expect(results().getByText('Copying estimate…')).toBeTruthy();
    enter('Accepted tasks per month (A)', '90');
    expect(results().queryByText(/Copy failed|Clipboard unavailable|Estimate copied|Copying estimate/i)).toBeNull();
    await act(async () => {
      resolveWrite?.();
      await pendingWrite;
    });
    expect(results().queryByText(/Copy failed|Clipboard unavailable|Estimate copied|Copying estimate/i)).toBeNull();
    expect(results().getByRole('button', { name: 'Copy estimate' })).toBeTruthy();
  } finally {
    restoreClipboard();
  }
});

test('Start blank clears all assumptions and exclusions while preserving currency', () => {
  renderMonthly();
  enter('Currency', 'EUR');
  fireEvent.click(card('Human work').getByRole('checkbox', { name: /doesn.t apply/i }));
  fireEvent.click(screen.getByRole('button', { name: /Start blank/i }));
  selectMode('Monthly');
  expect((field('Tasks per month (N)') as HTMLInputElement).value).toBe('');
  expect((field('Accepted tasks per month (A)') as HTMLInputElement).value).toBe('');
  expect((field('Currency') as HTMLInputElement).value).toBe('EUR');
  openManualComparison();
  expect((field(/hourly labor cost/i) as HTMLInputElement).value).toBe('');
  expect((field(/manual hours per (?:accepted )?task/i) as HTMLInputElement).value).toBe('');
  categories.forEach(name => {
    expect((estimate(name) as HTMLInputElement).value).toBe('');
    expect((card(name).getByRole('checkbox', { name: /doesn.t apply/i }) as HTMLInputElement).checked).toBe(false);
  });
  expect(within(screen.getByRole('region', { name: 'Your workload' })).getByText(/same.*work.*period|same.*period.*work/i)).toBeTruthy();
  expect(screen.queryAllByRole('alert')).toHaveLength(0);
  expectIncomplete('€0.00');
  expect(results().queryByLabelText('Manual labor baseline per accepted task')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /restore example/i }));
  selectMode('Monthly');
  expect((field('Tasks per month (N)') as HTMLInputElement).value).toBe('100');
  expect((field('Accepted tasks per month (A)') as HTMLInputElement).value).toBe('95');
  expectMoney('Monthly cost', '€8,000.00');
  expectMoney('Cost per accepted task', '€84.21');
  expectMoney('Manual labor baseline per accepted task', '€400.00');
  expect(screen.queryByText(/illustrative example/i)).toBeNull();
});

test('numeric fields expose genuine numeric semantics for counts, money, hours, and rates', () => {
  renderMonthly();
  expect(screen.getByRole('spinbutton', { name: /^Tasks per month(?: \(N\))?$/ })).toBe(field('Tasks per month (N)'));
  expect(screen.getByRole('spinbutton', { name: /^Accepted tasks per month(?: \(A\))?$/ })).toBe(field('Accepted tasks per month (A)'));
  selectMode('Per task');
  categories.forEach(name => expect(card(name).getByRole('spinbutton', { name: /^Cost per task$/i })).toBe(estimate(name)));
  openManualComparison();
  expect(screen.getByRole('spinbutton', { name: /hourly labor cost/i })).toBe(field(/hourly labor cost/i));
  expect(screen.getByRole('spinbutton', { name: /manual hours per (?:accepted )?task/i })).toBe(field(/manual hours per (?:accepted )?task/i));
});

test('numeric fields reject alphabetic paste and allow decimal money paste', () => {
  renderMonthly();
  const input = estimate('AI model usage') as HTMLInputElement;
  const paste = (value: string) => {
    const event = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'clipboardData', { value: { getData: () => value } });
    return input.dispatchEvent(event);
  };

  expect(paste('letters')).toBe(false);
  expect(paste('0.004')).toBe(true);
});

test('a native partial numeric entry remains invalid after blur and recovers on a valid amount', () => {
  renderMonthly();
  const model = card('AI model usage');
  fireEvent.click(model.getByRole('button', { name: /details/i }));
  fireEvent.click(model.getByRole('button', { name: 'Use total instead' }));
  fireEvent.change(model.getByRole('combobox', { name: 'Cost basis' }), { target: { value: 'task' } });
  selectMode('Per task');
  const input = model.getByRole('spinbutton', { name: 'Cost per task' }) as HTMLInputElement;
  const validity = { badInput: true };
  Object.defineProperty(input, 'validity', { configurable: true, value: validity });

  fireEvent.input(input, { target: { value: '201' } });
  expect(input.getAttribute('aria-invalid')).not.toBe('true');
  expectNoCvo();
  expectMoney('Known subtotal', '$78.00');
  fireEvent.blur(input);
  expect(input.getAttribute('aria-invalid')).toBe('true');
  expect(input.getAttribute('aria-describedby')?.split(/\s+/)).toContain(`${input.id}-error`);
  expect(screen.getByRole('alert').textContent).toMatch(/finite/i);

  validity.badInput = false;
  fireEvent.input(input, { target: { value: '' } });
  expect(input.getAttribute('aria-invalid')).not.toBe('true');
  expect(screen.queryAllByRole('alert')).toHaveLength(0);
  expectNoCvo();

  fireEvent.input(input, { target: { value: '2' } });
  expect(input.getAttribute('aria-invalid')).not.toBe('true');
  expectMoney('Cost per accepted task', '$84.21');
  selectMode('Monthly');
  expectMoney('Monthly cost', '$8,000.00');
  expectMoney('Cost per accepted task', '$84.21');
});

test('native bad input is retained as invalid across counts, costs, rates, and hours', () => {
  renderMonthly();
  const items = field('Tasks per month (N)');
  markNativeBadInput(items, '50');
  expectNoCvo();
  fireEvent.blur(items);
  expect(items.getAttribute('aria-invalid')).toBe('true');
  const taskError = screen.getAllByRole('alert').find(alert => /whole number/i.test(alert.textContent ?? ''));
  expect(taskError?.textContent).toMatch(/whole number/i);

  const accepted = field('Accepted tasks per month (A)');
  markNativeBadInput(accepted, '90');
  fireEvent.blur(accepted);
  expect(accepted.getAttribute('aria-invalid')).toBe('true');
  expect(screen.getAllByRole('alert').length).toBeGreaterThan(0);

  openManualComparison();
  const rate = field(/hourly labor cost/i);
  const hours = field(/manual hours per (?:accepted )?task/i);
  markNativeBadInput(rate, '5e');
  fireEvent.blur(rate);
  expect(rate.getAttribute('aria-invalid')).toBe('true');
  markNativeBadInput(hours, '-');
  fireEvent.blur(hours);
  expect(hours.getAttribute('aria-invalid')).toBe('true');
  expectMoney('Cost per accepted task', '—');
});

test('native change and input events preserve unchanged values and mark bad drafts once', () => {
  renderMonthly();
  const input = estimate('AI model usage') as HTMLInputElement;
  fireEvent.change(input, { target: { value: '200' } });
  fireEvent.input(input, { target: { value: '200' } });

  Object.defineProperty(input, 'validity', { configurable: true, value: { badInput: true } });
  fireEvent.change(input, { target: { value: '201' } });
  expectNoCvo();
  fireEvent.input(input, { target: { value: '202' } });
  expectNoCvo();
  fireEvent.blur(input);
  expect(input.getAttribute('aria-invalid')).toBe('true');
});

test('lowering tasks per month after blur associates the cross-count error with accepted tasks', () => {
  renderMonthly();
  const workItems = field('Tasks per month (N)');
  const acceptedOutcomes = field('Accepted tasks per month (A)');
  fireEvent.change(workItems, { target: { value: '50' } });
  expect(screen.queryAllByRole('alert')).toHaveLength(0);
  expect(acceptedOutcomes.getAttribute('aria-invalid')).not.toBe('true');
  expectNoCvo();

  fireEvent.blur(workItems);
  const error = screen.getByRole('alert');
  expect(error.textContent).toMatch(/cannot exceed/i);
  expect(acceptedOutcomes.getAttribute('aria-invalid')).toBe('true');
  expect(acceptedOutcomes.getAttribute('aria-describedby')?.split(/\s+/)).toContain(error.id);
  fireEvent.change(workItems, { target: { value: '100' } });
  expect(screen.queryAllByRole('alert')).toHaveLength(0);
  expect(acceptedOutcomes.getAttribute('aria-invalid')).not.toBe('true');
  expectMoney('Cost per accepted task', '$84.21');
});

test('withholds CVO during invalid count entry, shows its associated error after blur, and recovers while editing', () => {
  renderMonthly();
  const accepted = field('Accepted tasks per month (A)');
  fireEvent.change(accepted, { target: { value: '101' } });
  expectNoCvo();
  expect(accepted.getAttribute('aria-invalid')).not.toBe('true');
  expect(screen.queryAllByRole('alert')).toHaveLength(0);
  fireEvent.blur(accepted);
  expect(accepted.getAttribute('aria-invalid')).toBe('true');
  const error = screen.getByRole('alert');
  expect(error.textContent).toMatch(/cannot exceed|no greater than/i);
  expect(error.id).not.toBe('');
  expect(accepted.getAttribute('aria-describedby')?.split(/\s+/)).toContain(error.id);
  expect(field('Tasks per month (N)').getAttribute('aria-invalid')).not.toBe('true');
  fireEvent.change(accepted, { target: { value: '95' } });
  expect(screen.queryAllByRole('alert')).toHaveLength(0);
  expect(accepted.getAttribute('aria-invalid')).not.toBe('true');
  expectMoney('Cost per accepted task', '$84.21');
});

test('cost definitions and optional comparison controls are available on demand', () => {
  renderMonthly();
  expect(screen.queryByRole('spinbutton', { name: /hourly labor cost/i })).toBeNull();
  for (const name of categories) {
    const help = card(name).getByRole('button', { name: /about|what.*included/i });
    expect(help.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(help);
    expect(help.getAttribute('aria-expanded')).toBe('true');
    const controlledId = help.getAttribute('aria-controls');
    expect(controlledId).toBeTruthy();
    expect(document.getElementById(controlledId ?? '')?.textContent?.trim()).toBeTruthy();
    fireEvent.click(help);
    expect(help.getAttribute('aria-expanded')).toBe('false');
  }
  openMethodology();
  expect(screen.getByText(/Keep bundled charges out of rows for their included components/i)).toBeTruthy();
  expect(card('Downstream consequences').getByText(/already|elsewhere/i)).toBeTruthy();
  openManualComparison();
  expect(screen.getByRole('spinbutton', { name: /hourly labor cost/i })).toBeTruthy();
});

test('manually entered per-task costs produce the monthly total, accepted count, CVO, and eight contributions', () => {
  renderFresh();
  enterQuickCosts();
  expectMoney('Monthly cost', '$28.00');
  expectMoney('Cost per accepted task', '$3.50');
  expect(results().getByLabelText('Accepted tasks').textContent?.trim()).toBe('8');
  categories.forEach((name, index) => {
    expect((estimate(name) as HTMLInputElement).value).toBe(['0.1', '0.2', '0.3', '0.4', '0.5', '0.6', '0.7', '0'][index]);
  });
});

test('the prefilled eight-hour example stays editable without an extra load action', () => {
  renderMonthly();
  expect((field('Tasks per month (N)') as HTMLInputElement).value).toBe('100');
  expect((field('Accepted tasks per month (A)') as HTMLInputElement).value).toBe('95');
  openManualComparison();
  expect((field(/hourly labor cost/i) as HTMLInputElement).value).toBe('50');
  expect((field(/manual hours per (?:accepted )?task/i) as HTMLInputElement).value).toBe('8');
  const amounts = ['2', '1', '5', '1', '50', '20', '1', '0'];
  categories.forEach((name, index) => expect((estimate(name) as HTMLInputElement).value).toBe(amounts[index]));
  expectMoney('Monthly cost', '$8,000.00');
  expectMoney('Cost per accepted task', '$84.21');
  expectMoney('Manual labor baseline per accepted task', '$400.00');
  openMethodology();
  expect(screen.getByText(/not.*(?:provider|published).*prices/i)).toBeTruthy();
  expect(screen.getAllByText(/not.*(?:ROI|realized cash savings)|operating.cost comparison/i).length).toBeGreaterThan(0);
  enter('Accepted tasks per month (A)', '90');
  expectMoney('Cost per accepted task', '$88.89');
  expect(screen.queryByText(/edited (?:example|estimate)/i)).toBeNull();
  expect(screen.getByRole('button', { name: 'Restore example' })).toBeTruthy();
});

test('clearing a cost leaves a known subtotal, and restoring it restores CVO', () => {
  renderMonthly();
  setEstimate('Human work', '');
  expectIncomplete('$3,000.00');
  setEstimate('Human work', '50');
  expectMoney('Monthly cost', '$8,000.00');
  expectMoney('Cost per accepted task', '$84.21');
});

test('explicit zero costs are complete and can produce a zero CVO', () => {
  renderFresh();
  enterQuickCosts(['0', '0', '0', '0', '0', '0', '0', '0']);
  expectMoney('Monthly cost', '$0.00');
  expectMoney('Cost per accepted task', '$0.00');
});

test.each([
  ['AI model usage', '$27.00', '$3.38'],
  ['Finding information', '$26.00', '$3.25'],
  ['Infrastructure', '$25.00', '$3.13'],
  ['Automated checks', '$24.00', '$3.00'],
  ['Human work', '$23.00', '$2.88'],
  ['Corrections & fallback', '$22.00', '$2.75'],
  ['Downstream consequences', '$21.00', '$2.63'],
] as const)('Doesn\'t apply sets %s to zero and switching back restores its estimate', (name, total, cvo) => {
  renderFresh();
  enterQuickCosts();
  const saved = (estimate(name) as HTMLInputElement).value;
  const toggle = card(name).getByRole('checkbox', { name: /doesn.t apply/i });
  fireEvent.click(toggle);
  expectMoney('Monthly cost', total);
  expectMoney('Cost per accepted task', cvo);
  fireEvent.click(toggle);
  expect((estimate(name) as HTMLInputElement).value).toBe(saved);
  expectMoney('Monthly cost', '$28.00');
  expectMoney('Cost per accepted task', '$3.50');
});

test('Doesn\'t apply resolves an unknown cost and ignores an inactive invalid estimate', () => {
  renderFresh();
  enterQuickCosts();
  setEstimate('AI model usage', '');
  expectIncomplete('$27.00');
  const toggle = card('AI model usage').getByRole('checkbox', { name: /doesn.t apply/i });
  fireEvent.click(toggle);
  expectMoney('Monthly cost', '$27.00');
  fireEvent.click(toggle);
  setEstimate('AI model usage', '-4');
  expectInvalid('$27.00');
  fireEvent.click(toggle);
  expectMoney('Monthly cost', '$27.00');
  expectMoney('Cost per accepted task', '$3.38');
  fireEvent.click(toggle);
  expect((estimate('AI model usage') as HTMLInputElement).value).toBe('-4');
  expectInvalid('$27.00');
});

test('zero accepted tasks keeps all spending and leaves CVO undefined', () => {
  renderMonthly();
  enter('Accepted tasks per month (A)', '0');
  expectMoney('Monthly cost', '$8,000.00');
  expectMoney('Accepted tasks', '0');
  expect(results().getAllByText(/No accepted tasks/)).toHaveLength(1);
  expect(results().queryByText(/unavailable when no tasks are accepted/i)).toBeNull();
  expectNoCvo();

  setEstimate('Human work', '');
  expectIncomplete('$3,000.00');
  expect(results().getAllByText(/No accepted tasks/)).toHaveLength(1);
  setEstimate('Human work', '50');
  enter('Accepted tasks per month (A)', '95');
  expectMoney('Monthly cost', '$8,000.00');
  expectMoney('Cost per accepted task', '$84.21');
});

test('zero tasks and accepted tasks are valid counts without a fabricated CVO', () => {
  renderFresh();
  enterQuickCosts(['0', '0', '0', '0', '0', '0', '0', '0']);
  enter('Accepted tasks per month (A)', '0');
  enter('Tasks per month (N)', '0');
  expect(field('Tasks per month (N)').getAttribute('aria-invalid')).not.toBe('true');
  expect(field('Accepted tasks per month (A)').getAttribute('aria-invalid')).not.toBe('true');
  expectMoney('Monthly cost', '$0.00');
  expectNoCvo();
});

test('a missing monthly task count preserves task-based CVO while leaving monthly spending unresolved', () => {
  renderFresh();
  selectMode('Per task');
  enter('Acceptance (%)', '80');
  enterTaskAmounts();
  selectMode('Monthly');
  expect(results().queryByLabelText('Monthly cost')).toBeNull();
  expectMoney('Cost per accepted task', '$3.50');
});

test('a missing monthly accepted count preserves known monthly spending but withholds CVO', () => {
  const label = 'Accepted tasks per month (A)';
  renderFresh();
  enterQuickCosts();
  enter(label, '');
  expectMoney('Monthly cost', '$28.00');
  expectNoCvo();
  expect(results().getAllByText(/incomplete/i).length).toBeGreaterThan(0);
});

test.each([
  ['Tasks per month (N)', '-1'],
  ['Accepted tasks per month (A)', '-1'],
  ['Tasks per month (N)', '10.5'],
  ['Accepted tasks per month (A)', '1.5'],
  ['Tasks per month (N)', '9007199254740992'],
  ['Accepted tasks per month (A)', '11'],
])('rejects %s=%s and recovers when corrected', (label, value) => {
  renderFresh();
  enterQuickCosts();
  enter(label, value);
  expect(field(label).getAttribute('aria-invalid')).toBe('true');
  expect(screen.getAllByRole('alert').length).toBeGreaterThan(0);
  expectNoCvo();
  if (label === 'Accepted tasks per month (A)') expectMoney('Monthly cost', '$28.00');
  else expect((results().queryByLabelText('Monthly cost')?.textContent ?? '').replace(/\D/g, '')).toBe('');
  enter(label, label === 'Tasks per month (N)' ? '10' : '8');
  expect(field(label).getAttribute('aria-invalid')).not.toBe('true');
  expectMoney('Cost per accepted task', '$3.50');
});

test('safe-integer task counts and accepting every task are supported', () => {
  renderFresh();
  enterQuickCosts(['0', '0', '0', '0', '0', '0', '0', '0']);
  enter('Tasks per month (N)', '9007199254740991');
  enter('Accepted tasks per month (A)', '1');
  expectMoney('Cost per accepted task', '$0.00');
  enter('Tasks per month (N)', '10');
  enter('Accepted tasks per month (A)', '10');
  expectMoney('Cost per accepted task', '$0.00');
});

test('a negative cost is excluded from the known subtotal and can be corrected', () => {
  renderFresh();
  enterQuickCosts();
  setEstimate('AI model usage', '-1');
  expect(estimate('AI model usage').getAttribute('aria-invalid')).toBe('true');
  expect(screen.getAllByRole('alert').length).toBeGreaterThan(0);
  expectInvalid('$27.00');
  setEstimate('AI model usage', '0.1');
  expectMoney('Monthly cost', '$28.00');
  expectMoney('Cost per accepted task', '$3.50');
});

test.each(['1e309', 'Infinity', 'NaN', '12oops'])('unusable cost input %s never becomes zero or a complete CVO', value => {
  renderFresh();
  enterQuickCosts();
  setEstimate('AI model usage', value);
  expectUnresolved('$27.00');
});

test.each([
  ['1e308', '1e308', '0', '0', '0', '0', '0', '0'],
  ['1e308', '1e308', '', '0', '0', '0', '0', '0'],
])('a non-finite aggregate reports a range error without displaying an infinite subtotal, total, or CVO (%j)', (...values) => {
  renderFresh();
  enterMonthlyTotals(values.map(value => value ?? null));
  expect(results().getAllByText(/too large|supported range|finite/i).length).toBeGreaterThan(0);
  const total = results().queryByLabelText('Monthly cost');
  expect(total?.textContent ?? '').not.toMatch(/\d|NaN|Infinity/);
  const subtotal = results().queryByLabelText('Known subtotal');
  expect(subtotal?.textContent ?? '').not.toMatch(/\d|NaN|Infinity/);
  expectNoCvo();
});

test('rounds display after aggregation and division rather than rounding cost inputs first', () => {
  renderFresh();
  enterQuickCosts(['0.002', '0.002', '0', '0', '0', '0', '0', '0']);
  enter('Tasks per month (N)', '2');
  enter('Accepted tasks per month (A)', '2');
  expectMoney('Monthly cost', '$0.01');
  expectMoney('Cost per accepted task', '$0.004');
});

test.each([
  ['EUR', '€8,000.00', '€84.21', '€400.00'],
  ['JPY', '¥8,000', '¥84', '¥400'],
])('changing currency to %s formats amounts without converting or changing the entered values', (currency, total, cvo, baseline) => {
  renderMonthly();
  enter('Currency', currency);
  expectMoney('Monthly cost', total);
  expectMoney('Cost per accepted task', cvo);
  expectMoney('Manual labor baseline per accepted task', baseline);
  expect((estimate('Human work') as HTMLInputElement).value).toBe('50');
});

test('the optional baseline follows hours and the shared labor rate without changing quick costs', () => {
  renderFresh();
  enterQuickCosts();
  expect(results().queryByLabelText('Manual labor baseline per accepted task')?.textContent ?? '').not.toMatch(/\d|NaN|Infinity/);
  enter(/hourly labor cost/i, '50');
  enter(/manual hours per (?:accepted )?task/i, '8');
  expectMoney('Manual labor baseline per accepted task', '$400.00');
  enter(/hourly labor cost/i, '100');
  expectMoney('Manual labor baseline per accepted task', '$800.00');
  expectMoney('Monthly cost', '$28.00');
  expectMoney('Cost per accepted task', '$3.50');
  expect((estimate('Human work') as HTMLInputElement).value).toBe('0.5');
  enter(/manual hours per (?:accepted )?task/i, '');
  expect(results().queryByLabelText('Manual labor baseline per accepted task')?.textContent ?? '').not.toMatch(/\d|NaN|Infinity/);
  expectMoney('Cost per accepted task', '$3.50');
});

test('baseline comparison is absent until usable and associates one field error with its source', () => {
  renderFresh();
  enterQuickCosts();
  const baselineLabel = 'Manual labor baseline per accepted task';
  expect(results().queryByLabelText(baselineLabel)).toBeNull();
  enter(/hourly labor cost/i, '50');
  expect(results().queryByLabelText(baselineLabel)).toBeNull();
  enter(/manual hours per (?:accepted )?task/i, '-1');
  const rate = field(/hourly labor cost/i);
  const hours = field(/manual hours per (?:accepted )?task/i);
  expect(rate.getAttribute('aria-invalid')).not.toBe('true');
  expect(hours.getAttribute('aria-invalid')).toBe('true');
  expect(screen.getAllByRole('alert')).toHaveLength(1);
  const hoursError = screen.getByRole('alert');
  expect(hoursError.id).not.toBe('');
  expect(hours.getAttribute('aria-describedby')?.split(/\s+/)).toContain(hoursError.id);
  expect(rate.getAttribute('aria-describedby')?.split(/\s+/) ?? []).not.toContain(hoursError.id);
  expect(results().queryByLabelText(baselineLabel)).toBeNull();
  enter(/manual hours per (?:accepted )?task/i, '8');
  expectMoney(baselineLabel, '$400.00');
  enter(/hourly labor cost/i, '1e308');
  enter(/manual hours per (?:accepted )?task/i, '1e308');
  expect(rate.getAttribute('aria-invalid')).toBe('true');
  expect(hours.getAttribute('aria-invalid')).toBe('true');
  expect(screen.getAllByRole('alert')).toHaveLength(1);
  const sharedError = screen.getByRole('alert');
  expect(sharedError.id).not.toBe('');
  expect(rate.getAttribute('aria-describedby')?.split(/\s+/)).toContain(sharedError.id);
  expect(hours.getAttribute('aria-describedby')?.split(/\s+/)).toContain(sharedError.id);
  expect(results().queryByLabelText(baselineLabel)).toBeNull();
});

test.each([['0', '50'], ['8', '0']])('zero baseline hours/rate (%s, %s) yields an explicit zero comparison', (hours, rate) => {
  renderFresh();
  enterQuickCosts();
  enter(/hourly labor cost/i, rate);
  enter(/manual hours per (?:accepted )?task/i, hours);
  expectMoney('Manual labor baseline per accepted task', '$0.00');
  expectMoney('Cost per accepted task', '$3.50');
});

test.each([[/hourly labor cost/i, '-1'], [/manual hours per (?:accepted )?task/i, '-1']] as const)('an invalid optional baseline field %s does not invalidate operating CVO', (label, value) => {
  renderFresh();
  enterQuickCosts();
  enter(/hourly labor cost/i, '50');
  enter(/manual hours per (?:accepted )?task/i, '8');
  enter(label, value);
  expect(field(label).getAttribute('aria-invalid')).toBe('true');
  const baseline = results().queryByLabelText('Manual labor baseline per accepted task');
  expect(baseline?.textContent ?? '').not.toMatch(/\d|NaN|Infinity/);
  expectMoney('Cost per accepted task', '$3.50');
});

test('missing or overflowing optional baseline inputs cannot produce a fabricated comparison', () => {
  renderFresh();
  enterQuickCosts();
  enter(/manual hours per (?:accepted )?task/i, '8');
  const baseline = () => results().queryByLabelText('Manual labor baseline per accepted task');
  expect(baseline()?.textContent ?? '').not.toMatch(/\d|NaN|Infinity/);
  enter(/hourly labor cost/i, '1e308');
  enter(/manual hours per (?:accepted )?task/i, '1e308');
  expect(baseline()?.textContent ?? '').not.toMatch(/\d|NaN|Infinity/);
  expect(screen.getAllByText(/too large|supported range|finite/i).length).toBeGreaterThan(0);
  expectMoney('Cost per accepted task', '$3.50');
});
