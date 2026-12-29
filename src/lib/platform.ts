/**
 * Platform helpers — every browser global is touched behind `isBrowser`.
 * Pure, side-effect free, SSR-safe.
 */

export const isBrowser = typeof window !== 'undefined' && typeof document !== 'undefined';

export const storageKeys = {
  theme: 'observatory:theme',
  locale: 'observatory:locale',
  density: 'observatory:density',
  heroPlayed: 'observatory:heroPlayed',
} as const;

export function readStorage(key: string): string | null {
  if (!isBrowser) return null;
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function writeStorage(key: string, value: string): void {
  if (!isBrowser) return;
  try {
    window.localStorage.setItem(key, value);
  } catch {
    /* private mode / quota — preference simply is not persisted */
  }
}

export type CopyResult = 'copied' | 'failed';

export async function copyText(text: string): Promise<CopyResult> {
  if (!isBrowser) return 'failed';
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return 'copied';
    }
  } catch {
    /* fall through to the legacy path */
  }
  return 'failed';
}

/** Manual copy fallback: the last resort when the Clipboard API is unavailable. */
export function promptCopy(text: string, message: string): void {
  if (!isBrowser) return;
  window.prompt(message, text);
}

let scrollLocks = 0;
let previousOverflow = '';

/** Reference-counted scroll lock; keeps `scrollbar-gutter` from jumping. */
export function lockScroll(): void {
  if (!isBrowser) return;
  if (scrollLocks === 0) {
    const html = document.documentElement;
    previousOverflow = html.style.overflow;
    const scrollbar = window.innerWidth - html.clientWidth;
    html.style.overflow = 'hidden';
    if (scrollbar > 0) html.style.paddingRight = `${scrollbar}px`;
  }
  scrollLocks += 1;
}

export function unlockScroll(): void {
  if (!isBrowser) return;
  scrollLocks = Math.max(0, scrollLocks - 1);
  if (scrollLocks === 0) {
    const html = document.documentElement;
    html.style.overflow = previousOverflow;
    html.style.paddingRight = '';
  }
}

/** Marks page layers as `inert` while a modal menu / drawer is open. */
export function setInert(selectors: readonly string[], active: boolean): void {
  if (!isBrowser) return;
  for (const selector of selectors) {
    document.querySelectorAll<HTMLElement>(selector).forEach((node) => {
      if (active) node.setAttribute('inert', '');
      else node.removeAttribute('inert');
    });
  }
}

export function focusables(root: ParentNode): HTMLElement[] {
  const selector = [
    'a[href]',
    'button:not([disabled])',
    'input:not([disabled])',
    'select:not([disabled])',
    'textarea:not([disabled])',
    '[tabindex]:not([tabindex="-1"])',
  ].join(',');
  return Array.from(root.querySelectorAll<HTMLElement>(selector)).filter(
    (el) => !el.hasAttribute('inert') && el.getClientRects().length > 0,
  );
}
