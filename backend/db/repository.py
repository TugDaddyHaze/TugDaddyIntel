"""Typed idempotent DuckDB repository for all 13 TugDaddyBets v2.0 tables.

All write operations validate finite numerical hygiene (zero NaN/Inf) and execute
parameterized bulk ``INSERT OR REPLACE`` upserts via DuckDB ``UNNEST(?)`` so
re-running ingestion or downstream pipeline stages is fast and strictly idempotent.
"""

from __future__ import annotations

import json
import math
from collections import defaultdict
from collections.abc import Sequence
from datetime import UTC, date, datetime
from typing import Any, Literal

import duckdb
from pydantic import Field

from contracts.models import (
    AnomalyBrief,
    AnomalyType,
    AtomicPortfolioDistribution,
    BetSide,
    ChartDataPoint,
    ContentStatus,
    ContractModel,
    ConvictionTier,
    FactAuditResult,
    GameExposure,
    GameStatus,
    GameWeatherTelemetry,
    KeyStatBadge,
    LeagueFreshness,
    LeagueId,
    MarketType,
    MultiBookEdgeSummary,
    NarrativeStep,
    NormalizedGame,
    OddsSnapshot,
    PipelineMode,
    PipelineRunLog,
    PipelineStageMetric,
    PlayerStatRow,
    PortfolioAngle,
    PortfolioEntry,
    PortfolioLegSummary,
    PortfolioTier,
    QuantHandoffLeg,
    QuantHandoffPayload,
    RosterStatus,
    ScriptScenarioSnapshot,
    ScrollytellingArticle,
    SparklinePoint,
    SportFilter,
    SwipeCard,
    SwipeCardCategory,
    VerifiedNumericFact,
    WeeklyPortfolio,
)

ALL_TABLES: tuple[str, ...] = (
    "leagues",
    "teams",
    "players",
    "games",
    "player_game_stats",
    "team_game_stats",
    "odds_snapshots",
    "anomalies",
    "portfolios",
    "portfolio_legs",
    "articles",
    "swipe_cards",
    "pipeline_runs",
)

LEAGUE_IDS: tuple[LeagueId, ...] = ("nfl", "nba", "mlb", "nhl")


# =============================================================================
# Reference & Internal Lakehouse Row Models (aligned strictly to db_schema.sql)
# =============================================================================


class LeagueRecord(ContractModel):
    """Typed row for the ``leagues`` reference table."""

    league_id: LeagueId
    name: str
    sport: str
    season_format: str
    active_season: int = Field(ge=2000, le=2100)
    in_season: bool = True
    primary_accent: str
    secondary_accent: str
    updated_at: datetime | None = None


class TeamRecord(ContractModel):
    """Typed row for the ``teams`` reference table."""

    team_id: str
    league_id: LeagueId
    abbreviation: str
    city: str
    name: str
    full_name: str
    conference: str
    division: str
    venue_name: str
    venue_city: str
    altitude_ft: int = 0
    is_dome: bool = False
    primary_color: str
    secondary_color: str
    updated_at: datetime | None = None


class PlayerRecord(ContractModel):
    """Typed row for the ``players`` reference table."""

    player_id: str
    league_id: LeagueId
    team_id: str
    full_name: str
    first_name: str
    last_name: str
    position: str
    jersey_number: str | None = None
    status: RosterStatus = "ACTIVE_VERIFIED"
    handedness: str | None = None
    height_in: int | None = None
    weight_lb: int | None = None
    age: int | None = None
    external_ids: dict[str, str | int] = Field(default_factory=dict)
    updated_at: datetime | None = None


class TeamStatRow(ContractModel):
    """Typed row for the ``team_game_stats`` table."""

    team_stat_id: str
    game_id: str
    team_id: str
    team_abbr: str
    opponent_team_id: str
    opponent_abbr: str
    league_id: LeagueId
    season: int = Field(ge=2000, le=2100)
    week_or_slate: str
    game_date: date
    is_home: bool
    points_for: float
    points_against: float
    pace_or_plays: float = 0.0
    off_efficiency: float = 0.0
    def_efficiency: float = 0.0
    win: bool = False
    sport_metrics: dict[str, float | int | str | bool | None] = Field(default_factory=dict)
    source: str = "replay"


class PortfolioLegRow(ContractModel):
    """Typed flattened row mirroring ``portfolio_legs`` in ``contracts/db_schema.sql``."""

    leg_id: str
    portfolio_id: str
    entry_id: str
    tier: PortfolioTier
    bet_type: Literal["single", "parlay"]
    league_id: LeagueId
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
    entry_american_odds: int
    book_implied_prob: float = Field(ge=0.0, le=1.0)
    model_prob_raw: float = Field(default=0.5, ge=0.0, le=1.0)
    model_prob_surv: float = Field(default=0.5, ge=0.0, le=1.0)
    model_prob: float = Field(ge=0.0, le=1.0)
    weibull_hazard_pct: float = 3.0
    shrinkage_tau_pct: float = 22.0
    vig_hold_pct: float = 4.5
    roster_status: RosterStatus = "ACTIVE_VERIFIED"
    weather_risk_score: int = Field(default=10, ge=0, le=100)
    conviction_score: float = Field(default=75.0, ge=0.0, le=100.0)
    conviction_tier: ConvictionTier = "HIGH_CONVICTION"
    guardrail_badge: str = "70/30 HIGH-FLOOR · MAX 1 PARLAY/PLAYER"
    independent_entry_prob: float = Field(ge=0.0, le=1.0)
    correlated_entry_prob: float = Field(ge=0.0, le=1.0)
    correlation_lift_pct: float = 0.0
    ev_raw_pct: float = 0.0
    ev_pct: float
    kelly_raw_pct: float = 0.0
    recommended_stake_pct: float = Field(ge=0.0, le=3.0001)
    recommended_units: float = Field(ge=0.0)
    guardrail_caps_applied: list[str] = Field(default_factory=list)
    multi_book: MultiBookEdgeSummary | None = None
    script_scenarios: list[ScriptScenarioSnapshot] = Field(default_factory=list)
    closing_odds_american: int | None = None
    clv_pct: float | None = None
    actual_stat_value: float | None = None
    settlement_status: Literal["pending", "won", "lost", "push", "void"] = "pending"
    pnl_units: float | None = None
    rationale: str
    settled_at_utc: datetime | None = None
    created_at_utc: datetime | None = None


# =============================================================================
# Numerical Hygiene, Timestamp & JSON Helpers
# =============================================================================


def _ensure_finite(value: float, field_name: str) -> float:
    """Validate that a numeric value is finite before DuckDB persistence."""
    fval = float(value)
    if not math.isfinite(fval):
        msg = f"Non-finite float rejected for column {field_name!r}: {value!r}"
        raise ValueError(msg)
    return fval


def _ensure_finite_opt(value: float | None, field_name: str) -> float | None:
    if value is None:
        return None
    return _ensure_finite(value, field_name)


def _to_utc(dt: datetime | None) -> datetime:
    """Normalize a datetime to timezone-aware UTC."""
    if dt is None:
        return datetime.now(tz=UTC)
    if dt.tzinfo is None:
        return dt.replace(tzinfo=UTC)
    return dt.astimezone(UTC)


def _to_utc_opt(dt: datetime | None) -> datetime | None:
    if dt is None:
        return None
    return _to_utc(dt)


def _dumps_json(payload: Any) -> str:
    """Serialize payload to strict JSON rejecting NaN/Infinity."""
    return json.dumps(payload, allow_nan=False, separators=(",", ":"), default=str)


def _loads_json(raw: Any, default: Any) -> Any:
    """Parse DuckDB JSON column value safely into Python structures."""
    if raw is None:
        return default
    if isinstance(raw, str):
        return json.loads(raw)
    return raw


def _bulk_unnest_upsert(
    con: duckdb.DuckDBPyConnection,
    table: str,
    columns: Sequence[tuple[str, str]],
    rows: Sequence[tuple[Any, ...]],
) -> int:
    """Execute a parameterized bulk ``INSERT OR REPLACE`` via DuckDB ``UNNEST(?)``."""
    if not rows:
        return 0
    col_names = ", ".join(name for name, _ in columns)
    select_exprs = ", ".join(f"CAST(unnest(?) AS {sql_type})" for _, sql_type in columns)
    col_lists: list[list[Any]] = [list(col) for col in zip(*rows, strict=True)]
    sql = f"INSERT OR REPLACE INTO {table} ({col_names}) SELECT {select_exprs}"
    con.execute(sql, col_lists)
    return len(rows)


def _fetch_dicts(
    con: duckdb.DuckDBPyConnection,
    sql: str,
    params: Sequence[Any] = (),
) -> list[dict[str, Any]]:
    """Execute parameterized SQL and return rows as dictionaries."""
    cursor = con.execute(sql, list(params))
    desc = cursor.description
    if desc is None:
        return []
    col_names = [str(col[0]) for col in desc]
    return [dict(zip(col_names, row, strict=True)) for row in cursor.fetchall()]


# =============================================================================
# Repository Class
# =============================================================================


class SportsIntelRepository:
    """Typed idempotent upsert and query layer across all 13 DuckDB tables."""

    def __init__(self, con: duckdb.DuckDBPyConnection) -> None:
        self._con = con

    @property
    def con(self) -> duckdb.DuckDBPyConnection:
        """Underlying DuckDB connection."""
        return self._con

    # -------------------------------------------------------------------------
    # 1. leagues
    # -------------------------------------------------------------------------

    def upsert_leagues(self, leagues: Sequence[LeagueRecord]) -> int:
        now = datetime.now(tz=UTC)
        columns = (
            ("league_id", "VARCHAR"),
            ("name", "VARCHAR"),
            ("sport", "VARCHAR"),
            ("season_format", "VARCHAR"),
            ("active_season", "INTEGER"),
            ("in_season", "BOOLEAN"),
            ("primary_accent", "VARCHAR"),
            ("secondary_accent", "VARCHAR"),
            ("updated_at", "TIMESTAMPTZ"),
        )
        rows = [
            (
                item.league_id,
                item.name,
                item.sport,
                item.season_format,
                item.active_season,
                item.in_season,
                item.primary_accent,
                item.secondary_accent,
                _to_utc(item.updated_at or now),
            )
            for item in leagues
        ]
        return _bulk_unnest_upsert(self._con, "leagues", columns, rows)

    def list_leagues(self) -> list[LeagueRecord]:
        rows = _fetch_dicts(self._con, "SELECT * FROM leagues ORDER BY league_id")
        return [
            LeagueRecord(
                league_id=r["league_id"],
                name=r["name"],
                sport=r["sport"],
                season_format=r["season_format"],
                active_season=int(r["active_season"]),
                in_season=bool(r["in_season"]),
                primary_accent=r["primary_accent"],
                secondary_accent=r["secondary_accent"],
                updated_at=_to_utc_opt(r.get("updated_at")),
            )
            for r in rows
        ]

    # -------------------------------------------------------------------------
    # 2. teams
    # -------------------------------------------------------------------------

    def upsert_teams(self, teams: Sequence[TeamRecord]) -> int:
        now = datetime.now(tz=UTC)
        columns = (
            ("team_id", "VARCHAR"),
            ("league_id", "VARCHAR"),
            ("abbreviation", "VARCHAR"),
            ("city", "VARCHAR"),
            ("name", "VARCHAR"),
            ("full_name", "VARCHAR"),
            ("conference", "VARCHAR"),
            ("division", "VARCHAR"),
            ("venue_name", "VARCHAR"),
            ("venue_city", "VARCHAR"),
            ("altitude_ft", "INTEGER"),
            ("is_dome", "BOOLEAN"),
            ("primary_color", "VARCHAR"),
            ("secondary_color", "VARCHAR"),
            ("updated_at", "TIMESTAMPTZ"),
        )
        rows = [
            (
                t.team_id,
                t.league_id,
                t.abbreviation,
                t.city,
                t.name,
                t.full_name,
                t.conference,
                t.division,
                t.venue_name,
                t.venue_city,
                t.altitude_ft,
                t.is_dome,
                t.primary_color,
                t.secondary_color,
                _to_utc(t.updated_at or now),
            )
            for t in teams
        ]
        return _bulk_unnest_upsert(self._con, "teams", columns, rows)

    def list_teams(self, league_id: SportFilter = "all") -> list[TeamRecord]:
        if league_id == "all":
            rows = _fetch_dicts(
                self._con,
                "SELECT * FROM teams ORDER BY league_id, abbreviation",
            )
        else:
            rows = _fetch_dicts(
                self._con,
                "SELECT * FROM teams WHERE league_id = ? ORDER BY abbreviation",
                (league_id,),
            )
        return [
            TeamRecord(
                team_id=r["team_id"],
                league_id=r["league_id"],
                abbreviation=r["abbreviation"],
                city=r["city"],
                name=r["name"],
                full_name=r["full_name"],
                conference=r["conference"],
                division=r["division"],
                venue_name=r["venue_name"],
                venue_city=r["venue_city"],
                altitude_ft=int(r["altitude_ft"]),
                is_dome=bool(r["is_dome"]),
                primary_color=r["primary_color"],
                secondary_color=r["secondary_color"],
                updated_at=_to_utc_opt(r.get("updated_at")),
            )
            for r in rows
        ]

    # -------------------------------------------------------------------------
    # 3. players
    # -------------------------------------------------------------------------

    def upsert_players(self, players: Sequence[PlayerRecord]) -> int:
        now = datetime.now(tz=UTC)
        columns = (
            ("player_id", "VARCHAR"),
            ("league_id", "VARCHAR"),
            ("team_id", "VARCHAR"),
            ("full_name", "VARCHAR"),
            ("first_name", "VARCHAR"),
            ("last_name", "VARCHAR"),
            ("position", "VARCHAR"),
            ("jersey_number", "VARCHAR"),
            ("status", "VARCHAR"),
            ("handedness", "VARCHAR"),
            ("height_in", "INTEGER"),
            ("weight_lb", "INTEGER"),
            ("age", "INTEGER"),
            ("external_ids", "JSON"),
            ("updated_at", "TIMESTAMPTZ"),
        )
        rows = [
            (
                p.player_id,
                p.league_id,
                p.team_id,
                p.full_name,
                p.first_name,
                p.last_name,
                p.position,
                p.jersey_number,
                p.status,
                p.handedness,
                p.height_in,
                p.weight_lb,
                p.age,
                _dumps_json(p.external_ids),
                _to_utc(p.updated_at or now),
            )
            for p in players
        ]
        return _bulk_unnest_upsert(self._con, "players", columns, rows)

    def list_players(
        self,
        league_id: SportFilter = "all",
        team_id: str | None = None,
        status: RosterStatus | None = None,
    ) -> list[PlayerRecord]:
        clauses: list[str] = []
        params: list[Any] = []
        if league_id != "all":
            clauses.append("league_id = ?")
            params.append(league_id)
        if team_id is not None:
            clauses.append("team_id = ?")
            params.append(team_id)
        if status is not None:
            clauses.append("status = ?")
            params.append(status)
        where_sql = f" WHERE {' AND '.join(clauses)}" if clauses else ""
        rows = _fetch_dicts(
            self._con,
            f"SELECT * FROM players{where_sql} ORDER BY league_id, team_id, player_id",
            params,
        )
        return [
            PlayerRecord(
                player_id=r["player_id"],
                league_id=r["league_id"],
                team_id=r["team_id"],
                full_name=r["full_name"],
                first_name=r["first_name"],
                last_name=r["last_name"],
                position=r["position"],
                jersey_number=r.get("jersey_number"),
                status=r["status"],
                handedness=r.get("handedness"),
                height_in=r.get("height_in"),
                weight_lb=r.get("weight_lb"),
                age=r.get("age"),
                external_ids=_loads_json(r.get("external_ids"), {}),
                updated_at=_to_utc_opt(r.get("updated_at")),
            )
            for r in rows
        ]

    # -------------------------------------------------------------------------
    # 4. games
    # -------------------------------------------------------------------------

    def upsert_games(self, games: Sequence[NormalizedGame]) -> int:
        now = datetime.now(tz=UTC)
        columns = (
            ("game_id", "VARCHAR"),
            ("league_id", "VARCHAR"),
            ("season", "INTEGER"),
            ("season_type", "VARCHAR"),
            ("week_or_slate", "VARCHAR"),
            ("start_time_utc", "TIMESTAMPTZ"),
            ("status", "VARCHAR"),
            ("venue", "VARCHAR"),
            ("home_team_id", "VARCHAR"),
            ("away_team_id", "VARCHAR"),
            ("home_team_abbr", "VARCHAR"),
            ("away_team_abbr", "VARCHAR"),
            ("home_team_name", "VARCHAR"),
            ("away_team_name", "VARCHAR"),
            ("home_score", "INTEGER"),
            ("away_score", "INTEGER"),
            ("weather_json", "JSON"),
            ("weather_telemetry_json", "JSON"),
            ("context_json", "JSON"),
            ("source", "VARCHAR"),
            ("updated_at", "TIMESTAMPTZ"),
        )
        rows = [
            (
                g.game_id,
                g.league_id,
                g.season,
                g.season_type,
                g.week_or_slate,
                _to_utc(g.start_time_utc),
                g.status,
                g.venue,
                g.home_team_id,
                g.away_team_id,
                g.home_team_abbr,
                g.away_team_abbr,
                g.home_team_name,
                g.away_team_name,
                g.home_score,
                g.away_score,
                _dumps_json(g.weather),
                _dumps_json(g.weather_telemetry.model_dump(mode="json"))
                if g.weather_telemetry is not None
                else None,
                _dumps_json(g.context),
                g.source,
                now,
            )
            for g in games
        ]
        return _bulk_unnest_upsert(self._con, "games", columns, rows)

    def _row_to_game(self, r: dict[str, Any]) -> NormalizedGame:
        raw_telemetry = _loads_json(r.get("weather_telemetry_json"), None)
        telemetry = (
            GameWeatherTelemetry.model_validate(raw_telemetry)
            if isinstance(raw_telemetry, dict)
            else None
        )
        return NormalizedGame(
            game_id=r["game_id"],
            league_id=r["league_id"],
            season=int(r["season"]),
            season_type=r["season_type"],
            week_or_slate=r["week_or_slate"],
            start_time_utc=_to_utc(r["start_time_utc"]),
            status=r["status"],
            venue=r["venue"],
            home_team_id=r["home_team_id"],
            away_team_id=r["away_team_id"],
            home_team_abbr=r["home_team_abbr"],
            away_team_abbr=r["away_team_abbr"],
            home_team_name=r["home_team_name"],
            away_team_name=r["away_team_name"],
            home_score=r.get("home_score"),
            away_score=r.get("away_score"),
            weather=_loads_json(r.get("weather_json"), {}),
            weather_telemetry=telemetry,
            context=_loads_json(r.get("context_json"), {}),
            source=r["source"],
        )

    def get_game(self, game_id: str) -> NormalizedGame | None:
        rows = _fetch_dicts(self._con, "SELECT * FROM games WHERE game_id = ?", (game_id,))
        if not rows:
            return None
        return self._row_to_game(rows[0])

    def list_games(
        self,
        league_id: SportFilter = "all",
        status: GameStatus | None = None,
        limit: int | None = None,
    ) -> list[NormalizedGame]:
        clauses: list[str] = []
        params: list[Any] = []
        if league_id != "all":
            clauses.append("league_id = ?")
            params.append(league_id)
        if status is not None:
            clauses.append("status = ?")
            params.append(status)
        where_sql = f" WHERE {' AND '.join(clauses)}" if clauses else ""
        limit_sql = ""
        if limit is not None:
            limit_sql = " LIMIT ?"
            params.append(int(limit))
        rows = _fetch_dicts(
            self._con,
            f"SELECT * FROM games{where_sql} ORDER BY start_time_utc ASC, game_id ASC{limit_sql}",
            params,
        )
        return [self._row_to_game(r) for r in rows]

    # -------------------------------------------------------------------------
    # 5. player_game_stats
    # -------------------------------------------------------------------------

    def upsert_player_game_stats(self, stats: Sequence[PlayerStatRow]) -> int:
        now = datetime.now(tz=UTC)
        columns = (
            ("stat_id", "VARCHAR"),
            ("game_id", "VARCHAR"),
            ("player_id", "VARCHAR"),
            ("player_name", "VARCHAR"),
            ("team_id", "VARCHAR"),
            ("team_abbr", "VARCHAR"),
            ("opponent_team_id", "VARCHAR"),
            ("opponent_abbr", "VARCHAR"),
            ("league_id", "VARCHAR"),
            ("season", "INTEGER"),
            ("week_or_slate", "VARCHAR"),
            ("game_date", "DATE"),
            ("is_home", "BOOLEAN"),
            ("position", "VARCHAR"),
            ("minutes_or_snaps", "DOUBLE"),
            ("usage_rate", "DOUBLE"),
            ("points_or_primary", "DOUBLE"),
            ("secondary_stat", "DOUBLE"),
            ("tertiary_stat", "DOUBLE"),
            ("fantasy_points", "DOUBLE"),
            ("sport_metrics", "JSON"),
            ("source", "VARCHAR"),
            ("created_at", "TIMESTAMPTZ"),
        )
        rows = [
            (
                s.stat_id,
                s.game_id,
                s.player_id,
                s.player_name,
                s.team_id,
                s.team_abbr,
                s.opponent_team_id,
                s.opponent_abbr,
                s.league_id,
                s.season,
                s.week_or_slate,
                s.game_date,
                s.is_home,
                s.position,
                _ensure_finite(s.minutes_or_snaps, "minutes_or_snaps"),
                _ensure_finite(s.usage_rate, "usage_rate"),
                _ensure_finite(s.points_or_primary, "points_or_primary"),
                _ensure_finite(s.secondary_stat, "secondary_stat"),
                _ensure_finite(s.tertiary_stat, "tertiary_stat"),
                _ensure_finite(s.fantasy_points, "fantasy_points"),
                _dumps_json(s.sport_metrics),
                s.source,
                now,
            )
            for s in stats
        ]
        return _bulk_unnest_upsert(self._con, "player_game_stats", columns, rows)

    def list_player_game_stats(
        self,
        league_id: SportFilter = "all",
        player_id: str | None = None,
        game_id: str | None = None,
        limit: int | None = None,
    ) -> list[PlayerStatRow]:
        clauses: list[str] = []
        params: list[Any] = []
        if league_id != "all":
            clauses.append("league_id = ?")
            params.append(league_id)
        if player_id is not None:
            clauses.append("player_id = ?")
            params.append(player_id)
        if game_id is not None:
            clauses.append("game_id = ?")
            params.append(game_id)
        where_sql = f" WHERE {' AND '.join(clauses)}" if clauses else ""
        limit_sql = ""
        if limit is not None:
            limit_sql = " LIMIT ?"
            params.append(int(limit))
        rows = _fetch_dicts(
            self._con,
            (
                f"SELECT * FROM player_game_stats{where_sql} "
                f"ORDER BY game_date ASC, stat_id ASC{limit_sql}"
            ),
            params,
        )
        return [
            PlayerStatRow(
                stat_id=r["stat_id"],
                game_id=r["game_id"],
                player_id=r["player_id"],
                player_name=r["player_name"],
                team_id=r["team_id"],
                team_abbr=r["team_abbr"],
                opponent_team_id=r["opponent_team_id"],
                opponent_abbr=r["opponent_abbr"],
                league_id=r["league_id"],
                season=int(r["season"]),
                week_or_slate=r["week_or_slate"],
                game_date=r["game_date"],
                is_home=bool(r["is_home"]),
                position=r["position"],
                minutes_or_snaps=float(r["minutes_or_snaps"]),
                usage_rate=float(r["usage_rate"]),
                points_or_primary=float(r["points_or_primary"]),
                secondary_stat=float(r["secondary_stat"]),
                tertiary_stat=float(r["tertiary_stat"]),
                fantasy_points=float(r["fantasy_points"]),
                sport_metrics=_loads_json(r.get("sport_metrics"), {}),
                source=r["source"],
            )
            for r in rows
        ]

    # -------------------------------------------------------------------------
    # 6. team_game_stats
    # -------------------------------------------------------------------------

    def upsert_team_game_stats(self, stats: Sequence[TeamStatRow]) -> int:
        now = datetime.now(tz=UTC)
        columns = (
            ("team_stat_id", "VARCHAR"),
            ("game_id", "VARCHAR"),
            ("team_id", "VARCHAR"),
            ("team_abbr", "VARCHAR"),
            ("opponent_team_id", "VARCHAR"),
            ("opponent_abbr", "VARCHAR"),
            ("league_id", "VARCHAR"),
            ("season", "INTEGER"),
            ("week_or_slate", "VARCHAR"),
            ("game_date", "DATE"),
            ("is_home", "BOOLEAN"),
            ("points_for", "DOUBLE"),
            ("points_against", "DOUBLE"),
            ("pace_or_plays", "DOUBLE"),
            ("off_efficiency", "DOUBLE"),
            ("def_efficiency", "DOUBLE"),
            ("win", "BOOLEAN"),
            ("sport_metrics", "JSON"),
            ("source", "VARCHAR"),
            ("created_at", "TIMESTAMPTZ"),
        )
        rows = [
            (
                s.team_stat_id,
                s.game_id,
                s.team_id,
                s.team_abbr,
                s.opponent_team_id,
                s.opponent_abbr,
                s.league_id,
                s.season,
                s.week_or_slate,
                s.game_date,
                s.is_home,
                _ensure_finite(s.points_for, "points_for"),
                _ensure_finite(s.points_against, "points_against"),
                _ensure_finite(s.pace_or_plays, "pace_or_plays"),
                _ensure_finite(s.off_efficiency, "off_efficiency"),
                _ensure_finite(s.def_efficiency, "def_efficiency"),
                s.win,
                _dumps_json(s.sport_metrics),
                s.source,
                now,
            )
            for s in stats
        ]
        return _bulk_unnest_upsert(self._con, "team_game_stats", columns, rows)

    def list_team_game_stats(
        self,
        league_id: SportFilter = "all",
        team_id: str | None = None,
        game_id: str | None = None,
    ) -> list[TeamStatRow]:
        clauses: list[str] = []
        params: list[Any] = []
        if league_id != "all":
            clauses.append("league_id = ?")
            params.append(league_id)
        if team_id is not None:
            clauses.append("team_id = ?")
            params.append(team_id)
        if game_id is not None:
            clauses.append("game_id = ?")
            params.append(game_id)
        where_sql = f" WHERE {' AND '.join(clauses)}" if clauses else ""
        rows = _fetch_dicts(
            self._con,
            f"SELECT * FROM team_game_stats{where_sql} ORDER BY game_date ASC, team_stat_id ASC",
            params,
        )
        return [
            TeamStatRow(
                team_stat_id=r["team_stat_id"],
                game_id=r["game_id"],
                team_id=r["team_id"],
                team_abbr=r["team_abbr"],
                opponent_team_id=r["opponent_team_id"],
                opponent_abbr=r["opponent_abbr"],
                league_id=r["league_id"],
                season=int(r["season"]),
                week_or_slate=r["week_or_slate"],
                game_date=r["game_date"],
                is_home=bool(r["is_home"]),
                points_for=float(r["points_for"]),
                points_against=float(r["points_against"]),
                pace_or_plays=float(r["pace_or_plays"]),
                off_efficiency=float(r["off_efficiency"]),
                def_efficiency=float(r["def_efficiency"]),
                win=bool(r["win"]),
                sport_metrics=_loads_json(r.get("sport_metrics"), {}),
                source=r["source"],
            )
            for r in rows
        ]

    # -------------------------------------------------------------------------
    # 7. odds_snapshots
    # -------------------------------------------------------------------------

    def upsert_odds_snapshots(self, snapshots: Sequence[OddsSnapshot]) -> int:
        columns = (
            ("snapshot_id", "VARCHAR"),
            ("game_id", "VARCHAR"),
            ("league_id", "VARCHAR"),
            ("market_type", "VARCHAR"),
            ("entity_type", "VARCHAR"),
            ("entity_id", "VARCHAR"),
            ("entity_name", "VARCHAR"),
            ("stat_key", "VARCHAR"),
            ("side", "VARCHAR"),
            ("line", "DOUBLE"),
            ("bookmaker", "VARCHAR"),
            ("open_odds_american", "INTEGER"),
            ("current_odds_american", "INTEGER"),
            ("closing_odds_american", "INTEGER"),
            ("open_line", "DOUBLE"),
            ("closing_line", "DOUBLE"),
            ("implied_prob_raw", "DOUBLE"),
            ("implied_prob_novig", "DOUBLE"),
            ("overround", "DOUBLE"),
            ("captured_at_utc", "TIMESTAMPTZ"),
            ("is_synthetic", "BOOLEAN"),
        )
        rows = [
            (
                o.snapshot_id,
                o.game_id,
                o.league_id,
                o.market_type,
                o.entity_type,
                o.entity_id,
                o.entity_name,
                o.stat_key,
                o.side,
                _ensure_finite(o.line, "line"),
                o.bookmaker,
                o.open_odds_american,
                o.current_odds_american,
                o.closing_odds_american,
                _ensure_finite(o.open_line, "open_line"),
                _ensure_finite_opt(o.closing_line, "closing_line"),
                _ensure_finite(o.implied_prob_raw, "implied_prob_raw"),
                _ensure_finite(o.implied_prob_novig, "implied_prob_novig"),
                _ensure_finite(o.overround, "overround"),
                _to_utc(o.captured_at_utc),
                o.is_synthetic,
            )
            for o in snapshots
        ]
        return _bulk_unnest_upsert(self._con, "odds_snapshots", columns, rows)

    def list_odds_snapshots(
        self,
        league_id: SportFilter = "all",
        game_id: str | None = None,
        market_type: MarketType | None = None,
        entity_id: str | None = None,
    ) -> list[OddsSnapshot]:
        clauses: list[str] = []
        params: list[Any] = []
        if league_id != "all":
            clauses.append("league_id = ?")
            params.append(league_id)
        if game_id is not None:
            clauses.append("game_id = ?")
            params.append(game_id)
        if market_type is not None:
            clauses.append("market_type = ?")
            params.append(market_type)
        if entity_id is not None:
            clauses.append("entity_id = ?")
            params.append(entity_id)
        where_sql = f" WHERE {' AND '.join(clauses)}" if clauses else ""
        rows = _fetch_dicts(
            self._con,
            f"SELECT * FROM odds_snapshots{where_sql} ORDER BY game_id ASC, snapshot_id ASC",
            params,
        )
        return [
            OddsSnapshot(
                snapshot_id=r["snapshot_id"],
                game_id=r["game_id"],
                league_id=r["league_id"],
                market_type=r["market_type"],
                entity_type=r["entity_type"],
                entity_id=r["entity_id"],
                entity_name=r["entity_name"],
                stat_key=r["stat_key"],
                side=r["side"],
                line=float(r["line"]),
                bookmaker=r["bookmaker"],
                open_odds_american=int(r["open_odds_american"]),
                current_odds_american=int(r["current_odds_american"]),
                closing_odds_american=(
                    int(r["closing_odds_american"])
                    if r.get("closing_odds_american") is not None
                    else None
                ),
                open_line=float(r["open_line"]),
                closing_line=(
                    float(r["closing_line"]) if r.get("closing_line") is not None else None
                ),
                implied_prob_raw=float(r["implied_prob_raw"]),
                implied_prob_novig=float(r["implied_prob_novig"]),
                overround=float(r["overround"]),
                captured_at_utc=_to_utc(r["captured_at_utc"]),
                is_synthetic=bool(r["is_synthetic"]),
            )
            for r in rows
        ]

    # -------------------------------------------------------------------------
    # 8. anomalies
    # -------------------------------------------------------------------------

    def upsert_anomalies(
        self,
        anomalies: Sequence[AnomalyBrief],
        *,
        status: str = "active",
    ) -> int:
        columns = (
            ("anomaly_id", "VARCHAR"),
            ("league_id", "VARCHAR"),
            ("season", "INTEGER"),
            ("week_or_slate", "VARCHAR"),
            ("anomaly_type", "VARCHAR"),
            ("entity_type", "VARCHAR"),
            ("entity_id", "VARCHAR"),
            ("entity_name", "VARCHAR"),
            ("team_abbr", "VARCHAR"),
            ("opponent_abbr", "VARCHAR"),
            ("game_id", "VARCHAR"),
            ("metric_key", "VARCHAR"),
            ("metric_label", "VARCHAR"),
            ("window_label", "VARCHAR"),
            ("observed_value", "DOUBLE"),
            ("baseline_value", "DOUBLE"),
            ("expected_value", "DOUBLE"),
            ("z_score", "DOUBLE"),
            ("percentile", "DOUBLE"),
            ("sample_size", "INTEGER"),
            ("severity_score", "DOUBLE"),
            ("headline_seed", "VARCHAR"),
            ("verified_facts_json", "JSON"),
            ("chart_dataset_json", "JSON"),
            ("candidate_legs_json", "JSON"),
            ("detected_at_utc", "TIMESTAMPTZ"),
            ("status", "VARCHAR"),
        )
        rows = [
            (
                a.anomaly_id,
                a.league_id,
                a.season,
                a.week_or_slate,
                a.anomaly_type,
                a.entity_type,
                a.entity_id,
                a.entity_name,
                a.team_abbr,
                a.opponent_abbr,
                a.game_id,
                a.metric_key,
                a.metric_label,
                a.window_label,
                _ensure_finite(a.observed_value, "observed_value"),
                _ensure_finite(a.baseline_value, "baseline_value"),
                _ensure_finite_opt(a.expected_value, "expected_value"),
                _ensure_finite(a.z_score, "z_score"),
                _ensure_finite(a.percentile, "percentile"),
                a.sample_size,
                _ensure_finite(a.severity_score, "severity_score"),
                a.headline_seed,
                _dumps_json([f.model_dump(mode="json") for f in a.verified_facts]),
                _dumps_json([pt.model_dump(mode="json") for pt in a.chart_dataset]),
                _dumps_json([leg.model_dump(mode="json") for leg in a.candidate_legs]),
                _to_utc(a.detected_at_utc),
                status,
            )
            for a in anomalies
        ]
        return _bulk_unnest_upsert(self._con, "anomalies", columns, rows)

    def list_anomalies(
        self,
        league_id: SportFilter = "all",
        anomaly_type: AnomalyType | None = None,
        limit: int = 50,
    ) -> list[AnomalyBrief]:
        clauses: list[str] = []
        params: list[Any] = []
        if league_id != "all":
            clauses.append("league_id = ?")
            params.append(league_id)
        if anomaly_type is not None:
            clauses.append("anomaly_type = ?")
            params.append(anomaly_type)
        where_sql = f" WHERE {' AND '.join(clauses)}" if clauses else ""
        params.append(int(limit))
        rows = _fetch_dicts(
            self._con,
            (
                f"SELECT * FROM anomalies{where_sql} "
                "ORDER BY severity_score DESC, anomaly_id ASC LIMIT ?"
            ),
            params,
        )
        return [
            AnomalyBrief(
                anomaly_id=r["anomaly_id"],
                league_id=r["league_id"],
                season=int(r["season"]),
                week_or_slate=r["week_or_slate"],
                anomaly_type=r["anomaly_type"],
                entity_type=r["entity_type"],
                entity_id=r["entity_id"],
                entity_name=r["entity_name"],
                team_abbr=r["team_abbr"],
                opponent_abbr=r.get("opponent_abbr"),
                game_id=r.get("game_id"),
                metric_key=r["metric_key"],
                metric_label=r["metric_label"],
                window_label=r["window_label"],
                observed_value=float(r["observed_value"]),
                baseline_value=float(r["baseline_value"]),
                expected_value=(
                    float(r["expected_value"]) if r.get("expected_value") is not None else None
                ),
                z_score=float(r["z_score"]),
                percentile=float(r["percentile"]),
                sample_size=int(r["sample_size"]),
                severity_score=float(r["severity_score"]),
                headline_seed=r["headline_seed"],
                verified_facts=[
                    VerifiedNumericFact.model_validate(item)
                    for item in _loads_json(r.get("verified_facts_json"), [])
                ],
                chart_dataset=[
                    ChartDataPoint.model_validate(item)
                    for item in _loads_json(r.get("chart_dataset_json"), [])
                ],
                candidate_legs=[
                    QuantHandoffLeg.model_validate(item)
                    for item in _loads_json(r.get("candidate_legs_json"), [])
                ],
                detected_at_utc=_to_utc(r["detected_at_utc"]),
            )
            for r in rows
        ]

    # -------------------------------------------------------------------------
    # 9 & 10. portfolios & portfolio_legs
    # -------------------------------------------------------------------------

    def upsert_portfolios(self, portfolios: Sequence[WeeklyPortfolio]) -> int:
        if not portfolios:
            return 0
        columns = (
            ("portfolio_id", "VARCHAR"),
            ("league_id", "VARCHAR"),
            ("season", "INTEGER"),
            ("week_or_slate", "VARCHAR"),
            ("generated_at_utc", "TIMESTAMPTZ"),
            ("bankroll_reference", "DOUBLE"),
            ("kelly_fraction", "DOUBLE"),
            ("allocation_profile", "VARCHAR"),
            ("max_parlay_appearances_per_player", "INTEGER"),
            ("total_allocated_pct", "DOUBLE"),
            ("max_single_play_cap_pct", "DOUBLE"),
            ("max_game_exposure_cap_pct", "DOUBLE"),
            ("max_slate_exposure_cap_pct", "DOUBLE"),
            ("expected_portfolio_ev_pct", "DOUBLE"),
            ("active_units", "DOUBLE"),
            ("exposure_by_game_json", "JSON"),
            ("atomic_distribution_json", "JSON"),
            ("status", "VARCHAR"),
        )
        rows = [
            (
                p.portfolio_id,
                p.league_id,
                p.season,
                p.week_or_slate,
                _to_utc(p.generated_at_utc),
                _ensure_finite(p.bankroll_reference, "bankroll_reference"),
                _ensure_finite(p.kelly_fraction, "kelly_fraction"),
                p.allocation_profile,
                p.max_parlay_appearances_per_player,
                _ensure_finite(p.total_allocated_pct, "total_allocated_pct"),
                _ensure_finite(p.max_single_play_cap_pct, "max_single_play_cap_pct"),
                _ensure_finite(p.max_game_exposure_cap_pct, "max_game_exposure_cap_pct"),
                _ensure_finite(p.max_slate_exposure_cap_pct, "max_slate_exposure_cap_pct"),
                _ensure_finite(p.expected_portfolio_ev_pct, "expected_portfolio_ev_pct"),
                _ensure_finite(p.active_units, "active_units"),
                _dumps_json([e.model_dump(mode="json") for e in p.exposure_by_game]),
                _dumps_json(p.atomic_distribution.model_dump(mode="json"))
                if p.atomic_distribution is not None
                else None,
                p.status,
            )
            for p in portfolios
        ]
        count = _bulk_unnest_upsert(self._con, "portfolios", columns, rows)

        leg_rows: list[PortfolioLegRow] = []
        for p in portfolios:
            all_entries: list[PortfolioEntry] = [
                *p.core_singles,
                *p.correlated_parlays,
                *p.asymmetric_longshots,
            ]
            for entry in all_entries:
                for leg in entry.legs:
                    leg_rows.append(
                        PortfolioLegRow(
                            leg_id=leg.leg_id,
                            portfolio_id=p.portfolio_id,
                            entry_id=entry.entry_id,
                            tier=entry.tier,
                            bet_type=entry.bet_type,
                            league_id=entry.league_id,
                            game_id=leg.game_id,
                            matchup_label=leg.matchup_label,
                            entity_id=leg.entity_id,
                            entity_name=leg.entity_name,
                            team_abbr=leg.team_abbr,
                            market_type=leg.market_type,
                            stat_key=leg.stat_key,
                            stat_label=leg.stat_label,
                            side=leg.side,
                            line=leg.line,
                            odds_american=leg.odds_american,
                            entry_american_odds=entry.entry_american_odds,
                            book_implied_prob=leg.book_implied_prob,
                            model_prob_raw=leg.model_prob_raw,
                            model_prob_surv=leg.model_prob_surv,
                            model_prob=leg.model_prob,
                            weibull_hazard_pct=leg.weibull_hazard_pct,
                            shrinkage_tau_pct=leg.shrinkage_tau_pct,
                            vig_hold_pct=leg.vig_hold_pct,
                            roster_status=leg.roster_status,
                            weather_risk_score=leg.weather_risk_score,
                            conviction_score=entry.conviction_score,
                            conviction_tier=entry.conviction_tier,
                            guardrail_badge=entry.guardrail_badge,
                            independent_entry_prob=entry.independent_prob,
                            correlated_entry_prob=entry.correlated_prob,
                            correlation_lift_pct=entry.correlation_lift_pct,
                            ev_raw_pct=entry.ev_raw_pct,
                            ev_pct=entry.ev_pct,
                            kelly_raw_pct=entry.kelly_raw_pct,
                            recommended_stake_pct=entry.recommended_stake_pct,
                            recommended_units=entry.recommended_units,
                            guardrail_caps_applied=entry.guardrail_caps_applied,
                            multi_book=leg.multi_book,
                            script_scenarios=entry.script_scenarios,
                            closing_odds_american=None,
                            clv_pct=entry.clv_pct,
                            actual_stat_value=None,
                            settlement_status=entry.settlement_status,
                            pnl_units=entry.pnl_units,
                            rationale=entry.rationale,
                            settled_at_utc=None,
                            created_at_utc=p.generated_at_utc,
                        )
                    )
        if leg_rows:
            self.upsert_portfolio_legs(leg_rows)
        return count

    def upsert_portfolio_legs(self, legs: Sequence[PortfolioLegRow]) -> int:
        now = datetime.now(tz=UTC)
        columns = (
            ("leg_id", "VARCHAR"),
            ("portfolio_id", "VARCHAR"),
            ("entry_id", "VARCHAR"),
            ("tier", "VARCHAR"),
            ("bet_type", "VARCHAR"),
            ("league_id", "VARCHAR"),
            ("game_id", "VARCHAR"),
            ("matchup_label", "VARCHAR"),
            ("entity_id", "VARCHAR"),
            ("entity_name", "VARCHAR"),
            ("team_abbr", "VARCHAR"),
            ("market_type", "VARCHAR"),
            ("stat_key", "VARCHAR"),
            ("stat_label", "VARCHAR"),
            ("side", "VARCHAR"),
            ("line", "DOUBLE"),
            ("odds_american", "INTEGER"),
            ("entry_american_odds", "INTEGER"),
            ("book_implied_prob", "DOUBLE"),
            ("model_prob_raw", "DOUBLE"),
            ("model_prob_surv", "DOUBLE"),
            ("model_prob", "DOUBLE"),
            ("weibull_hazard_pct", "DOUBLE"),
            ("shrinkage_tau_pct", "DOUBLE"),
            ("vig_hold_pct", "DOUBLE"),
            ("roster_status", "VARCHAR"),
            ("weather_risk_score", "INTEGER"),
            ("conviction_score", "DOUBLE"),
            ("conviction_tier", "VARCHAR"),
            ("guardrail_badge", "VARCHAR"),
            ("independent_entry_prob", "DOUBLE"),
            ("correlated_entry_prob", "DOUBLE"),
            ("correlation_lift_pct", "DOUBLE"),
            ("ev_raw_pct", "DOUBLE"),
            ("ev_pct", "DOUBLE"),
            ("kelly_raw_pct", "DOUBLE"),
            ("recommended_stake_pct", "DOUBLE"),
            ("recommended_units", "DOUBLE"),
            ("guardrail_caps_json", "JSON"),
            ("multi_book_json", "JSON"),
            ("script_scenarios_json", "JSON"),
            ("closing_odds_american", "INTEGER"),
            ("clv_pct", "DOUBLE"),
            ("actual_stat_value", "DOUBLE"),
            ("settlement_status", "VARCHAR"),
            ("pnl_units", "DOUBLE"),
            ("rationale", "VARCHAR"),
            ("settled_at_utc", "TIMESTAMPTZ"),
            ("created_at_utc", "TIMESTAMPTZ"),
        )
        rows = [
            (
                lg.leg_id,
                lg.portfolio_id,
                lg.entry_id,
                lg.tier,
                lg.bet_type,
                lg.league_id,
                lg.game_id,
                lg.matchup_label,
                lg.entity_id,
                lg.entity_name,
                lg.team_abbr,
                lg.market_type,
                lg.stat_key,
                lg.stat_label,
                lg.side,
                _ensure_finite(lg.line, "line"),
                lg.odds_american,
                lg.entry_american_odds,
                _ensure_finite(lg.book_implied_prob, "book_implied_prob"),
                _ensure_finite(lg.model_prob_raw, "model_prob_raw"),
                _ensure_finite(lg.model_prob_surv, "model_prob_surv"),
                _ensure_finite(lg.model_prob, "model_prob"),
                _ensure_finite(lg.weibull_hazard_pct, "weibull_hazard_pct"),
                _ensure_finite(lg.shrinkage_tau_pct, "shrinkage_tau_pct"),
                _ensure_finite(lg.vig_hold_pct, "vig_hold_pct"),
                lg.roster_status,
                lg.weather_risk_score,
                _ensure_finite(lg.conviction_score, "conviction_score"),
                lg.conviction_tier,
                lg.guardrail_badge,
                _ensure_finite(lg.independent_entry_prob, "independent_entry_prob"),
                _ensure_finite(lg.correlated_entry_prob, "correlated_entry_prob"),
                _ensure_finite(lg.correlation_lift_pct, "correlation_lift_pct"),
                _ensure_finite(lg.ev_raw_pct, "ev_raw_pct"),
                _ensure_finite(lg.ev_pct, "ev_pct"),
                _ensure_finite(lg.kelly_raw_pct, "kelly_raw_pct"),
                _ensure_finite(lg.recommended_stake_pct, "recommended_stake_pct"),
                _ensure_finite(lg.recommended_units, "recommended_units"),
                _dumps_json(lg.guardrail_caps_applied),
                _dumps_json(lg.multi_book.model_dump(mode="json"))
                if lg.multi_book is not None
                else None,
                _dumps_json([sc.model_dump(mode="json") for sc in lg.script_scenarios]),
                lg.closing_odds_american,
                _ensure_finite_opt(lg.clv_pct, "clv_pct"),
                _ensure_finite_opt(lg.actual_stat_value, "actual_stat_value"),
                lg.settlement_status,
                _ensure_finite_opt(lg.pnl_units, "pnl_units"),
                lg.rationale,
                _to_utc_opt(lg.settled_at_utc),
                _to_utc(lg.created_at_utc or now),
            )
            for lg in legs
        ]
        return _bulk_unnest_upsert(self._con, "portfolio_legs", columns, rows)

    def list_portfolio_legs(
        self,
        portfolio_id: str | None = None,
        league_id: SportFilter = "all",
        settlement_status: Literal["pending", "won", "lost", "push", "void"] | None = None,
    ) -> list[PortfolioLegRow]:
        clauses: list[str] = []
        params: list[Any] = []
        if portfolio_id is not None:
            clauses.append("portfolio_id = ?")
            params.append(portfolio_id)
        if league_id != "all":
            clauses.append("league_id = ?")
            params.append(league_id)
        if settlement_status is not None:
            clauses.append("settlement_status = ?")
            params.append(settlement_status)
        where_sql = f" WHERE {' AND '.join(clauses)}" if clauses else ""
        rows = _fetch_dicts(
            self._con,
            f"SELECT * FROM portfolio_legs{where_sql} ORDER BY created_at_utc ASC, leg_id ASC",
            params,
        )
        result: list[PortfolioLegRow] = []
        for r in rows:
            raw_mb = _loads_json(r.get("multi_book_json"), None)
            mb = MultiBookEdgeSummary.model_validate(raw_mb) if isinstance(raw_mb, dict) else None
            raw_sc = _loads_json(r.get("script_scenarios_json"), [])
            scenarios = [ScriptScenarioSnapshot.model_validate(item) for item in raw_sc]
            result.append(
                PortfolioLegRow(
                    leg_id=r["leg_id"],
                    portfolio_id=r["portfolio_id"],
                    entry_id=r["entry_id"],
                    tier=r["tier"],
                    bet_type=r["bet_type"],
                    league_id=r["league_id"],
                    game_id=r["game_id"],
                    matchup_label=r["matchup_label"],
                    entity_id=r["entity_id"],
                    entity_name=r["entity_name"],
                    team_abbr=r["team_abbr"],
                    market_type=r["market_type"],
                    stat_key=r["stat_key"],
                    stat_label=r["stat_label"],
                    side=r["side"],
                    line=float(r["line"]),
                    odds_american=int(r["odds_american"]),
                    entry_american_odds=int(r["entry_american_odds"]),
                    book_implied_prob=float(r["book_implied_prob"]),
                    model_prob_raw=float(r["model_prob_raw"]),
                    model_prob_surv=float(r["model_prob_surv"]),
                    model_prob=float(r["model_prob"]),
                    weibull_hazard_pct=float(r["weibull_hazard_pct"]),
                    shrinkage_tau_pct=float(r["shrinkage_tau_pct"]),
                    vig_hold_pct=float(r["vig_hold_pct"]),
                    roster_status=r["roster_status"],
                    weather_risk_score=int(r["weather_risk_score"]),
                    conviction_score=float(r["conviction_score"]),
                    conviction_tier=r["conviction_tier"],
                    guardrail_badge=r["guardrail_badge"],
                    independent_entry_prob=float(r["independent_entry_prob"]),
                    correlated_entry_prob=float(r["correlated_entry_prob"]),
                    correlation_lift_pct=float(r["correlation_lift_pct"]),
                    ev_raw_pct=float(r["ev_raw_pct"]),
                    ev_pct=float(r["ev_pct"]),
                    kelly_raw_pct=float(r["kelly_raw_pct"]),
                    recommended_stake_pct=float(r["recommended_stake_pct"]),
                    recommended_units=float(r["recommended_units"]),
                    guardrail_caps_applied=list(_loads_json(r.get("guardrail_caps_json"), [])),
                    multi_book=mb,
                    script_scenarios=scenarios,
                    closing_odds_american=(
                        int(r["closing_odds_american"])
                        if r.get("closing_odds_american") is not None
                        else None
                    ),
                    clv_pct=float(r["clv_pct"]) if r.get("clv_pct") is not None else None,
                    actual_stat_value=(
                        float(r["actual_stat_value"])
                        if r.get("actual_stat_value") is not None
                        else None
                    ),
                    settlement_status=r["settlement_status"],
                    pnl_units=float(r["pnl_units"]) if r.get("pnl_units") is not None else None,
                    rationale=r["rationale"],
                    settled_at_utc=_to_utc_opt(r.get("settled_at_utc")),
                    created_at_utc=_to_utc_opt(r.get("created_at_utc")),
                )
            )
        return result

    def list_portfolios(
        self,
        league_id: SportFilter = "all",
        status: Literal["active", "settled", "archived"] | None = None,
    ) -> list[WeeklyPortfolio]:
        clauses: list[str] = []
        params: list[Any] = []
        if league_id != "all":
            clauses.append("league_id = ?")
            params.append(league_id)
        if status is not None:
            clauses.append("status = ?")
            params.append(status)
        where_sql = f" WHERE {' AND '.join(clauses)}" if clauses else ""
        p_rows = _fetch_dicts(
            self._con,
            f"SELECT * FROM portfolios{where_sql} ORDER BY generated_at_utc DESC, portfolio_id ASC",
            params,
        )
        portfolios: list[WeeklyPortfolio] = []
        for pr in p_rows:
            pid = str(pr["portfolio_id"])
            leg_rows = self.list_portfolio_legs(portfolio_id=pid)
            by_entry: dict[str, list[PortfolioLegRow]] = defaultdict(list)
            for lr in leg_rows:
                by_entry[lr.entry_id].append(lr)

            core_singles: list[PortfolioEntry] = []
            correlated_parlays: list[PortfolioEntry] = []
            asymmetric_longshots: list[PortfolioEntry] = []

            for entry_id, e_legs in by_entry.items():
                first = e_legs[0]
                leg_summaries = [
                    PortfolioLegSummary(
                        leg_id=lg.leg_id,
                        game_id=lg.game_id,
                        matchup_label=lg.matchup_label,
                        entity_id=lg.entity_id,
                        entity_name=lg.entity_name,
                        team_abbr=lg.team_abbr,
                        market_type=lg.market_type,
                        stat_key=lg.stat_key,
                        stat_label=lg.stat_label,
                        side=lg.side,
                        line=lg.line,
                        odds_american=lg.odds_american,
                        model_prob_raw=lg.model_prob_raw,
                        model_prob_surv=lg.model_prob_surv,
                        model_prob=lg.model_prob,
                        book_implied_prob=lg.book_implied_prob,
                        power_devig_prob=(
                            lg.multi_book.consensus_novig_prob
                            if lg.multi_book is not None
                            else lg.book_implied_prob
                        ),
                        weibull_hazard_pct=lg.weibull_hazard_pct,
                        shrinkage_tau_pct=lg.shrinkage_tau_pct,
                        vig_hold_pct=lg.vig_hold_pct,
                        roster_status=lg.roster_status,
                        weather_risk_score=lg.weather_risk_score,
                        multi_book=lg.multi_book,
                    )
                    for lg in e_legs
                ]
                handoff_legs = [
                    QuantHandoffLeg(
                        entity_id=lg.entity_id,
                        entity_name=lg.entity_name,
                        team_abbr=lg.team_abbr,
                        market_type=lg.market_type,
                        stat_key=lg.stat_key,
                        stat_label=lg.stat_label,
                        side="under" if lg.side == "under" else "over",
                        line=lg.line,
                        american_odds=lg.odds_american,
                        projected_mean=lg.line,
                        projected_std=max(abs(lg.line) * 0.25, 1.0),
                        weibull_hazard_pct=lg.weibull_hazard_pct,
                        shrinkage_tau_pct=lg.shrinkage_tau_pct,
                    )
                    for lg in e_legs[:6]
                ]
                title = (
                    f"{first.entity_name} {first.side.title()} {first.line} {first.stat_label}"
                    if len(e_legs) == 1
                    else f"{len(e_legs)}-Leg {first.matchup_label} Correlated Stack"
                )
                entry = PortfolioEntry(
                    entry_id=entry_id,
                    tier=first.tier,
                    bet_type=first.bet_type,
                    league_id=first.league_id,
                    game_id=first.game_id,
                    matchup_label=first.matchup_label,
                    title=title,
                    legs=leg_summaries,
                    entry_american_odds=first.entry_american_odds,
                    independent_prob=first.independent_entry_prob,
                    correlated_prob=first.correlated_entry_prob,
                    book_implied_prob=first.book_implied_prob,
                    correlation_lift_pct=first.correlation_lift_pct,
                    ev_raw_pct=first.ev_raw_pct,
                    ev_pct=first.ev_pct,
                    kelly_raw_pct=first.kelly_raw_pct,
                    recommended_stake_pct=first.recommended_stake_pct,
                    recommended_units=first.recommended_units,
                    conviction_score=first.conviction_score,
                    conviction_tier=first.conviction_tier,
                    guardrail_badge=first.guardrail_badge,
                    weather_risk_score=first.weather_risk_score,
                    guardrail_caps_applied=first.guardrail_caps_applied,
                    script_scenarios=first.script_scenarios,
                    rationale=first.rationale,
                    settlement_status=first.settlement_status,
                    clv_pct=first.clv_pct,
                    pnl_units=first.pnl_units,
                    quant_handoff=QuantHandoffPayload(
                        league_id=first.league_id,
                        game_id=first.game_id,
                        matchup_label=first.matchup_label,
                        legs=handoff_legs,
                        suggested_kelly_fraction=float(pr["kelly_fraction"]),
                        rationale=first.rationale,
                    ),
                )
                if entry.tier == "core_single":
                    core_singles.append(entry)
                elif entry.tier == "correlated_parlay":
                    correlated_parlays.append(entry)
                else:
                    asymmetric_longshots.append(entry)

            raw_atomic = _loads_json(pr.get("atomic_distribution_json"), None)
            atomic_dist = (
                AtomicPortfolioDistribution.model_validate(raw_atomic)
                if isinstance(raw_atomic, dict)
                else None
            )
            exposures = [
                GameExposure.model_validate(item)
                for item in _loads_json(pr.get("exposure_by_game_json"), [])
            ]
            portfolios.append(
                WeeklyPortfolio(
                    portfolio_id=pid,
                    league_id=pr["league_id"],
                    season=int(pr["season"]),
                    week_or_slate=pr["week_or_slate"],
                    generated_at_utc=_to_utc(pr["generated_at_utc"]),
                    bankroll_reference=float(pr["bankroll_reference"]),
                    kelly_fraction=float(pr["kelly_fraction"]),
                    allocation_profile=pr["allocation_profile"],
                    max_parlay_appearances_per_player=int(pr["max_parlay_appearances_per_player"]),
                    total_allocated_pct=float(pr["total_allocated_pct"]),
                    max_single_play_cap_pct=float(pr["max_single_play_cap_pct"]),
                    max_game_exposure_cap_pct=float(pr["max_game_exposure_cap_pct"]),
                    max_slate_exposure_cap_pct=float(pr["max_slate_exposure_cap_pct"]),
                    expected_portfolio_ev_pct=float(pr["expected_portfolio_ev_pct"]),
                    active_units=float(pr["active_units"]),
                    core_singles=core_singles,
                    correlated_parlays=correlated_parlays,
                    asymmetric_longshots=asymmetric_longshots,
                    exposure_by_game=exposures,
                    atomic_distribution=atomic_dist,
                    status=pr["status"],
                )
            )
        return portfolios

    # -------------------------------------------------------------------------
    # 11. articles
    # -------------------------------------------------------------------------

    def upsert_articles(self, articles: Sequence[ScrollytellingArticle]) -> int:
        if not articles:
            return 0
        now = datetime.now(tz=UTC)
        # Deduplicate batch (last write wins) and clear PK/UNIQUE(slug) conflicts
        # because DuckDB disallows INSERT OR REPLACE when multiple UNIQUE constraints exist.
        dedup_by_slug: dict[str, ScrollytellingArticle] = {}
        for art in articles:
            dedup_by_slug[art.slug] = art
        unique_articles = list(dedup_by_slug.values())
        for art in unique_articles:
            self._con.execute(
                "DELETE FROM articles WHERE article_id = ? OR slug = ?",
                [art.article_id, art.slug],
            )
        columns = (
            ("article_id", "VARCHAR"),
            ("slug", "VARCHAR"),
            ("league_id", "VARCHAR"),
            ("season", "INTEGER"),
            ("week_or_slate", "VARCHAR"),
            ("anomaly_id", "VARCHAR"),
            ("title", "VARCHAR"),
            ("dek", "VARCHAR"),
            ("hero_thesis", "VARCHAR"),
            ("author_persona", "VARCHAR"),
            ("reading_time_min", "INTEGER"),
            ("key_stat_badges_json", "JSON"),
            ("steps_json", "JSON"),
            ("portfolio_angle_json", "JSON"),
            ("fact_audit_json", "JSON"),
            ("generation_mode", "VARCHAR"),
            ("status", "VARCHAR"),
            ("published_at_utc", "TIMESTAMPTZ"),
            ("created_at_utc", "TIMESTAMPTZ"),
        )
        rows = [
            (
                a.article_id,
                a.slug,
                a.league_id,
                a.season,
                a.week_or_slate,
                a.anomaly_id,
                a.title,
                a.dek,
                a.hero_thesis,
                a.author_persona,
                a.reading_time_min,
                _dumps_json([b.model_dump(mode="json") for b in a.key_stat_badges]),
                _dumps_json([s.model_dump(mode="json") for s in a.steps]),
                _dumps_json(a.portfolio_angle.model_dump(mode="json")),
                _dumps_json(a.fact_audit.model_dump(mode="json")),
                a.generation_mode,
                a.status,
                _to_utc(a.published_at_utc),
                now,
            )
            for a in unique_articles
        ]
        col_names = ", ".join(name for name, _ in columns)
        select_exprs = ", ".join(f"CAST(unnest(?) AS {sql_type})" for _, sql_type in columns)
        col_lists: list[list[Any]] = [list(col) for col in zip(*rows, strict=True)]
        self._con.execute(
            f"INSERT INTO articles ({col_names}) SELECT {select_exprs}",
            col_lists,
        )
        return len(rows)

    def _row_to_article(self, r: dict[str, Any]) -> ScrollytellingArticle:
        return ScrollytellingArticle(
            article_id=r["article_id"],
            slug=r["slug"],
            league_id=r["league_id"],
            season=int(r["season"]),
            week_or_slate=r["week_or_slate"],
            anomaly_id=r["anomaly_id"],
            title=r["title"],
            dek=r["dek"],
            hero_thesis=r["hero_thesis"],
            author_persona=r["author_persona"],
            reading_time_min=int(r["reading_time_min"]),
            key_stat_badges=[
                KeyStatBadge.model_validate(item)
                for item in _loads_json(r.get("key_stat_badges_json"), [])
            ],
            steps=[
                NarrativeStep.model_validate(item) for item in _loads_json(r.get("steps_json"), [])
            ],
            portfolio_angle=PortfolioAngle.model_validate(
                _loads_json(r.get("portfolio_angle_json"), {})
            ),
            fact_audit=FactAuditResult.model_validate(_loads_json(r.get("fact_audit_json"), {})),
            generation_mode=r["generation_mode"],
            status=r["status"],
            published_at_utc=_to_utc(r["published_at_utc"]),
        )

    def list_articles(
        self,
        league_id: SportFilter = "all",
        status: ContentStatus | None = "published",
        limit: int = 20,
    ) -> list[ScrollytellingArticle]:
        clauses: list[str] = []
        params: list[Any] = []
        if league_id != "all":
            clauses.append("league_id = ?")
            params.append(league_id)
        if status is not None:
            clauses.append("status = ?")
            params.append(status)
        where_sql = f" WHERE {' AND '.join(clauses)}" if clauses else ""
        params.append(int(limit))
        rows = _fetch_dicts(
            self._con,
            (
                f"SELECT * FROM articles{where_sql} "
                "ORDER BY published_at_utc DESC, article_id ASC LIMIT ?"
            ),
            params,
        )
        return [self._row_to_article(r) for r in rows]

    def get_article_by_slug(self, slug: str) -> ScrollytellingArticle | None:
        rows = _fetch_dicts(self._con, "SELECT * FROM articles WHERE slug = ?", (slug,))
        if not rows:
            return None
        return self._row_to_article(rows[0])

    # -------------------------------------------------------------------------
    # 12. swipe_cards
    # -------------------------------------------------------------------------

    def upsert_swipe_cards(self, cards: Sequence[SwipeCard]) -> int:
        columns = (
            ("card_id", "VARCHAR"),
            ("league_id", "VARCHAR"),
            ("season", "INTEGER"),
            ("week_or_slate", "VARCHAR"),
            ("category", "VARCHAR"),
            ("anomaly_id", "VARCHAR"),
            ("game_id", "VARCHAR"),
            ("entity_id", "VARCHAR"),
            ("entity_name", "VARCHAR"),
            ("team_abbr", "VARCHAR"),
            ("hero_stat", "VARCHAR"),
            ("hero_stat_label", "VARCHAR"),
            ("delta_pill", "VARCHAR"),
            ("delta_direction", "VARCHAR"),
            ("headline", "VARCHAR"),
            ("sharp_take", "VARCHAR"),
            ("sparkline_json", "JSON"),
            ("confidence_score", "DOUBLE"),
            ("ev_pct", "DOUBLE"),
            ("correlation_lift_pct", "DOUBLE"),
            ("quant_handoff_json", "JSON"),
            ("fact_audit_json", "JSON"),
            ("generation_mode", "VARCHAR"),
            ("status", "VARCHAR"),
            ("created_at_utc", "TIMESTAMPTZ"),
        )
        rows = [
            (
                c.card_id,
                c.league_id,
                c.season,
                c.week_or_slate,
                c.category,
                c.anomaly_id,
                c.game_id,
                c.entity_id,
                c.entity_name,
                c.team_abbr,
                c.hero_stat,
                c.hero_stat_label,
                c.delta_pill,
                c.delta_direction,
                c.headline,
                c.sharp_take,
                _dumps_json([pt.model_dump(mode="json") for pt in c.sparkline_series]),
                _ensure_finite(c.confidence_score, "confidence_score"),
                _ensure_finite(c.ev_pct, "ev_pct"),
                _ensure_finite_opt(c.correlation_lift_pct, "correlation_lift_pct"),
                _dumps_json(c.quant_handoff.model_dump(mode="json")),
                _dumps_json(c.fact_audit.model_dump(mode="json")),
                c.generation_mode,
                c.status,
                _to_utc(c.created_at_utc),
            )
            for c in cards
        ]
        return _bulk_unnest_upsert(self._con, "swipe_cards", columns, rows)

    def list_swipe_cards(
        self,
        league_id: SportFilter = "all",
        category: SwipeCardCategory | None = None,
        status: ContentStatus | None = "published",
        limit: int = 30,
    ) -> list[SwipeCard]:
        clauses: list[str] = []
        params: list[Any] = []
        if league_id != "all":
            clauses.append("league_id = ?")
            params.append(league_id)
        if category is not None:
            clauses.append("category = ?")
            params.append(category)
        if status is not None:
            clauses.append("status = ?")
            params.append(status)
        where_sql = f" WHERE {' AND '.join(clauses)}" if clauses else ""
        params.append(int(limit))
        rows = _fetch_dicts(
            self._con,
            (
                f"SELECT * FROM swipe_cards{where_sql} "
                "ORDER BY confidence_score DESC, card_id ASC LIMIT ?"
            ),
            params,
        )
        return [
            SwipeCard(
                card_id=r["card_id"],
                league_id=r["league_id"],
                season=int(r["season"]),
                week_or_slate=r["week_or_slate"],
                category=r["category"],
                anomaly_id=r.get("anomaly_id"),
                game_id=r["game_id"],
                entity_id=r["entity_id"],
                entity_name=r["entity_name"],
                team_abbr=r["team_abbr"],
                hero_stat=r["hero_stat"],
                hero_stat_label=r["hero_stat_label"],
                delta_pill=r["delta_pill"],
                delta_direction=r["delta_direction"],
                headline=r["headline"],
                sharp_take=r["sharp_take"],
                sparkline_series=[
                    SparklinePoint.model_validate(item)
                    for item in _loads_json(r.get("sparkline_json"), [])
                ],
                confidence_score=float(r["confidence_score"]),
                ev_pct=float(r["ev_pct"]),
                correlation_lift_pct=(
                    float(r["correlation_lift_pct"])
                    if r.get("correlation_lift_pct") is not None
                    else None
                ),
                quant_handoff=QuantHandoffPayload.model_validate(
                    _loads_json(r.get("quant_handoff_json"), {})
                ),
                fact_audit=FactAuditResult.model_validate(
                    _loads_json(r.get("fact_audit_json"), {})
                ),
                generation_mode=r["generation_mode"],
                status=r["status"],
                created_at_utc=_to_utc(r["created_at_utc"]),
            )
            for r in rows
        ]

    # -------------------------------------------------------------------------
    # 13. pipeline_runs
    # -------------------------------------------------------------------------

    def upsert_pipeline_runs(self, runs: Sequence[PipelineRunLog]) -> int:
        columns = (
            ("run_id", "VARCHAR"),
            ("league_scope", "VARCHAR"),
            ("mode", "VARCHAR"),
            ("triggered_by", "VARCHAR"),
            ("started_at_utc", "TIMESTAMPTZ"),
            ("finished_at_utc", "TIMESTAMPTZ"),
            ("duration_ms", "INTEGER"),
            ("status", "VARCHAR"),
            ("stages_json", "JSON"),
            ("records_ingested", "INTEGER"),
            ("picks_graded", "INTEGER"),
            ("portfolios_built", "INTEGER"),
            ("anomalies_detected", "INTEGER"),
            ("articles_published", "INTEGER"),
            ("cards_published", "INTEGER"),
            ("fact_audit_pass_rate", "DOUBLE"),
            ("error_message", "VARCHAR"),
        )
        rows = [
            (
                run.run_id,
                run.league_scope,
                run.mode,
                run.triggered_by,
                _to_utc(run.started_at_utc),
                _to_utc_opt(run.finished_at_utc),
                run.duration_ms,
                run.status,
                _dumps_json([st.model_dump(mode="json") for st in run.stages]),
                run.records_ingested,
                run.picks_graded,
                run.portfolios_built,
                run.anomalies_detected,
                run.articles_published,
                run.cards_published,
                _ensure_finite(run.fact_audit_pass_rate, "fact_audit_pass_rate"),
                run.error_message,
            )
            for run in runs
        ]
        return _bulk_unnest_upsert(self._con, "pipeline_runs", columns, rows)

    def upsert_pipeline_run(self, run: PipelineRunLog) -> int:
        return self.upsert_pipeline_runs([run])

    def list_pipeline_runs(
        self,
        limit: int = 20,
        mode: PipelineMode | None = None,
    ) -> list[PipelineRunLog]:
        clauses: list[str] = []
        params: list[Any] = []
        if mode is not None:
            clauses.append("mode = ?")
            params.append(mode)
        where_sql = f" WHERE {' AND '.join(clauses)}" if clauses else ""
        params.append(int(limit))
        rows = _fetch_dicts(
            self._con,
            f"SELECT * FROM pipeline_runs{where_sql} ORDER BY started_at_utc DESC LIMIT ?",
            params,
        )
        return [
            PipelineRunLog(
                run_id=r["run_id"],
                league_scope=r["league_scope"],
                mode=r["mode"],
                triggered_by=r["triggered_by"],
                started_at_utc=_to_utc(r["started_at_utc"]),
                finished_at_utc=_to_utc_opt(r.get("finished_at_utc")),
                duration_ms=int(r["duration_ms"]),
                status=r["status"],
                stages=[
                    PipelineStageMetric.model_validate(item)
                    for item in _loads_json(r.get("stages_json"), [])
                ],
                records_ingested=int(r["records_ingested"]),
                picks_graded=int(r["picks_graded"]),
                portfolios_built=int(r["portfolios_built"]),
                anomalies_detected=int(r["anomalies_detected"]),
                articles_published=int(r["articles_published"]),
                cards_published=int(r["cards_published"]),
                fact_audit_pass_rate=float(r["fact_audit_pass_rate"]),
                error_message=r.get("error_message"),
            )
            for r in rows
        ]

    # -------------------------------------------------------------------------
    # Warehouse Introspection & Telemetry Helpers
    # -------------------------------------------------------------------------

    def get_table_counts(self) -> dict[str, int]:
        """Return exact row counts for all 13 warehouse tables."""
        counts: dict[str, int] = {}
        for table in ALL_TABLES:
            row = self._con.execute(f"SELECT COUNT(*) FROM {table}").fetchone()
            counts[table] = int(row[0]) if row is not None else 0
        return counts

    def get_league_freshness(self) -> list[LeagueFreshness]:
        """Return per-league row counts and latest refresh timestamps."""
        freshness: list[LeagueFreshness] = []
        for lg in LEAGUE_IDS:
            games_row = self._con.execute(
                "SELECT COUNT(*), MAX(updated_at) FROM games WHERE league_id = ?",
                [lg],
            ).fetchone()
            pstats_row = self._con.execute(
                "SELECT COUNT(*) FROM player_game_stats WHERE league_id = ?",
                [lg],
            ).fetchone()
            odds_row = self._con.execute(
                "SELECT COUNT(*) FROM odds_snapshots WHERE league_id = ?",
                [lg],
            ).fetchone()
            anom_row = self._con.execute(
                "SELECT COUNT(*) FROM anomalies WHERE league_id = ?",
                [lg],
            ).fetchone()
            art_row = self._con.execute(
                "SELECT COUNT(*) FROM articles WHERE league_id = ? AND status = 'published'",
                [lg],
            ).fetchone()
            card_row = self._con.execute(
                "SELECT COUNT(*) FROM swipe_cards WHERE league_id = ? AND status = 'published'",
                [lg],
            ).fetchone()
            last_ts = games_row[1] if games_row is not None else None
            freshness.append(
                LeagueFreshness(
                    league_id=lg,
                    games_count=int(games_row[0]) if games_row is not None else 0,
                    player_stats_count=int(pstats_row[0]) if pstats_row is not None else 0,
                    odds_snapshots_count=int(odds_row[0]) if odds_row is not None else 0,
                    anomalies_count=int(anom_row[0]) if anom_row is not None else 0,
                    articles_published=int(art_row[0]) if art_row is not None else 0,
                    cards_published=int(card_row[0]) if card_row is not None else 0,
                    last_updated_utc=_to_utc_opt(last_ts),
                )
            )
        return freshness
