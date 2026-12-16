import type { AwsServiceEntry } from './awsServiceEntries';
import type { ModelUsage } from './bedrockPrices';
import { categoryLabels, type Estimate } from './estimate';
import { t } from './i18n';

export type RelatedAwsCharge = { name: string } & (
  | { kind: 'inference'; usage: ModelUsage }
  | { kind: 'aws'; service: 'bdaParser' | 'openSearch' }
  | { kind: 'known'; period: 'month' }
);

export function relatedChargeCategory(charge: RelatedAwsCharge) {
  return charge.kind === 'known' || (charge.kind === 'aws' && charge.service === 'openSearch')
    ? 'findingInformation' : 'aiModelUsage';
}

const customModels: RelatedAwsCharge[] = [
  { name: t('embedding usage', 'uso de embeddings'), kind: 'inference', usage: 'embedding' },
  { name: t('reranking usage', 'uso de reranking'), kind: 'inference', usage: 'reranking' },
];
const customAgenticModel: RelatedAwsCharge = { name: t('custom agentic model usage', 'uso de modelo agéntico personalizado'), kind: 'inference', usage: 'generation' };

function separateCharges(entry: AwsServiceEntry): { note: string; charges: RelatedAwsCharge[] } | undefined {
  if (entry.service === 'memory' && entry.longTerm && entry.strategy === 'custom') {
    return {
      note: t(
        'Add extraction model usage if your memory strategy bills it separately.',
        'Agregá el uso del modelo de extracción si tu estrategia de memoria lo factura por separado.',
      ),
      charges: [{ name: t('extraction model usage', 'uso de modelo de extracción'), kind: 'inference', usage: 'generation' }],
    };
  }
  if (entry.service !== 'knowledgeBase') return;
  if (entry.configuration === 'customer-managed') {
    return {
      note: t(
        'Add your store and any processing or model usage billed separately. Enter each charge once.',
        'Agregá tu almacén y cualquier procesamiento o uso de modelos facturado por separado. Ingresá cada cargo una sola vez.',
      ),
      charges: [
        ...customModels,
        { name: t('model parsing usage', 'uso de modelo para análisis'), kind: 'inference', usage: 'generation' },
        { name: t('answer model usage', 'uso de modelo de respuesta'), kind: 'inference', usage: 'generation' },
        { name: t('BDA parsing', 'análisis de BDA'), kind: 'aws', service: 'bdaParser' },
        { name: 'OpenSearch Serverless', kind: 'aws', service: 'openSearch' },
        { name: t('known store cost', 'costo conocido del almacén'), kind: 'known', period: 'month' },
      ],
    };
  }
  return entry.retrieval === 'custom-agentic' ? {
    note: t(
      'Add the model used for custom agentic retrieval. Add embeddings and reranking only when billed separately.',
      'Agregá el modelo usado para la recuperación agéntica personalizada. Agregá embeddings y reranking sólo cuando se facturen por separado.',
    ),
    charges: [...customModels, customAgenticModel],
  } : {
    note: t(
      'Add embeddings or reranking only if you selected a separately billed model.',
      'Agregá embeddings o reranking sólo si seleccionaste un modelo facturado por separado.',
    ),
    charges: customModels,
  };
}

export function RelatedAwsCharges({ entry, categories, disabled, onAdd }: {
  entry: AwsServiceEntry;
  categories: Estimate['categories'];
  disabled: boolean;
  onAdd: (charge: RelatedAwsCharge) => void;
}) {
  const choices = separateCharges(entry);
  if (!choices) return null;
  const modelSource = categories.aiModelUsage.source;
  const replacesModelTotal = modelSource.kind === 'total'
    && (modelSource.amount.amount.value !== '' || modelSource.amount.amount.invalid);

  return <details className="usage-help aws-related-charges">
    <summary>{t('Separate charges', 'Cargos separados')}</summary>
    <p>{choices.note}</p>
    {replacesModelTotal && <p>{t(
      'Adding a model or parser replaces only the AI model usage total.',
      'Agregar un modelo o analizador sólo reemplaza el total de uso de modelos de IA.',
    )}</p>}
    <div className="aws-related-actions">
      {choices.charges.map(charge => {
        const categoryId = relatedChargeCategory(charge);
        const label = categoryId === 'aiModelUsage' && replacesModelTotal
          ? t(
            `Replace ${categoryLabels[categoryId]} total and add ${charge.name}`,
            `Reemplazar el total de ${categoryLabels[categoryId]} y agregar ${charge.name}`,
          )
          : t(`Add ${charge.name}`, `Agregar ${charge.name}`);
        return <button key={charge.name} className="add-usage" type="button"
          disabled={disabled || categories[categoryId].excluded} onClick={() => onAdd(charge)}>
          {label}
        </button>;
      })}
    </div>
  </details>;
}
