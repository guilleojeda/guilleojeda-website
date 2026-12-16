// @vitest-environment jsdom
import { createElement } from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import App from './App';

afterEach(cleanup);

function results() { return within(screen.getByRole('region', { name: 'Results' })); }
function mode(name: 'Monthly' | 'Per task') { fireEvent.click(screen.getByRole('radio', { name })); }
function openCustom() {
  render(createElement(App));
  mode('Monthly');
  fireEvent.click(results().getByText('What if?', { selector: 'summary' }));
  fireEvent.click(results().getByRole('button', { name: 'Custom comparison' }));
}
function number(name: string) { return results().getByRole<HTMLInputElement>('spinbutton', { name }); }
function edit(name: string, value: string) { fireEvent.change(number(name), { target: { value } }); }

test('custom model increases and human-work decreases combine without changing actual or labor baselines', () => {
  openCustom();
  edit('Model cost change (%)', '100');
  edit('Human work change (%)', '-20');
  expect(results().getByLabelText('Hypothetical monthly cost').textContent).toBe('$7,200.00');
  expect(results().getByLabelText('Hypothetical cost per accepted task').textContent).toBe('$75.79');
  expect(results().getByLabelText('Monthly cost').textContent).toBe('$8,000.00');
  expect(results().getByLabelText('Cost per accepted task').textContent).toBe('$84.21');
  expect(results().getByLabelText('Manual labor baseline per accepted task').textContent).toBe('$400.00');
  expect(results().getByText(/Cost per accepted task: \$84.21 → \$75.79/)).toBeTruthy();
  mode('Per task');
  expect(results().getByLabelText('Hypothetical cost per accepted task').textContent).toBe('$75.79');
  expect(number('Model cost change (%)').value).toBe('100');
  expect(number('Human work change (%)').value).toBe('-20');
  mode('Monthly');
  fireEvent.click(within(screen.getByRole('group', { name: 'Human work' })).getByRole('button', { name: 'Show details' }));
  expect(screen.getByRole<HTMLInputElement>('spinbutton', { name: 'Activities per month' }).value).toBe('100');
});

test('each custom number and slider stays synchronized, including fractional percentages and exact acceptance', () => {
  openCustom();
  for (const label of ['Model cost change', 'Human work change', 'Correction cost change']) {
    const input = number(`${label} (%)`);
    expect(input.min).toBe('-100');
    expect(input.max).toBe('100');
    fireEvent.change(input, { target: { value: '-12.5' } });
    const slider = results().getByRole<HTMLInputElement>('slider', { name: label });
    expect(slider.value).toBe('-12.5');
    fireEvent.change(slider, { target: { value: '25' } });
    expect(input.value).toBe('25');
    fireEvent.blur(input);
  }
  edit('Hypothetical accepted tasks', '29');
  expect(results().getByRole<HTMLInputElement>('slider', { name: 'Hypothetical accepted tasks' }).value).toBe('29');
  mode('Per task');
  expect(number('Hypothetical acceptance (%)').value).toBe('29');
  mode('Monthly');
  expect(number('Hypothetical accepted tasks').value).toBe('29');
});

test.each(['Model cost change (%)', 'Human work change (%)', 'Correction cost change (%)'])('%s pauses only the hypothetical for blank, invalid and unfinished input, then recovers', label => {
  openCustom();
  edit('Human work change (%)', '-20');
  const input = number(label);
  for (const value of ['', '-101', '101']) {
    fireEvent.change(input, { target: { value } });
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(document.getElementById(input.getAttribute('aria-describedby')!)?.textContent).toMatch(/−100% to \+100%/);
    expect(results().queryByLabelText('Hypothetical cost per accepted task')).toBeNull();
    expect(results().getByRole('button', { name: 'Download scorecard' })).toBeTruthy();
    expect(results().getByLabelText('Cost per accepted task').textContent).toBe('$84.21');
  }
  Object.defineProperty(input, 'validity', { configurable: true, value: { badInput: true } });
  fireEvent.input(input, { target: { value: '' } });
  fireEvent.input(input, { target: { value: '' } });
  expect(results().queryByLabelText('Hypothetical cost per accepted task')).toBeNull();
  Object.defineProperty(input, 'validity', { configurable: true, value: { badInput: false } });
  fireEvent.change(input, { target: { value: '0' } });
  fireEvent.blur(input);
  expect(results().getByLabelText('Hypothetical cost per accepted task')).toBeTruthy();
  expect(input.hasAttribute('aria-invalid')).toBe(false);
});

test('hypothetical acceptance rejects invalid counts/rates and retains other settings through recovery', () => {
  openCustom();
  edit('Model cost change (%)', '100');
  edit('Human work change (%)', '-20');
  for (const value of ['', '101', '-1', '1.5']) {
    edit('Hypothetical accepted tasks', value);
    expect(results().queryByLabelText('Hypothetical cost per accepted task')).toBeNull();
    expect(number('Hypothetical accepted tasks').getAttribute('aria-invalid')).toBe('true');
  }
  edit('Hypothetical accepted tasks', '29');
  mode('Per task');
  edit('Hypothetical acceptance (%)', '29.5');
  expect(results().getByLabelText('Hypothetical cost per accepted task').textContent).toBe('$244.07');
  mode('Monthly');
  expect(number('Hypothetical acceptance (%)').value).toBe('29.5');
  expect(results().getByText('Expected accepted tasks/month: 29.5 (calculated from the rate).')).toBeTruthy();
  edit('Hypothetical acceptance (%)', '101');
  expect(results().queryByLabelText('Hypothetical cost per accepted task')).toBeNull();
  edit('Hypothetical acceptance (%)', '95');
  expect(results().getByLabelText('Hypothetical monthly cost').textContent).toBe('$7,200.00');
  fireEvent.blur(number('Hypothetical acceptance (%)'));
});

test('retyping a projected acceptance restores actual-count authority during a single keyboard edit', () => {
  openCustom();
  edit('Hypothetical accepted tasks', '29');
  mode('Per task');
  const input = number('Hypothetical acceptance (%)');
  fireEvent.focus(input);
  fireEvent.input(input, { target: { value: '' }, inputType: 'deleteContentBackward' });
  expect(results().queryByLabelText('Hypothetical cost per accepted task')).toBeNull();
  fireEvent.input(input, { target: { value: '2' }, inputType: 'insertText', data: '2' });
  fireEvent.input(input, { target: { value: '29' }, inputType: 'insertText', data: '9' });
  fireEvent.blur(input);
  mode('Monthly');
  expect(number('Hypothetical accepted tasks').value).toBe('29');
  expect(results().queryByText(/Expected accepted tasks\/month:/)).toBeNull();
});

test('custom comparison inherits the selected human-work preset', () => {
  openCustom();
  fireEvent.click(results().getByRole('button', { name: 'Human work −20%' }));
  fireEvent.click(results().getByRole('button', { name: 'Custom comparison' }));
  expect(number('Human work change (%)').value).toBe('-20');
  expect(number('Model cost change (%)').value).toBe('0');
  expect(results().getByLabelText('Hypothetical monthly cost').textContent).toBe('$7,000.00');
});

test('unfinished hypothetical counts stay unresolved across views and a complete replacement commits a new rate', () => {
  openCustom();
  const count = number('Hypothetical accepted tasks');
  Object.defineProperty(count, 'validity', { configurable: true, value: { badInput: true } });
  fireEvent.input(count, { target: { value: '' } });
  expect(count.getAttribute('aria-invalid')).toBe('true');
  mode('Per task');
  const rate = number('Hypothetical acceptance (%)');
  expect(rate.value).toBe('');
  fireEvent.focus(rate);
  fireEvent.input(rate, { target: { value: '2' }, inputType: 'insertText', data: '2' });
  fireEvent.input(rate, { target: { value: '33.3' }, inputType: 'insertReplacementText', data: '33.3' });
  fireEvent.blur(rate);
  mode('Monthly');
  expect(number('Hypothetical acceptance (%)').value).toBe('33.3');
  expect(results().getByText('Expected accepted tasks/month: 33.3 (calculated from the rate).')).toBeTruthy();
  expect(results().getByLabelText('Cost per accepted task').textContent).toBe('$84.21');
});
