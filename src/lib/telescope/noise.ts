/**
 * Observatory noise field — an always-animated overlay canvas.
 *
 * Two layers share one canvas:
 *   ambient  — drifting plotted dots, breathing signal blocks, dotted guides,
 *              a wandering radio waveform and shifting film grain. Always alive.
 *   induced  — driven by `energy` (0..1, fed by telescope angular velocity):
 *              jagged waveform spikes, pixel static, glitch slices copied from
 *              the base model canvas, signal pulse rings around the dish and
 *              instrument-blue data fragments.
 */

import { NoiseWaveRenderer, type NoiseWaveLayer } from './noiseWave';

export interface NoisePalette {
  ink: string;
  accent: string;
  muted: string;
  paper: string;
  isDark: boolean;
}

export interface NoiseFrame {
  /** Seconds since start. */
  time: number;
  /** 0..1 rotation energy; decays when the telescope slows. */
  energy: number;
  /** True when the stage is an in-flow card instead of the fixed hero stage. */
  flow: boolean;
  /** Screen-space centre of the telescope (CSS px inside the stage). */
  anchorX: number;
  anchorY: number;
}

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  kind: 0 | 1 | 2; // dot, hollow ring, square
  phase: number;
  speed: number;
  accent: boolean;
}

interface SquareSlot {
  /** Grid cell coordinates and grid-unit span (never arbitrary pixel sizes). */
  col: number;
  row: number;
  cols: number;
  rows: number;
  alpha: number;
  age: number;
  life: number;
  phase: number;
  tone: 'muted' | 'ink';
  kind: 'slab' | 'block' | 'solid' | 'hollow' | 'tiny';
}

const TAU = Math.PI * 2;
const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

function hash(a: number, b = 0, c = 0): number {
  let h =
    Math.imul(a | 0, 0x27d4eb2d) ^ Math.imul(b | 0, 0x165667b1) ^ Math.imul(c | 0, 0x1b873593);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Smooth 2D value noise in [-1, 1]. */
function valueNoise2(x: number, y: number, seed: number): number {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const xf = x - xi;
  const yf = y - yi;
  const u = xf * xf * xf * (xf * (xf * 6 - 15) + 10);
  const v = yf * yf * yf * (yf * (yf * 6 - 15) + 10);
  const a = hash(xi, yi, seed);
  const b = hash(xi + 1, yi, seed);
  const c = hash(xi, yi + 1, seed);
  const d = hash(xi + 1, yi + 1, seed);
  return (a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v) * 2 - 1;
}

/** Fractal Brownian motion over valueNoise2. */
function fbm2(x: number, y: number, seed: number, octaves = 3, gain = 0.5): number {
  let amp = 1;
  let sum = 0;
  let norm = 0;
  let fx = x;
  let fy = y;
  for (let o = 0; o < octaves; o += 1) {
    sum += amp * valueNoise2(fx, fy, seed + o * 101);
    norm += amp;
    amp *= gain;
    fx *= 2.03;
    fy *= 2.03;
  }
  return sum / norm;
}

/** Piecewise-linear 2D value noise — crisp lattice turns instead of eased ones. */
function lin2(x: number, y: number, seed: number): number {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const u = x - xi;
  const v = y - yi;
  const a = hash(xi, yi, seed);
  const b = hash(xi + 1, yi, seed);
  const c = hash(xi, yi + 1, seed);
  const d = hash(xi + 1, yi + 1, seed);
  return (a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v) * 2 - 1;
}

function smoothstep(lo: number, hi: number, v: number): number {
  const t = clamp((v - lo) / (hi - lo), 0, 1);
  return t * t * (3 - 2 * t);
}

function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function parseColor(
  input: string,
  fallback: readonly [number, number, number],
): [number, number, number] {
  const value = input.trim();
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value);
  if (hex) {
    const raw = hex[1]!;
    if (raw.length === 3) {
      return [
        Number.parseInt(raw[0]! + raw[0]!, 16),
        Number.parseInt(raw[1]! + raw[1]!, 16),
        Number.parseInt(raw[2]! + raw[2]!, 16),
      ];
    }
    return [
      Number.parseInt(raw.slice(0, 2), 16),
      Number.parseInt(raw.slice(2, 4), 16),
      Number.parseInt(raw.slice(4, 6), 16),
    ];
  }
  const rgb = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i.exec(value);
  if (rgb) return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
  return [...fallback];
}

export class NoiseField {
  /** Skip blur shadows (mobile / low-power): they force slow per-rect CPU blurs. */
  lowPower = false;
  /** 0 = fully gone, 1 = fully present. Drives enter/leave dot transitions. */
  presence = 1;
  private presenceTarget = 1;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly canvas: HTMLCanvasElement;
  private readonly waveCanvas: HTMLCanvasElement | null;
  private wave: NoiseWaveRenderer | null = null;
  private baseCanvas: HTMLCanvasElement | null = null;
  private palette: NoisePalette;
  private width = 1;
  private height = 1;
  private dpr = 1;
  /** Noise module = quarter of the page grid cell (16px on the 64px grid). */
  private unit = 16;
  private grainPattern: CanvasPattern | null = null;
  private particles: Particle[] = [];
  private squares: SquareSlot[] = [];
  private squareRandom: () => number = seeded(Date.now() & 0xffffffff);
  private lastTime = 0;

  constructor(
    canvas: HTMLCanvasElement,
    palette: NoisePalette,
    waveCanvas: HTMLCanvasElement | null = null,
  ) {
    const ctx = canvas.getContext('2d', { alpha: true });
    if (!ctx) throw new Error('Noise canvas 2D is not available');
    this.canvas = canvas;
    this.ctx = ctx;
    this.palette = palette;
    this.squareRandom = seeded((Date.now() ^ (Math.random() * 0xffffffff)) >>> 0);
    this.waveCanvas = waveCanvas;
    if (waveCanvas) {
      // `?noisewave=0` is a diagnostic switch for A/B perf runs; any WebGL2
      // failure also falls back to the original Canvas2D waveform below.
      let disabled = false;
      try {
        disabled = new URLSearchParams(window.location.search).get('noisewave') === '0';
      } catch {
        /* non-browser context */
      }
      this.wave = disabled ? null : NoiseWaveRenderer.create(waveCanvas);
      if (!this.wave) waveCanvas.style.display = 'none';
    }
  }

  dispose(): void {
    this.wave?.dispose();
    this.wave = null;
  }

  setPalette(palette: NoisePalette): void {
    this.palette = palette;
    this.rebuildGrain();
  }

  /** Request an entrance (target 1) or exit (target 0) of the whole noise field. */
  setPresence(target: number, immediate = false): void {
    this.presenceTarget = clamp(target, 0, 1);
    if (immediate) this.presence = this.presenceTarget;
  }

  setBaseCanvas(canvas: HTMLCanvasElement): void {
    this.baseCanvas = canvas;
  }

  resize(width: number, height: number, dpr: number): void {
    // Stage calls resize() on every page swap (after-swap → applyConfig →
    // updateSize), and fixed viewports change width when a page scrollbar
    // appears/disappears (e.g. records → home: 1428 → 1440). Only the backing
    // store needs to follow the new size — the existing slabs, particles and
    // grain must stay alive instead of re-rolling the whole field.
    const sameSize = width === this.width && height === this.height && dpr === this.dpr;
    if (this.squares.length > 0 && sameSize) return;

    this.width = Math.max(1, width);
    this.height = Math.max(1, height);
    this.dpr = dpr;
    const cell = Number.parseFloat(
      getComputedStyle(document.documentElement).getPropertyValue('--grid-cell'),
    );
    this.unit = Number.isFinite(cell) && cell > 0 ? Math.max(4, cell / 4) : 16;
    const pixelW = Math.round(this.width * dpr);
    const pixelH = Math.round(this.height * dpr);
    if (this.canvas.width !== pixelW) this.canvas.width = pixelW;
    if (this.canvas.height !== pixelH) this.canvas.height = pixelH;
    this.rebuildGrain();

    if (this.squares.length === 0) {
      this.buildScene();
      return;
    }

    // Re-fit the live slots into the new grid (e.g. the 16px module grid loses
    // or gains a column with the scrollbar) without resetting their lifetimes.
    const gridCols = Math.max(1, Math.floor(this.width / this.unit));
    const gridRows = Math.max(1, Math.floor(this.height / this.unit));
    for (const slot of this.squares) {
      slot.cols = Math.min(slot.cols, gridCols);
      slot.rows = Math.min(slot.rows, gridRows);
      slot.col = Math.max(0, Math.min(slot.col, gridCols - slot.cols));
      slot.row = Math.max(0, Math.min(slot.row, gridRows - slot.rows));
    }
  }

  private rebuildGrain(): void {
    if (this.width < 4) return;
    const size = 160;
    const tile = document.createElement('canvas');
    tile.width = size;
    tile.height = size;
    const tctx = tile.getContext('2d');
    if (!tctx) return;
    const image = tctx.createImageData(size, size);
    const ink = parseColor(this.palette.ink, [14, 17, 22]);
    const light = parseColor(this.palette.paper, [246, 246, 244]);
    const data = image.data;
    const random = seeded(0x51f15e);
    for (let i = 0; i < size * size; i += 1) {
      const roll = random();
      const o = i * 4;
      if (roll < 0.052) {
        const a = (roll / 0.052) * (this.palette.isDark ? 42 : 58);
        data[o] = ink[0];
        data[o + 1] = ink[1];
        data[o + 2] = ink[2];
        data[o + 3] = a;
      } else if (roll > 0.966) {
        const a = ((roll - 0.966) / 0.034) * 70;
        data[o] = light[0];
        data[o + 1] = light[1];
        data[o + 2] = light[2];
        data[o + 3] = a;
      } else {
        data[o + 3] = 0;
      }
    }
    tctx.putImageData(image, 0, 0);
    this.grainPattern = this.ctx.createPattern(tile, 'repeat');
  }

  private buildScene(): void {
    const random = seeded(0x0b5e57a);
    const count = this.width >= 768 ? 118 : 52;
    this.particles = Array.from({ length: count }, (_, index) => {
      const roll = random();
      return {
        x: random(),
        y: random(),
        vx: (random() - 0.5) * 0.007,
        vy: (random() - 0.5) * 0.005 + 0.0015,
        size: 1 + random() * 1.5,
        kind: roll > 0.9 ? 1 : roll > 0.62 ? 2 : 0,
        phase: random() * TAU,
        speed: 0.5 + random() * 1.8,
        accent: index % 23 === 0,
      };
    });

    // Pool of calibration slabs, soft blocks, solid ink markers, hollow frames
    // and tiny gray ticks. Every slot is a whole number of 16px grid modules.
    const squareCount = this.width >= 768 ? 19 : 11;
    this.squares = Array.from({ length: squareCount }, () => this.respawnSquare(true));
  }

  private respawnSquare(initial: boolean): SquareSlot {
    const rnd = this.squareRandom;
    const roll = rnd();
    const gridCols = Math.max(1, Math.floor(this.width / this.unit));
    const gridRows = Math.max(1, Math.floor(this.height / this.unit));
    let kind: SquareSlot['kind'];
    let cols: number;
    let rows: number;
    let alpha: number;
    let life: number;
    let tone: SquareSlot['tone'] = 'ink';

    if (roll < 0.24) {
      kind = 'slab';
      cols = Math.min(gridCols, (2 + Math.floor(rnd() * 2)) * 4 - Math.floor(rnd() * 2));
      rows = Math.min(gridRows, (2 + Math.floor(rnd() * 2)) * 4 - Math.floor(rnd() * 2));
      alpha = 0.05 + rnd() * 0.03;
      life = 7 + rnd() * 7;
      tone = 'muted';
    } else if (roll < 0.42) {
      kind = 'block';
      cols = 4 + Math.floor(rnd() * 4);
      rows = 4 + Math.floor(rnd() * 4);
      alpha = 0.04 + rnd() * 0.03;
      life = 5.5 + rnd() * 6;
    } else if (roll < 0.72) {
      kind = 'solid';
      cols = 1;
      rows = 1;
      alpha = 0.55 + rnd() * 0.15;
      life = 3 + rnd() * 4;
    } else if (roll < 0.86) {
      kind = 'hollow';
      cols = 1 + Math.floor(rnd() * 2);
      rows = cols;
      alpha = 0.3 + rnd() * 0.14;
      life = 4 + rnd() * 5;
    } else {
      kind = 'tiny';
      cols = 1;
      rows = 1;
      alpha = 0.12 + rnd() * 0.09;
      life = 4.5 + rnd() * 6;
      tone = 'muted';
    }

    // On phones the same 16px module grid makes slabs/blocks dominate the
    // viewport; keep the collage rhythm with smaller pieces there.
    if (this.width < 720) {
      const cap = kind === 'slab' ? 7 : kind === 'block' ? 5 : cols;
      cols = Math.min(cols, cap);
      rows = Math.min(rows, cap);
    }

    cols = Math.min(cols, gridCols);
    rows = Math.min(rows, gridRows);

    // Ink markers like to cluster around a slab, echoing the reference collage.
    let col = Math.floor(rnd() * Math.max(1, gridCols - cols + 1));
    let row = Math.floor(rnd() * Math.max(1, gridRows - rows + 1));
    if ((kind === 'solid' || kind === 'tiny' || kind === 'hollow') && this.squares?.length) {
      const anchor = this.squares[Math.floor(rnd() * this.squares.length)];
      if (anchor && (anchor.kind === 'slab' || anchor.kind === 'block') && rnd() < 0.62) {
        col = anchor.col + anchor.cols + Math.floor(rnd() * 5) - 1;
        row = anchor.row + Math.floor(rnd() * 3) - 1 + Math.floor(anchor.rows * rnd());
      }
    }
    col = Math.max(0, Math.min(gridCols - cols, col));
    row = Math.max(0, Math.min(gridRows - rows, row));

    return {
      col,
      row,
      cols,
      rows,
      alpha,
      age: initial ? rnd() * life : 0,
      life,
      phase: rnd() * TAU,
      tone: rnd() > 0.7 ? 'ink' : tone,
      kind,
    };
  }

  render(frame: NoiseFrame): void {
    const ctx = this.ctx;
    const { width: w, height: h, dpr } = this;
    if (w < 4 || h < 4) return;
    const { time: t, energy, flow, anchorX, anchorY } = frame;
    const e = clamp(energy, 0, 1);
    const ink = this.palette.ink;
    const accent = this.palette.accent;
    const muted = this.palette.muted;
    const scale = Math.min(w, h);
    const stepDt = clamp(t - this.lastTime, 0, 0.12);
    this.lastTime = t;

    const pDir = Math.sign(this.presenceTarget - this.presence);
    if (pDir !== 0) {
      this.presence = clamp(
        this.presence + (pDir * stepDt) / (pDir > 0 ? 1.15 : 0.9),
        0,
        1,
      );
    }
    const presence = this.presence;
    const amb = smoothstep(0, 1, presence);
    const A = (v: number) => v * amb;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const waveGpuReady = this.wave !== null && presence > 0.002;
    if (this.waveCanvas) {
      const display = waveGpuReady ? '' : 'none';
      if (this.waveCanvas.style.display !== display) this.waveCanvas.style.display = display;
    }
    if (presence <= 0.002 && this.presenceTarget <= 0) {
      this.wave?.clear();
      ctx.globalAlpha = 1;
      return;
    }

    /* ---- induced: glitch slices copied from the model canvas ---- */
    if (this.baseCanvas && e > 0.16) {
      const tick = Math.floor(t * 13);
      const slices = 2 + Math.floor(e * 5);
      for (let k = 0; k < slices; k += 1) {
        const seedBase = tick * 31 + k * 113;
        const sy = (0.08 + hash(seedBase, 1) * 0.82) * h;
        const sh = 3 + hash(seedBase, 2) * (5 + e * 11);
        const shift = (hash(seedBase, 3) - 0.5) * 2 * (6 + e * 26);
        ctx.globalAlpha = A(0.55 + e * 0.35);
        ctx.drawImage(this.baseCanvas, 0, sy * dpr, w * dpr, sh * dpr, shift, sy, w, sh);
        if (hash(seedBase, 4) > 0.45) {
          ctx.globalAlpha = A(0.16 + e * 0.22);
          ctx.fillStyle = hash(seedBase, 5) > 0.72 ? accent : ink;
          ctx.fillRect(shift + hash(seedBase, 6) * w * 0.75, sy, 14 + hash(seedBase, 7) * 58, 1.4);
        }
      }
    }

    /* ---- ambient: grid-snapped collage tiles, animated in and out ---- */
    for (let s = 0; s < this.squares.length; s += 1) {
      let slot = this.squares[s]!;
      slot.age += stepDt * (1 + e * 2.8);
      if (slot.age >= slot.life) {
        slot = this.respawnSquare(false);
        this.squares[s] = slot;
      }
      const progress = clamp(slot.age / slot.life, 0, 1);
      const fadeIn = clamp(progress / 0.14, 0, 1);
      const fadeOut = clamp((1 - progress) / 0.18, 0, 1);
      const easeIn = fadeIn * fadeIn * (3 - 2 * fadeIn);
      const easeOut = fadeOut * fadeOut * (3 - 2 * fadeOut);
      const fullW = slot.cols * this.unit;
      const fullH = slot.rows * this.unit;
      const x = slot.col * this.unit;
      const y = slot.row * this.unit;
      // Block-by-block enter/leave: a diagonal sweep from top-left to
      // bottom-right. Each slot's state is a pure function of the continuous
      // `presence` value, so interrupting mid-way (presence reverses) resumes
      // smoothly from wherever every block currently is.
      const sweep = clamp((x + y) / Math.max(1, w + h), 0, 1);
      const pDelay = sweep * 0.5;
      const pRaw = clamp((presence - pDelay) / 0.5, 0, 1);
      if (pRaw <= 0.001) continue;
      const pQ = pRaw * pRaw * (3 - 2 * pRaw);
      const envelope = Math.min(easeIn, easeOut) * pQ;
      const grow = (0.72 + 0.28 * pQ) * (0.86 + 0.14 * easeIn);
      const drawW = fullW * grow;
      const drawH = fullH * grow;
      const dx = x + (fullW - drawW) * 0.5;
      const dy = y + (fullH - drawH) * 0.5;
      const baseAlpha = slot.alpha * envelope * (1 + e * 0.45);
      ctx.fillStyle = slot.tone === 'muted' ? muted : ink;
      ctx.strokeStyle = ink;

      if (slot.kind === 'hollow') {
        ctx.globalAlpha = clamp(baseAlpha, 0, 0.55);
        ctx.lineWidth = 1.1;
        ctx.strokeRect(dx + 0.5, dy + 0.5, drawW - 1, drawH - 1);
      } else if (slot.kind === 'solid') {
        ctx.globalAlpha = clamp(baseAlpha, 0, 0.8);
        if (this.lowPower) {
          ctx.fillRect(dx, dy, drawW, drawH);
        } else {
          ctx.shadowColor = ink;
          ctx.shadowBlur = 2.5;
          ctx.fillRect(dx, dy, drawW, drawH);
          ctx.shadowBlur = 0;
        }
      } else if (slot.kind === 'slab' || slot.kind === 'block') {
        ctx.globalAlpha = clamp(baseAlpha, 0, 0.14);
        if (this.lowPower) {
          ctx.fillRect(dx, dy, drawW, drawH);
        } else {
          ctx.shadowColor = slot.tone === 'muted' ? muted : ink;
          ctx.shadowBlur = slot.kind === 'slab' ? 9 : 4;
          ctx.fillRect(dx, dy, drawW, drawH);
          ctx.shadowBlur = 0;
        }
      } else {
        ctx.globalAlpha = clamp(baseAlpha, 0, 0.3);
        ctx.fillRect(dx, dy, drawW, drawH);
      }
    }

    /* ---- ambient: top calibration ruler strip + dotted guides ---- */
    const waveY = h * (flow ? 0.57 : 0.64);
    ctx.save();
    ctx.strokeStyle = ink;
    ctx.fillStyle = ink;
    ctx.lineWidth = 1;
    ctx.globalAlpha = A(0.2);
    const ry = flow ? 10 : 14;
    const rh = flow ? 10 : 12;
    ctx.strokeRect(9.5, ry + 0.5, w - 19, rh);
    let cursorX = 10;
    while (cursorX < w - 26) {
      const segW = 8 + Math.round(hash(Math.floor(cursorX), 3) * 48);
      const x2 = Math.min(w - 10, cursorX + segW);
      ctx.beginPath();
      ctx.moveTo(x2 + 0.5, ry + 0.5);
      ctx.lineTo(x2 + 0.5, ry + rh + 0.5);
      ctx.stroke();
      if (hash(Math.floor(cursorX), 9) > 0.66) {
        ctx.strokeRect(cursorX + 2.5, ry + 3.5, Math.max(2, x2 - cursorX - 5), rh - 6);
      }
      cursorX = x2;
    }
    ctx.globalAlpha = A(0.14);
    ctx.beginPath();
    for (let x = 12; x < w - 12; x += 5) {
      const tick = 1.5 + hash(x, 17) * 3;
      ctx.moveTo(x + 0.5, ry + rh);
      ctx.lineTo(x + 0.5, ry + rh + tick);
    }
    ctx.stroke();

    // Faint horizontal dotted measurement rows and vertical station guides.
    ctx.globalAlpha = A(0.15);
    ctx.beginPath();
    for (const rowY of [0.18, 0.36, 0.81]) {
      for (let x = 6; x < w; x += 5) ctx.rect(x, Math.round(h * rowY), 1, 1);
    }
    ctx.fill();
    ctx.globalAlpha = A(0.13);
    ctx.setLineDash([1, 5]);
    ctx.beginPath();
    ctx.moveTo(0, waveY);
    ctx.lineTo(w, waveY);
    const guides = flow ? [0.22, 0.78] : [0.17, 0.29, 0.43, 0.58, 0.71, 0.86, 0.94];
    for (const g of guides) {
      const gx = Math.round(g * w) + 0.5;
      ctx.moveTo(gx, Math.max(ry + rh + 8, waveY - h * 0.42));
      ctx.lineTo(gx, Math.min(h, waveY + h * 0.3));
    }
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();

    /* ---- ambient: slow horizontal scanner line ---- */
    const scanY = ((t * 0.032) % 1) * h;
    ctx.globalAlpha = A(this.palette.isDark ? 0.07 : 0.055);
    ctx.fillStyle = ink;
    ctx.fillRect(0, scanY, w, 1);

    /* ---- ambient: drifting plotted particles ---- */
    ctx.fillStyle = ink;
    const hollows: Particle[] = [];
    const accents: Particle[] = [];
    ctx.beginPath();
    for (const p of this.particles) {
      const x = (((p.x + p.vx * t + Math.sin(t * 0.23 + p.phase) * 0.008) % 1) + 1) % 1;
      const y = (((p.y + p.vy * t + Math.cos(t * 0.19 + p.phase) * 0.006) % 1) + 1) % 1;
      if (p.accent) {
        accents.push({ ...p, x, y });
        continue;
      }
      if (p.kind === 1) {
        hollows.push({ ...p, x, y });
        continue;
      }
      const twinkle = 0.45 + 0.55 * (0.5 + 0.5 * Math.sin(t * p.speed + p.phase));
      const px = x * w;
      const py = y * h;
      const size = p.size * (p.kind === 2 ? 1.3 : 1);
      ctx.globalAlpha = A((this.palette.isDark ? 0.34 : 0.28) * twinkle);
      ctx.rect(px, py, size, size);
    }
    ctx.fill();

    ctx.strokeStyle = ink;
    ctx.lineWidth = 1;
    for (const p of hollows) {
      const twinkle = 0.5 + 0.5 * Math.sin(t * p.speed + p.phase);
      ctx.globalAlpha = A(0.2 + twinkle * 0.25);
      ctx.beginPath();
      ctx.arc(p.x * w, p.y * h, 2.4 + p.size * 0.7, 0, TAU);
      ctx.stroke();
    }

    if (accents.length) {
      ctx.fillStyle = accent;
      ctx.globalAlpha = A(0.5 + e * 0.3);
      ctx.beginPath();
      for (const p of accents) {
        const twinkle = 0.45 + 0.55 * (0.5 + 0.5 * Math.sin(t * p.speed * 1.4 + p.phase));
        ctx.globalAlpha = A((0.35 + e * 0.35) * twinkle);
        ctx.rect(p.x * w - 1.2, p.y * h - 1.2, 2.6, 2.6);
      }
      ctx.fill();
    }

    /* ---- signal pulse rings emitted from the dish while spinning ---- */
    if (e > 0.05) {
      ctx.strokeStyle = accent;
      const maxR = scale * (flow ? 0.46 : 0.52);
      for (let ring = 0; ring < 2; ring += 1) {
        const phase = (t * 0.85 + ring * 0.5) % 1;
        const radius = 14 + phase * maxR;
        const alpha = (1 - phase) * e * 0.44;
        if (alpha < 0.015) continue;
        ctx.globalAlpha = A(alpha);
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.arc(anchorX, anchorY, radius, 0, TAU);
        ctx.stroke();
        // Four reticle ticks riding the pulse.
        ctx.beginPath();
        for (let k = 0; k < 4; k += 1) {
          const angle = k * (Math.PI / 2) + phase * 0.6;
          const cx = anchorX + Math.cos(angle) * radius;
          const cy = anchorY + Math.sin(angle) * radius;
          ctx.moveTo(cx - 4, cy);
          ctx.lineTo(cx + 4, cy);
          ctx.moveTo(cx, cy - 4);
          ctx.lineTo(cx, cy + 4);
        }
        ctx.stroke();
      }
    }

    /* ---- signal waveform: plotted seismograph stack ----
       A handful of thin traces share one baseline. Each trace is a sum of
       noise bands: a broad fBm drift (graceful rolling), a medium swell, a
       linear-lattice fine band whose sharp turns read as seismogram zigzag,
       and a sparse ridged burst gated by a smooth envelope. Every band is
       tanh soft-clipped, so no layer can snap out as an isolated spike. */
    const step = flow ? 4 : 3;
    const points = Math.round(w / step) + 1;
    const swing = flow ? 30 : 78;
    const swellAmp = flow ? 6 : 14;
    const jagAmp = (flow ? 8.5 : 14) * (1 + e * 1.1);
    const waveSeed = 0x5e15;
    /* Alternating quiet / active zone temperaments, varied by a per-layer
       rotation and a little hash jitter so the rhythm never looks mechanical. */
    const zonePattern = flow
      ? [0.95, 0.15, 0.7, 0.2, 0.9, 0.17, 0.66, 0.22]
      : [0.95, 0.14, 0.64, 0.2, 0.9, 0.16, 0.76, 0.24, 0.92, 0.18, 0.68, 0.22, 0.88, 0.15];
    const zoneCount = zonePattern.length;
    const layerDefs: NoiseWaveLayer[] = flow
      ? [
          { offset: 0, swing: 1, swell: 1, jag: 1, line: 1.1, alpha: 0.68, tone: 'ink' },
          { offset: 5, swing: 0.94, swell: 1.04, jag: 0.9, line: 0.85, alpha: 0.44, tone: 'ink' },
          { offset: -6, swing: 0.74, swell: 0.68, jag: 0.52, line: 0.7, alpha: 0.2, tone: 'muted' },
        ]
      : [
          { offset: 0, swing: 1, swell: 1, jag: 1, line: 1.2, alpha: 0.7, tone: 'ink' },
          {
            offset: 5.5,
            swing: 0.95,
            swell: 1.05,
            jag: 0.92,
            line: 0.85,
            alpha: 0.44,
            tone: 'ink',
          },
          { offset: -7, swing: 0.76, swell: 0.7, jag: 0.55, line: 0.7, alpha: 0.2, tone: 'muted' },
          { offset: 14, swing: 1.22, swell: 1.1, jag: 0.6, line: 0.64, alpha: 0.15, tone: 'muted' },
        ];
    const layerCount = layerDefs.length;

    // GPU path: waveform samples, capsule strokes, seed heads and station dots
    // are rendered into the sibling WebGL canvas. The CPU closures below stay
    // defined for the Canvas2D fallback (`?noisewave=0`, no WebGL2, lost context).
    let waveGpuOk = false;
    if (this.wave && presence > 0.002) {
      waveGpuOk = this.wave.render({
        time: t,
        energy: e,
        flow,
        presence,
        amb,
        width: w,
        height: h,
        dpr,
        waveY,
        step,
        points,
        swing,
        swellAmp,
        jagAmp,
        zonePattern,
        layers: layerDefs,
        palette: this.palette,
      });
      if (!waveGpuOk) {
        this.wave = null;
        if (this.waveCanvas) this.waveCanvas.style.display = 'none';
      }
    }

    /* Zone field: the trace is cut into short segments with smoothly blended
       "temperaments" (quiet / busy). Quiet segments stay nearly flat; hot ones
       carry the full zigzag and protrusions. Rolling lowers the hot threshold
       and raises the drive, so far more zones light up while spinning. */
    const zoneAt = (nx: number, layer: number): number => {
      const glow = 0.02 + e * 0.05;
      const seedZ = waveSeed + layer * 37 + 911;
      const warp = fbm2(nx * 2.3 + layer * 0.31, glow, seedZ + 5, 2) * 0.46;
      const sx = nx * zoneCount + warp + layer * 2.7;
      const i = Math.floor(sx);
      const f = sx - i;
      const u = smoothstep(0.26, 0.74, f);
      const temper = (idx: number): number => {
        const k = ((idx % zoneCount) + zoneCount) % zoneCount;
        return clamp(zonePattern[k]! + (hash(idx, 3, seedZ) - 0.5) * 0.12, 0, 1);
      };
      const raw = temper(i) * (1 - u) + temper(i + 1) * u;
      return smoothstep(0.36 - e * 0.07, 0.72 - e * 0.08, raw);
    };

    const traceY = (nx: number, layer: number): number => {
      const spec = layerDefs[layer]!;
      const seed = waveSeed + layer * 131;
      const fx = layer * 0.37 + 0.11;
      const ts = t * (0.055 + layer * 0.008) + layer * 2.17;
      const hot = Math.max(zoneAt(nx, layer), layer === 0 ? zoneAt(nx, 1) * 0.82 : 0);
      const calm = 1 - hot;
      // Broad baseline drift — suppressed in quiet zones, free in hot zones.
      const drift =
        fbm2(nx * 1.55 + fx, ts * 0.5, seed + 3, 3) *
        swing *
        spec.swing *
        (0.36 + 0.64 * hot) *
        (0.62 + 0.6 * e);
      // Medium swell.
      const swell =
        fbm2(nx * 8.4 + fx * 3.3, ts * 1.6, seed + 17, 3) *
        swellAmp *
        spec.swell *
        (0.25 + 0.75 * hot) *
        (0.72 + 0.55 * e);
      // Fine zigzag: linear lattice interpolation keeps the turns crisp.
      const busyN = 0.5 + 0.5 * fbm2(nx * 5.1 + fx, ts * 1.1, seed + 29, 2);
      const busy = (0.08 + 0.92 * hot) * (0.55 + 0.45 * smoothstep(0.12, 0.86, busyN));
      const fine =
        lin2(nx * 86 + fx * 5.3, ts * 3.2, seed + 43) * 0.62 +
        lin2(nx * 171 + fx * 9.1, ts * 4.6, seed + 47) * 0.38;
      const limit = jagAmp * (1.7 + e * 0.5);
      const jag = Math.tanh((fine * jagAmp * busy * spec.jag) / limit) * limit;
      // Localised protrusions, only inside hot zones and grown from a smooth
      // envelope so they swell in rather than pop.
      const burstEnv =
        hot *
        (0.5 +
          0.5 *
            smoothstep(0.12, 0.88, 0.5 + 0.5 * fbm2(nx * 2.9 + fx * 2, ts * 1.4, seed + 53, 2)));
      const burstShape =
        Math.pow(Math.abs(lin2(nx * 20 + fx * 4, ts * 1.9, seed + 59)), 1.25) * 1.45;
      const burst = -burstEnv * burstShape * swing * (0.72 + 0.95 * e) * spec.swing;
      const idle = calm * 0.72 * lin2(nx * 34 + layer * 7, ts * 2.1, seed + 71);
      return waveY + spec.offset * (1 + e * 0.5) + drift + swell + jag + burst + idle;
    };

    if (!waveGpuOk) {
      // Enter / leave: each trace picks a handful of seed points at random along
      // the line; every seed grows a visible segment to both sides until the
      // expanding segments merge into the full waveform. Everything is a pure
      // function of the continuous `presence`, so reversing mid-way (interrupting)
      // retracts the segments smoothly back toward their seeds.
      const seedCount = w < 720 ? 3 : 4;
      const seedSalt = 0x51ed;
      const headFade = 1 - smoothstep(0.82, 0.97, presence);
      ctx.save();
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      for (let layer = layerCount - 1; layer >= 0; layer -= 1) {
        const spec = layerDefs[layer]!;
        const layerDelay = layer * 0.05;
        const span = Math.max(0.2, 1 - layerDelay - 0.3);
        ctx.beginPath();
        const heads: Array<[number, number]> = [];
        for (let j = 0; j < seedCount; j += 1) {
          const base = (j + 0.5) / seedCount;
          const jitter = (hash(j, layer, seedSalt) - 0.5) * (0.62 / seedCount);
          const nx = clamp(base + jitter, 0.02, 0.98);
          const delay = layerDelay + hash(j + 17, layer, seedSalt) * 0.3;
          const p = clamp((presence - delay) / span, 0, 1);
          if (p <= 0.001) continue;
          const pe = p * p * (3 - 2 * p);
          const radius = pe * (1.5 / seedCount);
          const xL = Math.max(0, nx - radius);
          const xR = Math.min(1, nx + radius);
          const iMin = Math.max(0, Math.floor(xL * (points - 1)));
          const iMax = Math.min(points - 1, Math.ceil(xR * (points - 1)));
          ctx.moveTo(iMin * step, traceY(iMin / (points - 1), layer));
          for (let i = iMin + 1; i <= iMax; i += 1) {
            ctx.lineTo(i * step, traceY(i / (points - 1), layer));
          }
          if (headFade > 0.01) {
            heads.push([xL, p], [xR, p]);
          }
        }
        ctx.strokeStyle = spec.tone === 'ink' ? ink : muted;
        ctx.lineWidth = spec.line + e * (layer === 0 ? 0.25 : 0.12);
        ctx.globalAlpha = A(spec.alpha + e * (layer === 0 ? 0.24 : 0.18));
        ctx.stroke();
        // Small square "heads" lead each growing segment and fade out once the
        // segments have merged into the continuous trace.
        if (heads.length > 0) {
          ctx.fillStyle = spec.tone === 'ink' ? ink : muted;
          const hs = 3.2;
          for (const [hx, hp] of heads) {
            const fadeIn = smoothstep(0, 0.16, hp);
            if (fadeIn <= 0.01) continue;
            ctx.globalAlpha = clamp(A((spec.alpha + e * 0.15) * 1.3) * fadeIn * headFade, 0, 0.95);
            const px = hx * (points - 1) * step;
            const py = traceY(hx, layer);
            ctx.fillRect(px - hs / 2, py - hs / 2, hs, hs);
          }
        }
      }
      ctx.restore();
    }

    /* ---- survey grid: dotted rows + dotted station columns across the band ---- */
    ctx.save();
    ctx.fillStyle = ink;
    ctx.strokeStyle = ink;
    const band = flow ? 62 : 118;
    for (const off of [-72, -44, 34, 62]) {
      const ry = Math.round(waveY + off * (flow ? 0.62 : 1)) + 0.5;
      ctx.globalAlpha = A(0.2);
      ctx.beginPath();
      for (let x = 5; x < w; x += 5) ctx.rect(x, ry, 1, 1);
      ctx.fill();
    }
    ctx.globalAlpha = A(0.12);
    ctx.beginPath();
    const cols = flow ? [0.16, 0.49, 0.84] : [0.08, 0.19, 0.33, 0.46, 0.59, 0.73, 0.87, 0.95];
    for (const g of cols) {
      const gx = Math.round(g * w) + 0.5;
      for (let y = waveY - band * 0.9; y < waveY + band; y += 5.2) ctx.rect(gx, y, 1, 1);
    }
    ctx.fill();

    /* ---- station dots riding the leading traces, clustered by a slow field ---- */
    const dotSeed = 0xd07;
    const dotStep = flow ? 13 : 9;
    const dotCount = Math.floor(w / dotStep);
    if (!waveGpuOk) {
      for (let k = 0; k <= dotCount; k += 1) {
        const jitter = (hash(k, 3, dotSeed) - 0.5) * dotStep * 0.6;
        const nx = clamp((k * dotStep + jitter) / w, 0.004, 0.996);
        const cluster = 0.5 + 0.5 * fbm2(nx * 6.2, t * 0.06, dotSeed, 2);
        const zone = zoneAt(nx, 0);
        const density = smoothstep(0.34, 0.82, cluster) * (0.22 + 0.78 * zone);
        if (hash(k, 11, dotSeed) > 0.06 + (0.58 + 0.36 * e) * density) continue;
        const layer = hash(k, 13, dotSeed) > 0.76 ? 1 : 0;
        const x = nx * w;
        const y = traceY(nx, layer);
        const roll = hash(k, 17, dotSeed);
        if (roll > 0.9) {
          ctx.globalAlpha = A(0.48 + 0.3 * density + e * 0.1);
          ctx.lineWidth = 0.9;
          ctx.beginPath();
          ctx.arc(x, y, 1.8 + hash(k, 19, dotSeed) * 1.6, 0, TAU);
          ctx.stroke();
        } else {
          const r =
            0.85 + Math.pow(hash(k, 23, dotSeed), 2.2) * (1.9 + e * 0.8) + (roll > 0.8 ? 0.9 : 0);
          ctx.globalAlpha = A(0.62 + 0.3 * density + e * 0.08);
          ctx.beginPath();
          ctx.arc(x, y, r, 0, TAU);
          ctx.fill();
        }
      }
    }
    // Loose specks scattered through the band.
    for (let k = 0; k < (flow ? 10 : 26); k += 1) {
      const dx = hash(k, 31, dotSeed) * w;
      const dy = waveY + (hash(k, 37, dotSeed) - 0.5) * band * 2.1;
      const r = 0.8 + hash(k, 41, dotSeed) * 1.5;
      ctx.globalAlpha = A(0.18 + hash(k, 43, dotSeed) * 0.26);
      ctx.beginPath();
      ctx.arc(dx, dy, r, 0, TAU);
      ctx.fill();
    }
    ctx.restore();

    /* ---- induced: static pixel fragments + data bars ---- */
    if (e > 0.05) {
      const frameSlot = Math.floor(t * 19);
      const blocks = Math.floor(e * (flow ? 26 : 46));
      ctx.fillStyle = ink;
      ctx.beginPath();
      for (let k = 0; k < blocks; k += 1) {
        const seed = frameSlot * 97 + k * 53;
        const nearDish = hash(seed, 1) < 0.46;
        const bx = nearDish ? anchorX + (hash(seed, 2) - 0.5) * w * 0.36 : hash(seed, 3) * w;
        const by = nearDish
          ? anchorY + (hash(seed, 4) - 0.5) * h * 0.34
          : (hash(seed, 5) * 0.62 + 0.12) * h;
        const bw = 2 + hash(seed, 6) * 9;
        const bh = 1.5 + hash(seed, 7) * 3;
        ctx.globalAlpha = A((0.2 + hash(seed, 8) * 0.5) * Math.min(1, e * 1.6));
        ctx.rect(bx, by, bw, bh);
      }
      ctx.fill();

      // Scatter of tiny ink dots near the waveform (like demodulated static).
      ctx.beginPath();
      const scatter = Math.floor(e * 58);
      for (let k = 0; k < scatter; k += 1) {
        const seed = frameSlot * 41 + k * 29 + 7;
        const sx = hash(seed, 1) * w;
        const spread = (hash(seed, 2) - 0.5) * (14 + e * 46);
        const sy = waveY + spread;
        const s = 1 + hash(seed, 3) * 1.7;
        ctx.globalAlpha = A((0.25 + hash(seed, 4) * 0.45) * e);
        ctx.rect(sx, sy, s, s);
      }
      ctx.fill();

      // A few Klein-blue data ticks — the signal inside the noise.
      ctx.fillStyle = accent;
      ctx.beginPath();
      const ticks = Math.max(1, Math.floor(e * 9));
      for (let k = 0; k < ticks; k += 1) {
        const seed = frameSlot * 67 + k * 37 + 19;
        const sx = hash(seed, 1) * w;
        const sy = waveY + (hash(seed, 2) - 0.5) * (20 + e * 34);
        ctx.globalAlpha = A(0.42 + hash(seed, 3) * 0.38);
        ctx.rect(sx, sy, 3 + hash(seed, 4) * 7, 1.8);
      }
      ctx.fill();
    }

    /* ---- faint dark reference squares (always present, never too loud) ---- */
    const markerSeed = 0x9a71;
    for (let k = 0; k < 6; k += 1) {
      const mx = (0.18 + hash(markerSeed, k, 1) * 0.76) * w;
      const my = (0.08 + hash(markerSeed, k, 2) * 0.74) * h;
      const ms = 3 + Math.floor(hash(markerSeed, k, 3) * 3) * 2;
      ctx.globalAlpha = A(0.36 + 0.2 * Math.sin(t * 0.34 + k * 1.9) + e * 0.2);
      ctx.fillStyle = ink;
      ctx.fillRect(mx, my, ms, ms);
    }

    /* ---- rolling film grain ---- */
    if (this.grainPattern) {
      const gx = Math.floor(hash(Math.floor(t * 11), 3) * 160);
      const gy = Math.floor(hash(Math.floor(t * 11), 9) * 160);
      ctx.save();
      ctx.globalAlpha = A((this.palette.isDark ? 0.52 : 0.58) + e * 0.22);
      ctx.translate(-gx, -gy);
      ctx.fillStyle = this.grainPattern;
      ctx.fillRect(0, 0, w + gx + 2, h + gy + 2);
      ctx.restore();
    }

    ctx.globalAlpha = 1;
  }
}
