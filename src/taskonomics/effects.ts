import {
  addCalculationAmounts,
  calculatedAmount,
  completeCalculationAmount,
  isRangeError,
  parseNonnegative,
  type CalculationAmount,
  type PeriodicCalculation,
} from './calculations';
import { t } from './i18n';

export type EffectsField = 'incidents' | 'incrementalCost' | 'remediationCost';
export type EffectsPeriod = 'task' | 'month';

export type EffectsDraft = {
  value: string;
  invalid: boolean;
  touched: boolean;
};

export type ConsequenceEntry = {
  id: number;
  incidentPeriod: EffectsPeriod;
  remediationPeriod: EffectsPeriod;
  fields: Record<EffectsField, EffectsDraft>;
};

export type EffectsCalculation = PeriodicCalculation<Record<number, Partial<Record<EffectsField, string>>>>;

const numberError = t('Enter a nonnegative finite number.', 'Ingresá un número finito no negativo.');

function blankDraft(): EffectsDraft {
  return { value: '', invalid: false, touched: false };
}

export function createConsequenceEntry(id: number, example = false): ConsequenceEntry {
  const fields: ConsequenceEntry['fields'] = {
    incidents: blankDraft(),
    incrementalCost: blankDraft(),
    remediationCost: blankDraft(),
  };

  if (example) {
    fields.incidents.value = '1';
    fields.incrementalCost.value = '100';
    fields.remediationCost.value = '0';
  }

  return {
    id,
    incidentPeriod: example ? 'month' : 'task',
    remediationPeriod: 'month',
    fields,
  };
}

export function calculateEffects(entries: ConsequenceEntry[]): EffectsCalculation {
  const errors: EffectsCalculation['errors'] = {};
  let taskPart: CalculationAmount = completeCalculationAmount(0);
  let monthPart: CalculationAmount = completeCalculationAmount(0);
  let rangeError = false;

  for (const entry of entries) {
    const entryErrors: Partial<Record<EffectsField, string>> = {};
    errors[entry.id] = entryErrors;
    const incidents = parseDraft(entry.fields.incidents);
    const incrementalCost = parseDraft(entry.fields.incrementalCost);
    const remediation = parseDraft(entry.fields.remediationCost);
    if (!('value' in incidents) && incidents.kind === 'invalid') entryErrors.incidents = numberError;
    if (!('value' in incrementalCost) && incrementalCost.kind === 'invalid') entryErrors.incrementalCost = numberError;
    if (!('value' in remediation) && remediation.kind === 'invalid') entryErrors.remediationCost = numberError;

    let incidentAmount: CalculationAmount;
    if (!('value' in incidents) || !('value' in incrementalCost)) {
      const invalidIncident = ('kind' in incidents && incidents.kind === 'invalid')
        || ('kind' in incrementalCost && incrementalCost.kind === 'invalid');
      incidentAmount = invalidIncident
        ? { kind: 'invalid' }
        : { kind: 'unknown' };
    } else {
      incidentAmount = calculatedAmount(incidents.value.times(incrementalCost.value));
    }

    const remediationAmount: CalculationAmount = 'value' in remediation
      ? completeCalculationAmount(remediation.value)
      : { kind: remediation.kind };

    if (entry.incidentPeriod === 'task') taskPart = addCalculationAmounts(taskPart, incidentAmount);
    else monthPart = addCalculationAmounts(monthPart, incidentAmount);
    if (entry.remediationPeriod === 'task') taskPart = addCalculationAmounts(taskPart, remediationAmount);
    else monthPart = addCalculationAmounts(monthPart, remediationAmount);
    if (isRangeError(taskPart) || isRangeError(monthPart)) rangeError = true;
  }

  return { taskPart, monthPart, errors, rangeError };
}

function parseDraft(draft: EffectsDraft) {
  return draft.invalid ? { kind: 'invalid' as const } : parseNonnegative(draft.value);
}
