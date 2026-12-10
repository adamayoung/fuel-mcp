import type { Snapshot } from '../fuel/types.js';

/** What the collector reports about its last run, success or not. */
export interface CollectorStatus {
  at: string;
  ok: boolean;
  /** FuelFinderError kind, 'storage' or 'internal' when not ok. Never upstream text. */
  error?: string;
  mode?: 'full' | 'incremental';
  requests?: number;
  stationRecords?: number;
  priceRecords?: number;
  rejectedPrices?: number;
  changes?: number;
  ms?: number;
}

export interface SnapshotRead {
  snapshot: Snapshot;
  etag: string;
}

/**
 * The dataset in Blob storage: one gzipped JSON snapshot written by the collector, plus a small
 * status blob. `read(etag)` answers 'not-modified' when the blob still has that ETag.
 */
export interface SnapshotStore {
  read(ifNoneMatch?: string): Promise<SnapshotRead | 'not-modified' | undefined>;
  /** Write, only if the blob still has `ifMatch` (or doesn't exist yet when undefined). */
  write(snapshot: Snapshot, ifMatch: string | undefined): Promise<void>;
  readStatus(): Promise<CollectorStatus | undefined>;
  writeStatus(status: CollectorStatus): Promise<void>;
}

/** One price change: PriceChanges table, partition = station id. */
export interface PriceChangeRow {
  stationId: string;
  fuel: string;
  /**
   * When the new price took effect, as a normalised UTC instant (toISOString), from Fuel Finder's
   * effective time, else its updated time, else the previous snapshot's time.
   */
  at: string;
  ppl: number;
  previousPpl?: number;
  /** price_last_updated, verbatim. */
  updatedAt?: string;
  /** price_change_effective_timestamp, verbatim. */
  effectiveAt?: string;
}

/** One day's prices across an area for one fuel: DailyStats table, partition = area. */
export interface DailyStatsRow {
  /** 'UK' or a postcode area such as 'TT'. */
  area: string;
  fuel: string;
  /** yyyy-MM-dd, UK calendar day. */
  day: string;
  stations: number;
  minPpl: number;
  p25Ppl: number;
  medianPpl: number;
  maxPpl: number;
}

export interface HistoryStore {
  writeChanges(rows: readonly PriceChangeRow[]): Promise<void>;
  writeDailyStats(rows: readonly DailyStatsRow[]): Promise<void>;
  /** Changes for one station and fuel at or after `since` (ISO), oldest first. */
  stationChanges(stationId: string, fuel: string, since: string): Promise<PriceChangeRow[]>;
  /** Daily stats for an area and fuel from `sinceDay` (yyyy-MM-dd), oldest first. */
  dailyStats(area: string, fuel: string, sinceDay: string): Promise<DailyStatsRow[]>;
}

/** Storage failures the tools and collector report as 'storage', without Azure's text. */
export class StorageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StorageError';
  }
}
