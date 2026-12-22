import { describe, expect, it } from 'vitest';
import { FuelFinderClient, formatSince } from '../../src/fuel/client.js';
import { createLogger } from '../../src/util/logger.js';
import { fakeFuelFinder, rawPrices, rawStation } from './fakeFuelFinder.js';

function setup(pageSize = 2) {
  const ff = fakeFuelFinder({ pageSize });
  const lines: string[] = [];
  const slept: number[] = [];
  let clock = 1_000_000;
  const client = new FuelFinderClient({
    clientId: 'client-id',
    clientSecret: 'secret-value',
    fetch: ff.fetch,
    logger: createLogger({ level: 'debug', sink: (line) => lines.push(line) }),
    now: () => clock,
    batchSize: pageSize,
    sleep: (ms) => {
      slept.push(ms);
      clock += ms;
      return Promise.resolve();
    },
  });
  return { ff, client, lines, slept };
}

describe('FuelFinderClient', () => {
  it('pages until the 404 past the end, spacing requests 2.1 s apart, one token', async () => {
    const t = setup();
    t.ff.state.stations = [1, 2, 3, 4, 5].map((n) => rawStation(n));
    const records = await t.client.fetchAll('stations');
    expect(records).toHaveLength(5);
    const data = t.ff.state.requests.filter((r) => r.path === '/api/v1/pfs');
    expect(data.map((r) => r.query['batch-number'])).toEqual(['1', '2', '3', '4']);
    expect(data.every((r) => r.auth === 'Bearer token-1')).toBe(true);
    expect(t.ff.state.tokensIssued).toBe(1);
    expect(t.slept.every((ms) => ms <= 2_100)).toBe(true);
    expect(t.slept).toHaveLength(4);
  });

  it('asks again when a 404 follows a full page, so a stray one is not the end', async () => {
    const t = setup();
    t.ff.state.stations = [1, 2, 3, 4, 5].map((n) => rawStation(n));
    t.ff.state.strayNotFound = { batch: 2, times: 1 };
    expect(await t.client.fetchAll('stations')).toHaveLength(5);
    // A total that fills its last page ends on two 404s in a row.
    t.ff.state.stations = [1, 2].map((n) => rawStation(n));
    t.ff.state.requests.length = 0;
    expect(await t.client.fetchAll('stations')).toHaveLength(2);
    expect(t.ff.state.requests.map((r) => r.query['batch-number'])).toEqual(['1', '2', '2']);
  });

  it('sends effective-start-timestamp as YYYY-MM-DD HH:MM:SS, and treats 404 on page 1 as nothing changed', async () => {
    const t = setup();
    const records = await t.client.fetchAll('prices', new Date('2026-12-09T10:50:30.123Z'));
    expect(records).toEqual([]);
    expect(t.ff.state.requests.at(-1)?.query['effective-start-timestamp']).toBe(
      '2026-12-09 10:50:30',
    );
    expect(formatSince(new Date('2026-01-02T03:04:05Z'))).toBe('2026-01-02 03:04:05');
  });

  it('gets one new token and retries once on 401', async () => {
    const t = setup();
    t.ff.state.prices = [rawPrices(1, { E10: 130.9 })];
    await t.client.fetchAll('prices');
    t.ff.state.expireTokens = 1;
    const records = await t.client.fetchAll('prices');
    expect(records).toHaveLength(1);
    expect(t.ff.state.tokensIssued).toBe(2);
  });

  it('never retries refused credentials, and never logs the secret or token', async () => {
    const t = setup();
    t.ff.state.tokenStatus = 401;
    await expect(t.client.fetchAll('stations')).rejects.toMatchObject({ kind: 'auth' });
    expect(t.ff.state.requests).toHaveLength(1);
    t.ff.state.tokenStatus = 200;
    await t.client.fetchAll('stations');
    const logs = t.lines.join('\n');
    expect(logs).not.toContain('secret-value');
    expect(logs).not.toContain('token-1');
  });

  it('reports 429 with Retry-After, and 5xx as upstream', async () => {
    const t = setup();
    t.ff.state.dataStatus = 429;
    await expect(t.client.fetchAll('stations')).rejects.toMatchObject({
      kind: 'rate_limited',
      retryAfterMs: 60_000,
    });
    t.ff.state.dataStatus = 503;
    await expect(t.client.fetchAll('stations')).rejects.toMatchObject({ kind: 'upstream' });
  });
});
