"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  AnimatePresence,
  m,
  type PanInfo,
  useMotionValue,
  useReducedMotion,
  useTransform,
} from "motion/react";
import {
  ArrowDownRight,
  ArrowUpRight,
  Bookmark,
  CheckCircle2,
  FlaskConical,
  Minus,
  RotateCcw,
  Undo2,
  X,
} from "lucide-react";
import type { SwipeCard } from "@contracts/types";
import {
  Badge,
  Button,
  SPORT_META,
  SWIPE_CATEGORY_META,
  Sparkline,
  cn,
  formatPct,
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

type SwipeAction = "skip" | "save" | "simulate";

interface SwipeHistoryItem {
  index: number;
  action: SwipeAction;
}

const SWIPE_X_THRESHOLD = 110;
const SWIPE_Y_THRESHOLD = -95;
const VELOCITY_THRESHOLD = 480;

interface ActiveSwipeCardProps {
  card: SwipeCard;
  compact: boolean;
  isSaved: boolean;
  exitDirection: SwipeAction | null;
  onSwipeCommit: (action: SwipeAction, card: SwipeCard) => void;
}

const cardExitVariants = {
  exit: (custom: { dir: SwipeAction | null; reduced: boolean }) => {
    if (custom.reduced) return { opacity: 0, scale: 0.96 };
    if (custom.dir === "save") {
      return { x: 420, y: 18, rotate: 16, opacity: 0 };
    }
    if (custom.dir === "skip") {
      return { x: -420, y: 18, rotate: -16, opacity: 0 };
    }
    if (custom.dir === "simulate") {
      return { x: 0, y: -360, scale: 0.94, opacity: 0 };
    }
    return { opacity: 0, scale: 0.95 };
  },
};

function ActiveSwipeCard({
  card,
  compact,
  isSaved,
  exitDirection,
  onSwipeCommit,
}: ActiveSwipeCardProps) {
  const prefersReducedMotion = useReducedMotion();
  const x = useMotionValue(0);
  const y = useMotionValue(0);

  const rotate = useTransform(x, [-240, 0, 240], [-13, 0, 13]);
  const saveStampOpacity = useTransform(x, [28, 110], [0, 1]);
  const skipStampOpacity = useTransform(x, [-28, -110], [0, 1]);
  const simulateStampOpacity = useTransform(y, [-26, -98], [0, 1]);

  const leagueMeta = SPORT_META[card.league_id];
  const categoryMeta = SWIPE_CATEGORY_META[card.category];

  const handleDragEnd = (
    _event: MouseEvent | TouchEvent | PointerEvent,
    info: PanInfo
  ) => {
    const { offset, velocity } = info;

    if (
      offset.y < SWIPE_Y_THRESHOLD ||
      (velocity.y < -VELOCITY_THRESHOLD && Math.abs(offset.x) < 95)
    ) {
      onSwipeCommit("simulate", card);
      return;
    }

    if (offset.x > SWIPE_X_THRESHOLD || velocity.x > VELOCITY_THRESHOLD) {
      onSwipeCommit("save", card);
      return;
    }

    if (offset.x < -SWIPE_X_THRESHOLD || velocity.x < -VELOCITY_THRESHOLD) {
      onSwipeCommit("skip", card);
      return;
    }
  };

  return (
    <m.article
      key={card.card_id}
      data-testid="swipe-deck-active-card"
      custom={{ dir: exitDirection, reduced: Boolean(prefersReducedMotion) }}
      variants={cardExitVariants}
      drag={!prefersReducedMotion}
      dragConstraints={{ left: 0, right: 0, top: 0, bottom: 0 }}
      dragElastic={0.82}
      onDragEnd={handleDragEnd}
      style={{
        x,
        y,
        rotate: prefersReducedMotion ? 0 : rotate,
      }}
      initial={
        prefersReducedMotion
          ? { opacity: 0 }
          : { scale: 0.95, y: 14, opacity: 0.6 }
      }
      animate={{ scale: 1, y: 0, opacity: 1 }}
      exit="exit"
      transition={{ type: "spring", stiffness: 360, damping: 28, mass: 0.85 }}
      whileDrag={{ cursor: "grabbing" }}
      className={cn(
        "telemetry-elevated obsidian-grain absolute inset-0 flex cursor-grab select-none flex-col justify-between overflow-hidden rounded-2xl border border-[var(--border-strong)] touch-none",
        compact ? "p-4" : "p-5 sm:p-6"
      )}
    >
      {/* Top league luminance hairline */}
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 h-[2px]"
        style={{
          background: `linear-gradient(90deg, ${leagueMeta.primary}, ${leagueMeta.secondary})`,
        }}
      />

      {/* Dynamic Gesture Stamps */}
      <m.div
        aria-hidden="true"
        style={{ opacity: saveStampOpacity }}
        className="pointer-events-none absolute left-5 top-5 z-20 -rotate-12 rounded-lg border-2 border-emerald-400 bg-emerald-950/90 px-3 py-1 font-mono text-sm font-bold tracking-widest text-emerald-300 shadow-lg"
      >
        SAVE
      </m.div>
      <m.div
        aria-hidden="true"
        style={{ opacity: skipStampOpacity }}
        className="pointer-events-none absolute right-5 top-5 z-20 rotate-12 rounded-lg border-2 border-rose-400 bg-rose-950/90 px-3 py-1 font-mono text-sm font-bold tracking-widest text-rose-300 shadow-lg"
      >
        SKIP
      </m.div>
      <m.div
        aria-hidden="true"
        style={{ opacity: simulateStampOpacity }}
        className="pointer-events-none absolute bottom-16 left-1/2 z-20 -translate-x-1/2 rounded-lg border-2 border-[var(--accent-primary)] bg-[#0A0E16]/95 px-3.5 py-1.5 font-mono text-xs font-bold tracking-widest text-[var(--accent-primary)] shadow-xl"
      >
        SIMULATE IN QUANT LAB
      </m.div>

      {/* Card Header */}
      <div className="relative z-[1] flex items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge variant="league" league={card.league_id} size="xs">
            {leagueMeta.shortLabel}
          </Badge>
          <span
            className="rounded-md border px-1.5 py-0.5 font-mono text-[10px] font-semibold tracking-wider"
            style={{
              borderColor: `${categoryMeta.color}40`,
              backgroundColor: `${categoryMeta.color}16`,
              color: categoryMeta.color,
            }}
          >
            {categoryMeta.shortLabel}
          </span>
        </div>

        <div className="flex items-center gap-1.5 font-mono text-[10px] text-[var(--text-muted)]">
          {isSaved && (
            <span className="inline-flex items-center gap-0.5 text-emerald-400">
              <Bookmark className="h-3 w-3 fill-current" aria-hidden="true" />
              SAVED
            </span>
          )}
          {card.fact_audit.passed && (
            <span
              className="inline-flex items-center gap-1 text-[var(--text-secondary)]"
              title={`Fact-grounding verified (${Math.round(card.fact_audit.pass_rate * 100)}%)`}
            >
              <CheckCircle2
                className="h-3 w-3 text-emerald-400"
                aria-hidden="true"
              />
              <span className="hidden sm:inline">VERIFIED</span>
            </span>
          )}
        </div>
      </div>

      {/* Entity + Hero Stat Block */}
      <div className="relative z-[1] mt-3 space-y-2">
        <div className="flex items-baseline justify-between gap-2">
          <div className="min-w-0">
            <p className="truncate font-mono text-[11px] uppercase tracking-wider text-[var(--text-muted)]">
              {card.team_abbr} · {card.week_or_slate}
            </p>
            <h3
              className={cn(
                "truncate font-display font-bold text-[var(--text-primary)]",
                compact ? "text-base" : "text-xl"
              )}
            >
              {card.entity_name}
            </h3>
          </div>
          <span
            className={cn(
              "inline-flex shrink-0 items-center gap-0.5 rounded-md border px-2 py-0.5 font-mono text-[11px] font-semibold tabular-nums",
              card.delta_direction === "up"
                ? "border-emerald-500/30 bg-emerald-500/12 text-emerald-400"
                : card.delta_direction === "down"
                  ? "border-rose-500/30 bg-rose-500/12 text-rose-400"
                  : "border-[var(--border-hairline)] bg-[var(--bg-inset)] text-[var(--text-secondary)]"
            )}
          >
            {card.delta_direction === "up" ? (
              <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
            ) : card.delta_direction === "down" ? (
              <ArrowDownRight className="h-3 w-3" aria-hidden="true" />
            ) : (
              <Minus className="h-3 w-3" aria-hidden="true" />
            )}
            {card.delta_pill}
          </span>
        </div>

        <div className="flex items-end justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-inset)] px-3.5 py-2.5">
          <div>
            <div
              className={cn(
                "font-mono font-bold leading-none tabular-nums text-[var(--text-primary)]",
                compact ? "text-2xl" : "text-3xl sm:text-4xl"
              )}
            >
              {card.hero_stat}
            </div>
            <div className="mt-1 font-mono text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
              {card.hero_stat_label}
            </div>
          </div>

          <div className="w-[124px] shrink-0 sm:w-[148px]">
            <Sparkline
              data={card.sparkline_series}
              width={148}
              height={compact ? 38 : 46}
              color={leagueMeta.primary}
              animate={false}
              ariaLabel={`${card.entity_name} recent trend sparkline`}
            />
          </div>
        </div>
      </div>

      {/* Headline & Sharp Take */}
      <div className="relative z-[1] mt-3 flex-1 space-y-1.5">
        <p
          className={cn(
            "font-display font-semibold leading-snug text-[var(--text-primary)]",
            compact ? "line-clamp-2 text-sm" : "text-base"
          )}
        >
          {card.headline}
        </p>
        <p
          className={cn(
            "leading-relaxed text-[var(--text-secondary)]",
            compact ? "line-clamp-2 text-xs" : "line-clamp-3 text-sm"
          )}
        >
          {card.sharp_take}
        </p>
      </div>

      {/* Bottom Quant Telemetry Bar */}
      <div className="relative z-[1] mt-3 grid grid-cols-3 gap-2 border-t border-[var(--border-hairline)] pt-3 font-mono tabular-nums">
        <div>
          <div className="text-[9px] uppercase tracking-widest text-[var(--text-muted)]">
            EDGE EV
          </div>
          <div
            className={cn(
              "text-xs font-bold",
              card.ev_pct >= 0
                ? "text-[var(--signal-positive)]"
                : "text-[var(--signal-negative)]"
            )}
          >
            {formatPct(card.ev_pct, 1, true)}
          </div>
        </div>
        <div>
          <div className="text-[9px] uppercase tracking-widest text-[var(--text-muted)]">
            CORR LIFT
          </div>
          <div className="text-xs font-semibold text-[var(--text-primary)]">
            {card.correlation_lift_pct !== null
              ? formatPct(card.correlation_lift_pct, 1, true)
              : "Single"}
          </div>
        </div>
        <div className="text-right">
          <div className="text-[9px] uppercase tracking-widest text-[var(--text-muted)]">
            CONFIDENCE
          </div>
          <div className="text-xs font-bold text-[var(--accent-primary)]">
            {Math.round(card.confidence_score)}/100
          </div>
        </div>
      </div>
    </m.article>
  );
}

export function SwipeDeck({
  cards,
  onSimulate,
  onSave,
  onSkip,
  onCardChange,
  savedCardIds,
  compact = false,
  enableKeyboard = true,
  className,
}: SwipeDeckProps) {
  const prefersReducedMotion = useReducedMotion();
  const [currentIndex, setCurrentIndex] = useState(0);
  const [exitDirection, setExitDirection] = useState<SwipeAction | null>(null);
  const [history, setHistory] = useState<SwipeHistoryItem[]>([]);

  // Reset cursor when the filtered deck changes length/first card identity.
  const deckKey = useMemo(
    () => `${cards.length}:${cards[0]?.card_id ?? "empty"}`,
    [cards]
  );
  useEffect(() => {
    setCurrentIndex(0);
    setHistory([]);
    setExitDirection(null);
  }, [deckKey]);

  const savedSet = useMemo(() => {
    if (!savedCardIds) return new Set<string>();
    return savedCardIds instanceof Set
      ? savedCardIds
      : new Set<string>(savedCardIds);
  }, [savedCardIds]);

  const activeCard = cards[currentIndex] ?? null;
  const peekCards = useMemo(
    () => cards.slice(currentIndex + 1, currentIndex + 3),
    [cards, currentIndex]
  );

  useEffect(() => {
    onCardChange?.(activeCard, currentIndex);
  }, [activeCard, currentIndex, onCardChange]);

  const commitAction = useCallback(
    (action: SwipeAction, card: SwipeCard) => {
      setExitDirection(action);
      if (action === "simulate") {
        onSimulate?.(card);
        return;
      }
      if (action === "save") {
        onSave?.(card);
      } else {
        onSkip?.(card);
      }
      setHistory((prev) => [...prev, { index: currentIndex, action }]);
      setCurrentIndex((prev) => prev + 1);
    },
    [currentIndex, onSave, onSimulate, onSkip]
  );

  const handleUndo = useCallback(() => {
    const last = history[history.length - 1];
    if (!last) return;
    setExitDirection(null);
    setHistory((prev) => prev.slice(0, -1));
    setCurrentIndex(last.index);
  }, [history]);

  const handleReset = useCallback(() => {
    setExitDirection(null);
    setHistory([]);
    setCurrentIndex(0);
  }, []);

  useEffect(() => {
    if (!enableKeyboard || !activeCard) return;

    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }

      if (event.key === "ArrowLeft") {
        event.preventDefault();
        commitAction("skip", activeCard);
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        commitAction("save", activeCard);
      } else if (event.key === "ArrowUp" || event.key === "Enter") {
        // Avoid hijacking Enter when focus is explicitly on another button/link.
        if (
          event.key === "Enter" &&
          target &&
          (target.tagName === "BUTTON" || target.tagName === "A")
        ) {
          return;
        }
        event.preventDefault();
        commitAction("simulate", activeCard);
      } else if (
        (event.key === "Backspace" || event.key.toLowerCase() === "z") &&
        history.length > 0
      ) {
        event.preventDefault();
        handleUndo();
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeCard, commitAction, enableKeyboard, handleUndo, history.length]);

  const cardHeightClass = compact ? "h-[330px]" : "h-[410px] sm:h-[440px]";

  return (
    <div
      data-testid="swipe-deck"
      className={cn("flex w-full flex-col items-center gap-4", className)}
    >
      {/* Deck Progress Telemetry */}
      <div className="flex w-full max-w-[440px] items-center justify-between font-mono text-[11px] tabular-nums text-[var(--text-muted)]">
        <span>
          QUICK HITS ·{" "}
          <strong className="text-[var(--text-primary)]">
            {cards.length === 0
              ? 0
              : Math.min(currentIndex + 1, cards.length)}
          </strong>{" "}
          / {cards.length}
        </span>
        {!compact && (
          <span className="hidden text-[10px] sm:inline">
            ← Skip · ↑ / ↵ Simulate · → Save
          </span>
        )}
      </div>

      {/* 3-Card Spring Peek Stack */}
      <div className={cn("relative w-full max-w-[440px]", cardHeightClass)}>
        {cards.length === 0 ? (
          <div className="telemetry-surface flex h-full flex-col items-center justify-center rounded-2xl p-6 text-center">
            <p className="font-display text-base font-semibold text-[var(--text-primary)]">
              No Quick Hits in this filter
            </p>
            <p className="mt-1 text-xs text-[var(--text-secondary)]">
              Switch leagues or categories to load verified quant cards.
            </p>
          </div>
        ) : !activeCard ? (
          <div className="telemetry-surface flex h-full flex-col items-center justify-center gap-3 rounded-2xl p-6 text-center">
            <p className="font-display text-lg font-semibold text-[var(--text-primary)]">
              Slate Deck Reviewed
            </p>
            <p className="max-w-xs text-xs text-[var(--text-secondary)]">
              You have cycled through all {cards.length} verified telemetry
              cards in this queue.
            </p>
            <Button
              variant="primary"
              size="sm"
              leftIcon={<RotateCcw className="h-3.5 w-3.5" />}
              onClick={handleReset}
              data-testid="swipe-action-reset"
            >
              Reset Deck
            </Button>
          </div>
        ) : (
          <>
            {/* Background Peek Cards (depth 2 then depth 1) */}
            {peekCards
              .slice()
              .reverse()
              .map((peekCard, reversedIdx) => {
                const depth = peekCards.length - reversedIdx; // 1 or 2
                const scale = depth === 1 ? 0.95 : 0.9;
                const offsetY = depth === 1 ? 12 : 24;
                const opacity = depth === 1 ? 0.65 : 0.35;
                const peekMeta = SPORT_META[peekCard.league_id];

                return (
                  <m.div
                    key={peekCard.card_id}
                    aria-hidden="true"
                    animate={{ scale, y: offsetY, opacity }}
                    transition={{ type: "spring", stiffness: 320, damping: 28 }}
                    className="telemetry-surface pointer-events-none absolute inset-0 overflow-hidden rounded-2xl border border-[var(--border-hairline)] p-5"
                  >
                    <span
                      className="absolute inset-x-0 top-0 h-[1.5px] opacity-60"
                      style={{ backgroundColor: peekMeta.primary }}
                    />
                    <div className="font-mono text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
                      {peekMeta.shortLabel} · {peekCard.entity_name}
                    </div>
                  </m.div>
                );
              })}

            {/* Interactive Top Card */}
            <AnimatePresence
              mode="popLayout"
              initial={false}
              custom={{
                dir: exitDirection,
                reduced: Boolean(prefersReducedMotion),
              }}
            >
              <ActiveSwipeCard
                key={activeCard.card_id}
                card={activeCard}
                compact={compact}
                isSaved={savedSet.has(activeCard.card_id)}
                exitDirection={exitDirection}
                onSwipeCommit={commitAction}
              />
            </AnimatePresence>
          </>
        )}
      </div>

      {/* Explicit Accessible Action Bar */}
      {activeCard && (
        <div className="flex w-full max-w-[440px] items-center justify-between gap-2 pt-2">
          <Button
            variant="ghost"
            size="sm"
            onClick={handleUndo}
            disabled={history.length === 0}
            aria-label="Undo last card action"
            data-testid="swipe-action-undo"
            leftIcon={<Undo2 className="h-3.5 w-3.5" />}
          >
            <span className="sr-only sm:not-sr-only">Undo</span>
          </Button>

          <div className="flex items-center gap-2">
            <Button
              variant="danger"
              size={compact ? "sm" : "md"}
              onClick={() => commitAction("skip", activeCard)}
              aria-label={`Skip ${activeCard.entity_name}`}
              data-testid="swipe-action-skip"
              leftIcon={<X className="h-4 w-4" />}
            >
              Skip
            </Button>

            <Button
              variant="primary"
              size={compact ? "sm" : "md"}
              onClick={() => commitAction("simulate", activeCard)}
              aria-label={`Simulate ${activeCard.entity_name} in Quant Lab`}
              data-testid="swipe-action-simulate"
              leftIcon={<FlaskConical className="h-4 w-4" />}
            >
              Simulate
            </Button>

            <Button
              variant="secondary"
              size={compact ? "sm" : "md"}
              onClick={() => commitAction("save", activeCard)}
              aria-label={`Save ${activeCard.entity_name}`}
              data-testid="swipe-action-save"
              leftIcon={<Bookmark className="h-4 w-4" />}
            >
              Save
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
