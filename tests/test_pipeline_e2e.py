"""End-to-end 8-stage pipeline idempotency, coverage, and static export tree tests."""

from __future__ import annotations

from pathlib import Path

from automation.runner import run_pipeline_cycle
from backend.db.connection import DatabaseManager
from backend.db.repository import LEAGUE_IDS

DOMAIN_TABLES: tuple[str, ...] = (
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

EXPECTED_STAGES: tuple[str, ...] = (
    "ingest",
    "grade_picks",
    "build_portfolios",
    "scan_anomalies",
    "generate_editorial",
    "fact_grounding_audit",
    "publish_and_log",
    "export_static",
)


def _snapshot_table_counts(db_path: Path) -> dict[str, int]:
    db_mgr = DatabaseManager(db_path=db_path)
    counts: dict[str, int] = {}
    with db_mgr.read_only() as con:
        for table in (*DOMAIN_TABLES, "pipeline_runs"):
            row = con.execute(f"SELECT COUNT(*) FROM {table}").fetchone()
            counts[table] = int(row[0]) if row is not None else 0
    return counts


def test_double_run_idempotency_and_full_coverage(tmp_path: Path):
    """Running `automation.runner` twice keeps all 12 domain table counts identical."""
    data_dir = tmp_path / "data"
    db_path = data_dir / "sports_intel.duckdb"
    export_dir = tmp_path / "public_data"

    run1 = run_pipeline_cycle(
        sport="all",
        mode="replay",
        seed=42,
        triggered_by="cli",
        data_dir=data_dir,
        db_path=db_path,
        export_dir=export_dir,
        export_static=True,
    )
    assert run1.status == "succeeded", run1.error_message
    assert tuple(s.stage_name for s in run1.stages) == EXPECTED_STAGES
    assert all(s.status == "succeeded" for s in run1.stages)
    assert run1.fact_audit_pass_rate == 100.0
    counts_after_1 = _snapshot_table_counts(db_path)

    run2 = run_pipeline_cycle(
        sport="all",
        mode="replay",
        seed=42,
        triggered_by="cli",
        data_dir=data_dir,
        db_path=db_path,
        export_dir=export_dir,
        export_static=True,
    )
    assert run2.status == "succeeded", run2.error_message
    assert tuple(s.stage_name for s in run2.stages) == EXPECTED_STAGES
    counts_after_2 = _snapshot_table_counts(db_path)

    # All 12 domain tables must be strictly idempotent across re-runs
    for table in DOMAIN_TABLES:
        assert counts_after_2[table] == counts_after_1[table], (
            f"Table '{table}' not idempotent: run1={counts_after_1[table]}, "
            f"run2={counts_after_2[table]}"
        )
        assert counts_after_2[table] > 0, f"Table '{table}' is empty!"

    # Audit log table records each distinct run cleanly (1 -> 2)
    assert counts_after_1["pipeline_runs"] == 1
    assert counts_after_2["pipeline_runs"] == 2

    # Coverage gates across all 4 leagues
    db_mgr = DatabaseManager(db_path=db_path)
    with db_mgr.read_only() as con:
        for league in LEAGUE_IDS:
            games_cnt = int(
                con.execute("SELECT COUNT(*) FROM games WHERE league_id = ?", [league]).fetchone()[
                    0
                ]
            )
            arts_cnt = int(
                con.execute(
                    "SELECT COUNT(*) FROM articles WHERE league_id = ? AND status = 'published'",
                    [league],
                ).fetchone()[0]
            )
            cards_cnt = int(
                con.execute(
                    "SELECT COUNT(*) FROM swipe_cards WHERE league_id = ? AND status = 'published'",
                    [league],
                ).fetchone()[0]
            )
            assert games_cnt > 0, f"No games populated for {league}"
            assert arts_cnt >= 2, f"Expected >= 2 published articles for {league}, got {arts_cnt}"
            assert cards_cnt >= 1, f"Expected published swipe cards for {league}, got {cards_cnt}"

        total_articles = int(
            con.execute("SELECT COUNT(*) FROM articles WHERE status = 'published'").fetchone()[0]
        )
        total_cards = int(
            con.execute("SELECT COUNT(*) FROM swipe_cards WHERE status = 'published'").fetchone()[0]
        )
        assert total_articles >= 8
        assert total_cards >= 24

    # Verify complete static JSON tree matching web/src/features/shared/api.ts
    for sport in ("all", "nfl", "nba", "mlb", "nhl"):
        assert (export_dir / f"command-center-{sport}.json").is_file()
        assert (export_dir / "portfolio" / f"current-{sport}.json").is_file()
        assert (export_dir / "portfolio" / f"performance-{sport}.json").is_file()
        assert (export_dir / "correlations" / sport / "index.json").is_file()

    assert (export_dir / "swipe-deck.json").is_file()
    assert (export_dir / "articles" / "index.json").is_file()
    assert (export_dir / "portfolio" / "performance.json").is_file()
    assert (export_dir / "ops" / "status.json").is_file()
