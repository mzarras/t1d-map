/** "Try your own": the build pipeline, run in the visitor's browser on their files. */
import { Buffer } from 'buffer';
import { buildTrack, sunAt, type RunRecord } from '../scripts/lib/track';
import { cluster, groupRoutes } from '../scripts/lib/enrich';
import { parseTracks, tracksToRuns } from '../scripts/lib/parseTracks';
import { parseCsvGlucose } from '../scripts/lib/parseCsvGlucose';
import { METERS_PER_MILE } from '../scripts/lib/aggregate';
import type { Run as RawRun } from '../scripts/sources/types';
import { toDataset, type Dataset } from './data';

(globalThis as unknown as { Buffer: typeof Buffer }).Buffer ??= Buffer; // fit-file-parser expects Node's

export async function readOwn(runFiles: File[], glucoseFile: File): Promise<Dataset> {
  const raw: RawRun[] = [];
  for (const f of runFiles) {
    try {
      if (/\.fit$/i.test(f.name)) {
        const { parseFit } = await import('../scripts/lib/parseFit');
        const { samples, seen: _s, badTime: _b, ...summary } = await parseFit(await f.arrayBuffer());
        if (samples.length > 1) raw.push({ id: f.name, startTime: samples[0].time, samples, ...summary });
      } else raw.push(...tracksToRuns(parseTracks(await f.text()), f.name));
    } catch {
      throw new Error(`Couldn't read ${f.name}. Export it again as .fit, .gpx or .tcx.`);
    }
  }
  if (!raw.length) throw new Error('No GPS track with times was found in those run files.');

  let glucose;
  try {
    glucose = parseCsvGlucose(await glucoseFile.text(), glucoseFile.name)
      .map((g) => ({ ...g, ms: Date.parse(g.time) })).filter((g) => g.value >= 20 && g.value <= 600).sort((a, b) => a.ms - b.ms);
  } catch {
    throw new Error(`Couldn't find times and glucose values in ${glucoseFile.name}.`);
  }

  raw.sort((a, b) => a.startTime.localeCompare(b.startTime));
  const near = (r: RawRun) => { const a = Date.parse(r.startTime) - 72e5; const b = Date.parse(r.samples.at(-1)!.time) + 72e5; return glucose.filter((g) => g.ms >= a && g.ms <= b); };
  const tracks = raw.map((r) => buildTrack(r, near(r)));
  if (tracks.every((t) => t.g.every((g) => g == null))) throw new Error("Those glucose readings don't cover the time of any of these runs.");
  const place = cluster(raw.map((r) => r.samples[0]), 40_000);
  const routes = groupRoutes(tracks);
  const runs: RunRecord[] = raw.map((r, i) => {
    const t0 = Date.parse(r.startTime); const t1 = Date.parse(r.samples.at(-1)!.time); const p = r.samples[0]; const d = new Date(t0);
    const miles = (r.distanceM ?? tracks[i].mi.at(-1)! * METERS_PER_MILE) / METERS_PER_MILE;
    return {
      id: i, date: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`, hour: d.getHours(),
      miles, minutes: (r.movingS ?? (t1 - t0) / 1000) / 60, hr: r.avgHr, place: place.of[i], route: routes.of[i],
      sun: [...sunAt(t0, p.lat, p.lng), ...sunAt(t1, p.lat, p.lng)] as RunRecord['sun'], fuel: null, track: tracks[i],
    };
  });
  return toDataset({
    generatedAt: '', runs, places: place.centers.map((_, i) => ({ name: `Area ${i + 1}` })),
    routes: routes.members.map((m) => { const miles = +tracks[m[0]].mi.at(-1)!.toFixed(1); return { name: `${miles} mi route`, miles }; }),
  }, true);
}
