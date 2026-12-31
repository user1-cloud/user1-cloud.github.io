<script lang="ts">
  let { locale = 'zh' }: { locale?: Locale } = $props();
  import { onMount } from 'svelte';
  import { getPanelCopy } from '@/content/demo';
  import { translate, type Locale } from '@/i18n';
  import { refraction, reveal, tilt } from '@/lib/attachments';
  import { copyPageLink, toggleDensity, togglePanel } from '@/state/actions';
  import { hydrateUi, ui } from '@/state/ui.svelte';
  import LinkRow from './LinkRow.svelte';
  import PanelHeader from './PanelHeader.svelte';
  import PostCard from './PostCard.svelte';
  import ThumbRow from './ThumbRow.svelte';

  const attachReveal = reveal();
  const attachTilt = tilt({ max: 3.5 });
  const attachRefraction = refraction();

  const panelCopy = $derived(getPanelCopy(locale));

  let root = $state<HTMLElement | null>(null);
  let copied = $state(false);
  let copyTimer = 0;

  async function handleCopy(): Promise<void> {
    const ok = await copyPageLink();
    if (!ok) return;
    copied = true;
    window.clearTimeout(copyTimer);
    copyTimer = window.setTimeout(() => {
      copied = false;
    }, 1600);
  }

  /** Replay the staggered entrance (EnterButton / menu "jump to showcase"). */
  function replay(): void {
    if (!root || typeof root.getAnimations !== 'function') return;
    root.querySelectorAll<HTMLElement>('.thumb, .thumb__path').forEach((node) => {
      node.getAnimations().forEach((animation) => {
        animation.cancel();
        animation.play();
      });
    });
  }

  onMount(() => {
    hydrateUi();
    window.addEventListener('showcase:replay', replay);
    return () => {
      window.removeEventListener('showcase:replay', replay);
      window.clearTimeout(copyTimer);
    };
  });
</script>

<section
  class="panel"
  id="showcase"
  tabindex="-1"
  aria-labelledby="showcase-title"
  data-density={ui.density}
  bind:this={root}
  {@attach attachReveal}
>
  <div
    class="panel__inner"
    data-glass="surface"
    data-theme-fade
    data-tilt="idle"
    {@attach attachTilt}
    {@attach attachRefraction}
  >
    <PanelHeader
      title={translate(locale, 'panel.title')}
      open={ui.panelOpen}
      compact={ui.density === 'compact'}
      {copied}
      labels={{
        copy: translate(locale, 'panel.copy'),
        copyDone: translate(locale, 'panel.copyDone'),
        density: translate(locale, 'panel.density'),
      }}
      onToggle={togglePanel}
      onCopy={handleCopy}
      onDensity={toggleDensity}
    />

    <div class="panel__body" id="showcase-body" data-open={ui.panelOpen} inert={!ui.panelOpen}>
      <div class="panel__body-inner">
        <div class="panel__cards">
          {#if panelCopy.cards[0]}
            <PostCard post={panelCopy.cards[0]} base={0} />
          {/if}
          {#if panelCopy.cards[1]}
            <PostCard post={panelCopy.cards[1]} base={4} />
          {/if}
        </div>

        <div class="panel__strip">
          <ThumbRow items={panelCopy.stripC} pattern="even5" href="#showcase" base={8} />
        </div>

        <div class="panel__strip">
          <ThumbRow items={panelCopy.stripD} pattern="1121" href="#showcase" base={13} />
        </div>

        <div class="panel__links">
          {#each panelCopy.links as row (row.id)}
            <LinkRow {row} />
          {/each}
        </div>
      </div>
    </div>
  </div>
</section>

<style>
  .panel {
    position: absolute;
    right: var(--space-7);
    bottom: var(--space-7);
    z-index: var(--z-panel);
    width: 364px;
    max-width: calc(100% - var(--space-7) * 2);
    perspective: 1200px;
    outline-offset: 4px;
  }

  /* 760–1180ms on the first-screen timeline */
  :global(html.js:not(.anim-fallback)) .panel {
    opacity: 0;
  }

  :global(html.js:not(.anim-fallback)) .panel:global(.is-in) {
    animation: panel-in var(--dur-slow) var(--ease-out-expo) both;
    animation-delay: 420ms;
  }

  @keyframes panel-in {
    from {
      opacity: 0;
      transform: translate3d(0, 24px, 0) scale(0.98);
    }
    to {
      opacity: 1;
      transform: translate3d(0, 0, 0) scale(1);
    }
  }

  .panel__inner {
    --m: 1;
    --panel-pad: var(--space-4);
    --panel-gap: var(--space-2);

    position: relative;
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    row-gap: var(--panel-gap);
    padding: var(--panel-pad);
    border-radius: var(--radius-xl);
    /* material: [data-glass='surface'] in styles/glass.css */
    overflow: hidden;
    overflow-anchor: none;
    transform-style: preserve-3d;
    transform: rotateX(var(--tilt-x, 0deg)) rotateY(var(--tilt-y, 0deg));
    transition: transform 180ms var(--ease-out-quart);
  }

  .panel__inner[data-tilt='idle'] {
    transition-duration: 420ms;
  }

  /* M4 · refraction light spot (single ::before, no extra blur node) */
  .panel__inner::before {
    content: '';
    position: absolute;
    inset: 0;
    z-index: 0;
    border-radius: inherit;
    pointer-events: none;
    opacity: 0;
    background-image: radial-gradient(
      240px circle at var(--mx, 50%) var(--my, 50%),
      color-mix(in oklab, var(--color-klein-400) 14%, var(--color-specular)),
      transparent 70%
    );
    transition: opacity var(--dur-quick) var(--ease-out-quart);
  }

  .panel__inner:global(.is-refracting)::before {
    opacity: 0.55;
  }

  .panel__inner > :global(*) {
    position: relative;
    z-index: 1;
  }

  .panel[data-density='compact'] .panel__inner {
    --m: 0.75;
    --panel-pad: 12px;
    --panel-gap: 6px;
  }

  /* Collapse: grid-template-rows 1fr → 0fr (one of the two allowed layout exceptions) */
  .panel__body {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: 1fr;
    transition: grid-template-rows var(--dur-base) var(--ease-out-quart);
  }

  .panel__body[data-open='false'] {
    grid-template-rows: 0fr;
  }

  .panel__body-inner {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    row-gap: var(--panel-gap);
    min-height: 0;
    padding: 3px;
    margin: -3px;
    overflow: hidden;
  }

  .panel__cards {
    display: grid;
    grid-template-columns: minmax(0, 54fr) minmax(0, 46fr);
    gap: 10px;
  }

  .panel__strip {
    height: calc(52px * var(--m));
  }

  .panel__strip :global(.row) {
    height: 100%;
  }

  .panel__links {
    position: relative;
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    column-gap: 22px;
  }

  /* two columns split by a hairline (E 区) */
  .panel__links::before {
    content: '';
    position: absolute;
    top: 4px;
    bottom: 4px;
    left: 50%;
    width: 1px;
    background-color: var(--color-line);
  }

  /* — below 1024 the panel leaves the overlay and joins the document flow — */
  @media (max-width: 1023px) {
    .panel {
      position: static;
      right: auto;
      bottom: auto;
      width: 100%;
      max-width: none;
      margin: 0 auto;
      perspective: none;
      padding: 0 var(--main-pad) var(--space-8);
    }

    .panel__cards {
      grid-template-columns: minmax(0, 1fr);
      row-gap: var(--panel-gap);
    }
  }

  @media (max-width: 639px) {
    .panel {
      padding: 0 var(--main-pad) var(--space-7);
    }

    .panel__links {
      grid-template-columns: minmax(0, 1fr);
      row-gap: var(--panel-gap);
    }

    .panel__links::before {
      display: none;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .panel__inner,
    .panel__body {
      transition-duration: 120ms;
    }
  }
</style>
