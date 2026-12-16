import type { NumericDraft, PeriodicInput } from './estimate';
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

export type OpenSearchEntry = {
  service: 'openSearch';
  pricing: 'classic' | 'nextGen';
  indexingHours: PeriodicInput;
  searchHours: PeriodicInput;
  managedStorageGbMonths: NumericDraft;
  hotStorageGbMonths: NumericDraft;
  warmStorage: boolean;
  warmStorageGbMonths: NumericDraft;
};

const indexingPrice: AwsPrice = { label: t('Indexing OCU-hours', 'Horas OCU de indexación'), rate: 0.24, per: 1, unit: t('OCU-hour', 'hora OCU') };
const searchPrice: AwsPrice = { label: t('Search OCU-hours', 'Horas OCU de búsqueda'), rate: 0.24, per: 1, unit: t('OCU-hour', 'hora OCU') };
const classicStoragePrice: AwsPrice = {
  label: t('Managed storage', 'Almacenamiento administrado'), rate: 0.024, per: 1, unit: t('GB-month', 'GB-mes'),
};
const nextGenHotStoragePrice: AwsPrice = {
  label: t('Hot storage', 'Almacenamiento caliente'), rate: 0.3, per: 1, unit: t('GB-month', 'GB-mes'),
};
const nextGenWarmStoragePrice: AwsPrice = {
  label: t('Warm storage', 'Almacenamiento templado'), rate: 0.024, per: 1, unit: t('GB-month', 'GB-mes'),
};

export function createOpenSearchEntry(): OpenSearchEntry {
  return {
    service: 'openSearch',
    pricing: 'classic',
    indexingHours: createAwsUsage('month'),
    searchHours: createAwsUsage('month'),
    managedStorageGbMonths: createAwsDraft(),
    hotStorageGbMonths: createAwsDraft(),
    warmStorage: false,
    warmStorageGbMonths: createAwsDraft(),
  };
}

export function openSearchQuote(entry: OpenSearchEntry): AwsQuote {
  const errors: Record<string, string> = {};
  const charges: AwsCharge[] = [
    {
      price: indexingPrice,
      quantity: readAwsUsage(entry.indexingHours, 'indexingHours', errors, false),
      period: 'month',
    },
    {
      price: searchPrice,
      quantity: readAwsUsage(entry.searchHours, 'searchHours', errors, false),
      period: 'month',
    },
  ];

  if (entry.pricing === 'classic') {
    charges.push({
      price: classicStoragePrice,
      quantity: readAwsNumber(entry.managedStorageGbMonths, 'managedStorageGbMonths', false, errors),
      period: 'month',
      inventory: true,
    });
  } else {
    charges.push({
      price: nextGenHotStoragePrice,
      quantity: readAwsNumber(entry.hotStorageGbMonths, 'hotStorageGbMonths', false, errors),
      period: 'month',
      inventory: true,
    });
    if (entry.warmStorage) {
      charges.push({
        price: nextGenWarmStoragePrice,
        quantity: readAwsNumber(entry.warmStorageGbMonths, 'warmStorageGbMonths', false, errors),
        period: 'month',
        inventory: true,
      });
    }
  }

  const details = [
    t('Enter measured billed indexing and search OCU-hours; query count alone does not determine capacity use. Storage is entered as measured GB-months without assuming a month-length divisor.', 'Ingresá las horas OCU medidas y facturadas de indexación y búsqueda; el número de consultas por sí solo no determina el uso de capacidad. Ingresá el almacenamiento como GB-mes medidos sin suponer un divisor de duración del mes.'),
    entry.pricing === 'classic'
      ? t('Classic collection groups share capacity and can have minimum OCUs. This core estimate does not infer the resource minimum or allocate shared usage.', 'Los grupos de colecciones Classic comparten capacidad y pueden tener OCU mínimos. Esta estimación básica no infiere el mínimo del recurso ni asigna el uso compartido.')
      : t('NextGen warm storage is for eligible time series collections. Collection minimums and scale-to-zero eligibility vary.', 'El almacenamiento templado NextGen es para colecciones de series temporales elegibles. Los mínimos de colección y la posibilidad de escalar a cero varían.'),
    t('This core estimate covers indexing, search and storage. Semantic encoding, vector acceleration, model-token processing, network and other configured features can be billed separately.', 'Esta estimación básica cubre indexación, búsqueda y almacenamiento. La codificación semántica, la aceleración vectorial, el procesamiento de tokens del modelo, la red y otras funciones configuradas pueden facturarse por separado.'),
  ];

  return {
    charges,
    errors,
    variant: entry.pricing === 'classic' ? 'Classic' : 'NextGen',
    details,
  };
}
