/**
 * pageSwitch.ts — in-site (soft navigation) default DOM transitions.
 *
 * Two layers, decided per navigation:
 *
 * 1. Title role switch (unchanged): both pages own `[data-switch="page-title"]`.
 *    A Klein-blue slab covers the old title left -> right while still on the old
 *    page, the swap happens while fully covered, then the slab wipes right
 *    revealing the new title followed by a short signal flicker.
 *
 * 2. Default transition — the fallback for every non-persistent component:
 *    - Leaving content: before the swap the old page's non-persistent content
 *      (everything not carried over by `transition:persist`) is cloned into a
 *      fixed snapshot layer that fades out at the same time the new page starts
 *      fading in (so old out and new in overlap instead of running in sequence).
 *    - Entering content: after the swap, the new page's content blocks are
 *      collected automatically (blocks with their own dedicated entrance —
 *      `.page-head`, `.beacon-head`, `.hero`, `[data-enter-exclusive]` — are
 *      skipped; sections/lists are split down to individual cards, headings and
 *      paragraphs) and each rises in (opacity 0→1 + 14px up, 520ms expo-out)
 *      with a short top-to-bottom stagger.
 *      The entrance is viewport-gated and one-way: blocks already in view
 *      start right away, blocks below the fold stay hidden and play only the
 *      first time they scroll into view; once played they never reset or
 *      replay when they leave and re-enter the viewport. The same entrance
 *      runs once on direct document load, released when the boot loader veil
 *      starts to fade.
 *    - Persistent components (`transition:persist` kept across the swap) never
 *      participate; persistent components whose own content changes (SignalNav)
 *      animate themselves (quick fade out -> fade in).
 *
 * Rapid consecutive navigations are handled with a monotonically increasing
 * token: every async step checks whether it is still the latest navigation
 * before touching the slab or root classes.
 */

import { prefersReducedMotion } from './motion';
import { splitLocalePath } from '@/i18n/paths';

const delay = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

const COVER_MS = 180;
const COVER_RESUME_MS = 90;
const REVEAL_MS = 260;
const FLICKER_MS = 300;

/** Old-page snapshot fade duration (keep in sync with `.leave-snapshot` CSS). */
const LEAVE_FADE_MS = 190;
/** Default entrance: per-block rise+fade duration, travel and in-batch stagger. */
const ENTER_FADE_MS = 520;
const ENTER_RISE_PX = 14;
const ENTER_STAGGER_MS = 70;
const ENTER_STAGGER_CAP_MS = 280;

/** Containers whose children already own a dedicated entrance choreography.
 *  The default layer never fades inside these subtrees. */
const EXCLUSIVE_ENTER_SELECTOR = '.page-head, .beacon-head, .hero, [data-enter-exclusive]';

const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'LINK', 'META', 'TEMPLATE', 'NOSCRIPT']);
const INLINE_TAGS = new Set([
  'SPAN', 'A', 'STRONG', 'EM', 'B', 'I', 'CODE', 'TIME', 'BR', 'SMALL', 'SUP', 'SUB', 'MARK',
  'SVG', 'IMG', 'PICTURE', 'CANVAS', 'VIDEO', 'PATH', 'CIRCLE', 'RECT', 'LINE', 'POLYLINE', 'POLYGON', 'G',
]);
const BLOCK_SELECTOR = [
  'header', 'section', 'article', 'aside', 'nav', 'form', 'dl', 'figure', 'table',
  '.viewbar', '.tools', '.facet', '.reading', '.log', '.recent', '.signals',
  '.beacon-overlay', '.beacon-callout', '[data-glass]',
].join(', ');

let initialized = false;
let slab: HTMLDivElement | null = null;
let flickerTimer = 0;
let navSeq = 0;
let pending: { seq: number; mode: 'switch' | 'fade' } | null = null;

/* Default transition layers */
let snapshotEl: HTMLElement | null = null;
let snapshotTimer = 0;
let enterAnimations: Animation[] = [];
let enterObserver: IntersectionObserver | null = null;
let enterFallbackObserver: MutationObserver | null = null;
let leaveAnimation: Animation | null = null;

/** Mirrors --ease-in-quart / --ease-out-expo in tokens.css (WAAPI needs literals). */
const EASE_IN_QUART = 'cubic-bezier(0.7, 0, 0.84, 0)';
const EASE_OUT_EXPO = 'cubic-bezier(0.16, 1, 0.3, 1)';

function isReduced(): boolean {
  return prefersReducedMotion() || document.documentElement.classList.contains('anim-fallback');
}

/* ── Title switch slab (kept as-is) ─────────────────────────────────────── */

function targetHasTitle(pathname: string): boolean {
  // Compare in locale-neutral space so /en/... routes get the same treatment.
  const { rest } = splitLocalePath(pathname);
  const p = rest.replace(/\/+$/, '') || '/';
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

/* ── Default transition: old snapshot + new entrance ───────────────────── */

function clearSnapshot(): void {
  window.clearTimeout(snapshotTimer);
  snapshotTimer = 0;
  leaveAnimation?.cancel();
  leaveAnimation = null;
  if (snapshotEl) {
    snapshotEl.remove();
    snapshotEl = null;
  }
  // Page-specific stylesheets that Astro's head swap would drop (or that a
  // previous transition kept alive) only exist to style the snapshot clone.
  document.querySelectorAll('style[data-leave-style], link[data-leave-style]').forEach((el) => el.remove());
}

function clearEntrance(): void {
  enterObserver?.disconnect();
  enterObserver = null;
  enterFallbackObserver?.disconnect();
  enterFallbackObserver = null;
  for (const anim of enterAnimations) anim.cancel();
  enterAnimations = [];
}

/** Start fading the old-page snapshot out (called at after-swap, in the same
 *  frame the incoming components start fading in). */
function startLeaveFade(): void {  if (!snapshotEl || isReduced()) return;
  try {
    leaveAnimation = snapshotEl.animate([{ opacity: 1 }, { opacity: 0 }], {
      duration: LEAVE_FADE_MS,
      easing: EASE_IN_QUART,
      fill: 'forwards',
    });
  } catch {
    /* WAAPI unavailable: let the cleanup timer remove it */
  }
  window.clearTimeout(snapshotTimer);
  snapshotTimer = window.setTimeout(clearSnapshot, LEAVE_FADE_MS + 70);
}

/** Convert a deep clone into an inert, non-interactive visual snapshot. */
function cloneForSnapshot(source: HTMLElement): { clone: HTMLElement; scrollers: Array<[HTMLElement, HTMLElement]> } {
  const clone = source.cloneNode(true) as HTMLElement;

  // Custom islands would re-run their connectedCallback / hydration hooks when
  // cloned: swap them for inert `display: contents` wrappers that keep layout.
  clone.querySelectorAll('astro-island').forEach((island) => {
    const wrap = document.createElement('div');
    wrap.style.display = 'contents';
    while (island.firstChild) wrap.appendChild(island.firstChild);
    island.replaceWith(wrap);
  });

  // Duplicate ids would collide with the live document during the fade.
  if (clone.id) clone.removeAttribute('id');
  clone.querySelectorAll('[id]').forEach((node) => node.removeAttribute('id'));

  // Canvas bitmaps are not cloned by cloneNode — copy the pixels over.
  const sourceCanvases = source.querySelectorAll('canvas');
  const cloneCanvases = clone.querySelectorAll('canvas');
  sourceCanvases.forEach((src, index) => {
    const dst = cloneCanvases[index];
    if (!(dst instanceof HTMLCanvasElement)) return;
    try {
      dst.width = src.width;
      dst.height = src.height;
      dst.getContext('2d')?.drawImage(src, 0, 0);
    } catch {
      /* ignore */
    }
  });

  // Nested scrollers (e.g. the article reader) are not cloned with their
  // scrollOffset — record them so the snapshot keeps the exact scrolled view.
  const scrollers: Array<[HTMLElement, HTMLElement]> = [];
  const sourceNodes = Array.from(source.querySelectorAll<HTMLElement>('*'));
  const cloneNodes = Array.from(clone.querySelectorAll<HTMLElement>('*'));
  if (sourceNodes.length === cloneNodes.length) {
    sourceNodes.forEach((src, index) => {
      if (src.scrollTop !== 0 || src.scrollLeft !== 0) scrollers.push([src, cloneNodes[index]!]);
    });
  }

  return { clone, scrollers };
}

function buildLeaveSnapshot(mode: 'switch' | 'fade'): void {
  const overlay = document.createElement('div');
  overlay.className = 'leave-snapshot';
  overlay.setAttribute('aria-hidden', 'true');
  // The snapshot lives under <html> (not <body>) so the body swap cannot remove
  // it; mirror the old body's inherited typography so raw text keeps its look.
  const bodyStyle = getComputedStyle(document.body);
  overlay.style.color = bodyStyle.color;
  overlay.style.fontFamily = bodyStyle.fontFamily;
  overlay.style.fontSize = bodyStyle.fontSize;
  overlay.style.fontWeight = bodyStyle.fontWeight;
  overlay.style.lineHeight = bodyStyle.lineHeight;
  overlay.style.letterSpacing = bodyStyle.letterSpacing;
  // Freeze the clone to the old page's layout viewport: when the incoming page
  // gains/loses a scrollbar (or grows past the viewport) the overlay width must
  // not reflow and shift the leaving content sideways.
  const oldWidth = document.documentElement.clientWidth;
  const oldHeight = document.documentElement.clientHeight;
  overlay.style.width = `${oldWidth}px`;
  overlay.style.height = `${oldHeight}px`;
  const inner = document.createElement('div');
  inner.className = 'leave-snapshot__inner';
  inner.style.width = `${oldWidth}px`;
  inner.style.top = `${-window.scrollY}px`;
  inner.style.left = `${-window.scrollX}px`;

  for (const child of Array.from(document.body.children)) {
    if (!(child instanceof HTMLElement)) continue;
    if (SKIP_TAGS.has(child.tagName)) continue;
    if (child.classList.contains('astro-route-announcer')) continue;
    if (child.classList.contains('leave-snapshot')) continue;

    if (child.hasAttribute('data-astro-transition-persist')) {
      // Retained persistent components keep living; only ones that do not
      // exist on the incoming page leave with the old content.
      if (child.hasAttribute('data-persist-kept')) continue;
    } else if (child.tagName === 'ASTRO-ISLAND') {
      // Non-persistent framework islands (SkipLink, PageI18n) are not visual
      // page content.
      continue;
    }

    const { clone, scrollers } = cloneForSnapshot(child);
    if (mode === 'switch') {
      // The title is handled by the Klein-blue slab; keep its layout box but
      // hide the old glyphs so they never ghost behind the wipe.
      if (clone.matches('[data-switch="page-title"]')) clone.style.visibility = 'hidden';
      clone.querySelectorAll<HTMLElement>('[data-switch="page-title"]').forEach((title) => {
        title.style.visibility = 'hidden';
      });
    }
    inner.appendChild(clone);
    // Remember the source scroll offsets; they are copied once the clone is attached.
    for (const [src, dst] of scrollers) {
      (dst as HTMLElement & { __srcScroll?: HTMLElement }).__srcScroll = src;
    }
  }

  if (!inner.childElementCount) return;

  overlay.appendChild(inner);
  document.documentElement.appendChild(overlay);
  snapshotEl = overlay;

  // Restore nested scroll positions now that the clone is laid out (setting
  // scrollTop on a detached element clamps to 0).
  inner.querySelectorAll<HTMLElement & { __srcScroll?: HTMLElement }>('*').forEach((el) => {
    const src = el.__srcScroll;
    if (!src) return;
    el.scrollTop = src.scrollTop;
    el.scrollLeft = src.scrollLeft;
    delete el.__srcScroll;
  });
}

/**
 * Keep the old page's CSS alive across Astro's head swap while the snapshot is
 * on screen. Astro drops stylesheets that the incoming page doesn't share, which
 * would otherwise leave the snapshot clone unstyled (raw images at natural size,
 * blocks collapsing to the top-left). Copy them into the incoming document's
 * head BEFORE the swap as synchronous <style> text so the first paint after the
 * swap is already styled (re-appending removed <link>s afterwards is async and
 * flashes unstyled content).
 */
function keepOldHeadStyles(newDoc: Document): void {
  const nextHead = newDoc.head;
  if (!nextHead) return;
  const nextStyleTexts = new Set(
    Array.from(nextHead.querySelectorAll('style')).map((s) => s.textContent ?? ''),
  );
  const nextLinkHrefs = new Set(
    Array.from(nextHead.querySelectorAll('link[rel="stylesheet"]')).map((l) => l.getAttribute('href') ?? ''),
  );
  const copies: HTMLElement[] = [];

  for (const el of Array.from(document.head.querySelectorAll<HTMLElement>('style, link[rel="stylesheet"]'))) {
    if (el.tagName === 'STYLE') {
      const css = el.textContent ?? '';
      if (!css || nextStyleTexts.has(css)) continue; // preserved by swapHeadElements
      const copy = document.createElement('style');
      copy.textContent = css;
      copies.push(copy);
      continue;
    }
    const href = el.getAttribute('href') ?? '';
    if (!href || nextLinkHrefs.has(href)) continue; // same stylesheet persists via swapHeadElements
    // Serialize the already-loaded CSSOM text so no network fetch is needed.
    let css = '';
    try {
      const sheet = (el as HTMLLinkElement).sheet;
      if (sheet) {
        for (const rule of Array.from(sheet.cssRules)) css += rule.cssText + '\n';
      }
    } catch {
      css = '';
    }
    if (css) {
      const copy = document.createElement('style');
      copy.textContent = css;
      copies.push(copy);
    } else {
      const copy = el.cloneNode(true) as HTMLElement;
      copies.push(copy);
    }
  }

  // Prepend so the incoming page's own styles win any cascade ties.
  for (let i = copies.length - 1; i >= 0; i -= 1) {
    const copy = copies[i]!;
    copy.setAttribute('data-leave-style', '');
    nextHead.insertBefore(copy, nextHead.firstChild);
  }
}

/** Mark persistent elements that survive this navigation on the live DOM. */
function markRetainedPersist(newDoc: Document): void {
  for (const child of Array.from(document.body.children)) {
    if (!(child instanceof HTMLElement)) continue;
    const id = child.getAttribute('data-astro-transition-persist');
    if (!id) continue;
    const match = newDoc.querySelector(`[data-astro-transition-persist="${CSS.escape(id)}"]`);
    if (match) child.setAttribute('data-persist-kept', '1');
  }
}

/**
 * Collect the new page's component blocks that should get the default
 * fade-in. Skips retained persistent components, dedicated-entrance groups and
 * (in title-switch navigations) anything containing the swapped title.
 */
function collectEntranceBlocks(mode: 'switch' | 'fade', skipPersist = false): HTMLElement[] {
  const blocks: HTMLElement[] = [];
  const excludeTitle = mode === 'switch';
  const titles = excludeTitle
    ? Array.from(document.querySelectorAll<HTMLElement>('[data-switch="page-title"]'))
    : [];
  const containsTitle = (el: HTMLElement): boolean =>
    excludeTitle && titles.some((t) => el === t || el.contains(t));
  const isExclusive = (el: HTMLElement): boolean => el.matches(EXCLUSIVE_ENTER_SELECTOR);

  const push = (el: HTMLElement): void => {
    if (!blocks.includes(el)) blocks.push(el);
  };

  const isInlineOnly = (el: HTMLElement): boolean => {
    const kids = Array.from(el.children).filter(
      (c): c is HTMLElement => c instanceof HTMLElement && !SKIP_TAGS.has(c.tagName),
    );
    return kids.every((c) => INLINE_TAGS.has(c.tagName));
  };

  const visit = (parent: Element): void => {
    for (const child of Array.from(parent.children)) {
      if (!(child instanceof HTMLElement)) continue;
      if (SKIP_TAGS.has(child.tagName)) continue;
      if (child.hasAttribute('data-persist-kept')) continue;
      if (skipPersist && child.hasAttribute('data-astro-transition-persist')) continue;
      if (child.matches('.leave-snapshot, .astro-route-announcer, .skip-link')) continue;
      if (isExclusive(child)) continue;

      const style = getComputedStyle(child);
      if (style.display === 'none') continue;
      if (style.display === 'contents') {
        visit(child);
        continue;
      }

      const childHasTitle = containsTitle(child);

      if (child.matches('ol, ul')) {
        const items = Array.from(child.children).filter(
          (c): c is HTMLElement => c instanceof HTMLElement && c.tagName === 'LI',
        );
        if (items.length > 0) {
          // Lists reveal item by item so cards / rows enter with the viewport
          // instead of the whole list fading as one block.
          for (const li of items) {
            if (!isExclusive(li) && !containsTitle(li)) push(li);
          }
        } else {
          push(child);
        }
        continue;
      }

      const hasExclusiveDescendant = !!child.querySelector(EXCLUSIVE_ENTER_SELECTOR);
      // Page sections and article panels are split into their content blocks
      // (titles, paragraphs, cards, compact glass panels) so each one reveals
      // on its own when it enters the viewport.
      const isSplittableContainer =
        (child.tagName === 'SECTION' || child.tagName === 'ARTICLE' || child.classList.contains('log')) &&
        !child.matches('[data-enter-exclusive]');
      if (isSplittableContainer) {
        visit(child);
        continue;
      }
      if (child.matches(BLOCK_SELECTOR) && !hasExclusiveDescendant && !childHasTitle) {
        push(child);
        continue;
      }
      if (hasExclusiveDescendant || childHasTitle) {
        visit(child);
        continue;
      }
      if (isInlineOnly(child)) {
        if ((child.textContent ?? '').trim().length > 0 || child.matches('a, button, canvas, img, svg, picture, video')) {
          push(child);
        }
        continue;
      }
      visit(child);
    }
  };

  for (const root of Array.from(document.body.children)) {
    if (!(root instanceof HTMLElement)) continue;
    if (SKIP_TAGS.has(root.tagName)) continue;
    if (root.matches('.leave-snapshot, .astro-route-announcer, .skip-link')) continue;
    if (root.hasAttribute('data-persist-kept')) continue;
    // Initial document load: persistent shell components (Stage, rails, cursor,
    // status, loader) are already-mounted chrome — they never take the default
    // entrance; only the page's own content does.
    if (skipPersist && root.hasAttribute('data-astro-transition-persist')) continue;
    if (root.tagName === 'ASTRO-ISLAND') {
      if (root.hasAttribute('data-astro-transition-persist')) {
        // Freshly mounted persistent component (e.g. SignalNav entering from
        // home): its visible children fade in like any new component.
        visit(root);
      }
      continue;
    }
    visit(root);
  }

  return blocks;
}

function runDefaultEntrance(
  mode: 'switch' | 'fade',
  opts: { deferStart?: (start: () => void) => void; skipPersist?: boolean } = {},
): void {
  if (isReduced()) return;
  clearEntrance();
  const blocks = collectEntranceBlocks(mode, opts.skipPersist === true);
  if (!blocks.length) return;

  // One-way, irreversible viewport entrance: every block is parked at the
  // start of its rise+fade (paused WAAPI animation + `backwards` fill) and
  // released the first time it enters the viewport. Once played it stays at
  // its final state; leaving and re-entering the viewport never hides or
  // replays it. Blocks that enter in the same batch play top-to-bottom with a
  // short stagger so the arrival reads clearly instead of a single uniform fade.
  //
  // Web Animations API instead of classes/inline styles: framework-rendered
  // elements (Svelte class bindings etc.) re-writing their attributes must
  // not cut the entrance short.
  const pending = new Map<Element, Animation>();
  for (const el of blocks) {
    try {
      const anim = el.animate(
        [
          { opacity: 0, transform: `translate3d(0, ${ENTER_RISE_PX}px, 0)` },
          { opacity: 1, transform: 'translate3d(0, 0, 0)' },
        ],
        {
          duration: ENTER_FADE_MS,
          easing: EASE_OUT_EXPO,
          fill: 'backwards',
        },
      );
      anim.pause();
      anim.currentTime = 0;
      enterAnimations.push(anim);
      pending.set(el, anim);
    } catch {
      /* ignore */
    }
  }
  if (!pending.size) return;

  // Safety net: `anim-fallback` (reduced motion / islands never hydrated)
  // turns off every entrance "hidden" state — release all parked blocks at
  // once if it is added after they were parked.
  const root = document.documentElement;
  if (typeof MutationObserver !== 'undefined' && !root.classList.contains('anim-fallback')) {
    enterFallbackObserver = new MutationObserver(() => {
      if (!root.classList.contains('anim-fallback')) return;
      clearEntrance();
    });
    enterFallbackObserver.observe(root, { attributes: true, attributeFilter: ['class'] });
  }

  const startObserving = (): void => {
    if (typeof IntersectionObserver === 'undefined') {
      for (const anim of pending.values()) anim.play();
      return;
    }

    enterObserver = new IntersectionObserver(
      (entries) => {
        const batch = entries
          .filter((entry) => entry.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        for (let i = 0; i < batch.length; i += 1) {
          const target = batch[i]!.target;
          enterObserver?.unobserve(target);
          const anim = pending.get(target);
          if (!anim) continue;
          pending.delete(target);
          const keyframeEffect = anim.effect as KeyframeEffect | null;
          keyframeEffect?.updateTiming({ delay: Math.min(i * ENTER_STAGGER_MS, ENTER_STAGGER_CAP_MS) });
          anim.play();
        }
        if (pending.size === 0) {
          enterObserver?.disconnect();
          enterObserver = null;
          enterFallbackObserver?.disconnect();
          enterFallbackObserver = null;
        }
      },
      { threshold: 0 },
    );
    for (const el of pending.keys()) enterObserver.observe(el);
  };

  if (opts.deferStart) opts.deferStart(startObserving);
  else startObserving();
}

/**
 * Land the incoming page at its final scroll position before it becomes
 * visible: top, or the `#fragment` target when a soft navigation carries one.
 * smoothScroll.ts / hashNav.ts repeat this on astro:page-load, but by then the
 * default entrance is already running and a late scroll reset reads as a jump.
 */
function resetScrollForIncomingPage(): void {
  const win = window as Window & {
    __siteLenis?: { scrollTo: (target: number | HTMLElement, opts?: Record<string, unknown>) => void };
  };
  if (window.scrollX !== 0 || window.scrollY !== 0) window.scrollTo(0, 0);
  win.__siteLenis?.scrollTo(0, { immediate: true, force: true });

  const raw = window.location.hash.replace(/^#/, '');
  if (!raw) return;
  let id = raw;
  try {
    id = decodeURIComponent(raw);
  } catch {
    /* keep raw */
  }
  const target = document.getElementById(id);
  if (!target) return;
  if (win.__siteLenis) {
    win.__siteLenis.scrollTo(target, { immediate: true, force: true });
  } else {
    const top = target.getBoundingClientRect().top + window.scrollY;
    window.scrollTo(0, top);
  }
}

/* ── Init ───────────────────────────────────────────────────────────────── */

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
    root.classList.remove('is-switch-revealing');
    clearEntrance();
    clearSnapshot();
    window.clearTimeout(flickerTimer);

    const oldTitle = document.querySelector<HTMLElement>('[data-switch="page-title"]');
    const wantsSwitch = !!oldTitle && targetHasTitle(toUrl.pathname);

    if (wantsSwitch && oldTitle) {
      pending = { seq, mode: 'switch' };
      ev.loader = async () => {
        // Start the HTML request immediately and play the title cover over it:
        // the 180ms cover used to run first, pushing the fetch back by that much
        // (very visible on a slow link).
        const navPromise = original();
        // Mark early rejections as handled so they never surface as unhandled
        // while the cover animation is still running; awaiting it below still
        // rethrows to the router.
        navPromise.catch(() => {});
        try {
          if (oldTitle.isConnected) await playCover(oldTitle);
        } catch {
          if (seq === navSeq) removeSlab();
        }
        try {
          return await navPromise;
        } catch (error) {
          if (seq === navSeq) {
            removeSlab();
            root.classList.remove('is-switch-revealing');
          }
          throw error;
        }
      };
      return;
    }

    // Default transition: swap right away; the old page fades out from the
    // snapshot layer while the new page's components fade in concurrently.
    if (slab) removeSlab();
    pending = { seq, mode: 'fade' };
    ev.loader = async () => original();
  });

  document.addEventListener('astro:before-swap', (event: Event) => {
    const ev = event as Event & { newDocument?: Document };
    const next = ev.newDocument?.documentElement;
    const cur = document.documentElement;
    if (!next) return;
    if (cur.classList.contains('is-booted')) next.classList.add('is-booted');

    const state = pending;
    if (!state || isReduced()) return;
    if (!ev.newDocument) return;
    clearSnapshot();
    markRetainedPersist(ev.newDocument);
    // Snapshot must be built while the old DOM is still attached.
    try {
      buildLeaveSnapshot(state.mode);
      keepOldHeadStyles(ev.newDocument);
    } catch {
      /* snapshot is best-effort — never block navigation on it */
    }
  });

  // after-swap fires synchronously after the body swap, before the first paint
  // of the incoming page: start both halves here so old-out and new-in overlap.
  document.addEventListener('astro:after-swap', () => {
    const state = pending;
    if (!state) return;

    // The new page always opens at the top. smoothScroll.ts only resets the
    // scroll on astro:page-load (a few frames later), which used to leave the
    // freshly faded-in content visible at the previous page's scroll offset for
    // a frame and then snap to the top — reset here, before the first paint.
    resetScrollForIncomingPage();

    startLeaveFade();
    runDefaultEntrance(state.mode);
    for (const el of document.querySelectorAll('[data-persist-kept]')) el.removeAttribute('data-persist-kept');
  });

  document.addEventListener('astro:page-load', () => {
    const root = document.documentElement;
    if (!pending) {
      return;
    }
    const { seq, mode } = pending;
    pending = null;
    if (seq !== navSeq) {
      return;
    }
    if (mode === 'switch') {
      if (slab && slab.isConnected) {
        void playReveal(seq);
      } else {
        root.classList.remove('is-switch-revealing');
      }
    }
  });

  // Direct document load (loader active): park the page's content blocks right
  // away behind the opaque loader, then start the same viewport-gated entrance
  // when the loader veil begins to fade (`is-boot-revealing`, the same moment
  // the CSS entrances are unpaused). Blocks already in view at that point rise
  // in with a stagger; blocks below the fold wait until scrolled into view.
  if (document.documentElement.classList.contains('is-booting')) {
    runDefaultEntrance('fade', {
      skipPersist: true,
      deferStart: (start) => {
        const root = document.documentElement;
        const bootRevealing = (): boolean =>
          root.classList.contains('is-boot-revealing') || !root.classList.contains('is-booting');
        if (bootRevealing()) {
          start();
          return;
        }
        const mo = new MutationObserver(() => {
          if (!bootRevealing()) return;
          mo.disconnect();
          start();
        });
        mo.observe(root, { attributes: true, attributeFilter: ['class'] });
      },
    });
  }
}
