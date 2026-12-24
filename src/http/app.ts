import { randomUUID } from 'node:crypto';
import { hostHeaderValidation } from '@modelcontextprotocol/express';
import {
  NodeStreamableHTTPServerTransport,
  toNodeHandler,
  toWebRequest,
} from '@modelcontextprotocol/node';
import { createMcpHandler, isLegacyRequest } from '@modelcontextprotocol/server';
import express, {
  type ErrorRequestHandler,
  type Express,
  type Request,
  type Response,
} from 'express';
import { ToolCallLimiter } from '../auth/callLimiter.js';
import { type AuthLocals, mcpAuth, sendJsonRpcError } from '../auth/middleware.js';
import { FailedAuthLimiter } from '../auth/rateLimiter.js';
import type { Config } from '../config.js';
import type { ToolContext } from '../mcp/context.js';
import { createMcpServer } from '../mcp/server.js';
import { createOAuthServer } from '../oauth/router.js';
import { Passphrase } from '../auth/passphrase.js';
import { FuelStore, STALE_AFTER_MS, type FuelSource } from '../fuel/store.js';
import { Postcodes } from '../location/postcodes.js';
import { BlobSnapshotStore, TableHistoryStore } from '../storage/azure.js';
import { FileSnapshotStore } from '../storage/file.js';
import type { HistoryStore } from '../storage/types.js';
import { defaultToolModules, type ToolModule } from '../tools/index.js';
import { type Logger, sdkLogger } from '../util/logger.js';
import { SERVER_VERSION } from '../version.js';

export interface AppDependencies {
  logger: Logger;
  toolModules?: readonly ToolModule[];
  /** `fetch` for postcodes.io. Defaults to the global one. */
  fetch?: typeof fetch;
  limiter?: FailedAuthLimiter;
  /** Clock for OAuth token expiry and quota, injectable for tests. */
  now?: () => number;
  /** Per-account tool call limits. Defaults to one built from the config. */
  callLimiter?: ToolCallLimiter;
  /** The fuel data. Defaults to a FuelStore polling the configured snapshot. */
  fuel?: FuelSource;
  /** Price history. Defaults to Table storage (none when running from a snapshot file). */
  history?: HistoryStore;
}

export function createApp(config: Config, deps: AppDependencies): Express {
  const { logger } = deps;
  const toolModules = deps.toolModules ?? defaultToolModules;
  const fetchImpl = deps.fetch ?? globalThis.fetch;
  const now = deps.now ?? Date.now;
  const fuel = deps.fuel ?? startFuelStore(config, logger, now);
  const history =
    deps.history ??
    ('storage' in config.data ? new TableHistoryStore(config.data.storage) : undefined);
  // One process-wide cache of postcode lookups: public data shared by every caller.
  const postcodes = new Postcodes({
    fetch: fetchImpl,
    logger: logger.child({ component: 'postcodes' }),
    now,
  });
  const passphrase = new Passphrase(config.passphrase, config.oauth.tokenKey);
  const limiter =
    deps.limiter ??
    new FailedAuthLimiter({ limit: config.authFailureLimit, windowMs: config.authFailureWindowMs });

  const callLimiter =
    deps.callLimiter ??
    new ToolCallLimiter({
      windows: [
        { limit: config.callLimits.perMinute, windowMs: 60_000 },
        { limit: config.callLimits.perHour, windowMs: 3_600_000 },
      ],
    });

  const app = express();
  app.disable('x-powered-by');
  // Who may set X-Forwarded-For: a proxy on this machine by default, or N hops (TRUST_PROXY=1
  // behind Azure App Service's front end).
  app.set('trust proxy', config.trustProxy);

  // Request log: method, path, status, timing, IP. Never headers, bodies or query strings.
  app.use((req, res, next) => {
    const started = process.hrtime.bigint();
    res.on('finish', () => {
      logger.info('request', {
        method: req.method,
        // originalUrl: req.path is rewritten by routers. Drop the query string.
        path: req.originalUrl.split('?')[0],
        status: res.statusCode,
        ms: Number((process.hrtime.bigint() - started) / 1_000_000n),
        ip: req.ip,
      });
    });
    next();
  });

  app.get('/healthz', (_req, res) => {
    // GIT_SHA is baked into the image, so a deploy can tell the new container is the live one.
    const revision = process.env.GIT_SHA;
    res.json({
      status: 'ok',
      version: SERVER_VERSION,
      ...(revision === undefined || revision === '' ? {} : { revision }),
    });
  });

  // For the uptime test: fails while the data is missing or older than STALE_AFTER_MS, so a
  // collector that has stopped (bad credentials, an upstream change) raises the same alert as
  // a server that is down. /healthz stays a plain liveness check for App Service.
  app.get('/healthz/data', (_req, res) => {
    const status = fuel.status();
    const generated = Date.parse(status.generatedAt ?? '');
    const fresh = Number.isFinite(generated) && now() - generated <= STALE_AFTER_MS;
    res.status(status.loaded && fresh ? 200 : 503).json({
      status: status.loaded && fresh ? 'ok' : status.loaded ? 'stale' : 'loading',
      ...(status.generatedAt === undefined ? {} : { asOf: status.generatedAt }),
    });
  });

  const oauth = createOAuthServer({
    config: config.oauth,
    passphrase,
    limiter,
    logger,
    now: deps.now,
  });
  app.use(oauth.router);

  const mcp = express.Router();
  if (config.allowedHosts.length > 0) {
    mcp.use(hostHeaderValidation([...config.allowedHosts]));
  }
  mcp.post(
    '/',
    mcpAuth({
      isAllowed: (accountId) => passphrase.isCurrent(accountId),
      logger,
      bearer: {
        sessionFor: (token) => oauth.provider.sessionForAccessToken(token),
        clientFor: (token) => oauth.provider.clientForAccessToken(token),
        resourceMetadataUrl: oauth.resourceMetadataUrl,
      },
    }),
    express.json({ limit: '1mb' }),
    async (req: Request, res: Response<unknown, AuthLocals>) => {
      const requestLogger = logger.child({ requestId: randomUUID() });
      const { session, client } = res.locals;
      const context: ToolContext = {
        session,
        fuel,
        history,
        postcodes,
        defaults: { fuel: config.defaultFuel },
        now,
        logger: requestLogger,
        client,
      };

      // Stateless: a fresh server + transport per request, so tokens never outlive it.
      const createServer = () => createMcpServer(context, toolModules, { limiter: callLimiter });

      try {
        if (await isModernRequest(req)) {
          const handler = createMcpHandler(createServer, {
            legacy: 'reject',
            logger: sdkLogger(requestLogger),
            onerror: (error) =>
              requestLogger.warn('mcp request failed', { reason: failureReason(error) }),
          });
          await toNodeHandler(handler)(req, res, req.body);
          return;
        }
        const server = createServer();
        const transport = new NodeStreamableHTTPServerTransport({
          sessionIdGenerator: undefined,
          enableJsonResponse: true,
        });
        res.on('close', () => {
          void transport.close();
          void server.close();
        });
        await server.connect(transport);
        await transport.handleRequest(req, res, req.body);
      } catch (error) {
        requestLogger.error('mcp request failed', { error });
        if (!res.headersSent) sendJsonRpcError(res, 500, -32603, 'Internal server error');
      }
    },
  );
  mcp.all('/', (_req, res) => {
    // Stateless server: no standalone SSE stream (GET) and no sessions to end (DELETE).
    res.setHeader('Allow', 'POST');
    sendJsonRpcError(res, 405, -32000, 'Method not allowed');
  });
  app.use('/mcp', mcp);

  app.use((_req, res) => {
    res.status(404).json({ error: 'Not found' });
  });

  const onError: ErrorRequestHandler = (error: unknown, _req, res, _next) => {
    const status = httpStatusOf(error);
    if (status === 400 || status === 413) {
      sendJsonRpcError(res, status, -32700, status === 413 ? 'Request too large' : 'Parse error');
      return;
    }
    logger.error('unhandled error', { error });
    if (!res.headersSent) sendJsonRpcError(res, 500, -32603, 'Internal server error');
  };
  app.use(onError);

  return app;
}

/**
 * True for a request in the 2026-07-28 protocol, which names its version in every request.
 * Everything else is a 2025-era client. createMcpHandler could serve those too, but only as event
 * streams, and they have always had plain JSON from us.
 */
async function isModernRequest(req: Request): Promise<boolean> {
  // No parsed body (not JSON, or empty): leave the refusal to the 2025-era transport.
  if (req.body === undefined) return false;
  return !(await isLegacyRequest(await toWebRequest(req, req.body), req.body));
}

/**
 * What went wrong in the SDK's handler, without its message: that quotes the request body, at any
 * length. Its refusals start with a fixed label in brackets; anything else is just the error type.
 */
function failureReason(error: Error): string {
  return /^Rejected inbound request \(([\w-]{1,80})\)/.exec(error.message)?.[1] ?? error.name;
}

function httpStatusOf(error: unknown): number | undefined {
  if (typeof error === 'object' && error !== null && 'status' in error) {
    if (typeof error.status === 'number') return error.status;
  }
  return undefined;
}

function startFuelStore(config: Config, logger: Logger, now: () => number): FuelSource {
  const snapshots =
    'storage' in config.data
      ? new BlobSnapshotStore(config.data.storage)
      : new FileSnapshotStore(config.data.snapshotFile);
  const store = new FuelStore({ snapshots, logger: logger.child({ component: 'fuel' }), now });
  store.start();
  return store;
}
