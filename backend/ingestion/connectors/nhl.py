"""Live NHL connector using official NHL Web API (``https://api-web.nhle.com/v1/``)."""

from __future__ import annotations

import logging
from datetime import UTC, date, datetime
from pathlib import Path
from typing import Any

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
    NHLSportMetrics,
    NormalizedGame,
    PlayerStatRow,
)

logger = logging.getLogger(__name__)

NHL_WEB_API_BASE = "https://api-web.nhle.com/v1"


def _parse_toi_minutes(raw_toi: Any) -> float:
    text = str(raw_toi or "0:00").strip()
    if ":" not in text:
        return max(0.0, safe_float(text, 0.0))
    parts = text.split(":", 1)
    mins = safe_float(parts[0], 0.0)
    secs = safe_float(parts[1], 0.0)
    return round(max(0.0, mins + secs / 60.0), 2)


def _map_nhl_status(game_state: str) -> GameStatus:
    state = game_state.strip().upper()
    if state in {"FINAL", "OFF"}:
        return "final"
    if state in {"LIVE", "CRIT"}:
        return "in_progress"
    return "scheduled"


class NHLConnector(SportConnector):
    """Live NHL connector fetching schedule, standings, boxscores, and micro-stats."""

    league_id: LeagueId = "nhl"

    def fetch_live(
        self,
        season: int | None = None,
        data_dir: Path | None = None,
    ) -> IngestionBundle:
        del data_dir
        target_season = season or datetime.now(tz=UTC).year

        standings_payload = self._http_get_json(f"{NHL_WEB_API_BASE}/standings/now")
        schedule_payload = self._http_get_json(f"{NHL_WEB_API_BASE}/schedule/now")

        game_week = schedule_payload.get("gameWeek") if isinstance(schedule_payload, dict) else []
        if not game_week:
            msg = "NHL Web API returned an empty schedule week (offseason)."
            raise ConnectorUnavailableError(msg)

        teams = self._normalize_teams(standings_payload)
        team_by_abbr = {t.abbreviation: t for t in teams}
        telemetry = compute_weather_telemetry(league_id="nhl", roof_type="dome")
        weather_dict = weather_summary_dict(telemetry)

        games: list[NormalizedGame] = []
        players_map: dict[str, PlayerRecord] = {}
        player_stats: list[PlayerStatRow] = []
        team_stats: list[TeamStatRow] = []

        for day_obj in game_week:
            for raw_g in day_obj.get("games", []):
                raw_gid = raw_g.get("id")
                if raw_gid is None:
                    continue
                home_obj = raw_g.get("homeTeam") or {}
                away_obj = raw_g.get("awayTeam") or {}
                home_abbr = str(home_obj.get("abbrev") or "HOM").upper()
                away_abbr = str(away_obj.get("abbrev") or "AWY").upper()
                home_rec = team_by_abbr.get(home_abbr)
                away_rec = team_by_abbr.get(away_abbr)

                raw_start = str(raw_g.get("startTimeUTC") or "2026-12-23T00:00:00Z")
                try:
                    start_dt = datetime.fromisoformat(raw_start.replace("Z", "+00:00")).astimezone(
                        UTC
                    )
                except ValueError:
                    start_dt = datetime(target_season, 12, 23, 0, 0, tzinfo=UTC)

                status = _map_nhl_status(str(raw_g.get("gameState") or "FUT"))
                venue_obj = raw_g.get("venue") or {}
                venue_name = str(venue_obj.get("default") or "") or (
                    home_rec.venue_name if home_rec else f"{home_abbr} Arena"
                )
                game = NormalizedGame(
                    game_id=f"nhl_{raw_gid}",
                    league_id="nhl",
                    season=target_season,
                    season_type="REG",
                    week_or_slate=f"Slate {start_dt.date().isoformat()}",
                    start_time_utc=start_dt,
                    status=status,
                    venue=venue_name,
                    home_team_id=f"nhl_{home_abbr.lower()}",
                    away_team_id=f"nhl_{away_abbr.lower()}",
                    home_team_abbr=home_abbr,
                    away_team_abbr=away_abbr,
                    home_team_name=home_rec.full_name if home_rec else home_abbr,
                    away_team_name=away_rec.full_name if away_rec else away_abbr,
                    home_score=safe_int(home_obj.get("score"), 0) if status == "final" else None,
                    away_score=safe_int(away_obj.get("score"), 0) if status == "final" else None,
                    weather=weather_dict,
                    weather_telemetry=telemetry,
                    context={"altitude_ft": home_rec.altitude_ft if home_rec else 400},
                    source="nhl_web_api",
                )
                games.append(game)
                if status == "final":
                    self._ingest_boxscore(
                        raw_game_id=str(raw_gid),
                        game=game,
                        players_map=players_map,
                        player_stats=player_stats,
                        team_stats=team_stats,
                    )

        if not games:
            msg = "NHL Web API schedule had zero games."
            raise ConnectorUnavailableError(msg)

        league = CANONICAL_LEAGUES["nhl"].model_copy(update={"active_season": target_season})
        return IngestionBundle(
            league=league,
            teams=teams,
            players=list(players_map.values()),
            games=games,
            player_stats=player_stats,
            team_stats=team_stats,
            source="nhl_web_api",
        )

    def _normalize_teams(self, payload: Any) -> list[TeamRecord]:
        out: list[TeamRecord] = []
        seen: set[str] = set()
        if not isinstance(payload, dict):
            return out
        for row in payload.get("standings", []):
            abbr_obj = row.get("teamAbbrev") or {}
            abbr = (
                str(abbr_obj.get("default") if isinstance(abbr_obj, dict) else abbr_obj)
                .strip()
                .upper()
            )
            if not abbr or abbr in seen:
                continue
            seen.add(abbr)
            name_obj = row.get("teamName") or {}
            place_obj = row.get("placeName") or {}
            full_name = (
                str(name_obj.get("default") if isinstance(name_obj, dict) else name_obj) or abbr
            )
            city = (
                str(place_obj.get("default") if isinstance(place_obj, dict) else place_obj) or abbr
            )
            nick = full_name.replace(city, "").strip() or full_name
            out.append(
                TeamRecord(
                    team_id=f"nhl_{abbr.lower()}",
                    league_id="nhl",
                    abbreviation=abbr,
                    city=city,
                    name=nick,
                    full_name=full_name,
                    conference=str(row.get("conferenceName") or "NHL"),
                    division=str(row.get("divisionName") or "NHL"),
                    venue_name=f"{full_name} Arena",
                    venue_city=city,
                    altitude_ft=5280 if abbr == "COL" else 400,
                    is_dome=True,
                    primary_color="#06B6D4",
                    secondary_color="#22D3EE",
                )
            )
        return out

    def _ingest_boxscore(
        self,
        *,
        raw_game_id: str,
        game: NormalizedGame,
        players_map: dict[str, PlayerRecord],
        player_stats: list[PlayerStatRow],
        team_stats: list[TeamStatRow],
    ) -> None:
        try:
            box = self._http_get_json(f"{NHL_WEB_API_BASE}/gamecenter/{raw_game_id}/boxscore")
        except ConnectorUnavailableError:
            return
        if not isinstance(box, dict):
            return
        pbg = box.get("playerByGameStats") or {}
        gdate: date = game.start_time_utc.date()

        for side_key, is_home in (("homeTeam", True), ("awayTeam", False)):
            side_stats = pbg.get(side_key) or {}
            team_id = game.home_team_id if is_home else game.away_team_id
            team_abbr = game.home_team_abbr if is_home else game.away_team_abbr
            opp_id = game.away_team_id if is_home else game.home_team_id
            opp_abbr = game.away_team_abbr if is_home else game.home_team_abbr
            pts_for = float(game.home_score or 0) if is_home else float(game.away_score or 0)
            pts_against = float(game.away_score or 0) if is_home else float(game.home_score or 0)

            skaters: list[dict[str, Any]] = [
                *(side_stats.get("forwards") or []),
                *(side_stats.get("defense") or []),
            ]
            goalies: list[dict[str, Any]] = list(side_stats.get("goalies") or [])
            team_sog = sum(safe_float(s.get("sog"), 0.0) for s in skaters)

            team_stats.append(
                TeamStatRow(
                    team_stat_id=f"{game.game_id}_{team_id}",
                    game_id=game.game_id,
                    team_id=team_id,
                    team_abbr=team_abbr,
                    opponent_team_id=opp_id,
                    opponent_abbr=opp_abbr,
                    league_id="nhl",
                    season=game.season,
                    week_or_slate=game.week_or_slate,
                    game_date=gdate,
                    is_home=is_home,
                    points_for=pts_for,
                    points_against=pts_against,
                    pace_or_plays=max(1.0, team_sog),
                    off_efficiency=round(team_sog * 0.095, 2),
                    def_efficiency=round(pts_against, 2),
                    win=pts_for > pts_against,
                    sport_metrics={"shots_on_goal": team_sog},
                    source="nhl_web_api",
                )
            )

            for sk in skaters:
                raw_pid = str(sk.get("playerId") or "").strip()
                if not raw_pid:
                    continue
                name_obj = sk.get("name") or {}
                full_name = str(
                    name_obj.get("default") if isinstance(name_obj, dict) else name_obj or raw_pid
                )
                pos = str(sk.get("position") or "F").upper()
                player_id = f"nhl_{raw_pid}"
                if player_id not in players_map:
                    parts = full_name.split(" ", 1)
                    players_map[player_id] = PlayerRecord(
                        player_id=player_id,
                        league_id="nhl",
                        team_id=team_id,
                        full_name=full_name,
                        first_name=parts[0],
                        last_name=parts[1] if len(parts) > 1 else parts[0],
                        position=pos,
                        status="ACTIVE_VERIFIED",
                        external_ids={"nhl_id": raw_pid},
                    )
                goals = safe_float(sk.get("goals"), 0.0)
                assists = safe_float(sk.get("assists"), 0.0)
                sog = safe_float(sk.get("sog"), 0.0)
                hits = safe_float(sk.get("hits"), 0.0)
                blocks = safe_float(sk.get("blockedShots"), 0.0)
                toi = _parse_toi_minutes(sk.get("toi"))
                xg = round(sog * 0.095 + goals * 0.12, 3)
                hdc = round(sog * 0.35, 1)
                pp_share = round(min(100.0, (toi / 22.0) * 65.0), 1)
                metrics = NHLSportMetrics(
                    xg=xg,
                    xgf_pct=52.0,
                    corsi_pct=51.5,
                    fenwick_pct=51.0,
                    high_danger_chances=hdc,
                    goalie_gsax=0.0,
                    toi_minutes=toi,
                    pp_toi_share=pp_share,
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
                        stat_id=f"{game.game_id}_{player_id}",
                        game_id=game.game_id,
                        player_id=player_id,
                        player_name=full_name,
                        team_id=team_id,
                        team_abbr=team_abbr,
                        opponent_team_id=opp_id,
                        opponent_abbr=opp_abbr,
                        league_id="nhl",
                        season=game.season,
                        week_or_slate=game.week_or_slate,
                        game_date=gdate,
                        is_home=is_home,
                        position=pos,
                        minutes_or_snaps=toi,
                        usage_rate=min(100.0, round(pp_share, 2)),
                        points_or_primary=sog,
                        secondary_stat=goals,
                        tertiary_stat=assists,
                        fantasy_points=round(
                            goals * 8.5 + assists * 5.0 + sog * 1.5 + blocks * 1.3, 2
                        ),
                        sport_metrics=metrics.model_dump(mode="python"),
                        source="nhl_web_api",
                    )
                )

            for gl in goalies:
                raw_pid = str(gl.get("playerId") or "").strip()
                toi = _parse_toi_minutes(gl.get("toi"))
                if not raw_pid or toi <= 0.0:
                    continue
                name_obj = gl.get("name") or {}
                full_name = str(
                    name_obj.get("default") if isinstance(name_obj, dict) else name_obj or raw_pid
                )
                player_id = f"nhl_{raw_pid}"
                if player_id not in players_map:
                    parts = full_name.split(" ", 1)
                    players_map[player_id] = PlayerRecord(
                        player_id=player_id,
                        league_id="nhl",
                        team_id=team_id,
                        full_name=full_name,
                        first_name=parts[0],
                        last_name=parts[1] if len(parts) > 1 else parts[0],
                        position="G",
                        status="ACTIVE_VERIFIED",
                        external_ids={"nhl_id": raw_pid},
                    )
                save_str = str(gl.get("saveShotsAgainst") or "0/0")
                if "/" in save_str:
                    s_parts = save_str.split("/", 1)
                    saves = safe_float(s_parts[0], 0.0)
                    sa = safe_float(s_parts[1], saves)
                else:
                    saves = safe_float(gl.get("saves"), 0.0)
                    sa = safe_float(gl.get("shotsAgainst"), saves)
                ga = max(0.0, sa - saves)
                expected_ga = sa * 0.092
                gsax = round(expected_ga - ga, 3)
                metrics = NHLSportMetrics(
                    xg=0.0,
                    xgf_pct=50.0,
                    corsi_pct=50.0,
                    fenwick_pct=50.0,
                    high_danger_chances=0.0,
                    goalie_gsax=gsax,
                    toi_minutes=toi,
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
                        stat_id=f"{game.game_id}_{player_id}",
                        game_id=game.game_id,
                        player_id=player_id,
                        player_name=full_name,
                        team_id=team_id,
                        team_abbr=team_abbr,
                        opponent_team_id=opp_id,
                        opponent_abbr=opp_abbr,
                        league_id="nhl",
                        season=game.season,
                        week_or_slate=game.week_or_slate,
                        game_date=gdate,
                        is_home=is_home,
                        position="G",
                        minutes_or_snaps=toi,
                        usage_rate=100.0,
                        points_or_primary=saves,
                        secondary_stat=ga,
                        tertiary_stat=gsax,
                        fantasy_points=round(
                            saves * 0.7 - ga * 3.5 + (6.0 if pts_for > pts_against else 0.0), 2
                        ),
                        sport_metrics=metrics.model_dump(mode="python"),
                        source="nhl_web_api",
                    )
                )
