# Operations

Running the live service: how to tell it's healthy, what each failure looks like, and the
gotchas already hit. Setup from scratch is in `docs/deploy.md`.

## Is it healthy?

| Check                          | Healthy                                                    |
| ------------------------------ | ---------------------------------------------------------- |
| `GET /healthz`                 | `{"status":"ok","version":...,"revision":"<git sha>"}`     |
| `GET /healthz/data`            | 200 `{"status":"ok","asOf":...}`; 503 `stale` or `loading` |
| `get_data_status` tool         | `collector.ok: true`, `lastRun` within ~5 minutes          |
| Deploy workflow on `main`      | green, `head_sha` = the merge commit                       |
| App Insights availability test | passing (it calls `/healthz/data`; failing emails)         |

`/healthz/data` turns 503 once the snapshot is over 20 minutes old (`STALE_AFTER_MS`), which is
also when answers get `dataStale: true`. That is the only alert, and it covers a stopped
collector as well as a down server.

Cloud sandboxes (Claude Code on the web, project threads) can't reach the custom domain, so
check from the owner's machine, through a connected MCP client (`get_data_status`), or against
the `*.azurewebsites.net` host if it answers.

## Collector errors (`get_data_status` → `collector.error`)

| Error          | Meaning and fix                                                                                                                                                                                            |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `config`       | Fuel Finder client id/secret missing, or the Key Vault reference didn't resolve. Re-run `setup.sh` with `FUEL_FINDER_CLIENT_ID` and `FUEL_FINDER_CLIENT_SECRET`; it refreshes the references and restarts. |
| `auth`         | Fuel Finder refused the credentials. Check them on the developer portal, re-run `setup.sh`.                                                                                                                |
| `rate_limited` | 429 from Fuel Finder. Should not happen with one serial client; check nothing else uses the creds.                                                                                                         |
| `upstream`     | Unreachable, unreadable answer, or a full load with zero stations or prices. Likely a Fuel Finder outage or schema change: see below.                                                                      |
| `storage`      | Blob or Table storage failed (often a role assignment, or the shared account changed in `mcp-platform`).                                                                                                   |
| `internal`     | A bug. Read the collector's logs (Log Analytics, `FunctionAppLogs`).                                                                                                                                       |

A failed run changes nothing: the snapshot and cursors stay put and the next run retries the
same window. Tools keep serving the last good snapshot.

## When Fuel Finder changes its schema

It has before (Feb 2026: wrappers removed, a timestamp added, end-of-data switched to 404, a
field removed). Symptoms: `upstream` errors, or `rejectedPrices` climbing in the collector's
`collector run` log line.

1. Get a real sample of the new shape (from the owner's machine; the developer portal returns
   403 to cloud sandboxes).
2. Loosen `src/fuel/upstream.ts` (keep everything but `node_id` optional), adapt
   `src/fuel/merge.ts`, and add the sample, trimmed and anonymised, to `test/fuel/` tests.
3. Note the change in `docs/fuel-finder-api.md`.

## Gotchas already hit

- **Re-running `setup.sh`.** Always pass `PLAN_ID` and `CUSTOM_DOMAIN`. Without the domain,
  `PUBLIC_URL` goes back to the azurewebsites host, the OAuth issuer changes and every client's
  sign-in breaks. `HOME_LOCATION`, `DEFAULT_FUEL` and `OAUTH_REDIRECT_URIS` are kept from the live
  app when unset.
- **Key Vault references cache failures.** If an app setting referenced a secret before it
  existed, App Service caches "secret not found" for up to a day, and a restart doesn't clear
  it. `setup.sh` calls the `configreferences/appsettings/refresh` API before restarting; do the
  same by hand if you write a secret another way.
- **Extra OAuth clients.** Claude's and ChatGPT's callbacks and loopback are built in. Any other
  client (for example Meta's Muse, `https://agent.meta.ai/api/hatch/oauth/callback`) needs its
  exact callback in `OAUTH_REDIRECT_URIS` (comma-separated, then re-run `setup.sh` or set the app
  setting); otherwise `/register` returns 400 and the client shows a vague error.
- **Role assignments only from `setup.sh`.** The GitHub deploy identity has Website Contributor
  on the two sites only. Never give it `roleAssignments/write` or User Access Administrator,
  even to "fix" a deploy; run `setup.sh` as an Owner instead.
- **ghcr package must be public.** App Service pulls without credentials. The Deploy workflow
  checks and says how to fix it.
- **Function logs.** The collector's logger writes JSON lines to stdout and only the run summary
  goes through `context.log`. The Functions host may file stdout as Information while
  `collector/host.json` defaults to Warning, so if "collector run failed" lines don't show in
  `FunctionAppLogs`, check the log levels there (unverified).

## Decisions on the 2026-12 code review

The whole-codebase review's findings were fixed in #4, except one, skipped on purpose:

- **Per-secret Key Vault scoping** (each identity reading only its own secrets). Scoping the
  role assignments to individual secrets fails on a first deploy, because the secrets don't
  exist until `setup.sh` writes them after the Bicep run. Both identities keep vault-wide
  Key Vault Secrets User on this app's own vault. Revisit only with a way to create the secrets
  first.

Still unverified from that review: which time zone `effective-start-timestamp` uses and whether
it filters on effective or submission time (the 65-minute overlap and the daily full resync cover
both), and whether a transient 404 mid-crawl can shorten a full station load (no shrink guard).

## Rolling back

Revert with a PR (it deploys like any merge), or for an immediate fix point the web app at an
older image (`ghcr.io/adamayoung/fuel-mcp:<sha>`; every commit's image is kept) in the portal's
Deployment Center. The collector has no image: redeploy it by re-running Deploy on an older
commit (`workflow_dispatch` deploys the branch head, so revert first).
