import { useState } from 'react';
import { AwsNumberField, AwsUsageBasis, AwsUsageField } from './AwsNumericFields';
import type { AwsFieldContext } from './AwsNumericFields';
import type { AgentCoreEntry } from './agentCoreCosts';
import type { Period } from './estimate';
import { t } from './i18n';

export function AgentCoreFields({ entry, context, onChange }: {
  entry: AgentCoreEntry;
  context: AwsFieldContext;
  onChange: (entry: AgentCoreEntry, edited: boolean) => void;
}) {
  const initialPeriod = initialAgentCorePeriod(entry);
  const [basisPeriod, setBasisPeriod] = useState<Period>(initialPeriod);
  const [timeDisplay, setTimeDisplay] = useState<1 | 3600>(
    entry.service === 'runtime' || entry.service === 'browser' || entry.service === 'codeInterpreter'
      ? entry.vcpuTimeUnits
      : 1,
  );
  function usageBasis() {
    return <AwsUsageBasis context={context} period={basisPeriod} onChange={setBasisPeriod} />;
  }

  function timeUnit() {
    return <label className="inference-select" htmlFor={`aws-${context.id}-time-unit`}>
      <span>{t('Resource time unit', 'Unidad de tiempo del recurso')}</span>
      <select
        id={`aws-${context.id}-time-unit`}
        value={timeDisplay}
        disabled={context.disabled}
        onChange={event => setTimeDisplay(Number(event.target.value) as 1 | 3600)}
      >
        <option value={1}>{t('Hours', 'Horas')}</option>
        <option value={3600}>{t('Seconds', 'Segundos')}</option>
      </select>
    </label>;
  }

  function periodLabel(label: string) {
    return `${label} ${t('per', 'por')} ${basisPeriod === 'task' ? t('task', 'tarea') : t('month', 'mes')}`;
  }

  switch (entry.service) {
    case 'gateway':
      return <div className="service-inputs">
        {usageBasis()}
        <AwsUsageField
          context={context}
          field="operations"
          label={periodLabel(t('Ordinary Gateway operations', 'Operaciones ordinarias de Gateway'))}
          hint={t(
            'Count list, invoke, and ping calls. Subtract semantic searches from totals that include them.',
            'Contá las llamadas list, invoke y ping. Restá las búsquedas semánticas de los totales que las incluyan.',
          )}
          input={entry.operations}
          period={basisPeriod}
          onChange={(operations, edited) => onChange({ ...entry, operations }, edited)}
        />
        <label className="checkbox-label">
          <input
            type="checkbox"
            checked={entry.searchesEnabled}
            disabled={context.disabled}
            onChange={event => onChange({ ...entry, searchesEnabled: event.target.checked }, true)}
          />
          {t('Include semantic tool searches', 'Incluir búsquedas semánticas de herramientas')}
        </label>
        <div hidden={!entry.searchesEnabled}>
          <AwsUsageField
            context={context}
            field="searches"
            label={periodLabel(t('Semantic tool-search calls', 'Llamadas de búsqueda semántica de herramientas'))}
            input={entry.searches}
            period={basisPeriod}
            onChange={(searches, edited) => onChange({ ...entry, searches }, edited)}
          />
        </div>
        <label className="checkbox-label">
          <input
            type="checkbox"
            checked={entry.indexingEnabled}
            disabled={context.disabled}
            onChange={event => onChange({ ...entry, indexingEnabled: event.target.checked }, true)}
          />
          {t('Include tool indexing', 'Incluir indexación de herramientas')}
        </label>
        <div hidden={!entry.indexingEnabled}>
          <AwsNumberField
            context={context}
            field="indexedTools"
            label={t('Indexed tools for the full month', 'Herramientas indexadas durante todo el mes')}
            draft={entry.indexedTools}
            onChange={(indexedTools, edited) => onChange({ ...entry, indexedTools }, edited)}
          />
        </div>
      </div>;
    case 'runtime':
      return <div className="service-inputs">
        <label className="inference-select" htmlFor={`aws-${context.id}-runtime-pricing`}>
          <span>{t('Runtime pricing', 'Tarifa de Runtime')}</span>
          <select
            id={`aws-${context.id}-runtime-pricing`}
            value={entry.pricing}
            disabled={context.disabled}
            onChange={event => onChange({ ...entry, pricing: event.target.value as 'v1' | 'v2' }, true)}
          >
            <option value="v1">{t('V1 consumption', 'Consumo V1')}</option>
            <option value="v2">{t('V2 consumption', 'Consumo V2')}</option>
          </select>
        </label>
        {usageBasis()}
        {timeUnit()}
        {computeFields(entry, context, basisPeriod, timeDisplay, onChange)}
      </div>;
    case 'browser':
    case 'codeInterpreter':
      return <div className="service-inputs">
        {usageBasis()}
        {timeUnit()}
        {computeFields(entry, context, basisPeriod, timeDisplay, onChange)}
      </div>;
    case 'identity':
      return <div className="service-inputs">
        <label className="inference-select" htmlFor={`aws-${context.id}-identity-usage`}>
          <span>{t('Identity usage', 'Uso de Identity')}</span>
          <select
            id={`aws-${context.id}-identity-usage`}
            value={entry.usage}
            disabled={context.disabled}
            onChange={event => onChange({ ...entry, usage: event.target.value as 'standalone' | 'included' }, true)}
          >
            <option value="standalone">{t('Standalone', 'Independiente')}</option>
            <option value="included">{t('Through Runtime or Gateway', 'A través de Runtime o Gateway')}</option>
          </select>
        </label>
        {entry.usage === 'standalone' && usageBasis()}
        <div hidden={entry.usage !== 'standalone'}>
          <AwsUsageField
            context={context}
            field="requests"
            label={periodLabel(t('Successful credential requests', 'Solicitudes de credenciales correctas'))}
            input={entry.requests}
            period={basisPeriod}
            onChange={(requests, edited) => onChange({ ...entry, requests }, edited)}
          />
        </div>
      </div>;
    case 'policy':
      return <div className="service-inputs">
        {usageBasis()}
        <AwsUsageField
          context={context}
          field="requests"
          label={periodLabel(t('Authorization requests', 'Solicitudes de autorización'))}
          input={entry.requests}
          period={basisPeriod}
          onChange={(requests, edited) => onChange({ ...entry, requests }, edited)}
        />
      </div>;
    case 'webSearch':
      return <div className="service-inputs">
        {usageBasis()}
        <AwsUsageField
          context={context}
          field="queries"
          label={periodLabel(t('Search queries', 'Consultas de búsqueda'))}
          input={entry.queries}
          period={basisPeriod}
          onChange={(queries, edited) => onChange({ ...entry, queries }, edited)}
        />
      </div>;
    case 'webAnswer':
      return <div className="service-inputs">
        {usageBasis()}
        <AwsUsageField
          context={context}
          field="calls"
          label={periodLabel(t('Web Answer calls', 'Llamadas de Web Answer'))}
          input={entry.calls}
          period={basisPeriod}
          onChange={(calls, edited) => onChange({ ...entry, calls }, edited)}
        />
      </div>;
  }
}

function initialAgentCorePeriod(entry: AgentCoreEntry): Period {
  switch (entry.service) {
    case 'gateway': return entry.operations.period;
    case 'runtime':
    case 'browser':
    case 'codeInterpreter': return entry.vcpuTime.period;
    case 'identity':
    case 'policy': return entry.requests.period;
    case 'webSearch': return entry.queries.period;
    case 'webAnswer': return entry.calls.period;
  }
}

function computeFields(
  entry: Extract<AgentCoreEntry, { service: 'runtime' | 'browser' | 'codeInterpreter' }>,
  context: AwsFieldContext,
  period: Period,
  displayUnits: 1 | 3600,
  onChange: (entry: AgentCoreEntry, edited: boolean) => void,
) {
  const factor = displayUnits === 3600 ? t('seconds', 'segundos') : t('hours', 'horas');
  const periodWord = period === 'task' ? t('task', 'tarea') : t('month', 'mes');
  const label = (resource: string) => `${resource}-${factor} ${t('per', 'por')} ${periodWord}`;
  return <div className="inference-fields">
    <AwsUsageField
      context={context}
      field="vcpuTime"
      label={label('vCPU')}
      input={entry.vcpuTime}
      period={period}
      count={false}
      unit={{ authored: entry.vcpuTimeUnits, display: displayUnits }}
      onChange={(vcpuTime, edited) => onChange({
        ...entry,
        vcpuTime,
        vcpuTimeUnits: edited ? displayUnits : entry.vcpuTimeUnits,
      }, edited)}
    />
    <AwsUsageField
      context={context}
      field="memoryTime"
      label={label(t('Memory GB', 'GB de memoria'))}
      input={entry.memoryTime}
      period={period}
      count={false}
      unit={{ authored: entry.memoryTimeUnits, display: displayUnits }}
      onChange={(memoryTime, edited) => onChange({
        ...entry,
        memoryTime,
        memoryTimeUnits: edited ? displayUnits : entry.memoryTimeUnits,
      }, edited)}
    />
  </div>;
}
