"""Command Center Bento Grid telemetry router (``GET /api/v1/command-center``)."""

from __future__ import annotations

import asyncio
from typing import Annotated

from fastapi import APIRouter, Depends

from backend.api.deps import get_db_manager_dep
from backend.api.services import build_command_center_response
from backend.db.connection import DatabaseManager
from contracts.models import CommandCenterResponse, SportFilter

router = APIRouter(prefix="/api/v1", tags=["Command Center"])


@router.get(
    "/command-center",
    response_model=CommandCenterResponse,
    operation_id="getCommandCenter",
    summary="Get Command Center Bento Grid telemetry payload",
)
async def get_command_center(
    db_manager: Annotated[DatabaseManager, Depends(get_db_manager_dep)],
    sport: SportFilter = "all",
) -> CommandCenterResponse:
    """Return aggregated Command Center telemetry for the requested sport filter."""

    def _query() -> CommandCenterResponse:
        with db_manager.read_only() as con:
            return build_command_center_response(con, sport=sport)

    return await asyncio.to_thread(_query)
