"""DuckDB lakehouse & Parquet storage layer for TugDaddyBets v2.0."""

from backend.db.connection import (
    DB_FILENAME,
    DEFAULT_DATA_DIR,
    SCHEMA_PATH,
    DatabaseManager,
    get_connection,
    get_db_manager,
    init_db,
    init_schema,
    load_schema_sql,
    resolve_data_dir,
    resolve_db_path,
)
from backend.db.parquet_store import (
    CORE_INGESTION_TABLES,
    LEAGUE_PARTITIONED_TABLES,
    ParquetStore,
    export_all_parquet,
    export_league_parquet,
)
from backend.db.repository import (
    ALL_TABLES,
    LEAGUE_IDS,
    LeagueRecord,
    PlayerRecord,
    PortfolioLegRow,
    SportsIntelRepository,
    TeamRecord,
    TeamStatRow,
)

__all__ = [
    "ALL_TABLES",
    "CORE_INGESTION_TABLES",
    "DB_FILENAME",
    "DEFAULT_DATA_DIR",
    "LEAGUE_IDS",
    "LEAGUE_PARTITIONED_TABLES",
    "SCHEMA_PATH",
    "DatabaseManager",
    "LeagueRecord",
    "ParquetStore",
    "PlayerRecord",
    "PortfolioLegRow",
    "SportsIntelRepository",
    "TeamRecord",
    "TeamStatRow",
    "export_all_parquet",
    "export_league_parquet",
    "get_connection",
    "get_db_manager",
    "init_db",
    "init_schema",
    "load_schema_sql",
    "resolve_data_dir",
    "resolve_db_path",
]
