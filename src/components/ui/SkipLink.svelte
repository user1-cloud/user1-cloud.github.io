<script lang="ts">
  import { onMount } from 'svelte';
  import { translate, type Locale } from '@/i18n';
  import { hydrateUi } from '@/state/ui.svelte';

  let { locale = 'zh' }: { locale?: Locale } = $props();

  onMount(() => {
    hydrateUi();
  });
</script>

<a class="skip-link" href="#main">{translate(locale, 'a11y.skip')}</a>
