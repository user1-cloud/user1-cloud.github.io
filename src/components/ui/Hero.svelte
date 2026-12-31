<script lang="ts">
  import { translate, type Locale } from '@/i18n';
  import { localePath } from '@/i18n/paths';
  import EnterButton from './EnterButton.svelte';

  let { locale = 'zh' }: { locale?: Locale } = $props();
</script>

<div class="hero">
  <h1 class="hero__title" id="hero-title">
    <span class="hero__display-wrap">
      <span class="hero__display" lang="en">{translate(locale, 'hero.display')}</span>
    </span>
    <span class="hero__sub">{translate(locale, 'hero.subtitle')}</span>
  </h1>

  <div class="hero__cta">
    <EnterButton label={translate(locale, 'hero.enter')} href={localePath(locale, '/articles/')} />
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

  .hero__cta {
    margin-top: var(--space-7);
  }

  /* — first-screen timeline (ux C.1) — */
  :global(html.js:not(.anim-fallback)) .hero__display,
  :global(html.js:not(.anim-fallback)) .hero__sub,
  :global(html.js:not(.anim-fallback)) .hero__cta {
    opacity: 0;
  }

  :global(html.js:not(.anim-fallback)) .hero__display {
    animation: word-rise 620ms var(--ease-out-expo) 220ms both;
  }

  :global(html.js:not(.anim-fallback)) .hero__sub {
    animation: fade-rise 520ms var(--ease-out-expo) 440ms both;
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
  }
</style>
