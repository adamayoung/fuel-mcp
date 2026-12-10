---
name: ship-pr
description: Take a fuel-mcp change from branch to production - npm run check, open the PR, wait for CI, squash-merge, and confirm the Deploy workflow shipped both the web app and the collector.
---

# Ship a PR

Use when a change is ready to go out. Merging to `main` deploys the web app **and** the
collector Function to production automatically, so only merge when the owner has said you may
(a standing permission counts).

## 1. Before pushing

```sh
npm run format && npm run check   # typecheck + lint + format:check + tests
npm run build                     # tsc and the collector bundle; CI builds both
```

- The repo is public. No real postcode, home location, domain, email, Azure resource name or id,
  subscription or tenant id in the diff, tests or PR text. Placeholders: `TT1 1AA`,
  `fuel.example.com`, `<rg>`, `<vault>`.
- Feature PRs don't touch `infra/` or `.github/workflows/` unless that is the point. Never give
  the deploy workflow new Azure rights (see CLAUDE.md rule 8).
- Collector changes: the new collector may write a snapshot the old server reads for a few
  minutes (and the reverse). Keep `Snapshot` changes additive.

## 2. Open the PR

Branch, commit, push, open against `main`. Title says what users get ("Show …", "Fix …"). Body:
what changed and why, `npm run check` passed, and what was not tested live.

## 3. CI

Checks on every PR: `check (22)`, `check (24)` (typecheck, lint, format, tests, build, collector
bundle registers its timer) and `image` (Docker build, `/healthz` reports the commit). `bicep`
runs only when `infra/` or `collector/*.sh` change. With only `gh api`:

```sh
gh api "repos/adamayoung/fuel-mcp/commits/<head sha>/check-runs" \
  --jq '.check_runs[] | [.name, .status, .conclusion] | @tsv'
```

On a failure, read the job log, fix it in a new commit and push. Never skip or disable a test.
Re-run only the failing tests locally while fixing.

## 4. Merge

When every check is green and the PR is mergeable:

```sh
gh api -X PUT "repos/adamayoung/fuel-mcp/pulls/<n>/merge" -f merge_method=squash
```

## 5. Deploy and verify

The merge runs CI on `main`, then `Deploy` (`workflow_run` after CI succeeds): push the image to
ghcr, zip-deploy the collector, point the web app at the image, wait for `/healthz` to report
the new revision.

```sh
gh api "repos/adamayoung/fuel-mcp/actions/workflows/deploy.yml/runs?branch=main&per_page=1" \
  --jq '.workflow_runs[0] | [.head_sha, .status, .conclusion, .html_url] | @tsv'
```

- `head_sha` should be the merge commit and the run green. The workflow's own health wait is
  the proof the new container is live; cloud sandboxes can't reach the custom domain to check
  it again.
- For collector changes, confirm a run after the deploy: `get_data_status` through a connected
  client shows `collector.ok: true` and a `lastRun` after the deploy time.
- Failures in "Check the image is public" or Azure login are setup problems, not code: report
  them to the owner (`docs/operations.md`) rather than editing the workflow.

Rolling back: see `docs/operations.md`.
