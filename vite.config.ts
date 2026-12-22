import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';

export default defineConfig({
  // Site is fully static; data lives in /public/data and is copied as-is.
  base: './',
  // The Node build of csv-parse expects Buffer; the browser gets its own.
  resolve: { alias: { 'csv-parse/sync': 'csv-parse/browser/esm/sync' } },
  // Only reached through dynamic imports, so name them or dev reloads mid-use.
  optimizeDeps: { include: ['buffer', 'fit-file-parser', 'fast-xml-parser', 'csv-parse/browser/esm/sync'] },
  // The same policy the live site is served with, so `npm run preview` catches anything it blocks.
  preview: { headers: { 'Content-Security-Policy': readFileSync('infra/csp.txt', 'utf8').trim() } },
  build: { outDir: 'dist', sourcemap: false, target: 'es2022' },
});
