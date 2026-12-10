import { describe, expect, it } from 'vitest';
import { id, makeSnapshot } from '../fixtures.js';
import { audits, connect, HOME } from './harness.js';

describe('get_cheapest_fuel', () => {
  it('ranks by price then distance around home, leaving out closed-for-good and far stations', async () => {
    const t = await connect();
    const { data, isError } = await t.call('get_cheapest_fuel');
    expect(isError).toBe(false);
    expect(data.fuel).toBe('E10');
    expect(data.results.map((r: { stationId: string }) => r.stationId)).toEqual([
      id(3),
      id(2),
      id(1),
    ]);
    expect(data.results[0]).toMatchObject({ rank: 1, pricePpl: 125.9, name: 'Night Closed' });
    expect(data.localMedianPpl).toBe(127.9);
    expect(data.results[0].vsLocalMedianPpl).toBe(-2);
    expect(data.savingFor50LitresVsMedianGbp).toBe(1);
    expect(data.location).toEqual({ label: "home (the server's default location)" });
    expect(data.attribution).toContain('Open Government Licence');
    expect(data.reportDiscrepancyUrl).toMatch(/^https:\/\/www\.gov\.uk\//);
    expect(data.asOf).toBe('2026-12-09T11:55:00+00:00');
    // Home is personal: never echoed in the answer or the logs.
    expect(JSON.stringify(data)).not.toContain(HOME);
    expect(t.lines.join('\n')).not.toContain(HOME);
  });

  it('keeps both Fuel Finder timestamps, gives the age and flags prices over 72 hours stale', async () => {
    const t = await connect();
    const { data } = await t.call('get_cheapest_fuel');
    const supermarket = data.results.find((r: { stationId: string }) => r.stationId === id(2));
    expect(supermarket).toMatchObject({
      priceLastUpdated: '2026-11-20T07:12:00.000Z',
      priceAgeDays: 19.2,
      stale: true,
      staleNote: 'Not updated by the forecourt for 3+ days; may still be correct.',
    });
    const cheap = data.results.find((r: { stationId: string }) => r.stationId === id(1));
    expect(cheap).toMatchObject({
      priceLastUpdated: '2026-12-09T07:12:00.000Z',
      priceChangeEffective: '2026-12-09T07:00:00.000Z',
      priceAgeDays: 0.2,
    });
    expect(cheap.stale).toBeUndefined();
    // 76 hours old: stale. 70 hours: not yet.
    const later = await connect({ now: Date.parse('2026-12-12T11:12:00Z') });
    const { data: old } = await later.call('get_cheapest_fuel');
    const cheapLater = old.results.find((r: { stationId: string }) => r.stationId === id(1));
    expect(cheapLater).toMatchObject({ priceAgeDays: 3.2, stale: true });
    const sooner = await connect({ now: Date.parse('2026-12-12T05:12:00Z') });
    const { data: fresh } = await sooner.call('get_cheapest_fuel');
    const cheapSooner = fresh.results.find((r: { stationId: string }) => r.stationId === id(1));
    expect(cheapSooner.stale).toBeUndefined();
  });

  it('takes fuel names, openNow and amenity filters', async () => {
    const t = await connect({ now: Date.parse('2026-12-09T23:00:00Z') });
    const diesel = await t.call('get_cheapest_fuel', { fuel: 'diesel', openNow: true });
    expect(diesel.data.fuel).toBe('B7_STANDARD');
    // At 23:00 only the 24-hour supermarket is open.
    expect(diesel.data.results.map((r: { stationId: string }) => r.stationId)).toEqual([id(2)]);
    const adblue = await t.call('get_cheapest_fuel', {
      fuel: 'B7_STANDARD',
      amenity: 'AdBlue pumps',
    });
    expect(adblue.data.results.map((r: { stationId: string }) => r.stationId)).toEqual([id(1)]);
  });

  it('looks up a postcode, outcode or town', async () => {
    const t = await connect({ home: null });
    for (const postcode of ['TT1 1AA', 'tt1', 'Testtown']) {
      const { data, isError } = await t.call('get_cheapest_fuel', { postcode });
      expect(isError, postcode).toBe(false);
      expect(data.results).toHaveLength(3);
    }
    // Cached: the second call for the same postcode doesn't go out again.
    await t.call('get_cheapest_fuel', { postcode: 'TT1 1AA' });
    expect(t.postcodes.calls.filter((c) => c.startsWith('/postcodes/'))).toHaveLength(1);
  });

  it('uses coordinates without any lookup', async () => {
    const t = await connect({ home: null });
    const { data } = await t.call('get_cheapest_fuel', { lat: 53.5, lon: -0.7, radiusMiles: 2 });
    expect(data.results.map((r: { stationId: string }) => r.stationId)).toEqual([id(4)]);
    expect(t.postcodes.calls).toEqual([]);
  });

  it('never echoes a home location it cannot find', async () => {
    const t = await connect({ home: 'Nowhereville' });
    for (const tool of ['get_cheapest_fuel', 'list_nearby_stations', 'get_area_prices']) {
      const { isError, text } = await t.call(tool);
      expect(isError).toBe(true);
      expect(text).toContain('home location setting');
      expect(text).not.toContain('Nowhereville');
    }
  });

  it('explains what to send when it has no location, an unknown place or fuel', async () => {
    const t = await connect({ home: null });
    expect((await t.call('get_cheapest_fuel')).text).toMatch(/postcode/);
    const unknown = await t.call('get_cheapest_fuel', { postcode: 'Nowhereville' });
    expect(unknown.isError).toBe(true);
    expect(unknown.text).toContain('Could not find');
    const fuel = await t.call('get_cheapest_fuel', { postcode: 'TT1', fuel: 'rocket fuel' });
    expect(fuel.isError).toBe(true);
    expect(fuel.text).toContain('B7_STANDARD');
    const half = await t.call('get_cheapest_fuel', { lat: 52.6 });
    expect(half.text).toContain('lat and lon together');
  });

  it('says the data is still loading after a restart', async () => {
    const t = await connect({ snapshot: null });
    const { isError, text } = await t.call('get_cheapest_fuel');
    expect(isError).toBe(true);
    expect(text).toContain('still loading');
  });

  it('writes one audit line without the location', async () => {
    const t = await connect();
    await t.call('get_cheapest_fuel');
    const [line] = audits(t.lines);
    expect(line).toMatchObject({ tool: 'get_cheapest_fuel', outcome: 'ok' });
    expect(JSON.stringify(line)).not.toContain('TT1');
  });
});

describe('list_nearby_stations', () => {
  it('lists stations nearest first with every price', async () => {
    const t = await connect();
    const { data } = await t.call('list_nearby_stations');
    expect(data.stations.map((s: { stationId: string }) => s.stationId)).toEqual([
      id(1),
      id(2),
      id(3),
    ]);
    expect(data.stations[0].prices.map((p: { fuel: string }) => p.fuel)).toEqual([
      'B7_STANDARD',
      'E10',
    ]);
    expect(data.stations[0].distanceMiles).toBeCloseTo(0.7, 1);
    expect(data.stations[1]).toMatchObject({
      supermarket: true,
      openNow: true,
      hoursToday: '24 hours',
    });
  });
});

describe('equal prices', () => {
  it('put the fresher price first, then the nearer forecourt', async () => {
    const snapshot = makeSnapshot();
    // The Big Supermarket is nearer but its price is from November.
    const fuels = snapshot.prices[id(2)];
    if (fuels?.E10 !== undefined) fuels.E10.ppl = 125.9;
    const t = await connect({ snapshot });
    const cheap = await t.call('get_cheapest_fuel');
    expect(cheap.data.results.slice(0, 2).map((r: { stationId: string }) => r.stationId)).toEqual([
      id(3),
      id(2),
    ]);
    const area = await t.call('get_area_prices', { fuel: 'E10' });
    expect(area.data.fuels[0].cheapest.stationId).toBe(id(3));
  });
});

describe('get_area_prices', () => {
  it('gives the spread per fuel and the UK median', async () => {
    const t = await connect();
    const { data } = await t.call('get_area_prices', { fuel: 'petrol' });
    expect(data.fuels).toEqual([
      {
        fuel: 'E10',
        fuelLabel: 'Unleaded petrol (E10)',
        stations: 3,
        minPpl: 125.9,
        p25Ppl: 126.9,
        medianPpl: 127.9,
        maxPpl: 129.9,
        cheapest: expect.objectContaining({
          stationId: id(3),
          name: 'Night Closed',
          distanceMiles: 2.1,
          pricePpl: 125.9,
        }),
        ukMedianPpl: 126.9,
      },
    ]);
    expect(data.radiusMiles).toBe(5);
  });
});
