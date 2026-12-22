# T1D Map

Put **every run you've ever logged on one map, colored by your blood sugar** — then
ask where your glucose actually behaves. A static, single-page map (Vite +
[MapLibre GL JS](https://maplibre.org), no API keys) for people with type 1 diabetes
who run.

Live at **[t1dmap.com](https://t1dmap.com)**.

- **Your year at a glance**: every run is one line, as long as its distance, colored by
  blood sugar. Click one to open it.
- **3D replay**: blood sugar becomes a wall standing on the route. It towers when you're
  high and sinks to the street when you're low, over real buildings and terrain, lit by
  where the sun was. It saves as a silent video.
- **Filters**: dates, place, repeated route, starting glucose, time of day, temperature,
  pace and distance. Every number, the map and the chart follow them.
- **Share cards**: eight designs for one run or everything you've filtered to, over a dark,
  light, transparent or photo background, saved as an image or a short silent video.
- **Race pages**: marathons get their own page, with mile splits, fuel, pace, heart rate
  and elevation under the blood sugar trace.
- **Race two runs**: any two runs side by side in 3D on one clock, with the time gap.
- **Year in review**: a story-style recap that also saves as images or a silent video.
- **Link previews**: every run, race and year has its own address, title and picture.
- **Try your own**: visitors can open their own run and CGM files, read in their browser.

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
| `nightscoutTreatments({ url, token? })` | carbs, insulin | Nightscout. Optional, and public once deployed |
| `fileTreatments({ file })` | carbs, insulin | a saved Nightscout treatments `.json` |

Example `mapsite.config.ts`:

```ts
import type { MapsiteConfig } from './scripts/sources/types';
import { gpxRuns } from './scripts/sources/gpx';
import { nightscoutGlucose } from './scripts/sources/nightscout';

const config: MapsiteConfig = {
  runs: [gpxRuns({ dir: 'data-in/runs' })],
  glucose: [nightscoutGlucose({ url: 'https://your-site', token: process.env.NS_TOKEN })],
};
export default config;
```

Drop your files under `data-in/` (gitignored), then `npm run build:data`. For a
private/custom source, create `mapsite.config.local.ts` (gitignored) with the same
default export — the build prefers it. Writing a new adapter is ~30 lines: return
the normalized shapes in [`scripts/sources/types.ts`](scripts/sources/types.ts).

## How it works

```
your data ──[ source adapters ]──▶ runs + glucose (+ treatments)   (scripts/sources/)
                                          │
                              scripts/build.ts
   join glucose to each GPS point by time · match repeated routes ·
   hide the area around home · add place names and temperature
                                          │
                                          ▼
                         public/data/runs.json + stats.json
                                          │
                                  src/ (MapLibre)  ──▶  the site
```

Distances come from the watch when the file has them (`.fit`), so totals match Strava
and Coros. Only `.gpx`/`.tcx` files are measured from the GPS trace.

**Names and notes.** A run of marathon distance is called "<City> Marathon". To name any
other run, write notes on a race, or give a shorter race its own page, edit
[`src/notes.json`](src/notes.json), keyed by date (add `-2` for a second run that day):

```json
{ "2026-09-19": { "title": "First 20 miler", "race": false, "notes": "How it went." } }
```

That file is committed, so anything in it is public.

**Starts and ends are hidden.** The map trace within 300 m of where each run starts and
ends is removed from the published file, and so is every run's trace near anywhere you
repeatedly start or finish, such as home. Distances stay, so someone determined could still
narrow down the neighborhood. Change the radius with `hideHomeM`.

**What the build sends out.** Place names come from OpenStreetMap (coordinates) and
temperatures from Open-Meteo (coordinates rounded to about 10 km, and dates). Set
`geocodeSpots: false` and `weather: false` to send nothing.

The frontend only reads the generated files — it has no idea where the data came from.

## Deploy

```sh
npm run build:data && npm run build   # → dist/ (static)
SITE_URL=https://your-site npm run build:pages   # link previews, into dist/
```

Link previews need a host that serves `/run/x` from `run/x.html` (Vercel with `cleanUrls`,
Netlify and GitHub Pages do). Also change the `t1dmap.com` addresses in `index.html`.
On the AWS setup in `infra/`, skip `build:pages`: the daily refresh writes the previews
itself, so run it once after deploying, and exclude `run/*`, `race/*` and `year/*` from
any `aws s3 sync --delete`.

The security policy in `infra/csp.txt` lists every outside address the site may load from.
`npm run preview` applies it too; add any new map provider there.

Host `dist/` anywhere static (Vercel, Netlify, GitHub Pages). On Vercel, set the
build command to `npm run build:data && npm run build`.

## Not medical advice

This is a personal data-exploration toy. The patterns here are for curiosity, not clinical
decisions.

## License

MIT — see [LICENSE](LICENSE).
