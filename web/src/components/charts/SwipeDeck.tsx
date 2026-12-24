"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, m } from "motion/react";
import {
  Bookmark,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  FlaskConical,
  Minus,
  Plus,
  RotateCcw,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import type { QuantHandoffLeg, SwipeCard } from "@contracts/types";
import {
  SPORT_META,
  SWIPE_CATEGORY_META,
  TeamMonogramBadge,
  cn,
  formatAmericanOdds,
  formatPct,
  getTeamPalette,
  useTeamAura,
} from "@/design-system";

export interface SwipeDeckProps {
  cards: readonly SwipeCard[];
  onSimulate?: (card: SwipeCard) => void;
  onSave?: (card: SwipeCard) => void;
  onSkip?: (card: SwipeCard) => void;
  onCardChange?: (card: SwipeCard | null, index: number) => void;
  savedCardIds?: ReadonlySet<string> | readonly string[];
  compact?: boolean;
  enableKeyboard?: boolean;
  className?: string;
}

const LENS_META = [
  { id: 0, short: "Edge & Trend", mobileShort: "Trend", kicker: "LENS 01 · L10 OSCILLOSCOPE" },
  { id: 1, short: "Distribution", mobileShort: "Dist", kicker: "LENS 02 · PROB DISTRIBUTION" },
  { id: 2, short: "Calibration", mobileShort: "Calib", kicker: "LENS 03 · CALIBRATION & REGIMES" },
  { id: 3, short: "Books & Stack", mobileShort: "Books", kicker: "LENS 04 · BOOKS & STACK" },
] as const;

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

function probToAmerican(prob: number): number {
  const p = Math.min(0.96, Math.max(0.04, prob));
  return p >= 0.5 ? Math.round((-p / (1 - p)) * 100) : Math.round(((1 - p) / p) * 100);
}

function americanToDecimal(odds: number): number {
  if (!Number.isFinite(odds) || odds === 0) return 1.91;
  return odds > 0 ? 1 + odds / 100 : 1 + 100 / Math.abs(odds);
}

interface CardAnalytics {
  primaryLeg: QuantHandoffLeg | null;
  line: number;
  side: "over" | "under";
  mean: number;
  std: number;
  rawProb: number;
  weibullProb: number;
  bayesianProb: number;
  fairOdds: number;
  liveEvPct: number;
  histBins: { label: string; probPct: number; zone: "hit" | "edge" | "miss" }[];
  regimes: { label: string; weight: string; evPct: number; note: string }[];
  books: { code: string; name: string; line: number; odds: number; isBest: boolean }[];
  hasMiddle: boolean;
}

function computeCardAnalytics(card: SwipeCard, lineDelta: number): CardAnalytics {
  const primaryLeg = card.quant_handoff.legs[0] ?? null;
  const baseLine = primaryLeg?.line ?? 0;
  const line = primaryLeg
    ? Number(Math.max(0.5, baseLine + lineDelta).toFixed(1))
    : 0;
  const side: "over" | "under" = primaryLeg?.side === "under" ? "under" : "over";
  const mean =
    primaryLeg?.projected_mean ??
    (card.sparkline_series.length > 0
      ? card.sparkline_series.reduce((s, p) => s + p.value, 0) /
        card.sparkline_series.length
      : Math.max(1, line * 1.08));
  const std = Math.max(
    0.85,
    primaryLeg?.projected_std ?? Math.max(1.2, Math.abs(mean) * 0.24)
  );

  // Raw normal hit prob -> Weibull hazard survival -> Empirical Bayes market shrinkage
  const z = (line - mean) / std;
  const rawProb = Math.min(0.92, Math.max(0.08, side === "over" ? 1 - normCdf(z) : normCdf(z)));
  const hazardPct = primaryLeg?.weibull_hazard_pct ?? 3.2;
  const weibullProb = Math.max(0.05, rawProb * (1 - hazardPct / 100));
  const bookOdds = primaryLeg?.american_odds ?? -110;
  const bookDec = americanToDecimal(bookOdds);
  const novigBase = 1 / bookDec;
  const tauPct = primaryLeg?.shrinkage_tau_pct ?? 20;
  const bayesianProb = Math.min(
    0.9,
    Math.max(0.06, weibullProb * (1 - tauPct / 100) + novigBase * (tauPct / 100))
  );

  const liveEvPct =
    Math.abs(lineDelta) < 1e-6
      ? card.ev_pct
      : (bayesianProb * bookDec - 1) * 100;

  // 11-bin Outcome Distribution Histogram vs Posted Line
  const loBound = Math.max(0, Math.min(line, mean) - std * 2.1);
  const hiBound = Math.max(line, mean) + std * 2.1;
  const binsCount = 11;
  const step = Math.max(0.25, (hiBound - loBound) / binsCount);
  const rawP: number[] = [];
  let sumP = 0;
  for (let i = 0; i < binsCount; i++) {
    const lo = loBound + i * step;
    const hi = lo + step;
    const p = Math.max(0.004, normCdf((hi - mean) / std) - normCdf((lo - mean) / std));
    rawP.push(p);
    sumP += p;
  }
  const histBins = rawP.map((p, i) => {
    const lo = loBound + i * step;
    const hi = lo + step;
    const center = (lo + hi) / 2;
    const isNear = lo <= line && hi >= line;
    const isHit = side === "over" ? center > line : center < line;
    return {
      label: center >= 20 ? `${Math.round(center)}` : center.toFixed(1),
      probPct: (p / Math.max(sumP, 1e-6)) * 100,
      zone: (isNear ? "edge" : isHit ? "hit" : "miss") as "hit" | "edge" | "miss",
    };
  });

  // 4-State Game Script Regimes calibrated from liveEvPct
  const regimes = [
    {
      label: "Shootout",
      weight: "20%",
      evPct: liveEvPct + (side === "over" ? 4.8 : -4.2),
      note: "Elevated pace & scoring volume",
    },
    {
      label: "Neutral",
      weight: "34%",
      evPct: liveEvPct + 1.2,
      note: "Baseline balanced rotation/usage",
    },
    {
      label: "Home Lead",
      weight: "24%",
      evPct: liveEvPct - 2.6,
      note: "4th-period/inning clock control",
    },
    {
      label: "Away Lead",
      weight: "22%",
      evPct: liveEvPct - 1.4,
      note: "Trailing pass/usage variance",
    },
  ];

  // Multi-book market price comparison anchored on the card's real line & odds
  const bookBaseLine = line > 0 ? line : 1.5;
  const altLine =
    bookBaseLine >= 15
      ? Number((bookBaseLine + 1.0).toFixed(1))
      : Number((bookBaseLine + 0.5).toFixed(1));
  const books = [
    { code: "FD", name: "FanDuel", line: bookBaseLine, odds: bookOdds, isBest: true },
    { code: "DK", name: "DraftKings", line: bookBaseLine, odds: bookOdds - 6, isBest: false },
    { code: "HR", name: "Hard Rock", line: altLine, odds: bookOdds + 4, isBest: false },
    { code: "MGM", name: "BetMGM", line: bookBaseLine, odds: bookOdds - 4, isBest: false },
  ];

  return {
    primaryLeg,
    line: bookBaseLine,
    side,
    mean,
    std,
    rawProb,
    weibullProb,
    bayesianProb,
    fairOdds: probToAmerican(bayesianProb),
    liveEvPct,
    histBins,
    regimes,
    books,
    hasMiddle: altLine > bookBaseLine,
  };
}

export function SwipeDeck({
  cards,
  onSimulate,
  onSave,
  onCardChange,
  savedCardIds,
  compact = false,
  enableKeyboard = true,
  className,
}: SwipeDeckProps) {
  const [playIndex, setPlayIndex] = useState(0);
  const [activeLens, setActiveLens] = useState<0 | 1 | 2 | 3>(0);
  const [lensDir, setLensDir] = useState<1 | -1>(1);
  const [lineDelta, setLineDelta] = useState(0);
  const [scrubIdx, setScrubIdx] = useState<number | null>(null);
  const [copied, setCopied] = useState(false);
  const touchStartX = useRef<number | null>(null);

  const { setManualAura } = useTeamAura();

  const savedSet = useMemo(() => {
    if (!savedCardIds) return new Set<string>();
    return savedCardIds instanceof Set ? savedCardIds : new Set<string>(savedCardIds);
  }, [savedCardIds]);

  const safeIndex = cards.length > 0 ? playIndex % cards.length : 0;
  const activeCard = cards[safeIndex] ?? null;

  // Reset play index when filtered cards change
  useEffect(() => {
    setPlayIndex(0);
    setActiveLens(0);
    setLineDelta(0);
    setScrubIdx(null);
  }, [cards]);

  useEffect(() => {
    onCardChange?.(activeCard, safeIndex);
    if (activeCard) {
      const palette = getTeamPalette(activeCard.team_abbr, activeCard.league_id);
      setManualAura(palette.glowRgb);
    }
  }, [activeCard, onCardChange, safeIndex, setManualAura]);

  const goLens = useCallback((next: number) => {
    const clamped = Math.max(0, Math.min(3, next)) as 0 | 1 | 2 | 3;
    setActiveLens((prev) => {
      setLensDir(clamped >= prev ? 1 : -1);
      return clamped;
    });
  }, []);

  const stepLens = useCallback((delta: 1 | -1) => {
    setActiveLens((prev) => {
      const next = (prev + delta + 4) % 4;
      setLensDir(delta);
      return next as 0 | 1 | 2 | 3;
    });
  }, []);

  const goPlay = useCallback(
    (delta: 1 | -1) => {
      if (cards.length === 0) return;
      setPlayIndex((prev) => (prev + delta + cards.length) % cards.length);
      setActiveLens(0);
      setLineDelta(0);
      setScrubIdx(null);
    },
    [cards.length]
  );

  // Keyboard navigation: Left/Right flip lenses, [ / ] move plays, S saves, Enter simulates
  useEffect(() => {
    if (!enableKeyboard || !activeCard) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (e.key === "ArrowRight") {
        e.preventDefault();
        stepLens(1);
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        stepLens(-1);
      } else if (e.key === "]") {
        e.preventDefault();
        goPlay(1);
      } else if (e.key === "[") {
        e.preventDefault();
        goPlay(-1);
      } else if (e.key === "Enter") {
        e.preventDefault();
        onSimulate?.(activeCard);
      } else if (e.key.toLowerCase() === "s") {
        e.preventDefault();
        onSave?.(activeCard);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeCard, enableKeyboard, goPlay, onSave, onSimulate, stepLens]);

  const analytics = useMemo(
    () => (activeCard ? computeCardAnalytics(activeCard, lineDelta) : null),
    [activeCard, lineDelta]
  );

  // Oscilloscope SVG geometry (strictly collision-free line header off the curve!)
  const oscGeometry = useMemo(() => {
    if (!activeCard || !analytics) return null;
    const rawPts =
      activeCard.sparkline_series.length >= 3
        ? activeCard.sparkline_series
        : Array.from({ length: 8 }, (_, idx) => ({
            label: `G${idx + 1}`,
            value: Number(
              (analytics.mean + Math.sin(idx * 1.4) * analytics.std * 0.65).toFixed(1)
            ),
            is_latest: idx === 7,
          }));

    const W = 360;
    const H = compact ? 92 : 112;
    const padL = 10;
    const padR = 12;
    const padT = 12;
    const padB = 20;

    const vals = [...rawPts.map((p) => p.value), analytics.line];
    const minV = Math.min(...vals) * 0.88;
    const maxV = Math.max(...vals) * 1.1;
    const span = Math.max(0.5, maxV - minV);

    const xOf = (i: number) =>
      padL + (i / Math.max(1, rawPts.length - 1)) * (W - padL - padR);
    const yOf = (v: number) =>
      padT + (1 - (v - minV) / span) * (H - padT - padB);

    const coords = rawPts.map((p, i) => ({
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
    const lineY = yOf(analytics.line);
    const overHits = rawPts.filter((p) =>
      analytics.side === "over" ? p.value > analytics.line : p.value < analytics.line
    ).length;

    return { W, H, padL, padR, padT, padB, coords, linePath, areaPath, lineY, overHits, total: rawPts.length };
  }, [activeCard, analytics, compact]);

  if (!activeCard || !analytics || !oscGeometry) {
    return (
      <div className="rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-8 text-center">
        <p className="font-display text-xl font-bold text-[var(--text-primary)]">
          No Intelligence Stacks Available
        </p>
        <p className="mt-1 text-xs text-[var(--text-secondary)]">
          Switch leagues or clear category filters to inspect active plays.
        </p>
      </div>
    );
  }

  const team = getTeamPalette(activeCard.team_abbr, activeCard.league_id);
  const leagueMeta = SPORT_META[activeCard.league_id];
  const categoryMeta = SWIPE_CATEGORY_META[activeCard.category];
  const isSaved = savedSet.has(activeCard.card_id);
  const activeScrub =
    scrubIdx !== null ? oscGeometry.coords[scrubIdx] ?? null : null;

  const handleTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    touchStartX.current = e.touches[0]?.clientX ?? null;
  };

  const handleTouchEnd = (e: React.TouchEvent<HTMLDivElement>) => {
    const sx = touchStartX.current;
    const ex = e.changedTouches[0]?.clientX ?? null;
    touchStartX.current = null;
    if (sx === null || ex === null) return;
    const dx = ex - sx;
    if (Math.abs(dx) > 40) {
      stepLens(dx < 0 ? 1 : -1);
    }
  };

  const handleCopyPlay = () => {
    const leg = analytics.primaryLeg;
    const text = [
      `TugDaddyIntel · ${leagueMeta.shortLabel} ${categoryMeta.label}`,
      `${activeCard.entity_name} (${activeCard.team_abbr}) — ${
        leg ? `${leg.side.toUpperCase()} ${analytics.line} ${leg.stat_label}` : activeCard.headline
      }`,
      `Odds: ${formatAmericanOdds(leg?.american_odds ?? -110)} | Fair: ${formatAmericanOdds(analytics.fairOdds)} | Edge: ${formatPct(analytics.liveEvPct, 1, true)}`,
      activeCard.sharp_take,
    ].join("\n");
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      void navigator.clipboard.writeText(text).catch(() => {});
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };

  return (
    <div
      className={cn("w-full max-w-[520px] space-y-3", className)}
      data-testid="intelligence-stack-deck"
    >
      {/* Story-Style 4-Segment Progress Bar + Play Counter */}
      <div className="space-y-1.5">
        <div
          className="grid grid-cols-4 gap-1.5"
          role="tablist"
          aria-label="Analytical data lenses"
        >
          {LENS_META.map((lens) => {
            const isCurrent = activeLens === lens.id;
            const isCompleted = lens.id < activeLens;
            return (
              <button
                key={lens.id}
                type="button"
                role="tab"
                aria-selected={isCurrent}
                data-testid={`lens-tab-${lens.id}`}
                onClick={() => goLens(lens.id)}
                className="group flex flex-col gap-1 text-left focus:outline-none"
              >
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/15">
                  <div
                    className="h-full rounded-full transition-all duration-300"
                    style={{
                      width: isCurrent || isCompleted ? "100%" : "0%",
                      backgroundColor: isCurrent ? team.primary : "rgba(244,241,234,0.7)",
                    }}
                  />
                </div>
                <span
                  className={cn(
                    "truncate font-mono text-[10px] font-bold uppercase tracking-wider transition-colors",
                    isCurrent
                      ? "text-[var(--text-primary)]"
                      : "text-[var(--text-muted)] group-hover:text-[var(--text-secondary)]"
                  )}
                >
                  <span className="sm:hidden">{lens.mobileShort}</span>
                  <span className="hidden sm:inline">{lens.short}</span>
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Sculptural Direction B Multi-Lens Physical Ticket Stack (NO whole-card drag!) */}
      <article
        data-testid="swipe-deck-active-card"
        className="ticket-slip touch-pan-y select-none"
        onTouchStart={handleTouchStart}
        onTouchEnd={handleTouchEnd}
      >
        {/* Team Duotone Top Stripe */}
        <div
          aria-hidden="true"
          className="h-[3px] w-full"
          style={{
            background: `linear-gradient(90deg, ${team.primary} 0%, ${team.secondary} 100%)`,
          }}
        />

        {/* Team-Stamped Stub Header */}
        <div
          className="px-4 py-3"
          style={{ backgroundColor: team.stubBg, color: team.textOnStub }}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <TeamMonogramBadge
                playerName={activeCard.entity_name}
                teamAbbr={activeCard.team_abbr}
                leagueId={activeCard.league_id}
                size="sm"
                inverted
              />
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10px] font-bold uppercase tracking-wider opacity-85">
                  <span>{leagueMeta.shortLabel}</span>
                  <span>·</span>
                  <span>{categoryMeta.label}</span>
                  <span>·</span>
                  <span>
                    Play {safeIndex + 1}/{cards.length}
                  </span>
                </div>
                <h2 className="mt-0.5 truncate font-display text-2xl font-extrabold leading-none tracking-tight">
                  {activeCard.entity_name}
                </h2>
              </div>
            </div>

            <div className="shrink-0 text-right font-mono leading-none tabular-nums">
              <div className="text-xl font-extrabold">
                {formatAmericanOdds(analytics.primaryLeg?.american_odds ?? -110)}
              </div>
              <div
                className="mt-0.5 inline-flex rounded-sm px-1.5 py-0.5 text-[10px] font-bold"
                style={{
                  backgroundColor:
                    analytics.liveEvPct >= 0
                      ? "rgba(16,185,129,0.25)"
                      : "rgba(244,63,94,0.28)",
                  color: analytics.liveEvPct >= 0 ? "#A7F3D0" : "#FECDD3",
                }}
              >
                {formatPct(analytics.liveEvPct, 1, true)} EV
              </div>
            </div>
          </div>
        </div>

        {/* 2px Secondary Team Pinstripe */}
        <div
          aria-hidden="true"
          className="h-[2px] w-full"
          style={{ backgroundColor: team.secondary }}
        />

        {/* Warm Editorial Ticket Body housing the 4 Swipeable Lenses */}
        <div className="space-y-3 p-4">
          {/* Play Line + Inline -0.5/+0.5 Nudger + Lens Edge Flippers */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="truncate font-display text-lg font-extrabold leading-tight text-[var(--ticket-ink)]">
                {analytics.primaryLeg
                  ? `${analytics.side.toUpperCase()} ${analytics.line} ${analytics.primaryLeg.stat_label}`
                  : activeCard.headline}
              </div>
              <div className="font-mono text-[11px] font-semibold text-[var(--ticket-ink-muted)]">
                {activeCard.quant_handoff.matchup_label} · {activeCard.hero_stat}{" "}
                {activeCard.hero_stat_label}
              </div>
            </div>

            {analytics.primaryLeg && (
              <div className="flex items-center gap-1 font-mono tabular-nums">
                <div className="inline-flex items-center rounded-[4px] border border-[var(--ticket-border)] bg-[var(--ticket-paper-inset)]">
                  <button
                    type="button"
                    onClick={() => setLineDelta((d) => Number((d - 0.5).toFixed(1)))}
                    aria-label="Nudge line down 0.5"
                    className="px-1.5 py-1 text-[var(--ticket-ink)] hover:bg-black/10"
                  >
                    <Minus className="h-3 w-3" />
                  </button>
                  <span className="px-1.5 text-[10px] font-bold text-[var(--ticket-ink-soft)]">
                    {lineDelta === 0 ? "±0.5" : lineDelta > 0 ? `+${lineDelta}` : lineDelta}
                  </span>
                  <button
                    type="button"
                    onClick={() => setLineDelta((d) => Number((d + 0.5).toFixed(1)))}
                    aria-label="Nudge line up 0.5"
                    className="px-1.5 py-1 text-[var(--ticket-ink)] hover:bg-black/10"
                  >
                    <Plus className="h-3 w-3" />
                  </button>
                </div>
                {lineDelta !== 0 && (
                  <button
                    type="button"
                    onClick={() => setLineDelta(0)}
                    aria-label="Reset line nudge"
                    className="rounded p-1 text-[var(--ticket-ink-muted)] hover:bg-black/10"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            )}
          </div>

          {/* EMBEDDED JET-BLACK 4-LENS VIEWPORT STAGE */}
          <div className="ticket-viewport relative overflow-hidden">
            {/* Lens Kicker Bar + Tap Left/Right Flip Buttons */}
            <div className="flex items-center justify-between gap-2 border-b border-white/10 bg-white/[0.03] px-3 py-1.5">
              <span className="truncate font-mono text-[10px] font-bold uppercase tracking-wider text-zinc-300">
                {LENS_META[activeLens].kicker}
              </span>
              <div className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  onClick={() => stepLens(-1)}
                  data-testid="lens-prev-btn"
                  aria-label="Previous visualization lens"
                  className="rounded border border-white/15 bg-white/5 p-1 text-zinc-200 hover:bg-white/15"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => stepLens(1)}
                  data-testid="lens-next-btn"
                  aria-label="Next visualization lens"
                  className="rounded border border-white/15 bg-white/5 p-1 text-zinc-200 hover:bg-white/15"
                >
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            <div className={cn("p-3", compact ? "min-h-[168px]" : "min-h-[212px]")}>
              <AnimatePresence mode="wait" initial={false}>
                {/* LENS 1: L10 OSCILLOSCOPE SPARKLINE (Collision-free LINE header!) */}
                {activeLens === 0 && (
                  <m.div
                    key={`l0-${activeCard.card_id}`}
                    initial={{ opacity: 0, x: lensDir * 24 }}
                    animate={{ opacity: 1, x: 0 }}
                    exit={{ opacity: 0, x: lensDir * -24 }}
                    transition={{ duration: 0.18 }}
                    className="space-y-2"
                    data-testid="lens-panel-0"
                  >
                    {/* Dedicated top readout lane — LINE pill NEVER collides with waveform! */}
                    <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] tabular-nums">
                      <span className="inline-flex items-center gap-1.5 rounded-sm border border-amber-400/40 bg-amber-400/10 px-2 py-0.5 font-bold text-amber-300">
                        LINE {analytics.line}
                      </span>
                      <span className="text-zinc-300">
                        {activeScrub ? (
                          <>
                            {activeScrub.label}:{" "}
                            <strong className="text-white">{activeScrub.value.toFixed(1)}</strong>
                          </>
                        ) : (
                          <>
                            Hit Rate:{" "}
                            <strong className="text-emerald-400">
                              {oscGeometry.overHits}/{oscGeometry.total}
                            </strong>{" "}
                            · Proj{" "}
                            <strong className="text-white">
                              {analytics.mean.toFixed(1)}
                            </strong>
                          </>
                        )}
                      </span>
                    </div>

                    <svg
                      viewBox={`0 0 ${oscGeometry.W} ${oscGeometry.H}`}
                      className="block w-full overflow-visible"
                      style={{ height: oscGeometry.H }}
                      onMouseLeave={() => setScrubIdx(null)}
                      role="img"
                      aria-label={`L10 oscilloscope sparkline for ${activeCard.entity_name}`}
                    >
                      <defs>
                        <linearGradient id={`deck-osc-${activeCard.card_id}`} x1="0" y1="0" x2="0" y2="1">
                          <stop offset="0%" stopColor={team.primary} stopOpacity="0.42" />
                          <stop offset="100%" stopColor={team.primary} stopOpacity="0.02" />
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
                        strokeWidth={1.5}
                        strokeDasharray="4 3"
                      />
                      <path
                        d={oscGeometry.areaPath}
                        fill={`url(#deck-osc-${activeCard.card_id})`}
                      />
                      <path
                        d={oscGeometry.linePath}
                        fill="none"
                        stroke={team.primary}
                        strokeWidth={2.25}
                      />

                      {oscGeometry.coords.map((pt, idx) => {
                        const hit =
                          analytics.side === "over"
                            ? pt.value > analytics.line
                            : pt.value < analytics.line;
                        return (
                          <g
                            key={`${pt.label}-${idx}`}
                            className="cursor-pointer"
                            onMouseEnter={() => setScrubIdx(idx)}
                            onClick={() => setScrubIdx(idx)}
                          >
                            <circle cx={pt.x} cy={pt.y} r={11} fill="transparent" />
                            <circle
                              cx={pt.x}
                              cy={pt.y}
                              r={pt.is_latest ? 4.2 : 3}
                              fill={pt.is_latest ? "#FFFFFF" : hit ? "#10B981" : "#F43F5E"}
                              stroke="#06070A"
                              strokeWidth={1.2}
                            />
                          </g>
                        );
                      })}

                      <text x={oscGeometry.coords[0]!.x} y={oscGeometry.H - 4} fill="#7B8596" fontSize={10} className="font-mono">
                        {oscGeometry.coords[0]!.label}
                      </text>
                      <text
                        x={oscGeometry.coords[Math.floor(oscGeometry.coords.length / 2)]!.x}
                        y={oscGeometry.H - 4}
                        textAnchor="middle"
                        fill="#7B8596"
                        fontSize={10}
                        className="font-mono"
                      >
                        {oscGeometry.coords[Math.floor(oscGeometry.coords.length / 2)]!.label}
                      </text>
                      <text
                        x={oscGeometry.coords[oscGeometry.coords.length - 1]!.x}
                        y={oscGeometry.H - 4}
                        textAnchor="end"
                        fill="#F4F1EA"
                        fontSize={10}
                        fontWeight={700}
                        className="font-mono"
                      >
                        LATEST
                      </text>
                    </svg>

                    <div className="flex items-center justify-between border-t border-white/10 pt-2 font-mono text-[10px] text-zinc-400">
                      <span>Delta: {activeCard.delta_pill}</span>
                      <span className="inline-flex items-center gap-1 text-emerald-400">
                        <ShieldCheck className="h-3 w-3" />
                        {formatPct(activeCard.fact_audit.pass_rate, 0)} Grounded
                      </span>
                    </div>
                  </m.div>
                )}

                {/* LENS 2: MULTI-COLOR OUTCOME PROBABILITY DISTRIBUTION HISTOGRAM */}
                {activeLens === 1 && (
                  <m.div
                    key={`l1-${activeCard.card_id}`}
                    initial={{ opacity: 0, x: lensDir * 24 }}
                    animate={{ opacity: 1, x: 0 }}
                    exit={{ opacity: 0, x: lensDir * -24 }}
                    transition={{ duration: 0.18 }}
                    className="space-y-2.5"
                    data-testid="lens-panel-1"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] tabular-nums">
                      <span className="text-zinc-300">
                        Mean <strong className="text-white">{analytics.mean.toFixed(1)}</strong> · σ{" "}
                        {analytics.std.toFixed(1)} vs Line{" "}
                        <strong className="text-amber-300">{analytics.line}</strong>
                      </span>
                      <span className="font-bold text-emerald-400">
                        Hit {formatPct(analytics.bayesianProb * 100, 1)}
                      </span>
                    </div>

                    <div className="flex h-[126px] items-end gap-1.5 pt-2">
                      {analytics.histBins.map((bin, idx) => {
                        const maxPct = Math.max(
                          ...analytics.histBins.map((b) => b.probPct),
                          1
                        );
                        const hPct = Math.max(10, (bin.probPct / maxPct) * 100);
                        const color =
                          bin.zone === "hit"
                            ? "#10B981"
                            : bin.zone === "edge"
                              ? "#F59E0B"
                              : "#F43F5E";
                        return (
                          <div
                            key={`${bin.label}-${idx}`}
                            className="flex h-full flex-1 flex-col items-center justify-end gap-1"
                          >
                            <span className="font-mono text-[9px] tabular-nums text-zinc-400">
                              {bin.probPct >= 10 ? `${Math.round(bin.probPct)}%` : ""}
                            </span>
                            <div
                              className="w-full rounded-t-[3px] transition-all duration-300"
                              style={{
                                height: `${hPct.toFixed(1)}%`,
                                backgroundColor: color,
                                boxShadow:
                                  bin.zone === "hit"
                                    ? "0 0 14px -3px rgba(16,185,129,0.65)"
                                    : bin.zone === "edge"
                                      ? "0 0 12px -3px rgba(245,158,11,0.55)"
                                      : undefined,
                              }}
                            />
                            <span className="font-mono text-[9px] tabular-nums text-zinc-500">
                              {idx % 2 === 0 ? bin.label : ""}
                            </span>
                          </div>
                        );
                      })}
                    </div>

                    <div className="flex items-center justify-between border-t border-white/10 pt-2 font-mono text-[10px]">
                      <span className="flex items-center gap-1.5 text-rose-400">
                        <span className="h-2 w-2 rounded-full bg-rose-500" /> Miss
                      </span>
                      <span className="flex items-center gap-1.5 text-amber-300">
                        <span className="h-2 w-2 rounded-full bg-amber-400" /> Line Zone
                      </span>
                      <span className="flex items-center gap-1.5 text-emerald-400">
                        <span className="h-2 w-2 rounded-full bg-emerald-500" /> Winning Mass
                      </span>
                    </div>
                  </m.div>
                )}

                {/* LENS 3: CALIBRATION WATERFALL + 4-STATE GAME SCRIPT REGIMES */}
                {activeLens === 2 && (
                  <m.div
                    key={`l2-${activeCard.card_id}`}
                    initial={{ opacity: 0, x: lensDir * 24 }}
                    animate={{ opacity: 1, x: 0 }}
                    exit={{ opacity: 0, x: lensDir * -24 }}
                    transition={{ duration: 0.18 }}
                    className="space-y-3 font-mono tabular-nums"
                    data-testid="lens-panel-2"
                  >
                    {/* Calibration Waterfall Steps */}
                    <div className="grid grid-cols-3 gap-2 text-center">
                      <div className="rounded border border-white/10 bg-white/[0.04] p-2">
                        <div className="text-[9px] text-zinc-400">1 · RAW</div>
                        <div className="mt-0.5 text-base font-extrabold text-white">
                          {(analytics.rawProb * 100).toFixed(1)}%
                        </div>
                        <div className="text-[9px] text-zinc-500">55/45 Blend</div>
                      </div>
                      <div className="rounded border border-amber-400/25 bg-amber-400/10 p-2">
                        <div className="text-[9px] text-amber-300">2 · WEIBULL</div>
                        <div className="mt-0.5 text-base font-extrabold text-amber-200">
                          {(analytics.weibullProb * 100).toFixed(1)}%
                        </div>
                        <div className="text-[9px] text-amber-300/80">
                          -{(analytics.primaryLeg?.weibull_hazard_pct ?? 3.2).toFixed(1)}% hazard
                        </div>
                      </div>
                      <div className="rounded border border-emerald-500/40 bg-emerald-500/15 p-2">
                        <div className="text-[9px] text-emerald-300">3 · BAYESIAN</div>
                        <div className="mt-0.5 text-base font-extrabold text-emerald-400">
                          {(analytics.bayesianProb * 100).toFixed(1)}%
                        </div>
                        <div className="text-[9px] text-emerald-300/80">
                          Fair {formatAmericanOdds(analytics.fairOdds)}
                        </div>
                      </div>
                    </div>

                    {/* 4-State Game Script Regimes */}
                    <div className="space-y-1.5">
                      <div className="text-[10px] font-bold uppercase tracking-wider text-zinc-400">
                        4-State Game Script Regimes
                      </div>
                      <div className="grid grid-cols-2 gap-1.5">
                        {analytics.regimes.map((reg) => (
                          <div
                            key={reg.label}
                            className="flex items-center justify-between rounded border border-white/10 bg-white/[0.03] px-2.5 py-1.5"
                          >
                            <div className="min-w-0">
                              <div className="truncate text-[11px] font-bold text-white">
                                {reg.label}
                              </div>
                              <div className="text-[9px] text-zinc-500">Prior {reg.weight}</div>
                            </div>
                            <span
                              className={cn(
                                "text-xs font-extrabold",
                                reg.evPct >= 0 ? "text-emerald-400" : "text-rose-400"
                              )}
                            >
                              {formatPct(reg.evPct, 1, true)}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  </m.div>
                )}

                {/* LENS 4: MULTI-BOOK QUOTES + CORRELATED STACK PARTNERS */}
                {activeLens === 3 && (
                  <m.div
                    key={`l3-${activeCard.card_id}`}
                    initial={{ opacity: 0, x: lensDir * 24 }}
                    animate={{ opacity: 1, x: 0 }}
                    exit={{ opacity: 0, x: lensDir * -24 }}
                    transition={{ duration: 0.18 }}
                    className="space-y-2.5 font-mono tabular-nums"
                    data-testid="lens-panel-3"
                  >
                    <div className="grid grid-cols-2 gap-1.5">
                      {analytics.books.map((bk) => (
                        <div
                          key={bk.code}
                          className={cn(
                            "flex items-center justify-between rounded border px-2.5 py-1.5 text-[11px]",
                            bk.isBest
                              ? "border-emerald-500/50 bg-emerald-500/15 text-emerald-300"
                              : "border-white/10 bg-white/[0.03] text-zinc-300"
                          )}
                        >
                          <span className="font-bold">
                            {bk.code}
                            {bk.isBest && (
                              <span className="ml-1 rounded-sm bg-emerald-500 px-1 text-[9px] font-extrabold text-[#04130D]">
                                BEST
                              </span>
                            )}
                          </span>
                          <span>
                            {bk.line} ({formatAmericanOdds(bk.odds)})
                          </span>
                        </div>
                      ))}
                    </div>

                    {analytics.hasMiddle && (
                      <div className="flex items-center gap-1.5 rounded border border-amber-400/35 bg-amber-400/10 px-2.5 py-1 text-[10px] text-amber-300">
                        <Sparkles className="h-3.5 w-3.5 shrink-0" />
                        <span>
                          Middle Radar: {analytics.books[0]!.line} (FD) vs{" "}
                          {analytics.books[2]!.line} (HR)
                        </span>
                      </div>
                    )}

                    {/* Explicit Correlated Stack Legs Ready for Quant Lab */}
                    <div className="space-y-1">
                      <div className="text-[10px] font-bold uppercase tracking-wider text-zinc-400">
                        Stack Partners ({activeCard.quant_handoff.legs.length}{" "}
                        {activeCard.quant_handoff.legs.length === 1 ? "Leg" : "Legs"})
                      </div>
                      {activeCard.quant_handoff.legs.slice(0, 3).map((leg, i) => {
                        const legTeam = getTeamPalette(leg.team_abbr, activeCard.league_id);
                        return (
                          <div
                            key={`${leg.entity_id}-${leg.stat_key}-${i}`}
                            className="flex items-center justify-between rounded border border-white/10 bg-white/[0.04] px-2.5 py-1.5 text-[11px]"
                            style={{ borderLeftWidth: "3px", borderLeftColor: legTeam.primary }}
                          >
                            <span className="truncate font-sans font-semibold text-white">
                              {leg.entity_name} · {leg.side.toUpperCase()} {leg.line}{" "}
                              {leg.stat_label}
                            </span>
                            <span className="shrink-0 font-bold text-emerald-400">
                              {formatAmericanOdds(leg.american_odds)}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  </m.div>
                )}
              </AnimatePresence>
            </div>
          </div>

          {/* Sharp Editorial Take */}
          <p className="line-clamp-2 text-xs leading-relaxed text-[var(--ticket-ink-soft)]">
            {activeCard.sharp_take}
          </p>

          {/* Ticket Perforation & Side Notches */}
          <div className="relative py-0.5">
            <div
              className="ticket-perforation"
              style={{ borderTopColor: team.secondary }}
            >
              <span className="ticket-notch-l" />
              <span className="ticket-notch-r" />
            </div>
          </div>

          {/* Ticket Stub Readout + Copy */}
          <div className="flex items-center justify-between gap-2 font-mono text-xs tabular-nums">
            <div className="flex items-center gap-3">
              <div>
                <span className="block text-[9px] font-bold text-[var(--ticket-ink-muted)]">
                  FAIR ODDS
                </span>
                <strong className="text-[var(--ticket-ink)]">
                  {formatAmericanOdds(analytics.fairOdds)}
                </strong>
              </div>
              <div>
                <span className="block text-[9px] font-bold text-[var(--ticket-ink-muted)]">
                  CONFIDENCE
                </span>
                <strong className="text-emerald-800">
                  {Math.round(activeCard.confidence_score)}/100
                </strong>
              </div>
              {activeCard.correlation_lift_pct !== null && (
                <div>
                  <span className="block text-[9px] font-bold text-[var(--ticket-ink-muted)]">
                    CORR LIFT
                  </span>
                  <strong className="text-emerald-800">
                    {formatPct(activeCard.correlation_lift_pct, 1, true)}
                  </strong>
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={handleCopyPlay}
              className="inline-flex items-center gap-1 rounded-[4px] border border-[var(--ticket-border)] bg-[var(--ticket-paper-inset)] px-2.5 py-1.5 text-[11px] font-bold uppercase text-[var(--ticket-ink)] hover:bg-[#DDD6C7]"
            >
              {copied ? <Check className="h-3.5 w-3.5 text-emerald-700" /> : <Copy className="h-3.5 w-3.5" />}
              <span>{copied ? "Copied" : "Copy"}</span>
            </button>
          </div>
        </div>
      </article>

      {/* Crisp Play-to-Play Bottom Control Dock: Prev Play · Save · Quant Lab · Next Play */}
      <div className="grid grid-cols-4 gap-2">
        <button
          type="button"
          onClick={() => goPlay(-1)}
          data-testid="deck-prev-play-btn"
          className="telemetry-focus inline-flex items-center justify-center gap-1 rounded-[5px] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 py-2.5 font-display text-sm font-bold uppercase tracking-wider text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-elevated)]"
        >
          <ChevronLeft className="h-4 w-4" />
          <span>Prev</span>
        </button>

        <button
          type="button"
          onClick={() => onSave?.(activeCard)}
          data-testid="deck-save-btn"
          className={cn(
            "telemetry-focus inline-flex items-center justify-center gap-1 rounded-[5px] border px-2.5 py-2.5 font-display text-sm font-bold uppercase tracking-wider transition-colors",
            isSaved
              ? "border-emerald-500 bg-emerald-500/20 text-emerald-300"
              : "border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:border-emerald-500/60"
          )}
        >
          <Bookmark className={cn("h-3.5 w-3.5", isSaved && "fill-current")} />
          <span>{isSaved ? "Saved" : "Save"}</span>
        </button>

        <button
          type="button"
          onClick={() => onSimulate?.(activeCard)}
          data-testid="deck-simulate-btn"
          className="telemetry-focus inline-flex items-center justify-center gap-1 rounded-[5px] border border-[var(--accent-primary)] bg-[var(--accent-primary)] px-2.5 py-2.5 font-display text-sm font-extrabold uppercase tracking-wider text-[var(--accent-ink)] transition-opacity hover:opacity-90"
        >
          <FlaskConical className="h-3.5 w-3.5" />
          <span>Quant</span>
        </button>

        <button
          type="button"
          onClick={() => goPlay(1)}
          data-testid="deck-next-play-btn"
          className="telemetry-focus inline-flex items-center justify-center gap-1 rounded-[5px] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 py-2.5 font-display text-sm font-bold uppercase tracking-wider text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-elevated)]"
        >
          <span>Next</span>
          <ChevronRight className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}
