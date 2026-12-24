---
name: add-mcp-tool
description: Add or change a read-only MCP tool in fuel-mcp end to end, from the snapshot or history read through registration, tests, README, server instructions and npm run check.
---

# Add an MCP tool

Use this when adding a tool to one of the modules in `src/tools/`, a new tool module, or a new
input on an existing tool. Read `CLAUDE.md` first: the read-only, no-home-location and Fair Use
rules there are not optional.

## 0. Check it fits

- Tools only read: the in-memory snapshot (`context.fuel.data()`), the history tables
  (`context.history`) and postcodes.io (`context.postcodes`). A tool **never** calls Fuel
  Finder. If the answer needs data the snapshot doesn't hold, the change starts in the
  collector (`src/collector/collect.ts`, `src/fuel/merge.ts`, `Snapshot` in
  `src/fuel/types.ts`), and the snapshot shape must stay readable by the server version
  already deployed (the collector and server deploy separately).
- Check no existing tool answers the question with one more input. The model chooses tools from
  their descriptions, so near-duplicates make answers worse.
- Ranking is by price, then fresher price, then distance. Never by brand, and never filter out
  a price for looking odd (flag it instead).

## 1. Tests first (`test/tools/<module>.test.ts`)

Use `connect()` from `test/tools/harness.ts`. It runs the real MCP server in memory over
`makeSnapshot()` (`test/fixtures.ts`: a made-up town round `CENTRE`, stations `id(1)`…), the
postcodes.io fake and `MemoryHistory`. Extend the fixture snapshot rather than inventing a new
one, and use placeholder postcodes (`TT1 1AA`), never a real one. Cover:

- the result shape (`data`), including `asOf`, `attribution`, `reportDiscrepancyUrl`, and for
  prices `priceLastUpdated`, `priceChangeEffective`, `priceAgeDays` and `stale`;
- the no-location path: with no postcode or lat/lon the tool refuses and asks for the user's
  location (the server has no home location);
- error paths: unknown fuel, unknown station id (`not_found`), lat without lon, outside the UK,
  data still loading (`connect({ snapshot: null })`), history unavailable;
- the audit line (`audits(t.lines)`): counts only, no postcode or station id.

Move time with `connect({ now })`; `NOW` is fixed at 2026-12-09 12:00 UTC.
Iterate with `npx vitest run test/tools/<module>`.

## 2. Register the tool (`src/tools/<module>.ts`)

```ts
server.registerTool(
  'get_thing',
  {
    title: 'Short title',
    description:
      'What it returns. Answers "example question?" and "another one?". ' +
      'Not for <neighbouring case> (use <sibling_tool>).',
    inputSchema: z.object({
      ...locationInput,
      fuel: fuelInput.optional(),
      radiusMiles: radiusInput,
    }),
    annotations: READ_ONLY,
  },
  (args) =>
    runTool(context, 'get_thing', async () => {
      const data = context.fuel.data();
      const fuel = fuelFor(context, args.fuel);
      const location = await resolveLocation(context, args);
      // ...
      return jsonResult(
        { ...envelope(context, data), location: locationView(location), fuel, results },
        { count: results.length },
      );
    }),
);
```

- Shared pieces are in `src/tools/shared.ts`: `locationInput`, `fuelInput`, `radiusInput`,
  `STATION_ID`, `resolveLocation`, `locationView`, `fuelFor`, `envelope`, `priceView`,
  `stationSummary`. `.describe()` and bound every new field.
- Throw `ToolInputError` for bad input with a message that says what to do next. Anything else
  is mapped by `runTool`; never put upstream or Azure error text in a message.
- Prices go out through `priceView()` only, so timestamps stay verbatim and staleness is
  flagged the same way everywhere.
- A new module goes in `defaultToolModules` (`src/tools/index.ts`), in README order.

## 3. README and server instructions

- Add or update the row in the `README.md` tools table, in registration order, and any prose
  about defaults (radius, fuel, history). Nothing checks this automatically.
- If what the server can do changes, update `SERVER_INSTRUCTIONS` in `src/mcp/server.ts`: it is
  what clients read to pick tools.

## 4. Gate

```sh
npm run format && npm run check && npm run build
```

Then follow the `ship-pr` skill. In the PR, list the tool, say `npm run check` passed, and say
it was tested against fixtures only (the live service isn't reachable from cloud sandboxes).
After deploy, ask the owner to try it through a connected client, or call it yourself if this
session has the fuel MCP connector.
