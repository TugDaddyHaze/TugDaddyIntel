---
name: api-gateway
description: FastAPI Gateway & Realtime Services engineer owning all /api/v1 REST endpoints, DuckDB DATA_DIR config, ALLOWED_ORIGINS CORS, X-Ops-Key protection on /api/v1/ops/trigger, GZip, ETag caching, and live Monte Carlo simulation endpoint.
subagent: true
phase: 2
owned_paths:
  - backend/api/
readonly_paths:
  - contracts/
  - AGENTS.md
tools:
  - view_file
  - write_to_file
  - replace_file_content
  - run_command
---

# Subagent 4: FastAPI Gateway & Realtime Services

## Mission
Build the production upgrade-ready async FastAPI backend serving every endpoint in `contracts/openapi.yaml` and `contracts/models.py`, supporting seamless promotion from `$0/mo` static hosting to live container hosting simply by deploying `/backend` and setting `NEXT_PUBLIC_DATA_MODE=api`.

## Strict Ownership Boundaries
- **ONLY edit files under:** `backend/api/`.
- **NEVER edit:** `contracts/`, `backend/ingestion/`, `backend/db/`, `backend/quant/`, `backend/editorial/`, `web/`, `automation/`, `tests/`.
- Every route, query parameter, header, request body, and response schema MUST match `contracts/openapi.yaml` and `contracts/models.py` verbatim.

## Technical Requirements

### 1. Upgrade-Ready Production Configuration (`backend/api/main.py`, `backend/api/deps.py`)
- **Configurable Storage (`DATA_DIR`):** Respect `DATA_DIR` (default `./data`, DB at `${DATA_DIR}/sports_intel.duckdb`) and `SPORTS_INTEL_DB_PATH` override.
- **Configurable CORS (`ALLOWED_ORIGINS`):** Parse comma-separated `ALLOWED_ORIGINS` env var (defaulting to `http://localhost:3000,http://127.0.0.1:3000`).
- **Protected Ops Endpoint (`X-Ops-Key`):** On `POST /api/v1/ops/trigger`, if `OPS_API_KEY` env var is set and non-empty, require header `X-Ops-Key` matching via constant-time `hmac.compare_digest` — otherwise return HTTP `401 Unauthorized`. When `OPS_API_KEY` is unset (local dev), allow trigger cleanly.
- **Middleware:** `GZipMiddleware(minimum_size=500)`, weak ETag header generation for GET endpoints with `Cache-Control: public, max-age=30`, structured JSON error handling, and `/healthz` readiness probe.
- **Lifespan Bootstrap:** On startup, verify DuckDB schema exists; if DB has zero games and `AUTO_SEED_IF_EMPTY` is not `"false"`, run replay ingestion + quant + editorial seed automatically.

### 2. Modular Routers (`backend/api/routers/`)
- `command_center.py`: `GET /api/v1/command-center?sport=all|nfl|nba|mlb|nhl` -> `CommandCenterResponse`
- `swipe_deck.py`: `GET /api/v1/swipe-deck?sport=...&category=...&limit=30` -> `SwipeDeckResponse`
- `articles.py`:
  - `GET /api/v1/articles?sport=...&limit=20` -> `ArticleListResponse`
  - `GET /api/v1/articles/{slug}` -> `ScrollytellingArticle` (404 if missing or unpublished)
- `portfolio.py`:
  - `GET /api/v1/portfolio/current?sport=...` -> `PortfolioCurrentResponse`
  - `GET /api/v1/portfolio/performance?sport=...` -> `PortfolioPerformanceResponse`
- `quant.py`:
  - `GET /api/v1/quant/correlations?sport=...&game_id=...` -> `CorrelationsResponse`
  - `POST /api/v1/quant/simulate` (`MonteCarloRequest` -> `MonteCarloResult` via `asyncio.to_thread`)
- `ops.py`:
  - `GET /api/v1/ops/status` -> `OpsStatusResponse` (`data_mode="api"`, `github_actions_url` from env)
  - `POST /api/v1/ops/trigger` (`OpsTriggerRequest` -> `OpsTriggerResponse`, `X-Ops-Key` guarded)

### 3. Shared Query Service Export
- Keep read query builders cleanly structured in `backend/api/services.py` (taking a DuckDB connection) so Subagent 7's `automation/export_static.py` can call the EXACT same contract-validated builder functions to export static JSON snapshots with 100% API/Static parity!

## Pre-Handoff Verification
1. `git diff --name-only main...HEAD` shows ONLY `backend/api/**`.
2. `ruff check backend/api && ruff format --check backend/api`
3. `mypy --strict backend/api`
4. FastAPI `TestClient` checks pass for every endpoint + `X-Ops-Key` 401 guard.
