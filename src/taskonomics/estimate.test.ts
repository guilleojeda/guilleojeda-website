import { Decimal } from './calculations';
import { describe, expect, it } from 'vitest';
import { calculateEffects, createConsequenceEntry } from './effects';
import { createInferenceEntry, projectInferencePrice } from './inference';
import {
  categoryIds,
  categoryLabels,
  createEstimate,
  estimateReducer,
  evaluateEstimate,
  numericDraft,
  type CategoryId,
  type CategorySource,
  type Estimate,
  type EstimateItem,
} from './estimate';
import { calculateLaborEntry, createLaborEntry, createLaborEntries, parseLaborRateDraft } from './labor';
import { createServiceCharge, projectServicePrice } from './serviceCosts';

const draft = numericDraft;

function total(value: string, period: 'task' | 'month' = 'task', share = '100'): Extract<CategorySource, { kind: 'total' }> {
  return { kind: 'total', amount: { amount: draft(value), period }, share: draft(share) };
}

function known(id: string, value: string, period: 'task' | 'month', share = '100'): EstimateItem {
  return { id, kind: 'known', amount: { amount: draft(value), period }, share: draft(share) };
}

function setSource(estimate: Estimate, categoryId: CategoryId, source: CategorySource): Estimate {
  return estimateReducer(estimate, { type: 'set-category-source', categoryId, source });
}

function setTasks(estimate: Estimate, value: string): Estimate {
  return estimateReducer(estimate, { type: 'set-tasks-per-month', draft: draft(value) });
}

function setRate(estimate: Estimate, value: string): Estimate {
  return estimateReducer(estimate, { type: 'set-acceptance-rate', draft: draft(value) });
}

function zeroEstimate(tasks = '100', rate = '80'): Estimate {
  let estimate = createEstimate();
  estimate = setTasks(estimate, tasks);
  estimate = setRate(estimate, rate);
  for (const categoryId of categoryIds) estimate = setSource(estimate, categoryId, total('0'));
  return estimate;
}

function countEstimate(tasks: string, accepted: string): Estimate {
  let estimate = createEstimate();
  estimate = setTasks(estimate, tasks);
  estimate = estimateReducer(estimate, { type: 'set-accepted-count', draft: draft(accepted) });
  for (const categoryId of categoryIds) estimate = setSource(estimate, categoryId, total('0'));
  return estimate;
}

function amount(value: { kind: string; value?: Decimal }): number {
  expect(value.kind).toBe('complete');
  return value.value!.toNumber();
}

describe('canonical estimate', () => {
  it('uses eight stable category IDs with separate display labels', () => {
    expect(categoryIds).toEqual([
      'aiModelUsage', 'findingInformation', 'infrastructure', 'automatedChecks',
      'humanWork', 'correctionsFallback', 'downstreamConsequences', 'additionalCosts',
    ]);
    expect(categoryLabels.infrastructure).toBe('Infrastructure');
    expect(categoryLabels.additionalCosts).toBe('Additional costs');
    expect(Object.keys(createEstimate().categories)).toEqual(categoryIds);
  });

  it('evaluates the original count-authored report and independent manual baseline', () => {
    let estimate = countEstimate('100', '95');
    estimate = setSource(estimate, 'aiModelUsage', total('2', 'task'));
    estimate = setSource(estimate, 'findingInformation', total('1', 'task'));
    estimate = setSource(estimate, 'infrastructure', {
      kind: 'items', items: [known('activity', '0.5', 'task'), known('fixed-bill', '450', 'month')],
    });
    estimate = setSource(estimate, 'automatedChecks', total('1', 'task'));
    estimate = setSource(estimate, 'humanWork', total('5000', 'month'));
    estimate = setSource(estimate, 'correctionsFallback', total('2000', 'month'));
    estimate = setSource(estimate, 'downstreamConsequences', total('100', 'month'));
    estimate = setSource(estimate, 'additionalCosts', total('0', 'task'));
    estimate = estimateReducer(estimate, { type: 'set-shared-hourly-rate', draft: draft('50') });
    estimate = estimateReducer(estimate, { type: 'set-manual-hours', draft: draft('8') });

    const result = evaluateEstimate(estimate);
    expect(amount(result.taskTotal)).toBe(80);
    expect(amount(result.monthTotal)).toBe(8000);
    expect(amount(result.costPerAcceptedTask)).toBeCloseTo(80 / 0.95, 12);
    expect(result.acceptance).toMatchObject({ basis: 'counts', accepted: 95, rate: new Decimal(0.95), percent: 95 });
    expect(result.manualBaseline).toEqual({ hours: '8', hourlyRate: new Decimal(50), cost: new Decimal(400) });
    expect(result.baseline).toEqual({ kind: 'complete', value: new Decimal(400) });

    const changed = evaluateEstimate(setTasks(estimate, '200'));
    expect(changed.acceptance).toMatchObject({ basis: 'counts', accepted: 95, rate: new Decimal(0.475) });
    expect(amount(changed.taskTotal)).toBe(42.25);
    expect(amount(changed.monthTotal)).toBe(8450);
    expect(amount(changed.costPerAcceptedTask)).toBeCloseTo(8450 / 95, 12);
  });

  it('calculates a task-only estimate without volume and keeps it independent of an invalid or zero count', () => {
    let estimate = zeroEstimate('', '80');
    estimate = setSource(estimate, 'aiModelUsage', total('36'));
    const countFree = evaluateEstimate(estimate);
    expect(countFree.taskTotal).toEqual({ kind: 'complete', value: new Decimal(36) });
    expect(countFree.monthTotal.kind).toBe('unknown');
    expect(countFree.costPerAcceptedTask).toEqual({ kind: 'complete', value: new Decimal(45) });
    expect(countFree.acceptance.expectedAccepted).toBeNull();

    const invalidCount = evaluateEstimate(setTasks(estimate, 'nope'));
    expect(invalidCount.tasksPerMonth.kind).toBe('invalid');
    expect(invalidCount.taskTotal).toEqual({ kind: 'complete', value: new Decimal(36) });
    expect(invalidCount.costPerAcceptedTask).toEqual({ kind: 'complete', value: new Decimal(45) });

    const zeroCount = evaluateEstimate(setTasks(estimate, '0'));
    expect(zeroCount.monthTotal).toEqual({ kind: 'complete', value: new Decimal(0) });
    expect(zeroCount.costPerAcceptedTask).toEqual({ kind: 'complete', value: new Decimal(45) });
    expect(zeroCount.acceptance.expectedAccepted).toBe(0);

    const withBill = setSource(setTasks(estimate, '0'), 'findingInformation', total('800', 'month'));
    const billOnly = evaluateEstimate(withBill);
    expect(billOnly.monthTotal).toEqual({ kind: 'complete', value: new Decimal(800) });
    expect(billOnly.taskTotal.kind).toBe('unknown');
    expect(billOnly.costPerAcceptedTask.kind).toBe('unknown');

    const countWithoutBillValue = setSource(countEstimate('100', '80'), 'aiModelUsage', total('', 'month'));
    expect(evaluateEstimate(countWithoutBillValue).costPerAcceptedTask.kind).toBe('unknown');
  });

  it('adds task and shared monthly items once, then replaces only that category rollup', () => {
    let estimate = zeroEstimate('1000', '80');
    estimate = setSource(estimate, 'infrastructure', {
      kind: 'items',
      items: [known('task-fee', '1', 'task'), known('shared-bill', '800', 'month', '25')],
    });
    const before = evaluateEstimate(estimate);
    expect(before.categories.infrastructure.taskPart).toEqual({ kind: 'complete', value: new Decimal(1) });
    expect(before.categories.infrastructure.monthPart).toEqual({ kind: 'complete', value: new Decimal(200) });
    expect(amount(before.categories.infrastructure.task)).toBe(1.2);
    expect(amount(before.categories.infrastructure.month)).toBe(1200);
    expect(amount(before.costPerAcceptedTask)).toBeCloseTo(1.5, 14);

    const reallocated = evaluateEstimate(setTasks(estimate, '2000'));
    expect(amount(reallocated.categories.infrastructure.task)).toBe(1.1);
    expect(amount(reallocated.categories.infrastructure.month)).toBe(2200);

    const replacement = estimateReducer(estimate, {
      type: 'replace-task-rollup', categoryId: 'infrastructure', amount: draft('2'),
    });
    expect(replacement.categories.infrastructure.source).toEqual(total('2'));
    expect(replacement.categories.humanWork.source).toEqual(estimate.categories.humanWork.source);
    const after = evaluateEstimate(replacement);
    expect(after.categories.infrastructure.taskPart).toEqual({ kind: 'complete', value: new Decimal(2) });
    expect(after.categories.infrastructure.monthPart).toEqual({ kind: 'complete', value: new Decimal(0) });
    expect(amount(after.categories.infrastructure.month)).toBe(2000);
    expect(amount(after.costPerAcceptedTask)).toBe(2.5);
  });

  it('retains known monthly spending when it cannot be allocated per task', () => {
    let estimate = zeroEstimate('', '80');
    estimate = setSource(estimate, 'infrastructure', total('800', 'month'));
    const noVolume = evaluateEstimate(estimate);
    expect(noVolume.monthTotal).toEqual({ kind: 'complete', value: new Decimal(800) });
    expect(noVolume.categories.infrastructure.task.kind).toBe('unknown');
    expect(noVolume.knownMonthSubtotal).toEqual({ kind: 'complete', value: new Decimal(800) });
    expect(noVolume.knownTaskSubtotal).toEqual({ kind: 'complete', value: new Decimal(0) });

    const allocated = evaluateEstimate(setTasks(estimate, '100'));
    expect(allocated.categories.infrastructure.task).toEqual({ kind: 'complete', value: new Decimal(8) });
    expect(allocated.costPerAcceptedTask).toEqual({ kind: 'complete', value: new Decimal(10) });
  });

  it('preserves count/rate authority through equivalent edits and projects expected counts without rounding', () => {
    let estimate = zeroEstimate('3', '50');
    const initial = evaluateEstimate(estimate);
    expect(initial.acceptance.expectedAccepted).toBe(1.5);
    const equivalentCount = estimateReducer(estimate, { type: 'set-accepted-count', draft: draft('1.50') });
    expect(equivalentCount).toBe(estimate);
    const blurredExpectedCount = estimateReducer(estimate, {
      type: 'set-accepted-count', draft: { ...draft('1.50'), touched: true },
    });
    expect(blurredExpectedCount.acceptance).toEqual({
      basis: 'rate', percent: { value: '50', invalid: false, touched: true },
    });
    const invalidExpectedCountEdit = estimateReducer(estimate, {
      type: 'set-accepted-count', draft: { ...draft('1.5'), invalid: true },
    });
    expect(invalidExpectedCountEdit.acceptance).toEqual({
      basis: 'counts', accepted: { value: '1.5', invalid: true, touched: false },
    });
    expect(evaluateEstimate(invalidExpectedCountEdit).costPerAcceptedTask.kind).toBe('invalid');
    const integerExpectedRate = zeroEstimate('4', '50');
    const invalidIntegerExpectedCount = estimateReducer(integerExpectedRate, {
      type: 'set-accepted-count', draft: { ...draft('2'), invalid: true },
    });
    const recoveredExpectedCount = estimateReducer(invalidIntegerExpectedCount, {
      type: 'set-accepted-count', draft: { ...draft('2'), touched: true },
    });
    expect(evaluateEstimate(recoveredExpectedCount).acceptance).toMatchObject({
      kind: 'complete', basis: 'counts', accepted: 2, rate: new Decimal(0.5),
    });

    estimate = estimateReducer(estimate, { type: 'set-accepted-count', draft: draft('2') });
    expect(estimate.acceptance).toEqual({ basis: 'counts', accepted: draft('2') });
    expect(evaluateEstimate(estimate).acceptance).toMatchObject({ basis: 'counts', accepted: 2, rate: new Decimal(2).div(3) });

    const countAuthored = countEstimate('3', '1');
    expect(estimateReducer(countAuthored, {
      type: 'set-accepted-count', draft: countAuthored.acceptance.basis === 'counts' ? countAuthored.acceptance.accepted : draft(''),
    })).toBe(countAuthored);
    const displayedPercent = 100 / 3;
    expect(evaluateEstimate(countAuthored).acceptance.percent).toBe(displayedPercent);
    const equivalentRate = estimateReducer(countAuthored, { type: 'set-acceptance-rate', draft: draft(String(displayedPercent)) });
    expect(equivalentRate).toBe(countAuthored);
    const blurredDisplayedRate = estimateReducer(countAuthored, {
      type: 'set-acceptance-rate', draft: { ...draft(String(displayedPercent)), touched: true },
    });
    expect(blurredDisplayedRate.acceptance).toEqual({
      basis: 'counts', accepted: { value: '1', invalid: false, touched: true },
    });
    const invalidDisplayedRateEdit = estimateReducer(countAuthored, {
      type: 'set-acceptance-rate', draft: { ...draft(String(displayedPercent)), invalid: true },
    });
    expect(invalidDisplayedRateEdit.acceptance).toEqual({
      basis: 'rate', percent: { value: String(displayedPercent), invalid: true, touched: false },
    });
    expect(evaluateEstimate(invalidDisplayedRateEdit).costPerAcceptedTask.kind).toBe('invalid');
    const recoveredDisplayedRate = estimateReducer(invalidDisplayedRateEdit, {
      type: 'set-acceptance-rate', draft: { ...draft(String(displayedPercent)), touched: true },
    });
    expect(evaluateEstimate(recoveredDisplayedRate).acceptance.kind).toBe('complete');
    const changedRate = estimateReducer(countAuthored, { type: 'set-acceptance-rate', draft: draft('50.00') });
    expect(changedRate.acceptance).toEqual({ basis: 'rate', percent: draft('50.00') });
    const alreadyCountAuthored = estimateReducer(countAuthored, { type: 'set-accepted-count', draft: draft('2') });
    expect(alreadyCountAuthored.acceptance).toEqual({ basis: 'counts', accepted: draft('2') });

    const overLimitRate = setRate(zeroEstimate('3', '101'), '101');
    expect(estimateReducer(overLimitRate, { type: 'set-accepted-count', draft: draft('2') }).acceptance.basis).toBe('counts');
    const invalidTaskRate = setRate(zeroEstimate('nope', '80'), '80');
    expect(estimateReducer(invalidTaskRate, { type: 'set-accepted-count', draft: draft('2') }).acceptance.basis).toBe('counts');
    const invalidRate = estimateReducer(setRate(zeroEstimate('3', '80'), '80'), {
      type: 'set-acceptance-rate', draft: { ...draft('50'), invalid: true },
    });
    expect(invalidRate.acceptance.basis).toBe('rate');
    expect(evaluateEstimate(invalidRate).acceptance).toMatchObject({
      kind: 'invalid', error: expect.stringMatching(/rate/i),
    });
    expect(evaluateEstimate(overLimitRate).acceptance).toMatchObject({ kind: 'invalid', percent: 101 });

    const countInvalidN = setTasks(countEstimate('3', '1'), 'bad');
    expect(evaluateEstimate(countInvalidN).acceptance.kind).toBe('invalid');
    expect(setRate(countInvalidN, '50').acceptance.basis).toBe('rate');
    const countInvalidA = estimateReducer(countEstimate('3', '1'), { type: 'set-accepted-count', draft: draft('1.5') });
    expect(evaluateEstimate(countInvalidA).acceptance.kind).toBe('invalid');
    expect(setRate(countInvalidA, '50').acceptance.basis).toBe('rate');
    const countOverAccepted = estimateReducer(countEstimate('3', '1'), { type: 'set-accepted-count', draft: draft('4') });
    expect(setRate(countOverAccepted, '50').acceptance.basis).toBe('rate');
    expect(setRate(countEstimate('0', '0'), '50').acceptance.basis).toBe('rate');
    const unknownCounts = estimateReducer(setTasks(createEstimate(), '3'), { type: 'set-accepted-count', draft: draft('') });
    expect(evaluateEstimate(unknownCounts).acceptance.kind).toBe('unknown');
    const zeroCounts = evaluateEstimate(countEstimate('0', '0'));
    expect(zeroCounts.acceptance).toMatchObject({ kind: 'complete', accepted: 0, rate: null, percent: null });

    const fractionalActual = estimateReducer(setRate(zeroEstimate('3', '40'), '40'), {
      type: 'set-accepted-count', draft: draft('1.5'),
    });
    expect(fractionalActual.acceptance).toMatchObject({ basis: 'counts', accepted: { value: '1.5' } });
    expect(evaluateEstimate(fractionalActual).acceptance.kind).toBe('invalid');

    const percentAboveLimit = setRate(zeroEstimate('100', '100.01'), '100.01');
    const touchedPercent = estimateReducer(percentAboveLimit, {
      type: 'set-acceptance-rate', draft: { ...draft('100.01'), touched: true },
    });
    expect(touchedPercent.acceptance).toEqual({ basis: 'rate', percent: { value: '100.01', invalid: false, touched: true } });
    expect(evaluateEstimate(touchedPercent).acceptance.kind).toBe('invalid');

    const invalidCount = countEstimate('100', '101');
    const touchedCount = estimateReducer(invalidCount, {
      type: 'set-accepted-count', draft: { ...draft('101'), touched: true },
    });
    expect(touchedCount.acceptance).toEqual({ basis: 'counts', accepted: { value: '101', invalid: false, touched: true } });
    const blurredInvalidRateProjection = estimateReducer(invalidCount, {
      type: 'set-acceptance-rate', draft: { ...draft(''), touched: true },
    });
    expect(blurredInvalidRateProjection.acceptance).toEqual({
      basis: 'counts', accepted: { value: '101', invalid: false, touched: true },
    });
    expect(estimateReducer(blurredInvalidRateProjection, {
      type: 'set-acceptance-rate', draft: { ...draft(''), touched: true },
    })).toBe(blurredInvalidRateProjection);
    expect(evaluateEstimate(blurredInvalidRateProjection).acceptance.kind).toBe('invalid');

    const invalidNativeNumber = estimateReducer(countEstimate('3', '1'), {
      type: 'set-accepted-count', draft: { ...draft('1'), invalid: true },
    });
    expect(invalidNativeNumber.acceptance).toEqual({
      basis: 'counts', accepted: { value: '1', invalid: true, touched: false },
    });
    const recoveredNativeNumber = estimateReducer(invalidNativeNumber, {
      type: 'set-accepted-count', draft: { ...draft('1'), touched: true },
    });
    expect(recoveredNativeNumber.acceptance).toEqual({
      basis: 'counts', accepted: { value: '1', invalid: false, touched: true },
    });
    const blurredInvalidCountProjection = estimateReducer(invalidNativeNumber, {
      type: 'set-acceptance-rate', draft: { ...draft(''), touched: true },
    });
    expect(blurredInvalidCountProjection.acceptance).toEqual({
      basis: 'counts', accepted: { value: '1', invalid: true, touched: true },
    });
  });

  it('keeps zero, unknown, invalid, exclusion, and validation precedence distinct', () => {
    const blank = evaluateEstimate(createEstimate());
    expect(blank.taskTotal.kind).toBe('unknown');

    let estimate = zeroEstimate('100', '80');
    estimate = setSource(estimate, 'additionalCosts', total('0', 'task', '0'));
    expect(evaluateEstimate(estimate).categories.additionalCosts.task).toEqual({ kind: 'complete', value: new Decimal(0) });

    estimate = setSource(estimate, 'infrastructure', total('-1'));
    expect(evaluateEstimate(estimate).taskTotal.kind).toBe('invalid');
    const excluded = estimateReducer(estimate, {
      type: 'set-category-excluded', categoryId: 'infrastructure', excluded: true,
    });
    expect(evaluateEstimate(excluded).taskTotal).toEqual({ kind: 'complete', value: new Decimal(0) });
    expect(evaluateEstimate(excluded).categories.infrastructure.errors).toEqual({});

    const emptyItems = setSource(zeroEstimate(), 'additionalCosts', { kind: 'items', items: [] });
    expect(evaluateEstimate(emptyItems).categories.additionalCosts.task.kind).toBe('unknown');

    const unknownItem = setSource(zeroEstimate(), 'additionalCosts', {
      kind: 'items', items: [known('blank-item', '', 'task')],
    });
    expect(evaluateEstimate(unknownItem).categories.additionalCosts.task.kind).toBe('unknown');

    const invalidItemAmount = setSource(zeroEstimate(), 'additionalCosts', {
      kind: 'items', items: [known('invalid-item', '-1', 'task')],
    });
    expect(evaluateEstimate(invalidItemAmount).categories.additionalCosts.task.kind).toBe('invalid');

    const invalidShare = setSource(zeroEstimate(), 'additionalCosts', total('', 'task', '101'));
    expect(evaluateEstimate(invalidShare).categories.additionalCosts.task.kind).toBe('invalid');
    expect(evaluateEstimate(invalidShare).categories.additionalCosts.errors.total?.share).toMatch(/share/);

    const invalidAmount = setSource(zeroEstimate(), 'additionalCosts', total('-1'));
    expect(evaluateEstimate(invalidAmount).categories.additionalCosts.errors.total?.amount).toMatch(/amount/);

    const nativeInvalid = total('10');
    nativeInvalid.amount.amount.invalid = true;
    const invalidDraft = setSource(zeroEstimate(), 'additionalCosts', nativeInvalid);
    expect(evaluateEstimate(invalidDraft).categories.additionalCosts.task.kind).toBe('invalid');

    const missingShare = setSource(zeroEstimate(), 'additionalCosts', total('10', 'task', ''));
    expect(evaluateEstimate(missingShare).categories.additionalCosts.task.kind).toBe('unknown');

    const invalidItemShare = setSource(zeroEstimate(), 'additionalCosts', {
      kind: 'items', items: [known('bad-share', '10', 'task', '101')],
    });
    expect(evaluateEstimate(invalidItemShare).categories.additionalCosts.errors['bad-share']?.share).toMatch(/share/);
  });

  it('reports invalid workload counts ahead of unknown values only for required periodic projections', () => {
    const unknownTask = evaluateEstimate(setSource(
      zeroEstimate('-1', '80'), 'findingInformation', total('', 'task'),
    ));
    expect(unknownTask.categories.findingInformation.task.kind).toBe('unknown');
    expect(unknownTask.categories.findingInformation.month.kind).toBe('invalid');

    const missingService = createServiceCharge(41, 'Finding information');
    missingService.fields.average.value = '';
    missingService.fields.unitPrice.value = '0.05';
    const unknownServiceEstimate = setSource(zeroEstimate('-1', '80'), 'findingInformation', {
      kind: 'items',
      items: [{ id: 'finding-usage', kind: 'service', category: 'Finding information', share: draft('100'), entry: missingService }],
    });
    const unknownService = evaluateEstimate(unknownServiceEstimate);
    expect(unknownService.categories.findingInformation.task.kind).toBe('unknown');
    expect(unknownService.categories.findingInformation.month.kind).toBe('invalid');
    const recoveredCount = evaluateEstimate(setTasks(unknownServiceEstimate, '100'));
    expect(recoveredCount.categories.findingInformation.month.kind).toBe('unknown');

    const unknownMonth = evaluateEstimate(setSource(
      zeroEstimate('-1', '80'), 'findingInformation', total('', 'month'),
    ));
    expect(unknownMonth.categories.findingInformation.task.kind).toBe('invalid');
    expect(unknownMonth.categories.findingInformation.month.kind).toBe('unknown');

    const knownMonth = evaluateEstimate(setSource(
      zeroEstimate('-1', '80'), 'findingInformation', total('800', 'month'),
    ));
    expect(knownMonth.categories.findingInformation.task.kind).toBe('invalid');
    expect(knownMonth.categories.findingInformation.month).toEqual({ kind: 'complete', value: new Decimal(800) });

    const zeroTask = evaluateEstimate(setSource(
      zeroEstimate('-1', '80'), 'findingInformation', total('0', 'task'),
    ));
    expect(zeroTask.categories.findingInformation.month).toEqual({ kind: 'complete', value: new Decimal(0) });

    const zeroMonth = evaluateEstimate(setSource(
      zeroEstimate('-1', '80'), 'findingInformation', total('0', 'month'),
    ));
    expect(zeroMonth.categories.findingInformation.task).toEqual({ kind: 'complete', value: new Decimal(0) });

    const taskOnly = evaluateEstimate(setSource(
      zeroEstimate('-1', '80'), 'aiModelUsage', total('36', 'task'),
    ));
    expect(taskOnly.monthTotal.kind).toBe('invalid');
    expect(taskOnly.costPerAcceptedTask).toEqual({ kind: 'complete', value: new Decimal(45) });
  });

  it('reports safe task and acceptance validation while retaining spending and baseline independence', () => {
    let estimate = zeroEstimate('3', '80');
    estimate = setSource(estimate, 'aiModelUsage', total('20'));
    const zeroRate = evaluateEstimate(setRate(estimate, '0'));
    expect(zeroRate.taskTotal).toEqual({ kind: 'complete', value: new Decimal(20) });
    expect(zeroRate.costPerAcceptedTask.kind).toBe('unknown');

    const zeroObserved = evaluateEstimate(countEstimate('10', '0'));
    expect(zeroObserved.monthTotal).toEqual({ kind: 'complete', value: new Decimal(0) });
    expect(zeroObserved.costPerAcceptedTask.kind).toBe('unknown');

    const acceptedExceeds = evaluateEstimate(countEstimate('3', '4'));
    expect(acceptedExceeds.acceptance.kind).toBe('invalid');
    expect(acceptedExceeds.costPerAcceptedTask.kind).toBe('invalid');

    estimate = estimateReducer(estimate, { type: 'set-shared-hourly-rate', draft: draft('50') });
    estimate = estimateReducer(estimate, { type: 'set-manual-hours', draft: draft('-1') });
    const baselineInvalid = evaluateEstimate(estimate);
    expect(baselineInvalid.baseline.kind).toBe('invalid');
    expect(baselineInvalid.baselineErrors).toEqual({ hours: 'Enter nonnegative finite manual hours.' });
    expect(baselineInvalid.manualBaseline).toBeNull();
    const invalidRateBaseline = evaluateEstimate(estimateReducer(estimate, {
      type: 'set-shared-hourly-rate', draft: draft('-2'),
    }));
    expect(invalidRateBaseline.baselineErrors.hourlyRate).toMatch(/hourly labor cost/);

    const invalidVolume = evaluateEstimate(setTasks(estimate, '1.2'));
    expect(invalidVolume.tasksPerMonth.kind).toBe('invalid');
    expect(invalidVolume.acceptance.kind).toBe('complete');
    expect(invalidVolume.costPerAcceptedTask).toEqual({ kind: 'complete', value: new Decimal(25) });
  });

  it('uses original counts for count-authored CVO and preserves independent rate-based task CVO', () => {
    let counts = countEstimate('100', '93');
    counts = setSource(counts, 'aiModelUsage', total('7900', 'month'));
    expect(evaluateEstimate(counts).costPerAcceptedTask).toEqual({ kind: 'complete', value: new Decimal(7900).div(93) });

    const largest = String(Number.MAX_VALUE);
    let countOverflow = countEstimate('8', '4');
    countOverflow = setSource(countOverflow, 'aiModelUsage', total(largest, 'month'));
    countOverflow = setSource(countOverflow, 'infrastructure', total(largest, 'month'));
    const countResult = evaluateEstimate(countOverflow);
    expect(countResult.taskTotal.kind).toBe('complete');
    expect(countResult.monthTotal.kind).toBe('invalid');
    expect(countResult.costPerAcceptedTask.kind).toBe('invalid');

    const rateOverflow = setRate(countOverflow, '40');
    const rateResult = evaluateEstimate(rateOverflow);
    expect(rateResult.monthTotal.kind).toBe('invalid');
    expect(rateResult.costPerAcceptedTask.kind).toBe('complete');
    expect(amount(rateResult.costPerAcceptedTask) / Number.MAX_VALUE).toBeCloseTo(0.625, 12);
  });

  it.each([
    ['3', '0.1', '0.003'],
    ['56', '50', '28'],
    ['100', '29', '29'],
    ['109', '100', '109'],
    ['750', '4.4', '33'],
    ['9007199254740990', '50', '4503599627370495'],
    ['9007199254740990', '100', '9007199254740990'],
  ])('projects exact ordinary acceptance at %s tasks and %s percent', (tasks, percent, accepted) => {
    const estimate = zeroEstimate(tasks, percent);
    expect(evaluateEstimate(estimate).acceptance.expectedAccepted).toBe(Number(accepted));
    expect(estimateReducer(estimate, { type: 'set-accepted-count', draft: draft(accepted) })).toBe(estimate);
  });

  it.each([
    ['100', '29', '29'],
    ['750', '33', '4.4'],
    ['9007199254740400', '2612087783874716', '29'],
    ['9007199254740400', '9007199254740400', '100'],
    ['9007199254740991', '9007199254740990', '99.99999999999999'],
  ])('projects %s tasks and %s observed acceptances as %s percent and keeps equivalent edits count-based', (tasks, accepted, percent) => {
    const estimate = countEstimate(tasks, accepted);
    expect(evaluateEstimate(estimate).acceptance.percent).toBe(Number(percent));
    expect(setRate(estimate, percent)).toBe(estimate);
  });

  it('keeps a fractional authored rate after entering the same expected count and changing volume', () => {
    const estimate = zeroEstimate('750', '4.4');
    const sameCount = estimateReducer(estimate, { type: 'set-accepted-count', draft: draft('33.0') });
    expect(evaluateEstimate(setTasks(sameCount, '1500')).acceptance).toMatchObject({
      basis: 'rate', percent: 4.4, expectedAccepted: 66,
    });
  });

  it('keeps CVO range overflow and a positive underflowed acceptance distinct from zero acceptance', () => {
    let estimate = setRate(zeroEstimate(), '1');
    estimate = setSource(estimate, 'aiModelUsage', total('1e308'));
    expect(evaluateEstimate(estimate).costPerAcceptedTask).toEqual({
      kind: 'invalid', reason: 'range', message: 'These values are too large for the supported range.',
    });

    estimate = setRate(estimate, '0');
    expect(evaluateEstimate(estimate).costPerAcceptedTask).toEqual({
      kind: 'unknown', message: 'A positive acceptance rate is required.',
    });

    estimate = setRate(estimate, '5e-324');
    estimate = setSource(estimate, 'aiModelUsage', total('1'));
    expect(evaluateEstimate(estimate).acceptance).toMatchObject({ kind: 'complete', percent: 5e-324, rate: new Decimal('5e-326'), expectedAccepted: 5e-324 });
    expect(evaluateEstimate(estimate).costPerAcceptedTask).toEqual({
      kind: 'invalid', reason: 'range', message: 'These values are too large for the supported range.',
    });

    estimate = setSource(estimate, 'aiModelUsage', total('0'));
    expect(evaluateEstimate(estimate).costPerAcceptedTask).toEqual({ kind: 'complete', value: new Decimal(0) });

    const tinyPercent = '3e-322';
    estimate = setRate(estimate, tinyPercent);
    estimate = setSource(estimate, 'aiModelUsage', total('1e-307'));
    const tinyAcceptance = evaluateEstimate(estimate);
    expect(tinyAcceptance.acceptance.expectedAccepted).toBe(Number(tinyPercent));
    expect(amount(tinyAcceptance.costPerAcceptedTask)).toBe(1e17 / 3);
    expect(estimateReducer(estimate, { type: 'set-accepted-count', draft: draft(tinyPercent) })).toBe(estimate);
  });

  it('evaluates raw inference, service, labor, and consequence items on their authored periods', () => {
    let estimate = zeroEstimate('100', '80');

    const taskModel = createInferenceEntry(1);
    taskModel.fields.callsPerItem.value = '25';
    taskModel.fields.inputAverage.value = '20000';
    taskModel.fields.inputPrice.value = '2';
    taskModel.fields.outputAverage.value = '5000';
    taskModel.fields.outputPrice.value = '8';
    const measuredModel = createInferenceEntry(2);
    measuredModel.quantityMode = 'measured';
    measuredModel.quantityPeriods.input = 'month';
    measuredModel.quantityPeriods.output = 'month';
    measuredModel.fields.inputTotal.value = '50000000';
    measuredModel.fields.inputPrice.value = '2';
    measuredModel.fields.outputTotal.value = '0';
    measuredModel.fields.outputPrice.value = '8';

    const service = createServiceCharge(3, 'Actions and workflow infrastructure');
    service.fields.average.value = '10';
    service.fields.unitPrice.value = '0.1';
    const bill = createServiceCharge(4, 'Actions and workflow infrastructure');
    bill.basis = 'allocated-bill';
    bill.fields.billAmount.value = '800';

    const human = createLaborEntry(5, 'Human work');
    human.periods.humanWork = 'month';
    human.fields.items.value = '100';
    human.fields.minutes.value = '60';
    const consequences = createConsequenceEntry(6);
    consequences.fields.incidents.value = '0.5';
    consequences.fields.incrementalCost.value = '100';
    consequences.fields.remediationCost.value = '0';

    estimate = setSource(estimate, 'aiModelUsage', {
      kind: 'items',
      items: [
        { id: 'task-model', kind: 'inference', period: 'task', share: draft('100'), entry: taskModel },
        { id: 'monthly-model', kind: 'inference', period: 'month', share: draft('100'), entry: measuredModel },
      ],
    });
    estimate = setSource(estimate, 'infrastructure', {
      kind: 'items',
      items: [
        { id: 'service', kind: 'service', category: 'Actions and workflow infrastructure', share: draft('100'), entry: service },
        { id: 'bill', kind: 'service', category: 'Actions and workflow infrastructure', share: draft('25'), entry: bill },
      ],
    });
    estimate = setSource(estimate, 'humanWork', {
      kind: 'items',
      items: [{ id: 'human', kind: 'labor', category: 'Human work', share: draft('100'), entry: human }],
    });
    estimate = setSource(estimate, 'downstreamConsequences', {
      kind: 'items',
      items: [{ id: 'consequence', kind: 'effects', share: draft('100'), entry: consequences }],
    });
    estimate = estimateReducer(estimate, { type: 'set-shared-hourly-rate', draft: draft('50') });

    const at100 = evaluateEstimate(estimate);
    expect(at100.categories.aiModelUsage.taskPart).toEqual({ kind: 'complete', value: new Decimal(2) });
    expect(at100.categories.aiModelUsage.monthPart).toEqual({ kind: 'complete', value: new Decimal(100) });
    expect(at100.categories.infrastructure.taskPart).toEqual({ kind: 'complete', value: new Decimal(1) });
    expect(at100.categories.infrastructure.monthPart).toEqual({ kind: 'complete', value: new Decimal(200) });
    expect(at100.categories.humanWork.monthPart).toEqual({ kind: 'complete', value: new Decimal(5000) });
    expect(at100.categories.downstreamConsequences.taskPart).toEqual({ kind: 'complete', value: new Decimal(50) });
    expect(amount(at100.categories.humanWork.task)).toBe(50);
    expect(amount(at100.categories.downstreamConsequences.month)).toBe(5000);

    const at200 = evaluateEstimate(setTasks(estimate, '200'));
    expect(at200.categories.humanWork.monthPart).toEqual({ kind: 'complete', value: new Decimal(5000) });
    expect(amount(at200.categories.humanWork.task)).toBe(25);
    expect(amount(at200.categories.aiModelUsage.month)).toBe(500);
    expect(amount(at200.categories.infrastructure.month)).toBe(400);

    const invalidModel = createInferenceEntry(9);
    invalidModel.fields.callsPerItem.value = '1';
    invalidModel.fields.inputAverage.value = '0';
    invalidModel.fields.inputPrice.value = '-1';
    invalidModel.fields.outputAverage.value = '0';
    invalidModel.fields.outputPrice.value = '0';
    const fieldErrorEstimate = setSource(zeroEstimate(), 'aiModelUsage', {
      kind: 'items', items: [{ id: 'invalid-model', kind: 'inference', period: 'task', share: draft('100'), entry: invalidModel }],
    });
    expect(evaluateEstimate(fieldErrorEstimate).categories.aiModelUsage.errors['invalid-model']?.inputPrice).toMatch(/finite/i);
  });

  it('keeps model-row overflow separate from a range overflow caused by combining rows', () => {
    function largeFiniteModel(id: number, quantity: string): ReturnType<typeof createInferenceEntry> {
      const entry = createInferenceEntry(id);
      entry.fields.callsPerItem.value = '1';
      entry.fields.inputAverage.value = quantity;
      entry.fields.inputPrice.value = '1e308';
      entry.fields.outputAverage.value = '0';
      entry.fields.outputPrice.value = '0';
      entry.units.input = 1;
      entry.priceUnits.input = 1;
      return entry;
    }

    const first = largeFiniteModel(1, '1');
    const second = largeFiniteModel(2, '1');
    let estimate = zeroEstimate();
    estimate = setSource(estimate, 'aiModelUsage', {
      kind: 'items',
      items: [
        { id: 'model-first', kind: 'inference', period: 'task', share: draft('100'), entry: first },
        { id: 'model-second', kind: 'inference', period: 'task', share: draft('100'), entry: second },
      ],
    });
    const aggregateOverflow = evaluateEstimate(estimate);
    expect(aggregateOverflow.categories.aiModelUsage.task.kind).toBe('invalid');
    expect(aggregateOverflow.inferenceRangeErrors).toEqual({ 'model-first': false, 'model-second': false });

    const rowOverflow = setSource(zeroEstimate(), 'aiModelUsage', {
      kind: 'items',
      items: [{ id: 'model-overflow', kind: 'inference', period: 'task', share: draft('100'), entry: largeFiniteModel(3, '2') }],
    });
    const rowResult = evaluateEstimate(rowOverflow);
    expect(rowResult.categories.aiModelUsage.task.kind).toBe('invalid');
    expect(rowResult.inferenceRangeErrors).toEqual({ 'model-overflow': true });
  });

  it('keeps monthly remediation separate when incident frequency changes basis', () => {
    let estimate = zeroEstimate('100', '80');
    const consequence = createConsequenceEntry(1);
    consequence.incidentPeriod = 'month';
    consequence.remediationPeriod = 'month';
    consequence.fields.incidents.value = '1';
    consequence.fields.incrementalCost.value = '100';
    consequence.fields.remediationCost.value = '500';
    const items = [{ id: 'consequence', kind: 'effects' as const, share: draft('100'), entry: consequence }];
    estimate = setSource(estimate, 'downstreamConsequences', { kind: 'items', items });

    const original = evaluateEstimate(estimate);
    expect(original.categories.downstreamConsequences.monthPart).toEqual({ kind: 'complete', value: new Decimal(600) });

    const editedEntry = {
      ...consequence,
      incidentPeriod: 'task' as const,
      fields: { ...consequence.fields, incidents: draft('0.02') },
    };
    const editedItems = [{ ...items[0]!, entry: editedEntry }];
    const at100 = evaluateEstimate(setSource(estimate, 'downstreamConsequences', { kind: 'items', items: editedItems }));
    expect(at100.categories.downstreamConsequences.taskPart).toEqual({ kind: 'complete', value: new Decimal(2) });
    expect(at100.categories.downstreamConsequences.monthPart).toEqual({ kind: 'complete', value: new Decimal(500) });
    expect(amount(at100.categories.downstreamConsequences.month)).toBe(700);

    const at200 = evaluateEstimate(setTasks(estimateReducer(
      estimate,
      { type: 'set-category-source', categoryId: 'downstreamConsequences', source: { kind: 'items', items: editedItems } },
    ), '200'));
    expect(at200.categories.downstreamConsequences.monthPart).toEqual({ kind: 'complete', value: new Decimal(500) });
    expect(amount(at200.categories.downstreamConsequences.month)).toBe(900);
  });

  it('retains separate periods for correction, fallback, and external-fee labor drafts', () => {
    let estimate = zeroEstimate('100', '80');
    const entry = createLaborEntry(1, 'Corrections and manual fallback');
    entry.periods.correction = 'month';
    entry.periods.manualFallback = 'task';
    entry.periods.externalFee = 'month';
    entry.fields.correctionItems.value = '20';
    entry.fields.extraMinutes.value = '120';
    entry.fields.fallbackItems.value = '0.5';
    entry.fields.remainingMinutes.value = '120';
    entry.fields.feeAmount.value = '400';
    const item = { id: 'labor', kind: 'labor' as const, category: 'Corrections and manual fallback' as const, share: draft('100'), entry };
    estimate = setSource(estimate, 'correctionsFallback', { kind: 'items', items: [item] });
    estimate = estimateReducer(estimate, { type: 'set-shared-hourly-rate', draft: draft('50') });

    const correction = evaluateEstimate(estimate);
    expect(correction.categories.correctionsFallback.monthPart).toEqual({ kind: 'complete', value: new Decimal(2000) });
    expect(correction.categories.correctionsFallback.taskPart).toEqual({ kind: 'complete', value: new Decimal(0) });

    const fallbackEntry = { ...entry, workType: 'Manual fallback' as const };
    const fallback = evaluateEstimate(setSource(estimate, 'correctionsFallback', {
      kind: 'items', items: [{ ...item, entry: fallbackEntry }],
    }));
    expect(fallback.categories.correctionsFallback.taskPart).toEqual({ kind: 'complete', value: new Decimal(50) });
    expect(fallback.categories.correctionsFallback.monthPart).toEqual({ kind: 'complete', value: new Decimal(0) });
    expect(fallbackEntry.periods.correction).toBe('month');

    const feeEntry = { ...entry, workType: 'External fee' as const };
    const fee = evaluateEstimate(setSource(estimate, 'correctionsFallback', {
      kind: 'items', items: [{ ...item, entry: feeEntry }],
    }));
    expect(fee.categories.correctionsFallback.monthPart).toEqual({ kind: 'complete', value: new Decimal(400) });
    expect(feeEntry.periods.manualFallback).toBe('task');
  });

  it('keeps consequence inputs independently complete, invalid, and finite', () => {
    const example = createConsequenceEntry(7, true);
    expect(example).toMatchObject({ incidentPeriod: 'month', remediationPeriod: 'month' });
    expect(example.fields).toMatchObject({
      incidents: { value: '1' }, incrementalCost: { value: '100' }, remediationCost: { value: '0' },
    });

    const incrementalInvalid = createConsequenceEntry(8);
    incrementalInvalid.fields.incidents.value = '';
    incrementalInvalid.fields.incrementalCost.value = 'bad';
    incrementalInvalid.fields.incrementalCost.invalid = true;
    incrementalInvalid.fields.remediationCost.value = '0';
    expect(calculateEffects([incrementalInvalid]).taskPart.kind).toBe('invalid');
    expect(calculateEffects([incrementalInvalid]).errors[8]?.incrementalCost).toMatch(/finite/i);

    const partial = createConsequenceEntry(1);
    partial.fields.incrementalCost.value = '100';
    partial.fields.remediationCost.value = '500';
    const unknown = calculateEffects([partial]);
    expect(unknown.taskPart.kind).toBe('unknown');
    expect(unknown.monthPart).toEqual({ kind: 'complete', value: new Decimal(500) });

    partial.fields.incidents.value = '-1';
    const invalidIncidents = calculateEffects([partial]);
    expect(invalidIncidents.taskPart.kind).toBe('invalid');
    expect(invalidIncidents.monthPart).toEqual({ kind: 'complete', value: new Decimal(500) });
    expect(invalidIncidents.errors[1]?.incidents).toMatch(/finite/i);
    expect(invalidIncidents.rangeError).toBe(false);

    const blankIncidentWithInvalidCost = createConsequenceEntry(10);
    blankIncidentWithInvalidCost.fields.incrementalCost.value = '-1';
    blankIncidentWithInvalidCost.fields.remediationCost.value = '0';
    expect(calculateEffects([blankIncidentWithInvalidCost]).taskPart.kind).toBe('invalid');
    expect(calculateEffects([blankIncidentWithInvalidCost]).errors[10]?.incrementalCost).toMatch(/finite/i);

    partial.fields.incidents.value = '1e308';
    partial.fields.incrementalCost.value = '1e308';
    const overflow = calculateEffects([partial]);
    expect(overflow.taskPart.kind).toBe('invalid');
    expect(overflow.monthPart).toEqual({ kind: 'complete', value: new Decimal(500) });
    expect(overflow.rangeError).toBe(true);

    const monthlyOverflow = createConsequenceEntry(9);
    monthlyOverflow.incidentPeriod = 'month';
    monthlyOverflow.fields.incidents.value = '1e308';
    monthlyOverflow.fields.incrementalCost.value = '1e308';
    monthlyOverflow.fields.remediationCost.value = '0';
    expect(calculateEffects([monthlyOverflow])).toMatchObject({ monthPart: { kind: 'invalid' }, rangeError: true });

    partial.fields.incidents.value = '1';
    partial.fields.incrementalCost.value = '100';
    partial.remediationPeriod = 'task';
    partial.fields.remediationCost.value = '500';
    expect(calculateEffects([partial]).taskPart).toEqual({ kind: 'complete', value: new Decimal(600) });
    partial.fields.remediationCost.value = '-1';
    expect(calculateEffects([partial]).taskPart.kind).toBe('invalid');
  });

  it('covers labor period, rate, work-type, and finite-range rules at the calculation boundary', () => {
    expect(createLaborEntries('Human work', true)[0]?.periods.humanWork).toBe('month');
    expect(createLaborEntry(2, 'Corrections and manual fallback', true).periods.correction).toBe('month');
    expect(parseLaborRateDraft({ value: '', invalid: false })).toEqual({ kind: 'unknown' });
    expect(parseLaborRateDraft({ value: '-1', invalid: true })).toEqual({ kind: 'invalid' });
    expect(parseLaborRateDraft({ value: '50', invalid: false })).toEqual({ value: new Decimal(50) });

    const custom = createLaborEntry(1, 'Corrections and manual fallback');
    custom.rateMode = 'custom';
    custom.fields.correctionItems.value = '0.5';
    custom.fields.extraMinutes.value = '10';
    custom.fields.customHourlyRate.value = '60';
    expect(calculateLaborEntry(custom, 'Corrections and manual fallback', { value: '-1', invalid: false })).toMatchObject({
      period: 'task', numerator: { kind: 'complete', value: new Decimal(300) },
    });

    custom.rateMode = 'shared';
    expect(calculateLaborEntry(custom, 'Corrections and manual fallback', { value: '', invalid: false }).numerator.kind).toBe('unknown');
    expect(calculateLaborEntry(custom, 'Corrections and manual fallback', { value: '-1', invalid: false }).numerator.kind).toBe('invalid');

    custom.periods.correction = 'month';
    custom.fields.correctionItems.value = '0.5';
    const fractionalMonth = calculateLaborEntry(custom, 'Corrections and manual fallback', { value: '60', invalid: false });
    expect(fractionalMonth.period).toBe('month');
    expect(fractionalMonth.numerator.kind).toBe('invalid');
    expect(fractionalMonth.errors.correctionItems).toMatch(/whole number/i);

    custom.rateMode = 'custom';
    custom.periods.correction = 'task';
    custom.fields.correctionItems.value = '1e308';
    custom.fields.extraMinutes.value = '1e308';
    custom.fields.customHourlyRate.value = '1e308';
    const overflow = calculateLaborEntry(custom, 'Corrections and manual fallback', { value: '50', invalid: false });
    expect(overflow.numerator).toMatchObject({ kind: 'invalid', message: expect.stringMatching(/range/i) });

    custom.periods.correction = 'month';
    custom.fields.correctionItems.invalid = true;
    const nativeInvalid = calculateLaborEntry(custom, 'Corrections and manual fallback', { value: '50', invalid: false });
    expect(nativeInvalid.errors.correctionItems).toMatch(/whole number/i);
    custom.fields.correctionItems.invalid = false;
    custom.periods.correction = 'task';
    custom.fields.correctionItems.value = '';
    custom.fields.extraMinutes.value = '10';
    expect(calculateLaborEntry(custom, 'Corrections and manual fallback', { value: '50', invalid: false }).numerator.kind).toBe('unknown');
    custom.fields.correctionItems.value = '1';
    custom.fields.extraMinutes.value = '-1';
    const invalidMinutes = calculateLaborEntry(custom, 'Corrections and manual fallback', { value: '50', invalid: false });
    expect(invalidMinutes.errors.extraMinutes).toMatch(/finite/i);

    const humanCustom = createLaborEntry(3, 'Human work');
    humanCustom.rateMode = 'custom';
    humanCustom.fields.items.value = '1';
    humanCustom.fields.minutes.value = '60';
    humanCustom.fields.customHourlyRate.value = '80';
    expect(calculateLaborEntry(humanCustom, 'Human work', { value: '', invalid: false }).numerator).toEqual({
      kind: 'complete', value: new Decimal(4800),
    });

    const customFallback = createLaborEntry(2, 'Corrections and manual fallback');
    customFallback.workType = 'Manual fallback';
    customFallback.rateMode = 'custom';
    customFallback.fields.fallbackItems.value = '0.5';
    customFallback.fields.remainingMinutes.value = '10';
    customFallback.fields.customHourlyRate.value = '60';
    expect(calculateLaborEntry(customFallback, 'Corrections and manual fallback', { value: '', invalid: false }).numerator).toEqual({
      kind: 'complete', value: new Decimal(300),
    });

    const items = [10, 11].map(id => {
      const entry = createLaborEntry(id, 'Corrections and manual fallback');
      entry.workType = 'External fee';
      entry.fields.feeAmount.value = String(Number.MAX_VALUE);
      return { id: String(id), kind: 'labor' as const, category: 'Corrections and manual fallback' as const, share: draft('100'), entry };
    });
    const feeOverflow = evaluateEstimate(setSource(zeroEstimate(), 'correctionsFallback', { kind: 'items', items }));
    expect(feeOverflow.categories.correctionsFallback.month).toMatchObject({
      kind: 'invalid', message: expect.stringMatching(/range/i),
    });
  });

  it('projects billing price units without changing their stored value or economics', () => {
    const inference = createInferenceEntry(1);
    inference.fields.callsPerItem.value = '1';
    inference.fields.inputAverage.value = '1';
    inference.fields.inputPrice.value = '2';
    inference.fields.outputAverage.value = '0';
    inference.fields.outputPrice.value = '0';
    inference.units.input = 1000;
    expect(projectInferencePrice(inference, 'input')).toBe('0.002');
    const inferenceBefore = evaluateEstimate(setSource(zeroEstimate(), 'aiModelUsage', {
      kind: 'items',
      items: [{ id: 'i', kind: 'inference', period: 'task', share: draft('100'), entry: inference }],
    }));
    expect(inference.fields.inputPrice.value).toBe('2');
    expect(amount(inferenceBefore.taskTotal)).toBeCloseTo(0.000002, 15);

    const service = createServiceCharge(1, 'Actions and workflow infrastructure');
    service.fields.average.value = '1';
    service.fields.unitPrice.value = '2';
    service.authoredPriceUnit = 1000000;
    service.priceUnit = 1000;
    expect(projectServicePrice(service)).toBe('0.002');
    const serviceResult = evaluateEstimate(setSource(zeroEstimate(), 'infrastructure', {
      kind: 'items',
      items: [{ id: 's', kind: 'service', category: 'Actions and workflow infrastructure', share: draft('100'), entry: service }],
    }));
    expect(amount(serviceResult.taskTotal)).toBeCloseTo(0.000002, 15);
  });

  it('applies cost factors without changing authored source strings', () => {
    let estimate = zeroEstimate('100', '50');
    estimate = setSource(estimate, 'aiModelUsage', total('100'));
    const hypothetical = evaluateEstimate(estimate, { aiModelUsage: 0.25 });
    expect(hypothetical.taskTotal).toEqual({ kind: 'complete', value: new Decimal(25) });
    expect(hypothetical.monthTotal).toEqual({ kind: 'complete', value: new Decimal(2500) });
    expect(hypothetical.costPerAcceptedTask).toEqual({ kind: 'complete', value: new Decimal(50) });
    expect(estimate.categories.aiModelUsage.source).toEqual(total('100'));

    const excluded = estimateReducer(estimate, { type: 'set-category-excluded', categoryId: 'aiModelUsage', excluded: true });
    expect(evaluateEstimate(excluded, { aiModelUsage: 0.25 }).taskTotal).toEqual({ kind: 'complete', value: new Decimal(0) });
  });

  it('supports currency, shared rate, manual hours, and category exclusion actions', () => {
    let estimate = createEstimate('EUR');
    estimate = estimateReducer(estimate, { type: 'set-currency', value: 'EUR' });
    expect(estimate.currency).toBe('EUR');
    estimate = estimateReducer(estimate, { type: 'set-currency', value: 'CAD' });
    expect(estimate.currency).toBe('CAD');
    estimate = estimateReducer(estimate, { type: 'set-shared-hourly-rate', draft: draft('42') });
    estimate = estimateReducer(estimate, { type: 'set-manual-hours', draft: draft('4') });
    expect(estimate.sharedHourlyRate.value).toBe('42');
    expect(estimate.manualHours.value).toBe('4');
    estimate = estimateReducer(estimate, { type: 'set-category-excluded', categoryId: 'humanWork', excluded: true });
    expect(estimate.categories.humanWork.excluded).toBe(true);
  });

  it('marks finite aggregate overflow invalid rather than fabricating a subtotal', () => {
    let estimate = zeroEstimate('2', '50');
    estimate = setSource(estimate, 'aiModelUsage', total(String(Number.MAX_VALUE)));
    estimate = setSource(estimate, 'infrastructure', total(String(Number.MAX_VALUE)));
    const result = evaluateEstimate(estimate);
    expect(result.taskTotal.kind).toBe('invalid');
    expect(result.knownTaskSubtotal.kind).toBe('invalid');
    expect(result.costPerAcceptedTask.kind).toBe('invalid');
  });
});
