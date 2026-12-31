<script lang="ts">
  import { onMount } from 'svelte';
  import { translate, type Locale } from '@/i18n';
  import { prefersReducedMotion } from '@/lib/motion';
  import { initBoot, type BootController } from '@/lib/boot';

  let { locale = 'zh' }: { locale?: Locale } = $props();

  let canvas = $state<HTMLCanvasElement | null>(null);
  let svgEl = $state<SVGSVGElement | null>(null);
  let pct = $state(0);
  /** True once the canvas has painted its first ∞ (the SVG placeholder hides). */
  let placeholderHidden = $state(false);
  let percentHidden = $state(false);
  let veilOut = $state(false);

  type RGB = [number, number, number];
  type Part = {
    sx: number;
    sy: number;
    ox: number;
    oy: number;
    tx: number;
    ty: number;
    size: number;
    delay: number;
  };

  const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
  const easeOutCubic = (t: number) => 1 - Math.pow(1 - t, 3);
  const easeInOutCubic = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
  const smoothstep = (a: number, b: number, v: number) => {
    const t = clamp01((v - a) / (b - a));
    return t * t * (3 - 2 * t);
  };
  const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

  function seeded(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function parseColor(input: string, fallback: RGB): RGB {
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

  function mix(a: RGB, b: RGB, t: number): RGB {
    const k = clamp01(t);
    return [lerp(a[0], b[0], k), lerp(a[1], b[1], k), lerp(a[2], b[2], k)];
  }
  const css = (c: RGB, alpha = 1) =>
    alpha >= 0.999
      ? `rgb(${Math.round(c[0])},${Math.round(c[1])},${Math.round(c[2])})`
      : `rgba(${Math.round(c[0])},${Math.round(c[1])},${Math.round(c[2])},${alpha.toFixed(3)})`;

  /** Interleave bits for a 2D Morton key (screen-space spatial pairing). */
  function part1By1(n: number): number {
    let x = Math.max(0, Math.min(0xffff, Math.floor(n)));
    x = (x | (x << 8)) & 0x00ff00ff;
    x = (x | (x << 4)) & 0x0f0f0f0f;
    x = (x | (x << 2)) & 0x33333333;
    x = (x | (x << 1)) & 0x55555555;
    return x >>> 0;
  }
  function morton(x: number, y: number): number {
    return (part1By1(x) | (part1By1(y) << 1)) >>> 0;
  }

  onMount(() => {
    if (!canvas) return;
    const layerCanvas = canvas;
    const ctx = layerCanvas.getContext('2d');
    if (!ctx) return;

    const controller: BootController = initBoot();
    if (controller.phase === 'done') return;

    const root = document.documentElement;
    const style = getComputedStyle(root);
    const klein600 = parseColor(style.getPropertyValue('--color-klein-600'), [0, 47, 167]);
    const klein500 = parseColor(style.getPropertyValue('--color-klein-500'), [17, 73, 201]);
    const klein400 = parseColor(style.getPropertyValue('--color-klein-400'), [63, 111, 232]);
    const klein300 = parseColor(style.getPropertyValue('--color-klein-300'), [110, 155, 255]);
    const ink = parseColor(style.getPropertyValue('--color-ink'), [14, 17, 22]);

    let vw = 1;
    let vh = 1;
    let dpr = 1;
    let geom = { cx: 0, cy: 0, a: 0, b: 0, thickness: 16 };

    type Phase = 'idle' | 'burst' | 'settle' | 'done';
    let phase: Phase = 'idle';
    let phaseStart = 0;
    let parts: Part[] = [];
    let hasTargets = false;
    let rafId = 0;
    let timeOffset = 0;
    /** Current-frame Stage vertices, sorted by screen Morton key (index = Morton rank). */
    let sortedTargets: Float32Array | null = null;
    /** Model edges as pairs of Morton-rank indices into `sortedTargets`. */
    let sortedEdges: Uint32Array | null = null;
    /** Raw slot index → Morton rank, so edge endpoints can follow the re-sorting. */
    let vertexRank: Uint32Array | null = null;
    let vertexCount = 0;
    let targetsPrepared = false;
    let edgesReady = false;

    const readStageVertices = (): Float32Array | null => {
      try {
        return window.__observatoryStage?.projectedVertices?.() ?? null;
      } catch {
        return null;
      }
    };
    const readStageEdges = (): Uint32Array | null => {
      try {
        return window.__observatoryStage?.projectedEdges?.() ?? null;
      } catch {
        return null;
      }
    };

    /**
     * Remap the Stage's current-frame model edges (slot-index pairs, same
     * indexing as `projectedVertices()`) onto the Morton-sorted vertex ranks
     * so the settle phase can trace each edge between its landing dots.
     */
    const collectEdges = () => {
      if (edgesReady || !vertexRank) return;
      const raw = readStageEdges();
      if (!raw || raw.length < 2) return;
      const remapped: number[] = [];
      for (let i = 0; i + 1 < raw.length; i += 2) {
        const a = raw[i]!;
        const b = raw[i + 1]!;
        if (a >= vertexCount || b >= vertexCount || a === b) continue;
        remapped.push(vertexRank[a]!, vertexRank[b]!);
      }
      if (remapped.length < 2) return;
      sortedEdges = Uint32Array.from(remapped);
      edgesReady = true;
    };

    /**
     * Snapshot the current model's projected vertices once the Stage has drawn
     * its first frame (still during the idle loading phase) and sort them by
     * screen Morton key, so the exit starts without a sorting hitch. Edges are
     * captured alongside and re-indexed into the same Morton ranks.
     */
    const prepareTargets = () => {
      if (targetsPrepared) return;
      const targets = readStageVertices();
      if (!targets || targets.length < 4) return;
      const vCount = Math.floor(targets.length / 2);
      const orderV: number[] = new Array(vCount);
      const keysV = new Float64Array(vCount);
      for (let i = 0; i < vCount; i += 1) {
        orderV[i] = i;
        keysV[i] = morton(targets[i * 2]!, targets[i * 2 + 1]!);
      }
      orderV.sort((a, b) => keysV[a]! - keysV[b]!);
      const out = new Float32Array(vCount * 2);
      const rank = new Uint32Array(vCount);
      for (let k = 0; k < vCount; k += 1) {
        const vi = orderV[k]!;
        out[k * 2] = targets[vi * 2]!;
        out[k * 2 + 1] = targets[vi * 2 + 1]!;
        rank[vi] = k;
      }
      sortedTargets = out;
      vertexRank = rank;
      vertexCount = vCount;
      targetsPrepared = true;
      collectEdges();
    };

    const FLIGHT_MS = 760;
    const MAX_DELAY_MS = 160;
    const SETTLE_MS = 520;

    const layout = () => {
      vw = Math.max(1, window.innerWidth);
      vh = Math.max(1, window.innerHeight);
      dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      layerCanvas.width = Math.round(vw * dpr);
      layerCanvas.height = Math.round(vh * dpr);
      // Take the geometry from the SSR placeholder SVG so the canvas ∞ starts
      // exactly where the JS-free placeholder was (same size, same center).
      const rect = svgEl?.getBoundingClientRect();
      if (rect && rect.width > 2 && rect.height > 2) {
        const width = rect.width;
        geom = {
          cx: rect.left + width / 2,
          cy: rect.top + rect.height / 2,
          a: width / 2,
          b: width * 0.34,
          thickness: Math.max(10, Math.min(22, width * 0.06)),
        };
        return;
      }
      // Fallback if the placeholder is not measurable (mirrors the CSS --boot-w).
      const narrow = vw < 720;
      const width = Math.max(
        narrow ? 188 : 240,
        Math.min(narrow ? 268 : 420, Math.min(vw * 0.44, vh * 0.42)),
      );
      const a = width / 2;
      const b = width * 0.34;
      const thickness = Math.max(10, Math.min(22, width * 0.06));
      const cy = vh * 0.46;
      geom = { cx: vw / 2, cy, a, b, thickness };
    };
    layout();

    const infinityPath = () => {
      const { cx, cy, a, b } = geom;
      const steps = 220;
      ctx.beginPath();
      for (let i = 0; i <= steps; i += 1) {
        const t = (i / steps) * Math.PI * 2;
        const x = cx + a * Math.cos(t);
        const y = cy + b * Math.sin(t) * Math.cos(t);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
    };

    const drawInfinity = (now: number, progress: number) => {
      const { a, thickness } = geom;
      const phaseU = (now + timeOffset) * 0.00026 * (1 + progress * 1.4) + progress * 0.9;
      const grad = ctx.createLinearGradient(geom.cx - a, geom.cy - a * 0.4, geom.cx + a, geom.cy + a * 0.4);
      const stops = 6;
      for (let k = 0; k < stops; k += 1) {
        const u = k / (stops - 1);
        const wave = 0.5 + 0.5 * Math.sin(Math.PI * 2 * (u * 1.15 + phaseU));
        const light = 0.5 + 0.5 * Math.sin(Math.PI * 2 * (u * 1.15 + phaseU + 0.22));
        let col = mix(klein600, klein500, wave);
        col = mix(col, klein400, light * 0.55);
        if (wave > 0.82) col = mix(col, klein300, (wave - 0.82) * 1.6);
        grad.addColorStop(clamp01(u), css(col));
      }
      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.lineWidth = thickness;
      ctx.strokeStyle = grad;
      infinityPath();
      ctx.stroke();
      // A faint inner highlight that travels along the band.
      ctx.lineWidth = Math.max(1.5, thickness * 0.16);
      const sheen = ctx.createLinearGradient(geom.cx - a, geom.cy, geom.cx + a, geom.cy);
      const sp = 0.5 + 0.5 * Math.sin(Math.PI * 2 * phaseU);
      sheen.addColorStop(0, css(klein300, 0.05));
      sheen.addColorStop(clamp01(0.2 + sp * 0.6), css(klein300, 0.35));
      sheen.addColorStop(1, css(klein300, 0.05));
      ctx.strokeStyle = sheen;
      infinityPath();
      ctx.stroke();
      ctx.restore();
    };

    const sampleBurst = () => {
      const rand = seeded(0x1f1f1f);
      const { cx, cy, a, b, thickness } = geom;
      const baseCount = vw < 720 ? 420 : 960;
      const MOBILE_CAP = 2200;
      const tgt = sortedTargets;
      const hasTgt = Boolean(tgt && tgt.length >= 4 && vertexCount > 0);
      // Particle budget covers the whole vertex set on desktop (telescope:
      // 6,565 particles). Phones keep a budget cap and let every extra vertex
      // ride on its partner particle instead of dropping any vertex.
      let count = baseCount;
      if (hasTgt) {
        count =
          vw < 720
            ? Math.min(Math.max(baseCount, vertexCount), MOBILE_CAP)
            : Math.max(baseCount, vertexCount);
      }
      const list: Part[] = [];
      for (let i = 0; i < count; i += 1) {
        const t = rand() * Math.PI * 2;
        const px = cx + a * Math.cos(t);
        const py = cy + b * Math.sin(t) * Math.cos(t);
        // Tangent (derivative) → perpendicular offset inside the ribbon band.
        const dx = -a * Math.sin(t);
        const dy = b * (Math.cos(t) * Math.cos(t) - Math.sin(t) * Math.sin(t));
        const len = Math.hypot(dx, dy) || 1;
        const nx = -dy / len;
        const ny = dx / len;
        const across = (rand() - 0.5) * thickness * 0.86;
        const sx = px + nx * across;
        const sy = py + ny * across;
        const rx = sx - cx;
        const ry = sy - cy;
        const rlen = Math.hypot(rx, ry) || 1;
        const burst = 12 + rand() * 34;
        const jitter = (rand() - 0.5) * 18;
        list.push({
          sx,
          sy,
          ox: (rx / rlen) * burst + nx * jitter,
          oy: (ry / rlen) * burst + ny * jitter,
          tx: sx,
          ty: sy,
          size: 1.4 + rand() * 1.8,
          delay: rand() * MAX_DELAY_MS,
        });
      }

      // Dynamic pairing isomorphic to `stageCore.setTransition` (NOT a plain
      // 1:1 zip, and NOT uniform subsampling that drops vertices):
      //   - slots = max(P, V); the first min(P, V) slots pair 1:1 in Morton
      //     order (Morton rank k of the burst ↔ Morton rank k of the model);
      //   - P > V (e.g. 960 particles vs a 280-vertex recorder): extra
      //     particles share a vertex via vertex rank floor(k * V / P)
      //     (many particles → one vertex);
      //   - V > P (e.g. phone budget cap on the 6,565-vertex telescope):
      //     extra vertices ride on partner particle floor(k * P / V)
      //     (one particle carries many vertices). Every vertex participates.
      // Indexing on the model side is the current-frame projection from
      // `projectedVertices()`; that is what makes the ∞ dust land on it.
      if (hasTgt && tgt) {
        const vCount = vertexCount;
        const orderP: number[] = new Array<number>(count);
        const keysP = new Float64Array(count);
        for (let i = 0; i < count; i += 1) {
          orderP[i] = i;
          keysP[i] = morton(list[i]!.sx, list[i]!.sy);
        }
        orderP.sort((x, y) => keysP[x]! - keysP[y]!);
        for (let k = 0; k < count; k += 1) {
          const p = list[orderP[k]!]!;
          const vi =
            count <= vCount ? k : k < vCount ? k : Math.floor((k * vCount) / count);
          const tx = tgt[vi * 2]!;
          const ty = tgt[vi * 2 + 1]!;
          if (Number.isFinite(tx) && Number.isFinite(ty)) {
            p.tx = tx;
            p.ty = ty;
          }
        }
        hasTargets = true;
      } else {
        hasTargets = false;
      }
      return list;
    };

    const startExit = () => {
      if (phase !== 'idle') return;
      percentHidden = true;
      if (prefersReducedMotion()) {
        phase = 'done';
        veilOut = true;
        controller.finish();
        return;
      }
      prepareTargets();
      if (!edgesReady) collectEdges();
      parts = sampleBurst();
      phase = 'burst';
      phaseStart = performance.now();
    };
    controller.on('exit', startExit);

    const drawParts = (now: number) => {
      const elapsed = now - phaseStart;
      if (phase === 'burst') {
        const total = FLIGHT_MS + MAX_DELAY_MS;
        let allLanded = true;
        // One fill style per frame instead of per-particle strings — this is
        // the hot loop during the exit transfer, keep it allocation-light.
        const travel = clamp01((elapsed - MAX_DELAY_MS * 0.4) / total);
        const frameCol = hasTargets
          ? mix(klein500, ink, smoothstep(0.55, 0.95, travel))
          : mix(klein400, klein500, travel);
        ctx.fillStyle = css(frameCol);
        ctx.globalAlpha = hasTargets ? 1 : 1 - smoothstep(0.55, 1, travel);
        for (const part of parts) {
          const q = clamp01((elapsed - part.delay) / FLIGHT_MS);
          if (q < 1) allLanded = false;
          const e = easeInOutCubic(q);
          const burstAmount = easeOutCubic(Math.min(1, q * 2.3));
          let x = part.sx + part.ox * burstAmount;
          let y = part.sy + part.oy * burstAmount;
          if (hasTargets) {
            x += (part.tx - x) * e;
            y += (part.ty - y) * e;
          } else {
            x += part.ox * e * 2.4;
            y += part.oy * e * 2.4;
          }
          const size = hasTargets
            ? lerp(part.size, 1.5, e)
            : Math.max(0.6, part.size * (1 - e * 0.7));
          ctx.fillRect(x - size / 2, y - size / 2, size, size);
        }
        ctx.globalAlpha = 1;
        if (elapsed >= total || allLanded) {
          phase = 'settle';
          phaseStart = now;
          veilOut = true;
          // Reveal phase: the veil starts fading and the page's entrance CSS
          // animations are released now (see shell.css), so they are already
          // playing by the time the loader fully disappears.
          root.classList.add('is-boot-revealing');
        }
        return;
      }
      if (phase === 'settle') {
        const p = clamp01((now - phaseStart) / SETTLE_MS);
        const tgt = sortedTargets;
        // Trace the model's own wireframe edges under the landing dots: each
        // edge grows from its first endpoint toward the second with a
        // staggered start, handing off to the Stage wireframe behind the veil.
        if (tgt && sortedEdges && sortedEdges.length >= 2) {
          const totalEdges = Math.floor(sortedEdges.length / 2);
          const EDGE_BUDGET = vw < 720 ? 1400 : 4200;
          const stride = Math.max(1, Math.ceil(totalEdges / EDGE_BUDGET));
          const edgeAlpha = 1 - smoothstep(0.72, 1, p);
          if (edgeAlpha > 0.004) {
            ctx.beginPath();
            for (let e = 0; e < totalEdges; e += stride) {
              const h = ((Math.imul(e + 1, 2654435761) >>> 0) % 1000) / 1000;
              const local = clamp01((p - h * 0.45) / 0.55);
              if (local <= 0) continue;
              const grow = easeOutCubic(local);
              const a = sortedEdges[e * 2]!;
              const b = sortedEdges[e * 2 + 1]!;
              const ax = tgt[a * 2]!;
              const ay = tgt[a * 2 + 1]!;
              const bx = tgt[b * 2]!;
              const by = tgt[b * 2 + 1]!;
              ctx.moveTo(ax, ay);
              ctx.lineTo(ax + (bx - ax) * grow, ay + (by - ay) * grow);
            }
            ctx.strokeStyle = css(ink, 0.78 * edgeAlpha);
            ctx.lineWidth = 1;
            ctx.stroke();
          }
        }
        const alpha = 1 - p;
        const size = lerp(1.6, 1.0, p);
        ctx.fillStyle = css(ink, alpha);
        ctx.globalAlpha = 1;
        if (hasTargets) {
          for (const part of parts) {
            ctx.fillRect(part.tx - size / 2, part.ty - size / 2, size, size);
          }
        }
        if (p >= 1) {
          phase = 'done';
          controller.finish();
        }
      }
    };

    const frame = (now: number) => {
      rafId = 0;
      if (controller.phase === 'done' || phase === 'done') {
        ctx.clearRect(0, 0, vw, vh);
        return;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, vw, vh);
      const value = controller.progress();
      const nextPct = Math.round(value * 100);
      if (nextPct !== pct) pct = nextPct;
      if (phase === 'idle') {
        if (!targetsPrepared && window.__observatoryStageReady === true) prepareTargets();
        drawInfinity(now + timeOffset, value);
        if (!placeholderHidden) placeholderHidden = true;
      } else {
        drawParts(now);
      }
      if (phase !== 'done' && controller.phase !== 'done') {
        rafId = requestAnimationFrame(frame);
      }
    };
    rafId = requestAnimationFrame(frame);

    const onResize = () => {
      layout();
    };
    window.addEventListener('resize', onResize, { passive: true });
    const onVis = () => {
      if (!document.hidden && phase === 'idle') timeOffset += 16;
    };
    document.addEventListener('visibilitychange', onVis);

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      window.removeEventListener('resize', onResize);
      document.removeEventListener('visibilitychange', onVis);
    };
  });
</script>

<div
  class="boot"
  role="progressbar"
  aria-label={translate(locale, 'boot.loading')}
  aria-valuemin={0}
  aria-valuemax={100}
  aria-valuenow={pct}
>
  <div class="boot__veil" class:is-out={veilOut}></div>
  <!-- JS-free ∞ placeholder: painted from the very first frame on slow networks,
       before the island JS arrives. The canvas draws the same shape (and adopts
       this SVG's rect as its geometry) and this layer fades out on handoff. -->
  <svg
    class="boot__infinity"
    class:is-hidden={placeholderHidden}
    viewBox="0 0 100 34"
    aria-hidden="true"
    bind:this={svgEl}
  >
    <defs>
      <linearGradient
        id="boot-klein-flow"
        gradientUnits="userSpaceOnUse"
        x1="0"
        y1="-3"
        x2="100"
        y2="37"
        spreadMethod="repeat"
      >
        <stop offset="0" style="stop-color: var(--color-klein-600)"></stop>
        <stop offset="0.18" style="stop-color: var(--color-klein-500)"></stop>
        <stop offset="0.36" style="stop-color: var(--color-klein-400)"></stop>
        <stop offset="0.5" style="stop-color: var(--color-klein-300)"></stop>
        <stop offset="0.64" style="stop-color: var(--color-klein-400)"></stop>
        <stop offset="0.82" style="stop-color: var(--color-klein-500)"></stop>
        <stop offset="1" style="stop-color: var(--color-klein-600)"></stop>
        <animateTransform
          attributeName="gradientTransform"
          type="translate"
          from="0 0"
          to="100 40"
          dur="3.4s"
          repeatCount="indefinite"
        ></animateTransform>
      </linearGradient>
    </defs>
    <path
      d="M100.0 17.0L99.9 18.8L99.7 20.5L99.4 22.3L98.9 23.9L98.3 25.5L97.6 27.0L96.7 28.4L95.7 29.6L94.6 30.8L93.3 31.7L91.9 32.5L90.5 33.2L88.9 33.6L87.2 33.9L85.4 34.0L83.5 33.9L81.5 33.6L79.4 33.2L77.2 32.5L75.0 31.7L72.7 30.8L70.3 29.6L67.9 28.4L65.5 27.0L62.9 25.5L60.4 23.9L57.8 22.3L55.2 20.5L52.6 18.8L50.0 17.0L47.4 15.2L44.8 13.5L42.2 11.7L39.6 10.1L37.1 8.5L34.5 7.0L32.1 5.6L29.7 4.4L27.3 3.2L25.0 2.3L22.8 1.5L20.6 0.8L18.5 0.4L16.5 0.1L14.6 0.0L12.8 0.1L11.1 0.4L9.5 0.8L8.1 1.5L6.7 2.3L5.4 3.2L4.3 4.4L3.3 5.6L2.4 7.0L1.7 8.5L1.1 10.1L0.6 11.7L0.3 13.5L0.1 15.2L0.0 17.0L0.1 18.8L0.3 20.5L0.6 22.3L1.1 23.9L1.7 25.5L2.4 27.0L3.3 28.4L4.3 29.6L5.4 30.8L6.7 31.7L8.1 32.5L9.5 33.2L11.1 33.6L12.8 33.9L14.6 34.0L16.5 33.9L18.5 33.6L20.6 33.2L22.8 32.5L25.0 31.7L27.3 30.8L29.7 29.6L32.1 28.4L34.5 27.0L37.1 25.5L39.6 23.9L42.2 22.3L44.8 20.5L47.4 18.8L50.0 17.0L52.6 15.2L55.2 13.5L57.8 11.7L60.4 10.1L62.9 8.5L65.5 7.0L67.9 5.6L70.3 4.4L72.7 3.2L75.0 2.3L77.2 1.5L79.4 0.8L81.5 0.4L83.5 0.1L85.4 0.0L87.2 0.1L88.9 0.4L90.5 0.8L91.9 1.5L93.3 2.3L94.6 3.2L95.7 4.4L96.7 5.6L97.6 7.0L98.3 8.5L98.9 10.1L99.4 11.7L99.7 13.5L99.9 15.2L100.0 17.0Z"
      fill="none"
      stroke="url(#boot-klein-flow)"
      stroke-linecap="round"
      stroke-linejoin="round"
      vector-effect="non-scaling-stroke"
    ></path>
  </svg>
  <canvas class="boot__canvas" bind:this={canvas} aria-hidden="true"></canvas>
  <div class="boot__percent num" class:is-hidden={percentHidden}>{pct}%</div>
</div>

<style>
  .boot {
    /* Mirrors layout() in script: narrow (<720px) vs desktop ∞ width. */
    --boot-w: clamp(188px, min(44vw, 42vh), 268px);
    position: fixed;
    inset: 0;
    z-index: var(--z-boot);
    display: none;
    overflow: hidden;
    pointer-events: none;
  }

  @media (min-width: 720px) {
    .boot {
      --boot-w: clamp(240px, min(44vw, 42vh), 420px);
    }
  }

  :global(html.is-booting) .boot {
    display: block;
  }

  .boot__veil {
    position: absolute;
    inset: 0;
    background-color: var(--color-paper);
    transition: opacity 560ms var(--ease-out-quart);
  }

  .boot__veil.is-out {
    opacity: 0;
  }

  .boot__infinity {
    position: absolute;
    left: 50%;
    top: 46%;
    width: var(--boot-w);
    aspect-ratio: 100 / 34;
    overflow: visible;
    transform: translate(-50%, -50%);
    pointer-events: none;
    transition: opacity 180ms ease;
  }

  .boot__infinity path {
    stroke-width: clamp(10px, calc(var(--boot-w) * 0.06), 22px);
  }

  .boot__infinity.is-hidden {
    opacity: 0;
  }

  :global(html.anim-fallback) .boot__infinity {
    transition: none;
  }

  @media (prefers-reduced-motion: reduce) {
    .boot__infinity animate,
    .boot__infinity animateTransform {
      display: none;
    }
  }

  .boot__canvas {
    position: absolute;
    inset: 0;
    display: block;
    width: 100%;
    height: 100%;
  }

  .boot__percent {
    position: absolute;
    left: 50%;
    top: calc(46vh + var(--boot-w) * 0.34 + clamp(10px, calc(var(--boot-w) * 0.06), 22px) + 36px);
    transform: translateX(-50%);
    color: var(--color-muted);
    font-size: var(--fs-label);
    font-weight: 600;
    letter-spacing: 0.08em;
    line-height: 1;
    font-variant-numeric: tabular-nums;
    transition: opacity 140ms ease;
    user-select: none;
  }

  .boot__percent.is-hidden {
    opacity: 0;
  }

  :global(html.anim-fallback) .boot__percent {
    transition: none;
  }
</style>