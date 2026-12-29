/**
 * Canvas 2D stage renderer — the universal fallback (no WebGL2 / forced 2D)
 * and the original painter implementation. All scene simulation lives in
 * `StageRendererCore` (stageCore.ts); this class only wires the paint hooks to
 * `StageCanvas2DPainter`.
 *
 * `createStageRenderer` picks the WebGL2 renderer when the browser supports it
 * and falls back to this Canvas 2D path otherwise. Append `?renderer=2d` to the
 * URL to force the fallback (handy for visual comparisons and debugging).
 */

import type { RadioTelescopeModel } from '../telescope/mesh';
import type { TelescopePalette } from '../telescope/renderer';
import type { BeaconFieldModel } from '../beacon/field';
import { StageCanvas2DPainter, type PainterFrame } from './canvasPainter';
import { StageRendererCore, type BeaconPaintOpts, type CameraBasis, type Frame } from './stageCore';
import { createWebGLStageRenderer } from './webglRenderer';

export * from './stageCore';

export class StageRenderer extends StageRendererCore {
  private readonly painter: StageCanvas2DPainter;
  private readonly frame: PainterFrame = {
    screenX: new Float32Array(0),
    screenY: new Float32Array(0),
    viewZ: new Float32Array(0),
    localTs: new Float32Array(0),
    slotCount: 0,
  };

  constructor(
    canvas: HTMLCanvasElement,
    telescope: RadioTelescopeModel,
    palette: TelescopePalette,
  ) {
    super(telescope, palette);
    this.painter = new StageCanvas2DPainter(canvas, palette, { buildBackdrop: true });
  }

  protected override onResize(): void {
    this.painter.resize(this.width, this.height, this.dpr);
  }

  protected override onPaletteChange(): void {
    this.painter.setPalette(this.palette);
  }

  protected override beginFrame(): void {
    this.painter.beginFrame();
    this.frame.screenX = this.screenX;
    this.frame.screenY = this.screenY;
    this.frame.viewZ = this.viewZ;
    this.frame.localTs = this.localTs;
    this.frame.slotCount = this.slotCount;
  }

  protected override endFrame(): void {}

  protected override paintBackdrop(homeAlpha: number, driftX: number, driftY: number): void {
    this.painter.paintBackdrop(homeAlpha, driftX, driftY);
  }

  protected override paintBeaconMap(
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
    this.painter.paintBeaconMap(
      field,
      cam,
      frame,
      focal,
      scale,
      alpha,
      revealRadius,
      revealCenterX,
      revealCenterY,
      depthNear,
      depthSpan,
    );
  }

  protected override paintEdges(
    edges: Uint32Array,
    alpha: number,
    depthNear: number,
    depthSpan: number,
  ): void {
    this.painter.paintEdges(edges, alpha, depthNear, depthSpan, this.frame);
  }

  protected override paintPoints(depthNear: number, depthSpan: number): void {
    this.painter.paintPoints(depthNear, depthSpan, this.frame);
  }

  protected override paintTransit(progress: number): void {
    this.painter.paintTransit(progress, this.frame);
  }

  protected override paintOpticalAnnotation(
    vx: number,
    vy: number,
    fx: number,
    fy: number,
    alphaScale: number,
  ): void {
    this.painter.paintOpticalAnnotation(vx, vy, fx, fy, alphaScale);
  }

  protected override paintRevealRing(
    cx: number,
    cy: number,
    radius: number,
    maxRadius: number,
    alpha: number,
  ): void {
    this.painter.paintRevealRing(cx, cy, radius, maxRadius, alpha);
  }

  protected override paintBeacons(
    field: BeaconFieldModel,
    cam: CameraBasis,
    focal: number,
    scale: number,
    frame: Frame,
    opts: BeaconPaintOpts,
  ): void {
    this.painter.paintBeacons(field, cam, focal, scale, frame, opts, this.beaconPoints);
  }
}

/**
 * Pick the renderer implementation. WebGL2 is preferred everywhere it is
 * available; the Canvas 2D renderer stays as the fallback path.
 */
export function createStageRenderer(
  canvas: HTMLCanvasElement,
  telescope: RadioTelescopeModel,
  palette: TelescopePalette,
): StageRendererCore {
  let force2d = false;
  try {
    force2d = new URLSearchParams(window.location.search).get('renderer') === '2d';
  } catch {
    /* non-browser context */
  }
  if (!force2d) {
    const glRenderer = createWebGLStageRenderer(canvas, telescope, palette);
    if (glRenderer) return glRenderer;
  }
  return new StageRenderer(canvas, telescope, palette);
}
