import { Decimal, isSupportedAmount, parseDecimal } from './calculations';
import {
  categoryIds, categoryLabels, evaluateEstimate,
  type AcceptanceInput, type AmountResult, type CategoryId,
  type Estimate, type EstimateEvaluation, type NumericDraft, type Period,
} from './estimate';
import { locale, t } from './i18n';

export type CostValues = Record<CategoryId, Decimal | null>;
export const costMixGroups: readonly { label: string; categories: readonly CategoryId[] }[] = [
  { label: t('Human work and corrections', 'Trabajo humano y correcciones'), categories: ['humanWork', 'correctionsFallback'] },
  { label: t('AI model usage', 'Uso de modelos de IA'), categories: ['aiModelUsage'] },
  { label: t('Other operating costs', 'Otros costos operativos'), categories: ['findingInformation', 'infrastructure', 'automatedChecks', 'downstreamConsequences', 'additionalCosts'] },
];

export function amountValue(result: AmountResult): Decimal | null {
  return result.kind === 'complete' ? result.value : null;
}

export function costsForBasis(evaluation: EstimateEvaluation, basis: Period): CostValues {
  return Object.fromEntries(categoryIds.map(id => [id, amountValue(evaluation.categories[id][basis])])) as CostValues;
}

export type CostMix = {
  groups: { label: string; amount: Decimal; share: number | null }[];
  driver: string;
};

function hasCompleteCosts(values: CostValues): values is Record<CategoryId, Decimal> {
  return categoryIds.every(id => values[id] !== null && isSupportedAmount(values[id]!) && values[id]!.gte(0));
}

export function buildCostMix(values: CostValues, total: Decimal | null): CostMix | null {
  if (total === null || !isSupportedAmount(total) || total.lt(0) || !hasCompleteCosts(values)) return null;
  const groups = costMixGroups.map(group => {
    const amount = Decimal.sum(...group.categories.map(id => values[id]));
    return { label: group.label, amount, share: total.gt(0) ? amount.times(100).div(total).toNumber() : null };
  });
  if (groups.some(group => !isSupportedAmount(group.amount) || (group.share !== null && !Number.isFinite(group.share)))) return null;
  const largest = Decimal.max(...categoryIds.map(id => values[id]));
  if (total.isZero() || largest.isZero()) {
    return { groups, driver: t('No positive costs contribute to this estimate.', 'No hay costos positivos en esta estimación.') };
  }
  const leaders = categoryIds.filter(id => values[id].eq(largest));
  const percentage = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(largest.times(100).div(total).toNumber());
  if (leaders.length === 1) {
    return {
      groups,
      driver: t(
        `The largest cost category is ${categoryLabels[leaders[0]!]}, at ${percentage}% of this estimate.`,
        `La categoría de mayor costo es ${categoryLabels[leaders[0]!]}, con ${percentage}% de esta estimación.`,
      ),
    };
  }
  const names = leaders.map(id => categoryLabels[id]);
  const joined = names.length === 2
    ? t(`${names[0]} and ${names[1]}`, `${names[0]} y ${names[1]}`)
    : t(
      `${names.slice(0, -1).join(', ')}, and ${names[names.length - 1]}`,
      `${names.slice(0, -1).join(', ')} y ${names[names.length - 1]}`,
    );
  return {
    groups,
    driver: t(
      `The largest cost categories tie at ${percentage}% of this estimate: ${joined}.`,
      `Las categorías de mayor costo empatan con ${percentage}% de esta estimación: ${joined}.`,
    ),
  };
}

export type WhatIfScenario = 'model-half' | 'model-free' | 'human-work-down-20' | {
  kind: 'price-acceptance';
  modelChangePercent: NumericDraft;
  humanWorkChangePercent: NumericDraft;
  correctionChangePercent: NumericDraft;
  acceptance: AcceptanceInput;
  tasksAtStart: number | null;
};

export const comparisonCostFields = [
  { field: 'modelChangePercent', category: 'aiModelUsage', label: t('Model cost change', 'Cambio en el costo del modelo') },
  { field: 'humanWorkChangePercent', category: 'humanWork', label: t('Human work change', 'Cambio en el trabajo humano') },
  { field: 'correctionChangePercent', category: 'correctionsFallback', label: t('Correction cost change', 'Cambio en el costo de correcciones') },
] as const;

export function costChangeValue(draft: NumericDraft): Decimal | null {
  const parsed = parseDecimal(draft.value);
  return draft.invalid || !('value' in parsed) || parsed.value.abs().gt(100) ? null : parsed.value;
}

export function calculateWhatIf(
  estimate: Estimate,
  actual: EstimateEvaluation,
  scenario: WhatIfScenario,
): EstimateEvaluation | null {
  if (actual.costPerAcceptedTask.kind !== 'complete') return null;
  const custom = typeof scenario === 'object' ? scenario : null;
  const factors: Partial<Record<CategoryId, Decimal | number>> = {};
  if (custom) {
    for (const { field, category } of comparisonCostFields) {
      const change = costChangeValue(custom[field]);
      if (change === null) return null;
      factors[category] = change.plus(100).div(100);
    }
  } else {
    factors[scenario === 'human-work-down-20' ? 'humanWork' : 'aiModelUsage'] = scenario === 'human-work-down-20' ? 0.8 : scenario === 'model-free' ? 0 : 0.5;
  }
  for (const id of categoryIds) {
    const source = actual.categories[id];
    if (source.taskPart.kind !== 'complete' || source.monthPart.kind !== 'complete') return null;
  }
  const hypothetical = evaluateEstimate(custom ? { ...estimate, acceptance: custom.acceptance } : estimate, factors);
  return hypothetical.acceptance.kind === 'complete' ? hypothetical : null;
}
