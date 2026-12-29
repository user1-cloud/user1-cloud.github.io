<script lang="ts">
  import MosaicThumb from './MosaicThumb.svelte';
  import type { LinkRowData } from './types';

  interface Props {
    row: LinkRowData;
    class?: string;
  }

  let { row, class: className = '' }: Props = $props();
</script>

<a class="link-row {className}" href={row.href}>
  <span class="link-row__head">
    <span class="link-row__label lbl">{row.label}</span>
    <span class="link-row__chev" aria-hidden="true">›</span>
  </span>
  <span class="link-row__rule" aria-hidden="true"></span>
  <span class="link-row__thumbs">
    {#each row.thumbs as thumb, index (thumb.id)}
      <span class="link-row__thumb" style="--i: {index}">
        <MosaicThumb seed={thumb.seed} src={thumb.src} />
      </span>
    {/each}
  </span>
</a>

<style>
  .link-row {
    display: grid;
    row-gap: var(--gap-thumb);
    min-width: 0;
    border-radius: var(--radius-xs);
  }

  .link-row__head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    height: 22px;
  }

  .link-row__label {
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
    color: var(--color-muted);
    transition: color var(--dur-quick) var(--ease-out-quart);
  }

  .link-row__chev {
    flex: none;
    font-size: 14px;
    line-height: 1;
    color: var(--color-muted);
    transition-property: transform, color;
    transition-duration: var(--dur-quick);
    transition-timing-function: var(--ease-out-quart);
  }

  /* M10 · underline-trace: a hairline that draws in from the left */
  .link-row__rule {
    position: relative;
    display: block;
    height: 1px;
    background-color: var(--color-line);
  }

  .link-row__rule::after {
    content: '';
    position: absolute;
    inset: 0;
    background-color: var(--color-ink);
    transform: scaleX(0);
    transform-origin: left center;
    transition: transform 160ms var(--ease-in-quart);
  }

  .link-row__thumbs {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    gap: var(--gap-thumb);
    height: 32px;
  }

  .link-row__thumb {
    display: block;
    min-width: 0;
    min-height: 0;
  }

  .link-row__thumb :global(.thumb) {
    border-radius: var(--radius-xs);
  }

  @media (hover: hover) and (pointer: fine) {
    .link-row:hover {
      cursor: pointer;
    }

    .link-row:hover .link-row__label,
    .link-row:focus-visible .link-row__label {
      color: var(--color-ink);
    }

    .link-row:hover .link-row__chev,
    .link-row:focus-visible .link-row__chev {
      color: var(--color-klein-600);
      transform: translateX(2px);
    }

    .link-row:hover .link-row__rule::after,
    .link-row:focus-visible .link-row__rule::after {
      transform: scaleX(1);
      transition: transform 220ms var(--ease-out-quart);
    }

    .link-row:hover .link-row__thumb :global(.thumb__surface),
    .link-row:hover .link-row__thumb :global(.thumb__img),
    .link-row:focus-visible .link-row__thumb :global(.thumb__surface),
    .link-row:focus-visible .link-row__thumb :global(.thumb__img) {
      transform: scale(1.04);
      transition-duration: 380ms;
      transition-timing-function: var(--ease-out-expo);
    }

    .link-row:hover .link-row__thumb :global(.thumb::after),
    .link-row:focus-visible .link-row__thumb :global(.thumb::after) {
      clip-path: inset(0);
      transition-duration: 380ms;
      transition-timing-function: var(--ease-out-expo);
    }

    .link-row:hover .link-row__thumb:nth-child(2) :global(.thumb::after),
    .link-row:focus-visible .link-row__thumb:nth-child(2) :global(.thumb::after) {
      transition-delay: 60ms;
    }
  }

  .link-row:focus-visible {
    outline: 2px solid var(--color-focus);
    outline-offset: 2px;
  }

  .link-row:active .link-row__chev {
    transform: translateX(0);
  }

  @media (prefers-reduced-motion: reduce) {
    .link-row__chev,
    .link-row__label {
      transition-duration: 120ms;
    }

    .link-row:hover .link-row__chev,
    .link-row:focus-visible .link-row__chev {
      transform: none;
    }
  }
</style>
