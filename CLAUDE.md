# CLAUDE.md

Read-only MCP server for UK fuel prices from the government Fuel Finder API, served over the MCP
Streamable HTTP transport, plus a timer-triggered Azure Function (the collector) that polls Fuel
Finder and records price history. TypeScript, ESM, Node >= 22, `@modelcontextprotocol/server` v2,
Express 5, zod 4, vitest, `@azure/data-tables`, `@azure/storage-blob`, `@azure/functions` v4.
Modelled on `adamayoung/tv-mcp` (auth, audit, infra). `README.md` has the user docs,
`docs/architecture.md` how the pieces fit, `docs/deploy.md` the Azure setup,
`docs/operations.md` the runbook and known gotchas, `docs/fuel-finder-api.md` the upstream quirks.

## Commands

```sh
npm ci
npm run check        # typecheck + lint + format:check + tests. THE gate: run before every commit/PR
npm test             # vitest only; `npx vitest run test/tools` for one area
npm run format       # prettier --write (format:check fails otherwise)
npm run dev          # tsx watch src/index.ts on 0.0.0.0:3000
npm run build        # tsc -> dist/ and the collector bundle -> collector/dist/
collector/package.sh # the collector's deployment zip
```

CI (`.github/workflows/ci.yml`, workflow `CI`) runs check + build on Node 22 and 24, checks the
collector bundle registers its `collect` timer, and builds and starts the Docker image
(`/healthz` must report the commit). `infra.yml` lints Bicep and the shell scripts when they
change. `deploy.yml` runs after CI passes on `main`: pushes `ghcr.io/adamayoung/fuel-mcp:<sha>`,
zip-deploys the collector and points the web app at the image. Merging to `main` is a production
deploy.

## Non-negotiable rules

1. **Read-only.** Every tool registers with `READ_ONLY` (`src/tools/result.ts`). The server
   never calls Fuel Finder: only the collector does, so one client owns the rate limit
   (30/min, one in flight, `REQUEST_SPACING_MS`) and the Fair Use 5-minute refresh.
2. **Secrets never logged or returned:** `FUEL_FINDER_CLIENT_SECRET`, Fuel Finder access tokens,
   `SIGN_IN_PASSPHRASE`, `OAUTH_TOKEN_KEY`. Fuel Finder's and Azure's error text is never passed
   through (`FuelFinderError`, `StorageError` carry our words). `no-console` is a lint error.
3. **No home location.** The server has no default place: every area tool needs a postcode,
   town or lat/lon, and `SERVER_INSTRUCTIONS` tells the assistant to pass the user's home or
   current location. Don't add one back. Places are never in an audit line. The repo is public:
   use placeholders (`TT1 1AA`, `fuel.example.com`), never a real postcode, domain, email or
   Azure resource id.
4. **Fair Use display rules.** Rank only by price, then price freshness, then distance (never brand). Never hide or alter prices or
   timestamps: show `priceLastUpdated` and `priceChangeEffective` verbatim. Every answer carries
   `envelope()` (`asOf`, `attribution`, `reportDiscrepancyUrl`).
5. **Defensive parsing.** Fuel Finder has broken its schema before. `src/fuel/upstream.ts`
   schemas make everything but `node_id` optional and pass unknown keys; records are parsed one
   by one. Prices go through `normalisePpl`. A full load with zero stations or zero prices is an
   error, never an empty country.
6. **History is change-only and idempotent.** Table keys are `PartitionKey = station id`,
   `RowKey = fuel|effective instant (UTC ISO)`, so replaying an overlap window rewrites the same
   rows. Fuel codes must match `FUEL_CODE` to be stored. History is written before the snapshot.
7. **Tests make no live calls.** `test/fuel/fakeFuelFinder.ts`, `test/fixtures.ts` (postcodes.io
   fake, `makeSnapshot()`) and `test/memoryStores.ts` stand in for everything.
8. **GitHub never grants roles.** The deploy identity has Website Contributor on the two sites
   and nothing else. Role assignments and Key Vault writes happen only in `infra/setup.sh`, run
   by an Owner on their own machine. Don't add infra steps to `deploy.yml`.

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
src/tools/       prices.ts, station.ts, history.ts, status.ts, shared.ts (location, envelope,
                 priceView, inputs), result.ts (READ_ONLY, runTool, jsonResult), index.ts
src/mcp/         server.ts (SERVER_INSTRUCTIONS; rate limit + audit wrapper), context.ts
src/auth, oauth  passphrase sign-in on the tv-mcp stateless OAuth server
src/http/app.ts  Express: /healthz (liveness + revision), /healthz/data (503 when data > 20 min
                 old; the uptime alert), POST /mcp
infra/           main.bicep (+ modules/sharedStorageAccess.bicep), setup.sh, custom-domain.sh
test/            mirrors src; test/tools/harness.ts connects an MCP client in memory
```

## How tools are built

- `server.registerTool('verb_noun', { title, description, inputSchema, annotations: READ_ONLY })`.
  The description says what it answers with example questions and which sibling tool to use
  instead. Reuse `locationInput`, `fuelInput`, `radiusInput` from `src/tools/shared.ts`;
  wrap the fields in `z.object({...})`, `.describe()` and bound every one. `createMcpServer`
  makes every input strict, so an argument a tool doesn't have is an error naming it, never
  dropped.
- Body is `runTool(context, name, async () => ...)` returning `jsonResult(data, details)`. Throw
  `ToolInputError('invalid' | 'not_found', ...)` for bad input; `runTool` maps every other
  error to our own words. Audit `details` are counts, never places or station ids.
- Read data with `context.fuel.data()` (the snapshot) and `context.history`; places with
  `resolveLocation()` and show them with `locationView()`. Prices go out through `priceView()`,
  answers spread `envelope()`.
- If the server's abilities change, update `SERVER_INSTRUCTIONS` and the README tools table.
- The `add-mcp-tool` skill has the full checklist.

## Style

- Prettier (single quotes, 100 cols) and typescript-eslint type-checked rules. `import type` for
  type-only imports and `.js` extensions on relative imports (NodeNext).
- `strict` + `noUncheckedIndexedAccess`: handle `undefined` from indexing instead of using `!`.
- Short doc comments explain why, not what. User-facing text is plain British English.
- TypeScript is pinned to `~6.0` because typescript-eslint doesn't support 7 yet. Don't bump it.

## Hosting

- The web app and the collector Function both run on the shared plan `asp-mcp-uksouth`, and
  the snapshot and history live in the shared storage account, both from `adamayoung/mcp-platform`
  (in `rg-mcp-shared`). This repo's container is `fuel`, tables `fuelPriceChanges` and
  `fuelDailyStats`; the identities have data roles on those only. Change the plan or account there.
- Everything else is in `rg-fuel-mcp`, created by `infra/setup.sh`. Deploy only ships code.
- Re-running `setup.sh` needs `PLAN_ID` and `CUSTOM_DOMAIN` set, or `PUBLIC_URL` reverts to the
  azurewebsites host and every client's sign-in breaks. See `docs/operations.md`.
- Cloud sandboxes can't reach the custom domain or the Fuel Finder developer portal (403). Check
  production through a connected MCP client or from the owner's machine.

## Workflow

Branch, PR against `main`, squash-merge once CI is green. `npm run check` before every push.
The `ship-pr` skill covers PR to production; `fuel-ops` covers diagnosing the live service.
