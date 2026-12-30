/**
 * terrainClient.ts — Promise wrapper around the terrain synthesis.
 *
 * Uses a lazily-created module Worker so the CPU-heavy field synthesis never
 * blocks the main thread (page swap, morph, input, boot exit choreography).
 * Falls back to the synchronous main-thread generator when Workers are
 * unavailable, fail to load, or error at runtime.
 *
 * Results are kept in a main-thread map keyed by `terrainCacheKey` so callers
 * can `peekSignalTerrain()` synchronously once a prefetch has resolved (e.g.
 * the boot phase warms the home SignalGallery terrains in the worker, then the
 * render loop picks them up without recomputing on the main thread).
 */
import {
  getSignalTerrain,
  terrainCacheKey,
  type TerrainArticle,
  type TerrainOptions,
  type TerrainResult,
} from './terrain';
import type { TerrainWorkerReply, TerrainWorkerRequest } from './terrain.worker';

let worker: Worker | null = null;
let workerBroken = false;
let seq = 0;

interface PendingEntry {
  key: string;
  resolve: (result: TerrainResult) => void;
  reject: (error: unknown) => void;
  article: TerrainArticle;
  options: TerrainOptions;
}

const pending = new Map<number, PendingEntry>();
const resolved = new Map<string, TerrainResult>();
const inflight = new Map<string, Promise<TerrainResult>>();

function deliver(entry: PendingEntry, result: TerrainResult): void {
  resolved.set(entry.key, result);
  entry.resolve(result);
}

function settleWithSync(id: number): void {
  const entry = pending.get(id);
  if (!entry) return;
  pending.delete(id);
  try {
    deliver(entry, getSignalTerrain(entry.article, entry.options));
  } catch (error) {
    entry.reject(error);
  }
}

function failWorker(): void {
  workerBroken = true;
  const w = worker;
  worker = null;
  try {
    w?.terminate();
  } catch {
    /* ignore */
  }
  for (const id of [...pending.keys()]) settleWithSync(id);
}

function ensureWorker(): Worker | null {
  if (workerBroken || typeof Worker === 'undefined') return null;
  if (worker) return worker;
  try {
    const w = new Worker(new URL('./terrain.worker.ts', import.meta.url), { type: 'module' });
    w.onmessage = (event: MessageEvent<TerrainWorkerReply>) => {
      const reply = event.data;
      const entry = pending.get(reply.id);
      if (!entry) return;
      pending.delete(reply.id);
      if (reply.error) {
        settleWithSync(reply.id);
        return;
      }
      deliver(entry, {
        width: reply.width,
        height: reply.height,
        pixels: reply.pixels,
        rivers: reply.rivers,
        levels: reply.levels,
        tokens: reply.tokens,
        signature: reply.signature,
      });
    };
    w.onerror = () => failWorker();
    w.onmessageerror = () => failWorker();
    worker = w;
    return w;
  } catch {
    workerBroken = true;
    return null;
  }
}

/** Synchronous cache lookup — never computes. */
export function peekSignalTerrain(
  article: TerrainArticle,
  options: TerrainOptions = {},
): TerrainResult | null {
  return resolved.get(terrainCacheKey(article, options)) ?? null;
}

/**
 * Resolve the deterministic terrain for `article`. Prefers the worker; falls
 * back to the synchronous generator if the worker is unavailable or fails.
 * Rejects only when both paths throw.
 */
export function requestSignalTerrain(
  article: TerrainArticle,
  options: TerrainOptions = {},
): Promise<TerrainResult> {
  const key = terrainCacheKey(article, options);
  const cached = resolved.get(key);
  if (cached) return Promise.resolve(cached);
  const running = inflight.get(key);
  if (running) return running;

  const w = ensureWorker();
  if (!w) {
    try {
      const result = getSignalTerrain(article, options);
      resolved.set(key, result);
      return Promise.resolve(result);
    } catch (error) {
      return Promise.reject(error);
    }
  }
  const id = ++seq;
  const promise = new Promise<TerrainResult>((resolve, reject) => {
    pending.set(id, { key, resolve, reject, article, options });
    // Props from Svelte 5 `$props()` are reactive proxies — structured clone
    // rejects proxies (DataCloneError), so post a plain snapshot instead.
    const request: TerrainWorkerRequest = {
      id,
      article: {
        id: String(article.id),
        title: String(article.title),
        excerpt: String(article.excerpt),
        tags: Array.from(article.tags, (tag) => String(tag)),
        sections: Array.from(article.sections, (section) => ({
          heading: String(section.heading),
          text: String(section.text),
        })),
      },
      options: {
        width: options.width === undefined ? undefined : Number(options.width),
        height: options.height === undefined ? undefined : Number(options.height),
      },
    };
    try {
      w.postMessage(request);
    } catch {
      failWorker();
    }
  });
  inflight.set(key, promise);
  const cleanup = () => {
    if (inflight.get(key) === promise) inflight.delete(key);
  };
  promise.then(cleanup, cleanup);
  return promise;
}

/** Warm the worker + main-thread cache for an upcoming terrain (alias kept for intent). */
export function prefetchSignalTerrain(
  article: TerrainArticle,
  options: TerrainOptions = {},
): Promise<TerrainResult> {
  return requestSignalTerrain(article, options);
}