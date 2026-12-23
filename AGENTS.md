# AGENTS.md — TugDaddyBets v2.0 Root Engineering Governance & Multi-Agent Constitution

**Project:** **TugDaddyBets** — Autonomous Multi-Sport Intelligence, Quant Portfolio & Interactive Media Platform ("Obsidian Telemetry")  
**Leagues Covered:** NFL (canonical TugDaddyBets Quant Engine), NBA, MLB, NHL  
**Hosting Architecture:** Dual-Mode `$0/mo` Static-First (`NEXT_PUBLIC_DATA_MODE=static` + Browser Web Worker Copula + GitHub Actions `data` branch feed) seamlessly upgradeable to Live FastAPI (`NEXT_PUBLIC_DATA_MODE=api`)  
**Repository Root:** `/home/antigravity/sports-intel`

---

## 1. Architecture & Four-Pillar Spine

All four platform pillars run on a single normalized DuckDB analytical warehouse (`${DATA_DIR}/sports_intel.duckdb`) backed by partitioned Parquet snapshots (`${DATA_DIR}/parquet/{league}/`) and governed by locked contracts under `contracts/`:

1. **Multi-Sport Analytics Lakehouse** (`backend/ingestion/`, `backend/db/`) — Unified ingestion across NFL (`nflreadpy`), NBA (`nba_api`), MLB (`statsapi.mlb.com` + `pybaseball`), NHL (`api-web.nhle.com/v1/`), pluggable `OddsProvider` with Power De-Vigging, 0–100 `GameWeatherTelemetry`, plus deterministic multi-season Replay/Seed mode (`--mode replay`) covering all 4 leagues out of the box with zero API keys.
2. **TugDaddyBets Quantitative Portfolio & Correlation Lab** (`backend/quant/`) — Canonical TugDaddyBets NFL quant specification generalized across all 4 leagues: Power De-Vigging ($q_1^k + q_2^k = 1$), 0.55/0.45 Season/L4 rolling weights, Weibull in-game injury survival hazard, Empirical Bayes $\tau_{\text{dyn}}$ market shrinkage, Ledoit-Wolf shrinkage + nearest-PSD projection, 25,000-draw Gaussian Copula parlay simulation, Exact $2^M$ Atomic Bitmask Convolution ($M \le 16$, Copula fallback for $M > 16$), 70/30 High-Floor 3-tier portfolio construction with Max 1 Parlay/Player & hard 3%/5%/18% Kelly caps, CLV/ROI/Brier grading, and all 6 v1.9.0 defects remediated.
3. **Autonomous Editorial & Micro-Content Studio** (`backend/editorial/`) — Pluggable `google-genai` Gemini adapter with deterministic high-craft narrative compiler fallback, producing Scrollytelling long-form articles, 24–32 Swipe Deck "Quick Hits", gated by a programmatic Fact-Grounding Validator hard gate.
4. **Broadcast-Grade Dual-Mode Web Experience** (`web/`) — Next.js App Router + React 19 + TypeScript + Tailwind CSS v4 + `motion` (`motion/react` + `LazyMotion`) + D3/Visx implementing the TugDaddyBets "Obsidian Telemetry" design system, dynamic 5-league theme engine, static-export support (`NEXT_EXPORT=true`), and a 60fps TypeScript Web Worker Gaussian Copula simulator (`copula.worker.ts`) with verified Python parity.

---

## 2. Strict Directory Ownership (Zero-Overlap Rule)

No two concurrent `/swarm` workers may ever write to the same directory. Every worker MUST verify `git diff --name-only main...HEAD` before posting `[done]` to prove zero out-of-bounds edits.

| Role | Agent File | Owned Directories / Files | Phase |
| :--- | :--- | :--- | :--- |
| **Lead Architect (Swarm Coordinator)** | *(Coordinator)* | `AGENTS.md`, `.gitignore`, `pyproject.toml`, `contracts/**`, `.agents/agents/**`, root `web/` config (`web/package.json`, `web/tsconfig.json`, `web/next.config.ts`, `web/postcss.config.mjs`, `web/eslint.config.mjs`) | Phase 0 + Merges |
| **Subagent 1: Multi-Sport Data Engineer** | `.agents/agents/data-engineer.md` | `backend/ingestion/**`, `backend/db/**` | Phase 1 |
| **Subagent 2: Quant & Anomaly Engine** | `.agents/agents/quant-engine.md` | `backend/quant/**` | Phase 1 |
| **Subagent 3: Autonomous Editorial Studio** | `.agents/agents/editorial-studio.md` | `backend/editorial/**` | Phase 2 |
| **Subagent 4: FastAPI Gateway** | `.agents/agents/api-gateway.md` | `backend/api/**` | Phase 2 |
| **Subagent 5: Design System, Motion & Data Viz** | `.agents/agents/design-system.md` | `web/src/design-system/**`, `web/src/components/charts/**` | Phase 1 |
| **Subagent 6: Frontend Platform & Scrollytelling** | `.agents/agents/frontend-platform.md` | `web/src/app/**`, `web/src/features/**` | Phase 2 |
| **Subagent 7: Autonomous Ops & Adversarial QA** | `.agents/agents/ops-qa.md` | `automation/**`, `tests/**`, `.github/workflows/**`, `scripts/**`, `docker-compose.yml`, `Dockerfile.*`, `netlify.toml`, `web/public/_redirects` | Phase 3 |

### Contract Lock Rule
- `contracts/` is **STRICTLY READ-ONLY** for Subagents 1–7 after Phase 0 sign-off.
- If a subagent discovers a missing field, schema mismatch, or new query parameter need, it MUST NOT edit `contracts/`. Instead, report the exact required change to the Lead Architect, who updates `contracts/models.py` (or `contracts/db_schema.sql`), runs `python3 contracts/generate_contracts.py`, commits to `main`, and syncs active worktrees.

---

## 3. Git Worktree & Merge Conventions

Parallel subagents operate in isolated Git worktrees located outside the repository root to prevent watcher, linter, and test-discovery collisions:

```
/home/antigravity/sports-intel/                            # main repo (Lead Architect)
/home/antigravity/sports-intel-worktrees/
  ├── data-engineer/        (branch: agent/p1/data-engineer)
  ├── quant-engine/         (branch: agent/p1/quant-engine)
  ├── design-system/        (branch: agent/p1/design-system)
  ├── editorial-studio/     (branch: agent/p2/editorial-studio)
  ├── api-gateway/          (branch: agent/p2/api-gateway)
  ├── frontend-platform/    (branch: agent/p2/frontend-platform)
  └── ops-qa/               (branch: agent/p3/ops-qa)
```

### Branching & Merge Protocol
1. **Branch naming:** `agent/p<phase>/<role>` (e.g., `agent/p1/quant-engine`).
2. **Commit messages:** Conventional Commits (`feat(quant): ...`, `fix(api): ...`, `chore(contracts): ...`, `test(qa): ...`).
3. **Pre-merge checks (run inside worktree before signaling completion):**
   - Ownership check: `git diff --name-only main...HEAD` contains ONLY files inside `owned_paths`.
   - Python checks (Subagents 1–4, 7): `ruff check <owned_dirs>`, `ruff format --check <owned_dirs>`, `mypy --strict <owned_dirs>`.
   - TypeScript checks (Subagents 5–6): `pnpm --dir web exec tsc --noEmit`, `pnpm --dir web run lint`.
4. **Merge order at phase gates:**
   - Lead Architect merges each worktree branch into `main` with `--no-ff`, runs cross-boundary integration checks, removes finished worktrees (`git worktree remove`), and cuts the next phase's worktrees from the updated `main`.

---

## 4. Python Coding Standards (`backend/`, `automation/`, `contracts/`, `tests/`)

- **Runtime:** Python 3.12+, managed via `uv` (`.venv` at repo root).
- **Static Typing:** `mypy --strict` must pass with 0 errors across all Python packages. All public functions, methods, and class attributes must have explicit type annotations.
- **Linting & Formatting:** `ruff check` and `ruff format --check` must pass with 0 warnings (`line-length = 100`, rules `E, F, I, UP, B, SIM, ANN, RUF`).
- **Validation:** Use Pydantic v2 models from `contracts.models` for every service boundary and API response. Never hand-roll ad-hoc dictionaries where a contract model exists.
- **Numerical Hygiene:**
  - Never allow `NaN`, `inf`, or `-inf` to enter DuckDB rows or JSON responses. Explicitly validate with `math.isfinite()` / `np.all(np.isfinite(...))`.
  - Every stochastic or synthetic generator MUST accept an explicit `seed: int` parameter and use `numpy.random.default_rng(seed)` (never mutate global `np.random.seed`).
  - Guard all denominators (`max(denom, 1e-9)` or explicit zero-sample handling) so bye weeks, rookie 0-game logs, and missing odds never crash pipelines.
- **DuckDB Discipline:**
  - Use parameterized queries (`?` or `$param`) everywhere; never interpolate untrusted strings into SQL.
  - All ingestion writes must be idempotent (`INSERT OR REPLACE` / transactional upsert) so re-running the pipeline never duplicates records.
- **Data Connector Compliance:**
  - NFL MUST use `nflreadpy` and current `stats_player` / `stats_team` / play-by-play / schedules Parquet releases. NEVER import or reference deprecated `nfl_data_py` or legacy `player_stats` files.
  - External API keys (`ODDS_API_KEY`, `GEMINI_API_KEY`) are strictly optional; every component must gracefully default to its synthetic/deterministic adapter when keys are unset, and NEVER log secrets.

---

## 5. TypeScript & Frontend Coding Standards (`web/`)

- **Stack:** Next.js 15+ (App Router), React 19, TypeScript 5.x (`strict: true`, `noUncheckedIndexedAccess: true`), Tailwind CSS v4, `motion` (`motion/react` with `LazyMotion`), D3 + Visx, Lucide React.
- **Contract Type Sharing:** All domain and API types MUST be imported from `@contracts/types` (mapped to `../contracts/ts/types.ts`). Do NOT redefine backend payload interfaces in `web/src/`.
- **Type & Lint Gates:**
  - `tsc --noEmit` must pass with 0 errors.
  - ESLint must pass with 0 errors (`@typescript-eslint/no-explicit-any` disallowed).
- **Obsidian Telemetry Visual & Motion Rules:**
  - Consume design tokens exclusively from `web/src/design-system/` CSS variables (`--bg-canvas`, `--bg-surface`, `--bg-elevated`, `--accent-primary`, `--accent-secondary`, etc.).
  - Every odds figure, probability, EV%, z-score, bankroll, and unit counter MUST use `font-mono tabular-nums`.
  - Wrap interactive animations in `<LazyMotion features={domMax}>` and `<MotionConfig reducedMotion="user">`. Animate only GPU-composited properties (`transform`, `opacity`, `clip-path`). Never trigger layout thrashing during scroll or drag gestures.
  - Respect accessibility: semantic landmarks (`<header>`, `<nav>`, `<main>`, `<article>`), single `<h1>` per route, ARIA labels on interactive controls, keyboard navigation on Swipe Deck (Left/Right/Up/Enter arrows) and Correlation Heatmap, and unique `data-testid` attributes on key interactive surfaces for automated browser verification.

---

## 6. Verification & Release Gate

A phase or PR is **NOT** complete until all applicable checks pass:
1. Contract sync check: `python3 contracts/generate_contracts.py --check`
2. Python static checks: `ruff check . && ruff format --check . && mypy --strict contracts backend automation`
3. Frontend static checks: `pnpm --dir web exec tsc --noEmit && pnpm --dir web run lint && pnpm --dir web run build`
4. End-to-end replay pipeline: `python -m automation.runner --sport all --mode replay` exits 0, populates all 4 leagues in `data/sports_intel.duckdb` + `data/parquet/{nfl,nba,mlb,nhl}/`, and achieves 100% Fact-Grounding audit pass rate.
5. Adversarial QA suite: `pytest tests/` passes 100% (Hypothesis math invariants, Fact-Grounding rejection tests, API contract schema validation).
6. Live Browser Verification: Browser subagent verifies desktop (`1440x900`) and mobile (`390x844`) viewports across `/`, `/deck`, `/stories`, `/stories/[slug]`, `/quant`, `/portfolio`, and the Ops Drawer with zero console/page errors and zero broken assets.
