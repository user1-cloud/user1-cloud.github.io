<script lang="ts">
  import MosaicThumb from './MosaicThumb.svelte';
  import type { PostCardData } from './types';

  interface Props {
    post: PostCardData;
    /** Stagger offset for the M5 rise. */
    base?: number;
    class?: string;
  }

  let { post, base = 0, class: className = '' }: Props = $props();
</script>

<a
  class="card card--{post.variant} {className}"
  href={post.href}
  aria-label="{post.title} · {post.eyebrow}"
>
  <span class="card__group">
    {#each post.thumbs as thumb, index (thumb.id)}
      <span class="card__thumb" style="--i: {base + index}">
        <MosaicThumb seed={thumb.seed} src={thumb.src} />
      </span>
    {/each}
  </span>
  <span class="card__info">
    <span class="card__eyebrow eyebrow">{post.eyebrow}</span>
    <span class="card__title">{post.title}</span>
  </span>
</a>

<style>
  .card {
    display: grid;
    row-gap: 8px;
    align-content: start;
    min-width: 0;
    border-radius: var(--radius-md);
    transition: transform 260ms var(--ease-out-quart);
  }

  .card__group {
    display: grid;
    gap: var(--gap-thumb);
    min-width: 0;
    transition: transform 260ms var(--ease-out-quart);
  }

  .card--wide .card__group {
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) minmax(0, 1.3fr);
    grid-template-rows: calc(52px * var(--m, 1)) calc(46px * var(--m, 1));
  }

  .card--wide .card__thumb:nth-child(4) {
    grid-column: 1 / -1;
  }

  .card--tall .card__group {
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    height: calc(104px * var(--m, 1));
  }

  .card__thumb {
    display: block;
    min-width: 0;
    min-height: 0;
  }

  .card__info {
    display: flex;
    flex-direction: column;
    justify-content: center;
    gap: 3px;
    height: calc(42px * var(--m, 1));
    padding: 0 12px;
    border-radius: var(--radius-md);
    background-color: var(--color-panel);
    transition-property: transform, background-color, box-shadow;
    transition-duration: 260ms;
    transition-timing-function: var(--ease-out-quart);
  }

  .card__eyebrow {
    display: block;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
    transition: color var(--dur-quick) var(--ease-out-quart);
  }

  .card__title {
    display: block;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
    font-size: var(--fs-sm);
    font-weight: 700;
    line-height: 1.2;
    letter-spacing: 0.01em;
    color: var(--color-ink-2);
  }

  /* M11 · elevation-bloom + M8 · wipe on the inner tiles */
  @media (hover: hover) and (pointer: fine) {
    .card:hover {
      cursor: pointer;
    }

    /* Lift the card's contents instead of the link itself: the link is what
       the locator box outlines, so its rect stays put while the visuals lift,
       and the hover hit area can't slide out from under the pointer. */
    .card:hover .card__group,
    .card:hover .card__info {
      transform: translateY(-2px);
    }

    .card:hover .card__info,
    .card:focus-visible .card__info {
      background-color: color-mix(in oklab, var(--color-klein-tint) 55%, var(--color-panel));
      box-shadow: var(--shadow-raise);
    }

    .card:hover .card__eyebrow,
    .card:focus-visible .card__eyebrow {
      color: var(--color-klein-600);
    }

    .card:hover :global(.thumb__surface),
    .card:hover :global(.thumb__img),
    .card:focus-visible :global(.thumb__surface),
    .card:focus-visible :global(.thumb__img) {
      transform: scale(1.04);
      transition-duration: 380ms;
      transition-timing-function: var(--ease-out-expo);
    }

    .card:hover :global(.thumb::after),
    .card:focus-visible :global(.thumb::after) {
      clip-path: inset(0);
      transition-duration: 380ms;
      transition-timing-function: var(--ease-out-expo);
    }
  }

  .card:focus-visible {
    outline: 2px solid var(--color-focus);
    outline-offset: 2px;
  }

  .card:active {
    transform: translateY(0) scale(0.995);
    transition-duration: var(--dur-press);
  }

  @media (prefers-reduced-motion: reduce) {
    .card,
    .card__info {
      transition-duration: 120ms;
    }

    .card:hover .card__group,
    .card:hover .card__info {
      transform: none;
    }

    .card:hover :global(.thumb__surface),
    .card:hover :global(.thumb__img),
    .card:focus-visible :global(.thumb__surface),
    .card:focus-visible :global(.thumb__img) {
      transform: none;
    }
  }
</style>
