/**
 * Radio telescope geometry — vertices and triangular faces only.
 *
 * The hierarchy mirrors a real alt-azimuth fork dish:
 *   foundation  → fixed ground ring, lattice tower, platform, cabinets, railing
 *   yoke        → fork turret + trunnion bearings, yaws around world Y
 *   dish        → parabolic reflector + rim truss + back space-frame + quadripod
 *                 feed support + feed horn + counterweight, pivots on X inside
 *                 the yoke.
 *
 * No normals, UVs, materials or non-triangular polygons are emitted.
 */

export type Vec3 = readonly [number, number, number];

export interface MeshData {
  positions: Float32Array;
  triangles: Uint32Array;
}

export interface RadioTelescopeModel {
  /** Completely static tower, platform, cabinets, railing and foundation ring. */
  foundation: MeshData;
  /** Rotating fork turret + trunnion bearings (yaws around Y, never pitches). */
  yoke: MeshData;
  /** The dish head: reflector, feed, trunnion axle and counterweight. */
  dish: MeshData;
  pivotHeight: number;
  dishRadius: number;
  focalPointLocal: Vec3;
  vertexCount: number;
  triangleCount: number;
  edgeCount: number;
}

/** Pose angles in radians: azimuth around +Y, dish pitch around local +X. */
export interface ModelPose {
  azimuth: number;
  pitch: number;
}

const GROUND_Y = -3.4;
const PIVOT_Y = 2.35;
const DISH_RADIUS = 4.25;
const FOCAL_LENGTH = 3.25;
const DISH_VERTEX_Z = 0.78;
const DISH_RIM_Z = DISH_VERTEX_Z + (DISH_RADIUS * DISH_RADIUS) / (4 * FOCAL_LENGTH);
const FOCAL_Z = DISH_VERTEX_Z + FOCAL_LENGTH;
const TAU = Math.PI * 2;

const add3 = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub3 = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale3 = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const cross3 = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const length3 = (a: Vec3): number => Math.hypot(a[0], a[1], a[2]);
const norm3 = (a: Vec3): Vec3 => {
  const len = length3(a) || 1;
  return [a[0] / len, a[1] / len, a[2] / len];
};
const mix3 = (a: Vec3, b: Vec3, t: number): Vec3 => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];

function basisFor(axis: Vec3): { u: Vec3; v: Vec3; w: Vec3 } {
  const w = norm3(axis);
  const ref: Vec3 = Math.abs(w[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  const u = norm3(cross3(w, ref));
  const v = cross3(w, u);
  return { u, v, w };
}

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

  point(p: Vec3): number {
    return this.vertex(p[0], p[1], p[2]);
  }

  coordsOf(index: number): Vec3 {
    const i = index * 3;
    return [this.coords[i]!, this.coords[i + 1]!, this.coords[i + 2]!];
  }

  tri(a: number, b: number, c: number): void {
    if (a === b || b === c || a === c) return;
    const pa = this.coordsOf(a);
    const pb = this.coordsOf(b);
    const pc = this.coordsOf(c);
    if (length3(cross3(sub3(pb, pa), sub3(pc, pa))) < 1e-7) return;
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

function addBox(b: MeshBuilder, center: Vec3, size: Vec3): void {
  const hx = size[0] * 0.5;
  const hy = size[1] * 0.5;
  const hz = size[2] * 0.5;
  const corners: Vec3[] = [
    [-hx, -hy, -hz],
    [hx, -hy, -hz],
    [hx, hy, -hz],
    [-hx, hy, -hz],
    [-hx, -hy, hz],
    [hx, -hy, hz],
    [hx, hy, hz],
    [-hx, hy, hz],
  ];
  const v = corners.map((p) => b.point(add3(center, p)));
  const faces: readonly (readonly [number, number, number, number])[] = [
    [0, 3, 2, 1],
    [4, 5, 6, 7],
    [0, 1, 5, 4],
    [2, 3, 7, 6],
    [1, 2, 6, 5],
    [3, 0, 4, 7],
  ];
  for (const [a, c, d, e] of faces) b.quad(v[a]!, v[c]!, v[d]!, v[e]!);
}

/** Square-section triangulated lattice boom — produces real 3D truss rails and diagonals. */
function addLatticeBeam(
  b: MeshBuilder,
  start: Vec3,
  end: Vec3,
  width: number,
  segments: number,
): void {
  const dir = norm3(sub3(end, start));
  const { u, v } = basisFor(dir);
  const h = width * 0.5;
  const offsets: readonly Vec3[] = [
    add3(scale3(u, h), scale3(v, h)),
    add3(scale3(u, -h), scale3(v, h)),
    add3(scale3(u, -h), scale3(v, -h)),
    add3(scale3(u, h), scale3(v, -h)),
  ];

  const rings: number[][] = [];
  for (let i = 0; i <= segments; i += 1) {
    const center = mix3(start, end, i / segments);
    rings.push(offsets.map((offset) => b.point(add3(center, offset))));
  }

  for (let i = 0; i < segments; i += 1) {
    const a = rings[i]!;
    const c = rings[i + 1]!;
    for (let side = 0; side < 4; side += 1) {
      const next = (side + 1) % 4;
      b.quad(a[side]!, a[next]!, c[next]!, c[side]!, true);
    }
  }

  const first = rings[0]!;
  const last = rings[rings.length - 1]!;
  b.quad(first[0]!, first[3]!, first[2]!, first[1]!);
  b.quad(last[0]!, last[1]!, last[2]!, last[3]!);
}

function addFrustum(
  b: MeshBuilder,
  center: Vec3,
  axis: Vec3,
  radiusStart: number,
  radiusEnd: number,
  length: number,
  segments: number,
  steps = 1,
  caps = true,
): void {
  const { u, v, w } = basisFor(axis);
  const rings: number[][] = [];
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    const ringCenter = add3(center, scale3(w, (t - 0.5) * length));
    const r = radiusStart + (radiusEnd - radiusStart) * t;
    const ring: number[] = [];
    for (let j = 0; j < segments; j += 1) {
      const angle = (j / segments) * TAU;
      const radial = add3(scale3(u, Math.cos(angle) * r), scale3(v, Math.sin(angle) * r));
      ring.push(b.point(add3(ringCenter, radial)));
    }
    rings.push(ring);
  }

  for (let i = 0; i < steps; i += 1) {
    const r0 = rings[i]!;
    const r1 = rings[i + 1]!;
    for (let j = 0; j < segments; j += 1) {
      const next = (j + 1) % segments;
      b.quad(r0[j]!, r0[next]!, r1[next]!, r1[j]!, true);
    }
  }

  if (caps) {
    const startCenter = b.point(add3(center, scale3(w, -length * 0.5)));
    const endCenter = b.point(add3(center, scale3(w, length * 0.5)));
    const r0 = rings[0]!;
    const rn = rings[rings.length - 1]!;
    for (let j = 0; j < segments; j += 1) {
      const next = (j + 1) % segments;
      b.tri(startCenter, r0[next]!, r0[j]!);
      b.tri(endCenter, rn[j]!, rn[next]!);
    }
  }
}

/** Hollow annular cylinder (bearing race, rim flange, deck slab, collar). */
function addRingTube(
  b: MeshBuilder,
  center: Vec3,
  axis: Vec3,
  innerR: number,
  outerR: number,
  length: number,
  segments: number,
): void {
  const { u, v, w } = basisFor(axis);
  const at = (axial: number, r: number, j: number): number => {
    const angle = (j / segments) * TAU;
    const radial = add3(scale3(u, Math.cos(angle) * r), scale3(v, Math.sin(angle) * r));
    return b.point(add3(add3(center, scale3(w, axial)), radial));
  };

  const bi: number[] = [];
  const bo: number[] = [];
  const ti: number[] = [];
  const to: number[] = [];
  for (let j = 0; j < segments; j += 1) {
    bi.push(at(-length * 0.5, innerR, j));
    bo.push(at(-length * 0.5, outerR, j));
    ti.push(at(length * 0.5, innerR, j));
    to.push(at(length * 0.5, outerR, j));
  }

  for (let j = 0; j < segments; j += 1) {
    const n = (j + 1) % segments;
    b.quad(bo[j]!, bo[n]!, to[n]!, to[j]!, true);
    b.quad(ti[j]!, ti[n]!, bi[n]!, bi[j]!, true);
    b.quad(to[j]!, to[n]!, ti[n]!, ti[j]!, true);
    b.quad(bi[j]!, bi[n]!, bo[n]!, bo[j]!, true);
  }
}

function dishSurfacePoint(radius: number, angle: number): Vec3 {
  return [
    radius * Math.cos(angle),
    radius * Math.sin(angle),
    DISH_VERTEX_Z + (radius * radius) / (4 * FOCAL_LENGTH),
  ];
}

function buildDish(): MeshData {
  const b = new MeshBuilder();
  const segments = 72;
  const radialRings = 26;

  // 1. Paraboloid reflector skin: polar rings split into alternating triangles.
  const centerIndex = b.point(dishSurfacePoint(0, 0));
  const rings: number[][] = [];
  for (let ring = 1; ring <= radialRings; ring += 1) {
    const r = (DISH_RADIUS * ring) / radialRings;
    const indices: number[] = [];
    for (let j = 0; j < segments; j += 1) {
      indices.push(b.point(dishSurfacePoint(r, (j / segments) * TAU)));
    }
    rings.push(indices);
  }

  const firstRing = rings[0]!;
  for (let j = 0; j < segments; j += 1) {
    b.tri(centerIndex, firstRing[j]!, firstRing[(j + 1) % segments]!);
  }
  for (let i = 1; i < rings.length; i += 1) {
    const inner = rings[i - 1]!;
    const outer = rings[i]!;
    for (let j = 0; j < segments; j += 1) {
      const n = (j + 1) % segments;
      const flip = (i + j) % 2 === 0;
      if (flip) b.quad(inner[j]!, outer[j]!, outer[n]!, inner[n]!);
      else {
        b.tri(inner[j]!, outer[j]!, inner[n]!);
        b.tri(outer[j]!, outer[n]!, inner[n]!);
      }
    }
  }

  // 2. Deep rectangular rim truss — the signature thick ring in the reference.
  const frontOuter = rings[rings.length - 1]!;
  const innerFront: number[] = [];
  const rearOuter: number[] = [];
  const rearInner: number[] = [];
  for (let j = 0; j < segments; j += 1) {
    const angle = (j / segments) * TAU;
    innerFront.push(b.point(dishSurfacePoint(DISH_RADIUS - 0.24, angle)));
    rearOuter.push(
      b.point([DISH_RADIUS * Math.cos(angle), DISH_RADIUS * Math.sin(angle), DISH_RIM_Z - 0.4]),
    );
    rearInner.push(
      b.point([
        (DISH_RADIUS - 0.24) * Math.cos(angle),
        (DISH_RADIUS - 0.24) * Math.sin(angle),
        DISH_RIM_Z - 0.4,
      ]),
    );
  }
  for (let j = 0; j < segments; j += 1) {
    const n = (j + 1) % segments;
    b.quad(frontOuter[j]!, frontOuter[n]!, rearOuter[n]!, rearOuter[j]!, true);
    b.quad(rearOuter[j]!, rearOuter[n]!, rearInner[n]!, rearInner[j]!, true);
    b.quad(innerFront[j]!, innerFront[n]!, rearInner[n]!, rearInner[j]!, true);
  }

  // 3. Rear space-frame: central hub, 32 fine radial ribs and two chord rings.
  addRingTube(b, [0, 0, 0.3], [0, 0, 1], 0.4, 0.64, 0.3, 36);
  const midRing: Vec3[] = [];
  const outerRing: Vec3[] = [];
  const ribCount = 32;
  for (let k = 0; k < ribCount; k += 1) {
    const angle = (k / ribCount) * TAU;
    const hub: Vec3 = [0.58 * Math.cos(angle), 0.58 * Math.sin(angle), 0.3];
    // rearOuter vertices sit on the dense reflector ring; sample matching angle.
    const rimIndex = Math.round((k / ribCount) * segments) % segments;
    const rim = b.coordsOf(rearOuter[rimIndex]!);
    addLatticeBeam(b, hub, rim, 0.075, 5);
    midRing.push(mix3(hub, rim, 0.5));
    outerRing.push(mix3(hub, rim, 0.8));
  }
  for (let k = 0; k < ribCount; k += 1) {
    const n = (k + 1) % ribCount;
    addLatticeBeam(b, midRing[k]!, midRing[n]!, 0.036, 1);
    addLatticeBeam(b, outerRing[k]!, outerRing[n]!, 0.04, 1);
    // Short diagonal cross-ties make triangular web panels instead of loose rings.
    addLatticeBeam(b, midRing[k]!, outerRing[n]!, 0.026, 1);
  }

  // 4. Quadripod feed support: four tapered square lattice legs converging at focus.
  const legMid: Vec3[][] = [];
  for (let k = 0; k < 4; k += 1) {
    const angle = Math.PI * 0.25 + (k * Math.PI) / 2;
    const attach = dishSurfacePoint(3.72, angle);
    const target: Vec3 = [0.44 * Math.cos(angle), 0.44 * Math.sin(angle), FOCAL_Z];
    addLatticeBeam(b, attach, target, 0.115, 12);
    legMid.push([attach, mix3(attach, target, 0.28), mix3(attach, target, 0.64), target]);
  }
  for (let k = 0; k < 4; k += 1) {
    const n = (k + 1) % 4;
    addLatticeBeam(b, legMid[k]![1]!, legMid[n]![1]!, 0.028, 1);
    addLatticeBeam(b, legMid[k]![2]!, legMid[n]![2]!, 0.024, 1);
  }

  // 5. Feed horn, focal collar and stepped receiver body.
  addRingTube(b, [0, 0, FOCAL_Z], [0, 0, 1], 0.3, 0.51, 0.17, 32);
  addFrustum(b, [0, 0, 3.84], [0, 0, 1], 0.2, 0.38, 0.42, 28, 3, false);
  addRingTube(b, [0, 0, 3.64], [0, 0, 1], 0.15, 0.24, 0.06, 28);
  addFrustum(b, [0, 0, 4.42], [0, 0, 1], 0.27, 0.27, 0.74, 24, 4, true);
  addFrustum(b, [0, 0, 4.88], [0, 0, 1], 0.27, 0.16, 0.2, 24, 1, true);
  addRingTube(b, [0, 0, 4.66], [0, 0, 1], 0.25, 0.33, 0.06, 24);

  // 6. Elevation axle, rear hub struts and counterweight block (dish-local origin = pivot).
  addFrustum(b, [0, 0, 0], [1, 0, 0], 0.14, 0.14, 3.12, 20, 3, true);
  addBox(b, [0, -0.38, -0.82], [1.2, 0.7, 0.62]);
  for (const s of [-1, 1]) {
    addLatticeBeam(b, [s * 1.28, 0, 0], [s * 0.52, -0.18, -0.66], 0.075, 3);
    addLatticeBeam(b, [s * 1.12, 0, 0], [s * 0.5, 0, 0.3], 0.08, 2);
  }

  return b.build();
}

/** Fork turret on the fixed deck: yaws with the dish, never pitches. */
function buildYoke(): MeshData {
  const b = new MeshBuilder();

  // Slender turntable drum seated on the fixed bearing ring. Kept tight around
  // the dish so the reflector, not the support, dominates the silhouette.
  addRingTube(b, [0, 0.33, 0], [0, 1, 0], 0.48, 0.88, 0.22, 36);
  addFrustum(b, [0, 0.52, 0], [0, 1, 0], 0.7, 0.54, 0.3, 24, 1, true);

  // Two A-frame lattice columns carrying the horizontal trunnion bearings.
  for (const s of [-1, 1]) {
    const top: Vec3 = [s * 1.3, PIVOT_Y, 0];
    const frontFoot: Vec3 = [s * 0.7, 0.56, 0.62];
    const backFoot: Vec3 = [s * 0.7, 0.56, -0.62];
    addLatticeBeam(b, frontFoot, top, 0.135, 6);
    addLatticeBeam(b, backFoot, top, 0.135, 6);
    addLatticeBeam(b, frontFoot, backFoot, 0.095, 1);
    addLatticeBeam(b, mix3(frontFoot, top, 0.46), mix3(backFoot, top, 0.46), 0.065, 1);

    addFrustum(b, [s * 1.38, PIVOT_Y, 0], [1, 0, 0], 0.285, 0.285, 0.44, 28, 2, true);
    addRingTube(b, [s * 1.56, PIVOT_Y, 0], [1, 0, 0], 0.13, 0.35, 0.07, 28);
  }

  // Cross bracing between the two fork legs, front and rear.
  addLatticeBeam(b, [-0.7, 0.56, 0.62], [0.7, 0.56, 0.62], 0.095, 2);
  addLatticeBeam(b, [-0.7, 0.56, -0.62], [0.7, 0.56, -0.62], 0.095, 2);
  addLatticeBeam(b, [-1.02, 1.42, 0], [1.02, 1.42, 0], 0.068, 2);

  return b.build();
}

function buildFoundation(): MeshData {
  const b = new MeshBuilder();
  const groundTop = GROUND_Y + 0.08;

  addRingTube(b, [0, GROUND_Y + 0.08, 0], [0, 1, 0], 0.5, 1.8, 0.16, 44);
  addRingTube(b, [0, GROUND_Y + 0.26, 0], [0, 1, 0], 0.95, 1.58, 0.2, 36);

  // Tapered octagonal lattice mast from ground ring to azimuth bearing.
  const levels = 6;
  const columnNodes: Vec3[][] = [];
  for (let leg = 0; leg < 8; leg += 1) {
    const angle = (leg / 8) * TAU + Math.PI / 8;
    const bottom: Vec3 = [1.5 * Math.cos(angle), groundTop, 1.5 * Math.sin(angle)];
    const top: Vec3 = [0.96 * Math.cos(angle), -0.2, 0.96 * Math.sin(angle)];
    addLatticeBeam(b, bottom, top, 0.12, 8);
    columnNodes.push(
      Array.from({ length: levels }, (_, level) =>
        mix3(bottom, top, 0.06 + (level / (levels - 1)) * 0.9),
      ),
    );
  }

  for (let level = 0; level < levels; level += 1) {
    for (let leg = 0; leg < 8; leg += 1) {
      const next = (leg + 1) % 8;
      const a = columnNodes[leg]![level]!;
      const c = columnNodes[next]![level]!;
      addLatticeBeam(b, a, c, 0.042, 1);
      if (level < levels - 1) {
        const target =
          (leg + level) % 2 === 0 ? columnNodes[next]![level + 1]! : columnNodes[leg]![level + 1]!;
        const source = (leg + level) % 2 === 0 ? a : c;
        addLatticeBeam(b, source, target, 0.032, 1);
      }
    }
  }

  // Central core shaft and human-scale external maintenance ladder. At a
  // ~10 m per unit scale a real cage ladder is only ~0.06 units wide with
  // rungs every 0.03 units — deliberately hairline next to the mast.
  addFrustum(b, [0, -1.68, 0], [0, 1, 0], 0.5, 0.36, 2.96, 20, 6, true);
  const ladderHalf = 0.032;
  const railL0: Vec3 = [-ladderHalf, groundTop, 1.62];
  const railL1: Vec3 = [-ladderHalf, -0.22, 1.08];
  const railR0: Vec3 = [ladderHalf, groundTop, 1.62];
  const railR1: Vec3 = [ladderHalf, -0.22, 1.08];
  addLatticeBeam(b, railL0, railL1, 0.012, 3);
  addLatticeBeam(b, railR0, railR1, 0.012, 3);
  const rungCount = 96;
  for (let r = 0; r <= rungCount; r += 1) {
    const t = r / rungCount;
    addLatticeBeam(b, mix3(railL0, railL1, t), mix3(railR0, railR1, t), 0.007, 1);
  }
  // Tiny mid-height rest landings break the long climb into human-length flights.
  for (const t of [0.32, 0.64]) {
    const p = mix3(mix3(railL0, railL1, t), mix3(railR0, railR1, t), 0.5);
    addBox(b, [p[0], p[1], p[2]], [0.11, 0.012, 0.17]);
    addBox(b, [p[0], p[1] + 0.05, p[2]], [0.11, 0.008, 0.17]);
  }

  // Fixed pedestal platform: every piece below the trunnion stays motionless.
  addRingTube(b, [0, -0.08, 0], [0, 1, 0], 0.82, 1.26, 0.46, 44);
  addRingTube(b, [0, 0.13, 0], [0, 1, 0], 0.5, 1.5, 0.16, 52);
  addFrustum(b, [0, 0.28, 0], [0, 1, 0], 0.5, 0.5, 0.28, 24, 1, true);

  // Equipment shelters are caravan-sized next to the dish, so they read as
  // small boxes on a vast deck rather than buildings competing with it.
  for (const s of [-1, 1]) {
    addBox(b, [s * 0.9, 0.37, -0.74], [0.34, 0.32, 0.3]);
  }
  addLatticeBeam(b, [-0.86, 0.26, -0.62], [0.86, 0.26, -0.62], 0.11, 2);
  addBox(b, [0, 0.36, -0.96], [0.58, 0.3, 0.26]);

  // Perimeter safety rail — hairline posts spaced at ~1.5 m intervals, with
  // two thin rails, so the 29 m deck reads at true architectural scale.
  const railRadius = 1.42;
  const posts = 56;
  for (let j = 0; j < posts; j += 1) {
    const angle = (j / posts) * TAU;
    addLatticeBeam(
      b,
      [railRadius * Math.cos(angle), 0.21, railRadius * Math.sin(angle)],
      [railRadius * Math.cos(angle), 0.35, railRadius * Math.sin(angle)],
      0.012,
      1,
    );
  }
  addRingTube(b, [0, 0.35, 0], [0, 1, 0], railRadius - 0.004, railRadius + 0.008, 0.012, 64);
  addRingTube(b, [0, 0.28, 0], [0, 1, 0], railRadius - 0.003, railRadius + 0.006, 0.008, 64);

  return b.build();
}

function uniqueEdgeCount(meshes: readonly MeshData[]): number {
  let total = 0;
  for (const mesh of meshes) {
    const vertexCount = mesh.positions.length / 3;
    const seen = new Set<number>();
    const tris = mesh.triangles;
    for (let i = 0; i < tris.length; i += 3) {
      const a = tris[i]!;
      const b = tris[i + 1]!;
      const c = tris[i + 2]!;
      const pairs: readonly (readonly [number, number])[] = [
        [Math.min(a, b), Math.max(a, b)],
        [Math.min(b, c), Math.max(b, c)],
        [Math.min(a, c), Math.max(a, c)],
      ];
      for (const [lo, hi] of pairs) {
        const key = lo * vertexCount + hi;
        if (!seen.has(key)) {
          seen.add(key);
          total += 1;
        }
      }
    }
  }
  return total;
}

let cachedModel: RadioTelescopeModel | null = null;

export function buildRadioTelescope(): RadioTelescopeModel {
  if (cachedModel) return cachedModel;
  const foundation = buildFoundation();
  const yoke = buildYoke();
  const dish = buildDish();
  const vertexCount =
    foundation.positions.length / 3 + yoke.positions.length / 3 + dish.positions.length / 3;
  const triangleCount =
    (foundation.triangles.length + yoke.triangles.length + dish.triangles.length) / 3;

  cachedModel = {
    foundation,
    yoke,
    dish,
    pivotHeight: PIVOT_Y,
    dishRadius: DISH_RADIUS,
    focalPointLocal: [0, 0, FOCAL_Z],
    vertexCount,
    triangleCount,
    edgeCount: uniqueEdgeCount([foundation, yoke, dish]),
  };
  return cachedModel;
}

export function transformAzimuthPoint(point: Vec3, azimuth: number): Vec3 {
  const c = Math.cos(azimuth);
  const s = Math.sin(azimuth);
  return [point[0] * c + point[2] * s, point[1], -point[0] * s + point[2] * c];
}

/** Apply azimuth → elevation hierarchy to a dish-local point. */
export function transformDishPoint(point: Vec3, pose: ModelPose, pivotHeight = PIVOT_Y): Vec3 {
  const cp = Math.cos(pose.pitch);
  const sp = Math.sin(pose.pitch);
  const x1 = point[0];
  const y1 = point[1] * cp - point[2] * sp;
  const z1 = point[1] * sp + point[2] * cp;

  const cy = Math.cos(pose.azimuth);
  const sy = Math.sin(pose.azimuth);
  return [x1 * cy + z1 * sy, y1 + pivotHeight, -x1 * sy + z1 * cy];
}

/**
 * Export a plain Wavefront OBJ containing ONLY `v` (vertices) and triangular `f`
 * (faces). `pose` lets the downloaded model match the current on-screen attitude.
 */
export function exportRadioTelescopeObj(model: RadioTelescopeModel, pose: ModelPose): string {
  const lines: string[] = [
    '# Static Void Observatory — RT-65 radio telescope',
    '# Vertices and triangular faces only',
    `o RT65_Radio_Telescope`,
  ];
  const parts: readonly { mesh: MeshData; transform: (p: Vec3) => Vec3 }[] = [
    { mesh: model.foundation, transform: (p) => p },
    { mesh: model.yoke, transform: (p) => transformAzimuthPoint(p, pose.azimuth) },
    {
      mesh: model.dish,
      transform: (p) => transformDishPoint(p, pose, model.pivotHeight),
    },
  ];

  let vertexOffset = 0;
  for (const { mesh, transform } of parts) {
    const pos = mesh.positions;
    for (let i = 0; i < pos.length; i += 3) {
      const p = transform([pos[i]!, pos[i + 1]!, pos[i + 2]!]);
      lines.push(`v ${p[0].toFixed(5)} ${p[1].toFixed(5)} ${p[2].toFixed(5)}`);
    }
    const tris = mesh.triangles;
    for (let i = 0; i < tris.length; i += 3) {
      lines.push(
        `f ${tris[i]! + 1 + vertexOffset} ${tris[i + 1]! + 1 + vertexOffset} ${tris[i + 2]! + 1 + vertexOffset}`,
      );
    }
    vertexOffset += pos.length / 3;
  }
  return `${lines.join('\n')}\n`;
}
