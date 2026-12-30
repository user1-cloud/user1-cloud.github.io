/**
 * Canvas 2D painter for the stage layers.
 *
 * Used directly by `StageRenderer` (the no-WebGL fallback) and as the
 * decoration overlay painter for `WebGLStageRenderer` (F1 focal annotation,
 * beacon reveal ring and beacon pins, which stay vector-crisp in 2D).
 */

import type { TelescopePalette } from '../telescope/renderer';
import type { BeaconAnchor, BeaconFieldModel } from '../beacon/field';
import { BG_PAD, buildContourBackdrop } from '../telescope/backdrop';
import {
  BEACON_FADE_BANDS,
  BEACON_FADE_TABLE,
  BEACON_VIEW,
  LINE_BUCKETS,
  POINT_BUCKETS,
  clamp,
  computeStrokeScale,
  projectWorldPoint,
  withAlpha,
  type BeaconPaintOpts,
  type CameraBasis,
  type Frame,
} from './stageCore';

export interface PainterFrame {
  screenX: Float32Array;
  screenY: Float32Array;
  viewZ: Float32Array;
  localTs: Float32Array;
  slotCount: number;
}

export class StageCanvas2DPainter {
  readonly canvas: HTMLCanvasElement;
  readonly ctx: CanvasRenderingContext2D;
  private width = 1;
  private height = 1;
  private dpr = 1;
  private strokeScale = 1;
  private palette: TelescopePalette;
  private backdrop: HTMLCanvasElement | null = null;
  private backdropKey = '';
  private readonly buildBackdrop: boolean;

  private edgeNext = new Int32Array(0);
  private readonly edgeHead = new Int32Array(LINE_BUCKETS).fill(-1);
  private pointNext = new Int32Array(0);
  private readonly pointHead = new Int32Array(POINT_BUCKETS).fill(-1);

  /** Scratch buffers for the beacon contour stage layer (projected per frame). */
  private mapScreenX = new Float32Array(0);
  private mapScreenY = new Float32Array(0);
  private mapViewZ = new Float32Array(0);
  private mapEdgeNext = new Int32Array(0);
  /** Per-vertex normalized elliptical radius driving the rim alpha fade. */
  private mapFade = new Float32Array(0);
  private readonly mapHead = new Int32Array(LINE_BUCKETS * BEACON_FADE_BANDS);

  constructor(
    canvas: HTMLCanvasElement,
    palette: TelescopePalette,
    options: { buildBackdrop?: boolean } = {},
  ) {
    const ctx = canvas.getContext('2d', { alpha: true });
    if (!ctx) throw new Error('Canvas 2D is not available');
    this.canvas = canvas;
    this.ctx = ctx;
    this.palette = palette;
    this.buildBackdrop = options.buildBackdrop ?? true;
  }

  resize(width: number, height: number, dpr: number): void {
    const sizeChanged = width !== this.width || height !== this.height || dpr !== this.dpr;
    this.width = Math.max(1, width);
    this.height = Math.max(1, height);
    this.dpr = dpr;
    this.strokeScale = computeStrokeScale(this.width, this.height);
    const pixelW = Math.round(this.width * dpr);
    const pixelH = Math.round(this.height * dpr);
    if (this.canvas.width !== pixelW) this.canvas.width = pixelW;
    if (this.canvas.height !== pixelH) this.canvas.height = pixelH;
    if (this.buildBackdrop && (sizeChanged || !this.backdrop)) {
      this.backdrop = buildContourBackdrop(this.width, this.height, this.dpr, this.palette);
      this.backdropKey = `${this.width}x${this.height}@${this.dpr}`;
    }
  }

  setPalette(palette: TelescopePalette): void {
    this.palette = palette;
    if (this.buildBackdrop) {
      this.backdrop = buildContourBackdrop(this.width, this.height, this.dpr, this.palette);
      this.backdropKey = `${this.width}x${this.height}@${this.dpr}`;
    }
  }

  beginFrame(): void {
    const ctx = this.ctx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.globalAlpha = 1;
    ctx.setLineDash([]);
    ctx.clearRect(0, 0, this.width, this.height);
  }

  paintBackdrop(homeAlpha: number, driftX: number, driftY: number): void {
    if (!this.backdrop) return;
    const ctx = this.ctx;
    ctx.globalAlpha = homeAlpha;
    ctx.drawImage(
      this.backdrop,
      -BG_PAD + driftX,
      -BG_PAD + driftY,
      this.width + BG_PAD * 2,
      this.height + BG_PAD * 2,
    );
    ctx.globalAlpha = 1;
  }

  private ensureMapBuffers(count: number, edgeCount: number): void {
    if (this.mapScreenX.length < count) {
      this.mapScreenX = new Float32Array(count);
      this.mapScreenY = new Float32Array(count);
      this.mapViewZ = new Float32Array(count);
      this.mapFade = new Float32Array(count);
    }
    if (this.mapEdgeNext.length < edgeCount) {
      this.mapEdgeNext = new Int32Array(edgeCount);
    }
  }

  /**
   * Draw the 3D terrain stage layer: a faint triangulated surface relieves the
   * heightfield, dense minor contour isolines sit on that surface, and every
   * fifth level is redrawn as a heavier index contour. Edges are revealed
   * outward from (cx, cy): an edge stays hidden until the expanding radius
   * reaches its midpoint.
   */
  paintBeaconMap(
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
  ): void {
    const { contours, surface } = field;
    if (contours.vertexCount === 0 || contours.edgeCount === 0) return;
    const maxVerts = Math.max(contours.vertexCount, surface.vertexCount);
    const maxEdges = Math.max(contours.edgeCount, surface.edgeCount, contours.indexEdgeCount);
    this.ensureMapBuffers(maxVerts, maxEdges);
    const sx = this.mapScreenX;
    const sy = this.mapScreenY;
    const vz = this.mapViewZ;
    const fadeR = this.mapFade;
    const palette = this.palette;
    const ctx = this.ctx;

    const projectLayer = (positions: Float32Array, count: number): void => {
      for (let i = 0; i < count; i += 1) {
        const o = i * 3;
        const wx = positions[o]!;
        const wy = positions[o + 1]!;
        const wz = positions[o + 2]!;
        const [px, py, cz] = projectWorldPoint(wx, wy, wz, cam, focal, scale, frame);
        sx[i] = px;
        sy[i] = py;
        vz[i] = cz;
        // Normalized elliptical radius: 0 at the oval centre, 1 on its rim.
        const ex = wx / BEACON_VIEW.ellipseRx;
        const ez = wz / BEACON_VIEW.ellipseRz;
        fadeR[i] = Math.hypot(ex, ez);
      }
    };

    const drawEdges = (
      edges: Uint32Array,
      edgeCount: number,
      alphaFar: number,
      alphaNear: number,
      widthFar: number,
      widthNear: number,
    ): void => {
      if (edgeCount === 0) return;
      const head = this.mapHead;
      const next = this.mapEdgeNext;
      head.fill(-1);
      const revealSq = revealRadius * revealRadius;
      const clipped = revealRadius < 1e5;
      for (let e = 0; e < edgeCount; e += 1) {
        const a = edges[e * 2]!;
        const b = edges[e * 2 + 1]!;
        if (clipped) {
          const mx = (sx[a]! + sx[b]!) * 0.5 - revealCenterX;
          const my = (sy[a]! + sy[b]!) * 0.5 - revealCenterY;
          if (mx * mx + my * my > revealSq) continue;
        }
        const norm = clamp(((vz[a]! + vz[b]!) * 0.5 - depthNear) / depthSpan, 0, 0.9999);
        const depthBucket = Math.floor(norm * LINE_BUCKETS);
        const r = (fadeR[a]! + fadeR[b]!) * 0.5;
        // Inner 0.62 stays fully opaque; the outer rim fades smoothly to alpha 0.
        const fadeT = clamp((r - 0.62) / 0.38, 0, 0.9999);
        const fadeBand = Math.floor(fadeT * BEACON_FADE_BANDS);
        const bucket = depthBucket * BEACON_FADE_BANDS + fadeBand;
        next[e] = head[bucket]!;
        head[bucket] = e;
      }

      ctx.save();
      ctx.lineCap = 'round';
      ctx.strokeStyle = palette.ink;
      for (let bucket = head.length - 1; bucket >= 0; bucket -= 1) {
        const start = head[bucket]!;
        if (start === -1) continue;
        const fadeBand = bucket % BEACON_FADE_BANDS;
        const depthBucket = (bucket - fadeBand) / BEACON_FADE_BANDS;
        const t = (depthBucket + 0.5) / LINE_BUCKETS;
        const nearWeight = Math.pow(1 - t, 1.35);
        ctx.globalAlpha =
          (alphaFar + nearWeight * alphaNear) * BEACON_FADE_TABLE[fadeBand]! * alpha;
        ctx.lineWidth = (widthFar + nearWeight * widthNear) * this.strokeScale;
        ctx.beginPath();
        for (let e = start; e !== -1; e = next[e]!) {
          const a = edges[e * 2]!;
          const b = edges[e * 2 + 1]!;
          ctx.moveTo(sx[a]!, sy[a]!);
          ctx.lineTo(sx[b]!, sy[b]!);
        }
        ctx.stroke();
      }
      ctx.restore();
    };

    // Terrain surface mesh: barely-there triangulation that gives the hills
    // volume; drawn first so the contour isolines stay legible on top.
    projectLayer(surface.positions, surface.vertexCount);
    drawEdges(
      surface.edges,
      surface.edgeCount,
      palette.isDark ? 0.032 : 0.024,
      palette.isDark ? 0.15 : 0.115,
      0.42,
      0.28,
    );

    // Dense elevation isolines draped over the terrain.
    projectLayer(contours.positions, contours.vertexCount);
    drawEdges(
      contours.edges,
      contours.edgeCount,
      palette.isDark ? 0.085 : 0.065,
      palette.isDark ? 0.46 : 0.5,
      0.48,
      0.44,
    );
    // Index contours every fifth level: darker and thicker for depth cues.
    drawEdges(
      contours.indexEdges,
      contours.indexEdgeCount,
      palette.isDark ? 0.18 : 0.14,
      palette.isDark ? 0.82 : 0.84,
      0.7,
      0.58,
    );
    ctx.globalAlpha = 1;
  }

  paintEdges(
    edges: Uint32Array,
    alpha: number,
    depthNear: number,
    depthSpan: number,
    frame: PainterFrame,
  ): void {
    if (alpha <= 0.004 || edges.length === 0) return;
    const ctx = this.ctx;
    const palette = this.palette;
    const { screenX, screenY, viewZ } = frame;

    const head = this.edgeHead;
    head.fill(-1);
    const count = edges.length / 2;
    if (this.edgeNext.length < count) this.edgeNext = new Int32Array(count);
    const next = this.edgeNext;
    for (let e = 0; e < count; e += 1) {
      const a = edges[e * 2]!;
      const b = edges[e * 2 + 1]!;
      const norm = clamp(((viewZ[a]! + viewZ[b]!) * 0.5 - depthNear) / depthSpan, 0, 0.9999);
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

  paintPoints(depthNear: number, depthSpan: number, frame: PainterFrame): void {
    const ctx = this.ctx;
    const palette = this.palette;
    const N = frame.slotCount;
    const { screenX, screenY, viewZ } = frame;
    const head = this.pointHead;
    if (this.pointNext.length < N) this.pointNext = new Int32Array(N);
    const next = this.pointNext;

    head.fill(-1);
    for (let v = 0; v < N; v += 1) {
      const norm = clamp((viewZ[v]! - depthNear) / depthSpan, 0, 0.9999);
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
  paintTransit(progress: number, frame: PainterFrame): void {
    if (progress <= 0.001 || progress >= 0.999) return;
    const transit = Math.sin(Math.PI * progress);
    if (transit <= 0.01) return;
    const ctx = this.ctx;
    const N = frame.slotCount;
    const size = 1.7;
    const half = size * 0.5;
    const { screenX, screenY, localTs } = frame;
    ctx.fillStyle = this.palette.accent;
    ctx.globalAlpha = 0.55 * transit;
    ctx.beginPath();
    for (let k = 0; k < N; k += 1) {
      const local = localTs[k]!;
      if (local <= 0.015 || local >= 0.985) continue;
      ctx.rect(screenX[k]! - half, screenY[k]! - half, size, size);
    }
    ctx.fill();
  }

  paintOpticalAnnotation(vx: number, vy: number, fx: number, fy: number, alphaScale: number): void {
    const ctx = this.ctx;
    ctx.save();
    ctx.strokeStyle = this.palette.accent;
    ctx.globalAlpha = 0.42 * alphaScale;
    ctx.lineWidth = 0.9;
    ctx.setLineDash([4, 5]);
    ctx.beginPath();
    ctx.moveTo(vx, vy);
    ctx.lineTo(fx, fy);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.globalAlpha = 0.8 * alphaScale;
    ctx.beginPath();
    ctx.arc(fx, fy, 5.5, 0, Math.PI * 2);
    ctx.moveTo(fx - 11, fy);
    ctx.lineTo(fx + 11, fy);
    ctx.moveTo(fx, fy - 11);
    ctx.lineTo(fx, fy + 11);
    ctx.stroke();

    ctx.fillStyle = this.palette.accent;
    ctx.globalAlpha = alphaScale;
    ctx.font = '500 10px "JetBrains Mono Variable", "JetBrains Mono", monospace';
    ctx.fillText('F1', fx + 13, fy - 9);
    ctx.restore();
  }

  /** Thin Klein-blue surveying ring riding the unfolding frontier. */
  paintRevealRing(cx: number, cy: number, radius: number, maxRadius: number, alpha: number): void {
    if (radius < 4) return;
    const t = clamp(radius / Math.max(1, maxRadius), 0, 1);
    const fade = Math.pow(1 - t, 0.75);
    const ctx = this.ctx;
    const accent = this.palette.accent;
    ctx.save();
    ctx.strokeStyle = accent;
    ctx.globalAlpha = 0.36 * fade * alpha;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.stroke();
    ctx.globalAlpha = 0.5 * fade * alpha;
    ctx.lineWidth = 1.4;
    ctx.setLineDash([3, 9]);
    ctx.beginPath();
    ctx.arc(cx, cy, radius + 7, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
    ctx.globalAlpha = 1;
  }

  /** Blue beams, emitter nodes and selection / magnetic hover rings. */
  paintBeacons(
    field: BeaconFieldModel,
    cam: CameraBasis,
    focal: number,
    scale: number,
    frame: Frame,
    opts: BeaconPaintOpts,
    beaconPoints: { id: string; x: number; y: number; baseX: number; baseY: number }[],
  ): void {
    const ctx = this.ctx;
    const accent = this.palette.accent;
    const { alpha, selected, hover, time } = opts;
    const clipped = opts.revealRadius < 1e5;

    field.beacons.forEach((anchor: BeaconAnchor, index: number) => {
      const base = projectWorldPoint(anchor.x, anchor.baseY, anchor.z, cam, focal, scale, frame);
      const top = projectWorldPoint(anchor.x, anchor.topY, anchor.z, cam, focal, scale, frame);
      const tip = projectWorldPoint(
        anchor.x,
        anchor.topY + anchor.beamHeight,
        anchor.z,
        cam,
        focal,
        scale,
        frame,
      );

      // Unfold gate: each beacon lights up when the scan ring reaches its base.
      let gate = 1;
      if (clipped) {
        const dist = Math.hypot(base[0] - opts.revealCenterX, base[1] - opts.revealCenterY);
        gate = clamp((opts.revealRadius - dist + 40) / 84, 0, 1);
      }
      // Keep projecting every beacon even while its render is gated/far outside
      // the viewport: the page uses these points to clamp labels to the viewport
      // and to aim focus leaders at offscreen beacons.
      beaconPoints.push({
        id: anchor.id,
        x: top[0],
        y: top[1],
        baseX: base[0],
        baseY: base[1],
      });
      if (gate <= 0.002) return;
      const isSelected = anchor.id === selected;
      const isHover = anchor.id === hover;
      const level = isSelected ? 1 : isHover ? 0.68 : 0.34;
      const pulse = 0.84 + 0.16 * Math.sin(time * 2.1 + index * 1.7);
      const a = alpha * gate;

      const dx = tip[0] - top[0];
      const dy = tip[1] - top[1];
      if (Math.hypot(dx, dy) > 1) {
        const grad = ctx.createLinearGradient(top[0], top[1], tip[0], tip[1]);
        grad.addColorStop(0, withAlpha(accent, 0.95 * level * a * pulse));
        grad.addColorStop(0.45, withAlpha(accent, 0.46 * level * a));
        grad.addColorStop(1, withAlpha(accent, 0));
        ctx.save();
        ctx.lineCap = 'round';
        ctx.strokeStyle = grad;
        // Soft outer halo then crisp core.
        ctx.globalAlpha = 0.26 * level * a;
        ctx.lineWidth = isSelected ? 10 : 5;
        ctx.beginPath();
        ctx.moveTo(top[0], top[1]);
        ctx.lineTo(tip[0], tip[1]);
        ctx.stroke();
        ctx.globalAlpha = 1;
        ctx.lineWidth = isSelected ? 2.4 : 1.2;
        ctx.beginPath();
        ctx.moveTo(top[0], top[1]);
        ctx.lineTo(tip[0], tip[1]);
        ctx.stroke();
        ctx.restore();
      }

      // Footprint ring on the terrain.
      const footR = isSelected ? 11 : isHover ? 9 : 5.5;
      ctx.save();
      ctx.strokeStyle = accent;
      ctx.globalAlpha = (isSelected ? 0.55 : isHover ? 0.46 : 0.3) * a;
      ctx.lineWidth = isSelected ? 1.3 : isHover ? 1.2 : 1;
      ctx.beginPath();
      ctx.arc(base[0], base[1], footR, 0, Math.PI * 2);
      ctx.stroke();
      if (isSelected || isHover) {
        // A second, wider ring reads as the magnetic "snap zone" around the pylon.
        ctx.globalAlpha = (isSelected ? 0.24 : 0.2) * a;
        ctx.lineWidth = 1;
        ctx.setLineDash([3, 5]);
        ctx.beginPath();
        ctx.arc(base[0], base[1], footR + 7, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      if (isSelected) {
        ctx.globalAlpha = 0.42 * a;
        ctx.beginPath();
        ctx.moveTo(base[0] - footR - 5, base[1]);
        ctx.lineTo(base[0] - footR + 3, base[1]);
        ctx.moveTo(base[0] + footR - 3, base[1]);
        ctx.lineTo(base[0] + footR + 5, base[1]);
        ctx.moveTo(base[0], base[1] - footR - 5);
        ctx.lineTo(base[0], base[1] - footR + 3);
        ctx.stroke();
      }
      ctx.restore();

      // Emitter node.
      ctx.save();
      ctx.fillStyle = accent;
      ctx.globalAlpha = (isSelected ? 1 : 0.72) * a;
      ctx.beginPath();
      ctx.arc(top[0], top[1], isSelected ? 3.1 : isHover ? 2.6 : 2.1, 0, Math.PI * 2);
      ctx.fill();

      // Selection / hover: expanding pulse ring. The title callout itself is a
      // DOM overlay on the page, anchored to the base point below.
      if (isSelected || isHover) {
        const cycle = (time * (isSelected ? 0.55 : 0.4) + index * 0.17) % 1;
        ctx.strokeStyle = accent;
        ctx.globalAlpha = (1 - cycle) * (isSelected ? 0.55 : 0.3) * a;
        ctx.lineWidth = 1.25;
        ctx.beginPath();
        ctx.arc(top[0], top[1], 6 + cycle * (isSelected ? 24 : 16), 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();
    });
    ctx.globalAlpha = 1;
  }
}
