/**
 * Article terrain → triangle mesh.
 *
 * Turns the same deterministic height field that paints the 2D signal-terrain
 * thumbnails into a regular triangle grid compatible with the wireframe
 * renderer (`MeshData` = positions + triangle indices, nothing else):
 *
 *   height field (buildTerrainField, normalized 0..1)
 *        │  bilinear resample on a cols × rows lattice
 *        ▼
 *   vertices  = cols × rows
 *   triangles = 2 × (cols-1) × (rows-1)   (one alternating diagonal per cell)
 *   edges     = grid edges + 1 diagonal per cell   (all unique)
 *
 * Default lattice is 65 × 101 = 6,565 vertices — exactly the RT-65
 * telescope's vertex count (`buildRadioTelescope().vertexCount`), so for the
 * article-page `MorphRenderer` (which pairs equal-count meshes) the telescope
 * → terrain morph needs no padding on either side: every vertex can be paired
 * one-to-one. This 1:1 premise belongs to that renderer only; the site-wide
 * background Stage morph pairs arbitrary vertex counts through `stageCore`'s
 * dynamic slot mapping (many-to-one / one-to-many).
 */

import type { MeshData } from '../telescope/mesh';
import { buildTerrainField, type TerrainArticle } from './terrain';

export interface TerrainMeshOptions {
  /** Lattice columns. Default 65. */
  cols?: number;
  /** Lattice rows. Default 101 (65 × 101 = 6,565 = telescope vertex count). */
  rows?: number;
  /** World width along X. Default 10.2. */
  width?: number;
  /** World depth along Z. Default 12.75 (≈ 4:5, the plate aspect ratio). */
  depth?: number;
  /** World height of the full 0..1 relief range. Default 3.4. */
  elevation?: number;
  /** World Y of height 0. Default -1.55. */
  baseY?: number;
  /**
   * 0..1 blend towards contour-terraced heights (quantized to the field's
   * `levels`). Keeps some organic slope while giving read-at-a-glance plateaus.
   */
  terrace?: number;
  /** Source height-field resolution before resampling. Default 192 × 240. */
  fieldWidth?: number;
  fieldHeight?: number;
}

export interface TerrainPeakWorld {
  x: number;
  y: number;
  z: number;
  /** Normalized field height (0..1). */
  height: number;
}

export interface TerrainMeshModel {
  kind: 'terrain';
  mesh: MeshData;
  cols: number;
  rows: number;
  width: number;
  depth: number;
  /** World-space bounds, handy for camera framing without rescanning vertices. */
  bounds: { minY: number; maxY: number };
  /** Peaks mapped from the field into the mesh's world coordinates. */
  peaks: TerrainPeakWorld[];
  vertexCount: number;
  triangleCount: number;
  edgeCount: number;
}

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

/** Bilinear lookup on the normalized height field, `u`/`v` in 0..1. */
function sampleField(
  data: Float32Array,
  width: number,
  height: number,
  u: number,
  v: number,
): number {
  const fx = clamp(u, 0, 1) * (width - 1);
  const fy = clamp(v, 0, 1) * (height - 1);
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const x1 = Math.min(width - 1, x0 + 1);
  const y1 = Math.min(height - 1, y0 + 1);
  const tx = fx - x0;
  const ty = fy - y0;
  const a = data[y0 * width + x0]!;
  const b = data[y0 * width + x1]!;
  const c = data[y1 * width + x0]!;
  const d = data[y1 * width + x1]!;
  return (a + (b - a) * tx) * (1 - ty) + (c + (d - c) * tx) * ty;
}

export function buildTerrainMesh(
  article: TerrainArticle,
  options: TerrainMeshOptions = {},
): TerrainMeshModel {
  const cols = Math.max(2, Math.floor(options.cols ?? 65));
  const rows = Math.max(2, Math.floor(options.rows ?? 101));
  const width = options.width ?? 10.2;
  const depth = options.depth ?? 12.75;
  const elevation = options.elevation ?? 3.4;
  const baseY = options.baseY ?? -1.55;
  const terrace = clamp(options.terrace ?? 0.55, 0, 1);
  const fieldWidth = options.fieldWidth ?? 192;
  const fieldHeight = options.fieldHeight ?? 240;

  const field = buildTerrainField(article, fieldWidth, fieldHeight);
  const levels = Math.max(2, field.levels);

  const vertexCount = cols * rows;
  const positions = new Float32Array(vertexCount * 3);
  let minY = Infinity;
  let maxY = -Infinity;

  for (let r = 0; r < rows; r += 1) {
    const v = r / (rows - 1);
    const z = (v - 0.5) * depth;
    for (let c = 0; c < cols; c += 1) {
      const u = c / (cols - 1);
      const x = (u - 0.5) * width;
      const raw = sampleField(field.data, fieldWidth, fieldHeight, u, v);
      const stepped = Math.round(raw * levels) / levels;
      const h = raw + (stepped - raw) * terrace;
      const y = baseY + h * elevation;
      const o = (r * cols + c) * 3;
      positions[o] = x;
      positions[o + 1] = y;
      positions[o + 2] = z;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }

  const cellCount = (cols - 1) * (rows - 1);
  const triangles = new Uint32Array(cellCount * 6);
  let t = 0;
  for (let r = 0; r < rows - 1; r += 1) {
    for (let c = 0; c < cols - 1; c += 1) {
      const a = r * cols + c;
      const b = a + 1;
      const d = a + cols;
      const e = d + 1;
      // Alternate the diagonal per cell, mirroring MeshBuilder.quad(alternate).
      if ((r + c) % 2 === 0) {
        triangles[t] = a;
        triangles[t + 1] = b;
        triangles[t + 2] = e;
        triangles[t + 3] = a;
        triangles[t + 4] = e;
        triangles[t + 5] = d;
      } else {
        triangles[t] = a;
        triangles[t + 1] = b;
        triangles[t + 2] = d;
        triangles[t + 3] = b;
        triangles[t + 4] = e;
        triangles[t + 5] = d;
      }
      t += 6;
    }
  }

  const edgeCount =
    (cols - 1) * rows + // horizontal runs
    cols * (rows - 1) + // vertical runs
    (cols - 1) * (rows - 1); // one diagonal per cell

  const peaks: TerrainPeakWorld[] = field.peaks.map((peak) => {
    const rawH = clamp(peak.height, 0, 1);
    const stepped = Math.round(rawH * levels) / levels;
    const h = rawH + (stepped - rawH) * terrace;
    return {
      x: (peak.x - 0.5) * width,
      y: baseY + h * elevation,
      z: (peak.y - 0.5) * depth,
      height: rawH,
    };
  });

  return {
    kind: 'terrain',
    mesh: { positions, triangles },
    cols,
    rows,
    width,
    depth,
    bounds: { minY, maxY },
    peaks,
    vertexCount,
    triangleCount: cellCount * 2,
    edgeCount,
  };
}
