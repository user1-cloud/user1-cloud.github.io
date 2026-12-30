/**
 * Open-reel tape recorder — triangulated 3D wireframe for the recent-records page.
 *
 * Split into three rigid parts so the transport can move independently:
 *   deck      → chassis, raised control panel, VU meters, counter, keys, knobs,
 *               guide rollers, head cover, handle and tape ribbon
 *   leftReel  → larger supply reel (local origin = spindle axis)
 *   rightReel → smaller take-up reel (local origin = spindle axis)
 *
 * Every surface is real `MeshData` triangles, matching the telescope, cassette
 * and terrain meshes.
 */

import type { MeshData } from '../telescope/mesh';

export interface RecorderModel {
  deck: MeshData;
  leftReel: MeshData;
  rightReel: MeshData;
  vertexCount: number;
  triangleCount: number;
}

const TAU = Math.PI * 2;
const DEG = Math.PI / 180;
const DECK_W = 4.6;
const DECK_H = 3.8;
const DECK_C = 0.24;
const DECK_T = 0.5;
const FRONT_Z = DECK_T / 2;
const BACK_Z = -DECK_T / 2;
/** Reel mount constants, also consumed by the WebGL2 pose packing. */
export const REEL_X = 1.18;
export const REEL_Y = 0.72;
const REEL_R = 1.02;
export const REEL_MOUNT_Z = FRONT_Z + 0.075;
const TAPE_Z = FRONT_Z + 0.105;
const PANEL_CY = -1.24;
const PANEL_W = 4.24;
const PANEL_H = 0.94;
const PANEL_TOP_Z = FRONT_Z + 0.055;

class MeshBuilder {
  private readonly coords: number[] = [];
  private readonly indices: number[] = [];
  private quadParity = 0;

  get vertexCount(): number {
    return this.coords.length / 3;
  }

  vertex(x: number, y: number, z: number): number {
    const index = this.coords.length / 3;
    this.coords.push(x, y, z);
    return index;
  }

  coordsOf(index: number): readonly [number, number, number] {
    const o = index * 3;
    return [this.coords[o]!, this.coords[o + 1]!, this.coords[o + 2]!];
  }

  tri(a: number, b: number, c: number): void {
    if (a === b || b === c || a === c) return;
    const pa = this.coordsOf(a);
    const pb = this.coordsOf(b);
    const pc = this.coordsOf(c);
    const ux = pb[0] - pa[0];
    const uy = pb[1] - pa[1];
    const uz = pb[2] - pa[2];
    const vx = pc[0] - pa[0];
    const vy = pc[1] - pa[1];
    const vz = pc[2] - pa[2];
    const cx = uy * vz - uz * vy;
    const cy = uz * vx - ux * vz;
    const cz = ux * vy - uy * vx;
    if (Math.hypot(cx, cy, cz) < 1e-7) return;
    this.indices.push(a, b, c);
  }

  quad(a: number, b: number, c: number, d: number, alternate = false): void {
    const flip = alternate && (this.quadParity++ & 1) === 1;
    if (flip) {
      this.tri(a, b, d);
      this.tri(b, c, d);
    } else {
      this.tri(a, b, c);
      this.tri(a, c, d);
    }
  }

  build(): MeshData {
    return {
      positions: new Float32Array(this.coords),
      triangles: new Uint32Array(this.indices),
    };
  }
}

type Pt2 = readonly [number, number];

function chamferPoints(width: number, height: number, chamfer: number): Pt2[] {
  const hw = width / 2;
  const hh = height / 2;
  const c = Math.min(chamfer, hw, hh);
  return [
    [-hw, -hh + c],
    [-hw + c, -hh],
    [hw - c, -hh],
    [hw, -hh + c],
    [hw, hh - c],
    [hw - c, hh],
    [-hw + c, hh],
    [-hw, hh - c],
  ];
}

function samplePoints(
  b: MeshBuilder,
  points: readonly Pt2[],
  z: number,
  segments: number,
  cx = 0,
  cy = 0,
): number[] {
  const ids: number[] = [];
  for (let e = 0; e < points.length; e += 1) {
    const [x1, y1] = points[e]!;
    const [x2, y2] = points[(e + 1) % points.length]!;
    for (let s = 0; s < segments; s += 1) {
      const t = s / segments;
      ids.push(b.vertex(cx + x1 + (x2 - x1) * t, cy + y1 + (y2 - y1) * t, z));
    }
  }
  return ids;
}

function sampleLoop(
  b: MeshBuilder,
  width: number,
  height: number,
  chamfer: number,
  z: number,
  cx: number,
  cy: number,
  segments: number,
): number[] {
  return samplePoints(b, chamferPoints(width, height, chamfer), z, segments, cx, cy);
}

function sampleCircle(
  b: MeshBuilder,
  cx: number,
  cy: number,
  radius: number,
  z: number,
  segments: number,
  phase = 0,
): number[] {
  const ids: number[] = [];
  for (let i = 0; i < segments; i += 1) {
    const angle = phase + (i / segments) * TAU;
    ids.push(b.vertex(cx + Math.cos(angle) * radius, cy + Math.sin(angle) * radius, z));
  }
  return ids;
}

function connectLoops(b: MeshBuilder, a: number[], c: number[], alternate = true): void {
  const n = a.length;
  for (let i = 0; i < n; i += 1) {
    const j = (i + 1) % n;
    b.quad(a[i]!, a[j]!, c[j]!, c[i]!, alternate);
  }
}

/** Triangulated chamfered shell face with a structured grid centre. */
function addChamferGridFace(
  b: MeshBuilder,
  width: number,
  height: number,
  chamfer: number,
  z: number,
  nx: number,
  ny: number,
): number[] {
  const hw = width / 2 - chamfer;
  const hh = height / 2 - chamfer;
  const grid: number[][] = [];
  for (let r = 0; r <= ny; r += 1) {
    const row: number[] = [];
    const y = -hh + (2 * hh * r) / ny;
    for (let c = 0; c <= nx; c += 1) {
      row.push(b.vertex(-hw + (2 * hw * c) / nx, y, z));
    }
    grid.push(row);
  }
  for (let r = 0; r < ny; r += 1) {
    for (let c = 0; c < nx; c += 1) {
      b.quad(grid[r]![c]!, grid[r]![c + 1]!, grid[r + 1]![c + 1]!, grid[r + 1]![c]!, true);
    }
  }

  const bottom: number[] = [];
  const top: number[] = [];
  for (let c = 0; c <= nx; c += 1) {
    const x = -hw + (2 * hw * c) / nx;
    bottom.push(b.vertex(x, -height / 2, z));
    top.push(b.vertex(x, height / 2, z));
  }
  const left: number[] = [];
  const right: number[] = [];
  for (let r = 0; r <= ny; r += 1) {
    const y = -hh + (2 * hh * r) / ny;
    left.push(b.vertex(-width / 2, y, z));
    right.push(b.vertex(width / 2, y, z));
  }
  for (let c = 0; c < nx; c += 1) {
    b.quad(grid[0]![c]!, grid[0]![c + 1]!, bottom[c + 1]!, bottom[c]!, true);
    b.quad(grid[ny]![c]!, grid[ny]![c + 1]!, top[c + 1]!, top[c]!, true);
  }
  for (let r = 0; r < ny; r += 1) {
    b.quad(grid[r]![0]!, grid[r + 1]![0]!, left[r + 1]!, left[r]!, true);
    b.quad(grid[r]![nx]!, grid[r + 1]![nx]!, right[r + 1]!, right[r]!, true);
  }
  b.tri(bottom[0]!, left[0]!, grid[0]![0]!);
  b.tri(bottom[nx]!, right[0]!, grid[0]![nx]!);
  b.tri(top[0]!, left[ny]!, grid[ny]![0]!);
  b.tri(top[nx]!, right[ny]!, grid[ny]![nx]!);
  return [...bottom, ...right, ...top.slice().reverse(), ...left.slice().reverse()];
}

function scaleLoop(b: MeshBuilder, loop: readonly number[], scale: number, z: number): number[] {
  return loop.map((id) => {
    const [x, y] = b.coordsOf(id);
    return b.vertex(x * scale, y * scale, z);
  });
}

/** Flat triangulated plate with side walls. */
function addGridPlate(
  b: MeshBuilder,
  cx: number,
  cy: number,
  width: number,
  height: number,
  zBase: number,
  zTop: number,
  nx: number,
  ny: number,
): void {
  const grid: number[][] = [];
  for (let r = 0; r <= ny; r += 1) {
    const row: number[] = [];
    const y = cy - height / 2 + (height * r) / ny;
    for (let c = 0; c <= nx; c += 1) {
      row.push(b.vertex(cx - width / 2 + (width * c) / nx, y, zTop));
    }
    grid.push(row);
  }
  for (let r = 0; r < ny; r += 1) {
    for (let c = 0; c < nx; c += 1) {
      b.quad(grid[r]![c]!, grid[r]![c + 1]!, grid[r + 1]![c + 1]!, grid[r + 1]![c]!, true);
    }
  }
  const bottom = Array.from({ length: nx + 1 }, (_, c) =>
    b.vertex(cx - width / 2 + (width * c) / nx, cy - height / 2, zBase),
  );
  const top = Array.from({ length: nx + 1 }, (_, c) =>
    b.vertex(cx - width / 2 + (width * c) / nx, cy + height / 2, zBase),
  );
  const left = Array.from({ length: ny + 1 }, (_, r) =>
    b.vertex(cx - width / 2, cy - height / 2 + (height * r) / ny, zBase),
  );
  const right = Array.from({ length: ny + 1 }, (_, r) =>
    b.vertex(cx + width / 2, cy - height / 2 + (height * r) / ny, zBase),
  );
  for (let c = 0; c < nx; c += 1) {
    b.quad(grid[0]![c]!, grid[0]![c + 1]!, bottom[c + 1]!, bottom[c]!, true);
    b.quad(grid[ny]![c]!, grid[ny]![c + 1]!, top[c + 1]!, top[c]!, true);
  }
  for (let r = 0; r < ny; r += 1) {
    b.quad(grid[r]![0]!, grid[r + 1]![0]!, left[r + 1]!, left[r]!, true);
    b.quad(grid[r]![nx]!, grid[r + 1]![nx]!, right[r + 1]!, right[r]!, true);
  }
}

function addChamferPrism(
  b: MeshBuilder,
  cx: number,
  cy: number,
  width: number,
  height: number,
  chamfer: number,
  zBase: number,
  zTop: number,
  capStart: boolean,
  capEnd: boolean,
  segments = 2,
): void {
  const base = sampleLoop(b, width, height, chamfer, zBase, cx, cy, segments);
  const top = sampleLoop(b, width, height, chamfer, zTop, cx, cy, segments);
  connectLoops(b, base, top, true);
  const n = base.length;
  if (capStart) {
    const c = b.vertex(cx, cy, zBase);
    for (let i = 0; i < n; i += 1) b.tri(base[i]!, base[(i + 1) % n]!, c);
  }
  if (capEnd) {
    const c = b.vertex(cx, cy, zTop);
    for (let i = 0; i < n; i += 1) b.tri(top[i]!, top[(i + 1) % n]!, c);
  }
}

function addChamferFrame(
  b: MeshBuilder,
  cx: number,
  cy: number,
  outerW: number,
  outerH: number,
  outerC: number,
  innerW: number,
  innerH: number,
  innerC: number,
  zBase: number,
  zTop: number,
  segments = 2,
): void {
  const outerBase = sampleLoop(b, outerW, outerH, outerC, zBase, cx, cy, segments);
  const outerTop = sampleLoop(b, outerW, outerH, outerC, zTop, cx, cy, segments);
  const innerBase = sampleLoop(b, innerW, innerH, innerC, zBase, cx, cy, segments);
  const innerTop = sampleLoop(b, innerW, innerH, innerC, zTop, cx, cy, segments);
  connectLoops(b, outerTop, innerTop, true);
  connectLoops(b, outerBase, outerTop, true);
  connectLoops(b, innerBase, innerTop, true);
}

function addCylinder(
  b: MeshBuilder,
  cx: number,
  cy: number,
  radius: number,
  z0: number,
  z1: number,
  segments: number,
): void {
  const base = sampleCircle(b, cx, cy, radius, z0, segments);
  const top = sampleCircle(b, cx, cy, radius, z1, segments);
  connectLoops(b, base, top, true);
  const c0 = b.vertex(cx, cy, z0);
  const c1 = b.vertex(cx, cy, z1);
  for (let i = 0; i < segments; i += 1) {
    const j = (i + 1) % segments;
    b.tri(base[i]!, base[j]!, c0);
    b.tri(top[i]!, top[j]!, c1);
  }
}

/** Axis-aligned triangulated box. */
function addBox(
  b: MeshBuilder,
  cx: number,
  cy: number,
  cz: number,
  sx: number,
  sy: number,
  sz: number,
): void {
  const hx = sx / 2;
  const hy = sy / 2;
  const hz = sz / 2;
  const v = [
    b.vertex(cx - hx, cy - hy, cz - hz),
    b.vertex(cx + hx, cy - hy, cz - hz),
    b.vertex(cx + hx, cy + hy, cz - hz),
    b.vertex(cx - hx, cy + hy, cz - hz),
    b.vertex(cx - hx, cy - hy, cz + hz),
    b.vertex(cx + hx, cy - hy, cz + hz),
    b.vertex(cx + hx, cy + hy, cz + hz),
    b.vertex(cx - hx, cy + hy, cz + hz),
  ];
  const faces: readonly (readonly [number, number, number, number])[] = [
    [0, 3, 2, 1],
    [4, 5, 6, 7],
    [0, 1, 5, 4],
    [2, 3, 7, 6],
    [1, 2, 6, 5],
    [3, 0, 4, 7],
  ];
  for (const [a, c, d, e] of faces) b.quad(v[a]!, v[c]!, v[d]!, v[e]!, true);
}

/** Triangulated beam between two XY points at depth zCenter. */
function addBeamBetween(
  b: MeshBuilder,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  zCenter: number,
  width: number,
  thickness: number,
): void {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len;
  const uy = dy / len;
  const px = -uy;
  const py = ux;
  const hw = width / 2;
  const hz = thickness / 2;
  const ring = (x: number, y: number): number[] => [
    b.vertex(x + px * hw, y + py * hw, zCenter - hz),
    b.vertex(x - px * hw, y - py * hw, zCenter - hz),
    b.vertex(x - px * hw, y - py * hw, zCenter + hz),
    b.vertex(x + px * hw, y + py * hw, zCenter + hz),
  ];
  const a = ring(x1, y1);
  const c = ring(x2, y2);
  for (let side = 0; side < 4; side += 1) {
    const next = (side + 1) % 4;
    b.quad(a[side]!, a[next]!, c[next]!, c[side]!, true);
  }
  b.quad(a[0]!, a[1]!, a[2]!, a[3]!, true);
  b.quad(c[0]!, c[1]!, c[2]!, c[3]!, true);
}

function addRadialBox(
  b: MeshBuilder,
  angle: number,
  r0: number,
  r1: number,
  width: number,
  zCenter: number,
  thickness: number,
): void {
  const ux = Math.cos(angle);
  const uy = Math.sin(angle);
  const tx = -uy;
  const ty = ux;
  const hw = width / 2;
  const hz = thickness / 2;
  const ringAt = (radius: number): number[] => {
    const px = ux * radius;
    const py = uy * radius;
    return [
      b.vertex(px + tx * hw, py + ty * hw, zCenter - hz),
      b.vertex(px - tx * hw, py - ty * hw, zCenter - hz),
      b.vertex(px - tx * hw, py - ty * hw, zCenter + hz),
      b.vertex(px + tx * hw, py + ty * hw, zCenter + hz),
    ];
  };
  const a = ringAt(r0);
  const c = ringAt(r1);
  for (let side = 0; side < 4; side += 1) {
    const next = (side + 1) % 4;
    b.quad(a[side]!, a[next]!, c[next]!, c[side]!, true);
  }
  b.quad(a[0]!, a[1]!, a[2]!, a[3]!, true);
  b.quad(c[0]!, c[1]!, c[2]!, c[3]!, true);
}

/** One open reel in local spindle coordinates (XY plane centred at 0,0). */
function buildReel(packRadius: number): MeshData {
  const b = new MeshBuilder();
  const segments = 32;
  const flangeZ = 0.045;
  const flangeRadii = [REEL_R, 0.92, REEL_R - 0.2];

  const rimFront = flangeRadii.map((r) => sampleCircle(b, 0, 0, r, flangeZ, segments));
  const rimBack = flangeRadii.map((r) => sampleCircle(b, 0, 0, r, -flangeZ, segments));
  for (let i = 0; i < flangeRadii.length - 1; i += 1) {
    connectLoops(b, rimFront[i]!, rimFront[i + 1]!, true);
    connectLoops(b, rimBack[i]!, rimBack[i + 1]!, true);
  }
  connectLoops(b, rimFront[0]!, rimBack[0]!, true);
  connectLoops(
    b,
    rimFront[flangeRadii.length - 1]!,
    rimBack[flangeRadii.length - 1]!,
    true,
  );

  const hubSegments = 20;
  const hubRadii = [0.4, 0.32, 0.23, 0.13];
  const hubFront = hubRadii.map((r) => sampleCircle(b, 0, 0, r, flangeZ, hubSegments));
  const hubBack = hubRadii.map((r) => sampleCircle(b, 0, 0, r, -flangeZ, hubSegments));
  for (let i = 0; i < hubRadii.length - 1; i += 1) {
    connectLoops(b, hubFront[i]!, hubFront[i + 1]!, true);
    connectLoops(b, hubBack[i]!, hubBack[i + 1]!, true);
  }
  connectLoops(b, hubFront[0]!, hubBack[0]!, true);
  connectLoops(b, hubFront[hubRadii.length - 1]!, hubBack[hubRadii.length - 1]!, true);

  // Three spokes per flange face, characteristic of open-reel tape.
  for (let k = 0; k < 3; k += 1) {
    const angle = Math.PI / 2 + (k / 3) * TAU;
    addRadialBox(b, angle, 0.36, REEL_R - 0.17, 0.12, 0, 0.072);
  }

  // Tape pack: concentric triangulated annuli + outer cylinder wall.
  const packRadii = [
    packRadius,
    packRadius * 0.82,
    packRadius * 0.64,
    0.4,
  ];
  const packZ = 0.022;
  const packRings = packRadii.map((r) => sampleCircle(b, 0, 0, r, packZ, 28));
  for (let i = 0; i < packRadii.length - 1; i += 1) {
    connectLoops(b, packRings[i]!, packRings[i + 1]!, true);
  }
  const packBack = sampleCircle(b, 0, 0, packRadius, -0.035, 28);
  connectLoops(b, packRings[0]!, packBack, true);

  // Hub cap / spindle boss in front of the flange.
  addCylinder(b, 0, 0, 0.11, flangeZ, flangeZ + 0.035, 12);
  return b.build();
}

function addVumeter(b: MeshBuilder, cx: number, cy: number): void {
  const zBase = PANEL_TOP_Z;
  const zTop = zBase + 0.052;
  addChamferFrame(b, cx, cy, 0.94, 0.46, 0.07, 0.8, 0.32, 0.04, zBase, zTop, 2);
  addGridPlate(b, cx, cy, 0.77, 0.29, zBase + 0.006, zBase + 0.025, 4, 2);
  const needleZ = zBase + 0.04;
  addBeamBetween(
    b,
    cx - 0.03,
    cy - 0.115,
    cx + 0.2,
    cy + 0.1,
    needleZ,
    0.018,
    0.014,
  );
}

function addTapePath(b: MeshBuilder): void {
  const path: readonly Pt2[] = [
    [-0.724, -0.01],
    [-0.78, -0.26],
    [-0.42, -0.42],
    [0, -0.47],
    [0.42, -0.42],
    [0.78, -0.26],
    [0.851, 0.194],
  ];
  for (let i = 0; i < path.length - 1; i += 1) {
    const [x1, y1] = path[i]!;
    const [x2, y2] = path[i + 1]!;
    addBeamBetween(b, x1, y1, x2, y2, TAPE_Z, 0.042, 0.022);
  }
}

function buildDeck(): MeshData {
  const b = new MeshBuilder();
  const nx = 12;
  const ny = 10;
  const frontOuter = addChamferGridFace(b, DECK_W, DECK_H, DECK_C, FRONT_Z, nx, ny);
  const backOuter = addChamferGridFace(b, DECK_W, DECK_H, DECK_C, BACK_Z, nx, ny);
  const midOuter = scaleLoop(b, frontOuter, 0.994, 0);
  connectLoops(b, frontOuter, midOuter, true);
  connectLoops(b, midOuter, backOuter, true);

  // Raised lower control panel.
  addGridPlate(b, 0, PANEL_CY, PANEL_W, PANEL_H, FRONT_Z, PANEL_TOP_Z, 10, 2);

  // Two VU meters and the centre tape counter.
  addVumeter(b, -1.08, -1.01);
  addVumeter(b, 1.08, -1.01);
  addChamferFrame(b, 0, -1.01, 0.64, 0.35, 0.05, 0.5, 0.22, 0.03, PANEL_TOP_Z, PANEL_TOP_Z + 0.05, 2);
  addGridPlate(b, 0, -1.01, 0.47, 0.19, PANEL_TOP_Z + 0.006, PANEL_TOP_Z + 0.024, 3, 1);
  addBeamBetween(b, -0.08, -1.08, -0.08, -0.94, PANEL_TOP_Z + 0.036, 0.014, 0.012);
  addBeamBetween(b, 0.08, -1.08, 0.08, -0.94, PANEL_TOP_Z + 0.036, 0.014, 0.012);

  // Piano-key transport row.
  const keyXs = [-0.75, -0.45, -0.15, 0.15, 0.45, 0.75];
  for (const x of keyXs) {
    addChamferPrism(
      b,
      x,
      -1.47,
      0.21,
      0.16,
      0.03,
      PANEL_TOP_Z,
      PANEL_TOP_Z + 0.07,
      false,
      true,
      1,
    );
  }

  // Side knobs (stepped cylinders + indicator ticks).
  for (const x of [-1.82, 1.82]) {
    for (const y of [-1.02, -1.42]) {
      addCylinder(b, x, y, 0.135, PANEL_TOP_Z, PANEL_TOP_Z + 0.065, 12);
      addCylinder(b, x, y, 0.09, PANEL_TOP_Z + 0.065, PANEL_TOP_Z + 0.12, 10);
      addBeamBetween(
        b,
        x,
        y,
        x + 0.06,
        y + 0.06,
        PANEL_TOP_Z + 0.128,
        0.018,
        0.012,
      );
    }
  }

  // Tape head cover + guide rollers + capstans.
  addChamferPrism(b, 0, -0.5, 0.78, 0.24, 0.055, FRONT_Z, FRONT_Z + 0.075, false, true, 2);
  for (const x of [-0.78, 0.78]) {
    addCylinder(b, x, -0.26, 0.11, FRONT_Z, FRONT_Z + 0.115, 14);
    addCylinder(b, x, -0.26, 0.055, FRONT_Z + 0.115, FRONT_Z + 0.14, 10);
  }
  for (const x of [-0.42, 0.42]) {
    addCylinder(b, x, -0.35, 0.06, FRONT_Z, FRONT_Z + 0.095, 10);
  }

  // Reel mounting collars on the deck (behind each rotating reel).
  for (const x of [-REEL_X, REEL_X]) {
    addCylinder(b, x, REEL_Y, 0.16, FRONT_Z, FRONT_Z + 0.045, 16);
  }

  // Top carry handle: two posts + a rounded rectangular grip.
  for (const x of [-1.32, 1.32]) {
    addBox(b, x, 1.99, 0.02, 0.16, 0.25, 0.2);
  }
  addBox(b, 0, 2.105, 0.02, 2.8, 0.13, 0.22);

  addTapePath(b);
  return b.build();
}

export function buildRecorder(): RecorderModel {
  const deck = buildDeck();
  // Supply reel (left) is fuller; take-up reel (right) is smaller.
  const leftReel = buildReel(0.86);
  const rightReel = buildReel(0.64);
  const vertexCount =
    deck.positions.length / 3 + leftReel.positions.length / 3 + rightReel.positions.length / 3;
  const triangleCount =
    deck.triangles.length / 3 + leftReel.triangles.length / 3 + rightReel.triangles.length / 3;
  return { deck, leftReel, rightReel, vertexCount, triangleCount };
}

function transformGlobal(
  x: number,
  y: number,
  z: number,
  ct: number,
  st: number,
  cy: number,
  sy: number,
): readonly [number, number, number] {
  const y1 = y * ct - z * st;
  const z1 = y * st + z * ct;
  return [x * cy + z1 * sy, y1, -x * sy + z1 * cy];
}

function writePart(
  src: Float32Array,
  out: Float32Array,
  outOffset: number,
  ct: number,
  st: number,
  cy: number,
  sy: number,
  spin = 0,
  centerX = 0,
  centerY = 0,
  centerZ = 0,
): number {
  const cs = Math.cos(spin);
  const sn = Math.sin(spin);
  for (let i = 0; i < src.length; i += 3) {
    let x = src[i]!;
    let y = src[i + 1]!;
    const z = src[i + 2]!;
    if (spin !== 0) {
      const rx = x * cs - y * sn;
      const ry = x * sn + y * cs;
      x = rx;
      y = ry;
    }
    const [wx, wy, wz] = transformGlobal(
      x + centerX,
      y + centerY,
      z + centerZ,
      ct,
      st,
      cy,
      sy,
    );
    const o = outOffset + i;
    out[o] = wx;
    out[o + 1] = wy;
    out[o + 2] = wz;
  }
  return outOffset + src.length;
}

/**
 * Apply deck tilt + gentle front 3/4 sway, and spin the two reels at slightly
 * different angular speeds (fuller supply reel turns slower than take-up).
 */
export function writeRecorderWorld(
  model: RecorderModel,
  azimuth: number,
  pitch: number,
  angle: number,
  out: Float32Array,
): void {
  const tilt = -0.28 + pitch * 0.2;
  const ct = Math.cos(tilt);
  const st = Math.sin(tilt);
  const yaw = -0.2 + Math.sin((azimuth - 18 * DEG) * 1.45) * 0.34;
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);

  let offset = writePart(model.deck.positions, out, 0, ct, st, cy, sy);
  offset = writePart(
    model.leftReel.positions,
    out,
    offset,
    ct,
    st,
    cy,
    sy,
    angle * 10.5,
    -REEL_X,
    REEL_Y,
    REEL_MOUNT_Z,
  );
  writePart(
    model.rightReel.positions,
    out,
    offset,
    ct,
    st,
    cy,
    sy,
    angle * 14,
    REEL_X,
    REEL_Y,
    REEL_MOUNT_Z,
  );
}