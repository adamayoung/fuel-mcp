/**
 * A fake Fuel Finder: token endpoint plus paged /pfs and /pfs/fuel-prices, 500 records a page,
 * 404 past the end (and on page 1 of an incremental call with nothing new).
 */
export function fakeFuelFinder(options: { pageSize?: number } = {}) {
  const pageSize = options.pageSize ?? 500;
  const state = {
    stations: [] as unknown[],
    prices: [] as unknown[],
    /** Records an incremental call returns (both resources), or the full set when undefined. */
    changedStations: undefined as unknown[] | undefined,
    changedPrices: undefined as unknown[] | undefined,
    requests: [] as {
      method: string;
      path: string;
      query: Record<string, string>;
      auth?: string;
    }[],
    tokenStatus: 200,
    dataStatus: undefined as number | undefined,
    /** Answer the next N data calls with 401. */
    expireTokens: 0,
    tokensIssued: 0,
    /** Answer this batch with 404 the next `times` times, though it has records. */
    strayNotFound: undefined as { batch: number; times: number } | undefined,
  };
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

  const fetch = (input: string | URL | Request, init?: RequestInit): Promise<Response> =>
    Promise.resolve(answer(input, init));
  const answer = (input: string | URL | Request, init?: RequestInit): Response => {
    const url = new URL(input instanceof Request ? input.url : input);
    const headers = new Headers(init?.headers);
    state.requests.push({
      method: init?.method ?? 'GET',
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      auth: headers.get('authorization') ?? undefined,
    });
    if (url.pathname === '/api/v1/oauth/generate_access_token') {
      if (state.tokenStatus !== 200) return json({ success: false }, state.tokenStatus);
      const body = JSON.parse(init?.body as string) as { client_id: string; client_secret: string };
      if (body.client_secret !== 'secret-value') return json({ success: false }, 401);
      state.tokensIssued++;
      return json({
        success: true,
        data: {
          access_token: `token-${state.tokensIssued}`,
          token_type: 'Bearer',
          expires_in: 3600,
        },
        message: 'Operation successful',
      });
    }
    if (state.expireTokens > 0) {
      state.expireTokens--;
      return json({ success: false }, 401);
    }
    if (state.dataStatus !== undefined) return json({ success: false }, state.dataStatus);
    const incremental = url.searchParams.has('effective-start-timestamp');
    let records: unknown[];
    if (url.pathname === '/api/v1/pfs') {
      records = incremental ? (state.changedStations ?? []) : state.stations;
    } else if (url.pathname === '/api/v1/pfs/fuel-prices') {
      records = incremental ? (state.changedPrices ?? []) : state.prices;
    } else {
      return json({}, 404);
    }
    const batch = Number(url.searchParams.get('batch-number'));
    if (state.strayNotFound?.batch === batch && state.strayNotFound.times > 0) {
      state.strayNotFound.times--;
      return json({ success: false }, 404);
    }
    const page = records.slice((batch - 1) * pageSize, batch * pageSize);
    return page.length === 0 ? json({ success: false }, 404) : json(page);
  };
  return { fetch: fetch satisfies typeof globalThis.fetch, state };
}

export const nodeId = (n: number) => n.toString(16).padStart(64, 'a');

export function rawStation(n: number, overrides: Record<string, unknown> = {}) {
  return {
    node_id: nodeId(n),
    trading_name: `FORECOURT ${n}`,
    brand_name: 'BRAND',
    public_phone_number: null,
    temporary_closure: false,
    permanent_closure: null,
    permanent_closure_date: null,
    is_motorway_service_station: false,
    is_supermarket_service_station: n % 2 === 0,
    location: {
      address_line_1: `${n} ROAD, TOWN, TT1 ${n % 10}AB`,
      address_line_2: '',
      city: 'TOWN',
      country: 'ENGLAND',
      county: null,
      postcode: `TT1 ${n % 10}AB`,
      latitude: 52.6 + n / 1000,
      longitude: -0.7,
    },
    amenities: ['car_wash'],
    opening_times: {
      usual_days: {
        monday: { open: '06:00:00', close: '22:00:00', is_24_hours: false },
      },
      bank_holiday: {
        type: 'bank holiday',
        open_time: '00:00:00',
        close_time: '00:00:00',
        is_24_hours: false,
      },
    },
    fuel_types: ['E10', 'B7_STANDARD'],
    ...overrides,
  };
}

export function rawPrices(
  n: number,
  prices: Record<string, number | string>,
  at = '2026-12-09T07:00:00.000Z',
) {
  return {
    node_id: nodeId(n),
    trading_name: `FORECOURT ${n}`,
    public_phone_number: null,
    fuel_prices: Object.entries(prices).map(([fuel_type, price]) => ({
      fuel_type,
      price,
      price_last_updated: at,
      price_change_effective_timestamp: at,
    })),
  };
}
