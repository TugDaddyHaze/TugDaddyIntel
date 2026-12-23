"""Live multi-sport connector registry for NFL, NBA, MLB, and NHL."""

from __future__ import annotations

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
from backend.ingestion.connectors.mlb import MLBConnector
from backend.ingestion.connectors.nba import NBAConnector
from backend.ingestion.connectors.nfl import NFLConnector
from backend.ingestion.connectors.nhl import NHLConnector
from contracts.models import LeagueId


def get_connector(league_id: LeagueId) -> SportConnector:
    """Instantiate the live sport connector for ``league_id``."""
    connectors: dict[LeagueId, type[SportConnector]] = {
        "nfl": NFLConnector,
        "nba": NBAConnector,
        "mlb": MLBConnector,
        "nhl": NHLConnector,
    }
    cls = connectors[league_id]
    return cls()


__all__ = [
    "CANONICAL_LEAGUES",
    "ConnectorUnavailableError",
    "IngestionBundle",
    "MLBConnector",
    "NBAConnector",
    "NFLConnector",
    "NHLConnector",
    "SportConnector",
    "compute_weather_telemetry",
    "get_connector",
    "safe_float",
    "safe_int",
    "weather_summary_dict",
]
