import { z } from 'zod';
import type { Logger } from '../util/logger.js';

export const FUEL_FINDER_URL = 'https://www.fuel-finder.service.gov.uk/';

/** Fuel Finder's live limit is 30 requests a minute and one in flight; 2.1 s apart stays under. */
export const REQUEST_SPACING_MS = 2_100;
const TIMEOUT_MS = 30_000;
/** Records in a full batch; only the last one is shorter. */
const BATCH_SIZE = 500;
/** A batch holds up to 500 records and there are about 8,500 forecourts; this is a runaway stop. */
const MAX_BATCHES = 100;
/** Renew the token this long before Fuel Finder says it expires. */
const TOKEN_MARGIN_MS = 60_000;

export type Resource = 'stations' | 'prices';

const PATHS: Record<Resource, string> = {
  stations: 'api/v1/pfs',
  prices: 'api/v1/pfs/fuel-prices',
};

/**
 * Why a Fuel Finder call failed. `auth`: the client id or secret was refused (never retried:
 * failed token requests are reportedly locked out for 5 minutes). `rate_limited`: 429.
 * `upstream`: unreachable, 5xx or an answer we can't read. Messages are ours, never Fuel Finder's.
 */
export class FuelFinderError extends Error {
  constructor(
    readonly kind: 'auth' | 'rate_limited' | 'upstream',
    message: string,
    readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = 'FuelFinderError';
  }
}

const TokenAnswer = z.object({
  access_token: z.string().min(1),
  expires_in: z.coerce.number().int().positive().optional(),
});
// Documented as wrapped in {success, data, message}; accept it bare too.
const TokenEnvelope = z.union([z.object({ data: TokenAnswer }), TokenAnswer]);

export interface FuelFinderClientOptions {
  clientId: string;
  /** Secret: never logged, never in a message. */
  clientSecret: string;
  fetch?: typeof fetch;
  logger: Logger;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  spacingMs?: number;
  /** Records in a full batch, for tests. */
  batchSize?: number;
}

/**
 * Fuel Finder's Information Recipient API: client-credentials token, then paged GETs of every
 * station or price record, optionally only those changed since a time. Requests are serial and
 * spaced, so the whole client stays inside the 30-a-minute, one-in-flight limit.
 */
export class FuelFinderClient {
  readonly #clientId: string;
  readonly #secret: string;
  readonly #fetch: typeof fetch;
  readonly #logger: Logger;
  readonly #now: () => number;
  readonly #sleep: (ms: number) => Promise<void>;
  readonly #spacingMs: number;
  readonly #batchSize: number;
  #token: { value: string; expiresAt: number } | undefined;
  #lastRequestAt = Number.NEGATIVE_INFINITY;
  /** Requests sent, for the run summary. */
  requests = 0;

  constructor(options: FuelFinderClientOptions) {
    this.#clientId = options.clientId;
    this.#secret = options.clientSecret;
    this.#fetch = options.fetch ?? globalThis.fetch;
    this.#logger = options.logger;
    this.#now = options.now ?? Date.now;
    this.#sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.#spacingMs = options.spacingMs ?? REQUEST_SPACING_MS;
    this.#batchSize = options.batchSize ?? BATCH_SIZE;
  }

  /**
   * Every record of `resource`, page by page, or only those changed since `since`. Stops at the
   * first empty page or 404 (Fuel Finder's "past the end", and "nothing changed" on page 1).
   * After a full page the end is asked for twice: a stray 404 part-way through would otherwise
   * pass for the end and silently lose the rest of the country.
   */
  async fetchAll(resource: Resource, since?: Date): Promise<unknown[]> {
    const records: unknown[] = [];
    let lastPageFull = false;
    for (let batch = 1; batch <= MAX_BATCHES; batch++) {
      const url = new URL(PATHS[resource], FUEL_FINDER_URL);
      url.searchParams.set('batch-number', String(batch));
      if (since !== undefined)
        url.searchParams.set('effective-start-timestamp', formatSince(since));
      let page = await this.#get(url);
      if (lastPageFull && (page === undefined || page.length === 0)) page = await this.#get(url);
      if (page === undefined || page.length === 0) return records;
      records.push(...page);
      lastPageFull = page.length >= this.#batchSize;
    }
    this.#logger.warn('fuel finder paging stopped at the batch limit', { resource });
    return records;
  }

  async #get(url: URL): Promise<unknown[] | undefined> {
    for (let attempt = 1; ; attempt++) {
      const token = await this.#accessToken();
      const res = await this.#send(url, {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      });
      if (res.status === 404) return undefined;
      // The docs show 403 for a bad or expired token; clients see 401. One new token, one retry.
      if ((res.status === 401 || res.status === 403) && attempt === 1) {
        this.#token = undefined;
        continue;
      }
      this.#throwFor(res, 'data');
      let body: unknown;
      try {
        body = await res.json();
      } catch {
        throw new FuelFinderError('upstream', 'Fuel Finder sent an answer we could not read');
      }
      // Older answers wrapped the array in {success, data}.
      if (typeof body === 'object' && body !== null && !Array.isArray(body) && 'data' in body) {
        body = body.data;
      }
      if (!Array.isArray(body)) {
        throw new FuelFinderError('upstream', 'Fuel Finder sent an answer we could not read');
      }
      return body as unknown[];
    }
  }

  async #accessToken(): Promise<string> {
    if (this.#token !== undefined && this.#now() < this.#token.expiresAt) return this.#token.value;
    const res = await this.#send(new URL('api/v1/oauth/generate_access_token', FUEL_FINDER_URL), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ client_id: this.#clientId, client_secret: this.#secret }),
    });
    if (res.status === 400 || res.status === 401 || res.status === 403) {
      throw new FuelFinderError('auth', 'Fuel Finder refused the client id or secret');
    }
    this.#throwFor(res, 'token');
    let parsed;
    try {
      parsed = TokenEnvelope.safeParse(await res.json());
    } catch {
      parsed = undefined;
    }
    if (parsed?.success !== true) {
      throw new FuelFinderError('upstream', 'Fuel Finder sent a token answer we could not read');
    }
    const answer = 'data' in parsed.data ? parsed.data.data : parsed.data;
    const lifetimeMs = (answer.expires_in ?? 3600) * 1000;
    this.#token = {
      value: answer.access_token,
      expiresAt: this.#now() + Math.max(lifetimeMs - TOKEN_MARGIN_MS, 0),
    };
    return answer.access_token;
  }

  #throwFor(res: Response, step: string): void {
    if (res.ok) return;
    if (res.status === 429) {
      const retryAfter = Number(res.headers.get('retry-after'));
      const retryAfterMs =
        Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 60_000;
      throw new FuelFinderError('rate_limited', 'Fuel Finder is rate limiting us', retryAfterMs);
    }
    if (res.status === 401 || res.status === 403) {
      throw new FuelFinderError('auth', 'Fuel Finder refused our access token');
    }
    throw new FuelFinderError('upstream', `Fuel Finder answered ${res.status} (${step})`);
  }

  /** One request, spaced from the last, with a timeout and no redirects. */
  async #send(url: URL, init: RequestInit): Promise<Response> {
    const wait = this.#lastRequestAt + this.#spacingMs - this.#now();
    if (wait > 0) await this.#sleep(wait);
    this.#lastRequestAt = this.#now();
    this.requests++;
    let res: Response;
    try {
      res = await this.#fetch(url, {
        ...init,
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      this.#logger.warn('fuel finder unreachable', { path: url.pathname, error: errorName(error) });
      throw new FuelFinderError('upstream', 'Could not reach Fuel Finder');
    }
    // Path and status only: the query holds nothing secret, but the token request body does.
    this.#logger.debug('fuel finder call', { path: url.pathname, status: res.status });
    return res;
  }

  toJSON(): string {
    return '[FuelFinderClient]';
  }
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : 'unknown';
}

/** Fuel Finder wants "YYYY-MM-DD HH:MM:SS". Its time zone is undocumented; we send UTC. */
export function formatSince(date: Date): string {
  return date.toISOString().slice(0, 19).replace('T', ' ');
}
