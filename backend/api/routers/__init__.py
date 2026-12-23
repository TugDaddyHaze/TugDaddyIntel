"""Modular FastAPI routers implementing all TugDaddyBets v2.0 OpenAPI endpoints."""

from __future__ import annotations

from backend.api.routers.articles import router as articles_router
from backend.api.routers.command_center import router as command_center_router
from backend.api.routers.ops import router as ops_router
from backend.api.routers.portfolio import router as portfolio_router
from backend.api.routers.quant import router as quant_router
from backend.api.routers.swipe_deck import router as swipe_deck_router

__all__ = [
    "articles_router",
    "command_center_router",
    "ops_router",
    "portfolio_router",
    "quant_router",
    "swipe_deck_router",
]
