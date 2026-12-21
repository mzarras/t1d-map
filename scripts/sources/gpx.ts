/**
 * Runs from a folder of .gpx / .tcx files — the universal GPS export
 * (Strava bulk export, Garmin Connect, Apple Health workout routes, etc.).
 * Strava's bulk export gzips them, so .gpx.gz / .tcx.gz work too.
 *
 *   import { gpxRuns } from './scripts/sources/gpx';
 *   gpxRuns({ dir: 'data-in/runs' })
 *
 * One file can hold several activities: a GPX may carry many <trk>s and a
 * Garmin TCX many <Activity>s. Each becomes its own Run — concatenating them
 * would draw a phantom line between wherever one ended and the next began, and
 * would smear one run's glucose window across all of them. Multiple <trkseg>s
 * *within* a <trk> stay one run: those are pauses, not separate activities.
 */

import { readdir, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { resolve, basename } from 'node:path';
import type { RunSource, Run } from './types';
import { parseTracks, tracksToRuns, warnLossy, emptyStats } from '../lib/parseTracks';

/**
 * List files whose name ends with one of `exts`. Matches on full suffix, not
 * `extname`, so double extensions like ".gpx.gz" route to the right source
 * (extname("run.gpx.gz") is ".gz", which used to hide them from gpxRuns and
 * hand them to the FIT parser instead).
 */
export async function listFiles(dir: string, exts: string[]): Promise<string[]> {
  const abs = resolve(process.cwd(), dir);
  if (!existsSync(abs)) {
    console.warn(`  ! ${dir} not found — skipping`);
    return [];
  }
  const suffixes = exts.map((e) => e.toLowerCase());
  return (await readdir(abs))
    .filter((f) => {
      const lower = f.toLowerCase();
      return suffixes.some((s) => lower.endsWith(s));
    })
    .map((f) => resolve(abs, f))
    .sort();
}

/** Read a file, transparently gunzipping .gz. */
export async function readMaybeGzip(file: string): Promise<Buffer> {
  const buf = await readFile(file);
  return file.toLowerCase().endsWith('.gz') ? gunzipSync(buf) : buf;
}

export function gpxRuns(opts: { dir: string }): RunSource {
  return {
    name: 'gpx',
    async loadRuns() {
      const files = await listFiles(opts.dir, ['.gpx', '.tcx', '.gpx.gz', '.tcx.gz']);
      const runs: Run[] = [];
      for (const file of files) {
        const label = basename(file);
        try {
          const stats = emptyStats();
          const xml = (await readMaybeGzip(file)).toString('utf8');
          const tracks = parseTracks(xml, stats);
          warnLossy(label, stats);
          runs.push(...tracksToRuns(tracks, label));
        } catch (err) {
          console.warn(`  ! could not parse ${label}: ${(err as Error).message}`);
        }
      }
      console.log(`  gpx: ${runs.length} runs from ${files.length} files`);
      return runs;
    },
  };
}
