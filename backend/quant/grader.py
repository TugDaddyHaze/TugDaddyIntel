"""TugDaddyBets v2.0 CLV Calculator, Universal Settlement Grader & Performance Analytics.

Remediates v1.9.0 Defects #1 and #2:
- Strict decimal probability CLV in percentage points: locking `+110` vs closing `-110`
  produces `+4.76%` CLV (NEVER `+476%` from 100x probability-unit confusion).
- Universal settlement grading across ALL completed games (`status == 'final'`) regardless
  of week number or league (zero hardcoded week-number cutoffs).
- Computes cumulative equity curve, ROI%, decimal win rate, average CLV%, Brier Score
  calibration reliability bins, league/tier breakdowns, and settled pick audit ledger.
"""

from __future__ import annotations

import json
import math
import re
from datetime import UTC, datetime
from typing import Any, Literal

import duckdb
import numpy as np

from backend.quant.calibration import (
    american_to_decimal,
    american_to_implied_prob,
    derive_opposite_american_odds,
    evaluate_prop_causal,
    normalize_american_odds,
    power_devig,
)
from backend.quant.correlations import extract_stat_value, infer_distribution_type
from backend.quant.kelly import (
    DEFAULT_KELLY_FRACTION,
    MAX_GAME_EXPOSURE_PCT,
    MAX_LONGSHOT_PCT,
    MAX_SINGLE_PLAY_PCT,
    MAX_SLATE_EXPOSURE_PCT,
    SlateBetCandidate,
    allocate_slate_kelly,
)
from contracts.models import (
    BetSide,
    CalibrationBin,
    EquityPoint,
    LeagueId,
    MarketType,
    PerformanceBreakdownItem,
    PortfolioKPIs,
    PortfolioPerformanceResponse,
    PortfolioTier,
    RosterStatus,
    SettledPickRecord,
    SportFilter,
)

SettlementOutcome = Literal["won", "lost", "push", "void"]

_LEAGUE_LABELS: dict[LeagueId, str] = {
    "nfl": "NFL",
    "nba": "NBA",
    "mlb": "MLB",
    "nhl": "NHL",
}

_TIER_LABELS: dict[PortfolioTier, str] = {
    "core_single": "Tier 1: Core Alpha Singles",
    "correlated_parlay": "Tier 2: Correlated Parlays",
    "asymmetric_longshot": "Tier 3: Asymmetric Longshots",
}


def _slugify(text: str) -> str:
    cleaned = re.sub(r"[^a-zA-Z0-9]+", "-", text.strip().lower()).strip("-")
    return cleaned or "slate"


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


# =============================================================================
# 1. Closing Line Value (CLV) — Remediates Defect #1
# =============================================================================


def compute_clv_pct(
    bet_odds_american: int,
    closing_odds_american: int,
    *,
    bet_opp_odds_american: int | None = None,
    closing_opp_odds_american: int | None = None,
    bet_line: float | None = None,
    closing_line: float | None = None,
    side: BetSide = "over",
    line_std: float | None = None,
) -> float:
    """Compute Closing Line Value (CLV) strictly in percentage points from decimal probabilities.

    Remediates v1.9.0 Defect #1:
    - Uses decimal probabilities in (0, 1) so locking `+110` (0.47619) vs closing `-110`
      (0.52381) yields `+4.7619%` CLV (NEVER `+476%`).
    - When opposite-side quotes are provided for both entry and close, computes exact
      Power De-Vigged no-vig probability movement `(close_novig - bet_novig) * 100.0`.
    - Adds a bounded line-shift CLV term when `bet_line` and `closing_line` differ.
    """
    if bet_opp_odds_american is not None and closing_opp_odds_american is not None:
        p_bet, _ = power_devig(bet_odds_american, bet_opp_odds_american)
        p_close, _ = power_devig(closing_odds_american, closing_opp_odds_american)
    else:
        p_bet = american_to_implied_prob(bet_odds_american)
        p_close = american_to_implied_prob(closing_odds_american)

    price_clv_pct = (p_close - p_bet) * 100.0

    line_clv_pct = 0.0
    if (
        bet_line is not None
        and closing_line is not None
        and math.isfinite(bet_line)
        and math.isfinite(closing_line)
        and abs(closing_line - bet_line) > 1e-9
    ):
        if side == "over":
            favorable_delta = closing_line - bet_line
        elif side == "under":
            favorable_delta = bet_line - closing_line
        else:
            # Spread side: getting -2.5 vs -3.5 (or +4.5 vs +3.5) -> bet_line > closing_line
            favorable_delta = bet_line - closing_line

        scale = (
            float(line_std)
            if (line_std is not None and math.isfinite(line_std) and line_std > 1e-6)
            else max(abs(bet_line) * 0.25, 1.5)
        )
        line_clv_pct = max(-15.0, min(15.0, (favorable_delta / scale) * 3.5))

    total_clv = price_clv_pct + line_clv_pct
    if not math.isfinite(total_clv):
        return 0.0
    return round(total_clv, 4)


# =============================================================================
# 2. Leg Outcome Resolution & Universal Settlement Grader (Remediates Defect #2)
# =============================================================================


def grade_leg_outcome(
    actual_value: float,
    line: float,
    side: BetSide,
    market_type: MarketType = "player_prop",
) -> Literal["won", "lost", "push"]:
    """Determine exact settlement outcome (`won`, `lost`, `push`) for a single leg."""
    eps = 1e-9
    if market_type == "spread":
        cover_margin = actual_value + line
        if cover_margin > eps:
            return "won"
        if cover_margin < -eps:
            return "lost"
        return "push"

    if market_type == "moneyline":
        if actual_value > eps:
            return "won"
        if actual_value < -eps:
            return "lost"
        return "push"

    if side in ("over", "home"):
        if actual_value > line + eps:
            return "won"
        if actual_value < line - eps:
            return "lost"
        return "push"

    if actual_value < line - eps:
        return "won"
    if actual_value > line + eps:
        return "lost"
    return "push"


def _seed_historical_settled_slates(
    con: duckdb.DuckDBPyConnection,
    league_id: LeagueId,
    *,
    bankroll_reference: float = 10000.0,
    kelly_fraction: float = DEFAULT_KELLY_FRACTION,
) -> int:
    """Backfill deterministic, zero-lookahead historical portfolios on completed slates.

    Invoked ONLY when `portfolio_legs` currently has 0 rows tied to completed (`final`)
    games for `league_id` so that a freshly seeded replay warehouse immediately possesses
    a rich multi-week settled ledger, equity curve, CLV distribution, and Brier curve
    regardless of whether `build_all_portfolios` runs before or after `grade_settled_picks`.
    """
    existing = con.execute(
        """
        SELECT COUNT(*)
        FROM portfolio_legs pl
        JOIN games g ON pl.game_id = g.game_id
        WHERE pl.league_id = ? AND g.status = 'final'
        """,
        [league_id],
    ).fetchone()
    if existing is not None and int(existing[0]) > 0:
        return 0

    completed_slates = con.execute(
        """
        SELECT season, week_or_slate, MIN(start_time_utc) AS first_start
        FROM games
        WHERE league_id = ? AND status = 'final'
        GROUP BY season, week_or_slate
        ORDER BY first_start ASC
        """,
        [league_id],
    ).fetchall()
    if not completed_slates:
        return 0

    # Preload player roster info & chronological player_game_stats
    player_info: dict[str, tuple[str, str, str, RosterStatus]] = {}
    for pid, tid, pos, status_str, tabbr in con.execute(
        """
        SELECT p.player_id, p.team_id, p.position, p.status, COALESCE(t.abbreviation, '')
        FROM players p
        LEFT JOIN teams t ON p.team_id = t.team_id
        WHERE p.league_id = ?
        """,
        [league_id],
    ).fetchall():
        st: RosterStatus = (
            "OUT"
            if str(status_str) == "OUT"
            else "QUESTIONABLE"
            if str(status_str) == "QUESTIONABLE"
            else "ACTIVE_VERIFIED"
        )
        player_info[str(pid)] = (str(tid), str(pos).upper(), str(tabbr), st)

    all_stat_rows = con.execute(
        """
        SELECT player_id, game_id, game_date, points_or_primary, secondary_stat,
               tertiary_stat, fantasy_points, sport_metrics
        FROM player_game_stats
        WHERE league_id = ?
        ORDER BY game_date ASC, game_id ASC
        """,
        [league_id],
    ).fetchall()

    stats_by_player: dict[str, list[dict[str, Any]]] = {}
    for row in all_stat_rows:
        stats_by_player.setdefault(str(row[0]), []).append(
            {
                "game_id": str(row[1]),
                "game_date": row[2],
                "points_or_primary": float(row[3]),
                "secondary_stat": float(row[4]),
                "tertiary_stat": float(row[5]),
                "fantasy_points": float(row[6]),
                "sport_metrics": _parse_json(row[7]),
            }
        )

    inserted_legs = 0
    for season_raw, slate_raw, first_start in completed_slates:
        season = int(season_raw)
        slate = str(slate_raw)
        portfolio_id = f"hist-{league_id}-{season}-{_slugify(slate)}"

        slate_games = con.execute(
            """
            SELECT game_id, home_team_id, away_team_id, home_team_abbr, away_team_abbr,
                   start_time_utc
            FROM games
            WHERE league_id = ? AND season = ? AND week_or_slate = ? AND status = 'final'
            ORDER BY start_time_utc ASC, game_id ASC
            """,
            [league_id, season, slate],
        ).fetchall()
        if not slate_games:
            continue

        g_map = {str(r[0]): (str(r[1]), str(r[2]), str(r[3]), str(r[4]), r[5]) for r in slate_games}
        g_ids = list(g_map.keys())
        placeholders = ",".join(["?"] * len(g_ids))
        odds_rows = con.execute(
            f"""
            SELECT game_id, market_type, entity_id, entity_name, stat_key, side,
                   line, open_odds_american, current_odds_american, closing_odds_american
            FROM odds_snapshots
            WHERE league_id = ? AND game_id IN ({placeholders}) AND market_type = 'player_prop'
            ORDER BY game_id, entity_id, stat_key, side
            """,
            [league_id, *g_ids],
        ).fetchall()
        if not odds_rows:
            continue

        # Map opposite side open odds for Power De-Vig
        opp_lookup: dict[tuple[str, str, str, str], int] = {}
        for r in odds_rows:
            opp_lookup[(str(r[0]), str(r[2]), str(r[4]), str(r[5]))] = normalize_american_odds(
                int(r[7])
            )

        # Evaluate strictly with prior-date observations (zero lookahead!)
        best_per_prop: dict[tuple[str, str, str], tuple[float, dict[str, Any]]] = {}
        for r in odds_rows:
            gid = str(r[0])
            eid = str(r[2])
            ename = str(r[3])
            skey = str(r[4])
            side_raw = str(r[5])
            if side_raw not in ("over", "under"):
                continue
            side: BetSide = side_raw  # type: ignore[assignment]
            line_val = float(r[6])
            open_odds = normalize_american_odds(int(r[7]))
            opp_side = "under" if side == "over" else "over"
            opp_odds = opp_lookup.get(
                (gid, eid, skey, opp_side), derive_opposite_american_odds(open_odds)
            )

            _p_tid, pos, t_abbr, r_status = player_info.get(
                eid, (g_map[gid][0], "WR", g_map[gid][2], "ACTIVE_VERIFIED")
            )
            if r_status == "OUT":
                continue

            game_start = g_map[gid][4]
            cutoff_date = game_start.date() if isinstance(game_start, datetime) else None
            prior_vals: list[float] = []
            for log in stats_by_player.get(eid, []):
                if log["game_id"] == gid:
                    continue
                if cutoff_date is not None and log["game_date"] >= cutoff_date:
                    continue
                v = extract_stat_value(
                    skey,
                    log["points_or_primary"],
                    log["secondary_stat"],
                    log["tertiary_stat"],
                    log["fantasy_points"],
                    log["sport_metrics"],
                )
                if v is not None:
                    prior_vals.append(v)

            s_mean = float(np.mean(prior_vals)) if prior_vals else line_val
            l4_mean = float(np.mean(prior_vals[-4:])) if prior_vals else line_val
            emp_std = (
                float(np.std(prior_vals, ddof=1))
                if len(prior_vals) >= 2
                else max(abs(line_val) * 0.25, 0.75)
            )

            ev_res = evaluate_prop_causal(
                league_id=league_id,
                entity_key=f"{gid}:{eid}",
                stat_key=skey,
                position=pos,
                side=side,
                line=line_val,
                odds_american=open_odds,
                season_mean=s_mean,
                recent_l4_mean=l4_mean,
                empirical_std=emp_std,
                sample_size=len(prior_vals),
                opp_odds_american=opp_odds,
                market_type="player_prop",
                distribution_type=infer_distribution_type(skey),
                roster_status=r_status,
            )
            # Keep genuine positive-EV historical entries (or small market-edge entries for week 1)
            if ev_res.ev_pct <= 0.0:
                continue

            mkey = (gid, eid, skey)
            prev = best_per_prop.get(mkey)
            if prev is None or ev_res.ev_pct > prev[0]:
                matchup = f"{g_map[gid][3]} @ {g_map[gid][2]}"
                best_per_prop[mkey] = (
                    ev_res.ev_pct,
                    {
                        "game_id": gid,
                        "matchup_label": matchup,
                        "entity_id": eid,
                        "entity_name": ename,
                        "team_abbr": t_abbr or g_map[gid][2],
                        "stat_key": skey,
                        "side": side,
                        "line": line_val,
                        "odds": open_odds,
                        "eval": ev_res,
                        "start_time_utc": game_start,
                    },
                )

        ranked = [
            rec for _ev, rec in sorted(best_per_prop.values(), key=lambda x: x[0], reverse=True)
        ]
        selected = ranked[:4]
        if not selected:
            continue

        # Size with exact hard-capped Fractional Kelly
        candidates: list[SlateBetCandidate] = []
        draft_meta: list[tuple[str, PortfolioTier, dict[str, Any]]] = []
        for idx, rec in enumerate(selected):
            tier: PortfolioTier = (
                "asymmetric_longshot"
                if (idx == len(selected) - 1 and american_to_decimal(rec["odds"]) >= 2.1)
                else "core_single"
            )
            entry_id = f"{portfolio_id}-e{idx + 1}"
            candidates.append(
                SlateBetCandidate(
                    entry_id=entry_id,
                    game_id=rec["game_id"],
                    tier=tier,
                    win_prob=rec["eval"].p_adj,
                    decimal_odds=american_to_decimal(rec["odds"]),
                    roster_status=rec["eval"].roster_status,
                )
            )
            draft_meta.append((entry_id, tier, rec))

        alloc = allocate_slate_kelly(
            candidates,
            kelly_fraction=kelly_fraction,
            max_single_pct=MAX_SINGLE_PLAY_PCT,
            max_longshot_pct=MAX_LONGSHOT_PCT,
            max_game_pct=MAX_GAME_EXPOSURE_PCT,
            max_slate_pct=MAX_SLATE_EXPOSURE_PCT,
        )

        valid_meta = [
            (eid, tier, rec)
            for eid, tier, rec in draft_meta
            if alloc.stakes_pct.get(eid, 0.0) > 0.0
        ]
        if not valid_meta:
            continue

        total_alloc = alloc.total_allocated_pct
        weighted_ev = round(
            sum(rec["eval"].ev_pct * alloc.stakes_pct[eid] for eid, _t, rec in valid_meta)
            / max(total_alloc, 1e-9),
            2,
        )
        con.execute(
            """
            INSERT OR REPLACE INTO portfolios (
                portfolio_id, league_id, season, week_or_slate, generated_at_utc,
                bankroll_reference, kelly_fraction, allocation_profile,
                max_parlay_appearances_per_player, total_allocated_pct,
                max_single_play_cap_pct, max_game_exposure_cap_pct,
                max_slate_exposure_cap_pct, expected_portfolio_ev_pct,
                active_units, exposure_by_game_json, atomic_distribution_json, status
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            [
                portfolio_id,
                league_id,
                season,
                slate,
                first_start,
                bankroll_reference,
                kelly_fraction,
                "70/30 High-Floor Anti-Fragile",
                1,
                total_alloc,
                MAX_SINGLE_PLAY_PCT,
                MAX_GAME_EXPOSURE_PCT,
                MAX_SLATE_EXPOSURE_PCT,
                weighted_ev,
                total_alloc,
                "[]",
                None,
                "active",
            ],
        )

        for entry_id, tier, rec in valid_meta:
            ev = rec["eval"]
            stake_pct = alloc.stakes_pct[entry_id]
            units = alloc.units[entry_id]
            leg_id = f"{entry_id}-leg-1"
            con.execute(
                """
                INSERT OR REPLACE INTO portfolio_legs (
                    leg_id, portfolio_id, entry_id, tier, bet_type, league_id,
                    game_id, matchup_label, entity_id, entity_name, team_abbr,
                    market_type, stat_key, stat_label, side, line, odds_american,
                    entry_american_odds, book_implied_prob, model_prob_raw,
                    model_prob_surv, model_prob, weibull_hazard_pct, shrinkage_tau_pct,
                    vig_hold_pct, roster_status, weather_risk_score, conviction_score,
                    conviction_tier, guardrail_badge, independent_entry_prob,
                    correlated_entry_prob, correlation_lift_pct, ev_raw_pct, ev_pct,
                    kelly_raw_pct, recommended_stake_pct, recommended_units,
                    guardrail_caps_json, multi_book_json, script_scenarios_json,
                    closing_odds_american, clv_pct, actual_stat_value,
                    settlement_status, pnl_units, rationale, settled_at_utc, created_at_utc
                ) VALUES (
                    ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
                    ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
                    ?, ?, ?, ?, ?, ?, ?, ?, ?
                )
                """,
                [
                    leg_id,
                    portfolio_id,
                    entry_id,
                    tier,
                    "single",
                    league_id,
                    rec["game_id"],
                    rec["matchup_label"],
                    rec["entity_id"],
                    rec["entity_name"],
                    rec["team_abbr"],
                    "player_prop",
                    rec["stat_key"],
                    rec["stat_key"].replace("_", " ").title(),
                    rec["side"],
                    rec["line"],
                    rec["odds"],
                    rec["odds"],
                    ev.book_implied_prob,
                    ev.p_raw,
                    ev.p_surv,
                    ev.p_adj,
                    ev.weibull_hazard_pct,
                    ev.shrinkage_tau_pct,
                    ev.vig_hold_pct,
                    ev.roster_status,
                    ev.weather_risk_score,
                    ev.conviction_score,
                    ev.conviction_tier,
                    ev.guardrail_badge,
                    ev.p_adj,
                    ev.p_adj,
                    0.0,
                    ev.ev_raw_pct,
                    ev.ev_pct,
                    alloc.kelly_raw_pct[entry_id],
                    stake_pct,
                    units,
                    json.dumps(alloc.caps_applied[entry_id]),
                    None,
                    "[]",
                    None,
                    None,
                    None,
                    "pending",
                    None,
                    f"Historical {slate} causal calibration (+{ev.ev_pct:.1f}% EV).",
                    None,
                    rec["start_time_utc"],
                ],
            )
            inserted_legs += 1

    return inserted_legs


def grade_settled_picks(
    con: duckdb.DuckDBPyConnection,
    league_id: LeagueId | None = None,
    *,
    seed_historical_if_empty: bool = True,
    bankroll_reference: float = 10000.0,
    kelly_fraction: float = DEFAULT_KELLY_FRACTION,
) -> int:
    """Grade ALL pending portfolio picks whose games are `status == 'final'` across ALL weeks.

    Remediates v1.9.0 Defect #2: zero hardcoded week-number cutoffs or static bye tables.
    Returns the exact number of graded portfolio legs.
    """
    if seed_historical_if_empty:
        target_leagues: list[LeagueId]
        if league_id is not None:
            target_leagues = [league_id]
        else:
            raw_lids = con.execute(
                "SELECT DISTINCT league_id FROM games ORDER BY league_id"
            ).fetchall()
            valid: tuple[LeagueId, ...] = ("nfl", "nba", "mlb", "nhl")
            target_leagues = [
                str(r[0])  # type: ignore[misc]
                for r in raw_lids
                if str(r[0]) in valid
            ]
        for lid in target_leagues:
            _seed_historical_settled_slates(
                con,
                lid,
                bankroll_reference=bankroll_reference,
                kelly_fraction=kelly_fraction,
            )

    # Query ALL pending legs on final games across ALL weeks/slates (ZERO week filter!)
    where_league = "AND pl.league_id = ?" if league_id is not None else ""
    params: list[Any] = [league_id] if league_id is not None else []
    pending_rows = con.execute(
        f"""
        SELECT pl.leg_id, pl.portfolio_id, pl.entry_id, pl.bet_type, pl.league_id,
               pl.game_id, pl.entity_id, pl.market_type, pl.stat_key, pl.side,
               pl.line, pl.odds_american, pl.entry_american_odds, pl.recommended_units,
               g.home_team_id, g.away_team_id, g.home_score, g.away_score, g.start_time_utc
        FROM portfolio_legs pl
        JOIN games g ON pl.game_id = g.game_id
        WHERE pl.settlement_status = 'pending'
          AND g.status = 'final'
          {where_league}
        ORDER BY g.start_time_utc ASC, pl.entry_id ASC, pl.leg_id ASC
        """,
        params,
    ).fetchall()

    if not pending_rows:
        return 0

    # Group pending legs by entry_id so multi-leg parlays settle jointly
    entries_legs: dict[str, list[tuple[Any, ...]]] = {}
    game_ids_set: set[str] = set()
    for row in pending_rows:
        entries_legs.setdefault(str(row[2]), []).append(row)
        game_ids_set.add(str(row[5]))

    g_list = sorted(game_ids_set)
    placeholders = ",".join(["?"] * len(g_list))

    # Preload actual player_game_stats for these final games
    pstats_map: dict[tuple[str, str], dict[str, Any]] = {}
    for row in con.execute(
        f"""
        SELECT game_id, player_id, points_or_primary, secondary_stat,
               tertiary_stat, fantasy_points, sport_metrics
        FROM player_game_stats
        WHERE game_id IN ({placeholders})
        """,
        g_list,
    ).fetchall():
        pstats_map[(str(row[0]), str(row[1]))] = {
            "points_or_primary": float(row[2]),
            "secondary_stat": float(row[3]),
            "tertiary_stat": float(row[4]),
            "fantasy_points": float(row[5]),
            "sport_metrics": _parse_json(row[6]),
        }

    # Preload closing odds & lines from odds_snapshots
    closing_map: dict[tuple[str, str, str, str, str], tuple[int, float | None]] = {}
    for row in con.execute(
        f"""
        SELECT game_id, market_type, entity_id, stat_key, side,
               COALESCE(closing_odds_american, current_odds_american),
               COALESCE(closing_line, line)
        FROM odds_snapshots
        WHERE game_id IN ({placeholders})
        """,
        g_list,
    ).fetchall():
        closing_map[(str(row[0]), str(row[1]), str(row[2]), str(row[3]), str(row[4]))] = (
            normalize_american_odds(int(row[5])),
            float(row[6]) if row[6] is not None else None,
        )

    graded_count = 0
    touched_portfolios: set[str] = set()
    now_utc = datetime.now(UTC)

    for _entry_id, legs in entries_legs.items():
        leg_results: list[tuple[str, SettlementOutcome, float | None, int, float]] = []
        entry_units = float(legs[0][13])
        entry_odds = normalize_american_odds(int(legs[0][12]))
        bet_type = str(legs[0][3])
        settled_ts = legs[0][18] if isinstance(legs[0][18], datetime) else now_utc

        for row in legs:
            leg_id = str(row[0])
            pf_id = str(row[1])
            touched_portfolios.add(pf_id)
            gid = str(row[5])
            eid = str(row[6])
            mtype_raw = str(row[7])
            mtype: MarketType = (
                mtype_raw  # type: ignore[assignment]
                if mtype_raw in ("moneyline", "spread", "total", "player_prop")
                else "player_prop"
            )
            skey = str(row[8])
            side_raw = str(row[9])
            side: BetSide = (
                side_raw  # type: ignore[assignment]
                if side_raw in ("over", "under", "home", "away")
                else "over"
            )
            line_val = float(row[10])
            leg_odds = normalize_american_odds(int(row[11]))
            home_score = row[16]
            away_score = row[17]

            close_info = closing_map.get((gid, mtype, eid, skey, side))
            closing_odds = close_info[0] if close_info is not None else leg_odds
            closing_line = close_info[1] if close_info is not None else line_val
            clv = compute_clv_pct(
                bet_odds_american=leg_odds,
                closing_odds_american=closing_odds,
                bet_line=line_val,
                closing_line=closing_line,
                side=side,
            )

            actual_val: float | None = None
            outcome: SettlementOutcome = "void"
            if mtype == "player_prop":
                ps = pstats_map.get((gid, eid))
                if ps is not None:
                    actual_val = extract_stat_value(
                        skey,
                        ps["points_or_primary"],
                        ps["secondary_stat"],
                        ps["tertiary_stat"],
                        ps["fantasy_points"],
                        ps["sport_metrics"],
                    )
                    if actual_val is not None:
                        outcome = grade_leg_outcome(actual_val, line_val, side, mtype)
            else:
                if home_score is not None and away_score is not None:
                    h_sc = float(home_score)
                    a_sc = float(away_score)
                    if mtype == "total":
                        actual_val = h_sc + a_sc
                    elif side == "away":
                        actual_val = a_sc - h_sc
                    else:
                        actual_val = h_sc - a_sc
                    outcome = grade_leg_outcome(actual_val, line_val, side, mtype)

            leg_results.append((leg_id, outcome, actual_val, closing_odds, clv))

        # Resolve joint entry status & PnL
        outcomes = [r[1] for r in leg_results]
        if bet_type == "single" or len(leg_results) == 1:
            entry_status = outcomes[0]
            eff_dec = american_to_decimal(entry_odds)
        else:
            if "lost" in outcomes:
                entry_status = "lost"
                eff_dec = american_to_decimal(entry_odds)
            elif all(o in ("push", "void") for o in outcomes):
                entry_status = "push" if "push" in outcomes else "void"
                eff_dec = 1.0
            else:
                entry_status = "won"
                # Re-price active winning legs if any leg pushed/voided
                if any(o in ("push", "void") for o in outcomes):
                    eff_dec = 1.0
                    for r_row, res in zip(legs, leg_results, strict=True):
                        if res[1] == "won":
                            eff_dec *= american_to_decimal(int(r_row[11]))
                else:
                    eff_dec = american_to_decimal(entry_odds)

        if entry_status == "won":
            entry_pnl = round(entry_units * (eff_dec - 1.0), 4)
        elif entry_status == "lost":
            entry_pnl = round(-entry_units, 4)
        else:
            entry_pnl = 0.0

        for leg_id, _leg_out, actual_val, closing_odds, clv in leg_results:
            con.execute(
                """
                UPDATE portfolio_legs
                SET closing_odds_american = ?,
                    clv_pct = ?,
                    actual_stat_value = ?,
                    settlement_status = ?,
                    pnl_units = ?,
                    settled_at_utc = ?
                WHERE leg_id = ?
                """,
                [
                    closing_odds,
                    clv,
                    actual_val,
                    entry_status,
                    entry_pnl,
                    settled_ts,
                    leg_id,
                ],
            )
            graded_count += 1

    # Mark portfolios settled when zero pending legs remain
    for pf_id in touched_portfolios:
        rem = con.execute(
            """
            SELECT COUNT(*) FROM portfolio_legs
            WHERE portfolio_id = ? AND settlement_status = 'pending'
            """,
            [pf_id],
        ).fetchone()
        if rem is not None and int(rem[0]) == 0:
            con.execute(
                "UPDATE portfolios SET status = 'settled' WHERE portfolio_id = ?",
                [pf_id],
            )

    return graded_count


# =============================================================================
# 3. Portfolio Performance Telemetry, Equity Curve, CLV & Brier Calibration
# =============================================================================


def _compute_breakdown_item(
    key: str,
    label: str,
    records: list[dict[str, Any]],
) -> PerformanceBreakdownItem:
    """Compute Win Rate, ROI%, Avg CLV%, and PnL units for a slice of settled tickets."""
    if not records:
        return PerformanceBreakdownItem(
            key=key,
            label=label,
            picks_count=0,
            win_rate=0.0,
            roi_pct=0.0,
            avg_clv_pct=0.0,
            pnl_units=0.0,
        )
    decided = [r for r in records if r["status"] in ("won", "lost")]
    wins = sum(1 for r in decided if r["status"] == "won")
    win_rate = float(wins) / float(len(decided)) if decided else 0.0
    total_staked = sum(float(r["units"]) for r in records)
    pnl = sum(float(r["pnl_units"]) for r in records)
    roi_pct = (pnl / max(total_staked, 1e-9)) * 100.0 if total_staked > 0.0 else 0.0
    avg_clv = float(np.mean([float(r["clv_pct"]) for r in records]))
    return PerformanceBreakdownItem(
        key=key,
        label=label,
        picks_count=len(records),
        win_rate=round(min(1.0, max(0.0, win_rate)), 4),
        roi_pct=round(roi_pct, 2),
        avg_clv_pct=round(avg_clv, 2),
        pnl_units=round(pnl, 3),
    )


def compute_portfolio_performance(
    con: duckdb.DuckDBPyConnection,
    sport: SportFilter = "all",
    *,
    bankroll_reference: float = 10000.0,
) -> PortfolioPerformanceResponse:
    """Compute cumulative equity curve, ROI%, Win Rate, CLV%, Brier calibration & settled ledger."""
    where_clause = "AND league_id = ?" if sport != "all" else ""
    params: list[Any] = [sport] if sport != "all" else []

    # Deduplicate multi-leg parlays to 1 ticket row per entry_id
    settled_rows = con.execute(
        f"""
        SELECT entry_id,
               ANY_VALUE(league_id) AS league_id,
               ANY_VALUE(tier) AS tier,
               ANY_VALUE(matchup_label) AS matchup_label,
               STRING_AGG(
                   entity_name || ' ' || UPPER(side) || ' '
                   || CAST(ROUND(line, 1) AS VARCHAR),
                   ' + '
               ) AS title,
               ANY_VALUE(entry_american_odds) AS entry_american_odds,
               ANY_VALUE(correlated_entry_prob) AS model_prob,
               AVG(COALESCE(clv_pct, 0.0)) AS avg_clv_pct,
               ANY_VALUE(recommended_units) AS recommended_units,
               ANY_VALUE(settlement_status) AS settlement_status,
               ANY_VALUE(COALESCE(pnl_units, 0.0)) AS pnl_units,
               MAX(COALESCE(settled_at_utc, created_at_utc)) AS settled_at_utc
        FROM portfolio_legs
        WHERE settlement_status IN ('won', 'lost', 'push', 'void')
          {where_clause}
        GROUP BY entry_id
        ORDER BY settled_at_utc ASC, entry_id ASC
        """,
        params,
    ).fetchall()

    # Active pending portfolio exposure & units
    active_rows = con.execute(
        f"""
        SELECT COALESCE(SUM(active_units), 0.0), COALESCE(SUM(total_allocated_pct), 0.0),
               COUNT(*)
        FROM portfolios
        WHERE status = 'active'
          {where_clause}
        """,
        params,
    ).fetchone()
    active_units = round(float(active_rows[0]), 4) if active_rows is not None else 0.0
    active_pf_count = int(active_rows[2]) if active_rows is not None else 0
    raw_exposure = float(active_rows[1]) if active_rows is not None else 0.0
    # Average across leagues when sport == 'all' so exposure stays cleanly on the 0-18% slate scale
    active_exposure_pct = (
        min(18.0, round(raw_exposure / float(max(active_pf_count, 1)), 4))
        if sport == "all"
        else min(18.0, round(raw_exposure, 4))
    )

    records: list[dict[str, Any]] = []
    for row in settled_rows:
        lid_raw = str(row[1])
        if lid_raw not in ("nfl", "nba", "mlb", "nhl"):
            continue
        lid: LeagueId = lid_raw  # type: ignore[assignment]
        tier_raw = str(row[2])
        tier: PortfolioTier = (
            tier_raw  # type: ignore[assignment]
            if tier_raw in ("core_single", "correlated_parlay", "asymmetric_longshot")
            else "core_single"
        )
        status_raw = str(row[9])
        st: SettlementOutcome = (
            status_raw  # type: ignore[assignment]
            if status_raw in ("won", "lost", "push", "void")
            else "void"
        )
        settled_dt = row[11] if isinstance(row[11], datetime) else datetime.now(UTC)
        if settled_dt.tzinfo is None:
            settled_dt = settled_dt.replace(tzinfo=UTC)

        records.append(
            {
                "entry_id": str(row[0]),
                "league_id": lid,
                "tier": tier,
                "matchup_label": str(row[3]),
                "title": str(row[4]),
                "odds": int(row[5]),
                "model_prob": float(np.clip(float(row[6]), 0.0, 1.0)),
                "clv_pct": round(float(row[7]), 4),
                "units": max(0.0, float(row[8])),
                "status": st,
                "pnl_units": round(float(row[10]), 4),
                "settled_at_utc": settled_dt,
            }
        )

    # Core KPIs
    decided = [r for r in records if r["status"] in ("won", "lost")]
    wins = sum(1 for r in decided if r["status"] == "won")
    win_rate = float(wins) / float(len(decided)) if decided else 0.0
    cum_pnl = sum(float(r["pnl_units"]) for r in records)
    total_staked = sum(float(r["units"]) for r in records)
    roi_pct = (cum_pnl / max(total_staked, 1e-9)) * 100.0 if total_staked > 0.0 else 0.0
    avg_clv_pct = float(np.mean([float(r["clv_pct"]) for r in records])) if records else 0.0
    brier_score = (
        float(
            np.mean(
                [
                    (float(r["model_prob"]) - (1.0 if r["status"] == "won" else 0.0)) ** 2
                    for r in decided
                ]
            )
        )
        if decided
        else 0.0
    )

    kpis = PortfolioKPIs(
        bankroll_reference=bankroll_reference,
        cumulative_pnl_units=round(cum_pnl, 3),
        roi_pct=round(roi_pct, 2),
        win_rate=round(min(1.0, max(0.0, win_rate)), 4),
        avg_clv_pct=round(avg_clv_pct, 2),
        brier_score=round(min(1.0, max(0.0, brier_score)), 4),
        active_units=active_units,
        active_exposure_pct=active_exposure_pct,
        max_slate_exposure_cap_pct=MAX_SLATE_EXPOSURE_PCT,
        settled_picks_count=len(records),
    )

    # Chronological Equity Curve grouped by settled date
    by_date: dict[str, list[dict[str, Any]]] = {}
    for rec in records:
        d_label = rec["settled_at_utc"].strftime("%Y-%m-%d")
        by_date.setdefault(d_label, []).append(rec)

    equity_curve: list[EquityPoint] = []
    running_units = 0.0
    peak_bankroll = bankroll_reference
    for d_label in sorted(by_date.keys()):
        day_recs = by_date[d_label]
        running_units += sum(float(r["pnl_units"]) for r in day_recs)
        bankroll_val = bankroll_reference * (1.0 + running_units / 100.0)
        peak_bankroll = max(peak_bankroll, bankroll_val)
        drawdown_pct = (
            ((peak_bankroll - bankroll_val) / max(peak_bankroll, 1e-9)) * 100.0
            if peak_bankroll > 0.0
            else 0.0
        )
        day_clv = float(np.mean([float(r["clv_pct"]) for r in day_recs]))
        equity_curve.append(
            EquityPoint(
                date_label=d_label,
                league_id=sport,
                cumulative_units=round(running_units, 3),
                bankroll_value=round(bankroll_val, 2),
                drawdown_pct=round(max(0.0, drawdown_pct), 2),
                clv_pct=round(day_clv, 2),
            )
        )

    # Calibration Reliability Bins (5 canonical probability bins)
    bin_defs: tuple[tuple[str, float, float], ...] = (
        ("0-30%", 0.0, 0.30),
        ("30-45%", 0.30, 0.45),
        ("45-55%", 0.45, 0.55),
        ("55-65%", 0.55, 0.65),
        ("65-100%", 0.65, 1.01),
    )
    calibration_bins: list[CalibrationBin] = []
    for label, lo, hi in bin_defs:
        bucket_recs = [r for r in decided if lo <= float(r["model_prob"]) < hi]
        if bucket_recs:
            pred_mean = float(np.mean([float(r["model_prob"]) for r in bucket_recs]))
            emp_wr = float(
                sum(1 for r in bucket_recs if r["status"] == "won") / float(len(bucket_recs))
            )
        else:
            pred_mean = min(1.0, 0.5 * (lo + min(hi, 1.0)))
            emp_wr = 0.0
        calibration_bins.append(
            CalibrationBin(
                bucket_label=label,
                predicted_mean_prob=round(min(1.0, max(0.0, pred_mean)), 4),
                empirical_win_rate=round(min(1.0, max(0.0, emp_wr)), 4),
                count=len(bucket_recs),
            )
        )

    # League & Tier breakdowns
    leagues_list: tuple[LeagueId, ...] = (
        ("nfl", "nba", "mlb", "nhl") if sport == "all" else (sport,)
    )
    by_league = [
        _compute_breakdown_item(
            lid,
            _LEAGUE_LABELS[lid],
            [r for r in records if r["league_id"] == lid],
        )
        for lid in leagues_list
    ]
    tiers_list: tuple[PortfolioTier, ...] = (
        "core_single",
        "correlated_parlay",
        "asymmetric_longshot",
    )
    by_tier = [
        _compute_breakdown_item(
            t,
            _TIER_LABELS[t],
            [r for r in records if r["tier"] == t],
        )
        for t in tiers_list
    ]

    settled_ledger = [
        SettledPickRecord(
            entry_id=r["entry_id"],
            league_id=r["league_id"],
            tier=r["tier"],
            matchup_label=r["matchup_label"],
            title=r["title"],
            entry_american_odds=r["odds"],
            model_prob=r["model_prob"],
            clv_pct=r["clv_pct"],
            recommended_units=r["units"],
            settlement_status=r["status"],
            pnl_units=r["pnl_units"],
            settled_at_utc=r["settled_at_utc"],
        )
        for r in reversed(records[-200:])
    ]

    return PortfolioPerformanceResponse(
        sport=sport,
        kpis=kpis,
        equity_curve=equity_curve,
        calibration_bins=calibration_bins,
        by_league=by_league,
        by_tier=by_tier,
        settled_ledger=settled_ledger,
    )
