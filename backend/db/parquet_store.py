"""Partitioned Parquet snapshot exporter for the TugDaddyBets lakehouse.

Exports analytical tables from DuckDB to:
    ``${DATA_DIR}/parquet/{league}/{table}.parquet``
using ZSTD compression and atomic file replacement.
"""

from __future__ import annotations

import os
from collections.abc import Sequence
from pathlib import Path

import duckdb

from backend.db.connection import resolve_data_dir
from contracts.models import LeagueId, SportFilter

VALID_LEAGUES: tuple[LeagueId, ...] = ("nfl", "nba", "mlb", "nhl")

LEAGUE_PARTITIONED_TABLES: tuple[str, ...] = (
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
)

CORE_INGESTION_TABLES: tuple[str, ...] = (
    "leagues",
    "teams",
    "players",
    "games",
    "player_game_stats",
    "team_game_stats",
    "odds_snapshots",
)


def _quote_sql_string(value: str) -> str:
    """Safely quote a validated string literal for DuckDB COPY statements."""
    return "'" + value.replace("'", "''") + "'"


class ParquetStore:
    """Manages partitioned Parquet exports under ``${DATA_DIR}/parquet/{league}/``."""

    def __init__(self, data_dir: Path | str | None = None) -> None:
        self._data_dir = resolve_data_dir(data_dir)
        self._parquet_root = self._data_dir / "parquet"

    @property
    def parquet_root(self) -> Path:
        """Root directory for Parquet snapshots."""
        return self._parquet_root

    def league_dir(self, league_id: LeagueId) -> Path:
        """Return directory path for a specific league's Parquet snapshots."""
        if league_id not in VALID_LEAGUES:
            msg = f"Unsupported league_id for Parquet export: {league_id!r}"
            raise ValueError(msg)
        return self._parquet_root / league_id

    def table_path(self, league_id: LeagueId, table: str) -> Path:
        """Return destination path ``${DATA_DIR}/parquet/{league}/{table}.parquet``."""
        if table not in LEAGUE_PARTITIONED_TABLES:
            msg = f"Unsupported table for league Parquet export: {table!r}"
            raise ValueError(msg)
        return self.league_dir(league_id) / f"{table}.parquet"

    def export_table(
        self,
        con: duckdb.DuckDBPyConnection,
        league_id: LeagueId,
        table: str,
    ) -> Path:
        """Atomically export one league-partitioned table to Parquet."""
        if league_id not in VALID_LEAGUES:
            msg = f"Unsupported league_id: {league_id!r}"
            raise ValueError(msg)
        if table not in LEAGUE_PARTITIONED_TABLES:
            msg = f"Unsupported table: {table!r}"
            raise ValueError(msg)

        dest = self.table_path(league_id, table)
        dest.parent.mkdir(parents=True, exist_ok=True)
        tmp_path = dest.with_suffix(".parquet.tmp")
        if tmp_path.exists():
            tmp_path.unlink()

        league_lit = _quote_sql_string(league_id)
        tmp_lit = _quote_sql_string(str(tmp_path.resolve()))
        con.execute(
            f"COPY (SELECT * FROM {table} WHERE league_id = {league_lit}) "
            f"TO {tmp_lit} (FORMAT PARQUET, COMPRESSION ZSTD)"
        )
        os.replace(tmp_path, dest)
        return dest

    def export_league(
        self,
        con: duckdb.DuckDBPyConnection,
        league_id: LeagueId,
        tables: Sequence[str] = LEAGUE_PARTITIONED_TABLES,
    ) -> list[Path]:
        """Export all requested tables for a single league."""
        written: list[Path] = []
        for table in tables:
            written.append(self.export_table(con, league_id, table))
        return written

    def export_all(
        self,
        con: duckdb.DuckDBPyConnection,
        sport: SportFilter = "all",
        tables: Sequence[str] = LEAGUE_PARTITIONED_TABLES,
        *,
        include_pipeline_runs: bool = True,
    ) -> list[Path]:
        """Export Parquet snapshots for one league or all four leagues."""
        target_leagues: tuple[LeagueId, ...] = VALID_LEAGUES if sport == "all" else (sport,)
        written: list[Path] = []
        for lg in target_leagues:
            written.extend(self.export_league(con, lg, tables=tables))

        if include_pipeline_runs:
            global_dir = self._parquet_root / "_global"
            global_dir.mkdir(parents=True, exist_ok=True)
            dest = global_dir / "pipeline_runs.parquet"
            tmp_path = dest.with_suffix(".parquet.tmp")
            if tmp_path.exists():
                tmp_path.unlink()
            tmp_lit = _quote_sql_string(str(tmp_path.resolve()))
            con.execute(
                f"COPY (SELECT * FROM pipeline_runs) TO {tmp_lit} "
                f"(FORMAT PARQUET, COMPRESSION ZSTD)"
            )
            os.replace(tmp_path, dest)
            written.append(dest)

        return written


def export_league_parquet(
    con: duckdb.DuckDBPyConnection,
    league_id: LeagueId,
    data_dir: Path | str | None = None,
    tables: Sequence[str] = LEAGUE_PARTITIONED_TABLES,
) -> list[Path]:
    """Convenience function exporting a single league's Parquet snapshots."""
    store = ParquetStore(data_dir=data_dir)
    return store.export_league(con, league_id, tables=tables)


def export_all_parquet(
    con: duckdb.DuckDBPyConnection,
    sport: SportFilter = "all",
    data_dir: Path | str | None = None,
    tables: Sequence[str] = LEAGUE_PARTITIONED_TABLES,
    *,
    include_pipeline_runs: bool = True,
) -> list[Path]:
    """Convenience function exporting Parquet snapshots for ``sport`` (default ``all``)."""
    store = ParquetStore(data_dir=data_dir)
    return store.export_all(
        con,
        sport=sport,
        tables=tables,
        include_pipeline_runs=include_pipeline_runs,
    )
