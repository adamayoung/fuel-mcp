import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { annotationOf, auditToolCall } from '../audit/audit.js';
import { callRefusalMessage, type ToolCallLimiter } from '../auth/callLimiter.js';
import { errorResult } from '../tools/result.js';
import { defaultToolModules, type ToolModule } from '../tools/index.js';
import {
  MCP_APP_MIME_TYPE,
  STATION_CARDS_HTML,
  STATION_CARDS_RESOURCE_META,
  STATION_CARDS_URI,
} from '../ui/stationCards.js';
import { SERVER_NAME, SERVER_VERSION } from '../version.js';
import type { ToolContext } from './context.js';

export const SERVER_INSTRUCTIONS =
  'UK fuel prices from the government Fuel Finder scheme, refreshed every 5 minutes. ' +
  'get_cheapest_fuel answers "where is the cheapest fuel near me", list_nearby_stations lists ' +
  'forecourts with all their prices, get_area_prices says whether a price is good locally, ' +
  'get_price_history shows how prices moved, get_station gives one forecourt in full. Places are ' +
  'a postcode, outcode, town or lat/lon. This server has no home location: always pass where the ' +
  "user is, using the user's home or current location if you know it, and ask them if you " +
  "don't. Always " +
  "pass fuel for the user's car (diesel is B7_STANDARD, petrol E10); the default is E10 petrol. " +
  'Prices are pence per litre as the forecourt reported them: quote when each price was last ' +
  'updated, say the price at the pump is the one that counts, and mention the reportDiscrepancyUrl ' +
  'if a price looks wrong. Rank and compare only by price and distance. Read-only.';

export interface McpServerOptions {
  /** Per-account tool call limits. Every tool call is counted when set. */
  limiter?: ToolCallLimiter;
}

/** Build an MCP server bound to one request's context, with every tool module registered. */
export function createMcpServer(
  context: ToolContext,
  modules: readonly ToolModule[] = defaultToolModules,
  options: McpServerOptions = {},
): McpServer {
  const server = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION },
    { instructions: SERVER_INSTRUCTIONS },
  );
  wrapToolCalls(server, context, options.limiter);
  registerUiResources(server);
  for (const module of modules) {
    module.register(server, context);
  }
  return server;
}

/**
 * The MCP Apps view the station tools point at. Hosts without MCP Apps never read it; the
 * tools' JSON text is the fallback.
 */
function registerUiResources(server: McpServer): void {
  server.registerResource(
    'station-cards',
    STATION_CARDS_URI,
    {
      title: 'Fuel price cards',
      description: 'Cards for cheapest fuel, nearby forecourts and one forecourt in full.',
      mimeType: MCP_APP_MIME_TYPE,
      _meta: STATION_CARDS_RESOURCE_META,
    },
    () => ({
      contents: [
        {
          uri: STATION_CARDS_URI,
          mimeType: MCP_APP_MIME_TYPE,
          text: STATION_CARDS_HTML,
          _meta: STATION_CARDS_RESOURCE_META,
        },
      ],
    }),
  );
}

/**
 * Wrap `registerTool` so every tool, however it's registered, is counted against the caller's
 * limits before its handler runs and writes one audit line when it finishes. Arguments are
 * validated before this runs, so malformed calls are neither counted nor audited.
 */
function wrapToolCalls(server: McpServer, context: ToolContext, limiter?: ToolCallLimiter): void {
  type Handler = (...params: unknown[]) => unknown;
  const register = server.registerTool.bind(server);
  const wrapped = (name: string, config: unknown, handler: Handler) => {
    const guarded: Handler = async (...params) => {
      const started = Date.now();
      let result: unknown;
      const refusal = limiter?.take(context.session.accountKey);
      if (refusal !== undefined) {
        context.logger.warn('tool call rate limited', {
          tool: name,
          limit: refusal.limit,
          windowSeconds: refusal.windowMs / 1000,
        });
        result = errorResult(callRefusalMessage(name, refusal), 'rate_limited');
      } else {
        try {
          result = await handler(...params);
        } catch (error) {
          audit(name, started, { isError: true }, 'internal');
          throw error;
        }
      }
      audit(name, started, result);
      return result;
    };
    return register(name, config as never, guarded as never);
  };
  server.registerTool = wrapped as typeof server.registerTool;

  const audit = (tool: string, started: number, result: unknown, forced?: 'internal') => {
    const { errorClass, details } = annotationOf(result);
    const isError =
      typeof result === 'object' && result !== null && 'isError' in result && result.isError;
    auditToolCall(context.logger, {
      tool,
      outcome: isError === true ? 'error' : 'ok',
      errorClass: forced ?? errorClass ?? (isError === true ? 'internal' : undefined),
      ms: Date.now() - started,
      client: context.client,
      details,
    });
  };
}
