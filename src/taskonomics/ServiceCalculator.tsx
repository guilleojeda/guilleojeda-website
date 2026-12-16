import { useState } from 'react';
import { NumericField } from './NumericField';
import {
  calculateServiceCosts,
  projectServicePrice,
  type BillingUnit,
  type ServiceBasis,
  type ServiceCategory,
  type ServiceCharge,
  type ServiceField,
} from './serviceCosts';
import type { AmountResult, EstimateItem, NumericDraft } from './estimate';
import { t } from './i18n';
import { currencySymbol } from './money';
import { projectPeriodicValue } from './periodic';
import { isSupportedAmount, parseNonnegative } from './calculations';

type ServiceItem = Extract<EstimateItem, { kind: 'service' }>;

type Props = {
  category: ServiceCategory;
  items: ServiceItem[];
  tasksPerMonth: AmountResult;
  currency: string;
  disabled: boolean;
  categoryRangeError: boolean;
  canRemoveItems: boolean;
  errors: Record<string, Record<string, string>>;
  onChange: (items: ServiceItem[], edited: boolean) => void;
  onAddCharge: () => void;
};

function averageLabel(category: ServiceCategory): string {
  if (category === 'Finding information') return t('Requests per task', 'Solicitudes por tarea');
  if (category === 'Actions and workflow infrastructure') return t('Actions per task', 'Acciones por tarea');
  return t('Checks per task', 'Controles por tarea');
}

function fieldDraft(entry: ServiceCharge, field: ServiceField, changes: Partial<NumericDraft>) {
  return { ...entry.fields, [field]: { ...entry.fields[field], ...changes } };
}

function billingUnitName(unit: BillingUnit): string {
  if (unit === 1000) return t('per 1K units', 'por 1 mil unidades');
  if (unit === 1000000) return t('per 1M units', 'por 1 millón de unidades');
  return t('per unit', 'por unidad');
}

function shareControl(item: ServiceItem, disabled: boolean, errors: Record<string, Record<string, string>>, onChange: (item: ServiceItem, edited: boolean) => void) {
  return <details className="usage-help allocation-help">
    <summary>{t('Allocate a shared cost', 'Asignar un costo compartido')}</summary>
    <p>{t('Apply the share attributable to this workload once.', 'Aplicar una vez la participación atribuible a esta carga.')}</p>
    <NumericField
      id={`service-${item.id}-share`}
      label={t('Share attributable to this workload (%)', 'Participación atribuible a esta carga (%)')}
      value={item.share.value}
      invalid={item.share.invalid}
      max={100}
      disabled={disabled}
      error={item.share.touched ? errors[item.id]?.share : undefined}
      onChange={value => onChange({ ...item, share: { ...item.share, value, invalid: false } }, true)}
      onInvalidInput={() => onChange({ ...item, share: { ...item.share, invalid: true } }, true)}
      onBlur={() => onChange({ ...item, share: { ...item.share, touched: true } }, false)}
    />
  </details>;
}

export function ServiceCalculator({ category, items, tasksPerMonth, currency, disabled, categoryRangeError, canRemoveItems, errors, onChange, onAddCharge }: Props) {
  const [displayBasisById, setDisplayBasisById] = useState<Record<string, ServiceBasis>>(() =>
    Object.fromEntries(items.map(item => [item.id, item.entry.basis])));
  const isChecking = category === 'Automated checks';

  function displayBasis(item: ServiceItem): ServiceBasis {
    return displayBasisById[item.id] ?? item.entry.basis;
  }

  function replace(itemId: string, update: (item: ServiceItem) => ServiceItem, edited = true) {
    onChange(items.map(item => item.id === itemId ? update(item) : item), edited);
  }

  function removeItem(itemId: string) {
    setDisplayBasisById(previous => {
      const next = { ...previous };
      delete next[itemId];
      return next;
    });
    onChange(items.filter(item => item.id !== itemId), true);
  }

  function selectBasis(item: ServiceItem, nextBasis: ServiceBasis) {
    setDisplayBasisById(previous => ({ ...previous, [item.id]: nextBasis }));

    // Usage basis changes are lossless projections. Allocated bill is a
    // separate calculation source. Returning from it restores the last authored
    // usage source rather than treating the selected projection as a new source.
    if ((item.entry.basis === 'allocated-bill') !== (nextBasis === 'allocated-bill')) {
      replace(item.id, current => ({
        ...current,
        entry: {
          ...current.entry,
          basis: nextBasis === 'allocated-bill' ? 'allocated-bill' : current.entry.usageBasis,
        },
      }));
    }
  }

  function updateField(item: ServiceItem, field: ServiceField, changes: Partial<NumericDraft>, adoptBasis?: ServiceBasis, edited = true) {
    replace(item.id, current => ({
      ...current,
      entry: {
        ...current.entry,
        ...(adoptBasis ? {
          basis: adoptBasis,
          ...(adoptBasis === 'allocated-bill' ? {} : { usageBasis: adoptBasis }),
        } : {}),
        ...(field === 'unitPrice' && edited ? { authoredPriceUnit: current.entry.priceUnit } : {}),
        fields: fieldDraft(current.entry, field, changes),
      },
    }), edited);
  }

  function quantity(item: ServiceItem, field: 'average' | 'totalQuantity', basis: 'per-item' | 'total-usage') {
    const entry = item.entry;
    const draft = entry.fields[field];
    const sourceBasis = entry.usageBasis;
    const sourceField: 'average' | 'totalQuantity' = sourceBasis === 'per-item' ? 'average' : 'totalQuantity';
    const sourceDraft = entry.fields[sourceField];
    let projectedSourceValue = sourceDraft.value;
    let projectedSourceInvalid = sourceDraft.invalid;
    if (isChecking && sourceBasis !== basis) {
      const sourceQuantity = parseNonnegative(sourceDraft.value);
      const unitsPerCheck = parseNonnegative(entry.fields.unitsPerCheck.value);
      if (!('value' in sourceQuantity) || !('value' in unitsPerCheck) || sourceDraft.invalid || entry.fields.unitsPerCheck.invalid) {
        projectedSourceInvalid = true;
      } else if (sourceBasis === 'per-item') {
        const billableUnitsPerTask = sourceQuantity.value.times(unitsPerCheck.value);
        projectedSourceInvalid = !isSupportedAmount(billableUnitsPerTask);
        projectedSourceValue = projectedSourceInvalid ? '' : billableUnitsPerTask.toString();
      } else if (unitsPerCheck.value.isZero()) {
        projectedSourceValue = '';
        projectedSourceInvalid = true;
      } else {
        const checksPerMonth = sourceQuantity.value.div(unitsPerCheck.value);
        projectedSourceInvalid = !isSupportedAmount(checksPerMonth);
        projectedSourceValue = projectedSourceInvalid ? '' : checksPerMonth.toString();
      }
    }
    const projected = projectPeriodicValue(
      projectedSourceValue,
      projectedSourceInvalid,
      sourceBasis === 'per-item' ? 'task' : 'month',
      basis === 'per-item' ? 'task' : 'month',
      tasksPerMonth,
    );
    const parsedUnitsPerCheck = parseNonnegative(entry.fields.unitsPerCheck.value);
    const requiresPositiveFactor = isChecking && sourceBasis === 'total-usage' && basis === 'per-item';
    const missingProjectionFactor = requiresPositiveFactor && (
      entry.fields.unitsPerCheck.invalid || !('value' in parsedUnitsPerCheck) || parsedUnitsPerCheck.value.isZero()
    );
    const displayedBasisName = basis === 'per-item' ? 'per-task' : 'monthly';
    let projectionHint: string | undefined;
    if (sourceBasis !== basis) {
      if (missingProjectionFactor) {
        projectionHint = t('Enter positive billable units per check to calculate checks per task. Monthly cost still uses measured usage.', 'Ingresá unidades facturables positivas por control para calcular los controles por tarea. El costo mensual sigue usando el uso medido.');
      } else if (projected !== undefined && isChecking) {
        projectionHint = sourceBasis === 'per-item'
          ? t(
            `Calculated from per-task checks and billable units per check. Editing this quantity uses the ${displayedBasisName} basis.`,
            `Calculado a partir de los controles por tarea y las unidades facturables por control. Al editar se usa la base ${displayedBasisName === 'per-task' ? 'por tarea' : 'mensual'}.`,
          )
          : t(
            `Calculated from monthly measured billable units and billable units per check. Editing this quantity uses the ${displayedBasisName} basis.`,
            `Calculado a partir de las unidades facturables medidas del mes y las unidades facturables por control. Al editar se usa la base ${displayedBasisName === 'per-task' ? 'por tarea' : 'mensual'}.`,
          );
      } else if (projected !== undefined) {
        projectionHint = t(
          `Calculated from ${sourceBasis === 'per-item' ? 'per-task usage' : 'monthly measured usage'}. Editing this quantity uses the ${displayedBasisName} basis.`,
          `Calculado a partir del ${sourceBasis === 'per-item' ? 'uso por tarea' : 'uso mensual medido'}. Al editar se usa la base ${displayedBasisName === 'per-task' ? 'por tarea' : 'mensual'}.`,
        );
      }
    }
    const sourceError = draft.touched || sourceDraft.touched
      ? errors[item.id]?.[field] ?? calculateServiceCosts([entry], category).errors[entry.id]?.[sourceField]
      : undefined;
    const checkFactorError = isChecking && sourceBasis === 'per-item' && basis === 'total-usage'
      && entry.fields.unitsPerCheck.touched && errors[item.id]?.unitsPerCheck
      ? t('Correct billable units per check under Per task, or enter measured monthly usage here.', 'Corregí las unidades facturables por control en Por tarea o ingresá aquí el uso mensual medido.')
      : undefined;
    const label = field === 'average' ? averageLabel(category) : t('Billable quantity per month', 'Cantidad facturable por mes');
    const activeBasis: ServiceBasis = basis;
    const unitsPerCheckHint = requiresPositiveFactor
      ? t('This factor calculates checks per task from monthly measured usage. It does not change monthly cost.', 'Este factor calcula los controles por tarea a partir del uso mensual medido. No cambia el costo mensual.')
      : undefined;
    const unitsPerCheckError = !disabled && entry.fields.unitsPerCheck.touched
      ? missingProjectionFactor
        ? t('Enter a positive value to calculate checks per task from monthly measured usage.', 'Ingresá un valor positivo para calcular los controles por tarea a partir del uso mensual medido.')
        : errors[item.id]?.unitsPerCheck ?? calculateServiceCosts([entry], category).errors[entry.id]?.unitsPerCheck
      : undefined;
    const unitsPerCheck = field === 'average' && isChecking
      ? <NumericField
        id={`service-${item.id}-unitsPerCheck`}
        label={t('Billable units per check', 'Unidades facturables por control')}
        value={entry.fields.unitsPerCheck.value}
        hint={unitsPerCheckHint}
        invalid={entry.fields.unitsPerCheck.invalid}
        disabled={disabled}
        onChange={value => updateField(item, 'unitsPerCheck', { value, invalid: false })}
        onInvalidInput={() => updateField(item, 'unitsPerCheck', { invalid: true })}
        onBlur={() => updateField(item, 'unitsPerCheck', { touched: true }, undefined, false)}
        error={unitsPerCheckError}
      />
      : null;

    return <div className="service-quantity-grid">
      <NumericField
        id={`service-${item.id}-${field}`}
        label={label}
        value={draft.value}
        displayValue={projected ?? ''}
        hint={projectionHint}
        invalid={sourceBasis === basis && sourceDraft.invalid}
        disabled={disabled}
        onChange={value => updateField(item, field, { value, invalid: false }, activeBasis)}
        onInvalidInput={() => updateField(item, field, { invalid: true }, activeBasis)}
        onBlur={() => updateField(item, field, { touched: true }, undefined, false)}
        error={!disabled && displayBasis(item) === basis ? checkFactorError ?? sourceError : undefined}
      />
      {unitsPerCheck}
    </div>;
  }

  function unitPrice(item: ServiceItem) {
    const entry = item.entry;
    const draft = entry.fields.unitPrice;
    const error = draft.touched ? (errors[item.id]?.unitPrice ?? calculateServiceCosts([entry], category).errors[entry.id]?.unitPrice) : undefined;
    const projectedRateHint = entry.authoredPriceUnit === entry.priceUnit
      ? undefined
      : t(
        `Calculated from the saved price ${billingUnitName(entry.authoredPriceUnit)}. Editing uses ${billingUnitName(entry.priceUnit)}.`,
        `Calculado a partir del precio guardado ${billingUnitName(entry.authoredPriceUnit)}. Al editar se usa ${billingUnitName(entry.priceUnit)}.`,
      );
    return <div className="service-rate-grid">
      <NumericField
        id={`service-${item.id}-unitPrice`}
        editingContext={String(entry.priceUnit)}
        {...(draft.invalid ? { retainedContext: String(entry.authoredPriceUnit) } : {})}
        label={t('Unit price', 'Precio unitario')}
        value={draft.value}
        displayValue={projectServicePrice(entry) ?? ''}
        hint={projectedRateHint}
        invalid={entry.authoredPriceUnit === entry.priceUnit && draft.invalid}
        disabled={disabled}
        onChange={value => updateField(item, 'unitPrice', { value, invalid: false })}
        onInvalidInput={() => updateField(item, 'unitPrice', { invalid: true })}
        onBlur={() => updateField(item, 'unitPrice', { touched: true }, undefined, false)}
        error={!disabled && displayBasis(item) !== 'allocated-bill' ? error : undefined}
        prefix={currencySymbol(currency)}
        className="money-field"
      />
      <label className="price-unit" htmlFor={`service-${item.id}-price-unit`}>
        <span className="visually-hidden">{t('Price unit', 'Unidad del precio')}</span>
        <select
          id={`service-${item.id}-price-unit`}
          aria-label={t('Price unit', 'Unidad del precio')}
          value={entry.priceUnit}
          disabled={disabled}
          onChange={event => replace(item.id, current => ({
            ...current,
            entry: { ...current.entry, priceUnit: Number(event.target.value) as BillingUnit },
          }), false)}
        >
          <option value="1">{billingUnitName(1)}</option>
          <option value="1000">{billingUnitName(1000)}</option>
          <option value="1000000">{billingUnitName(1000000)}</option>
        </select>
      </label>
    </div>;
  }

  function billAmount(item: ServiceItem) {
    const entry = item.entry;
    const draft = entry.fields.billAmount;
    const result = calculateServiceCosts([entry], category);
    return <NumericField
      id={`service-${item.id}-billAmount`}
      label={t('Bill amount per month', 'Monto facturado por mes')}
      value={draft.value}
      invalid={draft.invalid}
      disabled={disabled}
      prefix={currencySymbol(currency)}
      className="money-field"
      onChange={value => updateField(item, 'billAmount', { value, invalid: false }, 'allocated-bill')}
      onInvalidInput={() => updateField(item, 'billAmount', { invalid: true }, 'allocated-bill')}
      onBlur={() => updateField(item, 'billAmount', { touched: true }, undefined, false)}
      error={!disabled && draft.touched ? (errors[item.id]?.billAmount ?? result.errors[entry.id]?.billAmount) : undefined}
    />;
  }

  const rangeError = categoryRangeError || items.some(item => calculateServiceCosts([item.entry], category).rangeError);

  return <div className="inference-calculator service-calculator">
    <div className="inference-heading">
      <span>{t('Calculate service costs', 'Calcular costos de servicios')}</span>
      <span className="inference-currency">{t('Rates in', 'Tarifas en')} {currency}</span>
    </div>
    {items.map((item, index) => {
      const shownBasis = displayBasis(item);
      const average = <div hidden={shownBasis !== 'per-item'}>{quantity(item, 'average', 'per-item')}</div>;
      const total = <div hidden={shownBasis !== 'total-usage'}>{quantity(item, 'totalQuantity', 'total-usage')}</div>;
      const bill = <div hidden={shownBasis !== 'allocated-bill'}>{billAmount(item)}</div>;
      return <fieldset className="inference-entry service-charge" key={item.id} disabled={disabled}>
        <legend>{t('Charge', 'Cargo')} {index + 1}</legend>
        {canRemoveItems && <button type="button" className="text-button remove-usage" disabled={disabled} onClick={() => removeItem(item.id)}>
          {t('Remove charge', 'Eliminar cargo')}
        </button>}
        <label className="inference-select service-basis" htmlFor={`service-${item.id}-basis`}>
          <span>{t('Usage basis', 'Base de uso')}</span>
          <select
            id={`service-${item.id}-basis`}
            aria-label={t('Usage basis', 'Base de uso')}
            value={shownBasis}
            disabled={disabled}
            onChange={event => selectBasis(item, event.target.value as ServiceBasis)}
          >
            <option value="per-item">{t('Per task', 'Por tarea')}</option>
            <option value="total-usage">{t('Monthly total', 'Total mensual')}</option>
            <option value="allocated-bill">{t('Allocated bill', 'Monto asignado')}</option>
          </select>
        </label>
        {category === 'Actions and workflow infrastructure' && <div className="field-with-error service-tool-name">
          <label htmlFor={`service-${item.id}-tool-name`}>
            <span className="field-label-text">{t('Tool or API name', 'Nombre de la herramienta o API')}</span>
            <input
              id={`service-${item.id}-tool-name`}
              type="text"
              value={item.entry.toolName ?? ''}
              disabled={disabled}
              onChange={event => {
                const toolName = event.currentTarget.value;
                replace(item.id, current => ({
                  ...current,
                  entry: { ...current.entry, toolName },
                }));
              }}
            />
          </label>
        </div>}
        <div className="service-usage-fields" hidden={shownBasis === 'allocated-bill'}>
          {average}{total}{unitPrice(item)}
        </div>
        <div className="service-bill-fields">{bill}</div>
        {shareControl(item, disabled, errors, (changed, edited) => replace(item.id, () => changed, edited))}
      </fieldset>;
    })}
    {rangeError && !disabled && <p className="field-error" role="alert">{t('This service cost is too large for the supported range. Reduce the quantities or prices.', 'Este costo de servicio supera el rango admitido. Reducí las cantidades o los precios.')}</p>}
    <div className="inference-footer service-footer">
      <button className="add-usage" type="button" disabled={disabled} onClick={onAddCharge}><span aria-hidden="true">+ </span>{t('Add charge', 'Agregar cargo')}</button>
      <details className="usage-help">
        <summary>{t('How to count charges', 'Cómo contar los cargos')}</summary>
        <p>{t('Use a separate charge for each resource with a different rate. Enter billable quantities in the provider&apos;s billed unit and include minimums or rounding for the selected period.', 'Usá un cargo separado para cada recurso con una tarifa distinta. Ingresá las cantidades facturables en la unidad facturada por el proveedor e incluí los mínimos o redondeos del período elegido.')}</p>
        <p>{t('Allocate a shared resource once. Do not allocate usage already scoped to this workload a second time.', 'Asigná un recurso compartido una sola vez. No vuelvas a asignar un uso que ya corresponde a este flujo.')}</p>
      </details>
    </div>
  </div>;
}
