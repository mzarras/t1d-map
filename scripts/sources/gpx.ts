/**
 * Runs from a folder of .gpx / .tcx files — the universal GPS export
 * (Strava bulk export, Garmin Connect, Apple Health workout routes, etc.).
 *
 *   import { gpxRuns } from './scripts/sources/gpx';
 *   gpxRuns({ dir: 'data-in/runs' })
 */

import { readdir, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { resolve, extname, basename } from 'node:path';
import { XMLParser } from 'fast-xml-parser';
import type { RunSource, Run, RunSample } from './types';

const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_' });
const toArray = <T>(x: T | T[] | undefined): T[] => (Array.isArray(x) ? x : x == null ? [] : [x]);

/** Parse one GPX or TCX document into ordered GPS samples. */
export function parseTrackString(xml: string): RunSample[] {
  const doc = parser.parse(xml);
  const samples: RunSample[] = [];

  if (doc.gpx) {
    for (const trk of toArray<any>(doc.gpx.trk)) {
      for (const seg of toArray<any>(trk.trkseg)) {
        for (const pt of toArray<any>(seg.trkpt)) {
          const lat = parseFloat(pt['@_lat']);
          const lng = parseFloat(pt['@_lon']);
          if (Number.isFinite(lat) && Number.isFinite(lng) && pt.time) {
            samples.push({ time: new Date(pt.time).toISOString(), lat, lng });
          }
        }
      }
    }
  } else if (doc.TrainingCenterDatabase) {
    for (const act of toArray<any>(doc.TrainingCenterDatabase.Activities?.Activity)) {
      for (const lap of toArray<any>(act.Lap)) {
        for (const trk of toArray<any>(lap.Track)) {
          for (const pt of toArray<any>(trk.Trackpoint)) {
            const lat = parseFloat(pt.Position?.LatitudeDegrees);
            const lng = parseFloat(pt.Position?.LongitudeDegrees);
            if (Number.isFinite(lat) && Number.isFinite(lng) && pt.Time) {
              samples.push({ time: new Date(pt.Time).toISOString(), lat, lng });
            }
          }
        }
      }
    }
  }
  return samples;
}

export async function listFiles(dir: string, exts: string[]): Promise<string[]> {
  const abs = resolve(process.cwd(), dir);
  if (!existsSync(abs)) {
    console.warn(`  ! ${dir} not found — skipping`);
    return [];
  }
  return (await readdir(abs))
    .filter((f) => exts.includes(extname(f).toLowerCase()))
    .map((f) => resolve(abs, f))
    .sort();
}

export function gpxRuns(opts: { dir: string }): RunSource {
  return {
    name: 'gpx',
    async loadRuns() {
      const files = await listFiles(opts.dir, ['.gpx', '.tcx']);
      const runs: Run[] = [];
      for (const file of files) {
        try {
          const samples = parseTrackString(await readFile(file, 'utf8'));
          if (samples.length >= 2) {
            runs.push({ id: basename(file), startTime: samples[0].time, samples });
          }
        } catch (err) {
          console.warn(`  ! could not parse ${basename(file)}: ${(err as Error).message}`);
        }
      }
      console.log(`  gpx: ${runs.length} runs from ${files.length} files`);
      return runs;
    },
  };
}
