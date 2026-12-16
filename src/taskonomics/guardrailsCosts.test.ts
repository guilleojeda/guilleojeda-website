// @vitest-environment jsdom
import { Decimal } from './calculations';
import { createElement } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { calculateAwsQuote } from './awsPricing';
import { GuardrailsFields } from './GuardrailsFields';
import { createGuardrailsEntry, guardrailsQuote } from './guardrailsCosts';
import type { AwsFieldContext } from './AwsNumericFields';

afterEach(cleanup);

function fieldContext(): AwsFieldContext {
  return { id: 'guardrails-test', disabled: false, tasksPerMonth: { kind: 'complete', value: new Decimal(10) }, errors: {} };
}

test('an empty Guardrails draft has no price and keeps the free filter guidance available', () => {
  const entry = createGuardrailsEntry();
  const quote = guardrailsQuote(entry);

  expect(entry.service).toBe('guardrails');
  expect(quote.charges).toEqual([]);
  expect(quote.included).toBeUndefined();
  expect(quote.details?.join(' ')).toMatch(/word and regex filters are free/i);
});

test('image-only quotes omit the inactive text usage method', () => {
  const entry = createGuardrailsEntry();
  entry.safeguards = ['imageFiltering'];

  expect(guardrailsQuote(entry).variant).toBe('Configured Guardrails · Input');
});

test('measured text and image charges use each activity input’s authored task or month period', () => {
  const entry = createGuardrailsEntry();
  entry.api = 'configured';
  entry.direction = 'input';
  entry.textMethod = 'measured';
  entry.safeguards = ['contentFiltering', 'imageFiltering'];
  entry.measuredUnits.contentFiltering = {
    period: 'task',
    amount: { value: '2000', invalid: false, touched: false },
  };
  entry.images = {
    period: 'month',
    amount: { value: '4', invalid: false, touched: false },
  };

  const quote = guardrailsQuote(entry);
  const text = quote.charges.find(charge => charge.price.label === 'Content filtering');
  const images = quote.charges.find(charge => charge.price.label === 'Image filtering');
  expect(text).toMatchObject({ period: 'task', quantity: { kind: 'complete', value: new Decimal(2000) } });
  expect(images).toMatchObject({ period: 'month', quantity: { kind: 'complete', value: new Decimal(4) } });

  const contribution = calculateAwsQuote(quote, 'USD');
  expect(contribution.taskPart).toEqual({ kind: 'complete', value: new Decimal(0.3) });
  expect(contribution.monthPart).toEqual({ kind: 'complete', value: new Decimal(0.003) });
});

test('inline measured meters retain distinct published rates', () => {
  const entry = createGuardrailsEntry();
  entry.api = 'inline';
  entry.textMethod = 'measured';
  entry.safeguards = ['contentFiltering', 'promptAttack', 'sensitiveInformation'];
  entry.measuredUnits.contentFiltering.amount.value = '1000';
  entry.measuredUnits.promptAttack.amount.value = '2000';
  entry.measuredUnits.sensitiveInformation.amount.value = '3000';

  const quote = guardrailsQuote(entry);
  expect(quote.charges.map(({ price, quantity }) => [price.rate, quantity])).toEqual([
    [0.07, { kind: 'complete', value: new Decimal(1000) }],
    [0.08, { kind: 'complete', value: new Decimal(2000) }],
    [0.1, { kind: 'complete', value: new Decimal(3000) }],
  ]);
  expect(quote.details?.join(' ')).toMatch(/prompt attack at \$0\.08/i);
});

test('an invalid Automated Reasoning policy count takes precedence over missing characters', () => {
  const entry = createGuardrailsEntry();
  entry.direction = 'output';
  entry.safeguards = ['automatedReasoning'];
  entry.reasoningPoliciesPerCheck.invalid = true;

  const quote = guardrailsQuote(entry);
  expect(quote.charges[0]?.quantity).toMatchObject({ kind: 'invalid' });
  expect(quote.errors.reasoningPoliciesPerCheck).toMatch(/whole number/i);
});

test.each(['0', '3'])('configured Automated Reasoning rejects %s policies per check and recovers at 2', value => {
  const entry = createGuardrailsEntry();
  entry.direction = 'output';
  entry.safeguards = ['automatedReasoning'];
  entry.checks.period = 'month';
  entry.checks.amount.value = '100000';
  entry.reasoningCharactersPerCheck.value = '1001';
  entry.reasoningPoliciesPerCheck.value = value;

  const invalidQuote = guardrailsQuote(entry);
  expect(invalidQuote.charges[0]?.quantity).toMatchObject({ kind: 'invalid' });
  expect(invalidQuote.errors.reasoningPoliciesPerCheck).toMatch(/1 or 2 policies per check/i);
  expect(calculateAwsQuote(invalidQuote, 'USD').monthPart.kind).toBe('invalid');

  entry.reasoningPoliciesPerCheck.value = '2';
  const correctedQuote = guardrailsQuote(entry);
  expect(correctedQuote.errors.reasoningPoliciesPerCheck).toBeUndefined();
  expect(correctedQuote.charges[0]?.quantity).toEqual({ kind: 'complete', value: new Decimal(400000) });
  expect(calculateAwsQuote(correctedQuote, 'USD').monthPart).toEqual({ kind: 'complete', value: new Decimal(68) });
});

test('Automated Reasoning keeps blank inputs unknown and treats zero checks as zero with valid inputs', () => {
  const entry = createGuardrailsEntry();
  entry.direction = 'output';
  entry.safeguards = ['automatedReasoning'];
  entry.checks.period = 'month';
  entry.checks.amount.value = '0';
  entry.reasoningCharactersPerCheck.value = '1001';

  expect(guardrailsQuote(entry).charges[0]?.quantity).toEqual({ kind: 'unknown' });

  entry.reasoningPoliciesPerCheck.value = '2';
  expect(guardrailsQuote(entry).charges[0]?.quantity).toEqual({ kind: 'complete', value: new Decimal(0) });

  entry.reasoningCharactersPerCheck.value = '';
  expect(guardrailsQuote(entry).charges[0]?.quantity).toEqual({ kind: 'unknown' });
});

test('measured Automated Reasoning ignores the retained character-method policy draft', () => {
  const entry = createGuardrailsEntry();
  entry.direction = 'output';
  entry.textMethod = 'measured';
  entry.safeguards = ['automatedReasoning'];
  entry.reasoningPoliciesPerCheck.value = '3';
  entry.measuredUnits.automatedReasoning.amount.value = '2000';

  const quote = guardrailsQuote(entry);
  expect(quote.errors.reasoningPoliciesPerCheck).toBeUndefined();
  expect(quote.charges[0]?.quantity).toEqual({ kind: 'complete', value: new Decimal(2000) });
  expect(calculateAwsQuote(quote, 'USD').taskPart).toEqual({ kind: 'complete', value: new Decimal(0.34) });
});

test('an inactive Automated Reasoning draft does not block configured input checks', () => {
  const entry = createGuardrailsEntry();
  entry.direction = 'input';
  entry.safeguards = ['contentFiltering', 'automatedReasoning'];
  entry.checks.amount.value = '2';
  entry.charactersPerCheck.value = '1000';
  entry.reasoningPoliciesPerCheck.value = '3';

  const quote = guardrailsQuote(entry);
  expect(quote.errors.reasoningPoliciesPerCheck).toBeUndefined();
  expect(quote.charges).toHaveLength(1);
  expect(quote.charges[0]?.quantity).toEqual({ kind: 'complete', value: new Decimal(2) });
});

test('invalid Automated Reasoning characters take precedence over missing policies', () => {
  const entry = createGuardrailsEntry();
  entry.direction = 'output';
  entry.safeguards = ['automatedReasoning'];
  entry.reasoningCharactersPerCheck.invalid = true;

  const quote = guardrailsQuote(entry);
  expect(quote.charges[0]?.quantity).toMatchObject({ kind: 'invalid' });
  expect(quote.errors.reasoningCharactersPerCheck).toMatch(/whole number/i);
});

test('an unsafe grounding character sum is reported as invalid', () => {
  const entry = createGuardrailsEntry();
  entry.direction = 'output';
  entry.safeguards = ['contextualGrounding'];
  entry.sourceCharactersPerCheck.value = '9007199254740991';
  entry.queryCharactersPerCheck.value = '1';
  entry.responseCharactersPerCheck.value = '0';

  const quote = guardrailsQuote(entry);
  expect(quote.charges[0]?.quantity).toMatchObject({ kind: 'invalid' });
  expect(quote.errors.sourceCharactersPerCheck).toMatch(/too large/i);
});

test('an invalid grounding size takes precedence over unknown size drafts', () => {
  const entry = createGuardrailsEntry();
  entry.direction = 'output';
  entry.safeguards = ['contextualGrounding'];
  entry.sourceCharactersPerCheck.invalid = true;

  const quote = guardrailsQuote(entry);
  expect(quote.charges[0]?.quantity).toMatchObject({ kind: 'invalid' });
  expect(quote.errors.sourceCharactersPerCheck).toMatch(/whole number/i);
});

test('overflow in repeated check totals returns an invalid quantity', () => {
  const entry = createGuardrailsEntry();
  entry.safeguards = ['contentFiltering'];
  entry.checks.amount.value = '1e308';
  entry.charactersPerCheck.value = '9007199254740991';

  expect(guardrailsQuote(entry).charges[0]?.quantity).toMatchObject({ kind: 'invalid' });
});

test('deselecting a paid safeguard removes it from the active selection', () => {
  const entry = createGuardrailsEntry();
  entry.safeguards = ['contentFiltering'];
  const onChange = vi.fn();
  render(createElement(GuardrailsFields, { entry, context: fieldContext(), onChange }));

  fireEvent.click(screen.getByRole('checkbox', { name: 'Content filtering' }));

  expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ safeguards: [] }), true);
});

test('measured usage basis projects the retained task draft and labels its monthly view', () => {
  const entry = createGuardrailsEntry();
  entry.textMethod = 'measured';
  entry.safeguards = ['contentFiltering'];
  entry.measuredUnits.contentFiltering.amount.value = '2';
  const onChange = vi.fn();
  render(createElement(GuardrailsFields, { entry, context: fieldContext(), onChange }));

  const basis = screen.getByRole('combobox', { name: 'Usage basis' });
  expect((screen.getByRole('spinbutton', { name: 'Content filtering text units per task' }) as HTMLInputElement).value).toBe('2');
  fireEvent.change(basis, { target: { value: 'month' } });
  const monthly = screen.getByRole('spinbutton', { name: 'Content filtering text units per month' }) as HTMLInputElement;
  expect(monthly.value).toBe('20');
  fireEvent.change(monthly, { target: { value: '30' } });
  expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({
    measuredUnits: expect.objectContaining({
      contentFiltering: { period: 'month', amount: { value: '30', invalid: false, touched: false } },
    }),
  }), true);
});

test('image-only measured entries initialize the basis from their image usage', () => {
  const entry = createGuardrailsEntry();
  entry.textMethod = 'measured';
  entry.safeguards = ['imageFiltering'];
  entry.images.period = 'month';
  render(createElement(GuardrailsFields, { entry, context: fieldContext(), onChange: vi.fn() }));

  expect((screen.getByRole('combobox', { name: 'Usage basis' }) as HTMLSelectElement).value).toBe('month');
  expect(screen.getByRole('spinbutton', { name: 'Images per month' })).toBeTruthy();
  expect(screen.queryByRole('spinbutton', { name: /text units/ })).toBeNull();
});
