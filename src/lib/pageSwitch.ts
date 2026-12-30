/**
 * pageSwitch.ts — in-site (soft navigation) DOM transitions.
 *
 * Two modes, decided per navigation:
 * 1. Role switch: both pages own the same `[data-switch="..."]` role with
 *    changing content (currently only `page-title`). The title is covered by a
 *    Klein-blue slab sweeping left -> right while still on the old page, the
 *    swap happens while fully covered, then the slab wipes right (revealing the
 *    new title left -> right) followed by a short signal flicker.
 * 2. Fallback: old content fades out (html.is-content-leaving), swap, new
 *    content fades in (html.is-content-entering).
 *
 * Rapid consecutive navigations are handled with a monotonically increasing
 * token: every async step checks whether it is still the latest navigation
 * before touching the slab or root classes, so a superseded cover/reveal/fade
 * can never remove or re-anchor the overlay of the newer one.
 */

import { prefersReducedMotion } from './motion';

const delay = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

const COVER_MS = 180;
const COVER_RESUME_MS = 90;
const REVEAL_MS = 260;
const FADE_OUT_MS = 150;
const FLICKER_MS = 300;

let initialized = false;
let slab: HTMLDivElement | null = null;
let flickerTimer = 0;
let navSeq = 0;
let pending: { seq: number; mode: 'switch' | 'fade' } | null = null;

function targetHasTitle(pathname: string): boolean {
  const p = pathname.replace(/\/+$/, '') || '/';
  if (p === '/') return false; // home owns the hero display instead
  return p === '/about' || p === '/beacon' || p === '/articles' || p.startsWith('/articles/');
}

function ensureSlab(): HTMLDivElement {
  if (slab && slab.isConnected) return slab;
  const el = document.createElement('div');
  el.className = 'switch-slab';
  el.setAttribute('aria-hidden', 'true');
  document.documentElement.appendChild(el);
  slab = el;
  return el;
}

function removeSlab(): void {
  if (slab) {
    slab.remove();
    slab = null;
  }
}

function setClip(el: HTMLElement, value: string): void {
  el.style.clipPath = value;
  el.style.setProperty('-webkit-clip-path', value);
}

function measure(el: HTMLElement) {
  const rect = el.getBoundingClientRect();
  const pad = 3;
  return {
    left: Math.max(0, rect.left - pad),
    top: Math.max(0, rect.top - pad),
    width: rect.width + pad * 2,
    height: rect.height + pad * 2,
  };
}

function placeSlab(rect: ReturnType<typeof measure>, animate: boolean): void {
  const el = ensureSlab();
  el.style.transition = animate
    ? 'left 120ms var(--ease-out-quart), top 120ms var(--ease-out-quart), width 120ms var(--ease-out-quart), height 120ms var(--ease-out-quart)'
    : 'none';
  el.style.left = `${Math.round(rect.left)}px`;
  el.style.top = `${Math.round(rect.top)}px`;
  el.style.width = `${Math.round(rect.width)}px`;
  el.style.height = `${Math.round(rect.height)}px`;
}

async function playCover(title: HTMLElement): Promise<void> {
  const rect = measure(title);
  const existing = slab && slab.isConnected ? slab : null;
  if (existing) {
    // A previous cover/reveal was interrupted by another quick navigation:
    // keep the live slab, re-anchor it and finish covering quickly.
    placeSlab(rect, false);
    existing.style.transition = `clip-path ${COVER_RESUME_MS}ms var(--ease-out-quart), -webkit-clip-path ${COVER_RESUME_MS}ms var(--ease-out-quart)`;
    setClip(existing, 'inset(0 0 0 0)');
    await delay(COVER_RESUME_MS + 15);
    return;
  }
  const el = ensureSlab();
  placeSlab(rect, false);
  el.style.transition = 'none';
  setClip(el, 'inset(0 100% 0 0)');
  el.style.opacity = '1';
  void el.offsetWidth;
  el.style.transition = `clip-path ${COVER_MS}ms var(--ease-out-quart), -webkit-clip-path ${COVER_MS}ms var(--ease-out-quart)`;
  setClip(el, 'inset(0 0 0 0)');
  await delay(COVER_MS + 15);
}

async function playReveal(seq: number): Promise<void> {
  const root = document.documentElement;
  const title = document.querySelector<HTMLElement>('[data-switch="page-title"]');
  const el = slab && slab.isConnected ? slab : null;
  if (!title || !el) {
    if (seq === navSeq) {
      removeSlab();
      root.classList.remove('is-switch-revealing');
    }
    return;
  }
  // Keep the fresh title at its final position/opacity while it is being
  // wiped in (the usual entrance rise would fight the slab geometry).
  root.classList.add('is-switch-revealing');
  await delay(30);
  if (seq !== navSeq) return;
  // The slab stayed fully covering through the swap; align it to the new
  // title rect if the geometry shifted, then wipe it off to the right.
  placeSlab(measure(title), true);
  await delay(110);
  if (seq !== navSeq) return;
  if (!el.isConnected) {
    root.classList.remove('is-switch-revealing');
    return;
  }
  el.style.transition = `clip-path ${REVEAL_MS}ms var(--ease-out-quart), -webkit-clip-path ${REVEAL_MS}ms var(--ease-out-quart)`;
  setClip(el, 'inset(0 0 0 100%)');
  await delay(REVEAL_MS + 10);
  if (seq !== navSeq) return;
  removeSlab();
  // Mark it as replaced before dropping the reveal class so the normal
  // entrance animation cannot kick in again afterwards.
  if (title.isConnected) title.classList.add('is-switch-replaced');
  root.classList.remove('is-switch-revealing');
  if (prefersReducedMotion() || !title.isConnected) return;
  title.classList.remove('is-switching-flicker');
  void title.offsetWidth;
  title.classList.add('is-switching-flicker');
  window.clearTimeout(flickerTimer);
  flickerTimer = window.setTimeout(() => title.classList.remove('is-switching-flicker'), FLICKER_MS);
}

function releaseContentFade(): void {
  const root = document.documentElement;
  root.classList.remove('is-content-leaving');
  root.classList.add('is-content-entering');
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      root.classList.remove('is-content-entering');
    });
  });
  window.setTimeout(() => root.classList.remove('is-content-entering'), 360);
}

export function initPageSwitch(): void {
  if (initialized || typeof document === 'undefined') return;
  initialized = true;

  document.addEventListener('astro:before-preparation', (event: Event) => {
    const ev = event as Event & {
      from?: URL | string;
      to?: URL | string;
      loader?: () => Promise<Response>;
    };
    const root = document.documentElement;
    if (prefersReducedMotion()) return;
    if (root.classList.contains('is-booting') || root.classList.contains('anim-fallback')) return;
    if (typeof ev.loader !== 'function') return;

    let fromUrl: URL;
    let toUrl: URL;
    try {
      fromUrl = ev.from ? new URL(String(ev.from), location.href) : new URL(location.href);
      if (!ev.to) return;
      toUrl = new URL(String(ev.to), String(fromUrl));
    } catch {
      return;
    }
    // Same page (hash anchors, query tweaks) is not a page switch.
    if (toUrl.pathname === fromUrl.pathname && toUrl.search === fromUrl.search) return;

    const original = ev.loader.bind(ev);
    const seq = ++navSeq;
    pending = null;
    // A newer navigation supersedes anything still running visually.
    root.classList.remove('is-switch-revealing', 'is-content-leaving', 'is-content-entering');
    window.clearTimeout(flickerTimer);

    const oldTitle = document.querySelector<HTMLElement>('[data-switch="page-title"]');
    const wantsSwitch = !!oldTitle && targetHasTitle(toUrl.pathname);

    if (wantsSwitch && oldTitle) {
      pending = { seq, mode: 'switch' };
      ev.loader = async () => {
        try {
          if (oldTitle.isConnected) await playCover(oldTitle);
        } catch {
          if (seq === navSeq) removeSlab();
        }
        try {
          return await original();
        } catch (error) {
          if (seq === navSeq) {
            removeSlab();
            root.classList.remove('is-switch-revealing', 'is-content-leaving');
          }
          throw error;
        }
      };
      return;
    }

    // Fallback fade: drop any lingering slab from an interrupted switch.
    if (slab) removeSlab();
    pending = { seq, mode: 'fade' };
    ev.loader = async () => {
      if (seq === navSeq) root.classList.add('is-content-leaving');
      await delay(FADE_OUT_MS);
      try {
        return await original();
      } catch (error) {
        if (seq === navSeq) root.classList.remove('is-content-leaving');
        throw error;
      }
    };
  });

  document.addEventListener('astro:before-swap', (event: Event) => {
    const ev = event as Event & { newDocument?: Document };
    const next = ev.newDocument?.documentElement;
    const cur = document.documentElement;
    if (!next) return;
    if (cur.classList.contains('is-booted')) next.classList.add('is-booted');
  });

  document.addEventListener('astro:page-load', () => {
    const root = document.documentElement;
    if (!pending) {
      root.classList.remove('is-content-leaving', 'is-content-entering');
      return;
    }
    const { seq, mode } = pending;
    pending = null;
    if (seq !== navSeq) {
      // A newer navigation already took over; never touch its overlay.
      root.classList.remove('is-content-leaving', 'is-content-entering');
      return;
    }
    if (mode === 'switch') {
      root.classList.remove('is-content-leaving');
      if (slab && slab.isConnected) {
        void playReveal(seq);
      } else {
        root.classList.remove('is-switch-revealing');
      }
      return;
    }
    releaseContentFade();
  });
}