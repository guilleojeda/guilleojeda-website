import { expect, test } from 'vitest';
import { createEstimate, numericDraft } from './estimate';
import { createEstimateEditor, editEstimate } from './estimateEditor';

test('progressive edits restore only the original inputs from the same field', () => {
  const field = Symbol();
  const initial = createEstimateEditor(createEstimate('USD'), 'example');
  const authored = editEstimate(initial, { type: 'display-period', categoryId: 'humanWork', period: 'month' });
  const edit = { field, startingValue: '50' };
  const replace = (amount: string) => ({
    type: 'change' as const,
    action: { type: 'replace-task-rollup' as const, categoryId: 'humanWork' as const, amount: numericDraft(amount) },
    edited: true,
    edit,
  });
  const partial = editEstimate(editEstimate(authored, replace('5')), replace('51'));
  expect(partial.displayPeriods.humanWork).toBe('task');
  expect(partial.provenance).toBe('edited-example');
  expect(partial.estimate.categories.humanWork.source).toMatchObject({ amount: { amount: { value: '51' } } });
  expect(editEstimate(partial, { type: 'finish-number', field: Symbol() })).toBe(partial);
  expect(editEstimate(partial, { type: 'restore-number', field: Symbol() })).toBe(partial);
  expect(editEstimate(partial, { type: 'restore-number', field })).toEqual(authored);
});

test('following an edit with a separate mutation or reset cannot revive its original inputs', () => {
  const field = Symbol();
  const initial = createEstimateEditor(createEstimate('USD'), 'example');
  const partial = editEstimate(initial, {
    type: 'change',
    action: { type: 'set-acceptance-rate', draft: numericDraft('2') },
    edited: true,
    edit: { field, startingValue: '29' },
  });
  const currency = editEstimate(partial, {
    type: 'change', action: { type: 'set-currency', value: 'CAD' }, edited: true, edit: undefined,
  });
  expect(editEstimate(currency, { type: 'restore-number', field })).toMatchObject({
    estimate: { currency: 'CAD', acceptance: { percent: { value: '2' } } },
    provenance: 'edited-example',
  });
  const reset = editEstimate(partial, { type: 'reset', estimate: createEstimate('JPY'), provenance: 'fresh' });
  expect(editEstimate(reset, { type: 'restore-number', field })).toEqual({
    estimate: createEstimate('JPY'), provenance: 'fresh', displayPeriods: {},
  });
});
