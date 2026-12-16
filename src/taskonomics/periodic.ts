import { decimalProjection, isSupportedAmount, parseNonnegative } from './calculations';
import type { AmountResult, Period } from './estimate';
import { t } from './i18n';

export function costProjectionHint(authoredPeriod: Period, displayPeriod: Period): string | undefined {
  if (authoredPeriod === displayPeriod) return undefined;
  return authoredPeriod === 'month'
    ? t(
      'Calculated from the monthly amount. Editing sets a per-task amount.',
      'Se calcula desde el importe mensual. Editar establece un importe por tarea.',
    )
    : t(
      'Calculated from the per-task amount. Editing sets a monthly amount.',
      'Se calcula desde el importe por tarea. Editar establece un importe mensual.',
    );
}

export function projectPeriodicValue(
  value: string,
  invalid: boolean,
  authoredPeriod: Period,
  displayPeriod: Period,
  tasksPerMonth: AmountResult,
): string | undefined {
  if (invalid) return undefined;
  if (authoredPeriod === displayPeriod) return value;
  const parsed = parseNonnegative(value);
  if (!('value' in parsed)) return undefined;
  if (parsed.value.isZero()) return '0';
  if (authoredPeriod === 'task') {
    if (tasksPerMonth.kind !== 'complete') return undefined;
    const monthly = parsed.value.times(tasksPerMonth.value);
    return isSupportedAmount(monthly) ? decimalProjection(monthly) : undefined;
  }
  if (tasksPerMonth.kind !== 'complete' || tasksPerMonth.value.isZero()) return undefined;
  const perTask = parsed.value.div(tasksPerMonth.value);
  // A finite monthly amount divided by a validated positive whole task count
  // cannot overflow; zero monthly amounts were handled above.
  return decimalProjection(perTask);
}
