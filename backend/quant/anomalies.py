"""TugDaddyBets v2.0 Multi-Sport Statistical Anomaly Hunter.

Scans L3, L5, and L10 rolling windows vs. baselines across DuckDB `player_game_stats`,
`team_game_stats`, `games`, `players`, and `odds_snapshots` for NFL, NBA, MLB, and NHL:
- `Z_SCORE_OUTLIER` (|z| >= 2.2)
- `REGRESSION_DIVERGENCE` (actual production vs. underlying expected metric)
- `MATCHUP_CHASM` (upcoming defensive allowance extreme vs. active star attacker)
- `STREAK_OR_SPLIT_SHOCK` (L3/L4 rolling shock or Home/Away split divergence)

Emits contract-validated, fact-locked `AnomalyBrief` packets with exhaustive
`verified_facts`, `chart_dataset`, and `candidate_legs`, persisted idempotently to DuckDB.
"""

from __future__ import annotations

import json
import math
from datetime import UTC, datetime
from typing import Any, Literal

import duckdb
import numpy as np
from scipy.stats import norm

from backend.quant.calibration import (
    compute_dynamic_tau,
    derive_opposite_american_odds,
    get_weibull_hazard_pct,
    normalize_american_odds,
)
from backend.quant.correlations import extract_stat_value, infer_distribution_type
from contracts.models import (
    AnomalyBrief,
    AnomalyType,
    ChartDataPoint,
    LeagueId,
    QuantHandoffLeg,
    VerifiedNumericFact,
)

Z_OUTLIER_THRESHOLD: float = 2.2

# League-specific metric definitions: (metric_key, label, unit, prop_stat_key)
_OUTLIER_METRICS: dict[LeagueId, list[tuple[str, str, str, str]]] = {
    "nfl": [
        ("receiving_yards", "Receiving Yards", "yds", "receiving_yards"),
        ("passing_yards", "Passing Yards", "yds", "passing_yards"),
        ("rushing_yards", "Rushing Yards", "yds", "rushing_yards"),
        ("epa_per_play", "EPA / Play", "EPA", "passing_yards"),
        ("target_share", "Target Share", "%", "receiving_yards"),
    ],
    "nba": [
        ("points", "Points Per Game", "pts", "points"),
        ("assists", "Assists Per Game", "ast", "assists"),
        ("rebounds", "Rebounds Per Game", "reb", "rebounds"),
        ("usage_pct", "Usage Rate", "%", "points"),
        ("threes_made", "3-Pointers Made", "3PM", "threes_made"),
    ],
    "mlb": [
        ("total_bases", "Total Bases", "TB", "total_bases"),
        ("barrel_pct", "Barrel Rate", "%", "total_bases"),
        ("exit_velocity", "Avg Exit Velocity", "mph", "total_bases"),
        ("pitcher_strikeouts", "Pitcher Strikeouts", "K", "pitcher_strikeouts"),
        ("hits", "Hits Per Game", "H", "hits"),
    ],
    "nhl": [
        ("shots_on_goal", "Shots on Goal", "SOG", "shots_on_goal"),
        ("xg", "Expected Goals (xG)", "xG", "goals"),
        ("goals", "Goals Per Game", "G", "goals"),
        ("saves", "Goalie Saves", "SV", "saves"),
        ("goalie_gsax", "Goals Saved Above Expected", "GSAx", "saves"),
    ],
}

# Regression divergence pairs: (actual_key, actual_label, expected_key, expected_label, prop_stat)
_REGRESSION_PAIRS: dict[LeagueId, list[tuple[str, str, str, str, str]]] = {
    "nfl": [
        (
            "receiving_yards",
            "Receiving Yards",
            "air_yards",
            "Air Yards Expected",
            "receiving_yards",
        ),
        ("passing_yards", "Passing Yards", "cpoe", "CPOE Efficiency", "passing_yards"),
    ],
    "nba": [
        ("points", "Points", "usage_pct", "Usage Volume", "points"),
        ("assists", "Assists", "potential_assists", "Potential Assists", "assists"),
    ],
    "mlb": [
        ("hits", "Hits", "xba", "Expected Batting Avg (xBA)", "hits"),
        ("total_bases", "Total Bases", "xwoba", "Expected wOBA (xwOBA)", "total_bases"),
    ],
    "nhl": [
        ("goals", "Goals", "xg", "Expected Goals (xG)", "goals"),
        ("saves", "Goalie Saves", "goalie_gsax", "Goalie GSAx", "saves"),
    ],
}


def _parse_json(raw: Any) -> dict[str, Any]:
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


def _safe_z(observed: float, baseline: float, std: float) -> float:
    denom = max(abs(std), 1e-6)
    z = (observed - baseline) / denom
    if not math.isfinite(z):
        return 0.0
    return float(np.clip(z, -8.0, 8.0))


def _z_to_percentile(z_score: float) -> float:
    pct = float(norm.cdf(z_score) * 100.0)
    return round(min(99.9, max(0.1, pct)), 1)


def _severity_from_z(z_score: float, sample_size: int) -> float:
    mag = abs(z_score)
    sample_factor = min(1.0, math.sqrt(max(sample_size, 1) / 5.0))
    sev = min(99.5, max(20.0, (mag / 3.8) * 85.0 * sample_factor + 14.0))
    return round(sev, 1)


def _fmt_num(val: float, unit: str = "") -> str:
    txt = f"{val:.2f}" if abs(val) < 10.0 else f"{val:.1f}"
    return f"{txt} {unit}".strip()


def _build_verified_facts(
    *,
    metric_key: str,
    metric_label: str,
    unit: str,
    observed: float,
    baseline: float,
    expected: float | None,
    z_score: float,
    percentile: float,
    sample_size: int,
    severity_score: float,
    candidate_legs: list[QuantHandoffLeg],
) -> list[VerifiedNumericFact]:
    """Assemble exhaustive grounded numeric facts for the Editorial Fact-Grounding Validator."""
    delta_abs = round(observed - baseline, 3)
    delta_pct = (
        round(((observed - baseline) / max(abs(baseline), 1e-6)) * 100.0, 1)
        if abs(baseline) > 1e-6
        else 0.0
    )
    facts: list[VerifiedNumericFact] = [
        VerifiedNumericFact(
            key="observed_value",
            label=f"Observed {metric_label}",
            value=round(observed, 3),
            unit=unit,
            formatted=_fmt_num(observed, unit),
        ),
        VerifiedNumericFact(
            key="baseline_value",
            label=f"Baseline {metric_label}",
            value=round(baseline, 3),
            unit=unit,
            formatted=_fmt_num(baseline, unit),
        ),
        VerifiedNumericFact(
            key="delta_abs",
            label="Delta vs Baseline",
            value=delta_abs,
            unit=unit,
            formatted=f"{delta_abs:+.2f} {unit}".strip(),
        ),
        VerifiedNumericFact(
            key="delta_pct",
            label="Percent Delta vs Baseline",
            value=delta_pct,
            unit="%",
            formatted=f"{delta_pct:+.1f}%",
        ),
        VerifiedNumericFact(
            key="z_score",
            label="Z-Score",
            value=round(z_score, 2),
            unit="SD",
            formatted=f"{z_score:+.2f} SD",
        ),
        VerifiedNumericFact(
            key="percentile",
            label="Distribution Percentile",
            value=round(percentile, 1),
            unit="%",
            formatted=f"{percentile:.1f}th pct",
        ),
        VerifiedNumericFact(
            key="sample_size",
            label="Sample Size",
            value=float(sample_size),
            unit="games",
            formatted=f"{sample_size} games",
        ),
        VerifiedNumericFact(
            key="severity_score",
            label="Anomaly Severity Score",
            value=round(severity_score, 1),
            unit="/100",
            formatted=f"{severity_score:.1f}/100",
        ),
    ]
    if expected is not None and math.isfinite(expected):
        facts.append(
            VerifiedNumericFact(
                key="expected_value",
                label=f"Expected {metric_label}",
                value=round(expected, 3),
                unit=unit,
                formatted=_fmt_num(expected, unit),
            )
        )
        gap = round(observed - expected, 3)
        facts.append(
            VerifiedNumericFact(
                key="regression_gap",
                label="Observed Minus Expected",
                value=gap,
                unit=unit,
                formatted=f"{gap:+.2f} {unit}".strip(),
            )
        )

    for idx, leg in enumerate(candidate_legs):
        facts.append(
            VerifiedNumericFact(
                key=f"leg_{idx + 1}_line",
                label=f"{leg.entity_name} {leg.stat_label} Line",
                value=round(leg.line, 2),
                unit="",
                formatted=f"{leg.line:.1f}",
            )
        )
        facts.append(
            VerifiedNumericFact(
                key=f"leg_{idx + 1}_odds",
                label=f"{leg.entity_name} Market Odds",
                value=float(leg.american_odds),
                unit="american",
                formatted=f"{leg.american_odds:+d}",
            )
        )
        facts.append(
            VerifiedNumericFact(
                key=f"leg_{idx + 1}_projected_mean",
                label=f"{leg.entity_name} Projected Mean",
                value=round(leg.projected_mean, 2),
                unit="",
                formatted=f"{leg.projected_mean:.1f}",
            )
        )
    return facts


def _make_candidate_leg(
    *,
    league_id: LeagueId,
    entity_id: str,
    entity_name: str,
    team_abbr: str,
    position: str,
    stat_key: str,
    side: Literal["over", "under"],
    projected_mean: float,
    projected_std: float,
    sample_size: int,
    odds_lookup: dict[tuple[str, str, str], tuple[float, int, int]],
) -> QuantHandoffLeg:
    """Resolve an actionable `QuantHandoffLeg` from active odds or calibrated projections."""
    odds_hit = odds_lookup.get((entity_id, stat_key, side))
    if odds_hit is not None:
        line_val, odds_am, opp_am = odds_hit
    else:
        # Synthesize clean half-point prop line anchored near projection
        base = max(0.5, projected_mean)
        offset = -0.5 if side == "over" else 0.5
        line_val = round(max(0.5, base + offset) * 2.0) / 2.0
        odds_am = -110
        opp_am = derive_opposite_american_odds(-110)

    stat_label = stat_key.replace("_", " ").title()
    return QuantHandoffLeg(
        entity_id=entity_id,
        entity_name=entity_name,
        team_abbr=team_abbr,
        market_type="player_prop",
        stat_key=stat_key,
        stat_label=stat_label,
        side=side,
        line=round(line_val, 2),
        american_odds=normalize_american_odds(odds_am),
        opp_american_odds=normalize_american_odds(opp_am),
        projected_mean=round(projected_mean, 3),
        projected_std=round(max(projected_std, 0.25), 3),
        distribution_type=infer_distribution_type(stat_key),
        weibull_hazard_pct=get_weibull_hazard_pct(league_id, position, "ACTIVE_VERIFIED"),
        shrinkage_tau_pct=round(compute_dynamic_tau(sample_size, "player_prop") * 100.0, 2),
    )


def _persist_anomalies(con: duckdb.DuckDBPyConnection, briefs: list[AnomalyBrief]) -> None:
    """Idempotently upsert `AnomalyBrief` records into DuckDB `anomalies` table."""
    for brief in briefs:
        con.execute(
            """
            INSERT OR REPLACE INTO anomalies (
                anomaly_id, league_id, season, week_or_slate, anomaly_type,
                entity_type, entity_id, entity_name, team_abbr, opponent_abbr,
                game_id, metric_key, metric_label, window_label, observed_value,
                baseline_value, expected_value, z_score, percentile, sample_size,
                severity_score, headline_seed, verified_facts_json, chart_dataset_json,
                candidate_legs_json, detected_at_utc, status
            ) VALUES (
                ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
            )
            """,
            [
                brief.anomaly_id,
                brief.league_id,
                brief.season,
                brief.week_or_slate,
                brief.anomaly_type,
                brief.entity_type,
                brief.entity_id,
                brief.entity_name,
                brief.team_abbr,
                brief.opponent_abbr,
                brief.game_id,
                brief.metric_key,
                brief.metric_label,
                brief.window_label,
                brief.observed_value,
                brief.baseline_value,
                brief.expected_value,
                brief.z_score,
                brief.percentile,
                brief.sample_size,
                brief.severity_score,
                brief.headline_seed,
                json.dumps([f.model_dump(mode="json") for f in brief.verified_facts]),
                json.dumps([pt.model_dump(mode="json") for pt in brief.chart_dataset]),
                json.dumps([leg.model_dump(mode="json") for leg in brief.candidate_legs]),
                brief.detected_at_utc,
                "active",
            ],
        )


def scan_anomalies(
    con: duckdb.DuckDBPyConnection,
    league_id: LeagueId,
    *,
    persist: bool = True,
    max_anomalies: int = 12,
) -> list[AnomalyBrief]:
    """Scan DuckDB logs for Z-score, regression, matchup, and streak/split anomalies."""
    now_utc = datetime.now(UTC)

    # 1. Resolve active/latest season & upcoming games map by team_id
    slate_row = con.execute(
        """
        SELECT season, week_or_slate
        FROM games
        WHERE league_id = ? AND status = 'scheduled'
        ORDER BY start_time_utc ASC
        LIMIT 1
        """,
        [league_id],
    ).fetchone()
    if slate_row is None:
        slate_row = con.execute(
            """
            SELECT season, week_or_slate
            FROM games
            WHERE league_id = ?
            ORDER BY start_time_utc DESC
            LIMIT 1
            """,
            [league_id],
        ).fetchone()
    if slate_row is None:
        return []

    season = int(slate_row[0])
    week_or_slate = str(slate_row[1])

    upcoming_games = con.execute(
        """
        SELECT game_id, home_team_id, away_team_id, home_team_abbr, away_team_abbr
        FROM games
        WHERE league_id = ? AND season = ? AND week_or_slate = ?
        ORDER BY start_time_utc ASC
        """,
        [league_id, season, week_or_slate],
    ).fetchall()

    team_next_game: dict[str, tuple[str, str, str, bool]] = {}
    upcoming_gids: list[str] = []
    for gid, h_tid, a_tid, h_abbr, a_abbr in upcoming_games:
        gid_s = str(gid)
        upcoming_gids.append(gid_s)
        team_next_game[str(h_tid)] = (gid_s, str(a_tid), str(a_abbr), True)
        team_next_game[str(a_tid)] = (gid_s, str(h_tid), str(h_abbr), False)

    # Active odds lookup for upcoming games
    odds_lookup: dict[tuple[str, str, str], tuple[float, int, int]] = {}
    if upcoming_gids:
        placeholders = ",".join(["?"] * len(upcoming_gids))
        raw_odds = con.execute(
            f"""
            SELECT entity_id, stat_key, side, line, current_odds_american
            FROM odds_snapshots
            WHERE league_id = ? AND game_id IN ({placeholders}) AND market_type = 'player_prop'
            """,
            [league_id, *upcoming_gids],
        ).fetchall()
        opp_temp: dict[tuple[str, str, str], int] = {
            (str(r[0]), str(r[1]), str(r[2])): normalize_american_odds(int(r[4])) for r in raw_odds
        }
        for eid, skey, side_s, line_v, odds_v in raw_odds:
            eid_s, skey_s, side_str = str(eid), str(skey), str(side_s)
            opp_side = "under" if side_str == "over" else "over"
            o_am = normalize_american_odds(int(odds_v))
            opp_am = opp_temp.get((eid_s, skey_s, opp_side), derive_opposite_american_odds(o_am))
            odds_lookup[(eid_s, skey_s, side_str)] = (float(line_v), o_am, opp_am)

    # 2. Load active (non-OUT) players
    active_players: dict[str, tuple[str, str, str, str]] = {}
    for pid, full_name, tid, pos, _status_str, tabbr in con.execute(
        """
        SELECT p.player_id, p.full_name, p.team_id, p.position, p.status,
               COALESCE(t.abbreviation, '')
        FROM players p
        LEFT JOIN teams t ON p.team_id = t.team_id
        WHERE p.league_id = ? AND p.status != 'OUT'
        """,
        [league_id],
    ).fetchall():
        active_players[str(pid)] = (str(full_name), str(tid), str(pos).upper(), str(tabbr))

    # 3. Load chronological player_game_stats
    pstat_rows = con.execute(
        """
        SELECT player_id, player_name, team_id, team_abbr, opponent_abbr, game_id,
               week_or_slate, game_date, is_home, position, points_or_primary,
               secondary_stat, tertiary_stat, fantasy_points, sport_metrics
        FROM player_game_stats
        WHERE league_id = ?
        ORDER BY game_date ASC, game_id ASC
        """,
        [league_id],
    ).fetchall()

    logs_by_player: dict[str, list[dict[str, Any]]] = {}
    for row in pstat_rows:
        pid = str(row[0])
        if pid not in active_players:
            continue
        logs_by_player.setdefault(pid, []).append(
            {
                "player_name": str(row[1]),
                "team_id": str(row[2]),
                "team_abbr": str(row[3]),
                "opponent_abbr": str(row[4]),
                "game_id": str(row[5]),
                "week_or_slate": str(row[6]),
                "game_date": row[7],
                "is_home": bool(row[8]),
                "position": str(row[9]).upper(),
                "points_or_primary": float(row[10]),
                "secondary_stat": float(row[11]),
                "tertiary_stat": float(row[12]),
                "fantasy_points": float(row[13]),
                "sport_metrics": _parse_json(row[14]),
            }
        )

    # 4. Load team_game_stats for matchup chasm detection
    team_logs: dict[str, list[dict[str, Any]]] = {}
    for row in con.execute(
        """
        SELECT team_id, team_abbr, points_for, points_against, pace_or_plays,
               off_efficiency, def_efficiency, week_or_slate
        FROM team_game_stats
        WHERE league_id = ?
        ORDER BY game_date ASC, game_id ASC
        """,
        [league_id],
    ).fetchall():
        team_logs.setdefault(str(row[0]), []).append(
            {
                "team_abbr": str(row[1]),
                "points_for": float(row[2]),
                "points_against": float(row[3]),
                "pace_or_plays": float(row[4]),
                "off_efficiency": float(row[5]),
                "def_efficiency": float(row[6]),
                "week_or_slate": str(row[7]),
            }
        )

    detected_by_type: dict[AnomalyType, list[AnomalyBrief]] = {
        "Z_SCORE_OUTLIER": [],
        "REGRESSION_DIVERGENCE": [],
        "MATCHUP_CHASM": [],
        "STREAK_OR_SPLIT_SHOCK": [],
    }

    # =========================================================================
    # Detector A: Z_SCORE_OUTLIER (|z| >= 2.2 on L3/L5 vs peer & L10 baselines)
    # =========================================================================
    for metric_key, metric_label, unit, prop_stat in _OUTLIER_METRICS[league_id]:
        # Compute player L3, L5, L10 averages for this metric
        player_windows: list[
            tuple[str, float, float, float, float, int, list[tuple[str, float]]]
        ] = []
        for pid, logs in logs_by_player.items():
            series: list[tuple[str, float]] = []
            for log in logs:
                v = extract_stat_value(
                    metric_key,
                    log["points_or_primary"],
                    log["secondary_stat"],
                    log["tertiary_stat"],
                    log["fantasy_points"],
                    log["sport_metrics"],
                )
                if v is not None:
                    series.append((str(log["week_or_slate"]), v))
            if len(series) < 4:
                continue
            vals = [v for _, v in series]
            l3 = float(np.mean(vals[-3:]))
            l5 = float(np.mean(vals[-5:]))
            l10 = float(np.mean(vals[-10:]))
            p_std = float(np.std(vals, ddof=1)) if len(vals) >= 2 else 0.0
            player_windows.append((pid, l3, l5, l10, p_std, len(vals), series))

        if len(player_windows) < 3:
            continue

        peer_l5 = np.array([pw[2] for pw in player_windows], dtype=np.float64)
        peer_mean = float(np.mean(peer_l5))
        peer_std = float(np.std(peer_l5, ddof=1)) if peer_l5.size >= 2 else 0.0
        if peer_std <= 1e-6:
            continue

        for pid, l3, l5, l10, p_std, n_games, _series in player_windows:
            z_peer_l5 = _safe_z(l5, peer_mean, peer_std)
            z_self_l3 = _safe_z(l3, l10, max(p_std / math.sqrt(3.0), peer_std * 0.35))
            if abs(z_peer_l5) >= abs(z_self_l3):
                z_val, obs_val, base_val, win_label, sample_n = (
                    z_peer_l5,
                    l5,
                    peer_mean,
                    "L5 Rolling vs League",
                    min(5, n_games),
                )
            else:
                z_val, obs_val, base_val, win_label, sample_n = (
                    z_self_l3,
                    l3,
                    l10,
                    "L3 Rolling vs L10 Baseline",
                    min(3, n_games),
                )

            if abs(z_val) < Z_OUTLIER_THRESHOLD:
                continue

            full_name, tid, pos, tabbr = active_players[pid]
            next_info = team_next_game.get(tid)
            gid = next_info[0] if next_info is not None else None
            opp_abbr = next_info[2] if next_info is not None else None

            # Peer comparison chart_dataset with this player highlighted
            peer_sorted = sorted(player_windows, key=lambda item: item[2], reverse=True)
            chart_pts: list[ChartDataPoint] = []
            included_pids: set[str] = set()
            for rank_i, (p_other, _o3, o5, o10, _ostd, _on, _oser) in enumerate(peer_sorted[:10]):
                o_name, _otid, _opos, o_abbr = active_players[p_other]
                included_pids.add(p_other)
                chart_pts.append(
                    ChartDataPoint(
                        id=p_other,
                        label=f"{o_name} ({o_abbr})",
                        x=round(o10, 3),
                        y=round(o5, 3),
                        group="highlight" if p_other == pid else "peer",
                        secondary_value=round(o5 - o10, 3),
                        is_highlight=(p_other == pid),
                        meta={"rank": rank_i + 1, "team": o_abbr},
                    )
                )
            if pid not in included_pids:
                chart_pts.append(
                    ChartDataPoint(
                        id=pid,
                        label=f"{full_name} ({tabbr})",
                        x=round(l10, 3),
                        y=round(l5, 3),
                        group="highlight",
                        secondary_value=round(l5 - l10, 3),
                        is_highlight=True,
                        meta={"team": tabbr},
                    )
                )

            side: Literal["over", "under"] = "over" if z_val > 0 else "under"
            prop_vals = [
                v
                for log in logs_by_player[pid]
                if (
                    v := extract_stat_value(
                        prop_stat,
                        log["points_or_primary"],
                        log["secondary_stat"],
                        log["tertiary_stat"],
                        log["fantasy_points"],
                        log["sport_metrics"],
                    )
                )
                is not None
            ]
            p_mean_prop = (
                0.55 * float(np.mean(prop_vals)) + 0.45 * float(np.mean(prop_vals[-4:]))
                if prop_vals
                else max(obs_val, 1.0)
            )
            p_std_prop = (
                float(np.std(prop_vals, ddof=1))
                if len(prop_vals) >= 2
                else max(abs(p_mean_prop) * 0.25, 0.5)
            )
            cand_leg = _make_candidate_leg(
                league_id=league_id,
                entity_id=pid,
                entity_name=full_name,
                team_abbr=tabbr,
                position=pos,
                stat_key=prop_stat,
                side=side,
                projected_mean=p_mean_prop,
                projected_std=p_std_prop,
                sample_size=n_games,
                odds_lookup=odds_lookup,
            )

            pct = _z_to_percentile(z_val)
            sev = _severity_from_z(z_val, sample_n)
            direction_word = "Surging" if z_val > 0 else "Sinking"
            headline = (
                f"{full_name} {direction_word}: {_fmt_num(obs_val, unit)} {metric_label} "
                f"({z_val:+.2f} SD vs {_fmt_num(base_val, unit)})"
            )
            facts = _build_verified_facts(
                metric_key=metric_key,
                metric_label=metric_label,
                unit=unit,
                observed=obs_val,
                baseline=base_val,
                expected=None,
                z_score=z_val,
                percentile=pct,
                sample_size=sample_n,
                severity_score=sev,
                candidate_legs=[cand_leg],
            )
            detected_by_type["Z_SCORE_OUTLIER"].append(
                AnomalyBrief(
                    anomaly_id=f"anom-{league_id}-{season}-zscore-{pid}-{metric_key}",
                    league_id=league_id,
                    season=season,
                    week_or_slate=week_or_slate,
                    anomaly_type="Z_SCORE_OUTLIER",
                    entity_type="player",
                    entity_id=pid,
                    entity_name=full_name,
                    team_abbr=tabbr,
                    opponent_abbr=opp_abbr,
                    game_id=gid,
                    metric_key=metric_key,
                    metric_label=metric_label,
                    window_label=win_label,
                    observed_value=round(obs_val, 3),
                    baseline_value=round(base_val, 3),
                    expected_value=None,
                    z_score=round(z_val, 2),
                    percentile=pct,
                    sample_size=sample_n,
                    severity_score=sev,
                    headline_seed=headline,
                    verified_facts=facts,
                    chart_dataset=chart_pts,
                    candidate_legs=[cand_leg],
                    detected_at_utc=now_utc,
                )
            )

    # =========================================================================
    # Detector B: REGRESSION_DIVERGENCE (Actual vs Expected underlying metric)
    # =========================================================================
    for act_key, act_label, exp_key, exp_label, prop_stat in _REGRESSION_PAIRS[league_id]:
        rows_pair: list[tuple[str, float, float, int]] = []
        for pid, logs in logs_by_player.items():
            act_vals: list[float] = []
            exp_vals: list[float] = []
            for log in logs[-6:]:
                va = extract_stat_value(
                    act_key,
                    log["points_or_primary"],
                    log["secondary_stat"],
                    log["tertiary_stat"],
                    log["fantasy_points"],
                    log["sport_metrics"],
                )
                ve = extract_stat_value(
                    exp_key,
                    log["points_or_primary"],
                    log["secondary_stat"],
                    log["tertiary_stat"],
                    log["fantasy_points"],
                    log["sport_metrics"],
                )
                if va is not None and ve is not None:
                    act_vals.append(va)
                    exp_vals.append(ve)
            if len(act_vals) >= 4:
                rows_pair.append(
                    (pid, float(np.mean(act_vals)), float(np.mean(exp_vals)), len(act_vals))
                )

        if len(rows_pair) < 4:
            continue

        a_arr = np.array([r[1] for r in rows_pair], dtype=np.float64)
        e_arr = np.array([r[2] for r in rows_pair], dtype=np.float64)
        if float(np.std(e_arr)) <= 1e-6 or float(np.std(a_arr)) <= 1e-6:
            continue

        # Fit simple linear expected actual = slope * underlying + intercept
        slope, intercept = np.polyfit(e_arr, a_arr, 1)
        preds = slope * e_arr + intercept
        residuals = a_arr - preds
        res_std = float(np.std(residuals, ddof=1)) if residuals.size >= 2 else 0.0
        if res_std <= 1e-6:
            continue

        for idx, (pid, act_m, exp_raw_m, n_s) in enumerate(rows_pair):
            pred_val = float(preds[idx])
            z_reg = _safe_z(act_m, pred_val, res_std)
            if abs(z_reg) < 1.65:
                continue

            full_name, tid, pos, tabbr = active_players[pid]
            next_info = team_next_game.get(tid)
            gid = next_info[0] if next_info is not None else None
            opp_abbr = next_info[2] if next_info is not None else None

            # Positive regression buy-low if actual < expected (z_reg < 0 -> bet OVER)
            side = "over" if z_reg < 0 else "under"
            proj_mean = 0.5 * act_m + 0.5 * pred_val
            cand_leg = _make_candidate_leg(
                league_id=league_id,
                entity_id=pid,
                entity_name=full_name,
                team_abbr=tabbr,
                position=pos,
                stat_key=prop_stat,
                side=side,
                projected_mean=max(proj_mean, 0.5),
                projected_std=max(res_std * 1.35, 0.5),
                sample_size=n_s,
                odds_lookup=odds_lookup,
            )

            chart_pts = [
                ChartDataPoint(
                    id=r_pid,
                    label=f"{active_players[r_pid][0]} ({active_players[r_pid][3]})",
                    x=round(float(preds[r_i]), 3),
                    y=round(r_act, 3),
                    group="highlight" if r_pid == pid else "peer",
                    secondary_value=round(r_exp, 3),
                    is_highlight=(r_pid == pid),
                    meta={"expected_driver": exp_label, "team": active_players[r_pid][3]},
                )
                for r_i, (r_pid, r_act, r_exp, _rn) in enumerate(rows_pair[:12])
            ]
            if all(pt.id != pid for pt in chart_pts):
                chart_pts.append(
                    ChartDataPoint(
                        id=pid,
                        label=f"{full_name} ({tabbr})",
                        x=round(pred_val, 3),
                        y=round(act_m, 3),
                        group="highlight",
                        secondary_value=round(exp_raw_m, 3),
                        is_highlight=True,
                        meta={"expected_driver": exp_label, "team": tabbr},
                    )
                )

            pct = _z_to_percentile(z_reg)
            sev = _severity_from_z(z_reg, n_s)
            tag = "Positive Regression Buy-Low" if z_reg < 0 else "Overperformance Fade Alert"
            headline = (
                f"{full_name} {tag}: {act_m:.2f} {act_label} vs {pred_val:.2f} Expected "
                f"({z_reg:+.2f} SD)"
            )
            facts = _build_verified_facts(
                metric_key=act_key,
                metric_label=act_label,
                unit="",
                observed=act_m,
                baseline=float(np.mean(a_arr)),
                expected=pred_val,
                z_score=z_reg,
                percentile=pct,
                sample_size=n_s,
                severity_score=sev,
                candidate_legs=[cand_leg],
            )
            detected_by_type["REGRESSION_DIVERGENCE"].append(
                AnomalyBrief(
                    anomaly_id=f"anom-{league_id}-{season}-reg-{pid}-{act_key}",
                    league_id=league_id,
                    season=season,
                    week_or_slate=week_or_slate,
                    anomaly_type="REGRESSION_DIVERGENCE",
                    entity_type="player",
                    entity_id=pid,
                    entity_name=full_name,
                    team_abbr=tabbr,
                    opponent_abbr=opp_abbr,
                    game_id=gid,
                    metric_key=act_key,
                    metric_label=f"{act_label} vs {exp_label}",
                    window_label="L6 Actual vs Expected",
                    observed_value=round(act_m, 3),
                    baseline_value=round(float(np.mean(a_arr)), 3),
                    expected_value=round(pred_val, 3),
                    z_score=round(z_reg, 2),
                    percentile=pct,
                    sample_size=n_s,
                    severity_score=sev,
                    headline_seed=headline,
                    verified_facts=facts,
                    chart_dataset=chart_pts,
                    candidate_legs=[cand_leg],
                    detected_at_utc=now_utc,
                )
            )

    # =========================================================================
    # Detector C: MATCHUP_CHASM (Upcoming Defense Allowance Extreme vs Active Star)
    # =========================================================================
    team_pa_means: dict[str, tuple[str, float, int]] = {}
    for tid, tlogs in team_logs.items():
        if not tlogs:
            continue
        pa_vals = [float(x["points_against"]) for x in tlogs]
        team_pa_means[tid] = (str(tlogs[-1]["team_abbr"]), float(np.mean(pa_vals)), len(pa_vals))

    if len(team_pa_means) >= 3:
        pa_values = np.array([v[1] for v in team_pa_means.values()], dtype=np.float64)
        lg_pa_mean = float(np.mean(pa_values))
        lg_pa_std = float(np.std(pa_values, ddof=1)) if pa_values.size >= 2 else 0.0

        if lg_pa_std > 1e-6:
            for gid, h_tid, a_tid, h_abbr, a_abbr in upcoming_games:
                for att_tid, att_abbr, def_tid, def_abbr in (
                    (str(h_tid), str(h_abbr), str(a_tid), str(a_abbr)),
                    (str(a_tid), str(a_abbr), str(h_tid), str(h_abbr)),
                ):
                    def_info = team_pa_means.get(def_tid)
                    if def_info is None:
                        continue
                    _dabbr, def_pa, def_n = def_info
                    z_def = _safe_z(def_pa, lg_pa_mean, lg_pa_std)
                    if abs(z_def) < 1.25:
                        continue

                    # Find highest-production active attacker on `att_tid`
                    best_star: tuple[float, str] | None = None
                    for pid, (_fn, p_tid, _pos, _tabbr) in active_players.items():
                        if p_tid != att_tid:
                            continue
                        plogs = logs_by_player.get(pid, [])
                        if not plogs:
                            continue
                        avg_p = float(np.mean([x["points_or_primary"] for x in plogs]))
                        if best_star is None or avg_p > best_star[0]:
                            best_star = (avg_p, pid)

                    if best_star is None:
                        continue

                    star_pid = best_star[1]
                    star_name, _stid, star_pos, star_abbr = active_players[star_pid]
                    default_prop_stat = _OUTLIER_METRICS[league_id][0][3]
                    star_logs = logs_by_player[star_pid]
                    star_vals = [
                        v
                        for x in star_logs
                        if (
                            v := extract_stat_value(
                                default_prop_stat,
                                x["points_or_primary"],
                                x["secondary_stat"],
                                x["tertiary_stat"],
                                x["fantasy_points"],
                                x["sport_metrics"],
                            )
                        )
                        is not None
                    ]
                    if not star_vals:
                        star_vals = [x["points_or_primary"] for x in star_logs]

                    star_mean = float(np.mean(star_vals))
                    star_std = (
                        float(np.std(star_vals, ddof=1))
                        if len(star_vals) >= 2
                        else max(star_mean * 0.25, 1.0)
                    )
                    side = "over" if z_def > 0 else "under"
                    cand_leg = _make_candidate_leg(
                        league_id=league_id,
                        entity_id=star_pid,
                        entity_name=star_name,
                        team_abbr=star_abbr or att_abbr,
                        position=star_pos,
                        stat_key=default_prop_stat,
                        side=side,
                        projected_mean=star_mean * (1.0 + np.clip(z_def * 0.04, -0.1, 0.1)),
                        projected_std=star_std,
                        sample_size=len(star_vals),
                        odds_lookup=odds_lookup,
                    )

                    chart_pts = [
                        ChartDataPoint(
                            id=t_k,
                            label=t_abbr_v,
                            x=float(idx_t + 1),
                            y=round(t_pa_v, 2),
                            group="highlight" if t_k == def_tid else "peer",
                            is_highlight=(t_k == def_tid),
                            meta={"team": t_abbr_v, "sample_size": t_n_v},
                        )
                        for idx_t, (t_k, (t_abbr_v, t_pa_v, t_n_v)) in enumerate(
                            sorted(team_pa_means.items(), key=lambda kv: kv[1][1], reverse=True)
                        )
                    ]

                    pct = _z_to_percentile(z_def)
                    sev = _severity_from_z(z_def * 1.15, def_n)
                    label_dir = "Funnel Exploit" if z_def > 0 else "Lockdown Suppression"
                    headline = (
                        f"Matchup Chasm ({label_dir}): {att_abbr} vs {def_abbr} allowing "
                        f"{def_pa:.1f} pts/g ({z_def:+.2f} SD)"
                    )
                    facts = _build_verified_facts(
                        metric_key="points_against",
                        metric_label="Opponent Points Allowed",
                        unit="pts",
                        observed=def_pa,
                        baseline=lg_pa_mean,
                        expected=None,
                        z_score=z_def,
                        percentile=pct,
                        sample_size=def_n,
                        severity_score=sev,
                        candidate_legs=[cand_leg],
                    )
                    detected_by_type["MATCHUP_CHASM"].append(
                        AnomalyBrief(
                            anomaly_id=f"anom-{league_id}-{season}-chasm-{att_tid}-vs-{def_tid}",
                            league_id=league_id,
                            season=season,
                            week_or_slate=week_or_slate,
                            anomaly_type="MATCHUP_CHASM",
                            entity_type="matchup",
                            entity_id=star_pid,
                            entity_name=f"{att_abbr} vs {def_abbr} ({star_name})",
                            team_abbr=att_abbr,
                            opponent_abbr=def_abbr,
                            game_id=str(gid),
                            metric_key="points_against",
                            metric_label="Opponent Points Allowed",
                            window_label=f"Season ({def_n}G) Matchup",
                            observed_value=round(def_pa, 2),
                            baseline_value=round(lg_pa_mean, 2),
                            expected_value=None,
                            z_score=round(z_def, 2),
                            percentile=pct,
                            sample_size=def_n,
                            severity_score=sev,
                            headline_seed=headline,
                            verified_facts=facts,
                            chart_dataset=chart_pts,
                            candidate_legs=[cand_leg],
                            detected_at_utc=now_utc,
                        )
                    )

    # =========================================================================
    # Detector D: STREAK_OR_SPLIT_SHOCK (L3 Streak vs Prior Baseline OR Split)
    # =========================================================================
    for metric_key, metric_label, metric_unit, prop_stat in _OUTLIER_METRICS[league_id][:3]:
        for pid, logs in logs_by_player.items():
            if len(logs) < 6:
                continue
            series_all: list[tuple[str, float, bool]] = []
            for log in logs:
                v = extract_stat_value(
                    metric_key,
                    log["points_or_primary"],
                    log["secondary_stat"],
                    log["tertiary_stat"],
                    log["fantasy_points"],
                    log["sport_metrics"],
                )
                if v is not None:
                    series_all.append((str(log["week_or_slate"]), v, bool(log["is_home"])))
            if len(series_all) < 6:
                continue

            vals_all = [x[1] for x in series_all]
            season_mean = float(np.mean(vals_all))
            season_std = float(np.std(vals_all, ddof=1))
            if season_std <= 1e-6:
                continue

            prior_vals = vals_all[:-3]
            prior_mean = float(np.mean(prior_vals))
            prior_std = float(np.std(prior_vals, ddof=1)) if len(prior_vals) >= 2 else season_std
            eff_std = max(prior_std, season_std * 0.45, 1e-6)
            l3_mean = float(np.mean(vals_all[-3:]))
            z_streak = _safe_z(l3_mean, prior_mean, eff_std / math.sqrt(3.0))

            home_vals = [x[1] for x in series_all if x[2]]
            away_vals = [x[1] for x in series_all if not x[2]]
            z_split = 0.0
            if len(home_vals) >= 3 and len(away_vals) >= 3:
                split_diff = float(np.mean(home_vals)) - float(np.mean(away_vals))
                se_split = season_std * math.sqrt(1.0 / len(home_vals) + 1.0 / len(away_vals))
                z_split = _safe_z(split_diff, 0.0, max(se_split, 1e-6))

            if max(abs(z_streak), abs(z_split)) < 1.80:
                continue

            full_name, tid, pos, tabbr = active_players[pid]
            next_info = team_next_game.get(tid)
            gid = next_info[0] if next_info is not None else None
            opp_abbr = next_info[2] if next_info is not None else None

            if abs(z_streak) >= abs(z_split):
                z_use = z_streak
                obs_use = l3_mean
                base_use = prior_mean
                win_use = "L3 Rolling Streak vs Prior Baseline"
                sample_use = 3
                tag_txt = "Hot Streak Acceleration" if z_use > 0 else "Cold Stretch Slide"
            else:
                z_use = z_split
                obs_use = float(np.mean(home_vals))
                base_use = float(np.mean(away_vals))
                win_use = "Home vs Away Split"
                sample_use = len(home_vals)
                tag_txt = "Home/Away Split Shock"

            side = "over" if z_use > 0 else "under"
            cand_leg = _make_candidate_leg(
                league_id=league_id,
                entity_id=pid,
                entity_name=full_name,
                team_abbr=tabbr,
                position=pos,
                stat_key=prop_stat,
                side=side,
                projected_mean=0.55 * season_mean + 0.45 * l3_mean,
                projected_std=season_std,
                sample_size=len(vals_all),
                odds_lookup=odds_lookup,
            )

            # Chronological rolling trend chart_dataset
            recent_slice = series_all[-10:]
            chart_pts = [
                ChartDataPoint(
                    id=f"{pid}-g{i + 1}",
                    label=wk_lbl,
                    x=float(i + 1),
                    y=round(val_g, 2),
                    group="recent" if i >= len(recent_slice) - 3 else "baseline",
                    secondary_value=round(base_use, 2),
                    is_highlight=(i >= len(recent_slice) - 3),
                    meta={"is_home": is_h, "baseline": round(base_use, 2)},
                )
                for i, (wk_lbl, val_g, is_h) in enumerate(recent_slice)
            ]

            pct = _z_to_percentile(z_use)
            sev = _severity_from_z(z_use, sample_use)
            headline = (
                f"{full_name} {tag_txt}: {_fmt_num(obs_use, metric_unit)} vs "
                f"{_fmt_num(base_use, metric_unit)} ({z_use:+.2f} SD)"
            )
            facts = _build_verified_facts(
                metric_key=metric_key,
                metric_label=metric_label,
                unit=metric_unit,
                observed=obs_use,
                baseline=base_use,
                expected=None,
                z_score=z_use,
                percentile=pct,
                sample_size=sample_use,
                severity_score=sev,
                candidate_legs=[cand_leg],
            )
            detected_by_type["STREAK_OR_SPLIT_SHOCK"].append(
                AnomalyBrief(
                    anomaly_id=f"anom-{league_id}-{season}-streak-{pid}-{metric_key}",
                    league_id=league_id,
                    season=season,
                    week_or_slate=week_or_slate,
                    anomaly_type="STREAK_OR_SPLIT_SHOCK",
                    entity_type="player",
                    entity_id=pid,
                    entity_name=full_name,
                    team_abbr=tabbr,
                    opponent_abbr=opp_abbr,
                    game_id=gid,
                    metric_key=metric_key,
                    metric_label=metric_label,
                    window_label=win_use,
                    observed_value=round(obs_use, 3),
                    baseline_value=round(base_use, 3),
                    expected_value=None,
                    z_score=round(z_use, 2),
                    percentile=pct,
                    sample_size=sample_use,
                    severity_score=sev,
                    headline_seed=headline,
                    verified_facts=facts,
                    chart_dataset=chart_pts,
                    candidate_legs=[cand_leg],
                    detected_at_utc=now_utc,
                )
            )

    # 5. Diversified round-robin selection across all 4 AnomalyTypes sorted by severity_score
    for a_type in detected_by_type:
        detected_by_type[a_type].sort(
            key=lambda b: (b.severity_score, abs(b.z_score)), reverse=True
        )

    selected: list[AnomalyBrief] = []
    seen_ids: set[str] = set()
    type_order: tuple[AnomalyType, ...] = (
        "Z_SCORE_OUTLIER",
        "REGRESSION_DIVERGENCE",
        "MATCHUP_CHASM",
        "STREAK_OR_SPLIT_SHOCK",
    )

    # First guarantee top picks across each represented anomaly category
    round_idx = 0
    while len(selected) < max_anomalies:
        added_this_round = False
        for a_type in type_order:
            pool = detected_by_type[a_type]
            if round_idx < len(pool):
                cand_b = pool[round_idx]
                if cand_b.anomaly_id not in seen_ids:
                    selected.append(cand_b)
                    seen_ids.add(cand_b.anomaly_id)
                    added_this_round = True
                    if len(selected) >= max_anomalies:
                        break
        if not added_this_round:
            break
        round_idx += 1

    selected.sort(key=lambda b: b.severity_score, reverse=True)

    if persist and selected:
        _persist_anomalies(con, selected)

    return selected


def scan_all_anomalies(
    con: duckdb.DuckDBPyConnection,
    *,
    persist: bool = True,
    max_per_league: int = 12,
) -> list[AnomalyBrief]:
    """Run anomaly scans across every league present in DuckDB."""
    rows = con.execute("SELECT DISTINCT league_id FROM games ORDER BY league_id").fetchall()
    valid: tuple[LeagueId, ...] = ("nfl", "nba", "mlb", "nhl")
    all_briefs: list[AnomalyBrief] = []
    for (lid_raw,) in rows:
        lid = str(lid_raw)
        if lid in valid:
            typed_lid: LeagueId = lid
            all_briefs.extend(
                scan_anomalies(con, typed_lid, persist=persist, max_anomalies=max_per_league)
            )
    return all_briefs
