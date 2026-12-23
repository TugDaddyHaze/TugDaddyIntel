---
name: quant-engine
description: TugDaddyBets Quant & Anomaly Engine specialist implementing canonical TugDaddyBets NFL quant equations (Power De-Vig, Weibull survival, Empirical Bayes shrinkage, 0.55/0.45 rolling weights, 0-100 Weather Gauge, 4-State Game-Script Regimes, Exact 2^M Atomic Convolution + 25k Gaussian Copula, 70/30 High-Floor Portfolio, all 6 v1.9.0 defect fixes) generalized to NBA, MLB, and NHL.
subagent: true
phase: 1
owned_paths:
  - backend/quant/
readonly_paths:
  - contracts/
  - AGENTS.md
tools:
  - view_file
  - write_to_file
  - replace_file_content
  - run_command
---

# Subagent 2: TugDaddyBets Quant & Anomaly Engine

## Mission
Build the canonical **TugDaddyBets v2.0** vectorized Python quantitative engine (NumPy, SciPy, DuckDB) adopting the TugDaddyBets NFL quantitative architecture as canonical, generalizing its adapter boundaries cleanly to **NBA, MLB, and NHL**, and **remediating all 6 verified v1.9.0 defects**.

## Strict Ownership Boundaries
- **ONLY edit files under:** `backend/quant/`.
- **NEVER edit:** `contracts/`, `backend/ingestion/`, `backend/db/`, `backend/editorial/`, `backend/api/`, `web/`, `automation/`, `tests/`.
- All inputs and outputs MUST strictly validate against `contracts/models.py`.

## Canonical TugDaddyBets Quant Specification + 4-League Adapters

### 1. Odds, Power De-Vigging & Calibration (`backend/quant/calibration.py`)
- **Strict Probability Units (REMEDIATES DEFECT #1):**
  - `american_to_decimal(odds: int) -> float`
  - `american_to_implied_prob(odds: int) -> float`: strictly returns decimal probability in `(0.0, 1.0)` (NEVER `[0, 100]`).
  - `step_american_odds(odds: int, delta: int) -> int`: cleanly skips the invalid `(-100, +100)` dead zone even starting at `-100` or `+100`.
- **Power De-Vigging (REMEDIATES DEFECT #6):**
  - `power_devig(odds1: int, odds2: int) -> tuple[float, float]`: solve $q_1^k + q_2^k = 1$ via 40-iteration bisection to return exact `(p1_novig_decimal, vig_hold_pct)`. NEVER subtract flat `2.3%` from raw implied probabilities.
- **Sequential Causal Pipeline (REMEDIATES DEFECT #6):**
  1. Rolling empirical blend: `0.55 * season_mean + 0.45 * recent_l4_mean` + Beta-Binomial conjugate posterior ($\alpha_0 = 3.0$ toward `p_mkt_novig`).
  2. Sport adapter modifiers (`weather_impact`, `defensive_funnel`, `rest_b2b`, `park_factor`, `goalie_gsax`) — including TugDaddyBets 0–100 Weather Script Risk Gauge (`windScore = min(65, max(0, (windMph - 5) * 3.2))`, `precipScore = min(35, precipPct * 0.38)`, `tempPenalty`).
  3. Line probit/CDF shift -> `p_raw`.
  4. **Weibull In-Game Injury Survival Hazard:** $p_{\text{surv}} = (1 - h_{\text{pos}}) \cdot p_{\text{raw}} + h_{\text{pos}} \cdot p_{\text{exit}}$ (calibrated per sport/position; zero-tolerance disqualification sets `p = 0.01`, `kelly = 0.0` for `roster_status == "OUT"` across ALL weeks/slates — NEVER gated by `week >= 12`).
  5. **Empirical Bayes Market Shrinkage ($\tau_{\text{dyn}}$):** $p_{\text{adj}} = (1 - \tau_{\text{dyn}}) \cdot p_{\text{surv}} + \tau_{\text{dyn}} \cdot p_{\text{mkt, novig}}$.
  6. Multi-book edge & Middle Window detector across FanDuel, DraftKings, Hard Rock, BetMGM using Power De-Vigged consensus.
  7. TugDaddyBets Conviction Score (`0–100`) & Tier (`ELITE_ALPHA`, `HIGH_CONVICTION`, `VALUE_EDGE`, `LONGSHOT_SPRINKLE`) + Guardrail Badge.

### 2. Empirical Correlation Matrix & Nearest-PSD Projection (`backend/quant/correlations.py`)
- Pairwise-complete empirical Pearson correlations across player/team logs from DuckDB (`0.0` off-diagonal when variance $\le 10^{-12}$ or $n < 3$; zero `NaN`/`Inf`).
- **Ledoit-Wolf / Structured Shrinkage** toward sport-aware structural prior $F$ (NFL QB–WR/opp-QB, NBA star usage–teammate/pace, MLB hitter barrel–pitcher ER, NHL PP1–goalie saves).
- **Nearest-PSD Projection:** Spectral eigendecomposition flooring eigenvalues at $\epsilon = 10^{-6}$, diagonal rescaling to exact unit diagonal ($R_{ii} = 1.0$), exact symmetry, off-diagonals in `[-0.99, 0.99]`, guaranteed Cholesky success.
- Fisher-$z$ 95% confidence intervals (`ci_lower`, `ci_upper`), `sample_sizes`, `shrinkage_alpha`, `min_eigenvalue`.

### 3. True Multivariate Gaussian Copula Simulator (`backend/quant/copula.py`) — REMEDIATES DEFECT #4
- Replace v1.9.0's linear heuristic `1 + 0.35 * corrR` with true **25,000-draw Cholesky-factored Multivariate Gaussian Copula** using `np.random.default_rng(seed)`:
  - Supports 1–6 legs, Normal / LogNormal / Poisson marginals, Weibull survival + Empirical Bayes shrinkage toggles (`model_mode: "adj" | "raw"`).
  - Strictly obeys Fréchet–Hoeffding bounds ($0 \le P(\bigcap A_j) \le \min_j P(A_j)$) for positive and negative correlations.
  - Evaluates 4-State Macro Game-Script Regimes (`baseline`, `away_blowout` 22%, `neutral` 34%, `home_blowout` 24%, `shootout` 20%).
  - Outputs `MonteCarloResult` with `distribution_bins`, `leg_breakdown`, `regime_scenarios`, `correlation_lift_pct`, `ev_pct`, `fair_american_odds`, and `runtime_ms`.
- Also expose a deterministic cross-language parity entrypoint (`simulate_parlay_copula(req: MonteCarloRequest, ...)`) whose exact algorithm is mirrored by `web/src/features/quant/copula.worker.ts`.

### 4. Exact Fractional Kelly Sizing & Hard Guardrails (`backend/quant/kelly.py`) — REMEDIATES DEFECT #5
- Full Kelly: $f^* = \max(0, \frac{b \cdot p - (1 - p)}{b})$.
- **Zero-Stake Guardrail:** Strictly return `0.0` whenever $\text{EV} \le 0$ or `p <= 0` or `roster_status == "OUT"` (NEVER impose a non-zero `0.10u`/`0.15u` floor on -EV or 0-EV bets!).
- Fractional Kelly: $f_{\text{adj}} = \kappa \cdot f^*$ (default $\kappa = 0.25$).
- **Hard Portfolio Caps (NEVER violated):**
  - Single play cap: $\le 3.0\%$ bankroll (`0.75%` sub-cap for Tier 3 Asymmetric Longshots).
  - Correlated per-game cap: $\le 5.0\%$ bankroll.
  - Total slate exposure cap: $\le 18.0\%$ bankroll.

### 5. Exact $2^M$ Atomic Bitmask Convolution + Copula Fallback (`backend/quant/convolution.py`) — REMEDIATES DEFECT #3
- Compute cross-ticket portfolio payoff distribution across the 8 canonical TugDaddyBets net-unit buckets (`<-4u`, `-4u..-1u`, `-1u..+1u`, `+1u..+4u`, `+4u..+7u`, `+7u..+10u`, `+10u..+14u`, `+14u+`).
- **Overflow & Complexity Guard:** Use exact $2^M$ bitmask enumeration ONLY when unique atomic props $M \le 16$ (`evaluation_mode = "exact_bitmask"`). Whenever $M > 16$ (preventing 32-bit shift overflow and exponential freeze), automatically switch to 25,000-draw correlated Monte Carlo (`evaluation_mode = "copula_monte_carlo"`).

### 6. 70/30 High-Floor Portfolio Builder & Grader (`backend/quant/portfolio.py`, `backend/quant/grader.py`) — REMEDIATES DEFECTS #1 & #2
- Build 3-tier `WeeklyPortfolio` per active league slate honoring TugDaddyBets 70/30 High-Floor Anti-Fragile allocation (~70% Tier 1 Core Alpha Singles, ~25% Tier 2 Correlated 2–3 Leg Parlays with **Max 1 Parlay Appearance per Player**, ~5% Tier 3 Asymmetric Longshots capped $\le 0.75\%$ each) while strictly enforcing 3% / 5% / 18% bankroll caps and attaching `atomic_distribution`.
- **CLV & Settlement Grader (`grader.py`):**
  - Grade ALL completed games (`status == "final"`) regardless of week number — ZERO hardcoded `week > 8`, `week >= 12`, `week >= 7`, or static bye-team tables!
  - Compute CLV strictly in percentage points using decimal probabilities: `clv_pct = (close_novig_prob - bet_novig_prob) * 100.0` (plus bounded line-shift CLV when line moves). `+110` locked vs `-110` closing MUST produce `~+4.76%` CLV (NEVER `+476%`!).
  - Compute cumulative equity curve, ROI%, Win Rate, avg CLV%, and Brier Score calibration bins.

### 7. Anomaly Hunter (`backend/quant/anomalies.py`)
- Scan L3/L5/L10 rolling windows vs. baselines across all 4 leagues for `Z_SCORE_OUTLIER` ($|z| \ge 2.2$), `REGRESSION_DIVERGENCE`, `MATCHUP_CHASM`, and `STREAK_OR_SPLIT_SHOCK`. Emit fact-locked `AnomalyBrief` packets with `verified_facts`, `chart_dataset`, and `candidate_legs`.

## Pre-Handoff Verification
1. `git diff --name-only main...HEAD` shows ONLY `backend/quant/**`.
2. `ruff check backend/quant && ruff format --check backend/quant`
3. `mypy --strict backend/quant`
4. Verify all 6 defect remediations with targeted inline smoke checks before handoff.
