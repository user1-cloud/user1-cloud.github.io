<script lang="ts">
  import { onMount } from 'svelte';
  import { translate, type Locale } from '@/i18n';
  import { prefersReducedMotion } from '@/lib/motion';
  import type { TerrainMeshModel } from '@/lib/signal/terrainMesh';
  import type { BeaconAnchor, BeaconFieldModel } from '@/lib/beacon/field';
  import { buildRadioTelescope } from '@/lib/telescope/mesh';
  import {
    ELEVATION_MAX_DEG,
    ELEVATION_MIN_DEG,
    type TelescopePalette,
  } from '@/lib/telescope/renderer';
  import { NoiseField, type NoisePalette } from '@/lib/telescope/noise';
  import {
    BEACON_VIEW,
    beaconFocusTarget,
    collectEdges,
    createStageRenderer,
    type BeaconScreenPoint,
    type PanelModelKind,
    type RegisteredModel,
    type StageScene,
    type StageTelemetry,
  } from '@/lib/wireframe/stageRenderer';
  import { PANEL_MODEL_OF, type PanelPageKind, type StagePageConfig } from '@/lib/stageConfig';
  import { GPU_KIND, type GpuModelData } from '@/lib/wireframe/gpuStageData';
  import { hydrateUi } from '@/state/ui.svelte';

  const DEG = Math.PI / 180;

  let { locale = 'zh' }: { locale?: Locale } = $props();

  /** Pack multi-part meshes into one local-space vertex stream + part ids. */
  function packGpuParts(
    kind: number,
    parts: readonly Float32Array[],
    consts: readonly number[],
    slice: Float32Array | null = null,
  ): GpuModelData {
    let total = 0;
    for (const p of parts) total += p.length / 3;
    const positions = new Float32Array(total * 3);
    const ids = new Float32Array(total);
    let vertexOffset = 0;
    let floatOffset = 0;
    for (let part = 0; part < parts.length; part += 1) {
      const src = parts[part]!;
      const count = src.length / 3;
      positions.set(src, floatOffset);
      ids.fill(part, vertexOffset, vertexOffset + count);
      vertexOffset += count;
      floatOffset += src.length;
    }
    return { kind, count: total, positions, parts: ids, slice, consts };
  }

  /**
   * Home loads only the telescope. Every other wireframe (recorder, cassette,
   * theodolite, terrain) lives behind a dynamic import and is built the first
   * time a page needs it — prefetched on link intent, or on navigation.
   */
  const modelSources: Record<PanelModelKind, () => Promise<RegisteredModel>> = {
    recorder: async () => {
      const mod = await import('@/lib/recorder/mesh');
      const recorder = mod.buildRecorder();
      const rest = new Float32Array(recorder.vertexCount * 3);
      mod.writeRecorderWorld(recorder, 18 * DEG, -36 * DEG, 0, rest);
      return {
        count: recorder.vertexCount,
        rest,
        edges: () => collectEdges([recorder.deck, recorder.leftReel, recorder.rightReel]),
        write: (azimuth, pitch, _angle, spin, out) =>
          mod.writeRecorderWorld(recorder, azimuth, pitch, spin, out),
        gpu: packGpuParts(
          GPU_KIND.recorder,
          [recorder.deck.positions, recorder.leftReel.positions, recorder.rightReel.positions],
          [mod.REEL_X, mod.REEL_Y, mod.REEL_MOUNT_Z],
        ),
      };
    },
    cassette: async () => {
      const mod = await import('@/lib/cassette/mesh');
      const cassette = mod.buildCassette();
      const rest = new Float32Array(cassette.vertexCount * 3);
      mod.writeCassetteWorld(cassette, 18 * DEG, -36 * DEG, rest);
      return {
        count: cassette.vertexCount,
        rest,
        edges: () => collectEdges([cassette.mesh]),
        write: (azimuth, pitch, _angle, _spin, out) =>
          mod.writeCassetteWorld(cassette, azimuth, pitch, out),
        gpu: {
          kind: GPU_KIND.cassette,
          count: cassette.vertexCount,
          positions: cassette.mesh.positions,
          parts: null,
          slice: null,
          consts: [],
        },
      };
    },
    theodolite: async () => {
      const mod = await import('@/lib/theodolite/mesh');
      const theodolite = mod.buildTheodolite();
      const rest = new Float32Array(theodolite.vertexCount * 3);
      mod.writeTheodoliteWorld(theodolite, 18 * DEG, -36 * DEG, 0, rest);
      return {
        count: theodolite.vertexCount,
        rest,
        edges: () => collectEdges([theodolite.tripod, theodolite.alidade, theodolite.telescope]),
        write: (azimuth, pitch, _angle, spin, out) =>
          mod.writeTheodoliteWorld(theodolite, azimuth, pitch, spin, out),
        gpu: packGpuParts(
          GPU_KIND.theodolite,
          [
            theodolite.tripod.positions,
            theodolite.alidade.positions,
            theodolite.telescope.positions,
          ],
          [mod.ALIDADE_Y, mod.PIVOT_Y],
        ),
      };
    },
    calabi: async () => {
      const mod = await import('@/lib/calabi/mesh');
      const calabi = mod.buildCalabiYau();
      const rest = new Float32Array(calabi.vertexCount * 3);
      mod.writeCalabiWorld(calabi, 18 * DEG, -36 * DEG, 0, rest);
      return {
        count: calabi.vertexCount,
        rest,
        edges: () => collectEdges([calabi.mesh]),
        write: (azimuth, pitch, _angle, spin, out) =>
          mod.writeCalabiWorld(calabi, azimuth, pitch, spin, out),
        gpu: {
          kind: GPU_KIND.calabi,
          count: calabi.vertexCount,
          positions: calabi.mesh.positions,
          parts: null,
          slice: calabi.slice,
          consts: [],
        },
      };
    },
  };

  let terrainModulePromise: Promise<typeof import('@/lib/signal/terrainMesh')> | null = null;
  const loadTerrainModule = () => (terrainModulePromise ??= import('@/lib/signal/terrainMesh'));
  const ELEV_MID_DEG = (ELEVATION_MIN_DEG + ELEVATION_MAX_DEG) * 0.5;
  const ELEVATION_SMOOTH_TIME = 0.34;
  /** Home turntable: hard cap on horizontal slew speed, in radians per second. */
  const HOME_MAX_SPIN_SPEED = 0.42;
  /**
   * Wheel input — and horizontal mouse travel on the home page — changes the
   * turntable spin speed by this much per delta / pixel unit (rad/s).
   */
  const HOME_WHEEL_SPIN_GAIN = 0.0008;
  /**
   * Second-order (next) difference of horizontal mouse travel: adds a lead term
   * proportional to how much the per-event horizontal delta changed
   * (Δ²x = Δx − Δx_prev), so speeding up / reversing the pointer kicks the spin
   * target a little harder. Tuned independently from the first-order term.
   */
  const HOME_POINTER_ACCEL_GAIN = 0.0004;
  const HOME_POINTER_ACCEL_STEP = 0.0012;
  /** Drag input changes the turntable spin speed by this much per dragged pixel (rad/s). */
  const HOME_DRAG_SPIN_GAIN = 0.0016;
  /** Touch vertical drag tilts the home dish directly per pixel (rad target). */
  const TOUCH_HOME_TILT_GAIN = 0.0016;
  /** Touch horizontal drag turns panel / article wireframes per pixel (rad). */
  const TOUCH_PANEL_ROTATE_GAIN = 0.008;
  /**
   * Tiny ambient bias added to every page's wireframe turntable (rad/s), so the
   * model on every page keeps drifting gently instead of sitting perfectly still.
   * Kept below HOME_SPIN_ENERGY_FLOOR so it never energises the home noise field.
   */
  const MODEL_BIAS_SPIN = 0.012;
  /** Idle turntable speed for non-home models (rad/s). */
  const NON_HOME_SPIN = 0.05;
  /**
   * After the direct-load loader finishes (`observatory:boot-done`), the model
   * rotation eases in from standstill over this many ms instead of already
   * turning behind the loader / jumping straight to full speed. During the
   * loader the model stays completely still, so the ∞ dots and edge tracing
   * also stay pixel-aligned with the Stage frame they were sampled from.
   */
  const MODEL_SPIN_RAMP_MS = 1800;
  /** Frame-rate-independent smoothing time for easing actual spin speed toward the wheel target (s). */
  const HOME_SPIN_EASE_TIME = 0.28;
  /** Slight damping: time constant for the wheel-set spin speed to bleed off at rest (s). */
  const HOME_SPIN_DAMPING_TIME = 2.8;
  /** Reduced-motion fallback: wheel / drag step the angle directly instead of setting a spin speed. */
  const HOME_DIRECT_STEP = 0.0024;
  const HOME_DRAG_DIRECT_STEP = 0.0075;
  /** Angular speed below which the rotation-driven noise stays quiet (rad/s). */
  const HOME_SPIN_ENERGY_FLOOR = 0.07;
  /** Delay before any cross-model morph starts (telescope/cassette ↔ terrain/cassette). */
  const MORPH_DELAY_MS = 560;
  const CROSS_MORPH_DURATION_MS = 1900;
  const TERRAIN_MORPH_DELAY_MS = 240;
  const TERRAIN_MORPH_DURATION_MS = 1500;
  const VIEW_MORPH_DELAY_MS = 160;
  const VIEW_MORPH_DURATION_MS = 1100;
  /** Beacon class: wheel dolly/zoom + drag pan bounds and smoothing. */
  const BEACON_ZOOM_MIN = 1;
  const BEACON_ZOOM_MAX = 2.6;
  const BEACON_FOCUS_ZOOM = 1.8;
  const BEACON_ZOOM_GAIN = 0.0012;
  const BEACON_REVEAL_MS = 1000;
  /** Contour unfold waits until the beacon morph is nearly landed. */
  const BEACON_REVEAL_PROGRESS = 0.72;
  /** Generous magnetic snap range around a beacon (px), scaled down a touch on phones. */
  const BEACON_SNAP_RADIUS_DESKTOP = 150;
  const BEACON_SNAP_RADIUS_MOBILE = 96;
  /** Subtle pointer-driven camera pan, as a fraction of the viewport. */
  /** Hover pan saturates slightly before the viewport edge (within 10% band). */
  const BEACON_HOVER_EDGE = 0.8;
  /** Hover camera ranges (radians, full pointer travel): ±0.12 yaw, ±0.09 tilt. */
  const BEACON_HOVER_YAW = 0.24;
  const BEACON_HOVER_ELEV = 0.18;

  let root = $state<HTMLElement | null>(null);
  let canvas = $state<HTMLCanvasElement | null>(null);
  let noiseCanvas = $state<HTMLCanvasElement | null>(null);
  let waveCanvas = $state<HTMLCanvasElement | null>(null);
  let ready = $state(false);
  let activeModelKind = $state<
    'telescope' | 'recorder' | 'cassette' | 'calabi' | 'theodolite' | 'terrain' | 'beacon'
  >('telescope');
  const canvasLabel = $derived(
    activeModelKind === 'beacon'
      ? translate(locale, 'stage.beaconLabel')
      : activeModelKind === 'recorder'
        ? translate(locale, 'stage.recorderLabel')
        : activeModelKind === 'cassette'
          ? translate(locale, 'stage.cassetteLabel')
          : activeModelKind === 'calabi'
            ? translate(locale, 'stage.calabiLabel')
            : activeModelKind === 'theodolite'
              ? translate(locale, 'stage.theodoliteLabel')
              : activeModelKind === 'terrain'
                ? translate(locale, 'stage.terrainLabel')
                : undefined,
  );

  const pointerHandlers: {
    down: (event: PointerEvent) => void;
    move: (event: PointerEvent) => void;
    up: (event: PointerEvent) => void;
  } = {
    down: () => {},
    move: () => {},
    up: () => {},
  };

  const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

  /** Critically damped spring (SmoothDamp): follows the pointer target without overshoot. */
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

  function toRendererPalette(palette: NoisePalette): TelescopePalette {
    return {
      ink: palette.ink,
      accent: palette.accent,
      muted: palette.muted,
      isDark: palette.isDark,
    };
  }

  function readConfig(): StagePageConfig {
    const el = document.getElementById('stage-config');
    if (el?.textContent) {
      try {
        const parsed = JSON.parse(el.textContent) as StagePageConfig;
        if (
          parsed &&
          (parsed.kind === 'home' ||
            parsed.kind === 'record' ||
            parsed.kind === 'archive' ||
            parsed.kind === 'index' ||
            parsed.kind === 'about' ||
            parsed.kind === 'beacon' ||
            (parsed.kind === 'article' && parsed.article))
        ) {
          return parsed;
        }
      } catch {
        /* fall through to the home scene */
      }
    }
    return { kind: 'home' };
  }

  function articleElevation(angle: number): number {
    return (
      clamp(
        ELEV_MID_DEG + 20 * Math.sin(angle * 0.55 + 0.25),
        ELEVATION_MIN_DEG,
        ELEVATION_MAX_DEG,
      ) * DEG
    );
  }

  onMount(() => {
    hydrateUi();
    if (!root || !canvas || !noiseCanvas || !waveCanvas) return;
    const host = root;

    const palette = readPalette();
    const telescope = buildRadioTelescope();
    const renderer = createStageRenderer(canvas, telescope, toRendererPalette(palette));
    const noise = new NoiseField(noiseCanvas, palette, waveCanvas);
    // Touch devices: keep the noise overlay at 1x and drop its blurred shadows.
    const coarsePointer =
      typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
    const noiseDprCap = coarsePointer ? 1 : 2;
    noise.lowPower = coarsePointer;
    noise.setBaseCanvas(canvas);

    // Expose the current frame's projected vertices and model edges for the
    // boot loader: the ∞ dots land on the vertices and the settle phase strokes
    // the same edges (slot indices are shared with projectedVertices()).
    const stageHandle = {
      projectedVertices: () => renderer.getProjectedVertices(),
      projectedEdges: () => renderer.getProjectedEdges(),
      gpuInfo: () => renderer.debugGpuInfo(),
    };
    (
      window as unknown as { __observatoryStage?: typeof stageHandle }
    ).__observatoryStage = stageHandle;

    // Noise layer presence: direct loads start hidden (it gathers in after the
    // loader exits); beacon keeps it out and leaving beacon gathers it back.
    let noiseBootPending = document.documentElement.classList.contains('is-booting');
    let noiseHiddenForBeacon = false;
    // Model rotation stays frozen while the loader is up and only ramps in
    // gradually once the loading animation has finished (see tick()).
    let modelSpinGateReleased = !noiseBootPending;
    let modelSpinElapsed = modelSpinGateReleased ? MODEL_SPIN_RAMP_MS : 0;
    let idlePrefetchTimer = 0;
    const onBootDone = () => {
      if (!document.documentElement.classList.contains('is-booting')) {
        noiseBootPending = false;
        modelSpinGateReleased = true;
        if (pageKind !== 'beacon' && !noiseHiddenForBeacon) noise.setPresence(1);
        if (pageKind === 'home') {
          // Warm the record-page recorder after the hero entrance has settled so
          // the first hover on 「进入」 doesn't pay the mesh upload mid-pointer.
          window.clearTimeout(idlePrefetchTimer);
          idlePrefetchTimer = window.setTimeout(
            () => prefetchPath(locale === 'en' ? '/en/articles/' : '/articles/'),
            1100,
          );
        }
      }
    };
    window.addEventListener('observatory:boot-done', onBootDone);

    const terrainCache = new Map<string, TerrainMeshModel>();
    const modelJobs = new Map<PanelModelKind, Promise<void>>();

    /** Beacon field is built lazily the first time `/beacon/` is approached. */
    let beaconField: BeaconFieldModel | null = null;
    let beaconJob: Promise<BeaconFieldModel> | null = null;
    const loadBeaconField = (): Promise<BeaconFieldModel> => {
      if (beaconField) return Promise.resolve(beaconField);
      if (!beaconJob) {
        beaconJob = import('@/lib/beacon/field')
          .then((mod) => {
            if (!beaconField) beaconField = mod.buildBeaconField();
            return beaconField;
          })
          .catch((error) => {
            beaconJob = null;
            throw error;
          });
      }
      return beaconJob;
    };

    // Beacon camera state: actual values ease toward targets every frame.
    let selectedBeacon: string | null = null;
    let hoverBeacon: string | null = null;
    let beaconFocusX = 0;
    let beaconFocusZ = 0;
    let beaconFocusTX = 0;
    let beaconFocusTZ = 0;
    let beaconZoom = 1;
    let beaconZoomT = 1;
    let beaconYaw = 0;
    let beaconYawT = 0;
    let beaconElev = 0;
    let beaconElevT = 0;
    let beaconReveal = 1;
    let beaconRevealStarted = true;
    let beaconRevealAt = 0;
    let lastBeaconPoints: BeaconScreenPoint[] = [];
    let lastBeaconFrame: StageTelemetry['beaconFrame'] = null;
    let pendingBeaconFocusId: string | null = null;
    /** Pointer state used for magnetic hover and the subtle camera pan. */
    let beaconPointerInside = false;
    let beaconPointerX = 0;
    let beaconPointerY = 0;
    let beaconParallaxX = 0;
    let beaconParallaxZ = 0;
    let beaconParallaxTX = 0;
    let beaconParallaxTZ = 0;
    let lastBeaconSnapKey = '';

    const beaconSnapRadius = () =>
      window.innerWidth < 768 ? BEACON_SNAP_RADIUS_MOBILE : BEACON_SNAP_RADIUS_DESKTOP;

    /** Nearest beacon under a screen point; hit-tests the whole pylon silhouette
     *  (base → emitter tip), not just the tiny tip, so clicking the wireframe or
     *  its footprint always lands on the beacon. */
    const beaconHitAt = (x: number, y: number, radius = beaconSnapRadius()): string | null => {
      let hit: string | null = null;
      let best = radius * radius;
      for (const point of lastBeaconPoints) {
        const vx = point.x - point.baseX;
        const vy = point.y - point.baseY;
        const len2 = vx * vx + vy * vy;
        let t = len2 > 0 ? ((x - point.baseX) * vx + (y - point.baseY) * vy) / len2 : 0;
        t = clamp(t, 0, 1);
        const px = point.baseX + vx * t;
        const py = point.baseY + vy * t;
        const dx = x - px;
        const dy = y - py;
        const d2 = dx * dx + dy * dy;
        if (d2 < best) {
          best = d2;
          hit = point.id;
        }
      }
      return hit;
    };

    /** Keep the custom cursor magnetically locked to the hovered beacon. */
    const emitBeaconSnap = () => {
      const point = hoverBeacon
        ? (lastBeaconPoints.find((entry) => entry.id === hoverBeacon) ?? null)
        : null;
      if (!point) {
        if (lastBeaconSnapKey) {
          lastBeaconSnapKey = '';
          window.dispatchEvent(new CustomEvent('observatory:beacon-snap', { detail: null }));
        }
        return;
      }
      const state = selectedBeacon === point.id ? 'link' : 'select';
      const key = `${point.id}:${state}:${Math.round(point.x)}:${Math.round(point.y)}`;
      if (key === lastBeaconSnapKey) return;
      lastBeaconSnapKey = key;
      window.dispatchEvent(
        new CustomEvent('observatory:beacon-snap', {
          detail: { id: point.id, x: point.x, y: point.y, state },
        }),
      );
    };

    const clearBeaconHover = () => {
      beaconPointerInside = false;
      beaconYawT = 0;
      beaconElevT = 0;
      beaconParallaxTX = 0;
      beaconParallaxTZ = 0;
      if (hoverBeacon) {
        hoverBeacon = null;
        if (canvas) canvas.style.cursor = 'grab';
      }
      emitBeaconSnap();
    };
    let beaconDragging = false;
    let beaconDragPointerId = -1;
    let beaconDragStartX = 0;
    let beaconDragStartY = 0;
    let beaconDragStartFX = 0;
    let beaconDragStartFZ = 0;
    let beaconDragMoved = false;
    let beaconClickSuppressed = false;
    /** Active pointers on the map: one pans, two pinch-zoom around their midpoint. */
    const beaconPointers = new Map<number, { x: number; y: number }>();
    let beaconPinching = false;
    let beaconPinchStartDist = 1;
    let beaconPinchStartZoom = 1;
    let beaconPinchWorldX = 0;
    let beaconPinchWorldZ = 0;

    const beaconAnchorPoint = (): [number, number] => {
      const narrow = window.innerWidth < 720;
      return [
        window.innerWidth * (narrow ? BEACON_VIEW.mobileAnchorX : BEACON_VIEW.anchorX),
        window.innerHeight * (narrow ? BEACON_VIEW.mobileAnchorY : BEACON_VIEW.anchorY),
      ];
    };

    /** Pan bounds so the faded oval island always stays anchored on screen.
        The island is intentionally cropped at 1× (fitW/fitH > 1), which already
        gives a small pan range; zooming widens it proportionally. */
    const beaconPanBounds = (zoom: number): [number, number] => {
      const portrait = window.innerHeight > window.innerWidth * 1.05;
      const baseW = Math.max(1, portrait ? BEACON_VIEW.portraitFitW : BEACON_VIEW.fitW) * zoom;
      const baseH = Math.max(1, portrait ? BEACON_VIEW.portraitFitH : BEACON_VIEW.fitH) * zoom;
      return [
        BEACON_VIEW.ellipseRx * Math.max(0, 1 - 1 / baseW),
        BEACON_VIEW.ellipseRz * Math.max(0, 1 - 1 / baseH),
      ];
    };

    const clampBeaconFocus = (fx: number, fz: number, zoom: number): [number, number] => {
      const [maxX, maxZ] = beaconPanBounds(zoom);
      return [clamp(fx, -maxX, maxX), clamp(fz, -maxZ, maxZ)];
    };

    /** World-plane displacement that corresponds to a screen pixel offset at `zoom`. */
    const groundOffset = (dxPx: number, dyPx: number, zoom: number): [number, number] => {
      const az = -28 * DEG;
      const sinElev = Math.sin(BEACON_VIEW.camElevDeg * DEG);
      const kx = BEACON_VIEW.refWidth / Math.max(1, window.innerWidth) / zoom;
      const ky = BEACON_VIEW.refDepth / Math.max(1, window.innerHeight) / zoom;
      const rx = Math.cos(az);
      const rz = -Math.sin(az);
      const fx = Math.sin(az) / sinElev;
      const fz = Math.cos(az) / sinElev;
      return [dxPx * kx * rx + dyPx * ky * fx, dxPx * kx * rz + dyPx * ky * fz];
    };

    /**
     * Hover pan: map a normalized pointer offset (sx, sy ∈ [-1, 1]) to the full
     * pan range so the pointer reaching the trigger band puts the camera right
     * at the map edge, scaling automatically with the current zoom.
     */
    const beaconHoverPan = (sx: number, sy: number, zoom: number): [number, number] => {
      const [maxX, maxZ] = beaconPanBounds(zoom);
      const az = -28 * DEG;
      const sinElev = Math.sin(BEACON_VIEW.camElevDeg * DEG);
      const kx = BEACON_VIEW.refWidth / Math.max(1, window.innerWidth) / zoom;
      const ky = BEACON_VIEW.refDepth / Math.max(1, window.innerHeight) / zoom;
      const rx = Math.abs(Math.cos(az));
      const rz = Math.abs(Math.sin(az));
      const fx = Math.abs(Math.sin(az) / sinElev);
      const fz = Math.abs(Math.cos(az) / sinElev);
      const maxDxPx = Math.min(maxX / Math.max(1e-6, kx * rx), maxZ / Math.max(1e-6, kx * rz));
      const maxDyPx = Math.min(maxX / Math.max(1e-6, ky * fx), maxZ / Math.max(1e-6, ky * fz));
      return groundOffset(sx * maxDxPx, sy * maxDyPx, zoom);
    };

    const selectBeacon = (id: string | null) => {
      window.dispatchEvent(new CustomEvent('observatory:select', { detail: { id } }));
    };

    /** Exact focus target that places the beacon's pylon centre at viewport centre. */
    const beaconFocusFor = (
      anchor: BeaconAnchor,
      zoom: number,
      yawOffset = 0,
      elevOffset = 0,
    ): [number, number] => {
      const frame = lastBeaconFrame;
      if (!frame) return clampBeaconFocus(anchor.x, anchor.z, zoom);
      const midY = (anchor.baseY + anchor.topY) * 0.5;
      const rawX = frame.centerX + (window.innerWidth * 0.5 - frame.anchorX) / frame.scale;
      const rawY = frame.centerY + (window.innerHeight * 0.5 - frame.anchorY) / frame.scale;
      const [fx, fz] = beaconFocusTarget(
        anchor.x,
        midY,
        anchor.z,
        rawX,
        rawY,
        frame.focal,
        yawOffset,
        elevOffset,
      );
      return clampBeaconFocus(fx, fz, zoom);
    };

    /** First activation focuses a beacon; activating the focused one again opens its site. */
    const activateBeacon = (id: string) => {
      if (id === selectedBeacon) {
        window.dispatchEvent(new CustomEvent('observatory:beacon-open', { detail: { id } }));
        return;
      }
      selectBeacon(id);
    };

    let pageKind: StagePageConfig['kind'] = 'home';
    let activeScene: StageScene = { view: 'home', model: { kind: 'telescope' } };
    let transitionActive = false;
    let morphStartAt = 0;
    let morphDuration = 1;
    let progress = 1;

    let angle = 0;
    /** Ambient bias accumulated on top of `angle` for the rendered model only. */
    let biasAngle = 0;
    /** Home turntable angular velocity set by wheel / drag (rad/s), integrated into angle. */
    let homeSpin = 0;
    /** Wheel / drag commanded spin speed (rad/s); homeSpin eases toward it. */
    let homeSpinTarget = 0;
    let yaw = 0;
    let yawTarget = 0;
    let homeElevation = ELEV_MID_DEG * DEG;
    let homeElevationTarget = homeElevation;
    let homeElevationVelocity = 0;
    let pointerDriven = false;
    let angularVelocity = 0;
    let energy = 0;

    let forceRender = true;
    let rafId = 0;
    let lastTime = performance.now();
    let lastSignalAt = 0;
    let lastSignalEnergy = 0;
    let lastSignalAngle = 0;
    let lastRenderAngle = Number.NaN;
    let lastRenderElevation = Number.NaN;
    let lastRenderProgress = -1;
    let anchorX = 0;
    let anchorY = 0;
    let inView = true;
    let dragging = false;
    let dragPointerId = -1;
    let lastDragX = 0;
    let lastDragY = 0;
    /** Last mouse X seen on the home page (drives hover spin via delta travel). */
    let lastHoverX: number | null = null;
    /** Previous per-event horizontal delta, for the second-order difference term. */
    let lastHoverDx = 0;
    /** Window-level touch/pen drag state (works on top of cards and content panels). */
    let touchDragId = -1;
    let touchDragKind: 'home' | 'panel' | null = null;
    let touchStartX = 0;
    let touchStartY = 0;
    let touchLastX = 0;
    let touchLastY = 0;
    let touchLastTime = 0;
    let touchMoved = false;
    let touchHorizontalLock = false;
    let suppressClickUntil = 0;
    /** Screen-space pointer repulsion on the wireframe (canvas-local CSS px). */
    let repelPointerInside = false;
    let repelPointerX = 0;
    let repelPointerY = 0;

    host.dataset.spin = '0.0000';
    host.dataset.energy = '0.000';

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
      host.dataset.spin = angle.toFixed(4);
      host.dataset.energy = energy.toFixed(3);
      window.dispatchEvent(
        new CustomEvent('observatory:signal', {
          detail: { energy, angle, velocity: angularVelocity },
        }),
      );
    };

    const wake = () => {
      if (!rafId && inView && !document.hidden) {
        lastTime = performance.now();
        rafId = requestAnimationFrame(tick);
      }
    };

    /** Host box cached on resize; pointermove must never force a layout read. */
    let cachedHostRect: { left: number; top: number; width: number; height: number } | null = null;
    const readHostRect = () => {
      if (cachedHostRect) return cachedHostRect;
      const rect = host.getBoundingClientRect();
      cachedHostRect = { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
      return cachedHostRect;
    };

    const updateSize = () => {
      const rect = host.getBoundingClientRect();
      cachedHostRect = { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
      if (rect.width < 2 || rect.height < 2) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      renderer.resize(rect.width, rect.height, dpr);
      noise.resize(rect.width, rect.height, Math.min(dpr, noiseDprCap));
      forceRender = true;
      lastRenderProgress = -1;
      wake();
    };

    const startTransition = (next: StageScene, initial: boolean) => {
      let prev: StageScene;
      if (initial) {
        // Direct load: there is no previous page, so start from the target
        // scene itself. In particular an article page must present its terrain
        // immediately (no telescope→terrain intro), matching what the boot
        // loader's ∞ dots land on.
        prev = next;
      } else {
        prev = activeScene;
      }

      const reduced = prefersReducedMotion();
      const same =
        prev.view === next.view &&
        prev.model.kind === next.model.kind &&
        (prev.model.kind !== 'terrain' ||
          (next.model.kind === 'terrain' && prev.model.terrain === next.model.terrain));

      if (same) {
        // Already heading to this scene: let the in-flight morph finish.
        if (transitionActive && !initial) return;
        activeScene = next;
        activeModelKind = next.model.kind;
        transitionActive = false;
        progress = 1;
        renderer.setScene(next, next, { alignFromTo: initial });
        forceRender = true;
        lastRenderProgress = -1;
        wake();
        return;
      }

      if (reduced) {
        activeScene = next;
        activeModelKind = next.model.kind;
        transitionActive = false;
        progress = 1;
        renderer.setScene(next, next);
        forceRender = true;
        lastRenderProgress = -1;
        wake();
        return;
      }

      const kindChanged = prev.model.kind !== next.model.kind;
      let duration = VIEW_MORPH_DURATION_MS;
      let delay = VIEW_MORPH_DELAY_MS;
      if (kindChanged) {
        duration = CROSS_MORPH_DURATION_MS;
        delay = MORPH_DELAY_MS;
      } else if (prev.model.kind === 'terrain') {
        duration = TERRAIN_MORPH_DURATION_MS;
        delay = TERRAIN_MORPH_DELAY_MS;
      }
      if (initial) delay = MORPH_DELAY_MS;

      // Mid-flight navigation, or leaving the beacon survey after panning /
      // zooming its camera: resume from the currently rendered frame (snapshot
      // of the last frame) instead of restarting from the previous rest pose.
      // The frozen snapshot carries the live beacon camera (focus / zoom /
      // tilt) and contour layer, so the morph visibly departs from what is on
      // screen. Keep the full base duration rather than scaling by remaining
      // progress (which made resumed motion visibly faster).
      if (
        !initial &&
        ((transitionActive && progress < 1) || prev.view === 'beacon') &&
        renderer.setSceneFromCurrent(next)
      ) {
        activeScene = next;
        activeModelKind = next.model.kind;
        progress = 0;
        transitionActive = true;
        morphStartAt = performance.now();
        morphDuration = Math.max(650, duration);
        forceRender = true;
        lastRenderProgress = -1;
        wake();
        return;
      }

      activeScene = next;
      activeModelKind = next.model.kind;
      progress = 0;
      transitionActive = true;
      morphStartAt = performance.now() + delay;
      morphDuration = duration;
      renderer.setScene(prev, next, {
        alignFromTo: initial && kindChanged && prev.model.kind === 'telescope',
      });
      forceRender = true;
      lastRenderProgress = -1;
      wake();
    };

    /** Build + register a panel model once; concurrent callers share the same job. */
    const ensureModel = (kind: PanelModelKind): Promise<void> => {
      if (renderer.hasModel(kind)) return Promise.resolve();
      const pending = modelJobs.get(kind);
      if (pending) return pending;
      const job = modelSources[kind]()
        .then((model) => {
          if (!renderer.hasModel(kind)) renderer.registerModel(kind, model);
        })
        .catch((error) => {
          modelJobs.delete(kind);
          throw error;
        });
      modelJobs.set(kind, job);
      return job;
    };

    const sceneForConfig = async (config: StagePageConfig): Promise<StageScene> => {
      if (config.kind === 'home') {
        return { view: 'home', model: { kind: 'telescope' } };
      }
      if (config.kind === 'beacon') {
        const field = await loadBeaconField();
        beaconField = field;
        return { view: 'beacon', model: { kind: 'beacon', field } };
      }
      if (config.kind === 'article' && config.article) {
        const articleId = config.article.id;
        let mesh = terrainCache.get(articleId);
        if (!mesh) {
          const { buildTerrainMesh } = await loadTerrainModule();
          mesh = terrainCache.get(articleId) ?? buildTerrainMesh(config.article);
          terrainCache.set(articleId, mesh);
        }
        return { view: 'article', model: { kind: 'terrain', terrain: mesh } };
      }
      // Every other page is the shared `panel` class; the page only picks the model.
      const panelKind: PanelPageKind =
        config.kind === 'record'
          ? 'record'
          : config.kind === 'archive'
            ? 'archive'
            : config.kind === 'index'
              ? 'index'
              : 'about';
      const modelKind = PANEL_MODEL_OF[panelKind];
      await ensureModel(modelKind);
      return { view: 'panel', model: { kind: modelKind } };
    };

    /** Warm the next page's wireframe when a link is hovered or focused. */
    const prefetchPath = (href: string) => {
      let url: URL;
      try {
        url = new URL(href, window.location.href);
      } catch {
        return;
      }
      if (url.origin !== window.location.origin) return;
      const path = url.pathname;
      let job: Promise<unknown> | null = null;
      if (path === '/articles/' || path === '/articles') {
        job = ensureModel('recorder');
      } else if (path.startsWith('/articles/archive/index')) {
        job = ensureModel('calabi');
      } else if (path.startsWith('/articles/archive')) {
        job = ensureModel('cassette');
      } else if (path.startsWith('/about')) {
        job = ensureModel('theodolite');
      } else if (path.startsWith('/beacon')) {
        job = loadBeaconField();
      } else if (path.startsWith('/articles/')) {
        job = loadTerrainModule();
      }
      if (job) void job.catch(() => {});
    };

    const onPrefetchPointer = (event: PointerEvent) => {
      if (event.pointerType === 'touch') return;
      const target =
        event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[href]') : null;
      if (target) prefetchPath(target.getAttribute('href') ?? '');
    };

    const onPrefetchFocus = (event: FocusEvent) => {
      const target =
        event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[href]') : null;
      if (target) prefetchPath(target.getAttribute('href') ?? '');
    };

    let configSeq = 0;
    /** False only until the first page's scene has resolved: the Stage must not
     *  paint its default home telescope (or fire stage-ready) before the real
     *  page model is known, otherwise the boot loader's dot landing would lock
     *  onto the telescope even on article pages. */
    let initialSceneReady = false;

    const applyConfig = async (initial: boolean) => {
      const seq = (configSeq += 1);
      const config = readConfig();
      const nextKind = config.kind;
      let nextScene: StageScene;
      try {
        nextScene = await sceneForConfig(config);
      } catch (error) {
        if (seq === configSeq) {
          console.warn('[stage] background model failed to load', error);
          // Let the page fall back to the default model instead of hanging the
          // boot gate on `stage-ready`.
          initialSceneReady = true;
          forceRender = true;
          wake();
        }
        return;
      }
      // A newer navigation superseded this one while its model was loading.
      if (seq !== configSeq) return;

      const enteringBeacon = nextKind === 'beacon' && pageKind !== 'beacon';
      if (nextKind !== pageKind) {
        if (nextKind === 'home') {
          // Convert the article turntable angle (spin + yaw) into the home turntable
          // angle so the telescope pose stays continuous across the page change.
          angle = angle + yaw;
          homeSpin = 0;
          homeSpinTarget = 0;
          dragging = false;
          yaw = 0;
          yawTarget = 0;
          homeElevation = articleElevation(angle);
          homeElevationTarget = homeElevation;
          homeElevationVelocity = 0;
          pointerDriven = false;
          angularVelocity = 0;
          lastHoverX = null;
          lastHoverDx = 0;
        } else if (pageKind === 'home') {
          homeSpin = 0;
          homeSpinTarget = 0;
          dragging = false;
          yaw = 0;
          yawTarget = 0;
          lastHoverX = null;
          lastHoverDx = 0;
        }
        if (pageKind === 'beacon' && nextKind !== 'beacon') {
          selectedBeacon = null;
          hoverBeacon = null;
          beaconPointerInside = false;
          beaconParallaxX = 0;
          beaconParallaxZ = 0;
          beaconParallaxTX = 0;
          beaconParallaxTZ = 0;
          lastBeaconSnapKey = '';
          window.dispatchEvent(new CustomEvent('observatory:beacon-snap', { detail: null }));
          beaconDragging = false;
          beaconPinching = false;
          beaconPointers.clear();
          beaconDragPointerId = -1;
          if (canvas) canvas.style.cursor = '';
          host.dataset.beacon = '';
        }
        pageKind = nextKind;
      }
      // The beacon survey is a clean 3D terrain plate: remove the paper noise,
      // drifting blocks and radio-wave interference behind the contours — but
      // let the noise layer break into dots and exit instead of snapping away.
      if (noiseCanvas) {
        if (nextKind === 'beacon') {
          if (noiseHiddenForBeacon) {
            /* already hidden */
          } else if (noiseBootPending) {
            noise.setPresence(0, true);
            noiseCanvas.style.display = 'none';
            noiseHiddenForBeacon = true;
          } else {
            noise.setPresence(0);
          }
        } else {
          // Restore on every non-beacon config, even if the beacon exit fade
          // was interrupted before the canvas reached display:none. Otherwise
          // a quick beacon → other-page bounce leaves the presence target at 0
          // and the noise layer (blocks + waveform) never comes back.
          if (noiseCanvas.style.display === 'none') noiseCanvas.style.display = '';
          noiseHiddenForBeacon = false;
          if (noiseBootPending) {
            noise.setPresence(0, true);
          } else {
            noise.setPresence(1);
          }
        }
      }

      if (nextKind === 'beacon') {
        if (nextScene.model.kind === 'beacon') beaconField = nextScene.model.field;
        const anchor =
          selectedBeacon && beaconField
            ? (beaconField.beacons.find((entry) => entry.id === selectedBeacon) ?? null)
            : null;
        const [tx, tz] = anchor
          ? beaconFocusFor(anchor, BEACON_FOCUS_ZOOM)
          : ([0, 0] as const);
        pendingBeaconFocusId = anchor && !lastBeaconFrame ? selectedBeacon : null;
        beaconFocusTX = tx;
        beaconFocusTZ = tz;
        beaconFocusX = tx;
        beaconFocusZ = tz;
        beaconZoomT = anchor ? BEACON_FOCUS_ZOOM : BEACON_ZOOM_MIN;
        beaconZoom = beaconZoomT;
        beaconYaw = 0;
        beaconYawT = 0;
        beaconElev = 0;
        beaconElevT = 0;
        beaconParallaxX = 0;
        beaconParallaxZ = 0;
        beaconParallaxTX = 0;
        beaconParallaxTZ = 0;
        if (enteringBeacon) {
          const reduced = prefersReducedMotion();
          beaconReveal = reduced ? 1 : 0;
          beaconRevealStarted = reduced;
          beaconRevealAt = performance.now() + 140;
        }
        host.dataset.beacon = selectedBeacon ?? '';
      }

      updateSize();
      if (nextKind === 'home') {
        // SignalGallery reads dataset.spin on mount after the swap.
        host.dataset.spin = angle.toFixed(4);
        host.dataset.energy = energy.toFixed(3);
      }
      if (initial) initialSceneReady = true;
      startTransition(nextScene, initial);
    };

    function tick(now: number) {
      rafId = 0;
      if (!inView || document.hidden) return;
      // First scene not resolved yet: draw nothing so the initial frame (and the
      // boot loader's projected-vertex snapshot) is the page's own model.
      if (!initialSceneReady) return;

      const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000));
      lastTime = now;
      const reduced = prefersReducedMotion();

      if (transitionActive) {
        if (now >= morphStartAt) {
          progress = Math.min(1, (now - morphStartAt) / morphDuration);
          if (progress >= 1) {
            progress = 1;
            transitionActive = false;
            renderer.setScene(activeScene, activeScene);
          }
        } else {
          progress = 0;
        }
      }

      if (pageKind === 'beacon') {
        if (beaconRevealStarted) {
          if (beaconReveal < 1) {
            beaconReveal = Math.min(1, (now - beaconRevealAt) / BEACON_REVEAL_MS);
          }
        } else {
          const readyToReveal = transitionActive
            ? progress >= BEACON_REVEAL_PROGRESS
            : now >= beaconRevealAt;
          if (readyToReveal) {
            beaconRevealStarted = true;
            beaconRevealAt = now;
            beaconReveal = 0;
          }
        }
      } else {
        beaconReveal = 1;
        beaconRevealStarted = true;
      }

      const previousAngle = angle;
      const previousElevation = homeElevation;
      // Rotation ease-in: 0 while the loader covers the page, then smoothstep
      // from 0 → 1 over MODEL_SPIN_RAMP_MS after `observatory:boot-done`.
      if (modelSpinGateReleased && modelSpinElapsed < MODEL_SPIN_RAMP_MS) {
        modelSpinElapsed = Math.min(MODEL_SPIN_RAMP_MS, modelSpinElapsed + dt * 1000);
      }
      const spinU = clamp(modelSpinElapsed / MODEL_SPIN_RAMP_MS, 0, 1);
      const modelSpinRamp = spinU * spinU * (3 - 2 * spinU);
      if (!reduced) biasAngle += MODEL_BIAS_SPIN * modelSpinRamp * dt;
      let renderAngle = 0;

      if (pageKind === 'home') {
        if (reduced) {
          homeSpin = 0;
          homeSpinTarget = 0;
          homeElevation = homeElevationTarget;
          homeElevationVelocity = 0;
        } else {
          // Wheel and drag both change angular velocity; angle is its time integral,
          // so the dish keeps turning at the chosen speed instead of seeking a
          // position. Slight damping lets the commanded speed bleed off once input
          // is quiet, so the dish coasts to rest instead of spinning forever.
          homeSpinTarget *= Math.exp(-dt / HOME_SPIN_DAMPING_TIME);
          if (Math.abs(homeSpinTarget) < 0.0005) homeSpinTarget = 0;
          // Interpolate the actual speed toward the commanded target so input steps
          // ease into acceleration / braking instead of jumping the angular velocity.
          homeSpin += (homeSpinTarget - homeSpin) * (1 - Math.exp(-dt / HOME_SPIN_EASE_TIME));
          if (Math.abs(homeSpinTarget - homeSpin) < 0.0004) homeSpin = homeSpinTarget;
          if (homeSpinTarget === 0 && Math.abs(homeSpin) < 0.0004) homeSpin = 0;
          angle += homeSpin * dt;

          if (!pointerDriven) {
            homeElevationTarget =
              clamp(
                ELEV_MID_DEG + 20 * Math.sin((angle + biasAngle) * 0.55 + 0.25),
                ELEVATION_MIN_DEG,
                ELEVATION_MAX_DEG,
              ) * DEG;
          }
          const [nextElevation, nextVelocity] = smoothDamp(
            homeElevation,
            homeElevationTarget,
            homeElevationVelocity,
            ELEVATION_SMOOTH_TIME,
            dt,
          );
          const settled =
            Math.abs(homeElevationTarget - nextElevation) < 0.0004 && Math.abs(nextVelocity) < 0.02;
          homeElevation = settled ? homeElevationTarget : nextElevation;
          homeElevationVelocity = settled ? 0 : nextVelocity;
        }
        renderAngle = angle + biasAngle;
      } else {
        if (!reduced) angle += dt * NON_HOME_SPIN * modelSpinRamp;
        yaw += (yawTarget - yaw) * (1 - Math.exp(-dt * 3.2));
        renderAngle = angle + yaw + biasAngle;
      }

      if (pageKind === 'beacon') {
        if (reduced) {
          beaconFocusX = beaconFocusTX;
          beaconFocusZ = beaconFocusTZ;
          beaconZoom = beaconZoomT;
          beaconYaw = 0;
          beaconElev = 0;
          beaconParallaxX = 0;
          beaconParallaxZ = 0;
        } else {
          const kFocus = 1 - Math.exp(-dt * 3.4);
          const kZoom = 1 - Math.exp(-dt * 4.2);
          const kView = 1 - Math.exp(-dt * 2.6);
          const kPan = 1 - Math.exp(-dt * 4.4);
          beaconFocusX += (beaconFocusTX - beaconFocusX) * kFocus;
          beaconFocusZ += (beaconFocusTZ - beaconFocusZ) * kFocus;
          beaconZoom += (beaconZoomT - beaconZoom) * kZoom;
          beaconYaw += (beaconYawT - beaconYaw) * kView;
          beaconElev += (beaconElevT - beaconElev) * kView;
          beaconParallaxX += (beaconParallaxTX - beaconParallaxX) * kPan;
          beaconParallaxZ += (beaconParallaxTZ - beaconParallaxZ) * kPan;
          if (Math.abs(beaconFocusTX - beaconFocusX) < 0.002) beaconFocusX = beaconFocusTX;
          if (Math.abs(beaconFocusTZ - beaconFocusZ) < 0.002) beaconFocusZ = beaconFocusTZ;
          if (Math.abs(beaconZoomT - beaconZoom) < 0.001) beaconZoom = beaconZoomT;
        }
      }

      if (pageKind === 'home') {
        const instantVelocity = Math.abs(angle - previousAngle) / dt;
        angularVelocity +=
          (instantVelocity - angularVelocity) *
          (1 - Math.exp(-dt * (instantVelocity > angularVelocity ? 13 : 4.6)));
        // Energy is calibrated against the capped top speed, so a sustained
        // full-speed slew still lights the noise field all the way up.
        const targetEnergy = clamp(
          (angularVelocity - HOME_SPIN_ENERGY_FLOOR) /
            (HOME_MAX_SPIN_SPEED - HOME_SPIN_ENERGY_FLOOR),
          0,
          1,
        );
        energy +=
          (targetEnergy - energy) * (1 - Math.exp(-dt * (targetEnergy > energy ? 13 : 3.8)));
        if (targetEnergy === 0 && energy < 0.004) energy = 0;
      } else {
        const targetIsTerrain = activeScene.model.kind === 'terrain';
        const transit = targetIsTerrain && !reduced ? Math.sin(Math.PI * clamp(progress, 0, 1)) : 0;
        const targetEnergy = clamp(
          transit * 0.92 + Math.min(1, Math.abs(yawTarget - yaw) * 1.6),
          0,
          1,
        );
        energy += (targetEnergy - energy) * (1 - Math.exp(-dt * (targetEnergy > energy ? 9 : 3.4)));
        if (targetEnergy === 0 && energy < 0.004) energy = 0;
      }

      const needsRender =
        forceRender ||
        transitionActive ||
        pageKind !== 'home' ||
        renderAngle !== lastRenderAngle ||
        homeElevation !== lastRenderElevation ||
        progress !== lastRenderProgress;

      if (needsRender) {
        const beaconRenderFocus =
          pageKind === 'beacon'
            ? clampBeaconFocus(
                beaconFocusX + beaconParallaxX,
                beaconFocusZ + beaconParallaxZ,
                beaconZoom,
              )
            : null;
        const telemetry = renderer.render({
          angle: renderAngle,
          spin: angle + biasAngle,
          homeElevation,
          progress,
          beaconFocusX: beaconRenderFocus ? beaconRenderFocus[0] : beaconFocusX + beaconParallaxX,
          beaconFocusZ: beaconRenderFocus ? beaconRenderFocus[1] : beaconFocusZ + beaconParallaxZ,
          beaconZoom,
          beaconYaw: reduced ? 0 : beaconYaw,
          beaconElev: reduced ? 0 : beaconElev,
          beaconSelected: selectedBeacon,
          beaconHover: hoverBeacon,
          beaconReveal: reduced ? 1 : beaconReveal,
          time: (now / 1000) % 100000,
          repel:
            !reduced && pageKind !== 'beacon' && repelPointerInside
              ? { x: repelPointerX, y: repelPointerY }
              : null,
          dt,
        });
        anchorX = telemetry.anchorX;
        anchorY = telemetry.anchorY;
        lastBeaconPoints = telemetry.beacons;
        lastBeaconFrame = telemetry.beaconFrame;
        if (
          pageKind === 'beacon' &&
          pendingBeaconFocusId &&
          pendingBeaconFocusId === selectedBeacon &&
          lastBeaconFrame &&
          beaconField
        ) {
          const anchor = beaconField.beacons.find((entry) => entry.id === pendingBeaconFocusId);
          if (anchor) {
            const zoom = Math.max(BEACON_FOCUS_ZOOM, beaconZoomT);
            const [fx, fz] = beaconFocusFor(anchor, zoom);
            beaconFocusTX = fx;
            beaconFocusTZ = fz;
            if (prefersReducedMotion()) {
              beaconFocusX = fx;
              beaconFocusZ = fz;
            }
          }
          pendingBeaconFocusId = null;
        }
        forceRender = false;
        lastRenderAngle = renderAngle;
        lastRenderElevation = homeElevation;
        lastRenderProgress = progress;
        if (!ready) {
          ready = true;
          window.__observatoryStageReady = true;
          window.dispatchEvent(
            new CustomEvent('observatory:stage-ready', { detail: { kind: pageKind } }),
          );
        }
      }

      if (pageKind === 'beacon') {
        if (beaconPointerInside && !beaconDragging && !beaconPinching) {
          const hit = beaconHitAt(beaconPointerX, beaconPointerY);
          if (hit !== hoverBeacon) {
            hoverBeacon = hit;
            if (canvas) canvas.style.cursor = hit ? 'pointer' : 'grab';
          }
        }
        // Callout labels and intro cards are DOM overlays; keep them glued to
        // the projected beacon bases as the camera pans, zooms and parallaxes.
        window.dispatchEvent(
          new CustomEvent('observatory:beacon-points', {
            detail: { points: lastBeaconPoints, hover: hoverBeacon },
          }),
        );
        emitBeaconSnap();
      }

      if (pageKind !== 'beacon') {
        noise.render({
          time: (now / 1000) % 100000,
          energy,
          flow: false,
          anchorX,
          anchorY,
        });
      } else if (!noiseHiddenForBeacon) {
        // Let the noise layer finish its dot exit while leaving for /beacon/,
        // then hide the canvas once it is fully gone.
        noise.render({
          time: (now / 1000) % 100000,
          energy,
          flow: false,
          anchorX,
          anchorY,
        });
        if (noise.presence <= 0.002 && noiseCanvas) {
          noiseCanvas.style.display = 'none';
          noiseHiddenForBeacon = true;
        }
      }

      if (pageKind === 'home') {
        emitSignal(now);
        if (energy === 0 && lastSignalEnergy > 0) emitSignal(now, true);
      }

      rafId = requestAnimationFrame(tick);
    }

    const onWheel = (event: WheelEvent) => {
      if (pageKind === 'beacon') {
        event.preventDefault();
        const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? window.innerHeight : 1;
        const delta = clamp(event.deltaY * unit, -320, 320);
        if (delta === 0) return;
        const nextZoom = clamp(
          beaconZoomT * Math.exp(-delta * BEACON_ZOOM_GAIN),
          BEACON_ZOOM_MIN,
          BEACON_ZOOM_MAX,
        );
        const [ax, ay] = beaconAnchorPoint();
        const dx = event.clientX - ax;
        const dy = event.clientY - ay;
        const before = groundOffset(dx, dy, beaconZoomT);
        const after = groundOffset(dx, dy, nextZoom);
        let [nx, nz] = clampBeaconFocus(
          beaconFocusTX + before[0] - after[0],
          beaconFocusTZ + before[1] - after[1],
          nextZoom,
        );
        beaconZoomT = nextZoom;
        // Wheel zoom takes over from hover: clear hover drift, and keep the
        // focused beacon centered under the new zoom.
        beaconParallaxTX = 0;
        beaconParallaxTZ = 0;
        beaconYawT = 0;
        beaconElevT = 0;
        if (selectedBeacon) {
          const anchor = beaconField?.beacons.find((entry) => entry.id === selectedBeacon);
          if (anchor) {
            const [fx, fz] = beaconFocusFor(anchor, nextZoom);
            nx = fx;
            nz = fz;
          }
        }
        beaconFocusTX = nx;
        beaconFocusTZ = nz;
        if (prefersReducedMotion()) {
          beaconZoom = nextZoom;
          beaconFocusX = nx;
          beaconFocusZ = nz;
        }
        wake();
        return;
      }
      if (pageKind !== 'home' || event.ctrlKey) return;
      event.preventDefault();
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? window.innerHeight : 1;
      const delta = clamp(event.deltaY * unit, -260, 260);
      applyHomeSpinInput(delta * HOME_WHEEL_SPIN_GAIN, delta * HOME_DIRECT_STEP);
      wake();
    };

    /** Shared wheel / drag / horizontal-hover input: nudges the commanded spin speed
     *  (or steps angle under reduced motion). */
    const applyHomeSpinInput = (speedDelta: number, directAngleDelta: number) => {
      if (prefersReducedMotion()) {
        angle += directAngleDelta;
      } else {
        homeSpinTarget = clamp(
          homeSpinTarget + speedDelta,
          -HOME_MAX_SPIN_SPEED,
          HOME_MAX_SPIN_SPEED,
        );
      }
    };

    const onPointerMove = (event: PointerEvent) => {
      if (event.pointerType === 'touch') {
        repelPointerInside = false;
        return;
      }
      const rect = cachedHostRect ?? readHostRect();
      repelPointerX = event.clientX - rect.left;
      repelPointerY = event.clientY - rect.top;
      repelPointerInside = true;
      if (pageKind === 'beacon') {
        if (beaconDragging || beaconPinching) return;
        // Overlay cards and shell UI (rails, nav panels, dialogs) sit above the
        // map: no beacon hover, no magnetic snap, no camera pan while on them.
        const overCard =
          event.target instanceof Element &&
          event.target.closest('[data-beacon-intro], nav, #rail, .dock, [role="dialog"], .search-scrim');
        if (overCard) {
          beaconPointerInside = false;
          if (hoverBeacon) {
            hoverBeacon = null;
            if (canvas) canvas.style.cursor = 'grab';
          }
          emitBeaconSnap();
          return;
        }
        beaconPointerInside = true;
        beaconPointerX = event.clientX;
        beaconPointerY = event.clientY;
        const hit = beaconHitAt(event.clientX, event.clientY);
        if (hit !== hoverBeacon) {
          hoverBeacon = hit;
          if (canvas) canvas.style.cursor = hit ? 'pointer' : 'grab';
          wake();
        }
        const nx = clamp(event.clientX / Math.max(1, window.innerWidth), 0, 1);
        const ny = clamp(event.clientY / Math.max(1, window.innerHeight), 0, 1);
        // Hover-driven camera motion is a 1× (minimum zoom) affordance only.
        // Once zoomed in, the view is steered by drag / pinch instead.
        if (beaconZoomT > BEACON_ZOOM_MIN + 0.001) {
          beaconYawT = 0;
          beaconElevT = 0;
          beaconParallaxTX = 0;
          beaconParallaxTZ = 0;
          if (selectedBeacon) {
            const anchor = beaconField?.beacons.find((entry) => entry.id === selectedBeacon);
            if (anchor) {
              const [fx, fz] = beaconFocusFor(anchor, beaconZoomT);
              beaconFocusTX = fx;
              beaconFocusTZ = fz;
            }
          }
          emitBeaconSnap();
          wake();
          return;
        }
        beaconYawT = (nx - 0.5) * BEACON_HOVER_YAW;
        beaconElevT = (ny - 0.5) * -BEACON_HOVER_ELEV;
        if (selectedBeacon) {
          // Focused beacon: hover orbits the camera around it, re-solving the
          // focus target so the pylon stays dead-centre (no parallax drift).
          beaconParallaxTX = 0;
          beaconParallaxTZ = 0;
          const anchor = beaconField?.beacons.find((entry) => entry.id === selectedBeacon);
          if (anchor) {
            const [fx, fz] = beaconFocusFor(anchor, beaconZoomT, beaconYawT, beaconElevT);
            beaconFocusTX = fx;
            beaconFocusTZ = fz;
          }
        } else {
          // Camera pan: map the pointer across the viewport to the full pan
          // range; reaching the inner 10% edge band already pins it to the edge.
          const sx = clamp((nx - 0.5) / (0.5 * BEACON_HOVER_EDGE), -1, 1);
          const sy = clamp((ny - 0.5) / (0.5 * BEACON_HOVER_EDGE), -1, 1);
          const pan = beaconHoverPan(sx, sy, beaconZoomT);
          beaconParallaxTX = pan[0];
          beaconParallaxTZ = pan[1];
        }
        emitBeaconSnap();
        wake();
        return;
      }
      if (pageKind === 'home') {
        if (rect.height < 2) return;
        const ny = clamp((event.clientY - rect.top) / rect.height, 0, 1);
        homeElevationTarget =
          (ELEVATION_MAX_DEG - (ELEVATION_MAX_DEG - ELEVATION_MIN_DEG) * ny) * DEG;
        pointerDriven = true;
        // Horizontal travel nudges the same spin-speed target the wheel feeds,
        // so the dish accelerates / coasts with damping instead of tracking the
        // pointer position. Skipped while dragging (drag applies its own input).
        const px = event.clientX;
        if (lastHoverX !== null && !dragging) {
          const dx = px - lastHoverX;
          // Next-order difference: how much this event's horizontal delta differs
          // from the previous one (pointer acceleration / direction reversal).
          const ddx = dx - lastHoverDx;
          lastHoverDx = dx;
          if (dx !== 0 || ddx !== 0) {
            applyHomeSpinInput(
              dx * HOME_WHEEL_SPIN_GAIN + ddx * HOME_POINTER_ACCEL_GAIN,
              dx * HOME_DIRECT_STEP + ddx * HOME_POINTER_ACCEL_STEP,
            );
          }
        } else {
          lastHoverDx = 0;
        }
        lastHoverX = px;
        wake();
      } else {
        const nx = clamp(event.clientX / Math.max(1, window.innerWidth), 0, 1);
        yawTarget = (nx - 0.5) * 1.3;
        wake();
      }
    };

    pointerHandlers.down = (event: PointerEvent) => {
      if (pageKind === 'beacon') {
        if (event.pointerType === 'mouse' && event.button !== 0) return;
        beaconPointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
        canvas?.setPointerCapture(event.pointerId);
        if (beaconPointers.size === 1) {
          beaconDragging = true;
          beaconPinching = false;
          beaconDragMoved = false;
          beaconClickSuppressed = false;
          beaconDragPointerId = event.pointerId;
          beaconDragStartX = event.clientX;
          beaconDragStartY = event.clientY;
          // Fold any hover pan into the committed focus and clear the drift so
          // the drag starts seamlessly from what is currently on screen.
          const [bx, bz] = clampBeaconFocus(
            beaconFocusX + beaconParallaxX,
            beaconFocusZ + beaconParallaxZ,
            beaconZoom,
          );
          beaconFocusX = bx;
          beaconFocusZ = bz;
          beaconFocusTX = bx;
          beaconFocusTZ = bz;
          beaconParallaxX = 0;
          beaconParallaxZ = 0;
          beaconParallaxTX = 0;
          beaconParallaxTZ = 0;
          beaconYawT = 0;
          beaconElevT = 0;
          beaconDragStartFX = beaconFocusTX;
          beaconDragStartFZ = beaconFocusTZ;
          if (canvas) canvas.style.cursor = 'grabbing';
        } else if (beaconPointers.size === 2) {
          // Second finger: switch from pan to pinch-zoom around the midpoint.
          const pts = [...beaconPointers.values()];
          beaconDragging = false;
          beaconPinching = true;
          beaconDragMoved = true;
          beaconPinchStartDist = Math.max(
            1,
            Math.hypot(pts[0]!.x - pts[1]!.x, pts[0]!.y - pts[1]!.y),
          );
          beaconPinchStartZoom = beaconZoomT;
          const midX = (pts[0]!.x + pts[1]!.x) * 0.5;
          const midY = (pts[0]!.y + pts[1]!.y) * 0.5;
          const [ax, ay] = beaconAnchorPoint();
          const off = groundOffset(midX - ax, midY - ay, beaconPinchStartZoom);
          beaconPinchWorldX = beaconFocusTX + off[0];
          beaconPinchWorldZ = beaconFocusTZ + off[1];
        }
        return;
      }
      if (pageKind !== 'home') return;
      // Mouse drag is handled directly on the canvas; touch and pen go through the
      // window-level gesture handler so the drag also works over signal cards.
      if (event.pointerType !== 'mouse' || event.button !== 0) return;
      dragging = true;
      dragPointerId = event.pointerId;
      lastDragX = event.clientX;
      lastDragY = event.clientY;
      canvas?.setPointerCapture(event.pointerId);
    };

    pointerHandlers.move = (event: PointerEvent) => {
      if (pageKind === 'beacon') {
        if (!beaconPointers.has(event.pointerId)) return;
        beaconPointers.set(event.pointerId, { x: event.clientX, y: event.clientY });

        if (beaconPinching && beaconPointers.size >= 2) {
          const pts = [...beaconPointers.values()];
          const dist = Math.max(1, Math.hypot(pts[0]!.x - pts[1]!.x, pts[0]!.y - pts[1]!.y));
          const nextZoom = clamp(
            beaconPinchStartZoom * (dist / beaconPinchStartDist),
            BEACON_ZOOM_MIN,
            BEACON_ZOOM_MAX,
          );
          const midX = (pts[0]!.x + pts[1]!.x) * 0.5;
          const midY = (pts[0]!.y + pts[1]!.y) * 0.5;
          const [ax, ay] = beaconAnchorPoint();
          const off = groundOffset(midX - ax, midY - ay, nextZoom);
          const [nx, nz] = clampBeaconFocus(
            beaconPinchWorldX - off[0],
            beaconPinchWorldZ - off[1],
            nextZoom,
          );
          beaconZoomT = nextZoom;
          beaconFocusTX = nx;
          beaconFocusTZ = nz;
          if (prefersReducedMotion()) {
            beaconZoom = nextZoom;
            beaconFocusX = nx;
            beaconFocusZ = nz;
          }
          wake();
          return;
        }

        if (!beaconDragging || event.pointerId !== beaconDragPointerId) return;
        const dx = event.clientX - beaconDragStartX;
        const dy = event.clientY - beaconDragStartY;
        if (!beaconDragMoved && Math.hypot(dx, dy) > 4) beaconDragMoved = true;
        if (!beaconDragMoved) return;
        const off = groundOffset(dx, dy, beaconZoom);
        const [nx, nz] = clampBeaconFocus(
          beaconDragStartFX - off[0],
          beaconDragStartFZ - off[1],
          beaconZoomT,
        );
        beaconFocusTX = nx;
        beaconFocusTZ = nz;
        if (prefersReducedMotion()) {
          beaconFocusX = nx;
          beaconFocusZ = nz;
        }
        wake();
        return;
      }
      if (!dragging || event.pointerId !== dragPointerId) return;
      const dx = event.clientX - lastDragX;
      const dy = event.clientY - lastDragY;
      lastDragX = event.clientX;
      lastDragY = event.clientY;
      // Touch has no wheel: horizontal drag turns like desktop; vertical swipes
      // also nudge the turntable so the single-screen home never feels stuck.
      const dragDelta = event.pointerType === 'touch' ? dx - dy * (0.004 / 0.0075) : dx;
      if (dragDelta === 0) return;
      applyHomeSpinInput(dragDelta * HOME_DRAG_SPIN_GAIN, dragDelta * HOME_DRAG_DIRECT_STEP);
      wake();
    };

    pointerHandlers.up = (event: PointerEvent) => {
      if (pageKind === 'beacon' && beaconPointers.has(event.pointerId)) {
        const solePointer = beaconPointers.size === 1;
        const wasTap =
          solePointer &&
          event.pointerId === beaconDragPointerId &&
          !beaconDragMoved &&
          !beaconPinching &&
          event.type === 'pointerup';
        const wasTouch = event.pointerType !== 'mouse';
        beaconPointers.delete(event.pointerId);
        if (canvas?.hasPointerCapture(event.pointerId))
          canvas.releasePointerCapture(event.pointerId);

        if (wasTap && wasTouch) {
          beaconClickSuppressed = true;
          window.setTimeout(() => {
            beaconClickSuppressed = false;
          }, 350);
          const hit = beaconHitAt(event.clientX, event.clientY);
          if (hit) activateBeacon(hit);
          else if (selectedBeacon) selectBeacon(null);
        }

        if (beaconPointers.size === 0) {
          if (beaconDragMoved || beaconPinching || wasTouch) {
            beaconClickSuppressed = true;
            window.setTimeout(() => {
              beaconClickSuppressed = false;
            }, 350);
          }
          beaconDragging = false;
          beaconPinching = false;
          beaconDragPointerId = -1;
          if (canvas) canvas.style.cursor = hoverBeacon ? 'pointer' : 'grab';
        } else if (beaconPointers.size === 1) {
          // One finger lifted during a pinch: continue as a pan with the other.
          const [remainingId, pos] = [...beaconPointers.entries()][0]!;
          beaconPinching = false;
          beaconDragging = true;
          beaconDragMoved = true;
          beaconDragPointerId = remainingId;
          beaconDragStartX = pos.x;
          beaconDragStartY = pos.y;
          beaconDragStartFX = beaconFocusTX;
          beaconDragStartFZ = beaconFocusTZ;
        }
        wake();
        return;
      }
      if (event.pointerId !== dragPointerId) return;
      dragging = false;
      if (canvas?.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
      dragPointerId = -1;
    };

    const onBeaconClick = (event: MouseEvent) => {
      if (pageKind !== 'beacon') return;
      if (beaconClickSuppressed) {
        beaconClickSuppressed = false;
        return;
      }
      if (event.button !== 0) return;
      const hit = beaconHitAt(event.clientX, event.clientY);
      if (hit) activateBeacon(hit);
      else if (selectedBeacon) selectBeacon(null);
    };

    const onBeaconSelect = (event: Event) => {
      const detail = (event as CustomEvent<{ id?: string | null } | undefined>).detail;
      const rawId = detail && typeof detail.id === 'string' ? detail.id : null;
      selectedBeacon = rawId;
      host.dataset.beacon = rawId ?? '';
      if (pageKind !== 'beacon') return;
      let tx = 0;
      let tz = 0;
      let targetZoom = BEACON_ZOOM_MIN;
      pendingBeaconFocusId = null;
      if (rawId && beaconField) {
        const anchor = beaconField.beacons.find((entry) => entry.id === rawId);
        if (anchor) {
          targetZoom = Math.max(BEACON_FOCUS_ZOOM, Math.min(BEACON_ZOOM_MAX, beaconZoomT));
          const clamped = beaconFocusFor(anchor, targetZoom);
          tx = clamped[0];
          tz = clamped[1];
          if (!lastBeaconFrame) pendingBeaconFocusId = rawId;
        }
      }
      beaconFocusTX = tx;
      beaconFocusTZ = tz;
      beaconZoomT = targetZoom;
      // Lock the hover drift while a beacon is focused so it stays centred.
      beaconParallaxTX = 0;
      beaconParallaxTZ = 0;
      beaconYawT = 0;
      beaconElevT = 0;
      // A card may now sit under a stationary pointer: drop any hover lock.
      if (beaconPointerInside) {
        const under = document.elementFromPoint(beaconPointerX, beaconPointerY);
        if (under?.closest('[data-beacon-intro], [data-beacon-trigger]')) {
          beaconPointerInside = false;
          hoverBeacon = null;
          if (canvas) canvas.style.cursor = 'grab';
          emitBeaconSnap();
        }
      }
      if (prefersReducedMotion()) {
        beaconFocusX = tx;
        beaconFocusZ = tz;
        beaconZoom = targetZoom;
      }
      wake();
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || pageKind !== 'beacon') return;
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        target.closest('input, textarea, select, [contenteditable="true"]')
      ) {
        return;
      }
      if (
        selectedBeacon ||
        beaconZoomT > BEACON_ZOOM_MIN + 0.01 ||
        Math.hypot(beaconFocusTX, beaconFocusTZ) > 0.05
      ) {
        selectBeacon(null);
      }
    };

    const onVisibility = () => {
      if (!document.hidden) {
        lastTime = performance.now();
        wake();
      }
    };

    /**
     * Window-level touch / pen drag: on the home page horizontal travel feeds the
     * shared spin-speed target (same easing / damping as the wheel) and vertical
     * travel steers the elevation target smoothly; on panel / article pages it
     * turns the ambient wireframe. Vertical swipes on scrollable content pages are
     * left untouched so page scrolling still works.
     */
    const resetTouchDrag = () => {
      touchDragId = -1;
      touchDragKind = null;
      touchMoved = false;
      touchHorizontalLock = false;
    };

    const onTouchDragDown = (event: PointerEvent) => {
      if (event.pointerType === 'mouse') return;
      if (pageKind === 'beacon') return;
      if (touchDragId !== -1) return;
      const target = event.target instanceof Element ? event.target : null;
      if (
        target &&
        target.closest('#rail, .dock, nav, [role="dialog"], input, textarea, select, button')
      ) {
        return;
      }
      touchDragId = event.pointerId;
      touchDragKind = pageKind === 'home' ? 'home' : 'panel';
      touchStartX = event.clientX;
      touchStartY = event.clientY;
      touchLastX = event.clientX;
      touchLastY = event.clientY;
      touchLastTime = performance.now();
      touchMoved = false;
      touchHorizontalLock = false;
    };

    const onTouchDragMove = (event: PointerEvent) => {
      if (event.pointerId !== touchDragId || !touchDragKind) return;
      const dx = event.clientX - touchLastX;
      const dy = event.clientY - touchLastY;
      const totalX = event.clientX - touchStartX;
      const totalY = event.clientY - touchStartY;
      const now = performance.now();

      if (!touchMoved) {
        if (Math.hypot(totalX, totalY) < 6) return;
        touchMoved = true;
        touchLastX = event.clientX - dx;
        touchLastY = event.clientY - dy;
      }

      if (touchDragKind === 'home') {
        touchLastX = event.clientX;
        touchLastY = event.clientY;
        touchLastTime = now;
        pointerDriven = true;
        if (dx !== 0) applyHomeSpinInput(dx * HOME_DRAG_SPIN_GAIN, dx * HOME_DRAG_DIRECT_STEP);
        if (dy !== 0) {
          homeElevationTarget = clamp(
            homeElevationTarget - dy * TOUCH_HOME_TILT_GAIN,
            ELEVATION_MIN_DEG * DEG,
            ELEVATION_MAX_DEG * DEG,
          );
        }
        wake();
        return;
      }

      // Panel / article pages: only take over once the gesture is clearly
      // horizontal so vertical content scrolling stays native.
      if (!touchHorizontalLock) {
        if (Math.abs(totalX) < 8) return;
        if (Math.abs(totalY) * 1.1 > Math.abs(totalX)) {
          resetTouchDrag();
          return;
        }
        touchHorizontalLock = true;
        touchLastX = event.clientX;
        touchLastY = event.clientY;
        return;
      }
      touchLastX = event.clientX;
      touchLastY = event.clientY;
      yawTarget += dx * TOUCH_PANEL_ROTATE_GAIN;
      wake();
    };

    const onTouchDragUp = (event: PointerEvent) => {
      if (event.pointerId !== touchDragId) return;
      const moved = touchMoved;
      resetTouchDrag();
      if (!moved) return;
      suppressClickUntil = performance.now() + 420;
      wake();
    };

    const onTouchDragClickCapture = (event: MouseEvent) => {
      if (performance.now() < suppressClickUntil) {
        event.preventDefault();
        event.stopPropagation();
        suppressClickUntil = 0;
      }
    };

    const onPointerLeaveWindow = (event: PointerEvent) => {
      if (event.pointerType === 'touch') return;
      if (event.relatedTarget) return;
      repelPointerInside = false;
      lastHoverX = null;
      lastHoverDx = 0;
      if (pageKind === 'beacon') clearBeaconHover();
      wake();
    };

    const onWindowBlur = () => {
      repelPointerInside = false;
      lastHoverX = null;
      lastHoverDx = 0;
      if (pageKind === 'beacon') clearBeaconHover();
      wake();
    };

    const onAfterSwap = () => {
      void applyConfig(false);
    };

    const resizeObserver = new ResizeObserver(updateSize);
    resizeObserver.observe(host);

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
    intersectionObserver.observe(host);

    const themeObserver = new MutationObserver(() => {
      const next = readPalette();
      renderer.setPalette(toRendererPalette(next));
      noise.setPalette(next);
      forceRender = true;
      wake();
    });
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });

    window.addEventListener('wheel', onWheel, { passive: false });
    window.addEventListener('resize', updateSize, { passive: true });
    window.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('pointerover', onPrefetchPointer, { passive: true });
    window.addEventListener('focusin', onPrefetchFocus);
    window.addEventListener('pointerout', onPointerLeaveWindow, { passive: true });
    window.addEventListener('pointerdown', onTouchDragDown, { capture: true, passive: true });
    window.addEventListener('pointermove', onTouchDragMove, { capture: true, passive: true });
    window.addEventListener('pointerup', onTouchDragUp, { capture: true, passive: true });
    window.addEventListener('pointercancel', onTouchDragUp, { capture: true, passive: true });
    window.addEventListener('click', onTouchDragClickCapture, true);
    window.addEventListener('blur', onWindowBlur);
    window.addEventListener('observatory:select', onBeaconSelect);
    window.addEventListener('keydown', onKeyDown);
    canvas?.addEventListener('click', onBeaconClick);
    document.addEventListener('visibilitychange', onVisibility);
    document.addEventListener('astro:after-swap', onAfterSwap);

    void applyConfig(true);

    return () => {
      configSeq += 1;
      window.clearTimeout(idlePrefetchTimer);
      window.removeEventListener('observatory:boot-done', onBootDone);
      if (
        (window as unknown as { __observatoryStage?: typeof stageHandle }).__observatoryStage ===
        stageHandle
      ) {
        delete (window as unknown as { __observatoryStage?: typeof stageHandle }).__observatoryStage;
      }
      if (rafId) cancelAnimationFrame(rafId);
      resizeObserver.disconnect();
      intersectionObserver.disconnect();
      themeObserver.disconnect();
      window.removeEventListener('wheel', onWheel);
      window.removeEventListener('resize', updateSize);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerover', onPrefetchPointer);
      window.removeEventListener('focusin', onPrefetchFocus);
      window.removeEventListener('pointerout', onPointerLeaveWindow);
      window.removeEventListener('pointerdown', onTouchDragDown, { capture: true });
      window.removeEventListener('pointermove', onTouchDragMove, { capture: true });
      window.removeEventListener('pointerup', onTouchDragUp, { capture: true });
      window.removeEventListener('pointercancel', onTouchDragUp, { capture: true });
      window.removeEventListener('click', onTouchDragClickCapture, true);
      window.removeEventListener('blur', onWindowBlur);
      window.removeEventListener('observatory:select', onBeaconSelect);
      window.removeEventListener('keydown', onKeyDown);
      window.dispatchEvent(new CustomEvent('observatory:beacon-snap', { detail: null }));
      canvas?.removeEventListener('click', onBeaconClick);
      document.removeEventListener('visibilitychange', onVisibility);
      document.removeEventListener('astro:after-swap', onAfterSwap);
      noise.dispose();
      renderer.dispose();
    };
  });
</script>

<div class={['stage', 'grid-ground', ready ? 'is-ready' : undefined]} bind:this={root}>
  <canvas
    bind:this={canvas}
    class="stage__canvas"
    data-lenis-prevent
    aria-label={canvasLabel}
    aria-hidden={canvasLabel ? undefined : 'true'}
    onpointerdown={(event) => pointerHandlers.down(event)}
    onpointermove={(event) => pointerHandlers.move(event)}
    onpointerup={(event) => pointerHandlers.up(event)}
    onpointercancel={(event) => pointerHandlers.up(event)}
  ></canvas>

  <canvas bind:this={noiseCanvas} class="stage__noise" aria-hidden="true"></canvas>
  <canvas bind:this={waveCanvas} class="stage__noise" aria-hidden="true"></canvas>

  <!-- Static schematic before hydration (home page only; hidden elsewhere via CSS). -->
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
  /* Full-viewport stage behind the floating glass rail and content panels:
     grid, contour layer, telescope/terrain and noise form one continuous theme. */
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
    pointer-events: none;
  }

  :global(.scene) .stage__canvas {
    pointer-events: auto;
    cursor: ew-resize;
    /* The home scene is a single fixed screen: drag turns the dish on touch too. */
    touch-action: none;
  }

  /* Beacon class: the contour map is the surface the page's overlays float on. */
  :global(body[data-page-class='beacon']) .stage__canvas {
    pointer-events: auto;
    cursor: grab;
    /* Touch pans and pinch-zooms the map instead of scrolling the page. */
    touch-action: none;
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
    display: none;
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

  :global(.scene) .stage__fallback {
    display: block;
  }

  .stage.is-ready .stage__fallback {
    opacity: 0;
  }
</style>
