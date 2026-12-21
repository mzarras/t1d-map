/** GPX / TCX text → runs. No Node APIs: the browser uses this too. */

import { XMLParser } from 'fast-xml-parser';
import type { Run, RunSample } from '../sources/types';

const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_' });
const toArray = <T>(x: T | T[] | undefined): T[] => (Array.isArray(x) ? x : x == null ? [] : [x]);

/** One activity's worth of points, as found in the file. */
export interface ParsedTrack {
  /** Track/activity name or id, when the file gives one. */
  name: string | null;
  samples: RunSample[];
}

/** Tally of what a file gave us, so callers can warn about lossy parses. */
export interface TrackParseStats {
  seen: number;      // trackpoints encountered
  kept: number;      // trackpoints usable
  noTime: number;    // dropped: no <time> element at all
  badTime: number;   // dropped: <time> present but unparseable
  noCoords: number;  // dropped: missing/invalid lat/lon
}

export const emptyStats = (): TrackParseStats => ({ seen: 0, kept: 0, noTime: 0, badTime: 0, noCoords: 0 });

/**
 * Turn one raw timestamp into ISO, tolerating garbage. Returns null (and tallies)
 * rather than throwing — a single corrupt sample must not cost us the whole run.
 */
function isoTime(raw: unknown, stats: TrackParseStats): string | null {
  if (raw == null || raw === '') { stats.noTime++; return null; }
  const ms = raw instanceof Date ? raw.getTime() : Date.parse(String(raw));
  if (!Number.isFinite(ms)) { stats.badTime++; return null; }
  return new Date(ms).toISOString();
}

function pushPoint(
  samples: RunSample[],
  lat: number,
  lng: number,
  rawTime: unknown,
  stats: TrackParseStats,
): void {
  stats.seen++;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) { stats.noCoords++; return; }
  const time = isoTime(rawTime, stats);
  if (time == null) return;
  samples.push({ time, lat, lng });
  stats.kept++;
}

/**
 * Parse one GPX or TCX document into one entry per activity, each with ordered
 * GPS samples.
 */
export function parseTracks(xml: string, stats: TrackParseStats = emptyStats()): ParsedTrack[] {
  const doc = parser.parse(xml);
  const tracks: ParsedTrack[] = [];

  if (doc.gpx) {
    for (const trk of toArray<any>(doc.gpx.trk)) {
      const samples: RunSample[] = [];
      // Multiple <trkseg> inside one <trk> are pauses within a single activity.
      for (const seg of toArray<any>(trk.trkseg)) {
        for (const pt of toArray<any>(seg.trkpt)) {
          pushPoint(samples, parseFloat(pt['@_lat']), parseFloat(pt['@_lon']), pt.time, stats);
        }
      }
      tracks.push({ name: trk.name != null ? String(trk.name) : null, samples });
    }
  } else if (doc.TrainingCenterDatabase) {
    for (const act of toArray<any>(doc.TrainingCenterDatabase.Activities?.Activity)) {
      const samples: RunSample[] = [];
      for (const lap of toArray<any>(act.Lap)) {
        for (const trk of toArray<any>(lap.Track)) {
          for (const pt of toArray<any>(trk.Trackpoint)) {
            pushPoint(
              samples,
              parseFloat(pt.Position?.LatitudeDegrees),
              parseFloat(pt.Position?.LongitudeDegrees),
              pt.Time,
              stats,
            );
          }
        }
      }
      tracks.push({ name: act.Id != null ? String(act.Id) : null, samples });
    }
  }
  return tracks;
}

/** Warn once per file about points lost to bad/missing data. */
export function warnLossy(label: string, stats: TrackParseStats): void {
  const lost = stats.seen - stats.kept;
  if (lost === 0 || stats.seen === 0) return;
  const pct = (lost / stats.seen) * 100;
  const detail = [
    stats.noTime ? `${stats.noTime} without <time>` : null,
    stats.badTime ? `${stats.badTime} with an unparseable time` : null,
    stats.noCoords ? `${stats.noCoords} without coordinates` : null,
  ].filter(Boolean).join(', ');

  if (stats.kept === 0) {
    console.warn(`  ! ${label}: skipped — none of its ${stats.seen} trackpoints were usable (${detail})`);
  } else if (pct >= 10 || stats.badTime > 0) {
    // Any unparseable timestamp is corruption worth surfacing, however rare;
    // missing coords/time are common enough to only report in bulk.
    console.warn(`  ! ${label}: dropped ${lost}/${stats.seen} trackpoints (${pct.toFixed(0)}%) — ${detail}`);
  }
}

/**
 * Build Run objects from a file's parsed tracks, giving each a distinct id when
 * the file held more than one activity.
 */
export function tracksToRuns(tracks: ParsedTrack[], fileLabel: string): Run[] {
  const usable = tracks.filter((t) => t.samples.length >= 2);
  return usable.map((t, i) => ({
    id: usable.length > 1 ? `${fileLabel}#${i + 1}` : fileLabel,
    startTime: t.samples[0].time,
    samples: t.samples,
  }));
}

