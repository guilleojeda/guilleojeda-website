// @vitest-environment jsdom
import { createElement } from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import App from './App';

afterEach(cleanup);

function category(name: string) {
  return within(screen.getByRole('group', { name }));
}

function numeric(scope: ReturnType<typeof within>, name: string | RegExp) {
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

function choose(scope: ReturnType<typeof within>, name: string, optionName: string) {
  const control = scope.getByRole('combobox', { name }) as HTMLSelectElement;
  const option = Array.from(control.options).find(candidate => candidate.textContent?.trim() === optionName);
  expect(option, `${name} offers ${optionName}`).toBeDefined();
  fireEvent.change(control, { target: { value: option!.value } });
}

function monthlyCategory(name: string) {
  render(createElement(App));
  fireEvent.click(screen.getByRole('radio', { name: 'Monthly' }));
  const current = category(name);
  fireEvent.click(current.getByRole('button', { name: 'Show details' }));
  return current;
}

function addAwsService(current: ReturnType<typeof within>, service: string, ordinal = 1) {
  const disclosure = current.queryByText('Use AWS services', { selector: 'summary' });
  expect(disclosure, 'Monthly details expose the Use AWS services chooser').toBeTruthy();
  if (!disclosure) throw new Error('AWS service chooser disclosure is missing');
  if (!disclosure.closest('details')?.open) fireEvent.click(disclosure);
  const chooser = current.getByRole('combobox', { name: 'AWS service' }) as HTMLSelectElement;
  const option = Array.from(chooser.options).find(candidate => candidate.textContent?.trim() === service);
  expect(option, `AWS service chooser offers ${service}`).toBeDefined();
  fireEvent.change(chooser, { target: { value: option!.value } });
  fireEvent.click(current.getByRole('button', { name: 'Add AWS service' }));
  const itemName = ordinal === 1 ? service : `${service} ${ordinal}`;
  return within(current.getByRole('group', { name: itemName }));
}

function categoryMonthlyAmount(current: ReturnType<typeof within>) {
  return current.getByLabelText('Cost per month').textContent?.trim();
}

test('Gateway operations and searches scale with tasks while indexed tools stay monthly inventory', () => {
  const infrastructure = monthlyCategory('Infrastructure');
  const gateway = addAwsService(infrastructure, 'AgentCore Gateway');

  const operations = numeric(gateway, 'Ordinary Gateway operations per task');
  edit(operations, '200');
  expect(describedText(operations)).toMatch(/list, invoke, and ping/i);
  expect(describedText(operations)).toMatch(/subtract semantic searches from totals that include them/i);
  fireEvent.click(gateway.getByRole('checkbox', { name: 'Include semantic tool searches' }));
  const searches = numeric(gateway, 'Semantic tool-search calls per task');
  edit(searches, '20');
  fireEvent.click(gateway.getByRole('checkbox', { name: 'Include tool indexing' }));
  edit(numeric(gateway, 'Indexed tools for the full month'), '250');
  fireEvent.click(gateway.getByText('Allocate a shared cost', { selector: 'summary' }));
  edit(numeric(gateway, 'Share attributable to this workload (%)'), '50');

  // 20,000 operations × $0.005/1K + 2,000 searches × $0.025/1K
  // + 250 indexed tools × $0.02/100 = $0.20 before the 50% share.
  expect(categoryMonthlyAmount(infrastructure)).toBe('$500.10');

  choose(gateway, 'Usage basis', 'Monthly total');
  edit(numeric(screen, /^Tasks per month$/), '200');
  expect(numeric(gateway, 'Ordinary Gateway operations per month').value).toBe('40000');
  expect(describedText(numeric(gateway, 'Ordinary Gateway operations per month'))).toMatch(/calculated from per-task usage/i);
  expect(numeric(gateway, 'Semantic tool-search calls per month').value).toBe('4000');
  expect(numeric(gateway, 'Indexed tools for the full month').value).toBe('250');
  // The report's $1/task scales too, but the $400 bill and 250-tool inventory stay fixed.
  expect(categoryMonthlyAmount(infrastructure)).toBe('$600.18');
  edit(numeric(gateway, 'Semantic tool-search calls per month'), '10000');
  expect(categoryMonthlyAmount(infrastructure)).toBe('$600.25');
  edit(numeric(screen, /^Tasks per month$/), '400');
  expect(numeric(gateway, 'Ordinary Gateway operations per month').value).toBe('80000');
  expect(numeric(gateway, 'Semantic tool-search calls per month').value).toBe('10000');
  expect(numeric(gateway, 'Indexed tools for the full month').value).toBe('250');
  expect(categoryMonthlyAmount(infrastructure)).toBe('$800.35');

  choose(gateway, 'Usage basis', 'Per task');
  expect(numeric(gateway, 'Ordinary Gateway operations per task').value).toBe('200');
  expect(numeric(gateway, 'Semantic tool-search calls per task').value).toBe('25');
  expect(describedText(numeric(gateway, 'Semantic tool-search calls per task'))).toMatch(/calculated from the monthly total/i);
  const second = addAwsService(infrastructure, 'AgentCore Gateway', 2);
  expect(numeric(second, 'Ordinary Gateway operations per task').value).toBe('');
  expect(numeric(gateway, 'Ordinary Gateway operations per task').value).toBe('200');
});

test('Gateway ordinary operations, semantic searches, and indexed tools reproduce the AWS pricing example', () => {
  const infrastructure = monthlyCategory('Infrastructure');
  const gateway = addAwsService(infrastructure, 'AgentCore Gateway');

  choose(gateway, 'Usage basis', 'Monthly total');
  edit(numeric(gateway, 'Ordinary Gateway operations per month'), '200000000');
  fireEvent.click(gateway.getByRole('checkbox', { name: 'Include semantic tool searches' }));
  edit(numeric(gateway, 'Semantic tool-search calls per month'), '50000000');
  fireEvent.click(gateway.getByRole('checkbox', { name: 'Include tool indexing' }));
  edit(numeric(gateway, 'Indexed tools for the full month'), '200');

  // $1,000 ordinary operations + $1,250 searches + $0.04 for 200 indexed tools.
  // The report's existing $500 Infrastructure amount remains in the category.
  expect(categoryMonthlyAmount(infrastructure)).toBe('$2,750.04');
});

test('Gateway per-task averages may be fractional but an authored monthly operation count must be whole', () => {
  const infrastructure = monthlyCategory('Infrastructure');
  const gateway = addAwsService(infrastructure, 'AgentCore Gateway');
  edit(numeric(gateway, 'Ordinary Gateway operations per task'), '1.125');
  expect(numeric(gateway, 'Ordinary Gateway operations per task').getAttribute('aria-invalid')).not.toBe('true');

  choose(gateway, 'Usage basis', 'Monthly total');
  const monthlyOperations = numeric(gateway, 'Ordinary Gateway operations per month');
  expect(monthlyOperations.value).toBe('112.5');
  expect(describedText(monthlyOperations)).toMatch(/projected monthly count can be fractional/i);
  expect(monthlyOperations.validity.stepMismatch).toBe(false);
  edit(monthlyOperations, '150.5');
  expect(monthlyOperations.getAttribute('aria-invalid')).toBe('true');
  expect(categoryMonthlyAmount(infrastructure)).toBe('—');
  edit(monthlyOperations, '0');
  expect(monthlyOperations.getAttribute('aria-invalid')).not.toBe('true');
  expect(categoryMonthlyAmount(infrastructure)).toBe('$500.00');
  edit(monthlyOperations, '');
  expect(categoryMonthlyAmount(infrastructure)).toBe('—');
});

test('a malformed monthly Gateway quantity stays unresolved when viewed per task and recovers after correction', () => {
  const infrastructure = monthlyCategory('Infrastructure');
  const gateway = addAwsService(infrastructure, 'AgentCore Gateway');
  edit(numeric(gateway, 'Ordinary Gateway operations per task'), '200');
  choose(gateway, 'Usage basis', 'Monthly total');

  const monthlyOperations = numeric(gateway, 'Ordinary Gateway operations per month');
  const validity = { badInput: true };
  Object.defineProperty(monthlyOperations, 'validity', { configurable: true, value: validity });
  fireEvent.input(monthlyOperations, { target: { value: '' } });
  fireEvent.blur(monthlyOperations);
  expect(monthlyOperations.getAttribute('aria-invalid')).toBe('true');
  expect(categoryMonthlyAmount(infrastructure)).toBe('—');

  choose(gateway, 'Usage basis', 'Per task');
  const perTaskOperations = numeric(gateway, 'Ordinary Gateway operations per task');
  expect(perTaskOperations.value).toBe('');
  expect(perTaskOperations.getAttribute('aria-invalid')).toBe('true');
  expect(describedText(perTaskOperations)).not.toMatch(/calculated from/i);
  expect(categoryMonthlyAmount(infrastructure)).toBe('—');

  validity.badInput = false;
  edit(perTaskOperations, '200');
  expect(perTaskOperations.getAttribute('aria-invalid')).not.toBe('true');
  expect(categoryMonthlyAmount(infrastructure)).toBe('$500.10');
});

test('a new Runtime defaults to V2 while V1 remains selectable for existing workloads', () => {
  const infrastructure = monthlyCategory('Infrastructure');
  const runtime = addAwsService(infrastructure, 'AgentCore Runtime');
  const pricing = runtime.getByRole('combobox', { name: 'Runtime pricing' }) as HTMLSelectElement;

  expect(pricing.value).toBe('v2');
  expect(Array.from(pricing.options).map(option => option.textContent?.trim())).toEqual([
    'V1 consumption',
    'V2 consumption',
  ]);
  fireEvent.click(runtime.getByText('Pricing details', { selector: 'summary' }));
  expect(runtime.getByText(/new N\. Virginia runtimes use V2 consumption by default/i)).toBeTruthy();

  edit(numeric(runtime, /^vCPU-hours per task$/i), '1');
  edit(numeric(runtime, /^Memory GB-hours per task$/i), '1');
  expect(categoryMonthlyAmount(infrastructure)).toBe('$514.45');

  choose(runtime, 'Runtime pricing', 'V1 consumption');
  expect(categoryMonthlyAmount(infrastructure)).toBe('$509.90');
  expect(runtime.getByText('V1 consumption', { selector: 'p' })).toBeTruthy();
});

test('Runtime V1 and V2 use the selected resource-time rates and preserve seconds through basis changes', () => {
  const infrastructure = monthlyCategory('Infrastructure');
  const runtime = addAwsService(infrastructure, 'AgentCore Runtime');
  choose(runtime, 'Runtime pricing', 'V1 consumption');
  edit(numeric(runtime, /^vCPU-hours per task$/i), '1');
  edit(numeric(runtime, /^Memory GB-hours per task$/i), '2');
  choose(runtime, 'Resource time unit', 'Seconds');
  expect(numeric(runtime, /^vCPU-seconds per task$/i).value).toBe('3600');
  expect(describedText(numeric(runtime, /^vCPU-seconds per task$/i))).toMatch(/converted from hours to seconds/i);
  expect(numeric(runtime, /^Memory GB-seconds per task$/i).value).toBe('7200');
  // One vCPU-hour at $0.0895 plus two GB-hours at $0.00945, for 100 tasks.
  expect(categoryMonthlyAmount(infrastructure)).toBe('$510.84');

  choose(runtime, 'Runtime pricing', 'V2 consumption');
  expect(categoryMonthlyAmount(infrastructure)).toBe('$516.14');
  choose(runtime, 'Resource time unit', 'Hours');
  expect(numeric(runtime, /^vCPU-hours per task$/i).value).toBe('1');
  expect(numeric(runtime, /^Memory GB-hours per task$/i).value).toBe('2');

  choose(runtime, 'Usage basis', 'Monthly total');
  expect(numeric(runtime, /^vCPU-hours per month$/i).value).toBe('100');
  expect(describedText(numeric(runtime, /^vCPU-hours per month$/i))).toMatch(/calculated from per-task usage/i);
  expect(numeric(runtime, /^Memory GB-hours per month$/i).value).toBe('200');
  edit(numeric(screen, /^Tasks per month$/), '200');
  expect(numeric(runtime, /^vCPU-hours per month$/i).value).toBe('200');
  expect(numeric(runtime, /^Memory GB-hours per month$/i).value).toBe('400');
  expect(categoryMonthlyAmount(infrastructure)).toBe('$632.28');

  // Measured resource-time can be fractional; this is not an authored event count.
  edit(numeric(runtime, /^vCPU-hours per month$/i), '200.5');
  expect(runtime.queryByRole('alert')).toBeNull();
  choose(runtime, 'Resource time unit', 'Seconds');
  expect(numeric(runtime, /^vCPU-seconds per month$/i).value).toBe('721800');
  expect(describedText(numeric(runtime, /^vCPU-seconds per month$/i))).toMatch(/converted from hours to seconds/i);
  expect(numeric(runtime, /^Memory GB-seconds per month$/i).value).toBe('1440000');

  choose(runtime, 'Usage basis', 'Per task');
  expect(numeric(runtime, /^vCPU-seconds per task$/i).value).toBe('3609');
  expect(describedText(numeric(runtime, /^vCPU-seconds per task$/i))).toMatch(/calculated from the monthly total/i);
  choose(runtime, 'Resource time unit', 'Hours');
  expect(numeric(runtime, /^vCPU-hours per task$/i).value).toBe('1.0025');
});

test('Runtime seconds convert back to hours with an accessible source cue', () => {
  const infrastructure = monthlyCategory('Infrastructure');
  const runtime = addAwsService(infrastructure, 'AgentCore Runtime');
  choose(runtime, 'Resource time unit', 'Seconds');
  edit(numeric(runtime, /^vCPU-seconds per task$/i), '3601');

  choose(runtime, 'Resource time unit', 'Hours');
  const hours = numeric(runtime, /^vCPU-hours per task$/i);
  expect(Number(hours.value)).toBeCloseTo(3601 / 3600);
  expect(describedText(hours)).toMatch(/converted from seconds to hours/i);
});

test.each(['AgentCore Browser', 'AgentCore Code Interpreter'])(
  '%s uses V1 resource-time prices without a Runtime pricing selector', service => {
    const infrastructure = monthlyCategory('Infrastructure');
    const tool = addAwsService(infrastructure, service);

    expect(tool.queryByRole('combobox', { name: 'Runtime pricing' })).toBeNull();
    choose(tool, 'Resource time unit', 'Seconds');
    edit(numeric(tool, /^vCPU-seconds per task$/i), '3600');
    edit(numeric(tool, /^Memory GB-seconds per task$/i), '7200');
    expect(categoryMonthlyAmount(infrastructure)).toBe('$510.84');
  },
);

test('Identity charges standalone successful requests and adds no fee through Runtime or Gateway', () => {
  const infrastructure = monthlyCategory('Infrastructure');
  const identity = addAwsService(infrastructure, 'AgentCore Identity');
  choose(identity, 'Identity usage', 'Standalone');
  edit(numeric(identity, 'Successful credential requests per task'), '2500');
  // 2,500 × $0.010/1K × 100 tasks = $2.50.
  expect(categoryMonthlyAmount(infrastructure)).toBe('$502.50');
  choose(identity, 'Usage basis', 'Monthly total');
  expect(numeric(identity, 'Successful credential requests per month').value).toBe('250000');
  expect(categoryMonthlyAmount(infrastructure)).toBe('$502.50');
  choose(identity, 'Usage basis', 'Per task');

  choose(identity, 'Identity usage', 'Through Runtime or Gateway');
  expect(categoryMonthlyAmount(infrastructure)).toBe('$500.00');
  choose(identity, 'Identity usage', 'Standalone');
  expect(numeric(identity, 'Successful credential requests per task').value).toBe('2500');
  expect(categoryMonthlyAmount(infrastructure)).toBe('$502.50');

  choose(identity, 'Identity usage', 'Through Runtime or Gateway');
  choose(screen, 'Currency', 'EUR');
  expect(categoryMonthlyAmount(infrastructure)).toBe('€500.00');
  expect(screen.queryByRole('alert')).toBeNull();
});

test('Policy prices authorization requests per request under Automated checks only', () => {
  const checks = monthlyCategory('Automated checks');
  const policy = addAwsService(checks, 'AgentCore Policy');
  edit(numeric(policy, 'Authorization requests per task'), '100000');
  // 100,000 × $0.000025 × 100 tasks = $250, added to the report's $100.
  expect(categoryMonthlyAmount(checks)).toBe('$350.00');
  choose(policy, 'Usage basis', 'Monthly total');
  expect(numeric(policy, 'Authorization requests per month').value).toBe('10000000');
  expect(categoryMonthlyAmount(checks)).toBe('$350.00');
  expect(policy.queryByRole('spinbutton', { name: /authoring|evaluation|eval runs/i })).toBeNull();
  expect(policy.queryByRole('combobox', { name: /authoring|evaluation/i })).toBeNull();
});

test('Web Search and Web Answer remain separate Finding information charges without model or Gateway fees', () => {
  const finding = monthlyCategory('Finding information');
  const ai = category('AI model usage');
  const aiBefore = categoryMonthlyAmount(ai);
  const infrastructure = category('Infrastructure');
  const infrastructureBefore = categoryMonthlyAmount(infrastructure);

  const search = addAwsService(finding, 'AgentCore Web Search');
  edit(numeric(search, 'Search queries per task'), '10');
  const answer = addAwsService(finding, 'AgentCore Web Answer');
  edit(numeric(answer, 'Web Answer calls per task'), '10');

  // 1,000 queries × $7/1K + 1,000 calls × $10/1K = $17 added to $100.
  expect(categoryMonthlyAmount(finding)).toBe('$117.00');
  choose(search, 'Usage basis', 'Monthly total');
  choose(answer, 'Usage basis', 'Monthly total');
  expect(numeric(search, 'Search queries per month').value).toBe('1000');
  expect(numeric(answer, 'Web Answer calls per month').value).toBe('1000');
  expect(categoryMonthlyAmount(finding)).toBe('$117.00');
  expect(categoryMonthlyAmount(ai)).toBe(aiBefore);
  expect(categoryMonthlyAmount(infrastructure)).toBe(infrastructureBefore);
  expect(search.queryByRole('spinbutton', { name: /model tokens|input tokens|output tokens/i })).toBeNull();
  expect(answer.queryByRole('spinbutton', { name: /model tokens|input tokens|output tokens/i })).toBeNull();
});
