import {
  calculatedAmount,
  rangeAmount,
  Decimal,
} from './calculations';
import type { AmountResult, NumericDraft, PeriodicInput } from './estimate';
import { t } from './i18n';
import {
  createAwsDraft,
  createAwsUsage,
  readAwsNumber,
  readAwsUsage,
  type AwsCharge,
  type AwsPrice,
  type AwsQuote,
} from './awsPricing';

export type GuardrailsApi = 'configured' | 'inline';
export type GuardrailsDirection = 'input' | 'output';
export type GuardrailsTextMethod = 'characters' | 'measured';

export type GuardrailSafeguard =
  | 'contentFiltering'
  | 'promptAttack'
  | 'deniedTopics'
  | 'sensitiveInformation'
  | 'contextualGrounding'
  | 'automatedReasoning'
  | 'imageFiltering';

export type GuardrailsMeasuredSafeguard = Exclude<GuardrailSafeguard, 'imageFiltering'>;

export type GuardrailsEntry = {
  service: 'guardrails';
  api: GuardrailsApi;
  direction: GuardrailsDirection;
  safeguards: GuardrailSafeguard[];
  textMethod: GuardrailsTextMethod;
  checks: PeriodicInput;
  charactersPerCheck: NumericDraft;
  sourceCharactersPerCheck: NumericDraft;
  queryCharactersPerCheck: NumericDraft;
  responseCharactersPerCheck: NumericDraft;
  reasoningCharactersPerCheck: NumericDraft;
  reasoningPoliciesPerCheck: NumericDraft;
  images: PeriodicInput;
  measuredUnits: Record<GuardrailsMeasuredSafeguard, PeriodicInput>;
};

const textPrices = {
  configured: {
    contentFiltering: { label: t('Content filtering', 'Filtrado de contenido'), rate: 0.15, per: 1000, unit: t('text units', 'unidades de texto') },
    deniedTopics: { label: t('Denied topics', 'Temas denegados'), rate: 0.15, per: 1000, unit: t('text units', 'unidades de texto') },
    sensitiveInformation: { label: t('Sensitive information', 'Información sensible'), rate: 0.1, per: 1000, unit: t('text units', 'unidades de texto') },
    contextualGrounding: { label: t('Contextual grounding', 'Fundamentación contextual'), rate: 0.1, per: 1000, unit: t('text units', 'unidades de texto') },
    automatedReasoning: { label: t('Automated Reasoning', 'Razonamiento automatizado'), rate: 0.17, per: 1000, unit: t('policy-weighted text units', 'unidades de texto ponderadas por política') },
  },
  inline: {
    contentFiltering: { label: t('Content filtering', 'Filtrado de contenido'), rate: 0.07, per: 1000, unit: t('text units', 'unidades de texto') },
    promptAttack: { label: t('Prompt attack', 'Ataque de prompt'), rate: 0.08, per: 1000, unit: t('text units', 'unidades de texto') },
    sensitiveInformation: { label: t('Sensitive information', 'Información sensible'), rate: 0.1, per: 1000, unit: t('text units', 'unidades de texto') },
  },
} as const;

const textPricesByApi: Record<GuardrailsApi, Partial<Record<GuardrailsMeasuredSafeguard, AwsPrice>>> = {
  configured: textPrices.configured,
  inline: textPrices.inline,
};

const imagePrice = { label: t('Image filtering', 'Filtrado de imágenes'), rate: 0.00075, per: 1, unit: t('image', 'imagen') } as const;

const measuredFields: Record<GuardrailsMeasuredSafeguard, string> = {
  contentFiltering: 'contentFilteringUnits',
  promptAttack: 'promptAttackUnits',
  deniedTopics: 'deniedTopicsUnits',
  sensitiveInformation: 'sensitiveInformationUnits',
  contextualGrounding: 'contextualGroundingUnits',
  automatedReasoning: 'automatedReasoningUnits',
};

const measuredFieldLabels: Record<GuardrailsMeasuredSafeguard, string> = {
  contentFiltering: t('Content filtering text units', 'Unidades de texto de filtrado de contenido'),
  promptAttack: t('Prompt attack text units', 'Unidades de texto de ataque de prompt'),
  deniedTopics: t('Denied topics text units', 'Unidades de texto de temas denegados'),
  sensitiveInformation: t('Sensitive information text units', 'Unidades de texto de información sensible'),
  contextualGrounding: t('Contextual grounding text units', 'Unidades de texto de fundamentación contextual'),
  automatedReasoning: t('Automated Reasoning policy text units', 'Unidades de texto de política de razonamiento automatizado'),
};

export function createGuardrailsEntry(): GuardrailsEntry {
  return {
    service: 'guardrails',
    api: 'configured',
    direction: 'input',
    safeguards: [],
    textMethod: 'characters',
    checks: createAwsUsage('task'),
    charactersPerCheck: createAwsDraft(),
    sourceCharactersPerCheck: createAwsDraft(),
    queryCharactersPerCheck: createAwsDraft(),
    responseCharactersPerCheck: createAwsDraft(),
    reasoningCharactersPerCheck: createAwsDraft(),
    reasoningPoliciesPerCheck: createAwsDraft(),
    images: createAwsUsage('task'),
    measuredUnits: {
      contentFiltering: createAwsUsage('task'),
      promptAttack: createAwsUsage('task'),
      deniedTopics: createAwsUsage('task'),
      sensitiveInformation: createAwsUsage('task'),
      contextualGrounding: createAwsUsage('task'),
      automatedReasoning: createAwsUsage('task'),
    },
  };
}

export function guardrailsQuote(entry: GuardrailsEntry): AwsQuote {
  const errors: Record<string, string> = {};
  const charges: AwsCharge[] = [];
  const activeSafeguards = activeGuardrails(entry);
  const textSafeguards = activeSafeguards.filter(isTextSafeguard);

  if (entry.textMethod === 'measured') {
    for (const safeguard of textSafeguards) {
      const field = measuredFields[safeguard];
      charges.push({
        price: textPrice(entry.api, safeguard),
        quantity: readAwsUsage(entry.measuredUnits[safeguard], field, errors, true),
        period: entry.measuredUnits[safeguard].period,
      });
    }
  } else if (textSafeguards.length > 0) {
    const checks = readAwsUsage(entry.checks, 'checks', errors, true);
    const checkPeriod = entry.checks.period;
    for (const safeguard of textSafeguards) {
      const unitsPerCheck = safeguard === 'contextualGrounding'
        ? groundingUnitsPerCheck(entry, errors)
        : safeguard === 'automatedReasoning'
          ? reasoningUnitsPerCheck(entry, errors)
          : textUnitsPerCheck(entry.charactersPerCheck, 'charactersPerCheck', errors);
      const units = multiplyAmounts(checks, unitsPerCheck);
      charges.push({ price: textPrice(entry.api, safeguard), quantity: units, period: checkPeriod });
    }
  }

  if (activeSafeguards.includes('imageFiltering')) {
    charges.push({
      price: imagePrice,
      quantity: readAwsUsage(entry.images, 'images', errors, true),
      period: entry.images.period,
    });
  }

  const quote: AwsQuote = {
    charges,
    errors,
    variant: [
      entry.api === 'configured' ? t('Configured Guardrails', 'Guardrails configurados') : 'InvokeGuardrailChecks',
      entry.direction === 'input' ? t('Input', 'Entrada') : t('Output', 'Salida'),
      ...(textSafeguards.length > 0 ? [entry.textMethod === 'characters' ? t('characters per check', 'caracteres por comprobación') : t('measured units', 'unidades medidas')] : []),
    ].join(' · '),
    details: pricingGuidance(entry, activeSafeguards),
  };
  return quote;
}

export function activeGuardrails(entry: GuardrailsEntry): GuardrailSafeguard[] {
  const allowed = entry.api === 'inline'
    ? new Set<GuardrailSafeguard>(['contentFiltering', 'promptAttack', 'sensitiveInformation'])
    : new Set<GuardrailSafeguard>([
      'contentFiltering', 'deniedTopics', 'sensitiveInformation', 'contextualGrounding',
      'automatedReasoning', 'imageFiltering',
    ]);
  return entry.safeguards.filter(safeguard => allowed.has(safeguard)
    && (entry.direction === 'output' || (safeguard !== 'contextualGrounding' && safeguard !== 'automatedReasoning')));
}

function isTextSafeguard(safeguard: GuardrailSafeguard): safeguard is GuardrailsMeasuredSafeguard {
  return safeguard !== 'imageFiltering';
}

function textPrice(api: GuardrailsApi, safeguard: GuardrailsMeasuredSafeguard): AwsPrice {
  // activeGuardrails filters API-inapplicable checks before this lookup.
  return textPricesByApi[api][safeguard]!;
}

function textUnitsPerCheck(draft: NumericDraft, field: string, errors: Record<string, string>): AmountResult {
  const characters = readAwsNumber(draft, field, true, errors);
  if (characters.kind !== 'complete') return characters;
  return { kind: 'complete', value: characters.value.div(1000).ceil() };
}

function groundingUnitsPerCheck(entry: GuardrailsEntry, errors: Record<string, string>): AmountResult {
  const source = readAwsNumber(entry.sourceCharactersPerCheck, 'sourceCharactersPerCheck', true, errors);
  const query = readAwsNumber(entry.queryCharactersPerCheck, 'queryCharactersPerCheck', true, errors);
  const response = readAwsNumber(entry.responseCharactersPerCheck, 'responseCharactersPerCheck', true, errors);
  return roundedCombinedUnits([source, query, response], errors, 'sourceCharactersPerCheck');
}

function reasoningUnitsPerCheck(entry: GuardrailsEntry, errors: Record<string, string>): AmountResult {
  const characterUnits = textUnitsPerCheck(entry.reasoningCharactersPerCheck, 'reasoningCharactersPerCheck', errors);
  const policies = readAwsNumber(entry.reasoningPoliciesPerCheck, 'reasoningPoliciesPerCheck', true, errors);
  if (policies.kind === 'complete' && (policies.value.lt(1) || policies.value.gt(2))) {
    const message = t('Enter 1 or 2 policies per check.', 'Ingresá 1 o 2 políticas por comprobación.');
    errors.reasoningPoliciesPerCheck = message;
    return { kind: 'invalid', message };
  }
  return multiplyAmounts(characterUnits, policies);
}

function roundedCombinedUnits(values: AmountResult[], errors: Record<string, string>, field: string): AmountResult {
  const invalid = values.find(value => value.kind === 'invalid');
  if (invalid) return invalid;
  if (!values.every(value => value.kind === 'complete')) return { kind: 'unknown' };
  const total = Decimal.sum(...values.map(value => value.value));
  if (total.gt(Number.MAX_SAFE_INTEGER)) {
    errors[field] = rangeAmount.message;
    return rangeAmount;
  }
  return { kind: 'complete', value: total.div(1000).ceil() };
}

function multiplyAmounts(left: AmountResult, right: AmountResult): AmountResult {
  if (left.kind === 'invalid') return left;
  if (right.kind === 'invalid') return right;
  if (left.kind === 'unknown' || right.kind === 'unknown') return { kind: 'unknown' };
  return calculatedAmount(left.value.times(right.value));
}

function pricingGuidance(entry: GuardrailsEntry, active: GuardrailSafeguard[]): string[] {
  const guidance: string[] = [];
  if (entry.api === 'configured') {
    guidance.push(t('Word and regex filters are free.', 'Los filtros de palabras y expresiones regulares son gratuitos.'));
    if (active.includes('contentFiltering')) guidance.push(t('Configured content filtering includes prompt attack.', 'El filtrado de contenido configurado incluye el ataque de prompt.'));
    if (active.length > 0) guidance.push(t('Classic and Standard safeguard tiers use the same listed rates.', 'Los niveles de protección Classic y Standard usan las mismas tarifas publicadas.'));
  } else if (active.includes('promptAttack')) {
    guidance.push(t('InvokeGuardrailChecks prices Prompt attack at $0.08 per 1,000 text units.', 'InvokeGuardrailChecks cobra el ataque de prompt a US$0,08 por 1.000 unidades de texto.'));
  }
  if (active.some(isTextSafeguard)) guidance.push(t('Input and output checks are separate. Guardrails prices cover checks, not model inference.', 'Las comprobaciones de entrada y salida son independientes. Los precios de Guardrails cubren las comprobaciones, no la inferencia del modelo.'));
  if (entry.textMethod === 'characters' && active.some(isTextSafeguard)) {
    guidance.push(t('Use measured units when check sizes vary. Character estimates round each repeated check up to 1,000-character units.', 'Usá unidades medidas cuando varíe el tamaño de las comprobaciones. Las estimaciones por caracteres redondean cada comprobación repetida a unidades de 1.000 caracteres.'));
  }
  if (active.includes('contextualGrounding')) {
    guidance.push(t('Grounding rounds source, query, and response characters together for each check.', 'La fundamentación redondea juntos los caracteres de origen, consulta y respuesta en cada comprobación.'));
  }
  if (active.includes('automatedReasoning')) {
    guidance.push(entry.textMethod === 'measured'
      ? t('Measured Automated Reasoning units already include policy counts.', 'Las unidades medidas de razonamiento automatizado ya incluyen la cantidad de políticas.')
      : t('Automated Reasoning multiplies rounded text units by policies per check.', 'El razonamiento automatizado multiplica las unidades de texto redondeadas por las políticas de cada comprobación.'));
  }
  if (entry.api === 'inline' && entry.textMethod === 'measured' && active.some(isTextSafeguard)) {
    guidance.push(t('Enter a combined inline call once. Each safeguard has its own measured text units.', 'Ingresá una sola llamada inline combinada. Cada protección tiene sus propias unidades de texto medidas.'));
  }
  return guidance;
}

export const guardrailsMeasuredField = measuredFields;
export const guardrailsMeasuredFieldLabel = measuredFieldLabels;
