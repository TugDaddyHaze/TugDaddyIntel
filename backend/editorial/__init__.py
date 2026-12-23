"""Autonomous Editorial & Micro-Content Studio for TugDaddyBets v2.0.

Transforms verified `AnomalyBrief` packets and `WeeklyPortfolio` outputs into
fact-locked long-form `ScrollytellingArticle` stories and `SwipeCard` Quick Hits
across NFL, NBA, MLB, and NHL — gated by the hard-gate programmatic Fact-Grounding
Validator before persistence to DuckDB.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Literal

import duckdb
from pydantic import Field

from backend.db.repository import LEAGUE_IDS, SportsIntelRepository
from backend.editorial.articles import (
    ARTICLE_CHART_SEQUENCE,
    generate_league_articles,
    generate_scrollytelling_article,
)
from backend.editorial.fact_validator import (
    ExtractedNumericToken,
    FactWhitelist,
    audit_article_grounding,
    audit_swipe_card_grounding,
    build_fact_whitelist,
    enforce_article_grounding,
    enforce_swipe_card_grounding,
    extract_numeric_tokens,
    is_token_grounded,
)
from backend.editorial.llm_adapter import (
    DEFAULT_GEMINI_MODEL,
    ArticleCopyDraft,
    DeterministicEditorialCompiler,
    EditorialGenerator,
    GeminiEditorialAdapter,
    StepCopyDraft,
    SwipeCardCopyDraft,
    get_editorial_generator,
)
from backend.editorial.swipe_cards import (
    ALL_SWIPE_CATEGORIES,
    generate_swipe_cards,
)
from contracts.models import (
    ContractModel,
    LeagueId,
    ScrollytellingArticle,
    SportFilter,
    SwipeCard,
)


class LeagueEditorialCounts(ContractModel):
    """Per-league editorial production and grounding counts."""

    articles_generated: int = Field(ge=0)
    articles_published: int = Field(ge=0)
    articles_rejected: int = Field(ge=0)
    cards_generated: int = Field(ge=0)
    cards_published: int = Field(ge=0)
    cards_rejected: int = Field(ge=0)


class EditorialRunSummary(ContractModel):
    """Structured execution summary returned by `run_editorial_studio`."""

    sport: SportFilter
    leagues_processed: list[LeagueId]
    articles_generated: int = Field(ge=0)
    articles_published: int = Field(ge=0)
    articles_rejected: int = Field(ge=0)
    cards_generated: int = Field(ge=0)
    cards_published: int = Field(ge=0)
    cards_rejected: int = Field(ge=0)
    total_numbers_checked: int = Field(ge=0)
    total_numbers_verified: int = Field(ge=0)
    fact_audit_pass_rate: float = Field(ge=0.0, le=100.0)
    generation_mode: Literal["gemini", "deterministic", "mixed"]
    by_league: dict[LeagueId, LeagueEditorialCounts]
    articles: list[ScrollytellingArticle]
    cards: list[SwipeCard]
    generated_at_utc: datetime


def run_editorial_studio(
    con: duckdb.DuckDBPyConnection,
    sport: SportFilter = "all",
    seed: int = 42,
    *,
    articles_per_league: int = 3,
    cards_per_league: int = 7,
    generator: EditorialGenerator | None = None,
    persist: bool = True,
) -> EditorialRunSummary:
    """Generate, fact-audit, and persist Scrollytelling articles and Swipe Cards.

    Reads verified `AnomalyBrief` packets and `WeeklyPortfolio` snapshots from DuckDB
    via `SportsIntelRepository`, runs the hard-gate Fact-Grounding Validator on every
    article and swipe card, and idempotently upserts outputs into `articles` and
    `swipe_cards`.
    """
    repo = SportsIntelRepository(con)
    active_gen = generator or get_editorial_generator()
    now_utc = datetime.now(UTC)

    leagues: tuple[LeagueId, ...] = LEAGUE_IDS if sport == "all" else (sport,)
    all_articles: list[ScrollytellingArticle] = []
    all_cards: list[SwipeCard] = []
    by_league: dict[LeagueId, LeagueEditorialCounts] = {}
    leagues_processed: list[LeagueId] = []

    for lg_idx, lg in enumerate(leagues):
        anomalies = repo.list_anomalies(league_id=lg, limit=50)
        portfolios = repo.list_portfolios(league_id=lg, status="active")
        if not portfolios:
            portfolios = repo.list_portfolios(league_id=lg)
        active_portfolio = portfolios[0] if portfolios else None

        if not anomalies and active_portfolio is None:
            continue

        leagues_processed.append(lg)
        league_seed = seed + lg_idx * 100

        league_articles = generate_league_articles(
            con,
            lg,
            anomalies=anomalies,
            portfolio=active_portfolio,
            generator=active_gen,
            target_count=articles_per_league,
            seed=league_seed,
            now_utc=now_utc,
        )
        league_cards = generate_swipe_cards(
            con,
            lg,
            anomalies=anomalies,
            portfolio=active_portfolio,
            generator=active_gen,
            target_count=cards_per_league,
            seed=league_seed,
            now_utc=now_utc,
        )

        if persist:
            if league_articles:
                repo.upsert_articles(league_articles)
            if league_cards:
                repo.upsert_swipe_cards(league_cards)

        art_pub = sum(1 for a in league_articles if a.status == "published")
        art_rej = sum(1 for a in league_articles if a.status != "published")
        card_pub = sum(1 for c in league_cards if c.status == "published")
        card_rej = sum(1 for c in league_cards if c.status != "published")

        by_league[lg] = LeagueEditorialCounts(
            articles_generated=len(league_articles),
            articles_published=art_pub,
            articles_rejected=art_rej,
            cards_generated=len(league_cards),
            cards_published=card_pub,
            cards_rejected=card_rej,
        )
        all_articles.extend(league_articles)
        all_cards.extend(league_cards)

    total_checked = sum(a.fact_audit.total_numbers_checked for a in all_articles) + sum(
        c.fact_audit.total_numbers_checked for c in all_cards
    )
    total_verified = sum(a.fact_audit.verified_count for a in all_articles) + sum(
        c.fact_audit.verified_count for c in all_cards
    )
    pass_rate = 100.0 if total_checked == 0 else round((total_verified / total_checked) * 100.0, 2)

    modes = {
        *(a.generation_mode for a in all_articles),
        *(c.generation_mode for c in all_cards),
    }
    if modes == {"gemini"}:
        gen_mode: Literal["gemini", "deterministic", "mixed"] = "gemini"
    elif modes == {"deterministic"} or not modes:
        gen_mode = "deterministic"
    else:
        gen_mode = "mixed"

    return EditorialRunSummary(
        sport=sport,
        leagues_processed=leagues_processed,
        articles_generated=len(all_articles),
        articles_published=sum(1 for a in all_articles if a.status == "published"),
        articles_rejected=sum(1 for a in all_articles if a.status != "published"),
        cards_generated=len(all_cards),
        cards_published=sum(1 for c in all_cards if c.status == "published"),
        cards_rejected=sum(1 for c in all_cards if c.status != "published"),
        total_numbers_checked=total_checked,
        total_numbers_verified=total_verified,
        fact_audit_pass_rate=pass_rate,
        generation_mode=gen_mode,
        by_league=by_league,
        articles=all_articles,
        cards=all_cards,
        generated_at_utc=now_utc,
    )


__all__ = [
    "ALL_SWIPE_CATEGORIES",
    "ARTICLE_CHART_SEQUENCE",
    "DEFAULT_GEMINI_MODEL",
    "ArticleCopyDraft",
    "DeterministicEditorialCompiler",
    "EditorialGenerator",
    "EditorialRunSummary",
    "ExtractedNumericToken",
    "FactWhitelist",
    "GeminiEditorialAdapter",
    "LeagueEditorialCounts",
    "StepCopyDraft",
    "SwipeCardCopyDraft",
    "audit_article_grounding",
    "audit_swipe_card_grounding",
    "build_fact_whitelist",
    "enforce_article_grounding",
    "enforce_swipe_card_grounding",
    "extract_numeric_tokens",
    "generate_league_articles",
    "generate_scrollytelling_article",
    "generate_swipe_cards",
    "get_editorial_generator",
    "is_token_grounded",
    "run_editorial_studio",
]
