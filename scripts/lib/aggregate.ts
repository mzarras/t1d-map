/** Distance and geocoding helpers. */

export const METERS_PER_MILE = 1609.344;

export function haversineMeters(aLng: number, aLat: number, bLng: number, bLat: number): number {
  const R = 6371000;
  const dLat = ((bLat - aLat) * Math.PI) / 180;
  const dLng = ((bLng - aLng) * Math.PI) / 180;
  const la1 = (aLat * Math.PI) / 180;
  const la2 = (bLat * Math.PI) / 180;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

// Best-effort reverse geocode via OpenStreetMap Nominatim. Never throws; returns
// null on any failure (offline, rate-limited, blocked) so the build still succeeds.
export async function geocode(lat: number, lng: number, zoom = 17): Promise<string | null> {
  try {
    const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat}&lon=${lng}&zoom=${zoom}&accept-language=en`;
    const res = await fetch(url, {
      headers: { 'User-Agent': 't1dmap/0.2 (open-source running+glucose map)' },
      // Nominatim is a courtesy service; never let it hang the build.
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return null;
    const j = (await res.json()) as { address?: Record<string, string> };
    const a = j.address ?? {};
    if (zoom <= 10) return a.city || a.town || a.village || a.municipality || a.county || null;
    return a.road || a.pedestrian || a.path || a.neighbourhood || a.suburb || a.park || null;
  } catch {
    return null;
  }
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
