/** The append-only carbs and insulin archive. Same promise as glucoseStore: rows are only ever added. */
import type { Treatment } from '../../../scripts/sources/types';

/** The shape Nightscout uses, which is also what fileTreatments() reads. */
export interface FuelRow { created_at: string; carbs?: number; insulin?: number }

const key = (r: FuelRow) => `${Date.parse(r.created_at)}|${r.carbs || 0}|${r.insulin || 0}`;

export function parseFuel(text: string): FuelRow[] {
  if (!text.trim()) return [];
  const rows = JSON.parse(text) as unknown;
  if (!Array.isArray(rows)) throw new Error('fuel archive is not a list');
  return rows as FuelRow[];
}

export function newestFuel(rows: FuelRow[]): number | null {
  let newest: number | null = null;
  for (const r of rows) { const t = Date.parse(r.created_at); if (Number.isFinite(t) && (newest === null || t > newest)) newest = t; }
  return newest;
}

export function mergeFuel(existing: FuelRow[], fresh: Treatment[]): FuelRow[] {
  const seen = new Set(existing.map(key));
  const out = [...existing];
  for (const t of fresh) {
    const row: FuelRow = { created_at: t.time, carbs: t.carbs, insulin: t.insulin };
    if (seen.has(key(row))) continue;
    seen.add(key(row)); out.push(row);
  }
  return out.sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
}
