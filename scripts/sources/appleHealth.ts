/**
 * Apple Health export. Unzip the export first (Health app → profile → Export All
 * Health Data → unzip), then point these at the extracted folder:
 *
 *   appleHealthGlucose({ file: 'apple_health_export/export.xml' })   // blood glucose
 *   appleHealthRuns({ dir: 'apple_health_export/workout-routes' })   // GPS routes
 *
 * export.xml can be hundreds of MB, so glucose is streamed line-by-line.
 */

import { createReadStream, existsSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { resolve, basename } from 'node:path';
import type { RunSource, GlucoseSource, Run, GlucoseReading } from './types';
import { listFiles, readMaybeGzip } from './gpx';
import { parseTracks, tracksToRuns, warnLossy, emptyStats } from '../lib/parseTracks';

// Apple writes dates like "2026-05-27 20:02:30 -0400" → valid ISO with offset.
function appleDate(raw: string): number {
  const m = raw.match(/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}) ([+-]\d{2})(\d{2})$/);
  if (!m) return new Date(raw).getTime();
  return new Date(`${m[1]}T${m[2]}${m[3]}:${m[4]}`).getTime();
}

export function appleHealthGlucose(opts: { file: string }): GlucoseSource {
  return {
    name: 'apple-health',
    async loadGlucose() {
      const path = resolve(process.cwd(), opts.file);
      if (!existsSync(path)) {
        // Match gpx.ts: a missing export is a misconfiguration, not a crash.
        console.warn(`  ! ${opts.file} not found — skipping apple-health glucose`);
        return [];
      }
      const rl = createInterface({
        input: createReadStream(path, 'utf8'),
        crlfDelay: Infinity,
      });
      const readings: GlucoseReading[] = [];
      for await (const line of rl) {
        if (!line.includes('HKQuantityTypeIdentifierBloodGlucose')) continue;
        const value = line.match(/value="([\d.]+)"/);
        const date = line.match(/startDate="([^"]+)"/);
        const unit = line.match(/unit="([^"]+)"/);
        if (!value || !date) continue;
        let v = parseFloat(value[1]);
        if (unit && /mmol/i.test(unit[1])) v *= 18; // mmol/L → mg/dL
        const ms = appleDate(date[1]);
        if (Number.isFinite(v) && v > 0 && Number.isFinite(ms)) {
          readings.push({ time: new Date(ms).toISOString(), value: Math.round(v) });
        }
      }
      console.log(`  apple-health: ${readings.length} glucose readings`);
      return readings;
    },
  };
}

export function appleHealthRuns(opts: { dir: string }): RunSource {
  return {
    name: 'apple-health',
    async loadRuns() {
      const files = await listFiles(opts.dir, ['.gpx', '.gpx.gz']);
      const runs: Run[] = [];
      for (const file of files) {
        const label = basename(file);
        try {
          const stats = emptyStats();
          const tracks = parseTracks((await readMaybeGzip(file)).toString('utf8'), stats);
          warnLossy(label, stats);
          runs.push(...tracksToRuns(tracks, label));
        } catch (err) {
          console.warn(`  ! could not parse ${label}: ${(err as Error).message}`);
        }
      }
      console.log(`  apple-health: ${runs.length} runs from ${files.length} route files`);
      return runs;
    },
  };
}
