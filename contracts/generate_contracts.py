"""Deterministic contract generator for JSON Schemas, OpenAPI 3.1, and TypeScript types.

Reads `contracts/models.py` (Single Source of Truth) and generates:
  1. `contracts/schemas/<ModelName>.json` (JSON Schema Draft 2020-12)
  2. `contracts/openapi.yaml` (OpenAPI 3.1.0 specification)
  3. `contracts/ts/types.ts` (Strict zero-`any` TypeScript interfaces & unions)

Usage:
  python3 contracts/generate_contracts.py          # Regenerate all artifacts
  python3 contracts/generate_contracts.py --check  # Fail non-zero on any drift
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any

from pydantic import BaseModel
from pydantic.json_schema import models_json_schema

REPO_ROOT = Path(__file__).resolve().parent.parent
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from contracts import models as m  # noqa: E402

CONTRACTS_DIR = Path(__file__).resolve().parent
SCHEMAS_DIR = CONTRACTS_DIR / "schemas"
TS_DIR = CONTRACTS_DIR / "ts"
OPENAPI_PATH = CONTRACTS_DIR / "openapi.yaml"
TS_PATH = TS_DIR / "types.ts"

# Core 11 mandated models + supporting API & domain contracts
EXPORTED_MODELS: list[type[BaseModel]] = [
    # Core 11 required domain payloads
    m.NormalizedGame,
    m.PlayerStatRow,
    m.OddsSnapshot,
    m.CorrelationMatrix,
    m.MonteCarloRequest,
    m.MonteCarloResult,
    m.WeeklyPortfolio,
    m.AnomalyBrief,
    m.ScrollytellingArticle,
    m.SwipeCard,
    m.PipelineRunLog,
    # Sport-specific metric contracts
    m.NFLSportMetrics,
    m.NBASportMetrics,
    m.MLBSportMetrics,
    m.NHLSportMetrics,
    # Supporting API envelopes
    m.CommandCenterResponse,
    m.SwipeDeckResponse,
    m.ArticleSummary,
    m.ArticleListResponse,
    m.PortfolioCurrentResponse,
    m.PortfolioPerformanceResponse,
    m.CorrelationsResponse,
    m.OpsStatusResponse,
    m.OpsTriggerRequest,
    m.OpsTriggerResponse,
]

REQUEST_MODEL_NAMES: set[str] = {
    "MonteCarloRequest",
    "OpsTriggerRequest",
    "ParlayLegInput",
}

NAMED_TS_ALIASES: list[tuple[str, str]] = [
    ("LeagueId", '"nfl" | "nba" | "mlb" | "nhl"'),
    ("SportFilter", '"all" | "nfl" | "nba" | "mlb" | "nhl"'),
    ("GameStatus", '"scheduled" | "in_progress" | "final" | "postponed"'),
    ("MarketType", '"moneyline" | "spread" | "total" | "player_prop"'),
    ("BetSide", '"over" | "under" | "home" | "away"'),
    ("DistributionType", '"normal" | "lognormal" | "poisson"'),
    ("PortfolioTier", '"core_single" | "correlated_parlay" | "asymmetric_longshot"'),
    ("ModelMode", '"adj" | "raw"'),
    (
        "ConvictionTier",
        '"ELITE_ALPHA" | "HIGH_CONVICTION" | "VALUE_EDGE" | "LONGSHOT_SPRINKLE"',
    ),
    ("WeatherSeverity", '"ideal" | "low" | "moderate" | "high" | "severe" | "dome"'),
    (
        "GameScriptRegime",
        '"baseline" | "away_blowout" | "neutral" | "home_blowout" | "shootout"',
    ),
    ("RosterStatus", '"ACTIVE_VERIFIED" | "QUESTIONABLE" | "OUT"'),
    ("SportsbookId", '"fanduel" | "draftkings" | "hardrock" | "betmgm"'),
    ("DataMode", '"static" | "api"'),
    (
        "AnomalyType",
        '"Z_SCORE_OUTLIER" | "REGRESSION_DIVERGENCE" | "MATCHUP_CHASM" | "STREAK_OR_SPLIT_SHOCK"',
    ),
    (
        "ChartType",
        '"scatter_quadrant" | "rolling_trend" | "distribution_ridge"'
        ' | "correlation_heatmap" | "split_bar"',
    ),
    (
        "SwipeCardCategory",
        '"MISPRICED_PROP" | "CORRELATION_EDGE" | "REGRESSION_ALERT"'
        ' | "HISTORICAL_ANOMALY" | "SLATE_SHOCK"',
    ),
    ("ContentStatus", '"published" | "rejected_ungrounded" | "draft"'),
    ("PipelineMode", '"auto" | "live" | "replay"'),
]


def _rewrite_refs(node: Any, from_prefix: str, to_prefix: str) -> Any:
    """Recursively rewrite JSON Schema `$ref` prefixes."""
    if isinstance(node, dict):
        rewritten: dict[str, Any] = {}
        for key, value in node.items():
            if key == "$ref" and isinstance(value, str) and value.startswith(from_prefix):
                rewritten[key] = to_prefix + value[len(from_prefix) :]
            else:
                rewritten[key] = _rewrite_refs(value, from_prefix, to_prefix)
        return rewritten
    if isinstance(node, list):
        return [_rewrite_refs(item, from_prefix, to_prefix) for item in node]
    return node


def _yaml_scalar(value: Any) -> str:
    """Format a Python scalar into valid deterministic YAML."""
    if value is None:
        return "null"
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, (int, float)):
        return str(value)
    text = str(value)
    needs_quotes = (
        text == ""
        or text.strip() != text
        or text.lower() in {"true", "false", "null", "yes", "no", "on", "off", "~"}
        or any(ch in text for ch in ":#{}[]&*!|>'\"%@`\n\r\t,?")
        or text[0] in "-?:"
        or text[0].isdigit()
    )
    if needs_quotes:
        return json.dumps(text, ensure_ascii=False)
    return text


def _dump_yaml(data: Any, indent: int = 0) -> str:
    """Deterministic zero-dependency YAML serializer for OpenAPI documents."""
    pad = " " * indent
    if isinstance(data, dict):
        if not data:
            return "{}"
        lines: list[str] = []
        for key, value in data.items():
            key_str = _yaml_scalar(str(key))
            if isinstance(value, (dict, list)) and value:
                lines.append(f"{pad}{key_str}:")
                lines.append(_dump_yaml(value, indent + 2))
            elif isinstance(value, dict):
                lines.append(f"{pad}{key_str}: {{}}")
            elif isinstance(value, list):
                lines.append(f"{pad}{key_str}: []")
            else:
                lines.append(f"{pad}{key_str}: {_yaml_scalar(value)}")
        return "\n".join(lines)
    if isinstance(data, list):
        if not data:
            return "[]"
        lines = []
        for item in data:
            if isinstance(item, dict) and item:
                first_key, first_val = next(iter(item.items()))
                rest = {k: v for k, v in item.items() if k != first_key}
                fk_str = _yaml_scalar(str(first_key))
                if isinstance(first_val, (dict, list)) and first_val:
                    lines.append(f"{pad}- {fk_str}:")
                    lines.append(_dump_yaml(first_val, indent + 4))
                elif isinstance(first_val, dict):
                    lines.append(f"{pad}- {fk_str}: {{}}")
                elif isinstance(first_val, list):
                    lines.append(f"{pad}- {fk_str}: []")
                else:
                    lines.append(f"{pad}- {fk_str}: {_yaml_scalar(first_val)}")
                if rest:
                    lines.append(_dump_yaml(rest, indent + 2))
            elif isinstance(item, list) and item:
                lines.append(f"{pad}-")
                lines.append(_dump_yaml(item, indent + 2))
            elif isinstance(item, dict):
                lines.append(f"{pad}- {{}}")
            elif isinstance(item, list):
                lines.append(f"{pad}- []")
            else:
                lines.append(f"{pad}- {_yaml_scalar(item)}")
        return "\n".join(lines)
    return f"{pad}{_yaml_scalar(data)}"


def build_openapi_spec() -> dict[str, Any]:
    """Construct the locked OpenAPI 3.1.0 specification from Pydantic v2 models."""
    _, top_schema = models_json_schema(
        [(model, "validation") for model in EXPORTED_MODELS],
        ref_template="#/components/schemas/{model}",
    )
    raw_defs: dict[str, Any] = top_schema.get("$defs", {})
    schemas: dict[str, Any] = {
        name: _rewrite_refs(defn, "#/$defs/", "#/components/schemas/")
        for name, defn in sorted(raw_defs.items())
    }

    sport_param: dict[str, Any] = {
        "name": "sport",
        "in": "query",
        "required": False,
        "description": "Filter by league or aggregate across all four leagues.",
        "schema": {
            "type": "string",
            "enum": ["all", "nfl", "nba", "mlb", "nhl"],
            "default": "all",
        },
    }

    def json_response(schema_name: str, description: str) -> dict[str, Any]:
        return {
            "description": description,
            "content": {
                "application/json": {
                    "schema": {"$ref": f"#/components/schemas/{schema_name}"},
                }
            },
        }

    return {
        "openapi": "3.1.0",
        "info": {
            "title": "TugDaddyBets — Multi-Sport Intelligence & Quant Platform API",
            "version": "2.0.0",
            "description": (
                "Locked REST & Static Snapshot API contract powering TugDaddyBets across "
                "NFL, NBA, MLB, and NHL: Command Center telemetry, Swipe Deck micro-content, "
                "Scrollytelling stories, 70/30 High-Floor 3-tier portfolios, Gaussian Copula "
                "Monte Carlo & Exact 2^M Atomic Convolution, and autonomous pipeline operations."
            ),
        },
        "servers": [
            {"url": "http://127.0.0.1:8000", "description": "Local FastAPI Gateway"},
        ],
        "paths": {
            "/healthz": {
                "get": {
                    "operationId": "healthCheck",
                    "summary": "Readiness probe",
                    "tags": ["Ops"],
                    "responses": {
                        "200": {
                            "description": "Service is healthy.",
                            "content": {
                                "application/json": {
                                    "schema": {
                                        "type": "object",
                                        "properties": {
                                            "status": {"type": "string"},
                                            "db_ready": {"type": "boolean"},
                                        },
                                        "required": ["status", "db_ready"],
                                    }
                                }
                            },
                        }
                    },
                }
            },
            "/api/v1/command-center": {
                "get": {
                    "operationId": "getCommandCenter",
                    "summary": "Get Command Center Bento Grid telemetry payload",
                    "tags": ["Command Center"],
                    "parameters": [sport_param],
                    "responses": {
                        "200": json_response(
                            "CommandCenterResponse",
                            "Aggregated Command Center payload for active sport filter.",
                        )
                    },
                }
            },
            "/api/v1/swipe-deck": {
                "get": {
                    "operationId": "getSwipeDeck",
                    "summary": "Get published Swipe Deck micro-content cards",
                    "tags": ["Editorial"],
                    "parameters": [
                        sport_param,
                        {
                            "name": "category",
                            "in": "query",
                            "required": False,
                            "description": "Optional card category filter.",
                            "schema": {
                                "type": "string",
                                "enum": [
                                    "MISPRICED_PROP",
                                    "CORRELATION_EDGE",
                                    "REGRESSION_ALERT",
                                    "HISTORICAL_ANOMALY",
                                    "SLATE_SHOCK",
                                ],
                            },
                        },
                        {
                            "name": "limit",
                            "in": "query",
                            "required": False,
                            "schema": {
                                "type": "integer",
                                "minimum": 1,
                                "maximum": 100,
                                "default": 30,
                            },
                        },
                    ],
                    "responses": {
                        "200": json_response(
                            "SwipeDeckResponse",
                            "Published, fact-grounded Swipe Deck cards.",
                        )
                    },
                }
            },
            "/api/v1/articles": {
                "get": {
                    "operationId": "listArticles",
                    "summary": "List published Scrollytelling editorial stories",
                    "tags": ["Editorial"],
                    "parameters": [
                        sport_param,
                        {
                            "name": "limit",
                            "in": "query",
                            "required": False,
                            "schema": {
                                "type": "integer",
                                "minimum": 1,
                                "maximum": 50,
                                "default": 20,
                            },
                        },
                    ],
                    "responses": {
                        "200": json_response(
                            "ArticleListResponse",
                            "Magazine index of published Scrollytelling stories.",
                        )
                    },
                }
            },
            "/api/v1/articles/{slug}": {
                "get": {
                    "operationId": "getArticleBySlug",
                    "summary": "Retrieve a single published Scrollytelling article",
                    "tags": ["Editorial"],
                    "parameters": [
                        {
                            "name": "slug",
                            "in": "path",
                            "required": True,
                            "schema": {"type": "string"},
                        }
                    ],
                    "responses": {
                        "200": json_response(
                            "ScrollytellingArticle",
                            "Complete multi-chapter Scrollytelling article with chart directives.",
                        ),
                        "404": {"description": "Published article not found."},
                    },
                }
            },
            "/api/v1/portfolio/current": {
                "get": {
                    "operationId": "getCurrentPortfolio",
                    "summary": "Get active 3-tier weekly slate portfolios",
                    "tags": ["Portfolio"],
                    "parameters": [sport_param],
                    "responses": {
                        "200": json_response(
                            "PortfolioCurrentResponse",
                            "Active portfolios with exposure guardrails and KPIs.",
                        )
                    },
                }
            },
            "/api/v1/portfolio/performance": {
                "get": {
                    "operationId": "getPortfolioPerformance",
                    "summary": "Get historical ROI, CLV, equity curve, and Brier calibration",
                    "tags": ["Portfolio"],
                    "parameters": [sport_param],
                    "responses": {
                        "200": json_response(
                            "PortfolioPerformanceResponse",
                            "Historical graded performance telemetry.",
                        )
                    },
                }
            },
            "/api/v1/quant/correlations": {
                "get": {
                    "operationId": "getGameCorrelations",
                    "summary": "Get shrunk PSD empirical correlation matrix and candidate legs",
                    "tags": ["Quant Lab"],
                    "parameters": [
                        sport_param,
                        {
                            "name": "game_id",
                            "in": "query",
                            "required": False,
                            "description": "Optional specific game_id; defaults to featured game.",
                            "schema": {"type": "string"},
                        },
                    ],
                    "responses": {
                        "200": json_response(
                            "CorrelationsResponse",
                            "PSD correlation matrix, game selector list, and selectable legs.",
                        ),
                        "404": {"description": "No matching game found."},
                    },
                }
            },
            "/api/v1/quant/simulate": {
                "post": {
                    "operationId": "simulateParlay",
                    "summary": "Run 25,000-draw Gaussian Copula Monte Carlo parlay simulation",
                    "tags": ["Quant Lab"],
                    "requestBody": {
                        "required": True,
                        "content": {
                            "application/json": {
                                "schema": {"$ref": "#/components/schemas/MonteCarloRequest"}
                            }
                        },
                    },
                    "responses": {
                        "200": json_response(
                            "MonteCarloResult",
                            "Correlated vs. independent probabilities, EV%, and Kelly sizing.",
                        ),
                        "422": {"description": "Invalid simulation request payload."},
                    },
                }
            },
            "/api/v1/ops/status": {
                "get": {
                    "operationId": "getOpsStatus",
                    "summary": "Get autonomous pipeline health, league freshness, and run logs",
                    "tags": ["Ops"],
                    "responses": {
                        "200": json_response(
                            "OpsStatusResponse",
                            "Pipeline telemetry and warehouse freshness summary.",
                        )
                    },
                }
            },
            "/api/v1/ops/trigger": {
                "post": {
                    "operationId": "triggerPipelineRun",
                    "summary": "Trigger an idempotent pipeline cycle (X-Ops-Key guarded)",
                    "tags": ["Ops"],
                    "parameters": [
                        {
                            "name": "X-Ops-Key",
                            "in": "header",
                            "required": False,
                            "description": "Required when OPS_API_KEY is configured on the server.",
                            "schema": {"type": "string"},
                        }
                    ],
                    "requestBody": {
                        "required": True,
                        "content": {
                            "application/json": {
                                "schema": {"$ref": "#/components/schemas/OpsTriggerRequest"}
                            }
                        },
                    },
                    "responses": {
                        "200": json_response(
                            "OpsTriggerResponse",
                            "Completed or accepted pipeline execution log.",
                        ),
                        "401": {"description": "Missing or invalid X-Ops-Key header."},
                    },
                }
            },
        },
        "components": {"schemas": schemas},
    }


def _schema_to_ts(schema: dict[str, Any]) -> str:
    """Convert a JSON Schema node into a strict TypeScript type expression (zero `any`)."""
    if "$ref" in schema:
        ref = str(schema["$ref"])
        return ref.rsplit("/", 1)[-1]

    if "const" in schema:
        return json.dumps(schema["const"])

    if "enum" in schema:
        return " | ".join(json.dumps(v) for v in schema["enum"])

    if "anyOf" in schema:
        members: list[str] = []
        for sub in schema["anyOf"]:
            ts_sub = _schema_to_ts(sub)
            if ts_sub not in members:
                members.append(ts_sub)
        return " | ".join(members)

    if "oneOf" in schema:
        members = []
        for sub in schema["oneOf"]:
            ts_sub = _schema_to_ts(sub)
            if ts_sub not in members:
                members.append(ts_sub)
        return " | ".join(members)

    schema_type = schema.get("type")
    if schema_type == "string":
        return "string"
    if schema_type in {"integer", "number"}:
        return "number"
    if schema_type == "boolean":
        return "boolean"
    if schema_type == "null":
        return "null"
    if schema_type == "array":
        items = schema.get("items", {})
        item_ts = _schema_to_ts(items) if isinstance(items, dict) else "unknown"
        if " | " in item_ts:
            return f"({item_ts})[]"
        return f"{item_ts}[]"
    if schema_type == "object":
        addl = schema.get("additionalProperties")
        if isinstance(addl, dict):
            val_ts = _schema_to_ts(addl)
            return f"Record<string, {val_ts}>"
        if addl is True:
            return "Record<string, unknown>"
        props = schema.get("properties")
        if isinstance(props, dict) and props:
            req = set(schema.get("required", []))
            parts = []
            for prop_name, prop_schema in props.items():
                opt = "" if prop_name in req else "?"
                parts.append(f"{prop_name}{opt}: {_schema_to_ts(prop_schema)}")
            return "{ " + "; ".join(parts) + " }"
        return "Record<string, unknown>"

    return "unknown"


def build_typescript_types() -> str:
    """Generate `contracts/ts/types.ts` directly from Pydantic v2 schemas."""
    _, top_schema = models_json_schema(
        [(model, "validation") for model in EXPORTED_MODELS],
        ref_template="#/$defs/{model}",
    )
    defs: dict[str, Any] = top_schema.get("$defs", {})

    lines: list[str] = [
        "/*",
        " * AUTO-GENERATED FILE — DO NOT EDIT MANUALLY.",
        " * Source of truth: contracts/models.py",
        " * Regenerate with: python3 contracts/generate_contracts.py",
        " */",
        "",
        "// =============================================================================",
        "// Primitive Literal Unions",
        "// =============================================================================",
        "",
    ]

    for alias_name, alias_expr in NAMED_TS_ALIASES:
        lines.append(f"export type {alias_name} = {alias_expr};")

    lines.extend(
        [
            "",
            "// =============================================================================",
            "// Contract Interfaces",
            "// =============================================================================",
            "",
        ]
    )

    for model_name in sorted(defs.keys()):
        model_schema = defs[model_name]
        description = model_schema.get("description")
        if description:
            first_line = str(description).strip().splitlines()[0]
            lines.append(f"/** {first_line} */")
        lines.append(f"export interface {model_name} {{")
        props: dict[str, Any] = model_schema.get("properties", {})
        required_set = set(model_schema.get("required", []))
        is_request = model_name in REQUEST_MODEL_NAMES
        for prop_name, prop_schema in props.items():
            ts_type = _schema_to_ts(prop_schema)
            # On request payloads, defaulted properties remain optional for callers;
            # on serialized responses/domain contracts, all fields are emitted by FastAPI.
            opt_marker = "?" if (is_request and prop_name not in required_set) else ""
            lines.append(f"  {prop_name}{opt_marker}: {ts_type};")
        lines.append("}")
        lines.append("")

    return "\n".join(lines)


def build_individual_json_schemas() -> dict[str, str]:
    """Build pretty-printed JSON Schema Draft 2020-12 files for each exported contract."""
    outputs: dict[str, str] = {}
    for model in EXPORTED_MODELS:
        schema = model.model_json_schema()
        schema["$schema"] = "https://json-schema.org/draft/2020-12/schema"
        outputs[f"{model.__name__}.json"] = json.dumps(schema, indent=2, sort_keys=True) + "\n"
    manifest = {
        "schema_version": "1.0.0",
        "source": "contracts/models.py",
        "models": [model.__name__ for model in EXPORTED_MODELS],
    }
    outputs["manifest.json"] = json.dumps(manifest, indent=2, sort_keys=True) + "\n"
    return outputs


def generate_all(check_only: bool = False) -> int:
    """Write or verify all generated contract files. Returns 0 on success, 1 on drift."""
    desired_files: dict[Path, str] = {}
    for filename, content in build_individual_json_schemas().items():
        desired_files[SCHEMAS_DIR / filename] = content

    openapi_yaml = (
        "# AUTO-GENERATED FILE — DO NOT EDIT MANUALLY.\n"
        "# Source of truth: contracts/models.py\n"
        "# Regenerate with: python3 contracts/generate_contracts.py\n"
        + _dump_yaml(build_openapi_spec())
        + "\n"
    )
    desired_files[OPENAPI_PATH] = openapi_yaml
    desired_files[TS_PATH] = build_typescript_types()

    if check_only:
        drift: list[str] = []
        for path, expected in sorted(desired_files.items()):
            if not path.exists():
                drift.append(f"MISSING: {path.relative_to(REPO_ROOT)}")
            elif path.read_text(encoding="utf-8") != expected:
                drift.append(f"OUT OF SYNC: {path.relative_to(REPO_ROOT)}")
        if drift:
            for item in drift:
                print(item, file=sys.stderr)
            return 1
        print(f"OK: {len(desired_files)} contract artifacts match contracts/models.py.")
        return 0

    SCHEMAS_DIR.mkdir(parents=True, exist_ok=True)
    TS_DIR.mkdir(parents=True, exist_ok=True)
    for path, content in sorted(desired_files.items()):
        path.write_text(content, encoding="utf-8")
    print(f"Generated {len(desired_files)} contract artifacts cleanly.")
    return 0


def main() -> int:
    """CLI entrypoint."""
    parser = argparse.ArgumentParser(description="Generate or verify locked contract artifacts.")
    parser.add_argument(
        "--check",
        action="store_true",
        help="Verify generated schemas, OpenAPI, and TS types are up to date without writing.",
    )
    args = parser.parse_args()
    return generate_all(check_only=bool(args.check))


if __name__ == "__main__":
    raise SystemExit(main())
