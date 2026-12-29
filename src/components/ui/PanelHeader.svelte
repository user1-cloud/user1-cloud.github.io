<script lang="ts">
  import Icon from './Icon.svelte';
  import MosaicThumb from './MosaicThumb.svelte';
  import ToolButton from './ToolButton.svelte';

  interface Props {
    title: string;
    headingId?: string;
    /** Panel body open state (drives aria-expanded + chevron). */
    open: boolean;
    /** Compact density (drives aria-pressed on the grid button). */
    compact: boolean;
    /** Copy-button success state (icon swaps to a check for 1.6s). */
    copied: boolean;
    labels: { copy: string; copyDone: string; density: string };
    onToggle: () => void;
    onCopy: () => void;
    onDensity: () => void;
  }

  let {
    title,
    headingId = 'showcase-title',
    open,
    compact,
    copied,
    labels,
    onToggle,
    onCopy,
    onDensity,
  }: Props = $props();
</script>

<div class="head">
  <h2 class="head__heading" id={headingId}>
    <button type="button" class="head__toggle" aria-expanded={open} aria-controls="showcase-body" onclick={onToggle}>
      <span class="head__avatar" aria-hidden="true">
        <MosaicThumb seed={9001} />
        <span class="head__dot"></span>
      </span>
      <span class="head__title">{title}</span>
      <span class="head__chev" aria-hidden="true">
        <Icon name="chevron-down" size={12} stroke={1.6} />
      </span>
    </button>
  </h2>
  <div class="head__tools">
    <ToolButton
      variant="outline"
      icon={copied ? 'check' : 'link'}
      label={copied ? labels.copyDone : labels.copy}
      onclick={onCopy}
    />
    <ToolButton variant="outline" icon="grid" label={labels.density} pressed={compact} onclick={onDensity} />
  </div>
</div>

<style>
  .head {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
    gap: 12px;
    min-height: 34px;
  }

  .head__heading {
    display: flex;
    align-items: center;
    min-width: 0;
    font-size: inherit;
    font-weight: inherit;
  }

  .head__toggle {
    display: inline-flex;
    align-items: center;
    gap: 12px;
    min-height: 34px;
    min-width: 0;
    padding: 2px 6px 2px 2px;
    border-radius: var(--radius-pill);
    color: var(--color-ink);
    transition: background-color var(--dur-quick) var(--ease-out-quart);
  }

  .head__avatar {
    position: relative;
    display: block;
    width: 34px;
    height: 34px;
    flex: none;
    overflow: hidden;
    border-radius: 50%;
    box-shadow: var(--shadow-raise);
    transition: transform var(--dur-quick) var(--ease-out-quart);
  }

  .head__avatar :global(.thumb) {
    border-radius: 50%;
  }

  .head__dot {
    position: absolute;
    top: 8px;
    right: 8px;
    width: 5px;
    height: 5px;
    border-radius: 50%;
    background-color: var(--color-klein-500);
  }

  .head__title {
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
    font-size: var(--fs-body);
    font-weight: 700;
    line-height: 1.1;
    letter-spacing: 0.01em;
    color: var(--color-ink);
  }

  .head__chev {
    display: inline-flex;
    flex: none;
    color: var(--color-muted);
    transition: transform var(--dur-quick) var(--ease-out-quart);
  }

  .head__toggle[aria-expanded='false'] .head__chev {
    transform: rotate(-90deg);
  }

  .head__tools {
    display: inline-flex;
    align-items: center;
    gap: 8px;
  }

  @media (hover: hover) and (pointer: fine) {
    .head__toggle:hover {
      background-color: var(--color-hover);
      cursor: pointer;
    }

    .head__toggle:hover .head__avatar {
      transform: scale(1.05);
    }
  }

  .head__toggle:active .head__avatar {
    transform: scale(0.96);
  }
</style>
