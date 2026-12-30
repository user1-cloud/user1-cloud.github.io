/**
 * boot.ts — direct-load boot controller.
 *
 * A full-screen loading layer ("boot") is shown only on a genuine document
 * load (fresh tab, refresh, external link to any route). In-site soft
 * navigations (Astro ClientRouter) never re-run this document-level module,
 * and `window.__observatoryBootPlayed` guards against re-mounts, so they never
 * replay the loader.
 *
 * State machine: boot -> exiting -> done.
 * Gates (all required to leave `boot`): DOM/load, islands hydrated, fonts ready,
 * Stage first frame, first-screen content ready (pages that declare async
 * boot work via [data-boot-content] and emit `observatory:content-ready`).
 * A hard 3 s cap always releases the page.
 * The visual layer owns the exit choreography and calls `finish()` when done.
 */

import { prefersReducedMotion } from './motion';

export type BootPhase = 'boot' | 'exiting' | 'done';
export type BootExitReason = 'ready' | 'timeout';

export interface BootController {
  readonly phase: BootPhase;
  readonly exitReason: BootExitReason | null;
  /** Smoothed display progress, 0..1 (never 1 before exiting). */
  progress(): number;
  /** Called by the visual layer when its exit choreography has finished. */
  finish(): void;
  on(type: 'exit' | 'done', cb: (reason: BootExitReason) => void): () => void;
}

interface StageHandle {
  projectedVertices?: () => Float32Array;
  /** Screen-projected model edges (pairs of vertex indices, matching projectedVertices). */
  projectedEdges?: () => Uint32Array | null;
}

declare global {
  interface Window {
    __observatoryBootPlayed?: boolean;
    __observatoryBootInline?: boolean;
    __observatoryBoot?: BootController;
    __observatoryStage?: StageHandle;
    __observatoryStageReady?: boolean;
    /** Set by a content provider right before it emits `observatory:content-ready`. */
    __observatoryContentReady?: boolean;
  }
}

const MIN_SHOW_MS = 800;
/**
 * Hard upper bound once the controller has mounted. Generous enough that a
 * throttled connection can finish downloading the Stage chunk and paint its
 * first frame (the JS-free placeholder keeps the ∞ visible meanwhile), while
 * still guaranteeing the page is never trapped behind the loader.
 */
const MAX_WAIT_MS = 8000;
/** Upper bound the logic layer waits for the visual exit choreography. */
const EXIT_BUDGET_MS = 2000;
const EXIT_BUDGET_REDUCED_MS = 30;
/**
 * Hard in-page fallback lives in the inline head script: starts checking at
 * 12 s and never pre-empts a live controller / still-loading document / the
 * post-load hydration grace; 60 s absolute ceiling — see BaseLayout.astro.
 */
const BREATH_CAP = 0.92;

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

export function initBoot(): BootController {
  const noop: BootController = {
    phase: 'done',
    exitReason: null,
    progress: () => 1,
    finish: () => {},
    on: () => () => {},
  };
  if (typeof window === 'undefined' || typeof document === 'undefined') return noop;

  const root = document.documentElement;
  // Not a direct load that wants the loader, or already handled this document.
  if (window.__observatoryBootPlayed || !root.classList.contains('is-booting')) {
    window.__observatoryBootPlayed = true;
    root.classList.remove('is-booting', 'is-exiting', 'is-boot-revealing');
    root.classList.add('is-booted');
    return noop;
  }
  window.__observatoryBootPlayed = true;

  const reduced = prefersReducedMotion();
  const startedAt = performance.now();
  const minShow = reduced ? 0 : MIN_SHOW_MS;
  const maxWait = reduced ? 0 : MAX_WAIT_MS;
  const exitBudget = reduced ? EXIT_BUDGET_REDUCED_MS : EXIT_BUDGET_MS;

  const flags = {
    dom: document.readyState !== 'loading',
    load: document.readyState === 'complete',
    islands: root.dataset.islands === 'ready',
    fonts: false,
    stage: window.__observatoryStageReady === true,
    // G6: first-screen content ready. Pages whose first paint still needs async
    // work (home SignalGallery terrains, records TerrainPlate batch) mark a
    // [data-boot-content] element and dispatch `observatory:content-ready`.
    // Pages without such a provider are ready immediately.
    content:
      typeof document.querySelector !== 'function' ||
      !document.querySelector('[data-boot-content]') ||
      window.__observatoryContentReady === true,
  };

  let phase: BootPhase = 'boot';
  let exitReason: BootExitReason | null = null;
  let rawProgress = 0.05;
  let display = 0.05;
  let last = startedAt;
  let rafId = 0;
  let exitTimer = 0;

  const exitCbs = new Set<(reason: BootExitReason) => void>();
  const doneCbs = new Set<(reason: BootExitReason) => void>();

  /* ---- input lock while the loader covers the page ---- */
  const blocker = (event: Event) => {
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  const lockedEvents: Array<[string, AddEventListenerOptions]> = [
    ['wheel', { capture: true, passive: false }],
    ['touchstart', { capture: true, passive: false }],
    ['touchmove', { capture: true, passive: false }],
    ['keydown', { capture: true }],
    ['pointerdown', { capture: true }],
    ['click', { capture: true }],
    ['contextmenu', { capture: true }],
  ];
  for (const [name, opts] of lockedEvents) {
    window.addEventListener(name, blocker, opts);
  }
  try {
    window.__siteLenis?.stop();
  } catch {
    /* lenis not mounted yet */
  }

  const unlock = () => {
    for (const [name, opts] of lockedEvents) {
      window.removeEventListener(name, blocker, opts);
    }
    try {
      window.__siteLenis?.start();
    } catch {
      /* ignore */
    }
  };

  const onLoad = () => {
    flags.load = true;
  };
  window.addEventListener('load', onLoad);
  if (document.readyState === 'complete') flags.load = true;

  const onStageReady = () => {
    flags.stage = true;
  };
  window.addEventListener('observatory:stage-ready', onStageReady, { once: true });

  try {
    if (document.fonts?.ready) {
      void document.fonts.ready.then(
        () => {
          flags.fonts = true;
        },
        () => {
          flags.fonts = true;
        },
      );
    } else {
      flags.fonts = true;
    }
  } catch {
    flags.fonts = true;
  }

  function onFinishEvent() {
    finish();
  }

  function onContentReady() {
    window.__observatoryContentReady = true;
    flags.content = true;
  }

  /**
   * The inline head script force-reveals the page (`is-booted`) as a last
   * resort when the island scripts never arrive (and, with its 30 s ceiling,
   * if a mounted controller somehow never finishes). Once that fallback fires
   * the page LOOKS interactive, so the controller must stop too — otherwise
   * its input blocker stays armed and clicks are silently swallowed while the
   * loader is hidden.
   */
  function onInlineFallback() {
    if (phase === 'done') return;
    if (exitReason === null) exitReason = 'timeout';
    finish();
  }

  const finish = () => {
    if (phase === 'done') return;
    phase = 'done';
    if (exitTimer) window.clearTimeout(exitTimer);
    if (rafId) cancelAnimationFrame(rafId);
    window.removeEventListener('load', onLoad);
    window.removeEventListener('observatory:stage-ready', onStageReady);
    window.removeEventListener('observatory:boot-finish', onFinishEvent);
    window.removeEventListener('observatory:boot-fallback', onInlineFallback);
    window.removeEventListener('observatory:content-ready', onContentReady);
    unlock();
    root.classList.remove('is-booting', 'is-exiting', 'is-boot-revealing');
    root.classList.add('is-booted');
    const reason: BootExitReason = exitReason ?? 'ready';
    for (const cb of doneCbs) {
      try {
        cb(reason);
      } catch {
        /* listener failure must never trap the page */
      }
    }
    doneCbs.clear();
    exitCbs.clear();
    window.dispatchEvent(new CustomEvent('observatory:boot-done', { detail: { reason } }));
  };

  const beginExit = (reason: BootExitReason) => {
    if (phase !== 'boot') return;
    phase = 'exiting';
    exitReason = reason;
    rawProgress = 1;
    display = 1;
    root.classList.add('is-exiting');
    for (const cb of exitCbs) {
      try {
        cb(reason);
      } catch {
        /* ignore */
      }
    }
    window.dispatchEvent(new CustomEvent('observatory:boot-exit', { detail: { reason } }));
    if (reduced) {
      finish();
      return;
    }
    // Safety: the logic layer never waits longer than its exit budget.
    exitTimer = window.setTimeout(finish, exitBudget);
  };

  const tick = (now: number) => {
    rafId = 0;
    if (phase !== 'boot') return;
    const dt = Math.min(0.1, Math.max(0.001, (now - last) / 1000));
    last = now;

    flags.dom = document.readyState !== 'loading';
    flags.islands = root.dataset.islands === 'ready';
    if (window.__observatoryContentReady === true) flags.content = true;
    if (flags.islands === true) flags.load = flags.load || document.readyState === 'complete';

    let target = 0.05;
    if (flags.dom) target += 0.07;
    if (flags.load) target += 0.08;
    if (flags.islands) target += 0.2;
    if (flags.fonts) target += 0.2;
    if (flags.stage) target += 0.25;
    if (flags.content) target += 0.11;
    const allReady = flags.dom && flags.load && flags.islands && flags.fonts && flags.stage && flags.content;
    if (allReady) target = 0.96;
    else if (target > 0.9) target = 0.9;

    const elapsed = now - startedAt;
    // Slow breathing floor so the percentage always moves a little.
    const floor = Math.min(BREATH_CAP, target, 0.05 + (elapsed / 1000) * 0.015);
    rawProgress = Math.min(0.96, Math.max(rawProgress, target, floor));
    display += (rawProgress - display) * (1 - Math.exp(-dt * 7));
    if (display > 0.96) display = 0.96;

    if ((allReady && elapsed >= minShow) || elapsed >= maxWait) {
      beginExit(allReady ? 'ready' : 'timeout');
      return;
    }
    rafId = requestAnimationFrame(tick);
  };

  rafId = requestAnimationFrame(tick);

  // Calls from the visual layer: event alias as well as direct method.
  window.addEventListener('observatory:boot-finish', onFinishEvent);
  window.addEventListener('observatory:boot-fallback', onInlineFallback);
  window.addEventListener('observatory:content-ready', onContentReady);

  const controller: BootController = {
    get phase() {
      return phase;
    },
    get exitReason() {
      return exitReason;
    },
    progress: () => (phase === 'boot' ? clamp01(display) : 1),
    finish,
    on(type, cb) {
      if (type === 'exit') {
        exitCbs.add(cb);
        return () => exitCbs.delete(cb);
      }
      doneCbs.add(cb);
      return () => doneCbs.delete(cb);
    },
  };
  window.__observatoryBoot = controller;
  return controller;
}