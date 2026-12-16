import { useState } from 'react';
import { AwsNumberField, AwsUsageBasis, AwsUsageField, type AwsFieldContext } from './AwsNumericFields';
import type { KnowledgeBaseEntry, BdaParserEntry } from './knowledgeRetrievalCosts';
import type { Period } from './estimate';
import { t } from './i18n';

type KnowledgeBaseProps = {
  entry: KnowledgeBaseEntry;
  context: AwsFieldContext;
  onChange: (entry: KnowledgeBaseEntry, edited: boolean) => void;
};

type BdaParserProps = {
  entry: BdaParserEntry;
  context: AwsFieldContext;
  onChange: (entry: BdaParserEntry, edited: boolean) => void;
};

export function KnowledgeBaseFields({ entry, context, onChange }: KnowledgeBaseProps) {
  const [basisPeriod, setBasisPeriod] = useState<Period>(() => entry.retrieveCalls.period);

  function periodLabel(label: string) {
    return `${label} ${t('per', 'por')} ${basisPeriod === 'task' ? t('task', 'tarea') : t('month', 'mes')}`;
  }

  const managed = entry.configuration === 'managed';
  const showStandard = managed && entry.retrieval === 'standard';
  const showAgentic = managed && entry.retrieval === 'managed-agentic';
  const showUnderlying = managed && entry.retrieval !== 'standard';

  return <div className="service-inputs knowledge-base-fields">
    <label className="inference-select" htmlFor={`aws-${context.id}-knowledge-base-type`}>
      <span>{t('Knowledge base type', 'Tipo de base de conocimiento')}</span>
      <select
        id={`aws-${context.id}-knowledge-base-type`}
        value={entry.configuration}
        disabled={context.disabled}
        onChange={event => onChange({ ...entry, configuration: event.currentTarget.value as KnowledgeBaseEntry['configuration'] }, true)}
      >
        <option value="managed">{t('Managed', 'Administrada')}</option>
        <option value="customer-managed">{t('Customer-managed', 'Administrada por el cliente')}</option>
      </select>
    </label>

    <div hidden={!managed}>
      <label className="inference-select" htmlFor={`aws-${context.id}-retrieval-option`}>
        <span>{t('Retrieval option', 'Opción de recuperación')}</span>
        <select
          id={`aws-${context.id}-retrieval-option`}
          value={entry.retrieval}
          disabled={context.disabled}
          onChange={event => onChange({ ...entry, retrieval: event.currentTarget.value as KnowledgeBaseEntry['retrieval'] }, true)}
        >
          <option value="standard">{t('Standard retrieval', 'Recuperación estándar')}</option>
          <option value="managed-agentic">{t('Managed agentic retrieval', 'Recuperación agéntica administrada')}</option>
          <option value="custom-agentic">{t('Custom agentic retrieval', 'Recuperación agéntica personalizada')}</option>
        </select>
      </label>
    </div>

    <div hidden={!managed}>
      <AwsNumberField
        context={context}
        field="rawIndexedData"
        label={t('Raw indexed data (GB-month)', 'Datos indexados sin procesar (GB-mes)')}
        draft={entry.rawIndexedData}
        count={false}
        onChange={(rawIndexedData, edited) => onChange({ ...entry, rawIndexedData }, edited)}
      />
    </div>

    <div hidden={!managed}>
      <AwsUsageBasis context={context} period={basisPeriod} onChange={setBasisPeriod} />
    </div>
    <div hidden={!showStandard}>
      <AwsUsageField
        context={context}
        field="retrieveCalls"
        label={periodLabel(t('Retrieve calls', 'Llamadas Retrieve'))}
        input={entry.retrieveCalls}
        period={basisPeriod}
        onChange={(retrieveCalls, edited) => onChange({ ...entry, retrieveCalls }, edited)}
      />
    </div>
    <div hidden={!showUnderlying}>
      <AwsUsageField
        context={context}
        field="underlyingRetrieveCalls"
        label={periodLabel(t('Underlying Retrieve calls', 'Llamadas de Retrieve subyacentes'))}
        input={entry.underlyingRetrieveCalls}
        period={basisPeriod}
        onChange={(underlyingRetrieveCalls, edited) => onChange({ ...entry, underlyingRetrieveCalls }, edited)}
      />
    </div>
    <div hidden={!showAgentic}>
      <AwsUsageField
        context={context}
        field="agenticCalls"
        label={periodLabel(t('Agentic retrieval calls', 'Llamadas de recuperación agéntica'))}
        input={entry.agenticCalls}
        period={basisPeriod}
        onChange={(agenticCalls, edited) => onChange({ ...entry, agenticCalls }, edited)}
      />
    </div>
  </div>;
}

export function BdaParserFields({ entry, context, onChange }: BdaParserProps) {
  const [basisPeriod, setBasisPeriod] = useState<Period>(() => entry.pages.period);
  const periodWord = basisPeriod === 'task' ? 'task' : 'month';

  return <div className="service-inputs bda-parser-fields">
    <AwsUsageBasis context={context} period={basisPeriod} onChange={setBasisPeriod} />
    <AwsUsageField
      context={context}
      field="pages"
    label={`${t('Parsed pages', 'Páginas analizadas')} ${t('per', 'por')} ${periodWord === 'task' ? t('task', 'tarea') : t('month', 'mes')}`}
      input={entry.pages}
      period={basisPeriod}
      onChange={(pages, edited) => onChange({ ...entry, pages }, edited)}
    />
  </div>;
}
