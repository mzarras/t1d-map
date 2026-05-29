/**
 * Choose where your data comes from. Each entry is a source adapter; mix and
 * match as many as you like (e.g. GPX runs from one watch + FIT from another,
 * glucose from Nightscout + a one-off CSV).
 *
 * Ships pointed at synthetic demo data so the project runs immediately. Swap in
 * the real adapters below, then: `npm run build:data`.
 *
 * For private sources, create `mapsite.config.local.ts` (gitignored) with the
 * same default export — the build prefers it over this file.
 */

import type { MapsiteConfig } from './scripts/sources/types';
import { sampleRuns, sampleGlucose } from './scripts/sources/sample';

// Real adapters (uncomment + point at your data):
// import { gpxRuns } from './scripts/sources/gpx';                       // .gpx / .tcx files
// import { fitRuns } from './scripts/sources/fit';                       // .fit / .fit.gz files
// import { appleHealthRuns, appleHealthGlucose } from './scripts/sources/appleHealth';
// import { nightscoutGlucose } from './scripts/sources/nightscout';      // Nightscout site
// import { csvGlucose } from './scripts/sources/csvGlucose';             // Dexcom / Libre / Glooko CSV

const config: MapsiteConfig = {
  // GPS runs:
  runs: [
    sampleRuns(),
    // gpxRuns({ dir: 'data-in/runs' }),
    // fitRuns({ dir: 'data-in/runs' }),
    // appleHealthRuns({ dir: 'apple_health_export/workout-routes' }),
  ],

  // Glucose readings:
  glucose: [
    sampleGlucose(),
    // nightscoutGlucose({ url: 'https://your-nightscout-site', token: process.env.NS_TOKEN }),
    // csvGlucose({ file: 'data-in/glucose.csv' }),
    // appleHealthGlucose({ file: 'apple_health_export/export.xml' }),
  ],

  // Best-effort reverse-geocode the notable-spot names via OpenStreetMap.
  geocodeSpots: true,
};

export default config;
