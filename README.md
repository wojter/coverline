# Coverline

Offline-first PWA for the **symptothermal method** (PSNNPR) with two independent temperature sources, manual cycle interpretation, charts, statistics, and multi-device sync.

## Stack

- **Frontend:** Preact, TypeScript, Vite (`vite-plugin-pwa`), Tailwind CSS, DaisyUI, IndexedDB (`idb-keyval`)
- **Server:** Cloudflare Worker (TypeScript) with one SQLite Durable Object; validates ops with the same `frontend/src/data/apply.ts` as the client
- **Access:** Cloudflare Access service tokens, one per device

## Local development

Prerequisites: Node.js 24, `npm`, Python 3 (only for the demo seed).

1. Install dependencies:

   ```sh
   make setup
   ```

2. Start the Worker (terminal 1, `localhost:8787`, local data in `worker/.wrangler/state/`):

   ```sh
   make dev-api
   ```

3. Start the frontend dev server (terminal 2, `localhost:5173`, proxies `/api` to `:8787`):

   ```sh
   make dev-web
   ```

   On the connect screen, any `<id>:<secret>` works in dev mode.

4. *(Optional)* Load demo data into the running Worker:

   ```sh
   make dev-seed
   ```

5. Run all checks (typecheck, tests, build) before committing:

   ```sh
   make check
   ```

To start from an empty database, stop the Worker and delete `worker/.wrangler/state/`.

## Deployment

- **Pull request:** CI runs `make check` and `wrangler deploy --dry-run`.
- **Merge to `master`:** the Release workflow runs the checks, deploys the Worker to production and creates the next `vX.Y.Z` GitHub Release.
- A manual Release run from any other branch also deploys to production. There is no preview environment; test locally.

One-time Cloudflare setup (Access, device tokens, secrets, monitoring, restore): [`docs/cloudflare.md`](docs/cloudflare.md).

## Docs

- [`docs/functional-spec.md`](docs/functional-spec.md) – functional specification
- [`docs/architecture.md`](docs/architecture.md) – architecture and sync design
- [`docs/decisions.md`](docs/decisions.md) – architectural decision records
- [`docs/plan.md`](docs/plan.md) – implementation plan
- [`docs/cloudflare.md`](docs/cloudflare.md) – Cloudflare setup and operations
