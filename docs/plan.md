# Coverline – Implementation Plan (PoC)

> Execution order for agents. Source-of-truth order, highest first: `functional-spec.md` (what, wins every conflict, never edit),
> `architecture.md` (how), `decisions.md` (why), this plan (order and split of work).
> If this plan contradicts them, they win: stop and report the conflict.
> Refs: `S` = functional-spec, `A` = architecture, `D` = decisions. Choices made for this plan are D14–D18.

## Rules for every task

See `AGENTS.md`. A task is done when its **Done when** holds and `make check` is green.

Phases 0–4 describe the original build, including the Python backend (track A, tasks 1.1, 1.2, V4) that D26 removed. They are kept as history.

## Dependency graph

```
0.1 → 0.2 ─┬→ 1.1 → 1.2 ─┐
           ├→ 1.3 ───────┴→ 1.4 (gate: spikes S1–S3)
           ├→ A1 → A2 → A3 ; A4                       (backend)
           ├→ B1 → {B2, B3, B4} → B5 → {B6, B7} → B8  (domain)
           └→ C1 ; B1 → C2                            (i18n, client data)
1.4 + B* + C* → U1 → {U2 … U7} → V1 … V4
```

Tasks inside `{}` run in parallel (disjoint files).

---

## Phase 0 – Foundations (sequential)

### 0.1 Repo scaffold
- Files: `.gitignore`, `AGENTS.md`, `Makefile`, `backend/pyproject.toml`, `backend/app/__init__.py`, `backend/tests/conftest.py`, `frontend/package.json`, `frontend/tsconfig.json`, `frontend/vite.config.ts`, `frontend/index.html`, `frontend/src/main.tsx`
- Do: pin the stack from A2 (D18). `Makefile` targets: `check` (ruff + pytest + `tsc --noEmit` + `vitest run` + `vite build`), `dev-api`, `dev-web` (A9 local dev, `./data-dev`). `.gitignore`: `data/`, `data-dev/`, `.env`, `node_modules/`, `dist/`.
- Done when: `make check` passes on empty suites. `AGENTS.md` holds the rules above and the commands.

### 0.2 Wire contract (blocks everything after it)
- Files: `docs/architecture.md` (new §5.1 "Wire format"), `fixtures/dataset.sample.json`, `fixtures/ops.cases.json`
- Refs: A4, A5, A6, S2.4
- Do:
  - `GET /data` shape: `{version, sources: {"1": …}, cycles: {<id>: …}, days: {<date>: …}, temps: {"<date>/<s>": …}, settings: {<key>: <json>}}`. Maps are keyed by the op key, so an op applies as `data[entity][key]`.
  - Booleans as JSON booleans, multi-selects as JSON arrays in S2.4 code order, temperatures in hundredths, dates `YYYY-MM-DD`.
  - Setting keys: `default_intention`, `cycle_number_start` (default 1), `stats_n` (default 12). Language is per device (D16).
  - `ops.cases.json`: `{before, ops, after, rejected}` cases for: partial set, `null` clears, upsert, delete, delete of a missing row (no-op, not rejected), exclude with mark (rejected), out-of-range reading and coverline, `chart_note` of 31 characters, `2026-13-01` and `2026-5-10`, duplicate `start_date`, unknown code in a JSON array.
- Done when: both fixtures are reviewed. They are run by A2 (pytest) and C2 (vitest), so server and client merge identically.

## Phase 1 – Walking skeleton and spikes

### 1.1 Backend skeleton
- Files: `backend/app/main.py`, `auth.py`, `db.py`, `migrations.py`, `backend/tests/test_auth.py`, `test_schema.py`, `test_http.py`
- Refs: A3, A4, A7, A8, D9, D12
- Do:
  - `migrations.py`: full schema v1 from A4 with every column `CHECK`, `STRICT`, WAL, `foreign_keys=ON`, `PRAGMA user_version`. Seed sources 1 and 2 (D15, D18), settings defaults (D18), `meta.data_version`.
  - `db.py`: one connection per request, one uvicorn worker.
  - `auth.py`: `PyJWKClient` (cached), RS256, `aud`, `iss`, `common_name` in `ALLOWED_SERVICE_TOKENS` → device label. `AUTH_MODE=dev` refuses to start unless `ENV=dev`.
  - `main.py`: `/api/health`, `/api/me`, security and cache headers, static files with SPA fallback (never for `/api/*`), event-only logging.
- Done when: tests sign JWTs with a test RSA key: valid → 200 with label; wrong `aud`/`iss`, unknown client, missing header → 401. Dev mode without `ENV=dev` fails to start. Schema rejects `2026-13-01`, `2026-5-10`, excluded reading with mark. `/api/nope` → JSON 404. Headers present.

### 1.2 Deploy skeleton
- Files: `Dockerfile`, `compose.yaml`, `.env.example`, `docs/cloudflare.md` (referenced by A3, missing)
- Refs: A3, A9
- Do: multi-stage build (Node → Python slim), services `app` + `cloudflared`, no `ports:`, healthcheck on `/api/health`, volume `./data:/data`. `cloudflare.md` = step-by-step for the tunnel, both Access apps, strict service auth, 3 tokens with expiry alerts.
- Done when: `docker compose up` is healthy. Through the tunnel: `/` → 200, `/api/me` without token → 401/403.

### 1.3 Frontend shell
- Files: `frontend/vite.config.ts`, `src/main.tsx`, `src/app.tsx`, `src/styles.css`, `src/data/db.ts`, `src/data/sync.ts` (fetch wrapper only), `src/components/UpdateToast.tsx`, `src/views/{Today,Entry,Chart,Calendar,Stats,Settings}.tsx` (placeholders)
- Refs: A2, A6.7–6.8, A7, D14
- Do: `vite-plugin-pwa` with `registerType: 'prompt'`, `injectRegister: null`, `useRegisterSW` in `UpdateToast` (D14), `navigateFallbackDenylist: [/^\/api\//]`, no runtime caching. Tailwind v4 + daisyUI 5 with the themes and domain colour tokens, and the app frame (dock, top tabs on `≥ lg`). `preact-iso` with the 6 lazy routes. `db.ts`: keys `data`, `outbox`, `failed`, `meta`; `navigator.storage.persist()`. Minimal Connect form in Settings: paste `<client_id>:<client_secret>`, show last 4 chars, call `/api/me` with `redirect: 'manual'`.
- Done when: production build installs as a PWA, works offline, shows the device label after connecting, and has no CSP violations in the console.

### 1.4 Gate: spikes S1–S3 (manual, user, both phones)
- Files: `spikes/print/` (throwaway), `docs/decisions.md` (results)
- Do: S1 and S2 on the deployed skeleton (A10). S3: static SVG with all 11 rows (S F3) at 40 and 60 columns, printed A4 landscape in black and white.
- Done when: results recorded as `Dn`. S1 fail → Tailscale fallback (D4). S2 fail → stop and revisit D1. S3 fixes the chart sizing constants used by U4.

## Phase 2 – Core (three parallel tracks)

### Track A – Backend (after 0.2, 1.1)

**A1 `models.py`** – enums from S2.4; Pydantic op models per entity with the allowed `set` fields; key formats (date, `date/1|2`, uuid, `1|2`, setting keys); `chart_note` ≤ 30 code points (D17), colour `#rrggbb` (D18); mark values; code arrays. Done when: unit tests for each entity accept valid and reject invalid ops.

**A2 `sync.py`** – Refs: A4 rules, A5, D6, D7, D13.
- `POST /api/sync`: one transaction, one savepoint per op. Merge onto the existing row, then validate the merged row (range from `sources`, excluded vs mark). Copy the old row to `history` with the device label before every update or delete. Bump `data_version` only if at least one op applied.
- `GET /api/data`: ETag = `data_version`, `If-None-Match` → 304.
- Done when: every case in `fixtures/ops.cases.json` passes. History has one row per update/delete. A fully rejected batch keeps the version.

**A3 `export.py`** – `/api/export.json`: full dataset plus history, `Content-Disposition: attachment`. Done when: tested.

**A4 `backup.py`, `restore.py`, `ops/`** – `.backup()` to `/data/backup`, keep 30. Restore: `integrity_check`, atomic swap, then a new random `data_version`. `ops/coverline-backup.{service,timer}`, `ops/restic.sh`. Done when: backup → restore roundtrip test; a corrupt file is refused.

### Track B – Domain (after 0.2), `frontend/src/domain/*.ts` + `*.test.ts`

Pure functions only. No imports from `data/`, `components/`, `views/`. Boundary changes return op lists and never mutate.

**B1 `types.ts`, `dates.ts`** – types mirroring 0.2; S2.4 codes as `const` arrays; date math on `YYYY-MM-DD` strings in UTC (no DST bugs); `today()` = device local date (A6.9).

**B2 `tempInput.ts`** – S F1 fast input (`645` → 3645, `3645` → 3645, `,` and `.`); per-source range; default ranges by site (S2.1); locale formatting.

**B3 `derive.ts`** – mucus quality (S4.2) with override; last day of menstruation; first mucus / first highly fertile mucus suggestions; computed previous cycle rise.

**B4 `cycles.ts`** – Refs: S2.3, S2.5, D11.
- Cycle ranges (end = earlier of `end_date` and next start − 1), `cycleOf(date)`, cycle day, number (D17), length, open/completed, days outside any cycle.
- Op builders: check Cycle day 1 (days 2–7 → move or new; else split with `end_date` takeover), uncheck (move or remove, join to previous, `end_date` takeover), move start (never onto or past a neighbour), set `end_date`.
- Flags for 2.2 dates outside their cycle.

**B5 `marks.ts`** – assign/remove → ops (a used value moves within the cycle); clear the mark when a reading is excluded or cleared; warnings for duplicates (earliest wins) and non-ascending order; `mucus_peak`, peak +3, `third_high_day[s]`, luteal length `[s]` (S2.3, S6.3).

**B6 `stats.ts`** – S2.3, S F5: average/min/max (overall and last N), shortest/longest of last N before the viewed cycle with the count used, −21/−20, F1 ring average, per-cycle table, source evaluation (D17: completed, non-excluded cycles only). Excluded cycles and out-of-cycle days never count.

**B7 `csv.ts`** – S4.4: PL (`;`, decimal comma, PL headers) and EN (`,`, point, EN headers), UTF-8 with BOM, multi-selects as 0/1 columns, source names in headers. One row per recorded day, sorted by date, with cycle number, cycle day and derived mucus quality.

**B8 Acceptance fixtures** – `domain/__fixtures__/cycles3.ts`, `domain/acceptance.test.ts`: 3 sample cycles (one with an `end_date` gap, one excluded) with expected length, shortest/longest, −20/−21, +3, luteal length. Done when: the **user** confirms the expected values by hand (S7).

### Track C – i18n and client data

**C1 i18n** (after 0.2) – `i18n/index.ts` (`t()` with interpolation, `Intl` dates and numbers, browser detection `pl`/else `en`, per-device choice in `meta`, D16), `en.json`, `pl.json` pre-filled with every label from S2.1–S2.4, S3, S4.3. Owns these files: view tasks may only add keys under `<view>.*`. Done when: a test enforces key parity and no empty values.

**C2 data layer** (after B1) – Refs: A6, D6, D7, D8.
- `data/apply.ts`: pure `applyOp`, same semantics as the server; runs `fixtures/ops.cases.json`.
- `data/store.ts`: signals (`data`, `outbox`, `failed`, `syncState`, derived cycles); `save(ops)` = apply + `setMany` of `data` and `outbox` + start sync.
- `data/sync.ts`: POST outbox → drop sent, rejected → `failed`; GET with ETag → replace and re-apply the outbox; backoff on network/5xx; 401/403/`opaqueredirect` → banner, keep outbox; all triggers from A6.4.
- `data/db.ts`: local schema migrations on `meta.schema`.
- Done when: vitest with mocked fetch covers offline save → online → synced, rejected → failed, 401 keeps the outbox, the 304 path.

## Phase 3 – UI (after 1.4, B*, C*)

**U1 shared components** – `components/`: `Chips` (single/multi), `TempInput` (`inputmode="decimal"`, ≥ 16 px, clear button that deletes the reading, D8), `CycleRing`, `SyncBadge`, `TokenBanner`, `MucusInfo` (S4.3), `Day1Prompt` (S2.5 dialogs). Then U2–U7 run in parallel, one agent per view.

**U2 F2 Entry** `/entry/:date` – all S2.1 fields, chips only, override marker and reset, mark chips, prev/next day. Save sends only touched fields; an explicit clear sends `null` (S4.1). Build this view first: it exercises every field.

**U3 F1 Today** `/` – ring, intention, quick form, partial fill with prefill, save with sync status. Keyboard "next" moves from source 1 to source 2, Save visible without scrolling (20 s target, S4.1).

**U4 F3 Chart** `/chart/:date` – split in three:
- U4a `components/chart/layout.ts` + tests (pure geometry: shared scale 36.00–37.30 auto-extended, 0.05 steps, ≥ 40 columns, line breaks on missing days, skips excluded readings) and `Chart.tsx` (rows 1–11 in card order, colour + marker shape, marks above points, disturbance markers, rotated `chart_note` anchored to the top with ellipsis, behind the curves).
- U4b `views/Chart.tsx`: summary panel with flags, interpretation editor (coverline typed or tapped, fertile days, count-mark mode), source toggles, tap → `/entry/:date`, cycle navigation and list, URL normalised to the cycle start.
- U4c print: `@page { size: A4 landscape }`, one page, legend, mucus definitions, B/W legible, constants from S3.

**U5 F4 Calendar** `/calendar` – month grid (Monday first), day indicators, muted out-of-cycle days, "Mark cycle starts" mode using `Day1Prompt`.

**U6 F5 Stats** `/stats` – cycle totals, per-cycle table (tap → chart), source evaluation side by side, excluded cycles marked.

**U7 F6 Settings** `/settings` – sources (name, site, colour, marker, range), language, cycle settings, CSV download via `csv.ts`, JSON via `fetch` + `Blob` of `/api/export.json` (a plain link cannot carry the token headers), outbox and failed ops (retry/discard), manual sync, device label, storage persistence status, token.

## Phase 4 – Hardening and acceptance

**V1 e2e** (Playwright, `frontend/e2e/`) – partial save twice loses nothing; offline entry syncs on reconnect; moving a start in both directions keeps the data and an old `/chart/:date` link; switching language changes no stored data.

**V2 acceptance** – walk through S7 item by item. Manual by the user: CSV in Polish and English Excel, B/W print, both phones.

**V3 security review** – no CSP violations in the production build, logs contain no values or tokens, no third-party requests, no `ports:` in compose.

**V4 operations** – install the backup timer and restic, run one restore drill (A9).

---

## Phase 5 – Cloudflare Workers migration (D25, branch `feat/cloudflare-worker`)

Two-stage plan to move off the home laptop to $0/mo serverless hosting while keeping `master` and `./data/coverline.db` untouched for safe rollback.

### Stage 1 – Single-user parity on Cloudflare Workers (current scope)

- **W1 Decision & plan** – record `D25` in `docs/decisions.md` and this section in `docs/plan.md`.
- **W2 Worker runtime & SQLite Durable Object** (`worker/`, `frontend/public/_headers`, `Makefile`, `.gitignore`)
  - Minimal TypeScript Worker (`worker/src/{schema,store,auth,index}.ts`) + `wrangler.jsonc` on Workers Free.
  - Static PWA served via Workers Static Assets (`single-page-application`, `run_worker_first: ["/api/*"]`) with CSP and cache rules in `frontend/public/_headers`.
  - `UserStore` SQLite Durable Object in `jurisdiction("eu")`, keyed by `"default"`. Reuses `frontend/src/data/apply.ts` directly.
  - Same `/api/{health,me,data,sync,export.json}` wire contract + Cloudflare Access JWT verification (`jose`, 3 s clock tolerance) + `/api/health` checking SQLite (`SELECT 1`).
  - Gated one-time `/api/import` (only active while `IMPORT_SECRET` is set; refuses non-empty DB; preserves full `history`).
  - Done when: Vitest suite passes schema checks, every case in `fixtures/ops.cases.json`, auth, headers/CSP, ETag/304, export/import; `wrangler dev --local` smoke test passes; `make check` is green.
- **W3 Read-only DB migration helper** (`worker/scripts/export_sqlite.py`)
  - Opens `./data/coverline.db` strictly read-only (`?immutable=1`), verifies `integrity_check` and `user_version == 1`, exports dataset + full `history` JSON without ever writing to the source DB.
  - Done when: tested end-to-end against a test SQLite DB and verified read-only against `./data/coverline.db`.
- **W4 Release workflow & monitoring/cutover docs** (`.github/workflows/deploy.yml`, `docs/cloudflare.md`)
  - GitHub Actions `deploy.yml` runs `make check` and deploys Worker + Static Assets via `wrangler deploy` on push to `master` or manual dispatch.
  - `docs/cloudflare.md` documents Cloudflare secrets, GitHub Actions secrets, data migration from `./data/coverline.db`, free uptime monitoring (UptimeRobot/Better Stack + Access Bypass for `/api/health`), and zero-downtime cutover from tunnel CNAME to Worker Custom Domain (`coverline.wter.pl`).
  - Done when: workflow validates cleanly and `make check` is green.

### Next phases (deferred, after Stage 1 cutover)

- **Offsite backup automation:** daily GitHub Actions export of `/api/export.json`, integrity validation, `age` public-key encryption, upload to free Backblaze B2 (10 GB) / R2, and Healthchecks.io dead-man's-switch.
- **Stage 2 – Invite-only multi-user accounts:**
  - Add Cloudflare D1 (`--jurisdiction eu`) for `users`, `invites`, `sessions`, `passkeys`, `otp_codes`, and `app_config` (`registration_mode = 'invite_only'`, `max_users`).
  - Route each authenticated user to `env.USER_DB.jurisdiction("eu").getByName(userId)` (zero changes to the SQLite data schema).
  - Replace Cloudflare Access device tokens with first-party 6-digit email OTP (Resend free tier) + WebAuthn passkeys; clear IndexedDB on logout / user switch; add account deletion + minimal invite management (admin restricted via `ADMIN_EMAILS` + Cloudflare Access).


---

## Phase 6 – Cleanup (D26, branch `chore/cleanup`)

Stage 1 removes what is no longer used; stage 2 simplifies the UI code. Each task updates the docs it affects.

### Stage 1 – Remove the old server and dead code

- **R0 AGENTS.md** – short, general agent rules that match the Worker setup.
- **R1 Decision** – record `D26` (the Worker is the only server, rollback tag `docker-final`, `/api/import` kept for restore).
- **R2 Remove the Python backend** – delete `backend/`, Docker, `ops/` and `worker/scripts/export_sqlite.py`; move the seed to `scripts/dev_seed.py`; `make dev-api` runs the Worker; CI without uv; README.
- **R3 Docs** – `architecture.md`, `cloudflare.md` (restore procedure, no tunnel), this plan.
- **R4 Dead code** – enable `noUnusedLocals`/`noUnusedParameters`; remove unused exports, components, i18n keys, unreachable branches and duplicates.
  - Done when: `make check` is green and the app behaves the same.

### Stage 2 – Simpler UI code

- **R5 UI** – a shared `Card`, one `useDay1` hook for Today, Entry and Calendar, form logic (`useDayDraft`, `draftOps`) moved out of `components/` to `src/form/`.
  - Done when: `make check` is green; day 1, autosave and Settings work as before in `make dev-api` + `make dev-web`; architecture 7 shows the new layout.

### Stage 3 – Tests

- **R6 Test review** – drop tests of trivial wrappers and cases already in `ops.cases.json`; add tests for automatic sync retry, auth on every data route, exclude clearing the mark, and literal `t()` keys existing in the translations.
  - Done when: each new test fails on the bug it guards against; `make check` is green.

---

## Phase 7 – Cervix observation and day comment (D27, branch `feat/cervix-comment`)

Spec changes: 2.1 (cervix fields, `mark_cervix`, `chart_note` max 40, no day `notes`), 2.3 (cervix peak, +3), 2.4 (cervix codes), F1–F6, 6.16, 7. One commit per task; each task updates the docs it affects.

- **C1 Schema and op rules** – `worker/src/schema.ts` (numbered migrations, step 1 → 2 per D27), `worker/src/store.ts` (`/api/import` drops `days.notes` from a schema 1 export), `domain/types.ts` (cervix codes, `DayRow` with `mark_cervix` using the mucus mark values, seed setting `show_chart_notes`), `data/apply.ts` (day rules, limit 40, setting rule), `data/db.ts` (`meta.schema` and the client migration), `fixtures/ops.cases.json` (cervix codes and mark, 40/41 characters, `notes` rejected, setting).
  - Done when: a schema 1 database with data migrates to 2 with every other value kept; a schema 1 export imports; stored client data and outbox migrate offline; `make check` is green.
- **C2 Domain** – `marks.ts` (cervix track with the same rules as mucus: move within the cycle, duplicates, order; `cervix_peak`, +3), `stats.ts` (cervix peak per cycle), `csv.ts` (cervix columns and mark, no notes column), with tests.
- **C3 i18n** – labels for the cervix fields, codes, chart letters, mark track, the F6 toggle; remove the notes keys.
- **C4 Forms** – F2: Szyjka macicy section, cervix mark chips, Komentarz `n/40`, no notes field. F1: cervix chips in the quick form.
- **C5 Chart, calendar, stats, settings** – F3: cervix peak row and the two cervix rows (position + opening, firmness) with the symbols from ui-guide, Szyjka track in the count-mark mode, cervix peak and +3 in the summary, legend and print; `chart_note` hidden when `show_chart_notes` is false. F4: outlined cervix "P" badge and legend. F5: cervix peak column. F6: "Karta" card with the toggle.
  - Done when: `make check` is green; checked in `make dev-api` + `make dev-web` on mobile width, both themes, and in a black-and-white print preview.

---

## Phase 8 – Settings and stats on phones (branch `feat/settings-stats-ui`)

- **S1 Sites and collapsed cards**
  - Drop the `rectal` site (D27 step 2 → 3): `worker/src/schema.ts`, `worker/src/store.ts` (import), `domain/types.ts`, `data/db.ts` (`meta.schema` 3), i18n, spec 2.4.
  - F6: source cards collapsed to name, site and range, colours in one row. F5: phone cycle cards collapsed to number, date range and days, with a chart link inside.
  - Done when: a schema 2 database with `rectal` migrates to 3 with its readings kept; `make check` is green; checked on a 393 px wide viewport.
