/**
 * types.ts — exported prop contracts for the UI kit.
 * Components import these so `svelte-check` and consumers share one shape.
 */

import type { IconName } from './icons';

export type ToolVariant = 'rail' | 'outline' | 'pill';

export interface ToolButtonProps {
  /** Accessible name — always localised, never a fallback like "button". */
  label: string;
  icon?: IconName;
  /** Short visible text (used by the language pill: `EN` / `中`). */
  text?: string;
  variant?: ToolVariant;
  /** Toggle state → `aria-pressed`, or `role="switch"` + `aria-checked` when `asSwitch`. */
  pressed?: boolean;
  asSwitch?: boolean;
  expanded?: boolean;
  controls?: string;
  haspopup?: 'dialog' | 'menu' | 'listbox' | 'tree' | 'grid';
  current?: boolean;
  disabled?: boolean;
  /** When present the control renders as a link instead of a button. */
  href?: string;
  target?: string;
  rel?: string;
  hreflang?: string;
  onclick?: (event: MouseEvent) => void;
  class?: string;
}

export interface ThumbItem {
  id: string;
  /** Deterministic seed for the neutral placeholder tone. */
  seed: number;
  /** Real title — used for the accessible name when the tile is a link. */
  title: string;
  /** Optional real artwork — when omitted the tile shows its placeholder only. */
  src?: string;
}

export interface PostCardData {
  id: string;
  variant: 'wide' | 'tall';
  eyebrow: string;
  title: string;
  href: string;
  thumbs: ThumbItem[];
}

export interface LinkRowData {
  id: string;
  label: string;
  href: string;
  thumbs: ThumbItem[];
}
