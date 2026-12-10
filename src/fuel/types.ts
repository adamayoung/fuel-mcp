/**
 * Our own lean model of the Fuel Finder data, built from the upstream records by `merge.ts`.
 * The collector writes it to Blob storage as a snapshot; the MCP server only reads it.
 * Optional fields are omitted, never null. Timestamps are kept exactly as Fuel Finder sent them.
 */

export type Weekday =
  'monday' | 'tuesday' | 'wednesday' | 'thursday' | 'friday' | 'saturday' | 'sunday';

export const WEEKDAYS: readonly Weekday[] = [
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
  'sunday',
];

export interface DayHours {
  /** "HH:MM:SS" UK local time, as sent. */
  open?: string;
  close?: string;
  is24Hours?: boolean;
}

export interface OpeningTimes {
  days: Partial<Record<Weekday, DayHours>>;
  bankHoliday?: DayHours & { type?: string };
}

export interface Address {
  line1?: string;
  line2?: string;
  city?: string;
  county?: string;
  country?: string;
  postcode?: string;
}

export interface Station {
  /** Fuel Finder's node_id: 64 hex characters. */
  id: string;
  name?: string;
  brand?: string;
  phone?: string;
  address: Address;
  lat?: number;
  lon?: number;
  motorway?: boolean;
  supermarket?: boolean;
  temporarilyClosed?: boolean;
  permanentlyClosed?: boolean;
  permanentClosureDate?: string;
  amenities: string[];
  fuelTypes: string[];
  openingTimes?: OpeningTimes;
}

export interface Price {
  /** Pence per litre, normalised (see normalise.ts). */
  ppl: number;
  /** price_last_updated, verbatim. */
  updatedAt?: string;
  /** price_change_effective_timestamp, verbatim. */
  effectiveAt?: string;
}

/** Last known price per fuel code for one station. */
export type StationPrices = Record<string, Price>;

export interface Snapshot {
  version: 1;
  /** When the collector run that wrote this started (ISO 8601, UTC). */
  generatedAt: string;
  /** Last full resync of both resources. */
  lastFullAt: string;
  /** Start of the last successful station pull; the next incremental pull goes from here. */
  stationsCursor: string;
  /** Start of the last successful price pull. */
  pricesCursor: string;
  /** The last UK calendar day (yyyy-MM-dd) written to the daily stats table. */
  lastStatsDay?: string;
  stations: Record<string, Station>;
  prices: Record<string, StationPrices>;
}
