/**
 * Shared i18n types — kept in their own module so the state store can import
 * the `Locale` union without creating a runtime import cycle.
 */

export type Locale = 'zh' | 'en';

export const LOCALES: readonly Locale[] = ['zh', 'en'] as const;

export const DEFAULT_LOCALE: Locale = 'zh';

export function localeTag(locale: Locale): string {
  return locale === 'en' ? 'en' : 'zh-CN';
}

export function isLocale(value: unknown): value is Locale {
  return value === 'zh' || value === 'en';
}
