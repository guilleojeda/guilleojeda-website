// @vitest-environment jsdom
import { createElement } from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import App from './App';

afterEach(cleanup);

const services = [
  { name: 'Finding information', perItem: 'Requests per task', average: '10', price: '0.05', quantity: '1000', amount: '$100.00', charges: 2, bill: '50', subtotal: '$7,900.00', doubled: '$150.00', doubledTotal: '$8,450.00', doubledCvo: '$88.95' },
  { name: 'Infrastructure', perItem: 'Actions per task', average: '10', price: '0.1', quantity: '1000', amount: '$500.00', charges: 2, bill: '400', subtotal: '$7,500.00', doubled: '$600.00', doubledTotal: '$8,450.00', doubledCvo: '$88.95' },
  { name: 'Automated checks', perItem: 'Checks per task', average: '50', price: '0.02', quantity: '5000', amount: '$100.00', charges: 1, bill: null, subtotal: '$7,900.00', doubled: '$200.00', doubledTotal: '$8,450.00', doubledCvo: '$88.95' },
] as const;
type Service = typeof services[number];
const allCategories = ['AI model usage', ...services.map(service => service.name), 'Human work', 'Corrections & fallback', 'Downstream consequences', 'Additional costs'];
const calculateName = /^Show details$/i;

function selectMode(mode: 'Per task' | 'Monthly') {
  fireEvent.click(screen.getByRole('radio', { name: mode }));
}

function renderMonthly() {
  render(createElement(App));
  selectMode('Monthly');
}

function group(service: Service) {
  return within(screen.getByRole('group', { name: service.name }));
}

function charge(service: Service, index = 1) {
  return within(group(service).getByRole('group', { name: new RegExp('^Charge ' + index + '$', 'i') }));
}

function field(service: Service, label: string, index = 1) {
  const current = charge(service, index);
  if (label === service.perItem) basis(service, 'Per task', index);
  else if (label === 'Billable quantity') basis(service, 'Monthly total', index);
  else if (label === 'Bill amount') basis(service, 'Allocated bill', index);
  if (label === 'Workflow share (%)') {
    const allocation = current.getByText('Allocate a shared cost', { selector: 'summary' });
    if (!allocation.closest('details')?.open) fireEvent.click(allocation);
  }
  const name = label === 'Billable quantity' ? /^Billable quantity(?: per month)?$/i
    : label === 'Bill amount' ? /^Bill amount(?: per month)?$/i
      : label === 'Workflow share (%)' ? /^(?:Workflow share|Share attributable to this workload) \(%\)$/i
        : label;
  return current.getByRole('spinbutton', { name }) as HTMLInputElement;
}

function enter(service: Service, label: string, value: string, index = 1) {
  const control = field(service, label, index);
  fireEvent.change(control, { target: { value } });
  return control;
}

function choose(service: Service, label: string, option: string, index = 1) {
  const control = charge(service, index).getByRole('combobox', { name: label });
  const selected = within(control).getByRole('option', { name: option }) as HTMLOptionElement;
  fireEvent.change(control, { target: { value: selected.value } });
}

function basis(service: Service, option: string, index = 1) {
  const selected = option === 'Total billable usage' ? 'Monthly total' : option;
  choose(service, 'Usage basis', selected, index);
}

function open(service: Service) {
  const controls = group(service);
  const toggle = controls.queryByRole('button', { name: /^(?:Show details|Monthly details)$/i });
  if (toggle) fireEvent.click(toggle);
  const addItems = controls.queryByRole('button', { name: 'Add items' });
  if (addItems) fireEvent.click(addItems);
}

function singleCharge(service: Service) {
  renderMonthly();
  open(service);
  const known = group(service).queryByRole('group', { name: /^Known cost 1$/i });
  if (known) fireEvent.click(within(known).getByRole('button', { name: 'Remove item' }));
}

function money(label: string) {
  return within(screen.getByRole('region', { name: 'Results' })).getByLabelText(label, { exact: true }).textContent?.trim();
}

function amount(service: Service) {
  return group(service).getByLabelText('Cost per month', { exact: true }).textContent?.trim();
}

function expectExample() {
  expect(money('Monthly cost')).toBe('$8,000.00');
  expect(money('Cost per accepted task')).toBe('$84.21');
  expect(money('Manual labor baseline per accepted task')).toBe('$400.00');
}

function expectUnresolved(service: Service, subtotal: string = service.subtotal) {
  expect(amount(service)).not.toMatch(/\d|NaN|Infinity/);
  expect(money('Known subtotal')).toBe(subtotal);
  expect(within(screen.getByRole('region', { name: 'Results' })).queryByLabelText('Monthly cost')).toBeNull();
  expect(money('Cost per accepted task')).not.toMatch(/\d|NaN|Infinity/);
}

function expectAttachedError(control: HTMLInputElement) {
  expect(control.getAttribute('aria-invalid')).toBe('true');
  const alerts = (control.getAttribute('aria-describedby')?.split(/\s+/) ?? [])
    .map(id => document.getElementById(id)).filter(element => element?.getAttribute('role') === 'alert');
  expect(alerts).toHaveLength(1);
  expect(alerts[0]?.textContent?.trim()).toBeTruthy();
}

function expectFieldHint(control: HTMLInputElement, hint: string) {
  const ids = control.getAttribute('aria-describedby')?.split(/\s+/) ?? [];
  expect(ids).toContain(`${control.id}-hint`);
  expect(document.getElementById(`${control.id}-hint`)?.textContent).toBe(hint);
}

function setCount(label: string, value: string) {
  fireEvent.change(screen.getByRole('spinbutton', { name: label }), { target: { value } });
}

function zeroOthers(service: Service) {
  selectMode('Per task');
  for (const name of allCategories.filter(name => name !== service.name)) {
    fireEvent.change(within(screen.getByRole('group', { name })).getByRole('spinbutton', { name: 'Cost per task' }), { target: { value: '0' } });
  }
  selectMode('Monthly');
}

function bill(service: Service, value = '200', share = '12.5', index = 1) {
  basis(service, 'Allocated bill', index);
  enter(service, 'Bill amount', value, index);
  enter(service, 'Workflow share (%)', share, index);
}

function usage(service: Service, quantity: string, price: string, index = 1) {
  basis(service, 'Total billable usage', index);
  const totalQuantity = field(service, 'Billable quantity', index);
  // A basis selector is a lossless projection. If the monthly projection is
  // already the desired value, make a real edit first so this fixture authors
  // a monthly total instead of leaving the original per-task source active.
  if (totalQuantity.value === quantity) {
    enter(service, 'Billable quantity', String(Number(quantity) + 1), index);
  }
  enter(service, 'Billable quantity', quantity, index);
  enter(service, 'Unit price', price, index);
}

test.each(services)('$name exposes the report usage inputs without changing its estimate', service => {
  renderMonthly();
  open(service);
  expect(field(service, service.perItem).value).toBe(service.average);
  expect(Number(field(service, 'Unit price').value)).toBe(Number(service.price));
  if (service.name === 'Automated checks') expect(field(service, 'Billable units per check').value).toBe('1');
  if (service.bill !== null) {
    const known = within(group(service).getByRole('group', { name: 'Known cost 1' }));
    expect((known.getByRole('combobox', { name: 'Cost basis' }) as HTMLSelectElement).value).toBe('month');
    expect((known.getByRole('spinbutton', { name: 'Cost per month' }) as HTMLInputElement).value).toBe(service.bill);
    const allocation = known.getByText('Allocate a shared cost', { selector: 'summary' });
    fireEvent.click(allocation);
    expect((known.getByRole('spinbutton', { name: 'Share attributable to this workload (%)' }) as HTMLInputElement).value).toBe('100');
  }
  expect(amount(service)).toBe(service.amount);
  expectExample();
  expect(screen.queryByText(/illustrative example/i)).toBeNull();
  expect(group(service).getByRole('button', { name: /^Hide details$/i })).toBeTruthy();
});

test.each(services)('$name keeps its usage formula active through collapse and task-count changes', service => {
  renderMonthly();
  open(service);
  fireEvent.click(group(service).getByRole('button', { name: /^Hide details$/i }));
  setCount('Tasks per month', '200');
  expect(amount(service)).toBe(service.doubled);
  expect(money('Monthly cost')).toBe(service.doubledTotal);
  expect(money('Cost per accepted task')).toBe(service.doubledCvo);
  fireEvent.click(group(service).getByRole('button', { name: /^Show details$/i }));
  enter(service, service.perItem, '-1');
  basis(service, 'Total billable usage');
  expect(amount(service)).toBe('—');
  setCount('Tasks per month', '');
  expect(within(screen.getByRole('region', { name: 'Results' })).queryByLabelText('Monthly cost')).toBeNull();
  expect(money('Cost per accepted task')).not.toMatch(/\d|NaN|Infinity/);
  setCount('Tasks per month', '-1');
  basis(service, 'Per task');
  expect(field(service, service.perItem).value).toBe('-1');
  expect(amount(service)).toBe('—');
  expect(money('Cost per accepted task')).not.toMatch(/\d|NaN|Infinity/);
  setCount('Tasks per month', '100');
  enter(service, service.perItem, service.average);
  expectExample();
});

test.each(services)('$name combines separate resource quantities and allocated bills, normalizing prices once', service => {
  singleCharge(service);
  zeroOthers(service);
  choose(service, 'Price unit', 'per 1K units');
  expectFieldHint(
    field(service, 'Unit price'),
    'Calculated from the saved price per unit. Editing uses per 1K units.',
  );
  usage(service, '1000', '3');
  expect(amount(service)).toBe('$3.00');
  fireEvent.click(group(service).getByRole('button', { name: /^Add charge$/i }));
  expect(money('Cost per accepted task')).not.toMatch(/\d|NaN|Infinity/);
  usage(service, '100.5', '0.2', 2);
  expect(amount(service)).toBe('$23.10');
  fireEvent.click(group(service).getByRole('button', { name: /^Add charge$/i }));
  bill(service, '200', '12.5', 3);
  expect(amount(service)).toBe('$48.10');
  expect(money('Monthly cost')).toBe('$48.10');
  expect(money('Cost per accepted task')).toBe('$0.51');
  choose(service, 'Price unit', 'per 1M units');
  enter(service, 'Unit price', '3000');
  expect(amount(service)).toBe('$48.10');
  setCount('Tasks per month', '');
  expect(money('Monthly cost')).toBe('$48.10');
  setCount('Tasks per month', '100');
  setCount('Accepted tasks per month', '0');
  expect(money('Monthly cost')).toBe('$48.10');
  expect(money('Cost per accepted task')).toBe('—');
  expect(screen.getByRole('region', { name: 'Results' }).textContent).toContain('No accepted tasks');
});

test('checking services multiply by billable units per check and include checks on unsuccessful work', () => {
  const service = services[2];
  singleCharge(service);
  enter(service, 'Billable units per check', '2.5');
  choose(service, 'Price unit', 'per 1K units');
  enter(service, 'Unit price', '20');
  expect(amount(service)).toBe('$250.00');
  expect(money('Monthly cost')).toBe('$8,150.00');
  expect(money('Cost per accepted task')).toBe('$85.79');
  setCount('Accepted tasks per month', '50');
  expect(amount(service)).toBe('$250.00');
  expect(money('Cost per accepted task')).toBe('$163.00');
  enter(service, 'Billable units per check', '-1');
  basis(service, 'Total billable usage');
  enter(service, 'Billable quantity', '5001');
  enter(service, 'Billable quantity', '5000');
  expect(amount(service)).toBe('$100.00');
  basis(service, 'Per task');
  expect(amount(service)).toBe('$100.00');
  enter(service, 'Billable units per check', '2.5');
  expect(amount(service)).toBe('$100.00');
});

test('editing the check factor keeps measured monthly usage authoritative through later volume changes', () => {
  const service = services[2];
  singleCharge(service);
  basis(service, 'Monthly total');
  enter(service, 'Billable quantity', '6000');
  enter(service, 'Unit price', '0.02');
  expect(amount(service)).toBe('$120.00');

  basis(service, 'Per task');
  const projectedChecks = field(service, 'Checks per task');
  expect(projectedChecks.value).toBe('60');
  expectFieldHint(
    projectedChecks,
    'Calculated from monthly measured billable units and billable units per check. Editing this quantity uses the per-task basis.',
  );
  const unitsPerCheck = field(service, 'Billable units per check');
  fireEvent.focus(unitsPerCheck);
  fireEvent.change(unitsPerCheck, { target: { value: '2' } });
  expect(projectedChecks.value).toBe('30');
  expectFieldHint(
    projectedChecks,
    'Calculated from monthly measured billable units and billable units per check. Editing this quantity uses the per-task basis.',
  );
  fireEvent.blur(unitsPerCheck);
  expect(projectedChecks.value).toBe('30');
  expect(amount(service)).toBe('$120.00');

  basis(service, 'Monthly total');
  expect(field(service, 'Billable quantity').value).toBe('6000');
  expect(amount(service)).toBe('$120.00');
  setCount('Tasks per month', '200');
  basis(service, 'Per task');
  expect(field(service, 'Checks per task').value).toBe('15');
  expect(amount(service)).toBe('$120.00');
});

test.each(['blank', 'negative', 'zero', 'native unfinished'])('%s billable-unit factor explains an unresolved check projection without invalidating measured monthly cost', state => {
  const service = services[2];
  singleCharge(service);
  basis(service, 'Monthly total');
  enter(service, 'Billable quantity', '6000');
  enter(service, 'Unit price', '0.02');
  basis(service, 'Per task');

  const factor = field(service, 'Billable units per check');
  let validity: { badInput: boolean } | undefined;
  if (state === 'negative') {
    fireEvent.change(factor, { target: { value: '-1' } });
  } else if (state === 'zero') {
    fireEvent.change(factor, { target: { value: '0' } });
  } else if (state === 'native unfinished') {
    validity = { badInput: true };
    Object.defineProperty(factor, 'validity', { configurable: true, value: validity });
    fireEvent.input(factor, { target: { value: '' } });
  } else {
    fireEvent.change(factor, { target: { value: '' } });
  }

  const checks = field(service, 'Checks per task');
  expect(checks.value).toBe('');
  expectFieldHint(
    checks,
    'Enter positive billable units per check to calculate checks per task. Monthly cost still uses measured usage.',
  );
  expectFieldHint(
    factor,
    'This factor calculates checks per task from monthly measured usage. It does not change monthly cost.',
  );

  if (state === 'native unfinished') {
    fireEvent.blur(factor);
    expect(factor.validity.badInput).toBe(true);
    if (validity) validity.badInput = false;
  } else {
    fireEvent.blur(factor);
  }
  expectAttachedError(factor);
  expect(amount(service)).toBe('$120.00');
  expect(checks.value).toBe('');

  if (state === 'native unfinished') {
    fireEvent.input(factor, { target: { value: '2' } });
  } else {
    fireEvent.change(factor, { target: { value: '2' } });
  }
  expect(factor.getAttribute('aria-invalid')).not.toBe('true');
  expect(checks.value).toBe('30');
  expect(amount(service)).toBe('$120.00');
});

test('zero billable units per check remains valid for authored per-task usage', () => {
  const service = services[2];
  singleCharge(service);
  const factor = field(service, 'Billable units per check');
  fireEvent.change(factor, { target: { value: '0' } });
  fireEvent.blur(factor);
  expect(factor.getAttribute('aria-invalid')).not.toBe('true');
  expect(amount(service)).toBe('$0.00');
});

test('an invalid per-task check factor has a recovery message beside its monthly projection', () => {
  const service = services[2];
  singleCharge(service);
  const factor = enter(service, 'Billable units per check', '-1');
  fireEvent.blur(factor);
  expectAttachedError(factor);
  basis(service, 'Monthly total');
  const monthlyQuantity = field(service, 'Billable quantity');
  expect(monthlyQuantity.value).toBe('');
  expectAttachedError(monthlyQuantity);
  expect(group(service).getByRole('alert').textContent)
    .toBe('Correct billable units per check under Per task, or enter measured monthly usage here.');
  expect(amount(service)).toBe('—');
  basis(service, 'Per task');
  enter(service, 'Billable units per check', '2');
  basis(service, 'Monthly total');
  expect(monthlyQuantity.getAttribute('aria-invalid')).not.toBe('true');
  expect(monthlyQuantity.value).toBe('10000');
  expect(amount(service)).toBe('$200.00');
});

test('added charges in different categories have their own price labels and projected units', () => {
  const retrieval = services[0];
  const infrastructure = services[1];
  renderMonthly();
  for (const service of [retrieval, infrastructure]) {
    open(service);
    fireEvent.click(group(service).getByRole('button', { name: 'Add charge' }));
    enter(service, 'Unit price', '1', 2);
  }

  choose(retrieval, 'Price unit', 'per 1K units', 2);
  choose(infrastructure, 'Price unit', 'per 1M units', 2);
  const retrievalPrice = field(retrieval, 'Unit price', 2);
  const infrastructurePrice = field(infrastructure, 'Unit price', 2);
  expect(retrievalPrice.value).toBe('1000');
  expect(infrastructurePrice.value).toBe('1000000');
  expectFieldHint(retrievalPrice, 'Calculated from the saved price per unit. Editing uses per 1K units.');
  expectFieldHint(infrastructurePrice, 'Calculated from the saved price per unit. Editing uses per 1M units.');
});

test('leaving an allocated bill restores the last authored infrastructure usage basis and drafts', () => {
  const service = services[1];
  singleCharge(service);
  const toolName = group(service).getByRole('textbox', { name: 'Tool or API name' }) as HTMLInputElement;
  fireEvent.change(toolName, { target: { value: 'Workflow API' } });
  basis(service, 'Monthly total');
  enter(service, 'Billable quantity', '2500');
  enter(service, 'Unit price', '0.1');
  enter(service, 'Workflow share (%)', '50');
  expect(amount(service)).toBe('$125.00');

  basis(service, 'Allocated bill');
  enter(service, 'Bill amount', '300');
  expect(amount(service)).toBe('$150.00');
  basis(service, 'Per task');
  expect(field(service, 'Actions per task').value).toBe('25');
  expect(amount(service)).toBe('$125.00');
  setCount('Tasks per month', '200');
  basis(service, 'Monthly total');
  expect(field(service, 'Billable quantity').value).toBe('2500');
  expect(field(service, 'Unit price').value).toBe('0.1');
  expect(field(service, 'Workflow share (%)').value).toBe('50');
  expect(toolName.value).toBe('Workflow API');
  expect(amount(service)).toBe('$125.00');
});

test('native invalid measured usage stays in its source draft while an allocated bill is active', () => {
  const service = services[1];
  singleCharge(service);
  basis(service, 'Monthly total');
  const measured = field(service, 'Billable quantity');
  enter(service, 'Billable quantity', '2500');
  enter(service, 'Unit price', '0.1');

  const validity = { badInput: true };
  Object.defineProperty(measured, 'validity', { configurable: true, value: validity });
  fireEvent.input(measured, { target: { value: '' } });
  fireEvent.blur(measured);
  expectAttachedError(measured);

  basis(service, 'Allocated bill');
  enter(service, 'Bill amount', '300');
  expect(amount(service)).toBe('$300.00');
  basis(service, 'Per task');
  expect(measured.value).toBe('');
  expect(measured.validity.badInput).toBe(true);
  basis(service, 'Monthly total');
  expect(field(service, 'Billable quantity')).toBe(measured);
  expectAttachedError(measured);
});

test('a native unfinished unit-rate buffer returns when leaving an allocated bill', () => {
  const service = services[1];
  singleCharge(service);
  basis(service, 'Monthly total');
  enter(service, 'Billable quantity', '2500');
  enter(service, 'Unit price', '0.1');
  const price = field(service, 'Unit price');
  const validity = { badInput: true };
  Object.defineProperty(price, 'validity', { configurable: true, value: validity });
  fireEvent.input(price, { target: { value: '' } });
  fireEvent.blur(price);
  expectAttachedError(price);
  expect(amount(service)).toBe('—');

  basis(service, 'Allocated bill');
  enter(service, 'Bill amount', '300');
  expect(amount(service)).toBe('$300.00');
  basis(service, 'Per task');
  expect(price.value).toBe('');
  expect(price.validity.badInput).toBe(true);
  basis(service, 'Monthly total');
  expect(field(service, 'Unit price')).toBe(price);
  expectAttachedError(price);

  validity.badInput = false;
  fireEvent.input(price, { target: { value: '0.1' } });
  expect(price.getAttribute('aria-invalid')).not.toBe('true');
  expect(amount(service)).toBe('$250.00');
});

test('a native unfinished allocation share buffer survives usage and bill source changes', () => {
  const service = services[1];
  singleCharge(service);
  basis(service, 'Monthly total');
  enter(service, 'Billable quantity', '2500');
  enter(service, 'Unit price', '0.1');
  const share = field(service, 'Workflow share (%)');
  const validity = { badInput: true };
  Object.defineProperty(share, 'validity', { configurable: true, value: validity });
  fireEvent.input(share, { target: { value: '' } });
  fireEvent.blur(share);
  expectAttachedError(share);
  expect(amount(service)).toBe('—');

  basis(service, 'Allocated bill');
  enter(service, 'Bill amount', '300');
  expect(share.validity.badInput).toBe(true);
  expect(amount(service)).toBe('—');
  basis(service, 'Per task');
  basis(service, 'Monthly total');
  expect(field(service, 'Workflow share (%)')).toBe(share);
  expect(share.validity.badInput).toBe(true);
  expectAttachedError(share);

  validity.badInput = false;
  fireEvent.input(share, { target: { value: '100' } });
  expect(share.getAttribute('aria-invalid')).not.toBe('true');
  expect(amount(service)).toBe('$250.00');
});

test('an invalid required workload takes precedence over missing per-item usage and recovers through the unknown state', () => {
  const service = services[0];
  singleCharge(service);
  enter(service, service.perItem, '');
  setCount('Tasks per month', '-1');
  fireEvent.click(group(service).getByRole('button', { name: /^Hide details$/i }));
  expectUnresolved(service, '$7,100.00');
  expect(group(service).getByText('Needs correction')).toBeTruthy();
  const workItems = screen.getByRole('spinbutton', { name: 'Tasks per month' }) as HTMLInputElement;
  fireEvent.blur(workItems);
  expectAttachedError(workItems);
  setCount('Tasks per month', '100');
  expect(group(service).getByText('Needs input')).toBeTruthy();
  fireEvent.click(group(service).getByRole('button', { name: /^Show details$/i }));
  enter(service, service.perItem, '10');
  expect(amount(service)).toBe('$50.00');
  expect(money('Monthly cost')).toBe('$7,950.00');
  expect(money('Cost per accepted task')).toBe('$83.68');
});

test.each(services)('$name validates fractional allocation shares without clamping and retains inactive usage drafts', service => {
  singleCharge(service);
  enter(service, 'Unit price', '-1');
  bill(service, '200', '12.5');
  expect(amount(service)).toBe('$25.00');
  const share = field(service, 'Workflow share (%)');
  expect(share.type).toBe('number');
  expect(share.min).toBe('0');
  expect(share.max).toBe('100');
  expect(share.step).toBe('any');
  for (const invalid of ['-1', '100.1']) {
    enter(service, 'Workflow share (%)', invalid);
    expectUnresolved(service);
    fireEvent.blur(share);
    expectAttachedError(share);
    expect(share.value).toBe(invalid);
  }
  enter(service, 'Workflow share (%)', '');
  expectUnresolved(service);
  expect(group(service).queryAllByRole('alert')).toHaveLength(0);
  enter(service, 'Workflow share (%)', '0');
  expect(amount(service)).toBe('$0.00');
  enter(service, 'Workflow share (%)', '100');
  expect(amount(service)).toBe('$200.00');
  basis(service, 'Total billable usage');
  expect(field(service, 'Unit price').value).toBe('-1');
  expectUnresolved(service);
  basis(service, 'Allocated bill');
  expect(amount(service)).toBe('$200.00');
});

test.each(services)('$name exclusion restores the detailed source and its field-local error', service => {
  singleCharge(service);
  open(service);
  bill(service, '200', '25');
  expect(amount(service)).toBe('$50.00');
  const share = enter(service, 'Workflow share (%)', '101');
  fireEvent.blur(share);
  expectAttachedError(share);
  const excluded = group(service).getByRole('checkbox', { name: /doesn.t apply/i });
  fireEvent.click(excluded);
  expect(amount(service)).toBe('$0.00');
  expect(money('Monthly cost')).toBe(service.subtotal);
  expect(group(service).queryAllByRole('alert')).toHaveLength(0);
  expect(group(service).getAllByRole('spinbutton').every(control => control.matches(':disabled'))).toBe(true);
  fireEvent.click(excluded);
  expect(field(service, 'Workflow share (%)').value).toBe('101');
  expectAttachedError(field(service, 'Workflow share (%)'));
  expect(group(service).queryAllByRole('alert')).toHaveLength(1);
  enter(service, 'Workflow share (%)', '25');
  expect(amount(service)).toBe('$50.00');
  expect(group(service).queryAllByRole('alert')).toHaveLength(0);
});

test('an added unresolved charge withholds the whole category; removing a middle charge preserves values and errors', () => {
  const service = services[1];
  singleCharge(service);
  choose(service, 'Price unit', 'per 1K units');
  usage(service, '1000', '3');
  fireEvent.click(group(service).getByRole('button', { name: /^Add charge$/i }));
  expectUnresolved(service);
  bill(service, '200', '12.5', 2);
  fireEvent.click(group(service).getByRole('button', { name: /^Add charge$/i }));
  usage(service, '100.5', '-1', 3);
  fireEvent.blur(field(service, 'Unit price', 3));
  fireEvent.click(charge(service, 2).getByRole('button', { name: /^Remove charge$/i }));
  expect(field(service, 'Billable quantity', 2).value).toBe('100.5');
  expectAttachedError(field(service, 'Unit price', 2));
  enter(service, 'Unit price', '0.2', 2);
  expect(amount(service)).toBe('$23.10');
  fireEvent.click(charge(service).getByRole('button', { name: /^Remove charge$/i }));
  expect(field(service, 'Billable quantity').value).toBe('100.5');
  expect(amount(service)).toBe('$20.10');
  const remove = charge(service).queryByRole('button', { name: /^Remove charge$/i }) as HTMLButtonElement | null;
  expect(remove === null || remove.disabled).toBe(true);
});

test('unknown inputs remain distinct from explicit zero even with a zero multiplier', () => {
  const service = services[0];
  singleCharge(service);
  usage(service, '0', '0.2');
  expect(amount(service)).toBe('$0.00');
  const price = enter(service, 'Unit price', '');
  fireEvent.blur(price);
  expectUnresolved(service);
  expect(group(service).queryAllByRole('alert')).toHaveLength(0);
  enter(service, 'Unit price', '0');
  enter(service, 'Billable quantity', '3.5');
  expect(amount(service)).toBe('$0.00');
  enter(service, 'Billable quantity', '');
  expectUnresolved(service);
  enter(service, 'Billable quantity', '3.5');
  expect(amount(service)).toBe('$0.00');
});

test.each(['Unit price', 'Billable quantity', 'Bill amount'])('an active negative %s has a field-local blur error and recovers without a stale result', label => {
  const service = services[0];
  singleCharge(service);
  if (label === 'Bill amount') bill(service, '200', '25');
  else usage(service, '250', '0.2');
  const control = enter(service, label, '-1');
  expectUnresolved(service);
  expect(control.getAttribute('aria-invalid')).not.toBe('true');
  fireEvent.blur(control);
  expectAttachedError(control);
  expect(group(service).getAllByRole('alert')).toHaveLength(1);
  enter(service, label, label === 'Bill amount' ? '200' : label === 'Unit price' ? '0.2' : '250');
  expect(group(service).queryAllByRole('alert')).toHaveLength(0);
  expect(amount(service)).toBe('$50.00');
});

test('native badInput is retained across basis changes and deliberate clearing becomes unknown', () => {
  const service = services[1];
  singleCharge(service);
  bill(service, '200', '25');
  const control = field(service, 'Bill amount');
  const validity = { badInput: true };
  Object.defineProperty(control, 'validity', { configurable: true, value: validity });
  fireEvent.input(control, { target: { value: '' } });
  fireEvent.blur(control);
  expectAttachedError(control);
  basis(service, 'Per task');
  expect(amount(service)).toBe('$25.00');
  basis(service, 'Allocated bill');
  expectAttachedError(field(service, 'Bill amount'));
  expectUnresolved(service);
  validity.badInput = false;
  fireEvent.input(control, { target: { value: '' } });
  expect(group(service).queryAllByRole('alert')).toHaveLength(0);
  expectUnresolved(service);
  fireEvent.click(group(service).getByRole('button', { name: /^Hide details$/i }));
  expect(group(service).getByText('Needs input')).toBeTruthy();
  fireEvent.click(group(service).getByRole('button', { name: /^Show details$/i }));
  enter(service, 'Bill amount', '200');
  expect(amount(service)).toBe('$50.00');
});

test.each(['per-item quantity', 'usage charge', 'charge sum'])('non-finite %s is rejected and a corrected estimate recovers', kind => {
  const service = services[1];
  singleCharge(service);
  if (kind === 'per-item quantity') enter(service, service.perItem, '1e308');
  else if (kind === 'usage charge') usage(service, '1e308', '10');
  else {
    bill(service, '1e308', '100');
    fireEvent.click(group(service).getByRole('button', { name: /^Add charge$/i }));
    bill(service, '1e308', '100', 2);
  }
  expectUnresolved(service);
  expect(group(service).getByRole('alert').textContent).toMatch(/range|too large/i);
  fireEvent.click(screen.getByRole('button', { name: /Start blank/i }));
  fireEvent.click(screen.getByRole('button', { name: /restore example/i }));
  open(service);
  expect(amount(service)).toBe('$500.00');
  expectExample();
});

test('finite allocated bills and normalized charges do not fail from avoidable intermediate overflow', () => {
  const service = services[0];
  singleCharge(service);
  bill(service, '1e308', '100');
  expect(amount(service)).toBe(new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(1e308));
  basis(service, 'Monthly total');
  choose(service, 'Price unit', 'per 1M units');
  enter(service, 'Billable quantity', '1e308');
  enter(service, 'Unit price', '10');
  expect(Number(amount(service)?.replace(/[$,]/g, '')) / 1e303).toBeCloseTo(1, 12);
  expect(group(service).queryAllByRole('alert')).toHaveLength(0);
});

test('service charges, allocated shares and CVO keep precision until formatting', () => {
  const service = services[2];
  singleCharge(service);
  zeroOthers(service);
  setCount('Tasks per month', '2');
  setCount('Accepted tasks per month', '2');
  usage(service, '1', '0.004');
  fireEvent.click(group(service).getByRole('button', { name: /^Add charge$/i }));
  bill(service, '0.004', '100', 2);
  expect(amount(service)).toBe('$0.01');
  expect(money('Monthly cost')).toBe('$0.01');
  expect(money('Cost per accepted task')).toBe('$0.004');
  fireEvent.click(charge(service, 2).getByRole('button', { name: /^Remove charge$/i }));
  bill(service, '0.0099', '100');
  expect(amount(service)).toBe('$0.01');
  expect(money('Cost per accepted task')).toBe('$0.00495');
});

test('all four detailed calculators use independent controls and respond consistently to the shared workload', () => {
  renderMonthly();
  const names = ['AI model usage', ...services.map(service => service.name)];
  const targets: string[] = [];
  const controlIds: string[] = [];
  for (const name of names) {
    const row = screen.getByRole('group', { name });
    fireEvent.click(within(row).getByRole('button', { name: calculateName }));
    const id = within(row).getByRole('button', { name: /^Hide details$/i }).getAttribute('aria-controls');
    expect(id).toBeTruthy();
    expect(row.contains(document.getElementById(id ?? ''))).toBe(true);
    targets.push(id ?? '');
    controlIds.push(...Array.from(row.querySelectorAll('input[id],select[id]'), element => element.id));
  }
  expect(new Set(targets).size).toBe(4);
  expect(new Set(controlIds).size).toBe(controlIds.length);
  expectExample();
  enter(services[0], 'Unit price', '0.1');
  expect(amount(services[0])).toBe('$150.00');
  expect(amount(services[1])).toBe('$500.00');
  expect(amount(services[2])).toBe('$100.00');
  expect(money('Monthly cost')).toBe('$8,050.00');
  enter(services[0], 'Unit price', '0.05');
  fireEvent.click(group(services[1]).getByRole('button', { name: /^Add charge$/i }));
  expectUnresolved(services[1]);
  bill(services[1], '80', '25', 2);
  expect(amount(services[1])).toBe('$520.00');
  expect(amount(services[0])).toBe('$100.00');
  expect(amount(services[2])).toBe('$100.00');
  expect(money('Monthly cost')).toBe('$8,020.00');
  fireEvent.click(charge(services[1], 2).getByRole('button', { name: /^Remove charge$/i }));
  expectExample();
  setCount('Tasks per month', '200');
  expect(money('Monthly cost')).toBe('$8,450.00');
  expect(money('Cost per accepted task')).toBe('$88.95');
  setCount('Accepted tasks per month', '50');
  expect(money('Monthly cost')).toBe('$8,450.00');
  expect(money('Cost per accepted task')).toBe('$169.00');
  for (const service of services.slice(0, 2)) {
    const excluded = group(service).getByRole('checkbox', { name: /doesn.t apply/i });
    fireEvent.click(excluded);
    fireEvent.click(excluded);
    expect(group(service).getByRole('button', { name: /^Hide details$/i })).toBeTruthy();
  }
  expect(money('Monthly cost')).toBe('$8,450.00');
  expect(money('Cost per accepted task')).toBe('$169.00');
  expect(amount(services[0])).toBe('$150.00');
  expect(amount(services[2])).toBe('$200.00');
});

test('fresh and report actions reset every service source, basis, draft and native control while retaining currency', () => {
  renderMonthly();
  fireEvent.change(screen.getByRole('combobox', { name: 'Currency' }), { target: { value: 'EUR' } });
  for (const service of services) {
    open(service);
    fireEvent.click(group(service).getByRole('button', { name: /^Add charge$/i }));
    bill(service, '200', '101');
    fireEvent.blur(field(service, 'Workflow share (%)'));
    fireEvent.click(group(service).getByRole('checkbox', { name: /doesn.t apply/i }));
  }
  fireEvent.click(screen.getByRole('button', { name: /Start blank/i }));
  selectMode('Per task');
  for (const service of services) {
    expect((group(service).getByRole('spinbutton', { name: /^Cost per task$/i }) as HTMLInputElement).value).toBe('');
    expect((group(service).getByRole('checkbox', { name: /doesn.t apply/i }) as HTMLInputElement).checked).toBe(false);
  }
  selectMode('Monthly');
  for (const service of services) {
    open(service);
    expect(field(service, service.perItem).value).toBe('');
    expect(field(service, 'Unit price').value).toBe('');
    expect(group(service).queryAllByRole('alert')).toHaveLength(0);
    expect(group(service).queryByRole('group', { name: 'Known cost 1' })).toBeNull();
    expect((group(service).getByRole('checkbox', { name: /doesn.t apply/i }) as HTMLInputElement).checked).toBe(false);
    if (service.name === 'Automated checks') expect(field(service, 'Billable units per check').value).toBe('');
    basis(service, 'Total billable usage');
    expect(field(service, 'Billable quantity').value).toBe('');
    basis(service, 'Allocated bill');
    expect(field(service, 'Bill amount').value).toBe('');
    expect(field(service, 'Workflow share (%)').value).toBe('100');
  }
  fireEvent.click(screen.getByRole('button', { name: /restore example/i }));
  selectMode('Monthly');
  for (const service of services) {
    open(service);
    expect(field(service, service.perItem).value).toBe(service.average);
    expect(group(service).queryByRole('group', { name: 'Charge 3' })).toBeNull();
    if (service.bill !== null) {
      const known = within(group(service).getByRole('group', { name: 'Known cost 1' }));
      const allocation = known.getByText('Allocate a shared cost', { selector: 'summary' });
      fireEvent.click(allocation);
      expect((known.getByRole('spinbutton', { name: 'Share attributable to this workload (%)' }) as HTMLInputElement).value).toBe('100');
    }
  }
  expect(money('Monthly cost')).toBe('€8,000.00');
  expect(money('Cost per accepted task')).toBe('€84.21');
  expect(money('Manual labor baseline per accepted task')).toBe('€400.00');
  expect(screen.queryByText(/illustrative example/i)).toBeNull();
});
