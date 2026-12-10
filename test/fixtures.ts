import type { Snapshot, Station } from '../src/fuel/types.js';

/** Wednesday 2026-12-09 12:00 UTC (= London). */
export const NOW = Date.parse('2026-12-09T12:00:00Z');

export const id = (n: number) => n.toString(16).padStart(64, '0');

/** A made-up town centre. Stations sit around it at known distances. */
export const CENTRE = { lat: 52.6, lon: -0.7 };

const allWeek = (open: string, close: string, is24Hours = false) =>
  Object.fromEntries(
    ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'].map((d) => [
      d,
      { open, close, is24Hours },
    ]),
  );

function station(n: number, overrides: Partial<Station>): Station {
  return {
    id: id(n),
    name: `Station ${n}`,
    address: { line1: `${n} High Street`, city: 'TESTTOWN', postcode: `TT1 ${n}AB` },
    lat: CENTRE.lat,
    lon: CENTRE.lon,
    amenities: [],
    fuelTypes: ['E10', 'B7_STANDARD'],
    ...overrides,
  };
}

/** ~0.7 miles per 0.01 degree of latitude. */
export function makeSnapshot(): Snapshot {
  const stations = [
    station(1, {
      name: 'Cheap Fuels',
      brand: 'BRAND A',
      lat: 52.61,
      amenities: ['adblue_pumps'],
      openingTimes: { days: allWeek('06:00:00', '22:00:00') },
    }),
    station(2, {
      name: 'Big Supermarket',
      brand: 'BRAND B',
      supermarket: true,
      lat: 52.6,
      lon: -0.72,
      openingTimes: { days: allWeek('00:00:00', '23:59:00', true) },
    }),
    station(3, {
      name: 'Night Closed',
      brand: 'BRAND C',
      lat: 52.63,
      openingTimes: { days: allWeek('13:00:00', '20:00:00') },
    }),
    station(4, { name: 'Far Away', lat: 53.5, address: { postcode: 'S1 1AA' } }),
    station(5, { name: 'Shut For Good', lat: 52.601, permanentlyClosed: true }),
  ];
  return {
    version: 1,
    generatedAt: '2026-12-09T11:55:00.000Z',
    lastFullAt: '2026-12-09T03:30:00.000Z',
    stationsCursor: '2026-12-09T11:00:00.000Z',
    pricesCursor: '2026-12-09T11:55:00.000Z',
    stations: Object.fromEntries(stations.map((s) => [s.id, s])),
    prices: {
      [id(1)]: {
        E10: {
          ppl: 129.9,
          updatedAt: '2026-12-09T07:12:00.000Z',
          effectiveAt: '2026-12-09T07:00:00.000Z',
        },
        B7_STANDARD: { ppl: 139.9, updatedAt: '2026-12-09T07:12:00.000Z' },
      },
      [id(2)]: {
        E10: { ppl: 127.9, updatedAt: '2026-11-20T07:12:00.000Z' },
        B7_STANDARD: { ppl: 135.9, updatedAt: '2026-12-08T07:12:00.000Z' },
      },
      [id(3)]: { E10: { ppl: 125.9, updatedAt: '2026-12-09T08:00:00.000Z' } },
      [id(4)]: { E10: { ppl: 119.9, updatedAt: '2026-12-09T08:00:00.000Z' } },
      [id(5)]: { E10: { ppl: 99.9, updatedAt: '2026-12-09T08:00:00.000Z' } },
    },
  };
}

/** A fake postcodes.io answering a few known places; records every URL asked for. */
export function fakePostcodes() {
  const calls: string[] = [];
  const answer = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const fetch = (input: string | URL | Request): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : input);
    calls.push(url.pathname + url.search);
    if (url.pathname === '/postcodes/TT1%201AA' || url.pathname === '/postcodes/TT1 1AA') {
      return Promise.resolve(
        answer({ result: { postcode: 'TT1 1AA', latitude: CENTRE.lat, longitude: CENTRE.lon } }),
      );
    }
    if (url.pathname === '/outcodes/TT1') {
      return Promise.resolve(
        answer({ result: { outcode: 'TT1', latitude: CENTRE.lat, longitude: CENTRE.lon } }),
      );
    }
    if (url.pathname === '/places' && url.searchParams.get('q') === 'Testtown') {
      return Promise.resolve(
        answer({
          result: [
            {
              name_1: 'Testtown',
              county_unitary: 'Testshire',
              outcode: 'TT1',
              latitude: CENTRE.lat,
              longitude: CENTRE.lon,
            },
          ],
        }),
      );
    }
    if (url.pathname === '/places') return Promise.resolve(answer({ result: [] }));
    return Promise.resolve(answer({ status: 404, error: 'Not found' }, 404));
  };
  return { fetch: fetch satisfies typeof globalThis.fetch, calls };
}
