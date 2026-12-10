import { londonParts } from './time.js';
import type { DayHours, Station } from './types.js';

/**
 * Whether a station is open at `ms`, from its usual weekly hours (UK time). Undefined when we
 * can't tell: no hours, or the "00:00:00 to 00:00:00, not 24 hours" Fuel Finder sends for days it
 * has no hours for. Bank holiday hours aren't applied: we don't know which days are bank holidays.
 */
export function isOpenAt(station: Station, ms: number): boolean | undefined {
  if (station.temporarilyClosed === true || station.permanentlyClosed === true) return false;
  const { weekday, time } = londonParts(ms);
  const hours = station.openingTimes?.days[weekday];
  if (hours === undefined) return undefined;
  if (hours.is24Hours === true) return true;
  const { open, close } = hours;
  if (open === undefined || close === undefined || open === close) return undefined;
  const o = open.slice(0, 5);
  const c = close.slice(0, 5);
  const t = time.slice(0, 5);
  // Past midnight, e.g. 06:00 to 01:00.
  return o < c ? t >= o && t < c : t >= o || t < c;
}

/** "06:00-23:00", "24 hours" or undefined, for compact answers. */
export function formatHours(hours: DayHours | undefined): string | undefined {
  if (hours === undefined) return undefined;
  if (hours.is24Hours === true) return '24 hours';
  if (hours.open === undefined || hours.close === undefined || hours.open === hours.close) {
    return undefined;
  }
  return `${hours.open.slice(0, 5)}-${hours.close.slice(0, 5)}`;
}
