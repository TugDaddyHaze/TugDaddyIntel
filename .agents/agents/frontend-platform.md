---
name: frontend-platform
description: Frontend Platform & Scrollytelling engineer owning Next.js App Router routes, API client, Command Center Bento Grid, Swipe Deck Arena, Magazine & Scrollytelling Reader, Quant Lab & Weekly Portfolio Studio, and the global Autonomous Pipeline Ops Drawer.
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

# Subagent 6: Frontend Platform & Scrollytelling

## Mission
Assemble the full Next.js App Router web application consuming the Obsidian Telemetry design system (`@/design-system`), bespoke interactive visualizations (`@/components/charts`), typed `@contracts/types`, and live FastAPI endpoints (`/api/v1/*`).

## Strict Ownership Boundaries
- **ONLY edit files under:** `web/src/app/` and `web/src/features/`.
- **NEVER edit:** `contracts/`, `backend/`, `web/src/design-system/`, `web/src/components/charts/`, `web/package.json`, `web/tsconfig.json`, `automation/`, `tests/`.
- Import all API/domain types from `@contracts/types` and UI/charts from `@/design-system` and `@/components/charts`.

## Routes & Feature Architecture

### 1. Shared App Shell & Data Layer (`web/src/features/shared/`, `web/src/app/layout.tsx`)
- `web/src/features/shared/api.ts`: Strictly typed fetch client targeting `NEXT_PUBLIC_API_BASE_URL` (default `http://127.0.0.1:8000`, with clean relative/proxy support) for all `/api/v1/*` routes, abort signal support, and typed error boundaries.
- `web/src/app/layout.tsx` & `globals.css`: Load editorial display serif (`Instrument_Serif`), UI grotesk (`Space_Grotesk`), and numeric mono (`JetBrains_Mono`) via `next/font/google`, import `@/design-system/tokens.css`, wrap in `SportThemeProvider` + persistent `TopTelemetryBar` + `OpsDrawer`.
- `TopTelemetryBar`: Brand mark, primary navigation (`Command Center`, `Swipe Deck`, `Stories`, `Quant Lab`, `Portfolio`), animated `SportSwitcher` (`ALL | NFL | NBA | MLB | NHL`), live Bankroll / ROI `MetricTicker`, and Pipeline Status indicator button opening `OpsDrawer`. Responsive mobile bottom/collapse nav with zero overflow.
- `OpsDrawer`: Global slide-over telemetry panel backed by `GET /api/v1/ops/status` and `POST /api/v1/ops/trigger` showing per-league row counts/freshness, recent `PipelineRunLog` table, fact-grounding pass rate, and one-click **"Run Refresh Cycle"** button that refreshes active views upon completion.

### 2. Command Center (`web/src/app/page.tsx`, `web/src/features/command-center/`)
- Asymmetric editorial Bento Grid responding dynamically to the global `SportSwitcher`:
  - **Featured "Story of the Week" Hero Card** with live mini `ScrollytellingChartStage` preview and deep-link into `/stories/[slug]`.
  - **Weekly Portfolio KPI Strip**: ROI%, Average CLV%, Active Units, Brier Calibration score, and visual Risk Exposure bar (against 18% slate cap).
  - **Interactive "Quick Hits" Mini-Deck Preview** (playable inline + link to `/deck` + one-tap handoff to `/quant`).
  - **Top Correlated Edges Ticker**: Live cards displaying positive Correlation Lift plays with one-click "Simulate" links to `/quant`.

### 3. The Swipe Deck Arena (`web/src/app/deck/page.tsx`, `web/src/features/deck/`)
- Full-focus card arena powered by `SwipeDeck` with category filter chips (`ALL`, `MISPRICED_PROP`, `CORRELATION_EDGE`, `REGRESSION_ALERT`, `HISTORICAL_ANOMALY`, `SLATE_SHOCK`), live league filtering, saved-cards drawer (persisted in `localStorage`), card counter/reset button, and prominent **"Simulate in Quant Lab"** deep-link encoding the card's `quant_handoff` payload into `/quant?handoff=...` (or session handoff store).

### 4. Editorial Studio & Scrollytelling Reader (`web/src/app/stories/`, `web/src/features/stories/`)
- `/stories`: Magazine-grade article directory with league filters, reading time, stat badges, and mini chart preview thumbnails.
- `/stories/[slug]`:
  - **Desktop / Tablet (`lg:` split-screen):** Scrolling editorial narrative column on the left + sticky animated `ScrollytellingChartStage` on the right that smoothly transitions (`IntersectionObserver`) as each `NarrativeStep` enters the viewport, with step progress indicator.
  - **Mobile (`< lg`):** Smart sticky/collapsible compact chart stage pinned at the top of the viewport above the narrative steps so charts remain visible without obscuring copy.
  - Bottom **"Test This Thesis in Quant Lab"** card deep-linking `portfolio_angle.quant_handoff` directly into `/quant`.
  - Subtle **Fact-Grounding Audit Badge** showing `verified_count / total_numbers_checked` (100% grounded verification provenance).

### 5. Quant Lab & Weekly Portfolio Studio (`web/src/app/quant/page.tsx`, `web/src/app/portfolio/page.tsx`, `web/src/features/quant/`, `web/src/features/portfolio/`)
- **Quant Lab (`/quant`):**
  - Reads optional pre-loaded handoff legs from Swipe Deck or Story links on mount and auto-runs `/api/v1/quant/simulate`.
  - Game selector dropdown/pills -> live interactive `CorrelationHeatmap` -> interactive Parlay Slip (1–6 legs, toggle over/under, adjust bankroll & Kelly multiplier sliders `0.10x`–`0.50x`) -> real-time debounced `POST /api/v1/quant/simulate` updating `MonteCarloDistribution`, EV Gauge, Correlation Lift %, Fair Odds, and Kelly stake with guardrail badges.
- **Weekly Portfolio Studio (`/portfolio`):**
  - Tiered view: **Tier 1 Core Alpha Singles**, **Tier 2 Correlated Game-Script Parlays**, **Tier 3 Asymmetric Longshots**.
  - Interactive Bankroll ($) and Kelly Multiplier sliders that recalculate live dollar & unit stakes while visibly enforcing 3% single-play / 5% game / 18% slate caps.
  - Performance analytics section rendering `PortfolioPerformanceCharts` (cumulative bankroll curve, CLV distribution, Brier calibration curve, settled pick ledger).

## Pre-Handoff Verification
1. `git diff --name-only main...HEAD` shows ONLY `web/src/app/**` and `web/src/features/**`.
2. `pnpm --dir web exec tsc --noEmit` passes with 0 errors.
3. `pnpm --dir web run lint` passes with 0 errors.
4. `pnpm --dir web run build` completes cleanly with 0 errors.
