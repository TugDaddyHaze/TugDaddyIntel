"""DuckDB analytical warehouse connection manager for TugDaddyBets v2.0.

Respects ``DATA_DIR`` (default ``./data`` -> ``${DATA_DIR}/sports_intel.duckdb``)
and optional ``SPORTS_INTEL_DB_PATH`` override. Automatically initializes all
tables and indexes directly from the locked ``contracts/db_schema.sql`` DDL.
"""

from __future__ import annotations

import os
import threading
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path

import duckdb

DEFAULT_DATA_DIR: Path = Path("./data")
DB_FILENAME: str = "sports_intel.duckdb"
SCHEMA_PATH: Path = Path(__file__).resolve().parents[2] / "contracts" / "db_schema.sql"

_PATH_LOCKS_GUARD = threading.Lock()
_PATH_LOCKS: dict[str, threading.RLock] = {}


def _get_path_lock(path_key: str) -> threading.RLock:
    """Return a process-wide reentrant lock keyed by normalized database path."""
    with _PATH_LOCKS_GUARD:
        lock = _PATH_LOCKS.get(path_key)
        if lock is None:
            lock = threading.RLock()
            _PATH_LOCKS[path_key] = lock
        return lock


def resolve_data_dir(data_dir: Path | str | None = None) -> Path:
    """Resolve the active data directory respecting ``DATA_DIR`` env var."""
    if data_dir is not None:
        return Path(data_dir).expanduser()
    env_dir = os.environ.get("DATA_DIR", "").strip()
    if env_dir:
        return Path(env_dir).expanduser()
    return DEFAULT_DATA_DIR


def resolve_db_path(
    db_path: Path | str | None = None,
    data_dir: Path | str | None = None,
) -> Path:
    """Resolve the DuckDB file path respecting ``SPORTS_INTEL_DB_PATH`` and ``DATA_DIR``."""
    if db_path is not None:
        raw = str(db_path).strip()
        if raw == ":memory:":
            return Path(":memory:")
        return Path(raw).expanduser()
    env_db = os.environ.get("SPORTS_INTEL_DB_PATH", "").strip()
    if env_db:
        if env_db == ":memory:":
            return Path(":memory:")
        return Path(env_db).expanduser()
    return resolve_data_dir(data_dir) / DB_FILENAME


def load_schema_sql(schema_path: Path | None = None) -> str:
    """Load canonical DDL directly from ``contracts/db_schema.sql``."""
    target = schema_path or SCHEMA_PATH
    if not target.is_file():
        msg = f"Canonical database schema not found at {target}"
        raise FileNotFoundError(msg)
    return target.read_text(encoding="utf-8")


def init_schema(
    con: duckdb.DuckDBPyConnection,
    schema_path: Path | None = None,
) -> None:
    """Execute the locked ``contracts/db_schema.sql`` DDL idempotently on ``con``."""
    ddl = load_schema_sql(schema_path)
    con.execute(ddl)


class DatabaseManager:
    """Thread-safe DuckDB lifecycle manager with RW transactional and RO contexts."""

    def __init__(
        self,
        db_path: Path | str | None = None,
        data_dir: Path | str | None = None,
        schema_path: Path | None = None,
    ) -> None:
        self._data_dir = resolve_data_dir(data_dir)
        resolved = resolve_db_path(db_path=db_path, data_dir=self._data_dir)
        self._is_memory = str(resolved) == ":memory:"
        self._db_path = resolved
        self._db_path_str = ":memory:" if self._is_memory else str(resolved.resolve())
        self._schema_path = schema_path or SCHEMA_PATH
        self._lock = _get_path_lock(self._db_path_str)
        self._initialized = False

    @property
    def db_path(self) -> Path:
        """Resolved path to the DuckDB file (or ``Path(':memory:')``)."""
        return self._db_path

    @property
    def data_dir(self) -> Path:
        """Resolved base ``DATA_DIR`` path."""
        return self._data_dir

    @property
    def schema_path(self) -> Path:
        """Path to the canonical ``contracts/db_schema.sql`` file."""
        return self._schema_path

    def ensure_initialized(self) -> None:
        """Ensure parent directory exists and canonical schema DDL has been applied."""
        with self._lock:
            if self._initialized and (self._is_memory or self._db_path.exists()):
                return
            if not self._is_memory:
                self._db_path.parent.mkdir(parents=True, exist_ok=True)
            con = duckdb.connect(self._db_path_str, read_only=False)
            try:
                init_schema(con, self._schema_path)
            finally:
                con.close()
            self._initialized = True

    def connect(self, *, read_only: bool = False) -> duckdb.DuckDBPyConnection:
        """Open and return a DuckDB connection; caller is responsible for closing it."""
        if self._is_memory:
            con = duckdb.connect(":memory:", read_only=False)
            init_schema(con, self._schema_path)
            return con

        if read_only:
            if not self._db_path.exists():
                self.ensure_initialized()
            return duckdb.connect(self._db_path_str, read_only=True)

        self._db_path.parent.mkdir(parents=True, exist_ok=True)
        con = duckdb.connect(self._db_path_str, read_only=False)
        if not self._initialized:
            init_schema(con, self._schema_path)
            self._initialized = True
        return con

    @contextmanager
    def read_write(
        self,
        *,
        transactional: bool = True,
    ) -> Iterator[duckdb.DuckDBPyConnection]:
        """Yield a read-write DuckDB connection with optional transaction management."""
        with self._lock:
            if not self._is_memory:
                self._db_path.parent.mkdir(parents=True, exist_ok=True)
            con = duckdb.connect(self._db_path_str, read_only=False)
            try:
                if not self._initialized or self._is_memory:
                    init_schema(con, self._schema_path)
                    self._initialized = True
                if transactional:
                    con.execute("BEGIN TRANSACTION")
                try:
                    yield con
                except BaseException:
                    if transactional:
                        con.execute("ROLLBACK")
                    raise
                else:
                    if transactional:
                        con.execute("COMMIT")
            finally:
                con.close()

    @contextmanager
    def transaction(self) -> Iterator[duckdb.DuckDBPyConnection]:
        """Yield a transactional read-write DuckDB connection."""
        with self.read_write(transactional=True) as con:
            yield con

    @contextmanager
    def read_only(self) -> Iterator[duckdb.DuckDBPyConnection]:
        """Yield a read-only DuckDB connection safe for API and static-exporter reads."""
        with self._lock:
            if self._is_memory:
                con = duckdb.connect(":memory:", read_only=False)
                try:
                    init_schema(con, self._schema_path)
                    yield con
                finally:
                    con.close()
                return

            if not self._db_path.exists():
                self.ensure_initialized()

            con = duckdb.connect(self._db_path_str, read_only=True)
            try:
                yield con
            finally:
                con.close()


def get_db_manager(
    db_path: Path | str | None = None,
    data_dir: Path | str | None = None,
    schema_path: Path | None = None,
) -> DatabaseManager:
    """Create a configured ``DatabaseManager`` honoring current env vars."""
    return DatabaseManager(db_path=db_path, data_dir=data_dir, schema_path=schema_path)


def init_db(
    db_path: Path | str | None = None,
    data_dir: Path | str | None = None,
    schema_path: Path | None = None,
) -> Path:
    """Initialize the DuckDB warehouse on disk and return its resolved path."""
    manager = get_db_manager(db_path=db_path, data_dir=data_dir, schema_path=schema_path)
    manager.ensure_initialized()
    return manager.db_path


@contextmanager
def get_connection(
    db_path: Path | str | None = None,
    data_dir: Path | str | None = None,
    *,
    read_only: bool = False,
    transactional: bool = False,
) -> Iterator[duckdb.DuckDBPyConnection]:
    """Convenience context manager yielding a read-only or read-write DuckDB connection."""
    manager = get_db_manager(db_path=db_path, data_dir=data_dir)
    if read_only:
        with manager.read_only() as con:
            yield con
    else:
        with manager.read_write(transactional=transactional) as con:
            yield con
