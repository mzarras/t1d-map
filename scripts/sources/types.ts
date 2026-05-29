/**
 * The normalized data contract every source adapter produces. The build
 * pipeline (scripts/build.ts) only ever sees these shapes — it has no idea
 * whether the data came from a Garmin .fit file, a Dexcom CSV, Nightscout, or
 * a private API. To support a new source, write an adapter that returns these.
 */

/** A single run: a GPS track with an absolute timestamp on each point. */
export interface Run {
  id: string; // stable identifier (e.g. filename) used to count distinct runs
  startTime: string; // ISO 8601
  samples: RunSample[];
}

export interface RunSample {
  time: string; // ISO 8601 — absolute time of this GPS fix
  lat: number;
  lng: number;
}

/** A single glucose reading in mg/dL. */
export interface GlucoseReading {
  time: string; // ISO 8601
  value: number; // mg/dL
}

/** Produces runs (GPS tracks). e.g. GPX/FIT files, Apple Health routes, an API. */
export interface RunSource {
  name: string;
  loadRuns(): Promise<Run[]>;
}

/**
 * Produces glucose readings. `range` is the span of the loaded runs (± a couple
 * hours); file-based sources can ignore it, while live sources (Nightscout, an
 * API) can use it to bound their query.
 */
export interface GlucoseSource {
  name: string;
  loadGlucose(range: { start: Date; end: Date }): Promise<GlucoseReading[]>;
}

export interface MapsiteConfig {
  runs: RunSource[];
  glucose: GlucoseSource[];
  /** Best-effort reverse-geocode the notable-spot names via OSM. Default true. */
  geocodeSpots?: boolean;
}
