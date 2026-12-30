.PHONY: setup check typecheck test-web build-web typecheck-worker test-worker dev-api dev-seed dev-web

setup:
	cd frontend && npm ci
	cd worker && npm ci

check: typecheck test-web build-web typecheck-worker test-worker

typecheck:
	cd frontend && npm run typecheck

test-web:
	cd frontend && npm run test

build-web:
	cd frontend && npm run build

typecheck-worker:
	cd worker && npm run typecheck

test-worker:
	cd worker && npm run test

dev-api:
	cd worker && npm run dev -- --var ENV:dev --var AUTH_MODE:dev --var DEV_IDENTITY:dev

dev-seed:
	python3 scripts/dev_seed.py

dev-web:
	cd frontend && npm run dev
