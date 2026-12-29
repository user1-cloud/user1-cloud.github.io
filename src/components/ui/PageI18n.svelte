<script lang="ts">
  import { onMount } from 'svelte';
  import { translate, type MessageKey } from '@/i18n';
  import { hydrateUi, ui } from '@/state/ui.svelte';

  const ATTR_TARGETS: Array<[string, string]> = [
    ['data-i18n-aria-label', 'aria-label'],
    ['data-i18n-cursor-label', 'data-cursor-label'],
    ['data-i18n-title', 'title'],
  ];

  const parseParams = (raw: string | undefined): Record<string, string | number> | undefined => {
    if (!raw) return undefined;
    try {
      const value = JSON.parse(raw);
      return value && typeof value === 'object' ? value : undefined;
    } catch {
      return undefined;
    }
  };

  let mounted = $state(false);

  function apply(root: ParentNode = document) {
    const locale = ui.locale;

    root.querySelectorAll<HTMLElement>('[data-i18n]').forEach((el) => {
      const key = el.dataset.i18n as MessageKey | undefined;
      if (!key) return;
      el.textContent = translate(locale, key, parseParams(el.dataset.i18nParams));
    });

    root.querySelectorAll<HTMLElement>('[data-bilingual]').forEach((el) => {
      const { zh, en, zhLang, enLang } = el.dataset;
      const value = locale === 'en' ? (en ?? zh) : (zh ?? en);
      if (value != null) el.textContent = value;
      const lang = locale === 'en' ? enLang : zhLang;
      if (lang) el.setAttribute('lang', lang);
      else el.removeAttribute('lang');
    });

    for (const [dataAttr, targetAttr] of ATTR_TARGETS) {
      root.querySelectorAll<HTMLElement>(`[${dataAttr}]`).forEach((el) => {
        const key = el.getAttribute(dataAttr) as MessageKey | null;
        if (!key) return;
        el.setAttribute(targetAttr, translate(locale, key, parseParams(el.dataset.i18nParams)));
      });
    }
  }

  onMount(() => {
    hydrateUi();
    mounted = true;
    apply();
  });

  $effect(() => {
    if (!mounted) return;
    void ui.locale;
    apply();
  });
</script>