import { readFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import type { Snapshot } from '../fuel/types.js';
import {
  type CollectorStatus,
  type SnapshotRead,
  type SnapshotStore,
  StorageError,
} from './types.js';

/** Reads a snapshot from a local file (gzipped or plain JSON), for local runs. Read-only. */
export class FileSnapshotStore implements SnapshotStore {
  readonly #path: string;
  #loaded = false;

  constructor(path: string) {
    this.#path = path;
  }

  async read(ifNoneMatch?: string): Promise<SnapshotRead | 'not-modified' | undefined> {
    if (this.#loaded && ifNoneMatch !== undefined) return 'not-modified';
    try {
      const raw = await readFile(this.#path);
      const text = raw[0] === 0x1f && raw[1] === 0x8b ? gunzipSync(raw) : raw;
      const snapshot = JSON.parse(text.toString('utf8')) as Snapshot;
      this.#loaded = true;
      return { snapshot, etag: 'file' };
    } catch {
      throw new StorageError('Could not read the snapshot file');
    }
  }

  write(): Promise<void> {
    return Promise.reject(new StorageError('The snapshot file is read-only'));
  }

  readStatus(): Promise<CollectorStatus | undefined> {
    return Promise.resolve(undefined);
  }

  writeStatus(): Promise<void> {
    return Promise.resolve();
  }
}
