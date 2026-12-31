<script lang="ts">
  import Icon from './Icon.svelte';
  import type { ToolButtonProps } from './types';

  let {
    label,
    icon,
    text,
    variant = 'rail',
    pressed,
    asSwitch = false,
    expanded,
    controls,
    haspopup,
    current = false,
    disabled = false,
    href,
    target,
    rel,
    hreflang,
    onclick,
    class: className = '',
  }: ToolButtonProps = $props();

  const iconSize = $derived(variant === 'outline' ? 14 : 20);
  const iconStroke = $derived(variant === 'outline' ? 1.4 : 1.5);
</script>

{#snippet inner()}
  {#if icon}
    <Icon name={icon} size={iconSize} stroke={iconStroke} />
  {/if}
  {#if text}
    <span class="tool__text">{text}</span>
  {/if}
{/snippet}

{#if href}
  <a
    class="tool tool--{variant} {className}"
    {href}
    {target}
    {rel}
    hreflang={hreflang}
    aria-label={label}
    aria-current={current ? 'page' : undefined}
    tabindex={disabled ? -1 : undefined}
    aria-disabled={disabled ? 'true' : undefined}
    {onclick}
  >
    {@render inner()}
  </a>
{:else}
  <button
    type="button"
    class="tool tool--{variant} {className}"
    aria-label={label}
    aria-pressed={!asSwitch && pressed !== undefined ? pressed : undefined}
    role={asSwitch ? 'switch' : undefined}
    aria-checked={asSwitch && pressed !== undefined ? pressed : undefined}
    aria-expanded={expanded}
    aria-controls={controls}
    aria-haspopup={haspopup}
    aria-current={current ? 'page' : undefined}
    aria-disabled={disabled ? 'true' : undefined}
    tabindex={disabled ? -1 : undefined}
    {onclick}
  >
    {@render inner()}
  </button>
{/if}

<style>
  .tool {
    position: relative;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: none;
    color: var(--color-muted);
    background-color: transparent;
    border: 1px solid transparent;
    border-radius: var(--radius-pill);
    cursor: pointer;
    transition-property: color, background-color, border-color, transform;
    transition-duration: var(--dur-quick);
    transition-timing-function: var(--ease-out-quart);
  }

  /* 44 × 44 hit area on top of the (smaller) painted circle — ux D.3 */
  .tool::before {
    content: '';
    position: absolute;
    top: 50%;
    left: 50%;
    width: 44px;
    height: 44px;
    transform: translate(-50%, -50%);
    border-radius: inherit;
  }

  .tool--rail {
    width: 32px;
    height: 32px;
  }

  .tool--outline {
    width: 28px;
    height: 28px;
    border-color: var(--color-line-strong);
  }

  .tool--pill {
    height: 24px;
    min-width: 44px;
    padding: 0 10px;
    border-color: var(--color-line-strong);
    color: var(--color-ink);
  }

  .tool__text {
    font-size: var(--fs-micro);
    font-weight: 600;
    line-height: 1;
    letter-spacing: 0.06em;
  }

  @media (hover: hover) and (pointer: fine) {
    .tool:not([aria-disabled='true']):hover {
      color: var(--color-ink);
      background-color: var(--color-hover);
    }

    .tool--outline:not([aria-disabled='true']):hover {
      color: var(--color-klein-600);
      background-color: var(--color-klein-tint);
      border-color: color-mix(in oklab, var(--color-klein-500) 42%, transparent);
    }
  }

  .tool:not([aria-disabled='true']):active {
    transform: scale(0.94);
    transition-duration: var(--dur-press);
  }

  .tool[aria-pressed='true'],
  .tool[aria-checked='true'] {
    color: var(--color-klein-600);
    background-color: var(--color-klein-tint);
    border-color: color-mix(in oklab, var(--color-klein-500) 42%, transparent);
  }

  .tool[aria-current='page'] {
    color: var(--color-ink);
  }

  .tool[aria-disabled='true'] {
    opacity: 0.45;
    cursor: not-allowed;
    pointer-events: none;
  }
</style>
