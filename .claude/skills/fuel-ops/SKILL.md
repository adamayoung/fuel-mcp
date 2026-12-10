---
name: fuel-ops
description: Diagnose the live fuel-mcp service - stale or missing prices, collector errors, sign-in or client connection failures, Key Vault and setup.sh problems - and decide what to fix and who must run it.
---

# Diagnose the live service

Use when someone says prices look old, a tool says "still loading" or "unavailable", a client
can't connect or sign in, or after an infra change. `docs/operations.md` is the reference; this
is the order to work in.

## What you can reach from where

- **Cloud sandbox** (Claude Code on the web, project threads): GitHub via `gh api`, the fuel MCP
  connector if the session has it. Not the custom domain, not Azure, not the Fuel Finder portal.
- **Owner's Mac** (Remote Control or a local terminal): `curl` to the domain, `az` signed in as
  Owner, `infra/setup.sh`. Anything that changes Azure runs there, by the owner or with their
  go-ahead.

Never print or ask for secrets (Key Vault values, the passphrase, Fuel Finder credentials,
tokens), and never quote the user's postcode or location.

## 1. How stale, and since when

1. `get_data_status` (MCP): `asOf`, `dataStale`, `collector.lastRun`, `collector.ok`,
   `collector.error`.
2. Or from the owner's machine: `curl -s https://<domain>/healthz/data` and `/healthz`.
3. `gh api "repos/adamayoung/fuel-mcp/actions/runs?branch=main&per_page=5"`: did a deploy land
   just before it broke?

## 2. Read the collector error

| `collector.error` | Next step                                                                                                                                          |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `config`          | Credentials missing or Key Vault reference unresolved: owner re-runs `setup.sh` with the Fuel Finder creds (it refreshes references and restarts). |
| `auth`            | Fuel Finder refused the creds: owner checks them on the portal, then `setup.sh`.                                                                   |
| `upstream`        | Outage or schema change. Check `docs/fuel-finder-api.md`; get a real sample from the owner's machine, loosen `src/fuel/upstream.ts`, add a test.   |
| `storage`         | Role or account problem: check the shared account in `adamayoung/mcp-platform` and the `sharedStorageAccess` module.                               |
| `rate_limited`    | Something else is using the credentials, or spacing changed in `src/fuel/client.ts`.                                                               |
| `internal`        | A bug: owner pulls `FunctionAppLogs` for the `collect` function.                                                                                   |
| no collector info | The Function never wrote status: not deployed, not started, or storage unreachable.                                                                |

`dataStale` with `collector.ok: true` means the server can't read the new blob (web app
identity's role, or the server's polling): check the web app log stream.

## 3. Sign-in and client problems

- A client other than Claude, ChatGPT or Claude Code gets "something went wrong" adding the
  server: its callback isn't in `OAUTH_REDIRECT_URIS` (`/register` returns 400). Add the exact
  URI to the app setting or re-run `setup.sh` with it.
- Everyone signed out at once: `PUBLIC_URL` changed (a `setup.sh` re-run without
  `CUSTOM_DOMAIN`) or `oauth-token-key` was rotated. Re-run with `PLAN_ID` and `CUSTOM_DOMAIN`.
- Wrong passphrase only: it lives in Key Vault (`sign-in-passphrase`); the owner reads it with
  `az keyvault secret show`.

## 4. Fix and report

- Code fixes go through the `ship-pr` skill.
- Azure changes (secrets, app settings, roles) go through `infra/setup.sh` on the owner's
  machine. Never grant the GitHub deploy identity more rights to work round a failure.
- Report: what was wrong, since when, what was changed, and that `get_data_status` is healthy
  again (or what is still waiting on the owner).
