<script lang="ts">
  import { onMount } from 'svelte';
  import { translate, type Locale, type MessageKey } from '@/i18n';

  let { locale = 'zh' }: { locale?: Locale } = $props();

  interface TargetInfo {
    state: 'arrow' | 'link' | 'signal' | 'section' | 'enter' | 'menu' | 'toggle' | 'select';
    label: string;
  }

  interface SnapTarget extends TargetInfo {
    el: HTMLElement;
    rect: DOMRect;
  }

  const STATE_ACTION: Record<TargetInfo['state'], MessageKey> = {
    arrow: 'cursor.action.open',
    link: 'cursor.action.open',
    signal: 'cursor.action.signal',
    section: 'cursor.action.section',
    enter: 'cursor.action.enter',
    menu: 'cursor.action.menu',
    toggle: 'cursor.action.toggle',
    select: 'cursor.action.select',
  };

  const TRAIL_COUNT = 6;
  const SNAP_ZONE = 26;

  // ── Flight kinematics ─────────────────────────────────────────────────────
  // The locator box's journey between two controls is generated from three
  // motor-control models instead of hand-tuned curves:
  //   · duration      — Fitts's law: MT = a + b·log2(2D/W + 1)
  //   · speed profile — minimum-jerk: s(t) = 10t³ − 15t⁴ + 6t⁵
  //   · path shape    — 2/3 power law: curvature κ ∝ v⁻³ (regularised at the
  //                     zero-speed ends by a small speed floor)
  const FLIGHT_FITTS_A = 0.13; // s — intercept
  const FLIGHT_FITTS_B = 0.11; // s per bit — Fitts slope
  const FLIGHT_MIN_MS = 240;
  const FLIGHT_MAX_MS = 680;
  const FLIGHT_CHASE_MIN_MS = 170;
  const FLIGHT_CHASE_MAX_MS = 620;
  const FLIGHT_TURN = 1.5; // rad — total heading change of the 2/3-law arc
  const FLIGHT_SPEED_FLOOR = 0.3; // regulariser for κ ∝ v⁻³ near v → 0
  const FLIGHT_SAMPLES = 48;

  interface LawArcSample {
    along: number;
    lateral: number;
  }

  /**
   * Pre-integrate the 2/3-power-law path for a standstill-to-standstill transit.
   * Traversal follows the minimum-jerk speed profile f(t); heading turns at a
   * rate proportional to f·(f+floor)⁻³, i.e. κ ∝ v⁻³, swept through `turn`
   * radians over the flight. The result is expressed in a chord-relative frame:
   * `along` runs 0→1 from start to end centre, `lateral` is the sideways bulge
   * as a fraction of the travel distance (positive = left of travel direction,
   * which reads as "upward" for rightward motion on screen). Samples are indexed
   * by time fraction, so the minimum-jerk ease is already baked in.
   */
  function buildLawArc(turn: number, floor: number, samples: number): LawArcSample[] {
    const speed = (t: number) => 30 * t * t * (1 - t) * (1 - t); // ∫₀¹ speed dt = 1
    const turnRate = (t: number) => {
      const v = speed(t);
      return v / Math.pow(v + floor, 3); // dθ/dt ∝ v·κ with κ = C/(v + floor)³
    };
    const sub = 16;
    const steps = samples * sub;
    let weightSum = 0;
    for (let i = 0; i < steps; i += 1) weightSum += turnRate((i + 0.5) / steps);

    let thetaAcc = 0;
    let heading = 0;
    let x = 0;
    let y = 0;
    let prev = 0;
    const raw: { x: number; y: number }[] = [{ x: 0, y: 0 }];
    for (let s = 1; s <= samples; s += 1) {
      const t = s / samples;
      for (let k = 0; k < sub; k += 1) {
        const tm = prev + ((t - prev) * (k + 0.5)) / sub;
        const dt = (t - prev) / sub;
        thetaAcc += turnRate(tm) * dt;
        heading = (turn * thetaAcc) / weightSum;
        x += Math.cos(heading) * speed(tm) * dt;
        y += Math.sin(heading) * speed(tm) * dt;
      }
      raw.push({ x, y });
      prev = t;
    }

    const chordSq = x * x + y * y;
    const mid = raw[Math.floor(samples * 0.5)]!;
    const midCross = (x * mid.y - y * mid.x) / chordSq;
    const flip = midCross < 0 ? -1 : 1; // orient the bulge to the left of travel
    return raw.map((p) => ({
      along: (p.x * x + p.y * y) / chordSq,
      lateral: (flip * (x * p.y - y * p.x)) / chordSq,
    }));
  }

  const LAW_ARC = buildLawArc(FLIGHT_TURN, FLIGHT_SPEED_FLOOR, FLIGHT_SAMPLES);

  function lawArcAt(u: number): LawArcSample {
    const clamped = Math.min(1, Math.max(0, u));
    const f = clamped * FLIGHT_SAMPLES;
    const i = Math.min(FLIGHT_SAMPLES - 1, Math.floor(f));
    const a = LAW_ARC[i]!;
    const b = LAW_ARC[i + 1]!;
    const k = f - i;
    return {
      along: a.along + (b.along - a.along) * k,
      lateral: a.lateral + (b.lateral - a.lateral) * k,
    };
  }

  const TARGET_SELECTOR =
    'a[href], button:not([disabled]), [role="button"], [role="menuitem"], [role="menuitemcheckbox"], [role="switch"], [data-cursor]';

  /** Fixed shell UI (rails, nav panels, dialogs) outranks page content: while
   *  the pointer is over one of these layers only controls inside that same
   *  layer may be snapped to or magnet-activated — never a button hidden behind. */
  const SHELL_LAYER_SELECTOR =
    '.signal-nav, #rail, .dock, .signal-toggle, [role="dialog"], .search-scrim, .skip-link';

  let rootEl = $state<HTMLDivElement | null>(null);
  let enabled = $state(false);

  function classify(el: HTMLElement): TargetInfo {
    const explicit = el.dataset.cursor;
    const dataLabel = el.dataset.cursorLabel?.trim();
    const fallbackState: TargetInfo['state'] =
      explicit === 'signal'
        ? 'signal'
        : explicit === 'link'
          ? 'link'
          : el.classList.contains('rail__link')
            ? 'section'
            : el.classList.contains('pill')
              ? 'enter'
              : el.classList.contains('qm__trigger')
                ? 'menu'
                : el.getAttribute('role') === 'menuitemcheckbox' ||
                    el.getAttribute('role') === 'switch' ||
                    el.getAttribute('aria-pressed') !== null
                  ? 'toggle'
                  : el.matches('a[href]') || el.getAttribute('role') === 'menuitem'
                    ? 'link'
                    : el.matches('button')
                      ? 'arrow'
                      : 'select';

    let label = dataLabel;
    if (!label) {
      const railTitle = el.classList.contains('rail__link') ? el.getAttribute('title') : null;
      const text = el.querySelector('.qm__label')?.textContent?.trim() || el.textContent?.trim();
      const aria = el.getAttribute('aria-label')?.trim();
      label =
        railTitle || aria || (text ? text.slice(0, 18) : '') || translate(locale, STATE_ACTION[fallbackState]);
    }
    return { state: fallbackState, label };
  }

  onMount(() => {
    if (!rootEl) return;
    const root = rootEl;
    const reticle = root.querySelector<HTMLElement>('[data-cursor-reticle]')!;
    const snapbox = root.querySelector<HTMLElement>('[data-cursor-snapbox]')!;
    const locator = root.querySelector<HTMLElement>('[data-cursor-locator]')!;
    const modeEl = root.querySelector<HTMLElement>('[data-cursor-mode]')!;
    const coordsEl = root.querySelector<HTMLElement>('[data-cursor-coords]')!;
    const polarEl = root.querySelector<HTMLElement>('[data-cursor-polar]')!;
    const axisX = root.querySelector<HTMLElement>('[data-cursor-axis-x]')!;
    const axisY = root.querySelector<HTMLElement>('[data-cursor-axis-y]')!;
    const trailEls = Array.from(root.querySelectorAll<HTMLElement>('[data-cursor-trail]'));
    const mirrorEl = root.querySelector<HTMLElement>('[data-cursor-mirror]')!;
    let mirroredMarkup = '';

    /** Mirror the snapped control's own glyph so cursor and button icons match. */
    function syncMirror(el: HTMLElement | null) {
      let svg: SVGElement | null = null;
      if (el && !el.dataset.cursor && el.matches('.tool, .qm__trigger, button, .channel')) {
        svg = el.querySelector<SVGElement>('svg');
      }
      const markup = svg ? svg.outerHTML : '';
      if (markup === mirroredMarkup) return;
      mirroredMarkup = markup;
      root.classList.toggle('is-mirrored', Boolean(markup));
      mirrorEl.innerHTML = markup;
    }

    const media = window.matchMedia('(hover: hover) and (pointer: fine)');
    let active = false;
    let rafId = 0;
    let lastTime = performance.now();
    let visible = false;
    let pressed = false;

    let rawX = window.innerWidth * 0.5;
    let rawY = window.innerHeight * 0.5;
    let dotX = rawX;
    let dotY = rawY;
    let started = false;

    let targets: SnapTarget[] = [];
    let currentSnap: SnapTarget | null = null;
    /** Control currently snapped to by the cursor; carries `data-cursor-hover`
     *  so CSS hover visuals match what the reticle/locator frame shows. */
    let snapHoverEl: HTMLElement | null = null;

    function setSnapHover(el: HTMLElement | null): void {
      if (el === snapHoverEl) return;
      snapHoverEl?.removeAttribute('data-cursor-hover');
      snapHoverEl = el;
      if (el) el.setAttribute('data-cursor-hover', '');
    }
    /** Shell layer currently under the pointer (null when over page content). */
    let pointerLayer: Element | null = null;
    /** Magnetic lock onto a beacon projected on the canvas (from Stage). */
    let beaconSnap: { x: number; y: number; state: 'select' | 'link' } | null = null;
    /** Beacon-page pointer focus: keep the cursor at the pointer but show the
     *  select/focus icon instead of snapping away to the target. */
    let pointerFocus = false;
    let pointerFocusMode: 'select' | 'link' = 'select';
    let currentState = 'default';
    let currentModeText = '';
    let currentSnapshot: SnapTarget | null = null;
    let rectsDirty = true;
    let lastRectRefresh = 0;
    let lastHudUpdate = 0;
    let swallowClickUntil = 0;
    let locatorWidth = 120;
    let locatorHeight = 26;
    let stageEl: HTMLElement | null = null;
    let stageRect: { left: number; top: number; width: number; height: number } | null = null;
    let stageRectDirty = true;
    let locatorObserver: ResizeObserver | null = null;
    let lastReticleTransform = '';
    let lastAxisXTransform = '';
    let lastAxisYTransform = '';
    let lastLocatorTransform = '';
    let lastSnapboxTransform = '';
    let lastSnapboxSize = '';
    let lastSnapboxOpacity = '';
    let lastCoordsText = '';
    let lastPolarText = '';
    const trailTransforms = Array.from({ length: TRAIL_COUNT }, () => '');

    // ── Locator box choreography ────────────────────────────────────────────
    // The rounded "locator" box is driven entirely from JS instead of CSS
    // toggles: it arcs along a curve when the magnet moves to another control,
    // restores full color quickly on arrival, lingers then fades after the
    // pointer leaves, and keeps gliding along its curve while fading if the
    // pointer escapes mid-flight.
    const BOX_HOLD_MS = 260;
    const BOX_FADE_MS = 620;
    const BOX_RESTORE_RATE = 26; // 1/s exponential recovery toward full opacity
    const boxReduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

    interface BoxFrame {
      cx: number;
      cy: number;
      w: number;
      h: number;
    }

    let box: BoxFrame = { cx: 0, cy: 0, w: 0, h: 0 };
    let boxReady = false;
    let boxOpacity = 0;
    let boxPhase: 'rest' | 'hold' | 'fade' = 'rest';
    let boxHoldUntil = 0;
    let boxFadeStart = 0;
    let boxFadeFrom = 0;
    let boxActiveTarget: HTMLElement | null = null;
    interface FlightSample {
      cx: number;
      cy: number;
      vx: number; // px per ms
      vy: number;
    }

    interface Flight {
      from: BoxFrame;
      to: BoxFrame;
      start: number;
      duration: number;
      /** Box-centre position (and velocity) at time fraction p ∈ [0, 1]. */
      sample(p: number): FlightSample;
    }

    let boxFlight: Flight | null = null;

    function rectToBox(r: DOMRect): BoxFrame {
      return {
        cx: r.left - 6 + (r.width + 12) * 0.5,
        cy: r.top - 6 + (r.height + 12) * 0.5,
        w: r.width + 12,
        h: r.height + 12,
      };
    }

    function fittsDuration(dist: number, width: number, min: number, max: number): number {
      const index = Math.log2((2 * dist) / Math.max(16, width) + 1);
      return Math.min(max, Math.max(min, (FLIGHT_FITTS_A + FLIGHT_FITTS_B * index) * 1000));
    }

    /** Rest-to-rest transit along the 2/3-power-law arc (fresh acquisition). */
    function makeArcFlight(
      from: BoxFrame,
      to: BoxFrame,
      dist: number,
      start: number,
      duration: number,
    ): Flight {
      const dx = to.cx - from.cx;
      const dy = to.cy - from.cy;
      const ux = dist > 0.001 ? dx / dist : 1;
      const uy = dist > 0.001 ? dy / dist : 0;
      const nx = uy;
      const ny = -ux;
      const posAt = (p: number) => {
        const arc = lawArcAt(p);
        const along = arc.along * dist;
        const lateral = arc.lateral * dist;
        return {
          cx: from.cx + ux * along + nx * lateral,
          cy: from.cy + uy * along + ny * lateral,
        };
      };
      return {
        from,
        to,
        start,
        duration,
        sample(p: number) {
          const c = Math.min(1, Math.max(0, p));
          const here = posAt(c);
          if (duration <= 1) return { ...here, vx: 0, vy: 0 };
          const h = 0.004;
          const p0 = Math.max(0, c - h);
          const p1 = Math.min(1, c + h);
          const a = posAt(p0);
          const b = posAt(p1);
          const dtMs = (p1 - p0) * duration;
          return {
            ...here,
            vx: dtMs > 0 ? (b.cx - a.cx) / dtMs : 0,
            vy: dtMs > 0 ? (b.cy - a.cy) / dtMs : 0,
          };
        },
      };
    }

    /**
     * Corrective submovement for retargeting mid-flight: a per-axis quintic
     * minimum-jerk polynomial with the inherited velocity as the start
     * condition (and zero end velocity / acceleration). Position and velocity
     * are continuous across retargets, so the box keeps its momentum and bends
     * toward the new control instead of stopping and restarting.
     */
    function makeChaseFlight(
      from: BoxFrame,
      to: BoxFrame,
      vx: number,
      vy: number,
      start: number,
      duration: number,
    ): Flight {
      const T = Math.max(1, duration);
      let wx = vx * T;
      let wy = vy * T;
      const dx = to.cx - from.cx;
      const dy = to.cy - from.cy;
      const dist = Math.hypot(dx, dy);
      // Cap inherited momentum at 1.2× the remaining gap so the quintic stays
      // well behaved (no loops past the target).
      const wLen = Math.hypot(wx, wy);
      const cap = dist * 1.2;
      if (wLen > cap && wLen > 0) {
        const k = cap / wLen;
        wx *= k;
        wy *= k;
      }
      const cx3 = 10 * dx - 6 * wx;
      const cx4 = -15 * dx + 8 * wx;
      const cx5 = 6 * dx - 3 * wx;
      const cy3 = 10 * dy - 6 * wy;
      const cy4 = -15 * dy + 8 * wy;
      const cy5 = 6 * dy - 3 * wy;
      return {
        from,
        to,
        start,
        duration,
        sample(p: number) {
          const t = Math.min(1, Math.max(0, p));
          const t2 = t * t;
          const t3 = t2 * t;
          const t4 = t3 * t;
          const t5 = t4 * t;
          return {
            cx: from.cx + wx * t + cx3 * t3 + cx4 * t4 + cx5 * t5,
            cy: from.cy + wy * t + cy3 * t3 + cy4 * t4 + cy5 * t5,
            vx: (wx + 3 * cx3 * t2 + 4 * cx4 * t3 + 5 * cx5 * t4) / T,
            vy: (wy + 3 * cy3 * t2 + 4 * cy4 * t3 + 5 * cy5 * t4) / T,
          };
        },
      };
    }

    function startBoxFlight(to: BoxFrame, now: number) {
      const reduced = boxReduceMotion.matches;
      // Inherit the current velocity if a flight is already under way.
      let vx = 0;
      let vy = 0;
      if (boxFlight && !reduced) {
        const prev = boxFlight.sample((now - boxFlight.start) / boxFlight.duration);
        vx = prev.vx;
        vy = prev.vy;
      }
      const from = { ...box };
      const dx = to.cx - from.cx;
      const dy = to.cy - from.cy;
      const dist = Math.hypot(dx, dy);
      const ux = dist > 0.001 ? dx / dist : 1;
      const uy = dist > 0.001 ? dy / dist : 0;
      // Fitts's law: D is centre-to-centre distance, W the target's extent
      // measured along the direction of travel.
      const width = Math.abs(ux) * to.w + Math.abs(uy) * to.h;
      const speed = Math.hypot(vx, vy);
      if (!reduced && boxFlight && speed > 0.03) {
        // Retarget mid-flight: velocity-preserving corrective submovement.
        const duration = fittsDuration(dist, width, FLIGHT_CHASE_MIN_MS, FLIGHT_CHASE_MAX_MS);
        boxFlight = makeChaseFlight(from, to, vx, vy, now, duration);
      } else {
        const duration = reduced ? 1 : fittsDuration(dist, width, FLIGHT_MIN_MS, FLIGHT_MAX_MS);
        boxFlight = makeArcFlight(from, to, dist, now, duration);
      }
    }

    function beginBoxFade(now: number, immediate: boolean) {
      if (boxOpacity <= 0.001) {
        boxPhase = 'rest';
        return;
      }
      const reduced = boxReduceMotion.matches;
      if (immediate || reduced) {
        boxPhase = 'fade';
        boxFadeStart = now;
        boxFadeFrom = boxOpacity;
      } else {
        boxPhase = 'hold';
        boxHoldUntil = now + BOX_HOLD_MS;
      }
    }

    function updateSnapbox(
      now: number,
      snap: SnapTarget | null,
      magnetic: boolean,
      dt: number,
      liveBox: BoxFrame | null,
    ) {
      const reduced = boxReduceMotion.matches;

      if (snap) {
        // Prefer the control's live frame measured earlier this frame (cheap,
        // read before any style writes): hover lift/shift, scale, entrance
        // rise and scroll all move a control without firing the throttled
        // rect refresh, so a cached rect would leave the box lagging behind
        // and popping into place a beat later.
        const to = liveBox ?? rectToBox(snap.rect);
        if (snap.el !== boxActiveTarget || !boxReady) {
          boxActiveTarget = snap.el;
          if (!boxReady || boxOpacity <= 0.02) {
            // Nothing on screen to fly from: appear right on the control.
            box = to;
            boxReady = true;
            boxFlight = null;
          } else {
            startBoxFlight(to, now);
          }
        } else if (!boxFlight) {
          // Resting on the same control: hug its live frame every frame.
          box = to;
        }
        boxPhase = 'rest';
        // Fast color recovery: back to full strength within ~120ms.
        if (reduced) {
          boxOpacity = 1;
        } else {
          boxOpacity += (1 - boxOpacity) * (1 - Math.exp(-dt * BOX_RESTORE_RATE));
          if (boxOpacity > 0.985) boxOpacity = 1;
        }
      } else {
        if (boxActiveTarget) {
          boxActiveTarget = null;
          // Mid-flight escape (or magnetic beacon hand-off) fades right away
          // while the curve keeps carrying the box to its destination; leaving
          // from rest lingers first, then fades.
          beginBoxFade(now, boxFlight !== null || magnetic);
        }
        if (boxPhase === 'hold' && now >= boxHoldUntil) {
          boxPhase = 'fade';
          boxFadeStart = now;
          boxFadeFrom = boxOpacity;
        } else if (boxPhase === 'fade') {
          const fadeDur = reduced ? 100 : BOX_FADE_MS;
          const p = Math.min(1, (now - boxFadeStart) / fadeDur);
          const remain = 1 - p;
          boxOpacity = boxFadeFrom * Math.pow(remain, 1.7);
          if (p >= 1) {
            boxOpacity = 0;
            boxPhase = 'rest';
          }
        }
      }

      if (boxFlight) {
        const f = boxFlight;
        const p = Math.min(1, (now - f.start) / f.duration);
        const state = f.sample(p);
        // Width/height morph along the minimum-jerk progress s(t).
        const s = 10 * p ** 3 - 15 * p ** 4 + 6 * p ** 5;
        // The animation curves were solved toward the destination sampled at
        // launch (`f.to`). If the control has moved since (hover shift, scale,
        // scroll), carry the residual displacement with s(t): position and
        // velocity stay continuous and the box lands exactly on the live frame.
        const dest = liveBox ?? f.to;
        box.cx = state.cx + (dest.cx - f.to.cx) * s;
        box.cy = state.cy + (dest.cy - f.to.cy) * s;
        box.w = f.from.w + (dest.w - f.from.w) * s;
        box.h = f.from.h + (dest.h - f.from.h) * s;
        if (p >= 1) {
          box = { ...dest };
          boxFlight = null;
        }
      }

      if (boxReady && boxOpacity > 0.001) {
        const sx = box.cx - box.w * 0.5;
        const sy = box.cy - box.h * 0.5;
        const transform = `translate3d(${sx}px, ${sy}px, 0)`;
        if (transform !== lastSnapboxTransform) {
          lastSnapboxTransform = transform;
          snapbox.style.transform = transform;
        }
        const size = `${box.w}px|${box.h}px`;
        if (size !== lastSnapboxSize) {
          lastSnapboxSize = size;
          snapbox.style.width = `${box.w}px`;
          snapbox.style.height = `${box.h}px`;
        }
      }
      const opacityText =
        boxOpacity <= 0.001 ? '0' : boxOpacity >= 0.999 ? '1' : boxOpacity.toFixed(3);
      if (opacityText !== lastSnapboxOpacity) {
        lastSnapboxOpacity = opacityText;
        snapbox.style.opacity = opacityText;
      }
    }

    const trail = Array.from({ length: TRAIL_COUNT }, () => ({ x: dotX, y: dotY }));

    /** Measure the locator only when its label or size changes, never per frame. */
    function measureLocator() {
      const w = locator.offsetWidth;
      const h = locator.offsetHeight;
      if (w > 0) locatorWidth = w;
      if (h > 0) locatorHeight = h;
    }

    function collectTargets(): SnapTarget[] {
      const result: SnapTarget[] = [];
      const nodes = document.querySelectorAll<HTMLElement>(TARGET_SELECTOR);
      for (const el of nodes) {
        if (
          el.closest('.obs-cursor') ||
          el.closest('[inert]') ||
          el.getAttribute('aria-disabled') === 'true'
        ) {
          continue;
        }
        const rect = el.getBoundingClientRect();
        if (rect.width < 6 || rect.height < 6) continue;
        if (
          rect.right < -4 ||
          rect.bottom < -4 ||
          rect.left > window.innerWidth + 4 ||
          rect.top > window.innerHeight + 4
        ) {
          continue;
        }
        result.push({ el, rect, ...classify(el) });
      }
      return result;
    }

    function findSnap(x: number, y: number): { target: SnapTarget; x: number; y: number } | null {
      let best: SnapTarget | null = null;
      let bestDist = Infinity;
      let bestArea = Infinity;
      for (const target of targets) {
        if (pointerLayer && !pointerLayer.contains(target.el)) continue;
        const r = target.rect;
        const dx = x < r.left ? r.left - x : x > r.right ? x - r.right : 0;
        const dy = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0;
        const dist = Math.hypot(dx, dy);
        if (dist > SNAP_ZONE) continue;
        const area = r.width * r.height;
        if (dist < bestDist - 0.5 || (Math.abs(dist - bestDist) <= 0.5 && area < bestArea)) {
          best = target;
          bestDist = dist;
          bestArea = area;
        }
      }
      if (!best) return null;
      const r = best.rect;
      const small = r.width <= 200 && r.height <= 70;
      if (small) {
        return { target: best, x: r.left + r.width * 0.5, y: r.top + r.height * 0.5 };
      }
      return {
        target: best,
        x: Math.min(Math.max(x, r.left + 14), r.right - 14),
        y: Math.min(Math.max(y, r.top + 14), r.bottom - 14),
      };
    }

    function updateHud(
      now: number,
      snapInfo: { state: TargetInfo['state']; label: string; el: HTMLElement | null } | null,
    ) {
      // Keep the last label while the locator fades out; resetting to the
      // generic "locator" text here makes "定位" flash over the control the
      // pointer just left.
      if (snapInfo && snapInfo.label !== currentModeText) {
        currentModeText = snapInfo.label;
        modeEl.textContent = snapInfo.label;
        measureLocator();
      }
      const nextState = snapInfo ? snapInfo.state : 'default';
      if (nextState !== currentState) {
        currentState = nextState;
        root.dataset.state = nextState;
      }
      syncMirror(snapInfo?.el ?? null);
      if (now - lastHudUpdate > 40) {
        lastHudUpdate = now;
        const px = Math.max(0, Math.round(rawX));
        const py = Math.max(0, Math.round(rawY));
        const coordsText = `X ${String(px).padStart(4, '0')} · Y ${String(py).padStart(4, '0')}`;
        if (coordsText !== lastCoordsText) {
          lastCoordsText = coordsText;
          coordsEl.textContent = coordsText;
        }
        if (!stageEl || !stageEl.isConnected) {
          stageEl = document.querySelector<HTMLElement>('.stage');
          stageRect = null;
          stageRectDirty = true;
        }
        if (stageRectDirty || !stageRect) {
          const host = stageEl?.getBoundingClientRect();
          stageRect = host
            ? { left: host.left, top: host.top, width: host.width, height: host.height }
            : null;
          stageRectDirty = false;
        }
        const originX = stageRect
          ? stageRect.left + stageRect.width * 0.5
          : window.innerWidth * 0.5;
        const originY = stageRect
          ? stageRect.top + stageRect.height * 0.5
          : window.innerHeight * 0.5;
        const dx = rawX - originX;
        const dy = rawY - originY;
        const range =
          Math.hypot(dx, dy) / Math.max(320, Math.min(window.innerWidth, window.innerHeight));
        let angle = Math.round((Math.atan2(dy, dx) * 180) / Math.PI);
        if (angle < 0) angle += 360;
        const polarText = `R ${range.toFixed(2)} · AZ ${String(angle).padStart(3, '0')}°`;
        if (polarText !== lastPolarText) {
          lastPolarText = polarText;
          polarEl.textContent = polarText;
        }
      }
    }

    function frame(now: number) {
      rafId = 0;
      if (!active || !visible) return;
      const dt = Math.min(0.04, Math.max(0.001, (now - lastTime) / 1000));
      lastTime = now;

      const dirty = rectsDirty;
      const refreshEvery = dirty ? 64 : 160;
      if (now - lastRectRefresh >= refreshEvery) {
        targets = collectTargets();
        const top = document.elementFromPoint(rawX, rawY);
        pointerLayer = top instanceof Element ? top.closest(SHELL_LAYER_SELECTOR) : null;
        rectsDirty = false;
        lastRectRefresh = now;
      }

      const domSnap = findSnap(rawX, rawY);
      currentSnap = domSnap?.target ?? null;
      setSnapHover(currentSnap?.el ?? null);
      // Single live layout read for the snapped control, taken before any
      // style writes this frame. Only one element is measured, and only while
      // snapped; everything else keeps using the throttled target cache.
      const liveBox = domSnap ? rectToBox(domSnap.target.el.getBoundingClientRect()) : null;
      // Magnetic beacon snap only takes over when no DOM control is closer:
      // buttons and links keep their normal pull, the open canvas pulls to the beacon.
      // Over shell UI the page beneath neither pulls nor takes focus feedback.
      const magnetic = !pointerLayer && !domSnap && beaconSnap ? beaconSnap : null;
      const pointerFocusSnap =
        !pointerLayer && !domSnap && (magnetic ? magnetic.state === 'select' : pointerFocus);
      const snapInfo = domSnap
        ? {
            x: domSnap.x,
            y: domSnap.y,
            state: domSnap.target.state,
            label: domSnap.target.label,
            el: domSnap.target.el,
          }
        : pointerFocusSnap
          ? {
              x: rawX,
              y: rawY,
              state: (magnetic ? magnetic.state : pointerFocusMode) as 'select' | 'link',
              label: translate(
                locale,
                (magnetic ? magnetic.state : pointerFocusMode) === 'link'
                  ? 'cursor.action.open'
                  : 'cursor.action.beacon',
              ),
              el: null,
            }
          : magnetic
            ? {
                // Beacons never pull the pointer itself: the focus tether line
                // does the pointing while the cursor stays under the mouse.
                x: rawX,
                y: rawY,
                state: magnetic.state,
                label: translate(locale, magnetic.state === 'link' ? 'cursor.action.open' : 'cursor.action.beacon'),
                el: null,
              }
            : null;
      const targetX = snapInfo ? snapInfo.x : rawX;
      const targetY = snapInfo ? snapInfo.y : rawY;

      const ease = 1 - Math.exp(-dt * (snapInfo ? 20 : 28));
      dotX += (targetX - dotX) * ease;
      dotY += (targetY - dotY) * ease;

      const trailEase = 1 - Math.exp(-dt * 13);
      let leadX = dotX;
      let leadY = dotY;
      for (let i = 0; i < trail.length; i += 1) {
        const point = trail[i]!;
        point.x += (leadX - point.x) * trailEase;
        point.y += (leadY - point.y) * trailEase;
        leadX = point.x;
        leadY = point.y;
        const el = trailEls[i];
        if (el) {
          const transform = `translate3d(${point.x - 2}px, ${point.y - 2}px, 0)`;
          if (transform !== trailTransforms[i]) {
            trailTransforms[i] = transform;
            el.style.transform = transform;
          }
        }
      }

      const reticleTransform = `translate3d(${dotX}px, ${dotY}px, 0) scale(${pressed ? 0.86 : 1})`;
      if (reticleTransform !== lastReticleTransform) {
        lastReticleTransform = reticleTransform;
        reticle.style.transform = reticleTransform;
      }
      const axisXTransform = `translate3d(0, ${dotY}px, 0)`;
      if (axisXTransform !== lastAxisXTransform) {
        lastAxisXTransform = axisXTransform;
        axisX.style.transform = axisXTransform;
      }
      const axisYTransform = `translate3d(${dotX}px, 0, 0)`;
      if (axisYTransform !== lastAxisYTransform) {
        lastAxisYTransform = axisYTransform;
        axisY.style.transform = axisYTransform;
      }

      const snapped = snapInfo !== null;
      if (snapped !== root.classList.contains('is-snapped')) {
        root.classList.toggle('is-snapped', snapped);
      }
      const magneticSnap = magnetic !== null || pointerFocusSnap;
      if (magneticSnap !== root.classList.contains('is-magnetic')) {
        root.classList.toggle('is-magnetic', magneticSnap);
      }

      updateSnapbox(now, domSnap?.target ?? null, magneticSnap, dt, liveBox);

      const locW = locatorWidth || 120;
      const locH = locatorHeight || 26;
      let lx = dotX + 22;
      let ly = dotY + 20;
      if (lx + locW > window.innerWidth - 10) lx = dotX - locW - 22;
      if (ly + locH > window.innerHeight - 10) ly = dotY - locH - 20;

      // Never let the locator cover the Quick Menu popup or leave the viewport.
      const quickMenu = domSnap?.target.el.closest<HTMLElement>('.qm');
      if (quickMenu) {
        const popup = document.getElementById('quick-menu');
        const menuRect = (popup ?? quickMenu).getBoundingClientRect();
        lx = menuRect.left - locW - 12;
        ly = Math.min(Math.max(dotY - 10, 12), window.innerHeight - locH - 12);
        if (lx < 12) {
          lx = Math.min(menuRect.left, window.innerWidth - locW - 12);
          ly = Math.min(menuRect.bottom + 12, window.innerHeight - locH - 12);
        }
      }
      lx = Math.min(Math.max(lx, 12), Math.max(12, window.innerWidth - locW - 12));
      ly = Math.min(Math.max(ly, 12), Math.max(12, window.innerHeight - locH - 12));
      const locatorTransform = `translate3d(${lx}px, ${ly}px, 0)`;
      if (locatorTransform !== lastLocatorTransform) {
        lastLocatorTransform = locatorTransform;
        locator.style.transform = locatorTransform;
      }

      updateHud(now, snapInfo);
      if (active && visible) rafId = requestAnimationFrame(frame);
    }

    function wake() {
      if (!active || rafId || !visible) return;
      lastTime = performance.now();
      rafId = requestAnimationFrame(frame);
    }

    function onPointerMove(event: PointerEvent) {
      if (event.pointerType !== 'mouse') return;
      rawX = event.clientX;
      rawY = event.clientY;
      pointerLayer =
        event.target instanceof Element ? event.target.closest(SHELL_LAYER_SELECTOR) : null;
      if (!started) {
        started = true;
        dotX = rawX;
        dotY = rawY;
        for (const point of trail) {
          point.x = rawX;
          point.y = rawY;
        }
      }
      if (!visible) {
        visible = true;
        root.classList.add('is-visible');
        wake();
      }
    }

    function hide() {
      setSnapHover(null);
      if (!visible && !beaconSnap) return;
      visible = false;
      beaconSnap = null;
      pointerFocus = false;
      root.classList.remove('is-visible', 'is-snapped', 'is-magnetic');
      currentSnap = null;
      boxOpacity = 0;
      boxPhase = 'rest';
      boxFlight = null;
      boxActiveTarget = null;
      if (lastSnapboxOpacity !== '0') {
        lastSnapboxOpacity = '0';
        snapbox.style.opacity = '0';
      }
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
    }

    function onBeaconSnap(event: Event) {
      const detail = (
        event as CustomEvent<{ x?: number; y?: number; state?: string } | null | undefined>
      ).detail;
      if (detail && typeof detail.x === 'number' && typeof detail.y === 'number') {
        beaconSnap = {
          x: detail.x,
          y: detail.y,
          state: detail.state === 'link' ? 'link' : 'select',
        };
      } else {
        beaconSnap = null;
      }
      rectsDirty = true;
    }

    function onBeaconPointerFocus(event: Event) {
      const detail = (event as CustomEvent<{ active?: boolean; state?: string } | undefined>)
        .detail;
      pointerFocus = !!detail?.active;
      pointerFocusMode = detail?.state === 'link' ? 'link' : 'select';
      rectsDirty = true;
    }

    function onPointerDownCapture(event: PointerEvent) {
      if (event.pointerType !== 'mouse' || event.button !== 0) return;
      if (!currentSnap) return;
      if (currentSnap.el.contains(event.target as Node)) return;
      // Never magnet-activate a control that sits under a higher-priority shell
      // layer (the snap may be one frame stale right after entering that layer).
      const top = document.elementFromPoint(event.clientX, event.clientY);
      const shell = top instanceof Element ? top.closest(SHELL_LAYER_SELECTOR) : null;
      if (shell && !shell.contains(currentSnap.el)) return;
      // Magnetic activation: the visual cursor is snapped onto the target, so
      // a click inside the magnet zone should activate that target too.
      event.preventDefault();
      event.stopPropagation();
      const targetEl = currentSnap.el;
      targetEl.click();
      swallowClickUntil = performance.now() + 480;
    }

    function onClickCapture(event: MouseEvent) {
      if (performance.now() < swallowClickUntil) {
        swallowClickUntil = 0;
        event.preventDefault();
        event.stopPropagation();
      }
    }

    function onPressDown(event: PointerEvent) {
      if (event.pointerType !== 'mouse' || event.button !== 0) return;
      pressed = true;
    }

    function onPressUp(event: PointerEvent) {
      if (event.pointerType !== 'mouse') return;
      pressed = false;
    }

    function markDirty() {
      rectsDirty = true;
      stageRectDirty = true;
    }

    function onResize() {
      markDirty();
      measureLocator();
    }

    const onMediaChange = () => setup();

    // Astro's ClientRouter swaps the root <html> attributes on navigation, which
    // strips the runtime-added cursor class while this persisted island keeps
    // running. Put it back right after every swap and page load.
    const syncRootClass = () => {
      document.documentElement.classList.toggle('has-observatory-cursor', active);
    };
    const onPageSync = () => {
      syncRootClass();
      beaconSnap = null;
      pointerFocus = false;
      rectsDirty = true;
      lastRectRefresh = 0;
      stageEl = null;
      stageRect = null;
      stageRectDirty = true;
    };

    const mutationObserver = new MutationObserver((records) => {
      // Ignore the cursor's own class/style writes; otherwise every frame marks
      // the target rects dirty and defeats the throttled collectTargets().
      if (records.some((record) => !root.contains(record.target))) rectsDirty = true;
    });

    function setup() {
      const shouldEnable = media.matches;
      if (shouldEnable === active) {
        enabled = active;
        syncRootClass();
        return;
      }
      active = shouldEnable;
      enabled = active;
      syncRootClass();
      if (active) {
        rectsDirty = true;
        targets = collectTargets();
        if (typeof ResizeObserver !== 'undefined') {
          locatorObserver = new ResizeObserver(() => measureLocator());
          locatorObserver.observe(locator);
        }
        measureLocator();
        mutationObserver.observe(document.body, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ['class', 'open', 'aria-expanded'],
        });
        document.addEventListener('astro:after-swap', onPageSync);
        document.addEventListener('astro:page-load', onPageSync);
        window.addEventListener('pointermove', onPointerMove, { passive: true });
        window.addEventListener('observatory:beacon-snap', onBeaconSnap);
        window.addEventListener('observatory:beacon-pointer-focus', onBeaconPointerFocus);
        window.addEventListener('pointerdown', onPressDown, { passive: true });
        window.addEventListener('pointerup', onPressUp, { passive: true });
        window.addEventListener('pointerdown', onPointerDownCapture, true);
        window.addEventListener('click', onClickCapture, true);
        window.addEventListener('blur', hide);
        window.addEventListener('resize', onResize, { passive: true });
        window.addEventListener('scroll', markDirty, { passive: true });
        document.addEventListener('mouseleave', hide);
        wake();
      } else {
        mutationObserver.disconnect();
        locatorObserver?.disconnect();
        locatorObserver = null;
        document.removeEventListener('astro:after-swap', onPageSync);
        document.removeEventListener('astro:page-load', onPageSync);
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('observatory:beacon-snap', onBeaconSnap);
        window.removeEventListener('observatory:beacon-pointer-focus', onBeaconPointerFocus);
        window.removeEventListener('pointerdown', onPressDown);
        window.removeEventListener('pointerup', onPressUp);
        window.removeEventListener('pointerdown', onPointerDownCapture, true);
        window.removeEventListener('click', onClickCapture, true);
        window.removeEventListener('blur', hide);
        window.removeEventListener('resize', onResize);
        window.removeEventListener('scroll', markDirty);
        document.removeEventListener('mouseleave', hide);
        hide();
        if (rafId) {
          cancelAnimationFrame(rafId);
          rafId = 0;
        }
      }
    }

    media.addEventListener('change', onMediaChange);
    setup();
    wake();

    return () => {
      media.removeEventListener('change', onMediaChange);
      if (rafId) cancelAnimationFrame(rafId);
      mutationObserver.disconnect();
      locatorObserver?.disconnect();
      locatorObserver = null;
      document.documentElement.classList.remove('has-observatory-cursor');
      document.removeEventListener('astro:after-swap', onPageSync);
      document.removeEventListener('astro:page-load', onPageSync);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('observatory:beacon-snap', onBeaconSnap);
      window.removeEventListener('pointerdown', onPressDown);
      window.removeEventListener('pointerup', onPressUp);
      window.removeEventListener('pointerdown', onPointerDownCapture, true);
      window.removeEventListener('click', onClickCapture, true);
      window.removeEventListener('blur', hide);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('scroll', markDirty);
      document.removeEventListener('mouseleave', hide);
    };
  });
</script>

<div
  class={['obs-cursor', enabled ? 'is-enabled' : undefined]}
  bind:this={rootEl}
  aria-hidden="true"
>
  <span class="obs-cursor__axis obs-cursor__axis--x" data-cursor-axis-x></span>
  <span class="obs-cursor__axis obs-cursor__axis--y" data-cursor-axis-y></span>

  {#each Array(TRAIL_COUNT) as _, index (index)}
    <i class="obs-cursor__trail" data-cursor-trail></i>
  {/each}

  <span class="obs-cursor__snapbox" data-cursor-snapbox>
    <i class="obs-cursor__corner obs-cursor__corner--tl"></i>
    <i class="obs-cursor__corner obs-cursor__corner--tr"></i>
    <i class="obs-cursor__corner obs-cursor__corner--bl"></i>
    <i class="obs-cursor__corner obs-cursor__corner--br"></i>
  </span>

  <div class="obs-cursor__reticle" data-cursor-reticle>
    <span class="obs-cursor__ring"></span>
    <i class="obs-cursor__tick obs-cursor__tick--n"></i>
    <i class="obs-cursor__tick obs-cursor__tick--e"></i>
    <i class="obs-cursor__tick obs-cursor__tick--s"></i>
    <i class="obs-cursor__tick obs-cursor__tick--w"></i>
    <i class="obs-cursor__dot"></i>

    <span class="obs-cursor__icon obs-cursor__icon--mirror" data-cursor-mirror></span>
    <span class="obs-cursor__icon obs-cursor__icon--arrow">
      <svg
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        stroke-width="1.7"
        stroke-linecap="round"
        stroke-linejoin="round"
      >
        <path d="M4.2 11.8 11.8 4.2M5.8 4.2h6v6" />
      </svg>
    </span>
    <span class="obs-cursor__icon obs-cursor__icon--link">
      <svg
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        stroke-width="1.6"
        stroke-linecap="round"
        stroke-linejoin="round"
      >
        <path
          d="M6.6 9.4l2.8-2.8M7.4 4.8l1-1a2.4 2.4 0 0 1 3.4 3.4l-1 1M8.6 11.2l-1 1a2.4 2.4 0 0 1-3.4-3.4l1-1"
        />
      </svg>
    </span>
    <span class="obs-cursor__icon obs-cursor__icon--signal">
      <svg
        viewBox="0 0 18 16"
        fill="none"
        stroke="currentColor"
        stroke-width="1.5"
        stroke-linecap="round"
        stroke-linejoin="round"
      >
        <path d="M1.5 8.5h2.2l1.3-3.4 2 7 2-9.2 1.8 7 1.3-2.4h4.4" />
      </svg>
    </span>
    <span class="obs-cursor__icon obs-cursor__icon--section">
      <svg
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        stroke-width="1.5"
        stroke-linecap="round"
      >
        <circle cx="8" cy="8" r="4.2" />
        <path d="M8 1.5v2.2M8 12.3v2.2M1.5 8h2.2M12.3 8h2.2" />
      </svg>
    </span>
    <span class="obs-cursor__icon obs-cursor__icon--enter">
      <svg
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        stroke-width="1.6"
        stroke-linecap="round"
        stroke-linejoin="round"
      >
        <path d="M2.5 8h10M8.5 4l4 4-4 4" />
      </svg>
    </span>
    <span class="obs-cursor__icon obs-cursor__icon--menu">
      <svg
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        stroke-width="1.7"
        stroke-linecap="round"
      >
        <path d="M3 5.2h10M3 8h10M3 10.8h10" />
      </svg>
    </span>
    <span class="obs-cursor__icon obs-cursor__icon--toggle">
      <svg
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        stroke-width="1.6"
        stroke-linecap="round"
        stroke-linejoin="round"
      >
        <path d="M3 5.5h9M9.4 2.8 12.2 5.5 9.4 8.2M13 10.5H4M6.6 7.8 3.8 10.5l2.8 2.7" />
      </svg>
    </span>
    <span class="obs-cursor__icon obs-cursor__icon--select">
      <svg
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        stroke-width="1.6"
        stroke-linecap="round"
        stroke-linejoin="round"
      >
        <path d="M4 2.8 11.8 8 8.2 8.8 6.6 12.2 4 2.8Z" />
      </svg>
    </span>
  </div>

  <div class="obs-cursor__hud num" data-cursor-hud>
    <span data-cursor-coords>X 0000 · Y 0000</span>
    <span class="obs-cursor__hud-sep">/</span>
    <span data-cursor-polar>R 0.00 · AZ 000°</span>
  </div>

  <div class="obs-cursor__locator" data-glass="surface" data-cursor-locator>
    <span class="obs-cursor__locator-mode" data-cursor-mode>{translate(locale, 'cursor.locator')}</span>
  </div>
</div>

<style>
  :global(html.has-observatory-cursor),
  :global(html.has-observatory-cursor *) {
    cursor: none !important;
  }

  .obs-cursor {
    position: fixed;
    inset: 0;
    z-index: 90;
    display: none;
    overflow: hidden;
    pointer-events: none;
    color: var(--color-ink);
    font-family: var(--font-ui);
    contain: strict;
  }

  .obs-cursor.is-enabled {
    display: block;
  }

  .obs-cursor__axis {
    position: absolute;
    top: 0;
    left: 0;
    opacity: 0;
    color: var(--color-ink);
    transition: opacity 260ms var(--ease-out-quart);
    will-change: transform;
  }

  .obs-cursor.is-visible .obs-cursor__axis {
    opacity: 0.16;
  }

  .obs-cursor.is-snapped .obs-cursor__axis {
    opacity: 0.05;
  }

  .obs-cursor__axis--x {
    width: 100vw;
    height: 1px;
    background-image: linear-gradient(90deg, currentColor 48%, transparent 0);
    background-size: 9px 1px;
  }

  .obs-cursor__axis--y {
    width: 1px;
    height: 100vh;
    background-image: linear-gradient(180deg, currentColor 48%, transparent 0);
    background-size: 1px 9px;
  }

  .obs-cursor__trail {
    position: absolute;
    top: 0;
    left: 0;
    width: 4px;
    height: 4px;
    border-radius: var(--radius-pill);
    background-color: var(--color-klein-500);
    opacity: 0;
    transition: opacity 220ms var(--ease-out-quart);
    will-change: transform;
  }

  .obs-cursor.is-visible:not(.is-snapped) .obs-cursor__trail {
    opacity: 0.28;
  }

  .obs-cursor.is-visible:not(.is-snapped) .obs-cursor__trail:nth-of-type(2) {
    opacity: 0.22;
  }

  .obs-cursor.is-visible:not(.is-snapped) .obs-cursor__trail:nth-of-type(3) {
    opacity: 0.18;
  }

  .obs-cursor.is-visible:not(.is-snapped) .obs-cursor__trail:nth-of-type(4) {
    opacity: 0.14;
  }

  .obs-cursor.is-visible:not(.is-snapped) .obs-cursor__trail:nth-of-type(5) {
    opacity: 0.1;
  }

  .obs-cursor.is-visible:not(.is-snapped) .obs-cursor__trail:nth-of-type(6) {
    opacity: 0.06;
  }

  .obs-cursor__snapbox {
    position: absolute;
    top: 0;
    left: 0;
    width: 0;
    height: 0;
    border: 1px solid color-mix(in oklab, var(--color-klein-500) 34%, transparent);
    border-radius: 15px;
    background-color: color-mix(in oklab, var(--color-klein-400) 5%, transparent);
    opacity: 0;
    /* opacity / geometry are animated per-frame in JS (see updateSnapbox) */
    will-change: transform, width, height, opacity;
  }

  .obs-cursor__corner {
    position: absolute;
    width: 9px;
    height: 9px;
    border: 0 solid var(--color-klein-500);
  }

  .obs-cursor__corner--tl {
    top: -1px;
    left: -1px;
    border-top-width: 2px;
    border-left-width: 2px;
    border-top-left-radius: 6px;
  }

  .obs-cursor__corner--tr {
    top: -1px;
    right: -1px;
    border-top-width: 2px;
    border-right-width: 2px;
    border-top-right-radius: 6px;
  }

  .obs-cursor__corner--bl {
    bottom: -1px;
    left: -1px;
    border-bottom-width: 2px;
    border-left-width: 2px;
    border-bottom-left-radius: 6px;
  }

  .obs-cursor__corner--br {
    right: -1px;
    bottom: -1px;
    border-right-width: 2px;
    border-bottom-width: 2px;
    border-bottom-right-radius: 6px;
  }

  .obs-cursor__reticle {
    position: absolute;
    top: 0;
    left: 0;
    width: 40px;
    height: 40px;
    margin: -20px 0 0 -20px;
    opacity: 0;
    transition: opacity 180ms var(--ease-out-quart);
    will-change: transform;
  }

  .obs-cursor.is-visible .obs-cursor__reticle {
    opacity: 1;
  }

  .obs-cursor__ring {
    position: absolute;
    inset: 8px;
    border: 1px solid color-mix(in oklab, var(--color-ink) 58%, transparent);
    border-radius: var(--radius-pill);
    background-color: color-mix(in oklab, var(--color-paper) 16%, transparent);
    transition:
      inset 240ms var(--ease-out-expo),
      background-color 240ms var(--ease-out-quart),
      border-color 240ms var(--ease-out-quart),
      transform 240ms var(--ease-out-expo);
  }

  .obs-cursor__tick {
    position: absolute;
    background-color: color-mix(in oklab, var(--color-ink) 70%, transparent);
    transition:
      opacity 160ms var(--ease-out-quart),
      transform 240ms var(--ease-out-expo);
  }

  .obs-cursor__tick--n,
  .obs-cursor__tick--s {
    left: 50%;
    width: 1px;
    height: 5px;
    margin-left: -0.5px;
  }

  .obs-cursor__tick--n {
    top: 0;
  }

  .obs-cursor__tick--s {
    bottom: 0;
  }

  .obs-cursor__tick--e,
  .obs-cursor__tick--w {
    top: 50%;
    width: 5px;
    height: 1px;
    margin-top: -0.5px;
  }

  .obs-cursor__tick--e {
    right: 0;
  }

  .obs-cursor__tick--w {
    left: 0;
  }

  .obs-cursor__dot {
    position: absolute;
    top: 50%;
    left: 50%;
    width: 4px;
    height: 4px;
    margin: -2px 0 0 -2px;
    border-radius: var(--radius-pill);
    background-color: var(--color-klein-500);
    box-shadow: 0 0 0 3px color-mix(in oklab, var(--color-klein-400) 24%, transparent);
    transition:
      transform 200ms var(--ease-out-expo),
      opacity 160ms var(--ease-out-quart);
  }

  .obs-cursor__icon {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    color: var(--color-on-ink);
    opacity: 0;
    transform: scale(0.55) rotate(-18deg);
    transition:
      opacity 160ms var(--ease-out-quart),
      transform 260ms var(--ease-out-expo);
  }

  .obs-cursor__icon svg {
    width: 15px;
    height: 15px;
  }

  .obs-cursor.is-snapped .obs-cursor__ring {
    inset: 2px;
    border-color: var(--color-klein-500);
    background-color: var(--color-ink);
    box-shadow: 0 0 0 4px color-mix(in oklab, var(--color-klein-400) 18%, transparent);
  }

  .obs-cursor.is-snapped .obs-cursor__tick {
    opacity: 0;
  }

  .obs-cursor.is-snapped .obs-cursor__dot {
    opacity: 0;
    transform: scale(0.2);
  }

  :global(.obs-cursor[data-state='default']) .obs-cursor__icon {
    opacity: 0;
  }

  :global(.obs-cursor.is-snapped[data-state='arrow']) .obs-cursor__icon--arrow,
  :global(.obs-cursor.is-snapped[data-state='link']) .obs-cursor__icon--link,
  :global(.obs-cursor.is-snapped[data-state='signal']) .obs-cursor__icon--signal,
  :global(.obs-cursor.is-snapped[data-state='section']) .obs-cursor__icon--section,
  :global(.obs-cursor.is-snapped[data-state='enter']) .obs-cursor__icon--enter,
  :global(.obs-cursor.is-snapped[data-state='menu']) .obs-cursor__icon--menu,
  :global(.obs-cursor.is-snapped[data-state='toggle']) .obs-cursor__icon--toggle,
  :global(.obs-cursor.is-snapped[data-state='select']) .obs-cursor__icon--select {
    opacity: 1;
    transform: scale(1) rotate(0deg);
  }

  :global(.obs-cursor.is-snapped.is-mirrored) .obs-cursor__icon:not(.obs-cursor__icon--mirror) {
    opacity: 0;
    transform: scale(0.55) rotate(-18deg);
  }

  :global(.obs-cursor.is-snapped.is-mirrored) .obs-cursor__icon--mirror {
    opacity: 1;
    transform: scale(1) rotate(0deg);
  }

  :global(.obs-cursor[data-state='signal']) .obs-cursor__ring,
  :global(.obs-cursor[data-state='enter']) .obs-cursor__ring {
    background-color: var(--color-klein-600);
    border-color: var(--color-klein-400);
    box-shadow: 0 0 0 5px color-mix(in oklab, var(--color-klein-400) 24%, transparent);
  }

  /* Top-right coordinate readout — always on while the cursor is active. */
  .obs-cursor__hud {
    position: absolute;
    top: 14px;
    right: 18px;
    display: flex;
    gap: 5px;
    color: var(--color-muted);
    font-family: var(--font-ui);
    font-size: var(--fs-micro);
    line-height: 1.4;
    letter-spacing: 0.04em;
    white-space: nowrap;
    opacity: 0;
    transition: opacity 220ms var(--ease-out-quart);
  }

  .obs-cursor.is-visible .obs-cursor__hud {
    opacity: 1;
  }

  .obs-cursor__hud-sep {
    color: var(--color-line-strong);
  }

  /* ≤1199 the SignalNav collapses into a fixed top-right toggle — drop below it. */
  @media (max-width: 1199px) {
    .obs-cursor__hud {
      top: 68px;
    }
  }

  /* Interaction label — only visible while snapped to a target. */
  .obs-cursor__locator {
    position: absolute;
    top: 0;
    left: 0;
    display: inline-flex;
    align-items: center;
    padding: 5px 10px;
    border-radius: var(--radius-sm);
    /* material: [data-glass='surface'] in styles/glass.css */
    opacity: 0;
    transition:
      opacity 160ms var(--ease-out-quart),
      background-color 200ms var(--ease-out-quart);
    will-change: transform;
  }

  .obs-cursor.is-visible.is-snapped .obs-cursor__locator {
    opacity: 1;
  }

  .obs-cursor.is-snapped .obs-cursor__locator {
    background-color: color-mix(in oklab, var(--color-klein-500) 10%, var(--color-glass-surface));
  }

  .obs-cursor__locator-mode {
    overflow: hidden;
    max-width: 210px;
    color: var(--color-ink);
    font-size: var(--fs-micro);
    font-weight: 700;
    line-height: 1.3;
    letter-spacing: 0.04em;
    white-space: nowrap;
    text-overflow: ellipsis;
  }

  .obs-cursor.is-snapped .obs-cursor__locator-mode {
    color: var(--color-klein-600);
  }

  @media (prefers-reduced-motion: reduce) {
    .obs-cursor__ring,
    .obs-cursor__icon,
    .obs-cursor__locator {
      transition-duration: 100ms;
    }

    .obs-cursor.is-visible:not(.is-snapped) .obs-cursor__trail {
      opacity: 0;
    }
  }
</style>
