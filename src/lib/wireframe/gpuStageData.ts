/**
 * Shared descriptors for the WebGL2 vertex-shader morph path.
 *
 * The stage simulation keeps all pairing / timing / camera decisions on the
 * CPU, but the heavy per-vertex work (model pose → morph → camera projection)
 * is evaluated inside the WebGL2 vertex shader from a compact slot texture.
 * Each renderer model provides its raw local-space vertices plus the small
 * per-part metadata needed by the GPU pose functions.
 */

export const GPU_KIND = {
  telescope: 0,
  terrain: 1,
  /** Beacon pylons and frozen snapshot vertices are already in world space. */
  identity: 2,
  recorder: 3,
  cassette: 4,
  calabi: 5,
  theodolite: 6,
} as const;

export interface GpuModelData {
  /** One of the GPU_KIND values above. */
  kind: number;
  /** Vertex count, equal to positions.length / 3. */
  count: number;
  /** Local-space positions (for calabi this is the static 3D projection). */
  positions: Float32Array;
  /** Per-vertex part id (foundation / yoke / dish, etc.); null => part 0. */
  parts: Float32Array | null;
  /** Calabi–Yau slice coordinates (count * 4); null for other models. */
  slice: Float32Array | null;
  /**
   * Small constant set forwarded to the pose uniforms:
   *   telescope   [pivotHeight]
   *   recorder    [reelX, reelY, reelMountZ]
   *   theodolite  [alidadeY, pivotY]
   */
  consts: readonly number[];
}