import type { CollectorStatus, SnapshotStore } from '../storage/types.js';
import type { Logger } from '../util/logger.js';
import type { Snapshot, Station, StationPrices } from './types.js';

/** How often the server checks Blob storage for a new snapshot (the collector runs every 5). */
export const POLL_MS = 60_000;
/** Data older than this is flagged stale: the collector has missed several runs. */
export const STALE_AFTER_MS = 20 * 60_000;

/** Thrown by tools while no snapshot has loaded yet. */
export class FuelDataError extends Error {
  constructor(readonly kind: 'warming' | 'unavailable') {
    super(
      kind === 'warming' ? 'Fuel price data is still loading' : 'Fuel price data is unavailable',
    );
    this.name = 'FuelDataError';
  }
}

export interface FuelData {
  readonly snapshot: Snapshot;
  /** Open stations with coordinates (permanently closed ones are left out). */
  readonly stations: readonly Station[];
  pricesFor(stationId: string): StationPrices;
}

export interface StoreStatus {
  loaded: boolean;
  generatedAt?: string;
  lastFullAt?: string;
  loadedAt?: string;
  lastCheckAt?: string;
  lastError?: string;
  collector?: CollectorStatus;
}

export interface FuelSource {
  /** The current data, or throws FuelDataError while there is none. */
  data(): FuelData;
  status(): StoreStatus;
}

/**
 * The MCP server's copy of the collector's snapshot, held in memory and refreshed by polling Blob
 * storage with an ETag (a 304 costs almost nothing). Tool calls only ever read memory. If a
 * refresh fails, the last good data keeps being served.
 */
export class FuelStore implements FuelSource {
  readonly #snapshots: SnapshotStore;
  readonly #logger: Logger;
  readonly #now: () => number;
  #data: FuelData | undefined;
  #etag: string | undefined;
  #status: StoreStatus = { loaded: false };
  #timer: NodeJS.Timeout | undefined;
  #refreshing: Promise<void> | undefined;

  constructor(options: { snapshots: SnapshotStore; logger: Logger; now?: () => number }) {
    this.#snapshots = options.snapshots;
    this.#logger = options.logger;
    this.#now = options.now ?? Date.now;
  }

  /** Load now and then every `intervalMs`. The timer doesn't keep the process alive. */
  start(intervalMs = POLL_MS): void {
    void this.refresh();
    this.#timer = setInterval(() => void this.refresh(), intervalMs);
    this.#timer.unref();
  }

  stop(): void {
    if (this.#timer !== undefined) clearInterval(this.#timer);
  }

  refresh(): Promise<void> {
    this.#refreshing ??= this.#refresh().finally(() => {
      this.#refreshing = undefined;
    });
    return this.#refreshing;
  }

  async #refresh(): Promise<void> {
    const checkedAt = new Date(this.#now()).toISOString();
    try {
      const read = await this.#snapshots.read(this.#etag);
      if (read !== 'not-modified' && read !== undefined) {
        this.#data = index(read.snapshot);
        this.#etag = read.etag;
        this.#status.loadedAt = checkedAt;
        this.#status.generatedAt = read.snapshot.generatedAt;
        this.#status.lastFullAt = read.snapshot.lastFullAt;
        this.#logger.info('snapshot loaded', {
          generatedAt: read.snapshot.generatedAt,
          stations: this.#data.stations.length,
        });
      }
      this.#status.collector = await this.#snapshots.readStatus();
      this.#status.lastError = undefined;
    } catch (error) {
      this.#status.lastError = 'storage';
      this.#logger.warn('snapshot refresh failed', {
        error: error instanceof Error ? error.message : 'unknown',
      });
    }
    this.#status.loaded = this.#data !== undefined;
    this.#status.lastCheckAt = checkedAt;
  }

  data(): FuelData {
    if (this.#data === undefined) {
      throw new FuelDataError(this.#status.lastError === undefined ? 'warming' : 'unavailable');
    }
    return this.#data;
  }

  status(): StoreStatus {
    return { ...this.#status };
  }
}

/** Build the read-side view of a snapshot. */
export function index(snapshot: Snapshot): FuelData {
  const stations = Object.values(snapshot.stations).filter(
    (s) => s.permanentlyClosed !== true && s.lat !== undefined && s.lon !== undefined,
  );
  return {
    snapshot,
    stations,
    pricesFor: (id) => snapshot.prices[id] ?? {},
  };
}

/** A fixed source, for tests and local runs from a file. */
export class StaticFuelSource implements FuelSource {
  readonly #data: FuelData | undefined;
  readonly #status: StoreStatus;

  constructor(snapshot: Snapshot | undefined, status: Partial<StoreStatus> = {}) {
    this.#data = snapshot === undefined ? undefined : index(snapshot);
    this.#status = {
      loaded: snapshot !== undefined,
      generatedAt: snapshot?.generatedAt,
      lastFullAt: snapshot?.lastFullAt,
      loadedAt: snapshot?.generatedAt,
      ...status,
    };
  }

  data(): FuelData {
    if (this.#data === undefined) throw new FuelDataError('warming');
    return this.#data;
  }

  status(): StoreStatus {
    return { ...this.#status };
  }
}
