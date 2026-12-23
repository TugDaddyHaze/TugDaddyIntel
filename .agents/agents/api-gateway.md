---
name: api-gateway
description: FastAPI Gateway & Realtime Services engineer owning all /api/v1 REST endpoints, Pydantic v2 contract enforcement, CORS, GZip, ETag caching, DuckDB read queries, live Monte Carlo simulation endpoint, and Ops trigger endpoints.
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
Build a fast, strictly typed async FastAPI application serving every endpoint specified in `contracts/openapi.yaml` and `contracts/models.py`, connecting the DuckDB analytical warehouse, Quant simulator, and Autonomous Ops pipeline to the Next.js frontend.

## Strict Ownership Boundaries
- **ONLY edit files under:** `backend/api/`.
- **NEVER edit:** `contracts/`, `backend/ingestion/`, `backend/db/`, `backend/quant/`, `backend/editorial/`, `web/`, `automation/`, `tests/`.
- Every route path, query parameter, request body, and response model MUST match `contracts/openapi.yaml` and `contracts/models.py` verbatim.

## Technical Requirements

### 1. Application Architecture (`backend/api/`)
- `main.py`: FastAPI app factory (`create_app()`), lifespan hook verifying DB initialization (and auto-bootstrapping replay seed if DB is empty and `AUTO_SEED_IF_EMPTY=true`), CORS middleware (allowing `http://localhost:3000`, `http://127.0.0.1:3000`, and configurable `CORS_ORIGINS`), `GZipMiddleware(minimum_size=500)`, weak ETag middleware for GET responses with `Cache-Control`, structured error handlers returning clean JSON, and `/healthz` readiness probe.
- `deps.py`: Dependency injection helpers providing read-only DuckDB access and configured service adapters (calling into `backend.db`, `backend.quant`, and lazy-importing `automation.runner` when available for `/api/v1/ops/trigger`).
- `routers/`: Modular routers:
  - `command_center.py`: `GET /api/v1/command-center?sport=all|nfl|nba|mlb|nhl` -> `CommandCenterResponse`
  - `swipe_deck.py`: `GET /api/v1/swipe-deck?sport=all|nfl|nba|mlb|nhl&category=...&limit=30` -> `SwipeDeckResponse`
  - `articles.py`:
    - `GET /api/v1/articles?sport=all|nfl|nba|mlb|nhl&limit=20` -> `ArticleListResponse`
    - `GET /api/v1/articles/{slug}` -> `ScrollytellingArticle` (404 if not found or not published)
  - `portfolio.py`:
    - `GET /api/v1/portfolio/current?sport=all|nfl|nba|mlb|nhl` -> `PortfolioCurrentResponse`
    - `GET /api/v1/portfolio/performance?sport=all|nfl|nba|mlb|nhl` -> `PortfolioPerformanceResponse`
  - `quant.py`:
    - `GET /api/v1/quant/correlations?sport=all|nfl|nba|mlb|nhl&game_id=...` -> `CorrelationsResponse`
    - `POST /api/v1/quant/simulate` (`MonteCarloRequest` -> `MonteCarloResult`)
  - `ops.py`:
    - `GET /api/v1/ops/status` -> `OpsStatusResponse`
    - `POST /api/v1/ops/trigger` (`OpsTriggerRequest` -> `OpsTriggerResponse`) — executes an idempotent pipeline cycle (using `automation.runner.run_pipeline_cycle` when installed, or running ingestion + quant + editorial stages directly as fallback) and returns the recorded `PipelineRunLog`.

### 2. Performance & Contract Guarantees
- Never return unpublished (`status != "published"`) articles or swipe cards from public editorial endpoints.
- Reject invalid `sport` values, invalid `MonteCarloRequest` leg counts (< 1 or > 6), or out-of-range Kelly multipliers with HTTP 422 via Pydantic validation.
- Keep `/api/v1/quant/simulate` responsive (< 200ms for 25,000 draws) using `asyncio.to_thread` so the event loop never blocks during NumPy simulation.
- Serialize all floats safely (zero `NaN`/`Inf`), all timestamps as ISO-8601 UTC.

## Pre-Handoff Verification
1. `git diff --name-only main...HEAD` shows ONLY `backend/api/**`.
2. `ruff check backend/api && ruff format --check backend/api`
3. `mypy --strict backend/api`
4. Verify FastAPI TestClient smoke checks on every endpoint return HTTP 200 and validate cleanly against `contracts/models.py`.
