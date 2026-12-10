import type { Snapshot } from '../src/fuel/types.js';
import type {
  CollectorStatus,
  DailyStatsRow,
  HistoryStore,
  PriceChangeRow,
  SnapshotRead,
  SnapshotStore,
} from '../src/storage/types.js';

/** In-memory Blob snapshot store with ETags, like the real one. */
export class MemorySnapshots implements SnapshotStore {
  snapshot: Snapshot | undefined;
  etag = 0;
  status: CollectorStatus | undefined;
  writes = 0;
  failWrite = false;

  read(ifNoneMatch?: string): Promise<SnapshotRead | 'not-modified' | undefined> {
    if (this.snapshot === undefined) return Promise.resolve(undefined);
    if (ifNoneMatch === String(this.etag)) return Promise.resolve('not-modified');
    return Promise.resolve({ snapshot: structuredClone(this.snapshot), etag: String(this.etag) });
  }

  write(snapshot: Snapshot, ifMatch: string | undefined): Promise<void> {
    if (this.failWrite) return Promise.reject(new Error('boom'));
    const expected = this.snapshot === undefined ? undefined : String(this.etag);
    if (ifMatch !== expected) return Promise.reject(new Error('precondition failed'));
    this.snapshot = structuredClone(snapshot);
    this.etag++;
    this.writes++;
    return Promise.resolve();
  }

  readStatus(): Promise<CollectorStatus | undefined> {
    return Promise.resolve(this.status);
  }

  writeStatus(status: CollectorStatus): Promise<void> {
    this.status = status;
    return Promise.resolve();
  }
}

/** In-memory Table store keyed like the real one (upserts replace). */
export class MemoryHistory implements HistoryStore {
  readonly changes = new Map<string, PriceChangeRow>();
  readonly stats = new Map<string, DailyStatsRow>();

  writeChanges(rows: readonly PriceChangeRow[]): Promise<void> {
    for (const row of rows) this.changes.set(`${row.stationId}/${row.fuel}|${row.at}`, row);
    return Promise.resolve();
  }

  writeDailyStats(rows: readonly DailyStatsRow[]): Promise<void> {
    for (const row of rows) this.stats.set(`${row.area}/${row.fuel}|${row.day}`, row);
    return Promise.resolve();
  }

  stationChanges(stationId: string, fuel: string, since: string): Promise<PriceChangeRow[]> {
    return Promise.resolve(
      [...this.changes.values()]
        .filter((r) => r.stationId === stationId && r.fuel === fuel && r.at >= since)
        .sort((a, b) => a.at.localeCompare(b.at)),
    );
  }

  dailyStats(area: string, fuel: string, sinceDay: string): Promise<DailyStatsRow[]> {
    return Promise.resolve(
      [...this.stats.values()]
        .filter((r) => r.area === area && r.fuel === fuel && r.day >= sinceDay)
        .sort((a, b) => a.day.localeCompare(b.day)),
    );
  }
}
