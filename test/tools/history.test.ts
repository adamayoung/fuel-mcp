import { describe, expect, it } from 'vitest';
import { id } from '../fixtures.js';
import { connect } from './harness.js';

describe('get_price_history', () => {
  it('lists one station’s changes in the window', async () => {
    const t = await connect();
    await t.history.writeChanges([
      { stationId: id(1), fuel: 'E10', at: '2026-11-01T08:00:00.000Z', ppl: 140.9 },
      {
        stationId: id(1),
        fuel: 'E10',
        at: '2026-12-01T08:00:00.000Z',
        ppl: 131.9,
        previousPpl: 140.9,
      },
      {
        stationId: id(1),
        fuel: 'E10',
        at: '2026-12-09T07:00:00.000Z',
        ppl: 129.9,
        previousPpl: 131.9,
      },
      { stationId: id(1), fuel: 'B7_STANDARD', at: '2026-12-05T07:00:00.000Z', ppl: 139.9 },
    ]);
    const { data } = await t.call('get_price_history', { stationId: id(1), fuel: 'unleaded' });
    expect(data.changes).toEqual([
      { at: '2026-12-01T08:00:00.000Z', pricePpl: 131.9, previousPpl: 140.9, changePpl: -9 },
      { at: '2026-12-09T07:00:00.000Z', pricePpl: 129.9, previousPpl: 131.9, changePpl: -2 },
    ]);
    expect(data.current.pricePpl).toBe(129.9);
  });

  it('rebuilds daily prices from forecourts within the radius, only on complete days', async () => {
    const t = await connect();
    await t.history.writeChanges([
      // Cheap Fuels: 132.9 since November, 129.9 from 7 Dec.
      { stationId: id(1), fuel: 'E10', at: '2026-11-01T08:00:00.000Z', ppl: 132.9 },
      {
        stationId: id(1),
        fuel: 'E10',
        at: '2026-12-07T08:00:00.000Z',
        ppl: 129.9,
        previousPpl: 132.9,
      },
      // Big Supermarket: first seen on 8 Dec.
      { stationId: id(2), fuel: 'E10', at: '2026-12-08T09:00:00.000Z', ppl: 127.9 },
      // Far Away is outside the radius and must not count.
      { stationId: id(4), fuel: 'E10', at: '2026-11-01T08:00:00.000Z', ppl: 99.9 },
    ]);
    await t.history.writeDailyStats([
      {
        area: 'UK',
        fuel: 'E10',
        day: '2026-12-08',
        stations: 8000,
        minPpl: 110,
        p25Ppl: 125,
        medianPpl: 131,
        maxPpl: 160,
      },
    ]);
    const { data } = await t.call('get_price_history', { postcode: 'TT1 1AA', days: 3 });
    expect(data.radiusMiles).toBe(5);
    // Only from 8 Dec, when both forecourts have a known price: the Big Supermarket joining on
    // 8 Dec must not look like a price change.
    expect(data.daily).toEqual([
      { date: '2026-12-08', stations: 2, minPpl: 127.9, medianPpl: 128.9, maxPpl: 129.9 },
      {
        date: '2026-12-09',
        stations: 2,
        minPpl: 127.9,
        medianPpl: 128.9,
        maxPpl: 129.9,
        stationsChanged: 0,
      },
    ]);
    expect(data.note).toContain('Starts 2026-12-08');
    expect(data.ukMedianPplNow).toBeTypeOf('number');
    expect(JSON.stringify(data)).not.toContain('99.9');
  });

  it('says history is still building', async () => {
    const t = await connect();
    const { data } = await t.call('get_price_history', { postcode: 'TT1' });
    expect(data.daily).toEqual([]);
    expect(data.note).toContain('one day at a time');
    const far = await t.call('get_price_history', {
      postcode: 'TT1',
      radiusMiles: 0.5,
      fuel: 'HVO',
    });
    expect(far.data.note).toContain('Try a bigger radius');
  });
});
