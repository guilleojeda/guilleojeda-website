import { t } from './i18n';

export const infrastructureCategories = [
  'APIs and events',
  'Observability',
  'Audio and language processing',
  'Supporting charges',
  'Execution and orchestration',
  'State and caching',
  'Other',
] as const;

export type InfrastructureCategory = typeof infrastructureCategories[number];

export const infrastructureCategoryLabels: Record<InfrastructureCategory, string> = {
  'APIs and events': t('APIs and events', 'API y eventos'),
  Observability: t('Observability', 'Observabilidad'),
  'Audio and language processing': t('Audio and language processing', 'Procesamiento de audio y lenguaje'),
  'Supporting charges': t('Supporting charges', 'Cargos de apoyo'),
  'Execution and orchestration': t('Execution and orchestration', 'Ejecución y orquestación'),
  'State and caching': t('State and caching', 'Estado y caché'),
  Other: t('Other', 'Otro'),
};

export function retrievalCategoryLabel(category: 'Specialized retrieval' | 'Other'): string {
  return category === 'Specialized retrieval'
    ? t('Specialized retrieval', 'Recuperación especializada')
    : t('Other', 'Otro');
}

export const infrastructureCategoryExamples: Record<Exclude<InfrastructureCategory, 'Other'>, string> = {
  'APIs and events': 'API Gateway, EventBridge, SQS, SNS.',
  Observability: t(
    'CloudWatch logs, metrics and traces, X-Ray, and agent telemetry.',
    'Logs, métricas y trazas de CloudWatch, X-Ray y telemetría de agentes.',
  ),
  'Audio and language processing': t(
    'Transcribe, Polly, Translate, Comprehend.',
    'Transcribe, Polly, Translate, Comprehend.',
  ),
  'Supporting charges': t(
    'Storage, networking, data transfer and security.',
    'Almacenamiento, redes, transferencia de datos y seguridad.',
  ),
  'Execution and orchestration': t(
    'Lambda, Step Functions, ECS/Fargate, EC2.',
    'Lambda, Step Functions, ECS/Fargate, EC2.',
  ),
  'State and caching': t(
    'DynamoDB, ElastiCache or Valkey.',
    'DynamoDB, ElastiCache o Valkey.',
  ),
};
