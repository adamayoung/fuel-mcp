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
          'fuel. With a place (or nothing, for home): the daily lowest, median and highest price ' +
          'across the forecourts within radiusMiles (only days on which all of them have a known price), ' +
          'how many changed price each day, and today\'s UK median. Answers "has diesel gone up this ' +
          'week?" or "is the Tesco cheaper than last month?". History starts when this server ' +
          'started recording, so early on it is short.',
        inputSchema: {
          stationId: STATION_ID.optional().describe(
            'A forecourt from another tool. Omit for an area.',
          ),
          ...locationInput,
          fuel: fuelInput.optional(),
          radiusMiles: radiusInput.describe(
            `For an area: forecourts within this many miles (default ${DEFAULT_RADIUS_MILES}).`,
          ),
          days: z.number().int().min(1).max(90).default(14).describe('How many days back.'),
        },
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
          // The nearest forecourts selling this fuel. Each one's change rows rebuild its closing
          // price per day; the first row recorded for a forecourt is its price since then.
          const near = stationsNear(data, location.lat, location.lon, args.radiusMiles)
            .filter(({ station }) => data.pricesFor(station.id)[fuel] !== undefined)
            .slice(0, MAX_AREA_STATIONS);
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
          let before: (number | undefined)[] = [];
          const daily = days.flatMap((day, i) => {
            const closing = perStation.map((rows) => closingPrice(rows, day));
            const prices = closing.filter((ppl): ppl is number => ppl !== undefined);
            const changed = closing.filter((ppl, n) => ppl !== before[n]).length;
            before = closing;
            const summary = summarise(prices);
            if (summary === undefined) return [];
            return [
              {
                date: day,
                stations: summary.stations,
                minPpl: summary.minPpl,
                medianPpl: summary.medianPpl,
                maxPpl: summary.maxPpl,
                // How many forecourts' prices differ from the day before: 0 means any move in
                // the figures above is not a price change.
                ...(i === 0 ? {} : { stationsChanged: changed }),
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
          const excluded = near.length - perStation.length;
          return jsonResult(
            {
              location: locationView(location),
              radiusMiles: args.radiusMiles,
              stationsInRadius: near.length,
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
                        : 'No history recorded here yet. It builds up one day at a time.',
                  }
                : {
                    note: [
                      "Each day is the same forecourts' closing prices; the last day is today's prices so far.",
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
              home: location.source === 'home',
            },
          );
        }),
    );
  },
};

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

/** The price a forecourt closed a UK day on: its last change on or before that day. */
function closingPrice(rows: readonly PriceChangeRow[], day: string): number | undefined {
  let ppl: number | undefined;
  let latest = -Infinity;
  for (const row of rows) {
    const at = parseInstant(row.at);
    if (at === undefined || at < latest || londonParts(at).day > day) continue;
    latest = at;
    ppl = row.ppl;
  }
  return ppl;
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
