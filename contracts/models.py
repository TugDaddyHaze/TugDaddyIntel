"""Canonical Pydantic v2 Data & API Contracts — TugDaddyBets v2.0 Single Source of Truth.

LOCKED AFTER PHASE 0. Do NOT modify directly from specialist subagents.
Run `python3 contracts/generate_contracts.py` after any Lead Architect update
to regenerate `contracts/schemas/*.json`, `contracts/openapi.yaml`, and
`contracts/ts/types.ts`.

Integrates:
- Canonical TugDaddyBets NFL Quantitative Specification (Power De-Vigging q1^k+q2^k=1,
  Weibull Injury Survival Hazard, Empirical Bayes tau_dyn shrinkage, 0.55/0.45 Season/L4
  rolling weights, 0-100 Weather Script Risk Gauge, 4-State Game-Script Regimes,
  70/30 High-Floor Anti-Fragile Portfolio, Max 1 Parlay/Player, Exact 2^M Atomic
  Bitmask Convolution with M<=16 overflow guard & Copula fallback) generalized cleanly
  across NFL, NBA, MLB, and NHL.
- Remediation of all 6 verified TugDaddyBets v1.9.0 defects.
- Free-to-start ($0/mo) Dual-Mode (`static | api`) frontend & static JSON exporter.

Unit Conventions (Strict across Python, DuckDB, and TypeScript — Remediates Defect #1):
- All `*_prob` and `win_rate` fields are decimal probabilities strictly in [0.0, 1.0].
- All `*_pct` fields (e.g., `ev_pct`, `correlation_lift_pct`, `recommended_stake_pct`,
  `total_allocated_pct`, `roi_pct`, `clv_pct`, `weibull_hazard_pct`, `shrinkage_tau_pct`)
  are in percentage points (e.g., 3.0 == 3.0%, 18.0 == 18.0%, +4.8 == +4.8% CLV).
- All timestamps are timezone-aware UTC ISO-8601 strings.
"""

from __future__ import annotations

from datetime import date, datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

# =============================================================================
# Primitive Literals & Shared Enums
# =============================================================================

LeagueId = Literal["nfl", "nba", "mlb", "nhl"]
SportFilter = Literal["all", "nfl", "nba", "mlb", "nhl"]
GameStatus = Literal["scheduled", "in_progress", "final", "postponed"]
MarketType = Literal["moneyline", "spread", "total", "player_prop"]
BetSide = Literal["over", "under", "home", "away"]
DistributionType = Literal["normal", "lognormal", "poisson"]
PortfolioTier = Literal["core_single", "correlated_parlay", "asymmetric_longshot"]
ModelMode = Literal["adj", "raw"]
ConvictionTier = Literal["ELITE_ALPHA", "HIGH_CONVICTION", "VALUE_EDGE", "LONGSHOT_SPRINKLE"]
WeatherSeverity = Literal["ideal", "low", "moderate", "high", "severe", "dome"]
GameScriptRegime = Literal["baseline", "away_blowout", "neutral", "home_blowout", "shootout"]
RosterStatus = Literal["ACTIVE_VERIFIED", "QUESTIONABLE", "OUT"]
SportsbookId = Literal["fanduel", "draftkings", "hardrock", "betmgm"]
DataMode = Literal["static", "api"]
AnomalyType = Literal[
    "Z_SCORE_OUTLIER",
    "REGRESSION_DIVERGENCE",
    "MATCHUP_CHASM",
    "STREAK_OR_SPLIT_SHOCK",
]
ChartType = Literal[
    "scatter_quadrant",
    "rolling_trend",
    "distribution_ridge",
    "correlation_heatmap",
    "split_bar",
]
SwipeCardCategory = Literal[
    "MISPRICED_PROP",
    "CORRELATION_EDGE",
    "REGRESSION_ALERT",
    "HISTORICAL_ANOMALY",
    "SLATE_SHOCK",
]
ContentStatus = Literal["published", "rejected_ungrounded", "draft"]
PipelineMode = Literal["auto", "live", "replay"]


class ContractModel(BaseModel):
    """Base contract model enforcing strict schema hygiene."""

    model_config = ConfigDict(
        extra="forbid",
        populate_by_name=True,
        str_strip_whitespace=True,
    )


# =============================================================================
# 1. Ingestion, Weather Telemetry & Normalized Lakehouse Contracts
# =============================================================================


class GameWeatherTelemetry(ContractModel):
    """TugDaddyBets 0-100 Weather Script Risk Gauge & volume-shift telemetry."""

    roof_type: Literal["dome", "retractable_closed", "outdoor"] = "outdoor"
    temp_f: float = 70.0
    wind_mph: float = 0.0
    gust_mph: float = 0.0
    precip_pct: float = Field(default=0.0, ge=0.0, le=100.0)
    condition: str = "Indoor Fast Track"
    severity: WeatherSeverity = "ideal"
    risk_score: int = Field(default=6, ge=0, le=100)
    alters_game_script: bool = False
    script_callout: str = ""
    pass_volume_delta_pct: float = 0.0
    rush_volume_delta_pct: float = 0.0
    short_target_boost_pct: float = 0.0


class NFLSportMetrics(ContractModel):
    """Typed NFL advanced & box metric keys stored in `player_game_stats.sport_metrics`."""

    epa_per_play: float = 0.0
    cpoe: float = 0.0
    air_yards: float = 0.0
    target_share: float = 0.0
    wopr: float = 0.0
    snap_pct: float = 0.0
    pass_rush_win_rate: float = 0.0
    opp_blitz_rate: float = 0.0
    opp_man_coverage_rate: float = 0.0
    passing_yards: float = 0.0
    passing_tds: float = 0.0
    passing_attempts: float = 0.0
    rushing_yards: float = 0.0
    rushing_attempts: float = 0.0
    receiving_yards: float = 0.0
    receptions: float = 0.0
    targets: float = 0.0
    red_zone_touches: float = 0.0


class NBASportMetrics(ContractModel):
    """Typed NBA advanced & box metric keys stored in `player_game_stats.sport_metrics`."""

    usage_pct: float = 0.0
    ts_pct: float = 0.0
    pace: float = 0.0
    off_rating: float = 0.0
    def_rating: float = 0.0
    potential_assists: float = 0.0
    rebound_chances: float = 0.0
    rest_days: int = 1
    is_b2b: bool = False
    points: float = 0.0
    rebounds: float = 0.0
    assists: float = 0.0
    threes_made: float = 0.0
    steals: float = 0.0
    blocks: float = 0.0
    turnovers: float = 0.0
    fg_attempts: float = 0.0
    ft_attempts: float = 0.0


class MLBSportMetrics(ContractModel):
    """Typed MLB Statcast & box metric keys stored in `player_game_stats.sport_metrics`."""

    exit_velocity: float = 0.0
    barrel_pct: float = 0.0
    xba: float = 0.0
    xwoba: float = 0.0
    stuff_plus: float = 100.0
    whiff_pct: float = 0.0
    pitch_mix: str = "4-Seam/Slider"
    park_factor: float = 100.0
    handedness_split: str = "RHP"
    hits: float = 0.0
    total_bases: float = 0.0
    home_runs: float = 0.0
    rbis: float = 0.0
    strikeouts: float = 0.0
    walks: float = 0.0
    innings_pitched: float = 0.0
    earned_runs: float = 0.0
    pitcher_strikeouts: float = 0.0


class NHLSportMetrics(ContractModel):
    """Typed NHL micro-stat & box metric keys stored in `player_game_stats.sport_metrics`."""

    xg: float = 0.0
    xgf_pct: float = 50.0
    corsi_pct: float = 50.0
    fenwick_pct: float = 50.0
    high_danger_chances: float = 0.0
    goalie_gsax: float = 0.0
    toi_minutes: float = 0.0
    pp_toi_share: float = 0.0
    goals: float = 0.0
    assists: float = 0.0
    shots_on_goal: float = 0.0
    saves: float = 0.0
    goals_against: float = 0.0
    hits: float = 0.0
    blocked_shots: float = 0.0


class NormalizedGame(ContractModel):
    """Unified game schedule & scoreboard record across NFL, NBA, MLB, and NHL."""

    game_id: str
    league_id: LeagueId
    season: int = Field(ge=2000, le=2100)
    season_type: Literal["PRE", "REG", "POST"] = "REG"
    week_or_slate: str
    start_time_utc: datetime
    status: GameStatus
    venue: str
    home_team_id: str
    away_team_id: str
    home_team_abbr: str
    away_team_abbr: str
    home_team_name: str
    away_team_name: str
    home_score: int | None = None
    away_score: int | None = None
    weather: dict[str, str | float | int | bool | None] = Field(default_factory=dict)
    weather_telemetry: GameWeatherTelemetry | None = None
    context: dict[str, str | float | int | bool | None] = Field(default_factory=dict)
    source: str = "replay"


class PlayerStatRow(ContractModel):
    """Normalized player game-log row with sport-specific advanced JSON metrics."""

    stat_id: str
    game_id: str
    player_id: str
    player_name: str
    team_id: str
    team_abbr: str
    opponent_team_id: str
    opponent_abbr: str
    league_id: LeagueId
    season: int = Field(ge=2000, le=2100)
    week_or_slate: str
    game_date: date
    is_home: bool
    position: str
    minutes_or_snaps: float = Field(ge=0.0)
    usage_rate: float = Field(ge=0.0, le=100.0)
    points_or_primary: float
    secondary_stat: float = 0.0
    tertiary_stat: float = 0.0
    fantasy_points: float = 0.0
    sport_metrics: dict[str, float | int | str | bool | None] = Field(default_factory=dict)
    source: str = "replay"


class OddsSnapshot(ContractModel):
    """Normalized sportsbook market line with Power De-Vigged no-vig probability."""

    snapshot_id: str
    game_id: str
    league_id: LeagueId
    market_type: MarketType
    entity_type: Literal["team", "player", "game"]
    entity_id: str
    entity_name: str
    stat_key: str
    side: BetSide
    line: float
    bookmaker: str = "consensus"
    open_odds_american: int
    current_odds_american: int
    closing_odds_american: int | None = None
    open_line: float
    closing_line: float | None = None
    implied_prob_raw: float = Field(ge=0.0, le=1.0)
    implied_prob_novig: float = Field(ge=0.0, le=1.0)
    overround: float = Field(ge=0.0, le=0.30)
    captured_at_utc: datetime
    is_synthetic: bool = True


# =============================================================================
# 2. Quant Engine, TugDaddyBets Calibration, Copula & Portfolio Contracts
# =============================================================================


class MultiBookQuote(ContractModel):
    """Single sportsbook quote for multi-book price shopping & middle detection."""

    book: SportsbookId
    book_label: str
    line: float
    odds_american: int
    implied_prob: float = Field(ge=0.0, le=1.0)
    ev_pct: float
    is_best_price: bool = False


class MultiBookEdgeSummary(ContractModel):
    """Power De-Vigged multi-book comparison across FanDuel, DraftKings, Hard Rock, BetMGM."""

    quotes: list[MultiBookQuote]
    best_book: SportsbookId
    best_line: float
    best_odds_american: int
    best_ev_pct: float
    consensus_novig_prob: float = Field(ge=0.0, le=1.0)
    synthetic_hold_pct: float = Field(ge=0.0, le=30.0)
    has_middle_window: bool = False
    middle_gap_units: float = Field(default=0.0, ge=0.0)
    middle_summary: str = "Tight consensus line across books"


class ScriptScenarioSnapshot(ContractModel):
    """4-State Macro Game-Script Regime evaluation (Baseline/Blowouts/Neutral/Shootout)."""

    regime: GameScriptRegime
    label: str
    prior_weight_pct: float = Field(ge=0.0, le=100.0)
    projected_prob: float = Field(ge=0.0, le=1.0)
    ev_pct: float
    fair_american_odds: int
    rationale: str


class AtomicDistributionBucket(ContractModel):
    """Single net-unit outcome bin from Exact 2^M Atomic Convolution (or Copula fallback)."""

    label: str
    lo_units: float
    hi_units: float
    zone: Literal["miss", "even", "hit", "jackpot"]
    prob_pct: float = Field(ge=0.0, le=100.0)


class AtomicPortfolioDistribution(ContractModel):
    """Cross-ticket portfolio payoff distribution (M<=16 exact bitmask; M>16 copula fallback)."""

    unique_prop_count: int = Field(ge=0)
    num_states: int = Field(ge=1)
    evaluation_mode: Literal["exact_bitmask", "copula_monte_carlo"]
    shared_legs_count: int = Field(ge=0)
    total_staked_units: float = Field(ge=0.0)
    expected_net_units: float
    median_net_units: float
    max_net_units: float
    prob_profit_pct: float = Field(ge=0.0, le=100.0)
    prob_strong_pct: float = Field(ge=0.0, le=100.0)
    buckets: list[AtomicDistributionBucket]


class QuantHandoffLeg(ContractModel):
    """Reusable betting leg payload shared across Quant Lab, Swipe Cards, and Articles."""

    entity_id: str
    entity_name: str
    team_abbr: str
    market_type: MarketType = "player_prop"
    stat_key: str
    stat_label: str
    side: Literal["over", "under"] = "over"
    line: float
    american_odds: int
    opp_american_odds: int | None = None
    projected_mean: float
    projected_std: float = Field(gt=0.0)
    distribution_type: DistributionType = "normal"
    weibull_hazard_pct: float = Field(default=3.2, ge=0.0, le=50.0)
    shrinkage_tau_pct: float = Field(default=22.0, ge=0.0, le=100.0)


class QuantHandoffPayload(ContractModel):
    """One-tap simulation handoff payload linking Swipe Cards / Articles to Quant Lab."""

    league_id: LeagueId
    game_id: str
    matchup_label: str
    legs: list[QuantHandoffLeg] = Field(min_length=1, max_length=6)
    suggested_kelly_fraction: float = Field(default=0.25, ge=0.05, le=1.0)
    rationale: str


class CorrelationEntity(ContractModel):
    """Single row/column axis entity in a game's correlation matrix."""

    entity_key: str
    entity_id: str
    entity_name: str
    team_abbr: str
    position: str
    stat_key: str
    stat_label: str
    default_line: float
    default_odds_american: int
    opp_odds_american: int = -110
    projected_mean: float
    projected_std: float = Field(gt=0.0)
    distribution_type: DistributionType = "normal"
    weibull_hazard_pct: float = Field(default=3.2, ge=0.0, le=50.0)
    shrinkage_tau_pct: float = Field(default=22.0, ge=0.0, le=100.0)


class CorrelationPair(ContractModel):
    """Summary metadata for a single entity pair correlation."""

    entity_a_key: str
    entity_b_key: str
    entity_a_label: str
    entity_b_label: str
    correlation: float = Field(ge=-1.0, le=1.0)
    sample_size: int = Field(ge=0)
    ci_lower: float = Field(ge=-1.0, le=1.0)
    ci_upper: float = Field(ge=-1.0, le=1.0)
    shrinkage_alpha: float = Field(ge=0.0, le=1.0)
    narrative_tag: str


class CorrelationMatrix(ContractModel):
    """PSD-projected shrunk empirical correlation matrix with confidence intervals."""

    matrix_id: str
    league_id: LeagueId
    game_id: str
    entities: list[CorrelationEntity]
    matrix: list[list[float]]
    sample_sizes: list[list[int]]
    ci_lower: list[list[float]]
    ci_upper: list[list[float]]
    shrinkage_alpha: float = Field(ge=0.0, le=1.0)
    min_eigenvalue: float
    is_psd: bool
    pairs: list[CorrelationPair]
    computed_at_utc: datetime


class ParlayLegInput(ContractModel):
    """Single leg input to the Gaussian Copula Monte Carlo simulator (Python & TS Worker)."""

    entity_id: str
    entity_name: str
    team_abbr: str
    stat_key: str
    stat_label: str
    side: Literal["over", "under"] = "over"
    line: float
    american_odds: int
    opp_american_odds: int | None = None
    projected_mean: float
    projected_std: float = Field(gt=0.0)
    distribution_type: DistributionType = "normal"
    weibull_hazard_pct: float = Field(default=3.2, ge=0.0, le=50.0)
    shrinkage_tau_pct: float = Field(default=22.0, ge=0.0, le=100.0)


class MonteCarloRequest(ContractModel):
    """Request payload for `POST /api/v1/quant/simulate` and TS Web Worker parity."""

    league_id: LeagueId
    game_id: str
    legs: list[ParlayLegInput] = Field(min_length=1, max_length=6)
    num_simulations: int = Field(default=25000, ge=1000, le=100000)
    bankroll: float = Field(default=10000.0, gt=0.0)
    kelly_fraction: float = Field(default=0.25, ge=0.05, le=1.0)
    model_mode: ModelMode = "adj"
    apply_weibull_survival: bool = True
    apply_market_shrinkage: bool = True
    parlay_american_odds: int | None = None
    custom_correlation_matrix: list[list[float]] | None = None
    seed: int | None = None


class DistributionBin(ContractModel):
    """Density comparison bin for Independent vs. Correlated Monte Carlo output."""

    bin_center: float
    independent_density: float = Field(ge=0.0)
    correlated_density: float = Field(ge=0.0)
    label: str


class SimulatedLegBreakdown(ContractModel):
    """Per-leg marginal hit probability (raw, survival, shrunk) and simulated quantiles."""

    entity_id: str
    entity_name: str
    stat_label: str
    side: Literal["over", "under"]
    line: float
    american_odds: int
    marginal_hit_prob_raw: float = Field(ge=0.0, le=1.0)
    marginal_hit_prob: float = Field(ge=0.0, le=1.0)
    power_novig_prob: float = Field(ge=0.0, le=1.0)
    simulated_mean: float
    simulated_p10: float
    simulated_p90: float


class MonteCarloResult(ContractModel):
    """Output payload from the 25,000-draw Gaussian Copula simulator & Kelly engine."""

    league_id: LeagueId
    game_id: str
    num_simulations: int = Field(ge=1000)
    independent_joint_prob: float = Field(ge=0.0, le=1.0)
    correlated_joint_prob: float = Field(ge=0.0, le=1.0)
    correlation_lift_pct: float
    correlation_lift_abs: float
    book_implied_prob: float = Field(ge=0.0, le=1.0)
    novig_implied_prob: float = Field(ge=0.0, le=1.0)
    power_devig_used: bool = True
    parlay_american_odds: int
    parlay_decimal_odds: float = Field(gt=1.0)
    fair_american_odds: int
    ev_pct: float
    kelly_raw_pct: float = Field(ge=0.0)
    recommended_stake_pct: float = Field(ge=0.0, le=3.0001)
    recommended_stake_dollars: float = Field(ge=0.0)
    recommended_units: float = Field(ge=0.0)
    guardrail_caps_applied: list[str]
    distribution_bins: list[DistributionBin]
    leg_breakdown: list[SimulatedLegBreakdown]
    regime_scenarios: list[ScriptScenarioSnapshot] = Field(default_factory=list)
    correlation_matrix_used: list[list[float]]
    min_eigenvalue: float
    runtime_ms: float = Field(ge=0.0)


class PortfolioLegSummary(ContractModel):
    """Individual leg within a portfolio single or correlated parlay entry."""

    leg_id: str
    game_id: str
    matchup_label: str
    entity_id: str
    entity_name: str
    team_abbr: str
    market_type: MarketType
    stat_key: str
    stat_label: str
    side: BetSide
    line: float
    odds_american: int
    model_prob_raw: float = Field(default=0.5, ge=0.0, le=1.0)
    model_prob_surv: float = Field(default=0.5, ge=0.0, le=1.0)
    model_prob: float = Field(ge=0.0, le=1.0)
    book_implied_prob: float = Field(ge=0.0, le=1.0)
    power_devig_prob: float = Field(default=0.5, ge=0.0, le=1.0)
    weibull_hazard_pct: float = Field(default=3.2, ge=0.0, le=50.0)
    shrinkage_tau_pct: float = Field(default=22.0, ge=0.0, le=100.0)
    vig_hold_pct: float = Field(default=4.5, ge=0.0, le=30.0)
    roster_status: RosterStatus = "ACTIVE_VERIFIED"
    weather_risk_score: int = Field(default=10, ge=0, le=100)
    multi_book: MultiBookEdgeSummary | None = None


class PortfolioEntry(ContractModel):
    """A single actionable bet (straight play or correlated parlay) with TugDaddyBets badges."""

    entry_id: str
    tier: PortfolioTier
    bet_type: Literal["single", "parlay"]
    league_id: LeagueId
    game_id: str
    matchup_label: str
    title: str
    legs: list[PortfolioLegSummary] = Field(min_length=1, max_length=6)
    entry_american_odds: int
    independent_prob: float = Field(ge=0.0, le=1.0)
    correlated_prob: float = Field(ge=0.0, le=1.0)
    book_implied_prob: float = Field(ge=0.0, le=1.0)
    correlation_lift_pct: float
    ev_raw_pct: float = 0.0
    ev_pct: float
    kelly_raw_pct: float = Field(ge=0.0)
    recommended_stake_pct: float = Field(ge=0.0, le=3.0001)
    recommended_units: float = Field(ge=0.0)
    conviction_score: float = Field(default=75.0, ge=0.0, le=100.0)
    conviction_tier: ConvictionTier = "HIGH_CONVICTION"
    guardrail_badge: str = "70/30 HIGH-FLOOR · MAX 1 PARLAY/PLAYER"
    weather_risk_score: int = Field(default=10, ge=0, le=100)
    guardrail_caps_applied: list[str]
    script_scenarios: list[ScriptScenarioSnapshot] = Field(default_factory=list)
    rationale: str
    settlement_status: Literal["pending", "won", "lost", "push", "void"] = "pending"
    clv_pct: float | None = None
    pnl_units: float | None = None
    quant_handoff: QuantHandoffPayload


class GameExposure(ContractModel):
    """Per-game bankroll exposure tracker against the 5.0% correlated game cap."""

    game_id: str
    matchup_label: str
    allocated_pct: float = Field(ge=0.0, le=5.0001)
    cap_pct: float = 5.0


class WeeklyPortfolio(ContractModel):
    """Autonomous 70/30 High-Floor 3-tier weekly portfolio with hard Kelly & Atomic Convolution."""

    portfolio_id: str
    league_id: LeagueId
    season: int
    week_or_slate: str
    generated_at_utc: datetime
    bankroll_reference: float = Field(gt=0.0)
    kelly_fraction: float = Field(ge=0.05, le=1.0)
    allocation_profile: str = "70/30 High-Floor Anti-Fragile"
    max_parlay_appearances_per_player: int = 1
    total_allocated_pct: float = Field(ge=0.0, le=18.0001)
    max_single_play_cap_pct: float = 3.0
    max_game_exposure_cap_pct: float = 5.0
    max_slate_exposure_cap_pct: float = 18.0
    expected_portfolio_ev_pct: float
    active_units: float = Field(ge=0.0)
    core_singles: list[PortfolioEntry]
    correlated_parlays: list[PortfolioEntry]
    asymmetric_longshots: list[PortfolioEntry]
    exposure_by_game: list[GameExposure]
    atomic_distribution: AtomicPortfolioDistribution | None = None
    status: Literal["active", "settled", "archived"] = "active"


# =============================================================================
# 3. Anomaly Hunter & Autonomous Editorial Contracts
# =============================================================================


class VerifiedNumericFact(ContractModel):
    """Single source-of-truth numeric fact used by the Fact-Grounding Validator."""

    key: str
    label: str
    value: float
    unit: str = ""
    formatted: str


class ChartDataPoint(ContractModel):
    """Universal plotted data point for Scrollytelling and Anomaly charts."""

    id: str
    label: str
    x: float
    y: float
    group: str = "peer"
    secondary_value: float | None = None
    is_highlight: bool = False
    meta: dict[str, str | float | int | bool | None] = Field(default_factory=dict)


class AnomalyBrief(ContractModel):
    """Fact-locked statistical discovery packet produced by the Anomaly Hunter."""

    anomaly_id: str
    league_id: LeagueId
    season: int
    week_or_slate: str
    anomaly_type: AnomalyType
    entity_type: Literal["player", "team", "matchup"]
    entity_id: str
    entity_name: str
    team_abbr: str
    opponent_abbr: str | None = None
    game_id: str | None = None
    metric_key: str
    metric_label: str
    window_label: str
    observed_value: float
    baseline_value: float
    expected_value: float | None = None
    z_score: float
    percentile: float = Field(ge=0.0, le=100.0)
    sample_size: int = Field(ge=1)
    severity_score: float = Field(ge=0.0, le=100.0)
    headline_seed: str
    verified_facts: list[VerifiedNumericFact]
    chart_dataset: list[ChartDataPoint]
    candidate_legs: list[QuantHandoffLeg]
    detected_at_utc: datetime


class ChartAnnotation(ContractModel):
    """Text callout pinned to coordinates on a Scrollytelling chart stage."""

    label: str
    x: float
    y: float
    emphasis: Literal["primary", "secondary", "warning"] = "primary"


class AxisFocus(ContractModel):
    """Optional axis viewport bounds for animated chart zooming across narrative steps."""

    x_min: float | None = None
    x_max: float | None = None
    y_min: float | None = None
    y_max: float | None = None


class ChartStateDirective(ContractModel):
    """Directive controlling the sticky Scrollytelling chart state for one narrative step."""

    chart_type: ChartType
    title: str
    subtitle: str
    x_label: str
    y_label: str
    dataset: list[ChartDataPoint]
    highlight_entities: list[str]
    annotation_callouts: list[ChartAnnotation] = Field(default_factory=list)
    axis_focus: AxisFocus | None = None
    reference_line_x: float | None = None
    reference_line_y: float | None = None


class KeyStatBadge(ContractModel):
    """Compact metric highlight badge displayed in article headers."""

    label: str
    value: str
    delta: str | None = None


class NarrativeStep(ContractModel):
    """One scroll chapter paired with an animated visualization directive."""

    step_index: int = Field(ge=0)
    chapter_kicker: str
    heading: str
    body_markdown: str
    pull_quote: str | None = None
    chart_directive: ChartStateDirective


class PortfolioAngle(ContractModel):
    """Actionable betting thesis card embedded at the end of a Scrollytelling article."""

    thesis_summary: str
    expected_ev_pct: float
    correlation_lift_pct: float
    quant_handoff: QuantHandoffPayload


class FactAuditResult(ContractModel):
    """Output of the hard-gate programmatic Fact-Grounding Validator."""

    passed: bool
    total_numbers_checked: int = Field(ge=0)
    verified_count: int = Field(ge=0)
    pass_rate: float = Field(ge=0.0, le=100.0)
    ungrounded_tokens: list[str] = Field(default_factory=list)
    checked_at_utc: datetime


class ScrollytellingArticle(ContractModel):
    """Fact-locked multi-chapter statistical story with animated scroll chart directives."""

    article_id: str
    slug: str
    league_id: LeagueId
    season: int
    week_or_slate: str
    anomaly_id: str
    title: str
    dek: str
    hero_thesis: str
    author_persona: str
    reading_time_min: int = Field(ge=1, le=20)
    key_stat_badges: list[KeyStatBadge]
    steps: list[NarrativeStep] = Field(min_length=4, max_length=6)
    portfolio_angle: PortfolioAngle
    fact_audit: FactAuditResult
    generation_mode: Literal["gemini", "deterministic"]
    status: ContentStatus
    published_at_utc: datetime


class SparklinePoint(ContractModel):
    """Single point on a Swipe Card sparkline."""

    label: str
    value: float
    is_latest: bool = False


class SwipeCard(ContractModel):
    """Micro-content 'Quick Hit' card for the spring-physics Swipe Deck."""

    card_id: str
    league_id: LeagueId
    season: int
    week_or_slate: str
    category: SwipeCardCategory
    anomaly_id: str | None = None
    game_id: str
    entity_id: str
    entity_name: str
    team_abbr: str
    hero_stat: str
    hero_stat_label: str
    delta_pill: str
    delta_direction: Literal["up", "down", "neutral"]
    headline: str
    sharp_take: str
    sparkline_series: list[SparklinePoint] = Field(min_length=3)
    confidence_score: float = Field(ge=0.0, le=100.0)
    ev_pct: float
    correlation_lift_pct: float | None = None
    quant_handoff: QuantHandoffPayload
    fact_audit: FactAuditResult
    generation_mode: Literal["gemini", "deterministic"]
    status: ContentStatus
    created_at_utc: datetime

    @field_validator("headline")
    @classmethod
    def validate_headline_word_count(cls, value: str) -> str:
        """Enforce punchy swipe-deck headline limit (<= 12 words)."""
        words = [w for w in value.split() if w]
        if len(words) > 12:
            msg = f"SwipeCard headline exceeds 12 words ({len(words)} words): {value!r}"
            raise ValueError(msg)
        return value


# =============================================================================
# 4. Autonomous Pipeline Telemetry Contract
# =============================================================================


class PipelineStageMetric(ContractModel):
    """Execution timing and volume metrics for a single DAG stage."""

    stage_name: str
    status: Literal["succeeded", "skipped", "failed"]
    duration_ms: int = Field(ge=0)
    records_processed: int = Field(ge=0)
    detail: str = ""


class PipelineRunLog(ContractModel):
    """Structured audit log of a complete autonomous pipeline execution."""

    run_id: str
    league_scope: SportFilter
    mode: PipelineMode
    triggered_by: Literal["cli", "scheduler", "github_actions", "api_manual", "startup"]
    started_at_utc: datetime
    finished_at_utc: datetime | None = None
    duration_ms: int = Field(ge=0)
    status: Literal["running", "succeeded", "partial", "failed"]
    stages: list[PipelineStageMetric]
    records_ingested: int = Field(ge=0)
    picks_graded: int = Field(ge=0)
    portfolios_built: int = Field(ge=0)
    anomalies_detected: int = Field(ge=0)
    articles_published: int = Field(ge=0)
    cards_published: int = Field(ge=0)
    fact_audit_pass_rate: float = Field(ge=0.0, le=100.0)
    error_message: str | None = None


# =============================================================================
# 5. FastAPI Gateway & Static Snapshot Envelope Contracts
# =============================================================================


class PortfolioKPIs(ContractModel):
    """Aggregated portfolio telemetry KPIs for Command Center and Portfolio views."""

    bankroll_reference: float = Field(gt=0.0)
    cumulative_pnl_units: float
    roi_pct: float
    win_rate: float = Field(ge=0.0, le=1.0)
    avg_clv_pct: float
    brier_score: float = Field(ge=0.0, le=1.0)
    active_units: float = Field(ge=0.0)
    active_exposure_pct: float = Field(ge=0.0, le=18.0001)
    max_slate_exposure_cap_pct: float = 18.0
    settled_picks_count: int = Field(ge=0)


class ArticleSummary(ContractModel):
    """Compact magazine card summary for `/api/v1/articles` and Command Center."""

    article_id: str
    slug: str
    league_id: LeagueId
    season: int
    week_or_slate: str
    title: str
    dek: str
    hero_thesis: str
    author_persona: str
    reading_time_min: int = Field(ge=1)
    key_stat_badges: list[KeyStatBadge]
    preview_chart: ChartStateDirective
    fact_audit_pass_rate: float = Field(ge=0.0, le=100.0)
    published_at_utc: datetime


class CommandCenterResponse(ContractModel):
    """Payload for `GET /api/v1/command-center?sport=...` & `command-center-{sport}.json`."""

    sport: SportFilter
    generated_at_utc: datetime
    featured_story: ArticleSummary | None = None
    portfolio_kpis: PortfolioKPIs
    quick_hits_preview: list[SwipeCard]
    top_correlated_edges: list[PortfolioEntry]
    upcoming_games: list[NormalizedGame]
    latest_run: PipelineRunLog | None = None


class SwipeDeckResponse(ContractModel):
    """Payload for `GET /api/v1/swipe-deck` & `swipe-deck.json`."""

    sport: SportFilter
    category: SwipeCardCategory | None = None
    total: int = Field(ge=0)
    cards: list[SwipeCard]


class ArticleListResponse(ContractModel):
    """Payload for `GET /api/v1/articles` & `articles/index.json`."""

    sport: SportFilter
    total: int = Field(ge=0)
    articles: list[ArticleSummary]


class PortfolioCurrentResponse(ContractModel):
    """Payload for `GET /api/v1/portfolio/current` & `portfolio/current-{sport}.json`."""

    sport: SportFilter
    kpis: PortfolioKPIs
    portfolios: list[WeeklyPortfolio]


class EquityPoint(ContractModel):
    """Single point on the cumulative bankroll / PnL equity curve."""

    date_label: str
    league_id: SportFilter
    cumulative_units: float
    bankroll_value: float
    drawdown_pct: float
    clv_pct: float


class CalibrationBin(ContractModel):
    """Predicted probability vs. empirical hit rate reliability bucket."""

    bucket_label: str
    predicted_mean_prob: float = Field(ge=0.0, le=1.0)
    empirical_win_rate: float = Field(ge=0.0, le=1.0)
    count: int = Field(ge=0)


class PerformanceBreakdownItem(ContractModel):
    """ROI, CLV, and Win Rate breakdown by league or portfolio tier."""

    key: str
    label: str
    picks_count: int = Field(ge=0)
    win_rate: float = Field(ge=0.0, le=1.0)
    roi_pct: float
    avg_clv_pct: float
    pnl_units: float


class SettledPickRecord(ContractModel):
    """Graded historical portfolio entry for ledger auditing."""

    entry_id: str
    league_id: LeagueId
    tier: PortfolioTier
    matchup_label: str
    title: str
    entry_american_odds: int
    model_prob: float = Field(ge=0.0, le=1.0)
    clv_pct: float
    recommended_units: float
    settlement_status: Literal["won", "lost", "push", "void"]
    pnl_units: float
    settled_at_utc: datetime


class PortfolioPerformanceResponse(ContractModel):
    """Payload for `GET /api/v1/portfolio/performance` & `portfolio/performance.json`."""

    sport: SportFilter
    kpis: PortfolioKPIs
    equity_curve: list[EquityPoint]
    calibration_bins: list[CalibrationBin]
    by_league: list[PerformanceBreakdownItem]
    by_tier: list[PerformanceBreakdownItem]
    settled_ledger: list[SettledPickRecord]


class CorrelationsResponse(ContractModel):
    """Payload for `GET /api/v1/quant/correlations` & `correlations/{sport}/{game_id}.json`."""

    sport: SportFilter
    selected_game: NormalizedGame
    available_games: list[NormalizedGame]
    correlation_matrix: CorrelationMatrix
    available_legs: list[QuantHandoffLeg]


class LeagueFreshness(ContractModel):
    """Per-league data warehouse counts and last refresh timestamp."""

    league_id: LeagueId
    games_count: int = Field(ge=0)
    player_stats_count: int = Field(ge=0)
    odds_snapshots_count: int = Field(ge=0)
    anomalies_count: int = Field(ge=0)
    articles_published: int = Field(ge=0)
    cards_published: int = Field(ge=0)
    last_updated_utc: datetime | None = None


class OpsStatusResponse(ContractModel):
    """Payload for `GET /api/v1/ops/status` & `ops/status.json`."""

    health: Literal["healthy", "degraded", "initializing"]
    data_mode: DataMode = "api"
    db_path: str
    github_actions_url: str | None = None
    total_fact_audit_pass_rate: float = Field(ge=0.0, le=100.0)
    leagues: list[LeagueFreshness]
    recent_runs: list[PipelineRunLog]


class OpsTriggerRequest(ContractModel):
    """Request payload for `POST /api/v1/ops/trigger`."""

    sport: SportFilter = "all"
    mode: PipelineMode = "replay"


class OpsTriggerResponse(ContractModel):
    """Response payload for `POST /api/v1/ops/trigger`."""

    accepted: bool
    run: PipelineRunLog
