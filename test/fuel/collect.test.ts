import { describe, expect, it } from 'vitest';
import { collect } from '../../src/collector/collect.js';
import { FuelFinderClient } from '../../src/fuel/client.js';
import { createLogger } from '../../src/util/logger.js';
import { MemoryHistory, MemorySnapshots } from '../memoryStores.js';
import { fakeFuelFinder, nodeId, rawPrices, rawStation } from './fakeFuelFinder.js';

function setup(start = Date.parse('2026-12-09T12:00:00Z')) {
  const ff = fakeFuelFinder();
  const clock = { now: start };
  const lines: string[] = [];
  const logger = createLogger({ level: 'debug', sink: (line) => lines.push(line) });
  const client = new FuelFinderClient({
    clientId: 'id',
    clientSecret: 'secret-value',
    fetch: ff.fetch,
    logger,
    now: () => clock.now,
    sleep: () => Promise.resolve(),
  });
  const snapshots = new MemorySnapshots();
  const history = new MemoryHistory();
  const run = () => collect({ client, snapshots, history, logger, now: () => clock.now });
  ff.state.stations = [rawStation(1), rawStation(2)];
  ff.state.prices = [
    rawPrices(1, { E10: 130.9, B7_STANDARD: 140.9 }),
    rawPrices(2, { E10: 128.9 }),
  ];
  return { ff, clock, snapshots, history, run, lines };
}

const MIN = 60_000;

describe('collector', () => {
  it('first run: full load, a baseline history row per price, daily stats and a snapshot', async () => {
    const t = setup();
    const status = await t.run();
    expect(status).toMatchObject({ ok: true, mode: 'full', changes: 3, stationRecords: 2 });
    expect(t.history.changes.size).toBe(3);
    expect(Object.keys(t.snapshots.snapshot?.stations ?? {})).toHaveLength(2);
    expect(t.snapshots.snapshot?.prices[nodeId(1)]?.E10?.ppl).toBe(130.9);
    expect(t.snapshots.snapshot?.lastStatsDay).toBe('2026-12-08');
    expect(t.history.stats.get('UK/E10|2026-12-08')).toMatchObject({
      stations: 2,
      minPpl: 128.9,
      maxPpl: 130.9,
    });
    expect(t.history.stats.get('TT/E10|2026-12-08')).toBeDefined();
    expect(t.snapshots.status?.ok).toBe(true);
  });

  it('next run: one incremental price call since the cursor minus 65 minutes, change-only rows', async () => {
    const t = setup();
    await t.run();
    t.clock.now += 5 * MIN;
    t.ff.state.requests.length = 0;
    t.ff.state.changedPrices = [
      rawPrices(1, { E10: 130.9, B7_STANDARD: 138.9 }, '2026-12-09T12:03:00.000Z'),
    ];
    const status = await t.run();
    expect(status).toMatchObject({ ok: true, mode: 'incremental', changes: 1 });
    const data = t.ff.state.requests.filter((r) => r.path.startsWith('/api/v1/pfs'));
    // Page 1 has the change, page 2 is the 404 past the end. No station call within the hour.
    expect(data.map((r) => r.path)).toEqual(['/api/v1/pfs/fuel-prices', '/api/v1/pfs/fuel-prices']);
    expect(data[0]?.query['effective-start-timestamp']).toBe('2026-12-09 10:55:00');
    const row = t.history.changes.get(`${nodeId(1)}/B7_STANDARD|2026-12-09T12:03:00.000Z`);
    expect(row).toMatchObject({ ppl: 138.9, previousPpl: 140.9 });
    expect(t.history.changes.size).toBe(4);
  });

  it('pulls stations hourly and resyncs everything daily', async () => {
    const t = setup();
    t.ff.state.stations = Array.from({ length: 20 }, (_, i) => rawStation(i + 1));
    await t.run();
    t.clock.now += 61 * MIN;
    t.ff.state.changedStations = [rawStation(21)];
    await t.run();
    expect(Object.keys(t.snapshots.snapshot?.stations ?? {})).toHaveLength(21);
    t.clock.now += 24 * 60 * MIN;
    t.ff.state.requests.length = 0;
    const status = await t.run();
    expect(status.mode).toBe('full');
    // The full load doesn't have station 21, so it's gone.
    expect(Object.keys(t.snapshots.snapshot?.stations ?? {})).toHaveLength(20);
  });

  it.each(['stations', 'prices'] as const)(
    'refuses a full load that lost many %s, until it has said so for 6 hours',
    async (what) => {
      const t = setup();
      const all = Array.from({ length: 20 }, (_, i) => i + 1);
      t.ff.state.stations = all.map((n) => rawStation(n));
      t.ff.state.prices = all.map((n) => rawPrices(n, { E10: 130.9 }));
      await t.run();
      t.ff.state[what] = t.ff.state[what].slice(0, 10);
      t.clock.now += 24 * 60 * MIN;
      expect(await t.run()).toMatchObject({ ok: false, error: 'upstream' });
      expect(Object.keys(t.snapshots.snapshot?.[what] ?? {})).toHaveLength(20);
      t.clock.now += 6 * 60 * MIN;
      expect((await t.run()).ok).toBe(true);
      expect(Object.keys(t.snapshots.snapshot?.[what] ?? {})).toHaveLength(10);
    },
  );

  it('reads a descriptive field of the wrong type as missing, and "true"/"false" as flags', async () => {
    const t = setup();
    t.ff.state.stations = [
      rawStation(1, { temporary_closure: 'true', amenities: { car_wash: true }, brand_name: 7 }),
      rawStation(2, { temporary_closure: 'false', opening_times: 'always' }),
    ];
    expect(await t.run()).toMatchObject({ ok: true, stationRecords: 2 });
    const stations = t.snapshots.snapshot?.stations;
    expect(stations?.[nodeId(1)]).toMatchObject({ temporarilyClosed: true, amenities: [] });
    expect(stations?.[nodeId(1)]?.brand).toBeUndefined();
    expect(stations?.[nodeId(2)]).toMatchObject({ temporarilyClosed: false });
  });

  it('keeps the last good record and prices of a forecourt a full load cannot read', async () => {
    const t = setup();
    await t.run();
    const before = t.snapshots.snapshot;
    t.clock.now += 25 * 60 * MIN;
    t.ff.state.stations = [rawStation(1), rawStation(2, { location: 'moved' })];
    expect(await t.run()).toMatchObject({ ok: true, mode: 'full', stationRecords: 1 });
    expect(t.snapshots.snapshot?.stations[nodeId(2)]).toEqual(before?.stations[nodeId(2)]);
    expect(t.snapshots.snapshot?.prices[nodeId(2)]?.E10?.ppl).toBe(128.9);
    // No readable id either: it could be any missing forecourt, so none are dropped.
    t.clock.now += 25 * 60 * MIN;
    t.ff.state.stations = [rawStation(1), { trading_name: 'NO ID' }];
    expect((await t.run()).ok).toBe(true);
    expect(t.snapshots.snapshot?.stations[nodeId(2)]).toBeDefined();
  });

  it('leaves closed forecourts out of the daily stats', async () => {
    const t = setup();
    t.ff.state.stations = [rawStation(1), rawStation(2, { temporary_closure: true })];
    await t.run();
    expect(t.history.stats.get('UK/E10|2026-12-08')).toMatchObject({ stations: 1, minPpl: 130.9 });
  });

  it('keeps the old snapshot when Fuel Finder fails, and reports why', async () => {
    const t = setup();
    await t.run();
    const before = t.snapshots.etag;
    t.clock.now += 5 * MIN;
    t.ff.state.dataStatus = 503;
    const status = await t.run();
    expect(status).toMatchObject({ ok: false, error: 'upstream' });
    expect(t.snapshots.etag).toBe(before);
    expect(t.snapshots.status).toMatchObject({ ok: false, error: 'upstream' });
  });

  it('refuses an empty country rather than wiping the data', async () => {
    const t = setup();
    t.ff.state.stations = [];
    const status = await t.run();
    expect(status).toMatchObject({ ok: false, error: 'upstream' });
    expect(t.snapshots.snapshot).toBeUndefined();
  });

  it('refuses a full load with no prices rather than ageing the old ones', async () => {
    const t = setup();
    await t.run();
    t.clock.now += 25 * 60 * MIN;
    t.ff.state.prices = [];
    const status = await t.run();
    expect(status).toMatchObject({ ok: false, error: 'upstream' });
    expect(t.snapshots.snapshot?.generatedAt).toBe('2026-12-09T12:00:00.000Z');
  });

  it('drops a fuel a forecourt stops reporting, but keeps the last good price for a bad record', async () => {
    const t = setup();
    await t.run();
    t.clock.now += 25 * 60 * MIN;
    t.ff.state.prices = [rawPrices(1, { E10: 131.9 }), rawPrices(2, { E10: 0 })];
    expect((await t.run()).ok).toBe(true);
    const prices = t.snapshots.snapshot?.prices;
    expect(Object.keys(prices?.[nodeId(1)] ?? {})).toEqual(['E10']);
    expect(prices?.[nodeId(2)]?.E10?.ppl).toBe(128.9);
  });

  it('keys history on a normalised instant, and safely when a price has no time', async () => {
    const t = setup();
    t.ff.state.prices = [
      rawPrices(1, { E10: 130.9 }, '2026-12-09 07:00:00'),
      {
        node_id: nodeId(2),
        fuel_prices: [{ fuel_type: 'E10', price: 128.9 }],
      },
    ];
    await t.run();
    expect(t.history.changes.get(`${nodeId(1)}/E10|2026-12-09T07:00:00.000Z`)).toMatchObject({
      effectiveAt: '2026-12-09 07:00:00',
      updatedAt: '2026-12-09 07:00:00',
    });
    // No time at all: the run's start on the first run, then just after the held snapshot's, so a
    // replay after a failed snapshot write lands on the same key.
    t.clock.now += 5 * MIN;
    t.ff.state.changedPrices = [
      { node_id: nodeId(2), fuel_prices: [{ fuel_type: 'E10', price: 127.9 }] },
    ];
    t.snapshots.failWrite = true;
    await t.run();
    t.snapshots.failWrite = false;
    t.clock.now += 5 * MIN;
    await t.run();
    const keys = [...t.history.changes.keys()].filter((k) => k.startsWith(nodeId(2)));
    expect(keys).toEqual([
      `${nodeId(2)}/E10|2026-12-09T12:00:00.000Z`,
      `${nodeId(2)}/E10|2026-12-09T12:00:00.001Z`,
    ]);
  });

  it('rewrites the same rows (no duplicates) when the snapshot write failed', async () => {
    const t = setup();
    await t.run();
    t.clock.now += 5 * MIN;
    t.ff.state.changedPrices = [rawPrices(2, { E10: 127.9 }, '2026-12-09T12:04:00.000Z')];
    t.snapshots.failWrite = true;
    expect((await t.run()).ok).toBe(false);
    t.snapshots.failWrite = false;
    t.clock.now += 5 * MIN;
    expect((await t.run()).changes).toBe(1);
    expect(t.history.changes.size).toBe(4);
  });

  it('never logs the client secret or token', async () => {
    const t = setup();
    await t.run();
    expect(t.lines.join('\n')).not.toMatch(/secret-value|token-1/);
  });
});
