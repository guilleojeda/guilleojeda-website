import {
  addCalculationAmounts,
  calculatedAmount,
  completeCalculationAmount,
  parseCount,
  parseNonnegative,
} from './calculations';
import type { AmountResult, Contribution, NumericDraft, Period, PeriodicInput } from './estimate';
import { locale, localDecimal, t } from './i18n';

export type AwsPrice = {
  label: string;
  rate: number;
  per: number;
  unit: string;
};

export type AwsCharge = {
  price: AwsPrice;
  quantity: AmountResult;
  unitsPerPricedUnit?: number;
  period: Period;
  inventory?: true;
};

export type AwsQuote = {
  charges: AwsCharge[];
  errors: Record<string, string>;
  variant?: string;
  details?: string[];
  included?: true;
};

export const awsPricingScope = {
  currency: 'USD',
  region: t('N. Virginia (us-east-1)', 'Virginia del Norte (us-east-1)'),
  checked: t('2026-11-16', '16 de noviembre de 2026'),
  agentCoreSource: 'https://aws.amazon.com/bedrock/agentcore/pricing/',
  bedrockSource: 'https://aws.amazon.com/bedrock/pricing/',
  openSearchSource: 'https://aws.amazon.com/opensearch-service/pricing/',
} as const;

export function createAwsDraft(): NumericDraft {
  return { value: '', invalid: false, touched: false };
}

export function createAwsUsage(period: Period = 'task'): PeriodicInput {
  return { amount: createAwsDraft(), period };
}

export function readAwsNumber(
  draft: NumericDraft,
  field: string,
  whole: boolean,
  errors: Record<string, string>,
): AmountResult {
  const parsed = draft.invalid ? { kind: 'invalid' } as const
    : (whole ? parseCount : parseNonnegative)(draft.value);
  if ('value' in parsed) return { kind: 'complete', value: parsed.value };
  if (parsed.kind === 'unknown') return { kind: 'unknown' };
  const message = whole
    ? t('Enter a nonnegative whole number within the supported range.', 'Ingresá un número entero no negativo dentro del rango admitido.')
    : t('Enter a nonnegative finite number.', 'Ingresá un número finito no negativo.');
  errors[field] = message;
  return { kind: 'invalid', message };
}

export function readAwsUsage(
  input: PeriodicInput,
  field: string,
  errors: Record<string, string>,
  count = true,
): AmountResult {
  return readAwsNumber(input.amount, field, count && input.period === 'month', errors);
}

export function calculateAwsQuote(quote: AwsQuote, currency: string): Contribution {
  const zero = completeCalculationAmount(0);
  if (quote.included) return { taskPart: zero, monthPart: zero };
  const unknown: AmountResult = { kind: 'unknown' };
  if (quote.charges.length === 0) return { taskPart: unknown, monthPart: zero };

  const parts = { task: zero, month: zero };
  for (const { price, period, quantity, unitsPerPricedUnit = 1 } of quote.charges) {
    const cost = quantity.kind === 'complete'
      ? calculatedAmount(quantity.value.times(price.rate).div(price.per * unitsPerPricedUnit))
      : quantity;
    parts[period] = addCalculationAmounts(parts[period], cost);
  }

  if (currency !== awsPricingScope.currency) {
    return {
      taskPart: addCalculationAmounts(parts.task, unknown),
      monthPart: addCalculationAmounts(parts.month, unknown),
    };
  }
  return { taskPart: parts.task, monthPart: parts.month };
}

export function formatAwsRate(price: AwsPrice): string {
  const unit = price.per === 1 ? price.unit : `${price.per.toLocaleString(locale)} ${price.unit}`;
  const rate = localDecimal(String(price.rate));
  return t(`$${rate} per ${unit}`, `US$${rate} por ${unit}`);
}
