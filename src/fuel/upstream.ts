import { z } from 'zod';

/**
 * Fuel Finder's raw shapes. The API has had breaking changes (fields added and removed in
 * February 2026), so every field except node_id is optional, nulls are allowed, and unknown keys
 * pass through. Records that fail even this are dropped one by one, never the whole batch.
 */

const text = z.string().nullish();
const flag = z.boolean().nullish();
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
  amenities: z.array(z.string()).nullish(),
  fuel_types: z.array(z.string()).nullish(),
  opening_times: z
    .looseObject({
      usual_days: z.record(z.string(), RawDayHours.nullish()).nullish(),
      bank_holiday: RawBankHoliday.nullish(),
    })
    .nullish(),
});
export type RawStation = z.infer<typeof RawStation>;

export const RawPriceItem = z.looseObject({
  fuel_type: z.string().min(1).max(40),
  price: z.union([z.number(), z.string()]).nullish(),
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
): { records: T[]; rejected: number } {
  if (!Array.isArray(items)) return { records: [], rejected: 0 };
  const records: T[] = [];
  let rejected = 0;
  for (const item of items) {
    const parsed = schema.safeParse(item);
    if (parsed.success) records.push(parsed.data);
    else rejected++;
  }
  return { records, rejected };
}
