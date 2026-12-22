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
  title?: string;
  /** The recording device's own totals. Preferred over anything re-measured. */
  distanceM?: number;
  movingS?: number;
  ascentM?: number;
  avgHr?: number;
}

export interface RunSample {
  time: string; // ISO 8601 — absolute time of this GPS fix
  lat: number;
  lng: number;
  dist?: number; // cumulative metres, per the device
  hr?: number;
  alt?: number; // metres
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

/** Carbs (grams) or insulin (units) given at a moment. */
export interface Treatment {
  time: string;
  carbs?: number;
  insulin?: number;
}

export interface TreatmentSource {
  name: string;
  loadTreatments(range: { start: Date; end: Date }): Promise<Treatment[]>;
}

export interface MapsiteConfig {
  runs: RunSource[];
  glucose: GlucoseSource[];
  /** Optional. Baked into the public data file, so leave out unless you want it seen. */
  treatments?: TreatmentSource[];
  /** Name places and routes via OpenStreetMap. Default true. */
  geocodeSpots?: boolean;
  /** Temperature per run from Open-Meteo (sends city-level coordinates). Default true. */
  weather?: boolean;
  /**
   * Hide the map trace within this many metres of where each run starts and
   * ends, and of anywhere you start from repeatedly, such as home. Default 300. 0 turns it off.
   */
  hideHomeM?: number;
}
