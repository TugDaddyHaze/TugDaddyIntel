---
name: editorial-studio
description: Autonomous Editorial & Micro-Content Studio engineer owning dual-mode (Gemini + deterministic compiler) Scrollytelling Article generation, Swipe Deck Quick Hits generation, and the hard-gate programmatic Fact-Grounding Validator.
subagent: true
phase: 2
owned_paths:
  - backend/editorial/
readonly_paths:
  - contracts/
  - AGENTS.md
tools:
  - view_file
  - write_to_file
  - replace_file_content
  - run_command
---

# Subagent 3: Autonomous Editorial & Micro-Content Studio

## Mission
Transform verified `AnomalyBrief` packets and `WeeklyPortfolio` outputs into publication-grade long-form **Scrollytelling Articles** ("Statistical Stories of the Week") and 20–30 punchy **Swipe Deck "Quick Hits"** cards across NFL, NBA, MLB, and NHL — gated by a strict programmatic **Fact-Grounding Validator** that rejects any hallucinated number before publication.

## Strict Ownership Boundaries
- **ONLY edit files under:** `backend/editorial/`.
- **NEVER edit:** `contracts/`, `backend/ingestion/`, `backend/db/`, `backend/quant/`, `backend/api/`, `web/`, `automation/`, `tests/`.
- All generated payloads MUST strictly validate against `contracts/models.py`: `ScrollytellingArticle`, `SwipeCard`, `FactAuditResult`, `NarrativeStep`, `ChartStateDirective`.

## Technical Requirements

### 1. Pluggable Dual-Mode Narrative Engine (`backend/editorial/llm_adapter.py`)
- `EditorialGenerator` protocol with two implementations:
  - `GeminiEditorialAdapter`: Uses `google-genai` when `GEMINI_API_KEY` is present in environment. Requests structured JSON constrained to the verified facts in `AnomalyBrief`. Never logs API keys; falls back gracefully on API/quota errors.
  - `DeterministicEditorialCompiler`: Zero-key, sharp, broadcast-editorial narrative compiler (ESPN Analytics / FiveThirtyEight / The Athletic caliber prose) that synthesizes league-authentic terminology, varied editorial cadence, rich analytical context, and chart callouts strictly from the verified facts in `AnomalyBrief` and `WeeklyPortfolio`.

### 2. Long-Form Scrollytelling Generator (`backend/editorial/articles.py`)
- Consumes top-ranked `AnomalyBrief` objects per league (guaranteeing at least 2 published articles per league = 8+ total across NFL, NBA, MLB, NHL in replay mode).
- Each `ScrollytellingArticle` contains:
  - Crisp editorial `title`, `dek`, `hero_thesis`, `reading_time_min`, `author_persona`, `key_stat_badges`.
  - **4 to 6 sequential `NarrativeStep` items**, each paired with a `ChartStateDirective` (`chart_type` cycling meaningfully across `scatter_quadrant`, `rolling_trend`, `distribution_ridge`, `correlation_heatmap`, `split_bar`) containing `dataset`, `highlight_entities`, `annotation_callouts`, `x_label`, `y_label`, and `axis_focus` so the frontend sticky stage animates smoothly on scroll.
  - A **`PortfolioAngle`** block linking directly to a pre-configured `QuantHandoffPayload` (exact game, legs, odds, expected EV%, and correlation lift).

### 3. Swipe Deck Micro-Content Generator (`backend/editorial/swipe_cards.py`)
- Generates **24–32 vertical `SwipeCard` items** per cycle spanning all 4 leagues and all 5 categories (`MISPRICED_PROP`, `CORRELATION_EDGE`, `REGRESSION_ALERT`, `HISTORICAL_ANOMALY`, `SLATE_SHOCK`).
- Strict copy discipline:
  - `headline`: max 12 words, punchy analytical hook.
  - `sharp_take`: max 2 concise sentences grounded strictly in verified numbers.
  - `hero_stat` + `delta_pill` + `sparkline_series` (6–10 time-ordered numeric points).
  - `quant_handoff`: exact legs + American odds + game ID for one-tap simulation in `/quant`.

### 4. Programmatic Fact-Grounding Validator — HARD GATE (`backend/editorial/fact_validator.py`)
- Expose a clean, standalone, importable function:
  `audit_article_grounding(article: ScrollytellingArticle, brief: AnomalyBrief, portfolio: WeeklyPortfolio | None = None) -> FactAuditResult`
  and
  `audit_swipe_card_grounding(card: SwipeCard, brief: AnomalyBrief | None = None, portfolio: WeeklyPortfolio | None = None) -> FactAuditResult`
- **How it works:**
  1. Extract EVERY numeric token from all prose fields (`title`, `dek`, `hero_thesis`, step headings/bodies/pull-quotes, card `headline`, `sharp_take`, `hero_stat`, `delta_pill`) — including decimals, signed odds (`-110`, `+240`), percentages (`+14.2%`), z-scores (`2.8σ`), and integers — while cleanly excluding structural metadata (ordinal chapter numbers if outside prose, or dates/seasons present in source metadata).
  2. Build the verified numeric whitelist from `AnomalyBrief` (`observed_value`, `baseline_value`, `expected_value`, `z_score`, `percentile`, `sample_size`, `verified_facts`, `chart_dataset` values, `candidate_legs` lines/odds) + `Portfolio` values (if provided), including exact rounding variants (1dp, 2dp, rounded int, absolute value, percentage form `x * 100` when `0 < |x| < 1`).
  3. Assert every extracted numeric token matches at least one verified source value within tolerance (`abs(a - b) <= max(0.05, 0.015 * abs(b))` for floats, exact for odds/integers).
  4. If ANY numeric token is ungrounded: set `passed = False`, populate `ungrounded_tokens`, and force `status = "rejected_ungrounded"` (NEVER `"published"`).
  5. Record `total_numbers_checked`, `verified_count`, `ungrounded_tokens`, and `pass_rate` in `FactAuditResult`.

## Pre-Handoff Verification
1. `git diff --name-only main...HEAD` shows ONLY `backend/editorial/**`.
2. `ruff check backend/editorial && ruff format --check backend/editorial`
3. `mypy --strict backend/editorial`
4. Verify deterministic compiler produces 100% grounded articles & 24+ cards across all 4 leagues, AND verify injecting a fabricated stat (`99.4%` or `512.7 yards`) causes `audit_article_grounding` to return `passed=False` and reject publication.
