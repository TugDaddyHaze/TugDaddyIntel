"""Scrollytelling editorial articles router (``GET /api/v1/articles`` & ``/{slug}``)."""

from __future__ import annotations

import asyncio
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, status

from backend.api.deps import get_db_manager_dep
from backend.api.services import build_article_detail, build_article_list_response
from backend.db.connection import DatabaseManager
from contracts.models import ArticleListResponse, ScrollytellingArticle, SportFilter

router = APIRouter(prefix="/api/v1", tags=["Editorial"])


@router.get(
    "/articles",
    response_model=ArticleListResponse,
    operation_id="listArticles",
    summary="List published Scrollytelling editorial stories",
)
async def list_articles(
    db_manager: Annotated[DatabaseManager, Depends(get_db_manager_dep)],
    sport: SportFilter = "all",
    limit: Annotated[int, Query(ge=1, le=50)] = 20,
) -> ArticleListResponse:
    """Return magazine index summaries of published Scrollytelling stories."""

    def _query() -> ArticleListResponse:
        with db_manager.read_only() as con:
            return build_article_list_response(con, sport=sport, limit=limit)

    return await asyncio.to_thread(_query)


@router.get(
    "/articles/{slug}",
    response_model=ScrollytellingArticle,
    operation_id="getArticleBySlug",
    summary="Retrieve a single published Scrollytelling article",
)
async def get_article_by_slug(
    slug: str,
    db_manager: Annotated[DatabaseManager, Depends(get_db_manager_dep)],
) -> ScrollytellingArticle:
    """Return a single published Scrollytelling article or HTTP 404 if missing/unpublished."""

    def _query() -> ScrollytellingArticle | None:
        with db_manager.read_only() as con:
            return build_article_detail(con, slug=slug)

    article = await asyncio.to_thread(_query)
    if article is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Published article not found: {slug}",
        )
    return article
