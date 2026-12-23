"""Contract schema validation for FastAPI routes, static JSON exports, and scheduler."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import jsonschema
import pytest

from automation.scheduler import SCHEDULE_SPECS, build_scheduler
from contracts.models import (
    ArticleListResponse,
    CommandCenterResponse,
    CorrelationsResponse,
    MonteCarloResult,
    NormalizedGame,
    OpsStatusResponse,
    PortfolioCurrentResponse,
    PortfolioPerformanceResponse,
    ScrollytellingArticle,
    SwipeDeckResponse,
)

ALL_SPORTS = ("all", "nfl", "nba", "mlb", "nhl")


def _load_schema(repo_root: Path, schema_name: str) -> dict[str, Any]:
    path = repo_root / "contracts" / "schemas" / f"{schema_name}.json"
    return json.loads(path.read_text(encoding="utf-8"))  # type: ignore[no-any-return]


def _assert_no_nonfinite_json_text(raw_text: str, label: str) -> None:
    """Reject literal NaN / Infinity tokens inside serialized JSON."""
    assert "NaN" not in raw_text, f"Found NaN in {label}"
    assert "Infinity" not in raw_text, f"Found Infinity in {label}"


def test_healthz_and_ops_status_contracts(api_client, repo_root: Path):
    """Validate `/healthz`, `/api/v1/ops/status`, and `X-Ops-Key` 401 guard."""
    hz = api_client.get("/healthz")
    assert hz.status_code == 200
    assert hz.json()["db_ready"] is True

    ops = api_client.get("/api/v1/ops/status")
    assert ops.status_code == 200
    _assert_no_nonfinite_json_text(ops.text, "/api/v1/ops/status")
    ops_json = ops.json()
    jsonschema.validate(instance=ops_json, schema=_load_schema(repo_root, "OpsStatusResponse"))
    parsed_ops = OpsStatusResponse.model_validate(ops_json)
    assert parsed_ops.data_mode == "api"
    assert len(parsed_ops.leagues) == 4

    # Missing X-Ops-Key MUST return 401
    r_missing = api_client.post("/api/v1/ops/trigger", json={"sport": "nfl", "mode": "replay"})
    assert r_missing.status_code == 401

    # Invalid X-Ops-Key MUST return 401
    r_bad = api_client.post(
        "/api/v1/ops/trigger",
        headers={"X-Ops-Key": "wrong-key"},
        json={"sport": "nfl", "mode": "replay"},
    )
    assert r_bad.status_code == 401


@pytest.mark.parametrize("sport", ALL_SPORTS)
def test_all_sport_get_endpoints_match_schemas(api_client, repo_root: Path, sport: str):
    """Validate every GET route across `all,nfl,nba,mlb,nhl` against JSON Schemas & Pydantic."""
    checks: list[tuple[str, str, type[Any]]] = [
        (f"/api/v1/command-center?sport={sport}", "CommandCenterResponse", CommandCenterResponse),
        (f"/api/v1/swipe-deck?sport={sport}", "SwipeDeckResponse", SwipeDeckResponse),
        (f"/api/v1/articles?sport={sport}", "ArticleListResponse", ArticleListResponse),
        (
            f"/api/v1/portfolio/current?sport={sport}",
            "PortfolioCurrentResponse",
            PortfolioCurrentResponse,
        ),
        (
            f"/api/v1/portfolio/performance?sport={sport}",
            "PortfolioPerformanceResponse",
            PortfolioPerformanceResponse,
        ),
        (
            f"/api/v1/quant/correlations?sport={sport}",
            "CorrelationsResponse",
            CorrelationsResponse,
        ),
    ]
    for url, schema_name, model_cls in checks:
        resp = api_client.get(url)
        assert resp.status_code == 200, f"{url} returned {resp.status_code}: {resp.text}"
        _assert_no_nonfinite_json_text(resp.text, url)
        payload = resp.json()
        jsonschema.validate(instance=payload, schema=_load_schema(repo_root, schema_name))
        model_cls.model_validate(payload)


def test_article_detail_404_and_simulate_422_and_200(api_client, repo_root: Path):
    """Check article detail 200/404 and quant simulate 200/422 contracts."""
    missing = api_client.get("/api/v1/articles/does-not-exist-slug-999")
    assert missing.status_code == 404

    listing = api_client.get("/api/v1/articles?sport=all").json()
    slug = listing["articles"][0]["slug"]
    detail_resp = api_client.get(f"/api/v1/articles/{slug}")
    assert detail_resp.status_code == 200
    jsonschema.validate(
        instance=detail_resp.json(),
        schema=_load_schema(repo_root, "ScrollytellingArticle"),
    )
    ScrollytellingArticle.model_validate(detail_resp.json())

    # Invalid simulate payload (0 legs, bad sim count) -> 422
    bad_sim = api_client.post(
        "/api/v1/quant/simulate",
        json={"league_id": "nfl", "game_id": "g1", "legs": [], "num_simulations": 10},
    )
    assert bad_sim.status_code == 422

    # Valid simulate payload using legs from correlations endpoint
    corr = api_client.get("/api/v1/quant/correlations?sport=nfl").json()
    parlay_fields = (
        "entity_id",
        "entity_name",
        "team_abbr",
        "stat_key",
        "stat_label",
        "side",
        "line",
        "american_odds",
        "opp_american_odds",
        "projected_mean",
        "projected_std",
        "distribution_type",
        "weibull_hazard_pct",
        "shrinkage_tau_pct",
    )
    legs = [{k: leg[k] for k in parlay_fields if k in leg} for leg in corr["available_legs"][:2]]
    sim_resp = api_client.post(
        "/api/v1/quant/simulate",
        json={
            "league_id": "nfl",
            "game_id": corr["selected_game"]["game_id"],
            "legs": legs,
            "num_simulations": 5000,
            "seed": 42,
        },
    )
    assert sim_resp.status_code == 200, sim_resp.text
    _assert_no_nonfinite_json_text(sim_resp.text, "/api/v1/quant/simulate")
    jsonschema.validate(
        instance=sim_resp.json(),
        schema=_load_schema(repo_root, "MonteCarloResult"),
    )
    MonteCarloResult.model_validate(sim_resp.json())


def test_all_exported_static_snapshots_validate_against_contracts(seeded_env):
    """Validate EVERY static JSON file emitted by `export_static.py` against Pydantic models."""
    export_dir: Path = seeded_env.export_dir

    def _read_json(rel: str) -> Any:
        target = export_dir / rel
        assert target.is_file(), f"Missing static snapshot: {rel}"
        raw = target.read_text(encoding="utf-8")
        _assert_no_nonfinite_json_text(raw, rel)
        return json.loads(raw)

    # Command center, portfolio current & performance per sport
    for sport in ALL_SPORTS:
        CommandCenterResponse.model_validate(_read_json(f"command-center-{sport}.json"))
        PortfolioCurrentResponse.model_validate(_read_json(f"portfolio/current-{sport}.json"))
        PortfolioPerformanceResponse.model_validate(
            _read_json(f"portfolio/performance-{sport}.json")
        )

    # Canonical performance.json copy matches performance-all.json
    perf_copy = _read_json("portfolio/performance.json")
    perf_all = _read_json("portfolio/performance-all.json")
    PortfolioPerformanceResponse.model_validate(perf_copy)
    assert perf_copy == perf_all

    # Swipe deck
    deck = SwipeDeckResponse.model_validate(_read_json("swipe-deck.json"))
    assert deck.total >= 24

    # Articles index + every published article file
    art_index = ArticleListResponse.model_validate(_read_json("articles/index.json"))
    assert art_index.total >= 8
    for summary in art_index.articles:
        art = ScrollytellingArticle.model_validate(_read_json(f"articles/{summary.slug}.json"))
        assert art.status == "published"

    # Correlations index + every game file across all 5 sport buckets
    for sport in ALL_SPORTS:
        idx = _read_json(f"correlations/{sport}/index.json")
        assert idx["sport"] == sport
        assert isinstance(idx["available_games"], list)
        assert idx["default_game_id"] is not None
        assert len(idx["available_games"]) >= 1
        for game_obj in idx["available_games"]:
            game = NormalizedGame.model_validate(game_obj)
            CorrelationsResponse.model_validate(
                _read_json(f"correlations/{sport}/{game.game_id}.json")
            )

    # Ops status
    ops = OpsStatusResponse.model_validate(_read_json("ops/status.json"))
    assert ops.data_mode == "static"
    assert ops.github_actions_url is not None and "sports_cycle.yml" in ops.github_actions_url


def test_apscheduler_registers_all_et_cadences():
    """Verify `build_scheduler()` registers all sport-aware ET jobs without running."""
    scheduler = build_scheduler(mode="auto", export_static=False)
    jobs = scheduler.get_jobs()
    job_ids = {j.id for j in jobs}
    assert len(jobs) == len(SCHEDULE_SPECS)
    assert str(scheduler.timezone) == "America/New_York"
    expected_ids = {
        "daily_rollup_0700_et",
        "mlb_pregame_1100_et",
        "mlb_afternoon_1700_et",
        "nba_evening_1700_et",
        "nhl_evening_1700_et",
        "nfl_thu_1900_et",
        "nfl_sun_1130_et",
        "nfl_mnf_1900_et",
        "editorial_mon_0800_et",
        "editorial_tue_0900_et",
        "editorial_wed_0900_et",
    }
    assert expected_ids == job_ids
