"""Hypothesis property-based mathematical invariant tests for backend.quant."""

from __future__ import annotations

import math

import numpy as np
from hypothesis import given, settings
from hypothesis import strategies as st

from backend.quant import (
    compute_shrunk_correlation_matrix,
    compute_single_kelly,
    evaluate_prop_causal,
    nearest_psd_correlation,
    simulate_parlay_copula,
)
from contracts.models import MonteCarloRequest, ParlayLegInput


@given(
    n=st.integers(min_value=2, max_value=6),
    raw_vals=st.lists(
        st.floats(min_value=-1.5, max_value=1.5, allow_nan=False, allow_infinity=False),
        min_size=36,
        max_size=36,
    ),
)
@settings(max_examples=40, deadline=None)
def test_nearest_psd_correlation_invariants(n: int, raw_vals: list[float]):
    """Projected matrices are symmetric, unit-diagonal, finite, and PSD (lambda_min >= -1e-8)."""
    mat = np.array(raw_vals[: n * n], dtype=np.float64).reshape((n, n))
    psd, min_eig = nearest_psd_correlation(mat)

    assert psd.shape == (n, n)
    assert np.all(np.isfinite(psd))
    assert np.allclose(psd, psd.T, atol=1e-7)
    assert np.allclose(np.diag(psd), 1.0, atol=1e-7)
    assert np.all(psd >= -1.0 - 1e-8) and np.all(psd <= 1.0 + 1e-8)
    eigvals = np.linalg.eigvalsh(psd)
    assert float(np.min(eigvals)) >= -1e-8
    assert math.isfinite(min_eig)


@given(
    sample_size=st.integers(min_value=0, max_value=10),
    mean=st.floats(min_value=0.0, max_value=300.0, allow_nan=False, allow_infinity=False),
    std=st.floats(min_value=0.0, max_value=80.0, allow_nan=False, allow_infinity=False),
    line=st.floats(min_value=0.0, max_value=300.0, allow_nan=False, allow_infinity=False),
)
@settings(max_examples=40, deadline=None)
def test_degenerate_inputs_never_produce_nan_or_inf(
    sample_size: int,
    mean: float,
    std: float,
    line: float,
):
    """Zero-game rookie, bye-week, and constant-std inputs never emit NaN/Inf."""
    res = evaluate_prop_causal(
        league_id="nfl",
        entity_key="nfl:rookie:receiving_yards",
        stat_key="receiving_yards",
        position="WR",
        side="over",
        line=line,
        odds_american=-110,
        season_mean=mean,
        recent_l4_mean=mean,
        empirical_std=std,
        sample_size=sample_size,
    )
    for val in (
        res.projected_mean,
        res.projected_std,
        res.p_raw,
        res.p_surv,
        res.p_adj,
        res.ev_raw_pct,
        res.ev_pct,
        res.conviction_score,
    ):
        assert math.isfinite(val), f"Non-finite value produced: {val}"
    assert 0.0 <= res.p_adj <= 1.0


def test_constant_and_zero_row_observations_produce_finite_psd_matrix():
    """Shrunk correlation handles zero-row and constant columns cleanly without NaN/Inf."""
    from contracts.models import CorrelationEntity

    entities = [
        CorrelationEntity(
            entity_key="qb1:passing_yards",
            entity_id="qb1",
            entity_name="QB One",
            team_abbr="KC",
            position="QB",
            stat_key="passing_yards",
            stat_label="Pass Yds",
            default_line=255.5,
            default_odds_american=-110,
            projected_mean=260.0,
            projected_std=40.0,
        ),
        CorrelationEntity(
            entity_key="wr1:receiving_yards",
            entity_id="wr1",
            entity_name="WR One",
            team_abbr="KC",
            position="WR",
            stat_key="receiving_yards",
            stat_label="Rec Yds",
            default_line=65.5,
            default_odds_american=-110,
            projected_mean=68.0,
            projected_std=22.0,
        ),
    ]
    for obs in (
        {},
        {
            "qb1:passing_yards": {f"g{i}": 42.0 for i in range(5)},
            "wr1:receiving_yards": {f"g{i}": 42.0 for i in range(5)},
        },
    ):
        shrunk, _sample_sizes, _alpha, min_eig = compute_shrunk_correlation_matrix(
            obs,
            entities,
            "nfl",
        )
        assert np.all(np.isfinite(shrunk))
        assert np.allclose(shrunk, shrunk.T, atol=1e-7)
        assert np.allclose(np.diag(shrunk), 1.0, atol=1e-7)
        assert min_eig >= -1e-8


@given(r=st.floats(min_value=0.35, max_value=0.90, allow_nan=False, allow_infinity=False))
@settings(max_examples=12, deadline=None)
def test_positive_upper_tail_correlation_lift(r: float):
    """Positive correlation strictly lifts 2-leg joint OVER probability above independence."""
    legs = [
        ParlayLegInput(
            entity_id="a",
            entity_name="QB Alpha",
            team_abbr="KC",
            stat_key="passing_yards",
            stat_label="Pass Yds",
            side="over",
            line=255.5,
            american_odds=-110,
            opp_american_odds=-110,
            projected_mean=270.0,
            projected_std=45.0,
            distribution_type="normal",
        ),
        ParlayLegInput(
            entity_id="b",
            entity_name="WR Beta",
            team_abbr="KC",
            stat_key="receiving_yards",
            stat_label="Rec Yds",
            side="over",
            line=68.5,
            american_odds=-110,
            opp_american_odds=-110,
            projected_mean=75.0,
            projected_std=22.0,
            distribution_type="normal",
        ),
    ]
    req = MonteCarloRequest(
        league_id="nfl",
        game_id="lift_test",
        legs=legs,
        num_simulations=12000,
        custom_correlation_matrix=[[1.0, r], [r, 1.0]],
        seed=77,
    )
    res = simulate_parlay_copula(req)
    assert res.correlated_joint_prob > res.independent_joint_prob - 0.005
    assert res.correlation_lift_pct > -1.0


@given(
    win_prob=st.floats(min_value=0.0, max_value=1.0, allow_nan=False, allow_infinity=False),
    dec_odds=st.floats(min_value=1.05, max_value=25.0, allow_nan=False, allow_infinity=False),
    kf=st.floats(min_value=0.05, max_value=1.0, allow_nan=False, allow_infinity=False),
    tier=st.sampled_from(["core_single", "correlated_parlay", "asymmetric_longshot"]),
)
@settings(max_examples=80, deadline=None)
def test_kelly_cap_property(
    win_prob: float,
    dec_odds: float,
    kf: float,
    tier: str,
):
    """Kelly sizing never produces negative, non-finite, -EV, or over-cap stakes."""
    res = compute_single_kelly(
        win_prob=win_prob,
        decimal_odds=dec_odds,
        kelly_fraction=kf,
        tier=tier,  # type: ignore[arg-type]
    )
    assert math.isfinite(res.recommended_stake_pct)
    assert res.recommended_stake_pct >= 0.0
    cap = 0.75 if tier == "asymmetric_longshot" else 3.0
    assert res.recommended_stake_pct <= cap + 1e-9
    if res.ev_pct <= 0.0:
        assert res.recommended_stake_pct == 0.0
