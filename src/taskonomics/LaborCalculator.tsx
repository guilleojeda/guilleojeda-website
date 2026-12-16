import { useState } from 'react';
import { NumericField } from './NumericField';
import {
  calculateLaborEntry,
  createLaborEntry,
  parseLaborRateDraft,
  type LaborCategory,
  type LaborEntry,
  type LaborField,
  type LaborPeriodKey,
  type LaborRateDraft,
  type LaborWorkType,
} from './labor';
import type { AmountResult, CategoryId, EstimateItem, NumericDraft, Period } from './estimate';
import { currencySymbol, formatMoney } from './money';
import { projectPeriodicValue } from './periodic';
import { isRangeError, parseCount } from './calculations';
import { t } from './i18n';

type LaborItem = Extract<EstimateItem, { kind: 'labor' }>;

type Props = {
  categoryId: CategoryId;
  category: LaborCategory;
  items: LaborItem[];
  tasksPerMonth: AmountResult;
  resultErrors: Record<string, Record<string, string>>;
  sharedRate: LaborRateDraft;
  currency: string;
  disabled: boolean;
  categoryRangeError: boolean;
  canRemoveItems: boolean;
  onChange: (items: LaborItem[], edited: boolean) => void;
  onEditSharedRate: () => void;
};

function blankShare(): NumericDraft {
  return { value: '100', invalid: false, touched: false };
}

function nextId(items: LaborItem[]): number {
  return Math.max(0, ...items.map(item => item.entry.id)) + 1;
}

function laborPeriodKey(category: LaborCategory, workType: LaborWorkType): LaborPeriodKey {
  if (category === 'Human work') return 'humanWork';
  if (workType === 'Correction') return 'correction';
  if (workType === 'Manual fallback') return 'manualFallback';
  return 'externalFee';
}

function workTypeLabel(type: LaborWorkType): string {
  if (type === 'Correction') return t('Correction', 'Corrección');
  if (type === 'Manual fallback') return t('Manual fallback', 'Trabajo manual alternativo');
  return t('External fee', 'Tarifa externa');
}

export function LaborCalculator({
  categoryId,
  category,
  items,
  tasksPerMonth,
  resultErrors,
  sharedRate,
  currency,
  disabled,
  categoryRangeError,
  canRemoveItems,
  onChange,
  onEditSharedRate,
}: Props) {
  const isHuman = category === 'Human work';
  const [displayPeriods, setDisplayPeriods] = useState<Record<string, Period>>({});
  const parsedSharedRate = parseLaborRateDraft(sharedRate);
  const sharedStatus = 'value' in parsedSharedRate
    ? formatMoney(parsedSharedRate.value, currency) + ' ' + t('/ hour', '/ hora')
    : parsedSharedRate.kind === 'invalid' ? t('Needs correction', 'Requiere corrección') : t('Needs input', 'Requiere un valor');

  function shownPeriod(item: LaborItem, key: LaborPeriodKey): Period {
    return displayPeriods[item.id + ':' + key] ?? item.entry.periods[key];
  }

  function replace(itemId: string, update: (item: LaborItem) => LaborItem, edited = true) {
    onChange(items.map(item => item.id === itemId ? update(item) : item), edited);
  }

  function updateEntry(item: LaborItem, update: (entry: LaborEntry) => LaborEntry, edited = true) {
    replace(item.id, current => ({ ...current, entry: update(current.entry) }), edited);
  }

  function removeItem(itemId: string) {
    setDisplayPeriods(previous => Object.fromEntries(
      Object.entries(previous).filter(([key]) => !key.startsWith(itemId + ':')),
    ));
    onChange(items.filter(item => item.id !== itemId), true);
  }

  type FieldOptions = {
    count?: boolean;
    prefix?: string;
    inactive?: boolean;
  } & (
    | { periodKey: LaborPeriodKey; displayPeriod: Period }
    | { periodKey?: undefined; displayPeriod?: undefined }
  );

  function field(item: LaborItem, name: LaborField, label: string, options: FieldOptions = {}) {
    const entry = item.entry;
    const draft = entry.fields[name];
    const periodKey = options.periodKey;
    const authoredPeriod = periodKey ? entry.periods[periodKey] : undefined;
    const displayPeriod = periodKey ? options.displayPeriod : undefined;
    const error = draft.touched ? (resultErrors[item.id]?.[name] ?? calculateLaborEntry(entry, category, sharedRate).errors[name]) : undefined;
    const activeError = draft.invalid && (!periodKey || authoredPeriod === displayPeriod)
      ? error ?? t('Enter a valid number.', 'Ingresá un número válido.')
      : error;
    const invalidMeasuredCount = options.count && authoredPeriod === 'month' && displayPeriod === 'task'
      && (draft.invalid || !('value' in parseCount(draft.value)));
    const projected = periodKey && displayPeriod
      ? invalidMeasuredCount
        ? ''
        : projectPeriodicValue(draft.value, draft.invalid, authoredPeriod!, displayPeriod, tasksPerMonth) ?? ''
      : draft.value;

    function commit(changes: Partial<typeof draft>, edited = true) {
      updateEntry(item, previous => ({
        ...previous,
        ...(periodKey && displayPeriod && edited
          ? { periods: { ...previous.periods, [periodKey]: displayPeriod } }
          : {}),
        fields: { ...previous.fields, [name]: { ...previous.fields[name], ...changes } },
      }), edited);
    }

    const inputBasisId = periodKey ? periodKey + '-' + displayPeriod : 'field';
    const externalFee = name === 'feeAmount';
    return <NumericField
      id={'labor-' + item.id + '-' + name + '-' + inputBasisId}
      {...(externalFee && displayPeriod ? { editingContext: displayPeriod } : {})}
      {...(externalFee && draft.invalid && authoredPeriod ? { retainedContext: authoredPeriod } : {})}
      label={label}
      value={draft.value}
      displayValue={projected}
      invalid={(!periodKey || authoredPeriod === displayPeriod) && draft.invalid}
      disabled={disabled || Boolean(options.inactive)}
      step={options.count && (!periodKey || authoredPeriod === displayPeriod) ? '1' : 'any'}
      onChange={value => commit({ value, invalid: false })}
      onInvalidInput={() => commit({ invalid: true })}
      onBlur={() => commit({ touched: true }, false)}
      error={!disabled && !options.inactive && (!externalFee || authoredPeriod === displayPeriod) ? activeError : undefined}
      className={options.prefix ? 'money-field' : ''}
      {...(options.prefix ? { prefix: options.prefix } : {})}
    />;
  }

  function share(item: LaborItem) {
    return <details className="usage-help allocation-help">
      <summary>{t('Allocate a shared cost', 'Asignar un costo compartido')}</summary>
      <p>{t('Apply the share attributable to this workload once.', 'Aplicar una vez la participación atribuible a esta carga.')}</p>
      <NumericField
        id={'labor-' + item.id + '-share'}
        label={t('Share attributable to this workload (%)', 'Participación atribuible a esta carga (%)')}
        value={item.share.value}
        invalid={item.share.invalid}
        max={100}
        disabled={disabled}
        error={item.share.touched ? resultErrors[item.id]?.share : undefined}
        onChange={value => replace(item.id, current => ({ ...current, share: { ...current.share, value, invalid: false } }), true)}
        onInvalidInput={() => replace(item.id, current => ({ ...current, share: { ...current.share, invalid: true } }), true)}
        onBlur={() => replace(item.id, current => ({ ...current, share: { ...current.share, touched: true } }), false)}
      />
    </details>;
  }

  function setPeriod(item: LaborItem, key: LaborPeriodKey, period: Period) {
    setDisplayPeriods(previous => ({ ...previous, [item.id + ':' + key]: period }));
  }

  function basisSelect(item: LaborItem, key: LaborPeriodKey, label = t('Activity basis', 'Base de actividad')) {
    const shown = shownPeriod(item, key);
    return <label className="inference-select labor-basis-select" htmlFor={'labor-' + item.id + '-' + key + '-basis'}>
      <span>{label}</span>
      <select
        id={'labor-' + item.id + '-' + key + '-basis'}
        aria-label={label}
        value={shown}
        disabled={disabled}
        onChange={event => setPeriod(item, key, event.target.value as Period)}
      >
        <option value="task">{t('Per task', 'Por tarea')}</option>
        <option value="month">{t('Monthly total', 'Total mensual')}</option>
      </select>
    </label>;
  }

  const rangeError = categoryRangeError || items.some(item => {
    const { numerator } = calculateLaborEntry(item.entry, category, sharedRate);
    return isRangeError(numerator);
  });

  return <div className="inference-calculator labor-calculator">
    <div className="inference-heading">
      <span>{isHuman ? t('Calculate human work', 'Calcular trabajo humano') : t('Calculate corrections and fallback', 'Calcular correcciones y trabajo manual alternativo')}</span>
      <span className="inference-currency">{t('Rates in', 'Tarifas en')} {currency}</span>
    </div>
    {items.map((item, index) => {
      const entry = item.entry;
      const key = laborPeriodKey(category, entry.workType);
      const shown = shownPeriod(item, key);
      const entryLabel = isHuman ? t('Activity', 'Actividad') : t('Rework', 'Retrabajo');
      const rowLabel = entryLabel + ' ' + (index + 1);
      const countNames = isHuman
        ? { task: t('Activities per task', 'Actividades por tarea'), month: t('Activities per month', 'Actividades por mes') }
        : entry.workType === 'Correction'
          ? { task: t('Corrections per task', 'Correcciones por tarea'), month: t('Corrections per month', 'Correcciones por mes') }
          : { task: t('Fallbacks per task', 'Fallbacks por tarea'), month: t('Fallbacks per month', 'Fallbacks por mes') };
      const rateControls = <div className="labor-rate-controls" hidden={entry.workType === 'External fee'}>
        <label className="inference-select labor-rate-select" htmlFor={'labor-' + item.id + '-hourly-rate-mode'}>
          <span>{t('Hourly rate', 'Tarifa por hora')}</span>
          <select
            id={'labor-' + item.id + '-hourly-rate-mode'}
            aria-label={t('Hourly rate', 'Tarifa por hora')}
            value={entry.rateMode}
            disabled={disabled || entry.workType === 'External fee'}
            onChange={event => updateEntry(item, previous => ({ ...previous, rateMode: event.target.value as LaborEntry['rateMode'] }))}
          >
            <option value="shared">{t('Shared rate', 'Tarifa compartida')}</option>
            <option value="custom">{t('Custom rate', 'Tarifa personalizada')}</option>
          </select>
        </label>
        <div className="labor-shared-rate" hidden={entry.rateMode !== 'shared'}>
          <span>{t('Shared hourly rate', 'Tarifa por hora compartida')}</span>
          <output aria-label={t('Shared hourly rate', 'Tarifa por hora compartida')}>{sharedStatus}</output>
          <button type="button" className="text-button" disabled={disabled} onClick={onEditSharedRate}>{t('Edit shared hourly rate', 'Editar tarifa por hora compartida')}</button>
        </div>
        <div className="labor-custom-rate" hidden={entry.rateMode !== 'custom'}>
          {field(item, 'customHourlyRate', t('Custom hourly rate', 'Tarifa por hora personalizada'), { prefix: currencySymbol(currency), inactive: entry.rateMode !== 'custom' })}
        </div>
      </div>;

      return <fieldset className="inference-entry labor-entry" key={item.id} disabled={disabled}>
        <legend>{rowLabel}</legend>
        {canRemoveItems && <button type="button" className="text-button remove-usage" disabled={disabled} onClick={() => removeItem(item.id)}>{t('Remove activity', 'Eliminar actividad')}</button>}
        {!isHuman && <label className="inference-select labor-work-type" htmlFor={'labor-' + item.id + '-work-type'}>
          <span>{t('Work type', 'Tipo de trabajo')}</span>
          <select
            id={'labor-' + item.id + '-work-type'}
            aria-label={t('Work type', 'Tipo de trabajo')}
            value={entry.workType}
            disabled={disabled}
            onChange={event => updateEntry(item, previous => ({ ...previous, workType: event.target.value as LaborWorkType }))}
          >
            {(['Correction', 'Manual fallback', 'External fee'] as const satisfies readonly LaborWorkType[]).map(type => <option key={type} value={type}>{workTypeLabel(type)}</option>)}
          </select>
        </label>}
        {isHuman ? <div className="labor-fields labor-standard-fields">
          {basisSelect(item, 'humanWork')}
          <div hidden={shown !== 'task'}>{field(item, 'items', countNames.task, { count: true, periodKey: 'humanWork', displayPeriod: 'task' })}</div>
          <div hidden={shown !== 'month'}>{field(item, 'items', countNames.month, { count: true, periodKey: 'humanWork', displayPeriod: 'month' })}</div>
              {field(item, 'minutes', t('Minutes per item', 'Minutos por elemento'))}
              {entry.periods.humanWork !== shown && <p className="basis-projection-note">{entry.periods.humanWork === 'task'
                ? t('Calculated from the per-task frequency; editing adopts this basis.', 'Calculado a partir de la frecuencia por tarea; editar adopta esta base.')
                : t('Calculated from the monthly count; editing adopts this basis.', 'Calculado a partir del conteo mensual; editar adopta esta base.')}</p>}
        </div> : <>
          <div hidden={entry.workType !== 'Correction'}>
            {basisSelect(item, 'correction')}
            <div className="labor-fields">
              <div hidden={shown !== 'task'}>{field(item, 'correctionItems', countNames.task, { count: true, periodKey: 'correction', displayPeriod: 'task' })}</div>
              <div hidden={shown !== 'month'}>{field(item, 'correctionItems', countNames.month, { count: true, periodKey: 'correction', displayPeriod: 'month' })}</div>
              {field(item, 'extraMinutes', t('Extra minutes per item', 'Minutos adicionales por elemento'))}
              {entry.periods.correction !== shown && <p className="basis-projection-note">{entry.periods.correction === 'task'
                ? t('Calculated from the per-task frequency; editing adopts this basis.', 'Calculado a partir de la frecuencia por tarea; editar adopta esta base.')
                : t('Calculated from the monthly count; editing adopts this basis.', 'Calculado a partir del conteo mensual; editar adopta esta base.')}</p>}
            </div>
          </div>
          <div hidden={entry.workType !== 'Manual fallback'}>
            {basisSelect(item, 'manualFallback')}
            <div className="labor-fields">
              <div hidden={shown !== 'task'}>{field(item, 'fallbackItems', countNames.task, { count: true, periodKey: 'manualFallback', displayPeriod: 'task' })}</div>
              <div hidden={shown !== 'month'}>{field(item, 'fallbackItems', countNames.month, { count: true, periodKey: 'manualFallback', displayPeriod: 'month' })}</div>
              {field(item, 'remainingMinutes', t('Remaining minutes per item', 'Minutos restantes por elemento'))}
              {entry.periods.manualFallback !== shown && <p className="basis-projection-note">{entry.periods.manualFallback === 'task'
                ? t('Calculated from the per-task frequency; editing adopts this basis.', 'Calculado a partir de la frecuencia por tarea; editar adopta esta base.')
                : t('Calculated from the monthly count; editing adopts this basis.', 'Calculado a partir del conteo mensual; editar adopta esta base.')}</p>}
            </div>
          </div>
          <div hidden={entry.workType !== 'External fee'}>
            {basisSelect(item, 'externalFee', t('Fee basis', 'Base de tarifa'))}
            <div className="labor-fields labor-fee-fields">
              {field(item, 'feeAmount', shown === 'task' ? t('Fee amount per task', 'Importe de tarifa por tarea') : t('Fee amount per month', 'Importe de tarifa por mes'), { prefix: currencySymbol(currency), periodKey: 'externalFee', displayPeriod: shown })}
              {entry.periods.externalFee !== shown && <p className="basis-projection-note">{entry.periods.externalFee === 'task'
                ? t('Calculated from the per-task amount; editing adopts this basis.', 'Calculado a partir del importe por tarea; editar adopta esta base.')
                : t('Calculated from the monthly amount; editing adopts this basis.', 'Calculado a partir del importe mensual; editar adopta esta base.')}</p>}
            </div>
          </div>
          {rateControls}
        </>}
        {isHuman && rateControls}
        {share(item)}
        <details className="usage-help">
          <summary>{isHuman ? t('What counts as normal work?', '¿Qué cuenta como trabajo normal?') : t('How to count corrections and fallback', 'Cómo contar las correcciones y el trabajo manual alternativo')}</summary>
          {isHuman
            ? <p>{t('Include normal preparation, instructions, supervision, review and approval. Use a separate activity when the role or rate differs. Monthly totals are observed counts; per-task frequencies may be fractional.', 'Incluí la preparación habitual, las instrucciones, la supervisión, la revisión y la aprobación. Usá una actividad separada cuando cambie el rol o la tarifa. Los totales mensuales son conteos observados; las frecuencias por tarea pueden ser fraccionarias.')}</p>
            : <>
              <p>{t("Count only additional correction time and remaining manual completion time. Keep those minutes separate and non-overlapping, and count each person's time once.", 'Contá sólo el tiempo adicional de corrección y el que falte para terminar la tarea a mano. Separá esos tiempos y contá una sola vez los minutos de cada persona.')}</p>
              <p>{t('Leave model retries and repeated API calls in their original categories. An external fee should not include labor entered here.', 'Dejá los reintentos del modelo y las llamadas API repetidas en sus categorías originales. Una tarifa externa no debe incluir el trabajo humano ingresado aquí.')}</p>
            </>}
        </details>
      </fieldset>;
    })}
    {rangeError && !disabled && <p className="field-error" role="alert">{t('This labor cost is too large for the supported range. Reduce the time or rate.', 'Este costo laboral supera el rango admitido. Reduce el tiempo o la tarifa.')}</p>}
    <div className="inference-footer labor-footer">
      <button className="add-usage" type="button" disabled={disabled} onClick={() => {
        const id = nextId(items);
        const entry = createLaborEntry(id, category);
        const last = items[items.length - 1];
        if (last) {
          const key = laborPeriodKey(category, last.entry.workType);
          entry.periods[key] = shownPeriod(last, key);
        }
        onChange([...items, { id: `${categoryId}-labor-${id}`, kind: 'labor', category, share: blankShare(), entry }], true);
      }}><span aria-hidden="true">+ </span>{isHuman ? t('Add activity', 'Agregar actividad') : t('Add rework', 'Agregar retrabajo')}</button>
    </div>
  </div>;
}
