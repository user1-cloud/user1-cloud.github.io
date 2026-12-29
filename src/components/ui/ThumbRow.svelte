<script lang="ts">
  import MosaicThumb from './MosaicThumb.svelte';
  import type { ThumbItem } from './types';

  interface Props {
    items: ThumbItem[];
    /** `even5` = five equal columns, `1121` = 1:1:2:1 (the reference grid). */
    pattern?: 'even5' | '1121';
    /** Shared destination; when omitted the row is purely decorative. */
    href?: string;
    /** Accessible name for the horizontal scroll strip (localised). */
    stripLabel?: string;
    /** Stagger offset so panel-level reveals keep counting across rows. */
    base?: number;
    class?: string;
  }

  let {
    items,
    pattern = 'even5',
    href,
    stripLabel,
    base = 0,
    class: className = '',
  }: Props = $props();

  const decorative = $derived(!href);
</script>

<div
  class="row row--{pattern} {className}"
  role={decorative ? undefined : 'list'}
  aria-hidden={decorative ? 'true' : undefined}
  aria-label={!decorative ? stripLabel : undefined}
>
  {#each items as item, index (item.id)}
    <div class="row__cell" role={decorative ? undefined : 'listitem'} style="--i: {base + index}">
      <MosaicThumb
        seed={item.seed}
        src={item.src}
        {href}
        label={decorative ? undefined : item.title}
      />
    </div>
  {/each}
</div>

<style>
  .row {
    display: grid;
    gap: var(--gap-thumb);
    min-width: 0;
    height: 100%;
  }

  .row--even5 {
    grid-template-columns: repeat(5, minmax(0, 1fr));
  }

  .row--1121 {
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) minmax(0, 2fr) minmax(0, 1fr);
  }

  .row__cell {
    min-width: 0;
    min-height: 0;
    height: 100%;
  }

  /* Below 640 the five-up strip scrolls sideways with snap instead of shrinking */
  @media (max-width: 639px) {
    .row--even5 {
      grid-auto-flow: column;
      grid-template-columns: none;
      grid-auto-columns: 76px;
      overflow-x: auto;
      scroll-snap-type: x proximity;
      overscroll-behavior-x: contain;
      padding-bottom: 2px;
      scrollbar-width: thin;
    }

    .row--even5 .row__cell {
      scroll-snap-align: start;
    }
  }
</style>
