import { describe, expect, it } from 'vitest';
import { FuelStore } from '../../src/fuel/store.js';
import { createLogger } from '../../src/util/logger.js';
import { makeSnapshot } from '../fixtures.js';
import { MemorySnapshots } from '../memoryStores.js';

describe('FuelStore', () => {
  it('warms up, loads, skips unchanged snapshots and keeps serving through storage failures', async () => {
    const snapshots = new MemorySnapshots();
    const store = new FuelStore({ snapshots, logger: createLogger({ level: 'silent' }) });
    await store.refresh();
    expect(() => store.data()).toThrow(/loading/);

    snapshots.snapshot = makeSnapshot();
    await store.refresh();
    expect(store.data().stations).toHaveLength(4);
    const first = store.data();
    await store.refresh();
    expect(store.data()).toBe(first);

    snapshots.read = () => Promise.reject(new Error('down'));
    await store.refresh();
    expect(store.data()).toBe(first);
    expect(store.status()).toMatchObject({ loaded: true, lastError: 'storage' });
  });
});
