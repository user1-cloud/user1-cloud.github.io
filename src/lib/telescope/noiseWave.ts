/**
 * WebGL2 renderer for the NoiseField signal waveform band.
 *
 * The waveform is a stack of 3–4 seismograph traces whose height at every
 * horizontal sample is an expensive CPU fBm/linear-noise formula. Moving just
 * that part to the GPU keeps the rest of the noise collage (tiles, particles,
 * grain, glitch slices) on the existing 2D canvas while removing the per-frame
 * JavaScript noise evaluation from the main thread.
 *
 * Pass 1 renders sample heights into a small RGBA32F texture (one column per
 * sample, one row per layer). Pass 2 draws instanced anti-aliased capsules
 * reading the heights, then square seed "heads" and the station dots riding
 * the traces. If WebGL2 / float render targets are unavailable the factory
 * returns null and NoiseField keeps its original Canvas2D waveform path.
 */

export interface NoiseWaveLayer {
  offset: number;
  swing: number;
  swell: number;
  jag: number;
  line: number;
  alpha: number;
  tone: 'ink' | 'muted';
}

export interface NoiseWavePalette {
  ink: string;
  muted: string;
  accent: string;
}

export interface NoiseWaveOptions {
  time: number;
  energy: number;
  flow: boolean;
  presence: number;
  amb: number;
  width: number;
  height: number;
  dpr: number;
  waveY: number;
  step: number;
  points: number;
  swing: number;
  swellAmp: number;
  jagAmp: number;
  zonePattern: readonly number[];
  layers: readonly NoiseWaveLayer[];
  palette: NoiseWavePalette;
}

const HASH_GLSL = `precision highp float;
precision highp int;

uint jsHash(int a, int b, int c) {
  uint h = (uint(a) * 0x27d4eb2du) ^ (uint(b) * 0x165667b1u) ^ (uint(c) * 0x1b873593u);
  h = (h ^ (h >> 15)) * 0x85ebca6bu;
  h = (h ^ (h >> 13)) * 0xc2b2ae35u;
  return h ^ (h >> 16);
}

float hash01(int a, int b, int c) {
  return float(jsHash(a, b, c)) / 4294967296.0;
}

float smoothstepJs(float lo, float hi, float v) {
  float t = clamp((v - lo) / (hi - lo), 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
}`;

const COMMON_GLSL = `#version 300 es
${HASH_GLSL}

const int WAVE_SEED = 0x5e15;

float valueNoise2(float x, float y, int seed) {
  float xi = floor(x);
  float yi = floor(y);
  float xf = x - xi;
  float yf = y - yi;
  float u = xf * xf * xf * (xf * (xf * 6.0 - 15.0) + 10.0);
  float v = yf * yf * yf * (yf * (yf * 6.0 - 15.0) + 10.0);
  int ix = int(xi);
  int iy = int(yi);
  float a = hash01(ix, iy, seed);
  float b = hash01(ix + 1, iy, seed);
  float c = hash01(ix, iy + 1, seed);
  float d = hash01(ix + 1, iy + 1, seed);
  return (a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v) * 2.0 - 1.0;
}

float fbm2(float x, float y, int seed, int octaves, float gain) {
  float amp = 1.0;
  float sum = 0.0;
  float norm = 0.0;
  float fx = x;
  float fy = y;
  for (int o = 0; o < 4; o += 1) {
    if (o >= octaves) break;
    sum += amp * valueNoise2(fx, fy, seed + o * 101);
    norm += amp;
    amp *= gain;
    fx *= 2.03;
    fy *= 2.03;
  }
  return sum / norm;
}

float lin2(float x, float y, int seed) {
  float xi = floor(x);
  float yi = floor(y);
  float u = x - xi;
  float v = y - yi;
  int ix = int(xi);
  int iy = int(yi);
  float a = hash01(ix, iy, seed);
  float b = hash01(ix + 1, iy, seed);
  float c = hash01(ix, iy + 1, seed);
  float d = hash01(ix + 1, iy + 1, seed);
  return (a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v) * 2.0 - 1.0;
}

float tanhJs(float x) {
  float e2 = exp(2.0 * x);
  return (e2 - 1.0) / (e2 + 1.0);
}

uniform float uTime;
uniform float uEnergy;
uniform float uFlow;
uniform float uWaveY;
uniform float uSwing;
uniform float uSwellAmp;
uniform float uJagAmp;
uniform int uZoneCount;
uniform float uZone[14];
uniform vec4 uLayerA[4];

float zoneAt(float nx, int layer, float e) {
  float glow = 0.02 + e * 0.05;
  int seedZ = WAVE_SEED + layer * 37 + 911;
  float warp = fbm2(nx * 2.3 + float(layer) * 0.31, glow, seedZ + 5, 2, 0.5) * 0.46;
  float sx = nx * float(uZoneCount) + warp + float(layer) * 2.7;
  float i = floor(sx);
  float f = sx - i;
  float u = smoothstepJs(0.26, 0.74, f);
  int idx = int(i);
  int k0 = ((idx % uZoneCount) + uZoneCount) % uZoneCount;
  int k1 = (((idx + 1) % uZoneCount) + uZoneCount) % uZoneCount;
  float t0 = clamp(uZone[k0] + (hash01(idx, 3, seedZ) - 0.5) * 0.12, 0.0, 1.0);
  float t1 = clamp(uZone[k1] + (hash01(idx + 1, 3, seedZ) - 0.5) * 0.12, 0.0, 1.0);
  float raw = t0 * (1.0 - u) + t1 * u;
  return smoothstepJs(0.36 - e * 0.07, 0.72 - e * 0.08, raw);
}

float traceY(float nx, int layer, float t, float e) {
  vec4 A = uLayerA[layer];
  float specOffset = A.x;
  float specSwing = A.y;
  float specSwell = A.z;
  float specJag = A.w;
  int seed = WAVE_SEED + layer * 131;
  float fx = float(layer) * 0.37 + 0.11;
  float ts = t * (0.055 + float(layer) * 0.008) + float(layer) * 2.17;
  float hot = zoneAt(nx, layer, e);
  if (layer == 0) hot = max(hot, zoneAt(nx, 1, e) * 0.82);
  float calm = 1.0 - hot;
  float drift =
    fbm2(nx * 1.55 + fx, ts * 0.5, seed + 3, 3, 0.5) *
    uSwing * specSwing * (0.36 + 0.64 * hot) * (0.62 + 0.6 * e);
  float swell =
    fbm2(nx * 8.4 + fx * 3.3, ts * 1.6, seed + 17, 3, 0.5) *
    uSwellAmp * specSwell * (0.25 + 0.75 * hot) * (0.72 + 0.55 * e);
  float busyN = 0.5 + 0.5 * fbm2(nx * 5.1 + fx, ts * 1.1, seed + 29, 2, 0.5);
  float busy = (0.08 + 0.92 * hot) * (0.55 + 0.45 * smoothstepJs(0.12, 0.86, busyN));
  float fine =
    lin2(nx * 86.0 + fx * 5.3, ts * 3.2, seed + 43) * 0.62 +
    lin2(nx * 171.0 + fx * 9.1, ts * 4.6, seed + 47) * 0.38;
  float limit = uJagAmp * (1.7 + e * 0.5);
  float jag = tanhJs((fine * uJagAmp * busy * specJag) / limit) * limit;
  float burstEnv =
    hot * (0.5 + 0.5 * smoothstepJs(0.12, 0.88, 0.5 + 0.5 * fbm2(nx * 2.9 + fx * 2.0, ts * 1.4, seed + 53, 2, 0.5)));
  float burstShape = pow(abs(lin2(nx * 20.0 + fx * 4.0, ts * 1.9, seed + 59)), 1.25) * 1.45;
  float burst = -burstEnv * burstShape * uSwing * (0.72 + 0.95 * e) * specSwing;
  float idle = calm * 0.72 * lin2(nx * 34.0 + float(layer) * 7.0, ts * 2.1, seed + 71);
  return uWaveY + specOffset * (1.0 + e * 0.5) + drift + swell + jag + burst + idle;
}
`;

const HEIGHT_VS = `#version 300 es
precision highp float;
void main() {
  vec2 pos[3] = vec2[3](vec2(-1.0, -1.0), vec2(3.0, -1.0), vec2(-1.0, 3.0));
  gl_Position = vec4(pos[gl_VertexID], 0.0, 1.0);
}`;

const HEIGHT_FS = `${COMMON_GLSL}
uniform int uPoints;
uniform int uLayerCount;
out vec4 outColor;
void main() {
  int i = int(floor(gl_FragCoord.x));
  int layer = int(floor(gl_FragCoord.y));
  if (i >= uPoints || layer >= uLayerCount) {
    outColor = vec4(0.0);
    return;
  }
  float nx = float(i) / float(max(1, uPoints - 1));
  float y = traceY(nx, layer, uTime, uEnergy);
  outColor = vec4(y, 0.0, 0.0, 1.0);
}`;

const LINE_VS = `#version 300 es
${HASH_GLSL}
uniform float uWidth;
uniform float uHeight;
uniform float uStep;
uniform float uPresence;
uniform float uAmb;
uniform float uEnergy;
uniform float uPixel;
uniform int uPoints;
uniform int uLayerCount;
uniform int uSeedCount;
uniform sampler2D uHeightTex;
uniform vec4 uLayerB[4];
uniform vec3 uInk;
uniform vec3 uMuted;
out vec2 vPos;
out vec2 vP0;
out vec2 vP1;
out float vHalfW;
out float vAlpha;
out vec3 vColor;

float seedCoverage(float nxm, int layer) {
  int salt = 0x51ed;
  float layerDelay = float(layer) * 0.05;
  float span = max(0.2, 1.0 - layerDelay - 0.3);
  float covered = 0.0;
  for (int j = 0; j < 4; j += 1) {
    if (j >= uSeedCount) break;
    float base = (float(j) + 0.5) / float(uSeedCount);
    float jitter = (hash01(j, layer, salt) - 0.5) * (0.62 / float(uSeedCount));
    float nx = clamp(base + jitter, 0.02, 0.98);
    float delay = layerDelay + hash01(j + 17, layer, salt) * 0.3;
    float p = clamp((uPresence - delay) / span, 0.0, 1.0);
    if (p <= 0.001) continue;
    float pe = p * p * (3.0 - 2.0 * p);
    float radius = pe * (1.5 / float(uSeedCount));
    float xL = max(0.0, nx - radius);
    float xR = min(1.0, nx + radius);
    if (nxm >= xL && nxm <= xR) covered = 1.0;
  }
  return covered;
}

void main() {
  int segs = max(1, uPoints - 1);
  int layerRaw = gl_InstanceID / segs;
  int seg = gl_InstanceID - layerRaw * segs;
  int layer = (uLayerCount - 1) - layerRaw;
  float nxm = (float(seg) + 0.5) / float(max(1, uPoints - 1));
  if (seedCoverage(nxm, layer) < 0.5 || seg + 1 >= uPoints) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vPos = vec2(0.0);
    vP0 = vec2(0.0);
    vP1 = vec2(0.0);
    vHalfW = 0.0;
    vAlpha = 0.0;
    vColor = vec3(0.0);
    return;
  }
  float y0 = texelFetch(uHeightTex, ivec2(seg, layer), 0).r;
  float y1 = texelFetch(uHeightTex, ivec2(seg + 1, layer), 0).r;
  vec2 p0 = vec2(float(seg) * uStep, y0);
  vec2 p1 = vec2(float(seg + 1) * uStep, y1);
  float along = float(gl_VertexID & 1);
  float side = (gl_VertexID & 2) == 0 ? -1.0 : 1.0;
  float lineWidth = uLayerB[layer].x + uEnergy * (layer == 0 ? 0.25 : 0.12);
  float pad = uPixel * 1.5;
  vHalfW = lineWidth * 0.5;
  vec2 dir = p1 - p0;
  float len = length(dir);
  dir = len > 0.0001 ? dir / len : vec2(1.0, 0.0);
  vec2 nrm = vec2(-dir.y, dir.x);
  vec2 base = mix(p0, p1, along);
  vec2 pos = base + nrm * side * (vHalfW + pad);
  vec2 clip = vec2((pos.x / uWidth) * 2.0 - 1.0, 1.0 - (pos.y / uHeight) * 2.0);
  gl_Position = vec4(clip, 0.0, 1.0);
  vPos = pos;
  vP0 = p0;
  vP1 = p1;
  float alpha = (uLayerB[layer].y + uEnergy * (layer == 0 ? 0.24 : 0.18)) * uAmb;
  vAlpha = alpha;
  vColor = uLayerB[layer].z > 0.5 ? uMuted : uInk;
}`;

const LINE_FS = `#version 300 es
precision highp float;
uniform float uPixel;
in vec2 vPos;
in vec2 vP0;
in vec2 vP1;
in float vHalfW;
in float vAlpha;
in vec3 vColor;
out vec4 fragColor;

float segDist(vec2 p, vec2 a, vec2 b) {
  vec2 pa = p - a;
  vec2 ba = b - a;
  float h = clamp(dot(pa, ba) / max(dot(ba, ba), 0.000001), 0.0, 1.0);
  return length(pa - ba * h);
}

void main() {
  float d = segDist(vPos, vP0, vP1) - vHalfW;
  float cov = 1.0 - smoothstep(-uPixel, uPixel, d);
  float a = cov * vAlpha;
  if (a <= 0.001) discard;
  fragColor = vec4(vColor * a, a);
}`;

const HEAD_VS = `#version 300 es
${HASH_GLSL}
uniform float uWidth;
uniform float uHeight;
uniform float uPresence;
uniform float uAmb;
uniform float uEnergy;
uniform float uDpr;
uniform int uPoints;
uniform int uLayerCount;
uniform int uSeedCount;
uniform sampler2D uHeightTex;
uniform vec4 uLayerB[4];
uniform vec3 uInk;
uniform vec3 uMuted;
out vec3 vColor;
out float vAlpha;

void main() {
  int idx = gl_VertexID;
  int sideIdx = idx & 1;
  idx = idx >> 1;
  int seed = idx % uSeedCount;
  int layerRaw = idx / uSeedCount;
  int layer = (uLayerCount - 1) - layerRaw;
  int salt = 0x51ed;
  float layerDelay = float(layer) * 0.05;
  float span = max(0.2, 1.0 - layerDelay - 0.3);
  float base = (float(seed) + 0.5) / float(uSeedCount);
  float jitter = (hash01(seed, layer, salt) - 0.5) * (0.62 / float(uSeedCount));
  float nx = clamp(base + jitter, 0.02, 0.98);
  float delay = layerDelay + hash01(seed + 17, layer, salt) * 0.3;
  float p = clamp((uPresence - delay) / span, 0.0, 1.0);
  float pe = p * p * (3.0 - 2.0 * p);
  float radius = pe * (1.5 / float(uSeedCount));
  float xL = max(0.0, nx - radius);
  float xR = min(1.0, nx + radius);
  float hx = sideIdx == 0 ? xL : xR;
  float fadeIn = smoothstepJs(0.0, 0.16, p);
  float headFade = 1.0 - smoothstepJs(0.82, 0.97, uPresence);
  float alpha = clamp((uLayerB[layer].y + uEnergy * 0.15) * 1.3 * uAmb * fadeIn * headFade, 0.0, 0.95);
  if (p <= 0.001 || fadeIn <= 0.01 || headFade <= 0.01) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    gl_PointSize = 1.0;
    vColor = vec3(0.0);
    vAlpha = 0.0;
    return;
  }
  float fpos = hx * float(max(1, uPoints - 1));
  int i0 = int(floor(fpos));
  int i1 = min(i0 + 1, uPoints - 1);
  float f = fpos - float(i0);
  float y0 = texelFetch(uHeightTex, ivec2(i0, layer), 0).r;
  float y1 = texelFetch(uHeightTex, ivec2(i1, layer), 0).r;
  float y = mix(y0, y1, f);
  vec2 clip = vec2((hx * uWidth / uWidth) * 2.0 - 1.0, 1.0 - (y / uHeight) * 2.0);
  gl_Position = vec4(clip, 0.0, 1.0);
  gl_PointSize = 3.2 * uDpr;
  vColor = uLayerB[layer].z > 0.5 ? uMuted : uInk;
  vAlpha = alpha;
}`;

const HEAD_FS = `#version 300 es
precision highp float;
in vec3 vColor;
in float vAlpha;
out vec4 fragColor;
void main() {
  if (vAlpha <= 0.001) discard;
  fragColor = vec4(vColor * vAlpha, vAlpha);
}`;

const DOT_VS = `${COMMON_GLSL}
uniform float uWidth;
uniform float uHeight;
uniform float uAmb;
uniform float uDotStep;
uniform float uDpr;
uniform float uPixelCss;
uniform sampler2D uHeightTex;
uniform int uPoints;
uniform vec3 uInk;

out vec3 vColor;
out float vAlpha;
out float vOuter;
out float vInner;
out float vAa;
out float vHollow;

float traceHeight(float nx, int layer) {
  float fpos = nx * float(max(1, uPoints - 1));
  int i0 = int(floor(fpos));
  int i1 = min(i0 + 1, uPoints - 1);
  float f = fpos - float(i0);
  float y0 = texelFetch(uHeightTex, ivec2(i0, layer), 0).r;
  float y1 = texelFetch(uHeightTex, ivec2(i1, layer), 0).r;
  return mix(y0, y1, f);
}

void main() {
  int k = gl_VertexID;
  int dotSeed = 0xd07;
  float jitter = (hash01(k, 3, dotSeed) - 0.5) * uDotStep * 0.6;
  float nx = clamp((float(k) * uDotStep + jitter) / uWidth, 0.004, 0.996);
  float cluster = 0.5 + 0.5 * fbm2(nx * 6.2, uTime * 0.06, dotSeed, 2, 0.5);
  float zone = zoneAt(nx, 0, uEnergy);
  float density = smoothstepJs(0.34, 0.82, cluster) * (0.22 + 0.78 * zone);
  if (hash01(k, 11, dotSeed) > 0.06 + (0.58 + 0.36 * uEnergy) * density) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    gl_PointSize = 1.0;
    vColor = vec3(0.0);
    vAlpha = 0.0;
    vOuter = 0.0;
    vInner = 0.0;
    vAa = 0.0;
    vHollow = 0.0;
    return;
  }
  int layer = hash01(k, 13, dotSeed) > 0.76 ? 1 : 0;
  float x = nx * uWidth;
  float y = traceHeight(nx, layer);
  float roll = hash01(k, 17, dotSeed);
  float aaCss = 0.75 / uDpr;
  float pad = aaCss + 0.5;
  float radius;
  float outerEdge;
  float innerEdge;
  float alpha;
  float hollow = 0.0;
  if (roll > 0.9) {
    alpha = (0.48 + 0.3 * density + uEnergy * 0.1) * uAmb;
    radius = 1.8 + hash01(k, 19, dotSeed) * 1.6;
    outerEdge = radius + 0.45;
    innerEdge = max(0.0, radius - 0.45);
    hollow = 1.0;
  } else {
    float r = 0.85 + pow(hash01(k, 23, dotSeed), 2.2) * (1.9 + uEnergy * 0.8) + (roll > 0.8 ? 0.9 : 0.0);
    alpha = (0.62 + 0.3 * density + uEnergy * 0.08) * uAmb;
    radius = r;
    outerEdge = r;
    innerEdge = 0.0;
  }
  float spriteR = outerEdge + pad;
  vec2 clip = vec2((x / uWidth) * 2.0 - 1.0, 1.0 - (y / uHeight) * 2.0);
  gl_Position = vec4(clip, 0.0, 1.0);
  gl_PointSize = max(1.0, 2.0 * spriteR * uDpr);
  vColor = uInk;
  vAlpha = alpha;
  vOuter = outerEdge / spriteR;
  vInner = innerEdge / spriteR;
  vAa = aaCss / spriteR;
  vHollow = hollow;
}`;

const DOT_FS = `#version 300 es
precision highp float;
in vec3 vColor;
in float vAlpha;
in float vOuter;
in float vInner;
in float vAa;
in float vHollow;
out vec4 fragColor;
void main() {
  float d = length(gl_PointCoord - vec2(0.5)) * 2.0;
  float cov;
  if (vHollow > 0.5) {
    float outer = 1.0 - smoothstep(vOuter - vAa, vOuter + vAa, d);
    float inner = 1.0 - smoothstep(vInner - vAa, vInner + vAa, d);
    cov = clamp(outer - inner, 0.0, 1.0);
  } else {
    cov = 1.0 - smoothstep(vOuter - vAa, vOuter + vAa, d);
  }
  float a = cov * vAlpha;
  if (a <= 0.001) discard;
  fragColor = vec4(vColor * a, a);
}`;

function compile(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    console.warn('[noise] shader compile failed:', gl.getShaderInfoLog(shader));
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

interface ProgramInfo {
  program: WebGLProgram;
  uniform(name: string): WebGLUniformLocation | null;
}

function linkProgram(
  gl: WebGL2RenderingContext,
  vsSource: string,
  fsSource: string,
): ProgramInfo | null {
  const vs = compile(gl, gl.VERTEX_SHADER, vsSource);
  const fs = compile(gl, gl.FRAGMENT_SHADER, fsSource);
  if (!vs || !fs) return null;
  const program = gl.createProgram();
  if (!program) return null;
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    console.warn('[noise] shader link failed:', gl.getProgramInfoLog(program));
    gl.deleteProgram(program);
    return null;
  }
  const cache = new Map<string, WebGLUniformLocation | null>();
  return {
    program,
    uniform(name: string) {
      if (!cache.has(name)) cache.set(name, gl.getUniformLocation(program, name));
      return cache.get(name) ?? null;
    },
  };
}

function parseColor(input: string, fallback: readonly [number, number, number]): [number, number, number] {
  const value = input.trim();
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value);
  if (hex) {
    const raw = hex[1]!;
    if (raw.length === 3) {
      return [
        Number.parseInt(raw[0]! + raw[0]!, 16) / 255,
        Number.parseInt(raw[1]! + raw[1]!, 16) / 255,
        Number.parseInt(raw[2]! + raw[2]!, 16) / 255,
      ];
    }
    return [
      Number.parseInt(raw.slice(0, 2), 16) / 255,
      Number.parseInt(raw.slice(2, 4), 16) / 255,
      Number.parseInt(raw.slice(4, 6), 16) / 255,
    ];
  }
  const rgb = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i.exec(value);
  if (rgb) return [Number(rgb[1]) / 255, Number(rgb[2]) / 255, Number(rgb[3]) / 255];
  return [fallback[0] / 255, fallback[1] / 255, fallback[2] / 255];
}

export class NoiseWaveRenderer {
  private readonly gl: WebGL2RenderingContext;
  private readonly canvas: HTMLCanvasElement;
  private readonly vao: WebGLVertexArrayObject | null;
  private readonly heightProgram: ProgramInfo;
  private readonly lineProgram: ProgramInfo;
  private readonly headProgram: ProgramInfo;
  private readonly dotProgram: ProgramInfo;
  private heightTex: WebGLTexture | null = null;
  private heightFbo: WebGLFramebuffer | null = null;
  private texPoints = 0;
  private readonly layerA = new Float32Array(16);
  private readonly layerB = new Float32Array(16);
  private readonly zone = new Float32Array(14);
  private inkRGB: [number, number, number] = [0.05, 0.07, 0.09];
  private mutedRGB: [number, number, number] = [0.45, 0.47, 0.5];
  private paletteStamp = '';

  static create(canvas: HTMLCanvasElement): NoiseWaveRenderer | null {
    try {
      const gl = canvas.getContext('webgl2', {
        alpha: true,
        antialias: false,
        depth: false,
        stencil: false,
        premultipliedAlpha: true,
        preserveDrawingBuffer: false,
      });
      if (!gl) return null;
      if (!gl.getExtension('EXT_color_buffer_float')) return null;
      return new NoiseWaveRenderer(canvas, gl);
    } catch (error) {
      console.warn('[noise] WebGL2 waveform unavailable, using Canvas2D:', error);
      return null;
    }
  }

  private constructor(canvas: HTMLCanvasElement, gl: WebGL2RenderingContext) {
    this.canvas = canvas;
    this.gl = gl;
    const heightProgram = linkProgram(gl, HEIGHT_VS, HEIGHT_FS);
    const lineProgram = linkProgram(gl, LINE_VS, LINE_FS);
    const headProgram = linkProgram(gl, HEAD_VS, HEAD_FS);
    const dotProgram = linkProgram(gl, DOT_VS, DOT_FS);
    if (!heightProgram || !lineProgram || !headProgram || !dotProgram) {
      throw new Error('Noise waveform shader compilation failed');
    }
    this.heightProgram = heightProgram;
    this.lineProgram = lineProgram;
    this.headProgram = headProgram;
    this.dotProgram = dotProgram;
    this.vao = gl.createVertexArray();
  }

  private ensureHeightTarget(points: number): boolean {
    const gl = this.gl;
    if (this.heightTex && this.texPoints === points) return true;
    if (this.heightTex) gl.deleteTexture(this.heightTex);
    if (this.heightFbo) gl.deleteFramebuffer(this.heightFbo);
    this.heightTex = gl.createTexture();
    this.heightFbo = gl.createFramebuffer();
    if (!this.heightTex || !this.heightFbo) return false;
    gl.bindTexture(gl.TEXTURE_2D, this.heightTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, points, 4, 0, gl.RGBA, gl.FLOAT, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.heightFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.heightTex, 0);
    const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, null);
    this.texPoints = points;
    return ok;
  }

  render(opts: NoiseWaveOptions): boolean {
    const gl = this.gl;
    if (gl.isContextLost()) return false;
    const { width, height, dpr } = opts;
    if (width < 4 || height < 4) return false;
    const pixelW = Math.round(width * dpr);
    const pixelH = Math.round(height * dpr);
    if (this.canvas.width !== pixelW) this.canvas.width = pixelW;
    if (this.canvas.height !== pixelH) this.canvas.height = pixelH;
    const points = Math.max(2, Math.round(opts.points));
    if (!this.ensureHeightTarget(points)) return false;

    for (let i = 0; i < 14; i += 1) this.zone[i] = opts.zonePattern[i] ?? 0;
    for (let i = 0; i < 4; i += 1) {
      const layer = opts.layers[i];
      if (layer) {
        this.layerA[i * 4] = layer.offset;
        this.layerA[i * 4 + 1] = layer.swing;
        this.layerA[i * 4 + 2] = layer.swell;
        this.layerA[i * 4 + 3] = layer.jag;
        this.layerB[i * 4] = layer.line;
        this.layerB[i * 4 + 1] = layer.alpha;
        this.layerB[i * 4 + 2] = layer.tone === 'muted' ? 1 : 0;
        this.layerB[i * 4 + 3] = 0;
      } else {
        this.layerA.fill(0, i * 4, i * 4 + 4);
        this.layerB.fill(0, i * 4, i * 4 + 4);
      }
    }
    const stamp = `${opts.palette.ink}|${opts.palette.muted}`;
    if (stamp !== this.paletteStamp) {
      this.paletteStamp = stamp;
      this.inkRGB = parseColor(opts.palette.ink, [14, 17, 22]);
      this.mutedRGB = parseColor(opts.palette.muted, [110, 116, 126]);
    }

    gl.bindVertexArray(this.vao);

    // --- pass 1: sample heights → RGBA32F texture -----------------------
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.heightFbo);
    gl.viewport(0, 0, points, Math.min(4, Math.max(1, opts.layers.length)));
    gl.disable(gl.BLEND);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.colorMask(true, true, true, true);
    gl.useProgram(this.heightProgram.program);
    const hu = (name: string) => this.heightProgram.uniform(name);
    gl.uniform1f(hu('uTime'), opts.time);
    gl.uniform1f(hu('uEnergy'), opts.energy);
    gl.uniform1f(hu('uFlow'), opts.flow ? 1 : 0);
    gl.uniform1f(hu('uWaveY'), opts.waveY);
    gl.uniform1f(hu('uSwing'), opts.swing);
    gl.uniform1f(hu('uSwellAmp'), opts.swellAmp);
    gl.uniform1f(hu('uJagAmp'), opts.jagAmp);
    gl.uniform1i(hu('uZoneCount'), opts.zonePattern.length);
    gl.uniform1fv(hu('uZone[0]'), this.zone);
    gl.uniform4fv(hu('uLayerA[0]'), this.layerA);
    gl.uniform4fv(hu('uLayerB[0]'), this.layerB);
    gl.uniform1i(hu('uPoints'), points);
    gl.uniform1i(hu('uLayerCount'), opts.layers.length);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // --- main transparent canvas ----------------------------------------
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, pixelW, pixelH);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.heightTex);
    const layerCount = Math.max(1, opts.layers.length);
    const seedCount = width < 720 ? 3 : 4;
    const ui = (p: ProgramInfo) => (name: string) => p.uniform(name);

    // --- pass 2a: waveform capsule segments -----------------------------
    gl.useProgram(this.lineProgram.program);
    const lu = ui(this.lineProgram);
    gl.uniform1f(lu('uWidth'), width);
    gl.uniform1f(lu('uHeight'), height);
    gl.uniform1f(lu('uStep'), opts.step);
    gl.uniform1f(lu('uPresence'), opts.presence);
    gl.uniform1f(lu('uAmb'), opts.amb);
    gl.uniform1f(lu('uEnergy'), opts.energy);
    gl.uniform1f(lu('uPixel'), 1 / Math.max(0.5, dpr));
    gl.uniform1i(lu('uPoints'), points);
    gl.uniform1i(lu('uLayerCount'), layerCount);
    gl.uniform1i(lu('uSeedCount'), seedCount);
    gl.uniform1i(lu('uHeightTex'), 0);
    gl.uniform4fv(lu('uLayerB[0]'), this.layerB);
    gl.uniform3fv(lu('uInk'), this.inkRGB);
    gl.uniform3fv(lu('uMuted'), this.mutedRGB);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, Math.max(1, points - 1) * layerCount);

    // --- pass 2b: seed heads --------------------------------------------
    gl.useProgram(this.headProgram.program);
    const hdu = ui(this.headProgram);
    gl.uniform1f(hdu('uWidth'), width);
    gl.uniform1f(hdu('uHeight'), height);
    gl.uniform1f(hdu('uPresence'), opts.presence);
    gl.uniform1f(hdu('uAmb'), opts.amb);
    gl.uniform1f(hdu('uEnergy'), opts.energy);
    gl.uniform1f(hdu('uDpr'), dpr);
    gl.uniform1i(hdu('uPoints'), points);
    gl.uniform1i(hdu('uLayerCount'), layerCount);
    gl.uniform1i(hdu('uSeedCount'), seedCount);
    gl.uniform1i(hdu('uHeightTex'), 0);
    gl.uniform4fv(hdu('uLayerB[0]'), this.layerB);
    gl.uniform3fv(hdu('uInk'), this.inkRGB);
    gl.uniform3fv(hdu('uMuted'), this.mutedRGB);
    gl.drawArrays(gl.POINTS, 0, layerCount * seedCount * 2);

    // --- pass 2c: station dots riding the traces ------------------------
    gl.useProgram(this.dotProgram.program);
    const du = ui(this.dotProgram);
    gl.uniform1f(du('uTime'), opts.time);
    gl.uniform1f(du('uEnergy'), opts.energy);
    gl.uniform1f(du('uFlow'), opts.flow ? 1 : 0);
    gl.uniform1f(du('uWaveY'), opts.waveY);
    gl.uniform1f(du('uSwing'), opts.swing);
    gl.uniform1f(du('uSwellAmp'), opts.swellAmp);
    gl.uniform1f(du('uJagAmp'), opts.jagAmp);
    gl.uniform1i(du('uZoneCount'), opts.zonePattern.length);
    gl.uniform1fv(du('uZone[0]'), this.zone);
    gl.uniform4fv(du('uLayerA[0]'), this.layerA);
    gl.uniform4fv(du('uLayerB[0]'), this.layerB);
    gl.uniform1f(du('uAmb'), opts.amb);
    gl.uniform1f(du('uWidth'), width);
    gl.uniform1f(du('uHeight'), height);
    gl.uniform1f(du('uDotStep'), opts.flow ? 13 : 9);
    gl.uniform1f(du('uDpr'), dpr);
    gl.uniform1f(du('uPixelCss'), 1 / Math.max(0.5, dpr));
    gl.uniform1i(du('uPoints'), points);
    gl.uniform1i(du('uHeightTex'), 0);
    gl.uniform3fv(du('uInk'), this.inkRGB);
    const dotCount = Math.floor(width / (opts.flow ? 13 : 9)) + 1;
    gl.drawArrays(gl.POINTS, 0, dotCount);

    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.bindVertexArray(null);
    gl.useProgram(null);
    return true;
  }

  clear(): void {
    const gl = this.gl;
    if (gl.isContextLost()) return;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
  }

  dispose(): void {
    const gl = this.gl;
    if (this.heightTex) gl.deleteTexture(this.heightTex);
    if (this.heightFbo) gl.deleteFramebuffer(this.heightFbo);
    if (this.vao) gl.deleteVertexArray(this.vao);
    gl.deleteProgram(this.heightProgram.program);
    gl.deleteProgram(this.lineProgram.program);
    gl.deleteProgram(this.headProgram.program);
    gl.deleteProgram(this.dotProgram.program);
  }
}