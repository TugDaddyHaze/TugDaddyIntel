"""Cross-language parity QA: Python `backend.quant` vs TypeScript `quantEngine.ts`."""

from __future__ import annotations

import json
import subprocess
from pathlib import Path
from typing import Any

import pytest

from backend.quant import power_devig, simulate_parlay_copula, step_american_odds
from contracts.models import MonteCarloRequest, ParlayLegInput

TS_HARNESS = r"""
import {
  powerDevig,
  simulateParlayLocally,
  stepAmericanOdds,
} from "./src/features/quant/quantEngine.ts";

let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => { input += chunk; });
process.stdin.on("end", () => {
  const payload = JSON.parse(input);
  const devig = payload.devig_pairs.map(([o1, o2]) => powerDevig(o1, o2));
  const steps = payload.step_cases.map(([o, d]) => stepAmericanOdds(o, d));
  const sims = payload.sim_cases.map((sc) =>
    simulateParlayLocally(sc.request, sc.corr_matrix, sc.home_team_abbr ?? null)
  );
  process.stdout.write(JSON.stringify({ devig, steps, sims }));
});
"""


def _run_ts_engine(repo_root: Path, payload: dict[str, Any]) -> dict[str, Any]:
    """Execute the TypeScript quant engine via `tsx` (avoiding shebang-less pnpm exec error)."""
    web_dir = repo_root / "web"
    tsx_bin = web_dir / "node_modules" / ".bin" / "tsx"
    if tsx_bin.is_file():
        cmd = [str(tsx_bin), "-e", TS_HARNESS]
        cwd = str(web_dir)
    else:
        cmd = ["sh", "-c", 'pnpm --dir web exec tsx -e "$1"', "--", TS_HARNESS]
        cwd = str(repo_root)

    proc = subprocess.run(
        cmd,
        cwd=cwd,
        input=json.dumps(payload),
        capture_output=True,
        text=True,
        check=False,
        timeout=60,
    )
    assert proc.returncode == 0, (
        f"TS quantEngine failed (rc={proc.returncode}):\n"
        f"STDOUT:\n{proc.stdout}\nSTDERR:\n{proc.stderr}"
    )
    return json.loads(proc.stdout)  # type: ignore[no-any-return]


def _build_parity_cases() -> list[tuple[str, MonteCarloRequest, list[list[float]]]]:
    """Construct diverse multi-leg correlated requests covering dists, signs, modes & Kelly."""
    # Case 1: Normal + LogNormal + Positive correlation (+0.65), adj mode, strong +EV (capped)
    req_pos_ev_cap = MonteCarloRequest(
        league_id="nfl",
        game_id="parity_nfl_pos",
        legs=[
            ParlayLegInput(
                entity_id="qb1",
                entity_name="Patrick QB",
                team_abbr="KC",
                stat_key="passing_yards",
                stat_label="Pass Yds",
                side="over",
                line=245.5,
                american_odds=-110,
                opp_american_odds=-110,
                projected_mean=290.0,
                projected_std=42.0,
                distribution_type="normal",
                weibull_hazard_pct=2.5,
                shrinkage_tau_pct=20.0,
            ),
            ParlayLegInput(
                entity_id="wr1",
                entity_name="Alpha WR",
                team_abbr="KC",
                stat_key="receiving_yards",
                stat_label="Rec Yds",
                side="over",
                line=62.5,
                american_odds=-110,
                opp_american_odds=-110,
                projected_mean=84.0,
                projected_std=22.0,
                distribution_type="lognormal",
                weibull_hazard_pct=3.5,
                shrinkage_tau_pct=22.0,
            ),
        ],
        num_simulations=40000,
        bankroll=10000.0,
        kelly_fraction=0.5,
        model_mode="adj",
        apply_weibull_survival=True,
        apply_market_shrinkage=True,
        parlay_american_odds=320,
        seed=42,
    )
    corr_pos = [[1.0, 0.65], [0.65, 1.0]]

    # Case 2: Poisson + Normal + Negative correlation (-0.45), raw mode, -EV (strict 0 stake)
    req_neg_ev = MonteCarloRequest(
        league_id="nhl",
        game_id="parity_nhl_neg",
        legs=[
            ParlayLegInput(
                entity_id="skater1",
                entity_name="Top Wing",
                team_abbr="EDM",
                stat_key="shots_on_goal",
                stat_label="SOG",
                side="over",
                line=4.5,
                american_odds=-115,
                opp_american_odds=-105,
                projected_mean=3.1,
                projected_std=1.7,
                distribution_type="poisson",
                weibull_hazard_pct=2.0,
                shrinkage_tau_pct=25.0,
            ),
            ParlayLegInput(
                entity_id="skater2",
                entity_name="Opp Center",
                team_abbr="FLA",
                stat_key="shots_on_goal",
                stat_label="SOG",
                side="over",
                line=3.5,
                american_odds=-110,
                opp_american_odds=-110,
                projected_mean=2.8,
                projected_std=1.6,
                distribution_type="normal",
                weibull_hazard_pct=2.0,
                shrinkage_tau_pct=25.0,
            ),
        ],
        num_simulations=40000,
        bankroll=10000.0,
        kelly_fraction=0.25,
        model_mode="raw",
        apply_weibull_survival=False,
        apply_market_shrinkage=False,
        parlay_american_odds=240,
        seed=99,
    )
    corr_neg = [[1.0, -0.45], [-0.45, 1.0]]

    # Case 3: 3-leg mixed (Normal, LogNormal, Poisson), adj mode, moderate +EV
    req_3leg = MonteCarloRequest(
        league_id="nba",
        game_id="parity_nba_3leg",
        legs=[
            ParlayLegInput(
                entity_id="pg1",
                entity_name="Guard One",
                team_abbr="BOS",
                stat_key="points",
                stat_label="Pts",
                side="over",
                line=22.5,
                american_odds=-110,
                opp_american_odds=-110,
                projected_mean=25.5,
                projected_std=6.2,
                distribution_type="normal",
                weibull_hazard_pct=2.8,
                shrinkage_tau_pct=18.0,
            ),
            ParlayLegInput(
                entity_id="f1",
                entity_name="Wing One",
                team_abbr="BOS",
                stat_key="rebounds",
                stat_label="Reb",
                side="over",
                line=7.5,
                american_odds=-105,
                opp_american_odds=-115,
                projected_mean=8.8,
                projected_std=2.8,
                distribution_type="lognormal",
                weibull_hazard_pct=3.0,
                shrinkage_tau_pct=20.0,
            ),
            ParlayLegInput(
                entity_id="g2",
                entity_name="Shooter Two",
                team_abbr="BOS",
                stat_key="threes_made",
                stat_label="3PM",
                side="over",
                line=2.5,
                american_odds=105,
                opp_american_odds=-125,
                projected_mean=3.3,
                projected_std=1.8,
                distribution_type="poisson",
                weibull_hazard_pct=2.5,
                shrinkage_tau_pct=22.0,
            ),
        ],
        num_simulations=40000,
        bankroll=10000.0,
        kelly_fraction=0.25,
        model_mode="adj",
        apply_weibull_survival=True,
        apply_market_shrinkage=True,
        parlay_american_odds=620,
        seed=7,
    )
    corr_3leg = [
        [1.0, 0.35, 0.42],
        [0.35, 1.0, 0.15],
        [0.42, 0.15, 1.0],
    ]

    return [
        ("pos_corr_adj_capped_ev", req_pos_ev_cap, corr_pos),
        ("neg_corr_raw_neg_ev", req_neg_ev, corr_neg),
        ("three_leg_mixed_adj", req_3leg, corr_3leg),
    ]


def test_python_vs_typescript_quant_engine_parity(repo_root: Path):
    """Python `backend.quant` and TS `quantEngine.ts` must match across all parity cases."""
    devig_pairs = [(-110, -110), (500, -700), (120, -145), (-220, 180)]
    step_cases = [(-100, 5), (100, -5), (-110, 10), (105, -10)]
    sim_cases = _build_parity_cases()

    ts_out = _run_ts_engine(
        repo_root,
        {
            "devig_pairs": devig_pairs,
            "step_cases": step_cases,
            "sim_cases": [
                {
                    "request": req.model_dump(mode="json"),
                    "corr_matrix": corr,
                    "home_team_abbr": None,
                }
                for _label, req, corr in sim_cases
            ],
        },
    )

    # 1. Power de-vig parity
    for idx, (o1, o2) in enumerate(devig_pairs):
        py_p1, _hold = power_devig(o1, o2)
        ts_p1 = float(ts_out["devig"][idx])
        assert ts_p1 == pytest.approx(py_p1, abs=1e-5), f"power_devig({o1},{o2}) mismatch"

    # 2. Odds boundary stepper parity
    for idx, (odds, delta) in enumerate(step_cases):
        assert int(ts_out["steps"][idx]) == step_american_odds(odds, delta)

    # 3. Full Gaussian Copula Monte Carlo + Kelly parity
    for idx, (label, req, corr) in enumerate(sim_cases):
        py_res = simulate_parlay_copula(req, corr_matrix=corr)
        ts_res = ts_out["sims"][idx]

        assert float(ts_res["novig_implied_prob"]) == pytest.approx(
            py_res.novig_implied_prob, abs=1e-4
        ), f"[{label}] novig_implied_prob mismatch"
        assert float(ts_res["independent_joint_prob"]) == pytest.approx(
            py_res.independent_joint_prob, abs=0.005
        ), f"[{label}] independent_joint_prob mismatch"
        assert float(ts_res["correlated_joint_prob"]) == pytest.approx(
            py_res.correlated_joint_prob, abs=0.015
        ), f"[{label}] correlated_joint_prob mismatch"
        assert float(ts_res["correlation_lift_pct"]) == pytest.approx(
            py_res.correlation_lift_pct, abs=4.0
        ), f"[{label}] correlation_lift_pct mismatch"
        assert float(ts_res["ev_pct"]) == pytest.approx(py_res.ev_pct, abs=3.5), (
            f"[{label}] ev_pct mismatch: py={py_res.ev_pct}, ts={ts_res['ev_pct']}"
        )
        assert float(ts_res["recommended_stake_pct"]) == pytest.approx(
            py_res.recommended_stake_pct, abs=0.35
        ), (
            f"[{label}] stake mismatch: py={py_res.recommended_stake_pct}, "
            f"ts={ts_res['recommended_stake_pct']}"
        )
        if py_res.ev_pct <= 0.0:
            assert float(ts_res["recommended_stake_pct"]) == 0.0
        assert float(ts_res["recommended_stake_pct"]) <= 3.0 + 1e-6
