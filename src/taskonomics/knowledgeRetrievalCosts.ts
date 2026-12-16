import type { PeriodicInput } from './estimate';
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

export type KnowledgeBaseEntry = {
  service: 'knowledgeBase';
  configuration: 'managed' | 'customer-managed';
  retrieval: 'standard' | 'managed-agentic' | 'custom-agentic';
  rawIndexedData: ReturnType<typeof createAwsDraft>;
  retrieveCalls: PeriodicInput;
  underlyingRetrieveCalls: PeriodicInput;
  agenticCalls: PeriodicInput;
};

export type BdaParserEntry = {
  service: 'bdaParser';
  pages: PeriodicInput;
};

const indexedDataPrice: AwsPrice = {
  label: t('Raw indexed data', 'Datos indexados sin procesar'), rate: 5, per: 1, unit: t('GB-month', 'GB-mes'),
};
const retrievePrice: AwsPrice = {
  label: t('Retrieve calls', 'Llamadas de Retrieve'), rate: 1, per: 1000, unit: t('calls', 'llamadas'),
};
const agenticRetrievePrice: AwsPrice = {
  label: t('Agentic retrieval calls', 'Llamadas de recuperación agéntica'), rate: 4, per: 1000, unit: t('AgenticRetrieveStream calls', 'llamadas de AgenticRetrieveStream'),
};
const bdaPagePrice: AwsPrice = {
  label: t('Bedrock Data Automation parser pages', 'Páginas del parser de Bedrock Data Automation'), rate: 0.01, per: 1, unit: t('page', 'página'),
};

const managedDetails = [
  t('The managed default parser, embeddings and reranker are included. Add separately billed custom components only when they replace or supplement those defaults.', 'El parser administrado predeterminado, los embeddings y el reranker están incluidos. Agregá componentes personalizados facturados por separado sólo cuando reemplacen o complementen esos valores predeterminados.'),
  t('Managed agentic retrieval includes managed answer generation. Custom agentic retrieval uses the selected model’s own provider pricing instead of the managed planning fee.', 'La recuperación agéntica administrada incluye la generación administrada de respuestas. La recuperación agéntica personalizada usa el precio del proveedor del modelo seleccionado en lugar del cargo de planificación administrada.'),
];

const customerManagedDetails = [
  t('Bedrock Retrieve fee: $0 for customer-managed vector Knowledge Bases. The selected store and any separately billed embedding, parsing, reranking or answer-model usage are separate charges.', 'Cargo de Bedrock Retrieve: US$0 para bases de conocimiento vectoriales administradas por el cliente. El almacén seleccionado y cualquier uso de embeddings, parsing, reranking o del modelo de respuestas facturado por separado son cargos independientes.'),
];

export function createKnowledgeBaseEntry(): KnowledgeBaseEntry {
  return {
    service: 'knowledgeBase',
    configuration: 'managed',
    retrieval: 'standard',
    rawIndexedData: createAwsDraft(),
    retrieveCalls: createAwsUsage('task'),
    underlyingRetrieveCalls: createAwsUsage('task'),
    agenticCalls: createAwsUsage('task'),
  };
}

export function createBdaParserEntry(): BdaParserEntry {
  return { service: 'bdaParser', pages: createAwsUsage('task') };
}

function addUsageCharge(
  charges: AwsCharge[],
  errors: Record<string, string>,
  field: string,
  input: PeriodicInput,
  price: AwsPrice,
): void {
  charges.push({
    price,
    quantity: readAwsUsage(input, field, errors),
    period: input.period,
  });
}

export function knowledgeBaseQuote(entry: KnowledgeBaseEntry): AwsQuote {
  if (entry.configuration === 'customer-managed') {
    return {
      charges: [],
      errors: {},
      variant: t('Customer-managed · $0 Bedrock Retrieve fee', 'Administrada por el cliente · cargo de Bedrock Retrieve de US$0'),
      details: customerManagedDetails,
      included: true,
    };
  }

  const errors: Record<string, string> = {};
  const charges: AwsCharge[] = [{
    price: indexedDataPrice,
    quantity: readAwsNumber(entry.rawIndexedData, 'rawIndexedData', false, errors),
    period: 'month',
    inventory: true,
  }];

  switch (entry.retrieval) {
    case 'standard':
      addUsageCharge(charges, errors, 'retrieveCalls', entry.retrieveCalls, retrievePrice);
      break;
    case 'managed-agentic':
      addUsageCharge(charges, errors, 'underlyingRetrieveCalls', entry.underlyingRetrieveCalls, retrievePrice);
      addUsageCharge(charges, errors, 'agenticCalls', entry.agenticCalls, agenticRetrievePrice);
      break;
    case 'custom-agentic':
      addUsageCharge(charges, errors, 'underlyingRetrieveCalls', entry.underlyingRetrieveCalls, retrievePrice);
      break;
  }

  return {
    charges,
    errors,
    variant: `${t('Managed', 'Administrada')} · ${retrievalLabel(entry.retrieval)}`,
    details: managedDetails,
  };
}

function retrievalLabel(retrieval: KnowledgeBaseEntry['retrieval']): string {
  switch (retrieval) {
    case 'standard': return t('standard retrieval', 'recuperación estándar');
    case 'managed-agentic': return t('managed agentic retrieval', 'recuperación agéntica administrada');
    case 'custom-agentic': return t('custom agentic retrieval', 'recuperación agéntica personalizada');
  }
}

export function bdaParserQuote(entry: BdaParserEntry): AwsQuote {
  const errors: Record<string, string> = {};
  const charge: AwsCharge = {
    price: bdaPagePrice,
    quantity: readAwsUsage(entry.pages, 'pages', errors),
    period: entry.pages.period,
  };
  return {
    charges: [charge],
    errors,
    variant: t('Bedrock Data Automation · Knowledge Base parser', 'Bedrock Data Automation · parser de base de conocimiento'),
    details: [
      t('This rate covers standardized Bedrock Data Automation output used by a Knowledge Base parser; other BDA outputs and configurations may have different pricing.', 'Esta tarifa cubre la salida estandarizada de Bedrock Data Automation usada por un parser de base de conocimiento; otras salidas y configuraciones de BDA pueden tener precios diferentes.'),
    ],
  };
}
