"""Base abstractions, weather telemetry gauge, and HTTP helpers for sport connectors."""

from __future__ import annotations

import logging
import math
import time
from abc import ABC, abstractmethod
from collections.abc import Mapping
from pathlib import Path
from typing import Any, Literal

import httpx

from backend.db.repository import LeagueRecord, PlayerRecord, TeamRecord, TeamStatRow
from contracts.models import (
    ContractModel,
    GameWeatherTelemetry,
    LeagueId,
    NormalizedGame,
    PlayerStatRow,
    WeatherSeverity,
)

logger = logging.getLogger(__name__)

ROTATING_USER_AGENTS: tuple[str, ...] = (
    (
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36"
    ),
    (
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 "
        "(KHTML, like Gecko) Version/18.0 Safari/605.1.15"
    ),
    ("Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:130.0) Gecko/20100101 Firefox/130.0"),
)

CANONICAL_LEAGUES: dict[LeagueId, LeagueRecord] = {
    "nfl": LeagueRecord(
        league_id="nfl",
        name="National Football League",
        sport="football",
        season_format="weekly_18",
        active_season=2026,
        in_season=True,
        primary_accent="#10B981",
        secondary_accent="#34D399",
    ),
    "nba": LeagueRecord(
        league_id="nba",
        name="National Basketball Association",
        sport="basketball",
        season_format="daily_slate",
        active_season=2026,
        in_season=True,
        primary_accent="#F97316",
        secondary_accent="#FB923C",
    ),
    "mlb": LeagueRecord(
        league_id="mlb",
        name="Major League Baseball",
        sport="baseball",
        season_format="daily_series",
        active_season=2026,
        in_season=True,
        primary_accent="#3B82F6",
        secondary_accent="#60A5FA",
    ),
    "nhl": LeagueRecord(
        league_id="nhl",
        name="National Hockey League",
        sport="hockey",
        season_format="daily_slate",
        active_season=2026,
        in_season=True,
        primary_accent="#06B6D4",
        secondary_accent="#22D3EE",
    ),
}


class ConnectorUnavailableError(RuntimeError):
    """Raised when a live connector cannot fetch data so auto mode degrades cleanly."""


class IngestionBundle(ContractModel):
    """Validated multi-table output bundle produced by any sport connector or replay run."""

    league: LeagueRecord
    teams: list[TeamRecord]
    players: list[PlayerRecord]
    games: list[NormalizedGame]
    player_stats: list[PlayerStatRow]
    team_stats: list[TeamStatRow]
    source: str
    fallback_reason: str | None = None


def safe_float(value: Any, default: float = 0.0) -> float:
    """Convert any scalar to a strictly finite float, falling back to ``default``."""
    if value is None or isinstance(value, bool):
        return default
    try:
        parsed = float(value)
    except (TypeError, ValueError):
        return default
    if not math.isfinite(parsed):
        return default
    return parsed


def safe_int(value: Any, default: int = 0) -> int:
    """Convert any scalar to an int via finite float parsing."""
    return round(safe_float(value, float(default)))


def compute_weather_telemetry(
    *,
    league_id: LeagueId,
    roof_type: Literal["dome", "retractable_closed", "outdoor"],
    temp_f: float = 70.0,
    wind_mph: float = 0.0,
    gust_mph: float = 0.0,
    precip_pct: float = 0.0,
    condition: str | None = None,
) -> GameWeatherTelemetry:
    """Compute canonical TugDaddyBets 0-100 Weather Script Risk Gauge & volume shifts."""
    clean_temp = safe_float(temp_f, 70.0)
    clean_wind = max(0.0, safe_float(wind_mph, 0.0))
    clean_gust = max(clean_wind, safe_float(gust_mph, clean_wind))
    clean_precip = min(100.0, max(0.0, safe_float(precip_pct, 0.0)))

    if roof_type in ("dome", "retractable_closed") or league_id in ("nba", "nhl"):
        if league_id == "nba":
            default_cond = "Climate-Controlled Arena"
            indoor_temp = 69.0
            risk = 4
            callout = "Indoor hardwood arena — zero weather variance; pace & rest drive tempo."
            pass_delta = 0.0
        elif league_id == "nhl":
            default_cond = "Climate-Controlled Ice Rink"
            indoor_temp = 61.0
            risk = 4
            callout = "Controlled rink environment — clean ice quality; shot volume unaffected."
            pass_delta = 0.0
        else:
            default_cond = (
                "Retractable Roof Closed"
                if roof_type == "retractable_closed"
                else "Indoor Fast Track"
            )
            indoor_temp = 70.0
            risk = 6
            callout = (
                "Dome/closed-roof fast track — zero wind drag, "
                "boosted aerial & offensive efficiency."
            )
            pass_delta = 1.8 if league_id == "nfl" else 0.0

        return GameWeatherTelemetry(
            roof_type="dome" if league_id in ("nba", "nhl") else roof_type,
            temp_f=indoor_temp,
            wind_mph=0.0,
            gust_mph=0.0,
            precip_pct=0.0,
            condition=condition or default_cond,
            severity="dome",
            risk_score=risk,
            alters_game_script=False,
            script_callout=callout,
            pass_volume_delta_pct=pass_delta,
            rush_volume_delta_pct=0.0,
            short_target_boost_pct=0.0,
        )

    wind_score = min(65.0, max(0.0, (clean_wind - 5.0) * 3.2))
    precip_score = min(35.0, clean_precip * 0.38)
    temp_penalty = 0.0
    if clean_temp < 42.0:
        temp_penalty = min(15.0, (42.0 - clean_temp) * 0.45)
    elif clean_temp > 84.0:
        temp_penalty = min(10.0, (clean_temp - 84.0) * 0.35)
    gust_bonus = min(10.0, max(0.0, (clean_gust - clean_wind - 5.0) * 0.5))

    risk_score = round(min(100.0, max(0.0, wind_score + precip_score + temp_penalty + gust_bonus)))

    severity: WeatherSeverity
    if risk_score < 15:
        severity = "ideal"
    elif risk_score < 32:
        severity = "low"
    elif risk_score < 55:
        severity = "moderate"
    elif risk_score < 78:
        severity = "high"
    else:
        severity = "severe"

    alters_script = risk_score >= 45
    if league_id == "nfl" and alters_script:
        excess = float(risk_score - 35)
        pass_delta = -round(min(16.0, excess * 0.22), 2)
        rush_delta = round(min(14.0, excess * 0.19), 2)
        short_delta = round(min(11.0, excess * 0.14), 2)
    elif league_id == "nfl" and risk_score >= 25:
        pass_delta = -round((risk_score - 20) * 0.10, 2)
        rush_delta = round((risk_score - 20) * 0.08, 2)
        short_delta = round((risk_score - 20) * 0.06, 2)
    else:
        pass_delta = 0.0
        rush_delta = 0.0
        short_delta = 0.0

    if condition:
        resolved_condition = condition
    elif clean_precip >= 50.0 and clean_temp <= 34.0:
        resolved_condition = "Heavy Snow & Gusts"
    elif clean_precip >= 45.0:
        resolved_condition = "Rain & Crosswinds"
    elif clean_wind >= 18.0:
        resolved_condition = "High Crosswinds"
    elif clean_wind >= 11.0:
        resolved_condition = "Breezy Outdoor"
    else:
        resolved_condition = "Clear Outdoor"

    if alters_script:
        if league_id == "nfl":
            callout = (
                f"High-risk outdoor script ({clean_wind:.1f} mph wind, "
                f"{clean_gust:.1f} mph gusts, {clean_precip:.0f}% precip): "
                "depresses deep passing and shifts volume to rush & checkdowns."
            )
        else:
            callout = (
                f"Outdoor wind/weather alert ({clean_wind:.1f} mph wind, {clean_temp:.0f}°F): "
                "meaningful fly-ball carry & pitcher command volatility."
            )
    else:
        callout = (
            f"Clean outdoor conditions ({clean_temp:.0f}°F, {clean_wind:.1f} mph wind): "
            "minimal script distortion expected."
        )

    return GameWeatherTelemetry(
        roof_type="outdoor",
        temp_f=round(clean_temp, 1),
        wind_mph=round(clean_wind, 1),
        gust_mph=round(clean_gust, 1),
        precip_pct=round(clean_precip, 1),
        condition=resolved_condition,
        severity=severity,
        risk_score=risk_score,
        alters_game_script=alters_script,
        script_callout=callout,
        pass_volume_delta_pct=pass_delta,
        rush_volume_delta_pct=rush_delta,
        short_target_boost_pct=short_delta,
    )


def weather_summary_dict(
    telemetry: GameWeatherTelemetry,
) -> dict[str, str | float | int | bool | None]:
    """Mirror ``GameWeatherTelemetry`` into the compact ``games.weather_json`` payload."""
    return {
        "roof_type": telemetry.roof_type,
        "temp_f": telemetry.temp_f,
        "wind_mph": telemetry.wind_mph,
        "gust_mph": telemetry.gust_mph,
        "precip_pct": telemetry.precip_pct,
        "condition": telemetry.condition,
        "severity": telemetry.severity,
        "risk_score": telemetry.risk_score,
        "alters_game_script": telemetry.alters_game_script,
    }


class SportConnector(ABC):
    """Abstract protocol for live multi-sport ingestion connectors."""

    league_id: LeagueId

    @abstractmethod
    def fetch_live(
        self,
        season: int | None = None,
        data_dir: Path | None = None,
    ) -> IngestionBundle:
        """Fetch live schedule, rosters, and box/advanced stats for this league.

        Must raise ``ConnectorUnavailableError`` when an optional dependency is not
        installed, network/upstream fails, or the league has no in-season data,
        allowing ``--mode auto`` to fall back cleanly.
        """

    def _http_get_json(
        self,
        url: str,
        *,
        params: Mapping[str, str | int | float] | None = None,
        headers: Mapping[str, str] | None = None,
        timeout: float = 12.0,
        max_retries: int = 3,
        base_backoff: float = 0.6,
    ) -> Any:
        """Fetch JSON with rotating User-Agent headers and exponential backoff."""
        last_exc: Exception | None = None
        for attempt in range(max_retries):
            req_headers = {
                "User-Agent": ROTATING_USER_AGENTS[attempt % len(ROTATING_USER_AGENTS)],
                "Accept": "application/json",
            }
            if headers:
                req_headers.update(headers)
            try:
                with httpx.Client(timeout=timeout, follow_redirects=True) as client:
                    resp = client.get(url, params=params, headers=req_headers)
                if resp.status_code in (429, 500, 502, 503, 504):
                    raise httpx.HTTPStatusError(
                        f"Transient upstream status {resp.status_code}",
                        request=resp.request,
                        response=resp,
                    )
                resp.raise_for_status()
                return resp.json()
            except (httpx.HTTPError, ValueError) as exc:
                last_exc = exc
                if attempt + 1 < max_retries:
                    time.sleep(base_backoff * (2**attempt))
        msg = (
            f"HTTP GET failed for {self.league_id} after {max_retries} attempts: "
            f"{type(last_exc).__name__}"
        )
        raise ConnectorUnavailableError(msg) from last_exc
