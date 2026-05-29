import { defineConfig } from 'vite';

export default defineConfig({
  // Site is fully static; data lives in /public/data and is copied as-is.
  base: './',
  build: {
    outDir: 'dist',
    sourcemap: false,
  },
});
