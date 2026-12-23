"""Sport-aware ET APScheduler daemon for TugDaddyBets v2.0.

Schedules all autonomous cycles in ``America/New_York`` time:
- Daily 07:00 ET full rollup across all 4 leagues
- MLB 11:00 ET & 17:00 ET pre-slate refreshes
- NBA & NHL 17:00 ET pre-slate refreshes
- NFL Thu 19:00 ET, Sun 11:30 ET, Mon 19:00 ET pre-kickoff refreshes
- Mon 08:00 ET NBA/MLB/NHL weekly editorial drop
- Tue & Wed 09:00 ET NFL weekly editorial drops
"""

from __future__ import annotations

import argparse
import logging
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import cast
from zoneinfo import ZoneInfo

from apscheduler.schedulers.blocking import BlockingScheduler
from apscheduler.triggers.cron import CronTrigger

from automation.export_static import DEFAULT_STATIC_EXPORT_DIR
from automation.runner import run_pipeline_cycle
from contracts.models import PipelineMode, SportFilter

logger = logging.getLogger(__name__)

ET_TZ = ZoneInfo("America/New_York")


@dataclass(frozen=True)
class ScheduleSpec:
    """Declarative specification for a single sport-aware ET cron job."""

    job_id: str
    description: str
    sport: SportFilter
    hour: int
    minute: int
    day_of_week: str = "*"


SCHEDULE_SPECS: tuple[ScheduleSpec, ...] = (
    ScheduleSpec(
        job_id="daily_rollup_0700_et",
        description="Daily 07:00 ET full multi-sport rollup & grading",
        sport="all",
        hour=7,
        minute=0,
    ),
    ScheduleSpec(
        job_id="mlb_pregame_1100_et",
        description="MLB 11:00 ET morning slate & weather refresh",
        sport="mlb",
        hour=11,
        minute=0,
    ),
    ScheduleSpec(
        job_id="mlb_afternoon_1700_et",
        description="MLB 17:00 ET evening slate refresh",
        sport="mlb",
        hour=17,
        minute=0,
    ),
    ScheduleSpec(
        job_id="nba_evening_1700_et",
        description="NBA 17:00 ET pre-tip injury & odds refresh",
        sport="nba",
        hour=17,
        minute=0,
    ),
    ScheduleSpec(
        job_id="nhl_evening_1700_et",
        description="NHL 17:00 ET pre-puck-drop goalie & odds refresh",
        sport="nhl",
        hour=17,
        minute=0,
    ),
    ScheduleSpec(
        job_id="nfl_thu_1900_et",
        description="NFL Thursday Night Football 19:00 ET refresh",
        sport="nfl",
        hour=19,
        minute=0,
        day_of_week="thu",
    ),
    ScheduleSpec(
        job_id="nfl_sun_1130_et",
        description="NFL Sunday Main Slate 11:30 ET inactives & weather refresh",
        sport="nfl",
        hour=11,
        minute=30,
        day_of_week="sun",
    ),
    ScheduleSpec(
        job_id="nfl_mnf_1900_et",
        description="NFL Monday Night Football 19:00 ET refresh",
        sport="nfl",
        hour=19,
        minute=0,
        day_of_week="mon",
    ),
    ScheduleSpec(
        job_id="editorial_mon_0800_et",
        description="Mon 08:00 ET NBA/MLB/NHL weekly editorial & swipe deck drop",
        sport="all",
        hour=8,
        minute=0,
        day_of_week="mon",
    ),
    ScheduleSpec(
        job_id="editorial_tue_0900_et",
        description="Tue 09:00 ET NFL weekly editorial drop",
        sport="nfl",
        hour=9,
        minute=0,
        day_of_week="tue",
    ),
    ScheduleSpec(
        job_id="editorial_wed_0900_et",
        description="Wed 09:00 ET NFL lookahead editorial drop",
        sport="nfl",
        hour=9,
        minute=0,
        day_of_week="wed",
    ),
)


def _execute_scheduled_job(
    spec: ScheduleSpec,
    *,
    mode: PipelineMode,
    seed: int,
    data_dir: Path | str | None,
    db_path: Path | str | None,
    export_dir: Path | str | None,
    export_static: bool,
) -> None:
    """Execute one scheduled pipeline cycle safely without crashing the daemon."""
    logger.info(
        "Starting scheduled job %s (%s) sport=%s mode=%s",
        spec.job_id,
        spec.description,
        spec.sport,
        mode,
    )
    run_log = run_pipeline_cycle(
        sport=spec.sport,
        mode=mode,
        seed=seed,
        triggered_by="scheduler",
        data_dir=data_dir,
        db_path=db_path,
        export_dir=export_dir,
        export_static=export_static,
    )
    logger.info(
        "Completed scheduled job %s run_id=%s status=%s duration_ms=%d",
        spec.job_id,
        run_log.run_id,
        run_log.status,
        run_log.duration_ms,
    )


def build_scheduler(
    *,
    mode: PipelineMode = "auto",
    seed: int = 42,
    data_dir: Path | str | None = None,
    db_path: Path | str | None = None,
    export_dir: Path | str | None = DEFAULT_STATIC_EXPORT_DIR,
    export_static: bool = True,
) -> BlockingScheduler:
    """Construct a configured ``BlockingScheduler`` in ``America/New_York`` timezone."""
    scheduler = BlockingScheduler(
        timezone=ET_TZ,
        job_defaults={
            "coalesce": True,
            "max_instances": 1,
            "misfire_grace_time": 900,
        },
    )

    for spec in SCHEDULE_SPECS:
        trigger = CronTrigger(
            day_of_week=spec.day_of_week,
            hour=spec.hour,
            minute=spec.minute,
            timezone=ET_TZ,
        )
        scheduler.add_job(
            _execute_scheduled_job,
            trigger=trigger,
            id=spec.job_id,
            name=spec.description,
            replace_existing=True,
            kwargs={
                "spec": spec,
                "mode": mode,
                "seed": seed,
                "data_dir": data_dir,
                "db_path": db_path,
                "export_dir": export_dir,
                "export_static": export_static,
            },
        )

    return scheduler


def _parse_args(argv: Sequence[str] | None = None) -> argparse.Namespace:
    """Parse CLI arguments for ``python -m automation.scheduler``."""
    parser = argparse.ArgumentParser(
        prog="python -m automation.scheduler",
        description="Run the TugDaddyBets sport-aware ET APScheduler daemon.",
    )
    parser.add_argument(
        "--mode",
        choices=("auto", "live", "replay"),
        default="auto",
        help="Ingestion mode for scheduled runs (default: auto).",
    )
    parser.add_argument("--seed", type=int, default=42, help="Deterministic PRNG seed.")
    parser.add_argument("--data-dir", type=str, default=None, help="Override DATA_DIR.")
    parser.add_argument("--db-path", type=str, default=None, help="Override DuckDB path.")
    parser.add_argument(
        "--export-dir",
        type=str,
        default=str(DEFAULT_STATIC_EXPORT_DIR),
        help="Static JSON snapshot directory (default: web/public/data).",
    )
    parser.add_argument(
        "--no-export",
        action="store_true",
        help="Disable static JSON snapshot export during scheduled runs.",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Build scheduler, print all registered ET cron jobs, and exit 0.",
    )
    return parser.parse_args(argv)


def main(argv: Sequence[str] | None = None) -> int:
    """CLI entrypoint for the APScheduler daemon."""
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s | %(levelname)s | %(name)s | %(message)s",
    )
    args = _parse_args(argv)
    export_enabled = not bool(args.no_export)
    export_target = Path(args.export_dir) if export_enabled and args.export_dir else None

    scheduler = build_scheduler(
        mode=cast(PipelineMode, args.mode),
        seed=int(args.seed),
        data_dir=args.data_dir,
        db_path=args.db_path,
        export_dir=export_target,
        export_static=export_enabled,
    )

    if args.dry_run:
        print(f"Registered {len(SCHEDULE_SPECS)} TugDaddyBets ET jobs (timezone=America/New_York):")
        for job in scheduler.get_jobs():
            print(f"  - {job.id}: {job.name} [{job.trigger}]")
        return 0

    logger.info("Starting TugDaddyBets APScheduler with %d ET jobs", len(SCHEDULE_SPECS))
    try:
        scheduler.start()
    except (KeyboardInterrupt, SystemExit):
        logger.info("Shutting down TugDaddyBets APScheduler")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
