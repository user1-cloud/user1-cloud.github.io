/**
 * Server-side article API — the single bridge between the `articles` /
 * `articlesEn` content collections and everything that renders them.
 *
 * - `src/content/articles/zh/<slug>.md` is the canonical record (dates, draft
 *   state, terrain, stats). `src/content/articles/en/<slug>.md` is the optional
 *   English translation, paired by file name.
 * - `getArticles(locale)` returns that locale's view: translated fields when an
 *   English file exists, otherwise the Chinese record flagged `translated: false`
 *   (the English route still renders it, falling back to the Chinese body).
 *
 * Only import this from `.astro` pages or other server code: it pulls in
 * `astro:content`, which has no client-side runtime.
 */

import { getCollection, type CollectionEntry } from 'astro:content';
import type { SignalArticle, SignalSection } from '@/content/signalArticles';
import type { TerrainArticle } from '@/lib/signal/terrain';
import type { Locale } from '@/i18n/types';
import { localePath } from '@/i18n/paths';

export type ArticleEntry = CollectionEntry<'articles'>;
export type ArticleEntryEn = CollectionEntry<'articlesEn'>;

export interface Article {
  id: string;
  locale: Locale;
  title: string;
  description: string;
  pubDate: Date;
  updatedDate: Date | null;
  heroImage: string | null;
  /** Canonical (Chinese) categories / tags — used for filtering and URLs. */
  dir1: string | null;
  dir2: string | null;
  tags: string[];
  /** `##` sections of the body in this locale (used for the reader outline). */
  sections: SignalSection[];
  /** Canonical Chinese terrain payload — identical in both locales. */
  terrain: TerrainArticle;
  /** Rough reading estimate of this locale's body. */
  readingMinutes: number;
  /** Plain-text length of this locale's body. */
  charCount: number;
  /** Localized URL (`/articles/<slug>/` or `/en/articles/<slug>/`). */
  href: string;
  /** False when the English route falls back to the Chinese original. */
  translated: boolean;
  /** Entry whose markdown body is rendered on the page. */
  entry: ArticleEntry | ArticleEntryEn;
}

const WORDS_PER_MINUTE = 340;
const CJK_RANGE = /[\u3400-\u9fff\u3000-\u303f\uff00-\uffef]/g;

const cleanInline = (text: string): string =>
  text
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\[[^\]]*\]/g, '$1')
    .replace(/[*_`~>#]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

const cleanBlock = (text: string): string =>
  text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/^\s*\d+\.\s+/gm, '')
    .trim();

/** Split a markdown body on `##` headings into heading/text sections. */
export function extractSections(body: string | undefined): SignalSection[] {
  if (!body) return [];
  const lines = body.split(/\r?\n/);
  const sections: SignalSection[] = [];
  let heading = '';
  let buffer: string[] = [];

  const flush = () => {
    // The lead-in before the first `##` is not a section — the reader page
    // builds its outline from `##` headings only, so an anonymous "正文"
    // entry here would shift every anchor by one.
    if (!heading) return;
    const text = cleanBlock(cleanInline(buffer.join(' ')));
    sections.push({ heading, text });
  };

  for (const raw of lines) {
    const line = raw.trim();
    const match = /^(#{1,3})\s+(.+)$/.exec(line);
    if (match && match[1] === '##') {
      flush();
      heading = cleanInline(match[2] ?? '');
      buffer = [];
    } else if (match && match[1] === '#') {
      // Skip a leading H1 — the reader page renders the title itself.
      continue;
    } else {
      buffer.push(line);
    }
  }
  flush();
  return sections;
}

function countCharacters(body: string | undefined): number {
  if (!body) return 0;
  const plain = cleanBlock(cleanInline(body));
  const cjk = plain.match(CJK_RANGE)?.length ?? 0;
  const latin = plain.replace(CJK_RANGE, ' ').split(/\s+/).filter(Boolean).length;
  return cjk + latin;
}

function readingMinutes(body: string | undefined): number {
  return Math.max(1, Math.round(countCharacters(body) / WORDS_PER_MINUTE));
}

function baseRecord(entry: ArticleEntry): Article {
  const data = entry.data;
  const description = cleanInline(data.description);
  const sections = extractSections(entry.body);
  const terrain: TerrainArticle = {
    id: entry.id,
    title: data.title,
    tags: [...data.tags],
    excerpt: description,
    sections,
  };
  return {
    id: entry.id,
    locale: 'zh',
    title: data.title,
    description,
    pubDate: data.pubDate,
    updatedDate: data.updatedDate ?? null,
    heroImage: data.heroImage?.trim() ? data.heroImage.trim() : null,
    dir1: data.dir1 ?? null,
    dir2: data.dir2 ?? null,
    tags: [...data.tags],
    sections,
    terrain,
    readingMinutes: readingMinutes(entry.body),
    charCount: countCharacters(entry.body),
    href: `/articles/${entry.id}/`,
    translated: true,
    entry,
  };
}

/** All published Chinese records, newest first. Drafts are hidden in production builds. */
export async function getZhArticles(): Promise<Article[]> {
  const entries = await getCollection(
    'articles',
    ({ data }) => !import.meta.env.PROD || !data.draft,
  );
  return entries
    .sort((a, b) => b.data.pubDate.valueOf() - a.data.pubDate.valueOf())
    .map(baseRecord);
}

/** Locale-aware article list, newest first. */
export async function getArticles(locale: Locale = 'zh'): Promise<Article[]> {
  const zhArticles = await getZhArticles();
  if (locale === 'zh') return zhArticles;

  const enEntries = await getCollection('articlesEn');
  const enById = new Map(enEntries.map((entry) => [entry.id, entry]));

  return zhArticles.map((base) => {
    const en = enById.get(base.id);
    const href = localePath('en', base.href);
    if (!en) {
      return { ...base, locale: 'en' as const, href, translated: false };
    }
    const description = cleanInline(en.data.description);
    return {
      ...base,
      locale: 'en' as const,
      title: en.data.title,
      description,
      sections: extractSections(en.body),
      readingMinutes: readingMinutes(en.body),
      charCount: countCharacters(en.body),
      href,
      translated: true,
      entry: en,
    };
  });
}

/* — display formatting (server-rendered, locale-stable) — */

const pad = (value: number): string => String(value).padStart(2, '0');

export function formatDate(date: Date): string {
  return `${date.getFullYear()}.${pad(date.getMonth() + 1)}.${pad(date.getDate())}`;
}

export function formatIsoDate(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Shape the homepage signal gallery and terrain generator consume. */
export function toSignalArticle(article: Article): SignalArticle {
  return {
    id: article.id,
    title: article.title,
    excerpt: article.description,
    createdAt: article.pubDate.toISOString(),
    tags: article.tags,
    sections: article.sections,
    href: article.href,
    terrain: article.terrain,
  };
}

/** Canonical terrain payload (always the Chinese record so switching language never reshapes it). */
export function toTerrainArticle(article: Article): TerrainArticle {
  return article.terrain;
}

export async function getSignalArticles(locale: Locale = 'zh'): Promise<SignalArticle[]> {
  return (await getArticles(locale)).map(toSignalArticle);
}

export interface ArticleArchiveGroup {
  year: number;
  articles: Article[];
}

/** Articles grouped by publication year, newest year first. */
export function groupByYear(articles: Article[]): ArticleArchiveGroup[] {
  const groups: ArticleArchiveGroup[] = [];
  for (const article of articles) {
    const year = article.pubDate.getFullYear();
    const current = groups[groups.length - 1];
    if (current && current.year === year) current.articles.push(article);
    else groups.push({ year, articles: [article] });
  }
  return groups;
}
