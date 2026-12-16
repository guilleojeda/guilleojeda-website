// @vitest-environment jsdom
import { createElement } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import App from './App';

afterEach(cleanup);
afterEach(() => vi.unstubAllGlobals());

type Scope = ReturnType<typeof within>;

function category(name: string) {
  return within(screen.getByRole('group', { name }));
}

function numeric(scope: Scope, name: string | RegExp) {
  return scope.getByRole('spinbutton', { name }) as HTMLInputElement;
}

function edit(input: HTMLInputElement, value: string) {
  fireEvent.change(input, { target: { value } });
  fireEvent.blur(input);
}

function describedText(input: HTMLInputElement) {
  return (input.getAttribute('aria-describedby') ?? '')
    .split(/\s+/)
    .map(id => document.getElementById(id)?.textContent?.trim())
    .filter(Boolean)
    .join(' ');
}

function choose(scope: Scope, name: string | RegExp, optionName: string | RegExp) {
  const control = scope.getByRole('combobox', { name }) as HTMLSelectElement;
  const option = within(control).getByRole('option', { name: optionName }) as HTMLOptionElement;
  fireEvent.change(control, { target: { value: option.value } });
}

function selectedOption(scope: Scope, name: string) {
  const control = scope.getByRole('combobox', { name }) as HTMLSelectElement;
  return control.selectedOptions[0]?.textContent?.trim();
}

function monthlyCategory(name: string) {
  render(createElement(App));
  fireEvent.click(screen.getByRole('radio', { name: 'Monthly' }));
  const current = category(name);
  fireEvent.click(current.getByRole('button', { name: 'Show details' }));
  return current;
}

function addAwsService(current: Scope, service: string, ordinal = 1) {
  const disclosure = current.queryByText('Use AWS services', { selector: 'summary' });
  expect(disclosure, 'Monthly details expose the Use AWS services chooser').toBeTruthy();
  if (!disclosure) throw new Error('AWS service chooser disclosure is missing');
  if (!disclosure.closest('details')?.open) fireEvent.click(disclosure);
  choose(current, 'AWS service', service);
  fireEvent.click(current.getByRole('button', { name: 'Add AWS service' }));
  const itemName = ordinal === 1 ? service : `${service} ${ordinal}`;
  return within(current.getByRole('group', { name: itemName }));
}

function categoryMonthlyAmount(current: Scope) {
  return current.getByRole('status', { name: 'Cost per month' }).textContent?.trim();
}

function result(name: 'Cost per accepted task' | 'Monthly cost') {
  return within(screen.getByRole('region', { name: 'Results' })).getByLabelText(name).textContent?.trim();
}

test('Finding information offers Memory and OpenSearch Serverless inside its AWS chooser', () => {
  render(createElement(App));
  expect(screen.queryByRole('combobox', { name: 'AWS service' })).toBeNull();
  fireEvent.click(screen.getByRole('radio', { name: 'Monthly' }));

  const finding = category('Finding information');
  fireEvent.click(finding.getByRole('button', { name: 'Show details' }));
  fireEvent.click(finding.getByText('Use AWS services', { selector: 'summary' }));
  const chooser = finding.getByRole('combobox', { name: 'AWS service' }) as HTMLSelectElement;
  const names = Array.from(chooser.options)
    .filter(option => option.value !== '' && !option.disabled)
    .map(option => option.textContent?.trim())
    .sort();
  expect(names).toEqual([
    'AgentCore Memory',
    'AgentCore Web Answer',
    'AgentCore Web Search',
    'Bedrock Knowledge Base',
    'OpenSearch Serverless',
  ].sort());
  for (const name of ['Infrastructure', 'Automated checks']) {
    const other = category(name);
    fireEvent.click(other.getByRole('button', { name: 'Show details' }));
    fireEvent.click(other.getByText('Use AWS services', { selector: 'summary' }));
    const choices = within(other.getByRole('combobox', { name: 'AWS service' }));
    expect(choices.queryByRole('option', { name: /AgentCore Memory|Bedrock Knowledge Base|OpenSearch Serverless/ })).toBeNull();
  }
});

test('Memory typical events apply the 12–64 KB per-event bounds and preserve usage drafts across bases', () => {
  const finding = monthlyCategory('Finding information');
  const memory = addAwsService(finding, 'AgentCore Memory');

  const shortTerm = memory.getByRole('checkbox', { name: 'Include short-term memory' }) as HTMLInputElement;
  const longTerm = memory.getByRole('checkbox', { name: 'Include long-term memory' }) as HTMLInputElement;
  expect(shortTerm.checked).toBe(true);
  expect(longTerm.checked).toBe(false);
  expect(selectedOption(memory, 'Usage basis')).toBe('Per task');
  expect(selectedOption(memory, 'Short-term usage')).toBe('Typical events');
  fireEvent.click(shortTerm);
  expect(categoryMonthlyAmount(finding)).toBe('—');
  fireEvent.click(shortTerm);

  edit(numeric(memory, 'Events written per task'), '1000');
  edit(numeric(memory, 'Events read per task'), '1000');
  edit(numeric(memory, 'Typical written event size (KB)'), '4');
  edit(numeric(memory, 'Typical read event size (KB)'), '4');
  // 100,000 events × 12 KB: $1.20 writes + $0.24 reads, added to the $100 report.
  expect(categoryMonthlyAmount(finding)).toBe('$101.44');

  edit(numeric(memory, 'Typical written event size (KB)'), '32');
  edit(numeric(memory, 'Typical read event size (KB)'), '32');
  // Interior size: 3.2 GB × $1 + 3.2 GB × $0.20 = $3.84.
  expect(categoryMonthlyAmount(finding)).toBe('$103.84');
  edit(numeric(memory, 'Typical written event size (KB)'), '100');
  edit(numeric(memory, 'Typical read event size (KB)'), '100');
  // Both 100 KB inputs cap at 64 KB/event: $6.40 writes + $1.28 reads.
  expect(categoryMonthlyAmount(finding)).toBe('$107.68');

  choose(memory, 'Usage basis', 'Monthly total');
  expect(numeric(memory, 'Events written per month').value).toBe('100000');
  expect(numeric(memory, 'Events read per month').value).toBe('100000');
  expect(numeric(memory, 'Typical written event size (KB)').value).toBe('100');
  const measuredWrites = numeric(memory, 'Events written per month');
  edit(measuredWrites, '100000.5');
  expect(measuredWrites.getAttribute('aria-invalid')).toBe('true');
  expect(categoryMonthlyAmount(finding)).toBe('—');
  edit(measuredWrites, '100000');
  expect(categoryMonthlyAmount(finding)).toBe('$107.68');
  edit(measuredWrites, '9007199254740992');
  expect(measuredWrites.getAttribute('aria-invalid')).toBe('true');
  expect(categoryMonthlyAmount(finding)).toBe('—');
  edit(measuredWrites, '100000');
  expect(categoryMonthlyAmount(finding)).toBe('$107.68');

  fireEvent.click(shortTerm);
  expect(categoryMonthlyAmount(finding)).toBe('—');
  fireEvent.click(shortTerm);
  expect(numeric(memory, 'Events written per month').value).toBe('100000');
  expect(categoryMonthlyAmount(finding)).toBe('$107.68');

  choose(memory, 'Usage basis', 'Per task');
  edit(numeric(memory, 'Typical written event size (KB)'), '12');
  edit(numeric(memory, 'Typical read event size (KB)'), '12');
  expect(memory.queryByRole('spinbutton', { name: 'Stored short-term data (GB-month)' })).toBeNull();
  fireEvent.click(memory.getByRole('checkbox', { name: 'Include short-term storage' }));
  edit(numeric(memory, 'Stored short-term data (GB-month)'), '10');
  fireEvent.click(memory.getByText('Allocate a shared cost', { selector: 'summary' }));
  edit(numeric(memory, 'Share attributable to this workload (%)'), '50');
  // The edited write total is monthly; read activity remains per task. Apply one share to both and storage.
  expect(categoryMonthlyAmount(finding)).toBe('$101.22');
  edit(numeric(screen, /^Tasks per month$/), '200');
  expect(numeric(memory, 'Events written per task').value).toBe('500');
  expect(numeric(memory, 'Events read per task').value).toBe('1000');
  expect(numeric(memory, 'Stored short-term data (GB-month)').value).toBe('10');
  // Writes stay at 1.2 GB/month; reads scale to 2.4 GB and storage stays at 10 GB-month.
  expect(categoryMonthlyAmount(finding)).toBe('$151.34');
});

test('Memory measured GB is continuous, short-term storage is monthly, and N does not scale measured bills', () => {
  const finding = monthlyCategory('Finding information');
  const memory = addAwsService(finding, 'AgentCore Memory');
  choose(memory, 'Short-term usage', 'Billed GB');
  expect(memory.queryByRole('spinbutton', { name: 'Events written per task' })).toBeNull();
  edit(numeric(memory, 'Billable GB written per task'), '0.00125');
  edit(numeric(memory, 'Billable GB read per task'), '0.0025');
  // Measured GB is not event-size-clipped: 0.125 monthly write GB + 0.25 read GB costs $0.175.
  expect(categoryMonthlyAmount(finding)).toBe('$100.18');

  choose(memory, 'Usage basis', 'Monthly total');
  const monthlyWritten = numeric(memory, 'Billable GB written per month');
  const monthlyRead = numeric(memory, 'Billable GB read per month');
  expect(monthlyWritten.value).toBe('0.125');
  expect(describedText(monthlyWritten)).toMatch(/calculated from per-task usage/i);
  expect(describedText(monthlyWritten)).not.toMatch(/count|fractional/i);
  expect(monthlyRead.value).toBe('0.25');
  edit(numeric(memory, 'Billable GB written per month'), '0.13');
  edit(numeric(memory, 'Billable GB read per month'), '0.26');

  choose(memory, 'Usage basis', 'Per task');
  const perTaskWritten = numeric(memory, 'Billable GB written per task');
  expect(perTaskWritten.value).toBe('0.0013');
  expect(describedText(perTaskWritten)).toMatch(/calculated from the monthly total/i);
  choose(memory, 'Usage basis', 'Monthly total');

  fireEvent.click(memory.getByRole('checkbox', { name: 'Include short-term storage' }));
  edit(numeric(memory, 'Stored short-term data (GB-month)'), '12.5');
  expect(categoryMonthlyAmount(finding)).toBe('$101.43');
  edit(numeric(screen, /^Tasks per month$/), '200');
  expect(numeric(memory, 'Billable GB written per month').value).toBe('0.13');
  expect(numeric(memory, 'Billable GB read per month').value).toBe('0.26');
  expect(numeric(memory, 'Stored short-term data (GB-month)').value).toBe('12.5');
  // Only the example's $0.50/task component changes; the Memory monthly measurements remain $1.432.
  expect(categoryMonthlyAmount(finding)).toBe('$151.43');

  fireEvent.click(memory.getByRole('checkbox', { name: 'Include long-term memory' }));
  edit(numeric(memory, 'Stored long-term records (record-months)'), '1000');
  edit(numeric(memory, 'Long-term retrieval requests per month'), '1000');
  expect(categoryMonthlyAmount(finding)).toBe('$152.68');

  const shortTerm = memory.getByRole('checkbox', { name: 'Include short-term memory' });
  fireEvent.click(shortTerm);
  expect(categoryMonthlyAmount(finding)).toBe('$151.25');
  fireEvent.click(shortTerm);
  expect(categoryMonthlyAmount(finding)).toBe('$152.68');
});

test('Memory long-term strategy prices records and retrieval separately; extraction usage is an ordinary blank AI entry', () => {
  const finding = monthlyCategory('Finding information');
  const memory = addAwsService(finding, 'AgentCore Memory');
  fireEvent.click(memory.getByRole('checkbox', { name: 'Include short-term memory' }));
  fireEvent.click(memory.getByRole('checkbox', { name: 'Include long-term memory' }));
  expect(selectedOption(memory, 'Storage strategy')).toBe('Built-in');
  edit(numeric(memory, 'Stored long-term records (record-months)'), '2000');
  edit(numeric(memory, 'Long-term retrieval requests per task'), '10');
  // 2,000 built-in records-months cost $1.50; 1,000 requests cost $0.50.
  expect(categoryMonthlyAmount(finding)).toBe('$102.00');

  choose(memory, 'Usage basis', 'Monthly total');
  expect(numeric(memory, 'Long-term retrieval requests per month').value).toBe('1000');
  expect(numeric(memory, 'Stored long-term records (record-months)').value).toBe('2000');
  edit(numeric(memory, 'Long-term retrieval requests per month'), '4000');
  expect(categoryMonthlyAmount(finding)).toBe('$103.50');

  choose(memory, 'Storage strategy', 'Override or self-managed');
  expect(categoryMonthlyAmount(finding)).toBe('$102.50');
  const separateCharges = memory.getByText('Separate charges', { selector: 'summary' });
  fireEvent.click(separateCharges);
  expect(memory.getByRole('button', { name: 'Add extraction model usage' })).toBeTruthy();

  const ai = category('AI model usage');
  expect(categoryMonthlyAmount(ai)).toBe('$200.00');
  fireEvent.click(memory.getByRole('button', { name: 'Add extraction model usage' }));
  const usages = ai.getAllByRole('group', { name: /^Usage(?: entry)? \d+$/ });
  expect(usages).toHaveLength(2);
  const addedUsage = within(usages.at(-1)!);
  expect(numeric(addedUsage, 'Calls per task').value).toBe('');
  expect(categoryMonthlyAmount(ai)).toBe('—');
  expect(categoryMonthlyAmount(finding)).toBe('$102.50');

  edit(numeric(addedUsage, 'Calls per task'), '1');
  edit(numeric(addedUsage, 'Uncached input tokens per call'), '1000');
  edit(numeric(addedUsage, 'Uncached input price'), '1');
  edit(numeric(addedUsage, 'Output tokens per call'), '1000');
  edit(numeric(addedUsage, 'Output price'), '1');
  expect(categoryMonthlyAmount(ai)).toBe('$200.20');

  fireEvent.click(memory.getByRole('button', { name: 'Remove item' }));
  expect(ai.getAllByRole('group', { name: /^Usage(?: entry)? \d+$/ })).toHaveLength(2);
  expect(categoryMonthlyAmount(ai)).toBe('$200.20');
  expect(categoryMonthlyAmount(finding)).toBe('$100.00');
});

test('Memory allocation applies once, task-only estimates survive missing volume, and zero-N bills stay monthly', () => {
  render(createElement(App));
  fireEvent.click(screen.getByRole('button', { name: 'Start blank' }));
  for (const name of [
    'AI model usage', 'Finding information', 'Infrastructure', 'Automated checks',
    'Human work', 'Corrections & fallback', 'Downstream consequences', 'Additional costs',
  ]) {
    edit(numeric(category(name), /^(?:Cost per task|Amount|Quick estimate)$/i), '0');
  }
  edit(numeric(screen, /^Acceptance \(%\)$/i), '80');
  fireEvent.click(screen.getByRole('radio', { name: 'Monthly' }));
  const finding = category('Finding information');
  const memory = addAwsService(finding, 'AgentCore Memory');
  edit(numeric(memory, 'Events written per task'), '100000');
  edit(numeric(memory, 'Events read per task'), '0');
  edit(numeric(memory, 'Typical written event size (KB)'), '12');
  edit(numeric(memory, 'Typical read event size (KB)'), '12');
  expect(result('Cost per accepted task')).toBe('$1.50');

  fireEvent.click(memory.getByRole('checkbox', { name: 'Include short-term storage' }));
  edit(numeric(memory, 'Stored short-term data (GB-month)'), '0');
  expect(result('Cost per accepted task')).toBe('$1.50');
  edit(numeric(memory, 'Stored short-term data (GB-month)'), '1');
  expect(result('Cost per accepted task')).toBe('—');
  edit(numeric(memory, 'Stored short-term data (GB-month)'), '0');
  expect(result('Cost per accepted task')).toBe('$1.50');
  edit(numeric(screen, /^Tasks per month$/), '0');
  expect(result('Cost per accepted task')).toBe('$1.50');

  // A measured monthly bill keeps its spend even when N=0 makes task allocation unresolved.
  choose(memory, 'Usage basis', 'Monthly total');
  choose(memory, 'Short-term usage', 'Billed GB');
  edit(numeric(memory, 'Billable GB written per month'), '10');
  edit(numeric(memory, 'Billable GB read per month'), '0');
  fireEvent.click(memory.getByText('Allocate a shared cost', { selector: 'summary' }));
  edit(numeric(memory, 'Share attributable to this workload (%)'), '50');
  expect(categoryMonthlyAmount(finding)).toBe('$5.00');
  expect(result('Monthly cost')).toBe('$5.00');
  expect(result('Cost per accepted task')).toBe('—');
});

test('OpenSearch Serverless uses measured meters, keeps Classic and NextGen drafts, and limits warm storage to NextGen', async () => {
  const finding = monthlyCategory('Finding information');
  const search = addAwsService(finding, 'OpenSearch Serverless');
  expect(selectedOption(search, 'OpenSearch pricing')).toBe('Classic');
  edit(numeric(search, 'Indexing OCU-hours per month'), '2.5');
  edit(numeric(search, 'Search OCU-hours per month'), '4.25');
  edit(numeric(search, 'Managed storage (GB-month)'), '0.75');
  // 2.5 × $0.24 + 4.25 × $0.24 + 0.75 × $0.024 = $1.638.
  expect(categoryMonthlyAmount(finding)).toBe('$101.64');

  edit(numeric(screen, /^Tasks per month$/), '200');
  expect(categoryMonthlyAmount(finding)).toBe('$151.64');
  choose(search, 'OpenSearch pricing', 'NextGen');
  expect(numeric(search, 'Indexing OCU-hours per month').value).toBe('2.5');
  expect(numeric(search, 'Search OCU-hours per month').value).toBe('4.25');
  expect(search.queryByRole('spinbutton', { name: 'Managed storage (GB-month)' })).toBeNull();
  expect(search.queryByRole('spinbutton', { name: 'Warm storage (GB-month)' })).toBeNull();
  edit(numeric(search, 'Hot storage (GB-month)'), '1.6');
  fireEvent.click(search.getByRole('checkbox', { name: 'Include time series warm storage' }));
  edit(numeric(search, 'Warm storage (GB-month)'), '100');
  // 6.75 OCU-hours × $0.24 + 1.6 hot GB-month × $0.30 + 100 warm × $0.024 = $4.50.
  expect(categoryMonthlyAmount(finding)).toBe('$154.50');

  const write = vi.fn<(text: string) => Promise<void>>().mockResolvedValue();
  vi.stubGlobal('navigator', Object.assign(Object.create(navigator) as Navigator, { clipboard: { writeText: write } }));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Copy estimate' })); });
  const exported = write.mock.calls.at(-1)?.[0] ?? '';
  expect(exported).toContain('OpenSearch Serverless');
  expect(exported).toContain('NextGen');
  expect(exported).toContain('Warm storage');

  choose(search, 'OpenSearch pricing', 'Classic');
  expect(numeric(search, 'Indexing OCU-hours per month').value).toBe('2.5');
  expect(numeric(search, 'Search OCU-hours per month').value).toBe('4.25');
  expect(numeric(search, 'Managed storage (GB-month)').value).toBe('0.75');
  expect(search.queryByRole('checkbox', { name: 'Include time series warm storage' })).toBeNull();
  expect(categoryMonthlyAmount(finding)).toBe('$151.64');
  choose(search, 'OpenSearch pricing', 'NextGen');
  expect(numeric(search, 'Warm storage (GB-month)').value).toBe('100');
  fireEvent.click(search.getByRole('checkbox', { name: 'Include time series warm storage' }));

  fireEvent.click(finding.getByRole('button', { name: 'Add known cost' }));
  const sibling = within(finding.getAllByRole('group', { name: /^Known cost \d+$/ })
    .find(item => (within(item).getByRole('spinbutton', { name: 'Cost per month' }) as HTMLInputElement).value === '')!);
  edit(numeric(sibling, 'Cost per month'), '20');
  const osShare = search.getByText('Allocate a shared cost', { selector: 'summary' });
  fireEvent.click(osShare);
  edit(numeric(search, 'Share attributable to this workload (%)'), '50');
  expect(categoryMonthlyAmount(finding)).toBe('$171.05');

  const currency = screen.getByRole('combobox', { name: 'Currency' });
  fireEvent.change(currency, { target: { value: 'EUR' } });
  expect(search.getByRole('alert').textContent).toMatch(/AWS rates are in USD/i);
  expect(numeric(sibling, 'Cost per month').value).toBe('20');
  expect(categoryMonthlyAmount(finding)).toBe('—');
  expect(result('Cost per accepted task')).toBe('—');
  fireEvent.change(currency, { target: { value: 'USD' } });
  expect(numeric(search, 'Indexing OCU-hours per month').value).toBe('2.5');
  expect(numeric(search, 'Search OCU-hours per month').value).toBe('4.25');
  expect(categoryMonthlyAmount(finding)).toBe('$171.05');

  fireEvent.change(currency, { target: { value: 'EUR' } });
  fireEvent.click(search.getByRole('button', { name: 'Use a known cost' }));
  expect(finding.queryByRole('group', { name: /^OpenSearch Serverless$/ })).toBeNull();
  const replacementElement = finding.getAllByRole('group', { name: /^Known cost \d+$/ })
    .find(item => (within(item).getByRole('spinbutton', { name: 'Cost per month' }) as HTMLInputElement).value === '');
  expect(replacementElement).toBeTruthy();
  if (!replacementElement) throw new Error('OpenSearch replacement cost is missing');
  const replacement = within(replacementElement);
  const replacementShare = replacement.getByText('Allocate a shared cost', { selector: 'summary' });
  fireEvent.click(replacementShare);
  expect(numeric(replacement, 'Share attributable to this workload (%)').value).toBe('50');
  edit(numeric(replacement, 'Cost per month'), '40');
  expect(numeric(sibling, 'Cost per month').value).toBe('20');
  expect(categoryMonthlyAmount(finding)).toBe('€190.00');

  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Copy estimate' })); });
  const replacedExport = write.mock.calls.at(-1)?.[0] ?? '';
  expect(replacedExport).toContain('€190.00');
  expect(replacedExport).not.toContain('OpenSearch Serverless');
  expect(replacedExport).not.toContain('NextGen');
});

test('known Finding information costs can be classified and exported as Specialized retrieval without a named tariff', async () => {
  const finding = monthlyCategory('Finding information');
  fireEvent.click(finding.getByRole('button', { name: 'Add known cost' }));
  const knownElement = finding.getAllByRole('group', { name: /^Known cost \d+$/ })
    .find(item => (within(item).getByRole('spinbutton', { name: 'Cost per month' }) as HTMLInputElement).value === '');
  expect(knownElement).toBeTruthy();
  if (!knownElement) throw new Error('Specialized retrieval known cost is missing');
  const known = within(knownElement);
  const selector = known.getByRole('combobox', { name: 'Retrieval category' }) as HTMLSelectElement;
  expect(selectedOption(known, 'Retrieval category')).toBe('Other');
  expect(Array.from(selector.options, option => option.textContent?.trim()).sort())
    .toEqual(['Other', 'Specialized retrieval'].sort());

  edit(numeric(known, 'Cost per month'), '24');
  choose(known, 'Retrieval category', 'Specialized retrieval');
  expect(known.getByText(/Neptune/i)).toBeTruthy();
  expect(known.getByText(/Kendra/i)).toBeTruthy();
  expect(known.queryByRole('combobox', { name: /Neptune|Kendra/i })).toBeNull();
  expect(categoryMonthlyAmount(finding)).toBe('$124.00');

  const write = vi.fn<(text: string) => Promise<void>>().mockResolvedValue();
  vi.stubGlobal('navigator', Object.assign(Object.create(navigator) as Navigator, { clipboard: { writeText: write } }));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Copy estimate' })); });
  const exported = write.mock.calls.at(-1)?.[0] ?? '';
  expect(exported).toContain('Finding information');
  expect(exported).toMatch(/Specialized retrieval[^\n]*known cost per month/i);
});
