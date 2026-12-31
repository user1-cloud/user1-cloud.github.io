/**
 * Site-wide tag / category translations derived from the paired article files.
 *
 * Rules:
 *  - The Chinese tag/category string is the canonical key everywhere (filtering,
 *    URL `?tags=`, counting, terrain tokens).
 *  - Every English article lists its tags in the same order as the Chinese file;
 *    zipping the two arrays yields the global zh → en label table.
 *  - Any mismatch (length, missing category, conflicting translation) fails the
 *    build loudly instead of silently drifting.
 */

import { getCollection } from 'astro:content';
import type { Locale } from '@/i18n/types';

export interface LocaleLabels {
  /** zh tag → en label */
  tags: Record<string, string>;
  /** zh category (dir1 / dir2) → en label */
  dirs: Record<string, string>;
}

let pending: Promise<LocaleLabels> | null = null;

export function getLocaleLabels(): Promise<LocaleLabels> {
  if (!pending) pending = buildLabels();
  return pending;
}

async function buildLabels(): Promise<LocaleLabels> {
  const [zhEntries, enEntries] = await Promise.all([
    getCollection('articles'),
    getCollection('articlesEn'),
  ]);
  const zhById = new Map(zhEntries.map((entry) => [entry.id, entry]));
  const tags: Record<string, string> = {};
  const dirs: Record<string, string> = {};
  const errors: string[] = [];

  for (const en of enEntries) {
    const zh = zhById.get(en.id);
    if (!zh) {
      errors.push(
        `[i18n] en/${en.id}: no Chinese counterpart (expected src/content/articles/zh/${en.id}.md)`,
      );
      continue;
    }

    const zhTags = zh.data.tags;
    const enTags = en.data.tags;
    if (zhTags.length !== enTags.length) {
      errors.push(
        `[i18n] en/${en.id}: tags count mismatch — zh has ${zhTags.length}, en has ${enTags.length} (must be same length, same order)`,
      );
    } else {
      zhTags.forEach((zhTag, index) => {
        const enTag = (enTags[index] ?? '').trim();
        if (!enTag) {
          errors.push(`[i18n] en/${en.id}: empty English translation for tag "${zhTag}"`);
          return;
        }
        const existing = tags[zhTag];
        if (existing && existing !== enTag) {
          errors.push(
            `[i18n] tag "${zhTag}" translated inconsistently: "${existing}" vs "${enTag}" (en/${en.id})`,
          );
          return;
        }
        tags[zhTag] = enTag;
      });
    }

    for (const field of ['dir1', 'dir2'] as const) {
      const zhValue = zh.data[field]?.trim() ?? '';
      const enValue = en.data[field]?.trim() ?? '';
      if (!zhValue && !enValue) continue;
      if (!zhValue || !enValue) {
        errors.push(
          `[i18n] en/${en.id}: category "${field}" must be present on both sides (zh: "${zhValue}", en: "${enValue}")`,
        );
        continue;
      }
      const existing = dirs[zhValue];
      if (existing && existing !== enValue) {
        errors.push(
          `[i18n] category "${zhValue}" translated inconsistently: "${existing}" vs "${enValue}" (en/${en.id})`,
        );
        continue;
      }
      dirs[zhValue] = enValue;
    }
  }

  if (errors.length > 0) {
    throw new Error(`Article translation table failed validation:\n${errors.join('\n')}`);
  }
  return { tags, dirs };
}

export function labelFor(labels: LocaleLabels, locale: Locale, canonical: string): string {
  if (locale !== 'en') return canonical;
  return labels.tags[canonical] ?? canonical;
}

export function dirLabelFor(labels: LocaleLabels, locale: Locale, canonical: string): string {
  if (locale !== 'en') return canonical;
  return labels.dirs[canonical] ?? canonical;
}
