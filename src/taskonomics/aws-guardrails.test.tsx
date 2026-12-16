// @vitest-environment jsdom
import { createElement } from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import App from './App';

afterEach(cleanup);

function choose(container: ReturnType<typeof within>, label: string, optionName: string) {
  const select = container.getByRole('combobox', { name: label });
  const option = within(select).getByRole('option', { name: optionName }) as HTMLOptionElement;
  fireEvent.change(select, { target: { value: option.value } });
}

function enter(container: ReturnType<typeof within>, label: string, value: string) {
  const input = container.getByRole('spinbutton', { name: label }) as HTMLInputElement;
  fireEvent.change(input, { target: { value } });
  return input;
}

function selectMode(mode: 'Per task' | 'Monthly') {
  fireEvent.click(screen.getByRole('radio', { name: mode }));
}

function automatedChecks() {
  return within(screen.getByRole('group', { name: 'Automated checks' }));
}

function addGuardrails() {
  render(createElement(App));
  selectMode('Monthly');

  const checks = automatedChecks();
  fireEvent.click(checks.getByRole('button', { name: 'Show details' }));
  fireEvent.click(checks.getByText('Use AWS services', { selector: 'summary' }));
  choose(checks, 'AWS service', 'Bedrock Guardrails');
  fireEvent.click(checks.getByRole('button', { name: 'Add AWS service' }));

  const guardrailsElement = screen.getByRole('group', { name: /^Bedrock Guardrails(?:\s+\d+)?$/ });
  return {
    checks,
    guardrails: within(guardrailsElement),
    guardrailsElement,
  };
}

function useConfiguredText(
  guardrails: ReturnType<typeof within>,
  direction: 'Input' | 'Output',
  basis: 'Per task' | 'Monthly total',
) {
  choose(guardrails, 'Guardrails API', 'Configured Guardrails');
  choose(guardrails, 'Check direction', direction);
  choose(guardrails, 'Usage basis', basis);
  choose(guardrails, 'Text usage', 'Characters per check');
}

function categoryCost(checks: ReturnType<typeof within>) {
  return checks.getByLabelText('Cost per month', { exact: true }).textContent?.trim();
}

function selectSafeguard(guardrails: ReturnType<typeof within>, name: string) {
  fireEvent.click(guardrails.getByRole('checkbox', { name }));
}

function expectFieldError(input: HTMLInputElement) {
  expect(input.getAttribute('aria-invalid')).toBe('true');
  const alertId = input.getAttribute('aria-describedby')?.split(/\s+/)
    .find(id => document.getElementById(id)?.getAttribute('role') === 'alert');
  expect(alertId).toBeTruthy();
  expect(document.getElementById(alertId ?? '')?.textContent?.trim()).toBeTruthy();
}

test('help identifies free word and regex filters without adding a charge', () => {
  const { checks, guardrailsElement, guardrails } = addGuardrails();
  useConfiguredText(guardrails, 'Input', 'Monthly total');
  selectSafeguard(guardrails, 'Content filtering');
  enter(guardrails, 'Checks per month', '1000');
  enter(guardrails, 'Characters per check', '1000');
  expect(categoryCost(checks)).toBe('$100.15');

  const help = Array.from(guardrailsElement.querySelectorAll('details')).find(details => {
    const text = details.textContent ?? '';
    return /word|regex/i.test(text) && /free|included/i.test(text);
  });
  expect(help).toBeTruthy();
  const summary = help?.querySelector('summary');
  expect(summary).toBeTruthy();
  fireEvent.click(summary as HTMLElement);
  expect(help?.open).toBe(true);
  expect(help?.textContent).toMatch(/word|regex/i);
  expect(help?.textContent).toMatch(/free|included/i);
  expect(categoryCost(checks)).toBe('$100.15');
});

test('configured input pricing rounds each check at the 1,000-character boundary', () => {
  const { checks, guardrails } = addGuardrails();
  useConfiguredText(guardrails, 'Input', 'Monthly total');
  selectSafeguard(guardrails, 'Content filtering');
  expect(guardrails.queryByRole('checkbox', { name: /^Prompt attack$/i })).toBeNull();
  const pricing = guardrails.getByText('Pricing details', { selector: 'summary' });
  fireEvent.click(pricing);
  expect(pricing.closest('details')?.textContent).toMatch(/prompt attack/i);
  enter(guardrails, 'Checks per month', '10000');
  enter(guardrails, 'Characters per check', '1000');

  // Configured prompt-attack screening shares the content-filtering tariff.
  expect(categoryCost(checks)).toBe('$101.50');

  selectSafeguard(guardrails, 'Denied topics');
  selectSafeguard(guardrails, 'Sensitive information');
  expect(categoryCost(checks)).toBe('$104.00');

  // Ten thousand checks of 1,001 characters each bill two units apiece:
  // 20k × ($0.15 + $0.15 + $0.10) / 1k = $8.00.
  enter(guardrails, 'Characters per check', '1001');
  expect(categoryCost(checks)).toBe('$108.00');
});

test('configured output keeps grounding, Automated Reasoning and images on separate meters', () => {
  const { checks, guardrails } = addGuardrails();
  useConfiguredText(guardrails, 'Output', 'Monthly total');
  selectSafeguard(guardrails, 'Contextual grounding');
  selectSafeguard(guardrails, 'Automated Reasoning');
  selectSafeguard(guardrails, 'Image filtering');
  enter(guardrails, 'Checks per month', '1000');
  enter(guardrails, 'Source characters per check', '600');
  enter(guardrails, 'Query characters per check', '400');
  enter(guardrails, 'Response characters per check', '1');
  enter(guardrails, 'Automated Reasoning characters per check', '1001');
  enter(guardrails, 'Automated Reasoning policies per check', '2');
  enter(guardrails, 'Images per month', '4000');

  // Grounding: 2k text units × $0.10/1k = $0.20.
  // Reasoning: 4k policy-weighted units × $0.17/1k = $0.68.
  // Images: 4k × $0.00075 = $3.00, independent of text checks.
  expect(categoryCost(checks)).toBe('$103.88');
});

test('InvokeGuardrailChecks measured units use each selected safeguard rate independently', () => {
  const { checks, guardrails } = addGuardrails();
  choose(guardrails, 'Guardrails API', 'InvokeGuardrailChecks');
  choose(guardrails, 'Check direction', 'Input');
  choose(guardrails, 'Usage basis', 'Monthly total');
  selectSafeguard(guardrails, 'Content filtering');
  selectSafeguard(guardrails, 'Prompt attack');
  selectSafeguard(guardrails, 'Sensitive information');
  choose(guardrails, 'Text usage', 'Characters per check');
  enter(guardrails, 'Checks per month', '1000');
  choose(guardrails, 'Text usage', 'Measured billable units');
  expect(guardrails.queryByRole('spinbutton', { name: 'Checks per month' })).toBeNull();
  enter(guardrails, 'Content filtering text units per month', '1000');
  enter(guardrails, 'Prompt attack text units per month', '2000');
  enter(guardrails, 'Sensitive information text units per month', '3000');

  // 1k × $0.07/1k + 2k × $0.08/1k + 3k × $0.10/1k = $0.53.
  expect(categoryCost(checks)).toBe('$100.53');
});

test('measured Automated Reasoning policy units are not multiplied by the raw policy count again', () => {
  const { checks, guardrails } = addGuardrails();
  useConfiguredText(guardrails, 'Output', 'Monthly total');
  selectSafeguard(guardrails, 'Automated Reasoning');
  enter(guardrails, 'Checks per month', '1000');
  enter(guardrails, 'Automated Reasoning characters per check', '1001');
  enter(guardrails, 'Automated Reasoning policies per check', '2');
  expect(categoryCost(checks)).toBe('$100.68');

  choose(guardrails, 'Text usage', 'Measured billable units');
  enter(guardrails, 'Automated Reasoning policy text units per month', '2000');
  expect(categoryCost(checks)).toBe('$100.34');

  // Switching back uses the retained homogeneous inputs and does not add the
  // measured units to them.
  choose(guardrails, 'Text usage', 'Characters per check');
  expect(categoryCost(checks)).toBe('$100.68');
});

test.each(['0', '3'])('configured Automated Reasoning shows a field-local error for %s policies and recovers at 2', value => {
  const { checks, guardrails } = addGuardrails();
  useConfiguredText(guardrails, 'Output', 'Monthly total');
  selectSafeguard(guardrails, 'Automated Reasoning');
  enter(guardrails, 'Checks per month', '100000');
  enter(guardrails, 'Automated Reasoning characters per check', '1001');
  const policies = enter(guardrails, 'Automated Reasoning policies per check', value);
  fireEvent.blur(policies);

  expectFieldError(policies);
  expect(guardrails.getByRole('alert').textContent).toBe('Enter 1 or 2 policies per check.');
  expect(categoryCost(checks)).toBe('—');

  enter(guardrails, 'Automated Reasoning policies per check', '2');
  expect(guardrails.queryByRole('alert')).toBeNull();
  expect(categoryCost(checks)).toBe('$168.00');
});

test('inactive API, direction and text-method drafts stop billing and return when reactivated', () => {
  const { checks, guardrails } = addGuardrails();
  useConfiguredText(guardrails, 'Output', 'Monthly total');
  selectSafeguard(guardrails, 'Content filtering');
  selectSafeguard(guardrails, 'Denied topics');
  selectSafeguard(guardrails, 'Contextual grounding');
  enter(guardrails, 'Checks per month', '1000');
  enter(guardrails, 'Characters per check', '1000');
  enter(guardrails, 'Source characters per check', '600');
  enter(guardrails, 'Query characters per check', '300');
  enter(guardrails, 'Response characters per check', '100');
  expect(categoryCost(checks)).toBe('$100.40');

  choose(guardrails, 'Check direction', 'Input');
  expect(categoryCost(checks)).toBe('$100.30');
  choose(guardrails, 'Check direction', 'Output');
  expect(categoryCost(checks)).toBe('$100.40');

  choose(guardrails, 'Guardrails API', 'InvokeGuardrailChecks');
  expect(categoryCost(checks)).toBe('$100.07');
  choose(guardrails, 'Guardrails API', 'Configured Guardrails');
  expect(categoryCost(checks)).toBe('$100.40');

  choose(guardrails, 'Text usage', 'Measured billable units');
  enter(guardrails, 'Content filtering text units per month', '2000');
  enter(guardrails, 'Denied topics text units per month', '3000');
  enter(guardrails, 'Contextual grounding text units per month', '4000');
  expect(categoryCost(checks)).toBe('$101.15');

  choose(guardrails, 'Text usage', 'Characters per check');
  expect(categoryCost(checks)).toBe('$100.40');
});

test('per-task fractional check averages work, while monthly counts must be whole and active inputs recover', () => {
  const { checks, guardrails } = addGuardrails();
  useConfiguredText(guardrails, 'Input', 'Per task');
  selectSafeguard(guardrails, 'Content filtering');
  enter(guardrails, 'Checks per task', '10000.5');
  enter(guardrails, 'Characters per check', '1000');

  // 10,000.5 checks/task × $0.15/1k × 100 tasks, plus the existing $100.
  expect(categoryCost(checks)).toBe('$250.01');

  choose(guardrails, 'Usage basis', 'Monthly total');
  expect((guardrails.getByRole('spinbutton', { name: 'Checks per month' }) as HTMLInputElement).value).toBe('1000050');
  expect(categoryCost(checks)).toBe('$250.01');
  choose(guardrails, 'Usage basis', 'Per task');
  expect((guardrails.getByRole('spinbutton', { name: 'Checks per task' }) as HTMLInputElement).value).toBe('10000.5');
  choose(guardrails, 'Usage basis', 'Monthly total');
  const checksPerMonth = enter(guardrails, 'Checks per month', '1.5');
  fireEvent.blur(checksPerMonth);
  expectFieldError(checksPerMonth);
  expect(categoryCost(checks)).toBe('—');
  enter(guardrails, 'Checks per month', '9007199254740992');
  fireEvent.blur(checksPerMonth);
  expectFieldError(checksPerMonth);
  expect(categoryCost(checks)).toBe('—');

  choose(guardrails, 'Usage basis', 'Per task');
  expect(categoryCost(checks)).toBe('—');

  choose(guardrails, 'Usage basis', 'Monthly total');
  expect((guardrails.getByRole('spinbutton', { name: 'Checks per month' }) as HTMLInputElement).value).toBe('9007199254740992');
  enter(guardrails, 'Checks per month', '1000');
  const characters = enter(guardrails, 'Characters per check', '');
  expect(categoryCost(checks)).toBe('—');
  expect(characters.getAttribute('aria-invalid')).not.toBe('true');
  enter(guardrails, 'Characters per check', '1000');
  expect(categoryCost(checks)).toBe('$100.15');
});
