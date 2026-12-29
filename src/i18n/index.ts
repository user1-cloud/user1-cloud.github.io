import { en } from './en';
import { zh, type MessageKey } from './zh';
import { DEFAULT_LOCALE, localeTag, type Locale } from './types';
import { ui } from '@/state/ui.svelte';
import { isBrowser } from '@/lib/platform';

const dictionaries: Record<Locale, Record<MessageKey, string>> = { zh, en };

/** Translate any key for an explicit locale (used for <title> and SSR helpers). */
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

/** Reactive translate: reads the shared `ui.locale` rune, so templates re-render on switch. */
export function t(key: MessageKey, params?: Record<string, string | number>): string {
  return translate(ui.locale, key, params);
}

/** Keeps <html lang>, per-page document.title and meta description in sync with the active locale. */
export function applyDocumentLocale(locale: Locale): void {
  if (!isBrowser) return;
  const root = document.documentElement;
  root.lang = localeTag(locale);
  const title =
    (locale === 'en' ? root.dataset.titleEn : root.dataset.titleZh) ||
    translate(locale, 'meta.title');
  document.title = title;
  const meta = document.querySelector<HTMLMetaElement>('meta[name="description"]');
  if (meta) {
    const description =
      (locale === 'en' ? root.dataset.descriptionEn : root.dataset.descriptionZh) ||
      translate(locale, 'meta.description');
    meta.setAttribute('content', description);
  }
}

export type { MessageKey, Locale };
export { localeTag };
