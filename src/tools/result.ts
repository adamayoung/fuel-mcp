import type { CallToolResult, ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';
import { type AuditDetails, annotate, type ErrorClass } from '../audit/audit.js';
import { FuelDataError } from '../fuel/store.js';
import { LocationError } from '../location/postcodes.js';
import type { ToolContext } from '../mcp/context.js';
import { StorageError } from '../storage/types.js';

/** Annotations for every tool: they read public fuel data and change nothing. */
export const READ_ONLY: ToolAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
};

/** A successful tool result carrying JSON (pretty-printed text plus structured content). */
export function jsonResult(data: Record<string, unknown>, details?: AuditDetails): CallToolResult {
  const result: CallToolResult = {
    content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
    structuredContent: data,
  };
  return details === undefined ? result : annotate(result, { details });
}

/** A tool-level error the model can see and react to (not a protocol error). */
export function errorResult(message: string, errorClass?: ErrorClass): CallToolResult {
  const result: CallToolResult = { content: [{ type: 'text', text: message }], isError: true };
  return errorClass === undefined ? result : annotate(result, { errorClass });
}

/** Bad input the schema couldn't catch (an unknown fuel, a station id we don't have). */
export class ToolInputError extends Error {
  constructor(
    readonly kind: 'invalid' | 'not_found',
    message: string,
  ) {
    super(message);
    this.name = 'ToolInputError';
  }
}

/**
 * Runs a tool body and maps failures to tool errors in one place. Messages are ours, never
 * upstream text, and say what the model can do next.
 */
export async function runTool(
  context: ToolContext,
  tool: string,
  body: () => Promise<CallToolResult>,
): Promise<CallToolResult> {
  try {
    return await body();
  } catch (error) {
    if (error instanceof ToolInputError) return errorResult(error.message, error.kind);
    if (error instanceof LocationError) {
      return errorResult(error.message, error.kind === 'upstream' ? 'upstream' : error.kind);
    }
    if (error instanceof FuelDataError) {
      return errorResult(
        error.kind === 'warming'
          ? 'Fuel price data is still loading after a restart. Try again in a minute.'
          : 'Fuel price data is unavailable right now (storage is not answering). Try again later.',
        'upstream',
      );
    }
    if (error instanceof StorageError) {
      return errorResult(
        'Price history is unavailable right now. Current prices still work; try history later.',
        'upstream',
      );
    }
    context.logger.error('tool failed', { tool, error });
    return errorResult('Something went wrong on the server. Try again in a minute.', 'internal');
  }
}
