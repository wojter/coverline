# Cloudflare setup

Steps for the tunnel and Access (architecture 3, decision D4). Do them once, in this order. The server has no published ports: all traffic arrives through the tunnel.

## 1. Domain and tunnel

1. Add your domain to Cloudflare (DNS managed by Cloudflare).
2. Zero Trust → Networks → Tunnels → **Create a tunnel** → Cloudflared. Name it `coverline`.
3. Copy the tunnel token into `.env` as `TUNNEL_TOKEN`.
4. Add a public hostname:
   - Subdomain `coverline`, domain `<your domain>`
   - Service: `HTTP`, URL `app:8000` (the compose service name)

## 2. Access applications

Create two self-hosted applications under Zero Trust → Access → Applications.

**API** (`coverline.<domain>/api`)
- Application domain: `coverline.<domain>`, path `/api`.
- Policy: action **Service Auth**, include only the three device tokens (step 3).
- Copy the application's **AUD tag** into `.env` as `CF_ACCESS_AUD`.

**Shell** (`coverline.<domain>`)
- Application domain: `coverline.<domain>`, all paths.
- Policy: action **Bypass**, include everyone. It serves only the static PWA files, never data.
- Access evaluates the more specific path first, so `/api` stays protected.

Turn on **strict service token auth** in the Access settings. Without it, a request with any valid Access token is accepted.

Set `CF_TEAM_DOMAIN` in `.env` to `https://<team>.cloudflareaccess.com` (Zero Trust → Settings → Custom pages, team domain). It must match the JWT `iss`.

## 3. Service tokens (one per device)

Zero Trust → Access → Service auth → **Create service token**, one each:

| Name | Device |
|---|---|
| `coverline-ios` | iPhone |
| `coverline-android` | Android phone |
| `coverline-pc` | PC |

For each token:
- Duration: **1 year**.
- Keep the Client ID and Client Secret. The secret is shown once.
- Enable the expiration alert (Notifications, 30 days before expiry).

Map each Client ID to a device label in `.env`:

```
ALLOWED_SERVICE_TOKENS=<ios client id>.access=ios,<android client id>.access=android,<pc client id>.access=pc
```

The label is what the app shows as the device. Tokens that are not listed are rejected by the server even if Access accepts them.

Each device pastes `<client_id>:<client_secret>` once on the connect screen. On iOS, do this inside the installed app, not in Safari.

## 4. Start and check

```sh
mkdir -p data && sudo chown 10001:10001 data   # the container user writes the database here
docker compose up -d --build
docker compose ps                              # app must be "healthy"
```

Through the tunnel:
- `https://coverline.<domain>/` → 200 (the shell).
- `https://coverline.<domain>/api/me` without a token → 401 or 403.
- `https://coverline.<domain>/api/me` with `CF-Access-Client-Id` and `CF-Access-Client-Secret` headers from a token → 200 and `{"device": "<label>"}`.

## 5. Revoking a device

Zero Trust → Access → Service auth → revoke that token. Its data is not deleted. The device shows the token banner on its next sync.

---

## 6. Cloudflare Workers hosting (D25, Stage 1)

Replaces Docker + `cloudflared` with a single TypeScript Worker (`worker/`) + Workers Static Assets + one EU SQLite Durable Object (`UserStore`) on the **Workers Free** plan ($0/mo). The Access apps and device tokens from sections 2–3 stay unchanged.

### 6.1 Worker secret and first deploy

Set the device token map as a Worker secret (never commit it):

```sh
cd worker && npx wrangler secret put ALLOWED_SERVICE_TOKENS
# paste the same value as in .env: <ios>.access=ios,<android>.access=android,...
```

Build the frontend and deploy to `workers.dev` first (leaves `coverline.<domain>` untouched):

```sh
make build-web
cd worker && npx wrangler deploy
```

### 6.2 One-time data migration (read-only on `data/coverline.db`)

`worker/scripts/export_sqlite.py` never writes to `./data/coverline.db`.

```sh
# 1. Enable /api/import temporarily with a one-time random secret
SECRET=$(openssl rand -hex 24)
printf '%s' "$SECRET" | (cd worker && npx wrangler secret put IMPORT_SECRET)

# 2. Export local SQLite (including full history) and import into the empty Durable Object
python3 worker/scripts/export_sqlite.py ./data/coverline.db \
  | curl -fsS -X POST "https://<worker-url>/api/import" \
      -H "Content-Type: application/json" \
      -H "X-Import-Secret: $SECRET" \
      --data-binary @-

# 3. Disable /api/import immediately (returns 404 once unset)
cd worker && npx wrangler secret delete IMPORT_SECRET
```

Verify row counts via `GET /api/export.json` before switching DNS.

### 6.3 Zero-downtime cutover to `coverline.<domain>`

1. Remove the old tunnel public hostname / DNS CNAME for `coverline.<domain>`.
2. Add the Custom Domain route in `worker/wrangler.jsonc`:
   ```jsonc
   "routes": [{ "pattern": "coverline.<domain>", "custom_domain": true }]
   ```
3. Deploy (`cd worker && npx wrangler deploy`). Existing phones reconnect with no token changes.
4. Rollback: remove `routes`, restore the tunnel public hostname, and run `docker compose up -d` from `master` (your `./data/coverline.db` is untouched).

### 6.4 GitHub Actions: PR checks and versioned releases

- **PR checks (`.github/workflows/ci.yml`):** runs automatically on every pull request — executes `make check` and `wrangler deploy --dry-run`.
- **Releases (`.github/workflows/deploy.yml`):** deploys on push to `master` or manually from **any branch** (**Actions → Release → Run workflow**; pick the branch in *Use workflow from* or enter `ref`).
  - Automatically assigns the next SemVer tag (`v0.1.0`, `v0.1.1`, ...; selectable `patch`/`minor`/`major` bump or explicit `version` override). Non-`master` branches get a prerelease suffix `vX.Y.Z-<branch>.<sha>`.
  - Keeps versions aligned everywhere: Git tag & GitHub Release, Cloudflare Worker version `--tag` / `--message`, and the `X-App-Version` header on `/api/health`.
  - Uncheck `create_release` for a quick test deploy from a branch without creating a GitHub Release.

Add two repository secrets in GitHub → Settings → Secrets and variables → Actions:

- `CLOUDFLARE_API_TOKEN`: API token with **Edit Cloudflare Workers** (and **Zone → Workers Routes: Edit** when using Custom Domain).
- `CLOUDFLARE_ACCOUNT_ID`: your Cloudflare account ID.

Optional repository variable:
- `HEALTH_URL`: `https://coverline.<domain>/api/health` (verifies `200 ok` and matching `X-App-Version` after every deploy; requires the `/api/health` Bypass rule below).

### 6.5 Auto-restart and free monitoring ($0/mo)

- **Self-healing / auto-restart:** Cloudflare Workers isolate crashes automatically; `UserStore` calls `ctx.abort()` on unexpected storage errors so the runtime replaces the Durable Object with a clean instance backed by durable SQLite (with built-in 30-day PITR).
- **Logs:** `observability: { enabled: true }` in `wrangler.jsonc` enables free Workers Logs in the Cloudflare dashboard (event-only, no field values per A8).
- **External uptime alerts:**
  1. Add a third Access application: domain `coverline.<domain>`, path `/api/health`, policy **Bypass** (everyone). `/api/health` returns only plain text `"ok"` after running `SELECT 1` in SQLite — no user data.
  2. Point a free uptime monitor (**UptimeRobot** or **Better Stack** free plan, 5-minute interval, email/Telegram/push alerts) at `https://coverline.<domain>/api/health`, expecting HTTP `200` and body `ok`.
- **Zero-click tokens:** optionally change device service token durations in Access to `forever` (each token remains individually revocable in section 5).
