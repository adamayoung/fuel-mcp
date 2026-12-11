import { Script } from 'node:vm';
import { describe, expect, it } from 'vitest';
import {
  MCP_APP_MIME_TYPE,
  STATION_CARDS_HTML,
  STATION_CARDS_URI,
} from '../../src/ui/stationCards.js';
import { connect } from '../tools/harness.js';

describe('station cards (MCP Apps view)', () => {
  it('links the station tools to the cards and leaves the rest alone', async () => {
    const t = await connect();
    const { tools } = await t.client.listTools();
    const withUi = tools
      .filter((tool) => (tool._meta?.ui as { resourceUri?: string } | undefined)?.resourceUri)
      .map((tool) => tool.name)
      .sort();
    expect(withUi).toEqual(['get_cheapest_fuel', 'get_station', 'list_nearby_stations']);
    for (const tool of tools.filter((x) => withUi.includes(x.name))) {
      expect(tool._meta).toMatchObject({
        ui: { resourceUri: STATION_CARDS_URI },
        'ui/resourceUri': STATION_CARDS_URI,
      });
    }
  });

  it('serves the view as an MCP App resource', async () => {
    const t = await connect();
    const { resources } = await t.client.listResources();
    expect(resources).toContainEqual(
      expect.objectContaining({ uri: STATION_CARDS_URI, mimeType: MCP_APP_MIME_TYPE }),
    );
    const read = await t.client.readResource({ uri: STATION_CARDS_URI });
    expect(read.contents).toHaveLength(1);
    expect(read.contents[0]).toMatchObject({
      uri: STATION_CARDS_URI,
      mimeType: MCP_APP_MIME_TYPE,
      text: STATION_CARDS_HTML,
      _meta: { ui: { prefersBorder: false } },
    });
  });

  it('is self-contained and never parses data as HTML', () => {
    expect(STATION_CARDS_HTML).not.toMatch(/<script[^>]+src=|<link\b|<img\b|@import|\burl\(/i);
    expect(STATION_CARDS_HTML).not.toContain('innerHTML');
    expect(STATION_CARDS_HTML).not.toContain('insertAdjacentHTML');
  });

  it('has a script that parses', () => {
    const script = /<script>([\s\S]*)<\/script>/.exec(STATION_CARDS_HTML)?.[1];
    expect(script).toBeDefined();
    expect(() => new Script(script ?? '')).not.toThrow();
  });
});
