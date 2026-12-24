"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { AnimatePresence, m } from "motion/react";
import { Bookmark, FlaskConical, Trash2, X } from "lucide-react";
import type { SwipeCard, SwipeCardCategory } from "@contracts/types";
import {
  SWIPE_CATEGORY_META,
  TeamMonogramBadge,
  cn,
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
        err instanceof Error ? err.message : "Failed to load Edge Deck."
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

  const handleSimulate = useCallback(
    (card: SwipeCard) => {
      router.push(buildQuantHandoffUrl(card.quant_handoff));
    },
    [router]
  );

  if (loading && allCards.length === 0) {
    return (
      <div className="mx-auto max-w-[540px] space-y-4">
        <TelemetrySkeleton lines={1} heightClass="min-h-[48px]" />
        <TelemetrySkeleton heightClass="min-h-[460px]" lines={5} />
      </div>
    );
  }

  if (error && allCards.length === 0) {
    return (
      <TelemetryErrorState
        title="Edge Deck Unavailable"
        message={error}
        onRetry={() => void loadDeck()}
      />
    );
  }

  return (
    <div
      className="mx-auto max-w-[540px] space-y-3.5"
      data-testid="swipe-deck-arena"
    >
      {/* Clean 1-Row Header */}
      <div className="flex items-center justify-between gap-2 border-b border-[var(--border-hairline)] pb-2.5">
        <div className="flex min-w-0 items-baseline gap-2">
          <h1 className="truncate font-display text-2xl font-extrabold uppercase leading-none tracking-tight text-[var(--text-primary)] sm:text-3xl">
            {meta.shortLabel === "ALL" ? "Edge Deck" : `${meta.shortLabel} Deck`}
          </h1>
          <span className="shrink-0 font-mono text-[11px] tabular-nums text-[var(--text-muted)]">
            {filteredCards.length} plays
          </span>
        </div>

        <button
          type="button"
          onClick={() => setDrawerOpen(true)}
          data-testid="saved-cards-drawer-btn"
          className="telemetry-focus inline-flex shrink-0 items-center gap-1.5 rounded-[5px] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 py-1.5 font-mono text-xs font-bold text-[var(--text-primary)] transition-colors hover:border-[var(--accent-primary)]"
        >
          <Bookmark className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
          <span>Saved ({savedCards.length})</span>
        </button>
      </div>

      {/* Compact Wrapped Category Strip (Zero Right-Edge Clipping) */}
      <div
        role="group"
        aria-label="Filter deck by signal type"
        className="flex flex-wrap items-center gap-1.5"
      >
        <button
          type="button"
          onClick={() => setSelectedCategory(null)}
          data-testid="deck-filter-all"
          className={cn(
            "telemetry-focus inline-flex shrink-0 items-center gap-1.5 rounded-[4px] border px-2.5 py-1 font-mono text-[11px] font-bold uppercase tracking-wider transition-colors whitespace-nowrap",
            selectedCategory === null
              ? "border-[var(--accent-primary)] bg-[var(--accent-primary)] text-[var(--accent-ink)]"
              : "border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          )}
        >
          <span>All</span>
          <span className="tabular-nums opacity-80">{allCards.length}</span>
        </button>

        {CATEGORY_ORDER.map((category) => {
          const catMeta = SWIPE_CATEGORY_META[category];
          const count = categoryCounts[category] ?? 0;
          if (count === 0) return null;
          const active = selectedCategory === category;
          const shortLabel =
            category === "CORRELATION_EDGE"
              ? "Correlated"
              : category === "HISTORICAL_ANOMALY"
                ? "History"
                : category === "REGRESSION_ALERT"
                  ? "Regression"
                  : category === "SLATE_SHOCK"
                    ? "Shock"
                    : catMeta.label;
          return (
            <button
              key={category}
              type="button"
              onClick={() => setSelectedCategory(active ? null : category)}
              data-testid={`deck-filter-${category.toLowerCase()}`}
              className={cn(
                "telemetry-focus inline-flex shrink-0 items-center gap-1.5 rounded-[4px] border px-2.5 py-1 font-mono text-[11px] font-bold transition-colors whitespace-nowrap",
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
              <span>{shortLabel}</span>
              <span className="tabular-nums text-[var(--text-muted)]">{count}</span>
            </button>
          );
        })}
      </div>

      {/* Focused Single-Column Swipeable Deck (Redundant ACTIVE PLAY DOSSIER deleted!) */}
      <div className="flex justify-center">
        <SwipeDeck
          cards={filteredCards}
          savedCardIds={savedCardIds}
          onSave={saveCard}
          onSimulate={handleSimulate}
          enableKeyboard
        />
      </div>

      {/* Saved Plays Slide-Over Drawer */}
      <AnimatePresence>
        {drawerOpen && (
          <div
            className="fixed inset-0 z-50 flex justify-end"
            role="dialog"
            aria-modal="true"
            aria-label="Saved Plays"
            data-testid="saved-cards-drawer"
          >
            <m.button
              type="button"
              aria-label="Close saved plays drawer"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setDrawerOpen(false)}
              className="fixed inset-0 bg-black/70 backdrop-blur-sm"
            />
            <m.aside
              initial={{ x: "100%" }}
              animate={{ x: 0 }}
              exit={{ x: "100%" }}
              transition={{ type: "spring", stiffness: 360, damping: 36 }}
              className="telemetry-scrollbar relative z-10 flex h-full w-full max-w-md flex-col overflow-x-hidden overflow-y-auto border-l border-[var(--border-strong)] bg-[#090A0D] p-5 shadow-2xl"
            >
              <div className="flex items-center justify-between border-b border-[var(--border-hairline)] pb-3">
                <h2 className="font-display text-2xl font-extrabold text-[var(--text-primary)]">
                  Saved Plays ({savedCards.length})
                </h2>
                <button
                  type="button"
                  onClick={() => setDrawerOpen(false)}
                  aria-label="Close saved drawer"
                  className="rounded p-1.5 text-[var(--text-secondary)] hover:bg-white/10 hover:text-white"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="mt-4 flex-1 space-y-3">
                {savedCards.length === 0 ? (
                  <p className="rounded border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5 text-center text-xs text-[var(--text-muted)]">
                    No saved plays yet.
                  </p>
                ) : (
                  savedCards.map((card) => (
                    <div
                      key={card.card_id}
                      className="rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-3"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2">
                          <TeamMonogramBadge
                            playerName={card.entity_name}
                            teamAbbr={card.team_abbr}
                            leagueId={card.league_id}
                            size="xs"
                          />
                          <div className="min-w-0">
                            <div className="font-display text-base font-bold leading-snug text-[var(--text-primary)]">
                              {card.headline}
                            </div>
                            <div className="font-mono text-[11px] text-emerald-400">
                              {formatPct(card.ev_pct, 1, true)} EV · {card.hero_stat}
                            </div>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => removeCard(card.card_id)}
                          aria-label={`Remove ${card.headline}`}
                          className="rounded p-1 text-[var(--text-muted)] hover:text-rose-400"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>

                      <div className="mt-2.5 flex justify-end">
                        <button
                          type="button"
                          onClick={() => {
                            setDrawerOpen(false);
                            handleSimulate(card);
                          }}
                          className="inline-flex items-center gap-1 rounded-[4px] bg-[var(--accent-primary)] px-2.5 py-1 font-display text-xs font-extrabold uppercase tracking-wider text-[var(--accent-ink)]"
                        >
                          <FlaskConical className="h-3 w-3" />
                          <span>Quant Lab</span>
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>

              {savedCards.length > 0 && (
                <button
                  type="button"
                  onClick={clearSaved}
                  className="mt-4 inline-flex w-full items-center justify-center gap-1.5 rounded-[5px] border border-rose-500/40 bg-rose-500/10 py-2 font-mono text-xs font-bold text-rose-300 hover:bg-rose-500/20"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Clear Saved
                </button>
              )}
            </m.aside>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
}
