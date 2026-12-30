/**
 * terrain.worker.ts — off-main-thread synthesis for the signal terrain plates
 * (record cards). `renderSignalTerrain` is pure numeric code (~80 ms per 110×140
 * plate on a fast desktop core, several times that on a low-end phone), so it
 * must not run inside the page-swap / morph window.
 */
import { getSignalTerrain, type TerrainArticle, type TerrainOptions } from './terrain';

export interface TerrainWorkerRequest {
  id: number;
  article: TerrainArticle;
  options: TerrainOptions;
}

export interface TerrainWorkerReply {
  id: number;
  width: number;
  height: number;
  pixels: Uint8ClampedArray;
  rivers: ReturnType<typeof getSignalTerrain>['rivers'];
  levels: number;
  tokens: string[];
  signature: string;
  error?: string;
}

self.onmessage = (event: MessageEvent<TerrainWorkerRequest>) => {
  const { id, article, options } = event.data;
  try {
    const result = getSignalTerrain(article, options);
    // The worker's module cache keeps `result.pixels`; transfer a copy so the
    // cached buffer is never detached by the transfer.
    const pixels = new Uint8ClampedArray(result.pixels);
    const reply: TerrainWorkerReply = {
      id,
      width: result.width,
      height: result.height,
      pixels,
      rivers: result.rivers,
      levels: result.levels,
      tokens: result.tokens,
      signature: result.signature,
    };
    (self as unknown as Worker).postMessage(reply, [pixels.buffer]);
  } catch (error) {
    const reply: TerrainWorkerReply = {
      id,
      width: 0,
      height: 0,
      pixels: new Uint8ClampedArray(0),
      rivers: [],
      levels: 0,
      tokens: [],
      signature: '',
      error: String(error),
    };
    (self as unknown as Worker).postMessage(reply);
  }
};