/**
 * Glucose from a CSV export. Auto-detects the common CGM formats —
 * Dexcom Clarity, LibreView, and Glooko — by sniffing the header row (each
 * ships a few preamble lines before the real header, which we skip).
 *
 *   import { csvGlucose } from './scripts/sources/csvGlucose';
 *   csvGlucose({ file: 'data-in/glucose.csv' })
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'csv-parse/sync';
import type { GlucoseSource, GlucoseReading } from './types';

// Pick the best-matching column header against an ordered list of patterns.
function pickColumn(headers: string[], patterns: RegExp[]): string | null {
  for (const re of patterns) {
    const hit = headers.find((h) => re.test(h));
    if (hit) return hit;
  }
  return null;
}

const TIME_PATTERNS = [/device timestamp/i, /timestamp/i, /^time$/i, /date.*time/i, /time/i, /date/i];
const GLUCOSE_PATTERNS = [
  /historic glucose.*mg\/dl/i,
  /glucose value.*mg\/dl/i,
  /glucose.*mg\/dl/i,
  /scan glucose.*mg\/dl/i,
  /historic glucose.*mmol/i,
  /glucose.*mmol/i,
  /glucose/i,
  /sgv/i,
  /mg\/dl/i,
];

function parseValue(raw: string, mmol: boolean): number | null {
  if (raw == null) return null;
  const s = String(raw).trim();
  if (!s) return null;
  if (/^high$/i.test(s)) return 400;
  if (/^low$/i.test(s)) return 40;
  let v = parseFloat(s.replace(',', '.'));
  if (!Number.isFinite(v) || v <= 0) return null;
  if (mmol) v *= 18; // mmol/L → mg/dL
  return v;
}

export function csvGlucose(opts: { file: string }): GlucoseSource {
  return {
    name: 'csv',
    async loadGlucose() {
      const content = readFileSync(resolve(process.cwd(), opts.file), 'utf8');
      const lines = content.split(/\r?\n/);

      // Find the header row: the first line that names both a time and a glucose column.
      let headerIdx = -1;
      for (let i = 0; i < lines.length; i++) {
        const cells = lines[i].split(',');
        const hasTime = cells.some((c) => /time|timestamp|date/i.test(c));
        const hasGlucose = cells.some((c) => /glucose|sgv|mg\/dl|mmol/i.test(c));
        if (hasTime && hasGlucose) { headerIdx = i; break; }
      }
      if (headerIdx < 0) throw new Error(`Could not find a glucose/time header in ${opts.file}`);

      const rows: Record<string, string>[] = parse(lines.slice(headerIdx).join('\n'), {
        columns: true,
        skip_empty_lines: true,
        relax_column_count: true,
        relax_quotes: true,
      });
      const headers = Object.keys(rows[0] ?? {});
      const timeCol = pickColumn(headers, TIME_PATTERNS);
      const glucoseCol = pickColumn(headers, GLUCOSE_PATTERNS);
      if (!timeCol || !glucoseCol) throw new Error(`Could not identify columns in ${opts.file} (have: ${headers.join(', ')})`);
      const mmol = /mmol/i.test(glucoseCol);

      const readings: GlucoseReading[] = [];
      for (const row of rows) {
        const value = parseValue(row[glucoseCol], mmol);
        const t = new Date(row[timeCol]);
        if (value != null && !isNaN(t.getTime())) {
          readings.push({ time: t.toISOString(), value: Math.round(value) });
        }
      }
      console.log(`  csv: ${readings.length} readings (time="${timeCol}", glucose="${glucoseCol}")`);
      return readings;
    },
  };
}
