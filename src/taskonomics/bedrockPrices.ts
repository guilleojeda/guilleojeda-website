import { locale, t } from './i18n';

export type ModelUsage = 'generation' | 'embedding' | 'reranking';
export type TokenMeter = 'input' | 'output' | 'cacheRead' | 'cacheWrite';
export type ModelMeter = TokenMeter | 'search';
export type CacheWriteDuration = '5m' | '1h';

export const bedrockScope = {
  currency: 'USD',
  region: t('N. Virginia (us-east-1)', 'Virginia del Norte (us-east-1)'),
  tier: t('Standard / on-demand', 'Estándar / bajo demanda'),
  checked: t('November 16, 2026', '16 de noviembre de 2026'),
  pricingUrl: 'https://aws.amazon.com/bedrock/pricing/',
  availabilityUrl: 'https://docs.aws.amazon.com/bedrock/latest/userguide/models-region-compatibility.html',
} as const;

const bedrockOffer = 'https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonBedrock/20261111013037/us-east-1/index.json';
const foundationModelsOffer = 'https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonBedrockFoundationModels/20261109224312/us-east-1/index.json';

export const tokensPerBedrockRate = 1_000_000;
export const cacheWriteDurationLabels: Record<CacheWriteDuration, string> = {
  '5m': t('5 minutes', '5 minutos'),
  '1h': t('1 hour', '1 hora'),
};
const pricingOptions = {
  regional: { prefix: '', route: t('In-Region', 'En la región') },
  us: { prefix: 'us.', route: t('US geographic', 'Geográfica de EE. UU.') },
  global: { prefix: 'global.', route: 'Global' },
  'us-short': { prefix: 'us.', route: t('US geographic', 'Geográfica de EE. UU.'), promptBand: t('Up to 100K', 'Hasta 100.000') },
  'global-short': { prefix: 'global.', route: 'Global', promptBand: t('Up to 100K', 'Hasta 100.000') },
  'us-long': { prefix: 'us.', route: t('US geographic', 'Geográfica de EE. UU.'), promptBand: t('Over 100K', 'Más de 100.000') },
  'global-long': { prefix: 'global.', route: 'Global', promptBand: t('Over 100K', 'Más de 100.000') },
} as const;

type OptionId = keyof typeof pricingOptions;
// All token rates are per million. Search is per unit. Omitted meters have no verified price.
type BedrockRates = Readonly<Partial<Record<Exclude<ModelMeter, 'cacheWrite'> | 'write5m' | 'write1h', number>>>;

export type BedrockOption = {
  readonly id: OptionId;
  readonly label: string;
  readonly promptBand: string | undefined;
  readonly profileId: string;
  readonly sourceUrl: string;
  readonly rates: BedrockRates;
};

export type BedrockModel = {
  readonly id: string;
  readonly name: string;
  readonly usage: ModelUsage;
  readonly options: readonly [BedrockOption, ...BedrockOption[]];
};

type OptionRates = readonly [OptionId, BedrockRates];

function model(
  id: string,
  name: string,
  usage: ModelUsage,
  sourceUrl: string,
  [first, ...rest]: readonly [OptionRates, ...OptionRates[]],
): BedrockModel {
  const option = ([optionId, rates]: OptionRates): BedrockOption => {
    const scope = pricingOptions[optionId];
    const promptBand = 'promptBand' in scope ? scope.promptBand : undefined;
    return {
      id: optionId,
      label: promptBand ? `${scope.route} · ${promptBand}` : scope.route,
      promptBand,
      profileId: scope.prefix + id,
      sourceUrl,
      rates,
    };
  };
  return { id, name, usage, options: [option(first), ...rest.map(option)] };
}

export const bedrockModels: readonly BedrockModel[] = [
  model('amazon.nova-micro-v1:0', 'Nova Micro', 'generation', bedrockOffer, [
    ['regional', { input: 0.035, output: 0.14, cacheRead: 0.00875, write5m: 0 }],
  ]),
  model('amazon.nova-lite-v1:0', 'Nova Lite', 'generation', bedrockOffer, [
    ['regional', { input: 0.06, output: 0.24, cacheRead: 0.015, write5m: 0 }],
  ]),
  model('amazon.nova-pro-v1:0', 'Nova Pro', 'generation', bedrockOffer, [
    ['regional', { input: 0.8, output: 3.2, cacheRead: 0.2, write5m: 0 }],
  ]),
  model('amazon.nova-2-lite-v1:0', 'Nova 2 Lite', 'generation', bedrockOffer, [
    ['us', { input: 0.33, output: 2.75, cacheRead: 0.0825, write5m: 0 }],
    ['global', { input: 0.30, output: 2.50, cacheRead: 0.075, write5m: 0 }],
  ]),
  model('anthropic.claude-haiku-5-5', 'Claude Haiku 5.5', 'generation', foundationModelsOffer, [
    ['us-short', { input: 0.11, output: 0.55, cacheRead: 0.011, write5m: 0.1375, write1h: 0.22 }],
    ['global-short', { input: 0.10, output: 0.50, cacheRead: 0.010, write5m: 0.125, write1h: 0.20 }],
    ['us-long', { input: 0.55, output: 2.75, cacheRead: 0.055, write5m: 0.6875, write1h: 1.10 }],
    ['global-long', { input: 0.50, output: 2.50, cacheRead: 0.050, write5m: 0.625, write1h: 1.00 }],
  ]),
  model('anthropic.claude-sonnet-5-5', 'Claude Sonnet 5.5', 'generation', foundationModelsOffer, [
    ['us', { input: 2.20, output: 11, cacheRead: 0.11, write5m: 2.75, write1h: 4.40 }],
    ['global', { input: 2, output: 10, cacheRead: 0.10, write5m: 2.50, write1h: 4 }],
  ]),
  model('anthropic.claude-opus-5-5', 'Claude Opus 5.5', 'generation', foundationModelsOffer, [
    ['us', { input: 4.40, output: 22, cacheRead: 0.22, write5m: 5.50, write1h: 8.80 }],
    ['global', { input: 4, output: 20, cacheRead: 0.20, write5m: 5, write1h: 8 }],
  ]),
  model('mistral.mistral-large-3-675b-instruct', 'Mistral Large 3', 'generation', bedrockOffer, [
    ['regional', { input: 0.50, output: 1.50 }],
  ]),
  model('amazon.titan-embed-text-v2:0', 'Titan Text Embeddings V2', 'embedding', bedrockOffer, [
    ['regional', { input: 0.02 }],
  ]),
  model('cohere.embed-english-v3', 'Cohere Embed English v3', 'embedding', foundationModelsOffer, [
    ['regional', { input: 0.10 }],
  ]),
  model('cohere.embed-multilingual-v3', 'Cohere Embed Multilingual v3', 'embedding', foundationModelsOffer, [
    ['regional', { input: 0.10 }],
  ]),
  model('cohere.rerank-v3-5:0', 'Cohere Rerank 3.5', 'reranking', foundationModelsOffer, [
    ['regional', { search: 0.002 }],
  ]),
];

export function bedrockRate(option: BedrockOption, meter: ModelMeter, duration: CacheWriteDuration): number | undefined {
  return option.rates[meter === 'cacheWrite' ? duration === '1h' ? 'write1h' : 'write5m' : meter];
}

const rateMoney = new Intl.NumberFormat(locale, {
  style: 'currency',
  currency: bedrockScope.currency,
  minimumFractionDigits: 2,
  maximumFractionDigits: 20,
});

export function formatBedrockPrice(value: number, meter: ModelMeter): string {
  const unit = meter === 'search' ? t('search unit', 'unidad de búsqueda') : t('1M tokens', '1 M de tokens');
  return `${rateMoney.format(value)} ${t('per', 'por')} ${unit}`;
}
