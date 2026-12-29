<script lang="ts">
  import { getSignalTerrain, type TerrainArticle } from '@/lib/signal/terrain';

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
    const result = getSignalTerrain(article, { width, height });
    el.width = result.width;
    el.height = result.height;
    const ctx = el.getContext('2d');
    if (!ctx) return;
    const image = new ImageData(new Uint8ClampedArray(result.pixels), result.width, result.height);
    ctx.putImageData(image, 0, 0);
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
