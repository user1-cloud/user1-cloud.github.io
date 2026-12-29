import type { APIRoute } from 'astro';
import { formatDate, getArticles } from '@/lib/articles';

/** Static client-side search index for the record collection. */
export const GET: APIRoute = async () => {
  const articles = await getArticles();
  const body = articles.map((article) => ({
    id: article.id,
    href: article.href,
    title: article.title,
    titleEn: article.titleEn,
    description: article.description,
    descriptionEn: article.descriptionEn,
    tags: article.tags,
    dirs: [article.dir1, article.dir2].filter((value): value is string => Boolean(value)),
    date: formatDate(article.pubDate),
  }));

  return new Response(JSON.stringify(body), {
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
};