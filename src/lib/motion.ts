/**
 * motion.ts — motion capability detection + rAF helpers.
 * Nothing here touches the DOM at module scope, so it is safe to import during SSR.
 */

import { isBrowser } from './platform';

/**
 * True when the user asked for reduced motion.
 * `data-reduced-motion` on <html> (site-level switch, ux C.4) wins over the OS setting.
 */
export function prefersReducedMotion(): boolean {
  if (!isBrowser) return false;
  const override = document.documentElement.dataset.reducedMotion;
  if (override === 'true') return true;
  if (override === 'false') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** Magnetic / tilt / refraction only make sense with a real pointer. */
export function prefersFinePointer(): boolean {
  if (!isBrowser) return false;
  return window.matchMedia('(hover: hover) and (pointer: fine)').matches;
}

export function scrollBehavior(): ScrollBehavior {
  return prefersReducedMotion() ? 'auto' : 'smooth';
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function lerp(from: number, to: number, alpha: number): number {
  return from + (to - from) * alpha;
}

/** Announces "the viewport changed" without polling. */
export function onResize(callback: () => void): () => void {
  if (!isBrowser) return () => {};
  let frame = 0;
  const handler = () => {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      callback();
    });
  };
  window.addEventListener('resize', handler, { passive: true });
  return () => {
    window.removeEventListener('resize', handler);
    if (frame) cancelAnimationFrame(frame);
  };
}

export function scrollToId(id: string, options: { focus?: boolean } = {}): HTMLElement | null {
  if (!isBrowser) return null;
  const target = document.getElementById(id);
  if (!target) return null;
  target.scrollIntoView({ behavior: scrollBehavior(), block: 'start' });
  if (options.focus) {
    // Move focus once the scroll has landed so the user keeps their context.
    const delay = prefersReducedMotion() ? 0 : 420;
    window.setTimeout(() => target.focus({ preventScroll: true }), delay);
  }
  return target;
}
