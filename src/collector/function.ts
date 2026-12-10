// Azure Functions entry point for the collector, bundled by collector/build.mjs. Runs every
// 5 minutes on the timer; the Functions host makes timer runs a singleton, so only one runs
// at a time even if the app ever scales out.
import { app, type InvocationContext } from '@azure/functions';
import { z } from 'zod';
import { FuelFinderClient } from '../fuel/client.js';
import { BlobSnapshotStore, TableHistoryStore } from '../storage/azure.js';
import {
  cleanEnv,
  formatIssues,
  StorageEnv,
  storageSettings,
  unresolvedKeyVault,
} from '../storage/config.js';
import { createLogger } from '../util/logger.js';
import { collect } from './collect.js';

const CollectorEnv = StorageEnv.extend({
  FUEL_FINDER_CLIENT_ID: z.string().trim().min(1),
  FUEL_FINDER_CLIENT_SECRET: z.string().trim().min(1),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error', 'silent']).default('info'),
});

function setup() {
  const parsed = CollectorEnv.safeParse(cleanEnv(process.env));
  if (!parsed.success) throw new Error(`Invalid configuration: ${formatIssues(parsed.error)}`);
  const e = parsed.data;
  unresolvedKeyVault('FUEL_FINDER_CLIENT_ID', e.FUEL_FINDER_CLIENT_ID);
  unresolvedKeyVault('FUEL_FINDER_CLIENT_SECRET', e.FUEL_FINDER_CLIENT_SECRET);
  const logger = createLogger({ level: e.LOG_LEVEL }).child({ component: 'collector' });
  const settings = storageSettings(e);
  return {
    logger,
    // One client for the life of the worker, so its token is reused across runs.
    client: new FuelFinderClient({
      clientId: e.FUEL_FINDER_CLIENT_ID,
      clientSecret: e.FUEL_FINDER_CLIENT_SECRET,
      logger,
    }),
    snapshots: new BlobSnapshotStore(settings),
    history: new TableHistoryStore(settings),
  };
}

let deps: ReturnType<typeof setup> | undefined;

async function reportConfigError() {
  const parsed = StorageEnv.safeParse(cleanEnv(process.env));
  if (!parsed.success) return;
  try {
    await new BlobSnapshotStore(storageSettings(parsed.data)).writeStatus({
      at: new Date().toISOString(),
      ok: false,
      error: 'config',
    });
  } catch {
    // Storage unreachable too: the failed invocation and the stale-data alert still show it.
  }
}

app.timer('collect', {
  schedule: '0 */5 * * * *',
  runOnStartup: false,
  useMonitor: true,
  handler: async (_timer: unknown, context: InvocationContext) => {
    try {
      deps ??= setup();
    } catch (error) {
      // Missing or unresolved credentials: say so in the status blob, so get_data_status shows
      // error "config" rather than the tools waiting for data forever.
      await reportConfigError();
      throw error;
    }
    const status = await collect(deps);
    context.log(JSON.stringify({ msg: 'collector run', ...status }));
    // Fail the invocation so it shows as failed in the portal; state is already safe. The alert
    // comes from /healthz/data going stale.
    if (!status.ok) throw new Error(`Collector run failed: ${status.error ?? 'unknown'}`);
  },
});
