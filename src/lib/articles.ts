/**
 * Server-side article API — the single bridge between the `articles` content
 * collection and everything that renders it (homepage signal gallery, article
 * archive, reader page).
 *
 * Only import this from `.astro` pages or other server code: it pulls in
 * `astro:content`, which has no client-side runtime.
 */

import { getCollection, type CollectionEntry } from 'astro:content';
import type { SignalArticle, SignalSection } from '@/content/signalArticles';
import type { TerrainArticle } from '@/lib/signal/terrain';

export type ArticleEntry = CollectionEntry<'articles'>;

export interface Article {
  id: string;
  title: string;
  titleEn: string;
  description: string;
  descriptionEn: string;
  pubDate: Date;
  updatedDate: Date | null;
  heroImage: string | null;
  dir1: string | null;
  dir2: string | null;
  tags: string[];
  /** `##` sections parsed from the markdown body (used by the terrain generator). */
  sections: SignalSection[];
  /** Rough reading estimate, characters per minute. */
  readingMinutes: number;
  /** Plain-text length used by the about page's readings. */
  charCount: number;
  href: string;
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

export function toArticle(entry: ArticleEntry): Article {
  const data = entry.data;
  return {
    id: entry.id,
    title: data.title,
    titleEn: data.titleEn ?? data.title,
    description: cleanInline(data.description),
    descriptionEn: cleanInline(data.descriptionEn ?? data.description),
    pubDate: data.pubDate,
    updatedDate: data.updatedDate ?? null,
    heroImage: data.heroImage?.trim() ? data.heroImage.trim() : null,
    dir1: data.dir1 ?? null,
    dir2: data.dir2 ?? null,
    tags: [...data.tags],
    sections: extractSections(entry.body),
    readingMinutes: readingMinutes(entry.body),
    charCount: countCharacters(entry.body),
    href: `/articles/${entry.id}/`,
  };
}

/** All published entries, newest first. Drafts are hidden in production builds. */
export async function getSortedEntries(): Promise<ArticleEntry[]> {
  const entries = await getCollection('articles', ({ data }) =>
    import.meta.env.PROD ? !data.draft : true,
  );
  return entries.sort((a, b) => b.data.pubDate.valueOf() - a.data.pubDate.valueOf());
}

export async function getArticles(): Promise<Article[]> {
  return (await getSortedEntries()).map(toArticle);
}

/** Shape the homepage signal gallery and terrain generator consume. */
export function toSignalArticle(article: Article): SignalArticle {
  return {
    id: article.id,
    title: article.title,
    titleEn: article.titleEn,
    excerpt: article.description,
    excerptEn: article.descriptionEn,
    createdAt: article.pubDate.toISOString(),
    tags: article.tags,
    sections: article.sections,
    href: article.href,
  };
}

export function toTerrainArticle(article: Article): TerrainArticle {
  return {
    id: article.id,
    title: article.title,
    tags: article.tags,
    excerpt: article.description,
    sections: article.sections,
  };
}

export async function getSignalArticles(): Promise<SignalArticle[]> {
  return (await getArticles()).map(toSignalArticle);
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

/* — display formatting (server-rendered, locale-stable) — */

const pad = (value: number): string => String(value).padStart(2, '0');

export function formatDate(date: Date): string {
  return `${date.getFullYear()}.${pad(date.getMonth() + 1)}.${pad(date.getDate())}`;
}

export function formatIsoDate(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}
