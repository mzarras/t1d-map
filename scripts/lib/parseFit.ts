/** FIT bytes → samples plus the watch's own totals. The browser uses this too. */

// fit-file-parser is CommonJS with a double-wrapped default export under
// ESM interop — unwrap until we hit the constructor.
import FitParserModule from 'fit-file-parser';
const FitParser: any = (() => {
  let m: any = FitParserModule;
  while (typeof m !== 'function' && m?.default) m = m.default;
  return m;
})();
import type { Run, RunSample } from '../sources/types';

const SEMICIRCLE = 180 / 2 ** 31;
const toDeg = (v: number) => (Math.abs(v) > 180 ? v * SEMICIRCLE : v); // some FITs store semicircles

export interface FitResult extends Pick<Run, 'distanceM' | 'movingS' | 'ascentM' | 'avgHr'> {
  samples: RunSample[]; seen: number; badTime: number;
}

export function parseFit(buf: Uint8Array | ArrayBuffer): Promise<FitResult> {
  const fit = new (FitParser as any)({ force: true, mode: 'list', lengthUnit: 'm', speedUnit: 'm/s' });
  return new Promise((resolvePromise, reject) => {
    fit.parse(buf, (err: Error, data: any) => {
      if (err) return reject(err);
      const samples: RunSample[] = [];
      let seen = 0;
      let badTime = 0;
      for (const rec of data.records ?? []) {
        if (rec.position_lat == null || rec.position_long == null || !rec.timestamp) continue;
        seen++;
        const lat = toDeg(rec.position_lat);
        const lng = toDeg(rec.position_long);
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
        // One corrupt timestamp must cost us that sample, not the whole run.
        const ms = rec.timestamp instanceof Date ? rec.timestamp.getTime() : Date.parse(String(rec.timestamp));
        if (!Number.isFinite(ms)) { badTime++; continue; }
        samples.push({ time: new Date(ms).toISOString(), lat, lng, dist: rec.distance, hr: rec.heart_rate, alt: rec.altitude });
      }
      // The watch's totals are what Strava and Coros show; re-measuring the GPS
      // trace adds its jitter and any wandering while paused (+1.5% in practice).
      const total = (k: string) => {
        const v = (data.sessions ?? []).reduce((t: number, s: any) => t + (s[k] ?? 0), 0);
        return v > 0 ? v : undefined;
      };
      resolvePromise({
        samples, seen, badTime,
        distanceM: total('total_distance'), movingS: total('total_timer_time'), ascentM: total('total_ascent'),
        avgHr: data.sessions?.[0]?.avg_heart_rate,
      });
    });
  });
}

