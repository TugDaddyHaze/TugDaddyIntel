"""Portfolio current slate & historical performance router."""

from __future__ import annotations

import asyncio
from typing import Annotated

from fastapi import APIRouter, Depends

from backend.api.deps import get_db_manager_dep
from backend.api.services import (
    build_portfolio_current_response,
    build_portfolio_performance_response,
)
from backend.db.connection import DatabaseManager
from contracts.models import (
    PortfolioCurrentResponse,
    PortfolioPerformanceResponse,
    SportFilter,
)

router = APIRouter(prefix="/api/v1/portfolio", tags=["Portfolio"])


@router.get(
    "/current",
    response_model=PortfolioCurrentResponse,
    operation_id="getCurrentPortfolio",
    summary="Get active 3-tier weekly slate portfolios",
)
async def get_current_portfolio(
    db_manager: Annotated[DatabaseManager, Depends(get_db_manager_dep)],
    sport: SportFilter = "all",
) -> PortfolioCurrentResponse:
    """Return active 70/30 High-Floor 3-tier weekly portfolios with exposure guardrails."""

    def _query() -> PortfolioCurrentResponse:
        with db_manager.read_only() as con:
            return build_portfolio_current_response(con, sport=sport)

    return await asyncio.to_thread(_query)


@router.get(
    "/performance",
    response_model=PortfolioPerformanceResponse,
    operation_id="getPortfolioPerformance",
    summary="Get historical ROI, CLV, equity curve, and Brier calibration",
)
async def get_portfolio_performance(
    db_manager: Annotated[DatabaseManager, Depends(get_db_manager_dep)],
    sport: SportFilter = "all",
) -> PortfolioPerformanceResponse:
    """Return historical graded portfolio performance, equity curve, and calibration bins."""

    def _query() -> PortfolioPerformanceResponse:
        with db_manager.read_only() as con:
            return build_portfolio_performance_response(con, sport=sport)

    return await asyncio.to_thread(_query)
