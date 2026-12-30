/**
 * Fit as many tag chips as the remaining card width allows. The tags region
 * takes whatever space is left after date / title / category / reading / arrow;
 * chips are revealed from left to right and the rest collapse into a `+N` chip.
 *
 * Shared by the static archive timeline (`.entry__tags` markup rendered by
 * `archive/index.astro`) and the interactive record index island
 * (`RecordIndex.svelte`), which re-renders its rows as filters change.
 */

const FIT_EPSILON = 0.5;

export function updateTagFit(host: HTMLElement): void {
  const chips = Array.from(host.querySelectorAll<HTMLElement>('.entry__tag:not(.entry__more)'));
  const more = host.querySelector<HTMLElement>('.entry__more');
  if (chips.length === 0) {
    host.classList.add('is-ready');
    return;
  }

  chips.forEach((chip) => {
    chip.hidden = false;
  });
  if (more) {
    more.hidden = false;
    more.textContent = `+${chips.length}`;
  }

  const widths = chips.map((chip) => chip.getBoundingClientRect().width);
  const moreWidth = more ? more.getBoundingClientRect().width : 0;
  const gap = Number.parseFloat(getComputedStyle(host).columnGap) || 0;
  const available = host.clientWidth + FIT_EPSILON;

  const totalAll = widths.reduce((sum, width, index) => sum + width + (index > 0 ? gap : 0), 0);
  if (totalAll <= available) {
    if (more) more.hidden = true;
    host.classList.add('is-ready');
    return;
  }

  let shown = 0;
  if (more) {
    // Reserve room for the `+N` chip and fit the longest prefix that leaves it visible.
    let used = 0;
    for (let count = 1; count < widths.length; count++) {
      used += (count > 1 ? gap : 0) + widths[count - 1]!;
      if (used + gap + moreWidth <= available) shown = count;
      else break;
    }
    if (shown > 0) {
      more.textContent = `+${widths.length - shown}`;
      more.hidden = false;
    } else if (moreWidth <= available) {
      more.textContent = `+${widths.length}`;
      more.hidden = false;
    } else {
      more.hidden = true;
    }
  } else {
    let used = 0;
    for (let index = 0; index < widths.length; index++) {
      used += (index > 0 ? gap : 0) + widths[index]!;
      if (used > available) break;
      shown = index + 1;
    }
  }

  chips.forEach((chip, index) => {
    chip.hidden = index >= shown;
  });
  host.classList.add('is-ready');
}

/* — Static pages: observe every host rendered by Astro — */

export function observeStaticTagFit(selector = '[data-entry-tags]'): () => void {
  const hosts = Array.from(document.querySelectorAll<HTMLElement>(selector));
  if (hosts.length === 0) return () => {};

  const runAll = () => hosts.forEach((host) => updateTagFit(host));
  runAll();

  let observer: ResizeObserver | null = null;
  if (typeof ResizeObserver !== 'undefined') {
    observer = new ResizeObserver((entries) => {
      for (const entry of entries) updateTagFit(entry.target as HTMLElement);
    });
    hosts.forEach((host) => observer!.observe(host));
  }

  document.fonts?.ready.then(runAll).catch(() => {});
  return () => observer?.disconnect();
}

/* — Svelte islands: per-row action + global refit (locale switches) — */

const tracked = new Set<HTMLElement>();

export function tagFit(node: HTMLElement): { destroy(): void } {
  tracked.add(node);
  const run = () => updateTagFit(node);
  run();
  let observer: ResizeObserver | null = null;
  if (typeof ResizeObserver !== 'undefined') {
    observer = new ResizeObserver(run);
    observer.observe(node);
  }
  const frame = requestAnimationFrame(run);
  return {
    destroy() {
      tracked.delete(node);
      observer?.disconnect();
      cancelAnimationFrame(frame);
    },
  };
}

export function refitAllTags(): void {
  tracked.forEach((node) => {
    if (node.isConnected) updateTagFit(node);
  });
}