import { Decimal as DecimalJs } from 'decimal.js';
import { t } from './i18n';

// Work in base ten through the estimate. Division has guard digits beyond the
// precision of any displayed amount or safe-integer task count.
export const Decimal = DecimalJs.clone({ precision: 52 });
export type Decimal = DecimalJs;
const maxAmount = new Decimal(Number.MAX_VALUE);

export const decimalInputPattern = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;

export type DraftNumber = {
  value: Decimal;
} | {
  kind: 'unknown' | 'invalid';
};

export type CalculationAmount =
  | { kind: 'complete'; value: Decimal }
  | { kind: 'unknown'; message?: string }
  | { kind: 'invalid'; message?: string; reason?: 'range' };

export type PeriodicCalculation<TErrors> = {
  taskPart: CalculationAmount;
  monthPart: CalculationAmount;
  errors: TErrors;
  rangeError: boolean;
};

export function addCalculationAmounts(left: CalculationAmount, right: CalculationAmount, limit?: Decimal): CalculationAmount {
  if (left.kind === 'invalid') return left;
  if (right.kind === 'invalid') return right;
  if (left.kind === 'unknown') return left;
  if (right.kind === 'unknown') return right;
  return calculatedAmount(left.value.plus(right.value), limit);
}

export function completeCalculationAmount(value: DecimalJs.Value): CalculationAmount {
  return { kind: 'complete', value: new Decimal(value) };
}

export function isSupportedAmount(value: Decimal, limit = maxAmount): boolean {
  return value.abs().lte(limit);
}

export const rangeAmount = {
  kind: 'invalid',
  reason: 'range',
  message: t('These values are too large for the supported range.', 'Estos valores superan el rango admitido.'),
} as const;

export function calculatedAmount(value: Decimal, limit?: Decimal): CalculationAmount {
  return isSupportedAmount(value, limit) ? { kind: 'complete', value } : rangeAmount;
}

export function isRangeError(result: CalculationAmount): boolean {
  return result.kind === 'invalid' && result.reason === 'range';
}

// Editable projections show useful digits without exposing the tail of a
// repeating division. Equality with that projection retains the full source.
export function decimalProjection(value: Decimal): string {
  return value.toSignificantDigits(17).toString();
}

export function projectUnitAmount(
  value: string,
  invalid: boolean,
  authoredUnit: number,
  displayUnit: number,
): string | undefined {
  if (invalid || value.trim() === '' || authoredUnit <= 0 || displayUnit <= 0) return undefined;
  if (authoredUnit === displayUnit) return value;
  const parsed = parseNonnegative(value);
  if (!('value' in parsed)) return undefined;
  const projected = parsed.value.times(displayUnit).div(authoredUnit);
  return isSupportedAmount(projected) ? projected.toString() : undefined;
}

export function parseDecimal(draft: string): DraftNumber {
  const text = draft.trim();
  if (text === '') return { kind: 'unknown' };
  if (!decimalInputPattern.test(text)) return { kind: 'invalid' };
  const value = new Decimal(text);
  if (!isSupportedAmount(value)) return { kind: 'invalid' };
  return { value };
}

export function parseNonnegative(draft: string): DraftNumber {
  const parsed = parseDecimal(draft);
  return 'value' in parsed && parsed.value.lt(0) ? { kind: 'invalid' } : parsed;
}

export function parseCount(draft: string): DraftNumber {
  const parsed = parseNonnegative(draft);
  if (!('value' in parsed)) return parsed;
  return parsed.value.isInteger() && parsed.value.lte(Number.MAX_SAFE_INTEGER) ? parsed : { kind: 'invalid' };
}

export function multiplyDivide(factors: readonly (Decimal | number)[], divisor: number): Decimal {
  return factors.reduce<Decimal>((product, factor) => product.times(factor), new Decimal(1)).div(divisor);
}
