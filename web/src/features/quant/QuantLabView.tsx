"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import {
  Check,
  Copy,
  Cpu,
  FlaskConical,
  Grid3X3,
  Layers,
  Minus,
  Orbit,
  Plus,
  RefreshCw,
  Server,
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
  ModelModeToggle,
  TeamMonogramBadge,
  TelemetryPanel,
  WeatherGaugeBadge,
  cn,
  formatAmericanOdds,
  formatPct,
  formatStakeDollars,
  getTeamPalette,
  useSportTheme,
} from "@/design-system";
import {
  CorrelationConstellation,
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
import {
  BANKROLL_PRESETS,
  MAX_BANKROLL,
  MIN_BANKROLL,
  bankrollToLogSlider,
  logSliderToBankroll,
  useBankrollConfig,
  useTelemetryRefreshToken,
} from "@/features/shared/telemetryBus";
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
  const { bankroll, setBankroll } = useBankrollConfig();

  const [corrData, setCorrData] = useState<CorrelationsResponse | null>(null);
  const [selectedGameId, setSelectedGameId] = useState<string | null>(null);
  const [slipLegs, setSlipLegs] = useState<SlipLeg[]>([]);
  const [handoffBanner, setHandoffBanner] = useState<QuantHandoffPayload | null>(null);
  const [pendingHandoff, setPendingHandoff] = useState<QuantHandoffPayload | null>(null);

  const [modelMode, setModelMode] = useState<ModelMode>("adj");
  const [applyWeibull, setApplyWeibull] = useState(true);
  const [applyShrinkage, setApplyShrinkage] = useState(true);
  const [kellyFraction, setKellyFraction] = useState(0.25);

  const [simResult, setSimResult] = useState<MonteCarloResult | null>(null);
  const [simulating, setSimulating] = useState(false);
  const [simError, setSimError] = useState<string | null>(null);
  const [vizMode, setVizMode] = useState<"constellation" | "matrix">("constellation");
  const [copiedSlip, setCopiedSlip] = useState(false);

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

  const activeLeague: LeagueId =
    corrData?.selected_game.league_id ??
    handoffBanner?.league_id ??
    (sport === "all" ? "nfl" : sport);

  const primarySlipTeam = getTeamPalette(
    slipLegs[0]?.team_abbr ?? corrData?.selected_game.home_team_abbr,
    activeLeague
  );
  const secondarySlipTeam = getTeamPalette(
    slipLegs[1]?.team_abbr ?? corrData?.selected_game.away_team_abbr,
    activeLeague
  );

  const handleCopySlip = () => {
    const lines = [
      `TugDaddyIntel Quant Lab · ${corrData ? `${corrData.selected_game.away_team_abbr} @ ${corrData.selected_game.home_team_abbr}` : meta.shortLabel}`,
      ...slipLegs.map(
        (leg) =>
          `• ${leg.entity_name} (${leg.team_abbr}) — ${leg.side.toUpperCase()} ${leg.line} ${leg.stat_label} (${formatAmericanOdds(leg.american_odds)})`
      ),
      simResult
        ? `Copula Prob: ${(simResult.correlated_joint_prob * 100).toFixed(1)}% (Lift ${formatPct(simResult.correlation_lift_pct, 1, true)}) | EV: ${formatPct(simResult.ev_pct, 1, true)} | Fair: ${formatAmericanOdds(simResult.fair_american_odds)}`
        : "",
    ].filter(Boolean);
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      void navigator.clipboard.writeText(lines.join("\n")).catch(() => {});
    }
    setCopiedSlip(true);
    window.setTimeout(() => setCopiedSlip(false), 1800);
  };

  return (
    <div className="space-y-6" data-testid="quant-lab-view">
      {/* Direction B Magazine Header + Matchup Selector */}
      <section className="flex flex-col justify-between gap-4 border-b border-[var(--border-hairline)] pb-5 lg:flex-row lg:items-end">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span
              className="rounded-[3px] px-2 py-0.5 font-display text-xs font-extrabold tracking-wider"
              style={{
                backgroundColor: "var(--accent-primary)",
                color: "var(--accent-ink)",
              }}
            >
              {meta.shortLabel} QUANT LAB
            </span>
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
          <h1 className="mt-2 font-display text-3xl font-extrabold leading-none tracking-tight text-[var(--text-primary)] sm:text-5xl">
            Correlation Constellation &amp; Copula Lab
          </h1>
        </div>

        {/* Game Selector & Outdoor-Only Weather Gauge */}
        {corrData && (
          <div className="flex flex-wrap items-end gap-2.5">
            <label className="flex flex-col gap-1">
              <span className="font-mono text-[10px] font-bold uppercase tracking-widest text-[var(--text-muted)]">
                ACTIVE MATCHUP
              </span>
              <select
                value={corrData.selected_game.game_id}
                onChange={(e) => handleSelectGame(e.target.value)}
                data-testid="quant-game-selector"
                className="telemetry-focus h-9 max-w-[290px] rounded-[5px] border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-3 font-mono text-xs text-[var(--text-primary)]"
              >
                {corrData.available_games.map((g) => (
                  <option key={g.game_id} value={g.game_id}>
                    [{g.league_id.toUpperCase()}] {g.away_team_abbr} @ {g.home_team_abbr} ·{" "}
                    {g.week_or_slate}
                  </option>
                ))}
              </select>
            </label>

            {/* Strictly hides indoor/dome weather badges (NBA, NHL, domed NFL) */}
            <WeatherGaugeBadge
              leagueId={corrData.selected_game.league_id}
              telemetry={corrData.selected_game.weather_telemetry}
              venue={corrData.selected_game.venue}
              homeTeamAbbr={corrData.selected_game.home_team_abbr}
              riskScore={corrData.selected_game.weather_telemetry?.risk_score ?? 8}
            />
          </div>
        )}
      </section>

      {/* Active Handoff Banner */}
      {handoffBanner && (
        <div
          data-testid="quant-handoff-banner"
          className="flex flex-wrap items-center justify-between gap-3 rounded-[5px] border border-[var(--accent-border)] bg-[var(--accent-soft)] px-4 py-3"
        >
          <div className="flex items-start gap-2.5">
            <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent-primary)]" />
            <div>
              <div className="font-mono text-xs font-bold text-[var(--text-primary)]">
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

      {/* Primary Lab Grid: Constellation / Heatmap Toggle (7) + Direction B Notched Parlay Slip (5) */}
      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-12">
        {/* Left 7 Cols: Default Radial Correlation Constellation + Seamless Heatmap Toggle */}
        <div className="space-y-3 lg:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="font-mono text-[11px] font-bold uppercase tracking-widest text-[var(--text-secondary)]">
              {corrData
                ? `${corrData.selected_game.away_team_abbr} @ ${corrData.selected_game.home_team_abbr} · ${corrData.correlation_matrix.entities.length} Prop Nodes`
                : "Matchup Covariance"}
            </div>

            <div
              role="tablist"
              aria-label="Correlation visualization mode"
              className="inline-flex rounded-[5px] border border-[var(--border-strong)] bg-[var(--bg-inset)] p-0.5 font-mono text-[11px] font-bold"
            >
              <button
                type="button"
                role="tab"
                aria-selected={vizMode === "constellation"}
                data-testid="quant-viz-constellation"
                onClick={() => setVizMode("constellation")}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-[4px] px-3 py-1 uppercase tracking-wider transition-colors",
                  vizMode === "constellation"
                    ? "bg-[var(--accent-primary)] text-[var(--accent-ink)]"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                )}
              >
                <Orbit className="h-3.5 w-3.5" />
                <span>Constellation</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={vizMode === "matrix"}
                data-testid="quant-viz-matrix"
                onClick={() => setVizMode("matrix")}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-[4px] px-3 py-1 uppercase tracking-wider transition-colors",
                  vizMode === "matrix"
                    ? "bg-[var(--accent-primary)] text-[var(--accent-ink)]"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                )}
              >
                <Grid3X3 className="h-3.5 w-3.5" />
                <span>Matrix</span>
              </button>
            </div>
          </div>

          {corrData ? (
            vizMode === "constellation" ? (
              <CorrelationConstellation
                matrix={corrData.correlation_matrix}
                selectedEntityKeys={selectedEntityKeys}
                onToggleEntity={handleToggleEntity}
                maxSelection={6}
                title={`${corrData.selected_game.away_team_abbr} @ ${corrData.selected_game.home_team_abbr} Constellation`}
              />
            ) : (
              <CorrelationHeatmap
                matrix={corrData.correlation_matrix}
                selectedEntityKeys={selectedEntityKeys}
                onToggleEntity={handleToggleEntity}
                maxSelection={6}
                title={`${corrData.selected_game.away_team_abbr} @ ${corrData.selected_game.home_team_abbr} · PSD Correlation Matrix`}
              />
            )
          ) : (
            <TelemetrySkeleton heightClass="min-h-[420px]" lines={5} />
          )}
        </div>

        {/* Right 5 Cols: Direction B Sculptural Notched Parlay Slip */}
        <section
          data-testid="quant-parlay-slip"
          className="ticket-slip lg:col-span-5"
        >
          {/* Duotone Multi-Team Top Filament */}
          <div
            aria-hidden="true"
            className="h-[3px] w-full"
            style={{
              background: `linear-gradient(90deg, ${primarySlipTeam.primary} 0%, ${secondarySlipTeam.primary} 100%)`,
            }}
          />

          {/* Team-Stamped Ticket Stub Header */}
          <div
            className="px-4 py-3"
            style={{
              backgroundColor: primarySlipTeam.stubBg,
              color: primarySlipTeam.textOnStub,
            }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="flex items-center gap-1.5 font-mono text-[10px] font-bold uppercase tracking-widest opacity-85">
                  <Layers className="h-3 w-3" />
                  <span>CORRELATED PARLAY SLIP</span>
                </div>
                <h2 className="mt-0.5 font-display text-2xl font-extrabold leading-none">
                  {slipLegs.length} / 6 Active Legs
                </h2>
              </div>

              <div className="flex items-center gap-1.5">
                {slipLegs.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setSlipLegs([])}
                    className="inline-flex items-center gap-1 rounded-[4px] border border-white/25 bg-black/25 px-2 py-1 font-mono text-[10px] font-bold uppercase text-white hover:bg-black/40"
                  >
                    <Trash2 className="h-3 w-3" />
                    Clear
                  </button>
                )}
                <button
                  type="button"
                  disabled={slipLegs.length === 0 || simulating}
                  onClick={() => void runSimulation()}
                  data-testid="quant-run-sim-btn"
                  className="inline-flex items-center gap-1 rounded-[4px] bg-[#0C0C10] px-2.5 py-1 font-display text-xs font-extrabold uppercase tracking-wider text-[#F4F1EA] hover:opacity-90 disabled:opacity-50"
                >
                  <RefreshCw className={cn("h-3 w-3", simulating && "animate-spin")} />
                  <span>Simulate</span>
                </button>
              </div>
            </div>
          </div>

          {/* 2px Secondary Team Pinstripe */}
          <div
            aria-hidden="true"
            className="h-[2px] w-full"
            style={{ backgroundColor: primarySlipTeam.secondary }}
          />

          {/* Warm Alabaster Lower Slip Body */}
          <div className="space-y-3.5 p-4">
            {/* Jet-Black Calibration Controls Inset */}
            <div className="ticket-viewport space-y-3 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-mono text-[10px] font-bold uppercase tracking-widest text-zinc-400">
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
                <div className="flex flex-wrap items-center gap-3 font-mono text-[11px] text-zinc-300">
                  <label className="inline-flex cursor-pointer items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={applyWeibull}
                      onChange={(e) => setApplyWeibull(e.target.checked)}
                      className="accent-emerald-500"
                    />
                    <span>Weibull Survival</span>
                  </label>
                  <label className="inline-flex cursor-pointer items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={applyShrinkage}
                      onChange={(e) => setApplyShrinkage(e.target.checked)}
                      className="accent-emerald-500"
                    />
                    <span>Empirical Bayes τ</span>
                  </label>
                </div>
              )}

              <div className="space-y-2.5 border-t border-white/10 pt-2.5">
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[10px]">
                    <span className="font-bold text-zinc-400">BANKROLL</span>
                    <label className="inline-flex items-center rounded-[3px] border border-white/15 bg-[#101218] px-1.5 py-0.5">
                      <span className="mr-0.5 text-zinc-500">$</span>
                      <input
                        type="number"
                        min={MIN_BANKROLL}
                        max={MAX_BANKROLL}
                        step={10}
                        value={bankroll}
                        onChange={(e) => {
                          const val = Number(e.target.value);
                          if (Number.isFinite(val)) setBankroll(val);
                        }}
                        aria-label="Bankroll size in dollars"
                        data-testid="quant-bankroll-input"
                        className="w-16 bg-transparent font-mono text-[11px] font-bold tabular-nums text-white outline-none"
                      />
                    </label>
                  </div>
                  <div className="flex flex-wrap items-center gap-1">
                    {BANKROLL_PRESETS.map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => setBankroll(preset)}
                        data-testid={`quant-bankroll-preset-${preset}`}
                        className={cn(
                          "rounded-[3px] px-1.5 py-0.5 font-mono text-[10px] font-bold tabular-nums transition-colors",
                          bankroll === preset
                            ? "bg-[var(--accent-primary)] text-[var(--accent-ink)]"
                            : "bg-white/10 text-zinc-300 hover:text-white"
                        )}
                      >
                        {preset >= 1000 ? `$${preset / 1000}k` : `$${preset}`}
                      </button>
                    ))}
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    step={1}
                    value={bankrollToLogSlider(bankroll)}
                    onChange={(e) => setBankroll(logSliderToBankroll(Number(e.target.value)))}
                    aria-label="Bankroll size slider"
                    data-testid="quant-bankroll-slider"
                    className="w-full accent-[var(--accent-primary)]"
                  />
                </div>

                <label className="flex flex-col gap-1">
                  <div className="flex items-center justify-between font-mono text-[10px]">
                    <span className="text-zinc-400">KELLY FRACTION</span>
                    <span className="font-bold tabular-nums text-[var(--accent-primary)]">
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

            {/* Explicit Slip Legs List with 3px Team Left Spines + Monograms + Line Nudgers */}
            <div className="space-y-2">
              {slipLegs.length === 0 ? (
                <div className="rounded-[4px] border border-dashed border-[var(--ticket-border)] bg-[var(--ticket-paper-inset)] p-6 text-center">
                  <FlaskConical className="mx-auto mb-2 h-5 w-5 text-[var(--ticket-ink-muted)]" />
                  <p className="font-display text-base font-bold text-[var(--ticket-ink)]">
                    Parlay Slip Empty
                  </p>
                  <p className="mt-1 text-xs text-[var(--ticket-ink-soft)]">
                    Select nodes on the Constellation or pick a leg below.
                  </p>
                </div>
              ) : (
                slipLegs.map((leg, idx) => {
                  const legTeam = getTeamPalette(leg.team_abbr, activeLeague);
                  return (
                    <div
                      key={`${leg.slipKey}-${idx}`}
                      data-testid={`slip-leg-${idx}`}
                      className="rounded-[4px] border border-[var(--ticket-border)] bg-[var(--ticket-paper-card)] p-2.5"
                      style={{
                        borderLeftWidth: "3px",
                        borderLeftColor: legTeam.primary,
                      }}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2">
                          <TeamMonogramBadge
                            playerName={leg.entity_name}
                            teamAbbr={leg.team_abbr}
                            leagueId={activeLeague}
                            size="xs"
                          />
                          <div className="min-w-0">
                            <div className="truncate font-sans text-xs font-bold text-[var(--ticket-ink)]">
                              {leg.entity_name}
                            </div>
                            <div className="font-mono text-[10px] text-[var(--ticket-ink-muted)]">
                              {leg.stat_label} · Proj {leg.projected_mean.toFixed(1)} ±{" "}
                              {leg.projected_std.toFixed(1)}
                            </div>
                          </div>
                        </div>

                        <button
                          type="button"
                          onClick={() => handleRemoveLeg(idx)}
                          aria-label={`Remove ${leg.entity_name}`}
                          className="rounded p-1 text-[var(--ticket-ink-muted)] hover:bg-black/10 hover:text-rose-700"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>

                      <div className="mt-2 flex flex-wrap items-center gap-1.5 font-mono text-[11px] tabular-nums">
                        <button
                          type="button"
                          onClick={() => handleToggleLegSide(idx)}
                          data-testid={`leg-side-toggle-${idx}`}
                          className={cn(
                            "h-7 rounded-[4px] border px-2 font-bold uppercase tracking-wider transition-colors",
                            leg.side === "over"
                              ? "border-emerald-700 bg-emerald-700/12 text-emerald-900"
                              : "border-rose-700 bg-rose-700/12 text-rose-900"
                          )}
                        >
                          {leg.side}
                        </button>

                        {/* Inline -0.5 / +0.5 Line Nudger + Direct Number Input */}
                        <div className="inline-flex h-7 items-center rounded-[4px] border border-[var(--ticket-border)] bg-[var(--ticket-paper-inset)]">
                          <button
                            type="button"
                            onClick={() =>
                              handleUpdateLegField(
                                idx,
                                "line",
                                Number(Math.max(0.5, leg.line - 0.5).toFixed(1))
                              )
                            }
                            aria-label={`Decrease ${leg.entity_name} line by 0.5`}
                            className="px-1.5 text-[var(--ticket-ink)] hover:bg-black/10"
                          >
                            <Minus className="h-3 w-3" />
                          </button>
                          <input
                            type="number"
                            step={0.5}
                            value={leg.line}
                            onChange={(e) =>
                              handleUpdateLegField(idx, "line", Number(e.target.value))
                            }
                            aria-label={`${leg.entity_name} line`}
                            className="w-12 bg-transparent text-center font-bold text-[var(--ticket-ink)] outline-none"
                          />
                          <button
                            type="button"
                            onClick={() =>
                              handleUpdateLegField(
                                idx,
                                "line",
                                Number((leg.line + 0.5).toFixed(1))
                              )
                            }
                            aria-label={`Increase ${leg.entity_name} line by 0.5`}
                            className="px-1.5 text-[var(--ticket-ink)] hover:bg-black/10"
                          >
                            <Plus className="h-3 w-3" />
                          </button>
                        </div>

                        <label className="inline-flex h-7 items-center gap-1 rounded-[4px] border border-[var(--ticket-border)] bg-[var(--ticket-paper-inset)] px-2">
                          <span className="text-[9px] font-bold text-[var(--ticket-ink-muted)]">
                            ODDS
                          </span>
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
                            className="w-14 bg-transparent text-right font-bold text-[var(--ticket-ink)] outline-none"
                          />
                        </label>
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {/* Quick Add Leg Dropdown */}
            {slipLegs.length < 6 && unselectedEntities.length > 0 && (
              <div className="flex items-center gap-2 pt-1">
                <Plus className="h-3.5 w-3.5 shrink-0 text-[var(--ticket-ink)]" />
                <select
                  value=""
                  onChange={(e) => {
                    const chosen = unselectedEntities.find(
                      (ent) => ent.entity_key === e.target.value
                    );
                    if (chosen) handleToggleEntity(chosen);
                  }}
                  aria-label="Add correlated leg to parlay slip"
                  className="telemetry-focus h-8 w-full rounded-[4px] border border-[var(--ticket-border)] bg-[var(--ticket-paper-card)] px-2.5 font-mono text-xs text-[var(--ticket-ink)]"
                >
                  <option value="">Add player prop from matchup…</option>
                  {unselectedEntities.map((ent) => (
                    <option key={ent.entity_key} value={ent.entity_key}>
                      {ent.entity_name} ({ent.team_abbr}) — {ent.stat_label}{" "}
                      {ent.default_line} ({formatAmericanOdds(ent.default_odds_american)})
                    </option>
                  ))}
                </select>
              </div>
            )}

            {/* Sculptural Ticket Perforation & Copy Stub */}
            <div className="relative py-1">
              <div
                className="ticket-perforation"
                style={{ borderTopColor: primarySlipTeam.secondary }}
              >
                <span className="ticket-notch-l" />
                <span className="ticket-notch-r" />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-xs tabular-nums">
              {simResult ? (
                <div className="flex items-center gap-3">
                  <div>
                    <span className="block text-[9px] font-bold text-[var(--ticket-ink-muted)]">
                      COPULA FAIR
                    </span>
                    <strong className="text-[var(--ticket-ink)]">
                      {formatAmericanOdds(simResult.fair_american_odds)}
                    </strong>
                  </div>
                  <div>
                    <span className="block text-[9px] font-bold text-[var(--ticket-ink-muted)]">
                      EV EDGE
                    </span>
                    <strong
                      className={
                        simResult.ev_pct >= 0 ? "text-emerald-800" : "text-rose-700"
                      }
                    >
                      {formatPct(simResult.ev_pct, 1, true)}
                    </strong>
                  </div>
                  <div>
                    <span className="block text-[9px] font-bold text-[var(--ticket-ink-muted)]">
                      STAKE
                    </span>
                    <strong
                      data-testid="quant-slip-stake"
                      className="text-[var(--ticket-ink)]"
                    >
                      {formatStakeDollars(simResult.recommended_stake_dollars, bankroll)}
                    </strong>
                  </div>
                </div>
              ) : (
                <span className="text-[11px] text-[var(--ticket-ink-muted)]">
                  Ready for 25k Gaussian Copula draw
                </span>
              )}

              <button
                type="button"
                disabled={slipLegs.length === 0}
                onClick={handleCopySlip}
                className="inline-flex items-center gap-1 rounded-[4px] border border-[var(--ticket-border)] bg-[var(--ticket-paper-inset)] px-2.5 py-1.5 text-[11px] font-bold uppercase text-[var(--ticket-ink)] hover:bg-[#DDD6C7] disabled:opacity-45"
              >
                {copiedSlip ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-emerald-700" />
                    <span>Copied</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" />
                    <span>Copy Slip</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </section>
      </div>

      {/* Simulation Error Notice */}
      {simError && (
        <div
          role="alert"
          className="rounded-[5px] border border-rose-500/35 bg-rose-500/10 px-4 py-3 font-mono text-xs text-rose-300"
        >
          {simError}
        </div>
      )}

      {/* Live Dual-Wave Monte Carlo Distribution & Radial EV/Lift Gauge */}
      <MonteCarloDistribution
        result={simResult}
        loading={simulating}
        engineLabel={engineLabel}
        bankroll={bankroll}
        showLegBreakdown
      />

      {/* 4-State Macro Game-Script Regime Stress Cards */}
      {simResult && simResult.regime_scenarios.length > 0 && (
        <section
          aria-label="Game-Script Regime Sensitivity"
          data-testid="regime-stress-cards"
          className="space-y-3"
        >
          <h2 className="font-display text-2xl font-extrabold text-[var(--text-primary)]">
            Game-Script Regime Sensitivity
          </h2>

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
                      <span className="font-mono text-[10px] font-bold uppercase tracking-wider text-[var(--text-primary)]">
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
