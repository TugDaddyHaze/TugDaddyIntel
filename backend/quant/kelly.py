"""TugDaddyBets v2.0 Exact Fractional Kelly Sizing & Hard Portfolio Guardrails.

Remediates v1.9.0 Defect #5:
- STRICTLY returns 0.0 stake whenever EV <= 0, win_prob <= 0, or roster_status == "OUT"
  (NEVER imposes a non-zero 0.10u / 0.15u minimum floor on -EV or 0-EV plays).
- Enforces hard non-negotiable bankroll caps and reports all triggered guardrails:
  - Single play cap: <= 3.0% bankroll (Tier 3 Asymmetric Longshots <= 0.75% sub-cap).
  - Correlated per-game exposure cap: <= 5.0% bankroll (proportional scaling).
  - Total slate exposure cap: <= 18.0% bankroll (proportional scaling).
"""

from __future__ import annotations

import math
from dataclasses import dataclass

from backend.quant.calibration import american_to_decimal
from contracts.models import PortfolioTier, RosterStatus

DEFAULT_KELLY_FRACTION: float = 0.25
MAX_SINGLE_PLAY_PCT: float = 3.0
MAX_LONGSHOT_PCT: float = 0.75
MAX_GAME_EXPOSURE_PCT: float = 5.0
MAX_SLATE_EXPOSURE_PCT: float = 18.0


def _floor_4dp(value: float) -> float:
    """Round down safely to 4 decimal places so caps are never exceeded by rounding."""
    if not math.isfinite(value) or value <= 0.0:
        return 0.0
    return math.floor(value * 10000.0 + 1e-12) / 10000.0


@dataclass(frozen=True)
class KellySizingResult:
    """Single-bet Fractional Kelly sizing output with triggered guardrail audit trail."""

    ev_pct: float
    kelly_raw_pct: float
    recommended_stake_pct: float
    recommended_stake_dollars: float
    recommended_units: float
    guardrail_caps_applied: list[str]


@dataclass(frozen=True)
class SlateBetCandidate:
    """Single candidate entry submitted to slate-level correlated exposure allocation."""

    entry_id: str
    game_id: str
    tier: PortfolioTier
    win_prob: float
    decimal_odds: float
    roster_status: RosterStatus = "ACTIVE_VERIFIED"
    tier_budget_multiplier: float = 1.0


@dataclass(frozen=True)
class SlateKellyAllocation:
    """Portfolio-wide exposure-capped allocation across all entries and games."""

    stakes_pct: dict[str, float]
    units: dict[str, float]
    kelly_raw_pct: dict[str, float]
    caps_applied: dict[str, list[str]]
    game_exposures_pct: dict[str, float]
    total_allocated_pct: float


def compute_ev_pct(win_prob: float, decimal_odds: float) -> float:
    """Return expected value in percentage points: (p * decimal_odds - 1) * 100."""
    if not (math.isfinite(win_prob) and math.isfinite(decimal_odds)):
        return -100.0
    p = min(1.0, max(0.0, float(win_prob)))
    d = max(1.0, float(decimal_odds))
    return (p * d - 1.0) * 100.0


def compute_full_kelly_fraction(win_prob: float, decimal_odds: float) -> float:
    """Compute exact full Kelly fraction f* = max(0, (b*p - (1 - p)) / b) in [0.0, 1.0].

    Strictly returns 0.0 whenever EV <= 0.0 or inputs are non-finite/degenerate.
    """
    if not (math.isfinite(win_prob) and math.isfinite(decimal_odds)):
        return 0.0
    if win_prob <= 0.0 or win_prob >= 1.0 or decimal_odds <= 1.0:
        if win_prob >= 1.0 and decimal_odds > 1.0:
            return 1.0
        return 0.0
    b = decimal_odds - 1.0
    ev = win_prob * b - (1.0 - win_prob)
    if ev <= 0.0:
        return 0.0
    return min(1.0, max(0.0, ev / b))


def compute_single_kelly(
    win_prob: float,
    *,
    american_odds: int | None = None,
    decimal_odds: float | None = None,
    bankroll: float = 10000.0,
    kelly_fraction: float = DEFAULT_KELLY_FRACTION,
    tier: PortfolioTier = "core_single",
    roster_status: RosterStatus = "ACTIVE_VERIFIED",
    single_cap_pct: float = MAX_SINGLE_PLAY_PCT,
    longshot_cap_pct: float = MAX_LONGSHOT_PCT,
) -> KellySizingResult:
    """Compute exact Fractional Kelly stake for a single bet with hard guardrails.

    Unit convention: 1.0 unit == 1.0% of reference bankroll.
    Strictly returns 0.0 stake whenever EV <= 0 or roster_status == 'OUT'.
    """
    if decimal_odds is not None:
        dec = float(decimal_odds)
    elif american_odds is not None:
        dec = american_to_decimal(american_odds)
    else:
        msg = "Either american_odds or decimal_odds must be provided"
        raise ValueError(msg)

    safe_bankroll = max(0.0, float(bankroll)) if math.isfinite(bankroll) else 10000.0
    safe_kf = min(1.0, max(0.0, float(kelly_fraction))) if math.isfinite(kelly_fraction) else 0.25
    ev_pct = compute_ev_pct(win_prob, dec)

    if roster_status == "OUT":
        return KellySizingResult(
            ev_pct=round(ev_pct, 2),
            kelly_raw_pct=0.0,
            recommended_stake_pct=0.0,
            recommended_stake_dollars=0.0,
            recommended_units=0.0,
            guardrail_caps_applied=["ROSTER_OUT_DISQUALIFIED"],
        )

    full_kelly = compute_full_kelly_fraction(win_prob, dec)
    if ev_pct <= 0.0 or full_kelly <= 0.0 or safe_kf <= 0.0:
        return KellySizingResult(
            ev_pct=round(ev_pct, 2),
            kelly_raw_pct=0.0,
            recommended_stake_pct=0.0,
            recommended_stake_dollars=0.0,
            recommended_units=0.0,
            guardrail_caps_applied=["ZERO_STAKE_NON_POSITIVE_EV"],
        )

    kelly_raw_pct = full_kelly * 100.0
    stake_pct = kelly_raw_pct * safe_kf
    caps: list[str] = []

    effective_cap = (
        min(single_cap_pct, longshot_cap_pct) if tier == "asymmetric_longshot" else single_cap_pct
    )
    if stake_pct > effective_cap:
        stake_pct = effective_cap
        if tier == "asymmetric_longshot":
            caps.append(f"TIER3_LONGSHOT_CAP_{longshot_cap_pct:.2f}%")
        else:
            caps.append(f"SINGLE_PLAY_CAP_{single_cap_pct:.1f}%")

    stake_pct = min(effective_cap, _floor_4dp(stake_pct))
    units = stake_pct
    dollars = round(safe_bankroll * (stake_pct / 100.0), 2)

    return KellySizingResult(
        ev_pct=round(ev_pct, 2),
        kelly_raw_pct=round(kelly_raw_pct, 4),
        recommended_stake_pct=stake_pct,
        recommended_stake_dollars=dollars,
        recommended_units=units,
        guardrail_caps_applied=caps,
    )


def allocate_slate_kelly(
    candidates: list[SlateBetCandidate],
    *,
    kelly_fraction: float = DEFAULT_KELLY_FRACTION,
    max_single_pct: float = MAX_SINGLE_PLAY_PCT,
    max_longshot_pct: float = MAX_LONGSHOT_PCT,
    max_game_pct: float = MAX_GAME_EXPOSURE_PCT,
    max_slate_pct: float = MAX_SLATE_EXPOSURE_PCT,
) -> SlateKellyAllocation:
    """Allocate Fractional Kelly across a full slate honoring 3% / 0.75% / 5% / 18% hard caps.

    Never inflates any candidate above its single-play Kelly stake, strictly zeroes all
    EV <= 0 or OUT candidates, and applies proportional scaling on per-game (> 5%) and
    total-slate (> 18%) violations.
    """
    stakes: dict[str, float] = {}
    kelly_raw: dict[str, float] = {}
    caps: dict[str, list[str]] = {}
    game_to_entries: dict[str, list[str]] = {}

    # Pass 1: Individual play Kelly & single/longshot caps
    for cand in candidates:
        sizing = compute_single_kelly(
            win_prob=cand.win_prob,
            decimal_odds=cand.decimal_odds,
            kelly_fraction=kelly_fraction,
            tier=cand.tier,
            roster_status=cand.roster_status,
            single_cap_pct=max_single_pct,
            longshot_cap_pct=max_longshot_pct,
        )
        # Allow optional downward tier-budget shaping (<= 1.0) without ever inflating Kelly
        mult = min(1.0, max(0.0, float(cand.tier_budget_multiplier)))
        shaped_stake = _floor_4dp(sizing.recommended_stake_pct * mult)
        entry_caps = list(sizing.guardrail_caps_applied)
        if shaped_stake > 0.0 and mult < 0.9999:
            entry_caps.append("TIER_ALLOCATION_PROFILE_70_30")

        stakes[cand.entry_id] = shaped_stake
        kelly_raw[cand.entry_id] = sizing.kelly_raw_pct
        caps[cand.entry_id] = entry_caps
        game_to_entries.setdefault(cand.game_id, []).append(cand.entry_id)

    # Pass 2: Enforce hard per-game correlated exposure cap (<= 5.0%)
    for _game_id, entry_ids in game_to_entries.items():
        game_sum = sum(stakes[eid] for eid in entry_ids)
        if game_sum > max_game_pct:
            scale = max_game_pct / game_sum
            for eid in entry_ids:
                if stakes[eid] > 0.0:
                    stakes[eid] = _floor_4dp(stakes[eid] * scale)
                    tag = f"GAME_EXPOSURE_CAP_{max_game_pct:.1f}%"
                    if tag not in caps[eid]:
                        caps[eid].append(tag)

    # Pass 3: Enforce hard total slate exposure cap (<= 18.0%)
    total_sum = sum(stakes.values())
    if total_sum > max_slate_pct:
        scale = max_slate_pct / total_sum
        for eid in list(stakes.keys()):
            if stakes[eid] > 0.0:
                stakes[eid] = _floor_4dp(stakes[eid] * scale)
                tag = f"SLATE_EXPOSURE_CAP_{max_slate_pct:.1f}%"
                if tag not in caps[eid]:
                    caps[eid].append(tag)

    # Recompute exact per-game and total exposures after floor rounding
    game_exposures: dict[str, float] = {}
    for game_id, entry_ids in game_to_entries.items():
        g_exp = round(sum(stakes[eid] for eid in entry_ids), 4)
        game_exposures[game_id] = min(max_game_pct, g_exp)

    total_allocated = min(max_slate_pct, round(sum(stakes.values()), 4))
    units = {eid: round(val, 4) for eid, val in stakes.items()}

    return SlateKellyAllocation(
        stakes_pct=stakes,
        units=units,
        kelly_raw_pct=kelly_raw,
        caps_applied=caps,
        game_exposures_pct=game_exposures,
        total_allocated_pct=total_allocated,
    )
