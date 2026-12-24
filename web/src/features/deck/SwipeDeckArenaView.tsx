"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { AnimatePresence, m } from "motion/react";
import {
  Bookmark,
  FlaskConical,
  ShieldCheck,
  Trash2,
  X,
} from "lucide-react";
import type { SwipeCard, SwipeCardCategory } from "@contracts/types";
import {
  SPORT_META,
  SWIPE_CATEGORY_META,
  TeamMonogramBadge,
  cn,
  formatAmericanOdds,
  formatPct,
  getTeamPalette,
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
        err instanceof Error ? err.message : "Failed to load Intelligence Stacks."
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
      <div className="space-y-4">
        <TelemetrySkeleton lines={1} heightClass="min-h-[64px]" />
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
          <TelemetrySkeleton className="lg:col-span-7" heightClass="min-h-[480px]" lines={5} />
          <TelemetrySkeleton className="lg:col-span-5" heightClass="min-h-[420px]" lines={4} />
        </div>
      </div>
    );
  }

  if (error && allCards.length === 0) {
    return (
      <TelemetryErrorState
        title="Intelligence Stacks Unavailable"
        message={error}
        onRetry={() => void loadDeck()}
      />
    );
  }

  return (
    <div className="space-y-4" data-testid="swipe-deck-arena">
      {/* Compact Above-the-Fold Editorial Header (Stack sits immediately visible on 390px!) */}
      <section className="flex items-center justify-between gap-2 border-b border-[var(--border-hairline)] pb-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2 font-mono text-[10px] font-bold uppercase tracking-widest text-[var(--accent-primary)]">
            <span>{meta.shortLabel} INTELLIGENCE STACKS</span>
            <span className="text-[var(--text-muted)]">·</span>
            <span className="text-[var(--text-secondary)]">
              {filteredCards.length} Plays
            </span>
          </div>
          <h1 className="mt-0.5 truncate font-display text-2xl font-extrabold leading-none tracking-tight text-[var(--text-primary)] sm:text-3xl">
            4-Lens Edge Deck
          </h1>
        </div>

        <button
          type="button"
          onClick={() => setDrawerOpen(true)}
          data-testid="saved-cards-drawer-btn"
          className="telemetry-focus inline-flex shrink-0 items-center gap-1.5 rounded-[5px] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-1.5 font-mono text-xs font-bold text-[var(--text-primary)] transition-colors hover:border-[var(--accent-primary)]"
        >
          <Bookmark className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
          <span>Saved ({savedCards.length})</span>
        </button>
      </section>

      {/* Single-Row Horizontally Scrollable Category Strip */}
      <div
        role="group"
        aria-label="Filter intelligence stacks by category"
        className="no-scrollbar flex items-center gap-1.5 overflow-x-auto pb-0.5"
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
          const active = selectedCategory === category;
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
              <span>{catMeta.label}</span>
              <span className="tabular-nums text-[var(--text-muted)]">{count}</span>
            </button>
          );
        })}
      </div>

      {/* Main Arena Stage + Deep Play Dossier Sidebar */}
      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-12">
        {/* Left/Primary: Full-Viewport 4-Lens Intelligence Stack */}
        <div className="flex flex-col items-center lg:col-span-7">
          <SwipeDeck
            cards={filteredCards}
            savedCardIds={savedCardIds}
            onSave={saveCard}
            onSimulate={handleSimulate}
            onCardChange={(card) => setActiveCard(card)}
            enableKeyboard
          />
          <p className="mt-2.5 text-center font-mono text-[11px] text-[var(--text-muted)]">
            Swipe card or tap progress bars to switch lenses · Use Prev / Next to step plays
          </p>
        </div>

        {/* Right: Play Dossier & Pre-Loaded Quant Lab Legs */}
        <aside className="space-y-4 rounded-[6px] border-2 border-[var(--border-strong)] border-t-[4px] border-t-[var(--accent-primary)] bg-[#101218] p-4 shadow-[5px_5px_0_rgba(0,0,0,0.45)] lg:col-span-5">
          <div className="flex items-center justify-between gap-2 border-b border-[var(--border-hairline)] pb-2.5">
            <span className="font-mono text-[11px] font-bold uppercase tracking-widest text-[var(--accent-primary)]">
              ACTIVE PLAY DOSSIER
            </span>
            {activeCard && (
              <span className="inline-flex items-center gap-1 rounded-sm bg-emerald-500/15 px-2 py-0.5 font-mono text-[10px] font-bold text-emerald-300">
                <ShieldCheck className="h-3 w-3" />
                {formatPct(activeCard.fact_audit.pass_rate, 0)} Grounded
              </span>
            )}
          </div>

          {activeCard ? (
            <>
              <div className="space-y-2">
                <div className="flex items-center gap-2">
                  <TeamMonogramBadge
                    playerName={activeCard.entity_name}
                    teamAbbr={activeCard.team_abbr}
                    leagueId={activeCard.league_id}
                    size="sm"
                  />
                  <span className="font-mono text-xs text-[var(--text-secondary)]">
                    {SPORT_META[activeCard.league_id].shortLabel} · {activeCard.week_or_slate}
                  </span>
                </div>
                <h2 className="font-display text-2xl font-extrabold leading-tight text-[var(--text-primary)]">
                  {activeCard.headline}
                </h2>
                <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
                  {activeCard.sharp_take}
                </p>
              </div>

              {/* Pre-Loaded Quant Handoff Legs (Explicitly Listed with Team Spines) */}
              <div className="space-y-2">
                <div className="font-mono text-[10px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                  Quant Lab Handoff Legs ({activeCard.quant_handoff.legs.length})
                </div>
                <div className="space-y-1.5">
                  {activeCard.quant_handoff.legs.map((leg, idx) => {
                    const legTeam = getTeamPalette(leg.team_abbr, activeCard.league_id);
                    return (
                      <div
                        key={`${leg.entity_id}-${leg.stat_key}-${idx}`}
                        className="flex items-center justify-between gap-2 rounded-[4px] border border-[var(--border-hairline)] bg-[#07080B] px-3 py-2 font-mono text-xs tabular-nums"
                        style={{
                          borderLeftWidth: "3px",
                          borderLeftColor: legTeam.primary,
                        }}
                      >
                        <div className="min-w-0">
                          <div className="truncate font-sans text-xs font-bold text-[var(--text-primary)]">
                            {leg.entity_name} ({leg.team_abbr})
                          </div>
                          <div className="truncate text-[11px] text-[var(--text-secondary)]">
                            {leg.side.toUpperCase()} {leg.line} {leg.stat_label} · Proj{" "}
                            {leg.projected_mean.toFixed(1)}
                          </div>
                        </div>
                        <span className="shrink-0 font-bold text-[var(--accent-primary)]">
                          {formatAmericanOdds(leg.american_odds)}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>

              <button
                type="button"
                onClick={() => handleSimulate(activeCard)}
                data-testid="deck-simulate-cta"
                className="telemetry-focus inline-flex w-full items-center justify-center gap-2 rounded-[5px] bg-[var(--accent-primary)] px-4 py-2.5 font-display text-sm font-extrabold uppercase tracking-wider text-[var(--accent-ink)] transition-opacity hover:opacity-90"
              >
                <FlaskConical className="h-4 w-4" />
                <span>Simulate in Quant Lab</span>
              </button>
            </>
          ) : (
            <div className="rounded bg-[#07080B] p-6 text-center text-xs text-[var(--text-muted)]">
              Select another category or league to inspect active plays.
            </div>
          )}
        </aside>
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
              className="telemetry-scrollbar relative z-10 flex h-full w-full max-w-md flex-col overflow-y-auto border-l border-[var(--border-strong)] bg-[#090A0D] p-5 shadow-2xl"
            >
              <div className="flex items-center justify-between border-b border-[var(--border-hairline)] pb-3">
                <div>
                  <div className="font-mono text-[10px] font-bold uppercase tracking-widest text-[var(--accent-primary)]">
                    BOOKMARKED PLAYS
                  </div>
                  <h2 className="font-display text-2xl font-extrabold text-[var(--text-primary)]">
                    Saved Slip Queue ({savedCards.length})
                  </h2>
                </div>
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
                    Tap Save on any intelligence stack to keep it queued here.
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
                            <div className="truncate font-display text-base font-bold text-[var(--text-primary)]">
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
                  Clear Saved Queue
                </button>
              )}
            </m.aside>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
}
