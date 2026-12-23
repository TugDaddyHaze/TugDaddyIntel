"""TugDaddyBets v2.0 Exact 2^M Atomic Bitmask Portfolio Convolution + Copula Fallback.

Computes cross-ticket portfolio payoff distributions across the 8 canonical TugDaddyBets
net-unit outcome buckets (`<-4u`, `-4u..-1u`, `-1u..+1u`, `+1u..+4u`, `+4u..+7u`,
`+7u..+10u`, `+10u..+14u`, `+14u+`).

Remediates v1.9.0 Defect #3 (32-bit bitmask shift overflow & exponential hang):
- Strictly guards exact 2^M bitmask enumeration to `M <= 16` (`evaluation_mode="exact_bitmask"`).
- Automatically switches to 25,000-draw Correlated Gaussian Copula Monte Carlo
  (`evaluation_mode="copula_monte_carlo"`) whenever `M > 16`.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Literal

import numpy as np
from numpy.typing import NDArray
from scipy.stats import norm

from backend.quant.calibration import american_to_decimal
from backend.quant.correlations import nearest_psd_correlation
from contracts.models import (
    AtomicDistributionBucket,
    AtomicPortfolioDistribution,
    BetSide,
    PortfolioEntry,
)

EXACT_BITMASK_MAX_PROPS: int = 16
MONTE_CARLO_FALLBACK_DRAWS: int = 25000

BucketZone = Literal["miss", "even", "hit", "jackpot"]

# Canonical 8 TugDaddyBets net-unit buckets (finite bounds for JSON hygiene)
_CANONICAL_BUCKETS: tuple[tuple[str, float, float, BucketZone], ...] = (
    ("<-4u", -100.0, -4.0, "miss"),
    ("-4u..-1u", -4.0, -1.0, "miss"),
    ("-1u..+1u", -1.0, 1.0, "even"),
    ("+1u..+4u", 1.0, 4.0, "hit"),
    ("+4u..+7u", 4.0, 7.0, "hit"),
    ("+7u..+10u", 7.0, 10.0, "hit"),
    ("+10u..+14u", 10.0, 14.0, "jackpot"),
    ("+14u+", 14.0, 100.0, "jackpot"),
)


@dataclass(frozen=True)
class AtomicProp:
    """Single unique underlying prop leg participating in one or more tickets."""

    prop_id: str
    hit_prob: float
    game_id: str = ""
    side: BetSide = "over"


@dataclass(frozen=True)
class AtomicTicket:
    """Single portfolio ticket (straight bet or parlay) referencing atomic prop IDs."""

    ticket_id: str
    prop_ids: list[str]
    stake_units: float
    decimal_odds: float


def _build_buckets_from_distribution(
    net_units: NDArray[np.float64],
    weights: NDArray[np.float64],
    total_staked: float,
    max_net_units: float,
) -> list[AtomicDistributionBucket]:
    """Bin a weighted net-unit payoff distribution into the 8 TugDaddyBets buckets."""
    raw_pcts: list[float] = []
    for idx, (_label, lo, hi, _zone) in enumerate(_CANONICAL_BUCKETS):
        if idx == 0:
            mask = net_units < hi
        elif idx == len(_CANONICAL_BUCKETS) - 1:
            mask = net_units >= lo
        else:
            mask = (net_units >= lo) & (net_units < hi)
        prob_pct = float(np.sum(weights[mask])) * 100.0
        raw_pcts.append(max(0.0, prob_pct) if math.isfinite(prob_pct) else 0.0)

    total_pct = sum(raw_pcts)
    if total_pct > 0.0:
        scaled = [round(p * (100.0 / total_pct), 2) for p in raw_pcts]
    else:
        scaled = [0.0, 0.0, 100.0, 0.0, 0.0, 0.0, 0.0, 0.0]

    # Reconcile rounding residual strictly onto the largest bucket so sum == 100.00%
    residual = round(100.0 - sum(scaled), 2)
    if abs(residual) > 1e-6:
        max_idx = max(range(len(scaled)), key=lambda i: scaled[i])
        scaled[max_idx] = round(min(100.0, max(0.0, scaled[max_idx] + residual)), 2)

    low_bound = round(min(-10.0, -max(total_staked, 4.0) - 2.0), 2)
    high_bound = round(max(20.0, max_net_units + 2.0), 2)

    buckets: list[AtomicDistributionBucket] = []
    for idx, (label, lo, hi, zone) in enumerate(_CANONICAL_BUCKETS):
        eff_lo = low_bound if idx == 0 else lo
        eff_hi = high_bound if idx == len(_CANONICAL_BUCKETS) - 1 else hi
        buckets.append(
            AtomicDistributionBucket(
                label=label,
                lo_units=eff_lo,
                hi_units=eff_hi,
                zone=zone,
                prob_pct=scaled[idx],
            )
        )
    return buckets


def _weighted_median(values: NDArray[np.float64], weights: NDArray[np.float64]) -> float:
    """Compute exact weighted median for discrete state distributions."""
    if values.size == 0:
        return 0.0
    order = np.argsort(values)
    sorted_vals = values[order]
    sorted_weights = weights[order]
    cdf = np.cumsum(sorted_weights)
    idx = int(np.searchsorted(cdf, 0.5))
    idx = min(max(idx, 0), int(sorted_vals.size) - 1)
    return float(sorted_vals[idx])


def _default_block_correlation(props: list[AtomicProp]) -> NDArray[np.float64]:
    """Build a gentle same-game block correlation matrix when no explicit matrix is given."""
    m = len(props)
    mat = np.eye(m, dtype=np.float64)
    for i in range(m):
        for j in range(i + 1, m):
            if props[i].game_id and props[i].game_id == props[j].game_id:
                same_dir = props[i].side == props[j].side
                val = 0.18 if same_dir else -0.10
                mat[i, j] = val
                mat[j, i] = val
    psd, _ = nearest_psd_correlation(mat)
    return psd


def compute_atomic_portfolio_distribution(
    props: list[AtomicProp],
    tickets: list[AtomicTicket],
    *,
    corr_matrix: list[list[float]] | NDArray[np.float64] | None = None,
    seed: int = 42,
    max_exact_props: int = EXACT_BITMASK_MAX_PROPS,
    mc_draws: int = MONTE_CARLO_FALLBACK_DRAWS,
) -> AtomicPortfolioDistribution:
    """Compute exact 2^M bitmask (M <= 16) or 25k Gaussian Copula (M > 16) portfolio distribution.

    Hard guard: `effective_max_exact` is strictly capped at `EXACT_BITMASK_MAX_PROPS` (16) so
    exact bitmask shifts NEVER exceed 16 bits and can NEVER overflow 32-bit integers or stall.
    """
    # Deduplicate unique atomic props preserving order
    unique_map: dict[str, AtomicProp] = {}
    for prop in props:
        if prop.prop_id not in unique_map:
            unique_map[prop.prop_id] = prop
    unique_props = list(unique_map.values())
    prop_index: dict[str, int] = {p.prop_id: idx for idx, p in enumerate(unique_props)}

    # Keep only tickets referencing valid props with positive stakes
    active_tickets: list[tuple[list[int], float, float]] = []
    prop_ticket_counts: dict[str, int] = {}
    for ticket in tickets:
        if not math.isfinite(ticket.stake_units) or ticket.stake_units <= 0.0:
            continue
        if not math.isfinite(ticket.decimal_odds) or ticket.decimal_odds <= 1.0:
            continue
        idx_list = [prop_index[pid] for pid in ticket.prop_ids if pid in prop_index]
        if not idx_list:
            continue
        # Deduplicate leg indices within a single ticket
        dedup_idx = list(dict.fromkeys(idx_list))
        active_tickets.append((dedup_idx, float(ticket.stake_units), float(ticket.decimal_odds)))
        for pid in dict.fromkeys(ticket.prop_ids):
            if pid in prop_index:
                prop_ticket_counts[pid] = prop_ticket_counts.get(pid, 0) + 1

    m = len(unique_props)
    shared_legs_count = sum(1 for c in prop_ticket_counts.values() if c >= 2)
    total_staked = round(sum(stake for _, stake, _ in active_tickets), 4)

    if m == 0 or not active_tickets or total_staked <= 0.0:
        empty_buckets = _build_buckets_from_distribution(
            net_units=np.array([0.0], dtype=np.float64),
            weights=np.array([1.0], dtype=np.float64),
            total_staked=0.0,
            max_net_units=0.0,
        )
        return AtomicPortfolioDistribution(
            unique_prop_count=m,
            num_states=1,
            evaluation_mode="exact_bitmask",
            shared_legs_count=shared_legs_count,
            total_staked_units=0.0,
            expected_net_units=0.0,
            median_net_units=0.0,
            max_net_units=0.0,
            prob_profit_pct=0.0,
            prob_strong_pct=0.0,
            buckets=empty_buckets,
        )

    p_arr = np.clip(
        np.array(
            [p.hit_prob if math.isfinite(p.hit_prob) else 0.5 for p in unique_props],
            dtype=np.float64,
        ),
        1e-6,
        1.0 - 1e-6,
    )
    theoretical_max_net = sum(stake * (dec - 1.0) for _, stake, dec in active_tickets)
    effective_max_exact = min(EXACT_BITMASK_MAX_PROPS, max(1, int(max_exact_props)))

    evaluation_mode: Literal["exact_bitmask", "copula_monte_carlo"]
    net_units: NDArray[np.float64]
    weights: NDArray[np.float64]
    num_states: int

    if m <= effective_max_exact:
        # Path A: Exact 2^M Bitmask Enumeration (strictly M <= 16 -> at most 65,536 states)
        evaluation_mode = "exact_bitmask"
        num_states = 1 << m
        states = np.arange(num_states, dtype=np.int32)
        bit_positions = np.arange(m, dtype=np.int32)
        bits = ((states[:, None] >> bit_positions[None, :]) & 1).astype(np.bool_)

        # Exact product of marginal Bernoulli probabilities across all 2^M atomic states
        state_probs = np.prod(np.where(bits, p_arr[None, :], 1.0 - p_arr[None, :]), axis=1)
        prob_sum = float(np.sum(state_probs))
        weights = state_probs / max(prob_sum, 1e-12)

        net_units = np.full(num_states, -total_staked, dtype=np.float64)
        for idx_list, stake, dec in active_tickets:
            ticket_mask = 0
            for idx in idx_list:
                ticket_mask |= 1 << idx
            hits = (states & ticket_mask) == ticket_mask
            net_units[hits] += stake * dec

        median_net = _weighted_median(net_units, weights)
    else:
        # Path B: Overflow-Safe 25,000-Draw Correlated Gaussian Copula Monte Carlo (M > 16)
        evaluation_mode = "copula_monte_carlo"
        num_states = max(1000, int(mc_draws))
        if corr_matrix is not None:
            cand = np.asarray(corr_matrix, dtype=np.float64)
            corr_psd, _ = (
                nearest_psd_correlation(cand)
                if cand.shape == (m, m)
                else (_default_block_correlation(unique_props), 1.0)
            )
        else:
            corr_psd = _default_block_correlation(unique_props)

        chol_l = np.linalg.cholesky(corr_psd)
        rng = np.random.default_rng(seed)
        z_corr = rng.standard_normal((num_states, m)) @ chol_l.T
        thresholds = np.asarray(norm.ppf(1.0 - p_arr), dtype=np.float64)
        hits_matrix = z_corr > thresholds[None, :]

        net_units = np.full(num_states, -total_staked, dtype=np.float64)
        for idx_list, stake, dec in active_tickets:
            if len(idx_list) == 1:
                ticket_hits = hits_matrix[:, idx_list[0]]
            else:
                ticket_hits = np.all(hits_matrix[:, idx_list], axis=1)
            net_units[ticket_hits] += stake * dec

        weights = np.full(num_states, 1.0 / float(num_states), dtype=np.float64)
        median_net = float(np.median(net_units))

    expected_net = float(np.sum(net_units * weights))
    max_net = max(float(np.max(net_units)), theoretical_max_net)
    prob_profit_pct = min(100.0, max(0.0, float(np.sum(weights[net_units > 0.0])) * 100.0))
    prob_strong_pct = min(100.0, max(0.0, float(np.sum(weights[net_units >= 4.0])) * 100.0))
    buckets = _build_buckets_from_distribution(
        net_units=net_units,
        weights=weights,
        total_staked=total_staked,
        max_net_units=max_net,
    )

    return AtomicPortfolioDistribution(
        unique_prop_count=m,
        num_states=num_states,
        evaluation_mode=evaluation_mode,
        shared_legs_count=shared_legs_count,
        total_staked_units=round(total_staked, 4),
        expected_net_units=round(expected_net, 4),
        median_net_units=round(median_net, 4),
        max_net_units=round(max_net, 4),
        prob_profit_pct=round(prob_profit_pct, 2),
        prob_strong_pct=round(prob_strong_pct, 2),
        buckets=buckets,
    )


def compute_portfolio_atomic_distribution(
    entries: list[PortfolioEntry],
    *,
    seed: int = 42,
    max_exact_props: int = EXACT_BITMASK_MAX_PROPS,
    mc_draws: int = MONTE_CARLO_FALLBACK_DRAWS,
) -> AtomicPortfolioDistribution:
    """Build atomic props and tickets from `PortfolioEntry` items and convolve payoff outcomes."""
    props: list[AtomicProp] = []
    seen_ids: set[str] = set()
    tickets: list[AtomicTicket] = []

    for entry in entries:
        if entry.recommended_units <= 0.0 or not entry.legs:
            continue
        ticket_prop_ids: list[str] = []
        for leg in entry.legs:
            prop_id = (
                f"{leg.game_id}:{leg.entity_id}:{leg.stat_key}:{leg.side}:{round(leg.line, 2):.2f}"
            )
            ticket_prop_ids.append(prop_id)
            if prop_id not in seen_ids:
                seen_ids.add(prop_id)
                props.append(
                    AtomicProp(
                        prop_id=prop_id,
                        hit_prob=float(leg.model_prob),
                        game_id=leg.game_id,
                        side=leg.side,
                    )
                )
        tickets.append(
            AtomicTicket(
                ticket_id=entry.entry_id,
                prop_ids=ticket_prop_ids,
                stake_units=float(entry.recommended_units),
                decimal_odds=american_to_decimal(entry.entry_american_odds),
            )
        )

    return compute_atomic_portfolio_distribution(
        props=props,
        tickets=tickets,
        seed=seed,
        max_exact_props=max_exact_props,
        mc_draws=mc_draws,
    )
