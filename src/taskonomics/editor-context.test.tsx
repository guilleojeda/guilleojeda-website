// @vitest-environment jsdom
import { createElement } from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import App from './App';

afterEach(cleanup);

function group(name: string) {
  return within(screen.getByRole('group', { name }));
}

function numeric(scope: ReturnType<typeof within>, name: string | RegExp) {
  return scope.getByRole('spinbutton', { name }) as HTMLInputElement;
}

function select(scope: ReturnType<typeof within>, name: string | RegExp, value: string) {
  fireEvent.change(scope.getByRole('combobox', { name }), { target: { value } });
}

function enterNativeIncomplete(input: HTMLInputElement) {
  const validity = { badInput: true };
  Object.defineProperty(input, 'validity', { configurable: true, value: validity });
  fireEvent.input(input, { target: { value: '' } });
  fireEvent.blur(input);
  expect(input.getAttribute('aria-invalid')).toBe('true');
  return validity;
}

function startMonthly() {
  render(createElement(App));
  fireEvent.click(screen.getByRole('radio', { name: 'Monthly' }));
}

test('known cost basis fields keep native text in its source and accept a new amount', () => {
  startMonthly();
  const finding = group('Finding information');
  fireEvent.click(finding.getByRole('button', { name: 'Show details' }));
  const known = within(finding.getByRole('group', { name: 'Known cost 1' }));
  select(known, 'Cost basis', 'month');

  const monthly = numeric(known, 'Cost per month');
  const original = enterNativeIncomplete(monthly);
  select(known, 'Cost basis', 'task');
  const perTask = numeric(known, 'Cost per task');
  expect(perTask.value).toBe('');
  expect(perTask.validity.badInput).toBe(false);
  expect(monthly.isConnected).toBe(true);
  expect(monthly.validity.badInput).toBe(true);

  select(known, 'Cost basis', 'month');
  expect(numeric(known, 'Cost per month')).toBe(monthly);
  expect(monthly.validity.badInput).toBe(true);
  select(known, 'Cost basis', 'task');

  original.badInput = false;
  const replacement = numeric(known, 'Cost per task');
  fireEvent.change(replacement, { target: { value: '2' } });
  select(known, 'Cost basis', 'month');
  expect(numeric(known, 'Cost per month').value).toBe('200');
  expect(monthly.isConnected).toBe(false);
});

test('a failed measured labor count has no per-task projection and accepts a fractional frequency', () => {
  startMonthly();
  const human = group('Human work');
  fireEvent.click(human.getByRole('button', { name: 'Show details' }));
  const activity = within(human.getByRole('group', { name: 'Activity 1' }));
  select(activity, 'Activity basis', 'month');
  const monthly = numeric(activity, 'Activities per month');
  fireEvent.change(monthly, { target: { value: '1.5' } });

  select(activity, 'Activity basis', 'task');
  const perTask = numeric(activity, 'Activities per task');
  expect(perTask.value).toBe('');
  expect(perTask.getAttribute('aria-invalid')).not.toBe('true');
  fireEvent.change(perTask, { target: { value: '0.0150' } });
  expect(perTask.getAttribute('aria-invalid')).not.toBe('true');
  expect(screen.getByLabelText('Cost per accepted task').textContent).not.toBe('—');
});

test('external labor fees keep an unfinished amount in its basis until a valid replacement', () => {
  startMonthly();
  const corrections = group('Corrections & fallback');
  fireEvent.click(corrections.getByRole('button', { name: 'Show details' }));
  const rework = within(corrections.getByRole('group', { name: 'Rework 1' }));
  select(rework, 'Work type', 'External fee');
  const monthly = numeric(rework, 'Fee amount per month');
  const validity = enterNativeIncomplete(monthly);

  select(rework, 'Fee basis', 'task');
  const perTask = numeric(rework, 'Fee amount per task');
  expect(perTask.value).toBe('');
  expect(perTask.validity.badInput).toBe(false);
  expect(monthly.validity.badInput).toBe(true);
  select(rework, 'Fee basis', 'month');
  expect(numeric(rework, 'Fee amount per month')).toBe(monthly);
  expect(monthly.validity.badInput).toBe(true);

  select(rework, 'Fee basis', 'task');
  validity.badInput = false;
  const replacement = numeric(rework, 'Fee amount per task');
  fireEvent.change(replacement, { target: { value: '2' } });
  expect(monthly.isConnected).toBe(false);
  select(rework, 'Fee basis', 'month');
  expect(numeric(rework, 'Fee amount per month').value).toBe('200');
  expect(screen.getByLabelText('Cost per accepted task').textContent).not.toBe('—');
});
