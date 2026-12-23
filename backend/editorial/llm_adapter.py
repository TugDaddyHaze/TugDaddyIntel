"""Pluggable Dual-Mode Narrative Engine for TugDaddyBets v2.0.

Provides the `EditorialGenerator` protocol with two implementations:
- `GeminiEditorialAdapter`: Lazily invokes `google-genai` strictly when `GEMINI_API_KEY`
  is set in the environment (never logs keys) and falls back cleanly on any import,
  quota, network, or schema failure.
- `DeterministicEditorialCompiler`: Zero-key, broadcast-caliber narrative compiler
  (ESPN Analytics / FiveThirtyEight / The Athletic voice) strictly grounded in verified
  facts from `AnomalyBrief` and `WeeklyPortfolio`.
"""

from __future__ import annotations

import hashlib
import json
import logging
import os
import re
from collections.abc import Sequence
from typing import Any, Literal, Protocol

from contracts.models import (
    AnomalyBrief,
    ChartType,
    ContractModel,
    LeagueId,
    PortfolioEntry,
    QuantHandoffLeg,
    SwipeCardCategory,
)

logger = logging.getLogger(__name__)

DEFAULT_GEMINI_MODEL: str = "gemini-2.5-flash"


# =============================================================================
# Internal Draft Schemas & Generator Protocol
# =============================================================================


class StepCopyDraft(ContractModel):
    """Generated prose for a single Scrollytelling narrative chapter."""

    chapter_kicker: str
    heading: str
    body_markdown: str
    pull_quote: str


class ArticleCopyDraft(ContractModel):
    """Complete generated prose payload for a Scrollytelling article."""

    title: str
    dek: str
    hero_thesis: str
    author_persona: str
    steps: list[StepCopyDraft]
    portfolio_thesis_summary: str
    generation_mode: Literal["gemini", "deterministic"]


class SwipeCardCopyDraft(ContractModel):
    """Generated micro-copy payload for a single Swipe Deck card."""

    headline: str
    sharp_take: str
    hero_stat: str
    hero_stat_label: str
    delta_pill: str
    delta_direction: Literal["up", "down", "neutral"]
    generation_mode: Literal["gemini", "deterministic"]


class EditorialGenerator(Protocol):
    """Protocol implemented by both Gemini and Deterministic narrative compilers."""

    def compile_article_copy(
        self,
        brief: AnomalyBrief,
        *,
        step_chart_types: Sequence[ChartType],
        matched_entry: PortfolioEntry | None = None,
        matchup_label: str | None = None,
        seed: int = 42,
    ) -> ArticleCopyDraft:
        """Compile scrollytelling copy grounded strictly in `brief`."""
        ...

    def compile_swipe_card_copy(
        self,
        *,
        category: SwipeCardCategory,
        league_id: LeagueId,
        brief: AnomalyBrief | None = None,
        portfolio_entry: PortfolioEntry | None = None,
        matchup_label: str | None = None,
        seed: int = 42,
    ) -> SwipeCardCopyDraft:
        """Compile concise swipe-card copy grounded strictly in verified facts."""
        ...


# =============================================================================
# Shared Formatting & League Lexicon Helpers
# =============================================================================

_LEAGUE_PERSONAS: dict[LeagueId, tuple[str, ...]] = {
    "nfl": (
        "TugDaddyBets NFL Analytics Desk",
        "Air Yards & Game-Script Telemetry Lab",
    ),
    "nba": (
        "TugDaddyBets NBA Telemetry Desk",
        "Pace, Usage & Shot-Quality Lab",
    ),
    "mlb": (
        "TugDaddyBets MLB Statcast Desk",
        "Batted-Ball & Contact-Quality Lab",
    ),
    "nhl": (
        "TugDaddyBets NHL Micro-Stat Desk",
        "Expected Goals & Crease Telemetry Lab",
    ),
}

_LEAGUE_CONTEXT: dict[LeagueId, dict[str, str]] = {
    "nfl": {
        "sport_noun": "pro football",
        "env_phrase": "snap volume, coverage shells, and game-script tempo",
        "market_phrase": "consensus prop pricing and power de-vigged fair odds",
        "corr_phrase": "passing-game stacks, opposing chase scripts, and volume concentration",
        "execution_phrase": (
            "survival-adjusted marginal distributions and empirical market shrinkage"
        ),
    },
    "nba": {
        "sport_noun": "pro basketball",
        "env_phrase": "possession pace, usage concentration, and rotation minutes",
        "market_phrase": "sportsbook player-prop boards and no-vig implied probabilities",
        "corr_phrase": "assist-to-scoring synergy, pace spillovers, and lineup usage splits",
        "execution_phrase": "minutes-stability hazard modeling and market-anchored shrinkage",
    },
    "mlb": {
        "sport_noun": "baseball",
        "env_phrase": "contact quality, plate-discipline leverage, and ballpark environment",
        "market_phrase": "posted batter-pitcher markets and de-vigged fair pricing",
        "corr_phrase": "lineup-order run creation, pitcher whiff profiles, and park-factor lift",
        "execution_phrase": "plate-appearance variance and empirical Bayes mean calibration",
    },
    "nhl": {
        "sport_noun": "hockey",
        "env_phrase": "territorial shot share, high-danger volume, and power-play deployment",
        "market_phrase": "posted skater and goaltender props against power de-vigged lines",
        "corr_phrase": "top-line shot cascades, power-play unit stacking, and crease workload",
        "execution_phrase": "low-event Poisson/normal tail calibration and disciplined shrinkage",
    },
}


def _stable_index(key: str, seed: int, count: int) -> int:
    """Deterministic index selector independent of Python hash randomization."""
    digest = hashlib.blake2b(f"{seed}:{key}".encode(), digest_size=8).digest()
    return int.from_bytes(digest, "big") % max(count, 1)


def _metric_unit(brief: AnomalyBrief) -> str:
    """Resolve the display unit from `brief.verified_facts` if available."""
    for fact in brief.verified_facts:
        if fact.key == "observed_value" and fact.unit:
            return fact.unit
    return ""


def _fmt_value(value: float, unit: str = "") -> str:
    """Format a verified float cleanly with unit."""
    num = f"{value:.2f}" if abs(value) < 10.0 else f"{value:.1f}"
    if not unit:
        return num
    if unit == "%":
        return f"{num}%"
    return f"{num} {unit}"


def _fmt_signed(value: float, unit: str = "") -> str:
    """Format a verified signed float cleanly with unit."""
    num = f"{value:+.2f}" if abs(value) < 10.0 else f"{value:+.1f}"
    if not unit:
        return num
    if unit == "%":
        return f"{num}%"
    return f"{num} {unit}"


def _safe_delta_display(brief: AnomalyBrief, unit: str) -> tuple[str, bool]:
    """Return a clean delta label (preferring pct when baseline is non-trivial)."""
    delta_abs = brief.observed_value - brief.baseline_value
    if abs(brief.baseline_value) >= 0.5:
        delta_pct = (delta_abs / abs(brief.baseline_value)) * 100.0
        if abs(delta_pct) <= 300.0:
            return f"{delta_pct:+.1f}%", True
    return _fmt_signed(delta_abs, unit), False


def _clamp_headline(text: str, max_words: int = 12) -> str:
    """Ensure swipe-card headline strictly respects the <= 12-word contract rule."""
    cleaned = re.sub(r"\s+", " ", text.strip())
    words = cleaned.split(" ")
    if len(words) <= max_words:
        return cleaned
    return " ".join(words[:max_words]).rstrip(",;:-")


def _primary_leg(brief: AnomalyBrief) -> QuantHandoffLeg | None:
    """Return the lead candidate leg from `brief`, if present."""
    return brief.candidate_legs[0] if brief.candidate_legs else None


def _short_entity_name(entity_name: str) -> str:
    """Strip parenthetical suffix from matchup entity labels for crisp headlines."""
    if "(" in entity_name and entity_name.endswith(")"):
        inner = entity_name.split("(", 1)[1].rstrip(")").strip()
        if inner:
            return inner
    return entity_name


def _ensure_two_sentences(text: str) -> str:
    """Normalize swipe-card sharp_take to at most two concise sentences."""
    cleaned = re.sub(r"\s+", " ", text.strip())
    # Split on sentence-ending punctuation followed by whitespace and capital letter
    parts = re.split(r"(?<=[.!?])\s+(?=[A-Z0-9+-])", cleaned)
    if len(parts) <= 2:
        return cleaned
    return " ".join(parts[:2])


# =============================================================================
# Deterministic Broadcast-Caliber Editorial Compiler
# =============================================================================


class DeterministicEditorialCompiler:
    """Zero-key, data-dense narrative compiler strictly grounded in verified telemetry."""

    def compile_article_copy(
        self,
        brief: AnomalyBrief,
        *,
        step_chart_types: Sequence[ChartType],
        matched_entry: PortfolioEntry | None = None,
        matchup_label: str | None = None,
        seed: int = 42,
    ) -> ArticleCopyDraft:
        """Synthesize a multi-chapter scrollytelling story strictly from `brief` facts."""
        _ = matched_entry  # Prose stays 100% self-grounded in `brief` even if portfolio=None
        league_id = brief.league_id
        ctx = _LEAGUE_CONTEXT[league_id]
        personas = _LEAGUE_PERSONAS[league_id]
        persona = personas[_stable_index(brief.anomaly_id, seed, len(personas))]
        variant = _stable_index(f"{brief.anomaly_id}:variant", seed, 3)

        unit = _metric_unit(brief)
        obs_str = _fmt_value(brief.observed_value, unit)
        base_str = _fmt_value(brief.baseline_value, unit)
        delta_abs = brief.observed_value - brief.baseline_value
        delta_abs_str = _fmt_signed(delta_abs, unit)
        delta_lbl, is_pct_delta = _safe_delta_display(brief, unit)
        z_str = f"{brief.z_score:+.2f}\u03c3"
        z_abs_str = f"{abs(brief.z_score):.2f}"
        pct_str = f"{brief.percentile:.1f}th"
        sev_str = f"{brief.severity_score:.1f}"
        leg = _primary_leg(brief)
        fallback_matchup = (
            f"{brief.team_abbr} vs {brief.opponent_abbr}"
            if brief.opponent_abbr
            else brief.team_abbr
        )
        matchup_txt = matchup_label or fallback_matchup
        direction_adj = "surge" if brief.z_score >= 0 else "slide"
        direction_verb = "outpacing" if brief.z_score >= 0 else "trailing"
        direction_side = "above" if brief.z_score >= 0 else "below"

        title, dek, hero_thesis = self._build_header_copy(
            brief=brief,
            variant=variant,
            obs_str=obs_str,
            base_str=base_str,
            delta_lbl=delta_lbl,
            delta_abs_str=delta_abs_str,
            z_str=z_str,
            pct_str=pct_str,
            matchup_txt=matchup_txt,
            unit=unit,
            leg=leg,
        )

        steps: list[StepCopyDraft] = []
        for idx, chart_type in enumerate(step_chart_types):
            steps.append(
                self._build_step_copy(
                    brief=brief,
                    chart_type=chart_type,
                    step_index=idx,
                    ctx=ctx,
                    obs_str=obs_str,
                    base_str=base_str,
                    delta_lbl=delta_lbl,
                    delta_abs_str=delta_abs_str,
                    is_pct_delta=is_pct_delta,
                    z_str=z_str,
                    z_abs_str=z_abs_str,
                    pct_str=pct_str,
                    sev_str=sev_str,
                    direction_adj=direction_adj,
                    direction_verb=direction_verb,
                    direction_side=direction_side,
                    matchup_txt=matchup_txt,
                    unit=unit,
                    leg=leg,
                )
            )

        if leg is not None:
            portfolio_thesis = (
                f"Target {leg.entity_name} {leg.side.upper()} {leg.line:.1f} {leg.stat_label} "
                f"at {leg.american_odds:+d} in {matchup_txt}: model mean sits at "
                f"{leg.projected_mean:.1f} (sigma {leg.projected_std:.1f}) after "
                f"{leg.weibull_hazard_pct:.1f}% survival hazard and "
                f"{leg.shrinkage_tau_pct:.1f}% market shrinkage, backed by a {z_str} "
                f"telemetry signal across {brief.sample_size} games."
            )
        else:
            portfolio_thesis = (
                f"Monitor {brief.entity_name} ({brief.team_abbr}) in {matchup_txt} as "
                f"{brief.metric_label} sits at {obs_str} versus the {base_str} baseline "
                f"({z_str}, {pct_str} percentile)."
            )

        return ArticleCopyDraft(
            title=title,
            dek=dek,
            hero_thesis=hero_thesis,
            author_persona=persona,
            steps=steps,
            portfolio_thesis_summary=portfolio_thesis,
            generation_mode="deterministic",
        )

    def _build_header_copy(
        self,
        *,
        brief: AnomalyBrief,
        variant: int,
        obs_str: str,
        base_str: str,
        delta_lbl: str,
        delta_abs_str: str,
        z_str: str,
        pct_str: str,
        matchup_txt: str,
        unit: str,
        leg: QuantHandoffLeg | None,
    ) -> tuple[str, str, str]:
        """Construct varied, publication-grade title, dek, and hero thesis."""
        name = brief.entity_name
        metric = brief.metric_label
        slate = brief.week_or_slate
        league_upper = brief.league_id.upper()

        if brief.anomaly_type == "REGRESSION_DIVERGENCE" and brief.expected_value is not None:
            exp_str = _fmt_value(brief.expected_value, unit)
            gap = brief.observed_value - brief.expected_value
            gap_str = _fmt_signed(gap, unit)
            stance = "Buy-Low Rebound" if brief.z_score < 0 else "Regression Fade"
            titles = (
                f"Why {name} Signals a {z_str} {stance} in {league_upper} {slate}",
                f"Inside {name}'s {gap_str} Regression Gap Ahead of {matchup_txt}",
                f"The {obs_str} vs {exp_str} Mirage: Decoding {name}'s {slate} Pricing",
            )
            dek = (
                f"{name} ({brief.team_abbr}) sits at {obs_str} in {metric} against an expected "
                f"model mark of {exp_str} over {brief.sample_size} games ({z_str}), creating a "
                f"mispriced {slate} inflection point."
            )
            hero_thesis = (
                f"Underlying volume and actual box results have split by {gap_str} for {name}. "
                f"When actual production diverges {abs(brief.z_score):.2f} standard deviations "
                f"from expected output across {brief.sample_size} games, sportsbook lines tend "
                f"to anchor on noisy recent totals while the true distribution reverts."
            )
            return titles[variant], dek, hero_thesis

        if brief.anomaly_type == "MATCHUP_CHASM":
            short_star = _short_entity_name(name)
            env_tag = "Defensive Funnel" if brief.z_score > 0 else "Suppression Wall"
            opp_lbl = brief.opponent_abbr or "Defense"
            titles = (
                f"The {obs_str} {env_tag}: Why {matchup_txt} Tilts {league_upper} {slate}",
                f"Matchup Chasm in {matchup_txt}: {opp_lbl} Allows {obs_str}",
                f"How a {z_str} Defensive Outlier Reprices {short_star} in {slate}",
            )
            dek = (
                f"Opposing scoring allowance in {matchup_txt} has stretched to {obs_str} versus "
                f"the {base_str} league baseline ({z_str}, {pct_str} percentile across "
                f"{brief.sample_size} games), reshaping {short_star}'s upside."
            )
            hero_thesis = (
                f"Matchup extremes move scoring distributions faster than static consensus lines "
                f"adjust. With {brief.opponent_abbr or 'the opposing defense'} surrendering "
                f"{obs_str} against a {base_str} baseline ({delta_abs_str}), the {slate} market "
                f"presents a measurable pricing gap."
            )
            return titles[variant], dek, hero_thesis

        if brief.anomaly_type == "STREAK_OR_SPLIT_SHOCK":
            regime = "Acceleration" if brief.z_score >= 0 else "Cooling Trend"
            titles = (
                f"{name}'s {delta_lbl} {regime} Is Rewriting {league_upper} {slate} Lines",
                f"Signal or Noise? Unpacking {name}'s {obs_str} Run ({z_str})",
                f"Inside {name}'s {z_str} {metric} Split Heading Into {matchup_txt}",
            )
            dek = (
                f"Across the {brief.window_label} sample ({brief.sample_size} games), {name} "
                f"has posted {obs_str} in {metric} compared with a {base_str} baseline "
                f"({delta_abs_str}, {pct_str} percentile)."
            )
            hero_thesis = (
                f"Short-window surges frequently fool naive markets, yet {name}'s {obs_str} "
                f"output sits {abs(brief.z_score):.2f} standard deviations away from the "
                f"{base_str} prior mark. Separating structural role expansion from variance "
                f"exposes where the {slate} prop board lags."
            )
            return titles[variant], dek, hero_thesis

        # Default: Z_SCORE_OUTLIER
        tail_word = "Breakout" if brief.z_score >= 0 else "Tail Slide"
        leg_bit = (
            f" with {leg.stat_label} lined at {leg.line:.1f} ({leg.american_odds:+d})"
            if leg is not None
            else ""
        )
        titles = (
            f"How {name} Carved a {z_str} {metric} {tail_word} in {league_upper} {slate}",
            f"The {pct_str}-Percentile Outlier: Inside {name}'s {obs_str} {metric} Surge",
            f"Why {name}'s {obs_str} Pace Forces a {slate} Market Repricing",
        )
        dek = (
            f"{name} ({brief.team_abbr}) is posting {obs_str} in {metric} versus a {base_str} "
            f"benchmark ({z_str}, {pct_str} percentile){leg_bit}."
        )
        hero_thesis = (
            f"An outlier reading of {z_str} places {name} at the {pct_str} percentile of the "
            f"{brief.season} {league_upper} distribution ({obs_str} vs {base_str} baseline across "
            f"{brief.sample_size} games). Quantifying how much of that {delta_lbl} gap sticks "
            f"turns a box-score headline into an actionable {matchup_txt} position."
        )
        return titles[variant], dek, hero_thesis

    def _build_step_copy(
        self,
        *,
        brief: AnomalyBrief,
        chart_type: ChartType,
        step_index: int,
        ctx: dict[str, str],
        obs_str: str,
        base_str: str,
        delta_lbl: str,
        delta_abs_str: str,
        is_pct_delta: bool,
        z_str: str,
        z_abs_str: str,
        pct_str: str,
        sev_str: str,
        direction_adj: str,
        direction_verb: str,
        direction_side: str,
        matchup_txt: str,
        unit: str,
        leg: QuantHandoffLeg | None,
    ) -> StepCopyDraft:
        """Build one data-dense narrative step tightly paired with its `ChartType`."""
        name = brief.entity_name
        metric = brief.metric_label
        delta_phrase = f"{delta_lbl} ({delta_abs_str})" if is_pct_delta else delta_abs_str

        if chart_type == "scatter_quadrant":
            exp_clause = ""
            if brief.expected_value is not None:
                exp_str = _fmt_value(brief.expected_value, unit)
                gap_str = _fmt_signed(brief.observed_value - brief.expected_value, unit)
                exp_clause = (
                    f" Against the fitted expected model mark of **{exp_str}**, "
                    f"the residual stands at **{gap_str}**."
                )
            body = (
                f"Plotting the active {brief.league_id.upper()} cohort isolates **{name}** "
                f"({brief.team_abbr}) immediately from the central cluster. Over the "
                f"{brief.window_label} window ({brief.sample_size} games), {metric} reached "
                f"**{obs_str}** against a peer benchmark of **{base_str}** — a **{z_str}** "
                f"separation that lands at the **{pct_str} percentile**.{exp_clause} "
                f"In {ctx['sport_noun']}, sustaining a gap of **{delta_phrase}** typically "
                f"reflects shifts in {ctx['env_phrase']} rather than single-game noise."
            )
            return StepCopyDraft(
                chapter_kicker="PEER ISOLATION",
                heading=f"Isolating the {z_str} {metric} Outlier",
                body_markdown=body,
                pull_quote=(
                    f"{name}'s {obs_str} mark sits {z_abs_str} standard deviations "
                    f"{direction_side} the {base_str} baseline."
                ),
            )

        if chart_type == "rolling_trend":
            body = (
                f"Zooming into the chronological trajectory clarifies whether this "
                f"{direction_adj} is an abrupt spike or a sustained regime shift. Across the "
                f"tracked **{brief.sample_size}-game** sample, {name} has consistently held "
                f"{direction_side} the **{base_str}** baseline, driving an anomaly severity "
                f"index of **{sev_str}**. Markets often react slowly when {ctx['env_phrase']} "
                f"shift gradually over consecutive slates, leaving {brief.week_or_slate} "
                f"baselines anchored to stale early-{brief.season} priors."
            )
            return StepCopyDraft(
                chapter_kicker="TRAJECTORY CHECK",
                heading=f"Tracking the {brief.window_label} Arc",
                body_markdown=body,
                pull_quote=(
                    f"Sustained separation of {delta_abs_str} across {brief.sample_size} games "
                    f"elevates the signal to severity index {sev_str}."
                ),
            )

        if chart_type == "distribution_ridge":
            if leg is not None:
                body = (
                    f"Raw averages hide tail risk, so we project the full outcome density "
                    f"against {ctx['market_phrase']}. Our calibrated projection centers "
                    f"**{leg.entity_name}** at **{leg.projected_mean:.1f} {leg.stat_label}** "
                    f"with dispersion sigma **{leg.projected_std:.1f}**, juxtaposed directly "
                    f"against the posted **{leg.line:.1f}** threshold ({leg.american_odds:+d}). "
                    f"Applying **{leg.weibull_hazard_pct:.1f}%** Weibull in-game survival hazard "
                    f"and **{leg.shrinkage_tau_pct:.1f}%** empirical market shrinkage prevents "
                    f"over-betting volatile tails while preserving true distributional edge."
                )
                quote = (
                    f"Calibrated mean {leg.projected_mean:.1f} vs posted {leg.line:.1f} "
                    f"({leg.american_odds:+d}) after {leg.shrinkage_tau_pct:.1f}% shrinkage."
                )
            else:
                body = (
                    f"Comparing the shifted outcome curve against the baseline density reveals "
                    f"where probability mass has migrated. With observed output at **{obs_str}** "
                    f"{direction_verb} the **{base_str}** benchmark by **{delta_abs_str}**, "
                    f"the entire distribution shifts into the **{pct_str} percentile** tail, "
                    f"recalibrating fair-value expectations for {matchup_txt}."
                )
                quote = (
                    f"Outcome mass shifts by {delta_abs_str}, placing {name} in the "
                    f"{pct_str} percentile."
                )
            return StepCopyDraft(
                chapter_kicker="DISTRIBUTION PROFILE",
                heading="Shifting the Outcome Density Against Market Lines",
                body_markdown=body,
                pull_quote=quote,
            )

        if chart_type == "correlation_heatmap":
            body = (
                f"Individual anomalies rarely unfold in isolation inside **{matchup_txt}**. "
                f"Mapping the positive semi-definite game correlation matrix surfaces how "
                f"{ctx['corr_phrase']} co-move with {name}'s **{obs_str}** profile. "
                f"When a **{z_str}** outlier aligns with positive teammate or opposing "
                f"game-script covariance, Gaussian Copula joint probabilities diverge "
                f"meaningfully from naive independent parlay pricing."
            )
            return StepCopyDraft(
                chapter_kicker="COVARIANCE STRUCTURE",
                heading=f"How {matchup_txt} Game-Script Correlations Amplify Edge",
                body_markdown=body,
                pull_quote=(
                    f"Pairing a {z_str} telemetry outlier with game-script covariance unlocks "
                    f"structural pricing inefficiencies."
                ),
            )

        # split_bar (Step 4 / Execution Synthesis)
        if leg is not None:
            body = (
                f"Stacking the benchmark bars side by side distills the **{brief.week_or_slate}** "
                f"decision down to disciplined execution. Observed **{metric}** sits at "
                f"**{obs_str}** versus the **{base_str}** baseline ({z_str}), translating into "
                f"a live Quant Lab handoff on **{leg.entity_name} {leg.side.upper()} "
                f"{leg.line:.1f} {leg.stat_label}** at **{leg.american_odds:+d}**. Respecting "
                f"{ctx['execution_phrase']} keeps sizing anchored to real edge rather than "
                f"narrative hype."
            )
            quote = (
                f"Actionable angle: {leg.entity_name} {leg.side.upper()} {leg.line:.1f} "
                f"({leg.american_odds:+d}) backed by a {z_str} signal."
            )
        else:
            body = (
                f"Placing observed production (**{obs_str}**) directly beside the baseline "
                f"(**{base_str}**) closes the analytical loop for **{matchup_txt}**. "
                f"With a **{z_str}** z-score and **{sev_str}** severity rating across "
                f"**{brief.sample_size}** games, this {brief.league_id.upper()} signal earns "
                f"priority tracking through lock."
            )
            quote = (
                f"{obs_str} observed vs {base_str} baseline ({z_str}) across "
                f"{brief.sample_size} games."
            )
        return StepCopyDraft(
            chapter_kicker="EXECUTION SYNTHESIS" if step_index >= 3 else "BENCHMARK GAP",
            heading=f"Translating the {delta_abs_str} Gap Into {brief.week_or_slate} Action",
            body_markdown=body,
            pull_quote=quote,
        )

    def compile_swipe_card_copy(
        self,
        *,
        category: SwipeCardCategory,
        league_id: LeagueId,
        brief: AnomalyBrief | None = None,
        portfolio_entry: PortfolioEntry | None = None,
        matchup_label: str | None = None,
        seed: int = 42,
    ) -> SwipeCardCopyDraft:
        """Synthesize concise, 100% grounded Swipe Card copy."""
        if portfolio_entry is not None and brief is None:
            return self._compile_portfolio_card(
                category=category,
                league_id=league_id,
                entry=portfolio_entry,
                seed=seed,
            )
        if brief is not None:
            return self._compile_anomaly_card(
                category=category,
                brief=brief,
                matchup_label=matchup_label,
                seed=seed,
            )
        msg = "compile_swipe_card_copy requires at least one of `brief` or `portfolio_entry`"
        raise ValueError(msg)

    def _compile_portfolio_card(
        self,
        *,
        category: SwipeCardCategory,
        league_id: LeagueId,
        entry: PortfolioEntry,
        seed: int,
    ) -> SwipeCardCopyDraft:
        """Compile a SwipeCard strictly grounded in a `WeeklyPortfolio` entry."""
        lead_leg = entry.legs[0]
        variant = _stable_index(f"{entry.entry_id}:{category}", seed, 2)
        corr_prob_pct = entry.correlated_prob * 100.0
        book_prob_pct = entry.book_implied_prob * 100.0
        ind_prob_pct = entry.independent_prob * 100.0

        if category == "CORRELATION_EDGE":
            leg_count = len(entry.legs)
            lift_str = f"{entry.correlation_lift_pct:+.1f}%"
            headlines = (
                f"{entry.matchup_label} {leg_count}-Leg Stack Prints {lift_str} Copula Lift",
                f"Correlated {league_id.upper()} Stack: {entry.ev_pct:+.1f}% EV "
                f"at {entry.entry_american_odds:+d}",
            )
            sharp_take = (
                f"Gaussian Copula joint probability climbs from {ind_prob_pct:.1f}% independent "
                f"to {corr_prob_pct:.1f}% correlated ({lift_str} lift) "
                f"in {entry.matchup_label}. Priced at {entry.entry_american_odds:+d}, the "
                f"{leg_count}-leg stack yields {entry.ev_pct:+.1f}% EV at "
                f"{entry.recommended_stake_pct:.2f}% Kelly sizing."
            )
            return SwipeCardCopyDraft(
                headline=_clamp_headline(headlines[variant]),
                sharp_take=_ensure_two_sentences(sharp_take),
                hero_stat=lift_str,
                hero_stat_label="Copula Lift",
                delta_pill=f"{entry.ev_pct:+.1f}% EV",
                delta_direction="up" if entry.correlation_lift_pct >= 0 else "down",
                generation_mode="deterministic",
            )

        # MISPRICED_PROP (portfolio core single or longshot)
        side_word = lead_leg.side.upper()
        model_pct = lead_leg.model_prob * 100.0
        novig_pct = lead_leg.power_devig_prob * 100.0
        name = lead_leg.entity_name
        headlines = (
            f"{name} {side_word} {lead_leg.line:.1f} Flashing {entry.ev_pct:+.1f}% Edge",
            f"Mispriced {league_id.upper()} Prop: {name} at {lead_leg.odds_american:+d}",
        )
        sharp_take = (
            f"Calibrated survival-shrunk probability sits at {model_pct:.1f}% versus "
            f"{novig_pct:.1f}% power de-vigged consensus ({book_prob_pct:.1f}% raw book) "
            f"for {name} {side_word} {lead_leg.line:.1f} {lead_leg.stat_label}. "
            f"At {lead_leg.odds_american:+d}, this grades at {entry.ev_pct:+.1f}% EV with "
            f"{entry.recommended_stake_pct:.2f}% Kelly allocation."
        )
        return SwipeCardCopyDraft(
            headline=_clamp_headline(headlines[variant]),
            sharp_take=_ensure_two_sentences(sharp_take),
            hero_stat=f"{entry.ev_pct:+.1f}%",
            hero_stat_label=f"{lead_leg.stat_label} EV",
            delta_pill=f"{lead_leg.odds_american:+d} · {lead_leg.line:.1f}",
            delta_direction="up" if entry.ev_pct >= 0 else "down",
            generation_mode="deterministic",
        )

    def _compile_anomaly_card(
        self,
        *,
        category: SwipeCardCategory,
        brief: AnomalyBrief,
        matchup_label: str | None,
        seed: int,
    ) -> SwipeCardCopyDraft:
        """Compile a SwipeCard strictly grounded in an `AnomalyBrief`."""
        unit = _metric_unit(brief)
        obs_str = _fmt_value(brief.observed_value, unit)
        base_str = _fmt_value(brief.baseline_value, unit)
        delta_lbl, _ = _safe_delta_display(brief, unit)
        z_str = f"{brief.z_score:+.2f}\u03c3"
        pct_str = f"{brief.percentile:.1f}th"
        leg = _primary_leg(brief)
        short_name = _short_entity_name(brief.entity_name)
        variant = _stable_index(f"{brief.anomaly_id}:{category}", seed, 2)
        fallback_matchup = (
            f"{brief.team_abbr} vs {brief.opponent_abbr}"
            if brief.opponent_abbr
            else brief.team_abbr
        )
        matchup = matchup_label or fallback_matchup

        if category == "REGRESSION_ALERT":
            exp_val = (
                brief.expected_value if brief.expected_value is not None else brief.baseline_value
            )
            exp_str = _fmt_value(exp_val, unit)
            is_buy_low = brief.z_score < 0
            tag = "Buy-Low Rebound" if is_buy_low else "Fade Alert"
            headlines = (
                f"{short_name} {tag}: {obs_str} vs {exp_str} Expected",
                f"Regression Gap: {short_name} Tracks {z_str} Off Expected",
            )
            leg_sentence = (
                f"Model targets {leg.side.upper()} {leg.line:.1f} {leg.stat_label} "
                f"({leg.american_odds:+d}) with projected mean {leg.projected_mean:.1f}."
                if leg is not None
                else (
                    f"Severity stands at {brief.severity_score:.1f} "
                    f"across {brief.sample_size} games."
                )
            )
            sharp_take = (
                f"{short_name} posted {obs_str} in {brief.metric_label} against {exp_str} "
                f"expected over {brief.sample_size} games ({z_str}). {leg_sentence}"
            )
            return SwipeCardCopyDraft(
                headline=_clamp_headline(headlines[variant]),
                sharp_take=_ensure_two_sentences(sharp_take),
                hero_stat=obs_str,
                hero_stat_label=brief.metric_label,
                delta_pill=f"{z_str} vs {exp_str}",
                delta_direction="up" if is_buy_low else "down",
                generation_mode="deterministic",
            )

        if category == "HISTORICAL_ANOMALY":
            headlines = (
                f"{short_name} Hits {pct_str}-Percentile {brief.metric_label} Outlier",
                f"{z_str} {brief.league_id.upper()} Outlier: {short_name} at {obs_str}",
            )
            leg_sentence = (
                f"Line holds at {leg.side.upper()} {leg.line:.1f} ({leg.american_odds:+d}) "
                f"versus {leg.projected_mean:.1f} projected mean."
                if leg is not None
                else f"Tracked over {brief.sample_size} games ({brief.window_label})."
            )
            sharp_take = (
                f"{short_name} ({brief.team_abbr}) sits at {obs_str} versus the {base_str} "
                f"baseline ({z_str}, {pct_str} percentile). {leg_sentence}"
            )
            return SwipeCardCopyDraft(
                headline=_clamp_headline(headlines[variant]),
                sharp_take=_ensure_two_sentences(sharp_take),
                hero_stat=obs_str,
                hero_stat_label=brief.metric_label,
                delta_pill=f"{z_str} · {pct_str}",
                delta_direction="up" if brief.z_score >= 0 else "down",
                generation_mode="deterministic",
            )

        if category == "SLATE_SHOCK":
            if brief.anomaly_type == "MATCHUP_CHASM":
                opp_lbl = brief.opponent_abbr or "Defense"
                headlines = (
                    f"Matchup Chasm: {matchup} Allows {obs_str} ({z_str})",
                    f"{opp_lbl} Funnel Exposes {short_name} in {brief.week_or_slate}",
                )
            else:
                headlines = (
                    f"{short_name} {delta_lbl} {brief.metric_label} Shock Into {matchup}",
                    f"Slate Shock: {short_name} Running {z_str} Over Baseline",
                )
            leg_sentence = (
                f"Actionable prop sits at {leg.side.upper()} {leg.line:.1f} {leg.stat_label} "
                f"({leg.american_odds:+d}, mean {leg.projected_mean:.1f})."
                if leg is not None
                else f"Signal grades at {brief.severity_score:.1f} severity in {matchup}."
            )
            sharp_take = (
                f"Across {brief.sample_size} games ({brief.window_label}), {brief.metric_label} "
                f"shifted to {obs_str} against a {base_str} baseline ({z_str}). {leg_sentence}"
            )
            return SwipeCardCopyDraft(
                headline=_clamp_headline(headlines[variant]),
                sharp_take=_ensure_two_sentences(sharp_take),
                hero_stat=obs_str,
                hero_stat_label=brief.metric_label,
                delta_pill=f"{delta_lbl} ({z_str})",
                delta_direction="up" if brief.z_score >= 0 else "down",
                generation_mode="deterministic",
            )

        # MISPRICED_PROP or CORRELATION_EDGE fallback anchored on AnomalyBrief
        if leg is not None:
            side_word = leg.side.upper()
            lg_upper = brief.league_id.upper()
            headlines = (
                f"{leg.entity_name} {side_word} {leg.line:.1f} Priced Behind {obs_str} Pace",
                f"{lg_upper} Line Gap: {leg.entity_name} {side_word} {leg.line:.1f} "
                f"({leg.american_odds:+d})",
            )
            sharp_take = (
                f"{leg.entity_name} projects to {leg.projected_mean:.1f} {leg.stat_label} "
                f"against the posted {leg.line:.1f} line ({leg.american_odds:+d}) in {matchup}. "
                f"Recent {brief.metric_label} sits at {obs_str} vs {base_str} baseline ({z_str})."
            )
            return SwipeCardCopyDraft(
                headline=_clamp_headline(headlines[variant]),
                sharp_take=_ensure_two_sentences(sharp_take),
                hero_stat=f"{side_word} {leg.line:.1f}",
                hero_stat_label=leg.stat_label,
                delta_pill=f"{leg.american_odds:+d} · {z_str}",
                delta_direction="up" if leg.side == "over" else "down",
                generation_mode="deterministic",
            )

        headlines = (
            f"{short_name} {brief.metric_label} Runs {z_str} Ahead of Baseline",
            f"{brief.league_id.upper()} Alert: {short_name} Posts {obs_str} ({pct_str})",
        )
        sharp_take = (
            f"{short_name} tracks at {obs_str} versus a {base_str} benchmark across "
            f"{brief.sample_size} games ({z_str}). Severity grades at {brief.severity_score:.1f} "
            f"entering {matchup}."
        )
        return SwipeCardCopyDraft(
            headline=_clamp_headline(headlines[variant]),
            sharp_take=_ensure_two_sentences(sharp_take),
            hero_stat=obs_str,
            hero_stat_label=brief.metric_label,
            delta_pill=z_str,
            delta_direction="up" if brief.z_score >= 0 else "down",
            generation_mode="deterministic",
        )


# =============================================================================
# Optional Google GenAI (Gemini) Adapter with Graceful Fallback
# =============================================================================


class GeminiEditorialAdapter:
    """Google Gemini (`google-genai`) editorial adapter with strict fact-lock fallback.

    Only contacts Gemini when `GEMINI_API_KEY` is non-empty and `google-genai` is
    installed. Never logs API credentials. Any import, API, quota, JSON parsing,
    or schema error automatically falls back to `DeterministicEditorialCompiler`.
    """

    def __init__(
        self,
        *,
        api_key: str | None = None,
        model_name: str = DEFAULT_GEMINI_MODEL,
        fallback: DeterministicEditorialCompiler | None = None,
    ) -> None:
        resolved = api_key if api_key is not None else os.environ.get("GEMINI_API_KEY", "")
        self._api_key = resolved.strip()
        self._model_name = model_name
        self._fallback = fallback or DeterministicEditorialCompiler()

    def __repr__(self) -> str:
        """Never expose API credentials in repr output."""
        configured = bool(self._api_key)
        return f"GeminiEditorialAdapter(model_name={self._model_name!r}, configured={configured})"

    @property
    def is_configured(self) -> bool:
        """Return True if a non-empty Gemini API key is available."""
        return bool(self._api_key)

    def _invoke_gemini_json(self, prompt: str) -> dict[str, Any] | None:
        """Invoke `google-genai` expecting strict JSON; return None on any failure."""
        if not self._api_key:
            return None
        try:
            from google import genai
            from google.genai import types
        except Exception:
            logger.debug("google-genai unavailable; falling back to deterministic compiler.")
            return None

        try:
            client = genai.Client(api_key=self._api_key)
            response = client.models.generate_content(
                model=self._model_name,
                contents=prompt,
                config=types.GenerateContentConfig(
                    response_mime_type="application/json",
                    temperature=0.35,
                ),
            )
            raw_text = getattr(response, "text", None)
            if not isinstance(raw_text, str) or not raw_text.strip():
                return None
            parsed = json.loads(raw_text)
            if isinstance(parsed, dict):
                return parsed
            return None
        except Exception as exc:
            logger.warning(
                "Gemini editorial generation failed (%s); falling back to deterministic compiler.",
                type(exc).__name__,
            )
            return None

    def compile_article_copy(
        self,
        brief: AnomalyBrief,
        *,
        step_chart_types: Sequence[ChartType],
        matched_entry: PortfolioEntry | None = None,
        matchup_label: str | None = None,
        seed: int = 42,
    ) -> ArticleCopyDraft:
        """Generate structured scrollytelling copy via Gemini, or fall back cleanly."""
        if not self._api_key:
            return self._fallback.compile_article_copy(
                brief,
                step_chart_types=step_chart_types,
                matched_entry=matched_entry,
                matchup_label=matchup_label,
                seed=seed,
            )

        fact_payload = {
            "league_id": brief.league_id,
            "season": brief.season,
            "week_or_slate": brief.week_or_slate,
            "anomaly_type": brief.anomaly_type,
            "entity_name": brief.entity_name,
            "team_abbr": brief.team_abbr,
            "opponent_abbr": brief.opponent_abbr,
            "matchup_label": matchup_label,
            "metric_label": brief.metric_label,
            "window_label": brief.window_label,
            "verified_facts": [f.model_dump(mode="json") for f in brief.verified_facts],
            "candidate_legs": [leg.model_dump(mode="json") for leg in brief.candidate_legs],
            "step_chart_types": list(step_chart_types),
        }
        prompt = (
            "You are a senior quantitative sports journalist for TugDaddyBets. "
            "Write a sharp, ESPN Analytics / FiveThirtyEight style scrollytelling article "
            "STRICTLY using ONLY numbers that appear in the JSON verified_facts or candidate_legs. "
            "Do NOT invent, extrapolate, or add ANY other numbers "
            "(write structural counts as words). "
            f"Return JSON with keys: title, dek, hero_thesis, author_persona, "
            f"portfolio_thesis_summary, and steps (exact length {len(step_chart_types)}, each with "
            "chapter_kicker, heading, body_markdown, pull_quote).\n"
            f"VERIFIED_SOURCE_JSON:\n{json.dumps(fact_payload, separators=(',', ':'))}"
        )
        raw = self._invoke_gemini_json(prompt)
        if raw is not None:
            try:
                raw_steps = raw.get("steps")
                if isinstance(raw_steps, list) and len(raw_steps) == len(step_chart_types):
                    persona_raw = raw.get("author_persona") or "TugDaddyBets Analytics Desk"
                    draft = ArticleCopyDraft(
                        title=str(raw["title"]),
                        dek=str(raw["dek"]),
                        hero_thesis=str(raw["hero_thesis"]),
                        author_persona=str(persona_raw),
                        steps=[
                            StepCopyDraft(
                                chapter_kicker=str(st["chapter_kicker"]),
                                heading=str(st["heading"]),
                                body_markdown=str(st["body_markdown"]),
                                pull_quote=str(st.get("pull_quote") or ""),
                            )
                            for st in raw_steps
                        ],
                        portfolio_thesis_summary=str(raw["portfolio_thesis_summary"]),
                        generation_mode="gemini",
                    )
                    return draft
            except Exception as exc:
                logger.warning(
                    "Gemini article JSON validation failed (%s); falling back.",
                    type(exc).__name__,
                )

        return self._fallback.compile_article_copy(
            brief,
            step_chart_types=step_chart_types,
            matched_entry=matched_entry,
            matchup_label=matchup_label,
            seed=seed,
        )

    def compile_swipe_card_copy(
        self,
        *,
        category: SwipeCardCategory,
        league_id: LeagueId,
        brief: AnomalyBrief | None = None,
        portfolio_entry: PortfolioEntry | None = None,
        matchup_label: str | None = None,
        seed: int = 42,
    ) -> SwipeCardCopyDraft:
        """Generate structured swipe-card copy via Gemini, or fall back cleanly."""
        if not self._api_key:
            return self._fallback.compile_swipe_card_copy(
                category=category,
                league_id=league_id,
                brief=brief,
                portfolio_entry=portfolio_entry,
                matchup_label=matchup_label,
                seed=seed,
            )

        source_payload: dict[str, Any] = {
            "category": category,
            "league_id": league_id,
            "matchup_label": matchup_label,
        }
        if brief is not None:
            source_payload["brief"] = {
                "entity_name": brief.entity_name,
                "team_abbr": brief.team_abbr,
                "metric_label": brief.metric_label,
                "window_label": brief.window_label,
                "verified_facts": [f.model_dump(mode="json") for f in brief.verified_facts],
                "candidate_legs": [leg.model_dump(mode="json") for leg in brief.candidate_legs],
            }
        if portfolio_entry is not None:
            source_payload["portfolio_entry"] = {
                "title": portfolio_entry.title,
                "matchup_label": portfolio_entry.matchup_label,
                "entry_american_odds": portfolio_entry.entry_american_odds,
                "ev_pct": portfolio_entry.ev_pct,
                "correlation_lift_pct": portfolio_entry.correlation_lift_pct,
                "recommended_stake_pct": portfolio_entry.recommended_stake_pct,
                "legs": [leg.model_dump(mode="json") for leg in portfolio_entry.legs],
            }

        prompt = (
            "Write a punchy TugDaddyBets Swipe Card JSON strictly using ONLY verified numbers "
            "present in SOURCE_JSON. Constraints: headline MUST be <= 12 words, sharp_take MUST be "
            "<= 2 concise sentences. Return JSON keys: headline, sharp_take, hero_stat, "
            "hero_stat_label, delta_pill, delta_direction ('up'|'down'|'neutral').\n"
            f"SOURCE_JSON:\n{json.dumps(source_payload, separators=(',', ':'))}"
        )
        raw = self._invoke_gemini_json(prompt)
        if raw is not None:
            try:
                direction_raw = str(raw.get("delta_direction", "neutral"))
                direction: Literal["up", "down", "neutral"] = (
                    "up"
                    if direction_raw == "up"
                    else "down"
                    if direction_raw == "down"
                    else "neutral"
                )
                return SwipeCardCopyDraft(
                    headline=_clamp_headline(str(raw["headline"])),
                    sharp_take=_ensure_two_sentences(str(raw["sharp_take"])),
                    hero_stat=str(raw["hero_stat"]),
                    hero_stat_label=str(raw["hero_stat_label"]),
                    delta_pill=str(raw["delta_pill"]),
                    delta_direction=direction,
                    generation_mode="gemini",
                )
            except Exception as exc:
                logger.warning(
                    "Gemini swipe card JSON validation failed (%s); falling back.",
                    type(exc).__name__,
                )

        return self._fallback.compile_swipe_card_copy(
            category=category,
            league_id=league_id,
            brief=brief,
            portfolio_entry=portfolio_entry,
            matchup_label=matchup_label,
            seed=seed,
        )


def get_editorial_generator(
    *,
    api_key: str | None = None,
    prefer_gemini: bool = True,
    model_name: str = DEFAULT_GEMINI_MODEL,
) -> EditorialGenerator:
    """Return `GeminiEditorialAdapter` when configured, else `DeterministicEditorialCompiler`."""
    resolved = api_key if api_key is not None else os.environ.get("GEMINI_API_KEY", "")
    if prefer_gemini and resolved.strip():
        return GeminiEditorialAdapter(api_key=resolved.strip(), model_name=model_name)
    return DeterministicEditorialCompiler()
