/**
 * Carbs and insulin from Nightscout, or from a saved treatments JSON.
 *
 *   nightscoutTreatments({ url, token })
 *   fileTreatments({ file: 'data-in/treatments.json' })
 */

import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { Treatment, TreatmentSource } from './types';

interface Entry { created_at?: string; carbs?: number; insulin?: number }

const normalize = (entries: Entry[]): Treatment[] =>
  entries
    .filter((e) => Number.isFinite(Date.parse(e.created_at ?? '')) && ((e.carbs ?? 0) > 0 || (e.insulin ?? 0) > 0))
    .map((e) => ({ time: new Date(e.created_at!).toISOString(), carbs: e.carbs || undefined, insulin: e.insulin || undefined }));

export function nightscoutTreatments(opts: { url: string; token?: string }): TreatmentSource {
  return {
    name: 'nightscout-treatments',
    async loadTreatments({ start, end }) {
      const out: Entry[] = [];
      // Walk month by month: the API truncates big responses without saying so.
      for (let t = start.getTime(); t < end.getTime(); t += 30 * 864e5) {
        const q = new URLSearchParams({
          count: '20000',
          'find[created_at][$gte]': new Date(t).toISOString(),
          'find[created_at][$lt]': new Date(Math.min(t + 30 * 864e5, end.getTime())).toISOString(),
        });
        if (opts.token) q.set('token', opts.token);
        const res = await fetch(`${opts.url.replace(/\/$/, '')}/api/v1/treatments.json?${q}`, { signal: AbortSignal.timeout(60_000) });
        if (!res.ok) throw new Error(`Nightscout ${res.status} ${res.statusText}`); // never log the URL: it holds the token
        out.push(...((await res.json()) as Entry[]));
      }
      const treatments = normalize(out);
      console.log(`  nightscout: ${treatments.length} carb and insulin entries`);
      return treatments;
    },
  };
}

export function fileTreatments(opts: { file: string }): TreatmentSource {
  return {
    name: 'treatments-file',
    async loadTreatments() {
      return normalize(JSON.parse(await readFile(resolve(opts.file), 'utf8')) as Entry[]);
    },
  };
}
