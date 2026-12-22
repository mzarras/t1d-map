/**
 * Daily refresh for t1dmap.com.
 *
 * Pull whatever is new from COROS and Nightscout into the private data bucket,
 * rebuild the baked map data from *everything* in that bucket, and publish it
 * to the site bucket behind CloudFront.
 *
 * The data bucket is the source of truth, not the upstream APIs:
 *
 *   fit/<labelId>.fit          one raw COROS FIT file per run, never re-fetched
 *   glucose/glucose-history.csv  append-only CGM history
 *   fuel/treatments.json       append-only carbs and insulin
 *   cache/lookups.json         place names and weather; safe to delete
 *
 * Nightscout keeps about a month of entries and COROS throttles hard, so a
 * pipeline that re-derived the map from the APIs each day would quietly lose
 * history. Instead each run appends a day's worth and rebuilds from the archive.
 *
 * Failure policy: a run that gets partway (say COROS starts throttling) still
 * rebuilds and publishes from what it has. The next day picks up the rest — the
 * schedule is the retry mechanism, which is why Lambda's own retries are off.
 */

import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';

import {
  S3Client,
  ListObjectsV2Command,
  GetObjectCommand,
  PutObjectCommand,
} from '@aws-sdk/client-s3';
import { SecretsManagerClient, GetSecretValueCommand } from '@aws-sdk/client-secrets-manager';
import { CloudFrontClient, CreateInvalidationCommand } from '@aws-sdk/client-cloudfront';

import { buildData } from '../../../scripts/build';
import { buildPages } from '../../../scripts/pages';
import { fitRuns } from '../../../scripts/sources/fit';
import { csvGlucose } from '../../../scripts/sources/csvGlucose';
import { fileTreatments, nightscoutTreatments } from '../../../scripts/sources/treatments';
import {
  CorosRateLimited,
  downloadFit,
  getAllActivities,
  login,
  RUN_SPORT_TYPES,
  sleep,
  yyyymmdd,
} from './coros';
import { fetchNightscout, latestTimestamp, mergeGlucoseCsv } from './glucoseStore';
import { mergeFuel, newestFuel, parseFuel } from './fuelStore';

// The site is 2026-onward by the owner's decision; nothing earlier is queried.
const START_DAY = process.env.COROS_START_DAY || '20260101';

// COROS answers 1001 ("Service exceptions") after a burst of downloads. A
// steady day brings 0-1 new runs, so this pause only ever costs anything on a
// catch-up run — where being slow is the entire point.
const DOWNLOAD_GAP_MS = 3_000;

// Nightscout backfill window. 48h covers the normal daily case with a full day
// of overlap; the floor rises to "since the newest row we already have" so a
// job that missed a few days heals itself instead of leaving a hole. Capped
// because beyond ~a month the server has nothing left to give anyway.
const MIN_LOOKBACK_MS = 48 * 60 * 60 * 1000;
const MAX_LOOKBACK_MS = 31 * 24 * 60 * 60 * 1000;
// Re-ask for a little before the newest row: the last reading of a previous run
// may have landed mid-minute, and overlap is free (rows dedupe by second).
const OVERLAP_MS = 60 * 60 * 1000;

const FIT_PREFIX = 'fit/';
const GLUCOSE_KEY = 'glucose/glucose-history.csv';
const FUEL_KEY = 'fuel/treatments.json';
const LOOKUPS_KEY = 'cache/lookups.json';
const SITE_DATA_PREFIX = 'data/';
const DATA_CACHE_CONTROL = 'public, max-age=300';

const TMP = '/tmp/t1dmap';
const RUNS_DIR = join(TMP, 'runs');
const CSV_PATH = join(TMP, 'glucose-history.csv');
const FUEL_PATH = join(TMP, 'treatments.json');
const LOOKUPS_PATH = join(TMP, 'lookups.json');
const OUT_DIR = join(TMP, 'out');
const PAGES_DIR = join(TMP, 'pages');
const FONT_DIR = join(dirname(fileURLToPath(import.meta.url)), 'fonts'); // put there by build.mjs

const s3 = new S3Client({});
const secrets = new SecretsManagerClient({});
const cloudfront = new CloudFrontClient({});

function env(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing required environment variable ${name}`);
  return v;
}

const DATA_BUCKET = () => env('DATA_BUCKET');
const SITE_BUCKET = () => env('SITE_BUCKET');

// ---------------------------------------------------------------------------
// Small AWS helpers
// ---------------------------------------------------------------------------

async function getSecret<T>(arn: string): Promise<T> {
  const res = await secrets.send(new GetSecretValueCommand({ SecretId: arn }));
  if (!res.SecretString) throw new Error('Secret has no string value');
  return JSON.parse(res.SecretString) as T;
}

async function listKeys(bucket: string, prefix: string): Promise<string[]> {
  const keys: string[] = [];
  let token: string | undefined;
  do {
    const res = await s3.send(
      new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, ContinuationToken: token }),
    );
    for (const o of res.Contents ?? []) if (o.Key) keys.push(o.Key);
    token = res.NextContinuationToken;
  } while (token);
  return keys;
}

/** Object body as a Buffer, or null when the key doesn't exist. */
async function getObject(bucket: string, key: string): Promise<Buffer | null> {
  try {
    const res = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    const chunks: Buffer[] = [];
    for await (const chunk of res.Body as Readable) chunks.push(Buffer.from(chunk));
    return Buffer.concat(chunks);
  } catch (err) {
    const name = (err as { name?: string }).name;
    if (name === 'NoSuchKey' || name === 'NotFound') return null;
    throw err;
  }
}

/**
 * Like getObject, but sure about "doesn't exist". Without list permission S3
 * answers a missing key with AccessDenied, and an archive must never be mistaken
 * for missing, or the next write would replace it.
 */
async function getIfPresent(bucket: string, key: string): Promise<Buffer | null> {
  return (await listKeys(bucket, key)).includes(key) ? getObject(bucket, key) : null;
}

/** Run `task` over `items` with bounded concurrency. */
async function pooled<T>(items: T[], limit: number, task: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const i = next++;
      if (i >= items.length) return;
      await task(items[i]);
    }
  });
  await Promise.all(workers);
}

// ---------------------------------------------------------------------------
// Step 1-2: new COROS runs -> fit/
// ---------------------------------------------------------------------------

async function syncCorosRuns(knownLabelIds: Set<string>): Promise<number> {
  const { email, password } = await getSecret<{ email: string; password: string }>(
    env('COROS_SECRET_ARN'),
  );
  const token = await login(email, password);

  const activities = await getAllActivities(token, START_DAY, yyyymmdd(new Date()));
  const missing = activities.filter(
    (a) => RUN_SPORT_TYPES.has(a.sportType) && a.labelId && !knownLabelIds.has(String(a.labelId)),
  );
  console.log(
    `  coros: ${activities.length} activities since ${START_DAY}, ${missing.length} new run${missing.length === 1 ? '' : 's'}`,
  );

  let downloaded = 0;
  for (const [i, activity] of missing.entries()) {
    if (i > 0) await sleep(DOWNLOAD_GAP_MS);
    const labelId = String(activity.labelId);
    try {
      const bytes = await downloadFit(token, labelId, activity.sportType);
      if (!bytes) continue;
      await s3.send(
        new PutObjectCommand({
          Bucket: DATA_BUCKET(),
          Key: `${FIT_PREFIX}${labelId}.fit`,
          Body: bytes,
          ContentType: 'application/octet-stream',
        }),
      );
      downloaded++;
      console.log(`  coros: archived ${labelId}.fit (${bytes.length} bytes)`);
    } catch (err) {
      if (err instanceof CorosRateLimited) {
        // No Retry-After to honour and no budget to spend guessing. Stop; the
        // rest of this run still publishes, and tomorrow resumes here.
        console.warn(`  ! ${err.message} — stopping after ${downloaded} download(s); the next run resumes`);
        break;
      }
      throw err;
    }
  }
  return downloaded;
}

// ---------------------------------------------------------------------------
// Step 3: new Nightscout entries -> glucose/glucose-history.csv
// ---------------------------------------------------------------------------

async function syncGlucose(): Promise<{ added: number; total: number; csv: string }> {
  const existing = (await getObject(DATA_BUCKET(), GLUCOSE_KEY))?.toString('utf8') ?? '';
  if (!existing) console.warn(`  ! ${GLUCOSE_KEY} is empty or absent — starting a new history`);

  const now = Date.now();
  const newest = latestTimestamp(existing);
  const since = newest === null
    ? now - MAX_LOOKBACK_MS
    : Math.min(Math.max(newest - OVERLAP_MS, now - MAX_LOOKBACK_MS), now - MIN_LOOKBACK_MS);

  const { url, token } = await getSecret<{ url: string; token?: string }>(env('NS_SECRET_ARN'));
  const readings = await fetchNightscout(url, token, since, now);

  const merged = mergeGlucoseCsv(existing, readings);
  console.log(
    `  glucose: +${merged.added} new (${merged.total} total) since ${new Date(since).toISOString()}`,
  );
  if (merged.added > 0) {
    await s3.send(
      new PutObjectCommand({
        Bucket: DATA_BUCKET(),
        Key: GLUCOSE_KEY,
        Body: merged.csv,
        ContentType: 'text/csv',
      }),
    );
  }
  return merged;
}

/**
 * New Nightscout treatments -> fuel/treatments.json. Carbs and insulin are an
 * extra: if Nightscout won't answer, publish with what the archive has. An
 * archive that exists but can't be parsed throws, so it is never overwritten.
 */
async function syncFuel(): Promise<string> {
  const existing = parseFuel((await getIfPresent(DATA_BUCKET(), FUEL_KEY))?.toString('utf8') ?? '');
  const now = Date.now();
  const newest = newestFuel(existing);
  // Entries are often logged late, so always look back at least 48 hours.
  const since = newest === null
    ? now - MAX_LOOKBACK_MS
    : Math.min(Math.max(newest - OVERLAP_MS, now - MAX_LOOKBACK_MS), now - MIN_LOOKBACK_MS);

  let merged = existing;
  try {
    const secret = await getSecret<{ url: string; token?: string }>(env('NS_SECRET_ARN'));
    const fresh = await nightscoutTreatments(secret).loadTreatments({ start: new Date(since), end: new Date(now) });
    merged = mergeFuel(existing, fresh);
  } catch (err) {
    console.warn(`  ! treatments: ${(err as Error).message} — using the archive only`);
  }
  const body = JSON.stringify(merged);
  console.log(`  fuel: +${merged.length - existing.length} new (${merged.length} total)`);
  if (merged.length > existing.length) {
    await s3.send(
      new PutObjectCommand({ Bucket: DATA_BUCKET(), Key: FUEL_KEY, Body: body, ContentType: 'application/json' }),
    );
  }
  return body;
}

// ---------------------------------------------------------------------------
// Step 4: archive -> /tmp, then bake
// ---------------------------------------------------------------------------

async function stageInputs(fitKeys: string[], csv: string, fuel: string): Promise<void> {
  await rm(TMP, { recursive: true, force: true });
  await mkdir(RUNS_DIR, { recursive: true });
  await mkdir(OUT_DIR, { recursive: true });
  await writeFile(CSV_PATH, csv);
  await writeFile(FUEL_PATH, fuel);
  try {
    const lookups = await getIfPresent(DATA_BUCKET(), LOOKUPS_KEY);
    if (lookups) { JSON.parse(lookups.toString('utf8')); await writeFile(LOOKUPS_PATH, lookups); }
  } catch (err) {
    console.warn(`  ! saved lookups: ${(err as Error).message} — looking everything up again`);
  }

  await pooled(fitKeys, 8, async (key) => {
    const body = await getObject(DATA_BUCKET(), key);
    if (body) await writeFile(join(RUNS_DIR, basename(key)), body);
  });
  console.log(`  staged ${fitKeys.length} FIT file(s) + ${csv.length} bytes of glucose CSV`);
}

/** Keep place names between runs, so a slow day at OpenStreetMap can't rename a race and break its link. */
async function saveLookups(): Promise<void> {
  try {
    await s3.send(
      new PutObjectCommand({ Bucket: DATA_BUCKET(), Key: LOOKUPS_KEY, Body: await readFile(LOOKUPS_PATH), ContentType: 'application/json' }),
    );
  } catch (err) {
    console.warn(`  ! saving lookups: ${(err as Error).message}`);
  }
}

// ---------------------------------------------------------------------------
// Step 5-6: publish + invalidate
// ---------------------------------------------------------------------------

async function publish(): Promise<string[]> {
  const files = await readdir(OUT_DIR);
  await pooled(files, 4, async (file) => {
    await s3.send(
      new PutObjectCommand({
        Bucket: SITE_BUCKET(),
        Key: `${SITE_DATA_PREFIX}${file}`,
        Body: await readFile(join(OUT_DIR, file)),
        ContentType: 'application/json',
        CacheControl: DATA_CACHE_CONTROL,
      }),
    );
  });
  console.log(`  published ${files.length} file(s) to s3://${SITE_BUCKET()}/${SITE_DATA_PREFIX}`);
  await invalidate([`/${SITE_DATA_PREFIX}*`]);
  return files;
}

/**
 * The page and picture behind every shared link. An extra: the map is already
 * published by now, so a failure here is logged and costs only stale previews.
 */
async function publishPages(): Promise<number> {
  try {
    const paths = await buildPages({ data: join(OUT_DIR, 'runs.json'), outDir: PAGES_DIR, siteUrl: env('SITE_URL'), ext: '', fontDir: FONT_DIR });
    await pooled(paths, 16, async (path) => {
      await s3.send(
        new PutObjectCommand({
          Bucket: SITE_BUCKET(),
          Key: path,
          Body: await readFile(join(PAGES_DIR, path)),
          ContentType: path.endsWith('.jpg') ? 'image/jpeg' : 'text/html; charset=utf-8',
          CacheControl: DATA_CACHE_CONTROL,
        }),
      );
    });
    await invalidate(['/run/*', '/race/*', '/year/*']);
    console.log(`  published ${paths.length} link preview file(s)`);
    return paths.length;
  } catch (err) {
    console.warn(`  ! link previews: ${(err as Error).message} — the map itself is published`);
    return 0;
  }
}

async function invalidate(paths: string[]): Promise<void> {

  // The filenames never change, so without this the edges keep serving
  // yesterday's map for up to the cache policy's TTL.
  const res = await cloudfront.send(
    new CreateInvalidationCommand({
      DistributionId: env('DISTRIBUTION_ID'),
      InvalidationBatch: {
        CallerReference: `t1dmap-refresh-${Date.now()}-${paths.length}`,
        Paths: { Quantity: paths.length, Items: paths },
      },
    }),
  );
  console.log(`  invalidation ${res.Invalidation?.Id ?? '?'} for ${paths.join(' ')}`);
}

// ---------------------------------------------------------------------------

export async function handler() {
  const startedAt = Date.now();
  console.log(`▸ t1dmap refresh (data=${DATA_BUCKET()} site=${SITE_BUCKET()})`);

  const knownKeys = await listKeys(DATA_BUCKET(), FIT_PREFIX);
  const knownLabelIds = new Set(knownKeys.map((k) => basename(k, '.fit')));
  console.log(`  archive: ${knownLabelIds.size} FIT file(s) already stored`);

  const downloaded = await syncCorosRuns(knownLabelIds);
  const glucose = await syncGlucose();
  const fuel = await syncFuel();

  const fitKeys = downloaded > 0 ? await listKeys(DATA_BUCKET(), FIT_PREFIX) : knownKeys;
  await stageInputs(fitKeys.filter((k) => k.toLowerCase().endsWith('.fit')), glucose.csv, fuel);

  const stats = await buildData({
    config: {
      runs: [fitRuns({ dir: RUNS_DIR })],
      glucose: [csvGlucose({ file: CSV_PATH })],
      treatments: [fileTreatments({ file: FUEL_PATH })],
      geocodeSpots: true,
    },
    outDir: OUT_DIR,
    cacheFile: LOOKUPS_PATH,
  });
  await saveLookups();

  const files = await publish();
  const pages = await publishPages();
  await rm(TMP, { recursive: true, force: true });

  const summary =
    `✓ refresh complete: ${stats.runCount} runs (+${downloaded} new), ${stats.totalMiles} mi, ` +
    `${glucose.total} glucose readings (+${glucose.added} new), avg ${stats.avgGlucose} mg/dL, ` +
    `${stats.timeInRange}% in range, ${files.length} files and ${pages} link preview files published in ` +
    `${((Date.now() - startedAt) / 1000).toFixed(1)}s`;
  console.log(summary);

  return {
    runs: stats.runCount,
    newRuns: downloaded,
    miles: stats.totalMiles,
    readings: glucose.total,
    newReadings: glucose.added,
    avgGlucose: stats.avgGlucose,
    timeInRange: stats.timeInRange,
    generatedAt: stats.generatedAt,
  };
}
