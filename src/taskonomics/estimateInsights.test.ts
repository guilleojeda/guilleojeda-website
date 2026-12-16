import { Decimal } from './calculations';
import { expect, test } from 'vitest';
import { buildCostMix, calculateWhatIf, comparisonCostFields, costChangeValue } from './estimateInsights';
import { categoryIds as categories, type CategoryId as Category, createEstimate, evaluateEstimate, numericDraft, type Estimate } from './estimate';
import { createLaborEntry } from './labor';

function amounts(overrides: Partial<Record<Category, number | null>> = {}): Record<Category, Decimal | null> {
  const values = {
    aiModelUsage: 200,
    findingInformation: 100,
    infrastructure: 500,
    automatedChecks: 100,
    humanWork: 5000,
    correctionsFallback: 2000,
    downstreamConsequences: 100,
    additionalCosts: 0,
    ...overrides,
  };
  return Object.fromEntries(categories.map(id => [id, values[id] === null ? null : new Decimal(values[id])])) as Record<Category, Decimal | null>;
}

test('the report example cost mix groups human work, model usage, and other costs', () => {
  const mix = buildCostMix(amounts(), new Decimal(8000));
  expect(mix).toEqual({
    groups: [
      { label: 'Human work and corrections', amount: new Decimal(7000), share: 87.5 },
      { label: 'AI model usage', amount: new Decimal(200), share: 2.5 },
      { label: 'Other operating costs', amount: new Decimal(800), share: 10 },
    ],
    driver: 'The largest cost category is Human work, at 62.5% of this estimate.',
  });
});

test('the mix follows effective amounts when another group becomes the largest', () => {
  const mix = buildCostMix(amounts({ humanWork: 0, correctionsFallback: 0 }), new Decimal(1000));
  expect(mix?.groups.map(group => group.share)).toEqual([0, 20, 80]);
  expect(mix?.driver).toBe('The largest cost category is Infrastructure, at 50% of this estimate.');
});

test('the driver names the largest individual category and all categories tied at the maximum', () => {
  const correctionIsLargest = buildCostMix(amounts({
    humanWork: 3000,
    correctionsFallback: 4000,
  }), new Decimal(8000));
  expect(correctionIsLargest?.driver).toBe('The largest cost category is Corrections & fallback, at 50% of this estimate.');

  const tied = buildCostMix(amounts({
    aiModelUsage: 100,
    findingInformation: 100,
    infrastructure: 0,
    automatedChecks: 0,
    humanWork: 0,
    correctionsFallback: 0,
    downstreamConsequences: 0,
  }), new Decimal(200));
  expect(tied?.driver).toBe('The largest cost categories tie at 50% of this estimate: AI model usage and Finding information.');

  const threeWayTie = buildCostMix(amounts({
    aiModelUsage: 100,
    findingInformation: 100,
    infrastructure: 100,
    automatedChecks: 0,
    humanWork: 0,
    correctionsFallback: 0,
    downstreamConsequences: 0,
  }), new Decimal(300));
  expect(threeWayTie?.driver).toBe('The largest cost categories tie at 33.3% of this estimate: AI model usage, Finding information, and Infrastructure.');
});

test('zero totals retain explicit amounts without inventing percentages or a driver', () => {
  const zeroCosts = Object.fromEntries(categories.map(category => [category, new Decimal(0)])) as Record<Category, Decimal>;
  const mix = buildCostMix(zeroCosts, new Decimal(0));
  expect(mix?.groups.map(group => group.share)).toEqual([null, null, null]);
  expect(mix?.driver).toBe('No positive costs contribute to this estimate.');
  expect(buildCostMix(zeroCosts, new Decimal(1))?.driver).toBe('No positive costs contribute to this estimate.');
});

test('incomplete, invalid, and overflowing totals do not produce a cost mix', () => {
  const example = amounts();
  expect(buildCostMix(example, null)).toBeNull();
  expect(buildCostMix(example, new Decimal(Number.POSITIVE_INFINITY))).toBeNull();
  expect(buildCostMix(example, new Decimal(-1))).toBeNull();
  expect(buildCostMix(amounts({ aiModelUsage: null }), new Decimal(7800))).toBeNull();
  expect(buildCostMix(amounts({ aiModelUsage: Number.NaN }), new Decimal(7800))).toBeNull();
  expect(buildCostMix(amounts({ aiModelUsage: -1 }), new Decimal(7799))).toBeNull();
  expect(buildCostMix(amounts({ humanWork: Number.MAX_VALUE, correctionsFallback: Number.MAX_VALUE }), new Decimal(Number.MAX_VALUE))).toBeNull();
  expect(buildCostMix(amounts({ aiModelUsage: 1 }), new Decimal(Number.MIN_VALUE))).toBeNull();
});

function report(overrides: Partial<Record<Category, number | null>> = {}): Estimate {
  const estimate = createEstimate();
  estimate.tasksPerMonth = numericDraft('100');
  estimate.acceptance = { basis: 'counts', accepted: numericDraft('95') };
  const costs = amounts(overrides);
  for (const id of categories) estimate.categories[id].source = {
    kind: 'total', amount: { period: 'month', amount: numericDraft(costs[id] === null ? '' : String(costs[id])) }, share: numericDraft('100'),
  };
  return estimate;
}

function custom(accepted = '93', reduction = 50, tasksAtStart: number | null = 100) {
  return { kind: 'price-acceptance' as const, modelChangePercent: numericDraft(String(-reduction)), humanWorkChangePercent: numericDraft('0'), correctionChangePercent: numericDraft('0'), tasksAtStart,
    acceptance: { basis: 'counts' as const, accepted: numericDraft(accepted) } };
}

test('preset comparisons preserve arithmetic and change only the selected periodic cost', () => {
  const input = report();
  const actual = evaluateEstimate(input);
  expect(calculateWhatIf(input, actual, 'model-half')).toMatchObject({
    monthTotal: { kind: 'complete', value: new Decimal(7900) }, costPerAcceptedTask: { kind: 'complete', value: new Decimal(7900).div(95) },
    acceptance: { accepted: 95 }, categories: { aiModelUsage: { month: { value: new Decimal(100) } }, humanWork: { month: { value: new Decimal(5000) } } },
  });
  expect(calculateWhatIf(input, actual, 'model-free')).toMatchObject({ monthTotal: { value: new Decimal(7800) }, costPerAcceptedTask: { value: new Decimal(7800).div(95) } });
  expect(calculateWhatIf(input, actual, 'human-work-down-20')).toMatchObject({
    monthTotal: { value: new Decimal(7000) }, costPerAcceptedTask: { value: new Decimal(7000).div(95) },
    categories: { aiModelUsage: { month: { value: new Decimal(200) } }, humanWork: { month: { value: new Decimal(4000) } }, correctionsFallback: { month: { value: new Decimal(2000) } } },
  });
  expect(actual.monthTotal).toEqual({ kind: 'complete', value: new Decimal(8000) });
  expect(evaluateEstimate(input).monthTotal).toEqual({ kind: 'complete', value: new Decimal(8000) });
});

test('a neutral comparison preserves the total of monthly and per-task labor', () => {
  const input = report(Object.fromEntries(categories.map(id => [id, 0])));
  input.tasksPerMonth = numericDraft('8');
  input.acceptance = { basis: 'counts', accepted: numericDraft('8') };
  input.sharedHourlyRate = numericDraft('17.30');
  input.categories.humanWork.source = {
    kind: 'items',
    items: (['task', 'month'] as const).map((period, index) => {
      const entry = createLaborEntry(index + 1, 'Human work');
      entry.periods.humanWork = period;
      entry.fields.items.value = '1';
      entry.fields.minutes.value = period === 'task' ? '0.4' : '20.8';
      return { kind: 'labor', id: String(entry.id), category: 'Human work', entry, share: numericDraft('100') };
    }),
  };

  // 8 × 0.4 + 20.8 minutes is 24 minutes, or $6.92 for the month.
  const actual = evaluateEstimate(input);
  const expected = { kind: 'complete', value: new Decimal('0.865') };
  expect(actual.costPerAcceptedTask).toEqual(expected);
  expect(calculateWhatIf(input, actual, 'model-free')?.costPerAcceptedTask).toEqual(expected);
});

test('custom accepted counts use the same evaluator and keep zero hypothetical acceptance undefined', () => {
  const input = report();
  const actual = evaluateEstimate(input);
  expect(calculateWhatIf(input, actual, custom())).toMatchObject({
    monthTotal: { value: new Decimal(7900) }, costPerAcceptedTask: { value: new Decimal(7900).div(93) }, acceptance: { basis: 'counts', accepted: 93 },
  });
  const zero = calculateWhatIf(input, actual, custom('0'))!;
  expect(zero.monthTotal).toEqual({ kind: 'complete', value: new Decimal(7900) });
  expect(zero.costPerAcceptedTask.kind).toBe('unknown');
  expect(input.acceptance).toMatchObject({ basis: 'counts', accepted: { value: '95' } });
});

test('custom corrections reproduce the article tradeoff without changing the baseline', () => {
  const input = report();
  const original = structuredClone(input);
  const actual = evaluateEstimate(input);
  const scenario = { ...custom('95'), correctionChangePercent: numericDraft('10') };
  expect(calculateWhatIf(input, actual, scenario)).toMatchObject({
    monthTotal: { value: new Decimal(8100) }, costPerAcceptedTask: { value: new Decimal(8100).div(95) },
    categories: { aiModelUsage: { month: { value: new Decimal(100) } }, correctionsFallback: { month: { value: new Decimal(2200) } }, humanWork: { month: { value: new Decimal(5000) } } },
  });
  expect(input).toEqual(original);
  expect(actual.monthTotal).toEqual({ kind: 'complete', value: new Decimal(8000) });
});

test('custom signed costs combine independently across attributed task and monthly parts', () => {
  const input = report();
  for (const { category } of comparisonCostFields) input.categories[category].source = { kind: 'items', items: [
    { kind: 'known', id: 'task', amount: { period: 'task', amount: numericDraft('10') }, share: numericDraft('50') },
    { kind: 'known', id: 'month', amount: { period: 'month', amount: numericDraft('1000') }, share: numericDraft('25') },
  ] };
  const original = structuredClone(input);
  const actual = evaluateEstimate(input);
  const scenario = { ...custom('95', -100), humanWorkChangePercent: numericDraft('-20'), correctionChangePercent: numericDraft('12.5') };
  const hypothetical = calculateWhatIf(input, actual, scenario)!;
  for (const [category, factor] of [['aiModelUsage', 2], ['humanWork', 0.8], ['correctionsFallback', 1.125]] as const) {
    expect(hypothetical.categories[category].taskPart).toEqual({ kind: 'complete', value: new Decimal(5 * factor) });
    expect(hypothetical.categories[category].monthPart).toEqual({ kind: 'complete', value: new Decimal(250 * factor) });
    expect(hypothetical.categories[category].month).toEqual({ kind: 'complete', value: new Decimal(750 * factor) });
  }
  expect(input).toEqual(original);
  expect(hypothetical.monthTotal).toEqual({ kind: 'complete', value: new Decimal(750 * (2 + 0.8 + 1.125) + 800) });
  for (const { category } of comparisonCostFields) input.categories[category].excluded = true;
  expect(calculateWhatIf(input, evaluateEstimate(input), scenario)?.monthTotal).toEqual({ kind: 'complete', value: new Decimal(800) });
});

test('custom percentage changes accept finite fractions and reject incomplete or out-of-range drafts', () => {
  for (const value of ['-100', '-0.125', '0', '1.25e1', '100']) expect(costChangeValue(numericDraft(value))).toEqual(new Decimal(value));
  for (const value of ['', ' ', '-101', '101', 'NaN', 'Infinity']) expect(costChangeValue(numericDraft(value))).toBeNull();
  expect(costChangeValue({ ...numericDraft('5'), invalid: true })).toBeNull();
  const input = report();
  for (const { field } of comparisonCostFields) {
    expect(calculateWhatIf(input, evaluateEstimate(input), { ...custom(), [field]: numericDraft('') })).toBeNull();
  }
});

test('correction adjustments scale both periodic parts after allocation and preserve exclusions', () => {
  const input = report();
  input.categories.correctionsFallback.source = { kind: 'items', items: [
    { kind: 'known', id: 'per-task', amount: { period: 'task', amount: numericDraft('10') }, share: numericDraft('50') },
    { kind: 'known', id: 'monthly', amount: { period: 'month', amount: numericDraft('1000') }, share: numericDraft('50') },
  ] };
  for (const [change, expected] of [[-100, 0], [-50, 500], [0, 1000], [100, 2000]] as const) {
    const scenario = { ...custom('95', 0), correctionChangePercent: numericDraft(String(change)) };
    const hypothetical = calculateWhatIf(input, evaluateEstimate(input), scenario)!;
    expect(hypothetical.categories.correctionsFallback.month).toEqual({ kind: 'complete', value: new Decimal(expected) });
    expect(hypothetical.categories.correctionsFallback.taskPart).toEqual({ kind: 'complete', value: new Decimal(expected / 200) });
    expect(hypothetical.categories.correctionsFallback.monthPart).toEqual({ kind: 'complete', value: new Decimal(expected / 2) });
  }
  input.categories.correctionsFallback.excluded = true;
  expect(calculateWhatIf(input, evaluateEstimate(input), { ...custom('95', 0), correctionChangePercent: numericDraft('100') })?.categories.correctionsFallback.month).toEqual({ kind: 'complete', value: new Decimal(0) });
});

test('invalid correction adjustments do not produce a hypothetical estimate', () => {
  const input = report();
  for (const change of [-101, 101, NaN, Infinity]) {
    expect(calculateWhatIf(input, evaluateEstimate(input), { ...custom(), correctionChangePercent: numericDraft(String(change)) })).toBeNull();
  }
});

test('task-only corrections need no invented monthly volume', () => {
  const input = createEstimate();
  for (const id of categories) input.categories[id].source = {
    kind: 'total', amount: { period: 'task', amount: numericDraft(id === 'aiModelUsage' ? '1' : id === 'correctionsFallback' ? '2' : '0') }, share: numericDraft('100'),
  };
  input.acceptance = { basis: 'rate', percent: numericDraft('80') };
  const scenario = { ...custom(), correctionChangePercent: numericDraft('50'), acceptance: input.acceptance, tasksAtStart: null };
  const hypothetical = calculateWhatIf(input, evaluateEstimate(input), scenario)!;
  expect(hypothetical.costPerAcceptedTask).toEqual({ kind: 'complete', value: new Decimal(4.375) });
  expect(hypothetical.monthTotal.kind).toBe('unknown');
  expect(evaluateEstimate(input).costPerAcceptedTask).toEqual({ kind: 'complete', value: new Decimal(3.75) });
});

test('excluded cost targets stay excluded in all presets', () => {
  const input = report();
  input.categories.aiModelUsage.excluded = true;
  expect(calculateWhatIf(input, evaluateEstimate(input), 'model-half')?.monthTotal).toEqual({ kind: 'complete', value: new Decimal(7800) });
  expect(calculateWhatIf(input, evaluateEstimate(input), 'model-free')?.monthTotal).toEqual({ kind: 'complete', value: new Decimal(7800) });
  input.categories.aiModelUsage.excluded = false;
  input.categories.humanWork.excluded = true;
  expect(calculateWhatIf(input, evaluateEstimate(input), 'human-work-down-20')?.monthTotal).toEqual({ kind: 'complete', value: new Decimal(3000) });
});

test('making a dominant model free re-sums other costs instead of subtracting from the aggregate', () => {
  const input = report({ aiModelUsage: 1e30, findingInformation: 100, infrastructure: 100, automatedChecks: 100, humanWork: 100, correctionsFallback: 100, downstreamConsequences: 100 });
  expect(calculateWhatIf(input, evaluateEstimate(input), 'model-free')).toMatchObject({ monthTotal: { value: new Decimal(600) }, costPerAcceptedTask: { value: new Decimal(600).div(95) } });
});

test('task-only and mixed monthly contributions use the original acceptance authority', () => {
  const input = createEstimate();
  for (const id of categories) input.categories[id].source = { kind: 'total', amount: { period: 'task', amount: numericDraft(id === 'aiModelUsage' ? '1' : '0') }, share: numericDraft('100') };
  input.acceptance = { basis: 'rate', percent: numericDraft('80') };
  const original = evaluateEstimate(input);
  expect(calculateWhatIf(input, original, 'model-half')).toMatchObject({ taskTotal: { value: new Decimal(0.5) }, costPerAcceptedTask: { value: new Decimal(0.625) } });

  expect(calculateWhatIf(input, original, 'model-free')?.monthTotal.kind).toBe('unknown');
  input.categories.aiModelUsage.source = {
    kind: 'total', amount: { period: 'month', amount: numericDraft('0') }, share: numericDraft('100'),
  };
  expect(calculateWhatIf(input, evaluateEstimate(input), 'model-free')?.monthTotal).toEqual({ kind: 'complete', value: new Decimal(0) });

  input.tasksPerMonth = numericDraft('1000');
  input.categories.aiModelUsage.source = { kind: 'items', items: [
    { kind: 'known', id: 'activity', amount: { period: 'task', amount: numericDraft('1') }, share: numericDraft('100') },
    { kind: 'known', id: 'bill', amount: { period: 'month', amount: numericDraft('200') }, share: numericDraft('100') },
  ] };
  expect(calculateWhatIf(input, evaluateEstimate(input), 'model-half')).toMatchObject({ taskTotal: { value: new Decimal(0.6) }, monthTotal: { value: new Decimal(600) }, costPerAcceptedTask: { value: new Decimal(0.6).div(0.8) } });
  expect(calculateWhatIf(input, evaluateEstimate(input), { kind: 'price-acceptance', modelChangePercent: numericDraft('-50'), humanWorkChangePercent: numericDraft('0'), correctionChangePercent: numericDraft('0'), tasksAtStart: 1000, acceptance: { basis: 'rate', percent: numericDraft('50') } })).toMatchObject({ costPerAcceptedTask: { value: new Decimal(1.2) } });
});

test('unknown, invalid and overflowing actual estimates do not preview a fabricated comparison', () => {
  for (const value of [null, -1, Infinity]) {
    const input = report({ aiModelUsage: value });
    expect(calculateWhatIf(input, evaluateEstimate(input), 'model-half')).toBeNull();
  }
  for (const accepted of ['', '0', '1.5', '9007199254740992']) {
    const input = report(); input.acceptance = { basis: 'counts', accepted: numericDraft(accepted) };
    expect(calculateWhatIf(input, evaluateEstimate(input), 'model-half')).toBeNull();
  }
  const overflowing = report({ aiModelUsage: Number.MAX_VALUE, findingInformation: Number.MAX_VALUE });
  expect(calculateWhatIf(overflowing, evaluateEstimate(overflowing), 'model-half')).toBeNull();
});

test('invalid custom reductions and actual-count hypotheses stay invalid', () => {
  const input = report(); const actual = evaluateEstimate(input);
  for (const reduction of [-101, 101, NaN, Infinity]) expect(calculateWhatIf(input, actual, custom('93', reduction))).toBeNull();
  for (const count of ['-1', '101', '1.5', '9007199254740992']) expect(calculateWhatIf(input, actual, custom(count))).toBeNull();
});

test('an inconsistent caller snapshot cannot turn missing cost parts into a numeric hypothesis', () => {
  const input = report(); const actual = evaluateEstimate(input);
  const missingTask = { ...actual, categories: { ...actual.categories, aiModelUsage: { ...actual.categories.aiModelUsage, taskPart: { kind: 'unknown' as const } } } };
  const missingMonth = { ...actual, categories: { ...actual.categories, aiModelUsage: { ...actual.categories.aiModelUsage, monthPart: { kind: 'unknown' as const } } } };
  expect(calculateWhatIf(input, missingTask, 'model-half')).toBeNull();
  expect(calculateWhatIf(input, missingMonth, 'model-half')).toBeNull();
});
