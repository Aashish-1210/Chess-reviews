import { defineConfig } from 'vite';

// Netlify sets REPOSITORY_URL for sites connected to a repository. VITE_SOURCE_URL is for anywhere else.
const sourceUrl = process.env.REPOSITORY_URL ?? process.env.VITE_SOURCE_URL ?? '';

// Relative base so the built site works from any host or sub-folder.
export default defineConfig({
  base: './',
  define: { __SOURCE_URL__: JSON.stringify(sourceUrl) },
  test: { include: ['tests/**/*.test.ts'] },
} as any);
