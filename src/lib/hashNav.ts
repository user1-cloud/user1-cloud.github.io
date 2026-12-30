import type Lenis from 'lenis';

type HashWindow = Window & {
  __siteLenis?: Lenis;
  __hashNavBound?: boolean;
};

const easeOutCubic = (t: number): number => 1 - Math.pow(1 - t, 3);

/** Current fragment id (without `#`), decoded. */
export function readHashId(): string {
  if (typeof window === 'undefined') return '';
  const raw = window.location.hash.replace(/^#/, '');
  if (!raw) return '';
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/**
 * Record a fragment jump in browser history (`#id`) without reloading.
 * Uses a null history state so Astro's client router treats the entry as a
 * native fragment entry and leaves its scrolling to us.
 */
export function writeHash(id: string): void {
  if (typeof window === 'undefined' || !id) return;
  if (readHashId() === id) return;
  window.history.pushState(null, '', `#${encodeURIComponent(id)}`);
}

/** Smoothly (or instantly) scroll the window to an element, honouring its scroll-margin. */
export function scrollToHashTarget(id: string, smooth = true): boolean {
  if (typeof document === 'undefined') return false;
  const target = document.getElementById(id);
  if (!target) return false;

  const reduce =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const lenis = (window as HashWindow).__siteLenis;

  if (lenis) {
    // Scrollbar drags or native fragment jumps can leave Lenis on a stale offset.
    const current = window.scrollY;
    if (Math.abs(current - lenis.animatedScroll) > 1) {
      lenis.scrollTo(current, { immediate: true, force: true });
    }
    if (!smooth || reduce) {
      lenis.scrollTo(target, { immediate: true, force: true });
    } else {
      lenis.scrollTo(target, { duration: 0.95, easing: easeOutCubic, force: true });
    }
  } else {
    target.scrollIntoView({ behavior: smooth && !reduce ? 'smooth' : 'auto', block: 'start' });
  }
  return true;
}

/**
 * Site-wide `#fragment` support for window-scrolled pages (archive, records,
 * about). Article pages own their nested reader scroller and handle fragments
 * in their own script.
 */
export function initHashNavigation(): void {
  if (typeof window === 'undefined') return;
  const win = window as HashWindow;
  if (win.__hashNavBound) return;
  win.__hashNavBound = true;

  let frame = 0;
  const isReaderPage = () => document.querySelector('[data-article-reader]') !== null;

  const apply = (smooth: boolean) => {
    if (isReaderPage()) return;
    const id = readHashId();
    if (!id) return;
    // While the direct-load boot layer is up, deep-link anchors wait for the
    // exit choreography instead of scrolling behind the overlay.
    if (document.documentElement.classList.contains('is-booting')) {
      window.addEventListener('observatory:boot-done', () => apply(false), { once: true });
      return;
    }
    if (frame) window.cancelAnimationFrame(frame);
    frame = window.requestAnimationFrame(() => {
      frame = 0;
      if (isReaderPage()) return;
      scrollToHashTarget(id, smooth);
    });
  };

  window.addEventListener('hashchange', () => apply(true));
  document.addEventListener('astro:page-load', () => apply(false));

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => apply(false), { once: true });
  } else {
    apply(false);
  }
}
