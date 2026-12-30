# Coverline – Architecture (PoC)

- **What** the app does is defined in `docs/functional-spec.md`. It wins every conflict. Never edit it.
- **Why** each choice was made is recorded in `docs/decisions.md`.
- This file defines **how** the app is built.

## 1. Overview

```
phone / PC (installed PWA)                    Cloudflare (D25, D26)
┌──────────────────────────────┐              ┌───────────────────────────────────────┐
│ Preact UI (F1–F6)            │    HTTPS     │ Worker (worker/)                      │
│ domain/  pure TS logic       │◀── Cloud- ──▶│   /api/*  → UserStore Durable Object  │
│ data/    IndexedDB + outbox  │    flare     │             (SQLite, EU jurisdiction) │
│ Service Worker (shell only)  │   Access     │   other paths → static PWA assets     │
└──────────────────────────────┘              └───────────────────────────────────────┘
```

1. The client holds the **whole dataset** in IndexedDB and works offline by default.
2. All domain logic (cycles, derived values, marks, stats, CSV) lives **only** in `frontend/src/domain/`.
3. The server validates (with the client's own `data/apply.ts`), stores, snapshots history and serves sync and export. It computes no domain values.
4. The Service Worker caches only the app shell, never API responses.

## 2. Stack

| Layer | Choice |
|---|---|
| Server | Cloudflare Worker (TypeScript), SQLite Durable Object, `jose` for Access JWTs, Workers Static Assets |
| Frontend | Preact, TypeScript, Vite, `preact-iso`, `@preact/signals` |
| UI | Tailwind v4, daisyUI 5 (light/dark theme), `lucide-preact`, hand-written SVG charts |
| PWA | `vite-plugin-pwa` (generateSW, `registerType: 'prompt'`, `injectRegister: null`, `useRegisterSW` from `virtual:pwa-register/preact`, see D14) |
| Storage | `idb-keyval` |
| i18n | Own `t()` over `en.json` / `pl.json`, `Intl` for dates and numbers |
| Tests | vitest (frontend and Worker, the Worker on `node:sqlite`), optional Playwright e2e |
| Deploy | `wrangler deploy` from GitHub Actions |

## 3. Network and auth

Cloudflare setup (steps in `docs/cloudflare.md`):
- The Worker is bound to `coverline.<domain>` as a Custom Domain.
- Access app **API** on `coverline.<domain>/api`: policy **Service Auth**, include only the device tokens.
- Access app **Shell** on `coverline.<domain>`: policy **Bypass**. It serves only static files, never data.
- Turn on **strict service token auth**.
- Create one service token per device (`coverline-ios`, `coverline-android`, `coverline-pc`). Give each a 1-year duration and an expiration alert.

Server (`worker/src/auth.ts`, `AUTH_MODE=cloudflare`):
1. Read `Cf-Access-Jwt-Assertion` and verify it: RS256, JWKS from `https://<team>.cloudflareaccess.com/cdn-cgi/access/certs` (cached), `aud` = AUD of the API app, `iss` = team domain.
2. Require `common_name` to be listed in `ALLOWED_SERVICE_TOKENS` (format: `<client_id>=<label>,...`).
3. The identity is that label (for example `ios`). F6 shows it in place of "logged-in email".
4. If any check fails, return 401.

`AUTH_MODE=dev` uses `DEV_IDENTITY`. The server refuses every authenticated request in this mode unless `ENV=dev`.

Client:
- The user pastes the token once on the connect screen as `<client_id>:<client_secret>`. On iOS this must be done inside the installed app, not in Safari.
- The token is stored in IndexedDB. It is sent as `CF-Access-Client-Id` and `CF-Access-Client-Secret` on `/api/*` fetches only.
- The UI shows only the last 4 characters of the token.
- Without a token, the app shows only the connect screen (D23). Once a token is stored, the app opens straight away, also offline.

## 4. Data (SQLite)

The SQLite storage of the `UserStore` Durable Object. The schema is created by `worker/src/schema.ts`. Durable Objects have no `PRAGMA user_version`, so the schema version is kept in `meta.schema_version`. All tables are `STRICT`. Enum values use the codes from spec 2.4.

Schema changes are numbered migrations (D27). `migrate()` runs every step from the stored `schema_version` up to `SCHEMA_VERSION`, each step in its own transaction, and refuses a version newer than its own. The schema below is version 3. Step 1 → 2 rebuilds `days` (SQLite cannot change a `CHECK`): it drops `notes`, adds the cervix columns, raises the `chart_note` limit to 40 and seeds the `show_chart_notes` setting. Step 2 → 3 rebuilds `sources` without the `rectal` site (existing `rectal` rows become `other`); `temps` references `sources`, so its rows are parked, restored after the rebuild and keep every value. `history` is not rewritten, so old snapshots keep their `notes` and `rectal`.

```sql
CREATE TABLE sources (
  id         INTEGER PRIMARY KEY CHECK (id IN (1, 2)),   -- seeded with name '' (D15)
  name       TEXT    NOT NULL,
  site       TEXT    NOT NULL,
  color      TEXT    NOT NULL,
  marker     TEXT    NOT NULL,
  range_min  INTEGER NOT NULL,
  range_max  INTEGER NOT NULL CHECK (range_max > range_min),
  updated_at TEXT    NOT NULL
) STRICT;

CREATE TABLE cycles (
  id                  TEXT    PRIMARY KEY,               -- crypto.randomUUID(), never changes
  start_date          TEXT    NOT NULL UNIQUE,
  end_date            TEXT    CHECK (end_date >= start_date),
  excluded_from_stats INTEGER NOT NULL DEFAULT 0,
  intention           TEXT,
  first_mucus_day     TEXT,
  first_hf_mucus_day  TEXT,
  coverline_1         INTEGER,
  coverline_2         INTEGER,
  fertile_start       TEXT,
  fertile_end         TEXT    CHECK (fertile_end >= fertile_start),
  prev_cycle_rise     INTEGER,
  notes               TEXT,
  updated_at          TEXT    NOT NULL
) STRICT;

CREATE TABLE days (
  date                   TEXT PRIMARY KEY,
  bleeding               TEXT,
  mucus_sensation        TEXT,
  mucus_features         TEXT,                           -- JSON array of codes
  mucus_atypical         INTEGER,
  mucus_quality_override TEXT,
  cervix_position        TEXT,
  cervix_opening         TEXT,
  cervix_firmness        TEXT,
  symptoms               TEXT,                           -- JSON array of codes
  intercourse            TEXT,                           -- JSON array of codes
  disturbances           TEXT,                           -- JSON array of codes
  chart_note             TEXT CHECK (length(chart_note) <= 40),
  mark_mucus             TEXT,
  mark_cervix            TEXT,
  updated_at             TEXT NOT NULL
) STRICT;

CREATE TABLE temps (
  date       TEXT    NOT NULL,
  source_id  INTEGER NOT NULL REFERENCES sources(id),
  value      INTEGER NOT NULL,
  excluded   INTEGER NOT NULL DEFAULT 0,
  mark       TEXT,
  updated_at TEXT    NOT NULL,
  PRIMARY KEY (date, source_id),
  CHECK (excluded = 0 OR mark IS NULL)
) STRICT;

CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL CHECK (json_valid(value))) STRICT;
CREATE TABLE history  (id INTEGER PRIMARY KEY, entity TEXT NOT NULL, key TEXT NOT NULL,
                       snapshot TEXT NOT NULL, device TEXT NOT NULL, changed_at TEXT NOT NULL) STRICT;
CREATE TABLE meta     (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;   -- data_version, schema_version
```

Column checks, left out above for readability but present on every matching column:
- Dates (`date`, `*_date`, `*_day`, `fertile_*`): `CHECK (date(x) IS x)`. Do not use `x = date(x)`: it lets `2026-13-01` and `2026-5-10` through, because the comparison with `NULL` passes the check.
- Booleans (`excluded`, `excluded_from_stats`, `mucus_atypical`, `prev_cycle_rise`): `CHECK (x IN (0, 1))`.
- Enums (`site`, `marker`, `bleeding`, `mucus_sensation`, `mucus_quality_override`, `cervix_position`, `cervix_opening`, `cervix_firmness`, `intention`, `mark_mucus` and `mark_cervix` P/1/2/3, `temps.mark` 1/2/3/4): `CHECK (x IN (...))` with the codes from spec 2.4.
- JSON arrays: `CHECK (json_valid(x))`. The server also checks the codes inside.

Rules:
- Temperatures are stored as integer hundredths of a degree (`3645` = 36.45 °C): `value`, `coverline_1`, `coverline_2`, `range_min`, `range_max`.
- JSON columns are `TEXT`. SQLite has no JSON type: a column declared `JSON` gets NUMERIC affinity, so `'12'` comes back as the integer 12.
- `updated_at` and `changed_at` are UTC ISO 8601, set by the server. They are informational only. Sync does not use them.
- **Cycles** (spec 2.5):
  - `id` is generated by the client when the cycle is created and never changes. Ops refer to a cycle by id, so an edit made offline still lands on the right cycle after its start was moved on another device.
  - Moving a start is one op that sets `start_date`. `days` and `temps` are keyed by date, not by cycle, so nothing else is rewritten.
  - The client derives the cycle of each date. A cycle ends on the earlier of `end_date` and the day before the next `start_date`. Overlaps therefore cannot occur, and the server needs no cross-row check beyond `UNIQUE (start_date)`.
  - Removing a cycle start deletes the row.
  - `prev_cycle_rise = NULL` means "use the computed value". `first_mucus_day` or `first_hf_mucus_day = NULL` means "not confirmed yet", and the UI shows the suggestion. `intention` is written when the cycle is created.
- **A `temps` row exists only when there was a reading.** Clearing a temperature in F1 or F2 (the clear button next to each source) deletes the row, and its mark goes with it. This fixes a reading entered on a day when nothing was measured.
- Excluding a reading must clear its mark in the same op. The `CHECK` rejects it otherwise.
- `mucus_quality` is not stored. Only `mucus_quality_override` is stored, and the client derives the value.
- Every update or delete first copies the old row into `history`, with the device label, in the same transaction.
- Every successful write sets `meta.data_version` to a new random value. It is used as the ETag.

## 5. API (`/api`, all require auth except `/health` and `/import`)

| Method | Path | Returns |
|---|---|---|
| GET | `/health` | `ok` after `SELECT 1`, with the `X-App-Version` header (used by uptime monitoring) |
| GET | `/me` | `{device}` |
| GET | `/data` | Full dataset. Supports `If-None-Match`, so an unchanged dataset gets `304`. |
| POST | `/sync` | Applies ops. Returns `{version, rejected: [{index, error}]}`. |
| GET | `/export.json` | Full dataset plus history, as a download |
| POST | `/import` | Restores an `/export.json` file into an empty database. Needs the `X-Import-Secret` header; returns `404` while the `IMPORT_SECRET` Worker secret is unset and `409` if the database is not empty (D26). An export from schema 1 is accepted: `days.notes` is dropped (D27). |

An op is one change to one row, identified by `entity` and `key`. It either sets some fields (`set`) or deletes the row (`delete: true`):

```json
{ "entity": "day",   "key": "2026-11-18",   "set": { "bleeding": "spotting", "chart_note": null } }
{ "entity": "temp",  "key": "2026-11-18/1", "delete": true }
{ "entity": "cycle", "key": "0b7c2f4e-…",   "set": { "start_date": "2026-11-19" } }
```

- Entities: `day`, `temp`, `cycle`, `source`, `setting`. Keys are strings. A cycle's key is its id.
- Fields not listed in `set` are kept. A field set to `null` is cleared.
- Valid ops are applied in order, in one transaction. Invalid ops are skipped and listed in `rejected`.
- Each op is checked with `data/apply.ts` against the dataset as it is after the ops before it, so an invalid op (for example a duplicate `start_date`) is rejected alone.
- The server checks codes, dates, `chart_note` length (40 characters or fewer), mark values, that a reading or coverline is within its source's range, and the single-row rules in section 4 (checked on the merged row).
- The client enforces the cross-row rules: mark uniqueness per cycle and the cycle boundary rules of spec 2.5.
- A change that touches several rows is sent as several ops in one request. Examples: moving a mark, or splitting a cycle that has an `end_date`.

### 5.1 Wire format

One JSON shape is used by `GET /data`, the IndexedDB `data` key and the test fixtures:

```json
{
  "version":  "9f2c41d07a3e",
  "sources":  { "1": { … }, "2": { … } },
  "cycles":   { "<id>": { … } },
  "days":     { "<YYYY-MM-DD>": { … } },
  "temps":    { "<YYYY-MM-DD>/<1|2>": { … } },
  "settings": { "<key>": <json value> }
}
```

- Each map is keyed by the op key, so an op on entity `day` applies to `data.days[key]`, `temp` to `temps`, `cycle` to `cycles`, `source` to `sources`, `setting` to `settings`.
- A row holds every field of its entity, `null` when empty. The key is not repeated inside the row. `updated_at` is server-only and not on the wire.
- `version` is the `data_version` string. `GET /data` sends it as the quoted ETag `"<version>"`, and the client sends it back in `If-None-Match`.

Value types:

| Type | On the wire |
|---|---|
| date | string `YYYY-MM-DD` that is a real calendar date (`2026-02-29` and `2026-5-10` are invalid) |
| temperature | JSON integer, hundredths of °C (`3645` = 36.45 °C) |
| bool | JSON `true` / `false`, never `0` / `1` |
| code | string from spec 2.4 |
| code array | non-empty JSON array of codes in spec 2.4 order, no duplicates (`["cloudy", "clear"]`) |
| mark | string: `"P"`, `"1"`, `"2"`, `"3"` for mucus and cervix, `"1"` to `"4"` for temperatures |
| text | string |

Rows (every field is nullable unless a default is given):

| Entity, key | Field | Type and rule |
|---|---|---|
| `source`, `"1"` or `"2"` | `name` | text, not null. `""` shows the translated default (D15) |
| | `site`, `marker` | code, not null |
| | `color` | `#rrggbb`, lowercase hex, not null |
| | `range_min`, `range_max` | temperature, not null, `range_min < range_max` |
| `cycle`, lowercase UUID (`crypto.randomUUID()`) | `start_date` | date, not null, unique across cycles |
| | `end_date` | date, `>= start_date` |
| | `excluded_from_stats` | bool, not null, default `false` |
| | `intention` | code |
| | `first_mucus_day`, `first_hf_mucus_day` | date (may fall outside the cycle: F3 flags it) |
| | `coverline_1`, `coverline_2` | temperature within the range of source 1 / 2 |
| | `fertile_start`, `fertile_end` | date, `fertile_end >= fertile_start` when both are set |
| | `prev_cycle_rise` | bool (`null` = use the computed value) |
| | `notes` | text |
| `day`, date | `bleeding`, `mucus_sensation`, `mucus_quality_override`, `cervix_position`, `cervix_opening`, `cervix_firmness` | code |
| | `mucus_features`, `symptoms`, `intercourse`, `disturbances` | code array |
| | `mucus_atypical` | bool |
| | `chart_note` | text, at most 40 Unicode code points (D17) |
| | `mark_mucus`, `mark_cervix` | mark `P`/`1`/`2`/`3` |
| `temp`, `<date>/<1\|2>` | `value` | temperature, not null, within the range of its source |
| | `excluded` | bool, not null, default `false` |
| | `mark` | mark `1`–`4`, must be `null` when `excluded` is `true` |
| `setting`, `default_intention` | value | code `intention` or `null`, default `null` |
| `setting`, `cycle_number_start` | value | JSON integer `>= 1`, default `1` |
| `setting`, `stats_n` | value | JSON integer `>= 1`, default `12` |
| `setting`, `show_chart_notes` | value | bool, default `true` |

Op rules (implemented once in `frontend/src/data/apply.ts`, run by the client and the Worker):

1. An op is `{entity, key, set}` or `{entity, key, delete: true}`, with no other properties. `set` is a non-empty object holding only fields of that entity. For a setting, `set` is `{value: <json>}` and the map entry becomes that value.
2. `set` on an existing row merges: listed fields are replaced, `null` clears, unlisted fields are kept.
3. `set` on a missing row creates it from the defaults above (all other fields `null`), then merges. Sources and settings cannot be created: their keys are fixed.
4. The merged row is validated as a whole. If it is invalid, the op is rejected and the data is unchanged. A cycle without `start_date` and a reading without `value` are invalid.
5. `delete: true` removes the row. Deleting a missing row is a no-op and counts as applied. Sources and settings cannot be deleted.
6. Nothing is normalised: a value is stored exactly as sent or rejected. Clients send `null`, never `[]`, for an empty multi-select.
7. Ops are applied in order. Each op sees the result of the ops before it, and a rejected op changes nothing.
8. The only cross-row checks are a reading's and a coverline's source range (read at apply time) and unique `start_date`. Changing a range never revalidates stored rows, but a later op on such a row is checked against the new range. Everything else across rows (marks per cycle, dates outside a cycle) is the client's job and only produces warnings.
9. `POST /sync` returns `{version, rejected: [{index, error}]}`. `index` points into the sent ops. `error` is display text that names the field and never echoes the value. Tests compare only the indexes.

Fixtures in `fixtures/`:
- `ops.cases.json`: `{seed, cases: [{name, before, ops, after, rejected}]}`, run by `data/apply.test.ts` and `worker/src/worker.test.ts`.
  - `seed` is a fresh database: both seeded sources (D18), the default settings, no cycles, days or temps.
  - A case's starting data is `{...seed, ...before}` and the expected result is `{...start, ...after}`: a map given in the case replaces that whole map, a missing one is inherited. `before` and `after` may be omitted.
  - `rejected` is the sorted list of op indexes that must be rejected. There is no `version` in fixtures.

## 6. Client data and sync

IndexedDB holds four keys: `data` (the whole dataset), `outbox` (pending ops), `failed` (rejected ops) and `meta` (token, ETag, language, theme, storage persistence; see D16). A change to this layout must add a migration of the stored keys.

`meta.schema` holds the client data schema (D27). On start, `db.ts` brings older stored keys up to date before anything else reads them. Version 2: day rows in `data` lose `notes` and get the cervix fields as `null`, `settings` gets `show_chart_notes: true`, and `notes` is removed from day ops in `outbox` and `failed` (an op left with an empty `set` is dropped). Version 3: a `rectal` site in `data.sources` and in `source` ops of `outbox` and `failed` becomes `other`. This works offline: the app never needs a fresh `GET /data` to open.

1. **Save:** apply the op to `data` in memory, then write `data` and `outbox` together with `setMany`. Update the signals and start a sync. The UI shows "saved locally", then "synced".
2. **Sync:**
   - `POST /sync` with the outbox. On 200, remove the sent ops and move rejected ones to `failed`. F6 lists failed ops so the user can retry or discard them.
   - Then `GET /data` with the ETag. On 200, `data` becomes the server dataset, with the remaining outbox ops re-applied on top.
3. **Errors:**
   - Network error or 5xx: retry with backoff.
   - 401, 403 or `opaqueredirect` (fetch with `redirect: 'manual'`): show a "token invalid or expired" banner and keep the outbox.
4. **Triggers:** app start, after a save, the `online` event, `visibilitychange` to visible, and the manual button in F6.
5. **Conflicts:** last write wins per field. Unsent local edits win over server data. Retrying an op that was already applied is harmless. Cross-row results of a merge (a mark used twice in a cycle, a cycle date outside its cycle) are shown as warnings (spec 2.1, 2.5), never fixed silently.
6. **App updates:** show an "update available" toast and reload only when the user taps it, never while a form has unsaved input.
7. **Storage:** call `navigator.storage.persist()` once, on first run.
8. **Today:** the device's local date.

## 7. Code layout

```
frontend/src/  domain/      cycles, dates, derive, marks, stats, tempInput, csv, types  (+ *.test.ts)
               data/        apply (op rules), db (IndexedDB), state (signals), store, sync
               i18n/        en.json, pl.json, index.ts
               form/        day form state: useDayDraft (autosave, D24), draftOps
               components/  shared UI (Card, DayForm, Day1Prompt, Chips, TempInput, CycleRing, SyncBadge, ...), chart/
               views/       Today, Entry, Chart, Calendar, Stats, Settings  (lazy)
frontend/public/_headers    security and cache headers for static files
worker/src/    index.ts (routing, Durable Object), api.ts, auth.ts, store.ts, schema.ts
fixtures/      ops.cases.json
scripts/       dev_seed.py
```

UI rules not in the spec:
- Routes: `/`, `/entry/:date`, `/chart/:date` (normalised to the cycle start), `/calendar`, `/stats`, `/settings`.
- Inputs at 16 px or larger. Temperature fields use `inputmode="decimal"`.
- Print uses `@page { size: A4 landscape }`, with one SVG chart sized to the page.

## 8. Security and logging

- Headers on every response (`worker/src/api.ts` for `/api/*`, `frontend/public/_headers` for static files):
  - CSP `default-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'`
  - `X-Content-Type-Options: nosniff`
  - `Referrer-Policy: no-referrer`
- `/api/*` also gets `Cache-Control: no-store`.
- Never render `style="..."` strings. Preact's CSSOM styles are allowed by the CSP.
- Logs contain events only:
  - request method, path, status and duration
  - auth result with the device label (`token accepted: ios`, `token rejected: unknown client id`)
  - sync summary (ops applied and rejected, new version)
  - validation errors by field name only
- Logs **never** contain request or response bodies, field values, notes, the token or the JWT.
- No third-party requests, CDNs or analytics.

## 9. Deployment and operations

- One Worker (`worker/wrangler.jsonc`) serves `/api/*` and the built PWA from `frontend/dist`. Settings and secrets: `docs/cloudflare.md`.
- **Release:** pull requests run `make check` and `wrangler deploy --dry-run`, with the npm download cache keyed on both lockfiles (the Release workflow has no cache, since it holds the deploy secrets). A push to `master` runs the checks, deploys and creates the next `vX.Y.Z` release; the version is sent as `X-App-Version` on `/api/health`. A manual Release run from another branch also deploys to production.
- **Dependency updates:** Dependabot opens one grouped pull request per month for `frontend/`, `worker/` and the GitHub Actions, with a 7-day cooldown (D28). They are merged by hand.
- Static caching (`_headers`): `/assets/*` gets `immutable`. `index.html`, `sw.js` and the manifest get `no-cache`.
- **Backup:** the Durable Object's 30-day point-in-time recovery, plus the JSON export (F6 / `/api/export.json`) kept by the owner. There is no automated offsite backup yet (D26).
- **Restore:** load an export into an empty database through `/api/import` (steps in `docs/cloudflare.md`). Clients pick up the restored data on their next sync and re-apply their unsent ops.
- **Local dev:**
  - `make dev-api` runs the Worker with `ENV=dev AUTH_MODE=dev` on `localhost:8787`, with its own local database in `worker/.wrangler/state/`. `make dev-web` runs Vite on `localhost:5173` and proxies `/api` to it.
  - `localhost` is a secure context, so the Service Worker works there.
  - Android phone: `adb reverse tcp:5173 tcp:5173`. iOS: no local option; use production.
  - Never add a "trust localhost" rule.

## 10. Spikes (verify first, on both phones)

- **S1 Auth:**
  - `/` loads without a login, and `/api/*` without the token headers returns 401 or 403.
  - Paste the token, sync, go offline and come back. Then revoke the token and check that the banner appears.
- **S2 Storage:** data in the installed app survives several days without the app being opened (iOS and Android).
- **S3 Print:** a full cycle fits one A4 landscape page and is readable in black and white.
