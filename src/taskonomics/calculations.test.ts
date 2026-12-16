import { Decimal } from './calculations';
import { describe, expect, test } from 'vitest';
import {
  addCalculationAmounts,
  completeCalculationAmount,
  multiplyDivide,
  parseCount,
  parseNonnegative,
  projectUnitAmount,
} from './calculations';

describe('shared numeric rules', () => {
  test('parses nonnegative finite values without collapsing blank, zero, or invalid drafts', () => {
    expect(parseNonnegative('')).toEqual({ kind: 'unknown' });
    expect(parseNonnegative('  ')).toEqual({ kind: 'unknown' });
    expect(parseNonnegative('0')).toEqual({ value: new Decimal(0) });
    expect(parseNonnegative('2.75')).toEqual({ value: new Decimal(2.75) });
    for (const invalid of ['-0.01', 'Infinity', 'NaN', '1e309', '12oops']) {
      expect(parseNonnegative(invalid)).toEqual({ kind: 'invalid' });
    }
  });

  test('requires safe whole counts while preserving unknown and invalid distinctions', () => {
    expect(parseCount('')).toEqual({ kind: 'unknown' });
    expect(parseCount('0')).toEqual({ value: new Decimal(0) });
    expect(parseCount('100')).toEqual({ value: new Decimal(100) });
    expect(parseCount('2.5')).toEqual({ kind: 'invalid' });
    expect(parseCount('-1')).toEqual({ kind: 'invalid' });
    expect(parseCount('9007199254740992')).toEqual({ kind: 'invalid' });
    expect(parseCount('9007199254740990.5')).toEqual({ kind: 'invalid' });
  });

  test('normalizes finite products without avoidable overflow or underflow', () => {
    expect(multiplyDivide([10000, 50, 60], 60)).toEqual(new Decimal(500000));
    expect(multiplyDivide([1e308, 1e-308], 1)).toEqual(new Decimal(1));
    expect(multiplyDivide([1e-320, 1e308], 1e6)).toEqual(new Decimal(1e-18));
    expect(multiplyDivide([1e308, 1e308], 1)).toEqual(new Decimal('1e616'));
    expect(multiplyDivide([0, Number.MAX_VALUE], 1)).toEqual(new Decimal(0));
  });

  test('combines typed results with invalid-before-unknown precedence and finite sums', () => {
    expect(completeCalculationAmount(0)).toEqual({ kind: 'complete', value: new Decimal(0) });
    expect(addCalculationAmounts({ kind: 'complete', value: new Decimal(2) }, { kind: 'complete', value: new Decimal(3) })).toEqual({ kind: 'complete', value: new Decimal(5) });
    expect(addCalculationAmounts({ kind: 'unknown' }, { kind: 'complete', value: new Decimal(3) })).toEqual({ kind: 'unknown' });
    expect(addCalculationAmounts({ kind: 'unknown' }, { kind: 'invalid' })).toEqual({ kind: 'invalid' });
    expect(addCalculationAmounts({ kind: 'invalid' }, { kind: 'unknown' })).toEqual({ kind: 'invalid' });
    expect(addCalculationAmounts({ kind: 'complete', value: new Decimal(Number.MAX_VALUE) }, { kind: 'complete', value: new Decimal(Number.MAX_VALUE) })).toMatchObject({ kind: 'invalid' });
    expect(addCalculationAmounts(completeCalculationAmount('0.1'), completeCalculationAmount('0.2'))).toEqual({ kind: 'complete', value: new Decimal('0.3') });
  });

  test('projects a stored price into display units without mutating the original draft', () => {
    const authoredPrice = '2';
    expect(projectUnitAmount(authoredPrice, false, 1000000, 1000)).toBe('0.002');
    expect(projectUnitAmount(authoredPrice, false, 1000000, 1000000)).toBe('2');
    expect(projectUnitAmount(authoredPrice, true, 1000000, 1000)).toBeUndefined();
    expect(projectUnitAmount('-1', true, 1000000, 1000000)).toBeUndefined();
    expect(projectUnitAmount('', false, 1000000, 1000)).toBeUndefined();
    expect(projectUnitAmount('-1', false, 1000000, 1000)).toBeUndefined();
    expect(projectUnitAmount('-1', false, 1000000, 1000000)).toBe('-1');
    expect(projectUnitAmount('1', false, 0, 1000)).toBeUndefined();
    expect(projectUnitAmount('1e308', false, 1, 1e308)).toBeUndefined();
    expect(authoredPrice).toBe('2');
  });
});
