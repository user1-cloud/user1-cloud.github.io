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
import { GPU_KIND, type GpuModelData } from './gpuStageData';
import {
  BEACON_FADE_BANDS,
  BEACON_FADE_TABLE,
  BEACON_VIEW,
  DEG,
  StageRendererCore,
  TERRAIN_LIFT,
  clamp,
  projectWorldPoint,
  type BeaconPaintOpts,
  type CameraBasis,
  type Frame,
  type StageGpuFrame,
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

/**
 * Vertex-shader morph path (WebGL2 “GPU vertex pulling”).
 *
 * Slot data is packed into one RGBA32F texture (5 rows per slot):
 *   row 0: from model local xyz + part id (-1 when slot has no from vertex)
 *   row 1: to   model local xyz + part id (-1 when slot has no to vertex)
 *   row 2: morph (stagger, burstDir.xyz)
 *   row 3: from calabi 4D slice (unused for other models)
 *   row 4: to   calabi 4D slice
 *
 * Each frame the CPU only updates a handful of pose/projection uniforms and
 * (when the pointer is active) a small RGBA32F repulsion state texture via an
 * FBO pass. Model pose, morph easing, burst arc, projection and edge/point
 * expansion all happen in vertex/fragment shaders.
 */
const SLOT_TEX_W = 1024;
const SLOT_ROWS = 5;

const SLOT_GLSL = `
const int SLOT_TEX_W = ${SLOT_TEX_W};
const int SLOT_ROWS = ${SLOT_ROWS};
uniform highp sampler2D uSlotData;
uniform highp sampler2D uRepelData;
uniform int uSlotCount;
uniform int uKindFrom;
uniform int uKindTo;
uniform vec4 uFromA;
uniform vec4 uFromB;
uniform vec4 uFromC;
uniform vec4 uToA;
uniform vec4 uToB;
uniform vec4 uToC;
uniform float uProgress;
uniform float uSameTopology;
uniform vec3 uCamPos;
uniform vec3 uCamRight;
uniform vec3 uCamUp;
uniform vec3 uCamFwd;
uniform vec4 uProjA;
uniform vec2 uProjB;
uniform float uRepelOn;

vec4 slotFetch(int slot, int row) {
  int col = slot % SLOT_TEX_W;
  int blockRow = slot / SLOT_TEX_W;
  return texelFetch(uSlotData, ivec2(col, blockRow * SLOT_ROWS + row), 0);
}

float cubicInOut(float t) {
  return t < 0.5 ? 4.0 * t * t * t : 1.0 - pow(-2.0 * t + 2.0, 3.0) * 0.5;
}

vec3 applyTiltYaw(vec3 p, vec4 ts) {
  float ct = ts.x;
  float st = ts.y;
  float cy = ts.z;
  float sy = ts.w;
  float y1 = p.y * ct - p.z * st;
  float z1 = p.y * st + p.z * ct;
  return vec3(p.x * cy + z1 * sy, y1, -p.x * sy + z1 * cy);
}

vec3 poseVertex(int kind, vec3 p, float part, vec4 slice, vec4 A, vec4 B, vec4 C) {
  if (kind == 0) {
    // Telescope: foundation static, yoke yaw, dish pitch → yaw → pivot lift.
    float cy = A.x;
    float sy = A.y;
    float cp = A.z;
    float sp = A.w;
    if (part < 0.5) return p;
    if (part < 1.5) {
      return vec3(p.x * cy + p.z * sy, p.y, -p.x * sy + p.z * cy);
    }
    float y1 = p.y * cp - p.z * sp;
    float z1 = p.y * sp + p.z * cp;
    return vec3(p.x * cy + z1 * sy, y1 + C.x, -p.x * sy + z1 * cy);
  }
  if (kind == 1) {
    // Terrain: turntable yaw + lift, no tilt.
    vec3 q = vec3(p.x * A.x + p.z * A.y, p.y, -p.x * A.y + p.z * A.x);
    return vec3(q.x, q.y + A.z, q.z);
  }
  if (kind == 2) {
    // Identity: beacon pylons and frozen snapshot positions.
    return p;
  }
  if (kind == 3) {
    // Recorder: reel spin about Z + mount offset, then global tilt/yaw.
    vec2 cs = vec2(1.0, 0.0);
    vec3 ctr = vec3(0.0);
    if (part > 0.5 && part < 1.5) {
      cs = B.xy;
      ctr = vec3(C.x, C.y, C.z);
    } else if (part >= 1.5) {
      cs = B.zw;
      ctr = vec3(C.w, C.y, C.z);
    }
    float rx = p.x * cs.x - p.y * cs.y;
    float ry = p.x * cs.y + p.y * cs.x;
    return applyTiltYaw(vec3(rx, ry, p.z) + ctr, A);
  }
  if (kind == 4) {
    // Cassette: global tilt + sway yaw.
    return applyTiltYaw(p, A);
  }
  if (kind == 5) {
    // Calabi–Yau: 4D double rotation on the slice, Hanson projection, yaw/tilt.
    float a = slice.x;
    float b = slice.y;
    float c = slice.z;
    float d = slice.w;
    float na = a * B.x - c * B.y;
    float nc = a * B.y + c * B.x;
    float nb = b * B.x - d * B.y;
    float nd = b * B.y + d * B.x;
    a = na; c = nc; b = nb; d = nd;
    na = a * B.z - d * B.w;
    nd = a * B.w + d * B.z;
    nb = b * B.z - c * B.w;
    nc = b * B.w + c * B.z;
    a = na; c = nc; b = nb; d = nd;
    nb = b * C.x - d * C.y;
    nd = b * C.y + d * C.x;
    b = nb; d = nd;
    float X = a;
    float Y = c;
    float Z = C.z * b + C.w * d;
    float x1 = X * A.x + Z * A.y;
    float z1 = -X * A.y + Z * A.x;
    return vec3(x1, Y * A.z - z1 * A.w, Y * A.w + z1 * A.z);
  }
  if (kind == 6) {
    // Theodolite: tripod, alidade aim yaw, telescope nod, then global pose.
    float ca = B.x;
    float sa = B.y;
    float cn = B.z;
    float sn = B.w;
    vec3 q = p;
    if (part >= 0.5 && part < 1.5) {
      q = vec3(p.x + 0.0, p.y + C.x, p.z);
      q = vec3(q.x * ca + q.z * sa, q.y, -q.x * sa + q.z * ca);
    } else if (part >= 1.5) {
      float ny = p.y * cn - p.z * sn + C.y;
      float nz = p.y * sn + p.z * cn;
      float ax = p.x * ca + nz * sa;
      float az = -p.x * sa + nz * ca;
      q = vec3(ax, ny + C.x, az);
    }
    return applyTiltYaw(q, A);
  }
  return p;
}

vec2 slotBaseScreen(int slot, out float viewZ, out float localT) {
  vec4 fpp = slotFetch(slot, 0);
  vec4 tpp = slotFetch(slot, 1);
  vec4 morph = slotFetch(slot, 2);
  vec4 fsl = slotFetch(slot, 3);
  vec4 tsl = slotFetch(slot, 4);
  bool hasFrom = fpp.w > -0.5;
  bool hasTo = tpp.w > -0.5;
  vec3 worldFrom = vec3(0.0);
  vec3 worldTo = vec3(0.0);
  if (hasFrom) worldFrom = poseVertex(uKindFrom, fpp.xyz, fpp.w, fsl, uFromA, uFromB, uFromC);
  if (hasTo) worldTo = poseVertex(uKindTo, tpp.xyz, tpp.w, tsl, uToA, uToB, uToC);

  vec3 world;
  if (!hasFrom) {
    world = worldTo;
    localT = 1.0;
  } else if (!hasTo) {
    world = worldFrom;
    localT = 0.0;
  } else if (uProgress <= 0.0) {
    world = worldFrom;
    localT = 0.0;
  } else if (uProgress >= 1.0) {
    world = worldTo;
    localT = 1.0;
  } else {
    float local;
    float e;
    if (uSameTopology > 0.5) {
      local = uProgress;
      e = cubicInOut(uProgress);
    } else {
      float delay = morph.x * 0.42;
      local = clamp((uProgress - delay) / 0.58, 0.0, 1.0);
      e = cubicInOut(local);
    }
    world = mix(worldFrom, worldTo, e);
    if (uSameTopology < 0.5 && local > 0.0 && local < 1.0) {
      world += morph.yzw * (sin(3.141592653589793 * local) * 0.95);
    }
    localT = local;
  }

  vec3 rel = world - uCamPos;
  float cx = dot(rel, uCamRight);
  float cy = dot(rel, uCamUp);
  float cz = max(1.0, dot(rel, uCamFwd));
  float inv = uProjB.x / cz;
  viewZ = cz;
  return vec2(
    uProjA.x + (cx * inv - uProjA.z) * uProjB.y,
    uProjA.y + (-cy * inv - uProjA.w) * uProjB.y
  );
}

vec2 slotScreen(int slot, out float viewZ, out float localT) {
  vec2 p = slotBaseScreen(slot, viewZ, localT);
  if (uRepelOn > 0.5) {
    ivec2 cell = ivec2(slot % SLOT_TEX_W, slot / SLOT_TEX_W);
    p += texelFetch(uRepelData, cell, 0).xy;
  }
  return p;
}
`;

const MORPH_EDGE_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec2 aEdge;
${SLOT_GLSL}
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
  int a = int(aEdge.x + 0.5);
  int b = int(aEdge.y + 0.5);
  float za;
  float zb;
  float la;
  float lb;
  vec2 p1 = slotScreen(a, za, la);
  vec2 p2 = slotScreen(b, zb, lb);
  int id = gl_VertexID % 6;
  float u = (id == 0 || id == 2 || id == 3) ? 0.0 : 1.0;
  float v = (id == 0 || id == 1 || id == 4) ? 0.0 : 1.0;
  float norm = clamp(((za + zb) * 0.5 - uDepthNear) / uDepthSpan, 0.0, 1.0);
  float nearW = pow(1.0 - norm, uNearExp);
  float alpha = (uAlphaFar + nearW * uAlphaNear) * uLayerAlpha;
  float w = uWidthFar + nearW * uWidthNear;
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

const MORPH_POINT_VS = `#version 300 es
precision highp float;
${SLOT_GLSL}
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
  int k = gl_InstanceID;
  float vz;
  float lt;
  vec2 p = slotScreen(k, vz, lt);
  float norm = clamp((vz - uDepthNear) / uDepthSpan, 0.0, 1.0);
  float nearW = pow(1.0 - norm, 1.4);
  float size = (0.85 + nearW * 1.15) * uDotScale;
  float alpha = 0.065 + nearW * mix(0.38, 0.44, uIsDark);
  if (uMode > 0.5) {
    if (lt <= 0.015 || lt >= 0.985) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }
    size = uDustSize;
    alpha = uDustAlpha;
  }
  int id = gl_VertexID % 6;
  float u = (id == 0 || id == 2 || id == 3) ? 0.0 : 1.0;
  float v = (id == 0 || id == 1 || id == 4) ? 0.0 : 1.0;
  float pad = 0.75 / uDpr;
  float sqHalf = size * 0.5;
  float ext = sqHalf + pad;
  vec2 local = vec2(u * 2.0 * ext - ext, v * 2.0 * ext - ext);
  vLocal = local;
  vHalf = sqHalf;
  vAlpha = alpha;
  vec2 pos = p + local;
  gl_Position = vec4(pos.x / uViewport.x * 2.0 - 1.0, 1.0 - pos.y / uViewport.y * 2.0, 0.0, 1.0);
}`;

const REPEL_VS = `#version 300 es
precision highp float;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const REPEL_FS = `#version 300 es
precision highp float;
${SLOT_GLSL}
uniform highp sampler2D uRepelPrev;
uniform vec2 uPointer;
uniform float uHasPointer;
uniform float uDt;
out vec4 outColor;
float hash01(int n) {
  uint h = uint(n) ^ 0x9e3779b9u;
  h *= 0x85ebca6bu;
  h ^= h >> 13u;
  h *= 0xc2b2ae35u;
  h ^= h >> 16u;
  return float(h) / 4294967296.0;
}
void main() {
  int col = int(gl_FragCoord.x);
  int row = int(gl_FragCoord.y);
  int k = row * SLOT_TEX_W + col;
  if (k >= uSlotCount) {
    outColor = vec4(0.0);
    return;
  }
  float vz;
  float lt;
  vec2 base = slotBaseScreen(k, vz, lt);
  vec4 st = texelFetch(uRepelPrev, ivec2(col, row), 0);
  float x = st.x;
  float y = st.y;
  float vx = st.z;
  float vy = st.w;
  vec2 target = vec2(0.0);
  if (uHasPointer > 0.5) {
    vec2 d = base - uPointer;
    float distSq = dot(d, d);
    if (distSq < 22500.0) {
      float dist = sqrt(distSq);
      float falloff = 1.0 - dist / 150.0;
      float weight = falloff * falloff * (3.0 - 2.0 * falloff);
      float push = 26.0 * weight;
      if (dist > 0.0005) {
        target = d / dist * push;
      } else {
        float ray = hash01(k * 7 + 3) * 6.283185307179586;
        target = vec2(cos(ray), sin(ray)) * push;
      }
    }
  }
  if (uHasPointer > 0.5 || target.x != 0.0 || target.y != 0.0 || x != 0.0 || y != 0.0 || vx != 0.0 || vy != 0.0) {
    vx += (480.0 * (target.x - x) - 19.0 * vx) * uDt;
    vy += (480.0 * (target.y - y) - 19.0 * vy) * uDt;
    x += vx * uDt;
    y += vy * uDt;
    bool resting = target.x == 0.0 && target.y == 0.0 && abs(x) < 0.02 && abs(y) < 0.02 && abs(vx) < 0.06 && abs(vy) < 0.06;
    if (resting) {
      outColor = vec4(0.0);
      return;
    }
  } else {
    outColor = vec4(0.0);
    return;
  }
  outColor = vec4(x, y, vx, vy);
}`;

const SLOT_UNIFORM_NAMES = [
  'uSlotData',
  'uRepelData',
  'uSlotCount',
  'uKindFrom',
  'uKindTo',
  'uFromA',
  'uFromB',
  'uFromC',
  'uToA',
  'uToB',
  'uToC',
  'uProgress',
  'uSameTopology',
  'uCamPos',
  'uCamRight',
  'uCamUp',
  'uCamFwd',
  'uProjA',
  'uProjB',
  'uRepelOn',
] as const;

interface ProgramInfo {
  program: WebGLProgram;
  u: Record<string, WebGLUniformLocation | null>;
}

function linkProgramInfo(
  gl: WebGL2RenderingContext,
  vsSource: string,
  fsSource: string,
  extras: readonly string[],
): ProgramInfo {
  const program = linkProgram(gl, vsSource, fsSource);
  const u: Record<string, WebGLUniformLocation | null> = {};
  for (const name of SLOT_UNIFORM_NAMES) u[name] = gl.getUniformLocation(program, name);
  for (const name of extras) u[name] = gl.getUniformLocation(program, name);
  return { program, u };
}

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
      linkProgram(gl, MORPH_EDGE_VS, EDGE_FS),
      linkProgram(gl, MORPH_POINT_VS, POINT_FS),
      linkProgram(gl, REPEL_VS, REPEL_FS),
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

  // — Vertex-shader morph path —
  private morphEdge: ProgramInfo | null = null;
  private morphPoint: ProgramInfo | null = null;
  private repelPass: ProgramInfo | null = null;
  private gpuSupported = false;
  private readonly disableGpuMorph: boolean;
  private gpuSceneDirty = true;
  private gpuFrameActive = false;

  private gpuFromData: GpuModelData | null = null;
  private gpuToData: GpuModelData | null = null;

  private slotTex: WebGLTexture | null = null;
  private slotTexSlots = 0;

  private repelTex: [WebGLTexture | null, WebGLTexture | null] = [null, null];
  private repelFbo: [WebGLFramebuffer | null, WebGLFramebuffer | null] = [null, null];
  private repelRows = 0;
  private repelRead = 0;
  private gpuRepelOn = false;
  private gpuRepelDecay = 0;
  private gpuRepelPrevActive = false;

  private gpuSlotCount = 0;
  private gpuKindFrom: number = GPU_KIND.identity;
  private gpuKindTo: number = GPU_KIND.identity;
  private readonly gpuPoseFrom = new Float32Array(12);
  private readonly gpuPoseTo = new Float32Array(12);
  private gpuProgress = 0;
  private gpuSameTopology = 1;
  private gpuCam: CameraBasis = {
    x: 0,
    y: 0,
    z: 0,
    fx: 0,
    fy: 0,
    fz: 1,
    rx: 1,
    rz: 0,
    ux: 0,
    uy: 1,
    uz: 0,
  };
  private gpuFocal = 1;
  private gpuScale = 1;
  private gpuAnchorX = 0;
  private gpuAnchorY = 0;
  private gpuCenterX = 0;
  private gpuCenterY = 0;

  private edgeBuffers: { edges: Uint32Array; vbo: WebGLBuffer; count: number; lastUse: number }[] =
    [];
  private edgeUseTick = 0;

  private readonly handleLost = (event: Event): void => {
    event.preventDefault();
    this.contextLost = true;
  };

  private readonly handleRestored = (): void => {
    try {
      this.slotTex = null;
      this.slotTexSlots = 0;
      this.repelTex = [null, null];
      this.repelFbo = [null, null];
      this.repelRows = 0;
      this.repelRead = 0;
      this.gpuRepelOn = false;
      this.gpuRepelDecay = 0;
      this.gpuRepelPrevActive = false;
      this.gpuSceneDirty = true;
      this.edgeBuffers = [];
      this.gpuFromData = null;
      this.gpuToData = null;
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
    try {
      this.disableGpuMorph = new URLSearchParams(window.location.search).get('glmorph') === '0';
    } catch {
      this.disableGpuMorph = false;
    }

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

    this.morphEdge = null;
    this.morphPoint = null;
    this.repelPass = null;
    this.gpuSupported = false;
    if (!this.disableGpuMorph) {
      try {
        // Repulsion ping-pong state lives in RGBA32F render targets.
        if (gl.getExtension('EXT_color_buffer_float')) {
          this.morphEdge = linkProgramInfo(gl, MORPH_EDGE_VS, EDGE_FS, [
            'uViewport',
            'uDpr',
            'uDepthNear',
            'uDepthSpan',
            'uNearExp',
            'uAlphaFar',
            'uAlphaNear',
            'uWidthFar',
            'uWidthNear',
            'uLayerAlpha',
            'uColor',
          ]);
          this.morphPoint = linkProgramInfo(gl, MORPH_POINT_VS, POINT_FS, [
            'uViewport',
            'uDpr',
            'uDepthNear',
            'uDepthSpan',
            'uMode',
            'uDotScale',
            'uIsDark',
            'uDustAlpha',
            'uDustSize',
            'uColor',
          ]);
          this.repelPass = linkProgramInfo(gl, REPEL_VS, REPEL_FS, [
            'uRepelPrev',
            'uPointer',
            'uHasPointer',
            'uDt',
          ]);
          this.gpuSupported = true;
        }
      } catch (error) {
        console.warn('[stage] WebGL morph shaders unavailable, using CPU path:', error);
        this.gpuSupported = false;
        this.morphEdge = null;
        this.morphPoint = null;
        this.repelPass = null;
      }
    }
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

  protected override gpuMorphEnabled(): boolean {
    return this.gpuSupported && !this.contextLost && !this.disableGpuMorph;
  }

  override debugGpuInfo(): {
    renderer: 'canvas2d' | 'webgl2';
    gpuSupported: boolean;
    gpuMorphActive: boolean;
    gpuRepelActive: boolean;
    gpuDisabledByQuery: boolean;
  } {
    return {
      renderer: 'webgl2',
      gpuSupported: this.gpuSupported,
      gpuMorphActive: this.gpuFrameActive,
      gpuRepelActive: this.gpuRepelOn,
      gpuDisabledByQuery: this.disableGpuMorph,
    };
  }

  protected override onScenePrepared(): void {
    this.gpuSceneDirty = true;
  }

  protected override prepareGpuFrame(ctx: StageGpuFrame): boolean {
    this.gpuFrameActive = false;
    if (
      !this.gpuSupported ||
      this.contextLost ||
      !this.morphEdge ||
      !this.morphPoint ||
      !this.repelPass
    ) {
      return false;
    }
    if (!this.uploadSlotTexture(ctx)) return false;

    const N = ctx.slotCount;
    this.gpuSlotCount = N;
    this.gpuKindFrom = ctx.snapshot
      ? GPU_KIND.identity
      : (this.gpuFromData?.kind ?? GPU_KIND.identity);
    this.gpuKindTo = this.gpuToData?.kind ?? GPU_KIND.identity;
    this.packPose(this.gpuKindFrom, ctx.snapshot ? null : this.gpuFromData, ctx, this.gpuPoseFrom);
    this.packPose(this.gpuKindTo, this.gpuToData, ctx, this.gpuPoseTo);

    this.gpuProgress = ctx.progress;
    this.gpuSameTopology = ctx.sameTopology ? 1 : 0;
    this.gpuCam = ctx.cam;
    this.gpuFocal = ctx.focal;
    this.gpuScale = ctx.scale;
    this.gpuAnchorX = ctx.anchorX;
    this.gpuAnchorY = ctx.anchorY;
    this.gpuCenterX = ctx.centerX;
    this.gpuCenterY = ctx.centerY;

    const rows = Math.ceil(N / SLOT_TEX_W);
    if (!this.ensureRepelTextures(rows)) {
      this.gpuSupported = false;
      return false;
    }

    // Pointer repulsion spring runs in a tiny RGBA32F FBO pass. It stays alive
    // while the pointer is inside and for a short decay window after leaving
    // so vertices bounce back to rest; otherwise the shader ignores the texture.
    let active = false;
    let hasPointer = false;
    if (ctx.repel) {
      hasPointer = true;
      active = true;
      if (!this.gpuRepelPrevActive) this.clearRepelTargets();
      this.gpuRepelDecay = 1.5;
    } else if (this.gpuRepelDecay > 0) {
      this.gpuRepelDecay -= ctx.dt;
      active = this.gpuRepelDecay > 0;
    }

    if (active) {
      if (!this.runRepelPass(hasPointer ? ctx.repel : null, ctx.dt)) {
        this.gpuSupported = false;
        return false;
      }
      this.gpuRepelOn = true;
    } else {
      this.gpuRepelDecay = 0;
      this.gpuRepelOn = false;
    }
    this.gpuRepelPrevActive = active;
    this.gpuFrameActive = true;
    return true;
  }

  /** Pack one side's per-kind pose scalars into three vec4 uniforms. */
  private packPose(
    kind: number,
    data: GpuModelData | null,
    ctx: StageGpuFrame,
    out: Float32Array,
  ): void {
    const az = ctx.azimuth;
    const pitch = ctx.pitch;
    const angle = ctx.angle;
    const spin = ctx.spin;
    const d18 = 18 * DEG;
    let a0 = 0;
    let a1 = 0;
    let a2 = 0;
    let a3 = 0;
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    let b3 = 0;
    let c0 = 0;
    let c1 = 0;
    let c2 = 0;
    let c3 = 0;
    if (kind === GPU_KIND.telescope) {
      a0 = Math.cos(az);
      a1 = Math.sin(az);
      a2 = Math.cos(pitch);
      a3 = Math.sin(pitch);
      c0 = data?.consts[0] ?? this.telescope.pivotHeight;
    } else if (kind === GPU_KIND.terrain) {
      a0 = Math.cos(angle);
      a1 = Math.sin(angle);
      a2 = TERRAIN_LIFT;
    } else if (kind === GPU_KIND.recorder) {
      const tilt = -0.28 + pitch * 0.2;
      const yaw = -0.2 + Math.sin((az - d18) * 1.45) * 0.34;
      a0 = Math.cos(tilt);
      a1 = Math.sin(tilt);
      a2 = Math.cos(yaw);
      a3 = Math.sin(yaw);
      b0 = Math.cos(spin * 10.5);
      b1 = Math.sin(spin * 10.5);
      b2 = Math.cos(spin * 14);
      b3 = Math.sin(spin * 14);
      const k = data?.consts ?? [];
      const reelX = k[0] ?? 1.18;
      c0 = -reelX;
      c1 = k[1] ?? 0.72;
      c2 = k[2] ?? 0.325;
      c3 = reelX;
    } else if (kind === GPU_KIND.cassette) {
      const tilt = -0.34 + pitch * 0.22;
      const yaw = -0.24 + Math.sin((az - d18) * 1.6) * 0.36;
      a0 = Math.cos(tilt);
      a1 = Math.sin(tilt);
      a2 = Math.cos(yaw);
      a3 = Math.sin(yaw);
    } else if (kind === GPU_KIND.calabi) {
      const yaw = -0.22 + (az - d18);
      const tilt = -0.16 + pitch * 0.16;
      a0 = Math.cos(yaw);
      a1 = Math.sin(yaw);
      a2 = Math.cos(tilt);
      a3 = Math.sin(tilt);
      b0 = Math.cos(spin * 3);
      b1 = Math.sin(spin * 3);
      b2 = Math.cos(spin * 4.6);
      b3 = Math.sin(spin * 4.6);
      c0 = Math.cos(spin * 1.55);
      c1 = Math.sin(spin * 1.55);
      c2 = Math.SQRT1_2;
      c3 = Math.SQRT1_2;
    } else if (kind === GPU_KIND.theodolite) {
      const tilt = -0.1 + pitch * 0.1;
      const yaw = -0.16 + Math.sin((az - d18) * 1.5) * 0.3;
      const aim = Math.sin(spin * 2.2) * 0.42;
      const nod = 0.1 + Math.sin(spin * 1.55 + 0.6) * 0.16;
      a0 = Math.cos(tilt);
      a1 = Math.sin(tilt);
      a2 = Math.cos(yaw);
      a3 = Math.sin(yaw);
      b0 = Math.cos(aim);
      b1 = Math.sin(aim);
      b2 = Math.cos(nod);
      b3 = Math.sin(nod);
      const k = data?.consts ?? [];
      c0 = k[0] ?? 4.0;
      c1 = k[1] ?? 1.55;
    }
    out[0] = a0;
    out[1] = a1;
    out[2] = a2;
    out[3] = a3;
    out[4] = b0;
    out[5] = b1;
    out[6] = b2;
    out[7] = b3;
    out[8] = c0;
    out[9] = c1;
    out[10] = c2;
    out[11] = c3;
  }

  /** Build + upload the 5-row slot texture only when the scene pairing changes. */
  private uploadSlotTexture(ctx: StageGpuFrame): boolean {
    const N = ctx.slotCount;
    if (N < 1) return false;
    if (!this.gpuSceneDirty && this.slotTex && this.slotTexSlots === N) return true;

    let fromData: GpuModelData | null = null;
    if (!ctx.snapshot) {
      fromData = this.gpuModelData(ctx.from.model);
      if (!fromData) return false;
    }
    const toData = this.gpuModelData(ctx.to.model);
    if (!toData) return false;
    if (ctx.snapshot && (!ctx.frozenFromWorld || ctx.frozenFromWorld.length < N * 3)) return false;

    const gridRows = Math.ceil(N / SLOT_TEX_W);
    const rows = gridRows * SLOT_ROWS;
    const data = new Float32Array(SLOT_TEX_W * rows * 4);
    const fromPos = fromData?.positions ?? null;
    const fromParts = fromData?.parts ?? null;
    const fromSlice = fromData?.slice ?? null;
    const toPos = toData.positions;
    const toParts = toData.parts;
    const toSlice = toData.slice;
    const frozen = ctx.frozenFromWorld;

    for (let k = 0; k < N; k += 1) {
      const col = k % SLOT_TEX_W;
      const block = Math.floor(k / SLOT_TEX_W);
      const rowOffset = (row: number): number => ((block * SLOT_ROWS + row) * SLOT_TEX_W + col) * 4;

      const fi = ctx.snapshot ? -1 : ctx.slotToFrom[k]!;
      let o = rowOffset(0);
      if (ctx.snapshot && frozen) {
        const fo = k * 3;
        data[o] = frozen[fo]!;
        data[o + 1] = frozen[fo + 1]!;
        data[o + 2] = frozen[fo + 2]!;
        data[o + 3] = 0;
      } else if (fromData && fromPos && fi >= 0 && fi < fromData.count) {
        const fo = fi * 3;
        data[o] = fromPos[fo]!;
        data[o + 1] = fromPos[fo + 1]!;
        data[o + 2] = fromPos[fo + 2]!;
        data[o + 3] = fromParts ? fromParts[fi]! : 0;
      } else {
        data[o + 3] = -1;
      }

      const ti = ctx.slotToTo[k]!;
      o = rowOffset(1);
      if (ti >= 0 && ti < toData.count) {
        const to = ti * 3;
        data[o] = toPos[to]!;
        data[o + 1] = toPos[to + 1]!;
        data[o + 2] = toPos[to + 2]!;
        data[o + 3] = toParts ? toParts[ti]! : 0;
      } else {
        data[o + 3] = -1;
      }

      o = rowOffset(2);
      data[o] = ctx.stagger[k]!;
      const bo = k * 3;
      data[o + 1] = ctx.burstDir[bo]!;
      data[o + 2] = ctx.burstDir[bo + 1]!;
      data[o + 3] = ctx.burstDir[bo + 2]!;

      if (fromSlice && fi >= 0 && fi < fromData!.count) {
        o = rowOffset(3);
        const so = fi * 4;
        data[o] = fromSlice[so]!;
        data[o + 1] = fromSlice[so + 1]!;
        data[o + 2] = fromSlice[so + 2]!;
        data[o + 3] = fromSlice[so + 3]!;
      }
      if (toSlice && ti >= 0 && ti < toData.count) {
        o = rowOffset(4);
        const so = ti * 4;
        data[o] = toSlice[so]!;
        data[o + 1] = toSlice[so + 1]!;
        data[o + 2] = toSlice[so + 2]!;
        data[o + 3] = toSlice[so + 3]!;
      }
    }

    const gl = this.gl;
    if (!this.slotTex) this.slotTex = gl.createTexture();
    if (!this.slotTex) return false;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.slotTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, SLOT_TEX_W, rows, 0, gl.RGBA, gl.FLOAT, data);
    this.slotTexSlots = N;
    this.gpuFromData = fromData;
    this.gpuToData = toData;
    this.gpuSceneDirty = false;
    return true;
  }

  private ensureRepelTextures(rows: number): boolean {
    const gl = this.gl;
    if (
      this.repelRows === rows &&
      this.repelTex[0] &&
      this.repelTex[1] &&
      this.repelFbo[0] &&
      this.repelFbo[1]
    ) {
      return true;
    }
    this.repelTex = [gl.createTexture(), gl.createTexture()];
    this.repelFbo = [gl.createFramebuffer(), gl.createFramebuffer()];
    for (let i = 0; i < 2; i += 1) {
      const tex = this.repelTex[i];
      const fbo = this.repelFbo[i];
      if (!tex || !fbo) return false;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA32F,
        SLOT_TEX_W,
        rows,
        0,
        gl.RGBA,
        gl.FLOAT,
        null,
      );
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        return false;
      }
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.repelRows = rows;
    this.repelRead = 0;
    this.gpuRepelOn = false;
    this.gpuRepelDecay = 0;
    this.gpuRepelPrevActive = false;
    this.clearRepelTargets();
    return true;
  }

  private clearRepelTargets(): void {
    const gl = this.gl;
    const fbo0 = this.repelFbo[0];
    const fbo1 = this.repelFbo[1];
    if (!fbo0 || !fbo1 || this.repelRows < 1) return;
    gl.disable(gl.BLEND);
    gl.clearColor(0, 0, 0, 0);
    for (const fbo of [fbo0, fbo1]) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.viewport(0, 0, SLOT_TEX_W, this.repelRows);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  private runRepelPass(pointer: { x: number; y: number } | null, dt: number): boolean {
    const gl = this.gl;
    const info = this.repelPass;
    if (!info || !this.slotTex) return false;
    const prev = this.repelRead;
    const next = 1 - prev;
    const fbo = this.repelFbo[next];
    const prevTex = this.repelTex[prev];
    if (!fbo || !prevTex) return false;

    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.viewport(0, 0, SLOT_TEX_W, this.repelRows);
    gl.disable(gl.BLEND);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.useProgram(info.program);
    this.applyCommonUniforms(info);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.slotTex);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, prevTex);
    const uu = info.u;
    if (uu.uSlotData) gl.uniform1i(uu.uSlotData, 0);
    if (uu.uRepelPrev) gl.uniform1i(uu.uRepelPrev, 1);
    if (uu.uPointer) gl.uniform2f(uu.uPointer, pointer ? pointer.x : 0, pointer ? pointer.y : 0);
    if (uu.uHasPointer) gl.uniform1f(uu.uHasPointer, pointer ? 1 : 0);
    if (uu.uDt) gl.uniform1f(uu.uDt, clamp(dt, 1 / 240, 0.05));
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.repelRead = next;
    return true;
  }

  private applyCommonUniforms(info: ProgramInfo): void {
    const gl = this.gl;
    const uu = info.u;
    if (uu.uSlotData) gl.uniform1i(uu.uSlotData, 0);
    if (uu.uRepelData) gl.uniform1i(uu.uRepelData, 1);
    if (uu.uSlotCount) gl.uniform1i(uu.uSlotCount, this.gpuSlotCount);
    if (uu.uKindFrom) gl.uniform1i(uu.uKindFrom, this.gpuKindFrom);
    if (uu.uKindTo) gl.uniform1i(uu.uKindTo, this.gpuKindTo);
    const pf = this.gpuPoseFrom;
    const pt = this.gpuPoseTo;
    if (uu.uFromA) gl.uniform4f(uu.uFromA, pf[0]!, pf[1]!, pf[2]!, pf[3]!);
    if (uu.uFromB) gl.uniform4f(uu.uFromB, pf[4]!, pf[5]!, pf[6]!, pf[7]!);
    if (uu.uFromC) gl.uniform4f(uu.uFromC, pf[8]!, pf[9]!, pf[10]!, pf[11]!);
    if (uu.uToA) gl.uniform4f(uu.uToA, pt[0]!, pt[1]!, pt[2]!, pt[3]!);
    if (uu.uToB) gl.uniform4f(uu.uToB, pt[4]!, pt[5]!, pt[6]!, pt[7]!);
    if (uu.uToC) gl.uniform4f(uu.uToC, pt[8]!, pt[9]!, pt[10]!, pt[11]!);
    if (uu.uProgress) gl.uniform1f(uu.uProgress, this.gpuProgress);
    if (uu.uSameTopology) gl.uniform1f(uu.uSameTopology, this.gpuSameTopology);
    const cam = this.gpuCam;
    if (uu.uCamPos) gl.uniform3f(uu.uCamPos, cam.x, cam.y, cam.z);
    if (uu.uCamRight) gl.uniform3f(uu.uCamRight, cam.rx, 0, cam.rz);
    if (uu.uCamUp) gl.uniform3f(uu.uCamUp, cam.ux, cam.uy, cam.uz);
    if (uu.uCamFwd) gl.uniform3f(uu.uCamFwd, cam.fx, cam.fy, cam.fz);
    if (uu.uProjA) gl.uniform4f(uu.uProjA, this.gpuAnchorX, this.gpuAnchorY, this.gpuCenterX, this.gpuCenterY);
    if (uu.uProjB) gl.uniform2f(uu.uProjB, this.gpuFocal, this.gpuScale);
    if (uu.uRepelOn) gl.uniform1f(uu.uRepelOn, this.gpuRepelOn ? 1 : 0);
  }

  private bindGpuTextures(): void {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0);
    if (this.slotTex) gl.bindTexture(gl.TEXTURE_2D, this.slotTex);
    gl.activeTexture(gl.TEXTURE1);
    const repelTex = this.repelTex[this.repelRead];
    if (repelTex) gl.bindTexture(gl.TEXTURE_2D, repelTex);
  }

  private getEdgeBuffer(edges: Uint32Array): { vbo: WebGLBuffer; count: number } | null {
    const count = Math.floor(edges.length / 2);
    if (count < 1) return null;
    let entry = this.edgeBuffers.find((e) => e.edges === edges);
    if (!entry) {
      const gl = this.gl;
      while (this.edgeBuffers.length >= 8) {
        const old = this.edgeBuffers.shift()!;
        gl.deleteBuffer(old.vbo);
      }
      const vbo = gl.createBuffer();
      if (!vbo) return null;
      const floats = new Float32Array(count * 2);
      for (let i = 0; i < count * 2; i += 1) floats[i] = edges[i]!;
      gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
      gl.bufferData(gl.ARRAY_BUFFER, floats, gl.STATIC_DRAW);
      entry = { edges, vbo, count, lastUse: 0 };
      this.edgeBuffers.push(entry);
    }
    entry.lastUse = ++this.edgeUseTick;
    return entry;
  }

  private paintEdgesGpu(
    edges: Uint32Array,
    alpha: number,
    depthNear: number,
    depthSpan: number,
  ): void {
    const info = this.morphEdge;
    const entry = this.getEdgeBuffer(edges);
    if (!info || !entry) return;
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, entry.vbo);
    gl.enableVertexAttribArray(0);
    gl.disableVertexAttribArray(1);
    gl.disableVertexAttribArray(2);
    gl.disableVertexAttribArray(3);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 8, 0);
    gl.vertexAttribDivisor(0, 1);
    gl.useProgram(info.program);
    this.bindGpuTextures();
    this.applyCommonUniforms(info);
    const uu = info.u;
    if (uu.uViewport) gl.uniform2f(uu.uViewport, this.width, this.height);
    if (uu.uDpr) gl.uniform1f(uu.uDpr, this.dpr);
    if (uu.uColor) gl.uniform3f(uu.uColor, this.inkRGB[0], this.inkRGB[1], this.inkRGB[2]);
    if (uu.uDepthNear) gl.uniform1f(uu.uDepthNear, depthNear);
    if (uu.uDepthSpan) gl.uniform1f(uu.uDepthSpan, depthSpan);
    if (uu.uNearExp) gl.uniform1f(uu.uNearExp, 1.55);
    const dark = this.palette.isDark;
    if (uu.uAlphaFar) gl.uniform1f(uu.uAlphaFar, dark ? 0.075 : 0.06);
    if (uu.uAlphaNear) gl.uniform1f(uu.uAlphaNear, dark ? 0.56 : 0.62);
    if (uu.uWidthFar) gl.uniform1f(uu.uWidthFar, 0.62 * this.strokeScale);
    if (uu.uWidthNear) gl.uniform1f(uu.uWidthNear, 0.66 * this.strokeScale);
    if (uu.uLayerAlpha) gl.uniform1f(uu.uLayerAlpha, alpha);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, entry.count);
  }

  private paintPointsGpu(depthNear: number, depthSpan: number): void {
    const info = this.morphPoint;
    const N = this.gpuSlotCount;
    if (!info || N <= 0) return;
    const gl = this.gl;
    for (let i = 0; i < 4; i += 1) gl.disableVertexAttribArray(i);
    gl.useProgram(info.program);
    this.bindGpuTextures();
    this.applyCommonUniforms(info);
    const uu = info.u;
    if (uu.uViewport) gl.uniform2f(uu.uViewport, this.width, this.height);
    if (uu.uDpr) gl.uniform1f(uu.uDpr, this.dpr);
    if (uu.uDepthNear) gl.uniform1f(uu.uDepthNear, depthNear);
    if (uu.uDepthSpan) gl.uniform1f(uu.uDepthSpan, depthSpan);
    if (uu.uMode) gl.uniform1f(uu.uMode, 0);
    if (uu.uDotScale) gl.uniform1f(uu.uDotScale, this.dotScale());
    if (uu.uIsDark) gl.uniform1f(uu.uIsDark, this.palette.isDark ? 1 : 0);
    if (uu.uDustAlpha) gl.uniform1f(uu.uDustAlpha, 0);
    if (uu.uDustSize) gl.uniform1f(uu.uDustSize, 1.7);
    if (uu.uColor) gl.uniform3f(uu.uColor, this.inkRGB[0], this.inkRGB[1], this.inkRGB[2]);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, N);
  }

  private paintTransitGpu(progress: number): void {
    const info = this.morphPoint;
    const N = this.gpuSlotCount;
    if (!info || N <= 0) return;
    if (progress <= 0.001 || progress >= 0.999) return;
    const transit = Math.sin(Math.PI * progress);
    if (transit <= 0.01) return;
    const gl = this.gl;
    for (let i = 0; i < 4; i += 1) gl.disableVertexAttribArray(i);
    gl.useProgram(info.program);
    this.bindGpuTextures();
    this.applyCommonUniforms(info);
    const uu = info.u;
    if (uu.uViewport) gl.uniform2f(uu.uViewport, this.width, this.height);
    if (uu.uDpr) gl.uniform1f(uu.uDpr, this.dpr);
    if (uu.uDepthNear) gl.uniform1f(uu.uDepthNear, 0);
    if (uu.uDepthSpan) gl.uniform1f(uu.uDepthSpan, 1);
    if (uu.uMode) gl.uniform1f(uu.uMode, 1);
    if (uu.uDotScale) gl.uniform1f(uu.uDotScale, this.dotScale());
    if (uu.uIsDark) gl.uniform1f(uu.uIsDark, this.palette.isDark ? 1 : 0);
    if (uu.uDustAlpha) gl.uniform1f(uu.uDustAlpha, 0.55 * transit);
    if (uu.uDustSize) gl.uniform1f(uu.uDustSize, 1.7);
    if (uu.uColor) gl.uniform3f(uu.uColor, this.accentRGB[0], this.accentRGB[1], this.accentRGB[2]);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, N);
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

  /** Vertex dot size: follows the stroke weight and keeps the high-DPR trim. */
  private dotScale(): number {
    return this.strokeScale * (this.dpr > 1.5 ? 0.92 : 1);
  }

  protected override paintEdges(
    edges: Uint32Array,
    alpha: number,
    depthNear: number,
    depthSpan: number,
  ): void {
    if (this.contextLost) return;
    if (alpha <= 0.004 || edges.length === 0) return;
    if (this.gpuFrameActive) {
      this.paintEdgesGpu(edges, alpha, depthNear, depthSpan);
      return;
    }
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
    gl.uniform1f(uni.uWidthFar, style.widthFar * this.strokeScale);
    gl.uniform1f(uni.uWidthNear, style.widthNear * this.strokeScale);
    gl.uniform1f(uni.uLayerAlpha, style.layerAlpha);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, count);
  }

  protected override paintPoints(depthNear: number, depthSpan: number): void {
    if (this.contextLost) return;
    if (this.gpuFrameActive) {
      this.paintPointsGpu(depthNear, depthSpan);
      return;
    }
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
    if (this.gpuFrameActive) {
      this.paintTransitGpu(progress);
      return;
    }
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
    gl.uniform1f(uni.uDotScale, this.dotScale());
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
