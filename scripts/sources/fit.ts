/**
 * Runs from a folder of .fit (or .fit.gz) files — Garmin, Coros, Wahoo, and
 * Strava's bulk export. Each file becomes one run.
 *
 *   import { fitRuns } from './scripts/sources/fit';
 *   fitRuns({ dir: 'data-in/runs' })
 */

import { basename } from 'node:path';
import type { RunSource, Run } from './types';
import { parseFit } from '../lib/parseFit';
import { listFiles, readMaybeGzip } from './gpx';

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
          const { samples, seen, badTime, ...summary } = await parseFit(await readMaybeGzip(file));
          if (badTime > 0) {
            console.warn(`  ! ${label}: skipped ${badTime}/${seen} records with an unreadable timestamp`);
          }
          if (samples.length >= 2) runs.push({ id: label, startTime: samples[0].time, samples, ...summary });
        } catch (err) {
          console.warn(`  ! could not parse ${label}: ${(err as Error).message}`);
        }
      }
      console.log(`  fit: ${runs.length} runs from ${files.length} files`);
      return runs;
    },
  };
}
