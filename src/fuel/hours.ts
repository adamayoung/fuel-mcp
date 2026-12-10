import { londonParts } from './time.js';
import type { DayHours, Station, Weekday } from './types.js';

/**
 * Whether a station is open at `ms`, from its usual weekly hours (UK time). Undefined when we
 * can't tell: no hours, or the "00:00:00 to 00:00:00, not 24 hours" Fuel Finder sends for days it
 * has no hours for. Bank holiday hours aren't applied: we don't know which days are bank holidays.
 */
export function isOpenAt(station: Station, ms: number): boolean | undefined {
  if (station.temporarilyClosed === true || station.permanentlyClosed === true) return false;
  const { weekday, time } = londonParts(ms);
  const t = time.slice(0, 5);
  // Yesterday's hours may run past midnight into today, e.g. Monday 06:00 to 01:00.
  const yesterday = window(
    station.openingTimes?.days[WEEKDAYS[(WEEKDAYS.indexOf(weekday) + 6) % 7] ?? weekday],
  );
  if (yesterday !== undefined && yesterday.o > yesterday.c && t < yesterday.c) return true;
  const hours = station.openingTimes?.days[weekday];
  if (hours === undefined) return undefined;
  if (hours.is24Hours === true) return true;
  const today = window(hours);
  if (today === undefined) return undefined;
  const { o, c } = today;
  // Past midnight: open from o today; the hours after midnight belong to tomorrow.
  return o < c ? t >= o && t < c : t >= o;
}

const WEEKDAYS: readonly Weekday[] = [
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
  'sunday',
];

/** "HH:MM" open and close, or undefined for 24 hours, no hours or Fuel Finder's 00:00-00:00. */
function window(hours: DayHours | undefined): { o: string; c: string } | undefined {
  if (hours === undefined || hours.is24Hours === true) return undefined;
  const { open, close } = hours;
  if (open === undefined || close === undefined || open === close) return undefined;
  return { o: open.slice(0, 5), c: close.slice(0, 5) };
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
