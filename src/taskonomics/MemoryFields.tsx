import { useState } from 'react';
import { AwsNumberField, AwsUsageBasis, AwsUsageField, type AwsFieldContext } from './AwsNumericFields';
import type { MemoryEntry } from './memoryCosts';
import type { Period } from './estimate';
import { t } from './i18n';

export function MemoryFields({ entry, context, onChange }: {
  entry: MemoryEntry;
  context: AwsFieldContext;
  onChange: (entry: MemoryEntry, edited: boolean) => void;
}) {
  const [basisPeriod, setBasisPeriod] = useState<Period>(() => initialPeriod(entry));
  const basisLabel = (name: string) => `${name} ${t('per', 'por')} ${basisPeriod === 'task' ? t('task', 'tarea') : t('month', 'mes')}`;

  return <div className="service-inputs memory-fields">
    <label className="checkbox-label">
      <input type="checkbox" checked={entry.shortTerm} disabled={context.disabled}
        onChange={event => onChange({ ...entry, shortTerm: event.currentTarget.checked }, true)} />
      {t('Include short-term memory', 'Incluir memoria de corto plazo')}
    </label>

    <label className="checkbox-label">
      <input type="checkbox" checked={entry.longTerm} disabled={context.disabled}
        onChange={event => onChange({ ...entry, longTerm: event.currentTarget.checked }, true)} />
      {t('Include long-term memory', 'Incluir memoria de largo plazo')}
    </label>

    <div hidden={!entry.shortTerm && !entry.longTerm}>
      <AwsUsageBasis context={context} period={basisPeriod} onChange={setBasisPeriod} />
    </div>

    <div hidden={!entry.shortTerm}>
      <div className="service-inputs">
        <label className="inference-select" htmlFor={`aws-${context.id}-short-term-usage`}>
          <span>{t('Short-term usage', 'Uso de corto plazo')}</span>
          <select id={`aws-${context.id}-short-term-usage`} value={entry.usage} disabled={context.disabled}
            onChange={event => onChange({ ...entry, usage: event.currentTarget.value as MemoryEntry['usage'] }, true)}>
            <option value="typical">{t('Typical events', 'Eventos típicos')}</option>
            <option value="billed">{t('Billed GB', 'GB facturables')}</option>
          </select>
        </label>
        <div className="inference-fields" hidden={entry.usage !== 'typical'}>
          <AwsUsageField context={context} field="writtenEvents" label={basisLabel(t('Events written', 'Eventos escritos'))}
            input={entry.writtenEvents} period={basisPeriod}
            onChange={(writtenEvents, edited) => onChange({ ...entry, writtenEvents }, edited)} />
          <AwsUsageField context={context} field="readEvents" label={basisLabel(t('Events read', 'Eventos leídos'))}
            input={entry.readEvents} period={basisPeriod}
            onChange={(readEvents, edited) => onChange({ ...entry, readEvents }, edited)} />
          <AwsNumberField context={context} field="typicalWrittenKb" label={t('Typical written event size (KB)', 'Tamaño típico del evento escrito (KB)')}
            draft={entry.typicalWrittenKb} count={false}
            onChange={(typicalWrittenKb, edited) => onChange({ ...entry, typicalWrittenKb }, edited)} />
          <AwsNumberField context={context} field="typicalReadKb" label={t('Typical read event size (KB)', 'Tamaño típico del evento leído (KB)')}
            draft={entry.typicalReadKb} count={false}
            onChange={(typicalReadKb, edited) => onChange({ ...entry, typicalReadKb }, edited)} />
        </div>

        <div className="inference-fields" hidden={entry.usage !== 'billed'}>
          <AwsUsageField context={context} field="billedWrittenGb" label={basisLabel(t('Billable GB written', 'GB facturables escritos'))}
            input={entry.billedWrittenGb} period={basisPeriod} count={false}
            onChange={(billedWrittenGb, edited) => onChange({ ...entry, billedWrittenGb }, edited)} />
          <AwsUsageField context={context} field="billedReadGb" label={basisLabel(t('Billable GB read', 'GB facturables leídos'))}
            input={entry.billedReadGb} period={basisPeriod} count={false}
            onChange={(billedReadGb, edited) => onChange({ ...entry, billedReadGb }, edited)} />
        </div>

        <label className="checkbox-label">
          <input type="checkbox" checked={entry.shortTermStorage} disabled={context.disabled}
            onChange={event => onChange({ ...entry, shortTermStorage: event.currentTarget.checked }, true)} />
          {t('Include short-term storage', 'Incluir almacenamiento de corto plazo')}
        </label>
        <div hidden={!entry.shortTermStorage}>
          <AwsNumberField context={context} field="storedShortTermGbMonths"
            label={t('Stored short-term data (GB-month)', 'Datos almacenados de corto plazo (GB-mes)')} draft={entry.storedShortTermGbMonths} count={false}
            onChange={(storedShortTermGbMonths, edited) => onChange({ ...entry, storedShortTermGbMonths }, edited)} />
        </div>
      </div>
    </div>

    <div hidden={!entry.longTerm}>
      <div className="service-inputs">
        <label className="inference-select" htmlFor={`aws-${context.id}-storage-strategy`}>
          <span>{t('Storage strategy', 'Estrategia de almacenamiento')}</span>
          <select id={`aws-${context.id}-storage-strategy`} value={entry.strategy} disabled={context.disabled}
            onChange={event => onChange({ ...entry, strategy: event.currentTarget.value as MemoryEntry['strategy'] }, true)}>
            <option value="built-in">{t('Built-in', 'Integrada')}</option>
            <option value="custom">{t('Override or self-managed', 'Personalizada o autogestionada')}</option>
          </select>
        </label>
        <AwsNumberField context={context} field="storedLongTermRecordMonths"
          label={t('Stored long-term records (record-months)', 'Registros almacenados de largo plazo (registros-mes)')} draft={entry.storedLongTermRecordMonths} count={false}
          onChange={(storedLongTermRecordMonths, edited) => onChange({ ...entry, storedLongTermRecordMonths }, edited)} />
        <AwsUsageField context={context} field="retrievalRequests"
          label={basisLabel(t('Long-term retrieval requests', 'Solicitudes de recuperación de largo plazo'))} input={entry.retrievalRequests} period={basisPeriod}
          onChange={(retrievalRequests, edited) => onChange({ ...entry, retrievalRequests }, edited)} />
      </div>
    </div>
  </div>;
}

function initialPeriod(entry: MemoryEntry): Period {
  if (entry.shortTerm) {
    return entry.usage === 'typical' ? entry.writtenEvents.period : entry.billedWrittenGb.period;
  }
  return entry.retrievalRequests.period;
}
