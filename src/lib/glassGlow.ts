declare global {
  interface Window {
    __siteGlassGlow?: boolean;
  }
}

/**
 * Pointer-tracked Klein-blue glow for frosted-glass surfaces.
 *
 * Elements marked with `data-glass-glow` receive `--glass-glow-x/y` (px
 * relative to the element's box) and `data-glass-lit` while a fine pointer is
 * over them, so glass.css can paint a radial tint that peaks under the cursor
 * instead of tinting the whole panel a flat blue.
 */
export function initGlassGlow(): void {
  if (typeof window === 'undefined' || window.__siteGlassGlow) return;
  window.__siteGlassGlow = true;

  const media = window.matchMedia('(hover: hover) and (pointer: fine)');
  let lit: HTMLElement | null = null;
  let rafId = 0;
  let pendingX = 0;
  let pendingY = 0;
  let pendingTarget: EventTarget | null = null;

  function unlight(): void {
    if (!lit) return;
    lit.removeAttribute('data-glass-lit');
    lit = null;
  }

  function apply(): void {
    rafId = 0;
    if (!media.matches || !(pendingTarget instanceof Element)) {
      unlight();
      return;
    }
    const next = pendingTarget.closest<HTMLElement>('[data-glass-glow]');
    if (!next || next.closest('[inert]')) {
      unlight();
      return;
    }
    if (lit && lit !== next) lit.removeAttribute('data-glass-lit');
    lit = next;
    const rect = next.getBoundingClientRect();
    next.style.setProperty('--glass-glow-x', `${(pendingX - rect.left).toFixed(1)}px`);
    next.style.setProperty('--glass-glow-y', `${(pendingY - rect.top).toFixed(1)}px`);
    if (!next.hasAttribute('data-glass-lit')) next.setAttribute('data-glass-lit', '');
  }

  document.addEventListener(
    'pointermove',
    (event) => {
      if (event.pointerType === 'touch') return;
      pendingX = event.clientX;
      pendingY = event.clientY;
      pendingTarget = event.target;
      if (!rafId) rafId = window.requestAnimationFrame(apply);
    },
    { passive: true },
  );

  document.addEventListener('pointerdown', unlight, { passive: true });
  document.documentElement.addEventListener('pointerleave', unlight);
  window.addEventListener('blur', unlight);
  document.addEventListener('astro:before-swap', unlight);
}