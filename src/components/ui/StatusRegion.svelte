<script lang="ts">
  import { onMount } from 'svelte';
  import { hydrateUi, ui } from '@/state/ui.svelte';

  onMount(() => {
    hydrateUi();
  });

  const statusText = $derived(ui.live && ui.live.tone === 'status' ? ui.live.text : '');
  const alertText = $derived(ui.live && ui.live.tone === 'alert' ? ui.live.text : '');

  /* The toast lives for one animation cycle (1.9s) and is then cleared. */
  $effect(() => {
    const toast = ui.toast;
    if (!toast) return;
    const id = toast.id;
    const timer = window.setTimeout(() => {
      if (ui.toast?.id === id) ui.toast = null;
    }, 1950);
    return () => window.clearTimeout(timer);
  });
</script>

<!-- polite channel: language / theme / copy feedback (not `aria-hidden`) -->
<div class="sr-only" role="status" aria-live="polite" aria-atomic="true">{statusText}</div>

<!-- assertive channel: failures only -->
<div class="sr-only" role="alert">{alertText}</div>

<!-- visual toast: aria-hidden so nothing is announced twice (ux E.6) -->
{#if ui.toast}
  {#key ui.toast.id}
    <div class="toast" aria-hidden="true">{ui.toast.text}</div>
  {/key}
{/if}

<style>
  .toast {
    position: fixed;
    bottom: var(--space-7);
    left: 50%;
    z-index: var(--z-toast);
    max-width: min(82vw, 420px);
    padding: 10px 18px;
    border-radius: var(--radius-pill);
    background-color: var(--color-ink);
    color: var(--color-on-ink);
    font-size: var(--fs-sm);
    line-height: 1.4;
    box-shadow: var(--shadow-raise);
    pointer-events: none;
    transform: translateX(-50%);
    animation: toast-cycle 1900ms var(--ease-out-quart) both;
  }

  @keyframes toast-cycle {
    0% {
      opacity: 0;
      transform: translate3d(-50%, 8px, 0);
    }
    8%,
    84% {
      opacity: 1;
      transform: translate3d(-50%, 0, 0);
    }
    100% {
      opacity: 0;
      transform: translate3d(-50%, 0, 0);
    }
  }

  /* Phones: the bottom dock sits at the bottom edge, so lift the toast above it
     (dock = 12px offset + 50px tall + 12px breathing gap). */
  @media (max-width: 1023px) {
    .toast {
      bottom: calc(74px + env(safe-area-inset-bottom, 0px));
    }
  }
</style>
