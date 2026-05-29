/**
 * Glucose from a Nightscout site (https://nightscout.github.io) — the open-source
 * CGM platform popular in the T1D community. Just point it at your site URL.
 *
 *   import { nightscoutGlucose } from './scripts/sources/nightscout';
 *   nightscoutGlucose({ url: 'https://yoursite.herokuapp.com', token: process.env.NS_TOKEN })
 *
 * `token` is optional — only needed if your site requires auth to read entries.
 */

import type { GlucoseSource, GlucoseReading } from './types';

export function nightscoutGlucose(opts: { url: string; token?: string }): GlucoseSource {
  return {
    name: 'nightscout',
    async loadGlucose(range) {
      const base = opts.url.replace(/\/$/, '');
      const params = new URLSearchParams();
      params.set('count', '300000');
      params.set('find[date][$gte]', String(range.start.getTime()));
      params.set('find[date][$lte]', String(range.end.getTime()));
      if (opts.token) params.set('token', opts.token);

      const res = await fetch(`${base}/api/v1/entries.json?${params.toString()}`, {
        headers: { Accept: 'application/json' },
      });
      if (!res.ok) {
        throw new Error(`Nightscout ${res.status} ${res.statusText} — check url${opts.token ? '/token' : ' (auth may be required)'}`);
      }
      const entries = (await res.json()) as { sgv?: number; mbg?: number; date?: number; dateString?: string }[];
      const readings: GlucoseReading[] = [];
      for (const e of entries) {
        const value = e.sgv ?? e.mbg; // sgv = CGM, mbg = meter
        const ms = e.date ?? (e.dateString ? new Date(e.dateString).getTime() : NaN);
        if (value != null && value > 0 && Number.isFinite(ms)) {
          readings.push({ time: new Date(ms).toISOString(), value });
        }
      }
      console.log(`  nightscout: ${readings.length} readings`);
      return readings;
    },
  };
}
