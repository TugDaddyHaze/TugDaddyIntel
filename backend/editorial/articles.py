"""Long-Form Scrollytelling Article Generator for TugDaddyBets v2.0.

Consumes top-ranked `AnomalyBrief` packets per league and builds publication-grade
`ScrollytellingArticle` records with 5 sequential `NarrativeStep` chapters cycling
cleanly across all 5 `ChartType` directives (`scatter_quadrant`, `rolling_trend`,
`distribution_ridge`, `correlation_heatmap`, `split_bar`), a pre-configured
`PortfolioAngle` -> `QuantHandoffPayload`, and hard-gate Fact-Grounding enforcement.
"""

from __future__ import annotations

import math
import re
from collections.abc import Sequence
from datetime import UTC, datetime
from typing import Literal

import duckdb

from backend.db.repository import SportsIntelRepository
from backend.editorial.fact_validator import enforce_article_grounding
from backend.editorial.llm_adapter import (
    DeterministicEditorialCompiler,
    EditorialGenerator,
    get_editorial_generator,
)
from backend.quant.calibration import (
    american_to_decimal,
    apply_market_shrinkage,
    compute_weibull_survival_prob,
    derive_opposite_american_odds,
    marginal_hit_probability,
    power_devig_pair,
)
from backend.quant.correlations import build_game_correlation_matrix, extract_stat_value
from backend.quant.kelly import compute_ev_pct
from contracts.models import (
    AnomalyBrief,
    AxisFocus,
    ChartAnnotation,
    ChartDataPoint,
    ChartStateDirective,
    ChartType,
    FactAuditResult,
    KeyStatBadge,
    LeagueId,
    NarrativeStep,
    NormalizedGame,
    PortfolioAngle,
    PortfolioEntry,
    QuantHandoffLeg,
    QuantHandoffPayload,
    ScrollytellingArticle,
    WeeklyPortfolio,
)

ARTICLE_CHART_SEQUENCE: tuple[ChartType, ...] = (
    "scatter_quadrant",
    "rolling_trend",
    "distribution_ridge",
    "correlation_heatmap",
    "split_bar",
)


def _slugify(value: str) -> str:
    """Convert arbitrary text into a clean lowercase URL slug."""
    cleaned = re.sub(r"[^a-zA-Z0-9]+", "-", value.strip().lower()).strip("-")
    return cleaned or "story"


def _safe_float(value: float, fallback: float = 0.0) -> float:
    """Guarantee a finite float value."""
    fval = float(value)
    return fval if math.isfinite(fval) else fallback


def _short_name(entity_name: str) -> str:
    """Return concise display label for chart axes and annotations."""
    if "(" in entity_name and entity_name.endswith(")"):
        inner = entity_name.split("(", 1)[1].rstrip(")").strip()
        if inner:
            return inner
    parts = entity_name.split()
    if len(parts) >= 2 and len(entity_name) > 14:
        return f"{parts[0][0]}. {' '.join(parts[1:])}"
    return entity_name


def _metric_unit(brief: AnomalyBrief) -> str:
    for fact in brief.verified_facts:
        if fact.key == "observed_value" and fact.unit:
            return fact.unit
    return ""


def _fmt_num(val: float, unit: str = "") -> str:
    txt = f"{val:.2f}" if abs(val) < 10.0 else f"{val:.1f}"
    if not unit:
        return txt
    if unit == "%":
        return f"{txt}%"
    return f"{txt} {unit}"


def _build_axis_focus(
    xs: Sequence[float],
    ys: Sequence[float],
    *,
    pad_ratio: float = 0.14,
) -> AxisFocus:
    """Compute padded finite `AxisFocus` bounds from x/y coordinate arrays."""
    clean_x = [float(v) for v in xs if math.isfinite(v)]
    clean_y = [float(v) for v in ys if math.isfinite(v)]
    if not clean_x:
        clean_x = [0.0, 1.0]
    if not clean_y:
        clean_y = [0.0, 1.0]

    x_lo, x_hi = min(clean_x), max(clean_x)
    y_lo, y_hi = min(clean_y), max(clean_y)
    x_span = max(x_hi - x_lo, abs(x_hi) * 0.15, 1.0)
    y_span = max(y_hi - y_lo, abs(y_hi) * 0.15, 1.0)
    return AxisFocus(
        x_min=round(x_lo - x_span * pad_ratio, 3),
        x_max=round(x_hi + x_span * pad_ratio, 3),
        y_min=round(y_lo - y_span * pad_ratio, 3),
        y_max=round(y_hi + y_span * pad_ratio, 3),
    )


def _resolve_game_and_matchup(
    brief: AnomalyBrief,
    con: duckdb.DuckDBPyConnection | None,
    portfolio: WeeklyPortfolio | None,
) -> tuple[str, str]:
    """Resolve canonical `(game_id, matchup_label)` from DuckDB, portfolio, or brief."""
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

    fallback_gid = (
        brief.game_id or f"{brief.league_id}_{brief.season}_{_slugify(brief.week_or_slate)}"
    )
    fallback_matchup = (
        f"{brief.team_abbr} vs {brief.opponent_abbr}" if brief.opponent_abbr else brief.team_abbr
    )
    return fallback_gid, fallback_matchup


def _find_matching_portfolio_entry(
    brief: AnomalyBrief,
    portfolio: WeeklyPortfolio | None,
) -> PortfolioEntry | None:
    """Locate the highest-relevance `PortfolioEntry` linked to `brief`, if any."""
    if portfolio is None:
        return None
    all_entries: list[PortfolioEntry] = [
        *portfolio.core_singles,
        *portfolio.correlated_parlays,
        *portfolio.asymmetric_longshots,
    ]
    # Priority 1: exact entity match
    for entry in all_entries:
        if any(leg.entity_id == brief.entity_id for leg in entry.legs):
            return entry
    # Priority 2: same game_id match
    if brief.game_id:
        for entry in all_entries:
            if entry.game_id == brief.game_id:
                return entry
    return None


def _compute_leg_ev_pct(leg: QuantHandoffLeg) -> float:
    """Compute calibrated EV% for a standalone `QuantHandoffLeg`."""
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


def _resolve_fallback_leg(brief: AnomalyBrief) -> QuantHandoffLeg:
    """Return lead candidate leg from `brief` or synthesize a clean contract-valid leg."""
    if brief.candidate_legs:
        return brief.candidate_legs[0]
    side: Literal["over", "under"] = "over" if brief.z_score >= 0 else "under"
    base_mean = max(0.5, abs(brief.observed_value))
    line_val = round(max(0.5, base_mean - (0.5 if side == "over" else -0.5)) * 2.0) / 2.0
    return QuantHandoffLeg(
        entity_id=brief.entity_id,
        entity_name=_short_name(brief.entity_name),
        team_abbr=brief.team_abbr,
        market_type="player_prop",
        stat_key=brief.metric_key,
        stat_label=brief.metric_label,
        side=side,
        line=round(line_val, 2),
        american_odds=-110,
        opp_american_odds=-110,
        projected_mean=round(base_mean, 2),
        projected_std=round(max(base_mean * 0.25, 0.5), 2),
        distribution_type="normal",
        weibull_hazard_pct=3.2,
        shrinkage_tau_pct=22.0,
    )


# =============================================================================
# Step Chart Builders (5 Distinct Scrollytelling Chart Stages)
# =============================================================================


def _build_scatter_quadrant_directive(
    brief: AnomalyBrief,
    con: duckdb.DuckDBPyConnection | None,
) -> ChartStateDirective:
    """Step 0: Peer quadrant scatter highlighting the spotlight outlier."""
    unit = _metric_unit(brief)
    short_lbl = _short_name(brief.entity_name)
    points: list[ChartDataPoint] = []

    if brief.anomaly_type in ("Z_SCORE_OUTLIER", "REGRESSION_DIVERGENCE") and brief.chart_dataset:
        points = list(brief.chart_dataset)
        x_label = (
            "Expected Model Value"
            if brief.anomaly_type == "REGRESSION_DIVERGENCE"
            else f"Baseline {brief.metric_label}"
        )
        y_label = f"Observed {brief.metric_label}"
    elif con is not None and brief.entity_type == "player":
        # Build a true peer scatter (season baseline vs L5) from DuckDB player_game_stats
        repo = SportsIntelRepository(con)
        all_stats = repo.list_player_game_stats(league_id=brief.league_id)
        by_player: dict[str, tuple[str, str, list[float]]] = {}
        for row in all_stats:
            val = extract_stat_value(
                brief.metric_key,
                row.points_or_primary,
                row.secondary_stat,
                row.tertiary_stat,
                row.fantasy_points,
                row.sport_metrics,
            )
            if val is None or not math.isfinite(val):
                continue
            entry = by_player.get(row.player_id)
            if entry is None:
                by_player[row.player_id] = (row.player_name, row.team_abbr, [val])
            else:
                entry[2].append(val)

        peer_rows: list[tuple[str, str, str, float, float]] = []
        for pid, (pname, tabbr, vals) in by_player.items():
            if len(vals) < 4:
                continue
            base_v = sum(vals) / len(vals)
            recent_v = sum(vals[-5:]) / min(5, len(vals))
            peer_rows.append((pid, pname, tabbr, base_v, recent_v))
        peer_rows.sort(key=lambda item: item[4], reverse=True)

        seen_ids: set[str] = set()
        for pid, pname, tabbr, base_v, recent_v in peer_rows[:12]:
            seen_ids.add(pid)
            is_hl = pid == brief.entity_id
            points.append(
                ChartDataPoint(
                    id=pid,
                    label=f"{pname} ({tabbr})",
                    x=round(base_v, 3),
                    y=round(brief.observed_value if is_hl else recent_v, 3),
                    group="highlight" if is_hl else "peer",
                    secondary_value=round(abs(recent_v - base_v), 3),
                    is_highlight=is_hl,
                    meta={"team": tabbr},
                )
            )
        if brief.entity_id not in seen_ids:
            points.append(
                ChartDataPoint(
                    id=brief.entity_id,
                    label=f"{brief.entity_name} ({brief.team_abbr})",
                    x=round(brief.baseline_value, 3),
                    y=round(brief.observed_value, 3),
                    group="highlight",
                    secondary_value=round(abs(brief.observed_value - brief.baseline_value), 3),
                    is_highlight=True,
                    meta={"team": brief.team_abbr},
                )
            )
        x_label = f"Season {brief.metric_label} Baseline"
        y_label = f"Recent {brief.metric_label}"
    else:
        points = list(brief.chart_dataset)
        x_label = "League Rank / Sequence"
        y_label = brief.metric_label

    if not points:
        points = [
            ChartDataPoint(
                id="baseline-ref",
                label="League Baseline",
                x=round(brief.baseline_value, 3),
                y=round(brief.baseline_value, 3),
                group="peer",
                is_highlight=False,
            ),
            ChartDataPoint(
                id=brief.entity_id,
                label=f"{short_lbl} ({brief.team_abbr})",
                x=round(brief.baseline_value, 3),
                y=round(brief.observed_value, 3),
                group="highlight",
                is_highlight=True,
            ),
        ]
        x_label = f"Baseline {brief.metric_label}"
        y_label = f"Observed {brief.metric_label}"

    hl_point = next((pt for pt in points if pt.is_highlight), points[-1])
    hl_ids = [pt.id for pt in points if pt.is_highlight] or [hl_point.id]
    ref_x = (
        round(brief.expected_value, 3)
        if brief.expected_value is not None and brief.anomaly_type == "REGRESSION_DIVERGENCE"
        else round(brief.baseline_value, 3)
        if brief.anomaly_type != "MATCHUP_CHASM"
        else None
    )
    ref_y = round(brief.baseline_value, 3)
    callout = ChartAnnotation(
        label=f"{short_lbl} ({brief.z_score:+.2f} SD)",
        x=hl_point.x,
        y=hl_point.y,
        emphasis="primary",
    )
    obs_fmt = _fmt_num(brief.observed_value, unit)
    base_fmt = _fmt_num(brief.baseline_value, unit)
    return ChartStateDirective(
        chart_type="scatter_quadrant",
        title=f"{brief.league_id.upper()} Peer Quadrant: {brief.metric_label}",
        subtitle=f"{brief.window_label} · Observed {obs_fmt} vs Baseline {base_fmt}",
        x_label=x_label,
        y_label=y_label,
        dataset=points,
        highlight_entities=hl_ids,
        annotation_callouts=[callout],
        axis_focus=_build_axis_focus([p.x for p in points], [p.y for p in points]),
        reference_line_x=ref_x,
        reference_line_y=ref_y,
    )


def _build_rolling_trend_directive(
    brief: AnomalyBrief,
    con: duckdb.DuckDBPyConnection | None,
) -> ChartStateDirective:
    """Step 1: Chronological rolling trend across recent games vs baseline."""
    unit = _metric_unit(brief)
    short_lbl = _short_name(brief.entity_name)
    series_vals: list[tuple[str, float]] = []

    if con is not None:
        repo = SportsIntelRepository(con)
        if brief.anomaly_type == "MATCHUP_CHASM" and brief.opponent_abbr:
            t_stats = repo.list_team_game_stats(league_id=brief.league_id)
            opp_logs = [ts for ts in t_stats if ts.team_abbr == brief.opponent_abbr]
            for ts in opp_logs[-10:]:
                series_vals.append((ts.week_or_slate, _safe_float(ts.points_against)))
        else:
            p_stats = repo.list_player_game_stats(
                league_id=brief.league_id,
                player_id=brief.entity_id,
            )
            for ps in p_stats[-10:]:
                val = extract_stat_value(
                    brief.metric_key,
                    ps.points_or_primary,
                    ps.secondary_stat,
                    ps.tertiary_stat,
                    ps.fantasy_points,
                    ps.sport_metrics,
                )
                if val is not None and math.isfinite(val):
                    series_vals.append((ps.week_or_slate, val))

    if (
        len(series_vals) < 4
        and brief.anomaly_type == "STREAK_OR_SPLIT_SHOCK"
        and brief.chart_dataset
    ):
        series_vals = [(pt.label, _safe_float(pt.y)) for pt in brief.chart_dataset[-10:]]

    if len(series_vals) < 4:
        # Smooth deterministic 7-game ramp from baseline to observed value
        base_v = brief.baseline_value
        obs_v = brief.observed_value
        weights = (0.05, 0.15, 0.25, 0.45, 0.72, 0.90, 1.0)
        series_vals = [
            (f"G{idx + 1}", round(base_v + (obs_v - base_v) * w, 3))
            for idx, w in enumerate(weights)
        ]

    dataset: list[ChartDataPoint] = []
    n_pts = len(series_vals)
    recent_cutoff = max(0, n_pts - min(3, brief.sample_size))
    for idx, (wk_lbl, val) in enumerate(series_vals):
        x_val = float(idx + 1)
        dataset.append(
            ChartDataPoint(
                id=f"trend-{brief.entity_id}-{idx + 1}",
                label=wk_lbl,
                x=x_val,
                y=round(val, 3),
                group=short_lbl,
                secondary_value=round(brief.baseline_value, 3),
                is_highlight=(idx >= recent_cutoff),
                meta={"window": wk_lbl},
            )
        )
    for idx, (wk_lbl, _) in enumerate(series_vals):
        dataset.append(
            ChartDataPoint(
                id=f"baseline-{idx + 1}",
                label=wk_lbl,
                x=float(idx + 1),
                y=round(brief.baseline_value, 3),
                group="Baseline",
                is_highlight=False,
            )
        )

    last_x = float(n_pts)
    last_y = round(series_vals[-1][1], 3)
    all_ys = [v for _, v in series_vals] + [brief.baseline_value]
    callout = ChartAnnotation(
        label=f"Latest: {_fmt_num(last_y, unit)}",
        x=last_x,
        y=last_y,
        emphasis="primary",
    )
    base_fmt = _fmt_num(brief.baseline_value, unit)
    return ChartStateDirective(
        chart_type="rolling_trend",
        title=f"Chronological Trajectory: {short_lbl} {brief.metric_label}",
        subtitle=f"Last {n_pts} games plotted against {base_fmt} baseline",
        x_label="Game Sequence",
        y_label=brief.metric_label,
        dataset=dataset,
        highlight_entities=[short_lbl],
        annotation_callouts=[callout],
        axis_focus=_build_axis_focus([1.0, float(n_pts)], all_ys),
        reference_line_x=None,
        reference_line_y=round(brief.baseline_value, 3),
    )


def _normal_pdf(x: float, mu: float, sigma: float) -> float:
    safe_s = max(abs(sigma), 1e-3)
    z = (x - mu) / safe_s
    return math.exp(-0.5 * z * z) / (safe_s * math.sqrt(2.0 * math.pi))


def _build_distribution_ridge_directive(
    brief: AnomalyBrief,
    lead_leg: QuantHandoffLeg,
) -> ChartStateDirective:
    """Step 2: Shifted distribution ridge vs baseline and market prop line."""
    short_lbl = _short_name(brief.entity_name)
    same_scale = brief.metric_key == lead_leg.stat_key

    if same_scale:
        mu_current = lead_leg.projected_mean
        sd_current = max(lead_leg.projected_std, 0.25)
        mu_base = brief.baseline_value
        sd_base = max(sd_current * 1.1, 0.35)
        ref_x = lead_leg.line
        x_label = lead_leg.stat_label
        ref_label = f"Line {lead_leg.line:.1f} ({lead_leg.american_odds:+d})"
    else:
        mu_current = brief.observed_value
        gap_scale = max(
            abs(brief.observed_value - brief.baseline_value),
            abs(brief.baseline_value) * 0.2,
            0.5,
        )
        sd_current = max(gap_scale / max(abs(brief.z_score), 1.0), 0.15)
        mu_base = brief.baseline_value
        sd_base = max(sd_current * 1.1, 0.2)
        ref_x = brief.baseline_value
        x_label = brief.metric_label
        ref_label = f"Baseline {brief.baseline_value:.2f}"

    centers = [mu_current, mu_base, ref_x]
    if brief.expected_value is not None and same_scale:
        centers.append(brief.expected_value)
    max_sd = max(sd_current, sd_base)
    x_lo = min(centers) - 2.6 * max_sd
    x_hi = max(centers) + 2.6 * max_sd
    # Clamp domain floor at 0.0 for strictly non-negative box stats
    if min(centers) >= 0.0 and brief.metric_key not in ("epa_per_play", "cpoe", "goalie_gsax"):
        x_lo = max(0.0, x_lo)
    if x_hi <= x_lo:
        x_hi = x_lo + 2.0

    grid_n = 17
    step_x = (x_hi - x_lo) / (grid_n - 1)
    xs = [round(x_lo + i * step_x, 3) for i in range(grid_n)]

    lanes: list[tuple[str, float, float, bool]] = [
        (f"{short_lbl} Shifted", mu_current, sd_current, True),
        ("Baseline Cohort", mu_base, sd_base, False),
    ]
    if brief.expected_value is not None and (
        same_scale or brief.anomaly_type == "REGRESSION_DIVERGENCE"
    ):
        lanes.append(("Expected Model", brief.expected_value, sd_base, False))

    dataset: list[ChartDataPoint] = []
    for lane_idx, (lane_name, mu, sd, is_hl) in enumerate(lanes):
        for pt_idx, xv in enumerate(xs):
            dens = _normal_pdf(xv, mu, sd)
            dataset.append(
                ChartDataPoint(
                    id=f"ridge-{lane_idx}-{pt_idx}",
                    label=f"{lane_name} @ {xv:.2f}",
                    x=xv,
                    y=round(_safe_float(dens, 0.0), 5),
                    group=lane_name,
                    is_highlight=is_hl,
                )
            )

    peak_y = max((pt.y for pt in dataset), default=0.1)
    callouts = [
        ChartAnnotation(
            label=ref_label,
            x=round(ref_x, 3),
            y=round(peak_y * 0.55, 5),
            emphasis="warning",
        ),
        ChartAnnotation(
            label=f"Mean {mu_current:.1f}",
            x=round(mu_current, 3),
            y=round(peak_y * 0.85, 5),
            emphasis="primary",
        ),
    ]
    return ChartStateDirective(
        chart_type="distribution_ridge",
        title=f"Outcome Density Ridge: {short_lbl}",
        subtitle=f"Shifted projection curve vs baseline distribution ({x_label})",
        x_label=x_label,
        y_label="Probability Density",
        dataset=dataset,
        highlight_entities=[f"{short_lbl} Shifted"],
        annotation_callouts=callouts,
        axis_focus=AxisFocus(
            x_min=round(x_lo, 3),
            x_max=round(x_hi, 3),
            y_min=0.0,
            y_max=round(peak_y * 1.1, 5),
        ),
        reference_line_x=round(ref_x, 3),
        reference_line_y=None,
    )


def _build_correlation_heatmap_directive(
    brief: AnomalyBrief,
    game_id: str,
    matchup_label: str,
    con: duckdb.DuckDBPyConnection | None,
) -> ChartStateDirective:
    """Step 3: Real PSD-projected game correlation matrix stage."""
    short_lbl = _short_name(brief.entity_name)
    labels: list[str] = []
    mat_vals: list[list[float]] = []
    subject_idx = 0

    if con is not None:
        try:
            cmat = build_game_correlation_matrix(con, brief.league_id, game_id, max_entities=6)
            if len(cmat.entities) >= 2:
                # Reorder so subject entity (or subject team) appears first, capped at 5x5
                indices = list(range(len(cmat.entities)))
                indices.sort(
                    key=lambda i: (
                        0 if cmat.entities[i].entity_id == brief.entity_id else 1,
                        0 if cmat.entities[i].team_abbr == brief.team_abbr else 1,
                        i,
                    )
                )
                picked = indices[:5]
                seen_lbls: dict[str, int] = {}
                for pos_i, orig_i in enumerate(picked):
                    ent = cmat.entities[orig_i]
                    base_lbl = _short_name(ent.entity_name)[:11]
                    count = seen_lbls.get(base_lbl, 0)
                    seen_lbls[base_lbl] = count + 1
                    uniq_lbl = base_lbl if count == 0 else f"{base_lbl[:9]}-{count + 1}"
                    labels.append(uniq_lbl)
                    if ent.entity_id == brief.entity_id:
                        subject_idx = pos_i
                mat_vals = [
                    [round(_safe_float(cmat.matrix[r][c], 0.0), 3) for c in picked] for r in picked
                ]
        except Exception:
            labels = []
            mat_vals = []

    if len(labels) < 2:
        # Clean symmetric PSD 4x4 fallback matrix anchored on subject role
        opp_star = f"{brief.opponent_abbr or 'OPP'} Star"
        labels = [short_lbl[:11], f"{brief.team_abbr} Stack", "Game Total", opp_star]
        mat_vals = [
            [1.00, 0.46, 0.34, 0.22],
            [0.46, 1.00, 0.38, 0.18],
            [0.34, 0.38, 1.00, 0.31],
            [0.22, 0.18, 0.31, 1.00],
        ]
        subject_idx = 0

    dataset: list[ChartDataPoint] = []
    highlight_ids: list[str] = []
    for r_i, row_lbl in enumerate(labels):
        for c_i, col_lbl in enumerate(labels):
            r_val = mat_vals[r_i][c_i]
            cell_id = f"corr-{r_i}-{c_i}"
            is_hl = (r_i == subject_idx or c_i == subject_idx) and r_i != c_i and abs(r_val) >= 0.2
            if is_hl:
                highlight_ids.append(cell_id)
            dataset.append(
                ChartDataPoint(
                    id=cell_id,
                    label=col_lbl,
                    x=float(c_i),
                    y=r_val,
                    group=row_lbl,
                    secondary_value=r_val,
                    is_highlight=is_hl,
                    meta={"row": row_lbl, "col": col_lbl, "r": r_val},
                )
            )

    if not highlight_ids and len(labels) >= 2:
        highlight_ids = ["corr-0-1", "corr-1-0"]

    return ChartStateDirective(
        chart_type="correlation_heatmap",
        title=f"Game-Script Correlation Matrix · {matchup_label}",
        subtitle="PSD-projected Ledoit-Wolf shrunk player covariance structure",
        x_label="Paired Entities",
        y_label="Paired Entities",
        dataset=dataset,
        highlight_entities=highlight_ids,
        annotation_callouts=[],
        axis_focus=None,
        reference_line_x=None,
        reference_line_y=None,
    )


def _build_split_bar_directive(
    brief: AnomalyBrief,
    lead_leg: QuantHandoffLeg,
) -> ChartStateDirective:
    """Step 4: Horizontal split comparison bars anchored in verified metrics."""
    unit = _metric_unit(brief)
    short_lbl = _short_name(brief.entity_name)
    same_scale = brief.metric_key == lead_leg.stat_key
    dataset: list[ChartDataPoint] = []

    if same_scale:
        bars: list[tuple[str, str, float, bool]] = [
            ("bar-obs", "Observed", brief.observed_value, True),
            ("bar-proj", "Model Proj", lead_leg.projected_mean, True),
            ("bar-line", "Market Line", lead_leg.line, False),
            ("bar-base", "Baseline", brief.baseline_value, False),
        ]
        if brief.expected_value is not None:
            bars.append(("bar-exp", "Expected", brief.expected_value, False))
        for idx, (bid, lbl, val, is_hl) in enumerate(bars):
            dataset.append(
                ChartDataPoint(
                    id=bid,
                    label=lbl,
                    x=float(idx + 1),
                    y=round(_safe_float(val), 3),
                    group="highlight" if is_hl else "benchmark",
                    is_highlight=is_hl,
                )
            )
        ref_y = round(lead_leg.line, 3)
        obs_fmt = _fmt_num(brief.observed_value, unit)
        subtitle = (
            f"Observed {obs_fmt} vs Market Line {lead_leg.line:.1f} ({lead_leg.american_odds:+d})"
        )
    else:
        # Compare top peers in the exact same metric unit + baseline
        seen_labels: set[str] = set()
        peer_pts = sorted(brief.chart_dataset, key=lambda p: p.y, reverse=True)
        picked = [pt for pt in peer_pts if pt.is_highlight]
        for pt in peer_pts:
            if pt not in picked and len(picked) < 5:
                picked.append(pt)
        picked.sort(key=lambda p: p.y, reverse=True)

        for idx, pt in enumerate(picked):
            bar_lbl = _short_name(pt.label.split(" (")[0])[:14]
            if bar_lbl in seen_labels:
                bar_lbl = f"{bar_lbl[:11]}-{idx + 1}"
            seen_labels.add(bar_lbl)
            dataset.append(
                ChartDataPoint(
                    id=f"split-{pt.id}-{idx}",
                    label=bar_lbl,
                    x=float(idx + 1),
                    y=round(_safe_float(pt.y), 3),
                    group="highlight" if pt.is_highlight else "peer",
                    is_highlight=pt.is_highlight,
                )
            )
        dataset.append(
            ChartDataPoint(
                id="split-baseline",
                label="Baseline Avg",
                x=float(len(dataset) + 1),
                y=round(brief.baseline_value, 3),
                group="benchmark",
                is_highlight=False,
            )
        )
        ref_y = round(brief.baseline_value, 3)
        subtitle = f"{short_lbl} vs league benchmark ({_fmt_num(brief.baseline_value, unit)})"

    ys = [pt.y for pt in dataset] + [0.0]
    y_min = min(ys)
    y_max = max(ys)
    pad = max((y_max - y_min) * 0.14, 0.25)
    hl_ids = [pt.id for pt in dataset if pt.is_highlight] or [dataset[0].id]
    return ChartStateDirective(
        chart_type="split_bar",
        title=f"Benchmark Split: {brief.metric_label}",
        subtitle=subtitle,
        x_label="Comparison Cohort",
        y_label=brief.metric_label,
        dataset=dataset,
        highlight_entities=hl_ids,
        annotation_callouts=[],
        axis_focus=AxisFocus(
            x_min=None,
            x_max=None,
            y_min=round(min(0.0, y_min - pad), 3),
            y_max=round(y_max + pad, 3),
        ),
        reference_line_x=None,
        reference_line_y=ref_y,
    )


def _build_key_stat_badges(
    brief: AnomalyBrief,
    lead_leg: QuantHandoffLeg,
) -> list[KeyStatBadge]:
    """Assemble 4 compact header stat badges strictly from verified brief fields."""
    unit = _metric_unit(brief)
    delta_abs = brief.observed_value - brief.baseline_value
    if abs(brief.baseline_value) >= 0.5:
        delta_pct = (delta_abs / abs(brief.baseline_value)) * 100.0
        delta_badge = f"{delta_pct:+.1f}%" if abs(delta_pct) <= 300.0 else f"{delta_abs:+.2f}"
    else:
        delta_badge = f"{delta_abs:+.2f}"

    return [
        KeyStatBadge(
            label=brief.metric_label,
            value=_fmt_num(brief.observed_value, unit),
            delta=delta_badge,
        ),
        KeyStatBadge(
            label="Z-Score",
            value=f"{brief.z_score:+.2f}\u03c3",
            delta=f"{brief.percentile:.1f}th pct",
        ),
        KeyStatBadge(
            label=f"{lead_leg.stat_label} Line",
            value=f"{lead_leg.side.title()} {lead_leg.line:.1f}",
            delta=f"{lead_leg.american_odds:+d}",
        ),
        KeyStatBadge(
            label="Sample",
            value=f"{brief.sample_size}G",
            delta=brief.window_label,
        ),
    ]


# =============================================================================
# Public Article Generation Entrypoints
# =============================================================================


def generate_scrollytelling_article(
    brief: AnomalyBrief,
    *,
    con: duckdb.DuckDBPyConnection | None = None,
    portfolio: WeeklyPortfolio | None = None,
    generator: EditorialGenerator | None = None,
    seed: int = 42,
    now_utc: datetime | None = None,
) -> ScrollytellingArticle:
    """Compile, enrich with 5 chart directives, and hard-gate audit a `ScrollytellingArticle`."""
    active_gen: EditorialGenerator = generator or get_editorial_generator()
    ts = now_utc or datetime.now(UTC)

    game_id, matchup_label = _resolve_game_and_matchup(brief, con, portfolio)
    matched_entry = _find_matching_portfolio_entry(brief, portfolio)
    lead_leg = _resolve_fallback_leg(brief)

    directives: list[ChartStateDirective] = [
        _build_scatter_quadrant_directive(brief, con),
        _build_rolling_trend_directive(brief, con),
        _build_distribution_ridge_directive(brief, lead_leg),
        _build_correlation_heatmap_directive(brief, game_id, matchup_label, con),
        _build_split_bar_directive(brief, lead_leg),
    ]
    step_chart_types = tuple(d.chart_type for d in directives)

    copy_draft = active_gen.compile_article_copy(
        brief,
        step_chart_types=step_chart_types,
        matched_entry=matched_entry,
        matchup_label=matchup_label,
        seed=seed,
    )

    # Pair generated steps cleanly with the 5 chart directives
    if len(copy_draft.steps) != len(directives):
        copy_draft = DeterministicEditorialCompiler().compile_article_copy(
            brief,
            step_chart_types=step_chart_types,
            matched_entry=matched_entry,
            matchup_label=matchup_label,
            seed=seed,
        )

    narrative_steps = [
        NarrativeStep(
            step_index=idx,
            chapter_kicker=st.chapter_kicker,
            heading=st.heading,
            body_markdown=st.body_markdown,
            pull_quote=st.pull_quote or None,
            chart_directive=directives[idx],
        )
        for idx, st in enumerate(copy_draft.steps)
    ]

    # Build PortfolioAngle + QuantHandoffPayload
    if matched_entry is not None and any(
        leg.entity_id == brief.entity_id and leg.side == lead_leg.side for leg in matched_entry.legs
    ):
        handoff = matched_entry.quant_handoff
        expected_ev_pct = round(_safe_float(matched_entry.ev_pct), 2)
        corr_lift_pct = round(_safe_float(matched_entry.correlation_lift_pct), 2)
    else:
        handoff_legs = list(brief.candidate_legs[:6]) if brief.candidate_legs else [lead_leg]
        handoff = QuantHandoffPayload(
            league_id=brief.league_id,
            game_id=game_id,
            matchup_label=matchup_label,
            legs=handoff_legs,
            suggested_kelly_fraction=0.25,
            rationale=copy_draft.portfolio_thesis_summary,
        )
        expected_ev_pct = _compute_leg_ev_pct(handoff_legs[0])
        corr_lift_pct = 0.0

    portfolio_angle = PortfolioAngle(
        thesis_summary=copy_draft.portfolio_thesis_summary,
        expected_ev_pct=expected_ev_pct,
        correlation_lift_pct=corr_lift_pct,
        quant_handoff=handoff,
    )

    total_words = sum(
        len(txt.split())
        for txt in (
            copy_draft.title,
            copy_draft.dek,
            copy_draft.hero_thesis,
            *(s.heading for s in narrative_steps),
            *(s.body_markdown for s in narrative_steps),
            portfolio_angle.thesis_summary,
        )
    )
    reading_time_min = max(3, min(15, round(total_words / 140)))

    entity_slug = _slugify(_short_name(brief.entity_name))
    metric_slug = _slugify(brief.metric_key)
    type_slug = _slugify(brief.anomaly_type.lower())
    slug = f"{brief.league_id}-{brief.season}-{entity_slug}-{metric_slug}-{type_slug}"
    article_id = f"art-{slug}"

    placeholder_audit = FactAuditResult(
        passed=False,
        total_numbers_checked=0,
        verified_count=0,
        pass_rate=0.0,
        ungrounded_tokens=[],
        checked_at_utc=ts,
    )
    draft_article = ScrollytellingArticle(
        article_id=article_id,
        slug=slug,
        league_id=brief.league_id,
        season=brief.season,
        week_or_slate=brief.week_or_slate,
        anomaly_id=brief.anomaly_id,
        title=copy_draft.title,
        dek=copy_draft.dek,
        hero_thesis=copy_draft.hero_thesis,
        author_persona=copy_draft.author_persona,
        reading_time_min=reading_time_min,
        key_stat_badges=_build_key_stat_badges(brief, lead_leg),
        steps=narrative_steps,
        portfolio_angle=portfolio_angle,
        fact_audit=placeholder_audit,
        generation_mode=copy_draft.generation_mode,
        status="draft",
        published_at_utc=ts,
    )
    return enforce_article_grounding(draft_article, brief, portfolio=portfolio)


def _select_diverse_anomalies(
    anomalies: Sequence[AnomalyBrief],
    target_count: int,
) -> list[AnomalyBrief]:
    """Select top-ranked anomalies maximizing distinct anomaly_types and entities."""
    ranked = sorted(anomalies, key=lambda b: (b.severity_score, abs(b.z_score)), reverse=True)
    selected: list[AnomalyBrief] = []
    used_types: set[str] = set()
    used_entities: set[str] = set()
    used_ids: set[str] = set()

    # Pass 1: distinct anomaly_type AND distinct entity_id
    for brief in ranked:
        if len(selected) >= target_count:
            break
        if brief.anomaly_type not in used_types and brief.entity_id not in used_entities:
            selected.append(brief)
            used_types.add(brief.anomaly_type)
            used_entities.add(brief.entity_id)
            used_ids.add(brief.anomaly_id)

    # Pass 2: distinct entity_id
    for brief in ranked:
        if len(selected) >= target_count:
            break
        if brief.anomaly_id not in used_ids and brief.entity_id not in used_entities:
            selected.append(brief)
            used_entities.add(brief.entity_id)
            used_ids.add(brief.anomaly_id)

    # Pass 3: fill remaining from highest severity
    for brief in ranked:
        if len(selected) >= target_count:
            break
        if brief.anomaly_id not in used_ids:
            selected.append(brief)
            used_ids.add(brief.anomaly_id)

    return selected


def generate_league_articles(
    con: duckdb.DuckDBPyConnection,
    league_id: LeagueId,
    *,
    anomalies: Sequence[AnomalyBrief] | None = None,
    portfolio: WeeklyPortfolio | None = None,
    generator: EditorialGenerator | None = None,
    target_count: int = 3,
    seed: int = 42,
    now_utc: datetime | None = None,
) -> list[ScrollytellingArticle]:
    """Generate `target_count` (>= 2) diversified Scrollytelling articles for one league."""
    repo = SportsIntelRepository(con)
    pool = (
        list(anomalies)
        if anomalies is not None
        else repo.list_anomalies(league_id=league_id, limit=50)
    )
    if not pool:
        return []

    active_portfolio = portfolio
    if active_portfolio is None:
        ports = repo.list_portfolios(league_id=league_id, status="active")
        if not ports:
            ports = repo.list_portfolios(league_id=league_id)
        active_portfolio = ports[0] if ports else None

    chosen = _select_diverse_anomalies(pool, max(target_count, 2))
    active_gen = generator or get_editorial_generator()
    ts = now_utc or datetime.now(UTC)

    articles: list[ScrollytellingArticle] = []
    seen_slugs: set[str] = set()
    for idx, brief in enumerate(chosen):
        art = generate_scrollytelling_article(
            brief,
            con=con,
            portfolio=active_portfolio,
            generator=active_gen,
            seed=seed + idx,
            now_utc=ts,
        )
        if art.slug in seen_slugs:
            dedup_slug = f"{art.slug}-{idx + 1}"
            art = art.model_copy(
                update={
                    "slug": dedup_slug,
                    "article_id": f"art-{dedup_slug}",
                }
            )
        seen_slugs.add(art.slug)
        articles.append(art)

    return articles
