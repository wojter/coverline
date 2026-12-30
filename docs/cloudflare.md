# Cloudflare setup

One-time setup and operations for the Worker (architecture 3 and 9, decisions D4, D25, D26). Production runs on the **Workers Free** plan: one Worker serves the PWA and `/api/*`, and one EU SQLite Durable Object (`UserStore`) holds the data.

## 1. Worker and domain

1. Add your domain to Cloudflare (DNS managed by Cloudflare).
2. `worker/wrangler.jsonc` binds the Worker to `coverline.<domain>` as a Custom Domain (`routes`) and sets `CF_TEAM_DOMAIN` and `CF_ACCESS_AUD` (step 2).
3. Set the device token map (step 3) as a Worker secret, never in the repo:

   ```sh
   cd worker && npx wrangler secret put ALLOWED_SERVICE_TOKENS
   # <ios client id>.access=ios,<android client id>.access=android,<pc client id>.access=pc
   ```

4. Deploy through GitHub Actions (section 5), or by hand: `make build-web && cd worker && npx wrangler deploy`.

## 2. Access applications

Create these self-hosted applications under Zero Trust → Access → Applications.

**API** (`coverline.<domain>/api`)
- Policy: action **Service Auth**, include only the device tokens (step 3).
- Copy the application's **AUD tag** into `wrangler.jsonc` as `CF_ACCESS_AUD`.

**Shell** (`coverline.<domain>`, all paths)
- Policy: action **Bypass**, include everyone. It serves only the static PWA files, never data.
- Access evaluates the more specific path first, so `/api` stays protected.

**Health** (`coverline.<domain>/api/health`, optional, for monitoring)
- Policy: action **Bypass**, include everyone. `/api/health` returns only `ok` and the version header, no data.

Turn on **strict service token auth** in the Access settings. Without it, a request with any valid Access token is accepted.

`CF_TEAM_DOMAIN` is `https://<team>.cloudflareaccess.com` (Zero Trust → Settings → Custom pages). It must match the JWT `iss`.

## 3. Service tokens (one per device)

Zero Trust → Access → Service auth → **Create service token**, one each:

| Name | Device |
|---|---|
| `coverline-ios` | iPhone |
| `coverline-android` | Android phone |
| `coverline-pc` | PC |

For each token:
- Duration: **1 year** (or `forever`; each token stays revocable on its own).
- Keep the Client ID and Client Secret. The secret is shown once.
- Enable the expiration alert (Notifications, 30 days before expiry).

The label in `ALLOWED_SERVICE_TOKENS` is what the app shows as the device. Tokens that are not listed are rejected by the Worker even if Access accepts them.

Each device pastes `<client_id>:<client_secret>` once on the connect screen. On iOS, do this inside the installed app, not in Safari.

## 4. Check

- `https://coverline.<domain>/` → 200 (the shell).
- `https://coverline.<domain>/api/me` without a token → 401 or 403.
- `https://coverline.<domain>/api/me` with the `CF-Access-Client-Id` and `CF-Access-Client-Secret` headers of a token → 200 and `{"device": "<label>"}`.

## 5. GitHub Actions

- **PR checks (`.github/workflows/ci.yml`):** `make check` and `wrangler deploy --dry-run` on every pull request.
- **Release (`.github/workflows/deploy.yml`):** on push to `master`, or manually from any branch (**Actions → Release → Run workflow**).
  - Picks the next SemVer tag (`patch` by default; `minor`/`major` or an explicit `version` on manual runs). Other branches get `vX.Y.Z-<branch>.<sha>`.
  - The same version goes to the Git tag and GitHub Release, the Worker version (`--tag`, `--message`) and the `X-App-Version` header on `/api/health`.
  - Every run deploys to production, also from a branch. Uncheck `create_release` to skip the GitHub Release.

- **Dependency updates (`.github/dependabot.yml`):** monthly grouped pull requests (D28). Turn on **Settings → Code security → Dependabot alerts** and **Dependabot security updates** once; they work without the schedule.

Repository secrets (Settings → Secrets and variables → Actions):
- `CLOUDFLARE_API_TOKEN`: **Edit Cloudflare Workers**, plus **Zone → Workers Routes: Edit** for the Custom Domain.
- `CLOUDFLARE_ACCOUNT_ID`: your Cloudflare account ID.

Optional repository variable `HEALTH_URL` = `https://coverline.<domain>/api/health`: after each deploy the workflow checks `200 ok` and the expected `X-App-Version` (needs the Health Access app).

## 6. Monitoring

- **Logs:** `observability` in `wrangler.jsonc` enables Workers Logs in the dashboard (events only, no field values, A8).
- **Self-healing:** `UserStore` calls `ctx.abort()` on an unexpected storage error, so the runtime starts a fresh instance on the same durable SQLite.
- **Agents (MCP):** `.devin/mcp_config.json` connects coding agents to the Cloudflare API MCP server (`https://mcp.cloudflare.com/mcp`, OAuth on first use). Grant at least **Workers Observability** and **Workers Scripts: Read**. Through it an agent can query the Worker logs (`workers/observability/telemetry/query`, filter `$metadata.service = coverline`), list detected issues and check deployments. Logs hold events only, never field values (A8).
- **Uptime:** point a free monitor (UptimeRobot or Better Stack, 5-minute interval) at `https://coverline.<domain>/api/health`, expecting HTTP `200` and body `ok`.

## 7. Backup and restore

- The Durable Object keeps 30 days of point-in-time recovery.
- Keep your own copies of the JSON export (Settings → Data, or `GET /api/export.json`). It holds the full dataset and history.

Restore an export into an **empty** database (for example after the Durable Object was reset). `/api/import` refuses a database that already has data (`409`):

```sh
# 1. Enable /api/import with a one-time random secret
SECRET=$(openssl rand -hex 24)
printf '%s' "$SECRET" | (cd worker && npx wrangler secret put IMPORT_SECRET)

# 2. Load the export (Access needs a device token for /api)
curl -fsS -X POST "https://coverline.<domain>/api/import" \
  -H "CF-Access-Client-Id: <client id>" -H "CF-Access-Client-Secret: <client secret>" \
  -H "Content-Type: application/json" -H "X-Import-Secret: $SECRET" \
  --data-binary @coverline-YYYY-MM-DD.json

# 3. Disable /api/import again (returns 404 once unset)
cd worker && npx wrangler secret delete IMPORT_SECRET
```

Devices pick up the restored data on their next sync and re-apply their unsent changes.

## 8. Revoking a device

Zero Trust → Access → Service auth → revoke that token. Its data is not deleted. The device shows the token banner on its next sync.

## 9. Rollback to the old Docker setup

The tag `docker-final` holds the last version with the Python server, Docker Compose and the Cloudflare Tunnel (D26), including its own setup notes.
