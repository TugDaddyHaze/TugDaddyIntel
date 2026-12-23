"""Hard-gate Programmatic Fact-Grounding Validator for TugDaddyBets v2.0.

Extracts every numeric token from generated editorial prose (Scrollytelling Articles
and Swipe Deck Quick Hits) and verifies each token against a strict numeric whitelist
constructed exclusively from verified `AnomalyBrief` and optional `WeeklyPortfolio`
data. Any ungrounded number forces `passed = False` and blocks publication
(`status = "rejected_ungrounded"`).
"""

from __future__ import annotations

import math
import re
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime

from contracts.models import (
    AnomalyBrief,
    FactAuditResult,
    PortfolioEntry,
    QuantHandoffLeg,
    ScrollytellingArticle,
    SwipeCard,
    WeeklyPortfolio,
)

# Matches numbers (including comma-separated thousands, decimals, leading-dot decimals,
# optional leading +/- sign, and optional trailing %, sigma, or ordinal suffix) while
# ignoring alphanumeric identifiers such as L3, L5, L10, QB1, WR1, or v2.0.
_NUMERIC_TOKEN_RE = re.compile(
    r"(?<![A-Za-z0-9.,])"
    r"(?P<sign>[+-])?"
    r"(?P<num>\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?|\.\d+)"
    r"(?P<suffix>%|\u03c3|th\b|st\b|nd\b|rd\b)?",
)

# Structural metadata number extractor (used only on trusted metadata strings like
# week_or_slate="Week 15", window_label="Season (14G) Matchup", metric_label="3-Pointers Made").
_METADATA_NUM_RE = re.compile(r"(?<![A-Za-z0-9.,])\d+(?:\.\d+)?")

DEFAULT_ABS_TOLERANCE: float = 0.05
DEFAULT_REL_TOLERANCE: float = 0.015
EXACT_ODDS_TOLERANCE: float = 0.05


@dataclass(frozen=True)
class ExtractedNumericToken:
    """Single numeric token extracted from editorial prose."""

    raw: str
    value: float
    field_name: str
    has_plus: bool
    has_minus: bool
    has_decimal: bool
    suffix: str

    @property
    def is_explicitly_signed(self) -> bool:
        """Return True if the token carried an explicit leading '+' or '-'."""
        return self.has_plus or self.has_minus

    @property
    def is_american_odds_like(self) -> bool:
        """Return True for explicitly signed integers of magnitude >= 100 without unit suffix."""
        return (
            self.is_explicitly_signed
            and not self.has_decimal
            and not self.suffix
            and abs(self.value) >= 100.0
        )


@dataclass(frozen=True)
class FactWhitelist:
    """Verified numeric whitelist separating sign-preserving and unsigned magnitudes."""

    signed_values: frozenset[float]
    unsigned_values: frozenset[float]

    @property
    def all_values(self) -> frozenset[float]:
        """Union of all whitelisted numeric values."""
        return self.signed_values | self.unsigned_values


def extract_numeric_tokens(text: str, *, field_name: str = "prose") -> list[ExtractedNumericToken]:
    """Extract every numeric token from a prose string.

    Captures decimals, signed American odds (`-110`, `+240`), percentages (`+14.2%`),
    z-scores (`+2.8 SD`, `-4.77`), ordinals (`99.9th`), and standalone integers while
    ignoring letter-prefixed codes like `L3`, `L5`, `L10`, `QB1`, or `v2.0`.
    """
    if not text:
        return []
    tokens: list[ExtractedNumericToken] = []
    for match in _NUMERIC_TOKEN_RE.finditer(text):
        sign = match.group("sign") or ""
        num_str = match.group("num")
        suffix = match.group("suffix") or ""
        raw = match.group(0)
        cleaned = num_str.replace(",", "")
        try:
            magnitude = float(cleaned)
        except ValueError:
            continue
        if not math.isfinite(magnitude):
            continue
        value = -magnitude if sign == "-" else magnitude
        tokens.append(
            ExtractedNumericToken(
                raw=raw,
                value=value,
                field_name=field_name,
                has_plus=(sign == "+"),
                has_minus=(sign == "-"),
                has_decimal=("." in cleaned),
                suffix=suffix,
            )
        )
    return tokens


def _add_value_variants(
    signed_target: set[float],
    unsigned_target: set[float],
    value: float | int | None,
    *,
    include_pct_scale: bool = True,
) -> None:
    """Expand a verified source value into its legitimate rounding & scale variants."""
    if value is None:
        return
    fval = float(value)
    if not math.isfinite(fval):
        return

    def _add_rounded(bucket: set[float], v: float) -> None:
        bucket.add(v)
        bucket.add(round(v, 3))
        bucket.add(round(v, 2))
        bucket.add(round(v, 1))
        bucket.add(float(round(v)))

    _add_rounded(signed_target, fval)
    _add_rounded(unsigned_target, abs(fval))

    if include_pct_scale and 0.0 < abs(fval) < 1.0:
        pct_val = fval * 100.0
        _add_rounded(signed_target, pct_val)
        _add_rounded(unsigned_target, abs(pct_val))


def _add_metadata_numbers(
    signed_target: set[float],
    unsigned_target: set[float],
    text: str | None,
) -> None:
    """Whitelist numeric tokens embedded in trusted source metadata strings."""
    if not text:
        return
    for match in _METADATA_NUM_RE.finditer(text):
        try:
            val = float(match.group(0))
        except ValueError:
            continue
        _add_value_variants(signed_target, unsigned_target, val, include_pct_scale=False)


def _add_handoff_leg_values(
    signed_target: set[float],
    unsigned_target: set[float],
    leg: QuantHandoffLeg,
) -> None:
    """Add all verified numeric fields from a `QuantHandoffLeg`."""
    _add_value_variants(signed_target, unsigned_target, leg.line, include_pct_scale=False)
    _add_value_variants(signed_target, unsigned_target, leg.american_odds, include_pct_scale=False)
    _add_value_variants(
        signed_target,
        unsigned_target,
        leg.opp_american_odds,
        include_pct_scale=False,
    )
    _add_value_variants(signed_target, unsigned_target, leg.projected_mean, include_pct_scale=False)
    _add_value_variants(signed_target, unsigned_target, leg.projected_std, include_pct_scale=False)
    _add_value_variants(
        signed_target,
        unsigned_target,
        leg.weibull_hazard_pct,
        include_pct_scale=False,
    )
    _add_value_variants(
        signed_target,
        unsigned_target,
        leg.shrinkage_tau_pct,
        include_pct_scale=False,
    )


def _add_portfolio_entry_values(
    signed_target: set[float],
    unsigned_target: set[float],
    entry: PortfolioEntry,
) -> None:
    """Add core grounded numeric fields from a matched `PortfolioEntry`.

    Intentionally excludes unreferenced secondary noise (`multi_book.quotes`,
    `script_scenarios`, `conviction_score`, `weather_risk_score`) so unrelated
    numbers cannot inflate the whitelist and mask hallucinated statistics.
    """
    _add_value_variants(
        signed_target,
        unsigned_target,
        entry.entry_american_odds,
        include_pct_scale=False,
    )
    _add_value_variants(signed_target, unsigned_target, entry.independent_prob)
    _add_value_variants(signed_target, unsigned_target, entry.correlated_prob)
    _add_value_variants(signed_target, unsigned_target, entry.book_implied_prob)
    _add_value_variants(
        signed_target,
        unsigned_target,
        entry.correlation_lift_pct,
        include_pct_scale=False,
    )
    _add_value_variants(signed_target, unsigned_target, entry.ev_pct, include_pct_scale=False)
    _add_value_variants(
        signed_target,
        unsigned_target,
        entry.recommended_stake_pct,
        include_pct_scale=False,
    )
    _add_value_variants(
        signed_target,
        unsigned_target,
        entry.recommended_units,
        include_pct_scale=False,
    )
    _add_value_variants(signed_target, unsigned_target, len(entry.legs), include_pct_scale=False)

    for leg in entry.legs:
        _add_value_variants(signed_target, unsigned_target, leg.line, include_pct_scale=False)
        _add_value_variants(
            signed_target,
            unsigned_target,
            leg.odds_american,
            include_pct_scale=False,
        )
        _add_value_variants(signed_target, unsigned_target, leg.model_prob)
        _add_value_variants(signed_target, unsigned_target, leg.book_implied_prob)
        _add_value_variants(signed_target, unsigned_target, leg.power_devig_prob)
        _add_value_variants(
            signed_target,
            unsigned_target,
            leg.weibull_hazard_pct,
            include_pct_scale=False,
        )
        _add_value_variants(
            signed_target,
            unsigned_target,
            leg.shrinkage_tau_pct,
            include_pct_scale=False,
        )

    for hleg in entry.quant_handoff.legs:
        _add_handoff_leg_values(signed_target, unsigned_target, hleg)


def _select_relevant_portfolio_entries(
    portfolio: WeeklyPortfolio,
    *,
    entity_ids: Sequence[str] = (),
    game_id: str | None = None,
    handoff_legs: Sequence[QuantHandoffLeg] = (),
) -> list[PortfolioEntry]:
    """Select only the `PortfolioEntry` objects directly referenced by an article or card."""
    all_entries: list[PortfolioEntry] = [
        *portfolio.core_singles,
        *portfolio.correlated_parlays,
        *portfolio.asymmetric_longshots,
    ]
    if not all_entries:
        return []

    # Priority 1: exact handoff leg signature match (game_id + entity/stat set)
    if handoff_legs:
        target_sig = {(leg.entity_id, leg.stat_key) for leg in handoff_legs}
        exact_matches = [
            entry
            for entry in all_entries
            if (game_id is None or entry.game_id == game_id)
            and {(leg.entity_id, leg.stat_key) for leg in entry.legs} == target_sig
        ]
        if exact_matches:
            return exact_matches

    # Priority 2: entries matching any explicitly targeted entity_id
    id_set = {eid for eid in entity_ids if eid}
    if id_set:
        entity_matches = [
            entry for entry in all_entries if any(leg.entity_id in id_set for leg in entry.legs)
        ]
        if game_id is not None:
            scoped = [entry for entry in entity_matches if entry.game_id == game_id]
            if scoped:
                return scoped
        if entity_matches:
            return entity_matches

    return []


def build_fact_whitelist(
    brief: AnomalyBrief | None = None,
    portfolio: WeeklyPortfolio | None = None,
    *,
    extra_values: Sequence[float] = (),
    entity_ids: Sequence[str] | None = None,
    game_id: str | None = None,
    handoff_legs: Sequence[QuantHandoffLeg] = (),
) -> FactWhitelist:
    """Build a tightly scoped numeric whitelist from `AnomalyBrief` and optional `WeeklyPortfolio`.

    When `portfolio` is supplied alongside a `brief` or explicit scoping filters
    (`entity_ids` / `game_id` / `handoff_legs`), only portfolio-level caps/summary
    values and matching `PortfolioEntry` core fields are whitelisted. Unreferenced
    noise (`multi_book.quotes`, `script_scenarios`, `atomic_distribution.buckets`,
    `conviction_score`, `weather_risk_score`) is excluded to prevent false accepts.

    Includes rounding variants (`1dp`, `2dp`, `3dp`, rounded `int`, unsigned `abs`, and
    `100 * v` percentage scaling for decimal probabilities/ratios strictly in `(0, 1)`).
    """
    signed_target: set[float] = set()
    unsigned_target: set[float] = set()

    if brief is not None:
        _add_value_variants(signed_target, unsigned_target, brief.observed_value)
        _add_value_variants(signed_target, unsigned_target, brief.baseline_value)
        _add_value_variants(signed_target, unsigned_target, brief.expected_value)
        _add_value_variants(signed_target, unsigned_target, brief.z_score, include_pct_scale=False)
        _add_value_variants(
            signed_target,
            unsigned_target,
            brief.percentile,
            include_pct_scale=False,
        )
        _add_value_variants(
            signed_target,
            unsigned_target,
            brief.sample_size,
            include_pct_scale=False,
        )
        _add_value_variants(
            signed_target,
            unsigned_target,
            brief.severity_score,
            include_pct_scale=False,
        )
        _add_value_variants(signed_target, unsigned_target, brief.season, include_pct_scale=False)

        # Deterministic deltas directly derivable from brief core numbers
        delta_abs = brief.observed_value - brief.baseline_value
        _add_value_variants(signed_target, unsigned_target, delta_abs, include_pct_scale=False)
        if abs(brief.baseline_value) > 1e-6:
            delta_pct = (
                (brief.observed_value - brief.baseline_value) / abs(brief.baseline_value)
            ) * 100.0
            _add_value_variants(signed_target, unsigned_target, delta_pct, include_pct_scale=False)
        if brief.expected_value is not None:
            reg_gap = brief.observed_value - brief.expected_value
            _add_value_variants(signed_target, unsigned_target, reg_gap, include_pct_scale=False)

        for fact in brief.verified_facts:
            is_pct_or_odds = fact.unit in ("%", "/100", "american", "games", "SD")
            _add_value_variants(
                signed_target,
                unsigned_target,
                fact.value,
                include_pct_scale=not is_pct_or_odds,
            )

        for pt in brief.chart_dataset:
            _add_value_variants(signed_target, unsigned_target, pt.x, include_pct_scale=False)
            _add_value_variants(signed_target, unsigned_target, pt.y, include_pct_scale=False)
            _add_value_variants(
                signed_target,
                unsigned_target,
                pt.secondary_value,
                include_pct_scale=False,
            )

        for leg in brief.candidate_legs:
            _add_handoff_leg_values(signed_target, unsigned_target, leg)

        # Trusted source metadata strings (e.g., "Week 15", "Slate 13", "3-Pointers Made")
        _add_metadata_numbers(signed_target, unsigned_target, brief.week_or_slate)
        _add_metadata_numbers(signed_target, unsigned_target, brief.window_label)
        _add_metadata_numbers(signed_target, unsigned_target, brief.metric_label)

    if portfolio is not None:
        _add_value_variants(
            signed_target,
            unsigned_target,
            portfolio.season,
            include_pct_scale=False,
        )
        _add_value_variants(
            signed_target,
            unsigned_target,
            portfolio.bankroll_reference,
            include_pct_scale=False,
        )
        _add_value_variants(signed_target, unsigned_target, portfolio.kelly_fraction)
        _add_value_variants(
            signed_target,
            unsigned_target,
            portfolio.total_allocated_pct,
            include_pct_scale=False,
        )
        _add_value_variants(
            signed_target,
            unsigned_target,
            portfolio.max_single_play_cap_pct,
            include_pct_scale=False,
        )
        _add_value_variants(
            signed_target,
            unsigned_target,
            portfolio.max_game_exposure_cap_pct,
            include_pct_scale=False,
        )
        _add_value_variants(
            signed_target,
            unsigned_target,
            portfolio.max_slate_exposure_cap_pct,
            include_pct_scale=False,
        )
        _add_value_variants(
            signed_target,
            unsigned_target,
            portfolio.expected_portfolio_ev_pct,
            include_pct_scale=False,
        )
        _add_value_variants(
            signed_target,
            unsigned_target,
            portfolio.active_units,
            include_pct_scale=False,
        )
        _add_value_variants(
            signed_target,
            unsigned_target,
            portfolio.max_parlay_appearances_per_player,
            include_pct_scale=False,
        )
        _add_metadata_numbers(signed_target, unsigned_target, portfolio.week_or_slate)
        _add_metadata_numbers(signed_target, unsigned_target, portfolio.allocation_profile)

        scope_ids: tuple[str, ...]
        if entity_ids is not None:
            scope_ids = tuple(entity_ids)
        elif brief is not None:
            scope_ids = (brief.entity_id, *(leg.entity_id for leg in brief.candidate_legs))
        else:
            scope_ids = ()

        scope_gid = game_id if game_id is not None else (brief.game_id if brief else None)
        if scope_ids or scope_gid or handoff_legs:
            matched_entries = _select_relevant_portfolio_entries(
                portfolio,
                entity_ids=scope_ids,
                game_id=scope_gid,
                handoff_legs=handoff_legs,
            )
            for entry in matched_entries:
                _add_portfolio_entry_values(signed_target, unsigned_target, entry)
        elif brief is None:
            # Unscoped standalone portfolio whitelist fallback (still excludes noise fields)
            for entry in (
                *portfolio.core_singles,
                *portfolio.correlated_parlays,
                *portfolio.asymmetric_longshots,
            ):
                _add_portfolio_entry_values(signed_target, unsigned_target, entry)

    for val in extra_values:
        _add_value_variants(signed_target, unsigned_target, val)

    return FactWhitelist(
        signed_values=frozenset(signed_target),
        unsigned_values=frozenset(unsigned_target),
    )


def _matches_within_tolerance(
    value: float,
    candidates: Iterable[float],
    *,
    exact_only: bool = False,
) -> bool:
    """Return True if `value` matches any whitelisted value within tolerance."""
    for target in candidates:
        if exact_only:
            if abs(value - target) <= EXACT_ODDS_TOLERANCE:
                return True
        else:
            tol = max(DEFAULT_ABS_TOLERANCE, DEFAULT_REL_TOLERANCE * abs(target))
            if abs(value - target) <= tol:
                return True
    return False


def is_token_grounded(token: ExtractedNumericToken, whitelist: FactWhitelist) -> bool:
    """Verify whether a single extracted numeric token is grounded in `whitelist`."""
    if token.is_american_odds_like:
        return _matches_within_tolerance(
            token.value,
            whitelist.signed_values,
            exact_only=True,
        )
    if token.is_explicitly_signed:
        return _matches_within_tolerance(token.value, whitelist.signed_values)
    return _matches_within_tolerance(token.value, whitelist.all_values)


def _evaluate_prose_fields(
    prose_fields: Sequence[tuple[str, str]],
    whitelist: FactWhitelist,
    *,
    checked_at_utc: datetime | None = None,
) -> FactAuditResult:
    """Extract all numeric tokens from `prose_fields` and grade against `whitelist`."""
    all_tokens: list[ExtractedNumericToken] = []
    for field_name, text in prose_fields:
        all_tokens.extend(extract_numeric_tokens(text, field_name=field_name))

    verified_count = 0
    ungrounded_tokens: list[str] = []
    for token in all_tokens:
        if is_token_grounded(token, whitelist):
            verified_count += 1
        else:
            ungrounded_tokens.append(f"{token.raw} ({token.field_name})")

    total = len(all_tokens)
    pass_rate = 100.0 if total == 0 else round((verified_count / total) * 100.0, 2)
    passed = len(ungrounded_tokens) == 0
    return FactAuditResult(
        passed=passed,
        total_numbers_checked=total,
        verified_count=verified_count,
        pass_rate=pass_rate,
        ungrounded_tokens=ungrounded_tokens,
        checked_at_utc=checked_at_utc or datetime.now(UTC),
    )


def audit_article_grounding(
    article: ScrollytellingArticle,
    brief: AnomalyBrief,
    portfolio: WeeklyPortfolio | None = None,
) -> FactAuditResult:
    """Hard-gate fact-grounding audit for a `ScrollytellingArticle`.

    Checks every numeric token across `title`, `dek`, `hero_thesis`, every step's
    `heading`, `body_markdown`, and `pull_quote`, `key_stat_badges`, and
    `portfolio_angle.thesis_summary` against the verified `AnomalyBrief` (and optional
    scoped `WeeklyPortfolio` entries matching this article's entities/legs).
    """
    handoff = article.portfolio_angle.quant_handoff
    entity_ids = (brief.entity_id, *(leg.entity_id for leg in handoff.legs))
    whitelist = build_fact_whitelist(
        brief=brief,
        portfolio=portfolio,
        entity_ids=entity_ids,
        game_id=handoff.game_id,
        handoff_legs=handoff.legs,
    )
    prose_fields: list[tuple[str, str]] = [
        ("title", article.title),
        ("dek", article.dek),
        ("hero_thesis", article.hero_thesis),
        ("portfolio_angle.thesis_summary", article.portfolio_angle.thesis_summary),
    ]
    for b_idx, badge in enumerate(article.key_stat_badges):
        prose_fields.append((f"key_stat_badges[{b_idx}].value", badge.value))
        if badge.delta:
            prose_fields.append((f"key_stat_badges[{b_idx}].delta", badge.delta))

    for step in article.steps:
        prefix = f"steps[{step.step_index}]"
        prose_fields.append((f"{prefix}.heading", step.heading))
        prose_fields.append((f"{prefix}.body_markdown", step.body_markdown))
        if step.pull_quote:
            prose_fields.append((f"{prefix}.pull_quote", step.pull_quote))

    return _evaluate_prose_fields(prose_fields, whitelist)


def audit_swipe_card_grounding(
    card: SwipeCard,
    brief: AnomalyBrief | None = None,
    portfolio: WeeklyPortfolio | None = None,
) -> FactAuditResult:
    """Hard-gate fact-grounding audit for a `SwipeCard`.

    Checks every numeric token across `headline`, `sharp_take`, `hero_stat`, and
    `delta_pill` against the verified `AnomalyBrief` and/or scoped `WeeklyPortfolio`
    entry matching this card's entity/legs. If both `brief` and `portfolio` are `None`,
    falls back to verifying prose against the card's own structured numeric telemetry
    fields (`sparkline_series`, `ev_pct`, `correlation_lift_pct`, `confidence_score`,
    `quant_handoff` legs, `season`).
    """
    extra_values: list[float] = []
    if brief is None and portfolio is None:
        extra_values.extend(
            [
                float(card.season),
                card.confidence_score,
                card.ev_pct,
                *([card.correlation_lift_pct] if card.correlation_lift_pct is not None else []),
                *(pt.value for pt in card.sparkline_series),
            ]
        )
        for leg in card.quant_handoff.legs:
            extra_values.extend(
                [
                    leg.line,
                    float(leg.american_odds),
                    leg.projected_mean,
                    leg.projected_std,
                    leg.weibull_hazard_pct,
                    leg.shrinkage_tau_pct,
                ]
            )
            if leg.opp_american_odds is not None:
                extra_values.append(float(leg.opp_american_odds))

    entity_ids = (card.entity_id, *(leg.entity_id for leg in card.quant_handoff.legs))
    whitelist = build_fact_whitelist(
        brief=brief,
        portfolio=portfolio,
        extra_values=extra_values,
        entity_ids=entity_ids,
        game_id=card.game_id,
        handoff_legs=card.quant_handoff.legs,
    )
    prose_fields: list[tuple[str, str]] = [
        ("headline", card.headline),
        ("sharp_take", card.sharp_take),
        ("hero_stat", card.hero_stat),
        ("delta_pill", card.delta_pill),
    ]
    return _evaluate_prose_fields(prose_fields, whitelist)


def enforce_article_grounding(
    article: ScrollytellingArticle,
    brief: AnomalyBrief,
    portfolio: WeeklyPortfolio | None = None,
) -> ScrollytellingArticle:
    """Audit `article` and return a copy with updated `fact_audit` and hard-gated `status`."""
    audit = audit_article_grounding(article, brief, portfolio=portfolio)
    next_status = "published" if audit.passed else "rejected_ungrounded"
    return article.model_copy(update={"fact_audit": audit, "status": next_status})


def enforce_swipe_card_grounding(
    card: SwipeCard,
    brief: AnomalyBrief | None = None,
    portfolio: WeeklyPortfolio | None = None,
) -> SwipeCard:
    """Audit `card` and return a copy with updated `fact_audit` and hard-gated `status`."""
    audit = audit_swipe_card_grounding(card, brief=brief, portfolio=portfolio)
    next_status = "published" if audit.passed else "rejected_ungrounded"
    return card.model_copy(update={"fact_audit": audit, "status": next_status})
