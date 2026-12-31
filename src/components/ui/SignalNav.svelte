<script lang="ts">
  import { onMount } from 'svelte';
  import { t, type MessageKey } from '@/i18n';
  import { hydrateUi, ui } from '@/state/ui.svelte';
  import { readHashId, scrollToHashTarget, writeHash } from '@/lib/hashNav';
  import { prefersReducedMotion } from '@/lib/motion';
  import Icon from './Icon.svelte';

  interface SignalNavItem {
    id: string;
    href: string;
    label: string;
    /** English label used when the active locale is `en`. */
    labelEn?: string;
    /** English anchor id used when the active locale is `en` (optional). */
    idEn?: string;
    /** English href used when the active locale is `en` (defaults to `#idEn`). */
    hrefEn?: string;
    date?: string;
    active?: boolean;
    /** Relative bar length, 0–1. */
    weight?: number;
  }

  interface Props {
    items: SignalNavItem[];
    /** Accessible name for the navigation landmark. */
    label?: string;
    /** Dictionary key for the accessible name (preferred over `label`). */
    labelKey?: MessageKey;
    /** Small caption above the bars. */
    caption?: string;
    /** Dictionary key for the caption. */
    captionKey?: MessageKey;
    /** `date` shows dates as the main line; `title` keeps article titles visible. */
    display?: 'date' | 'title';
    /** Highlight the item nearest the reading line as the document scrolls. */
    spy?: boolean;
    /** Optional selector for a nested scroll container (e.g. the article reader). */
    scroller?: string;
    /** Items select an in-page target via `observatory:select` instead of navigating. */
    selectable?: boolean;
  }

  let {
    items,
    label,
    labelKey,
    caption,
    captionKey = 'nav.caption',
    display = 'date',
    spy = false,
    scroller,
    selectable = false,
  }: Props = $props();

  interface NavConfig {
    items: SignalNavItem[];
    label?: string;
    labelKey?: MessageKey;
    caption?: string;
    captionKey?: MessageKey;
    display: 'date' | 'title';
    spy: boolean;
    scroller?: string;
    selectable: boolean;
  }

  const readProps = (): NavConfig => ({
    items,
    label,
    labelKey,
    caption,
    captionKey,
    display,
    spy,
    scroller,
    selectable,
  });

  const signatureOf = (c: NavConfig): string =>
    JSON.stringify({
      items: c.items.map((it) => [
        it.id,
        it.href,
        it.label,
        it.labelEn ?? '',
        it.idEn ?? '',
        it.hrefEn ?? '',
        it.date ?? '',
        it.active ? 1 : 0,
        it.weight ?? '',
      ]),
      label: c.label ?? '',
      labelKey: c.labelKey ?? '',
      caption: c.caption ?? '',
      captionKey: c.captionKey ?? '',
      display: c.display,
      spy: c.spy,
      scroller: c.scroller ?? '',
      selectable: c.selectable,
    });

  // Right rail is a persistent island: on soft navigations Astro keeps this
  // instance and updates its props in place. `cfg` is the content currently
  // shown; it is swapped only after the quick fade-out so every content change
  // reads as fade out -> fade in (never an instant text swap).
  let cfg = $state<NavConfig>({ items, label, labelKey, caption, captionKey, display, spy, scroller, selectable });
  const navItems = $derived(cfg.items);
  const navDisplay = $derived(cfg.display);
  const navSpy = $derived(cfg.spy);
  const navSelectable = $derived(cfg.selectable);
  const navScroller = $derived(cfg.scroller);
  const navLabel = $derived(cfg.labelKey ? t(cfg.labelKey) : (cfg.label ?? t('nav.dateLabel')));
  const navCaption = $derived(cfg.captionKey ? t(cfg.captionKey) : (cfg.caption ?? t('nav.caption')));
  const itemText = (item: SignalNavItem): string =>
    ui.locale === 'en' && item.labelEn ? item.labelEn : item.label;

  /** Items mapped to the active locale's anchors (bilingual pages with per-language heading ids). */
  const localizedItems = $derived.by(() => {
    if (ui.locale !== 'en') return navItems;
    return navItems.map((item) => {
      if (!item.idEn && !item.hrefEn) return item;
      const id = item.idEn ?? item.id;
      const href = item.hrefEn ?? (item.href.startsWith('#') ? `#${id}` : item.href);
      return { ...item, id, href };
    });
  });

  const OUT_MS = 90;
  const IN_MS = 180;

  let spyActive = $state<string | null>(null);
  let selectedId = $state<string | null>(null);
  /** Phones/tablets keep the right rail as a floating panel behind a toggle. */
  let mobileOpen = $state(false);
  let toggleEl = $state<HTMLButtonElement | null>(null);
  let navEl = $state<HTMLElement | null>(null);
  /** Persistent-component content change: quick fade out, swap, quick fade in. */
  let fadePhase = $state<'idle' | 'out' | 'in'>('idle');

  let hydrated = false;
  let lastSig = '';
  let fadeOutAt = 0;
  let swapTimer = 0;
  let phaseTimer = 0;
  let pendingConfig: NavConfig | null = null;

  const closeMobile = (restoreFocus = false) => {
    if (!mobileOpen) return;
    mobileOpen = false;
    if (restoreFocus) toggleEl?.focus();
  };
  let activeId = $derived(
    navSelectable
      ? selectedId
      : navSpy
        ? (spyActive ?? localizedItems[0]?.id ?? null)
        : (localizedItems.find((item) => item.active)?.id ?? null),
  );

  const clampWeight = (value: number | undefined): number =>
    Math.min(1, Math.max(0.24, value ?? 0.5));

  const clearFadeTimers = () => {
    window.clearTimeout(swapTimer);
    window.clearTimeout(phaseTimer);
    swapTimer = 0;
    phaseTimer = 0;
  };

  const beginFadeOut = () => {
    if (fadePhase === 'out') return;
    window.clearTimeout(phaseTimer);
    phaseTimer = 0;
    fadePhase = 'out';
    fadeOutAt = performance.now();
  };

  const fadeBackIn = () => {
    window.clearTimeout(phaseTimer);
    requestAnimationFrame(() => {
      fadePhase = 'in';
      phaseTimer = window.setTimeout(() => {
        if (fadePhase === 'in') fadePhase = 'idle';
      }, IN_MS + 40);
    });
  };

  const applyConfig = (next: NavConfig) => {
    cfg = next;
    mobileOpen = false;
    spyActive = null;
    if (next.selectable) {
      const initial = readHashId();
      const valid = initial && next.items.some((item) => item.id === initial);
      selectedId = valid ? initial : (next.items.find((item) => item.active)?.id ?? null);
    } else {
      selectedId = null;
    }
  };

  const swapContent = (next: NavConfig) => {
    pendingConfig = next;
    clearFadeTimers();
    if (prefersReducedMotion()) {
      applyConfig(next);
      pendingConfig = null;
      fadePhase = 'idle';
      return;
    }
    beginFadeOut();
    const wait = Math.max(0, OUT_MS - (performance.now() - fadeOutAt));
    swapTimer = window.setTimeout(() => {
      swapTimer = 0;
      pendingConfig = null;
      applyConfig(next);
      fadeBackIn();
    }, wait);
  };

  // Props changed after mount (persisted across a soft navigation): animate the
  // content change instead of swapping text instantly.
  $effect(() => {
    const next = readProps();
    const sig = signatureOf(next);
    if (!hydrated) {
      hydrated = true;
      lastSig = sig;
      return;
    }
    if (sig === lastSig) return;
    lastSig = sig;
    swapContent(next);
  });

  const handleItemClick = (event: MouseEvent, item: SignalNavItem) => {
    closeMobile();
    // Modified clicks keep native anchor behaviour (open in new tab, etc.).
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
      return;
    }

    if (navSelectable) {
      event.preventDefault();
      event.stopPropagation();
      window.dispatchEvent(new CustomEvent('observatory:select', { detail: { id: item.id } }));
      writeHash(item.id);
      return;
    }

    if (!item.href.startsWith('#')) return;
    // Article reader intercepts its own rail clicks (nested Lenis + hash sync).
    if (document.querySelector('[data-article-reader]')) return;

    event.preventDefault();
    event.stopPropagation();
    writeHash(item.id);
    scrollToHashTarget(item.id, true);
  };

  onMount(() => {
    const desktopQuery = window.matchMedia('(min-width: 1200px)');
    const onViewportChange = (event: MediaQueryListEvent) => {
      if (event.matches) mobileOpen = false;
    };
    desktopQuery.addEventListener('change', onViewportChange);

    const onPointerDown = (event: PointerEvent) => {
      if (!mobileOpen) return;
      const target = event.target instanceof Node ? event.target : null;
      if (!target) return;
      if (navEl?.contains(target) || toggleEl?.contains(target)) return;
      mobileOpen = false;
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && mobileOpen) closeMobile(true);
    };
    const onRouteSwap = () => {
      mobileOpen = false;
    };

    // Persistent component: start fading out as soon as a soft navigation
    // begins; the fade-in happens after the new props arrive (or on page load
    // when our content turns out to be unchanged).
    const onBeforePreparation = (event: Event) => {
      if (prefersReducedMotion()) return;
      const ev = event as Event & { from?: URL | string; to?: URL | string; signal?: AbortSignal };
      try {
        const from = new URL(String(ev.from ?? location.href), location.href);
        const to = ev.to ? new URL(String(ev.to), String(from)) : null;
        if (!to) return;
        if (to.pathname === from.pathname && to.search === from.search) return;
      } catch {
        return;
      }
      beginFadeOut();
      ev.signal?.addEventListener(
        'abort',
        () => {
          if (!pendingConfig && swapTimer === 0) fadeBackIn();
        },
        { once: true },
      );
    };

    const onPageLoad = () => {
      window.setTimeout(() => {
        if (fadePhase === 'out' && !pendingConfig && swapTimer === 0) fadeBackIn();
      }, 0);
    };

    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('astro:after-swap', onRouteSwap);
    document.addEventListener('astro:before-preparation', onBeforePreparation);
    document.addEventListener('astro:page-load', onPageLoad);
    return () => {
      desktopQuery.removeEventListener('change', onViewportChange);
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('astro:after-swap', onRouteSwap);
      document.removeEventListener('astro:before-preparation', onBeforePreparation);
      document.removeEventListener('astro:page-load', onPageLoad);
      clearFadeTimers();
    };
  });

  onMount(() => {
    hydrateUi();
    if (cfg.selectable) {
      const initial = readHashId();
      const valid = initial && cfg.items.some((item) => item.id === initial);
      selectedId = valid ? initial : (cfg.items.find((item) => item.active)?.id ?? null);
    }
    const onSelect = (event: Event) => {
      const detail = (event as CustomEvent<{ id?: string | null } | undefined>).detail;
      selectedId = detail && typeof detail.id === 'string' ? detail.id : null;
    };
    window.addEventListener('observatory:select', onSelect);
    return () => window.removeEventListener('observatory:select', onSelect);
  });

  $effect(() => {
    if (!navSpy) return;
    const currentItems = localizedItems;
    const scrollerSelector = navScroller;

    const controller = new AbortController();
    const { signal } = controller;
    let frame = 0;
    const scrollTarget = scrollerSelector
      ? (document.querySelector<HTMLElement>(scrollerSelector) ?? window)
      : window;
    const customScroller = scrollTarget instanceof HTMLElement ? scrollTarget : null;

    const measure = () => {
      frame = 0;
      if (customScroller && currentItems.length > 0) {
        const atBottom =
          customScroller.scrollTop + customScroller.clientHeight >=
          customScroller.scrollHeight - 4;
        if (atBottom) {
          spyActive = currentItems[currentItems.length - 1]!.id;
          return;
        }
      }

      const line = window.innerHeight * 0.18;
      let bestId: string | null = null;
      let bestDistance = Number.POSITIVE_INFINITY;

      for (const item of currentItems) {
        const el = document.getElementById(item.id);
        if (!el) continue;
        const rect = el.getBoundingClientRect();
        // Prefer the row actually crossing the reading line; otherwise nearest row.
        const crosses = rect.top <= line && rect.bottom >= line;
        const center = rect.top + Math.min(rect.height, 260) * 0.5;
        const distance = crosses ? 0 : Math.abs(center - line);
        if (distance < bestDistance) {
          bestDistance = distance;
          bestId = item.id;
        }
      }

      if (bestId) spyActive = bestId;
    };

    const schedule = () => {
      if (!frame) frame = window.requestAnimationFrame(measure);
    };

    measure();
    scrollTarget.addEventListener('scroll', schedule, { passive: true, signal });
    window.addEventListener('resize', schedule, { passive: true, signal });

    return () => {
      controller.abort();
      if (frame) window.cancelAnimationFrame(frame);
    };
  });
</script>

{#if navItems.length > 0}
  <button
    type="button"
    class={`signal-toggle${mobileOpen ? ' is-open' : ''}${fadePhase === 'out' ? ' is-fading-out' : ''}${fadePhase === 'in' ? ' is-fading-in' : ''}`}
    aria-label={mobileOpen ? t('nav.close') : t('nav.open')}
    aria-expanded={mobileOpen}
    aria-controls="signal-nav-panel"
    bind:this={toggleEl}
    onclick={() => (mobileOpen = !mobileOpen)}
  >
    <Icon name={mobileOpen ? 'close' : 'menu'} size={18} stroke={1.6} />
  </button>
  <nav
    class={`signal-nav${mobileOpen ? ' is-open' : ''}${fadePhase === 'out' ? ' is-fading-out' : ''}${fadePhase === 'in' ? ' is-fading-in' : ''}`}
    id="signal-nav-panel"
    aria-label={navLabel}
    bind:this={navEl}
  >
    <span class="signal-nav__cap eyebrow" aria-hidden="true">{navCaption}</span>
    <ol class="signal-nav__list">
      {#each localizedItems as item (item.id)}
        <li>
          <a
            class="signal-nav__item"
            href={item.href}
            aria-current={item.id === activeId
              ? navSelectable
                ? 'true'
                : item.active
                  ? 'page'
                  : 'location'
              : undefined}
            style={`--w: ${item.id === activeId ? 1 : clampWeight(item.weight)}`}
            onclick={(event) => handleItemClick(event, item)}
          >
            {#if navDisplay === 'title'}
              <span class="signal-nav__title">{itemText(item)}</span>
            {:else}
              <span class="signal-nav__label">{itemText(item)}</span>
            {/if}
            <span class="signal-nav__row">
              {#if item.date}
                <span class="signal-nav__date num">{item.date}</span>
              {/if}
              <span class="signal-nav__bar" aria-hidden="true"></span>
            </span>
          </a>
        </li>
      {/each}
    </ol>
  </nav>
{/if}

<style>
  .signal-toggle {
    display: none;
  }

  .signal-nav {
    position: fixed;
    top: 50%;
    right: clamp(16px, 2.4vw, 34px);
    z-index: var(--z-rail);
    display: grid;
    justify-items: end;
    gap: 14px;
    width: max-content;
    max-width: 220px;
    /* The rail sits above page content; take pointer priority over the whole
       rail box so clicks in gaps/caption never fall through to buttons below. */
    pointer-events: auto;
    transform: translateY(-50%);
  }

  /* Soft paper veil keeps the labels legible over a busy wireframe terrain
     without introducing a card or border. */
  .signal-nav::before {
    content: '';
    position: absolute;
    inset: -30px -26px;
    z-index: -1;
    border-radius: var(--radius-2xl);
    background: radial-gradient(
      ellipse at 58% 50%,
      color-mix(in oklab, var(--color-paper) 86%, transparent) 0%,
      color-mix(in oklab, var(--color-paper) 52%, transparent) 48%,
      transparent 76%
    );
    pointer-events: auto;
  }

  .signal-nav__cap {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    color: var(--color-muted);
    font-family: var(--font-cjk);
    letter-spacing: 0.12em;
    white-space: nowrap;
  }

  .signal-nav__cap::after {
    content: '';
    width: 32px;
    height: 1px;
    background-color: currentColor;
    opacity: 0.4;
  }

  .signal-nav__list {
    display: grid;
    justify-items: end;
    gap: 9px;
    margin: 0;
    padding: 0;
  }

  .signal-nav__item {
    pointer-events: auto;
    display: grid;
    justify-items: end;
    gap: 4px;
    padding: 3px 0 3px 22px;
    color: var(--color-muted);
    outline-offset: 4px;
  }

  .signal-nav__label {
    max-width: 190px;
    overflow: hidden;
    color: var(--color-ink-2);
    font-family: var(--font-cjk);
    font-size: 0.72rem;
    font-weight: 500;
    line-height: 1.3;
    text-overflow: ellipsis;
    white-space: nowrap;
    opacity: 0;
    transform: translateX(5px);
    transition:
      opacity var(--dur-quick) var(--ease-out-quart),
      transform var(--dur-base) var(--ease-out-expo),
      color var(--dur-quick) var(--ease-out-quart);
  }

  .signal-nav__title {
    max-width: 190px;
    overflow: hidden;
    color: var(--color-muted);
    font-family: var(--font-cjk);
    font-size: 0.78rem;
    font-weight: 600;
    line-height: 1.35;
    text-overflow: ellipsis;
    white-space: nowrap;
    transition: color var(--dur-quick) var(--ease-out-quart);
  }

  .signal-nav__row {
    display: inline-flex;
    align-items: center;
    justify-content: flex-end;
    gap: 9px;
  }

  .signal-nav__date {
    color: var(--color-muted);
    font-family: var(--font-ui);
    font-size: 0.62rem;
    font-weight: 500;
    letter-spacing: 0.03em;
    line-height: 1;
    transition: color var(--dur-quick) var(--ease-out-quart);
  }

  .signal-nav__bar {
    display: block;
    width: calc(24px + var(--w) * 92px);
    height: 2px;
    border-radius: 2px;
    background-color: color-mix(in oklab, var(--color-ink) 26%, transparent);
    transform-origin: right center;
    transition:
      width var(--dur-slow) var(--ease-out-expo),
      height var(--dur-quick) var(--ease-out-quart),
      background-color var(--dur-quick) var(--ease-out-quart),
      box-shadow var(--dur-quick) var(--ease-out-quart),
      transform var(--dur-base) var(--ease-out-expo);
  }

  .signal-nav__item[aria-current] .signal-nav__label,
  .signal-nav__item[aria-current] .signal-nav__title,
  .signal-nav__item:focus-visible .signal-nav__label,
  .signal-nav__item:focus-visible .signal-nav__title {
    color: var(--color-ink);
    opacity: 1;
    transform: translateX(0);
  }

  .signal-nav__item[aria-current] .signal-nav__date,
  .signal-nav__item:focus-visible .signal-nav__date {
    color: var(--color-ink);
  }

  .signal-nav__item[aria-current] .signal-nav__bar,
  .signal-nav__item:focus-visible .signal-nav__bar {
    height: 3px;
    background-color: var(--color-klein-500);
    box-shadow: 0 0 14px color-mix(in oklab, var(--color-klein-500) 45%, transparent);
  }

  @media (hover: hover) and (pointer: fine) {
    .signal-nav__item:hover .signal-nav__label,
    .signal-nav__item:hover .signal-nav__title {
      opacity: 1;
      color: var(--color-ink);
      transform: translateX(0);
    }

    .signal-nav__item:hover .signal-nav__date {
      color: var(--color-ink);
    }

    .signal-nav__item:hover .signal-nav__bar {
      height: 3px;
      background-color: var(--color-klein-500);
      transform: scaleX(1.04);
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .signal-nav__label,
    .signal-nav__title,
    .signal-nav__bar {
      transition-duration: 120ms;
    }
  }

  @media (max-width: 1199px) {
    .signal-toggle {
      position: fixed;
      top: calc(16px + env(safe-area-inset-top, 0px));
      right: 14px;
      z-index: calc(var(--z-rail) + 2);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 40px;
      height: 40px;
      border: 1px solid var(--color-glass-stroke);
      border-radius: var(--radius-pill);
      background-color: var(--color-glass-panel);
      box-shadow: var(--shadow-panel);
      color: var(--color-ink-2);
      backdrop-filter: blur(14px) saturate(140%);
      cursor: pointer;
      transition:
        color var(--dur-quick) var(--ease-out-quart),
        border-color var(--dur-quick) var(--ease-out-quart),
        background-color var(--dur-quick) var(--ease-out-quart),
        transform var(--dur-base) var(--ease-out-expo);
    }

    .signal-toggle:active {
      transform: scale(0.94);
    }

    .signal-toggle.is-open {
      border-color: color-mix(in oklab, var(--color-klein-500) 42%, transparent);
      background-color: color-mix(in oklab, var(--color-klein-500) 10%, var(--color-glass-panel));
      color: var(--color-klein-600);
    }

    /* Same floating rail as desktop, collapsed off the edge until toggled. */
    .signal-nav {
      right: 14px;
      z-index: calc(var(--z-rail) + 1);
      max-height: calc(100dvh - 150px);
      opacity: 0;
      visibility: hidden;
      transform: translateY(-50%) translateX(14px);
      transition:
        opacity 180ms var(--ease-out-quart),
        transform 220ms var(--ease-out-expo),
        visibility 0s linear 220ms;
    }

    .signal-nav.is-open {
      opacity: 1;
      visibility: visible;
      transform: translateY(-50%) translateX(0);
      transition:
        opacity 180ms var(--ease-out-quart),
        transform 220ms var(--ease-out-expo),
        visibility 0s linear 0s;
    }

    .signal-nav__list {
      max-height: calc(100dvh - 200px);
      padding-left: 8px;
      overflow-y: auto;
      overscroll-behavior: contain;
      scrollbar-width: none;
    }

    .signal-nav__list::-webkit-scrollbar {
      display: none;
    }

    .signal-nav__item {
      padding-left: 18px;
    }

    .signal-nav__label,
    .signal-nav__title {
      max-width: min(190px, calc(100vw - 100px));
    }
  }

  /* Persistent-component content change: quick fade out -> swap -> quick fade
     in (see swapContent in the script). Kept last so the fade classes win over
     the mobile open/closed transitions above. */
  .signal-nav.is-fading-out,
  .signal-toggle.is-fading-out {
    opacity: 0;
    pointer-events: none;
    transition: opacity 90ms var(--ease-in-quart);
  }

  .signal-nav.is-fading-in,
  .signal-toggle.is-fading-in {
    opacity: 1;
    transition: opacity 180ms var(--ease-out-quart);
  }
</style>
