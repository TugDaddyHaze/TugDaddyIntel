"""Quant Lab empirical correlation & Gaussian Copula Monte Carlo router."""

from __future__ import annotations

import asyncio
import math
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, status

from backend.api.deps import get_db_manager_dep
from backend.api.services import build_correlations_response, load_simulation_context
from backend.db.connection import DatabaseManager
from backend.quant import simulate_parlay_copula
from contracts.models import (
    CorrelationsResponse,
    MonteCarloRequest,
    MonteCarloResult,
    SportFilter,
)

router = APIRouter(prefix="/api/v1/quant", tags=["Quant Lab"])


def _validate_simulation_request_hygiene(req: MonteCarloRequest) -> None:
    """Reject non-finite numbers or malformed custom correlation matrices with HTTP 422."""
    if not (math.isfinite(req.bankroll) and math.isfinite(req.kelly_fraction)):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="bankroll and kelly_fraction must be finite numbers.",
        )

    for idx, leg in enumerate(req.legs):
        numeric_fields = (
            ("line", leg.line),
            ("projected_mean", leg.projected_mean),
            ("projected_std", leg.projected_std),
            ("weibull_hazard_pct", leg.weibull_hazard_pct),
            ("shrinkage_tau_pct", leg.shrinkage_tau_pct),
        )
        for field_name, val in numeric_fields:
            if not math.isfinite(val):
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                    detail=f"Leg {idx} field {field_name!r} must be finite.",
                )

    if req.custom_correlation_matrix is not None:
        k = len(req.legs)
        mat = req.custom_correlation_matrix
        if len(mat) != k or any(len(row) != k for row in mat):
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail=f"custom_correlation_matrix must have shape {k}x{k} matching legs.",
            )
        for r_idx, row in enumerate(mat):
            for c_idx, val in enumerate(row):
                if not math.isfinite(val):
                    raise HTTPException(
                        status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                        detail=(
                            f"custom_correlation_matrix[{r_idx}][{c_idx}] must be a finite number."
                        ),
                    )


@router.get(
    "/correlations",
    response_model=CorrelationsResponse,
    operation_id="getGameCorrelations",
    summary="Get shrunk PSD empirical correlation matrix and candidate legs",
)
async def get_game_correlations(
    db_manager: Annotated[DatabaseManager, Depends(get_db_manager_dep)],
    sport: SportFilter = "all",
    game_id: str | None = None,
) -> CorrelationsResponse:
    """Return shrunk PSD empirical correlation matrix, game selector list, and candidate legs."""

    def _query() -> CorrelationsResponse | None:
        with db_manager.read_only() as con:
            return build_correlations_response(con, sport=sport, game_id=game_id)

    result = await asyncio.to_thread(_query)
    if result is None:
        msg = (
            f"No matching game found for game_id={game_id!r} and sport={sport!r}."
            if game_id is not None
            else f"No games available for sport={sport!r}."
        )
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=msg)
    return result


@router.post(
    "/simulate",
    response_model=MonteCarloResult,
    operation_id="simulateParlay",
    summary="Run 25,000-draw Gaussian Copula Monte Carlo parlay simulation",
)
async def simulate_parlay(
    payload: MonteCarloRequest,
    db_manager: Annotated[DatabaseManager, Depends(get_db_manager_dep)],
) -> MonteCarloResult:
    """Execute non-blocking Gaussian Copula simulation via ``asyncio.to_thread``."""
    _validate_simulation_request_hygiene(payload)

    def _load_context() -> tuple[list[list[float]] | None, str | None]:
        with db_manager.read_only() as con:
            return load_simulation_context(con, payload)

    empirical_matrix, home_team_abbr = await asyncio.to_thread(_load_context)
    return await asyncio.to_thread(
        simulate_parlay_copula,
        payload,
        empirical_matrix,
        home_team_abbr=home_team_abbr,
    )
