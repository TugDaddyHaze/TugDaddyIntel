"""Idempotent 8-stage autonomous pipeline orchestrator for TugDaddyBets v2.0.

CLI usage:
    python -m automation.runner --sport all|nfl|nba|mlb|nhl \\
        --mode auto|live|replay [--seed 42] [--export-dir web/public/data] [--no-export]

Stages executed sequentially with timing & telemetry persisted to ``pipeline_runs``:
    1. ingest
    2. grade_picks
    3. build_portfolios
    4. scan_anomalies
    5. generate_editorial
    6. fact_grounding_audit
    7. publish_and_log
    8. export_static (runs whenever export is enabled)
"""

from __future__ import annotations

import argparse
import json
import logging
import math
import time
import uuid
from collections.abc import Sequence
from datetime import UTC, datetime
from pathlib import Path
from typing import Literal, cast

import duckdb

from automation.export_static import DEFAULT_STATIC_EXPORT_DIR, export_static_snapshots
from backend.db.connection import DatabaseManager, init_schema
from backend.db.repository import SportsIntelRepository
from backend.editorial import run_editorial_studio
from backend.ingestion.replay import run_ingestion
from backend.quant import (
    build_all_portfolios,
    build_weekly_portfolio,
    grade_settled_picks,
    scan_all_anomalies,
    scan_anomalies,
)
from contracts.models import (
    PipelineMode,
    PipelineRunLog,
    PipelineStageMetric,
    SportFilter,
)

logger = logging.getLogger(__name__)

TriggerSource = Literal["cli", "scheduler", "github_actions", "api_manual", "startup"]
RunStatus = Literal["running", "succeeded", "partial", "failed"]


def _elapsed_ms(start_perf: float) -> int:
    """Return non-negative elapsed milliseconds since ``start_perf``."""
    return max(0, round((time.perf_counter() - start_perf) * 1000.0))


def _clamp_pct(value: float) -> float:
    """Clamp finite percentage value strictly to ``[0.0, 100.0]``."""
    if not math.isfinite(value):
        return 0.0
    return round(min(100.0, max(0.0, value)), 2)


def _audit_persisted_content(
    con: duckdb.DuckDBPyConnection,
    sport: SportFilter,
) -> tuple[int, float, int]:
    """Verify fact-grounding audits persisted across ``articles`` and ``swipe_cards``.

    Returns ``(total_items_audited, aggregate_pass_rate_pct, published_violations_count)``.
    """
    total_items = 0
    total_checked = 0
    total_verified = 0
    violations = 0
    rates: list[float] = []

    for table in ("articles", "swipe_cards"):
        if sport == "all":
            rows = con.execute(
                f"SELECT status, fact_audit_json FROM {table} WHERE status != 'draft'"
            ).fetchall()
        else:
            rows = con.execute(
                f"SELECT status, fact_audit_json FROM {table} "
                "WHERE status != 'draft' AND league_id = ?",
                [sport],
            ).fetchall()

        for status_val, raw_audit in rows:
            total_items += 1
            if isinstance(raw_audit, dict):
                audit = raw_audit
            elif isinstance(raw_audit, str) and raw_audit.strip():
                try:
                    parsed = json.loads(raw_audit)
                    audit = parsed if isinstance(parsed, dict) else {}
                except json.JSONDecodeError:
                    audit = {}
            else:
                audit = {}

            passed = bool(audit.get("passed", False))
            if status_val == "published" and not passed:
                violations += 1

            checked = int(audit.get("total_numbers_checked", 0) or 0)
            verified = int(audit.get("verified_count", 0) or 0)
            if checked > 0:
                total_checked += checked
                total_verified += min(verified, checked)

            raw_rate = audit.get("pass_rate")
            if isinstance(raw_rate, (int, float)) and not isinstance(raw_rate, bool):
                rates.append(_clamp_pct(float(raw_rate)))

    if total_checked > 0:
        pass_rate = _clamp_pct((float(total_verified) / float(total_checked)) * 100.0)
    elif rates:
        pass_rate = _clamp_pct(sum(rates) / float(len(rates)))
    else:
        pass_rate = 100.0

    return (total_items, pass_rate, violations)


def run_pipeline_cycle(
    sport: SportFilter = "all",
    mode: PipelineMode = "replay",
    seed: int = 42,
    triggered_by: TriggerSource = "cli",
    *,
    data_dir: Path | str | None = None,
    db_path: Path | str | None = None,
    export_dir: Path | str | None = None,
    export_static: bool = True,
    github_actions_url: str | None = None,
) -> PipelineRunLog:
    """Execute the full 8-stage idempotent TugDaddyBets autonomous pipeline cycle.

    Compatible with ``backend.api.services._try_automation_runner`` (which passes
    ``export_static=False``) as well as CLI and GitHub Actions invocations.
    """
    started_at = datetime.now(UTC)
    t_total = time.perf_counter()
    ts_token = started_at.strftime("%Y%m%dT%H%M%SZ")
    run_id = f"run-{triggered_by}-{sport}-{ts_token}-{uuid.uuid4().hex[:8]}"

    db_manager = DatabaseManager(db_path=db_path, data_dir=data_dir)
    db_manager.ensure_initialized()

    stages: list[PipelineStageMetric] = []
    records_ingested = 0
    picks_graded = 0
    portfolios_built = 0
    anomalies_detected = 0
    articles_published = 0
    cards_published = 0
    fact_pass_rate = 100.0
    run_status: RunStatus = "succeeded"
    error_message: str | None = None

    resolved_export_dir: Path | None = None
    if export_static:
        resolved_export_dir = Path(export_dir) if export_dir is not None else None

    with db_manager.read_write(transactional=False) as con:
        init_schema(con)
        repo = SportsIntelRepository(con)

        try:
            # Stage 1: Ingest multi-sport schedules, player/team stats, weather & odds
            t0 = time.perf_counter()
            ingest_res = run_ingestion(
                con,
                sport=sport,
                mode=mode,
                seed=seed,
                data_dir=db_manager.data_dir,
                export_parquet=True,
            )
            records_ingested = ingest_res.records_ingested
            leagues_csv = ", ".join(ingest_res.leagues_ingested)
            stages.append(
                PipelineStageMetric(
                    stage_name="ingest",
                    status="succeeded",
                    duration_ms=_elapsed_ms(t0),
                    records_processed=records_ingested,
                    detail=f"Ingested {ingest_res.games_ingested} games across {leagues_csv}.",
                )
            )

            # Stage 2: Grade settled picks across all completed slates (no week cutoffs)
            t0 = time.perf_counter()
            picks_graded = grade_settled_picks(
                con,
                league_id=None if sport == "all" else sport,
            )
            stages.append(
                PipelineStageMetric(
                    stage_name="grade_picks",
                    status="succeeded",
                    duration_ms=_elapsed_ms(t0),
                    records_processed=picks_graded,
                    detail=f"Graded {picks_graded} settled portfolio legs.",
                )
            )

            # Stage 3: Build 70/30 High-Floor 3-tier portfolios with Kelly guardrails
            t0 = time.perf_counter()
            built_portfolios = (
                build_all_portfolios(con, seed=seed, persist=True)
                if sport == "all"
                else [build_weekly_portfolio(con, sport, seed=seed, persist=True)]
            )
            portfolios_built = len(built_portfolios)
            stages.append(
                PipelineStageMetric(
                    stage_name="build_portfolios",
                    status="succeeded",
                    duration_ms=_elapsed_ms(t0),
                    records_processed=portfolios_built,
                    detail=f"Built {portfolios_built} active weekly portfolios.",
                )
            )

            # Stage 4: Scan fact-locked statistical anomalies
            t0 = time.perf_counter()
            anomalies = (
                scan_all_anomalies(con, persist=True)
                if sport == "all"
                else scan_anomalies(con, sport, persist=True)
            )
            anomalies_detected = len(anomalies)
            stages.append(
                PipelineStageMetric(
                    stage_name="scan_anomalies",
                    status="succeeded",
                    duration_ms=_elapsed_ms(t0),
                    records_processed=anomalies_detected,
                    detail=f"Detected {anomalies_detected} fact-locked anomalies.",
                )
            )

            # Stage 5: Autonomous Editorial Studio (articles + swipe cards)
            t0 = time.perf_counter()
            editorial_summary = run_editorial_studio(
                con,
                sport=sport,
                seed=seed,
                persist=True,
            )
            articles_published = editorial_summary.articles_published
            cards_published = editorial_summary.cards_published
            stages.append(
                PipelineStageMetric(
                    stage_name="generate_editorial",
                    status="succeeded",
                    duration_ms=_elapsed_ms(t0),
                    records_processed=articles_published + cards_published,
                    detail=(
                        f"Published {articles_published} articles and {cards_published} "
                        f"swipe cards ({editorial_summary.generation_mode})."
                    ),
                )
            )

            # Stage 6: Fact-Grounding Audit verification gate across persisted content
            t0 = time.perf_counter()
            audited_items, audited_pass_rate, violations = _audit_persisted_content(con, sport)
            fact_pass_rate = audited_pass_rate
            if violations > 0:
                run_status = "partial"
                error_message = (
                    f"Fact-grounding gate flagged {violations} published item(s) without pass."
                )
                stages.append(
                    PipelineStageMetric(
                        stage_name="fact_grounding_audit",
                        status="failed",
                        duration_ms=_elapsed_ms(t0),
                        records_processed=audited_items,
                        detail=error_message,
                    )
                )
            else:
                stages.append(
                    PipelineStageMetric(
                        stage_name="fact_grounding_audit",
                        status="succeeded",
                        duration_ms=_elapsed_ms(t0),
                        records_processed=audited_items,
                        detail=(
                            f"Audited {audited_items} editorial items at "
                            f"{fact_pass_rate:.2f}% pass rate (0 violations)."
                        ),
                    )
                )

            # Stage 7: Publish & persist run log before static snapshot export
            t0 = time.perf_counter()
            stages.append(
                PipelineStageMetric(
                    stage_name="publish_and_log",
                    status="succeeded",
                    duration_ms=_elapsed_ms(t0),
                    records_processed=articles_published + cards_published + portfolios_built,
                    detail=f"Logged pipeline run {run_id} to DuckDB.",
                )
            )
            interim_run = PipelineRunLog(
                run_id=run_id,
                league_scope=sport,
                mode=mode,
                triggered_by=triggered_by,
                started_at_utc=started_at,
                finished_at_utc=datetime.now(UTC),
                duration_ms=_elapsed_ms(t_total),
                status=run_status,
                stages=list(stages),
                records_ingested=records_ingested,
                picks_graded=picks_graded,
                portfolios_built=portfolios_built,
                anomalies_detected=anomalies_detected,
                articles_published=articles_published,
                cards_published=cards_published,
                fact_audit_pass_rate=fact_pass_rate,
                error_message=error_message,
            )
            repo.upsert_pipeline_run(interim_run)

            # Stage 8: Static JSON snapshot export (when export_dir is enabled)
            t0 = time.perf_counter()
            if resolved_export_dir is not None:
                export_summary = export_static_snapshots(
                    con,
                    export_dir=resolved_export_dir,
                    db_path=str(db_manager.db_path),
                    github_actions_url=github_actions_url,
                )
                stages.append(
                    PipelineStageMetric(
                        stage_name="export_static",
                        status="succeeded",
                        duration_ms=_elapsed_ms(t0),
                        records_processed=export_summary.files_written,
                        detail=(
                            f"Exported {export_summary.files_written} JSON snapshots "
                            f"({export_summary.total_bytes} bytes) to {resolved_export_dir}."
                        ),
                    )
                )
            else:
                stages.append(
                    PipelineStageMetric(
                        stage_name="export_static",
                        status="skipped",
                        duration_ms=_elapsed_ms(t0),
                        records_processed=0,
                        detail="Static JSON snapshot export disabled.",
                    )
                )

        except Exception as exc:
            logger.exception("Pipeline run %s failed", run_id)
            run_status = "partial" if any(s.status == "succeeded" for s in stages) else "failed"
            error_message = str(exc)
            stages.append(
                PipelineStageMetric(
                    stage_name="pipeline_error",
                    status="failed",
                    duration_ms=0,
                    records_processed=0,
                    detail=error_message[:400],
                )
            )

        final_run = PipelineRunLog(
            run_id=run_id,
            league_scope=sport,
            mode=mode,
            triggered_by=triggered_by,
            started_at_utc=started_at,
            finished_at_utc=datetime.now(UTC),
            duration_ms=_elapsed_ms(t_total),
            status=run_status,
            stages=stages,
            records_ingested=records_ingested,
            picks_graded=picks_graded,
            portfolios_built=portfolios_built,
            anomalies_detected=anomalies_detected,
            articles_published=articles_published,
            cards_published=cards_published,
            fact_audit_pass_rate=fact_pass_rate,
            error_message=error_message,
        )
        repo.upsert_pipeline_run(final_run)

    return final_run


def _parse_args(argv: Sequence[str] | None = None) -> argparse.Namespace:
    """Parse CLI flags for ``python -m automation.runner``."""
    parser = argparse.ArgumentParser(
        prog="python -m automation.runner",
        description="Run the 8-stage idempotent TugDaddyBets autonomous pipeline cycle.",
    )
    parser.add_argument(
        "--sport",
        choices=("all", "nfl", "nba", "mlb", "nhl"),
        default="all",
        help="Target league scope (default: all).",
    )
    parser.add_argument(
        "--mode",
        choices=("auto", "live", "replay"),
        default="replay",
        help="Data ingestion mode (default: replay).",
    )
    parser.add_argument(
        "--seed",
        type=int,
        default=42,
        help="Deterministic PRNG seed (default: 42).",
    )
    parser.add_argument(
        "--data-dir",
        type=str,
        default=None,
        help="Override DATA_DIR for DuckDB and Parquet storage.",
    )
    parser.add_argument(
        "--db-path",
        type=str,
        default=None,
        help="Override DuckDB file path explicitly.",
    )
    parser.add_argument(
        "--export-dir",
        type=str,
        default=str(DEFAULT_STATIC_EXPORT_DIR),
        help="Output directory for static JSON snapshots (default: web/public/data).",
    )
    parser.add_argument(
        "--no-export",
        action="store_true",
        help="Skip Stage 8 static JSON snapshot export.",
    )
    parser.add_argument(
        "--triggered-by",
        choices=("cli", "scheduler", "github_actions", "api_manual", "startup"),
        default="cli",
        help="Audit source recorded in pipeline_runs (default: cli).",
    )
    return parser.parse_args(argv)


def main(argv: Sequence[str] | None = None) -> int:
    """CLI entrypoint returning process exit code (0 on success, 1 on failure)."""
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s | %(levelname)s | %(name)s | %(message)s",
    )
    args = _parse_args(argv)
    export_enabled = not bool(args.no_export)
    export_target = Path(args.export_dir) if export_enabled and args.export_dir else None

    run_log = run_pipeline_cycle(
        sport=cast(SportFilter, args.sport),
        mode=cast(PipelineMode, args.mode),
        seed=int(args.seed),
        triggered_by=cast(TriggerSource, args.triggered_by),
        data_dir=args.data_dir,
        db_path=args.db_path,
        export_dir=export_target,
        export_static=export_enabled,
    )
    print(json.dumps(run_log.model_dump(mode="json"), indent=2))
    return 0 if run_log.status == "succeeded" else 1


if __name__ == "__main__":
    raise SystemExit(main())
