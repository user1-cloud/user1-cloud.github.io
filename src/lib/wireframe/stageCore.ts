/**
 * Shared stage simulation for the site-wide wireframe stage.
 *
 * Everything that decides *what* is on screen lives here: scenes, camera and
 * framing interpolation, Morton vertex pairing, morph timing, snapshot resume
 * and screen-space pointer repulsion. The actual rasterisation is delegated to
 * subclasses through a handful of paint hooks:
 *
 *   - `StageRenderer` (stageRenderer.ts) — Canvas 2D painter (fallback path)
 *   - `WebGLStageRenderer` (webglRenderer.ts) — WebGL2 wireframe painter
 *
 * Page classes and per-page framing are unchanged from the original renderer:
 *
 *   home    — interactive telescope, contour backdrop
 *   panel   — record / archive / about share one fixed-stage layout
 *   article — the article's text-derived signal terrain
 *   beacon  — tilted contour survey with pylon beacons
 */

import type { MeshData, RadioTelescopeModel } from '../telescope/mesh';
import { transformDishPoint } from '../telescope/mesh';
import type { TelescopePalette } from '../telescope/renderer';
import type { TerrainMeshModel } from '../signal/terrainMesh';
import type { BeaconFieldModel } from '../beacon/field';
import { GPU_KIND, type GpuModelData } from './gpuStageData';

export type StageView = 'home' | 'panel' | 'article' | 'beacon';
export type PanelModelKind = 'recorder' | 'cassette' | 'calabi' | 'theodolite';
export type StageModel =
  | { kind: 'telescope' }
  | { kind: 'recorder' }
  | { kind: 'cassette' }
  | { kind: 'calabi' }
  | { kind: 'theodolite' }
  | { kind: 'terrain'; terrain: TerrainMeshModel }
  | { kind: 'beacon'; field: BeaconFieldModel };

/** A lazily-built wireframe model bound to the renderer. */
export interface RegisteredModel {
  readonly count: number;
  readonly rest: Float32Array;
  /** Optional raw local-space data for the WebGL2 vertex-shader morph path. */
  readonly gpu?: GpuModelData;
  edges(): Uint32Array;
  write(azimuth: number, pitch: number, angle: number, spin: number, out: Float32Array): void;
}

/**
 * Per-frame inputs needed by the WebGL2 vertex-shader morph path. The CPU
 * still owns pairing, camera framing, easing parameters and edge tables; the
 * GPU evaluates pose → morph → projection for every vertex.
 */
export interface StageGpuFrame {
  from: StageScene;
  to: StageScene;
  snapshot: boolean;
  progress: number;
  angle: number;
  spin: number;
  azimuth: number;
  /** Pitch passed to the model pose writers (negative dish elevation). */
  pitch: number;
  cam: CameraBasis;
  focal: number;
  scale: number;
  anchorX: number;
  anchorY: number;
  centerX: number;
  centerY: number;
  depthNear: number;
  depthSpan: number;
  sameTopology: boolean;
  slotCount: number;
  slotToFrom: Int32Array;
  slotToTo: Int32Array;
  stagger: Float32Array;
  burstDir: Float32Array;
  /** Snapshot transitions: frozen source world positions laid out by slot. */
  frozenFromWorld: Float32Array | null;
  repel: { x: number; y: number } | null;
  dt: number;
}

/** Scalar state of one rendered frame, kept so CPU fallbacks can re-project on demand. */
interface VertexFrameState {
  progress: number;
  angle: number;
  spin: number;
  azimuth: number;
  pitch: number;
  cam: CameraBasis;
  focal: number;
  scale: number;
  anchorX: number;
  anchorY: number;
  centerX: number;
  centerY: number;
  depthNear: number;
  depthSpan: number;
  sameTopology: boolean;
  snapshot: boolean;
  slotCount: number;
}

export interface StageScene {
  view: StageView;
  model: StageModel;
}

export interface StageRenderParams {
  /** Unbounded turntable angle in radians (includes pointer yaw on subpages). */
  angle: number;
  /** Unbiased clock angle for ambient part motion such as recorder reel spin. */
  spin?: number;
  /** Home-view dish elevation in radians (pointer driven / ambient). */
  homeElevation: number;
  /** 0..1 linear transition progress. */
  progress: number;
  /** Beacon view: camera pan target on the ground plane (world x/z). */
  beaconFocusX?: number;
  beaconFocusZ?: number;
  /** Beacon view: magnification over the 1× cover framing. */
  beaconZoom?: number;
  /** Beacon view: pointer parallax offsets (camera yaw / elevation, radians). */
  beaconYaw?: number;
  beaconElev?: number;
  /** Beacon view: selected / hovered beacon id. */
  beaconSelected?: string | null;
  beaconHover?: string | null;
  /** Beacon view: 0..1 radial unfold progress of the contour map. */
  beaconReveal?: number;
  /** Real time in seconds, used for beam pulse animations. */
  time?: number;
  /** Screen-space pointer repulsion: canvas-local pointer position in CSS px, or null. */
  repel?: { x: number; y: number } | null;
  /** Frame delta in seconds, used to integrate the pointer repulsion springs. */
  dt?: number;
}

export interface BeaconScreenPoint {
  id: string;
  /** Emitter tip on screen (cursor magnet / hit-testing). */
  x: number;
  y: number;
  /** Pylon base on screen (leader line origin). */
  baseX: number;
  baseY: number;
}

export interface StageTelemetry {
  anchorX: number;
  anchorY: number;
  progress: number;
  /** Screen positions of beacon emitter tips and pylon bases. */
  beacons: BeaconScreenPoint[];
  /** Framing of the beacon map for the current frame (used to solve exact focus targets). */
  beaconFrame: {
    centerX: number;
    centerY: number;
    anchorX: number;
    anchorY: number;
    scale: number;
    focal: number;
  } | null;
}

export const DEG = Math.PI / 180;
const CAM_AZ = -28 * DEG;
const CAM_DIST = 26;
export const FOV_DEG = 31;
/** Lift the terrain (centered near y≈0) up to the telescope's visual mass. */
export const TERRAIN_LIFT = 0.75;
export const LINE_BUCKETS = 10;
export const POINT_BUCKETS = 8;
/** Fraction of the timeline reserved for per-vertex stagger. */
const STAGGER_WINDOW = 0.42;
/** Mid-flight outward/upward arc, in world units. */
const BURST_STRENGTH = 0.95;

/** Screen-space pointer repulsion: influence radius and peak push, in CSS px. */
const REPEL_RADIUS = 150;
const REPEL_STRENGTH = 26;
/** Under-damped spring pull-back: ζ ≈ 0.42 so vertices visibly bounce when released. */
const REPEL_STIFFNESS = 480;
const REPEL_DAMPING = 19;

const ELEVATION_MIN_DEG = 14;
const ELEVATION_MAX_DEG = 58;
const ELEVATION_MID_DEG = (ELEVATION_MIN_DEG + ELEVATION_MAX_DEG) * 0.5;

export const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

/**
 * Wireframe stroke weight follows the composition scale: 1× on the desktop
 * reference viewport (short side ≥800 CSS px, chosen below the reference
 * laptop's real browser viewport so desktop output stays untouched), thinner
 * on smaller viewports so lines keep the same weight relative to the projected
 * model instead of crowding a phone-sized canvas.
 */
export const STROKE_REF_SHORT_SIDE = 800;
export const STROKE_MIN_SCALE = 0.45;
export function computeStrokeScale(width: number, height: number): number {
  return clamp(Math.min(width, height) / STROKE_REF_SHORT_SIDE, STROKE_MIN_SCALE, 1);
}
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

export function smoothstep(a: number, b: number, v: number): number {
  const t = clamp((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
}

export function cubicInOut(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

function hash01(n: number): number {
  let h = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** Resolve a CSS hex / rgb colour into an rgba() string for canvas gradients. */
export function withAlpha(color: string, alpha: number): string {
  const a = clamp(alpha, 0, 1);
  const c = color.trim();
  if (c.startsWith('#')) {
    let hex = c.slice(1);
    if (hex.length === 3) hex = hex.replace(/./g, (ch) => ch + ch);
    const r = Number.parseInt(hex.slice(0, 2), 16);
    const g = Number.parseInt(hex.slice(2, 4), 16);
    const b = Number.parseInt(hex.slice(4, 6), 16);
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
      return `rgba(${r}, ${g}, ${b}, ${a})`;
    }
  }
  const match = c.match(/rgba?\(([^)]+)\)/);
  if (match) {
    const parts = match[1]!.split(',').map((part) => Number.parseFloat(part));
    if (parts.length >= 3 && parts.every((part) => Number.isFinite(part))) {
      return `rgba(${parts[0]}, ${parts[1]}, ${parts[2]}, ${a})`;
    }
  }
  return `rgba(17, 73, 201, ${a})`;
}

export interface CameraBasis {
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

export function createCamera(
  elevRad: number,
  targetY: number,
  azRad: number = CAM_AZ,
  focusX = 0,
  focusZ = 0,
): CameraBasis {
  const cosEl = Math.cos(elevRad);
  const sinEl = Math.sin(elevRad);
  const x = focusX + CAM_DIST * cosEl * Math.sin(azRad);
  const y = targetY + CAM_DIST * sinEl;
  const z = focusZ + CAM_DIST * cosEl * Math.cos(azRad);

  let fx = focusX - x;
  let fy = targetY - y;
  let fz = focusZ - z;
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
export function collectEdges(parts: readonly MeshData[]): Uint32Array {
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

interface EllipseSpec {
  /** World-space oval that frames the beacon landform. */
  rx: number;
  rz: number;
  /** Ground-plane height at which the oval rim is measured. */
  y: number;
  /** Fraction of the viewport the oval spans at 1×. */
  fitW: number;
  fitH: number;
  /** Portrait phones: let the oval run past the side edges, capped by height. */
  portraitFitW: number;
  portraitFitH: number;
}

interface ViewSpec {
  camElevDeg: number;
  targetY: number;
  /** Desktop framing. */
  fitW: number;
  fitH: number;
  anchorX: number;
  anchorY: number;
  /** In-flow card framing (home narrow screens). */
  flowFitW: number;
  flowFitH: number;
  flowAnchorX: number;
  flowAnchorY: number;
  depthNear: number;
  depthSpan: number;
  isDesktop: (width: number, height: number) => boolean;
  /** When present, framing fits the projected oval instead of fitting bounds. */
  ellipse?: EllipseSpec;
}

/** Radial fade bands across the beacon oval rim (inner 0.62 → rim 1.0). */
export const BEACON_FADE_BANDS = 12;
export const BEACON_FADE_TABLE = Float32Array.from({ length: BEACON_FADE_BANDS }, (_, i) => {
  const t = (i + 0.5) / BEACON_FADE_BANDS;
  return 1 - t * t * (3 - 2 * t);
});

/** Shared numbers for the beacon view — Stage uses them for wheel-zoom anchoring. */export const BEACON_VIEW = {
  camElevDeg: 43,
  targetY: 2.4,
  anchorX: 0.5,
  anchorY: 0.5,
  mobileAnchorX: 0.43,
  mobileAnchorY: 0.46,
  ellipseRx: 13.2,
  ellipseRz: 10.6,
  ellipseY: 0.12,
  refWidth: 26.4,
  refDepth: 21.2,
  /** 1× framing: fraction of the viewport the projected oval spans. */
  fitW: 1.45,
  fitH: 1.32,
  portraitFitW: 1.85,
  portraitFitH: 1.05,
} as const;

/**
 * Solve the ground-plane focus (cam look-at x/z, fixed target height) that
 * projects the world point (x, y, z) onto the camera raw pixel (rawX, rawY).
 * Used to center a focused beacon exactly, compensating for terrain elevation
 * and the frame's oval-bbox centre offset.
 */
export function beaconFocusTarget(
  x: number,
  y: number,
  z: number,
  rawX: number,
  rawY: number,
  focal: number,
  yawOffset = 0,
  elevOffset = 0,
): [number, number] {
  const elev = BEACON_VIEW.camElevDeg * DEG + elevOffset;
  const az = CAM_AZ + yawOffset;
  const cam = createCamera(elev, BEACON_VIEW.targetY, az, 0, 0);
  const ax = rawX / focal;
  const ay = rawY / focal;
  const dx = cam.fx + ax * cam.rx - ay * cam.ux;
  const dy = cam.fy - ay * cam.uy;
  const dz = cam.fz + ax * cam.rz - ay * cam.uz;
  const t = (y - BEACON_VIEW.targetY - CAM_DIST * Math.sin(elev)) / dy;
  return [
    x - CAM_DIST * Math.cos(elev) * Math.sin(az) - t * dx,
    z - CAM_DIST * Math.cos(elev) * Math.cos(az) - t * dz,
  ];
}

/**
 * Class-level framing for `home` and `article`. `panel` pages take their
 * placement from `PANEL_PLACEMENTS` (one entry per panel model), so all panel
 * pages share one view class while each model keeps its own spot on the stage.
 */
const VIEW_SPECS: Record<'home' | 'article' | 'beacon', ViewSpec> = {
  home: {
    // Low, upward-looking camera: the pedestal drops out of frame while the
    // overhanging rim looms, which is what sells the dish's true 85 m scale.
    camElevDeg: -6,
    targetY: 2.0,
    fitW: 0.63,
    fitH: 1.08,
    anchorX: 0.625,
    anchorY: 0.685,
    flowFitW: 0.82,
    flowFitH: 0.51,
    flowAnchorX: 0.5,
    flowAnchorY: 0.57,
    depthNear: 26 - 7.6,
    depthSpan: 15.2,
    // Tablets and phones get a centred, uncropped composition below the hero.
    isDesktop: (width) => width >= 720,
  },
  article: {
    camElevDeg: 30,
    targetY: 0.72,
    fitW: 0.44,
    fitH: 0.86,
    anchorX: 0.755,
    anchorY: 0.53,
    flowFitW: 0.92,
    flowFitH: 0.36,
    flowAnchorX: 0.5,
    flowAnchorY: 0.3,
    depthNear: 17,
    depthSpan: 18,
    isDesktop: () => true,
  },
  beacon: {
    camElevDeg: BEACON_VIEW.camElevDeg,
    targetY: BEACON_VIEW.targetY,
    fitW: 1,
    fitH: 1,
    anchorX: BEACON_VIEW.anchorX,
    anchorY: BEACON_VIEW.anchorY,
    flowFitW: 1,
    flowFitH: 1,
    flowAnchorX: BEACON_VIEW.mobileAnchorX,
    flowAnchorY: BEACON_VIEW.mobileAnchorY,
    depthNear: 9,
    depthSpan: 52,
    isDesktop: () => true,
    ellipse: {
      rx: BEACON_VIEW.ellipseRx,
      rz: BEACON_VIEW.ellipseRz,
      y: BEACON_VIEW.ellipseY,
      fitW: BEACON_VIEW.fitW,
      fitH: BEACON_VIEW.fitH,
      portraitFitW: BEACON_VIEW.portraitFitW,
      portraitFitH: BEACON_VIEW.portraitFitH,
    },
  },
};

/** Per-model placement inside the shared `panel` view class. */
const PANEL_PLACEMENTS: Record<PanelModelKind, ViewSpec> = {
  recorder: {
    camElevDeg: 28,
    targetY: 0.12,
    fitW: 0.235,
    fitH: 0.64,
    anchorX: 0.72,
    anchorY: 0.55,
    flowFitW: 0.5,
    flowFitH: 0.22,
    flowAnchorX: 0.7,
    flowAnchorY: 0.8,
    depthNear: 21.5,
    depthSpan: 9,
    isDesktop: () => true,
  },
  cassette: {
    camElevDeg: 30,
    targetY: 0,
    fitW: 0.28,
    fitH: 0.56,
    anchorX: 0.74,
    anchorY: 0.56,
    flowFitW: 0.74,
    flowFitH: 0.3,
    flowAnchorX: 0.5,
    flowAnchorY: 0.74,
    depthNear: 22.5,
    depthSpan: 7.5,
    isDesktop: () => true,
  },
  theodolite: {
    camElevDeg: 22,
    targetY: 2.7,
    fitW: 0.26,
    fitH: 0.64,
    anchorX: 0.76,
    anchorY: 0.54,
    flowFitW: 0.74,
    flowFitH: 0.36,
    flowAnchorX: 0.5,
    flowAnchorY: 0.74,
    depthNear: 22,
    depthSpan: 9,
    isDesktop: () => true,
  },
  calabi: {
    camElevDeg: 26,
    targetY: 0,
    fitW: 0.43,
    fitH: 0.74,
    anchorX: 0.715,
    anchorY: 0.49,
    flowFitW: 0.6,
    flowFitH: 0.32,
    flowAnchorX: 0.5,
    flowAnchorY: 0.74,
    depthNear: 21.5,
    depthSpan: 9.5,
    isDesktop: () => true,
  },
};

function placementFor(scene: StageScene): ViewSpec {
  if (scene.view === 'panel') {
    const kind = scene.model.kind;
    if (kind === 'recorder' || kind === 'cassette' || kind === 'calabi' || kind === 'theodolite') {
      return PANEL_PLACEMENTS[kind];
    }
    return PANEL_PLACEMENTS.recorder;
  }
  return VIEW_SPECS[scene.view];
}

export interface Frame {
  focal: number;
  scale: number;
  anchorX: number;
  anchorY: number;
  centerX: number;
  centerY: number;
}

/** One translucent wireframe edge set captured mid-transition. */
interface SnapshotEdgeLayer {
  edges: Uint32Array;
  alpha: number;
}

/** Beacon contour layer frozen at interruption, faded out during the next segment. */
export interface SnapshotBeaconLayer {
  field: BeaconFieldModel;
  cam: CameraBasis;
  frame: Frame;
  focal: number;
  scale: number;
  alpha: number;
  revealRadius: number;
  revealCenterX: number;
  revealCenterY: number;
  depthNear: number;
  depthSpan: number;
}

/** Beacon pins layer frozen at interruption. */
export interface SnapshotPinsLayer {
  field: BeaconFieldModel;
  cam: CameraBasis;
  focal: number;
  scale: number;
  frame: Frame;
  alpha: number;
  revealRadius: number;
  revealCenterX: number;
  revealCenterY: number;
  selected: string | null;
  hover: string | null;
}

/** Effective view state of the last rendered frame. */
interface RenderedView {
  camElev: number;
  targetY: number;
  yaw: number;
  focusX: number;
  focusZ: number;
  depthNear: number;
  depthSpan: number;
  focal: number;
  scale: number;
  anchorX: number;
  anchorY: number;
  centerX: number;
  centerY: number;
  homeAlpha: number;
  telescopeElev: number;
}

/**
 * A rendered frame frozen at interruption: the next transition departs from
 * these exact vertex positions, edge layers and view parameters instead of
 * snapping back to the previous scene's rest pose.
 */
interface SnapshotSource extends RenderedView {
  count: number;
  positions: Float32Array;
  layers: SnapshotEdgeLayer[];
  beaconMap: SnapshotBeaconLayer | null;
  pins: SnapshotPinsLayer | null;
  width: number;
  height: number;
}

/** Snapshot edge layer remapped into the active slot indexing. */
interface SnapLayerRuntime {
  edges: Uint32Array;
  alpha: number;
}

export interface BeaconPaintOpts {
  alpha: number;
  revealRadius: number;
  revealCenterX: number;
  revealCenterY: number;
  selected: string | null;
  hover: string | null;
  time: number;
}

/** Project a world point through the given camera + frame. */
export function projectWorldPoint(
  x: number,
  y: number,
  z: number,
  cam: CameraBasis,
  focal: number,
  scale: number,
  frame: Frame,
): [number, number, number] {
  const dx = x - cam.x;
  const dy = y - cam.y;
  const dz = z - cam.z;
  const cx = dx * cam.rx + dz * cam.rz;
  const cy = dx * cam.ux + dy * cam.uy + dz * cam.uz;
  const cz = Math.max(1, dx * cam.fx + dy * cam.fy + dz * cam.fz);
  const inv = focal / cz;
  const rawX = cx * inv;
  const rawY = -cy * inv;
  return [
    frame.anchorX + (rawX - frame.centerX) * scale,
    frame.anchorY + (rawY - frame.centerY) * scale,
    cz,
  ];
}

export abstract class StageRendererCore {
  protected readonly telescope: RadioTelescopeModel;
  /** Lazily registered wireframe models (recorder / cassette / theodolite). */
  protected readonly registry = new Map<PanelModelKind, RegisteredModel>();
  protected palette: TelescopePalette;

  private readonly telescopeCount: number;
  private readonly foundationCount: number;
  private readonly yokeStart: number;
  private readonly yokeEnd: number;
  /** Telescope rest pose used for pairing / article framing (az 18°, pitch -36°). */
  private readonly telescopeRest: Float32Array;
  /** Telescope reference pose used for the homepage framing (az 0°, pitch -40°). */
  private readonly homeRest: Float32Array;

  private fromScene: StageScene | null = null;
  private toScene: StageScene | null = null;
  private fromFrame: Frame | null = null;
  private toFrame: Frame | null = null;
  private alignFromTo = false;

  /** Non-null while a transition departs from a frozen mid-flight snapshot. */
  protected snapshotSource: SnapshotSource | null = null;
  protected snapLayers: SnapLayerRuntime[] = [];
  protected nextEdgesInSlots: Uint32Array = new Uint32Array(0);

  /** Last rendered frame, used to resume an interrupted transition in place. */
  private lastSlotPos = new Float32Array(0);
  private lastSlotCount = 0;
  private lastView: RenderedView | null = null;
  private lastEdgeSnapshot: SnapshotEdgeLayer[] = [];
  private lastBeaconMap: SnapshotBeaconLayer | null = null;
  private lastPins: SnapshotPinsLayer | null = null;

  protected slotCount = 1;
  private slotCapacity = 0;
  protected fromWorld: Float32Array;
  protected toWorld: Float32Array;
  protected slotPos: Float32Array;
  protected screenX: Float32Array;
  protected screenY: Float32Array;
  protected viewZ: Float32Array;
  protected localTs: Float32Array;
  private stagger: Float32Array;
  private burstDir: Float32Array;
  /** Per-slot screen-space pointer repulsion (offset + velocity, CSS px). */
  private repelOffX: Float32Array;
  private repelOffY: Float32Array;
  private repelVelX: Float32Array;
  private repelVelY: Float32Array;
  private repelling = false;

  /** True when the last rendered frame skipped CPU per-vertex simulation. */
  private cpuFrameDirty = false;
  private readonly curState: VertexFrameState = {
    progress: 0,
    angle: 0,
    spin: 0,
    azimuth: 0,
    pitch: 0,
    cam: createCamera(0, 0),
    focal: 1,
    scale: 1,
    anchorX: 0,
    anchorY: 0,
    centerX: 0,
    centerY: 0,
    depthNear: 22,
    depthSpan: 9,
    sameTopology: true,
    snapshot: false,
    slotCount: 1,
  };
  private readonly lastState: VertexFrameState = { ...this.curState };
  private readonly gpuCtx: StageGpuFrame = {
    from: { view: 'home', model: { kind: 'telescope' } },
    to: { view: 'home', model: { kind: 'telescope' } },
    snapshot: false,
    progress: 0,
    angle: 0,
    spin: 0,
    azimuth: 0,
    pitch: 0,
    cam: createCamera(0, 0),
    focal: 1,
    scale: 1,
    anchorX: 0,
    anchorY: 0,
    centerX: 0,
    centerY: 0,
    depthNear: 22,
    depthSpan: 9,
    sameTopology: true,
    slotCount: 1,
    slotToFrom: new Int32Array(1).fill(0),
    slotToTo: new Int32Array(1).fill(0),
    stagger: new Float32Array(1),
    burstDir: new Float32Array(3),
    frozenFromWorld: null,
    repel: null,
    dt: 1 / 60,
  };

  private slotToFrom = new Int32Array(1).fill(-1);
  private slotToTo = new Int32Array(1).fill(-1);
  protected fromEdgesInSlots: Uint32Array = new Uint32Array(0);
  protected toEdgesInSlots: Uint32Array = new Uint32Array(0);
  protected sameTopology = true;

  protected beaconPoints: BeaconScreenPoint[] = [];

  protected width = 1;
  protected height = 1;
  protected dpr = 1;
  /** Viewport-derived stroke weight multiplier (1 on the desktop reference). */
  protected strokeScale = 1;

  protected constructor(telescope: RadioTelescopeModel, palette: TelescopePalette) {
    this.telescope = telescope;
    this.palette = palette;

    this.telescopeCount = telescope.vertexCount;
    this.foundationCount = telescope.foundation.positions.length / 3;
    const yokeCount = telescope.yoke.positions.length / 3;
    this.yokeStart = this.foundationCount;
    this.yokeEnd = this.foundationCount + yokeCount;

    this.telescopeRest = new Float32Array(this.telescopeCount * 3);
    writeTelescopeWorld(telescope, 18 * DEG, -36 * DEG, this.telescopeRest);

    this.homeRest = new Float32Array(this.telescopeCount * 3);
    writeTelescopeWorld(telescope, 0, -40 * DEG, this.homeRest);

    // Buffers start at the telescope's size and grow when a larger model registers.
    this.fromWorld = new Float32Array(this.telescopeCount * 3);
    this.toWorld = new Float32Array(this.telescopeCount * 3);
    this.slotPos = new Float32Array(0);
    this.screenX = new Float32Array(0);
    this.screenY = new Float32Array(0);
    this.viewZ = new Float32Array(0);
    this.localTs = new Float32Array(0);
    this.stagger = new Float32Array(0);
    this.burstDir = new Float32Array(0);
    this.repelOffX = new Float32Array(0);
    this.repelOffY = new Float32Array(0);
    this.repelVelX = new Float32Array(0);
    this.repelVelY = new Float32Array(0);
    this.ensureCapacity(this.telescopeCount);
  }

  get hasScene(): boolean {
    return this.fromScene !== null;
  }

  /** Register a lazily-built wireframe model; safe to call after first paint. */
  registerModel(kind: PanelModelKind, model: RegisteredModel): void {
    this.registry.set(kind, model);
    this.ensureCapacity(Math.max(model.count, this.slotCount));
    if (this.fromScene && this.toScene) {
      this.toFrame = this.computeFrame(this.toScene);
      this.fromFrame =
        this.alignFromTo || this.snapshotSource ? this.toFrame : this.computeFrame(this.fromScene);
    }
    this.onScenePrepared();
  }

  hasModel(kind: PanelModelKind): boolean {
    return this.registry.has(kind);
  }

  /** Diagnostics for perf probes: which renderer/path handled the last frame. */
  debugGpuInfo(): {
    renderer: 'canvas2d' | 'webgl2';
    gpuSupported: boolean;
    gpuMorphActive: boolean;
    gpuRepelActive: boolean;
  } {
    return {
      renderer: 'canvas2d',
      gpuSupported: false,
      gpuMorphActive: false,
      gpuRepelActive: false,
    };
  }

  /** WebGL2 overrides this to enable vertex-shader morphing. */
  protected gpuMorphEnabled(): boolean {
    return false;
  }

  /**
   * Prepare GPU state (slot texture, pose uniforms, repulsion pass) for one
   * frame. Returning false falls back to the CPU vertex simulation this frame.
   */
  protected prepareGpuFrame(_frame: StageGpuFrame): boolean {
    return false;
  }

  /** Called whenever slot pairing / edge layers change and GPU tables must rebuild. */
  protected onScenePrepared(): void {}

  /** Raw local-space vertex data for a model, used by the GPU pose shader. */
  protected gpuModelData(model: StageModel): GpuModelData | null {
    if (model.kind === 'telescope') {
      const t = this.telescope;
      const f = t.foundation.positions;
      const y = t.yoke.positions;
      const d = t.dish.positions;
      const count = (f.length + y.length + d.length) / 3;
      const positions = new Float32Array(count * 3);
      positions.set(f, 0);
      positions.set(y, f.length);
      positions.set(d, f.length + y.length);
      const parts = new Float32Array(count);
      const yokeStart = f.length / 3;
      const dishStart = (f.length + y.length) / 3;
      parts.fill(1, yokeStart, dishStart);
      parts.fill(2, dishStart);
      return {
        kind: GPU_KIND.telescope,
        count,
        positions,
        parts,
        slice: null,
        consts: [t.pivotHeight],
      };
    }
    if (model.kind === 'terrain') {
      return {
        kind: GPU_KIND.terrain,
        count: model.terrain.vertexCount,
        positions: model.terrain.mesh.positions,
        parts: null,
        slice: null,
        consts: [],
      };
    }
    if (model.kind === 'beacon') {
      return {
        kind: GPU_KIND.identity,
        count: model.field.vertexCount,
        positions: model.field.rest,
        parts: null,
        slice: null,
        consts: [],
      };
    }
    return this.registry.get(model.kind)?.gpu ?? null;
  }

  /** Grow the per-slot scratch buffers; new slots get the same deterministic seeds. */
  protected ensureCapacity(size: number): void {
    const target = Math.max(1, size);
    if (target <= this.slotCapacity) return;
    const copy3 = (arr: Float32Array): Float32Array => {
      const next = new Float32Array(target * 3);
      next.set(arr);
      return next;
    };
    const copy1 = (arr: Float32Array): Float32Array => {
      const next = new Float32Array(target);
      next.set(arr);
      return next;
    };
    this.slotPos = copy3(this.slotPos);
    this.burstDir = copy3(this.burstDir);
    this.screenX = copy1(this.screenX);
    this.screenY = copy1(this.screenY);
    this.viewZ = copy1(this.viewZ);
    this.localTs = copy1(this.localTs);
    this.localTs.fill(1, this.slotCapacity);
    this.stagger = copy1(this.stagger);
    this.repelOffX = copy1(this.repelOffX);
    this.repelOffY = copy1(this.repelOffY);
    this.repelVelX = copy1(this.repelVelX);
    this.repelVelY = copy1(this.repelVelY);
    for (let k = this.slotCapacity; k < target; k += 1) {
      this.stagger[k] = hash01(k * 2 + 11);
      this.burstDir[k * 3] = (hash01(k * 3 + 101) - 0.5) * 1.7;
      this.burstDir[k * 3 + 1] = (hash01(k * 3 + 202) - 0.25) * 1.5;
      this.burstDir[k * 3 + 2] = (hash01(k * 3 + 303) - 0.5) * 1.7;
    }
    this.slotCapacity = target;
  }

  resize(width: number, height: number, dpr: number): void {
    this.width = Math.max(1, width);
    this.height = Math.max(1, height);
    this.dpr = dpr;
    this.strokeScale = computeStrokeScale(this.width, this.height);
    const snap = this.snapshotSource;
    if (snap) {
      // Keep the frozen source aligned with the new viewport proportions.
      const sx = this.width / Math.max(1, snap.width);
      const sy = this.height / Math.max(1, snap.height);
      snap.anchorX *= sx;
      snap.anchorY *= sy;
      snap.focal *= sy;
      snap.scale *= Math.min(sx, sy);
      snap.width = this.width;
      snap.height = this.height;
    }
    if (this.fromScene && this.toScene) {
      this.toFrame = this.computeFrame(this.toScene);
      this.fromFrame =
        this.alignFromTo || this.snapshotSource ? this.toFrame : this.computeFrame(this.fromScene);
    }
    this.onResize();
  }

  setPalette(palette: TelescopePalette): void {
    this.palette = palette;
    this.onPaletteChange();
  }

  /** Release any renderer-owned resources (overlay canvases, GL contexts). */
  dispose(): void {}

  /**
   * Copy the screen-space projection (CSS px inside the stage) of the vertices
   * rendered in the most recent frame. Used by the boot loader's dot landing so
   * the points settle exactly on the current model's vertices.
   */
  getProjectedVertices(): Float32Array {
    if (this.cpuFrameDirty) this.materializeCpuFrame();
    const n = Math.min(this.lastSlotCount, this.screenX.length, this.screenY.length);
    if (n < 1) return new Float32Array(0);
    const out = new Float32Array(n * 2);
    for (let i = 0; i < n; i += 1) {
      out[i * 2] = this.screenX[i]!;
      out[i * 2 + 1] = this.screenY[i]!;
    }
    return out;
  }

  /**
   * Vertex-index pairs (pairs of indices into `getProjectedVertices()`) for the
   * dominant edge layer actually painted in the most recent frame. Shared by
   * both renderers (WebGL2 and Canvas 2D) because the slot indexing and edge
   * layers live in this core. The boot loader's settle phase strokes these to
   * hand the ∞ dust off to the real wireframe. Returns null before the first
   * frame or when the frame has no edge layer to show.
   */
  getProjectedEdges(): Uint32Array | null {
    const n = this.lastSlotCount;
    if (n < 1) return null;
    let best: SnapshotEdgeLayer | null = null;
    for (const layer of this.lastEdgeSnapshot) {
      if (layer.edges.length === 0 || layer.alpha <= 0.02) continue;
      if (!best || layer.alpha > best.alpha) best = layer;
    }
    if (!best) return null;
    const edges = best.edges;
    const limit = n;
    // Copy only valid slot pairs (defensive: unmapped endpoints were clamped to 0).
    let valid = 0;
    for (let i = 0; i + 1 < edges.length; i += 2) {
      if (edges[i]! < limit && edges[i + 1]! < limit) valid += 2;
    }
    if (valid === 0) return null;
    const out = new Uint32Array(valid);
    let w = 0;
    for (let i = 0; i + 1 < edges.length; i += 2) {
      const a = edges[i]!;
      const b = edges[i + 1]!;
      if (a < limit && b < limit) {
        out[w++] = a;
        out[w++] = b;
      }
    }
    return out;
  }

  /**
   * Define the current source → target transition. When `alignFromTo` is true
   * the source is drawn with the target's framing (used for a direct article
   * page load, where there is no previous page to stay aligned with).
   */
  setScene(from: StageScene, to: StageScene, options?: { alignFromTo?: boolean }): void {
    this.snapshotSource = null;
    this.snapLayers = [];
    this.nextEdgesInSlots = new Uint32Array(0);
    this.fromScene = from;
    this.toScene = to;

    const fromModel = from.model;
    const toModel = to.model;
    const fromCount = this.modelCount(fromModel);
    const toCount = this.modelCount(toModel);
    const slotCount = Math.max(fromCount, toCount, 1);
    this.slotCount = slotCount;

    const sameKind = fromModel.kind === toModel.kind;
    const sameTerrainLattice =
      sameKind &&
      fromModel.kind === 'terrain' &&
      toModel.kind === 'terrain' &&
      fromModel.terrain.cols === toModel.terrain.cols &&
      fromModel.terrain.rows === toModel.terrain.rows;
    const sameTopology =
      sameKind && fromCount === toCount && (fromModel.kind !== 'terrain' || sameTerrainLattice);
    this.sameTopology = sameTopology;

    const slotToFrom = new Int32Array(slotCount).fill(-1);
    const slotToTo = new Int32Array(slotCount).fill(-1);
    const fromIndexToSlot = new Int32Array(fromCount).fill(-1);
    const toIndexToSlot = new Int32Array(toCount).fill(-1);

    if (sameTopology) {
      for (let i = 0; i < slotCount; i += 1) {
        slotToFrom[i] = i < fromCount ? i : -1;
        slotToTo[i] = i < toCount ? i : -1;
        if (i < fromCount) fromIndexToSlot[i] = i;
        if (i < toCount) toIndexToSlot[i] = i;
      }
    } else {
      const fromRest = this.restPositions(fromModel);
      const toRest = this.restPositions(toModel);
      const orderFrom = mortonOrder(fromRest);
      const orderTo = mortonOrder(toRest);
      const pairs = Math.min(fromCount, toCount);
      for (let k = 0; k < pairs; k += 1) {
        const fi = orderFrom[k]!;
        const ti = orderTo[k]!;
        slotToFrom[k] = fi;
        slotToTo[k] = ti;
        fromIndexToSlot[fi] = k;
        toIndexToSlot[ti] = k;
      }
      // Unequal topologies: every vertex participates, no vertex is dropped.
      // Pairs = min(from, to) are first zipped 1:1 in Morton order above; any
      // surplus on the LARGER side rides onto a partner in the smaller side,
      // indexed by floor(k * otherCount / selfCount):
      //   - from larger  → many from-vertices share one to-vertex (many-to-one);
      //   - to larger    → one from-vertex fans out into many to-vertices
      //                    (one-to-many, the loop right below).
      // Surplus coordinates are used only to pick partners by Morton order, so
      // e.g. a 280-vertex cassette dissolves out of / blooms into the same
      // particle field as the 6,565-vertex telescope.
      for (let k = pairs; k < fromCount && k < slotCount; k += 1) {
        const fi = orderFrom[k]!;
        const ti = orderTo[Math.min(toCount - 1, Math.floor((k * toCount) / fromCount))]!;
        slotToFrom[k] = fi;
        slotToTo[k] = ti;
        fromIndexToSlot[fi] = k;
      }
      for (let k = pairs; k < toCount && k < slotCount; k += 1) {
        const ti = orderTo[k]!;
        const fi = orderFrom[Math.min(fromCount - 1, Math.floor((k * fromCount) / toCount))]!;
        slotToFrom[k] = fi;
        slotToTo[k] = ti;
        toIndexToSlot[ti] = k;
      }
    }

    this.slotToFrom = slotToFrom;
    this.slotToTo = slotToTo;

    const fromEdgesRaw = this.modelEdges(fromModel);
    const toEdgesRaw = this.modelEdges(toModel);
    const remap = (raw: Uint32Array, mapping: Int32Array): Uint32Array => {
      if (sameTopology) return raw;
      const out = new Uint32Array(raw.length);
      for (let i = 0; i < raw.length; i += 1) {
        const slotIndex = mapping[raw[i]!];
        out[i] = slotIndex! >= 0 ? slotIndex! : 0;
      }
      return out;
    };
    this.fromEdgesInSlots = remap(fromEdgesRaw, fromIndexToSlot);
    this.toEdgesInSlots = remap(toEdgesRaw, toIndexToSlot);

    const bufferSlots = Math.max(slotCount, 1);
    this.ensureCapacity(bufferSlots);
    if (this.fromWorld.length < Math.max(fromCount, 1) * 3) {
      this.fromWorld = new Float32Array(Math.max(fromCount, 1) * 3);
    }
    if (this.toWorld.length < Math.max(toCount, 1) * 3) {
      this.toWorld = new Float32Array(Math.max(toCount, 1) * 3);
    }

    const targetFrame = this.computeFrame(to);
    this.toFrame = targetFrame;
    this.alignFromTo = Boolean(options?.alignFromTo);
    this.fromFrame = this.alignFromTo ? targetFrame : this.computeFrame(from);
    this.onScenePrepared();
  }

  /**
   * Start a transition from whatever was last rendered (possibly mid-morph)
   * toward `to`. The frozen vertex positions, translucent edge layers and view
   * parameters become the source side, so an interrupted navigation continues
   * from where the wireframe currently is instead of restarting.
   * Returns false when there is no rendered frame to resume from.
   */
  setSceneFromCurrent(to: StageScene): boolean {
    // A GPU-rendered previous frame hasn't written CPU vertex buffers yet.
    if (this.cpuFrameDirty) this.materializeCpuFrame();
    const view = this.lastView;
    const count = this.lastSlotCount;
    if (!view || count < 1) return false;

    const toModel = to.model;
    const toCount = this.modelCount(toModel);
    if (toCount < 1) return false;

    const positions = new Float32Array(count * 3);
    positions.set(this.lastSlotPos.subarray(0, count * 3));
    const layers = this.lastEdgeSnapshot
      .filter((layer) => layer.alpha > 0.02 && layer.edges.length > 0)
      .sort((a, b) => b.alpha - a.alpha)
      .slice(0, 3)
      .map((layer) => ({ edges: layer.edges, alpha: layer.alpha }));

    const slotCount = Math.max(count, toCount, 1);
    this.slotCount = slotCount;
    this.sameTopology = false;
    this.alignFromTo = false;
    this.snapshotSource = {
      count,
      positions,
      layers,
      beaconMap: this.lastBeaconMap,
      pins: this.lastPins,
      width: this.width,
      height: this.height,
      ...view,
    };
    this.fromScene = this.toScene ?? to;
    this.toScene = to;

    // Pair the frozen vertices with the new target's rest pose in Morton order.
    const toRest = this.restPositions(toModel);
    const orderFrom = mortonOrder(positions);
    const orderTo = mortonOrder(toRest);
    const pairs = Math.min(count, toCount);
    const slotToFrom = new Int32Array(slotCount).fill(-1);
    const slotToTo = new Int32Array(slotCount).fill(-1);
    const fromIndexToSlot = new Int32Array(count).fill(-1);
    const toIndexToSlot = new Int32Array(toCount).fill(-1);
    for (let k = 0; k < pairs; k += 1) {
      const fi = orderFrom[k]!;
      const ti = orderTo[k]!;
      slotToFrom[k] = fi;
      slotToTo[k] = ti;
      fromIndexToSlot[fi] = k;
      toIndexToSlot[ti] = k;
    }
    for (let k = pairs; k < count && k < slotCount; k += 1) {
      const fi = orderFrom[k]!;
      const ti = orderTo[Math.min(toCount - 1, Math.floor((k * toCount) / count))]!;
      slotToFrom[k] = fi;
      slotToTo[k] = ti;
      fromIndexToSlot[fi] = k;
    }
    for (let k = pairs; k < toCount && k < slotCount; k += 1) {
      const ti = orderTo[k]!;
      const fi = orderFrom[Math.min(count - 1, Math.floor((k * count) / toCount))]!;
      slotToFrom[k] = fi;
      slotToTo[k] = ti;
      toIndexToSlot[ti] = k;
    }
    this.slotToFrom = slotToFrom;
    this.slotToTo = slotToTo;

    const bufferSlots = Math.max(slotCount, 1);
    this.ensureCapacity(bufferSlots);
    if (this.fromWorld.length < bufferSlots * 3) {
      this.fromWorld = new Float32Array(bufferSlots * 3);
    }
    if (this.toWorld.length < Math.max(toCount, 1) * 3) {
      this.toWorld = new Float32Array(Math.max(toCount, 1) * 3);
    }

    // Frozen world positions laid out in the new slot indexing.
    const fromWorld = this.fromWorld;
    for (let k = 0; k < slotCount; k += 1) {
      const fi = slotToFrom[k]!;
      const o = k * 3;
      if (fi < 0) {
        fromWorld[o] = 0;
        fromWorld[o + 1] = 0;
        fromWorld[o + 2] = 0;
        continue;
      }
      const fo = fi * 3;
      fromWorld[o] = positions[fo]!;
      fromWorld[o + 1] = positions[fo + 1]!;
      fromWorld[o + 2] = positions[fo + 2]!;
    }

    // Snapshot wireframe layers remapped into the new slot indexing.
    this.snapLayers = layers.map((layer) => {
      const remapped = new Uint32Array(layer.edges.length);
      for (let i = 0; i < layer.edges.length; i += 1) {
        const slot = fromIndexToSlot[layer.edges[i]!]!;
        remapped[i] = slot >= 0 ? slot : 0;
      }
      return {
        edges: remapped,
        alpha: layer.alpha,
      };
    });

    // Target edges remapped into the new slot indexing.
    const toRaw = this.modelEdges(toModel);
    const toEdges = new Uint32Array(toRaw.length);
    for (let i = 0; i < toRaw.length; i += 1) {
      const slot = toIndexToSlot[toRaw[i]!]!;
      toEdges[i] = slot >= 0 ? slot : 0;
    }
    this.nextEdgesInSlots = toEdges;

    const targetFrame = this.computeFrame(to);
    this.toFrame = targetFrame;
    this.fromFrame = targetFrame;
    this.onScenePrepared();
    return true;
  }

  private modelCount(model: StageModel): number {
    if (model.kind === 'telescope') return this.telescopeCount;
    if (model.kind === 'terrain') return model.terrain.vertexCount;
    if (model.kind === 'beacon') return model.field.vertexCount;
    return this.registry.get(model.kind)?.count ?? 0;
  }

  private modelEdges(model: StageModel): Uint32Array {
    if (model.kind === 'telescope') {
      const t = this.telescope;
      return collectEdges([t.foundation, t.yoke, t.dish]);
    }
    if (model.kind === 'terrain') return collectEdges([model.terrain.mesh]);
    if (model.kind === 'beacon') return model.field.edges;
    return this.registry.get(model.kind)!.edges();
  }

  private restPositions(model: StageModel): Float32Array {
    if (model.kind === 'telescope') return this.telescopeRest;
    if (model.kind === 'terrain') {
      const out = new Float32Array(model.terrain.vertexCount * 3);
      writeTerrainWorld(model.terrain, 0, TERRAIN_LIFT, out);
      return out;
    }
    if (model.kind === 'beacon') return model.field.rest;
    return this.registry.get(model.kind)!.rest;
  }

  private computeFrame(scene: StageScene): Frame {
    const spec = placementFor(scene);
    const cam = createCamera(spec.camElevDeg * DEG, spec.targetY);
    const focal = (this.height * 0.5) / Math.tan(FOV_DEG * DEG * 0.5);

    // Beacon view: frame the oval landform itself. The map ends in a soft
    // alpha-faded elliptical rim, so the oval should sit almost edge-to-edge on
    // landscape screens; on portrait phones fit its height and let the long
    // axis crop into the viewport, leaving the curved top/bottom rim visible.
    if (spec.ellipse) {
      const { rx, rz, y, fitW, fitH, portraitFitW, portraitFitH } = spec.ellipse;
      let ovalMinX = Infinity;
      let ovalMaxX = -Infinity;
      let ovalMinY = Infinity;
      let ovalMaxY = -Infinity;
      const takePoint = (wx: number, wy: number, wz: number): void => {
        const dx = wx - cam.x;
        const dy = wy - cam.y;
        const dz = wz - cam.z;
        const cx = dx * cam.rx + dz * cam.rz;
        const cy = dx * cam.ux + dy * cam.uy + dz * cam.uz;
        const cz = Math.max(1, dx * cam.fx + dy * cam.fy + dz * cam.fz);
        const inv = focal / cz;
        const px = cx * inv;
        const py = -cy * inv;
        if (px < ovalMinX) ovalMinX = px;
        if (px > ovalMaxX) ovalMaxX = px;
        if (py < ovalMinY) ovalMinY = py;
        if (py > ovalMaxY) ovalMaxY = py;
      };

      if (scene.model.kind === 'beacon') {
        // Fit the actual raised landform inside the oval (includes hill height,
        // so peaks near the far rim are never cropped by the viewport edge).
        const pos = scene.model.field.surface.positions;
        for (let i = 0; i < pos.length; i += 3) {
          const wx = pos[i]!;
          const wz = pos[i + 2]!;
          const ex = wx / rx;
          const ez = wz / rz;
          if (ex * ex + ez * ez > 1) continue;
          takePoint(wx, pos[i + 1]!, wz);
        }
      } else {
        const STEPS = 72;
        for (let k = 0; k < STEPS; k += 1) {
          const theta = (k / STEPS) * Math.PI * 2;
          takePoint(rx * Math.cos(theta), y, rz * Math.sin(theta));
        }
      }
      const ovalW = Math.max(1, ovalMaxX - ovalMinX);
      const ovalH = Math.max(1, ovalMaxY - ovalMinY);
      const portrait = this.height > this.width * 1.05;
      const ovalScale = portrait
        ? Math.min((this.width * portraitFitW) / ovalW, (this.height * portraitFitH) / ovalH)
        : Math.min((this.width * fitW) / ovalW, (this.height * fitH) / ovalH);
      return {
        focal,
        scale: ovalScale,
        anchorX: this.width * (portrait ? spec.flowAnchorX : spec.anchorX),
        anchorY: this.height * (portrait ? spec.flowAnchorY : spec.anchorY),
        centerX: (ovalMinX + ovalMaxX) * 0.5,
        centerY: (ovalMinY + ovalMaxY) * 0.5,
      };
    }

    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;

    const project = (positions: Float32Array, skipStart = -1, skipEnd = -1): void => {
      for (let i = 0; i < positions.length; i += 3) {
        const vi = i / 3;
        if (vi >= skipStart && vi < skipEnd) continue;
        const dx = positions[i]! - cam.x;
        const dy = positions[i + 1]! - cam.y;
        const dz = positions[i + 2]! - cam.z;
        const cx = dx * cam.rx + dz * cam.rz;
        const cy = dx * cam.ux + dy * cam.uy + dz * cam.uz;
        const cz = Math.max(1, dx * cam.fx + dy * cam.fy + dz * cam.fz);
        const inv = focal / cz;
        const px = cx * inv;
        const py = -cy * inv;
        if (px < minX) minX = px;
        if (px > maxX) maxX = px;
        if (py < minY) minY = py;
        if (py > maxY) maxY = py;
      }
    };

    if (scene.view === 'home') {
      // Mirror TelescopeRenderer.computeReferenceFrame: foundation + dish only.
      project(this.homeRest, this.yokeStart, this.yokeEnd);
    } else {
      project(this.restPositions(scene.model));
    }

    const boundsW = Math.max(1, maxX - minX);
    const boundsH = Math.max(1, maxY - minY);
    const centerX = (minX + maxX) * 0.5;
    const centerY = (minY + maxY) * 0.5;

    const desktop = spec.isDesktop(this.width, this.height);
    const fitW = this.width * (desktop ? spec.fitW : spec.flowFitW);
    const fitH = this.height * (desktop ? spec.fitH : spec.flowFitH);
    const scale = Math.min(fitW / boundsW, fitH / boundsH);
    const anchorX = this.width * (desktop ? spec.anchorX : spec.flowAnchorX);
    const anchorY = this.height * (desktop ? spec.anchorY : spec.flowAnchorY);

    return { focal, scale, anchorX, anchorY, centerX, centerY };
  }

  /**
   * CPU reference path: pose both models, morph every slot, project to screen
   * and (optionally) integrate pointer repulsion. Used by the Canvas 2D
   * renderer, WebGL devices without float render targets, and on-demand
   * materialisation for boot-loader targets / interrupted-transition snapshots.
   */
  private computeSlots(
    state: VertexFrameState,
    applyRepel: boolean,
    repel: { x: number; y: number } | null,
    repelDt: number,
  ): void {
    const from = this.fromScene;
    const to = this.toScene;
    if (!from || !to) return;
    const progress = state.progress;
    const { angle, spin, azimuth, pitch, cam, focal, scale, anchorX, anchorY, centerX, centerY } =
      state;
    const N = state.slotCount;

    if (!state.snapshot) {
      this.writeModelWorld(from.model, azimuth, pitch, angle, spin, this.fromWorld);
    }
    this.writeModelWorld(to.model, azimuth, pitch, angle, spin, this.toWorld);

    const slotPos = this.slotPos;
    const fromWorld = this.fromWorld;
    const toWorld = this.toWorld;
    const slotToFrom = this.slotToFrom;
    const slotToTo = this.slotToTo;
    const stagger = this.stagger;
    const burstDir = this.burstDir;
    const localTs = this.localTs;

    for (let k = 0; k < N; k += 1) {
      const fi = slotToFrom[k]!;
      const ti = slotToTo[k]!;
      const o = k * 3;
      if (fi < 0) {
        const toOffset = ti >= 0 ? ti * 3 : 0;
        slotPos[o] = toWorld[toOffset]!;
        slotPos[o + 1] = toWorld[toOffset + 1]!;
        slotPos[o + 2] = toWorld[toOffset + 2]!;
        localTs[k] = 1;
        continue;
      }
      // Snapshot source positions are already laid out by new slot index.
      const fo = state.snapshot ? k * 3 : fi * 3;
      const fx0 = fromWorld[fo]!;
      const fy0 = fromWorld[fo + 1]!;
      const fz0 = fromWorld[fo + 2]!;

      if (ti < 0 || progress <= 0) {
        slotPos[o] = fx0;
        slotPos[o + 1] = fy0;
        slotPos[o + 2] = fz0;
        localTs[k] = 0;
        continue;
      }
      const toOffset = ti * 3;
      if (progress >= 1) {
        slotPos[o] = toWorld[toOffset]!;
        slotPos[o + 1] = toWorld[toOffset + 1]!;
        slotPos[o + 2] = toWorld[toOffset + 2]!;
        localTs[k] = 1;
        continue;
      }

      let local: number;
      let e: number;
      if (state.sameTopology) {
        local = progress;
        e = cubicInOut(progress);
      } else {
        const delay = stagger[k]! * STAGGER_WINDOW;
        local = clamp((progress - delay) / (1 - STAGGER_WINDOW), 0, 1);
        e = cubicInOut(local);
      }
      localTs[k] = local;

      let x = fx0 + (toWorld[toOffset]! - fx0) * e;
      let y = fy0 + (toWorld[toOffset + 1]! - fy0) * e;
      let z = fz0 + (toWorld[toOffset + 2]! - fz0) * e;

      if (!state.sameTopology && local > 0 && local < 1) {
        const arc = Math.sin(Math.PI * local) * BURST_STRENGTH;
        x += burstDir[o]! * arc;
        y += burstDir[o + 1]! * arc;
        z += burstDir[o + 2]! * arc;
      }
      slotPos[o] = x;
      slotPos[o + 1] = y;
      slotPos[o + 2] = z;
    }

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

    if (applyRepel) {
      if (repel) {
        this.applyRepulsion(screenX, screenY, N, repel.x, repel.y, repelDt);
      } else if (this.repelling) {
        this.applyRepulsion(screenX, screenY, N, null, 0, repelDt);
      }
    }
  }

  /** Re-run the CPU vertex simulation for the last rendered frame on demand. */
  private materializeCpuFrame(): void {
    if (!this.cpuFrameDirty || !this.fromScene || !this.toScene) {
      this.cpuFrameDirty = false;
      return;
    }
    const state = this.lastState;
    this.computeSlots(state, false, null, 0);
    const n = state.slotCount;
    if (this.lastSlotPos.length < n * 3) this.lastSlotPos = new Float32Array(n * 3);
    this.lastSlotPos.set(this.slotPos.subarray(0, n * 3));
    this.cpuFrameDirty = false;
  }

  render(params: StageRenderParams): StageTelemetry {
    const from = this.fromScene;
    const to = this.toScene;
    const fromFrame = this.fromFrame;
    const toFrame = this.toFrame;
    if (!from || !to || !fromFrame || !toFrame) {
      return {
        anchorX: this.width * 0.6,
        anchorY: this.height * 0.66,
        progress: 0,
        beacons: [],
        beaconFrame: null,
      };
    }

    const { width, height } = this;
    const progress = clamp(params.progress, 0, 1);
    const angle = params.angle;
    const spin = params.spin ?? angle;
    const time = params.time ?? spin;
    const viewT = smoothstep(0, 1, progress);

    const snap = this.snapshotSource;
    const fromSpec = placementFor(from);
    const toSpec = placementFor(to);
    const fromBeacon = from.view === 'beacon';
    const toBeacon = to.view === 'beacon';
    const beaconYawOff = params.beaconYaw ?? 0;
    const beaconElevOff = params.beaconElev ?? 0;
    const beaconZoom = Math.max(0.5, params.beaconZoom ?? 1);
    const bFocusX = params.beaconFocusX ?? 0;
    const bFocusZ = params.beaconFocusZ ?? 0;

    // Source-side view parameters: either the previous scene or the frozen
    // snapshot of the last rendered frame when resuming an interrupted morph.
    const fromCamElev = snap
      ? snap.camElev
      : fromSpec.camElevDeg * DEG + (fromBeacon ? beaconElevOff : 0);
    const fromTargetY = snap ? snap.targetY : fromSpec.targetY;
    const fromYaw = snap ? snap.yaw : CAM_AZ + (fromBeacon ? beaconYawOff : 0);
    const fromFocusX = snap ? snap.focusX : fromBeacon ? bFocusX : 0;
    const fromFocusZ = snap ? snap.focusZ : fromBeacon ? bFocusZ : 0;
    const fromDepthNear = snap ? snap.depthNear : fromSpec.depthNear;
    const fromDepthSpan = snap ? snap.depthSpan : fromSpec.depthSpan;
    const fromFocal = snap ? snap.focal : fromFrame.focal;
    const fromScale = snap ? snap.scale : fromFrame.scale * (fromBeacon ? beaconZoom : 1);
    const fromAnchorX = snap ? snap.anchorX : fromFrame.anchorX;
    const fromAnchorY = snap ? snap.anchorY : fromFrame.anchorY;
    const fromCenterX = snap ? snap.centerX : fromFrame.centerX;
    const fromCenterY = snap ? snap.centerY : fromFrame.centerY;

    const camElev = lerp(
      fromCamElev,
      toSpec.camElevDeg * DEG + (toBeacon ? beaconElevOff : 0),
      viewT,
    );
    const targetY = lerp(fromTargetY, toSpec.targetY, viewT);
    const camYaw = lerp(fromYaw, CAM_AZ + (toBeacon ? beaconYawOff : 0), viewT);
    const focusX = lerp(fromFocusX, toBeacon ? bFocusX : 0, viewT);
    const focusZ = lerp(fromFocusZ, toBeacon ? bFocusZ : 0, viewT);
    const cam = createCamera(camElev, targetY, camYaw, focusX, focusZ);
    const depthNear = lerp(fromDepthNear, toSpec.depthNear, viewT);
    const depthSpan = lerp(fromDepthSpan, toSpec.depthSpan, viewT);

    const focal = lerp(fromFocal, toFrame.focal, viewT);
    const toScale = toFrame.scale * (toBeacon ? beaconZoom : 1);
    const scale = lerp(fromScale, toScale, viewT);
    const anchorX = lerp(fromAnchorX, toFrame.anchorX, viewT);
    const anchorY = lerp(fromAnchorY, toFrame.anchorY, viewT);
    const centerX = lerp(fromCenterX, toFrame.centerX, viewT);
    const centerY = lerp(fromCenterY, toFrame.centerY, viewT);

    const articleElevDeg = clamp(
      ELEVATION_MID_DEG + 20 * Math.sin(angle * 0.55 + 0.25),
      ELEVATION_MIN_DEG,
      ELEVATION_MAX_DEG,
    );
    const articleElev = articleElevDeg * DEG;
    const fromElev = snap
      ? snap.telescopeElev
      : from.view === 'home'
        ? params.homeElevation
        : articleElev;
    const toElev = to.view === 'home' ? params.homeElevation : articleElev;
    const telescopeElev = lerp(fromElev, toElev, viewT);
    const azimuth = 18 * DEG + angle;
    const N = this.slotCount;

    // Screen-space pointer repulsion (all pages except the beacon survey):
    // applied to projected screen coords only, so world positions stay clean
    // for morph snapshots; vertices spring back once the pointer leaves.
    const repel = to.view === 'beacon' ? null : (params.repel ?? null);
    const repelDt = clamp(params.dt ?? 1 / 60, 1 / 240, 0.05);

    const state = this.curState;
    state.progress = progress;
    state.angle = angle;
    state.spin = spin;
    state.azimuth = azimuth;
    state.pitch = -telescopeElev;
    state.cam = cam;
    state.focal = focal;
    state.scale = scale;
    state.anchorX = anchorX;
    state.anchorY = anchorY;
    state.centerX = centerX;
    state.centerY = centerY;
    state.depthNear = depthNear;
    state.depthSpan = depthSpan;
    state.sameTopology = this.sameTopology;
    state.snapshot = snap !== null;
    state.slotCount = N;

    let usedGpu = false;
    if (this.gpuMorphEnabled()) {
      const gctx = this.gpuCtx;
      gctx.from = from;
      gctx.to = to;
      gctx.snapshot = snap !== null;
      gctx.progress = progress;
      gctx.angle = angle;
      gctx.spin = spin;
      gctx.azimuth = azimuth;
      gctx.pitch = -telescopeElev;
      gctx.cam = cam;
      gctx.focal = focal;
      gctx.scale = scale;
      gctx.anchorX = anchorX;
      gctx.anchorY = anchorY;
      gctx.centerX = centerX;
      gctx.centerY = centerY;
      gctx.depthNear = depthNear;
      gctx.depthSpan = depthSpan;
      gctx.sameTopology = this.sameTopology;
      gctx.slotCount = N;
      gctx.slotToFrom = this.slotToFrom;
      gctx.slotToTo = this.slotToTo;
      gctx.stagger = this.stagger;
      gctx.burstDir = this.burstDir;
      gctx.frozenFromWorld = snap ? this.fromWorld : null;
      gctx.repel = repel;
      gctx.dt = repelDt;
      usedGpu = this.prepareGpuFrame(gctx);
    }
    if (!usedGpu) this.computeSlots(state, true, repel, repelDt);

    this.beginFrame();

    const homeAlpha = lerp(
      snap ? snap.homeAlpha : from.view === 'home' ? 1 : 0,
      to.view === 'home' ? 1 : 0,
      viewT,
    );
    if (homeAlpha > 0.004) {
      const driftX = Math.sin(angle * 0.42) * 22;
      const driftY = Math.cos(angle * 0.31) * 15;
      this.paintBackdrop(homeAlpha, driftX, driftY);
    }

    // — Beacon class: contour stage layer + scan ring unfold from the centre —
    const snapFade = snap ? 1 - smoothstep(0.02, 0.45, progress) : 0;
    this.lastBeaconMap = null;
    this.lastPins = null;
    if (snap && snap.beaconMap && snapFade > 0.004) {
      const bm = snap.beaconMap;
      const effective = bm.alpha * snapFade;
      this.paintBeaconMap(
        bm.field,
        bm.cam,
        bm.frame,
        bm.focal,
        bm.scale,
        effective,
        bm.revealRadius,
        bm.revealCenterX,
        bm.revealCenterY,
        bm.depthNear,
        bm.depthSpan,
      );
      this.lastBeaconMap = { ...bm, alpha: effective };
    }

    const mapScene = !snap && !toBeacon && fromBeacon ? from : null;
    const mapSpec = mapScene ? fromSpec : toSpec;
    const mapFrame = mapScene ? fromFrame : toFrame;
    const mapField =
      toBeacon && to.model.kind === 'beacon'
        ? to.model.field
        : mapScene && mapScene.model.kind === 'beacon'
          ? mapScene.model.field
          : null;
    let beaconMapCam: CameraBasis | null = null;
    let beaconMapScale = 1;
    let revealRadius = 1e6;
    let revealCenterX = width * 0.5;
    let revealCenterY = height * 0.5;
    let mapAlpha = 0;
    if (mapField && mapSpec && mapFrame) {
      const mapElev = mapSpec.camElevDeg * DEG + beaconElevOff;
      beaconMapCam = createCamera(
        mapElev,
        mapSpec.targetY,
        CAM_AZ + beaconYawOff,
        bFocusX,
        bFocusZ,
      );
      beaconMapScale = mapFrame.scale * beaconZoom;
      revealCenterX = mapFrame.anchorX;
      revealCenterY = mapFrame.anchorY;
      const maxRevealRadius =
        Math.hypot(
          Math.max(revealCenterX, width - revealCenterX),
          Math.max(revealCenterY, height - revealCenterY),
        ) + 48;
      const revealT = toBeacon ? clamp(params.beaconReveal ?? 1, 0, 1) : 1;
      if (toBeacon) {
        const eased = revealT >= 1 ? 1 : Math.max(0, 1 - Math.pow(1 - revealT, 2.2));
        revealRadius = revealT >= 1 ? maxRevealRadius : eased * maxRevealRadius;
      }
      mapAlpha = toBeacon ? 1 : 1 - smoothstep(0.02, 0.5, progress);
      if (mapAlpha > 0.004) {
        this.paintBeaconMap(
          mapField,
          beaconMapCam,
          mapFrame,
          focal,
          beaconMapScale,
          mapAlpha,
          revealRadius,
          revealCenterX,
          revealCenterY,
          mapSpec.depthNear,
          mapSpec.depthSpan,
        );
        this.lastBeaconMap = {
          field: mapField,
          cam: beaconMapCam,
          frame: mapFrame,
          focal,
          scale: beaconMapScale,
          alpha: mapAlpha,
          revealRadius,
          revealCenterX,
          revealCenterY,
          depthNear: mapSpec.depthNear,
          depthSpan: mapSpec.depthSpan,
        };
      }
      if (toBeacon && revealT > 0.002 && revealT < 0.999) {
        this.paintRevealRing(revealCenterX, revealCenterY, revealRadius, maxRevealRadius, 1);
      }
    }

    let edgeLayers: SnapshotEdgeLayer[];
    if (snap) {
      const fadeOut = 1 - smoothstep(0.06, 0.55, progress);
      for (const layer of this.snapLayers) {
        this.paintEdges(layer.edges, layer.alpha * fadeOut, depthNear, depthSpan);
      }
      const alphaNext = smoothstep(0.38, 0.92, progress);
      this.paintEdges(this.nextEdgesInSlots, alphaNext, depthNear, depthSpan);
      edgeLayers = this.snapLayers
        .map((layer) => ({ edges: layer.edges, alpha: layer.alpha * fadeOut }))
        .concat([{ edges: this.nextEdgesInSlots, alpha: alphaNext }]);
    } else if (this.sameTopology) {
      this.paintEdges(this.toEdgesInSlots, 1, depthNear, depthSpan);
      edgeLayers = [{ edges: this.toEdgesInSlots, alpha: 1 }];
    } else {
      const alphaFrom = 1 - smoothstep(0.08, 0.56, progress);
      const alphaTo = smoothstep(0.42, 0.92, progress);
      this.paintEdges(this.fromEdgesInSlots, alphaFrom, depthNear, depthSpan);
      this.paintEdges(this.toEdgesInSlots, alphaTo, depthNear, depthSpan);
      edgeLayers = [
        { edges: this.fromEdgesInSlots, alpha: alphaFrom },
        { edges: this.toEdgesInSlots, alpha: alphaTo },
      ];
    }
    this.lastEdgeSnapshot = edgeLayers;
    this.paintPoints(depthNear, depthSpan);
    if (snap || !this.sameTopology) this.paintTransit(progress);
    if (homeAlpha > 0.01) {
      const mark = this.opticalMark(
        azimuth,
        -telescopeElev,
        cam,
        focal,
        scale,
        centerX,
        centerY,
        anchorX,
        anchorY,
      );
      this.paintOpticalAnnotation(mark[0], mark[1], mark[2], mark[3], homeAlpha);
    }

    this.beaconPoints = [];
    if (snap && snap.pins && snapFade > 0.004) {
      const p0 = snap.pins;
      const effective = p0.alpha * snapFade;
      this.paintBeacons(p0.field, p0.cam, p0.focal, p0.scale, p0.frame, {
        alpha: effective,
        revealRadius: p0.revealRadius,
        revealCenterX: p0.revealCenterX,
        revealCenterY: p0.revealCenterY,
        selected: p0.selected,
        hover: p0.hover,
        time,
      });
      this.lastPins = { ...p0, alpha: effective };
    }
    const beaconLayerAlpha = toBeacon ? 1 : mapScene ? 1 - smoothstep(0.02, 0.4, progress) : 0;
    if (mapField && beaconMapCam && mapFrame && beaconLayerAlpha > 0.004) {
      const selected = params.beaconSelected ?? null;
      const hover = params.beaconHover ?? null;
      const pinsReveal = toBeacon ? revealRadius : 1e6;
      this.paintBeacons(mapField, beaconMapCam, focal, beaconMapScale, mapFrame, {
        alpha: beaconLayerAlpha,
        revealRadius: pinsReveal,
        revealCenterX,
        revealCenterY,
        selected,
        hover,
        time,
      });
      this.lastPins = {
        field: mapField,
        cam: beaconMapCam,
        focal,
        scale: beaconMapScale,
        frame: mapFrame,
        alpha: beaconLayerAlpha,
        revealRadius: pinsReveal,
        revealCenterX,
        revealCenterY,
        selected,
        hover,
      };
    }

    // Freeze the rendered frame so a mid-flight navigation can resume from it.
    this.lastSlotCount = N;
    if (!usedGpu) {
      if (this.lastSlotPos.length < N * 3) this.lastSlotPos = new Float32Array(N * 3);
      this.lastSlotPos.set(this.slotPos.subarray(0, N * 3));
      this.cpuFrameDirty = false;
    } else {
      // GPU frames skip the CPU vertex loop; materialise positions only when
      // the boot loader or an interrupted transition actually asks for them.
      this.cpuFrameDirty = true;
    }
    Object.assign(this.lastState, state);
    this.lastView = {
      camElev,
      targetY,
      yaw: camYaw,
      focusX,
      focusZ,
      depthNear,
      depthSpan,
      focal,
      scale,
      anchorX,
      anchorY,
      centerX,
      centerY,
      homeAlpha,
      telescopeElev,
    };

    this.endFrame();
    return {
      anchorX,
      anchorY,
      progress,
      beacons: this.beaconPoints,
      beaconFrame:
        mapField && mapFrame
          ? {
              centerX: mapFrame.centerX,
              centerY: mapFrame.centerY,
              anchorX: mapFrame.anchorX,
              anchorY: mapFrame.anchorY,
              scale: beaconMapScale,
              focal,
            }
          : null,
    };
  }

  /**
   * Push projected vertices away from the pointer with a smooth radial falloff,
   * integrating a per-vertex under-damped spring toward the target offset so
   * released vertices bounce back to rest instead of snapping in place.
   */
  private applyRepulsion(
    screenX: Float32Array,
    screenY: Float32Array,
    count: number,
    pointerX: number | null,
    pointerY: number,
    dt: number,
  ): void {
    const offX = this.repelOffX;
    const offY = this.repelOffY;
    const velX = this.repelVelX;
    const velY = this.repelVelY;
    const radius = REPEL_RADIUS;
    const radiusSq = radius * radius;
    let anyActive = false;

    for (let k = 0; k < count; k += 1) {
      const baseX = screenX[k]!;
      const baseY = screenY[k]!;
      let targetX = 0;
      let targetY = 0;

      if (pointerX !== null) {
        const dx = baseX - pointerX;
        const dy = baseY - pointerY;
        const distSq = dx * dx + dy * dy;
        if (distSq < radiusSq) {
          const dist = Math.sqrt(distSq);
          const falloff = 1 - dist / radius;
          const weight = falloff * falloff * (3 - 2 * falloff);
          const push = REPEL_STRENGTH * weight;
          if (dist > 0.0005) {
            targetX = (dx / dist) * push;
            targetY = (dy / dist) * push;
          } else {
            // Vertex sits right under the cursor: deterministic escape ray.
            const ray = hash01(k * 7 + 3) * Math.PI * 2;
            targetX = Math.cos(ray) * push;
            targetY = Math.sin(ray) * push;
          }
        }
      }

      let x = offX[k]!;
      let y = offY[k]!;
      let vx = velX[k]!;
      let vy = velY[k]!;
      if (targetX === 0 && targetY === 0 && x === 0 && y === 0 && vx === 0 && vy === 0) {
        continue;
      }

      vx += (REPEL_STIFFNESS * (targetX - x) - REPEL_DAMPING * vx) * dt;
      vy += (REPEL_STIFFNESS * (targetY - y) - REPEL_DAMPING * vy) * dt;
      x += vx * dt;
      y += vy * dt;

      const resting =
        targetX === 0 &&
        targetY === 0 &&
        Math.abs(x) < 0.02 &&
        Math.abs(y) < 0.02 &&
        Math.abs(vx) < 0.06 &&
        Math.abs(vy) < 0.06;
      if (resting) {
        offX[k] = 0;
        offY[k] = 0;
        velX[k] = 0;
        velY[k] = 0;
        continue;
      }

      offX[k] = x;
      offY[k] = y;
      velX[k] = vx;
      velY[k] = vy;
      screenX[k] = baseX + x;
      screenY[k] = baseY + y;
      anyActive = true;
    }

    this.repelling = anyActive;
  }

  private writeModelWorld(
    model: StageModel,
    azimuth: number,
    pitch: number,
    angle: number,
    spin: number,
    out: Float32Array,
  ): void {
    if (model.kind === 'telescope') {
      writeTelescopeWorld(this.telescope, azimuth, pitch, out);
    } else if (model.kind === 'terrain') {
      writeTerrainWorld(model.terrain, angle, TERRAIN_LIFT, out);
    } else if (model.kind === 'beacon') {
      // Beacons are seated rigidly on the contour terrain (the contour map is a
      // separate stage layer, so only the pylons morph between pages).
      out.set(model.field.rest);
    } else {
      this.registry.get(model.kind)!.write(azimuth, pitch, angle, spin, out);
    }
  }

  /** Screen-space endpoints of the dish vertex → focal-point annotation. */
  private opticalMark(
    azimuth: number,
    pitch: number,
    cam: CameraBasis,
    focal: number,
    scale: number,
    centerX: number,
    centerY: number,
    anchorX: number,
    anchorY: number,
  ): [number, number, number, number] {
    const pose = { azimuth, pitch };
    const model = this.telescope;
    const dishCenterLocal = [
      0,
      0,
      0.78 + ((model.dishRadius * model.dishRadius) / (4 * 3.25)) * 0.35,
    ] as const;
    const vertexWorld = transformDishPoint(dishCenterLocal, pose, model.pivotHeight);
    const focusWorld = transformDishPoint(model.focalPointLocal, pose, model.pivotHeight);

    const projectPoint = (world: readonly [number, number, number]): [number, number] => {
      const dx = world[0] - cam.x;
      const dy = world[1] - cam.y;
      const dz = world[2] - cam.z;
      const cx = dx * cam.rx + dz * cam.rz;
      const cy = dx * cam.ux + dy * cam.uy + dz * cam.uz;
      const cz = Math.max(1, dx * cam.fx + dy * cam.fy + dz * cam.fz);
      const rawX = cx * (focal / cz);
      const rawY = -cy * (focal / cz);
      return [anchorX + (rawX - centerX) * scale, anchorY + (rawY - centerY) * scale];
    };
    const [vx, vy] = projectPoint(vertexWorld);
    const [fx, fy] = projectPoint(focusWorld);
    return [vx, vy, fx, fy];
  }

  // ———————————————————————— paint hooks ————————————————————————

  protected abstract onResize(): void;
  protected abstract onPaletteChange(): void;

  /** Clear the frame and prepare the painter for this frame's draw calls. */
  protected abstract beginFrame(): void;
  /** Called once after all paint hooks have run. */
  protected abstract endFrame(): void;

  protected abstract paintBackdrop(homeAlpha: number, driftX: number, driftY: number): void;

  protected abstract paintBeaconMap(
    field: BeaconFieldModel,
    cam: CameraBasis,
    frame: Frame,
    focal: number,
    scale: number,
    alpha: number,
    revealRadius: number,
    revealCenterX: number,
    revealCenterY: number,
    depthNear: number,
    depthSpan: number,
  ): void;

  protected abstract paintEdges(
    edges: Uint32Array,
    alpha: number,
    depthNear: number,
    depthSpan: number,
  ): void;

  protected abstract paintPoints(depthNear: number, depthSpan: number): void;

  protected abstract paintTransit(progress: number): void;

  protected abstract paintOpticalAnnotation(
    vx: number,
    vy: number,
    fx: number,
    fy: number,
    alphaScale: number,
  ): void;

  protected abstract paintRevealRing(
    cx: number,
    cy: number,
    radius: number,
    maxRadius: number,
    alpha: number,
  ): void;

  protected abstract paintBeacons(
    field: BeaconFieldModel,
    cam: CameraBasis,
    focal: number,
    scale: number,
    frame: Frame,
    opts: BeaconPaintOpts,
  ): void;
}
