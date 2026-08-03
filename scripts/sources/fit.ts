/**
 * Runs from a folder of .fit (or .fit.gz) files — Garmin, Coros, Wahoo, and
 * Strava's bulk export. Each file becomes one run.
 *
 *   import { fitRuns } from './scripts/sources/fit';
 *   fitRuns({ dir: 'data-in/runs' })
 */

import { basename } from 'node:path';
// fit-file-parser is CommonJS with a double-wrapped default export under
// ESM interop — unwrap until we hit the constructor.
import FitParserModule from 'fit-file-parser';
const FitParser: any = (() => {
  let m: any = FitParserModule;
  while (typeof m !== 'function' && m?.default) m = m.default;
  return m;
})();
import type { RunSource, Run, RunSample } from './types';
import { listFiles, readMaybeGzip } from './gpx';

const SEMICIRCLE = 180 / 2 ** 31;
const toDeg = (v: number) => (Math.abs(v) > 180 ? v * SEMICIRCLE : v); // some FITs store semicircles

interface FitResult { samples: RunSample[]; seen: number; badTime: number }

function parseFit(buf: Buffer): Promise<FitResult> {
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
        samples.push({ time: new Date(ms).toISOString(), lat, lng });
      }
      resolvePromise({ samples, seen, badTime });
    });
  });
}

export function fitRuns(opts: { dir: string }): RunSource {
  return {
    name: 'fit',
    async loadRuns() {
      // Only real FIT files — ".gz" alone would also swallow Strava's .gpx.gz.
      const files = await listFiles(opts.dir, ['.fit', '.fit.gz']);
      const runs: Run[] = [];
      for (const file of files) {
        const label = basename(file);
        try {
          const { samples, seen, badTime } = await parseFit(await readMaybeGzip(file));
          if (badTime > 0) {
            console.warn(`  ! ${label}: skipped ${badTime}/${seen} records with an unreadable timestamp`);
          }
          if (samples.length >= 2) runs.push({ id: label, startTime: samples[0].time, samples });
        } catch (err) {
          console.warn(`  ! could not parse ${label}: ${(err as Error).message}`);
        }
      }
      console.log(`  fit: ${runs.length} runs from ${files.length} files`);
      return runs;
    },
  };
}
