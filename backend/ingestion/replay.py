"""Deterministic multi-sport replay & unified ingestion orchestrator for TugDaddyBets v2.0.

Provides ``run_ingestion(con, sport, mode, seed)`` covering NFL, NBA, MLB, and NHL:
- ``mode='replay'``: Seeded (``np.random.default_rng(seed)``) multi-week/slate engine
  with correlated game-script multivariate draws, 0-100 ``GameWeatherTelemetry``,
  planted anomalies (all 4 ``AnomalyType`` classes per league), historical settled
  slates spanning Weeks 1-14+, active scheduled slates, and zero-game / OUT edge cases.
- ``mode='auto'``: Attempts live sport connectors first and falls back cleanly to
  deterministic replay whenever optional libraries, network, or in-season slates are
  unavailable.
- ``mode='live'``: Runs live sport connectors directly.
"""

from __future__ import annotations

import logging
import math
import time
from collections import defaultdict
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Literal

import duckdb
import numpy as np

from backend.db.connection import init_schema
from backend.db.parquet_store import ParquetStore
from backend.db.repository import (
    LEAGUE_IDS,
    PlayerRecord,
    SportsIntelRepository,
    TeamStatRow,
)
from backend.ingestion._catalog import (
    TeamSpec,
    build_league_teams_and_players,
)
from backend.ingestion.connectors import (
    CANONICAL_LEAGUES,
    ConnectorUnavailableError,
    IngestionBundle,
    compute_weather_telemetry,
    get_connector,
    weather_summary_dict,
)
from backend.ingestion.odds import (
    OddsProvider,
    SyntheticMarketMakerProvider,
    get_default_odds_provider,
)
from contracts.models import (
    ContractModel,
    GameWeatherTelemetry,
    LeagueId,
    MLBSportMetrics,
    NBASportMetrics,
    NFLSportMetrics,
    NHLSportMetrics,
    NormalizedGame,
    OddsSnapshot,
    PipelineMode,
    PlayerStatRow,
    SportFilter,
)

logger = logging.getLogger(__name__)

# Deterministic season anchor aligned with Dec 2026 active slates
_SEASON_YEAR = 2026
_ACTIVE_SLATE_ANCHOR_UTC: dict[LeagueId, datetime] = {
    "nfl": datetime(2026, 12, 27, 18, 0, tzinfo=UTC),
    "nba": datetime(2026, 12, 26, 0, 30, tzinfo=UTC),
    "mlb": datetime(2026, 12, 26, 20, 10, tzinfo=UTC),
    "nhl": datetime(2026, 12, 26, 0, 0, tzinfo=UTC),
}

_HISTORICAL_ROUNDS: dict[LeagueId, int] = {
    "nfl": 14,  # Completed Weeks 1..14 + Active Week 15
    "nba": 12,  # Completed Slates 1..12 + Active Slate 13
    "mlb": 12,  # Completed Slates 1..12 + Active Slate 13
    "nhl": 12,  # Completed Slates 1..12 + Active Slate 13
}

_ACTIVE_SLATE_MATCHUPS: dict[LeagueId, tuple[tuple[str, str], ...]] = {
    # (away_abbr, home_abbr)
    "nfl": (("DEN", "DET"), ("KC", "BUF"), ("CIN", "MIN"), ("BAL", "SF")),
    "nba": (("LAL", "IND"), ("DAL", "OKC"), ("MIN", "DEN"), ("NYK", "BOS")),
    "mlb": (("LAD", "COL"), ("NYY", "CHC"), ("ATL", "PHI"), ("ARI", "HOU")),
    "nhl": (("VGK", "CAR"), ("DAL", "EDM"), ("NYR", "TOR"), ("FLA", "COL")),
}

_LEAGUE_SEED_OFFSET: dict[LeagueId, int] = {
    "nfl": 1009,
    "nba": 2017,
    "mlb": 3023,
    "nhl": 4027,
}


class IngestionResult(ContractModel):
    """Structured telemetry summary returned by ``run_ingestion``."""

    sport: SportFilter
    mode: PipelineMode
    seed: int
    leagues_ingested: list[LeagueId]
    mode_by_league: dict[str, str]
    games_ingested: int
    player_stats_ingested: int
    team_stats_ingested: int
    odds_snapshots_ingested: int
    records_ingested: int
    parquet_files_written: list[str]
    table_counts: dict[str, int]
    duration_ms: int


def _round_robin_pairs(team_abbrs: list[str], round_idx: int) -> list[tuple[str, str]]:
    """Generate 4 (away, home) pairings for an 8-team Berger round-robin round."""
    n = len(team_abbrs)
    cycle = round_idx % (n - 1)
    flip_home = (round_idx // (n - 1)) % 2 == 1
    fixed = team_abbrs[0]
    rotating = team_abbrs[1:]
    rotated = rotating[cycle:] + rotating[:cycle]
    order = [fixed, *rotated]

    pairs: list[tuple[str, str]] = []
    for i in range(n // 2):
        a = order[i]
        b = order[n - 1 - i]
        if (i + round_idx + (1 if flip_home else 0)) % 2 == 0:
            pairs.append((a, b))
        else:
            pairs.append((b, a))
    return pairs


def _clamp_nonneg(val: float, decimals: int = 2) -> float:
    return round(max(0.0, val), decimals)


def _build_game_weather(
    *,
    league_id: LeagueId,
    home_spec: TeamSpec,
    round_num: int,
    is_active: bool,
    rng: np.random.Generator,
) -> GameWeatherTelemetry:
    """Create realistic weather telemetry including high-wind outdoor games & domes."""
    if league_id in ("nba", "nhl"):
        return compute_weather_telemetry(league_id=league_id, roof_type="dome")

    if home_spec.is_dome:
        roof: Literal["dome", "retractable_closed", "outdoor"] = (
            "retractable_closed" if home_spec.is_retractable else "dome"
        )
        return compute_weather_telemetry(league_id=league_id, roof_type=roof)

    # Plant dramatic outdoor weather risk on active BUF (NFL) & CHC (MLB) plus historical games
    if league_id == "nfl" and home_spec.abbr == "BUF" and (is_active or round_num in (6, 10, 13)):
        return compute_weather_telemetry(
            league_id="nfl",
            roof_type="outdoor",
            temp_f=24.0 if is_active else float(rng.uniform(22.0, 35.0)),
            wind_mph=23.5 if is_active else float(rng.uniform(18.5, 25.0)),
            gust_mph=34.0 if is_active else float(rng.uniform(27.0, 36.0)),
            precip_pct=55.0 if is_active else float(rng.uniform(35.0, 65.0)),
            condition="Lake-Effect Snow & Crosswinds",
        )

    if league_id == "mlb" and home_spec.abbr == "CHC" and (is_active or round_num in (4, 9)):
        return compute_weather_telemetry(
            league_id="mlb",
            roof_type="outdoor",
            temp_f=58.0 if is_active else float(rng.uniform(52.0, 68.0)),
            wind_mph=21.5 if is_active else float(rng.uniform(16.5, 22.0)),
            gust_mph=30.5 if is_active else float(rng.uniform(24.0, 31.0)),
            precip_pct=22.0 if is_active else float(rng.uniform(10.0, 35.0)),
            condition="Gusty Wrigley Crosswinds",
        )

    if league_id == "nfl":
        seasonal_temp = max(28.0, 74.0 - round_num * 2.6 + float(rng.normal(0.0, 6.0)))
        wind = max(
            2.0, float(rng.normal(8.5 if home_spec.abbr in ("KC", "BUF", "DEN") else 5.5, 3.8))
        )
        precip = max(0.0, min(80.0, float(rng.normal(12.0, 14.0))))
        return compute_weather_telemetry(
            league_id="nfl",
            roof_type="outdoor",
            temp_f=seasonal_temp,
            wind_mph=wind,
            gust_mph=wind + max(2.0, float(rng.uniform(2.0, 8.0))),
            precip_pct=precip,
        )

    # MLB outdoor baseline
    temp = float(rng.uniform(62.0, 86.0))
    wind = max(2.0, float(rng.normal(7.5, 3.0)))
    precip = max(0.0, min(40.0, float(rng.normal(8.0, 9.0))))
    return compute_weather_telemetry(
        league_id="mlb",
        roof_type="outdoor",
        temp_f=temp,
        wind_mph=wind,
        gust_mph=wind + float(rng.uniform(2.0, 6.0)),
        precip_pct=precip,
    )


# =============================================================================
# Per-League Correlated Multivariate Replay Generators
# =============================================================================


def _generate_nfl_replay(
    seed: int,
) -> tuple[IngestionBundle, dict[str, dict[str, float]], dict[str, float]]:
    rng = np.random.default_rng(seed + _LEAGUE_SEED_OFFSET["nfl"])
    teams, players, spec_by_tid, spec_by_pid = build_league_teams_and_players("nfl")
    team_by_abbr = {t.abbreviation: t for t in teams}
    players_by_tid: dict[str, list[PlayerRecord]] = defaultdict(list)
    for p in players:
        players_by_tid[p.team_id].append(p)

    team_ratings = {
        tid: spec.off_rating_bias + 0.65 * spec.def_rating_bias for tid, spec in spec_by_tid.items()
    }
    hist_weeks = _HISTORICAL_ROUNDS["nfl"]
    anchor = _ACTIVE_SLATE_ANCHOR_UTC["nfl"]
    abbrs = [t.abbreviation for t in teams]

    games: list[NormalizedGame] = []
    player_stats: list[PlayerStatRow] = []
    team_stats: list[TeamStatRow] = []
    baseline_accum: dict[str, dict[str, list[float]]] = defaultdict(lambda: defaultdict(list))

    for week in range(1, hist_weeks + 2):
        is_active = week == hist_weeks + 1
        matchups = (
            list(_ACTIVE_SLATE_MATCHUPS["nfl"])
            if is_active
            else _round_robin_pairs(abbrs, week - 1)
        )
        week_label = f"Week {week}"
        days_back = (hist_weeks + 1 - week) * 7
        base_kickoff = anchor - timedelta(days=days_back)

        for g_idx, (away_abbr, home_abbr) in enumerate(matchups):
            home_t = team_by_abbr[home_abbr]
            away_t = team_by_abbr[away_abbr]
            home_spec = spec_by_tid[home_t.team_id]
            away_spec = spec_by_tid[away_t.team_id]
            kickoff = base_kickoff + timedelta(hours=g_idx * 3)
            game_id = f"nfl_{_SEASON_YEAR}_w{week:02d}_{away_abbr.lower()}_{home_abbr.lower()}"

            telemetry = _build_game_weather(
                league_id="nfl",
                home_spec=home_spec,
                round_num=week,
                is_active=is_active,
                rng=rng,
            )

            if is_active:
                games.append(
                    NormalizedGame(
                        game_id=game_id,
                        league_id="nfl",
                        season=_SEASON_YEAR,
                        season_type="REG",
                        week_or_slate=week_label,
                        start_time_utc=kickoff,
                        status="scheduled",
                        venue=home_t.venue_name,
                        home_team_id=home_t.team_id,
                        away_team_id=away_t.team_id,
                        home_team_abbr=home_abbr,
                        away_team_abbr=away_abbr,
                        home_team_name=home_t.full_name,
                        away_team_name=away_t.full_name,
                        home_score=None,
                        away_score=None,
                        weather=weather_summary_dict(telemetry),
                        weather_telemetry=telemetry,
                        context={
                            "week": week,
                            "is_dome": home_t.is_dome,
                            "altitude_ft": home_t.altitude_ft,
                        },
                        source="replay",
                    )
                )
                continue

            # Correlated 3-factor NFL game script:
            # corr(QB pass_yds, WR1 rec_yds) ~= +0.64; corr(QB pass_yds, opp QB pass_att) ~= +0.42
            z_shootout = float(rng.normal(0.0, 1.0))
            z_home_pass = float(rng.normal(0.0, 1.0))
            z_away_pass = float(rng.normal(0.0, 1.0))
            weather_pass_mod = 1.0 + (telemetry.pass_volume_delta_pct / 100.0)
            weather_rush_mod = 1.0 + (telemetry.rush_volume_delta_pct / 100.0)
            gdate: date = kickoff.date()

            team_points: dict[str, int] = {}
            team_plays: dict[str, float] = {}
            team_epa: dict[str, float] = {}

            for is_home, team, opp_team, t_spec, opp_spec, z_tp in (
                (True, home_t, away_t, home_spec, away_spec, z_home_pass),
                (False, away_t, home_t, away_spec, home_spec, z_away_pass),
            ):
                # Offensive matchup edge: facing weak defense boosts production
                def_boost = -opp_spec.def_rating_bias * 0.04
                dome_boost = 1.04 if home_t.is_dome else 1.0
                qb_factor = 0.65 * z_shootout + 0.62 * z_tp + 0.44 * float(rng.normal())
                qb_att_factor = 0.72 * z_shootout + 0.45 * z_tp + 0.528 * float(rng.normal())
                wr1_factor = 0.45 * z_shootout + 0.56 * z_tp + 0.695 * float(rng.normal())
                te_factor = 0.32 * z_shootout + 0.38 * z_tp + 0.868 * float(rng.normal())
                wr2_factor = 0.30 * z_shootout + 0.34 * z_tp + 0.891 * float(rng.normal())
                rb_factor = -0.10 * z_shootout - 0.30 * z_tp + 0.949 * float(rng.normal())

                opp_blitz = round(
                    min(
                        46.0,
                        max(
                            18.0, 27.0 - opp_spec.def_rating_bias * 2.1 + float(rng.normal(0, 2.5))
                        ),
                    ),
                    1,
                )
                opp_man = round(
                    min(
                        50.0,
                        max(
                            16.0, 28.0 - opp_spec.def_rating_bias * 4.2 + float(rng.normal(0, 2.2))
                        ),
                    ),
                    1,
                )
                prwr = round(
                    min(
                        60.0,
                        max(
                            30.0, 42.0 + opp_spec.def_rating_bias * 3.0 + float(rng.normal(0, 2.5))
                        ),
                    ),
                    1,
                )

                tot_pass_yds = 0.0
                tot_rush_yds = 0.0
                tot_tds = 0.0
                tot_plays = 0.0

                for p in players_by_tid[team.team_id]:
                    pspec = spec_by_pid[p.player_id]
                    # Edge cases: rookie (0 games), sparse backup, OUT after Week 8
                    if pspec.role == "rookie_zero":
                        continue
                    if pspec.role == "sparse" and week not in (11, 12):
                        continue
                    if pspec.role == "injured_out" and week > 8:
                        continue

                    pass_yds = 0.0
                    pass_tds = 0.0
                    pass_att = 0.0
                    rush_yds = 0.0
                    rush_att = 0.0
                    rec_yds = 0.0
                    recs = 0.0
                    targets = 0.0
                    air_yds = 0.0
                    tshare = 0.0
                    wopr = 0.0
                    cpoe = 0.0
                    epa_pp = 0.0
                    snap_pct = 84.0
                    rz_touches = 0.0

                    if p.position == "QB":
                        base_yds = (
                            248.0
                            * pspec.skill_mult
                            * dome_boost
                            * weather_pass_mod
                            * (1.0 + def_boost)
                        )
                        pass_yds = _clamp_nonneg(base_yds + 42.0 * qb_factor, 1)
                        pass_att = float(
                            max(18, round((33.5 + 4.8 * qb_att_factor) * weather_pass_mod))
                        )
                        pass_tds = float(
                            max(
                                0,
                                round(
                                    1.65 * pspec.skill_mult
                                    + 0.72 * qb_factor
                                    + float(rng.normal(0, 0.45))
                                ),
                            )
                        )
                        rush_yds = _clamp_nonneg(
                            (26.0 if team.abbreviation in ("BAL", "BUF") else 14.0)
                            + 11.0 * float(rng.normal()),
                            1,
                        )
                        rush_att = float(max(1, round(4.5 + 2.0 * float(rng.normal()))))
                        air_yds = _clamp_nonneg(pass_yds * 1.12, 1)
                        cpoe = round(2.2 * pspec.skill_mult + 3.5 * qb_factor, 2)
                        epa_pp = round(0.11 * pspec.skill_mult + 0.14 * qb_factor, 4)
                        snap_pct = 99.0
                        rz_touches = float(max(0, round(pass_tds + 1.0)))
                        tot_pass_yds += pass_yds
                        tot_tds += pass_tds
                        tot_plays += pass_att + rush_att

                    elif p.position == "RB":
                        is_lead = pspec.slot == "rb1"
                        base_rush = (
                            (76.0 if is_lead else 34.0)
                            * pspec.skill_mult
                            * weather_rush_mod
                            * (1.0 + def_boost * 0.7)
                        )
                        # Planted STREAK_OR_SPLIT_SHOCK: James Cook home/cold rushing surge
                        if p.player_id == "nfl_buf_rb1":
                            base_rush = (116.0 if is_home else 54.0) * weather_rush_mod
                        rush_yds = _clamp_nonneg(base_rush + 21.0 * rb_factor, 1)
                        rush_att = float(
                            max(
                                3,
                                round(
                                    (16.5 if is_lead else 7.5) * weather_rush_mod + 3.0 * rb_factor
                                ),
                            )
                        )
                        targets = float(
                            max(0, round((3.6 if is_lead else 1.8) + 1.1 * float(rng.normal())))
                        )
                        recs = min(targets, float(max(0, round(targets * 0.78))))
                        rec_yds = _clamp_nonneg(recs * (7.8 + float(rng.normal(0, 1.5))), 1)
                        tshare = round(min(0.24, targets / 34.0), 4)
                        wopr = round(min(0.65, 1.5 * tshare + 0.12), 4)
                        epa_pp = round(0.04 * pspec.skill_mult + 0.10 * rb_factor, 4)
                        snap_pct = 72.0 if is_lead else 31.0
                        rz_touches = float(max(0, round(2.8 if is_lead else 1.0 + 0.7 * rb_factor)))
                        tot_rush_yds += rush_yds
                        tot_tds += 1.0 if rush_yds > 85.0 else 0.0
                        tot_plays += rush_att

                    elif p.position == "WR":
                        is_wr1 = pspec.slot == "wr1"
                        is_wr2 = pspec.slot == "wr2"
                        f_use = wr1_factor if is_wr1 else wr2_factor
                        base_rec = (
                            (74.0 if is_wr1 else (48.0 if is_wr2 else 28.0))
                            * pspec.skill_mult
                            * dome_boost
                            * weather_pass_mod
                            * (1.0 + def_boost)
                        )
                        base_t = 8.8 if is_wr1 else (5.8 if is_wr2 else 3.4)
                        base_air = base_rec * 1.30

                        # Planted Z_SCORE_OUTLIER: Amon-Ra St. Brown Weeks 11-14 surge
                        rec_noise_scale = 22.0 if is_wr1 else 15.0
                        if p.player_id == "nfl_det_wr1" and week >= 11:
                            base_rec = 158.0
                            base_t = 13.5
                            base_air = 166.0
                            epa_bonus = 0.42
                            rec_noise_scale = 11.0
                        # Planted REGRESSION_DIVERGENCE: Ja'Marr Chase air yards vs rec yds
                        elif p.player_id == "nfl_cin_wr1" and week >= 11:
                            base_rec = 40.0
                            base_t = 13.0
                            base_air = 160.0
                            epa_bonus = -0.10
                            rec_noise_scale = 10.0
                        else:
                            epa_bonus = 0.0

                        rec_yds = _clamp_nonneg(base_rec + rec_noise_scale * f_use, 1)
                        targets = float(max(1, round(base_t + 2.0 * f_use)))
                        recs = min(
                            targets,
                            float(
                                max(
                                    1,
                                    round(
                                        targets
                                        * (
                                            0.50
                                            if (p.player_id == "nfl_cin_wr1" and week >= 11)
                                            else 0.69
                                        )
                                    ),
                                )
                            ),
                        )
                        air_yds = _clamp_nonneg(base_air + 18.0 * f_use, 1)
                        tshare = round(min(0.42, targets / 34.0), 4)
                        wopr = round(min(0.95, 1.5 * tshare + 0.7 * min(0.50, air_yds / 320.0)), 4)
                        epa_pp = round(0.10 * pspec.skill_mult + 0.14 * f_use + epa_bonus, 4)
                        snap_pct = 92.0 if is_wr1 else (76.0 if is_wr2 else 42.0)
                        rz_touches = float(max(0, round(1.6 + 0.6 * f_use)))

                    else:  # TE
                        base_rec = 52.0 * pspec.skill_mult * dome_boost * (1.0 + def_boost * 0.8)
                        rec_yds = _clamp_nonneg(base_rec + 16.0 * te_factor, 1)
                        targets = float(max(1, round(6.2 + 1.8 * te_factor)))
                        recs = min(targets, float(max(1, round(targets * 0.74))))
                        air_yds = _clamp_nonneg(rec_yds * 0.92, 1)
                        tshare = round(min(0.30, targets / 34.0), 4)
                        wopr = round(min(0.75, 1.5 * tshare + 0.7 * min(0.35, air_yds / 320.0)), 4)
                        epa_pp = round(0.08 * pspec.skill_mult + 0.12 * te_factor, 4)
                        snap_pct = 82.0
                        rz_touches = float(max(0, round(1.5 + 0.5 * te_factor)))

                    metrics = NFLSportMetrics(
                        epa_per_play=epa_pp,
                        cpoe=cpoe,
                        air_yards=air_yds,
                        target_share=tshare,
                        wopr=wopr,
                        snap_pct=snap_pct,
                        pass_rush_win_rate=prwr,
                        opp_blitz_rate=opp_blitz,
                        opp_man_coverage_rate=opp_man,
                        passing_yards=pass_yds,
                        passing_tds=pass_tds,
                        passing_attempts=pass_att,
                        rushing_yards=rush_yds,
                        rushing_attempts=rush_att,
                        receiving_yards=rec_yds,
                        receptions=recs,
                        targets=targets,
                        red_zone_touches=rz_touches,
                    )

                    if p.position == "QB":
                        primary, secondary, tertiary = pass_yds, pass_tds, pass_att
                        usage = min(100.0, round(pass_att / 0.60, 2))
                    elif p.position == "RB":
                        primary, secondary, tertiary = rush_yds, rec_yds, rush_att
                        usage = min(100.0, round((rush_att + targets) / 0.62, 2))
                    else:
                        primary, secondary, tertiary = rec_yds, recs, targets
                        usage = min(100.0, round(tshare * 100.0, 2))

                    fpts = round(
                        pass_yds * 0.04
                        + pass_tds * 4.0
                        + rush_yds * 0.1
                        + rec_yds * 0.1
                        + recs * 1.0
                        + rz_touches * 1.2,
                        2,
                    )
                    player_stats.append(
                        PlayerStatRow(
                            stat_id=f"{game_id}_{p.player_id}",
                            game_id=game_id,
                            player_id=p.player_id,
                            player_name=p.full_name,
                            team_id=team.team_id,
                            team_abbr=team.abbreviation,
                            opponent_team_id=opp_team.team_id,
                            opponent_abbr=opp_team.abbreviation,
                            league_id="nfl",
                            season=_SEASON_YEAR,
                            week_or_slate=week_label,
                            game_date=gdate,
                            is_home=is_home,
                            position=p.position,
                            minutes_or_snaps=round(snap_pct * 0.68, 1),
                            usage_rate=usage,
                            points_or_primary=primary,
                            secondary_stat=secondary,
                            tertiary_stat=tertiary,
                            fantasy_points=fpts,
                            sport_metrics=metrics.model_dump(mode="python"),
                            source="replay",
                        )
                    )
                    # Record Weeks 1-10 baseline so active odds lag L4 anomalies naturally
                    if week <= 10:
                        for k in (
                            "passing_yards",
                            "passing_tds",
                            "passing_attempts",
                            "rushing_yards",
                            "receiving_yards",
                            "receptions",
                        ):
                            baseline_accum[p.player_id][k].append(float(getattr(metrics, k)))

                score = max(
                    10,
                    round(
                        13.0
                        + (tot_pass_yds + tot_rush_yds) * 0.032
                        + tot_tds * 2.2
                        + t_spec.off_rating_bias * 1.2
                        - opp_spec.def_rating_bias * 1.1
                    ),
                )
                team_points[team.team_id] = score
                team_plays[team.team_id] = max(50.0, tot_plays)
                team_epa[team.team_id] = round(
                    0.08 * t_spec.off_rating_bias + 0.06 * z_shootout + 0.04 * z_tp, 4
                )

            h_score = team_points[home_t.team_id]
            a_score = team_points[away_t.team_id]
            games.append(
                NormalizedGame(
                    game_id=game_id,
                    league_id="nfl",
                    season=_SEASON_YEAR,
                    season_type="REG",
                    week_or_slate=week_label,
                    start_time_utc=kickoff,
                    status="final",
                    venue=home_t.venue_name,
                    home_team_id=home_t.team_id,
                    away_team_id=away_t.team_id,
                    home_team_abbr=home_abbr,
                    away_team_abbr=away_abbr,
                    home_team_name=home_t.full_name,
                    away_team_name=away_t.full_name,
                    home_score=h_score,
                    away_score=a_score,
                    weather=weather_summary_dict(telemetry),
                    weather_telemetry=telemetry,
                    context={
                        "week": week,
                        "is_dome": home_t.is_dome,
                        "altitude_ft": home_t.altitude_ft,
                    },
                    source="replay",
                )
            )
            for is_home, team, opp_team, pf, pa in (
                (True, home_t, away_t, h_score, a_score),
                (False, away_t, home_t, a_score, h_score),
            ):
                team_stats.append(
                    TeamStatRow(
                        team_stat_id=f"{game_id}_{team.team_id}",
                        game_id=game_id,
                        team_id=team.team_id,
                        team_abbr=team.abbreviation,
                        opponent_team_id=opp_team.team_id,
                        opponent_abbr=opp_team.abbreviation,
                        league_id="nfl",
                        season=_SEASON_YEAR,
                        week_or_slate=week_label,
                        game_date=gdate,
                        is_home=is_home,
                        points_for=float(pf),
                        points_against=float(pa),
                        pace_or_plays=team_plays[team.team_id],
                        off_efficiency=round(
                            100.0
                            + team_epa[team.team_id] * 40.0
                            + spec_by_tid[team.team_id].off_rating_bias * 2.5,
                            2,
                        ),
                        def_efficiency=round(
                            100.0
                            - spec_by_tid[team.team_id].def_rating_bias * 3.0
                            + (pa - 22.0) * 0.4,
                            2,
                        ),
                        win=pf > pa,
                        sport_metrics={
                            "epa_per_play": team_epa[team.team_id],
                            "weather_risk": telemetry.risk_score,
                        },
                        source="replay",
                    )
                )

    baselines = {
        pid: {k: float(np.mean(vals)) for k, vals in smap.items() if vals}
        for pid, smap in baseline_accum.items()
    }
    bundle = IngestionBundle(
        league=CANONICAL_LEAGUES["nfl"],
        teams=teams,
        players=players,
        games=games,
        player_stats=player_stats,
        team_stats=team_stats,
        source="replay",
    )
    return bundle, baselines, team_ratings


def _generate_nba_replay(
    seed: int,
) -> tuple[IngestionBundle, dict[str, dict[str, float]], dict[str, float]]:
    rng = np.random.default_rng(seed + _LEAGUE_SEED_OFFSET["nba"])
    teams, players, spec_by_tid, spec_by_pid = build_league_teams_and_players("nba")
    team_by_abbr = {t.abbreviation: t for t in teams}
    players_by_tid: dict[str, list[PlayerRecord]] = defaultdict(list)
    for p in players:
        players_by_tid[p.team_id].append(p)

    team_ratings = {
        tid: spec.off_rating_bias + 0.7 * spec.def_rating_bias for tid, spec in spec_by_tid.items()
    }
    hist_slates = _HISTORICAL_ROUNDS["nba"]
    anchor = _ACTIVE_SLATE_ANCHOR_UTC["nba"]
    abbrs = [t.abbreviation for t in teams]
    telemetry = compute_weather_telemetry(league_id="nba", roof_type="dome")
    w_summary = weather_summary_dict(telemetry)

    games: list[NormalizedGame] = []
    player_stats: list[PlayerStatRow] = []
    team_stats: list[TeamStatRow] = []
    baseline_accum: dict[str, dict[str, list[float]]] = defaultdict(lambda: defaultdict(list))

    for slate in range(1, hist_slates + 2):
        is_active = slate == hist_slates + 1
        matchups = (
            list(_ACTIVE_SLATE_MATCHUPS["nba"])
            if is_active
            else _round_robin_pairs(abbrs, slate - 1)
        )
        slate_label = f"Slate {slate}"
        days_back = (hist_slates + 1 - slate) * 3
        base_tip = anchor - timedelta(days=days_back)

        for g_idx, (away_abbr, home_abbr) in enumerate(matchups):
            home_t = team_by_abbr[home_abbr]
            away_t = team_by_abbr[away_abbr]
            home_spec = spec_by_tid[home_t.team_id]
            away_spec = spec_by_tid[away_t.team_id]
            tipoff = base_tip + timedelta(minutes=g_idx * 45)
            game_id = f"nba_{_SEASON_YEAR}_s{slate:02d}_{away_abbr.lower()}_{home_abbr.lower()}"

            if is_active:
                games.append(
                    NormalizedGame(
                        game_id=game_id,
                        league_id="nba",
                        season=_SEASON_YEAR,
                        season_type="REG",
                        week_or_slate=slate_label,
                        start_time_utc=tipoff,
                        status="scheduled",
                        venue=home_t.venue_name,
                        home_team_id=home_t.team_id,
                        away_team_id=away_t.team_id,
                        home_team_abbr=home_abbr,
                        away_team_abbr=away_abbr,
                        home_team_name=home_t.full_name,
                        away_team_name=away_t.full_name,
                        home_score=None,
                        away_score=None,
                        weather=w_summary,
                        weather_telemetry=telemetry,
                        context={
                            "slate": slate,
                            "altitude_ft": home_t.altitude_ft,
                            "away_is_b2b": away_abbr == "LAL",
                        },
                        source="replay",
                    )
                )
                continue

            z_pace = float(rng.normal(0.0, 1.0))
            game_pace = round(
                99.5 + (2.8 if "IND" in (home_abbr, away_abbr) else 0.0) + 3.6 * z_pace,
                2,
            )
            gdate: date = tipoff.date()
            scores: dict[str, int] = {}

            for is_home, team, opp_team, t_spec, opp_spec in (
                (True, home_t, away_t, home_spec, away_spec),
                (False, away_t, home_t, away_spec, home_spec),
            ):
                z_usg = float(rng.normal(0.0, 1.0))
                z_ast_big = float(rng.normal(0.0, 1.0))
                is_b2b = (team.abbreviation == "LAL" and slate >= 9) or (
                    slate % 5 == 0 and not is_home
                )
                rest_days = 0 if is_b2b else (2 if slate % 3 == 0 else 1)
                b2b_pen = -0.05 if is_b2b else 0.0
                off_rtg = round(
                    114.5
                    + t_spec.off_rating_bias * 2.1
                    - opp_spec.def_rating_bias * 1.6
                    + 2.5 * z_pace,
                    2,
                )
                def_rtg = round(
                    113.5 - t_spec.def_rating_bias * 2.3 + opp_spec.off_rating_bias * 1.4, 2
                )
                team_pts = 0.0

                for p in players_by_tid[team.team_id]:
                    pspec = spec_by_pid[p.player_id]
                    if pspec.role == "rookie_zero":
                        continue
                    if pspec.role == "sparse" and slate not in (10, 11):
                        continue
                    if pspec.role == "injured_out" and slate > 7:
                        continue

                    if pspec.role == "star":
                        usg_f = 0.72 * z_usg + 0.25 * z_pace + 0.65 * float(rng.normal())
                        pts_f = 0.58 * z_pace + 0.50 * z_usg + 0.64 * float(rng.normal())
                        base_usg = 31.5 * pspec.skill_mult / 1.15
                        base_pts = 26.5 * pspec.skill_mult
                        mins = round(min(41.0, max(28.0, 35.5 + float(rng.normal(0, 2.0)))), 1)
                    elif pspec.role == "secondary":
                        # Negative usage correlation with star + positive pace correlation
                        usg_f = -0.68 * z_usg + 0.25 * z_pace + 0.69 * float(rng.normal())
                        pts_f = 0.52 * z_pace - 0.42 * z_usg + 0.74 * float(rng.normal())
                        base_usg = 25.0 * pspec.skill_mult / 1.10
                        base_pts = 21.0 * pspec.skill_mult
                        mins = round(min(39.0, max(25.0, 33.5 + float(rng.normal(0, 2.0)))), 1)
                    else:
                        usg_f = 0.20 * z_pace + 0.98 * float(rng.normal())
                        pts_f = 0.42 * z_pace + 0.42 * z_ast_big + 0.80 * float(rng.normal())
                        base_usg = 17.5 * pspec.skill_mult
                        base_pts = 13.5 * pspec.skill_mult
                        mins = round(min(34.0, max(16.0, 26.5 + float(rng.normal(0, 2.5)))), 1)

                    base_reb = (
                        10.5 if p.position == "C" else (7.2 if p.position == "PF" else 4.8)
                    ) * pspec.skill_mult
                    base_ast = (
                        8.2 if p.position == "PG" else (5.5 if p.player_id == "nba_den_c1" else 3.4)
                    ) * pspec.skill_mult
                    base_pot_ast = base_ast * 1.75
                    ts_bonus = 0.0

                    # Planted Z_SCORE_OUTLIER: SGA (OKC) Slates 9-12 explosion (+3.0 sigma)
                    pts_noise_scale = 4.8
                    if p.player_id == "nba_okc_pg1" and slate >= 9:
                        base_pts = 47.5
                        base_usg = 38.0
                        ts_bonus = 0.105
                        pts_noise_scale = 2.6
                    # Planted REGRESSION_DIVERGENCE: Haliburton potential vs actual assists
                    elif p.player_id == "nba_ind_pg1" and slate >= 9:
                        base_pot_ast = 21.0
                        base_ast = 5.5
                    # Planted STREAK_OR_SPLIT_SHOCK: Nikola Jokic altitude home split
                    elif p.player_id == "nba_den_c1":
                        if is_home:
                            base_pts, base_reb, base_ast = 34.5, 14.5, 11.6
                        else:
                            base_pts, base_reb, base_ast = 22.8, 9.8, 7.2

                    usage_pct = round(min(44.0, max(10.0, base_usg + 3.4 * usg_f)), 2)
                    pts = _clamp_nonneg(base_pts * (1.0 + b2b_pen) + pts_noise_scale * pts_f, 1)
                    reb = _clamp_nonneg(
                        base_reb + 2.1 * (0.35 * z_pace + 0.94 * float(rng.normal())), 1
                    )
                    ast = _clamp_nonneg(
                        base_ast
                        + 1.8 * (0.45 * z_ast_big + 0.35 * z_pace + 0.82 * float(rng.normal())),
                        1,
                    )
                    threes = float(
                        max(
                            0,
                            round((2.6 if p.position in ("PG", "SG", "SF") else 1.2) + 1.1 * pts_f),
                        )
                    )
                    stl = float(max(0, round(1.1 + 0.7 * float(rng.normal()))))
                    blk = float(
                        max(
                            0,
                            round((1.5 if p.position == "C" else 0.5) + 0.6 * float(rng.normal())),
                        )
                    )
                    tov = float(max(0, round(2.1 + 0.9 * float(rng.normal()))))
                    fga = max(4.0, round(pts / 1.22, 1))
                    fta = max(0.0, round(pts * 0.22, 1))
                    ts_pct = round(
                        min(0.78, max(0.42, pts / max(2.0 * (fga + 0.44 * fta), 1.0) + ts_bonus)), 4
                    )
                    pot_ast = round(max(ast * 1.15, base_pot_ast + 1.5 * z_pace), 1)
                    reb_chances = round(reb * 1.65, 1)

                    metrics = NBASportMetrics(
                        usage_pct=usage_pct,
                        ts_pct=ts_pct,
                        pace=game_pace,
                        off_rating=off_rtg,
                        def_rating=def_rtg,
                        potential_assists=pot_ast,
                        rebound_chances=reb_chances,
                        rest_days=rest_days,
                        is_b2b=is_b2b,
                        points=pts,
                        rebounds=reb,
                        assists=ast,
                        threes_made=threes,
                        steals=stl,
                        blocks=blk,
                        turnovers=tov,
                        fg_attempts=fga,
                        ft_attempts=fta,
                    )
                    fpts = round(pts + 1.2 * reb + 1.5 * ast + 3.0 * stl + 3.0 * blk - tov, 2)
                    team_pts += pts
                    player_stats.append(
                        PlayerStatRow(
                            stat_id=f"{game_id}_{p.player_id}",
                            game_id=game_id,
                            player_id=p.player_id,
                            player_name=p.full_name,
                            team_id=team.team_id,
                            team_abbr=team.abbreviation,
                            opponent_team_id=opp_team.team_id,
                            opponent_abbr=opp_team.abbreviation,
                            league_id="nba",
                            season=_SEASON_YEAR,
                            week_or_slate=slate_label,
                            game_date=gdate,
                            is_home=is_home,
                            position=p.position,
                            minutes_or_snaps=mins,
                            usage_rate=usage_pct,
                            points_or_primary=pts,
                            secondary_stat=reb,
                            tertiary_stat=ast,
                            fantasy_points=fpts,
                            sport_metrics=metrics.model_dump(mode="python"),
                            source="replay",
                        )
                    )
                    if slate <= 8:
                        for k in ("points", "rebounds", "assists", "threes_made"):
                            baseline_accum[p.player_id][k].append(float(getattr(metrics, k)))

                scores[team.team_id] = max(
                    88,
                    round(
                        team_pts
                        + 14.0
                        + t_spec.off_rating_bias * 1.4
                        - opp_spec.def_rating_bias * 1.2
                    ),
                )

            h_score = scores[home_t.team_id]
            a_score = scores[away_t.team_id]
            games.append(
                NormalizedGame(
                    game_id=game_id,
                    league_id="nba",
                    season=_SEASON_YEAR,
                    season_type="REG",
                    week_or_slate=slate_label,
                    start_time_utc=tipoff,
                    status="final",
                    venue=home_t.venue_name,
                    home_team_id=home_t.team_id,
                    away_team_id=away_t.team_id,
                    home_team_abbr=home_abbr,
                    away_team_abbr=away_abbr,
                    home_team_name=home_t.full_name,
                    away_team_name=away_t.full_name,
                    home_score=h_score,
                    away_score=a_score,
                    weather=w_summary,
                    weather_telemetry=telemetry,
                    context={"slate": slate, "altitude_ft": home_t.altitude_ft, "pace": game_pace},
                    source="replay",
                )
            )
            for is_home, team, opp_team, pf, pa in (
                (True, home_t, away_t, h_score, a_score),
                (False, away_t, home_t, a_score, h_score),
            ):
                team_stats.append(
                    TeamStatRow(
                        team_stat_id=f"{game_id}_{team.team_id}",
                        game_id=game_id,
                        team_id=team.team_id,
                        team_abbr=team.abbreviation,
                        opponent_team_id=opp_team.team_id,
                        opponent_abbr=opp_team.abbreviation,
                        league_id="nba",
                        season=_SEASON_YEAR,
                        week_or_slate=slate_label,
                        game_date=gdate,
                        is_home=is_home,
                        points_for=float(pf),
                        points_against=float(pa),
                        pace_or_plays=game_pace,
                        off_efficiency=round((pf / max(game_pace, 80.0)) * 100.0, 2),
                        def_efficiency=round((pa / max(game_pace, 80.0)) * 100.0, 2),
                        win=pf > pa,
                        sport_metrics={"pace": game_pace},
                        source="replay",
                    )
                )

    baselines = {
        pid: {k: float(np.mean(vals)) for k, vals in smap.items() if vals}
        for pid, smap in baseline_accum.items()
    }
    bundle = IngestionBundle(
        league=CANONICAL_LEAGUES["nba"],
        teams=teams,
        players=players,
        games=games,
        player_stats=player_stats,
        team_stats=team_stats,
        source="replay",
    )
    return bundle, baselines, team_ratings


def _generate_mlb_replay(
    seed: int,
) -> tuple[IngestionBundle, dict[str, dict[str, float]], dict[str, float]]:
    rng = np.random.default_rng(seed + _LEAGUE_SEED_OFFSET["mlb"])
    teams, players, spec_by_tid, spec_by_pid = build_league_teams_and_players("mlb")
    team_by_abbr = {t.abbreviation: t for t in teams}
    players_by_tid: dict[str, list[PlayerRecord]] = defaultdict(list)
    for p in players:
        players_by_tid[p.team_id].append(p)

    team_ratings = {
        tid: spec.off_rating_bias + 0.75 * spec.def_rating_bias for tid, spec in spec_by_tid.items()
    }
    hist_slates = _HISTORICAL_ROUNDS["mlb"]
    anchor = _ACTIVE_SLATE_ANCHOR_UTC["mlb"]
    abbrs = [t.abbreviation for t in teams]

    games: list[NormalizedGame] = []
    player_stats: list[PlayerStatRow] = []
    team_stats: list[TeamStatRow] = []
    baseline_accum: dict[str, dict[str, list[float]]] = defaultdict(lambda: defaultdict(list))

    for slate in range(1, hist_slates + 2):
        is_active = slate == hist_slates + 1
        matchups = (
            list(_ACTIVE_SLATE_MATCHUPS["mlb"])
            if is_active
            else _round_robin_pairs(abbrs, slate - 1)
        )
        slate_label = f"Slate {slate}"
        days_back = (hist_slates + 1 - slate) * 3
        base_pitch = anchor - timedelta(days=days_back)

        for g_idx, (away_abbr, home_abbr) in enumerate(matchups):
            home_t = team_by_abbr[home_abbr]
            away_t = team_by_abbr[away_abbr]
            home_spec = spec_by_tid[home_t.team_id]
            away_spec = spec_by_tid[away_t.team_id]
            first_pitch = base_pitch + timedelta(hours=g_idx)
            game_id = f"mlb_{_SEASON_YEAR}_s{slate:02d}_{away_abbr.lower()}_{home_abbr.lower()}"

            telemetry = _build_game_weather(
                league_id="mlb",
                home_spec=home_spec,
                round_num=slate,
                is_active=is_active,
                rng=rng,
            )
            park_factor = home_spec.park_factor

            if is_active:
                games.append(
                    NormalizedGame(
                        game_id=game_id,
                        league_id="mlb",
                        season=_SEASON_YEAR,
                        season_type="REG",
                        week_or_slate=slate_label,
                        start_time_utc=first_pitch,
                        status="scheduled",
                        venue=home_t.venue_name,
                        home_team_id=home_t.team_id,
                        away_team_id=away_t.team_id,
                        home_team_abbr=home_abbr,
                        away_team_abbr=away_abbr,
                        home_team_name=home_t.full_name,
                        away_team_name=away_t.full_name,
                        home_score=None,
                        away_score=None,
                        weather=weather_summary_dict(telemetry),
                        weather_telemetry=telemetry,
                        context={
                            "slate": slate,
                            "park_factor": park_factor,
                            "altitude_ft": home_t.altitude_ft,
                        },
                        source="replay",
                    )
                )
                continue

            # Pitcher-struggle latent factors correlate barrel hitters (+) with opp pitcher ER (+)
            z_away_sp_struggle = float(rng.normal(0.0, 1.0))
            z_home_sp_struggle = float(rng.normal(0.0, 1.0))
            gdate: date = first_pitch.date()
            park_mult = park_factor / 100.0
            runs_by_tid: dict[str, int] = {}

            for is_home, team, opp_team, t_spec, opp_spec, z_opp_sp, z_own_sp in (
                (
                    True,
                    home_t,
                    away_t,
                    home_spec,
                    away_spec,
                    z_away_sp_struggle,
                    z_home_sp_struggle,
                ),
                (
                    False,
                    away_t,
                    home_t,
                    away_spec,
                    home_spec,
                    z_home_sp_struggle,
                    z_away_sp_struggle,
                ),
            ):
                team_runs = 0.0
                for p in players_by_tid[team.team_id]:
                    pspec = spec_by_pid[p.player_id]
                    if pspec.role == "rookie_zero":
                        continue
                    if pspec.role == "sparse" and slate not in (10, 11):
                        continue
                    if pspec.role == "injured_out" and slate > 7:
                        continue

                    if p.position == "SP":
                        sp_f = 0.78 * z_own_sp + 0.62 * float(rng.normal())
                        stuff_base = (
                            83.0 if team.abbreviation == "COL" else 104.0 * pspec.skill_mult
                        )
                        stuff_plus = round(min(135.0, max(72.0, stuff_base - 4.0 * sp_f)), 1)
                        whiff_pct = round(
                            min(
                                44.0,
                                max(
                                    12.0,
                                    (
                                        15.5
                                        if team.abbreviation == "COL"
                                        else 28.0 * pspec.skill_mult
                                    )
                                    - 3.5 * sp_f,
                                ),
                            ),
                            1,
                        )
                        er = float(
                            max(
                                0,
                                round((2.6 * park_mult / max(pspec.skill_mult, 0.7)) + 1.45 * sp_f),
                            )
                        )
                        ip = round(min(8.0, max(3.0, 6.1 * pspec.skill_mult - 0.85 * sp_f)), 1)
                        pk = float(max(1, round(6.6 * pspec.skill_mult - 1.35 * sp_f)))
                        metrics = MLBSportMetrics(
                            exit_velocity=round(88.5 + 1.8 * sp_f, 1),
                            barrel_pct=round(max(2.0, 8.2 + 2.4 * sp_f), 1),
                            xba=round(min(0.360, max(0.170, 0.235 + 0.028 * sp_f)), 3),
                            xwoba=round(min(0.450, max(0.230, 0.305 + 0.036 * sp_f)), 3),
                            stuff_plus=stuff_plus,
                            whiff_pct=whiff_pct,
                            pitch_mix="4-Seam/Slider/Sweeper",
                            park_factor=park_factor,
                            handedness_split="LHP" if pspec.handedness == "L" else "RHP",
                            hits=0.0,
                            total_bases=0.0,
                            home_runs=0.0,
                            rbis=0.0,
                            strikeouts=0.0,
                            walks=float(max(0, round(2.0 + 0.8 * sp_f))),
                            innings_pitched=ip,
                            earned_runs=er,
                            pitcher_strikeouts=pk,
                        )
                        player_stats.append(
                            PlayerStatRow(
                                stat_id=f"{game_id}_{p.player_id}",
                                game_id=game_id,
                                player_id=p.player_id,
                                player_name=p.full_name,
                                team_id=team.team_id,
                                team_abbr=team.abbreviation,
                                opponent_team_id=opp_team.team_id,
                                opponent_abbr=opp_team.abbreviation,
                                league_id="mlb",
                                season=_SEASON_YEAR,
                                week_or_slate=slate_label,
                                game_date=gdate,
                                is_home=is_home,
                                position="SP",
                                minutes_or_snaps=round(ip * 15.6, 1),
                                usage_rate=min(100.0, whiff_pct),
                                points_or_primary=pk,
                                secondary_stat=ip,
                                tertiary_stat=er,
                                fantasy_points=round(pk * 2.0 + ip * 2.25 - er * 2.0, 2),
                                sport_metrics=metrics.model_dump(mode="python"),
                                source="replay",
                            )
                        )
                        if slate <= 8:
                            for k in ("pitcher_strikeouts", "earned_runs"):
                                baseline_accum[p.player_id][k].append(float(getattr(metrics, k)))
                        continue

                    # Hitter correlated positively with opposing SP struggle
                    hit_f = 0.68 * z_opp_sp + 0.73 * float(rng.normal())
                    base_tb = (
                        1.95
                        * pspec.skill_mult
                        * park_mult
                        * (1.0 - opp_spec.def_rating_bias * 0.04)
                    )
                    base_ev = 90.2 + (pspec.skill_mult - 1.0) * 14.0
                    base_barrel = 11.5 * pspec.skill_mult
                    base_xwoba = 0.340 * pspec.skill_mult
                    base_xba = 0.262 * pspec.skill_mult

                    # Planted Z_SCORE_OUTLIER: Shohei Ohtani Slates 9-12 surge (+3.1 sigma)
                    tb_noise_scale = 1.35
                    if p.player_id == "mlb_lad_dh1" and slate >= 9:
                        base_tb = 6.2
                        base_ev = 98.2
                        base_barrel = 29.5
                        base_xwoba = 0.510
                        tb_noise_scale = 0.85
                    # Planted REGRESSION_DIVERGENCE: Aaron Judge xwOBA/barrels vs L4 hits
                    elif p.player_id == "mlb_nyy_of1" and slate >= 9:
                        base_tb = 0.35
                        base_ev = 96.8
                        base_barrel = 26.0
                        base_xwoba = 0.478
                        base_xba = 0.322
                        tb_noise_scale = 0.5
                    # Planted STREAK_OR_SPLIT_SHOCK: Bryce Harper (PHI) home split surge
                    elif p.player_id == "mlb_phi_1b1":
                        base_tb = 4.3 if is_home else 0.95
                        base_barrel = 22.5 if is_home else 8.8

                    tb = float(max(0, round(base_tb + tb_noise_scale * hit_f)))
                    hits = float(
                        min(int(tb), max(0, round((tb * 0.58) + 0.35 * float(rng.normal()))))
                    )
                    hrs = 1.0 if tb >= 4.0 and (p.player_id != "mlb_nyy_of1" or slate < 9) else 0.0
                    rbis = float(max(0, round(tb * 0.42 + hrs * 0.8 + 0.3 * hit_f)))
                    so = float(max(0, round(1.0 - 0.35 * hit_f + 0.45 * float(rng.normal()))))
                    bb = float(max(0, round(0.6 + 0.3 * hit_f + 0.35 * float(rng.normal()))))
                    ev = round(min(104.0, max(81.0, base_ev + 2.2 * hit_f)), 1)
                    barrel = round(min(40.0, max(1.0, base_barrel + 3.2 * hit_f)), 1)
                    xwoba = round(min(0.580, max(0.210, base_xwoba + 0.032 * hit_f)), 3)
                    xba = round(min(0.420, max(0.160, base_xba + 0.022 * hit_f)), 3)
                    team_runs += rbis * 0.65 + hrs * 0.4

                    metrics = MLBSportMetrics(
                        exit_velocity=ev,
                        barrel_pct=barrel,
                        xba=xba,
                        xwoba=xwoba,
                        stuff_plus=100.0,
                        whiff_pct=round(max(10.0, 23.0 - 2.0 * hit_f), 1),
                        pitch_mix="vs_RHP" if slate % 2 == 0 else "vs_LHP",
                        park_factor=park_factor,
                        handedness_split="RHP" if slate % 2 == 0 else "LHP",
                        hits=hits,
                        total_bases=tb,
                        home_runs=hrs,
                        rbis=rbis,
                        strikeouts=so,
                        walks=bb,
                        innings_pitched=0.0,
                        earned_runs=0.0,
                        pitcher_strikeouts=0.0,
                    )
                    player_stats.append(
                        PlayerStatRow(
                            stat_id=f"{game_id}_{p.player_id}",
                            game_id=game_id,
                            player_id=p.player_id,
                            player_name=p.full_name,
                            team_id=team.team_id,
                            team_abbr=team.abbreviation,
                            opponent_team_id=opp_team.team_id,
                            opponent_abbr=opp_team.abbreviation,
                            league_id="mlb",
                            season=_SEASON_YEAR,
                            week_or_slate=slate_label,
                            game_date=gdate,
                            is_home=is_home,
                            position=p.position,
                            minutes_or_snaps=4.0,
                            usage_rate=min(100.0, barrel),
                            points_or_primary=tb,
                            secondary_stat=hits,
                            tertiary_stat=rbis,
                            fantasy_points=round(tb * 2.5 + rbis * 2.0 + bb * 2.0 - so * 0.5, 2),
                            sport_metrics=metrics.model_dump(mode="python"),
                            source="replay",
                        )
                    )
                    if slate <= 8:
                        for k in ("total_bases", "hits"):
                            baseline_accum[p.player_id][k].append(float(getattr(metrics, k)))

                runs_by_tid[team.team_id] = max(
                    1, round(team_runs + 1.5 + t_spec.off_rating_bias * 0.35)
                )

            h_score = runs_by_tid[home_t.team_id]
            a_score = runs_by_tid[away_t.team_id]
            if h_score == a_score:
                h_score += 1  # No ties in MLB
            games.append(
                NormalizedGame(
                    game_id=game_id,
                    league_id="mlb",
                    season=_SEASON_YEAR,
                    season_type="REG",
                    week_or_slate=slate_label,
                    start_time_utc=first_pitch,
                    status="final",
                    venue=home_t.venue_name,
                    home_team_id=home_t.team_id,
                    away_team_id=away_t.team_id,
                    home_team_abbr=home_abbr,
                    away_team_abbr=away_abbr,
                    home_team_name=home_t.full_name,
                    away_team_name=away_t.full_name,
                    home_score=h_score,
                    away_score=a_score,
                    weather=weather_summary_dict(telemetry),
                    weather_telemetry=telemetry,
                    context={
                        "slate": slate,
                        "park_factor": park_factor,
                        "altitude_ft": home_t.altitude_ft,
                    },
                    source="replay",
                )
            )
            for is_home, team, opp_team, pf, pa in (
                (True, home_t, away_t, h_score, a_score),
                (False, away_t, home_t, a_score, h_score),
            ):
                team_stats.append(
                    TeamStatRow(
                        team_stat_id=f"{game_id}_{team.team_id}",
                        game_id=game_id,
                        team_id=team.team_id,
                        team_abbr=team.abbreviation,
                        opponent_team_id=opp_team.team_id,
                        opponent_abbr=opp_team.abbreviation,
                        league_id="mlb",
                        season=_SEASON_YEAR,
                        week_or_slate=slate_label,
                        game_date=gdate,
                        is_home=is_home,
                        points_for=float(pf),
                        points_against=float(pa),
                        pace_or_plays=9.0,
                        off_efficiency=round(float(pf) * (100.0 / park_factor) * 20.0, 2),
                        def_efficiency=round(float(pa) * (100.0 / park_factor) * 20.0, 2),
                        win=pf > pa,
                        sport_metrics={
                            "park_factor": park_factor,
                            "weather_risk": telemetry.risk_score,
                        },
                        source="replay",
                    )
                )

    baselines = {
        pid: {k: float(np.mean(vals)) for k, vals in smap.items() if vals}
        for pid, smap in baseline_accum.items()
    }
    bundle = IngestionBundle(
        league=CANONICAL_LEAGUES["mlb"],
        teams=teams,
        players=players,
        games=games,
        player_stats=player_stats,
        team_stats=team_stats,
        source="replay",
    )
    return bundle, baselines, team_ratings


def _generate_nhl_replay(
    seed: int,
) -> tuple[IngestionBundle, dict[str, dict[str, float]], dict[str, float]]:
    rng = np.random.default_rng(seed + _LEAGUE_SEED_OFFSET["nhl"])
    teams, players, spec_by_tid, spec_by_pid = build_league_teams_and_players("nhl")
    team_by_abbr = {t.abbreviation: t for t in teams}
    players_by_tid: dict[str, list[PlayerRecord]] = defaultdict(list)
    for p in players:
        players_by_tid[p.team_id].append(p)

    team_ratings = {
        tid: spec.off_rating_bias + 0.7 * spec.def_rating_bias for tid, spec in spec_by_tid.items()
    }
    hist_slates = _HISTORICAL_ROUNDS["nhl"]
    anchor = _ACTIVE_SLATE_ANCHOR_UTC["nhl"]
    abbrs = [t.abbreviation for t in teams]
    telemetry = compute_weather_telemetry(league_id="nhl", roof_type="dome")
    w_summary = weather_summary_dict(telemetry)

    games: list[NormalizedGame] = []
    player_stats: list[PlayerStatRow] = []
    team_stats: list[TeamStatRow] = []
    baseline_accum: dict[str, dict[str, list[float]]] = defaultdict(lambda: defaultdict(list))

    for slate in range(1, hist_slates + 2):
        is_active = slate == hist_slates + 1
        matchups = (
            list(_ACTIVE_SLATE_MATCHUPS["nhl"])
            if is_active
            else _round_robin_pairs(abbrs, slate - 1)
        )
        slate_label = f"Slate {slate}"
        days_back = (hist_slates + 1 - slate) * 3
        base_puck = anchor - timedelta(days=days_back)

        for g_idx, (away_abbr, home_abbr) in enumerate(matchups):
            home_t = team_by_abbr[home_abbr]
            away_t = team_by_abbr[away_abbr]
            home_spec = spec_by_tid[home_t.team_id]
            away_spec = spec_by_tid[away_t.team_id]
            puck_drop = base_puck + timedelta(minutes=g_idx * 45)
            game_id = f"nhl_{_SEASON_YEAR}_s{slate:02d}_{away_abbr.lower()}_{home_abbr.lower()}"

            if is_active:
                games.append(
                    NormalizedGame(
                        game_id=game_id,
                        league_id="nhl",
                        season=_SEASON_YEAR,
                        season_type="REG",
                        week_or_slate=slate_label,
                        start_time_utc=puck_drop,
                        status="scheduled",
                        venue=home_t.venue_name,
                        home_team_id=home_t.team_id,
                        away_team_id=away_t.team_id,
                        home_team_abbr=home_abbr,
                        away_team_abbr=away_abbr,
                        home_team_name=home_t.full_name,
                        away_team_name=away_t.full_name,
                        home_score=None,
                        away_score=None,
                        weather=w_summary,
                        weather_telemetry=telemetry,
                        context={"slate": slate, "altitude_ft": home_t.altitude_ft},
                        source="replay",
                    )
                )
                continue

            # Shot-volume factors correlate team PP1 shots (+) with opposing goalie saves (+)
            z_home_pressure = float(rng.normal(0.0, 1.0))
            z_away_pressure = float(rng.normal(0.0, 1.0))
            gdate: date = puck_drop.date()
            goals_by_tid: dict[str, int] = {}
            sog_by_tid: dict[str, float] = {}

            for is_home, team, opp_team, t_spec, opp_spec, z_att, z_opp_att in (
                (True, home_t, away_t, home_spec, away_spec, z_home_pressure, z_away_pressure),
                (False, away_t, home_t, away_spec, home_spec, z_away_pressure, z_home_pressure),
            ):
                team_goals = 0
                team_sog = 0.0
                corsi_base = (
                    61.5 if team.abbreviation == "CAR" else (50.0 + t_spec.off_rating_bias * 1.8)
                )

                for p in players_by_tid[team.team_id]:
                    pspec = spec_by_pid[p.player_id]
                    if pspec.role == "rookie_zero":
                        continue
                    if pspec.role == "sparse" and slate not in (10, 11):
                        continue
                    if pspec.role == "injured_out" and slate > 7:
                        continue

                    if p.position == "G":
                        # Opposing pressure lifts goalie saves (r ~= +0.56 with PP1 SOG)
                        sv_f = 0.78 * z_opp_att + 0.62 * float(rng.normal())
                        saves = float(max(16, round(27.5 + 4.8 * sv_f)))
                        gsax_base = (
                            -1.45 if team.abbreviation == "VGK" else (pspec.skill_mult - 1.0) * 4.0
                        )
                        gsax = round(gsax_base + float(rng.normal(0.0, 0.55)), 3)
                        ga = float(max(0, round(max(0.0, (saves + 3.0) * 0.095 - gsax * 0.45))))
                        metrics = NHLSportMetrics(
                            xg=0.0,
                            xgf_pct=50.0,
                            corsi_pct=round(100.0 - corsi_base, 1),
                            fenwick_pct=round(100.0 - corsi_base, 1),
                            high_danger_chances=0.0,
                            goalie_gsax=gsax,
                            toi_minutes=60.0,
                            pp_toi_share=0.0,
                            goals=0.0,
                            assists=0.0,
                            shots_on_goal=0.0,
                            saves=saves,
                            goals_against=ga,
                            hits=0.0,
                            blocked_shots=0.0,
                        )
                        player_stats.append(
                            PlayerStatRow(
                                stat_id=f"{game_id}_{p.player_id}",
                                game_id=game_id,
                                player_id=p.player_id,
                                player_name=p.full_name,
                                team_id=team.team_id,
                                team_abbr=team.abbreviation,
                                opponent_team_id=opp_team.team_id,
                                opponent_abbr=opp_team.abbreviation,
                                league_id="nhl",
                                season=_SEASON_YEAR,
                                week_or_slate=slate_label,
                                game_date=gdate,
                                is_home=is_home,
                                position="G",
                                minutes_or_snaps=60.0,
                                usage_rate=100.0,
                                points_or_primary=saves,
                                secondary_stat=ga,
                                tertiary_stat=gsax,
                                fantasy_points=round(saves * 0.7 - ga * 3.5, 2),
                                sport_metrics=metrics.model_dump(mode="python"),
                                source="replay",
                            )
                        )
                        if slate <= 8:
                            baseline_accum[p.player_id]["saves"].append(saves)
                        continue

                    sk_f = 0.72 * z_att + 0.69 * float(rng.normal())
                    is_pp1 = pspec.role in ("star", "secondary")
                    base_sog = (
                        (3.4 if is_pp1 else 2.2)
                        * pspec.skill_mult
                        * (1.0 - opp_spec.def_rating_bias * 0.03)
                    )
                    base_xg = base_sog * 0.115
                    base_hdc = base_sog * 0.45
                    pp_share = 72.0 if is_pp1 else 36.0
                    finish_mult = 1.0

                    # Planted Z_SCORE_OUTLIER: Connor McDavid Slates 9-12 surge (+3.0 sigma)
                    sog_noise_scale = 1.35
                    if p.player_id == "nhl_edm_c1" and slate >= 9:
                        base_sog = 7.4
                        base_xg = 1.02
                        base_hdc = 4.8
                        pp_share = 85.0
                        finish_mult = 1.60
                        sog_noise_scale = 0.8
                    # Planted REGRESSION_DIVERGENCE: Auston Matthews xG/HDC vs L4 goals
                    elif p.player_id == "nhl_tor_c1" and slate >= 9:
                        base_sog = 5.9
                        base_xg = 0.95
                        base_hdc = 4.9
                        finish_mult = 0.08
                    # Planted STREAK_OR_SPLIT_SHOCK: Nathan MacKinnon (COL) altitude home streak
                    elif p.player_id == "nhl_col_c1":
                        base_sog = 6.3 if is_home else 2.4
                        base_xg = 0.80 if is_home else 0.28
                        pp_share = 80.0 if is_home else 56.0

                    sog = float(max(0, round(base_sog + sog_noise_scale * sk_f)))
                    xg = round(max(0.05, base_xg + 0.18 * sk_f), 3)
                    hdc = round(max(0.0, base_hdc + 0.85 * sk_f), 1)
                    goal_rate = max(0.02, xg * finish_mult)
                    goals = float(min(3, int(rng.poisson(goal_rate))))
                    if p.player_id == "nhl_tor_c1" and slate >= 9:
                        goals = 0.0 if slate != 12 else 1.0
                    assists = float(
                        min(
                            3,
                            int(
                                rng.poisson(
                                    max(
                                        0.1,
                                        (0.62 if is_pp1 else 0.32) * pspec.skill_mult
                                        + 0.25 * max(0.0, sk_f),
                                    )
                                )
                            ),
                        )
                    )
                    toi = round(
                        min(
                            26.5, max(12.5, (21.5 if is_pp1 else 16.5) + float(rng.normal(0, 1.2)))
                        ),
                        1,
                    )
                    corsi = round(min(74.0, max(36.0, corsi_base + 4.0 * sk_f)), 1)
                    fenwick = round(
                        min(74.0, max(36.0, corsi - 0.8 + float(rng.normal(0, 1.0)))), 1
                    )
                    xgf = round(min(75.0, max(35.0, corsi + 1.2)), 1)
                    hits = float(max(0, round(1.6 + float(rng.normal(0, 1.0)))))
                    blocks = float(
                        max(
                            0,
                            round((2.1 if p.position == "D" else 0.8) + float(rng.normal(0, 0.7))),
                        )
                    )

                    team_goals += int(goals)
                    team_sog += sog

                    metrics = NHLSportMetrics(
                        xg=xg,
                        xgf_pct=xgf,
                        corsi_pct=corsi,
                        fenwick_pct=fenwick,
                        high_danger_chances=hdc,
                        goalie_gsax=0.0,
                        toi_minutes=toi,
                        pp_toi_share=round(pp_share, 1),
                        goals=goals,
                        assists=assists,
                        shots_on_goal=sog,
                        saves=0.0,
                        goals_against=0.0,
                        hits=hits,
                        blocked_shots=blocks,
                    )
                    player_stats.append(
                        PlayerStatRow(
                            stat_id=f"{game_id}_{p.player_id}",
                            game_id=game_id,
                            player_id=p.player_id,
                            player_name=p.full_name,
                            team_id=team.team_id,
                            team_abbr=team.abbreviation,
                            opponent_team_id=opp_team.team_id,
                            opponent_abbr=opp_team.abbreviation,
                            league_id="nhl",
                            season=_SEASON_YEAR,
                            week_or_slate=slate_label,
                            game_date=gdate,
                            is_home=is_home,
                            position=p.position,
                            minutes_or_snaps=toi,
                            usage_rate=round(pp_share, 2),
                            points_or_primary=sog,
                            secondary_stat=goals,
                            tertiary_stat=assists,
                            fantasy_points=round(
                                goals * 8.5 + assists * 5.0 + sog * 1.5 + blocks * 1.3, 2
                            ),
                            sport_metrics=metrics.model_dump(mode="python"),
                            source="replay",
                        )
                    )
                    if slate <= 8:
                        for k in ("shots_on_goal", "goals", "assists"):
                            baseline_accum[p.player_id][k].append(float(getattr(metrics, k)))

                goals_by_tid[team.team_id] = max(1, team_goals + 1)
                sog_by_tid[team.team_id] = max(20.0, team_sog + 14.0)

            h_score = goals_by_tid[home_t.team_id]
            a_score = goals_by_tid[away_t.team_id]
            if h_score == a_score:
                h_score += 1  # OT/SO winner
            games.append(
                NormalizedGame(
                    game_id=game_id,
                    league_id="nhl",
                    season=_SEASON_YEAR,
                    season_type="REG",
                    week_or_slate=slate_label,
                    start_time_utc=puck_drop,
                    status="final",
                    venue=home_t.venue_name,
                    home_team_id=home_t.team_id,
                    away_team_id=away_t.team_id,
                    home_team_abbr=home_abbr,
                    away_team_abbr=away_abbr,
                    home_team_name=home_t.full_name,
                    away_team_name=away_t.full_name,
                    home_score=h_score,
                    away_score=a_score,
                    weather=w_summary,
                    weather_telemetry=telemetry,
                    context={"slate": slate, "altitude_ft": home_t.altitude_ft},
                    source="replay",
                )
            )
            for is_home, team, opp_team, pf, pa in (
                (True, home_t, away_t, h_score, a_score),
                (False, away_t, home_t, a_score, h_score),
            ):
                sog_val = sog_by_tid[team.team_id]
                team_stats.append(
                    TeamStatRow(
                        team_stat_id=f"{game_id}_{team.team_id}",
                        game_id=game_id,
                        team_id=team.team_id,
                        team_abbr=team.abbreviation,
                        opponent_team_id=opp_team.team_id,
                        opponent_abbr=opp_team.abbreviation,
                        league_id="nhl",
                        season=_SEASON_YEAR,
                        week_or_slate=slate_label,
                        game_date=gdate,
                        is_home=is_home,
                        points_for=float(pf),
                        points_against=float(pa),
                        pace_or_plays=sog_val,
                        off_efficiency=round(
                            sog_val * 0.095 + spec_by_tid[team.team_id].off_rating_bias * 0.15, 2
                        ),
                        def_efficiency=round(
                            float(pa) - spec_by_tid[team.team_id].def_rating_bias * 0.15, 2
                        ),
                        win=pf > pa,
                        sport_metrics={"shots_on_goal": sog_val},
                        source="replay",
                    )
                )

    baselines = {
        pid: {k: float(np.mean(vals)) for k, vals in smap.items() if vals}
        for pid, smap in baseline_accum.items()
    }
    bundle = IngestionBundle(
        league=CANONICAL_LEAGUES["nhl"],
        teams=teams,
        players=players,
        games=games,
        player_stats=player_stats,
        team_stats=team_stats,
        source="replay",
    )
    return bundle, baselines, team_ratings


def generate_league_replay(
    league_id: LeagueId,
    seed: int = 42,
) -> tuple[IngestionBundle, dict[str, dict[str, float]], dict[str, float]]:
    """Generate a deterministic replay bundle plus player baselines and team ratings."""
    if league_id == "nfl":
        return _generate_nfl_replay(seed)
    if league_id == "nba":
        return _generate_nba_replay(seed)
    if league_id == "mlb":
        return _generate_mlb_replay(seed)
    return _generate_nhl_replay(seed)


def _derive_live_baselines(
    player_stats: list[PlayerStatRow],
) -> dict[str, dict[str, float]]:
    accum: dict[str, dict[str, list[float]]] = defaultdict(lambda: defaultdict(list))
    for row in player_stats:
        for k, v in row.sport_metrics.items():
            if isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(float(v)):
                accum[row.player_id][k].append(float(v))
    return {
        pid: {k: float(np.mean(vals)) for k, vals in smap.items() if vals}
        for pid, smap in accum.items()
    }


def run_ingestion(
    con: duckdb.DuckDBPyConnection,
    sport: SportFilter = "all",
    mode: PipelineMode = "replay",
    seed: int = 42,
    *,
    data_dir: Path | str | None = None,
    odds_provider: OddsProvider | None = None,
    export_parquet: bool = True,
) -> IngestionResult:
    """Run multi-sport ingestion into DuckDB and export partitioned Parquet snapshots.

    Fully idempotent: executing ``run_ingestion`` repeatedly with identical arguments
    yields identical row counts across all tables.
    """
    t0 = time.perf_counter()
    init_schema(con)
    repo = SportsIntelRepository(con)

    target_leagues: tuple[LeagueId, ...] = LEAGUE_IDS if sport == "all" else (sport,)
    provider = odds_provider or (
        SyntheticMarketMakerProvider() if mode == "replay" else get_default_odds_provider()
    )

    mode_by_league: dict[str, str] = {}
    total_games = 0
    total_pstats = 0
    total_tstats = 0
    total_odds = 0
    total_records = 0

    resolved_data_dir = Path(data_dir) if data_dir is not None else None

    for lg in target_leagues:
        baselines: dict[str, dict[str, float]] | None = None
        team_ratings: dict[str, float] | None = None

        if mode == "replay":
            bundle, baselines, team_ratings = generate_league_replay(lg, seed=seed)
            mode_by_league[lg] = "replay"
        elif mode == "live":
            connector = get_connector(lg)
            bundle = connector.fetch_live(data_dir=resolved_data_dir)
            baselines = _derive_live_baselines(bundle.player_stats)
            mode_by_league[lg] = f"live:{bundle.source}"
        else:  # auto
            connector = get_connector(lg)
            try:
                bundle = connector.fetch_live(data_dir=resolved_data_dir)
                baselines = _derive_live_baselines(bundle.player_stats)
                mode_by_league[lg] = f"live:{bundle.source}"
            except ConnectorUnavailableError as exc:
                logger.info("Auto-mode fallback to replay for %s: %s", lg, exc)
                bundle, baselines, team_ratings = generate_league_replay(lg, seed=seed)
                bundle = bundle.model_copy(update={"fallback_reason": str(exc)})
                mode_by_league[lg] = "replay_fallback"

        odds_snaps: list[OddsSnapshot] = provider.fetch_odds(
            league_id=lg,
            games=bundle.games,
            players=bundle.players,
            player_baselines=baselines,
            team_ratings=team_ratings,
            seed=seed,
        )

        n_lg = repo.upsert_leagues([bundle.league])
        n_tm = repo.upsert_teams(bundle.teams)
        n_pl = repo.upsert_players(bundle.players)
        n_gm = repo.upsert_games(bundle.games)
        n_ps = repo.upsert_player_game_stats(bundle.player_stats)
        n_ts = repo.upsert_team_game_stats(bundle.team_stats)
        n_od = repo.upsert_odds_snapshots(odds_snaps)

        total_games += n_gm
        total_pstats += n_ps
        total_tstats += n_ts
        total_odds += n_od
        total_records += n_lg + n_tm + n_pl + n_gm + n_ps + n_ts + n_od

    parquet_paths: list[str] = []
    if export_parquet:
        store = ParquetStore(data_dir=data_dir)
        written = store.export_all(con, sport=sport, include_pipeline_runs=True)
        parquet_paths = [str(p) for p in written]

    duration_ms = round((time.perf_counter() - t0) * 1000.0)
    return IngestionResult(
        sport=sport,
        mode=mode,
        seed=seed,
        leagues_ingested=list(target_leagues),
        mode_by_league=mode_by_league,
        games_ingested=total_games,
        player_stats_ingested=total_pstats,
        team_stats_ingested=total_tstats,
        odds_snapshots_ingested=total_odds,
        records_ingested=total_records,
        parquet_files_written=parquet_paths,
        table_counts=repo.get_table_counts(),
        duration_ms=duration_ms,
    )
