"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import {
  Cpu,
  FlaskConical,
  Layers,
  Plus,
  RefreshCw,
  Server,
  Sliders,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import type {
  CorrelationEntity,
  CorrelationMatrix,
  CorrelationsResponse,
  LeagueId,
  ModelMode,
  MonteCarloRequest,
  MonteCarloResult,
  ParlayLegInput,
  QuantHandoffLeg,
  QuantHandoffPayload,
  SportFilter,
} from "@contracts/types";
import {
  Badge,
  Button,
  ModelModeToggle,
  TelemetryPanel,
  WeatherGaugeBadge,
  cn,
  formatAmericanOdds,
  formatCurrency,
  formatPct,
  useSportTheme,
} from "@/design-system";
import {
  CorrelationHeatmap,
  MonteCarloDistribution,
} from "@/components/charts";
import {
  getActiveDataMode,
  getCorrelations,
  simulateParlay,
  subscribeDataMode,
} from "@/features/shared/api";
import { clearHandoff, decodeHandoff } from "@/features/shared/quantHandoff";
import { useTelemetryRefreshToken } from "@/features/shared/telemetryBus";
import {
  TelemetryErrorState,
  TelemetrySkeleton,
} from "@/features/shared/TelemetryStates";

interface SlipLeg extends ParlayLegInput {
  slipKey: string;
  entityKey?: string;
  side: "over" | "under";
}

function entityToSlipLeg(entity: CorrelationEntity): SlipLeg {
  return {
    slipKey: entity.entity_key,
    entityKey: entity.entity_key,
    entity_id: entity.entity_id,
    entity_name: entity.entity_name,
    team_abbr: entity.team_abbr,
    stat_key: entity.stat_key,
    stat_label: entity.stat_label,
    side: "over",
    line: entity.default_line,
    american_odds: entity.default_odds_american,
    opp_american_odds: entity.opp_odds_american,
    projected_mean: entity.projected_mean,
    projected_std: entity.projected_std,
    distribution_type: entity.distribution_type,
    weibull_hazard_pct: entity.weibull_hazard_pct,
    shrinkage_tau_pct: entity.shrinkage_tau_pct,
  };
}

function handoffLegToSlipLeg(leg: QuantHandoffLeg, idx: number): SlipLeg {
  return {
    slipKey: `${leg.entity_id}:${leg.stat_key}:${idx}`,
    entity_id: leg.entity_id,
    entity_name: leg.entity_name,
    team_abbr: leg.team_abbr,
    stat_key: leg.stat_key,
    stat_label: leg.stat_label,
    side: leg.side,
    line: leg.line,
    american_odds: leg.american_odds,
    opp_american_odds: leg.opp_american_odds,
    projected_mean: leg.projected_mean,
    projected_std: leg.projected_std,
    distribution_type: leg.distribution_type,
    weibull_hazard_pct: leg.weibull_hazard_pct,
    shrinkage_tau_pct: leg.shrinkage_tau_pct,
  };
}

function findEntityIndex(
  leg: SlipLeg,
  matrix: CorrelationMatrix | null
): number {
  if (!matrix) return -1;
  if (leg.entityKey) {
    const exactKey = matrix.entities.findIndex(
      (e) => e.entity_key === leg.entityKey
    );
    if (exactKey >= 0) return exactKey;
  }
  const byIdAndStat = matrix.entities.findIndex(
    (e) => e.entity_id === leg.entity_id && e.stat_key === leg.stat_key
  );
  if (byIdAndStat >= 0) return byIdAndStat;
  return matrix.entities.findIndex((e) => e.entity_id === leg.entity_id);
}

/** Build the k x k correlation submatrix for the active slip legs from the live PSD game matrix. */
function buildSlipCorrelationMatrix(
  legs: readonly SlipLeg[],
  matrix: CorrelationMatrix | null
): number[][] {
  const k = legs.length;
  const indices = legs.map((leg) => findEntityIndex(leg, matrix));
  const out: number[][] = Array.from({ length: k }, (_, i) =>
    Array.from({ length: k }, (_, j) => (i === j ? 1.0 : 0.0))
  );

  for (let i = 0; i < k; i++) {
    for (let j = i + 1; j < k; j++) {
      const idxI = indices[i]!;
      const idxJ = indices[j]!;
      let corr = 0.0;
      if (matrix && idxI >= 0 && idxJ >= 0 && idxI !== idxJ) {
        corr = matrix.matrix[idxI]?.[idxJ] ?? 0.0;
      } else {
        const legA = legs[i]!;
        const legB = legs[j]!;
        if (legA.entity_id === legB.entity_id) {
          corr = 0.42;
        } else if (legA.team_abbr === legB.team_abbr) {
          corr = 0.24;
        } else {
          corr = 0.06;
        }
      }
      out[i]![j] = corr;
      out[j]![i] = corr;
    }
  }
  return out;
}

export function QuantLabView() {
  const searchParams = useSearchParams();
  const { sport, setSport, meta } = useSportTheme();
  const refreshToken = useTelemetryRefreshToken();

  const [corrData, setCorrData] = useState<CorrelationsResponse | null>(null);
  const [selectedGameId, setSelectedGameId] = useState<string | null>(null);
  const [slipLegs, setSlipLegs] = useState<SlipLeg[]>([]);
  const [handoffBanner, setHandoffBanner] = useState<QuantHandoffPayload | null>(null);
  const [pendingHandoff, setPendingHandoff] = useState<QuantHandoffPayload | null>(null);

  const [modelMode, setModelMode] = useState<ModelMode>("adj");
  const [applyWeibull, setApplyWeibull] = useState(true);
  const [applyShrinkage, setApplyShrinkage] = useState(true);
  const [bankroll, setBankroll] = useState(10000);
  const [kellyFraction, setKellyFraction] = useState(0.25);

  const [simResult, setSimResult] = useState<MonteCarloResult | null>(null);
  const [simulating, setSimulating] = useState(false);
  const [simError, setSimError] = useState<string | null>(null);

  const [loadingCorr, setLoadingCorr] = useState(true);
  const [corrError, setCorrError] = useState<string | null>(null);

  const handoffConsumedRef = useRef(false);
  const activeHandoffRef = useRef<QuantHandoffPayload | null>(null);
  const loadReqIdRef = useRef(0);

  // Consume incoming Quant Handoff payload or deep-link ?sport=...&game=...
  useEffect(() => {
    if (handoffConsumedRef.current) return;
    handoffConsumedRef.current = true;

    const handoff = decodeHandoff(searchParams);
    if (handoff) {
      activeHandoffRef.current = handoff;
      setPendingHandoff(handoff);
      setHandoffBanner(handoff);
      setSelectedGameId(handoff.game_id);
      if (handoff.suggested_kelly_fraction > 0) {
        setKellyFraction(Math.min(1, Math.max(0.05, handoff.suggested_kelly_fraction)));
      }
      setSlipLegs(handoff.legs.slice(0, 6).map(handoffLegToSlipLeg));
      if (sport !== handoff.league_id) {
        setSport(handoff.league_id);
      }
      clearHandoff();
      return;
    }

    const qsSport = searchParams.get("sport");
    const qsGame = searchParams.get("game");
    if (
      qsSport === "nfl" ||
      qsSport === "nba" ||
      qsSport === "mlb" ||
      qsSport === "nhl"
    ) {
      if (sport !== qsSport) setSport(qsSport);
    }
    if (qsGame) {
      setSelectedGameId(qsGame);
    }
  }, [searchParams, setSport, sport]);

  const effectiveQuerySport: SportFilter = pendingHandoff?.league_id ?? sport;

  const loadCorrelations = useCallback(
    async (
      targetSport: SportFilter,
      targetGameId: string | null,
      preserveHandoffSlip = false
    ) => {
      const reqId = ++loadReqIdRef.current;
      setLoadingCorr(true);
      setCorrError(null);
      try {
        const payload = await getCorrelations(targetSport, targetGameId);
        if (reqId !== loadReqIdRef.current) {
          return;
        }
        setCorrData(payload);
        setSelectedGameId(payload.selected_game.game_id);

        const hasActiveHandoff =
          preserveHandoffSlip || activeHandoffRef.current !== null;

        // If preserving an active handoff slip, bind entityKey metadata without clobbering legs
        setSlipLegs((prev) => {
          if (hasActiveHandoff) {
            const sourceLegs =
              prev.length > 0
                ? prev
                : (activeHandoffRef.current?.legs
                    .slice(0, 6)
                    .map(handoffLegToSlipLeg) ?? []);
            if (sourceLegs.length > 0) {
              return sourceLegs.map((leg) => {
                const matched = payload.correlation_matrix.entities.find(
                  (e) =>
                    (e.entity_id === leg.entity_id &&
                      e.stat_key === leg.stat_key) ||
                    e.entity_id === leg.entity_id
                );
                return matched ? { ...leg, entityKey: matched.entity_key } : leg;
              });
            }
          }

          // When switching games or initial load, seed top 2 highest-correlation entities
          const entities = payload.correlation_matrix.entities;
          if (entities.length === 0) return [];
          const topPair = [...payload.correlation_matrix.pairs].sort(
            (a, b) => Math.abs(b.correlation) - Math.abs(a.correlation)
          )[0];
          if (topPair) {
            const entA = entities.find((e) => e.entity_key === topPair.entity_a_key);
            const entB = entities.find((e) => e.entity_key === topPair.entity_b_key);
            if (entA && entB) {
              return [entityToSlipLeg(entA), entityToSlipLeg(entB)];
            }
          }
          return entities.slice(0, Math.min(2, entities.length)).map(entityToSlipLeg);
        });

        if (activeHandoffRef.current) {
          activeHandoffRef.current = null;
          setPendingHandoff(null);
        }
      } catch (err) {
        if (reqId !== loadReqIdRef.current) {
          return;
        }
        setCorrError(
          err instanceof Error
            ? err.message
            : "Unable to load correlation matrix for this matchup."
        );
      } finally {
        if (reqId === loadReqIdRef.current) {
          setLoadingCorr(false);
        }
      }
    },
    []
  );

  // Reload correlations when active sport changes or handoff arrives
  const prevSportRef = useRef<SportFilter>(effectiveQuerySport);
  useEffect(() => {
    const sportChanged = prevSportRef.current !== effectiveQuerySport;
    prevSportRef.current = effectiveQuerySport;

    // Skip premature default fetch on initial mount when URL carries a handoff payload
    if (
      !pendingHandoff &&
      !activeHandoffRef.current &&
      searchParams.get("handoff") === "1"
    ) {
      return;
    }

    const activeHandoff = activeHandoffRef.current ?? pendingHandoff;
    const targetSport = activeHandoff?.league_id ?? effectiveQuerySport;
    const gameToLoad = activeHandoff
      ? activeHandoff.game_id
      : sportChanged
        ? null
        : selectedGameId;
    void loadCorrelations(targetSport, gameToLoad, Boolean(activeHandoff));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [effectiveQuerySport, pendingHandoff, refreshToken]);

  const handleSelectGame = (nextGameId: string) => {
    activeHandoffRef.current = null;
    setPendingHandoff(null);
    setHandoffBanner(null);
    setSelectedGameId(nextGameId);
    void loadCorrelations(sport, nextGameId, false);
  };

  const selectedEntityKeys = useMemo(() => {
    if (!corrData) return [];
    const keys: string[] = [];
    for (const leg of slipLegs) {
      const idx = findEntityIndex(leg, corrData.correlation_matrix);
      const ent = idx >= 0 ? corrData.correlation_matrix.entities[idx] : undefined;
      if (ent) keys.push(ent.entity_key);
    }
    return keys;
  }, [corrData, slipLegs]);

  const handleToggleEntity = useCallback((entity: CorrelationEntity) => {
    setSlipLegs((prev) => {
      const existsIdx = prev.findIndex(
        (leg) =>
          leg.entityKey === entity.entity_key ||
          (leg.entity_id === entity.entity_id && leg.stat_key === entity.stat_key)
      );
      if (existsIdx >= 0) {
        return prev.filter((_, idx) => idx !== existsIdx);
      }
      if (prev.length >= 6) return prev;
      return [...prev, entityToSlipLeg(entity)];
    });
  }, []);

  const handleToggleLegSide = (index: number) => {
    setSlipLegs((prev) =>
      prev.map((leg, idx) => {
        if (idx !== index) return leg;
        const nextSide = leg.side === "over" ? "under" : "over";
        const nextOdds = leg.opp_american_odds ?? leg.american_odds;
        const nextOpp = leg.american_odds;
        return {
          ...leg,
          side: nextSide,
          american_odds: nextOdds,
          opp_american_odds: nextOpp,
        };
      })
    );
  };

  const handleUpdateLegField = (
    index: number,
    field: "line" | "american_odds",
    rawValue: number
  ) => {
    if (!Number.isFinite(rawValue)) return;
    setSlipLegs((prev) =>
      prev.map((leg, idx) => (idx === index ? { ...leg, [field]: rawValue } : leg))
    );
  };

  const handleRemoveLeg = (index: number) => {
    setSlipLegs((prev) => prev.filter((_, idx) => idx !== index));
  };

  const runSimulation = useCallback(async () => {
    if (slipLegs.length === 0) {
      setSimResult(null);
      return;
    }

    const activeLeague: LeagueId =
      handoffBanner?.league_id ??
      corrData?.selected_game.league_id ??
      (sport === "all" ? "nfl" : sport);
    const activeGameId =
      corrData?.selected_game.game_id ?? handoffBanner?.game_id ?? "custom-game";

    const subMatrix = buildSlipCorrelationMatrix(
      slipLegs,
      corrData?.correlation_matrix ?? null
    );

    const request: MonteCarloRequest = {
      league_id: activeLeague,
      game_id: activeGameId,
      legs: slipLegs.map((leg) => ({
        entity_id: leg.entity_id,
        entity_name: leg.entity_name,
        team_abbr: leg.team_abbr,
        stat_key: leg.stat_key,
        stat_label: leg.stat_label,
        side: leg.side,
        line: leg.line,
        american_odds: leg.american_odds,
        opp_american_odds: leg.opp_american_odds ?? null,
        projected_mean: leg.projected_mean,
        projected_std: leg.projected_std,
        distribution_type: leg.distribution_type ?? "normal",
        weibull_hazard_pct: leg.weibull_hazard_pct ?? 3.0,
        shrinkage_tau_pct: leg.shrinkage_tau_pct ?? 22.0,
      })),
      num_simulations: 25000,
      bankroll,
      kelly_fraction: kellyFraction,
      model_mode: modelMode,
      apply_weibull_survival: applyWeibull,
      apply_market_shrinkage: applyShrinkage,
      custom_correlation_matrix: subMatrix,
    };

    setSimulating(true);
    setSimError(null);
    try {
      const result = await simulateParlay(
        request,
        subMatrix,
        corrData?.selected_game.home_team_abbr ?? null
      );
      setSimResult(result);
    } catch (err) {
      setSimError(
        err instanceof Error ? err.message : "Monte Carlo simulation failed."
      );
    } finally {
      setSimulating(false);
    }
  }, [
    applyShrinkage,
    applyWeibull,
    bankroll,
    corrData,
    handoffBanner,
    kellyFraction,
    modelMode,
    slipLegs,
    sport,
  ]);

  // Auto-run 25,000-draw simulation whenever slip legs or calibration settings change
  useEffect(() => {
    if (slipLegs.length === 0) {
      setSimResult(null);
      return;
    }
    const timer = setTimeout(() => {
      void runSimulation();
    }, 120);
    return () => clearTimeout(timer);
  }, [runSimulation, slipLegs.length]);

  const [activeMode, setActiveMode] = useState(() => getActiveDataMode());

  useEffect(() => {
    setActiveMode(getActiveDataMode());
    return subscribeDataMode(() => setActiveMode(getActiveDataMode()));
  }, []);

  const engineLabel =
    activeMode === "api"
      ? "FastAPI Quant Engine"
      : "Browser Web Worker · 25k Copula";

  const unselectedEntities = useMemo(() => {
    if (!corrData) return [];
    const selectedSet = new Set(selectedEntityKeys);
    return corrData.correlation_matrix.entities.filter(
      (e) => !selectedSet.has(e.entity_key)
    );
  }, [corrData, selectedEntityKeys]);

  if (loadingCorr && !corrData && slipLegs.length === 0) {
    return (
      <div className="space-y-6">
        <TelemetrySkeleton lines={2} heightClass="min-h-[110px]" />
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <TelemetrySkeleton className="lg:col-span-7" heightClass="min-h-[460px]" lines={5} />
          <TelemetrySkeleton className="lg:col-span-5" heightClass="min-h-[460px]" lines={6} />
        </div>
      </div>
    );
  }

  if (corrError && !corrData && slipLegs.length === 0) {
    return (
      <TelemetryErrorState
        title="Quant Lab Correlations Unavailable"
        message={corrError}
        onRetry={() => void loadCorrelations(sport, selectedGameId)}
      />
    );
  }

  return (
    <div className="space-y-6" data-testid="quant-lab-view">
      {/* Header + Engine Mode Telemetry */}
      <section className="flex flex-col justify-between gap-4 border-b border-[var(--border-hairline)] pb-5 lg:flex-row lg:items-end">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="league" league={sport} size="sm">
              {meta.shortLabel} QUANT LAB
            </Badge>
            <Badge
              variant={activeMode === "api" ? "info" : "positive"}
              size="sm"
              data-testid="quant-engine-badge"
              icon={
                activeMode === "api" ? (
                  <Server className="h-3 w-3" />
                ) : (
                  <Cpu className="h-3 w-3" />
                )
              }
            >
              {engineLabel}
            </Badge>
            {simResult && (
              <span className="font-mono text-[11px] tabular-nums text-[var(--text-muted)]">
                {simResult.runtime_ms.toFixed(1)}ms · λmin{" "}
                {simResult.min_eigenvalue.toExponential(1)}
              </span>
            )}
          </div>
          <h1 className="mt-2 font-display text-3xl leading-tight text-[var(--text-primary)] sm:text-4xl">
            Correlated Parlay &amp; Gaussian Copula Lab
          </h1>
          <p className="mt-1.5 max-w-2xl text-sm text-[var(--text-secondary)]">
            Click any entity or pair in the Ledoit-Wolf PSD heatmap to construct a 1–6 leg
            correlated slip with Weibull injury survival, Power De-Vigging, and 4-State
            game-script stress testing.
          </p>
        </div>

        {/* Game Selector & Weather Gauge */}
        {corrData && (
          <div className="flex flex-wrap items-center gap-2.5">
            <label className="flex flex-col gap-1">
              <span className="font-mono text-[9px] uppercase tracking-widest text-[var(--text-muted)]">
                MATCHUP MATRIX
              </span>
              <select
                value={corrData.selected_game.game_id}
                onChange={(e) => handleSelectGame(e.target.value)}
                data-testid="quant-game-selector"
                className="telemetry-focus h-9 max-w-[280px] rounded-lg border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-3 font-mono text-xs text-[var(--text-primary)]"
              >
                {corrData.available_games.map((g) => (
                  <option key={g.game_id} value={g.game_id}>
                    [{g.league_id.toUpperCase()}] {g.away_team_abbr} @ {g.home_team_abbr} ·{" "}
                    {g.week_or_slate}
                  </option>
                ))}
              </select>
            </label>

            <div className="pt-4">
              <WeatherGaugeBadge
                telemetry={corrData.selected_game.weather_telemetry}
                riskScore={corrData.selected_game.weather_telemetry?.risk_score ?? 8}
              />
            </div>
          </div>
        )}
      </section>

      {/* Active Handoff Banner */}
      {handoffBanner && (
        <div
          data-testid="quant-handoff-banner"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--accent-border)] bg-[var(--accent-soft)] px-4 py-3"
        >
          <div className="flex items-start gap-2.5">
            <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent-primary)]" />
            <div>
              <div className="font-mono text-xs font-semibold text-[var(--text-primary)]">
                Handoff Loaded · {handoffBanner.matchup_label} ({handoffBanner.legs.length}{" "}
                {handoffBanner.legs.length === 1 ? "leg" : "legs"})
              </div>
              <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                {handoffBanner.rationale}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setHandoffBanner(null)}
            aria-label="Dismiss handoff banner"
            className="text-[var(--text-muted)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Primary Lab Grid: Correlation Heatmap (7) + Parlay Slip & Calibration Controls (5) */}
      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-12">
        {/* Left: Live Shrunk PSD Correlation Heatmap */}
        <div className="lg:col-span-7">
          {corrData ? (
            <CorrelationHeatmap
              matrix={corrData.correlation_matrix}
              selectedEntityKeys={selectedEntityKeys}
              onToggleEntity={handleToggleEntity}
              maxSelection={6}
              title={`${corrData.selected_game.away_team_abbr} @ ${corrData.selected_game.home_team_abbr} · PSD Correlation Matrix`}
            />
          ) : (
            <TelemetrySkeleton heightClass="min-h-[420px]" lines={5} />
          )}
        </div>

        {/* Right: Interactive Parlay Slip & Calibration Sliders */}
        <TelemetryPanel
          as="section"
          variant="obsidian"
          padding="md"
          accentTopBar
          data-testid="quant-parlay-slip"
          className="space-y-4 lg:col-span-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="telemetry-kicker flex items-center gap-1.5">
                <Layers className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
                CORRELATED PARLAY SLIP
              </div>
              <h2 className="mt-0.5 font-display text-2xl text-[var(--text-primary)]">
                {slipLegs.length} / 6 Active Legs
              </h2>
            </div>

            <div className="flex items-center gap-1.5">
              {slipLegs.length > 0 && (
                <Button
                  variant="ghost"
                  size="xs"
                  onClick={() => setSlipLegs([])}
                  leftIcon={<Trash2 className="h-3 w-3" />}
                >
                  Clear
                </Button>
              )}
              <Button
                variant="primary"
                size="xs"
                loading={simulating}
                disabled={slipLegs.length === 0}
                onClick={() => void runSimulation()}
                data-testid="quant-run-sim-btn"
                leftIcon={<RefreshCw className="h-3 w-3" />}
              >
                Simulate
              </Button>
            </div>
          </div>

          {/* Model Calibration Controls */}
          <div className="space-y-3 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-inset)] p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-mono text-[10px] font-semibold uppercase tracking-widest text-[var(--text-muted)]">
                MODEL CALIBRATION
              </span>
              <ModelModeToggle
                value={modelMode}
                onChange={setModelMode}
                size="sm"
                layoutId="quant-model-mode-pill"
              />
            </div>

            {modelMode === "adj" && (
              <div className="flex flex-wrap items-center gap-3 pt-1 font-mono text-[11px] text-[var(--text-secondary)]">
                <label className="inline-flex cursor-pointer items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={applyWeibull}
                    onChange={(e) => setApplyWeibull(e.target.checked)}
                    className="accent-[var(--accent-primary)]"
                  />
                  <span>Weibull Survival</span>
                </label>
                <label className="inline-flex cursor-pointer items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={applyShrinkage}
                    onChange={(e) => setApplyShrinkage(e.target.checked)}
                    className="accent-[var(--accent-primary)]"
                  />
                  <span>Empirical Bayes τ</span>
                </label>
              </div>
            )}

            {/* Bankroll & Kelly Sliders */}
            <div className="grid grid-cols-1 gap-3 border-t border-[var(--border-subtle)] pt-3 sm:grid-cols-2">
              <label className="flex flex-col gap-1">
                <div className="flex items-center justify-between font-mono text-[10px]">
                  <span className="text-[var(--text-muted)]">BANKROLL</span>
                  <span className="font-semibold tabular-nums text-[var(--text-primary)]">
                    {formatCurrency(bankroll, 0)}
                  </span>
                </div>
                <input
                  type="range"
                  min={1000}
                  max={100000}
                  step={500}
                  value={bankroll}
                  onChange={(e) => setBankroll(Number(e.target.value))}
                  aria-label="Bankroll size in dollars"
                  data-testid="quant-bankroll-slider"
                  className="w-full accent-[var(--accent-primary)]"
                />
              </label>

              <label className="flex flex-col gap-1">
                <div className="flex items-center justify-between font-mono text-[10px]">
                  <span className="text-[var(--text-muted)]">KELLY FRACTION</span>
                  <span className="font-semibold tabular-nums text-[var(--accent-primary)]">
                    {kellyFraction.toFixed(2)}x
                  </span>
                </div>
                <input
                  type="range"
                  min={0.05}
                  max={1.0}
                  step={0.05}
                  value={kellyFraction}
                  onChange={(e) => setKellyFraction(Number(e.target.value))}
                  aria-label="Fractional Kelly multiplier"
                  data-testid="quant-kelly-slider"
                  className="w-full accent-[var(--accent-primary)]"
                />
              </label>
            </div>
          </div>

          {/* Slip Legs List */}
          <div className="space-y-2">
            {slipLegs.length === 0 ? (
              <div className="rounded-xl border border-dashed border-[var(--border-strong)] bg-[var(--bg-inset)] p-6 text-center">
                <FlaskConical className="mx-auto mb-2 h-5 w-5 text-[var(--text-muted)]" />
                <p className="font-sans text-xs font-medium text-[var(--text-primary)]">
                  Parlay Slip Empty
                </p>
                <p className="mt-1 text-[11px] text-[var(--text-muted)]">
                  Click any cell on the Correlation Heatmap or add a leg below to run 25,000
                  Gaussian Copula draws.
                </p>
              </div>
            ) : (
              slipLegs.map((leg, idx) => (
                <div
                  key={`${leg.slipKey}-${idx}`}
                  data-testid={`slip-leg-${idx}`}
                  className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-inset)] p-3"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="truncate font-sans text-xs font-semibold text-[var(--text-primary)]">
                        {leg.entity_name}{" "}
                        <span className="font-mono text-[10px] font-normal text-[var(--text-muted)]">
                          ({leg.team_abbr})
                        </span>
                      </div>
                      <div className="font-mono text-[10px] text-[var(--text-secondary)]">
                        {leg.stat_label} · Proj {leg.projected_mean.toFixed(1)} ±{" "}
                        {leg.projected_std.toFixed(1)}
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => handleRemoveLeg(idx)}
                      aria-label={`Remove ${leg.entity_name}`}
                      className="rounded p-1 text-[var(--text-muted)] hover:bg-white/5 hover:text-rose-400"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  <div className="mt-2.5 flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => handleToggleLegSide(idx)}
                      data-testid={`leg-side-toggle-${idx}`}
                      className={cn(
                        "telemetry-focus h-7 rounded-md border px-2.5 font-mono text-[11px] font-semibold uppercase tracking-wider transition-colors",
                        leg.side === "over"
                          ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                          : "border-rose-500/40 bg-rose-500/15 text-rose-300"
                      )}
                    >
                      {leg.side}
                    </button>

                    <label className="inline-flex items-center gap-1 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2 py-1 font-mono text-[11px]">
                      <span className="text-[9px] text-[var(--text-muted)]">LINE</span>
                      <input
                        type="number"
                        step={0.5}
                        value={leg.line}
                        onChange={(e) =>
                          handleUpdateLegField(idx, "line", Number(e.target.value))
                        }
                        aria-label={`${leg.entity_name} line`}
                        className="w-16 bg-transparent text-right tabular-nums text-[var(--text-primary)] outline-none"
                      />
                    </label>

                    <label className="inline-flex items-center gap-1 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2 py-1 font-mono text-[11px]">
                      <span className="text-[9px] text-[var(--text-muted)]">ODDS</span>
                      <input
                        type="number"
                        step={5}
                        value={leg.american_odds}
                        onChange={(e) =>
                          handleUpdateLegField(
                            idx,
                            "american_odds",
                            Number(e.target.value)
                          )
                        }
                        aria-label={`${leg.entity_name} American odds`}
                        className="w-16 bg-transparent text-right tabular-nums text-[var(--text-primary)] outline-none"
                      />
                    </label>

                    <span className="ml-auto font-mono text-[10px] tabular-nums text-[var(--text-muted)]">
                      h={(leg.weibull_hazard_pct ?? 3).toFixed(1)}% · τ=
                      {(leg.shrinkage_tau_pct ?? 22).toFixed(0)}%
                    </span>
                  </div>
                </div>
              ))
            )}
          </div>

          {/* Quick Add Leg Dropdown */}
          {slipLegs.length < 6 && unselectedEntities.length > 0 && (
            <div className="flex items-center gap-2 border-t border-[var(--border-subtle)] pt-3">
              <Plus className="h-3.5 w-3.5 shrink-0 text-[var(--accent-primary)]" />
              <select
                value=""
                onChange={(e) => {
                  const chosen = unselectedEntities.find(
                    (ent) => ent.entity_key === e.target.value
                  );
                  if (chosen) handleToggleEntity(chosen);
                }}
                aria-label="Add correlated leg to parlay slip"
                className="telemetry-focus h-8 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-inset)] px-2.5 font-mono text-xs text-[var(--text-secondary)]"
              >
                <option value="">Add entity from matchup matrix…</option>
                {unselectedEntities.map((ent) => (
                  <option key={ent.entity_key} value={ent.entity_key}>
                    {ent.entity_name} ({ent.team_abbr}) — {ent.stat_label}{" "}
                    {ent.default_line} ({formatAmericanOdds(ent.default_odds_american)})
                  </option>
                ))}
              </select>
            </div>
          )}
        </TelemetryPanel>
      </div>

      {/* Simulation Error Notice */}
      {simError && (
        <div
          role="alert"
          className="rounded-xl border border-rose-500/35 bg-rose-500/10 px-4 py-3 font-mono text-xs text-rose-300"
        >
          {simError}
        </div>
      )}

      {/* Live Monte Carlo Distribution & EV Gauge */}
      <MonteCarloDistribution
        result={simResult}
        loading={simulating}
        engineLabel={engineLabel}
        showLegBreakdown
      />

      {/* 4-State Macro Game-Script Regime Stress Cards */}
      {simResult && simResult.regime_scenarios.length > 0 && (
        <section
          aria-label="4-State Macro Game-Script Regime Stress Tests"
          data-testid="regime-stress-cards"
          className="space-y-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="telemetry-kicker flex items-center gap-1.5">
                <Sliders className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
                4-STATE MACRO GAME-SCRIPT STRESS MATRIX
              </div>
              <h2 className="mt-0.5 font-display text-2xl text-[var(--text-primary)]">
                Common Random Number Regime Sensitivity
              </h2>
            </div>
            <span className="font-mono text-[11px] text-[var(--text-muted)]">
              22% Away Blowout · 34% Neutral · 24% Home Blowout · 20% Shootout
            </span>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-5">
            {simResult.regime_scenarios.map((scenario) => {
              const isBaseline = scenario.regime === "baseline";
              const isPositiveEv = scenario.ev_pct > 0;
              return (
                <TelemetryPanel
                  key={scenario.regime}
                  variant={isBaseline ? "elevated" : "obsidian"}
                  padding="sm"
                  accentTopBar={isBaseline}
                  className="flex flex-col justify-between gap-2.5"
                >
                  <div className="space-y-1">
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="font-mono text-[10px] font-semibold uppercase tracking-wider text-[var(--text-primary)]">
                        {scenario.label}
                      </span>
                      <Badge
                        variant={isBaseline ? "accent" : "default"}
                        size="xs"
                      >
                        {scenario.prior_weight_pct.toFixed(0)}%
                      </Badge>
                    </div>
                    <p className="text-[11px] leading-snug text-[var(--text-muted)]">
                      {scenario.rationale}
                    </p>
                  </div>

                  <div className="grid grid-cols-3 gap-1.5 border-t border-[var(--border-subtle)] pt-2.5 font-mono tabular-nums">
                    <div>
                      <div className="text-[9px] text-[var(--text-muted)]">HIT</div>
                      <div className="text-xs font-bold text-[var(--text-primary)]">
                        {formatPct(scenario.projected_prob * 100, 1)}
                      </div>
                    </div>
                    <div>
                      <div className="text-[9px] text-[var(--text-muted)]">EV</div>
                      <div
                        className={cn(
                          "text-xs font-bold",
                          isPositiveEv ? "text-emerald-400" : "text-rose-400"
                        )}
                      >
                        {formatPct(scenario.ev_pct, 1, true)}
                      </div>
                    </div>
                    <div>
                      <div className="text-[9px] text-[var(--text-muted)]">FAIR</div>
                      <div className="text-xs font-semibold text-[var(--text-secondary)]">
                        {formatAmericanOdds(scenario.fair_american_odds)}
                      </div>
                    </div>
                  </div>
                </TelemetryPanel>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}
