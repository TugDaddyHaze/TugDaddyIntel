"""Production upgrade-ready FastAPI Gateway for TugDaddyBets v2.0.

Exports both ``create_app() -> FastAPI`` and module-level ``app = create_app()``.
Respects ``DATA_DIR``, ``SPORTS_INTEL_DB_PATH``, ``ALLOWED_ORIGINS``, ``OPS_API_KEY``,
``GITHUB_ACTIONS_URL``, and ``AUTO_SEED_IF_EMPTY``.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
from collections.abc import AsyncIterator, Sequence
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Annotated, Any

from fastapi import Depends, FastAPI, Request, status
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel
from starlette.datastructures import Headers, MutableHeaders
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from backend.api.deps import (
    GatewayConfig,
    get_db_manager_dep,
    resolve_allowed_origins,
    resolve_auto_seed_if_empty,
    resolve_gateway_db_manager,
)
from backend.api.routers import (
    articles_router,
    command_center_router,
    ops_router,
    portfolio_router,
    quant_router,
    swipe_deck_router,
)
from backend.api.services import execute_pipeline_trigger
from backend.db.connection import DatabaseManager

logger = logging.getLogger(__name__)

CACHE_CONTROL_HEADER_VALUE = "public, max-age=30"


class HealthzResponse(BaseModel):
    """Readiness probe payload matching ``GET /healthz`` in ``contracts/openapi.yaml``."""

    status: str
    db_ready: bool


class StrictJSONResponse(JSONResponse):
    """Strict RFC 8259 JSON response that unconditionally rejects ``NaN``/``Inf``."""

    def render(self, content: Any) -> bytes:
        return json.dumps(
            content,
            ensure_ascii=False,
            allow_nan=False,
            separators=(",", ":"),
        ).encode("utf-8")


def _normalize_etag(tag: str) -> str:
    """Normalize strong/weak ETag token for RFC 9110 weak comparison."""
    cleaned = tag.strip()
    if cleaned.startswith(("W/", "w/")):
        cleaned = cleaned[2:].strip()
    return cleaned


def _if_none_match_matches(header_value: str | None, current_etag: str) -> bool:
    """Return True if an ``If-None-Match`` header matches ``current_etag``."""
    if not header_value:
        return False
    target = _normalize_etag(current_etag)
    for token in header_value.split(","):
        cleaned = token.strip()
        if cleaned == "*" or _normalize_etag(cleaned) == target:
            return True
    return False


class ETagCacheMiddleware:
    """Pure ASGI middleware attaching weak ETag & ``Cache-Control`` to ``GET`` 200 responses."""

    def __init__(self, app: ASGIApp, *, cache_control: str = CACHE_CONTROL_HEADER_VALUE) -> None:
        self.app = app
        self.cache_control = cache_control

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or scope.get("method") != "GET":
            await self.app(scope, receive, send)
            return

        req_headers = Headers(scope=scope)
        if_none_match = req_headers.get("if-none-match")

        start_message: Message | None = None
        body_chunks: list[bytes] = []

        async def _capture_send(message: Message) -> None:
            nonlocal start_message
            msg_type = message["type"]
            if msg_type == "http.response.start":
                start_message = message
            elif msg_type == "http.response.body":
                body_chunks.append(bytes(message.get("body", b"")))
            else:
                await send(message)

        await self.app(scope, receive, _capture_send)

        if start_message is None:
            return

        status_code = int(start_message.get("status", 200))
        body = b"".join(body_chunks)

        if status_code != status.HTTP_200_OK:
            await send(start_message)
            await send({"type": "http.response.body", "body": body, "more_body": False})
            return

        headers = MutableHeaders(scope=start_message)
        etag = headers.get("etag")
        if etag is None:
            digest = hashlib.sha256(body).hexdigest()[:16]
            etag = f'W/"{digest}"'
            headers["ETag"] = etag

        if "cache-control" not in headers:
            headers["Cache-Control"] = self.cache_control

        if _if_none_match_matches(if_none_match, etag):
            not_modified_headers = MutableHeaders()
            for key in ("etag", "cache-control", "vary", "date", "expires"):
                val = headers.get(key)
                if val is not None:
                    not_modified_headers[key] = val
            await send(
                {
                    "type": "http.response.start",
                    "status": status.HTTP_304_NOT_MODIFIED,
                    "headers": not_modified_headers.raw,
                }
            )
            await send({"type": "http.response.body", "body": b"", "more_body": False})
            return

        headers["Content-Length"] = str(len(body))
        await send(start_message)
        await send({"type": "http.response.body", "body": body, "more_body": False})


def _bootstrap_warehouse(db_manager: DatabaseManager, *, auto_seed: bool) -> None:
    """Verify DuckDB schema exists and optionally seed empty warehouses via replay."""
    db_manager.ensure_initialized()
    if not auto_seed:
        return

    with db_manager.read_only() as con:
        row = con.execute("SELECT COUNT(*) FROM games").fetchone()
        games_count = int(row[0]) if row is not None else 0

    if games_count == 0:
        logger.info("Empty DuckDB detected at %s; running startup replay seed.", db_manager.db_path)
        execute_pipeline_trigger(
            db_manager,
            sport="all",
            mode="replay",
            triggered_by="startup",
        )


def _register_exception_handlers(app: FastAPI) -> None:
    """Install structured JSON exception handlers preserving standard ``detail`` keys."""

    @app.exception_handler(StarletteHTTPException)
    async def _http_exception_handler(
        _request: Request,
        exc: StarletteHTTPException,
    ) -> StrictJSONResponse:
        return StrictJSONResponse(
            status_code=exc.status_code,
            headers=exc.headers,
            content={
                "detail": exc.detail,
                "error": {
                    "code": exc.status_code,
                    "type": "http_error",
                    "message": str(exc.detail),
                },
            },
        )

    @app.exception_handler(RequestValidationError)
    async def _validation_exception_handler(
        _request: Request,
        exc: RequestValidationError,
    ) -> StrictJSONResponse:
        encoded_errors = jsonable_encoder(exc.errors())
        return StrictJSONResponse(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            content={
                "detail": encoded_errors,
                "error": {
                    "code": status.HTTP_422_UNPROCESSABLE_CONTENT,
                    "type": "validation_error",
                    "message": "Request validation failed.",
                    "errors": encoded_errors,
                },
            },
        )

    @app.exception_handler(Exception)
    async def _unhandled_exception_handler(
        _request: Request,
        exc: Exception,
    ) -> StrictJSONResponse:
        logger.exception("Unhandled exception in FastAPI gateway: %s", exc)
        return StrictJSONResponse(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            content={
                "detail": "Internal server error",
                "error": {
                    "code": status.HTTP_500_INTERNAL_SERVER_ERROR,
                    "type": "internal_server_error",
                    "message": "Internal server error",
                },
            },
        )


def create_app(
    *,
    config: GatewayConfig | None = None,
    data_dir: Path | str | None = None,
    db_path: Path | str | None = None,
    allowed_origins: Sequence[str] | None = None,
    ops_api_key: str | None = None,
    github_actions_url: str | None = None,
    auto_seed_if_empty: bool | None = None,
) -> FastAPI:
    """Create and configure the production upgrade-ready TugDaddyBets FastAPI app."""
    resolved_config = (
        config
        if config is not None
        else GatewayConfig(
            data_dir=data_dir,
            db_path=db_path,
            allowed_origins=tuple(allowed_origins) if allowed_origins is not None else None,
            ops_api_key=ops_api_key,
            github_actions_url=github_actions_url,
            auto_seed_if_empty=auto_seed_if_empty,
        )
    )

    @asynccontextmanager
    async def _lifespan(fastapi_app: FastAPI) -> AsyncIterator[None]:
        cfg: GatewayConfig = fastapi_app.state.config
        db_manager = resolve_gateway_db_manager(cfg)
        auto_seed = resolve_auto_seed_if_empty(cfg)
        await asyncio.to_thread(_bootstrap_warehouse, db_manager, auto_seed=auto_seed)
        yield

    fastapi_app = FastAPI(
        title="TugDaddyBets — Multi-Sport Intelligence & Quant Platform API",
        version="2.0.0",
        description=(
            "Locked REST & Static Snapshot API contract powering TugDaddyBets across "
            "NFL, NBA, MLB, and NHL."
        ),
        default_response_class=StrictJSONResponse,
        lifespan=_lifespan,
    )
    fastapi_app.state.config = resolved_config

    # Middleware order (innermost first -> outermost last):
    # 1) ETag + Cache-Control on raw uncompressed GET responses
    # 2) GZip compression (>= 500 bytes)
    # 3) CORS headers on every response (including 304/401/404/422/500)
    origins = resolve_allowed_origins(resolved_config)
    fastapi_app.add_middleware(ETagCacheMiddleware)
    fastapi_app.add_middleware(GZipMiddleware, minimum_size=500)
    fastapi_app.add_middleware(
        CORSMiddleware,
        allow_origins=origins,
        allow_credentials="*" not in origins,
        allow_methods=["GET", "POST", "OPTIONS", "HEAD"],
        allow_headers=["*"],
        expose_headers=["ETag", "Cache-Control"],
    )

    _register_exception_handlers(fastapi_app)

    @fastapi_app.get(
        "/healthz",
        response_model=HealthzResponse,
        operation_id="healthCheck",
        summary="Readiness probe",
        tags=["Ops"],
    )
    async def health_check(
        db_manager: Annotated[DatabaseManager, Depends(get_db_manager_dep)],
    ) -> HealthzResponse:
        """Verify DuckDB connectivity and schema readiness."""

        def _probe() -> bool:
            try:
                with db_manager.read_only() as con:
                    row = con.execute("SELECT 1").fetchone()
                    return row is not None and int(row[0]) == 1
            except Exception:
                logger.exception("DuckDB readiness probe failed")
                return False

        db_ready = await asyncio.to_thread(_probe)
        return HealthzResponse(
            status="ok" if db_ready else "degraded",
            db_ready=db_ready,
        )

    fastapi_app.include_router(command_center_router)
    fastapi_app.include_router(swipe_deck_router)
    fastapi_app.include_router(articles_router)
    fastapi_app.include_router(portfolio_router)
    fastapi_app.include_router(quant_router)
    fastapi_app.include_router(ops_router)

    return fastapi_app


app: FastAPI = create_app()
