import { useEffect, useRef, useState } from 'react';
import {
  categoryIds, categoryLabels, evaluateAcceptance, numericDraft,
  type AcceptanceInput, type Estimate, type EstimateEvaluation, type NumericDraft, type Period, type PeriodicInput,
} from './estimate';
import {
  amountValue, buildCostMix, calculateWhatIf, comparisonCostFields, costChangeValue, costsForBasis,
  type WhatIfScenario,
} from './estimateInsights';
import { formatMoney, currencySymbol } from './money';
import { DownloadScorecard } from './DownloadScorecard';
import { cvoIssueMessage, type CvoIssue, type ScorecardData } from './scorecard';
import { bedrockRate, bedrockScope, cacheWriteDurationLabels, formatBedrockPrice, type ModelMeter } from './bedrockPrices';
import { activeInferenceMeters, inferencePriceField, inferenceUsage } from './inference';
import { awsPricingScope, formatAwsRate } from './awsPricing';
import { awsPricingSource, awsServiceNames } from './awsServiceEntries';
import { infrastructureCategoryLabels, retrievalCategoryLabel } from './infrastructureCategories';
import { laborPeriod } from './labor';
import type { Provenance } from './estimateEditor';
import { NumericEditContext, NumericField, type NumericInputChange } from './NumericField';
import { isRangeError, type Decimal } from './calculations';
import { localDecimal, locale, t } from './i18n';

type CopyStatus = 'pending' | 'copied' | 'unavailable' | 'failed' | null;

function signedChange(draft: NumericDraft): string {
  const value = costChangeValue(draft);
  return value === null ? '—' : `${value.gt(0) ? '+' : ''}${value}%`;
}

function CopyEstimate({ snapshot, onFallbackChange }: { snapshot: string; onFallbackChange: (visible: boolean) => void }) {
  const [status, setStatus] = useState<CopyStatus>(null);
  const fallbackInput = useRef<HTMLTextAreaElement>(null);
  const hasFallback = status === 'unavailable' || status === 'failed';

  useEffect(() => {
    onFallbackChange(hasFallback);
    if (!hasFallback) return;
    fallbackInput.current?.focus();
    fallbackInput.current?.select();
  }, [hasFallback, onFallbackChange]);

  const copy = async () => {
    const clipboard = navigator.clipboard;
    if (!clipboard || typeof clipboard.writeText !== 'function') {
      setStatus('unavailable');
      return;
    }

    setStatus('pending');
    try {
      await clipboard.writeText(snapshot);
      setStatus('copied');
    } catch {
      setStatus('failed');
    }
  };

  return (
    <div className="copy-estimate">
      <button type="button" className="text-button copy-estimate-button" onClick={() => { void copy(); }} disabled={status === 'pending'}>
        {t('Copy estimate', 'Copiar resumen')}
      </button>
      {status === 'pending' && <span role="status" className="copy-status">{t('Copying estimate…', 'Copiando el resumen…')}</span>}
      {status === 'copied' && <span role="status" className="copy-status">{t('Estimate copied.', 'Resumen copiado.')}</span>}
      {status === 'unavailable' && <span role="status" className="copy-status">{t('Clipboard unavailable. The summary is selected for manual copying.', 'El portapapeles no está disponible. El resumen quedó seleccionado para copiarlo manualmente.')}</span>}
      {status === 'failed' && <span role="status" className="copy-status">{t('Copy failed. The summary is selected for manual copying.', 'No se pudo copiar. El resumen quedó seleccionado para copiarlo manualmente.')}</span>}
      {hasFallback && <label className="copy-fallback">
        <span>{t('Estimate text to copy', 'Texto del resumen para copiar')}</span>
        <textarea ref={fallbackInput} aria-label={t('Estimate text to copy', 'Texto del resumen para copiar')} readOnly value={snapshot} rows={8} />
      </label>}
    </div>
  );
}

function cloneAcceptance(input: AcceptanceInput): AcceptanceInput {
  return input.basis === 'counts'
    ? { basis: 'counts', accepted: { ...input.accepted } }
    : { basis: 'rate', percent: { ...input.percent } };
}

const measuredLabels = {
  input: t('uncached input', 'entradas sin caché'), output: t('output', 'salidas'), cacheRead: t('cache reads', 'lecturas de caché'), cacheWrite: t('cache writes', 'escrituras de caché'),
};

function priceLabel(meter: ModelMeter): string {
  if (meter === 'input') return t('Input price', 'Precio de entrada');
  if (meter === 'output') return t('Output price', 'Precio de salida');
  if (meter === 'cacheRead') return t('Cache read price', 'Precio de lectura de caché');
  if (meter === 'cacheWrite') return t('Cache write price', 'Precio de escritura de caché');
  return t('Search unit price', 'Precio por unidad de búsqueda');
}

function workloadShareNote(share: string | number): string {
  return share === '100' || share === 100 ? '' : ` ${t('Workload share', 'Participación del trabajo')} ${localDecimal(String(share))}%.`;
}

function authoredCost(amount: PeriodicInput, prefix: string): string {
  const period = amount.period === 'task' ? t('task', 'tarea') : t('month', 'mes');
  return `${prefix}${localDecimal(amount.amount.value)} ${t('per', 'por')} ${period}`;
}

function assumptionsLine(parts: string[], share: NumericDraft): string {
  return `${parts.join(' · ')}.${workloadShareNote(share.value)}`;
}

function cvoIssueFor(
  result: EstimateEvaluation['costPerAcceptedTask'],
  zeroAcceptance: boolean,
): CvoIssue | null {
  if (isRangeError(result)) return 'range';
  return zeroAcceptance ? 'zero-acceptance' : null;
}

function cvoSummary(value: Decimal | null, issue: CvoIssue | null, currency: string): string {
  if (issue === 'zero-acceptance') return t('Not defined (zero acceptance)', 'No definido (aceptación cero)');
  if (issue === 'range') return cvoIssueMessage(issue);
  return formatMoney(value, currency);
}

function periodLabel(period: Period): string {
  return period === 'task' ? t('task', 'tarea') : t('month', 'mes');
}

function displayNumber(value: string | number): string {
  return localDecimal(String(value));
}

function comparisonScenarioLabel(scenario: 'original' | WhatIfScenario): string {
  if (scenario === 'model-half') return t('Model cost −50%', 'Costo del modelo −50%');
  if (scenario === 'model-free') return t('Make the model free', 'Dejar el modelo sin costo');
  if (scenario === 'human-work-down-20') return t('Human work −20%', 'Trabajo humano −20%');
  return 'Original';
}

function knownCostTypeLabel(type: string | undefined): string | undefined {
  if (!type || type === 'Other') return undefined;
  if (type in infrastructureCategoryLabels) return infrastructureCategoryLabels[type as keyof typeof infrastructureCategoryLabels];
  if (type === 'Specialized retrieval') return retrievalCategoryLabel(type);
  return type;
}

function modelPricingAssumptions(estimate: Estimate): string[] {
  const model = estimate.categories.aiModelUsage;
  if (model.excluded || model.source.kind !== 'items') return [];
  return model.source.items.flatMap(item => {
    if (item.kind !== 'inference') return [];
    const entry = item.entry;
    const meters = activeInferenceMeters(entry);
    const usage = inferenceUsage(entry);
    const measuredBasis = meters.map(meter => meter === 'search'
      ? `${t('billed search units per', 'unidades de búsqueda facturadas por')} ${periodLabel(entry.searchPeriod)}`
      : `${meter === 'input' && usage === 'embedding' ? t('input', 'entrada') : measuredLabels[meter]} ${t('per', 'por')} ${periodLabel(entry.quantityPeriods[meter])}`).join('; ');
    const basis = usage === 'reranking' ? measuredBasis
      : entry.quantityMode === 'average' ? `${t('average tokens per call × calls per', 'promedio de tokens por llamada × llamadas por')} ${periodLabel(item.period)}`
        : `${t('measured token totals', 'totales de tokens medidos')} — ${measuredBasis}`;
    const accounting = usage === 'generation' ? ` ${t('Uncached input and cache meters are separate.', 'Las entradas sin caché y las lecturas y escrituras de caché se facturan por separado.')}` : '';
    const usageLine = `${t('Model usage basis', 'Base del uso del modelo')}: ${basis}.${workloadShareNote(item.share.value)}${accounting}`;

    if (entry.pricing.kind === 'bedrock') {
      const { model: selected, option } = entry.pricing;
      const rates = meters.map(meter => {
        // A shareable estimate has a resolved rate for each active meter.
        const rate = bedrockRate(option, meter, entry.cacheWriteDuration)!;
        const duration = meter === 'cacheWrite' ? ` (${cacheWriteDurationLabels[entry.cacheWriteDuration]})` : '';
        return `${priceLabel(meter)}${duration} ${formatBedrockPrice(rate, meter)}`;
      });
      return [
        `${selected.name} · ${option.label} · Amazon Bedrock ${bedrockScope.tier} · ${t('origin', 'origen')} ${bedrockScope.region}.`,
        `${rates.join(' · ')}.`,
        usageLine,
        `${t('AWS Bedrock pricing checked', 'Precios de AWS Bedrock consultados')} ${bedrockScope.checked} · ${option.sourceUrl}`,
      ];
    }

    const prefix = currencySymbol(estimate.currency);
    const prices = meters.map(meter => {
      const unit = meter === 'search' ? t('search unit', 'unidad de búsqueda')
        : { 1: 'token', 1000: t('1K tokens', '1 mil tokens'), 1000000: t('1M tokens', '1 millón de tokens') }[entry.priceUnits[meter]];
      return `${priceLabel(meter)} ${prefix}${localDecimal(entry.fields[inferencePriceField(meter)].value)} ${t('per', 'por')} ${unit}`;
    });
    return [
      `${t('Other / manual model prices', 'Otros precios de modelos o ingresados manualmente')}: ${prices.join('; ')}.`,
      usageLine,
    ];
  });
}

function operatingCostAssumptions(estimate: Estimate, evaluation: EstimateEvaluation, displayBasis: Period): string[] {
  const prefix = currencySymbol(estimate.currency);
  const digits = new Intl.NumberFormat('en-US', { style: 'currency', currency: estimate.currency })
    .resolvedOptions().maximumFractionDigits!;
  const chargeUnits = { 1: t('unit', 'unidad'), 1000: t('1K units', '1 mil unidades'), 1000000: t('1M units', '1 millón de unidades') };
  return categoryIds.flatMap(categoryId => {
    const { excluded, source } = estimate.categories[categoryId];
    if (excluded) return [];
    const category = categoryLabels[categoryId];
    if (source.kind === 'total') {
      if (source.amount.period === displayBasis && source.share.value === '100') {
        // Sharing requires complete category amounts. Skip a duplicate when ordinary money precision keeps the total exact.
        const total = amountValue(evaluation.categories[categoryId][displayBasis])!;
        if (total.decimalPlaces() <= digits) return [];
      }
      return [assumptionsLine([category, `${t('entered total', 'total ingresado')} ${authoredCost(source.amount, prefix)}`], source.share)];
    }

    return source.items.flatMap(item => {
      if (item.kind === 'service') {
        const { toolName, basis, fields, authoredPriceUnit } = item.entry;
        const name = toolName?.trim();
        const parts = name ? [category, name] : [category];
        if (basis === 'allocated-bill') {
          parts.push(`${t('entered bill', 'factura ingresada')} ${prefix}${localDecimal(fields.billAmount.value)} ${t('per month', 'por mes')}`);
        } else {
          parts.push(`${prefix}${localDecimal(fields.unitPrice.value)} ${t('per', 'por')} ${chargeUnits[authoredPriceUnit]}`, `${t('usage per', 'uso por')} ${basis === 'per-item' ? t('task', 'tarea') : t('month', 'mes')}`);
        }
        return [assumptionsLine(parts, item.share)];
      }
      if (item.kind === 'known') {
        const type = knownCostTypeLabel(item.infrastructureCategory ?? item.retrievalCategory);
        const parts = type ? [category, type] : [category];
        parts.push(`${t('known cost per', 'costo conocido por')} ${periodLabel(item.amount.period)}`, `${prefix}${localDecimal(item.amount.amount.value)}`);
        return [assumptionsLine(parts, item.share)];
      }
      if (item.kind === 'labor') {
        const { entry } = item;
        const period = laborPeriod(entry, item.category);
        if (entry.workType === 'External fee') {
          return [assumptionsLine([category, `${t('external fee', 'cargo externo')} ${prefix}${localDecimal(entry.fields.feeAmount.value)} ${t('per', 'por')} ${periodLabel(period)}`], item.share)];
        }
        const rate = entry.rateMode === 'shared' ? estimate.sharedHourlyRate : entry.fields.customHourlyRate;
        return [assumptionsLine([category, `${t('activities per', 'actividades por')} ${periodLabel(period)}`, `${prefix}${localDecimal(rate.value)} ${t('per hour', 'por hora')}`], item.share)];
      }
      if (item.kind === 'effects') return [assumptionsLine([
        category,
        `${t('incidents', 'incidentes')} ${localDecimal(item.entry.fields.incidents.value)} ${t('per', 'por')} ${periodLabel(item.entry.incidentPeriod)}`,
        `${t('incremental cost', 'costo incremental')} ${prefix}${localDecimal(item.entry.fields.incrementalCost.value)} ${t('per incident', 'por incidente')}`,
        `${t('remediation', 'remediación')} ${prefix}${localDecimal(item.entry.fields.remediationCost.value)} ${t('per', 'por')} ${periodLabel(item.entry.remediationPeriod)}`,
      ], item.share)];
      if (item.kind !== 'aws') return [];

      const service = item.entry.service;
      const quote = evaluation.awsQuotes[item.id]!;
      const name = quote.variant ? `${awsServiceNames[service]} · ${quote.variant}` : awsServiceNames[service];
      const charges = quote.charges.map(({ price, period, inventory }) => (
        `${price.label} · ${formatAwsRate(price)} · ${inventory ? t('monthly inventory', 'inventario mensual') : `${t('usage per', 'uso por')} ${periodLabel(period)}`}.`
      ));
      return [
        `${name}${service === 'identity' && quote.included ? ` · ${t('included', 'incluido')}` : ''}.${workloadShareNote(quote.sharePercent)}`,
        ...charges,
        `${t('AWS pricing checked', 'Precios de AWS consultados')} ${awsPricingScope.checked} · USD, ${awsPricingScope.region} · ${awsPricingSource(service)}`,
      ];
    });
  });
}

function percentage(value: number | null): string {
  if (value === null) return '—';
  if (value > 0 && value < 0.000001) return `< ${localDecimal('0.000001')}%`;
  const maximumFractionDigits = value > 0 && value < 1 ? 6 : 1;
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits }).format(value)}%`;
}

export default function Results({ estimate, evaluation, mode, provenance, numberEditPending, onComparisonChange }: {
  estimate: Estimate;
  evaluation: EstimateEvaluation;
  mode: Period;
  provenance: Provenance;
  numberEditPending: boolean;
  onComparisonChange?: (open: boolean) => void;
}) {
  const [whatIfOpen, setWhatIfOpen] = useState(false);
  const [whatIfScenario, setWhatIfScenario] = useState<'original' | WhatIfScenario>('original');
  const acceptanceEdit = useRef<{ field: symbol; startingValue: string; original: AcceptanceInput } | undefined>(undefined);
  const [copyFallbackOpen, setCopyFallbackOpen] = useState(false);
  const taskCount = amountValue(evaluation.tasksPerMonth);
  const tasks = taskCount?.toNumber() ?? null;
  const previousTasks = useRef(tasks);
  const acceptance = evaluation.acceptance;
  const accepted = acceptance.basis === 'counts' ? acceptance.accepted : acceptance.expectedAccepted;
  const taskCost = amountValue(evaluation.taskTotal);
  const monthlyCost = amountValue(evaluation.monthTotal);
  const cvo = amountValue(evaluation.costPerAcceptedTask);
  const zeroAcceptance = acceptance.kind === 'complete' && (acceptance.basis === 'rate'
    ? acceptance.rate.isZero()
    : acceptance.accepted === 0);
  const cvoIssue = cvoIssueFor(evaluation.costPerAcceptedTask, zeroAcceptance);
  const selectedTotal = mode === 'task' ? evaluation.taskTotal : evaluation.monthTotal;
  const total = amountValue(selectedTotal);
  const values = costsForBasis(evaluation, mode);
  const subtotal = mode === 'task' ? evaluation.knownTaskSubtotal : evaluation.knownMonthSubtotal;
  const mix = buildCostMix(values, total);
  const canWhatIf = cvo !== null && acceptance.kind === 'complete';
  const canPauseWhatIf = numberEditPending || taskCost !== null
    || (acceptance.basis === 'counts' && tasks !== null && monthlyCost !== null);
  const showWhatIf = canWhatIf || (whatIfOpen && canPauseWhatIf);
  const staleCustom = typeof whatIfScenario === 'object' && whatIfScenario.tasksAtStart !== tasks;
  const activeScenario = !whatIfOpen || staleCustom ? 'original' : whatIfScenario;
  const hypothetical = canWhatIf && activeScenario !== 'original' ? calculateWhatIf(estimate, evaluation, activeScenario) : null;
  const custom = typeof activeScenario === 'object' ? activeScenario : null;
  const changedCosts = custom
    ? comparisonCostFields.filter(({ field }) => costChangeValue(custom[field])?.isZero() === false)
    : [];
  const hypotheticalTotal = hypothetical === null ? null : amountValue(mode === 'task' ? hypothetical.taskTotal : hypothetical.monthTotal);
  const hypotheticalCvo = hypothetical === null ? null : amountValue(hypothetical.costPerAcceptedTask);
  const hypotheticalZeroAcceptance = hypothetical?.acceptance.kind === 'complete' && (hypothetical.acceptance.basis === 'rate'
    ? hypothetical.acceptance.rate.isZero()
    : hypothetical.acceptance.accepted === 0);
  const hypotheticalCvoIssue = hypothetical === null ? null : cvoIssueFor(hypothetical.costPerAcceptedTask, hypotheticalZeroAcceptance);
  const hypotheticalAccepted = hypothetical === null ? null : hypothetical.acceptance.basis === 'counts' ? hypothetical.acceptance.accepted : hypothetical.acceptance.expectedAccepted;

  useEffect(() => {
    // An invalidating volume change resets the comparison. An acceptance edit can resume it.
    const volumeChanged = previousTasks.current !== tasks;
    previousTasks.current = tasks;
    if (!showWhatIf || (volumeChanged && !canWhatIf)) {
      setWhatIfOpen(false);
      setWhatIfScenario('original');
    }
    else if (staleCustom) setWhatIfScenario('original');
  }, [canWhatIf, showWhatIf, staleCustom, tasks]);

  useEffect(() => {
    onComparisonChange?.(whatIfOpen);
  }, [onComparisonChange, whatIfOpen]);

  const chooseCustom = () => {
    if (custom) return;
    acceptanceEdit.current = undefined;
    setWhatIfScenario({
      kind: 'price-acceptance',
      modelChangePercent: numericDraft(activeScenario === 'model-half' ? '-50' : activeScenario === 'model-free' ? '-100' : '0'),
      humanWorkChangePercent: numericDraft(activeScenario === 'human-work-down-20' ? '-20' : '0'),
      correctionChangePercent: numericDraft('0'),
      acceptance: cloneAcceptance(estimate.acceptance),
      tasksAtStart: tasks,
    });
  };
  const scenarioName = comparisonScenarioLabel(activeScenario);
  const comparisonLabel = custom ? [
    `${comparisonCostFields[0]!.label} ${signedChange(custom.modelChangePercent)}`,
    custom.acceptance.basis === 'counts'
      ? `${t('accepted tasks', 'tareas aceptadas')}: ${displayNumber(hypotheticalAccepted ?? '')}` : `${t('acceptance', 'aceptación')}: ${percentage(hypothetical?.acceptance.percent ?? null)}`,
    ...changedCosts
      .filter(({ field }) => field !== 'modelChangePercent')
      .map(({ field, label }) => `${label.toLowerCase()} ${signedChange(custom[field])}`),
  ].join('; ') : scenarioName;
  const assumption = activeScenario === 'human-work-down-20'
    ? t('Only normal human work changes; corrections and fallback, other costs, and acceptance stay fixed.', 'Sólo cambia el trabajo humano normal; las correcciones y el respaldo manual, los demás costos y la aceptación se mantienen.')
    : custom ? t('Only model usage, normal human work, correction costs, and acceptance change. Other costs and task volume stay fixed.', 'Sólo cambian el uso del modelo, el trabajo humano normal, los costos de corrección y la aceptación. Los demás costos y el volumen de tareas se mantienen.')
      : t('Only model usage changes; other costs and acceptance stay fixed.', 'Sólo cambia el uso del modelo; los demás costos y la aceptación se mantienen.');
  const hypotheticalUsesCount = mode === 'month' && custom?.acceptance.basis === 'counts' && tasks !== null && tasks > 0;
  const hypotheticalAcceptanceLabel = hypotheticalUsesCount ? t('Hypothetical accepted tasks', 'Tareas aceptadas simuladas') : t('Hypothetical acceptance (%)', 'Aceptación simulada (%)');
  const scenarioAcceptance = hypothetical?.acceptance ?? (
    custom && evaluateAcceptance(custom.acceptance, taskCount === null ? { kind: 'unknown' } : { value: taskCount })
  );
  const hypotheticalAcceptanceValue = (hypotheticalUsesCount ? scenarioAcceptance?.accepted : scenarioAcceptance?.percent) ?? null;
  const acceptanceDraft = custom && (custom.acceptance.basis === 'counts' ? custom.acceptance.accepted : custom.acceptance.percent);
  const acceptanceDisplay = custom && (hypotheticalUsesCount || custom.acceptance.basis === 'rate'
    ? acceptanceDraft!.value : hypotheticalAcceptanceValue === null ? '' : String(hypotheticalAcceptanceValue));
  const acceptanceError = scenarioAcceptance && scenarioAcceptance.kind !== 'complete'
    ? scenarioAcceptance.error ?? t('Enter hypothetical acceptance to resume the comparison.', 'Ingresá la aceptación simulada para continuar la comparación.') : undefined;

  function updateComparisonAcceptance({ field, displayed, entered, incremental }: NumericInputChange, apply: () => void) {
    const edit = acceptanceEdit.current?.field === field ? acceptanceEdit.current : undefined;
    if (edit && entered === edit.startingValue) {
      // Retain the snapshot until blur: one native edit can emit input and change.
      setWhatIfScenario({ ...custom!, acceptance: edit.original });
      return;
    }
    acceptanceEdit.current = incremental && custom
      ? edit ?? (displayed === undefined ? undefined : { field, startingValue: displayed, original: cloneAcceptance(custom.acceptance) })
      : undefined;
    apply();
  }

  function finishComparisonAcceptance(field: symbol) {
    if (acceptanceEdit.current?.field === field) acceptanceEdit.current = undefined;
  }

  function changeAcceptance(draft: NumericDraft) {
    setWhatIfScenario({ ...custom!, acceptance: hypotheticalUsesCount
      ? { basis: 'counts', accepted: draft } : { basis: 'rate', percent: draft } });
  }

  const shareBasis: Period = total !== null ? mode : taskCost !== null ? 'task' : 'month';
  const shareTotal = shareBasis === 'task' ? taskCost : monthlyCost;
  const shareValues = costsForBasis(evaluation, shareBasis);
  const canShare = shareTotal !== null && acceptance.kind === 'complete' && (cvo !== null || zeroAcceptance)
    && categoryIds.every(id => shareValues[id] !== null);
  const priceNotes = canShare ? [
    ...modelPricingAssumptions(estimate),
    ...operatingCostAssumptions(estimate, evaluation, shareBasis),
  ] : [];
  const provenanceText = provenance === 'example' ? t('Illustrative report example; values are not published provider prices.', 'Ejemplo ilustrativo; los valores no son precios publicados por proveedores.')
    : provenance === 'edited-example' ? t('Edited estimate based on the illustrative report example.', 'Estimación editada a partir del ejemplo ilustrativo.') : t('Fresh user-entered estimate.', 'Estimación nueva ingresada por la persona visitante.');
  const hypotheticalShareTotal = hypothetical === null ? null : amountValue(shareBasis === 'task' ? hypothetical.taskTotal : hypothetical.monthTotal);
  const hypotheticalShareValues = hypothetical === null ? null : costsForBasis(hypothetical, shareBasis);
  const snapshot = canShare ? [
    t('Taskonomics estimate', 'Estimación de Taskonomics'),
    `${t('Currency', 'Moneda')}: ${estimate.currency}`,
    `${t('Provenance', 'Procedencia')}: ${provenanceText}`,
    `${t('Cost basis', 'Base del costo')}: ${shareBasis === 'task' ? t('per attempted task', 'por tarea intentada') : t('per month', 'por mes')}.`,
    ...(tasks === null ? [] : [`${t('Tasks per month', 'Tareas por mes')}: ${displayNumber(tasks)}`]),
    ...(accepted === null ? [] : [`${acceptance.basis === 'rate' ? t('Expected accepted', 'Aceptadas esperadas') : t('Accepted', 'Aceptadas')} ${t('tasks/month', 'por mes')}: ${displayNumber(accepted)}`]),
    ...(acceptance.percent === null ? [] : [`${t('Acceptance', 'Aceptación')}: ${percentage(acceptance.percent)}${acceptance.basis === 'rate' ? ` (${t('estimate', 'estimada')})` : ` (${t('from actual counts', 'según conteos reales')})`}.`]),
    t('Operating costs:', 'Costos operativos:'),
    ...categoryIds.map(id => `${categoryLabels[id]}${estimate.categories[id].excluded ? ` — ${t('Excluded (doesn’t apply)', 'Excluido (no aplica)')}` : ''}: ${formatMoney(shareValues[id], estimate.currency)} ${t('per', 'por')} ${periodLabel(shareBasis)}`),
    ...(taskCost === null ? [] : [`${t('Cost per task', 'Costo por tarea')}: ${formatMoney(taskCost, estimate.currency)}`]),
    ...(monthlyCost === null ? [] : [`${t('Monthly cost', 'Costo mensual')}: ${formatMoney(monthlyCost, estimate.currency)}`]),
    `${t('Cost per accepted task', 'Costo por tarea aceptada')}: ${cvoSummary(cvo, cvoIssue, estimate.currency)}`,
    t('Metric: Cost per Verified Outcome (CVO).', 'Métrica: Costo por resultado verificado (CVO).'),
    ...priceNotes,
    ...(evaluation.manualBaseline === null ? [] : [
      `${t('Manual labor baseline', 'Costo manual')}: ${formatMoney(evaluation.manualBaseline.cost, estimate.currency)} ${t('per accepted task', 'por tarea aceptada')} (${displayNumber(evaluation.manualBaseline.hours)} ${t('hours per task', 'horas por tarea')} × ${formatMoney(evaluation.manualBaseline.hourlyRate, estimate.currency)} ${t('per hour', 'por hora')}).`,
      t('This is an operating-cost comparison, not a full ROI or realized cash-savings calculation.', 'Esto compara costos operativos, no el ROI completo ni ahorros de dinero realizados.'),
    ]),
    t('Assumptions: Include costs of unsuccessful work. Accepted tasks meet the same quality standard, including after correction or human fallback. Count all costs for the same work and period.', 'Supuestos: incluí los costos del trabajo no exitoso. Las tareas aceptadas cumplen el mismo estándar de calidad, incluso después de correcciones o respaldo manual. Contá todos los costos del mismo trabajo y período.'),
    ...(hypothetical !== null ? [
      `${t('Hypothetical comparison', 'Comparación simulada')}: ${comparisonLabel}.`,
      assumption,
      `${t('Hypothetical acceptance', 'Aceptación simulada')}: ${percentage(hypothetical.acceptance.percent)}.`,
      ...(hypotheticalAccepted === null ? [] : [`${hypothetical.acceptance.basis === 'rate' ? t('Hypothetical expected accepted', 'Aceptadas simuladas esperadas') : t('Hypothetical accepted', 'Aceptadas simuladas')} ${t('tasks/month', 'por mes')}: ${displayNumber(hypotheticalAccepted)}`]),
      `${shareBasis === 'task' ? t('Hypothetical cost per task', 'Costo por tarea simulado') : t('Hypothetical monthly cost', 'Costo mensual simulado')}: ${formatMoney(hypotheticalShareTotal, estimate.currency)}`,
      `${t('Hypothetical cost per accepted task', 'Costo simulado por tarea aceptada')}: ${cvoSummary(hypotheticalCvo, hypotheticalCvoIssue, estimate.currency)}`,
      ...changedCosts.map(({ category }) => `${t('Hypothetical', 'Simulado')} ${categoryLabels[category]}: ${formatMoney(amountValue(hypothetical.categories[category][shareBasis]), estimate.currency)} ${t('per', 'por')} ${periodLabel(shareBasis)}.`),
      t('This hypothetical is not a prediction of quality, realized savings, or ROI.', 'Esta simulación no predice calidad, ahorros realizados ni ROI.'),
    ] : []),
  ].join('\n') : null;
  const scorecard: ScorecardData | null = canShare && shareTotal !== null ? {
    currency: estimate.currency, provenance, basis: shareBasis,
    taskCost, monthlyCost, total: shareTotal, cvo,
    cvoIssue,
    workItems: tasks, acceptedOutcomes: accepted,
    acceptanceSource: acceptance.basis, acceptancePercent: acceptance.percent,
    pricingAssumptions: priceNotes,
    costs: Object.fromEntries(categoryIds.map(id => [id, shareValues[id]!])) as ScorecardData['costs'],
    excluded: Object.fromEntries(categoryIds.map(id => [id, estimate.categories[id].excluded])) as ScorecardData['excluded'],
    manualBaseline: evaluation.manualBaseline,
    comparison: hypothetical !== null && hypotheticalShareTotal !== null && hypotheticalShareValues !== null ? {
      label: comparisonLabel, acceptedOutcomes: hypotheticalAccepted,
      acceptanceSource: hypothetical.acceptance.basis, acceptancePercent: hypothetical.acceptance.percent,
      total: hypotheticalShareTotal, cvo: hypotheticalCvo, cvoIssue: hypotheticalCvoIssue,
      costs: Object.fromEntries(categoryIds.map(id => [id, hypotheticalShareValues[id]!])) as ScorecardData['costs'],
    } : null,
  } : null;
  const invalid = selectedTotal.kind === 'invalid' || subtotal.kind === 'invalid' || acceptance.kind === 'invalid';
  const rangeError = [selectedTotal, subtotal, evaluation.costPerAcceptedTask, ...categoryIds.map(id => evaluation.categories[id][mode])]
    .find(isRangeError);
  const rangeMessage = rangeError ? cvoIssueMessage('range') : undefined;
  const allocationNeeded = (tasks === null || tasks === 0) && categoryIds.some(id => {
    const monthly = evaluation.categories[id].monthPart;
    return monthly.kind === 'complete' && monthly.value.gt(0);
  });
  const complete = !invalid && cvo !== null && total !== null;
  const status = invalid ? t('Check your inputs', 'Revisá los datos ingresados') : complete ? t('Complete estimate', 'Estimación completa') : t('Incomplete estimate', 'Estimación incompleta');
  const hint = rangeMessage ? '' : zeroAcceptance ? t('No accepted tasks; cost per accepted task is undefined.', 'No hay tareas aceptadas; el costo por tarea aceptada no está definido.')
    : cvo !== null ? t('per accepted task', 'por tarea aceptada')
      : invalid ? t('Correct the highlighted inputs to calculate.', 'Corregí los datos marcados para calcular.')
        : allocationNeeded ? t('Enter a positive task count in Monthly to allocate monthly costs.', 'Ingresá una cantidad positiva de tareas en Mensual para distribuir los costos mensuales.')
          : t('Complete the included costs and acceptance to calculate.', 'Completá los costos incluidos y la aceptación para calcular.');
  const target = activeScenario === 'human-work-down-20' ? 'humanWork' : 'aiModelUsage';
  const hypotheticalValues = hypothetical === null ? null : costsForBasis(hypothetical, mode);
  const difference = hypotheticalCvo === null || cvo === null ? null : hypotheticalCvo.minus(cvo);
  const snapshotKey = `${mode}:${snapshot}`;

  return <section className={whatIfOpen || copyFallbackOpen ? 'results-panel results-panel-expanded' : 'results-panel'} aria-labelledby="results-title" role="region" aria-live="polite">
    <h2 className="visually-hidden" id="results-title">{t('Results', 'Resultados')}</h2>
    {complete ? <p className="visually-hidden">{status}</p> : <div className="result-status">{status}</div>}
    {rangeMessage && <p className="result-error" role="alert">{rangeMessage}</p>}
    <div className={cvo === null ? 'primary-result result-unavailable' : 'primary-result'}>
      <h3>{t('Cost per accepted task', 'Costo por tarea aceptada')}</h3>
      <output aria-label={t('Cost per accepted task', 'Costo por tarea aceptada')}>{formatMoney(cvo, estimate.currency)}</output>
      <p>{hint}</p>
    </div>
    <div className="result-facts">
      <div className="result-fact"><span>{total === null ? t('Known subtotal', 'Subtotal conocido') : mode === 'task' ? t('Cost per task', 'Costo por tarea') : t('Monthly cost', 'Costo mensual')}</span>
        <output aria-label={total === null ? t('Known subtotal', 'Subtotal conocido') : mode === 'task' ? t('Cost per task', 'Costo por tarea') : t('Monthly cost', 'Costo mensual')}>{formatMoney(total === null ? amountValue(subtotal) : total, estimate.currency)}</output></div>
      <div className="result-fact"><span>{mode === 'task' ? t('Acceptance', 'Aceptación') : acceptance.basis === 'rate' ? t('Expected accepted tasks', 'Tareas aceptadas esperadas') : t('Accepted tasks', 'Tareas aceptadas')}</span>
        <output aria-label={mode === 'task' ? t('Acceptance', 'Aceptación') : acceptance.basis === 'rate' ? t('Expected accepted tasks', 'Tareas aceptadas esperadas') : t('Accepted tasks', 'Tareas aceptadas')}>{mode === 'task' ? percentage(acceptance.percent) : accepted === null ? '—' : displayNumber(accepted)}</output></div>
    </div>
    {evaluation.manualBaseline !== null && <div className="baseline-result"><span>{t('Manual comparison', 'Comparación manual')}</span><output aria-label={t('Manual labor baseline per accepted task', 'Costo manual por tarea aceptada')}>{formatMoney(evaluation.manualBaseline.cost, estimate.currency)}</output><p>{displayNumber(evaluation.manualBaseline.hours)} {t('hours', 'horas')} × {formatMoney(evaluation.manualBaseline.hourlyRate, estimate.currency)}/{t('hour', 'hora')} · {t('per accepted task', 'por tarea aceptada')}</p></div>}
    <section className="cost-mix" role="group" aria-label={t('Where the cost goes', 'Distribución del costo')}><h3 className="visually-hidden">{t('Where the cost goes', 'Distribución del costo')}</h3>
      {mix === null ? <p className="cost-mix-unavailable">{t('Complete all cost entries to see the mix.', 'Completá todos los costos para ver la distribución.')}</p> : <>
        <p className="cost-mix-driver">{mix.driver}</p>
        <div className="cost-mix-bar" aria-hidden="true">{mix.groups.map((entry, index) => <span key={entry.label} className={`cost-mix-segment cost-mix-segment-${index + 1}`} style={{ width: `${entry.share ?? 0}%` }} />)}</div>
        <ul className="cost-mix-list">{mix.groups.map(entry => <li key={entry.label}><span>{entry.label}</span><output aria-label={`${entry.label} ${t('share', 'participación')}`}>{percentage(entry.share)}</output></li>)}</ul>
      </>}
    </section>
    {(showWhatIf || snapshot !== null) && <div className={`result-actions${whatIfOpen || copyFallbackOpen ? ' result-actions-expanded' : ''}${!showWhatIf ? ' result-actions-copy-only' : ''}`}>
      {showWhatIf && <details className="disclosure what-if" open={whatIfOpen}>
        <summary onClick={event => { event.preventDefault(); setWhatIfOpen(!whatIfOpen); if (whatIfOpen) setWhatIfScenario('original'); }}>{t('What if?', 'Simular cambios')}</summary>
        <div className="what-if-content">
          <fieldset className="what-if-settings" disabled={!canWhatIf}>
            <div className="what-if-options" role="group" aria-label={t('Compare cost scenarios', 'Comparar escenarios de costos')}>
              <button type="button" aria-pressed={activeScenario === 'original'} onClick={() => setWhatIfScenario('original')}>{'Original'}</button>
              <button type="button" aria-pressed={activeScenario === 'model-half'} onClick={() => setWhatIfScenario('model-half')}>{t('Model cost −50%', 'Costo del modelo −50%')}</button>
              <button type="button" aria-pressed={activeScenario === 'human-work-down-20'} onClick={() => setWhatIfScenario('human-work-down-20')}>{t('Human work −20%', 'Trabajo humano −20%')}</button>
              <button type="button" aria-pressed={activeScenario === 'model-free'} onClick={() => setWhatIfScenario('model-free')}>{t('Make the model free', 'Dejar el modelo sin costo')}</button>
              <button type="button" aria-pressed={custom !== null} onClick={chooseCustom}>{t('Custom comparison', 'Comparación personalizada')}</button>
            </div>
            {custom && <NumericEditContext value={{ update: updateComparisonAcceptance, finish: finishComparisonAcceptance }}><div className="what-if-controls">
              {comparisonCostFields.map(({ field, label }) => <div className="what-if-control" key={field}>
                <NumericField id={`what-if-${field}`} label={`${label} (%)`} value={custom[field].value} invalid={custom[field].invalid}
                  min={-100} max={100}
                  onChange={value => setWhatIfScenario({ ...custom, [field]: numericDraft(value) })}
                  onInvalidInput={() => setWhatIfScenario({ ...custom, [field]: { ...custom[field], invalid: true } })}
                  onBlur={() => {}}
                  error={costChangeValue(custom[field]) === null ? t('Enter a change from −100% to +100%.', 'Ingresá un cambio entre −100% y +100%.') : undefined} />
                <input type="range" aria-label={label} min="-100" max="100" step="any" value={costChangeValue(custom[field])?.toString() ?? '0'} onChange={event => setWhatIfScenario({ ...custom, [field]: numericDraft(event.currentTarget.value) })} />
              </div>)}
              <div className="what-if-control">
                <NumericField id="what-if-acceptance" label={hypotheticalAcceptanceLabel} value={acceptanceDraft!.value} displayValue={acceptanceDisplay!}
                  invalid={acceptanceDraft!.invalid} max={hypotheticalUsesCount ? tasks! : 100} step={hypotheticalUsesCount ? '1' : 'any'}
                  editingContext={hypotheticalUsesCount ? 'counts' : 'rate'} retainedContext={custom.acceptance.basis}
                  onChange={value => changeAcceptance(numericDraft(value))}
                  onInvalidInput={() => changeAcceptance({ ...numericDraft(), invalid: true })}
                  onBlur={() => {}} error={acceptanceError} />
                <input type="range" aria-label={hypotheticalAcceptanceLabel} min="0" max={hypotheticalUsesCount ? tasks! : 100} step={hypotheticalUsesCount ? '1' : 'any'} value={scenarioAcceptance?.kind === 'complete' ? hypotheticalAcceptanceValue! : 0} onChange={event => changeAcceptance(numericDraft(event.currentTarget.value))} />
              </div>
              {mode === 'month' && custom.acceptance.basis === 'rate' && hypotheticalAccepted !== null && <p className="what-if-expected-count">{t('Expected accepted tasks/month', 'Tareas aceptadas esperadas por mes')}: {displayNumber(hypotheticalAccepted)} ({t('calculated from the rate', 'calculadas según la tasa')}).</p>}
            </div></NumericEditContext>}
          </fieldset>
          {!canWhatIf && <p className="what-if-change">{t('Comparison paused until cost per accepted task is available.', 'La comparación está pausada hasta que haya un costo por tarea aceptada.')}</p>}
          {canWhatIf && custom && hypothetical === null && <p className="what-if-change">{t('Complete the comparison inputs to see the hypothetical result.', 'Completá los datos de la comparación para ver el resultado simulado.')}</p>}
          {hypothetical && <div className="what-if-result" aria-live="polite">
            <p className="what-if-change">{categoryLabels[target]}: {formatMoney(values[target], estimate.currency)} → {formatMoney(hypotheticalValues?.[target] ?? null, estimate.currency)}{custom && ` · ${t('Acceptance', 'Aceptación')}: ${percentage(acceptance.percent)} → ${percentage(hypothetical.acceptance.percent)}`}</p>
            {changedCosts.filter(({ category }) => category !== target).map(({ category }) => <p className="what-if-change" key={category}>{categoryLabels[category]}: {formatMoney(values[category], estimate.currency)} → {formatMoney(amountValue(hypothetical.categories[category][mode]), estimate.currency)}</p>)}
            <div className="what-if-value what-if-cvo"><span>{t('Hypothetical cost per accepted task', 'Costo simulado por tarea aceptada')}</span><output aria-label={t('Hypothetical cost per accepted task', 'Costo simulado por tarea aceptada')}>{formatMoney(hypotheticalCvo, estimate.currency)}</output></div>
            <div className="what-if-value"><span>{mode === 'task' ? t('Cost per task', 'Costo por tarea') : t('Monthly cost', 'Costo mensual')}</span><output aria-label={mode === 'task' ? t('Hypothetical cost per task', 'Costo simulado por tarea') : t('Hypothetical monthly cost', 'Costo mensual simulado')}>{formatMoney(hypotheticalTotal, estimate.currency)}</output></div>
            <p className={hypotheticalCvoIssue === 'range' ? 'what-if-difference result-error' : 'what-if-difference'} role={hypotheticalCvoIssue === 'range' ? 'alert' : undefined}>{hypotheticalCvoIssue === 'range'
              ? cvoIssueMessage(hypotheticalCvoIssue)
              : hypotheticalCvo === null ? t('Cost per accepted task is undefined with no accepted tasks.', 'El costo por tarea aceptada no está definido porque no hay tareas aceptadas.')
                : `${t('Cost per accepted task', 'Costo por tarea aceptada')}: ${formatMoney(cvo, estimate.currency)} → ${formatMoney(hypotheticalCvo, estimate.currency)} (${formatMoney(difference, estimate.currency)} ${t('vs. original', 'frente al original')})`}</p>
            <p className="what-if-qualification">{assumption}</p>
            <p className="result-note">{t('This is a hypothetical comparison, not a prediction of quality, realized savings, or ROI.', 'Esta comparación simulada no predice calidad, ahorros realizados ni ROI.')}</p>
          </div>}
        </div>
      </details>}
      {snapshot !== null && <div className="result-export-actions" key={snapshotKey}>
        <CopyEstimate snapshot={snapshot} onFallbackChange={setCopyFallbackOpen} />
        {/* The PNG's numeric cost mix can change even when the clipboard text looks identical. */}
        {scorecard !== null && <DownloadScorecard key={JSON.stringify(scorecard)} estimate={scorecard} />}
      </div>}
    </div>}
  </section>;
}
