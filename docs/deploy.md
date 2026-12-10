# Deploying to Azure

## Shared pieces (adamayoung/mcp-platform)

- App Service plan `asp-mcp-uksouth` in `rg-mcp-shared`.
- Storage account tagged `purpose=mcp-shared-storage` in `rg-mcp-shared`, with this app's blob
  container `fuel` and tables `fuelPriceChanges` and `fuelDailyStats`. Shared-key access is off:
  everything signs in with managed identity.

## One-time setup

Signed in to the Azure CLI as a subscription Owner and the GitHub CLI as a repo admin:

```bash
PLAN_ID=$(az appservice plan show -g rg-mcp-shared -n asp-mcp-uksouth --query id -o tsv) \
CUSTOM_DOMAIN=fuel.example.com \
HOME_LOCATION="<your postcode>" \
FUEL_FINDER_CLIENT_ID=... FUEL_FINDER_CLIENT_SECRET=... \
  ./infra/setup.sh
```

It creates `rg-fuel-mcp` with:

| Resource                        | What for                                                        |
| ------------------------------- | --------------------------------------------------------------- |
| Web app `fuel-mcp-*`            | The MCP server container (ghcr.io), on the shared plan          |
| Function app `fuel-collector-*` | The collector, Node 22, on the shared plan, zip package         |
| Storage `stfuelfn*`             | The Functions host's own state (timer locks), identity access   |
| Key Vault `kv-fuel-mcp-*`       | OAuth key, sign-in passphrase, Fuel Finder client id and secret |
| Two managed identities          | App: read its secrets, read `fuel` data. Collector: write it    |
| Log Analytics, App Insights     | Logs, uptime test on `/healthz`, alert email                    |

Then make the ghcr package public once (the Deploy workflow says how if it isn't), and run the
**Deploy** workflow, or merge to `main`.

## Custom domain

Create the two DNS records `setup.sh` prints (not proxied: Cloudflare "DNS only"), then:

```bash
./infra/custom-domain.sh fuel.example.com
CUSTOM_DOMAIN=fuel.example.com PLAN_ID=... ./infra/setup.sh   # switches PUBLIC_URL to the domain
```

## Fuel Finder credentials

Register as an Information Recipient on the Fuel Finder developer portal (GOV.UK One Login).
Re-run `setup.sh` with `FUEL_FINDER_CLIENT_ID` and `FUEL_FINDER_CLIENT_SECRET` to store or
replace them; the collector restarts. Until then `get_data_status` shows the collector's
`error: "config"` (or `"auth"` when Fuel Finder refuses them), and `/healthz/data` fails.
