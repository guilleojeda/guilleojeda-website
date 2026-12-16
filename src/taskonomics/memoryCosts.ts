import { Decimal } from './calculations';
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

export type MemoryEntry = {
  service: 'memory';
  shortTerm: boolean;
  usage: 'typical' | 'billed';
  writtenEvents: PeriodicInput;
  readEvents: PeriodicInput;
  typicalWrittenKb: NumericDraft;
  typicalReadKb: NumericDraft;
  billedWrittenGb: PeriodicInput;
  billedReadGb: PeriodicInput;
  shortTermStorage: boolean;
  storedShortTermGbMonths: NumericDraft;
  longTerm: boolean;
  strategy: 'built-in' | 'custom';
  storedLongTermRecordMonths: NumericDraft;
  retrievalRequests: PeriodicInput;
};

const writtenEventsPrice: AwsPrice = { label: t('Short-term data written', 'Datos escritos a corto plazo'), rate: 1, per: 1, unit: 'GB' };
const readEventsPrice: AwsPrice = { label: t('Short-term data read', 'Datos leídos a corto plazo'), rate: 0.2, per: 1, unit: 'GB' };
const shortTermStoragePrice: AwsPrice = {
  label: t('Short-term storage', 'Almacenamiento a corto plazo'), rate: 0.1, per: 1, unit: t('GB-month', 'GB-mes'),
};
const longTermBuiltInPrice: AwsPrice = {
  label: t('Built-in long-term memory storage', 'Almacenamiento de memoria integrado a largo plazo'), rate: 0.75, per: 1000, unit: t('record-months', 'meses de registros'),
};
const longTermCustomPrice: AwsPrice = {
  label: t('Override or self-managed long-term memory storage', 'Almacenamiento de memoria a largo plazo personalizado o autoadministrado'), rate: 0.25, per: 1000, unit: t('record-months', 'meses de registros'),
};
const longTermRetrievalPrice: AwsPrice = {
  label: t('Long-term memory retrieval', 'Recuperación de memoria a largo plazo'), rate: 0.5, per: 1000, unit: t('requests', 'solicitudes'),
};

export function createMemoryEntry(): MemoryEntry {
  return {
    service: 'memory',
    shortTerm: true,
    usage: 'typical',
    writtenEvents: createAwsUsage('task'),
    readEvents: createAwsUsage('task'),
    typicalWrittenKb: createAwsDraft(),
    typicalReadKb: createAwsDraft(),
    billedWrittenGb: createAwsUsage('task'),
    billedReadGb: createAwsUsage('task'),
    shortTermStorage: false,
    storedShortTermGbMonths: createAwsDraft(),
    longTerm: false,
    strategy: 'built-in',
    storedLongTermRecordMonths: createAwsDraft(),
    retrievalRequests: createAwsUsage('task'),
  };
}

export function memoryQuote(entry: MemoryEntry): AwsQuote {
  const charges: AwsCharge[] = [];
  const errors: Record<string, string> = {};
  const details: string[] = [];

  if (entry.shortTerm) {
    if (entry.usage === 'typical') {
      addTypicalEventCharge(
        charges, errors, entry.writtenEvents, entry.typicalWrittenKb, 'writtenEvents', 'typicalWrittenKb',
        writtenEventsPrice,
      );
      addTypicalEventCharge(
        charges, errors, entry.readEvents, entry.typicalReadKb, 'readEvents', 'typicalReadKb', readEventsPrice,
      );
      details.push(t('Typical event sizes are estimates bounded to 12–64 KB per event. Decimal units are used: 1 GB = 1,000,000 KB.', 'Los tamaños típicos de evento son estimaciones limitadas a 12-64 KB por evento. Se usan unidades decimales: 1 GB = 1.000.000 KB.'));
    } else {
      addUsageCharge(charges, errors, entry.billedWrittenGb, 'billedWrittenGb', writtenEventsPrice, false);
      addUsageCharge(charges, errors, entry.billedReadGb, 'billedReadGb', readEventsPrice, false);
      details.push(t('Billed GB uses the measured billable quantity and is not adjusted by typical event size.', 'Los GB facturados usan la cantidad facturable medida y no se ajustan por el tamaño típico del evento.'));
    }

    if (entry.shortTermStorage) {
      charges.push({
        price: shortTermStoragePrice,
        quantity: readAwsNumber(entry.storedShortTermGbMonths, 'storedShortTermGbMonths', false, errors),
        period: 'month',
        inventory: true,
      });
    }
  }

  if (entry.longTerm) {
    charges.push({
      price: entry.strategy === 'built-in' ? longTermBuiltInPrice : longTermCustomPrice,
      quantity: readAwsNumber(entry.storedLongTermRecordMonths, 'storedLongTermRecordMonths', false, errors),
      period: 'month',
      inventory: true,
    });
    addUsageCharge(charges, errors, entry.retrievalRequests, 'retrievalRequests', longTermRetrievalPrice);
    details.push(t('Long-term storage uses billed record-months; enter the measured quantity without deriving it from writes, requests, or an assumed month length.', 'El almacenamiento a largo plazo usa meses de registros facturados; ingresá la cantidad medida sin derivarla de escrituras, solicitudes o una duración supuesta del mes.'));
    if (entry.strategy === 'custom') {
      details.push(t('Override or self-managed memory may have separately billed extraction model usage. Add that usage under AI model usage when applicable.', 'La memoria personalizada o autoadministrada puede tener uso del modelo de extracción facturado por separado. Agregá ese uso en Uso de modelos de IA cuando corresponda.'));
    } else {
      details.push(t('Built-in extraction is included in the storage rate.', 'La extracción integrada está incluida en la tarifa de almacenamiento.'));
    }
  }

  const variants = [
    entry.shortTerm ? (entry.usage === 'typical' ? t('Short-term · Typical events', 'Corto plazo · eventos típicos') : t('Short-term · Billed GB', 'Corto plazo · GB facturados')) : undefined,
    entry.longTerm ? `${t('Long-term', 'Largo plazo')} · ${entry.strategy === 'built-in' ? t('Built-in', 'Integrado') : t('Override or self-managed', 'Personalizado o autoadministrado')}` : undefined,
  ].filter((value): value is string => value !== undefined);

  const variant = variants.join(' · ');
  return { charges, errors, ...(variant ? { variant } : {}), details };
}

function addUsageCharge(
  charges: AwsCharge[],
  errors: Record<string, string>,
  input: PeriodicInput,
  field: string,
  price: AwsPrice,
  count = true,
): void {
  charges.push({ price, quantity: readAwsUsage(input, field, errors, count), period: input.period });
}

function addTypicalEventCharge(
  charges: AwsCharge[],
  errors: Record<string, string>,
  events: PeriodicInput,
  typicalKb: NumericDraft,
  field: string,
  sizeField: string,
  price: AwsPrice,
): void {
  const eventCount = readAwsUsage(events, field, errors);
  const sizeKb = readAwsNumber(typicalKb, sizeField, false, errors);
  charges.push({
    price,
    quantity: multiplyAmounts(eventCount, boundedKilobytes(sizeKb)),
    period: events.period,
  });
}

function boundedKilobytes(amount: AmountResult): AmountResult {
  if (amount.kind !== 'complete') return amount;
  return { kind: 'complete', value: Decimal.min(64, Decimal.max(12, amount.value)) };
}

function multiplyAmounts(left: AmountResult, right: AmountResult): AmountResult {
  if (left.kind === 'invalid') return left;
  if (right.kind === 'invalid') return right;
  if (left.kind === 'unknown' || right.kind === 'unknown') return { kind: 'unknown' };
  // The per-event size is bounded to 64 KB before conversion, so finite input
  // quantities cannot overflow when converted to decimal GB.
  return { kind: 'complete', value: left.value.times(right.value).div(1_000_000) };
}
