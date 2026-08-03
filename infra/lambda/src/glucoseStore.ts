/**
 * The append-only glucose CSV that lives in the data bucket.
 *
 * This file — not the Nightscout server — is the history. A Nightscout site
 * retains roughly a month of entries, so anything older than that exists only
 * here; the daily job's job is to keep topping it up before the server forgets.
 * That makes two properties non-negotiable:
 *
 *  - Never drop a row we already had. The merge is a union, and an empty or
 *    failed Nightscout fetch is a no-op, not a truncation.
 *  - Never write a duplicate timestamp. Rows are keyed to the second, so
 *    re-fetching an overlapping window is free.
 *
 * Format matches what the backfill wrote and what scripts/sources/csvGlucose.ts
 * reads: `Timestamp,Glucose mg/dL`, ISO 8601 with an explicit +00:00 offset.
 */

const HEADER = 'Timestamp,Glucose mg/dL';

/** Epoch ms -> the ISO second the CSV keys and prints rows by. */
const toSecond = (ms: number) => Math.floor(ms / 1000) * 1000;
const formatTime = (ms: number) => new Date(toSecond(ms)).toISOString().replace('.000Z', '+00:00');

export interface Reading {
  ms: number;
  value: number;
}

export interface MergeResult {
  csv: string;
  added: number;
  total: number;
}

/**
 * Union `existing` (raw CSV text, possibly empty) with `readings`, sorted by
 * time. Existing rows are carried through verbatim — we re-key them but never
 * re-render them, so a row this code wouldn't have formatted the same way still
 * survives a merge untouched.
 */
export function mergeGlucoseCsv(existing: string, readings: Reading[]): MergeResult {
  const rows = new Map<number, string>();

  for (const line of existing.split(/\r?\n/)) {
    const row = line.trim();
    if (!row || row === HEADER) continue;
    const comma = row.indexOf(',');
    if (comma < 0) continue;
    const ms = Date.parse(row.slice(0, comma));
    if (!Number.isFinite(ms)) continue;
    rows.set(toSecond(ms), row);
  }

  const before = rows.size;
  for (const r of readings) {
    if (!Number.isFinite(r.ms) || !Number.isFinite(r.value) || r.value <= 0) continue;
    const key = toSecond(r.ms);
    if (rows.has(key)) continue; // first writer wins; never rewrite history
    rows.set(key, `${formatTime(key)},${Math.round(r.value)}`);
  }

  const sorted = [...rows.entries()].sort((a, b) => a[0] - b[0]);
  return {
    csv: `${HEADER}\n${sorted.map(([, row]) => row).join('\n')}\n`,
    added: rows.size - before,
    total: rows.size,
  };
}

/** Newest timestamp in the CSV, or null when it holds no usable rows. */
export function latestTimestamp(existing: string): number | null {
  let newest: number | null = null;
  for (const line of existing.split(/\r?\n/)) {
    const comma = line.indexOf(',');
    if (comma < 0) continue;
    const ms = Date.parse(line.slice(0, comma).trim());
    if (Number.isFinite(ms) && (newest === null || ms > newest)) newest = ms;
  }
  return newest;
}

interface Entry {
  sgv?: number;
  mbg?: number;
  glucose?: number;
  date?: number;
  dateString?: string;
}

/**
 * Nightscout entries in [startMs, endMs). Pages backwards by cursor because the
 * API returns newest-first and truncates at `count` — a single big request
 * silently drops the *oldest* readings, which are exactly the ones at risk of
 * ageing off the server.
 */
export async function fetchNightscout(
  url: string,
  token: string | undefined,
  startMs: number,
  endMs: number,
): Promise<Reading[]> {
  const base = url.replace(/\/$/, '');
  const PAGE_COUNT = 20_000;
  const MAX_PAGES = 50;
  const byDate = new Map<number, number>();
  let cursor = endMs;
  let requests = 0;

  for (let page = 0; page < MAX_PAGES; page++) {
    const params = new URLSearchParams({
      count: String(PAGE_COUNT),
      'find[date][$gte]': String(startMs),
      'find[date][$lt]': String(cursor),
    });
    if (token) params.set('token', token);

    const res = await fetch(`${base}/api/v1/entries.json?${params}`, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(60_000),
    });
    // The URL carries the token, so it must never reach the message.
    if (!res.ok) throw new Error(`Nightscout ${res.status} ${res.statusText}`);
    const entries = (await res.json()) as Entry[];
    requests++;
    if (entries.length === 0) break;

    let oldest = Infinity;
    for (const e of entries) {
      const value = e.sgv ?? e.mbg ?? e.glucose; // sgv = CGM, mbg = fingerstick
      const ms = e.date ?? (e.dateString ? Date.parse(e.dateString) : NaN);
      if (!Number.isFinite(ms)) continue;
      if (ms < oldest) oldest = ms;
      if (value != null && Number.isFinite(value) && value > 0) byDate.set(ms, value);
    }

    if (entries.length < PAGE_COUNT) break;
    if (!Number.isFinite(oldest) || oldest >= cursor) break; // no progress; stop rather than spin
    cursor = oldest;
  }

  console.log(`  nightscout: ${byDate.size} readings (${requests} request${requests === 1 ? '' : 's'})`);
  return [...byDate.entries()].map(([ms, value]) => ({ ms, value }));
}
