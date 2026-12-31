<script lang="ts">
  import { onMount, tick } from 'svelte';
  import Icon from '@/components/ui/Icon.svelte';
  import { translate, type Locale } from '@/i18n';
  import { localePath } from '@/i18n/paths';
  import { hydrateUi } from '@/state/ui.svelte';
  import { readHashId } from '@/lib/hashNav';
  import { prefersReducedMotion } from '@/lib/motion';
  import { refitAllTags, tagFit } from '@/lib/tagFit';
  import {
    DEFAULT_INDEX_SORT,
    isIndexSortId,
    recordIndexTagHref,
    sortIndexRecords,
    type IndexRecord,
    type IndexSortId,
  } from '@/lib/recordIndex';

  interface Props {
    records: IndexRecord[];
    /** Route locale — records arrive already localized; labels map canonical keys → display names. */
    locale?: Locale;
    /** Canonical zh tag → English label (from paired article files). */
    tagLabels?: Record<string, string>;
    /** Canonical zh category → English label. */
    dirLabels?: Record<string, string>;
  }

  let { records, locale = 'zh', tagLabels = {}, dirLabels = {} }: Props = $props();

  const tagText = (name: string): string => (locale === 'en' ? (tagLabels[name] ?? name) : name);
  const dirText = (name: string): string => (locale === 'en' ? (dirLabels[name] ?? name) : name);
  const archiveHref = $derived(localePath(locale, '/articles/archive/'));

  let category = $state<string | null>(null);
  let subcategory = $state<string | null>(null);
  let activeTags = $state<string[]>([]);
  let year = $state<string | null>(null);
  let sort = $state<IndexSortId>(DEFAULT_INDEX_SORT);
  let mounted = $state(false);

  interface FacetItem {
    name: string;
    count: number;
  }

  const byCountThenName = (a: FacetItem, b: FacetItem) => {
    const diff = b.count - a.count;
    if (diff !== 0) return diff;
    const left = locale === 'en' ? dirText(a.name) : a.name;
    const right = locale === 'en' ? dirText(b.name) : b.name;
    return left.localeCompare(right, locale === 'en' ? 'en' : 'zh-Hans-CN');
  };

  const byTagCountThenName = (a: FacetItem, b: FacetItem) => {
    const diff = b.count - a.count;
    if (diff !== 0) return diff;
    const left = tagText(a.name);
    const right = tagText(b.name);
    return left.localeCompare(right, locale === 'en' ? 'en' : 'zh-Hans-CN');
  };

  const categories = $derived.by<FacetItem[]>(() => {
    const counts = new Map<string, number>();
    for (const record of records) {
      if (!record.dir1) continue;
      counts.set(record.dir1, (counts.get(record.dir1) ?? 0) + 1);
    }
    return [...counts].map(([name, count]) => ({ name, count })).sort(byCountThenName);
  });

  const subcategories = $derived.by<FacetItem[]>(() => {
    if (!category) return [];
    const counts = new Map<string, number>();
    for (const record of records) {
      if (record.dir1 !== category || !record.dir2) continue;
      counts.set(record.dir2, (counts.get(record.dir2) ?? 0) + 1);
    }
    return [...counts].map(([name, count]) => ({ name, count })).sort(byCountThenName);
  });

  const tags = $derived.by<FacetItem[]>(() => {
    const counts = new Map<string, number>();
    for (const record of records) {
      for (const tag of record.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
    }
    return [...counts].map(([name, count]) => ({ name, count })).sort(byTagCountThenName);
  });

  const years = $derived.by<FacetItem[]>(() => {
    const counts = new Map<string, number>();
    for (const record of records) counts.set(record.year, (counts.get(record.year) ?? 0) + 1);
    return [...counts]
      .sort((a, b) => Number(b[0]) - Number(a[0]))
      .map(([name, count]) => ({ name, count }));
  });

  const hasActiveFilters = $derived(
    category !== null || subcategory !== null || year !== null || activeTags.length > 0,
  );

  const filtered = $derived.by(() => {
    const list = records.filter((record) => {
      if (category !== null && record.dir1 !== category) return false;
      if (subcategory !== null && record.dir2 !== subcategory) return false;
      if (year !== null && record.year !== year) return false;
      if (activeTags.length > 0 && !activeTags.some((tag) => record.tags.includes(tag))) {
        return false;
      }
      return true;
    });
    return sortIndexRecords(list, sort);
  });

  const titleOf = (record: IndexRecord): string => record.title;

  function dirsOf(record: IndexRecord): string[] {
    const dirs = [record.dir1, record.dir2].filter((value): value is string => Boolean(value));
    return dirs.filter((value, index) => value !== dirs[index - 1]);
  }

  function pickCategory(name: string | null): void {
    if (category === name) return;
    category = name;
    subcategory = null;
  }

  function pickSubcategory(name: string | null): void {
    subcategory = name;
  }

  function pickYear(name: string | null): void {
    year = name;
  }

  function toggleTag(name: string): void {
    activeTags = activeTags.includes(name)
      ? activeTags.filter((tag) => tag !== name)
      : [...activeTags, name];
  }

  /* Card tag chip: select that tag facet alone and bring the tools / results
     back into view. Plain clicks stay in the island; modified clicks keep the
     link's native new-tab / new-window behaviour. */
  function selectTagOnly(name: string): void {
    category = null;
    subcategory = null;
    year = null;
    activeTags = [name];
    const reduce = prefersReducedMotion();
    const lenis = window.__siteLenis;
    if (lenis) lenis.scrollTo(0, { immediate: reduce, duration: 0.6, force: true });
    else window.scrollTo({ top: 0, behavior: reduce ? 'auto' : 'smooth' });
  }

  function onTagClick(event: MouseEvent, name: string): void {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return;
    }
    event.preventDefault();
    selectTagOnly(name);
  }

  function resetFilters(): void {
    category = null;
    subcategory = null;
    activeTags = [];
    year = null;
  }

  function emitSelect(id: IndexSortId): void {
    window.dispatchEvent(new CustomEvent('observatory:select', { detail: { id } }));
  }

  function sortFromHash(): IndexSortId {
    const id = readHashId();
    return isIndexSortId(id) ? id : DEFAULT_INDEX_SORT;
  }

  function onSelect(event: Event): void {
    const detail = (event as CustomEvent<{ id?: string | null } | undefined>).detail;
    const id = detail && typeof detail.id === 'string' ? detail.id : '';
    if (isIndexSortId(id)) sort = id;
    else if (!id) sort = DEFAULT_INDEX_SORT;
  }

  function onHashChange(): void {
    const next = sortFromHash();
    sort = next;
    // Keep the right-hand SignalNav highlight in step after browser back/forward.
    emitSelect(next);
  }

  onMount(() => {
    hydrateUi();
    const params = new URLSearchParams(window.location.search);
    const cat = params.get('cat');
    if (cat && records.some((record) => record.dir1 === cat)) category = cat;
    const chosenCategory = category;
    const sub = params.get('sub');
    if (chosenCategory && sub && records.some((r) => r.dir1 === chosenCategory && r.dir2 === sub)) {
      subcategory = sub;
    }
    const yr = params.get('year');
    // The year facet only exists when records span more than one year; ignore a
    // stray `year` otherwise so a hidden filter can never trap the result list.
    if (yr && years.length > 1 && records.some((record) => record.year === yr)) year = yr;
    const rawTags = params.get('tags');
    if (rawTags) {
      const known = new Set(records.flatMap((record) => record.tags));
      activeTags = rawTags.split(',').filter((tag) => known.has(tag));
    }
    sort = sortFromHash();
    emitSelect(sort);
    mounted = true;

    window.addEventListener('observatory:select', onSelect);
    window.addEventListener('hashchange', onHashChange);
    return () => {
      window.removeEventListener('observatory:select', onSelect);
      window.removeEventListener('hashchange', onHashChange);
    };
  });

  /* Keep the address bar shareable: filters in the query string, sort in the hash. */
  $effect(() => {
    if (!mounted) return;
    const params = new URLSearchParams();
    if (category !== null) params.set('cat', category);
    if (subcategory !== null) params.set('sub', subcategory);
    if (year !== null && years.length > 1) params.set('year', year);
    if (activeTags.length > 0) params.set('tags', activeTags.join(','));
    const query = params.toString();
    const url = `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`;
    window.history.replaceState(window.history.state, '', url);
  });

  /* Titles change width with the locale — re-fit the tag chips afterwards. */
  $effect(() => {
    void locale;
    if (!mounted) return;
    void tick().then(() => refitAllTags());
  });
</script>

<section class="tools" aria-label={translate(locale, 'index.toolsAria')}>
  <div class="viewbar">
    <a class="pill-btn viewbar__switch" href={archiveHref}>
      <span class="eyebrow">{translate(locale, 'index.toArchive')}</span>
      <span class="viewbar__icon" aria-hidden="true"><Icon name="arrow-right" size={12} stroke={1.7} /></span>
    </a>
  </div>
  <div class="facet">
    <span class="facet__label eyebrow">{translate(locale, 'index.filterCategory')}</span>
    <div class="facet__chips">
      <button
        type="button"
        class="pill-chip facet__chip"
        class:is-active={category === null}
        aria-pressed={category === null}
        onclick={() => pickCategory(null)}
      >
        {translate(locale, 'index.all')}
      </button>
      {#each categories as item (item.name)}
        <button
          type="button"
          class="pill-chip facet__chip"
          class:is-active={category === item.name}
          aria-pressed={category === item.name}
          onclick={() => pickCategory(category === item.name ? null : item.name)}
        >
          {dirText(item.name)}
          <span class="facet__count num">{item.count}</span>
        </button>
      {/each}
    </div>
  </div>

  {#if category !== null && subcategories.length > 0}
    <div class="facet">
      <span class="facet__label eyebrow">{translate(locale, 'index.filterSubcategory')}</span>
      <div class="facet__chips">
        <button
          type="button"
          class="pill-chip facet__chip"
          class:is-active={subcategory === null}
          aria-pressed={subcategory === null}
          onclick={() => pickSubcategory(null)}
        >
          {translate(locale, 'index.all')}
        </button>
        {#each subcategories as item (item.name)}
          <button
            type="button"
            class="pill-chip facet__chip"
            class:is-active={subcategory === item.name}
            aria-pressed={subcategory === item.name}
            onclick={() => pickSubcategory(subcategory === item.name ? null : item.name)}
          >
            {dirText(item.name)}
            <span class="facet__count num">{item.count}</span>
          </button>
        {/each}
      </div>
    </div>
  {/if}

  {#if tags.length > 0}
    <div class="facet">
      <span class="facet__label eyebrow">{translate(locale, 'index.filterTag')}</span>
      <div class="facet__chips">
        {#each tags as item (item.name)}
          <button
            type="button"
            class="pill-chip facet__chip"
            class:is-active={activeTags.includes(item.name)}
            aria-pressed={activeTags.includes(item.name)}
            onclick={() => toggleTag(item.name)}
          >
            {tagText(item.name)}
            <span class="facet__count num">{item.count}</span>
          </button>
        {/each}
      </div>
    </div>
  {/if}

  {#if years.length > 1}
    <div class="facet">
      <span class="facet__label eyebrow">{translate(locale, 'index.filterYear')}</span>
      <div class="facet__chips">
        <button
          type="button"
          class="pill-chip facet__chip"
          class:is-active={year === null}
          aria-pressed={year === null}
          onclick={() => pickYear(null)}
        >
          {translate(locale, 'index.all')}
        </button>
        {#each years as item (item.name)}
          <button
            type="button"
            class="pill-chip facet__chip"
            class:is-active={year === item.name}
            aria-pressed={year === item.name}
            onclick={() => pickYear(year === item.name ? null : item.name)}
          >
            {item.name}
            <span class="facet__count num">{item.count}</span>
          </button>
        {/each}
      </div>
    </div>
  {/if}

  <div class="tools__foot">
    <span class="eyebrow tools__count" role="status" aria-live="polite">
      {translate(locale, 'index.count', { shown: filtered.length, total: records.length })}
    </span>
    {#if hasActiveFilters}
      <button type="button" class="page-pill pill-btn tools__reset" onclick={resetFilters}>
        <span>{translate(locale, 'index.reset')}</span>
      </button>
    {/if}
  </div>
</section>

{#if filtered.length > 0}
  <ol class="rows" aria-label={translate(locale, 'index.listAria')}>
    {#each filtered as record (record.id)}
      {@const categoriesOfRecord = dirsOf(record)}
      {@const isUpdatedSort = sort === 'sort-updated'}
      <li class="entry">
        <div class="entry__card" data-glass="surface" data-glass-glow>
          <!-- Stretched hit area for the whole card; tag chips sit above it. -->
          <a
            class="entry__link"
            href={record.href}
            data-cursor="signal"
            data-cursor-label={translate(locale, 'signals.open')}
            aria-label={titleOf(record)}
          ></a>
          <time
            class="entry__date num"
            datetime={(isUpdatedSort && record.updatedLabel ? record.updatedLabel : record.dateLabel).replaceAll('.', '-')}
            title={record.updatedLabel ? translate(locale, 'index.revisedOn', { date: record.updatedLabel }) : undefined}
          >
            {isUpdatedSort && record.updatedLabel ? record.updatedLabel : record.dateLabel}
          </time>
          <span class="entry__heading">
            <span class="entry__title">{titleOf(record)}</span>
            {#if categoriesOfRecord.length > 0}
              <span class="entry__category" title={categoriesOfRecord.join(' / ')}>
                {#each categoriesOfRecord as part, partIndex (partIndex)}
                  {#if partIndex > 0}<span class="entry__category-sep" aria-hidden="true">/</span>{/if}
                  <span class={partIndex < categoriesOfRecord.length - 1 ? 'entry__category-parent' : 'entry__category-leaf'}>
                    {dirText(part)}
                  </span>
                {/each}
              </span>
            {/if}
          </span>
          <span class="entry__reading num">
            {translate(locale, 'index.reading', { minutes: record.readingMinutes })}
          </span>
          <span class="entry__tags" data-entry-tags use:tagFit>
            {#each record.tags as tag (tag)}
              <a
                class="entry__tag pill-chip pill-chip--action"
                href={recordIndexTagHref(tag, locale)}
                onclick={(event) => onTagClick(event, tag)}
              >{tagText(tag)}</a>
            {/each}
            <span class="entry__tag entry__more pill-chip" hidden></span>
          </span>
          <span class="entry__arrow" aria-hidden="true">→</span>
        </div>
      </li>
    {/each}
  </ol>
{:else if records.length > 0}
  <div class="empty" data-glass="surface">
    <p class="empty__title">{translate(locale, 'index.emptyTitle')}</p>
    <p class="empty__hint">{translate(locale, 'index.emptyHint')}</p>
    {#if hasActiveFilters}
      <button type="button" class="page-pill pill-btn" onclick={resetFilters}>
        <span>{translate(locale, 'index.reset')}</span>
      </button>
    {/if}
  </div>
{/if}

<style>
  /* — view bar — */
  .viewbar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 12px;
  }

  .viewbar__switch {
    padding: 8px 12px 8px 14px;
    cursor: pointer;
    text-decoration: none;
  }

  .viewbar__icon {
    display: inline-flex;
    transition: transform var(--dur-base) var(--ease-out-expo);
  }

  .viewbar__switch:hover .viewbar__icon,
  .viewbar__switch:focus-visible .viewbar__icon {
    transform: translateX(3px);
  }

  /* — facets — */
  .tools {
    display: grid;
    gap: 12px;
    margin-top: var(--space-7);
  }

  .facet {
    display: grid;
    grid-template-columns: 56px minmax(0, 1fr);
    align-items: start;
    gap: 10px;
  }

  .facet__label {
    padding-top: 4px;
    color: var(--color-muted);
  }

  .facet__chips {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    min-width: 0;
  }

  .facet__chip {
    gap: 5px;
    cursor: pointer;
    appearance: none;
    transition:
      color var(--dur-quick) var(--ease-out-quart),
      border-color var(--dur-quick) var(--ease-out-quart),
      background-color var(--dur-quick) var(--ease-out-quart),
      box-shadow var(--dur-quick) var(--ease-out-quart),
      transform var(--dur-quick) var(--ease-out-quart);
  }

  .facet__chip:active {
    transform: translateY(0.5px) scale(0.97);
  }

  .facet__count {
    color: var(--color-muted);
    font-size: 0.82em;
    font-weight: 500;
    letter-spacing: 0;
  }

  .facet__chip.is-active {
    border-color: color-mix(in oklab, var(--color-klein-500) 55%, transparent);
    background-image: linear-gradient(
      180deg,
      color-mix(in oklab, var(--color-klein-500) 15%, var(--color-panel)) 0%,
      color-mix(in oklab, var(--color-klein-500) 9%, var(--color-panel-3)) 100%
    );
    color: var(--color-klein-600);
    box-shadow:
      inset 0 1px 0 var(--color-specular),
      0 2px 6px -2px color-mix(in oklab, var(--color-klein-500) 32%, transparent);
  }

  .facet__chip.is-active .facet__count {
    color: color-mix(in oklab, var(--color-klein-600) 72%, var(--color-muted));
  }

  @media (hover: hover) and (pointer: fine) {
    .facet__chip:hover {
      border-color: color-mix(in oklab, var(--color-klein-500) 34%, transparent);
      color: var(--color-klein-600);
    }
  }

  .tools__foot {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px 12px;
    padding-top: 2px;
  }

  .tools__count {
    color: var(--color-muted);
    font-variant-numeric: tabular-nums;
  }

  .tools__reset {
    padding: 7px 12px;
    cursor: pointer;
  }

  /* — result rows (same compact material as the archive timeline) — */
  .rows {
    display: grid;
    gap: 4px;
    margin: var(--space-6) 0 0;
    padding: 0;
    list-style: none;
  }

  .entry {
    min-width: 0;
  }

  .entry__card {
    position: relative;
    display: flex;
    align-items: center;
    gap: 16px;
    height: 50px;
    min-width: 0;
    padding: 0 14px 0 17px;
    border-radius: var(--radius-md);
    /* material: [data-glass='surface'] in styles/glass.css */
    transition:
      background-color var(--dur-base) var(--ease-out-quart),
      transform var(--dur-base) var(--ease-out-quart);
  }

  /* Stretched link: covers the card, sits beneath the tag buttons. */
  .entry__link {
    position: absolute;
    inset: 0;
    z-index: 1;
    border-radius: inherit;
  }

  .entry__link:focus-visible {
    outline-offset: -2px;
    border-radius: inherit;
  }

  .entry__date {
    flex: none;
    color: var(--color-muted);
    font-family: var(--font-ui);
    font-size: var(--fs-label);
    font-weight: 500;
    letter-spacing: 0.04em;
    white-space: nowrap;
    transition: transform var(--dur-base) var(--ease-out-quart);
  }

  .entry__heading {
    display: flex;
    flex: 0 1 auto;
    align-items: baseline;
    gap: 10px;
    min-width: 0;
    transition: transform var(--dur-base) var(--ease-out-quart);
  }

  .entry__title {
    min-width: 0;
    overflow: hidden;
    color: var(--color-ink);
    font-family: var(--font-cjk);
    font-size: 1.02rem;
    font-weight: 700;
    line-height: 1.3;
    letter-spacing: 0.01em;
    text-overflow: ellipsis;
    white-space: nowrap;
    transition: color var(--dur-quick) var(--ease-out-quart);
  }

  .entry__category {
    display: inline-flex;
    flex: none;
    align-items: baseline;
    gap: 4px;
    color: var(--color-muted);
    font-family: var(--font-ui);
    font-size: var(--fs-label);
    font-weight: 500;
    line-height: 1.3;
    letter-spacing: 0.04em;
    white-space: nowrap;
  }

  .entry__category-sep {
    color: var(--color-faint);
    font-weight: 400;
  }

  .entry__reading {
    flex: none;
    color: var(--color-muted);
    font-family: var(--font-ui);
    font-size: var(--fs-micro);
    font-weight: 500;
    letter-spacing: 0.04em;
    white-space: nowrap;
    transition: transform var(--dur-base) var(--ease-out-quart);
  }

  .entry__tags {
    display: flex;
    flex: 1 1 0;
    align-items: center;
    justify-content: flex-end;
    gap: 6px;
    min-width: 0;
    overflow: hidden;
    transition: transform var(--dur-base) var(--ease-out-quart);
  }

  .entry__tag {
    position: relative;
    z-index: 2;
    flex: none;
    /* material: .pill-chip in styles/shell.css */
  }

  .entry__tag[hidden] {
    display: none;
  }

  /* Hide the raw chips for the one frame before the fit pass runs. */
  :global(html.js) .entry__tags:not(.is-ready) .entry__tag {
    visibility: hidden;
  }

  .entry__more {
    color: var(--color-muted);
    font-variant-numeric: tabular-nums;
    letter-spacing: 0;
    pointer-events: none;
  }

  .entry__arrow {
    flex: none;
    color: var(--color-muted);
    font-family: var(--font-ui);
    font-size: 0.92rem;
    line-height: 1;
    transition:
      color var(--dur-quick) var(--ease-out-quart),
      transform var(--dur-base) var(--ease-out-expo);
  }

  @media (hover: hover) and (pointer: fine) {
    /* Hover nudge slides only the card's contents: the card surface and its
       stretched link (the locator box's target) stay put, so the outline
       never has to chase a moving rect and the hover hit area can't slide
       out from under the pointer. */
    .entry__card:has(.entry__link:hover) > :not(.entry__link),
    .entry__card:has(.entry__link:focus-visible) > :not(.entry__link) {
      /* tint: pointer-tracked glow from data-glass-glow in styles/glass.css */
      transform: translateX(4px);
    }

    .entry__card:has(.entry__link:hover) .entry__title,
    .entry__card:has(.entry__link:focus-visible) .entry__title {
      color: var(--color-klein-600);
    }

    .entry__card:has(.entry__link:hover) .entry__arrow,
    .entry__card:has(.entry__link:focus-visible) .entry__arrow {
      color: var(--color-klein-600);
      transform: translateX(7px);
    }
  }

  /* — empty state — */
  .empty {
    display: grid;
    justify-items: start;
    gap: 8px;
    margin-top: var(--space-6);
    padding: var(--space-6) var(--space-6);
    border-radius: var(--radius-lg);
    /* material: [data-glass='surface'] in styles/glass.css */
  }

  .empty__title {
    color: var(--color-ink);
    font-family: var(--font-cjk);
    font-size: 1.05rem;
    font-weight: 700;
  }

  .empty__hint {
    color: var(--color-muted);
    font-size: var(--fs-sm);
    line-height: 1.6;
  }

  .empty .pill-btn {
    margin-top: 6px;
    padding: 9px 14px;
    cursor: pointer;
  }

  @media (max-width: 639px) {
    .facet {
      grid-template-columns: minmax(0, 1fr);
      gap: 6px;
    }

    .facet__label {
      padding-top: 0;
    }

    .entry__card {
      gap: 8px;
      height: 46px;
      padding: 0 10px 0 12px;
    }

    .entry__date {
      font-size: 0.68rem;
    }

    .entry__heading {
      gap: 6px;
    }

    .entry__title {
      font-size: 0.95rem;
    }

    .entry__category {
      gap: 3px;
      font-size: 0.66rem;
    }

    /* Narrow cards keep only the leaf category so tags still have room. */
    .entry__category-parent,
    .entry__category-sep,
    .entry__reading {
      display: none;
    }

    .entry__tags {
      gap: 4px;
    }

    .empty {
      padding: var(--space-5);
    }
  }
</style>