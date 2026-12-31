<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { translate, type MessageKey, type Locale } from '@/i18n';
  import { localePath, splitLocalePath, switchLocalePath } from '@/i18n/paths';
  import { announce, toggleTheme } from '@/state/actions';
  import { hydrateUi, ui } from '@/state/ui.svelte';
  import { STATION } from '@/content/station';
  import Icon from './Icon.svelte';
  import ToolButton from './ToolButton.svelte';
  import type { IconName } from './icons';

  interface NavItem {
    id: 'observe' | 'articles' | 'archive' | 'about' | 'beacon';
    key: MessageKey;
    icon: IconName;
    /** Locale-neutral path — prefixed for the active locale at render time. */
    href: string;
  }

  /** Shape returned by `/search-index.json` and `/en/search-index.json` (already localized). */
  interface SearchItem {
    id: string;
    href: string;
    title: string;
    description: string;
    tags: string[];
    dirs: string[];
    keywords: string;
    date: string;
  }

  interface Props {
    /** Optional override; by default the active item follows the current URL. */
    current?: NavItem['id'];
    /** Route locale (from BaseLayout). */
    locale?: Locale;
    /** Server-rendered counterpart URL for the language button (same page, other locale). */
    switchHref?: string;
  }

  let { current, locale = 'zh', switchHref = '/' }: Props = $props();

  /**
   * The rail is part of the shared site shell and persists across navigations,
   * so it works out its own `aria-current` from the active path (locale-neutral).
   */
  function currentFromPath(pathname: string): NavItem['id'] {
    const { rest } = splitLocalePath(pathname);
    if (rest === '/' || rest === '') return 'observe';
    if (rest.startsWith('/about')) return 'about';
    if (rest.startsWith('/articles/archive')) return 'archive';
    if (rest.startsWith('/articles')) return 'articles';
    if (rest.startsWith('/beacon')) return 'beacon';
    return 'observe';
  }

  let pathCurrent = $state<NavItem['id']>(
    typeof window === 'undefined' ? 'observe' : currentFromPath(window.location.pathname),
  );
  const resolvedCurrent = $derived(current ?? pathCurrent);

  /** Current location mirrored into state so the language link keeps query + hash. */
  let locPath = $state(typeof window === 'undefined' ? '' : window.location.pathname);
  let locSearch = $state(typeof window === 'undefined' ? '' : window.location.search);
  let locHash = $state(typeof window === 'undefined' ? '' : window.location.hash);
  const langHref = $derived(
    locPath === '' ? switchHref : switchLocalePath(locPath, locSearch, locHash),
  );

  const NAV: readonly NavItem[] = [
    { id: 'observe', key: 'nav.observe', icon: 'target', href: '/' },
    { id: 'articles', key: 'nav.articles', icon: 'record', href: '/articles/' },
    { id: 'archive', key: 'nav.archive', icon: 'stack', href: '/articles/archive/' },
    { id: 'about', key: 'nav.about', icon: 'about', href: '/about/' },
    { id: 'beacon', key: 'nav.beacon', icon: 'beacon', href: '/beacon/' },
  ];

  let searchOpen = $state(false);
  let searchQuery = $state('');
  let searchIndex = $state<SearchItem[]>([]);
  let searchLoading = $state(false);
  let searchFailed = $state(false);
  let searchInput = $state<HTMLInputElement | null>(null);
  let loadedLocale: Locale | null = null;

  /* — language-switch toast —
     The language button is a real link, so the switch is a (soft) navigation.
     Record the intended target on click; both the persisted-instance path
     (soft navigation updates `locale`) and the remount path (hard navigation)
     consume it once and announce in the new language. */
  const LOCALE_INTENT_KEY = 'observatory:localeSwitch';

  function writeLocaleIntent(next: Locale): void {
    try {
      window.sessionStorage.setItem(LOCALE_INTENT_KEY, next);
    } catch {
      /* storage unavailable — soft navigation still works through the effect */
    }
  }

  function consumeLocaleIntent(): Locale | null {
    try {
      const value = window.sessionStorage.getItem(LOCALE_INTENT_KEY);
      if (value !== 'zh' && value !== 'en') return null;
      window.sessionStorage.removeItem(LOCALE_INTENT_KEY);
      return value;
    } catch {
      return null;
    }
  }

  function announceLocale(target: Locale): void {
    announce(translate(target, target === 'en' ? 'toast.locale.en' : 'toast.locale.zh'));
  }

  function onLangClick(event: MouseEvent): void {
    if (event.defaultPrevented || event.button !== 0) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    writeLocaleIntent(locale === 'en' ? 'zh' : 'en');
  }

  let lastLocale: Locale | null = null;
  $effect(() => {
    const current = locale;
    if (lastLocale === null) {
      lastLocale = current;
      return;
    }
    if (lastLocale === current) return;
    lastLocale = current;
    if (consumeLocaleIntent() === current) announceLocale(current);
  });

  const query = $derived(searchQuery.trim().toLowerCase());
  const results = $derived.by(() => {
    if (!query) return [];
    const terms = query.split(/\s+/).filter(Boolean);
    return searchIndex.filter((item) => {
      const haystack = [item.title, item.description, item.keywords, ...item.tags, ...item.dirs]
        .join(' ')
        .toLowerCase();
      return terms.every((term) => haystack.includes(term));
    });
  });

  const resultTitle = (item: SearchItem): string => item.title;
  const resultDescription = (item: SearchItem): string => item.description;

  onMount(() => {
    hydrateUi();
    const sync = () => {
      const { pathname, search, hash } = window.location;
      pathCurrent = currentFromPath(pathname);
      locPath = pathname;
      locSearch = search;
      locHash = hash;
    };
    sync();
    document.addEventListener('astro:page-load', sync);
    document.addEventListener('astro:after-swap', sync);
    /* Hard navigation after a language click remounts this island once. */
    if (consumeLocaleIntent() === locale) announceLocale(locale);
    return () => {
      document.removeEventListener('astro:page-load', sync);
      document.removeEventListener('astro:after-swap', sync);
    };
  });

  /* Persisted across locale switches (zh ↔ /en/): drop the old language's index. */
  $effect(() => {
    if (loadedLocale !== null && loadedLocale !== locale) {
      loadedLocale = null;
      searchIndex = [];
      if (searchOpen) void loadSearchIndex();
    }
  });

  async function loadSearchIndex(): Promise<void> {
    if (loadedLocale === locale || searchLoading) return;
    searchLoading = true;
    searchFailed = false;
    try {
      const endpoint = localePath(locale, '/search-index.json');
      const response = await fetch(endpoint);
      if (!response.ok) throw new Error(`search index ${response.status}`);
      const data = await response.json();
      searchIndex = Array.isArray(data) ? data : [];
      loadedLocale = locale;
    } catch {
      searchFailed = true;
    } finally {
      searchLoading = false;
    }
  }

  async function openSearch(): Promise<void> {
    if (searchOpen) return;
    searchOpen = true;
    void loadSearchIndex();
    await tick();
    searchInput?.focus();
  }

  async function closeSearch(): Promise<void> {
    if (!searchOpen) return;
    searchOpen = false;
    await tick();
    document
      .querySelector<HTMLElement>('#rail [aria-controls="site-search"]')
      ?.focus({ preventScroll: true });
  }

  function onSearchKeydown(event: KeyboardEvent): void {
    if (!searchOpen) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      void closeSearch();
    }
  }
</script>

<svelte:window onkeydown={onSearchKeydown} />

<!-- Fixed-position glass button cluster (no full-height sidebar): navigation
     floats at the left edge on desktop and as a bottom pill on mobile. -->
<nav class="dock" id="rail" aria-label={translate(locale, 'nav.label')}>
  <div class="dock__group">
    {#each NAV as item, index (item.key)}
      <ToolButton
        variant="rail"
        icon={item.icon}
        label={translate(locale, item.key)}
        href={localePath(locale, item.href)}
        current={item.id === resolvedCurrent}
      />
    {/each}
  </div>

  <span class="dock__rule" aria-hidden="true"></span>

  <div class="dock__group" role="group" aria-label={translate(locale, 'a11y.tools')}>
    <ToolButton
      class="js-only"
      variant="rail"
      icon={ui.theme === 'paper' ? 'moon' : 'sun'}
      label={translate(locale, 'rail.tools.theme')}
      asSwitch
      pressed={ui.theme === 'void'}
      onclick={toggleTheme}
    />
    <ToolButton
      class="js-only"
      variant="rail"
      icon="language"
      label={translate(locale, locale === 'en' ? 'rail.tools.langToZh' : 'rail.tools.langToEn')}
      href={langHref}
      hreflang={locale === 'en' ? 'zh-CN' : 'en'}
      onclick={onLangClick}
    />
    <ToolButton
      class="js-only"
      variant="rail"
      icon="search"
      label={translate(locale, 'rail.tools.search')}
      expanded={searchOpen}
      controls="site-search"
      haspopup="dialog"
      onclick={() => void (searchOpen ? closeSearch() : openSearch())}
    />
    <ToolButton
      variant="rail"
      icon="github"
      label={translate(locale, 'rail.tools.github')}
      href={STATION.repository}
      target="_blank"
      rel="noopener noreferrer"
    />
  </div>
</nav>

{#if searchOpen}
  <div class="search-scrim">
    <button
      type="button"
      class="search-scrim__dismiss"
      tabindex="-1"
      aria-label={translate(locale, 'search.close')}
      onclick={() => void closeSearch()}
    ></button>
    <div
      id="site-search"
      class="search-panel"
      role="dialog"
      aria-modal="true"
      aria-labelledby="site-search-title"
      tabindex="-1"
    >
      <header class="search-panel__head">
        <span class="eyebrow" id="site-search-title">{translate(locale, 'search.title')}</span>
        <button
          type="button"
          class="search-panel__close"
          aria-label={translate(locale, 'search.close')}
          onclick={() => void closeSearch()}
        >
          <Icon name="close" size={16} stroke={1.6} />
        </button>
      </header>

      <div class="search-panel__field">
        <span class="search-panel__field-icon" aria-hidden="true">
          <Icon name="search" size={16} stroke={1.5} />
        </span>
        <input
          bind:this={searchInput}
          bind:value={searchQuery}
          type="search"
          class="search-panel__input"
          placeholder={translate(locale, 'search.placeholder')}
          aria-label={translate(locale, 'search.placeholder')}
          autocomplete="off"
          spellcheck="false"
        />
      </div>

      <p class="search-panel__status eyebrow" role="status" aria-live="polite">
        {#if searchLoading}
          {translate(locale, 'search.loading')}
        {:else if searchFailed}
          {translate(locale, 'search.failed')}
        {:else if !query}
          {translate(locale, 'search.empty')}
        {:else if results.length === 0}
          {translate(locale, 'search.noResults')}
        {:else}
          {translate(locale, 'search.resultCount', { count: results.length })}
        {/if}
      </p>

      {#if query && !searchLoading && !searchFailed && results.length > 0}
        <ol class="search-panel__list">
          {#each results as item (item.id)}
            <li>
              <a class="search-result" href={item.href} onclick={() => void closeSearch()}>
                <span class="search-result__meta num">
                  {item.date}{#if item.dirs.length}
                    · {item.dirs.join(' / ')}{/if}
                </span>
                <span class="search-result__title">{resultTitle(item)}</span>
                <span class="search-result__desc">{resultDescription(item)}</span>
              </a>
            </li>
          {/each}
        </ol>
      {/if}
    </div>
  </div>
{/if}

<style>
  .dock {
    position: fixed;
    top: 50%;
    left: 16px;
    z-index: var(--z-rail);
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 8px;
    padding: 8px 6px;
    border: 1px solid var(--color-glass-stroke);
    border-radius: var(--radius-xl);
    background-color: color-mix(in oklab, var(--color-panel) 42%, transparent);
    backdrop-filter: blur(28px) saturate(185%);
    box-shadow:
      var(--shadow-panel),
      0 22px 48px -28px color-mix(in oklab, var(--color-ink) 55%, transparent);
    transform: translateY(-50%);
  }

  .dock__group {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 4px;
  }

  .dock__rule {
    width: 22px;
    height: 1px;
    background-color: var(--color-line-strong);
    opacity: 0.7;
  }

  .dock :global(.tool--rail) {
    width: 38px;
    height: 38px;
    border-radius: var(--radius-pill);
    color: var(--color-muted);
  }

  .dock :global(.tool--rail .tool__text) {
    color: inherit;
    font-size: 0.62rem;
    font-weight: 700;
    letter-spacing: 0.04em;
  }

  .dock :global(.tool--rail[aria-current='page']) {
    color: var(--color-ink);
    background-color: color-mix(in oklab, var(--color-ink) 8%, transparent);
  }

  /* Current-page marker: expands from / collapses back into its midpoint. */
  .dock :global(.tool--rail)::after {
    content: '';
    position: absolute;
    top: 50%;
    left: -7px;
    width: 2px;
    height: 16px;
    margin-top: -8px;
    border-radius: 1px;
    background-color: var(--color-klein-500);
    opacity: 0;
    transform: scaleY(0);
    transform-origin: center;
    pointer-events: none;
    transition:
      opacity var(--dur-base) var(--ease-out-quart),
      transform var(--dur-base) var(--ease-out-quart);
  }

  .dock :global(.tool--rail[aria-current='page'])::after {
    opacity: 1;
    transform: scaleY(1);
  }

  /* — search dialog — */
  .search-scrim {
    position: fixed;
    inset: 0;
    z-index: var(--z-skip);
    display: flex;
    align-items: flex-start;
    justify-content: center;
    padding: clamp(72px, 12vh, 140px) 16px 24px;
    background-color: var(--color-scrim);
    backdrop-filter: blur(6px);
  }

  .search-scrim__dismiss {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    cursor: default;
  }

  .search-panel {
    position: relative;
    z-index: 1;
    display: flex;
    flex-direction: column;
    gap: 14px;
    width: min(600px, 100%);
    max-height: min(70dvh, 620px);
    padding: 18px 20px 16px;
    border: 1px solid var(--color-line-strong);
    border-radius: var(--radius-xl);
    background-color: color-mix(in oklab, var(--color-panel) 92%, transparent);
    backdrop-filter: blur(26px) saturate(160%);
    box-shadow: var(--shadow-panel);
    color: var(--color-ink);
    outline: none;
  }

  .search-panel__head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }

  .search-panel__close {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 30px;
    height: 30px;
    border-radius: var(--radius-pill);
    color: var(--color-muted);
    transition:
      color var(--dur-quick) var(--ease-out-quart),
      background-color var(--dur-quick) var(--ease-out-quart);
  }

  .search-panel__close:hover,
  .search-panel__close:focus-visible {
    color: var(--color-ink);
    background-color: color-mix(in oklab, var(--color-ink) 8%, transparent);
  }

  .search-panel__field {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 10px 12px;
    border: 1px solid var(--color-line);
    border-radius: var(--radius-md);
    background-color: color-mix(in oklab, var(--color-paper) 55%, transparent);
    transition:
      border-color var(--dur-quick) var(--ease-out-quart),
      box-shadow var(--dur-quick) var(--ease-out-quart);
  }

  .search-panel__field:focus-within {
    border-color: color-mix(in oklab, var(--color-klein-500) 45%, transparent);
    box-shadow: 0 0 0 3px color-mix(in oklab, var(--color-klein-500) 12%, transparent);
  }

  .search-panel__field-icon {
    display: inline-flex;
    flex: none;
    color: var(--color-muted);
  }

  .search-panel__input {
    width: 100%;
    min-width: 0;
    border: 0;
    outline: 0;
    background: transparent;
    color: var(--color-ink);
    font-family: var(--font-ui);
    font-size: var(--fs-sm);
    line-height: 1.4;
  }

  .search-panel__input::placeholder {
    color: var(--color-muted);
  }

  .search-panel__input::-webkit-search-cancel-button {
    appearance: none;
  }

  .search-panel__status {
    margin: 0;
    color: var(--color-muted);
  }

  .search-panel__list {
    display: grid;
    gap: 4px;
    margin: 0;
    padding: 0;
    overflow-y: auto;
    list-style: none;
  }

  .search-result {
    display: grid;
    gap: 4px;
    padding: 10px 12px;
    border: 1px solid transparent;
    border-radius: var(--radius-md);
    transition:
      border-color var(--dur-quick) var(--ease-out-quart),
      background-color var(--dur-quick) var(--ease-out-quart);
  }

  .search-result:hover,
  .search-result:focus-visible {
    border-color: var(--color-line);
    background-color: color-mix(in oklab, var(--color-panel) 70%, transparent);
  }

  .search-result__meta {
    color: var(--color-muted);
    font-family: var(--font-ui);
    font-size: var(--fs-micro);
    font-weight: 500;
    letter-spacing: 0.04em;
  }

  .search-result__title {
    color: var(--color-ink);
    font-family: var(--font-cjk);
    font-size: var(--fs-sm);
    font-weight: 700;
    line-height: 1.4;
  }

  .search-result__desc {
    display: -webkit-box;
    overflow: hidden;
    color: var(--color-muted);
    font-size: var(--fs-micro);
    line-height: 1.6;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
  }

  @media (hover: hover) and (pointer: fine) {
    .dock :global(.tool--rail[data-cursor-hover]) {
      color: var(--color-klein-600);
      background-color: color-mix(in oklab, var(--color-klein-500) 10%, transparent);
    }

    .dock :global(.tool--rail[data-cursor-hover])::after {
      opacity: 0;
      transform: scaleY(0);
    }
  }

  /* Mobile / tablet: horizontal floating pill along the bottom edge. */
  @media (max-width: 1023px) {
    .dock {
      /* 9 buttons + 7 group gaps + 1 rule + 2 dock gaps + padding/border + 16px margin:
         shrink the buttons just enough that the row can never spill out of the pill. */
      --rail-btn: clamp(26px, calc((100vw - 61px) / 9), 36px);
      top: auto;
      right: auto;
      bottom: calc(12px + env(safe-area-inset-bottom, 0px));
      left: 50%;
      max-width: calc(100vw - 16px);
      flex-direction: row;
      justify-content: center;
      gap: 6px;
      padding: 6px 8px;
      border-radius: var(--radius-pill);
      transform: translateX(-50%);
    }

    .dock__group {
      flex-direction: row;
      gap: 2px;
    }

    .dock__rule {
      width: 1px;
      height: 20px;
    }

    .dock :global(.tool--rail) {
      width: var(--rail-btn);
      height: var(--rail-btn);
    }

    .dock :global(.tool--rail .icon) {
      width: min(20px, calc(var(--rail-btn) - 10px));
      height: min(20px, calc(var(--rail-btn) - 10px));
    }

    .dock :global(.tool--rail)::after {
      top: auto;
      bottom: -5px;
      left: 50%;
      width: 14px;
      height: 2px;
      margin-top: 0;
      margin-left: -7px;
      transform: scaleX(0);
    }

    .dock :global(.tool--rail[aria-current='page'])::after {
      transform: scaleX(1);
    }

    .dock :global(.tool--rail[data-cursor-hover])::after {
      transform: scaleX(0);
    }

    /* Leave the bottom dock uncovered and interactive while search is open. */
    .search-scrim {
      bottom: calc(76px + env(safe-area-inset-bottom, 0px));
      padding: 56px 12px 12px;
    }

    .search-panel {
      max-height: min(70dvh, calc(100dvh - 156px - env(safe-area-inset-bottom, 0px)), 620px);
    }
  }

  @media (max-width: 380px) {
    .dock {
      --rail-btn: clamp(26px, calc((100vw - 53px) / 9), 32px);
      gap: 4px;
      padding: 6px;
    }

    .dock :global(.tool--rail) {
      width: var(--rail-btn);
      height: var(--rail-btn);
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .dock :global(.tool) {
      transition-duration: 120ms;
    }

    .dock :global(.tool--rail)::after {
      transition-duration: 1ms;
    }
  }
</style>
