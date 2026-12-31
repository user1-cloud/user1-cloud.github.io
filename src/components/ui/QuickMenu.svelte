<script lang="ts">
  let { locale = 'zh' }: { locale?: Locale } = $props();
  function switchLocale(): void { window.location.href = switchLocalePath(window.location.pathname, window.location.search, window.location.hash); }
  import { translate, type Locale } from '@/i18n';
  import { switchLocalePath } from '@/i18n/paths';
  import {
    closeMenu,
    copyPageLink,
    goToTop,
    openMenu,
      toggleTheme,
  } from '@/state/actions';
  import { ui } from '@/state/ui.svelte';
  import Icon from './Icon.svelte';

  let triggerEl = $state<HTMLButtonElement | null>(null);
  let menuEl = $state<HTMLDivElement | null>(null);

  const itemList = (): HTMLElement[] =>
    menuEl ? Array.from(menuEl.querySelectorAll<HTMLElement>('[role^="menuitem"]')) : [];

  function focusItem(index: number): void {
    const list = itemList();
    if (!list.length) return;
    const next = ((index % list.length) + list.length) % list.length;
    list[next]?.focus();
  }

  function toggle(): void {
    if (ui.menuOpen) closeMenu();
    else {
      openMenu();
      queueMicrotask(() => focusItem(0));
    }
  }

  function onTriggerKeydown(event: KeyboardEvent): void {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      openMenu();
      queueMicrotask(() => focusItem(event.key === 'ArrowUp' ? -1 : 0));
    }
  }

  function onMenuKeydown(event: KeyboardEvent): void {
    const list = itemList();
    if (!list.length) return;
    const active = document.activeElement as HTMLElement | null;
    const index = active ? list.indexOf(active) : -1;

    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        focusItem(index + 1);
        break;
      case 'ArrowUp':
        event.preventDefault();
        focusItem(index - 1);
        break;
      case 'Home':
        event.preventDefault();
        focusItem(0);
        break;
      case 'End':
        event.preventDefault();
        focusItem(list.length - 1);
        break;
      case 'Tab':
        // leaving the menu closes it; focus continues naturally
        closeMenu();
        break;
      default:
        break;
    }
  }

  /** Close, run the command, then hand focus back to the trigger. */
  function command(run: () => void | Promise<unknown>): () => void {
    return () => {
      closeMenu();
      void run();
      triggerEl?.focus({ preventScroll: true });
    };
  }

  /* Focus management + outside pointer dismissal while the menu is open. */
  $effect(() => {
    if (!ui.menuOpen || !menuEl) return;
    focusItem(0);

    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (menuEl?.contains(target) || triggerEl?.contains(target)) return;
      closeMenu();
    };

    const onKeydown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeMenu();
        triggerEl?.focus({ preventScroll: true });
      }
    };

    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeydown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeydown);
    };
  });
</script>

<div class="qm">
  <button
    type="button"
    class="qm__trigger js-only"
    id="qm-trigger"
    bind:this={triggerEl}
    aria-haspopup="menu"
    aria-expanded={ui.menuOpen}
    aria-controls="quick-menu"
    aria-label={translate(locale, 'a11y.quickMenu')}
    onclick={toggle}
    onkeydown={onTriggerKeydown}
  >
    <Icon name="plus" size={14} stroke={1.8} />
  </button>

  {#if ui.menuOpen}
    <div
      class="qm__menu"
      id="quick-menu"
      role="menu"
      tabindex="-1"
      aria-labelledby="qm-trigger"
      bind:this={menuEl}
      onkeydown={onMenuKeydown}
    >
      <button
        type="button"
        role="menuitem"
        tabindex="-1"
        class="qm__item"
        onclick={command(copyPageLink)}
      >
        <span class="qm__icon" aria-hidden="true"><Icon name="link" size={16} stroke={1.4} /></span>
        <span class="qm__label lbl">{translate(locale, 'menu.copyLink')}</span>
      </button>

      <button
        type="button"
        role="menuitemcheckbox"
        aria-checked={ui.theme === 'void'}
        tabindex="-1"
        class="qm__item"
        onclick={command(toggleTheme)}
      >
        <span class="qm__icon" aria-hidden="true">
          <Icon name={ui.theme === 'void' ? 'sun' : 'moon'} size={16} stroke={1.4} />
        </span>
        <span class="qm__label lbl">{translate(locale, 'menu.theme')}</span>
        <span class="qm__check" aria-hidden="true">
          {#if ui.theme === 'void'}<Icon name="check" size={14} stroke={1.6} />{/if}
        </span>
      </button>

      <button
        type="button"
        role="menuitemcheckbox"
        aria-checked={locale === 'en'}
        tabindex="-1"
        class="qm__item"
        onclick={command(switchLocale)}
      >
        <span class="qm__icon" aria-hidden="true">
          <Icon name="cloud" size={16} stroke={1.4} />
        </span>
        <span class="qm__label lbl">{translate(locale, 'menu.lang')}</span>
        <span class="qm__check" aria-hidden="true">
          {#if locale === 'en'}<Icon name="check" size={14} stroke={1.6} />{/if}
        </span>
      </button>

      <button
        type="button"
        role="menuitem"
        tabindex="-1"
        class="qm__item"
        onclick={command(goToTop)}
      >
        <span class="qm__icon" aria-hidden="true">
          <Icon name="arrow-up" size={16} stroke={1.4} />
        </span>
        <span class="qm__label lbl">{translate(locale, 'menu.top')}</span>
      </button>
    </div>
  {/if}
</div>

<style>
  .qm {
    position: relative;
    display: inline-flex;
  }

  .qm__trigger {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 30px;
    height: 30px;
    border-radius: var(--radius-pill);
    background-color: var(--color-ink);
    color: var(--color-on-ink);
    box-shadow: var(--shadow-raise);
    transform: translate3d(var(--mx, 0px), var(--my, 0px), 0) scale(var(--qm-scale, 1));
    transition-property: transform, background-color;
    transition-duration: var(--dur-quick);
    transition-timing-function: var(--ease-out-quart);
  }

  /* 44px hit area on touch-ish pointers (ux D.3) */
  .qm__trigger::before {
    content: '';
    position: absolute;
    top: 50%;
    left: 50%;
    width: 44px;
    height: 44px;
    transform: translate(-50%, -50%);
    border-radius: var(--radius-pill);
  }

  .qm__trigger :global(.icon) {
    transition: transform var(--dur-base) var(--ease-out-expo);
  }

  .qm__trigger[aria-expanded='true'] :global(.icon) {
    transform: rotate(45deg);
  }

  /* M9 · one-shot ring on press / open */
  .qm__trigger::after {
    content: '';
    position: absolute;
    inset: 0;
    border-radius: inherit;
    pointer-events: none;
    box-shadow: 0 0 0 1px var(--color-klein-500);
    opacity: 0;
  }

  .qm__trigger[aria-expanded='true']::after {
    animation: qm-ring 600ms var(--ease-out-expo) both;
  }

  @keyframes qm-ring {
    from {
      opacity: 0.5;
      transform: scale(0.8);
    }
    to {
      opacity: 0;
      transform: scale(1.6);
    }
  }

  .qm__trigger:focus-visible {
    outline: none;
    box-shadow:
      0 0 0 2px var(--color-paper),
      0 0 0 4px var(--color-focus);
  }

  @media (hover: hover) and (pointer: fine) {
    .qm__trigger:hover {
      --qm-scale: 1.06;
      cursor: pointer;
    }
  }

  .qm__trigger:active {
    --qm-scale: 0.94;
    transition-duration: var(--dur-press);
  }

  .qm__menu {
    position: absolute;
    top: calc(100% + 10px);
    right: 0;
    z-index: var(--z-menu);
    display: grid;
    gap: 2px;
    min-width: 232px;
    padding: 6px;
    border: 1px solid var(--color-glass-stroke);
    border-radius: var(--radius-lg);
    background-color: color-mix(in oklab, var(--color-panel) 44%, transparent);
    backdrop-filter: blur(30px) saturate(190%);
    box-shadow:
      var(--shadow-panel),
      0 26px 52px -30px color-mix(in oklab, var(--color-ink) 62%, transparent);
    animation: menu-in var(--dur-base) var(--ease-out-expo) both;
  }

  @keyframes menu-in {
    from {
      opacity: 0;
      transform: translate3d(0, -8px, 0);
    }
    to {
      opacity: 1;
      transform: translate3d(0, 0, 0);
    }
  }

  .qm__item {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 40px;
    padding: 0 10px;
    border-radius: var(--radius-md);
    color: var(--color-muted);
    text-align: left;
    transition-property: background-color, color;
    transition-duration: var(--dur-quick);
    transition-timing-function: var(--ease-out-quart);
  }

  .qm__icon {
    display: inline-flex;
    flex: none;
    transition: transform var(--dur-quick) var(--ease-out-quart);
  }

  .qm__label {
    flex: 1 1 auto;
    color: inherit;
  }

  .qm__check {
    display: inline-flex;
    flex: none;
    color: var(--color-klein-600);
  }

  .qm__item:hover,
  .qm__item:focus-visible {
    background-color: var(--color-hover);
    color: var(--color-ink);
    cursor: pointer;
  }

  .qm__item:hover .qm__icon,
  .qm__item:focus-visible .qm__icon {
    transform: translateX(-2px);
  }

  .qm__item:active {
    background-color: color-mix(in oklab, var(--color-ink) 10%, transparent);
  }
</style>
