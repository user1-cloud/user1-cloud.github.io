/**
 * ui.svelte.ts — the single shared rune store that every island reads from.
 *
 * Islands are separate bundles, so mutations are ALSO broadcast as a document
 * event: if Vite ever duplicates this module chunk, the other copy still picks
 * the change up (decisions §5 fallback). Broadcasts are idempotent.
 *
 * The active locale is NOT stored here: it is decided by the route (`/` vs
 * `/en/...`), rendered into `<html lang>` at build time and passed to islands
 * as a `locale` prop.
 *
 * SSR: every field starts at its "paper" default so the server markup and the
 * first client render match; `hydrateUi()` syncs from the DOM in onMount.
 */

import { isBrowser, readStorage, writeStorage } from '@/lib/platform';

export type Theme = 'paper' | 'void';
export type Density = 'comfy' | 'compact';
export type SectionId = 'observe' | 'archive' | 'about' | 'contact';

export interface LiveMessage {
  id: number;
  text: string;
  tone: 'status' | 'alert';
}

export interface ToastMessage {
  id: number;
  text: string;
}

const INSTANCE = Symbol('observatory-ui');
const SYNC_EVENT = 'observatory:state';

const KEYS = {
  theme: 'observatory:theme',
  density: 'observatory:density',
} as const;

type SyncedKey = keyof typeof KEYS;

interface SyncDetail {
  origin: symbol;
  key: SyncedKey;
  value: string;
}

let manualTheme = false;

let sequence = 0;
const nextId = () => (sequence += 1);

class UiStore {
  /** `paper` | `void` — mirrors <html data-theme> */
  theme = $state<Theme>('paper');
  /** Section currently crossing the scroll focal band (scroll-spy is in SideRail). */
  activeSection = $state<SectionId>('observe');
  /** ShowcasePanel body open state (memory only, default open). */
  panelOpen = $state(true);
  /** ShowcasePanel density, persisted. */
  density = $state<Density>('comfy');
  /** Off-canvas drawer (<1024). */
  drawerOpen = $state(false);
  /** TopBar quick menu. */
  menuOpen = $state(false);
  /** Polite live message (screen readers only). */
  live = $state<LiveMessage | null>(null);
  /** Visual toast — aria-hidden so it is never announced twice. */
  toast = $state<ToastMessage | null>(null);
  /** True once `hydrateUi()` has synced from the DOM. */
  hydrated = $state(false);

  setTheme(theme: Theme, broadcast = true): void {
    if (this.theme === theme) return;
    manualTheme = true;
    this.theme = theme;
    if (isBrowser) document.documentElement.dataset.theme = theme;
    writeStorage(KEYS.theme, theme);
    if (broadcast) publish({ origin: INSTANCE, key: 'theme', value: theme });
  }

  /** Follow the OS colour scheme without persisting — used only while the
      visitor has never made a manual choice. */
  followSystemTheme(theme: Theme): void {
    if (this.theme === theme) return;
    this.theme = theme;
    if (isBrowser) document.documentElement.dataset.theme = theme;
  }

  setDensity(density: Density, broadcast = true): void {
    if (this.density === density) return;
    this.density = density;
    writeStorage(KEYS.density, density);
    if (broadcast) publish({ origin: INSTANCE, key: 'density', value: density });
  }
}

function publish(detail: SyncDetail): void {
  if (!isBrowser) return;
  document.dispatchEvent(new CustomEvent<SyncDetail>(SYNC_EVENT, { detail }));
}

export const ui = new UiStore();

function receive(event: Event): void {
  const detail = (event as CustomEvent<SyncDetail>).detail;
  if (!detail || detail.origin === INSTANCE) return;
  if (detail.key === 'theme' && (detail.value === 'paper' || detail.value === 'void')) {
    ui.setTheme(detail.value, false);
  } else if (detail.key === 'density' && (detail.value === 'comfy' || detail.value === 'compact')) {
    ui.setDensity(detail.value, false);
  }
}

if (isBrowser) document.addEventListener(SYNC_EVENT, receive);

/** Sync the store from the DOM once, on the client. Idempotent. */
export function hydrateUi(): void {
  if (!isBrowser || ui.hydrated) return;
  const root = document.documentElement;
  const theme: Theme = root.dataset.theme === 'void' ? 'void' : 'paper';
  const density = readStorage(KEYS.density);
  ui.theme = theme;
  if (density === 'compact' || density === 'comfy') ui.density = density;
  ui.hydrated = true;
  // Lets the inline bootstrap skip entrance choreography if hydration never happens.
  root.dataset.islands = 'ready';
}

/** Live-follow OS light/dark changes while no manual choice is stored. */
function watchSystemTheme(): void {
  if (typeof window.matchMedia !== 'function') return;
  let query: MediaQueryList;
  try {
    query = window.matchMedia('(prefers-color-scheme: dark)');
  } catch {
    return;
  }
  query.addEventListener('change', (event) => {
    // A manual toggle (this tab or another) pins the theme.
    if (manualTheme || readStorage(KEYS.theme) !== null) return;
    ui.followSystemTheme(event.matches ? 'void' : 'paper');
  });
}

if (isBrowser) watchSystemTheme();

export { nextId };
