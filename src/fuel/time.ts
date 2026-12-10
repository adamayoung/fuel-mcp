import type { Weekday } from './types.js';

const LONDON = 'Europe/London';

const parts = new Intl.DateTimeFormat('en-GB', {
  timeZone: LONDON,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  weekday: 'long',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

/** The UK calendar day, weekday and "HH:MM:SS" for an instant. */
export function londonParts(ms: number): { day: string; weekday: Weekday; time: string } {
  const p = Object.fromEntries(parts.formatToParts(ms).map((x) => [x.type, x.value]));
  return {
    day: `${p.year}-${p.month}-${p.day}`,
    weekday: String(p.weekday).toLowerCase() as Weekday,
    time: `${p.hour}:${p.minute}:${p.second}`,
  };
}

/** yyyy-MM-dd for the UK day before `day`. */
export function previousDay(day: string): string {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
}

/** An ISO instant as UK local time with offset, e.g. 2026-12-09T07:12:00+00:00. */
export function londonIso(iso: string | undefined): string | undefined {
  if (iso === undefined) return undefined;
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso;
  const { day, time } = londonParts(ms);
  const offsetMinutes = Math.round(
    (Date.parse(`${day}T${time}Z`) - Math.floor(ms / 1000) * 1000) / 60_000,
  );
  const sign = offsetMinutes < 0 ? '-' : '+';
  const abs = Math.abs(offsetMinutes);
  return `${day}T${time}${sign}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`;
}

/**
 * Milliseconds for a Fuel Finder timestamp, or undefined. Accepts ISO 8601 with a "T" or a space,
 * with or without seconds, fraction and offset; one with no offset is read as UTC, so the result
 * doesn't depend on the machine's time zone.
 */
export function parseInstant(text: string | undefined): number | undefined {
  if (text === undefined) return undefined;
  const m =
    /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?)\s*(Z|[+-]\d{2}:?\d{2})?$/i.exec(
      text.trim(),
    );
  if (m === null) return undefined;
  const zone =
    m[3] === undefined
      ? 'Z'
      : m[3].toUpperCase() === 'Z'
        ? 'Z'
        : m[3].replace(/^([+-]\d{2})(\d{2})$/, '$1:$2');
  const time = (m[2] ?? '').replace(/(\.\d{3})\d+$/, '$1');
  const ms = Date.parse(`${m[1]}T${time}${zone}`);
  return Number.isFinite(ms) ? ms : undefined;
}
