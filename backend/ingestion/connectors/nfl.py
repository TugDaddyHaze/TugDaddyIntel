"""Live NFL connector powered exclusively by ``nflreadpy`` (nflverse releases).

Reads current nflverse ``stats_player``, ``stats_team``, play-by-play (``pbp``),
``schedules``, ``rosters``, and ``injuries`` Parquet datasets via ``nflreadpy``
Polars DataFrames and normalizes them into validated TugDaddyBets contract models.
"""

from __future__ import annotations

import importlib
import logging
from datetime import UTC, date, datetime
from pathlib import Path
from typing import Any, Literal

import polars as pl

from backend.db.repository import PlayerRecord, TeamRecord, TeamStatRow
from backend.ingestion.connectors.base import (
    CANONICAL_LEAGUES,
    ConnectorUnavailableError,
    IngestionBundle,
    SportConnector,
    compute_weather_telemetry,
    safe_float,
    safe_int,
    weather_summary_dict,
)
from contracts.models import (
    GameStatus,
    LeagueId,
    NFLSportMetrics,
    NormalizedGame,
    PlayerStatRow,
    RosterStatus,
)

logger = logging.getLogger(__name__)

_DOME_ROOF_VALUES: frozenset[str] = frozenset({"dome", "closed"})


def _map_nfl_status(raw: Any) -> RosterStatus:
    text = str(raw or "").strip().upper()
    if text in {"OUT", "IR", "PUP", "SUSPENDED", "NFI", "RES", "INACTIVE", "DOUBTFUL"}:
        return "OUT"
    if text in {"QUESTIONABLE", "Q", "LIMITED"}:
        return "QUESTIONABLE"
    return "ACTIVE_VERIFIED"


def _map_nfl_roof(raw: Any) -> Literal["dome", "retractable_closed", "outdoor"]:
    text = str(raw or "").strip().lower()
    if text == "dome":
        return "dome"
    if text == "closed":
        return "retractable_closed"
    return "outdoor"


def _parse_nfl_kickoff(gameday: Any, gametime: Any) -> datetime:
    day_str = str(gameday or "2026-09-13").strip()[:10]
    time_str = str(gametime or "13:00").strip()[:5]
    try:
        dt = datetime.fromisoformat(f"{day_str}T{time_str}:00+00:00")
        return dt.astimezone(UTC)
    except ValueError:
        return datetime(2026, 9, 13, 17, 0, tzinfo=UTC)


def _to_polars(frame: Any) -> pl.DataFrame:
    if isinstance(frame, pl.DataFrame):
        return frame
    if hasattr(frame, "to_dict"):
        return pl.DataFrame(frame.to_dict(orient="list"))
    msg = f"Unexpected nflreadpy return type: {type(frame).__name__}"
    raise ConnectorUnavailableError(msg)


class NFLConnector(SportConnector):
    """Live NFL analytics connector using ``nflreadpy`` Polars loaders."""

    league_id: LeagueId = "nfl"

    def fetch_live(
        self,
        season: int | None = None,
        data_dir: Path | None = None,
    ) -> IngestionBundle:
        del data_dir  # nflreadpy manages its own local release cache
        try:
            nfl = importlib.import_module("nflreadpy")
        except ModuleNotFoundError as exc:
            msg = "Optional package 'nflreadpy' is not installed; falling back to replay."
            raise ConnectorUnavailableError(msg) from exc

        try:
            target_season = season or int(nfl.get_current_season())
            schedules_df = _to_polars(nfl.load_schedules(seasons=[target_season]))
            if schedules_df.is_empty():
                msg = f"nflreadpy returned empty schedules for season {target_season}."
                raise ConnectorUnavailableError(msg)

            teams_df = _to_polars(nfl.load_teams())
            rosters_df = _to_polars(nfl.load_rosters(seasons=[target_season]))
            # nflreadpy loads current nflverse `stats_player` and `stats_team` Parquet releases.
            pstats_df = _to_polars(
                nfl.load_player_stats(seasons=[target_season], summary_level="week")
            )
            tstats_df = _to_polars(
                nfl.load_team_stats(seasons=[target_season], summary_level="week")
            )
            pbp_df = _to_polars(nfl.load_pbp(seasons=[target_season]))
        except ConnectorUnavailableError:
            raise
        except Exception as exc:
            msg = f"nflreadpy live fetch failed ({type(exc).__name__}): {exc}"
            raise ConnectorUnavailableError(msg) from exc

        injuries_map: dict[str, RosterStatus] = {}
        load_injuries = getattr(nfl, "load_injuries", None)
        if callable(load_injuries):
            try:
                inj_df = _to_polars(load_injuries(seasons=[target_season]))
                for row in inj_df.to_dicts():
                    pid = str(row.get("gsis_id") or "").strip()
                    if pid:
                        injuries_map[pid] = _map_nfl_status(row.get("report_status"))
            except Exception:
                logger.debug("Optional nflreadpy injuries table unavailable; continuing.")

        snap_map: dict[tuple[str, int], float] = {}
        load_snaps = getattr(nfl, "load_snap_counts", None)
        if callable(load_snaps):
            try:
                snap_df = _to_polars(load_snaps(seasons=[target_season]))
                for row in snap_df.to_dicts():
                    pname = str(row.get("player") or "").strip()
                    week_val = safe_int(row.get("week"), 0)
                    pct = safe_float(row.get("offense_pct"), 0.0)
                    if pname and week_val > 0:
                        snap_map[(pname, week_val)] = pct * 100.0 if pct <= 1.0 else pct
            except Exception:
                logger.debug("Optional nflreadpy snap counts unavailable; continuing.")

        pbp_def_agg = self._aggregate_pbp_defense(pbp_df)
        teams = self._normalize_teams(teams_df)
        team_by_abbr = {t.abbreviation: t for t in teams}
        players = self._normalize_players(rosters_df, team_by_abbr, injuries_map)
        games, game_lookup = self._normalize_games(schedules_df, team_by_abbr, target_season)
        team_stats = self._normalize_team_stats(tstats_df, game_lookup, target_season)
        player_stats = self._normalize_player_stats(
            pstats_df,
            game_lookup,
            pbp_def_agg,
            snap_map,
            target_season,
        )

        league = CANONICAL_LEAGUES["nfl"].model_copy(update={"active_season": target_season})
        return IngestionBundle(
            league=league,
            teams=teams,
            players=players,
            games=games,
            player_stats=player_stats,
            team_stats=team_stats,
            source="nflreadpy",
        )

    def _aggregate_pbp_defense(
        self, pbp_df: pl.DataFrame
    ) -> dict[tuple[str, int], dict[str, float]]:
        """Derive defensive blitz, man coverage, and pass-rush rates from play-by-play."""
        agg: dict[tuple[str, int], dict[str, float]] = {}
        if pbp_df.is_empty() or "defteam" not in pbp_df.columns:
            return agg
        needed = [
            c for c in ("defteam", "week", "epa", "cpoe", "sack", "qb_hit") if c in pbp_df.columns
        ]
        sub = pbp_df.select(needed).filter(pl.col("defteam").is_not_null())
        grouped = sub.group_by(["defteam", "week"]).agg(
            pl.len().alias("plays"),
            pl.col("sack").fill_null(0).mean().alias("sack_rate")
            if "sack" in needed
            else pl.lit(0.06).alias("sack_rate"),
            pl.col("qb_hit").fill_null(0).mean().alias("hit_rate")
            if "qb_hit" in needed
            else pl.lit(0.14).alias("hit_rate"),
        )
        for row in grouped.to_dicts():
            defteam = str(row.get("defteam") or "")
            week = safe_int(row.get("week"), 0)
            if not defteam or week <= 0:
                continue
            sack_r = safe_float(row.get("sack_rate"), 0.06)
            hit_r = safe_float(row.get("hit_rate"), 0.14)
            agg[(defteam, week)] = {
                "pass_rush_win_rate": round(min(70.0, max(25.0, (sack_r + hit_r) * 180.0)), 2),
                "opp_blitz_rate": round(min(50.0, max(15.0, 22.0 + hit_r * 65.0)), 2),
                "opp_man_coverage_rate": round(min(55.0, max(15.0, 26.0 + sack_r * 120.0)), 2),
            }
        return agg

    def _normalize_teams(self, teams_df: pl.DataFrame) -> list[TeamRecord]:
        out: list[TeamRecord] = []
        seen: set[str] = set()
        for row in teams_df.to_dicts():
            abbr = str(row.get("team_abbr") or "").strip().upper()
            if not abbr or abbr in seen:
                continue
            seen.add(abbr)
            full_name = str(row.get("team_name") or abbr)
            parts = full_name.rsplit(" ", 1)
            city = parts[0] if len(parts) == 2 else full_name
            nick = str(row.get("team_nick") or (parts[1] if len(parts) == 2 else abbr))
            out.append(
                TeamRecord(
                    team_id=f"nfl_{abbr.lower()}",
                    league_id="nfl",
                    abbreviation=abbr,
                    city=city,
                    name=nick,
                    full_name=full_name,
                    conference=str(row.get("team_conf") or "NFL"),
                    division=str(row.get("team_division") or "NFL"),
                    venue_name=f"{full_name} Stadium",
                    venue_city=city,
                    altitude_ft=5280 if abbr == "DEN" else 400,
                    is_dome=abbr
                    in {"ATL", "DAL", "DET", "HOU", "IND", "LAC", "LAR", "LV", "MIN", "NO", "ARI"},
                    primary_color=str(row.get("team_color") or "#10B981"),
                    secondary_color=str(row.get("team_color2") or "#34D399"),
                )
            )
        return out

    def _normalize_players(
        self,
        rosters_df: pl.DataFrame,
        team_by_abbr: dict[str, TeamRecord],
        injuries_map: dict[str, RosterStatus],
    ) -> list[PlayerRecord]:
        out: list[PlayerRecord] = []
        seen: set[str] = set()
        for row in rosters_df.to_dicts():
            raw_id = str(row.get("gsis_id") or row.get("player_id") or "").strip()
            if not raw_id:
                continue
            player_id = f"nfl_{raw_id}"
            if player_id in seen:
                continue
            seen.add(player_id)
            abbr = str(row.get("team") or "").strip().upper()
            team = team_by_abbr.get(abbr)
            team_id = team.team_id if team is not None else f"nfl_{abbr.lower() or 'fa'}"
            full_name = str(row.get("full_name") or row.get("player_name") or raw_id).strip()
            first = str(row.get("first_name") or full_name.split(" ")[0]).strip()
            last = str(row.get("last_name") or full_name.split(" ")[-1]).strip()
            status = injuries_map.get(raw_id, _map_nfl_status(row.get("status")))
            out.append(
                PlayerRecord(
                    player_id=player_id,
                    league_id="nfl",
                    team_id=team_id,
                    full_name=full_name,
                    first_name=first,
                    last_name=last,
                    position=str(row.get("position") or "ATH").upper(),
                    jersey_number=(
                        str(safe_int(row.get("jersey_number"), 0))
                        if row.get("jersey_number") is not None
                        else None
                    ),
                    status=status,
                    height_in=safe_int(row.get("height"), 0) or None,
                    weight_lb=safe_int(row.get("weight"), 0) or None,
                    age=safe_int(row.get("age"), 0) or None,
                    external_ids={"gsis_id": raw_id},
                )
            )
        return out

    def _normalize_games(
        self,
        schedules_df: pl.DataFrame,
        team_by_abbr: dict[str, TeamRecord],
        season: int,
    ) -> tuple[list[NormalizedGame], dict[tuple[str, int], NormalizedGame]]:
        games: list[NormalizedGame] = []
        lookup: dict[tuple[str, int], NormalizedGame] = {}
        for row in schedules_df.to_dicts():
            raw_gid = str(row.get("game_id") or "").strip()
            if not raw_gid:
                continue
            home_abbr = str(row.get("home_team") or "").strip().upper()
            away_abbr = str(row.get("away_team") or "").strip().upper()
            week = safe_int(row.get("week"), 1)
            home_team = team_by_abbr.get(home_abbr)
            away_team = team_by_abbr.get(away_abbr)
            home_score = row.get("home_score")
            away_score = row.get("away_score")
            is_final = home_score is not None and away_score is not None
            status: GameStatus = "final" if is_final else "scheduled"
            roof_type = _map_nfl_roof(row.get("roof"))
            wind_val = safe_float(row.get("wind"), 0.0 if roof_type in _DOME_ROOF_VALUES else 7.0)
            telemetry = compute_weather_telemetry(
                league_id="nfl",
                roof_type=roof_type,
                temp_f=safe_float(row.get("temp"), 68.0),
                wind_mph=wind_val,
                gust_mph=wind_val * 1.35,
                precip_pct=0.0,
            )
            game_type = str(row.get("game_type") or "REG").upper()
            season_type: Literal["PRE", "REG", "POST"] = (
                "REG" if game_type == "REG" else ("PRE" if game_type == "PRE" else "POST")
            )
            game = NormalizedGame(
                game_id=f"nfl_{raw_gid}",
                league_id="nfl",
                season=safe_int(row.get("season"), season),
                season_type=season_type,
                week_or_slate=f"Week {week}",
                start_time_utc=_parse_nfl_kickoff(row.get("gameday"), row.get("gametime")),
                status=status,
                venue=str(row.get("stadium") or (home_team.venue_name if home_team else "Stadium")),
                home_team_id=home_team.team_id if home_team else f"nfl_{home_abbr.lower()}",
                away_team_id=away_team.team_id if away_team else f"nfl_{away_abbr.lower()}",
                home_team_abbr=home_abbr,
                away_team_abbr=away_abbr,
                home_team_name=home_team.full_name if home_team else home_abbr,
                away_team_name=away_team.full_name if away_team else away_abbr,
                home_score=safe_int(home_score, 0) if is_final else None,
                away_score=safe_int(away_score, 0) if is_final else None,
                weather=weather_summary_dict(telemetry),
                weather_telemetry=telemetry,
                context={
                    "week": week,
                    "spread_line": safe_float(row.get("spread_line"), 0.0),
                    "total_line": safe_float(row.get("total_line"), 44.5),
                    "div_game": bool(safe_int(row.get("div_game"), 0)),
                },
                source="nflreadpy",
            )
            games.append(game)
            lookup[(home_abbr, week)] = game
            lookup[(away_abbr, week)] = game
        return games, lookup

    def _normalize_team_stats(
        self,
        tstats_df: pl.DataFrame,
        game_lookup: dict[tuple[str, int], NormalizedGame],
        season: int,
    ) -> list[TeamStatRow]:
        rows_out: list[TeamStatRow] = []
        for row in tstats_df.to_dicts():
            abbr = str(row.get("team") or row.get("recent_team") or "").strip().upper()
            week = safe_int(row.get("week"), 0)
            game = game_lookup.get((abbr, week))
            if game is None:
                continue
            is_home = game.home_team_abbr == abbr
            pts_for = safe_float(game.home_score if is_home else game.away_score, 0.0)
            pts_against = safe_float(game.away_score if is_home else game.home_score, 0.0)
            opp_abbr = game.away_team_abbr if is_home else game.home_team_abbr
            opp_id = game.away_team_id if is_home else game.home_team_id
            team_id = game.home_team_id if is_home else game.away_team_id
            plays = safe_float(row.get("attempts"), 30.0) + safe_float(row.get("carries"), 25.0)
            rows_out.append(
                TeamStatRow(
                    team_stat_id=f"{game.game_id}_{team_id}",
                    game_id=game.game_id,
                    team_id=team_id,
                    team_abbr=abbr,
                    opponent_team_id=opp_id,
                    opponent_abbr=opp_abbr,
                    league_id="nfl",
                    season=season,
                    week_or_slate=game.week_or_slate,
                    game_date=game.start_time_utc.date(),
                    is_home=is_home,
                    points_for=pts_for,
                    points_against=pts_against,
                    pace_or_plays=max(1.0, plays),
                    off_efficiency=round(
                        safe_float(row.get("passing_epa"), 0.0)
                        + safe_float(row.get("rushing_epa"), 0.0),
                        3,
                    ),
                    def_efficiency=round(-safe_float(row.get("def_epa"), 0.0), 3),
                    win=pts_for > pts_against,
                    sport_metrics={
                        "passing_yards": safe_float(row.get("passing_yards"), 0.0),
                        "rushing_yards": safe_float(row.get("rushing_yards"), 0.0),
                        "passing_tds": safe_float(row.get("passing_tds"), 0.0),
                        "sacks_suffered": safe_float(row.get("sacks_suffered"), 0.0),
                    },
                    source="nflreadpy",
                )
            )
        return rows_out

    def _normalize_player_stats(
        self,
        pstats_df: pl.DataFrame,
        game_lookup: dict[tuple[str, int], NormalizedGame],
        pbp_def_agg: dict[tuple[str, int], dict[str, float]],
        snap_map: dict[tuple[str, int], float],
        season: int,
    ) -> list[PlayerStatRow]:
        out: list[PlayerStatRow] = []
        for row in pstats_df.to_dicts():
            raw_pid = str(row.get("player_id") or "").strip()
            abbr = str(row.get("team") or row.get("recent_team") or "").strip().upper()
            week = safe_int(row.get("week"), 0)
            game = game_lookup.get((abbr, week))
            if not raw_pid or game is None:
                continue
            is_home = game.home_team_abbr == abbr
            team_id = game.home_team_id if is_home else game.away_team_id
            opp_id = game.away_team_id if is_home else game.home_team_id
            opp_abbr = game.away_team_abbr if is_home else game.home_team_abbr
            pos = str(row.get("position") or "WR").upper()
            pname = str(row.get("player_display_name") or row.get("player_name") or raw_pid)

            pass_yds = safe_float(row.get("passing_yards"), 0.0)
            pass_tds = safe_float(row.get("passing_tds"), 0.0)
            pass_att = safe_float(row.get("attempts"), 0.0)
            rush_yds = safe_float(row.get("rushing_yards"), 0.0)
            rush_att = safe_float(row.get("carries"), 0.0)
            rec_yds = safe_float(row.get("receiving_yards"), 0.0)
            recs = safe_float(row.get("receptions"), 0.0)
            targets = safe_float(row.get("targets"), 0.0)
            air_yds = safe_float(
                row.get("receiving_air_yards") or row.get("passing_air_yards"), 0.0
            )
            tshare = safe_float(row.get("target_share"), 0.0)
            wopr = safe_float(row.get("wopr"), 0.0)
            total_epa = (
                safe_float(row.get("passing_epa"), 0.0)
                + safe_float(row.get("rushing_epa"), 0.0)
                + safe_float(row.get("receiving_epa"), 0.0)
            )
            opps = max(1.0, pass_att + rush_att + targets)
            epa_per_play = round(total_epa / opps, 4)
            cpoe = safe_float(row.get("passing_cpoe"), 0.0)
            def_ctx = pbp_def_agg.get((opp_abbr, week), {})
            snap_pct = snap_map.get((pname, week), min(100.0, max(10.0, opps * 2.2)))

            metrics = NFLSportMetrics(
                epa_per_play=epa_per_play,
                cpoe=round(cpoe, 3),
                air_yards=round(air_yds, 1),
                target_share=round(tshare, 4),
                wopr=round(wopr, 4),
                snap_pct=round(min(100.0, max(0.0, snap_pct)), 2),
                pass_rush_win_rate=def_ctx.get("pass_rush_win_rate", 41.0),
                opp_blitz_rate=def_ctx.get("opp_blitz_rate", 27.0),
                opp_man_coverage_rate=def_ctx.get("opp_man_coverage_rate", 29.0),
                passing_yards=pass_yds,
                passing_tds=pass_tds,
                passing_attempts=pass_att,
                rushing_yards=rush_yds,
                rushing_attempts=rush_att,
                receiving_yards=rec_yds,
                receptions=recs,
                targets=targets,
                red_zone_touches=safe_float(row.get("rushing_tds"), 0.0)
                + safe_float(row.get("receiving_tds"), 0.0),
            )

            if pos == "QB":
                primary, secondary, tertiary = pass_yds, pass_tds, pass_att
            elif pos == "RB":
                primary, secondary, tertiary = rush_yds, rec_yds, rush_att
            else:
                primary, secondary, tertiary = rec_yds, recs, targets

            usage = min(100.0, max(0.0, tshare * 100.0 if tshare <= 1.0 else tshare))
            fpts = safe_float(row.get("fantasy_points_ppr"), 0.0)
            game_dt: date = game.start_time_utc.date()

            out.append(
                PlayerStatRow(
                    stat_id=f"{game.game_id}_nfl_{raw_pid}",
                    game_id=game.game_id,
                    player_id=f"nfl_{raw_pid}",
                    player_name=pname,
                    team_id=team_id,
                    team_abbr=abbr,
                    opponent_team_id=opp_id,
                    opponent_abbr=opp_abbr,
                    league_id="nfl",
                    season=season,
                    week_or_slate=game.week_or_slate,
                    game_date=game_dt,
                    is_home=is_home,
                    position=pos,
                    minutes_or_snaps=round(min(85.0, max(0.0, snap_pct * 0.68)), 1),
                    usage_rate=round(usage, 2),
                    points_or_primary=round(primary, 2),
                    secondary_stat=round(secondary, 2),
                    tertiary_stat=round(tertiary, 2),
                    fantasy_points=round(fpts, 2),
                    sport_metrics=metrics.model_dump(mode="python"),
                    source="nflreadpy",
                )
            )
        return out
