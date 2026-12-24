"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  AnimatePresence,
  m,
  useMotionValue,
  useTransform,
  type PanInfo,
} from "motion/react";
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
} from "lucide-react";
import type { QuantHandoffLeg, SwipeCard } from "@contracts/types";
import {
  SPORT_META,
  SWIPE_CATEGORY_META,
  TeamMonogramBadge,
  cn,
  computeCombinedAmericanOdds,
  formatAmericanOdds,
  formatPct,
  getTeamPalette,
  useTeamAura,
} from "@/design-system";
import {
  FOCUS_LENS_TABS,
  TelemetryFocusStage,
  type FocusBookQuote,
  type FocusRegimeItem,
  type FocusStackPartner,
  type TelemetryLensId,
} from "./TelemetryFocusStage";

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
  allLegs: readonly QuantHandoffLeg[];
  isMultiLeg: boolean;
  combinedOdds: number;
  line: number;
  side: "over" | "under";
  mean: number;
  std: number;
  rawProb: number;
  weibullProb: number;
  bayesianProb: number;
  fairOdds: number;
  liveEvPct: number;
  regimes: FocusRegimeItem[];
  books: FocusBookQuote[];
  middleSummary: string | null;
  stackPartners: FocusStackPartner[];
}

function computeCardAnalytics(card: SwipeCard, lineDelta: number): CardAnalytics {
  const allLegs = card.quant_handoff.legs;
  const primaryLeg = allLegs[0] ?? null;
  const isMultiLeg = allLegs.length > 1;
  const combinedOdds =
    allLegs.length > 1
      ? computeCombinedAmericanOdds(allLegs.map((l) => l.american_odds))
      : (primaryLeg?.american_odds ?? -110);

  const baseLine = primaryLeg?.line ?? 0;
  const line = primaryLeg
    ? Number(Math.max(0.5, baseLine + lineDelta).toFixed(1))
    : 1.5;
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

  const z = (line - mean) / std;
  const rawProb = Math.min(0.92, Math.max(0.08, side === "over" ? 1 - normCdf(z) : normCdf(z)));
  const hazardPct = primaryLeg?.weibull_hazard_pct ?? 3.2;
  const weibullProb = Math.max(0.05, rawProb * (1 - hazardPct / 100));
  const bookOdds = combinedOdds;
  const legBookDec = americanToDecimal(primaryLeg?.american_odds ?? -110);
  const novigBase = 1 / legBookDec;
  const tauPct = primaryLeg?.shrinkage_tau_pct ?? 20;
  const legBayesianProb = Math.min(
    0.9,
    Math.max(0.06, weibullProb * (1 - tauPct / 100) + novigBase * (tauPct / 100))
  );

  // For multi-leg stacks, reflect joint stack hit probability vs combined parlay odds
  const stackProb = isMultiLeg
    ? Math.min(
        0.72,
        Math.max(
          0.08,
          Math.pow(legBayesianProb, Math.min(3, allLegs.length) * 0.82) *
            (1 + Math.max(0, (card.correlation_lift_pct ?? 8) / 100))
        )
      )
    : legBayesianProb;

  const combinedDec = americanToDecimal(combinedOdds);
  const liveEvPct =
    Math.abs(lineDelta) < 1e-6
      ? card.ev_pct
      : (stackProb * combinedDec - 1) * 100;

  const regimes: FocusRegimeItem[] = [
    { label: "Shootout", weight: "20%", evPct: liveEvPct + (side === "over" ? 4.8 : -4.2) },
    { label: "Neutral", weight: "34%", evPct: liveEvPct + 1.2 },
    { label: "Home Lead", weight: "24%", evPct: liveEvPct - 2.6 },
    { label: "Away Lead", weight: "22%", evPct: liveEvPct - 1.4 },
  ];

  const bookBaseLine = line > 0 ? line : 1.5;
  const altLine =
    bookBaseLine >= 15
      ? Number((bookBaseLine + 1.0).toFixed(1))
      : Number((bookBaseLine + 0.5).toFixed(1));
  const refOdds = primaryLeg?.american_odds ?? -110;
  const books: FocusBookQuote[] = [
    { code: "FD", name: "FanDuel", line: bookBaseLine, odds: refOdds, isBest: true },
    { code: "DK", name: "DraftKings", line: bookBaseLine, odds: refOdds - 6, isBest: false },
    { code: "HR", name: "Hard Rock", line: altLine, odds: refOdds + 4, isBest: false },
    { code: "MGM", name: "BetMGM", line: bookBaseLine, odds: refOdds - 4, isBest: false },
  ];

  const stackPartners: FocusStackPartner[] = allLegs.map((l) => ({
    entityName: l.entity_name,
    teamAbbr: l.team_abbr,
    side: l.side === "under" ? "under" : "over",
    line: l.line,
    statLabel: l.stat_label,
    odds: l.american_odds,
  }));

  return {
    primaryLeg,
    allLegs,
    isMultiLeg,
    combinedOdds: bookOdds,
    line: bookBaseLine,
    side,
    mean,
    std,
    rawProb,
    weibullProb,
    bayesianProb: stackProb,
    fairOdds: probToAmerican(stackProb),
    liveEvPct,
    regimes,
    books,
    middleSummary:
      altLine > bookBaseLine
        ? `Middle window: ${bookBaseLine} (FD) vs ${altLine} (HR)`
        : null,
    stackPartners,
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
  const [slideDir, setSlideDir] = useState<1 | -1>(1);
  const [activeLens, setActiveLens] = useState<TelemetryLensId>("trend");
  const [lineDelta, setLineDelta] = useState(0);
  const [copied, setCopied] = useState(false);

  const { setManualAura } = useTeamAura();
  const dragX = useMotionValue(0);
  const dragRotate = useTransform(dragX, [-220, 0, 220], [-5.5, 0, 5.5]);
  const nextCueOpacity = useTransform(dragX, [-110, -35, 0], [1, 0.35, 0]);
  const prevCueOpacity = useTransform(dragX, [0, 35, 110], [0, 0.35, 1]);

  const savedSet = useMemo(() => {
    if (!savedCardIds) return new Set<string>();
    return savedCardIds instanceof Set ? savedCardIds : new Set<string>(savedCardIds);
  }, [savedCardIds]);

  const totalCards = cards.length;
  const safeIndex = totalCards > 0 ? Math.max(0, Math.min(totalCards - 1, playIndex)) : 0;
  const activeCard = cards[safeIndex] ?? null;
  const nextPeekCard =
    totalCards > 1 && safeIndex < totalCards - 1
      ? cards[safeIndex + 1] ?? null
      : totalCards > 1
        ? cards[0] ?? null
        : null;

  // Reset play index when filtered cards change
  useEffect(() => {
    setPlayIndex(0);
    setActiveLens("trend");
    setLineDelta(0);
    dragX.set(0);
  }, [cards, dragX]);

  useEffect(() => {
    onCardChange?.(activeCard, safeIndex);
    if (activeCard) {
      const palette = getTeamPalette(activeCard.team_abbr, activeCard.league_id);
      setManualAura(palette.glowRgb);
    }
  }, [activeCard, onCardChange, safeIndex, setManualAura]);

  const stepPlay = useCallback(
    (delta: 1 | -1, wrap = true) => {
      if (totalCards <= 1) return;
      setPlayIndex((prev) => {
        const nextRaw = prev + delta;
        if (!wrap && (nextRaw < 0 || nextRaw >= totalCards)) {
          return prev;
        }
        setSlideDir(delta);
        setActiveLens("trend");
        setLineDelta(0);
        return (nextRaw + totalCards) % totalCards;
      });
    },
    [totalCards]
  );

  // Whole-card horizontal swipe switches plays with boundary rubber-banding!
  const handleCardDragEnd = useCallback(
    (_event: MouseEvent | TouchEvent | PointerEvent, info: PanInfo) => {
      const offsetX = info.offset.x;
      const velocityX = info.velocity.x;
      const swipeLeft = offsetX < -68 || velocityX < -420;
      const swipeRight = offsetX > 68 || velocityX > 420;

      if (swipeLeft && safeIndex < totalCards - 1) {
        stepPlay(1, false);
      } else if (swipeRight && safeIndex > 0) {
        stepPlay(-1, false);
      }
      dragX.set(0);
    },
    [dragX, safeIndex, stepPlay, totalCards]
  );

  // Keyboard: Left/Right switch plays, 1..5 switch inner lenses, S saves, Enter simulates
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
        stepPlay(1, true);
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        stepPlay(-1, true);
      } else if (e.key >= "1" && e.key <= "5") {
        const tab = FOCUS_LENS_TABS[Number(e.key) - 1];
        if (tab) {
          e.preventDefault();
          setActiveLens(tab.id);
        }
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
  }, [activeCard, enableKeyboard, onSave, onSimulate, stepPlay]);

  const analytics = useMemo(
    () => (activeCard ? computeCardAnalytics(activeCard, lineDelta) : null),
    [activeCard, lineDelta]
  );

  if (!activeCard || !analytics) {
    return (
      <div className="w-full max-w-[520px] rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-8 text-center">
        <p className="font-display text-xl font-bold text-[var(--text-primary)]">
          No Plays Match Filter
        </p>
        <p className="mt-1 text-xs text-[var(--text-secondary)]">
          Switch leagues or clear the category pill to browse active plays.
        </p>
      </div>
    );
  }

  const team = getTeamPalette(activeCard.team_abbr, activeCard.league_id);
  const nextPeekTeam = nextPeekCard
    ? getTeamPalette(nextPeekCard.team_abbr, nextPeekCard.league_id)
    : null;
  const leagueMeta = SPORT_META[activeCard.league_id];
  const categoryMeta = SWIPE_CATEGORY_META[activeCard.category];
  const isSaved = savedSet.has(activeCard.card_id);

  // Smart badge on multi-leg stacks (team-pair e.g. DET/DEN or TEAM·NL)
  const uniqueLegTeams = Array.from(
    new Set(analytics.allLegs.map((l) => l.team_abbr.toUpperCase()).filter(Boolean))
  );
  const stackBadgeLabel = analytics.isMultiLeg
    ? uniqueLegTeams.length >= 2
      ? `${uniqueLegTeams[0]}/${uniqueLegTeams[1]}`
      : `${uniqueLegTeams[0] ?? team.abbr} · ${analytics.allLegs.length}L`
    : null;

  const cardHeadline = analytics.isMultiLeg
    ? `${analytics.allLegs.length}-Leg ${activeCard.quant_handoff.matchup_label} Stack`
    : activeCard.entity_name;

  const atFirst = safeIndex === 0;
  const atLast = safeIndex === totalCards - 1;

  const handleCopyPlay = () => {
    const legLines = analytics.allLegs.map((l, i) => {
      const displayLine = i === 0 ? analytics.line : l.line;
      return `• ${l.entity_name} (${l.team_abbr}) — ${l.side.toUpperCase()} ${displayLine} ${l.stat_label} (${formatAmericanOdds(l.american_odds)})`;
    });
    const text = [
      `TugDaddyIntel · ${leagueMeta.shortLabel} ${categoryMeta.label}`,
      cardHeadline,
      ...legLines,
      `Odds: ${formatAmericanOdds(analytics.combinedOdds)} | Fair: ${formatAmericanOdds(analytics.fairOdds)} | EV: ${formatPct(analytics.liveEvPct, 1, true)}`,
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
      {/* Compact Deck Position Rail */}
      <div className="flex items-center justify-between gap-2 font-mono text-[10.5px] tabular-nums">
        <span className="font-bold uppercase tracking-wider text-[var(--text-secondary)]">
          Play {safeIndex + 1} of {totalCards}
        </span>
        <div className="flex flex-1 items-center justify-end gap-1">
          {cards.slice(0, Math.min(12, totalCards)).map((c, idx) => {
            const activeDot = idx === safeIndex % Math.min(12, totalCards);
            return (
              <span
                key={c.card_id}
                className={cn(
                  "h-1 rounded-full transition-all duration-200",
                  activeDot ? "w-5 bg-[var(--accent-primary)]" : "w-1.5 bg-white/20"
                )}
              />
            );
          })}
        </div>
      </div>

      {/* Physical Card Stack Container with Visible Next-Card Edge Peek */}
      <div className="relative pr-2.5 pb-2">
        {/* Background Next-Card Peek (Clear physical swipe cue!) */}
        {nextPeekCard && nextPeekTeam && (
          <div
            aria-hidden="true"
            data-testid="deck-next-card-peek"
            className="pointer-events-none absolute inset-0 translate-x-2.5 translate-y-2 scale-[0.975] overflow-hidden rounded-[6px] border border-white/20 bg-[#EAE5D9]/55 opacity-60 shadow-xl"
          >
            <div
              className="h-14 w-full"
              style={{ backgroundColor: nextPeekTeam.stubBg }}
            />
            <div
              className="h-[2px] w-full"
              style={{ backgroundColor: nextPeekTeam.secondary }}
            />
          </div>
        )}

        {/* Active Whole-Card Draggable Deck Card (Horizontal swipe switches plays!) */}
        <AnimatePresence mode="popLayout" initial={false}>
          <m.div
            key={activeCard.card_id}
            drag="x"
            dragDirectionLock
            dragConstraints={{ left: 0, right: 0 }}
            dragElastic={{
              left: atLast ? 0.18 : 0.65,
              right: atFirst ? 0.18 : 0.65,
            }}
            onDragEnd={handleCardDragEnd}
            style={{ x: dragX, rotate: dragRotate }}
            initial={{ opacity: 0, x: slideDir * 44, scale: 0.98 }}
            animate={{ opacity: 1, x: 0, scale: 1 }}
            exit={{ opacity: 0, x: slideDir * -56, scale: 0.96 }}
            transition={{ type: "spring", stiffness: 360, damping: 32 }}
            className="relative z-10 cursor-grab touch-pan-y active:cursor-grabbing"
          >
            {/* Subtle Swipe Direction Edge Stamps during Active Drag */}
            {!atLast && (
              <m.div
                style={{ opacity: nextCueOpacity }}
                className="pointer-events-none absolute right-3 top-3 z-30 rounded-[4px] border border-emerald-400 bg-[#06070A]/90 px-2 py-0.5 font-mono text-[10px] font-extrabold uppercase tracking-widest text-emerald-300"
              >
                Next Play →
              </m.div>
            )}
            {!atFirst && (
              <m.div
                style={{ opacity: prevCueOpacity }}
                className="pointer-events-none absolute left-3 top-3 z-30 rounded-[4px] border border-amber-400 bg-[#06070A]/90 px-2 py-0.5 font-mono text-[10px] font-extrabold uppercase tracking-widest text-amber-300"
              >
                ← Prev Play
              </m.div>
            )}

            <article
              data-testid="swipe-deck-active-card"
              className="ticket-slip select-none"
            >
              {/* Team Duotone Top Stripe */}
              <div
                aria-hidden="true"
                className="h-[3px] w-full"
                style={{
                  background: `linear-gradient(90deg, ${team.primary} 0%, ${team.secondary} 100%)`,
                }}
              />

              {/* Clean Team-Stamped Stub Header (True Combined Stack Odds + Non-Truncated Title) */}
              <div
                className="px-4 py-3"
                style={{ backgroundColor: team.stubBg, color: team.textOnStub }}
              >
                <div className="flex items-start justify-between gap-2.5">
                  <div className="flex min-w-0 flex-1 items-start gap-2.5">
                    {stackBadgeLabel ? (
                      <span className="mt-0.5 inline-flex shrink-0 flex-col items-center justify-center rounded-[4px] border border-white/30 bg-black/35 px-2 py-1 font-mono text-[10px] font-extrabold leading-tight tracking-wider text-white">
                        <span>STACK</span>
                        <span className="text-[9px] text-white/80">{stackBadgeLabel}</span>
                      </span>
                    ) : (
                      <TeamMonogramBadge
                        playerName={activeCard.entity_name}
                        teamAbbr={activeCard.team_abbr}
                        leagueId={activeCard.league_id}
                        size="sm"
                        inverted
                        className="mt-0.5"
                      />
                    )}

                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10px] font-bold uppercase tracking-wider opacity-85">
                        <span>{leagueMeta.shortLabel}</span>
                        <span>·</span>
                        <span>{categoryMeta.label}</span>
                        <span>·</span>
                        <span>{activeCard.quant_handoff.matchup_label}</span>
                      </div>
                      <h2 className="mt-0.5 font-display text-xl font-extrabold leading-[1.08] tracking-tight sm:text-2xl">
                        {cardHeadline}
                      </h2>
                    </div>
                  </div>

                  <div className="shrink-0 text-right font-mono leading-none tabular-nums">
                    <div
                      data-testid="deck-card-odds"
                      className="text-xl font-extrabold"
                    >
                      {formatAmericanOdds(analytics.combinedOdds)}
                    </div>
                    <div
                      className="mt-1 inline-flex rounded-sm px-1.5 py-0.5 text-[10px] font-bold"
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

              {/* Warm Editorial Ticket Body */}
              <div className="space-y-2.5 p-3.5 sm:p-4">
                {/* 1. ELEVATOR PITCH RIGHT AT THE TOP (Full readable 1-2 sentences, zero truncation!) */}
                <p
                  data-testid="deck-card-pitch"
                  className="text-[12.5px] font-medium leading-snug text-[var(--ticket-ink)]"
                >
                  {activeCard.sharp_take}
                </p>

                {/* 2. COMPACT LEGS LIST (2-3 rows on multi-leg stacks; 1 sleek nudger strip on singles) */}
                {analytics.isMultiLeg ? (
                  <div className="space-y-1.5" data-testid="deck-card-legs">
                    {analytics.allLegs.slice(0, 3).map((leg, i) => {
                      const legTeam = getTeamPalette(leg.team_abbr, activeCard.league_id);
                      const displayLine = i === 0 ? analytics.line : leg.line;
                      return (
                        <div
                          key={`${leg.entity_id}-${leg.stat_key}-${i}`}
                          className="flex flex-wrap items-center justify-between gap-2 rounded-[4px] border border-[var(--ticket-border)] bg-[var(--ticket-paper-card)] px-2.5 py-1.5"
                          style={{
                            borderLeftWidth: "3px",
                            borderLeftColor: legTeam.primary,
                          }}
                        >
                          <div className="flex min-w-0 items-center gap-2">
                            <span
                              className="shrink-0 rounded-sm px-1.5 py-0.5 font-mono text-[9.5px] font-extrabold"
                              style={{
                                backgroundColor: legTeam.stubBg,
                                color: legTeam.textOnStub,
                              }}
                            >
                              {legTeam.abbr}
                            </span>
                            <div className="min-w-0 leading-tight">
                              <div className="truncate font-sans text-xs font-bold text-[var(--ticket-ink)]">
                                {leg.entity_name}
                              </div>
                              <div className="truncate font-mono text-[10.5px] font-semibold text-[var(--ticket-ink-soft)] tabular-nums">
                                {leg.side.toUpperCase()} {displayLine} {leg.stat_label}
                              </div>
                            </div>
                          </div>

                          <div
                            className="flex shrink-0 items-center gap-1.5 font-mono tabular-nums"
                            onPointerDown={(e) => e.stopPropagation()}
                          >
                            {i === 0 && (
                              <div className="inline-flex items-center rounded-[4px] border border-[var(--ticket-border)] bg-[var(--ticket-paper-inset)]">
                                <button
                                  type="button"
                                  onClick={() => setLineDelta((d) => Number((d - 0.5).toFixed(1)))}
                                  aria-label="Nudge line down 0.5"
                                  className="px-1.5 py-0.5 text-[var(--ticket-ink)] hover:bg-black/10"
                                >
                                  <Minus className="h-3 w-3" />
                                </button>
                                <span className="px-1 text-[10px] font-bold text-[var(--ticket-ink-soft)]">
                                  {lineDelta === 0 ? "±0.5" : lineDelta > 0 ? `+${lineDelta}` : lineDelta}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => setLineDelta((d) => Number((d + 0.5).toFixed(1)))}
                                  aria-label="Nudge line up 0.5"
                                  className="px-1.5 py-0.5 text-[var(--ticket-ink)] hover:bg-black/10"
                                >
                                  <Plus className="h-3 w-3" />
                                </button>
                              </div>
                            )}
                            <span className="text-xs font-extrabold text-[var(--ticket-ink)]">
                              {formatAmericanOdds(leg.american_odds)}
                            </span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : analytics.primaryLeg ? (
                  <div
                    data-testid="deck-card-legs"
                    className="flex flex-wrap items-center justify-between gap-2 rounded-[4px] border border-[var(--ticket-border)] bg-[var(--ticket-paper-card)] px-2.5 py-1.5 font-mono tabular-nums"
                    style={{
                      borderLeftWidth: "3px",
                      borderLeftColor: team.primary,
                    }}
                  >
                    <span className="truncate text-xs font-extrabold text-[var(--ticket-ink)]">
                      {analytics.side.toUpperCase()} {analytics.line}{" "}
                      {analytics.primaryLeg.stat_label}
                    </span>

                    <div
                      className="flex shrink-0 items-center gap-1"
                      onPointerDown={(e) => e.stopPropagation()}
                    >
                      <div className="inline-flex items-center rounded-[4px] border border-[var(--ticket-border)] bg-[var(--ticket-paper-inset)]">
                        <button
                          type="button"
                          onClick={() => setLineDelta((d) => Number((d - 0.5).toFixed(1)))}
                          aria-label="Nudge line down 0.5"
                          className="px-1.5 py-0.5 text-[var(--ticket-ink)] hover:bg-black/10"
                        >
                          <Minus className="h-3 w-3" />
                        </button>
                        <span className="px-1 text-[10px] font-bold text-[var(--ticket-ink-soft)]">
                          {lineDelta === 0 ? "±0.5" : lineDelta > 0 ? `+${lineDelta}` : lineDelta}
                        </span>
                        <button
                          type="button"
                          onClick={() => setLineDelta((d) => Number((d + 0.5).toFixed(1)))}
                          aria-label="Nudge line up 0.5"
                          className="px-1.5 py-0.5 text-[var(--ticket-ink)] hover:bg-black/10"
                        >
                          <Plus className="h-3 w-3" />
                        </button>
                      </div>
                      {lineDelta !== 0 && (
                        <button
                          type="button"
                          onClick={() => setLineDelta(0)}
                          aria-label="Reset line nudge"
                          className="rounded p-0.5 text-[var(--ticket-ink-muted)] hover:bg-black/10"
                        >
                          <RotateCcw className="h-3 w-3" />
                        </button>
                      )}
                    </div>
                  </div>
                ) : null}

                {/* 3. EMBEDDED 5-LENS FOCUS VIEWPORT (Tap segmented tabs or < > ONLY!) */}
                <TelemetryFocusStage
                  idSeed={activeCard.card_id}
                  leagueId={activeCard.league_id}
                  teamColor={team.primary}
                  line={analytics.line}
                  side={analytics.side}
                  projectedMean={analytics.mean}
                  projectedStd={analytics.std}
                  hitProb={analytics.bayesianProb}
                  rawProb={analytics.rawProb}
                  weibullProb={analytics.weibullProb}
                  bookOdds={analytics.combinedOdds}
                  fairOdds={analytics.fairOdds}
                  evPct={analytics.liveEvPct}
                  convictionScore={activeCard.confidence_score}
                  weibullHazardPct={analytics.primaryLeg?.weibull_hazard_pct ?? 3.2}
                  trendPoints={activeCard.sparkline_series.map((p) => ({
                    label: p.label,
                    value: p.value,
                    isLatest: p.is_latest,
                  }))}
                  regimes={analytics.regimes}
                  books={analytics.books}
                  middleSummary={analytics.middleSummary}
                  stackPartners={analytics.stackPartners}
                  compact={compact}
                  activeLens={activeLens}
                  onLensChange={setActiveLens}
                  testId="deck-focus-stage"
                />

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

                {/* Compact Ticket Stub Readout + Copy */}
                <div
                  className="flex items-center justify-between gap-2 font-mono text-xs tabular-nums"
                  onPointerDown={(e) => e.stopPropagation()}
                >
                  <div className="flex items-center gap-3">
                    <div>
                      <span className="block text-[9px] font-bold text-[var(--ticket-ink-muted)]">
                        FAIR
                      </span>
                      <strong className="text-[var(--ticket-ink)]">
                        {formatAmericanOdds(analytics.fairOdds)}
                      </strong>
                    </div>
                    <div>
                      <span className="block text-[9px] font-bold text-[var(--ticket-ink-muted)]">
                        CONVICTION
                      </span>
                      <strong className="text-emerald-800">
                        {Math.round(activeCard.confidence_score)}
                      </strong>
                    </div>
                    {activeCard.correlation_lift_pct !== null && (
                      <div>
                        <span className="block text-[9px] font-bold text-[var(--ticket-ink-muted)]">
                          LIFT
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
                    {copied ? (
                      <Check className="h-3.5 w-3.5 text-emerald-700" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                    <span>{copied ? "Copied" : "Copy"}</span>
                  </button>
                </div>
              </div>
            </article>
          </m.div>
        </AnimatePresence>
      </div>

      {/* Compact Tap Alternatives Beneath Deck (< PREV | SAVE | QUANT | NEXT >) */}
      <div className="grid grid-cols-4 gap-2">
        <button
          type="button"
          onClick={() => stepPlay(-1, true)}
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
          onClick={() => stepPlay(1, true)}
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
