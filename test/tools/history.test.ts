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

  it('gives daily area stats with the UK median, for home', async () => {
    const t = await connect();
    const row = (area: string, day: string, median: number) => ({
      area,
      fuel: 'E10',
      day,
      stations: 10,
      minPpl: median - 5,
      p25Ppl: median - 2,
      medianPpl: median,
      maxPpl: median + 5,
    });
    await t.history.writeDailyStats([
      row('TT', '2026-12-07', 130),
      row('TT', '2026-12-08', 129),
      row('UK', '2026-12-08', 131),
      row('TT', '2026-10-01', 150),
    ]);
    const { data } = await t.call('get_price_history', { days: 7 });
    expect(data.area).toBe('TT');
    expect(data.daily).toEqual([
      { date: '2026-12-07', stations: 10, minPpl: 125, medianPpl: 130, maxPpl: 135 },
      {
        date: '2026-12-08',
        stations: 10,
        minPpl: 124,
        medianPpl: 129,
        maxPpl: 134,
        ukMedianPpl: 131,
      },
    ]);
  });

  it('says history is still building', async () => {
    const t = await connect();
    const { data } = await t.call('get_price_history', { postcode: 'TT1' });
    expect(data.daily).toEqual([]);
    expect(data.note).toContain('one day at a time');
  });
});
