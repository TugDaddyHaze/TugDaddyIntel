"""Static JSON Snapshot Exporter for TugDaddyBets v2.0 ($0/mo static-first mode).

Reuses the exact contract-validated Pydantic v2 query builders in ``backend.api.services``
so every static JSON artifact written under ``export_dir`` achieves 100% schema and value
parity with the live FastAPI gateway (``GET /api/v1/*``).

All writes are atomic (temp file in target directory + fsync + ``os.replace``) and strictly
RFC 8259 compliant (``allow_nan=False`` — zero ``NaN`` or ``Infinity`` tokens).
"""

from __future__ import annotations

import json
import os
import tempfile
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import duckdb
from pydantic import Field

from backend.api.services import (
    build_article_detail,
    build_article_list_response,
    build_command_center_response,
    build_correlations_response,
    build_ops_status_response,
    build_portfolio_current_response,
    build_portfolio_performance_response,
    build_swipe_deck_response,
)
from backend.db.repository import SportsIntelRepository
from contracts.models import ContractModel, SportFilter

DEFAULT_STATIC_EXPORT_DIR: Path = Path("web/public/data")
DEFAULT_GITHUB_ACTIONS_URL: str = (
    "https://github.com/TugDaddyBets/sports-intel/actions/workflows/sports_cycle.yml"
)
ALL_SPORTS: tuple[SportFilter, ...] = ("all", "nfl", "nba", "mlb", "nhl")


class StaticExportSummary(ContractModel):
    """Structured telemetry summary emitted by ``export_static_snapshots``."""

    export_dir: str
    files_written: int = Field(ge=0)
    total_bytes: int = Field(ge=0)
    sports_exported: list[SportFilter]
    articles_exported: int = Field(ge=0)
    correlation_games_exported: int = Field(ge=0)
    generated_at_utc: datetime


def _serialize_strict_json(payload: Any) -> bytes:
    """Serialize payload to compact strict UTF-8 JSON rejecting NaN/Infinity."""
    text = json.dumps(
        payload,
        ensure_ascii=False,
        allow_nan=False,
        separators=(",", ":"),
    )
    return text.encode("utf-8")


def _write_json_atomic(target: Path, payload: Any) -> int:
    """Atomically write strict JSON to ``target`` and return byte count written."""
    target.parent.mkdir(parents=True, exist_ok=True)
    raw = _serialize_strict_json(payload)

    fd, tmp_name = tempfile.mkstemp(
        prefix=f".{target.name}.",
        suffix=".tmp",
        dir=str(target.parent),
    )
    tmp_path = Path(tmp_name)
    try:
        with os.fdopen(fd, "wb") as handle:
            handle.write(raw)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp_path, target)
    except Exception:
        if tmp_path.exists():
            tmp_path.unlink(missing_ok=True)
        raise

    return len(raw)


def _resolve_github_actions_url(override: str | None) -> str:
    """Resolve GitHub Actions workflow URL from arg, environment, or default."""
    if override and override.strip():
        return override.strip()
    env_url = os.environ.get("GITHUB_ACTIONS_URL", "").strip()
    if env_url:
        return env_url
    return DEFAULT_GITHUB_ACTIONS_URL


def export_static_snapshots(
    con: duckdb.DuckDBPyConnection,
    export_dir: Path | str = DEFAULT_STATIC_EXPORT_DIR,
    *,
    db_path: str | None = None,
    github_actions_url: str | None = None,
) -> StaticExportSummary:
    """Export all contract-validated static JSON snapshots consumed by ``api.ts``.

    Paths emitted under ``export_dir`` (matching ``web/src/features/shared/api.ts``):
    - ``command-center-{all,nfl,nba,mlb,nhl}.json``
    - ``swipe-deck.json``
    - ``articles/index.json`` and ``articles/{slug}.json`` (published articles only)
    - ``portfolio/current-{all,nfl,nba,mlb,nhl}.json``
    - ``portfolio/performance-{all,nfl,nba,mlb,nhl}.json`` + ``portfolio/performance.json``
    - ``correlations/{all,nfl,nba,mlb,nhl}/index.json`` + ``correlations/{sport}/{game_id}.json``
    - ``ops/status.json`` (``data_mode="static"``)
    """
    root = Path(export_dir)
    root.mkdir(parents=True, exist_ok=True)
    repo = SportsIntelRepository(con)

    files_written = 0
    total_bytes = 0
    corr_games_exported = 0
    exported_corr_keys: set[tuple[str, str]] = set()

    def _emit(rel_path: str, payload: Any) -> None:
        nonlocal files_written, total_bytes
        total_bytes += _write_json_atomic(root / rel_path, payload)
        files_written += 1

    # 1. Command Center snapshots per sport filter
    for sport in ALL_SPORTS:
        cmd_resp = build_command_center_response(con, sport=sport)
        _emit(f"command-center-{sport}.json", cmd_resp.model_dump(mode="json"))

    # 2. Swipe Deck (all published cards; frontend filters by sport/category in static mode)
    deck_resp = build_swipe_deck_response(con, sport="all", category=None, limit=100)
    _emit("swipe-deck.json", deck_resp.model_dump(mode="json"))

    # 3. Articles index + individual published story payloads
    article_list = build_article_list_response(con, sport="all", limit=50)
    _emit("articles/index.json", article_list.model_dump(mode="json"))

    published_articles = repo.list_articles(league_id="all", status="published", limit=200)
    articles_exported = 0
    for article in published_articles:
        if article.status != "published":
            continue
        detail = build_article_detail(con, article.slug)
        if detail is None or detail.status != "published":
            continue
        _emit(f"articles/{detail.slug}.json", detail.model_dump(mode="json"))
        articles_exported += 1

    # 4. Portfolio current + performance snapshots per sport filter (+ performance.json copy)
    for sport in ALL_SPORTS:
        current_resp = build_portfolio_current_response(con, sport=sport)
        _emit(f"portfolio/current-{sport}.json", current_resp.model_dump(mode="json"))

        perf_resp = build_portfolio_performance_response(con, sport=sport)
        perf_payload = perf_resp.model_dump(mode="json")
        _emit(f"portfolio/performance-{sport}.json", perf_payload)
        if sport == "all":
            _emit("portfolio/performance.json", perf_payload)

    # 5. Correlation indexes & per-game matrices for every available game in each sport
    for sport in ALL_SPORTS:
        default_corr = build_correlations_response(con, sport=sport, game_id=None)
        if default_corr is None:
            _emit(
                f"correlations/{sport}/index.json",
                {
                    "sport": sport,
                    "default_game_id": None,
                    "available_games": [],
                },
            )
            continue

        available_games = default_corr.available_games
        _emit(
            f"correlations/{sport}/index.json",
            {
                "sport": sport,
                "default_game_id": default_corr.selected_game.game_id,
                "available_games": [g.model_dump(mode="json") for g in available_games],
            },
        )

        # Ensure default selected game is always exported first
        _emit(
            f"correlations/{sport}/{default_corr.selected_game.game_id}.json",
            default_corr.model_dump(mode="json"),
        )
        exported_corr_keys.add((sport, default_corr.selected_game.game_id))
        corr_games_exported += 1

        for game in available_games:
            key = (sport, game.game_id)
            if key in exported_corr_keys:
                continue
            game_corr = build_correlations_response(con, sport=sport, game_id=game.game_id)
            if game_corr is None:
                continue
            _emit(
                f"correlations/{sport}/{game.game_id}.json",
                game_corr.model_dump(mode="json"),
            )
            exported_corr_keys.add(key)
            corr_games_exported += 1

    # 6. Ops status snapshot (`data_mode="static"`)
    ops_resp = build_ops_status_response(
        con,
        data_mode="static",
        db_path=db_path,
        github_actions_url=_resolve_github_actions_url(github_actions_url),
    )
    _emit("ops/status.json", ops_resp.model_dump(mode="json"))

    return StaticExportSummary(
        export_dir=str(root),
        files_written=files_written,
        total_bytes=total_bytes,
        sports_exported=list(ALL_SPORTS),
        articles_exported=articles_exported,
        correlation_games_exported=corr_games_exported,
        generated_at_utc=datetime.now(UTC),
    )
