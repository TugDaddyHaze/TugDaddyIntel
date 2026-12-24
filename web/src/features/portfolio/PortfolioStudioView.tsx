"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import {
  RotateCcw,
  ShieldCheck,
  SlidersHorizontal,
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
  Badge,
  MetricTicker,
  PORTFOLIO_TIER_META,
  SPORT_META,
  cn,
  computePortfolioGrade,
  formatAmericanOdds,
  formatPct,
  formatStakeDollars,
  formatUnits,
  useSportTheme,
} from "@/design-system";
import {
  NotchedActionTicket,
  PortfolioPerformanceCharts,
} from "@/components/charts";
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
import {
  BANKROLL_PRESETS,
  DEFAULT_BANKROLL,
  DEFAULT_UNIT_DOLLARS,
  MAX_BANKROLL,
  MIN_BANKROLL,
  MIN_UNIT_DOLLARS,
  UNIT_DOLLAR_PRESETS,
  bankrollToLogSlider,
  computePlayStakeDollars,
  logSliderToBankroll,
  useBankrollConfig,
  useTelemetryRefreshToken,
} from "@/features/shared/telemetryBus";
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
  const {
    config: bankrollConfig,
    bankroll,
    sizingMode,
    fixedUnit,
    unitDollars,
    setBankroll,
    setSizingMode,
    setFixedUnit,
    resetDefaults: resetBankrollDefaults,
  } = useBankrollConfig();

  const [currentData, setCurrentData] = useState<PortfolioCurrentResponse | null>(null);
  const [perfData, setPerfData] = useState<PortfolioPerformanceResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [kellyFraction, setKellyFraction] = useState(0.25);
  const [userAdjustedKelly, setUserAdjustedKelly] = useState(false);

  const [activeTierFilter, setActiveTierFilter] = useState<PortfolioTier | "all">("all");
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

  const portfolios = useMemo(() => currentData?.portfolios ?? [], [currentData]);
  const allEntries = useMemo(() => getAllEntries(portfolios), [portfolios]);

  const defaultKelly = portfolios[0]?.kelly_fraction ?? 0.25;
  const isCustomKelly = Math.abs(kellyFraction - defaultKelly) > 1e-4;
  const isCustomBankroll =
    bankroll !== DEFAULT_BANKROLL ||
    sizingMode !== "fixed" ||
    fixedUnit !== DEFAULT_UNIT_DOLLARS;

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

  // Exact 2^M Atomic Portfolio Distribution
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

  // 70/30 Allocation Tier Split Ratios
  const tierSplit = useMemo(() => {
    const sums: Record<PortfolioTier, number> = {
      core_single: 0,
      correlated_parlay: 0,
      asymmetric_longshot: 0,
    };
    for (const entry of allEntries) {
      const pct = liveAllocation?.stakesPct[entry.entry_id] ?? entry.recommended_stake_pct;
      sums[entry.tier] += pct;
    }
    const total = Math.max(0.01, sums.core_single + sums.correlated_parlay + sums.asymmetric_longshot);
    return {
      coreShare: (sums.core_single / total) * 100,
      parlayShare: (sums.correlated_parlay / total) * 100,
      longshotShare: (sums.asymmetric_longshot / total) * 100,
      corePct: sums.core_single,
      parlayPct: sums.correlated_parlay,
      longshotPct: sums.asymmetric_longshot,
    };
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

  const handleSimulateEntry = (entry: PortfolioEntry) => {
    router.push(buildQuantHandoffUrl(entry.quant_handoff));
  };

  const handleResetControls = () => {
    resetBankrollDefaults();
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
  const totalAllocatedDollars = allEntries.reduce((sum, entry) => {
    const stakePct =
      liveAllocation?.stakesPct[entry.entry_id] ?? entry.recommended_stake_pct;
    const stakeUnits =
      liveAllocation?.units[entry.entry_id] ?? entry.recommended_units;
    return (
      sum +
      computePlayStakeDollars({
        stakeUnits,
        stakePct,
        config: bankrollConfig,
      })
    );
  }, 0);
  const slateFillPct = Math.min(100, (totalAllocatedPct / MAX_SLATE_EXPOSURE_PCT) * 100);

  const avgExpectedEv =
    portfolios.length > 0
      ? portfolios.reduce((sum, p) => sum + p.expected_portfolio_ev_pct, 0) /
        portfolios.length
      : 6.4;

  const gradeResult = computePortfolioGrade({
    expectedEvPct: avgExpectedEv,
    brierScore: perfData?.kpis.brier_score ?? kpis.brier_score,
    avgClvPct: perfData?.kpis.avg_clv_pct ?? kpis.avg_clv_pct,
    exposurePct: totalAllocatedPct,
    maxCapPct: MAX_SLATE_EXPOSURE_PCT,
  });

  const tierListToRender: readonly PortfolioTier[] =
    activeTierFilter === "all" ? TIER_ORDER : [activeTierFilter];

  return (
    <div className="space-y-7" data-testid="portfolio-studio-view">
      {/* Direction B Portfolio Masthead with Bold Letter Grade Stamp (A+/B+) */}
      <section className="flex flex-col justify-between gap-4 border-b-2 border-[var(--border-strong)] pb-4 lg:flex-row lg:items-end">
        <div className="flex items-start gap-4">
          {/* Bold Portfolio Quant Rating Letter Grade Seal */}
          <div
            data-testid="portfolio-letter-grade"
            className="flex h-20 w-20 shrink-0 flex-col items-center justify-center rounded-[6px] border-2 bg-[#07080B] shadow-[4px_4px_0_rgba(0,0,0,0.45)]"
            style={{ borderColor: gradeResult.color }}
          >
            <span className="font-mono text-[9px] font-bold uppercase tracking-widest text-zinc-400">
              GRADE
            </span>
            <span
              className="font-display text-4xl font-black leading-none"
              style={{ color: gradeResult.color }}
            >
              {gradeResult.grade}
            </span>
            <span className="font-mono text-[9px] font-bold tabular-nums text-zinc-300">
              {gradeResult.score}/100
            </span>
          </div>

          <div>
            <span
              className="inline-block rounded-[3px] px-2 py-0.5 font-display text-xs font-extrabold tracking-widest"
              style={{
                backgroundColor: "var(--accent-primary)",
                color: "var(--accent-ink)",
              }}
            >
              {meta.shortLabel} PORTFOLIO STUDIO
            </span>
            <h1 className="mt-1.5 font-display text-3xl font-extrabold leading-[0.95] tracking-tight text-[var(--text-primary)] sm:text-5xl">
              70/30 High-Floor Portfolio
            </h1>
            <p className="mt-1 font-mono text-xs tabular-nums text-[var(--text-secondary)]">
              {gradeResult.label} ·{" "}
              {sizingMode === "fixed"
                ? `Fixed 1u = ${formatStakeDollars(unitDollars, bankroll)}`
                : `Auto 1% Bankroll (${formatStakeDollars(unitDollars, bankroll)})`}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3 font-mono text-xs tabular-nums">
          <div className="rounded-[5px] border border-[var(--border-strong)] bg-[#101218] px-3.5 py-2">
            <div className="text-[9px] font-bold uppercase text-[var(--text-muted)]">
              SLATE EXPOSURE
            </div>
            <div className="text-sm font-extrabold text-[var(--accent-primary)]">
              {totalAllocatedPct.toFixed(2)}% / {MAX_SLATE_EXPOSURE_PCT.toFixed(0)}%
            </div>
          </div>
          <div className="rounded-[5px] border border-[var(--border-strong)] bg-[#101218] px-3.5 py-2">
            <div className="text-[9px] font-bold uppercase text-[var(--text-muted)]">
              STAKED CAPITAL
            </div>
            <div
              data-testid="portfolio-staked-capital"
              className="text-sm font-extrabold text-[var(--text-primary)]"
            >
              {formatStakeDollars(totalAllocatedDollars, bankroll)}
            </div>
          </div>
        </div>
      </section>

      {/* 70/30 Allocation Bar + Interactive Risk-Budget & Everyday Bankroll Sculptor */}
      <section
        data-testid="portfolio-kelly-controls"
        className="space-y-4 rounded-[6px] border-2 border-[var(--border-strong)] border-t-[5px] border-t-[var(--accent-primary)] bg-[#101218] p-4 shadow-[6px_6px_0_rgba(0,0,0,0.45)] sm:p-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <SlidersHorizontal
              className="h-4 w-4 text-[var(--accent-primary)]"
              aria-hidden="true"
            />
            <h2 className="font-display text-2xl font-extrabold leading-none text-[var(--text-primary)]">
              Bankroll &amp; Risk-Budget Sculptor
            </h2>
            {isCustomKelly && (
              <Badge variant="accent" size="xs">
                Live Recalculated
              </Badge>
            )}
          </div>
          {(userAdjustedKelly || isCustomBankroll) && (
            <button
              type="button"
              onClick={handleResetControls}
              className="inline-flex items-center gap-1 rounded-[4px] border border-[var(--border-hairline)] bg-[#07080B] px-2.5 py-1 font-mono text-[11px] font-bold text-[var(--text-secondary)] hover:text-white"
            >
              <RotateCcw className="h-3 w-3" />
              Reset
            </button>
          )}
        </div>

        {/* Visual 70/30 Tier Allocation Bar */}
        <div
          data-testid="allocation-70-30-bar"
          className="space-y-2 rounded-[4px] border border-white/10 bg-[#06070A] p-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] tabular-nums">
            <span className="font-bold uppercase tracking-wider text-zinc-300">
              Tier Split · Target 70 / 22 / 8
            </span>
            <span className="font-bold text-emerald-400">
              Expected EV {formatPct(avgExpectedEv, 1, true)}
            </span>
          </div>

          <div className="flex h-3 w-full overflow-hidden rounded-[3px] bg-white/10">
            <div
              className="h-full bg-emerald-500 transition-all duration-300"
              style={{ width: `${tierSplit.coreShare.toFixed(1)}%` }}
              title={`Core Singles: ${tierSplit.coreShare.toFixed(1)}%`}
            />
            <div
              className="h-full bg-amber-400 transition-all duration-300"
              style={{ width: `${tierSplit.parlayShare.toFixed(1)}%` }}
              title={`Correlated Parlays: ${tierSplit.parlayShare.toFixed(1)}%`}
            />
            <div
              className="h-full bg-orange-500 transition-all duration-300"
              style={{ width: `${tierSplit.longshotShare.toFixed(1)}%` }}
              title={`Asymmetric Longshots: ${tierSplit.longshotShare.toFixed(1)}%`}
            />
          </div>

          <div className="flex flex-wrap items-center gap-4 font-mono text-[11px] tabular-nums text-zinc-300">
            <span className="flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-sm bg-emerald-500" />
              Core Floor: <strong className="text-white">{tierSplit.coreShare.toFixed(0)}%</strong>{" "}
              ({tierSplit.corePct.toFixed(1)}%)
            </span>
            <span className="flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-sm bg-amber-400" />
              Parlays: <strong className="text-white">{tierSplit.parlayShare.toFixed(0)}%</strong> (
              {tierSplit.parlayPct.toFixed(1)}%)
            </span>
            <span className="flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-sm bg-orange-500" />
              Tail: <strong className="text-white">{tierSplit.longshotShare.toFixed(0)}%</strong> (
              {tierSplit.longshotPct.toFixed(1)}%)
            </span>
          </div>
        </div>

        {/* Interactive Everyday Bankroll ($50-$25k) / Kelly / Slate Cap Controls */}
        <div className="grid grid-cols-1 gap-4 md:grid-cols-12">
          {/* Everyday Bankroll & Unit Sizing Card */}
          <div className="space-y-2.5 rounded-[4px] border border-white/10 bg-[#06070A] p-3.5 md:col-span-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 font-mono text-xs">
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
                    aria-label="Bankroll in dollars"
                    data-testid="portfolio-bankroll-input"
                    className="w-16 bg-transparent font-mono text-xs font-extrabold tabular-nums text-white outline-none"
                  />
                </label>
              </div>

              {/* Fixed Dollar Unit vs Auto % Mode Toggle */}
              <div
                role="tablist"
                aria-label="Unit sizing mode"
                className="inline-flex rounded-[3px] border border-white/15 bg-[#101218] p-0.5 font-mono text-[10px] font-bold"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={sizingMode === "fixed"}
                  data-testid="portfolio-mode-fixed"
                  onClick={() => setSizingMode("fixed")}
                  className={cn(
                    "rounded-[2px] px-2 py-0.5 transition-colors",
                    sizingMode === "fixed"
                      ? "bg-[var(--accent-primary)] text-[var(--accent-ink)]"
                      : "text-zinc-400 hover:text-white"
                  )}
                >
                  Fixed 1u
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={sizingMode === "auto_pct"}
                  data-testid="portfolio-mode-auto"
                  onClick={() => setSizingMode("auto_pct")}
                  className={cn(
                    "rounded-[2px] px-2 py-0.5 transition-colors",
                    sizingMode === "auto_pct"
                      ? "bg-[var(--accent-primary)] text-[var(--accent-ink)]"
                      : "text-zinc-400 hover:text-white"
                  )}
                >
                  Auto %
                </button>
              </div>
            </div>

            {/* Quick Bankroll Presets ($50..$5,000) */}
            <div className="flex flex-wrap items-center gap-1">
              {BANKROLL_PRESETS.map((preset) => {
                const active = bankroll === preset;
                return (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setBankroll(preset)}
                    data-testid={`portfolio-bankroll-preset-${preset}`}
                    className={cn(
                      "rounded-[3px] px-2 py-0.5 font-mono text-[10px] font-bold tabular-nums transition-colors",
                      active
                        ? "bg-[var(--accent-primary)] text-[var(--accent-ink)]"
                        : "bg-white/10 text-zinc-300 hover:text-white"
                    )}
                  >
                    {preset >= 1000 ? `$${preset / 1000}k` : `$${preset}`}
                  </button>
                );
              })}
            </div>

            {/* Logarithmic / Stepped Bankroll Slider ($50 -> $25,000) */}
            <div>
              <input
                type="range"
                min={0}
                max={100}
                step={1}
                value={bankrollToLogSlider(bankroll)}
                onChange={(e) => setBankroll(logSliderToBankroll(Number(e.target.value)))}
                aria-label="Portfolio bankroll amount"
                data-testid="portfolio-bankroll-slider"
                className="w-full accent-[var(--accent-primary)]"
              />
              <div className="flex justify-between font-mono text-[10px] text-zinc-500">
                <span>$50</span>
                <span>1u = {formatStakeDollars(unitDollars, bankroll)}</span>
                <span>$25,000</span>
              </div>
            </div>

            {/* Fixed Dollar Unit Presets ($5..$100 + Custom) */}
            {sizingMode === "fixed" && (
              <div className="flex flex-wrap items-center justify-between gap-1.5 border-t border-white/10 pt-2">
                <div className="flex flex-wrap items-center gap-1">
                  <span className="mr-0.5 font-mono text-[10px] font-bold text-zinc-400">
                    1U:
                  </span>
                  {UNIT_DOLLAR_PRESETS.map((preset) => {
                    const disabled = preset > bankroll;
                    const active = fixedUnit === preset;
                    return (
                      <button
                        key={preset}
                        type="button"
                        disabled={disabled}
                        onClick={() => setFixedUnit(preset)}
                        data-testid={`portfolio-unit-preset-${preset}`}
                        className={cn(
                          "rounded-[3px] px-1.5 py-0.5 font-mono text-[10px] font-bold tabular-nums transition-colors disabled:opacity-35",
                          active
                            ? "bg-emerald-400 text-[#07080B]"
                            : "bg-white/10 text-zinc-300 hover:text-white"
                        )}
                      >
                        ${preset}
                      </button>
                    );
                  })}
                </div>
                <label className="inline-flex items-center rounded-[3px] border border-white/15 bg-[#101218] px-1.5 py-0.5 font-mono text-[10px]">
                  <span className="mr-0.5 text-zinc-500">$</span>
                  <input
                    type="number"
                    min={MIN_UNIT_DOLLARS}
                    max={bankroll}
                    step={1}
                    value={fixedUnit}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      if (Number.isFinite(val)) setFixedUnit(val);
                    }}
                    aria-label="Custom fixed 1u dollar size"
                    data-testid="portfolio-unit-input"
                    className="w-11 bg-transparent font-bold tabular-nums text-white outline-none"
                  />
                </label>
              </div>
            )}
          </div>

          <div className="space-y-2 rounded-[4px] border border-white/10 bg-[#06070A] p-3.5 md:col-span-3">
            <div className="flex items-center justify-between font-mono text-xs">
              <span className="text-zinc-400">KELLY</span>
              <span className="font-extrabold tabular-nums text-[var(--accent-primary)]">
                {kellyFraction.toFixed(2)}x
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
            <div className="flex flex-wrap items-center gap-1">
              {[0.15, 0.25, 0.35, 0.5].map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => {
                    setKellyFraction(preset);
                    setUserAdjustedKelly(true);
                  }}
                  className={cn(
                    "rounded-[3px] px-2 py-0.5 font-mono text-[10px] font-bold transition-colors",
                    Math.abs(kellyFraction - preset) < 0.005
                      ? "bg-[var(--accent-primary)] text-[var(--accent-ink)]"
                      : "bg-white/10 text-zinc-300 hover:text-white"
                  )}
                >
                  {preset.toFixed(2)}x
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-2.5 rounded-[4px] border border-white/10 bg-[#06070A] p-3.5 md:col-span-4">
            <div className="flex items-center justify-between font-mono text-xs tabular-nums">
              <span className="text-zinc-400">18% SLATE CAP</span>
              <span className="font-extrabold text-white">
                {totalAllocatedPct.toFixed(2)}%
              </span>
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-white/10">
              <div
                className="h-full rounded-full transition-all duration-300"
                style={{
                  width: `${slateFillPct}%`,
                  backgroundColor: slateFillPct > 90 ? "#F59E0B" : "#10B981",
                }}
              />
            </div>
            <div className="flex flex-wrap gap-1.5">
              {gameExposureList.slice(0, 4).map((g) => (
                <span
                  key={g.gameId}
                  className={cn(
                    "rounded-[3px] border px-1.5 py-0.5 font-mono text-[10px] tabular-nums",
                    g.pct >= MAX_GAME_EXPOSURE_PCT - 0.05
                      ? "border-amber-500/45 bg-amber-500/15 text-amber-300"
                      : "border-white/10 bg-white/5 text-zinc-300"
                  )}
                >
                  {g.label}: {g.pct.toFixed(1)}%/5%
                </span>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* Tier Filter Tabs + Inline Realized Telemetry */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          role="tablist"
          aria-label="Filter portfolio by risk tier"
          className="no-scrollbar flex items-center gap-1.5 overflow-x-auto pb-0.5"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTierFilter === "all"}
            onClick={() => setActiveTierFilter("all")}
            className={cn(
              "telemetry-focus shrink-0 rounded-[4px] border px-3 py-1.5 font-mono text-xs font-bold uppercase tracking-wider transition-colors whitespace-nowrap",
              activeTierFilter === "all"
                ? "border-[var(--accent-primary)] bg-[var(--accent-primary)] text-[var(--accent-ink)]"
                : "border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
            )}
          >
            All ({allEntries.length})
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
                  "telemetry-focus inline-flex shrink-0 items-center gap-1.5 rounded-[4px] border px-3 py-1.5 font-mono text-xs font-bold transition-colors whitespace-nowrap",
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
            Brier:{" "}
            <strong className="text-[var(--text-primary)]">
              {kpis.brier_score.toFixed(3)}
            </strong>
          </span>
        </div>
      </div>

      {/* 3-Tier Direction B Notched Action Slips (Explicit Legs · Zero Raw Enums · Zero Indoor Weather) */}
      <div className="space-y-8">
        {tierListToRender.map((tier) => {
          const tMeta = PORTFOLIO_TIER_META[tier];
          const entries = getEntriesByTier(portfolios, tier);
          const tierUnits = entries.reduce(
            (acc, e) => acc + (liveAllocation?.units[e.entry_id] ?? e.recommended_units),
            0
          );
          const tierDollars = entries.reduce((acc, e) => {
            const pct = liveAllocation?.stakesPct[e.entry_id] ?? e.recommended_stake_pct;
            const units = liveAllocation?.units[e.entry_id] ?? e.recommended_units;
            return (
              acc +
              computePlayStakeDollars({
                stakeUnits: units,
                stakePct: pct,
                config: bankrollConfig,
              })
            );
          }, 0);

          return (
            <section
              key={tier}
              aria-label={tMeta.label}
              data-testid={`portfolio-section-${tier}`}
              className="space-y-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-hairline)] pb-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    aria-hidden="true"
                    className="h-5 w-1.5 rounded-sm"
                    style={{ backgroundColor: tMeta.color }}
                  />
                  <h2 className="font-display text-2xl font-extrabold leading-none text-[var(--text-primary)] sm:text-3xl">
                    {tMeta.label}
                  </h2>
                  <span className="rounded-[3px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2 py-0.5 font-mono text-[10px] font-bold uppercase text-[var(--text-secondary)]">
                    {tMeta.targetWeightLabel}
                  </span>
                  {tier === "correlated_parlay" && (
                    <span
                      data-testid="max-one-player-badge"
                      className="inline-flex items-center gap-1 rounded-[3px] border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 font-mono text-[10px] font-bold uppercase text-emerald-300"
                    >
                      <ShieldCheck className="h-3 w-3" />
                      Max 1 Parlay / Player
                    </span>
                  )}
                  {tier === "asymmetric_longshot" && (
                    <span className="rounded-[3px] border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 font-mono text-[10px] font-bold uppercase text-amber-300">
                      Cap ≤ 0.75%
                    </span>
                  )}
                </div>

                <span className="font-mono text-xs tabular-nums text-[var(--text-secondary)]">
                  {entries.length} plays ·{" "}
                  <strong className="text-[var(--text-primary)]">
                    {formatUnits(tierUnits, 2, false)}
                  </strong>{" "}
                  ({formatStakeDollars(tierDollars, bankroll)})
                </span>
              </div>

              {entries.length === 0 ? (
                <div className="rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5 text-center font-mono text-xs text-[var(--text-muted)]">
                  No active {tMeta.label.toLowerCase()} in this league filter.
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
                  {entries.map((entry) => {
                    const stakePct =
                      liveAllocation?.stakesPct[entry.entry_id] ??
                      entry.recommended_stake_pct;
                    const stakeUnits =
                      liveAllocation?.units[entry.entry_id] ?? entry.recommended_units;
                    const caps =
                      liveAllocation?.capsApplied[entry.entry_id] ??
                      entry.guardrail_caps_applied;

                    return (
                      <NotchedActionTicket
                        key={entry.entry_id}
                        entry={{
                          ...entry,
                          guardrail_caps_applied: caps,
                        }}
                        stakePctOverride={stakePct}
                        stakeUnitsOverride={stakeUnits}
                        onSimulate={handleSimulateEntry}
                      />
                    );
                  })}
                </div>
              )}
            </section>
          );
        })}
      </div>

      {/* Exact 2^M Atomic Distribution + Equity Curve + CLV + Brier Calibration Suite */}
      <section
        aria-label="Portfolio Performance and Atomic Payoff Charts"
        className="space-y-4"
      >
        <div className="border-b border-[var(--border-hairline)] pb-2">
          <h2 className="font-display text-2xl font-extrabold text-[var(--text-primary)] sm:text-3xl">
            Slate Payoff &amp; Track Record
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

      {/* Performance Attribution by League & Tier */}
      {perfData && (perfData.by_league.length > 0 || perfData.by_tier.length > 0) && (
        <section className="grid grid-cols-1 gap-5 lg:grid-cols-2">
          <div className="space-y-3 rounded-[6px] border-2 border-[var(--border-strong)] bg-[#101218] p-4">
            <div className="telemetry-kicker">ATTRIBUTION BY LEAGUE</div>
            <div className="space-y-2">
              {perfData.by_league.map((row) => (
                <div
                  key={row.key}
                  className="flex items-center justify-between gap-2 rounded-[4px] border border-white/10 bg-[#06070A] px-3 py-2 font-mono text-xs tabular-nums"
                >
                  <span className="font-bold text-[var(--text-primary)]">{row.label}</span>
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
                        "font-bold",
                        row.pnl_units >= 0 ? "text-emerald-400" : "text-rose-400"
                      )}
                    >
                      {formatUnits(row.pnl_units, 2)}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="space-y-3 rounded-[6px] border-2 border-[var(--border-strong)] bg-[#101218] p-4">
            <div className="telemetry-kicker">ATTRIBUTION BY PORTFOLIO TIER</div>
            <div className="space-y-2">
              {perfData.by_tier.map((row) => (
                <div
                  key={row.key}
                  className="flex items-center justify-between gap-2 rounded-[4px] border border-white/10 bg-[#06070A] px-3 py-2 font-mono text-xs tabular-nums"
                >
                  <span className="font-bold text-[var(--text-primary)]">{row.label}</span>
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
                        "font-bold",
                        row.pnl_units >= 0 ? "text-emerald-400" : "text-rose-400"
                      )}
                    >
                      {formatUnits(row.pnl_units, 2)}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>
      )}

      {/* Settled Pick Ledger */}
      <section
        data-testid="settled-pick-ledger"
        className="space-y-4 rounded-[6px] border-2 border-[var(--border-strong)] bg-[#101218] p-4 sm:p-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="font-display text-2xl font-extrabold text-[var(--text-primary)]">
            Settled Pick Ledger
          </h2>

          <div className="inline-flex rounded-[4px] border border-[var(--border-hairline)] bg-[#06070A] p-0.5 font-mono text-[11px]">
            {(["all", "won", "lost", "push"] as const).map((status) => (
              <button
                key={status}
                type="button"
                onClick={() => setLedgerFilter(status)}
                className={cn(
                  "rounded-[3px] px-2.5 py-1 uppercase transition-colors",
                  ledgerFilter === status
                    ? "bg-[var(--accent-primary)] font-bold text-[var(--accent-ink)]"
                    : "text-[var(--text-muted)] hover:text-[var(--text-secondary)]"
                )}
              >
                {status}
              </button>
            ))}
          </div>
        </div>

        {filteredLedger.length === 0 ? (
          <div className="rounded bg-[#06070A] p-6 text-center font-mono text-xs text-[var(--text-muted)]">
            No settled picks match this filter.
          </div>
        ) : (
          <div className="telemetry-scrollbar overflow-x-auto">
            <table className="w-full min-w-[680px] border-collapse text-left">
              <thead>
                <tr className="border-b border-[var(--border-hairline)] font-mono text-[10px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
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
                      <div className="font-semibold text-[var(--text-primary)]">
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
      </section>
    </div>
  );
}
