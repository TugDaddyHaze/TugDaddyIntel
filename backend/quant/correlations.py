"""TugDaddyBets v2.0 Empirical Correlation Matrix, Ledoit-Wolf Shrinkage & Nearest-PSD Projection.

Computes pairwise-complete empirical Pearson correlations across DuckDB player/team
game logs, applies Ledoit-Wolf / structured shrinkage toward sport-aware structural
priors (NFL, NBA, MLB, NHL), projects to the nearest strictly positive-definite
correlation matrix (min eigenvalue >= 1e-6, exact unit diagonal, exact symmetry,
off-diagonals in [-0.99, 0.99]), and attaches Fisher-z 95% confidence intervals.
"""

from __future__ import annotations

import json
import math
from datetime import UTC, datetime
from typing import Any

import duckdb
import numpy as np
from numpy.typing import NDArray

from backend.quant.calibration import (
    compute_dynamic_tau,
    derive_opposite_american_odds,
    get_weibull_hazard_pct,
    normalize_american_odds,
)
from contracts.models import (
    CorrelationEntity,
    CorrelationMatrix,
    CorrelationPair,
    DistributionType,
    LeagueId,
    RosterStatus,
)

MIN_PSD_EIGENVALUE: float = 1e-6
MAX_OFF_DIAG_CORR: float = 0.99
VARIANCE_FLOOR: float = 1e-12
MIN_PAIR_SAMPLES: int = 3

# Default primary stat keys & labels per league/position when odds_snapshots are sparse
_DEFAULT_STAT_BY_LEAGUE_POS: dict[LeagueId, dict[str, tuple[str, str, DistributionType]]] = {
    "nfl": {
        "QB": ("passing_yards", "Passing Yards", "normal"),
        "RB": ("rushing_yards", "Rushing Yards", "lognormal"),
        "WR": ("receiving_yards", "Receiving Yards", "lognormal"),
        "TE": ("receiving_yards", "Receiving Yards", "lognormal"),
    },
    "nba": {
        "PG": ("points", "Points", "normal"),
        "SG": ("points", "Points", "normal"),
        "G": ("points", "Points", "normal"),
        "SF": ("points", "Points", "normal"),
        "PF": ("rebounds", "Rebounds", "normal"),
        "F": ("points", "Points", "normal"),
        "C": ("rebounds", "Rebounds", "normal"),
    },
    "mlb": {
        "SP": ("pitcher_strikeouts", "Pitcher Strikeouts", "poisson"),
        "P": ("pitcher_strikeouts", "Pitcher Strikeouts", "poisson"),
        "RP": ("pitcher_strikeouts", "Pitcher Strikeouts", "poisson"),
    },
    "nhl": {
        "G": ("saves", "Goalie Saves", "normal"),
        "C": ("shots_on_goal", "Shots on Goal", "poisson"),
        "LW": ("shots_on_goal", "Shots on Goal", "poisson"),
        "RW": ("shots_on_goal", "Shots on Goal", "poisson"),
        "F": ("shots_on_goal", "Shots on Goal", "poisson"),
        "D": ("shots_on_goal", "Shots on Goal", "poisson"),
    },
}

_FALLBACK_STAT_BY_LEAGUE: dict[LeagueId, tuple[str, str, DistributionType]] = {
    "nfl": ("receiving_yards", "Receiving Yards", "lognormal"),
    "nba": ("points", "Points", "normal"),
    "mlb": ("total_bases", "Total Bases", "poisson"),
    "nhl": ("shots_on_goal", "Shots on Goal", "poisson"),
}

_STAT_LABELS: dict[str, str] = {
    "passing_yards": "Passing Yards",
    "passing_tds": "Passing TDs",
    "passing_attempts": "Pass Attempts",
    "rushing_yards": "Rushing Yards",
    "receiving_yards": "Receiving Yards",
    "receptions": "Receptions",
    "points": "Points",
    "rebounds": "Rebounds",
    "assists": "Assists",
    "threes_made": "3-Pointers Made",
    "total_bases": "Total Bases",
    "hits": "Hits",
    "home_runs": "Home Runs",
    "rbis": "RBIs",
    "pitcher_strikeouts": "Pitcher Strikeouts",
    "earned_runs": "Earned Runs Allowed",
    "shots_on_goal": "Shots on Goal",
    "goals": "Goals",
    "saves": "Goalie Saves",
    "points_or_primary": "Primary Production",
    "team_points": "Team Points",
}


def infer_distribution_type(stat_key: str) -> DistributionType:
    """Choose an appropriate marginal distribution family for a given stat key."""
    key = stat_key.lower()
    if any(
        tok in key
        for tok in (
            "td",
            "touchdown",
            "goal",
            "home_run",
            "hit",
            "base",
            "strikeout",
            "three",
            "shots_on_goal",
            "reception",
            "earned_run",
            "rbi",
        )
    ):
        return "poisson"
    if any(tok in key for tok in ("rushing_yards", "receiving_yards")):
        return "lognormal"
    return "normal"


def extract_stat_value(
    stat_key: str,
    points_or_primary: float,
    secondary_stat: float,
    tertiary_stat: float,
    fantasy_points: float,
    sport_metrics: dict[str, Any],
) -> float | None:
    """Safely extract a finite numeric stat from `sport_metrics` or universal columns."""
    raw = sport_metrics.get(stat_key)
    if isinstance(raw, (int, float)) and not isinstance(raw, bool) and math.isfinite(float(raw)):
        return float(raw)

    direct_map: dict[str, float] = {
        "points_or_primary": points_or_primary,
        "secondary_stat": secondary_stat,
        "tertiary_stat": tertiary_stat,
        "fantasy_points": fantasy_points,
    }
    if stat_key in direct_map and math.isfinite(direct_map[stat_key]):
        return float(direct_map[stat_key])

    # Graceful semantic aliases for primary box stats
    if stat_key in (
        "passing_yards",
        "points",
        "total_bases",
        "shots_on_goal",
        "saves",
    ) and math.isfinite(points_or_primary):
        return float(points_or_primary)
    if stat_key in ("rebounds", "rushing_yards", "hits", "assists", "goals") and math.isfinite(
        secondary_stat
    ):
        return float(secondary_stat)
    return None


# =============================================================================
# 1. Nearest-PSD Spectral Projection & Fisher-z Confidence Intervals
# =============================================================================


def nearest_psd_correlation(
    matrix: NDArray[np.float64] | list[list[float]],
    *,
    min_eigenvalue: float = MIN_PSD_EIGENVALUE,
    max_off_diag: float = MAX_OFF_DIAG_CORR,
) -> tuple[NDArray[np.float64], float]:
    """Project any square matrix to the nearest valid PSD correlation matrix.

    Guarantees:
    - Exact symmetry (R == R.T)
    - Exact unit diagonal (R[i, i] == 1.0)
    - Off-diagonal entries strictly in [-max_off_diag, max_off_diag]
    - All eigenvalues >= min_eigenvalue (default 1e-6)
    - Cholesky factorization np.linalg.cholesky(R) succeeds unconditionally
    - Zero NaN or Inf values.
    """
    arr = np.asarray(matrix, dtype=np.float64)
    if arr.ndim != 2 or arr.shape[0] != arr.shape[1]:
        msg = f"Correlation matrix must be square, got shape {arr.shape}"
        raise ValueError(msg)

    n = int(arr.shape[0])
    if n == 0:
        return (np.zeros((0, 0), dtype=np.float64), 1.0)
    if n == 1:
        return (np.ones((1, 1), dtype=np.float64), 1.0)

    clean = np.where(np.isfinite(arr), arr, 0.0)
    clean = 0.5 * (clean + clean.T)
    np.clip(clean, -max_off_diag, max_off_diag, out=clean)
    np.fill_diagonal(clean, 1.0)

    floor_val = max(float(min_eigenvalue), 1e-8)
    internal_floor = max(floor_val * 2.0, 2e-6)

    # Spectral eigenvalue flooring + diagonal rescaling
    eigvals, eigvecs = np.linalg.eigh(clean)
    if float(np.min(eigvals)) < internal_floor:
        floored = np.maximum(eigvals, internal_floor)
        rebuilt = (eigvecs * floored) @ eigvecs.T
        rebuilt = 0.5 * (rebuilt + rebuilt.T)
        diag = np.sqrt(np.maximum(np.diag(rebuilt), 1e-12))
        corr = rebuilt / np.outer(diag, diag)
    else:
        corr = clean.copy()

    corr = 0.5 * (corr + corr.T)
    np.clip(corr, -max_off_diag, max_off_diag, out=corr)
    np.fill_diagonal(corr, 1.0)

    # Exact closed-form ridge mix toward identity if clipping/rescaling lowered min_eig
    actual_min_eig = float(np.min(np.linalg.eigvalsh(corr)))
    if actual_min_eig < floor_val:
        target = floor_val * 1.5
        denom = max(1.0 - actual_min_eig, 1e-9)
        t = min(1.0, max(0.0, (target - actual_min_eig) / denom))
        corr = (1.0 - t) * corr + t * np.eye(n, dtype=np.float64)
        corr = 0.5 * (corr + corr.T)
        np.fill_diagonal(corr, 1.0)
        actual_min_eig = float(np.min(np.linalg.eigvalsh(corr)))

    # Final verification that Cholesky decomposition succeeds
    try:
        np.linalg.cholesky(corr)
    except np.linalg.LinAlgError:
        corr = 0.99 * corr + 0.01 * np.eye(n, dtype=np.float64)
        corr = 0.5 * (corr + corr.T)
        np.fill_diagonal(corr, 1.0)
        actual_min_eig = float(np.min(np.linalg.eigvalsh(corr)))

    return (corr, actual_min_eig)


def compute_fisher_z_ci(r: float, sample_size: int) -> tuple[float, float]:
    """Compute 95% Fisher-z confidence interval for correlation r with n samples."""
    r_clean = float(np.clip(r if math.isfinite(r) else 0.0, -MAX_OFF_DIAG_CORR, MAX_OFF_DIAG_CORR))
    if sample_size >= 4:
        z = math.atanh(r_clean)
        se = 1.0 / math.sqrt(float(sample_size - 3))
        lo = math.tanh(z - 1.96 * se)
        hi = math.tanh(z + 1.96 * se)
        return (round(max(-1.0, lo), 4), round(min(1.0, hi), 4))
    lo = max(-1.0, r_clean - 0.55)
    hi = min(1.0, r_clean + 0.55)
    return (round(lo, 4), round(hi, 4))


# =============================================================================
# 2. Sport-Aware Structural Prior Matrix F & Pair Narrative Tags
# =============================================================================


def _prior_pair_correlation(
    league_id: LeagueId,
    a: CorrelationEntity,
    b: CorrelationEntity,
) -> float:
    """Domain-calibrated structural prior correlation between two game entities."""
    if a.entity_key == b.entity_key:
        return 1.0
    same_player = a.entity_id == b.entity_id
    if same_player:
        return 0.65

    same_team = a.team_abbr == b.team_abbr
    pos_a = a.position.upper()
    pos_b = b.position.upper()
    stat_a = a.stat_key.lower()
    stat_b = b.stat_key.lower()

    if league_id == "nfl":
        if same_team:
            if (pos_a == "QB" and pos_b in ("WR", "TE")) or (
                pos_b == "QB" and pos_a in ("WR", "TE")
            ):
                return 0.58 if ("WR" in (pos_a, pos_b)) else 0.46
            if (pos_a == "QB" and pos_b == "RB") or (pos_b == "QB" and pos_a == "RB"):
                return -0.18 if ("rush" in stat_a or "rush" in stat_b) else 0.24
            if pos_a in ("WR", "TE") and pos_b in ("WR", "TE"):
                return -0.10
            return 0.12
        # Opposing teams in NFL (game-script shootout bring-back)
        if pos_a == "QB" and pos_b == "QB":
            return 0.40
        if (pos_a == "QB" and pos_b in ("WR", "TE")) or (pos_b == "QB" and pos_a in ("WR", "TE")):
            return 0.30
        if pos_a in ("WR", "TE") and pos_b in ("WR", "TE"):
            return 0.22
        if (pos_a == "RB" and pos_b == "QB") or (pos_b == "RB" and pos_a == "QB"):
            return -0.14
        return 0.08

    if league_id == "nba":
        if same_team:
            if "assist" in stat_a or "assist" in stat_b:
                return 0.36
            if "point" in stat_a and "point" in stat_b:
                return -0.18
            if "rebound" in stat_a and "rebound" in stat_b:
                return -0.22
            return 0.08
        # Opposing teams in NBA (pace & overtime correlation)
        if "point" in stat_a and "point" in stat_b:
            return 0.24
        return 0.14

    if league_id == "mlb":
        a_is_pitcher = pos_a in ("SP", "RP", "P") or "pitcher" in stat_a or "earned" in stat_a
        b_is_pitcher = pos_b in ("SP", "RP", "P") or "pitcher" in stat_b or "earned" in stat_b
        if same_team:
            if not a_is_pitcher and not b_is_pitcher:
                return 0.28
            return -0.05
        # Opposing hitter vs opposing pitcher
        if a_is_pitcher != b_is_pitcher:
            if "earned" in stat_a or "earned" in stat_b:
                return 0.46
            if "strikeout" in stat_a or "strikeout" in stat_b:
                return -0.26
            return -0.18
        if a_is_pitcher and b_is_pitcher:
            return 0.16
        return 0.14

    # NHL
    a_is_goalie = pos_a == "G" or "save" in stat_a
    b_is_goalie = pos_b == "G" or "save" in stat_b
    if same_team:
        if not a_is_goalie and not b_is_goalie:
            return 0.38
        return -0.08
    if a_is_goalie != b_is_goalie:
        if "shot" in stat_a or "shot" in stat_b:
            return 0.44
        return -0.16
    if a_is_goalie and b_is_goalie:
        return 0.15
    return 0.22


def build_structural_prior(
    league_id: LeagueId,
    entities: list[CorrelationEntity],
) -> NDArray[np.float64]:
    """Construct PSD sport-aware structural prior correlation matrix F."""
    n = len(entities)
    if n == 0:
        return np.zeros((0, 0), dtype=np.float64)
    prior = np.eye(n, dtype=np.float64)
    for i in range(n):
        for j in range(i + 1, n):
            val = _prior_pair_correlation(league_id, entities[i], entities[j])
            prior[i, j] = val
            prior[j, i] = val
    psd_prior, _ = nearest_psd_correlation(prior)
    return psd_prior


def pair_narrative_tag(
    league_id: LeagueId,
    a: CorrelationEntity,
    b: CorrelationEntity,
    corr: float,
) -> str:
    """Produce a concise domain-accurate narrative tag for a correlation pair."""
    same_team = a.team_abbr == b.team_abbr
    if league_id == "nfl":
        if same_team and corr >= 0.30:
            return "QB-WR/TE Passing Stack"
        if not same_team and corr >= 0.25:
            return "Shootout Bring-Back Script"
        if corr <= -0.12:
            return "Run/Pass Script Cannibalization"
        return "Secondary Script Link"
    if league_id == "nba":
        if same_team and corr <= -0.10:
            return "Teammate Usage Cannibalization"
        if same_team and corr >= 0.20:
            return "Playmaker-Finisher Synergy"
        if not same_team and corr >= 0.18:
            return "Pace & Overtime Lift"
        return "Neutral Pace Interaction"
    if league_id == "mlb":
        if not same_team and corr >= 0.25:
            return "Barrel-vs-Pitcher Damage Link"
        if not same_team and corr <= -0.15:
            return "Pitcher K Suppression Split"
        if same_team and corr >= 0.20:
            return "Lineup Turnover Stack"
        return "Park/Weather Co-Movement"
    # NHL
    if not same_team and corr >= 0.25:
        return "PP1 Shot Volume vs Goalie Saves"
    if same_team and corr >= 0.25:
        return "Top-Unit Power Play Stack"
    if corr <= -0.12:
        return "Goalie Save-vs-Score Tradeoff"
    return "Event-Rate Pace Coupling"


# =============================================================================
# 3. Pairwise-Complete Empirical Correlation + Ledoit-Wolf Structured Shrinkage
# =============================================================================


def _pairwise_pearson(xs: NDArray[np.float64], ys: NDArray[np.float64]) -> float:
    """Compute zero-variance-safe Pearson correlation (returns 0.0 when degenerate)."""
    if xs.size < MIN_PAIR_SAMPLES or ys.size < MIN_PAIR_SAMPLES:
        return 0.0
    finite_mask = np.isfinite(xs) & np.isfinite(ys)
    x = xs[finite_mask]
    y = ys[finite_mask]
    if x.size < MIN_PAIR_SAMPLES:
        return 0.0
    dx = x - float(np.mean(x))
    dy = y - float(np.mean(y))
    var_x = float(np.dot(dx, dx)) / float(x.size)
    var_y = float(np.dot(dy, dy)) / float(y.size)
    if var_x <= VARIANCE_FLOOR or var_y <= VARIANCE_FLOOR:
        return 0.0
    denom = math.sqrt(var_x * var_y)
    if denom <= VARIANCE_FLOOR or not math.isfinite(denom):
        return 0.0
    r = (float(np.dot(dx, dy)) / float(x.size)) / denom
    if not math.isfinite(r):
        return 0.0
    return float(np.clip(r, -MAX_OFF_DIAG_CORR, MAX_OFF_DIAG_CORR))


def compute_shrunk_correlation_matrix(
    observations_by_key: dict[str, dict[str, float]],
    entities: list[CorrelationEntity],
    league_id: LeagueId,
    *,
    fallback_pair_obs: dict[tuple[str, str], tuple[list[float], list[float]]] | None = None,
) -> tuple[NDArray[np.float64], NDArray[np.int64], float, float]:
    """Compute pairwise-complete empirical correlation, Ledoit-Wolf shrinkage, and PSD projection.

    Returns `(psd_matrix, sample_sizes, shrinkage_alpha, min_eigenvalue)`.
    """
    n = len(entities)
    if n == 0:
        return (
            np.zeros((0, 0), dtype=np.float64),
            np.zeros((0, 0), dtype=np.int64),
            0.5,
            1.0,
        )
    if n == 1:
        own_n = len(observations_by_key.get(entities[0].entity_key, {}))
        return (
            np.ones((1, 1), dtype=np.float64),
            np.array([[own_n]], dtype=np.int64),
            0.25,
            1.0,
        )

    prior = build_structural_prior(league_id, entities)
    emp = np.eye(n, dtype=np.float64)
    sample_sizes = np.zeros((n, n), dtype=np.int64)

    for i in range(n):
        sample_sizes[i, i] = len(observations_by_key.get(entities[i].entity_key, {}))

    var_sum = 0.0
    diff_sq_sum = 0.0
    valid_pairs = 0
    total_pairs = (n * (n - 1)) // 2

    for i in range(n):
        key_i = entities[i].entity_key
        obs_i = observations_by_key.get(key_i, {})
        for j in range(i + 1, n):
            key_j = entities[j].entity_key
            obs_j = observations_by_key.get(key_j, {})
            common_games = sorted(set(obs_i.keys()) & set(obs_j.keys()))

            xs_list: list[float] = [obs_i[g] for g in common_games]
            ys_list: list[float] = [obs_j[g] for g in common_games]

            # Optional opponent-role empirical fallback when direct head-to-head n < 3
            if len(xs_list) < MIN_PAIR_SAMPLES and fallback_pair_obs is not None:
                fb = fallback_pair_obs.get((key_i, key_j)) or fallback_pair_obs.get((key_j, key_i))
                if fb is not None:
                    if (key_i, key_j) in fallback_pair_obs:
                        xs_list, ys_list = fb[0], fb[1]
                    else:
                        ys_list, xs_list = fb[0], fb[1]

            pair_n = min(len(xs_list), len(ys_list))
            sample_sizes[i, j] = pair_n
            sample_sizes[j, i] = pair_n

            if pair_n >= MIN_PAIR_SAMPLES:
                xs = np.asarray(xs_list[:pair_n], dtype=np.float64)
                ys = np.asarray(ys_list[:pair_n], dtype=np.float64)
                r_emp = _pairwise_pearson(xs, ys)
                emp[i, j] = r_emp
                emp[j, i] = r_emp

                # Asymptotic sampling variance of Pearson r for Ledoit-Wolf shrinkage weight
                r_var = ((1.0 - r_emp * r_emp) ** 2) / float(max(pair_n - 1, 1))
                var_sum += r_var
                diff_sq_sum += (r_emp - float(prior[i, j])) ** 2
                valid_pairs += 1
            else:
                emp[i, j] = 0.0
                emp[j, i] = 0.0

    if valid_pairs == 0:
        shrinkage_alpha = 0.85
    else:
        coverage_ratio = float(valid_pairs) / float(max(total_pairs, 1))
        lw_raw = var_sum / max(var_sum + diff_sq_sum, 1e-9)
        # Blend oracle Ledoit-Wolf weight with sparse-coverage cushion
        shrinkage_alpha = float(
            np.clip(lw_raw * coverage_ratio + 0.75 * (1.0 - coverage_ratio), 0.15, 0.85)
        )

    # Pairs with valid empirical data blend (1 - alpha)*R_emp + alpha*F;
    # pairs with n < 3 have empirical=0.0 and shrink smoothly toward prior (or stay damped).
    shrunk = np.eye(n, dtype=np.float64)
    for i in range(n):
        for j in range(i + 1, n):
            if sample_sizes[i, j] >= MIN_PAIR_SAMPLES:
                val = (1.0 - shrinkage_alpha) * float(emp[i, j]) + shrinkage_alpha * float(
                    prior[i, j]
                )
            else:
                # Zero-variance/sparse pairs use dampened prior so rookies stay well-behaved
                val = 0.65 * float(prior[i, j])
            shrunk[i, j] = val
            shrunk[j, i] = val

    psd_matrix, min_eig = nearest_psd_correlation(shrunk)
    return (psd_matrix, sample_sizes, round(shrinkage_alpha, 4), min_eig)


def build_correlation_matrix_from_observations(
    *,
    league_id: LeagueId,
    game_id: str,
    entities: list[CorrelationEntity],
    observations_by_key: dict[str, dict[str, float]],
    fallback_pair_obs: dict[tuple[str, str], tuple[list[float], list[float]]] | None = None,
) -> CorrelationMatrix:
    """Build a complete contract-validated `CorrelationMatrix` from in-memory observations."""
    psd_matrix, sample_sizes, alpha, min_eig = compute_shrunk_correlation_matrix(
        observations_by_key=observations_by_key,
        entities=entities,
        league_id=league_id,
        fallback_pair_obs=fallback_pair_obs,
    )
    n = len(entities)
    mat_list: list[list[float]] = []
    n_list: list[list[int]] = []
    ci_lo_list: list[list[float]] = []
    ci_hi_list: list[list[float]] = []
    pairs: list[CorrelationPair] = []

    for i in range(n):
        row_m: list[float] = []
        row_n: list[int] = []
        row_lo: list[float] = []
        row_hi: list[float] = []
        for j in range(n):
            r_val = 1.0 if i == j else round(float(psd_matrix[i, j]), 4)
            n_val = int(sample_sizes[i, j])
            if i == j:
                lo, hi = 1.0, 1.0
            else:
                lo, hi = compute_fisher_z_ci(r_val, n_val)
            row_m.append(r_val)
            row_n.append(n_val)
            row_lo.append(lo)
            row_hi.append(hi)
            if j > i:
                pairs.append(
                    CorrelationPair(
                        entity_a_key=entities[i].entity_key,
                        entity_b_key=entities[j].entity_key,
                        entity_a_label=f"{entities[i].entity_name} ({entities[i].stat_label})",
                        entity_b_label=f"{entities[j].entity_name} ({entities[j].stat_label})",
                        correlation=r_val,
                        sample_size=n_val,
                        ci_lower=lo,
                        ci_upper=hi,
                        shrinkage_alpha=alpha,
                        narrative_tag=pair_narrative_tag(
                            league_id, entities[i], entities[j], r_val
                        ),
                    )
                )
        mat_list.append(row_m)
        n_list.append(row_n)
        ci_lo_list.append(row_lo)
        ci_hi_list.append(row_hi)

    pairs.sort(key=lambda p: abs(p.correlation), reverse=True)

    return CorrelationMatrix(
        matrix_id=f"corr-{league_id}-{game_id}",
        league_id=league_id,
        game_id=game_id,
        entities=entities,
        matrix=mat_list,
        sample_sizes=n_list,
        ci_lower=ci_lo_list,
        ci_upper=ci_hi_list,
        shrinkage_alpha=alpha,
        min_eigenvalue=round(float(min_eig), 8),
        is_psd=bool(min_eig >= MIN_PSD_EIGENVALUE - 1e-12),
        pairs=pairs,
        computed_at_utc=datetime.now(UTC),
    )


# =============================================================================
# 4. DuckDB Game Correlation Matrix Builder
# =============================================================================


def _parse_json_dict(raw: Any) -> dict[str, Any]:
    """Safely parse a DuckDB JSON column into a Python dictionary."""
    if isinstance(raw, dict):
        return raw
    if isinstance(raw, str) and raw.strip():
        try:
            loaded = json.loads(raw)
            if isinstance(loaded, dict):
                return loaded
        except json.JSONDecodeError:
            return {}
    return {}


def build_game_correlation_matrix(
    con: duckdb.DuckDBPyConnection,
    league_id: LeagueId,
    game_id: str,
    *,
    max_entities: int = 8,
) -> CorrelationMatrix:
    """Compute a shrunk, PSD-projected `CorrelationMatrix` for a game directly from DuckDB."""
    game_row = con.execute(
        """
        SELECT game_id, home_team_id, away_team_id, home_team_abbr, away_team_abbr
        FROM games
        WHERE league_id = ? AND game_id = ?
        LIMIT 1
        """,
        [league_id, game_id],
    ).fetchone()

    if game_row is None:
        return build_correlation_matrix_from_observations(
            league_id=league_id,
            game_id=game_id,
            entities=[],
            observations_by_key={},
        )

    home_team_id = str(game_row[1])
    away_team_id = str(game_row[2])
    home_abbr = str(game_row[3])
    away_abbr = str(game_row[4])

    # Load player prop odds for this game (if present) to ground lines & American odds
    prop_rows = con.execute(
        """
        SELECT entity_id, entity_name, stat_key, side, line, current_odds_american
        FROM odds_snapshots
        WHERE league_id = ? AND game_id = ? AND market_type = 'player_prop'
        ORDER BY entity_id, stat_key, side
        """,
        [league_id, game_id],
    ).fetchall()

    prop_map: dict[tuple[str, str], dict[str, Any]] = {}
    for eid, ename, skey, side, line_val, odds_val in prop_rows:
        key = (str(eid), str(skey))
        rec = prop_map.setdefault(
            key,
            {
                "entity_name": str(ename),
                "line": float(line_val),
                "over_odds": -110,
                "under_odds": -110,
            },
        )
        if str(side) == "over":
            rec["line"] = float(line_val)
            rec["over_odds"] = normalize_american_odds(int(odds_val))
        elif str(side) == "under":
            rec["under_odds"] = normalize_american_odds(int(odds_val))

    # Fetch active/questionable players on both teams (zero-tolerance exclusion of OUT)
    player_rows = con.execute(
        """
        SELECT p.player_id, p.full_name, p.team_id, p.position, p.status,
               COALESCE(t.abbreviation, '') AS team_abbr
        FROM players p
        LEFT JOIN teams t ON p.team_id = t.team_id
        WHERE p.league_id = ?
          AND p.team_id IN (?, ?)
          AND p.status != 'OUT'
        ORDER BY p.team_id, p.player_id
        """,
        [league_id, home_team_id, away_team_id],
    ).fetchall()

    # Load league historical player logs for empirical co-movement & opponent alignment
    stat_rows = con.execute(
        """
        SELECT game_id, player_id, team_id, opponent_team_id, position,
               points_or_primary, secondary_stat, tertiary_stat, fantasy_points,
               sport_metrics, game_date
        FROM player_game_stats
        WHERE league_id = ?
        ORDER BY game_date ASC, game_id ASC
        """,
        [league_id],
    ).fetchall()

    # Index historical logs by player_id and by (game_id, team_id, position)
    player_logs: dict[str, list[dict[str, Any]]] = {}
    team_pos_game_logs: dict[tuple[str, str, str], list[dict[str, Any]]] = {}
    for row in stat_rows:
        g_id = str(row[0])
        p_id = str(row[1])
        t_id = str(row[2])
        opp_t_id = str(row[3])
        pos = str(row[4]).upper()
        metrics = _parse_json_dict(row[9])
        rec = {
            "game_id": g_id,
            "player_id": p_id,
            "team_id": t_id,
            "opponent_team_id": opp_t_id,
            "position": pos,
            "points_or_primary": float(row[5]),
            "secondary_stat": float(row[6]),
            "tertiary_stat": float(row[7]),
            "fantasy_points": float(row[8]),
            "sport_metrics": metrics,
        }
        player_logs.setdefault(p_id, []).append(rec)
        team_pos_game_logs.setdefault((g_id, t_id, pos), []).append(rec)

    # Score candidate players by odds availability + average primary production
    candidates_by_team: dict[str, list[tuple[float, str, str, str, str, str, RosterStatus]]] = {
        home_team_id: [],
        away_team_id: [],
    }
    for p_id, full_name, t_id, pos, status_str, t_abbr in player_rows:
        pid_s = str(p_id)
        tid_s = str(t_id)
        pos_s = str(pos).upper()
        abbr_s = str(t_abbr) or (home_abbr if tid_s == home_team_id else away_abbr)
        r_status: RosterStatus = (
            "QUESTIONABLE" if str(status_str) == "QUESTIONABLE" else "ACTIVE_VERIFIED"
        )

        # Pick stat key from prop_map if available, else default for league/position
        matched_stat: str | None = None
        for prop_pid, prop_skey in prop_map:
            if prop_pid == pid_s:
                matched_stat = prop_skey
                break
        if matched_stat is None:
            matched_stat = _DEFAULT_STAT_BY_LEAGUE_POS.get(league_id, {}).get(
                pos_s, _FALLBACK_STAT_BY_LEAGUE[league_id]
            )[0]

        logs = player_logs.get(pid_s, [])
        vals = [
            v
            for log in logs
            if (
                v := extract_stat_value(
                    matched_stat,
                    log["points_or_primary"],
                    log["secondary_stat"],
                    log["tertiary_stat"],
                    log["fantasy_points"],
                    log["sport_metrics"],
                )
            )
            is not None
        ]
        has_prop = 1.0 if (pid_s, matched_stat) in prop_map else 0.0
        mean_val = float(np.mean(vals)) if vals else 0.0
        score = has_prop * 1000.0 + float(len(vals)) * 10.0 + mean_val
        candidates_by_team.setdefault(tid_s, []).append(
            (score, pid_s, str(full_name), abbr_s, pos_s, matched_stat, r_status)
        )

    per_team_cap = max(2, max_entities // 2)
    selected_raw: list[tuple[str, str, str, str, str, RosterStatus]] = []
    for tid in (home_team_id, away_team_id):
        team_cands = sorted(candidates_by_team.get(tid, []), key=lambda x: x[0], reverse=True)
        for _sc, pid_s, full_name, abbr_s, pos_s, skey, r_status in team_cands[:per_team_cap]:
            selected_raw.append((pid_s, full_name, abbr_s, pos_s, skey, r_status))

    entities: list[CorrelationEntity] = []
    observations_by_key: dict[str, dict[str, float]] = {}
    entity_meta: dict[str, tuple[str, str, str]] = {}

    for pid_s, full_name, abbr_s, pos_s, skey, r_status in selected_raw[:max_entities]:
        entity_key = f"{pid_s}:{skey}"
        logs = player_logs.get(pid_s, [])
        obs_dict: dict[str, float] = {}
        ordered_vals: list[float] = []
        for log in logs:
            v = extract_stat_value(
                skey,
                log["points_or_primary"],
                log["secondary_stat"],
                log["tertiary_stat"],
                log["fantasy_points"],
                log["sport_metrics"],
            )
            if v is not None:
                obs_dict[str(log["game_id"])] = v
                ordered_vals.append(v)

        observations_by_key[entity_key] = obs_dict
        entity_meta[entity_key] = (pid_s, pos_s, skey)

        prop_info = prop_map.get((pid_s, skey))
        if ordered_vals:
            season_mean = float(np.mean(ordered_vals))
            recent_mean = float(np.mean(ordered_vals[-4:]))
            proj_mean = 0.55 * season_mean + 0.45 * recent_mean
            emp_std = float(np.std(ordered_vals, ddof=1)) if len(ordered_vals) >= 2 else 0.0
            proj_std = max(emp_std, max(abs(proj_mean) * 0.22, 0.5))
        elif prop_info is not None:
            proj_mean = float(prop_info["line"])
            proj_std = max(abs(proj_mean) * 0.28, 0.75)
        else:
            proj_mean = 10.0
            proj_std = 3.0

        if prop_info is not None:
            default_line = float(prop_info["line"])
            default_odds = int(prop_info["over_odds"])
            opp_odds = int(prop_info["under_odds"])
        else:
            default_line = round(max(0.5, proj_mean - 0.5) * 2.0) / 2.0
            default_odds = -110
            opp_odds = derive_opposite_american_odds(-110)

        stat_label = _STAT_LABELS.get(skey, skey.replace("_", " ").title())
        hazard_pct = get_weibull_hazard_pct(league_id, pos_s, r_status)
        tau_pct = round(compute_dynamic_tau(len(ordered_vals), "player_prop") * 100.0, 2)

        entities.append(
            CorrelationEntity(
                entity_key=entity_key,
                entity_id=pid_s,
                entity_name=full_name,
                team_abbr=abbr_s,
                position=pos_s,
                stat_key=skey,
                stat_label=stat_label,
                default_line=round(default_line, 2),
                default_odds_american=default_odds,
                opp_odds_american=opp_odds,
                projected_mean=round(proj_mean, 3),
                projected_std=round(max(proj_std, 0.25), 3),
                distribution_type=infer_distribution_type(skey),
                weibull_hazard_pct=hazard_pct,
                shrinkage_tau_pct=tau_pct,
            )
        )

    # Build opponent-role cross-team empirical fallback pairs when head-to-head overlap < 3
    fallback_pair_obs: dict[tuple[str, str], tuple[list[float], list[float]]] = {}
    for i in range(len(entities)):
        for j in range(i + 1, len(entities)):
            ea = entities[i]
            eb = entities[j]
            if ea.team_abbr == eb.team_abbr:
                continue
            pid_a, pos_a, skey_a = entity_meta[ea.entity_key]
            pid_b, pos_b, skey_b = entity_meta[eb.entity_key]
            xs: list[float] = []
            ys: list[float] = []

            # Pair A's games with opposing team's matching position (pos_b) in the same game
            for log_a in player_logs.get(pid_a, []):
                va = extract_stat_value(
                    skey_a,
                    log_a["points_or_primary"],
                    log_a["secondary_stat"],
                    log_a["tertiary_stat"],
                    log_a["fantasy_points"],
                    log_a["sport_metrics"],
                )
                if va is None:
                    continue
                opp_logs = team_pos_game_logs.get(
                    (str(log_a["game_id"]), str(log_a["opponent_team_id"]), pos_b), []
                )
                if not opp_logs:
                    continue
                opp_vals = [
                    v
                    for ol in opp_logs
                    if (
                        v := extract_stat_value(
                            skey_b,
                            ol["points_or_primary"],
                            ol["secondary_stat"],
                            ol["tertiary_stat"],
                            ol["fantasy_points"],
                            ol["sport_metrics"],
                        )
                    )
                    is not None
                ]
                if opp_vals:
                    xs.append(va)
                    ys.append(max(opp_vals))

            # Pair B's games with opposing team's matching position (pos_a) in the same game
            for log_b in player_logs.get(pid_b, []):
                vb = extract_stat_value(
                    skey_b,
                    log_b["points_or_primary"],
                    log_b["secondary_stat"],
                    log_b["tertiary_stat"],
                    log_b["fantasy_points"],
                    log_b["sport_metrics"],
                )
                if vb is None:
                    continue
                opp_logs = team_pos_game_logs.get(
                    (str(log_b["game_id"]), str(log_b["opponent_team_id"]), pos_a), []
                )
                if not opp_logs:
                    continue
                opp_vals = [
                    v
                    for ol in opp_logs
                    if (
                        v := extract_stat_value(
                            skey_a,
                            ol["points_or_primary"],
                            ol["secondary_stat"],
                            ol["tertiary_stat"],
                            ol["fantasy_points"],
                            ol["sport_metrics"],
                        )
                    )
                    is not None
                ]
                if opp_vals:
                    xs.append(max(opp_vals))
                    ys.append(vb)

            if len(xs) >= MIN_PAIR_SAMPLES:
                fallback_pair_obs[(ea.entity_key, eb.entity_key)] = (xs, ys)

    return build_correlation_matrix_from_observations(
        league_id=league_id,
        game_id=game_id,
        entities=entities,
        observations_by_key=observations_by_key,
        fallback_pair_obs=fallback_pair_obs,
    )
