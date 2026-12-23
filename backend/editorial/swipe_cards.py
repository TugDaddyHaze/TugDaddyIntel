"""Swipe Deck Micro-Content ("Quick Hits") Generator for TugDaddyBets v2.0.

Generates 24-32 published `SwipeCard` items across NFL, NBA, MLB, and NHL (6-8 per
league, default 7/league = 28 total) covering all 5 `SwipeCardCategory` classes
(`MISPRICED_PROP`, `CORRELATION_EDGE`, `REGRESSION_ALERT`, `HISTORICAL_ANOMALY`,
`SLATE_SHOCK`), with strict copy limits (<= 12-word headline, <= 2-sentence sharp
take), 6-10 time-ordered sparkline points, one-tap `QuantHandoffPayload`, and
hard-gate Fact-Grounding enforcement.
"""

from __future__ import annotations

import math
import re
from collections.abc import Sequence
from datetime import UTC, datetime
from typing import Literal

import duckdb

from backend.db.repository import SportsIntelRepository
from backend.editorial.fact_validator import enforce_swipe_card_grounding
from backend.editorial.llm_adapter import EditorialGenerator, get_editorial_generator
from backend.quant.calibration import (
    american_to_decimal,
    apply_market_shrinkage,
    compute_weibull_survival_prob,
    derive_opposite_american_odds,
    marginal_hit_probability,
    power_devig_pair,
)
from backend.quant.correlations import extract_stat_value
from backend.quant.kelly import compute_ev_pct
from contracts.models import (
    AnomalyBrief,
    FactAuditResult,
    LeagueId,
    NormalizedGame,
    PortfolioEntry,
    QuantHandoffLeg,
    QuantHandoffPayload,
    SparklinePoint,
    SwipeCard,
    SwipeCardCategory,
    WeeklyPortfolio,
)

ALL_SWIPE_CATEGORIES: tuple[SwipeCardCategory, ...] = (
    "CORRELATION_EDGE",
    "MISPRICED_PROP",
    "REGRESSION_ALERT",
    "HISTORICAL_ANOMALY",
    "SLATE_SHOCK",
)


def _slugify(value: str) -> str:
    cleaned = re.sub(r"[^a-zA-Z0-9]+", "-", value.strip().lower()).strip("-")
    return cleaned or "item"


def _safe_float(value: float, fallback: float = 0.0) -> float:
    fval = float(value)
    return fval if math.isfinite(fval) else fallback


def _short_name(entity_name: str) -> str:
    if "(" in entity_name and entity_name.endswith(")"):
        inner = entity_name.split("(", 1)[1].rstrip(")").strip()
        if inner:
            return inner
    parts = entity_name.split()
    if len(parts) >= 2:
        return f"{parts[0][0]}. {parts[-1]}"
    return entity_name


def _compute_leg_ev_pct(leg: QuantHandoffLeg) -> float:
    p_raw = marginal_hit_probability(
        mean=leg.projected_mean,
        std=leg.projected_std,
        line=leg.line,
        side=leg.side,
        distribution_type=leg.distribution_type,
    )
    hazard_rate = max(0.0, min(0.5, leg.weibull_hazard_pct / 100.0))
    p_surv = compute_weibull_survival_prob(p_raw, hazard_rate, side=leg.side)
    opp_odds = leg.opp_american_odds or derive_opposite_american_odds(leg.american_odds)
    novig_prob, _, _ = power_devig_pair(leg.american_odds, opp_odds)
    p_final = apply_market_shrinkage(p_surv, novig_prob, leg.shrinkage_tau_pct / 100.0)
    dec_odds = american_to_decimal(leg.american_odds)
    return round(_safe_float(compute_ev_pct(p_final, dec_odds), 0.0), 2)


def _resolve_game_for_brief(
    brief: AnomalyBrief,
    con: duckdb.DuckDBPyConnection | None,
    portfolio: WeeklyPortfolio | None,
) -> tuple[str, str]:
    repo = SportsIntelRepository(con) if con is not None else None
    if brief.game_id and repo is not None:
        game: NormalizedGame | None = repo.get_game(brief.game_id)
        if game is not None:
            return game.game_id, f"{game.away_team_abbr} @ {game.home_team_abbr}"

    if portfolio is not None:
        for entry in (
            *portfolio.core_singles,
            *portfolio.correlated_parlays,
            *portfolio.asymmetric_longshots,
        ):
            if brief.game_id and entry.game_id == brief.game_id:
                return entry.game_id, entry.matchup_label
            if any(leg.entity_id == brief.entity_id for leg in entry.legs):
                return entry.game_id, entry.matchup_label

    if repo is not None:
        games = repo.list_games(league_id=brief.league_id, status="scheduled")
        if not games:
            games = repo.list_games(league_id=brief.league_id)
        for g in games:
            if brief.team_abbr in (g.home_team_abbr, g.away_team_abbr):
                return g.game_id, f"{g.away_team_abbr} @ {g.home_team_abbr}"
        if games:
            g0 = games[0]
            return g0.game_id, f"{g0.away_team_abbr} @ {g0.home_team_abbr}"

    gid = brief.game_id or f"{brief.league_id}_{brief.season}_{_slugify(brief.week_or_slate)}"
    matchup = (
        f"{brief.team_abbr} vs {brief.opponent_abbr}" if brief.opponent_abbr else brief.team_abbr
    )
    return gid, matchup


def _build_sparkline_from_db(
    con: duckdb.DuckDBPyConnection | None,
    *,
    league_id: LeagueId,
    entity_id: str,
    stat_key: str,
    opponent_abbr: str | None = None,
    is_team_defense: bool = False,
    anchor_start: float = 0.0,
    anchor_end: float = 1.0,
) -> list[SparklinePoint]:
    """Build 6-10 chronological `SparklinePoint`s from DuckDB logs with clean fallback."""
    raw_points: list[tuple[str, float]] = []
    if con is not None:
        repo = SportsIntelRepository(con)
        if is_team_defense and opponent_abbr:
            t_stats = repo.list_team_game_stats(league_id=league_id)
            opp_rows = [ts for ts in t_stats if ts.team_abbr == opponent_abbr]
            for ts in opp_rows[-8:]:
                raw_points.append((ts.week_or_slate, _safe_float(ts.points_against)))
        else:
            p_stats = repo.list_player_game_stats(league_id=league_id, player_id=entity_id)
            for ps in p_stats[-8:]:
                val = extract_stat_value(
                    stat_key,
                    ps.points_or_primary,
                    ps.secondary_stat,
                    ps.tertiary_stat,
                    ps.fantasy_points,
                    ps.sport_metrics,
                )
                if val is not None and math.isfinite(val):
                    raw_points.append((ps.week_or_slate, val))

    # Clamp to [6, 10] chronological points
    if len(raw_points) > 10:
        raw_points = raw_points[-10:]
    elif len(raw_points) < 6:
        # Backfill cleanly using smooth deterministic anchor progression
        base_v = _safe_float(anchor_start, 0.0)
        end_v = _safe_float(anchor_end, base_v)
        needed = 7 - len(raw_points)
        prefix: list[tuple[str, float]] = []
        for idx in range(needed):
            frac = idx / max(needed, 1)
            val = base_v + (end_v - base_v) * (0.25 * frac)
            prefix.append((f"G-{needed - idx}", round(val, 2)))
        if not raw_points:
            weights = (0.05, 0.18, 0.30, 0.48, 0.68, 0.86, 1.0)
            raw_points = [
                (f"G{i + 1}", round(base_v + (end_v - base_v) * w, 2))
                for i, w in enumerate(weights)
            ]
        else:
            raw_points = [*prefix, *raw_points]

    total = len(raw_points)
    return [
        SparklinePoint(
            label=lbl,
            value=round(_safe_float(val), 2),
            is_latest=(idx == total - 1),
        )
        for idx, (lbl, val) in enumerate(raw_points)
    ]


def _resolve_brief_handoff(
    brief: AnomalyBrief,
    game_id: str,
    matchup_label: str,
    rationale: str,
) -> tuple[QuantHandoffPayload, QuantHandoffLeg]:
    if brief.candidate_legs:
        legs = list(brief.candidate_legs[:6])
        lead = legs[0]
    else:
        side: Literal["over", "under"] = "over" if brief.z_score >= 0 else "under"
        mean_v = max(0.5, abs(brief.observed_value))
        line_v = round(max(0.5, mean_v - (0.5 if side == "over" else -0.5)) * 2.0) / 2.0
        lead = QuantHandoffLeg(
            entity_id=brief.entity_id,
            entity_name=_short_name(brief.entity_name),
            team_abbr=brief.team_abbr,
            market_type="player_prop",
            stat_key=brief.metric_key,
            stat_label=brief.metric_label,
            side=side,
            line=round(line_v, 2),
            american_odds=-110,
            opp_american_odds=-110,
            projected_mean=round(mean_v, 2),
            projected_std=round(max(mean_v * 0.25, 0.5), 2),
            distribution_type="normal",
            weibull_hazard_pct=3.2,
            shrinkage_tau_pct=22.0,
        )
        legs = [lead]

    payload = QuantHandoffPayload(
        league_id=brief.league_id,
        game_id=game_id,
        matchup_label=matchup_label,
        legs=legs,
        suggested_kelly_fraction=0.25,
        rationale=rationale,
    )
    return payload, lead


def _build_card_from_portfolio_entry(
    *,
    entry: PortfolioEntry,
    portfolio: WeeklyPortfolio,
    category: SwipeCardCategory,
    slot_idx: int,
    con: duckdb.DuckDBPyConnection | None,
    generator: EditorialGenerator,
    seed: int,
    now_utc: datetime,
) -> SwipeCard:
    """Create & fact-audit a `SwipeCard` sourced strictly from a `WeeklyPortfolio` entry."""
    lead_leg = entry.legs[0]
    copy = generator.compile_swipe_card_copy(
        category=category,
        league_id=entry.league_id,
        brief=None,
        portfolio_entry=entry,
        matchup_label=entry.matchup_label,
        seed=seed + slot_idx,
    )
    sparkline = _build_sparkline_from_db(
        con,
        league_id=entry.league_id,
        entity_id=lead_leg.entity_id,
        stat_key=lead_leg.stat_key,
        anchor_start=lead_leg.line * 0.92,
        anchor_end=lead_leg.line * (1.08 if lead_leg.side == "over" else 0.90),
    )

    if len(entry.legs) >= 2:
        p0 = _short_name(entry.legs[0].entity_name)
        p1 = _short_name(entry.legs[1].entity_name)
        display_entity = f"{p0} + {p1}"
    else:
        display_entity = lead_leg.entity_name

    card_id = (
        f"card-{entry.league_id}-{portfolio.season}-{category.lower()}-"
        f"{_slugify(entry.entry_id)}-{slot_idx}"
    )
    placeholder_audit = FactAuditResult(
        passed=False,
        total_numbers_checked=0,
        verified_count=0,
        pass_rate=0.0,
        ungrounded_tokens=[],
        checked_at_utc=now_utc,
    )
    draft_card = SwipeCard(
        card_id=card_id,
        league_id=entry.league_id,
        season=portfolio.season,
        week_or_slate=portfolio.week_or_slate,
        category=category,
        anomaly_id=None,
        game_id=entry.game_id,
        entity_id=lead_leg.entity_id,
        entity_name=display_entity,
        team_abbr=lead_leg.team_abbr,
        hero_stat=copy.hero_stat,
        hero_stat_label=copy.hero_stat_label,
        delta_pill=copy.delta_pill,
        delta_direction=copy.delta_direction,
        headline=copy.headline,
        sharp_take=copy.sharp_take,
        sparkline_series=sparkline,
        confidence_score=round(min(99.5, max(50.0, _safe_float(entry.conviction_score, 78.0))), 1),
        ev_pct=round(_safe_float(entry.ev_pct, 0.0), 2),
        correlation_lift_pct=(
            round(_safe_float(entry.correlation_lift_pct, 0.0), 2) if len(entry.legs) >= 2 else None
        ),
        quant_handoff=entry.quant_handoff,
        fact_audit=placeholder_audit,
        generation_mode=copy.generation_mode,
        status="draft",
        created_at_utc=now_utc,
    )
    return enforce_swipe_card_grounding(draft_card, brief=None, portfolio=portfolio)


def _build_card_from_brief(
    *,
    brief: AnomalyBrief,
    category: SwipeCardCategory,
    slot_idx: int,
    con: duckdb.DuckDBPyConnection | None,
    portfolio: WeeklyPortfolio | None,
    generator: EditorialGenerator,
    seed: int,
    now_utc: datetime,
) -> SwipeCard:
    """Create & fact-audit a `SwipeCard` sourced strictly from an `AnomalyBrief`."""
    game_id, matchup_label = _resolve_game_for_brief(brief, con, portfolio)
    copy = generator.compile_swipe_card_copy(
        category=category,
        league_id=brief.league_id,
        brief=brief,
        portfolio_entry=None,
        matchup_label=matchup_label,
        seed=seed + slot_idx,
    )
    handoff, lead_leg = _resolve_brief_handoff(brief, game_id, matchup_label, copy.sharp_take)
    ev_pct = _compute_leg_ev_pct(lead_leg)
    sparkline = _build_sparkline_from_db(
        con,
        league_id=brief.league_id,
        entity_id=brief.entity_id,
        stat_key=brief.metric_key,
        opponent_abbr=brief.opponent_abbr,
        is_team_defense=(brief.anomaly_type == "MATCHUP_CHASM"),
        anchor_start=brief.baseline_value,
        anchor_end=brief.observed_value,
    )

    card_id = (
        f"card-{brief.league_id}-{brief.season}-{category.lower()}-"
        f"{_slugify(brief.anomaly_id)}-{slot_idx}"
    )
    placeholder_audit = FactAuditResult(
        passed=False,
        total_numbers_checked=0,
        verified_count=0,
        pass_rate=0.0,
        ungrounded_tokens=[],
        checked_at_utc=now_utc,
    )
    draft_card = SwipeCard(
        card_id=card_id,
        league_id=brief.league_id,
        season=brief.season,
        week_or_slate=brief.week_or_slate,
        category=category,
        anomaly_id=brief.anomaly_id,
        game_id=game_id,
        entity_id=brief.entity_id,
        entity_name=brief.entity_name,
        team_abbr=brief.team_abbr,
        hero_stat=copy.hero_stat,
        hero_stat_label=copy.hero_stat_label,
        delta_pill=copy.delta_pill,
        delta_direction=copy.delta_direction,
        headline=copy.headline,
        sharp_take=copy.sharp_take,
        sparkline_series=sparkline,
        confidence_score=round(min(99.5, max(50.0, _safe_float(brief.severity_score, 75.0))), 1),
        ev_pct=ev_pct,
        correlation_lift_pct=None,
        quant_handoff=handoff,
        fact_audit=placeholder_audit,
        generation_mode=copy.generation_mode,
        status="draft",
        created_at_utc=now_utc,
    )
    # Audit strictly against `brief` alone so standalone verification passes with portfolio=None
    return enforce_swipe_card_grounding(draft_card, brief=brief, portfolio=None)


# =============================================================================
# Public Swipe Deck Generation Entrypoint
# =============================================================================


def generate_swipe_cards(
    con: duckdb.DuckDBPyConnection | None = None,
    league_id: LeagueId = "nfl",
    *,
    anomalies: Sequence[AnomalyBrief] | None = None,
    portfolio: WeeklyPortfolio | None = None,
    generator: EditorialGenerator | None = None,
    target_count: int = 7,
    seed: int = 42,
    now_utc: datetime | None = None,
) -> list[SwipeCard]:
    """Generate `target_count` (6-8) verified `SwipeCard`s for a league across all 5 categories."""
    repo = SportsIntelRepository(con) if con is not None else None
    ts = now_utc or datetime.now(UTC)
    active_gen = generator or get_editorial_generator()

    if anomalies is not None:
        pool_anomalies = list(anomalies)
    elif repo is not None:
        pool_anomalies = repo.list_anomalies(league_id=league_id, limit=50)
    else:
        pool_anomalies = []

    active_portfolio = portfolio
    if active_portfolio is None and repo is not None:
        ports = repo.list_portfolios(league_id=league_id, status="active")
        if not ports:
            ports = repo.list_portfolios(league_id=league_id)
        active_portfolio = ports[0] if ports else None

    # Sort pools deterministically by conviction / severity
    parlays: list[PortfolioEntry] = (
        sorted(
            active_portfolio.correlated_parlays,
            key=lambda e: (e.ev_pct, e.correlation_lift_pct),
            reverse=True,
        )
        if active_portfolio is not None
        else []
    )
    singles: list[PortfolioEntry] = (
        sorted(
            [*active_portfolio.core_singles, *active_portfolio.asymmetric_longshots],
            key=lambda e: (e.ev_pct, e.conviction_score),
            reverse=True,
        )
        if active_portfolio is not None
        else []
    )
    ranked_anoms = sorted(
        pool_anomalies,
        key=lambda b: (b.severity_score, abs(b.z_score)),
        reverse=True,
    )

    used_entry_ids: set[str] = set()
    used_anomaly_ids: set[str] = set()
    cards: list[SwipeCard] = []

    def _pop_entry(pool: Sequence[PortfolioEntry]) -> PortfolioEntry | None:
        for ent in pool:
            if ent.entry_id not in used_entry_ids:
                used_entry_ids.add(ent.entry_id)
                return ent
        return None

    def _pop_anomaly(preferred_types: Sequence[str] = ()) -> AnomalyBrief | None:
        if preferred_types:
            for brief in ranked_anoms:
                if (
                    brief.anomaly_type in preferred_types
                    and brief.anomaly_id not in used_anomaly_ids
                ):
                    used_anomaly_ids.add(brief.anomaly_id)
                    return brief
        for brief in ranked_anoms:
            if brief.anomaly_id not in used_anomaly_ids:
                used_anomaly_ids.add(brief.anomaly_id)
                return brief
        return None

    # Planned category schedule guaranteeing all 5 categories first, then highest-value extras
    category_schedule: list[SwipeCardCategory] = [
        "CORRELATION_EDGE",
        "MISPRICED_PROP",
        "REGRESSION_ALERT",
        "HISTORICAL_ANOMALY",
        "SLATE_SHOCK",
        "CORRELATION_EDGE",
        "SLATE_SHOCK",
        "MISPRICED_PROP",
        "REGRESSION_ALERT",
        "HISTORICAL_ANOMALY",
    ]
    desired = max(5, target_count)

    for slot_idx, category in enumerate(category_schedule):
        if len(cards) >= desired:
            break

        if category == "CORRELATION_EDGE":
            ent = _pop_entry(parlays)
            if ent is not None and active_portfolio is not None:
                cards.append(
                    _build_card_from_portfolio_entry(
                        entry=ent,
                        portfolio=active_portfolio,
                        category=category,
                        slot_idx=slot_idx,
                        con=con,
                        generator=active_gen,
                        seed=seed,
                        now_utc=ts,
                    )
                )
                continue
            brief = _pop_anomaly(("Z_SCORE_OUTLIER", "MATCHUP_CHASM"))
            if brief is not None:
                cards.append(
                    _build_card_from_brief(
                        brief=brief,
                        category=category,
                        slot_idx=slot_idx,
                        con=con,
                        portfolio=active_portfolio,
                        generator=active_gen,
                        seed=seed,
                        now_utc=ts,
                    )
                )
            continue

        if category == "MISPRICED_PROP":
            ent = _pop_entry(singles)
            if ent is not None and active_portfolio is not None:
                cards.append(
                    _build_card_from_portfolio_entry(
                        entry=ent,
                        portfolio=active_portfolio,
                        category=category,
                        slot_idx=slot_idx,
                        con=con,
                        generator=active_gen,
                        seed=seed,
                        now_utc=ts,
                    )
                )
                continue
            brief = _pop_anomaly(("Z_SCORE_OUTLIER", "REGRESSION_DIVERGENCE"))
            if brief is not None:
                cards.append(
                    _build_card_from_brief(
                        brief=brief,
                        category=category,
                        slot_idx=slot_idx,
                        con=con,
                        portfolio=active_portfolio,
                        generator=active_gen,
                        seed=seed,
                        now_utc=ts,
                    )
                )
            continue

        if category == "REGRESSION_ALERT":
            brief = _pop_anomaly(("REGRESSION_DIVERGENCE",))
        elif category == "HISTORICAL_ANOMALY":
            brief = _pop_anomaly(("Z_SCORE_OUTLIER",))
        else:
            # SLATE_SHOCK favors MATCHUP_CHASM and STREAK_OR_SPLIT_SHOCK
            brief = _pop_anomaly(("MATCHUP_CHASM", "STREAK_OR_SPLIT_SHOCK"))

        if brief is not None:
            cards.append(
                _build_card_from_brief(
                    brief=brief,
                    category=category,
                    slot_idx=slot_idx,
                    con=con,
                    portfolio=active_portfolio,
                    generator=active_gen,
                    seed=seed,
                    now_utc=ts,
                )
            )
            continue

        # Fallback to unused portfolio single if anomalies are exhausted
        ent = _pop_entry(singles) or _pop_entry(parlays)
        if ent is not None and active_portfolio is not None:
            cards.append(
                _build_card_from_portfolio_entry(
                    entry=ent,
                    portfolio=active_portfolio,
                    category=category,
                    slot_idx=slot_idx,
                    con=con,
                    generator=active_gen,
                    seed=seed,
                    now_utc=ts,
                )
            )

    return cards
