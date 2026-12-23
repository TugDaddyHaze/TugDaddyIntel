/*
 * AUTO-GENERATED FILE — DO NOT EDIT MANUALLY.
 * Source of truth: contracts/models.py
 * Regenerate with: python3 contracts/generate_contracts.py
 */

// =============================================================================
// Primitive Literal Unions
// =============================================================================

export type LeagueId = "nfl" | "nba" | "mlb" | "nhl";
export type SportFilter = "all" | "nfl" | "nba" | "mlb" | "nhl";
export type GameStatus = "scheduled" | "in_progress" | "final" | "postponed";
export type MarketType = "moneyline" | "spread" | "total" | "player_prop";
export type BetSide = "over" | "under" | "home" | "away";
export type DistributionType = "normal" | "lognormal" | "poisson";
export type PortfolioTier = "core_single" | "correlated_parlay" | "asymmetric_longshot";
export type AnomalyType = "Z_SCORE_OUTLIER" | "REGRESSION_DIVERGENCE" | "MATCHUP_CHASM" | "STREAK_OR_SPLIT_SHOCK";
export type ChartType = "scatter_quadrant" | "rolling_trend" | "distribution_ridge" | "correlation_heatmap" | "split_bar";
export type SwipeCardCategory = "MISPRICED_PROP" | "CORRELATION_EDGE" | "REGRESSION_ALERT" | "HISTORICAL_ANOMALY" | "SLATE_SHOCK";
export type ContentStatus = "published" | "rejected_ungrounded" | "draft";
export type PipelineMode = "auto" | "live" | "replay";

// =============================================================================
// Contract Interfaces
// =============================================================================

/** Fact-locked statistical discovery packet produced by the Anomaly Hunter. */
export interface AnomalyBrief {
  anomaly_id: string;
  league_id: "nfl" | "nba" | "mlb" | "nhl";
  season: number;
  week_or_slate: string;
  anomaly_type: "Z_SCORE_OUTLIER" | "REGRESSION_DIVERGENCE" | "MATCHUP_CHASM" | "STREAK_OR_SPLIT_SHOCK";
  entity_type: "player" | "team" | "matchup";
  entity_id: string;
  entity_name: string;
  team_abbr: string;
  opponent_abbr: string | null;
  game_id: string | null;
  metric_key: string;
  metric_label: string;
  window_label: string;
  observed_value: number;
  baseline_value: number;
  expected_value: number | null;
  z_score: number;
  percentile: number;
  sample_size: number;
  severity_score: number;
  headline_seed: string;
  verified_facts: VerifiedNumericFact[];
  chart_dataset: ChartDataPoint[];
  candidate_legs: QuantHandoffLeg[];
  detected_at_utc: string;
}

/** Payload for `GET /api/v1/articles`. */
export interface ArticleListResponse {
  sport: "all" | "nfl" | "nba" | "mlb" | "nhl";
  total: number;
  articles: ArticleSummary[];
}

/** Compact magazine card summary for `/api/v1/articles` and Command Center. */
export interface ArticleSummary {
  article_id: string;
  slug: string;
  league_id: "nfl" | "nba" | "mlb" | "nhl";
  season: number;
  week_or_slate: string;
  title: string;
  dek: string;
  hero_thesis: string;
  author_persona: string;
  reading_time_min: number;
  key_stat_badges: KeyStatBadge[];
  preview_chart: ChartStateDirective;
  fact_audit_pass_rate: number;
  published_at_utc: string;
}

/** Optional axis viewport bounds for animated chart zooming across narrative steps. */
export interface AxisFocus {
  x_min: number | null;
  x_max: number | null;
  y_min: number | null;
  y_max: number | null;
}

/** Predicted probability vs. empirical hit rate reliability bucket. */
export interface CalibrationBin {
  bucket_label: string;
  predicted_mean_prob: number;
  empirical_win_rate: number;
  count: number;
}

/** Text callout pinned to coordinates on a Scrollytelling chart stage. */
export interface ChartAnnotation {
  label: string;
  x: number;
  y: number;
  emphasis: "primary" | "secondary" | "warning";
}

/** Universal plotted data point for Scrollytelling and Anomaly charts. */
export interface ChartDataPoint {
  id: string;
  label: string;
  x: number;
  y: number;
  group: string;
  secondary_value: number | null;
  is_highlight: boolean;
  meta: Record<string, string | number | boolean | null>;
}

/** Directive controlling the sticky Scrollytelling chart state for one narrative step. */
export interface ChartStateDirective {
  chart_type: "scatter_quadrant" | "rolling_trend" | "distribution_ridge" | "correlation_heatmap" | "split_bar";
  title: string;
  subtitle: string;
  x_label: string;
  y_label: string;
  dataset: ChartDataPoint[];
  highlight_entities: string[];
  annotation_callouts: ChartAnnotation[];
  axis_focus: AxisFocus | null;
  reference_line_x: number | null;
  reference_line_y: number | null;
}

/** Payload for `GET /api/v1/command-center?sport=all|nfl|nba|mlb|nhl`. */
export interface CommandCenterResponse {
  sport: "all" | "nfl" | "nba" | "mlb" | "nhl";
  generated_at_utc: string;
  featured_story: ArticleSummary | null;
  portfolio_kpis: PortfolioKPIs;
  quick_hits_preview: SwipeCard[];
  top_correlated_edges: PortfolioEntry[];
  upcoming_games: NormalizedGame[];
  latest_run: PipelineRunLog | null;
}

/** Single row/column axis entity in a game's correlation matrix. */
export interface CorrelationEntity {
  entity_key: string;
  entity_id: string;
  entity_name: string;
  team_abbr: string;
  position: string;
  stat_key: string;
  stat_label: string;
  default_line: number;
  default_odds_american: number;
  projected_mean: number;
  projected_std: number;
  distribution_type: "normal" | "lognormal" | "poisson";
}

/** PSD-projected shrunk empirical correlation matrix with confidence intervals. */
export interface CorrelationMatrix {
  matrix_id: string;
  league_id: "nfl" | "nba" | "mlb" | "nhl";
  game_id: string;
  entities: CorrelationEntity[];
  matrix: number[][];
  sample_sizes: number[][];
  ci_lower: number[][];
  ci_upper: number[][];
  shrinkage_alpha: number;
  min_eigenvalue: number;
  is_psd: boolean;
  pairs: CorrelationPair[];
  computed_at_utc: string;
}

/** Summary metadata for a single entity pair correlation. */
export interface CorrelationPair {
  entity_a_key: string;
  entity_b_key: string;
  entity_a_label: string;
  entity_b_label: string;
  correlation: number;
  sample_size: number;
  ci_lower: number;
  ci_upper: number;
  shrinkage_alpha: number;
  narrative_tag: string;
}

/** Payload for `GET /api/v1/quant/correlations?sport=...&game_id=...`. */
export interface CorrelationsResponse {
  sport: "all" | "nfl" | "nba" | "mlb" | "nhl";
  selected_game: NormalizedGame;
  available_games: NormalizedGame[];
  correlation_matrix: CorrelationMatrix;
  available_legs: QuantHandoffLeg[];
}

/** Density comparison bin for Independent vs. Correlated Monte Carlo output. */
export interface DistributionBin {
  bin_center: number;
  independent_density: number;
  correlated_density: number;
  label: string;
}

/** Single point on the cumulative bankroll / PnL equity curve. */
export interface EquityPoint {
  date_label: string;
  league_id: "all" | "nfl" | "nba" | "mlb" | "nhl";
  cumulative_units: number;
  bankroll_value: number;
  drawdown_pct: number;
  clv_pct: number;
}

/** Output of the hard-gate programmatic Fact-Grounding Validator. */
export interface FactAuditResult {
  passed: boolean;
  total_numbers_checked: number;
  verified_count: number;
  pass_rate: number;
  ungrounded_tokens: string[];
  checked_at_utc: string;
}

/** Per-game bankroll exposure tracker against the 5.0% correlated game cap. */
export interface GameExposure {
  game_id: string;
  matchup_label: string;
  allocated_pct: number;
  cap_pct: number;
}

/** Compact metric highlight badge displayed in article headers. */
export interface KeyStatBadge {
  label: string;
  value: string;
  delta: string | null;
}

/** Per-league data warehouse counts and last refresh timestamp. */
export interface LeagueFreshness {
  league_id: "nfl" | "nba" | "mlb" | "nhl";
  games_count: number;
  player_stats_count: number;
  odds_snapshots_count: number;
  anomalies_count: number;
  articles_published: number;
  cards_published: number;
  last_updated_utc: string | null;
}

/** Typed MLB Statcast & box metric keys stored in `player_game_stats.sport_metrics`. */
export interface MLBSportMetrics {
  exit_velocity: number;
  barrel_pct: number;
  xba: number;
  xwoba: number;
  stuff_plus: number;
  whiff_pct: number;
  pitch_mix: string;
  park_factor: number;
  handedness_split: string;
  hits: number;
  total_bases: number;
  home_runs: number;
  rbis: number;
  strikeouts: number;
  walks: number;
  innings_pitched: number;
  earned_runs: number;
  pitcher_strikeouts: number;
}

/** Request payload for `POST /api/v1/quant/simulate`. */
export interface MonteCarloRequest {
  league_id: "nfl" | "nba" | "mlb" | "nhl";
  game_id: string;
  legs: ParlayLegInput[];
  num_simulations?: number;
  bankroll?: number;
  kelly_fraction?: number;
  parlay_american_odds?: number | null;
  custom_correlation_matrix?: number[][] | null;
  seed?: number | null;
}

/** Output payload from the 25,000-draw Gaussian Copula simulator & Kelly engine. */
export interface MonteCarloResult {
  league_id: "nfl" | "nba" | "mlb" | "nhl";
  game_id: string;
  num_simulations: number;
  independent_joint_prob: number;
  correlated_joint_prob: number;
  correlation_lift_pct: number;
  correlation_lift_abs: number;
  book_implied_prob: number;
  novig_implied_prob: number;
  parlay_american_odds: number;
  parlay_decimal_odds: number;
  fair_american_odds: number;
  ev_pct: number;
  kelly_raw_pct: number;
  recommended_stake_pct: number;
  recommended_stake_dollars: number;
  recommended_units: number;
  guardrail_caps_applied: string[];
  distribution_bins: DistributionBin[];
  leg_breakdown: SimulatedLegBreakdown[];
  correlation_matrix_used: number[][];
  min_eigenvalue: number;
  runtime_ms: number;
}

/** Typed NBA advanced & box metric keys stored in `player_game_stats.sport_metrics`. */
export interface NBASportMetrics {
  usage_pct: number;
  ts_pct: number;
  pace: number;
  off_rating: number;
  def_rating: number;
  potential_assists: number;
  rebound_chances: number;
  rest_days: number;
  is_b2b: boolean;
  points: number;
  rebounds: number;
  assists: number;
  threes_made: number;
  steals: number;
  blocks: number;
  turnovers: number;
  fg_attempts: number;
  ft_attempts: number;
}

/** Typed NFL advanced & box metric keys stored in `player_game_stats.sport_metrics`. */
export interface NFLSportMetrics {
  epa_per_play: number;
  cpoe: number;
  air_yards: number;
  target_share: number;
  wopr: number;
  snap_pct: number;
  pass_rush_win_rate: number;
  opp_blitz_rate: number;
  opp_man_coverage_rate: number;
  passing_yards: number;
  passing_tds: number;
  passing_attempts: number;
  rushing_yards: number;
  rushing_attempts: number;
  receiving_yards: number;
  receptions: number;
  targets: number;
  red_zone_touches: number;
}

/** Typed NHL micro-stat & box metric keys stored in `player_game_stats.sport_metrics`. */
export interface NHLSportMetrics {
  xg: number;
  xgf_pct: number;
  corsi_pct: number;
  fenwick_pct: number;
  high_danger_chances: number;
  goalie_gsax: number;
  toi_minutes: number;
  pp_toi_share: number;
  goals: number;
  assists: number;
  shots_on_goal: number;
  saves: number;
  goals_against: number;
  hits: number;
  blocked_shots: number;
}

/** One scroll chapter paired with an animated visualization directive. */
export interface NarrativeStep {
  step_index: number;
  chapter_kicker: string;
  heading: string;
  body_markdown: string;
  pull_quote: string | null;
  chart_directive: ChartStateDirective;
}

/** Unified game schedule & scoreboard record across NFL, NBA, MLB, and NHL. */
export interface NormalizedGame {
  game_id: string;
  league_id: "nfl" | "nba" | "mlb" | "nhl";
  season: number;
  season_type: "PRE" | "REG" | "POST";
  week_or_slate: string;
  start_time_utc: string;
  status: "scheduled" | "in_progress" | "final" | "postponed";
  venue: string;
  home_team_id: string;
  away_team_id: string;
  home_team_abbr: string;
  away_team_abbr: string;
  home_team_name: string;
  away_team_name: string;
  home_score: number | null;
  away_score: number | null;
  weather: Record<string, string | number | boolean | null>;
  context: Record<string, string | number | boolean | null>;
  source: string;
}

/** Normalized sportsbook market line with open/current/closing prices and no-vig probability. */
export interface OddsSnapshot {
  snapshot_id: string;
  game_id: string;
  league_id: "nfl" | "nba" | "mlb" | "nhl";
  market_type: "moneyline" | "spread" | "total" | "player_prop";
  entity_type: "team" | "player" | "game";
  entity_id: string;
  entity_name: string;
  stat_key: string;
  side: "over" | "under" | "home" | "away";
  line: number;
  bookmaker: string;
  open_odds_american: number;
  current_odds_american: number;
  closing_odds_american: number | null;
  open_line: number;
  closing_line: number | null;
  implied_prob_raw: number;
  implied_prob_novig: number;
  overround: number;
  captured_at_utc: string;
  is_synthetic: boolean;
}

/** Payload for `GET /api/v1/ops/status`. */
export interface OpsStatusResponse {
  health: "healthy" | "degraded" | "initializing";
  db_path: string;
  total_fact_audit_pass_rate: number;
  leagues: LeagueFreshness[];
  recent_runs: PipelineRunLog[];
}

/** Request payload for `POST /api/v1/ops/trigger`. */
export interface OpsTriggerRequest {
  sport?: "all" | "nfl" | "nba" | "mlb" | "nhl";
  mode?: "auto" | "live" | "replay";
}

/** Response payload for `POST /api/v1/ops/trigger`. */
export interface OpsTriggerResponse {
  accepted: boolean;
  run: PipelineRunLog;
}

/** Single leg input to the Gaussian Copula Monte Carlo simulator. */
export interface ParlayLegInput {
  entity_id: string;
  entity_name: string;
  team_abbr: string;
  stat_key: string;
  stat_label: string;
  side?: "over" | "under";
  line: number;
  american_odds: number;
  projected_mean: number;
  projected_std: number;
  distribution_type?: "normal" | "lognormal" | "poisson";
}

/** ROI, CLV, and Win Rate breakdown by league or portfolio tier. */
export interface PerformanceBreakdownItem {
  key: string;
  label: string;
  picks_count: number;
  win_rate: number;
  roi_pct: number;
  avg_clv_pct: number;
  pnl_units: number;
}

/** Structured audit log of a complete autonomous pipeline execution. */
export interface PipelineRunLog {
  run_id: string;
  league_scope: "all" | "nfl" | "nba" | "mlb" | "nhl";
  mode: "auto" | "live" | "replay";
  triggered_by: "cli" | "scheduler" | "github_actions" | "api_manual" | "startup";
  started_at_utc: string;
  finished_at_utc: string | null;
  duration_ms: number;
  status: "running" | "succeeded" | "partial" | "failed";
  stages: PipelineStageMetric[];
  records_ingested: number;
  picks_graded: number;
  portfolios_built: number;
  anomalies_detected: number;
  articles_published: number;
  cards_published: number;
  fact_audit_pass_rate: number;
  error_message: string | null;
}

/** Execution timing and volume metrics for a single DAG stage. */
export interface PipelineStageMetric {
  stage_name: string;
  status: "succeeded" | "skipped" | "failed";
  duration_ms: number;
  records_processed: number;
  detail: string;
}

/** Normalized player game-log row with sport-specific advanced JSON metrics. */
export interface PlayerStatRow {
  stat_id: string;
  game_id: string;
  player_id: string;
  player_name: string;
  team_id: string;
  team_abbr: string;
  opponent_team_id: string;
  opponent_abbr: string;
  league_id: "nfl" | "nba" | "mlb" | "nhl";
  season: number;
  week_or_slate: string;
  game_date: string;
  is_home: boolean;
  position: string;
  minutes_or_snaps: number;
  usage_rate: number;
  points_or_primary: number;
  secondary_stat: number;
  tertiary_stat: number;
  fantasy_points: number;
  sport_metrics: Record<string, number | string | boolean | null>;
  source: string;
}

/** Actionable betting thesis card embedded at the end of a Scrollytelling article. */
export interface PortfolioAngle {
  thesis_summary: string;
  expected_ev_pct: number;
  correlation_lift_pct: number;
  quant_handoff: QuantHandoffPayload;
}

/** Payload for `GET /api/v1/portfolio/current`. */
export interface PortfolioCurrentResponse {
  sport: "all" | "nfl" | "nba" | "mlb" | "nhl";
  kpis: PortfolioKPIs;
  portfolios: WeeklyPortfolio[];
}

/** A single actionable bet (straight play or 2-3 leg correlated parlay) in a tier. */
export interface PortfolioEntry {
  entry_id: string;
  tier: "core_single" | "correlated_parlay" | "asymmetric_longshot";
  bet_type: "single" | "parlay";
  league_id: "nfl" | "nba" | "mlb" | "nhl";
  game_id: string;
  matchup_label: string;
  title: string;
  legs: PortfolioLegSummary[];
  entry_american_odds: number;
  independent_prob: number;
  correlated_prob: number;
  book_implied_prob: number;
  correlation_lift_pct: number;
  ev_pct: number;
  kelly_raw_pct: number;
  recommended_stake_pct: number;
  recommended_units: number;
  guardrail_caps_applied: string[];
  rationale: string;
  settlement_status: "pending" | "won" | "lost" | "push" | "void";
  clv_pct: number | null;
  pnl_units: number | null;
  quant_handoff: QuantHandoffPayload;
}

/** Aggregated portfolio telemetry KPIs for Command Center and Portfolio views. */
export interface PortfolioKPIs {
  bankroll_reference: number;
  cumulative_pnl_units: number;
  roi_pct: number;
  win_rate: number;
  avg_clv_pct: number;
  brier_score: number;
  active_units: number;
  active_exposure_pct: number;
  max_slate_exposure_cap_pct: number;
  settled_picks_count: number;
}

/** Individual leg within a portfolio single or correlated parlay entry. */
export interface PortfolioLegSummary {
  leg_id: string;
  game_id: string;
  matchup_label: string;
  entity_id: string;
  entity_name: string;
  team_abbr: string;
  market_type: "moneyline" | "spread" | "total" | "player_prop";
  stat_key: string;
  stat_label: string;
  side: "over" | "under" | "home" | "away";
  line: number;
  odds_american: number;
  model_prob: number;
  book_implied_prob: number;
}

/** Payload for `GET /api/v1/portfolio/performance`. */
export interface PortfolioPerformanceResponse {
  sport: "all" | "nfl" | "nba" | "mlb" | "nhl";
  kpis: PortfolioKPIs;
  equity_curve: EquityPoint[];
  calibration_bins: CalibrationBin[];
  by_league: PerformanceBreakdownItem[];
  by_tier: PerformanceBreakdownItem[];
  settled_ledger: SettledPickRecord[];
}

/** Reusable betting leg payload shared across Quant Lab, Swipe Cards, and Articles. */
export interface QuantHandoffLeg {
  entity_id: string;
  entity_name: string;
  team_abbr: string;
  market_type: "moneyline" | "spread" | "total" | "player_prop";
  stat_key: string;
  stat_label: string;
  side: "over" | "under";
  line: number;
  american_odds: number;
  projected_mean: number;
  projected_std: number;
  distribution_type: "normal" | "lognormal" | "poisson";
}

/** One-tap simulation handoff payload linking Swipe Cards / Articles to Quant Lab. */
export interface QuantHandoffPayload {
  league_id: "nfl" | "nba" | "mlb" | "nhl";
  game_id: string;
  matchup_label: string;
  legs: QuantHandoffLeg[];
  suggested_kelly_fraction: number;
  rationale: string;
}

/** Fact-locked multi-chapter statistical story with animated scroll chart directives. */
export interface ScrollytellingArticle {
  article_id: string;
  slug: string;
  league_id: "nfl" | "nba" | "mlb" | "nhl";
  season: number;
  week_or_slate: string;
  anomaly_id: string;
  title: string;
  dek: string;
  hero_thesis: string;
  author_persona: string;
  reading_time_min: number;
  key_stat_badges: KeyStatBadge[];
  steps: NarrativeStep[];
  portfolio_angle: PortfolioAngle;
  fact_audit: FactAuditResult;
  generation_mode: "gemini" | "deterministic";
  status: "published" | "rejected_ungrounded" | "draft";
  published_at_utc: string;
}

/** Graded historical portfolio entry for ledger auditing. */
export interface SettledPickRecord {
  entry_id: string;
  league_id: "nfl" | "nba" | "mlb" | "nhl";
  tier: "core_single" | "correlated_parlay" | "asymmetric_longshot";
  matchup_label: string;
  title: string;
  entry_american_odds: number;
  model_prob: number;
  clv_pct: number;
  recommended_units: number;
  settlement_status: "won" | "lost" | "push" | "void";
  pnl_units: number;
  settled_at_utc: string;
}

/** Per-leg marginal hit probability and simulated quantiles. */
export interface SimulatedLegBreakdown {
  entity_id: string;
  entity_name: string;
  stat_label: string;
  side: "over" | "under";
  line: number;
  american_odds: number;
  marginal_hit_prob: number;
  simulated_mean: number;
  simulated_p10: number;
  simulated_p90: number;
}

/** Single point on a Swipe Card sparkline. */
export interface SparklinePoint {
  label: string;
  value: number;
  is_latest: boolean;
}

/** Micro-content 'Quick Hit' card for the spring-physics Swipe Deck. */
export interface SwipeCard {
  card_id: string;
  league_id: "nfl" | "nba" | "mlb" | "nhl";
  season: number;
  week_or_slate: string;
  category: "MISPRICED_PROP" | "CORRELATION_EDGE" | "REGRESSION_ALERT" | "HISTORICAL_ANOMALY" | "SLATE_SHOCK";
  anomaly_id: string | null;
  game_id: string;
  entity_id: string;
  entity_name: string;
  team_abbr: string;
  hero_stat: string;
  hero_stat_label: string;
  delta_pill: string;
  delta_direction: "up" | "down" | "neutral";
  headline: string;
  sharp_take: string;
  sparkline_series: SparklinePoint[];
  confidence_score: number;
  ev_pct: number;
  correlation_lift_pct: number | null;
  quant_handoff: QuantHandoffPayload;
  fact_audit: FactAuditResult;
  generation_mode: "gemini" | "deterministic";
  status: "published" | "rejected_ungrounded" | "draft";
  created_at_utc: string;
}

/** Payload for `GET /api/v1/swipe-deck`. */
export interface SwipeDeckResponse {
  sport: "all" | "nfl" | "nba" | "mlb" | "nhl";
  category: "MISPRICED_PROP" | "CORRELATION_EDGE" | "REGRESSION_ALERT" | "HISTORICAL_ANOMALY" | "SLATE_SHOCK" | null;
  total: number;
  cards: SwipeCard[];
}

/** Single source-of-truth numeric fact used by the Fact-Grounding Validator. */
export interface VerifiedNumericFact {
  key: string;
  label: string;
  value: number;
  unit: string;
  formatted: string;
}

/** Autonomous 3-tier weekly slate portfolio with hard Kelly exposure guardrails. */
export interface WeeklyPortfolio {
  portfolio_id: string;
  league_id: "nfl" | "nba" | "mlb" | "nhl";
  season: number;
  week_or_slate: string;
  generated_at_utc: string;
  bankroll_reference: number;
  kelly_fraction: number;
  total_allocated_pct: number;
  max_single_play_cap_pct: number;
  max_game_exposure_cap_pct: number;
  max_slate_exposure_cap_pct: number;
  expected_portfolio_ev_pct: number;
  active_units: number;
  core_singles: PortfolioEntry[];
  correlated_parlays: PortfolioEntry[];
  asymmetric_longshots: PortfolioEntry[];
  exposure_by_game: GameExposure[];
  status: "active" | "settled" | "archived";
}
