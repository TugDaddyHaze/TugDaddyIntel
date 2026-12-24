"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowRight,
  BookOpen,
  Calendar,
  FlaskConical,
  Layers,
  ShieldCheck,
  TrendingUp,
} from "lucide-react";
import type {
  CommandCenterResponse,
  NormalizedGame,
  PortfolioEntry,
  SwipeCard,
} from "@contracts/types";
import {
  BRAND,
  MetricTicker,
  SPORT_META,
  WeatherGaugeBadge,
  formatAuthorPersona,
  formatCurrency,
  formatPct,
  getTeamPalette,
  useSportTheme,
} from "@/design-system";
import {
  EdgeSignalField,
  NotchedActionTicket,
  ScrollytellingChartStage,
} from "@/components/charts";
import { getCommandCenter } from "@/features/shared/api";
import { buildQuantHandoffUrl } from "@/features/shared/quantHandoff";
import {
  useTelemetryRefreshToken,
  useUnitSize,
} from "@/features/shared/telemetryBus";
import {
  TelemetryErrorState,
  TelemetrySkeleton,
} from "@/features/shared/TelemetryStates";

function formatKickoffTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export function CommandCenterView() {
  const router = useRouter();
  const { sport, meta } = useSportTheme();
  const refreshToken = useTelemetryRefreshToken();
  const { unitDollars } = useUnitSize();

  const [data, setData] = useState<CommandCenterResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const payload = await getCommandCenter(sport);
      setData(payload);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Unable to load Command Center telemetry."
      );
    } finally {
      setLoading(false);
    }
  }, [sport]);

  useEffect(() => {
    void loadData();
  }, [loadData, refreshToken]);

  const handleSimulateCard = useCallback(
    (card: SwipeCard) => {
      router.push(buildQuantHandoffUrl(card.quant_handoff));
    },
    [router]
  );

  const handleSimulateEntry = useCallback(
    (entry: PortfolioEntry) => {
      router.push(buildQuantHandoffUrl(entry.quant_handoff));
    },
    [router]
  );

  const gamesById = useMemo(() => {
    const map = new Map<string, NormalizedGame>();
    for (const g of data?.upcoming_games ?? []) {
      map.set(g.game_id, g);
    }
    return map;
  }, [data?.upcoming_games]);

  // Prioritize correlated parlay stack for the hero ticket slot, followed by remaining edges
  const { heroStackEntry, remainingEdges } = useMemo(() => {
    const edges = data?.top_correlated_edges ?? [];
    if (edges.length === 0) return { heroStackEntry: null, remainingEdges: [] };
    const parlayIdx = edges.findIndex(
      (e) => e.bet_type === "parlay" || e.legs.length > 1
    );
    const heroIdx = parlayIdx >= 0 ? parlayIdx : 0;
    const hero = edges[heroIdx] ?? null;
    const rest = edges.filter((_, idx) => idx !== heroIdx);
    return { heroStackEntry: hero, remainingEdges: rest };
  }, [data?.top_correlated_edges]);

  if (loading && !data) {
    return (
      <div className="space-y-5" data-testid="command-center-loading">
        <TelemetrySkeleton lines={1} heightClass="min-h-[64px]" />
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
          <TelemetrySkeleton className="lg:col-span-7" heightClass="min-h-[420px]" lines={5} />
          <TelemetrySkeleton className="lg:col-span-5" heightClass="min-h-[420px]" lines={4} />
        </div>
      </div>
    );
  }

  if (error && !data) {
    return (
      <TelemetryErrorState
        title="Command Center Feed Unavailable"
        message={error}
        onRetry={() => void loadData()}
      />
    );
  }

  if (!data) return null;

  const kpis = data.portfolio_kpis;
  const riskCap = Math.max(
    1,
    kpis.max_slate_exposure_cap_pct || BRAND.caps.slateExposurePct
  );
  const riskRatioPct = Math.min(
    100,
    Math.max(0, (kpis.active_exposure_pct / riskCap) * 100)
  );
  const featured = data.featured_story;
  const heroGame = heroStackEntry ? gamesById.get(heroStackEntry.game_id) : undefined;

  return (
    <div className="space-y-6" data-testid="command-center-view">
      {/* Editorial Sportsbook Magazine Slate Masthead */}
      <section className="flex flex-col justify-between gap-3 border-b-2 border-[var(--border-strong)] pb-4 md:flex-row md:items-end">
        <div className="max-w-3xl">
          <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] font-bold uppercase tracking-wider">
            <span
              className="rounded-[3px] px-2 py-0.5 font-display text-xs font-extrabold tracking-widest"
              style={{
                backgroundColor: "var(--accent-primary)",
                color: "var(--accent-ink)",
              }}
            >
              {meta.shortLabel} SLATE DESK
            </span>
            <span className="text-[var(--text-secondary)]">
              {BRAND.portfolioProfile}
            </span>
            {data.latest_run && (
              <span className="inline-flex items-center gap-1 text-emerald-400">
                <ShieldCheck className="h-3.5 w-3.5" />
                {formatPct(data.latest_run.fact_audit_pass_rate, 0)} Grounded
              </span>
            )}
          </div>
          <h1 className="mt-1.5 font-display text-3xl font-extrabold leading-[0.95] tracking-tight text-[var(--text-primary)] sm:text-5xl">
            {meta.shortLabel === "ALL"
              ? "MULTI-SPORT EDGE COMMAND"
              : `${meta.shortLabel} EDGE SIGNAL DESK`}
          </h1>
          <p className="mt-1.5 text-sm leading-relaxed text-[var(--text-secondary)]">
            {meta.editorialTagline}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Link
            href="/deck"
            className="telemetry-focus inline-flex items-center gap-1.5 rounded-[4px] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-2 font-display text-xs font-extrabold uppercase tracking-wider text-[var(--text-primary)] transition-colors hover:border-[var(--accent-primary)]"
          >
            <Layers className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
            <span>4-Lens Deck</span>
          </Link>
          <Link
            href="/quant"
            className="telemetry-focus inline-flex items-center gap-1.5 rounded-[4px] bg-[var(--accent-primary)] px-3.5 py-2 font-display text-xs font-extrabold uppercase tracking-wider text-[var(--accent-ink)] transition-opacity hover:opacity-90"
          >
            <FlaskConical className="h-3.5 w-3.5" />
            <span>Quant Lab</span>
          </Link>
        </div>
      </section>

      {/* Compact Horizontal Live Telemetry Tape (ZERO 2x3 Gray SaaS KPI Box Grids!) */}
      <section
        aria-label="Live Slate Telemetry Tape"
        data-testid="command-center-kpis"
        className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-[4px] border border-[var(--border-strong)] border-l-4 border-l-[var(--accent-primary)] bg-[#101218] px-4 py-2.5 font-mono text-xs tabular-nums"
      >
        <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1.5">
          <div className="flex items-baseline gap-1.5">
            <span className="text-[10px] font-bold uppercase text-[var(--text-muted)]">
              BANKROLL
            </span>
            <MetricTicker
              value={kpis.bankroll_reference}
              format={(v) => formatCurrency(v, 0)}
              className="font-extrabold text-[var(--text-primary)]"
            />
          </div>
          <span className="text-white/15">|</span>
          <div className="flex items-baseline gap-1.5">
            <span className="text-[10px] font-bold uppercase text-[var(--text-muted)]">
              ROI
            </span>
            <MetricTicker
              value={kpis.roi_pct}
              decimals={1}
              suffix="%"
              signed
              colorBySign
              className="font-extrabold"
            />
          </div>
          <span className="text-white/15">|</span>
          <div className="flex items-baseline gap-1.5">
            <span className="text-[10px] font-bold uppercase text-[var(--text-muted)]">
              PNL
            </span>
            <MetricTicker
              value={kpis.cumulative_pnl_units}
              decimals={2}
              suffix="u"
              signed
              colorBySign
              className="font-extrabold"
            />
          </div>
          <span className="text-white/15">|</span>
          <div className="flex items-baseline gap-1.5">
            <span className="text-[10px] font-bold uppercase text-[var(--text-muted)]">
              CLV
            </span>
            <MetricTicker
              value={kpis.avg_clv_pct}
              decimals={2}
              suffix="%"
              signed
              colorBySign
              className="font-bold"
            />
          </div>
          <span className="text-white/15">|</span>
          <div className="flex items-baseline gap-1.5">
            <span className="text-[10px] font-bold uppercase text-[var(--text-muted)]">
              BRIER
            </span>
            <span className="font-bold text-emerald-400">
              {kpis.brier_score.toFixed(3)}
            </span>
          </div>
        </div>

        {/* Inline 18% Slate Risk Cap Bar */}
        <div
          data-testid="slate-risk-bar"
          className="flex shrink-0 items-center gap-2.5 pl-2"
        >
          <span className="text-[10px] font-bold uppercase text-[var(--text-muted)]">
            SLATE RISK
          </span>
          <div className="h-2 w-24 overflow-hidden rounded-full bg-white/10">
            <div
              className="h-full rounded-full transition-all duration-300"
              style={{
                width: `${riskRatioPct}%`,
                backgroundColor: riskRatioPct > 85 ? "#F59E0B" : "var(--accent-primary)",
              }}
            />
          </div>
          <span className="font-bold text-[var(--accent-primary)]">
            {kpis.active_exposure_pct.toFixed(1)}% / {riskCap.toFixed(0)}%
          </span>
        </div>
      </section>

      {/* HERO ASYMMETRIC STAGE: Interactive Edge Signal Field (7) + Featured Correlated Stack Ticket (5) */}
      <section className="grid grid-cols-1 items-stretch gap-5 lg:grid-cols-12">
        <div className="lg:col-span-7">
          <EdgeSignalField
            entries={data.top_correlated_edges}
            cards={data.quick_hits_preview}
            unitDollars={unitDollars}
            onSimulateEntry={handleSimulateEntry}
            onSimulateCard={handleSimulateCard}
            className="h-full"
          />
        </div>

        <div className="lg:col-span-5">
          {heroStackEntry ? (
            <NotchedActionTicket
              entry={heroStackEntry}
              unitDollars={unitDollars}
              weatherTelemetry={heroGame?.weather_telemetry ?? null}
              venue={heroGame?.venue ?? null}
              onSimulate={handleSimulateEntry}
              className="h-full"
            />
          ) : (
            <div className="flex h-full min-h-[360px] flex-col items-center justify-center rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-6 text-center">
              <TrendingUp className="mb-2 h-6 w-6 text-[var(--accent-primary)]" />
              <p className="font-display text-xl font-bold text-[var(--text-primary)]">
                No Active Stack Ticket
              </p>
              <p className="mt-1 text-xs text-[var(--text-secondary)]">
                Switch leagues or open Quant Lab to build a correlated slip.
              </p>
            </div>
          )}
        </div>
      </section>

      {/* TOP CORRELATED STACKS & EDGE TICKETS RAIL (Scroll-Depth + Team Aura!) */}
      {remainingEdges.length > 0 && (
        <section
          aria-label="Top Correlated Portfolio Edges"
          data-testid="top-correlated-edges"
          className="space-y-4"
        >
          <div className="flex flex-wrap items-end justify-between gap-2 border-b border-[var(--border-hairline)] pb-2.5">
            <div>
              <div className="flex items-center gap-1.5 font-mono text-[10px] font-bold uppercase tracking-widest text-[var(--accent-primary)]">
                <TrendingUp className="h-3.5 w-3.5" />
                <span>ACTIONABLE EDGE SLIPS · EXPLICIT LEGS</span>
              </div>
              <h2 className="mt-0.5 font-display text-2xl font-extrabold leading-none text-[var(--text-primary)] sm:text-3xl">
                Top Correlated Plays
              </h2>
            </div>

            <Link
              href="/portfolio"
              className="telemetry-focus inline-flex items-center gap-1 font-mono text-xs font-bold uppercase tracking-wider text-[var(--accent-primary)] hover:underline"
            >
              <span>Full 70/30 Portfolio</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </div>

          <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
            {remainingEdges.slice(0, 4).map((entry) => {
              const g = gamesById.get(entry.game_id);
              return (
                <NotchedActionTicket
                  key={entry.entry_id}
                  entry={entry}
                  unitDollars={unitDollars}
                  weatherTelemetry={g?.weather_telemetry ?? null}
                  venue={g?.venue ?? null}
                  onSimulate={handleSimulateEntry}
                  compact
                />
              );
            })}
          </div>
        </section>
      )}

      {/* LOWER MAGAZINE STAGE: Featured Poster Story (8) + Upcoming Slate Board (4) */}
      <section className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Featured Editorial Cover Story */}
        <article
          data-testid="featured-story-card"
          className="flex flex-col justify-between gap-4 overflow-hidden rounded-[6px] border-2 border-[var(--border-strong)] border-t-[5px] border-t-[var(--accent-primary)] bg-[#101218] p-5 shadow-[6px_6px_0_rgba(0,0,0,0.45)] lg:col-span-8"
        >
          {featured ? (
            <>
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px]">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className="rounded-[3px] px-2 py-0.5 font-display text-xs font-extrabold tracking-wider"
                      style={{
                        backgroundColor: SPORT_META[featured.league_id].primary,
                        color: featured.league_id === "mlb" ? "#FFFFFF" : "#090A0D",
                      }}
                    >
                      COVER STORY · {SPORT_META[featured.league_id].shortLabel}
                    </span>
                    <span className="text-[var(--text-secondary)]">
                      {featured.week_or_slate}
                    </span>
                    <span className="inline-flex items-center gap-1 text-emerald-400">
                      <ShieldCheck className="h-3.5 w-3.5" />
                      {formatPct(featured.fact_audit_pass_rate, 0)} Grounded
                    </span>
                  </div>
                  <span className="text-[var(--text-muted)]">
                    {featured.reading_time_min} min · {formatAuthorPersona(featured.author_persona)}
                  </span>
                </div>

                <Link
                  href={`/stories/read?slug=${encodeURIComponent(featured.slug)}`}
                  className="group block"
                >
                  <h2 className="font-display text-3xl font-extrabold leading-[0.98] tracking-tight text-[var(--text-primary)] transition-colors group-hover:text-[var(--accent-primary)] sm:text-4xl">
                    {featured.title}
                  </h2>
                </Link>

                <p className="text-sm leading-relaxed text-[var(--text-secondary)]">
                  {featured.dek}
                </p>

                {featured.key_stat_badges.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {featured.key_stat_badges.slice(0, 4).map((stat) => (
                      <div
                        key={`${stat.label}-${stat.value}`}
                        className="rounded-[4px] border border-white/10 bg-[#07080B] px-2.5 py-1.5"
                      >
                        <div className="font-mono text-[9px] font-bold uppercase text-[var(--text-muted)]">
                          {stat.label}
                        </div>
                        <div className="font-mono text-xs font-extrabold tabular-nums text-[var(--text-primary)]">
                          {stat.value}
                          {stat.delta && (
                            <span className="ml-1.5 text-[10px] text-[var(--accent-primary)]">
                              {stat.delta}
                            </span>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="pt-1">
                <ScrollytellingChartStage
                  directive={featured.preview_chart}
                  sport={featured.league_id}
                  compact
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-hairline)] pt-3.5">
                <p className="max-w-md border-l-2 border-[var(--accent-primary)] pl-3 text-xs leading-relaxed text-[var(--text-secondary)]">
                  “{featured.hero_thesis}”
                </p>
                <Link
                  href={`/stories/read?slug=${encodeURIComponent(featured.slug)}`}
                  data-testid="featured-story-read-btn"
                  className="telemetry-focus inline-flex items-center gap-1.5 rounded-[4px] bg-[var(--accent-primary)] px-3.5 py-2 font-display text-xs font-extrabold uppercase tracking-wider text-[var(--accent-ink)] hover:opacity-90"
                >
                  <BookOpen className="h-3.5 w-3.5" />
                  <span>Read Investigation</span>
                </Link>
              </div>
            </>
          ) : (
            <div className="flex min-h-[280px] flex-col items-center justify-center text-center">
              <BookOpen className="mb-2 h-6 w-6 text-[var(--accent-primary)]" />
              <h2 className="font-display text-2xl font-extrabold text-[var(--text-primary)]">
                Browse Editorial Desk
              </h2>
              <Link
                href="/stories"
                className="mt-3 rounded-[4px] bg-[var(--accent-primary)] px-3 py-1.5 font-display text-xs font-extrabold uppercase text-[var(--accent-ink)]"
              >
                Open Stories
              </Link>
            </div>
          )}
        </article>

        {/* Upcoming Slate Matchups (Strictly Outdoor Weather Only — Zero Indoor Badges!) */}
        <section
          data-testid="upcoming-games-rail"
          className="space-y-3 rounded-[6px] border-2 border-[var(--border-strong)] bg-[#101218] p-4 shadow-[6px_6px_0_rgba(0,0,0,0.45)] lg:col-span-4"
        >
          <div className="border-b border-[var(--border-hairline)] pb-2.5">
            <div className="flex items-center gap-1.5 font-mono text-[10px] font-bold uppercase tracking-widest text-[var(--accent-primary)]">
              <Calendar className="h-3.5 w-3.5" />
              <span>SLATE SCHEDULE</span>
            </div>
            <h2 className="mt-0.5 font-display text-2xl font-extrabold leading-none text-[var(--text-primary)]">
              Upcoming Matchups
            </h2>
          </div>

          {data.upcoming_games.length === 0 ? (
            <div className="rounded bg-[#07080B] p-5 text-center text-xs text-[var(--text-muted)]">
              No scheduled games found in current snapshot.
            </div>
          ) : (
            <div className="space-y-2">
              {data.upcoming_games.slice(0, 7).map((game) => {
                const awayPalette = getTeamPalette(game.away_team_abbr, game.league_id);
                const homePalette = getTeamPalette(game.home_team_abbr, game.league_id);
                return (
                  <Link
                    key={game.game_id}
                    href={`/quant?sport=${encodeURIComponent(game.league_id)}&game=${encodeURIComponent(game.game_id)}`}
                    className="telemetry-focus block overflow-hidden rounded-[4px] border border-[var(--border-hairline)] bg-[#07080B] transition-colors hover:border-[var(--border-strong)]"
                  >
                    <div
                      aria-hidden="true"
                      className="h-[2px] w-full"
                      style={{
                        background: `linear-gradient(90deg, ${awayPalette.primary} 0%, ${homePalette.primary} 100%)`,
                      }}
                    />
                    <div className="p-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span
                            className="rounded-sm px-1.5 py-0.5 font-mono text-[10px] font-bold"
                            style={{
                              backgroundColor: SPORT_META[game.league_id].surfaceTint,
                              color: SPORT_META[game.league_id].primary,
                            }}
                          >
                            {SPORT_META[game.league_id].shortLabel}
                          </span>
                          <span className="font-display text-base font-extrabold tracking-wide text-[var(--text-primary)]">
                            {game.away_team_abbr} @ {game.home_team_abbr}
                          </span>
                        </div>
                        {/* Strictly hides indoor/dome weather badges */}
                        <WeatherGaugeBadge
                          leagueId={game.league_id}
                          telemetry={game.weather_telemetry}
                          venue={game.venue}
                          riskScore={game.weather_telemetry?.risk_score ?? 8}
                          compact
                        />
                      </div>
                      <div className="mt-1 flex items-center justify-between gap-2 font-mono text-[10px] text-[var(--text-muted)]">
                        <span className="truncate">{game.venue}</span>
                        <span className="shrink-0 tabular-nums">
                          {formatKickoffTime(game.start_time_utc)}
                        </span>
                      </div>
                    </div>
                  </Link>
                );
              })}
            </div>
          )}
        </section>
      </section>
    </div>
  );
}
