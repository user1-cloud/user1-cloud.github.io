<script lang="ts">
  import { onMount } from 'svelte';
  import { t } from '@/i18n';
  import { hydrateUi } from '@/state/ui.svelte';

  onMount(() => {
    hydrateUi();
  });
</script>

<a class="skip-link" href="#main">{t('a11y.skip')}</a>
