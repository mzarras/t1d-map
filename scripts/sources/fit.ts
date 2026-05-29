/**
 * Runs from a folder of .fit (or .fit.gz) files — Garmin, Coros, Wahoo, and
 * Strava's bulk export. Each file becomes one run.
 *
 *   import { fitRuns } from './scripts/sources/fit';
 *   fitRuns({ dir: 'data-in/runs' })
 */

import { readFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import { basename } from 'node:path';
// fit-file-parser is CommonJS; default import works with esModuleInterop.
import FitParser from 'fit-file-parser';
import type { RunSource, Run, RunSample } from './types';
import { listFiles } from './gpx';

const SEMICIRCLE = 180 / 2 ** 31;
const toDeg = (v: number) => (Math.abs(v) > 180 ? v * SEMICIRCLE : v); // some FITs store semicircles

function parseFit(buf: Buffer): Promise<RunSample[]> {
  const fit = new (FitParser as any)({ force: true, mode: 'list', lengthUnit: 'm', speedUnit: 'm/s' });
  return new Promise((resolvePromise, reject) => {
    fit.parse(buf, (err: Error, data: any) => {
      if (err) return reject(err);
      const samples: RunSample[] = [];
      for (const rec of data.records ?? []) {
        if (rec.position_lat == null || rec.position_long == null || !rec.timestamp) continue;
        const lat = toDeg(rec.position_lat);
        const lng = toDeg(rec.position_long);
        if (Number.isFinite(lat) && Number.isFinite(lng)) {
          samples.push({ time: new Date(rec.timestamp).toISOString(), lat, lng });
        }
      }
      resolvePromise(samples);
    });
  });
}

export function fitRuns(opts: { dir: string }): RunSource {
  return {
    name: 'fit',
    async loadRuns() {
      const files = await listFiles(opts.dir, ['.fit', '.gz']);
      const runs: Run[] = [];
      for (const file of files) {
        try {
          let buf = await readFile(file);
          if (file.toLowerCase().endsWith('.gz')) buf = gunzipSync(buf);
          const samples = await parseFit(buf);
          if (samples.length >= 2) runs.push({ id: basename(file), startTime: samples[0].time, samples });
        } catch (err) {
          console.warn(`  ! could not parse ${basename(file)}: ${(err as Error).message}`);
        }
      }
      console.log(`  fit: ${runs.length} runs from ${files.length} files`);
      return runs;
    },
  };
}
