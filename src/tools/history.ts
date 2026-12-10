import { z } from 'zod';
import { fuelLabel } from '../fuel/fuelTypes.js';
import { postcodeArea } from '../fuel/geo.js';
import { londonParts } from '../fuel/time.js';
import { jsonResult, READ_ONLY, runTool, ToolInputError } from './result.js';
import {
  envelope,
  fuelFor,
  fuelInput,
  locationInput,
  locationView,
  priceView,
  resolveLocation,
  STATION_ID,
  stationsNear,
  stationSummary,
} from './shared.js';
import type { ToolModule } from './types.js';

const DAY = 24 * 60 * 60_000;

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
          'in that postcode area (e.g. YO) and across the UK. Answers "has diesel gone up this ' +
          'week?" or "is the Tesco cheaper than last month?". History starts when this server ' +
          'started recording, so early on it is short.',
        inputSchema: {
          stationId: STATION_ID.optional().describe(
            'A forecourt from another tool. Omit for an area.',
          ),
          ...locationInput,
          fuel: fuelInput.optional(),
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
          // The location's own postcode area, or the nearest forecourt's.
          const area =
            postcodeArea(location.postcode) ??
            postcodeArea(
              stationsNear(data, location.lat, location.lon, 15)[0]?.station.address.postcode,
            );
          const sinceDay = londonParts(sinceMs).day;
          const [areaRows, ukRows] = await Promise.all([
            area === undefined ? Promise.resolve([]) : history.dailyStats(area, fuel, sinceDay),
            history.dailyStats('UK', fuel, sinceDay),
          ]);
          const uk = new Map(ukRows.map((row) => [row.day, row.medianPpl]));
          const daily = (areaRows.length > 0 ? areaRows : ukRows).map((row) => ({
            date: row.day,
            stations: row.stations,
            minPpl: row.minPpl,
            medianPpl: row.medianPpl,
            maxPpl: row.maxPpl,
            ...(areaRows.length > 0 && uk.has(row.day) ? { ukMedianPpl: uk.get(row.day) } : {}),
          }));
          return jsonResult(
            {
              location: locationView(location),
              area: areaRows.length > 0 ? area : 'UK',
              fuel,
              fuelLabel: fuelLabel(fuel),
              days: args.days,
              daily,
              ...(daily.length === 0
                ? { note: 'No daily history recorded yet. It builds up one day at a time.' }
                : {}),
              ...envelope(context, data),
            },
            { mode: 'area', rows: daily.length, days: args.days, home: location.source === 'home' },
          );
        }),
    );
  },
};

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}
