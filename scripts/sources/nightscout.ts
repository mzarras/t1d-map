/**
 * Glucose from a Nightscout site (https://nightscout.github.io) — the open-source
 * CGM platform popular in the T1D community. Just point it at your site URL.
 *
 *   import { nightscoutGlucose } from './scripts/sources/nightscout';
 *   nightscoutGlucose({ url: 'https://yoursite.herokuapp.com', token: process.env.NS_TOKEN })
 *
 * `token` is optional — only needed if your site requires auth to read entries.
 *
 * The entries API returns newest-first and caps each response at `count`, so a
 * single big request silently truncates the *oldest* data — exactly the history
 * a multi-year map is made of. We instead walk the range in windows and page
 * backwards within each window by cursor, so no reading can fall off the end.
 */

import type { GlucoseSource, GlucoseReading } from './types';

const WINDOW_MS = 90 * 24 * 60 * 60 * 1000; // 90-day query windows
const PAGE_COUNT = 20_000;                  // entries per request
const MAX_PAGES_PER_WINDOW = 200;           // runaway guard
const RETRIES = 3;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Entry { sgv?: number; mbg?: number; glucose?: number; date?: number; dateString?: string }

/** GET with a small exponential backoff on transient failures (5xx, 429, network). */
async function fetchWithRetry(url: string, label: string): Promise<Entry[]> {
  let lastErr: Error | null = null;
  for (let attempt = 0; attempt < RETRIES; attempt++) {
    if (attempt > 0) await sleep(500 * 3 ** (attempt - 1)); // 500ms, 1.5s
    try {
      const res = await fetch(url, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(60_000),
      });
      if (res.ok) return (await res.json()) as Entry[];
      // 4xx other than 429 is a config problem — retrying won't help.
      if (res.status !== 429 && res.status < 500) {
        throw new Error(`Nightscout ${res.status} ${res.statusText} — check url/token`);
      }
      lastErr = new Error(`Nightscout ${res.status} ${res.statusText}`);
    } catch (err) {
      const e = err as Error;
      if (/check url\/token/.test(e.message)) throw e;
      lastErr = e;
    }
  }
  throw new Error(`${label}: ${lastErr?.message ?? 'unknown error'} (after ${RETRIES} attempts)`);
}

export function nightscoutGlucose(opts: { url: string; token?: string }): GlucoseSource {
  return {
    name: 'nightscout',
    async loadGlucose(range) {
      const base = opts.url.replace(/\/$/, '');
      const startMs = range.start.getTime();
      const endMs = range.end.getTime();

      // date → value, so overlapping pages dedupe themselves.
      const byDate = new Map<number, number>();
      let requests = 0;

      for (let windowStart = startMs; windowStart < endMs; windowStart += WINDOW_MS) {
        const windowEnd = Math.min(windowStart + WINDOW_MS, endMs);
        // Page backwards through the window: each response is newest-first, so
        // the oldest entry we saw becomes the exclusive upper bound of the next.
        let cursor = windowEnd;
        for (let page = 0; page < MAX_PAGES_PER_WINDOW; page++) {
          const params = new URLSearchParams();
          params.set('count', String(PAGE_COUNT));
          params.set('find[date][$gte]', String(windowStart));
          params.set('find[date][$lt]', String(cursor));
          if (opts.token) params.set('token', opts.token);

          const label = `nightscout ${new Date(windowStart).toISOString().slice(0, 10)}..${new Date(windowEnd).toISOString().slice(0, 10)}`;
          const entries = await fetchWithRetry(`${base}/api/v1/entries.json?${params.toString()}`, label);
          requests++;
          if (entries.length === 0) break;

          let oldest = Infinity;
          for (const e of entries) {
            const value = e.sgv ?? e.mbg ?? e.glucose; // sgv = CGM, mbg = meter
            const ms = e.date ?? (e.dateString ? new Date(e.dateString).getTime() : NaN);
            if (!Number.isFinite(ms)) continue;
            if (ms < oldest) oldest = ms;
            if (value != null && Number.isFinite(value) && value > 0) byDate.set(ms, value);
          }

          // Response wasn't capped → the window is exhausted.
          if (entries.length < PAGE_COUNT) break;
          if (!Number.isFinite(oldest) || oldest >= cursor) break; // no progress; bail rather than loop
          cursor = oldest;
        }
      }

      const readings: GlucoseReading[] = [...byDate.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([ms, value]) => ({ time: new Date(ms).toISOString(), value }));

      console.log(`  nightscout: ${readings.length} readings (${requests} request${requests === 1 ? '' : 's'})`);
      return readings;
    },
  };
}
