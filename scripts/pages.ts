/**
 * Link previews: one small page and one picture for every run, race and year.
 *
 *   npm run build:pages     # after `npm run build`; adds them to dist/
 *
 * Messages, Instagram and the rest don't run JavaScript when they preview a
 * link, so each address needs its own title and image in plain HTML. People who
 * open the link are sent straight on to the site, which puts the address back.
 */

import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { day, hms, mmss, titleOf, toDataset, type Run } from '../src/data';
import { unpackData } from './lib/track';
import { factsFor, paint, SIZES, type Card, type Surface } from '../src/share';

const FONTS = [['barlow', 'Barlow', [400, 500, 600]], ['barlow-condensed', 'Barlow Condensed', [500, 600]]] as const;
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

export interface PageOptions {
  /** The baked runs.json. */
  data: string;
  outDir: string;
  siteUrl: string;
  /** '.html' where the host drops it from addresses (Vercel, Netlify, GitHub Pages); '' for a bare S3 bucket. */
  ext: string;
  /** Holds <family>-latin-<weight>-normal.woff2. Defaults to node_modules/@fontsource. */
  fontDir?: string;
}

/** Writes run/, race/ and year/ under outDir and returns the paths written. */
export async function buildPages(o: PageOptions): Promise<string[]> {
  const { createCanvas, GlobalFonts } = await import('@napi-rs/canvas'); // native, so only loaded when it's needed
  for (const [pkg, family, weights] of FONTS) for (const w of weights) {
    const name = `${pkg}-latin-${w}-normal.woff2`;
    const file = o.fontDir ? join(o.fontDir, name) : join(dirname(createRequire(import.meta.url).resolve(`@fontsource/${pkg}/package.json`)), 'files', name);
    if (!GlobalFonts.registerFromPath(file, family)) throw new Error(`Couldn't load the font ${file}`);
  }

  const d = toDataset(unpackData(JSON.parse(await readFile(o.data, 'utf8'))));
  const site = o.siteUrl.replace(/\/$/, ''); const written: string[] = [];
  const canvas = createCanvas(...SIZES.link);
  for (const dir of ['run', 'race', 'year']) await mkdir(join(o.outDir, dir), { recursive: true });

  const save = async (path: string, body: string | Buffer) => { await writeFile(join(o.outDir, path), body); written.push(path); };
  const picture = async (path: string, card: Partial<Card> & Pick<Card, 'style' | 'title' | 'facts' | 'runs'>) => {
    paint(canvas as unknown as Surface, { size: 'link', back: 'dark', photo: null, yaw: null, p: 1, spin: 0, ...card });
    await save(`${path}.jpg`, await canvas.encode('jpeg', 88));
  };
  const page = (path: string, title: string, about: string) => save(path + o.ext, `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${esc(title)}</title>
<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="description" content="${esc(about)}">
<link rel="canonical" href="${site}/${path}"><link rel="icon" href="/favicon-32.png"><link rel="apple-touch-icon" href="/apple-touch-icon.png">
<meta property="og:type" content="article"><meta property="og:site_name" content="T1D Map"><meta property="og:url" content="${site}/${path}">
<meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(about)}">
<meta property="og:image" content="${site}/${path}.jpg"><meta property="og:image:width" content="${SIZES.link[0]}"><meta property="og:image:height" content="${SIZES.link[1]}"><meta property="og:image:alt" content="${esc(about)}">
<meta name="twitter:card" content="summary_large_image">
<style>body{background:#10191e;color:#e9efec;font:18px sans-serif;padding:40px}a{color:inherit}</style>
<script>location.replace('/?go=${path}')</script></head>
<body><a href="/?go=${path}">${esc(title)}</a></body></html>
`);

  const summary = (r: Run) => [`${r.miles.toFixed(1)} miles in ${hms(r.minutes)}`, `${mmss(r.pace)} a mile`, r.inRange == null ? '' : `${r.inRange}% in range`, day(r, { month: 'long', day: 'numeric', year: 'numeric' })].filter(Boolean).join(', ');
  const date = (r: Run) => day(r, { month: 'long', day: 'numeric', year: 'numeric' });
  const heading = (r: Run) => `${titleOf(d, r)}${r.g0 == null ? '' : `: ${r.g0} to ${r.g1} mg/dL`}`;
  for (const r of d.runs) {
    const mapped = r.track.lng.some((v) => v != null);
    // Without a map there's still a trace; without glucose there's still a map.
    const style = r.g0 == null ? 'route' : mapped ? 'wall' : 'ring';
    await picture(`run/${r.slug}`, { style, title: titleOf(d, r), sub: date(r), facts: ['miles', 'range'], runs: [r] });
    await page(`run/${r.slug}`, heading(r), summary(r));
    if (!r.race) continue;
    await picture(`race/${r.race}`, { style, title: titleOf(d, r), sub: date(r), facts: [], own: [['time', '', hms(r.minutes), 'time'], ...factsFor([r], true).filter(([k]) => k === 'range')], runs: [r] });
    await page(`race/${r.race}`, `${titleOf(d, r)} ${r.date.slice(0, 4)}`, summary(r));
  }

  const years = [...new Set(d.runs.map((r) => r.date.slice(0, 4)))];
  for (const y of years) {
    const runs = d.runs.filter((r) => r.date.startsWith(y)); const miles = runs.reduce((s, r) => s + r.miles, 0).toFixed(1); const range = factsFor(runs, false).find(([k]) => k === 'range');
    const card = { style: 'wheel', title: `${y} in blood sugar`, sub: 'Every run, colored by blood sugar', facts: ['miles', 'range'], runs } as const;
    await picture(`year/${y}`, { ...card, facts: [...card.facts] });
    await page(`year/${y}`, `${y} in review: ${miles} miles`, `${runs.length} runs${range ? `, ${range[2]} in range while running` : ''}.`);
    if (y === years.at(-1)) await picture('year/latest', { ...card, title: 'Every run, every blood sugar', sub: `${runs.length} runs in ${y}`, facts: [...card.facts] });
  }
  return written;
}

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const entry = process.argv[1] ? pathToFileURL(realpathSync(process.argv[1])).href : '';
if (import.meta.url === entry && /\/pages\.ts$/.test(entry)) {
  const siteUrl = process.env.SITE_URL ?? 'https://t1dmap.com';
  buildPages({ data: join(ROOT, 'public/data/runs.json'), outDir: join(ROOT, 'dist'), siteUrl, ext: '.html' })
    .then((w) => console.log(`✓ ${w.length} link preview files in dist/ for ${siteUrl}`))
    .catch((err) => { console.error(`✗ ${(err as Error).message}`); process.exit(1); });
}
