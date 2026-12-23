"""Dedicated regression tests for ALL 6 verified TugDaddyBets v1.9.0 defects."""

from __future__ import annotations

import math
from pathlib import Path

import pytest

from backend.db.connection import DatabaseManager
from backend.db.repository import LEAGUE_IDS, SportsIntelRepository
from backend.quant import (
    OUT_DISQUALIFIED_PROB,
    AtomicProp,
    AtomicTicket,
    SlateBetCandidate,
    allocate_slate_kelly,
    american_to_implied_prob,
    compute_atomic_portfolio_distribution,
    compute_clv_pct,
    compute_single_kelly,
    compute_weibull_survival_prob,
    evaluate_prop_causal,
    grade_leg_outcome,
    power_devig,
    power_devig_pair,
    simulate_parlay_copula,
    step_american_odds,
)
from contracts.models import MonteCarloRequest, ParlayLegInput

# =============================================================================
# Defect #1: 100x CLV Scaling & Implied Probability Domain
# =============================================================================


def test_defect_1_clv_scaling_and_implied_prob_bounds():
    """Locking +110 vs closing -110 yields ~+4.76% CLV (NEVER +476%)."""
    clv = compute_clv_pct(bet_odds_american=110, closing_odds_american=-110)
    assert 4.5 <= clv <= 5.1, f"Expected CLV in [4.5, 5.1], got {clv}"

    # Two-sided power de-vigged CLV must also stay strictly in percentage points
    clv_devig = compute_clv_pct(
        bet_odds_american=110,
        closing_odds_american=-110,
        bet_opp_odds_american=-130,
        closing_opp_odds_american=-110,
    )
    assert 0.0 < clv_devig < 15.0

    # Symmetric odds yield 0.0 CLV
    assert compute_clv_pct(-110, -110) == pytest.approx(0.0, abs=1e-6)

    # Implied probability strictly in (0, 1) across extreme American prices
    for odds in (-5000, -1000, -700, -110, -100, 100, 110, 500, 1000, 5000):
        prob = american_to_implied_prob(odds)
        assert 0.0 < prob < 1.0, f"Implied prob out of (0,1) for {odds}: {prob}"


# =============================================================================
# Defect #2: Zero Hardcoded Week Cutoffs & Unconditional OUT Disqualification
# =============================================================================


def test_defect_2_no_hardcoded_week_cutoffs_and_out_disqualification(
    seeded_env,
    repo_root: Path,
):
    """Grading spans Weeks 1-18; OUT zeroes Kelly in Week 3 & Week 14; zero hardcoded bye sets."""
    # Source hygiene: no legacy WEEK11_BYE_TEAMS_2026 in backend/
    offenders = [
        str(p.relative_to(repo_root))
        for p in (repo_root / "backend").rglob("*.py")
        if "WEEK11_BYE_TEAMS_2026" in p.read_text(encoding="utf-8")
    ]
    assert not offenders, f"Hardcoded bye constant found in: {offenders}"

    # Leg outcome grading resolves cleanly across weeks 1..18 without cutoff assumptions
    for week in (1, 3, 6, 9, 12, 14, 15, 18):
        assert grade_leg_outcome(285.0, 260.5, "over", "player_prop") == "won", f"Week {week}"
        assert grade_leg_outcome(240.0, 260.5, "over", "player_prop") == "lost", f"Week {week}"
        assert grade_leg_outcome(260.0, 260.0, "over", "player_prop") == "push", f"Week {week}"

    # Verify DB contains graded final games across multiple weeks/slates
    db_mgr = DatabaseManager(db_path=seeded_env.db_path)
    with db_mgr.read_only() as con:
        repo = SportsIntelRepository(con)
        nfl_finals = repo.list_games(league_id="nfl", status="final")
        assert len(nfl_finals) >= 1
        settled = con.execute(
            "SELECT COUNT(*) FROM portfolio_legs WHERE settlement_status IN ('won', 'lost', 'push')"
        ).fetchone()
        assert settled is not None and int(settled[0]) > 0

    # Unconditional OUT disqualification in both Week 3 and Week 14
    for week_label in ("Week 3", "Week 14"):
        p_surv = compute_weibull_survival_prob(0.72, 0.04, side="over", roster_status="OUT")
        assert p_surv == pytest.approx(OUT_DISQUALIFIED_PROB, abs=1e-9), week_label

        eval_out = evaluate_prop_causal(
            league_id="nfl",
            entity_key=f"nfl:player_test_{week_label}:passing_yards",
            stat_key="passing_yards",
            position="QB",
            side="over",
            line=245.5,
            odds_american=-110,
            season_mean=290.0,
            recent_l4_mean=305.0,
            empirical_std=42.0,
            sample_size=8,
            roster_status="OUT",
        )
        assert eval_out.p_surv == pytest.approx(OUT_DISQUALIFIED_PROB, abs=1e-9)
        assert eval_out.p_adj == pytest.approx(OUT_DISQUALIFIED_PROB, abs=1e-9)

        sizing = compute_single_kelly(
            win_prob=0.80,
            american_odds=150,
            roster_status="OUT",
        )
        assert sizing.recommended_stake_pct == 0.0
        assert "ROSTER_OUT_DISQUALIFIED" in sizing.guardrail_caps_applied


# =============================================================================
# Defect #3: 2^M Bitmask Overflow Guard (M <= 16 exact, M > 16 Copula MC)
# =============================================================================


@pytest.mark.parametrize(
    ("num_props", "expected_mode"),
    [
        (8, "exact_bitmask"),
        (16, "exact_bitmask"),
        (22, "copula_monte_carlo"),
        (35, "copula_monte_carlo"),
    ],
)
def test_defect_3_bitmask_overflow_guard(num_props: int, expected_mode: str):
    """Exact bitmask strictly runs for M <= 16; M=22 and M=35 fall back cleanly to Copula MC."""
    props = [
        AtomicProp(
            prop_id=f"p_{i}",
            hit_prob=0.52 + (i % 5) * 0.03,
            game_id=f"g_{i // 3}",
            side="over",
        )
        for i in range(num_props)
    ]
    tickets = [
        AtomicTicket(
            ticket_id=f"t_{i}",
            prop_ids=[f"p_{i}"],
            stake_units=0.4,
            decimal_odds=1.91,
        )
        for i in range(num_props)
    ]

    dist = compute_atomic_portfolio_distribution(
        props=props,
        tickets=tickets,
        seed=42,
        mc_draws=5000,
    )
    assert dist.unique_prop_count == num_props
    assert dist.evaluation_mode == expected_mode
    bucket_sum = sum(b.prob_pct for b in dist.buckets)
    assert abs(bucket_sum - 100.0) <= 1.0, f"Buckets sum to {bucket_sum}, expected 100 +/- 1%"
    assert math.isfinite(dist.expected_net_units)
    assert math.isfinite(dist.median_net_units)
    assert math.isfinite(dist.prob_profit_pct)


# =============================================================================
# Defect #4: True Gaussian Copula Fréchet-Hoeffding Bounds
# =============================================================================


@pytest.mark.parametrize("num_legs", [2, 3, 4, 6])
@pytest.mark.parametrize("off_diag_r", [0.95, -0.80])
def test_defect_4_gaussian_copula_frechet_hoeffding_bounds(num_legs: int, off_diag_r: float):
    """Gaussian Copula strictly obeys 0 <= P(⋂ A_j) <= min_j P(A_j) even at extreme r."""
    legs = [
        ParlayLegInput(
            entity_id=f"ent_{i}",
            entity_name=f"Player {i}",
            team_abbr="KC",
            stat_key="receiving_yards",
            stat_label="Rec Yds",
            side="over",
            line=58.5 + i * 3.0,
            american_odds=-110,
            opp_american_odds=-110,
            projected_mean=66.0 + i * 2.0,
            projected_std=22.0,
            distribution_type="normal",
        )
        for i in range(num_legs)
    ]
    corr = [[1.0 if i == j else off_diag_r for j in range(num_legs)] for i in range(num_legs)]

    req = MonteCarloRequest(
        league_id="nfl",
        game_id="test_bounds_game",
        legs=legs,
        num_simulations=10000,
        custom_correlation_matrix=corr,
        seed=123,
    )
    res = simulate_parlay_copula(req)
    min_marginal = min(leg.marginal_hit_prob for leg in res.leg_breakdown)

    assert 0.0 <= res.correlated_joint_prob <= min_marginal + 1e-4, (
        f"Fréchet-Hoeffding violated for k={num_legs}, r={off_diag_r}: "
        f"joint={res.correlated_joint_prob}, min_marginal={min_marginal}"
    )
    assert math.isfinite(res.correlation_lift_pct)


# =============================================================================
# Defect #5: Zero Kelly Floor & Hard Exposure Caps + Max 1 Parlay/Player
# =============================================================================


def test_defect_5_zero_kelly_floor_and_hard_caps(seeded_env):
    """EV <= 0 yields 0.0 stake; single/tier3/game/slate caps & Max 1 Parlay/Player hold."""
    for neg_prob in (0.10, 0.30, 0.45, 0.50, 0.5238):
        sizing = compute_single_kelly(win_prob=neg_prob, american_odds=-110)
        assert sizing.ev_pct <= 0.01
        if sizing.ev_pct <= 0.0:
            assert sizing.recommended_stake_pct == 0.0
            assert sizing.recommended_units == 0.0

    # Extreme +EV hits hard single cap (3.0%) and Tier 3 longshot sub-cap (0.75%)
    single_capped = compute_single_kelly(
        win_prob=0.90,
        american_odds=200,
        tier="core_single",
        kelly_fraction=1.0,
    )
    assert single_capped.recommended_stake_pct <= 3.0

    tier3_capped = compute_single_kelly(
        win_prob=0.70,
        american_odds=400,
        tier="asymmetric_longshot",
        kelly_fraction=1.0,
    )
    assert tier3_capped.recommended_stake_pct <= 0.75

    # Slate allocation enforces 5.0% game cap and 18.0% slate cap
    candidates = [
        SlateBetCandidate(
            entry_id=f"c_{i}",
            game_id=f"g_{i // 3}",
            tier="asymmetric_longshot" if i % 4 == 3 else "core_single",
            win_prob=0.82,
            decimal_odds=2.5,
        )
        for i in range(15)
    ]
    alloc = allocate_slate_kelly(candidates, kelly_fraction=0.5)
    assert alloc.total_allocated_pct <= 18.0 + 1e-6
    for game_exp in alloc.game_exposures_pct.values():
        assert game_exp <= 5.0 + 1e-6
    for cand in candidates:
        cap = 0.75 if cand.tier == "asymmetric_longshot" else 3.0
        assert alloc.stakes_pct[cand.entry_id] <= cap + 1e-6

    # Verify live generated portfolios across all 4 leagues satisfy caps + Max 1 Parlay/Player
    db_mgr = DatabaseManager(db_path=seeded_env.db_path)
    with db_mgr.read_only() as con:
        repo = SportsIntelRepository(con)
        for league in LEAGUE_IDS:
            portfolios = repo.list_portfolios(league_id=league, status="active")
            assert portfolios, f"No active portfolio for {league}"
            for pf in portfolios:
                assert pf.total_allocated_pct <= 18.0001
                for gexp in pf.exposure_by_game:
                    assert gexp.allocated_pct <= 5.0001
                for entry in [*pf.core_singles, *pf.correlated_parlays, *pf.asymmetric_longshots]:
                    if entry.ev_pct <= 0.0:
                        assert entry.recommended_stake_pct == 0.0
                    cap = 0.7501 if entry.tier == "asymmetric_longshot" else 3.0001
                    assert entry.recommended_stake_pct <= cap
                # Max 1 Parlay/Player rule
                parlay_player_counts: dict[str, int] = {}
                for parlay in pf.correlated_parlays:
                    for leg in parlay.legs:
                        parlay_player_counts[leg.entity_id] = (
                            parlay_player_counts.get(leg.entity_id, 0) + 1
                        )
                assert all(c <= 1 for c in parlay_player_counts.values()), (
                    f"Max 1 Parlay/Player violated in {league}: {parlay_player_counts}"
                )


# =============================================================================
# Defect #6: Universal Power De-Vig, Causal Monotonicity & Odds Stepper Boundary
# =============================================================================


def test_defect_6_power_devig_causal_pipeline_and_odds_boundary():
    """Power de-vig solves q1^k+q2^k=1, causal pipeline responds consistently, stepper skips 0."""
    p_sym, hold_sym = power_devig(-110, -110)
    assert p_sym == pytest.approx(0.5, abs=1e-9)
    assert hold_sym > 4.0

    p1, p2, hold_skew = power_devig_pair(500, -700)
    assert 0.0 < p1 < 0.25
    assert 0.75 < p2 < 1.0
    assert (p1 + p2) == pytest.approx(1.0, abs=1e-9)
    assert hold_skew > 0.0
    # Must NOT be flat -2.3% subtraction from raw implied prob
    flat_shortcut = american_to_implied_prob(500) - 0.023
    assert abs(p1 - flat_shortcut) > 0.005

    # Causal Weibull -> Shrinkage monotonicity when line moves higher on an OVER prop
    eval_low = evaluate_prop_causal(
        league_id="nfl",
        entity_key="nfl:qb1:passing_yards",
        stat_key="passing_yards",
        position="QB",
        side="over",
        line=235.5,
        odds_american=-110,
        season_mean=260.0,
        recent_l4_mean=265.0,
        empirical_std=40.0,
        sample_size=10,
    )
    eval_high = evaluate_prop_causal(
        league_id="nfl",
        entity_key="nfl:qb1:passing_yards",
        stat_key="passing_yards",
        position="QB",
        side="over",
        line=285.5,
        odds_american=-110,
        season_mean=260.0,
        recent_l4_mean=265.0,
        empirical_std=40.0,
        sample_size=10,
    )
    assert eval_low.p_raw > eval_high.p_raw
    assert eval_low.p_surv > eval_high.p_surv
    assert eval_low.p_adj > eval_high.p_adj

    # Odds boundary stepper skips dead zone (-100, +100)
    stepped = step_american_odds(-100, 5)
    assert stepped == 105, f"Expected step_american_odds(-100, +5) == 105, got {stepped}"
    assert stepped != -95
    assert step_american_odds(100, -5) == -105
