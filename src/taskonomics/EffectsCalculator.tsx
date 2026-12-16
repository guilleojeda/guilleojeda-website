import { useState } from 'react';
import { NumericField } from './NumericField';
import {
  calculateEffects,
  createConsequenceEntry,
  type EffectsField,
  type EffectsPeriod,
} from './effects';
import type { AmountResult, EstimateItem, NumericDraft, Period } from './estimate';
import { currencySymbol } from './money';
import { projectPeriodicValue } from './periodic';
import { t } from './i18n';

type EffectsItem = Extract<EstimateItem, { kind: 'effects' }>;

type Props = {
  items: EffectsItem[];
  tasksPerMonth: AmountResult;
  errors: Record<string, Record<string, string>>;
  currency: string;
  disabled: boolean;
  categoryRangeError: boolean;
  canRemoveItems: boolean;
  onChange: (items: EffectsItem[], edited: boolean) => void;
};

const labels: Record<EffectsField, string> = {
  incidents: t('Actual / expected incidents', 'Incidentes reales / esperados'),
  incrementalCost: t('Incremental cost per incident', 'Costo incremental por incidente'),
  remediationCost: t('Additional remediation cost', 'Costo adicional de remediación'),
};

function periodLabel(period: Period): string {
  return period === 'task' ? t('per task', 'por tarea') : t('per month', 'por mes');
}

function blankShare(): NumericDraft {
  return { value: '100', invalid: false, touched: false };
}

function nextId(items: EffectsItem[]): number {
  return Math.max(0, ...items.map(item => item.entry.id)) + 1;
}

export function EffectsCalculator({ items, tasksPerMonth, errors, currency, disabled, categoryRangeError, canRemoveItems, onChange }: Props) {
  const [displayPeriods, setDisplayPeriods] = useState<Record<string, Period>>({});

  function shownPeriod(item: EffectsItem, field: 'incidents' | 'remediationCost'): Period {
    const source = field === 'incidents' ? item.entry.incidentPeriod : item.entry.remediationPeriod;
    return displayPeriods[item.id + ':' + field] ?? source;
  }

  function replace(itemId: string, update: (item: EffectsItem) => EffectsItem, edited = true) {
    onChange(items.map(item => item.id === itemId ? update(item) : item), edited);
  }

  function removeItem(itemId: string) {
    setDisplayPeriods(previous => {
      const next = { ...previous };
      delete next[itemId + ':incidents'];
      delete next[itemId + ':remediationCost'];
      return next;
    });
    onChange(items.filter(item => item.id !== itemId), true);
  }

  function updateEntry(
    item: EffectsItem,
    field: EffectsField,
    changes: Partial<NumericDraft>,
    periodField?: 'incidents' | 'remediationCost',
    period?: Period,
    edited = true,
  ) {
    replace(item.id, current => ({
      ...current,
      entry: {
        ...current.entry,
        ...(periodField === 'incidents' && period && edited ? { incidentPeriod: period as EffectsPeriod } : {}),
        ...(periodField === 'remediationCost' && period && edited ? { remediationPeriod: period as EffectsPeriod } : {}),
        fields: { ...current.entry.fields, [field]: { ...current.entry.fields[field], ...changes } },
      },
    }), edited);
  }

  function basisSelect(item: EffectsItem, field: 'incidents' | 'remediationCost', label: string) {
    const shown = shownPeriod(item, field);
    return <label className="inference-select effects-basis" htmlFor={'consequence-' + item.id + '-' + field + '-basis'}>
      <span>{label}</span>
      <select
        id={'consequence-' + item.id + '-' + field + '-basis'}
        aria-label={label}
        value={shown}
        disabled={disabled}
        onChange={event => setDisplayPeriods(previous => ({ ...previous, [item.id + ':' + field]: event.target.value as Period }))}
      >
        <option value="task">{t('Per task', 'Por tarea')}</option>
        <option value="month">{t('Monthly total', 'Total mensual')}</option>
      </select>
    </label>;
  }

  function share(item: EffectsItem) {
    return <details className="usage-help allocation-help">
      <summary>{t('Allocate a shared cost', 'Asignar un costo compartido')}</summary>
      <p>{t('Apply the share attributable to this workload once.', 'Aplicar una vez la participación atribuible a esta carga.')}</p>
      <NumericField
        id={'consequence-' + item.id + '-share'}
        label={t('Share attributable to this workload (%)', 'Participación atribuible a esta carga (%)')}
        value={item.share.value}
        invalid={item.share.invalid}
        max={100}
        disabled={disabled}
        error={item.share.touched ? errors[item.id]?.share : undefined}
        onChange={value => replace(item.id, current => ({ ...current, share: { ...current.share, value, invalid: false } }), true)}
        onInvalidInput={() => replace(item.id, current => ({ ...current, share: { ...current.share, invalid: true } }), true)}
        onBlur={() => replace(item.id, current => ({ ...current, share: { ...current.share, touched: true } }), false)}
      />
    </details>;
  }

  const rangeError = categoryRangeError || items.some(item => calculateEffects([item.entry]).rangeError);

  return <div className="inference-calculator effects-calculator">
    <div className="inference-heading">
      <span>{t('Calculate downstream consequences', 'Calcular consecuencias posteriores')}</span>
      <span className="inference-currency">{t('Costs in', 'Costos en')} {currency}</span>
    </div>
    {items.map((item, index) => {
      const result = calculateEffects([item.entry]);
      const fieldErrors = result.errors[item.entry.id]!;
      const incidentShown = shownPeriod(item, 'incidents');
      const remediationShown = shownPeriod(item, 'remediationCost');
      return <fieldset className="inference-entry effect-entry" key={item.id} disabled={disabled}>
        <legend>{t('Consequence', 'Consecuencia')} {index + 1}</legend>
        {canRemoveItems && <button type="button" className="text-button remove-usage" disabled={disabled} onClick={() => removeItem(item.id)}>
          {t('Remove consequence', 'Eliminar consecuencia')}
        </button>}
        <div className="effects-period-grid">
          {basisSelect(item, 'incidents', t('Incident basis', 'Base de incidentes'))}
          {basisSelect(item, 'remediationCost', t('Remediation basis', 'Base de remediación'))}
        </div>
        <div className="effects-fields">
          {(['incidents', 'incrementalCost', 'remediationCost'] as const).map(field => {
            const draft = item.entry.fields[field];
            const periodic = field !== 'incrementalCost';
            const periodField = field === 'incidents' ? 'incidents' : field === 'remediationCost' ? 'remediationCost' : undefined;
            const shown = field === 'incidents' ? incidentShown : field === 'remediationCost' ? remediationShown : undefined;
            const authored = field === 'incidents' ? item.entry.incidentPeriod : field === 'remediationCost' ? item.entry.remediationPeriod : undefined;
            const displayValue = periodic && periodField && shown && authored
              ? projectPeriodicValue(draft.value, draft.invalid, authored, shown, tasksPerMonth) ?? ''
              : draft.value;
            const label = field === 'incidents'
              ? labels[field] + ' ' + periodLabel(incidentShown)
              : field === 'remediationCost'
                ? labels[field] + ' ' + periodLabel(remediationShown)
                : labels[field];
            return <NumericField
              key={field}
              id={'consequence-' + item.id + '-' + field}
              {...(periodField && shown ? { editingContext: shown } : {})}
              {...(periodField && draft.invalid && authored ? { retainedContext: authored } : {})}
              label={label}
              value={draft.value}
              displayValue={displayValue}
              invalid={(!periodField || authored === shown) && draft.invalid}
              disabled={disabled}
              onChange={value => updateEntry(item, field, { value, invalid: false }, periodField, shown)}
              onInvalidInput={() => updateEntry(item, field, { invalid: true }, periodField, shown)}
              onBlur={() => updateEntry(item, field, { touched: true }, undefined, undefined, false)}
              error={!disabled && draft.touched && (!periodField || authored === shown)
                ? (errors[item.id]?.[field] ?? fieldErrors[field])
                : undefined}
              {...(field === 'incidents' ? {} : { prefix: currencySymbol(currency) })}
              className={field === 'incidents' ? '' : 'money-field'}
            />;
          })}
        </div>
        {(item.entry.incidentPeriod !== incidentShown || item.entry.remediationPeriod !== remediationShown) && <p className="basis-projection-note">{t('Calculated from the saved incident and remediation bases; editing an amount adopts only its displayed basis.', 'Calculado a partir de las bases de incidentes y remediación guardadas; editar un importe adopta sólo la base mostrada.')}</p>}
        {share(item)}
      </fieldset>;
    })}
    {rangeError && !disabled && <p className="field-error effects-range-error" role="alert">{t('The calculated amount is too large for the supported range.', 'El importe calculado supera el rango admitido.')}</p>}
    <button type="button" className="text-button add-consequence" disabled={disabled} onClick={() => {
      const id = nextId(items);
      onChange([...items, { id: 'consequence-' + id, kind: 'effects', share: blankShare(), entry: createConsequenceEntry(id) }], true);
    }}>
      {t('Add consequence', 'Agregar consecuencia')}
    </button>
  </div>;
}
