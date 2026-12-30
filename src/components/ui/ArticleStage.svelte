<script lang="ts">
  import { onMount } from 'svelte';
  import { prefersReducedMotion } from '@/lib/motion';
  import type { TerrainArticle } from '@/lib/signal/terrain';
  import { buildTerrainMesh } from '@/lib/signal/terrainMesh';
  import { buildRadioTelescope } from '@/lib/telescope/mesh';
  import { NoiseField, type NoisePalette } from '@/lib/telescope/noise';
  import { MorphRenderer } from '@/lib/wireframe/morphRenderer';
  import { hydrateUi } from '@/state/ui.svelte';

  interface Props {
    /**
     * Article to morph the telescope into. Omit on pages without a specific
     * article (archive) — the stage then keeps the telescope as ambient model.
     */
    article?: TerrainArticle | null;
  }

  let { article = null }: Props = $props();

  const MORPH_DELAY_MS = 560;
  const MORPH_DURATION_MS = 1900;

  let root = $state<HTMLElement | null>(null);
  let canvas = $state<HTMLCanvasElement | null>(null);
  let noiseCanvas = $state<HTMLCanvasElement | null>(null);
  let waveCanvas = $state<HTMLCanvasElement | null>(null);
  let ready = $state(false);

  const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

  function readPalette(): NoisePalette {
    const style = getComputedStyle(document.documentElement);
    return {
      ink: style.getPropertyValue('--color-ink').trim(),
      accent: style.getPropertyValue('--color-klein-500').trim(),
      muted: style.getPropertyValue('--color-muted').trim(),
      paper: style.getPropertyValue('--color-paper').trim(),
      isDark: document.documentElement.dataset.theme === 'void',
    };
  }

  onMount(() => {
    hydrateUi();
    if (!root || !canvas || !noiseCanvas || !waveCanvas) return;
    const host = root;

    const palette = readPalette();
    const telescope = buildRadioTelescope();
    const terrain = article ? buildTerrainMesh(article) : null;

    const renderer = new MorphRenderer(canvas, {
      telescope,
      terrain,
      palette: {
        ink: palette.ink,
        accent: palette.accent,
        muted: palette.muted,
        isDark: palette.isDark,
      },
    });
    const noise = new NoiseField(noiseCanvas, palette, waveCanvas);
    noise.setBaseCanvas(canvas);

    const reduced = prefersReducedMotion();
    let progress = terrain ? (reduced ? 1 : 0) : 0;
    let spin = 0;
    let yaw = 0;
    let yawTarget = 0;
    let energy = 0;
    let rafId = 0;
    let inView = true;
    const startedAt = performance.now();
    let lastTime = startedAt;

    const onPointerMove = (event: PointerEvent) => {
      if (event.pointerType === 'touch') return;
      const nx = clamp(event.clientX / Math.max(1, window.innerWidth), 0, 1);
      yawTarget = (nx - 0.5) * 1.3;
    };

    const wake = () => {
      if (!rafId && inView && !document.hidden) {
        lastTime = performance.now();
        rafId = requestAnimationFrame(tick);
      }
    };

    const tick = (now: number) => {
      rafId = 0;
      if (!inView || document.hidden) return;

      const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000));
      lastTime = now;

      if (terrain && !reduced) {
        const elapsed = now - startedAt;
        if (elapsed > MORPH_DELAY_MS) {
          progress = Math.min(1, (elapsed - MORPH_DELAY_MS) / MORPH_DURATION_MS);
        }
      }
      if (!reduced) spin += dt * 0.05;
      yaw += (yawTarget - yaw) * (1 - Math.exp(-dt * 3.2));
      const angle = spin + yaw;

      const telemetry = renderer.render({ angle, progress });

      // Noise field flares while the model is in transit and calms afterwards.
      const transit =
        terrain && !reduced ? Math.sin(Math.PI * clamp(progress, 0, 1)) : 0;
      const targetEnergy = clamp(
        transit * 0.92 + Math.min(1, Math.abs(yawTarget - yaw) * 1.6),
        0,
        1,
      );
      energy +=
        (targetEnergy - energy) * (1 - Math.exp(-dt * (targetEnergy > energy ? 9 : 3.4)));
      if (targetEnergy === 0 && energy < 0.004) energy = 0;

      noise.render({
        time: (now / 1000) % 100000,
        energy,
        flow: false,
        anchorX: telemetry.anchorX,
        anchorY: telemetry.anchorY,
      });

      if (!ready) ready = true;
      rafId = requestAnimationFrame(tick);
    };

    const updateSize = () => {
      const rect = host.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      renderer.resize(rect.width, rect.height, dpr);
      noise.resize(rect.width, rect.height, dpr);
      wake();
    };

    const onVisibility = () => {
      if (!document.hidden) {
        lastTime = performance.now();
        wake();
      }
    };

    const resizeObserver = new ResizeObserver(updateSize);
    resizeObserver.observe(host);
    updateSize();

    const intersectionObserver = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        inView = entry ? entry.isIntersecting : true;
        if (inView) {
          lastTime = performance.now();
          wake();
        }
      },
      { rootMargin: '100px' },
    );
    intersectionObserver.observe(host);

    const themeObserver = new MutationObserver(() => {
      const next = readPalette();
      renderer.setPalette({
        ink: next.ink,
        accent: next.accent,
        muted: next.muted,
        isDark: next.isDark,
      });
      noise.setPalette(next);
      wake();
    });
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });

    window.addEventListener('pointermove', onPointerMove, { passive: true });
    document.addEventListener('visibilitychange', onVisibility);

    rafId = requestAnimationFrame(tick);

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      resizeObserver.disconnect();
      intersectionObserver.disconnect();
      themeObserver.disconnect();
      window.removeEventListener('pointermove', onPointerMove);
      document.removeEventListener('visibilitychange', onVisibility);
      noise.dispose();
    };
  });
</script>

<div class={['astage', 'grid-ground', ready && 'is-ready']} bind:this={root} aria-hidden="true">
  <canvas bind:this={canvas} class="astage__canvas"></canvas>
  <canvas bind:this={noiseCanvas} class="astage__noise"></canvas>
  <canvas bind:this={waveCanvas} class="astage__noise"></canvas>
</div>

<style>
  .astage {
    position: fixed;
    inset: 0;
    z-index: 0;
    overflow: hidden;
    pointer-events: none;
  }

  .astage__canvas,
  .astage__noise {
    position: absolute;
    inset: 0;
    display: block;
    width: 100%;
    height: 100%;
  }

  .astage__canvas {
    opacity: 0;
    transition: opacity 700ms var(--ease-out-quart);
  }

  .astage.is-ready .astage__canvas {
    opacity: 1;
  }

  .astage__noise {
    z-index: 2;
  }
</style>
