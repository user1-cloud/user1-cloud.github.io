import Lenis from 'lenis';
import 'lenis/dist/lenis.css';

declare global {
  interface Window {
    __siteLenis?: Lenis;
    __siteLenisPath?: string;
  }
}

/**
 * Site-wide inertial smooth scrolling for normal page scroll (window) plus
 * nested scroll containers such as the article reader. The instance survives
 * Astro ClientRouter swaps, so pages keep the same velocity/timing language.
 */
export function initSiteSmoothScroll(): void {
  if (typeof window === 'undefined' || window.__siteLenis) return;

  const lenis = new Lenis({
    autoRaf: true,
    anchors: true,
    autoToggle: true,
    allowNestedScroll: 'smooth',
    smoothWheel: true,
    smoothKeyboard: true,
    stopInertiaOnNavigate: true,
    respectReducedMotion: true,
    lerp: 0.1,
    wheelMultiplier: 0.95,
    touchMultiplier: 1,
    syncTouch: false,
  });

  window.__siteLenis = lenis;
  window.__siteLenisPath = window.location.pathname;

  document.addEventListener('astro:before-swap', () => {
    lenis.reset();
  });

  document.addEventListener('astro:page-load', () => {
    const nextPath = window.location.pathname;
    if (nextPath !== window.__siteLenisPath) {
      window.__siteLenisPath = nextPath;
      window.scrollTo(0, 0);
      lenis.scrollTo(0, { immediate: true, force: true });
    }
    // Astro swaps <html> attributes from the incoming document, which drops
    // Lenis's marker classes; put the base markers back before resizing.
    const root = document.documentElement;
    root.classList.add('lenis', 'lenis-autoToggle');
    if (lenis.isStopped) root.classList.add('lenis-stopped');
    window.requestAnimationFrame(() => lenis.resize());
  });
}