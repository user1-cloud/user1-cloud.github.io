<script lang="ts">
  import { onDestroy } from 'svelte';
  import Icon from './Icon.svelte';
  import type { StationChannel } from '@/content/station';
  import { translate, type Locale } from '@/i18n';
  import { copyText, isBrowser, promptCopy } from '@/lib/platform';
  import { announce } from '@/state/actions';

  let { channels, locale = 'zh' }: { channels: StationChannel[]; locale?: Locale } = $props();

  /** 信道名称按当前界面语言取用，英文界面缺失时回退中文。 */
  const channelLabel = (channel: StationChannel): string =>
    locale === 'en' && channel.labelEn ? channel.labelEn : channel.label;

  let copiedId = $state('');
  let timer = 0;

  onDestroy(() => {
    if (isBrowser) window.clearTimeout(timer);
  });

  async function copyChannel(channel: StationChannel): Promise<void> {
    if (!channel.copy) return;
    const result = await copyText(channel.copy);
    if (result === 'copied') {
      announce(translate(locale, 'about.channelCopied', { label: channelLabel(channel) }));
      copiedId = channel.id;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        copiedId = '';
      }, 1800);
      return;
    }
    promptCopy(channel.copy, translate(locale, 'about.channelCopyPrompt', { label: channelLabel(channel) }));
    announce(translate(locale, 'about.channelCopyFailed'), { tone: 'alert', visual: true });
  }
</script>

{#if channels.length > 0}
  <ul class="channels" aria-label={translate(locale, 'about.channelsAria')}>
    {#each channels as channel (channel.id)}
      <li>
        {#if channel.href}
          <a
            class="channel pill-btn"
            href={channel.href}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={channelLabel(channel)}
            title={channelLabel(channel)}
          >
            <Icon name={channel.icon} size={19} />
          </a>
        {:else if channel.copy}
          <button
            type="button"
            class={['channel', 'pill-btn', { 'is-copied': copiedId === channel.id }]}
            aria-label={translate(locale, 'about.channelCopy', { label: channelLabel(channel) })}
            title={translate(locale, 'about.channelCopy', { label: channelLabel(channel) })}
            onclick={() => copyChannel(channel)}
          >
            {#if copiedId === channel.id}
              <Icon name="check" size={19} />
            {:else}
              <Icon name={channel.icon} size={19} />
            {/if}
            <span class="channel__tip" aria-hidden="true">{translate(locale, 'about.copiedShort')}</span>
          </button>
        {/if}
      </li>
    {/each}
  </ul>
{/if}

<style>
  .channels {
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
    margin: var(--space-6) 0 0;
    padding: 0;
    list-style: none;
  }

  .channel {
    position: relative;
    display: grid;
    place-items: center;
    width: 42px;
    height: 42px;
    padding: 0;
    /* material: .pill-btn in styles/shell.css, worn as a 42px disc */
    border-radius: 50%;
    overflow: visible; /* keep the copied tooltip outside the disc */
    color: var(--color-ink-2);
    cursor: pointer;
    transition:
      color 180ms ease,
      box-shadow var(--dur-quick) var(--ease-out-quart),
      border-color var(--dur-quick) var(--ease-out-quart),
      background-image var(--dur-quick) var(--ease-out-quart),
      transform 180ms var(--ease-out-expo);
  }

  /* the sheen sweep needs clipping to its shape — skip it on the round disc */
  .channel::after {
    display: none;
  }

  .channel:focus-visible {
    outline: 2px solid var(--color-focus);
    outline-offset: 2px;
  }

  .channel.is-copied {
    border-color: var(--color-klein-500);
    background-image: linear-gradient(
      180deg,
      color-mix(in oklab, var(--color-klein-400) 12%, var(--color-panel)) 0%,
      color-mix(in oklab, var(--color-klein-400) 20%, var(--color-panel-3)) 100%
    );
    color: var(--color-klein-600);
  }

  .channel__tip {
    position: absolute;
    bottom: calc(100% + 8px);
    left: 50%;
    padding: 4px 9px;
    border-radius: var(--radius-pill);
    background-color: var(--color-ink);
    color: var(--color-on-ink);
    font-family: var(--font-ui);
    font-size: var(--fs-micro);
    font-weight: 600;
    line-height: 1.4;
    white-space: nowrap;
    pointer-events: none;
    opacity: 0;
    transform: translate(-50%, 4px);
    transition:
      opacity 160ms ease,
      transform 160ms var(--ease-out-expo);
  }

  .channel.is-copied .channel__tip {
    opacity: 1;
    transform: translate(-50%, 0);
  }

  @media (hover: hover) and (pointer: fine) {
    .channel:hover {
      color: var(--color-klein-600);
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .channel,
    .channel__tip {
      transition: none;
    }
  }
</style>
