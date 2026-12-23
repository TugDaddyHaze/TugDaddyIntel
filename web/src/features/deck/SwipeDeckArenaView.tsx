"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { AnimatePresence, m } from "motion/react";
import {
  Bookmark,
  FlaskConical,
  Keyboard,
  ShieldCheck,
  Trash2,
  X,
} from "lucide-react";
import type { SwipeCard, SwipeCardCategory } from "@contracts/types";
import {
  Badge,
  Button,
  SPORT_META,
  SWIPE_CATEGORY_META,
  TelemetryPanel,
  cn,
  formatAmericanOdds,
  formatPct,
  useSportTheme,
} from "@/design-system";
import { SwipeDeck } from "@/components/charts";
import { getSwipeDeck } from "@/features/shared/api";
import { buildQuantHandoffUrl } from "@/features/shared/quantHandoff";
import {
  useSavedSwipeCards,
  useTelemetryRefreshToken,
} from "@/features/shared/telemetryBus";
import {
  TelemetryErrorState,
  TelemetrySkeleton,
} from "@/features/shared/TelemetryStates";

const CATEGORY_ORDER: readonly SwipeCardCategory[] = [
  "MISPRICED_PROP",
  "CORRELATION_EDGE",
  "REGRESSION_ALERT",
  "HISTORICAL_ANOMALY",
  "SLATE_SHOCK",
];

export function SwipeDeckArenaView() {
  const router = useRouter();
  const { sport, meta } = useSportTheme();
  const refreshToken = useTelemetryRefreshToken();
  const { savedCards, savedCardIds, saveCard, removeCard, clearSaved } =
    useSavedSwipeCards();

  const [allCards, setAllCards] = useState<SwipeCard[]>([]);
  const [selectedCategory, setSelectedCategory] =
    useState<SwipeCardCategory | null>(null);
  const [activeCard, setActiveCard] = useState<SwipeCard | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadDeck = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await getSwipeDeck(sport, null, 60);
      setAllCards(response.cards);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to load Swipe Deck cards."
      );
    } finally {
      setLoading(false);
    }
  }, [sport]);

  useEffect(() => {
    void loadDeck();
  }, [loadDeck, refreshToken]);

  const categoryCounts = useMemo(() => {
    const counts: Partial<Record<SwipeCardCategory, number>> = {};
    for (const card of allCards) {
      counts[card.category] = (counts[card.category] ?? 0) + 1;
    }
    return counts;
  }, [allCards]);

  const filteredCards = useMemo(() => {
    if (!selectedCategory) return allCards;
    return allCards.filter((card) => card.category === selectedCategory);
  }, [allCards, selectedCategory]);

  useEffect(() => {
    setActiveCard(filteredCards[0] ?? null);
  }, [filteredCards]);

  const handleSimulate = useCallback(
    (card: SwipeCard) => {
      router.push(buildQuantHandoffUrl(card.quant_handoff));
    },
    [router]
  );

  if (loading && allCards.length === 0) {
    return (
      <div className="space-y-6">
        <TelemetrySkeleton lines={2} heightClass="min-h-[110px]" />
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <TelemetrySkeleton className="lg:col-span-7" heightClass="min-h-[480px]" lines={5} />
          <TelemetrySkeleton className="lg:col-span-5" heightClass="min-h-[480px]" lines={5} />
        </div>
      </div>
    );
  }

  if (error && allCards.length === 0) {
    return (
      <TelemetryErrorState
        title="Swipe Deck Feed Unavailable"
        message={error}
        onRetry={() => void loadDeck()}
      />
    );
  }

  return (
    <div className="space-y-6" data-testid="swipe-deck-arena">
      {/* Header */}
      <section className="flex flex-col justify-between gap-4 border-b border-[var(--border-hairline)] pb-5 md:flex-row md:items-end">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="league" league={sport} size="sm">
              {meta.shortLabel} SWIPE ARENA
            </Badge>
            <Badge variant="default" size="xs">
              {filteredCards.length} FACT-LOCKED CARDS
            </Badge>
          </div>
          <h1 className="mt-2 font-display text-3xl leading-tight text-[var(--text-primary)] sm:text-4xl">
            Quick Hits Edge Deck
          </h1>
          <p className="mt-1.5 max-w-2xl text-sm text-[var(--text-secondary)]">
            Swipe right to bookmark high-conviction signals, swipe left to pass, or swipe up / press{" "}
            <kbd className="rounded border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--text-primary)]">
              Enter
            </kbd>{" "}
            to launch any card straight into the 25k Gaussian Copula Quant Lab.
          </p>
        </div>

        <Button
          variant="secondary"
          size="sm"
          onClick={() => setDrawerOpen(true)}
          data-testid="saved-cards-drawer-btn"
          leftIcon={<Bookmark className="h-3.5 w-3.5 text-[var(--accent-primary)]" />}
        >
          Saved Cards ({savedCards.length})
        </Button>
      </section>

      {/* Category Filter Chips */}
      <div
        role="group"
        aria-label="Filter swipe cards by category"
        className="flex flex-wrap items-center gap-2"
      >
        <button
          type="button"
          onClick={() => setSelectedCategory(null)}
          data-testid="deck-filter-all"
          className={cn(
            "telemetry-focus inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 font-mono text-xs font-medium transition-colors",
            selectedCategory === null
              ? "border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent-primary)]"
              : "border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          )}
        >
          <span>ALL CATEGORIES</span>
          <span className="tabular-nums opacity-75">{allCards.length}</span>
        </button>

        {CATEGORY_ORDER.map((category) => {
          const catMeta = SWIPE_CATEGORY_META[category];
          const count = categoryCounts[category] ?? 0;
          const active = selectedCategory === category;
          return (
            <button
              key={category}
              type="button"
              onClick={() => setSelectedCategory(active ? null : category)}
              data-testid={`deck-filter-${category.toLowerCase()}`}
              className={cn(
                "telemetry-focus inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 font-mono text-xs font-medium transition-colors",
                active
                  ? "border-[var(--border-strong)] bg-[var(--bg-elevated)] text-[var(--text-primary)]"
                  : "border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              )}
            >
              <span
                aria-hidden="true"
                className="h-2 w-2 rounded-full"
                style={{ backgroundColor: catMeta.color }}
              />
              <span>{catMeta.label}</span>
              <span className="tabular-nums text-[var(--text-muted)]">{count}</span>
            </button>
          );
        })}
      </div>

      {/* Main Arena Stage + Live Card Telemetry Inspector */}
      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-12">
        {/* Interactive Spring Swipe Stack */}
        <TelemetryPanel
          variant="obsidian"
          padding="lg"
          accentTopBar
          className="flex flex-col items-center lg:col-span-7"
        >
          <SwipeDeck
            cards={filteredCards}
            savedCardIds={savedCardIds}
            onSave={saveCard}
            onSimulate={handleSimulate}
            onCardChange={(card) => setActiveCard(card)}
            enableKeyboard
          />

          {/* Keyboard Navigation Legend */}
          <div className="mt-5 flex flex-wrap items-center justify-center gap-3 border-t border-[var(--border-hairline)] pt-4 font-mono text-[11px] text-[var(--text-muted)]">
            <span className="inline-flex items-center gap-1.5">
              <Keyboard className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
              Shortcuts:
            </span>
            <span>
              <kbd className="rounded bg-[var(--bg-inset)] px-1.5 py-0.5 text-[var(--text-primary)]">
                ←
              </kbd>{" "}
              Skip
            </span>
            <span>
              <kbd className="rounded bg-[var(--bg-inset)] px-1.5 py-0.5 text-[var(--text-primary)]">
                →
              </kbd>{" "}
              Save
            </span>
            <span>
              <kbd className="rounded bg-[var(--bg-inset)] px-1.5 py-0.5 text-[var(--text-primary)]">
                ↑ / Enter
              </kbd>{" "}
              Simulate
            </span>
            <span>
              <kbd className="rounded bg-[var(--bg-inset)] px-1.5 py-0.5 text-[var(--text-primary)]">
                Z
              </kbd>{" "}
              Undo
            </span>
          </div>
        </TelemetryPanel>

        {/* Active Card Deep Telemetry & Quant Handoff Preview */}
        <TelemetryPanel
          as="aside"
          variant="obsidian"
          padding="md"
          className="space-y-4 lg:col-span-5"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="telemetry-kicker">ACTIVE CARD TELEMETRY</span>
            {activeCard && (
              <Badge
                variant="positive"
                size="xs"
                icon={<ShieldCheck className="h-3 w-3" />}
              >
                {formatPct(activeCard.fact_audit.pass_rate * 100, 0)} Grounded
              </Badge>
            )}
          </div>

          {activeCard ? (
            <>
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge variant="league" league={activeCard.league_id} size="xs">
                    {SPORT_META[activeCard.league_id].shortLabel}
                  </Badge>
                  <Badge variant="default" size="xs">
                    {activeCard.team_abbr} · {activeCard.week_or_slate}
                  </Badge>
                </div>
                <h2 className="font-display text-2xl leading-snug text-[var(--text-primary)]">
                  {activeCard.headline}
                </h2>
                <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
                  {activeCard.sharp_take}
                </p>
              </div>

              <div className="grid grid-cols-3 gap-2 font-mono text-xs tabular-nums">
                <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-inset)] p-2.5">
                  <div className="text-[9px] uppercase text-[var(--text-muted)]">EV EDGE</div>
                  <div
                    className={cn(
                      "mt-0.5 text-sm font-bold",
                      activeCard.ev_pct >= 0 ? "text-emerald-400" : "text-rose-400"
                    )}
                  >
                    {formatPct(activeCard.ev_pct, 1, true)}
                  </div>
                </div>
                <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-inset)] p-2.5">
                  <div className="text-[9px] uppercase text-[var(--text-muted)]">CONFIDENCE</div>
                  <div className="mt-0.5 text-sm font-bold text-[var(--text-primary)]">
                    {Math.round(activeCard.confidence_score)}/100
                  </div>
                </div>
                <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-inset)] p-2.5">
                  <div className="text-[9px] uppercase text-[var(--text-muted)]">FACTS AUDIT</div>
                  <div className="mt-0.5 text-sm font-bold text-emerald-400">
                    {activeCard.fact_audit.verified_count}/{activeCard.fact_audit.total_numbers_checked}
                  </div>
                </div>
              </div>

              {/* Candidate Quant Handoff Legs */}
              <div className="space-y-2">
                <div className="telemetry-kicker">
                  PRE-LOADED QUANT LAB LEGS ({activeCard.quant_handoff.legs.length})
                </div>
                <div className="space-y-1.5">
                  {activeCard.quant_handoff.legs.map((leg, idx) => (
                    <div
                      key={`${leg.entity_id}-${leg.stat_key}-${idx}`}
                      className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-inset)] px-3 py-2 font-mono text-xs tabular-nums"
                    >
                      <div className="min-w-0">
                        <div className="truncate font-sans text-xs font-semibold text-[var(--text-primary)]">
                          {leg.entity_name} ({leg.team_abbr})
                        </div>
                        <div className="truncate text-[10px] text-[var(--text-muted)]">
                          {leg.side.toUpperCase()} {leg.line} {leg.stat_label} · Proj{" "}
                          {leg.projected_mean.toFixed(1)}
                        </div>
                      </div>
                      <Badge variant="accent" size="xs">
                        {formatAmericanOdds(leg.american_odds)}
                      </Badge>
                    </div>
                  ))}
                </div>
              </div>

              <Button
                variant="primary"
                size="md"
                fullWidth
                onClick={() => handleSimulate(activeCard)}
                data-testid="deck-simulate-cta"
                leftIcon={<FlaskConical className="h-4 w-4" />}
              >
                Simulate in Quant Lab
              </Button>
            </>
          ) : (
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-inset)] p-6 text-center text-xs text-[var(--text-muted)]">
              Reset the deck or select another category to inspect active card telemetry.
            </div>
          )}
        </TelemetryPanel>
      </div>

      {/* Saved Cards Slide-Over Drawer */}
      <AnimatePresence>
        {drawerOpen && (
          <div
            className="fixed inset-0 z-50 flex justify-end"
            role="dialog"
            aria-modal="true"
            aria-label="Saved Swipe Cards"
            data-testid="saved-cards-drawer"
          >
            <m.button
              type="button"
              aria-label="Close saved cards drawer"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setDrawerOpen(false)}
              className="fixed inset-0 bg-black/65 backdrop-blur-sm"
            />
            <m.aside
              initial={{ x: "100%" }}
              animate={{ x: 0 }}
              exit={{ x: "100%" }}
              transition={{ type: "spring", stiffness: 360, damping: 36 }}
              className="telemetry-scrollbar relative z-10 flex h-full w-full max-w-md flex-col overflow-y-auto border-l border-[var(--border-strong)] bg-[#0A0E17] p-5 shadow-2xl"
            >
              <div className="flex items-center justify-between gap-2 border-b border-[var(--border-hairline)] pb-4">
                <div>
                  <h2 className="font-display text-xl text-[var(--text-primary)]">
                    Saved Signals ({savedCards.length})
                  </h2>
                  <p className="font-mono text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
                    Persisted locally in your browser
                  </p>
                </div>
                <div className="flex items-center gap-1.5">
                  {savedCards.length > 0 && (
                    <Button variant="ghost" size="xs" onClick={clearSaved}>
                      Clear
                    </Button>
                  )}
                  <button
                    type="button"
                    onClick={() => setDrawerOpen(false)}
                    aria-label="Close saved cards"
                    className="telemetry-focus inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] text-[var(--text-secondary)]"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              </div>

              <div className="mt-4 flex-1 space-y-3">
                {savedCards.length === 0 ? (
                  <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 text-center text-xs text-[var(--text-muted)]">
                    Swipe right or press Save on any Quick Hit card to bookmark it here.
                  </div>
                ) : (
                  savedCards.map((card) => (
                    <div
                      key={card.card_id}
                      className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-3.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5">
                          <Badge variant="league" league={card.league_id} size="xs">
                            {SPORT_META[card.league_id].shortLabel}
                          </Badge>
                          <span className="font-mono text-[11px] font-semibold text-emerald-400 tabular-nums">
                            {formatPct(card.ev_pct, 1, true)} EV
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => removeCard(card.card_id)}
                          aria-label={`Remove ${card.entity_name}`}
                          className="text-[var(--text-muted)] hover:text-rose-400"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                      <div className="mt-1.5 font-sans text-sm font-semibold text-[var(--text-primary)]">
                        {card.entity_name} · {card.hero_stat}
                      </div>
                      <p className="mt-1 text-xs text-[var(--text-secondary)]">
                        {card.headline}
                      </p>
                      <div className="mt-3">
                        <Button
                          variant="subtle"
                          size="xs"
                          fullWidth
                          onClick={() => {
                            setDrawerOpen(false);
                            handleSimulate(card);
                          }}
                          leftIcon={<FlaskConical className="h-3 w-3" />}
                        >
                          Simulate in Quant Lab
                        </Button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </m.aside>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
}
