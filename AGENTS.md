# Coverline – agent guide

## Source of truth

`docs/functional-spec.md` (what; wins every conflict; never edit) > `docs/architecture.md` (how) > `docs/decisions.md` (why) > `docs/plan.md` (order and split of work). If the plan contradicts the others, stop and report the conflict.

## Rules for every task

1. Read the referenced sections of the docs before writing code.
2. Touch only the files listed in the task, plus their tests. If another file is needed, say so in the report.
3. Done = the task's "Done when" holds and `make check` is green.
4. No domain logic on the server (D2): it only validates ops with the shared `frontend/src/data/apply.ts` and stores them. No hardcoded UI strings (S4.4). No `style="..."` strings (A8). Logs carry no field values (A8). No third-party requests.
5. Temperatures are integer hundredths everywhere (DB, wire, IndexedDB, domain). Conversion happens only in `tempInput.ts` and the UI.
6. A new architectural choice is appended to `docs/decisions.md` as `Dn` with status **proposed**, and the task stops for review.
7. One commit per task, in Conventional Commits format (see Commits).
8. UI tasks (1.3, U*): follow the style of the reference apps, never their features (D19).

## Commands

- `make setup`: install all dependencies (`uv sync` in `backend/`, `npm ci` in `frontend/` and `worker/`).
- `make check`: ruff, pytest, frontend typecheck + vitest + build, worker typecheck + vitest. Must be green before a task is done.
- `make dev-worker`: the production server code (Worker + local SQLite Durable Object) on `localhost:8787` with `ENV=dev AUTH_MODE=dev`. Local data lives in `worker/.wrangler/state/`.
- `API_PORT=8787 make dev-web`: Vite dev server on `localhost:5173`; `/api` is proxied to the Worker. Any `<id>:<secret>` connects in dev mode (D20).
- `cd backend && uv run python scripts/dev_seed.py --url http://127.0.0.1:8787/api/sync`: demo dataset through the normal sync path (localhost only).
- `make dev-api` / `make dev-seed`: the legacy Python API on `127.0.0.1:8000` (`./data-dev`) and its seed. Not what production runs.

Dependencies: `backend/pyproject.toml` (pinned with `==`, uv), `frontend/package.json` and `worker/package.json` (exact versions, npm). Resolve only versions published at least 7 days ago.

## Deployment

- Production is the Cloudflare Worker in `worker/` (D25), served on `coverline.wter.pl`. Setup: `docs/cloudflare.md`.
- Pull request: `.github/workflows/ci.yml` runs `make check` and `wrangler deploy --dry-run`.
- Push to `master`: `.github/workflows/deploy.yml` runs `make check`, deploys and creates the next `vX.Y.Z` release.
- A manual Release run from any other branch **also deploys to production**. There is no preview environment; test locally.

## Code layout

```
frontend/src/  domain/      cycles, dates, derive, marks, stats, tempInput, csv, types  (+ *.test.ts, __fixtures__/)
               data/        apply (op validation, shared with the Worker), db (IndexedDB), state (signals), store, sync
               i18n/        en.json, pl.json, index.ts
               components/  shared UI (DayForm, Chips, TempInput, CycleRing, SyncBadge, Modal, ...), chart/, useDayDraft
               views/       Today, Entry, Chart, Calendar, Stats, Settings  (lazy)
frontend/public/_headers    security and cache headers for static assets
worker/src/    index.ts (Durable Object + routing), api.ts, auth.ts, store.ts, schema.ts, worker.test.ts
fixtures/      ops.cases.json (op rules, run by frontend, worker and backend tests)
backend/       legacy Python API (FastAPI + SQLite) and its Docker deployment (compose.yaml, Dockerfile, ops/)
.github/workflows/  ci.yml, deploy.yml
```

## Commits

Format: [Conventional Commits](https://www.conventionalcommits.org/): `<type>(<scope>): <summary>`, for example `feat(api): add op models per wire contract`. One commit per task.

- Types: `feat`, `fix`, `docs`, `test`, `refactor`, `build`, `chore`.
- Scope is the area of the code (`api`, `domain`, `i18n`, `data`, `web`, `ui`, `chart`, `worker`, `dev`, ...); optional.
- Summary is imperative, lower case, no trailing period.
- The task id goes in the body as `Task: <task id>`.
