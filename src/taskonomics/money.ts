import type { Decimal } from './calculations';
import { locale } from './i18n';

export function currencySymbol(currency: string): string {
  return new Intl.NumberFormat(locale, { style: 'currency', currency })
    .formatToParts(0)
    .filter(part => part.type === 'currency')
    .map(part => part.value)
    .join('');
}

export function formatMoney(value: Decimal | null, currency: string): string {
  if (value === null || !value.isFinite()) return '—';
  const ordinary = new Intl.NumberFormat(locale, { style: 'currency', currency });
  // Default currency formatting always resolves fraction digits; Intl's shared type is optional.
  const digits = ordinary.resolvedOptions().maximumFractionDigits!;
  const magnitude = value.abs();
  // Intl accepts a decimal string and can round it directly without converting to a float.
  const decimalText = value.toString() as `${number}`;
  if (magnitude.isZero() || magnitude.gte(`5e-${digits + 1}`)) return ordinary.format(decimalText);

  // Very small task costs must not look free. Keep the same rule in the UI and exports.
  const precise = new Intl.NumberFormat(locale, {
    style: 'currency', currency,
    minimumFractionDigits: digits,
    maximumFractionDigits: 6,
  });
  if (magnitude.lt('0.000001')) {
    return value.gt(0) ? `< ${precise.format('0.000001')}` : `> ${precise.format('-0.000001')}`;
  }
  return precise.format(decimalText);
}
