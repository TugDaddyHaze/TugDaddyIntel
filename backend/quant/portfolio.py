"""TugDaddyBets v2.0 70/30 High-Floor Anti-Fragile 3-Tier Portfolio Builder.

Constructs a contract-validated `WeeklyPortfolio` for any league slate (NFL, NBA, MLB, NHL):
- Tier 1 (`core_singles`, ~70% target share): High-floor positive-EV singles (<= 3.0% cap).
- Tier 2 (`correlated_parlays`, ~25% target share): 2-3 leg Gaussian Copula correlated parlays
  with STRICT Max 1 Parlay Appearance per Player (`max_parlay_appearances_per_player = 1`).
- Tier 3 (`asymmetric_longshots`, ~5% target share): High-upside +EV plays capped <= 0.75% each.
- Enforces hard 3.0% single / 0.75% Tier-3 / 5.0% per-game / 18.0% total-slate Kelly caps,
  strictly zeroes any EV <= 0 or OUT player across ALL weeks/slates, attaches Exact 2^M Atomic
  Bitmask Convolution (with Copula fallback for M > 16), and persists idempotently to DuckDB.
"""

from __future__ import annotations

import itertools
import json
import re
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any, Literal

import duckdb
import numpy as np

from backend.quant.calibration import (
    CausalPropEvaluation,
    american_to_decimal,
    compute_conviction,
    compute_weather_telemetry,
    derive_opposite_american_odds,
    evaluate_prop_causal,
    normalize_american_odds,
)
from backend.quant.convolution import compute_portfolio_atomic_distribution
from backend.quant.copula import evaluate_script_regimes, simulate_parlay_copula
from backend.quant.correlations import (
    build_game_correlation_matrix,
    extract_stat_value,
    infer_distribution_type,
)
from backend.quant.kelly import (
    DEFAULT_KELLY_FRACTION,
    MAX_GAME_EXPOSURE_PCT,
    MAX_LONGSHOT_PCT,
    MAX_SINGLE_PLAY_PCT,
    MAX_SLATE_EXPOSURE_PCT,
    SlateBetCandidate,
    allocate_slate_kelly,
    compute_single_kelly,
)
from contracts.models import (
    BetSide,
    CorrelationMatrix,
    DistributionType,
    GameExposure,
    GameWeatherTelemetry,
    LeagueId,
    MarketType,
    MonteCarloRequest,
    ParlayLegInput,
    PortfolioEntry,
    PortfolioLegSummary,
    PortfolioTier,
    QuantHandoffLeg,
    QuantHandoffPayload,
    RosterStatus,
    ScriptScenarioSnapshot,
    WeeklyPortfolio,
)

ALLOCATION_PROFILE_LABEL: str = "70/30 High-Floor Anti-Fragile"
MAX_PARLAY_APPEARANCES_PER_PLAYER: int = 1


def _slugify(text: str) -> str:
    """Convert slate identifier into a clean URL/ID-safe slug."""
    cleaned = re.sub(r"[^a-zA-Z0-9]+", "-", text.strip().lower()).strip("-")
    return cleaned or "slate"


def _parse_json(raw: Any) -> dict[str, Any]:
    """Safely parse a DuckDB JSON cell into a dict."""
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


def _to_handoff_side(side: BetSide) -> Literal["over", "under"]:
    """Map any `BetSide` to `QuantHandoffLeg`/`ParlayLegInput` binary over/under side."""
    return "over" if side in ("over", "home") else "under"


def _parse_weather(
    league_id: LeagueId,
    weather_telemetry_json: Any,
    weather_json: Any,
) -> GameWeatherTelemetry:
    """Load validated `GameWeatherTelemetry` from DuckDB JSON or compute it cleanly."""
    wt_dict = _parse_json(weather_telemetry_json)
    if wt_dict:
        try:
            return GameWeatherTelemetry.model_validate(wt_dict)
        except Exception:
            pass
    w_dict = _parse_json(weather_json)
    roof_raw = str(w_dict.get("roof_type", "outdoor"))
    roof: Literal["dome", "retractable_closed", "outdoor"] = (
        "dome"
        if roof_raw == "dome"
        else "retractable_closed"
        if roof_raw == "retractable_closed"
        else "outdoor"
    )
    return compute_weather_telemetry(
        league_id=league_id,
        roof_type=roof,
        temp_f=float(w_dict.get("temp_f", 70.0) or 70.0),
        wind_mph=float(w_dict.get("wind_mph", 0.0) or 0.0),
        gust_mph=float(w_dict.get("gust_mph", w_dict.get("wind_mph", 0.0)) or 0.0),
        precip_pct=float(w_dict.get("precip_pct", 0.0) or 0.0),
        condition=str(w_dict["condition"]) if w_dict.get("condition") else None,
    )


@dataclass(frozen=True)
class _EvaluatedCandidate:
    """Internal evaluated candidate market leg ready for 3-tier portfolio assembly."""

    game_id: str
    matchup_label: str
    home_team_abbr: str
    entity_id: str
    entity_name: str
    team_abbr: str
    position: str
    market_type: MarketType
    stat_key: str
    stat_label: str
    side: BetSide
    line: float
    odds_american: int
    opp_odds_american: int
    distribution_type: DistributionType
    sample_size: int
    evaluation: CausalPropEvaluation


@dataclass
class _DraftEntry:
    """Mutable draft entry prior to final slate-level Kelly cap reconciliation."""

    entry_id: str
    tier: PortfolioTier
    bet_type: Literal["single", "parlay"]
    league_id: LeagueId
    game_id: str
    matchup_label: str
    title: str
    legs: list[PortfolioLegSummary]
    handoff_legs: list[QuantHandoffLeg]
    entry_american_odds: int
    independent_prob: float
    correlated_prob: float
    book_implied_prob: float
    correlation_lift_pct: float
    ev_raw_pct: float
    ev_pct: float
    conviction_score: float
    conviction_tier: Literal["ELITE_ALPHA", "HIGH_CONVICTION", "VALUE_EDGE", "LONGSHOT_SPRINKLE"]
    guardrail_badge: str
    weather_risk_score: int
    script_scenarios: list[ScriptScenarioSnapshot]
    rationale: str
    roster_status: RosterStatus


def _pretty_stat_label(stat_key: str) -> str:
    """Format a stat_key into a crisp human-readable label."""
    mapping = {
        "passing_yards": "Passing Yards",
        "passing_tds": "Passing TDs",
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
        "pitcher_strikeouts": "Pitcher Strikeouts",
        "earned_runs": "Earned Runs",
        "shots_on_goal": "Shots on Goal",
        "goals": "Goals",
        "saves": "Goalie Saves",
        "spread": "Point Spread",
        "total": "Game Total",
        "moneyline": "Moneyline",
    }
    return mapping.get(stat_key, stat_key.replace("_", " ").title())


def _candidate_to_leg_summary(cand: _EvaluatedCandidate, leg_id: str) -> PortfolioLegSummary:
    """Convert an internal evaluated candidate into a `PortfolioLegSummary`."""
    ev = cand.evaluation
    return PortfolioLegSummary(
        leg_id=leg_id,
        game_id=cand.game_id,
        matchup_label=cand.matchup_label,
        entity_id=cand.entity_id,
        entity_name=cand.entity_name,
        team_abbr=cand.team_abbr,
        market_type=cand.market_type,
        stat_key=cand.stat_key,
        stat_label=cand.stat_label,
        side=cand.side,
        line=round(cand.line, 2),
        odds_american=cand.odds_american,
        model_prob_raw=ev.p_raw,
        model_prob_surv=ev.p_surv,
        model_prob=ev.p_adj,
        book_implied_prob=ev.book_implied_prob,
        power_devig_prob=ev.p_mkt_novig,
        weibull_hazard_pct=ev.weibull_hazard_pct,
        shrinkage_tau_pct=ev.shrinkage_tau_pct,
        vig_hold_pct=ev.vig_hold_pct,
        roster_status=ev.roster_status,
        weather_risk_score=ev.weather_risk_score,
        multi_book=ev.multi_book,
    )


def _candidate_to_handoff_leg(cand: _EvaluatedCandidate) -> QuantHandoffLeg:
    """Convert an evaluated candidate into a contract-validated `QuantHandoffLeg`."""
    ev = cand.evaluation
    return QuantHandoffLeg(
        entity_id=cand.entity_id,
        entity_name=cand.entity_name,
        team_abbr=cand.team_abbr,
        market_type=cand.market_type,
        stat_key=cand.stat_key,
        stat_label=cand.stat_label,
        side=_to_handoff_side(cand.side),
        line=round(cand.line, 2),
        american_odds=cand.odds_american,
        opp_american_odds=cand.opp_odds_american,
        projected_mean=ev.projected_mean,
        projected_std=max(ev.projected_std, 0.25),
        distribution_type=cand.distribution_type,
        weibull_hazard_pct=ev.weibull_hazard_pct,
        shrinkage_tau_pct=ev.shrinkage_tau_pct,
    )


def _lookup_pair_corr(
    corr_mat: CorrelationMatrix,
    cand_a: _EvaluatedCandidate,
    cand_b: _EvaluatedCandidate,
) -> float:
    """Look up correlation between two candidates from a game's `CorrelationMatrix`."""
    idx_by_key = {e.entity_key: i for i, e in enumerate(corr_mat.entities)}
    idx_by_eid = {e.entity_id: i for i, e in enumerate(corr_mat.entities)}

    ia = idx_by_key.get(f"{cand_a.entity_id}:{cand_a.stat_key}", idx_by_eid.get(cand_a.entity_id))
    ib = idx_by_key.get(f"{cand_b.entity_id}:{cand_b.stat_key}", idx_by_eid.get(cand_b.entity_id))
    if ia is not None and ib is not None and ia != ib:
        return float(corr_mat.matrix[ia][ib])

    # Fallback domain correlation when entity wasn't in top-8 matrix slice
    if cand_a.entity_id == cand_b.entity_id:
        return 0.65
    if cand_a.team_abbr == cand_b.team_abbr:
        return 0.25
    return 0.12


def _persist_portfolio(
    con: duckdb.DuckDBPyConnection,
    portfolio: WeeklyPortfolio,
) -> None:
    """Persist `WeeklyPortfolio` and all `portfolio_legs` rows idempotently into DuckDB."""
    exposure_json = json.dumps([g.model_dump(mode="json") for g in portfolio.exposure_by_game])
    atomic_json = (
        json.dumps(portfolio.atomic_distribution.model_dump(mode="json"))
        if portfolio.atomic_distribution is not None
        else None
    )

    con.execute("BEGIN TRANSACTION")
    try:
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
                portfolio.portfolio_id,
                portfolio.league_id,
                portfolio.season,
                portfolio.week_or_slate,
                portfolio.generated_at_utc,
                portfolio.bankroll_reference,
                portfolio.kelly_fraction,
                portfolio.allocation_profile,
                portfolio.max_parlay_appearances_per_player,
                portfolio.total_allocated_pct,
                portfolio.max_single_play_cap_pct,
                portfolio.max_game_exposure_cap_pct,
                portfolio.max_slate_exposure_cap_pct,
                portfolio.expected_portfolio_ev_pct,
                portfolio.active_units,
                exposure_json,
                atomic_json,
                portfolio.status,
            ],
        )

        # Remove stale pending legs for this portfolio_id so reruns never duplicate
        con.execute(
            """
            DELETE FROM portfolio_legs
            WHERE portfolio_id = ? AND settlement_status = 'pending'
            """,
            [portfolio.portfolio_id],
        )

        all_entries = (
            list(portfolio.core_singles)
            + list(portfolio.correlated_parlays)
            + list(portfolio.asymmetric_longshots)
        )
        now_utc = datetime.now(UTC)

        for entry in all_entries:
            caps_json = json.dumps(entry.guardrail_caps_applied)
            scenarios_json = json.dumps([s.model_dump(mode="json") for s in entry.script_scenarios])
            for leg in entry.legs:
                mb_json = (
                    json.dumps(leg.multi_book.model_dump(mode="json"))
                    if leg.multi_book is not None
                    else None
                )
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
                        leg.leg_id,
                        portfolio.portfolio_id,
                        entry.entry_id,
                        entry.tier,
                        entry.bet_type,
                        entry.league_id,
                        leg.game_id,
                        leg.matchup_label,
                        leg.entity_id,
                        leg.entity_name,
                        leg.team_abbr,
                        leg.market_type,
                        leg.stat_key,
                        leg.stat_label,
                        leg.side,
                        leg.line,
                        leg.odds_american,
                        entry.entry_american_odds,
                        leg.book_implied_prob,
                        leg.model_prob_raw,
                        leg.model_prob_surv,
                        leg.model_prob,
                        leg.weibull_hazard_pct,
                        leg.shrinkage_tau_pct,
                        leg.vig_hold_pct,
                        leg.roster_status,
                        leg.weather_risk_score,
                        entry.conviction_score,
                        entry.conviction_tier,
                        entry.guardrail_badge,
                        entry.independent_prob,
                        entry.correlated_prob,
                        entry.correlation_lift_pct,
                        entry.ev_raw_pct,
                        entry.ev_pct,
                        entry.kelly_raw_pct,
                        entry.recommended_stake_pct,
                        entry.recommended_units,
                        caps_json,
                        mb_json,
                        scenarios_json,
                        None,
                        entry.clv_pct,
                        None,
                        entry.settlement_status,
                        entry.pnl_units,
                        entry.rationale,
                        None,
                        now_utc,
                    ],
                )
        con.execute("COMMIT")
    except Exception:
        con.execute("ROLLBACK")
        raise


def build_weekly_portfolio(
    con: duckdb.DuckDBPyConnection,
    league_id: LeagueId,
    *,
    week_or_slate: str | None = None,
    bankroll_reference: float = 10000.0,
    kelly_fraction: float = DEFAULT_KELLY_FRACTION,
    seed: int = 42,
    persist: bool = True,
) -> WeeklyPortfolio:
    """Build and optionally persist a 70/30 High-Floor 3-tier `WeeklyPortfolio` for a league."""
    now_utc = datetime.now(UTC)

    # 1. Resolve target slate dynamically (ZERO hardcoded week filters)
    if week_or_slate is not None:
        games_rows = con.execute(
            """
            SELECT game_id, season, week_or_slate, start_time_utc, status,
                   home_team_id, away_team_id, home_team_abbr, away_team_abbr,
                   weather_json, weather_telemetry_json, context_json
            FROM games
            WHERE league_id = ? AND week_or_slate = ?
            ORDER BY start_time_utc ASC, game_id ASC
            """,
            [league_id, week_or_slate],
        ).fetchall()
    else:
        scheduled_slate = con.execute(
            """
            SELECT season, week_or_slate
            FROM games
            WHERE league_id = ? AND status = 'scheduled'
            ORDER BY start_time_utc ASC
            LIMIT 1
            """,
            [league_id],
        ).fetchone()
        if scheduled_slate is None:
            scheduled_slate = con.execute(
                """
                SELECT season, week_or_slate
                FROM games
                WHERE league_id = ?
                ORDER BY start_time_utc DESC
                LIMIT 1
                """,
                [league_id],
            ).fetchone()

        if scheduled_slate is None:
            empty_atomic = compute_portfolio_atomic_distribution([], seed=seed)
            empty_pf = WeeklyPortfolio(
                portfolio_id=f"pf-{league_id}-empty",
                league_id=league_id,
                season=now_utc.year,
                week_or_slate="Active Slate",
                generated_at_utc=now_utc,
                bankroll_reference=bankroll_reference,
                kelly_fraction=kelly_fraction,
                allocation_profile=ALLOCATION_PROFILE_LABEL,
                max_parlay_appearances_per_player=MAX_PARLAY_APPEARANCES_PER_PLAYER,
                total_allocated_pct=0.0,
                max_single_play_cap_pct=MAX_SINGLE_PLAY_PCT,
                max_game_exposure_cap_pct=MAX_GAME_EXPOSURE_PCT,
                max_slate_exposure_cap_pct=MAX_SLATE_EXPOSURE_PCT,
                expected_portfolio_ev_pct=0.0,
                active_units=0.0,
                core_singles=[],
                correlated_parlays=[],
                asymmetric_longshots=[],
                exposure_by_game=[],
                atomic_distribution=empty_atomic,
                status="active",
            )
            if persist:
                _persist_portfolio(con, empty_pf)
            return empty_pf

        target_season = int(scheduled_slate[0])
        target_slate = str(scheduled_slate[1])
        games_rows = con.execute(
            """
            SELECT game_id, season, week_or_slate, start_time_utc, status,
                   home_team_id, away_team_id, home_team_abbr, away_team_abbr,
                   weather_json, weather_telemetry_json, context_json
            FROM games
            WHERE league_id = ? AND season = ? AND week_or_slate = ?
            ORDER BY start_time_utc ASC, game_id ASC
            """,
            [league_id, target_season, target_slate],
        ).fetchall()

    if not games_rows:
        empty_atomic = compute_portfolio_atomic_distribution([], seed=seed)
        empty_pf = WeeklyPortfolio(
            portfolio_id=f"pf-{league_id}-{_slugify(week_or_slate or 'slate')}",
            league_id=league_id,
            season=now_utc.year,
            week_or_slate=week_or_slate or "Active Slate",
            generated_at_utc=now_utc,
            bankroll_reference=bankroll_reference,
            kelly_fraction=kelly_fraction,
            allocation_profile=ALLOCATION_PROFILE_LABEL,
            max_parlay_appearances_per_player=MAX_PARLAY_APPEARANCES_PER_PLAYER,
            total_allocated_pct=0.0,
            max_single_play_cap_pct=MAX_SINGLE_PLAY_PCT,
            max_game_exposure_cap_pct=MAX_GAME_EXPOSURE_PCT,
            max_slate_exposure_cap_pct=MAX_SLATE_EXPOSURE_PCT,
            expected_portfolio_ev_pct=0.0,
            active_units=0.0,
            core_singles=[],
            correlated_parlays=[],
            asymmetric_longshots=[],
            exposure_by_game=[],
            atomic_distribution=empty_atomic,
            status="active",
        )
        if persist:
            _persist_portfolio(con, empty_pf)
        return empty_pf

    season = int(games_rows[0][1])
    slate_label = str(games_rows[0][2])
    portfolio_id = f"pf-{league_id}-{season}-{_slugify(slate_label)}"

    game_meta: dict[str, dict[str, Any]] = {}
    game_ids: list[str] = []
    for row in games_rows:
        gid = str(row[0])
        game_ids.append(gid)
        home_abbr = str(row[7])
        away_abbr = str(row[8])
        game_meta[gid] = {
            "game_id": gid,
            "matchup_label": f"{away_abbr} @ {home_abbr}",
            "home_team_id": str(row[5]),
            "away_team_id": str(row[6]),
            "home_abbr": home_abbr,
            "away_abbr": away_abbr,
            "start_time_utc": row[3],
            "weather": _parse_weather(league_id, row[10], row[9]),
            "context": _parse_json(row[11]),
        }

    # 2. Load player roster status & metadata (ZERO week gate on OUT disqualification)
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

    # 3. Load historical player_game_stats ordered chronologically (adapts to bye weeks dynamically)
    player_logs: dict[str, list[dict[str, Any]]] = {}
    for row in con.execute(
        """
        SELECT player_id, team_id, points_or_primary, secondary_stat, tertiary_stat,
               fantasy_points, sport_metrics, game_date
        FROM player_game_stats
        WHERE league_id = ?
        ORDER BY game_date ASC, game_id ASC
        """,
        [league_id],
    ).fetchall():
        player_logs.setdefault(str(row[0]), []).append(
            {
                "team_id": str(row[1]),
                "points_or_primary": float(row[2]),
                "secondary_stat": float(row[3]),
                "tertiary_stat": float(row[4]),
                "fantasy_points": float(row[5]),
                "sport_metrics": _parse_json(row[6]),
            }
        )

    # 4. Load team defensive allowance & scoring averages from team_game_stats
    team_pf: dict[str, list[float]] = {}
    team_pa: dict[str, list[float]] = {}
    for tid, pf_val, pa_val in con.execute(
        """
        SELECT team_id, points_for, points_against
        FROM team_game_stats
        WHERE league_id = ?
        ORDER BY game_date ASC, game_id ASC
        """,
        [league_id],
    ).fetchall():
        team_pf.setdefault(str(tid), []).append(float(pf_val))
        team_pa.setdefault(str(tid), []).append(float(pa_val))

    all_pa_means = [float(np.mean(v)) for v in team_pa.values() if v]
    league_pa_mean = float(np.mean(all_pa_means)) if all_pa_means else 20.0
    league_pa_std = float(np.std(all_pa_means)) if len(all_pa_means) >= 2 else 3.0
    league_pa_std = max(league_pa_std, 1.0)

    def _defensive_funnel_z(opp_team_id: str) -> float:
        vals = team_pa.get(opp_team_id, [])
        if not vals:
            return 0.0
        opp_pa = 0.55 * float(np.mean(vals)) + 0.45 * float(np.mean(vals[-4:]))
        return (opp_pa - league_pa_mean) / league_pa_std

    # 5. Load odds_snapshots for active slate games and pair opposite sides
    placeholders = ",".join(["?"] * len(game_ids))
    odds_rows = con.execute(
        f"""
        SELECT snapshot_id, game_id, market_type, entity_type, entity_id, entity_name,
               stat_key, side, line, current_odds_american
        FROM odds_snapshots
        WHERE league_id = ? AND game_id IN ({placeholders})
        ORDER BY game_id, market_type, entity_id, stat_key, side
        """,
        [league_id, *game_ids],
    ).fetchall()

    # Build lookup of opposite side odds for exact Power De-Vigging
    side_odds_lookup: dict[tuple[str, str, str, str, str], int] = {}
    for row in odds_rows:
        key = (str(row[1]), str(row[2]), str(row[4]), str(row[6]), str(row[7]))
        side_odds_lookup[key] = normalize_american_odds(int(row[9]))

    opposite_side_map: dict[str, str] = {
        "over": "under",
        "under": "over",
        "home": "away",
        "away": "home",
    }

    evaluated_candidates: list[_EvaluatedCandidate] = []
    for row in odds_rows:
        gid = str(row[1])
        mtype_raw = str(row[2])
        if mtype_raw not in ("moneyline", "spread", "total", "player_prop"):
            continue
        mtype: MarketType = mtype_raw  # type: ignore[assignment]
        eid = str(row[4])
        ename = str(row[5])
        skey = str(row[6])
        side_raw = str(row[7])
        if side_raw not in ("over", "under", "home", "away"):
            continue
        side: BetSide = side_raw  # type: ignore[assignment]
        line_val = float(row[8])
        odds_am = normalize_american_odds(int(row[9]))
        opp_side = opposite_side_map[side]
        opp_am = side_odds_lookup.get(
            (gid, mtype, eid, skey, opp_side),
            derive_opposite_american_odds(odds_am),
        )

        gmeta = game_meta[gid]
        weather: GameWeatherTelemetry = gmeta["weather"]
        context: dict[str, Any] = gmeta["context"]

        if mtype == "player_prop":
            default_player: tuple[str, str, str, RosterStatus] = (
                str(gmeta["home_team_id"]),
                "WR",
                str(gmeta["home_abbr"]),
                "ACTIVE_VERIFIED",
            )
            p_tid, pos, t_abbr, r_status = player_info.get(eid, default_player)
            if not t_abbr:
                t_abbr = (
                    gmeta["home_abbr"] if p_tid == gmeta["home_team_id"] else gmeta["away_abbr"]
                )
            opp_tid = (
                gmeta["away_team_id"] if p_tid == gmeta["home_team_id"] else gmeta["home_team_id"]
            )

            logs = player_logs.get(eid, [])
            vals: list[float] = []
            is_b2b = False
            park_factor = float(context.get("park_factor", 100.0) or 100.0)
            goalie_gsax = float(context.get("goalie_gsax", 0.0) or 0.0)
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
                    vals.append(v)
                sm = log["sport_metrics"]
                if sm.get("is_b2b") is True:
                    is_b2b = True
                if isinstance(sm.get("park_factor"), (int, float)):
                    park_factor = float(sm["park_factor"])
                if isinstance(sm.get("goalie_gsax"), (int, float)):
                    goalie_gsax = float(sm["goalie_gsax"])

            sample_n = len(vals)
            s_mean = float(np.mean(vals)) if vals else line_val
            l4_mean = float(np.mean(vals[-4:])) if vals else line_val
            emp_std = (
                float(np.std(vals, ddof=1)) if len(vals) >= 2 else max(abs(line_val) * 0.25, 0.75)
            )
            dist_type = infer_distribution_type(skey)
            funnel_z = _defensive_funnel_z(opp_tid)
            eval_res = evaluate_prop_causal(
                league_id=league_id,
                entity_key=f"{gid}:{eid}",
                stat_key=skey,
                position=pos,
                side=side,
                line=line_val,
                odds_american=odds_am,
                season_mean=s_mean,
                recent_l4_mean=l4_mean,
                empirical_std=emp_std,
                sample_size=sample_n,
                opp_odds_american=opp_am,
                market_type="player_prop",
                distribution_type=dist_type,
                roster_status=r_status,
                weather_telemetry=weather,
                defensive_funnel_z=funnel_z,
                is_b2b=is_b2b,
                park_factor=park_factor,
                goalie_gsax=goalie_gsax,
            )
            # Zero-tolerance OUT exclusion from active portfolio candidates across ALL weeks
            if eval_res.roster_status == "OUT":
                continue

            evaluated_candidates.append(
                _EvaluatedCandidate(
                    game_id=gid,
                    matchup_label=gmeta["matchup_label"],
                    home_team_abbr=gmeta["home_abbr"],
                    entity_id=eid,
                    entity_name=ename,
                    team_abbr=t_abbr,
                    position=pos,
                    market_type=mtype,
                    stat_key=skey,
                    stat_label=_pretty_stat_label(skey),
                    side=side,
                    line=line_val,
                    odds_american=odds_am,
                    opp_odds_american=opp_am,
                    distribution_type=dist_type,
                    sample_size=sample_n,
                    evaluation=eval_res,
                )
            )
        else:
            # Team / Game market (spread, total, moneyline)
            h_pf = team_pf.get(gmeta["home_team_id"], [])
            a_pf = team_pf.get(gmeta["away_team_id"], [])
            h_pa = team_pa.get(gmeta["home_team_id"], [])
            a_pa = team_pa.get(gmeta["away_team_id"], [])
            sample_n = min(len(h_pf), len(a_pf))
            if mtype == "total":
                s_mean = (
                    (
                        float(np.mean(h_pf))
                        + float(np.mean(a_pf))
                        + float(np.mean(h_pa))
                        + float(np.mean(a_pa))
                    )
                    / 2.0
                    if sample_n > 0
                    else line_val
                )
                l4_mean = (
                    (
                        float(np.mean(h_pf[-4:]))
                        + float(np.mean(a_pf[-4:]))
                        + float(np.mean(h_pa[-4:]))
                        + float(np.mean(a_pa[-4:]))
                    )
                    / 2.0
                    if sample_n > 0
                    else line_val
                )
                emp_std = max(abs(line_val) * 0.22, 3.0)
                t_abbr = f"{gmeta['away_abbr']}/{gmeta['home_abbr']}"
            else:
                # Home margin covers when home_margin + spread > 0 (home_margin > -spread)
                h_net = (float(np.mean(h_pf)) - float(np.mean(h_pa))) if h_pf and h_pa else 0.0
                a_net = (float(np.mean(a_pf)) - float(np.mean(a_pa))) if a_pf and a_pa else 0.0
                proj_home_margin = 0.5 * (h_net - a_net) + 1.5
                proj_side_margin = proj_home_margin if side == "home" else -proj_home_margin
                s_mean = proj_side_margin
                l4_mean = proj_side_margin
                emp_std = max(abs(line_val) + 6.5, 6.5) if league_id in ("nfl", "nba") else 2.2
                # For spread/ML evaluation: side wins when margin > -line_val
                line_val_eff = -line_val if mtype == "spread" else 0.0
                t_abbr = gmeta["home_abbr"] if side == "home" else gmeta["away_abbr"]

                eval_res = evaluate_prop_causal(
                    league_id=league_id,
                    entity_key=f"{gid}:{eid}",
                    stat_key=skey,
                    position="TEAM",
                    side="over",
                    line=line_val_eff,
                    odds_american=odds_am,
                    season_mean=s_mean,
                    recent_l4_mean=l4_mean,
                    empirical_std=emp_std,
                    sample_size=sample_n,
                    opp_odds_american=opp_am,
                    market_type=mtype,
                    distribution_type="normal",
                    roster_status="ACTIVE_VERIFIED",
                    weather_telemetry=weather,
                )
                evaluated_candidates.append(
                    _EvaluatedCandidate(
                        game_id=gid,
                        matchup_label=gmeta["matchup_label"],
                        home_team_abbr=gmeta["home_abbr"],
                        entity_id=eid,
                        entity_name=ename,
                        team_abbr=t_abbr,
                        position="TEAM",
                        market_type=mtype,
                        stat_key=skey,
                        stat_label=_pretty_stat_label(mtype),
                        side=side,
                        line=line_val,
                        odds_american=odds_am,
                        opp_odds_american=opp_am,
                        distribution_type="normal",
                        sample_size=sample_n,
                        evaluation=eval_res,
                    )
                )
                continue

            eval_res = evaluate_prop_causal(
                league_id=league_id,
                entity_key=f"{gid}:{eid}",
                stat_key=skey,
                position="TEAM",
                side=side,
                line=line_val,
                odds_american=odds_am,
                season_mean=s_mean,
                recent_l4_mean=l4_mean,
                empirical_std=emp_std,
                sample_size=sample_n,
                opp_odds_american=opp_am,
                market_type=mtype,
                distribution_type="normal",
                roster_status="ACTIVE_VERIFIED",
                weather_telemetry=weather,
            )
            evaluated_candidates.append(
                _EvaluatedCandidate(
                    game_id=gid,
                    matchup_label=gmeta["matchup_label"],
                    home_team_abbr=gmeta["home_abbr"],
                    entity_id=eid,
                    entity_name=ename,
                    team_abbr=t_abbr,
                    position="TEAM",
                    market_type=mtype,
                    stat_key=skey,
                    stat_label=_pretty_stat_label(mtype),
                    side=side,
                    line=line_val,
                    odds_american=odds_am,
                    opp_odds_american=opp_am,
                    distribution_type="normal",
                    sample_size=sample_n,
                    evaluation=eval_res,
                )
            )

    # Deduplicate to best side per (game_id, entity_id, stat_key)
    best_by_market: dict[tuple[str, str, str], _EvaluatedCandidate] = {}
    for cand in evaluated_candidates:
        mkey = (cand.game_id, cand.entity_id, cand.stat_key)
        prev = best_by_market.get(mkey)
        if prev is None or cand.evaluation.ev_pct > prev.evaluation.ev_pct:
            best_by_market[mkey] = cand

    unique_cands = list(best_by_market.values())
    positive_cands = [c for c in unique_cands if c.evaluation.ev_pct > 0.0]

    # 6. Tier 1: Core Alpha Singles (~70% target allocation)
    core_pool = sorted(
        [
            c
            for c in positive_cands
            if c.evaluation.p_adj >= 0.44 and american_to_decimal(c.odds_american) < 3.0
        ],
        key=lambda c: (c.evaluation.conviction_score, c.evaluation.ev_pct),
        reverse=True,
    )
    core_drafts: list[_DraftEntry] = []
    core_per_game: dict[str, int] = {}
    used_single_keys: set[tuple[str, str, str]] = set()
    rng_reg = np.random.default_rng(seed)
    z_single = rng_reg.standard_normal((4000, 1))

    for idx, cand in enumerate(core_pool):
        if len(core_drafts) >= 6:
            break
        if core_per_game.get(cand.game_id, 0) >= 2:
            continue
        ev = cand.evaluation
        entry_id = f"{portfolio_id}-core-{idx + 1}"
        leg_id = f"{entry_id}-leg-1"
        leg_summary = _candidate_to_leg_summary(cand, leg_id)
        handoff_leg = _candidate_to_handoff_leg(cand)
        p_leg = ParlayLegInput(
            entity_id=handoff_leg.entity_id,
            entity_name=handoff_leg.entity_name,
            team_abbr=handoff_leg.team_abbr,
            stat_key=handoff_leg.stat_key,
            stat_label=handoff_leg.stat_label,
            side=handoff_leg.side,
            line=handoff_leg.line,
            american_odds=handoff_leg.american_odds,
            opp_american_odds=handoff_leg.opp_american_odds,
            projected_mean=handoff_leg.projected_mean,
            projected_std=handoff_leg.projected_std,
            distribution_type=handoff_leg.distribution_type,
            weibull_hazard_pct=handoff_leg.weibull_hazard_pct,
            shrinkage_tau_pct=handoff_leg.shrinkage_tau_pct,
        )
        scenarios = evaluate_script_regimes(
            legs=[p_leg],
            z_corr=z_single,
            baseline_prob=ev.p_adj,
            parlay_decimal_odds=american_to_decimal(cand.odds_american),
            home_team_abbr=cand.home_team_abbr,
        )
        side_txt = cand.side.upper()
        title = f"{cand.entity_name} {side_txt} {cand.line:.1f} {cand.stat_label}"
        rationale = (
            f"Calibrated {ev.p_adj * 100:.1f}% vs {ev.p_mkt_novig * 100:.1f}% Power De-Vig "
            f"(+{ev.ev_pct:.1f}% EV after {ev.weibull_hazard_pct:.1f}% Weibull hazard & "
            f"{ev.shrinkage_tau_pct:.0f}% EB shrinkage)."
        )
        core_drafts.append(
            _DraftEntry(
                entry_id=entry_id,
                tier="core_single",
                bet_type="single",
                league_id=league_id,
                game_id=cand.game_id,
                matchup_label=cand.matchup_label,
                title=title,
                legs=[leg_summary],
                handoff_legs=[handoff_leg],
                entry_american_odds=cand.odds_american,
                independent_prob=ev.p_adj,
                correlated_prob=ev.p_adj,
                book_implied_prob=ev.book_implied_prob,
                correlation_lift_pct=0.0,
                ev_raw_pct=ev.ev_raw_pct,
                ev_pct=ev.ev_pct,
                conviction_score=ev.conviction_score,
                conviction_tier=ev.conviction_tier,
                guardrail_badge=ev.guardrail_badge,
                weather_risk_score=ev.weather_risk_score,
                script_scenarios=scenarios,
                rationale=rationale,
                roster_status=ev.roster_status,
            )
        )
        core_per_game[cand.game_id] = core_per_game.get(cand.game_id, 0) + 1
        used_single_keys.add((cand.game_id, cand.entity_id, cand.stat_key))

    # 7. Tier 2: Correlated Game-Script Parlays (~25% target allocation, STRICT Max 1 Parlay/Player)
    parlay_drafts: list[_DraftEntry] = []
    used_parlay_players: set[str] = set()
    corr_cache: dict[str, CorrelationMatrix] = {}

    props_by_game: dict[str, list[_EvaluatedCandidate]] = {}
    for cand in unique_cands:
        if cand.market_type == "player_prop" and cand.evaluation.roster_status != "OUT":
            props_by_game.setdefault(cand.game_id, []).append(cand)

    parlay_candidates_scored: list[
        tuple[float, str, tuple[_EvaluatedCandidate, ...], list[list[float]], Any]
    ] = []

    for gid, g_props in props_by_game.items():
        if len(g_props) < 2:
            continue
        corr_mat = build_game_correlation_matrix(con, league_id, gid)
        corr_cache[gid] = corr_mat
        top_game_props = sorted(g_props, key=lambda c: c.evaluation.ev_pct, reverse=True)[:6]

        for combo_size in (2, 3):
            if len(top_game_props) < combo_size:
                continue
            for combo in itertools.combinations(top_game_props, combo_size):
                # Must involve distinct players within the same parlay
                eids = [c.entity_id for c in combo]
                if len(set(eids)) != combo_size:
                    continue
                k = combo_size
                sub_corr = [[1.0 if i == j else 0.0 for j in range(k)] for i in range(k)]
                pair_corrs: list[float] = []
                for i in range(k):
                    for j in range(i + 1, k):
                        r_raw = _lookup_pair_corr(corr_mat, combo[i], combo[j])
                        sub_corr[i][j] = r_raw
                        sub_corr[j][i] = r_raw
                        # Effective directional alignment for parlay lift
                        same_dir = _to_handoff_side(combo[i].side) == _to_handoff_side(
                            combo[j].side
                        )
                        eff_r = r_raw if same_dir else -r_raw
                        pair_corrs.append(eff_r)
                if not pair_corrs or max(pair_corrs) < 0.14 or min(pair_corrs) < -0.10:
                    continue

                mc_legs = [
                    ParlayLegInput(
                        entity_id=c.entity_id,
                        entity_name=c.entity_name,
                        team_abbr=c.team_abbr,
                        stat_key=c.stat_key,
                        stat_label=c.stat_label,
                        side=_to_handoff_side(c.side),
                        line=round(c.line, 2),
                        american_odds=c.odds_american,
                        opp_american_odds=c.opp_odds_american,
                        projected_mean=c.evaluation.projected_mean,
                        projected_std=max(c.evaluation.projected_std, 0.25),
                        distribution_type=c.distribution_type,
                        weibull_hazard_pct=c.evaluation.weibull_hazard_pct,
                        shrinkage_tau_pct=c.evaluation.shrinkage_tau_pct,
                    )
                    for c in combo
                ]
                mc_req = MonteCarloRequest(
                    league_id=league_id,
                    game_id=gid,
                    legs=mc_legs,
                    num_simulations=25000,
                    bankroll=bankroll_reference,
                    kelly_fraction=kelly_fraction,
                    model_mode="adj",
                    apply_weibull_survival=True,
                    apply_market_shrinkage=True,
                    custom_correlation_matrix=sub_corr,
                    seed=seed + len(parlay_candidates_scored) + 17,
                )
                sim = simulate_parlay_copula(
                    mc_req,
                    corr_matrix=sub_corr,
                    home_team_abbr=game_meta[gid]["home_abbr"],
                )
                if sim.ev_pct > 0.5 and sim.correlation_lift_pct > 0.5:
                    score = sim.ev_pct + sim.correlation_lift_pct * 0.4
                    parlay_candidates_scored.append((score, gid, combo, sub_corr, sim))

    parlay_candidates_scored.sort(key=lambda item: item[0], reverse=True)

    # Greedily select Tier 2 parlays enforcing STRICT Max 1 Parlay Appearance per Player
    for _score, gid, combo, _sub_corr, sim in parlay_candidates_scored:
        if len(parlay_drafts) >= 3:
            break
        combo_eids = {c.entity_id for c in combo}
        if combo_eids & used_parlay_players:
            continue
        if len(combo) > 2 and sim.correlated_joint_prob < 0.16:
            # Save ultra-longshot 3-leggers for Tier 3
            continue

        entry_id = f"{portfolio_id}-parlay-{len(parlay_drafts) + 1}"
        leg_summaries = [
            _candidate_to_leg_summary(c, f"{entry_id}-leg-{i + 1}") for i, c in enumerate(combo)
        ]
        handoff_legs = [_candidate_to_handoff_leg(c) for c in combo]
        max_weather = max(c.evaluation.weather_risk_score for c in combo)
        min_n = min(c.sample_size for c in combo)
        conv_score, conv_tier, _badge = compute_conviction(
            ev_pct=sim.ev_pct,
            model_prob=sim.correlated_joint_prob,
            sample_size=min_n,
            weather_risk_score=max_weather,
            roster_status="ACTIVE_VERIFIED",
            is_longshot=False,
        )
        names_str = " + ".join(
            f"{c.entity_name.split()[-1]} {c.side[0].upper()}{c.line:.1f}" for c in combo
        )
        ev_raw_approx = round(
            (float(np.prod([c.evaluation.p_raw for c in combo])) * sim.parlay_decimal_odds - 1.0)
            * 100.0,
            2,
        )
        parlay_drafts.append(
            _DraftEntry(
                entry_id=entry_id,
                tier="correlated_parlay",
                bet_type="parlay",
                league_id=league_id,
                game_id=gid,
                matchup_label=game_meta[gid]["matchup_label"],
                title=f"{len(combo)}-Leg Script Stack: {names_str}",
                legs=leg_summaries,
                handoff_legs=handoff_legs,
                entry_american_odds=sim.parlay_american_odds,
                independent_prob=sim.independent_joint_prob,
                correlated_prob=sim.correlated_joint_prob,
                book_implied_prob=sim.book_implied_prob,
                correlation_lift_pct=sim.correlation_lift_pct,
                ev_raw_pct=ev_raw_approx,
                ev_pct=sim.ev_pct,
                conviction_score=conv_score,
                conviction_tier=conv_tier,
                guardrail_badge="70/30 HIGH-FLOOR · MAX 1 PARLAY/PLAYER",
                weather_risk_score=max_weather,
                script_scenarios=sim.regime_scenarios,
                rationale=(
                    f"25k Gaussian Copula yields {sim.correlated_joint_prob * 100:.1f}% joint hit "
                    f"(+{sim.correlation_lift_pct:.1f}% correlation lift over independent "
                    f"{sim.independent_joint_prob * 100:.1f}%, +{sim.ev_pct:.1f}% EV)."
                ),
                roster_status="ACTIVE_VERIFIED",
            )
        )
        used_parlay_players.update(combo_eids)

    # 8. Tier 3: Asymmetric Longshots (~5% target allocation, STRICT <= 0.75% cap each)
    longshot_drafts: list[_DraftEntry] = []

    # Check remaining unused 3-leg high-payout correlated stacks (enforcing Max 1/Player!)
    for _score, gid, combo, _sub_corr, sim in parlay_candidates_scored:
        if len(longshot_drafts) >= 2:
            break
        combo_eids = {c.entity_id for c in combo}
        if combo_eids & used_parlay_players:
            continue
        if sim.parlay_decimal_odds < 2.8:
            continue

        entry_id = f"{portfolio_id}-longshot-{len(longshot_drafts) + 1}"
        leg_summaries = [
            _candidate_to_leg_summary(c, f"{entry_id}-leg-{i + 1}") for i, c in enumerate(combo)
        ]
        handoff_legs = [_candidate_to_handoff_leg(c) for c in combo]
        max_weather = max(c.evaluation.weather_risk_score for c in combo)
        min_n = min(c.sample_size for c in combo)
        conv_score, _ct, _badge = compute_conviction(
            ev_pct=sim.ev_pct,
            model_prob=sim.correlated_joint_prob,
            sample_size=min_n,
            weather_risk_score=max_weather,
            roster_status="ACTIVE_VERIFIED",
            is_longshot=True,
        )
        names_str = " + ".join(
            f"{c.entity_name.split()[-1]} {c.side[0].upper()}{c.line:.1f}" for c in combo
        )
        longshot_drafts.append(
            _DraftEntry(
                entry_id=entry_id,
                tier="asymmetric_longshot",
                bet_type="parlay",
                league_id=league_id,
                game_id=gid,
                matchup_label=game_meta[gid]["matchup_label"],
                title=f"Asymmetric Tail Stack: {names_str}",
                legs=leg_summaries,
                handoff_legs=handoff_legs,
                entry_american_odds=sim.parlay_american_odds,
                independent_prob=sim.independent_joint_prob,
                correlated_prob=sim.correlated_joint_prob,
                book_implied_prob=sim.book_implied_prob,
                correlation_lift_pct=sim.correlation_lift_pct,
                ev_raw_pct=sim.ev_pct,
                ev_pct=sim.ev_pct,
                conviction_score=conv_score,
                conviction_tier="LONGSHOT_SPRINKLE",
                guardrail_badge="TIER 3 ASYMMETRIC CAP ≤ 0.75% · MAX 1 PARLAY/PLAYER",
                weather_risk_score=max_weather,
                script_scenarios=sim.regime_scenarios,
                rationale=(
                    f"Right-tail asymmetric stack (+{sim.ev_pct:.1f}% EV, "
                    f"+{sim.correlation_lift_pct:.1f}% copula lift), capped at <= 0.75% bankroll."
                ),
                roster_status="ACTIVE_VERIFIED",
            )
        )
        used_parlay_players.update(combo_eids)

    # Also consider high-payout +EV single props not already in Tier 1
    if len(longshot_drafts) < 2:
        longshot_singles = sorted(
            [
                c
                for c in positive_cands
                if (c.game_id, c.entity_id, c.stat_key) not in used_single_keys
                and (american_to_decimal(c.odds_american) >= 2.2 or c.evaluation.p_adj < 0.45)
            ],
            key=lambda c: c.evaluation.ev_pct,
            reverse=True,
        )
        for cand in longshot_singles:
            if len(longshot_drafts) >= 2:
                break
            ev = cand.evaluation
            entry_id = f"{portfolio_id}-longshot-{len(longshot_drafts) + 1}"
            leg_summary = _candidate_to_leg_summary(cand, f"{entry_id}-leg-1")
            handoff_leg = _candidate_to_handoff_leg(cand)
            p_leg = ParlayLegInput(
                entity_id=handoff_leg.entity_id,
                entity_name=handoff_leg.entity_name,
                team_abbr=handoff_leg.team_abbr,
                stat_key=handoff_leg.stat_key,
                stat_label=handoff_leg.stat_label,
                side=handoff_leg.side,
                line=handoff_leg.line,
                american_odds=handoff_leg.american_odds,
                opp_american_odds=handoff_leg.opp_american_odds,
                projected_mean=handoff_leg.projected_mean,
                projected_std=handoff_leg.projected_std,
                distribution_type=handoff_leg.distribution_type,
                weibull_hazard_pct=handoff_leg.weibull_hazard_pct,
                shrinkage_tau_pct=handoff_leg.shrinkage_tau_pct,
            )
            scenarios = evaluate_script_regimes(
                legs=[p_leg],
                z_corr=z_single,
                baseline_prob=ev.p_adj,
                parlay_decimal_odds=american_to_decimal(cand.odds_american),
                home_team_abbr=cand.home_team_abbr,
            )
            ls_title = (
                f"Longshot Sprinkle: {cand.entity_name} {cand.side.upper()} "
                f"{cand.line:.1f} {cand.stat_label}"
            )
            longshot_drafts.append(
                _DraftEntry(
                    entry_id=entry_id,
                    tier="asymmetric_longshot",
                    bet_type="single",
                    league_id=league_id,
                    game_id=cand.game_id,
                    matchup_label=cand.matchup_label,
                    title=ls_title,
                    legs=[leg_summary],
                    handoff_legs=[handoff_leg],
                    entry_american_odds=cand.odds_american,
                    independent_prob=ev.p_adj,
                    correlated_prob=ev.p_adj,
                    book_implied_prob=ev.book_implied_prob,
                    correlation_lift_pct=0.0,
                    ev_raw_pct=ev.ev_raw_pct,
                    ev_pct=ev.ev_pct,
                    conviction_score=ev.conviction_score,
                    conviction_tier="LONGSHOT_SPRINKLE",
                    guardrail_badge="TIER 3 ASYMMETRIC CAP ≤ 0.75%",
                    weather_risk_score=ev.weather_risk_score,
                    script_scenarios=scenarios,
                    rationale=(
                        f"Asymmetric +EV single (+{ev.ev_pct:.1f}% EV, calibrated "
                        f"{ev.p_adj * 100:.1f}%) strictly bounded to <= 0.75% bankroll."
                    ),
                    roster_status=ev.roster_status,
                )
            )

    # 9. Shape 70/30 High-Floor tier budgets (downward-only <= 1.0) & enforce hard Kelly caps
    all_drafts = core_drafts + parlay_drafts + longshot_drafts
    raw_tier_sums: dict[PortfolioTier, float] = {
        "core_single": 0.0,
        "correlated_parlay": 0.0,
        "asymmetric_longshot": 0.0,
    }
    for d in all_drafts:
        k_res = compute_single_kelly(
            win_prob=d.correlated_prob,
            american_odds=d.entry_american_odds,
            bankroll=bankroll_reference,
            kelly_fraction=kelly_fraction,
            tier=d.tier,
            roster_status=d.roster_status,
        )
        raw_tier_sums[d.tier] += k_res.recommended_stake_pct

    # Maintain ~70% core singles / ~25% parlays / ~5% longshots when core singles exist
    tier_multipliers: dict[PortfolioTier, float] = {
        "core_single": 1.0,
        "correlated_parlay": 1.0,
        "asymmetric_longshot": 1.0,
    }
    core_raw = raw_tier_sums["core_single"]
    if core_raw > 0.0:
        parlay_budget = core_raw * (25.0 / 70.0)
        longshot_budget = core_raw * (5.0 / 70.0)
        if raw_tier_sums["correlated_parlay"] > parlay_budget > 0.0:
            tier_multipliers["correlated_parlay"] = (
                parlay_budget / raw_tier_sums["correlated_parlay"]
            )
        if raw_tier_sums["asymmetric_longshot"] > longshot_budget > 0.0:
            tier_multipliers["asymmetric_longshot"] = (
                longshot_budget / raw_tier_sums["asymmetric_longshot"]
            )

    slate_candidates = [
        SlateBetCandidate(
            entry_id=d.entry_id,
            game_id=d.game_id,
            tier=d.tier,
            win_prob=d.correlated_prob,
            decimal_odds=american_to_decimal(d.entry_american_odds),
            roster_status=d.roster_status,
            tier_budget_multiplier=tier_multipliers[d.tier],
        )
        for d in all_drafts
    ]
    allocation = allocate_slate_kelly(
        slate_candidates,
        kelly_fraction=kelly_fraction,
        max_single_pct=MAX_SINGLE_PLAY_PCT,
        max_longshot_pct=MAX_LONGSHOT_PCT,
        max_game_pct=MAX_GAME_EXPOSURE_PCT,
        max_slate_pct=MAX_SLATE_EXPOSURE_PCT,
    )

    # 10. Materialize final contract-validated PortfolioEntry objects (dropping 0-stake entries)
    core_entries: list[PortfolioEntry] = []
    parlay_entries: list[PortfolioEntry] = []
    longshot_entries: list[PortfolioEntry] = []

    for d in all_drafts:
        stake_pct = allocation.stakes_pct.get(d.entry_id, 0.0)
        units = allocation.units.get(d.entry_id, 0.0)
        if stake_pct <= 0.0 or units <= 0.0 or d.ev_pct <= 0.0:
            continue

        entry = PortfolioEntry(
            entry_id=d.entry_id,
            tier=d.tier,
            bet_type=d.bet_type,
            league_id=d.league_id,
            game_id=d.game_id,
            matchup_label=d.matchup_label,
            title=d.title,
            legs=d.legs,
            entry_american_odds=d.entry_american_odds,
            independent_prob=d.independent_prob,
            correlated_prob=d.correlated_prob,
            book_implied_prob=d.book_implied_prob,
            correlation_lift_pct=d.correlation_lift_pct,
            ev_raw_pct=d.ev_raw_pct,
            ev_pct=d.ev_pct,
            kelly_raw_pct=allocation.kelly_raw_pct.get(d.entry_id, 0.0),
            recommended_stake_pct=stake_pct,
            recommended_units=units,
            conviction_score=d.conviction_score,
            conviction_tier=d.conviction_tier,
            guardrail_badge=d.guardrail_badge,
            weather_risk_score=d.weather_risk_score,
            guardrail_caps_applied=allocation.caps_applied.get(d.entry_id, []),
            script_scenarios=d.script_scenarios,
            rationale=d.rationale,
            settlement_status="pending",
            clv_pct=None,
            pnl_units=None,
            quant_handoff=QuantHandoffPayload(
                league_id=d.league_id,
                game_id=d.game_id,
                matchup_label=d.matchup_label,
                legs=d.handoff_legs,
                suggested_kelly_fraction=kelly_fraction,
                rationale=d.rationale,
            ),
        )
        if d.tier == "core_single":
            core_entries.append(entry)
        elif d.tier == "correlated_parlay":
            parlay_entries.append(entry)
        else:
            longshot_entries.append(entry)

    final_entries = core_entries + parlay_entries + longshot_entries
    exposure_by_game = [
        GameExposure(
            game_id=gid,
            matchup_label=game_meta[gid]["matchup_label"],
            allocated_pct=min(MAX_GAME_EXPOSURE_PCT, round(exp_pct, 4)),
            cap_pct=MAX_GAME_EXPOSURE_PCT,
        )
        for gid, exp_pct in sorted(
            allocation.game_exposures_pct.items(), key=lambda kv: kv[1], reverse=True
        )
        if exp_pct > 0.0
    ]

    total_units = round(sum(e.recommended_units for e in final_entries), 4)
    total_allocated = min(
        MAX_SLATE_EXPOSURE_PCT, round(sum(e.recommended_stake_pct for e in final_entries), 4)
    )
    weighted_ev = (
        round(
            sum(e.ev_pct * e.recommended_stake_pct for e in final_entries)
            / max(total_allocated, 1e-9),
            2,
        )
        if total_allocated > 0.0
        else 0.0
    )

    atomic_dist = compute_portfolio_atomic_distribution(final_entries, seed=seed)

    portfolio = WeeklyPortfolio(
        portfolio_id=portfolio_id,
        league_id=league_id,
        season=season,
        week_or_slate=slate_label,
        generated_at_utc=now_utc,
        bankroll_reference=bankroll_reference,
        kelly_fraction=kelly_fraction,
        allocation_profile=ALLOCATION_PROFILE_LABEL,
        max_parlay_appearances_per_player=MAX_PARLAY_APPEARANCES_PER_PLAYER,
        total_allocated_pct=total_allocated,
        max_single_play_cap_pct=MAX_SINGLE_PLAY_PCT,
        max_game_exposure_cap_pct=MAX_GAME_EXPOSURE_PCT,
        max_slate_exposure_cap_pct=MAX_SLATE_EXPOSURE_PCT,
        expected_portfolio_ev_pct=weighted_ev,
        active_units=total_units,
        core_singles=core_entries,
        correlated_parlays=parlay_entries,
        asymmetric_longshots=longshot_entries,
        exposure_by_game=exposure_by_game,
        atomic_distribution=atomic_dist,
        status="active",
    )

    if persist:
        _persist_portfolio(con, portfolio)

    return portfolio


def build_all_portfolios(
    con: duckdb.DuckDBPyConnection,
    *,
    bankroll_reference: float = 10000.0,
    kelly_fraction: float = DEFAULT_KELLY_FRACTION,
    seed: int = 42,
    persist: bool = True,
) -> list[WeeklyPortfolio]:
    """Build active weekly portfolios across every league present in `games`."""
    rows = con.execute("SELECT DISTINCT league_id FROM games ORDER BY league_id").fetchall()
    portfolios: list[WeeklyPortfolio] = []
    valid_leagues: tuple[LeagueId, ...] = ("nfl", "nba", "mlb", "nhl")
    for idx, (lid_raw,) in enumerate(rows):
        lid = str(lid_raw)
        if lid in valid_leagues:
            typed_lid: LeagueId = lid
            portfolios.append(
                build_weekly_portfolio(
                    con,
                    typed_lid,
                    bankroll_reference=bankroll_reference,
                    kelly_fraction=kelly_fraction,
                    seed=seed + idx * 101,
                    persist=persist,
                )
            )
    return portfolios
