---
name: frontend-platform
description: TugDaddyBets Dual-Mode (static|api) Frontend Platform & Scrollytelling engineer owning Next.js App Router routes, static-export-safe story reader, TypeScript Web Worker Gaussian Copula simulator, Command Center, Swipe Deck Arena, Quant Lab, Portfolio Studio, and Dual-Mode Ops Drawer.
subagent: true
phase: 2
owned_paths:
  - web/src/app/
  - web/src/features/
readonly_paths:
  - contracts/
  - web/src/design-system/
  - web/src/components/charts/
  - AGENTS.md
tools:
  - view_file
  - write_to_file
  - replace_file_content
  - run_command
---

# Subagent 6: TugDaddyBets Frontend Platform & Scrollytelling (Dual-Mode `$0/mo` Ready)

## Mission
Build the complete **TugDaddyBets** Next.js App Router web experience running seamlessly in BOTH:
- **`NEXT_PUBLIC_DATA_MODE=static`** (`$0/mo` Netlify / Cloudflare Pages / GitHub Pages static hosting reading JSON snapshots from `NEXT_PUBLIC_STATIC_DATA_BASE_URL` and running 25,000-draw Gaussian Copula simulations at 60fps inside a client-side **TypeScript Web Worker**).
- **`NEXT_PUBLIC_DATA_MODE=api`** (local dev & future paid FastAPI container hosting routing reads, `/api/v1/quant/simulate`, and `/api/v1/ops/trigger` to `NEXT_PUBLIC_API_URL`).

## Strict Ownership Boundaries
- **ONLY edit files under:** `web/src/app/` and `web/src/features/`.
- **NEVER edit:** `contracts/`, `backend/`, `web/src/design-system/`, `web/src/components/charts/`, `web/package.json`, `web/tsconfig.json`, `web/next.config.ts`, `automation/`, `tests/`.
- Import all brand constants, tokens, and components from `@/design-system` and `@/components/charts`, and ALL types from `@contracts/types`.

## Technical Requirements

### 1. Dual-Mode Data Abstraction (`web/src/features/shared/api.ts`)
- Read `DATA_MODE = (process.env.NEXT_PUBLIC_DATA_MODE === "api" ? "api" : "static")`.
- Read `STATIC_DATA_BASE_URL = process.env.NEXT_PUBLIC_STATIC_DATA_BASE_URL || "/data"`.
- Read `API_BASE_URL = process.env.NEXT_PUBLIC_API_URL || process.env.NEXT_PUBLIC_API_BASE_URL || "http://127.0.0.1:8000"`.
- Exact static snapshot path mapping (matching Subagent 7's `automation/export_static.py`):
  - `getCommandCenter(sport)` -> `static`: `${BASE}/command-center-${sport}.json` | `api`: `/api/v1/command-center?sport=${sport}`
  - `getSwipeDeck(sport, category?, limit?)` -> `static`: fetch `${BASE}/swipe-deck.json` and filter client-side by `sport`, `category`, `limit` | `api`: `/api/v1/swipe-deck?...`
  - `getArticles(sport, limit?)` -> `static`: fetch `${BASE}/articles/index.json` and filter client-side | `api`: `/api/v1/articles?...`
  - `getArticleBySlug(slug)` -> `static`: `${BASE}/articles/${slug}.json` | `api`: `/api/v1/articles/${slug}`
  - `getCurrentPortfolio(sport)` -> `static`: `${BASE}/portfolio/current-${sport}.json` | `api`: `/api/v1/portfolio/current?sport=${sport}`
  - `getPortfolioPerformance(sport)` -> `static`: `${BASE}/portfolio/performance-${sport}.json` (fallback `${BASE}/portfolio/performance.json`) | `api`: `/api/v1/portfolio/performance?sport=${sport}`
  - `getCorrelations(sport, gameId?)` -> `static`: fetch `${BASE}/correlations/${sport}/index.json` (which lists available games + default game_id) then `${BASE}/correlations/${sport}/${selectedGameId}.json` | `api`: `/api/v1/quant/correlations?...`
  - `simulateParlay(req)` -> `static`: invoke `runCopulaSimulationInWorker(req)` (TypeScript Web Worker!) | `api`: `POST /api/v1/quant/simulate`
  - `getOpsStatus()` -> `static`: `${BASE}/ops/status.json` | `api`: `/api/v1/ops/status`
  - `triggerOpsRefresh(req)` -> `api`: `POST /api/v1/ops/trigger` | `static`: throw/no-op (UI displays GitHub Actions workflow link/badge instead).

### 2. Browser TypeScript Quant Engine & Web Worker (`web/src/features/quant/quantEngine.ts`, `web/src/features/quant/copula.worker.ts`)
- **`quantEngine.ts`** (pure, importable in Node/TSX for Cross-Language Parity QA tests AND inside the Web Worker!):
  - Implement exact TugDaddyBets equations matching `backend/quant/`:
    - `powerDevig(odds1, odds2)` ($q_1^k + q_2^k = 1$, 40-iteration bisection)
    - `nearestPsdCorrelation(matrix)` (Jacobi eigendecomposition / spectral floor $\epsilon = 10^{-6}$ + diagonal rescaling)
    - `choleskyDecompose(psdMatrix)`
    - Seeded Mulberry32 + Box-Muller Gaussian Copula Monte Carlo (25,000 draws), Normal/LogNormal/Poisson inverse CDFs, Weibull survival hazard + Empirical Bayes $\tau_{\text{dyn}}$ market shrinkage
    - Exact Fractional Kelly sizing (`0.0` on $\text{EV} \le 0$, strict `3.0%` single-play cap)
    - 4-State Macro Game-Script Regime evaluation
    - `computeAtomicDistribution(...)` ($2^M$ exact bitmask when $M \le 16$; Monte Carlo fallback when $M > 16$).
- **`copula.worker.ts`**: Dedicated Web Worker wrapping `simulateParlayLocally(request: MonteCarloRequest): MonteCarloResult` so 25,000 draws run completely off the main thread at 60fps with zero jank (with clean synchronous fallback if `Worker` is unavailable in SSR/tests).

### 3. Routes & Static-Export-Safe Dynamic Article Reading (`web/src/app/`)
- `/` (`page.tsx`): Command Center Bento Grid (Featured Story + mini Scrollytelling preview, Portfolio KPI strip with 18% Slate Risk bar, Quick Hits Mini-Deck, Top Correlated Edges with Conviction & Weather Gauge badges).
- `/deck` (`deck/page.tsx`): Full-Focus Swipe Deck Arena with category filters, localStorage saved-cards drawer, keyboard navigation, and one-tap **"Simulate in Quant Lab"** handoff.
- `/stories` (`stories/page.tsx`): Magazine index linking every article card to `/stories/read?slug=${article.slug}` so newly published static JSON articles load instantly with ZERO Next.js rebuilds!
- `/stories/read` (`stories/read/page.tsx`): Client-hydrated Scrollytelling Reader (`useSearchParams()` wrapped in `<Suspense>`) loading `getArticleBySlug(slug)` dynamically from `articles/{slug}.json` (static) or `/api/v1/articles/{slug}` (API). Desktop/tablet split-screen sticky `ScrollytellingChartStage`; mobile pinned/collapsible top chart stage; Fact-Grounding Provenance badge; bottom "Test This Thesis in Quant Lab" card.
- `/quant` (`quant/page.tsx`): Interactive Quant Lab with Game Selector, live `CorrelationHeatmap`, Parlay Slip (1–6 legs, Over/Under toggle, Calibrated `ADJ` vs `RAW` toggle, Bankroll & Kelly sliders), 4-State Game-Script Regime tabs, and live `MonteCarloDistribution` + EV Gauge powered by either FastAPI or `copula.worker.ts` (clearly showing "Live Engine: Browser Web Worker (25k Copula)" or "Live Engine: FastAPI Quant Server").
- `/portfolio` (`portfolio/page.tsx`): Weekly Portfolio Studio displaying 70/30 High-Floor 3-tier breakdown (Core Alpha Singles, Correlated Game-Script Parlays with Max 1/Player badge, Asymmetric Longshots), interactive Bankroll & Kelly recalculation respecting 3%/5%/18% caps, Weather Gauge + Conviction badges, Exact $2^M$ Atomic Distribution histogram, Cumulative Bankroll/PnL, CLV, Brier Calibration, and Settled Ledger.
- **Global `OpsDrawer`**: Displays run history, league freshness, and 100% fact-grounding pass rate from `getOpsStatus()`. In `api` mode shows the **"Run Refresh Cycle"** trigger button; in `static` mode displays a clean **"Automated via GitHub Actions ($0/mo Static Feed)"** status badge + link to the workflow.

## Pre-Handoff Verification
1. `git diff --name-only main...HEAD` shows ONLY `web/src/app/**` and `web/src/features/**`.
2. `pnpm --dir web exec tsc --noEmit` and `pnpm --dir web run lint` pass with 0 errors.
3. BOTH `pnpm --dir web run build` (standard mode) AND `NEXT_EXPORT=true pnpm --dir web run build` (pure static export to `web/out/`) pass cleanly!
