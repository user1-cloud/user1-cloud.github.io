/**
 * WebGL2 stage renderer.
 *
 * Replaces the Canvas 2D stroke/rect rasterisation (18k–19k edge segments per
 * model, twice that while morphing) with a handful of instanced draw calls:
 *
 *   - wireframe edges & beacon contour map: instanced SDF capsules (three
 *     endpoints attributes: two screen-space endpoints + view depth + fade)
 *   - vertex dots & in-flight dust: instanced SDF squares
 *   - contour backdrop: one textured quad
 *
 * All scene simulation (camera, Morton pairing, morph easing, snapshots,
 * repulsion) still runs in `StageRendererCore`; screen-space coordinates are
 * handed to the GPU per frame through dynamic instance buffers. Vector-crisp
 * decorations (F1 focal annotation, beacon reveal ring, beacon pins) stay on a
 * small Canvas 2D overlay canvas stacked above the WebGL canvas.
 *
 * Context loss (common on mobile when backgrounded) is handled by rebuilding
 * GL resources on `webglcontextrestored`; the simulation stays alive.
 */

import type { RadioTelescopeModel } from '../telescope/mesh';
import type { TelescopePalette } from '../telescope/renderer';
import type { BeaconFieldModel } from '../beacon/field';
import { BG_PAD, buildContourBackdrop } from '../telescope/backdrop';
import { StageCanvas2DPainter, type PainterFrame } from './canvasPainter';
import {
  BEACON_FADE_BANDS,
  BEACON_FADE_TABLE,
  BEACON_VIEW,
  StageRendererCore,
  clamp,
  projectWorldPoint,
  type BeaconPaintOpts,
  type CameraBasis,
  type Frame,
} from './stageCore';

const EDGE_STRIDE = 7; // p1(x,y,z) p2(x,y,z) fade
const POINT_STRIDE = 3; // x, y, z

const EDGE_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aP1;
layout(location = 1) in vec3 aP2;
layout(location = 2) in float aFade;
uniform vec2 uViewport;
uniform float uDpr;
uniform float uDepthNear;
uniform float uDepthSpan;
uniform float uNearExp;
uniform float uAlphaFar;
uniform float uAlphaNear;
uniform float uWidthFar;
uniform float uWidthNear;
uniform float uLayerAlpha;
out float vAlpha;
out vec2 vLocal;
out float vLen;
out float vHalfW;
void main() {
  int id = gl_VertexID % 6;
  float u = (id == 0 || id == 2 || id == 3) ? 0.0 : 1.0;
  float v = (id == 0 || id == 1 || id == 4) ? 0.0 : 1.0;
  float norm = clamp(((aP1.z + aP2.z) * 0.5 - uDepthNear) / uDepthSpan, 0.0, 1.0);
  float nearW = pow(1.0 - norm, uNearExp);
  float alpha = (uAlphaFar + nearW * uAlphaNear) * aFade * uLayerAlpha;
  float w = uWidthFar + nearW * uWidthNear;
  vec2 p1 = aP1.xy;
  vec2 p2 = aP2.xy;
  vec2 d = p2 - p1;
  float len = length(d);
  vec2 dir = len > 1e-4 ? d / len : vec2(1.0, 0.0);
  vec2 nrm = vec2(-dir.y, dir.x);
  float halfW = w * 0.5;
  float pad = halfW + 1.5 / uDpr;
  vec2 local = vec2(u * (len + 2.0 * pad) - pad, v * 2.0 * pad - pad);
  vec2 pos = p1 + dir * local.x + nrm * local.y;
  vLocal = local;
  vLen = len;
  vHalfW = halfW;
  vAlpha = alpha;
  gl_Position = vec4(pos.x / uViewport.x * 2.0 - 1.0, 1.0 - pos.y / uViewport.y * 2.0, 0.0, 1.0);
}`;

const EDGE_FS = `#version 300 es
precision highp float;
in float vAlpha;
in vec2 vLocal;
in float vLen;
in float vHalfW;
uniform vec3 uColor;
uniform float uDpr;
out vec4 outColor;
void main() {
  float cx = clamp(vLocal.x, 0.0, vLen);
  float dist = length(vec2(vLocal.x - cx, vLocal.y)) - vHalfW;
  float cov = clamp(0.5 - dist * uDpr, 0.0, 1.0);
  float a = vAlpha * cov;
  if (a <= 0.0009) discard;
  outColor = vec4(uColor * a, a);
}`;

const POINT_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aP;
uniform vec2 uViewport;
uniform float uDpr;
uniform float uDepthNear;
uniform float uDepthSpan;
uniform float uMode;
uniform float uDotScale;
uniform float uIsDark;
uniform float uDustAlpha;
uniform float uDustSize;
out vec2 vLocal;
out float vHalf;
out float vAlpha;
void main() {
  int id = gl_VertexID % 6;
  float u = (id == 0 || id == 2 || id == 3) ? 0.0 : 1.0;
  float v = (id == 0 || id == 1 || id == 4) ? 0.0 : 1.0;
  float norm = clamp((aP.z - uDepthNear) / uDepthSpan, 0.0, 1.0);
  float nearW = pow(1.0 - norm, 1.4);
  float size = (0.85 + nearW * 1.15) * uDotScale;
  float alpha = 0.065 + nearW * mix(0.38, 0.44, uIsDark);
  if (uMode > 0.5) {
    size = uDustSize;
    alpha = uDustAlpha;
  }
  float pad = 0.75 / uDpr;
  float sqHalf = size * 0.5;
  float ext = sqHalf + pad;
  vec2 local = vec2(u * 2.0 * ext - ext, v * 2.0 * ext - ext);
  vLocal = local;
  vHalf = sqHalf;
  vAlpha = alpha;
  vec2 pos = aP.xy + local;
  gl_Position = vec4(pos.x / uViewport.x * 2.0 - 1.0, 1.0 - pos.y / uViewport.y * 2.0, 0.0, 1.0);
}`;

const POINT_FS = `#version 300 es
precision highp float;
in vec2 vLocal;
in float vHalf;
in float vAlpha;
uniform vec3 uColor;
uniform float uDpr;
out vec4 outColor;
void main() {
  float d = max(abs(vLocal.x), abs(vLocal.y)) - vHalf;
  float cov = clamp(0.5 - d * uDpr, 0.0, 1.0);
  float a = vAlpha * cov;
  if (a <= 0.0009) discard;
  outColor = vec4(uColor * a, a);
}`;

const BACKDROP_VS = `#version 300 es
precision highp float;
uniform vec4 uRect;
uniform vec2 uViewport;
out vec2 vUv;
void main() {
  int id = gl_VertexID % 4;
  float u = (id == 1 || id == 3) ? 1.0 : 0.0;
  float v = (id == 2 || id == 3) ? 1.0 : 0.0;
  vUv = vec2(u, v);
  vec2 pos = uRect.xy + vec2(u * uRect.z, v * uRect.w);
  gl_Position = vec4(pos.x / uViewport.x * 2.0 - 1.0, 1.0 - pos.y / uViewport.y * 2.0, 0.0, 1.0);
}`;

const BACKDROP_FS = `#version 300 es
precision highp float;
uniform sampler2D uTex;
uniform float uOpacity;
in vec2 vUv;
out vec4 outColor;
void main() {
  outColor = texture(uTex, vUv) * uOpacity;
}`;

type RGB = [number, number, number];

function parseCssColor(input: string, fallback: RGB): RGB {
  const c = input.trim();
  if (c.startsWith('#')) {
    let hex = c.slice(1);
    if (hex.length === 3) hex = hex.replace(/./g, (ch) => ch + ch);
    if (hex.length >= 6) {
      const r = Number.parseInt(hex.slice(0, 2), 16);
      const g = Number.parseInt(hex.slice(2, 4), 16);
      const b = Number.parseInt(hex.slice(4, 6), 16);
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
        return [r / 255, g / 255, b / 255];
      }
    }
  }
  const match = c.match(/rgba?\(([^)]+)\)/);
  if (match) {
    const parts = match[1]!.split(',').map((part) => Number.parseFloat(part));
    if (parts.length >= 3 && parts.every((part) => Number.isFinite(part))) {
      return [(parts[0] ?? 0) / 255, (parts[1] ?? 0) / 255, (parts[2] ?? 0) / 255];
    }
  }
  return fallback;
}

function compileShader(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error('Unable to create shader');
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader) ?? 'unknown shader error';
    gl.deleteShader(shader);
    throw new Error(`Shader compile failed: ${log}`);
  }
  return shader;
}

function linkProgram(gl: WebGL2RenderingContext, vsSource: string, fsSource: string): WebGLProgram {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSource);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSource);
  const program = gl.createProgram();
  if (!program) {
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    throw new Error('Unable to create program');
  }
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(program) ?? 'unknown link error';
    gl.deleteProgram(program);
    throw new Error(`Program link failed: ${log}`);
  }
  return program;
}

function u(gl: WebGL2RenderingContext, program: WebGLProgram, name: string): WebGLUniformLocation {
  const loc = gl.getUniformLocation(program, name);
  if (!loc) throw new Error(`Missing uniform ${name}`);
  return loc;
}

interface EdgeUniforms {
  uViewport: WebGLUniformLocation;
  uDpr: WebGLUniformLocation;
  uColor: WebGLUniformLocation;
  uDepthNear: WebGLUniformLocation;
  uDepthSpan: WebGLUniformLocation;
  uNearExp: WebGLUniformLocation;
  uAlphaFar: WebGLUniformLocation;
  uAlphaNear: WebGLUniformLocation;
  uWidthFar: WebGLUniformLocation;
  uWidthNear: WebGLUniformLocation;
  uLayerAlpha: WebGLUniformLocation;
}

interface PointUniforms {
  uViewport: WebGLUniformLocation;
  uDpr: WebGLUniformLocation;
  uDepthNear: WebGLUniformLocation;
  uDepthSpan: WebGLUniformLocation;
  uMode: WebGLUniformLocation;
  uDotScale: WebGLUniformLocation;
  uIsDark: WebGLUniformLocation;
  uDustAlpha: WebGLUniformLocation;
  uDustSize: WebGLUniformLocation;
  uColor: WebGLUniformLocation;
}

interface BackdropUniforms {
  uRect: WebGLUniformLocation;
  uViewport: WebGLUniformLocation;
  uOpacity: WebGLUniformLocation;
  uTex: WebGLUniformLocation;
}

interface EdgeStyle {
  alphaFar: number;
  alphaNear: number;
  widthFar: number;
  widthNear: number;
  nearExp: number;
  layerAlpha: number;
  depthNear: number;
  depthSpan: number;
}

/** Probe on a throwaway canvas so the real canvas never gets a failed context. */
function webgl2Available(): boolean {
  try {
    const probe = document.createElement('canvas');
    const gl = probe.getContext('webgl2');
    if (!gl) return false;
    // Compile + link the real programs up front: if any shader fails on this
    // driver we must decide before the main canvas commits to a WebGL context
    // (a canvas that has a WebGL context can no longer hand out a 2D one).
    const programs = [
      linkProgram(gl, EDGE_VS, EDGE_FS),
      linkProgram(gl, POINT_VS, POINT_FS),
      linkProgram(gl, BACKDROP_VS, BACKDROP_FS),
    ];
    for (const program of programs) gl.deleteProgram(program);
    const lose = gl.getExtension('WEBGL_lose_context');
    lose?.loseContext();
    return true;
  } catch (error) {
    console.warn('[stage] WebGL2 probe failed:', error);
    return false;
  }
}

export class WebGLStageRenderer extends StageRendererCore {
  readonly isWebGL = true;

  private readonly canvas: HTMLCanvasElement;
  private readonly gl: WebGL2RenderingContext;

  private edgeProgram: WebGLProgram | null = null;
  private edgeU: EdgeUniforms | null = null;
  private pointProgram: WebGLProgram | null = null;
  private pointU: PointUniforms | null = null;
  private backdropProgram: WebGLProgram | null = null;
  private backdropU: BackdropUniforms | null = null;

  private edgeVbo: WebGLBuffer | null = null;
  private edgeBufferFloats = 0;
  private edgeScratch = new Float32Array(0);
  private pointVbo: WebGLBuffer | null = null;
  private pointBufferFloats = 0;
  private pointScratch = new Float32Array(0);

  private backdropTex: WebGLTexture | null = null;
  private backdrop: HTMLCanvasElement | null = null;
  private backdropKey = '';
  private backdropDirty = true;

  private inkRGB: RGB = [0.05, 0.07, 0.09];
  private accentRGB: RGB = [0.07, 0.29, 0.79];

  private mapScreenX = new Float32Array(0);
  private mapScreenY = new Float32Array(0);
  private mapViewZ = new Float32Array(0);
  private mapFade = new Float32Array(0);

  private readonly decorCanvas: HTMLCanvasElement;
  private readonly decorPainter: StageCanvas2DPainter;
  private decorVisible = false;
  private decorUsed = false;
  private readonly frame: PainterFrame = {
    screenX: new Float32Array(0),
    screenY: new Float32Array(0),
    viewZ: new Float32Array(0),
    localTs: new Float32Array(0),
    slotCount: 0,
  };

  private contextLost = false;

  private readonly handleLost = (event: Event): void => {
    event.preventDefault();
    this.contextLost = true;
  };

  private readonly handleRestored = (): void => {
    try {
      this.initGL();
      this.contextLost = false;
      this.backdropTex = null;
      this.backdropDirty = true;
    } catch {
      this.contextLost = true;
    }
  };

  static create(
    canvas: HTMLCanvasElement,
    telescope: RadioTelescopeModel,
    palette: TelescopePalette,
  ): WebGLStageRenderer | null {
    if (!webgl2Available()) return null;
    let gl: WebGL2RenderingContext | null = null;
    try {
      gl = canvas.getContext('webgl2', {
        alpha: true,
        premultipliedAlpha: true,
        antialias: false,
        depth: false,
        stencil: false,
        powerPreference: 'high-performance',
      });
    } catch {
      gl = null;
    }
    if (!gl) return null;
    try {
      return new WebGLStageRenderer(canvas, gl, telescope, palette);
    } catch (error) {
      console.warn('[stage] WebGL init failed, falling back to Canvas 2D:', error);
      return null;
    }
  }

  private constructor(
    canvas: HTMLCanvasElement,
    gl: WebGL2RenderingContext,
    telescope: RadioTelescopeModel,
    palette: TelescopePalette,
  ) {
    super(telescope, palette);
    this.canvas = canvas;
    this.gl = gl;

    const decorCanvas = document.createElement('canvas');
    decorCanvas.className = 'stage__decor';
    decorCanvas.setAttribute('aria-hidden', 'true');
    decorCanvas.style.position = 'absolute';
    decorCanvas.style.inset = '0';
    decorCanvas.style.width = '100%';
    decorCanvas.style.height = '100%';
    decorCanvas.style.pointerEvents = 'none';
    decorCanvas.style.zIndex = '1';
    decorCanvas.style.display = 'none';
    canvas.parentElement?.appendChild(decorCanvas);
    this.decorCanvas = decorCanvas;
    this.decorPainter = new StageCanvas2DPainter(decorCanvas, palette, { buildBackdrop: false });

    this.parseColors();
    this.initGL();

    canvas.addEventListener('webglcontextlost', this.handleLost, false);
    canvas.addEventListener('webglcontextrestored', this.handleRestored, false);
  }

  override dispose(): void {
    this.canvas.removeEventListener('webglcontextlost', this.handleLost);
    this.canvas.removeEventListener('webglcontextrestored', this.handleRestored);
    this.decorCanvas.remove();
    try {
      this.gl.getExtension('WEBGL_lose_context')?.loseContext();
    } catch {
      /* ignore */
    }
  }

  private initGL(): void {
    const gl = this.gl;
    this.edgeProgram = linkProgram(gl, EDGE_VS, EDGE_FS);
    this.edgeU = {
      uViewport: u(gl, this.edgeProgram, 'uViewport'),
      uDpr: u(gl, this.edgeProgram, 'uDpr'),
      uColor: u(gl, this.edgeProgram, 'uColor'),
      uDepthNear: u(gl, this.edgeProgram, 'uDepthNear'),
      uDepthSpan: u(gl, this.edgeProgram, 'uDepthSpan'),
      uNearExp: u(gl, this.edgeProgram, 'uNearExp'),
      uAlphaFar: u(gl, this.edgeProgram, 'uAlphaFar'),
      uAlphaNear: u(gl, this.edgeProgram, 'uAlphaNear'),
      uWidthFar: u(gl, this.edgeProgram, 'uWidthFar'),
      uWidthNear: u(gl, this.edgeProgram, 'uWidthNear'),
      uLayerAlpha: u(gl, this.edgeProgram, 'uLayerAlpha'),
    };
    this.pointProgram = linkProgram(gl, POINT_VS, POINT_FS);
    this.pointU = {
      uViewport: u(gl, this.pointProgram, 'uViewport'),
      uDpr: u(gl, this.pointProgram, 'uDpr'),
      uDepthNear: u(gl, this.pointProgram, 'uDepthNear'),
      uDepthSpan: u(gl, this.pointProgram, 'uDepthSpan'),
      uMode: u(gl, this.pointProgram, 'uMode'),
      uDotScale: u(gl, this.pointProgram, 'uDotScale'),
      uIsDark: u(gl, this.pointProgram, 'uIsDark'),
      uDustAlpha: u(gl, this.pointProgram, 'uDustAlpha'),
      uDustSize: u(gl, this.pointProgram, 'uDustSize'),
      uColor: u(gl, this.pointProgram, 'uColor'),
    };
    this.backdropProgram = linkProgram(gl, BACKDROP_VS, BACKDROP_FS);
    this.backdropU = {
      uRect: u(gl, this.backdropProgram, 'uRect'),
      uViewport: u(gl, this.backdropProgram, 'uViewport'),
      uOpacity: u(gl, this.backdropProgram, 'uOpacity'),
      uTex: u(gl, this.backdropProgram, 'uTex'),
    };
    this.edgeVbo = gl.createBuffer();
    this.pointVbo = gl.createBuffer();
    this.edgeBufferFloats = 0;
    this.pointBufferFloats = 0;
    this.backdropTex = gl.createTexture();
  }

  private parseColors(): void {
    this.inkRGB = parseCssColor(this.palette.ink, [0.05, 0.07, 0.09]);
    this.accentRGB = parseCssColor(this.palette.accent, [0.07, 0.29, 0.79]);
  }

  protected override onResize(): void {
    const pixelW = Math.round(this.width * this.dpr);
    const pixelH = Math.round(this.height * this.dpr);
    if (this.canvas.width !== pixelW) this.canvas.width = pixelW;
    if (this.canvas.height !== pixelH) this.canvas.height = pixelH;
    const key = `${this.width}x${this.height}@${this.dpr}`;
    if (key !== this.backdropKey || !this.backdrop) {
      this.backdrop = buildContourBackdrop(this.width, this.height, this.dpr, this.palette);
      this.backdropKey = key;
      this.backdropDirty = true;
    }
    this.decorPainter.resize(this.width, this.height, this.dpr);
  }

  protected override onPaletteChange(): void {
    this.parseColors();
    this.backdrop = buildContourBackdrop(this.width, this.height, this.dpr, this.palette);
    this.backdropKey = `${this.width}x${this.height}@${this.dpr}`;
    this.backdropDirty = true;
    this.decorPainter.setPalette(this.palette);
  }

  protected override beginFrame(): void {
    this.decorUsed = false;
    this.frame.screenX = this.screenX;
    this.frame.screenY = this.screenY;
    this.frame.viewZ = this.viewZ;
    this.frame.localTs = this.localTs;
    this.frame.slotCount = this.slotCount;
    if (this.contextLost || !this.edgeProgram || !this.pointProgram || !this.backdropProgram)
      return;
    const gl = this.gl;
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (this.decorVisible) this.decorPainter.beginFrame();
  }

  protected override endFrame(): void {
    if (this.decorVisible && !this.decorUsed) {
      this.decorCanvas.style.display = 'none';
      this.decorVisible = false;
    }
  }

  private ensureDecor(): void {
    if (!this.decorVisible) {
      this.decorCanvas.style.display = 'block';
      this.decorVisible = true;
      this.decorPainter.beginFrame();
    }
  }

  private ensureBackdropTexture(): WebGLTexture | null {
    if (this.contextLost || !this.backdrop) return null;
    const gl = this.gl;
    if (!this.backdropTex) this.backdropTex = gl.createTexture();
    if (!this.backdropTex) return null;
    if (this.backdropDirty) {
      gl.bindTexture(gl.TEXTURE_2D, this.backdropTex);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this.backdrop);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      this.backdropDirty = false;
    }
    return this.backdropTex;
  }

  protected override paintBackdrop(homeAlpha: number, driftX: number, driftY: number): void {
    if (this.contextLost || !this.backdropProgram || !this.backdropU) return;
    const tex = this.ensureBackdropTexture();
    if (!tex) return;
    const gl = this.gl;
    this.useNoAttribs();
    gl.useProgram(this.backdropProgram);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.uniform1i(this.backdropU.uTex, 0);
    gl.uniform4f(
      this.backdropU.uRect,
      -BG_PAD + driftX,
      -BG_PAD + driftY,
      this.width + BG_PAD * 2,
      this.height + BG_PAD * 2,
    );
    gl.uniform2f(this.backdropU.uViewport, this.width, this.height);
    gl.uniform1f(this.backdropU.uOpacity, homeAlpha);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  private ensureMapBuffers(count: number): void {
    if (this.mapScreenX.length < count) {
      this.mapScreenX = new Float32Array(count);
      this.mapScreenY = new Float32Array(count);
      this.mapViewZ = new Float32Array(count);
      this.mapFade = new Float32Array(count);
    }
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
    if (this.contextLost) return;
    const { contours, surface } = field;
    if (contours.vertexCount === 0 || contours.edgeCount === 0) return;
    const maxVerts = Math.max(contours.vertexCount, surface.vertexCount);
    this.ensureMapBuffers(maxVerts);
    const sx = this.mapScreenX;
    const sy = this.mapScreenY;
    const vz = this.mapViewZ;
    const fadeR = this.mapFade;
    const dark = this.palette.isDark;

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
        fadeR[i] = Math.hypot(wx / BEACON_VIEW.ellipseRx, wz / BEACON_VIEW.ellipseRz);
      }
    };

    const revealSq = revealRadius * revealRadius;
    const clipped = revealRadius < 1e5;
    const drawLayer = (
      edges: Uint32Array,
      edgeCount: number,
      alphaFar: number,
      alphaNear: number,
      widthFar: number,
      widthNear: number,
    ): void => {
      if (edgeCount === 0) return;
      this.ensureEdgeScratch(edgeCount);
      const data = this.edgeScratch;
      let n = 0;
      for (let e = 0; e < edgeCount; e += 1) {
        const a = edges[e * 2]!;
        const b = edges[e * 2 + 1]!;
        if (clipped) {
          const mx = (sx[a]! + sx[b]!) * 0.5 - revealCenterX;
          const my = (sy[a]! + sy[b]!) * 0.5 - revealCenterY;
          if (mx * mx + my * my > revealSq) continue;
        }
        const r = (fadeR[a]! + fadeR[b]!) * 0.5;
        const fadeT = clamp((r - 0.62) / 0.38, 0, 0.9999);
        const fadeBand = Math.floor(fadeT * BEACON_FADE_BANDS);
        const fade = BEACON_FADE_TABLE[fadeBand]!;
        const o = n * EDGE_STRIDE;
        data[o] = sx[a]!;
        data[o + 1] = sy[a]!;
        data[o + 2] = vz[a]!;
        data[o + 3] = sx[b]!;
        data[o + 4] = sy[b]!;
        data[o + 5] = vz[b]!;
        data[o + 6] = fade;
        n += 1;
      }
      if (n === 0) return;
      this.drawEdgeInstances(data, n, {
        alphaFar,
        alphaNear,
        widthFar,
        widthNear,
        nearExp: 1.35,
        layerAlpha: alpha,
        depthNear,
        depthSpan,
      });
    };

    projectLayer(surface.positions, surface.vertexCount);
    drawLayer(
      surface.edges,
      surface.edgeCount,
      dark ? 0.032 : 0.024,
      dark ? 0.15 : 0.115,
      0.42,
      0.28,
    );
    projectLayer(contours.positions, contours.vertexCount);
    drawLayer(
      contours.edges,
      contours.edgeCount,
      dark ? 0.085 : 0.065,
      dark ? 0.46 : 0.5,
      0.48,
      0.44,
    );
    drawLayer(
      contours.indexEdges,
      contours.indexEdgeCount,
      dark ? 0.18 : 0.14,
      dark ? 0.82 : 0.84,
      0.7,
      0.58,
    );
  }

  protected override paintEdges(
    edges: Uint32Array,
    alpha: number,
    depthNear: number,
    depthSpan: number,
  ): void {
    if (this.contextLost) return;
    if (alpha <= 0.004 || edges.length === 0) return;
    const count = edges.length / 2;
    this.ensureEdgeScratch(count);
    const data = this.edgeScratch;
    const screenX = this.screenX;
    const screenY = this.screenY;
    const viewZ = this.viewZ;
    for (let e = 0; e < count; e += 1) {
      const a = edges[e * 2]!;
      const b = edges[e * 2 + 1]!;
      const o = e * EDGE_STRIDE;
      data[o] = screenX[a]!;
      data[o + 1] = screenY[a]!;
      data[o + 2] = viewZ[a]!;
      data[o + 3] = screenX[b]!;
      data[o + 4] = screenY[b]!;
      data[o + 5] = viewZ[b]!;
      data[o + 6] = 1;
    }
    const dark = this.palette.isDark;
    this.drawEdgeInstances(data, count, {
      alphaFar: dark ? 0.075 : 0.06,
      alphaNear: dark ? 0.56 : 0.62,
      widthFar: 0.62,
      widthNear: 0.66,
      nearExp: 1.55,
      layerAlpha: alpha,
      depthNear,
      depthSpan,
    });
  }

  private ensureEdgeScratch(edgeCount: number): void {
    const need = edgeCount * EDGE_STRIDE;
    if (this.edgeScratch.length < need) this.edgeScratch = new Float32Array(need);
  }

  private drawEdgeInstances(data: Float32Array, count: number, style: EdgeStyle): void {
    const gl = this.gl;
    const prog = this.edgeProgram;
    const uni = this.edgeU;
    if (!prog || !uni || !this.edgeVbo) return;

    const floats = count * EDGE_STRIDE;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.edgeVbo);
    if (this.edgeBufferFloats < floats) {
      this.edgeBufferFloats = Math.max(floats, Math.ceil(floats * 1.25));
      gl.bufferData(gl.ARRAY_BUFFER, this.edgeBufferFloats * 4, gl.DYNAMIC_DRAW);
    }
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, data.subarray(0, floats));

    gl.enableVertexAttribArray(0);
    gl.enableVertexAttribArray(1);
    gl.enableVertexAttribArray(2);
    const stride = EDGE_STRIDE * 4;
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, stride, 0);
    gl.vertexAttribDivisor(0, 1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, stride, 12);
    gl.vertexAttribDivisor(1, 1);
    gl.vertexAttribPointer(2, 1, gl.FLOAT, false, stride, 24);
    gl.vertexAttribDivisor(2, 1);

    gl.useProgram(prog);
    gl.uniform2f(uni.uViewport, this.width, this.height);
    gl.uniform1f(uni.uDpr, this.dpr);
    gl.uniform3f(uni.uColor, this.inkRGB[0], this.inkRGB[1], this.inkRGB[2]);
    gl.uniform1f(uni.uDepthNear, style.depthNear);
    gl.uniform1f(uni.uDepthSpan, style.depthSpan);
    gl.uniform1f(uni.uNearExp, style.nearExp);
    gl.uniform1f(uni.uAlphaFar, style.alphaFar);
    gl.uniform1f(uni.uAlphaNear, style.alphaNear);
    gl.uniform1f(uni.uWidthFar, style.widthFar);
    gl.uniform1f(uni.uWidthNear, style.widthNear);
    gl.uniform1f(uni.uLayerAlpha, style.layerAlpha);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, count);
  }

  protected override paintPoints(depthNear: number, depthSpan: number): void {
    if (this.contextLost) return;
    const N = this.slotCount;
    if (N <= 0) return;
    this.ensurePointScratch(N);
    const data = this.pointScratch;
    const screenX = this.screenX;
    const screenY = this.screenY;
    const viewZ = this.viewZ;
    for (let k = 0; k < N; k += 1) {
      const o = k * POINT_STRIDE;
      data[o] = screenX[k]!;
      data[o + 1] = screenY[k]!;
      data[o + 2] = viewZ[k]!;
    }
    this.drawPointInstances(data, N, {
      mode: 0,
      dustAlpha: 0,
      dustSize: 1.7,
      color: this.inkRGB,
      depthNear,
      depthSpan,
    });
  }

  protected override paintTransit(progress: number): void {
    if (this.contextLost) return;
    if (progress <= 0.001 || progress >= 0.999) return;
    const transit = Math.sin(Math.PI * progress);
    if (transit <= 0.01) return;
    const N = this.slotCount;
    this.ensurePointScratch(N);
    const data = this.pointScratch;
    const screenX = this.screenX;
    const screenY = this.screenY;
    const localTs = this.localTs;
    let n = 0;
    for (let k = 0; k < N; k += 1) {
      const local = localTs[k]!;
      if (local <= 0.015 || local >= 0.985) continue;
      const o = n * POINT_STRIDE;
      data[o] = screenX[k]!;
      data[o + 1] = screenY[k]!;
      data[o + 2] = 0;
      n += 1;
    }
    if (n === 0) return;
    this.drawPointInstances(data, n, {
      mode: 1,
      dustAlpha: 0.55 * transit,
      dustSize: 1.7,
      color: this.accentRGB,
      depthNear: 0,
      depthSpan: 1,
    });
  }

  private ensurePointScratch(count: number): void {
    const need = count * POINT_STRIDE;
    if (this.pointScratch.length < need) this.pointScratch = new Float32Array(need);
  }

  private drawPointInstances(
    data: Float32Array,
    count: number,
    style: {
      mode: number;
      dustAlpha: number;
      dustSize: number;
      color: RGB;
      depthNear: number;
      depthSpan: number;
    },
  ): void {
    const gl = this.gl;
    const prog = this.pointProgram;
    const uni = this.pointU;
    if (!prog || !uni || !this.pointVbo) return;

    const floats = count * POINT_STRIDE;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.pointVbo);
    if (this.pointBufferFloats < floats) {
      this.pointBufferFloats = Math.max(floats, Math.ceil(floats * 1.25));
      gl.bufferData(gl.ARRAY_BUFFER, this.pointBufferFloats * 4, gl.DYNAMIC_DRAW);
    }
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, data.subarray(0, floats));

    this.disableAttrib(1);
    this.disableAttrib(2);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, POINT_STRIDE * 4, 0);
    gl.vertexAttribDivisor(0, 1);

    gl.useProgram(prog);
    gl.uniform2f(uni.uViewport, this.width, this.height);
    gl.uniform1f(uni.uDpr, this.dpr);
    gl.uniform1f(uni.uDepthNear, style.depthNear);
    gl.uniform1f(uni.uDepthSpan, style.depthSpan);
    gl.uniform1f(uni.uMode, style.mode);
    gl.uniform1f(uni.uDotScale, this.dpr > 1.5 ? 0.92 : 1);
    gl.uniform1f(uni.uIsDark, this.palette.isDark ? 1 : 0);
    gl.uniform1f(uni.uDustAlpha, style.dustAlpha);
    gl.uniform1f(uni.uDustSize, style.dustSize);
    gl.uniform3f(uni.uColor, style.color[0], style.color[1], style.color[2]);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, count);
  }

  private disableAttrib(index: number): void {
    const gl = this.gl;
    gl.disableVertexAttribArray(index);
  }

  private useNoAttribs(): void {
    const gl = this.gl;
    gl.disableVertexAttribArray(0);
    gl.disableVertexAttribArray(1);
    gl.disableVertexAttribArray(2);
  }

  // ———————————————————————— 2D decoration overlay ————————————————————————

  protected override paintOpticalAnnotation(
    vx: number,
    vy: number,
    fx: number,
    fy: number,
    alphaScale: number,
  ): void {
    this.ensureDecor();
    this.decorPainter.paintOpticalAnnotation(vx, vy, fx, fy, alphaScale);
    this.decorUsed = true;
  }

  protected override paintRevealRing(
    cx: number,
    cy: number,
    radius: number,
    maxRadius: number,
    alpha: number,
  ): void {
    this.ensureDecor();
    this.decorPainter.paintRevealRing(cx, cy, radius, maxRadius, alpha);
    this.decorUsed = true;
  }

  protected override paintBeacons(
    field: BeaconFieldModel,
    cam: CameraBasis,
    focal: number,
    scale: number,
    frame: Frame,
    opts: BeaconPaintOpts,
  ): void {
    this.ensureDecor();
    this.decorPainter.paintBeacons(field, cam, focal, scale, frame, opts, this.beaconPoints);
    this.decorUsed = true;
  }
}

export function createWebGLStageRenderer(
  canvas: HTMLCanvasElement,
  telescope: RadioTelescopeModel,
  palette: TelescopePalette,
): WebGLStageRenderer | null {
  return WebGLStageRenderer.create(canvas, telescope, palette);
}
