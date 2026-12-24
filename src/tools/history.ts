import { z } from 'zod';
import { fuelLabel } from '../fuel/fuelTypes.js';
import { londonParts, parseInstant } from '../fuel/time.js';
import { jsonResult, READ_ONLY, runTool, ToolInputError } from './result.js';
import type { PriceChangeRow } from '../storage/types.js';
import { summarise } from '../fuel/stats.js';
import {
  DEFAULT_RADIUS_MILES,
  envelope,
  fuelFor,
  fuelInput,
  locationInput,
  locationView,
  priceView,
  radiusInput,
  resolveLocation,
  STATION_ID,
  stationsNear,
  stationSummary,
} from './shared.js';
import type { ToolModule } from './types.js';

const DAY = 24 * 60 * 60_000;
/** Most forecourts an area history reads, nearest first: one table query each. */
const MAX_AREA_STATIONS = 40;

export const historyTools: ToolModule = {
  name: 'history',
  register(server, context) {
    server.registerTool(
      'get_price_history',
      {
        title: 'Price history',
        description:
          'How prices have moved. With stationId: every price change at that forecourt for one ' +
          'fuel. With a place: the daily lowest, median and highest closing price ' +
          `across the forecourts within radiusMiles (the nearest ${MAX_AREA_STATIONS} at most; ` +
          'only days on which all of them have a known price), ' +
          'the lowest and highest price at any time that day (intradayLowPpl, intradayHighPpl), ' +
          "how many changed price during each day, even if they changed back, and today's UK " +
          'median. Answers "has diesel gone up this week?" or "is the Tesco cheaper than last ' +
          'month?". History starts when this server started recording, so early on it is short.',
        inputSchema: z.object({
          stationId: STATION_ID.optional().describe(
            'A forecourt from another tool. Omit for an area.',
          ),
          ...locationInput,
          fuel: fuelInput.optional(),
          radiusMiles: radiusInput.describe(
            `For an area: forecourts within this many miles (default ${DEFAULT_RADIUS_MILES}).`,
          ),
          days: z.number().int().min(1).max(90).default(14).describe('How many days back.'),
        }),
        annotations: READ_ONLY,
      },
      (args) =>
        runTool(context, 'get_price_history', async () => {
          const history = context.history;
          if (history === undefined) {
            throw new ToolInputError('invalid', 'Price history is not available on this server.');
          }
          const data = context.fuel.data();
          const fuel = fuelFor(context, args.fuel);
          const sinceMs = context.now() - args.days * DAY;

          if (args.stationId !== undefined) {
            const station = data.snapshot.stations[args.stationId];
            if (station === undefined) {
              throw new ToolInputError(
                'not_found',
                'No forecourt has that id. Use list_nearby_stations to find it again.',
              );
            }
            const rows = await history.stationChanges(
              station.id,
              fuel,
              new Date(sinceMs).toISOString(),
            );
            const current = data.pricesFor(station.id)[fuel];
            return jsonResult(
              {
                station: stationSummary(context, station),
                fuel,
                fuelLabel: fuelLabel(fuel),
                days: args.days,
                ...(current === undefined ? {} : { current: priceView(context, fuel, current) }),
                changes: rows.map((row) => ({
                  at: row.at,
                  pricePpl: row.ppl,
                  ...(row.effectiveAt === undefined
                    ? {}
                    : { priceChangeEffective: row.effectiveAt }),
                  ...(row.updatedAt === undefined ? {} : { priceLastUpdated: row.updatedAt }),
                  ...(row.previousPpl === undefined
                    ? {}
                    : {
                        previousPpl: row.previousPpl,
                        changePpl: round1(row.ppl - row.previousPpl),
                      }),
                })),
                ...(rows.length === 0
                  ? {
                      note: `No price changes recorded for ${fuelLabel(fuel)} here in ${args.days} days.`,
                    }
                  : {}),
                ...envelope(context, data),
              },
              { mode: 'station', rows: rows.length, days: args.days },
            );
          }

          const location = await resolveLocation(context, args);
          // The nearest forecourts selling this fuel. Each one's change rows rebuild its prices
          // for each day; the first row recorded for a forecourt is its price since then.
          const inRadius = stationsNear(data, location.lat, location.lon, args.radiusMiles).filter(
            ({ station }) => data.pricesFor(station.id)[fuel] !== undefined,
          );
          const near = inRadius.slice(0, MAX_AREA_STATIONS);
          const sinceDay = londonParts(sinceMs).day;
          const today = londonParts(context.now()).day;
          const fetched = await Promise.all(
            near.map(({ station }) => history.stationChanges(station.id, fuel, '')),
          );
          // Only forecourts with a recorded price, and only days on which every one of them has a
          // known price. Otherwise a forecourt joining the series (its first record is its latest
          // change) moves the median when no price changed.
          const perStation = fetched.filter((rows) => rows.length > 0);
          const firstKnown = perStation
            .map((rows) => firstDay(rows))
            .filter((day): day is string => day !== undefined)
            .sort();
          const completeFrom = firstKnown[firstKnown.length - 1];
          const days =
            completeFrom === undefined
              ? []
              : dayRange(completeFrom > sinceDay ? completeFrom : sinceDay, today);
          const pricesByStation = perStation.map((rows) => dailyPrices(rows, days));
          const daily = days.flatMap((day, i) => {
            const prices = pricesByStation
              .map((stationDays) => stationDays[i])
              .filter((price): price is DayPrices => price !== undefined);
            const summary = summarise(prices.map((price) => price.closePpl));
            if (summary === undefined) return [];
            return [
              {
                date: day,
                stations: summary.stations,
                minPpl: summary.minPpl,
                medianPpl: summary.medianPpl,
                maxPpl: summary.maxPpl,
                intradayLowPpl: Math.min(...prices.map((price) => price.lowPpl)),
                intradayHighPpl: Math.max(...prices.map((price) => price.highPpl)),
                // How many forecourts changed price during the day, even if they changed back: 0
                // means any move in the figures above is not a price change. Not known on the day
                // the last forecourt's first price was recorded.
                ...(day === completeFrom
                  ? {}
                  : { stationsChanged: prices.filter((price) => price.changed).length }),
              },
            ];
          });
          const ukNow = summarise(
            data.stations.flatMap((station) => {
              const price = data.pricesFor(station.id)[fuel];
              return price === undefined || station.temporarilyClosed === true ? [] : [price.ppl];
            }),
          )?.medianPpl;
          const partial =
            completeFrom !== undefined && completeFrom > sinceDay
              ? `Starts ${completeFrom}: before that, not every forecourt here had a known price, and a forecourt joining the figures would look like a price change.`
              : undefined;
          const capped =
            inRadius.length > near.length
              ? `Only the nearest ${near.length} of the ${inRadius.length} forecourts selling this fuel within ${args.radiusMiles} miles were used, so this is not the whole radius. Try a smaller radius to cover every forecourt.`
              : undefined;
          const excluded = near.length - perStation.length;
          return jsonResult(
            {
              location: locationView(location),
              radiusMiles: args.radiusMiles,
              stationsInRadius: inRadius.length,
              fuel,
              fuelLabel: fuelLabel(fuel),
              days: args.days,
              ...(ukNow === undefined ? {} : { ukMedianPplNow: ukNow }),
              daily,
              ...(daily.length === 0
                ? {
                    note:
                      near.length === 0
                        ? `No forecourt within ${args.radiusMiles} miles reports ${fuelLabel(fuel)}. Try a bigger radius.`
                        : ['No history recorded here yet. It builds up one day at a time.', capped]
                            .filter((x) => x !== undefined)
                            .join(' '),
                  }
                : {
                    note: [
                      'Each day covers the same forecourts; the last day is today so far. minPpl, medianPpl and maxPpl are closing prices. intradayLowPpl and intradayHighPpl are the lowest and highest price at any time that day, including prices carried over from the day before. stationsChanged counts forecourts that changed price during the day, even if they changed back.',
                      capped,
                      partial,
                      excluded > 0
                        ? `${excluded} forecourt(s) nearby have no recorded history yet and are left out.`
                        : undefined,
                    ]
                      .filter((x) => x !== undefined)
                      .join(' '),
                  }),
              ...envelope(context, data),
            },
            {
              mode: 'area',
              rows: daily.length,
              stations: near.length,
              days: args.days,
            },
          );
        }),
    );
  },
};

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

/** One forecourt's prices over one UK day. */
interface DayPrices {
  closePpl: number;
  /** Lowest and highest price in effect that day, the one carried over from the day before included. */
  lowPpl: number;
  highPpl: number;
  /** The price moved during the day, even if it ended where it started. */
  changed: boolean;
}

/**
 * A forecourt's prices on each UK day, for ascending `days`: of the changes in effect by then, the
 * one reported last holds. A correction can take effect earlier than the price it replaces, so the
 * order is the reported time, as in `mergePrices`, then the effective time; a price that was
 * already corrected never holds, so it is not an intraday low or high either.
 *
 * Each row's UK day is worked out once and the days walk the sorted rows: formatting a date per
 * row per day held up every other request for seconds on a long area history.
 */
function dailyPrices(
  rows: readonly PriceChangeRow[],
  days: readonly string[],
): (DayPrices | undefined)[] {
  const changes = rows
    .flatMap((row) => {
      const at = parseInstant(row.at);
      if (at === undefined) return [];
      const reported = parseInstant(row.updatedAt) ?? at;
      return [{ at, reported, day: londonParts(at).day, ppl: row.ppl }];
    })
    .sort((a, b) => a.at - b.at);
  let next = 0;
  let held: (typeof changes)[number] | undefined;
  return days.map((day) => {
    // Every price held during the day, in order, starting with the one carried over.
    const inEffect: number[] = [];
    for (let change = changes[next]; change !== undefined && change.day <= day;) {
      if (held === undefined || change.reported >= held.reported) {
        if (change.day === day) {
          if (held !== undefined && inEffect.length === 0) inEffect.push(held.ppl);
          inEffect.push(change.ppl);
        }
        held = change;
      }
      change = changes[++next];
    }
    if (held === undefined) return undefined;
    const closePpl = held.ppl;
    return {
      closePpl,
      lowPpl: Math.min(closePpl, ...inEffect),
      highPpl: Math.max(closePpl, ...inEffect),
      changed: inEffect.some((ppl) => ppl !== inEffect[0]),
    };
  });
}

/** The UK day of a forecourt's first readable change row. */
function firstDay(rows: readonly PriceChangeRow[]): string | undefined {
  const times = rows
    .map((row) => parseInstant(row.at))
    .filter((at): at is number => at !== undefined);
  return times.length === 0 ? undefined : londonParts(Math.min(...times)).day;
}

/** Every yyyy-MM-dd from `first` to `last`, inclusive. */
function dayRange(first: string, last: string): string[] {
  const days: string[] = [];
  for (let d = Date.parse(`${first}T12:00:00Z`); ; d += DAY) {
    const day = new Date(d).toISOString().slice(0, 10);
    if (day > last) break;
    days.push(day);
  }
  return days;
}
