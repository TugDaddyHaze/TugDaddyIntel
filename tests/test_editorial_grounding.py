"""Adversarial Fact-Grounding Validator QA tests for articles and swipe cards."""

from __future__ import annotations

from backend.db.connection import DatabaseManager
from backend.db.repository import SportsIntelRepository
from backend.editorial import (
    enforce_article_grounding,
    enforce_swipe_card_grounding,
)


def test_replay_editorial_achieves_100_percent_grounding(seeded_env):
    """Every published replay article and swipe card must achieve passed=True & 100% pass rate."""
    db_mgr = DatabaseManager(db_path=seeded_env.db_path)
    with db_mgr.read_only() as con:
        repo = SportsIntelRepository(con)
        articles = repo.list_articles(league_id="all", status="published", limit=100)
        cards = repo.list_swipe_cards(league_id="all", status="published", limit=200)

        assert len(articles) >= 8, f"Expected >= 8 published articles, got {len(articles)}"
        assert len(cards) >= 24, f"Expected >= 24 published swipe cards, got {len(cards)}"

        for art in articles:
            assert art.fact_audit.passed is True, f"Article failed audit: {art.slug}"
            assert art.fact_audit.pass_rate == 100.0, (
                f"Article {art.slug} pass_rate={art.fact_audit.pass_rate}, "
                f"ungrounded={art.fact_audit.ungrounded_tokens}"
            )

        for card in cards:
            assert card.fact_audit.passed is True, f"Card failed audit: {card.card_id}"
            assert card.fact_audit.pass_rate == 100.0, (
                f"Card {card.card_id} pass_rate={card.fact_audit.pass_rate}, "
                f"ungrounded={card.fact_audit.ungrounded_tokens}"
            )


def test_hallucinated_stats_rejected_in_article_and_swipe_card(seeded_env):
    """Injecting fabricated stats (492.5 yards, 88.7%) MUST fail the hard-gate validator."""
    db_mgr = DatabaseManager(db_path=seeded_env.db_path)
    with db_mgr.read_only() as con:
        repo = SportsIntelRepository(con)
        articles = repo.list_articles(league_id="all", status="published", limit=10)
        assert articles, "No published articles found"
        article = articles[0]
        anomalies = repo.list_anomalies(league_id=article.league_id, limit=50)
        brief = next((a for a in anomalies if a.anomaly_id == article.anomaly_id), anomalies[0])
        portfolios = repo.list_portfolios(league_id=article.league_id, status="active")
        portfolio = portfolios[0] if portfolios else None

        # Inject hallucinated stats into article body markdown
        poisoned_step = article.steps[0].model_copy(
            update={
                "body_markdown": (
                    f"{article.steps[0].body_markdown} "
                    "In a completely fabricated burst he racked up 492.5 yards at an 88.7% clip."
                )
            }
        )
        poisoned_article = article.model_copy(update={"steps": [poisoned_step, *article.steps[1:]]})
        gated_article = enforce_article_grounding(poisoned_article, brief, portfolio=portfolio)
        assert gated_article.fact_audit.passed is False
        assert gated_article.status == "rejected_ungrounded"
        assert len(gated_article.fact_audit.ungrounded_tokens) >= 1
        joined_art_tokens = " ".join(gated_article.fact_audit.ungrounded_tokens)
        assert "492.5" in joined_art_tokens or "88.7" in joined_art_tokens

        # Inject hallucinated stats into swipe card sharp_take
        cards = repo.list_swipe_cards(league_id=article.league_id, status="published", limit=10)
        assert cards, "No published swipe cards found"
        card = cards[0]
        card_brief = (
            next((a for a in anomalies if a.anomaly_id == card.anomaly_id), None)
            if card.anomaly_id
            else None
        )
        poisoned_card = card.model_copy(
            update={
                "sharp_take": (
                    f"{card.sharp_take} Projected surge hits 492.5 yards with 88.7% confidence."
                )
            }
        )
        gated_card = enforce_swipe_card_grounding(
            poisoned_card,
            brief=card_brief,
            portfolio=portfolio if card_brief is not None else None,
        )
        assert gated_card.fact_audit.passed is False
        assert gated_card.status == "rejected_ungrounded"
        assert len(gated_card.fact_audit.ungrounded_tokens) >= 1
        joined_card_tokens = " ".join(gated_card.fact_audit.ungrounded_tokens)
        assert "492.5" in joined_card_tokens or "88.7" in joined_card_tokens
