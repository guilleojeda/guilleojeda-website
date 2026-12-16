import { AwsNumberField, AwsUsageField, type AwsFieldContext } from './AwsNumericFields';
import type { OpenSearchEntry } from './openSearchCosts';
import { t } from './i18n';

export function OpenSearchFields({ entry, context, onChange }: {
  entry: OpenSearchEntry;
  context: AwsFieldContext;
  onChange: (entry: OpenSearchEntry, edited: boolean) => void;
}) {
  return <div className="service-inputs open-search-fields">
    <label className="inference-select" htmlFor={`aws-${context.id}-pricing`}>
      <span>{t('OpenSearch pricing', 'Tarifa de OpenSearch')}</span>
      <select id={`aws-${context.id}-pricing`} value={entry.pricing} disabled={context.disabled}
        onChange={event => onChange({ ...entry, pricing: event.currentTarget.value as OpenSearchEntry['pricing'] }, true)}>
        <option value="classic">{t('Classic', 'Clásica')}</option>
        <option value="nextGen">NextGen</option>
      </select>
    </label>

    <AwsUsageField context={context} field="indexingHours" label={t('Indexing OCU-hours per month', 'Horas OCU de indexación por mes')}
      input={entry.indexingHours} period="month" count={false}
      onChange={(indexingHours, edited) => onChange({ ...entry, indexingHours }, edited)} />
    <AwsUsageField context={context} field="searchHours" label={t('Search OCU-hours per month', 'Horas OCU de búsqueda por mes')}
      input={entry.searchHours} period="month" count={false}
      onChange={(searchHours, edited) => onChange({ ...entry, searchHours }, edited)} />

    <div hidden={entry.pricing !== 'classic'}>
      <AwsNumberField context={context} field="managedStorageGbMonths" label={t('Managed storage (GB-month)', 'Almacenamiento administrado (GB-mes)')}
        draft={entry.managedStorageGbMonths} count={false}
        onChange={(managedStorageGbMonths, edited) => onChange({ ...entry, managedStorageGbMonths }, edited)} />
    </div>

    <div hidden={entry.pricing !== 'nextGen'}>
      <AwsNumberField context={context} field="hotStorageGbMonths" label={t('Hot storage (GB-month)', 'Almacenamiento caliente (GB-mes)')}
        draft={entry.hotStorageGbMonths} count={false}
        onChange={(hotStorageGbMonths, edited) => onChange({ ...entry, hotStorageGbMonths }, edited)} />
      <label className="checkbox-label">
        <input type="checkbox" checked={entry.warmStorage} disabled={context.disabled}
          onChange={event => onChange({ ...entry, warmStorage: event.currentTarget.checked }, true)} />
        {t('Include time series warm storage', 'Incluir almacenamiento templado de series temporales')}
      </label>
      <div hidden={!entry.warmStorage}>
        <AwsNumberField context={context} field="warmStorageGbMonths" label={t('Warm storage (GB-month)', 'Almacenamiento templado (GB-mes)')}
          draft={entry.warmStorageGbMonths} count={false}
          onChange={(warmStorageGbMonths, edited) => onChange({ ...entry, warmStorageGbMonths }, edited)} />
      </div>
    </div>
  </div>;
}
