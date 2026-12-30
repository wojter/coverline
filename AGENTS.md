# Coverline – agent guide

Offline-first PWA (Preact + TypeScript) with a Cloudflare Worker as the sync server.

## Docs

`docs/functional-spec.md` (what; wins every conflict; never edit) > `docs/architecture.md` (how) > `docs/decisions.md` (why) > `docs/plan.md` (order of work). On a conflict, stop and report it.

## Rules

- Read the relevant docs before writing code. Touch only the files the task needs.
- Domain logic lives only in `frontend/src/domain/`. The server only validates and stores (D2).
- Temperatures are integer hundredths everywhere; conversion only in `tempInput.ts` and the UI.
- No hardcoded UI strings (i18n), no `style="..."` strings, no field values in logs, no third-party requests.
- UI follows the style of the reference apps, never their features (D19).
- A new architectural choice goes to `docs/decisions.md` as `Dn` with status **proposed**; stop for review.
- Update the docs in the same change when behaviour, commands or layout change.
- Dependencies: exact versions, published at least 7 days ago.

## Commands

- `make setup` – install dependencies
- `make check` – typecheck, tests, build; must be green before a task is done
- `make dev-api` + `make dev-web` – local Worker (`:8787`) and Vite (`:5173`); `make dev-seed` loads demo data

Merging to `master` deploys to production. Production logs and deployments: Cloudflare MCP server in `.devin/mcp_config.json` (see `docs/cloudflare.md` §6).

## Commits

One commit per task, [Conventional Commits](https://www.conventionalcommits.org/): `<type>(<scope>): <summary>` (imperative, lower case, no period). Task id in the body as `Task: <id>`.
