/**
 * Shared types + ordering for the record index page (archive · faceted view).
 * Pure data helpers — no DOM — so both the Astro page and the Svelte island
 * can import them.
 */

import type { Locale } from '@/i18n/types';
import { localePath } from '@/i18n/paths';

export type IndexSortId =
  | 'sort-latest'
  | 'sort-earliest'
  | 'sort-updated'
  | 'sort-shortest'
  | 'sort-longest';

export const INDEX_SORT_IDS: readonly IndexSortId[] = [
  'sort-latest',
  'sort-earliest',
  'sort-updated',
  'sort-shortest',
  'sort-longest',
];

export const DEFAULT_INDEX_SORT: IndexSortId = 'sort-latest';

/** Record index page (archive · faceted view), locale-neutral. */
export const RECORD_INDEX_PATH = '/articles/archive/index/';

/** Localized record index path. */
export function recordIndexPath(locale: Locale = 'zh'): string {
  return localePath(locale, RECORD_INDEX_PATH);
}

/** Deep link into the record index with one canonical tag facet pre-selected (`?tags=`). */
export function recordIndexTagHref(tag: string, locale: Locale = 'zh'): string {
  return `${recordIndexPath(locale)}?tags=${encodeURIComponent(tag)}`;
}

export function isIndexSortId(value: string): value is IndexSortId {
  return (INDEX_SORT_IDS as readonly string[]).includes(value);
}

export interface IndexRecord {
  id: string;
  /** Localized display title. */
  title: string;
  /** Localized URL. */
  href: string;
  /** Publication / last-revision epochs (ms) for sorting. */
  pubTime: number;
  updatedTime: number | null;
  /** Pre-formatted display dates (`YYYY.MM.DD`). */
  dateLabel: string;
  updatedLabel: string | null;
  year: string;
  /** Canonical (Chinese) category / tag keys used for filtering + URL params. */
  dir1: string | null;
  dir2: string | null;
  tags: string[];
  readingMinutes: number;
}

export function sortIndexRecords(records: readonly IndexRecord[], sort: IndexSortId): IndexRecord[] {
  const byPubDesc = (a: IndexRecord, b: IndexRecord) => b.pubTime - a.pubTime;
  const list = [...records];
  switch (sort) {
    case 'sort-earliest':
      list.sort((a, b) => a.pubTime - b.pubTime);
      break;
    case 'sort-updated':
      list.sort((a, b) => {
        const diff = (b.updatedTime ?? b.pubTime) - (a.updatedTime ?? a.pubTime);
        return diff !== 0 ? diff : byPubDesc(a, b);
      });
      break;
    case 'sort-shortest':
      list.sort((a, b) => a.readingMinutes - b.readingMinutes || byPubDesc(a, b));
      break;
    case 'sort-longest':
      list.sort((a, b) => b.readingMinutes - a.readingMinutes || byPubDesc(a, b));
      break;
    case 'sort-latest':
    default:
      list.sort(byPubDesc);
      break;
  }
  return list;
}
