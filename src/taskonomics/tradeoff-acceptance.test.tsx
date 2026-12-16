// @vitest-environment jsdom
import { createElement } from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import App from './App';

afterEach(cleanup);

function selectMode(mode: 'Per task' | 'Monthly') {
  fireEvent.click(screen.getByRole('radio', { name: mode }));
}

function renderMonthly() {
  render(createElement(App));
  selectMode('Monthly');
}

function results() {
  return within(screen.getByRole('region', { name: 'Results' }));
}

function costGroup(name: string) {
  return within(screen.getByRole('group', { name }));
}

test('custom correction costs survive view changes and acceptance pause without editing the report', () => {
  renderMonthly();
  fireEvent.click(results().getByText('What if?', { selector: 'summary' }));
  fireEvent.click(results().getByRole('button', { name: 'Model cost −50%' }));
  fireEvent.click(results().getByRole('button', { name: 'Custom comparison' }));
  fireEvent.change(results().getByRole('slider', { name: 'Correction cost change' }), { target: { value: '10' } });
  expect(results().getByLabelText('Hypothetical monthly cost').textContent).toBe('$8,100.00');
  expect(results().getByLabelText('Hypothetical cost per accepted task').textContent).toBe('$85.26');
  expect(results().getByLabelText('Monthly cost').textContent).toBe('$8,000.00');
  selectMode('Per task');
  expect(results().getByLabelText('Hypothetical cost per accepted task').textContent).toBe('$85.26');
  fireEvent.change(screen.getByRole('spinbutton', { name: 'Acceptance (%)' }), { target: { value: '' } });
  expect(results().getByRole('slider', { name: 'Correction cost change' }).matches(':disabled')).toBe(true);
  expect(results().queryByLabelText('Hypothetical cost per accepted task')).toBeNull();
  fireEvent.change(screen.getByRole('spinbutton', { name: 'Acceptance (%)' }), { target: { value: '95' } });
  expect((results().getByRole('slider', { name: 'Correction cost change' }) as HTMLInputElement).value).toBe('10');
  expect(results().getByLabelText('Hypothetical cost per accepted task').textContent).toBe('$85.26');
  selectMode('Monthly');
  fireEvent.click(costGroup('Corrections & fallback').getByRole('button', { name: 'Show details' }));
  expect((costGroup('Corrections & fallback').getByRole('spinbutton', { name: 'Corrections per month' }) as HTMLInputElement).value).toBe('20');
  expect(results().getByLabelText('Cost per accepted task').textContent).toBe('$84.21');
  expect(results().getByLabelText('Manual labor baseline per accepted task').textContent).toBe('$400.00');
});

test('the result offers free-model, custom comparison, and scorecard actions', () => {
  renderMonthly();
  fireEvent.click(screen.getByText('What if?', { selector: 'summary' }));
  expect.soft(screen.queryByRole('button', { name: 'Make the model free' })).not.toBeNull();
  expect.soft(screen.queryByRole('button', { name: 'Custom comparison' })).not.toBeNull();
  expect.soft(screen.queryByRole('button', { name: 'Download scorecard' })).not.toBeNull();
});

test('free-model and custom comparisons preserve the original estimate', () => {
  renderMonthly();
  fireEvent.click(results().getByText('What if?', { selector: 'summary' }));

  fireEvent.click(results().getByRole('button', { name: 'Make the model free' }));
  expect(results().getByLabelText('Hypothetical monthly cost').textContent?.trim()).toBe('$7,800.00');
  expect(results().getByLabelText('Hypothetical cost per accepted task').textContent?.trim()).toBe('$82.11');
  expect(results().getByLabelText('Cost per accepted task').textContent?.trim()).toBe('$84.21');
  expect(results().getByLabelText('Monthly cost').textContent?.trim()).toBe('$8,000.00');

  fireEvent.click(results().getByRole('button', { name: 'Custom comparison' }));
  const reduction = results().getByRole('slider', { name: 'Model cost change' }) as HTMLInputElement;
  const hypotheticalAccepted = results().getByRole('slider', { name: 'Hypothetical accepted tasks' }) as HTMLInputElement;
  expect(reduction.value).toBe('-100');
  expect(hypotheticalAccepted.value).toBe('95');

  fireEvent.change(reduction, { target: { value: '-50' } });
  expect(results().getByLabelText('Hypothetical monthly cost').textContent?.trim()).toBe('$7,900.00');
  expect(results().getByLabelText('Hypothetical cost per accepted task').textContent?.trim()).toBe('$83.16');
  fireEvent.change(hypotheticalAccepted, { target: { value: '93' } });
  expect(results().getByLabelText('Hypothetical monthly cost').textContent?.trim()).toBe('$7,900.00');
  expect(results().getByLabelText('Hypothetical cost per accepted task').textContent?.trim()).toBe('$84.95');
  fireEvent.click(results().getByRole('button', { name: 'Custom comparison' }));
  expect((results().getByRole('slider', { name: 'Model cost change' }) as HTMLInputElement).value).toBe('-50');
  expect((results().getByRole('slider', { name: 'Hypothetical accepted tasks' }) as HTMLInputElement).value).toBe('93');
  expect(results().getByLabelText('Monthly cost').textContent?.trim()).toBe('$8,000.00');
  expect(results().getByLabelText('Cost per accepted task').textContent?.trim()).toBe('$84.21');
  expect((screen.getByRole('spinbutton', { name: /^Accepted tasks per month(?:\s*\(A\))?$/i }) as HTMLInputElement).value).toBe('95');

  fireEvent.change(hypotheticalAccepted, { target: { value: '0' } });
  expect(results().getByLabelText('Hypothetical monthly cost').textContent?.trim()).toBe('$7,900.00');
  expect(results().getByLabelText('Hypothetical cost per accepted task').textContent?.trim()).toBe('—');
});

test('custom entry starts from model presets but starts at actual model cost from Original or human work', () => {
  renderMonthly();
  fireEvent.click(results().getByText('What if?', { selector: 'summary' }));

  fireEvent.click(results().getByRole('button', { name: 'Model cost −50%' }));
  fireEvent.click(results().getByRole('button', { name: 'Custom comparison' }));
  expect((results().getByRole('slider', { name: 'Model cost change' }) as HTMLInputElement).value).toBe('-50');
  expect((results().getByRole('slider', { name: 'Hypothetical accepted tasks' }) as HTMLInputElement).value).toBe('95');

  fireEvent.click(results().getByRole('button', { name: 'Human work −20%' }));
  fireEvent.click(results().getByRole('button', { name: 'Custom comparison' }));
  expect((results().getByRole('slider', { name: 'Model cost change' }) as HTMLInputElement).value).toBe('0');
  expect((results().getByRole('slider', { name: 'Hypothetical accepted tasks' }) as HTMLInputElement).value).toBe('95');

  fireEvent.click(results().getByRole('button', { name: 'Original' }));
  fireEvent.click(results().getByRole('button', { name: 'Custom comparison' }));
  expect((results().getByRole('slider', { name: 'Model cost change' }) as HTMLInputElement).value).toBe('0');
  expect((results().getByRole('slider', { name: 'Hypothetical accepted tasks' }) as HTMLInputElement).value).toBe('95');
});

test('custom model price uses the active detailed amount and then honors exclusion', () => {
  renderMonthly();
  fireEvent.click(results().getByText('What if?', { selector: 'summary' }));
  const model = within(screen.getByRole('group', { name: /^AI model usage$/i }));
  fireEvent.click(model.getByRole('button', { name: 'Show details' }));
  fireEvent.change(model.getByRole('spinbutton', { name: 'Calls per task' }), { target: { value: '50' } });
  expect(results().getByLabelText('Monthly cost').textContent?.trim()).toBe('$8,200.00');
  expect(model.getByLabelText('Cost per month').textContent?.trim()).toBe('$400.00');

  fireEvent.click(results().getByRole('button', { name: 'Custom comparison' }));
  const reduction = results().getByRole('slider', { name: 'Model cost change' });
  fireEvent.change(reduction, { target: { value: '-50' } });
  expect(results().getByLabelText('Hypothetical monthly cost').textContent?.trim()).toBe('$8,000.00');
  expect(results().getByLabelText('Hypothetical cost per accepted task').textContent?.trim()).toBe('$84.21');

  fireEvent.click(model.getByRole('checkbox', { name: /doesn.t apply/i }));
  expect(results().getByLabelText('Monthly cost').textContent?.trim()).toBe('$7,800.00');
  expect(results().getByLabelText('Hypothetical monthly cost').textContent?.trim()).toBe('$7,800.00');
  expect(results().getByLabelText('Hypothetical cost per accepted task').textContent?.trim()).toBe('$82.11');
  expect((model.getByRole('spinbutton', { name: 'Calls per task' }) as HTMLInputElement).value).toBe('50');
});

test('changing the real work population resets only a custom comparison to Original', () => {
  renderMonthly();
  fireEvent.click(results().getByText('What if?', { selector: 'summary' }));
  fireEvent.click(results().getByRole('button', { name: 'Custom comparison' }));
  fireEvent.change(results().getByRole('slider', { name: 'Model cost change' }), { target: { value: '-50' } });
  fireEvent.change(results().getByRole('slider', { name: 'Hypothetical accepted tasks' }), { target: { value: '93' } });
  expect(results().getByLabelText('Hypothetical cost per accepted task').textContent?.trim()).toBe('$84.95');

  fireEvent.change(screen.getByRole('spinbutton', { name: /^Tasks per month(?:\s*\(N\))?$/i }), { target: { value: '99' } });
  expect(results().getByRole('button', { name: 'Original' }).getAttribute('aria-pressed')).toBe('true');
  expect(results().queryByRole('slider', { name: 'Model cost change' })).toBeNull();
  expect(results().queryByLabelText('Hypothetical cost per accepted task')).toBeNull();
  expect(results().getByLabelText('Monthly cost').textContent?.trim()).toBe('$7,995.50');

  fireEvent.change(screen.getByRole('spinbutton', { name: /^Tasks per month(?:\s*\(N\))?$/i }), { target: { value: '90' } });
  expect(results().queryByText('What if?', { selector: 'summary' })).toBeNull();
  fireEvent.change(screen.getByRole('spinbutton', { name: 'Accepted tasks per month' }), { target: { value: '90' } });
  expect(results().getByText('What if?', { selector: 'summary' }).closest('details')?.open).toBe(false);
});

test.each([
  ['Per task', 'Acceptance (%)', 'Hypothetical acceptance (%)'],
  ['Monthly', 'Accepted tasks per month', 'Hypothetical accepted tasks'],
] as const)('an open %s comparison keeps its settings through an empty or unfinished acceptance edit', (mode, input, scenarioInput) => {
  render(createElement(App));
  selectMode(mode);
  fireEvent.click(results().getByText('What if?', { selector: 'summary' }));
  fireEvent.click(results().getByRole('button', { name: 'Custom comparison' }));
  const summary = () => results().getByText('What if?', { selector: 'summary' }).closest('details');
  const reduction = results().getByRole<HTMLInputElement>('slider', { name: 'Model cost change' });
  const hypotheticalAcceptance = results().getByRole<HTMLInputElement>('slider', { name: scenarioInput });
  const acceptance = screen.getByRole('spinbutton', { name: input });
  fireEvent.change(reduction, { target: { value: '-70' } });
  fireEvent.change(hypotheticalAcceptance, { target: { value: '93' } });

  fireEvent.focus(acceptance);
  fireEvent.change(acceptance, { target: { value: '' } });
  expect(summary()?.open).toBe(true);
  expect(results().getByRole('button', { name: 'Custom comparison' }).getAttribute('aria-pressed')).toBe('true');
  expect(reduction.value).toBe('-70');
  expect(hypotheticalAcceptance.value).toBe('93');
  expect(reduction.matches(':disabled')).toBe(true);
  expect(results().queryByLabelText('Hypothetical cost per accepted task')).toBeNull();
  expect(results().queryByRole('button', { name: 'Copy estimate' })).toBeNull();
  fireEvent.blur(acceptance);
  expect(summary()?.open).toBe(true);

  fireEvent.focus(acceptance);
  fireEvent.change(acceptance, { target: { value: '0' } });
  expect(summary()?.open).toBe(true);
  expect(hypotheticalAcceptance.value).toBe('93');
  expect(results().queryByLabelText('Hypothetical cost per accepted task')).toBeNull();
  fireEvent.change(acceptance, { target: { value: '95' } });
  fireEvent.blur(acceptance);
  expect(summary()?.open).toBe(true);
  expect(reduction.matches(':disabled')).toBe(false);
  expect(reduction.value).toBe('-70');
  expect(hypotheticalAcceptance.value).toBe('93');
  expect(results().getByLabelText('Hypothetical cost per accepted task').textContent?.trim()).toBe('$84.52');

  fireEvent.change(acceptance, { target: { value: '101' } });
  expect(summary()?.open).toBe(true);
  expect(hypotheticalAcceptance.value).toBe('93');
  expect(reduction.matches(':disabled')).toBe(true);
  expect(results().queryByLabelText('Hypothetical cost per accepted task')).toBeNull();
  fireEvent.change(acceptance, { target: { value: '95' } });
  expect(results().getByLabelText('Hypothetical cost per accepted task').textContent?.trim()).toBe('$84.52');

  fireEvent.focus(acceptance);
  fireEvent.change(acceptance, { target: { value: '0' } });
  fireEvent.blur(acceptance);
  expect(summary()?.open).toBe(true);
  expect(results().queryByLabelText('Hypothetical cost per accepted task')).toBeNull();
  expect(results().getByRole('button', { name: 'Download scorecard' })).toBeTruthy();
});

test('free-model removal retains small other task costs under a dominant model amount', () => {
  renderMonthly();
  selectMode('Per task');
  const costs = [
    'AI model usage',
    'Finding information',
    'Infrastructure',
    'Automated checks',
    'Human work',
    'Corrections & fallback',
    'Downstream consequences',
    'Additional costs',
  ];
  costs.forEach((category, index) => {
    const amount = index === 0 ? '1e30' : index === 7 ? '0' : '1';
    const field = costGroup(category).getByRole('spinbutton', { name: 'Cost per task' });
    fireEvent.change(field, { target: { value: amount } });
  });
  fireEvent.click(results().getByText('What if?', { selector: 'summary' }));
  fireEvent.click(results().getByRole('button', { name: 'Make the model free' }));
  expect(results().getByLabelText('Hypothetical cost per task').textContent?.trim()).toBe('$6.00');
  expect(results().getByLabelText('Hypothetical cost per accepted task').textContent?.trim()).toBe('$6.32');
});

test('closing, starting blank, and restoring the example clear the comparison', () => {
  renderMonthly();
  fireEvent.click(results().getByText('What if?', { selector: 'summary' }));
  fireEvent.click(results().getByRole('button', { name: 'Custom comparison' }));
  fireEvent.change(results().getByRole('slider', { name: 'Model cost change' }), { target: { value: '-50' } });
  fireEvent.click(results().getByText('What if?', { selector: 'summary' }));
  fireEvent.click(results().getByText('What if?', { selector: 'summary' }));
  expect(results().getByRole('button', { name: 'Original' }).getAttribute('aria-pressed')).toBe('true');
  expect(results().queryByRole('slider', { name: 'Model cost change' })).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: 'Start blank' }));
  expect(screen.queryByRole('button', { name: 'Make the model free' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Restore example' }));
  expect(results().getByText('What if?', { selector: 'summary' }).closest('details')?.hasAttribute('open')).toBe(false);
  fireEvent.click(results().getByText('What if?', { selector: 'summary' }));
  expect(results().getByRole('button', { name: 'Original' }).getAttribute('aria-pressed')).toBe('true');
  expect(results().queryByRole('slider', { name: 'Model cost change' })).toBeNull();
});

test('a complete estimate with zero accepted tasks still offers the scorecard', () => {
  renderMonthly();
  fireEvent.change(screen.getByRole('spinbutton', { name: /^Accepted tasks per month(?:\s*\(A\))?$/i }), { target: { value: '0' } });
  expect(results().getByLabelText('Cost per accepted task').textContent?.trim()).toBe('—');
  expect(results().getByRole('button', { name: 'Download scorecard' })).toBeTruthy();
  expect(results().queryByText('What if?', { selector: 'summary' })).toBeNull();
});
