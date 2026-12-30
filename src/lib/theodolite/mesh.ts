/**
 * Surveying theodolite — triangulated 3D wireframe for the about page.
 *
 * Like the telescope / recorder / cassette, every visible line and vertex comes
 * from real `MeshData` triangles (no line lists). The instrument is split into
 * three rigid parts so it can actually *aim*:
 *   tripod    → three splayed wooden legs, sliding clamps, mid braces, head plate
 *   alidade   → tribrach, leveling screws, graduated horizontal circle, standards,
 *               carrying handle, vertical circle and clamp/tangent knobs
 *   telescope → optical tube with objective hood, recessed lens rings, eyepiece,
 *               focusing knobs, trunnion stubs and a finder scope
 *
 * Local frame: ground at y = 0, the alidade sits on the tripod head at ALIDADE_Y,
 * and the telescope turns about the horizontal trunnion axis at PIVOT_Y above
 * the alidade base.
 */

import type { MeshData } from '../telescope/mesh';

export interface TheodoliteModel {
  tripod: MeshData;
  alidade: MeshData;
  telescope: MeshData;
  vertexCount: number;
  triangleCount: number;
}

const TAU = Math.PI * 2;
const DEG = Math.PI / 180;

/** World Y of the tripod head top = alidade-local y 0 (also used by GPU pose packing). */
export const ALIDADE_Y = 4.0;
/** Trunnion height above the alidade base. */
export const PIVOT_Y = 1.55;
const LEG_ANGLES = [90 * DEG, 210 * DEG, 330 * DEG] as const;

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

type Axis = 'x' | 'y' | 'z';

/** One circle of vertices around an axis, centred on (cx, cy, cz). */
function ring(
  b: MeshBuilder,
  axis: Axis,
  cx: number,
  cy: number,
  cz: number,
  radius: number,
  along: number,
  segments: number,
  phase = 0,
): number[] {
  const ids: number[] = [];
  for (let i = 0; i < segments; i += 1) {
    const angle = phase + (i / segments) * TAU;
    const u = Math.cos(angle) * radius;
    const w = Math.sin(angle) * radius;
    if (axis === 'y') ids.push(b.vertex(cx + u, along, cz + w));
    else if (axis === 'z') ids.push(b.vertex(cx + u, cy + w, along));
    else ids.push(b.vertex(along, cy + u, cz + w));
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

/**
 * Surface of revolution: `[along, radius]` profile steps sampled around `axis`.
 * The profile can also double back at the same coordinate to build flat
 * annulus faces (lens rings, bezels), or be `closed` for a rim band.
 */
function lathe(
  b: MeshBuilder,
  axis: Axis,
  center: readonly [number, number, number],
  profile: readonly (readonly [number, number])[],
  segments: number,
  options: { closed?: boolean; capStart?: boolean; capEnd?: boolean } = {},
): void {
  const [cx, cy, cz] = center;
  const loops = profile.map(([along, radius]) =>
    ring(b, axis, cx, cy, cz, radius, along, segments),
  );
  for (let i = 0; i < loops.length - 1; i += 1) {
    connectLoops(b, loops[i]!, loops[i + 1]!, true);
  }
  if (options.closed) {
    connectLoops(b, loops[loops.length - 1]!, loops[0]!, true);
  }
  const cap = (loop: number[], along: number): void => {
    const hub =
      axis === 'y'
        ? b.vertex(cx, along, cz)
        : axis === 'z'
          ? b.vertex(cx, cy, along)
          : b.vertex(along, cy, cz);
    for (let i = 0; i < loop.length; i += 1) {
      b.tri(loop[i]!, loop[(i + 1) % loop.length]!, hub);
    }
  };
  if (options.capStart) cap(loops[0]!, profile[0]![0]);
  if (options.capEnd) cap(loops[loops.length - 1]!, profile[profile.length - 1]![0]);
}

/** Rectangular-section strut between two arbitrary 3D points (tapered ends). */
function addStrut(
  b: MeshBuilder,
  x0: number,
  y0: number,
  z0: number,
  x1: number,
  y1: number,
  z1: number,
  w0: number,
  d0: number,
  w1: number,
  d1: number,
): void {
  const ax = x1 - x0;
  const ay = y1 - y0;
  const az = z1 - z0;
  const len = Math.hypot(ax, ay, az) || 1;
  const dx = ax / len;
  const dy = ay / len;
  const dz = az / len;

  // Reference axis least aligned with the strut direction.
  let hx = 0;
  let hy = 1;
  let hz = 0;
  if (Math.abs(dy) > 0.9) {
    hx = 1;
    hy = 0;
    hz = 0;
  }
  let ux = dy * hz - dz * hy;
  let uy = dz * hx - dx * hz;
  let uz = dx * hy - dy * hx;
  const ul = Math.hypot(ux, uy, uz) || 1;
  ux /= ul;
  uy /= ul;
  uz /= ul;
  const vx = dy * uz - dz * uy;
  const vy = dz * ux - dx * uz;
  const vz = dx * uy - dy * ux;

  const ringAt = (x: number, y: number, z: number, w: number, d: number): number[] => [
    b.vertex(
      x - ux * w * 0.5 - vx * d * 0.5,
      y - uy * w * 0.5 - vy * d * 0.5,
      z - uz * w * 0.5 - vz * d * 0.5,
    ),
    b.vertex(
      x + ux * w * 0.5 - vx * d * 0.5,
      y + uy * w * 0.5 - vy * d * 0.5,
      z + uz * w * 0.5 - vz * d * 0.5,
    ),
    b.vertex(
      x + ux * w * 0.5 + vx * d * 0.5,
      y + uy * w * 0.5 + vy * d * 0.5,
      z + uz * w * 0.5 + vz * d * 0.5,
    ),
    b.vertex(
      x - ux * w * 0.5 + vx * d * 0.5,
      y - uy * w * 0.5 + vy * d * 0.5,
      z - uz * w * 0.5 + vz * d * 0.5,
    ),
  ];

  const a = ringAt(x0, y0, z0, w0, d0);
  const c = ringAt(x1, y1, z1, w1, d1);
  for (let side = 0; side < 4; side += 1) {
    const next = (side + 1) % 4;
    b.quad(a[side]!, a[next]!, c[next]!, c[side]!, true);
  }
  b.quad(a[0]!, a[1]!, a[2]!, a[3]!, true);
  b.quad(c[0]!, c[1]!, c[2]!, c[3]!, true);
}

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

function buildTripod(): MeshData {
  const b = new MeshBuilder();

  // Head plate: lower collar → wide plate → stepped top seat for the alidade.
  lathe(
    b,
    'y',
    [0, 0, 0],
    [
      [3.54, 0.5],
      [3.66, 0.74],
      [3.86, 0.74],
      [3.94, 0.6],
      [4.0, 0.6],
    ],
    28,
    { capStart: true, capEnd: true },
  );

  // Centre spreader hub under the head.
  const hubY = 1.55;
  const hubR = 0.15;
  lathe(
    b,
    'y',
    [0, 0, 0],
    [
      [hubY - 0.08, hubR],
      [hubY + 0.08, hubR],
    ],
    12,
    { capStart: true, capEnd: true },
  );

  for (const angle of LEG_ANGLES) {
    const ux = Math.cos(angle);
    const uz = Math.sin(angle);
    const topX = ux * 0.42;
    const topZ = uz * 0.42;
    const topY = 3.66;
    const footX = ux * 1.5;
    const footZ = uz * 1.5;
    const footY = 0.1;
    const at = (t: number): readonly [number, number, number] => [
      topX + (footX - topX) * t,
      topY + (footY - topY) * t,
      topZ + (footZ - topZ) * t,
    ];

    // Tapered wooden leg.
    addStrut(b, topX, topY, topZ, footX, footY, footZ, 0.21, 0.21, 0.13, 0.13);

    // Sliding clamp collar around the leg.
    const p1 = at(0.36);
    const p2 = at(0.46);
    addStrut(b, p1[0], p1[1], p1[2], p2[0], p2[1], p2[2], 0.27, 0.26, 0.27, 0.26);

    // Spreader arm from the leg to the centre hub.
    const pb = at(0.42);
    addStrut(b, pb[0], pb[1], pb[2], ux * hubR, hubY, uz * hubR, 0.07, 0.06, 0.07, 0.06);

    // Metal foot shoe.
    addStrut(b, footX, footY + 0.02, footZ, footX, -0.02, footZ, 0.1, 0.1, 0.03, 0.03);
  }

  return b.build();
}

function buildAlidade(): MeshData {
  const b = new MeshBuilder();

  // Tribrach disc (base of the rotating part).
  lathe(
    b,
    'y',
    [0, 0, 0],
    [
      [0, 0.62],
      [0.1, 0.66],
      [0.16, 0.56],
      [0.22, 0.56],
    ],
    28,
    { capStart: true, capEnd: true },
  );

  // Three leveling foot screws under the tribrach.
  for (let k = 0; k < 3; k += 1) {
    const angle = (30 + k * 120) * DEG;
    const sx = Math.cos(angle) * 0.5;
    const sz = Math.sin(angle) * 0.5;
    lathe(
      b,
      'y',
      [sx, 0, sz],
      [
        [-0.2, 0.08],
        [-0.12, 0.11],
        [-0.02, 0.11],
        [0, 0.08],
      ],
      12,
      { capStart: true },
    );
  }

  // Graduated horizontal circle: rim band + radial ticks on its upper face.
  lathe(
    b,
    'y',
    [0, 0, 0],
    [
      [0.2, 0.94],
      [0.2, 0.82],
      [0.28, 0.82],
      [0.28, 0.94],
    ],
    32,
    { closed: true },
  );
  for (let k = 0; k < 24; k += 1) {
    const angle = (k / 24) * TAU;
    const ux = Math.cos(angle);
    const uz = Math.sin(angle);
    const major = k % 3 === 0;
    const r0 = major ? 0.78 : 0.84;
    const w = major ? 0.045 : 0.028;
    addStrut(b, ux * r0, 0.295, uz * r0, ux * 0.92, 0.295, uz * 0.92, w, 0.02, w, 0.02);
  }

  // Tiny maker's plate on the front edge of the base.
  addBox(b, 0, 0.1, 0.64, 0.36, 0.12, 0.06);

  // Two standards + bearing housings that carry the trunnion axis.
  for (const side of [-1, 1] as const) {
    addBox(b, side * 0.66, 0.3, 0, 0.44, 0.16, 0.64);
    addStrut(b, side * 0.66, 0.3, 0, side * 0.6, 1.76, 0, 0.5, 0.28, 0.3, 0.2);
    lathe(
      b,
      'x',
      [0, PIVOT_Y, 0],
      side > 0
        ? [
            [0.52, 0.25],
            [0.74, 0.25],
          ]
        : [
            [-0.74, 0.25],
            [-0.52, 0.25],
          ],
      18,
      { capStart: true, capEnd: true },
    );
  }

  // Carrying handle bridging the standards.
  for (const side of [-1, 1] as const) {
    addStrut(b, side * 0.6, 1.76, 0, side * 0.6, 2.0, 0, 0.14, 0.12, 0.14, 0.12);
  }
  addStrut(b, -0.62, 2.02, 0, 0.62, 2.02, 0, 0.16, 0.13, 0.16, 0.13);

  // Vertical circle on the left side, outside the left standard.
  const vcX = -0.88;
  lathe(
    b,
    'x',
    [0, PIVOT_Y, 0],
    [
      [vcX, 0.46],
      [vcX, 0.38],
      [vcX + 0.08, 0.38],
      [vcX + 0.08, 0.46],
    ],
    26,
    { closed: true },
  );
  lathe(
    b,
    'x',
    [0, PIVOT_Y, 0],
    [
      [vcX, 0.38],
      [vcX, 0.24],
      [vcX, 0.1],
    ],
    24,
  );
  lathe(
    b,
    'x',
    [0, PIVOT_Y, 0],
    [
      [vcX - 0.1, 0.12],
      [vcX + 0.04, 0.12],
    ],
    14,
    { capStart: true },
  );
  for (let k = 0; k < 16; k += 1) {
    const angle = (k / 16) * TAU;
    const uy = Math.cos(angle);
    const uz = Math.sin(angle);
    const major = k % 4 === 0;
    const r0 = major ? 0.27 : 0.31;
    const w = major ? 0.04 : 0.026;
    addStrut(
      b,
      vcX - 0.012,
      PIVOT_Y + uy * r0,
      uz * r0,
      vcX - 0.012,
      PIVOT_Y + uy * 0.37,
      uz * 0.37,
      w,
      0.02,
      w,
      0.02,
    );
  }

  // Horizontal clamp and tangent knobs on the front.
  lathe(
    b,
    'z',
    [0.4, 0.42, 0],
    [
      [0.48, 0.1],
      [0.66, 0.1],
      [0.66, 0.15],
      [0.74, 0.15],
    ],
    12,
    { capEnd: true },
  );
  lathe(
    b,
    'z',
    [-0.44, 0.44, 0],
    [
      [0.48, 0.09],
      [0.62, 0.09],
      [0.62, 0.13],
    ],
    12,
    { capEnd: true },
  );

  return b.build();
}

function buildTelescope(): MeshData {
  const b = new MeshBuilder();

  // Trunnion stubs that seat into the standards' bearings.
  lathe(
    b,
    'x',
    [0, 0, 0],
    [
      [-0.78, 0.15],
      [-0.26, 0.15],
    ],
    14,
    { capStart: true, capEnd: true },
  );
  lathe(
    b,
    'x',
    [0, 0, 0],
    [
      [0.26, 0.15],
      [0.78, 0.15],
    ],
    14,
    { capStart: true, capEnd: true },
  );

  // Main tube → objective hood → front bezel → recessed lens rings.
  lathe(
    b,
    'z',
    [0, 0, 0],
    [
      [-0.86, 0.26],
      [-0.8, 0.3],
      [-0.5, 0.3],
      [0.5, 0.3],
      [0.8, 0.34],
      [1.14, 0.36],
      [1.14, 0.3],
      [0.98, 0.3],
      [0.98, 0.24],
      [0.98, 0.12],
    ],
    24,
    { capEnd: true },
  );

  // Eyepiece barrel + eyecup.
  lathe(
    b,
    'z',
    [0, 0, 0],
    [
      [-1.34, 0.18],
      [-1.26, 0.18],
      [-1.26, 0.14],
      [-1.08, 0.14],
      [-1.08, 0.17],
      [-0.86, 0.17],
      [-0.86, 0.26],
    ],
    18,
    { capStart: true },
  );

  // Focusing knobs on both sides of the tube.
  lathe(
    b,
    'x',
    [0, 0, -0.52],
    [
      [0.28, 0.12],
      [0.46, 0.12],
      [0.46, 0.17],
      [0.54, 0.17],
    ],
    14,
    { capEnd: true },
  );
  lathe(
    b,
    'x',
    [0, 0, -0.52],
    [
      [-0.54, 0.17],
      [-0.46, 0.17],
      [-0.46, 0.12],
      [-0.28, 0.12],
    ],
    14,
    { capStart: true },
  );

  // Finder scope on top, held by two brackets.
  lathe(
    b,
    'z',
    [0, 0.42, 0],
    [
      [-0.52, 0.09],
      [0.42, 0.1],
      [0.5, 0.14],
      [0.5, 0.08],
      [0.42, 0.08],
    ],
    12,
    { capStart: true, capEnd: true },
  );
  for (const z of [-0.3, 0.24]) {
    addStrut(b, 0, 0.27, z, 0, 0.35, z, 0.16, 0.07, 0.12, 0.06);
  }

  return b.build();
}

export function buildTheodolite(): TheodoliteModel {
  const tripod = buildTripod();
  const alidade = buildAlidade();
  const telescope = buildTelescope();
  const vertexCount =
    tripod.positions.length / 3 + alidade.positions.length / 3 + telescope.positions.length / 3;
  const triangleCount =
    tripod.triangles.length / 3 + alidade.triangles.length / 3 + telescope.triangles.length / 3;
  return { tripod, alidade, telescope, vertexCount, triangleCount };
}

/** Global tilt + yaw pose, identical to the recorder/cassette convention. */
function posePoint(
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

/**
 * Apply the instrument's standing pose plus its own aiming motion:
 * the alidade pans gently around the vertical axis and the telescope nods
 * slowly on its trunnion — it surveys, it never spins like a turntable.
 */
export function writeTheodoliteWorld(
  model: TheodoliteModel,
  azimuth: number,
  pitch: number,
  spin: number,
  out: Float32Array,
): void {
  const tilt = -0.1 + pitch * 0.1;
  const ct = Math.cos(tilt);
  const st = Math.sin(tilt);
  const yaw = -0.16 + Math.sin((azimuth - 18 * DEG) * 1.5) * 0.3;
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);

  // Slow survey sweep: pan around the station, nod the tube up and down.
  const aim = Math.sin(spin * 2.2) * 0.42;
  const ca = Math.cos(aim);
  const sa = Math.sin(aim);
  const nod = 0.1 + Math.sin(spin * 1.55 + 0.6) * 0.16;
  const cn = Math.cos(nod);
  const sn = Math.sin(nod);

  // 1. Tripod stays planted in the local frame.
  const tripod = model.tripod.positions;
  for (let i = 0; i < tripod.length; i += 3) {
    const [wx, wy, wz] = posePoint(tripod[i]!, tripod[i + 1]!, tripod[i + 2]!, ct, st, cy, sy);
    out[i] = wx;
    out[i + 1] = wy;
    out[i + 2] = wz;
  }

  // 2. Alidade rotates about the vertical axis on top of the tripod head.
  let offset = tripod.length;
  const alidade = model.alidade.positions;
  for (let i = 0; i < alidade.length; i += 3) {
    const x = alidade[i]!;
    const y = alidade[i + 1]! + ALIDADE_Y;
    const z = alidade[i + 2]!;
    const ax = x * ca + z * sa;
    const az = -x * sa + z * ca;
    const [wx, wy, wz] = posePoint(ax, y, az, ct, st, cy, sy);
    const o = offset + i;
    out[o] = wx;
    out[o + 1] = wy;
    out[o + 2] = wz;
  }

  // 3. Telescope nods about the trunnion axis, carried by the alidade.
  offset += alidade.length;
  const tube = model.telescope.positions;
  for (let i = 0; i < tube.length; i += 3) {
    const x = tube[i]!;
    const y0 = tube[i + 1]!;
    const z0 = tube[i + 2]!;
    const ny = y0 * cn - z0 * sn + PIVOT_Y;
    const nz = y0 * sn + z0 * cn;
    const ax = x * ca + nz * sa;
    const az = -x * sa + nz * ca;
    const [wx, wy, wz] = posePoint(ax, ny + ALIDADE_Y, az, ct, st, cy, sy);
    const o = offset + i;
    out[o] = wx;
    out[o + 1] = wy;
    out[o + 2] = wz;
  }
}
