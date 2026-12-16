import { useState } from 'react';
import type { AmountResult, CategoryId, EstimateItem, Period } from './estimate';
import { currencySymbol } from './money';
import { NumericField } from './NumericField';
import { costProjectionHint, projectPeriodicValue } from './periodic';
import {
  infrastructureCategories,
  infrastructureCategoryExamples,
  infrastructureCategoryLabels,
  retrievalCategoryLabel,
  type InfrastructureCategory,
} from './infrastructureCategories';
import { t } from './i18n';

type KnownItem = Extract<EstimateItem, { kind: 'known' }>;

type Props = {
  item: KnownItem;
  label: string;
  categoryId: CategoryId;
  tasksPerMonth: AmountResult;
  currency: string;
  disabled: boolean;
  canRemoveItems: boolean;
  errors: Record<string, string>;
  onChange: (item: KnownItem, edited: boolean) => void;
  onRemove: () => void;
};

function projectAmount(item: KnownItem, displayPeriod: Period, tasksPerMonth: AmountResult): string | undefined {
  const { amount, period } = item.amount;
  return projectPeriodicValue(amount.value, amount.invalid, period, displayPeriod, tasksPerMonth);
}

export function KnownCostCalculator({
  item,
  label,
  categoryId,
  tasksPerMonth,
  currency,
  disabled,
  canRemoveItems,
  errors,
  onChange,
  onRemove,
}: Props) {
  const [displayPeriod, setDisplayPeriod] = useState<Period>(item.amount.period);
  const infrastructureCategory = item.infrastructureCategory ?? 'Other';
  const retrievalCategory = item.retrievalCategory ?? 'Other';
  const amount = item.amount.amount;
  const projected = projectAmount(item, displayPeriod, tasksPerMonth);

  function updateAmount(value: string, invalid = false) {
    onChange({
      ...item,
      amount: {
        amount: { ...amount, value, invalid },
        period: displayPeriod,
      },
    }, true);
  }

  function touchAmount() {
    onChange({
      ...item,
      amount: { ...item.amount, amount: { ...amount, touched: true } },
    }, false);
  }

  return <fieldset className="known-cost-item inference-entry">
    <legend>{label}</legend>
    {canRemoveItems && <button type="button" className="text-button remove-usage" disabled={disabled} onClick={onRemove}>{t('Remove item', 'Eliminar elemento')}</button>}
    {categoryId === 'infrastructure' && <>
      <label className="inference-select known-cost-category" htmlFor={`known-${item.id}-infrastructure-category`}>
        <span>{t('Infrastructure category', 'Categoría de infraestructura')}</span>
        <select
          id={`known-${item.id}-infrastructure-category`}
          aria-label={t('Infrastructure category', 'Categoría de infraestructura')}
          disabled={disabled}
          value={infrastructureCategory}
          onChange={event => onChange({
            ...item,
            infrastructureCategory: event.target.value as InfrastructureCategory,
          }, true)}
        >
          {infrastructureCategories.map(category => <option key={category} value={category}>{infrastructureCategoryLabels[category]}</option>)}
        </select>
      </label>
      {infrastructureCategory !== 'Other' && <p className="usage-help">{infrastructureCategoryExamples[infrastructureCategory]}</p>}
    </>}
    {categoryId === 'findingInformation' && <>
      <label className="inference-select known-cost-category" htmlFor={`known-${item.id}-retrieval-category`}>
        <span>{t('Retrieval category', 'Categoría de recuperación')}</span>
        <select id={`known-${item.id}-retrieval-category`} aria-label={t('Retrieval category', 'Categoría de recuperación')} disabled={disabled} value={retrievalCategory}
          onChange={event => onChange({
            ...item,
            retrievalCategory: event.target.value as NonNullable<KnownItem['retrievalCategory']>,
          }, true)}>
          <option value="Other">{retrievalCategoryLabel('Other')}</option>
          <option value="Specialized retrieval">{retrievalCategoryLabel('Specialized retrieval')}</option>
        </select>
      </label>
      {retrievalCategory === 'Specialized retrieval' && <p className="usage-help">
        {t('Use a known cost for services such as Neptune, Kendra, or another retrieval store.', 'Usá un costo conocido para servicios como Neptune, Kendra u otro almacén de recuperación.')}
      </p>}
    </>}
    <div className="known-cost-fields">
      <label className="inference-select" htmlFor={`known-${item.id}-basis`}>
        <span>{t('Cost basis', 'Base del costo')}</span>
        <select
          id={`known-${item.id}-basis`}
          aria-label={t('Cost basis', 'Base del costo')}
          disabled={disabled}
          value={displayPeriod}
          onChange={event => setDisplayPeriod(event.target.value as Period)}
        >
          <option value="task">{t('Per task', 'Por tarea')}</option>
          <option value="month">{t('Per month', 'Por mes')}</option>
        </select>
      </label>
      <NumericField
        id={`known-${item.id}-amount`}
        editingContext={displayPeriod}
        {...(amount.invalid ? { retainedContext: item.amount.period } : {})}
        label={displayPeriod === 'task' ? t('Cost per task', 'Costo por tarea') : t('Cost per month', 'Costo por mes')}
        value={amount.value}
        displayValue={projected ?? ''}
        hint={costProjectionHint(item.amount.period, displayPeriod)}
        invalid={item.amount.period === displayPeriod && amount.invalid}
        disabled={disabled}
        prefix={currencySymbol(currency)}
        className="money-field"
        error={amount.touched && item.amount.period === displayPeriod ? errors.amount : undefined}
        onChange={value => updateAmount(value)}
        onInvalidInput={() => updateAmount(amount.value, true)}
        onBlur={touchAmount}
      />
    </div>
    <details className="usage-help allocation-help">
      <summary>{t('Allocate a shared cost', 'Asignar un costo compartido')}</summary>
      <p>{t('Apply only the share attributable to this workload.', 'Aplicar sólo la participación atribuible a esta carga.')}</p>
      <NumericField
        id={`known-${item.id}-share`}
        label={t('Share attributable to this workload (%)', 'Participación atribuible a esta carga (%)')}
        value={item.share.value}
        invalid={item.share.invalid}
        max={100}
        disabled={disabled}
        error={item.share.touched ? errors.share : undefined}
        onChange={value => onChange({
          ...item,
          share: { ...item.share, value, invalid: false },
        }, true)}
        onInvalidInput={() => onChange({
          ...item,
          share: { ...item.share, invalid: true },
        }, true)}
        onBlur={() => onChange({
          ...item,
          share: { ...item.share, touched: true },
        }, false)}
      />
    </details>
  </fieldset>;
}
