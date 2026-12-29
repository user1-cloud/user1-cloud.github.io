<script lang="ts">
  import {
    BRAND_ICON_PATHS,
    ICON_PATHS,
    type BrandIconName,
    type IconName,
    type StrokeIconName,
  } from './icons';

  interface Props {
    name: IconName;
    /** Rendered px size: 20 for rail/hero, 14 inside the panel header. */
    size?: number;
    stroke?: number;
  }

  let { name, size = 20, stroke = 1.5 }: Props = $props();

  const brand = $derived(name in BRAND_ICON_PATHS);
  const paths = $derived(
    brand ? BRAND_ICON_PATHS[name as BrandIconName] : ICON_PATHS[name as StrokeIconName],
  );
</script>

<svg
  class="icon"
  width={size}
  height={size}
  viewBox="0 0 24 24"
  fill={brand ? 'currentColor' : 'none'}
  stroke={brand ? 'none' : 'currentColor'}
  stroke-width={brand ? undefined : stroke}
  stroke-linecap={brand ? undefined : 'round'}
  stroke-linejoin={brand ? undefined : 'round'}
  aria-hidden="true"
  focusable="false"
>
  {#each paths as d (d)}
    <path {d} />
  {/each}
</svg>

<style>
  .icon {
    display: block;
    flex: none;
  }
</style>
