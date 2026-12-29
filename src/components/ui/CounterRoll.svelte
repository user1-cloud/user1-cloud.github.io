<script lang="ts">
  import { onMount } from 'svelte';
  import { prefersReducedMotion } from '@/lib/motion';

  interface Props {
    /** Reading such as `46°12′N` or `ELEV 240` — numbers only, never translated. */
    value: string;
    class?: string;
  }

  let { value, class: className = '' }: Props = $props();

  const DIGITS = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'] as const;

  let root = $state<HTMLSpanElement | null>(null);

  const parts = $derived(
    Array.from(value).map((char, index) => ({
      char,
      index,
      digit: /[0-9]/.test(char) ? Number(char) : null,
    })),
  );

  onMount(() => {
    if (prefersReducedMotion() || !root) return;
    // SSR renders the final value; rewinding for one frame lets the strips roll in.
    root.classList.add('roll--reset');
    requestAnimationFrame(() => {
      requestAnimationFrame(() => root?.classList.remove('roll--reset'));
    });
  });
</script>

<span class="roll {className}" bind:this={root} aria-hidden="true">
  {#each parts as part (part.index)}
    {#if part.digit !== null}
      <span class="roll__col">
        <span class="roll__strip" style="--d: {part.digit}; --i: {part.index}">
          {#each DIGITS as digit (digit)}
            <span class="roll__d">{digit}</span>
          {/each}
        </span>
      </span>
    {:else if part.char === ' '}
      <span class="roll__space"></span>
    {:else}
      <span class="roll__ch">{part.char}</span>
    {/if}
  {/each}
</span>
<span class="sr-only">{value}</span>

<style>
  .roll {
    display: inline-flex;
    align-items: center;
    font-variant-numeric: tabular-nums;
    font-feature-settings: 'tnum' 1;
  }

  .roll__col {
    display: inline-block;
    height: 1em;
    line-height: 1em;
    overflow: hidden;
  }

  .roll__strip {
    display: flex;
    flex-direction: column;
    transform: translateY(calc(var(--d, 0) * -1em));
    transition: transform 700ms var(--ease-out-expo) calc(var(--i, 0) * 45ms);
  }

  .roll__d,
  .roll__ch {
    display: block;
    height: 1em;
    line-height: 1em;
  }

  .roll__space {
    display: inline-block;
    width: 0.32em;
  }

  .roll--reset .roll__strip {
    transform: translateY(0);
    transition: none;
  }

  @media (prefers-reduced-motion: reduce) {
    .roll__strip {
      transition: none;
    }
  }
</style>
