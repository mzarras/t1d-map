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
// A dedicated units column, when the export ships one (Glooko, some Clarity exports).
const UNIT_PATTERNS = [/glucose\s*units?/i, /^units?$/i, /units?\s*of\s*measure/i, /\bunits?\b/i];

// ---------------------------------------------------------------------------
// Timestamps
// ---------------------------------------------------------------------------

/** Year-first: 2025-01-05T13:00:00Z, 2025/01/05 13:00. Never ambiguous. */
const ISO_RE =
  /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T ]+(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?)?\s*(Z|[+-]\d{2}:?\d{2})?$/i;

/**
 * Day-and-month-first, in some order: 05/01/2025 1:00 PM, 05-01-2025 13:00.
 * Groups: 1=first field, 2=separator, 3=second field, 4=year, 5=h, 6=min, 7=s,
 * 8=AM/PM, 9=offset.
 */
const AMB_RE =
  /^(\d{1,2})([-/.])(\d{1,2})\2(\d{2,4})(?:[T, ]+(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?)?\s*(AM|PM|A\.M\.|P\.M\.)?\s*(Z|[+-]\d{2}:?\d{2})?$/i;

type DateOrder = 'mdy' | 'dmy';

interface Parsed {
  /** Fixed calendar fields, already resolved (year-first inputs). */
  y: number; mo: number; d: number;
  h: number; mi: number; s: number;
  /** Explicit UTC offset in minutes from the string itself, else null. */
  offsetMin: number | null;
  /** True when `mo`/`d` still need day-vs-month disambiguation. */
  ambiguous: boolean;
  /** For ambiguous rows: the raw first/second fields, pre-resolution. */
  a: number; b: number;
  /** Whether this row carried an AM/PM marker (a US-format tell). */
  hadMeridiem: boolean;
  sep: string;
}

function parseOffset(raw: string | undefined): number | null {
  if (!raw) return null;
  if (/^z$/i.test(raw)) return 0;
  const m = raw.match(/^([+-])(\d{2}):?(\d{2})$/);
  if (!m) return null;
  return (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3]));
}

function applyMeridiem(h: number, meridiem: string | undefined): number {
  if (!meridiem) return h;
  const pm = /^p/i.test(meridiem);
  if (h === 12) return pm ? 12 : 0;
  return pm ? h + 12 : h;
}

/** Recognise the shape of one timestamp cell. Returns null if unrecognised. */
function parseShape(raw: string): Parsed | null {
  const s = String(raw ?? '').trim();
  if (!s) return null;

  const iso = s.match(ISO_RE);
  if (iso) {
    return {
      y: Number(iso[1]), mo: Number(iso[2]), d: Number(iso[3]),
      h: Number(iso[4] ?? 0), mi: Number(iso[5] ?? 0), s: Number(iso[6] ?? 0),
      offsetMin: parseOffset(iso[7]),
      ambiguous: false, a: 0, b: 0, hadMeridiem: false, sep: '-',
    };
  }

  const amb = s.match(AMB_RE);
  if (amb) {
    let year = Number(amb[4]);
    if (year < 100) year += year >= 70 ? 1900 : 2000; // 2-digit years
    return {
      y: year, mo: 0, d: 0,
      h: applyMeridiem(Number(amb[5] ?? 0), amb[8]),
      mi: Number(amb[6] ?? 0), s: Number(amb[7] ?? 0),
      offsetMin: parseOffset(amb[9]),
      ambiguous: true, a: Number(amb[1]), b: Number(amb[3]),
      hadMeridiem: !!amb[8], sep: amb[2],
    };
  }
  return null;
}

/** UTC offset (minutes) that `tz` was at the given instant. */
function tzOffsetMinutes(tz: string, utcMs: number): number {
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hour12: false,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  });
  const p: Record<string, number> = {};
  for (const part of dtf.formatToParts(new Date(utcMs))) {
    if (part.type !== 'literal') p[part.type] = Number(part.value);
  }
  const asUTC = Date.UTC(p.year, p.month - 1, p.day, p.hour % 24, p.minute, p.second);
  return (asUTC - utcMs) / 60000;
}

/** Wall-clock fields in `tz` → UTC ms. Two passes settle DST boundaries. */
function zonedToUtcMs(y: number, mo: number, d: number, h: number, mi: number, s: number, tz: string): number {
  const guess = Date.UTC(y, mo - 1, d, h, mi, s);
  const o1 = tzOffsetMinutes(tz, guess);
  const utc = guess - o1 * 60000;
  const o2 = tzOffsetMinutes(tz, utc);
  return o2 === o1 ? utc : guess - o2 * 60000;
}

/**
 * Decide whether ambiguous rows are MM/DD or DD/MM by looking at the whole file:
 * any field above 12 can only be a day. `mmol` is a weak locale tell used only
 * when nothing in the file settles it — mg/dL is essentially a US convention,
 * and the US is essentially the only place that writes month-first.
 */
function resolveOrder(rows: Parsed[], mmol: boolean): { order: DateOrder; reason: string; certain: boolean } {
  let maxA = 0;
  let maxB = 0;
  let anyMeridiem = false;
  let dashes = 0;
  let slashes = 0;
  for (const p of rows) {
    if (!p.ambiguous) continue;
    if (p.a > maxA) maxA = p.a;
    if (p.b > maxB) maxB = p.b;
    if (p.hadMeridiem) anyMeridiem = true;
    if (p.sep === '-') dashes++;
    else slashes++;
  }
  const aIsDay = maxA > 12;
  const bIsDay = maxB > 12;
  if (aIsDay && !bIsDay) return { order: 'dmy', reason: `day-first (saw ${maxA} in the first field)`, certain: true };
  if (bIsDay && !aIsDay) return { order: 'mdy', reason: `month-first (saw ${maxB} in the second field)`, certain: true };

  // No decisive evidence — fall back to format conventions, weakest last.
  if (aIsDay && bIsDay) {
    return { order: 'mdy', reason: `both fields exceed 12 (${maxA}, ${maxB}) — the file mixes formats; assuming month-first`, certain: false };
  }
  if (anyMeridiem) return { order: 'mdy', reason: 'no field >12; AM/PM present, so assuming US month-first', certain: false };
  if (mmol) return { order: 'dmy', reason: 'no field >12; mmol/L units, so assuming non-US day-first', certain: false };
  if (dashes > slashes) return { order: 'dmy', reason: 'no field >12; dash-separated, so assuming day-first (LibreView)', certain: false };
  return { order: 'mdy', reason: 'no field >12; assuming month-first', certain: false };
}

// ---------------------------------------------------------------------------
// Values
// ---------------------------------------------------------------------------

interface RawValue { n: number | null; sentinel: 'high' | 'low' | null }

function parseRawValue(raw: string): RawValue {
  if (raw == null) return { n: null, sentinel: null };
  const s = String(raw).trim();
  if (!s) return { n: null, sentinel: null };
  if (/^high$/i.test(s) || /^hi$/i.test(s)) return { n: null, sentinel: 'high' };
  if (/^low$/i.test(s) || /^lo$/i.test(s)) return { n: null, sentinel: 'low' };
  // European decimal comma: "5,6" → 5.6. Strip thousands separators first.
  const cleaned = s.replace(/\s/g, '').replace(/(\d),(\d{3})\b/g, '$1$2').replace(',', '.');
  const v = parseFloat(cleaned);
  if (!Number.isFinite(v) || v <= 0) return { n: null, sentinel: null };
  return { n: v, sentinel: null };
}

function median(values: number[]): number {
  if (values.length === 0) return NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Most common non-empty value in a column, or null. */
function modalValue(rows: Record<string, string>[], col: string | null): string | null {
  if (!col) return null;
  const counts = new Map<string, number>();
  for (const r of rows) {
    const v = String(r[col] ?? '').trim();
    if (v) counts.set(v, (counts.get(v) ?? 0) + 1);
  }
  let best: string | null = null;
  let bestN = 0;
  for (const [v, n] of counts) if (n > bestN) { best = v; bestN = n; }
  return best;
}

// ---------------------------------------------------------------------------

export function csvGlucose(opts: { file: string; timezone?: string }): GlucoseSource {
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
      if (!timeCol || !glucoseCol) {
        throw new Error(`Could not identify columns in ${opts.file} (have: ${headers.join(', ')})`);
      }
      const unitCol = pickColumn(headers.filter((h) => h !== glucoseCol && h !== timeCol), UNIT_PATTERNS);

      // --- Pass 1: shapes + raw values ---------------------------------------
      const shapes: (Parsed | null)[] = new Array(rows.length);
      const values: RawValue[] = new Array(rows.length);
      const badTimeSamples: string[] = [];
      let badTime = 0;
      let badValue = 0;
      for (let i = 0; i < rows.length; i++) {
        const rawTime = rows[i][timeCol];
        const shape = parseShape(rawTime);
        shapes[i] = shape;
        if (!shape) {
          badTime++;
          if (badTimeSamples.length < 5 && String(rawTime ?? '').trim()) {
            badTimeSamples.push(`row ${headerIdx + 2 + i}: "${String(rawTime).trim()}"`);
          }
        }
        const v = parseRawValue(rows[i][glucoseCol]);
        values[i] = v;
        if (v.n == null && v.sentinel == null) badValue++;
      }

      // --- Units --------------------------------------------------------------
      const numeric = values.map((v) => v.n).filter((n): n is number => n != null);
      const med = median(numeric);
      const nameSaysMmol = /mmol/i.test(glucoseCol);
      const unitCell = modalValue(rows, unitCol);
      const colSaysMmol = unitCell ? /mmol/i.test(unitCell) : null;
      const declaredMmol = colSaysMmol ?? nameSaysMmol;

      let mmol: boolean;
      let unitReason: string;
      if (Number.isFinite(med)) {
        if (med < 30) {
          mmol = true;
          unitReason = `median ${med.toFixed(1)} → mmol/L`;
        } else if (med > 40) {
          mmol = false;
          unitReason = `median ${med.toFixed(0)} → mg/dL`;
        } else {
          mmol = declaredMmol;
          unitReason = `median ${med.toFixed(1)} is inconclusive; trusting declared ${declaredMmol ? 'mmol/L' : 'mg/dL'}`;
        }
        if (Number.isFinite(med) && (med < 30 || med > 40) && mmol !== declaredMmol) {
          console.warn(
            `  ! csv: column/unit says ${declaredMmol ? 'mmol/L' : 'mg/dL'} but the values say ` +
            `${mmol ? 'mmol/L' : 'mg/dL'} (${unitReason}) — trusting the values`,
          );
        }
      } else {
        mmol = declaredMmol;
        unitReason = `no numeric values; trusting declared ${declaredMmol ? 'mmol/L' : 'mg/dL'}`;
      }
      // "High"/"Low" are censored readings; record them at the reporting limits
      // (already mg/dL, so they skip the mmol conversion below).
      const HIGH = 400;
      const LOW = 40;

      // --- Timestamps: resolve order, then convert ---------------------------
      const parsedShapes = shapes.filter((s): s is Parsed => s != null);
      const anyAmbiguous = parsedShapes.some((s) => s.ambiguous);
      const { order, reason, certain } = resolveOrder(parsedShapes, mmol);
      const tz = opts.timezone;
      const localZone = tz ?? Intl.DateTimeFormat().resolvedOptions().timeZone ?? 'system local';
      let needsZone = false;

      const readings: GlucoseReading[] = [];
      let badDate = 0;
      for (let i = 0; i < rows.length; i++) {
        const shape = shapes[i];
        const v = values[i];
        if (!shape) continue;
        const value = v.sentinel === 'high' ? HIGH
          : v.sentinel === 'low' ? LOW
          : v.n == null ? null
          : mmol ? v.n * 18 : v.n;
        if (value == null) continue;

        let mo: number;
        let d: number;
        if (shape.ambiguous) {
          mo = order === 'mdy' ? shape.a : shape.b;
          d = order === 'mdy' ? shape.b : shape.a;
        } else {
          mo = shape.mo;
          d = shape.d;
        }
        if (mo < 1 || mo > 12 || d < 1 || d > 31 || shape.h > 23 || shape.mi > 59) { badDate++; continue; }

        let ms: number;
        if (shape.offsetMin != null) {
          ms = Date.UTC(shape.y, mo - 1, d, shape.h, shape.mi, shape.s) - shape.offsetMin * 60000;
        } else {
          needsZone = true;
          ms = tz
            ? zonedToUtcMs(shape.y, mo, d, shape.h, shape.mi, shape.s, tz)
            : new Date(shape.y, mo - 1, d, shape.h, shape.mi, shape.s).getTime();
        }
        if (!Number.isFinite(ms)) { badDate++; continue; }
        readings.push({ time: new Date(ms).toISOString(), value: Math.round(value) });
      }

      // --- Report -------------------------------------------------------------
      const total = rows.length;
      const dropped = total - readings.length;
      console.log(
        `  csv: ${readings.length} readings (time="${timeCol}", glucose="${glucoseCol}"` +
        `${unitCol ? `, units="${unitCol}"` : ''})`,
      );
      console.log(`  csv: units ${mmol ? 'mmol/L → mg/dL' : 'mg/dL'} — ${unitReason}`);
      if (anyAmbiguous) {
        // A wrong guess here silently relabels every date, so say so out loud.
        const line = `csv: date order ${order.toUpperCase()} — ${reason}`;
        if (certain) console.log(`  ${line}`);
        else console.warn(`  !! ${line} (GUESS — check the dates below against your export)`);
      }
      if (needsZone) {
        console.log(`  csv: timestamps have no UTC offset — interpreting as ${localZone}${tz ? '' : ' (build machine); pass { timezone } to pin it'}`);
      }

      if (total > 0 && readings.length === 0) {
        throw new Error(
          `${opts.file}: parsed 0 usable readings from ${total} rows ` +
          `(${badTime} unparseable timestamps, ${badValue} unparseable values, ${badDate} implausible dates). ` +
          (badTimeSamples.length ? `Sample timestamps: ${badTimeSamples.join('; ')}. ` : '') +
          `Refusing to continue with an empty glucose source.`,
        );
      }
      if (dropped / Math.max(1, total) > 0.05) {
        console.warn(
          `  !! csv: dropped ${dropped}/${total} rows (${((dropped / total) * 100).toFixed(1)}%) — ` +
          `${badTime} unparseable timestamps, ${badValue} unparseable values, ${badDate} implausible dates`,
        );
        if (badTimeSamples.length) {
          console.warn(`  !! csv: example bad timestamps → ${badTimeSamples.join('; ')}`);
        }
      }
      return readings;
    },
  };
}
