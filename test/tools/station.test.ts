import { describe, expect, it } from 'vitest';
import { makeSnapshot, id } from '../fixtures.js';
import { connect } from './harness.js';

describe('get_station', () => {
  it('returns one forecourt in full', async () => {
    const t = await connect();
    const { data } = await t.call('get_station', { stationId: id(1).toUpperCase() });
    expect(data).toMatchObject({
      stationId: id(1),
      name: 'Cheap Fuels',
      brand: 'BRAND A',
      postcode: 'TT1 1AB',
      amenities: ['adblue_pumps'],
      openingHours: { monday: '06:00-22:00', sunday: '06:00-22:00' },
    });
    expect(data.prices).toHaveLength(2);
  });

  it('says when the id is unknown or malformed', async () => {
    const t = await connect();
    const unknown = await t.call('get_station', { stationId: id(99) });
    expect(unknown.isError).toBe(true);
    expect(unknown.text).toContain('list_nearby_stations');
    const bad = await t.call('get_station', { stationId: 'nope' });
    expect(bad.isError).toBe(true);
  });

  it('shows permanent closure', async () => {
    const snapshot = makeSnapshot();
    const t = await connect({ snapshot });
    const { data } = await t.call('get_station', { stationId: id(5) });
    expect(data.permanentlyClosed).toBe(true);
    expect(data.openNow).toBe(false);
  });
});

describe('get_data_status', () => {
  it('reports freshness and counts without calling anything', async () => {
    const t = await connect();
    const { data } = await t.call('get_data_status');
    expect(data).toMatchObject({
      loaded: true,
      dataAsOf: '2026-12-09T11:55:00+00:00',
      stationCount: 4,
      pricedStationCount: 4,
    });
    expect(t.postcodes.calls).toEqual([]);
  });

  it('says it is warming up before the first snapshot', async () => {
    const t = await connect({ snapshot: null });
    const { data } = await t.call('get_data_status');
    expect(data).toMatchObject({ loaded: false, warming: true });
  });
});
