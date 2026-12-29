/**
 * Wireframe compact cassette — archive-page counterpart to the radio telescope.
 *
 * Real triangulated geometry: every visible line/point comes from a `MeshData`
 * triangle mesh (shell plates, label, window frame, reels, hub, spokes, screws,
 * capstan rims and head notch), the same way the telescope and terrain meshes
 * are rendered and morphed.
 */

import type { MeshData } from '../telescope/mesh';

export interface CassetteModel {
  mesh: MeshData;
  vertexCount: number;
  triangleCount: number;
}

const TAU = Math.PI * 2;
type Pt2 = readonly [number, number];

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

/** Triangle strip between two equal-length closed loops. */
function connectLoops(b: MeshBuilder, a: number[], c: number[], alternate = true): void {
  const n = a.length;
  for (let i = 0; i < n; i += 1) {
    const j = (i + 1) % n;
    b.quad(a[i]!, a[j]!, c[j]!, c[i]!, alternate);
  }
}

/**
 * Front/back shell plate: a structured triangulated grid in the middle, with
 * triangulated border strips and corner facets meeting the chamfered outline.
 */
function addChamferGridFace(
  b: MeshBuilder,
  width: number,
  height: number,
  chamfer: number,
  z: number,
  cx: number,
  cy: number,
  nx: number,
  ny: number,
): number[] {
  const hw = width / 2 - chamfer;
  const hh = height / 2 - chamfer;
  const grid: number[][] = [];
  for (let r = 0; r <= ny; r += 1) {
    const row: number[] = [];
    const y = cy - hh + (2 * hh * r) / ny;
    for (let c = 0; c <= nx; c += 1) {
      const x = cx - hw + (2 * hw * c) / nx;
      row.push(b.vertex(x, y, z));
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
    const x = cx - hw + (2 * hw * c) / nx;
    bottom.push(b.vertex(x, cy - height / 2, z));
    top.push(b.vertex(x, cy + height / 2, z));
  }
  const left: number[] = [];
  const right: number[] = [];
  for (let r = 0; r <= ny; r += 1) {
    const y = cy - hh + (2 * hh * r) / ny;
    left.push(b.vertex(cx - width / 2, y, z));
    right.push(b.vertex(cx + width / 2, y, z));
  }

  for (let c = 0; c < nx; c += 1) {
    b.quad(grid[0]![c]!, grid[0]![c + 1]!, bottom[c + 1]!, bottom[c]!, true);
    b.quad(grid[ny]![c]!, grid[ny]![c + 1]!, top[c + 1]!, top[c]!, true);
  }
  for (let r = 0; r < ny; r += 1) {
    b.quad(grid[r]![0]!, grid[r + 1]![0]!, left[r + 1]!, left[r]!, true);
    b.quad(grid[r]![nx]!, grid[r + 1]![nx]!, right[r + 1]!, right[r]!, true);
  }
  // Chamfer corner facets.
  b.tri(bottom[0]!, left[0]!, grid[0]![0]!);
  b.tri(bottom[nx]!, right[0]!, grid[0]![nx]!);
  b.tri(top[0]!, left[ny]!, grid[ny]![0]!);
  b.tri(top[nx]!, right[ny]!, grid[ny]![nx]!);

  // Cyclic outer boundary, matching the face's outer edge vertex indices.
  return [...bottom, ...right, ...top.slice().reverse(), ...left.slice().reverse()];
}

function scaleLoop(
  b: MeshBuilder,
  loop: readonly number[],
  scale: number,
  z: number,
  cx: number,
  cy: number,
): number[] {
  return loop.map((id) => {
    const [x, y] = b.coordsOf(id);
    return b.vertex(cx + (x - cx) * scale, cy + (y - cy) * scale, z);
  });
}

/** Flat triangular-grid plate with side walls, used for the cassette label. */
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
      const x = cx - width / 2 + (width * c) / nx;
      row.push(b.vertex(x, y, zTop));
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


/** Extruded chamfered prism with triangulated fan caps. */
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

/** Short annular rim, used for the capstan / guide holes. */
function addTube(
  b: MeshBuilder,
  cx: number,
  cy: number,
  radiusOuter: number,
  radiusInner: number,
  zBase: number,
  zTop: number,
  segments: number,
): void {
  const outerBase = sampleCircle(b, cx, cy, radiusOuter, zBase, segments);
  const outerTop = sampleCircle(b, cx, cy, radiusOuter, zTop, segments);
  const innerBase = sampleCircle(b, cx, cy, radiusInner, zBase, segments);
  const innerTop = sampleCircle(b, cx, cy, radiusInner, zTop, segments);
  connectLoops(b, outerTop, innerTop, true);
  connectLoops(b, outerBase, outerTop, true);
  connectLoops(b, innerBase, innerTop, true);
}

/** Triangulated radial spoke box on a reel face. */
function addRadialBox(
  b: MeshBuilder,
  cx: number,
  cy: number,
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
    const px = cx + ux * radius;
    const py = cy + uy * radius;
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

function addReel(
  b: MeshBuilder,
  cx: number,
  cy: number,
  zFront: number,
  zBack: number,
): void {
  const radii = [0.46, 0.38, 0.3, 0.22, 0.14];
  const segments = 28;
  const front = radii.map((r) => sampleCircle(b, cx, cy, r, zFront, segments));
  const back = radii.map((r) => sampleCircle(b, cx, cy, r, zBack, segments));
  for (let i = 0; i < radii.length - 1; i += 1) {
    connectLoops(b, front[i]!, front[i + 1]!, true);
    connectLoops(b, back[i]!, back[i + 1]!, true);
  }
  // Outer rim and spindle-hole walls close the reel volume.
  connectLoops(b, front[0]!, back[0]!, true);
  connectLoops(b, front[radii.length - 1]!, back[radii.length - 1]!, true);

  // Six hub spokes per face, built as small triangulated boxes.
  for (let k = 0; k < 6; k += 1) {
    const angle = (k / 6) * TAU + Math.PI / 6;
    addRadialBox(b, cx, cy, angle, 0.205, 0.415, 0.046, zFront, 0.028);
    addRadialBox(b, cx, cy, angle, 0.205, 0.415, 0.046, zBack, 0.028);
  }
}

/** Extruded trapezoid frame for the bottom head opening. */
function addHeadNotch(
  b: MeshBuilder,
  outerPts: readonly Pt2[],
  innerPts: readonly Pt2[],
  zBase: number,
  zTop: number,
): void {
  const outerBase = samplePoints(b, outerPts, zBase, 2);
  const outerTop = samplePoints(b, outerPts, zTop, 2);
  const innerBase = samplePoints(b, innerPts, zBase, 2);
  const innerTop = samplePoints(b, innerPts, zTop, 2);
  connectLoops(b, outerTop, innerTop, true);
  connectLoops(b, outerBase, outerTop, true);
  connectLoops(b, innerBase, innerTop, true);
}

export function buildCassette(): CassetteModel {
  const b = new MeshBuilder();

  /* ── shell body: triangulated plates + faceted side wall ── */
  const W = 4.2;
  const H = 2.7;
  const T = 0.34;
  const C = 0.22;
  const frontZ = T / 2;
  const backZ = -T / 2;
  const NX = 13;
  const NY = 8;
  const frontOuter = addChamferGridFace(b, W, H, C, frontZ, 0, 0, NX, NY);
  const backOuter = addChamferGridFace(b, W, H, C, backZ, 0, 0, NX, NY);
  const midOuter = scaleLoop(b, frontOuter, 0.994, 0, 0, 0);
  connectLoops(b, frontOuter, midOuter, true);
  connectLoops(b, midOuter, backOuter, true);

  /* ── label strip: triangulated raised plate ── */
  const labelY = 0.78;
  for (const side of [1, -1]) {
    const base = side > 0 ? frontZ : backZ;
    const top = base + side * 0.04;
    addGridPlate(b, 0, labelY, 3.4, 0.56, base, top, 8, 2);
  }

  /* ── tape window frame + centre bridge ── */
  const reelY = -0.23;
  const reelX = 1.04;
  for (const side of [1, -1]) {
    const base = side > 0 ? frontZ : backZ;
    const top = base + side * 0.06;
    const outerBase = sampleLoop(b, 3.34, 1.18, 0.17, base, 0, reelY, 4);
    const outerTop = sampleLoop(b, 3.34, 1.18, 0.17, top, 0, reelY, 4);
    const innerBase = sampleLoop(b, 3.14, 0.98, 0.12, base, 0, reelY, 4);
    const innerTop = sampleLoop(b, 3.14, 0.98, 0.12, top, 0, reelY, 4);
    connectLoops(b, outerTop, innerTop, true);
    connectLoops(b, outerBase, outerTop, true);
    connectLoops(b, innerBase, innerTop, true);

    addChamferPrism(
      b,
      0,
      reelY,
      0.22,
      0.98,
      0.055,
      base,
      base + side * 0.068,
      false,
      true,
      2,
    );
  }

  /* ── reels: concentric triangulated tape packs + hub walls + spokes ── */
  addReel(b, -reelX, reelY, frontZ + 0.018, backZ - 0.018);
  addReel(b, reelX, reelY, frontZ + 0.018, backZ - 0.018);

  /* ── capstan / guide holes ── */
  for (const x of [-0.86, 0.86]) {
    addTube(b, x, -1.02, 0.095, 0.05, frontZ, frontZ + 0.026, 12);
    addTube(b, x, -1.02, 0.095, 0.05, backZ, backZ - 0.026, 12);
  }

  /* ── corner screws ── */
  for (const x of [-1.84, 1.84]) {
    for (const y of [-1.07, 1.07]) {
      addCylinder(b, x, y, 0.058, frontZ, frontZ + 0.028, 10);
      addCylinder(b, x, y, 0.058, backZ, backZ - 0.028, 10);
    }
  }

  /* ── top write-protect tabs ── */
  for (const x of [-1.55, 1.55]) {
    addChamferPrism(b, x, 1.17, 0.28, 0.14, 0.035, frontZ, frontZ + 0.026, false, true, 2);
    addChamferPrism(b, x, 1.17, 0.28, 0.14, 0.035, backZ, backZ - 0.026, false, true, 2);
  }

  /* ── bottom head notch frame ── */
  const notchOuter: readonly Pt2[] = [
    [-0.64, -H / 2 + 0.03],
    [-0.48, -H / 2 + 0.48],
    [0.48, -H / 2 + 0.48],
    [0.64, -H / 2 + 0.03],
  ];
  const notchInner: readonly Pt2[] = [
    [-0.52, -H / 2 + 0.06],
    [-0.4, -H / 2 + 0.41],
    [0.4, -H / 2 + 0.41],
    [0.52, -H / 2 + 0.06],
  ];
  addHeadNotch(b, notchOuter, notchInner, frontZ, frontZ + 0.04);
  addHeadNotch(b, notchOuter, notchInner, backZ, backZ - 0.04);

  const mesh = b.build();
  const vertexCount = mesh.positions.length / 3;
  return {
    mesh,
    vertexCount,
    triangleCount: mesh.triangles.length / 3,
  };
}

/** Apply cassette tilt + gentle front-facing sway into world space. */
export function writeCassetteWorld(
  model: CassetteModel,
  azimuth: number,
  pitch: number,
  out: Float32Array,
): void {
  const src = model.mesh.positions;
  const tilt = -0.34 + pitch * 0.22;
  const ct = Math.cos(tilt);
  const st = Math.sin(tilt);
  // Gently rock around a front-facing 3/4 pose instead of spinning edge-on:
  // the cassette stays readable as a cassette throughout the archive visit.
  const yaw = -0.24 + Math.sin((azimuth - 18 * (Math.PI / 180)) * 1.6) * 0.36;
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);

  for (let i = 0; i < src.length; i += 3) {
    const x = src[i]!;
    const y = src[i + 1]!;
    const z = src[i + 2]!;
    const y1 = y * ct - z * st;
    const z1 = y * st + z * ct;
    out[i] = x * cy + z1 * sy;
    out[i + 1] = y1;
    out[i + 2] = -x * sy + z1 * cy;
  }
}