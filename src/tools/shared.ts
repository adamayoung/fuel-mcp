import { z } from 'zod';
import { FUEL_CODE, FUEL_TYPES, fuelLabel, KNOWN_FUELS, resolveFuel } from '../fuel/fuelTypes.js';
import { distanceMiles, inUk } from '../fuel/geo.js';
import { formatHours, isOpenAt } from '../fuel/hours.js';
import { STALE_AFTER_MS, type FuelData } from '../fuel/store.js';
import { londonIso, londonParts, parseInstant } from '../fuel/time.js';
import type { Price, Station } from '../fuel/types.js';
import { LocationError, type Place } from '../location/postcodes.js';
import type { ToolContext } from '../mcp/context.js';
import { ToolInputError } from './result.js';

/** The Open Government Licence attribution and Fair Use Policy display rules. */
export const ATTRIBUTION =
  'Contains public sector information licensed under the Open Government Licence v3.0. ' +
  'Source: Fuel Finder (GOV.UK).';
export const REPORT_DISCREPANCY_URL =
  'https://www.gov.uk/guidance/report-an-error-in-fuel-prices-or-forecourt-details';
/** A price not changed or confirmed for this long is flagged stale. */
export const STALE_PRICE_MS = 72 * 60 * 60_000;
const DAY_MS = 24 * 60 * 60_000;

/** One default search radius for every tool that takes a place, so answers line up. */
export const DEFAULT_RADIUS_MILES = 5;
export const MAX_RADIUS_MILES = 25;

/** The radiusMiles input every location tool shares. */
export const radiusInput = z
  .number()
  .min(0.5)
  .max(MAX_RADIUS_MILES)
  .default(DEFAULT_RADIUS_MILES)
  .describe(`Search radius in miles (default ${DEFAULT_RADIUS_MILES}).`);

const fuelChoices = KNOWN_FUELS.map((code) => `${code} (${FUEL_TYPES[code].aliases[0]})`).join(
  ', ',
);

export const fuelInput = z
  .string()
  .trim()
  .min(1)
  .max(40)
  .describe(
    `Fuel grade, as a code or a plain name: ${fuelChoices}. Pick the one the user's car takes ` +
      "(a diesel car is B7_STANDARD, a petrol car E10). Defaults to the server's default fuel, " +
      'usually E10 petrol, so pass it whenever you know the car.',
  );

/** Location inputs shared by every tool that takes a place. */
export const locationInput = {
  postcode: z
    .string()
    .trim()
    .min(2)
    .max(60)
    .optional()
    .describe(
      'A UK postcode ("TT1 1AA"), outcode ("TT1") or town name ("York"). Use this or lat/lon.',
    ),
  lat: z.number().min(49).max(61).optional().describe('Latitude, with lon (e.g. from device GPS).'),
  lon: z.number().min(-9).max(2.5).optional().describe('Longitude, with lat.'),
};

export interface LocationArgs {
  postcode?: string;
  lat?: number;
  lon?: number;
}

export interface ResolvedLocation extends Place {
  /** Where the location came from: what the call sent, or the server's home setting. */
  source: 'postcode' | 'coordinates' | 'home';
}

/**
 * The place a call is about: lat/lon, then postcode or place, then HOME_LOCATION. The home
 * location is personal, so the answer labels it "home" and never echoes it.
 */
export async function resolveLocation(
  context: ToolContext,
  args: LocationArgs,
): Promise<ResolvedLocation> {
  if (args.lat !== undefined || args.lon !== undefined) {
    if (args.lat === undefined || args.lon === undefined) {
      throw new ToolInputError('invalid', 'Send lat and lon together, or a postcode instead.');
    }
    if (!inUk(args.lat, args.lon)) {
      throw new ToolInputError(
        'invalid',
        'That point is outside the UK. Fuel Finder covers the UK only.',
      );
    }
    return { lat: args.lat, lon: args.lon, label: 'given coordinates', source: 'coordinates' };
  }
  if (args.postcode !== undefined) {
    return { ...(await context.postcodes.lookup(args.postcode)), source: 'postcode' };
  }
  const home = context.defaults.homeLocation;
  if (home === undefined) {
    throw new ToolInputError(
      'invalid',
      'No location given and this server has no home location set. Ask the user for a postcode or town, or send lat and lon.',
    );
  }
  const coords = /^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/.exec(home);
  const place: Place =
    coords?.[1] !== undefined && coords[2] !== undefined
      ? { lat: Number(coords[1]), lon: Number(coords[2]), label: 'home' }
      : await lookupHome(context, home);
  return { ...place, label: 'home', source: 'home' };
}

/**
 * Look up HOME_LOCATION. The lookup's own errors quote what was looked up, and the home location
 * is personal, so they are replaced with fixed words.
 */
async function lookupHome(context: ToolContext, home: string): Promise<Place> {
  try {
    return await context.postcodes.lookup(home);
  } catch (error) {
    if (error instanceof LocationError && error.kind === 'upstream') {
      throw new LocationError(
        'upstream',
        'The postcode lookup service is not answering, so the home location could not be found. Try again, or send a postcode or lat and lon.',
      );
    }
    throw new ToolInputError(
      'invalid',
      "The server's home location setting could not be found. Ask the user for a postcode or town, or send lat and lon.",
    );
  }
}

/** What the answer says about the location: never the home postcode itself. */
export function locationView(location: ResolvedLocation) {
  return location.source === 'home'
    ? { label: "home (the server's default location)" }
    : { label: location.label };
}

/** The fuel code for an input, or the default; unknown names list the choices. */
export function fuelFor(context: ToolContext, input: string | undefined): string {
  if (input === undefined) return context.defaults.fuel;
  const code = resolveFuel(input);
  if (code !== undefined) return code;
  // Codes Fuel Finder may add later pass through if they look like codes.
  if (FUEL_CODE.test(input.trim())) return input.trim();
  throw new ToolInputError(
    'invalid',
    `Unknown fuel "${input.slice(0, 40)}". Use one of: ${fuelChoices}.`,
  );
}

/** Fields every answer carries: data time, licence attribution and the discrepancy link. */
export function envelope(context: ToolContext, data: FuelData) {
  const generated = Date.parse(data.snapshot.generatedAt);
  const stale = Number.isFinite(generated) && context.now() - generated > STALE_AFTER_MS;
  return {
    asOf: londonIso(data.snapshot.generatedAt),
    ...(stale ? { dataStale: true } : {}),
    attribution: ATTRIBUTION,
    reportDiscrepancyUrl: REPORT_DISCREPANCY_URL,
  };
}

/**
 * A price as answers show it: both Fuel Finder timestamps unchanged, how many days since the
 * forecourt last updated or confirmed it, and `stale` once that is over 72 hours, so the
 * assistant mentions it without being asked.
 */
export function priceView(context: ToolContext, fuel: string, price: Price) {
  const seen = Date.parse(price.updatedAt ?? price.effectiveAt ?? '');
  const age = Number.isFinite(seen) ? Math.max(0, context.now() - seen) : undefined;
  return {
    fuel,
    fuelLabel: fuelLabel(fuel),
    pricePpl: price.ppl,
    ...(price.updatedAt === undefined ? {} : { priceLastUpdated: price.updatedAt }),
    ...(price.effectiveAt === undefined ? {} : { priceChangeEffective: price.effectiveAt }),
    ...(age === undefined ? {} : { priceAgeDays: Math.round((age / DAY_MS) * 10) / 10 }),
    ...(age !== undefined && age > STALE_PRICE_MS
      ? {
          stale: true,
          staleNote: 'Not updated by the forecourt for 3+ days; may still be correct.',
        }
      : {}),
  };
}

export function addressLine(station: Station): string | undefined {
  const a = station.address;
  const parts = [a.line1, a.line2, a.city, a.postcode].filter(
    (p): p is string => p !== undefined && p !== '',
  );
  // Fuel Finder often repeats the town and postcode inside line 1.
  const unique = parts.filter(
    (p, i) => !parts.slice(0, i).some((earlier) => earlier.toUpperCase().includes(p.toUpperCase())),
  );
  return unique.length === 0 ? undefined : unique.join(', ');
}

/** The compact station shape used in lists. */
export function stationSummary(context: ToolContext, station: Station, distance?: number) {
  const now = context.now();
  const open = isOpenAt(station, now);
  const today = formatHours(station.openingTimes?.days[londonParts(now).weekday]);
  return {
    stationId: station.id,
    name: station.name ?? station.brand ?? 'Unnamed forecourt',
    ...(station.brand === undefined ? {} : { brand: station.brand }),
    ...(addressLine(station) === undefined ? {} : { address: addressLine(station) }),
    ...(distance === undefined ? {} : { distanceMiles: Math.round(distance * 10) / 10 }),
    ...(open === undefined ? {} : { openNow: open }),
    ...(today === undefined ? {} : { hoursToday: today }),
    ...(station.temporarilyClosed === true ? { temporarilyClosed: true } : {}),
    ...(station.motorway === true ? { motorway: true } : {}),
    ...(station.supermarket === true ? { supermarket: true } : {}),
  };
}

/**
 * Order for equal prices: the more recently reported price first (it is more likely to be what
 * the pump says), then the nearer forecourt. Never anything about brand.
 */
export function byPriceFreshnessDistance(
  a: { price: Price; distance: number },
  b: { price: Price; distance: number },
): number {
  const seen = (p: Price) => parseInstant(p.updatedAt) ?? parseInstant(p.effectiveAt) ?? 0;
  return a.price.ppl - b.price.ppl || seen(b.price) - seen(a.price) || a.distance - b.distance;
}

/** Stations within `radius` miles of a point, nearest first. */
export function stationsNear(
  data: FuelData,
  lat: number,
  lon: number,
  radius: number,
): { station: Station; distance: number }[] {
  const found: { station: Station; distance: number }[] = [];
  for (const station of data.stations) {
    if (station.lat === undefined || station.lon === undefined) continue;
    // Cheap box check first: a degree of latitude is ~69 miles.
    if (Math.abs(station.lat - lat) * 69 > radius) continue;
    const distance = distanceMiles(lat, lon, station.lat, station.lon);
    if (distance <= radius) found.push({ station, distance });
  }
  return found.sort((a, b) => a.distance - b.distance || a.station.id.localeCompare(b.station.id));
}

export const STATION_ID = z
  .string()
  .trim()
  .regex(/^[0-9a-fA-F]{64}$/, 'a 64-character station id from another tool')
  .transform((id) => id.toLowerCase());
