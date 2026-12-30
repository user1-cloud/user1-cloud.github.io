/**
 * Morph wireframe renderer — the article pages' background model.
 *
 * Draws the RT-65 telescope (A, 6,565 vertices) and optionally morphs every
 * vertex into an article's terrain mesh (B, also 6,565 vertices by default):
 *
 *   - A vertices keep the telescope hierarchy: static foundation, yawing yoke,
 *     pitching dish (same math as the homepage stage).
 *   - B vertices are the terrain lattice rotated by a slow turntable yaw.
 *   - With the default meshes both sides have 6,565 vertices, so this renderer
 *     pairs vertices 1:1 once (Morton order over both rest-pose models) and
 *     every vertex has one from→to pair; a per-vertex stagger lets them fly at
 *     different moments with a small outward/upward arc mid-flight. (This
 *     1:1 assumption is specific to this article-page renderer; the site-wide
 *     background Stage supports arbitrary vertex counts through the dynamic
 *     one-to-many / many-to-one slot mapping in `stageCore.setTransition`.)
 *   - Terrain triangle edges are remapped into the shared vertex slots, so A
 *     edges (18,270) fade out and B edges (19,364) grow in over the same
 *     projected coordinates — telescopes crumble into dust, dust knits into
 *     topographic wireframe.
 *
 * Same Canvas 2D technique as TelescopeRenderer: unique edges only, depth
 * bucketed batched strokes, depth-sized vertex squares.
 */

import type { MeshData, RadioTelescopeModel } from '../telescope/mesh';
import type { TelescopePalette } from '../telescope/renderer';
import type { TerrainMeshModel } from '../signal/terrainMesh';
import { computeStrokeScale } from './stageCore';

export interface MorphRendererOptions {
  telescope: RadioTelescopeModel;
  /** Morph target. Omit for the archive page (telescope only, no morph). */
  terrain?: TerrainMeshModel | null;
  palette: TelescopePalette;
}

export interface MorphFrameParams {
  /** Unbounded turntable angle in radians. */
  angle: number;
  /** 0..1 linear morph progress (ignored when there is no terrain). */
  progress: number;
}

export interface MorphTelemetry {
  anchorX: number;
  anchorY: number;
  progress: number;
}

const DEG = Math.PI / 180;
const CAM_AZ = -28 * DEG;
const CAM_ELEV = 30 * DEG;
const CAM_DIST = 26;
const FOV_DEG = 31;
const TARGET_Y = 0.72;
/** Lift the terrain (centered near y≈0) up to the telescope's visual mass. */
const TERRAIN_LIFT = 0.75;
const LINE_BUCKETS = 10;
const POINT_BUCKETS = 8;
const DEPTH_NEAR = 17;
const DEPTH_SPAN = 18;
/** Fraction of the timeline reserved for per-vertex stagger. */
const STAGGER_WINDOW = 0.42;
/** Mid-flight outward/upward arc, in world units. */
const BURST_STRENGTH = 0.95;

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

function smoothstep(a: number, b: number, v: number): number {
  const t = clamp((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
}

function hash01(n: number): number {
  let h = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

interface CameraBasis {
  x: number;
  y: number;
  z: number;
  fx: number;
  fy: number;
  fz: number;
  rx: number;
  rz: number;
  ux: number;
  uy: number;
  uz: number;
}

function createCamera(targetY: number): CameraBasis {
  const cosEl = Math.cos(CAM_ELEV);
  const sinEl = Math.sin(CAM_ELEV);
  const x = CAM_DIST * cosEl * Math.sin(CAM_AZ);
  const y = targetY + CAM_DIST * sinEl;
  const z = CAM_DIST * cosEl * Math.cos(CAM_AZ);

  let fx = -x;
  let fy = targetY - y;
  let fz = -z;
  const fLen = Math.hypot(fx, fy, fz) || 1;
  fx /= fLen;
  fy /= fLen;
  fz /= fLen;

  let rx = -fz;
  let rz = fx;
  const rLen = Math.hypot(rx, rz) || 1;
  rx /= rLen;
  rz /= rLen;

  const upx = -rz * fy;
  const upy = rz * fx - rx * fz;
  const upz = rx * fy;
  const uLen = Math.hypot(upx, upy, upz) || 1;

  return {
    x,
    y,
    z,
    fx,
    fy,
    fz,
    rx,
    rz,
    ux: upx / uLen,
    uy: upy / uLen,
    uz: upz / uLen,
  };
}

/** Same hierarchy pose as the homepage stage: foundation → yoke yaw → dish pitch. */
function writeTelescopeWorld(
  model: RadioTelescopeModel,
  azimuth: number,
  pitch: number,
  out: Float32Array,
): void {
  const foundation = model.foundation.positions;
  out.set(foundation, 0);

  const cy = Math.cos(azimuth);
  const sy = Math.sin(azimuth);

  const yoke = model.yoke.positions;
  const yo = foundation.length;
  for (let i = 0; i < yoke.length; i += 3) {
    const x = yoke[i]!;
    const z = yoke[i + 2]!;
    out[yo + i] = x * cy + z * sy;
    out[yo + i + 1] = yoke[i + 1]!;
    out[yo + i + 2] = -x * sy + z * cy;
  }

  const dish = model.dish.positions;
  const dOff = yo + yoke.length;
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  const pivotY = model.pivotHeight;
  for (let i = 0; i < dish.length; i += 3) {
    const x = dish[i]!;
    const y = dish[i + 1]!;
    const z = dish[i + 2]!;
    const y1 = y * cp - z * sp;
    const z1 = y * sp + z * cp;
    out[dOff + i] = x * cy + z1 * sy;
    out[dOff + i + 1] = y1 + pivotY;
    out[dOff + i + 2] = -x * sy + z1 * cy;
  }
}

function writeTerrainWorld(
  terrain: TerrainMeshModel,
  yaw: number,
  lift: number,
  out: Float32Array,
): void {
  const pos = terrain.mesh.positions;
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  for (let i = 0; i < pos.length; i += 3) {
    const x = pos[i]!;
    const z = pos[i + 2]!;
    out[i] = x * cy + z * sy;
    out[i + 1] = pos[i + 1]! + lift;
    out[i + 2] = -x * sy + z * cy;
  }
}

/** Unique triangle edges of one or more parts, as global vertex-index pairs. */
function collectEdges(parts: readonly MeshData[]): Uint32Array {
  const pairs: number[] = [];
  let offset = 0;
  for (const mesh of parts) {
    const localCount = mesh.positions.length / 3;
    const seen = new Set<number>();
    const tris = mesh.triangles;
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
        const key = lo * localCount + hi;
        if (seen.has(key)) continue;
        seen.add(key);
        pairs.push(offset + lo, offset + hi);
      }
    }
    offset += localCount;
  }
  return new Uint32Array(pairs);
}

/** 3D Morton (Z-order) code for a 10-bit coordinate. */
function morton3(x: number, y: number, z: number): number {
  let code = 0;
  for (let bit = 0; bit < 10; bit += 1) {
    code |= ((x >> bit) & 1) << (3 * bit);
    code |= ((y >> bit) & 1) << (3 * bit + 1);
    code |= ((z >> bit) & 1) << (3 * bit + 2);
  }
  return code;
}

/** Vertex indices sorted by Morton order of their own normalized bounds. */
function mortonOrder(positions: Float32Array): Uint32Array {
  const count = positions.length / 3;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i]!;
    const y = positions[i + 1]!;
    const z = positions[i + 2]!;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  const sx = 1023 / (maxX - minX || 1);
  const sy = 1023 / (maxY - minY || 1);
  const sz = 1023 / (maxZ - minZ || 1);
  const codes = new Float64Array(count);
  for (let i = 0; i < count; i += 1) {
    const o = i * 3;
    const x = clamp(Math.round((positions[o]! - minX) * sx), 0, 1023);
    const y = clamp(Math.round((positions[o + 1]! - minY) * sy), 0, 1023);
    const z = clamp(Math.round((positions[o + 2]! - minZ) * sz), 0, 1023);
    codes[i] = morton3(x, y, z);
  }
  const order = Array.from({ length: count }, (_, i) => i);
  order.sort((a, b) => codes[a]! - codes[b]!);
  return Uint32Array.from(order);
}

export class MorphRenderer {
  private readonly ctx: CanvasRenderingContext2D;
  private readonly canvas: HTMLCanvasElement;
  private readonly telescope: RadioTelescopeModel;
  private readonly terrain: TerrainMeshModel | null;
  private palette: TelescopePalette;
  private readonly cam: CameraBasis;

  private readonly slotCount: number;
  private readonly aRest: Float32Array;
  private readonly bRest: Float32Array | null;

  private readonly slotToA: Int32Array;
  private readonly slotToB: Int32Array;
  private readonly stagger: Float32Array;
  private readonly burstDir: Float32Array;

  private readonly fromWorld: Float32Array;
  private readonly toWorld: Float32Array;
  private readonly slotPos: Float32Array;
  private readonly screenX: Float32Array;
  private readonly screenY: Float32Array;
  private readonly viewZ: Float32Array;
  private readonly localTs: Float32Array;

  private readonly aEdges: Uint32Array;
  private readonly bEdges: Uint32Array;
  private readonly edgeNextA: Int32Array;
  private readonly edgeNextB: Int32Array;
  private readonly edgeHeadA = new Int32Array(LINE_BUCKETS);
  private readonly edgeHeadB = new Int32Array(LINE_BUCKETS);
  private readonly pointNext: Int32Array;
  private readonly pointHead = new Int32Array(POINT_BUCKETS);

  private width = 1;
  private height = 1;
  private dpr = 1;
  private strokeScale = 1;
  private focal = 1;
  private refBoundsW = 1;
  private refBoundsH = 1;
  private refCenterX = 0;
  private refCenterY = 0;
  private scale = 1;
  private anchorX = 0;
  private anchorY = 0;

  constructor(canvas: HTMLCanvasElement, options: MorphRendererOptions) {
    const ctx = canvas.getContext('2d', { alpha: true });
    if (!ctx) throw new Error('Canvas 2D is not available');
    this.ctx = ctx;
    this.canvas = canvas;
    this.telescope = options.telescope;
    this.terrain = options.terrain ?? null;
    this.palette = options.palette;
    this.cam = createCamera(TARGET_Y);

    const aCount = this.telescope.vertexCount;
    const bCount = this.terrain ? this.terrain.vertexCount : 0;
    const slotCount = (this.slotCount = Math.max(aCount, bCount, 1));

    const aRest = new Float32Array(aCount * 3);
    writeTelescopeWorld(this.telescope, 18 * DEG, -36 * DEG, aRest);
    this.aRest = aRest;

    let bRest: Float32Array | null = null;
    if (this.terrain) {
      bRest = new Float32Array(bCount * 3);
      writeTerrainWorld(this.terrain, 0, TERRAIN_LIFT, bRest);
    }
    this.bRest = bRest;

    // Pair A and B vertices: slot k holds A[k]; B vertices are mapped into
    // slots by Morton order so neighbouring regions stay together. With the
    // default 6,565-vertex telescope and terrain meshes this collapses to a
    // 1:1 pair per vertex (the extra loop only runs if B is larger).
    const slotToA = new Int32Array(slotCount).fill(-1);
    const slotToB = new Int32Array(slotCount).fill(-1);
    for (let i = 0; i < aCount; i += 1) slotToA[i] = i;
    if (this.terrain && bRest) {
      const orderA = mortonOrder(aRest);
      const orderB = mortonOrder(bRest);
      const pairs = Math.min(aCount, bCount);
      for (let k = 0; k < pairs; k += 1) {
        slotToB[orderA[k]!] = orderB[k]!;
      }
      for (let k = pairs; k < bCount; k += 1) {
        const slot = aCount + (k - pairs);
        if (slot < slotCount) slotToB[slot] = orderB[k]!;
      }
    }
    this.slotToA = slotToA;
    this.slotToB = slotToB;

    const stagger = new Float32Array(slotCount);
    const burstDir = new Float32Array(slotCount * 3);
    for (let k = 0; k < slotCount; k += 1) {
      stagger[k] = hash01(k * 2 + 11);
      burstDir[k * 3] = (hash01(k * 3 + 101) - 0.5) * 1.7;
      burstDir[k * 3 + 1] = (hash01(k * 3 + 202) - 0.25) * 1.5;
      burstDir[k * 3 + 2] = (hash01(k * 3 + 303) - 0.5) * 1.7;
    }
    this.stagger = stagger;
    this.burstDir = burstDir;

    const parts = [this.telescope.foundation, this.telescope.yoke, this.telescope.dish] as const;
    this.aEdges = collectEdges(parts);
    if (this.terrain) {
      const rawB = collectEdges([this.terrain.mesh]);
      const bToSlot = new Int32Array(bCount).fill(-1);
      for (let slot = 0; slot < slotCount; slot += 1) {
        const bIdx = slotToB[slot]!;
        if (bIdx >= 0) bToSlot[bIdx] = slot;
      }
      const remapped = new Uint32Array(rawB.length);
      for (let i = 0; i < rawB.length; i += 1) {
        remapped[i] = bToSlot[rawB[i]!]!;
      }
      this.bEdges = remapped;
    } else {
      this.bEdges = new Uint32Array(0);
    }
    this.edgeNextA = new Int32Array(this.aEdges.length / 2);
    this.edgeNextB = new Int32Array(this.bEdges.length / 2);

    this.fromWorld = new Float32Array(Math.max(1, aCount) * 3);
    this.toWorld = new Float32Array(Math.max(1, bCount) * 3);
    this.slotPos = new Float32Array(slotCount * 3);
    this.screenX = new Float32Array(slotCount);
    this.screenY = new Float32Array(slotCount);
    this.viewZ = new Float32Array(slotCount);
    this.localTs = new Float32Array(slotCount).fill(1);
    this.pointNext = new Int32Array(slotCount);
  }

  get hasTerrain(): boolean {
    return this.terrain !== null;
  }

  resize(width: number, height: number, dpr: number): void {
    this.width = Math.max(1, width);
    this.height = Math.max(1, height);
    this.dpr = dpr;
    this.strokeScale = computeStrokeScale(this.width, this.height);
    this.canvas.width = Math.round(this.width * dpr);
    this.canvas.height = Math.round(this.height * dpr);
    this.computeReferenceFrame();
  }

  setPalette(palette: TelescopePalette): void {
    this.palette = palette;
  }

  private computeReferenceFrame(): void {
    this.focal = (this.height * 0.5) / Math.tan(FOV_DEG * DEG * 0.5);
    const cam = this.cam;
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;

    const include = (pos: Float32Array): void => {
      for (let i = 0; i < pos.length; i += 3) {
        const dx = pos[i]! - cam.x;
        const dy = pos[i + 1]! - cam.y;
        const dz = pos[i + 2]! - cam.z;
        const cx = dx * cam.rx + dz * cam.rz;
        const cy = dx * cam.ux + dy * cam.uy + dz * cam.uz;
        const cz = Math.max(1, dx * cam.fx + dy * cam.fy + dz * cam.fz);
        const inv = this.focal / cz;
        const px = cx * inv;
        const py = -cy * inv;
        if (px < minX) minX = px;
        if (px > maxX) maxX = px;
        if (py < minY) minY = py;
        if (py > maxY) maxY = py;
      }
    };

    include(this.aRest);
    if (this.bRest) include(this.bRest);

    this.refBoundsW = Math.max(1, maxX - minX);
    this.refBoundsH = Math.max(1, maxY - minY);
    this.refCenterX = (minX + maxX) * 0.5;
    this.refCenterY = (minY + maxY) * 0.5;

    const desktop = this.width >= 1100;
    const fitW = this.width * (desktop ? 0.44 : 0.92);
    const fitH = this.height * (desktop ? 0.86 : 0.36);
    this.scale = Math.min(fitW / this.refBoundsW, fitH / this.refBoundsH);
    this.anchorX = this.width * (desktop ? 0.755 : 0.5);
    this.anchorY = this.height * (desktop ? 0.53 : 0.3);
  }

  render(params: MorphFrameParams): MorphTelemetry {
    const ctx = this.ctx;
    const { width, height, dpr, cam } = this;
    const progress = this.terrain ? clamp(params.progress, 0, 1) : 0;
    const angle = params.angle;

    // Telescope pose: turntable azimuth + the same ambient dish nod as the
    // homepage fallback (pointer owned that axis there; here it stays calm).
    const azimuth = 18 * DEG + angle;
    const elevDeg = clamp(36 + 20 * Math.sin(angle * 0.55 + 0.25), 14, 58);
    writeTelescopeWorld(this.telescope, azimuth, -elevDeg * DEG, this.fromWorld);
    if (this.terrain) writeTerrainWorld(this.terrain, angle, TERRAIN_LIFT, this.toWorld);

    const N = this.slotCount;
    const slotPos = this.slotPos;
    const fromWorld = this.fromWorld;
    const toWorld = this.toWorld;
    const slotToA = this.slotToA;
    const slotToB = this.slotToB;
    const stagger = this.stagger;
    const burstDir = this.burstDir;
    const localTs = this.localTs;

    for (let k = 0; k < N; k += 1) {
      const a = slotToA[k]!;
      const b = slotToB[k]!;
      const o = k * 3;
      if (a < 0) {
        // Terrain vertex without a telescope partner (only when B > A).
        const bo = b * 3;
        slotPos[o] = toWorld[bo]!;
        slotPos[o + 1] = toWorld[bo + 1]!;
        slotPos[o + 2] = toWorld[bo + 2]!;
        localTs[k] = 1;
        continue;
      }
      const ao = a * 3;
      const fx0 = fromWorld[ao]!;
      const fy0 = fromWorld[ao + 1]!;
      const fz0 = fromWorld[ao + 2]!;

      if (b < 0 || progress <= 0) {
        slotPos[o] = fx0;
        slotPos[o + 1] = fy0;
        slotPos[o + 2] = fz0;
        localTs[k] = this.terrain && progress >= 1 && b >= 0 ? 1 : 0;
        continue;
      }

      const delay = stagger[k]! * STAGGER_WINDOW;
      const local = clamp((progress - delay) / (1 - STAGGER_WINDOW), 0, 1);
      localTs[k] = local;
      const e = local < 0.5 ? 4 * local * local * local : 1 - Math.pow(-2 * local + 2, 3) / 2;

      const bo = b * 3;
      let x = fx0 + (toWorld[bo]! - fx0) * e;
      let y = fy0 + (toWorld[bo + 1]! - fy0) * e;
      let z = fz0 + (toWorld[bo + 2]! - fz0) * e;

      if (local > 0 && local < 1) {
        const arc = Math.sin(Math.PI * local) * BURST_STRENGTH;
        x += burstDir[o]! * arc;
        y += burstDir[o + 1]! * arc;
        z += burstDir[o + 2]! * arc;
      }
      slotPos[o] = x;
      slotPos[o + 1] = y;
      slotPos[o + 2] = z;
    }

    // Project into framing.
    const focal = this.focal;
    const anchorX = this.anchorX;
    const anchorY = this.anchorY;
    const scale = this.scale;
    const centerX = this.refCenterX;
    const centerY = this.refCenterY;
    const screenX = this.screenX;
    const screenY = this.screenY;
    const viewZ = this.viewZ;
    for (let k = 0; k < N; k += 1) {
      const o = k * 3;
      const dx = slotPos[o]! - cam.x;
      const dy = slotPos[o + 1]! - cam.y;
      const dz = slotPos[o + 2]! - cam.z;
      const cx = dx * cam.rx + dz * cam.rz;
      const cy = dx * cam.ux + dy * cam.uy + dz * cam.uz;
      const cz = Math.max(1, dx * cam.fx + dy * cam.fy + dz * cam.fz);
      const inv = focal / cz;
      screenX[k] = anchorX + (cx * inv - centerX) * scale;
      screenY[k] = anchorY + (-cy * inv - centerY) * scale;
      viewZ[k] = cz;
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    const alphaA = this.terrain ? 1 - smoothstep(0.08, 0.56, progress) : 1;
    const alphaB = this.terrain ? smoothstep(0.42, 0.92, progress) : 0;

    this.drawEdgeSet(this.aEdges, this.edgeNextA, this.edgeHeadA, alphaA);
    this.drawEdgeSet(this.bEdges, this.edgeNextB, this.edgeHeadB, alphaB);
    this.drawPoints();
    this.drawTransit(progress);

    ctx.globalAlpha = 1;
    return { anchorX, anchorY, progress };
  }

  private drawEdgeSet(edges: Uint32Array, next: Int32Array, head: Int32Array, alpha: number): void {
    if (alpha <= 0.004 || edges.length === 0) return;
    const ctx = this.ctx;
    const palette = this.palette;
    const screenX = this.screenX;
    const screenY = this.screenY;
    const viewZ = this.viewZ;

    head.fill(-1);
    const count = edges.length / 2;
    for (let e = 0; e < count; e += 1) {
      const a = edges[e * 2]!;
      const b = edges[e * 2 + 1]!;
      const norm = clamp(((viewZ[a]! + viewZ[b]!) * 0.5 - DEPTH_NEAR) / DEPTH_SPAN, 0, 0.9999);
      const bucket = Math.floor(norm * LINE_BUCKETS);
      next[e] = head[bucket]!;
      head[bucket] = e;
    }

    ctx.lineCap = 'round';
    ctx.strokeStyle = palette.ink;
    for (let bucket = LINE_BUCKETS - 1; bucket >= 0; bucket -= 1) {
      const start = head[bucket]!;
      if (start === -1) continue;
      const t = (bucket + 0.5) / LINE_BUCKETS;
      const nearWeight = Math.pow(1 - t, 1.55);
      ctx.globalAlpha =
        ((palette.isDark ? 0.075 : 0.06) + nearWeight * (palette.isDark ? 0.56 : 0.62)) * alpha;
      ctx.lineWidth = (0.62 + nearWeight * 0.66) * this.strokeScale;
      ctx.beginPath();
      for (let e = start; e !== -1; e = next[e]!) {
        const a = edges[e * 2]!;
        const b = edges[e * 2 + 1]!;
        ctx.moveTo(screenX[a]!, screenY[a]!);
        ctx.lineTo(screenX[b]!, screenY[b]!);
      }
      ctx.stroke();
    }
  }

  private drawPoints(): void {
    const ctx = this.ctx;
    const palette = this.palette;
    const N = this.slotCount;
    const screenX = this.screenX;
    const screenY = this.screenY;
    const viewZ = this.viewZ;
    const head = this.pointHead;
    const next = this.pointNext;

    head.fill(-1);
    for (let v = 0; v < N; v += 1) {
      const norm = clamp((viewZ[v]! - DEPTH_NEAR) / DEPTH_SPAN, 0, 0.9999);
      const bucket = Math.floor(norm * POINT_BUCKETS);
      next[v] = head[bucket]!;
      head[bucket] = v;
    }

    ctx.fillStyle = palette.ink;
    for (let bucket = POINT_BUCKETS - 1; bucket >= 0; bucket -= 1) {
      const start = head[bucket]!;
      if (start === -1) continue;
      const t = (bucket + 0.5) / POINT_BUCKETS;
      const nearWeight = Math.pow(1 - t, 1.4);
      const size =
        (0.85 + nearWeight * 1.15) * this.strokeScale * (this.dpr > 1.5 ? 0.92 : 1);
      const half = size * 0.5;
      ctx.globalAlpha = 0.065 + nearWeight * (palette.isDark ? 0.44 : 0.38);
      ctx.beginPath();
      for (let v = start; v !== -1; v = next[v]!) {
        ctx.rect(screenX[v]! - half, screenY[v]! - half, size, size);
      }
      ctx.fill();
    }
  }

  /** Klein-blue dust on vertices that are still in flight. */
  private drawTransit(progress: number): void {
    if (!this.terrain || progress <= 0.001 || progress >= 0.999) return;
    const transit = Math.sin(Math.PI * progress);
    if (transit <= 0.01) return;
    const ctx = this.ctx;
    const N = this.slotCount;
    const size = 1.7;
    const half = size * 0.5;
    ctx.fillStyle = this.palette.accent;
    ctx.globalAlpha = 0.55 * transit;
    ctx.beginPath();
    for (let k = 0; k < N; k += 1) {
      const local = this.localTs[k]!;
      if (local <= 0.015 || local >= 0.985) continue;
      ctx.rect(this.screenX[k]! - half, this.screenY[k]! - half, size, size);
    }
    ctx.fill();
  }
}
