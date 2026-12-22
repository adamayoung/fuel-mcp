import { addAbortSignal, type Readable } from 'node:stream';
import { gunzipSync, gzipSync } from 'node:zlib';
import { type TableEntity, TableClient, type TransactionAction } from '@azure/data-tables';
import {
  DefaultAzureCredential,
  ManagedIdentityCredential,
  type TokenCredential,
} from '@azure/identity';
import { BlobServiceClient, type ContainerClient, RestError } from '@azure/storage-blob';
import type { Snapshot } from '../fuel/types.js';
import {
  type CollectorStatus,
  type DailyStatsRow,
  type HistoryStore,
  type PriceChangeRow,
  type SnapshotRead,
  type SnapshotStore,
  StorageError,
} from './types.js';

export interface StorageSettings {
  /** Storage account name, e.g. stmcpshared. Signed in with managed identity, never a key. */
  accountName: string;
  /** Blob container for the snapshot. */
  container: string;
  priceChangesTable: string;
  dailyStatsTable: string;
  /** Client id of the user-assigned managed identity. Unset: DefaultAzureCredential (local dev). */
  managedIdentityClientId?: string;
}

export function storageCredential(settings: StorageSettings): TokenCredential {
  return settings.managedIdentityClientId === undefined
    ? new DefaultAzureCredential()
    : new ManagedIdentityCredential({ clientId: settings.managedIdentityClientId });
}

const SNAPSHOT_BLOB = 'snapshot.json.gz';
const STATUS_BLOB = 'collector-status.json';
/**
 * Longest a blob read may take, retries and body included. The SDK sets no limit of its own, and
 * the server's polls wait for the one in flight, so a stalled read would freeze its prices.
 */
const READ_TIMEOUT_MS = 45_000;

export class BlobSnapshotStore implements SnapshotStore {
  readonly #container: ContainerClient;
  readonly #readTimeoutMs: number;

  constructor(
    settings: StorageSettings,
    credential = storageCredential(settings),
    readTimeoutMs = READ_TIMEOUT_MS,
  ) {
    this.#readTimeoutMs = readTimeoutMs;
    const service = new BlobServiceClient(
      `https://${settings.accountName}.blob.core.windows.net`,
      credential,
    );
    this.#container = service.getContainerClient(settings.container);
  }

  async read(ifNoneMatch?: string): Promise<SnapshotRead | 'not-modified' | undefined> {
    const blob = this.#container.getBlockBlobClient(SNAPSHOT_BLOB);
    const abortSignal = AbortSignal.timeout(this.#readTimeoutMs);
    try {
      const res = await blob.download(0, undefined, {
        abortSignal,
        conditions: ifNoneMatch === undefined ? undefined : { ifNoneMatch },
      });
      const body = await streamToBuffer(res.readableStreamBody, abortSignal);
      const snapshot = JSON.parse(gunzipSync(body).toString('utf8')) as Snapshot;
      if (snapshot.version !== 1) throw new StorageError('Snapshot has an unknown version');
      return { snapshot, etag: res.etag ?? '' };
    } catch (error) {
      if (error instanceof RestError && error.statusCode === 304) return 'not-modified';
      if (error instanceof RestError && error.statusCode === 404) return undefined;
      throw storageError(error, 'read the snapshot');
    }
  }

  async write(snapshot: Snapshot, ifMatch: string | undefined): Promise<void> {
    const blob = this.#container.getBlockBlobClient(SNAPSHOT_BLOB);
    const body = gzipSync(Buffer.from(JSON.stringify(snapshot)));
    try {
      await blob.uploadData(body, {
        blobHTTPHeaders: { blobContentType: 'application/json', blobContentEncoding: 'gzip' },
        conditions: ifMatch === undefined ? { ifNoneMatch: '*' } : { ifMatch },
      });
    } catch (error) {
      throw storageError(error, 'write the snapshot');
    }
  }

  async readStatus(): Promise<CollectorStatus | undefined> {
    const blob = this.#container.getBlockBlobClient(STATUS_BLOB);
    const abortSignal = AbortSignal.timeout(this.#readTimeoutMs);
    try {
      const res = await blob.download(0, undefined, { abortSignal });
      return JSON.parse(
        (await streamToBuffer(res.readableStreamBody, abortSignal)).toString('utf8'),
      ) as CollectorStatus;
    } catch (error) {
      if (error instanceof RestError && error.statusCode === 404) return undefined;
      throw storageError(error, 'read the collector status');
    }
  }

  async writeStatus(status: CollectorStatus): Promise<void> {
    const blob = this.#container.getBlockBlobClient(STATUS_BLOB);
    try {
      await blob.uploadData(Buffer.from(JSON.stringify(status)), {
        blobHTTPHeaders: { blobContentType: 'application/json' },
      });
    } catch (error) {
      throw storageError(error, 'write the collector status');
    }
  }
}

async function streamToBuffer(
  stream: NodeJS.ReadableStream | undefined,
  signal: AbortSignal,
): Promise<Buffer> {
  if (stream === undefined) return Buffer.alloc(0);
  // In Node the SDK's body is a Readable. Destroying it ends the loop below with an error.
  addAbortSignal(signal, stream as Readable);
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  }
  return Buffer.concat(chunks);
}

/** A status code and our words only: Azure's messages can echo request details. */
function storageError(error: unknown, action: string): StorageError {
  if (error instanceof StorageError) return error;
  const status =
    error instanceof RestError ? ` (${error.statusCode ?? error.code ?? 'error'})` : '';
  return new StorageError(`Could not ${action}${status}`);
}

/** Table transactions take at most 100 actions, all in one partition. */
const BATCH = 100;
const PARALLEL = 16;

interface ChangeEntity extends TableEntity {
  p: number;
  prev?: number;
  u?: string;
  e?: string;
}

interface StatsEntity extends TableEntity {
  n: number;
  min: number;
  p25: number;
  median: number;
  max: number;
}

/**
 * Table Storage refuses keys with / \\ # ? or control characters, and one refused row fails its
 * whole transaction. The collector builds safe keys; this is the last guard, so one odd upstream
 * value is dropped rather than stalling every run.
 */
function keysAllowed(entity: TableEntity): boolean {
  // eslint-disable-next-line no-control-regex -- control characters are exactly what we reject
  const bad = /[/\\#?\u0000-\u001f\u007f-\u009f]/;
  return !bad.test(entity.partitionKey) && !bad.test(entity.rowKey) && entity.rowKey.length <= 512;
}

export class TableHistoryStore implements HistoryStore {
  readonly #changes: TableClient;
  readonly #stats: TableClient;

  constructor(settings: StorageSettings, credential = storageCredential(settings)) {
    const url = `https://${settings.accountName}.table.core.windows.net`;
    this.#changes = new TableClient(url, settings.priceChangesTable, credential);
    this.#stats = new TableClient(url, settings.dailyStatsTable, credential);
  }

  async writeChanges(rows: readonly PriceChangeRow[]): Promise<void> {
    const entities = rows.map((row): ChangeEntity => {
      const entity: ChangeEntity = {
        partitionKey: row.stationId,
        rowKey: `${row.fuel}|${row.at}`,
        p: row.ppl,
      };
      if (row.previousPpl !== undefined) entity.prev = row.previousPpl;
      if (row.updatedAt !== undefined) entity.u = row.updatedAt;
      if (row.effectiveAt !== undefined) entity.e = row.effectiveAt;
      return entity;
    });
    await upsertAll(this.#changes, entities.filter(keysAllowed), 'write price changes');
  }

  async writeDailyStats(rows: readonly DailyStatsRow[]): Promise<void> {
    const entities = rows.map((row): StatsEntity => ({
      partitionKey: row.area,
      rowKey: `${row.fuel}|${row.day}`,
      n: row.stations,
      min: row.minPpl,
      p25: row.p25Ppl,
      median: row.medianPpl,
      max: row.maxPpl,
    }));
    await upsertAll(this.#stats, entities.filter(keysAllowed), 'write daily stats');
  }

  async stationChanges(stationId: string, fuel: string, since: string): Promise<PriceChangeRow[]> {
    const rows: PriceChangeRow[] = [];
    try {
      const filter = rangeFilter(stationId, `${fuel}|${since}`, `${fuel}|~`);
      for await (const e of this.#changes.listEntities<ChangeEntity>({
        queryOptions: { filter },
      })) {
        const at = e.rowKey?.slice(fuel.length + 1) ?? '';
        const row: PriceChangeRow = { stationId, fuel, at, ppl: e.p };
        if (typeof e.prev === 'number') row.previousPpl = e.prev;
        if (typeof e.u === 'string') row.updatedAt = e.u;
        if (typeof e.e === 'string') row.effectiveAt = e.e;
        rows.push(row);
        if (rows.length >= 5_000) break;
      }
    } catch (error) {
      throw storageError(error, 'read price history');
    }
    return rows;
  }

  async dailyStats(area: string, fuel: string, sinceDay: string): Promise<DailyStatsRow[]> {
    const rows: DailyStatsRow[] = [];
    try {
      const filter = rangeFilter(area, `${fuel}|${sinceDay}`, `${fuel}|~`);
      for await (const e of this.#stats.listEntities<StatsEntity>({ queryOptions: { filter } })) {
        rows.push({
          area,
          fuel,
          day: e.rowKey?.slice(fuel.length + 1) ?? '',
          stations: e.n,
          minPpl: e.min,
          p25Ppl: e.p25,
          medianPpl: e.median,
          maxPpl: e.max,
        });
        if (rows.length >= 1_000) break;
      }
    } catch (error) {
      throw storageError(error, 'read daily stats');
    }
    return rows;
  }
}

/** PartitionKey eq pk and lo <= RowKey < hi. Values are ours (validated ids and codes), quoted. */
function rangeFilter(pk: string, lo: string, hi: string): string {
  const q = (value: string) => `'${value.replaceAll("'", "''")}'`;
  return `PartitionKey eq ${q(pk)} and RowKey ge ${q(lo)} and RowKey lt ${q(hi)}`;
}

async function upsertAll(table: TableClient, entities: TableEntity[], action: string) {
  const byPartition = new Map<string, TableEntity[]>();
  for (const entity of entities) {
    const list = byPartition.get(entity.partitionKey) ?? [];
    list.push(entity);
    byPartition.set(entity.partitionKey, list);
  }
  const batches: TransactionAction[][] = [];
  for (const list of byPartition.values()) {
    for (let i = 0; i < list.length; i += BATCH) {
      batches.push(list.slice(i, i + BATCH).map((entity) => ['upsert', entity, 'Replace']));
    }
  }
  try {
    // The first run writes a baseline row for every price: ~8,500 partitions, so in parallel.
    await inParallel(batches, PARALLEL, (actions) => table.submitTransaction(actions));
  } catch (error) {
    throw storageError(error, action);
  }
}

async function inParallel<T>(items: T[], limit: number, run: (item: T) => Promise<unknown>) {
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const item = items[next++];
      if (item !== undefined) await run(item);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}
