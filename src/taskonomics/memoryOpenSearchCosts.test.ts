// @vitest-environment jsdom
import { Decimal } from './calculations';
import { createElement } from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import type { AwsFieldContext } from './AwsNumericFields';
import { calculateAwsQuote } from './awsPricing';
import { MemoryFields } from './MemoryFields';
import { createMemoryEntry, memoryQuote } from './memoryCosts';
import { createOpenSearchEntry, openSearchQuote } from './openSearchCosts';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const fieldContext: AwsFieldContext = {
  id: 'memory-coverage', disabled: false, tasksPerMonth: { kind: 'complete', value: new Decimal(100) }, errors: {},
};

test('Memory default selects short-term typical-event estimation with the documented limits', () => {
  const entry = createMemoryEntry();
  expect(entry).toMatchObject({
    service: 'memory', shortTerm: true, usage: 'typical', longTerm: false, strategy: 'built-in',
  });

  entry.writtenEvents.amount.value = '1000';
  entry.readEvents.amount.value = '1000';
  entry.typicalWrittenKb.value = '4';
  entry.typicalReadKb.value = '100';
  const quote = memoryQuote(entry);

  expect(quote.variant).toBe('Short-term · Typical events');
  expect(quote.charges.map(charge => [charge.quantity, charge.price.rate])).toEqual([
    [{ kind: 'complete', value: new Decimal(0.012) }, 1],
    [{ kind: 'complete', value: new Decimal(0.064) }, 0.2],
  ]);
  expect(quote.details?.[0]).toMatch(/12–64 KB.*Decimal units/i);
  const result = calculateAwsQuote(quote, 'USD').taskPart;
  expect(result.kind).toBe('complete');
  if (result.kind === 'complete') expect(result.value).toEqual(new Decimal(0.0248));
});

test('Memory usage basis initializes from billed GB when that is the selected short-term method', () => {
  const entry = createMemoryEntry();
  entry.usage = 'billed';
  entry.billedWrittenGb.period = 'month';
  render(createElement(MemoryFields, { entry, context: fieldContext, onChange: vi.fn() }));
  expect((screen.getByRole('combobox', { name: 'Usage basis' }) as HTMLSelectElement).value).toBe('month');
});

test('Memory usage basis initializes from retrieval when short-term memory is disabled', () => {
  const entry = createMemoryEntry();
  entry.shortTerm = false;
  entry.longTerm = true;
  entry.retrievalRequests.period = 'month';
  render(createElement(MemoryFields, { entry, context: fieldContext, onChange: vi.fn() }));
  expect((screen.getByRole('combobox', { name: 'Usage basis' }) as HTMLSelectElement).value).toBe('month');
});

test('Memory billed GB is unbounded by estimates, with storage and retrieval priced as monthly units', () => {
  const entry = createMemoryEntry();
  entry.usage = 'billed';
  entry.billedWrittenGb = { period: 'task', amount: { value: '0.00125', invalid: false, touched: false } };
  entry.billedReadGb = { period: 'task', amount: { value: '0.0025', invalid: false, touched: false } };
  entry.shortTermStorage = true;
  entry.storedShortTermGbMonths.value = '12.5';
  entry.longTerm = true;
  entry.storedLongTermRecordMonths.value = '2000';
  entry.retrievalRequests.amount.value = '10';

  const quote = memoryQuote(entry);
  expect(quote.variant).toBe('Short-term · Billed GB · Long-term · Built-in');
  expect(quote.charges.map(charge => [charge.price.rate, charge.price.per, charge.period, charge.quantity])).toEqual([
    [1, 1, 'task', { kind: 'complete', value: new Decimal(0.00125) }],
    [0.2, 1, 'task', { kind: 'complete', value: new Decimal(0.0025) }],
    [0.1, 1, 'month', { kind: 'complete', value: new Decimal(12.5) }],
    [0.75, 1000, 'month', { kind: 'complete', value: new Decimal(2000) }],
    [0.5, 1000, 'task', { kind: 'complete', value: new Decimal(10) }],
  ]);
  expect(quote.charges[2]?.inventory).toBe(true);
  expect(quote.charges[3]?.inventory).toBe(true);
  expect(calculateAwsQuote(quote, 'USD')).toMatchObject({
    taskPart: { kind: 'complete', value: new Decimal(0.00675) },
    monthPart: { kind: 'complete', value: new Decimal(2.75) },
  });

  entry.strategy = 'custom';
  const custom = memoryQuote(entry);
  expect(custom.charges[3]?.price.rate).toBe(0.25);
  expect(custom.details?.join(' ')).toMatch(/separately billed extraction model usage/i);
  expect(custom.details?.join(' ')).not.toMatch(/Built-in extraction is included/i);
});

test('Memory validates only selected sections and active estimate inputs', () => {
  const entry = createMemoryEntry();
  entry.shortTerm = false;
  entry.longTerm = false;
  entry.writtenEvents.amount.invalid = true;
  entry.storedLongTermRecordMonths.invalid = true;
  const noSections = memoryQuote(entry);
  expect(noSections).toMatchObject({ charges: [], errors: {}, details: [] });
  expect(noSections).not.toHaveProperty('variant');

  entry.longTerm = true;
  const longOnly = memoryQuote(entry);
  expect(longOnly.charges).toHaveLength(2);
  expect(longOnly.errors).toEqual({ storedLongTermRecordMonths: expect.any(String) });
  expect(longOnly.errors).not.toHaveProperty('writtenEvents');

  entry.longTerm = false;
  entry.shortTerm = true;
  entry.usage = 'billed';
  entry.billedWrittenGb.amount.value = '1';
  entry.billedReadGb.amount.value = '0';
  const billed = memoryQuote(entry);
  expect(billed.errors).toEqual({});
  expect(billed.charges).toHaveLength(2);
  expect(billed.details?.join(' ')).toMatch(/not adjusted by typical event size/i);
});

test('Memory estimate distinguishes invalid, missing and explicit zero event measurements', () => {
  const entry = createMemoryEntry();
  entry.writtenEvents.amount.value = '1';
  entry.writtenEvents.amount.invalid = true;
  entry.typicalWrittenKb.value = '12';
  entry.readEvents.amount.value = '1';
  entry.typicalReadKb.value = '12';
  const invalidCount = memoryQuote(entry);
  expect(invalidCount.charges[0]?.quantity.kind).toBe('invalid');
  expect(invalidCount.errors).toHaveProperty('writtenEvents');

  entry.writtenEvents.amount.invalid = false;
  entry.writtenEvents.amount.value = '0';
  entry.typicalWrittenKb.invalid = true;
  entry.typicalWrittenKb.touched = true;
  const invalid = memoryQuote(entry);
  expect(invalid.charges[0]?.quantity.kind).toBe('invalid');
  expect(invalid.errors).toHaveProperty('typicalWrittenKb');
  render(createElement(MemoryFields, {
    entry, context: { ...fieldContext, errors: invalid.errors }, onChange: vi.fn(),
  }));
  const writtenSize = screen.getByRole('spinbutton', { name: 'Typical written event size (KB)' });
  expect(writtenSize.getAttribute('aria-invalid')).toBe('true');
  expect(screen.getByRole('alert').textContent).toMatch(/nonnegative finite number/i);

  entry.typicalWrittenKb.invalid = false;
  entry.typicalWrittenKb.value = '';
  entry.readEvents.amount.value = '';
  const unknown = memoryQuote(entry);
  expect(unknown.errors).toEqual({});
  expect(unknown.charges.map(charge => charge.quantity.kind)).toEqual(['unknown', 'unknown']);

  entry.writtenEvents.amount.value = '0';
  entry.typicalWrittenKb.value = '12';
  expect(memoryQuote(entry).charges[0]?.quantity).toEqual({ kind: 'complete', value: new Decimal(0) });
});

test('OpenSearch Serverless prices measured Classic OCU-hours and managed storage', () => {
  const entry = createOpenSearchEntry();
  entry.indexingHours.amount.value = '2.5';
  entry.searchHours.amount.value = '4.25';
  entry.managedStorageGbMonths.value = '0.75';

  const quote = openSearchQuote(entry);
  expect(quote.variant).toBe('Classic');
  expect(quote.charges.map(charge => [charge.price.rate, charge.period, charge.quantity])).toEqual([
    [0.24, 'month', { kind: 'complete', value: new Decimal(2.5) }],
    [0.24, 'month', { kind: 'complete', value: new Decimal(4.25) }],
    [0.024, 'month', { kind: 'complete', value: new Decimal(0.75) }],
  ]);
  expect(quote.charges[2]?.inventory).toBe(true);
  const monthlyCost = calculateAwsQuote(quote, 'USD').monthPart;
  expect(monthlyCost.kind).toBe('complete');
  if (monthlyCost.kind === 'complete') expect(monthlyCost.value).toEqual(new Decimal(1.638));
  expect(quote.details?.join(' ')).toMatch(/query count alone does not determine capacity/i);
});

test('OpenSearch Serverless preserves Classic storage when using NextGen and prices optional warm storage', () => {
  const entry = createOpenSearchEntry();
  entry.indexingHours.amount.value = '2.5';
  entry.searchHours.amount.value = '4.25';
  entry.managedStorageGbMonths.value = '0.75';
  entry.pricing = 'nextGen';
  entry.hotStorageGbMonths.value = '1.6';

  const nextGen = openSearchQuote(entry);
  expect(nextGen.variant).toBe('NextGen');
  expect(nextGen.charges.map(charge => [charge.price.rate, charge.quantity])).toEqual([
    [0.24, { kind: 'complete', value: new Decimal(2.5) }],
    [0.24, { kind: 'complete', value: new Decimal(4.25) }],
    [0.3, { kind: 'complete', value: new Decimal(1.6) }],
  ]);
  expect(nextGen.charges[2]?.inventory).toBe(true);
  expect(nextGen.errors).not.toHaveProperty('managedStorageGbMonths');

  entry.warmStorage = true;
  entry.warmStorageGbMonths.value = '100';
  const warm = openSearchQuote(entry);
  expect(warm.charges.at(-1)).toMatchObject({
    price: { rate: 0.024, unit: 'GB-month' },
    quantity: { kind: 'complete', value: new Decimal(100) },
    period: 'month',
    inventory: true,
  });
  expect(calculateAwsQuote(warm, 'USD').monthPart).toEqual({ kind: 'complete', value: new Decimal(4.5) });
  expect(warm.details?.join(' ')).toMatch(/eligible time series collections/i);

  entry.pricing = 'classic';
  expect(openSearchQuote(entry).charges.map(charge => charge.price.rate)).toEqual([0.24, 0.24, 0.024]);
});

test('OpenSearch Serverless skips inactive storage drafts and reports missing active meters', () => {
  const entry = createOpenSearchEntry();
  entry.indexingHours.amount.value = '2';
  entry.searchHours.amount.invalid = true;
  entry.managedStorageGbMonths.invalid = true;
  const classic = openSearchQuote(entry);
  expect(classic.errors).toHaveProperty('searchHours');
  expect(classic.errors).toHaveProperty('managedStorageGbMonths');

  entry.pricing = 'nextGen';
  entry.hotStorageGbMonths.value = '0';
  entry.warmStorageGbMonths.invalid = true;
  const nextGen = openSearchQuote(entry);
  expect(nextGen.errors).toHaveProperty('searchHours');
  expect(nextGen.errors).not.toHaveProperty('managedStorageGbMonths');
  expect(nextGen.errors).not.toHaveProperty('warmStorageGbMonths');
  expect(nextGen.charges[2]?.quantity).toEqual({ kind: 'complete', value: new Decimal(0) });

  entry.warmStorage = true;
  expect(openSearchQuote(entry).errors).toHaveProperty('warmStorageGbMonths');
});
