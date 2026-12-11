# Fuel MCP

A read-only [MCP](https://modelcontextprotocol.io) server for UK fuel prices, from the
government's [Fuel Finder](https://www.gov.uk/guidance/fuel-finder) scheme. Ask an assistant
"where's the cheapest diesel near me?", "is 139.9p good round here?" or "has petrol gone up this
week?". Served over Streamable HTTP with its own OAuth sign-in (a passphrase), so Claude (web,
desktop, mobile) and Claude Code can connect.

Contains public sector information licensed under the
[Open Government Licence v3.0](https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/).

## How it works

```
Fuel Finder API ──every 5 min──> collector (Azure Function, timer)
                                   ├─ history: a row per price change ──> Table storage
                                   └─ snapshot: every station + price ──> Blob storage
                                                                            │ polled, ETag
MCP clients ──OAuth──> fuel-mcp (App Service container) <───────────────────┘
                         └─ postcodes.io for postcode / town -> lat, lon
```

- The **collector** (`src/collector/`, deployed as a Function) is the only thing that calls Fuel
  Finder. Each run pulls what changed since the last run (with a 65-minute overlap), stations
  hourly, and everything once a day. It writes a history row only when a price actually changes,
  then saves the snapshot. Requests are serial and 2.1 s apart (Fuel Finder allows 30 a minute,
  one at a time). Once a UK day it writes the day's price spread per postcode area and for the UK.
- The **server** holds the snapshot in memory and re-reads it when the blob changes, so no tool
  call ever waits on Fuel Finder. Distances are computed locally (Fuel Finder has no location
  search).
- Prices are normalised (pounds and tenths of a penny become pence; anything outside 50p to
  500p is ignored, keeping the last good price). Both Fuel Finder timestamps are passed through
  unchanged, every price carries `priceAgeDays`, and one not updated for over 72 hours is
  flagged `stale` ("may still be correct": rural forecourts often hold a price for days).
  Equal prices rank the fresher one first, then the nearer.

## Tools

| Tool                   | Answers                                                          |
| ---------------------- | ---------------------------------------------------------------- |
| `get_cheapest_fuel`    | Cheapest forecourts for one fuel nearby, vs the local median     |
| `list_nearby_stations` | Forecourts nearby, nearest first, with all their prices          |
| `get_area_prices`      | Lowest, quartile, median and highest locally, plus the UK median |
| `get_station`          | One forecourt in full: address, prices, amenities, hours         |
| `get_price_history`    | A forecourt's price changes, or the daily spread within a radius |
| `get_data_status`      | How fresh the data is and whether the last refresh worked        |

Places are a postcode, outcode, town name or `lat`/`lon`. The server has no home location: the
assistant passes where the user is (their home or current location), and asks if it doesn't
know. Every tool that searches an area defaults to a 5-mile radius (`radiusMiles`,
up to 25). Area price history is rebuilt from the change rows of the forecourts in that radius, and only
covers days on which all of them have a known price, with `stationsChanged` per day and today's
UK median (`ukMedianPplNow`). Fuels are codes (`E10`, `E5`, `B7_STANDARD`, `B7_PREMIUM`, `B10`, `HVO`) or
names (petrol, diesel, super unleaded); the default is `DEFAULT_FUEL` (E10).

Every answer carries `asOf`, the licence `attribution` and a `reportDiscrepancyUrl`, as the Fuel
Finder Fair Use Policy asks. Results are ranked by price and distance only.

### Cards in Claude and ChatGPT

`get_cheapest_fuel`, `list_nearby_stations` and `get_station` link to an
[MCP Apps](https://modelcontextprotocol.io/specification/draft/extensions/apps) view
(`ui://fuel-mcp/station-cards.html`). Clients that support MCP Apps, such as Claude and ChatGPT,
show the answer as station cards: price, distance, address, when the forecourt last updated the
price (green today, amber once stale), whether it is open now, and a Directions link. The view is
one self-contained HTML page with no external requests. Other clients ignore it and read the
same JSON as before.

## Developing

[docs/architecture.md](docs/architecture.md) explains how the collector and server fit together.
`CLAUDE.md` has the rules for changes (also read by Claude Code, with skills in `.claude/skills/`).

## Running locally

```sh
npm ci
cp .env.example .env   # set OAUTH_TOKEN_KEY, SIGN_IN_PASSPHRASE and SNAPSHOT_FILE or STORAGE_ACCOUNT
npm run dev            # http://localhost:3000/mcp
npm run check          # typecheck, lint, format, tests
```

## Deploying

See [docs/deploy.md](docs/deploy.md), and [docs/operations.md](docs/operations.md) for running it. In short: the shared App Service plan and storage account
come from `adamayoung/mcp-platform`; `infra/setup.sh` (run once as an Owner) creates the rest;
merging to `main` ships the container and the collector.
