import { formatDate, getArticles } from '@/lib/articles';
import { dirLabelFor, getLocaleLabels, labelFor } from '@/lib/contentLocale';
import type { Locale } from '@/i18n/types';

/** Client-side search index for the record collection, localized per route. */
export async function buildSearchIndex(locale: Locale = 'zh') {
  const [articles, labels] = await Promise.all([getArticles(locale), getLocaleLabels()]);
  return articles.map((article) => {
    const tags = article.tags.map((tag) => labelFor(labels, locale, tag));
    const dirs = [article.dir1, article.dir2]
      .filter((value): value is string => Boolean(value))
      .map((dir) => dirLabelFor(labels, locale, dir));
    // Searchable text: localized title / description / labels plus the canonical
    // Chinese tags & categories, so both "diffusion" and "扩散" find the record
    // from either language's index.
    const keywords = [...article.tags, dirLabelFor(labels, 'zh', article.dir1 ?? ''), dirLabelFor(labels, 'zh', article.dir2 ?? '')]
      .filter(Boolean)
      .join(' ');
    return {
      id: article.id,
      href: article.href,
      title: article.title,
      description: article.description,
      tags,
      dirs,
      keywords,
      date: formatDate(article.pubDate),
    };
  });
}

export function searchIndexResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}
