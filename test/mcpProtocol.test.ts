import { randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Passphrase } from '../src/auth/passphrase.js';
import { loadConfig } from '../src/config.js';
import { StaticFuelSource } from '../src/fuel/store.js';
import { createApp } from '../src/http/app.js';
import { TokenSealer } from '../src/oauth/sealer.js';
import { createLogger } from '../src/util/logger.js';
import { fakePostcodes, makeSnapshot } from './fixtures.js';
import { audits } from './tools/harness.js';

const MODERN = '2026-07-28';
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.restoreAllMocks();
});

/** The app on a real port, with an access token for it: these tests use the SDK's own client. */
async function serve(env: NodeJS.ProcessEnv = {}) {
  const lines: string[] = [];
  const config = loadConfig({
    PUBLIC_URL: 'https://mcp.example.com',
    OAUTH_TOKEN_KEY: randomBytes(32).toString('base64'),
    SIGN_IN_PASSPHRASE: 'correct horse battery staple',
    SNAPSHOT_FILE: '/dev/null',
    ...env,
  });
  const app = createApp(config, {
    logger: createLogger({ level: 'debug', sink: (line) => lines.push(line) }),
    fetch: fakePostcodes().fetch,
    fuel: new StaticFuelSource(makeSnapshot()),
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  cleanups.push(() => {
    server.closeAllConnections();
    server.close();
  });
  const url = new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`);
  const token = new TokenSealer(config.oauth.tokenKey).seal('access', {
    cid: 'test-client',
    n: 'Claude',
    exp: Math.floor(Date.now() / 1000) + 600,
    sub: new Passphrase(config.passphrase, config.oauth.tokenKey).fingerprint,
  });

  const responses: { status: number; type: string | null }[] = [];
  const connect = async (mode: 'legacy' | 'auto') => {
    const client = new Client({ name: 'test', version: '0.0.0' }, { versionNegotiation: { mode } });
    await client.connect(
      new StreamableHTTPClientTransport(url, {
        requestInit: { headers: { Authorization: `Bearer ${token}` } },
        fetch: async (input, init) => {
          const res = await fetch(input, init);
          responses.push({ status: res.status, type: res.headers.get('content-type') });
          return res;
        },
      }),
    );
    cleanups.push(() => client.close());
    return client;
  };
  /** One raw 2026-07-28 request. */
  const post = (
    method: string,
    params: Record<string, unknown> = {},
    headers: Record<string, string> = {},
    version = MODERN,
  ) =>
    fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json, text/event-stream',
        'Content-Type': 'application/json',
        'MCP-Protocol-Version': version,
        'Mcp-Method': method,
        ...headers,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method,
        params: {
          ...params,
          _meta: {
            'io.modelcontextprotocol/protocolVersion': version,
            'io.modelcontextprotocol/clientCapabilities': {},
          },
        },
      }),
    });
  return { lines, connect, post, responses };
}

describe.each([
  ['a 2025-era client', 'legacy', 'legacy'],
  ['a client that asks for the newest protocol', 'auto', 'modern'],
] as const)('%s', (_name, mode, era) => {
  it('lists and calls the tools, in plain JSON', async () => {
    const s = await serve();
    const client = await s.connect(mode);
    expect(client.getProtocolEra()).toBe(era);
    expect(client.getServerVersion()?.name).toBe('fuel-mcp');
    expect(client.getInstructions()).toContain('UK fuel prices');

    const { tools } = await client.listTools();
    expect(tools).toHaveLength(6);
    const result = await client.callTool({
      name: 'get_cheapest_fuel',
      arguments: { postcode: 'TT1 1AA' },
    });
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toHaveProperty('attribution');

    const bodies = s.responses.filter((r) => r.status === 200);
    expect(bodies.length).toBeGreaterThan(2);
    for (const { type } of bodies) expect(type).toContain('application/json');
    expect(audits(s.lines)).toMatchObject([
      { tool: 'get_cheapest_fuel', outcome: 'ok', client: { id: 'test-client', name: 'Claude' } },
    ]);
  });

  it('refuses an argument the tool does not have, by name, instead of dropping it', async () => {
    const s = await serve();
    const client = await s.connect(mode);
    const { tools } = await client.listTools();
    const cheapest = tools.find((tool) => tool.name === 'get_cheapest_fuel');
    expect(cheapest?.inputSchema.additionalProperties).toBe(false);

    // Dropped, this would answer with petrol prices and no sign that "diesel" was ignored.
    const refused = await client.callTool({
      name: 'get_cheapest_fuel',
      arguments: { postcode: 'TT1 1AA', fuel_type: 'diesel' },
    });
    expect(refused.isError).toBe(true);
    const text = JSON.stringify(refused.content);
    expect(text).toContain('Unknown argument \\"fuel_type\\"');
    expect(text).toContain('This tool takes: postcode, lat, lon, fuel, radiusMiles');
    // Refused before the handler: not counted, not audited.
    expect(audits(s.lines)).toHaveLength(0);

    // A tool with no inputs still takes the dummy argument some clients send.
    const status = await client.callTool({ name: 'get_data_status', arguments: { dummy: '' } });
    expect(status.isError).toBeUndefined();
  });

  it('counts calls against the limit', async () => {
    const s = await serve({ READ_CALLS_PER_MINUTE: '1' });
    const client = await s.connect(mode);
    await client.callTool({ name: 'get_data_status' });
    const refused = await client.callTool({ name: 'get_data_status' });
    expect(refused.isError).toBe(true);
    expect(audits(s.lines).at(-1)).toMatchObject({ errorClass: 'rate_limited' });
  });

  it('keeps the SDK off the console', async () => {
    const spies = (['debug', 'info', 'log', 'warn', 'error'] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation(() => undefined),
    );
    const client = await (await serve()).connect(mode);
    await client.listTools();
    await client.callTool({ name: 'get_data_status' });
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  });
});

describe('the 2026-07-28 protocol', () => {
  it('ends a subscription at once: nothing here ever changes', async () => {
    const s = await serve();
    const res = await s.post('subscriptions/listen', {
      notifications: { toolsListChanged: true },
    });
    expect(res.status).toBe(200);
    // Resolves only when the stream ends.
    expect(await res.text()).toContain('notifications/subscriptions/acknowledged');
  });

  it('still needs a token', async () => {
    const s = await serve();
    const res = await s.post('tools/list', {}, { Authorization: 'Bearer nope' });
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toContain('invalid_token');
  });

  it('logs why it refused a request, but nothing from its body', async () => {
    const s = await serve();
    const name = 'x'.repeat(5000);
    const mismatch = await s.post('tools/list', {}, { 'Mcp-Method': 'tools/call' });
    const unnamed = await s.post('tools/call', { name, arguments: {} });
    const version = await s.post('tools/list', {}, {}, name);
    for (const res of [mismatch, unnamed, version]) expect(res.status).toBe(400);
    const refused = s.lines.filter((line) => line.includes('mcp request failed'));
    expect(refused).toHaveLength(3);
    for (const line of refused) expect(line).toMatch(/"reason":"[\w-]+"/);
    expect(s.lines.join('\n')).not.toContain('xxx');
  });
});
