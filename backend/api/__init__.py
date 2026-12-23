"""TugDaddyBets v2.0 FastAPI Gateway & Shared Contract-Validated Query Services."""

from __future__ import annotations

from backend.api.deps import GatewayConfig
from backend.api.main import app, create_app
from backend.api.services import (
    article_to_summary,
    build_article_detail,
    build_article_list_response,
    build_command_center_response,
    build_correlations_response,
    build_ops_status_response,
    build_portfolio_current_response,
    build_portfolio_performance_response,
    build_swipe_deck_response,
    execute_pipeline_trigger,
    load_simulation_context,
)

__all__ = [
    "GatewayConfig",
    "app",
    "article_to_summary",
    "build_article_detail",
    "build_article_list_response",
    "build_command_center_response",
    "build_correlations_response",
    "build_ops_status_response",
    "build_portfolio_current_response",
    "build_portfolio_performance_response",
    "build_swipe_deck_response",
    "create_app",
    "execute_pipeline_trigger",
    "load_simulation_context",
]
