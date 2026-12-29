<script lang="ts">
  import { SITE_COORDS } from '@/content/demo';
  import { t, type MessageKey } from '@/i18n';
  import CounterRoll from './CounterRoll.svelte';
  import EnterButton from './EnterButton.svelte';

  const COORD_KEYS: Record<string, MessageKey> = {
    lat: 'hero.coords.lat',
    lon: 'hero.coords.lon',
    elev: 'hero.coords.elev',
  };
</script>

<div class="hero">
  <h1 class="hero__title" id="hero-title">
    <span class="hero__display-wrap">
      <span class="hero__display" lang="en">{t('hero.display')}</span>
    </span>
    <span class="hero__sub">{t('hero.subtitle')}</span>
  </h1>

  <ul class="hero__coords">
    {#each SITE_COORDS as coord, index (coord.id)}
      <li class="hero__coord" style="--i: {index}">
        <span class="hero__coord-label eyebrow">{t(COORD_KEYS[coord.id] ?? 'hero.coords.lat')}</span>
        <span class="hero__coord-value num"><CounterRoll value={coord.value} /></span>
      </li>
    {/each}
  </ul>

  <div class="hero__cta">
    <EnterButton label={t('hero.enter')} href="/articles/" />
  </div>
</div>

<style>
  .hero {
    position: relative;
    z-index: 1;
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    width: 100%;
    max-width: 1160px;
    padding: clamp(48px, 24vh, 250px) var(--main-pad) var(--space-10);
  }

  .hero__title {
    display: flex;
    flex-direction: column;
    font-size: inherit;
    font-weight: inherit;
  }

  .hero__display-wrap {
    display: block;
    overflow: hidden;
    max-width: 100%;
    /* room for the focus ring / italic-free CAPS overshoot */
    padding-right: 0.06em;
    margin-right: -0.06em;
  }

  .hero__display {
    display: block;
    max-width: 100%;
    font-family: var(--font-display);
    font-size: var(--fs-display);
    font-weight: 400;
    line-height: 0.86;
    letter-spacing: -0.035em;
    color: var(--color-ink);
    text-wrap: balance;
  }

  .hero__sub {
    display: block;
    margin-top: var(--space-3);
    font-family: var(--font-cjk);
    font-size: var(--fs-lead);
    font-weight: 700;
    line-height: 1.3;
    letter-spacing: 0.02em;
    color: var(--color-ink-2);
  }

  .hero__coords {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-3) var(--space-7);
    margin-top: var(--space-8);
  }

  .hero__coord {
    display: flex;
    align-items: baseline;
    gap: var(--space-2);
  }

  .hero__coord-label {
    color: var(--color-muted);
  }

  .hero__coord-value {
    font-size: var(--fs-label);
    font-weight: 600;
    color: var(--color-muted);
  }

  .hero__cta {
    margin-top: var(--space-6);
  }

  /* — first-screen timeline (ux C.1) — */
  :global(html.js:not(.anim-fallback)) .hero__display,
  :global(html.js:not(.anim-fallback)) .hero__sub,
  :global(html.js:not(.anim-fallback)) .hero__coord,
  :global(html.js:not(.anim-fallback)) .hero__cta {
    opacity: 0;
  }

  :global(html.js:not(.anim-fallback)) .hero__display {
    animation: word-rise 620ms var(--ease-out-expo) 220ms both;
  }

  :global(html.js:not(.anim-fallback)) .hero__sub {
    animation: fade-rise 520ms var(--ease-out-expo) 440ms both;
  }

  :global(html.js:not(.anim-fallback)) .hero__coord {
    animation: fade-rise 480ms var(--ease-out-expo) both;
    animation-delay: calc(560ms + var(--i, 0) * 60ms);
  }

  :global(html.js:not(.anim-fallback)) .hero__cta {
    animation: fade-rise 420ms var(--ease-out-expo) 640ms both;
  }

  @keyframes fade-rise {
    from {
      opacity: 0;
      transform: translate3d(0, 10px, 0);
    }
    to {
      opacity: 1;
      transform: translate3d(0, 0, 0);
    }
  }

  @keyframes word-rise {
    from {
      opacity: 0;
      transform: translate3d(0, 105%, 0);
    }
    to {
      opacity: 1;
      transform: translate3d(0, 0, 0);
    }
  }

  @media (max-width: 1023px) {
    .hero {
      padding: clamp(40px, 14vh, 150px) var(--main-pad) var(--space-8);
    }
  }

  @media (max-width: 639px) {
    .hero {
      padding: var(--space-9) var(--main-pad) var(--space-6);
    }

    .hero__coords {
      gap: var(--space-2) var(--space-5);
      margin-top: var(--space-6);
    }
  }
</style>
