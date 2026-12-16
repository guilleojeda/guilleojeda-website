import {
  calculatedAmount,
  Decimal,
  parseCount,
  parseNonnegative,
  type CalculationAmount,
  type DraftNumber,
} from './calculations';
import { t } from './i18n';

export type LaborCategory = 'Human work' | 'Corrections and manual fallback';
export type LaborWorkType = 'Correction' | 'Manual fallback' | 'External fee';
export type LaborRateMode = 'shared' | 'custom';
export type LaborPeriod = 'task' | 'month';
export type LaborPeriodKey = 'humanWork' | 'correction' | 'manualFallback' | 'externalFee';
export type LaborField =
  | 'items'
  | 'minutes'
  | 'correctionItems'
  | 'extraMinutes'
  | 'fallbackItems'
  | 'remainingMinutes'
  | 'customHourlyRate'
  | 'feeAmount';

export type LaborNumberDraft = {
  value: string;
  invalid: boolean;
  touched: boolean;
};

export type LaborEntry = {
  id: number;
  workType: LaborWorkType;
  rateMode: LaborRateMode;
  periods: Record<LaborPeriodKey, LaborPeriod>;
  fields: Record<LaborField, LaborNumberDraft>;
};

export type LaborRateDraft = Pick<LaborNumberDraft, 'value' | 'invalid'>;

export const minutesPerHour = 60;
export const laborNumeratorLimit = new Decimal(Number.MAX_VALUE).times(minutesPerHour);

type LaborCalculation = {
  period: LaborPeriod;
  /** Cost multiplied by the minutes per hour, before the hour conversion. */
  numerator: CalculationAmount;
  errors: Partial<Record<LaborField, string>>;
};

const countError = t(
  'Enter a nonnegative whole number within the supported range.',
  'Ingresá un número entero no negativo dentro del rango admitido.',
);
const numberError = t('Enter a nonnegative finite number.', 'Ingresá un número finito no negativo.');

function emptyDraft(): LaborNumberDraft {
  return { value: '', invalid: false, touched: false };
}

function emptyFields(): Record<LaborField, LaborNumberDraft> {
  return {
    items: emptyDraft(),
    minutes: emptyDraft(),
    correctionItems: emptyDraft(),
    extraMinutes: emptyDraft(),
    fallbackItems: emptyDraft(),
    remainingMinutes: emptyDraft(),
    customHourlyRate: emptyDraft(),
    feeAmount: emptyDraft(),
  };
}

export function createLaborEntry(id: number, category: LaborCategory, example = false): LaborEntry {
  const entry: LaborEntry = {
    id,
    workType: 'Correction',
    rateMode: 'shared',
    periods: { humanWork: 'task', correction: 'task', manualFallback: 'task', externalFee: 'month' },
    fields: emptyFields(),
  };
  if (example) {
    if (category === 'Human work') {
      entry.periods.humanWork = 'month';
      entry.fields.items.value = '100';
      entry.fields.minutes.value = '60';
    } else {
      entry.periods.correction = 'month';
      entry.fields.correctionItems.value = '20';
      entry.fields.extraMinutes.value = '120';
    }
  }
  return entry;
}

export function createLaborEntries(category: LaborCategory, example = false): LaborEntry[] {
  return [createLaborEntry(1, category, example)];
}

export function parseLaborRateDraft(draft: LaborRateDraft): DraftNumber {
  return draft.invalid ? { kind: 'invalid' } : parseNonnegative(draft.value);
}

function parseField(draft: LaborNumberDraft, parser: 'count' | 'number'): DraftNumber {
  if (draft.invalid) return { kind: 'invalid' };
  return parser === 'count' ? parseCount(draft.value) : parseNonnegative(draft.value);
}

type ActiveField = { field: LaborField; parser: 'count' | 'number' };

export function laborPeriod(entry: LaborEntry, category: LaborCategory): LaborPeriod {
  if (category === 'Human work') return entry.periods.humanWork;
  if (entry.workType === 'Correction') return entry.periods.correction;
  if (entry.workType === 'Manual fallback') return entry.periods.manualFallback;
  return entry.periods.externalFee;
}

function activeFields(entry: LaborEntry, category: LaborCategory, period: LaborPeriod): ActiveField[] {
  const frequencyParser = period === 'month' ? 'count' : 'number';
  if (category === 'Human work') {
    return [
      { field: 'items', parser: frequencyParser },
      { field: 'minutes', parser: 'number' },
      ...(entry.rateMode === 'custom' ? [{ field: 'customHourlyRate' as const, parser: 'number' as const }] : []),
    ];
  }
  if (entry.workType === 'Correction') {
    return [
      { field: 'correctionItems', parser: frequencyParser },
      { field: 'extraMinutes', parser: 'number' },
      ...(entry.rateMode === 'custom' ? [{ field: 'customHourlyRate' as const, parser: 'number' as const }] : []),
    ];
  }
  if (entry.workType === 'Manual fallback') {
    return [
      { field: 'fallbackItems', parser: frequencyParser },
      { field: 'remainingMinutes', parser: 'number' },
      ...(entry.rateMode === 'custom' ? [{ field: 'customHourlyRate' as const, parser: 'number' as const }] : []),
    ];
  }
  return [{ field: 'feeAmount', parser: 'number' }];
}

function valueOf(values: Partial<Record<LaborField, DraftNumber>>, field: LaborField): Decimal {
  return (values[field] as { value: Decimal }).value;
}

export function calculateLaborEntry(
  entry: LaborEntry,
  category: LaborCategory,
  sharedRate: LaborRateDraft,
): LaborCalculation {
  const errors: LaborCalculation['errors'] = {};
  const period = laborPeriod(entry, category);
  const values: Partial<Record<LaborField, DraftNumber>> = {};
  let entryReady = true;
  let entryInvalid = false;

  for (const field of activeFields(entry, category, period)) {
    const parsed = parseField(entry.fields[field.field], field.parser);
    values[field.field] = parsed;
    if (!('value' in parsed)) {
      entryReady = false;
      if (parsed.kind === 'invalid') {
        entryInvalid = true;
        errors[field.field] = field.parser === 'count' ? countError : numberError;
      }
    }
  }

  let rate: DraftNumber | undefined;
  if (entry.workType !== 'External fee' && entry.rateMode === 'shared') {
    rate = parseLaborRateDraft(sharedRate);
    if (!('value' in rate)) {
      entryReady = false;
      if (rate.kind === 'invalid') entryInvalid = true;
    }
  } else if (entry.rateMode === 'custom' && entry.workType !== 'External fee') {
    rate = values.customHourlyRate;
  }

  if (!entryReady) return { period, numerator: { kind: entryInvalid ? 'invalid' : 'unknown' }, errors };

  if (entry.workType === 'External fee') {
    const amount = valueOf(values, 'feeAmount').times(minutesPerHour);
    return { period, numerator: calculatedAmount(amount, laborNumeratorLimit), errors };
  }
  const itemsField = category === 'Human work'
    ? 'items'
    : entry.workType === 'Correction' ? 'correctionItems' : 'fallbackItems';
  const minutesField = category === 'Human work'
    ? 'minutes'
    : entry.workType === 'Correction' ? 'extraMinutes' : 'remainingMinutes';
  const amount = valueOf(values, itemsField)
    .times(valueOf(values, minutesField))
    .times((rate as { value: Decimal }).value);
  return { period, numerator: calculatedAmount(amount, laborNumeratorLimit), errors };
}
