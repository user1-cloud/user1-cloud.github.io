<script lang="ts">
  import { reveal } from '@/lib/attachments';

  interface Props {
    /** Deterministic seed — same seed, same tonal placeholder, on server and client. */
    seed: number;
    /** Real artwork for this slot. Omit it and only the neutral placeholder is shown. */
    src?: string;
    /** With `href` the tile becomes a link; without it the tile is decorative. */
    href?: string;
    /** Accessible name for the link (real title, never "thumbnail"). */
    label?: string;
    selected?: boolean;
    disabled?: boolean;
    class?: string;
  }

  let {
    seed,
    src,
    href,
    label,
    selected = false,
    disabled = false,
    class: className = '',
  }: Props = $props();

  const attachReveal = reveal();

  /** Integer hash → 0..1. Deterministic, so SSR and hydration agree on the tone. */
  function hash01(value: number): number {
    let x = Math.imul((value | 0) ^ 0x9e3779b9, 0x85ebca6b);
    x ^= x >>> 13;
    x = Math.imul(x, 0xc2b2ae35);
    x ^= x >>> 16;
    return (x >>> 0) / 4294967296;
  }

  /** A neutral tonal placeholder derived from the seed — no artwork is drawn. */
  const tone = $derived.by(() => {
    const at = (k: number) => hash01(seed * 31 + k * 977);
    return {
      angle: Math.round(112 + at(1) * 74),
      deep: (18 + at(2) * 44).toFixed(1),
      gx: Math.round(14 + at(3) * 72),
      gy: Math.round(12 + at(4) * 76),
      glow: (14 + at(5) * 26).toFixed(1),
    };
  });

  const toneStyle = $derived(
    `--t-ang: ${tone.angle}deg; --t-deep: ${tone.deep}%; --t-gx: ${tone.gx}%; --t-gy: ${tone.gy}%; --t-glow: ${tone.glow}%;`,
  );
</script>

{#snippet surface()}
  <span class="thumb__surface" style={toneStyle} aria-hidden="true"></span>
  {#if src}
    <img class="thumb__img" {src} alt="" loading="lazy" decoding="async" />
  {/if}
{/snippet}

{#if href}
  <a
    class={['thumb', className, selected && 'thumb--selected', disabled && 'thumb--disabled']}
    href={disabled ? undefined : href}
    aria-label={label}
    aria-disabled={disabled ? 'true' : undefined}
    tabindex={disabled ? -1 : undefined}
    {@attach attachReveal}
  >
    {@render surface()}
  </a>
{:else}
  <span
    class={[
      'thumb',
      'thumb--static',
      className,
      selected && 'thumb--selected',
      disabled && 'thumb--disabled',
    ]}
    aria-hidden="true"
    {@attach attachReveal}
  >
    {@render surface()}
  </span>
{/if}

<style>
  .thumb {
    position: relative;
    display: block;
    width: 100%;
    height: 100%;
    overflow: hidden;
    border-radius: var(--radius-sm);
    background-color: var(--color-panel-3);
    isolation: isolate;
  }

  /* The placeholder is a plain tonal surface: two grey stops + a soft light pool. */
  .thumb__surface {
    position: absolute;
    inset: 0;
    background-color: var(--color-panel-3);
    background-image:
      radial-gradient(
        110% 120% at var(--t-gx, 50%) var(--t-gy, 40%),
        color-mix(in oklab, var(--color-specular) var(--t-glow, 20%), transparent),
        transparent 64%
      ),
      linear-gradient(
        var(--t-ang, 140deg),
        color-mix(in oklab, var(--color-paper) 35%, var(--color-panel-3)) 0%,
        color-mix(in oklab, var(--color-ink) var(--t-deep, 30%), var(--color-panel-3)) 100%
      );
    transition: transform 320ms var(--ease-out-expo);
  }

  .thumb__img {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: cover;
    transition: transform 320ms var(--ease-out-expo);
  }

  /* M8 · mask-wipe: a light wash wipes in from the left on hover / focus */
  .thumb::after {
    content: '';
    position: absolute;
    inset: 0;
    z-index: 1;
    pointer-events: none;
    background-image: linear-gradient(
      100deg,
      color-mix(in oklab, var(--color-specular) 26%, transparent),
      transparent 62%
    );
    clip-path: inset(0 100% 0 0);
    transition: clip-path 280ms var(--ease-in-quart);
  }

  /* M5 · stagger-rise — the tile lifts in the first time it enters the viewport */
  :global(html.js:not(.anim-fallback)) .thumb {
    opacity: 0;
  }

  :global(html.js:not(.anim-fallback)) .thumb.is-in {
    animation: thumb-rise 520ms var(--ease-out-expo) both;
    animation-delay: calc(var(--i, 0) * 45ms + 40ms);
  }

  @keyframes thumb-rise {
    from {
      opacity: 0;
      transform: translate3d(0, 10px, 0);
    }
    to {
      opacity: 1;
      transform: translate3d(0, 0, 0);
    }
  }

  .thumb--selected {
    outline: 1px solid var(--color-klein-500);
    outline-offset: -1px;
    box-shadow: inset 0 0 24px var(--color-klein-glow);
  }

  .thumb--disabled {
    opacity: 0.45;
    pointer-events: none;
  }

  @media (hover: hover) and (pointer: fine) {
    a.thumb:hover .thumb__surface,
    a.thumb:focus-visible .thumb__surface,
    a.thumb:hover .thumb__img,
    a.thumb:focus-visible .thumb__img {
      transform: scale(1.04);
      transition: transform 380ms var(--ease-out-expo);
    }

    a.thumb:hover::after,
    a.thumb:focus-visible::after {
      clip-path: inset(0);
      transition: clip-path 380ms var(--ease-out-expo);
    }

    a.thumb:hover {
      cursor: pointer;
    }
  }

  a.thumb:focus-visible {
    outline: 2px solid var(--color-focus);
    outline-offset: 2px;
    border-radius: var(--radius-sm);
  }

  a.thumb:active .thumb__surface,
  a.thumb:active .thumb__img {
    transform: scale(0.985);
    transition-duration: var(--dur-press);
  }

  @media (prefers-reduced-motion: reduce) {
    .thumb__surface,
    .thumb__img,
    .thumb::after {
      transition: none;
    }

    a.thumb:hover .thumb__surface,
    a.thumb:focus-visible .thumb__surface,
    a.thumb:hover .thumb__img,
    a.thumb:focus-visible .thumb__img,
    a.thumb:active .thumb__surface,
    a.thumb:active .thumb__img {
      transform: none;
    }
  }
</style>
