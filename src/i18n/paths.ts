/**
 * Route helpers for the URL-based locales:
 *   zh (default) → no prefix          e.g. /articles/foo/
 *   en           → /en prefix         e.g. /en/articles/foo/
 */

import type { Locale } from './types';

export const EN_PREFIX = '/en';

export function isEnPath(pathname: string): boolean {
  return pathname === EN_PREFIX || pathname.startsWith(`${EN_PREFIX}/`);
}

/** Strip the `/en` prefix: returns the locale and the locale-neutral path. */
export function splitLocalePath(pathname: string): { locale: Locale; rest: string } {
  if (isEnPath(pathname)) {
    const rest = pathname.slice(EN_PREFIX.length);
    return { locale: 'en', rest: rest === '' ? '/' : rest };
  }
  return { locale: 'zh', rest: pathname === '' ? '/' : pathname };
}

export function localeOfPath(pathname: string): Locale {
  return splitLocalePath(pathname).locale;
}

/** Prefix an absolute site path for the given locale (idempotent, leaves external/hash links alone). */
export function localePath(locale: Locale, path: string): string {
  if (!path.startsWith('/') || path.startsWith('//')) return path;
  const [pathPart, suffix = ''] = splitSuffix(path);
  if (locale === 'en') {
    if (isEnPath(pathPart)) return `${pathPart}${suffix}`;
    return `${pathPart === '/' ? `${EN_PREFIX}/` : `${EN_PREFIX}${pathPart}`}${suffix}`;
  }
  if (isEnPath(pathPart)) {
    const rest = pathPart.slice(EN_PREFIX.length);
    return `${rest === '' ? '/' : rest}${suffix}`;
  }
  return `${pathPart}${suffix}`;
}

/** The same page in the other locale, keeping query + hash. */
export function switchLocalePath(pathname: string, search = '', hash = ''): string {
  const { locale, rest } = splitLocalePath(pathname);
  const other: Locale = locale === 'en' ? 'zh' : 'en';
  return `${localePath(other, rest)}${search}${hash}`;
}

/** The same page in the opposite locale for the current browser location. */
export function switchLocaleHref(location: { pathname: string; search: string; hash: string }): string {
  return switchLocalePath(location.pathname, location.search, location.hash);
}

function splitSuffix(path: string): [string, string?] {
  const index = path.search(/[?#]/);
  if (index === -1) return [path];
  return [path.slice(0, index), path.slice(index)];
}
