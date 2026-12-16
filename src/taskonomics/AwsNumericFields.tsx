import { NumericField } from './NumericField';
import type { AmountResult, NumericDraft, Period, PeriodicInput } from './estimate';
import { projectUnitAmount } from './calculations';
import { projectPeriodicValue } from './periodic';
import { t } from './i18n';

export type AwsFieldContext = {
  id: string;
  disabled: boolean;
  tasksPerMonth: AmountResult;
  errors: Record<string, string>;
};

type FieldProps = {
  context: AwsFieldContext;
  field: string;
  label: string;
  hint?: string;
};

export function AwsUsageBasis({ context, period, onChange }: {
  context: AwsFieldContext;
  period: Period;
  onChange: (period: Period) => void;
}) {
  const id = `aws-${context.id}-basis`;
  return <label className="inference-select" htmlFor={id}>
    <span>{t('Usage basis', 'Base de uso')}</span>
    <select id={id} value={period} disabled={context.disabled}
      onChange={event => onChange(event.target.value as Period)}>
      <option value="task">{t('Per task', 'Por tarea')}</option>
      <option value="month">{t('Monthly total', 'Total mensual')}</option>
    </select>
  </label>;
}

export function AwsNumberField({ context, field, label, hint, draft, count = true, onChange }: FieldProps & {
  draft: NumericDraft;
  count?: boolean;
  onChange: (draft: NumericDraft, edited: boolean) => void;
}) {
  return <NumericField
    id={`aws-${context.id}-${field}`}
    label={label}
    value={draft.value}
    invalid={draft.invalid}
    step={count ? '1' : 'any'}
    disabled={context.disabled}
    error={draft.touched && !context.disabled ? context.errors[field] : undefined}
    hint={hint}
    onChange={value => onChange({ ...draft, value, invalid: false }, true)}
    onInvalidInput={() => onChange({ ...draft, invalid: true }, true)}
    onBlur={() => onChange({ ...draft, touched: true }, false)}
  />;
}

export function AwsUsageField({ context, field, label, hint, input, period, count = true, unit, onChange }: FieldProps & {
  input: PeriodicInput;
  period: Period;
  count?: boolean;
  unit?: { authored: 1 | 3600; display: 1 | 3600 };
  onChange: (input: PeriodicInput, edited: boolean) => void;
}) {
  const draft = input.amount;
  const differentPeriod = input.period !== period;
  const differentUnit = unit !== undefined && unit.authored !== unit.display;
  const authoredContext = input.period === period && !differentUnit;
  const valueInUnit = differentUnit
    ? projectUnitAmount(draft.value, draft.invalid, unit.authored, unit.display) ?? ''
    : draft.value;
  const displayValue = (differentPeriod || differentUnit) && context.errors[field]
    ? ''
    : projectPeriodicValue(valueInUnit, draft.invalid, input.period, period, context.tasksPerMonth) ?? '';
  const projectedCount = count && period === 'month' && differentPeriod && displayValue !== '';
  const projectionHint = displayValue === '' ? undefined : usageProjectionHint(input.period, period, count, unit);
  const fieldHint = [hint, projectionHint].filter(Boolean).join(' ') || undefined;

  return <div className="aws-usage-field">
    <NumericField
      id={`aws-${context.id}-${field}`}
      editingContext={`${period}:${unit?.display ?? 'native'}`}
      {...(draft.invalid ? { retainedContext: `${input.period}:${unit?.authored ?? 'native'}` } : {})}
      label={label}
      value={draft.value}
      displayValue={displayValue}
      invalid={authoredContext && draft.invalid}
      step={count && period === 'month' && !projectedCount ? '1' : 'any'}
      disabled={context.disabled}
      error={draft.touched && !context.disabled ? context.errors[field] : undefined}
      hint={fieldHint}
      onChange={value => onChange({ period, amount: { ...draft, value, invalid: false } }, true)}
      onInvalidInput={() => onChange({ period, amount: { ...draft, invalid: true } }, true)}
      onBlur={() => onChange({ ...input, amount: { ...draft, touched: true } }, false)}
    />
  </div>;
}

function usageProjectionHint(
  authoredPeriod: Period,
  displayPeriod: Period,
  count: boolean,
  unit: { authored: 1 | 3600; display: 1 | 3600 } | undefined,
): string | undefined {
  const notes: string[] = [];
  if (authoredPeriod !== displayPeriod) {
    if (count && authoredPeriod === 'task' && displayPeriod === 'month') {
      notes.push(t(
        'Calculated from per-task usage. The projected monthly count can be fractional.',
        'Calculado a partir del uso por tarea. El conteo mensual proyectado puede ser fraccionario.',
      ));
    } else if (count && authoredPeriod === 'month' && displayPeriod === 'task') {
      notes.push(t(
        'Calculated from the monthly total. This per-task average can be fractional.',
        'Calculado a partir del total mensual. Este promedio por tarea puede ser fraccionario.',
      ));
    } else {
      notes.push(t(
        authoredPeriod === 'task' ? 'Calculated from per-task usage.' : 'Calculated from the monthly total.',
        authoredPeriod === 'task' ? 'Calculado a partir del uso por tarea.' : 'Calculado a partir del total mensual.',
      ));
    }
  }
  if (unit && unit.authored !== unit.display) {
    const unitName = (value: number) => value === 3600 ? t('seconds', 'segundos') : t('hours', 'horas');
    notes.push(t(
      `Converted from ${unitName(unit.authored)} to ${unitName(unit.display)}.`,
      `Convertido de ${unitName(unit.authored)} a ${unitName(unit.display)}.`,
    ));
  }
  return notes.length > 0 ? notes.join(' ') : undefined;
}
