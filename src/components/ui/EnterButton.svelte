<script lang="ts">
  import { goToShowcase } from '@/state/actions';

  interface Props {
    label: string;
    href?: string;
    disabled?: boolean;
  }

  let { label, href = '/articles/', disabled = false }: Props = $props();

  function handleClick(event: MouseEvent): void {
    if (disabled) {
      event.preventDefault();
      return;
    }
    // Let modified clicks open the link normally (new tab / download).
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0)
      return;
    // Page destinations navigate normally; in-page anchors scroll to showcase.
    if (!href.startsWith('#')) return;
    event.preventDefault();
    goToShowcase();
  }
</script>

<a
  class="pill pill-btn"
  {href}
  aria-disabled={disabled ? 'true' : undefined}
  tabindex={disabled ? -1 : undefined}
  onclick={handleClick}
>
  <span class="pill__sheen" aria-hidden="true"></span>
  <span class="pill__label lbl">{label}</span>
</a>

<style>
  .pill {
    position: relative;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 144px;
    height: 48px;
    padding: 0 32px;
    /* material: .pill-btn in styles/shell.css */
    transform: translate3d(var(--mx, 0px), calc(var(--my, 0px) + var(--lift, 0px)), 0);
  }

  .pill__label {
    position: relative;
    z-index: 1;
  }

  :global(html[lang^='en']) .pill__label {
    letter-spacing: 0.18em;
  }

  .pill__sheen {
    position: absolute;
    inset: 0;
    z-index: 0;
    pointer-events: none;
    background-image: linear-gradient(
      104deg,
      transparent 24%,
      color-mix(in oklab, var(--color-specular) 72%, transparent) 48%,
      transparent 72%
    );
    transform: translateX(-130%);
  }

  /* one-shot sheen sweep on the first-screen timeline (560–760ms) */
  :global(html.js:not(.anim-fallback)) .pill__sheen {
    animation: pill-sheen 900ms var(--ease-out-quart) 520ms both;
  }

  @keyframes pill-sheen {
    from {
      transform: translateX(-130%);
    }
    to {
      transform: translateX(130%);
    }
  }

  @media (hover: hover) and (pointer: fine) {
    .pill:not([aria-disabled='true']):hover {
      --lift: -1px;
      border-color: color-mix(in oklab, var(--color-klein-500) 34%, transparent);
      box-shadow:
        var(--shadow-pill),
        0 6px 14px -8px color-mix(in oklab, var(--color-ink) 28%, transparent);
      cursor: pointer;
    }

    /* Hover sheen is owned by the shared .pill-btn::after layer in shell.css;
       keeping a second sliding gradient here doubled the paint work and
       caused a 160–240 ms frame when the pointer first crossed the button. */
  }

  .pill:not([aria-disabled='true']):active {
    --lift: 0.5px;
    background-image: linear-gradient(180deg, var(--color-panel-3) 0%, var(--color-panel-3) 100%);
    box-shadow: var(--shadow-raise);
    transform: translate3d(var(--mx, 0px), calc(var(--my, 0px) + var(--lift, 0px)), 0) scale(0.96);
    transition-duration: var(--dur-press);
  }

  .pill[aria-disabled='true'] {
    opacity: 0.45;
    cursor: not-allowed;
    pointer-events: none;
  }

  .pill:focus-visible {
    outline: 2px solid var(--color-focus);
    outline-offset: 3px;
  }

  @media (max-width: 639px) {
    .pill {
      height: 44px;
      min-width: 132px;
      padding: 0 24px;
    }
  }
</style>
