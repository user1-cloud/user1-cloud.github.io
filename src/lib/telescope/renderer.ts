/**
 * Canvas 2D CAD wireframe renderer.
 *
 * Draws ONLY unique triangle edges and mesh vertices — no surface fill. Edges
 * are bucketed by camera depth and emitted into a few batched paths per frame,
 * so ~17k segments stay cheap without WebGL or a 3D dependency.
 */

import { transformDishPoint, type ModelPose, type RadioTelescopeModel } from './mesh';
import { BG_PAD, buildContourBackdrop } from './backdrop';

export interface TelescopePalette {
  ink: string;
  accent: string;
  muted: string;
  isDark: boolean;
}

export interface FrameParams {
  /** Unbounded turntable angle in radians — never clamped, never wraps. */
  angle: number;
  /** Dish elevation angle in radians (above the horizon), driven by pointer Y. */
  elevation: number;
  /** True when the stage is an in-flow card rather than the fixed hero stage. */
  flow: boolean;
  /** Frame delta in seconds. */
  dt: number;
}

export interface FrameTelemetry {
  azimuthDeg: number;
  elevationDeg: number;
  cameraAzimuthDeg: number;
  /** Screen-space centre of the projected telescope (CSS px inside the stage). */
  anchorX: number;
  anchorY: number;
  /** Screen-space focal marker (CSS px inside the stage). */
  focalX: number;
  focalY: number;
}

const DEG = Math.PI / 180;
/** Dish elevation limits in degrees above the horizon. */
export const ELEVATION_MIN_DEG = 14;
export const ELEVATION_MAX_DEG = 58;
/**
 * Desktop stage composition: the dish sits right of centre so the title column
 * on the left and the signal cards keep the frame balanced. Shared with the
 * signal gallery so its keep-out circle tracks the dish.
 */
export const STAGE_ANCHOR_X = 0.625;
export const STAGE_ANCHOR_Y = 0.685;
const LINE_BUCKETS = 10;
const POINT_BUCKETS = 8;
const CAMERA_DISTANCE = 26;
const FOV_DEG = 31;

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

function collectEdges(model: RadioTelescopeModel): {
  offsets: readonly [number, number, number];
  edges: Uint32Array;
} {
  const baseCount = model.foundation.positions.length / 3;
  const yokeCount = model.yoke.positions.length / 3;
  const offsets = [0, baseCount, baseCount + yokeCount] as const;
  const parts = [model.foundation, model.yoke, model.dish] as const;

  const edgePairs: number[] = [];

  parts.forEach((mesh, partIndex) => {
    const seen = new Set<number>();
    const localCount = mesh.positions.length / 3;
    const tris = mesh.triangles;

    for (let i = 0; i < tris.length; i += 3) {
      const a = tris[i]!;
      const b = tris[i + 1]!;
      const c = tris[i + 2]!;
      const pairs: readonly (readonly [number, number])[] = [
        [a, b],
        [b, c],
        [a, c],
      ];
      for (const [p, q] of pairs) {
        const lo = Math.min(p, q);
        const hi = Math.max(p, q);
        const key = lo * localCount + hi;
        if (!seen.has(key)) {
          seen.add(key);
          edgePairs.push(offsets[partIndex]! + lo, offsets[partIndex]! + hi);
        }
      }
    }
  });

  return {
    offsets,
    edges: new Uint32Array(edgePairs),
  };
}

export class TelescopeRenderer {
  private readonly ctx: CanvasRenderingContext2D;
  private palette: TelescopePalette;
  private readonly model: RadioTelescopeModel;
  private readonly offsets: readonly [number, number, number];
  private readonly edges: Uint32Array;

  private readonly worldPos: Float32Array;
  private readonly screenX: Float32Array;
  private readonly screenY: Float32Array;
  private readonly viewZ: Float32Array;
  private readonly edgeNext: Int32Array;
  private readonly bucketHead = new Int32Array(LINE_BUCKETS);
  private readonly pointNext: Int32Array;
  private readonly pointHead = new Int32Array(POINT_BUCKETS);

  private backdrop: HTMLCanvasElement | null = null;
  private width = 1;
  private height = 1;
  private dpr = 1;
  /** Reference framing computed only on resize so the fixed base never shifts. */
  private refCenterX = 0;
  private refCenterY = 0;
  private refBoundsW = 1;
  private refBoundsH = 1;

  constructor(canvas: HTMLCanvasElement, model: RadioTelescopeModel, palette: TelescopePalette) {
    const ctx = canvas.getContext('2d', { alpha: true });
    if (!ctx) throw new Error('Canvas 2D is not available');
    this.ctx = ctx;
    this.canvas = canvas;
    this.model = model;
    this.palette = palette;

    const graph = collectEdges(model);
    this.offsets = graph.offsets;
    this.edges = graph.edges;

    this.worldPos = new Float32Array(model.vertexCount * 3);
    this.screenX = new Float32Array(model.vertexCount);
    this.screenY = new Float32Array(model.vertexCount);
    this.viewZ = new Float32Array(model.vertexCount);
    this.edgeNext = new Int32Array(this.edges.length / 2);
    this.pointNext = new Int32Array(model.vertexCount);

    // Foundation never moves; write it once.
    this.worldPos.set(model.foundation.positions, 0);
  }

  private readonly canvas: HTMLCanvasElement;

  resize(width: number, height: number, dpr: number): void {
    this.width = Math.max(1, width);
    this.height = Math.max(1, height);
    this.dpr = dpr;
    this.canvas.width = Math.round(this.width * dpr);
    this.canvas.height = Math.round(this.height * dpr);
    this.computeReferenceFrame();
    this.rebuildBackdrop();
  }

  setPalette(palette: TelescopePalette): void {
    this.palette = palette;
    this.rebuildBackdrop();
  }

  private rebuildBackdrop(): void {
    this.backdrop = buildContourBackdrop(this.width, this.height, this.dpr, this.palette);
  }

  /** Fixed camera basis shared by framing and rendering. */
  private cameraSetup(): {
    camPos: readonly [number, number, number];
    fx: number;
    fy: number;
    fz: number;
    rx: number;
    rz: number;
    ux: number;
    uy: number;
    uz: number;
    focal: number;
  } {
    const camAz = -28 * DEG;
    const camElev = -6 * DEG;
    const targetY = 2.0;
    const cosEl = Math.cos(camElev);
    const camPos = [
      CAMERA_DISTANCE * cosEl * Math.sin(camAz),
      targetY + CAMERA_DISTANCE * Math.sin(camElev),
      CAMERA_DISTANCE * cosEl * Math.cos(camAz),
    ] as const;

    let fx = -camPos[0];
    let fy = targetY - camPos[1];
    let fz = -camPos[2];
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
    const focal = (this.height * 0.5) / Math.tan(FOV_DEG * DEG * 0.5);
    return {
      camPos,
      fx,
      fy,
      fz,
      rx,
      rz,
      ux: upx / uLen,
      uy: upy / uLen,
      uz: upz / uLen,
      focal,
    };
  }

  /**
   * Project a reference pose once per resize. Framing is derived from these
   * static bounds only; the per-frame dish rotation must never feed back into
   * centering or scale, otherwise the "fixed" base visibly drifts and breathes.
   */
  private computeReferenceFrame(): void {
    const cam = this.cameraSetup();
    const referencePose: ModelPose = { azimuth: 0, pitch: -40 * DEG };
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;

    const project = (x: number, y: number, z: number) => {
      const dx = x - cam.camPos[0];
      const dy = y - cam.camPos[1];
      const dz = z - cam.camPos[2];
      const cx = dx * cam.rx + dz * cam.rz;
      const cy = dx * cam.ux + dy * cam.uy + dz * cam.uz;
      const cz = Math.max(1, dx * cam.fx + dy * cam.fy + dz * cam.fz);
      const inv = cam.focal / cz;
      const px = cx * inv;
      const py = -cy * inv;
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;
    };

    const foundation = this.model.foundation.positions;
    for (let i = 0; i < foundation.length; i += 3) {
      project(foundation[i]!, foundation[i + 1]!, foundation[i + 2]!);
    }
    const dish = this.model.dish.positions;
    for (let i = 0; i < dish.length; i += 3) {
      const p = transformDishPoint(
        [dish[i]!, dish[i + 1]!, dish[i + 2]!],
        referencePose,
        this.model.pivotHeight,
      );
      project(p[0], p[1], p[2]);
    }

    this.refBoundsW = Math.max(1, maxX - minX);
    this.refBoundsH = Math.max(1, maxY - minY);
    this.refCenterX = (minX + maxX) * 0.5;
    this.refCenterY = (minY + maxY) * 0.5;
  }

  private writeHierarchy(pose: ModelPose): void {
    // Foundation is written once in the constructor and never touched again.
    // The fork turret yaws around the vertical axis; the dish head rides on it
    // and pitches independently on the trunnion.
    const yokeMesh = this.model.yoke.positions;
    const yokeOffset = this.offsets[1] * 3;
    const cy = Math.cos(pose.azimuth);
    const sy = Math.sin(pose.azimuth);
    for (let i = 0; i < yokeMesh.length; i += 3) {
      const x = yokeMesh[i]!;
      const z = yokeMesh[i + 2]!;
      const o = yokeOffset + i;
      this.worldPos[o] = x * cy + z * sy;
      this.worldPos[o + 1] = yokeMesh[i + 1]!;
      this.worldPos[o + 2] = -x * sy + z * cy;
    }

    const dishMesh = this.model.dish.positions;
    const dishOffset = this.offsets[2] * 3;
    const cp = Math.cos(pose.pitch);
    const sp = Math.sin(pose.pitch);
    const pivotY = this.model.pivotHeight;
    for (let i = 0; i < dishMesh.length; i += 3) {
      const x = dishMesh[i]!;
      const y = dishMesh[i + 1]!;
      const z = dishMesh[i + 2]!;
      const y1 = y * cp - z * sp;
      const z1 = y * sp + z * cp;
      const o = dishOffset + i;
      this.worldPos[o] = x * cy + z1 * sy;
      this.worldPos[o + 1] = y1 + pivotY;
      this.worldPos[o + 2] = -x * sy + z1 * cy;
    }
  }

  render(params: FrameParams): FrameTelemetry {
    const { width, height, dpr } = this;
    const ctx = this.ctx;
    const angle = params.angle;
    const desktop = !params.flow;

    // Articulated head motion, fixed camera:
    //   tower + platform + cabinets + railing + ground ring → completely static
    //   fork turret + trunnion bearings                      → yaws around Y
    //   dish head + feed + counterweight                     → yaws with the
    //                                                          turret and nods on
    //                                                          its trunnion
    const azimuthDeg = 18 + angle / DEG;
    const elevationDeg = clamp(
      params.elevation / DEG,
      ELEVATION_MIN_DEG,
      ELEVATION_MAX_DEG,
    );

    const pose: ModelPose = {
      azimuth: azimuthDeg * DEG,
      pitch: -elevationDeg * DEG,
    };
    this.writeHierarchy(pose);

    const { camPos, fx, fy, fz, rx, rz, ux: nUx, uy: nUy, uz: nUz, focal } = this.cameraSetup();
    const world = this.worldPos;
    for (let i = 0; i < this.model.vertexCount; i += 1) {
      const o = i * 3;
      const dx = world[o]! - camPos[0];
      const dy = world[o + 1]! - camPos[1];
      const dz = world[o + 2]! - camPos[2];
      const cx = dx * rx + dz * rz;
      const cy = dx * nUx + dy * nUy + dz * nUz;
      const cz = dx * fx + dy * fy + dz * fz;
      const inv = focal / Math.max(1, cz);
      this.screenX[i] = cx * inv;
      this.screenY[i] = -cy * inv;
      this.viewZ[i] = cz;
    }

    // Framing comes from the static reference bounds captured on resize, so
    // the base holds a rock-steady pixel position while the head spins.
    const boundsW = this.refBoundsW;
    const boundsH = this.refBoundsH;
    const centerRawX = this.refCenterX;
    const centerRawY = this.refCenterY;
    const desiredScale = Math.min(
      (width * (desktop ? 0.63 : 0.9)) / boundsW,
      (height * (desktop ? 1.08 : 0.64)) / boundsH,
    );
    const scale = desiredScale;

    // Stage composition: full-viewport fixed background. The dish is offset to
    // the right of the title column and pushed low enough that the tower runs
    // off the bottom edge; the in-flow card stays centred.
    const anchorX = width * (desktop ? STAGE_ANCHOR_X : 0.5);
    const anchorY = height * (desktop ? STAGE_ANCHOR_Y : 0.45);

    for (let i = 0; i < this.model.vertexCount; i += 1) {
      this.screenX[i] = anchorX + (this.screenX[i]! - centerRawX) * scale;
      this.screenY[i] = anchorY + (this.screenY[i]! - centerRawY) * scale;
    }

    // 1. Paper-transparent contour + stipple layer.
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    if (this.backdrop) {
      const driftX = Math.sin(angle * 0.42) * 22;
      const driftY = Math.cos(angle * 0.31) * 15;
      ctx.drawImage(
        this.backdrop,
        -BG_PAD + driftX,
        -BG_PAD + driftY,
        width + BG_PAD * 2,
        height + BG_PAD * 2,
      );
    }

    // 2. Triangle edges: linked-list depth buckets → one stroke per bucket.
    {
      this.bucketHead.fill(-1);
      const edgeCount = this.edges.length / 2;
      const nearZ = CAMERA_DISTANCE - 7.6;
      const depthSpan = 15.2;
      for (let e = 0; e < edgeCount; e += 1) {
        const a = this.edges[e * 2]!;
        const b = this.edges[e * 2 + 1]!;
        const norm = clamp(
          ((this.viewZ[a]! + this.viewZ[b]!) * 0.5 - nearZ) / depthSpan,
          0,
          0.9999,
        );
        const bucket = Math.floor(norm * LINE_BUCKETS);
        this.edgeNext[e] = this.bucketHead[bucket]!;
        this.bucketHead[bucket] = e;
      }

      ctx.lineCap = 'round';
      ctx.strokeStyle = this.palette.ink;
      for (let bucket = LINE_BUCKETS - 1; bucket >= 0; bucket -= 1) {
        const head = this.bucketHead[bucket]!;
        if (head === -1) continue;
        const t = (bucket + 0.5) / LINE_BUCKETS; // 0 = near, 1 = far
        const nearWeight = Math.pow(1 - t, 1.55);
        ctx.globalAlpha =
          (this.palette.isDark ? 0.075 : 0.06) + nearWeight * (this.palette.isDark ? 0.56 : 0.62);
        ctx.lineWidth = 0.62 + nearWeight * 0.66;
        ctx.beginPath();
        for (let e = head; e !== -1; e = this.edgeNext[e]!) {
          const a = this.edges[e * 2]!;
          const b = this.edges[e * 2 + 1]!;
          ctx.moveTo(this.screenX[a]!, this.screenY[a]!);
          ctx.lineTo(this.screenX[b]!, this.screenY[b]!);
        }
        ctx.stroke();
      }
    }

    // 3. Vertices: crisp square plot points, depth-sized and depth-faded.
    {
      this.pointHead.fill(-1);
      for (let v = 0; v < this.model.vertexCount; v += 1) {
        const norm = clamp((this.viewZ[v]! - (CAMERA_DISTANCE - 7.6)) / 15.2, 0, 0.9999);
        const bucket = Math.floor(norm * POINT_BUCKETS);
        this.pointNext[v] = this.pointHead[bucket]!;
        this.pointHead[bucket] = v;
      }

      ctx.fillStyle = this.palette.ink;
      for (let bucket = POINT_BUCKETS - 1; bucket >= 0; bucket -= 1) {
        const head = this.pointHead[bucket]!;
        if (head === -1) continue;
        const t = (bucket + 0.5) / POINT_BUCKETS;
        const nearWeight = Math.pow(1 - t, 1.4);
        const size = (0.85 + nearWeight * 1.15) * (dpr > 1.5 ? 0.92 : 1);
        const half = size * 0.5;
        ctx.globalAlpha = 0.065 + nearWeight * (this.palette.isDark ? 0.44 : 0.38);
        ctx.beginPath();
        for (let v = head; v !== -1; v = this.pointNext[v]!) {
          ctx.rect(this.screenX[v]! - half, this.screenY[v]! - half, size, size);
        }
        ctx.fill();
      }
    }

    // 4. Optical axis + focal marker annotation (screen-space HUD, not model fill).
    const focalPoint = this.drawOpticalAnnotation(
      pose,
      camPos,
      fx,
      fy,
      fz,
      rx,
      rz,
      nUx,
      nUy,
      nUz,
      focal,
      scale,
      centerRawX,
      centerRawY,
      anchorX,
      anchorY,
    );

    ctx.globalAlpha = 1;
    return {
      azimuthDeg,
      elevationDeg,
      cameraAzimuthDeg: -28,
      anchorX,
      anchorY,
      focalX: focalPoint[0],
      focalY: focalPoint[1],
    };
  }

  private projectPoint(
    world: readonly [number, number, number],
    camPos: readonly [number, number, number],
    fx: number,
    fy: number,
    fz: number,
    rx: number,
    rz: number,
    ux: number,
    uy: number,
    uz: number,
    focal: number,
    scale: number,
    centerRawX: number,
    centerRawY: number,
    anchorX: number,
    anchorY: number,
  ): [number, number] {
    const dx = world[0] - camPos[0];
    const dy = world[1] - camPos[1];
    const dz = world[2] - camPos[2];
    const cx = dx * rx + dz * rz;
    const cy = dx * ux + dy * uy + dz * uz;
    const cz = Math.max(1, dx * fx + dy * fy + dz * fz);
    const rawX = cx * (focal / cz);
    const rawY = -cy * (focal / cz);
    return [anchorX + (rawX - centerRawX) * scale, anchorY + (rawY - centerRawY) * scale];
  }

  private drawOpticalAnnotation(
    pose: ModelPose,
    camPos: readonly [number, number, number],
    fx: number,
    fy: number,
    fz: number,
    rx: number,
    rz: number,
    ux: number,
    uy: number,
    uz: number,
    focal: number,
    scale: number,
    centerRawX: number,
    centerRawY: number,
    anchorX: number,
    anchorY: number,
  ): [number, number] {
    const ctx = this.ctx;
    const dishCenterLocal = [
      0,
      0,
      0.78 + ((this.model.dishRadius * this.model.dishRadius) / (4 * 3.25)) * 0.35,
    ] as const;
    const vertexWorld = transformDishPoint(dishCenterLocal, pose, this.model.pivotHeight);
    const focusWorld = transformDishPoint(this.model.focalPointLocal, pose, this.model.pivotHeight);
    const args = [
      camPos,
      fx,
      fy,
      fz,
      rx,
      rz,
      ux,
      uy,
      uz,
      focal,
      scale,
      centerRawX,
      centerRawY,
      anchorX,
      anchorY,
    ] as const;
    const [vx, vy] = this.projectPoint(vertexWorld, ...args);
    const [fx2, fy2] = this.projectPoint(focusWorld, ...args);

    ctx.save();
    ctx.strokeStyle = this.palette.accent;
    ctx.globalAlpha = 0.42;
    ctx.lineWidth = 0.9;
    ctx.setLineDash([4, 5]);
    ctx.beginPath();
    ctx.moveTo(vx, vy);
    ctx.lineTo(fx2, fy2);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.globalAlpha = 0.8;
    ctx.beginPath();
    ctx.arc(fx2, fy2, 5.5, 0, Math.PI * 2);
    ctx.moveTo(fx2 - 11, fy2);
    ctx.lineTo(fx2 + 11, fy2);
    ctx.moveTo(fx2, fy2 - 11);
    ctx.lineTo(fx2, fy2 + 11);
    ctx.stroke();

    ctx.fillStyle = this.palette.accent;
    ctx.font = '500 10px "JetBrains Mono Variable", "JetBrains Mono", monospace';
    ctx.fillText('F1', fx2 + 13, fy2 - 9);
    ctx.restore();
    return [fx2, fy2];
  }
}
