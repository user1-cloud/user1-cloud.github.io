/**
 * actions.ts — user-intent actions shared by every island.
 * These layer localisation, DOM side effects and screen-reader announcements
 * on top of the pure rune store in `ui.svelte.ts`.
 */

import { t, applyDocumentLocale } from '@/i18n';
import type { Locale } from '@/i18n/types';
import { prefersReducedMotion, scrollBehavior } from '@/lib/motion';
import {
  copyText,
  isBrowser,
  lockScroll,
  promptCopy,
  setInert,
  unlockScroll,
} from '@/lib/platform';
import { nextId, ui, type Theme } from './ui.svelte';

const INERT_FOR_MENU = ['#main', '#rail', '#contact'] as const;
const INERT_FOR_DRAWER = ['#main', '#contact', '#topbar'] as const;

let lastAnnounce = { text: '', at: 0 };
let themeTimer = 0;

/* -------------------------------------------------------------------------- */
/* Announce + toast                                                            */
/* -------------------------------------------------------------------------- */

export function announce(
  text: string,
  options: { tone?: 'status' | 'alert'; visual?: boolean } = {},
): void {
  if (!isBrowser || !text) return;
  const tone = options.tone ?? 'status';
  const now = Date.now();
  if (tone === 'status' && text === lastAnnounce.text && now - lastAnnounce.at < 300) return;
  lastAnnounce = { text, at: now };
  const id = nextId();
  ui.live = { id, text, tone };
  if (tone === 'status' && options.visual !== false) ui.toast = { id, text };
}

/* -------------------------------------------------------------------------- */
/* Theme                                                                       */
/* -------------------------------------------------------------------------- */

export function setTheme(theme: Theme): void {
  if (ui.theme === theme) return;
  ui.setTheme(theme);
  // Transient cross-fade: only surfaces carrying [data-theme-fade] animate.
  if (isBrowser && !prefersReducedMotion()) {
    const root = document.documentElement;
    root.classList.add('is-theme-switching');
    window.clearTimeout(themeTimer);
    themeTimer = window.setTimeout(() => root.classList.remove('is-theme-switching'), 260);
  }
  announce(t(theme === 'void' ? 'toast.theme.void' : 'toast.theme.paper'));
}

export function toggleTheme(): void {
  setTheme(ui.theme === 'paper' ? 'void' : 'paper');
}

/* -------------------------------------------------------------------------- */
/* Locale                                                                      */
/* -------------------------------------------------------------------------- */

export function setLocale(locale: Locale): void {
  if (ui.locale === locale) return;
  ui.setLocale(locale);
  applyDocumentLocale(locale);
  announce(t(locale === 'en' ? 'toast.locale.en' : 'toast.locale.zh'));
}

export function toggleLocale(): void {
  setLocale(ui.locale === 'zh' ? 'en' : 'zh');
}

/* -------------------------------------------------------------------------- */
/* Panel                                                                       */
/* -------------------------------------------------------------------------- */

export function toggleDensity(): void {
  const next = ui.density === 'comfy' ? 'compact' : 'comfy';
  ui.setDensity(next);
  announce(t(next === 'compact' ? 'toast.density.compact' : 'toast.density.comfy'));
}

export function togglePanel(): void {
  ui.panelOpen = !ui.panelOpen;
}

export function setSection(id: typeof ui.activeSection): void {
  if (ui.activeSection !== id) ui.activeSection = id;
}

/* -------------------------------------------------------------------------- */
/* Drawer (off-canvas rail below 1024)                                         */
/* -------------------------------------------------------------------------- */

export function openDrawer(): void {
  if (ui.drawerOpen) return;
  ui.menuOpen = false;
  setInert(INERT_FOR_MENU, false);
  ui.drawerOpen = true;
  lockScroll();
  setInert(INERT_FOR_DRAWER, true);
}

export function closeDrawer(): void {
  if (!ui.drawerOpen) return;
  ui.drawerOpen = false;
  unlockScroll();
  setInert(INERT_FOR_DRAWER, false);
}

/* -------------------------------------------------------------------------- */
/* Quick menu                                                                  */
/* -------------------------------------------------------------------------- */

export function openMenu(): void {
  if (ui.menuOpen) return;
  ui.menuOpen = true;
  setInert(INERT_FOR_MENU, true);
}

export function closeMenu(): void {
  if (!ui.menuOpen) return;
  ui.menuOpen = false;
  setInert(INERT_FOR_MENU, false);
}

/* -------------------------------------------------------------------------- */
/* Clipboard                                                                   */
/* -------------------------------------------------------------------------- */

export async function copyPageLink(): Promise<boolean> {
  if (!isBrowser) return false;
  const url = window.location.href;
  const result = await copyText(url);
  if (result === 'copied') {
    announce(t('toast.copied'));
    return true;
  }
  promptCopy(url, t('panel.copyPrompt'));
  announce(t('toast.copyFailed'), { tone: 'alert', visual: true });
  return false;
}

/* -------------------------------------------------------------------------- */
/* Navigation                                                                  */
/* -------------------------------------------------------------------------- */

/** EnterButton / rail scroll button / menu item: scroll → focus → replay stagger. */
export function goToShowcase(): void {
  if (!isBrowser) return;
  const target = document.getElementById('signals') ?? document.getElementById('showcase');
  if (!target) {
    // Off the homepage (e.g. on an article page) the signal gallery lives on `/`.
    window.location.href = '/#signals';
    return;
  }

  const leadCard = target.querySelector<HTMLElement>('.signal-block--lead, .signal-block');
  target.scrollIntoView({ behavior: scrollBehavior(), block: 'start' });

  const delay = prefersReducedMotion() ? 0 : 320;
  window.setTimeout(() => {
    (leadCard ?? target).focus({ preventScroll: true });
    window.dispatchEvent(new CustomEvent('signals:replay'));
    window.history.replaceState(null, '', '#signals');
  }, delay);
}

export function goToTop(): void {
  if (!isBrowser) return;
  const root = document.getElementById('observe');
  if (root) root.scrollIntoView({ behavior: scrollBehavior(), block: 'start' });
  else window.scrollTo({ top: 0, behavior: scrollBehavior() });
}
