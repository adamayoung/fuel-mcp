import { z } from 'zod';

/**
 * Fuel Finder's raw shapes. The API has had breaking changes (fields added and removed in
 * February 2026), so every field except node_id is optional, nulls are allowed, and unknown keys
 * pass through. A descriptive field of the wrong type is read as missing, so it can't cost us the
 * forecourt. Records that fail even this (no id, or a location or price list we can't read) are
 * dropped one by one, never the whole batch, and the collector keeps what it held for them.
 */

const text = z.string().nullish().catch(undefined);
/** Accepts "true" and "false" too: read as missing, a closed forecourt would look open. */
const flag = z
  .preprocess((value) => {
    const word = typeof value === 'string' ? value.trim().toLowerCase() : undefined;
    return word === 'true' ? true : word === 'false' ? false : value;
  }, z.boolean().nullish())
  .catch(undefined);
const words = z.array(z.string()).nullish().catch(undefined);
// Not caught: a forecourt with no coordinates drops out of every search, so an unreadable one is
// rejected and its last good record kept.
const coord = z.union([z.number(), z.string()]).nullish();

export const NODE_ID = /^[0-9a-f]{64}$/i;

const RawDayHours = z.looseObject({
  open: text,
  close: text,
  is_24_hours: flag,
});

const RawBankHoliday = z.looseObject({
  type: text,
  open_time: text,
  close_time: text,
  is_24_hours: flag,
});

export const RawStation = z.looseObject({
  node_id: z.string().regex(NODE_ID),
  trading_name: text,
  brand_name: text,
  public_phone_number: text,
  temporary_closure: flag,
  permanent_closure: flag,
  permanent_closure_date: text,
  is_motorway_service_station: flag,
  is_supermarket_service_station: flag,
  location: z
    .looseObject({
      address_line_1: text,
      address_line_2: text,
      city: text,
      county: text,
      country: text,
      postcode: text,
      latitude: coord,
      longitude: coord,
    })
    .nullish(),
  amenities: words,
  fuel_types: words,
  opening_times: z
    .looseObject({
      usual_days: z
        .record(z.string(), RawDayHours.nullish().catch(undefined))
        .nullish()
        .catch(undefined),
      bank_holiday: RawBankHoliday.nullish().catch(undefined),
    })
    .nullish()
    .catch(undefined),
});
export type RawStation = z.infer<typeof RawStation>;

export const RawPriceItem = z.looseObject({
  fuel_type: z.string().min(1).max(40),
  price: z.union([z.number(), z.string()]).nullish().catch(undefined),
  price_last_updated: text,
  price_change_effective_timestamp: text,
});
export type RawPriceItem = z.infer<typeof RawPriceItem>;

export const RawStationPrices = z.looseObject({
  node_id: z.string().regex(NODE_ID),
  trading_name: text,
  public_phone_number: text,
  fuel_prices: z.array(z.unknown()).nullish(),
});
export type RawStationPrices = z.infer<typeof RawStationPrices>;

/** Parse each element on its own: one bad record costs that record, not the batch. */
export function parseEach<T>(
  schema: z.ZodType<T>,
  items: unknown,
): { records: T[]; rejected: number; rejectedItems: unknown[] } {
  if (!Array.isArray(items)) return { records: [], rejected: 0, rejectedItems: [] };
  const records: T[] = [];
  const rejectedItems: unknown[] = [];
  for (const item of items) {
    const parsed = schema.safeParse(item);
    if (parsed.success) records.push(parsed.data);
    else rejectedItems.push(item);
  }
  return { records, rejected: rejectedItems.length, rejectedItems };
}

/** The station id of a record that failed its schema, if that much is readable. */
export function nodeIdOf(item: unknown): string | undefined {
  if (typeof item !== 'object' || item === null || !('node_id' in item)) return undefined;
  const id = item.node_id;
  return typeof id === 'string' && NODE_ID.test(id) ? id.toLowerCase() : undefined;
}
