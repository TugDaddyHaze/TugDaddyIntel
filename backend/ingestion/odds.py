"""Pluggable sportsbook odds providers and exact Power De-Vigging math.

Implements:
- Exact Power De-Vigging solving ``q1^k + q2^k = 1`` via 40-step bisection,
  returning decimal probabilities strictly in ``[0.0, 1.0]``.
- ``OddsProvider`` abstract base class.
- ``TheOddsAPIProvider`` using optional ``ODDS_API_KEY`` (never logged).
- ``SyntheticMarketMakerProvider`` generating deterministic, realistic spreads,
  totals, moneylines, and player props with 4.5%-5.5% vig and open/current/closing
  line movement across NFL, NBA, MLB, and NHL.
"""

from __future__ import annotations

import logging
import math
import os
from abc import ABC, abstractmethod
from collections.abc import Mapping, Sequence
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
import numpy as np

from backend.db.repository import PlayerRecord
from contracts.models import BetSide, LeagueId, NormalizedGame, OddsSnapshot

logger = logging.getLogger(__name__)

_ODDS_API_SPORT_KEYS: dict[LeagueId, str] = {
    "nfl": "americanfootball_nfl",
    "nba": "basketball_nba",
    "mlb": "baseball_mlb",
    "nhl": "icehockey_nhl",
}


# =============================================================================
# Canonical Odds Conversions & Exact Power De-Vigging (q1^k + q2^k = 1)
# =============================================================================


def american_to_decimal(odds: int) -> float:
    """Convert valid American odds (<= -100 or >= +100) to decimal odds (> 1.0)."""
    if -100 < odds < 100:
        msg = f"Invalid American odds inside (-100, +100) dead zone: {odds}"
        raise ValueError(msg)
    if odds >= 100:
        return 1.0 + (odds / 100.0)
    return 1.0 + (100.0 / abs(odds))


def american_to_implied_prob(odds: int) -> float:
    """Convert American odds to raw implied decimal probability strictly in (0.0, 1.0)."""
    dec = american_to_decimal(odds)
    prob = 1.0 / dec
    return min(1.0, max(0.0, prob))


def decimal_to_american(decimal_odds: float) -> int:
    """Convert decimal odds (> 1.0) to nearest valid American integer odds."""
    if not math.isfinite(decimal_odds) or decimal_odds <= 1.001:
        return -10000
    if decimal_odds >= 2.0:
        return max(100, round((decimal_odds - 1.0) * 100.0))
    return min(-100, -round(100.0 / (decimal_odds - 1.0)))


def prob_to_american(prob: float) -> int:
    """Convert a decimal probability in (0, 1) to valid American odds."""
    clamped = min(0.985, max(0.015, prob))
    return decimal_to_american(1.0 / clamped)


def step_american_odds(odds: int, delta: int) -> int:
    """Shift American odds by ``delta`` ticks while cleanly skipping (-100, +100)."""
    if -100 < odds < 100:
        msg = f"Invalid American odds inside (-100, +100) dead zone: {odds}"
        raise ValueError(msg)
    idx = (odds - 100) if odds >= 100 else (odds + 100)
    new_idx = idx + delta
    if new_idx > 0:
        return 100 + new_idx
    if new_idx < 0:
        return -100 + new_idx
    return 100 if delta > 0 else -100


def power_devig_pair(
    odds1: int,
    odds2: int,
    *,
    iterations: int = 40,
) -> tuple[float, float, float]:
    """Solve ``q1^k + q2^k = 1`` via 40-step bisection.

    Returns ``(p1_novig, p2_novig, overround)`` where ``p1_novig`` and ``p2_novig``
    are decimal probabilities strictly in ``[0.0, 1.0]`` summing to ``1.0`` and
    ``overround`` is ``max(0.0, q1 + q2 - 1.0)`` clamped to ``[0.0, 0.30]``.
    """
    q1 = american_to_implied_prob(odds1)
    q2 = american_to_implied_prob(odds2)
    raw_sum = q1 + q2
    overround = min(0.30, max(0.0, raw_sum - 1.0))

    if abs(raw_sum - 1.0) <= 1e-12:
        return (min(1.0, max(0.0, q1)), min(1.0, max(0.0, q2)), 0.0)

    if raw_sum > 1.0:
        lo = 1.0
        hi = 2.0
        while (q1**hi + q2**hi) > 1.0 and hi < 256.0:
            hi *= 2.0
    else:
        lo = 0.01
        hi = 1.0

    for _ in range(iterations):
        mid = 0.5 * (lo + hi)
        val = (q1**mid) + (q2**mid)
        if val > 1.0:
            lo = mid
        else:
            hi = mid

    k = 0.5 * (lo + hi)
    p1 = q1**k
    p2 = q2**k
    total = p1 + p2
    if total > 0.0:
        p1 /= total
        p2 /= total
    p1 = min(1.0, max(0.0, p1))
    p2 = min(1.0, max(0.0, 1.0 - p1))
    return (p1, p2, overround)


def power_devig(
    odds1: int,
    odds2: int,
    *,
    iterations: int = 40,
) -> tuple[float, float]:
    """Return ``(p1_novig_decimal, vig_hold_pct)`` from exact Power De-Vigging."""
    p1, _p2, overround = power_devig_pair(odds1, odds2, iterations=iterations)
    return (p1, round(overround * 100.0, 4))


def price_two_way_market(
    true_prob_1: float,
    *,
    target_overround: float = 0.048,
) -> tuple[int, int, float, float, float]:
    """Price a two-way sportsbook market with target vig in [0.045, 0.055].

    Uses inverse power vig (``p1^(1/k) + p2^(1/k) = 1 + target_overround``), rounds
    to realistic American odds, fine-tunes integer rounding so realized overround
    stays tightly within ``[0.045, 0.055]``, and returns:
    ``(odds1, odds2, p1_novig, p2_novig, realized_overround)``.
    """
    p1_true = min(0.82, max(0.18, true_prob_1))
    p2_true = 1.0 - p1_true
    target_sum = 1.0 + min(0.054, max(0.046, target_overround))

    # Solve p1^alpha + p2^alpha = target_sum where alpha = 1/k in (0, 1)
    lo, hi = 0.10, 1.0
    for _ in range(40):
        mid = 0.5 * (lo + hi)
        if (p1_true**mid) + (p2_true**mid) > target_sum:
            lo = mid
        else:
            hi = mid
    alpha = 0.5 * (lo + hi)
    q1 = p1_true**alpha
    q2 = p2_true**alpha
    odds1 = prob_to_american(q1)
    odds2 = prob_to_american(q2)

    # Fine-tune 1 tick at a time if integer rounding pushed overround outside [0.045, 0.055]
    for _ in range(12):
        ov = american_to_implied_prob(odds1) + american_to_implied_prob(odds2) - 1.0
        if 0.045 <= ov <= 0.055:
            break
        if ov < 0.045:
            odds1 = step_american_odds(odds1, -1)
            odds2 = step_american_odds(odds2, -1)
        else:
            odds1 = step_american_odds(odds1, 1)
            odds2 = step_american_odds(odds2, 1)

    p1_nv, p2_nv, realized_ov = power_devig_pair(odds1, odds2)
    return (odds1, odds2, p1_nv, p2_nv, realized_ov)


# =============================================================================
# OddsProvider Abstraction
# =============================================================================


class OddsProvider(ABC):
    """Abstract sportsbook odds provider interface."""

    @property
    @abstractmethod
    def is_live(self) -> bool:
        """Whether this provider queries a live external sportsbook API."""

    @abstractmethod
    def fetch_odds(
        self,
        *,
        league_id: LeagueId,
        games: Sequence[NormalizedGame],
        players: Sequence[PlayerRecord],
        player_baselines: Mapping[str, Mapping[str, float]] | None = None,
        team_ratings: Mapping[str, float] | None = None,
        seed: int = 42,
    ) -> list[OddsSnapshot]:
        """Generate or fetch normalized, Power De-Vigged odds snapshots."""


# =============================================================================
# Synthetic Market Maker (Zero-Key Deterministic Provider)
# =============================================================================

_PROP_SPEC_BY_LEAGUE_POS: dict[LeagueId, dict[str, tuple[tuple[str, float, float], ...]]] = {
    "nfl": {
        "QB": (
            ("passing_yards", 248.5, 42.0),
            ("passing_tds", 1.5, 0.75),
            ("passing_attempts", 33.5, 4.5),
        ),
        "RB": (
            ("rushing_yards", 68.5, 22.0),
            ("receiving_yards", 21.5, 11.0),
        ),
        "WR": (
            ("receiving_yards", 64.5, 21.0),
            ("receptions", 5.5, 1.8),
        ),
        "TE": (
            ("receiving_yards", 49.5, 16.0),
            ("receptions", 4.5, 1.5),
        ),
    },
    "nba": {
        "PG": (("points", 23.5, 5.5), ("assists", 7.5, 2.2), ("threes_made", 2.5, 1.1)),
        "SG": (("points", 21.5, 5.2), ("threes_made", 2.5, 1.1), ("rebounds", 4.5, 1.5)),
        "SF": (("points", 19.5, 4.8), ("rebounds", 6.5, 1.8), ("threes_made", 2.5, 1.0)),
        "PF": (("points", 18.5, 4.8), ("rebounds", 8.5, 2.2), ("assists", 3.5, 1.3)),
        "C": (("points", 20.5, 5.0), ("rebounds", 10.5, 2.4), ("assists", 4.5, 1.8)),
    },
    "mlb": {
        "SP": (("pitcher_strikeouts", 6.5, 1.8), ("earned_runs", 2.5, 1.1)),
        "DH": (("total_bases", 1.5, 0.9), ("hits", 1.5, 0.65)),
        "OF": (("total_bases", 1.5, 0.9), ("hits", 1.5, 0.65)),
        "SS": (("total_bases", 1.5, 0.85), ("hits", 1.5, 0.65)),
        "1B": (("total_bases", 1.5, 0.9), ("hits", 1.5, 0.65)),
        "3B": (("total_bases", 1.5, 0.85), ("hits", 1.5, 0.65)),
        "2B": (("total_bases", 1.5, 0.80), ("hits", 0.5, 0.55)),
    },
    "nhl": {
        "C": (("shots_on_goal", 3.5, 1.2), ("goals", 0.5, 0.5), ("assists", 0.5, 0.55)),
        "LW": (("shots_on_goal", 3.5, 1.15), ("goals", 0.5, 0.48)),
        "RW": (("shots_on_goal", 3.5, 1.15), ("goals", 0.5, 0.48)),
        "D": (("shots_on_goal", 2.5, 1.0), ("assists", 0.5, 0.5)),
        "G": (("saves", 27.5, 4.5),),
    },
}

_LEAGUE_DEFAULT_TOTAL: dict[LeagueId, float] = {
    "nfl": 46.5,
    "nba": 225.5,
    "mlb": 8.5,
    "nhl": 6.5,
}


def _round_half_point(val: float, minimum: float = 0.5) -> float:
    """Snap a numeric line to realistic `.5` sportsbook increments."""
    snapped = math.floor(val) + 0.5
    return max(minimum, snapped)


def _league_seed_offset(league_id: LeagueId) -> int:
    return {"nfl": 101, "nba": 202, "mlb": 303, "nhl": 404}[league_id]


class SyntheticMarketMakerProvider(OddsProvider):
    """Deterministic zero-key market maker producing spreads, totals, MLs, and props."""

    @property
    def is_live(self) -> bool:
        return False

    def fetch_odds(
        self,
        *,
        league_id: LeagueId,
        games: Sequence[NormalizedGame],
        players: Sequence[PlayerRecord],
        player_baselines: Mapping[str, Mapping[str, float]] | None = None,
        team_ratings: Mapping[str, float] | None = None,
        seed: int = 42,
    ) -> list[OddsSnapshot]:
        rng = np.random.default_rng(seed + _league_seed_offset(league_id))
        baselines = player_baselines or {}
        ratings = team_ratings or {}

        players_by_team: dict[str, list[PlayerRecord]] = {}
        for p in players:
            if p.league_id == league_id:
                players_by_team.setdefault(p.team_id, []).append(p)

        snapshots: list[OddsSnapshot] = []
        for game in games:
            if game.league_id != league_id:
                continue
            captured_at = game.start_time_utc - timedelta(hours=2)
            is_final = game.status == "final"

            home_rating = ratings.get(game.home_team_id, 0.0)
            away_rating = ratings.get(game.away_team_id, 0.0)
            rating_diff = (home_rating - away_rating) + 1.5  # modest home advantage
            home_win_prob = 1.0 / (1.0 + math.exp(-rating_diff / 4.2))
            home_win_prob = min(0.76, max(0.24, home_win_prob))

            # 1. Moneyline (home / away)
            snapshots.extend(
                self._build_two_way_snapshots(
                    rng=rng,
                    game=game,
                    market_type="moneyline",
                    entity_type="team",
                    stat_key="moneyline",
                    side_a=("home", game.home_team_id, game.home_team_name, 0.0),
                    side_b=("away", game.away_team_id, game.away_team_name, 0.0),
                    true_prob_a=home_win_prob,
                    line_shift_scale=0.0,
                    is_final=is_final,
                    captured_at=captured_at,
                )
            )

            # 2. Spread (home / away)
            if league_id == "nfl":
                raw_spread = -round((rating_diff * 0.85) * 2.0) / 2.0
                if raw_spread == int(raw_spread):
                    raw_spread += -0.5 if raw_spread <= 0 else 0.5
                home_spread = max(-10.5, min(10.5, raw_spread))
            elif league_id == "nba":
                raw_spread = -round((rating_diff * 1.15) * 2.0) / 2.0
                if raw_spread == int(raw_spread):
                    raw_spread += -0.5 if raw_spread <= 0 else 0.5
                home_spread = max(-12.5, min(12.5, raw_spread))
            else:
                home_spread = -1.5 if home_win_prob >= 0.52 else 1.5

            spread_prob_home = 0.50 + float(rng.uniform(-0.04, 0.04))
            snapshots.extend(
                self._build_two_way_snapshots(
                    rng=rng,
                    game=game,
                    market_type="spread",
                    entity_type="team",
                    stat_key="spread",
                    side_a=("home", game.home_team_id, game.home_team_name, home_spread),
                    side_b=("away", game.away_team_id, game.away_team_name, -home_spread),
                    true_prob_a=spread_prob_home,
                    line_shift_scale=0.5 if league_id in ("nfl", "nba") else 0.0,
                    is_final=is_final,
                    captured_at=captured_at,
                )
            )

            # 3. Game Total (over / under)
            base_total = _LEAGUE_DEFAULT_TOTAL[league_id]
            weather_risk = game.weather_telemetry.risk_score if game.weather_telemetry else 10
            if league_id == "nfl":
                total_adj = (home_rating + away_rating) * 0.45 - max(0, weather_risk - 35) * 0.09
                game_total = _round_half_point(
                    base_total + total_adj + float(rng.normal(0.0, 2.0)), 36.5
                )
            elif league_id == "nba":
                total_adj = (home_rating + away_rating) * 0.9
                game_total = _round_half_point(
                    base_total + total_adj + float(rng.normal(0.0, 4.5)), 208.5
                )
            elif league_id == "mlb":
                park_f = float(game.context.get("park_factor") or 100.0)
                total_adj = (park_f - 100.0) * 0.12
                game_total = _round_half_point(
                    base_total + total_adj + float(rng.normal(0.0, 0.6)), 6.5
                )
            else:
                game_total = _round_half_point(base_total + float(rng.normal(0.0, 0.45)), 5.5)

            matchup_label = f"{game.away_team_abbr} @ {game.home_team_abbr}"
            snapshots.extend(
                self._build_two_way_snapshots(
                    rng=rng,
                    game=game,
                    market_type="total",
                    entity_type="game",
                    stat_key="total",
                    side_a=("over", game.game_id, matchup_label, game_total),
                    side_b=("under", game.game_id, matchup_label, game_total),
                    true_prob_a=0.50 + float(rng.uniform(-0.035, 0.035)),
                    line_shift_scale=0.5,
                    is_final=is_final,
                    captured_at=captured_at,
                )
            )

            # 4. Player Props (over / under) for starters & featured players
            game_players = [
                *players_by_team.get(game.home_team_id, []),
                *players_by_team.get(game.away_team_id, []),
            ]
            pos_specs = _PROP_SPEC_BY_LEAGUE_POS[league_id]
            for player in game_players:
                # Skip zero-game rookie depth; keep OUT player for active roster gate
                if player.external_ids.get("role") == "rookie_zero":
                    continue
                specs = pos_specs.get(player.position)
                if not specs:
                    continue
                p_base = baselines.get(player.player_id, {})
                for stat_key, default_line, default_std in specs:
                    mean_val = float(p_base.get(stat_key, default_line))
                    # Create mild realistic market shading so Quant finds both +EV and -EV plays
                    shade_factor = float(rng.uniform(-0.18, 0.16))
                    raw_line = mean_val + shade_factor * max(default_std * 0.25, 0.5)
                    line_val = _round_half_point(raw_line, 0.5)
                    # Over probability centered around ~0.50 with realistic pricing spread
                    z_shift = (mean_val - line_val) / max(default_std, 1.0)
                    over_prob = 0.50 + 0.12 * math.tanh(z_shift) + float(rng.uniform(-0.04, 0.04))
                    over_prob = min(0.66, max(0.34, over_prob))
                    snapshots.extend(
                        self._build_two_way_snapshots(
                            rng=rng,
                            game=game,
                            market_type="player_prop",
                            entity_type="player",
                            stat_key=stat_key,
                            side_a=("over", player.player_id, player.full_name, line_val),
                            side_b=("under", player.player_id, player.full_name, line_val),
                            true_prob_a=over_prob,
                            line_shift_scale=0.5 if line_val >= 5.0 else 0.0,
                            is_final=is_final,
                            captured_at=captured_at,
                        )
                    )

        return snapshots

    def _build_two_way_snapshots(
        self,
        *,
        rng: np.random.Generator,
        game: NormalizedGame,
        market_type: str,
        entity_type: str,
        stat_key: str,
        side_a: tuple[BetSide, str, str, float],
        side_b: tuple[BetSide, str, str, float],
        true_prob_a: float,
        line_shift_scale: float,
        is_final: bool,
        captured_at: datetime,
    ) -> list[OddsSnapshot]:
        target_ov = float(rng.uniform(0.046, 0.054))
        open_odds_a, open_odds_b, _p1o, _p2o, _ovo = price_two_way_market(
            true_prob_a + float(rng.uniform(-0.015, 0.015)),
            target_overround=target_ov,
        )
        curr_odds_a, curr_odds_b, p1_nv, p2_nv, realized_ov = price_two_way_market(
            true_prob_a,
            target_overround=target_ov,
        )

        # Realistic sharp closing drift for historical settled games (enables CLV grading)
        close_odds_a: int | None = None
        close_odds_b: int | None = None
        line_delta_open = (
            float(rng.choice([-line_shift_scale, 0.0, 0.0, line_shift_scale]))
            if line_shift_scale > 0.0
            else 0.0
        )
        line_delta_close = (
            float(rng.choice([-line_shift_scale, 0.0, 0.0, line_shift_scale]))
            if (is_final and line_shift_scale > 0.0)
            else 0.0
        )
        if is_final:
            steam = float(rng.uniform(-0.04, 0.055))
            close_odds_a, close_odds_b, _c1, _c2, _cov = price_two_way_market(
                min(0.80, max(0.20, true_prob_a + steam)),
                target_overround=target_ov,
            )

        out: list[OddsSnapshot] = []
        pairs = (
            (
                side_a,
                open_odds_a,
                curr_odds_a,
                close_odds_a,
                p1_nv,
                line_delta_open,
                line_delta_close,
            ),
            (
                side_b,
                open_odds_b,
                curr_odds_b,
                close_odds_b,
                p2_nv,
                -line_delta_open if market_type == "spread" else line_delta_open,
                -line_delta_close if market_type == "spread" else line_delta_close,
            ),
        )
        for (side, eid, ename, line_val), o_am, c_am, cl_am, p_nv, d_open, d_close in pairs:
            open_line = round(line_val + d_open, 2)
            closing_line = round(line_val + d_close, 2) if is_final else None
            raw_prob = american_to_implied_prob(c_am)
            snap_id = f"{game.game_id}_{market_type}_{eid}_{stat_key}_{side}_consensus"
            out.append(
                OddsSnapshot(
                    snapshot_id=snap_id,
                    game_id=game.game_id,
                    league_id=game.league_id,
                    market_type=market_type,  # type: ignore[arg-type]
                    entity_type=entity_type,  # type: ignore[arg-type]
                    entity_id=eid,
                    entity_name=ename,
                    stat_key=stat_key,
                    side=side,
                    line=round(line_val, 2),
                    bookmaker="consensus",
                    open_odds_american=o_am,
                    current_odds_american=c_am,
                    closing_odds_american=cl_am,
                    open_line=open_line,
                    closing_line=closing_line,
                    implied_prob_raw=round(raw_prob, 6),
                    implied_prob_novig=round(p_nv, 6),
                    overround=round(realized_ov, 6),
                    captured_at_utc=captured_at,
                    is_synthetic=True,
                )
            )
        return out


# =============================================================================
# Live The Odds API Provider (Optional ODDS_API_KEY, Never Logged)
# =============================================================================


class TheOddsAPIProvider(OddsProvider):
    """Live odds provider backed by The Odds API v4 with zero-leak secret hygiene."""

    BASE_URL = "https://api.the-odds-api.com/v4/sports"

    def __init__(
        self,
        api_key: str | None = None,
        *,
        timeout: float = 12.0,
        fallback_provider: OddsProvider | None = None,
    ) -> None:
        raw_key = api_key if api_key is not None else os.environ.get("ODDS_API_KEY", "")
        self._api_key = raw_key.strip()
        self._timeout = timeout
        self._fallback = fallback_provider or SyntheticMarketMakerProvider()

    def __repr__(self) -> str:
        configured = "configured" if self._api_key else "unset"
        return f"TheOddsAPIProvider(api_key=<{configured}>)"

    @property
    def is_live(self) -> bool:
        return bool(self._api_key)

    def fetch_odds(
        self,
        *,
        league_id: LeagueId,
        games: Sequence[NormalizedGame],
        players: Sequence[PlayerRecord],
        player_baselines: Mapping[str, Mapping[str, float]] | None = None,
        team_ratings: Mapping[str, float] | None = None,
        seed: int = 42,
    ) -> list[OddsSnapshot]:
        if not self._api_key:
            return self._fallback.fetch_odds(
                league_id=league_id,
                games=games,
                players=players,
                player_baselines=player_baselines,
                team_ratings=team_ratings,
                seed=seed,
            )

        sport_key = _ODDS_API_SPORT_KEYS[league_id]
        url = f"{self.BASE_URL}/{sport_key}/odds"
        try:
            with httpx.Client(timeout=self._timeout) as client:
                response = client.get(
                    url,
                    params={
                        "apiKey": self._api_key,
                        "regions": "us",
                        "markets": "h2h,spreads,totals",
                        "oddsFormat": "american",
                    },
                )
            if response.status_code != 200:
                logger.warning(
                    "TheOddsAPI returned HTTP %s for %s; falling back to synthetic odds.",
                    response.status_code,
                    league_id,
                )
                return self._fallback.fetch_odds(
                    league_id=league_id,
                    games=games,
                    players=players,
                    player_baselines=player_baselines,
                    team_ratings=team_ratings,
                    seed=seed,
                )
            events = response.json()
        except Exception as exc:
            # Never log raw exception message because httpx URLs may include apiKey query param.
            logger.warning(
                "TheOddsAPI request error (%s) for %s; falling back to synthetic odds.",
                type(exc).__name__,
                league_id,
            )
            return self._fallback.fetch_odds(
                league_id=league_id,
                games=games,
                players=players,
                player_baselines=player_baselines,
                team_ratings=team_ratings,
                seed=seed,
            )

        live_snaps = self._parse_events(league_id=league_id, games=games, events=events)
        if not live_snaps:
            return self._fallback.fetch_odds(
                league_id=league_id,
                games=games,
                players=players,
                player_baselines=player_baselines,
                team_ratings=team_ratings,
                seed=seed,
            )

        # Supplement player props & historical closing markets cleanly via synthetic fallback
        synthetic_snaps = self._fallback.fetch_odds(
            league_id=league_id,
            games=games,
            players=players,
            player_baselines=player_baselines,
            team_ratings=team_ratings,
            seed=seed,
        )
        by_id: dict[str, OddsSnapshot] = {s.snapshot_id: s for s in synthetic_snaps}
        for snap in live_snaps:
            by_id[snap.snapshot_id] = snap
        return list(by_id.values())

    def _parse_events(
        self,
        *,
        league_id: LeagueId,
        games: Sequence[NormalizedGame],
        events: Any,
    ) -> list[OddsSnapshot]:
        if not isinstance(events, list):
            return []
        game_by_teams = {
            (g.home_team_name.lower(), g.away_team_name.lower()): g
            for g in games
            if g.league_id == league_id
        }
        now = datetime.now(tz=UTC)
        out: list[OddsSnapshot] = []
        for ev in events:
            if not isinstance(ev, dict):
                continue
            home_name = str(ev.get("home_team") or "").strip().lower()
            away_name = str(ev.get("away_team") or "").strip().lower()
            game = game_by_teams.get((home_name, away_name))
            if game is None:
                continue
            bookmakers = ev.get("bookmakers") or []
            if not bookmakers:
                continue
            first_book = bookmakers[0]
            for market in first_book.get("markets") or []:
                mkey = str(market.get("key") or "")
                outcomes = market.get("outcomes") or []
                if len(outcomes) != 2:
                    continue
                price_a = int(outcomes[0].get("price", -110))
                price_b = int(outcomes[1].get("price", -110))
                if -100 < price_a < 100 or -100 < price_b < 100:
                    continue
                p1_nv, p2_nv, overround = power_devig_pair(price_a, price_b)
                if mkey == "h2h":
                    mtype = "moneyline"
                    etype = "team"
                    skey = "moneyline"
                    pairs: list[tuple[BetSide, str, str, float, int, float]] = [
                        ("home", game.home_team_id, game.home_team_name, 0.0, price_a, p1_nv),
                        ("away", game.away_team_id, game.away_team_name, 0.0, price_b, p2_nv),
                    ]
                elif mkey == "spreads":
                    mtype = "spread"
                    etype = "team"
                    skey = "spread"
                    pt_a = float(outcomes[0].get("point", 0.0))
                    pt_b = float(outcomes[1].get("point", -pt_a))
                    pairs = [
                        ("home", game.home_team_id, game.home_team_name, pt_a, price_a, p1_nv),
                        ("away", game.away_team_id, game.away_team_name, pt_b, price_b, p2_nv),
                    ]
                elif mkey == "totals":
                    mtype = "total"
                    etype = "game"
                    skey = "total"
                    pt_a = float(outcomes[0].get("point", _LEAGUE_DEFAULT_TOTAL[league_id]))
                    label = f"{game.away_team_abbr} @ {game.home_team_abbr}"
                    pairs = [
                        ("over", game.game_id, label, pt_a, price_a, p1_nv),
                        ("under", game.game_id, label, pt_a, price_b, p2_nv),
                    ]
                else:
                    continue

                for side, eid, ename, line_val, odds_am, p_nv in pairs:
                    snap_id = f"{game.game_id}_{mtype}_{eid}_{skey}_{side}_consensus"
                    out.append(
                        OddsSnapshot(
                            snapshot_id=snap_id,
                            game_id=game.game_id,
                            league_id=league_id,
                            market_type=mtype,  # type: ignore[arg-type]
                            entity_type=etype,  # type: ignore[arg-type]
                            entity_id=eid,
                            entity_name=ename,
                            stat_key=skey,
                            side=side,
                            line=round(line_val, 2),
                            bookmaker="consensus",
                            open_odds_american=odds_am,
                            current_odds_american=odds_am,
                            closing_odds_american=None,
                            open_line=round(line_val, 2),
                            closing_line=None,
                            implied_prob_raw=round(american_to_implied_prob(odds_am), 6),
                            implied_prob_novig=round(p_nv, 6),
                            overround=round(overround, 6),
                            captured_at_utc=now,
                            is_synthetic=False,
                        )
                    )
        return out


def get_default_odds_provider() -> OddsProvider:
    """Return ``TheOddsAPIProvider`` when ``ODDS_API_KEY`` is configured, else synthetic."""
    if os.environ.get("ODDS_API_KEY", "").strip():
        return TheOddsAPIProvider()
    return SyntheticMarketMakerProvider()
