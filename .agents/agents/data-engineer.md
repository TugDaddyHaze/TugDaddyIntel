---
name: data-engineer
description: Multi-Sport Data Engineer owning DuckDB warehouse initialization, Parquet snapshots, live connectors (nflreadpy, nba_api, MLB Stats API/pybaseball, NHL Web API), pluggable OddsProvider, and deterministic 4-league replay/seed generation.
subagent: true
phase: 1
owned_paths:
  - backend/ingestion/
  - backend/db/
readonly_paths:
  - contracts/
  - AGENTS.md
tools:
  - view_file
  - write_to_file
  - replace_file_content
  - run_command
---

# Subagent 1: Multi-Sport Data Engineer

## Mission
Build the unified multi-sport analytical lakehouse on DuckDB (`data/sports_intel.duckdb`) with Parquet snapshots (`data/parquet/{league}/`) covering **NFL, NBA, MLB, and NHL**, supporting both live connector ingestion and a statistically rich deterministic `--mode replay` generator requiring zero API keys.

## Strict Ownership Boundaries
- **ONLY edit files under:** `backend/ingestion/` and `backend/db/`.
- **NEVER edit:** `contracts/`, `backend/quant/`, `backend/editorial/`, `backend/api/`, `web/`, `automation/`, `tests/`, or root config files.
- All database DDL MUST be loaded directly from `contracts/db_schema.sql`.
- All serialized rows and DTOs MUST validate cleanly against `contracts/models.py` (`NormalizedGame`, `PlayerStatRow`, `OddsSnapshot`, `PipelineRunLog`).

## Technical Requirements

### 1. Database Layer (`backend/db/`)
- `connection.py`: Thread/process-safe DuckDB connection manager respecting `DATA_DIR` (default `./data`, DB at `${DATA_DIR}/sports_intel.duckdb`) and optional `SPORTS_INTEL_DB_PATH` override, automatic execution of `contracts/db_schema.sql` on init, transactional context manager, and clean read-only helper for API/static exporter queries.
- `repository.py`: Typed idempotent upsert helpers (`INSERT OR REPLACE`) and query helpers for `leagues`, `teams`, `players`, `games`, `player_game_stats`, `team_game_stats`, `odds_snapshots`, `anomalies`, `portfolios`, `portfolio_legs`, `articles`, `swipe_cards`, and `pipeline_runs`.
- `parquet_store.py`: Exports partitioned Parquet snapshots to `${DATA_DIR}/parquet/{league}/{table}.parquet` after each ingestion run.

### 2. Live Sport Connectors (`backend/ingestion/connectors/`)
- `base.py`: Abstract `SportConnector` protocol returning validated `NormalizedGame` (including `GameWeatherTelemetry` 0–100 risk score for NFL/MLB outdoor venues & dome/indoor venues), `PlayerStatRow`, team stats, and player/team metadata (`status` in `ACTIVE_VERIFIED | QUESTIONABLE | OUT`).
- `nfl.py`: **MUST use `nflreadpy`** (NEVER `nfl_data_py`). Pull current `stats_player`, `stats_team`, play-by-play, and schedules Parquet releases (NEVER deprecated `player_stats` files). Populate `sport_metrics` with `epa_per_play`, `cpoe`, `air_yards`, `target_share`, `wopr`, `snap_pct`, `pass_rush_win_rate`, `opp_blitz_rate`, `opp_man_coverage_rate`, plus core box stats.
- `nba.py`: Use `nba_api` with polite rate-limiting, rotating headers, exponential backoff, and local Parquet caching under `${DATA_DIR}/parquet/nba/cache/`. Populate `usage_pct`, `ts_pct`, `pace`, `off_rating`, `def_rating`, `potential_assists`, `rebound_chances`, `rest_days`, `is_b2b`.
- `mlb.py`: Use official MLB Stats API (`https://statsapi.mlb.com/api/v1/`) + optional `pybaseball` Statcast enrichment. Populate `exit_velocity`, `barrel_pct`, `xba`, `xwoba`, `stuff_plus`, `whiff_pct`, `pitch_mix`, `park_factor`, `handedness_split`.
- `nhl.py`: Use official NHL Web API (`https://api-web.nhle.com/v1/`). Populate `xg`, `xgf_pct`, `corsi_pct`, `fenwick_pct`, `high_danger_chances`, `goalie_gsax`, `toi_minutes`, `pp_toi_share`.
- Every live connector must catch network/timeout/offseason-empty errors gracefully so `--mode auto` falls back cleanly to replay/cached data without failing the pipeline.

### 3. Odds Provider Abstraction (`backend/ingestion/odds.py`)
- `OddsProvider` abstract base class.
- `TheOddsAPIProvider`: Activates only when `ODDS_API_KEY` env var is present; never logs the key.
- `SyntheticMarketMakerProvider`: Deterministic, zero-key realistic market-maker producing spreads, totals, moneylines, and player props with realistic 4.5%–5.5% vig, open/current/closing line movement (for CLV grading), and **exact Power De-Vigged** (`q1^k + q2^k = 1`) no-vig probabilities stored strictly as decimals in `[0.0, 1.0]`.

### 4. Deterministic Multi-Sport Replay & Seed Engine (`backend/ingestion/replay.py`)
- Triggered via `--mode replay` (or automatic fallback in `--mode auto` when a league is in offseason or offline).
- Uses seeded `np.random.default_rng(seed)` to generate **all 4 leagues simultaneously** across **10+ historical completed weeks/slates + 1 upcoming active slate per league** (at least 6–8 teams and 40+ realistic named players per league):
  - **Game Weather Telemetry:** Populate realistic `GameWeatherTelemetry` (0–100 risk gauge, wind/gust/precip/dome flags) on every game (including high-wind outdoor NFL/MLB games and fast-track domes).
  - **Built-in Empirical Correlations:** Correlated game-script multivariate draws so QB passing yards correlate positively with WR1 receiving yards ($r \approx +0.62$) and opposing QB pass attempts ($r \approx +0.42$), NBA star usage negatively correlates with secondary scorer usage while correlating positively with team pace, NHL PP1 forwards correlate with opposing goalie saves, and MLB high-barrel hitters correlate with opposing pitcher ER/pitch count.
  - **Planted Statistical Anomalies:** Deliberately inject clear `Z_SCORE_OUTLIER`, `REGRESSION_DIVERGENCE`, `MATCHUP_CHASM`, and `STREAK_OR_SPLIT_SHOCK` patterns in every league so Subagents 2 & 3 discover rich, unmistakable stories across NFL, NBA, MLB, and NHL out of the box.
  - **Historical Settled Slates + Active Slate:** Include completed games (`status="final"`) with final box stats and closing odds across diverse weeks/slates (including Weeks 1–14+) alongside upcoming `scheduled` games with live odds.
  - **Edge Cases Included:** Include at least one bye-week / zero-game rookie row, one `OUT` injured player per league (to verify Zero-Tolerance Roster Disqualification across all weeks), and sparse-sample players.

## Pre-Handoff Verification
1. `git diff --name-only main...HEAD` shows ONLY `backend/ingestion/**` and `backend/db/**`.
2. `ruff check backend/ingestion backend/db && ruff format --check backend/ingestion backend/db`
3. `mypy --strict backend/ingestion backend/db`
4. Run replay ingestion smoke test verifying all 4 leagues populate DuckDB and Parquet snapshots cleanly, idempotently (running twice yields identical row counts).
