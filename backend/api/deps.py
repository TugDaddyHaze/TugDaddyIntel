"""Configuration, DuckDB lifecycle dependencies, and X-Ops-Key security guard."""

from __future__ import annotations

import hmac
import os
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path
from typing import Annotated

import duckdb
from fastapi import Header, HTTPException, Request, status

from backend.db.connection import DatabaseManager, get_db_manager

DEFAULT_ALLOWED_ORIGINS: tuple[str, ...] = (
    "http://localhost:3000",
    "http://127.0.0.1:3000",
)

_FALSEY_ENV_VALUES: frozenset[str] = frozenset({"false", "0", "no", "off"})


@dataclass(frozen=True)
class GatewayConfig:
    """Runtime configuration overrides for the FastAPI gateway.

    Any field left as ``None`` resolves dynamically from environment variables
    (``DATA_DIR``, ``SPORTS_INTEL_DB_PATH``, ``ALLOWED_ORIGINS``, ``OPS_API_KEY``,
    ``GITHUB_ACTIONS_URL``, ``AUTO_SEED_IF_EMPTY``).
    """

    data_dir: Path | str | None = None
    db_path: Path | str | None = None
    allowed_origins: tuple[str, ...] | None = None
    ops_api_key: str | None = None
    github_actions_url: str | None = None
    auto_seed_if_empty: bool | None = None


def parse_allowed_origins(raw: str | None = None) -> list[str]:
    """Parse comma-separated ``ALLOWED_ORIGINS`` env var with localhost defaults."""
    source = raw if raw is not None else os.environ.get("ALLOWED_ORIGINS", "")
    parsed = [origin.strip() for origin in source.split(",") if origin.strip()]
    if parsed:
        return parsed
    return list(DEFAULT_ALLOWED_ORIGINS)


def resolve_allowed_origins(config: GatewayConfig | None = None) -> list[str]:
    """Resolve CORS allowed origins from explicit config or ``ALLOWED_ORIGINS``."""
    if config is not None and config.allowed_origins is not None:
        cleaned = [origin.strip() for origin in config.allowed_origins if origin.strip()]
        if cleaned:
            return cleaned
    return parse_allowed_origins()


def resolve_ops_api_key(config: GatewayConfig | None = None) -> str | None:
    """Resolve ``OPS_API_KEY`` (returns ``None`` when unset or blank)."""
    if config is not None and config.ops_api_key is not None:
        stripped = config.ops_api_key.strip()
        return stripped or None
    env_key = os.environ.get("OPS_API_KEY", "").strip()
    return env_key or None


def resolve_github_actions_url(config: GatewayConfig | None = None) -> str | None:
    """Resolve ``GITHUB_ACTIONS_URL`` (returns ``None`` when unset or blank)."""
    if config is not None and config.github_actions_url is not None:
        stripped = config.github_actions_url.strip()
        return stripped or None
    env_url = os.environ.get("GITHUB_ACTIONS_URL", "").strip()
    return env_url or None


def resolve_auto_seed_if_empty(config: GatewayConfig | None = None) -> bool:
    """Resolve ``AUTO_SEED_IF_EMPTY`` boolean flag (defaults to ``True``)."""
    if config is not None and config.auto_seed_if_empty is not None:
        return config.auto_seed_if_empty
    raw = os.environ.get("AUTO_SEED_IF_EMPTY", "true").strip().lower()
    return raw not in _FALSEY_ENV_VALUES


def get_gateway_config(request: Request) -> GatewayConfig:
    """Retrieve the active ``GatewayConfig`` from ``app.state``."""
    cfg = getattr(request.app.state, "config", None)
    if isinstance(cfg, GatewayConfig):
        return cfg
    return GatewayConfig()


def resolve_gateway_db_manager(config: GatewayConfig | None = None) -> DatabaseManager:
    """Instantiate a ``DatabaseManager`` honoring config overrides and env vars."""
    if config is None:
        return get_db_manager()
    return get_db_manager(db_path=config.db_path, data_dir=config.data_dir)


def get_db_manager_dep(request: Request) -> DatabaseManager:
    """FastAPI dependency returning the configured DuckDB ``DatabaseManager``."""
    return resolve_gateway_db_manager(get_gateway_config(request))


def get_read_db(request: Request) -> Iterator[duckdb.DuckDBPyConnection]:
    """Yield a read-only DuckDB connection for synchronous route handlers."""
    manager = get_db_manager_dep(request)
    with manager.read_only() as con:
        yield con


def verify_ops_key(
    request: Request,
    x_ops_key: Annotated[str | None, Header(alias="X-Ops-Key")] = None,
) -> None:
    """Enforce constant-time ``X-Ops-Key`` validation whenever ``OPS_API_KEY`` is set.

    When ``OPS_API_KEY`` is unset or blank (local dev mode), requests pass through
    without requiring a header.
    """
    expected = resolve_ops_api_key(get_gateway_config(request))
    if expected is None:
        return
    if x_ops_key is None or not hmac.compare_digest(
        x_ops_key.encode("utf-8"),
        expected.encode("utf-8"),
    ):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Missing or invalid X-Ops-Key header.",
        )
