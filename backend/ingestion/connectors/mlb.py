"""Live MLB connector using official MLB Stats API + optional ``pybaseball`` Statcast enrichment."""

from __future__ import annotations

import importlib
import logging
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any, Literal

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
    MLBSportMetrics,
    NormalizedGame,
    PlayerStatRow,
)

logger = logging.getLogger(__name__)

MLB_STATS_API_BASE = "https://statsapi.mlb.com/api/v1"

_RETRACTABLE_OR_DOME_TEAMS: frozenset[str] = frozenset(
    {"ARI", "HOU", "MIA", "MIL", "SEA", "TB", "TEX", "TOR"}
)
_PARK_FACTORS: dict[str, float] = {
    "COL": 114.0,
    "CIN": 108.0,
    "BOS": 106.0,
    "CHC": 104.0,
    "PHI": 103.0,
    "NYY": 102.0,
    "LAD": 100.0,
    "ATL": 101.0,
    "HOU": 100.0,
    "ARI": 101.0,
}


def _map_mlb_status(abstract_state: str) -> GameStatus:
    lower = abstract_state.strip().lower()
    if "final" in lower:
        return "final"
    if "live" in lower or "progress" in lower:
        return "in_progress"
    if "postponed" in lower:
        return "postponed"
    return "scheduled"


class MLBConnector(SportConnector):
    """Live MLB Stats API connector with optional Statcast enrichment via ``pybaseball``."""

    league_id: LeagueId = "mlb"

    def fetch_live(
        self,
        season: int | None = None,
        data_dir: Path | None = None,
    ) -> IngestionBundle:
        del data_dir
        target_season = season or datetime.now(tz=UTC).year
        today = datetime.now(tz=UTC).date()
        start_date = (today - timedelta(days=7)).isoformat()
        end_date = (today + timedelta(days=2)).isoformat()

        teams_payload = self._http_get_json(
            f"{MLB_STATS_API_BASE}/teams",
            params={"sportId": 1, "season": target_season},
        )
        schedule_payload = self._http_get_json(
            f"{MLB_STATS_API_BASE}/schedule",
            params={
                "sportId": 1,
                "startDate": start_date,
                "endDate": end_date,
                "hydrate": "team,venue,weather,linescore",
            },
        )

        raw_dates = schedule_payload.get("dates") if isinstance(schedule_payload, dict) else []
        if not raw_dates:
            msg = (
                f"MLB Stats API returned zero games between {start_date} "
                f"and {end_date} (offseason)."
            )
            raise ConnectorUnavailableError(msg)

        teams = self._normalize_teams(teams_payload)
        team_by_id = {t.team_id: t for t in teams}
        statcast_lookup = self._load_optional_statcast(target_season)

        games: list[NormalizedGame] = []
        players_map: dict[str, PlayerRecord] = {}
        player_stats: list[PlayerStatRow] = []
        team_stats: list[TeamStatRow] = []

        for day_block in raw_dates:
            for g in day_block.get("games", []):
                game_pk = g.get("gamePk")
                if game_pk is None:
                    continue
                game = self._normalize_game(g, team_by_id, target_season)
                games.append(game)
                if game.status == "final":
                    self._ingest_boxscore(
                        game_pk=int(game_pk),
                        game=game,
                        statcast_lookup=statcast_lookup,
                        players_map=players_map,
                        player_stats=player_stats,
                        team_stats=team_stats,
                    )

        if not games:
            msg = "MLB Stats API schedule contained zero playable regular-season games."
            raise ConnectorUnavailableError(msg)

        league = CANONICAL_LEAGUES["mlb"].model_copy(update={"active_season": target_season})
        return IngestionBundle(
            league=league,
            teams=teams,
            players=list(players_map.values()),
            games=games,
            player_stats=player_stats,
            team_stats=team_stats,
            source="mlb_statsapi",
        )

    def _load_optional_statcast(self, season: int) -> dict[str, dict[str, float]]:
        """Optionally enrich hitters with Statcast metrics when ``pybaseball`` is installed."""
        lookup: dict[str, dict[str, float]] = {}
        try:
            pb = importlib.import_module("pybaseball")
            ev_df = pb.statcast_batter_exitvelo_barrels(season, minBBE=25)
            for row in ev_df.to_dict(orient="records"):
                pid = str(row.get("player_id") or "").strip()
                if pid:
                    lookup[pid] = {
                        "exit_velocity": safe_float(row.get("avg_hit_speed"), 89.0),
                        "barrel_pct": safe_float(row.get("brl_percent"), 8.5),
                    }
        except Exception:
            logger.debug("Optional pybaseball Statcast enrichment skipped.")
        return lookup

    def _normalize_teams(self, payload: Any) -> list[TeamRecord]:
        out: list[TeamRecord] = []
        if not isinstance(payload, dict):
            return out
        for item in payload.get("teams", []):
            abbr = str(item.get("abbreviation") or "").strip().upper()
            if not abbr:
                continue
            venue = item.get("venue") or {}
            league_obj = item.get("league") or {}
            div_obj = item.get("division") or {}
            out.append(
                TeamRecord(
                    team_id=f"mlb_{abbr.lower()}",
                    league_id="mlb",
                    abbreviation=abbr,
                    city=str(item.get("locationName") or abbr),
                    name=str(item.get("teamName") or abbr),
                    full_name=str(item.get("name") or abbr),
                    conference=str(league_obj.get("name") or "MLB"),
                    division=str(div_obj.get("name") or "MLB"),
                    venue_name=str(venue.get("name") or f"{abbr} Park"),
                    venue_city=str(item.get("locationName") or abbr),
                    altitude_ft=5280 if abbr == "COL" else 350,
                    is_dome=abbr in _RETRACTABLE_OR_DOME_TEAMS,
                    primary_color="#3B82F6",
                    secondary_color="#60A5FA",
                )
            )
        return out

    def _normalize_game(
        self,
        raw: dict[str, Any],
        team_by_id: dict[str, TeamRecord],
        season: int,
    ) -> NormalizedGame:
        game_pk = str(raw["gamePk"])
        teams_obj = raw.get("teams") or {}
        home_raw = teams_obj.get("home") or {}
        away_raw = teams_obj.get("away") or {}
        home_team_obj = home_raw.get("team") or {}
        away_team_obj = away_raw.get("team") or {}
        home_abbr = str(home_team_obj.get("abbreviation") or "HOM").upper()
        away_abbr = str(away_team_obj.get("abbreviation") or "AWY").upper()
        home_id = f"mlb_{home_abbr.lower()}"
        away_id = f"mlb_{away_abbr.lower()}"
        home_rec = team_by_id.get(home_id)
        away_rec = team_by_id.get(away_id)

        raw_dt = str(raw.get("gameDate") or "2026-07-04T20:00:00Z")
        try:
            start_dt = datetime.fromisoformat(raw_dt.replace("Z", "+00:00")).astimezone(UTC)
        except ValueError:
            start_dt = datetime(season, 7, 4, 20, 0, tzinfo=UTC)

        status_obj = raw.get("status") or {}
        status = _map_mlb_status(str(status_obj.get("abstractGameState") or "Preview"))
        weather_raw = raw.get("weather") or {}
        wind_text = str(weather_raw.get("wind") or "6 mph")
        wind_mph = safe_float(wind_text.split(" ")[0], 6.0)
        roof_type: Literal["dome", "retractable_closed", "outdoor"] = (
            "retractable_closed" if home_abbr in _RETRACTABLE_OR_DOME_TEAMS else "outdoor"
        )
        telemetry = compute_weather_telemetry(
            league_id="mlb",
            roof_type=roof_type,
            temp_f=safe_float(weather_raw.get("temp"), 74.0),
            wind_mph=wind_mph,
            gust_mph=wind_mph * 1.3,
            precip_pct=0.0,
            condition=str(weather_raw.get("condition") or "") or None,
        )
        venue_obj = raw.get("venue") or {}
        h_score = home_raw.get("score")
        a_score = away_raw.get("score")
        return NormalizedGame(
            game_id=f"mlb_{game_pk}",
            league_id="mlb",
            season=season,
            season_type="REG",
            week_or_slate=f"Slate {start_dt.date().isoformat()}",
            start_time_utc=start_dt,
            status=status,
            venue=str(venue_obj.get("name") or (home_rec.venue_name if home_rec else "Ballpark")),
            home_team_id=home_id,
            away_team_id=away_id,
            home_team_abbr=home_abbr,
            away_team_abbr=away_abbr,
            home_team_name=home_rec.full_name if home_rec else home_abbr,
            away_team_name=away_rec.full_name if away_rec else away_abbr,
            home_score=safe_int(h_score, 0) if h_score is not None else None,
            away_score=safe_int(a_score, 0) if a_score is not None else None,
            weather=weather_summary_dict(telemetry),
            weather_telemetry=telemetry,
            context={"park_factor": _PARK_FACTORS.get(home_abbr, 100.0)},
            source="mlb_statsapi",
        )

    def _ingest_boxscore(
        self,
        *,
        game_pk: int,
        game: NormalizedGame,
        statcast_lookup: dict[str, dict[str, float]],
        players_map: dict[str, PlayerRecord],
        player_stats: list[PlayerStatRow],
        team_stats: list[TeamStatRow],
    ) -> None:
        try:
            box = self._http_get_json(f"{MLB_STATS_API_BASE}/game/{game_pk}/boxscore")
        except ConnectorUnavailableError:
            return
        if not isinstance(box, dict):
            return
        teams_data = box.get("teams") or {}
        park_factor = _PARK_FACTORS.get(game.home_team_abbr, 100.0)
        gdate: date = game.start_time_utc.date()

        for side_key, is_home in (("home", True), ("away", False)):
            side_obj = teams_data.get(side_key) or {}
            team_id = game.home_team_id if is_home else game.away_team_id
            team_abbr = game.home_team_abbr if is_home else game.away_team_abbr
            opp_id = game.away_team_id if is_home else game.home_team_id
            opp_abbr = game.away_team_abbr if is_home else game.home_team_abbr
            pts_for = float(game.home_score or 0) if is_home else float(game.away_score or 0)
            pts_against = float(game.away_score or 0) if is_home else float(game.home_score or 0)
            team_stats.append(
                TeamStatRow(
                    team_stat_id=f"{game.game_id}_{team_id}",
                    game_id=game.game_id,
                    team_id=team_id,
                    team_abbr=team_abbr,
                    opponent_team_id=opp_id,
                    opponent_abbr=opp_abbr,
                    league_id="mlb",
                    season=game.season,
                    week_or_slate=game.week_or_slate,
                    game_date=gdate,
                    is_home=is_home,
                    points_for=pts_for,
                    points_against=pts_against,
                    pace_or_plays=9.0,
                    off_efficiency=pts_for,
                    def_efficiency=pts_against,
                    win=pts_for > pts_against,
                    sport_metrics={"park_factor": park_factor},
                    source="mlb_statsapi",
                )
            )

            for raw_p in (side_obj.get("players") or {}).values():
                person = raw_p.get("person") or {}
                raw_pid = str(person.get("id") or "").strip()
                if not raw_pid:
                    continue
                full_name = str(person.get("fullName") or raw_pid)
                pos_obj = raw_p.get("position") or {}
                pos = str(pos_obj.get("abbreviation") or "DH").upper()
                player_id = f"mlb_{raw_pid}"
                if player_id not in players_map:
                    parts = full_name.split(" ", 1)
                    players_map[player_id] = PlayerRecord(
                        player_id=player_id,
                        league_id="mlb",
                        team_id=team_id,
                        full_name=full_name,
                        first_name=parts[0],
                        last_name=parts[1] if len(parts) > 1 else parts[0],
                        position="SP" if pos == "P" else pos,
                        status="ACTIVE_VERIFIED",
                        external_ids={"mlb_id": raw_pid},
                    )
                pstats = raw_p.get("stats") or {}
                batting = pstats.get("batting") or {}
                pitching = pstats.get("pitching") or {}
                if not batting and not pitching:
                    continue

                sc = statcast_lookup.get(raw_pid, {})
                hits = safe_float(batting.get("hits"), 0.0)
                tb = safe_float(batting.get("totalBases"), hits)
                hrs = safe_float(batting.get("homeRuns"), 0.0)
                rbis = safe_float(batting.get("rbi"), 0.0)
                so = safe_float(batting.get("strikeOuts"), 0.0)
                bb = safe_float(batting.get("baseOnBalls"), 0.0)
                ip = safe_float(pitching.get("inningsPitched"), 0.0)
                er = safe_float(pitching.get("earnedRuns"), 0.0)
                pk = safe_float(pitching.get("strikeOuts"), 0.0)
                is_pitcher = ip > 0 or pos == "P"

                metrics = MLBSportMetrics(
                    exit_velocity=sc.get("exit_velocity", 89.2),
                    barrel_pct=sc.get("barrel_pct", 8.8),
                    xba=round(min(0.450, max(0.150, 0.245 + 0.015 * hits)), 3),
                    xwoba=round(min(0.550, max(0.220, 0.315 + 0.025 * tb)), 3),
                    stuff_plus=102.0 if is_pitcher else 100.0,
                    whiff_pct=round(min(50.0, 24.0 + pk * 1.4), 1) if is_pitcher else 22.0,
                    pitch_mix="4-Seam/Slider/Changeup",
                    park_factor=park_factor,
                    handedness_split="RHP",
                    hits=hits,
                    total_bases=tb,
                    home_runs=hrs,
                    rbis=rbis,
                    strikeouts=so,
                    walks=bb,
                    innings_pitched=ip,
                    earned_runs=er,
                    pitcher_strikeouts=pk,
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
                        league_id="mlb",
                        season=game.season,
                        week_or_slate=game.week_or_slate,
                        game_date=gdate,
                        is_home=is_home,
                        position="SP" if is_pitcher else pos,
                        minutes_or_snaps=round(
                            ip * 16.0
                            if is_pitcher
                            else max(1.0, safe_float(batting.get("plateAppearances"), 4.0)),
                            1,
                        ),
                        usage_rate=round(
                            metrics.whiff_pct if is_pitcher else metrics.barrel_pct, 2
                        ),
                        points_or_primary=pk if is_pitcher else tb,
                        secondary_stat=ip if is_pitcher else hits,
                        tertiary_stat=er if is_pitcher else rbis,
                        fantasy_points=round(
                            pk * 2.0 + ip * 2.25 - er * 2.0
                            if is_pitcher
                            else tb * 2.5 + rbis * 2.0 + bb * 2.0,
                            2,
                        ),
                        sport_metrics=metrics.model_dump(mode="python"),
                        source="mlb_statsapi",
                    )
                )
