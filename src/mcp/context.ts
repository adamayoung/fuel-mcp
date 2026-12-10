import type { CallerClient } from '../audit/audit.js';
import type { FuelSession } from '../auth/session.js';
import type { FuelSource } from '../fuel/store.js';
import type { Postcodes } from '../location/postcodes.js';
import type { HistoryStore } from '../storage/types.js';
import type { Logger } from '../util/logger.js';

export interface Defaults {
  /** Fuel code used when a call names none (DEFAULT_FUEL). */
  readonly fuel: string;
  /** HOME_LOCATION: used when a call gives no location. Personal: never log or echo it. */
  readonly homeLocation?: string;
}

/**
 * Everything a tool handler needs about the current request. A new context (and MCP server) is
 * built for every HTTP request; the fuel data, history store and postcode cache are shared and
 * hold no per-user data.
 */
export interface ToolContext {
  readonly session: FuelSession;
  /** The collector's snapshot, held in memory. */
  readonly fuel: FuelSource;
  /** Price history in Table storage. Undefined when running from a local snapshot file. */
  readonly history?: HistoryStore;
  readonly postcodes: Postcodes;
  readonly defaults: Defaults;
  /** Clock (ms since epoch), injectable for tests. */
  readonly now: () => number;
  /** Request-scoped logger (already tagged with a request id). */
  readonly logger: Logger;
  /** Which OAuth client is calling, for the audit log. */
  readonly client?: CallerClient;
}
