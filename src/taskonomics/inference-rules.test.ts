import { Decimal } from './calculations';
import { expect, test } from 'vitest';
import { bedrockModels } from './bedrockPrices';
import {
  calculateInferenceEntry,
  createInferenceEntry,
  inferencePromptBandIssue,
  projectInferencePrice,
  setOtherInferencePricing,
  type InferenceEntry,
  type InferenceField,
} from './inference';

function pricedEntry(id = 1): InferenceEntry {
  const entry = createInferenceEntry(id);
  set(entry, 'callsPerItem', '1');
  set(entry, 'inputAverage', '1');
  set(entry, 'inputPrice', '1');
  set(entry, 'outputAverage', '0');
  set(entry, 'outputPrice', '0');
  return entry;
}

function set(entry: InferenceEntry, field: InferenceField, value: string, invalid = false): void {
  entry.fields[field] = { value, invalid, touched: false };
  if (field !== 'searchUnitPrice' && field.endsWith('Price')) {
    const token = field.replace('Price', '') as keyof InferenceEntry['priceUnits'];
    entry.priceUnits[token] = entry.units[token];
  }
}

test('creates blank and illustrative entries with independent fields and authored/display units', () => {
  const blank = createInferenceEntry(7);
  expect(blank).toEqual({
    id: 7,
    pricing: { kind: 'other', usage: 'generation' },
    quantityMode: 'average',
    callMode: 'per-item',
    quantityPeriods: { input: 'task', output: 'task', cacheRead: 'task', cacheWrite: 'task' },
    searchPeriod: 'task',
    fields: {
      callsPerItem: { value: '', invalid: false, touched: false },
      totalCalls: { value: '', invalid: false, touched: false },
      inputAverage: { value: '', invalid: false, touched: false },
      inputTotal: { value: '', invalid: false, touched: false },
      inputPrice: { value: '', invalid: false, touched: false },
      outputAverage: { value: '', invalid: false, touched: false },
      outputTotal: { value: '', invalid: false, touched: false },
      outputPrice: { value: '', invalid: false, touched: false },
      cacheReadAverage: { value: '', invalid: false, touched: false },
      cacheReadTotal: { value: '', invalid: false, touched: false },
      cacheReadPrice: { value: '', invalid: false, touched: false },
      cacheWriteAverage: { value: '', invalid: false, touched: false },
      cacheWriteTotal: { value: '', invalid: false, touched: false },
      cacheWritePrice: { value: '', invalid: false, touched: false },
      searchUnits: { value: '', invalid: false, touched: false },
      searchUnitPrice: { value: '', invalid: false, touched: false },
    },
    priceUnits: { input: 1000000, output: 1000000, cacheRead: 1000000, cacheWrite: 1000000 },
    units: { input: 1000000, output: 1000000, cacheRead: 1000000, cacheWrite: 1000000 },
    cacheReadEnabled: false,
    cacheWriteEnabled: false,
    cacheWriteDuration: '5m',
  });

  const example = createInferenceEntry(8, true);
  expect(example.quantityPeriods).toEqual({
    input: 'month', output: 'month', cacheRead: 'month', cacheWrite: 'month',
  });
  expect(example.fields).toMatchObject({
    callsPerItem: { value: '25' },
    totalCalls: { value: '2500' },
    inputAverage: { value: '20000' },
    inputTotal: { value: '50000000' },
    inputPrice: { value: '2' },
    outputAverage: { value: '5000' },
    outputTotal: { value: '12500000' },
    outputPrice: { value: '8' },
  });
  expect(example.priceUnits).toEqual(example.units);
  expect(example.fields.cacheReadAverage.value).toBe('');
  expect(example.fields.cacheWriteTotal.value).toBe('');
  expect(example.fields.callsPerItem).not.toBe(blank.fields.callsPerItem);
});

test('keeps unpriced meters unresolved even when their quantity is zero', () => {
  const entry = pricedEntry();
  const model = bedrockModels.find(candidate => candidate.name === 'Mistral Large 3')!;
  entry.pricing = { kind: 'bedrock', model, option: model.options[0] };
  set(entry, 'callsPerItem', '0');
  set(entry, 'cacheReadAverage', '0');
  expect(calculateInferenceEntry(entry, 'task', 'USD').taskPart).toEqual({ kind: 'complete', value: new Decimal(0) });
  expect(calculateInferenceEntry(entry, 'task', 'EUR').taskPart).toMatchObject({ kind: 'unknown', message: /USD.*EUR/ });

  entry.cacheReadEnabled = true;
  expect(calculateInferenceEntry(entry, 'task', 'USD').taskPart).toMatchObject({ kind: 'unknown', message: /cache usage/ });
  const manual = setOtherInferencePricing(entry, 'USD');
  expect(manual.fields.cacheReadAverage.value).toBe('0');
  expect(manual.fields.cacheReadPrice.value).toBe('');
  expect(calculateInferenceEntry(manual).taskPart.kind).toBe('unknown');
  set(manual, 'cacheReadPrice', '0');
  expect(calculateInferenceEntry(manual).taskPart).toEqual({ kind: 'complete', value: new Decimal(0) });
  expect(setOtherInferencePricing(manual, 'USD')).toBe(manual);
});

test('proves Haiku bands from every complete per-call prompt input meter only', () => {
  const entry = pricedEntry();
  const model = bedrockModels.find(candidate => candidate.name === 'Claude Haiku 5.5')!;
  const short = model.options.find(option => option.id === 'global-short')!;
  const long = model.options.find(option => option.id === 'global-long')!;
  entry.pricing = { kind: 'bedrock', model, option: short };
  entry.cacheReadEnabled = true;
  entry.cacheWriteEnabled = true;
  set(entry, 'inputAverage', '50000');
  set(entry, 'cacheReadAverage', '50000');
  set(entry, 'cacheWriteAverage', '0');

  expect(inferencePromptBandIssue(entry, short)).toBeUndefined();
  expect(inferencePromptBandIssue(entry, long)).toMatch(/100,000.*per call/i);
  set(entry, 'cacheWriteAverage', '1');
  expect(inferencePromptBandIssue(entry, short)).toMatch(/100,001.*per call/i);
  expect(inferencePromptBandIssue(entry, long)).toBeUndefined();

  set(entry, 'cacheReadAverage', '');
  expect(inferencePromptBandIssue(entry, short)).toBeUndefined();
  expect(inferencePromptBandIssue(entry, long)).toBeUndefined();

  entry.quantityMode = 'measured';
  set(entry, 'inputTotal', '200000');
  set(entry, 'cacheReadTotal', '100000');
  set(entry, 'cacheWriteTotal', '0');
  expect(inferencePromptBandIssue(entry, short)).toBeUndefined();
  expect(inferencePromptBandIssue(entry, long)).toBeUndefined();
});

test('calculates per-task example usage and keeps measured monthly totals independent of task volume', () => {
  const example = calculateInferenceEntry(createInferenceEntry(1, true), 'month');
  expect(example).toMatchObject({
    taskPart: { kind: 'complete', value: new Decimal(2) },
    monthPart: { kind: 'complete', value: new Decimal(0) },
    errors: {},
    rangeError: false,
  });

  const measuredExample = createInferenceEntry(9, true);
  measuredExample.quantityMode = 'measured';
  expect(calculateInferenceEntry(measuredExample, 'task')).toMatchObject({
    taskPart: { kind: 'complete', value: new Decimal(0) },
    monthPart: { kind: 'complete', value: new Decimal(200) },
  });

  const entry = pricedEntry();
  set(entry, 'callsPerItem', '25');
  set(entry, 'inputAverage', '20000');
  set(entry, 'inputPrice', '2');
  set(entry, 'outputAverage', '5000');
  set(entry, 'outputPrice', '8');
  expect(calculateInferenceEntry(entry, 'task').taskPart).toEqual({ kind: 'complete', value: new Decimal(2) });
  expect(calculateInferenceEntry(entry, 'month').taskPart).toEqual({ kind: 'complete', value: new Decimal(2) });

  entry.fields.callsPerItem.invalid = true;
  entry.fields.totalCalls = { value: '-1', invalid: true, touched: true };
  entry.quantityMode = 'measured';
  entry.quantityPeriods.input = 'month';
  entry.quantityPeriods.output = 'month';
  set(entry, 'inputTotal', '50000000');
  set(entry, 'outputTotal', '12500000');
  const measured = calculateInferenceEntry(entry, 'month');
  expect(measured).toMatchObject({
    taskPart: { kind: 'complete', value: new Decimal(0) },
    monthPart: { kind: 'complete', value: new Decimal(200) },
    errors: {},
    rangeError: false,
  });
});

test('total-call mode ignores per-task call drafts and validates safe whole call counts', () => {
  const entry = createInferenceEntry(1);
  entry.callMode = 'total';
  set(entry, 'callsPerItem', '-1', true);
  set(entry, 'totalCalls', '2500');
  set(entry, 'inputAverage', '20000');
  set(entry, 'inputPrice', '2');
  set(entry, 'outputAverage', '5000');
  set(entry, 'outputPrice', '8');
  expect(calculateInferenceEntry(entry, 'month').monthPart).toEqual({ kind: 'complete', value: new Decimal(200) });

  set(entry, 'totalCalls', '2.5');
  const invalidCount = calculateInferenceEntry(entry, 'month');
  expect(invalidCount.monthPart.kind).toBe('invalid');
  expect(invalidCount.errors.totalCalls).toMatch(/whole number/i);
});

test('measured token totals require safe whole counts and ignore both call drafts', () => {
  const entry = createInferenceEntry(1);
  entry.quantityMode = 'measured';
  entry.callMode = 'total';
  set(entry, 'totalCalls', 'not a number', true);
  entry.quantityPeriods.input = 'month';
  entry.quantityPeriods.output = 'month';
  set(entry, 'inputTotal', '1000000');
  set(entry, 'inputPrice', '3');
  set(entry, 'outputTotal', '500000');
  set(entry, 'outputPrice', '10');
  expect(calculateInferenceEntry(entry, 'month').monthPart).toEqual({ kind: 'complete', value: new Decimal(8) });

  set(entry, 'inputTotal', '1.5');
  const invalidCount = calculateInferenceEntry(entry, 'month');
  expect(invalidCount.monthPart.kind).toBe('invalid');
  expect(invalidCount.errors.inputTotal).toMatch(/whole number/i);
});

test('measured token edits adopt only that token basis and retain inactive basis drafts', () => {
  const entry = createInferenceEntry(1);
  entry.quantityMode = 'measured';
  entry.quantityPeriods.input = 'month';
  entry.quantityPeriods.output = 'month';
  entry.quantityPeriods.cacheRead = 'month';
  set(entry, 'inputTotal', '50000000');
  set(entry, 'inputPrice', '2');
  set(entry, 'outputTotal', '12500000');
  set(entry, 'outputPrice', '8');

  expect(calculateInferenceEntry(entry, 'month')).toMatchObject({
    taskPart: { kind: 'complete', value: new Decimal(0) },
    monthPart: { kind: 'complete', value: new Decimal(200) },
  });

  // Editing the input total per task changes only its own authored period.
  entry.quantityPeriods.input = 'task';
  expect(calculateInferenceEntry(entry, 'task')).toMatchObject({
    taskPart: { kind: 'complete', value: new Decimal(100) },
    monthPart: { kind: 'complete', value: new Decimal(100) },
  });
  expect(entry.quantityPeriods).toEqual({
    input: 'task', output: 'month', cacheRead: 'month', cacheWrite: 'task',
  });

  entry.quantityMode = 'average';
  entry.quantityMode = 'measured';
  expect(entry.quantityPeriods).toEqual({
    input: 'task', output: 'month', cacheRead: 'month', cacheWrite: 'task',
  });
});

test('adds distinct cache charges with their authored units and ignores disabled cache drafts', () => {
  const entry = createInferenceEntry(1, true);
  set(entry, 'cacheReadAverage', '-1', true);
  set(entry, 'cacheReadPrice', 'bad', true);
  set(entry, 'cacheWriteTotal', '1.5', true);
  expect(calculateInferenceEntry(entry, 'task').taskPart).toEqual({ kind: 'complete', value: new Decimal(2) });

  entry.cacheReadEnabled = true;
  entry.cacheWriteEnabled = true;
  set(entry, 'cacheReadAverage', '10000');
  set(entry, 'cacheReadPrice', '0.2');
  set(entry, 'cacheWriteAverage', '4000');
  set(entry, 'cacheWritePrice', '2.5');
  expect(calculateInferenceEntry(entry, 'task').taskPart).toEqual({ kind: 'complete', value: new Decimal(2.3) });

  entry.quantityMode = 'measured';
  entry.quantityPeriods.input = 'month';
  entry.quantityPeriods.output = 'month';
  entry.quantityPeriods.cacheRead = 'month';
  entry.quantityPeriods.cacheWrite = 'month';
  set(entry, 'cacheReadTotal', '25000000');
  set(entry, 'cacheReadPrice', '0.0000002');
  entry.units.cacheRead = 1;
  entry.priceUnits.cacheRead = 1;
  set(entry, 'cacheWriteTotal', '10000000');
  set(entry, 'cacheWritePrice', '0.0025');
  entry.units.cacheWrite = 1000;
  entry.priceUnits.cacheWrite = 1000;
  set(entry, 'inputPrice', '0.002');
  entry.units.input = 1000;
  entry.priceUnits.input = 1000;
  const measured = calculateInferenceEntry(entry, 'month');
  expect(measured.monthPart).toEqual({ kind: 'complete', value: new Decimal(230) });
  expect(measured.rangeError).toBe(false);
});

test('evaluates average and measured entries independently without mixing their bases', () => {
  const average = createInferenceEntry(1, true);
  const measured = createInferenceEntry(2);
  measured.quantityMode = 'measured';
  measured.quantityPeriods.input = 'month';
  measured.quantityPeriods.output = 'month';
  set(measured, 'inputTotal', '1000000');
  set(measured, 'inputPrice', '3');
  set(measured, 'outputTotal', '500000');
  set(measured, 'outputPrice', '10');
  expect(calculateInferenceEntry(average, 'month')).toMatchObject({
    taskPart: { kind: 'complete', value: new Decimal(2) },
    monthPart: { kind: 'complete', value: new Decimal(0) },
  });
  expect(calculateInferenceEntry(measured, 'month')).toMatchObject({
    taskPart: { kind: 'complete', value: new Decimal(0) },
    monthPart: { kind: 'complete', value: new Decimal(8) },
  });
});

test('blank active values stay unknown and invalid values keep row-local field errors', () => {
  const blank = createInferenceEntry(1);
  blank.fields.inputPrice.touched = true;
  const invalid = createInferenceEntry(2);
  set(invalid, 'callsPerItem', '1');
  set(invalid, 'inputAverage', '0');
  set(invalid, 'inputPrice', '0', true);
  set(invalid, 'outputAverage', '0');
  set(invalid, 'outputPrice', '0');
  expect(calculateInferenceEntry(blank, 'task').taskPart.kind).toBe('unknown');
  const result = calculateInferenceEntry(invalid, 'task');
  expect(result.taskPart.kind).toBe('invalid');
  expect(result.monthPart).toEqual({ kind: 'complete', value: new Decimal(0) });
  expect(result.errors).toEqual({ inputPrice: expect.stringMatching(/finite/i) });
  expect(result.rangeError).toBe(false);
});

test('active fields remain required when call or token quantities are zero', () => {
  const entry = createInferenceEntry(1);
  set(entry, 'callsPerItem', '0');
  set(entry, 'inputAverage', '0');
  set(entry, 'inputPrice', '');
  set(entry, 'outputAverage', '0');
  set(entry, 'outputPrice', '0');
  expect(calculateInferenceEntry(entry, 'task').taskPart.kind).toBe('unknown');

  set(entry, 'inputPrice', '-1');
  expect(calculateInferenceEntry(entry, 'task').taskPart.kind).toBe('invalid');
  expect(calculateInferenceEntry(entry, 'task').errors.inputPrice).toMatch(/finite/i);

  set(entry, 'inputPrice', '1e308');
  expect(calculateInferenceEntry(entry, 'task').taskPart).toEqual({ kind: 'complete', value: new Decimal(0) });
});

test('reports row range errors for derived calls, token quantities, and individual charges', () => {
  const overflowingCalls = pricedEntry();
  set(overflowingCalls, 'callsPerItem', '1e308');
  set(overflowingCalls, 'inputAverage', '1e308');
  expect(calculateInferenceEntry(overflowingCalls, 'task')).toMatchObject({
    taskPart: { kind: 'invalid' }, rangeError: true,
  });

  const overflowingCharge = pricedEntry();
  overflowingCharge.priceUnits.input = 1;
  set(overflowingCharge, 'inputAverage', '1e308');
  set(overflowingCharge, 'inputPrice', '1e308');
  expect(calculateInferenceEntry(overflowingCharge, 'task')).toMatchObject({
    taskPart: { kind: 'invalid' }, rangeError: true,
  });

  const overflowingEntry = pricedEntry();
  overflowingEntry.units.input = 1;
  overflowingEntry.units.output = 1;
  set(overflowingEntry, 'inputPrice', '1e308');
  set(overflowingEntry, 'outputAverage', '1');
  set(overflowingEntry, 'outputPrice', '1e308');
  expect(calculateInferenceEntry(overflowingEntry, 'task')).toMatchObject({
    taskPart: { kind: 'invalid' }, rangeError: true,
  });

});

test('preserves small charge precision within each evaluated row', () => {
  const first = pricedEntry(1);
  const second = pricedEntry(2);
  first.units.input = 1;
  second.units.input = 1;
  set(first, 'inputPrice', '0.004');
  set(second, 'inputPrice', '0.004');
  expect(calculateInferenceEntry(first, 'task').taskPart).toEqual({ kind: 'complete', value: new Decimal(0.004) });
  expect(calculateInferenceEntry(second, 'task').taskPart).toEqual({ kind: 'complete', value: new Decimal(0.004) });
});

test('avoids intermediate underflow when normalizing a small quantity and large price', () => {
  const entry = pricedEntry();
  set(entry, 'inputAverage', '1e-320');
  set(entry, 'inputPrice', '1e308');
  const result = calculateInferenceEntry(entry, 'task').taskPart;
  expect(result.kind).toBe('complete');
  if (result.kind !== 'complete') throw new Error('Expected a finite result.');
  expect(result.value).toEqual(new Decimal('1e-18'));
});

test('display unit changes project price while keeping the authored price and calculation fixed', () => {
  const entry = pricedEntry();
  set(entry, 'inputPrice', '2');
  const before = calculateInferenceEntry(entry, 'task').taskPart;
  entry.units.input = 1000;
  expect(projectInferencePrice(entry, 'input')).toBe('0.002');
  expect(entry.fields.inputPrice.value).toBe('2');
  expect(calculateInferenceEntry(entry, 'task').taskPart).toEqual(before);
});
