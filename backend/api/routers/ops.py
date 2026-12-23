"""Autonomous pipeline status & X-Ops-Key guarded trigger router."""

from __future__ import annotations

import asyncio
from typing import Annotated

from fastapi import APIRouter, Depends

from backend.api.deps import (
    GatewayConfig,
    get_db_manager_dep,
    get_gateway_config,
    resolve_github_actions_url,
    verify_ops_key,
)
from backend.api.services import build_ops_status_response, execute_pipeline_trigger
from backend.db.connection import DatabaseManager
from contracts.models import OpsStatusResponse, OpsTriggerRequest, OpsTriggerResponse

router = APIRouter(prefix="/api/v1/ops", tags=["Ops"])


@router.get(
    "/status",
    response_model=OpsStatusResponse,
    operation_id="getOpsStatus",
    summary="Get autonomous pipeline health, league freshness, and run logs",
)
async def get_ops_status(
    db_manager: Annotated[DatabaseManager, Depends(get_db_manager_dep)],
    config: Annotated[GatewayConfig, Depends(get_gateway_config)],
) -> OpsStatusResponse:
    """Return autonomous pipeline health, per-league warehouse freshness, and run logs."""
    gh_url = resolve_github_actions_url(config)
    db_path_str = str(db_manager.db_path)

    def _query() -> OpsStatusResponse:
        with db_manager.read_only() as con:
            return build_ops_status_response(
                con,
                data_mode="api",
                db_path=db_path_str,
                github_actions_url=gh_url,
            )

    return await asyncio.to_thread(_query)


@router.post(
    "/trigger",
    response_model=OpsTriggerResponse,
    operation_id="triggerPipelineRun",
    summary="Trigger an idempotent pipeline cycle (X-Ops-Key guarded)",
    dependencies=[Depends(verify_ops_key)],
)
async def trigger_pipeline_run(
    payload: OpsTriggerRequest,
    db_manager: Annotated[DatabaseManager, Depends(get_db_manager_dep)],
) -> OpsTriggerResponse:
    """Trigger an idempotent ingestion + quant + editorial pipeline run."""
    run_log = await asyncio.to_thread(
        execute_pipeline_trigger,
        db_manager,
        sport=payload.sport,
        mode=payload.mode,
        triggered_by="api_manual",
    )
    return OpsTriggerResponse(
        accepted=run_log.status != "failed",
        run=run_log,
    )
