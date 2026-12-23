"""Swipe Deck micro-content router (``GET /api/v1/swipe-deck``)."""

from __future__ import annotations

import asyncio
from typing import Annotated

from fastapi import APIRouter, Depends, Query

from backend.api.deps import get_db_manager_dep
from backend.api.services import build_swipe_deck_response
from backend.db.connection import DatabaseManager
from contracts.models import SportFilter, SwipeCardCategory, SwipeDeckResponse

router = APIRouter(prefix="/api/v1", tags=["Editorial"])


@router.get(
    "/swipe-deck",
    response_model=SwipeDeckResponse,
    operation_id="getSwipeDeck",
    summary="Get published Swipe Deck micro-content cards",
)
async def get_swipe_deck(
    db_manager: Annotated[DatabaseManager, Depends(get_db_manager_dep)],
    sport: SportFilter = "all",
    category: SwipeCardCategory | None = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 30,
) -> SwipeDeckResponse:
    """Return published, fact-grounded Swipe Deck Quick Hit cards."""

    def _query() -> SwipeDeckResponse:
        with db_manager.read_only() as con:
            return build_swipe_deck_response(con, sport=sport, category=category, limit=limit)

    return await asyncio.to_thread(_query)
