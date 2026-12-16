import { agentCoreQuote, createAgentCoreEntry, type AgentCoreEntry } from './agentCoreCosts';
import { createGuardrailsEntry, guardrailsQuote, type GuardrailsEntry } from './guardrailsCosts';
import { createMemoryEntry, memoryQuote, type MemoryEntry } from './memoryCosts';
import {
  bdaParserQuote, createBdaParserEntry, createKnowledgeBaseEntry, knowledgeBaseQuote, type BdaParserEntry, type KnowledgeBaseEntry,
} from './knowledgeRetrievalCosts';
import { createOpenSearchEntry, openSearchQuote, type OpenSearchEntry } from './openSearchCosts';
import { awsPricingScope } from './awsPricing';
import type { CategoryId } from './estimate';
import { t } from './i18n';

export type AwsServiceEntry = AgentCoreEntry | GuardrailsEntry | MemoryEntry | KnowledgeBaseEntry | BdaParserEntry | OpenSearchEntry;
export type AwsService = AwsServiceEntry['service'];

export const awsServiceNames: Record<AwsService, string> = {
  gateway: 'AgentCore Gateway',
  runtime: 'AgentCore Runtime',
  browser: 'AgentCore Browser',
  codeInterpreter: 'AgentCore Code Interpreter',
  identity: 'AgentCore Identity',
  policy: 'AgentCore Policy',
  webSearch: 'AgentCore Web Search',
  webAnswer: 'AgentCore Web Answer',
  guardrails: 'Bedrock Guardrails',
  memory: 'AgentCore Memory',
  knowledgeBase: t('Bedrock Knowledge Base', 'Base de conocimiento de Bedrock'),
  bdaParser: t('Bedrock Data Automation parser', 'Parser de Bedrock Data Automation'),
  openSearch: 'OpenSearch Serverless',
};

export const awsServicesByCategory: Partial<Record<CategoryId, readonly AwsService[]>> = {
  infrastructure: ['gateway', 'runtime', 'browser', 'codeInterpreter', 'identity'],
  findingInformation: ['webSearch', 'webAnswer', 'memory', 'knowledgeBase', 'openSearch'],
  automatedChecks: ['guardrails', 'policy'],
};

export function createAwsServiceEntry(service: AwsService): AwsServiceEntry {
  switch (service) {
    case 'guardrails': return createGuardrailsEntry();
    case 'memory': return createMemoryEntry();
    case 'knowledgeBase': return createKnowledgeBaseEntry();
    case 'bdaParser': return createBdaParserEntry();
    case 'openSearch': return createOpenSearchEntry();
    default: return createAgentCoreEntry(service);
  }
}

export function resolveAwsQuote(entry: AwsServiceEntry) {
  switch (entry.service) {
    case 'guardrails': return guardrailsQuote(entry);
    case 'memory': return memoryQuote(entry);
    case 'knowledgeBase': return knowledgeBaseQuote(entry);
    case 'bdaParser': return bdaParserQuote(entry);
    case 'openSearch': return openSearchQuote(entry);
    default: return agentCoreQuote(entry);
  }
}

export function awsPricingSource(service: AwsService): string {
  switch (service) {
    case 'guardrails':
    case 'knowledgeBase':
    case 'bdaParser': return awsPricingScope.bedrockSource;
    case 'openSearch': return awsPricingScope.openSearchSource;
    default: return awsPricingScope.agentCoreSource;
  }
}
