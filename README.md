# T1D Map

Put **every run you've ever logged on one map, colored by your blood sugar** — then
ask where your glucose actually behaves. A static, single-page map (Vite +
[MapLibre GL JS](https://maplibre.org), no API keys) for people with type 1 diabetes
who run.

Live at **[t1dmap.com](https://t1dmap.com)**.

Three views:

- **Routes** — every run as a GPS trace, colored along its length by glucose
  (green in range → gold/orange high → coral/crimson low).
- **Heatmap** — a running-frequency map: which roads you run most.
- **Glucose effect** — roads colored by your glucose **trend** (where it tends to
  fall vs. rise) or **average level**, with a hover inspector (avg glucose, # of
  runs through a spot, typical mile-into-run) and ranked **best/worst spot** cards.

> **Your data stays on your machine.** The site is fully static: a local build step
> reads your files, joins glucose to GPS by timestamp, and writes plain GeoJSON.
> Nothing is uploaded. No personal data ships in this repo.

## Quick start

```sh
npm install
npm run build:data    # ships pointed at synthetic demo data — works immediately
npm run dev           # open the map
```

Then edit `mapsite.config.ts` to point at your own data and re-run `npm run build:data`.

## Bring your own data

You need two things: **GPS runs** and **glucose readings**. Mix and match adapters
in `mapsite.config.ts` — combine as many as you like.

| Adapter | Gives | Source |
|---|---|---|
| `gpxRuns({ dir })` | runs | A folder of `.gpx` / `.tcx` files (Strava bulk export, Garmin Connect) |
| `fitRuns({ dir })` | runs | A folder of `.fit` / `.fit.gz` files (Garmin, Coros, Wahoo, Strava export) |
| `appleHealthRuns({ dir })` | runs | Apple Health export `workout-routes/*.gpx` |
| `nightscoutGlucose({ url, token? })` | glucose | A [Nightscout](https://nightscout.github.io) site |
| `csvGlucose({ file })` | glucose | Dexcom Clarity / LibreView / Glooko CSV export (auto-detected) |
| `appleHealthGlucose({ file })` | glucose | Apple Health export `export.xml` |

Example `mapsite.config.ts`:

```ts
import type { MapsiteConfig } from './scripts/sources/types';
import { gpxRuns } from './scripts/sources/gpx';
import { nightscoutGlucose } from './scripts/sources/nightscout';

const config: MapsiteConfig = {
  runs: [gpxRuns({ dir: 'data-in/runs' })],
  glucose: [nightscoutGlucose({ url: 'https://your-site', token: process.env.NS_TOKEN })],
  geocodeSpots: true, // best-effort OSM names for the spot cards
};
export default config;
```

Drop your files under `data-in/` (gitignored), then `npm run build:data`. For a
private/custom source, create `mapsite.config.local.ts` (gitignored) with the same
default export — the build prefers it. Writing a new adapter is ~30 lines: return
the normalized shapes in [`scripts/sources/types.ts`](scripts/sources/types.ts).

## How it works

```
your data ──[ source adapters ]──▶ Run[] + GlucoseReading[]   (scripts/sources/)
                                          │
                              scripts/build.ts
   interpolate glucose onto each GPS point by time · color by zone ·
   bin into ~33m cells (avg, trend, time-in-range, runs, mile-in) · rank spots
                                          │
                                          ▼
              public/data/*.geojson + stats.json + spots.json
                                          │
                                  src/ (MapLibre)  ──▶  the map
```

The frontend only reads the generated files — it has no idea where the data came from.

## Deploy

```sh
npm run build:data && npm run build   # → dist/ (static)
```

Host `dist/` anywhere static (Vercel, Netlify, GitHub Pages). On Vercel, set the
build command to `npm run build:data && npm run build`.

## Not medical advice

This is a personal data-exploration toy. Glucose at a location is tangled with *when*
in a run you reach it (the hover's "typically mile X" makes that visible) — patterns
here are for curiosity, not clinical decisions.

## License

MIT — see [LICENSE](LICENSE).
