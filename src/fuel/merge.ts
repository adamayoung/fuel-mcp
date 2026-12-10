import { normalisePpl } from './normalise.js';
import { RawPriceItem, type RawStation, type RawStationPrices, parseEach } from './upstream.js';
import {
  type DayHours,
  type OpeningTimes,
  type Price,
  type Station,
  type StationPrices,
  WEEKDAYS,
} from './types.js';

/** Drop null, undefined and empty strings, so optional fields are omitted rather than null. */
function opt(value: string | null | undefined): string | undefined {
  if (value === null || value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}

function bool(value: boolean | null | undefined): boolean | undefined {
  return value === null || value === undefined ? undefined : value;
}

function num(value: number | string | null | undefined): number | undefined {
  if (value === null || value === undefined || value === '') return undefined;
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : undefined;
}

function compact<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T;
}

function hours(
  raw:
    | { open?: string | null; close?: string | null; is_24_hours?: boolean | null }
    | null
    | undefined,
): DayHours | undefined {
  if (raw === null || raw === undefined) return undefined;
  const result = compact<DayHours>({
    open: opt(raw.open),
    close: opt(raw.close),
    is24Hours: bool(raw.is_24_hours),
  });
  return Object.keys(result).length === 0 ? undefined : result;
}

function openingTimes(raw: RawStation['opening_times']): OpeningTimes | undefined {
  if (raw === null || raw === undefined) return undefined;
  const days: OpeningTimes['days'] = {};
  for (const day of WEEKDAYS) {
    const value = hours(raw.usual_days?.[day]);
    if (value !== undefined) days[day] = value;
  }
  const bh = raw.bank_holiday;
  const bankHoliday =
    bh === null || bh === undefined
      ? undefined
      : compact({
          type: opt(bh.type),
          open: opt(bh.open_time),
          close: opt(bh.close_time),
          is24Hours: bool(bh.is_24_hours),
        });
  if (Object.keys(days).length === 0 && bankHoliday === undefined) return undefined;
  return compact({ days, bankHoliday });
}

/** A valid UK-ish coordinate pair, or undefined (some records carry 0,0 or swapped values). */
function coords(lat: number | undefined, lon: number | undefined) {
  if (lat === undefined || lon === undefined) return {};
  if (lat < 49 || lat > 61.5 || lon < -9 || lon > 2.5) return {};
  return { lat, lon };
}

export function toStation(raw: RawStation): Station {
  const location = raw.location ?? undefined;
  return compact<Station>({
    id: raw.node_id.toLowerCase(),
    name: opt(raw.trading_name),
    brand: opt(raw.brand_name),
    phone: opt(raw.public_phone_number),
    address: compact({
      line1: opt(location?.address_line_1),
      line2: opt(location?.address_line_2),
      city: opt(location?.city),
      county: opt(location?.county),
      country: opt(location?.country),
      postcode: opt(location?.postcode)?.toUpperCase(),
    }),
    ...coords(num(location?.latitude), num(location?.longitude)),
    motorway: bool(raw.is_motorway_service_station),
    supermarket: bool(raw.is_supermarket_service_station),
    temporarilyClosed: bool(raw.temporary_closure),
    permanentlyClosed: bool(raw.permanent_closure),
    permanentClosureDate: opt(raw.permanent_closure_date),
    amenities: (raw.amenities ?? []).filter((a) => a.trim() !== ''),
    fuelTypes: (raw.fuel_types ?? []).filter((f) => f.trim() !== ''),
    openingTimes: openingTimes(raw.opening_times),
  });
}

export interface PriceMergeResult {
  /** Price records applied. */
  applied: number;
  /** Price records dropped: unparseable, or a price outside 50p to 500p. */
  rejected: number;
}

/** Sort key for a price record: when it took effect, falling back to when it was reported. */
function priceTime(price: Price | undefined): string {
  return price?.effectiveAt ?? price?.updatedAt ?? '';
}

/**
 * Apply one station's price records to `prices`. A record older than the one we hold (an overlap
 * window replaying history) is skipped, so applying the same batch twice changes nothing. A bad
 * price keeps the last good one.
 */
export function mergePrices(
  prices: Record<string, StationPrices>,
  raw: RawStationPrices,
): PriceMergeResult {
  const id = raw.node_id.toLowerCase();
  const { records, rejected: unparsed } = parseEach(RawPriceItem, raw.fuel_prices);
  let applied = 0;
  let rejected = unparsed;
  const current = prices[id] ?? {};
  for (const item of records) {
    const ppl = normalisePpl(item.price);
    if (ppl === undefined) {
      rejected++;
      continue;
    }
    const next = compact<Price>({
      ppl,
      updatedAt: opt(item.price_last_updated),
      effectiveAt: opt(item.price_change_effective_timestamp),
    });
    const fuel = item.fuel_type.trim().toUpperCase();
    const held = current[fuel];
    if (held !== undefined && priceTime(next) !== '' && priceTime(next) < priceTime(held)) continue;
    current[fuel] = next;
    applied++;
  }
  if (Object.keys(current).length > 0) prices[id] = current;
  return { applied, rejected };
}

export interface PriceChange {
  stationId: string;
  fuel: string;
  price: Price;
  /** The price before, when we had one. */
  previousPpl?: number;
}

/**
 * Every station and fuel whose price differs from `before`. With no `before` (the first run),
 * every current price is a change: that is the history's baseline.
 */
export function diffPrices(
  before: Record<string, StationPrices> | undefined,
  after: Record<string, StationPrices>,
): PriceChange[] {
  const changes: PriceChange[] = [];
  for (const [stationId, fuels] of Object.entries(after)) {
    for (const [fuel, price] of Object.entries(fuels)) {
      const previous = before?.[stationId]?.[fuel];
      if (previous !== undefined && previous.ppl === price.ppl) continue;
      changes.push(
        previous === undefined
          ? { stationId, fuel, price }
          : { stationId, fuel, price, previousPpl: previous.ppl },
      );
    }
  }
  return changes;
}
