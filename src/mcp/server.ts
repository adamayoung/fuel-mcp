import { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { annotationOf, auditToolCall } from '../audit/audit.js';
import { callRefusalMessage, type ToolCallLimiter } from '../auth/callLimiter.js';
import { errorResult } from '../tools/result.js';
import { defaultToolModules, type ToolModule } from '../tools/index.js';
import { SERVER_NAME, SERVER_VERSION } from '../version.js';
import { sdkLogger } from '../util/logger.js';
import type { ToolContext } from './context.js';

export const SERVER_INSTRUCTIONS =
  'UK fuel prices from the government Fuel Finder scheme, refreshed every 5 minutes. ' +
  'get_cheapest_fuel answers "where is the cheapest fuel near me", list_nearby_stations lists ' +
  'forecourts with all their prices, get_area_prices says whether a price is good locally, ' +
  'get_price_history shows how prices moved (and the UK median each day), get_station gives one ' +
  'forecourt in full, get_data_status says how fresh the data is. Places are ' +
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
    {
      instructions: SERVER_INSTRUCTIONS,
      // The tools never change while the server runs. Saying so also stops a client holding a
      // subscription stream open for news that will never come.
      capabilities: { tools: { listChanged: false } },
      logger: sdkLogger(context.logger),
    },
  );
  wrapToolCalls(server, context, options.limiter);
  for (const module of modules) {
    module.register(server, context);
  }
  return server;
}

/**
 * Wrap `registerTool` so every tool, however it's registered, is counted against the caller's
 * limits before its handler runs and writes one audit line when it finishes. Arguments are
 * validated before this runs, so malformed calls are neither counted nor audited.
 *
 * Inputs are made strict here too: an argument the tool doesn't have is an error that names it.
 * Otherwise a near miss (`fuel_type: 'diesel'`, `radius: 10`) is dropped without a word and the
 * assistant gets petrol prices, or the default radius, with nothing to say so.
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
    return register(name, strictInput(config) as never, guarded as never);
  };
  server.registerTool = wrapped as typeof server.registerTool;

  const strictInput = (config: unknown): unknown => {
    if (typeof config !== 'object' || config === null || !('inputSchema' in config)) return config;
    const { inputSchema } = config;
    if (!(inputSchema instanceof z.ZodObject)) return config;
    const names = Object.keys(inputSchema.shape);
    // A tool with no inputs has nothing to misname, and some clients send those a dummy argument.
    if (names.length === 0) return config;
    // Rebuilt from the fields to give the error our words; a schema with checks of its own keeps
    // them and gets zod's.
    if ((inputSchema.def.checks ?? []).length > 0) {
      return { ...config, inputSchema: inputSchema.strict() };
    }
    const strict = z.strictObject(inputSchema.shape, {
      error: (issue) =>
        issue.code === 'unrecognized_keys'
          ? `Unknown argument ${issue.keys.map((key) => `"${key.slice(0, 40)}"`).join(', ')}. ` +
            `This tool takes: ${names.join(', ')}.`
          : undefined,
    });
    return { ...config, inputSchema: strict };
  };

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
