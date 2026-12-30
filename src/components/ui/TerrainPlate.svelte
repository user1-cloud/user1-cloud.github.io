<script lang="ts">
  import { requestSignalTerrain } from '@/lib/signal/terrainClient';
  import type { TerrainArticle } from '@/lib/signal/terrain';

  interface Props {
    /** Everything the terrain algorithm reads: id, title, tags, excerpt, sections. */
    article: TerrainArticle;
    /** Bitmap resolution (kept small — the terrain generator is CPU work). */
    width?: number;
    height?: number;
    class?: string;
  }

  let { article, width = 220, height = 280, class: className = '' }: Props = $props();

  let canvas = $state<HTMLCanvasElement | null>(null);

  $effect(() => {
    const el = canvas;
    if (!el) return;
    let cancelled = false;
    // Synthesis runs in a Worker (sync fallback) so mounting a list of plates
    // never blocks the page swap / morph on the main thread. When the bitmap
    // lands we announce it (bubbling) so the list page can report
    // `observatory:content-ready` to the boot gate (G6) and leave the loader
    // only after the visible plates are actually painted.
    const announce = () => {
      if (cancelled) return;
      el.dispatchEvent(new CustomEvent('plate-ready', { bubbles: true }));
    };
    void requestSignalTerrain(article, { width, height }).then(
      (result) => {
        if (cancelled) return;
        el.width = result.width;
        el.height = result.height;
        const ctx = el.getContext('2d');
        if (ctx) {
          const image = new ImageData(new Uint8ClampedArray(result.pixels), result.width, result.height);
          ctx.putImageData(image, 0, 0);
        }
        announce();
      },
      () => announce(),
    );
    return () => {
      cancelled = true;
    };
  });
</script>

<canvas
  bind:this={canvas}
  class={['terrain-plate', className]}
  width={width}
  height={height}
  aria-hidden="true"
></canvas>

<style>
  .terrain-plate {
    display: block;
    width: 100%;
    height: auto;
    border-radius: var(--radius-md);
    background-color: var(--color-panel-3);
  }
</style>
