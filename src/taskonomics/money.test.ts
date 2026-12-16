import { Decimal } from './calculations';
import { expect, test } from 'vitest';
import { currencySymbol, formatMoney } from './money';

test('currency amounts retain normal precision and distinguish unknown, zero and invalid', () => {
  expect(formatMoney(new Decimal(84.210526), 'USD')).toBe('$84.21');
  expect(formatMoney(new Decimal(0), 'USD')).toBe('$0.00');
  expect(formatMoney(null, 'USD')).toBe('—');
  expect(formatMoney(new Decimal(Infinity), 'USD')).toBe('—');
  expect(formatMoney(new Decimal(NaN), 'USD')).toBe('—');
  expect(formatMoney(new Decimal(-12.5), 'EUR')).toBe('-€12.50');
});

test('positive task costs stay visible below the ordinary currency quantum', () => {
  expect(formatMoney(new Decimal(0.000075), 'USD')).toBe('$0.000075');
  expect(formatMoney(new Decimal(0.004999), 'USD')).toBe('$0.004999');
  expect(formatMoney(new Decimal(0.005), 'USD')).toBe('$0.01');
  expect(formatMoney(new Decimal(0.00000001), 'USD')).toBe('< $0.000001');
  expect(formatMoney(new Decimal(-0.00000001), 'USD')).toBe('> -$0.000001');
  expect(formatMoney(new Decimal(-0.000075), 'USD')).toBe('-$0.000075');
  expect(formatMoney(new Decimal(0.1), 'JPY')).toBe('¥0.1');
  expect(formatMoney(new Decimal(0.0001), 'BHD')).toBe('BHD 0.0001');
});

test('currency rounding uses the decimal amount at a rounding boundary', () => {
  expect(formatMoney(new Decimal('1.0049999999999999999'), 'USD')).toBe('$1.00');
  expect(formatMoney(new Decimal('1.005'), 'USD')).toBe('$1.01');
});

test('monetary controls get the selected currency symbol', () => {
  expect(currencySymbol('USD')).toBe('$');
  expect(currencySymbol('EUR')).toBe('€');
  expect(currencySymbol('BHD')).toBe('BHD');
});
