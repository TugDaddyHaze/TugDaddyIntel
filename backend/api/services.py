"""Shared contract-validated query & execution services for TugDaddyBets v2.0.

All read builders accept a DuckDB connection ``con`` and return strictly validated
Pydantic v2 contract models from ``contracts.models`` so both FastAPI endpoints and
Phase 3's ``automation/export_static.py`` guarantee 100% API/Static JSON parity.
"""

from __future__ import annotations

import importlib
import inspect
import json
import logging
import math
import os
import time
import uuid
from datetime import UTC, datetime
from typing import Any, Literal

import duckdb
import numpy as np

from backend.db.connection import DatabaseManager, init_schema, resolve_db_path
from backend.db.repository import LEAGUE_IDS, SportsIntelRepository
from backend.ingestion.replay import run_ingestion
from backend.quant import (
    build_all_portfolios,
    build_game_correlation_matrix,
    build_weekly_portfolio,
    compute_portfolio_performance,
    grade_settled_picks,
    scan_all_anomalies,
    scan_anomalies,
)
from contracts.models import (
    ArticleListResponse,
    ArticleSummary,
    CommandCenterResponse,
    CorrelationsResponse,
    DataMode,
    LeagueId,
    MonteCarloRequest,
    NormalizedGame,
    OpsStatusResponse,
    PipelineMode,
    PipelineRunLog,
    PipelineStageMetric,
    PortfolioCurrentResponse,
    PortfolioEntry,
    PortfolioPerformanceResponse,
    QuantHandoffLeg,
    ScrollytellingArticle,
    SportFilter,
    SwipeCard,
    SwipeCardCategory,
    SwipeDeckResponse,
    WeeklyPortfolio,
)

logger = logging.getLogger(__name__)

_LEAGUE_ORDER: dict[LeagueId, int] = {lid: idx for idx, lid in enumerate(LEAGUE_IDS)}
_MAX_CORRELATION_AVAILABLE_GAMES: int = 24
_MAX_COMMAND_CENTER_EDGES: int = 6
_MAX_COMMAND_CENTER_QUICK_HITS: int = 6
_MAX_COMMAND_CENTER_GAMES: int = 16


# =============================================================================
# Internal Helpers (Numerical Hygiene, DB Introspection & Editorial Summaries)
# =============================================================================


def _safe_float(value: float, default: float = 0.0) -> float:
    """Return finite float value or ``default``."""
    fval = float(value)
    return fval if math.isfinite(fval) else default


def _clamp_pct(value: float) -> float:
    """Clamp percentage value strictly to ``[0.0, 100.0]`` with finite guarantee."""
    clean = _safe_float(value, 0.0)
    return round(min(100.0, max(0.0, clean)), 2)


def _infer_db_path(con: duckdb.DuckDBPyConnection) -> str:
    """Infer the active DuckDB file path via ``PRAGMA database_list``."""
    try:
        rows = con.execute("PRAGMA database_list").fetchall()
        for row in rows:
            if len(row) >= 3 and row[2]:
                return str(row[2])
        if rows:
            return ":memory:"
    except Exception:
        logger.debug("Falling back to resolve_db_path() for OpsStatusResponse.db_path")
    return str(resolve_db_path())


def _parse_json_dict(raw: Any) -> dict[str, Any]:
    """Safely parse a DuckDB JSON cell into a Python dict."""
    if isinstance(raw, dict):
        return raw
    if isinstance(raw, str) and raw.strip():
        try:
            parsed = json.loads(raw)
            if isinstance(parsed, dict):
                return parsed
        except json.JSONDecodeError:
            return {}
    return {}


def _compute_total_fact_audit_pass_rate(con: duckdb.DuckDBPyConnection) -> float:
    """Compute aggregate fact-grounding audit pass rate across articles and swipe cards."""
    total_checked = 0
    total_verified = 0
    pass_rates: list[float] = []

    for table in ("articles", "swipe_cards"):
        rows = con.execute(
            f"SELECT fact_audit_json FROM {table} WHERE status != 'draft'",
        ).fetchall()
        for (raw_audit,) in rows:
            audit = _parse_json_dict(raw_audit)
            if not audit:
                continue
            checked = int(audit.get("total_numbers_checked", 0) or 0)
            verified = int(audit.get("verified_count", 0) or 0)
            if checked > 0:
                total_checked += checked
                total_verified += min(verified, checked)
            rate = audit.get("pass_rate")
            if isinstance(rate, (int, float)) and not isinstance(rate, bool):
                pass_rates.append(_clamp_pct(float(rate)))

    if total_checked > 0:
        return _clamp_pct((float(total_verified) / float(total_checked)) * 100.0)
    if pass_rates:
        return _clamp_pct(sum(pass_rates) / float(len(pass_rates)))

    latest_run_row = con.execute(
        "SELECT fact_audit_pass_rate FROM pipeline_runs ORDER BY started_at_utc DESC LIMIT 1"
    ).fetchone()
    if latest_run_row is not None and latest_run_row[0] is not None:
        return _clamp_pct(float(latest_run_row[0]))
    return 100.0


def _count_published_articles(con: duckdb.DuckDBPyConnection, sport: SportFilter) -> int:
    """Count total published Scrollytelling articles matching ``sport``."""
    if sport == "all":
        row = con.execute("SELECT COUNT(*) FROM articles WHERE status = 'published'").fetchone()
    else:
        row = con.execute(
            "SELECT COUNT(*) FROM articles WHERE status = 'published' AND league_id = ?",
            [sport],
        ).fetchone()
    return int(row[0]) if row is not None else 0


def _count_published_swipe_cards(
    con: duckdb.DuckDBPyConnection,
    sport: SportFilter,
    category: SwipeCardCategory | None,
) -> int:
    """Count total published Swipe Deck cards matching ``sport`` and optional ``category``."""
    clauses = ["status = 'published'"]
    params: list[Any] = []
    if sport != "all":
        clauses.append("league_id = ?")
        params.append(sport)
    if category is not None:
        clauses.append("category = ?")
        params.append(category)
    where_sql = " AND ".join(clauses)
    row = con.execute(f"SELECT COUNT(*) FROM swipe_cards WHERE {where_sql}", params).fetchone()
    return int(row[0]) if row is not None else 0


def article_to_summary(article: ScrollytellingArticle) -> ArticleSummary:
    """Convert a published ``ScrollytellingArticle`` into its compact ``ArticleSummary``."""
    return ArticleSummary(
        article_id=article.article_id,
        slug=article.slug,
        league_id=article.league_id,
        season=article.season,
        week_or_slate=article.week_or_slate,
        title=article.title,
        dek=article.dek,
        hero_thesis=article.hero_thesis,
        author_persona=article.author_persona,
        reading_time_min=article.reading_time_min,
        key_stat_badges=article.key_stat_badges,
        preview_chart=article.steps[0].chart_directive,
        fact_audit_pass_rate=_clamp_pct(article.fact_audit.pass_rate),
        published_at_utc=article.published_at_utc,
    )


def _list_upcoming_games(
    repo: SportsIntelRepository,
    sport: SportFilter,
    limit: int,
) -> list[NormalizedGame]:
    """Return active upcoming games (``in_progress`` then ``scheduled``), falling back to recent."""
    in_progress = repo.list_games(league_id=sport, status="in_progress")
    scheduled = repo.list_games(league_id=sport, status="scheduled")
    upcoming = [*in_progress, *scheduled]
    if upcoming:
        return upcoming[:limit]
    final_games = repo.list_games(league_id=sport, status="final")
    final_games.sort(key=lambda g: (g.start_time_utc, g.game_id), reverse=True)
    return final_games[:limit]


def _select_top_correlated_edges(
    portfolios: list[WeeklyPortfolio],
    sport: SportFilter,
    limit: int = _MAX_COMMAND_CENTER_EDGES,
) -> list[PortfolioEntry]:
    """Select top correlated edges for Command Center with multi-league balance."""
    parlays_by_league: dict[LeagueId, list[PortfolioEntry]] = {}
    fallback_singles: list[PortfolioEntry] = []

    for pf in portfolios:
        sorted_parlays = sorted(
            pf.correlated_parlays,
            key=lambda e: (e.ev_pct, e.correlation_lift_pct, e.conviction_score),
            reverse=True,
        )
        if sorted_parlays:
            parlays_by_league.setdefault(pf.league_id, []).extend(sorted_parlays)
        fallback_singles.extend(pf.core_singles)
        fallback_singles.extend(pf.asymmetric_longshots)

    selected: list[PortfolioEntry] = []
    seen_ids: set[str] = set()

    if sport == "all":
        # Guarantee broad league representation by taking top correlated parlay per league first
        for lid in LEAGUE_IDS:
            league_parlays = parlays_by_league.get(lid, [])
            if league_parlays and len(selected) < limit:
                top_entry = league_parlays[0]
                if top_entry.entry_id not in seen_ids:
                    selected.append(top_entry)
                    seen_ids.add(top_entry.entry_id)

    remaining_parlays: list[PortfolioEntry] = []
    for league_parlays in parlays_by_league.values():
        remaining_parlays.extend(league_parlays)
    remaining_parlays.sort(
        key=lambda e: (e.ev_pct, e.correlation_lift_pct, e.conviction_score),
        reverse=True,
    )
    for entry in remaining_parlays:
        if len(selected) >= limit:
            break
        if entry.entry_id not in seen_ids:
            selected.append(entry)
            seen_ids.add(entry.entry_id)

    if len(selected) < limit:
        fallback_singles.sort(
            key=lambda e: (e.ev_pct, e.conviction_score),
            reverse=True,
        )
        for entry in fallback_singles:
            if len(selected) >= limit:
                break
            if entry.entry_id not in seen_ids:
                selected.append(entry)
                seen_ids.add(entry.entry_id)

    return selected


# =============================================================================
# Shared Contract-Validated Read Query Services (API + Static Export Parity)
# =============================================================================


def build_command_center_response(
    con: duckdb.DuckDBPyConnection,
    sport: SportFilter = "all",
) -> CommandCenterResponse:
    """Build contract-validated ``CommandCenterResponse`` for the requested sport filter."""
    repo = SportsIntelRepository(con)
    article_list = build_article_list_response(con, sport=sport, limit=1)
    featured_story = article_list.articles[0] if article_list.articles else None

    performance = compute_portfolio_performance(con, sport=sport)
    quick_hits = build_swipe_deck_response(
        con,
        sport=sport,
        category=None,
        limit=_MAX_COMMAND_CENTER_QUICK_HITS,
    ).cards

    active_portfolios = repo.list_portfolios(league_id=sport, status="active")
    top_edges = _select_top_correlated_edges(
        active_portfolios,
        sport=sport,
        limit=_MAX_COMMAND_CENTER_EDGES,
    )
    upcoming_games = _list_upcoming_games(repo, sport=sport, limit=_MAX_COMMAND_CENTER_GAMES)
    recent_runs = repo.list_pipeline_runs(limit=1)
    latest_run = recent_runs[0] if recent_runs else None

    return CommandCenterResponse(
        sport=sport,
        generated_at_utc=datetime.now(UTC),
        featured_story=featured_story,
        portfolio_kpis=performance.kpis,
        quick_hits_preview=quick_hits,
        top_correlated_edges=top_edges,
        upcoming_games=upcoming_games,
        latest_run=latest_run,
    )


def build_swipe_deck_response(
    con: duckdb.DuckDBPyConnection,
    sport: SportFilter = "all",
    category: SwipeCardCategory | None = None,
    limit: int = 30,
) -> SwipeDeckResponse:
    """Build contract-validated ``SwipeDeckResponse`` containing ONLY published cards."""
    repo = SportsIntelRepository(con)
    safe_limit = max(1, min(100, int(limit)))
    raw_cards = repo.list_swipe_cards(
        league_id=sport,
        category=category,
        status="published",
        limit=safe_limit,
    )
    published_cards: list[SwipeCard] = [c for c in raw_cards if c.status == "published"]
    total = _count_published_swipe_cards(con, sport=sport, category=category)
    return SwipeDeckResponse(
        sport=sport,
        category=category,
        total=max(total, len(published_cards)),
        cards=published_cards,
    )


def build_article_list_response(
    con: duckdb.DuckDBPyConnection,
    sport: SportFilter = "all",
    limit: int = 20,
) -> ArticleListResponse:
    """Build contract-validated ``ArticleListResponse`` containing ONLY published stories."""
    repo = SportsIntelRepository(con)
    safe_limit = max(1, min(50, int(limit)))
    raw_articles = repo.list_articles(league_id=sport, status="published", limit=safe_limit)
    published_summaries = [
        article_to_summary(article) for article in raw_articles if article.status == "published"
    ]
    total = _count_published_articles(con, sport=sport)
    return ArticleListResponse(
        sport=sport,
        total=max(total, len(published_summaries)),
        articles=published_summaries,
    )


def build_article_detail(
    con: duckdb.DuckDBPyConnection,
    slug: str,
) -> ScrollytellingArticle | None:
    """Return a single published ``ScrollytellingArticle`` by slug, or ``None``."""
    repo = SportsIntelRepository(con)
    article = repo.get_article_by_slug(slug)
    if article is None or article.status != "published":
        return None
    return article


def build_portfolio_current_response(
    con: duckdb.DuckDBPyConnection,
    sport: SportFilter = "all",
) -> PortfolioCurrentResponse:
    """Build contract-validated ``PortfolioCurrentResponse`` for active slate portfolios."""
    repo = SportsIntelRepository(con)
    performance = compute_portfolio_performance(con, sport=sport)
    active_portfolios = repo.list_portfolios(league_id=sport, status="active")
    active_portfolios.sort(
        key=lambda pf: (
            _LEAGUE_ORDER.get(pf.league_id, 99),
            -pf.generated_at_utc.timestamp(),
            pf.portfolio_id,
        )
    )
    return PortfolioCurrentResponse(
        sport=sport,
        kpis=performance.kpis,
        portfolios=active_portfolios,
    )


def build_portfolio_performance_response(
    con: duckdb.DuckDBPyConnection,
    sport: SportFilter = "all",
) -> PortfolioPerformanceResponse:
    """Build contract-validated ``PortfolioPerformanceResponse`` via the quant grader."""
    return compute_portfolio_performance(con, sport=sport)


def build_correlations_response(
    con: duckdb.DuckDBPyConnection,
    sport: SportFilter = "all",
    game_id: str | None = None,
) -> CorrelationsResponse | None:
    """Build contract-validated ``CorrelationsResponse`` for a selected or featured game.

    Defaults to the top upcoming game for ``sport`` when ``game_id`` is omitted,
    computes the Ledoit-Wolf shrunk PSD ``CorrelationMatrix``, and emits selectable
    ``QuantHandoffLeg`` objects aligned 1-to-1 with ``correlation_matrix.entities``.
    """
    repo = SportsIntelRepository(con)
    available_games = _list_upcoming_games(
        repo,
        sport=sport,
        limit=_MAX_CORRELATION_AVAILABLE_GAMES,
    )

    selected_game: NormalizedGame | None = None
    if game_id is not None:
        candidate = repo.get_game(game_id)
        if candidate is None:
            return None
        if sport != "all" and candidate.league_id != sport:
            return None
        selected_game = candidate
        if all(g.game_id != selected_game.game_id for g in available_games):
            available_games = [selected_game, *available_games][:_MAX_CORRELATION_AVAILABLE_GAMES]
    else:
        if not available_games:
            return None
        selected_game = available_games[0]

    corr_matrix = build_game_correlation_matrix(
        con,
        selected_game.league_id,
        selected_game.game_id,
    )
    available_legs = [
        QuantHandoffLeg(
            entity_id=ent.entity_id,
            entity_name=ent.entity_name,
            team_abbr=ent.team_abbr,
            market_type="player_prop",
            stat_key=ent.stat_key,
            stat_label=ent.stat_label,
            side="over",
            line=ent.default_line,
            american_odds=ent.default_odds_american,
            opp_american_odds=ent.opp_odds_american,
            projected_mean=ent.projected_mean,
            projected_std=ent.projected_std,
            distribution_type=ent.distribution_type,
            weibull_hazard_pct=ent.weibull_hazard_pct,
            shrinkage_tau_pct=ent.shrinkage_tau_pct,
        )
        for ent in corr_matrix.entities
    ]

    return CorrelationsResponse(
        sport=sport,
        selected_game=selected_game,
        available_games=available_games,
        correlation_matrix=corr_matrix,
        available_legs=available_legs,
    )


def build_ops_status_response(
    con: duckdb.DuckDBPyConnection,
    data_mode: DataMode = "api",
    *,
    db_path: str | None = None,
    github_actions_url: str | None = None,
) -> OpsStatusResponse:
    """Build contract-validated ``OpsStatusResponse`` across all 4 leagues."""
    repo = SportsIntelRepository(con)
    leagues = repo.get_league_freshness()
    recent_runs = repo.list_pipeline_runs(limit=20)
    total_pass_rate = _compute_total_fact_audit_pass_rate(con)

    total_games = sum(lg.games_count for lg in leagues)
    health: Literal["healthy", "degraded", "initializing"]
    if total_games == 0:
        health = "initializing"
    elif recent_runs and recent_runs[0].status in ("failed", "partial"):
        health = "degraded"
    else:
        health = "healthy"

    resolved_db_path = db_path if db_path is not None else _infer_db_path(con)
    resolved_gh_url = (
        github_actions_url
        if github_actions_url is not None
        else (os.environ.get("GITHUB_ACTIONS_URL", "").strip() or None)
    )

    return OpsStatusResponse(
        health=health,
        data_mode=data_mode,
        db_path=resolved_db_path,
        github_actions_url=resolved_gh_url,
        total_fact_audit_pass_rate=total_pass_rate,
        leagues=leagues,
        recent_runs=recent_runs,
    )


# =============================================================================
# Simulation Context Lookup & Autonomous Pipeline Trigger Orchestration
# =============================================================================


def load_simulation_context(
    con: duckdb.DuckDBPyConnection,
    req: MonteCarloRequest,
) -> tuple[list[list[float]] | None, str | None]:
    """Load game home team and empirical correlation submatrix for ``simulate_parlay_copula``.

    When ``req.custom_correlation_matrix`` is omitted, extracts the exact ``k x k``
    submatrix from ``build_game_correlation_matrix`` matching ``req.legs`` so Quant Lab
    live simulations mirror ``GET /api/v1/quant/correlations`` bit-for-bit.
    """
    repo = SportsIntelRepository(con)
    game = repo.get_game(req.game_id)
    home_team_abbr = game.home_team_abbr if game is not None else None

    if req.custom_correlation_matrix is not None:
        return (None, home_team_abbr)

    k = len(req.legs)
    if k <= 1:
        return ([[1.0]], home_team_abbr)

    corr_matrix = build_game_correlation_matrix(con, req.league_id, req.game_id)
    if not corr_matrix.entities:
        return (None, home_team_abbr)

    idx_by_key = {ent.entity_key: idx for idx, ent in enumerate(corr_matrix.entities)}
    idx_by_eid = {ent.entity_id: idx for idx, ent in enumerate(corr_matrix.entities)}

    leg_indices: list[int | None] = [
        idx_by_key.get(f"{leg.entity_id}:{leg.stat_key}", idx_by_eid.get(leg.entity_id))
        for leg in req.legs
    ]

    sub = np.eye(k, dtype=np.float64)
    for i in range(k):
        for j in range(i + 1, k):
            idx_i = leg_indices[i]
            idx_j = leg_indices[j]
            if idx_i is not None and idx_j is not None:
                corr_val = 0.65 if idx_i == idx_j else float(corr_matrix.matrix[idx_i][idx_j])
            else:
                corr_val = 0.0
            sub[i, j] = corr_val
            sub[j, i] = corr_val

    matrix_list = [[round(float(sub[i, j]), 6) for j in range(k)] for i in range(k)]
    return (matrix_list, home_team_abbr)


def _try_automation_runner(
    *,
    sport: SportFilter,
    mode: PipelineMode,
    triggered_by: Literal["cli", "scheduler", "github_actions", "api_manual", "startup"],
    db_manager: DatabaseManager,
    seed: int,
) -> PipelineRunLog | None:
    """Lazily invoke ``automation.runner.run_pipeline_cycle`` if installed."""
    try:
        runner_mod = importlib.import_module("automation.runner")
    except ImportError:
        return None

    run_fn = getattr(runner_mod, "run_pipeline_cycle", None)
    if not callable(run_fn):
        return None

    sig = inspect.signature(run_fn)
    candidate_kwargs: dict[str, Any] = {
        "sport": sport,
        "mode": mode,
        "triggered_by": triggered_by,
        "seed": seed,
        "data_dir": db_manager.data_dir,
        "db_path": db_manager.db_path,
        "export_static": False,
    }
    accepted_kwargs: dict[str, Any] = {}
    has_var_kw = any(p.kind == inspect.Parameter.VAR_KEYWORD for p in sig.parameters.values())
    for key, val in candidate_kwargs.items():
        if has_var_kw or key in sig.parameters:
            accepted_kwargs[key] = val

    result = run_fn(**accepted_kwargs)
    if isinstance(result, PipelineRunLog):
        return result
    if isinstance(result, dict):
        return PipelineRunLog.model_validate(result)
    nested_run = getattr(result, "run", None)
    if isinstance(nested_run, PipelineRunLog):
        return nested_run
    return None


def _try_editorial_studio(
    con: duckdb.DuckDBPyConnection,
    *,
    sport: SportFilter,
    seed: int,
) -> tuple[PipelineStageMetric, int, int, float | None]:
    """Lazily invoke ``backend.editorial.run_editorial_studio`` when installed."""
    try:
        editorial_mod = importlib.import_module("backend.editorial")
    except ImportError:
        return (
            PipelineStageMetric(
                stage_name="generate_editorial",
                status="skipped",
                duration_ms=0,
                records_processed=0,
                detail="backend.editorial module not installed yet.",
            ),
            0,
            0,
            None,
        )

    run_studio = getattr(editorial_mod, "run_editorial_studio", None)
    if not callable(run_studio):
        return (
            PipelineStageMetric(
                stage_name="generate_editorial",
                status="skipped",
                duration_ms=0,
                records_processed=0,
                detail="backend.editorial.run_editorial_studio not exported yet.",
            ),
            0,
            0,
            None,
        )

    t0 = time.perf_counter()
    summary = run_studio(con, sport=sport, seed=seed)
    elapsed_ms = max(0, round((time.perf_counter() - t0) * 1000.0))

    articles_pub = int(getattr(summary, "articles_published", 0) or 0)
    cards_pub = int(getattr(summary, "cards_published", 0) or 0)
    pass_rate_raw = getattr(summary, "fact_audit_pass_rate", None)
    pass_rate = (
        _clamp_pct(float(pass_rate_raw))
        if isinstance(pass_rate_raw, (int, float)) and not isinstance(pass_rate_raw, bool)
        else None
    )

    if articles_pub == 0 and cards_pub == 0:
        articles_pub = _count_published_articles(con, sport)
        cards_pub = _count_published_swipe_cards(con, sport, None)

    return (
        PipelineStageMetric(
            stage_name="generate_editorial",
            status="succeeded",
            duration_ms=elapsed_ms,
            records_processed=articles_pub + cards_pub,
            detail=f"Published {articles_pub} articles and {cards_pub} swipe cards.",
        ),
        articles_pub,
        cards_pub,
        pass_rate,
    )


def execute_pipeline_trigger(
    db_manager: DatabaseManager,
    *,
    sport: SportFilter = "all",
    mode: PipelineMode = "replay",
    triggered_by: Literal["cli", "scheduler", "github_actions", "api_manual", "startup"] = (
        "api_manual"
    ),
    seed: int = 42,
) -> PipelineRunLog:
    """Execute a full idempotent pipeline cycle and persist a ``PipelineRunLog``.

    Prefers ``automation.runner.run_pipeline_cycle`` when installed, and otherwise
    orchestrates ingestion, grading, portfolio construction, anomaly scanning, and
    (lazily) the Autonomous Editorial Studio directly.
    """
    delegated = _try_automation_runner(
        sport=sport,
        mode=mode,
        triggered_by=triggered_by,
        db_manager=db_manager,
        seed=seed,
    )
    if delegated is not None:
        return delegated

    started_at = datetime.now(UTC)
    t_total = time.perf_counter()
    ts_token = started_at.strftime("%Y%m%dT%H%M%SZ")
    run_id = f"run-{triggered_by}-{sport}-{ts_token}-{uuid.uuid4().hex[:8]}"

    stages: list[PipelineStageMetric] = []
    records_ingested = 0
    picks_graded = 0
    portfolios_built = 0
    anomalies_detected = 0
    articles_published = 0
    cards_published = 0
    fact_pass_rate = 100.0
    run_status: Literal["running", "succeeded", "partial", "failed"] = "succeeded"
    error_message: str | None = None

    with db_manager.read_write(transactional=False) as con:
        init_schema(con)
        repo = SportsIntelRepository(con)

        try:
            # Stage 1: Ingestion
            t0 = time.perf_counter()
            ingest_res = run_ingestion(
                con,
                sport=sport,
                mode=mode,
                seed=seed,
                data_dir=db_manager.data_dir,
                export_parquet=True,
            )
            records_ingested = ingest_res.records_ingested
            leagues_csv = ", ".join(ingest_res.leagues_ingested)
            stages.append(
                PipelineStageMetric(
                    stage_name="ingest",
                    status="succeeded",
                    duration_ms=max(0, round((time.perf_counter() - t0) * 1000.0)),
                    records_processed=records_ingested,
                    detail=f"Ingested {ingest_res.games_ingested} games across {leagues_csv}.",
                )
            )

            # Stage 2: Grade settled picks across all completed slates
            t0 = time.perf_counter()
            picks_graded = grade_settled_picks(
                con,
                league_id=None if sport == "all" else sport,
            )
            stages.append(
                PipelineStageMetric(
                    stage_name="grade_picks",
                    status="succeeded",
                    duration_ms=max(0, round((time.perf_counter() - t0) * 1000.0)),
                    records_processed=picks_graded,
                    detail=f"Graded {picks_graded} settled portfolio legs.",
                )
            )

            # Stage 3: Build 70/30 High-Floor 3-tier portfolios
            t0 = time.perf_counter()
            if sport == "all":
                built = build_all_portfolios(con, seed=seed, persist=True)
            else:
                built = [build_weekly_portfolio(con, sport, seed=seed, persist=True)]
            portfolios_built = len(built)
            stages.append(
                PipelineStageMetric(
                    stage_name="build_portfolios",
                    status="succeeded",
                    duration_ms=max(0, round((time.perf_counter() - t0) * 1000.0)),
                    records_processed=portfolios_built,
                    detail=f"Built {portfolios_built} active weekly portfolios.",
                )
            )

            # Stage 4: Scan statistical anomalies
            t0 = time.perf_counter()
            if sport == "all":
                anoms = scan_all_anomalies(con, persist=True)
            else:
                anoms = scan_anomalies(con, sport, persist=True)
            anomalies_detected = len(anoms)
            stages.append(
                PipelineStageMetric(
                    stage_name="scan_anomalies",
                    status="succeeded",
                    duration_ms=max(0, round((time.perf_counter() - t0) * 1000.0)),
                    records_processed=anomalies_detected,
                    detail=f"Detected {anomalies_detected} fact-locked anomalies.",
                )
            )

            # Stage 5: Lazy Autonomous Editorial Studio
            ed_stage, articles_published, cards_published, ed_pass_rate = _try_editorial_studio(
                con,
                sport=sport,
                seed=seed,
            )
            stages.append(ed_stage)
            fact_pass_rate = (
                ed_pass_rate
                if ed_pass_rate is not None
                else _compute_total_fact_audit_pass_rate(con)
            )

        except Exception as exc:
            logger.exception("Pipeline trigger run %s failed", run_id)
            run_status = "partial" if any(s.status == "succeeded" for s in stages) else "failed"
            error_message = str(exc)
            stages.append(
                PipelineStageMetric(
                    stage_name="pipeline_error",
                    status="failed",
                    duration_ms=0,
                    records_processed=0,
                    detail=error_message[:400],
                )
            )

        finished_at = datetime.now(UTC)
        total_duration_ms = max(0, round((time.perf_counter() - t_total) * 1000.0))
        run_log = PipelineRunLog(
            run_id=run_id,
            league_scope=sport,
            mode=mode,
            triggered_by=triggered_by,
            started_at_utc=started_at,
            finished_at_utc=finished_at,
            duration_ms=total_duration_ms,
            status=run_status,
            stages=stages,
            records_ingested=records_ingested,
            picks_graded=picks_graded,
            portfolios_built=portfolios_built,
            anomalies_detected=anomalies_detected,
            articles_published=articles_published,
            cards_published=cards_published,
            fact_audit_pass_rate=_clamp_pct(fact_pass_rate),
            error_message=error_message,
        )
        repo.upsert_pipeline_run(run_log)
        return run_log


__all__ = [
    "article_to_summary",
    "build_article_detail",
    "build_article_list_response",
    "build_command_center_response",
    "build_correlations_response",
    "build_ops_status_response",
    "build_portfolio_current_response",
    "build_portfolio_performance_response",
    "build_swipe_deck_response",
    "execute_pipeline_trigger",
    "load_simulation_context",
]
