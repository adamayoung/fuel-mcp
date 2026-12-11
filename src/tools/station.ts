import { formatHours } from '../fuel/hours.js';
import { WEEKDAYS } from '../fuel/types.js';
import { jsonResult, READ_ONLY, runTool, ToolInputError } from './result.js';
import { addressLine, envelope, priceView, STATION_ID, stationSummary } from './shared.js';
import type { ToolModule } from './types.js';
import { STATION_CARDS_TOOL_META } from '../ui/stationCards.js';

export const stationTools: ToolModule = {
  name: 'station',
  register(server, context) {
    server.registerTool(
      'get_station',
      {
        title: 'One forecourt in full',
        description:
          'Everything about one forecourt: address, phone, brand, every price with its ' +
          'timestamps, amenities and weekly opening hours. Takes a stationId from ' +
          'get_cheapest_fuel or list_nearby_stations.',
        inputSchema: { stationId: STATION_ID.describe('The 64-character stationId.') },
        annotations: READ_ONLY,
        _meta: STATION_CARDS_TOOL_META,
      },
      (args) =>
        runTool(context, 'get_station', () => {
          const data = context.fuel.data();
          const station = data.snapshot.stations[args.stationId];
          if (station === undefined) {
            throw new ToolInputError(
              'not_found',
              'No forecourt has that id. Use list_nearby_stations to find it again.',
            );
          }
          const times = station.openingTimes;
          const hours =
            times === undefined
              ? undefined
              : Object.fromEntries(
                  WEEKDAYS.map((day) => [day, formatHours(times.days[day]) ?? 'unknown']),
                );
          const bankHoliday = formatHours(times?.bankHoliday);
          return Promise.resolve(
            jsonResult(
              {
                ...stationSummary(context, station),
                ...(addressLine(station) === undefined ? {} : { address: addressLine(station) }),
                ...(station.address.postcode === undefined
                  ? {}
                  : { postcode: station.address.postcode }),
                ...(station.phone === undefined ? {} : { phone: station.phone }),
                ...(station.lat === undefined ? {} : { lat: station.lat, lon: station.lon }),
                ...(station.permanentlyClosed === true
                  ? {
                      permanentlyClosed: true,
                      ...(station.permanentClosureDate === undefined
                        ? {}
                        : { permanentClosureDate: station.permanentClosureDate }),
                    }
                  : {}),
                prices: Object.entries(data.pricesFor(station.id))
                  .sort(([a], [b]) => a.localeCompare(b))
                  .map(([fuel, price]) => priceView(context, fuel, price)),
                fuelTypes: station.fuelTypes,
                amenities: station.amenities,
                ...(hours === undefined ? {} : { openingHours: hours }),
                ...(bankHoliday === undefined ? {} : { bankHolidayHours: bankHoliday }),
                ...envelope(context, data),
              },
              { prices: Object.keys(data.pricesFor(station.id)).length },
            ),
          );
        }),
    );
  },
};
