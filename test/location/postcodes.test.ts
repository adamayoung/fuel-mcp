import { describe, expect, it } from 'vitest';
import { LocationError, Postcodes } from '../../src/location/postcodes.js';
import { createLogger } from '../../src/util/logger.js';

const place = (name_1: string, local_type: string, fields: Record<string, unknown> = {}) => ({
  name_1,
  local_type,
  country: 'England',
  latitude: 54,
  longitude: -1,
  ...fields,
});

/** Made-up order: like postcodes.io, a hamlet can come before the city of the same name. */
const YORKS = [
  place('York', 'Hamlet', { county_unitary: 'Lancashire', region: 'North West' }),
  place('New York', 'Village', {
    county_unitary: 'North Yorkshire',
    region: 'Yorkshire and the Humber',
  }),
  place('York', 'City', { county_unitary: 'York', region: 'Yorkshire and the Humber' }),
];
const NEWPORTS = [
  place('Newport', 'Village', { county_unitary: 'Highland', country: 'Scotland' }),
  place('Newport', 'Town', { county_unitary: 'Isle of Wight', region: 'South East' }),
  place('Newport', 'City', { county_unitary: 'Newport', country: 'Wales' }),
  place('Newport', 'Town', { county_unitary: 'Telford and Wrekin', region: 'West Midlands' }),
];

function lookupWith(respond: () => Response) {
  const calls: URL[] = [];
  const postcodes = new Postcodes({
    fetch: (input) => {
      calls.push(new URL(input instanceof Request ? input.url : input));
      return Promise.resolve(respond());
    },
    logger: createLogger({ level: 'debug', sink: () => undefined }),
  });
  return { postcodes, calls };
}

const withPlaces = (result: unknown) => lookupWith(() => Response.json({ status: 200, result }));

async function failure(promise: Promise<unknown>): Promise<LocationError> {
  const error: unknown = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  if (!(error instanceof LocationError)) throw new Error('expected a LocationError');
  return error;
}

describe('place names', () => {
  it('prefer the city to a hamlet of the same name', async () => {
    expect((await withPlaces(YORKS).postcodes.lookup('York')).label).toBe('York, York');
    expect((await withPlaces(NEWPORTS).postcodes.lookup('newport')).label).toBe('Newport, Newport');
  });

  it('prefer a city that starts with the name, then an exact name, to a partial match', async () => {
    const tyne = place('Newcastle upon Tyne', 'City', { county_unitary: 'Newcastle upon Tyne' });
    const village = place('Newcastle', 'Village', { county_unitary: 'Shropshire' });
    const city = await withPlaces([village, tyne]).postcodes.lookup('Newcastle');
    expect(city.label).toBe('Newcastle upon Tyne, Newcastle upon Tyne');
    const partial = place('Testtown Bridge', 'Town', { county_unitary: 'Testshire' });
    const exact = place('Testtown', 'Hamlet', { county_unitary: 'Testshire' });
    const named = await withPlaces([partial, exact]).postcodes.lookup('Testtown');
    expect(named.label).toBe('Testtown, Testshire');
  });

  it('take an area after a comma: search the name, choose with the area', async () => {
    const yorks = withPlaces(YORKS);
    expect((await yorks.postcodes.lookup('York, North Yorkshire')).label).toBe('York, York');
    expect(yorks.calls[0]?.searchParams.get('q')).toBe('York');
    expect((await yorks.postcodes.lookup('York, Lancashire')).label).toBe('York, Lancashire');
    expect((await yorks.postcodes.lookup('York, UK')).label).toBe('York, York');

    const newports = withPlaces(NEWPORTS);
    for (const label of ['Newport, Isle of Wight', 'Newport, Highland', 'Newport, Newport']) {
      expect((await newports.postcodes.lookup(label)).label).toBe(label);
    }
    expect((await newports.postcodes.lookup('Newport, South Wales')).label).toBe(
      'Newport, Newport',
    );
    expect((await newports.postcodes.lookup('Newport, Isle of Wight, England')).label).toBe(
      'Newport, Isle of Wight',
    );
  });

  it('accept back a label whose area has a comma in it', async () => {
    const hull = place('Hull', 'City', { county_unitary: 'Kingston upon Hull, City of' });
    const { postcodes } = withPlaces([hull]);
    const { label } = await postcodes.lookup('Hull');
    expect((await postcodes.lookup(label)).label).toBe(label);
  });

  it('list the choices when the area fits none of several places', async () => {
    const error = await failure(withPlaces(NEWPORTS).postcodes.lookup('Newport, Shropshire'));
    expect(error.kind).toBe('not_found');
    expect(error.message).toContain('Newport, Telford and Wrekin');
  });

  it('use the only place of that name even when the area is a historic county', async () => {
    const reading = place('Reading', 'Town', { county_unitary: 'Reading', region: 'South East' });
    const found = await withPlaces([reading]).postcodes.lookup('Reading, Berkshire');
    expect(found.label).toBe('Reading, Reading');
  });

  it('skip a malformed record', async () => {
    const { postcodes } = withPlaces([{ name_1: 7 }, ...YORKS]);
    expect((await postcodes.lookup('York')).label).toBe('York, York');
  });
});

describe('places that are a guess', () => {
  it('say so when other places of the same size share the name', async () => {
    const springfields = [
      place('Springfield', 'Suburban Area', { county_unitary: 'Wigan' }),
      place('Springfield', 'Suburban Area', { county_unitary: 'Essex' }),
      place('Springfield', 'Hamlet', { county_unitary: 'Fife' }),
    ];
    const found = await withPlaces(springfields).postcodes.lookup('Springfield');
    expect(found.label).toBe('Springfield, Wigan');
    expect(found.note).toContain('Springfield, Essex');
    expect(found.note).not.toContain('Fife');
    expect((await withPlaces(YORKS).postcodes.lookup('York')).note).toBeUndefined();
    const chosen = await withPlaces(springfields).postcodes.lookup('Springfield, Essex');
    expect(chosen).toMatchObject({ label: 'Springfield, Essex' });
    expect(chosen.note).toBeUndefined();
  });

  it('say so when no place has exactly that name', async () => {
    const village = place('Braunston-in-Testshire', 'Village', { county_unitary: 'Testshire' });
    const found = await withPlaces([village]).postcodes.lookup('Testshire');
    expect(found.label).toBe('Braunston-in-Testshire, Testshire');
    expect(found.note).toContain('closest match');
  });
});

describe('a postcode written with other words', () => {
  const answers = () =>
    lookupWith(() =>
      Response.json({
        result: { postcode: 'TT1 1AA', outcode: 'TT1', latitude: 54, longitude: -1 },
      }),
    );

  it('is looked up as the postcode', async () => {
    for (const text of [
      'Testtown TT1 1AA',
      'TT1 1AA, Testtown',
      'testtown, tt11aa',
      'near TT1 1AA',
    ]) {
      const { postcodes, calls } = answers();
      await postcodes.lookup(text);
      expect(decodeURIComponent(calls[0]?.pathname ?? ''), text).toMatch(/^\/postcodes\/TT1 ?1AA$/);
    }
  });

  it('is looked up as the outcode when that is all there is', async () => {
    for (const text of ['Testtown TT1', 'Testtown, TT1', 'TT1 Testtown']) {
      const { postcodes, calls } = answers();
      await postcodes.lookup(text);
      expect(calls[0]?.pathname, text).toBe('/outcodes/TT1');
    }
  });

  it('does not take a road number for an outcode', async () => {
    for (const text of ['M1 junction 21', 'services on the M6', 'near the A1']) {
      const { postcodes, calls } = answers();
      const error = await failure(postcodes.lookup(text));
      expect(
        calls.filter((url) => !url.pathname.startsWith('/places')),
        text,
      ).toEqual([]);
      expect(error.kind, text).not.toBe('upstream');
    }
  });
});

describe('postcodes.io faults', () => {
  const queries = ['TT1 1AA', 'TT1', 'Testtown'];

  it('are upstream errors when the answer is not JSON or not the expected shape', async () => {
    const answers = [
      () => new Response('<html>Maintenance</html>', { headers: { 'Content-Type': 'text/html' } }),
      () => Response.json({}),
      () => Response.json({ result: 'soon' }),
      () => Response.json({ result: [{ nope: true }] }),
      () => new Response('', { status: 503 }),
    ];
    for (const answer of answers) {
      for (const query of queries) {
        const error = await failure(lookupWith(answer).postcodes.lookup(query));
        expect(error.kind, query).toBe('upstream');
      }
    }
  });

  it('are not confused with a place that does not exist', async () => {
    for (const query of queries) {
      const missing = lookupWith(() => Response.json({ error: 'Not found' }, { status: 404 }));
      expect((await failure(missing.postcodes.lookup(query))).kind).toBe('not_found');
      const empty = lookupWith(() => Response.json({ result: null }));
      expect((await failure(empty.postcodes.lookup(query))).kind).toBe('not_found');
    }
    expect((await failure(withPlaces([]).postcodes.lookup('Testtown'))).kind).toBe('not_found');
  });
});
