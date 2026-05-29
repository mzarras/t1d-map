/**
 * Glucose Map Interpolation Utilities
 *
 * Interpolates timestamp-only glucose readings onto GPS samples (linear between
 * readings, with sensible gap limits) and builds polyline segments colored by
 * glucose zone. This is the core join that turns "GPS track + CGM trace" into a
 * glucose-colored route.
 */

import { mapZoneColor } from './mapColors';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface WorkoutSample {
  t: number;       // seconds from workout start
  hr?: number;
  lat?: number;
  lng?: number;
  alt?: number;
  spd?: number;    // m/s
  cad?: number;
  pwr?: number;
  dist?: number;   // cumulative meters
  temp?: number;
}

export type GlucoseZone =
  | 'low'
  | 'borderlineLow'
  | 'inRange'
  | 'borderlineHigh'
  | 'high'
  | null;

export interface InterpolatedSample extends WorkoutSample {
  glucoseValue: number | null;
  glucoseZone: GlucoseZone;
  absoluteTimeMs: number;
}

export interface PolylineSegment {
  coordinates: { latitude: number; longitude: number }[];
  color: string;
  zone: GlucoseZone;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const MAX_INTERPOLATION_GAP_MS = 15 * 60 * 1000; // 15 minutes
const MAX_NEAREST_GAP_MS = 5 * 60 * 1000;        // 5 minutes

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

interface GlucosePoint {
  timeMs: number;
  value: number;
}

export function classifyGlucoseZone(value: number | null): GlucoseZone {
  if (value === null || value === undefined || isNaN(value)) return null;
  if (value < 55) return 'low';
  if (value < 70) return 'borderlineLow';
  if (value <= 180) return 'inRange';
  if (value <= 220) return 'borderlineHigh';
  return 'high';
}

/**
 * Binary search: find the index of the last glucose point whose timeMs <= target.
 * Returns -1 if all points are after target.
 */
function lowerBound(points: GlucosePoint[], target: number): number {
  let lo = 0;
  let hi = points.length - 1;
  let result = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (points[mid].timeMs <= target) {
      result = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return result;
}

// ---------------------------------------------------------------------------
// Exported Functions
// ---------------------------------------------------------------------------

/**
 * Interpolate glucose readings onto workout GPS samples.
 *
 * For each sample we compute its absolute time, then binary-search the glucose
 * readings for the two nearest bracketing points. If the gap is <= 15 min we
 * linearly interpolate; otherwise if the nearest reading is within 5 min we
 * use its value; otherwise null.
 */
export function interpolateGlucoseOntoSamples(
  samples: WorkoutSample[],
  glucoseReadings: { timestamp: string; glucoseValue: number }[],
  workoutStartTime: string | Date,
): InterpolatedSample[] {
  const startMs = new Date(workoutStartTime).getTime();

  // Build sorted glucose points (glucoseValue may arrive as string from Sequelize)
  const glucosePoints: GlucosePoint[] = glucoseReadings
    .filter((r) => r && r.timestamp && r.glucoseValue != null)
    .map((r) => {
      const val = typeof r.glucoseValue === 'number' ? r.glucoseValue : parseFloat(String(r.glucoseValue));
      return { timeMs: new Date(r.timestamp).getTime(), value: val };
    })
    .filter((p) => !isNaN(p.value) && p.value > 0)
    .sort((a, b) => a.timeMs - b.timeMs);

  return samples.map((sample) => {
    const absoluteTimeMs = startMs + sample.t * 1000;

    if (glucosePoints.length === 0) {
      return {
        ...sample,
        glucoseValue: null,
        glucoseZone: null,
        absoluteTimeMs,
      };
    }

    const loIdx = lowerBound(glucosePoints, absoluteTimeMs);
    const hiIdx = loIdx + 1;

    let glucoseValue: number | null = null;

    if (loIdx >= 0 && hiIdx < glucosePoints.length) {
      // We have bracketing points
      const lo = glucosePoints[loIdx];
      const hi = glucosePoints[hiIdx];
      const gap = hi.timeMs - lo.timeMs;

      if (gap <= MAX_INTERPOLATION_GAP_MS) {
        // Linear interpolation
        const ratio = (absoluteTimeMs - lo.timeMs) / gap;
        glucoseValue = lo.value + (hi.value - lo.value) * ratio;
      } else {
        // Gap too large - use nearest if within 5 min
        const loGap = Math.abs(absoluteTimeMs - lo.timeMs);
        const hiGap = Math.abs(hi.timeMs - absoluteTimeMs);
        if (loGap <= MAX_NEAREST_GAP_MS) {
          glucoseValue = lo.value;
        } else if (hiGap <= MAX_NEAREST_GAP_MS) {
          glucoseValue = hi.value;
        }
      }
    } else if (loIdx >= 0) {
      // Only a point before
      const lo = glucosePoints[loIdx];
      if (Math.abs(absoluteTimeMs - lo.timeMs) <= MAX_NEAREST_GAP_MS) {
        glucoseValue = lo.value;
      }
    } else if (glucosePoints.length > 0) {
      // Only a point after
      const hi = glucosePoints[0];
      if (Math.abs(hi.timeMs - absoluteTimeMs) <= MAX_NEAREST_GAP_MS) {
        glucoseValue = hi.value;
      }
    }

    return {
      ...sample,
      glucoseValue,
      glucoseZone: classifyGlucoseZone(glucoseValue),
      absoluteTimeMs,
    };
  });
}

/**
 * Build polyline segments from interpolated samples, grouped by glucose zone.
 * Each segment overlaps by one point with its neighbour for seamless joins.
 */
export function buildPolylineSegments(
  interpolatedSamples: InterpolatedSample[],
): PolylineSegment[] {
  const withCoords = interpolatedSamples.filter(
    (s) => s.lat != null && s.lng != null && !isNaN(s.lat!) && !isNaN(s.lng!),
  );

  if (withCoords.length === 0) return [];

  const segments: PolylineSegment[] = [];
  let currentZone: GlucoseZone = withCoords[0].glucoseZone;
  let currentCoords: { latitude: number; longitude: number }[] = [
    { latitude: withCoords[0].lat!, longitude: withCoords[0].lng! },
  ];

  for (let i = 1; i < withCoords.length; i++) {
    const sample = withCoords[i];
    const coord = { latitude: sample.lat!, longitude: sample.lng! };

    if (sample.glucoseZone === currentZone) {
      currentCoords.push(coord);
    } else {
      // Close current segment (include this point for seamless join)
      currentCoords.push(coord);
      segments.push({
        coordinates: currentCoords,
        color: mapZoneColor(currentZone),
        zone: currentZone,
      });

      // Start new segment from this point
      currentZone = sample.glucoseZone;
      currentCoords = [coord];
    }
  }

  // Push final segment
  if (currentCoords.length >= 1) {
    segments.push({
      coordinates: currentCoords,
      color: mapZoneColor(currentZone),
      zone: currentZone,
    });
  }

  return segments;
}
