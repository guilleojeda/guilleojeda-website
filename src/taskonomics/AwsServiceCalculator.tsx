import { useState } from 'react';
import { AgentCoreFields } from './AgentCoreFields';
import { GuardrailsFields } from './GuardrailsFields';
import type { AwsFieldContext } from './AwsNumericFields';
import { BdaParserFields, KnowledgeBaseFields } from './KnowledgeRetrievalFields';
import { MemoryFields } from './MemoryFields';
import { NumericField } from './NumericField';
import { OpenSearchFields } from './OpenSearchFields';
import { RelatedAwsCharges, type RelatedAwsCharge } from './RelatedAwsCharges';
import { awsPricingScope, formatAwsRate, type AwsQuote } from './awsPricing';
import {
  awsPricingSource, awsServiceNames, resolveAwsQuote, type AwsService, type AwsServiceEntry,
} from './awsServiceEntries';
import type { AmountResult, Estimate, EstimateItem } from './estimate';
import { t } from './i18n';

export type AwsItem = Extract<EstimateItem, { kind: 'aws' }>;

export function AwsServiceChooser({ id, services, disabled, onAdd }: {
  id: string;
  services: readonly AwsService[];
  disabled: boolean;
  onAdd: (service: AwsService) => void;
}) {
  const [selected, setSelected] = useState<AwsService | ''>('');
  const pickerId = id + '-aws-service';

  return <details className="usage-help aws-service-chooser">
    <summary>{t('Use AWS services', 'Usar servicios de AWS')}</summary>
    <div className="aws-chooser-fields">
      <label className="inference-select" htmlFor={pickerId}>
        <span>{t('AWS service', 'Servicio de AWS')}</span>
        <select id={pickerId} value={selected} disabled={disabled}
          onChange={event => setSelected(event.target.value as AwsService | '')}>
          <option value="" disabled>{t('Choose a service', 'Elegir un servicio')}</option>
          {services.map(service => <option key={service} value={service}>{awsServiceNames[service]}</option>)}
        </select>
      </label>
      <button type="button" className="add-usage" disabled={disabled || !selected}
        onClick={selected ? () => onAdd(selected) : undefined}>
        <span aria-hidden="true">+ </span>{t('Add AWS service', 'Agregar servicio de AWS')}
      </button>
    </div>
  </details>;
}

function PricingDetails({ entry, quote }: { entry: AwsServiceEntry; quote: AwsQuote }) {
  return <details className="usage-help pricing-details aws-pricing-details">
    <summary>{t('Pricing details', 'Detalles de precios')}</summary>
    {quote.variant && <p>{quote.variant}</p>}
    {quote.charges.length > 0 && <dl className="inference-pricing-metadata">
      {quote.charges.map(({ price, inventory }) => <div key={price.label}>
        <dt>{price.label}</dt>
        <dd>{formatAwsRate(price)}{inventory && `, ${t('monthly inventory', 'inventario mensual')}`}</dd>
      </div>)}
    </dl>}
    {quote.details?.map(detail => <p key={detail}>{detail}</p>)}
    <p>{awsPricingScope.currency} / {awsPricingScope.region} / {t('Checked', 'Verificado')} {awsPricingScope.checked}</p>
    <p><a href={awsPricingSource(entry.service)} target="_blank" rel="noreferrer">{t('AWS pricing', 'Precios de AWS')}</a></p>
  </details>;
}

function AwsServiceFields({ entry, context, onChange }: {
  entry: AwsServiceEntry;
  context: AwsFieldContext;
  onChange: (entry: AwsServiceEntry, edited: boolean) => void;
}) {
  switch (entry.service) {
    case 'guardrails': return <GuardrailsFields entry={entry} context={context} onChange={onChange} />;
    case 'memory': return <MemoryFields entry={entry} context={context} onChange={onChange} />;
    case 'knowledgeBase': return <KnowledgeBaseFields entry={entry} context={context} onChange={onChange} />;
    case 'bdaParser': return <BdaParserFields entry={entry} context={context} onChange={onChange} />;
    case 'openSearch': return <OpenSearchFields entry={entry} context={context} onChange={onChange} />;
    default: return <AgentCoreFields entry={entry} context={context} onChange={onChange} />;
  }
}

export function AwsServiceCalculator({ items, quotes, categories, tasksPerMonth, currency, disabled, canRemoveItems, errors,
  onChange, onRemove, onUseKnownCost, onAddRelatedCharge }: {
  items: AwsItem[];
  quotes: Record<string, AwsQuote>;
  categories: Estimate['categories'];
  tasksPerMonth: AmountResult;
  currency: string;
  disabled: boolean;
  canRemoveItems: boolean;
  errors: Record<string, Record<string, string>>;
  onChange: (item: AwsItem, edited: boolean) => void;
  onRemove: (itemId: string) => void;
  onUseKnownCost: (item: AwsItem) => void;
  onAddRelatedCharge: (charge: RelatedAwsCharge) => void;
}) {
  const ordinals: Partial<Record<AwsService, number>> = {};
  return <div className="inference-calculator aws-service-calculator">
    {items.map(item => {
      const service = item.entry.service;
      const ordinal = (ordinals[service] ?? 0) + 1;
      ordinals[service] = ordinal;
      const context: AwsFieldContext = { id: item.id, disabled, tasksPerMonth, errors: errors[item.id] ?? {} };
      const quote = quotes[item.id] ?? resolveAwsQuote(item.entry);
      const foreignCurrency = !disabled && quote.charges.length > 0 && currency !== awsPricingScope.currency;
      const shareId = `aws-${item.id}-share`;
      const updateEntry = (entry: AwsServiceEntry, edited: boolean) => onChange({ ...item, entry }, edited);

      return <fieldset key={item.id} className="inference-entry aws-service-entry">
        <legend>{awsServiceNames[service]}{ordinal > 1 ? ' ' + ordinal : ''}</legend>
        {canRemoveItems && <button type="button" className="text-button remove-usage" disabled={disabled}
          onClick={() => onRemove(item.id)}>{t('Remove item', 'Eliminar elemento')}</button>}
        <AwsServiceFields entry={item.entry} context={context} onChange={updateEntry} />
        {foreignCurrency && <p className="inference-pricing-issue" role="alert">
          {t(`AWS rates are in USD. Choose USD or use a known cost in ${currency}.`, `Las tarifas de AWS están en USD. Elegí USD o usá un costo conocido en ${currency}.`)}
        </p>}
        <PricingDetails entry={item.entry} quote={quote} />
        <RelatedAwsCharges entry={item.entry} categories={categories} disabled={disabled} onAdd={onAddRelatedCharge} />
        <details className="usage-help allocation-help aws-share">
          <summary>{t('Allocate a shared cost', 'Asignar un costo compartido')}</summary>
          <p>{t('Apply the share attributable to this workload once.', 'Aplica una sola vez la participación atribuible a esta carga de trabajo.')}</p>
          <NumericField
            id={shareId}
            label={t('Share attributable to this workload (%)', 'Participación atribuible a esta carga (%)')}
            value={item.share.value}
            invalid={item.share.invalid}
            max={100}
            disabled={disabled}
            error={item.share.touched && !disabled ? context.errors.share : undefined}
            onChange={value => onChange({ ...item, share: { ...item.share, value, invalid: false } }, true)}
            onInvalidInput={() => onChange({ ...item, share: { ...item.share, invalid: true } }, true)}
            onBlur={() => onChange({ ...item, share: { ...item.share, touched: true } }, false)}
          />
        </details>
        <button type="button" className="text-button aws-known-cost" disabled={disabled}
          onClick={() => onUseKnownCost(item)}>{t('Use a known cost', 'Usar un costo conocido')}</button>
      </fieldset>;
    })}
  </div>;
}
