import { useState } from 'react';
import { AwsNumberField, AwsUsageBasis, AwsUsageField, type AwsFieldContext } from './AwsNumericFields';
import type { Period } from './estimate';
import {
  activeGuardrails,
  guardrailsMeasuredField,
  guardrailsMeasuredFieldLabel,
  type GuardrailSafeguard,
  type GuardrailsEntry,
  type GuardrailsMeasuredSafeguard,
} from './guardrailsCosts';
import { t } from './i18n';

type Props = {
  entry: GuardrailsEntry;
  context: AwsFieldContext;
  onChange: (entry: GuardrailsEntry, edited: boolean) => void;
};

const measuredSafeguards: GuardrailsMeasuredSafeguard[] = [
  'contentFiltering', 'promptAttack', 'deniedTopics', 'sensitiveInformation',
  'contextualGrounding', 'automatedReasoning',
];

export function GuardrailsFields({ entry, context, onChange }: Props) {
  const [basisPeriod, setBasisPeriod] = useState<Period>(() => initialGuardrailsPeriod(entry));
  const active = activeGuardrails(entry);
  const hasCharacterMeters = active.some(safeguard => safeguard !== 'imageFiltering');
  const hasRegularText = active.some(safeguard => safeguard === 'contentFiltering'
    || safeguard === 'promptAttack' || safeguard === 'deniedTopics' || safeguard === 'sensitiveInformation');

  function updateSafeguard(safeguard: GuardrailSafeguard, checked: boolean) {
    const safeguards = checked
      ? [...entry.safeguards, safeguard]
      : entry.safeguards.filter(selected => selected !== safeguard);
    onChange({ ...entry, safeguards }, true);
  }

  function safeguardOption(safeguard: GuardrailSafeguard, label: string, hidden = false) {
    return <label className="checkbox-label" key={safeguard} hidden={hidden}>
      <input
        type="checkbox"
        checked={entry.safeguards.includes(safeguard)}
        disabled={context.disabled}
        onChange={event => updateSafeguard(safeguard, event.currentTarget.checked)}
      />
      {label}
    </label>;
  }

  function updateNumber(field: keyof Pick<GuardrailsEntry,
    'charactersPerCheck' | 'sourceCharactersPerCheck' | 'queryCharactersPerCheck'
    | 'responseCharactersPerCheck' | 'reasoningCharactersPerCheck' | 'reasoningPoliciesPerCheck'>,
  draft: GuardrailsEntry[typeof field], edited: boolean) {
    onChange({ ...entry, [field]: draft }, edited);
  }

  function updateMeasured(safeguard: GuardrailsMeasuredSafeguard, input: GuardrailsEntry['measuredUnits'][GuardrailsMeasuredSafeguard], edited: boolean) {
    onChange({ ...entry, measuredUnits: { ...entry.measuredUnits, [safeguard]: input } }, edited);
  }

  function updateBasis(period: Period) {
    setBasisPeriod(period);
  }

  return <>
    <div className="inference-grid inference-fields guardrails-fields">
      <label className="inference-select" htmlFor={`aws-${context.id}-api`}>
        <span>{t('Guardrails API', 'API de Guardrails')}</span>
        <select id={`aws-${context.id}-api`} value={entry.api} disabled={context.disabled}
          onChange={event => onChange({ ...entry, api: event.currentTarget.value as GuardrailsEntry['api'] }, true)}>
          <option value="configured">{t('Configured Guardrails', 'Guardrails configurados')}</option>
          <option value="inline">InvokeGuardrailChecks</option>
        </select>
      </label>
      <label className="inference-select" htmlFor={`aws-${context.id}-direction`}>
        <span>{t('Check direction', 'Dirección de comprobación')}</span>
        <select id={`aws-${context.id}-direction`} value={entry.direction} disabled={context.disabled}
          onChange={event => onChange({ ...entry, direction: event.currentTarget.value as GuardrailsEntry['direction'] }, true)}>
          <option value="input">{t('Input', 'Entrada')}</option>
          <option value="output">{t('Output', 'Salida')}</option>
        </select>
      </label>
      <label className="inference-select" htmlFor={`aws-${context.id}-text-method`}>
        <span>{t('Text usage', 'Uso de texto')}</span>
        <select id={`aws-${context.id}-text-method`} value={entry.textMethod} disabled={context.disabled}
          onChange={event => onChange({ ...entry, textMethod: event.currentTarget.value as GuardrailsEntry['textMethod'] }, true)}>
          <option value="characters">{t('Characters per check', 'Caracteres por comprobación')}</option>
          <option value="measured">{t('Measured billable units', 'Unidades facturables medidas')}</option>
        </select>
      </label>
    </div>

    <div className="cache-options guardrails-safeguards" hidden={entry.api !== 'configured'}>
      {safeguardOption('contentFiltering', t('Content filtering', 'Filtrado de contenido'))}
      {safeguardOption('deniedTopics', t('Denied topics', 'Temas rechazados'))}
      {safeguardOption('sensitiveInformation', t('Sensitive information', 'Información sensible'))}
      {safeguardOption('contextualGrounding', t('Contextual grounding', 'Fundamentación contextual'), entry.direction !== 'output')}
      {safeguardOption('automatedReasoning', 'Automated Reasoning', entry.direction !== 'output')}
      {safeguardOption('imageFiltering', t('Image filtering', 'Filtrado de imágenes'))}
    </div>
    <div className="cache-options guardrails-safeguards" hidden={entry.api !== 'inline'}>
      {safeguardOption('contentFiltering', t('Content filtering', 'Filtrado de contenido'))}
      {safeguardOption('promptAttack', t('Prompt attack', 'Ataque de prompt'))}
      {safeguardOption('sensitiveInformation', t('Sensitive information', 'Información sensible'))}
    </div>

    <div className="service-inputs guardrails-activity">
      <AwsUsageBasis context={context} period={basisPeriod} onChange={updateBasis} />
      <div className="guardrails-checks" hidden={entry.textMethod !== 'characters' || !hasCharacterMeters}>
        <AwsUsageField
          context={context}
          field="checks"
          label={periodLabel(t('Checks', 'Comprobaciones'), basisPeriod)}
          input={entry.checks}
          period={basisPeriod}
          onChange={(checks, edited) => onChange({ ...entry, checks }, edited)}
        />
      </div>
      <div className="guardrails-character-inputs" hidden={entry.textMethod !== 'characters' || !hasRegularText}>
        <AwsNumberField context={context} field="charactersPerCheck" label={t('Characters per check', 'Caracteres por comprobación')}
          draft={entry.charactersPerCheck}
          onChange={(draft, edited) => updateNumber('charactersPerCheck', draft, edited)} />
      </div>

      <div className="inference-fields guardrails-grounding-inputs" hidden={entry.textMethod !== 'characters' || !active.includes('contextualGrounding')}>
        <AwsNumberField context={context} field="sourceCharactersPerCheck" label={t('Source characters per check', 'Caracteres de origen por comprobación')}
          draft={entry.sourceCharactersPerCheck}
          onChange={(draft, edited) => updateNumber('sourceCharactersPerCheck', draft, edited)} />
        <AwsNumberField context={context} field="queryCharactersPerCheck" label={t('Query characters per check', 'Caracteres de consulta por comprobación')}
          draft={entry.queryCharactersPerCheck}
          onChange={(draft, edited) => updateNumber('queryCharactersPerCheck', draft, edited)} />
        <AwsNumberField context={context} field="responseCharactersPerCheck" label={t('Response characters per check', 'Caracteres de respuesta por comprobación')}
          draft={entry.responseCharactersPerCheck}
          onChange={(draft, edited) => updateNumber('responseCharactersPerCheck', draft, edited)} />
      </div>

      <div className="inference-fields guardrails-reasoning-inputs" hidden={entry.textMethod !== 'characters' || !active.includes('automatedReasoning')}>
        <AwsNumberField context={context} field="reasoningCharactersPerCheck" label={t('Automated Reasoning characters per check', 'Caracteres de Automated Reasoning por comprobación')}
          draft={entry.reasoningCharactersPerCheck}
          onChange={(draft, edited) => updateNumber('reasoningCharactersPerCheck', draft, edited)} />
        <AwsNumberField context={context} field="reasoningPoliciesPerCheck" label={t('Automated Reasoning policies per check', 'Políticas de Automated Reasoning por comprobación')}
          draft={entry.reasoningPoliciesPerCheck}
          onChange={(draft, edited) => updateNumber('reasoningPoliciesPerCheck', draft, edited)} />
      </div>
    </div>

    <div className="guardrails-image-input" hidden={entry.api !== 'configured' || !active.includes('imageFiltering')}>
      <AwsUsageField context={context} field="images" label={periodLabel(t('Images', 'Imágenes'), basisPeriod)}
        input={entry.images} period={basisPeriod}
        onChange={(images, edited) => onChange({ ...entry, images }, edited)} />
    </div>

    <div className="inference-grid guardrails-measured-fields" hidden={entry.textMethod !== 'measured'}>
      {measuredSafeguards.map(safeguard => {
        const applicable = active.includes(safeguard);
        const input = entry.measuredUnits[safeguard];
        return <div key={safeguard} hidden={!applicable}>
          <AwsUsageField
            context={context}
            field={guardrailsMeasuredField[safeguard]}
            label={periodLabel(guardrailsMeasuredFieldLabel[safeguard], basisPeriod)}
            input={input}
            period={basisPeriod}
            onChange={(units, edited) => updateMeasured(safeguard, units, edited)}
          />
        </div>;
      })}
    </div>
  </>;
}

function initialGuardrailsPeriod(entry: GuardrailsEntry): Period {
  const active = activeGuardrails(entry);
  if (entry.textMethod === 'measured') {
    const measured = active.find((safeguard): safeguard is GuardrailsMeasuredSafeguard => safeguard !== 'imageFiltering');
    if (measured) return entry.measuredUnits[measured].period;
  }
  if (active.includes('imageFiltering') && active.length === 1) return entry.images.period;
  return entry.checks.period;
}

function periodLabel(label: string, period: Period): string {
  return `${label} ${t('per', 'por')} ${period === 'task' ? t('task', 'tarea') : t('month', 'mes')}`;
}
