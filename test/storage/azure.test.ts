import { PassThrough } from 'node:stream';
import { BlockBlobClient } from '@azure/storage-blob';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BlobSnapshotStore } from '../../src/storage/azure.js';
import { StorageError } from '../../src/storage/types.js';

const settings = {
  accountName: 'stexample',
  container: 'fuel',
  priceChangesTable: 'changes',
  dailyStatsTable: 'stats',
};
const credential = { getToken: () => Promise.resolve(null) };

afterEach(() => {
  vi.restoreAllMocks();
});

describe('BlobSnapshotStore', () => {
  it.each(['read', 'readStatus'] as const)(
    '%s gives up on a download whose body stalls, so the next poll can try again',
    async (method) => {
      const body = new PassThrough();
      body.write('partial');
      vi.spyOn(BlockBlobClient.prototype, 'download').mockResolvedValue({
        readableStreamBody: body,
      } as never);
      const store = new BlobSnapshotStore(settings, credential, 20);
      await expect(store[method]()).rejects.toBeInstanceOf(StorageError);
      expect(body.destroyed).toBe(true);
    },
  );
});
