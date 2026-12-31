import type { APIRoute } from 'astro';
import { buildSearchIndex, searchIndexResponse } from '@/lib/searchIndex';

/** English search index — `/en/search-index.json`. */
export const GET: APIRoute = async () => searchIndexResponse(await buildSearchIndex('en'));
