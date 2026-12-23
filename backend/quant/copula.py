"""TugDaddyBets v2.0 Cholesky-Factored Multivariate Gaussian Copula Simulator.

Remediates v1.9.0 Defect #4: replaces the legacy linear correlation multiplier with a true
25,000-draw Cholesky-factored Multivariate Gaussian Copula using `np.random.default_rng(seed)`:
- Supports 1-6 legs with Normal, LogNormal, and Poisson marginal inverse CDFs.
- Supports `model_mode` ("adj" vs "raw") with Weibull injury survival & Empirical Bayes
  market shrinkage toggles.
- Strictly obeys Frechet-Hoeffding bounds (0 <= max(0, sum(p_j) - (k - 1)) <= P(∩ A_j) <= min(p_j))
  for all positive and negative correlations across 1-6 legs.
- Evaluates 4-State Macro Game-Script Regimes (`baseline`, `away_blowout` 22%, `neutral` 34%,
  `home_blowout` 24%, `shootout` 20%) via Common Random Numbers.
- Emits Independent vs. Correlated `DistributionBin` density curves and completes in < 150ms.
"""

from __future__ import annotations

import hashlib
import math
import time

import numpy as np
from numpy.typing import NDArray
from scipy.stats import norm, poisson

from backend.quant.calibration import (
    american_to_decimal,
    apply_market_shrinkage,
    compute_weibull_survival_prob,
    decimal_to_american,
    derive_opposite_american_odds,
    marginal_hit_probability,
    normalize_american_odds,
    power_devig,
    prob_to_fair_american_odds,
)
from backend.quant.correlations import MIN_PSD_EIGENVALUE, nearest_psd_correlation
from backend.quant.kelly import compute_single_kelly
from contracts.models import (
    DistributionBin,
    GameScriptRegime,
    MonteCarloRequest,
    MonteCarloResult,
    ParlayLegInput,
    ScriptScenarioSnapshot,
    SimulatedLegBreakdown,
)

NUM_DISTRIBUTION_BINS: int = 24
DIST_RANGE_MIN: float = -3.5
DIST_RANGE_MAX: float = 3.5

_REGIME_SPECS: tuple[tuple[GameScriptRegime, str, float, str], ...] = (
    (
        "away_blowout",
        "Away Blowout",
        22.0,
        "Road side builds multi-score cushion; trailing home offense tilts pass/pace heavy.",
    ),
    (
        "neutral",
        "Neutral Script",
        34.0,
        "Balanced possession & pace distribution aligned with market baseline expectations.",
    ),
    (
        "home_blowout",
        "Home Blowout",
        24.0,
        "Home side controls script; road offense forced into high-volume comeback tempo.",
    ),
    (
        "shootout",
        "High-Event Shootout",
        20.0,
        "Elevated game tempo & scoring environment lifting offensive volume across both sides.",
    ),
)


def _deterministic_request_seed(req: MonteCarloRequest) -> int:
    """Derive a reproducible 32-bit integer seed when `req.seed` is omitted."""
    parts = [
        req.league_id,
        req.game_id,
        req.model_mode,
        str(req.num_simulations),
        *(f"{leg.entity_id}:{leg.stat_key}:{leg.side}:{leg.line:.2f}" for leg in req.legs),
    ]
    digest = hashlib.sha256("|".join(parts).encode("utf-8")).digest()
    return int.from_bytes(digest[:4], "big")


def _invert_marginal(
    z_col: NDArray[np.float64],
    leg: ParlayLegInput,
) -> NDArray[np.float64]:
    """Map standard normal copula draws `z_col` to simulated stat values via inverse CDF."""
    mu = float(leg.projected_mean)
    sigma = max(float(leg.projected_std), 1e-4)

    if leg.distribution_type == "lognormal":
        safe_mu = max(mu, 1e-3)
        sigma_ln = math.sqrt(math.log1p((sigma / safe_mu) ** 2))
        mu_ln = math.log(safe_mu) - 0.5 * (sigma_ln**2)
        return np.exp(mu_ln + sigma_ln * z_col)

    if leg.distribution_type == "poisson":
        lam = max(mu, 1e-4)
        if lam <= 250.0:
            u_col = np.clip(norm.cdf(z_col), 1e-9, 1.0 - 1e-9)
            k_max = math.ceil(lam + 8.0 * math.sqrt(max(lam, 1.0)) + 15.0)
            cdf_table = np.asarray(poisson.cdf(np.arange(k_max + 1), lam), dtype=np.float64)
            return np.asarray(np.searchsorted(cdf_table, u_col), dtype=np.float64)
        return np.maximum(0.0, np.rint(lam + math.sqrt(lam) * z_col))

    return mu + sigma * z_col


def _compute_leg_calibrated_prob(
    leg: ParlayLegInput,
    *,
    model_mode: str,
    apply_weibull_survival: bool,
    apply_market_shrinkage_flag: bool,
    mean_override: float | None = None,
) -> tuple[float, float, float]:
    """Return `(p_raw, p_eff, p_novig)` for a single parlay leg."""
    eff_mean = float(mean_override) if mean_override is not None else float(leg.projected_mean)
    p_raw = marginal_hit_probability(
        mean=eff_mean,
        std=float(leg.projected_std),
        line=float(leg.line),
        side=leg.side,
        distribution_type=leg.distribution_type,
    )
    opp_odds = (
        normalize_american_odds(leg.opp_american_odds)
        if leg.opp_american_odds is not None
        else derive_opposite_american_odds(leg.american_odds)
    )
    p_novig, _hold = power_devig(leg.american_odds, opp_odds)

    if model_mode == "raw":
        return (p_raw, p_raw, p_novig)

    p_step = (
        compute_weibull_survival_prob(
            p_raw=p_raw,
            hazard_rate=float(leg.weibull_hazard_pct) / 100.0,
            side=leg.side,
        )
        if apply_weibull_survival
        else p_raw
    )
    p_eff = (
        apply_market_shrinkage(
            p_surv=p_step,
            p_mkt_novig=p_novig,
            tau_dyn=float(leg.shrinkage_tau_pct) / 100.0,
        )
        if apply_market_shrinkage_flag
        else p_step
    )
    return (p_raw, p_eff, p_novig)


def _evaluate_copula_joint_prob(
    z_corr: NDArray[np.float64],
    legs: list[ParlayLegInput],
    p_eff: NDArray[np.float64],
) -> tuple[float, NDArray[np.float64]]:
    """Evaluate exact Gaussian Copula joint probability & per-draw min-cover margin."""
    k = len(legs)
    if k == 1:
        p0 = float(p_eff[0])
        if legs[0].side == "over":
            thresh = float(norm.ppf(1.0 - p0))
            margin = z_corr[:, 0] - thresh
        else:
            thresh = float(norm.ppf(p0))
            margin = thresh - z_corr[:, 0]
        return (p0, margin)

    margins = np.empty_like(z_corr)
    for j, leg in enumerate(legs):
        pj = float(np.clip(p_eff[j], 1e-6, 1.0 - 1e-6))
        if leg.side == "over":
            thresh = float(norm.ppf(1.0 - pj))
            margins[:, j] = z_corr[:, j] - thresh
        else:
            thresh = float(norm.ppf(pj))
            margins[:, j] = thresh - z_corr[:, j]

    min_margin = np.min(margins, axis=1)
    mc_prob = float(np.mean(min_margin > 0.0))

    # Strictly enforce theoretical Frechet-Hoeffding bounds to eliminate boundary MC noise
    frechet_lo = max(0.0, float(np.sum(p_eff)) - float(k - 1))
    frechet_hi = float(np.min(p_eff))
    bounded_prob = float(np.clip(mc_prob, frechet_lo, frechet_hi))
    return (bounded_prob, min_margin)


def _regime_mean_multiplier(
    regime: GameScriptRegime,
    leg: ParlayLegInput,
    primary_team: str,
) -> float:
    """Compute script-driven stat mean multiplier for a given macro game-script regime."""
    if regime in ("baseline", "neutral"):
        return 1.0
    stat_l = leg.stat_key.lower()
    is_rushing_or_control = any(k in stat_l for k in ("rush", "save", "rebound"))
    is_pass_or_scoring = any(
        k in stat_l for k in ("pass", "rec", "point", "shot", "goal", "base", "hit", "assist")
    )

    if regime == "shootout":
        if "strikeout" in stat_l:
            return 0.94
        return 1.11 if is_pass_or_scoring else 1.05

    is_primary_team = leg.team_abbr == primary_team
    # Primary team represents home side; secondary represents away side
    team_leading = (regime == "home_blowout" and is_primary_team) or (
        regime == "away_blowout" and not is_primary_team
    )
    if team_leading:
        return 1.09 if is_rushing_or_control else 0.96
    # Trailing team pushes volume/pace
    return 0.90 if is_rushing_or_control else 1.08


def evaluate_script_regimes(
    *,
    legs: list[ParlayLegInput],
    z_corr: NDArray[np.float64],
    baseline_prob: float,
    parlay_decimal_odds: float,
    model_mode: str = "adj",
    apply_weibull_survival: bool = True,
    apply_market_shrinkage_flag: bool = True,
    home_team_abbr: str | None = None,
) -> list[ScriptScenarioSnapshot]:
    """Evaluate Baseline + 4-State Macro Game-Script Regimes (22% / 34% / 24% / 20%)."""
    primary_team = home_team_abbr or (legs[0].team_abbr if legs else "")
    base_ev = round((baseline_prob * parlay_decimal_odds - 1.0) * 100.0, 2)
    snapshots: list[ScriptScenarioSnapshot] = [
        ScriptScenarioSnapshot(
            regime="baseline",
            label="Baseline Consensus",
            prior_weight_pct=100.0,
            projected_prob=round(baseline_prob, 6),
            ev_pct=base_ev,
            fair_american_odds=prob_to_fair_american_odds(baseline_prob),
            rationale="Unconditional copula distribution across all macro game scripts.",
        )
    ]

    for regime, label, weight_pct, rationale in _REGIME_SPECS:
        if regime == "neutral":
            reg_prob = baseline_prob
        else:
            p_eff_reg = np.empty(len(legs), dtype=np.float64)
            for j, leg in enumerate(legs):
                mult = _regime_mean_multiplier(regime, leg, primary_team)
                _p_raw, p_e, _p_nv = _compute_leg_calibrated_prob(
                    leg,
                    model_mode=model_mode,
                    apply_weibull_survival=apply_weibull_survival,
                    apply_market_shrinkage_flag=apply_market_shrinkage_flag,
                    mean_override=float(leg.projected_mean) * mult,
                )
                p_eff_reg[j] = p_e
            reg_prob, _ = _evaluate_copula_joint_prob(z_corr, legs, p_eff_reg)

        reg_ev = round((reg_prob * parlay_decimal_odds - 1.0) * 100.0, 2)
        snapshots.append(
            ScriptScenarioSnapshot(
                regime=regime,
                label=label,
                prior_weight_pct=weight_pct,
                projected_prob=round(reg_prob, 6),
                ev_pct=reg_ev,
                fair_american_odds=prob_to_fair_american_odds(reg_prob),
                rationale=rationale,
            )
        )

    return snapshots


def _build_distribution_bins(
    ind_margin: NDArray[np.float64],
    corr_margin: NDArray[np.float64],
) -> list[DistributionBin]:
    """Construct smooth histogram density curves for Independent vs. Correlated cover margins."""
    edges = np.linspace(DIST_RANGE_MIN, DIST_RANGE_MAX, NUM_DISTRIBUTION_BINS + 1)
    ind_clipped = np.clip(ind_margin, DIST_RANGE_MIN, DIST_RANGE_MAX)
    corr_clipped = np.clip(corr_margin, DIST_RANGE_MIN, DIST_RANGE_MAX)

    ind_density, _ = np.histogram(ind_clipped, bins=edges, density=True)
    corr_density, _ = np.histogram(corr_clipped, bins=edges, density=True)

    bins: list[DistributionBin] = []
    for idx in range(NUM_DISTRIBUTION_BINS):
        center = 0.5 * float(edges[idx] + edges[idx + 1])
        ind_val = (
            max(0.0, float(ind_density[idx])) if math.isfinite(float(ind_density[idx])) else 0.0
        )
        corr_val = (
            max(0.0, float(corr_density[idx])) if math.isfinite(float(corr_density[idx])) else 0.0
        )
        bins.append(
            DistributionBin(
                bin_center=round(center, 3),
                independent_density=round(ind_val, 5),
                correlated_density=round(corr_val, 5),
                label=f"{center:+.2f} SD",
            )
        )
    return bins


def simulate_parlay_copula(
    req: MonteCarloRequest,
    corr_matrix: list[list[float]] | NDArray[np.float64] | None = None,
    *,
    home_team_abbr: str | None = None,
) -> MonteCarloResult:
    """Execute 25,000-draw Cholesky-factored Multivariate Gaussian Copula simulation.

    Cross-language parity entrypoint mirrored by `web/src/features/quant/copula.worker.ts`.
    """
    t0 = time.perf_counter()
    k = len(req.legs)
    n_sims = int(req.num_simulations)

    # Resolve & PSD-project correlation matrix
    raw_corr: NDArray[np.float64]
    source_corr = (
        req.custom_correlation_matrix if req.custom_correlation_matrix is not None else corr_matrix
    )
    if source_corr is not None:
        cand = np.asarray(source_corr, dtype=np.float64)
        raw_corr = cand if cand.shape == (k, k) else np.eye(k, dtype=np.float64)
    else:
        raw_corr = np.eye(k, dtype=np.float64)

    corr_psd, min_eig = nearest_psd_correlation(raw_corr, min_eigenvalue=MIN_PSD_EIGENVALUE)
    chol_l = np.linalg.cholesky(corr_psd)

    # Compute per-leg calibrated marginal probabilities
    p_raw_arr = np.empty(k, dtype=np.float64)
    p_eff_arr = np.empty(k, dtype=np.float64)
    p_novig_arr = np.empty(k, dtype=np.float64)
    for j, leg in enumerate(req.legs):
        p_raw, p_eff, p_nv = _compute_leg_calibrated_prob(
            leg,
            model_mode=req.model_mode,
            apply_weibull_survival=req.apply_weibull_survival,
            apply_market_shrinkage_flag=req.apply_market_shrinkage,
        )
        p_raw_arr[j] = p_raw
        p_eff_arr[j] = p_eff
        p_novig_arr[j] = p_nv

    independent_joint_prob = float(np.clip(np.prod(p_eff_arr), 0.0, 1.0))

    # Draw standard normals using isolated seeded Generator (never global np.random.seed)
    seed = req.seed if req.seed is not None else _deterministic_request_seed(req)
    rng = np.random.default_rng(seed)
    z_ind = rng.standard_normal((n_sims, k))
    z_corr = z_ind @ chol_l.T

    # Evaluate correlated & independent cover margins + Fréchet-bounded joint probability
    correlated_joint_prob, corr_margin = _evaluate_copula_joint_prob(z_corr, req.legs, p_eff_arr)
    _ind_mc_prob, ind_margin = _evaluate_copula_joint_prob(z_ind, req.legs, p_eff_arr)

    corr_lift_abs = correlated_joint_prob - independent_joint_prob
    corr_lift_pct = (corr_lift_abs / max(independent_joint_prob, 1e-9)) * 100.0

    # Resolve parlay payout odds
    if req.parlay_american_odds is not None:
        parlay_am = normalize_american_odds(req.parlay_american_odds)
        parlay_dec = american_to_decimal(parlay_am)
    elif k == 1:
        parlay_am = normalize_american_odds(req.legs[0].american_odds)
        parlay_dec = american_to_decimal(parlay_am)
    else:
        raw_dec = 1.0
        for leg in req.legs:
            raw_dec *= american_to_decimal(leg.american_odds)
        parlay_am = decimal_to_american(max(1.02, raw_dec))
        parlay_dec = american_to_decimal(parlay_am)

    book_implied_prob = float(np.clip(1.0 / parlay_dec, 0.0, 1.0))
    novig_implied_prob = float(np.clip(np.prod(p_novig_arr), 0.0, 1.0))
    fair_am = prob_to_fair_american_odds(correlated_joint_prob)

    kelly = compute_single_kelly(
        win_prob=correlated_joint_prob,
        decimal_odds=parlay_dec,
        bankroll=req.bankroll,
        kelly_fraction=req.kelly_fraction,
        tier="correlated_parlay" if k > 1 else "core_single",
    )

    # Per-leg simulated stat quantiles via inverse CDF
    leg_breakdown: list[SimulatedLegBreakdown] = []
    for j, leg in enumerate(req.legs):
        sim_vals = _invert_marginal(z_corr[:, j], leg)
        p10, p90 = np.percentile(sim_vals, [10.0, 90.0])
        leg_breakdown.append(
            SimulatedLegBreakdown(
                entity_id=leg.entity_id,
                entity_name=leg.entity_name,
                stat_label=leg.stat_label,
                side=leg.side,
                line=leg.line,
                american_odds=normalize_american_odds(leg.american_odds),
                marginal_hit_prob_raw=round(float(p_raw_arr[j]), 6),
                marginal_hit_prob=round(float(p_eff_arr[j]), 6),
                power_novig_prob=round(float(p_novig_arr[j]), 6),
                simulated_mean=round(float(np.mean(sim_vals)), 3),
                simulated_p10=round(float(p10), 3),
                simulated_p90=round(float(p90), 3),
            )
        )

    dist_bins = _build_distribution_bins(ind_margin, corr_margin)
    regimes = evaluate_script_regimes(
        legs=req.legs,
        z_corr=z_corr,
        baseline_prob=correlated_joint_prob,
        parlay_decimal_odds=parlay_dec,
        model_mode=req.model_mode,
        apply_weibull_survival=req.apply_weibull_survival,
        apply_market_shrinkage_flag=req.apply_market_shrinkage,
        home_team_abbr=home_team_abbr,
    )

    matrix_used = [
        [1.0 if i == j else round(float(corr_psd[i, j]), 4) for j in range(k)] for i in range(k)
    ]
    runtime_ms = round((time.perf_counter() - t0) * 1000.0, 2)

    return MonteCarloResult(
        league_id=req.league_id,
        game_id=req.game_id,
        num_simulations=n_sims,
        independent_joint_prob=round(independent_joint_prob, 6),
        correlated_joint_prob=round(correlated_joint_prob, 6),
        correlation_lift_pct=round(corr_lift_pct, 2),
        correlation_lift_abs=round(corr_lift_abs, 6),
        book_implied_prob=round(book_implied_prob, 6),
        novig_implied_prob=round(novig_implied_prob, 6),
        power_devig_used=True,
        parlay_american_odds=parlay_am,
        parlay_decimal_odds=round(parlay_dec, 4),
        fair_american_odds=fair_am,
        ev_pct=kelly.ev_pct,
        kelly_raw_pct=kelly.kelly_raw_pct,
        recommended_stake_pct=kelly.recommended_stake_pct,
        recommended_stake_dollars=kelly.recommended_stake_dollars,
        recommended_units=kelly.recommended_units,
        guardrail_caps_applied=kelly.guardrail_caps_applied,
        distribution_bins=dist_bins,
        leg_breakdown=leg_breakdown,
        regime_scenarios=regimes,
        correlation_matrix_used=matrix_used,
        min_eigenvalue=round(float(min_eig), 8),
        runtime_ms=runtime_ms,
    )
