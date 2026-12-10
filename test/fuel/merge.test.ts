import { describe, expect, it } from 'vitest';
import { resolveFuel } from '../../src/fuel/fuelTypes.js';
import { isOpenAt } from '../../src/fuel/hours.js';
import { diffPrices, mergePrices, toStation } from '../../src/fuel/merge.js';
import { normalisePpl } from '../../src/fuel/normalise.js';
import { londonIso, londonParts } from '../../src/fuel/time.js';
import type { Snapshot } from '../../src/fuel/types.js';
import { RawStation, RawStationPrices } from '../../src/fuel/upstream.js';
import { nodeId, rawPrices, rawStation } from './fakeFuelFinder.js';

describe('normalisePpl', () => {
  it('turns pounds and tenths of a penny into pence and rejects nonsense', () => {
    expect(normalisePpl(133.9)).toBe(133.9);
    expect(normalisePpl(1.339)).toBe(133.9);
    expect(normalisePpl(1339)).toBe(133.9);
    expect(normalisePpl('139.90')).toBe(139.9);
    for (const bad of [0, -1, 45, 600, Number.NaN, null, 'abc', 49.9]) {
      expect(normalisePpl(bad), String(bad)).toBeUndefined();
    }
  });
});

describe('resolveFuel', () => {
  it('maps names and codes to Fuel Finder codes', () => {
    expect(resolveFuel('diesel')).toBe('B7_STANDARD');
    expect(resolveFuel('Petrol')).toBe('E10');
    expect(resolveFuel('super unleaded')).toBe('E5');
    expect(resolveFuel('b7_premium')).toBe('B7_PREMIUM');
    expect(resolveFuel('B7 standard')).toBe('B7_STANDARD');
    expect(resolveFuel('lpg')).toBeUndefined();
  });
});

describe('toStation', () => {
  it('keeps the fields we use, omits nulls, and drops impossible coordinates', () => {
    const station = toStation(
      RawStation.parse(rawStation(1, { brand_name: '  ', permanent_closure: null })),
    );
    expect(station).toMatchObject({
      id: nodeId(1),
      name: 'FORECOURT 1',
      address: { city: 'TOWN', postcode: 'TT1 1AB', country: 'ENGLAND' },
      lat: 52.601,
      lon: -0.7,
      amenities: ['car_wash'],
      openingTimes: { days: { monday: { open: '06:00:00', close: '22:00:00', is24Hours: false } } },
    });
    expect('brand' in station).toBe(false);
    expect('permanentlyClosed' in station).toBe(false);
    expect('county' in station.address).toBe(false);
    const zero = toStation(
      RawStation.parse(rawStation(2, { location: { latitude: 0, longitude: 0, postcode: 'X' } })),
    );
    expect(zero.lat).toBeUndefined();
  });

  it('tolerates removed and unknown fields', () => {
    const parsed = RawStation.safeParse({ node_id: nodeId(3), new_field: 1 });
    expect(parsed.success).toBe(true);
  });
});

describe('mergePrices and diffPrices', () => {
  it('applies newer prices, ignores replays of older ones, and keeps the last good price', () => {
    const prices: Snapshot['prices'] = {};
    mergePrices(
      prices,
      RawStationPrices.parse(rawPrices(1, { E10: 131.9 }, '2026-12-09T08:00:00Z')),
    );
    const older = mergePrices(
      prices,
      RawStationPrices.parse(rawPrices(1, { E10: 135.9 }, '2026-12-08T08:00:00Z')),
    );
    expect(older.applied).toBe(0);
    const bad = mergePrices(
      prices,
      RawStationPrices.parse(rawPrices(1, { E10: 0 }, '2026-12-09T09:00:00Z')),
    );
    expect(bad.rejected).toBe(1);
    expect(prices[nodeId(1)]?.E10?.ppl).toBe(131.9);
  });

  it('diffs only real price changes, and everything on the first run', () => {
    const before: Snapshot['prices'] = { a: { E10: { ppl: 130 }, B7_STANDARD: { ppl: 140 } } };
    const after: Snapshot['prices'] = {
      a: { E10: { ppl: 130, updatedAt: 'later' }, B7_STANDARD: { ppl: 138 } },
      b: { E10: { ppl: 129 } },
    };
    expect(diffPrices(before, after)).toEqual([
      { stationId: 'a', fuel: 'B7_STANDARD', price: { ppl: 138 }, previousPpl: 140 },
      { stationId: 'b', fuel: 'E10', price: { ppl: 129 } },
    ]);
    expect(diffPrices(undefined, after)).toHaveLength(3);
  });
});

describe('UK time', () => {
  it('handles GMT and BST', () => {
    expect(londonParts(Date.parse('2026-07-01T23:30:00Z'))).toEqual({
      day: '2026-07-02',
      weekday: 'thursday',
      time: '00:30:00',
    });
    expect(londonIso('2026-07-01T10:00:00.000Z')).toBe('2026-07-01T11:00:00+01:00');
    expect(londonIso('2026-12-01T10:00:00.000Z')).toBe('2026-12-01T10:00:00+00:00');
  });

  it('works out opening hours, including past midnight and unknown days', () => {
    const station = toStation(
      RawStation.parse(
        rawStation(1, {
          opening_times: {
            usual_days: {
              monday: { open: '06:00:00', close: '01:00:00', is_24_hours: false },
              tuesday: { open: '00:00:00', close: '00:00:00', is_24_hours: false },
            },
          },
        }),
      ),
    );
    // Monday 2026-12-07.
    expect(isOpenAt(station, Date.parse('2026-12-07T05:00:00Z'))).toBe(false);
    expect(isOpenAt(station, Date.parse('2026-12-07T23:30:00Z'))).toBe(true);
    expect(isOpenAt(station, Date.parse('2026-12-08T12:00:00Z'))).toBeUndefined();
  });
});
