# Architecture

How data gets from Fuel Finder to a tool answer, where each rule in `CLAUDE.md` is enforced, and
which file to open when you change it. User-facing behaviour is in `README.md`, deployment in
`docs/deploy.md`, running it in `docs/operations.md`.

## Two processes, one storage account

```
Fuel Finder ──(collector only, serial, 2.1 s apart)──> collector Function (timer, every 5 min)
                                                         ├─ fuelPriceChanges table (a row per change)
                                                         ├─ fuelDailyStats table (once a UK day)
                                                         ├─ fuel/snapshot.json.gz (every station + price)
                                                         └─ fuel/collector-status.json (last run)
MCP client ──POST /mcp, OAuth──> web app ── polls the snapshot blob every minute (ETag) ──┘
                                   └─ postcodes.io for postcode / outcode / town -> lat, lon
```

- The web app never calls Fuel Finder and never writes storage. Its identity has read-only data
  roles; the collector's has write roles. Both are on the `fuel` container and the two tables in
  the shared account only (`infra/modules/sharedStorageAccess.bicep`).
- The two share code (`src/fuel`, `src/storage`) but are built separately: `tsc` for the server
  image, `collector/build.mjs` (esbuild) for the Function's single-file bundle.

## One collector run (`src/collector/collect.ts`)

1. Read the previous snapshot (with its ETag).
2. Decide the mode. **Full** if there is no snapshot or the last full load is 24 h old: every
   station and every price, batch by batch until a 404 (asked for twice if the batch before it
   was full, so a stray 404 can't pass for the end). Otherwise **incremental**: prices since
   the last cursor minus a 65-minute overlap (Fuel Finder doesn't say which zone
   `effective-start-timestamp` is in), and stations hourly the same way.
3. Parse each record on its own (`parseEach`, `src/fuel/upstream.ts`): a bad record is counted
   as rejected, never fatal. `mergePrices` (`src/fuel/merge.ts`) normalises pence, keeps the
   newest report per fuel, and drops fuel codes that don't match `FUEL_CODE`. A descriptive
   field of the wrong type is read as missing; a rejected forecourt keeps its last good record.
4. A full load with zero stations or zero prices, or over 10% fewer than the last one, throws:
   the last snapshot keeps being served. A shrunken load is believed once the full load is 6 hours
   overdue (`SHRINK_GRACE_MS`), so a real drop can't stop the collector for good.
   On a full load, fuels a forecourt stopped reporting are dropped; only fuels whose record was
   unreadable keep their last good price.
5. `diffPrices` against the previous snapshot gives the changes. Each becomes a
   `fuelPriceChanges` row: partition = station id, row key = `fuel|UTC instant`, where the
   instant is the effective time, else the updated time, else just after the previous
   snapshot's time. Same input, same key, so replays upsert rather than duplicate.
6. Once a UK day, write yesterday's min / p25 / median / max per postcode area and for the UK
   to `fuelDailyStats` (partition = area).
7. Write the snapshot with the ETag from step 1 (a concurrent writer fails rather than
   overwrites), then the status blob. A failure anywhere before this leaves snapshot and cursors
   untouched, so the next run retries the same window.

The Function host makes timer runs a singleton. `function.ts` writes `error: "config"` to the
status blob when credentials are missing or a Key Vault reference didn't resolve, and fails the
invocation on any failed run.

## One tool call

```
POST /mcp ─> request log ─> ALLOWED_HOSTS ─> bearer auth (sealed OAuth token) ─> express.json
         ─> ToolContext (session, fuel store, history, postcodes, defaults, logger)
         ─> createMcpServer: every registerTool wrapped with the per-account limiter + one audit line
         ─> tool handler inside runTool(): errors mapped to our own words
```

- Stateless: a new `McpServer` and transport per request (`src/http/app.ts`).
- Two protocol generations on one endpoint. Requests in the 2026-07-28 protocol go to the SDK's
  `createMcpHandler`; everything else goes to the older transport, which answers 2025-era clients
  in plain JSON. The tools, limits and audit lines are the same.
- The OAuth router comes from `@modelcontextprotocol/server-legacy`, a frozen copy of the v1 SDK's:
  v2 has no other. Its error classes only work with its router, so don't swap them for the
  `OAuthError` in `@modelcontextprotocol/server`.
- `FuelStore` (`src/fuel/store.ts`) holds the parsed snapshot in memory and re-reads the blob
  only when its ETag changes. Before the first load, tools answer "still loading"; when storage
  is down, the last good snapshot keeps serving.
- Distances are haversine on the snapshot (`src/fuel/geo.ts`); Fuel Finder has no location
  search.

## Where the rules live

| Rule (CLAUDE.md)       | Enforced in                                                                                    |
| ---------------------- | ---------------------------------------------------------------------------------------------- |
| Read-only              | `READ_ONLY` in `src/tools/result.ts`; no write methods on the server's stores                  |
| Secrets                | `FuelFinderError` / `StorageError` messages; `src/util/logger.ts`; `no-console` lint           |
| No home location       | `resolveLocation` in `src/tools/shared.ts` refuses a call with no place; `SERVER_INSTRUCTIONS` |
| Fair Use display       | `envelope()`, `priceView()`, ranking in `src/tools/prices.ts`                                  |
| Defensive parsing      | `src/fuel/upstream.ts`, `normalisePpl`, the zero and shrink guards in `collect.ts`             |
| History idempotent     | row keys in `collect.ts` and `src/storage/azure.ts`; history before snapshot                   |
| No live calls in tests | `test/fuel/fakeFuelFinder.ts`, `test/fixtures.ts`, `test/memoryStores.ts`                      |

## Display semantics worth knowing

- **Freshness.** Every price carries `priceAgeDays` from `priceLastUpdated` (else the effective
  time). Over 72 hours it gets `stale: true` and a note that it "may still be correct": rural
  forecourts often hold a price for days. Whole-dataset staleness is separate: `dataStale` in the
  envelope and `/healthz/data` once the snapshot is over 20 minutes old.
- **Ranking.** Price, then fresher price, then distance. Never brand.
- **Area history** (`get_price_history` without a station): rebuilt from the change rows of up
  to 40 nearest forecourts in the radius, and only from the first day on which every one of them
  has a known price, so a forecourt joining the figures can't look like a price move. Each day
  has the closing min, median and max, the intraday low and high (the price carried over from the
  day before included), and `stationsChanged`, which counts a forecourt that changed and changed
  back. A change that reverses between two collector runs is never recorded. The UK median is
  today's (`ukMedianPplNow`), never a backfilled history.

## Testing

- `test/tools/harness.ts` `connect()` builds the real MCP server over an in-memory transport with
  `makeSnapshot()` (a made-up town round `CENTRE`), the postcodes.io fake and `MemoryHistory`.
  `PLACE` is a placeholder postcode next to the fixtures' town; pass it (`{ postcode: PLACE }`)
  to any tool that needs a place, since the server has no home location.
- `test/fuel/collect.test.ts` drives `collect()` against `fakeFuelFinder()` and
  `MemorySnapshots` / `MemoryHistory`, with a fake clock for full / incremental / daily stats.
- `NOW` in `test/fixtures.ts` is fixed (2026-12-09 12:00 UTC); pass `now` to move time.
