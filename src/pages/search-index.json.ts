import type { APIRoute } from 'astro';
import { buildSearchIndex, searchIndexResponse } from '@/lib/searchIndex';

/** Chinese (default locale) search index — `/search-index.json`. */
export const GET: APIRoute = async () => searchIndexResponse(await buildSearchIndex('zh'));
