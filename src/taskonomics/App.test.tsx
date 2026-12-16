// @vitest-environment jsdom
import { createElement } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import App from './App';

afterEach(cleanup);

test.each([
  ['?mode=monthly', 'Monthly'],
  ['?mode=task', 'Per task'],
  ['?mode=unexpected', 'Per task'],
  ['', 'Per task'],
])('the initial view for %s preserves the existing report example', (query, mode) => {
  window.history.replaceState({}, '', '/' + query);
  try {
    render(createElement(App));
    expect((screen.getByRole('radio', { name: mode }) as HTMLInputElement).checked).toBe(true);
    expect(screen.getByLabelText('Cost per accepted task').textContent).toBe('$84.21');
    fireEvent.click(screen.getByRole('radio', { name: 'Per task' }));
    fireEvent.click(screen.getByRole('button', { name: 'Start blank' }));
    expect((screen.getByRole('radio', { name: 'Per task' }) as HTMLInputElement).checked).toBe(true);
    expect(screen.getByLabelText('Cost per accepted task').textContent).toBe('—');
  } finally {
    window.history.replaceState({}, '', '/');
  }
});

test('the existing methodology connects accepted tasks to CVO and retains the labor baseline', () => {
  render(createElement(App));
  fireEvent.click(screen.getByText('How this estimate works', { selector: 'summary' }));
  expect(screen.getByText(/Cost per Verified Outcome \(CVO\)/)).toBeTruthy();
  expect(screen.getByLabelText('Manual labor baseline per accepted task').textContent).toBe('$400.00');
});

test('the initialized React application identifies Taskonomics', () => {
  render(createElement(App));
  expect(screen.getByRole('heading', { level: 1, name: 'Taskonomics' })).toBeTruthy();
});

test('acceptance help is available on demand without changing the numeric label', () => {
  render(createElement(App));
  fireEvent.click(screen.getByRole('radio', { name: 'Monthly' }));
  const acceptedTasks = screen.getByRole('spinbutton', { name: 'Accepted tasks per month' });
  const help = screen.getByRole('button', { name: 'About accepted tasks' });
  const guidance = 'Count tasks that meet your quality standard, including those completed after correction or by a human fallback. A rate-based value is an expectation, not an observed count.';
  const guidanceId = help.getAttribute('aria-controls');

  expect(help.getAttribute('aria-expanded')).toBe('false');
  expect(guidanceId).toBeTruthy();
  expect(document.getElementById(guidanceId ?? '')?.textContent).toBe(guidance);
  expect(document.getElementById(guidanceId ?? '')?.hasAttribute('hidden')).toBe(true);
  expect(acceptedTasks).toBeTruthy();

  fireEvent.click(help);
  expect(help.getAttribute('aria-expanded')).toBe('true');
  expect(document.getElementById(guidanceId ?? '')?.hasAttribute('hidden')).toBe(false);
  fireEvent.click(help);
  expect(help.getAttribute('aria-expanded')).toBe('false');
  expect(document.getElementById(guidanceId ?? '')?.hasAttribute('hidden')).toBe(true);
});
