"""Contract sync, DDL execution, and deprecated dependency guard tests."""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

import duckdb

EXPECTED_TABLES: frozenset[str] = frozenset(
    {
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
        "pipeline_runs",
    }
)


def test_generate_contracts_check_passes(repo_root: Path):
    """`contracts/generate_contracts.py --check` must exit 0 with zero drift."""
    result = subprocess.run(
        [sys.executable, str(repo_root / "contracts" / "generate_contracts.py"), "--check"],
        cwd=str(repo_root),
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode == 0, (
        f"Contract drift detected!\nSTDOUT:\n{result.stdout}\nSTDERR:\n{result.stderr}"
    )


def test_db_schema_executes_cleanly_in_fresh_duckdb(repo_root: Path):
    """`contracts/db_schema.sql` must initialize all 13 canonical tables cleanly."""
    ddl = (repo_root / "contracts" / "db_schema.sql").read_text(encoding="utf-8")
    con = duckdb.connect(":memory:")
    try:
        con.execute(ddl)
        # Verify idempotency when executed twice
        con.execute(ddl)
        rows = con.execute("SHOW TABLES").fetchall()
        table_names = {str(row[0]) for row in rows}
    finally:
        con.close()

    assert EXPECTED_TABLES.issubset(table_names), (
        f"Missing tables: {sorted(EXPECTED_TABLES - table_names)}"
    )
    assert len(table_names) == 13


def test_no_deprecated_nfl_data_py_references_in_backend(repo_root: Path):
    """Zero deprecated `nfl_data_py` imports or references may exist in `backend/`."""
    backend_dir = repo_root / "backend"
    offenders: list[str] = []
    for py_file in sorted(backend_dir.rglob("*.py")):
        content = py_file.read_text(encoding="utf-8")
        if "nfl_data_py" in content:
            offenders.append(str(py_file.relative_to(repo_root)))

    assert not offenders, f"Deprecated nfl_data_py references found in: {offenders}"
