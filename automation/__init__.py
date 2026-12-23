"""TugDaddyBets v2.0 Autonomous Pipeline, Static Snapshot Exporter & Scheduler.

Exports are loaded lazily via PEP 562 ``__getattr__`` so invoking
``python -m automation.runner`` or ``python -m automation.scheduler`` never emits
``runpy`` ``RuntimeWarning`` messages about pre-imported submodules.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from automation.export_static import (
        DEFAULT_GITHUB_ACTIONS_URL,
        DEFAULT_STATIC_EXPORT_DIR,
        StaticExportSummary,
        export_static_snapshots,
    )
    from automation.runner import run_pipeline_cycle
    from automation.scheduler import SCHEDULE_SPECS, ScheduleSpec, build_scheduler

_LAZY_EXPORTS: dict[str, tuple[str, str]] = {
    "DEFAULT_GITHUB_ACTIONS_URL": ("automation.export_static", "DEFAULT_GITHUB_ACTIONS_URL"),
    "DEFAULT_STATIC_EXPORT_DIR": ("automation.export_static", "DEFAULT_STATIC_EXPORT_DIR"),
    "StaticExportSummary": ("automation.export_static", "StaticExportSummary"),
    "export_static_snapshots": ("automation.export_static", "export_static_snapshots"),
    "run_pipeline_cycle": ("automation.runner", "run_pipeline_cycle"),
    "SCHEDULE_SPECS": ("automation.scheduler", "SCHEDULE_SPECS"),
    "ScheduleSpec": ("automation.scheduler", "ScheduleSpec"),
    "build_scheduler": ("automation.scheduler", "build_scheduler"),
}


def __getattr__(name: str) -> Any:
    target = _LAZY_EXPORTS.get(name)
    if target is None:
        msg = f"module {__name__!r} has no attribute {name!r}"
        raise AttributeError(msg)
    module_name, attr_name = target
    module = __import__(module_name, fromlist=[attr_name])
    return getattr(module, attr_name)


__all__ = [
    "DEFAULT_GITHUB_ACTIONS_URL",
    "DEFAULT_STATIC_EXPORT_DIR",
    "SCHEDULE_SPECS",
    "ScheduleSpec",
    "StaticExportSummary",
    "build_scheduler",
    "export_static_snapshots",
    "run_pipeline_cycle",
]
