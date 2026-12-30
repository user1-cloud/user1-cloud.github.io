import type { TerrainArticle } from './signal/terrain';

/**
 * Whole-site page classes, defined by *background model placement + background
 * control logic* rather than by content:
 *
 *   home    — interactive telescope scene; wheel / drag / pointer drive the model.
 *   article — text-derived terrain; one shared reader interaction, many pages.
 *   panel   — every other subpage (records, archive, about, …): one fixed-stage
 *             panel layout with a per-page wireframe model, same ambient pointer
 *             yaw + morph logic.
 *   beacon  — full-viewport tilted top-down contour survey; wheel dollies /
 *             zooms around the cursor, drag pans, the right rail moves the
 *             camera to a beacon. Its wireframe pylons are the morph target;
 *             the contour map is a stage layer that unfolds from the centre.
 */
export type PageClass = 'home' | 'article' | 'panel' | 'beacon';

export type StagePageConfig =
  | { kind: 'home' }
  | { kind: 'record' }
  | { kind: 'archive' }
  | { kind: 'index' }
  | { kind: 'about' }
  | { kind: 'beacon' }
  | { kind: 'article'; article: TerrainArticle };

/** Panel pages (the `panel` class) each own a distinct wireframe model. */
export type PanelPageKind = 'record' | 'archive' | 'index' | 'about';
export type PanelModelKind = 'recorder' | 'cassette' | 'calabi' | 'theodolite';

export const PANEL_MODEL_OF: Record<PanelPageKind, PanelModelKind> = {
  record: 'recorder',
  archive: 'cassette',
  index: 'calabi',
  about: 'theodolite',
};

export function pageClassOf(config: StagePageConfig): PageClass {
  if (config.kind === 'home') return 'home';
  if (config.kind === 'article') return 'article';
  if (config.kind === 'beacon') return 'beacon';
  return 'panel';
}

/**
 * Serialize the target background scene for the persistent Stage island.
 * `<` is escaped so article text can never close the inline JSON script tag.
 */
export function serializeStageConfig(config: StagePageConfig): string {
  return JSON.stringify(config).replace(/</g, '\\u003c');
}