-- ============================================================================
-- LOCKED CONTRACT: DuckDB Unified Multi-Sport Analytical Warehouse DDL
-- Owner: Lead Architect (READ-ONLY for Subagents 1-7 after Phase 0 Lock)
-- Target Engine: DuckDB >= 1.1
-- Storage Path: data/sports_intel.duckdb (Parquet snapshots: data/parquet/{league}/)
--
-- Note on referential integrity:
-- Logical foreign keys are documented inline via `-- FK -> table(col)`.
-- DuckDB enforces FK updates restrictively during idempotent `INSERT OR REPLACE`
-- batch reloads, so pipeline integrity is enforced via transactional upserts
-- and verified by Adversarial QA (`tests/test_pipeline_e2e.py`).
-- ============================================================================

-- 1. Core Reference: Leagues
CREATE TABLE IF NOT EXISTS leagues (
    league_id VARCHAR PRIMARY KEY CHECK (league_id IN ('nfl', 'nba', 'mlb', 'nhl')),
    name VARCHAR NOT NULL,
    sport VARCHAR NOT NULL,
    season_format VARCHAR NOT NULL,
    active_season INTEGER NOT NULL,
    in_season BOOLEAN NOT NULL DEFAULT TRUE,
    primary_accent VARCHAR NOT NULL,
    secondary_accent VARCHAR NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 2. Core Reference: Teams
CREATE TABLE IF NOT EXISTS teams (
    team_id VARCHAR PRIMARY KEY,
    league_id VARCHAR NOT NULL CHECK (league_id IN ('nfl', 'nba', 'mlb', 'nhl')), -- FK -> leagues(league_id)
    abbreviation VARCHAR NOT NULL,
    city VARCHAR NOT NULL,
    name VARCHAR NOT NULL,
    full_name VARCHAR NOT NULL,
    conference VARCHAR NOT NULL,
    division VARCHAR NOT NULL,
    venue_name VARCHAR NOT NULL,
    venue_city VARCHAR NOT NULL,
    altitude_ft INTEGER NOT NULL DEFAULT 0,
    is_dome BOOLEAN NOT NULL DEFAULT FALSE,
    primary_color VARCHAR NOT NULL,
    secondary_color VARCHAR NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 3. Core Reference: Players
CREATE TABLE IF NOT EXISTS players (
    player_id VARCHAR PRIMARY KEY,
    league_id VARCHAR NOT NULL CHECK (league_id IN ('nfl', 'nba', 'mlb', 'nhl')), -- FK -> leagues(league_id)
    team_id VARCHAR NOT NULL, -- FK -> teams(team_id)
    full_name VARCHAR NOT NULL,
    first_name VARCHAR NOT NULL,
    last_name VARCHAR NOT NULL,
    position VARCHAR NOT NULL,
    jersey_number VARCHAR,
    status VARCHAR NOT NULL DEFAULT 'active',
    handedness VARCHAR,
    height_in INTEGER,
    weight_lb INTEGER,
    age INTEGER,
    external_ids JSON NOT NULL DEFAULT '{}',
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 4. Schedule & Game Context: Games
CREATE TABLE IF NOT EXISTS games (
    game_id VARCHAR PRIMARY KEY,
    league_id VARCHAR NOT NULL CHECK (league_id IN ('nfl', 'nba', 'mlb', 'nhl')), -- FK -> leagues(league_id)
    season INTEGER NOT NULL,
    season_type VARCHAR NOT NULL DEFAULT 'REG' CHECK (season_type IN ('PRE', 'REG', 'POST')),
    week_or_slate VARCHAR NOT NULL,
    start_time_utc TIMESTAMPTZ NOT NULL,
    status VARCHAR NOT NULL CHECK (status IN ('scheduled', 'in_progress', 'final', 'postponed')),
    venue VARCHAR NOT NULL,
    home_team_id VARCHAR NOT NULL, -- FK -> teams(team_id)
    away_team_id VARCHAR NOT NULL, -- FK -> teams(team_id)
    home_team_abbr VARCHAR NOT NULL,
    away_team_abbr VARCHAR NOT NULL,
    home_team_name VARCHAR NOT NULL,
    away_team_name VARCHAR NOT NULL,
    home_score INTEGER,
    away_score INTEGER,
    weather_json JSON NOT NULL DEFAULT '{}',
    context_json JSON NOT NULL DEFAULT '{}',
    source VARCHAR NOT NULL DEFAULT 'replay',
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 5. Player-Level Game Stats (Universal Core + Sport-Specific Advanced Metrics JSON)
-- Expected sport_metrics JSON keys per league (see contracts/models.py):
--   NFL: epa_per_play, cpoe, air_yards, target_share, wopr, snap_pct, pass_rush_win_rate,
--        opp_blitz_rate, opp_man_coverage_rate, passing_yards, passing_tds, passing_attempts,
--        rushing_yards, rushing_attempts, receiving_yards, receptions, targets, red_zone_touches
--   NBA: usage_pct, ts_pct, pace, off_rating, def_rating, potential_assists, rebound_chances,
--        rest_days, is_b2b, points, rebounds, assists, threes_made, steals, blocks, turnovers,
--        fg_attempts, ft_attempts
--   MLB: exit_velocity, barrel_pct, xba, xwoba, stuff_plus, whiff_pct, pitch_mix, park_factor,
--        handedness_split, hits, total_bases, home_runs, rbis, strikeouts, walks,
--        innings_pitched, earned_runs, pitcher_strikeouts
--   NHL: xg, xgf_pct, corsi_pct, fenwick_pct, high_danger_chances, goalie_gsax, toi_minutes,
--        pp_toi_share, goals, assists, shots_on_goal, saves, goals_against, hits, blocked_shots
CREATE TABLE IF NOT EXISTS player_game_stats (
    stat_id VARCHAR PRIMARY KEY,
    game_id VARCHAR NOT NULL, -- FK -> games(game_id)
    player_id VARCHAR NOT NULL, -- FK -> players(player_id)
    player_name VARCHAR NOT NULL,
    team_id VARCHAR NOT NULL, -- FK -> teams(team_id)
    team_abbr VARCHAR NOT NULL,
    opponent_team_id VARCHAR NOT NULL, -- FK -> teams(team_id)
    opponent_abbr VARCHAR NOT NULL,
    league_id VARCHAR NOT NULL CHECK (league_id IN ('nfl', 'nba', 'mlb', 'nhl')),
    season INTEGER NOT NULL,
    week_or_slate VARCHAR NOT NULL,
    game_date DATE NOT NULL,
    is_home BOOLEAN NOT NULL,
    position VARCHAR NOT NULL,
    minutes_or_snaps DOUBLE NOT NULL DEFAULT 0.0,
    usage_rate DOUBLE NOT NULL DEFAULT 0.0,
    points_or_primary DOUBLE NOT NULL DEFAULT 0.0,
    secondary_stat DOUBLE NOT NULL DEFAULT 0.0,
    tertiary_stat DOUBLE NOT NULL DEFAULT 0.0,
    fantasy_points DOUBLE NOT NULL DEFAULT 0.0,
    sport_metrics JSON NOT NULL DEFAULT '{}',
    source VARCHAR NOT NULL DEFAULT 'replay',
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 6. Team-Level Game Stats
CREATE TABLE IF NOT EXISTS team_game_stats (
    team_stat_id VARCHAR PRIMARY KEY,
    game_id VARCHAR NOT NULL, -- FK -> games(game_id)
    team_id VARCHAR NOT NULL, -- FK -> teams(team_id)
    team_abbr VARCHAR NOT NULL,
    opponent_team_id VARCHAR NOT NULL, -- FK -> teams(team_id)
    opponent_abbr VARCHAR NOT NULL,
    league_id VARCHAR NOT NULL CHECK (league_id IN ('nfl', 'nba', 'mlb', 'nhl')),
    season INTEGER NOT NULL,
    week_or_slate VARCHAR NOT NULL,
    game_date DATE NOT NULL,
    is_home BOOLEAN NOT NULL,
    points_for DOUBLE NOT NULL,
    points_against DOUBLE NOT NULL,
    pace_or_plays DOUBLE NOT NULL DEFAULT 0.0,
    off_efficiency DOUBLE NOT NULL DEFAULT 0.0,
    def_efficiency DOUBLE NOT NULL DEFAULT 0.0,
    win BOOLEAN NOT NULL DEFAULT FALSE,
    sport_metrics JSON NOT NULL DEFAULT '{}',
    source VARCHAR NOT NULL DEFAULT 'replay',
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 7. Sportsbook Odds Snapshots (Moneyline, Spread, Total, Player Props + Open/Current/Closing)
CREATE TABLE IF NOT EXISTS odds_snapshots (
    snapshot_id VARCHAR PRIMARY KEY,
    game_id VARCHAR NOT NULL, -- FK -> games(game_id)
    league_id VARCHAR NOT NULL CHECK (league_id IN ('nfl', 'nba', 'mlb', 'nhl')),
    market_type VARCHAR NOT NULL CHECK (market_type IN ('moneyline', 'spread', 'total', 'player_prop')),
    entity_type VARCHAR NOT NULL CHECK (entity_type IN ('team', 'player', 'game')),
    entity_id VARCHAR NOT NULL,
    entity_name VARCHAR NOT NULL,
    stat_key VARCHAR NOT NULL,
    side VARCHAR NOT NULL CHECK (side IN ('over', 'under', 'home', 'away')),
    line DOUBLE NOT NULL,
    bookmaker VARCHAR NOT NULL DEFAULT 'consensus',
    open_odds_american INTEGER NOT NULL,
    current_odds_american INTEGER NOT NULL,
    closing_odds_american INTEGER,
    open_line DOUBLE NOT NULL,
    closing_line DOUBLE,
    implied_prob_raw DOUBLE NOT NULL CHECK (implied_prob_raw >= 0.0 AND implied_prob_raw <= 1.0),
    implied_prob_novig DOUBLE NOT NULL CHECK (implied_prob_novig >= 0.0 AND implied_prob_novig <= 1.0),
    overround DOUBLE NOT NULL DEFAULT 0.045 CHECK (overround >= 0.0 AND overround <= 0.30),
    captured_at_utc TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    is_synthetic BOOLEAN NOT NULL DEFAULT TRUE
);

-- 8. Statistical Anomalies (Fact-Locked AnomalyBrief Store)
CREATE TABLE IF NOT EXISTS anomalies (
    anomaly_id VARCHAR PRIMARY KEY,
    league_id VARCHAR NOT NULL CHECK (league_id IN ('nfl', 'nba', 'mlb', 'nhl')),
    season INTEGER NOT NULL,
    week_or_slate VARCHAR NOT NULL,
    anomaly_type VARCHAR NOT NULL CHECK (
        anomaly_type IN ('Z_SCORE_OUTLIER', 'REGRESSION_DIVERGENCE', 'MATCHUP_CHASM', 'STREAK_OR_SPLIT_SHOCK')
    ),
    entity_type VARCHAR NOT NULL CHECK (entity_type IN ('player', 'team', 'matchup')),
    entity_id VARCHAR NOT NULL,
    entity_name VARCHAR NOT NULL,
    team_abbr VARCHAR NOT NULL,
    opponent_abbr VARCHAR,
    game_id VARCHAR,
    metric_key VARCHAR NOT NULL,
    metric_label VARCHAR NOT NULL,
    window_label VARCHAR NOT NULL,
    observed_value DOUBLE NOT NULL,
    baseline_value DOUBLE NOT NULL,
    expected_value DOUBLE,
    z_score DOUBLE NOT NULL,
    percentile DOUBLE NOT NULL CHECK (percentile >= 0.0 AND percentile <= 100.0),
    sample_size INTEGER NOT NULL CHECK (sample_size >= 1),
    severity_score DOUBLE NOT NULL CHECK (severity_score >= 0.0 AND severity_score <= 100.0),
    headline_seed VARCHAR NOT NULL,
    verified_facts_json JSON NOT NULL DEFAULT '[]',
    chart_dataset_json JSON NOT NULL DEFAULT '[]',
    candidate_legs_json JSON NOT NULL DEFAULT '[]',
    detected_at_utc TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    status VARCHAR NOT NULL DEFAULT 'active'
);

-- 9. Weekly Portfolios (Parent Slate Portfolio Header)
CREATE TABLE IF NOT EXISTS portfolios (
    portfolio_id VARCHAR PRIMARY KEY,
    league_id VARCHAR NOT NULL CHECK (league_id IN ('nfl', 'nba', 'mlb', 'nhl')),
    season INTEGER NOT NULL,
    week_or_slate VARCHAR NOT NULL,
    generated_at_utc TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    bankroll_reference DOUBLE NOT NULL DEFAULT 10000.0,
    kelly_fraction DOUBLE NOT NULL DEFAULT 0.25,
    total_allocated_pct DOUBLE NOT NULL CHECK (total_allocated_pct >= 0.0 AND total_allocated_pct <= 18.0001),
    max_single_play_cap_pct DOUBLE NOT NULL DEFAULT 3.0,
    max_game_exposure_cap_pct DOUBLE NOT NULL DEFAULT 5.0,
    max_slate_exposure_cap_pct DOUBLE NOT NULL DEFAULT 18.0,
    expected_portfolio_ev_pct DOUBLE NOT NULL,
    active_units DOUBLE NOT NULL DEFAULT 0.0,
    exposure_by_game_json JSON NOT NULL DEFAULT '[]',
    status VARCHAR NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'settled', 'archived'))
);

-- 10. Portfolio Legs & Entries (Singles, Correlated Parlays, Asymmetric Longshots + Grading)
CREATE TABLE IF NOT EXISTS portfolio_legs (
    leg_id VARCHAR PRIMARY KEY,
    portfolio_id VARCHAR NOT NULL, -- FK -> portfolios(portfolio_id)
    entry_id VARCHAR NOT NULL,     -- Groups legs belonging to the same parlay or single bet
    tier VARCHAR NOT NULL CHECK (tier IN ('core_single', 'correlated_parlay', 'asymmetric_longshot')),
    bet_type VARCHAR NOT NULL CHECK (bet_type IN ('single', 'parlay')),
    league_id VARCHAR NOT NULL CHECK (league_id IN ('nfl', 'nba', 'mlb', 'nhl')),
    game_id VARCHAR NOT NULL, -- FK -> games(game_id)
    matchup_label VARCHAR NOT NULL,
    entity_id VARCHAR NOT NULL,
    entity_name VARCHAR NOT NULL,
    team_abbr VARCHAR NOT NULL,
    market_type VARCHAR NOT NULL CHECK (market_type IN ('moneyline', 'spread', 'total', 'player_prop')),
    stat_key VARCHAR NOT NULL,
    stat_label VARCHAR NOT NULL,
    side VARCHAR NOT NULL CHECK (side IN ('over', 'under', 'home', 'away')),
    line DOUBLE NOT NULL,
    odds_american INTEGER NOT NULL,
    entry_american_odds INTEGER NOT NULL,
    book_implied_prob DOUBLE NOT NULL CHECK (book_implied_prob >= 0.0 AND book_implied_prob <= 1.0),
    model_prob DOUBLE NOT NULL CHECK (model_prob >= 0.0 AND model_prob <= 1.0),
    independent_entry_prob DOUBLE NOT NULL CHECK (independent_entry_prob >= 0.0 AND independent_entry_prob <= 1.0),
    correlated_entry_prob DOUBLE NOT NULL CHECK (correlated_entry_prob >= 0.0 AND correlated_entry_prob <= 1.0),
    correlation_lift_pct DOUBLE NOT NULL DEFAULT 0.0,
    ev_pct DOUBLE NOT NULL,
    kelly_raw_pct DOUBLE NOT NULL DEFAULT 0.0,
    recommended_stake_pct DOUBLE NOT NULL CHECK (recommended_stake_pct >= 0.0 AND recommended_stake_pct <= 3.0001),
    recommended_units DOUBLE NOT NULL CHECK (recommended_units >= 0.0),
    guardrail_caps_json JSON NOT NULL DEFAULT '[]',
    closing_odds_american INTEGER,
    clv_pct DOUBLE,
    actual_stat_value DOUBLE,
    settlement_status VARCHAR NOT NULL DEFAULT 'pending' CHECK (settlement_status IN ('pending', 'won', 'lost', 'push', 'void')),
    pnl_units DOUBLE,
    rationale VARCHAR NOT NULL,
    settled_at_utc TIMESTAMPTZ,
    created_at_utc TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 11. Long-Form Scrollytelling Articles
CREATE TABLE IF NOT EXISTS articles (
    article_id VARCHAR PRIMARY KEY,
    slug VARCHAR NOT NULL UNIQUE,
    league_id VARCHAR NOT NULL CHECK (league_id IN ('nfl', 'nba', 'mlb', 'nhl')),
    season INTEGER NOT NULL,
    week_or_slate VARCHAR NOT NULL,
    anomaly_id VARCHAR NOT NULL, -- FK -> anomalies(anomaly_id)
    title VARCHAR NOT NULL,
    dek VARCHAR NOT NULL,
    hero_thesis VARCHAR NOT NULL,
    author_persona VARCHAR NOT NULL,
    reading_time_min INTEGER NOT NULL CHECK (reading_time_min >= 1),
    key_stat_badges_json JSON NOT NULL DEFAULT '[]',
    steps_json JSON NOT NULL DEFAULT '[]',
    portfolio_angle_json JSON NOT NULL DEFAULT '{}',
    fact_audit_json JSON NOT NULL DEFAULT '{}',
    generation_mode VARCHAR NOT NULL CHECK (generation_mode IN ('gemini', 'deterministic')),
    status VARCHAR NOT NULL CHECK (status IN ('published', 'rejected_ungrounded', 'draft')),
    published_at_utc TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    created_at_utc TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 12. Swipe Deck Micro-Content ("Quick Hits")
CREATE TABLE IF NOT EXISTS swipe_cards (
    card_id VARCHAR PRIMARY KEY,
    league_id VARCHAR NOT NULL CHECK (league_id IN ('nfl', 'nba', 'mlb', 'nhl')),
    season INTEGER NOT NULL,
    week_or_slate VARCHAR NOT NULL,
    category VARCHAR NOT NULL CHECK (
        category IN ('MISPRICED_PROP', 'CORRELATION_EDGE', 'REGRESSION_ALERT', 'HISTORICAL_ANOMALY', 'SLATE_SHOCK')
    ),
    anomaly_id VARCHAR,
    game_id VARCHAR NOT NULL,
    entity_id VARCHAR NOT NULL,
    entity_name VARCHAR NOT NULL,
    team_abbr VARCHAR NOT NULL,
    hero_stat VARCHAR NOT NULL,
    hero_stat_label VARCHAR NOT NULL,
    delta_pill VARCHAR NOT NULL,
    delta_direction VARCHAR NOT NULL CHECK (delta_direction IN ('up', 'down', 'neutral')),
    headline VARCHAR NOT NULL,
    sharp_take VARCHAR NOT NULL,
    sparkline_json JSON NOT NULL DEFAULT '[]',
    confidence_score DOUBLE NOT NULL CHECK (confidence_score >= 0.0 AND confidence_score <= 100.0),
    ev_pct DOUBLE NOT NULL,
    correlation_lift_pct DOUBLE,
    quant_handoff_json JSON NOT NULL DEFAULT '{}',
    fact_audit_json JSON NOT NULL DEFAULT '{}',
    generation_mode VARCHAR NOT NULL CHECK (generation_mode IN ('gemini', 'deterministic')),
    status VARCHAR NOT NULL CHECK (status IN ('published', 'rejected_ungrounded', 'draft')),
    created_at_utc TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 13. Autonomous Pipeline Telemetry Runs
CREATE TABLE IF NOT EXISTS pipeline_runs (
    run_id VARCHAR PRIMARY KEY,
    league_scope VARCHAR NOT NULL CHECK (league_scope IN ('all', 'nfl', 'nba', 'mlb', 'nhl')),
    mode VARCHAR NOT NULL CHECK (mode IN ('auto', 'live', 'replay')),
    triggered_by VARCHAR NOT NULL CHECK (triggered_by IN ('cli', 'scheduler', 'github_actions', 'api_manual', 'startup')),
    started_at_utc TIMESTAMPTZ NOT NULL,
    finished_at_utc TIMESTAMPTZ,
    duration_ms INTEGER NOT NULL DEFAULT 0 CHECK (duration_ms >= 0),
    status VARCHAR NOT NULL CHECK (status IN ('running', 'succeeded', 'partial', 'failed')),
    stages_json JSON NOT NULL DEFAULT '[]',
    records_ingested INTEGER NOT NULL DEFAULT 0,
    picks_graded INTEGER NOT NULL DEFAULT 0,
    portfolios_built INTEGER NOT NULL DEFAULT 0,
    anomalies_detected INTEGER NOT NULL DEFAULT 0,
    articles_published INTEGER NOT NULL DEFAULT 0,
    cards_published INTEGER NOT NULL DEFAULT 0,
    fact_audit_pass_rate DOUBLE NOT NULL DEFAULT 100.0 CHECK (fact_audit_pass_rate >= 0.0 AND fact_audit_pass_rate <= 100.0),
    error_message VARCHAR
);

-- ============================================================================
-- Analytical Indexes
-- ============================================================================
CREATE INDEX IF NOT EXISTS idx_games_league_status ON games(league_id, status, start_time_utc);
CREATE INDEX IF NOT EXISTS idx_player_stats_league_player ON player_game_stats(league_id, player_id, game_date);
CREATE INDEX IF NOT EXISTS idx_player_stats_game ON player_game_stats(game_id);
CREATE INDEX IF NOT EXISTS idx_team_stats_league_team ON team_game_stats(league_id, team_id, game_date);
CREATE INDEX IF NOT EXISTS idx_odds_game_market ON odds_snapshots(game_id, market_type, entity_id);
CREATE INDEX IF NOT EXISTS idx_anomalies_league_severity ON anomalies(league_id, severity_score);
CREATE INDEX IF NOT EXISTS idx_portfolio_legs_portfolio ON portfolio_legs(portfolio_id, tier, settlement_status);
CREATE INDEX IF NOT EXISTS idx_articles_league_status ON articles(league_id, status, published_at_utc);
CREATE INDEX IF NOT EXISTS idx_swipe_cards_league_cat ON swipe_cards(league_id, category, status);
CREATE INDEX IF NOT EXISTS idx_pipeline_runs_started ON pipeline_runs(started_at_utc);
