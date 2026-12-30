/**
 * Article → signal terrain.
 *
 * Deterministic, dependency-free generator that turns an article's own parts
 * into a relief contour map:
 *
 *   1. Title, tags, section headings and body tokens are tokenised (CJK
 *      bigrams + latin words). Each token becomes a spectral plane wave whose
 *      direction / frequency / phase come from a hash of that token, weighted
 *      by where it appears (title > tags > headings > excerpt > body).
 *   2. Every section adds a rotated anisotropic massif whose position, size
 *      and amplitude come from its heading hash + section length. The excerpt
 *      adds a broad plateau.
 *   3. Multi-octave value noise and a ridged octave supply natural erosion;
 *      a low-frequency domain warp keeps the result organic.
 *   4. Terraced contour plateaus, upper-left hillshade, contour lines, grain.
 *   5. A "signal river" follows steepest descent on a blurred copy of the
 *      field from the strongest peaks to the map edge, then is carved back
 *      into the height field as an eroded channel that widens downstream, so
 *      hillshade, crevices and contour bands all wrap around it; only a faint
 *      klein tint is mixed into the channel bed.
 *
 * Same article + same options => byte-identical pixels, on server or client.
 */

export interface TerrainSection {
  heading: string;
  text: string;
}

export interface TerrainArticle {
  id: string;
  title: string;
  tags: readonly string[];
  excerpt: string;
  sections: readonly TerrainSection[];
}

export interface TerrainPeak {
  /** Normalised map coordinates, 0..1. */
  x: number;
  y: number;
  height: number;
}

export interface TerrainField {
  width: number;
  height: number;
  /** Normalised heights in 0..1, row-major. */
  data: Float32Array;
  peaks: TerrainPeak[];
  levels: number;
  tokens: string[];
}

export interface SignalRiver {
  points: readonly (readonly [number, number])[];
  /** 0..1, relative visual weight of the river. */
  strength: number;
}

export interface TerrainOptions {
  width?: number;
  height?: number;
}

export interface TerrainResult {
  width: number;
  height: number;
  /** RGBA pixels, ready for `ImageData`. */
  pixels: Uint8ClampedArray;
  rivers: SignalRiver[];
  levels: number;
  tokens: string[];
  /** FNV-1a of the pixel buffer + rivers — useful for debugging uniqueness. */
  signature: string;
}

const TAU = Math.PI * 2;
const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const smoothstep = (a: number, b: number, v: number) => {
  const t = clamp((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

function fnv1a(text: string, seed = 0x811c9dc5): number {
  let hash = seed >>> 0;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function hash01(text: string): number {
  return (fnv1a(text) >>> 0) / 4294967296;
}

function hash2(a: number, b: number, salt: number): number {
  let h = Math.imul(a | 0, 0x27d4eb2d) ^ Math.imul(b | 0, 0x165667b1) ^ (salt | 0);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Smooth 2D value noise in 0..1, seeded via a permutation table. */
function createValueNoise(seed: number): (x: number, y: number) => number {
  const random = mulberry32(seed);
  const perm = new Uint16Array(512);
  const values = new Float32Array(256);
  for (let i = 0; i < 256; i += 1) {
    perm[i] = i;
    values[i] = random();
  }
  for (let i = 255; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    const tmp = perm[i]!;
    perm[i] = perm[j]!;
    perm[j] = tmp;
  }
  for (let i = 0; i < 256; i += 1) perm[i + 256] = perm[i]!;

  const at = (xi: number, yi: number): number => values[(perm[xi & 255]! + perm[yi & 255]!) & 255]!;

  return (x: number, y: number): number => {
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    const xf = x - xi;
    const yf = y - yi;
    const u = xf * xf * (3 - 2 * xf);
    const v = yf * yf * (3 - 2 * yf);
    const a = at(xi, yi);
    const b = at(xi + 1, yi);
    const c = at(xi, yi + 1);
    const d = at(xi + 1, yi + 1);
    return lerp(lerp(a, b, u), lerp(c, d, u), v);
  };
}

/** CJK bigrams + latin words + numbers, with chunk weighting. */
function tokenize(text: string): string[] {
  const matches = text.toLowerCase().match(/[a-z][a-z0-9]{2,}|[0-9]+|[\u4e00-\u9fff]+/g) ?? [];
  const tokens: string[] = [];
  for (const piece of matches) {
    if (/^[\u4e00-\u9fff]/.test(piece)) {
      if (piece.length <= 2) tokens.push(piece);
      for (let i = 0; i < piece.length - 1; i += 1) tokens.push(piece.slice(i, i + 2));
    } else if (piece.length >= 3) {
      tokens.push(piece);
    }
  }
  return tokens;
}

interface SpectralWave {
  token: string;
  weight: number;
  angle: number;
  frequency: number;
  phase: number;
}

interface Massif {
  cx: number;
  cy: number;
  axisA: number;
  axisB: number;
  cos: number;
  sin: number;
  amplitude: number;
}

function cosineAt(wave: SpectralWave, dx: number, dy: number): number {
  return (
    wave.weight *
    Math.cos(
      TAU * wave.frequency * (dx * Math.cos(wave.angle) + dy * Math.sin(wave.angle)) + wave.phase,
    )
  );
}

function collectWaves(article: TerrainArticle): SpectralWave[] {
  const weights = new Map<string, number>();
  const add = (text: string, weight: number) => {
    for (const token of tokenize(text)) {
      weights.set(token, (weights.get(token) ?? 0) + weight);
    }
  };
  add(article.title, 3.4);
  for (const tag of article.tags) add(tag, 2.5);
  add(article.excerpt, 1.6);
  for (const section of article.sections) {
    add(section.heading, 2.3);
    add(section.text, 1);
  }

  const ranked = [...weights.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 14);
  const raw = ranked.map(([token, weight]) => ({
    token,
    amplitude: Math.sqrt(weight),
    angle: hash01(`${article.id}:wave-angle:${token}`) * TAU,
    frequency: 1.7 + hash01(`${article.id}:wave-freq:${token}`) * 3.1,
    phase: hash01(`${article.id}:wave-phase:${token}`) * TAU,
  }));
  const total = raw.reduce((sum, item) => sum + item.amplitude, 0) || 1;
  return raw.map((item) => ({
    token: item.token,
    weight: item.amplitude / total,
    angle: item.angle,
    frequency: item.frequency,
    phase: item.phase,
  }));
}

function collectMassifs(article: TerrainArticle, aspect: number): Massif[] {
  const massifs: Massif[] = [];
  const place = (key: string, amplitude: number, broad: boolean) => {
    const cx = (hash01(`${article.id}:peak-x:${key}`) - 0.5) * aspect * 0.62;
    const cy = (hash01(`${article.id}:peak-y:${key}`) - 0.5) * 0.62;
    const s1 = broad
      ? 0.15 + hash01(`${article.id}:peak-a:${key}`) * 0.13
      : 0.12 + hash01(`${article.id}:peak-a:${key}`) * 0.12;
    const s2 = s1 * (0.36 + hash01(`${article.id}:peak-b:${key}`) * 0.56);
    const rot = hash01(`${article.id}:peak-rot:${key}`) * Math.PI;
    massifs.push({
      cx,
      cy,
      axisA: s1,
      axisB: s2,
      cos: Math.cos(rot),
      sin: Math.sin(rot),
      amplitude,
    });
  };

  article.sections.forEach((section, index) => {
    const lengthBoost = clamp(Math.log(1 + section.text.length / 28) / 2.4, 0.3, 1);
    const priority = index === 0 ? 0.1 : 0;
    place(`section-${index}`, 0.46 + 0.24 * lengthBoost + priority, false);
  });
  place('excerpt', 0.24, true);

  // Eroded channels: elongated negative massifs carve dark river valleys.
  for (let v = 0; v < 2; v += 1) {
    const cx = (hash01(`${article.id}:valley-x:${v}`) - 0.5) * aspect * 0.72;
    const cy = (hash01(`${article.id}:valley-y:${v}`) - 0.5) * 0.72;
    const s1 = 0.048 + hash01(`${article.id}:valley-a:${v}`) * 0.052;
    const s2 = 0.2 + hash01(`${article.id}:valley-b:${v}`) * 0.18;
    const rot = hash01(`${article.id}:valley-rot:${v}`) * Math.PI;
    massifs.push({
      cx,
      cy,
      axisA: s1,
      axisB: s2,
      cos: Math.cos(rot),
      sin: Math.sin(rot),
      amplitude: -(0.3 + hash01(`${article.id}:valley-amp:${v}`) * 0.2),
    });
  }
  return massifs;
}

export function buildTerrainField(
  article: TerrainArticle,
  width = 320,
  height = 400,
): TerrainField {
  const aspect = width / height;
  const waves = collectWaves(article);
  const massifs = collectMassifs(article, aspect);
  const seed = fnv1a(`${article.id}:terrain`);
  const noise = createValueNoise(seed);
  const detailNoise = createValueNoise(seed ^ 0x9e3779b9);
  const levels = 11 + article.sections.length * 2;

  const raw = new Float32Array(width * height);
  const ex = (hash01(`${article.id}:excerpt-x`) - 0.5) * aspect * 0.5;
  const ey = (hash01(`${article.id}:excerpt-y`) - 0.5) * 0.5;

  let min = Infinity;
  let max = -Infinity;

  for (let r = 0; r < height; r += 1) {
    const v = r / (height - 1) - 0.5;
    for (let c = 0; c < width; c += 1) {
      const u = (c / (width - 1) - 0.5) * aspect;

      // Low-frequency organic domain warp.
      const wx = u + (noise(c * 0.011 + 3.1, r * 0.011 + 7.7) - 0.5) * 0.2;
      const wy = v + (noise(c * 0.011 + 19.4, r * 0.011 + 2.3) - 0.5) * 0.2;

      let spectral = 0;
      for (const wave of waves) spectral += cosineAt(wave, wx, wy);

      let masses = 0;
      for (const massif of massifs) {
        const dx = wx - massif.cx;
        const dy = wy - massif.cy;
        const a = (dx * massif.cos + dy * massif.sin) / massif.axisA;
        const b = (-dx * massif.sin + dy * massif.cos) / massif.axisB;
        const d2 = a * a + b * b;
        if (d2 < 22) masses += massif.amplitude * Math.exp(-0.5 * d2);
      }

      // Broad excerpt plateau.
      const pdx = (wx - ex) / 0.34;
      const pdy = (wy - ey) / (0.34 * 0.8);
      const plateau = 0.3 * Math.exp(-0.5 * (pdx * pdx + pdy * pdy));

      // fBm + ridged noise.
      let fbm = 0;
      let amp = 0.52;
      let freq = 2.15;
      for (let octave = 0; octave < 5; octave += 1) {
        fbm += (noise(wx * freq + 13.7 * octave, wy * freq + 5.3 * octave) - 0.5) * 2 * amp;
        amp *= 0.54;
        freq *= 2.04;
      }
      const ridgeA = 1 - Math.abs(2 * detailNoise(wx * 2.5 + 11.1, wy * 2.5 + 4.9) - 1);
      const ridgeB = 1 - Math.abs(2 * detailNoise(wx * 4.9 + 29.3, wy * 4.9 + 17.2) - 1);
      const ridgeC = 1 - Math.abs(2 * detailNoise(wx * 9.1 + 7.3, wy * 9.1 + 24.6) - 1);
      const ridged = ridgeA * 0.5 + ridgeB * 0.3 + ridgeC * 0.2 - 0.55;

      const value = 0.44 * spectral + 0.38 * fbm + 0.27 * ridged + 0.86 * masses + 0.8 * plateau;
      raw[r * width + c] = value;
      if (value < min) min = value;
      if (value > max) max = value;
    }
  }

  const span = max - min || 1;
  for (let i = 0; i < raw.length; i += 1) {
    const normalized = (raw[i]! - min) / span;
    raw[i] = clamp((normalized - 0.5) * 1.16 + 0.5, 0, 1);
  }

  const peaks: TerrainPeak[] = massifs.slice(0, 3).map((massif) => {
    const c = clamp(Math.round((massif.cx / aspect + 0.5) * (width - 1)), 0, width - 1);
    const r = clamp(Math.round((massif.cy + 0.5) * (height - 1)), 0, height - 1);
    let peakHeight = 0;
    let px = c;
    let py = r;
    for (let rr = Math.max(0, r - 14); rr <= Math.min(height - 1, r + 14); rr += 2) {
      for (let cc = Math.max(0, c - 14); cc <= Math.min(width - 1, c + 14); cc += 2) {
        const value = raw[rr * width + cc]!;
        if (value > peakHeight) {
          peakHeight = value;
          px = cc;
          py = rr;
        }
      }
    }
    return { x: px / (width - 1), y: py / (height - 1), height: peakHeight };
  });
  peaks.sort((a, b) => b.height - a.height);

  return {
    width,
    height,
    data: raw,
    peaks,
    levels,
    tokens: waves.map((wave) => wave.token),
  };
}

function blurField(
  data: Float32Array,
  width: number,
  height: number,
  passes: number,
): Float32Array {
  let src: Float32Array<ArrayBufferLike> = data;
  let dst: Float32Array<ArrayBufferLike> = new Float32Array(data.length);
  for (let pass = 0; pass < passes; pass += 1) {
    for (let r = 0; r < height; r += 1) {
      const up = Math.max(0, r - 1);
      const down = Math.min(height - 1, r + 1);
      for (let c = 0; c < width; c += 1) {
        const left = Math.max(0, c - 1);
        const right = Math.min(width - 1, c + 1);
        dst[r * width + c] =
          (src[up * width + c]! +
            src[down * width + c]! +
            src[r * width + left]! +
            src[r * width + right]!) *
            0.2 +
          src[r * width + c]! * 0.2;
      }
    }
    const tmp = src;
    src = dst;
    dst = tmp;
  }
  return src;
}

function sampleField(
  field: Float32Array,
  width: number,
  height: number,
  x: number,
  y: number,
): number {
  const fx = clamp(x, 0, 1) * (width - 1);
  const fy = clamp(y, 0, 1) * (height - 1);
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const x1 = Math.min(width - 1, x0 + 1);
  const y1 = Math.min(height - 1, y0 + 1);
  const tx = fx - x0;
  const ty = fy - y0;
  return lerp(
    lerp(field[y0 * width + x0]!, field[y0 * width + x1]!, tx),
    lerp(field[y1 * width + x0]!, field[y1 * width + x1]!, tx),
    ty,
  );
}

function nearestEdgeDirection(x: number, y: number): [number, number] {
  const left = x;
  const right = 1 - x;
  const top = y;
  const bottom = 1 - y;
  const nearest = Math.min(left, right, top, bottom);
  if (nearest === left) return [-1, 0];
  if (nearest === right) return [1, 0];
  if (nearest === top) return [0, -1];
  return [0, 1];
}

/**
 * Steepest descent on a blurred height field, with a lateral meander. When a
 * basin is reached the walker follows the nearest edge so every river spans
 * a useful length of the card.
 */
function traceRiverFrom(
  field: Float32Array,
  width: number,
  height: number,
  start: TerrainPeak,
  articleId: string,
  index: number,
): [number, number][] {
  const points: [number, number][] = [];
  const phase = hash01(`${articleId}:river-phase:${index}`) * TAU;
  const meander = 0.36 + hash01(`${articleId}:river-meander:${index}`) * 0.24;
  const stepSize = 0.0062;
  let x = start.x;
  let y = start.y;
  let exiting = false;
  let exitX = 0;
  let exitY = 0;
  let anchorX = x;
  let anchorY = y;

  // Seed a downhill direction by probing a small ring around the summit.
  let dirX = 1;
  let dirY = 0;
  let best = Infinity;
  for (let probe = 0; probe < 12; probe += 1) {
    const angle = (probe / 12) * TAU;
    const px = clamp(x + Math.cos(angle) * 0.035, 0.01, 0.99);
    const py = clamp(y + Math.sin(angle) * 0.035, 0.01, 0.99);
    const value = sampleField(field, width, height, px, py);
    if (value < best) {
      best = value;
      dirX = Math.cos(angle);
      dirY = Math.sin(angle);
    }
  }

  for (let step = 0; step < 460; step += 1) {
    points.push([x, y]);
    if (step > 8 && (x <= 0.014 || x >= 0.986 || y <= 0.014 || y >= 0.986)) break;

    // If the walker circles a saddle for 24 steps, leave toward the nearest edge.
    if (!exiting && step > 0 && step % 24 === 0) {
      if (Math.hypot(x - anchorX, y - anchorY) < 0.028) {
        const edge = nearestEdgeDirection(x, y);
        exitX = edge[0];
        exitY = edge[1];
        exiting = true;
      }
      anchorX = x;
      anchorY = y;
    }

    if (!exiting) {
      const eps = 0.014;
      const gx =
        (sampleField(field, width, height, x + eps, y) -
          sampleField(field, width, height, x - eps, y)) /
        (2 * eps);
      const gy =
        (sampleField(field, width, height, x, y + eps) -
          sampleField(field, width, height, x, y - eps)) /
        (2 * eps);
      const gLen = Math.hypot(gx, gy);

      if (gLen > 0.045) {
        const targetX = -gx / gLen;
        const targetY = -gy / gLen;
        let mixX = dirX * 0.46 + targetX * 0.54;
        let mixY = dirY * 0.46 + targetY * 0.54;
        const mixLen = Math.hypot(mixX, mixY) || 1;
        mixX /= mixLen;
        mixY /= mixLen;

        // Natural river bends: two sine harmonics.
        const bend =
          Math.sin(step * 0.105 + phase) * meander +
          Math.sin(step * 0.039 + phase * 2.1) * meander * 0.55;
        const nextDirX = mixX * Math.cos(bend) - mixY * Math.sin(bend);
        const nextDirY = mixX * Math.sin(bend) + mixY * Math.cos(bend);
        dirX = lerp(dirX, nextDirX, 0.62);
        dirY = lerp(dirY, nextDirY, 0.62);
        const dl = Math.hypot(dirX, dirY) || 1;
        dirX /= dl;
        dirY /= dl;
      } else {
        const edge = nearestEdgeDirection(x, y);
        exitX = edge[0];
        exitY = edge[1];
        exiting = true;
      }
    }

    if (exiting) {
      // Slide out of the basin along the chosen edge normal with a gentle wobble.
      const wobble = Math.sin(step * 0.15 + phase * 1.7) * 0.58;
      dirX = exitX * Math.cos(wobble) - exitY * Math.sin(wobble);
      dirY = exitX * Math.sin(wobble) + exitY * Math.cos(wobble);
    }

    const inset = 0.008;
    x = clamp(x + dirX * stepSize, inset, 1 - inset);
    y = clamp(y + dirY * stepSize, inset, 1 - inset);
  }
  return points;
}

function traceRivers(field: TerrainField, articleId: string): SignalRiver[] {
  const soft = blurField(field.data, field.width, field.height, 4);
  const rivers: SignalRiver[] = [];
  const chosen: TerrainPeak[] = [];
  for (const peak of field.peaks) {
    if (chosen.some((other) => Math.hypot(other.x - peak.x, other.y - peak.y) < 0.16)) continue;
    chosen.push(peak);
    if (chosen.length >= 2) break;
  }
  chosen.forEach((peak, index) => {
    const points = traceRiverFrom(soft, field.width, field.height, peak, articleId, index);
    if (points.length > 8) {
      rivers.push({
        points,
        strength: index === 0 ? 1 : 0.62,
      });
    }
  });
  return rivers;
}

/** Water ink for the carved river bed — International Klein Blue (#002fa7). */
const RIVER_TINT_RGB = [0, 47, 167] as const;
const RIVER_TINT_ALPHA = 0.42;

/**
 * Carves each traced river back into the height field as an eroded channel
 * that widens and deepens downstream. Everything downstream of this point —
 * terraced contour bands, hillshade, crevice darkening, grain and the mosaic
 * patches — then treats the river as real relief instead of a line on top.
 * Returns a narrow 0..1 wet mask for the faint tint on the channel bed.
 */
function carveRiverChannels(
  data: Float32Array,
  rivers: readonly SignalRiver[],
  width: number,
  height: number,
): Float32Array {
  const wet = new Float32Array(width * height);
  const depth = new Float32Array(width * height);
  for (const river of rivers) {
    const pts = river.points;
    if (pts.length < 2) continue;
    const weight = river.strength;
    const last = pts.length - 1;
    for (let i = 0; i < last; i += 1) {
      const ax = pts[i]![0] * width;
      const ay = pts[i]![1] * height;
      const bx = pts[i + 1]![0] * width;
      const by = pts[i + 1]![1] * height;
      const s = i / last;
      const sigma = 1.5 + 6.5 * Math.pow(s, 0.8);
      const groove = (0.055 + 0.085 * Math.pow(s, 0.7)) * weight;
      const reach = sigma * 2.6;
      const x0 = Math.max(0, Math.floor(Math.min(ax, bx) - reach));
      const x1 = Math.min(width - 1, Math.ceil(Math.max(ax, bx) + reach));
      const y0 = Math.max(0, Math.floor(Math.min(ay, by) - reach));
      const y1 = Math.min(height - 1, Math.ceil(Math.max(ay, by) + reach));
      const dx = bx - ax;
      const dy = by - ay;
      const len2 = dx * dx + dy * dy || 1;
      const inv = 1 / (2 * sigma * sigma);
      for (let y = y0; y <= y1; y += 1) {
        for (let x = x0; x <= x1; x += 1) {
          const t = clamp(((x + 0.5 - ax) * dx + (y + 0.5 - ay) * dy) / len2, 0, 1);
          const ddx = x + 0.5 - (ax + dx * t);
          const ddy = y + 0.5 - (ay + dy * t);
          const d2 = ddx * ddx + ddy * ddy;
          if (d2 > reach * reach) continue;
          const g = Math.exp(-d2 * inv);
          const idx = y * width + x;
          const dv = groove * g;
          if (dv > depth[idx]!) depth[idx] = dv;
          const g2 = g * g;
          const wv = g2 * g2 * weight;
          if (wv > wet[idx]!) wet[idx] = wv;
        }
      }
    }
  }
  for (let i = 0; i < data.length; i += 1) {
    if (depth[i]! > 0) data[i] = Math.max(0.012, data[i]! - depth[i]!);
  }
  return wet;
}

export function renderSignalTerrain(
  article: TerrainArticle,
  options: TerrainOptions = {},
): TerrainResult {
  const width = options.width ?? 320;
  const height = options.height ?? 400;
  const field = buildTerrainField(article, width, height);
  const { data: h, levels } = field;
  const seed = fnv1a(`${article.id}:shade`);

  // Rivers are traced before terracing (so they follow the smooth gradient)
  // and then carved into the field itself.
  const rivers = traceRivers(field, article.id);
  const wet = carveRiverChannels(h, rivers, width, height);

  // Terrace the field: flat paper-like plateaus, steep risers.
  const terraced = new Float32Array(h.length);
  for (let i = 0; i < h.length; i += 1) {
    const value = h[i]!;
    const t = value * levels;
    const q = Math.floor(t);
    const f = t - q;
    const stepped = (q + smoothstep(0.3, 0.7, f)) / levels;
    terraced[i] = value * 0.38 + stepped * 0.62;
  }

  // "Data corruption" patches: small pixelated fragments near the card edges,
  // where terrain heights are sampled in coarse blocks instead of smooth pixels.
  const patches: { x: number; y: number; rx: number; ry: number; density: number }[] = [];
  const patchRoll = hash01(`${article.id}:patch-count`);
  const patchCount = patchRoll > 0.78 ? 2 : patchRoll > 0.26 ? 1 : 0;
  for (let p = 0; p < patchCount; p += 1) {
    const sideX = hash01(`${article.id}:patch-side-x:${p}`) > 0.5;
    const sideY = hash01(`${article.id}:patch-side-y:${p}`) > 0.5;
    patches.push({
      x: sideX
        ? 0.98 - hash01(`${article.id}:patch-x:${p}`) * 0.18
        : 0.02 + hash01(`${article.id}:patch-x:${p}`) * 0.18,
      y: sideY
        ? 0.98 - hash01(`${article.id}:patch-y:${p}`) * 0.2
        : 0.02 + hash01(`${article.id}:patch-y:${p}`) * 0.2,
      rx: 0.1 + hash01(`${article.id}:patch-rx:${p}`) * 0.1,
      ry: 0.075 + hash01(`${article.id}:patch-ry:${p}`) * 0.075,
      density: 0.4 + hash01(`${article.id}:patch-d:${p}`) * 0.26,
    });
  }

  const pixels = new Uint8ClampedArray(width * height * 4);
  const block = 4;
  const lightX = -0.55;
  const lightY = -0.68;
  const lightZ = 0.485;
  const normalStrength = 0.27;

  for (let r = 0; r < height; r += 1) {
    const up = Math.max(0, r - 1);
    const down = Math.min(height - 1, r + 1);
    for (let c = 0; c < width; c += 1) {
      const left = Math.max(0, c - 1);
      const right = Math.min(width - 1, c + 1);
      const i = r * width + c;
      const value = h[i]!;
      const nxNorm = c / (width - 1);
      const nyNorm = r / (height - 1);

      const slopeX =
        (terraced[r * width + right]! - terraced[r * width + left]!) *
        (width - 1) *
        0.5 *
        normalStrength;
      const slopeY =
        (terraced[down * width + c]! - terraced[up * width + c]!) *
        (height - 1) *
        0.5 *
        normalStrength;
      const inv = 1 / Math.sqrt(slopeX * slopeX + slopeY * slopeY + 1);
      const nxn = -slopeX * inv;
      const nyn = -slopeY * inv;
      const nzn = inv;
      const diffuse = clamp(nxn * lightX + nyn * lightY + nzn * lightZ, 0, 1);

      // Elevation tone, with dark crevices in the low ground.
      let tone = 0.7 + 0.26 * Math.pow(value, 0.85);
      const crevice = clamp((0.18 - value) * 4.2, 0, 1);
      tone *= 1 - 0.5 * crevice;
      let lum = tone * (0.64 + 0.72 * diffuse);

      // Layered contour cuts: major terrace boundaries + fine topo lines.
      const band = Math.floor(value * levels);
      const bandR = Math.floor(h[r * width + right]! * levels);
      const bandD = Math.floor(h[down * width + c]! * levels);
      const fine = Math.floor(value * 64);
      const fineR = Math.floor(h[r * width + right]! * 64);
      const fineD = Math.floor(h[down * width + c]! * 64);
      if (band !== bandR || band !== bandD) lum *= 0.7;
      else if (fine !== fineR || fine !== fineD) lum *= fine % 5 === 0 ? 0.84 : 0.93;

      // Highlight the outermost ridge line slightly like a lit paper edge.
      if (diffuse > 0.93 && value > 0.25) lum = lum * 1.04 + 0.035;

      // Pixelated mosaic fragments sampled from the coarse terrain height.
      const bx = Math.floor(c / block);
      const by = Math.floor(r / block);
      for (let p = 0; p < patches.length; p += 1) {
        const patch = patches[p]!;
        const dx = (nxNorm - patch.x) / patch.rx;
        const dy = (nyNorm - patch.y) / patch.ry;
        const d = dx * dx + dy * dy;
        if (d >= 1) continue;
        const blockHash = hash2(bx, by, seed + p * 97);
        const threshold = patch.density * (1 - d * 0.75);
        if (blockHash > threshold) continue;
        const sampleC = Math.min(width - 1, bx * block + (block >> 1));
        const sampleR = Math.min(height - 1, by * block + (block >> 1));
        const coarseH = h[sampleR * width + sampleC]!;
        const coarse = clamp(
          0.26 + 0.56 * Math.pow(coarseH, 0.8) + (hash2(bx, by, seed + 13 + p * 17) - 0.5) * 0.22,
          0.08,
          0.95,
        );
        lum = lerp(lum, coarse, 0.88);
        break;
      }

      // Film grain + tiny tonal cast.
      lum += (hash2(c, r, seed + 7) - 0.5) * 0.06;
      lum = clamp(lum, 0, 1);
      const v = Math.round(lum * 255);
      const o = i * 4;
      // Faint water ink on the channel bed; the groove itself is already shaded
      // by hillshade, crevice darkening, contour bands and grain above.
      const wetness = wet[i]! * RIVER_TINT_ALPHA;
      if (wetness > 0.004) {
        pixels[o] = clamp(Math.round(lerp(v - 1, RIVER_TINT_RGB[0], wetness)), 0, 255);
        pixels[o + 1] = clamp(Math.round(lerp(v - 1, RIVER_TINT_RGB[1], wetness)), 0, 255);
        pixels[o + 2] = clamp(Math.round(lerp(v, RIVER_TINT_RGB[2], wetness)), 0, 255);
      } else {
        pixels[o] = clamp(v - 1, 0, 255);
        pixels[o + 1] = clamp(v - 1, 0, 255);
        pixels[o + 2] = v;
      }
      pixels[o + 3] = 255;
    }
  }

  // Deterministic signature over the result (for tests / debugging).
  let signature = 0x811c9dc5;
  const mix = (byte: number) => {
    signature ^= byte;
    signature = Math.imul(signature, 0x01000193);
  };
  for (let i = 0; i < pixels.length; i += 17) mix(pixels[i]!);
  for (const river of rivers) {
    for (const [x, y] of river.points) {
      mix(Math.round(x * 255));
      mix(Math.round(y * 255));
    }
  }

  return {
    width,
    height,
    pixels,
    rivers,
    levels,
    tokens: field.tokens,
    signature: (signature >>> 0).toString(16).padStart(8, '0'),
  };
}

const terrainCache = new Map<string, TerrainResult>();

/** Cache identity shared by the main thread and the worker client. */
export function terrainCacheKey(article: TerrainArticle, options: TerrainOptions = {}): string {
  const width = options.width ?? 320;
  const height = options.height ?? 400;
  return `${article.id}:${article.title.length}:${article.excerpt.length}:${article.sections.length}:${width}x${height}`;
}

/** Cached generator result; callers must treat the returned buffers as read-only. */
export function getSignalTerrain(
  article: TerrainArticle,
  options: TerrainOptions = {},
): TerrainResult {
  const width = options.width ?? 320;
  const height = options.height ?? 400;
  const cacheKey = terrainCacheKey(article, { width, height });
  const cached = terrainCache.get(cacheKey);
  if (cached) return cached;
  const result = renderSignalTerrain(article, { width, height });
  terrainCache.set(cacheKey, result);
  return result;
}
