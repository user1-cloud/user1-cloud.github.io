<script lang="ts">
  import { onMount } from 'svelte';
  import { t } from '@/i18n';
  import { prefersReducedMotion } from '@/lib/motion';
  import { buildRadioTelescope } from '@/lib/telescope/mesh';
  import { NoiseField, type NoisePalette } from '@/lib/telescope/noise';
  import {
    ELEVATION_MAX_DEG,
    ELEVATION_MIN_DEG,
    TelescopeRenderer,
  } from '@/lib/telescope/renderer';
  import { hydrateUi } from '@/state/ui.svelte';

  const model = buildRadioTelescope();
  const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
  const DEG = Math.PI / 180;

  /** Critically damped spring time constant for the dish nod, in seconds. */
  const ELEVATION_SMOOTH_TIME = 0.34;

  /**
   * Critically damped spring (SmoothDamp): follows the pointer target with zero
   * overshoot and continuous velocity, so the heavy dish eases in and out
   * instead of snapping to the mouse. Frame-rate independent.
   */
  function smoothDamp(
    current: number,
    target: number,
    velocity: number,
    smoothTime: number,
    dt: number,
  ): [number, number] {
    const omega = 2 / Math.max(0.0001, smoothTime);
    const x = omega * dt;
    const exp = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
    const change = current - target;
    const temp = (velocity + omega * change) * dt;
    const nextVelocity = (velocity - omega * temp) * exp;
    let output = target + (change + temp) * exp;
    if (target - current > 0 === output > target) {
      output = target;
      return [output, 0];
    }
    return [output, nextVelocity];
  }

  let root = $state<HTMLElement | null>(null);
  let canvas = $state<HTMLCanvasElement | null>(null);
  let noiseCanvas = $state<HTMLCanvasElement | null>(null);
  let waveCanvas = $state<HTMLCanvasElement | null>(null);
  let ready = $state(false);

  const pointerHandlers: {
    down: (event: PointerEvent) => void;
    move: (event: PointerEvent) => void;
    up: (event: PointerEvent) => void;
  } = {
    down: () => {},
    move: () => {},
    up: () => {},
  };

  function isFlowLayout(): boolean {
    return window.innerWidth < 1200 || window.innerHeight < 641;
  }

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

    const palette = readPalette();
    const renderer = new TelescopeRenderer(canvas, model, {
      ink: palette.ink,
      accent: palette.accent,
      muted: palette.muted,
      isDark: palette.isDark,
    });
    const noise = new NoiseField(noiseCanvas, palette, waveCanvas);
    noise.setBaseCanvas(canvas);
    root.dataset.spin = '0.0000';
    root.dataset.energy = '0.000';

    let angleTarget = 0;
    let angle = 0;
    let angularVelocity = 0;
    let energy = 0;
    const ELEV_MID_DEG = (ELEVATION_MIN_DEG + ELEVATION_MAX_DEG) * 0.5;
    let elevation = ELEV_MID_DEG * DEG;
    let elevationTarget = elevation;
    let elevationVelocity = 0;
    /** False until the first mouse/pen move; keeps the ambient nod as a fallback. */
    let pointerDriven = false;
    let forceRender = true;
    let rafId = 0;
    let lastTime = performance.now();
    let lastSignalAt = 0;
    let lastSignalEnergy = 0;
    let lastSignalAngle = 0;
    let anchorX = 0;
    let anchorY = 0;
    let inView = true;
    let flowNow = isFlowLayout();
    let dragging = false;
    let dragPointerId = -1;
    let lastDragX = 0;

    // Angle drives the wheel-interpolated signals, so any angle change is emitted
    // every frame; energy-only updates stay throttled.
    const emitSignal = (now: number, force = false) => {
      const angleMoved = Math.abs(angle - lastSignalAngle) >= 0.00005;
      const energyMoved = Math.abs(energy - lastSignalEnergy) >= 0.025;
      if (!force) {
        if (!angleMoved && !energyMoved) return;
        if (!angleMoved && now - lastSignalAt < 90) return;
      } else if (!angleMoved && !energyMoved) {
        return;
      }
      lastSignalEnergy = energy;
      lastSignalAngle = angle;
      lastSignalAt = now;
      if (root) {
        root.dataset.spin = angle.toFixed(4);
        root.dataset.energy = energy.toFixed(3);
      }
      window.dispatchEvent(
        new CustomEvent('observatory:signal', {
          detail: { energy, angle, velocity: angularVelocity },
        }),
      );
    };

    const tick = (now: number) => {
      rafId = 0;
      if (!inView || document.hidden) return;

      const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000));
      lastTime = now;
      const flow = isFlowLayout();
      if (flow !== flowNow) {
        flowNow = flow;
        forceRender = true;
      }

      const reduced = prefersReducedMotion();
      const alpha = reduced ? 1 : 1 - Math.exp(-dt * 6.2);
      const previous = angle;
      angle += (angleTarget - angle) * alpha;
      if (Math.abs(angleTarget - angle) < 0.00004) angle = angleTarget;

      const previousElevation = elevation;
      // Until the mouse moves (touch devices, idle landing) the dish keeps its
      // slow ambient nod; once the pointer moves, pointer Y owns the elevation.
      if (!pointerDriven) {
        elevationTarget =
          clamp(ELEV_MID_DEG + 20 * Math.sin(angle * 0.55 + 0.25), ELEVATION_MIN_DEG, ELEVATION_MAX_DEG) *
          DEG;
      }
      if (reduced) {
        elevation = elevationTarget;
        elevationVelocity = 0;
      } else {
        const [nextElevation, nextVelocity] = smoothDamp(
          elevation,
          elevationTarget,
          elevationVelocity,
          ELEVATION_SMOOTH_TIME,
          dt,
        );
        const settled =
          Math.abs(elevationTarget - nextElevation) < 0.0004 && Math.abs(nextVelocity) < 0.02;
        elevation = settled ? elevationTarget : nextElevation;
        elevationVelocity = settled ? 0 : nextVelocity;
      }

      // Smoothed angular speed drives the rotation-induced noise field.
      const instantVelocity = Math.abs(angle - previous) / dt;
      angularVelocity +=
        (instantVelocity - angularVelocity) *
        (1 - Math.exp(-dt * (instantVelocity > angularVelocity ? 13 : 4.6)));
      const targetEnergy = clamp((angularVelocity - 0.07) * 0.62, 0, 1);
      energy += (targetEnergy - energy) * (1 - Math.exp(-dt * (targetEnergy > energy ? 13 : 3.8)));
      if (targetEnergy === 0 && energy < 0.004) energy = 0;

      if (forceRender || angle !== previous || elevation !== previousElevation) {
        const telemetry = renderer.render({ angle, elevation, flow, dt });
        anchorX = telemetry.anchorX;
        anchorY = telemetry.anchorY;
        forceRender = false;
        if (!ready) ready = true;
      }

      // Ambient noise is always alive; energy layers flare while spinning.
      noise.render({
        time: (now / 1000) % 100000,
        energy,
        flow,
        anchorX,
        anchorY,
      });

      emitSignal(now);
      if (energy === 0 && lastSignalEnergy > 0) emitSignal(now, true);

      rafId = requestAnimationFrame(tick);
    };

    const wake = () => {
      if (!rafId && !document.hidden && inView) {
        lastTime = performance.now();
        rafId = requestAnimationFrame(tick);
      }
    };

    const updateSize = () => {
      if (!root) return;
      const rect = root.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      renderer.resize(rect.width, rect.height, dpr);
      noise.resize(rect.width, rect.height, dpr);
      flowNow = isFlowLayout();
      forceRender = true;
      wake();
    };

    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey) return;
      const flow = isFlowLayout();
      // In the in-flow card only wheel events inside the stage drive the dish;
      // the rest of the page keeps native scrolling.
      if (flow && !(event.target instanceof Node && root?.contains(event.target))) return;
      event.preventDefault();
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? window.innerHeight : 1;
      const delta = clamp(event.deltaY * unit, -260, 260);
      angleTarget += delta * 0.0024;
      wake();
    };

    const onScroll = () => {
      if (!isFlowLayout()) return;
      wake();
    };

    // Pointer Y inside the stage maps linearly to elevation: top of the stage
    // aims highest (near zenith), bottom parks the dish low on the horizon.
    // SmoothDamp does the following; this only records the raw target.
    const onPointerMove = (event: PointerEvent) => {
      if (event.pointerType === 'touch' || !root) return;
      const rect = root.getBoundingClientRect();
      if (rect.height < 2) return;
      const ny = clamp((event.clientY - rect.top) / rect.height, 0, 1);
      elevationTarget = (ELEVATION_MAX_DEG - (ELEVATION_MAX_DEG - ELEVATION_MIN_DEG) * ny) * DEG;
      pointerDriven = true;
      wake();
    };

    pointerHandlers.down = (event: PointerEvent) => {
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      dragging = true;
      dragPointerId = event.pointerId;
      lastDragX = event.clientX;
      canvas?.setPointerCapture(event.pointerId);
    };

    pointerHandlers.move = (event: PointerEvent) => {
      if (!dragging || event.pointerId !== dragPointerId) return;
      const dx = event.clientX - lastDragX;
      lastDragX = event.clientX;
      if (dx === 0) return;
      angleTarget += dx * 0.0075;
      wake();
    };

    pointerHandlers.up = (event: PointerEvent) => {
      if (event.pointerId !== dragPointerId) return;
      dragging = false;
      if (canvas?.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
      dragPointerId = -1;
    };

    const onVisibility = () => {
      if (!document.hidden) {
        lastTime = performance.now();
        wake();
      }
    };

    const resizeObserver = new ResizeObserver(updateSize);
    resizeObserver.observe(root);
    updateSize();

    const intersectionObserver = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        inView = entry ? entry.isIntersecting : true;
        if (inView) {
          forceRender = true;
          wake();
        }
      },
      { rootMargin: '140px' },
    );
    intersectionObserver.observe(root);

    const themeObserver = new MutationObserver(() => {
      const next = readPalette();
      renderer.setPalette({
        ink: next.ink,
        accent: next.accent,
        muted: next.muted,
        isDark: next.isDark,
      });
      noise.setPalette(next);
      forceRender = true;
      wake();
    });
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });

    window.addEventListener('wheel', onWheel, { passive: false });
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', updateSize, { passive: true });
    window.addEventListener('pointermove', onPointerMove, { passive: true });
    document.addEventListener('visibilitychange', onVisibility);

    forceRender = true;
    wake();

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      resizeObserver.disconnect();
      intersectionObserver.disconnect();
      themeObserver.disconnect();
      window.removeEventListener('wheel', onWheel);
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', updateSize);
      window.removeEventListener('pointermove', onPointerMove);
      document.removeEventListener('visibilitychange', onVisibility);
      noise.dispose();
    };
  });
</script>

<div class={['stage', 'grid-ground', ready ? 'is-ready' : undefined]} bind:this={root}>
  <canvas
    bind:this={canvas}
    class="stage__canvas"
    aria-hidden="true"
    onpointerdown={(event) => pointerHandlers.down(event)}
    onpointermove={(event) => pointerHandlers.move(event)}
    onpointerup={(event) => pointerHandlers.up(event)}
    onpointercancel={(event) => pointerHandlers.up(event)}
  ></canvas>

  <canvas bind:this={noiseCanvas} class="stage__noise" aria-hidden="true"></canvas>
  <canvas bind:this={waveCanvas} class="stage__noise" aria-hidden="true"></canvas>

  <!-- Static schematic before hydration (and for no-JS browsers). -->
  <svg class="stage__fallback" viewBox="0 0 600 620" fill="none" aria-hidden="true">
    <g stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round">
      <path d="M88 196 330 64 542 278 286 430 88 196Z" opacity="0.55" />
      <ellipse cx="315" cy="247" rx="236" ry="126" transform="rotate(21 315 247)" />
      <ellipse cx="315" cy="247" rx="184" ry="96" transform="rotate(21 315 247)" opacity="0.55" />
      <ellipse cx="315" cy="247" rx="118" ry="58" transform="rotate(21 315 247)" opacity="0.45" />
      <ellipse cx="315" cy="247" rx="54" ry="25" transform="rotate(21 315 247)" opacity="0.4" />
      <path
        d="M130 180 350 92M196 148 424 142M268 112 486 210M104 236 458 338M166 314 414 386M236 384 358 410"
        opacity="0.45"
      />
      <path d="M154 166 374 102 364 76 342 62M462 324 374 102M204 142 374 92" stroke-width="1.6" />
      <path
        d="M246 386 204 476M388 338 398 470M214 474 398 470M254 472 224 544M378 472 404 544M198 544h230M222 512h184M236 584h148"
      />
      <circle cx="374" cy="102" r="12" />
    </g>
  </svg>
</div>

<style>
  /* Full-viewport stage behind the floating glass rail and top bar: grid,
     contour layer, telescope and noise form one continuous theme. */
  .stage {
    position: fixed;
    inset: 0;
    z-index: 0;
    overflow: hidden;
    pointer-events: none;
  }

  .stage__canvas {
    position: absolute;
    inset: 0;
    z-index: 0;
    display: block;
    width: 100%;
    height: 100%;
    cursor: ew-resize;
    touch-action: pan-y;
    pointer-events: auto;
  }

  .stage__noise {
    position: absolute;
    inset: 0;
    z-index: 2;
    display: block;
    width: 100%;
    height: 100%;
    pointer-events: none;
  }

  .stage__fallback {
    position: absolute;
    top: 56%;
    left: 60%;
    z-index: 3;
    width: min(52vw, 660px);
    height: auto;
    color: var(--color-ink);
    opacity: 0.26;
    transform: translate(-50%, -50%);
    transition: opacity var(--dur-slow) var(--ease-out-quart);
  }

  .stage.is-ready .stage__fallback {
    opacity: 0;
  }

  @media (max-width: 1199px), (max-height: 640px) and (min-width: 1200px) {
    .stage {
      position: relative;
      inset: auto;
      order: 2;
      height: clamp(460px, 118vw, 540px);
      margin: 0 var(--main-pad) var(--space-8);
      overflow: hidden;
      border: 1px solid var(--color-line);
      border-radius: var(--radius-xl);
      background-color: color-mix(in oklab, var(--color-panel) 64%, transparent);
      box-shadow: inset 0 1px 0 var(--color-glass-stroke);
    }

    .stage__fallback {
      top: 42%;
      left: 50%;
      width: 82%;
    }
  }

  @media (max-height: 640px) and (min-width: 1200px) {
    .stage {
      height: 540px;
    }
  }
</style>
