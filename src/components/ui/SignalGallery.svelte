<script lang="ts">
  import { onMount } from 'svelte';
  import type { SignalArticle } from '@/content/signalArticles';
  import { translate, type Locale } from '@/i18n';
  import { prefersReducedMotion } from '@/lib/motion';
  import type { TerrainResult } from '@/lib/signal/terrain';
  import { peekSignalTerrain, prefetchSignalTerrain } from '@/lib/signal/terrainClient';
  import { STAGE_ANCHOR_X } from '@/lib/telescope/renderer';
  import { hydrateUi } from '@/state/ui.svelte';
  import Icon from './Icon.svelte';

  interface Props {
    /** Newest-first articles, passed from the page (content collection), already localized. */
    articles: SignalArticle[];
    /** Route locale for UI copy. */
    locale?: Locale;
  }

  let { articles, locale = 'zh' }: Props = $props();

  interface Rect {
    x: number;
    y: number;
    w: number;
    h: number;
  }

  /** Grid slot (col/row in 64px cells). Size comes from the slot's GRID_SPEC. */
  interface Spot {
    col: number;
    row: number;
  }

  interface Block {
    key: string;
    slot: number;
    article: SignalArticle;
    cols: number;
    rows: number;
  }

  interface Geo {
    width: number;
    height: number;
    cell: number;
    gridLeft: number;
    gridTop: number;
    maxCols: number;
    maxRows: number;
    hero: Rect | null;
    avoid: Rect[];
    circle: { x: number; y: number; r: number } | null;
  }

  /** Settled layout for one capture cycle: where each card sits at rest. */
  interface Cycle {
    spots: [Spot, Spot];
  }

  /** One terrain-coloured tile of the "gravity assemble" effect. */
  interface Swatch {
    hx: number;
    hy: number;
    cx: number;
    cy: number;
    size: number;
    small: number;
    color: string;
    alpha: number;
    delay: number;
    dur: number;
  }

  interface Phase {
    e: number;
    index: number;
  }

  interface CardRenderer {
    ensure(article: SignalArticle, w: number, h: number, pad: number, cell: number, radius: number): void;
    render(e: number, angle: number): void;
    dispose(): void;
  }

  const TAU = Math.PI * 2;

  const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
  const smoothstep = (a: number, b: number, v: number) => {
    const t = clamp((v - a) / (b - a), 0, 1);
    return t * t * (3 - 2 * t);
  };
  const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
  const mod = (n: number, m: number) => ((n % m) + m) % m;
  const clampInt = (value: number, min: number, max: number) => Math.max(min, Math.min(max, Math.round(value)));

  function hashSeed(a: number, salt: number): number {
    let h = (2166136261 ^ Math.imul(a | 0, 374761393) ^ Math.imul(salt + 1, 668265263)) >>> 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
    return (h ^ (h >>> 16)) >>> 0;
  }

  function mulberry32(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function hashString(text: string): number {
    let h = 2166136261;
    for (let i = 0; i < text.length; i += 1) {
      h ^= text.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  function hash01(a: number, b: number): number {
    let h = (Math.imul(a | 0, 374761393) + Math.imul(b | 0, 668265263)) >>> 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  }

  function withAlpha(hex: string, a: number): string {
    const raw = hex.trim().replace('#', '');
    const full = raw.length === 3 ? raw.split('').map((c) => c + c).join('') : raw;
    const value = Number.parseInt(full, 16);
    if (!Number.isFinite(value)) return `rgba(17, 73, 201, ${a})`;
    return `rgba(${(value >> 16) & 255}, ${(value >> 8) & 255}, ${value & 255}, ${a})`;
  }

  /**
   * Two cards keeps the field airy. Sizes are whole grid cells ([cols, rows]);
   * slot 0 is the lead (always the newest article), slot 1 rotates through the rest.
   */
  const GRID_SPECS = [
    { wide: [6, 4], medium: [4, 3], compact: [3, 2] },
    { wide: [4, 3], medium: [3, 2], compact: [2, 2] },
  ] as const;

  const visibleCount = $derived(Math.min(GRID_SPECS.length, articles.length));

  /**
   * Radians of clockwise dish rotation for ONE card to dissolve and reassemble.
   * Wheel angle is the only clock this component reads — no timers, no easing loops.
   */
  const SPAN = 4.2;
  /**
   * Card progress follows the dish wheel angle multiplied by this gain. The
   * home turntable itself is speed-capped (HOME_MAX_SPIN_SPEED) so the wireframe
   * turns calmly, but the cards should still swap briskly on scroll — scaling
   * here keeps them deterministic (still a pure function of the wheel angle)
   * while decoupling their pace from the dish.
   */
  const CARD_SCROLL_GAIN = 2;
  /** Card phase landmarks within one cycle: settled until 0.5, swap (e = 0) at 0.75. */
  const DISSOLVE_START = 0.5;
  const SWAP = 0.75;

  let hostEl = $state<HTMLElement | null>(null);
  let blocks = $state<Block[]>([]);

  let reduced = false;
  let disposed = false;
  let layoutFrame = 0;
  let applyFrame = 0;
  let lastGeoKey = '';
  let geoNow: Geo | null = null;
  let wheelAngle = 0;
  let warmKey = '';
  let warmTimers: number[] = [];

  /* ── Boot content gate ────────────────────────────────────────────────────
     Home declares [data-boot-content] so the boot controller waits for this
     page's first-screen work. All terrain synthesis (first cards + warm-up of
     the next cycle) runs in the terrain Worker during the loader phase; once
     every tracked task settles we emit `observatory:content-ready`. Nothing
     heavy is left on the main thread when the loader exits. */
  let bootReadySent = false;
  let bootPending = new Set<Promise<unknown>>();

  function checkBootReady(): void {
    if (bootReadySent || bootPending.size > 0) return;
    bootReadySent = true;
    (window as unknown as { __observatoryContentReady?: boolean }).__observatoryContentReady = true;
    window.dispatchEvent(new CustomEvent('observatory:content-ready', { detail: { page: 'home' } }));
  }

  function trackBootWork(task: Promise<unknown>): void {
    if (bootReadySent) return;
    bootPending.add(task);
    const done = () => {
      bootPending.delete(task);
      checkBootReady();
    };
    task.then(done, done);
  }

  const elements = new Map<string, HTMLElement>();
  const renderers = new Map<string, CardRenderer>();
  const shownRects = new Map<string, Rect>();

  const cycles = new Map<number, Cycle>();
  let minCycle = 0;
  let maxCycle = 0;

  /* ── Geometry helpers ── */

  function intersects(a: Rect, b: Rect, margin: number): boolean {
    return (
      a.x < b.x + b.w + margin &&
      a.x + a.w + margin > b.x &&
      a.y < b.y + b.h + margin &&
      a.y + a.h + margin > b.y
    );
  }

  function overlapArea(a: Rect, b: Rect): number {
    const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
    const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
    return w > 0 && h > 0 ? w * h : 0;
  }

  function rectCircleDistance(rect: Rect, cx: number, cy: number): number {
    const nx = Math.min(Math.max(cx, rect.x), rect.x + rect.w);
    const ny = Math.min(Math.max(cy, rect.y), rect.y + rect.h);
    return Math.hypot(cx - nx, cy - ny);
  }

  function heroZone(host: HTMLElement, width: number, height: number): Rect | null {
    const hero = document.querySelector<HTMLElement>('.scene .hero');
    if (!hero) return null;
    const hr = hero.getBoundingClientRect();
    const gr = host.getBoundingClientRect();
    const right = hr.right - gr.left;
    const bottom = hr.bottom - gr.top;
    if (right <= 0 || bottom <= 0) return null;
    return {
      x: 0,
      y: 0,
      w: Math.min(width, right - 6),
      h: Math.min(height, bottom - 16),
    };
  }

  function readCell(): number {
    const raw = getComputedStyle(document.documentElement).getPropertyValue('--grid-cell');
    const value = Number.parseFloat(raw);
    return Number.isFinite(value) && value > 0 ? value : 64;
  }

  function computeGeo(host: HTMLElement): Geo {
    const rect = host.getBoundingClientRect();
    const width = Math.max(1, rect.width);
    const height = Math.max(1, rect.height);
    const cell = readCell();
    const narrow = window.innerWidth < 720;
    // Desktop snaps to the viewport grid with a margin; phones align to the
    // grid edge so two compact cards still fit side by side.
    const gridLeft = narrow
      ? 0
      : Math.ceil((rect.left + 0.5) / cell) * cell - rect.left;
    const gridTop = narrow ? 0 : Math.ceil((rect.top + 0.5) / cell) * cell - rect.top;
    const usableWidth = width - gridLeft;
    // Phones may use the flush-right cell so a 320px viewport still fits two
    // side-by-side 2-cell cards instead of stacking them on top of each other.
    const maxCols = Math.max(
      1,
      Math.floor((usableWidth + (narrow ? 0.01 : -1)) / cell),
    );
    // Keep one grid cell of breathing room at the bottom; on the bottom-dock
    // layout reserve the dock strip as well so cards never sit underneath it.
    const docked = window.innerWidth < 1024;
    const bottomReserve = docked ? 92 : 0;
    const maxRows = Math.max(
      1,
      Math.floor((height - gridTop - bottomReserve - 1) / cell) - (narrow ? 0 : 1),
    );

    const anchorVX = window.innerWidth * (window.innerWidth < 720 ? 0.5 : STAGE_ANCHOR_X);
    const anchorVY = window.innerHeight * (window.innerWidth < 720 ? 0.57 : 0.56);
    const circle = {
      x: anchorVX - rect.left,
      y: anchorVY - rect.top,
      r: Math.min(width, window.innerHeight) * 0.29,
    };

    // Keep the field clear of the floating rail using the dock's real box:
    // it is fixed and vertically centred, and its height (~405px) outgrows
    // any hand-tuned strip on short viewports. Fall back to the worst-case
    // geometry (16+52px wide, 420px tall around the midpoint) when the dock
    // is not in the DOM yet.
    const dockRect = docked ? null : document.getElementById('rail')?.getBoundingClientRect() ?? null;
    const navigateDock: Rect = docked
      ? { x: 0, y: height - 84, w: width, h: 84 }
      : dockRect && dockRect.width > 0 && dockRect.height > 0
        ? {
            x: dockRect.left - rect.left,
            y: dockRect.top - rect.top,
            w: dockRect.width,
            h: dockRect.height,
          }
        : { x: 0, y: Math.max(0, height * 0.5 - 210), w: 96, h: 420 };
    const quickTrigger: Rect = narrow
      ? { x: width - 68, y: 0, w: 68, h: 64 }
      : { x: width - 84, y: 0, w: 84, h: 76 };

    return {
      width,
      height,
      cell,
      gridLeft,
      gridTop,
      maxCols,
      maxRows,
      hero: heroZone(host, width, height),
      avoid: [navigateDock, quickTrigger],
      circle,
    };
  }

  function geoSignature(geo: Geo): string {
    return [
      Math.round(geo.width),
      Math.round(geo.height),
      geo.cell,
      Math.round(geo.gridLeft),
      Math.round(geo.gridTop),
      geo.maxCols,
      geo.maxRows,
      geo.hero ? `${Math.round(geo.hero.w)}x${Math.round(geo.hero.h)}` : '-',
      geo.circle ? `${Math.round(geo.circle.x)},${Math.round(geo.circle.y)},${Math.round(geo.circle.r)}` : '-',
    ].join('|');
  }

  function spansFor(slot: number, geo: Geo): { cols: number; rows: number } {
    const spec = GRID_SPECS[Math.min(slot, GRID_SPECS.length - 1)]!;
    // On phones the field stays on one full-screen stage; use compact cards
    // and equal two-column cards when the viewport is narrower than five cells.
    if (geo.width < 720) {
      const compact = geo.maxCols >= 6
        ? spec.compact
        : ([2, 2] as const);
      return {
        cols: Math.max(1, Math.min(compact[0], geo.maxCols)),
        rows: Math.max(1, Math.min(compact[1], geo.maxRows)),
      };
    }
    const [wantCols, wantRows] =
      geo.maxCols >= 10 && geo.maxRows >= 7
        ? spec.wide
        : geo.maxCols >= 5 && geo.maxRows >= 5
          ? spec.medium
          : spec.compact;
    return {
      cols: Math.max(1, Math.min(wantCols, geo.maxCols)),
      rows: Math.max(1, Math.min(wantRows, geo.maxRows)),
    };
  }

  /** Breathing room between cards so the field never feels packed. */
  function spacingOf(geo: Geo): number {
    return Math.round(geo.cell * (geo.width < 720 ? 0.25 : 0.6));
  }

  function toSpot(rect: Rect, geo: Geo): Spot {
    return {
      col: Math.round((rect.x - geo.gridLeft) / geo.cell),
      row: Math.round((rect.y - geo.gridTop) / geo.cell),
    };
  }

  function rectOf(spot: Spot, slot: number, geo: Geo): Rect {
    const { cols, rows } = spansFor(slot, geo);
    const col = clampInt(spot.col, 0, Math.max(0, geo.maxCols - cols));
    const row = clampInt(spot.row, 0, Math.max(0, geo.maxRows - rows));
    return {
      x: geo.gridLeft + col * geo.cell,
      y: geo.gridTop + row * geo.cell,
      w: cols * geo.cell,
      h: rows * geo.cell,
    };
  }

  function pickSpot(
    slot: number,
    cols: number,
    rows: number,
    occupied: readonly Rect[],
    geo: Geo,
    rng: () => number,
  ): Rect | null {
    const maxCol = geo.maxCols - cols;
    const maxRow = geo.maxRows - rows;
    if (maxCol < 0 || maxRow < 0) return null;
    const w = cols * geo.cell;
    const h = rows * geo.cell;
    const gap = spacingOf(geo);
    const tries = 240;
    let best: Rect | null = null;
    let bestScore = Infinity;

    for (let attempt = 0; attempt < tries; attempt += 1) {
      const c = Math.floor(rng() * (maxCol + 1));
      const r = Math.floor(rng() * (maxRow + 1));
      const rect: Rect = {
        x: geo.gridLeft + c * geo.cell,
        y: geo.gridTop + r * geo.cell,
        w,
        h,
      };
      if (geo.hero && intersects(rect, geo.hero, 12)) continue;
      if (geo.avoid.some((zone) => intersects(rect, zone, 8))) continue;
      if (occupied.some((other) => intersects(rect, other, gap))) continue;

      let penalty = 0;
      if (geo.circle) {
        const distance = rectCircleDistance(rect, geo.circle.x, geo.circle.y);
        const keep = geo.circle.r * (geo.width < 720 ? 0.5 : 0.72);
        if (distance < keep) penalty += (keep - distance) * 10;
      }
      // On phones the dish fills most of the narrow viewport, so the circular
      // keep-out is only a preference: hard-rejecting it leaves no grid-aligned
      // slot at 320–390px and forces cards to stack on top of each other.
      if (slot <= 1 && penalty > 0 && geo.width >= 720) continue;
      const score = penalty + rng() * 30;
      if (score < bestScore) {
        bestScore = score;
        best = rect;
      }
    }

    if (!best) {
      // Tight viewports: choose the least overlapping grid-aligned slot.
      for (let c = 0; c <= maxCol; c += 1) {
        for (let r = 0; r <= maxRow; r += 1) {
          const rect: Rect = {
            x: geo.gridLeft + c * geo.cell,
            y: geo.gridTop + r * geo.cell,
            w,
            h,
          };
          let penalty = 0;
          if (geo.hero) penalty += overlapArea(rect, geo.hero) * 8;
          for (const zone of geo.avoid) penalty += overlapArea(rect, zone) * 4;
          for (const other of occupied) penalty += overlapArea(rect, other) * 3;
          if (geo.circle) {
            const distance = rectCircleDistance(rect, geo.circle.x, geo.circle.y);
            if (distance < geo.circle.r) penalty += (geo.circle.r - distance) * 6;
          }
          const score = penalty + rng() * 20;
          if (score < bestScore) {
            bestScore = score;
            best = rect;
          }
        }
      }
    }

    return best ? { x: best.x, y: best.y, w: best.w, h: best.h } : null;
  }

  /* ── Cycle states: deterministic, seeded by cycle index so scrolling back is exact ── */

  function occupiedFor(spots: readonly (Spot | undefined)[], slots: readonly number[], geo: Geo): Rect[] {
    const out: Rect[] = [];
    spots.forEach((spot, i) => {
      if (spot) out.push(rectOf(spot, slots[i]!, geo));
    });
    return out;
  }

  function pickForSlot(slot: number, geo: Geo, occupied: Rect[], rng: () => number): Spot {
    const { cols, rows } = spansFor(slot, geo);
    // Very narrow phones (<390px): place the two cards side by side on the
    // first row below the hero. The usual scatter has no room here and could
    // only overlap the cards, telescope or dock.
    if (geo.width < 390 && geo.maxCols >= cols) {
      const heroBottom = geo.hero ? geo.hero.h + 16 : 0;
      const row = clampInt(
        Math.ceil((heroBottom + 8) / geo.cell),
        0,
        Math.max(0, geo.maxRows - rows),
      );
      const col = slot === 0 ? 0 : Math.max(0, geo.maxCols - cols);
      return { col, row };
    }
    const found = pickSpot(slot, cols, rows, occupied, geo, rng);
    if (found) return toSpot(found, geo);
    return { col: 0, row: clampInt(slot * rows, 0, Math.max(0, geo.maxRows - rows)) };
  }

  function buildCycle(k: number, mode: 'base' | 'forward' | 'backward', geo: Geo, neighbour?: Cycle): Cycle {
    const rng0 = mulberry32(hashSeed(k, 11));
    const rng1 = mulberry32(hashSeed(k, 23));
    let s0: Spot;
    let s1: Spot;
    if (mode === 'base' || !neighbour) {
      s0 = pickForSlot(0, geo, [], rng0);
      s1 = pickForSlot(1, geo, [rectOf(s0, 0, geo)], rng1);
    } else if (mode === 'forward') {
      // Card 0 must clear where card 1 was (card 0's new spot coexists with card 1
      // at k-1) and leave its own old spot. Card 1 clears card 0's new spot.
      s0 = pickForSlot(0, geo, [rectOf(neighbour.spots[0], 0, geo), rectOf(neighbour.spots[1], 1, geo)], rng0);
      s1 = pickForSlot(1, geo, [rectOf(neighbour.spots[1], 1, geo), rectOf(s0, 0, geo)], rng1);
    } else {
      // Backward: mirror of the constraints above.
      s1 = pickForSlot(1, geo, [rectOf(neighbour.spots[1], 1, geo), rectOf(neighbour.spots[0], 0, geo)], rng1);
      s0 = pickForSlot(0, geo, [rectOf(neighbour.spots[0], 0, geo), rectOf(s1, 1, geo)], rng0);
    }
    return { spots: [s0, s1] };
  }

  function getCycle(k: number, geo: Geo): Cycle {
    const hit = cycles.get(k);
    if (hit) return hit;
    if (cycles.size === 0) {
      const base = buildCycle(0, 'base', geo);
      cycles.set(0, base);
      minCycle = 0;
      maxCycle = 0;
      if (k === 0) return base;
    }
    if (k > maxCycle) {
      while (maxCycle < k) {
        const next = maxCycle + 1;
        cycles.set(next, buildCycle(next, 'forward', geo, cycles.get(maxCycle)!));
        maxCycle = next;
      }
    } else if (k < minCycle) {
      while (minCycle > k) {
        const next = minCycle - 1;
        cycles.set(next, buildCycle(next, 'backward', geo, cycles.get(minCycle)!));
        minCycle = next;
      }
    }
    return cycles.get(k)!;
  }

  /* ── Wheel → progress mapping ── */

  /**
   * Pure function of the interpolated wheel angle. Card `slot` runs its own cycle
   * offset by half a span, so the cards take turns. Each cycle: settled plateau →
   * dissolve (e 1→0) → swap spot/article at e = 0 → re-assemble (e 0→1).
   */
  function cardPhase(angle: number, slot: number, span: number): Phase {
    const x = angle / span - slot * 0.5;
    const k = Math.floor(x);
    const f = x - k;
    let e: number;
    if (f < DISSOLVE_START) e = 1;
    else if (f < SWAP) e = 1 - easeInOut((f - DISSOLVE_START) / (SWAP - DISSOLVE_START));
    else e = easeInOut((f - SWAP) / (1 - SWAP));
    return { e, index: k + (f >= SWAP ? 1 : 0) };
  }

  function articleFor(slot: number, index: number): SignalArticle {
    if (slot === 0 || articles.length < 2) return articles[0]!;
    const pool = articles.length - 1;
    return articles[1 + mod(index + 1, pool)]!;
  }

  function terrainDims(boxW: number, boxH: number): { width: number; height: number } {
    const aspect = boxW > 4 && boxH > 4 ? boxW / boxH : 1.4;
    const a = Math.min(2.4, Math.max(0.6, aspect));
    return a >= 1
      ? { width: 340, height: Math.max(150, Math.round(340 / a)) }
      : { width: Math.max(150, Math.round(340 * a)), height: 340 };
  }

  /* ── Card canvas: scatter tiles + demodulating terrain ── */

  function createRenderer(canvas: HTMLCanvasElement): CardRenderer {
    const ctx = canvas.getContext('2d');
    const base = document.createElement('canvas');
    const baseCtx = base.getContext('2d');

    let key = '';
    let drawnKey = '';
    let w = 0;
    let h = 0;
    let pad = 0;
    let radius = 16;
    let dpr = 1;
    let tw = 0;
    let th = 0;
    let swatches: Swatch[] = [];
    let specular = '#fdfdfd';
    let light = '#6e9bff';

    /* Horizontal overscan (px each side) reserved for the ripple displacement.
       The terrain bitmap spans w + 2*OVER and every layer maps through the same
       box, so the resting frame and the animated frames share one pixel scale. */
    const OVER = 24;
    const spanW = (): number => w + OVER * 2;
    const originX = (): number => pad - OVER;

    const readColors = (): void => {
      const style = getComputedStyle(document.documentElement);
      specular = style.getPropertyValue('--color-specular').trim() || specular;
      light = style.getPropertyValue('--color-klein-300').trim() || light;
    };

    const buildSwatches = (terrain: TerrainResult, article: SignalArticle, cell: number): Swatch[] => {
      const pixels = terrain.pixels;
      const block = Math.max(24, Math.round(cell));
      const nx = Math.max(1, Math.round(w / block));
      const ny = Math.max(1, Math.round(h / block));
      const bw = w / nx;
      const bh = h / ny;
      const cw = w + pad * 2;
      const ch = h + pad * 2;
      const centerX = pad + w / 2;
      const centerY = pad + h / 2;
      const seed = hashString(article.id);
      const out: Swatch[] = [];

      for (let iy = 0; iy < ny; iy += 1) {
        for (let ix = 0; ix < nx; ix += 1) {
          let r = 0;
          let g = 0;
          let b = 0;
          for (let sj = 0; sj < 3; sj += 1) {
            for (let si = 0; si < 3; si += 1) {
              const u = (OVER + (ix + (si + 0.5) / 3) * bw) / spanW();
              const v = (iy + (sj + 0.5) / 3) / ny;
              const px = Math.min(tw - 1, Math.max(0, Math.floor(u * tw)));
              const py = Math.min(th - 1, Math.max(0, Math.floor(v * th)));
              const o = (py * tw + px) * 4;
              r += pixels[o]!;
              g += pixels[o + 1]!;
              b += pixels[o + 2]!;
            }
          }
          const rng = mulberry32((seed ^ Math.imul(ix + 1, 73856093) ^ Math.imul(iy + 1, 83492791)) >>> 0);
          const shade = 0.78 + 0.2 * rng();
          const hx = pad + (ix + 0.5) * bw;
          const hy = pad + (iy + 0.5) * bh;
          let dx = hx - centerX;
          let dy = hy - centerY;
          let len = Math.hypot(dx, dy);
          if (len < 1e-3) {
            const a = rng() * TAU;
            dx = Math.cos(a);
            dy = Math.sin(a);
            len = 1;
          }
          const dirX = dx / len;
          const dirY = dy / len;
          const reach = pad * (0.14 + 0.46 * rng());
          const tang = (rng() * 2 - 1) * block * 0.42;
          const small = block * (0.36 + 0.32 * rng());
          const half = small / 2 + 2;
          const cx = clamp(hx + dirX * reach - dirY * tang, half, cw - half);
          const cy = clamp(hy + dirY * reach + dirX * tang, half, ch - half);
          out.push({
            hx,
            hy,
            cx,
            cy,
            size: block - 1,
            small,
            color: `rgb(${Math.round((r / 9) * shade)}, ${Math.round((g / 9) * shade)}, ${Math.round((b / 9) * shade)})`,
            alpha: 0.45 + 0.4 * rng(),
            delay: rng() * 0.38,
            dur: 0.26 + rng() * 0.18,
          });
        }
      }
      return out;
    };

    const ensure = (
      article: SignalArticle,
      boxW: number,
      boxH: number,
      nextPad: number,
      cell: number,
      nextRadius: number,
    ): void => {
      const dprNow = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
      const nextKey = `${article.id}|${Math.round(boxW)}|${Math.round(boxH)}|${nextPad}|${cell}|${nextRadius}|${dprNow}`;
      if (nextKey === key) return;
      key = nextKey;
      w = Math.round(boxW);
      h = Math.round(boxH);
      pad = nextPad;
      radius = nextRadius;
      dpr = dprNow;
      const cw = w + pad * 2;
      const ch = h + pad * 2;
      canvas.width = Math.round(cw * dpr);
      canvas.height = Math.round(ch * dpr);
      canvas.style.left = `${-pad}px`;
      canvas.style.top = `${-pad}px`;
      canvas.style.width = `${cw}px`;
      canvas.style.height = `${ch}px`;

      const dims = terrainDims(w + OVER * 2, h);
      const commit = (terrain: TerrainResult): void => {
        tw = terrain.width;
        th = terrain.height;
        base.width = tw;
        base.height = th;
        if (baseCtx) {
          baseCtx.putImageData(new ImageData(new Uint8ClampedArray(terrain.pixels), tw, th), 0, 0);
        }
        readColors();
        swatches = buildSwatches(terrain, article, cell);
        drawnKey = '';
      };
      const cached = peekSignalTerrain(article.terrain, dims);
      if (cached) {
        commit(cached);
      } else {
        // Worker still computing (or cache evicted): draw nothing until it lands,
        // then commit and repaint on the next animation frame.
        tw = 0;
        th = 0;
        base.width = 0;
        base.height = 0;
        swatches = [];
        drawnKey = '';
        const requestKey = nextKey;
        const task = prefetchSignalTerrain(article.terrain, dims)
          .then((terrain) => {
            if (key !== requestKey) return;
            commit(terrain);
            scheduleApply();
          })
          .catch(() => {
            /* keep the placeholder; boot gate still settles */
          });
        trackBootWork(task);
      }
    };

    /** Terrain drawn in horizontal bands whose x-offset ripples; amplitude decays as e → 1. */
    const drawTerrain = (C: CanvasRenderingContext2D, e: number, angle: number): void => {
      if (tw <= 0 || th <= 0) return;
      const band = 6;
      const amp = 1 - smoothstep(0.56, 1, e);
      const flick = Math.floor(angle * 9);
      const top = pad;
      const bottom = pad + h;
      const sx = originX();
      const sw = spanW();
      for (let y = top; y < bottom; y += band) {
        const dh = Math.min(band, bottom - y);
        const sy = ((y - top) / h) * th;
        const sh = (dh / h) * th;
        const yy = y - top;
        const wave =
          Math.sin(yy * 0.034 + angle * 3.1 + 0.5) * 0.62 + Math.sin(yy * 0.087 - angle * 2.3) * 0.38;
        const jitter = hash01(flick, Math.floor(yy / band)) * 2 - 1;
        const dx = (wave + jitter * (0.35 + 0.65 * (1 - e))) * 15 * amp;
        C.drawImage(base, 0, sy, tw, sh, sx + dx, y, sw, dh);
      }
    };

    const drawSwatches = (C: CanvasRenderingContext2D, e: number): void => {
      // Tiles only live in the middle of the cycle: they fade in after the swap
      // (so nothing teleports at e = 0) and dissolve into the terrain as it clears.
      const presence = smoothstep(0, 0.24, e) * (1 - smoothstep(0.74, 0.97, e));
      if (presence <= 0.01) return;
      for (const s of swatches) {
        const q = clamp((e - s.delay) / s.dur, 0, 1);
        const eq = q * q * (3 - 2 * q);
        const cx = s.cx + (s.hx - s.cx) * eq;
        const cy = s.cy + (s.hy - s.cy) * eq;
        const size = s.small + (s.size - s.small) * eq;
        C.globalAlpha = s.alpha * presence;
        C.fillStyle = s.color;
        C.fillRect(cx - size / 2, cy - size / 2, size, size);
      }
      C.globalAlpha = 1;
    };

    const drawScanLine = (C: CanvasRenderingContext2D, scanS: number, scanY: number): void => {
      const strength = Math.sin(Math.PI * clamp(scanS, 0, 1));
      if (strength < 0.02) return;
      const x0 = pad;
      const grad = C.createLinearGradient(0, scanY - 30, 0, scanY + 2);
      grad.addColorStop(0, withAlpha(light, 0));
      grad.addColorStop(1, withAlpha(light, 0.32 * strength));
      C.fillStyle = grad;
      C.fillRect(x0, scanY - 30, w, 32);
      C.save();
      C.shadowColor = light;
      C.shadowBlur = 12;
      C.fillStyle = withAlpha(specular, 0.92 * strength);
      C.fillRect(x0, scanY - 0.8, w, 1.6);
      C.restore();
    };

    /**
     * Rounded card outline for the terrain layers (matches the frame's CSS
     * radius: 16px minor / 20px lead, inset by its 1px border so the hairline
     * stays visible). Scattered swatches are NOT clipped — they still spill.
     */
    const clipCard = (C: CanvasRenderingContext2D): void => {
      const inset = 1;
      const x = pad + inset;
      const y = pad + inset;
      const cw = Math.max(0, w - inset * 2);
      const ch = Math.max(0, h - inset * 2);
      const r = Math.max(0, Math.min(radius - inset, cw * 0.5, ch * 0.5));
      C.beginPath();
      C.moveTo(x + r, y);
      C.arcTo(x + cw, y, x + cw, y + ch, r);
      C.arcTo(x + cw, y + ch, x, y + ch, r);
      C.arcTo(x, y + ch, x, y, r);
      C.arcTo(x, y, x + cw, y, r);
      C.closePath();
      C.clip();
    };

    const render = (e: number, angle: number): void => {
      if (!ctx || w === 0) return;
      const settled = e >= 0.999;
      const stamp = settled ? 'rest' : `${e.toFixed(4)}|${angle.toFixed(4)}`;
      if (stamp === drawnKey) return;
      drawnKey = stamp;
      const cw = w + pad * 2;
      const ch = h + pad * 2;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.globalAlpha = 1;
      ctx.shadowBlur = 0;
      ctx.clearRect(0, 0, cw, ch);

      if (settled) {
        if (tw > 0 && th > 0) {
          ctx.save();
          clipCard(ctx);
          ctx.drawImage(base, 0, 0, tw, th, originX(), pad, spanW(), h);
          ctx.restore();
        }
        return;
      }

      const scanS = smoothstep(0.48, 0.96, e);
      const terrainAlpha = smoothstep(0.5, 0.94, e);
      if (terrainAlpha > 0.01 && tw > 0 && th > 0) {
        ctx.save();
        ctx.globalAlpha = terrainAlpha;
        clipCard(ctx);
        drawTerrain(ctx, e, angle);
        ctx.restore();
      }
      drawSwatches(ctx, e);
      ctx.save();
      clipCard(ctx);
      drawScanLine(ctx, scanS, pad + h * scanS);
      ctx.restore();
    };

    const dispose = (): void => {
      key = '';
      drawnKey = '';
      swatches = [];
      base.width = 0;
      base.height = 0;
    };

    return { ensure, render, dispose };
  }

  /* ── Applying progress to cards ── */

  function applyRect(el: HTMLElement, rect: Rect): void {
    el.style.left = `${rect.x.toFixed(2)}px`;
    el.style.top = `${rect.y.toFixed(2)}px`;
    el.style.width = `${rect.w.toFixed(2)}px`;
    el.style.height = `${rect.h.toFixed(2)}px`;
  }

  function syncCard(block: Block, slot: number, spot: Spot, article: SignalArticle, geo: Geo): void {
    const rect = rectOf(spot, slot, geo);
    const el = elements.get(block.key);
    const prev = shownRects.get(block.key);
    if (!prev || prev.x !== rect.x || prev.y !== rect.y || prev.w !== rect.w || prev.h !== rect.h) {
      shownRects.set(block.key, rect);
      if (el) applyRect(el, rect);
    }
    const { cols, rows } = spansFor(slot, geo);
    if (block.article.id !== article.id) block.article = article;
    if (block.cols !== cols) block.cols = cols;
    if (block.rows !== rows) block.rows = rows;
    const renderer = renderers.get(block.key);
    if (renderer) {
      renderer.ensure(article, rect.w, rect.h, Math.round(geo.cell * 0.875), geo.cell, slot === 0 ? 20 : 16);
    }
  }

  function applyAngle(angle: number, geo: Geo, settled: boolean): void {
    const cardAngle = angle * CARD_SCROLL_GAIN;
    let i0 = 0;
    let i1 = 0;
    for (let slot = 0; slot < blocks.length; slot += 1) {
      const block = blocks[slot]!;
      const ph = cardPhase(cardAngle, slot, SPAN);
      const index = reduced ? 0 : ph.index;
      if (slot === 0) i0 = index;
      else i1 = index;
      const cycle = getCycle(index, geo);
      const spot = cycle.spots[Math.min(slot, 1) as 0 | 1]!;
      const article = articleFor(slot, index);
      syncCard(block, slot, spot, article, geo);

      const e = settled || reduced ? 1 : ph.e;
      const el = elements.get(block.key);
      if (el) {
        el.style.setProperty('--chrome', smoothstep(0.82, 1, e).toFixed(3));
        el.style.pointerEvents = e > 0.62 ? 'auto' : 'none';
      }
      const renderer = renderers.get(block.key);
      if (renderer) renderer.render(e, settled || reduced ? 0 : cardAngle);
    }
    scheduleWarm(i0, i1);
  }

  function applyPending(): void {
    if (!geoNow || disposed) return;
    applyAngle(wheelAngle, geoNow, reduced);
  }

  function scheduleApply(): void {
    if (applyFrame || disposed) return;
    applyFrame = requestAnimationFrame(() => {
      applyFrame = 0;
      applyPending();
    });
  }

  /**
   * Pre-compute the next cycle's terrain while idle so the swap never hitches.
   * Runs in the terrain Worker (zero main-thread blocking) and is started right
   * away during the boot phase — the old 1100/1550 ms main-thread timers landed
   * smack in the middle of the loader exit choreography and dropped its frames.
   */
  function scheduleWarm(i0: number, i1: number): void {
    if (reduced || !geoNow || blocks.length < 2) return;
    const key = `${i0},${i1}|${lastGeoKey}`;
    if (key === warmKey) return;
    warmKey = key;
    const geo = geoNow;
    const idxs = [i0, i1];
    for (let slot = 0; slot < 2; slot += 1) {
      const nextIndex = idxs[slot]! + 1;
      const spot = getCycle(nextIndex, geo).spots[slot as 0 | 1]!;
      const rect = rectOf(spot, slot, geo);
      const article = articleFor(slot, nextIndex);
      const dims = terrainDims(rect.w, rect.h);
      const task = prefetchSignalTerrain(article.terrain, dims).catch(() => {});
      trackBootWork(task);
    }
  }

  /* ── DOM registration ── */

  function registerBlock(node: HTMLElement, key: string): () => void {
    elements.set(key, node);
    const rect = shownRects.get(key);
    if (rect) applyRect(node, rect);
    scheduleApply();
    return () => {
      if (elements.get(key) === node) elements.delete(key);
    };
  }

  function registerCanvas(node: HTMLCanvasElement, key: string): () => void {
    const renderer = createRenderer(node);
    renderers.set(key, renderer);
    scheduleApply();
    return () => {
      if (renderers.get(key) === renderer) renderers.delete(key);
      renderer.dispose();
    };
  }

  /* ── Layout ── */

  function scheduleLayout(): void {
    if (layoutFrame || disposed) return;
    layoutFrame = requestAnimationFrame(() => {
      layoutFrame = 0;
      layoutAll();
    });
  }

  function layoutAll(): void {
    if (!hostEl || disposed) return;
    const geo = computeGeo(hostEl);
    geoNow = geo;
    const signature = geoSignature(geo);
    if (signature === lastGeoKey && blocks.length === visibleCount) {
      applyAngle(wheelAngle, geo, reduced);
      return;
    }
    lastGeoKey = signature;
    warmKey = '';
    // Geometry changed: scores picked for the old viewport are no longer valid.
    if (blocks.length > 0) {
      cycles.clear();
      minCycle = 0;
      maxCycle = 0;
    }
    const prevBlocks = blocks;
    const next: Block[] = [];
    for (let slot = 0; slot < visibleCount; slot += 1) {
      const key = `slot-${slot}`;
      const { cols, rows } = spansFor(slot, geo);
      const old = prevBlocks.find((item) => item.key === key);
      next.push(old ? { ...old, cols, rows } : { key, slot, article: articles[slot]!, cols, rows });
    }
    blocks = next;
    applyAngle(wheelAngle, geo, reduced);
  }

  function shortDate(iso: string): string {
    const match = /^\d{4}-(\d{2})-(\d{2})/.exec(iso);
    return match ? `${match[1]}.${match[2]}` : '';
  }

  onMount(() => {
    hydrateUi();
    if (!hostEl) return;
    disposed = false;
    reduced = prefersReducedMotion();
    const stage = document.querySelector<HTMLElement>('.stage');
    const initialSpin = Number.parseFloat(stage?.dataset.spin ?? '0');
    wheelAngle = Number.isFinite(initialSpin) ? initialSpin : 0;

    layoutAll();
    // If nothing needed prefetching (all terrain already cached, or no cards),
    // release the boot content gate right away instead of waiting for maxWait.
    queueMicrotask(checkBootReady);

    const resizeObserver = new ResizeObserver(scheduleLayout);
    resizeObserver.observe(hostEl);
    window.addEventListener('resize', scheduleLayout, { passive: true });

    const onSignal = (event: Event) => {
      const detail = (event as CustomEvent<{ angle?: number }>).detail;
      if (typeof detail?.angle !== 'number' || !Number.isFinite(detail.angle)) return;
      wheelAngle = detail.angle;
      scheduleApply();
    };
    window.addEventListener('observatory:signal', onSignal);

    return () => {
      disposed = true;
      lastGeoKey = '';
      warmKey = '';
      if (layoutFrame) cancelAnimationFrame(layoutFrame);
      layoutFrame = 0;
      if (applyFrame) cancelAnimationFrame(applyFrame);
      applyFrame = 0;
      resizeObserver.disconnect();
      window.removeEventListener('resize', scheduleLayout);
      window.removeEventListener('observatory:signal', onSignal);
      for (const timer of warmTimers) window.clearTimeout(timer);
      warmTimers = [];
      for (const renderer of renderers.values()) renderer.dispose();
      renderers.clear();
      elements.clear();
      shownRects.clear();
      cycles.clear();
      geoNow = null;
    };
  });
</script>

<div class="signals" id="signals" bind:this={hostEl} data-boot-content="home">
  {#each blocks as block (block.key)}
    <a
      class={['signal-block', block.slot === 0 ? 'signal-block--lead' : 'signal-block--minor']}
      style="z-index: {20 - block.slot};"
      href={block.article.href}
      data-cursor="signal"
      data-cursor-label={translate(locale, 'signals.open')}
      data-signal-slot={block.slot}
      data-article-id={block.article.id}
      data-grid-cols={block.cols}
      data-grid-rows={block.rows}
      aria-label={`${block.article.title} · ${translate(locale, 'signals.open')}`}
      {@attach (node) => registerBlock(node, block.key)}
    >
      <span class="signal-block__frame" aria-hidden="true"></span>
      <canvas
        class="signal-block__map"
        aria-hidden="true"
        {@attach (node) => registerCanvas(node, block.key)}
      ></canvas>

      <span class="signal-block__tag" aria-hidden="true">
        {#if block.slot === 0}
          <i class="signal-block__tag-dot"></i>
          {translate(locale, 'signals.latest')} · {shortDate(block.article.createdAt)}
        {:else}
          SIGNAL {String(block.slot + 1).padStart(2, '0')} · {shortDate(block.article.createdAt)}
        {/if}
      </span>

      <span class="signal-block__meta" aria-hidden="true">
        <span class="signal-block__title">
          {block.article.title}
        </span>
        <span class="signal-block__desc">
          <span class="signal-block__desc-inner">
            {block.article.excerpt}
          </span>
        </span>
        <span class="signal-block__sub">
          <span class="num">#{String(block.slot + 1).padStart(2, '0')}</span>
          <span class="signal-block__dots"></span>
          <span class="signal-block__arrow">
            <Icon name="arrow-up" size={12} stroke={1.7} />
          </span>
        </span>
      </span>
    </a>
  {/each}
</div>

<style>
  .signals {
    position: absolute;
    inset: 0;
    z-index: 8;
    pointer-events: none;
  }

  /* ── Cards ── */

  .signal-block {
    --chrome: 1;
    position: absolute;
    display: block;
    overflow: visible;
    border: 0;
    background: none;
    color: inherit;
    pointer-events: auto;
    outline-offset: 4px;
  }

  .signal-block__frame {
    position: absolute;
    inset: 0;
    z-index: 0;
    border: 1px solid color-mix(in oklab, var(--color-ink) 15%, transparent);
    border-radius: 16px;
    background-color: var(--color-panel-3);
    box-shadow:
      0 20px 36px -28px color-mix(in oklab, var(--color-ink) 65%, transparent),
      inset 0 1px 0 color-mix(in oklab, var(--color-specular) 30%, transparent);
    opacity: var(--chrome, 1);
    pointer-events: none;
    transition:
      border-color 300ms var(--ease-out-quart),
      box-shadow 400ms var(--ease-out-quart);
  }

  .signal-block--lead .signal-block__frame {
    border-radius: 20px;
    border-color: color-mix(in oklab, var(--color-ink) 20%, transparent);
    box-shadow:
      0 30px 52px -32px color-mix(in oklab, var(--color-ink) 70%, transparent),
      0 2px 5px -2px color-mix(in oklab, var(--color-ink) 22%, transparent),
      inset 0 1px 0 color-mix(in oklab, var(--color-specular) 34%, transparent);
  }

  /* Canvas is larger than the slot (negative offsets are set in JS) so scattered
     tiles can spill outside the card while it is still dissolved. */
  .signal-block__map {
    position: absolute;
    z-index: 1;
    display: block;
  }

  /* ── Tag + meta ── */

  .signal-block__tag {
    position: absolute;
    top: 9px;
    left: 9px;
    z-index: 5;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    max-width: calc(100% - 18px);
    padding: 4px 8px;
    overflow: hidden;
    border: 1px solid color-mix(in oklab, var(--color-specular) 58%, transparent);
    border-radius: var(--radius-pill);
    background-color: color-mix(in oklab, var(--color-panel) 80%, transparent);
    backdrop-filter: blur(9px) saturate(140%);
    color: var(--color-ink);
    font-family: var(--font-ui);
    font-size: var(--fs-micro);
    font-weight: 700;
    line-height: 1;
    letter-spacing: 0.05em;
    white-space: nowrap;
    text-overflow: ellipsis;
    opacity: var(--chrome, 1);
    pointer-events: none;
  }

  .signal-block__tag-dot {
    flex: none;
    width: 5px;
    height: 5px;
    border-radius: var(--radius-pill);
    background-color: var(--color-klein-500);
    box-shadow: 0 0 0 3px color-mix(in oklab, var(--color-klein-400) 26%, transparent);
    animation: signal-dot 2.6s var(--ease-inout-quart) infinite;
  }

  @keyframes signal-dot {
    0%,
    100% {
      opacity: 0.55;
      transform: scale(0.85);
    }
    50% {
      opacity: 1;
      transform: scale(1.15);
    }
  }

  .signal-block__meta {
    position: absolute;
    right: 0;
    bottom: 0;
    left: 0;
    z-index: 5;
    display: flex;
    flex-direction: column;
    gap: 3px;
    padding: 26px 12px 10px;
    background-image: linear-gradient(
      to top,
      color-mix(in oklab, var(--color-klein-800) 90%, transparent) 0%,
      color-mix(in oklab, var(--color-klein-800) 74%, transparent) 58%,
      color-mix(in oklab, var(--color-klein-800) 30%, transparent) 84%,
      transparent 100%
    );
    border-radius: 0 0 16px 16px;
    color: var(--color-specular);
    opacity: var(--chrome, 1);
    pointer-events: none;
  }

  .signal-block--lead .signal-block__meta {
    border-radius: 0 0 20px 20px;
  }

  .signal-block__title {
    overflow: hidden;
    font-family: var(--font-ui);
    font-size: clamp(0.72rem, 0.64rem + 0.28vw, 0.95rem);
    font-weight: 700;
    line-height: 1.28;
    letter-spacing: 0.01em;
    white-space: nowrap;
    text-overflow: ellipsis;
  }

  .signal-block--lead .signal-block__title {
    font-size: clamp(0.94rem, 0.8rem + 0.42vw, 1.24rem);
  }

  /* Excerpt: collapsed at rest, revealed on hover / keyboard focus. */
  .signal-block__desc {
    display: grid;
    grid-template-rows: 0fr;
    opacity: 0;
    transition:
      grid-template-rows 340ms var(--ease-out-quart),
      opacity 220ms var(--ease-out-quart);
  }

  .signal-block__desc-inner {
    display: -webkit-box;
    overflow: hidden;
    min-height: 0;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    font-size: clamp(0.68rem, 0.62rem + 0.2vw, 0.78rem);
    line-height: 1.55;
    color: color-mix(in oklab, var(--color-specular) 86%, transparent);
    text-wrap: pretty;
  }

  .signal-block__sub {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: var(--fs-micro);
    line-height: 1;
    letter-spacing: 0.06em;
    opacity: 0.86;
  }

  .signal-block__dots {
    flex: 1 1 auto;
    height: 1px;
    background-image: linear-gradient(
      90deg,
      color-mix(in oklab, var(--color-specular) 46%, transparent) 40%,
      transparent 0
    );
    background-size: 5px 1px;
  }

  .signal-block__arrow {
    display: inline-flex;
    flex: none;
    transform: rotate(45deg);
    transition: transform 260ms var(--ease-out-quart);
  }

  @media (hover: none) {
    .signal-block__meta {
      padding: 18px 9px 8px;
    }
  }

  @media (hover: hover) and (pointer: fine) {
    .signal-block:hover .signal-block__desc,
    .signal-block:focus-visible .signal-block__desc {
      grid-template-rows: 1fr;
      opacity: 1;
    }

    .signal-block:hover .signal-block__frame,
    .signal-block:focus-visible .signal-block__frame {
      border-color: color-mix(in oklab, var(--color-klein-500) 48%, transparent);
      box-shadow:
        0 0 0 3px color-mix(in oklab, var(--color-klein-400) 13%, transparent),
        0 28px 46px -28px color-mix(in oklab, var(--color-klein-700) 55%, transparent);
    }

    .signal-block:hover .signal-block__arrow,
    .signal-block:focus-visible .signal-block__arrow {
      transform: translate3d(1px, -1px, 0) rotate(45deg);
      color: var(--color-klein-300);
    }
  }

  .signal-block:focus-visible {
    outline: 2px solid var(--color-focus);
  }

  @media (prefers-reduced-motion: reduce) {
    .signal-block__tag-dot {
      animation: none;
    }

    .signal-block__desc {
      transition-duration: 120ms;
    }
  }
</style>
