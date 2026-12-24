import { describe, expect, it } from 'vitest';
import { id, makeSnapshot } from '../fixtures.js';
import { audits, connect, PLACE } from './harness.js';

const at = { postcode: PLACE };

describe('get_cheapest_fuel', () => {
  it('ranks by price then distance around a place, leaving out closed-for-good and far stations', async () => {
    const t = await connect();
    const { data, isError } = await t.call('get_cheapest_fuel', at);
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
    expect(data.location).toEqual({ label: PLACE });
    expect(data.attribution).toContain('Open Government Licence');
    expect(data.reportDiscrepancyUrl).toMatch(/^https:\/\/www\.gov\.uk\//);
    expect(data.asOf).toBe('2026-12-09T11:55:00+00:00');
  });

  it('keeps both Fuel Finder timestamps, gives the age and flags prices over 72 hours stale', async () => {
    const t = await connect();
    const { data } = await t.call('get_cheapest_fuel', at);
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
    const { data: old } = await later.call('get_cheapest_fuel', at);
    const cheapLater = old.results.find((r: { stationId: string }) => r.stationId === id(1));
    expect(cheapLater).toMatchObject({ priceAgeDays: 3.2, stale: true });
    const sooner = await connect({ now: Date.parse('2026-12-12T05:12:00Z') });
    const { data: fresh } = await sooner.call('get_cheapest_fuel', at);
    const cheapSooner = fresh.results.find((r: { stationId: string }) => r.stationId === id(1));
    expect(cheapSooner.stale).toBeUndefined();
  });

  it('takes fuel names, openNow and amenity filters', async () => {
    const t = await connect({ now: Date.parse('2026-12-09T23:00:00Z') });
    const diesel = await t.call('get_cheapest_fuel', { ...at, fuel: 'diesel', openNow: true });
    expect(diesel.data.fuel).toBe('B7_STANDARD');
    // At 23:00 only the 24-hour supermarket is open.
    expect(diesel.data.results.map((r: { stationId: string }) => r.stationId)).toEqual([id(2)]);
    const adblue = await t.call('get_cheapest_fuel', {
      ...at,
      fuel: 'B7_STANDARD',
      amenity: 'AdBlue pumps',
    });
    expect(adblue.data.results.map((r: { stationId: string }) => r.stationId)).toEqual([id(1)]);
  });

  it('looks up a postcode, outcode or town', async () => {
    const t = await connect();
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
    const t = await connect();
    const { data } = await t.call('get_cheapest_fuel', { lat: 53.5, lon: -0.7, radiusMiles: 2 });
    expect(data.results.map((r: { stationId: string }) => r.stationId)).toEqual([id(4)]);
    expect(t.postcodes.calls).toEqual([]);
  });

  it("has no home location: with no place it asks for the user's location", async () => {
    const t = await connect();
    for (const tool of ['get_cheapest_fuel', 'list_nearby_stations', 'get_area_prices']) {
      const { isError, text } = await t.call(tool);
      expect(isError, tool).toBe(true);
      expect(text).toContain('No location given');
      expect(text).toContain("user's postcode");
    }
    expect(t.postcodes.calls).toEqual([]);
  });

  it('explains what to send when it has no location, an unknown place or fuel', async () => {
    const t = await connect();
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
    const { isError, text } = await t.call('get_cheapest_fuel', at);
    expect(isError).toBe(true);
    expect(text).toContain('still loading');
  });

  it('writes one audit line without the location', async () => {
    const t = await connect();
    await t.call('get_cheapest_fuel', at);
    const [line] = audits(t.lines);
    expect(line).toMatchObject({ tool: 'get_cheapest_fuel', outcome: 'ok' });
    expect(JSON.stringify(line)).not.toContain('TT1');
  });
});

describe('temporarily closed forecourts', () => {
  const closed = (...ids: number[]) => {
    const snapshot = makeSnapshot();
    for (const n of ids) {
      const station = snapshot.stations[id(n)];
      if (station !== undefined) station.temporarilyClosed = true;
    }
    return snapshot;
  };

  it('are left out of the local median, the count and the saving', async () => {
    const t = await connect({ snapshot: closed(1) });
    const { data } = await t.call('get_cheapest_fuel', at);
    expect(data.stationsCompared).toBe(2);
    expect(data.localMedianPpl).toBe(126.9);
    expect(data.results[0].vsLocalMedianPpl).toBe(-1);
    expect(data.savingFor50LitresVsMedianGbp).toBe(0.5);
  });

  it('are left out of the UK median', async () => {
    const t = await connect({ snapshot: closed(4) });
    const { data } = await t.call('get_area_prices', { ...at, fuel: 'E10' });
    expect(data.fuels[0].ukMedianPpl).toBe(127.9);
  });

  it('are named as the reason when nothing else sells the fuel', async () => {
    const t = await connect({ snapshot: closed(1, 2, 3) });
    const { data } = await t.call('get_cheapest_fuel', at);
    expect(data.results).toEqual([]);
    expect(data.note).toContain('temporarily closed');
  });
});

describe('amenity', () => {
  it('ignores case, hyphens and spaces on both sides', async () => {
    const snapshot = makeSnapshot();
    const station = snapshot.stations[id(2)];
    if (station !== undefined) station.amenities = ['AdBlue-Pumps'];
    const t = await connect({ snapshot });
    for (const amenity of ['adblue-pumps', 'AdBlue pumps', 'adblue_pumps']) {
      const { data } = await t.call('get_cheapest_fuel', { ...at, amenity });
      expect(
        data.results.map((r: { stationId: string }) => r.stationId),
        amenity,
      ).toEqual([id(2), id(1)]);
    }
  });

  it('matches on words, so "adblue" finds pumps and packaged', async () => {
    const snapshot = makeSnapshot();
    const station = snapshot.stations[id(2)];
    if (station !== undefined) station.amenities = ['adblue_packaged'];
    const t = await connect({ snapshot });
    const ids = async (amenity: string): Promise<string[]> => {
      const { data } = await t.call('get_cheapest_fuel', { ...at, amenity });
      return (data.results as { stationId: string }[]).map((r) => r.stationId);
    };
    expect(await ids('AdBlue')).toEqual([id(2), id(1)]);
    expect(await ids('adblue pumps')).toEqual([id(1)]);
    expect(await ids('blue')).toEqual([]);
  });

  it('lists the amenities nearby when none matches', async () => {
    const t = await connect();
    const { data } = await t.call('get_cheapest_fuel', { ...at, amenity: 'sushi bar' });
    expect(data.results).toEqual([]);
    expect(data.note).toContain('adblue_pumps');
  });

  it('is no filter when blank', async () => {
    const t = await connect();
    for (const amenity of ['', '  ']) {
      const { data } = await t.call('get_cheapest_fuel', { ...at, amenity });
      expect(data.results).toHaveLength(3);
    }
  });
});

describe('fuels Fuel Finder does not report', () => {
  it('are named as not reported instead of searched for', async () => {
    const t = await connect();
    for (const fuel of ['LPG', 'lpg', 'electric', 'AdBlue']) {
      const { isError, text } = await t.call('get_cheapest_fuel', { ...at, fuel });
      expect(isError, fuel).toBe(true);
      expect(text, fuel).toContain('Fuel Finder has no prices for');
    }
    const premium = await t.call('get_cheapest_fuel', { ...at, fuel: 'premium' });
    expect(premium.text).toContain('could be petrol or diesel');
  });
});

describe('list_nearby_stations', () => {
  it('says so when nothing is in the radius', async () => {
    const t = await connect();
    const { data } = await t.call('list_nearby_stations', { lat: 58, lon: -4, radiusMiles: 1 });
    expect(data.stations).toEqual([]);
    expect(data.note).toContain('Try a bigger radius');
  });

  it('lists stations nearest first with every price', async () => {
    const t = await connect();
    const { data } = await t.call('list_nearby_stations', at);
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
    const cheap = await t.call('get_cheapest_fuel', at);
    expect(cheap.data.results.slice(0, 2).map((r: { stationId: string }) => r.stationId)).toEqual([
      id(3),
      id(2),
    ]);
    const area = await t.call('get_area_prices', { ...at, fuel: 'E10' });
    expect(area.data.fuels[0].cheapest.stationId).toBe(id(3));
  });
});

describe('get_area_prices', () => {
  it('gives the spread per fuel and the UK median', async () => {
    const t = await connect();
    const { data } = await t.call('get_area_prices', { ...at, fuel: 'petrol' });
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
