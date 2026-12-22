/**
 * Bundle the refresh Lambda into a single ESM file.
 *
 *   cd infra/lambda && npm install && npm run build   ->  dist/handler.mjs
 *
 * Terraform zips dist/ (archive_file in ../terraform/lambda.tf), so a deploy is
 * "run this, then terraform apply". The bundle deliberately reaches back into
 * the repo's scripts/ rather than duplicating the pipeline: the Lambda must
 * bake the same output as `npm run build:data`, and the only way to guarantee
 * that is to run the same code.
 *
 * @aws-sdk/* stays external — the nodejs22.x runtime ships SDK v3, and bundling
 * it would add several MB to every deploy for an identical result. The three
 * SDK packages in devDependencies are there purely so `npm run typecheck` can
 * see their types; none of them reach the deployed zip.
 *
 * Link preview pictures need two things a bundle can't hold: the Barlow fonts,
 * and @napi-rs/canvas, which is native. Its Linux arm64 build (what the function
 * runs on, whatever machine this is) is installed into dist/node_modules. Run
 * `npm install` in the repo root first; the fonts and the version come from there.
 *
 * One warning is expected and harmless: scripts/build.ts loads
 * mapsite.config.*.ts through a non-analyzable dynamic import(). The Lambda
 * never takes that path — it passes its config in directly.
 */

import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { cp, mkdir, readFile, readdir, rm, stat } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const outfile = resolve(here, 'dist/handler.mjs');

await rm(resolve(here, 'dist'), { recursive: true, force: true });

const result = await build({
  entryPoints: [resolve(here, 'src/handler.ts')],
  outfile,
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  sourcemap: false,
  minify: false, // the bundle is small and CloudWatch stack traces stay readable
  external: ['@aws-sdk/*', '@napi-rs/canvas'],
  banner: {
    // Bundled CommonJS dependencies (fit-file-parser, csv-parse) call require()
    // at runtime, which an ESM output has no binding for. Nothing in the graph
    // needs __dirname/__filename, so those are deliberately not shimmed —
    // scripts/build.ts declares its own __dirname and a banner copy would be a
    // duplicate declaration.
    js: [
      "import { createRequire as __createRequire } from 'node:module';",
      'const require = __createRequire(import.meta.url);',
    ].join('\n'),
  },
});

const root = resolve(here, '../..');
await mkdir(resolve(here, 'dist/fonts'));
for (const pkg of ['barlow', 'barlow-condensed']) {
  const from = resolve(root, 'node_modules/@fontsource', pkg, 'files');
  for (const f of await readdir(from)) if (/-latin-[456]00-normal\.woff2$/.test(f) && f.startsWith(`${pkg}-latin-`)) await cp(resolve(from, f), resolve(here, 'dist/fonts', f));
}
const { version } = JSON.parse(await readFile(resolve(root, 'node_modules/@napi-rs/canvas/package.json'), 'utf8'));
execFileSync('npm', ['install', '--prefix', resolve(here, 'dist'), '--os=linux', '--cpu=arm64', '--libc=glibc', '--no-audit', '--no-fund', '--no-package-lock', '--ignore-scripts', `@napi-rs/canvas@${version}`], { stdio: 'inherit' });

for (const w of result.warnings) console.warn(`  ! ${w.text}`);
const { size } = await stat(outfile);
console.log(`✓ ${outfile} (${(size / 1024).toFixed(0)} KB)`);
