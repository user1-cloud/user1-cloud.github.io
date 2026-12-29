// @ts-check
import { defineConfig } from 'astro/config';
import svelte from '@astrojs/svelte';

// https://astro.build/config
export default defineConfig({
  site: 'https://user1-cloud.github.io',
  integrations: [svelte()],
  devToolbar: { enabled: false },
  build: {
    // Inline tiny stylesheets to cut render-blocking requests.
    inlineStylesheets: 'auto',
  },
  vite: {
    build: {
      cssCodeSplit: true,
    },
  },
});
