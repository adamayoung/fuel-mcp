import { z } from 'zod';
import { inUk } from '../fuel/geo.js';
import type { Logger } from '../util/logger.js';

export const POSTCODES_URL = 'https://api.postcodes.io/';
const TIMEOUT_MS = 10_000;
const CACHE_MS = 24 * 60 * 60_000;
const CACHE_MAX = 2_000;

const FULL_POSTCODE = /^[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}$/;
const OUTCODE = /^[A-Z]{1,2}\d[A-Z\d]?$/;
/** A postcode inside other words: "Testtown TT1 1AA", "TT1 1AA, Testtown". */
const POSTCODE_WITHIN = /(?<![A-Z\d])[A-Z]{1,2}\d[A-Z\d]? ?\d[A-Z]{2}(?![A-Z\d])/;
/** An outcode before or after a place name: "Testtown TT1", "TT1, Testtown". */
const OUTCODE_AT_END = /^(.+?)[ ,]+([A-Z]{1,2}\d[A-Z\d]?)$/;
const OUTCODE_AT_START = /^([A-Z]{1,2}\d[A-Z\d]?)[ ,]+(.+)$/;
/** Words that make "M1" a road, not the Manchester outcode: "services on the M1". */
const ROAD_WORDS = /\b(ON|THE|NEAR|JUNCTION|JCT|SERVICES|MOTORWAY|ROAD)\b/;
const PLACE_NAME = /^[\p{L}][\p{L} .'-]{1,58}$/u;
/** postcodes.io's most: "York" alone matches several places, and the city need not come first. */
const PLACES_LIMIT = 100;

export interface Place {
  lat: number;
  lon: number;
  /** What we found, for the answer: "TT1 1AA", "TT1" or "York, North Yorkshire". */
  label: string;
  /** Full postcode or outcode, when known (gives the postcode area for history). */
  postcode?: string;
  /** Said with the answer when the place was a guess: other places share the name, or none has it. */
  note?: string;
}

/** Why a location couldn't be used. Messages are ours and say what to send instead. */
export class LocationError extends Error {
  constructor(
    readonly kind: 'not_found' | 'invalid' | 'upstream',
    message: string,
  ) {
    super(message);
    this.name = 'LocationError';
  }
}

const Result = <T extends z.ZodType>(schema: T) => z.object({ result: schema.nullable() });
const PostcodeResult = z.object({
  postcode: z.string(),
  latitude: z.number().nullish(),
  longitude: z.number().nullish(),
  admin_district: z.string().nullish(),
});
const OutcodeResult = z.object({
  outcode: z.string(),
  latitude: z.number().nullish(),
  longitude: z.number().nullish(),
  admin_district: z.array(z.string()).nullish(),
});
const PlaceResult = z.object({
  name_1: z.string(),
  name_2: z.string().nullish(),
  local_type: z.string().nullish(),
  county_unitary: z.string().nullish(),
  district_borough: z.string().nullish(),
  region: z.string().nullish(),
  country: z.string().nullish(),
  outcode: z.string().nullish(),
  latitude: z.number().nullish(),
  longitude: z.number().nullish(),
});
type PlaceRecord = z.infer<typeof PlaceResult>;

/**
 * postcodes.io (ONS and OS open data, no key): postcode, outcode or place name to coordinates.
 * Answers are cached for a day. Coordinates never need it.
 */
export class Postcodes {
  readonly #fetch: typeof fetch;
  readonly #logger: Logger;
  readonly #now: () => number;
  readonly #cache = new Map<string, { place: Place; expires: number }>();

  constructor(options: { fetch?: typeof fetch; logger: Logger; now?: () => number }) {
    this.#fetch = options.fetch ?? globalThis.fetch;
    this.#logger = options.logger;
    this.#now = options.now ?? Date.now;
  }

  /**
   * A full postcode ("TT1 1AA"), outcode ("TT1") or place ("York", "York, North Yorkshire"), or a
   * place with its postcode ("Testtown TT1 1AA").
   */
  async lookup(query: string): Promise<Place> {
    const typed = query.trim().replace(/\s+/g, ' ');
    const key = typed.toUpperCase();
    const hit = this.#cache.get(key);
    if (hit !== undefined && hit.expires > this.#now()) return hit.place;
    // A postcode says more than the town written beside it, so it wins.
    const text = postcodeWithin(key) ?? typed;
    const upper = text.toUpperCase();
    const [name = '', ...areas] = text.split(',').map((part) => part.trim());

    let place: Place | undefined;
    if (FULL_POSTCODE.test(upper)) {
      const body = await this.#get(`postcodes/${encodeURIComponent(upper)}`);
      const r = this.#parse(Result(PostcodeResult), body).result;
      if (r?.latitude != null && r.longitude != null) {
        place = { lat: r.latitude, lon: r.longitude, label: r.postcode, postcode: r.postcode };
      }
    } else if (OUTCODE.test(upper)) {
      const body = await this.#get(`outcodes/${encodeURIComponent(upper)}`);
      const r = this.#parse(Result(OutcodeResult), body).result;
      if (r?.latitude != null && r.longitude != null) {
        place = { lat: r.latitude, lon: r.longitude, label: r.outcode, postcode: r.outcode };
      }
    } else if (PLACE_NAME.test(name)) {
      const url = new URL('places', POSTCODES_URL);
      url.searchParams.set('q', name);
      url.searchParams.set('limit', String(PLACES_LIMIT));
      const body = await this.#get(url);
      const raw = this.#parse(Result(z.array(z.unknown())), body).result ?? [];
      const results = raw.flatMap((p) => PlaceResult.safeParse(p).data ?? []);
      if (raw.length > 0 && results.length === 0) throw this.#unreadable();
      const { place: r, note } = choosePlace(results, name, areas);
      if (r?.latitude != null && r.longitude != null) {
        place = {
          lat: r.latitude,
          lon: r.longitude,
          label: placeLabel(r),
          ...(r.outcode == null ? {} : { postcode: r.outcode }),
          ...(note === undefined ? {} : { note }),
        };
      }
    } else {
      throw new LocationError(
        'invalid',
        'That is not a UK postcode, outcode or place name. Send a postcode like "SW1A 1AA", an ' +
          'outcode like "SW1A", a town name, or lat and lon.',
      );
    }
    if (place === undefined || !inUk(place.lat, place.lon)) {
      throw new LocationError(
        'not_found',
        `Could not find "${text.slice(0, 60)}". Check the postcode or place name, or send lat and lon.`,
      );
    }
    if (this.#cache.size >= CACHE_MAX) this.#cache.clear();
    this.#cache.set(key, { place, expires: this.#now() + CACHE_MS });
    return place;
  }

  async #get(path: string | URL): Promise<unknown> {
    const url = typeof path === 'string' ? new URL(path, POSTCODES_URL) : path;
    let res: Response;
    try {
      res = await this.#fetch(url, {
        headers: { Accept: 'application/json' },
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      this.#logger.warn('postcodes.io unreachable', { path: url.pathname.split('/')[1] });
      throw notAnswering();
    }
    // Log the endpoint only: the path and query hold the user's postcode or place.
    this.#logger.debug('postcodes.io call', {
      endpoint: url.pathname.split('/')[1],
      status: res.status,
    });
    if (res.status === 404) return { result: null };
    if (!res.ok) {
      throw notAnswering();
    }
    try {
      return await res.json();
    } catch {
      throw this.#unreadable();
    }
  }

  /** An answer in a shape we don't know is a fault there, not a place that doesn't exist. */
  #parse<T extends z.ZodType>(schema: T, body: unknown): z.infer<T> {
    const parsed = schema.safeParse(body);
    if (!parsed.success) throw this.#unreadable();
    return parsed.data;
  }

  #unreadable(): LocationError {
    this.#logger.warn('postcodes.io answer unreadable');
    return notAnswering();
  }

  toJSON(): string {
    return '[Postcodes]';
  }
}

function notAnswering(): LocationError {
  return new LocationError(
    'upstream',
    'The postcode lookup service is not answering. Try again, or send lat and lon instead.',
  );
}

/** The postcode or outcode in text that has other words too, or undefined. */
function postcodeWithin(upper: string): string | undefined {
  if (FULL_POSTCODE.test(upper) || OUTCODE.test(upper)) return undefined;
  const full = POSTCODE_WITHIN.exec(upper)?.[0];
  if (full !== undefined) return full;
  const [, rest, outcode] = OUTCODE_AT_END.exec(upper) ?? [];
  const [, firstOutcode, firstRest] = OUTCODE_AT_START.exec(upper) ?? [];
  const words = rest ?? firstRest;
  if (words === undefined || ROAD_WORDS.test(words) || !/^[\p{L} .,'-]+$/u.test(words)) {
    return undefined;
  }
  return outcode ?? firstOutcode;
}

function placeLabel(p: PlaceRecord): string {
  const where = p.county_unitary ?? p.region;
  return where == null ? p.name_1 : `${p.name_1}, ${where}`;
}

/** Lower case, no apostrophes, single spaces for other punctuation: "King's Lynn" = "Kings Lynn". */
function words(text: string): string {
  return text
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

const hasWords = (text: string, part: string) => ` ${text} `.includes(` ${part} `);

/** Words in area names that don't identify the area on their own. */
const COMMON_WORDS = new Set(
  'north south east west northern southern eastern western city county of the and upon'.split(' '),
);
const WHOLE_UK = new Set(['uk', 'united kingdom', 'great britain', 'gb']);

/**
 * How well a place fits an area: 2 for the area's own name, 1 for a shared word, 0 for neither.
 * The shared word is for historic counties: York is its own authority, in the region "Yorkshire
 * and the Humber", but people write "York, North Yorkshire".
 */
function areaFit(p: PlaceRecord, area: string): number {
  const fields = [p.county_unitary, p.district_borough, p.region, p.country]
    .filter((field) => field != null)
    .map(words)
    .filter((field) => field !== '');
  if (fields.some((field) => hasWords(field, area) || hasWords(area, field))) return 2;
  const telling = area.split(' ').filter((word) => !COMMON_WORDS.has(word));
  return fields.some((field) => telling.some((word) => hasWords(field, word))) ? 1 : 0;
}

const SIZES = ['city', 'town', 'suburban area', 'village', 'hamlet'];

/**
 * The place meant by a name and any areas after it ("York", "York, North Yorkshire").
 * postcodes.io doesn't put the best known first (a hamlet called York comes before the city), so
 * prefer places with that name, or a city whose name starts with it, then the bigger settlement.
 * If the areas given fit none of several places, ask rather than guess.
 */
function choosePlace(
  results: readonly PlaceRecord[],
  name: string,
  areas: readonly string[],
): { place: PlaceRecord | undefined; note?: string } {
  const wanted = words(name);
  const size = (p: PlaceRecord) => {
    const i = SIZES.indexOf(p.local_type?.toLowerCase() ?? '');
    return i === -1 ? SIZES.length : i;
  };
  const isNamed = (p: PlaceRecord) =>
    [p.name_1, p.name_2].some((n) => n != null && words(n) === wanted) ||
    (size(p) === 0 && words(p.name_1).startsWith(`${wanted} `));
  const located = results
    .filter((p) => p.latitude != null && p.longitude != null)
    .sort((a, b) => size(a) - size(b));
  const named = located.filter(isNamed);
  const others = located.filter((p) => !isNamed(p));

  const wantedAreas = areas.map(words).filter((area) => area !== '' && !WHOLE_UK.has(area));
  if (wantedAreas.length === 0) {
    const place = named[0] ?? others[0];
    if (place === undefined) return { place };
    const label = placeLabel(place);
    if (named.length === 0) {
      return { place, note: `No place is called exactly "${name}": this is the closest match.` };
    }
    // Same name and as big: nothing says which one was meant, so say which this is.
    const alike = named.filter((p) => size(p) === size(place)).map(placeLabel);
    const also = [...new Set(alike)].filter((other) => other !== label).slice(0, 4);
    return also.length === 0
      ? { place }
      : {
          place,
          note: `More than one place has this name. If this is the wrong one, send one of these or a postcode: ${also.join('; ')}.`,
        };
  }
  for (const group of [named, others]) {
    const fitting = group
      .map((p) => ({ p, fits: wantedAreas.map((area) => areaFit(p, area)) }))
      .filter(({ fits }) => !fits.includes(0))
      .map(({ p, fits }) => ({ p, fit: fits.reduce((sum, fit) => sum + fit, 0) }))
      .sort((a, b) => b.fit - a.fit);
    if (fitting[0] !== undefined) return { place: fitting[0].p };
  }
  // "Reading, Berkshire": the open data knows only today's authorities, but there is one Reading.
  if (named.length === 1) return { place: named[0] };
  const choices = [...new Set((named.length > 0 ? named : others).map(placeLabel))].slice(0, 5);
  if (choices.length === 0) return { place: undefined };
  throw new LocationError(
    'not_found',
    `Could not tell which place that is. Send one of these, a postcode, or lat and lon: ${choices.join('; ')}.`,
  );
}
