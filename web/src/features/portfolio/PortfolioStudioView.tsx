"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import {
  ChevronDown,
  ChevronUp,
  FlaskConical,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
} from "lucide-react";
import type {
  AtomicPortfolioDistribution,
  PortfolioCurrentResponse,
  PortfolioEntry,
  PortfolioPerformanceResponse,
  PortfolioTier,
  SettledPickRecord,
  WeeklyPortfolio,
} from "@contracts/types";
import {
  BRAND,
  Badge,
  Button,
  ConvictionBadge,
  MetricTicker,
  PORTFOLIO_TIER_META,
  SPORT_META,
  TelemetryPanel,
  WeatherGaugeBadge,
  cn,
  formatAmericanOdds,
  formatCurrency,
  formatPct,
  formatUnits,
  useSportTheme,
} from "@/design-system";
import { PortfolioPerformanceCharts } from "@/components/charts";
import {
  MAX_GAME_EXPOSURE_PCT,
  MAX_LONGSHOT_PCT,
  MAX_SINGLE_PLAY_PCT,
  MAX_SLATE_EXPOSURE_PCT,
  allocateSlateKelly,
  americanToDecimal,
  computePortfolioAtomicDistribution,
} from "@/features/quant/quantEngine";
import {
  getCurrentPortfolio,
  getPortfolioPerformance,
} from "@/features/shared/api";
import { buildQuantHandoffUrl } from "@/features/shared/quantHandoff";
import { useTelemetryRefreshToken } from "@/features/shared/telemetryBus";
import {
  TelemetryErrorState,
  TelemetrySkeleton,
} from "@/features/shared/TelemetryStates";

const TIER_ORDER: readonly PortfolioTier[] = [
  "core_single",
  "correlated_parlay",
  "asymmetric_longshot",
];

function getEntriesByTier(
  portfolios: readonly WeeklyPortfolio[],
  tier: PortfolioTier
): PortfolioEntry[] {
  return portfolios.flatMap((p) => {
    if (tier === "core_single") return p.core_singles;
    if (tier === "correlated_parlay") return p.correlated_parlays;
    return p.asymmetric_longshots;
  });
}

function getAllEntries(portfolios: readonly WeeklyPortfolio[]): PortfolioEntry[] {
  return portfolios.flatMap((p) => [
    ...p.core_singles,
    ...p.correlated_parlays,
    ...p.asymmetric_longshots,
  ]);
}

function formatSettledDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
  });
}

export function PortfolioStudioView() {
  const router = useRouter();
  const { sport, meta } = useSportTheme();
  const refreshToken = useTelemetryRefreshToken();

  const [currentData, setCurrentData] = useState<PortfolioCurrentResponse | null>(null);
  const [perfData, setPerfData] = useState<PortfolioPerformanceResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Interactive Bankroll & Fractional Kelly controls
  const [bankroll, setBankroll] = useState(10000);
  const [kellyFraction, setKellyFraction] = useState(0.25);
  const [userAdjustedKelly, setUserAdjustedKelly] = useState(false);

  const [activeTierFilter, setActiveTierFilter] = useState<PortfolioTier | "all">("all");
  const [expandedEntryIds, setExpandedEntryIds] = useState<Record<string, boolean>>({});
  const [ledgerFilter, setLedgerFilter] = useState<"all" | "won" | "lost" | "push">("all");

  const loadPortfolioData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [current, perf] = await Promise.all([
        getCurrentPortfolio(sport),
        getPortfolioPerformance(sport),
      ]);
      setCurrentData(current);
      setPerfData(perf);
      if (!userAdjustedKelly) {
        setBankroll(current.kpis.bankroll_reference || 10000);
        setKellyFraction(current.portfolios[0]?.kelly_fraction ?? 0.25);
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Unable to load Weekly Portfolio Studio telemetry."
      );
    } finally {
      setLoading(false);
    }
  }, [sport, userAdjustedKelly]);

  useEffect(() => {
    void loadPortfolioData();
  }, [loadPortfolioData, refreshToken]);

  const portfolios = useMemo(
    () => currentData?.portfolios ?? [],
    [currentData]
  );

  const allEntries = useMemo(() => getAllEntries(portfolios), [portfolios]);

  const defaultBankroll = currentData?.kpis.bankroll_reference ?? 10000;
  const defaultKelly = portfolios[0]?.kelly_fraction ?? 0.25;
  const isCustomKelly = Math.abs(kellyFraction - defaultKelly) > 1e-4;

  // Live Kelly recalculation strictly honoring 3% / 0.75% / 5% game / 18% slate caps
  const liveAllocation = useMemo(() => {
    if (allEntries.length === 0) return null;
    if (!isCustomKelly) {
      const stakesPct: Record<string, number> = {};
      const units: Record<string, number> = {};
      const capsApplied: Record<string, string[]> = {};
      const gameExposuresPct: Record<string, number> = {};

      for (const entry of allEntries) {
        stakesPct[entry.entry_id] = entry.recommended_stake_pct;
        units[entry.entry_id] = entry.recommended_units;
        capsApplied[entry.entry_id] = entry.guardrail_caps_applied;
        gameExposuresPct[entry.game_id] =
          (gameExposuresPct[entry.game_id] ?? 0) + entry.recommended_stake_pct;
      }

      const totalAllocatedPct = Math.min(
        MAX_SLATE_EXPOSURE_PCT,
        Object.values(stakesPct).reduce((acc, v) => acc + v, 0)
      );

      return {
        stakesPct,
        units,
        capsApplied,
        gameExposuresPct,
        totalAllocatedPct,
      };
    }

    const candidates = allEntries.map((entry) => {
      const hasOutLeg = entry.legs.some((leg) => leg.roster_status === "OUT");
      return {
        entryId: entry.entry_id,
        gameId: entry.game_id,
        tier: entry.tier,
        winProb: entry.correlated_prob,
        decimalOdds: americanToDecimal(entry.entry_american_odds),
        rosterStatus: hasOutLeg ? ("OUT" as const) : ("ACTIVE_VERIFIED" as const),
      };
    });

    return allocateSlateKelly(candidates, {
      kellyFraction,
      maxSinglePct: MAX_SINGLE_PLAY_PCT,
      maxLongshotPct: MAX_LONGSHOT_PCT,
      maxGamePct: MAX_GAME_EXPOSURE_PCT,
      maxSlatePct: MAX_SLATE_EXPOSURE_PCT,
    });
  }, [allEntries, isCustomKelly, kellyFraction]);

  // Live Atomic Portfolio Distribution (uses server/static snapshot by default, or recomputes locally on custom Kelly)
  const atomicDistribution = useMemo<AtomicPortfolioDistribution | null>(() => {
    if (allEntries.length === 0) return null;
    if (!isCustomKelly && portfolios.length === 1 && portfolios[0]?.atomic_distribution) {
      return portfolios[0].atomic_distribution;
    }
    return computePortfolioAtomicDistribution(allEntries, {
      unitOverrides: liveAllocation?.units,
      seed: 42,
    });
  }, [allEntries, isCustomKelly, liveAllocation, portfolios]);

  const gameExposureList = useMemo(() => {
    const labelMap = new Map<string, string>();
    for (const entry of allEntries) {
      if (!labelMap.has(entry.game_id)) {
        labelMap.set(entry.game_id, entry.matchup_label);
      }
    }
    const exposures = liveAllocation?.gameExposuresPct ?? {};
    return Object.entries(exposures)
      .map(([gameId, pct]) => ({
        gameId,
        label: labelMap.get(gameId) ?? gameId,
        pct,
      }))
      .sort((a, b) => b.pct - a.pct);
  }, [allEntries, liveAllocation]);

  const filteredLedger = useMemo<SettledPickRecord[]>(() => {
    const ledger = perfData?.settled_ledger ?? [];
    if (ledgerFilter === "all") return ledger;
    if (ledgerFilter === "push") {
      return ledger.filter(
        (r) => r.settlement_status === "push" || r.settlement_status === "void"
      );
    }
    return ledger.filter((r) => r.settlement_status === ledgerFilter);
  }, [ledgerFilter, perfData]);

  const toggleExpandEntry = (entryId: string) => {
    setExpandedEntryIds((prev) => ({ ...prev, [entryId]: !prev[entryId] }));
  };

  const handleSimulateEntry = (entry: PortfolioEntry) => {
    router.push(buildQuantHandoffUrl(entry.quant_handoff));
  };

  const handleResetControls = () => {
    setBankroll(defaultBankroll);
    setKellyFraction(defaultKelly);
    setUserAdjustedKelly(false);
  };

  if (loading && !currentData) {
    return (
      <div className="space-y-6">
        <TelemetrySkeleton lines={2} heightClass="min-h-[120px]" />
        <TelemetrySkeleton lines={3} heightClass="min-h-[140px]" />
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
          <TelemetrySkeleton lines={5} heightClass="min-h-[300px]" />
          <TelemetrySkeleton lines={5} heightClass="min-h-[300px]" />
        </div>
      </div>
    );
  }

  if (error && !currentData) {
    return (
      <TelemetryErrorState
        title="Portfolio Studio Feed Unavailable"
        message={error}
        onRetry={() => void loadPortfolioData()}
      />
    );
  }

  if (!currentData) return null;

  const kpis = currentData.kpis;
  const totalAllocatedPct =
    liveAllocation?.totalAllocatedPct ?? kpis.active_exposure_pct;
  const totalAllocatedDollars = bankroll * (totalAllocatedPct / 100);
  const slateFillPct = Math.min(100, (totalAllocatedPct / MAX_SLATE_EXPOSURE_PCT) * 100);

  const tierListToRender: readonly PortfolioTier[] =
    activeTierFilter === "all" ? TIER_ORDER : [activeTierFilter];

  return (
    <div className="space-y-7" data-testid="portfolio-studio-view">
      {/* Studio Masthead */}
      <section className="flex flex-col justify-between gap-4 border-b border-[var(--border-hairline)] pb-5 lg:flex-row lg:items-end">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="league" league={sport} size="sm">
              {meta.shortLabel} PORTFOLIO STUDIO
            </Badge>
            <Badge variant="positive" size="xs" icon={<ShieldCheck className="h-3 w-3" />}>
              {BRAND.guardrailSummary}
            </Badge>
            <Badge variant="default" size="xs">
              CAPS: 3% SINGLE · 5% GAME · 18% SLATE
            </Badge>
          </div>
          <h1 className="mt-2 font-display text-3xl leading-tight text-[var(--text-primary)] sm:text-4xl">
            Weekly 70/30 High-Floor Portfolio
          </h1>
          <p className="mt-1.5 max-w-2xl text-sm text-[var(--text-secondary)]">
            Three-tier correlated bankroll construction combining Core Alpha Singles,
            Max-1/Player Correlated Game-Script Parlays, and capped Asymmetric Longshots with
            Exact 2^M Atomic Payoff Convolution.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3 font-mono text-xs tabular-nums">
          <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3.5 py-2">
            <div className="text-[9px] uppercase text-[var(--text-muted)]">SLATE EXPOSURE</div>
            <div className="font-bold text-[var(--accent-primary)]">
              {totalAllocatedPct.toFixed(2)}% / {MAX_SLATE_EXPOSURE_PCT.toFixed(0)}%
            </div>
          </div>
          <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3.5 py-2">
            <div className="text-[9px] uppercase text-[var(--text-muted)]">STAKED CAPITAL</div>
            <div className="font-bold text-[var(--text-primary)]">
              {formatCurrency(totalAllocatedDollars, 0)}
            </div>
          </div>
        </div>
      </section>

      {/* Interactive Bankroll & Fractional Kelly Control Studio */}
      <TelemetryPanel
        as="section"
        variant="elevated"
        padding="md"
        accentTopBar
        data-testid="portfolio-kelly-controls"
        className="space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <SlidersHorizontal
              className="h-4 w-4 text-[var(--accent-primary)]"
              aria-hidden="true"
            />
            <h2 className="font-display text-xl text-[var(--text-primary)]">
              Live Bankroll &amp; Fractional Kelly Sizing
            </h2>
            {isCustomKelly && (
              <Badge variant="accent" size="xs">
                LIVE RECALCULATED
              </Badge>
            )}
          </div>
          {(userAdjustedKelly || bankroll !== defaultBankroll) && (
            <Button
              variant="ghost"
              size="xs"
              onClick={handleResetControls}
              leftIcon={<RotateCcw className="h-3 w-3" />}
            >
              Reset Defaults
            </Button>
          )}
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-12">
          {/* Bankroll Slider */}
          <div className="space-y-2 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-inset)] p-3.5 md:col-span-4">
            <div className="flex items-center justify-between font-mono text-xs">
              <span className="text-[var(--text-muted)]">BANKROLL</span>
              <span className="font-bold tabular-nums text-[var(--text-primary)]">
                {formatCurrency(bankroll, 0)}
              </span>
            </div>
            <input
              type="range"
              min={1000}
              max={100000}
              step={500}
              value={bankroll}
              onChange={(e) => {
                setBankroll(Number(e.target.value));
                setUserAdjustedKelly(true);
              }}
              aria-label="Portfolio bankroll amount"
              data-testid="portfolio-bankroll-slider"
              className="w-full accent-[var(--accent-primary)]"
            />
            <div className="flex justify-between font-mono text-[10px] text-[var(--text-muted)]">
              <span>$1,000</span>
              <span>1u = {formatCurrency(bankroll * 0.01, 0)}</span>
              <span>$100,000</span>
            </div>
          </div>

          {/* Fractional Kelly Multiplier */}
          <div className="space-y-2 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-inset)] p-3.5 md:col-span-4">
            <div className="flex items-center justify-between font-mono text-xs">
              <span className="text-[var(--text-muted)]">KELLY MULTIPLIER</span>
              <span className="font-bold tabular-nums text-[var(--accent-primary)]">
                {kellyFraction.toFixed(2)}x Kelly
              </span>
            </div>
            <input
              type="range"
              min={0.05}
              max={0.75}
              step={0.05}
              value={kellyFraction}
              onChange={(e) => {
                setKellyFraction(Number(e.target.value));
                setUserAdjustedKelly(true);
              }}
              aria-label="Portfolio fractional Kelly multiplier"
              data-testid="portfolio-kelly-slider"
              className="w-full accent-[var(--accent-primary)]"
            />
            <div className="flex items-center gap-1.5">
              {[0.15, 0.25, 0.35, 0.5].map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => {
                    setKellyFraction(preset);
                    setUserAdjustedKelly(true);
                  }}
                  className={cn(
                    "rounded px-2 py-0.5 font-mono text-[10px] transition-colors",
                    Math.abs(kellyFraction - preset) < 0.005
                      ? "bg-[var(--accent-primary)] font-semibold text-[#06080D]"
                      : "bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  )}
                >
                  {preset.toFixed(2)}x
                </button>
              ))}
            </div>
          </div>

          {/* Slate & Per-Game Cap Guardrail Meter */}
          <div className="space-y-2.5 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-inset)] p-3.5 md:col-span-4">
            <div className="flex items-center justify-between font-mono text-xs tabular-nums">
              <span className="text-[var(--text-muted)]">18% SLATE CAP</span>
              <span className="font-bold text-[var(--text-primary)]">
                {totalAllocatedPct.toFixed(2)}%
              </span>
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-[var(--bg-surface)]">
              <div
                className="h-full rounded-full"
                style={{
                  width: `${slateFillPct}%`,
                  background:
                    slateFillPct > 90
                      ? "#F59E0B"
                      : "linear-gradient(90deg, var(--accent-primary), var(--accent-secondary))",
                }}
              />
            </div>
            <div className="flex flex-wrap gap-1.5">
              {gameExposureList.slice(0, 4).map((g) => (
                <span
                  key={g.gameId}
                  className={cn(
                    "rounded border px-1.5 py-0.5 font-mono text-[9px] tabular-nums",
                    g.pct >= MAX_GAME_EXPOSURE_PCT - 0.05
                      ? "border-amber-500/40 bg-amber-500/12 text-amber-300"
                      : "border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                  )}
                >
                  {g.label}: {g.pct.toFixed(1)}%/5%
                </span>
              ))}
            </div>
          </div>
        </div>
      </TelemetryPanel>

      {/* Tier Filter Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          role="tablist"
          aria-label="Filter portfolio by risk tier"
          className="flex flex-wrap items-center gap-2"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTierFilter === "all"}
            onClick={() => setActiveTierFilter("all")}
            className={cn(
              "telemetry-focus rounded-full border px-3 py-1.5 font-mono text-xs font-medium transition-colors",
              activeTierFilter === "all"
                ? "border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent-primary)]"
                : "border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
            )}
          >
            ALL TIERS ({allEntries.length})
          </button>
          {TIER_ORDER.map((tier) => {
            const tMeta = PORTFOLIO_TIER_META[tier];
            const count = getEntriesByTier(portfolios, tier).length;
            const active = activeTierFilter === tier;
            return (
              <button
                key={tier}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setActiveTierFilter(tier)}
                data-testid={`portfolio-tier-tab-${tier}`}
                className={cn(
                  "telemetry-focus inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 font-mono text-xs font-medium transition-colors",
                  active
                    ? "border-[var(--border-strong)] bg-[var(--bg-elevated)] text-[var(--text-primary)]"
                    : "border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                )}
              >
                <span
                  aria-hidden="true"
                  className="h-2 w-2 rounded-full"
                  style={{ backgroundColor: tMeta.color }}
                />
                <span>{tMeta.label}</span>
                <span className="tabular-nums text-[var(--text-muted)]">({count})</span>
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-4 font-mono text-xs tabular-nums text-[var(--text-secondary)]">
          <span>
            ROI:{" "}
            <MetricTicker
              value={kpis.roi_pct}
              decimals={1}
              suffix="%"
              signed
              colorBySign
              className="font-bold"
            />
          </span>
          <span>
            CLV:{" "}
            <MetricTicker
              value={kpis.avg_clv_pct}
              decimals={2}
              suffix="%"
              signed
              colorBySign
              className="font-bold"
            />
          </span>
          <span>
            Brier: <strong className="text-[var(--text-primary)]">{kpis.brier_score.toFixed(3)}</strong>
          </span>
        </div>
      </div>

      {/* 3-Tier Portfolio Sections */}
      <div className="space-y-6">
        {tierListToRender.map((tier) => {
          const tMeta = PORTFOLIO_TIER_META[tier];
          const entries = getEntriesByTier(portfolios, tier);
          const tierUnits = entries.reduce(
            (acc, e) => acc + (liveAllocation?.units[e.entry_id] ?? e.recommended_units),
            0
          );

          return (
            <section
              key={tier}
              aria-label={tMeta.label}
              data-testid={`portfolio-section-${tier}`}
              className="space-y-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    aria-hidden="true"
                    className="h-3 w-1 rounded-full"
                    style={{ backgroundColor: tMeta.color }}
                  />
                  <h2 className="font-display text-2xl text-[var(--text-primary)]">
                    {tMeta.label}
                  </h2>
                  <Badge variant="default" size="xs">
                    {tMeta.targetWeightLabel}
                  </Badge>
                  {tier === "correlated_parlay" && (
                    <Badge
                      variant="accent"
                      size="xs"
                      icon={<ShieldCheck className="h-3 w-3" />}
                      data-testid="max-one-player-badge"
                    >
                      MAX 1 PARLAY / PLAYER
                    </Badge>
                  )}
                  {tier === "asymmetric_longshot" && (
                    <Badge variant="warning" size="xs">
                      HARD CAP ≤ 0.75%
                    </Badge>
                  )}
                </div>

                <span className="font-mono text-xs tabular-nums text-[var(--text-secondary)]">
                  {entries.length} plays ·{" "}
                  <strong className="text-[var(--text-primary)]">
                    {formatUnits(tierUnits, 2, false)}
                  </strong>{" "}
                  ({formatCurrency(bankroll * (tierUnits / 100), 0)})
                </span>
              </div>

              {entries.length === 0 ? (
                <TelemetryPanel variant="obsidian" padding="sm">
                  <p className="text-center font-mono text-xs text-[var(--text-muted)]">
                    No active {tMeta.label.toLowerCase()} in this league filter.
                  </p>
                </TelemetryPanel>
              ) : (
                <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
                  {entries.map((entry) => {
                    const stakePct =
                      liveAllocation?.stakesPct[entry.entry_id] ??
                      entry.recommended_stake_pct;
                    const stakeUnits =
                      liveAllocation?.units[entry.entry_id] ?? entry.recommended_units;
                    const stakeDollars = bankroll * (stakePct / 100);
                    const caps =
                      liveAllocation?.capsApplied[entry.entry_id] ??
                      entry.guardrail_caps_applied;
                    const isExpanded = Boolean(expandedEntryIds[entry.entry_id]);

                    return (
                      <TelemetryPanel
                        key={entry.entry_id}
                        as="article"
                        variant="obsidian"
                        padding="md"
                        className="flex flex-col justify-between gap-3.5"
                      >
                        <div className="space-y-2.5">
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <div className="min-w-0 space-y-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <Badge variant="league" league={entry.league_id} size="xs">
                                  {SPORT_META[entry.league_id].shortLabel}
                                </Badge>
                                <span className="font-mono text-[11px] text-[var(--text-muted)]">
                                  {entry.matchup_label}
                                </span>
                                <Badge variant="default" size="xs">
                                  {entry.legs.length}{" "}
                                  {entry.legs.length === 1 ? "LEG" : "LEGS"}
                                </Badge>
                              </div>
                              <h3 className="font-sans text-sm font-semibold leading-snug text-[var(--text-primary)]">
                                {entry.title}
                              </h3>
                            </div>

                            <WeatherGaugeBadge
                              riskScore={entry.weather_risk_score}
                              compact
                            />
                          </div>

                          <ConvictionBadge
                            score={entry.conviction_score}
                            tier={entry.conviction_tier}
                            guardrailBadge={entry.guardrail_badge}
                            showGuardrail
                            size="sm"
                          />

                          <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
                            {entry.rationale}
                          </p>
                        </div>

                        {/* Quantitative Metrics Strip */}
                        <div className="grid grid-cols-2 gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-inset)] p-3 font-mono text-xs tabular-nums sm:grid-cols-5">
                          <div>
                            <div className="text-[9px] text-[var(--text-muted)]">ODDS</div>
                            <div className="font-bold text-[var(--text-primary)]">
                              {formatAmericanOdds(entry.entry_american_odds)}
                            </div>
                          </div>
                          <div>
                            <div className="text-[9px] text-[var(--text-muted)]">EV (ADJ)</div>
                            <div
                              className={cn(
                                "font-bold",
                                entry.ev_pct >= 0 ? "text-emerald-400" : "text-rose-400"
                              )}
                            >
                              {formatPct(entry.ev_pct, 1, true)}
                            </div>
                            <div className="text-[9px] text-[var(--text-muted)]">
                              raw {formatPct(entry.ev_raw_pct, 1, true)}
                            </div>
                          </div>
                          <div>
                            <div className="text-[9px] text-[var(--text-muted)]">PROB</div>
                            <div className="font-semibold text-[var(--text-primary)]">
                              {formatPct(entry.correlated_prob * 100, 1)}
                            </div>
                            <div className="text-[9px] text-[var(--text-muted)]">
                              ind {formatPct(entry.independent_prob * 100, 1)}
                            </div>
                          </div>
                          <div>
                            <div className="text-[9px] text-[var(--text-muted)]">LIFT</div>
                            <div
                              className={cn(
                                "font-semibold",
                                entry.correlation_lift_pct >= 0
                                  ? "text-emerald-400"
                                  : "text-[var(--text-secondary)]"
                              )}
                            >
                              {formatPct(entry.correlation_lift_pct, 1, true)}
                            </div>
                          </div>
                          <div className="col-span-2 sm:col-span-1">
                            <div className="text-[9px] text-[var(--text-muted)]">STAKE</div>
                            <div className="font-bold text-[var(--accent-primary)]">
                              {formatUnits(stakeUnits, 2, false)}
                            </div>
                            <div className="text-[9px] text-[var(--text-secondary)]">
                              {formatCurrency(stakeDollars, 0)}
                            </div>
                          </div>
                        </div>

                        {caps.length > 0 && (
                          <div className="flex flex-wrap gap-1.5">
                            {caps.map((cap) => (
                              <Badge
                                key={cap}
                                variant="warning"
                                size="xs"
                                icon={<ShieldAlert className="h-3 w-3" />}
                              >
                                {cap}
                              </Badge>
                            ))}
                          </div>
                        )}

                        {/* Expandable Legs, Multi-Book Shopping & Script Regimes */}
                        {isExpanded && (
                          <div className="space-y-3 border-t border-[var(--border-hairline)] pt-3">
                            <div className="space-y-2">
                              <div className="telemetry-kicker">
                                CAUSAL LEG CALIBRATION &amp; MULTI-BOOK SHOPPING
                              </div>
                              {entry.legs.map((leg) => (
                                <div
                                  key={leg.leg_id}
                                  className="space-y-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-inset)] p-2.5 font-mono text-[11px] tabular-nums"
                                >
                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                    <span className="font-sans text-xs font-semibold text-[var(--text-primary)]">
                                      {leg.entity_name} ({leg.team_abbr}) ·{" "}
                                      {leg.side.toUpperCase()} {leg.line} {leg.stat_label}
                                    </span>
                                    <div className="flex items-center gap-1.5">
                                      <Badge
                                        variant={
                                          leg.roster_status === "ACTIVE_VERIFIED"
                                            ? "positive"
                                            : leg.roster_status === "QUESTIONABLE"
                                              ? "warning"
                                              : "negative"
                                        }
                                        size="xs"
                                      >
                                        {leg.roster_status}
                                      </Badge>
                                      <span className="font-semibold text-[var(--text-primary)]">
                                        {formatAmericanOdds(leg.odds_american)}
                                      </span>
                                    </div>
                                  </div>
                                  <div className="flex flex-wrap gap-x-3 gap-y-1 text-[10px] text-[var(--text-secondary)]">
                                    <span>Raw {(leg.model_prob_raw * 100).toFixed(1)}%</span>
                                    <span>Surv {(leg.model_prob_surv * 100).toFixed(1)}%</span>
                                    <span className="text-[var(--text-primary)]">
                                      Adj {(leg.model_prob * 100).toFixed(1)}%
                                    </span>
                                    <span>NoVig {(leg.power_devig_prob * 100).toFixed(1)}%</span>
                                    <span>Vig {leg.vig_hold_pct.toFixed(1)}%</span>
                                  </div>

                                  {leg.multi_book && (
                                    <div className="border-t border-[var(--border-subtle)] pt-1.5 text-[10px]">
                                      <div className="flex flex-wrap items-center gap-2">
                                        {leg.multi_book.quotes.map((q) => (
                                          <span
                                            key={q.book}
                                            className={cn(
                                              "rounded px-1.5 py-0.5",
                                              q.is_best_price
                                                ? "border border-emerald-500/35 bg-emerald-500/12 font-semibold text-emerald-300"
                                                : "bg-[var(--bg-surface)] text-[var(--text-muted)]"
                                            )}
                                          >
                                            {q.book_label}: {q.line} ({formatAmericanOdds(q.odds_american)})
                                          </span>
                                        ))}
                                      </div>
                                      {leg.multi_book.has_middle_window && (
                                        <div className="mt-1 inline-flex items-center gap-1 text-amber-300">
                                          <Sparkles className="h-3 w-3" />
                                          <span>{leg.multi_book.middle_summary}</span>
                                        </div>
                                      )}
                                    </div>
                                  )}
                                </div>
                              ))}
                            </div>

                            {entry.script_scenarios.length > 0 && (
                              <div className="space-y-1.5">
                                <div className="telemetry-kicker">4-STATE GAME-SCRIPT EV</div>
                                <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
                                  {entry.script_scenarios
                                    .filter((s) => s.regime !== "baseline")
                                    .map((s) => (
                                      <div
                                        key={s.regime}
                                        className="rounded border border-[var(--border-subtle)] bg-[var(--bg-inset)] px-2 py-1.5 font-mono text-[10px] tabular-nums"
                                      >
                                        <div className="truncate text-[var(--text-muted)]">
                                          {s.label} ({s.prior_weight_pct.toFixed(0)}%)
                                        </div>
                                        <div
                                          className={cn(
                                            "font-bold",
                                            s.ev_pct >= 0 ? "text-emerald-400" : "text-rose-400"
                                          )}
                                        >
                                          {formatPct(s.ev_pct, 1, true)} EV
                                        </div>
                                      </div>
                                    ))}
                                </div>
                              </div>
                            )}
                          </div>
                        )}

                        {/* Card Action Footer */}
                        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-3">
                          <button
                            type="button"
                            onClick={() => toggleExpandEntry(entry.entry_id)}
                            className="telemetry-focus inline-flex items-center gap-1 font-mono text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                          >
                            {isExpanded ? (
                              <>
                                <span>Hide Breakdown</span>
                                <ChevronUp className="h-3.5 w-3.5" />
                              </>
                            ) : (
                              <>
                                <span>Legs, Books &amp; Regimes</span>
                                <ChevronDown className="h-3.5 w-3.5" />
                              </>
                            )}
                          </button>

                          <Button
                            variant="subtle"
                            size="xs"
                            onClick={() => handleSimulateEntry(entry)}
                            leftIcon={<FlaskConical className="h-3 w-3" />}
                          >
                            Simulate in Quant Lab
                          </Button>
                        </div>
                      </TelemetryPanel>
                    );
                  })}
                </div>
              )}
            </section>
          );
        })}
      </div>

      {/* Atomic Distribution + Equity Curve + CLV + Brier Calibration Suite */}
      <section aria-label="Portfolio Performance and Atomic Payoff Charts" className="space-y-4">
        <div>
          <div className="telemetry-kicker">QUANTITATIVE PERFORMANCE &amp; RISK TELEMETRY</div>
          <h2 className="mt-0.5 font-display text-2xl text-[var(--text-primary)]">
            Exact 2^M Atomic Convolution &amp; Historical Calibration
          </h2>
        </div>

        <PortfolioPerformanceCharts
          atomicDistribution={atomicDistribution}
          equityCurve={perfData?.equity_curve ?? []}
          calibrationBins={perfData?.calibration_bins ?? []}
          settledLedger={perfData?.settled_ledger ?? []}
          brierScore={perfData?.kpis.brier_score ?? kpis.brier_score}
          avgClvPct={perfData?.kpis.avg_clv_pct ?? kpis.avg_clv_pct}
        />
      </section>

      {/* Performance Breakdown by League & Tier */}
      {perfData && (perfData.by_league.length > 0 || perfData.by_tier.length > 0) && (
        <section className="grid grid-cols-1 gap-5 lg:grid-cols-2">
          <TelemetryPanel variant="obsidian" padding="md" className="space-y-3">
            <div className="telemetry-kicker">ATTRIBUTION BY LEAGUE</div>
            <div className="space-y-2">
              {perfData.by_league.map((row) => (
                <div
                  key={row.key}
                  className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-inset)] px-3 py-2 font-mono text-xs tabular-nums"
                >
                  <span className="font-semibold text-[var(--text-primary)]">{row.label}</span>
                  <div className="flex items-center gap-3 text-[11px]">
                    <span className="text-[var(--text-muted)]">{row.picks_count} picks</span>
                    <span className="text-[var(--text-secondary)]">
                      {formatPct(row.win_rate * 100, 1)} W
                    </span>
                    <span
                      className={cn(
                        "font-bold",
                        row.roi_pct >= 0 ? "text-emerald-400" : "text-rose-400"
                      )}
                    >
                      {formatPct(row.roi_pct, 1, true)} ROI
                    </span>
                    <span
                      className={cn(
                        "font-semibold",
                        row.pnl_units >= 0 ? "text-emerald-400" : "text-rose-400"
                      )}
                    >
                      {formatUnits(row.pnl_units, 2)}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </TelemetryPanel>

          <TelemetryPanel variant="obsidian" padding="md" className="space-y-3">
            <div className="telemetry-kicker">ATTRIBUTION BY PORTFOLIO TIER</div>
            <div className="space-y-2">
              {perfData.by_tier.map((row) => (
                <div
                  key={row.key}
                  className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-inset)] px-3 py-2 font-mono text-xs tabular-nums"
                >
                  <span className="font-semibold text-[var(--text-primary)]">{row.label}</span>
                  <div className="flex items-center gap-3 text-[11px]">
                    <span className="text-[var(--text-muted)]">{row.picks_count} picks</span>
                    <span className="text-[var(--text-secondary)]">
                      CLV {formatPct(row.avg_clv_pct, 1, true)}
                    </span>
                    <span
                      className={cn(
                        "font-bold",
                        row.roi_pct >= 0 ? "text-emerald-400" : "text-rose-400"
                      )}
                    >
                      {formatPct(row.roi_pct, 1, true)} ROI
                    </span>
                    <span
                      className={cn(
                        "font-semibold",
                        row.pnl_units >= 0 ? "text-emerald-400" : "text-rose-400"
                      )}
                    >
                      {formatUnits(row.pnl_units, 2)}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </TelemetryPanel>
        </section>
      )}

      {/* Settled Pick Ledger */}
      <TelemetryPanel
        as="section"
        variant="obsidian"
        padding="md"
        data-testid="settled-pick-ledger"
        className="space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="telemetry-kicker">GRADED PERFORMANCE AUDIT</div>
            <h2 className="mt-0.5 font-display text-2xl text-[var(--text-primary)]">
              Settled Pick Ledger
            </h2>
          </div>

          <div className="inline-flex rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-inset)] p-0.5 font-mono text-[11px]">
            {(["all", "won", "lost", "push"] as const).map((status) => (
              <button
                key={status}
                type="button"
                onClick={() => setLedgerFilter(status)}
                className={cn(
                  "rounded-md px-2.5 py-1 uppercase transition-colors",
                  ledgerFilter === status
                    ? "bg-[var(--bg-elevated)] font-semibold text-[var(--text-primary)]"
                    : "text-[var(--text-muted)] hover:text-[var(--text-secondary)]"
                )}
              >
                {status}
              </button>
            ))}
          </div>
        </div>

        {filteredLedger.length === 0 ? (
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-inset)] p-6 text-center font-mono text-xs text-[var(--text-muted)]">
            No settled picks match this filter.
          </div>
        ) : (
          <div className="telemetry-scrollbar overflow-x-auto">
            <table className="w-full min-w-[680px] border-collapse text-left">
              <thead>
                <tr className="border-b border-[var(--border-hairline)] font-mono text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
                  <th className="pb-2.5 pr-3">League</th>
                  <th className="pb-2.5 pr-3">Pick &amp; Matchup</th>
                  <th className="pb-2.5 pr-3">Tier</th>
                  <th className="pb-2.5 pr-3 text-right">Odds</th>
                  <th className="pb-2.5 pr-3 text-right">Prob</th>
                  <th className="pb-2.5 pr-3 text-right">CLV</th>
                  <th className="pb-2.5 pr-3 text-right">Stake</th>
                  <th className="pb-2.5 pr-3 text-center">Result</th>
                  <th className="pb-2.5 text-right">PnL</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)] text-xs">
                {filteredLedger.slice(0, 40).map((pick) => (
                  <tr key={pick.entry_id} className="hover:bg-white/[0.02]">
                    <td className="py-2.5 pr-3">
                      <Badge variant="league" league={pick.league_id} size="xs">
                        {SPORT_META[pick.league_id].shortLabel}
                      </Badge>
                    </td>
                    <td className="py-2.5 pr-3">
                      <div className="font-medium text-[var(--text-primary)]">
                        {pick.title}
                      </div>
                      <div className="font-mono text-[10px] text-[var(--text-muted)]">
                        {pick.matchup_label} · {formatSettledDate(pick.settled_at_utc)}
                      </div>
                    </td>
                    <td className="py-2.5 pr-3 font-mono text-[10px] text-[var(--text-secondary)]">
                      {PORTFOLIO_TIER_META[pick.tier].shortLabel}
                    </td>
                    <td className="py-2.5 pr-3 text-right font-mono tabular-nums text-[var(--text-primary)]">
                      {formatAmericanOdds(pick.entry_american_odds)}
                    </td>
                    <td className="py-2.5 pr-3 text-right font-mono tabular-nums text-[var(--text-secondary)]">
                      {formatPct(pick.model_prob * 100, 1)}
                    </td>
                    <td
                      className={cn(
                        "py-2.5 pr-3 text-right font-mono tabular-nums",
                        pick.clv_pct >= 0 ? "text-emerald-400" : "text-rose-400"
                      )}
                    >
                      {formatPct(pick.clv_pct, 2, true)}
                    </td>
                    <td className="py-2.5 pr-3 text-right font-mono tabular-nums text-[var(--text-secondary)]">
                      {formatUnits(pick.recommended_units, 2, false)}
                    </td>
                    <td className="py-2.5 pr-3 text-center">
                      <Badge
                        variant={
                          pick.settlement_status === "won"
                            ? "positive"
                            : pick.settlement_status === "lost"
                              ? "negative"
                              : "default"
                        }
                        size="xs"
                      >
                        {pick.settlement_status.toUpperCase()}
                      </Badge>
                    </td>
                    <td
                      className={cn(
                        "py-2.5 text-right font-mono font-bold tabular-nums",
                        pick.pnl_units > 0
                          ? "text-emerald-400"
                          : pick.pnl_units < 0
                            ? "text-rose-400"
                            : "text-[var(--text-secondary)]"
                      )}
                    >
                      {formatUnits(pick.pnl_units, 2)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </TelemetryPanel>
    </div>
  );
}
