import { describe, expect, it } from 'vitest';
import { makeSnapshot, id } from '../fixtures.js';
import { addressLine } from '../../src/tools/shared.js';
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

describe('addressLine', () => {
  const line = (address: { line1?: string; line2?: string; city?: string; postcode?: string }) =>
    addressLine({ id: id(1), address, amenities: [], fuelTypes: [] });

  it('keeps the town when a street only mentions it', () => {
    expect(line({ line1: '12 London Road', city: 'London', postcode: 'TT1 1AA' })).toBe(
      '12 London Road, London, TT1 1AA',
    );
    expect(line({ line1: '1 Newtown Lane', city: 'Newtown' })).toBe('1 Newtown Lane, Newtown');
  });

  it('drops a town or postcode an earlier line already gives', () => {
    for (const line1 of [
      '1 High Street, Testtown, TT1 1AA',
      '1 High Street, Testtown TT1 1AA',
      '1 High Street TESTTOWN TT11AA',
      '1 High Street, Testtown, Testshire, TT1 1AA',
    ]) {
      expect(line({ line1, city: 'TESTTOWN', postcode: 'TT1 1AA' }), line1).toBe(line1);
    }
    expect(line({ line1: '1 High Street, Testtown', city: 'TESTTOWN', postcode: 'TT1 1AA' })).toBe(
      '1 High Street, Testtown, TT1 1AA',
    );
  });

  it('is undefined when there is nothing to show', () => {
    expect(line({})).toBeUndefined();
  });
});

describe('get_data_status', () => {
  it('reports freshness and counts without calling anything', async () => {
    const t = await connect();
    const { data } = await t.call('get_data_status');
    expect(data).toMatchObject({
      loaded: true,
      asOf: '2026-12-09T11:55:00+00:00',
      dataAgeMinutes: 5,
      stale: false,
      stationCount: 4,
      pricedStationCount: 4,
    });
    expect(t.postcodes.calls).toEqual([]);
  });

  it('says the data is stale once refreshes have been missed', async () => {
    const t = await connect({ now: Date.parse('2026-12-09T12:30:00Z') });
    const { data } = await t.call('get_data_status');
    expect(data).toMatchObject({
      now: '2026-12-09T12:30:00+00:00',
      dataAgeMinutes: 35,
      stale: true,
    });
  });

  it('says it is warming up before the first snapshot', async () => {
    const t = await connect({ snapshot: null });
    const { data } = await t.call('get_data_status');
    expect(data).toMatchObject({ loaded: false, warming: true });
  });
});
