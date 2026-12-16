// @vitest-environment jsdom
import { createElement } from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import App from './App';

afterEach(cleanup);

function category(name: string) {
  return within(screen.getByRole('group', { name }));
}

function item(name: string) {
  return within(screen.getByRole('group', { name }));
}

function numeric(scope: ReturnType<typeof within>, name: string | RegExp) {
  return scope.getByRole('spinbutton', { name }) as HTMLInputElement;
}

function edit(input: HTMLInputElement, value: string) {
  fireEvent.change(input, { target: { value } });
  fireEvent.blur(input);
}

function choose(scope: ReturnType<typeof within>, name: string, optionName: string) {
  const control = scope.getByRole('combobox', { name }) as HTMLSelectElement;
  const option = Array.from(control.options).find(candidate => candidate.textContent?.trim() === optionName);
  expect(option, `${name} offers ${optionName}`).toBeDefined();
  if (option) fireEvent.change(control, { target: { value: option.value } });
}

function monthlyCategory(name: string) {
  render(createElement(App));
  fireEvent.click(screen.getByRole('radio', { name: 'Monthly' }));
  const current = category(name);
  fireEvent.click(current.getByRole('button', { name: 'Show details' }));
  return current;
}

function openDetails(current: ReturnType<typeof within>, summary: string) {
  const disclosure = current.getByText(summary, { selector: 'summary' });
  if (!disclosure.closest('details')?.open) fireEvent.click(disclosure);
}

function addAwsService(current: ReturnType<typeof within>, service: string) {
  openDetails(current, 'Use AWS services');
  choose(current, 'AWS service', service);
  fireEvent.click(current.getByRole('button', { name: 'Add AWS service' }));
  return item(service);
}

function addKnowledgeBase() {
  const finding = monthlyCategory('Finding information');
  return { finding, knowledgeBase: addAwsService(finding, 'Bedrock Knowledge Base') };
}

function categoryMonthlyAmount(current: ReturnType<typeof within>) {
  return current.getByRole('status', { name: 'Cost per month' }).textContent?.trim();
}

function addRelatedEntry(source: ReturnType<typeof within>, label: string) {
  fireEvent.click(source.getByRole('button', { name: label }));
}

function managedType(scope: ReturnType<typeof within>, name: 'Managed' | 'Customer-managed') {
  choose(scope, 'Knowledge base type', name);
}

test('the chooser adds managed Knowledge Bases with distinct standard retrieval and indexed-data meters', () => {
  const { finding, knowledgeBase } = addKnowledgeBase();
  const type = knowledgeBase.getByRole('combobox', { name: 'Knowledge base type' }) as HTMLSelectElement;
  expect(Array.from(type.options).map(option => option.textContent?.trim())).toEqual(['Managed', 'Customer-managed']);
  expect(type.selectedOptions[0]?.textContent?.trim()).toBe('Managed');

  const retrieval = knowledgeBase.getByRole('combobox', { name: 'Retrieval option' }) as HTMLSelectElement;
  expect(Array.from(retrieval.options).map(option => option.textContent?.trim())).toEqual([
    'Standard retrieval', 'Managed agentic retrieval', 'Custom agentic retrieval',
  ]);
  expect(retrieval.selectedOptions[0]?.textContent?.trim()).toBe('Standard retrieval');

  edit(numeric(knowledgeBase, 'Raw indexed data (GB-month)'), '10');
  edit(numeric(knowledgeBase, /^Retrieve calls per task$/i), '20');
  // 10 GB-month × $5 + 2,000 standard Retrieve calls × $1/1,000 = $52,
  // added to the report's $100 Finding information subtotal.
  expect(categoryMonthlyAmount(finding)).toBe('$152.00');
  expect(categoryMonthlyAmount(category('AI model usage'))).toBe('$200.00');

  const separate = knowledgeBase.getByText('Separate charges', { selector: 'summary' });
  const disclosure = separate.closest('details');
  expect(disclosure?.open).toBe(false);
  // Chromium verifies visibility; jsdom exposes roles inside closed native details.
  expect(knowledgeBase.getByRole('button', { name: 'Add embedding usage' }).closest('details')).toBe(disclosure);
  openDetails(knowledgeBase, 'Separate charges');
  expect(knowledgeBase.getByRole('button', { name: 'Add embedding usage' })).toBeTruthy();
  expect(knowledgeBase.getByRole('button', { name: 'Add reranking usage' })).toBeTruthy();
  expect(knowledgeBase.queryByRole('button', { name: 'Add custom agentic model usage' })).toBeNull();
  const ai = category('AI model usage');
  expect(ai.queryByRole('group', { name: 'Usage 2' })).toBeNull();

  addRelatedEntry(knowledgeBase, 'Add embedding usage');
  const embedding = item('Usage 2');
  expect(document.activeElement).toBe(embedding.getByRole('combobox', { name: 'Model' }));
  choose(embedding, 'Model', 'Titan Text Embeddings V2');
  edit(numeric(embedding, 'Calls per task'), '1');
  edit(numeric(embedding, 'Input tokens per call'), '1000000');

  addRelatedEntry(knowledgeBase, 'Add reranking usage');
  const reranking = item('Usage 3');
  choose(reranking, 'Model', 'Cohere Rerank 3.5');
  edit(numeric(reranking, 'Search units per task'), '10');
  // The two explicitly selected custom components add $2 each to AI usage;
  // the managed Knowledge Base's default components were not duplicated.
  expect(categoryMonthlyAmount(ai)).toBe('$204.00');
  expect(categoryMonthlyAmount(finding)).toBe('$152.00');
});

test('managed agentic retrieval bills its two meters, keeps standard calls separate, and does not multiply inventory', () => {
  const { finding, knowledgeBase } = addKnowledgeBase();
  edit(numeric(knowledgeBase, 'Raw indexed data (GB-month)'), '10');
  edit(numeric(knowledgeBase, /^Retrieve calls per task$/i), '20');
  choose(knowledgeBase, 'Retrieval option', 'Managed agentic retrieval');

  const underlying = numeric(knowledgeBase, /^Underlying Retrieve calls per task$/i);
  const agentic = numeric(knowledgeBase, /^Agentic retrieval calls per task$/i);
  edit(underlying, '30');
  edit(agentic, '10');
  // $50 indexed data + $3 underlying Retrieve + $4 managed agentic calls,
  // added to the report's $100. The standard $2 draft is inactive here.
  expect(categoryMonthlyAmount(finding)).toBe('$157.00');
  expect(agentic.value).toBe('10');

  choose(knowledgeBase, 'Usage basis', 'Monthly total');
  expect(numeric(knowledgeBase, 'Raw indexed data (GB-month)').value).toBe('10');
  expect(numeric(knowledgeBase, /^Underlying Retrieve calls per month$/i).value).toBe('3000');
  expect(numeric(knowledgeBase, /^Agentic retrieval calls per month$/i).value).toBe('1000');
  expect(categoryMonthlyAmount(finding)).toBe('$157.00');

  edit(numeric(screen, /^Tasks per month$/), '200');
  expect(numeric(knowledgeBase, 'Raw indexed data (GB-month)').value).toBe('10');
  expect(numeric(knowledgeBase, /^Underlying Retrieve calls per month$/i).value).toBe('6000');
  expect(numeric(knowledgeBase, /^Agentic retrieval calls per month$/i).value).toBe('2000');
  // The report's task-based source grows, but the 10 GB-month inventory stays fixed.
  expect(categoryMonthlyAmount(finding)).toBe('$214.00');
  edit(numeric(screen, /^Tasks per month$/), '100');
  expect(categoryMonthlyAmount(finding)).toBe('$157.00');

  choose(knowledgeBase, 'Usage basis', 'Per task');
  choose(knowledgeBase, 'Retrieval option', 'Standard retrieval');
  expect(numeric(knowledgeBase, /^Retrieve calls per task$/i).value).toBe('20');
  expect(categoryMonthlyAmount(finding)).toBe('$152.00');
  choose(knowledgeBase, 'Retrieval option', 'Managed agentic retrieval');
  expect(numeric(knowledgeBase, /^Underlying Retrieve calls per task$/i).value).toBe('30');
  expect(numeric(knowledgeBase, /^Agentic retrieval calls per task$/i).value).toBe('10');
  expect(categoryMonthlyAmount(finding)).toBe('$157.00');

  managedType(knowledgeBase, 'Customer-managed');
  expect(categoryMonthlyAmount(finding)).toBe('$100.00');
  managedType(knowledgeBase, 'Managed');
  expect((knowledgeBase.getByRole('combobox', { name: 'Retrieval option' }) as HTMLSelectElement)
    .selectedOptions[0]?.textContent?.trim()).toBe('Managed agentic retrieval');
  expect(numeric(knowledgeBase, 'Raw indexed data (GB-month)').value).toBe('10');
  expect(numeric(knowledgeBase, /^Underlying Retrieve calls per task$/i).value).toBe('30');
  expect(numeric(knowledgeBase, /^Agentic retrieval calls per task$/i).value).toBe('10');
  expect(categoryMonthlyAmount(finding)).toBe('$157.00');
  choose(knowledgeBase, 'Retrieval option', 'Standard retrieval');
  expect(numeric(knowledgeBase, /^Retrieve calls per task$/i).value).toBe('20');
  expect(categoryMonthlyAmount(finding)).toBe('$152.00');
  choose(knowledgeBase, 'Retrieval option', 'Managed agentic retrieval');
  expect(categoryMonthlyAmount(finding)).toBe('$157.00');
  expect(categoryMonthlyAmount(category('AI model usage'))).toBe('$200.00');
});

test('customer-managed retrieval has no managed meters or fee and related model actions append ordinary usage', () => {
  const { finding, knowledgeBase } = addKnowledgeBase();
  managedType(knowledgeBase, 'Customer-managed');
  expect(knowledgeBase.queryByRole('spinbutton', { name: 'Raw indexed data (GB-month)' })).toBeNull();
  expect(knowledgeBase.queryByRole('spinbutton', { name: /^Underlying Retrieve calls per (task|month)$/i })).toBeNull();
  expect(knowledgeBase.queryByRole('spinbutton', { name: /^Agentic retrieval calls per (task|month)$/i })).toBeNull();

  const ai = category('AI model usage');
  fireEvent.click(ai.getByRole('button', { name: 'Show details' }));
  const existingUsage = item('Usage 1');
  const existingInput = numeric(existingUsage, 'Uncached input tokens per call');
  edit(existingInput, '12000');

  openDetails(knowledgeBase, 'Separate charges');
  for (const action of [
    'Add embedding usage', 'Add reranking usage', 'Add model parsing usage', 'Add answer model usage',
    'Add BDA parsing', 'Add OpenSearch Serverless', 'Add known store cost',
  ]) {
    expect(knowledgeBase.getByRole('button', { name: action })).toBeTruthy();
  }
  expect(knowledgeBase.queryByRole('button', { name: 'Add custom agentic model usage' })).toBeNull();

  addRelatedEntry(knowledgeBase, 'Add embedding usage');
  const embedding = item('Usage 2');
  expect(document.activeElement).toBe(embedding.getByRole('combobox', { name: 'Model' }));
  expect((embedding.getByRole('combobox', { name: 'Model' }) as HTMLSelectElement).value).toBe('other');
  expect(embedding.getByRole('spinbutton', { name: 'Input tokens per call' })).toBeTruthy();
  expect(embedding.queryByRole('spinbutton', { name: 'Output tokens per call' })).toBeNull();
  choose(embedding, 'Model', 'Titan Text Embeddings V2');
  edit(numeric(embedding, 'Calls per task'), '1');
  edit(numeric(embedding, 'Input tokens per call'), '1000000');

  addRelatedEntry(knowledgeBase, 'Add reranking usage');
  const reranking = item('Usage 3');
  expect(document.activeElement).toBe(reranking.getByRole('combobox', { name: 'Model' }));
  expect((reranking.getByRole('combobox', { name: 'Model' }) as HTMLSelectElement).value).toBe('other');
  expect(reranking.getByRole('spinbutton', { name: 'Search units per task' })).toBeTruthy();
  expect(reranking.queryByRole('spinbutton', { name: /input tokens per call/i })).toBeNull();
  choose(reranking, 'Model', 'Cohere Rerank 3.5');
  edit(numeric(reranking, 'Search units per task'), '10');

  for (const [action, usageName] of [
    ['Add model parsing usage', 'Usage 4'],
    ['Add answer model usage', 'Usage 5'],
  ] as const) {
    addRelatedEntry(knowledgeBase, action);
    const generation = item(usageName);
    expect(document.activeElement).toBe(generation.getByRole('combobox', { name: 'Model' }));
    expect((generation.getByRole('combobox', { name: 'Model' }) as HTMLSelectElement).value).toBe('other');
    expect(generation.getByRole('spinbutton', { name: 'Uncached input tokens per call' })).toBeTruthy();
    expect(generation.getByRole('spinbutton', { name: 'Output tokens per call' })).toBeTruthy();
    choose(generation, 'Model', 'Claude Haiku 5.5');
    edit(numeric(generation, 'Calls per task'), '20');
    edit(numeric(generation, 'Uncached input tokens per call'), '50000');
    edit(numeric(generation, 'Output tokens per call'), '50000');
  }

  // The edited Usage 1 is $160/month. Embeddings and reranking add $2 each;
  // each Haiku entry adds $66. The original usage draft remains intact.
  expect(existingInput.value).toBe('12000');
  expect(categoryMonthlyAmount(ai)).toBe('$296.00');
  expect(categoryMonthlyAmount(finding)).toBe('$100.00');

  fireEvent.click(knowledgeBase.getByRole('button', { name: 'Remove item' }));
  expect(ai.getByRole('group', { name: 'Usage 2' })).toBeTruthy();
  expect(ai.getByRole('group', { name: 'Usage 3' })).toBeTruthy();
  expect(numeric(item('Usage 2'), 'Input tokens per call').value).toBe('1000000');
  expect(ai.getByRole('group', { name: 'Usage 4' })).toBeTruthy();
  expect(ai.getByRole('group', { name: 'Usage 5' })).toBeTruthy();
  expect(categoryMonthlyAmount(ai)).toBe('$296.00');
  expect(categoryMonthlyAmount(finding)).toBe('$100.00');
});

test('custom agentic retrieval hands generation to an ordinary model entry without the managed planning fee', () => {
  const { finding, knowledgeBase } = addKnowledgeBase();
  edit(numeric(knowledgeBase, 'Raw indexed data (GB-month)'), '10');
  choose(knowledgeBase, 'Retrieval option', 'Custom agentic retrieval');
  edit(numeric(knowledgeBase, /^Underlying Retrieve calls per task$/i), '10');
  expect(knowledgeBase.queryByRole('spinbutton', { name: /^Agentic retrieval calls per (task|month)$/i })).toBeNull();
  openDetails(knowledgeBase, 'Separate charges');
  expect(knowledgeBase.getByRole('button', { name: 'Add custom agentic model usage' })).toBeTruthy();
  addRelatedEntry(knowledgeBase, 'Add custom agentic model usage');

  const customModel = item('Usage 2');
  expect((customModel.getByRole('combobox', { name: 'Model' }) as HTMLSelectElement).value).toBe('other');
  expect(customModel.getByRole('spinbutton', { name: 'Output tokens per call' })).toBeTruthy();
  choose(customModel, 'Model', 'Claude Haiku 5.5');
  edit(numeric(customModel, 'Calls per task'), '20');
  edit(numeric(customModel, 'Uncached input tokens per call'), '50000');
  edit(numeric(customModel, 'Output tokens per call'), '50000');

  // 1,000 underlying retrieves × $1/1,000 = $1. Indexed data adds $50.
  // The custom Haiku path adds $66 to AI; no $4/1,000 managed call is added.
  expect(categoryMonthlyAmount(finding)).toBe('$151.00');
  expect(categoryMonthlyAmount(category('AI model usage'))).toBe('$266.00');

  choose(knowledgeBase, 'Retrieval option', 'Managed agentic retrieval');
  expect(knowledgeBase.queryByRole('button', { name: 'Add custom agentic model usage' })).toBeNull();
  edit(numeric(knowledgeBase, /^Agentic retrieval calls per task$/i), '10');
  expect(categoryMonthlyAmount(finding)).toBe('$155.00');
  expect(categoryMonthlyAmount(category('AI model usage'))).toBe('$266.00');

  choose(knowledgeBase, 'Retrieval option', 'Custom agentic retrieval');
  const retainedCustomModel = item('Usage 2');
  expect(numeric(retainedCustomModel, 'Uncached input tokens per call').value).toBe('50000');
  expect(numeric(retainedCustomModel, 'Output tokens per call').value).toBe('50000');
  expect(categoryMonthlyAmount(finding)).toBe('$151.00');
  expect(categoryMonthlyAmount(category('AI model usage'))).toBe('$266.00');
});

test('BDA parsing and known store charges are explicit ordinary entries that survive Knowledge Base removal', () => {
  const { finding, knowledgeBase } = addKnowledgeBase();
  managedType(knowledgeBase, 'Customer-managed');
  openDetails(knowledgeBase, 'Separate charges');

  expect(screen.queryByRole('group', { name: /^Bedrock Data Automation parser/ })).toBeNull();
  addRelatedEntry(knowledgeBase, 'Add BDA parsing');
  const parser = item('Bedrock Data Automation parser');
  expect(document.activeElement).toBe(numeric(parser, 'Parsed pages per task'));
  choose(parser, 'Usage basis', 'Per task');
  edit(numeric(parser, 'Parsed pages per task'), '10');
  expect(categoryMonthlyAmount(category('AI model usage'))).toBe('$210.00');
  expect(categoryMonthlyAmount(finding)).toBe('$100.00');

  choose(parser, 'Usage basis', 'Monthly total');
  expect(numeric(parser, 'Parsed pages per month').value).toBe('1000');
  edit(numeric(parser, 'Parsed pages per month'), '2000');
  expect(categoryMonthlyAmount(category('AI model usage'))).toBe('$220.00');
  edit(numeric(screen, /^Tasks per month$/), '200');
  expect(numeric(parser, 'Parsed pages per month').value).toBe('2000');
  expect(categoryMonthlyAmount(category('AI model usage'))).toBe('$420.00');
  expect(categoryMonthlyAmount(finding)).toBe('$150.00');
  edit(numeric(screen, /^Tasks per month$/), '100');
  expect(numeric(parser, 'Parsed pages per month').value).toBe('2000');
  expect(categoryMonthlyAmount(category('AI model usage'))).toBe('$220.00');
  expect(categoryMonthlyAmount(finding)).toBe('$100.00');

  const beforeStore = finding.getAllByRole('group', { name: /^Known cost \d+$/ }).length;
  addRelatedEntry(knowledgeBase, 'Add known store cost');
  const storeCosts = finding.getAllByRole('group', { name: /^Known cost \d+$/ });
  expect(storeCosts).toHaveLength(beforeStore + 1);
  const store = within(storeCosts.at(-1)!);
  const storeBill = numeric(store, 'Cost per month');
  expect(document.activeElement).toBe(storeBill);
  expect(storeBill.value).toBe('');
  edit(storeBill, '25');
  expect(categoryMonthlyAmount(finding)).toBe('$125.00');
  expect(finding.getAllByRole('group', { name: /^Known cost \d+$/ })).toHaveLength(beforeStore + 1);

  addRelatedEntry(knowledgeBase, 'Add OpenSearch Serverless');
  const openSearch = item('OpenSearch Serverless');
  expect(openSearch.getByRole('button', { name: 'Remove item' })).toBeTruthy();
  edit(numeric(openSearch, 'Indexing OCU-hours per month'), '10');
  edit(numeric(openSearch, 'Search OCU-hours per month'), '0');
  edit(numeric(openSearch, 'Managed storage (GB-month)'), '0');
  // 10 indexing OCU-hours × $0.24, plus the $25 known store bill and $100 report.
  expect(categoryMonthlyAmount(finding)).toBe('$127.40');

  fireEvent.click(knowledgeBase.getByRole('button', { name: 'Remove item' }));
  const liveParser = item('Bedrock Data Automation parser');
  const liveOpenSearch = item('OpenSearch Serverless');
  const liveStoreElement = finding.getAllByRole('group', { name: /^Known cost \d+$/ })
    .find(candidate => numeric(within(candidate), 'Cost per month').value === '25');
  expect(liveStoreElement).toBeTruthy();
  if (!liveStoreElement) throw new Error('The independent known store bill was removed with its Knowledge Base');
  expect(numeric(within(liveStoreElement), 'Cost per month').value).toBe('25');
  expect(finding.getAllByRole('group', { name: /^Known cost \d+$/ })).toHaveLength(beforeStore + 1);
  expect(numeric(liveOpenSearch, 'Indexing OCU-hours per month').value).toBe('10');
  expect(numeric(liveOpenSearch, 'Search OCU-hours per month').value).toBe('0');
  expect(numeric(liveOpenSearch, 'Managed storage (GB-month)').value).toBe('0');
  expect(categoryMonthlyAmount(finding)).toBe('$127.40');
  expect(numeric(liveParser, 'Parsed pages per month').value).toBe('2000');
  expect(categoryMonthlyAmount(category('AI model usage'))).toBe('$220.00');
});

test('an entered AI total survives option changes until the explicit related-action replacement; exclusion disables it', () => {
  const { knowledgeBase } = addKnowledgeBase();
  const ai = category('AI model usage');

  fireEvent.click(screen.getByRole('radio', { name: 'Per task' }));
  edit(numeric(ai, 'Cost per task'), '3');
  fireEvent.click(screen.getByRole('radio', { name: 'Monthly' }));
  choose(ai, 'Cost basis', 'Per month');
  expect(numeric(ai, 'Cost per month').value).toBe('300');
  fireEvent.click(ai.getByText('Share', { selector: 'summary' }));
  edit(numeric(ai, 'Share attributable to this workload (%)'), '50');

  choose(knowledgeBase, 'Retrieval option', 'Managed agentic retrieval');
  openDetails(knowledgeBase, 'Separate charges');
  expect(numeric(ai, 'Cost per month').value).toBe('300');
  expect(knowledgeBase.getByText(/replaces only the AI model usage total/i)).toBeTruthy();

  fireEvent.click(knowledgeBase.getByRole('button', {
    name: 'Replace AI model usage total and add embedding usage',
  }));
  const embedding = item('Usage 1');
  choose(embedding, 'Model', 'Titan Text Embeddings V2');
  edit(numeric(embedding, 'Calls per task'), '1');
  edit(numeric(embedding, 'Input tokens per call'), '1000000');
  fireEvent.click(embedding.getByText('Allocate a shared cost', { selector: 'summary' }));
  expect(numeric(embedding, 'Share attributable to this workload (%)').value).toBe('100');
  expect(categoryMonthlyAmount(ai)).toBe('$2.00');

  const exclusion = ai.getByRole('checkbox', { name: "Doesn't apply" }) as HTMLInputElement;
  fireEvent.click(exclusion);
  expect(exclusion.checked).toBe(true);
  expect((knowledgeBase.getByRole('button', { name: 'Add embedding usage' }) as HTMLButtonElement).disabled).toBe(true);
  expect(ai.getByRole('group', { name: 'Usage 1' })).toBeTruthy();
  fireEvent.click(exclusion);
  expect(categoryMonthlyAmount(ai)).toBe('$2.00');
});

test('a blank AI destination accepts one related embedding, and Restore example clears it and its references', async () => {
  render(createElement(App));
  fireEvent.click(screen.getByRole('button', { name: 'Start blank' }));
  fireEvent.click(screen.getByRole('radio', { name: 'Monthly' }));
  edit(numeric(screen, /^Tasks per month$/), '100');
  const finding = category('Finding information');
  const knowledgeBase = addAwsService(finding, 'Bedrock Knowledge Base');
  managedType(knowledgeBase, 'Customer-managed');
  openDetails(knowledgeBase, 'Separate charges');
  expect(knowledgeBase.getByRole('button', { name: 'Add embedding usage' })).toBeTruthy();
  expect(knowledgeBase.queryByRole('button', {
    name: 'Replace AI model usage total and add embedding usage',
  })).toBeNull();

  const ai = category('AI model usage');
  addRelatedEntry(knowledgeBase, 'Add embedding usage');
  const embedding = item('Usage 1');
  expect(document.activeElement).toBe(embedding.getByRole('combobox', { name: 'Model' }));
  expect(ai.getAllByRole('group', { name: /^Usage \d+$/ })).toHaveLength(1);
  expect(ai.queryByRole('group', { name: 'Usage 2' })).toBeNull();
  expect((embedding.getByRole('combobox', { name: 'Model' }) as HTMLSelectElement).value).toBe('other');
  expect(embedding.queryByRole('spinbutton', { name: 'Output tokens per call' })).toBeNull();
  choose(embedding, 'Model', 'Titan Text Embeddings V2');
  edit(numeric(embedding, 'Calls per task'), '1');
  edit(numeric(embedding, 'Input tokens per call'), '1000000');
  expect(categoryMonthlyAmount(ai)).toBe('$2.00');

  fireEvent.click(screen.getByRole('button', { name: 'Restore example' }));
  fireEvent.click(screen.getByRole('radio', { name: 'Monthly' }));
  const restoredFinding = category('Finding information');
  fireEvent.click(restoredFinding.getByRole('button', { name: 'Show details' }));
  expect(restoredFinding.queryByRole('group', { name: 'Bedrock Knowledge Base' })).toBeNull();
  expect(restoredFinding.getByRole('group', { name: 'Charge 1' })).toBeTruthy();
  const restoredAi = category('AI model usage');
  fireEvent.click(restoredAi.getByRole('button', { name: 'Show details' }));
  const restoredUsage = item('Usage 1');
  expect((restoredUsage.getByRole('combobox', { name: 'Model' }) as HTMLSelectElement).value).toBe('other');
  expect(numeric(restoredUsage, 'Uncached input tokens per call').value).toBe('20000');
  expect(restoredAi.getAllByRole('group', { name: /^Usage \d+$/ })).toHaveLength(1);
  expect(restoredAi.queryByRole('group', { name: 'Usage 2' })).toBeNull();
  expect(restoredUsage.queryByText('Pricing details', { selector: 'summary' })).toBeNull();
  expect(categoryMonthlyAmount(restoredFinding)).toBe('$100.00');
  expect(categoryMonthlyAmount(restoredAi)).toBe('$200.00');
  fireEvent.click(screen.getByRole('button', { name: 'Copy estimate' }));
  const copied = await screen.findByRole('textbox', { name: 'Estimate text to copy' }) as HTMLTextAreaElement;
  expect(copied.value).toContain('Cost per accepted task: $84.21');
  expect(copied.value).not.toMatch(/Bedrock Knowledge Base|Titan Text Embeddings V2/);
});

test('category rollup replacements discard their own related entries and preserve the other category', () => {
  const { finding, knowledgeBase } = addKnowledgeBase();
  managedType(knowledgeBase, 'Customer-managed');
  openDetails(knowledgeBase, 'Separate charges');
  addRelatedEntry(knowledgeBase, 'Add embedding usage');

  const ai = category('AI model usage');
  const embedding = item('Usage 2');
  choose(embedding, 'Model', 'Titan Text Embeddings V2');
  edit(numeric(embedding, 'Calls per task'), '1');
  edit(numeric(embedding, 'Input tokens per call'), '1000000');
  addRelatedEntry(knowledgeBase, 'Add known store cost');
  const findingBills = finding.getAllByRole('group', { name: /^Known cost \d+$/ });
  const store = within(findingBills.at(-1)!);
  edit(numeric(store, 'Cost per month'), '25');
  expect(categoryMonthlyAmount(ai)).toBe('$202.00');
  expect(categoryMonthlyAmount(finding)).toBe('$125.00');

  fireEvent.click(screen.getByRole('radio', { name: 'Per task' }));
  edit(numeric(finding, 'Cost per task'), '2');
  fireEvent.click(screen.getByRole('radio', { name: 'Monthly' }));
  choose(finding, 'Cost basis', 'Per month');
  expect(numeric(finding, 'Cost per month').value).toBe('200');
  expect(ai.getByRole('group', { name: 'Usage 2' })).toBeTruthy();
  expect(numeric(item('Usage 2'), 'Input tokens per call').value).toBe('1000000');
  expect(categoryMonthlyAmount(ai)).toBe('$202.00');

  // Rebuild Finding information entries, then replace AI's rollup. The KB
  // and store remain ordinary Finding entries after the AI detail is removed.
  const replacementKnowledgeBase = addAwsService(finding, 'Bedrock Knowledge Base');
  managedType(replacementKnowledgeBase, 'Customer-managed');
  openDetails(replacementKnowledgeBase, 'Separate charges');
  addRelatedEntry(replacementKnowledgeBase, 'Add known store cost');
  const rebuiltBills = finding.getAllByRole('group', { name: /^Known cost \d+$/ });
  const rebuiltStore = within(rebuiltBills.at(-1)!);
  edit(numeric(rebuiltStore, 'Cost per month'), '25');
  expect(categoryMonthlyAmount(finding)).toBe('$25.00');

  fireEvent.click(screen.getByRole('radio', { name: 'Per task' }));
  edit(numeric(ai, 'Cost per task'), '3');
  fireEvent.click(screen.getByRole('radio', { name: 'Monthly' }));
  choose(ai, 'Cost basis', 'Per month');
  expect(numeric(ai, 'Cost per month').value).toBe('300');
  expect(categoryMonthlyAmount(finding)).toBe('$25.00');
  expect(screen.getByRole('group', { name: 'Bedrock Knowledge Base' })).toBeTruthy();
  expect(screen.queryByRole('group', { name: 'Usage 2' })).toBeNull();
  expect(rebuiltStore.getByRole('spinbutton', { name: 'Cost per month' })).toBeTruthy();
});
