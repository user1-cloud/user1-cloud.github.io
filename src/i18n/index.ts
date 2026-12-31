import { en } from './en';
import { zh, type MessageKey } from './zh';
import { DEFAULT_LOCALE, localeTag, type Locale } from './types';

const dictionaries: Record<Locale, Record<MessageKey, string>> = { zh, en };

/** Translate any key for an explicit locale (build-time SSR helpers and islands alike). */
export function translate(
  locale: Locale,
  key: MessageKey,
  params?: Record<string, string | number>,
): string {
  const table = dictionaries[locale] ?? dictionaries[DEFAULT_LOCALE];
  const template = table[key] ?? dictionaries[DEFAULT_LOCALE][key] ?? key;
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (_match, name: string) =>
    name in params ? String(params[name]) : `{${name}}`,
  );
}

/** Locale of the document currently open in the browser (route-decided, server-rendered). */
export function documentLocale(): Locale {
  if (typeof document === 'undefined') return DEFAULT_LOCALE;
  return document.documentElement.lang.toLowerCase().startsWith('en') ? 'en' : DEFAULT_LOCALE;
}

export type { MessageKey, Locale };
export { localeTag };
