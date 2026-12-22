import { describe, expect, it, vi } from 'vitest';
import { id, makeSnapshot } from '../fixtures.js';
import { connect } from './harness.js';

/** A snapshot with `count` forecourts selling E10, all within a mile or so of the centre. */
function crowdedSnapshot(count: number) {
  const snapshot = makeSnapshot();
  const template = snapshot.stations[id(1)];
  if (template === undefined) throw new Error('fixture station missing');
  const numbers = Array.from({ length: count }, (_, i) => i + 1);
  snapshot.stations = Object.fromEntries(
    numbers.map((n) => [id(n), { ...template, id: id(n), lat: 52.6 + n * 0.0001 }]),
  );
  snapshot.prices = Object.fromEntries(numbers.map((n) => [id(n), { E10: { ppl: 129.9 } }]));
  return snapshot;
}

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

  it('says when only the nearest forecourts in the radius were used', async () => {
    const t = await connect({ snapshot: crowdedSnapshot(45) });
    const empty = await t.call('get_price_history', { postcode: 'TT1 1AA', days: 2 });
    expect(empty.data.stationsInRadius).toBe(45);
    expect(empty.data.note).toContain('Only the nearest 40 of the 45 forecourts');

    await t.history.writeChanges(
      Array.from({ length: 45 }, (_, i) => ({
        stationId: id(i + 1),
        fuel: 'E10',
        at: '2026-11-01T08:00:00.000Z',
        ppl: 129.9,
      })),
    );
    const { data } = await t.call('get_price_history', { postcode: 'TT1 1AA', days: 2 });
    expect(data.stationsInRadius).toBe(45);
    expect(data.daily[0].stations).toBe(40);
    expect(data.note).toContain('Only the nearest 40 of the 45 forecourts');
  });

  it('does not mention a limit when every forecourt in the radius was used', async () => {
    const t = await connect({ snapshot: crowdedSnapshot(40) });
    const { data } = await t.call('get_price_history', { postcode: 'TT1 1AA' });
    expect(data.stationsInRadius).toBe(40);
    expect(data.note).not.toContain('Only the nearest');
  });

  it('uses a correction reported later, even when it took effect earlier', async () => {
    const t = await connect({ snapshot: crowdedSnapshot(1) });
    await t.history.writeChanges([
      { stationId: id(1), fuel: 'E10', at: '2026-12-01T08:00:00.000Z', ppl: 130.9 },
      {
        stationId: id(1),
        fuel: 'E10',
        at: '2026-12-07T08:00:00.000Z',
        ppl: 192.9,
        updatedAt: '2026-12-07T08:05:00.000Z',
      },
      // The typo above, put right the same evening but effective from the day before.
      {
        stationId: id(1),
        fuel: 'E10',
        at: '2026-12-06T08:00:00.000Z',
        ppl: 129.9,
        updatedAt: '2026-12-07T18:00:00.000Z',
      },
    ]);
    const { data } = await t.call('get_price_history', { postcode: 'TT1 1AA', days: 4 });
    expect(
      data.daily.map((d: { date: string; medianPpl: number }) => [d.date, d.medianPpl]),
    ).toEqual([
      ['2026-12-05', 130.9],
      ['2026-12-06', 129.9],
      ['2026-12-07', 129.9],
      ['2026-12-08', 129.9],
      ['2026-12-09', 129.9],
    ]);
  });

  it('formats each change date once, not once per day of the window', async () => {
    const t = await connect({ snapshot: crowdedSnapshot(5) });
    const rows = Array.from({ length: 5 }, (_, s) =>
      Array.from({ length: 50 }, (_, i) => ({
        stationId: id(s + 1),
        fuel: 'E10',
        at: new Date(Date.parse('2026-08-01T08:00:00.000Z') + i * 36 * 60 * 60_000).toISOString(),
        ppl: 130 + (i % 5),
      })),
    ).flat();
    await t.history.writeChanges(rows);
    const format = vi.spyOn(Intl.DateTimeFormat.prototype, 'formatToParts');
    try {
      const { data } = await t.call('get_price_history', { postcode: 'TT1 1AA', days: 90 });
      expect(data.daily).toHaveLength(91);
      // 250 rows and a handful of fixed dates; a scan per day would be over 20,000.
      expect(format.mock.calls.length).toBeLessThan(rows.length * 2);
    } finally {
      format.mockRestore();
    }
  });
});
