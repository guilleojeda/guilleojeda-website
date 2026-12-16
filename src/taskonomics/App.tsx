import { useEffect, useReducer, useRef, useState } from 'react';
import { NumericEditContext, NumericField, type NumericInputChange } from './NumericField';
import { InferenceCalculator } from './InferenceCalculator';
import { createInferenceEntry } from './inference';
import { LaborCalculator } from './LaborCalculator';
import { createLaborEntry, type LaborCategory } from './labor';
import { ServiceCalculator } from './ServiceCalculator';
import { createServiceCharge, type ServiceCategory } from './serviceCosts';
import { EffectsCalculator } from './EffectsCalculator';
import { createConsequenceEntry } from './effects';
import { KnownCostCalculator } from './KnownCostCalculator';
import { AwsServiceCalculator, AwsServiceChooser, type AwsItem } from './AwsServiceCalculator';
import { awsServicesByCategory, createAwsServiceEntry, type AwsService } from './awsServiceEntries';
import type { ModelUsage } from './bedrockPrices';
import { relatedChargeCategory, type RelatedAwsCharge } from './RelatedAwsCharges';
import Results from './Results';
import { currencySymbol, formatMoney } from './money';
import { decimalProjection, isRangeError, parseNonnegative } from './calculations';
import { amountValue } from './estimateInsights';
import { locale, t } from './i18n';
import {
  categoryIds,
  categoryLabels,
  createEstimate,
  evaluateEstimate,
  numericDraft,
  type AmountResult,
  type CategoryId,
  type CategorySource,
  type Estimate,
  type EstimateAction,
  type EstimateEvaluation,
  type EstimateItem,
  type NumericDraft,
  type Period,
} from './estimate';
import { createEstimateEditor, editEstimate, type NumericEdit, type Provenance } from './estimateEditor';
import { costProjectionHint, projectPeriodicValue } from './periodic';

type KnownEstimateItem = Extract<EstimateItem, { kind: 'known' }>;
type NewCostItem =
  | { kind: 'known'; period: Period }
  | { kind: 'aws'; service: AwsService }
  | { kind: 'inference'; usage: ModelUsage };

const currencies = Intl.supportedValuesOf('currency');

const help: Record<CategoryId, string> = {
  aiModelUsage: t(
    'Separately billed model calls, retries, embeddings, judging, and cache usage. Uncached input, output, cache reads, and cache writes are separate charges.',
    'Llamadas a modelos, reintentos, embeddings, evaluaciones y uso de caché con cargos separados. Las entradas, salidas, lecturas y escrituras de caché sin agrupar son cargos distintos.',
  ),
  findingInformation: t(
    'Search, retrieval, indexes, and storage for information used. Separately billed embedding models belong under AI model usage. Do not count a bundled bill with components already included in it.',
    'Búsqueda, recuperación, índices y almacenamiento de la información usada. Los modelos de embeddings con cargo separado van en Uso de modelos de IA. No cuentes una factura agrupada junto con sus componentes.',
  ),
  infrastructure: t(
    'Agent execution, gateways, paid tools, and supporting workflow costs. Use billable compute or measured resource units, not elapsed workflow time. Keep retrieval-specific resources under Finding information. Do not add a bundled bill when its component charges are already included elsewhere.',
    'Ejecución de agentes, gateways, herramientas pagas y costos de soporte del flujo. Usá cómputo facturable o unidades medidas, no el tiempo transcurrido. Dejá los recursos de recuperación en Información encontrada y no repitas facturas agrupadas.',
  ),
  automatedChecks: t(
    'Automated safety, policy, and quality checks performed during the task. Human review belongs under Human work; separately billed model judges belong under AI model usage.',
    'Controles automáticos de seguridad, políticas y calidad durante la tarea. La revisión humana va en Trabajo humano y los modelos evaluadores con cargo separado, en Uso de modelos de IA.',
  ),
  humanWork: t(
    'Normal preparation, instructions, supervision, review, and approval. Extra correction or fallback time belongs under Corrections & fallback.',
    'Preparación, instrucciones, supervisión, revisión y aprobación normales. El tiempo extra de corrección o resolución manual va en Correcciones y resolución manual.',
  ),
  correctionsFallback: t(
    'Additional time or fees to fix an output or complete work manually. Do not count normal review time twice.',
    'Tiempo o cargos adicionales para corregir un resultado o completar el trabajo manualmente. No cuentes dos veces la revisión normal.',
  ),
  downstreamConsequences: t(
    'Expected or actual incremental consequences, such as compensation or service credits, plus additional remediation entered once. Exclude staff time, corrections, model/API usage, and service charges already counted elsewhere.',
    'Consecuencias incrementales previstas o reales, como compensaciones o créditos de servicio, más la remediación adicional ingresada una vez. Excluí tiempo del personal, correcciones, uso de modelos o API y cargos ya contados.',
  ),
  additionalCosts: t(
    'Other known costs attributed to this workload. Keep components already included in a bill out of other rows to avoid counting them twice.',
    'Otros costos conocidos atribuidos a esta carga. Dejá fuera de las demás filas los componentes ya incluidos en una factura para no contarlos dos veces.',
  ),
};

const serviceCategoryFor: Partial<Record<CategoryId, ServiceCategory>> = {
  findingInformation: 'Finding information',
  infrastructure: 'Actions and workflow infrastructure',
  automatedChecks: 'Automated checks',
};

const laborCategoryFor: Partial<Record<CategoryId, LaborCategory>> = {
  humanWork: 'Human work',
  correctionsFallback: 'Corrections and manual fallback',
};

function resultText(result: AmountResult): string {
  return result.kind === 'complete' ? String(result.value) : '';
}

function goodShare(): NumericDraft {
  return numericDraft('100');
}

function nextItemNumber(items: EstimateItem[]): number {
  // All internally created item IDs end with their numeric row index.
  return Math.max(0, ...items.map(item => Number(item.id.match(/(\d+)$/)![1]))) + 1;
}

function makeKnownItem(id: string, period: Period): KnownEstimateItem {
  return { id, kind: 'known', amount: { amount: numericDraft(), period }, share: goodShare() };
}

function makeBlankCategoryItem(categoryId: CategoryId, id: number): EstimateItem {
  const itemId = categoryId + '-item-' + id;
  if (categoryId === 'aiModelUsage') {
    return { id: itemId, kind: 'inference', period: 'task', share: goodShare(), entry: createInferenceEntry(id) };
  }
  if (serviceCategoryFor[categoryId]) {
    const category = serviceCategoryFor[categoryId]!;
    return { id: itemId, kind: 'service', category, share: goodShare(), entry: createServiceCharge(id, category) };
  }
  if (laborCategoryFor[categoryId]) {
    const category = laborCategoryFor[categoryId]!;
    return { id: itemId, kind: 'labor', category, share: goodShare(), entry: createLaborEntry(id, category) };
  }
  if (categoryId === 'downstreamConsequences') {
    return { id: itemId, kind: 'effects', share: goodShare(), entry: createConsequenceEntry(id) };
  }
  return makeKnownItem(itemId, 'task');
}

function makeExampleEstimate(currency: string): Estimate {
  const blank = createEstimate(currency);
  const knownBill = (id: string, amount: string): KnownEstimateItem => ({
    id, kind: 'known', amount: { amount: numericDraft(amount), period: 'month' }, share: goodShare(),
  });
  const serviceItem = (id: string, entryId: number, category: ServiceCategory): EstimateItem => ({
    id, kind: 'service', category, share: goodShare(), entry: createServiceCharge(entryId, category, true),
  });
  const laborItem = (id: string, entryId: number, category: LaborCategory): EstimateItem => ({
    id, kind: 'labor', category, share: goodShare(), entry: createLaborEntry(entryId, category, true),
  });
  return {
    ...blank,
    tasksPerMonth: numericDraft('100'),
    acceptance: { basis: 'counts', accepted: numericDraft('95') },
    sharedHourlyRate: numericDraft('50'),
    manualHours: numericDraft('8'),
    categories: {
      ...blank.categories,
      aiModelUsage: { excluded: false, source: { kind: 'items', items: [
        { id: 'ai-model-1', kind: 'inference', period: 'task', share: goodShare(), entry: createInferenceEntry(1, true) },
      ] } },
      findingInformation: { excluded: false, source: { kind: 'items', items: [
        serviceItem('finding-1', 1, 'Finding information'), knownBill('finding-bill-2', '50'),
      ] } },
      infrastructure: { excluded: false, source: { kind: 'items', items: [
        serviceItem('infrastructure-1', 1, 'Actions and workflow infrastructure'), knownBill('infrastructure-bill-2', '400'),
      ] } },
      automatedChecks: { excluded: false, source: { kind: 'items', items: [
        serviceItem('checks-1', 1, 'Automated checks'),
      ] } },
      humanWork: { excluded: false, source: { kind: 'items', items: [
        laborItem('human-1', 1, 'Human work'),
      ] } },
      correctionsFallback: { excluded: false, source: { kind: 'items', items: [
        laborItem('corrections-1', 1, 'Corrections and manual fallback'),
      ] } },
      downstreamConsequences: { excluded: false, source: { kind: 'items', items: [
        { id: 'consequence-1', kind: 'effects', share: goodShare(), entry: createConsequenceEntry(1, true) },
      ] } },
      additionalCosts: { excluded: false, source: {
        kind: 'total', amount: { amount: numericDraft('0'), period: 'task' }, share: goodShare(),
      } },
    },
  };
}

function setDraftValue(draft: NumericDraft, value: string, invalid = false): NumericDraft {
  return { ...draft, value, invalid };
}

function updateItemList<T extends EstimateItem['kind']>(
  items: EstimateItem[],
  kind: T,
  replacements: Extract<EstimateItem, { kind: T }>[],
): EstimateItem[] {
  const byId = new Map(replacements.map(item => [item.id, item]));
  const next: EstimateItem[] = [];
  for (const item of items) {
    if (item.kind !== kind) {
      next.push(item);
      continue;
    }
    const replacement = byId.get(item.id) as Extract<EstimateItem, { kind: T }> | undefined;
    if (replacement) {
      next.push(replacement);
      byId.delete(item.id);
    }
  }
  for (const item of replacements) if (byId.has(item.id)) next.push(item);
  return next;
}

function CostRow({
  categoryId,
  estimate,
  evaluation,
  originalSource,
  mode,
  expanded,
  displayPeriod,
  currency,
  resetKey,
  openHelp,
  onHelp,
  onDisplayPeriod,
  onToggleDetails,
  onModeChange,
  onEstimateChange,
  onEditSharedRate,
  onAddItem,
  onAddRelatedCharge,
  onFocusField,
}: {
  categoryId: CategoryId;
  estimate: Estimate;
  evaluation: EstimateEvaluation;
  originalSource: CategorySource | undefined;
  mode: Period;
  expanded: boolean;
  displayPeriod: Period;
  currency: string;
  resetKey: number;
  openHelp: boolean;
  onHelp: () => void;
  onDisplayPeriod: (period: Period) => void;
  onToggleDetails: () => void;
  onModeChange: (categoryId: CategoryId) => void;
  onEstimateChange: (action: EstimateAction, edited?: boolean) => void;
  onEditSharedRate: () => void;
  onAddItem: (item: NewCostItem) => void;
  onAddRelatedCharge: (charge: RelatedAwsCharge) => void;
  onFocusField: (fieldId: string) => void;
}) {
  const category = estimate.categories[categoryId];
  const source = category.source;
  // Both views can edit a task total, but only the editing control owns its unfinished text.
  const [invalidTotalEditor, setInvalidTotalEditor] = useState<'quick' | 'monthly'>('quick');
  const invalidTotal = source.kind === 'total' && source.amount.amount.invalid;
  const invalidMonthlyEditor = invalidTotal && invalidTotalEditor === 'monthly';
  const result = evaluation.categories[categoryId];
  const categoryRangeError = isRangeError(result.task) || isRangeError(result.month);
  const id = categoryId.replace(/[A-Z]/g, match => '-' + match.toLowerCase());
  const taskValue = amountValue(result.task);
  const monthValue = amountValue(result.month);
  const displayedAmountPeriod = mode === 'task' ? 'task' : displayPeriod;
  const totalShare = source.kind === 'total' ? parseNonnegative(source.share.value) : undefined;
  const fullShare = totalShare !== undefined && 'value' in totalShare && totalShare.value.eq(100);
  const calculatedAmount = source.kind === 'items' || (source.kind === 'total' && (
    source.amount.period !== displayedAmountPeriod || !fullShare
  ));
  const displayedAmount = mode === 'task' ? result.task : result.month;
  const rowStatus = category.excluded ? undefined
    : displayedAmount.kind === 'invalid' ? t('Needs correction', 'Necesita corrección')
      : displayedAmount.kind === 'unknown' ? t('Needs input', 'Necesita datos')
        : calculatedAmount ? t('Calculated', 'Calculado') : undefined;
  const taskInputValue = source.kind === 'total' ? source.amount.amount.value : resultText(result.task);
  const taskInputError = source.kind === 'total' && source.amount.amount.touched
    ? result.errors.total?.amount
    : source.kind === 'items' && result.task.kind === 'invalid'
      ? result.task.message
      : undefined;
  const canShowAuthoredTaskCost = source.kind === 'total' && source.amount.period === 'task'
    && !source.amount.amount.invalid && !source.share.invalid && fullShare;
  let taskInputDisplay = canShowAuthoredTaskCost ? source.amount.amount.value : '';
  if (result.task.kind === 'complete') {
    taskInputDisplay = calculatedAmount ? decimalProjection(result.task.value) : result.task.value.toString();
  }
  const monthInputValue = source.kind === 'total' ? source.amount.amount.value : '';
  const monthInputDisplay = source.kind === 'total'
    ? projectPeriodicValue(source.amount.amount.value, source.amount.amount.invalid, source.amount.period, displayPeriod, evaluation.tasksPerMonth) ?? ''
    : '';
  const monthInputError = source.kind === 'total' && source.amount.amount.touched ? result.errors.total?.amount : undefined;
  const totalForContribution = amountValue(mode === 'task' ? evaluation.taskTotal : evaluation.monthTotal);
  const knownTotalForContribution = amountValue(mode === 'task' ? evaluation.knownTaskSubtotal : evaluation.knownMonthSubtotal);
  const valueForContribution = mode === 'task' ? taskValue : monthValue;
  const knownValueForContribution = amountValue(mode === 'task' ? result.knownTaskSubtotal : result.knownMonthSubtotal);
  const useKnownSubtotal = totalForContribution === null && knownTotalForContribution !== null;
  const contributionDenominator = useKnownSubtotal ? knownTotalForContribution : totalForContribution;
  const contributionValue = useKnownSubtotal
    ? displayedAmount.kind === 'complete' ? knownValueForContribution : null
    : valueForContribution;
  const percent = contributionValue === null || contributionDenominator === null
    ? null
    : contributionDenominator.isZero() ? 0 : contributionValue.times(100).div(contributionDenominator).toNumber();
  const contributionText = category.excluded ? t('0% of total', '0% del total')
    : percent === null ? '—'
      : new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(percent) + (useKnownSubtotal
        ? t('% of known subtotal', '% del subtotal conocido')
        : t('% of total', '% del total'));

  function setSource(next: CategorySource, edited = true) {
    onEstimateChange({ type: 'set-category-source', categoryId, source: next }, edited);
  }

  function replaceWithTaskAmount(value: string, invalid = false) {
    if (invalid) setInvalidTotalEditor('quick');
    onEstimateChange({
      type: 'replace-task-rollup', categoryId,
      amount: { value, invalid, touched: false },
    }, true);
  }

  function addItems() {
    const items = source.kind === 'items' ? source.items : [];
    const next = makeBlankCategoryItem(categoryId, nextItemNumber(items));
    setSource({ kind: 'items', items: [...items, next] });
    onModeChange(categoryId);
  }

  function useTotalInstead() {
    const currentValue = amountValue(result.month);
    // Zero monthly activity must not erase a known unit estimate at N=0.
    const taskFallback = currentValue === null || currentValue.isZero() ? amountValue(result.task) : null;
    const value = taskFallback ?? currentValue;
    const period = taskFallback !== null ? 'task' : 'month';
    setSource({
      kind: 'total',
      amount: { amount: numericDraft(value === null ? '' : String(value)), period },
      share: goodShare(),
    });
    onDisplayPeriod(period);
    onToggleDetails();
  }

  function updateItem(items: EstimateItem[], item: EstimateItem, edited: boolean) {
    setSource({
      kind: 'items',
      items: items.map(existing => existing.id === item.id ? item : existing),
    }, edited);
  }

  function removeItem(items: EstimateItem[], itemId: string) {
    setSource({ kind: 'items', items: items.filter(item => item.id !== itemId) });
  }

  const detailsOpen = mode === 'month' && expanded && source.kind === 'items';
  // Keep those native editors mounted until a different quick amount is committed.
  const detailSource = source.kind === 'items' ? source : originalSource;
  const items = detailSource?.kind === 'items' ? detailSource.items : [];
  const inferenceItems = items.filter((item): item is Extract<EstimateItem, { kind: 'inference' }> => item.kind === 'inference');
  const serviceItems = items.filter((item): item is Extract<EstimateItem, { kind: 'service' }> => item.kind === 'service' && item.category === serviceCategoryFor[categoryId]);
  const laborItems = items.filter((item): item is Extract<EstimateItem, { kind: 'labor' }> => item.kind === 'labor' && item.category === laborCategoryFor[categoryId]);
  const effectsItems = items.filter((item): item is Extract<EstimateItem, { kind: 'effects' }> => item.kind === 'effects');
  const knownItems = items.filter((item): item is KnownEstimateItem => item.kind === 'known');
  const awsItems = items.filter((item): item is AwsItem => item.kind === 'aws');
  const awsServices = awsServicesByCategory[categoryId];

  return <fieldset className="cost-row" aria-describedby={openHelp ? id + '-help-copy' : undefined}>
    <legend className="visually-hidden">{categoryLabels[categoryId]}</legend>
    <div className="cost-row-main">
      <div className="cost-row-labels">
        <div className="cost-name-line">
          <span className="cost-name">{categoryLabels[categoryId]}</span>
          <button className="help-button" type="button" aria-label={t('About ', 'Acerca de ') + categoryLabels[categoryId]} aria-expanded={openHelp} aria-controls={id + '-help-copy'} onClick={onHelp}>
            <span aria-hidden="true">i</span>
          </button>
        </div>
        <div className="cost-row-actions">
          {mode === 'task'
            ? <button type="button" className="calculate-button" {...(source.kind === 'items' ? { 'aria-expanded': detailsOpen, 'aria-controls': id + '-details' } : {})} onClick={onToggleDetails}>{t('Monthly details', 'Detalles mensuales')} <span aria-hidden="true">⌄</span></button>
            : source.kind === 'total'
              ? <button type="button" className="calculate-button row-add-items" disabled={category.excluded} onClick={addItems}><span aria-hidden="true">+ </span>{t('Add items', 'Agregar elementos')}</button>
              : <button type="button" className="calculate-button" aria-expanded={detailsOpen} aria-controls={id + '-details'} onClick={onToggleDetails}>{expanded ? t('Hide details', 'Ocultar detalles') : t('Show details', 'Mostrar detalles')} <span aria-hidden="true">⌄</span></button>}
          <label className="checkbox-label" htmlFor={id + '-excluded'}>
            <input id={id + '-excluded'} type="checkbox" checked={category.excluded} onChange={event => onEstimateChange({ type: 'set-category-excluded', categoryId, excluded: event.target.checked }, true)} />
            {t("Doesn't apply", 'No aplica')}
          </label>
        </div>
        {mode === 'month' && source.kind === 'total' && <p className="cost-row-source-note">{t('Adding items replaces this category total.', 'Agregar elementos reemplaza el total de esta categoría.')}</p>}
      </div>
      <div className="cost-row-amount">
        <div hidden={mode !== 'task'}>
          <NumericField
            key={'task-' + resetKey + '-' + categoryId}
            id={id + '-cost-per-task'}
            label={t('Cost per task', 'Costo por tarea')}
            value={taskInputValue}
            displayValue={taskInputDisplay}
            invalid={invalidTotal && invalidTotalEditor === 'quick'}
            disabled={category.excluded}
            error={category.excluded ? undefined : taskInputError}
            prefix={currencySymbol(currency)}
            className="money-field compact-money-field"
            onChange={value => replaceWithTaskAmount(value)}
            onInvalidInput={() => replaceWithTaskAmount(source.kind === 'total' ? source.amount.amount.value : '', true)}
            onBlur={() => {
              if (source.kind === 'total') setSource({ ...source, amount: { ...source.amount, amount: { ...source.amount.amount, touched: true } } }, false);
            }}
          />
        </div>
        <div hidden={mode !== 'month'}>
          {source.kind === 'total' ? <div className="monthly-cost-editor">
            <label className="inference-select cost-basis-select" htmlFor={id + '-cost-basis'}>
              <span>{t('Cost basis', 'Base del costo')}</span>
              <select id={id + '-cost-basis'} aria-label={t('Cost basis', 'Base del costo')} value={displayPeriod} disabled={category.excluded} onChange={event => onDisplayPeriod(event.target.value as Period)}>
                <option value="task">{t('Per task', 'Por tarea')}</option>
                <option value="month">{t('Per month', 'Por mes')}</option>
              </select>
            </label>
            <NumericField
              key={'month-' + resetKey + '-' + categoryId}
              id={id + '-cost-total'}
              editingContext={displayPeriod}
              {...(invalidMonthlyEditor ? { retainedContext: source.amount.period } : {})}
              label={displayPeriod === 'task' ? t('Cost per task', 'Costo por tarea') : t('Cost per month', 'Costo por mes')}
              value={monthInputValue}
              displayValue={monthInputDisplay}
              invalid={source.amount.period === displayPeriod && invalidMonthlyEditor}
              disabled={category.excluded}
              error={category.excluded ? undefined : monthInputError}
              hint={costProjectionHint(source.amount.period, displayPeriod)}
              prefix={currencySymbol(currency)}
              className="money-field"
              onChange={value => setSource({
                kind: 'total',
                amount: { amount: { ...source.amount.amount, value, invalid: false }, period: displayPeriod },
                share: source.share,
              }, true)}
              onInvalidInput={() => {
                setInvalidTotalEditor('monthly');
                setSource({
                  kind: 'total',
                  amount: { amount: { ...source.amount.amount, invalid: true }, period: displayPeriod },
                  share: source.share,
                }, true);
              }}
              onBlur={() => setSource({
                kind: 'total',
                amount: { ...source.amount, amount: { ...source.amount.amount, touched: true } },
                share: source.share,
              }, false)}
            />
          </div> : <div className="calculated-amount">
            <span>{t('Calculated monthly cost', 'Costo mensual calculado')}</span>
            <output aria-label={t('Cost per month', 'Costo por mes')}>{formatMoney(monthValue, currency)}</output>
          </div>}
        </div>
        <output className="cost-contribution" aria-label={categoryLabels[categoryId] + t(' contribution', ' contribución')}>
          {contributionText}
        </output>
        {rowStatus && <span className="cost-row-derived">{rowStatus}</span>}
      </div>
    </div>
    <div id={id + '-help-copy'} className="cost-help" hidden={!openHelp}>
      {help[categoryId]}
        {mode === 'task' && calculatedAmount && <p className="rollup-guidance">
        {t('Editing this amount replaces its Monthly details with a single cost per task.', 'Editar este importe reemplaza sus detalles mensuales por un único costo por tarea.')}
      </p>}
    </div>
    {source.kind === 'total' && <div className="cost-row-share" hidden={mode !== 'month'}>
      <details className="usage-help allocation-help compact-allocation-help">
        <summary>{t('Share', 'Participación')}</summary>
        <p>{t('Apply only the share attributable to this workload.', 'Aplicá sólo la participación atribuible a esta carga.')}</p>
        <NumericField
          id={id + '-workload-share'}
          label={t('Share attributable to this workload (%)', 'Participación atribuible a esta carga (%)')}
          value={source.share.value}
          invalid={source.share.invalid}
          max={100}
          disabled={category.excluded}
          error={!category.excluded && source.share.touched ? result.errors.total?.share : undefined}
          onChange={value => setSource({ ...source, share: { ...source.share, value, invalid: false } }, true)}
          onInvalidInput={() => setSource({ ...source, share: { ...source.share, invalid: true } }, true)}
          onBlur={() => setSource({ ...source, share: { ...source.share, touched: true } }, false)}
        />
      </details>
    </div>}
    {awsServices && <div hidden={mode !== 'month' || (source.kind === 'items' && !detailsOpen)}>
      <AwsServiceChooser key={resetKey} id={id} services={awsServices} disabled={category.excluded}
        onAdd={service => onAddItem({ kind: 'aws', service })} />
    </div>}
    {detailSource?.kind === 'items' && <div id={id + '-details'} hidden={!detailsOpen}>
        <div className="detail-source-actions">
          <p>{t('These items replace the category total.', 'Estos elementos reemplazan el total de la categoría.')}</p>
          <button type="button" className="text-button" disabled={category.excluded} onClick={useTotalInstead}>{t('Use total instead', 'Usar el total')}</button>
        </div>
        {awsItems.length > 0 && categoryRangeError && <p role="alert" className="field-error">
          {t('These values are too large for the supported range.', 'Estos valores superan el rango admitido.')}
        </p>}
        {knownItems.map((item, index) => <KnownCostCalculator
          key={item.id}
          item={item}
          label={(categoryId === 'additionalCosts' ? t('Item ', 'Elemento ') : t('Known cost ', 'Costo conocido ')) + (index + 1)}
          tasksPerMonth={evaluation.tasksPerMonth}
          currency={currency}
          disabled={category.excluded}
          categoryId={categoryId}
          canRemoveItems={items.length > 1}
          errors={result.errors[item.id] ?? {}}
          onChange={(next, edited) => updateItem(items, next, edited)}
          onRemove={() => removeItem(items, item.id)}
        />)}
        {categoryId === 'aiModelUsage' && <InferenceCalculator
          key={'inference-' + resetKey}
          items={inferenceItems}
          tasksPerMonth={evaluation.tasksPerMonth}
          currency={currency}
          disabled={category.excluded}
          categoryRangeError={categoryRangeError}
          rangeErrors={evaluation.inferenceRangeErrors}
          canRemoveItems={items.length > 1}
          errors={result.errors}
          onChange={(next, edited) => setSource({ kind: 'items', items: updateItemList(items, 'inference', next) }, edited)}
          onAddUsage={() => onAddItem({ kind: 'inference', usage: 'generation' })}
          onUseKnownCost={item => {
            updateItem(items, { ...makeKnownItem(item.id, 'month'), share: item.share }, true);
            onFocusField(`known-${item.id}-amount`);
          }}
        />}
        {serviceCategoryFor[categoryId] && <ServiceCalculator
          key={'service-' + resetKey + '-' + categoryId}
          category={serviceCategoryFor[categoryId]!}
          items={serviceItems}
          tasksPerMonth={evaluation.tasksPerMonth}
          currency={currency}
          disabled={category.excluded}
          categoryRangeError={awsItems.length === 0 && categoryRangeError}
          canRemoveItems={items.length > 1}
          errors={result.errors}
          onChange={(next, edited) => setSource({ kind: 'items', items: updateItemList(items, 'service', next) }, edited)}
          onAddCharge={addItems}
        />}
        {awsItems.length > 0 && <AwsServiceCalculator
          items={awsItems}
          quotes={evaluation.awsQuotes}
          categories={estimate.categories}
          tasksPerMonth={evaluation.tasksPerMonth}
          currency={currency}
          disabled={category.excluded}
          canRemoveItems={items.length > 1}
          errors={result.errors}
          onChange={(item, edited) => updateItem(items, item, edited)}
          onRemove={itemId => removeItem(items, itemId)}
          onUseKnownCost={item => updateItem(items, {
            ...makeKnownItem(item.id, 'month'), share: item.share,
          }, true)}
          onAddRelatedCharge={onAddRelatedCharge}
        />}
        {laborCategoryFor[categoryId] && <LaborCalculator
          key={'labor-' + resetKey + '-' + categoryId}
          categoryId={categoryId}
          category={laborCategoryFor[categoryId]!}
          items={laborItems}
          tasksPerMonth={evaluation.tasksPerMonth}
          resultErrors={result.errors}
          sharedRate={estimate.sharedHourlyRate}
          currency={currency}
          disabled={category.excluded}
          categoryRangeError={categoryRangeError}
          canRemoveItems={items.length > 1}
          onEditSharedRate={onEditSharedRate}
          onChange={(next, edited) => setSource({ kind: 'items', items: updateItemList(items, 'labor', next) }, edited)}
        />}
        {categoryId === 'downstreamConsequences' && <EffectsCalculator
          key={'effects-' + resetKey}
          items={effectsItems}
          tasksPerMonth={evaluation.tasksPerMonth}
          errors={result.errors}
          currency={currency}
          disabled={category.excluded}
          categoryRangeError={categoryRangeError}
          canRemoveItems={items.length > 1}
          onChange={(next, edited) => setSource({ kind: 'items', items: updateItemList(items, 'effects', next) }, edited)}
        />}
        <button type="button" className="add-usage add-known-cost" disabled={category.excluded}
          onClick={() => onAddItem({ kind: 'known', period: mode })}>
          <span aria-hidden="true">+ </span>{categoryId === 'additionalCosts' ? t('Add item', 'Agregar elemento') : t('Add known cost', 'Agregar costo conocido')}
        </button>
    </div>}
  </fieldset>;
}

export default function App() {
  const [editor, dispatch] = useReducer(editEstimate, 'USD', currency => createEstimateEditor(makeExampleEstimate(currency), 'example'));
  const { estimate, provenance, displayPeriods, numericEdit } = editor;
  const activeNumericInput = useRef<NumericEdit | undefined>(undefined);
  const evaluation = evaluateEstimate(estimate);
  const [mode, setMode] = useState<Period>(() => new URLSearchParams(window.location.search).get('mode') === 'monthly' ? 'month' : 'task');
  const [comparisonOpen, setComparisonOpen] = useState(false);
  const [resetKey, setResetKey] = useState(0);
  const [openDetails, setOpenDetails] = useState<Set<CategoryId>>(() => new Set());
  const [openHelp, setOpenHelp] = useState<Set<CategoryId>>(() => new Set());
  const [acceptanceHelpOpen, setAcceptanceHelpOpen] = useState(false);
  const [manualOpen, setManualOpen] = useState(false);
  const sharedRateInput = useRef<HTMLInputElement>(null);
  const [focusSharedRate, setFocusSharedRate] = useState(false);
  const [relatedFocus, setRelatedFocus] = useState<string | null>(null);

  useEffect(() => {
    // Keep the no-JavaScript instructions visible until React has committed.
    document.getElementById('taskonomics-loading')?.setAttribute('hidden', '');
  }, []);

  const hasWork = provenance !== 'example' || comparisonOpen;
  useEffect(() => {
    const link = document.querySelector<HTMLAnchorElement>('header .lang-toggle');
    if (!link) return;
    const destination = new URL(link.href);
    destination.search = mode === 'month' ? '?mode=monthly' : '';
    link.setAttribute('href', destination.pathname + destination.search);
    function confirmLanguageChange(event: MouseEvent) {
      if (!hasWork || event.defaultPrevented || event.button !== 0 ||
          event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      if (!window.confirm(t(
        'Changing language will discard your work and open the example. Continue?',
        'Al cambiar de idioma vas a perder tus cambios y abrir el ejemplo. ¿Querés continuar?',
      ))) event.preventDefault();
    }
    link.addEventListener('click', confirmLanguageChange);
    return () => link.removeEventListener('click', confirmLanguageChange);
  }, [hasWork, mode]);

  useEffect(() => {
    if (!focusSharedRate || !manualOpen) return;
    sharedRateInput.current?.focus();
    setFocusSharedRate(false);
  }, [focusSharedRate, manualOpen]);

  useEffect(() => {
    if (!relatedFocus) return;
    document.getElementById(relatedFocus)?.focus();
    setRelatedFocus(null);
  }, [relatedFocus]);

  function change(action: EstimateAction, edited = true) {
    dispatch({ type: 'change', action, edited, edit: activeNumericInput.current });
  }

  function updateNumericInput({ field, displayed, entered, incremental }: NumericInputChange, apply: () => void) {
    const edit = numericEdit?.field === field ? numericEdit : undefined;
    if (edit && entered === edit.startingValue) {
      dispatch({ type: 'restore-number', field });
      return;
    }
    if (edit && !incremental) finishNumericInput(field);
    activeNumericInput.current = incremental
      ? edit ?? (displayed === undefined ? undefined : { field, startingValue: displayed })
      : undefined;
    try {
      apply();
    } finally {
      activeNumericInput.current = undefined;
    }
  }

  function finishNumericInput(field: symbol) {
    if (numericEdit?.field === field) dispatch({ type: 'finish-number', field });
  }

  function finishCurrentNumericInput() {
    if (numericEdit) finishNumericInput(numericEdit.field);
  }

  function toggleDetails(categoryId: CategoryId) {
    if (mode === 'task') {
      setMode('month');
      if (estimate.categories[categoryId].source.kind === 'items') {
        setOpenDetails(previous => new Set(previous).add(categoryId));
      }
      return;
    }
    setOpenDetails(previous => {
      const next = new Set(previous);
      if (next.has(categoryId)) next.delete(categoryId); else next.add(categoryId);
      return next;
    });
  }

  function openMonthlyDetails(categoryId: CategoryId) {
    setMode('month');
    setOpenDetails(previous => new Set(previous).add(categoryId));
  }

  function addCategoryItem(categoryId: CategoryId, draft: NewCostItem): string {
    const source = estimate.categories[categoryId].source;
    const items = source.kind === 'items' ? source.items : [];
    const number = nextItemNumber(items);
    const id = `${categoryId}-${draft.kind}-${number}`;
    let item: EstimateItem;
    switch (draft.kind) {
      case 'known':
        item = makeKnownItem(id, draft.period);
        break;
      case 'aws':
        item = { id, kind: 'aws', share: goodShare(), entry: createAwsServiceEntry(draft.service) };
        break;
      case 'inference':
        item = {
          id, kind: 'inference', period: 'task', share: goodShare(),
          entry: { ...createInferenceEntry(number), pricing: { kind: 'other', usage: draft.usage } },
        };
        break;
    }
    change({ type: 'set-category-source', categoryId, source: { kind: 'items', items: [...items, item] } });
    openMonthlyDetails(categoryId);
    return id;
  }

  function addRelatedCharge(charge: RelatedAwsCharge) {
    const id = addCategoryItem(relatedChargeCategory(charge), charge);
    switch (charge.kind) {
      case 'inference': setRelatedFocus(`usage-${id}-model`); break;
      case 'aws': setRelatedFocus(`aws-${id}-${charge.service === 'bdaParser' ? 'pages' : 'indexingHours'}`); break;
      case 'known': setRelatedFocus(`known-${id}-amount`); break;
    }
  }

  function reset(next: Estimate, nextProvenance: Provenance) {
    dispatch({ type: 'reset', estimate: next, provenance: nextProvenance });
    setMode('task');
    setOpenDetails(new Set());
    setOpenHelp(new Set());
    setAcceptanceHelpOpen(false);
    setManualOpen(false);
    setRelatedFocus(null);
    setComparisonOpen(false);
    setResetKey(key => key + 1);
  }

  function startBlank() {
    reset(createEstimate(estimate.currency), 'fresh');
  }

  function restoreExample() {
    reset(makeExampleEstimate(estimate.currency), 'example');
  }

  const tasksError = estimate.tasksPerMonth.touched && evaluation.tasksPerMonth.kind === 'invalid'
    ? evaluation.tasksPerMonth.message ?? t('Enter a nonnegative whole number within the supported range.', 'Ingresá un número entero no negativo dentro del rango admitido.')
    : undefined;
  const acceptance = estimate.acceptance;
  const rateTouched = acceptance.basis === 'rate'
    ? acceptance.percent.touched
    : acceptance.accepted.touched || (estimate.tasksPerMonth.touched && !acceptance.accepted.invalid);
  const rateError = evaluation.acceptance.kind === 'invalid' && rateTouched
    ? evaluation.acceptance.error
    : undefined;
  const baselineRateError = estimate.sharedHourlyRate.touched ? evaluation.baselineErrors.hourlyRate : undefined;
  const baselineHoursError = estimate.manualHours.touched ? evaluation.baselineErrors.hours : undefined;
  const baselineRangeInvalid = evaluation.baseline.kind === 'invalid'
    && !evaluation.baselineErrors.hourlyRate
    && !evaluation.baselineErrors.hours;
  const baselineRangeShown = baselineRangeInvalid
    && (estimate.sharedHourlyRate.touched || estimate.manualHours.touched);
  const baselineRangeErrorId = 'manual-baseline-range-error';

  const taskRateDisplay = acceptance.basis === 'rate'
    ? acceptance.percent.value
    : evaluation.acceptance.percent === null ? '' : String(evaluation.acceptance.percent);
  const acceptanceRateDraft = acceptance.basis === 'rate' ? acceptance.percent : numericDraft(taskRateDisplay);
  const monthlyAcceptedDisplay = acceptance.basis === 'counts'
    ? acceptance.accepted.value
    : evaluation.acceptance.expectedAccepted === null ? '' : String(evaluation.acceptance.expectedAccepted);

  const page = <section
    aria-label={t('Calculator', 'Calculadora')}
    className="page-shell"
    onClickCapture={event => {
      if ((event.target as Element).closest('button, summary')) finishCurrentNumericInput();
    }}
    onChangeCapture={event => {
      // Some controls can act without moving focus, then replace the input before React can handle blur.
      if (!(event.target as Element).matches('input[role="spinbutton"]')) finishCurrentNumericInput();
    }}
  >
    <div className="calculator-shell">
      <div className="example-actions">
        {provenance !== 'example' && <button type="button" className="text-button" onClick={restoreExample}>{t('Restore example', 'Restaurar ejemplo')}</button>}
        <button type="button" className="text-button" onClick={startBlank}>{t('Start blank', 'Empezar en blanco')}</button>
      </div>
      <div className="mode-switch-wrap">
        <fieldset className="mode-switch" aria-label={t('Estimate mode', 'Modo de estimación')}>
          <legend className="visually-hidden">{t('Estimate mode', 'Modo de estimación')}</legend>
          <label><input type="radio" name="estimate-mode" value="task" checked={mode === 'task'} onChange={() => setMode('task')} /><span>{t('Per task', 'Por tarea')}</span></label>
          <label><input type="radio" name="estimate-mode" value="month" checked={mode === 'month'} onChange={() => setMode('month')} /><span>{t('Monthly', 'Mensual')}</span></label>
        </fieldset>
      </div>
      <div className="estimate-layout">
        <div className="inputs-column">
          <section className="workload-section" aria-labelledby="workload-title">
            <div className="section-heading compact-heading">
              <h2 className="visually-hidden" id="workload-title">{t('Your workload', 'Tu carga de trabajo')}</h2>
              <div className="currency-select">
                <label htmlFor="currency">{t('Currency', 'Moneda')}</label>
                <select id="currency" aria-label={t('Currency', 'Moneda')} value={estimate.currency} onChange={event => change({ type: 'set-currency', value: event.target.value })}>
                  {currencies.map(currency => <option key={currency} value={currency}>{currency}</option>)}
                </select>
              </div>
            </div>
            <div className="workload-grid">
              <div hidden={mode !== 'task'}>
                <NumericField
                  key={'acceptance-rate-' + resetKey}
                  id="acceptance-rate"
                  label={t('Acceptance (%)', 'Aceptación (%)')}
                  value={acceptanceRateDraft.value}
                  displayValue={taskRateDisplay}
                  invalid={estimate.acceptance.basis === 'rate' && estimate.acceptance.percent.invalid}
                  max={100}
                  onChange={value => change({
                    type: 'set-acceptance-rate',
                    draft: setDraftValue(acceptanceRateDraft, value),
                  })}
                  onInvalidInput={() => change({ type: 'set-acceptance-rate', draft: { ...acceptanceRateDraft, invalid: true } })}
                  onBlur={() => change({ type: 'set-acceptance-rate', draft: { ...acceptanceRateDraft, touched: true } }, false)}
                  error={rateError}
                  className="workload-count-field"
                />
              </div>
              <div hidden={mode !== 'month'}>
                <NumericField
                  key={'tasks-per-month-' + resetKey}
                  id="tasks-per-month"
                  label={t('Tasks per month', 'Tareas por mes')}
                  value={estimate.tasksPerMonth.value}
                  invalid={estimate.tasksPerMonth.invalid}
                  step="1"
                  onChange={value => change({ type: 'set-tasks-per-month', draft: setDraftValue(estimate.tasksPerMonth, value) })}
                  onInvalidInput={() => change({ type: 'set-tasks-per-month', draft: { ...estimate.tasksPerMonth, invalid: true } })}
                  onBlur={() => change({ type: 'set-tasks-per-month', draft: { ...estimate.tasksPerMonth, touched: true } }, false)}
                  error={tasksError}
                  className="workload-count-field"
                />
              </div>
              <div className="accepted-outcomes-field" hidden={mode !== 'month'}>
                <NumericField
                  id="accepted-tasks"
                  label={acceptance.basis === 'counts' ? t('Accepted tasks per month', 'Tareas aceptadas por mes') : t('Expected accepted tasks/month', 'Tareas aceptadas esperadas por mes')}
                  value={monthlyAcceptedDisplay}
                  displayValue={monthlyAcceptedDisplay}
                  invalid={acceptance.basis === 'counts' && acceptance.accepted.invalid}
                  step={acceptance.basis === 'counts' ? '1' : 'any'}
                  onChange={value => change({
                    type: 'set-accepted-count',
                    draft: acceptance.basis === 'counts'
                      ? setDraftValue(acceptance.accepted, value)
                      : numericDraft(value),
                  })}
                  onInvalidInput={() => change({
                    type: 'set-accepted-count',
                    draft: acceptance.basis === 'counts'
                      ? { ...acceptance.accepted, invalid: true }
                      : { ...numericDraft(), invalid: true },
                  })}
                  onBlur={() => change(acceptance.basis === 'counts'
                    ? { type: 'set-accepted-count', draft: { ...acceptance.accepted, touched: true } }
                    : { type: 'set-acceptance-rate', draft: { ...acceptance.percent, touched: true } }, false)}
                  error={rateError}
                  className="workload-count-field"
                />
                <button type="button" className="help-button acceptance-help-button" aria-label={t('About accepted tasks', 'Acerca de las tareas aceptadas')} aria-expanded={acceptanceHelpOpen} aria-controls="accepted-tasks-help" onClick={() => setAcceptanceHelpOpen(open => !open)}>
                  <span aria-hidden="true">i</span>
                </button>
                <div id="accepted-tasks-help" className="cost-help acceptance-help" hidden={!acceptanceHelpOpen}>
                  {t('Count tasks that meet your quality standard, including those completed after correction or by a human fallback. A rate-based value is an expectation, not an observed count.', 'Contá las tareas que cumplen tu estándar de calidad, incluso si se completaron tras una corrección o un fallback humano. Un valor basado en tasa es una expectativa, no un conteo observado.')}
                </div>
              </div>
            </div>
            <p className="workload-note">{t('Use the same work and period for every cost. Enter decimals with a point, without grouping digits.', 'Usá el mismo trabajo y período para todos los costos. Escribí decimales con coma o punto, sin separar los miles.')}</p>
          </section>
          <section className="costs-section" aria-labelledby="costs-title">
            <div className="section-heading compact-heading costs-heading">
              <h2 id="costs-title">{t('Operating costs', 'Costos operativos')}</h2>
              <span>{mode === 'task' ? t('Per task', 'Por tarea') : t('Monthly total', 'Total mensual')}</span>
            </div>
            <div className="cost-list">
              {categoryIds.map(categoryId => <CostRow
                key={resetKey + '-' + categoryId}
                categoryId={categoryId}
                estimate={estimate}
                evaluation={evaluation}
                originalSource={numericEdit?.original.estimate.categories[categoryId].source}
                mode={mode}
                expanded={openDetails.has(categoryId)}
                displayPeriod={displayPeriods[categoryId] ?? (estimate.categories[categoryId].source.kind === 'total' ? estimate.categories[categoryId].source.amount.period : 'month')}
                currency={estimate.currency}
                resetKey={resetKey}
                openHelp={openHelp.has(categoryId)}
                onHelp={() => setOpenHelp(previous => {
                  const next = new Set(previous);
                  if (next.has(categoryId)) next.delete(categoryId); else next.add(categoryId);
                  return next;
                })}
                onDisplayPeriod={period => dispatch({ type: 'display-period', categoryId, period })}
                onToggleDetails={() => toggleDetails(categoryId)}
                onModeChange={openMonthlyDetails}
                onEstimateChange={change}
                onEditSharedRate={() => { setManualOpen(true); setFocusSharedRate(true); }}
                onAddItem={item => addCategoryItem(categoryId, item)}
                onAddRelatedCharge={addRelatedCharge}
                onFocusField={setRelatedFocus}
              />)}
            </div>
          </section>
          <div className="disclosures">
            <details className="disclosure" aria-label={t('Manual comparison', 'Comparación manual')} open={manualOpen}>
              <summary role="button" onClick={event => { event.preventDefault(); setManualOpen(open => !open); }}>{t('Manual comparison', 'Comparación manual')}</summary>
              <div className="disclosure-content manual-content" hidden={!manualOpen}>
                <p>{t('This hourly rate is shared with human work and correction or fallback entries. Compare assumed manual labor per accepted task; this is not a full ROI or realized cash-savings calculation.', 'Esta tarifa por hora se comparte con Trabajo humano y Correcciones y resolución manual. Compará el trabajo manual supuesto por tarea aceptada; no es un cálculo completo de ROI ni de ahorro de efectivo realizado.')}</p>
                <div className="baseline-grid">
                  <NumericField
                    key={'shared-hourly-rate-' + resetKey}
                    id="shared-hourly-rate"
                    inputRef={input => { sharedRateInput.current = input; }}
                    label={t('Hourly labor cost (including employment overhead)', 'Costo laboral por hora (incluidas cargas laborales)')}
                    value={estimate.sharedHourlyRate.value}
                    invalid={estimate.sharedHourlyRate.invalid}
                    prefix={currencySymbol(estimate.currency)}
                    className="money-field"
                    onChange={value => change({ type: 'set-shared-hourly-rate', draft: setDraftValue(estimate.sharedHourlyRate, value) })}
                    onInvalidInput={() => change({ type: 'set-shared-hourly-rate', draft: { ...estimate.sharedHourlyRate, invalid: true } })}
                    onBlur={() => change({ type: 'set-shared-hourly-rate', draft: { ...estimate.sharedHourlyRate, touched: true } }, false)}
                    error={baselineRateError}
                    sharedErrorId={baselineRangeShown ? baselineRangeErrorId : undefined}
                    sharedInvalid={baselineRangeShown}
                  />
                  <NumericField
                    key={'manual-hours-' + resetKey}
                    id="manual-hours"
                    label={t('Manual hours per accepted task', 'Horas manuales por tarea aceptada')}
                    value={estimate.manualHours.value}
                    invalid={estimate.manualHours.invalid}
                    onChange={value => change({ type: 'set-manual-hours', draft: setDraftValue(estimate.manualHours, value) })}
                    onInvalidInput={() => change({ type: 'set-manual-hours', draft: { ...estimate.manualHours, invalid: true } })}
                    onBlur={() => change({ type: 'set-manual-hours', draft: { ...estimate.manualHours, touched: true } }, false)}
                    error={baselineHoursError}
                    sharedErrorId={baselineRangeShown ? baselineRangeErrorId : undefined}
                    sharedInvalid={baselineRangeShown}
                  />
                  {baselineRangeShown && <p id={baselineRangeErrorId} className="field-error" role="alert">{t('The manual comparison is too large for the supported range.', 'La comparación manual supera el rango admitido.')}</p>}
                </div>
              </div>
            </details>
            <details className="disclosure">
              <summary role="button">{t('How this estimate works', 'Cómo funciona esta estimación')}</summary>
              <div className="disclosure-content methodology-content">
                <p>{t('Cost per accepted task, also called Cost per Verified Outcome (CVO), is total operating cost divided by tasks that meet the same quality standard. Costs of unsuccessful work are included.', 'El costo por tarea aceptada, también llamado Costo por resultado verificado (CVO), es el costo operativo total dividido por las tareas que cumplen el mismo estándar de calidad. Incluye el costo de los intentos fallidos.')}</p>
                <p>{t('Use Per task when you know amounts per attempted task. Use Monthly when you know workload counts, bills, or detailed service usage. Both views use the same estimate.', 'Usá Por tarea cuando conozcas importes por tarea intentada. Usá Mensual cuando conozcas conteos de carga, facturas o uso detallado. Ambas vistas usan la misma estimación.')}</p>
                <p>{t('Keep bundled charges out of rows for their included components. This calculator cannot detect overlapping bills or charges entered separately.', 'No repitas cargos agrupados en las filas de sus componentes. Esta calculadora no detecta facturas o cargos superpuestos ingresados por separado.')}</p>
                <p>{t('The report example is illustrative; its values are not published provider prices.', 'El ejemplo usa valores ilustrativos que pueden diferir de los precios publicados por los proveedores.')}</p>
              </div>
            </details>
          </div>
        </div>
        <Results key={resetKey} estimate={estimate} evaluation={evaluation} mode={mode} provenance={provenance} numberEditPending={numericEdit !== undefined} onComparisonChange={setComparisonOpen} />
      </div>
    </div>
  </section>;
  return <NumericEditContext value={{ update: updateNumericInput, finish: finishNumericInput }}>{page}</NumericEditContext>;
}
