/**
 * Glucose from a CSV export. Auto-detects the common CGM formats —
 * Dexcom Clarity, LibreView, and Glooko — by sniffing the header row (each
 * ships a few preamble lines before the real header, which we skip).
 *
 *   import { csvGlucose } from './scripts/sources/csvGlucose';
 *   csvGlucose({ file: 'data-in/glucose.csv' })
 *   csvGlucose({ file: 'data-in/glucose.csv', timezone: 'America/New_York' })
 *
 * Two things these exports get wrong often enough to be worth real code:
 *
 *  1. Timestamps. US exports write MM/DD/YYYY, European ones DD-MM-YYYY or
 *     DD/MM/YYYY, and none of them say which. `new Date()` rejects the European
 *     dash form outright (every row silently vanishes) and happily parses the
 *     European slash form with day and month swapped. So we recognise the known
 *     shapes explicitly and disambiguate day-vs-month by scanning the whole file
 *     for a field that exceeds 12.
 *  2. Units. The column name is not reliable, so the value distribution decides:
 *     nobody's median glucose is 7 mg/dL or 140 mmol/L.
 */

import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { parseCsvGlucose } from '../lib/parseCsvGlucose';
import type { GlucoseSource } from './types';

export function csvGlucose(opts: { file: string; timezone?: string }): GlucoseSource {
  return {
    name: 'csv',
    async loadGlucose() {
      return parseCsvGlucose(await readFile(resolve(process.cwd(), opts.file), 'utf8'), opts.file, opts.timezone);
    },
  };
}
