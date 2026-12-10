import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { FuelSession } from '../../src/auth/session.js';
import { type FuelSource, StaticFuelSource } from '../../src/fuel/store.js';
import type { Snapshot } from '../../src/fuel/types.js';
import { Postcodes } from '../../src/location/postcodes.js';
import type { ToolContext } from '../../src/mcp/context.js';
import { createMcpServer } from '../../src/mcp/server.js';
import { defaultToolModules } from '../../src/tools/index.js';
import { createLogger } from '../../src/util/logger.js';
import { fakePostcodes, makeSnapshot, NOW } from '../fixtures.js';
import { MemoryHistory } from '../memoryStores.js';

export const HOME = 'TT1 1AA';

export async function connect(
  options: {
    snapshot?: Snapshot | null;
    fuel?: FuelSource;
    now?: number;
    home?: string | null;
    defaultFuel?: string;
  } = {},
) {
  const clock = { now: options.now ?? NOW };
  const lines: string[] = [];
  const logger = createLogger({ level: 'debug', sink: (line) => lines.push(line) });
  const postcodes = fakePostcodes();
  const history = new MemoryHistory();
  const fuel =
    options.fuel ??
    new StaticFuelSource(
      options.snapshot === null ? undefined : (options.snapshot ?? makeSnapshot()),
    );
  const context: ToolContext = {
    session: new FuelSession('fingerprint'),
    fuel,
    history,
    postcodes: new Postcodes({ fetch: postcodes.fetch, logger, now: () => clock.now }),
    defaults: {
      fuel: options.defaultFuel ?? 'E10',
      ...(options.home === null ? {} : { homeLocation: options.home ?? HOME }),
    },
    now: () => clock.now,
    logger,
    client: { auth: 'oauth', id: 'test-client', name: 'Test' },
  };
  const server = createMcpServer(context, defaultToolModules);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test', version: '0.0.0' });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args });
    return {
      result,
      isError: result.isError === true,
      text: (result.content as { text?: string }[]).map((c) => c.text ?? '').join('\n'),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- tests read answers freely
      data: result.structuredContent as Record<string, any>,
    };
  };

  return { client, call, clock, lines, history, postcodes, context };
}

export const audits = (lines: string[]) =>
  lines
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .filter((line) => line.msg === 'audit');
