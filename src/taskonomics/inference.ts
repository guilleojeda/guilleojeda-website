import {
  addCalculationAmounts,
  completeCalculationAmount,
  Decimal,
  isRangeError,
  rangeAmount,
  isSupportedAmount,
  parseCount,
  parseNonnegative,
  projectUnitAmount,
  type CalculationAmount,
  type DraftNumber,
  type PeriodicCalculation,
} from './calculations';
import {
  bedrockRate,
  bedrockScope,
  tokensPerBedrockRate,
  type BedrockModel,
  type BedrockOption,
  type CacheWriteDuration,
  type ModelMeter,
  type ModelUsage,
  type TokenMeter,
} from './bedrockPrices';
import { locale, t } from './i18n';

export type InferenceField =
  | 'callsPerItem'
  | 'totalCalls'
  | 'inputAverage'
  | 'inputTotal'
  | 'inputPrice'
  | 'outputAverage'
  | 'outputTotal'
  | 'outputPrice'
  | 'cacheReadAverage'
  | 'cacheReadTotal'
  | 'cacheReadPrice'
  | 'cacheWriteAverage'
  | 'cacheWriteTotal'
  | 'cacheWritePrice'
  | 'searchUnits'
  | 'searchUnitPrice';

export type TokenKind = TokenMeter;
export type BillingUnit = 1 | 1000 | 1000000;
type Period = 'task' | 'month';

export type InferencePricing =
  | { kind: 'other'; usage: ModelUsage }
  | { kind: 'bedrock'; model: BedrockModel; option: BedrockOption };

export type NumericDraft = {
  value: string;
  invalid: boolean;
  touched: boolean;
};

export type InferenceEntry = {
  id: number;
  pricing: InferencePricing;
  quantityMode: 'average' | 'measured';
  callMode: 'per-item' | 'total';
  /** Each measured total keeps its own authored task/month basis while inactive. */
  quantityPeriods: Record<TokenKind, Period>;
  searchPeriod: Period;
  fields: Record<InferenceField, NumericDraft>;
  /** Unit attached to each stored price value; changing the selector alone never changes it. */
  priceUnits: Record<TokenKind, BillingUnit>;
  /** Unit currently shown by the corresponding price selector. */
  units: Record<TokenKind, BillingUnit>;
  cacheReadEnabled: boolean;
  cacheWriteEnabled: boolean;
  cacheWriteDuration: CacheWriteDuration;
};

export type InferenceCalculation = PeriodicCalculation<Partial<Record<InferenceField, string>>> & {
  hasMonthlySource: boolean;
};

type Parser = 'count' | 'nonnegative';
type PriceField = `${TokenKind}Price` | 'searchUnitPrice';
type PricingIssue = { kind: 'currency' | 'duration' | 'cache' | 'prompt-band'; message: string };

const countError = t('Enter a nonnegative whole number within the supported range.', 'Ingresá un número entero no negativo dentro del rango admitido.');
const numberError = t('Enter a nonnegative finite number.', 'Ingresá un número finito no negativo.');

function blankDraft(value = ''): NumericDraft {
  return { value, invalid: false, touched: false };
}

export function createInferenceEntry(id: number, example = false): InferenceEntry {
  const quantityPeriod = example ? 'month' : 'task';
  const fields: Record<InferenceField, NumericDraft> = {
    callsPerItem: blankDraft(),
    totalCalls: blankDraft(),
    inputAverage: blankDraft(),
    inputTotal: blankDraft(),
    inputPrice: blankDraft(),
    outputAverage: blankDraft(),
    outputTotal: blankDraft(),
    outputPrice: blankDraft(),
    cacheReadAverage: blankDraft(),
    cacheReadTotal: blankDraft(),
    cacheReadPrice: blankDraft(),
    cacheWriteAverage: blankDraft(),
    cacheWriteTotal: blankDraft(),
    cacheWritePrice: blankDraft(),
    searchUnits: blankDraft(),
    searchUnitPrice: blankDraft(),
  };

  if (example) {
    fields.callsPerItem.value = '25';
    fields.totalCalls.value = '2500';
    fields.inputAverage.value = '20000';
    fields.inputTotal.value = '50000000';
    fields.inputPrice.value = '2';
    fields.outputAverage.value = '5000';
    fields.outputTotal.value = '12500000';
    fields.outputPrice.value = '8';
  }

  return {
    id,
    pricing: { kind: 'other', usage: 'generation' },
    quantityMode: 'average',
    callMode: 'per-item',
    quantityPeriods: {
      input: quantityPeriod,
      output: quantityPeriod,
      cacheRead: quantityPeriod,
      cacheWrite: quantityPeriod,
    },
    searchPeriod: 'task',
    fields,
    priceUnits: { input: 1000000, output: 1000000, cacheRead: 1000000, cacheWrite: 1000000 },
    units: { input: 1000000, output: 1000000, cacheRead: 1000000, cacheWrite: 1000000 },
    cacheReadEnabled: false,
    cacheWriteEnabled: false,
    cacheWriteDuration: '5m',
  };
}

export function inferenceUsage(entry: InferenceEntry): ModelUsage {
  return entry.pricing.kind === 'bedrock' ? entry.pricing.model.usage : entry.pricing.usage;
}

export function activeInferenceMeters(entry: InferenceEntry): ModelMeter[] {
  const usage = inferenceUsage(entry);
  if (usage === 'reranking') return ['search'];
  if (usage === 'embedding') return ['input'];

  const meters: ModelMeter[] = ['input', 'output'];
  if (entry.cacheReadEnabled) meters.push('cacheRead');
  if (entry.cacheWriteEnabled) meters.push('cacheWrite');
  return meters;
}

export function inferencePriceField(meter: ModelMeter): PriceField {
  return meter === 'search' ? 'searchUnitPrice' : `${meter}Price`;
}

export function inferencePricingIssue(entry: InferenceEntry, currency: string): PricingIssue | undefined {
  if (entry.pricing.kind === 'other') return undefined;
  const { option, model } = entry.pricing;
  if (currency !== bedrockScope.currency) {
    return { kind: 'currency', message: t(`Bedrock prices are in USD. Choose Other or enter a known cost in ${currency}, or switch the estimate back to USD.`, `Los precios de Bedrock están en USD. Elegí Otro o ingresá un costo conocido en ${currency}, o volvé a USD para la estimación.`) };
  }
  if (model.usage !== 'generation') return undefined;

  const write5m = bedrockRate(option, 'cacheWrite', '5m');
  if ((entry.cacheReadEnabled && option.rates.cacheRead === undefined)
    || (entry.cacheWriteEnabled && write5m === undefined)) {
    return { kind: 'cache', message: t('This option has no price for the selected cache usage. Turn off that charge, choose Other, or enter a known cost.', 'Esta opción no tiene precio para el uso de caché seleccionado. Desactivá ese cargo, elegí Otro o ingresá un costo conocido.') };
  }
  if (entry.cacheWriteEnabled && bedrockRate(option, 'cacheWrite', entry.cacheWriteDuration) === undefined) {
    return { kind: 'duration', message: t('This cache write duration is unpriced. Choose 5 minutes, turn off cache writes, choose Other, or enter a known cost.', 'Esta duración de escritura de caché no tiene precio. Elegí 5 minutos, desactivá las escrituras de caché, elegí Otro o ingresá un costo conocido.') };
  }
  const promptBandMessage = inferencePromptBandIssue(entry, option);
  if (promptBandMessage) return { kind: 'prompt-band', message: promptBandMessage };
  return undefined;
}

/** A known subtotal can rule out the short band even before every prompt input is set. */
export function inferencePromptBandIssue(entry: InferenceEntry, option: BedrockOption): string | undefined {
  if (entry.quantityMode !== 'average' || inferenceUsage(entry) !== 'generation'
    || entry.pricing.kind !== 'bedrock' || entry.pricing.model.id !== 'anthropic.claude-haiku-5-5'
    || !option.promptBand) return undefined;

  const inputFields: InferenceField[] = ['inputAverage'];
  if (entry.cacheReadEnabled) inputFields.push('cacheReadAverage');
  if (entry.cacheWriteEnabled) inputFields.push('cacheWriteAverage');
  let promptTokens = new Decimal(0);
  let missingInput = false;
  for (const field of inputFields) {
    const parsed = parseDraft(entry.fields[field], 'nonnegative');
    if ('value' in parsed) promptTokens = promptTokens.plus(parsed.value);
    else missingInput = true;
  }

  // Haiku's typed catalog IDs distinguish -short from its paired -long band.
  const shortBand = option.id.endsWith('-short');
  const withinShortBand = promptTokens.lte(100_000);
  const incompatible = shortBand ? !withinShortBand : !missingInput && withinShortBand;
  if (!incompatible) return undefined;

  const actual = new Intl.NumberFormat(locale, { maximumFractionDigits: 20 }).format(promptTokens.toString() as `${number}`);
  const expectedBand = withinShortBand ? 'Up to 100K' : 'Over 100K';
  const expectedBandEs = withinShortBand ? 'Hasta 100.000' : 'Más de 100.000';
  const countMessage = missingInput ? 'The entered averages already total' : 'These averages total';
  const countMessageEs = missingInput ? 'Los promedios ingresados ya suman' : 'Estos promedios suman';
  return t(
    `${countMessage} ${actual} prompt input tokens per call, so the selected ${option.promptBand} band is incompatible. Choose ${expectedBand}, or use separate usage rows for different prompt bands.`,
    `${countMessageEs} ${actual} tokens de entrada por llamada, y la banda seleccionada ${option.promptBand} no es compatible. Elegí ${expectedBandEs} o usá filas de uso separadas para distintas bandas de prompt.`,
  );
}

/** Keep usage and prefill prices only from an applicable band in the same currency. */
export function setOtherInferencePricing(entry: InferenceEntry, currency: string): InferenceEntry {
  if (entry.pricing.kind === 'other') return entry;
  const { model, option } = entry.pricing;
  const canCopyRates = currency === bedrockScope.currency && !inferencePromptBandIssue(entry, option);
  const meters: ModelMeter[] = model.usage === 'reranking' ? ['search']
    : model.usage === 'embedding' ? ['input']
      : ['input', 'output', 'cacheRead', 'cacheWrite'];
  const fields = { ...entry.fields };
  const priceUnits = { ...entry.priceUnits };
  const units = { ...entry.units };
  for (const meter of meters) {
    const rate = canCopyRates ? bedrockRate(option, meter, entry.cacheWriteDuration) : undefined;
    fields[inferencePriceField(meter)] = blankDraft(rate === undefined ? '' : String(rate));
    if (meter !== 'search') {
      priceUnits[meter] = tokensPerBedrockRate;
      units[meter] = tokensPerBedrockRate;
    }
  }
  return { ...entry, pricing: { kind: 'other', usage: model.usage }, fields, priceUnits, units };
}

function parseDraft(draft: NumericDraft, parser: Parser): DraftNumber {
  if (draft.invalid) return { kind: 'invalid' };
  return parser === 'count' ? parseCount(draft.value) : parseNonnegative(draft.value);
}

function chargeAmount(calls: DraftNumber, quantity: DraftNumber, price: DraftNumber, unit: BillingUnit, issue?: PricingIssue): CalculationAmount {
  if (!('value' in calls) || !('value' in quantity) || !('value' in price)) {
    const invalid = [calls, quantity, price].some(value => 'kind' in value && value.kind === 'invalid');
    if (invalid) return { kind: 'invalid' };
    return issue ? { kind: 'unknown', message: issue.message } : { kind: 'unknown' };
  }
  if (issue) return { kind: 'unknown', message: issue.message };
  const billableQuantity = calls.value.times(quantity.value);
  if (!isSupportedAmount(billableQuantity)) return rangeAmount;
  const amount = billableQuantity.times(price.value).div(unit);
  return isSupportedAmount(amount) ? { kind: 'complete', value: amount } : rangeAmount;
}

/** `period` is the basis for average-mode total calls; measured quantities keep their own basis. */
export function calculateInferenceEntry(entry: InferenceEntry, period: Period = 'month', currency = 'USD'): InferenceCalculation {
  const errors: InferenceCalculation['errors'] = {};
  let taskPart: CalculationAmount = completeCalculationAmount(0);
  let monthPart: CalculationAmount = completeCalculationAmount(0);
  let hasMonthlySource = false;
  let rangeError = false;

  const readField = (field: InferenceField, parser: Parser): DraftNumber => {
    const parsed = parseDraft(entry.fields[field], parser);
    if ('kind' in parsed && parsed.kind === 'invalid') {
      errors[field] = parser === 'count' ? countError : numberError;
    }
    return parsed;
  };
  const issue = inferencePricingIssue(entry, currency);
  const average = inferenceUsage(entry) !== 'reranking' && entry.quantityMode === 'average';
  const calls: DraftNumber = average
    ? entry.callMode === 'per-item' ? readField('callsPerItem', 'nonnegative') : readField('totalCalls', 'count')
    : { value: new Decimal(1) };
  for (const meter of activeInferenceMeters(entry)) {
    const chargePeriod = meter === 'search' ? entry.searchPeriod
      : average ? entry.callMode === 'per-item' ? 'task' : period
        : entry.quantityPeriods[meter];
    const quantityField = meter === 'search' ? 'searchUnits' : `${meter}${average ? 'Average' : 'Total'}` as const;
    const count = meter === 'search' ? chargePeriod === 'month' : !average;
    const quantity = readField(quantityField, count ? 'count' : 'nonnegative');
    let price: DraftNumber;
    let unit: BillingUnit;
    if (entry.pricing.kind === 'bedrock') {
      const rate = bedrockRate(entry.pricing.option, meter, entry.cacheWriteDuration);
      price = rate === undefined ? { kind: 'unknown' } : { value: new Decimal(rate) };
      unit = meter === 'search' ? 1 : tokensPerBedrockRate;
    } else {
      price = readField(inferencePriceField(meter), 'nonnegative');
      unit = meter === 'search' ? 1 : entry.priceUnits[meter];
    }

    const amount = chargeAmount(calls, quantity, price, unit, issue);
    if (isRangeError(amount)) rangeError = true;
    if (chargePeriod === 'task') {
      taskPart = addCalculationAmounts(taskPart, amount);
      if (isRangeError(taskPart)) rangeError = true;
    } else {
      hasMonthlySource = true;
      monthPart = addCalculationAmounts(monthPart, amount);
      if (isRangeError(monthPart)) rangeError = true;
    }
  }

  return { taskPart, monthPart, hasMonthlySource, errors, rangeError };
}

export function projectInferencePrice(entry: InferenceEntry, token: TokenKind): string | undefined {
  return projectUnitAmount(
    entry.fields[`${token}Price`].value,
    entry.fields[`${token}Price`].invalid,
    entry.priceUnits[token],
    entry.units[token],
  );
}
