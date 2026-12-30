/**
 * Beacon survey field — builds the 3D data behind the `/beacon/` page.
 *
 * Two independent pieces of geometry share one coordinate system:
 *
 *   1. `contours` — a dense field of true 3D contour isolines extracted from a
 *      deterministic height field with marching squares. It extends far beyond
 *      the 1× visible window so the camera can pan / zoom anywhere inside the
 *      beacon area while the viewport stays filled with contour lines.
 *   2. the beacon model itself (`vertexCount` / `edges` / `rest`) — one
 *      triangulated wireframe pylon per off-site beacon, seated on the
 *      terrain. Only these vertices take part in the page-to-page morph; the
 *      contour map is drawn as a stage layer that unfolds radially after the
 *      beacons land.
 */

import { BEACONS } from '@/content/beacons';

/** World extents of the survey map (centered on the origin). */
export const BEACON_MAP = {
  width: 64,
  depth: 46,
  baseY: 0.12,
  /** Vertical exaggeration gives the contour field a readable 3D relief. */
  height: 5.5,
} as const;

/**
 * The visible landform is an oval island inside the larger sampling grid.
 * Outside this ellipse the heightfield settles to `baseY`, so contours and the
 * surface mesh end along an elliptical shoreline; the renderer also fades the
 * rim with an elliptical alpha mask.
 */
export const BEACON_ELLIPSE = {
  rx: 13.2,
  rz: 10.6,
} as const;

/** Normalized elliptical radius (0 at centre, 1 on the oval rim). */
function ellipseRadius(u: number, v: number): number {
  const ex = ((u - 0.5) * BEACON_MAP.width) / (2 * BEACON_ELLIPSE.rx);
  const ez = ((v - 0.5) * BEACON_MAP.depth) / (2 * BEACON_ELLIPSE.rz);
  return Math.hypot(ex, ez);
}

/** Soft rim taper: keeps interior relief intact and settles to zero on the oval. */
function ellipseEnvelope(r: number): number {
  if (r >= 0.985) return 0;
  if (r <= 0.64) return 1;
  return 1 - smooth((r - 0.64) / (0.985 - 0.64));
}

const NX = 120;
const NY = 88;
const CONTOUR_LEVELS = 28;
/** Every 5th level is drawn as a heavier index contour, as on a paper map. */
const INDEX_STRIDE = 5;
/** Surface wireframe samples every Nth heightfield cell. */
const SURFACE_STEP = 4;
/** How far above the terrain an emitter beam rises (world units). */
const BEAM_HEIGHT = 3.1;

export interface BeaconAnchor {
  id: string;
  /** World position of the terrain surface under the pylon base. */
  x: number;
  z: number;
  baseY: number;
  /** World height of the emitter tip (beam origin). */
  topY: number;
  beamHeight: number;
}

export interface BeaconContourLayer {
  readonly positions: Float32Array;
  readonly edges: Uint32Array;
  readonly vertexCount: number;
  readonly edgeCount: number;
  /** Heavier index-contour subset, indexing into the same positions. */
  readonly indexEdges: Uint32Array;
  readonly indexEdgeCount: number;
}

/** A plain triangulated wireframe layer (the terrain surface relief). */
export interface BeaconSurfaceLayer {
  readonly positions: Float32Array;
  readonly edges: Uint32Array;
  readonly vertexCount: number;
  readonly edgeCount: number;
}

export interface BeaconFieldModel {
  readonly kind: 'beacon';
  /** Morph model = the beacon pylons only. */
  readonly vertexCount: number;
  readonly rest: Float32Array;
  readonly edges: Uint32Array;
  readonly edgeCount: number;
  /** Stage layer = 3D terrain wireframe + dense contour isolines (not morphable). */
  readonly surface: BeaconSurfaceLayer;
  readonly contours: BeaconContourLayer;
  readonly beacons: readonly BeaconAnchor[];
  readonly bounds: {
    readonly halfWidth: number;
    readonly halfDepth: number;
    readonly minY: number;
    readonly maxY: number;
  };
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const smooth = (t: number) => t * t * (3 - 2 * t);

function hash2(x: number, y: number, seed: number): number {
  let h = Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) + Math.imul(seed | 0, 362437);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

function valueNoise(x: number, y: number, seed: number): number {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const u = smooth(x - xi);
  const v = smooth(y - yi);
  const a = hash2(xi, yi, seed);
  const b = hash2(xi + 1, yi, seed);
  const c = hash2(xi, yi + 1, seed);
  const d = hash2(xi + 1, yi + 1, seed);
  return lerp(lerp(a, b, u), lerp(c, d, u), v);
}

function fbm(x: number, y: number, seed: number): number {
  return (
    0.55 * valueNoise(x, y, seed) +
    0.28 * valueNoise(x * 2.03 + 5.1, y * 2.07 - 3.2, seed + 11) +
    0.17 * valueNoise(x * 4.1 - 2.3, y * 4.3 + 1.7, seed + 29)
  );
}

/** Raw terrain relief over normalized map coordinates (0..1). */
function rawHeight(u: number, v: number): number {
  let h = 0;
  // Two main massifs, a northern rise and a south-west shoulder.
  const hills: readonly [number, number, number, number, number][] = [
    [0.33, 0.4, 0.15, 0.18, 0.95],
    [0.63, 0.35, 0.13, 0.15, 0.78],
    [0.54, 0.68, 0.17, 0.13, 0.62],
    [0.24, 0.72, 0.11, 0.12, 0.45],
  ];
  for (const [cx, cy, sx, sy, amp] of hills) {
    const dx = (u - cx) / sx;
    const dy = (v - cy) / sy;
    h += amp * Math.exp(-(dx * dx + dy * dy));
  }
  // Winding ridge running east–west.
  const ridgeLine = 0.47 + 0.11 * Math.sin(u * 7.2 + 1.1) + 0.045 * Math.sin(u * 15.7 - 0.4);
  const ridgeW = (v - ridgeLine) / 0.08;
  h += 0.42 * Math.exp(-ridgeW * ridgeW) * (0.45 + 0.55 * Math.min(1, Math.abs(u - 0.5) * 2.2));
  // Low valley carved through the centre (between hills, where the relay sits).
  h -= 0.34 * Math.exp(-Math.pow((u - 0.46) / 0.11, 2) - Math.pow((v - 0.51) / 0.07, 2));
  // Fractal detail.
  h += 0.62 * (fbm(u * 3.4, v * 2.9, 17) - 0.5);
  h += 0.17 * (fbm(u * 8.4, v * 8.0, 41) - 0.5);
  return h;
}

interface Grid {
  u: Float32Array;
  min: number;
  max: number;
}

function buildGrid(): Grid {
  const values = new Float32Array((NX + 1) * (NY + 1));
  let min = Infinity;
  let max = -Infinity;
  for (let iy = 0; iy <= NY; iy += 1) {
    const v = iy / NY;
    for (let ix = 0; ix <= NX; ix += 1) {
      const h = rawHeight(ix / NX, v);
      values[iy * (NX + 1) + ix] = h;
      if (h < min) min = h;
      if (h > max) max = h;
    }
  }
  const span = max - min || 1;
  for (let i = 0; i < values.length; i += 1) values[i] = (values[i]! - min) / span;
  // Shape the normalized relief into an oval island: the outer rim eases to 0
  // so contour isolines end on an elliptical shoreline instead of a hard box.
  for (let iy = 0; iy <= NY; iy += 1) {
    const v = iy / NY;
    for (let ix = 0; ix <= NX; ix += 1) {
      const idx = iy * (NX + 1) + ix;
      values[idx] = values[idx]! * ellipseEnvelope(ellipseRadius(ix / NX, v));
    }
  }
  return { u: values, min: 0, max: 1 };
}

function gridAt(grid: Grid, ix: number, iy: number): number {
  return grid.u[iy * (NX + 1) + ix]!;
}

function sampleHeight(grid: Grid, u: number, v: number): number {
  const fu = Math.min(NX, Math.max(0, u * NX));
  const fv = Math.min(NY, Math.max(0, v * NY));
  const ix = Math.min(NX - 1, Math.floor(fu));
  const iy = Math.min(NY - 1, Math.floor(fv));
  const tx = fu - ix;
  const ty = fv - iy;
  const a = gridAt(grid, ix, iy);
  const b = gridAt(grid, ix + 1, iy);
  const c = gridAt(grid, ix, iy + 1);
  const d = gridAt(grid, ix + 1, iy + 1);
  return lerp(lerp(a, b, tx), lerp(c, d, tx), ty);
}

/** Marching-squares edge pairs per 4-bit case (TL, TR, BR, BL). */
const MS_CASES: readonly (readonly [number, number][])[] = [
  [],
  [[3, 0]],
  [[0, 1]],
  [[3, 1]],
  [[1, 2]],
  [
    [3, 0],
    [1, 2],
  ],
  [[0, 2]],
  [[3, 2]],
  [[2, 3]],
  [[0, 2]],
  [
    [0, 1],
    [2, 3],
  ],
  [[1, 2]],
  [[1, 3]],
  [[0, 1]],
  [[3, 0]],
  [],
];

function buildContours(grid: Grid): BeaconContourLayer {
  const positions: number[] = [];
  const edges: number[] = [];
  const indexEdges: number[] = [];
  const { width, depth, baseY, height } = BEACON_MAP;

  for (let li = 0; li < CONTOUR_LEVELS; li += 1) {
    const level = (li + 0.5) / CONTOUR_LEVELS;
    // A contour is an isoline of the terrain: every point on it sits on the
    // heightfield at this elevation, so the line visibly climbs ridges and
    // drops into valleys once the terrain gets vertical scale.
    const y = baseY + level * height;
    const isIndex = li % INDEX_STRIDE === 2;
    for (let iy = 0; iy < NY; iy += 1) {
      const v0 = iy / NY;
      const v1 = (iy + 1) / NY;
      for (let ix = 0; ix < NX; ix += 1) {
        const a = gridAt(grid, ix, iy);
        const b = gridAt(grid, ix + 1, iy);
        const c = gridAt(grid, ix + 1, iy + 1);
        const d = gridAt(grid, ix, iy + 1);
        const mask = (a >= level ? 1 : 0) | (b >= level ? 2 : 0) | (c >= level ? 4 : 0) | (d >= level ? 8 : 0);
        if (mask === 0 || mask === 15) continue;
        const u0 = ix / NX;
        const u1 = (ix + 1) / NX;
        // Crossing points on the 4 cell edges (top, right, bottom, left).
        const pointOn = (edge: number): [number, number] => {
          let valA: number;
          let valB: number;
          let ua: number;
          let va: number;
          let ub: number;
          let vb: number;
          if (edge === 0) {
            valA = a;
            valB = b;
            ua = u0;
            va = v0;
            ub = u1;
            vb = v0;
          } else if (edge === 1) {
            valA = b;
            valB = c;
            ua = u1;
            va = v0;
            ub = u1;
            vb = v1;
          } else if (edge === 2) {
            valA = d;
            valB = c;
            ua = u0;
            va = v1;
            ub = u1;
            vb = v1;
          } else {
            valA = a;
            valB = d;
            ua = u0;
            va = v0;
            ub = u0;
            vb = v1;
          }
          const den = valB - valA;
          const t = Math.abs(den) < 1e-9 ? 0.5 : Math.min(1, Math.max(0, (level - valA) / den));
          return [lerp(ua, ub, t), lerp(va, vb, t)];
        };
        for (const [e1, e2] of MS_CASES[mask]!) {
          const p1 = pointOn(e1);
          const p2 = pointOn(e2);
          const idx = positions.length / 3;
          positions.push(
            (p1[0] - 0.5) * width,
            y,
            (p1[1] - 0.5) * depth,
            (p2[0] - 0.5) * width,
            y,
            (p2[1] - 0.5) * depth,
          );
          edges.push(idx, idx + 1);
          if (isIndex) indexEdges.push(idx, idx + 1);
        }
      }
    }
  }

  return {
    positions: new Float32Array(positions),
    edges: new Uint32Array(edges),
    vertexCount: positions.length / 3,
    edgeCount: edges.length / 2,
    indexEdges: new Uint32Array(indexEdges),
    indexEdgeCount: indexEdges.length / 2,
  };
}

/**
 * Coarse triangulated surface draped over the heightfield. Very faint in the
 * renderer, it gives the eye slope shading so the dense contours read as a
 * raised 3D landform instead of a flat drawing.
 */
function buildSurface(grid: Grid): BeaconSurfaceLayer {
  const { width, depth, baseY, height } = BEACON_MAP;
  const cols = Math.floor(NX / SURFACE_STEP) + 1;
  const rows = Math.floor(NY / SURFACE_STEP) + 1;
  const positions = new Float32Array(cols * rows * 3);
  const inside = new Uint8Array(cols * rows);
  for (let r = 0; r < rows; r += 1) {
    const gy = r * SURFACE_STEP;
    const v = gy / NY;
    for (let c = 0; c < cols; c += 1) {
      const gx = c * SURFACE_STEP;
      const u = gx / NX;
      const o = (r * cols + c) * 3;
      positions[o] = (u - 0.5) * width;
      positions[o + 1] = baseY + gridAt(grid, gx, gy) * height;
      positions[o + 2] = (v - 0.5) * depth;
      inside[r * cols + c] = ellipseRadius(u, v) <= 0.965 ? 1 : 0;
    }
  }

  const edges: number[] = [];
  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      const i = r * cols + c;
      if (!inside[i]) continue;
      if (c < cols - 1 && inside[i + 1]) edges.push(i, i + 1);
      if (r < rows - 1 && inside[i + cols]) edges.push(i, i + cols);
      if (c < cols - 1 && r < rows - 1) {
        const d1 = (r + c) % 2 === 0 ? i + 1 : i;
        const d2 = (r + c) % 2 === 0 ? i + cols : i + cols + 1;
        if (inside[d1] && inside[d2]) edges.push(d1, d2);
      }
    }
  }

  return {
    positions,
    edges: new Uint32Array(edges),
    vertexCount: cols * rows,
    edgeCount: edges.length / 2,
  };
}

class TriBuilder {
  positions: number[] = [];
  triangles: number[] = [];

  vertex(x: number, y: number, z: number): number {
    const index = this.positions.length / 3;
    this.positions.push(x, y, z);
    return index;
  }

  tri(a: number, b: number, c: number): void {
    this.triangles.push(a, b, c);
  }

  quad(a: number, b: number, c: number, d: number): void {
    this.tri(a, b, c);
    this.tri(a, c, d);
  }
}

const TAU = Math.PI * 2;

/** Add one triangulated beacon pylon, anchored on the terrain at (ox, oy, oz). */
function addPylon(builder: TriBuilder, ox: number, oy: number, oz: number, scale: number): number {
  const v = (lx: number, ly: number, lz: number): number =>
    builder.vertex(ox + lx * scale, oy + ly * scale, oz + lz * scale);

  // Triangular base ring lying just above the terrain.
  const outer: number[] = [];
  const inner: number[] = [];
  for (let i = 0; i < 3; i += 1) {
    const a = Math.PI / 2 + (i * TAU) / 3;
    outer.push(v(Math.cos(a) * 0.64, 0.004, Math.sin(a) * 0.64));
    const b = a + Math.PI / 3;
    inner.push(v(Math.cos(b) * 0.43, 0.01, Math.sin(b) * 0.43));
  }
  for (let i = 0; i < 3; i += 1) {
    const j = (i + 1) % 3;
    builder.quad(outer[i]!, outer[j]!, inner[j]!, inner[i]!);
  }

  // Tripod lattice: wide foot triangle narrowing into the mast collar.
  const foot: number[] = [];
  const collar: number[] = [];
  for (let i = 0; i < 3; i += 1) {
    const a = Math.PI / 2 + (i * TAU) / 3;
    foot.push(v(Math.cos(a) * 0.34, 0.02, Math.sin(a) * 0.34));
    collar.push(v(Math.cos(a) * 0.06, 0.54, Math.sin(a) * 0.06));
  }
  for (let i = 0; i < 3; i += 1) {
    const j = (i + 1) % 3;
    builder.quad(foot[i]!, foot[j]!, collar[j]!, collar[i]!);
  }
  // Close the foot with a small brace ring (three inner points raised slightly).
  const brace: number[] = [];
  for (let i = 0; i < 3; i += 1) {
    const a = Math.PI / 2 + (i * TAU) / 3 + Math.PI / 3;
    brace.push(v(Math.cos(a) * 0.21, 0.28, Math.sin(a) * 0.21));
  }
  for (let i = 0; i < 3; i += 1) {
    const j = (i + 1) % 3;
    builder.tri(foot[i]!, foot[j]!, brace[i]!);
    builder.tri(foot[j]!, brace[j]!, brace[i]!);
    builder.tri(collar[i]!, collar[j]!, brace[i]!);
    builder.tri(collar[j]!, brace[j]!, brace[i]!);
  }

  // Mast: collar triangle → top of the mast.
  const mastTop: number[] = [];
  for (let i = 0; i < 3; i += 1) {
    const a = Math.PI / 2 + (i * TAU) / 3;
    mastTop.push(v(Math.cos(a) * 0.045, 1.02, Math.sin(a) * 0.045));
  }
  for (let i = 0; i < 3; i += 1) {
    const j = (i + 1) % 3;
    builder.quad(collar[i]!, collar[j]!, mastTop[j]!, mastTop[i]!);
  }

  // Lantern cage: hexagonal bipyramid around the mast.
  const cageBottom = v(0, 0.82, 0);
  const cageTop = v(0, 1.36, 0);
  const ring: number[] = [];
  for (let i = 0; i < 6; i += 1) {
    const a = (i * TAU) / 6 + Math.PI / 6;
    ring.push(v(Math.cos(a) * 0.235, 1.09, Math.sin(a) * 0.235));
  }
  for (let i = 0; i < 6; i += 1) {
    const j = (i + 1) % 6;
    builder.tri(cageBottom, ring[i]!, ring[j]!);
    builder.tri(cageTop, ring[i]!, ring[j]!);
  }

  // Emitter octahedron at the very tip.
  const axisBottom = v(0, 1.41, 0);
  const axisTop = v(0, 1.59, 0);
  const cap: number[] = [];
  for (let i = 0; i < 4; i += 1) {
    const a = Math.PI / 4 + (i * TAU) / 4;
    cap.push(v(Math.cos(a) * 0.085, 1.5, Math.sin(a) * 0.085));
  }
  for (let i = 0; i < 4; i += 1) {
    const j = (i + 1) % 4;
    builder.tri(axisBottom, cap[i]!, cap[j]!);
    builder.tri(axisTop, cap[i]!, cap[j]!);
  }

  return 1.6; // local tip height (1.59 + rounding)
}

const BEACON_SCALES = [1.06, 0.97, 1.12, 0.95, 1.02] as const;

/**
 * Build the whole survey once. The module is loaded lazily by Stage the first
 * time the beacon page is approached, so this heavy maths runs only on demand.
 */
export function buildBeaconField(): BeaconFieldModel {
  const grid = buildGrid();
  const surface = buildSurface(grid);
  const contours = buildContours(grid);
  const builder = new TriBuilder();
  const beacons: BeaconAnchor[] = [];

  // Placement constraint: keep every pylon inside the full-opacity terrain
  // (envelope is 1 up to r = 0.64) and within the camera's pan reach at focus
  // zoom. Out-of-range authored coordinates are pulled radially inward.
  const BEACON_PLACEMENT_LIMIT = 0.575;
  BEACONS.forEach((entry, index) => {
    const scale = BEACON_SCALES[index % BEACON_SCALES.length] ?? 1;
    let x = (entry.u - 0.5) * BEACON_MAP.width;
    let z = (entry.v - 0.5) * BEACON_MAP.depth;
    const radius = Math.hypot(x / BEACON_ELLIPSE.rx, z / BEACON_ELLIPSE.rz);
    if (radius > BEACON_PLACEMENT_LIMIT) {
      const k = BEACON_PLACEMENT_LIMIT / radius;
      x *= k;
      z *= k;
    }
    const cu = x / BEACON_MAP.width + 0.5;
    const cv = z / BEACON_MAP.depth + 0.5;
    const baseY = BEACON_MAP.baseY + sampleHeight(grid, cu, cv) * BEACON_MAP.height;
    const localTip = addPylon(builder, x, baseY + 0.02, z, scale);
    beacons.push({
      id: entry.id,
      x,
      z,
      baseY,
      topY: baseY + 0.02 + localTip * scale,
      beamHeight: BEAM_HEIGHT,
    });
  });

  const rest = new Float32Array(builder.positions);
  // Unique triangle edges across the combined beacon mesh.
  const localVertexCount = rest.length / 3;
  const seen = new Set<number>();
  const edgePairs: number[] = [];
  const tris = builder.triangles;
  for (let i = 0; i < tris.length; i += 3) {
    const a = tris[i]!;
    const b = tris[i + 1]!;
    const c = tris[i + 2]!;
    for (const [p, q] of [
      [a, b],
      [b, c],
      [a, c],
    ] as const) {
      const lo = p < q ? p : q;
      const hi = p < q ? q : p;
      const key = lo * localVertexCount + hi;
      if (seen.has(key)) continue;
      seen.add(key);
      edgePairs.push(lo, hi);
    }
  }
  const edges = new Uint32Array(edgePairs);

  return {
    kind: 'beacon',
    vertexCount: localVertexCount,
    rest,
    edges,
    edgeCount: edges.length / 2,
    surface,
    contours,
    beacons,
    bounds: {
      halfWidth: BEACON_MAP.width / 2,
      halfDepth: BEACON_MAP.depth / 2,
      minY: BEACON_MAP.baseY,
      maxY: BEACON_MAP.baseY + BEACON_MAP.height,
    },
  };
}