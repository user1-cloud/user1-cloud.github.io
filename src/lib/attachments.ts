/**
 * motion-attachments.ts — the motion prototypes implemented as Svelte 5
 * attachments (`{@attach …}`): magnetic M3, refraction M4, tilt M7,
 * reveal M5 (+ draw helper).
 *
 * Each export is a factory: call it once per component instance to obtain an
 * attachment, e.g. `const attachMagnetic = magnetic({ max: 8 })`.
 * Attachments only run in the browser, so nothing here touches the DOM during
 * SSR. Everything bails out early when `prefers-reduced-motion` is on, and only
 * `transform` / `opacity` / `stroke-dashoffset` are ever animated.
 */

import { clamp, lerp, prefersFinePointer, prefersReducedMotion } from './motion';

/** Same shape Svelte's `{@attach}` expects, typed locally to keep diagnostics clean. */
export type Attachment<El extends Element> = (node: El) => void | (() => void);

/* -------------------------------------------------------------------------- */
/* M3 · magnetic-pointer                                                       */
/* -------------------------------------------------------------------------- */

export interface MagneticParams {
  /** Maximum displacement in px (EnterButton 8, `+` 4, rail icons 4). */
  max?: number;
  /** Displacement factor relative to the pointer offset (0.18). */
  strength?: number;
}

export function magnetic(config: MagneticParams = {}): Attachment<HTMLElement> {
  const max = config.max ?? 4;
  const strength = config.strength ?? 0.18;

  return (node) => {
    if (prefersReducedMotion() || !prefersFinePointer()) return;

    let rect: DOMRect | null = null;
    let targetX = 0;
    let targetY = 0;
    let currentX = 0;
    let currentY = 0;
    let frame = 0;
    let engaged = false;

    const tick = () => {
      frame = 0;
      currentX = lerp(currentX, targetX, 0.2);
      currentY = lerp(currentY, targetY, 0.2);
      node.style.setProperty('--mx', `${currentX.toFixed(2)}px`);
      node.style.setProperty('--my', `${currentY.toFixed(2)}px`);
      const settled =
        Math.abs(currentX - targetX) < 0.05 &&
        Math.abs(currentY - targetY) < 0.05 &&
        Math.abs(targetX) < 0.05 &&
        Math.abs(targetY) < 0.05;
      if (settled) {
        node.style.removeProperty('--mx');
        node.style.removeProperty('--my');
        return;
      }
      frame = requestAnimationFrame(tick);
    };

    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(tick);
    };

    const onEnter = () => {
      rect = node.getBoundingClientRect();
      engaged = true;
    };

    const onMove = (event: PointerEvent) => {
      if (!engaged || !rect) return;
      const dx = event.clientX - (rect.left + rect.width / 2);
      const dy = event.clientY - (rect.top + rect.height / 2);
      targetX = clamp(dx * strength, -max, max);
      targetY = clamp(dy * strength, -max, max);
      schedule();
    };

    const onLeave = () => {
      engaged = false;
      targetX = 0;
      targetY = 0;
      schedule();
    };

    node.addEventListener('pointerenter', onEnter);
    node.addEventListener('pointermove', onMove);
    node.addEventListener('pointerleave', onLeave);
    node.addEventListener('pointercancel', onLeave);

    return () => {
      node.removeEventListener('pointerenter', onEnter);
      node.removeEventListener('pointermove', onMove);
      node.removeEventListener('pointerleave', onLeave);
      node.removeEventListener('pointercancel', onLeave);
      if (frame) cancelAnimationFrame(frame);
      node.style.removeProperty('--mx');
      node.style.removeProperty('--my');
    };
  };
}

/* -------------------------------------------------------------------------- */
/* M4 · glass-refraction                                                       */
/* -------------------------------------------------------------------------- */

export function refraction(): Attachment<HTMLElement> {
  return (node) => {
    if (prefersReducedMotion() || !prefersFinePointer()) return;

    let rect: DOMRect | null = null;

    const onEnter = () => {
      rect = node.getBoundingClientRect();
      node.classList.add('is-refracting');
    };

    const onMove = (event: PointerEvent) => {
      if (!rect) rect = node.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const x = clamp((event.clientX - rect.left) / rect.width, 0, 1);
      const y = clamp((event.clientY - rect.top) / rect.height, 0, 1);
      node.style.setProperty('--mx', `${(x * 100).toFixed(1)}%`);
      node.style.setProperty('--my', `${(y * 100).toFixed(1)}%`);
    };

    const onLeave = () => {
      node.classList.remove('is-refracting');
    };

    node.addEventListener('pointerenter', onEnter);
    node.addEventListener('pointermove', onMove);
    node.addEventListener('pointerleave', onLeave);

    return () => {
      node.removeEventListener('pointerenter', onEnter);
      node.removeEventListener('pointermove', onMove);
      node.removeEventListener('pointerleave', onLeave);
      node.classList.remove('is-refracting');
    };
  };
}

/* -------------------------------------------------------------------------- */
/* M7 · panel-tilt                                                             */
/* -------------------------------------------------------------------------- */

export interface TiltParams {
  /** Max rotation in degrees (panel: 3.5). */
  max?: number;
}

export function tilt(config: TiltParams = {}): Attachment<HTMLElement> {
  const max = config.max ?? 3.5;

  return (node) => {
    if (prefersReducedMotion() || !prefersFinePointer()) return;

    let rect: DOMRect | null = null;
    let frame = 0;

    const onEnter = () => {
      rect = node.getBoundingClientRect();
      node.dataset.tilt = 'active';
    };

    const onMove = (event: PointerEvent) => {
      if (!rect) rect = node.getBoundingClientRect();
      if (!rect.width || !rect.height || frame) return;
      const px = clamp((event.clientX - rect.left) / rect.width, 0, 1);
      const py = clamp((event.clientY - rect.top) / rect.height, 0, 1);
      frame = requestAnimationFrame(() => {
        frame = 0;
        node.style.setProperty('--tilt-y', `${((px - 0.5) * 2 * max).toFixed(2)}deg`);
        node.style.setProperty('--tilt-x', `${((0.5 - py) * 2 * max).toFixed(2)}deg`);
      });
    };

    const onLeave = () => {
      if (frame) {
        cancelAnimationFrame(frame);
        frame = 0;
      }
      node.dataset.tilt = 'idle';
      node.style.setProperty('--tilt-y', '0deg');
      node.style.setProperty('--tilt-x', '0deg');
    };

    node.addEventListener('pointerenter', onEnter);
    node.addEventListener('pointermove', onMove);
    node.addEventListener('pointerleave', onLeave);

    return () => {
      node.removeEventListener('pointerenter', onEnter);
      node.removeEventListener('pointermove', onMove);
      node.removeEventListener('pointerleave', onLeave);
      if (frame) cancelAnimationFrame(frame);
      delete node.dataset.tilt;
    };
  };
}

/* -------------------------------------------------------------------------- */
/* M1 · contour-draw / M5 · reveal  (IntersectionObserver, fires once)         */
/* -------------------------------------------------------------------------- */

export interface ObserveParams {
  /** Class added when the element first intersects. */
  className?: string;
  threshold?: number;
  rootMargin?: string;
}

function onceOnIntersect(params: ObserveParams = {}): Attachment<HTMLElement> {
  const className = params.className ?? 'is-in';
  const threshold = params.threshold ?? 0.15;
  const rootMargin = params.rootMargin ?? '64px 0px';

  return (node) => {
    let done = false;
    let observer: IntersectionObserver | null = null;

    const fire = () => {
      if (done) return;
      done = true;
      node.classList.add(className);
      observer?.disconnect();
      observer = null;
    };

    if (typeof IntersectionObserver === 'undefined') {
      fire();
    } else {
      observer = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (entry.isIntersecting) fire();
          }
        },
        { threshold, rootMargin },
      );
      observer.observe(node);
    }

    return () => {
      observer?.disconnect();
      observer = null;
    };
  };
}

/** Adds `is-in` on first intersection — drives M5 stagger-rise containers. */
export function reveal(params: ObserveParams = {}): Attachment<HTMLElement> {
  return onceOnIntersect({ className: 'is-in', ...params });
}

/** Adds `is-drawn` on first intersection — drives M1 contour-draw. */
export function draw(params: ObserveParams = {}): Attachment<HTMLElement> {
  return onceOnIntersect({ className: 'is-drawn', ...params });
}
