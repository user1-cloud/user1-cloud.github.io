/**
 * Calabi–Yau quintic slice — triangulated 3D wireframe for the record index page.
 *
 * A real 2-manifold slice of the quintic Calabi–Yau threefold
 *     z1^5 + z2^5 + z3^5 + z4^5 + z5^5 = 0  ⊂ CP^4
 * obtained (Andrew Hanson's construction) by dividing by z5, freezing z3/z5 and
 * z4/z5 and normalising, which leaves the complex curve
 *     z1^5 + z2^5 = 1  ⊂ C^2
 * and projecting it to 3-space with
 *     (Re z1, Re z2, cos α · Im z1 + sin α · Im z2),  α = π/4.
 *
 * Surface parametrisation — 25 symmetric patches that together cover the whole
 * curve without any bare point at the origin:
 *     z1 = e^{2πi k1/5} · cos(z)^{2/5},   z2 = e^{2πi k2/5} · sin(z)^{2/5},
 *     z = u + i v,  u ∈ [-π/2, π/2],  v ∈ [-V, V],  k1, k2 ∈ {0..4}.
 * Every visible line is a triangle edge of real `MeshData` (like the telescope,
 * recorder, cassette and theodolite): 25 patches × 7×10 cells = 2,200 vertices
 * and ~3,500 triangles — the same budget as the cassette.
 *
 * The 4D slice coordinates are kept per vertex, so the pose writer rotates the
 * whole manifold through its fourth dimension (a double rotation — two
 * isoclinic turns in orthogonal planes plus an imaginary-pair twist) while the
 * outer turntable slowly turns around the vertical axis.
 */

import type { MeshData } from '../telescope/mesh';

export interface CalabiYauModel {
  mesh: MeshData;
  /** Per-vertex C² slice coordinates (Re z1, Im z1, Re z2, Im z2), already scaled. */
  slice: Float32Array;
  vertexCount: number;
  triangleCount: number;
}

const PI = Math.PI;
const TAU = PI * 2;
const DEG = PI / 180;

/** The 2/5 power of the symmetric parametrisation. */
const EXPONENT = 0.4;
/** v half-extent: how far the petals unfurl. */
const EXTENT_V = 1.55;
const GRID_U = 7;
const GRID_V = 10;
/** World scale (unit slice → stage units, comparable to the other instruments). */
const SIZE = 1.5;
/** Hanson projection angle (α). */
const PROJECT_MIX = PI / 4;

const PATCHES: readonly (readonly [number, number])[] = Array.from({ length: 25 }, (_, i) => [
  i % 5,
  Math.floor(i / 5),
]);

export function buildCalabiYau(): CalabiYauModel {
  const perPatch = (GRID_U + 1) * (GRID_V + 1);
  const vertexCount = perPatch * PATCHES.length;
  const slice = new Float32Array(vertexCount * 4);
  const coords = new Float32Array(vertexCount * 3);
  const indices: number[] = [];

  const cm = Math.cos(PROJECT_MIX);
  const sm = Math.sin(PROJECT_MIX);

  let cursor = 0;
  for (const [k1, k2] of PATCHES) {
    const base = cursor;
    const phase1 = (TAU * k1) / 5;
    const phase2 = (TAU * k2) / 5;
    for (let i = 0; i <= GRID_V; i += 1) {
      const v = -EXTENT_V + (2 * EXTENT_V * i) / GRID_V;
      const chV = Math.cosh(v);
      const shV = Math.sinh(v);
      for (let j = 0; j <= GRID_U; j += 1) {
        const u = -PI / 2 + (PI * j) / GRID_U;
        // cos(u + iv), sin(u + iv)
        const cosRe = Math.cos(u) * chV;
        const cosIm = -Math.sin(u) * shV;
        const sinRe = Math.sin(u) * chV;
        const sinIm = Math.cos(u) * shV;

        // z1 = e^{i·2πk1/5} · cos(z)^{2/5}
        const cMag = Math.hypot(cosRe, cosIm) ** EXPONENT;
        const cArg = Math.atan2(cosIm, cosRe) * EXPONENT + phase1;
        // z2 = e^{i·2πk2/5} · sin(z)^{2/5}
        const sMag = Math.hypot(sinRe, sinIm) ** EXPONENT;
        const sArg = Math.atan2(sinIm, sinRe) * EXPONENT + phase2;

        const z1r = cMag * Math.cos(cArg) * SIZE;
        const z1i = cMag * Math.sin(cArg) * SIZE;
        const z2r = sMag * Math.cos(sArg) * SIZE;
        const z2i = sMag * Math.sin(sArg) * SIZE;

        const o4 = cursor * 4;
        slice[o4] = z1r;
        slice[o4 + 1] = z1i;
        slice[o4 + 2] = z2r;
        slice[o4 + 3] = z2i;

        const o3 = cursor * 3;
        coords[o3] = z1r;
        coords[o3 + 1] = z2r;
        coords[o3 + 2] = cm * z1i + sm * z2i;
        cursor += 1;
      }
    }

    const row = GRID_U + 1;
    const pushTri = (a: number, b: number, c: number): void => {
      const ao = a * 3;
      const bo = b * 3;
      const co = c * 3;
      const ux = coords[bo]! - coords[ao]!;
      const uy = coords[bo + 1]! - coords[ao + 1]!;
      const uz = coords[bo + 2]! - coords[ao + 2]!;
      const vx = coords[co]! - coords[ao]!;
      const vy = coords[co + 1]! - coords[ao + 1]!;
      const vz = coords[co + 2]! - coords[ao + 2]!;
      const nx = uy * vz - uz * vy;
      const ny = uz * vx - ux * vz;
      const nz = ux * vy - uy * vx;
      if (Math.hypot(nx, ny, nz) < 1e-10) return;
      indices.push(a, b, c);
    };

    for (let i = 0; i < GRID_V; i += 1) {
      for (let j = 0; j < GRID_U; j += 1) {
        const a = base + i * row + j;
        const b = a + 1;
        const d = a + row;
        const c = d + 1;
        // Alternate the diagonal so the wireframe reads as a woven lattice
        // instead of a single-direction herringbone.
        if (((i + j) & 1) === 0) {
          pushTri(a, b, c);
          pushTri(a, c, d);
        } else {
          pushTri(a, b, d);
          pushTri(b, c, d);
        }
      }
    }
  }

  const mesh: MeshData = {
    positions: coords,
    triangles: new Uint32Array(indices),
  };
  return {
    mesh,
    slice,
    vertexCount,
    triangleCount: indices.length / 3,
  };
}

/**
 * Pose the manifold for the stage: a 3D turntable yaw (three-quarter resting
 * pose) with a slight tilt from `pitch`, wrapped around a genuine 4D double
 * rotation driven by the ambient clock `spin` — two isoclinic rotations in
 * orthogonal planes plus a twist of the imaginary pair — so the projected
 * quintic is forever slicing itself from new angles instead of just spinning
 * flat like a picture.
 *
 * The stage clock advances at roughly 0.06 rad/s on panel pages, so the rates
 * below give ~34 s / ~22 s / ~65 s swings — slow enough to feel monumental,
 * fast enough to read as motion.
 */
export function writeCalabiWorld(
  model: CalabiYauModel,
  azimuth: number,
  pitch: number,
  spin: number,
  out: Float32Array,
): void {
  const slice = model.slice;
  const yaw = -0.22 + (azimuth - 18 * DEG);
  const tilt = -0.16 + pitch * 0.16;
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const ct = Math.cos(tilt);
  const st = Math.sin(tilt);

  const t1 = spin * 3.0;
  const t2 = spin * 4.6;
  const t3 = spin * 1.55;
  const c1 = Math.cos(t1);
  const s1 = Math.sin(t1);
  const c2 = Math.cos(t2);
  const s2 = Math.sin(t2);
  const c3 = Math.cos(t3);
  const s3 = Math.sin(t3);
  const cm = Math.cos(PROJECT_MIX);
  const sm = Math.sin(PROJECT_MIX);

  for (let i = 0, o = 0; i < slice.length; i += 4, o += 3) {
    let a = slice[i]!;
    let b = slice[i + 1]!;
    let c = slice[i + 2]!;
    let d = slice[i + 3]!;

    // (1) Left-isoclinic rotation: (Re z1, Re z2) and (Im z1, Im z2) by t1.
    let na = a * c1 - c * s1;
    let nc = a * s1 + c * c1;
    let nb = b * c1 - d * s1;
    let nd = b * s1 + d * c1;
    a = na;
    c = nc;
    b = nb;
    d = nd;

    // (2) Right-isoclinic rotation: (Re z1, Im z2) and (Im z1, Re z2) by t2.
    na = a * c2 - d * s2;
    nd = a * s2 + d * c2;
    nb = b * c2 - c * s2;
    nc = b * s2 + c * c2;
    a = na;
    c = nc;
    b = nb;
    d = nd;

    // (3) Twist of the imaginary pair (Im z1, Im z2) by t3 — rocks the Hanson
    // projection axis so front and back sheets trade places.
    nb = b * c3 - d * s3;
    nd = b * s3 + d * c3;
    b = nb;
    d = nd;

    // 4D → 3D Hanson projection.
    const X = a;
    const Y = c;
    const Z = cm * b + sm * d;
    // Turntable yaw about the vertical axis, then tilt about the view X axis.
    const x1 = X * cy + Z * sy;
    const z1 = -X * sy + Z * cy;
    out[o] = x1;
    out[o + 1] = Y * ct - z1 * st;
    out[o + 2] = Y * st + z1 * ct;
  }
}