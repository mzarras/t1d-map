/**
 * Shared glucose zone colors for map components.
 *
 * Follows CGM industry convention (Dexcom/Libre):
 *   green = in-range, yellow = high, orange = very high,
 *   coral = low, crimson = very low.
 */

import type { GlucoseZone } from './glucoseMapInterpolation';

export const MAP_ZONE_COLORS: Record<string, string> = {
  inRange:        '#34D399', // bright emerald green
  borderlineHigh: '#FBBF24', // rich warm gold
  high:           '#FB923C', // glowing warm orange
  borderlineLow:  '#F87171', // soft coral red
  low:            '#DC2626', // deep crimson
  null:           '#94A3B8', // slate-300
};

export function mapZoneColor(zone: GlucoseZone): string {
  if (zone === null) return MAP_ZONE_COLORS['null'];
  return MAP_ZONE_COLORS[zone] ?? MAP_ZONE_COLORS['null'];
}

export const MAP_LEGEND_ITEMS: { label: string; color: string }[] = [
  { label: 'In Range',  color: MAP_ZONE_COLORS.inRange },
  { label: 'High',      color: MAP_ZONE_COLORS.borderlineHigh },
  { label: 'Very High', color: MAP_ZONE_COLORS.high },
  { label: 'Low',       color: MAP_ZONE_COLORS.borderlineLow },
  { label: 'Very Low',  color: MAP_ZONE_COLORS.low },
  { label: 'No Data',   color: MAP_ZONE_COLORS['null'] },
];
