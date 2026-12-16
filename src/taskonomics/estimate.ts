import {
  addCalculationAmounts,
  calculatedAmount,
  completeCalculationAmount as complete,
  parseCount,
  parseNonnegative,
  type CalculationAmount,
  type Decimal,
  type DraftNumber,
} from './calculations';
import type { InferenceEntry } from './inference';
import { calculateInferenceEntry } from './inference';
import type { ServiceCategory, ServiceCharge } from './serviceCosts';
import { calculateServiceCosts } from './serviceCosts';
import type { LaborCategory, LaborEntry, LaborRateDraft } from './labor';
import { calculateLaborEntry, laborNumeratorLimit, minutesPerHour } from './labor';
import type { ConsequenceEntry } from './effects';
import { calculateEffects } from './effects';
import type { InfrastructureCategory } from './infrastructureCategories';
import { resolveAwsQuote, type AwsServiceEntry } from './awsServiceEntries';
import { calculateAwsQuote, type AwsQuote } from './awsPricing';
import { t } from './i18n';

export const categoryIds = [
  'aiModelUsage',
  'findingInformation',
  'infrastructure',
  'automatedChecks',
  'humanWork',
  'correctionsFallback',
  'downstreamConsequences',
  'additionalCosts',
] as const;

export type CategoryId = typeof categoryIds[number];

export const categoryLabels: Record<CategoryId, string> = {
  aiModelUsage: t('AI model usage', 'Uso de modelos de IA'),
  findingInformation: t('Finding information', 'Búsqueda de información'),
  infrastructure: t('Infrastructure', 'Infraestructura'),
  automatedChecks: t('Automated checks', 'Controles automatizados'),
  humanWork: t('Human work', 'Trabajo humano'),
  correctionsFallback: t('Corrections & fallback', 'Correcciones y resolución manual'),
  downstreamConsequences: t('Downstream consequences', 'Consecuencias posteriores'),
  additionalCosts: t('Additional costs', 'Costos adicionales'),
};

export type NumericDraft = {
  value: string;
  invalid: boolean;
  touched: boolean;
};

export type Period = 'task' | 'month';

export type PeriodicInput = {
  amount: NumericDraft;
  period: Period;
};

export type AcceptanceInput =
  | { basis: 'counts'; accepted: NumericDraft }
  | { basis: 'rate'; percent: NumericDraft };

export type EstimateItem =
  | {
    id: string; kind: 'known'; amount: PeriodicInput; share: NumericDraft;
    infrastructureCategory?: InfrastructureCategory;
    retrievalCategory?: 'Other' | 'Specialized retrieval';
  }
  /** Average-mode total-call period; measured token periods live in the entry. */
  | { id: string; kind: 'inference'; period: Period; share: NumericDraft; entry: InferenceEntry }
  | { id: string; kind: 'service'; category: ServiceCategory; share: NumericDraft; entry: ServiceCharge }
  | { id: string; kind: 'aws'; share: NumericDraft; entry: AwsServiceEntry }
  | { id: string; kind: 'labor'; category: LaborCategory; share: NumericDraft; entry: LaborEntry }
  | { id: string; kind: 'effects'; share: NumericDraft; entry: ConsequenceEntry };

export type CategorySource =
  | { kind: 'total'; amount: PeriodicInput; share: NumericDraft }
  | { kind: 'items'; items: EstimateItem[] };

export type Estimate = {
  currency: string;
  tasksPerMonth: NumericDraft;
  acceptance: AcceptanceInput;
  categories: Record<CategoryId, { excluded: boolean; source: CategorySource }>;
  sharedHourlyRate: NumericDraft;
  manualHours: NumericDraft;
};

export type AmountResult = CalculationAmount;

export type Contribution = {
  taskPart: AmountResult;
  monthPart: AmountResult;
  /** True when an active source explicitly uses a monthly billing basis, including a zero amount. */
  hasMonthlySource?: boolean;
};

type ResolvedAwsQuote = AwsQuote & { sharePercent: string };

export type CategoryEvaluation = {
  taskPart: AmountResult;
  monthPart: AmountResult;
  hasMonthlySource: boolean;
  task: AmountResult;
  month: AmountResult;
  knownTaskSubtotal: AmountResult;
  knownMonthSubtotal: AmountResult;
  errors: Record<string, Record<string, string>>;
};

type AcceptanceFields = {
  basis: AcceptanceInput['basis'];
  rate: Decimal | null;
  accepted: number | null;
  expectedAccepted: number | null;
  percent: number | null;
};

export type AcceptanceEvaluation =
  | (AcceptanceFields & { kind: 'complete'; error?: never } & (
    | { basis: 'rate'; rate: Decimal; percent: number }
    | { basis: 'counts'; accepted: number }
  ))
  | (AcceptanceFields & { kind: 'unknown'; error?: string })
  | (AcceptanceFields & { kind: 'invalid'; error: string });

export type EstimateEvaluation = {
  tasksPerMonth: AmountResult;
  categories: Record<CategoryId, CategoryEvaluation>;
  inferenceRangeErrors: Record<string, boolean>;
  awsQuotes: Record<string, ResolvedAwsQuote>;
  taskTotal: AmountResult;
  monthTotal: AmountResult;
  knownTaskSubtotal: AmountResult;
  knownMonthSubtotal: AmountResult;
  acceptance: AcceptanceEvaluation;
  costPerAcceptedTask: AmountResult;
  baseline: AmountResult;
  baselineErrors: { hours?: string; hourlyRate?: string };
  manualBaseline: { hours: string; hourlyRate: Decimal; cost: Decimal } | null;
};

export type EstimateAction =
  | { type: 'set-currency'; value: string }
  | { type: 'set-tasks-per-month'; draft: NumericDraft }
  | { type: 'set-accepted-count'; draft: NumericDraft }
  | { type: 'set-acceptance-rate'; draft: NumericDraft }
  | { type: 'set-shared-hourly-rate'; draft: NumericDraft }
  | { type: 'set-manual-hours'; draft: NumericDraft }
  | { type: 'set-category-excluded'; categoryId: CategoryId; excluded: boolean }
  | { type: 'set-category-source'; categoryId: CategoryId; source: CategorySource }
  | { type: 'replace-task-rollup'; categoryId: CategoryId; amount: NumericDraft };

export function numericDraft(value = ''): NumericDraft {
  return { value, invalid: false, touched: false };
}

export function createEstimate(currency = 'USD'): Estimate {
  const categories = Object.fromEntries(categoryIds.map(categoryId => [categoryId, {
    excluded: false,
    source: {
      kind: 'total' as const,
      amount: { amount: numericDraft(), period: 'task' as const },
      share: numericDraft('100'),
    },
  }])) as Estimate['categories'];
  return {
    currency,
    tasksPerMonth: numericDraft(),
    acceptance: { basis: 'rate', percent: numericDraft() },
    categories,
    sharedHourlyRate: numericDraft(),
    manualHours: numericDraft(),
  };
}

export function estimateReducer(estimate: Estimate, action: EstimateAction): Estimate {
  switch (action.type) {
    case 'set-currency':
      return estimate.currency === action.value ? estimate : { ...estimate, currency: action.value };
    case 'set-tasks-per-month':
      return { ...estimate, tasksPerMonth: action.draft };
    case 'set-accepted-count': {
      if (estimate.acceptance.basis === 'counts') {
        const accepted = mergeEquivalentDraft(estimate.acceptance.accepted, action.draft, 'count');
        return accepted === estimate.acceptance.accepted
          ? estimate
          : { ...estimate, acceptance: { basis: 'counts', accepted } };
      }
      if (action.draft.invalid) {
        return { ...estimate, acceptance: { basis: 'counts', accepted: action.draft } };
      }
      const { expectedAccepted } = evaluateAcceptance(estimate.acceptance, parseDraft(estimate.tasksPerMonth, 'count'));
      const entered = parseDraftValue(action.draft, 'number');
      if (expectedAccepted !== null && 'value' in entered && entered.value.eq(expectedAccepted)) {
        const percent = mergeProjectionMetadata(estimate.acceptance.percent, action.draft);
        return percent === estimate.acceptance.percent
          ? estimate
          : { ...estimate, acceptance: { basis: 'rate', percent } };
      }
      return { ...estimate, acceptance: { basis: 'counts', accepted: action.draft } };
    }
    case 'set-acceptance-rate': {
      const source = estimate.acceptance;
      if (source.basis === 'rate') {
        const percent = mergeEquivalentDraft(source.percent, action.draft, 'number');
        return percent === source.percent
          ? estimate
          : { ...estimate, acceptance: { basis: 'rate', percent } };
      }
      if (action.draft.invalid) {
        return { ...estimate, acceptance: { basis: 'rate', percent: action.draft } };
      }
      const { percent } = evaluateAcceptance(source, parseDraft(estimate.tasksPerMonth, 'count'));
      const nextRate = parseDraftValue(action.draft, 'number');
      const samePercent = percent !== null && 'value' in nextRate && nextRate.value.eq(percent);
      const blurredBlankProjection = percent === null && action.draft.touched && action.draft.value === '';
      if (samePercent || blurredBlankProjection) {
        const accepted = mergeProjectionMetadata(source.accepted, action.draft);
        return accepted === source.accepted
          ? estimate
          : { ...estimate, acceptance: { basis: 'counts', accepted } };
      }
      return { ...estimate, acceptance: { basis: 'rate', percent: action.draft } };
    }
    case 'set-shared-hourly-rate':
      return { ...estimate, sharedHourlyRate: action.draft };
    case 'set-manual-hours':
      return { ...estimate, manualHours: action.draft };
    case 'set-category-excluded':
      return {
        ...estimate,
        categories: {
          ...estimate.categories,
          [action.categoryId]: { ...estimate.categories[action.categoryId], excluded: action.excluded },
        },
      };
    case 'set-category-source':
      return {
        ...estimate,
        categories: {
          ...estimate.categories,
          [action.categoryId]: { ...estimate.categories[action.categoryId], source: action.source },
        },
      };
    case 'replace-task-rollup':
      return {
        ...estimate,
        categories: {
          ...estimate.categories,
          [action.categoryId]: {
            ...estimate.categories[action.categoryId],
            source: {
              kind: 'total',
              amount: { amount: action.amount, period: 'task' },
              share: numericDraft('100'),
            },
          },
        },
      };
  }
}

export function evaluateEstimate(
  estimate: Estimate,
  costFactors: Partial<Record<CategoryId, Decimal | number>> = {},
): EstimateEvaluation {
  const parsedTasks = parseDraft(estimate.tasksPerMonth, 'count');
  const categories = {} as Record<CategoryId, CategoryEvaluation>;
  const inferenceRangeErrors: Record<string, boolean> = {};
  const awsQuotes: Record<string, ResolvedAwsQuote> = {};
  for (const categoryId of categoryIds) {
    const group = estimate.categories[categoryId];
    const source = group.excluded
      ? { contribution: completeContribution(0, 0), errors: {} }
      : evaluateSource(group.source, estimate, awsQuotes, inferenceRangeErrors);
    categories[categoryId] = evaluateCategory(source, parsedTasks, group.excluded, costFactors[categoryId]);
  }

  const taskTotal = sumResults(categoryIds.map(categoryId => categories[categoryId].task));
  const calculatedMonthTotal = sumResults(categoryIds.map(categoryId => categories[categoryId].month));
  const hasMonthlySource = categoryIds.some(categoryId => categories[categoryId].hasMonthlySource);
  const monthTotal = calculatedMonthTotal.kind === 'complete' && !('value' in parsedTasks) && !hasMonthlySource
    ? fromDraft(parsedTasks)
    : calculatedMonthTotal;
  const knownTaskSubtotal = sumCompleteResults(categoryIds.map(categoryId => categories[categoryId].knownTaskSubtotal));
  const knownMonthSubtotal = sumCompleteResults(categoryIds.map(categoryId => categories[categoryId].knownMonthSubtotal));
  const acceptance = evaluateAcceptance(estimate.acceptance, parsedTasks);
  const costPerAcceptedTask = calculateAcceptedCost(taskTotal, monthTotal, acceptance);
  const rate = parseDraft(estimate.sharedHourlyRate, 'number');
  const hours = parseDraft(estimate.manualHours, 'number');
  const baseline = calculateManualBaseline(rate, hours);
  const baselineErrors: EstimateEvaluation['baselineErrors'] = {};
  if (!('value' in rate) && rate.kind === 'invalid') baselineErrors.hourlyRate = t(
    'Enter a nonnegative finite hourly labor cost.',
    'Ingresá un costo horario de trabajo finito no negativo.',
  );
  if (!('value' in hours) && hours.kind === 'invalid') baselineErrors.hours = t(
    'Enter nonnegative finite manual hours.',
    'Ingresá horas manuales finitas no negativas.',
  );
  const manualBaseline = baseline.kind === 'complete' && 'value' in rate && 'value' in hours
    ? { hours: hours.value.toString(), hourlyRate: rate.value, cost: baseline.value }
    : null;

  return {
    tasksPerMonth: fromDraft(parsedTasks),
    categories,
    inferenceRangeErrors,
    awsQuotes,
    taskTotal,
    monthTotal,
    knownTaskSubtotal,
    knownMonthSubtotal,
    acceptance,
    costPerAcceptedTask,
    baseline,
    baselineErrors,
    manualBaseline,
  };
}

const laborUnit = { divisor: minutesPerHour, limit: laborNumeratorLimit };

type ResolvedSource = {
  contribution: Contribution;
  errors: Record<string, Record<string, string>>;
  unit?: typeof laborUnit | undefined;
};

function evaluateSource(
  source: CategorySource,
  estimate: Estimate,
  awsQuotes: Record<string, ResolvedAwsQuote>,
  inferenceRangeErrors: Record<string, boolean>,
): ResolvedSource {
  if (source.kind === 'total') {
    const amount = parseDraft(source.amount.amount, 'number');
    const share = parseShare(source.share);
    const applied = applyShare(fromDraft(amount), share);
    const errors: Record<string, Record<string, string>> = {};
    if (!('value' in amount) && amount.kind === 'invalid') setError(
      errors, 'total', 'amount', t('Enter a nonnegative finite amount.', 'Ingresá un importe finito no negativo.'),
    );
    if (!('value' in share) && share.kind === 'invalid') setError(
      errors, 'total', 'share', t('Enter a share from 0 to 100%.', 'Ingresá una participación de 0 a 100%.'),
    );
    return {
      contribution: source.amount.period === 'task'
        ? { taskPart: applied, monthPart: complete(0), hasMonthlySource: false }
        : { taskPart: complete(0), monthPart: applied, hasMonthlySource: true },
      errors,
    };
  }

  if (source.items.length === 0) return { contribution: missingContribution(), errors: {} };
  // Keep labor in rate-minutes through the category sum and period projections.
  const unit = source.items.some(item => item.kind === 'labor') ? laborUnit : undefined;
  let aggregate = completeContribution(0, 0);
  const errors: Record<string, Record<string, string>> = {};
  for (const item of source.items) {
    const evaluated = evaluateItem(item, estimate, awsQuotes, unit);
    aggregate = {
      taskPart: addCalculationAmounts(aggregate.taskPart, evaluated.contribution.taskPart, unit?.limit),
      monthPart: addCalculationAmounts(aggregate.monthPart, evaluated.contribution.monthPart, unit?.limit),
      hasMonthlySource: aggregate.hasMonthlySource || evaluated.contribution.hasMonthlySource === true,
    };
    if (Object.keys(evaluated.fieldErrors).length) errors[item.id] = evaluated.fieldErrors;
    if (item.kind === 'inference') inferenceRangeErrors[item.id] = evaluated.rangeError;
  }
  return { contribution: aggregate, errors, unit };
}

function evaluateItem(
  item: EstimateItem,
  estimate: Estimate,
  awsQuotes: Record<string, ResolvedAwsQuote>,
  unit: ResolvedSource['unit'],
): {
  contribution: Contribution;
  fieldErrors: Record<string, string>;
  rangeError: boolean;
} {
  let result: Contribution;
  let hasMonthlySource = false;
  let fieldErrors: Record<string, string> = {};
  let rangeError = false;
  const parsedShare = parseShare(item.share);
  // Each leaf calculator creates an error bag for every entry supplied to it.
  switch (item.kind) {
    case 'known': {
      const amount = parseDraft(item.amount.amount, 'number');
      hasMonthlySource = item.amount.period === 'month';
      result = item.amount.period === 'task'
        ? { taskPart: fromDraft(amount), monthPart: complete(0) }
        : { taskPart: complete(0), monthPart: fromDraft(amount) };
      if (!('value' in amount) && amount.kind === 'invalid') fieldErrors.amount = t(
        'Enter a nonnegative finite amount.',
        'Ingresá un importe finito no negativo.',
      );
      break;
    }
    case 'inference': {
      const calc = calculateInferenceEntry(item.entry, item.period, estimate.currency);
      hasMonthlySource = calc.hasMonthlySource;
      result = { taskPart: calc.taskPart, monthPart: calc.monthPart };
      fieldErrors = flattenFieldErrors(calc.errors);
      rangeError = calc.rangeError;
      break;
    }
    case 'service': {
      const calc = calculateServiceCosts([item.entry], item.category);
      hasMonthlySource = item.entry.basis !== 'per-item';
      result = { taskPart: calc.taskPart, monthPart: calc.monthPart };
      fieldErrors = flattenFieldErrors(calc.errors[item.entry.id]!);
      break;
    }
    case 'aws': {
      const quote = resolveAwsQuote(item.entry);
      hasMonthlySource = quote.charges.some(charge => charge.period === 'month');
      if ('value' in parsedShare) awsQuotes[item.id] = { ...quote, sharePercent: parsedShare.value.toString() };
      result = calculateAwsQuote(quote, estimate.currency);
      fieldErrors = { ...quote.errors };
      break;
    }
    case 'labor': {
      const calc = calculateLaborEntry(item.entry, item.category, toLaborRate(estimate.sharedHourlyRate));
      hasMonthlySource = calc.period === 'month';
      result = hasMonthlySource
        ? { taskPart: complete(0), monthPart: calc.numerator }
        : { taskPart: calc.numerator, monthPart: complete(0) };
      fieldErrors = flattenFieldErrors(calc.errors);
      break;
    }
    case 'effects': {
      const calc = calculateEffects([item.entry]);
      hasMonthlySource = item.entry.incidentPeriod === 'month' || item.entry.remediationPeriod === 'month';
      result = { taskPart: calc.taskPart, monthPart: calc.monthPart };
      fieldErrors = flattenFieldErrors(calc.errors[item.entry.id]!);
      break;
    }
  }
  if (!('value' in parsedShare) && parsedShare.kind === 'invalid') fieldErrors.share = t(
    'Enter a share from 0 to 100%.',
    'Ingresá una participación de 0 a 100%.',
  );
  if (unit && item.kind !== 'labor') {
    result = {
      taskPart: multiplyAmount(result.taskPart, unit.divisor, unit.limit),
      monthPart: multiplyAmount(result.monthPart, unit.divisor, unit.limit),
    };
  }
  const shared = {
    taskPart: applyShare(result.taskPart, parsedShare, unit?.limit),
    monthPart: applyShare(result.monthPart, parsedShare, unit?.limit),
    hasMonthlySource,
  };
  return { contribution: shared, fieldErrors, rangeError };
}

function multiplyAmount(amount: AmountResult, factor: Decimal | number, limit?: Decimal): AmountResult {
  return amount.kind === 'complete' ? calculatedAmount(amount.value.times(factor), limit) : amount;
}

function currencyAmount(amount: AmountResult, unit: ResolvedSource['unit']): AmountResult {
  return unit && amount.kind === 'complete' ? calculatedAmount(amount.value.div(unit.divisor)) : amount;
}

function evaluateCategory(
  { contribution, errors, unit }: ResolvedSource,
  tasks: DraftNumber,
  excluded: boolean,
  costFactor?: Decimal | number,
): CategoryEvaluation {
  if (excluded) {
    return {
      taskPart: complete(0), monthPart: complete(0), hasMonthlySource: false, task: complete(0), month: complete(0),
      knownTaskSubtotal: complete(0), knownMonthSubtotal: complete(0), errors: {},
    };
  }
  const limit = unit?.limit;
  const taskPart = costFactor === undefined ? contribution.taskPart : multiplyAmount(contribution.taskPart, costFactor, limit);
  const monthPart = costFactor === undefined ? contribution.monthPart : multiplyAmount(contribution.monthPart, costFactor, limit);
  const task = currencyAmount(addCalculationAmounts(taskPart, allocatedMonth(monthPart, tasks, limit), limit), unit);
  const month = currencyAmount(addCalculationAmounts(scaleByTasks(taskPart, tasks, limit), monthPart, limit), unit);
  return {
    taskPart: currencyAmount(taskPart, unit),
    monthPart: currencyAmount(monthPart, unit),
    hasMonthlySource: contribution.hasMonthlySource === true,
    task,
    month,
    knownTaskSubtotal: subtotalResult(task),
    knownMonthSubtotal: subtotalResult(month),
    errors,
  };
}

export function evaluateAcceptance(acceptance: AcceptanceInput, tasks: DraftNumber): AcceptanceEvaluation {
  if (acceptance.basis === 'rate') {
    const percent = parseDraft(acceptance.percent, 'number');
    if (!('value' in percent)) {
      const fields = {
        basis: 'rate' as const,
        rate: null,
        accepted: null,
        expectedAccepted: null,
        percent: null,
      };
      return percent.kind === 'invalid'
        ? { ...fields, kind: 'invalid' as const, error: t('Enter a rate from 0 to 100%.', 'Ingresá una tasa de 0 a 100%.') }
        : { ...fields, kind: 'unknown' as const };
    }
    const shownPercent = percent.value.toNumber();
    if (percent.value.gt(100)) return {
      kind: 'invalid', basis: 'rate', rate: null, accepted: null, expectedAccepted: null, percent: shownPercent,
      error: t('Enter a rate from 0 to 100%.', 'Ingresá una tasa de 0 a 100%.'),
    };
    const rate = percent.value.div(100);
    const expectedAccepted = 'value' in tasks ? tasks.value.times(rate).toNumber() : null;
    return {
      kind: 'complete', basis: 'rate', rate, accepted: null, percent: shownPercent, expectedAccepted,
    };
  }

  const accepted = parseDraft(acceptance.accepted, 'count');
  if (!('value' in tasks) || !('value' in accepted)) {
    const invalid = ('kind' in tasks && tasks.kind === 'invalid') || ('kind' in accepted && accepted.kind === 'invalid');
    const fields = {
      basis: 'counts' as const,
      rate: null,
      accepted: 'value' in accepted ? accepted.value.toNumber() : null,
      expectedAccepted: null,
      percent: null,
    };
    return invalid
      ? {
        ...fields,
        kind: 'invalid' as const,
        error: t('Enter valid nonnegative whole task counts.', 'Ingresá cantidades enteras de tareas no negativas válidas.'),
      }
      : { ...fields, kind: 'unknown' as const };
  }
  const count = accepted.value.toNumber();
  if (accepted.value.gt(tasks.value)) return {
    kind: 'invalid', basis: 'counts', rate: null, accepted: count, expectedAccepted: null, percent: null,
    error: t('Accepted tasks cannot exceed tasks per month.', 'Las tareas aceptadas no pueden superar las tareas por mes.'),
  };
  const rate = tasks.value.isZero() ? null : accepted.value.div(tasks.value);
  const percent = rate === null ? null : rate.times(100).toNumber();
  return { kind: 'complete', basis: 'counts', rate, accepted: count, expectedAccepted: null, percent };
}

function calculateAcceptedCost(
  taskTotal: AmountResult,
  monthTotal: AmountResult,
  acceptance: AcceptanceEvaluation,
): AmountResult {
  if (acceptance.kind === 'invalid') return { kind: 'invalid', message: acceptance.error };
  if (acceptance.kind === 'unknown') return { kind: 'unknown' };
  if (acceptance.basis === 'rate') {
    if (acceptance.rate.isZero()) return {
      kind: 'unknown', message: t('A positive acceptance rate is required.', 'Se necesita una tasa de aceptación positiva.'),
    };
    if (taskTotal.kind !== 'complete') return taskTotal;
    return calculatedAmount(taskTotal.value.div(acceptance.rate));
  }
  if (acceptance.accepted === 0) return {
    kind: 'unknown', message: t('At least one accepted task is required.', 'Se necesita al menos una tarea aceptada.'),
  };
  if (monthTotal.kind !== 'complete') return monthTotal;
  return calculatedAmount(monthTotal.value.div(acceptance.accepted));
}

function toLaborRate(draft: NumericDraft): LaborRateDraft {
  return { value: draft.value, invalid: draft.invalid };
}

function parseShare(draft: NumericDraft): DraftNumber {
  const value = parseDraft(draft, 'number');
  return 'value' in value && value.value.gt(100) ? { kind: 'invalid' } : value;
}

function parseDraft(draft: NumericDraft, parser: 'number' | 'count'): DraftNumber {
  if (draft.invalid) return { kind: 'invalid' };
  return parser === 'count' ? parseCount(draft.value) : parseNonnegative(draft.value);
}

function mergeEquivalentDraft(existing: NumericDraft, incoming: NumericDraft, parser: 'number' | 'count'): NumericDraft {
  const currentValue = parseDraftValue(existing, parser);
  const nextValue = parseDraftValue(incoming, parser);
  if (!('value' in currentValue) || !('value' in nextValue) || !currentValue.value.eq(nextValue.value)) return incoming;
  return mergeDraftMetadata(existing, incoming);
}

function mergeDraftMetadata(existing: NumericDraft, incoming: NumericDraft): NumericDraft {
  if (existing.touched === incoming.touched && existing.invalid === incoming.invalid) return existing;
  return {
    ...existing,
    touched: existing.touched || incoming.touched,
    invalid: incoming.invalid,
  };
}

function mergeProjectionMetadata(existing: NumericDraft, incoming: NumericDraft): NumericDraft {
  if (!incoming.touched || existing.touched) return existing;
  return { ...existing, touched: true };
}

function parseDraftValue(draft: NumericDraft, parser: 'number' | 'count'): DraftNumber {
  return parser === 'count' ? parseCount(draft.value) : parseNonnegative(draft.value);
}

function applyShare(value: AmountResult, share: DraftNumber, limit?: Decimal): AmountResult {
  if (value.kind === 'invalid' || ('kind' in share && share.kind === 'invalid')) {
    return value.kind === 'invalid' ? value : fromDraft(share);
  }
  if (value.kind === 'unknown' || !('value' in share)) {
    return value.kind === 'unknown' ? value : fromDraft(share);
  }
  if (share.value.eq(100)) return value;
  return calculatedAmount(value.value.times(share.value).div(100), limit);
}

function allocatedMonth(monthPart: AmountResult, tasks: DraftNumber, limit?: Decimal): AmountResult {
  if (monthPart.kind === 'complete' && monthPart.value.isZero()) return complete(0);
  if (monthPart.kind === 'invalid') return monthPart;
  if ('kind' in tasks && tasks.kind === 'invalid') return fromDraft(tasks);
  if (monthPart.kind === 'unknown') return monthPart;
  if (!('value' in tasks) || tasks.value.isZero()) return {
    kind: 'unknown',
    message: t(
      'A positive task count is required to allocate monthly costs.',
      'Se necesita una cantidad positiva de tareas para distribuir los costos mensuales.',
    ),
  };
  return calculatedAmount(monthPart.value.div(tasks.value), limit);
}

function scaleByTasks(taskPart: AmountResult, tasks: DraftNumber, limit?: Decimal): AmountResult {
  if (taskPart.kind === 'complete' && taskPart.value.isZero()) return complete(0);
  if ('kind' in tasks && tasks.kind === 'invalid' && taskPart.kind === 'unknown') return fromDraft(tasks);
  if (taskPart.kind !== 'complete') return taskPart;
  if (!('value' in tasks)) return fromDraft(tasks);
  return calculatedAmount(taskPart.value.times(tasks.value), limit);
}

function sumResults(values: AmountResult[]): AmountResult {
  return values.reduce((sum, value) => addCalculationAmounts(sum, value), complete(0));
}

function sumCompleteResults(values: AmountResult[]): AmountResult {
  return sumResults(values.map(value => value.kind === 'complete' ? value : complete(0)));
}

function subtotalResult(value: AmountResult): AmountResult {
  if (value.kind === 'complete' || value.kind === 'invalid') return value;
  return { kind: 'unknown' };
}

function calculateManualBaseline(rate: DraftNumber, hours: DraftNumber): AmountResult {
  if ('value' in rate && 'value' in hours) return calculatedAmount(rate.value.times(hours.value));
  const invalid = ('kind' in rate && rate.kind === 'invalid') || ('kind' in hours && hours.kind === 'invalid');
  return invalid ? { kind: 'invalid' } : { kind: 'unknown' };
}

function fromDraft(value: DraftNumber): AmountResult {
  return 'value' in value ? { kind: 'complete', value: value.value } : { kind: value.kind };
}

function completeContribution(taskPart: number, monthPart: number): Contribution {
  return { taskPart: complete(taskPart), monthPart: complete(monthPart), hasMonthlySource: false };
}

function missingContribution(): Contribution {
  return { taskPart: { kind: 'unknown' }, monthPart: { kind: 'unknown' }, hasMonthlySource: false };
}

function flattenFieldErrors(errors: Partial<Record<string, string>>): Record<string, string> {
  // Calculator error bags omit fields without an error; each stored field is a string.
  return Object.fromEntries(Object.entries(errors)) as Record<string, string>;
}
function setError(errors: Record<string, Record<string, string>>, key: string, field: string, message: string): void {
  errors[key] = { ...errors[key], [field]: message };
}
