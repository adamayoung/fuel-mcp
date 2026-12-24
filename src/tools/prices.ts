import { z } from 'zod';
import { fuelLabel } from '../fuel/fuelTypes.js';
import { isOpenAt } from '../fuel/hours.js';
import { round1, summarise } from '../fuel/stats.js';
import { jsonResult, READ_ONLY, runTool } from './result.js';
import type { Price } from '../fuel/types.js';
import {
  byPriceFreshnessDistance,
  envelope,
  fuelFor,
  fuelInput,
  locationInput,
  locationView,
  priceView,
  radiusInput,
  resolveLocation,
  stationsNear,
  stationSummary,
} from './shared.js';
import type { ToolModule } from './types.js';

const TANK_LITRES = 50;

/** Current prices near a place: the cheapest, everything nearby, and the local spread. */
export const pricesTools: ToolModule = {
  name: 'prices',
  register(server, context) {
    server.registerTool(
      'get_cheapest_fuel',
      {
        title: 'Cheapest fuel nearby',
        description:
          'Find the cheapest forecourts for one fuel near a place, ranked by price, then the freshest price, then distance. ' +
          'Answers "where is the cheapest diesel near me?" (pass the user\'s location) or "cheapest ' +
          'petrol in York". Each result shows how it compares with the ' +
          'local median. Use list_nearby_stations for every station nearby, get_area_prices for ' +
          'whether a price is good.',
        inputSchema: z.object({
          ...locationInput,
          fuel: fuelInput.optional(),
          radiusMiles: radiusInput,
          limit: z.number().int().min(1).max(20).default(5).describe('How many forecourts.'),
          openNow: z
            .boolean()
            .default(false)
            .describe('Leave out forecourts known to be closed right now (UK time).'),
          amenity: z
            .string()
            .trim()
            .max(40)
            .optional()
            .describe(
              'Only forecourts with this amenity, e.g. "adblue" (pumps or packaged), ' +
                '"adblue_pumps", "car wash". If none nearby has it, the answer lists what they have.',
            ),
        }),
        annotations: READ_ONLY,
      },
      (args) =>
        runTool(context, 'get_cheapest_fuel', async () => {
          const data = context.fuel.data();
          const fuel = fuelFor(context, args.fuel);
          const location = await resolveLocation(context, args);
          const near = stationsNear(data, location.lat, location.lon, args.radiusMiles);
          const now = context.now();
          const selling = near.flatMap(({ station, distance }) => {
            const price = data.pricesFor(station.id)[fuel];
            return price === undefined ? [] : [{ station, distance, price }];
          });
          // Nobody can buy at a closed forecourt, so its price isn't part of the local median.
          const priced = selling.filter(({ station }) => station.temporarilyClosed !== true);
          const median = summarise(priced.map((p) => p.price.ppl))?.medianPpl;
          const amenity = amenityKey(args.amenity ?? '');
          const withAmenity =
            amenity === ''
              ? priced
              : priced.filter(({ station }) =>
                  station.amenities.some((a) => hasAmenity(a, amenity)),
                );
          const candidates = withAmenity.filter(
            ({ station }) => !args.openNow || isOpenAt(station, now) !== false,
          );
          candidates.sort(byPriceFreshnessDistance);
          const results = candidates
            .slice(0, args.limit)
            .map(({ station, distance, price }, i) => ({
              rank: i + 1,
              ...stationSummary(context, station, distance),
              ...priceView(context, fuel, price),
              ...(median === undefined ? {} : { vsLocalMedianPpl: round1(price.ppl - median) }),
            }));
          const cheapest = results[0];
          return jsonResult(
            {
              fuel,
              fuelLabel: fuelLabel(fuel),
              location: locationView(location),
              radiusMiles: args.radiusMiles,
              stationsCompared: priced.length,
              ...(median === undefined ? {} : { localMedianPpl: median }),
              ...(cheapest === undefined || median === undefined
                ? {}
                : {
                    [`savingFor${TANK_LITRES}LitresVsMedianGbp`]: round2(
                      ((median - cheapest.pricePpl) * TANK_LITRES) / 100,
                    ),
                  }),
              results,
              ...(results.length === 0
                ? {
                    note:
                      priced.length === 0 && selling.length > 0
                        ? `Every forecourt within ${args.radiusMiles} miles that sells ${fuelLabel(fuel)} is temporarily closed. Try a bigger radius.`
                        : priced.length === 0
                          ? `No forecourt within ${args.radiusMiles} miles reports ${fuelLabel(fuel)}. Try a bigger radius.`
                          : withAmenity.length === 0
                            ? `No forecourt within ${args.radiusMiles} miles lists that amenity. ` +
                              `Amenities listed nearby: ${amenitiesOf(priced)}.`
                            : 'Every forecourt that matched is closed right now. Try without openNow.',
                  }
                : {}),
              ...envelope(context, data),
            },
            {
              results: results.length,
              compared: priced.length,
              fuel,
            },
          );
        }),
    );

    server.registerTool(
      'list_nearby_stations',
      {
        title: 'Forecourts nearby',
        description:
          'List forecourts near a place, nearest first, with every fuel they sell and its price. ' +
          'Answers "what petrol stations are near me?" or "how much is fuel at the Tesco in ' +
          'York?" (read the names from the list). Use get_cheapest_fuel to rank by price, ' +
          'get_station for one forecourt in full.',
        inputSchema: z.object({
          ...locationInput,
          radiusMiles: radiusInput,
          limit: z.number().int().min(1).max(25).default(10).describe('How many forecourts.'),
        }),
        annotations: READ_ONLY,
      },
      (args) =>
        runTool(context, 'list_nearby_stations', async () => {
          const data = context.fuel.data();
          const location = await resolveLocation(context, args);
          const near = stationsNear(data, location.lat, location.lon, args.radiusMiles);
          const stations = near.slice(0, args.limit).map(({ station, distance }) => ({
            ...stationSummary(context, station, distance),
            prices: Object.entries(data.pricesFor(station.id))
              .sort(([a], [b]) => a.localeCompare(b))
              .map(([fuel, price]) => priceView(context, fuel, price)),
          }));
          return jsonResult(
            {
              location: locationView(location),
              radiusMiles: args.radiusMiles,
              stationsInRadius: near.length,
              stations,
              ...(near.length === 0
                ? { note: `No forecourt within ${args.radiusMiles} miles. Try a bigger radius.` }
                : {}),
              ...envelope(context, data),
            },
            { results: stations.length, inRadius: near.length },
          );
        }),
    );

    server.registerTool(
      'get_area_prices',
      {
        title: 'Local price spread',
        description:
          'Price spread around a place for each fuel (or one): lowest, quartile, median and ' +
          'highest, with the cheapest forecourt (name, distance and price) and the UK median to compare. Answers "is 139.9p ' +
          'good round here?" or "how do prices here compare with the rest of the UK?".',
        inputSchema: z.object({
          ...locationInput,
          fuel: fuelInput.optional().describe('One fuel only (code or name). Default: every fuel.'),
          radiusMiles: radiusInput,
        }),
        annotations: READ_ONLY,
      },
      (args) =>
        runTool(context, 'get_area_prices', async () => {
          const data = context.fuel.data();
          const only = args.fuel === undefined ? undefined : fuelFor(context, args.fuel);
          const location = await resolveLocation(context, args);
          const near = stationsNear(data, location.lat, location.lon, args.radiusMiles);

          const local = new Map<
            string,
            { price: Price; station: (typeof near)[number]['station']; distance: number }[]
          >();
          for (const { station, distance } of near) {
            if (station.temporarilyClosed === true) continue;
            for (const [fuel, price] of Object.entries(data.pricesFor(station.id))) {
              if (only !== undefined && fuel !== only) continue;
              const list = local.get(fuel) ?? [];
              list.push({ price, station, distance });
              local.set(fuel, list);
            }
          }
          const national = new Map<string, number[]>();
          for (const station of data.stations) {
            if (station.temporarilyClosed === true) continue;
            for (const [fuel, price] of Object.entries(data.pricesFor(station.id))) {
              if (!local.has(fuel)) continue;
              const list = national.get(fuel) ?? [];
              list.push(price.ppl);
              national.set(fuel, list);
            }
          }
          const fuels = [...local.entries()]
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([fuel, list]) => {
              const summary = summarise(list.map((x) => x.price.ppl));
              const cheapest = [...list].sort(byPriceFreshnessDistance)[0];
              return {
                fuel,
                fuelLabel: fuelLabel(fuel),
                ...summary,
                ...(cheapest === undefined
                  ? {}
                  : {
                      cheapest: {
                        ...stationSummary(context, cheapest.station, cheapest.distance),
                        ...priceView(context, fuel, cheapest.price),
                      },
                    }),
                ...(national.has(fuel)
                  ? { ukMedianPpl: summarise(national.get(fuel) ?? [])?.medianPpl }
                  : {}),
              };
            });
          return jsonResult(
            {
              location: locationView(location),
              radiusMiles: args.radiusMiles,
              stationsInRadius: near.length,
              fuels,
              ...(fuels.length === 0
                ? { note: 'No prices reported in this area. Try a bigger radius.' }
                : {}),
              ...envelope(context, data),
            },
            { fuels: fuels.length, inRadius: near.length },
          );
        }),
    );
  },
};

/** "AdBlue pumps", "adblue-pumps" and "adblue_pumps" are one amenity; blank means none given. */
function amenityKey(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\s_-]+/g, '_')
    .replace(/^_|_$/g, '');
}

/** "adblue" finds "adblue_pumps" and "adblue_packaged": every word asked for is in the amenity. */
function hasAmenity(listed: string, wanted: string): boolean {
  const words = amenityKey(listed).split('_');
  return wanted.split('_').every((word) => words.includes(word));
}

function amenitiesOf(stations: readonly { station: { amenities: string[] } }[]): string {
  const names = new Set(stations.flatMap(({ station }) => station.amenities.map(amenityKey)));
  names.delete('');
  return names.size === 0 ? 'none' : [...names].sort().slice(0, 30).join(', ');
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}
