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
    await t.run();
    t.clock.now += 61 * MIN;
    t.ff.state.changedStations = [rawStation(3)];
    await t.run();
    expect(Object.keys(t.snapshots.snapshot?.stations ?? {})).toHaveLength(3);
    t.clock.now += 24 * 60 * MIN;
    t.ff.state.requests.length = 0;
    const status = await t.run();
    expect(status.mode).toBe('full');
    // The full load doesn't have station 3, so it's gone.
    expect(Object.keys(t.snapshots.snapshot?.stations ?? {})).toHaveLength(2);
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
