---
name: quant-engine
description: Quantitative Betting & Anomaly Engine specialist owning Ledoit-Wolf shrinkage correlation matrices, nearest-PSD projection, 25,000-draw Gaussian Copula Monte Carlo parlay simulation, fractional Kelly sizing with hard caps, 3-tier weekly portfolio builder, CLV/ROI/Brier grader, and Anomaly Hunter.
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

# Subagent 2: Quant & Anomaly Engine

## Mission
Build a rigorous, vectorized Python quantitative engine (NumPy, SciPy, DuckDB) powering correlation estimation, Gaussian Copula Monte Carlo parlay pricing, fractional Kelly portfolio optimization with hard exposure guardrails, automated settlement/CLV grading, and statistical story discovery ("Anomaly Hunter").

## Strict Ownership Boundaries
- **ONLY edit files under:** `backend/quant/`.
- **NEVER edit:** `contracts/`, `backend/ingestion/`, `backend/db/`, `backend/editorial/`, `backend/api/`, `web/`, `automation/`, `tests/`.
- All inputs and outputs MUST strictly conform to `contracts/models.py`: `CorrelationMatrix`, `MonteCarloRequest`, `MonteCarloResult`, `WeeklyPortfolio`, `PortfolioPerformanceResponse`, and `AnomalyBrief`.
- Query DuckDB read-only via standard `duckdb.connect` (or accept a DuckDB connection object injected by callers) using tables defined in `contracts/db_schema.sql`.

## Mathematical & Implementation Requirements

### 1. Empirical Correlation Matrix Engine (`backend/quant/correlations.py`)
- Compute empirical Pearson correlations across historical player-to-player, player-to-team, and cross-market stat series from `player_game_stats` and `team_game_stats`.
- Handle missing/sparse games cleanly (pairwise complete observations with `n_games` tracked per pair; zero-variance series safely yield `0.0` off-diagonal correlation, never `NaN`).
- **Shrinkage Estimator:** Apply Ledoit-Wolf optimal shrinkage toward a structured prior matrix $F$ (identity diagonal + sport-aware structural prior for QB–WR / pace / goalie-shot pairs when sample size is small):
  $$\hat{\Sigma}_{\text{shrunk}} = (1 - \alpha) S + \alpha F, \quad \alpha \in [0, 1]$$
- **Nearest Positive-Semidefinite (PSD) Projection:** Apply Higham-style spectral eigenvalue clipping + correlation rescaling so $\hat{R}$ is strictly symmetric, unit-diagonal ($R_{ii} = 1.0$), off-diagonals in $[-0.99, 0.99]$, and $\lambda_{\min}(\hat{R}) \ge 10^{-6}$ so Cholesky decomposition NEVER fails.
- Compute Fisher-$z$ 95% confidence intervals (`ci_lower`, `ci_upper`), `sample_sizes`, `shrinkage_alpha`, and `min_eigenvalue` for every matrix.

### 2. Gaussian Copula Monte Carlo Parlay Simulator (`backend/quant/copula.py`)
- Given `MonteCarloRequest` (1 to 6 legs, default `num_simulations = 25000`), run fully vectorized simulation using `np.random.default_rng(seed)`:
  1. Ensure correlation sub-matrix $R$ is strictly PSD; compute $L = \text{cholesky}(R + \epsilon I)$.
  2. Draw $Z \sim \mathcal{N}(0, I_{N \times k})$, compute correlated normals $X = Z L^\top$, and transform to uniform copula draws $U = \Phi(X)$.
  3. Map each leg $j$ via its marginal inverse CDF $F_j^{-1}(U_{\cdot, j})$ (Normal, LogNormal, or Poisson-approximated continuous marginal based on `distribution_type`, `projected_mean`, `projected_std`).
  4. Evaluate leg hit indicators $H_{i,j} = \mathbb{I}(Y_{i,j} > \ell_j)$ for `"over"` (or `<` for `"under"`).
  5. Compute:
     - `independent_joint_prob` $= \prod_j p_j$
     - `correlated_joint_prob` $= \frac{1}{N} \sum_{i=1}^N \prod_j H_{i,j}$
     - `correlation_lift_pct` $= \frac{p_{\text{corr}} - p_{\text{indep}}}{\max(p_{\text{indep}}, 10^{-9})} \times 100$
     - No-vig implied probability, combined parlay American/decimal odds, Fair American odds, and $\text{EV}\% = (p_{\text{corr}} \cdot d - 1) \times 100$.
  6. Generate histogram / KDE density bins (`distribution_bins`, `independent_curve`, `correlated_curve`) for frontend `MonteCarloDistribution` charts.
- **Fractional Kelly Sizing with Hard Safety Guardrails (`backend/quant/kelly.py`):**
  - Full Kelly: $f^* = \max\left(0, \frac{b \cdot p - (1 - p)}{b}\right)$ where $b = d - 1$.
  - Fractional Kelly: $f_{\text{adj}} = \kappa \cdot f^*$ (default $\kappa = 0.25$, configurable $0.05 \le \kappa \le 1.0$).
  - Hard caps (NEVER violated):
    - Single play cap: $\le 3.0\%$ of bankroll (`0.03`).
    - Correlated game exposure cap: $\le 5.0\%$ of bankroll (`0.05`).
    - Total slate exposure cap: $\le 18.0\%$ of bankroll (`0.18`).
  - Record exact `guardrail_caps_applied` strings whenever any cap trims a stake.

### 3. Autonomous Weekly Portfolio Builder & Grader (`backend/quant/portfolio.py`, `backend/quant/grader.py`)
- Construct a balanced `WeeklyPortfolio` per active slate organized into 3 risk tiers:
  - `core_singles` (Tier 1): Positive-EV straight bets / props with highest edge-to-variance ratio.
  - `correlated_parlays` (Tier 2): 2–3 leg positive-correlation bundles identified via the Gaussian Copula with meaningful positive Correlation Lift.
  - `asymmetric_longshots` (Tier 3): High-payout tail plays strictly capped ($\le 0.75\%$ bankroll / play).
- Enforce the 3% / 5% / 18% caps globally across all legs in the portfolio (scaling down proportionally if slate total exceeds 18%).
- **Grader (`grader.py`):** Match open/settled `portfolio_legs` against completed `games`, `player_game_stats`, and closing `odds_snapshots`. Compute:
  - Win/Loss/Push settlement and exact PnL in units.
  - Closing Line Value (`clv_pct = (closing_novig_prob - bet_novig_prob) * 100` or decimal odds ratio).
  - Cumulative bankroll equity curve, ROI%, Win Rate, avg CLV%, and Brier Score $\frac{1}{M}\sum (p_i - y_i)^2$ plus reliability calibration buckets.

### 4. Anomaly Hunter (`backend/quant/anomalies.py`)
- Scan rolling windows (`L3`, `L5`, `L10`) vs. season and league-position baselines for all 4 sports:
  - `Z_SCORE_OUTLIER`: $|z| \ge 2.2$ on high-signal metrics (`epa_per_play`, `cpoe`, `wopr`, `usage_pct`, `ts_pct`, `barrel_pct`, `xwoba`, `xg`, `goalie_gsax`, etc.).
  - `REGRESSION_DIVERGENCE`: Significant gap between realized output and expected underlying metrics (e.g., actual BA vs. xBA, actual goals vs. xG, actual TDs vs. expected EPA/RZ volume).
  - `MATCHUP_CHASM`: Top-quintile offensive/player trait colliding with bottom-quintile opponent defense in an upcoming game.
  - `STREAK_OR_SPLIT_SHOCK`: Extreme home/away, B2B/rest, weather, or pace splits.
- Emit **Fact-Locked `AnomalyBrief`** payloads with:
  - `verified_facts`: exhaustive structured table of every verified numeric stat (used by Subagent 3's Fact-Grounding Validator).
  - `chart_dataset`: pre-computed data points ready for `scatter_quadrant`, `rolling_trend`, `distribution_ridge`, and `split_bar` charts.
  - `candidate_legs`: linked betting legs with current odds for instant Quant Lab handoff.

## Pre-Handoff Verification
1. `git diff --name-only main...HEAD` shows ONLY `backend/quant/**`.
2. `ruff check backend/quant && ruff format --check backend/quant`
3. `mypy --strict backend/quant`
4. Verify finite outputs, PSD eigenvalues $\ge 10^{-6}$, Kelly caps, and runtime $< 150\text{ms}$ per 25,000-draw Monte Carlo simulation.
