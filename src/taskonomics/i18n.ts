// Astro serves a separate document for each language. No estimate crosses documents.
export const es = typeof document !== 'undefined' && document.documentElement.lang === 'es';
export const locale = es ? 'es-AR' : 'en-US';

export function t(english: string, spanish: string): string {
  return es ? spanish : english;
}

export function localDecimal(canonical: string): string {
  return es ? canonical.replace('.', ',') : canonical;
}
