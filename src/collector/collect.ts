import { type FuelFinderClient, FuelFinderError } from '../fuel/client.js';
import { postcodeArea } from '../fuel/geo.js';
import { diffPrices, mergePrices, toStation } from '../fuel/merge.js';
import { summarise } from '../fuel/stats.js';
import { londonParts, parseInstant, previousDay } from '../fuel/time.js';
import type { Snapshot, StationPrices } from '../fuel/types.js';
import { nodeIdOf, parseEach, RawStation, RawStationPrices } from '../fuel/upstream.js';
import {
  type CollectorStatus,
  type DailyStatsRow,
  type HistoryStore,
  type PriceChangeRow,
  type SnapshotStore,
  StorageError,
} from '../storage/types.js';
import type { Logger } from '../util/logger.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/**
 * Incremental pulls start this far before the last pull. Fuel Finder doesn't say whether
 * effective-start-timestamp is UTC or UK time, so the overlap covers BST; replays are harmless.
 */
export const OVERLAP_MS = 65 * MINUTE;
/** Incremental pulls never report removed stations, so resync everything daily. */
export const FULL_EVERY_MS = 24 * HOUR;
export const STATIONS_EVERY_MS = HOUR;
/** A full load that lost more than this share of the last one is treated as cut short. */
export const MAX_SHRINK = 0.1;
/** A shrunken full load is refused for this long, then believed: by then it isn't a blip. */
export const SHRINK_GRACE_MS = 6 * HOUR;

export interface CollectorDeps {
  client: FuelFinderClient;
  snapshots: SnapshotStore;
  history: HistoryStore;
  logger: Logger;
  now?: () => number;
}

/**
 * One collector run (every 5 minutes): pull what changed from Fuel Finder, write a history row
 * for every price that differs from the last one we held, then save the new snapshot for the MCP
 * server. History is written before the snapshot, so a failed snapshot write means the next run
 * diffs against the old one and upserts the same rows again (same keys, no duplicates).
 */
export async function collect(deps: CollectorDeps): Promise<CollectorStatus> {
  const now = deps.now ?? Date.now;
  const started = now();
  const startIso = new Date(started).toISOString();
  const { client, snapshots, history, logger } = deps;
  const requestsBefore = client.requests;

  try {
    const held = await snapshots.read();
    const previous = held === undefined || held === 'not-modified' ? undefined : held.snapshot;
    const full =
      previous === undefined || started - Date.parse(previous.lastFullAt) >= FULL_EVERY_MS;

    let next: Snapshot;
    let stationRecords = 0;
    let priceRecords = 0;
    let rejectedPrices = 0;

    /** Per station seen in a price load: the fuels to keep from before, or 'all'. */
    const keep = new Map<string, Set<string> | 'all'>();
    let unknownStationRecords = 0;
    const applyPrices = (target: Snapshot['prices'], raw: unknown[]) => {
      const parsed = parseEach(RawStationPrices, raw);
      rejectedPrices += parsed.rejected;
      unknownStationRecords += parsed.rejected;
      for (const record of parsed.records) {
        const result = mergePrices(target, record);
        priceRecords += result.applied;
        rejectedPrices += result.rejected;
        const id = record.node_id.toLowerCase();
        const kept = keep.get(id) ?? new Set<string>();
        if (kept === 'all' || result.unknownRejected > 0) keep.set(id, 'all');
        else {
          for (const fuel of result.rejectedFuels) kept.add(fuel);
          keep.set(id, kept);
        }
      }
    };
    const applyStations = (target: Snapshot['stations'], raw: unknown[]) => {
      const parsed = parseEach(RawStation, raw);
      for (const record of parsed.records) {
        const station = toStation(record);
        target[station.id] = station;
      }
      stationRecords += parsed.records.length;
      if (parsed.rejected > 0) logger.warn('stations rejected', { count: parsed.rejected });
      return parsed.rejectedItems.map(nodeIdOf);
    };

    if (full) {
      const stations: Snapshot['stations'] = {};
      const refuseShrunk = (what: string, got: number, before: object | undefined) => {
        const had = Object.keys(before ?? {}).length;
        if (previous === undefined || got >= had * (1 - MAX_SHRINK)) return;
        const overdue = started - Date.parse(previous.lastFullAt) - FULL_EVERY_MS;
        logger.warn('full load shrank', { what, had, got });
        if (overdue < SHRINK_GRACE_MS) {
          throw new FuelFinderError('upstream', `Fuel Finder returned too few ${what}`);
        }
      };
      const rawStations = await client.fetchAll('stations');
      const rejectedIds = applyStations(stations, rawStations);
      if (stationRecords === 0) {
        // An empty country is a broken answer, not a fact; keep serving the last snapshot.
        throw new FuelFinderError('upstream', 'Fuel Finder returned no stations');
      }
      refuseShrunk('stations', rawStations.length, previous?.stations);
      // A forecourt whose record couldn't be read keeps its last good one. If even the id was
      // unreadable it could be any forecourt missing from this load, so keep them all.
      const lostIds = rejectedIds.includes(undefined)
        ? Object.keys(previous?.stations ?? {})
        : rejectedIds.filter((id) => id !== undefined);
      for (const id of lostIds) {
        const last = previous?.stations[id];
        if (last !== undefined) stations[id] ??= last;
      }
      // A full price load replaces every price, so a fuel a forecourt stops reporting goes. Only
      // a bad record keeps the last good price: for its fuel, or for the whole station when the
      // fuel couldn't be read. A station with no record at all keeps its prices only if some
      // station records were unreadable this time (it may have been one of them).
      const prices: Snapshot['prices'] = {};
      const rawPrices = await client.fetchAll('prices');
      applyPrices(prices, rawPrices);
      if (priceRecords === 0) {
        // No prices at all is a broken answer too; carrying the old ones forward would hide it.
        throw new FuelFinderError('upstream', 'Fuel Finder returned no prices');
      }
      refuseShrunk('prices', rawPrices.length, previous?.prices);
      for (const [id, fuels] of Object.entries(previous?.prices ?? {})) {
        if (stations[id] === undefined) continue;
        const kept = keep.get(id) ?? (unknownStationRecords > 0 ? 'all' : undefined);
        if (kept === undefined) continue;
        const carried = Object.fromEntries(
          Object.entries(fuels).filter(([fuel]) => kept === 'all' || kept.has(fuel)),
        );
        if (Object.keys(carried).length > 0) prices[id] = { ...carried, ...prices[id] };
      }
      next = {
        version: 1,
        generatedAt: startIso,
        lastFullAt: startIso,
        stationsCursor: startIso,
        pricesCursor: startIso,
        lastStatsDay: previous?.lastStatsDay,
        stations,
        prices,
      };
    } else {
      next = {
        ...previous,
        generatedAt: startIso,
        stations: { ...previous.stations },
        prices: clonePrices(previous.prices),
      };
      if (started - Date.parse(previous.stationsCursor) >= STATIONS_EVERY_MS) {
        const since = new Date(Date.parse(previous.stationsCursor) - OVERLAP_MS);
        applyStations(next.stations, await client.fetchAll('stations', since));
        next.stationsCursor = startIso;
      }
      const since = new Date(Date.parse(previous.pricesCursor) - OVERLAP_MS);
      applyPrices(next.prices, await client.fetchAll('prices', since));
      next.pricesCursor = startIso;
    }

    const changes = diffPrices(previous?.prices, next.prices).map((change): PriceChangeRow => ({
      stationId: change.stationId,
      fuel: change.fuel,
      // The key's time is a normalised instant, so odd upstream text can't break the table key,
      // and a price with no readable time gets just after the previous snapshot's time (it changed
      // since then): a replay after a failed snapshot write then lands on the same key.
      at: new Date(
        parseInstant(change.price.effectiveAt) ??
          parseInstant(change.price.updatedAt) ??
          (previous === undefined ? started : Date.parse(previous.generatedAt) + 1),
      ).toISOString(),
      ppl: change.price.ppl,
      ...(change.previousPpl === undefined ? {} : { previousPpl: change.previousPpl }),
      ...(change.price.updatedAt === undefined ? {} : { updatedAt: change.price.updatedAt }),
      ...(change.price.effectiveAt === undefined ? {} : { effectiveAt: change.price.effectiveAt }),
    }));
    if (changes.length > 0) await history.writeChanges(changes);

    // Once per UK day: yesterday's closing prices, by postcode area and for the whole UK.
    const today = londonParts(started).day;
    const yesterday = previousDay(today);
    if (next.lastStatsDay === undefined || next.lastStatsDay < yesterday) {
      const rows = dailyStats(next, yesterday);
      if (rows.length > 0) await history.writeDailyStats(rows);
      next.lastStatsDay = yesterday;
    }

    await snapshots.write(
      next,
      held === undefined || held === 'not-modified' ? undefined : held.etag,
    );

    const status: CollectorStatus = {
      at: startIso,
      ok: true,
      mode: full ? 'full' : 'incremental',
      requests: client.requests - requestsBefore,
      stationRecords,
      priceRecords,
      rejectedPrices,
      changes: changes.length,
      ms: now() - started,
    };
    logger.info('collector run', { ...status });
    await writeStatus(snapshots, status, logger);
    return status;
  } catch (error) {
    const kind =
      error instanceof FuelFinderError
        ? error.kind
        : error instanceof StorageError
          ? 'storage'
          : 'internal';
    logger.error('collector run failed', {
      kind,
      message:
        error instanceof FuelFinderError || error instanceof StorageError
          ? error.message
          : undefined,
      error: kind === 'internal' ? error : undefined,
    });
    const status: CollectorStatus = {
      at: startIso,
      ok: false,
      error: kind,
      requests: client.requests - requestsBefore,
      ms: now() - started,
    };
    await writeStatus(snapshots, status, logger);
    return status;
  }
}

async function writeStatus(snapshots: SnapshotStore, status: CollectorStatus, logger: Logger) {
  try {
    await snapshots.writeStatus(status);
  } catch {
    logger.warn('could not write collector status');
  }
}

function clonePrices(prices: Snapshot['prices']): Snapshot['prices'] {
  const copy: Snapshot['prices'] = {};
  for (const [id, fuels] of Object.entries(prices)) {
    const inner: StationPrices = {};
    for (const [fuel, price] of Object.entries(fuels)) inner[fuel] = { ...price };
    copy[id] = inner;
  }
  return copy;
}

/** Per fuel: min, quartile, median and max across open stations, for the UK and each area. */
export function dailyStats(snapshot: Snapshot, day: string): DailyStatsRow[] {
  const groups = new Map<string, number[]>();
  const add = (area: string, fuel: string, ppl: number) => {
    const key = `${area}|${fuel}`;
    const list = groups.get(key) ?? [];
    list.push(ppl);
    groups.set(key, list);
  };
  for (const [id, fuels] of Object.entries(snapshot.prices)) {
    const station = snapshot.stations[id];
    if (station === undefined) continue;
    if (station.permanentlyClosed === true || station.temporarilyClosed === true) continue;
    const area = postcodeArea(station.address.postcode);
    for (const [fuel, price] of Object.entries(fuels)) {
      add('UK', fuel, price.ppl);
      if (area !== undefined) add(area, fuel, price.ppl);
    }
  }
  const rows: DailyStatsRow[] = [];
  for (const [key, values] of groups) {
    const [area = '', fuel = ''] = key.split('|');
    const summary = summarise(values);
    if (summary !== undefined) rows.push({ area, fuel, day, ...summary });
  }
  return rows;
}
