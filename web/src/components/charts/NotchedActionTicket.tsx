"use client";

import React, { useMemo, useRef, useState } from "react";
import { AnimatePresence, m } from "motion/react";
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  FlaskConical,
  Minus,
  Plus,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import type {
  GameWeatherTelemetry,
  PortfolioEntry,
  PortfolioLegSummary,
} from "@contracts/types";
import {
  CONVICTION_META,
  PORTFOLIO_TIER_META,
  SPORT_META,
  ScrollDepthCard,
  TeamMonogramBadge,
  WeatherGaugeBadge,
  cn,
  formatAmericanOdds,
  formatBookShortCode,
  formatCurrency,
  formatGuardrailCap,
  formatPct,
  formatRosterStatus,
  formatUnits,
  getTeamPalette,
} from "@/design-system";

export type TelemetryLensId = "trend" | "distribution" | "calibration" | "books";

const LENS_TABS: readonly {
  id: TelemetryLensId;
  label: string;
  shortLabel: string;
}[] = [
  { id: "trend", label: "Trend", shortLabel: "Trend" },
  { id: "distribution", label: "Distribution", shortLabel: "Dist" },
  { id: "calibration", label: "Calibration", shortLabel: "Calib" },
  { id: "books", label: "Books", shortLabel: "Books" },
];

function americanToDecimalSafe(odds: number): number {
  if (!Number.isFinite(odds) || odds === 0) return 1.91;
  return odds > 0 ? 1 + odds / 100 : 1 + 100 / Math.abs(odds);
}

function probToAmericanSafe(prob: number): number {
  const p = Math.min(0.97, Math.max(0.03, prob));
  return p >= 0.5 ? Math.round((-p / (1 - p)) * 100) : Math.round(((1 - p) / p) * 100);
}

/** Standard normal CDF approximation (Abramowitz & Stegun). */
function normCdf(x: number): number {
  const sign = x < 0 ? -1 : 1;
  const ax = Math.abs(x) / Math.sqrt(2);
  const t = 1 / (1 + 0.3275911 * ax);
  const y =
    1 -
    (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t +
      0.254829592) *
      t) *
      Math.exp(-ax * ax);
  return 0.5 * (1 + sign * y);
}

/** Deterministic PRNG for reproducible L10 oscilloscope traces derived from leg mean/std. */
function seededRng(seedStr: string): () => number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < seedStr.length; i++) {
    h ^= seedStr.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return () => {
    h = (h + 0x6d2b79f5) | 0;
    let t = Math.imul(h ^ (h >>> 15), 1 | h);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface TelemetrySynth {
  mean: number;
  std: number;
  line: number;
  side: "over" | "under";
  l10Points: { label: string; value: number; isProj?: boolean }[];
  histBins: { label: string; center: number; probPct: number; zone: "hit" | "edge" | "miss" }[];
}

function buildLegTelemetry(
  entry: PortfolioEntry,
  primaryLeg: PortfolioLegSummary | undefined,
  nudgedLine: number
): TelemetrySynth {
  const handoffLeg = entry.quant_handoff.legs[0];
  const line = nudgedLine;
  const side: "over" | "under" =
    primaryLeg?.side === "under" || handoffLeg?.side === "under" ? "under" : "over";

  const baseMean =
    handoffLeg?.projected_mean ??
    (side === "over" ? line * 1.09 : Math.max(0.5, line * 0.91));
  const baseStd = Math.max(
    0.85,
    handoffLeg?.projected_std ?? Math.max(1.2, Math.abs(line) * 0.24)
  );

  // Synthesize realistic L10 game trace around projected mean/std
  const rng = seededRng(`${entry.entry_id}:${primaryLeg?.leg_id ?? "0"}`);
  const l10Points: { label: string; value: number; isProj?: boolean }[] = [];
  for (let i = 0; i < 9; i++) {
    const u1 = Math.max(1e-5, rng());
    const u2 = rng();
    const z = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
    const val = Math.max(0, baseMean + z * baseStd * 0.78);
    l10Points.push({
      label: `G${i + 1}`,
      value: Number(val.toFixed(1)),
    });
  }
  l10Points.push({
    label: "Proj",
    value: Number(baseMean.toFixed(1)),
    isProj: true,
  });

  // Build 11-bin outcome probability histogram centered on mean vs posted line
  const minVal = Math.max(0, Math.min(line, baseMean) - baseStd * 2.1);
  const maxVal = Math.max(line, baseMean) + baseStd * 2.1;
  const binCount = 11;
  const step = Math.max(0.25, (maxVal - minVal) / binCount);

  const histBins: TelemetrySynth["histBins"] = [];
  let sumProb = 0;
  const rawProbs: number[] = [];
  for (let i = 0; i < binCount; i++) {
    const lo = minVal + i * step;
    const hi = lo + step;
    const p = Math.max(
      0.004,
      normCdf((hi - baseMean) / baseStd) - normCdf((lo - baseMean) / baseStd)
    );
    rawProbs.push(p);
    sumProb += p;
  }

  for (let i = 0; i < binCount; i++) {
    const lo = minVal + i * step;
    const hi = lo + step;
    const center = (lo + hi) / 2;
    const probPct = (rawProbs[i]! / Math.max(sumProb, 1e-6)) * 100;
    const isNearLine = lo <= line && hi >= line;
    const isHit = side === "over" ? center > line : center < line;
    histBins.push({
      label: center >= 20 ? `${Math.round(center)}` : center.toFixed(1),
      center,
      probPct,
      zone: isNearLine ? "edge" : isHit ? "hit" : "miss",
    });
  }

  return { mean: baseMean, std: baseStd, line, side, l10Points, histBins };
}

export interface NotchedActionTicketProps {
  entry: PortfolioEntry;
  /** Override stake % (e.g. from live Portfolio Kelly sculptor). */
  stakePctOverride?: number;
  /** Override stake units (e.g. from live Portfolio Kelly sculptor). */
  stakeUnitsOverride?: number;
  /** Dollar value per 1U from global unit selector or bankroll. */
  unitDollars?: number;
  /** Optional explicit outdoor weather telemetry (strictly ignored on indoor/dome games). */
  weatherTelemetry?: GameWeatherTelemetry | null;
  venue?: string | null;
  onSimulate?: (entry: PortfolioEntry) => void;
  /** Optional compact density for Command Center sidebar vs full studio. */
  compact?: boolean;
  className?: string;
}

export function NotchedActionTicket({
  entry,
  stakePctOverride,
  stakeUnitsOverride,
  unitDollars = 100,
  weatherTelemetry = null,
  venue = null,
  onSimulate,
  compact = false,
  className,
}: NotchedActionTicketProps) {
  const [activeLens, setActiveLens] = useState<TelemetryLensId>("trend");
  const [lineDelta, setLineDelta] = useState(0);
  const [copied, setCopied] = useState(false);
  const [scrubIdx, setScrubIdx] = useState<number | null>(null);
  const touchStartXRef = useRef<number | null>(null);

  const primaryLeg = entry.legs[0];
  const isParlay = entry.legs.length > 1 || entry.bet_type === "parlay";
  const primaryTeam = getTeamPalette(primaryLeg?.team_abbr, entry.league_id);

  // Distinct team palettes for multi-team duotone top filament
  const uniqueTeamPalettes = useMemo(() => {
    const seen = new Set<string>();
    const list = [];
    for (const leg of entry.legs) {
      const p = getTeamPalette(leg.team_abbr, entry.league_id);
      if (!seen.has(p.abbr)) {
        seen.add(p.abbr);
        list.push(p);
      }
    }
    return list.length > 0 ? list : [primaryTeam];
  }, [entry.legs, entry.league_id, primaryTeam]);

  const duotoneGradient =
    uniqueTeamPalettes.length >= 2
      ? `linear-gradient(90deg, ${uniqueTeamPalettes[0]!.primary} 0%, ${uniqueTeamPalettes[1]!.primary} 100%)`
      : `linear-gradient(90deg, ${primaryTeam.primary} 0%, ${primaryTeam.secondary} 100%)`;

  const baseLine = primaryLeg?.line ?? entry.quant_handoff.legs[0]?.line ?? 0;
  const nudgedLine = Number(Math.max(0.5, baseLine + lineDelta).toFixed(1));
  const canNudge = primaryLeg !== undefined && primaryLeg.market_type !== "moneyline";

  // Live adjusted probability & EV when user taps -0.5 / +0.5 line nudger
  const livePricing = useMemo(() => {
    const baseProb = entry.correlated_prob;
    const decOdds = americanToDecimalSafe(entry.entry_american_odds);
    if (Math.abs(lineDelta) < 1e-6 || !primaryLeg) {
      return {
        prob: baseProb,
        evPct: entry.ev_pct,
        fairOdds: probToAmericanSafe(baseProb),
      };
    }
    const handoffStd = Math.max(
      0.85,
      entry.quant_handoff.legs[0]?.projected_std ?? Math.max(1.2, Math.abs(baseLine) * 0.24)
    );
    const sideSign = primaryLeg.side === "under" ? 1 : -1;
    // Shift probability smoothly by z-shift of the nudged line
    const probDelta = (sideSign * lineDelta) / (handoffStd * 2.35);
    const nextProb = Math.min(0.92, Math.max(0.04, baseProb + probDelta));
    const nextEvPct = (nextProb * decOdds - 1) * 100;
    return {
      prob: nextProb,
      evPct: nextEvPct,
      fairOdds: probToAmericanSafe(nextProb),
    };
  }, [baseLine, entry, lineDelta, primaryLeg]);

  const synth = useMemo(
    () => buildLegTelemetry(entry, primaryLeg, nudgedLine),
    [entry, primaryLeg, nudgedLine]
  );

  const stakeUnits = stakeUnitsOverride ?? entry.recommended_units;
  const stakePct = stakePctOverride ?? entry.recommended_stake_pct;
  const stakeDollars = stakeUnits * unitDollars;

  const tierMeta = PORTFOLIO_TIER_META[entry.tier];
  const convictionMeta = CONVICTION_META[entry.conviction_tier];
  const leagueMeta = SPORT_META[entry.league_id];

  const stepLens = (delta: number) => {
    const idx = LENS_TABS.findIndex((t) => t.id === activeLens);
    const next = LENS_TABS[(idx + delta + LENS_TABS.length) % LENS_TABS.length];
    if (next) setActiveLens(next.id);
  };

  const handleViewportTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    touchStartXRef.current = e.touches[0]?.clientX ?? null;
  };

  const handleViewportTouchEnd = (e: React.TouchEvent<HTMLDivElement>) => {
    const startX = touchStartXRef.current;
    const endX = e.changedTouches[0]?.clientX ?? null;
    touchStartXRef.current = null;
    if (startX === null || endX === null) return;
    const dx = endX - startX;
    if (Math.abs(dx) > 42) {
      stepLens(dx < 0 ? 1 : -1);
    }
  };

  const handleCopyTicket = () => {
    const legLines = entry.legs.map((leg, i) => {
      const displayLine = i === 0 && canNudge ? nudgedLine : leg.line;
      return `• ${leg.entity_name} (${leg.team_abbr}) — ${leg.side.toUpperCase()} ${displayLine} ${leg.stat_label} (${formatAmericanOdds(leg.odds_american)})`;
    });
    const text = [
      `TugDaddyIntel · ${leagueMeta.shortLabel} ${tierMeta.shortLabel}`,
      `${entry.title} (${entry.matchup_label})`,
      ...legLines,
      `Odds: ${formatAmericanOdds(entry.entry_american_odds)} | Fair: ${formatAmericanOdds(livePricing.fairOdds)} | EV: ${formatPct(livePricing.evPct, 1, true)} | Stake: ${formatUnits(stakeUnits, 2, false)} (${formatCurrency(stakeDollars, 0)})`,
    ].join("\n");

    if (typeof navigator !== "undefined" && navigator.clipboard) {
      void navigator.clipboard.writeText(text).catch(() => {});
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };

  // Multi-book quotes for primary leg (or synthesized view if unavailable)
  const multiBook = primaryLeg?.multi_book ?? null;

  // Build collision-free Oscilloscope geometry
  const oscGeometry = useMemo(() => {
    const W = 320;
    const H = 84;
    const padL = 8;
    const padR = 10;
    const padT = 10;
    const padB = 18;
    const vals = [...synth.l10Points.map((p) => p.value), synth.line];
    const minV = Math.min(...vals) * 0.88;
    const maxV = Math.max(...vals) * 1.1;
    const span = Math.max(0.5, maxV - minV);
    const xOf = (i: number) =>
      padL + (i / Math.max(1, synth.l10Points.length - 1)) * (W - padL - padR);
    const yOf = (v: number) =>
      padT + (1 - (v - minV) / span) * (H - padT - padB);

    const coords = synth.l10Points.map((p, i) => ({
      ...p,
      x: xOf(i),
      y: yOf(p.value),
    }));

    let linePath = `M ${coords[0]!.x.toFixed(1)} ${coords[0]!.y.toFixed(1)}`;
    for (let i = 0; i < coords.length - 1; i++) {
      const a = coords[i]!;
      const b = coords[i + 1]!;
      const mx = ((a.x + b.x) / 2).toFixed(1);
      linePath += ` C ${mx} ${a.y.toFixed(1)}, ${mx} ${b.y.toFixed(1)}, ${b.x.toFixed(1)} ${b.y.toFixed(1)}`;
    }
    const areaPath = `${linePath} L ${coords[coords.length - 1]!.x.toFixed(1)} ${H - padB} L ${coords[0]!.x.toFixed(1)} ${H - padB} Z`;
    const lineY = yOf(synth.line);
    const hitsOver = synth.l10Points
      .slice(0, 9)
      .filter((p) => (synth.side === "over" ? p.value > synth.line : p.value < synth.line))
      .length;

    return { W, H, padL, padR, padT, padB, coords, linePath, areaPath, lineY, hitsOver };
  }, [synth]);

  const activeScrubPt =
    scrubIdx !== null ? oscGeometry.coords[scrubIdx] ?? null : null;

  return (
    <ScrollDepthCard
      teamAbbr={primaryLeg?.team_abbr}
      leagueId={entry.league_id}
      className={className}
      data-testid={`notched-ticket-${entry.entry_id}`}
    >
      <article className="ticket-slip flex h-full flex-col justify-between">
        {/* Multi-Team Duotone Top Filament (3px sculptural stripe) */}
        <div
          aria-hidden="true"
          className="h-[3px] w-full"
          style={{ background: duotoneGradient }}
        />

        {/* TEAM-STAMPED DIRECTION B STUB HEADER */}
        <div
          className="px-4 py-3"
          style={{
            backgroundColor: primaryTeam.stubBg,
            color: primaryTeam.textOnStub,
          }}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <TeamMonogramBadge
                playerName={primaryLeg?.entity_name ?? entry.title}
                teamAbbr={primaryLeg?.team_abbr}
                leagueId={entry.league_id}
                size="sm"
                inverted
              />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 truncate font-mono text-[10px] font-bold uppercase tracking-wider opacity-85">
                  <span>{leagueMeta.shortLabel}</span>
                  <span>·</span>
                  <span>{tierMeta.shortLabel}</span>
                  <span>·</span>
                  <span className="truncate">{entry.matchup_label}</span>
                </div>
                <h3 className="mt-0.5 truncate font-display text-xl font-extrabold leading-none tracking-tight sm:text-2xl">
                  {entry.title}
                </h3>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-2">
              {/* Strictly hides indoor/dome weather badges */}
              <WeatherGaugeBadge
                leagueId={entry.league_id}
                telemetry={weatherTelemetry}
                venue={venue}
                riskScore={entry.weather_risk_score}
                compact
              />
              <div className="text-right font-mono leading-none tabular-nums">
                <div className="text-lg font-extrabold">
                  {formatAmericanOdds(entry.entry_american_odds)}
                </div>
                <div
                  className="mt-0.5 inline-flex items-center rounded-sm px-1.5 py-0.5 text-[10px] font-bold"
                  style={{
                    backgroundColor:
                      livePricing.evPct >= 0
                        ? "rgba(16, 185, 129, 0.24)"
                        : "rgba(244, 63, 94, 0.28)",
                    color: livePricing.evPct >= 0 ? "#A7F3D0" : "#FECDD3",
                  }}
                >
                  {formatPct(livePricing.evPct, 1, true)} EV
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* 2px Secondary-Color Pinstripe along Header Seam */}
        <div
          aria-hidden="true"
          className="h-[2px] w-full"
          style={{ backgroundColor: primaryTeam.secondary }}
        />

        {/* WARM EDITORIAL OFF-WHITE TICKET BODY */}
        <div className={cn("flex flex-1 flex-col justify-between gap-3", compact ? "p-3.5" : "p-4")}>
          {/* Explicit Legs List (ALWAYS lists every actual leg: Player · Market · Line · Odds) */}
          <div className="space-y-1.5" data-testid={`ticket-legs-${entry.entry_id}`}>
            <div className="flex items-center justify-between font-mono text-[10px] font-bold uppercase tracking-wider text-[var(--ticket-ink-muted)]">
              <span>
                {isParlay
                  ? `${entry.legs.length}-Leg Correlated Stack`
                  : "Primary Play Leg"}
              </span>
              <span className="inline-flex items-center gap-1 text-[var(--ticket-ink-soft)]">
                <ShieldCheck className="h-3 w-3 text-emerald-700" />
                {convictionMeta.label} · {Math.round(entry.conviction_score)}
              </span>
            </div>

            {entry.legs.map((leg, legIdx) => {
              const legTeam = getTeamPalette(leg.team_abbr, entry.league_id);
              const showLine = legIdx === 0 && canNudge ? nudgedLine : leg.line;
              return (
                <div
                  key={leg.leg_id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-[4px] border border-[var(--ticket-border)] bg-[var(--ticket-paper-card)] px-2.5 py-2"
                  style={{
                    borderLeftWidth: "3px",
                    borderLeftColor: legTeam.primary,
                  }}
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <TeamMonogramBadge
                      playerName={leg.entity_name}
                      teamAbbr={leg.team_abbr}
                      leagueId={entry.league_id}
                      size="xs"
                    />
                    <div className="min-w-0 leading-tight">
                      <div className="truncate font-sans text-xs font-bold text-[var(--ticket-ink)]">
                        {leg.entity_name}
                      </div>
                      <div className="truncate font-mono text-[11px] font-semibold text-[var(--ticket-ink-soft)] tabular-nums">
                        {leg.side.toUpperCase()} {showLine} {leg.stat_label}
                      </div>
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5 font-mono tabular-nums">
                    {/* Inline -0.5 / +0.5 Line Nudger on Primary Leg */}
                    {legIdx === 0 && canNudge && (
                      <div className="inline-flex items-center rounded-[4px] border border-[var(--ticket-border)] bg-[var(--ticket-paper-inset)]">
                        <button
                          type="button"
                          onClick={() => setLineDelta((d) => Number((d - 0.5).toFixed(1)))}
                          aria-label={`Nudge ${leg.entity_name} line down 0.5`}
                          className="px-1.5 py-0.5 text-[11px] font-bold text-[var(--ticket-ink)] hover:bg-black/10"
                        >
                          <Minus className="h-3 w-3" />
                        </button>
                        <span className="px-1 text-[10px] font-bold text-[var(--ticket-ink-soft)]">
                          {lineDelta === 0 ? "0.5" : lineDelta > 0 ? `+${lineDelta}` : lineDelta}
                        </span>
                        <button
                          type="button"
                          onClick={() => setLineDelta((d) => Number((d + 0.5).toFixed(1)))}
                          aria-label={`Nudge ${leg.entity_name} line up 0.5`}
                          className="px-1.5 py-0.5 text-[11px] font-bold text-[var(--ticket-ink)] hover:bg-black/10"
                        >
                          <Plus className="h-3 w-3" />
                        </button>
                      </div>
                    )}
                    {legIdx === 0 && lineDelta !== 0 && (
                      <button
                        type="button"
                        onClick={() => setLineDelta(0)}
                        aria-label="Reset line nudge"
                        className="rounded p-1 text-[var(--ticket-ink-muted)] hover:bg-black/10 hover:text-[var(--ticket-ink)]"
                      >
                        <RotateCcw className="h-3 w-3" />
                      </button>
                    )}

                    <span
                      className={cn(
                        "rounded-sm px-1.5 py-0.5 text-[10px] font-bold uppercase",
                        leg.roster_status === "ACTIVE_VERIFIED"
                          ? "bg-emerald-700/12 text-emerald-800"
                          : leg.roster_status === "QUESTIONABLE"
                            ? "bg-amber-600/15 text-amber-900"
                            : "bg-rose-700/15 text-rose-800"
                      )}
                    >
                      {formatRosterStatus(leg.roster_status)}
                    </span>

                    <span className="text-xs font-extrabold text-[var(--ticket-ink)]">
                      {formatAmericanOdds(leg.odds_american)}
                    </span>
                  </div>
                </div>
              );
            })}

            {/* Pairwise Correlation Lift Strip on Parlays */}
            {isParlay && (
              <div className="flex items-center justify-between rounded-[4px] bg-[#0C0C10] px-2.5 py-1.5 font-mono text-[11px] tabular-nums text-[#F4F1EA]">
                <span className="text-[#A8ADB8]">Gaussian Copula Lift</span>
                <span
                  className={cn(
                    "font-bold",
                    entry.correlation_lift_pct >= 0 ? "text-emerald-400" : "text-rose-400"
                  )}
                >
                  {formatPct(entry.correlation_lift_pct, 1, true)} (Ind{" "}
                  {formatPct(entry.independent_prob * 100, 1)} →{" "}
                  {formatPct(livePricing.prob * 100, 1)})
                </span>
              </div>
            )}
          </div>

          {/* Multi-Book Quote Chips (FD / DK / HR / MGM + BEST badge) */}
          {multiBook && multiBook.quotes.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              {multiBook.quotes.map((q) => (
                <span
                  key={q.book}
                  className={cn(
                    "inline-flex items-center gap-1 rounded-[4px] border px-2 py-0.5 font-mono text-[11px] tabular-nums",
                    q.is_best_price
                      ? "border-emerald-700 bg-emerald-700/12 font-bold text-emerald-900"
                      : "border-[var(--ticket-border)] bg-[var(--ticket-paper-inset)] text-[var(--ticket-ink-soft)]"
                  )}
                >
                  <span>{formatBookShortCode(q.book)}</span>
                  <span>{q.line}</span>
                  <span>({formatAmericanOdds(q.odds_american)})</span>
                  {q.is_best_price && (
                    <span className="rounded-sm bg-emerald-700 px-1 py-0.2 text-[9px] font-extrabold text-white">
                      BEST
                    </span>
                  )}
                </span>
              ))}
            </div>
          )}

          {/* EMBEDDED JET-BLACK 4-LENS TELEMETRY VIEWPORT (Tappable & Swipeable — Zero Whole-Card Drag!) */}
          <div
            className="ticket-viewport overflow-hidden touch-pan-y"
            onTouchStart={handleViewportTouchStart}
            onTouchEnd={handleViewportTouchEnd}
            data-testid={`ticket-telemetry-stage-${entry.entry_id}`}
          >
            {/* Lens Switcher Header + Left/Right Stepper */}
            <div className="flex items-center justify-between gap-1 border-b border-white/10 bg-white/[0.03] px-1.5 py-1.5 sm:px-2">
              <div className="flex min-w-0 items-center gap-0.5 sm:gap-1">
                {LENS_TABS.map((tab) => {
                  const active = activeLens === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setActiveLens(tab.id)}
                      className={cn(
                        "rounded-[3px] px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wider transition-colors whitespace-nowrap sm:px-2",
                        active
                          ? "bg-white text-[#090A0D]"
                          : "text-zinc-400 hover:text-white"
                      )}
                    >
                      <span className="sm:hidden">{tab.shortLabel}</span>
                      <span className="hidden sm:inline">{tab.label}</span>
                    </button>
                  );
                })}
              </div>

              <div className="flex shrink-0 items-center gap-0.5">
                <button
                  type="button"
                  onClick={() => stepLens(-1)}
                  aria-label="Previous telemetry lens"
                  className="rounded p-0.5 text-zinc-400 hover:bg-white/10 hover:text-white"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => stepLens(1)}
                  aria-label="Next telemetry lens"
                  className="rounded p-0.5 text-zinc-400 hover:bg-white/10 hover:text-white"
                >
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            {/* Active Lens Visualization Body */}
            <div className="p-2.5">
              <AnimatePresence mode="wait" initial={false}>
                {activeLens === "trend" && (
                  <m.div
                    key="trend"
                    initial={{ opacity: 0, x: 10 }}
                    animate={{ opacity: 1, x: 0 }}
                    exit={{ opacity: 0, x: -10 }}
                    transition={{ duration: 0.16 }}
                    className="space-y-1.5"
                  >
                    {/* Dedicated Non-Colliding Line & Scrub Readout Bar (Strictly OFF the waveform!) */}
                    <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[10px] tabular-nums">
                      <span className="inline-flex items-center gap-1.5 font-bold text-amber-300">
                        <span className="inline-block h-[2px] w-3 border-t-2 border-dashed border-amber-400" />
                        LINE {synth.line}
                      </span>
                      <span className="text-zinc-300">
                        {activeScrubPt ? (
                          <>
                            {activeScrubPt.label}:{" "}
                            <strong className="text-white">{activeScrubPt.value}</strong>
                          </>
                        ) : (
                          <>
                            L9 Hit:{" "}
                            <strong className="text-emerald-400">
                              {oscGeometry.hitsOver}/9
                            </strong>{" "}
                            · Proj <strong className="text-white">{synth.mean.toFixed(1)}</strong>
                          </>
                        )}
                      </span>
                    </div>

                    <svg
                      viewBox={`0 0 ${oscGeometry.W} ${oscGeometry.H}`}
                      className="block h-[84px] w-full overflow-visible"
                      onMouseLeave={() => setScrubIdx(null)}
                      role="img"
                      aria-label={`L10 oscilloscope sparkline versus line ${synth.line}`}
                    >
                      <defs>
                        <linearGradient
                          id={`ticket-osc-${entry.entry_id}`}
                          x1="0"
                          y1="0"
                          x2="0"
                          y2="1"
                        >
                          <stop offset="0%" stopColor={primaryTeam.primary} stopOpacity="0.38" />
                          <stop offset="100%" stopColor={primaryTeam.primary} stopOpacity="0.02" />
                        </linearGradient>
                      </defs>

                      <line
                        x1={oscGeometry.padL}
                        x2={oscGeometry.W - oscGeometry.padR}
                        y1={oscGeometry.H - oscGeometry.padB}
                        y2={oscGeometry.H - oscGeometry.padB}
                        stroke="rgba(255,255,255,0.12)"
                      />
                      <line
                        x1={oscGeometry.padL}
                        x2={oscGeometry.W - oscGeometry.padR}
                        y1={oscGeometry.lineY}
                        y2={oscGeometry.lineY}
                        stroke="#F59E0B"
                        strokeWidth={1.35}
                        strokeDasharray="4 3"
                      />
                      <path
                        d={oscGeometry.areaPath}
                        fill={`url(#ticket-osc-${entry.entry_id})`}
                      />
                      <path
                        d={oscGeometry.linePath}
                        fill="none"
                        stroke={primaryTeam.primary}
                        strokeWidth={2}
                      />

                      {oscGeometry.coords.map((pt, idx) => {
                        const hit =
                          synth.side === "over"
                            ? pt.value > synth.line
                            : pt.value < synth.line;
                        return (
                          <g
                            key={pt.label}
                            className="cursor-pointer"
                            onMouseEnter={() => setScrubIdx(idx)}
                            onClick={() => setScrubIdx(idx)}
                          >
                            <circle cx={pt.x} cy={pt.y} r={9} fill="transparent" />
                            <circle
                              cx={pt.x}
                              cy={pt.y}
                              r={pt.isProj ? 3.8 : 2.7}
                              fill={pt.isProj ? "#FFFFFF" : hit ? "#10B981" : "#F43F5E"}
                              stroke="#06070A"
                              strokeWidth={1.1}
                            />
                          </g>
                        );
                      })}

                      <text
                        x={oscGeometry.coords[0]!.x}
                        y={oscGeometry.H - 4}
                        fill="#7D8696"
                        fontSize={9.5}
                        className="font-mono"
                      >
                        G1
                      </text>
                      <text
                        x={oscGeometry.coords[4]!.x}
                        y={oscGeometry.H - 4}
                        textAnchor="middle"
                        fill="#7D8696"
                        fontSize={9.5}
                        className="font-mono"
                      >
                        G5
                      </text>
                      <text
                        x={oscGeometry.coords[oscGeometry.coords.length - 1]!.x}
                        y={oscGeometry.H - 4}
                        textAnchor="end"
                        fill="#F4F1EA"
                        fontSize={9.5}
                        fontWeight={700}
                        className="font-mono"
                      >
                        PROJ
                      </text>
                    </svg>
                  </m.div>
                )}

                {activeLens === "distribution" && (
                  <m.div
                    key="distribution"
                    initial={{ opacity: 0, x: 10 }}
                    animate={{ opacity: 1, x: 0 }}
                    exit={{ opacity: 0, x: -10 }}
                    transition={{ duration: 0.16 }}
                    className="space-y-1.5"
                  >
                    <div className="flex items-center justify-between font-mono text-[10px] tabular-nums">
                      <span className="text-zinc-400">Outcome Probability vs Line {synth.line}</span>
                      <span className="font-bold text-emerald-400">
                        Hit {formatPct(livePricing.prob * 100, 1)}
                      </span>
                    </div>
                    <div className="flex h-[84px] items-end gap-1 pt-2">
                      {synth.histBins.map((bin, idx) => {
                        const maxPct = Math.max(
                          ...synth.histBins.map((b) => b.probPct),
                          1
                        );
                        const hPct = Math.max(10, (bin.probPct / maxPct) * 100);
                        const barColor =
                          bin.zone === "hit"
                            ? "#10B981"
                            : bin.zone === "edge"
                              ? "#F59E0B"
                              : "#F43F5E";
                        return (
                          <div
                            key={`${bin.label}-${idx}`}
                            className="flex h-full flex-1 flex-col items-center justify-end gap-1"
                            title={`${bin.label}: ${bin.probPct.toFixed(1)}%`}
                          >
                            <div
                              className="w-full rounded-t-[2px] transition-all duration-300"
                              style={{
                                height: `${hPct.toFixed(1)}%`,
                                backgroundColor: barColor,
                                boxShadow:
                                  bin.zone === "hit"
                                    ? "0 0 10px -2px rgba(16,185,129,0.55)"
                                    : undefined,
                              }}
                            />
                            <span className="font-mono text-[8.5px] tabular-nums text-zinc-500">
                              {idx % 2 === 0 ? bin.label : ""}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  </m.div>
                )}

                {activeLens === "calibration" && (
                  <m.div
                    key="calibration"
                    initial={{ opacity: 0, x: 10 }}
                    animate={{ opacity: 1, x: 0 }}
                    exit={{ opacity: 0, x: -10 }}
                    transition={{ duration: 0.16 }}
                    className="space-y-2 font-mono text-[10px] tabular-nums"
                  >
                    {/* Raw -> Weibull -> Bayesian Waterfall */}
                    {primaryLeg && (
                      <div className="grid grid-cols-3 gap-1.5 text-center">
                        <div className="rounded bg-white/[0.05] px-2 py-1.5">
                          <div className="text-[9px] text-zinc-400">RAW MODEL</div>
                          <div className="mt-0.5 text-xs font-bold text-white">
                            {(primaryLeg.model_prob_raw * 100).toFixed(1)}%
                          </div>
                        </div>
                        <div className="rounded bg-white/[0.05] px-2 py-1.5">
                          <div className="text-[9px] text-zinc-400">WEIBULL SURV</div>
                          <div className="mt-0.5 text-xs font-bold text-amber-300">
                            {(primaryLeg.model_prob_surv * 100).toFixed(1)}%
                          </div>
                        </div>
                        <div className="rounded border border-emerald-500/35 bg-emerald-500/12 px-2 py-1.5">
                          <div className="text-[9px] text-emerald-300">BAYESIAN ADJ</div>
                          <div className="mt-0.5 text-xs font-bold text-emerald-400">
                            {(primaryLeg.model_prob * 100).toFixed(1)}%
                          </div>
                        </div>
                      </div>
                    )}

                    {/* 4-State Game Script Regimes */}
                    {entry.script_scenarios.length > 0 && (
                      <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
                        {entry.script_scenarios
                          .filter((s) => s.regime !== "baseline")
                          .slice(0, 4)
                          .map((sc) => (
                            <div
                              key={sc.regime}
                              className="rounded border border-white/10 bg-white/[0.03] px-2 py-1"
                            >
                              <div className="truncate text-[9px] text-zinc-400">
                                {sc.label}
                              </div>
                              <div
                                className={cn(
                                  "text-[11px] font-bold",
                                  sc.ev_pct >= 0 ? "text-emerald-400" : "text-rose-400"
                                )}
                              >
                                {formatPct(sc.ev_pct, 1, true)}
                              </div>
                            </div>
                          ))}
                      </div>
                    )}
                  </m.div>
                )}

                {activeLens === "books" && (
                  <m.div
                    key="books"
                    initial={{ opacity: 0, x: 10 }}
                    animate={{ opacity: 1, x: 0 }}
                    exit={{ opacity: 0, x: -10 }}
                    transition={{ duration: 0.16 }}
                    className="space-y-1.5 font-mono text-[11px] tabular-nums"
                  >
                    {multiBook && multiBook.quotes.length > 0 ? (
                      <>
                        <div className="grid grid-cols-2 gap-1.5">
                          {multiBook.quotes.map((q) => (
                            <div
                              key={q.book}
                              className={cn(
                                "flex items-center justify-between rounded border px-2 py-1",
                                q.is_best_price
                                  ? "border-emerald-500/45 bg-emerald-500/12 text-emerald-300"
                                  : "border-white/10 bg-white/[0.03] text-zinc-300"
                              )}
                            >
                              <span className="font-bold">{formatBookShortCode(q.book)}</span>
                              <span>
                                {q.line} ({formatAmericanOdds(q.odds_american)})
                              </span>
                            </div>
                          ))}
                        </div>
                        {multiBook.has_middle_window ? (
                          <div className="flex items-center gap-1.5 rounded border border-amber-400/35 bg-amber-500/10 px-2 py-1 text-[10px] text-amber-300">
                            <Sparkles className="h-3 w-3 shrink-0" />
                            <span className="truncate">{multiBook.middle_summary}</span>
                          </div>
                        ) : (
                          <div className="flex items-center justify-between text-[10px] text-zinc-400">
                            <span>Consensus No-Vig: {(multiBook.consensus_novig_prob * 100).toFixed(1)}%</span>
                            <span>Hold: {multiBook.synthetic_hold_pct.toFixed(1)}%</span>
                          </div>
                        )}
                      </>
                    ) : (
                      <div className="flex items-center justify-between py-3 text-xs text-zinc-400">
                        <span>No-Vig Implied</span>
                        <span className="font-bold text-white">
                          {formatPct(entry.book_implied_prob * 100, 1)} · Fair{" "}
                          {formatAmericanOdds(livePricing.fairOdds)}
                        </span>
                      </div>
                    )}
                  </m.div>
                )}
              </AnimatePresence>
            </div>
          </div>

          {/* Concise Quant Rationale */}
          <p className="line-clamp-2 text-xs leading-relaxed text-[var(--ticket-ink-soft)]">
            {lineDelta !== 0 && primaryLeg
              ? `Live line nudge (${lineDelta > 0 ? `+${lineDelta}` : lineDelta} on ${primaryLeg.entity_name} to ${nudgedLine}): est. joint hit ${formatPct(livePricing.prob * 100, 1)}, fair ${formatAmericanOdds(livePricing.fairOdds)}, ${formatPct(livePricing.evPct, 1, true)} EV.`
              : entry.rationale}
          </p>

          {/* Guardrail Caps (Clean Human-Readable Labels — ZERO raw enums!) */}
          {entry.guardrail_caps_applied.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {entry.guardrail_caps_applied.map((cap) => (
                <span
                  key={cap}
                  className="inline-flex items-center gap-1 rounded-[3px] border border-amber-700/35 bg-amber-500/15 px-1.5 py-0.5 font-mono text-[10px] font-bold text-amber-950"
                >
                  <ShieldAlert className="h-3 w-3 text-amber-800" />
                  {formatGuardrailCap(cap)}
                </span>
              ))}
            </div>
          )}

          {/* Sculpted Ticket Perforation & Semicircular Side Notches with 2px Secondary Pinstripe */}
          <div className="relative py-1">
            <div
              className="ticket-perforation"
              style={{ borderTopColor: primaryTeam.secondary }}
            >
              <span className="ticket-notch-l" />
              <span className="ticket-notch-r" />
            </div>
          </div>

          {/* Ticket Payout Stub + Copy / Quant Lab Actions */}
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-3 font-mono text-xs tabular-nums">
              <div>
                <span className="block text-[9px] font-bold uppercase text-[var(--ticket-ink-muted)]">
                  FAIR ODDS
                </span>
                <span className="font-extrabold text-[var(--ticket-ink)]">
                  {formatAmericanOdds(livePricing.fairOdds)}
                </span>
              </div>
              <div>
                <span className="block text-[9px] font-bold uppercase text-[var(--ticket-ink-muted)]">
                  WIN PROB
                </span>
                <span className="font-extrabold text-emerald-800">
                  {formatPct(livePricing.prob * 100, 1)}
                </span>
              </div>
              <div>
                <span className="block text-[9px] font-bold uppercase text-[var(--ticket-ink-muted)]">
                  STAKE ({stakePct.toFixed(1)}%)
                </span>
                <span className="font-extrabold text-[var(--ticket-ink)]">
                  {formatUnits(stakeUnits, 2, false)}{" "}
                  <span className="font-semibold text-[var(--ticket-ink-soft)]">
                    ({formatCurrency(stakeDollars, 0)})
                  </span>
                </span>
              </div>
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={handleCopyTicket}
                data-testid={`copy-ticket-${entry.entry_id}`}
                className="telemetry-focus inline-flex items-center gap-1 rounded-[4px] border border-[var(--ticket-border)] bg-[var(--ticket-paper-inset)] px-2.5 py-1.5 font-mono text-[11px] font-bold uppercase tracking-wider text-[var(--ticket-ink)] transition-colors hover:bg-[#DDD6C7]"
              >
                {copied ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-emerald-700" />
                    <span>Copied</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" />
                    <span>Copy</span>
                  </>
                )}
              </button>

              {onSimulate && (
                <button
                  type="button"
                  onClick={() => onSimulate(entry)}
                  data-testid={`simulate-edge-${entry.entry_id}`}
                  className="telemetry-focus inline-flex items-center gap-1 rounded-[4px] border border-[#0C0C10] bg-[#0C0C10] px-2.5 py-1.5 font-display text-xs font-extrabold uppercase tracking-wider text-[#F4F1EA] transition-colors hover:opacity-90"
                >
                  <FlaskConical className="h-3.5 w-3.5" style={{ color: primaryTeam.secondary }} />
                  <span>Quant Lab</span>
                </button>
              )}
            </div>
          </div>
        </div>
      </article>
    </ScrollDepthCard>
  );
}
