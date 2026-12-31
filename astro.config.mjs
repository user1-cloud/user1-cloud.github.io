// @ts-check
import { defineConfig } from 'astro/config';
import svelte from '@astrojs/svelte';
import { generateSubset } from './scripts/subset-fonts.mjs';

/**
 * Rebuilds the CJK font subset (src/assets/fonts/noto-sans-sc-subset.woff2)
 * before every dev server / build, so newly added text is always covered by
 * the self-hosted Noto Sans SC variable font.
 */
const siteFontSubset = {
  name: 'site-font-subset',
  hooks: {
    'astro:config:setup': async () => {
      await generateSubset();
    },
  },
};

// https://astro.build/config
export default defineConfig({
  site: 'https://user1-cloud.github.io',
  // URL-based locales: Chinese keeps the unprefixed routes (existing URLs stay
  // valid), English lives under /en/... . Pages are rendered per locale at build
  // time, each with its own <html lang> and hreflang alternates.
  i18n: {
    defaultLocale: 'zh',
    locales: ['zh', 'en'],
    routing: { prefixDefaultLocale: false },
  },
  integrations: [svelte(), siteFontSubset],
  devToolbar: { enabled: false },
  // Astro's ClientRouter prefetches every same-origin link as soon as it enters
  // the viewport (works on touch too, where hover never fires). The prefetched
  // HTML lands in the HTTP cache; with the short fresh window from public/_headers
  // a click reuses it instead of waiting for a round trip.
  prefetch: {
    prefetchAll: true,
    defaultStrategy: 'viewport',
  },
  build: {
    // Inline every stylesheet into the HTML. Astro's router waits for the next
    // page's <link rel="stylesheet"> to load before swapping (to avoid a flash
    // of unstyled content), which costs one full round trip on the first visit
    // to each page. With the CSS already inside the (prefetched) HTML there is
    // nothing left to wait for on navigation.
    inlineStylesheets: 'always',
  },
  vite: {
    build: {
      cssCodeSplit: true,
    },
  },
});
