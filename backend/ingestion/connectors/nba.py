"""Live NBA connector using ``nba_api`` with polite rate-limiting, backoff, and Parquet cache."""

from __future__ import annotations

import importlib
import logging
import time
from datetime import UTC, date, datetime
from pathlib import Path
from typing import Any

import polars as pl

from backend.db.connection import resolve_data_dir
from backend.db.repository import PlayerRecord, TeamRecord, TeamStatRow
from backend.ingestion.connectors.base import (
    CANONICAL_LEAGUES,
    ROTATING_USER_AGENTS,
    ConnectorUnavailableError,
    IngestionBundle,
    SportConnector,
    compute_weather_telemetry,
    safe_float,
    safe_int,
    weather_summary_dict,
)
from contracts.models import (
    LeagueId,
    NBASportMetrics,
    NormalizedGame,
    PlayerStatRow,
)

logger = logging.getLogger(__name__)


class NBAConnector(SportConnector):
    """Live NBA connector with rate limiting, exponential backoff, and Parquet caching."""

    league_id: LeagueId = "nba"

    def __init__(
        self,
        *,
        min_interval_sec: float = 0.75,
        cache_ttl_sec: float = 3600.0,
        max_retries: int = 3,
    ) -> None:
        self._min_interval_sec = min_interval_sec
        self._cache_ttl_sec = cache_ttl_sec
        self._max_retries = max_retries
        self._last_request_ts = 0.0
        self._ua_index = 0

    def _polite_headers(self) -> dict[str, str]:
        ua = ROTATING_USER_AGENTS[self._ua_index % len(ROTATING_USER_AGENTS)]
        self._ua_index += 1
        return {
            "User-Agent": ua,
            "Accept": "application/json, text/plain, */*",
            "Referer": "https://www.nba.com/",
            "Origin": "https://www.nba.com",
        }

    def _throttle(self) -> None:
        elapsed = time.monotonic() - self._last_request_ts
        if elapsed < self._min_interval_sec:
            time.sleep(self._min_interval_sec - elapsed)
        self._last_request_ts = time.monotonic()

    def _cache_dir(self, data_dir: Path | None) -> Path:
        root = resolve_data_dir(data_dir) / "parquet" / "nba" / "cache"
        root.mkdir(parents=True, exist_ok=True)
        return root

    def _fetch_cached_endpoint(
        self,
        cache_path: Path,
        endpoint_factory: Any,
    ) -> pl.DataFrame:
        if cache_path.exists():
            age = time.time() - cache_path.stat().st_mtime
            if age <= self._cache_ttl_sec:
                return pl.read_parquet(cache_path)

        last_exc: Exception | None = None
        for attempt in range(self._max_retries):
            self._throttle()
            try:
                endpoint = endpoint_factory(self._polite_headers())
                frames = endpoint.get_data_frames()
                if not frames:
                    return pl.DataFrame()
                pdf = frames[0]
                pl_df = pl.DataFrame(pdf.to_dict(orient="list"))
                pl_df.write_parquet(cache_path, compression="zstd")
                return pl_df
            except Exception as exc:
                last_exc = exc
                if attempt + 1 < self._max_retries:
                    time.sleep(0.8 * (2**attempt))

        if cache_path.exists():
            logger.warning("NBA live endpoint failed; using stale Parquet cache at %s", cache_path)
            return pl.read_parquet(cache_path)

        msg = (
            f"nba_api request failed after {self._max_retries} attempts: {type(last_exc).__name__}"
        )
        raise ConnectorUnavailableError(msg) from last_exc

    def fetch_live(
        self,
        season: int | None = None,
        data_dir: Path | None = None,
    ) -> IngestionBundle:
        try:
            static_teams_mod = importlib.import_module("nba_api.stats.static.teams")
            leaguegamelog_mod = importlib.import_module("nba_api.stats.endpoints.leaguegamelog")
        except ModuleNotFoundError as exc:
            msg = "Optional package 'nba_api' is not installed; falling back to replay."
            raise ConnectorUnavailableError(msg) from exc

        target_season = season or 2026
        season_str = f"{target_season - 1}-{str(target_season)[-2:]}"
        cache_dir = self._cache_dir(data_dir)

        try:
            raw_teams: list[dict[str, Any]] = list(static_teams_mod.get_teams())
            player_log_cls = leaguegamelog_mod.LeagueGameLog
            player_df = self._fetch_cached_endpoint(
                cache_dir / f"player_gamelog_{season_str}.parquet",
                lambda headers: player_log_cls(
                    season=season_str,
                    player_or_team_abbreviation="P",
                    headers=headers,
                    timeout=15,
                ),
            )
            team_df = self._fetch_cached_endpoint(
                cache_dir / f"team_gamelog_{season_str}.parquet",
                lambda headers: player_log_cls(
                    season=season_str,
                    player_or_team_abbreviation="T",
                    headers=headers,
                    timeout=15,
                ),
            )
        except ConnectorUnavailableError:
            raise
        except Exception as exc:
            msg = f"nba_api live fetch failed ({type(exc).__name__}): {exc}"
            raise ConnectorUnavailableError(msg) from exc

        if player_df.is_empty() or team_df.is_empty():
            msg = f"nba_api returned empty game logs for season {season_str}."
            raise ConnectorUnavailableError(msg)

        teams = self._normalize_teams(raw_teams)
        team_by_abbr = {t.abbreviation: t for t in teams}
        games, team_stats = self._normalize_games_and_team_stats(
            team_df, team_by_abbr, target_season
        )
        players, player_stats = self._normalize_players_and_stats(
            player_df, team_by_abbr, target_season
        )

        league = CANONICAL_LEAGUES["nba"].model_copy(update={"active_season": target_season})
        return IngestionBundle(
            league=league,
            teams=teams,
            players=players,
            games=games,
            player_stats=player_stats,
            team_stats=team_stats,
            source="nba_api",
        )

    def _normalize_teams(self, raw_teams: list[dict[str, Any]]) -> list[TeamRecord]:
        out: list[TeamRecord] = []
        for item in raw_teams:
            abbr = str(item.get("abbreviation") or "").strip().upper()
            if not abbr:
                continue
            city = str(item.get("city") or abbr)
            nick = str(item.get("nickname") or abbr)
            full_name = str(item.get("full_name") or f"{city} {nick}")
            out.append(
                TeamRecord(
                    team_id=f"nba_{abbr.lower()}",
                    league_id="nba",
                    abbreviation=abbr,
                    city=city,
                    name=nick,
                    full_name=full_name,
                    conference="NBA",
                    division="NBA",
                    venue_name=f"{full_name} Arena",
                    venue_city=city,
                    altitude_ft=5280 if abbr == "DEN" else 450,
                    is_dome=True,
                    primary_color="#F97316",
                    secondary_color="#FB923C",
                )
            )
        return out

    def _normalize_games_and_team_stats(
        self,
        team_df: pl.DataFrame,
        team_by_abbr: dict[str, TeamRecord],
        season: int,
    ) -> tuple[list[NormalizedGame], list[TeamStatRow]]:
        by_game: dict[str, list[dict[str, Any]]] = {}
        for row in team_df.to_dicts():
            gid = str(row.get("GAME_ID") or "").strip()
            if gid:
                by_game.setdefault(gid, []).append(row)

        games: list[NormalizedGame] = []
        team_stats: list[TeamStatRow] = []
        telemetry = compute_weather_telemetry(league_id="nba", roof_type="dome")
        weather_dict = weather_summary_dict(telemetry)

        for gid, pair in by_game.items():
            if len(pair) < 2:
                continue
            home_row = next((r for r in pair if "vs." in str(r.get("MATCHUP") or "")), pair[0])
            away_row = next((r for r in pair if r is not home_row), pair[1])
            home_abbr = str(home_row.get("TEAM_ABBREVIATION") or "HOM").upper()
            away_abbr = str(away_row.get("TEAM_ABBREVIATION") or "AWY").upper()
            gdate_str = str(home_row.get("GAME_DATE") or "2026-12-01")[:10]
            try:
                gdate = date.fromisoformat(gdate_str)
            except ValueError:
                gdate = date(2026, 12, 1)

            home_team = team_by_abbr.get(home_abbr)
            away_team = team_by_abbr.get(away_abbr)
            h_pts = safe_int(home_row.get("PTS"), 0)
            a_pts = safe_int(away_row.get("PTS"), 0)
            norm_gid = f"nba_{gid}"
            slate_label = f"Slate {gdate.isoformat()}"
            games.append(
                NormalizedGame(
                    game_id=norm_gid,
                    league_id="nba",
                    season=season,
                    season_type="REG",
                    week_or_slate=slate_label,
                    start_time_utc=datetime(gdate.year, gdate.month, gdate.day, 23, 0, tzinfo=UTC),
                    status="final",
                    venue=home_team.venue_name if home_team else f"{home_abbr} Arena",
                    home_team_id=home_team.team_id if home_team else f"nba_{home_abbr.lower()}",
                    away_team_id=away_team.team_id if away_team else f"nba_{away_abbr.lower()}",
                    home_team_abbr=home_abbr,
                    away_team_abbr=away_abbr,
                    home_team_name=home_team.full_name if home_team else home_abbr,
                    away_team_name=away_team.full_name if away_team else away_abbr,
                    home_score=h_pts,
                    away_score=a_pts,
                    weather=weather_dict,
                    weather_telemetry=telemetry,
                    context={"altitude_ft": home_team.altitude_ft if home_team else 450},
                    source="nba_api",
                )
            )

            for is_home, row, opp_row in ((True, home_row, away_row), (False, away_row, home_row)):
                abbr = str(row.get("TEAM_ABBREVIATION") or "").upper()
                opp_abbr = str(opp_row.get("TEAM_ABBREVIATION") or "").upper()
                fga = safe_float(row.get("FGA"), 88.0)
                fta = safe_float(row.get("FTA"), 22.0)
                tov = safe_float(row.get("TOV"), 13.0)
                oreb = safe_float(row.get("OREB"), 10.0)
                poss = max(70.0, fga + 0.44 * fta - oreb + tov)
                pts_for = safe_float(row.get("PTS"), 0.0)
                pts_against = safe_float(opp_row.get("PTS"), 0.0)
                team_id = f"nba_{abbr.lower()}"
                opp_id = f"nba_{opp_abbr.lower()}"
                team_stats.append(
                    TeamStatRow(
                        team_stat_id=f"{norm_gid}_{team_id}",
                        game_id=norm_gid,
                        team_id=team_id,
                        team_abbr=abbr,
                        opponent_team_id=opp_id,
                        opponent_abbr=opp_abbr,
                        league_id="nba",
                        season=season,
                        week_or_slate=slate_label,
                        game_date=gdate,
                        is_home=is_home,
                        points_for=pts_for,
                        points_against=pts_against,
                        pace_or_plays=round(poss, 2),
                        off_efficiency=round((pts_for / poss) * 100.0, 2),
                        def_efficiency=round((pts_against / poss) * 100.0, 2),
                        win=pts_for > pts_against,
                        sport_metrics={"possessions": round(poss, 2)},
                        source="nba_api",
                    )
                )

        return games, team_stats

    def _normalize_players_and_stats(
        self,
        player_df: pl.DataFrame,
        team_by_abbr: dict[str, TeamRecord],
        season: int,
    ) -> tuple[list[PlayerRecord], list[PlayerStatRow]]:
        players_map: dict[str, PlayerRecord] = {}
        stats: list[PlayerStatRow] = []
        last_game_by_team: dict[str, date] = {}

        for row in player_df.to_dicts():
            raw_pid = str(row.get("PLAYER_ID") or "").strip()
            gid = str(row.get("GAME_ID") or "").strip()
            if not raw_pid or not gid:
                continue
            abbr = str(row.get("TEAM_ABBREVIATION") or "").upper()
            matchup = str(row.get("MATCHUP") or "")
            is_home = "vs." in matchup
            opp_abbr = matchup.split(" ")[-1].upper() if matchup else "OPP"
            team_id = team_by_abbr[abbr].team_id if abbr in team_by_abbr else f"nba_{abbr.lower()}"
            opp_id = (
                team_by_abbr[opp_abbr].team_id
                if opp_abbr in team_by_abbr
                else f"nba_{opp_abbr.lower()}"
            )
            full_name = str(row.get("PLAYER_NAME") or raw_pid).strip()
            player_id = f"nba_{raw_pid}"
            if player_id not in players_map:
                parts = full_name.split(" ", 1)
                players_map[player_id] = PlayerRecord(
                    player_id=player_id,
                    league_id="nba",
                    team_id=team_id,
                    full_name=full_name,
                    first_name=parts[0],
                    last_name=parts[1] if len(parts) > 1 else parts[0],
                    position="G-F",
                    status="ACTIVE_VERIFIED",
                    external_ids={"nba_id": raw_pid},
                )

            gdate_str = str(row.get("GAME_DATE") or "2026-12-01")[:10]
            try:
                gdate = date.fromisoformat(gdate_str)
            except ValueError:
                gdate = date(2026, 12, 1)

            prev_date = last_game_by_team.get(abbr)
            rest_days = max(0, (gdate - prev_date).days - 1) if prev_date is not None else 1
            last_game_by_team[abbr] = gdate
            is_b2b = rest_days == 0

            pts = safe_float(row.get("PTS"), 0.0)
            reb = safe_float(row.get("REB"), 0.0)
            ast = safe_float(row.get("AST"), 0.0)
            fg3m = safe_float(row.get("FG3M"), 0.0)
            stl = safe_float(row.get("STL"), 0.0)
            blk = safe_float(row.get("BLK"), 0.0)
            tov = safe_float(row.get("TOV"), 0.0)
            fga = safe_float(row.get("FGA"), 0.0)
            fta = safe_float(row.get("FTA"), 0.0)
            mins = max(0.0, safe_float(row.get("MIN"), 0.0))

            ts_denom = max(1e-9, 2.0 * (fga + 0.44 * fta))
            ts_pct = min(1.0, max(0.0, pts / ts_denom)) if (fga + fta) > 0 else 0.0
            usage_pct = min(
                60.0,
                max(0.0, ((fga + 0.44 * fta + tov) / max(mins, 1.0)) * 38.0) if mins > 0 else 0.0,
            )

            metrics = NBASportMetrics(
                usage_pct=round(usage_pct, 2),
                ts_pct=round(ts_pct, 4),
                pace=99.5,
                off_rating=114.0,
                def_rating=112.0,
                potential_assists=round(ast * 1.75, 2),
                rebound_chances=round(reb * 1.65, 2),
                rest_days=min(7, rest_days),
                is_b2b=is_b2b,
                points=pts,
                rebounds=reb,
                assists=ast,
                threes_made=fg3m,
                steals=stl,
                blocks=blk,
                turnovers=tov,
                fg_attempts=fga,
                ft_attempts=fta,
            )
            fpts = pts + 1.2 * reb + 1.5 * ast + 3.0 * stl + 3.0 * blk - tov
            norm_gid = f"nba_{gid}"
            stats.append(
                PlayerStatRow(
                    stat_id=f"{norm_gid}_{player_id}",
                    game_id=norm_gid,
                    player_id=player_id,
                    player_name=full_name,
                    team_id=team_id,
                    team_abbr=abbr,
                    opponent_team_id=opp_id,
                    opponent_abbr=opp_abbr,
                    league_id="nba",
                    season=season,
                    week_or_slate=f"Slate {gdate.isoformat()}",
                    game_date=gdate,
                    is_home=is_home,
                    position="G-F",
                    minutes_or_snaps=round(mins, 1),
                    usage_rate=round(usage_pct, 2),
                    points_or_primary=pts,
                    secondary_stat=reb,
                    tertiary_stat=ast,
                    fantasy_points=round(fpts, 2),
                    sport_metrics=metrics.model_dump(mode="python"),
                    source="nba_api",
                )
            )
        return list(players_map.values()), stats
