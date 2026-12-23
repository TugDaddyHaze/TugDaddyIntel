"""Shared session-scoped fixtures for TugDaddyBets v2.0 QA tests."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from automation.runner import run_pipeline_cycle
from backend.api.main import create_app
from contracts.models import PipelineRunLog


@dataclass(frozen=True)
class SeededEnv:
    """Isolated temporary warehouse + exported static JSON tree."""

    data_dir: Path
    db_path: Path
    export_dir: Path
    run_log: PipelineRunLog


@pytest.fixture(scope="session")
def repo_root() -> Path:
    """Return the absolute worktree root directory."""
    return Path(__file__).resolve().parents[1]


@pytest.fixture(scope="session")
def seeded_env(tmp_path_factory: pytest.TempPathFactory) -> SeededEnv:
    """Run one complete isolated 8-stage replay cycle into a temp directory."""
    base = tmp_path_factory.mktemp("tugdaddybets_qa")
    data_dir = base / "data"
    export_dir = base / "static_data"
    db_path = data_dir / "sports_intel.duckdb"
    run_log = run_pipeline_cycle(
        sport="all",
        mode="replay",
        seed=42,
        triggered_by="cli",
        data_dir=data_dir,
        db_path=db_path,
        export_dir=export_dir,
        export_static=True,
    )
    assert run_log.status == "succeeded", f"Seed pipeline failed: {run_log.error_message}"
    return SeededEnv(
        data_dir=data_dir,
        db_path=db_path,
        export_dir=export_dir,
        run_log=run_log,
    )


@pytest.fixture(scope="session")
def api_client(seeded_env: SeededEnv):
    """Create a FastAPI TestClient wired to the isolated seeded DuckDB."""
    app = create_app(
        data_dir=seeded_env.data_dir,
        db_path=seeded_env.db_path,
        auto_seed_if_empty=False,
        ops_api_key="qa-secret-ops-key",
    )
    with TestClient(app) as client:
        yield client
