# AGENTS.md — TugDaddyIntel v2.0 Root Engineering Governance & Multi-Agent Constitution

**Project:** **TugDaddyIntel** — Autonomous Multi-Sport Intelligence, Quant Portfolio & Interactive Media Platform (Direction B: Editorial Sportsbook Magazine + 124-Team Color Identity Engine)  
**Leagues Covered:** NFL (canonical TugDaddyBets Quant Engine), NBA, MLB, NHL  
**Hosting Architecture:** Dual-Mode `$0/mo` Static-First (`NEXT_PUBLIC_DATA_MODE=static` + Browser Web Worker Copula + GitHub Actions `data` branch feed) seamlessly upgradeable to Live FastAPI (`NEXT_PUBLIC_DATA_MODE=api`)  
**Repository Root:** `/home/antigravity/TugDaddyHaze/TugDaddyIntel`

---

## 1. Architecture & Four-Pillar Spine

All four platform pillars run on a single normalized DuckDB analytical warehouse (`${DATA_DIR}/sports_intel.duckdb`) backed by partitioned Parquet snapshots (`${DATA_DIR}/parquet/{league}/`) and governed by locked contracts under `contracts/`:

1. **Multi-Sport Analytics Lakehouse** (`backend/ingestion/`, `backend/db/`) — Unified ingestion across NFL (`nflreadpy`), NBA (`nba_api`), MLB (`statsapi.mlb.com` + `pybaseball`), NHL (`api-web.nhle.com/v1/`), pluggable `OddsProvider` with Power De-Vigging, 0–100 `GameWeatherTelemetry`, plus deterministic multi-season Replay/Seed mode (`--mode replay`) covering all 4 leagues out of the box with zero API keys.
2. **TugDaddyBets Quantitative Portfolio & Correlation Lab** (`backend/quant/`) — Canonical TugDaddyBets NFL quant specification generalized across all 4 leagues: Power De-Vigging ($q_1^k + q_2^k = 1$), 0.55/0.45 Season/L4 rolling weights, Weibull in-game injury survival hazard, Empirical Bayes $\tau_{\text{dyn}}$ market shrinkage, Ledoit-Wolf shrinkage + nearest-PSD projection, 25,000-draw Gaussian Copula parlay simulation, Exact $2^M$ Atomic Bitmask Convolution ($M \le 16$, Copula fallback for $M > 16$), 70/30 High-Floor 3-tier portfolio construction with Max 1 Parlay/Player & hard 3%/5%/18% Kelly caps, CLV/ROI/Brier grading, and all 6 v1.9.0 defects remediated.
3. **Autonomous Editorial & Micro-Content Studio** (`backend/editorial/`) — Pluggable `google-genai` Gemini adapter with deterministic high-craft narrative compiler fallback, producing Scrollytelling long-form articles, 24–32 Swipe Deck "Quick Hits", gated by a programmatic Fact-Grounding Validator hard gate.
4. **Broadcast-Grade Dual-Mode Web Experience** (`web/`) — Next.js App Router + React 19 + TypeScript + Tailwind CSS v4 + `motion` (`motion/react` + `LazyMotion`) + D3/Visx implementing **Direction B (Editorial Sportsbook Magazine)** with the **124-Team Color Identity Engine**, interactive **Edge Compass**, 5-lens notched tickets, true card-deck swipes, everyday `$50`+ bankroll sizing, static-export support (`NEXT_EXPORT=true`), same-origin port-3000 `/api` proxy, and a 60fps TypeScript Web Worker Gaussian Copula simulator (`copula.worker.ts`) with verified Python parity.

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

## 5. TypeScript, Frontend Design System & UX Governance (`web/`)

- **Stack & Contracts:** Next.js 15+ (App Router), React 19, TypeScript 5.x (`strict: true`, `noUncheckedIndexedAccess: true`), Tailwind CSS v4, `motion` (`motion/react` + `LazyMotion`), D3 + Visx, Lucide React. Always import domain/API types from `@contracts/types` (never redefine backend interfaces in `web/src/`).
- **Type & Lint Gates:** `tsc --noEmit` (0 errors) and ESLint (0 errors, 0 warnings, no `any`).
- **Brand & Asset Lock:** Display brand is **TugDaddyIntel** (`web/src/design-system/brand.ts`). Preserve the authentic TD logo under `web/public/brand/`; never replace or overwrite it.

### 5.1 Direction B (Editorial Sportsbook Magazine) + 124-Team Color Identity Engine
- **Visual North Star:** Bold condensed display headlines (`Barlow Condensed`) + tabular monospaced telemetry (`JetBrains Mono`, `font-mono tabular-nums` on every odds, probability, EV%, z-score, bankroll, and unit figure), neutral obsidian + bone-white shell with pinpoint league accents, warm off-white sculptural notched physical ticket slips, and jet-black embedded telemetry viewports (`TelemetryFocusStage`).
- **124-Team Registry (`web/src/design-system/teamColors.ts`):** Every NFL (32), NBA (30), MLB (30), and NHL (32) team uses tuned `{ primary, secondary, stubBg, textOnStub, glowRgb }` WCAG AA tokens. Ticket stubs use the player's team `stubBg`, contrast-safe `textOnStub`, a `2px` secondary pinstripe along the perforation, and smart monograms (`JG DET` on player props, `STACK` / team-pair `DET/DEN` on multi-leg stacks, `O/U` on totals). Multi-team parlays use duotone top filaments and `3px` team-colored left spines on leg rows; scroll-linked depth (`ScrollDepthCard` + `useTeamAura`) shifts a subtle 8–12% radial team glow behind the living sport-blueprint backdrop.
- **Hard Visual Bans:**
  - **ZERO** `Instrument Serif` anywhere.
  - **ZERO** generic SaaS gray KPI box grids.
  - **ZERO** raw developer enums (`SINGLE_PLAY_CAP_3.0%`, etc.) in visible UI.
  - **ZERO** indoor weather badges: strictly suppress `WX` pills on `NBA`, `NHL`, indoor NFL domes (`DET`, `MIN`, `NO`, `ATL`, `DAL`, `IND`, `HOU`, `ARI`, `LAR`, `LAC`, `LV`), and indoor MLB domes via `isOutdoorWeatherEligible()` / `WeatherGaugeBadge`.
  - Keep `+EV` / positive synergy strictly **Emerald** and `-EV` / inverse strictly **Crimson**.

### 5.2 Focal Visualizations, Swipe Mechanics & Everyday Bankroll Ergonomics
- **Command Center (`/`) — Interactive 180° Edge Compass (`EdgeCompass.tsx`):**
  - Keep top chrome to a single-line masthead (`Edge Command`) + slim horizontal Live Telemetry Tape (`BANKROLL`, `NET`, `RISK %`) so the **Edge Compass** renders immediately above the fold on `390px` mobile and `1440px` desktop. Never revert to a scatter plot or add redundant hero navigation buttons.
  - Span three labeled zones (`HIGH FLOOR` · `STACKS` · `TAIL UPSIDE`) with `ALL | FLOOR | STACKS | TAIL` filter chips, conviction-normalized team-colored spokes, horizontal-intent pointer scrubbing + `< >` steppers, an obsidian cockpit readout (`WIN / EV / CONV`) that never collides with spokes, and an integrated spotlight strip with a 1-sentence pitch (abbreviation-safe sentence splitting for `J.J.`, `St.`, `Jr.`, `vs.`), odds, cent-precise stake, `Jump to Slip`, and `Sim in Lab`.
- **Edge Deck (`/deck`) — True Card-Deck Swipe (`SwipeDeck.tsx`):**
  - Whole-card horizontal drag (`drag="x"`, `dragDirectionLock`, visible `deck-next-card-peek`, boundary rubber-banding) cycles plays (`Play 1 -> Play 2 -> Play 3`).
  - Inner visualizations (`TREND | DIST | MATCHUP | CALIB | BOOKS`) switch **ONLY** via tap on the segmented lens bar or `< >` buttons inside the dark viewport — never hijack whole-card swipes to flip inner lenses.
  - Multi-leg stacks MUST display true combined odds (`computeCombinedAmericanOdds`, never leg 1's `-110`) + compact 2–3 row leg list. Category filters must wrap cleanly with zero right-edge clipping.
- **Notched Action Tickets (`/`, `/portfolio` — `NotchedActionTicket.tsx`):**
  - Disable whole-card dragging for smooth vertical scrolling. Render full non-truncated titles, place the 1–2 sentence elevator pitch directly below the colored stub (above legs & chart), explicitly list every leg (`Player · Market · Line · Odds`), and keep a single subtle inline `Best: <BOOK> <ODDS>` tag in the stub (full 4-book grid lives inside `BOOKS`).
- **5-Lens Focus Stage (`TelemetryFocusStage.tsx`) & `/stories` Covers:**
  - `TREND`: left Y-axis ticks (min/line/max), emerald/crimson split-area shading, peak/low/latest callouts, non-colliding `LINE` pill.
  - `DIST`: wide bars with direct `%` callouts above bars, glowing vertical `LINE` threshold dividing Emerald Win Zone vs. Slate Miss Zone, `Win Zone · Breakeven` header chip.
  - `MATCHUP`: custom SVG 5-axis tactical radar (`Form · Volume · Matchup · Pace · Value`) + `L5 Avg` & `Season` comparison bars vs. `Posted Line`.
  - `CALIB`: calibration waterfall + 4-state regimes + guardrails summary; `BOOKS`: 2×2 book grid + Middle Radar.
  - `/stories` cover cards cycle across `QUADRANT SCATTER`, `TRAJECTORY SPARK`, and `DISTRIBUTION SPLIT` with matching titles and width-clamped SVG margins/domains (zero horizontal overflow at `390px` and `1440px`).
  - `/quant` defaults to the radial **Correlation Constellation** (`CorrelationConstellation.tsx`) with seamless toggle to `CorrelationHeatmap`.
- **Everyday Bankroll & Unit Sizing (`telemetryBus.ts`, `useBankrollConfig`):**
  - Bounds & defaults: **`$50` min bankroll**, **`$100` default** (`1u = $10`), **`$5` min fixed unit**, supporting **Fixed `1u` (default)** and **Auto `%` of bankroll** modes with quick presets (`$50..$5k` bankroll, `$5..$100` unit), direct numeric inputs, and a stepped logarithmic slider (`$50` → `$25,000`), persisted in `localStorage` and synced globally across `/`, `/deck`, `/quant`, `/portfolio`, and the top-bar `1U` popover.
  - Format stakes/payouts with `formatStakeDollars()` (`$X.XX` cents whenever bankroll `< $1,000`) so small Kelly wagers never truncate to `$0`. Backend/Pydantic `bankroll` fields MUST continue accepting `>= 50` with zero `422` errors.

### 5.3 Whole-App Zero-Junk Governance (4-Question Kill Test)
Every visible text block, badge, button, icon, and border across `/`, `/deck`, `/stories`, `/stories/read`, `/quant`, `/portfolio`, and global chrome must pass:
1. **Purpose:** Directly helps evaluate an edge, take an action, or navigate — delete decorative filler or model self-congratulation.
2. **Zero Duplication:** Keep each metric/rule/action once per viewport (no redundant `ACTIVE PLAY DOSSIER`, no outer 4-book pills on tickets, no `ACTIVE` leg badges, no repeated single-player sub-cards, no clipped bottom yellow guardrail pills, no repeated `100% Grounded` badges or duplicate regime-weight strings).
3. **Zero Instructional Clutter:** No verbose masthead subtitles, no swipe-how-to footnotes, and a single quiet 1-line global footer (`TugDaddyIntel · Quantitative modeling for informational purposes only.`).
4. **Natural Sports-Product Language:** Never ship robotic internal micro-copy (`LENS 01`, `Delta:`, `QUANT LAB HANDOFF LEGS`).

### 5.4 Port-3000 Same-Origin `/api` Proxy & Dual-Mode Dev/Build Setup
- **Same-Origin Proxy Invariant:** `web/next.config.ts` rewrites `/api/:path*` → `${INTERNAL_API_ORIGIN}/api/:path*` (default `http://127.0.0.1:8000`) whenever `NEXT_EXPORT !== "true"`.
- **Client Fetch Rule (`web/src/features/shared/api.ts`):** `resolveApiBaseUrl()` MUST normalize empty or loopback origins (`localhost`, `127.0.0.1`, `0.0.0.0`) to `""` so browser traffic ALWAYS calls relative same-origin `/api/v1/...` through port `3000` (preventing CORS issues and sandbox loopback-port blocks). Never hardcode `http://localhost:8000` in browser fetches.
- **Local Dev (`./scripts/dev.sh`):** Runs the 8-stage replay cycle, boots FastAPI on `127.0.0.1:8000`, and starts Next.js on `:3000` with `NEXT_PUBLIC_DATA_MODE=api`, `INTERNAL_API_ORIGIN=http://127.0.0.1:8000`, and `NEXT_PUBLIC_STATIC_DATA_BASE_URL=/data`.
- **Dual-Mode Build Hygiene:** Stop `./scripts/dev.sh` and clear `rm -rf web/.next` before production builds. Verify both `pnpm --dir web run build` and `NEXT_EXPORT=true NEXT_PUBLIC_DATA_MODE=static pnpm --dir web run build` pass (keep `.next` cache between those two builds so Google Font metadata is reused).
- **Motion & Accessibility:** Wrap animations in `<LazyMotion features={domMax}>` + `<MotionConfig reducedMotion="user">`, animate GPU-only properties (`transform`, `opacity`, `clip-path`), keep semantic landmarks, single `<h1>` per route, ARIA labels, keyboard support, and stable `data-testid` hooks.

---

## 6. Verification & Release Gate

A phase or PR is **NOT** complete until all applicable checks pass:
1. Contract sync check: `python3 contracts/generate_contracts.py --check`
2. Python static checks: `ruff check . && ruff format --check . && mypy --strict contracts backend automation`
3. Frontend static & dual-mode build checks: `pnpm --dir web exec tsc --noEmit && pnpm --dir web run lint && pnpm --dir web run build && NEXT_EXPORT=true NEXT_PUBLIC_DATA_MODE=static pnpm --dir web run build`
4. End-to-end replay pipeline: `python -m automation.runner --sport all --mode replay` exits 0, populates all 4 leagues in `data/sports_intel.duckdb` + `data/parquet/{nfl,nba,mlb,nhl}/`, and achieves 100% Fact-Grounding audit pass rate.
5. Adversarial QA suite: `pytest tests/` passes 100% (Hypothesis math invariants, Fact-Grounding rejection tests, API contract schema validation).
6. Live Browser Verification: Browser subagent verifies desktop (`1440x900`) and mobile (`390x844`) viewports across `/`, `/deck`, `/stories`, `/stories/read`, `/quant`, `/portfolio`, and the Ops Drawer with zero console/page errors and zero broken assets.
