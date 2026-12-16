import { Decimal } from './calculations';
import { describe, expect, test } from 'vitest';
import {
  calculateServiceCosts,
  createServiceCharge,
  createServiceExample,
  projectServicePrice,
  type ServiceCategory,
} from './serviceCosts';

const categories: ServiceCategory[] = [
  'Finding information',
  'Actions and workflow infrastructure',
  'Automated checks',
];

describe('service cost rules', () => {
  test('creates blank charges and category examples with periodic service and bill entries', () => {
    const blank = createServiceCharge(7, 'Automated checks');
    expect(blank.basis).toBe('per-item');
    expect(blank.usageBasis).toBe('per-item');
    expect(blank.priceUnit).toBe(1);
    expect(blank.authoredPriceUnit).toBe(1);
    expect(Object.values(blank.fields).map(field => field.value)).toEqual(['', '', '', '', '']);

    for (const category of categories) {
      const example = createServiceExample(category);
      expect(example).toHaveLength(category === 'Automated checks' ? 1 : 2);
      expect(example[0]?.basis).toBe('per-item');
      expect(example[0]?.fields.average.value).toBe(category === 'Automated checks' ? '50' : '10');
      expect(example[0]?.fields.unitsPerCheck.value).toBe(category === 'Automated checks' ? '1' : '');
      if (example.length === 2) {
        expect(example[1]?.basis).toBe('allocated-bill');
        expect(example[1]?.fields.billAmount.value).toBe(category === 'Finding information' ? '50' : '400');
        expect(example[1]?.fields).not.toHaveProperty('share');
      }
    }
  });

  test('returns per-task usage separately from monthly usage and applies check multipliers only to checks', () => {
    const check = createServiceCharge(1, 'Automated checks');
    check.fields.average.value = '50';
    check.fields.unitsPerCheck.value = '2.5';
    check.fields.unitPrice.value = '20';
    check.priceUnit = 1000;
    check.authoredPriceUnit = 1000;
    expect(calculateServiceCosts([check], 'Automated checks')).toMatchObject({
      taskPart: { kind: 'complete', value: new Decimal(2.5) },
      monthPart: { kind: 'complete', value: new Decimal(0) },
      rangeError: false,
    });

    check.basis = 'total-usage';
    check.fields.totalQuantity.value = '12.5';
    check.fields.unitPrice.value = '4';
    expect(calculateServiceCosts([check], 'Automated checks')).toMatchObject({
      taskPart: { kind: 'complete', value: new Decimal(0) },
      monthPart: { kind: 'complete', value: new Decimal(0.05) },
      rangeError: false,
    });
  });

  test('keeps bill amounts monthly and leaves workload sharing to the enclosing estimate item', () => {
    const bill = createServiceCharge(2, 'Finding information');
    bill.basis = 'allocated-bill';
    bill.usageBasis = 'total-usage';
    bill.fields.billAmount.value = '800';
    const result = calculateServiceCosts([bill], 'Finding information');
    expect(result.taskPart).toEqual({ kind: 'complete', value: new Decimal(0) });
    expect(result.monthPart).toEqual({ kind: 'complete', value: new Decimal(800) });
  });

  test('projects a displayed billing unit without changing authored cost', () => {
    const charge = createServiceCharge(1, 'Finding information');
    charge.fields.average.value = '1';
    charge.fields.unitPrice.value = '2';
    charge.authoredPriceUnit = 1000000;
    charge.priceUnit = 1000;
    expect(projectServicePrice(charge)).toBe('0.002');
    expect(charge.fields.unitPrice.value).toBe('2');
    expect(calculateServiceCosts([charge], 'Finding information').taskPart).toEqual({
      kind: 'complete', value: new Decimal(0.000002),
    });
  });

  test('keeps representable extreme products and reports range overflow in a monthly sum', () => {
    const usage = createServiceCharge(1, 'Finding information');
    usage.basis = 'total-usage';
    usage.fields.totalQuantity.value = '1e308';
    usage.fields.unitPrice.value = '1e-308';
    expect(calculateServiceCosts([usage], 'Finding information').monthPart).toMatchObject({ kind: 'complete' });
    const normalized = calculateServiceCosts([usage], 'Finding information').monthPart;
    expect(normalized.kind === 'complete' ? normalized.value : null).toBeCloseTo(1, 12);

    const largestFinite = '1.7976931348623157e308';
    const bill = createServiceCharge(2, 'Finding information');
    bill.basis = 'allocated-bill';
    bill.fields.billAmount.value = largestFinite;
    const maximum = calculateServiceCosts([bill], 'Finding information');
    expect(maximum.monthPart).toEqual({ kind: 'complete', value: new Decimal(Number.MAX_VALUE) });
    expect(maximum.rangeError).toBe(false);

    const secondBill = { ...bill, id: 3, fields: { ...bill.fields, billAmount: { ...bill.fields.billAmount } } };
    const overflow = calculateServiceCosts([bill, secondBill], 'Finding information');
    expect(overflow).toMatchObject({
      taskPart: { kind: 'complete', value: new Decimal(0) },
      monthPart: { kind: 'invalid' },
      rangeError: true,
    });

    const overflowingCharge = createServiceCharge(4, 'Finding information');
    overflowingCharge.basis = 'total-usage';
    overflowingCharge.fields.totalQuantity.value = '1e308';
    overflowingCharge.fields.unitPrice.value = '1e308';
    overflowingCharge.authoredPriceUnit = 1;
    expect(calculateServiceCosts([overflowingCharge], 'Finding information')).toMatchObject({
      monthPart: { kind: 'invalid' }, rangeError: true,
    });
    overflowingCharge.basis = 'per-item';
    overflowingCharge.fields.average.value = '1e308';
    overflowingCharge.fields.unitPrice.value = '1e308';
    expect(calculateServiceCosts([overflowingCharge], 'Finding information')).toMatchObject({
      taskPart: { kind: 'invalid' }, rangeError: true,
    });
  });

  test('requires every active value and distinguishes invalid values from explicit zero', () => {
    const charge = createServiceCharge(1, 'Actions and workflow infrastructure');
    charge.basis = 'allocated-bill';
    expect(calculateServiceCosts([charge], 'Actions and workflow infrastructure').monthPart.kind).toBe('unknown');

    charge.fields.billAmount.value = '-1';
    const invalid = calculateServiceCosts([charge], 'Actions and workflow infrastructure');
    expect(invalid.monthPart.kind).toBe('invalid');
    expect(invalid.errors[1]?.billAmount).toMatch(/finite/i);

    charge.fields.billAmount.value = 'bad';
    charge.fields.billAmount.invalid = true;
    expect(calculateServiceCosts([charge], 'Actions and workflow infrastructure').monthPart.kind).toBe('invalid');

    charge.fields.billAmount.value = '0';
    charge.fields.billAmount.invalid = false;
    const knownZero = calculateServiceCosts([charge], 'Actions and workflow infrastructure');
    expect(knownZero).toMatchObject({
      taskPart: { kind: 'complete', value: new Decimal(0) },
      monthPart: { kind: 'complete', value: new Decimal(0) },
      rangeError: false,
    });

    charge.basis = 'per-item';
    charge.fields.average.value = '0';
    charge.fields.unitPrice.value = '';
    expect(calculateServiceCosts([charge], 'Actions and workflow infrastructure').taskPart.kind).toBe('unknown');
  });
});
