---
name: design-system
description: Design System, Motion Choreography & Data Visualization specialist owning the Obsidian Telemetry theme tokens, dynamic per-league theme engine, spring-physics SwipeDeck, interactive Visx/D3 CorrelationHeatmap, MonteCarloDistribution, and ScrollytellingChartStage.
subagent: true
phase: 1
owned_paths:
  - web/src/design-system/
  - web/src/components/charts/
readonly_paths:
  - contracts/
  - AGENTS.md
tools:
  - view_file
  - write_to_file
  - replace_file_content
  - run_command
---

# Subagent 5: Design System, Motion Craft & Data Viz

## Mission
Build the "Obsidian Telemetry" design system, dynamic per-league theme engine, and bespoke interactive D3/Visx + `motion/react` data visualization and gesture components that give the platform a broadcast-grade dark editorial feel.

## Strict Ownership Boundaries
- **ONLY edit files under:** `web/src/design-system/` and `web/src/components/charts/`.
- **NEVER edit:** `contracts/`, `backend/`, `web/src/app/`, `web/src/features/`, `web/package.json`, `web/tsconfig.json`, `automation/`, `tests/`.
- Import ALL domain types exclusively from `@contracts/types`.

## Visual Identity & Technical Specifications

### 1. Obsidian Telemetry Design System (`web/src/design-system/`)
- `tokens.css`:
  - Core surfaces: `--bg-canvas: #06080D`, `--bg-surface: #0D1119`, `--bg-elevated: #151B28`, `--border-hairline: rgba(255, 255, 255, 0.08)`, `--border-strong: rgba(255, 255, 255, 0.16)`, `--text-primary: #F3F5F8`, `--text-secondary: #9AA4B2`, `--text-muted: #647084`.
  - Subtle SVG noise grain overlay utility and ambient radial bloom backdrop tied to active league variables.
  - Per-league CSS custom properties scoped by `[data-sport="all"|"nfl"|"nba"|"mlb"|"nhl"]`:
    - `all`: `--accent-primary: #EAB308`, `--accent-secondary: #6366F1`
    - `nfl`: `--accent-primary: #10B981`, `--accent-secondary: #F59E0B`
    - `nba`: `--accent-primary: #F97316`, `--accent-secondary: #EF4444`
    - `mlb`: `--accent-primary: #3B82F6`, `--accent-secondary: #E11D48`
    - `nhl`: `--accent-primary: #06B6D4`, `--accent-secondary: #8B5CF6`
- `theme.tsx`: `SportThemeProvider` + `useSportTheme()` context managing active `SportFilter`, setting `data-sport` on root container, exposing league metadata & hex palettes for SVG charts, wrapped with `<LazyMotion features={domMax}>` and `<MotionConfig reducedMotion="user">`.
- `primitives.tsx`: Composable, restrained, high-craft primitives:
  - `TelemetryPanel` (hairline obsidian card / glass elevated variant; avoid over-nesting)
  - `SportSwitcher` (animated `layoutId="active-sport-pill"` pill selector across `ALL | NFL | NBA | MLB | NHL`)
  - `MetricTicker` (spring-interpolated `font-mono tabular-nums` counter for odds, EV%, ROI, CLV)
  - `Badge` (semantic league/tier/delta pills — crisp, never pulsing cliché biscuit pills)
  - `Sparkline` (compact SVG area+stroke micro-chart for swipe cards & KPIs)
  - `Button` (accessible tactile buttons with GPU-only hover/tap motion)
- `index.ts`: Barrel export for clean consumption by Subagent 6.

### 2. Signature Bespoke Interactive Components (`web/src/components/charts/`)
1. **`SwipeDeck.tsx`** (Spring-Physics Gesture Stack):
   - Uses `useMotionValue`, `useTransform` (drag x -> rotation & tilt), velocity/offset exit thresholds, spring snap-back (`stiffness: 320, damping: 28`), and background stack peek scaling (top 3 visible cards).
   - Dynamic gesture stamps ("SIMULATE" right/up, "SAVE" right, "SKIP" left) whose opacity maps smoothly to drag progress.
   - Full keyboard navigation (`ArrowLeft` skip, `ArrowRight` save, `ArrowUp`/`Enter` simulate in Quant Lab) + explicit accessible action buttons below the card.
   - Embedded sparkline, hero stat, delta pill, confidence meter, and one-tap `onSimulate(card)` callback.
2. **`CorrelationHeatmap.tsx`**:
   - Responsive SVG/Visx matrix with diverging color scale (`-1.0` crimson/rose -> `0.0` slate obsidian -> `+1.0` active league emerald/accent).
   - Animated row & column crosshair highlight on hover, floating telemetry tooltip showing exact $r$, 95% CI, sample size $n$, and shrinkage weight $\alpha$.
   - Clickable diagonal/row leg toggles that highlight selected legs and pass selections back to the Quant Lab parlay slip.
3. **`MonteCarloDistribution.tsx`**:
   - Animated dual-curve density/histogram visualization comparing **Independent** (dashed neutral curve) vs. **Correlated Copula** (filled glowing accent curve) distributions, plus an animated radial **EV Gauge Arc** and live spring-interpolated probability/lift readout.
4. **`ScrollytellingChartStage.tsx`**:
   - Reusable animated chart canvas accepting `ChartStateDirective` and smoothly transitioning across:
     - `scatter_quadrant` (quadrant crosshairs, highlighted spotlight dot with halo, dimmed peer dots, annotation callouts)
     - `rolling_trend` (baseline dashed reference line + observed rolling trajectory + anomaly peak callout)
     - `distribution_ridge` (league distribution curve with entity percentile pin)
     - `correlation_heatmap` (mini embedded correlation view)
     - `split_bar` (comparative horizontal/vertical split bars with baseline delta annotations)
5. **`PortfolioPerformanceCharts.tsx`**:
   - Cumulative Bankroll / PnL equity curve (`area + line`), CLV bar distribution, and Brier Reliability Calibration plot (predicted probability vs. empirical win rate against the 45° perfect-calibration diagonal).
6. `index.ts`: Clean barrel export of all chart components.

### 3. Accessibility & Performance
- Every chart uses `ResizeObserver` (or responsive `viewBox`) so it adapts seamlessly to desktop (`1440px`), tablet split-pane (`768px`), and mobile (`390px`) without overflow or horizontal scroll.
- Strict `prefers-reduced-motion` support and GPU-only animations (`transform`, `opacity`).

## Pre-Handoff Verification
1. `git diff --name-only main...HEAD` shows ONLY `web/src/design-system/**` and `web/src/components/charts/**`.
2. `pnpm --dir web exec tsc --noEmit` passes with 0 errors.
3. `pnpm --dir web run lint` passes with 0 errors.
