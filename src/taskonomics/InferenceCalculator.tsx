import { useState, type ReactNode } from 'react';
import { NumericField } from './NumericField';
import {
  activeInferenceMeters,
  inferencePromptBandIssue,
  inferencePricingIssue,
  inferenceUsage,
  projectInferencePrice,
  setOtherInferencePricing,
  type InferenceEntry,
  type InferenceField,
  type TokenKind,
} from './inference';
import {
  bedrockModels,
  bedrockRate,
  bedrockScope,
  cacheWriteDurationLabels,
  formatBedrockPrice,
  type BedrockModel,
  type ModelUsage,
  type TokenMeter,
} from './bedrockPrices';
import type { AmountResult, EstimateItem, NumericDraft, Period } from './estimate';
import { t } from './i18n';
import { currencySymbol } from './money';
import { projectPeriodicValue } from './periodic';

type InferenceItem = Extract<EstimateItem, { kind: 'inference' }>;

type Props = {
  items: InferenceItem[];
  tasksPerMonth: AmountResult;
  currency: string;
  disabled: boolean;
  categoryRangeError: boolean;
  rangeErrors: Record<string, boolean>;
  canRemoveItems: boolean;
  errors: Record<string, Record<string, string>>;
  onChange: (items: InferenceItem[], edited: boolean) => void;
  onAddUsage: () => void;
  onUseKnownCost: (item: InferenceItem) => void;
};

const tokenLabels: Record<TokenKind, string> = {
  input: 'Input', output: 'Output', cacheRead: 'Cache-read', cacheWrite: 'Cache-write',
};

const tokenMeters: readonly TokenMeter[] = ['input', 'output', 'cacheRead', 'cacheWrite'];

function modelGroupLabel(group: ModelUsage): string {
  if (group === 'generation') return t('Text generation', 'Generación de texto');
  if (group === 'embedding') return t('Text embeddings', 'Embeddings de texto');
  return t('Reranking', 'Reordenamiento');
}

function periodLabel(period: Period): string {
  return period === 'task' ? t('task', 'tarea') : t('month', 'mes');
}

function tokenLabel(token: TokenKind, generation: boolean): string {
  if (generation && token === 'input') return t('Uncached input', 'Entrada sin caché');
  if (token === 'input') return t(tokenLabels[token], 'Entrada');
  if (token === 'output') return t(tokenLabels[token], 'Salida');
  if (token === 'cacheRead') return t(tokenLabels[token], 'Lectura de caché');
  return t(tokenLabels[token], 'Escritura de caché');
}

function priceUnitLabel(unit: 1 | 1000 | 1000000): string {
  if (unit === 1) return t('per token', 'por token');
  if (unit === 1000) return t('per 1K tokens', 'por 1 mil tokens');
  return t('per 1M tokens', 'por 1 millón de tokens');
}

function periodFields(shown: Period, render: (basis: Period) => ReactNode) {
  // Keep unfinished native number text in the input for its own basis.
  return (['task', 'month'] as const).map(basis =>
    <div key={basis} hidden={basis !== shown}>{render(basis)}</div>);
}

function projectField(
  draft: NumericDraft,
  authored: Period,
  shown: Period,
  tasksPerMonth: AmountResult,
  fieldError: string | undefined,
) {
  const converting = authored !== shown;
  const displayValue = converting && fieldError ? ''
    : projectPeriodicValue(draft.value, draft.invalid, authored, shown, tasksPerMonth) ?? '';
  const hint = converting && displayValue !== ''
    ? t(
      `Projected from ${authored === 'task' ? 'per task' : 'monthly total'} using the task count.`,
      `Proyectado desde ${authored === 'task' ? 'el valor por tarea' : 'el total mensual'} con la cantidad de tareas.`,
    )
    : undefined;
  const error = draft.touched && fieldError
    ? converting
      ? t(
        `Correct the ${authored === 'task' ? 'per-task quantity' : 'monthly total'}, or enter a ${shown === 'task' ? 'per-task' : 'monthly'} quantity here.`,
        `Corregí ${authored === 'task' ? 'la cantidad por tarea' : 'el total mensual'} o ingresá aquí una cantidad ${shown === 'task' ? 'por tarea' : 'mensual'}.`,
      )
      : fieldError
    : undefined;
  return { displayValue, hint, error };
}

function activeAssumptions(entry: InferenceEntry): string {
  const generation = inferenceUsage(entry) === 'generation';
  const activeMeters = activeInferenceMeters(entry);
  const meters = activeMeters.map(meter => meter === 'search'
    ? t('search units', 'unidades de búsqueda')
    : meter === 'cacheRead' ? t('cache-read tokens', 'tokens de lectura de caché')
      : meter === 'cacheWrite' ? t('cache-write tokens', 'tokens de escritura de caché')
        : t(
          `${generation && meter === 'input' ? 'uncached input' : meter} tokens`,
          `tokens de ${(generation && meter === 'input' ? t('uncached input', 'entrada sin caché') : tokenLabel(meter, false)).toLowerCase()}`,
        ));
  const duration = inferenceUsage(entry) === 'generation' && entry.cacheWriteEnabled && activeMeters.includes('cacheWrite')
    ? t(`; ${cacheWriteDurationLabels[entry.cacheWriteDuration]} cache-write duration`, `; ${cacheWriteDurationLabels[entry.cacheWriteDuration]} de duración de escritura de caché`)
    : '';
  return `${meters.join(', ')}${duration}`;
}

export function InferenceCalculator({ items, tasksPerMonth, currency, disabled, categoryRangeError, rangeErrors, canRemoveItems, errors,
  onChange, onAddUsage, onUseKnownCost }: Props) {
  const [displayPeriods, setDisplayPeriods] = useState<Record<string, Period>>(() =>
    Object.fromEntries(items.map(item => [item.id, item.period])));
  const [searchDisplayPeriods, setSearchDisplayPeriods] = useState<Record<string, Period>>(() =>
    Object.fromEntries(items.map(item => [item.id, item.entry.searchPeriod])));

  function shownPeriod(item: InferenceItem): Period {
    return displayPeriods[item.id] ?? item.period;
  }

  function shownSearchPeriod(item: InferenceItem): Period {
    return searchDisplayPeriods[item.id] ?? item.entry.searchPeriod;
  }

  function replace(itemId: string, update: (item: InferenceItem) => InferenceItem, edited = true) {
    onChange(items.map(item => item.id === itemId ? update(item) : item), edited);
  }

  function clearDisplayedPeriods(itemId: string) {
    setDisplayPeriods(previous => {
      const next = { ...previous };
      delete next[itemId];
      return next;
    });
    setSearchDisplayPeriods(previous => {
      const next = { ...previous };
      delete next[itemId];
      return next;
    });
  }

  function removeItem(itemId: string) {
    clearDisplayedPeriods(itemId);
    onChange(items.filter(item => item.id !== itemId), true);
  }

  function updateEntry(itemId: string, update: (entry: InferenceEntry) => InferenceEntry, period?: Period, edited = true) {
    replace(itemId, item => ({
      ...item,
      ...(period ? { period } : {}),
      entry: {
        ...update(item.entry),
        ...(period && item.entry.quantityMode === 'average'
          ? { callMode: period === 'task' ? 'per-item' as const : 'total' as const }
          : {}),
      },
    }), edited);
  }

  function updateField(
    item: InferenceItem,
    field: InferenceField,
    changes: Partial<NumericDraft>,
    period?: Period,
    token?: TokenKind,
    edited = true,
  ) {
    const measuredQuantityPeriod = item.entry.quantityMode === 'measured'
      && field.endsWith('Total') && token && period
      ? { token, period }
      : undefined;
    updateEntry(item.id, entry => ({
      ...entry,
      ...(measuredQuantityPeriod && edited
        ? { quantityPeriods: { ...entry.quantityPeriods, [measuredQuantityPeriod.token]: measuredQuantityPeriod.period } }
        : {}),
      ...(token && field.endsWith('Price') && edited
        ? { priceUnits: { ...entry.priceUnits, [token]: entry.units[token] } }
        : {}),
      fields: { ...entry.fields, [field]: { ...entry.fields[field], ...changes } },
    }), measuredQuantityPeriod ? undefined : period, edited);
  }

  function selectModel(item: InferenceItem, modelId: string) {
    if (modelId === 'other') {
      updateEntry(item.id, current => setOtherInferencePricing(current, currency));
      return;
    }
    // Every non-Other value is rendered from this catalog, so it has a matching row.
    const nextModel = bedrockModels.find(model => model.id === modelId)!;
    updateEntry(item.id, current => ({ ...current, pricing: { kind: 'bedrock', model: nextModel, option: nextModel.options[0] } }));
  }

  function selectPricingOption(item: InferenceItem, model: BedrockModel, optionIndex: number) {
    // The select's selectedIndex identifies one of its rendered options in model.options.
    const option = model.options[optionIndex]!;
    updateEntry(item.id, current => ({ ...current, pricing: { kind: 'bedrock', model, option } }));
  }

  function share(item: InferenceItem) {
    const itemErrors = errors[item.id] ?? {};
    return <details className="usage-help allocation-help">
      <summary>{t('Allocate a shared cost', 'Asignar un costo compartido')}</summary>
      <p>{t('Apply the share attributable to this workload once.', 'Aplicar una vez la participación atribuible a esta carga.')}</p>
      <NumericField
        id={`usage-${item.id}-share`}
        label={t('Share attributable to this workload (%)', 'Participación atribuible a esta carga (%)')}
        value={item.share.value}
        invalid={item.share.invalid}
        max={100}
        disabled={disabled}
        error={item.share.touched ? itemErrors.share : undefined}
        onChange={value => replace(item.id, current => ({ ...current, share: { ...current.share, value, invalid: false } }))}
        onInvalidInput={() => replace(item.id, current => ({ ...current, share: { ...current.share, invalid: true } }))}
        onBlur={() => replace(item.id, current => ({ ...current, share: { ...current.share, touched: true } }), false)}
      />
    </details>;
  }

  function tokenQuantity(item: InferenceItem, token: TokenKind, period?: Period) {
    const entry = item.entry;
    const field = `${token}${period ? 'Total' : 'Average'}` as const;
    const draft = entry.fields[field];
    const quantityLabel = tokenLabel(token, inferenceUsage(entry) === 'generation');
    const englishQuantityLabel = inferenceUsage(entry) === 'generation' && token === 'input' ? 'Uncached input' : tokenLabels[token];
    const label = period
      ? t(
        `Total ${englishQuantityLabel.toLowerCase()} tokens per ${period}`,
        `Total de tokens ${quantityLabel.toLowerCase()} por ${periodLabel(period)}`,
      )
      : t(`${englishQuantityLabel} tokens per call`, `Tokens de ${quantityLabel.toLowerCase()} por llamada`);
    const authoredPeriod = entry.quantityPeriods[token];
    const presentation = projectField(draft, authoredPeriod, period ?? authoredPeriod, tasksPerMonth, errors[item.id]?.[field]);

    return <NumericField
      id={`usage-${item.id}-${field}-${period ?? 'per-call'}`}
      label={label}
      value={draft.value}
      displayValue={presentation.displayValue}
      hint={presentation.hint}
      invalid={(!period || authoredPeriod === period) && draft.invalid}
      disabled={disabled}
      step={authoredPeriod === period ? '1' : 'any'}
      onChange={value => updateField(item, field, { value, invalid: false }, period, token)}
      onInvalidInput={() => updateField(item, field, { invalid: true }, period, token)}
      onBlur={() => updateField(item, field, { touched: true }, undefined, undefined, false)}
      error={!disabled ? presentation.error : undefined}
    />;
  }

  function tokenChargeFields(item: InferenceItem, token: TokenKind) {
    const average = item.entry.quantityMode === 'average';
    return <>
      <div hidden={!average}>{tokenQuantity(item, token)}</div>
      <div hidden={average}>
        {periodFields(shownPeriod(item), basis => tokenQuantity(item, token, basis))}
      </div>
      {price(item, token)}
    </>;
  }

  function searchQuantity(item: InferenceItem, shown: Period) {
    const entry = item.entry;
    const draft = entry.fields.searchUnits;
    const presentation = projectField(draft, entry.searchPeriod, shown, tasksPerMonth, errors[item.id]?.searchUnits);
    return <NumericField
      id={`usage-${item.id}-searchUnits-${shown}`}
      label={t(`Search units per ${shown}`, `Unidades de búsqueda por ${periodLabel(shown)}`)}
      value={draft.value}
      displayValue={presentation.displayValue}
      hint={presentation.hint}
      invalid={entry.searchPeriod === shown && draft.invalid}
      disabled={disabled}
      step={shown === 'month' && entry.searchPeriod === shown ? '1' : 'any'}
      onChange={value => updateEntry(item.id, current => ({
        ...current,
        searchPeriod: shown,
        fields: { ...current.fields, searchUnits: { ...current.fields.searchUnits, value, invalid: false } },
      }))}
      onInvalidInput={() => updateEntry(item.id, current => ({
        ...current,
        searchPeriod: shown,
        fields: { ...current.fields, searchUnits: { ...current.fields.searchUnits, invalid: true } },
      }))}
      onBlur={() => updateEntry(item.id, current => ({
        ...current,
        fields: { ...current.fields, searchUnits: { ...current.fields.searchUnits, touched: true } },
      }), undefined, false)}
      error={!disabled ? presentation.error : undefined}
    />;
  }

  function price(item: InferenceItem, token: TokenKind) {
    const entry = item.entry;
    const field: InferenceField = `${token}Price`;
    const englishToken = inferenceUsage(entry) === 'generation' && token === 'input' ? 'Uncached input' : tokenLabels[token];
    const label = t(`${englishToken} price`, `Precio de ${tokenLabel(token, inferenceUsage(entry) === 'generation') .toLowerCase()}`);
    if (entry.pricing.kind === 'bedrock') {
      const rate = bedrockRate(entry.pricing.option, token, entry.cacheWriteDuration);
      return rate === undefined ? null : <div className="catalog-price-wrap">
        <span>{label}</span>
        <output className="catalog-price" role="status" aria-label={label}>{formatBedrockPrice(rate, token)}</output>
      </div>;
    }

    const draft = entry.fields[field];
    const authoredUnit = entry.priceUnits[token];
    const shownUnit = entry.units[token];
    return <div className="inference-price">
      <NumericField
        id={`usage-${item.id}-${field}`}
        editingContext={String(shownUnit)}
        {...(draft.invalid ? { retainedContext: String(authoredUnit) } : {})}
        label={label}
        value={draft.value}
        displayValue={projectInferencePrice(entry, token) ?? ''}
        hint={authoredUnit === shownUnit ? undefined
          : t(
            `Calculated from the saved price ${priceUnitLabel(authoredUnit)}. Editing uses ${priceUnitLabel(shownUnit)}.`,
            `Calculado a partir del precio guardado ${priceUnitLabel(authoredUnit)}. Al editar se usa ${priceUnitLabel(shownUnit)}.`,
          )}
        invalid={authoredUnit === shownUnit && draft.invalid}
        disabled={disabled}
        onChange={value => updateField(item, field, { value, invalid: false }, undefined, token)}
        onInvalidInput={() => updateField(item, field, { invalid: true }, undefined, token)}
        onBlur={() => updateField(item, field, { touched: true }, undefined, undefined, false)}
        error={!disabled && draft.touched ? errors[item.id]?.[field] : undefined}
        prefix={currencySymbol(currency)}
        className="money-field"
      />
      <label className="price-unit" htmlFor={`usage-${item.id}-${token}-price-unit`}>
        <span className="visually-hidden">{t(`${englishToken} price unit`, `Unidad del ${label.toLowerCase()}`)}</span>
        <select
          id={`usage-${item.id}-${token}-price-unit`}
          aria-label={t(`${label} unit`, `${label} por unidad`)}
          value={shownUnit}
          disabled={disabled}
          onChange={event => updateEntry(item.id, current => ({
            ...current,
            units: { ...current.units, [token]: Number(event.target.value) as InferenceEntry['units'][TokenKind] },
          }), undefined, false)}
        >
          <option value="1">{priceUnitLabel(1)}</option>
          <option value="1000">{priceUnitLabel(1000)}</option>
          <option value="1000000">{priceUnitLabel(1000000)}</option>
        </select>
      </label>
    </div>;
  }

  function searchPrice(item: InferenceItem) {
    const entry = item.entry;
    const label = t('Search unit price', 'Precio por unidad de búsqueda');
    if (entry.pricing.kind === 'bedrock') {
      const rate = bedrockRate(entry.pricing.option, 'search', entry.cacheWriteDuration);
      return rate === undefined ? null : <div className="catalog-price-wrap">
        <span>{label}</span>
        <output className="catalog-price" role="status" aria-label={label}>{formatBedrockPrice(rate, 'search')}</output>
      </div>;
    }

    const draft = entry.fields.searchUnitPrice;
    return <NumericField
      id={`usage-${item.id}-searchUnitPrice`}
      label={label}
      value={draft.value}
      invalid={draft.invalid}
      disabled={disabled}
      onChange={value => updateField(item, 'searchUnitPrice', { value, invalid: false })}
      onInvalidInput={() => updateField(item, 'searchUnitPrice', { invalid: true })}
      onBlur={() => updateField(item, 'searchUnitPrice', { touched: true }, undefined, undefined, false)}
      error={!disabled && draft.touched ? errors[item.id]?.searchUnitPrice : undefined}
      prefix={currencySymbol(currency)}
      className="money-field"
    />;
  }

  return <div className="inference-calculator">
    <div className="inference-heading">
      <span>{t('Calculate from model usage', 'Calcular según el uso del modelo')}</span>
      <span className="inference-currency">{t('Estimate in', 'Estimación en')} {currency}</span>
    </div>
    {items.map((item, index) => {
      const entry = item.entry;
      const usage = inferenceUsage(entry);
      const metadata = entry.pricing.kind === 'bedrock' ? entry.pricing : undefined;
      const period = shownPeriod(item);
      const issue = inferencePricingIssue(entry, currency);
      const showPromptBandIssue = !disabled && issue?.kind === 'prompt-band';
      const showDurationIssue = !disabled && issue?.kind === 'duration';
      const rowRangeError = rangeErrors[item.id] ?? false;
      const currentOption = metadata?.option;
      const supportedWriteDurations = currentOption
        ? (['5m', '1h'] as const).filter(duration => bedrockRate(currentOption, 'cacheWrite', duration) !== undefined)
        : [];
      const showWriteDuration = usage === 'generation' && entry.cacheWriteEnabled
        && (supportedWriteDurations.length > 1
          || (supportedWriteDurations.length > 0 && !supportedWriteDurations.includes(entry.cacheWriteDuration)));
      const cacheDurationUnavailable = supportedWriteDurations.length > 0
        && !supportedWriteDurations.includes(entry.cacheWriteDuration);
      const canPriceCacheRead = entry.pricing.kind === 'other'
        || (currentOption !== undefined && bedrockRate(currentOption, 'cacheRead', entry.cacheWriteDuration) !== undefined);
      const canPriceCacheWrite = entry.pricing.kind === 'other' || supportedWriteDurations.length > 0;
      const showCacheRead = usage === 'generation' && (canPriceCacheRead || entry.cacheReadEnabled);
      const showCacheWrite = usage === 'generation' && (canPriceCacheWrite || entry.cacheWriteEnabled);
      const hasCacheMeters = usage === 'generation';
      const tokenBasisLabel = entry.quantityMode === 'measured' ? 'Usage basis' : 'Call basis';
      const callFieldForTask: InferenceField = 'callsPerItem';
      const callFieldForMonth: InferenceField = 'totalCalls';
      const sourceField = item.period === 'task' ? callFieldForTask : callFieldForMonth;
      const sourceCallDraft = entry.fields[sourceField];

      const renderCalls = (basis: Period) => {
        const field = basis === 'task' ? callFieldForTask : callFieldForMonth;
        const presentation = projectField(sourceCallDraft, item.period, basis, tasksPerMonth, errors[item.id]?.[sourceField]);
        const usesAuthoredBasis = item.period === basis;
        return <NumericField
          id={`usage-${item.id}-${field}`}
          label={t(
            basis === 'task' ? 'Calls per task' : 'Calls per month',
            basis === 'task' ? 'Llamadas por tarea' : 'Llamadas por mes',
          )}
          value={entry.fields[field].value}
          displayValue={presentation.displayValue}
          hint={presentation.hint}
          invalid={usesAuthoredBasis && sourceCallDraft.invalid}
          disabled={disabled}
          step={usesAuthoredBasis && basis === 'month' ? '1' : 'any'}
          onChange={value => updateField(item, field, { value, invalid: false }, basis)}
          onInvalidInput={() => updateField(item, field, { invalid: true }, basis)}
          onBlur={() => updateField(item, sourceField, { touched: true }, undefined, undefined, false)}
          error={!disabled && period === basis && entry.quantityMode === 'average' ? presentation.error : undefined}
        />;
      };

      const usageDetails = activeAssumptions(entry);

      return <fieldset className="inference-entry" key={item.id} disabled={disabled}>
        <legend>{t('Usage', 'Uso')} {index + 1}</legend>
        {canRemoveItems && <button type="button" className="text-button remove-usage" disabled={disabled} onClick={() => removeItem(item.id)}>
          {t('Remove usage', 'Eliminar uso')}
        </button>}
        <div className="inference-grid model-picker-grid">
          <label className="inference-select" htmlFor={`usage-${item.id}-model`}>
            <span>{t('Model', 'Modelo')}</span>
            <select
              id={`usage-${item.id}-model`}
              value={metadata?.model.id ?? 'other'}
              disabled={disabled}
              onChange={event => selectModel(item, event.target.value)}
            >
              {(['generation', 'embedding', 'reranking'] as const).map(group => <optgroup label={modelGroupLabel(group)} key={group}>
                {bedrockModels.filter(candidate => candidate.usage === group).map(candidate => <option value={candidate.id} key={candidate.id}>
                  {candidate.name}
                </option>)}
              </optgroup>)}
              <option value="other">{t('Other', 'Otro')}</option>
            </select>
          </label>
          {metadata && metadata.model.options.length > 1 && <div className="pricing-option-field">
            <label className="inference-select" htmlFor={`usage-${item.id}-pricing-option`}>
              <span>{t('Pricing option', 'Opción de precio')}</span>
              <select
                id={`usage-${item.id}-pricing-option`}
                aria-label={t('Pricing option', 'Opción de precio')}
                value={metadata.option.id}
                disabled={disabled}
                aria-invalid={showPromptBandIssue ? 'true' : undefined}
                aria-describedby={showPromptBandIssue ? `usage-${item.id}-pricing-issue` : undefined}
                onChange={event => selectPricingOption(item, metadata.model, event.currentTarget.selectedIndex)}
              >
                {metadata.model.options.map(option => <option value={option.id} key={option.id}
                  disabled={inferencePromptBandIssue(entry, option) !== undefined}>{option.label}</option>)}
              </select>
            </label>
            {showPromptBandIssue && <p id={`usage-${item.id}-pricing-issue`}
              className="field-error" role="alert">{issue.message}</p>}
          </div>}
        </div>

        <div className="inference-grid inference-basis-grid" hidden={usage === 'reranking'}>
          <label className="inference-select" htmlFor={`usage-${item.id}-quantity-mode`}>
            <span>{t('Token quantities', 'Cantidades de tokens')}</span>
            <select
              id={`usage-${item.id}-quantity-mode`}
              value={entry.quantityMode}
              disabled={disabled}
              onChange={event => {
                const quantityMode = event.target.value as InferenceEntry['quantityMode'];
                updateEntry(item.id, current => ({ ...current, quantityMode }));
                setDisplayPeriods(previous => ({
                  ...previous,
                  [item.id]: quantityMode === 'measured' ? entry.quantityPeriods.input : item.period,
                }));
              }}
            >
              <option value="average">{t('Average per call', 'Promedio por llamada')}</option>
              <option value="measured">{t('Measured totals', 'Totales medidos')}</option>
            </select>
          </label>
          <label className="inference-select" htmlFor={`usage-${item.id}-basis`}>
            <span>{t(tokenBasisLabel, tokenBasisLabel === 'Usage basis' ? 'Base de uso' : 'Base de llamadas')}</span>
            <select
              id={`usage-${item.id}-basis`}
              aria-label={t(tokenBasisLabel, tokenBasisLabel === 'Usage basis' ? 'Base de uso' : 'Base de llamadas')}
              value={period}
              disabled={disabled}
              onChange={event => setDisplayPeriods(previous => ({ ...previous, [item.id]: event.target.value as Period }))}
            >
              <option value="task">{t('Per task', 'Por tarea')}</option>
              <option value="month">{entry.quantityMode === 'measured' ? t('Monthly total', 'Total mensual') : t('Total calls per month', 'Llamadas totales por mes')}</option>
            </select>
          </label>
        </div>

        <div className="inference-rerank-basis" hidden={usage !== 'reranking'}>
          <label className="inference-select" htmlFor={`usage-${item.id}-search-basis`}>
            <span>{t('Usage basis', 'Base de uso')}</span>
            <select
              id={`usage-${item.id}-search-basis`}
              aria-label={t('Usage basis', 'Base de uso')}
              value={shownSearchPeriod(item)}
              disabled={disabled}
              onChange={event => setSearchDisplayPeriods(previous => ({ ...previous, [item.id]: event.target.value as Period }))}
            >
              <option value="task">{t('Per task', 'Por tarea')}</option>
              <option value="month">{t('Monthly total', 'Total mensual')}</option>
            </select>
          </label>
        </div>

        <div className="inference-calls" hidden={usage === 'reranking' || entry.quantityMode !== 'average'}>
          {periodFields(period, renderCalls)}
        </div>
        <div className="inference-charge-grid" hidden={usage === 'reranking'}>
          {tokenMeters.slice(0, 2).map(token => <div className="inference-token-charge" hidden={usage === 'embedding' && token !== 'input'} key={token}>
            {tokenChargeFields(item, token)}
          </div>)}
        </div>

        <div className="cache-options" hidden={!hasCacheMeters}>
          {showCacheRead && <label className="checkbox-label"><input type="checkbox" checked={entry.cacheReadEnabled} disabled={disabled} onChange={event => updateEntry(item.id, current => ({
            ...current, cacheReadEnabled: event.target.checked,
          }))} />{t('Include cache reads', 'Incluir lecturas de caché')}</label>}
          {showCacheWrite && <label className="checkbox-label"><input type="checkbox" checked={entry.cacheWriteEnabled} disabled={disabled} onChange={event => updateEntry(item.id, current => ({
            ...current, cacheWriteEnabled: event.target.checked,
          }))} />{t('Include cache writes', 'Incluir escrituras de caché')}</label>}
        </div>

        <div className="inference-grid cache-duration-grid" hidden={!showWriteDuration}>
          <div className="cache-duration-field">
            <label className="inference-select" htmlFor={`usage-${item.id}-cache-write-duration`}>
              <span>{t('Cache write duration', 'Duración de escritura de caché')}</span>
              <select
                id={`usage-${item.id}-cache-write-duration`}
                aria-label={t('Cache write duration', 'Duración de escritura de caché')}
                value={entry.cacheWriteDuration}
                disabled={disabled}
                aria-invalid={showDurationIssue ? 'true' : undefined}
                aria-describedby={showDurationIssue ? `usage-${item.id}-cache-write-duration-error` : undefined}
                onChange={event => updateEntry(item.id, current => ({ ...current, cacheWriteDuration: event.target.value as InferenceEntry['cacheWriteDuration'] }))}
              >
                {supportedWriteDurations.map(duration => <option value={duration} key={duration}>{cacheWriteDurationLabels[duration]}</option>)}
                {cacheDurationUnavailable
                  && <option value={entry.cacheWriteDuration} disabled>{cacheWriteDurationLabels[entry.cacheWriteDuration]} {t('(unavailable for this option)', '(no disponible para esta opción)')}</option>}
              </select>
            </label>
            {showDurationIssue && <p id={`usage-${item.id}-cache-write-duration-error`} className="field-error" role="alert">
              {issue.message}
            </p>}
          </div>
        </div>

        <div className="inference-charge-grid cache-charge-grid" hidden={!hasCacheMeters || !entry.cacheReadEnabled}>
          <div className="inference-token-charge">
            {tokenChargeFields(item, 'cacheRead')}
          </div>
        </div>
        <div className="inference-charge-grid cache-charge-grid" hidden={!hasCacheMeters || !entry.cacheWriteEnabled}>
          <div className="inference-token-charge">
            {tokenChargeFields(item, 'cacheWrite')}
          </div>
        </div>

        <div className="inference-charge-grid inference-search-grid" hidden={usage !== 'reranking'}>
          {periodFields(shownSearchPeriod(item), basis => searchQuantity(item, basis))}
          {searchPrice(item)}
        </div>

        {issue && issue.kind !== 'duration' && issue.kind !== 'prompt-band' && !disabled
          && <p className="inference-pricing-issue" role="alert">{issue.message}</p>}

        {metadata && <details className="usage-help pricing-details">
          <summary>{t('Pricing details', 'Detalles de precios')}</summary>
          <dl className="inference-pricing-metadata">
            <div><dt>{t('Model / profile ID', 'ID de modelo o perfil')}</dt><dd><code>{metadata.option.profileId}</code></dd></div>
            <div><dt>{t('Request origin', 'Origen de la solicitud')}</dt><dd>{bedrockScope.region}</dd></div>
            <div><dt>{t('Pricing option', 'Opción de precio')}</dt><dd>{metadata.option.label}</dd></div>
            <div><dt>{t('Tier', 'Nivel')}</dt><dd>{bedrockScope.tier}</dd></div>
            <div><dt>{t('Rate unit and currency', 'Unidad y moneda de la tarifa')}</dt><dd>{usage === 'reranking' ? t('USD per search unit', 'USD por unidad de búsqueda') : t('USD per 1M tokens', 'USD por 1 millón de tokens')}</dd></div>
            <div><dt>{t('Active assumptions', 'Supuestos activos')}</dt><dd>{usageDetails}</dd></div>
            <div><dt>{t('Price checked', 'Precio comprobado')}</dt><dd>{bedrockScope.checked}</dd></div>
          </dl>
          {metadata.option.promptBand && <p>{t(
            'Count all input tokens in each prompt toward this band: uncached input, cache-read tokens and cache-write tokens. Use separate usage rows for different prompt bands.',
            'Contá todos los tokens de entrada de cada solicitud para esta banda: entrada sin caché, tokens de lectura de caché y tokens de escritura de caché. Usá filas separadas para bandas distintas.',
          )}</p>}
          <p className="inference-pricing-links">
            <a href={metadata.option.sourceUrl} target="_blank" rel="noreferrer">{t('AWS Price List source', 'Fuente de la lista de precios de AWS')}</a>
            {' | '}
            <a href={bedrockScope.pricingUrl} target="_blank" rel="noreferrer">{t('Bedrock pricing', 'Precios de Bedrock')}</a>
            {' | '}
            <a href={bedrockScope.availabilityUrl} target="_blank" rel="noreferrer">{t('Model availability', 'Disponibilidad de modelos')}</a>
          </p>
        </details>}

        <details className="usage-help inference-usage-help">
          <summary>{usage === 'reranking' ? t('How to count search units', 'Cómo contar las unidades de búsqueda') : t('How to count usage', 'Cómo contar el uso')}</summary>
          {usage === 'reranking' ? <p>
            {t('One request with 350 billable document chunks uses four search units. Use CloudWatch ', 'Una solicitud con 350 fragmentos de documentos facturables usa cuatro unidades de búsqueda. Usá CloudWatch ')}<code>SearchUnits</code>{t(' for measured usage. ', ' para el uso medido. ')}
            <a href="https://docs.aws.amazon.com/bedrock/latest/userguide/rerank-pricing.html" target="_blank" rel="noreferrer">{t('AWS pricing and search units', 'Precios de AWS y unidades de búsqueda')}</a>.
          </p> : <>
            <p>{usage === 'embedding'
              ? t('Enter the input tokens billed for embeddings.', 'Ingresá los tokens de entrada facturados para embeddings.')
              : t(
                'Count billed output, including reasoning tokens. For Bedrock Converse, use inputTokens for uncached input and enter cacheReadInputTokens and cacheWriteInputTokens in their own fields. Use billable quantities after provider minimums and rounding.',
                'Contá la salida facturada, incluidos los tokens de razonamiento. Para Bedrock Converse, usá inputTokens para la entrada sin caché e ingresá cacheReadInputTokens y cacheWriteInputTokens en sus propios campos. Usá cantidades facturables después de los mínimos y redondeos del proveedor.',
              )}</p>
            <p>{t('Include calls for unsuccessful work, retries and model-based checks. A measured monthly total stays fixed when task volume changes.', 'Incluí las llamadas de trabajos fallidos, reintentos y controles basados en modelos. Un total mensual medido no cambia al modificar el volumen de tareas.')}</p>
          </>}
        </details>

        {share(item)}
        {rowRangeError && !disabled && <p className="field-error" role="alert">{t('This usage is too large for the supported range. Reduce the quantities or prices.', 'Este uso supera el rango admitido. Reducí las cantidades o los precios.')}</p>}
        <button type="button" className="text-button inference-known-cost" disabled={disabled}
          onClick={() => {
            clearDisplayedPeriods(item.id);
            onUseKnownCost(item);
          }}>{t('Use a known cost', 'Usar un costo conocido')}</button>
      </fieldset>;
    })}
    {categoryRangeError && !disabled && !items.some(item => rangeErrors[item.id]) && <p className="field-error" role="alert">{t('The combined model usage cost is too large for the supported range. Reduce quantities or prices.', 'El costo combinado del uso de modelos supera el rango admitido. Reducí las cantidades o los precios.')}</p>}
    <div className="inference-footer">
      <button className="add-usage" type="button" disabled={disabled} onClick={onAddUsage}><span aria-hidden="true">+ </span>{t('Add usage', 'Agregar uso')}</button>
    </div>
  </div>;
}
