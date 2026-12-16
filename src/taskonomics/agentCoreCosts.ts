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

export type AgentCoreService =
  | 'gateway'
  | 'runtime'
  | 'browser'
  | 'codeInterpreter'
  | 'identity'
  | 'policy'
  | 'webSearch'
  | 'webAnswer';

type GatewayEntry = {
  service: 'gateway';
  operations: PeriodicInput;
  searchesEnabled: boolean;
  searches: PeriodicInput;
  indexingEnabled: boolean;
  indexedTools: ReturnType<typeof createAwsDraft>;
};

type ComputeEntry = {
  vcpuTimeUnits: 1 | 3600;
  memoryTimeUnits: 1 | 3600;
  vcpuTime: PeriodicInput;
  memoryTime: PeriodicInput;
};

export type AgentCoreEntry =
  | GatewayEntry
  | ({ service: 'runtime'; pricing: 'v1' | 'v2' } & ComputeEntry)
  | ({ service: 'browser' | 'codeInterpreter' } & ComputeEntry)
  | { service: 'identity'; usage: 'standalone' | 'included'; requests: PeriodicInput }
  | { service: 'policy'; requests: PeriodicInput }
  | { service: 'webSearch'; queries: PeriodicInput }
  | { service: 'webAnswer'; calls: PeriodicInput };

const gatewayOperations: AwsPrice = {
  label: t('Ordinary Gateway operations', 'Operaciones ordinarias de Gateway'), rate: 0.005, per: 1000, unit: t('operations', 'operaciones'),
};
const gatewaySearches: AwsPrice = {
  label: t('Semantic tool searches', 'Búsquedas semánticas de herramientas'), rate: 0.025, per: 1000, unit: t('search calls', 'llamadas de búsqueda'),
};
const gatewayIndexedTools: AwsPrice = {
  label: t('Gateway indexed tools', 'Herramientas indexadas de Gateway'), rate: 0.02, per: 100, unit: t('tools', 'herramientas'),
};

const runtimeV1Vcpu: AwsPrice = { label: t('vCPU time', 'Tiempo de vCPU'), rate: 0.0895, per: 1, unit: t('vCPU-hour', 'hora de vCPU') };
const runtimeV1Memory: AwsPrice = { label: t('Memory time', 'Tiempo de memoria'), rate: 0.00945, per: 1, unit: t('GB-hour', 'GB-hora') };
const runtimeV2Vcpu: AwsPrice = { label: t('vCPU time', 'Tiempo de vCPU'), rate: 0.1276, per: 1, unit: t('vCPU-hour', 'hora de vCPU') };
const runtimeV2Memory: AwsPrice = { label: t('Memory time', 'Tiempo de memoria'), rate: 0.0169, per: 1, unit: t('GB-hour', 'GB-hora') };
const standaloneIdentity: AwsPrice = {
  label: t('Standalone successful credential requests', 'Solicitudes exitosas de credenciales independientes'), rate: 0.01, per: 1000, unit: t('requests', 'solicitudes'),
};
const policyRequests: AwsPrice = { label: t('Runtime authorization requests', 'Solicitudes de autorización de Runtime'), rate: 0.000025, per: 1, unit: t('request', 'solicitud') };
const webSearchQueries: AwsPrice = { label: t('Web Search queries', 'Consultas de Web Search'), rate: 7, per: 1000, unit: t('queries', 'consultas') };
const webAnswerCalls: AwsPrice = { label: t('Web Answer calls', 'Llamadas de Web Answer'), rate: 10, per: 1000, unit: t('calls', 'llamadas') };

const notes = {
  gateway: [
    t('Count list, invoke, and ping calls as ordinary Gateway operations; semantic tool searches are billed separately. If a total invocation metric includes searches, subtract the search count and enter it separately.', 'Contá las llamadas list, invoke y ping como operaciones comunes de Gateway; las búsquedas semánticas de herramientas se cobran por separado. Si una métrica total de invocaciones incluye búsquedas, restalas y cargalas por separado.'),
    t('Enter a full month of indexed-tool inventory. Use a known cost for a partial month.', 'Ingresá el inventario de herramientas indexadas de un mes completo. Usá un costo conocido para un mes parcial.'),
    t('Connected tools and VPC or network processing can add separate charges.', 'Las herramientas conectadas y el procesamiento de VPC o de red pueden agregar cargos separados.'),
  ],
  runtime: [
    t('New N. Virginia runtimes use V2 consumption by default; select V1 for existing V1 workloads.', 'Los runtimes nuevos de Virginia del Norte usan consumo V2 por defecto; seleccioná V1 para cargas existentes que usen esa versión.'),
    t('Enter billed consumed vCPU-time and GB-time, including applicable minima and overhead.', 'Ingresá el tiempo de vCPU y GB consumido y facturado, incluidos los mínimos y la sobrecarga aplicables.'),
    t('Use a known cost for committed-baseline and Instance configurations.', 'Usá un costo conocido para configuraciones de línea base comprometida y de instancias.'),
  ],
  browser: [
    t('Enter billed consumed vCPU-time and GB-time, including applicable minima and overhead.', 'Ingresá el tiempo de vCPU y GB consumido y facturado, incluidos los mínimos y la sobrecarga aplicables.'),
    t('Storage, ECR, and network charges can apply separately.', 'El almacenamiento, ECR y la red pueden generar cargos separados.'),
  ],
  codeInterpreter: [
    t('Enter billed consumed vCPU-time and GB-time, including applicable minima and overhead.', 'Ingresá el tiempo de vCPU y GB consumido y facturado, incluidos los mínimos y la sobrecarga aplicables.'),
    t('Storage, ECR, and network charges can apply separately.', 'El almacenamiento, ECR y la red pueden generar cargos separados.'),
  ],
  identity: [
    t('Through Runtime or Gateway, Identity is included. Standalone billing counts successful credential requests for non-AWS resources.', 'A través de Runtime o Gateway, Identity está incluido. La facturación independiente cuenta las solicitudes exitosas de credenciales para recursos que no son de AWS.'),
  ],
  policy: [
    t('The base authorization rate includes the first 100 temporal policies. Use a known cost for overage and enter separately billed Guardrails once.', 'La tarifa base de autorización incluye las primeras 100 políticas temporales. Usá un costo conocido para el excedente e ingresá una sola vez los Guardrails facturados por separado.'),
  ],
  webSearch: [
    t('The flat query price includes processing. Add Gateway operations separately when used.', 'El precio fijo de la consulta incluye el procesamiento. Agregá por separado las operaciones de Gateway cuando las uses.'),
  ],
  webAnswer: [
    t('The flat call price includes processing. Add Gateway operations separately when used. Web Answer is available in N. Virginia.', 'El precio fijo de la llamada incluye el procesamiento. Agregá por separado las operaciones de Gateway cuando las uses. Web Answer está disponible en Virginia del Norte.'),
  ],
} satisfies Record<string, string[]>;

export function createAgentCoreEntry(service: AgentCoreService): AgentCoreEntry {
  switch (service) {
    case 'gateway':
      return {
        service,
        operations: createAwsUsage('task'),
        searchesEnabled: false,
        searches: createAwsUsage('task'),
        indexingEnabled: false,
        indexedTools: createAwsDraft(),
      };
    case 'runtime':
      return {
        service,
        pricing: 'v2',
        vcpuTimeUnits: 1,
        memoryTimeUnits: 1,
        vcpuTime: createAwsUsage('task'),
        memoryTime: createAwsUsage('task'),
      };
    case 'browser':
    case 'codeInterpreter':
      return {
        service,
        vcpuTimeUnits: 1,
        memoryTimeUnits: 1,
        vcpuTime: createAwsUsage('task'),
        memoryTime: createAwsUsage('task'),
      };
    case 'identity':
      return { service, usage: 'standalone', requests: createAwsUsage('task') };
    case 'policy':
      return { service, requests: createAwsUsage('task') };
    case 'webSearch':
      return { service, queries: createAwsUsage('task') };
    case 'webAnswer':
      return { service, calls: createAwsUsage('task') };
  }
}

function addUsageCharge(
  charges: AwsCharge[],
  errors: Record<string, string>,
  field: string,
  input: PeriodicInput,
  price: AwsPrice,
  count = true,
): void {
  charges.push({
    price,
    quantity: readAwsUsage(input, field, errors, count),
    period: input.period,
  });
}

function addComputeCharges(
  charges: AwsCharge[],
  errors: Record<string, string>,
  entry: ComputeEntry,
  vcpuPrice: AwsPrice,
  memoryPrice: AwsPrice,
): void {
  charges.push({
    price: vcpuPrice,
    quantity: readAwsUsage(entry.vcpuTime, 'vcpuTime', errors, false),
    unitsPerPricedUnit: entry.vcpuTimeUnits,
    period: entry.vcpuTime.period,
  });
  charges.push({
    price: memoryPrice,
    quantity: readAwsUsage(entry.memoryTime, 'memoryTime', errors, false),
    unitsPerPricedUnit: entry.memoryTimeUnits,
    period: entry.memoryTime.period,
  });
}

export function agentCoreQuote(entry: AgentCoreEntry): AwsQuote {
  const charges: AwsCharge[] = [];
  const errors: Record<string, string> = {};
  let variant: string | undefined;

  switch (entry.service) {
    case 'gateway':
      addUsageCharge(charges, errors, 'operations', entry.operations, gatewayOperations);
      if (entry.searchesEnabled) addUsageCharge(charges, errors, 'searches', entry.searches, gatewaySearches);
      if (entry.indexingEnabled) {
        charges.push({
          price: gatewayIndexedTools,
          quantity: readAwsNumber(entry.indexedTools, 'indexedTools', true, errors),
          period: 'month',
          inventory: true,
        });
      }
      return { charges, errors, details: notes.gateway };
    case 'runtime': {
      const v2 = entry.pricing === 'v2';
      variant = v2 ? t('V2 consumption', 'Consumo V2') : t('V1 consumption', 'Consumo V1');
      addComputeCharges(
        charges,
        errors,
        entry,
        v2 ? runtimeV2Vcpu : runtimeV1Vcpu,
        v2 ? runtimeV2Memory : runtimeV1Memory,
      );
      return { charges, errors, variant, details: notes.runtime };
    }
    case 'browser':
      addComputeCharges(charges, errors, entry, runtimeV1Vcpu, runtimeV1Memory);
      return { charges, errors, details: notes.browser };
    case 'codeInterpreter':
      addComputeCharges(charges, errors, entry, runtimeV1Vcpu, runtimeV1Memory);
      return { charges, errors, details: notes.codeInterpreter };
    case 'identity':
      if (entry.usage === 'included') return {
        charges, errors, details: notes.identity, variant: t('Through Runtime or Gateway', 'A través de Runtime o Gateway'), included: true,
      };
      addUsageCharge(charges, errors, 'requests', entry.requests, standaloneIdentity);
      return { charges, errors, details: notes.identity };
    case 'policy':
      addUsageCharge(charges, errors, 'requests', entry.requests, policyRequests);
      return { charges, errors, details: notes.policy };
    case 'webSearch':
      addUsageCharge(charges, errors, 'queries', entry.queries, webSearchQueries);
      return { charges, errors, details: notes.webSearch };
    case 'webAnswer':
      addUsageCharge(charges, errors, 'calls', entry.calls, webAnswerCalls);
      return { charges, errors, details: notes.webAnswer };
  }
}
