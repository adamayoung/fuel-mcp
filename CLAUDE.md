# CLAUDE.md

Read-only MCP server for UK fuel prices from the government Fuel Finder API, served over the MCP
Streamable HTTP transport, plus a timer-triggered Azure Function (the collector) that polls Fuel
Finder and records price history. TypeScript, ESM, Node >= 22, `@modelcontextprotocol/sdk`,
Express 5, zod 4, vitest, `@azure/data-tables`, `@azure/storage-blob`, `@azure/functions` v4.
Modelled on `adamayoung/tv-mcp` (auth, audit, infra). `README.md` has the user docs,
`docs/deploy.md` the Azure setup, `docs/fuel-finder-api.md` the upstream quirks.

## Commands

```sh
npm ci
npm run check        # typecheck + lint + format:check + tests. THE gate: run before every commit/PR
npm run format       # prettier --write
npm run dev          # tsx watch src/index.ts on 0.0.0.0:3000
npm run build        # tsc -> dist/ and the collector bundle -> collector/dist/
collector/package.sh # the collector's deployment zip
```

## Non-negotiable rules

1. **Read-only.** Every tool registers with `READ_ONLY` (`src/tools/result.ts`). The server
   never calls Fuel Finder: only the collector does, so one client owns the rate limit
   (30/min, one in flight, `REQUEST_SPACING_MS`) and the Fair Use 5-minute refresh.
2. **Secrets never logged or returned:** `FUEL_FINDER_CLIENT_SECRET`, Fuel Finder access tokens,
   `SIGN_IN_PASSPHRASE`, `OAUTH_TOKEN_KEY`. Fuel Finder's and Azure's error text is never passed
   through (`FuelFinderError`, `StorageError` carry our words). `no-console` is a lint error.
3. **`HOME_LOCATION` is personal.** Never in a tool result (answers say "home"), log line,
   audit line, test fixture or commit. The repo is public: use placeholders.
4. **Fair Use display rules.** Rank only by price, then price freshness, then distance (never brand). Never hide or alter prices or
   timestamps: show `priceLastUpdated` and `priceChangeEffective` verbatim. Every answer carries
   `envelope()` (`asOf`, `attribution`, `reportDiscrepancyUrl`).
5. **Defensive parsing.** Fuel Finder has broken its schema before. `src/fuel/upstream.ts`
   schemas make everything but `node_id` optional and pass unknown keys; records are parsed one
   by one. Prices go through `normalisePpl`. A full load with zero stations is an error, never an
   empty country.
6. **History is change-only and idempotent.** Table keys are `PartitionKey = station id`,
   `RowKey = fuel|effective timestamp`, so replaying an overlap window rewrites the same rows.
   History is written before the snapshot.
7. **Tests make no live calls.** `test/fuel/fakeFuelFinder.ts`, `test/fixtures.ts` (postcodes.io
   fake) and `test/memoryStores.ts` stand in for everything.

## Layout

```
src/fuel/        client.ts (Fuel Finder: token, paging, spacing), upstream.ts (raw schemas),
                 merge.ts (raw -> our model, price merge and diff), types.ts (Snapshot),
                 normalise.ts, store.ts (server's in-memory snapshot, ETag polling), geo, hours,
                 stats, time (Europe/London), fuelTypes.ts (codes, aliases)
src/collector/   collect.ts (one run: pull, diff, history, daily stats, snapshot),
                 function.ts (Azure Functions timer entry; bundled by collector/build.mjs)
src/storage/     types.ts (SnapshotStore, HistoryStore), azure.ts (Blob + Table, managed
                 identity), file.ts (local snapshot file), config.ts (shared env parsing)
src/location/    postcodes.ts (postcodes.io: postcode, outcode, place -> lat/lon, cached a day)
src/tools/       prices.ts, station.ts, history.ts, status.ts, shared.ts (location, envelope)
src/auth, oauth  passphrase sign-in on the tv-mcp stateless OAuth server
infra/           main.bicep (+ modules/sharedStorageAccess.bicep), setup.sh, custom-domain.sh
```

## Hosting

- The web app and the collector Function both run on the shared plan `asp-mcp-uksouth`, and
  the snapshot and history live in the shared storage account, both from `adamayoung/mcp-platform`
  (in `rg-mcp-shared`). This repo's container is `fuel`, tables `fuelPriceChanges` and
  `fuelDailyStats`; the identities have data roles on those only. Change the plan or account there.
- Everything else is in `rg-fuel-mcp`, created by `infra/setup.sh`. Deploy only ships code.

## Workflow

Branch, PR against `main`, squash-merge once CI is green. `npm run check` before every push.
