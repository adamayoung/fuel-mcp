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

/** One forecourt's E10 changes, from [effective instant, price] pairs in time order. */
function changes(n: number, ...prices: [at: string, ppl: number][]) {
  return prices.map(([at, ppl], i) => ({
    stationId: id(n),
    fuel: 'E10',
    at,
    ppl,
    ...(i === 0 ? {} : { previousPpl: prices[i - 1]?.[1] }),
  }));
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
      {
        date: '2026-12-08',
        stations: 2,
        minPpl: 127.9,
        medianPpl: 128.9,
        maxPpl: 129.9,
        intradayLowPpl: 127.9,
        intradayHighPpl: 129.9,
        // The UK median the collector recorded for that day.
        ukMedianPpl: 131,
      },
      {
        date: '2026-12-09',
        stations: 2,
        minPpl: 127.9,
        medianPpl: 128.9,
        maxPpl: 129.9,
        intradayLowPpl: 127.9,
        intradayHighPpl: 129.9,
        stationsChanged: 0,
        // Today's is the live one.
        ukMedianPpl: data.ukMedianPplNow,
      },
    ]);
    expect(data.note).toContain('Starts 2026-12-08');
    expect(data.ukMedianPplNow).toBeTypeOf('number');
    expect(JSON.stringify(data)).not.toContain('99.9');
  });

  it('says when a forecourt does not sell the fuel, or its price has simply held', async () => {
    const t = await connect();
    const unsold = await t.call('get_price_history', { stationId: id(1), fuel: 'HVO' });
    expect(unsold.data.changes).toEqual([]);
    expect(unsold.data.current).toBeUndefined();
    expect(unsold.data.note).toContain('does not report HVO');
    const held = await t.call('get_price_history', { stationId: id(1), days: 3 });
    expect(held.data.current.pricePpl).toBe(129.9);
    expect(held.data.note).toContain('has held since before then');
  });

  it('leaves out the few forecourts first recorded late, rather than starting at them', async () => {
    const t = await connect({ snapshot: crowdedSnapshot(10) });
    await t.history.writeChanges([
      ...Array.from({ length: 9 }, (_, i) =>
        changes(i + 1, ['2026-11-20T08:00:00.000Z', 129.9]),
      ).flat(),
      // Opened yesterday, far cheaper: it must neither cut the history short nor move it.
      ...changes(10, ['2026-12-08T08:00:00.000Z', 99.9]),
    ]);
    const { data } = await t.call('get_price_history', { postcode: 'TT1 1AA', days: 5 });
    expect(data.daily).toHaveLength(6);
    expect(data.daily[0]).toMatchObject({ date: '2026-12-04', stations: 9, stationsChanged: 0 });
    expect(data.daily.at(-1)).toMatchObject({ date: '2026-12-09', stations: 9, minPpl: 129.9 });
    expect(data.note).toContain('1 forecourt(s) nearby have no recorded history, or only from');
    expect(data.note).not.toContain('Starts');
  });

  it('leaves out temporarily closed forecourts, as get_area_prices does', async () => {
    const snapshot = crowdedSnapshot(3);
    const shut = snapshot.stations[id(3)];
    if (shut !== undefined) shut.temporarilyClosed = true;
    snapshot.prices[id(3)] = { E10: { ppl: 99.9 } };
    const t = await connect({ snapshot });
    await t.history.writeChanges([
      ...changes(1, ['2026-12-01T08:00:00.000Z', 129.9]),
      ...changes(2, ['2026-12-01T08:00:00.000Z', 129.9]),
      ...changes(3, ['2026-12-01T08:00:00.000Z', 99.9]),
    ]);
    const { data } = await t.call('get_price_history', { postcode: 'TT1 1AA', days: 2 });
    expect(data.stationsInRadius).toBe(2);
    expect(data.daily.at(-1)).toMatchObject({ stations: 2, minPpl: 129.9 });
    const area = await t.call('get_area_prices', { postcode: 'TT1 1AA', fuel: 'E10' });
    expect(area.data.fuels[0].minPpl).toBe(129.9);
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
    // The replaced typo is not an intraday high either.
    expect(data.daily[2]).toMatchObject({
      date: '2026-12-07',
      intradayLowPpl: 129.9,
      intradayHighPpl: 129.9,
      stationsChanged: 0,
    });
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

  describe('changes within a day', () => {
    /** Area history as [date, closing min, closing max, intraday low, intraday high, changed]. */
    async function daily(now: string, days: number, ...rows: ReturnType<typeof changes>[]) {
      const t = await connect({ snapshot: crowdedSnapshot(rows.length), now: Date.parse(now) });
      await t.history.writeChanges(rows.flat());
      const { data } = await t.call('get_price_history', { postcode: 'TT1 1AA', days });
      return (data.daily as Record<string, unknown>[]).map((d) => [
        d.date,
        d.minPpl,
        d.maxPpl,
        d.intradayLowPpl,
        d.intradayHighPpl,
        d.stationsChanged,
      ]);
    }

    it('shows a rise that reversed before midnight, and keeps the closing prices', async () => {
      const t = await connect({
        snapshot: crowdedSnapshot(4),
        now: Date.parse('2026-12-22T02:00:00.000Z'),
      });
      await t.history.writeChanges([
        ...changes(
          1,
          ['2026-12-20T23:58:19.000Z', 179.9],
          ['2026-12-21T22:14:32.000Z', 182.9],
          ['2026-12-21T23:21:08.000Z', 179.9],
        ),
        ...changes(2, ['2026-12-19T08:00:00.000Z', 179.9]),
        ...changes(3, ['2026-12-19T08:00:00.000Z', 180.9]),
        ...changes(4, ['2026-12-19T08:00:00.000Z', 181.9]),
      ]);
      const { data } = await t.call('get_price_history', { postcode: 'TT1 1AA', days: 2 });
      expect(data.daily[1]).toEqual({
        date: '2026-12-21',
        stations: 4,
        minPpl: 179.9,
        medianPpl: 180.4,
        maxPpl: 181.9,
        intradayLowPpl: 179.9,
        intradayHighPpl: 182.9,
        stationsChanged: 1,
      });
      expect(data.note).toContain('minPpl, medianPpl and maxPpl are closing prices');
      expect(data.note).toContain('intradayLowPpl and intradayHighPpl');
    });

    it('gives a day with no changes the carried-over prices and a count of 0', async () => {
      expect(
        await daily(
          '2026-12-09T12:00:00.000Z',
          1,
          changes(1, ['2026-12-01T08:00:00.000Z', 140.9], ['2026-12-05T08:00:00.000Z', 130.9]),
          changes(2, ['2026-12-01T08:00:00.000Z', 132.9]),
        ),
      ).toEqual([
        ['2026-12-08', 130.9, 132.9, 130.9, 132.9, 0],
        ['2026-12-09', 130.9, 132.9, 130.9, 132.9, 0],
      ]);
    });

    it('carries a late rise over midnight into the next day', async () => {
      expect(
        await daily(
          '2026-12-14T12:00:00.000Z',
          3,
          changes(
            1,
            ['2026-12-10T08:00:00.000Z', 183.9],
            ['2026-12-12T22:20:35.000Z', 186.9],
            ['2026-12-13T15:43:39.000Z', 183.9],
          ),
        ),
      ).toEqual([
        ['2026-12-11', 183.9, 183.9, 183.9, 183.9, 0],
        ['2026-12-12', 186.9, 186.9, 183.9, 186.9, 1],
        ['2026-12-13', 183.9, 183.9, 183.9, 186.9, 1],
        ['2026-12-14', 183.9, 183.9, 183.9, 183.9, 0],
      ]);
    });

    it('counts a forecourt once however often it changed in the day', async () => {
      expect(
        await daily(
          '2026-12-09T12:00:00.000Z',
          1,
          changes(
            1,
            ['2026-12-01T08:00:00.000Z', 183.9],
            ['2026-12-08T01:01:00.000Z', 179.9],
            ['2026-12-08T06:13:00.000Z', 184.9],
            ['2026-12-08T07:25:00.000Z', 180.9],
            ['2026-12-08T22:15:00.000Z', 182.9],
          ),
          changes(2, ['2026-12-01T08:00:00.000Z', 181.9]),
        ),
      ).toEqual([
        ['2026-12-08', 181.9, 182.9, 179.9, 184.9, 1],
        ['2026-12-09', 181.9, 182.9, 181.9, 182.9, 0],
      ]);
    });

    it('splits days at UK midnight in summer time', async () => {
      // 22:30Z and 22:59Z are 23:30 and 23:59 BST on the 14th; 23:10Z is 00:10 on the 15th.
      expect(
        await daily(
          '2026-07-16T12:00:00.000Z',
          3,
          changes(
            1,
            ['2026-07-10T08:00:00.000Z', 140.9],
            ['2026-07-14T22:30:00.000Z', 144.9],
            ['2026-07-14T22:59:00.000Z', 140.9],
            ['2026-07-14T23:10:00.000Z', 138.9],
          ),
        ),
      ).toEqual([
        ['2026-07-13', 140.9, 140.9, 140.9, 140.9, 0],
        ['2026-07-14', 140.9, 140.9, 140.9, 144.9, 1],
        ['2026-07-15', 138.9, 138.9, 138.9, 140.9, 1],
        ['2026-07-16', 138.9, 138.9, 138.9, 138.9, 0],
      ]);
    });

    it('splits days at UK midnight when the clocks go forward', async () => {
      // 29 March 2026 runs from 00:00Z to 23:00Z.
      expect(
        await daily(
          '2026-03-30T12:00:00.000Z',
          2,
          changes(
            1,
            ['2026-03-20T08:00:00.000Z', 140.9],
            ['2026-03-28T23:30:00.000Z', 141.9],
            ['2026-03-29T00:30:00.000Z', 144.9],
            ['2026-03-29T22:59:00.000Z', 142.9],
            ['2026-03-29T23:30:00.000Z', 139.9],
          ),
        ),
      ).toEqual([
        ['2026-03-28', 141.9, 141.9, 140.9, 141.9, 1],
        ['2026-03-29', 142.9, 142.9, 141.9, 144.9, 1],
        ['2026-03-30', 139.9, 139.9, 139.9, 142.9, 1],
      ]);
    });

    it('splits days at UK midnight when the clocks go back', async () => {
      // 25 October 2026 runs from 23:00Z on the 24th to 00:00Z on the 26th.
      expect(
        await daily(
          '2026-10-26T12:00:00.000Z',
          2,
          changes(
            1,
            ['2026-10-20T08:00:00.000Z', 140.9],
            ['2026-10-24T22:30:00.000Z', 141.9],
            ['2026-10-24T23:30:00.000Z', 144.9],
            ['2026-10-25T23:30:00.000Z', 142.9],
            ['2026-10-26T00:30:00.000Z', 139.9],
          ),
        ),
      ).toEqual([
        ['2026-10-24', 141.9, 141.9, 140.9, 141.9, 1],
        ['2026-10-25', 142.9, 142.9, 141.9, 144.9, 1],
        ['2026-10-26', 139.9, 139.9, 139.9, 142.9, 1],
      ]);
    });

    it('covers today so far', async () => {
      const rows = changes(
        1,
        ['2026-12-01T08:00:00.000Z', 179.9],
        ['2026-12-09T09:00:00.000Z', 182.9],
      );
      expect((await daily('2026-12-09T09:30:00.000Z', 1, rows))[1]).toEqual([
        '2026-12-09',
        182.9,
        182.9,
        179.9,
        182.9,
        1,
      ]);
    });

    it('starts when every forecourt has a known price, and counts changes from the day after', async () => {
      expect(
        await daily(
          '2026-12-09T12:00:00.000Z',
          5,
          // The 199.9 is before the second forecourt was known, so no day may show it.
          changes(
            1,
            ['2026-12-01T08:00:00.000Z', 130.9],
            ['2026-12-05T08:00:00.000Z', 199.9],
            ['2026-12-05T09:00:00.000Z', 130.9],
            ['2026-12-08T08:00:00.000Z', 133.9],
            ['2026-12-08T09:00:00.000Z', 130.9],
          ),
          changes(2, ['2026-12-07T09:00:00.000Z', 127.9]),
        ),
      ).toEqual([
        ['2026-12-07', 127.9, 130.9, 127.9, 130.9, undefined],
        ['2026-12-08', 127.9, 130.9, 127.9, 133.9, 1],
        ['2026-12-09', 127.9, 130.9, 127.9, 130.9, 0],
      ]);
    });
  });
});
