"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowRight,
  BookOpen,
  Calendar,
  FlaskConical,
  Layers,
  ShieldCheck,
  Sparkles,
  TrendingUp,
} from "lucide-react";
import type {
  CommandCenterResponse,
  PortfolioEntry,
  SwipeCard,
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
import { ScrollytellingChartStage, SwipeDeck } from "@/components/charts";
import { getCommandCenter } from "@/features/shared/api";
import { buildQuantHandoffUrl } from "@/features/shared/quantHandoff";
import {
  useSavedSwipeCards,
  useTelemetryRefreshToken,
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
  const { savedCardIds, saveCard } = useSavedSwipeCards();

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

  if (loading && !data) {
    return (
      <div className="space-y-6" data-testid="command-center-loading">
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-6">
          {Array.from({ length: 6 }).map((_, i) => (
            <TelemetrySkeleton key={i} lines={1} heightClass="min-h-[92px]" />
          ))}
        </div>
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
  const riskCap = Math.max(1, kpis.max_slate_exposure_cap_pct || BRAND.caps.slateExposurePct);
  const riskRatioPct = Math.min(100, Math.max(0, (kpis.active_exposure_pct / riskCap) * 100));
  const featured = data.featured_story;

  return (
    <div className="space-y-6" data-testid="command-center-view">
      {/* Editorial Header */}
      <section className="flex flex-col justify-between gap-4 border-b border-[var(--border-hairline)] pb-5 md:flex-row md:items-end">
        <div className="max-w-2xl">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="league" league={sport} size="sm">
              {meta.shortLabel} COMMAND CENTER
            </Badge>
            <Badge variant="default" size="xs">
              {BRAND.portfolioProfile}
            </Badge>
            {data.latest_run && (
              <span className="font-mono text-[11px] tabular-nums text-[var(--text-muted)]">
                Grounded {formatPct(data.latest_run.fact_audit_pass_rate * 100, 0)}
              </span>
            )}
          </div>
          <h1 className="mt-2 font-display text-3xl leading-[1.08] tracking-tight text-[var(--text-primary)] sm:text-4xl lg:text-5xl">
            {meta.fullName}
          </h1>
          <p className="mt-2 text-sm leading-relaxed text-[var(--text-secondary)]">
            {meta.editorialTagline}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Link href="/quant">
            <Button
              variant="primary"
              size="sm"
              leftIcon={<FlaskConical className="h-3.5 w-3.5" />}
            >
              Open Quant Lab
            </Button>
          </Link>
          <Link href="/portfolio">
            <Button
              variant="secondary"
              size="sm"
              rightIcon={<ArrowRight className="h-3.5 w-3.5" />}
            >
              70/30 Portfolio
            </Button>
          </Link>
        </div>
      </section>

      {/* Portfolio KPI Strip + 18% Slate Risk Meter */}
      <section
        aria-label="Portfolio Telemetry KPIs"
        data-testid="command-center-kpis"
        className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-6"
      >
        <TelemetryPanel variant="obsidian" padding="sm">
          <div className="telemetry-kicker">BANKROLL</div>
          <MetricTicker
            value={kpis.bankroll_reference}
            format={(v) => formatCurrency(v, 0)}
            className="mt-1 block text-xl font-bold text-[var(--text-primary)]"
          />
          <div className="mt-1 font-mono text-[10px] tabular-nums text-[var(--text-muted)]">
            {formatUnits(kpis.active_units, 2, false)} active
          </div>
        </TelemetryPanel>

        <TelemetryPanel variant="obsidian" padding="sm">
          <div className="telemetry-kicker">CUMULATIVE PNL</div>
          <MetricTicker
            value={kpis.cumulative_pnl_units}
            decimals={2}
            suffix="u"
            signed
            colorBySign
            className="mt-1 block text-xl font-bold"
          />
          <div className="mt-1 font-mono text-[10px] tabular-nums text-[var(--text-muted)]">
            {kpis.settled_picks_count} settled picks
          </div>
        </TelemetryPanel>

        <TelemetryPanel variant="obsidian" padding="sm">
          <div className="telemetry-kicker">REALIZED ROI</div>
          <MetricTicker
            value={kpis.roi_pct}
            decimals={1}
            suffix="%"
            signed
            colorBySign
            className="mt-1 block text-xl font-bold"
          />
          <div className="mt-1 font-mono text-[10px] tabular-nums text-[var(--text-muted)]">
            Win {formatPct(kpis.win_rate * 100, 1)}
          </div>
        </TelemetryPanel>

        <TelemetryPanel variant="obsidian" padding="sm">
          <div className="telemetry-kicker">CLOSING CLV</div>
          <MetricTicker
            value={kpis.avg_clv_pct}
            decimals={2}
            suffix="%"
            signed
            colorBySign
            className="mt-1 block text-xl font-bold"
          />
          <div className="mt-1 font-mono text-[10px] text-[var(--text-muted)]">
            Power De-Vig edge
          </div>
        </TelemetryPanel>

        <TelemetryPanel variant="obsidian" padding="sm">
          <div className="telemetry-kicker">BRIER SCORE</div>
          <MetricTicker
            value={kpis.brier_score}
            decimals={3}
            className="mt-1 block text-xl font-bold text-[var(--text-primary)]"
          />
          <div className="mt-1 font-mono text-[10px] text-emerald-400">
            Calibrated ADJ
          </div>
        </TelemetryPanel>

        {/* 18% Slate Risk Cap Progress Bar */}
        <TelemetryPanel
          variant="elevated"
          padding="sm"
          accentTopBar
          data-testid="slate-risk-bar"
        >
          <div className="flex items-center justify-between gap-1">
            <span className="telemetry-kicker">SLATE RISK CAP</span>
            <span className="font-mono text-[10px] font-semibold tabular-nums text-[var(--accent-primary)]">
              {kpis.active_exposure_pct.toFixed(1)}% / {riskCap.toFixed(0)}%
            </span>
          </div>
          <div className="mt-2.5 h-2 w-full overflow-hidden rounded-full bg-[var(--bg-inset)]">
            <div
              className="h-full rounded-full transition-transform duration-300"
              style={{
                width: `${riskRatioPct}%`,
                background:
                  riskRatioPct > 85
                    ? "#F59E0B"
                    : "linear-gradient(90deg, var(--accent-primary), var(--accent-secondary))",
              }}
            />
          </div>
          <div className="mt-2 flex items-center justify-between font-mono text-[10px] tabular-nums text-[var(--text-muted)]">
            <span>3% Single · 5% Game</span>
            <span>{Math.max(0, riskCap - kpis.active_exposure_pct).toFixed(1)}% free</span>
          </div>
        </TelemetryPanel>
      </section>

      {/* Primary Editorial Bento Row: Featured Story (7) + Quick Hits Mini-Deck (5) */}
      <section className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Featured Story Hero */}
        <TelemetryPanel
          as="article"
          variant="obsidian"
          padding="lg"
          accentTopBar
          data-testid="featured-story-card"
          className="flex flex-col justify-between gap-5 lg:col-span-7"
        >
          {featured ? (
            <>
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge variant="league" league={featured.league_id} size="xs">
                      {SPORT_META[featured.league_id].shortLabel} FEATURE
                    </Badge>
                    <Badge variant="default" size="xs">
                      {featured.week_or_slate}
                    </Badge>
                    <Badge
                      variant="positive"
                      size="xs"
                      icon={<ShieldCheck className="h-3 w-3" />}
                    >
                      {formatPct(featured.fact_audit_pass_rate * 100, 0)} Grounded
                    </Badge>
                  </div>
                  <span className="font-mono text-[11px] tabular-nums text-[var(--text-muted)]">
                    {featured.reading_time_min} min read · {featured.author_persona}
                  </span>
                </div>

                <Link
                  href={`/stories/read?slug=${encodeURIComponent(featured.slug)}`}
                  className="group block"
                >
                  <h2 className="font-display text-2xl leading-tight text-[var(--text-primary)] transition-colors group-hover:text-[var(--accent-primary)] sm:text-3xl">
                    {featured.title}
                  </h2>
                </Link>

                <p className="text-sm leading-relaxed text-[var(--text-secondary)]">
                  {featured.dek}
                </p>

                {featured.key_stat_badges.length > 0 && (
                  <div className="flex flex-wrap gap-2 pt-1">
                    {featured.key_stat_badges.slice(0, 4).map((stat) => (
                      <div
                        key={`${stat.label}-${stat.value}`}
                        className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-inset)] px-2.5 py-1.5"
                      >
                        <div className="font-mono text-[9px] uppercase tracking-wider text-[var(--text-muted)]">
                          {stat.label}
                        </div>
                        <div className="flex items-baseline gap-1.5 font-mono text-xs font-bold tabular-nums text-[var(--text-primary)]">
                          <span>{stat.value}</span>
                          {stat.delta && (
                            <span className="text-[10px] font-medium text-[var(--accent-primary)]">
                              {stat.delta}
                            </span>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Embedded Mini Scrollytelling Chart Stage */}
              <div className="pt-1">
                <ScrollytellingChartStage
                  directive={featured.preview_chart}
                  sport={featured.league_id}
                  compact
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-hairline)] pt-4">
                <p className="max-w-md text-xs italic text-[var(--text-secondary)]">
                  “{featured.hero_thesis}”
                </p>
                <Link href={`/stories/read?slug=${encodeURIComponent(featured.slug)}`}>
                  <Button
                    variant="primary"
                    size="sm"
                    rightIcon={<BookOpen className="h-3.5 w-3.5" />}
                    data-testid="featured-story-read-btn"
                  >
                    Read Scrollytelling Feature
                  </Button>
                </Link>
              </div>
            </>
          ) : (
            <div className="flex min-h-[320px] flex-col items-center justify-center text-center">
              <Sparkles className="mb-2 h-6 w-6 text-[var(--accent-primary)]" />
              <h2 className="font-display text-2xl text-[var(--text-primary)]">
                No Featured Story Yet
              </h2>
              <p className="mt-1 max-w-sm text-sm text-[var(--text-secondary)]">
                Switch to another league or browse the Stories Magazine archive.
              </p>
              <Link href="/stories" className="mt-4">
                <Button variant="secondary" size="sm">
                  Browse Stories
                </Button>
              </Link>
            </div>
          )}
        </TelemetryPanel>

        {/* Quick Hits Mini-Deck Preview */}
        <TelemetryPanel
          as="section"
          variant="obsidian"
          padding="md"
          data-testid="command-center-mini-deck"
          className="flex flex-col justify-between gap-4 lg:col-span-5"
        >
          <div className="flex items-center justify-between gap-2">
            <div>
              <div className="telemetry-kicker flex items-center gap-1.5">
                <Layers className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
                QUICK HITS SWIPE DECK
              </div>
              <h2 className="mt-0.5 font-display text-xl text-[var(--text-primary)]">
                Fact-Grounded Micro Edges
              </h2>
            </div>
            <Link href="/deck">
              <Button
                variant="ghost"
                size="xs"
                rightIcon={<ArrowRight className="h-3 w-3" />}
              >
                Full Arena
              </Button>
            </Link>
          </div>

          <SwipeDeck
            cards={data.quick_hits_preview}
            compact
            enableKeyboard={false}
            savedCardIds={savedCardIds}
            onSave={saveCard}
            onSimulate={handleSimulateCard}
          />
        </TelemetryPanel>
      </section>

      {/* Secondary Bento Row: Top Correlated Edges Rail (8) + Upcoming Slate (4) */}
      <section className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Top Correlated Edges */}
        <TelemetryPanel
          as="section"
          variant="obsidian"
          padding="md"
          data-testid="top-correlated-edges"
          className="space-y-4 lg:col-span-8"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="telemetry-kicker flex items-center gap-1.5">
                <TrendingUp className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
                TOP CORRELATED PORTFOLIO EDGES
              </div>
              <h2 className="mt-0.5 font-display text-2xl text-[var(--text-primary)]">
                Gaussian Copula Alpha Rail
              </h2>
            </div>
            <Link href="/portfolio">
              <Button
                variant="secondary"
                size="xs"
                rightIcon={<ArrowRight className="h-3 w-3" />}
              >
                Full Portfolio Studio
              </Button>
            </Link>
          </div>

          {data.top_correlated_edges.length === 0 ? (
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-inset)] p-6 text-center text-sm text-[var(--text-secondary)]">
              No active correlated entries for this league filter.
            </div>
          ) : (
            <div className="space-y-3">
              {data.top_correlated_edges.slice(0, 5).map((entry) => {
                const tierMeta = PORTFOLIO_TIER_META[entry.tier];
                return (
                  <div
                    key={entry.entry_id}
                    className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-inset)] p-4 transition-colors hover:border-[var(--border-strong)]"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge variant="league" league={entry.league_id} size="xs">
                            {SPORT_META[entry.league_id].shortLabel}
                          </Badge>
                          <Badge variant="default" size="xs">
                            {tierMeta.shortLabel}
                          </Badge>
                          <span className="font-mono text-[11px] text-[var(--text-muted)]">
                            {entry.matchup_label}
                          </span>
                        </div>
                        <h3 className="font-sans text-sm font-semibold text-[var(--text-primary)]">
                          {entry.title}
                        </h3>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <WeatherGaugeBadge
                          riskScore={entry.weather_risk_score}
                          compact
                        />
                        <ConvictionBadge
                          score={entry.conviction_score}
                          tier={entry.conviction_tier}
                          size="sm"
                        />
                      </div>
                    </div>

                    <p className="mt-2 line-clamp-2 text-xs leading-relaxed text-[var(--text-secondary)]">
                      {entry.rationale}
                    </p>

                    <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-subtle)] pt-3">
                      <div className="flex flex-wrap items-center gap-4 font-mono text-xs tabular-nums">
                        <div>
                          <span className="block text-[9px] uppercase text-[var(--text-muted)]">
                            ODDS
                          </span>
                          <span className="font-semibold text-[var(--text-primary)]">
                            {formatAmericanOdds(entry.entry_american_odds)}
                          </span>
                        </div>
                        <div>
                          <span className="block text-[9px] uppercase text-[var(--text-muted)]">
                            EV (ADJ)
                          </span>
                          <span
                            className={cn(
                              "font-bold",
                              entry.ev_pct >= 0 ? "text-emerald-400" : "text-rose-400"
                            )}
                          >
                            {formatPct(entry.ev_pct, 1, true)}
                          </span>
                        </div>
                        <div>
                          <span className="block text-[9px] uppercase text-[var(--text-muted)]">
                            CORR PROB
                          </span>
                          <span className="text-[var(--text-primary)]">
                            {formatPct(entry.correlated_prob * 100, 1)}
                          </span>
                        </div>
                        {entry.bet_type === "parlay" && (
                          <div>
                            <span className="block text-[9px] uppercase text-[var(--text-muted)]">
                              LIFT
                            </span>
                            <span
                              className={cn(
                                "font-semibold",
                                entry.correlation_lift_pct >= 0
                                  ? "text-emerald-400"
                                  : "text-rose-400"
                              )}
                            >
                              {formatPct(entry.correlation_lift_pct, 1, true)}
                            </span>
                          </div>
                        )}
                        <div>
                          <span className="block text-[9px] uppercase text-[var(--text-muted)]">
                            KELLY STAKE
                          </span>
                          <span className="font-semibold text-[var(--accent-primary)]">
                            {formatUnits(entry.recommended_units, 2, false)}
                          </span>
                        </div>
                      </div>

                      <Button
                        variant="subtle"
                        size="xs"
                        onClick={() => handleSimulateEntry(entry)}
                        leftIcon={<FlaskConical className="h-3 w-3" />}
                        data-testid={`simulate-edge-${entry.entry_id}`}
                      >
                        Simulate in Quant Lab
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </TelemetryPanel>

        {/* Upcoming Slate Games & Weather Telemetry */}
        <TelemetryPanel
          as="section"
          variant="obsidian"
          padding="md"
          data-testid="upcoming-games-rail"
          className="space-y-4 lg:col-span-4"
        >
          <div>
            <div className="telemetry-kicker flex items-center gap-1.5">
              <Calendar className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
              SLATE SCHEDULE &amp; WEATHER
            </div>
            <h2 className="mt-0.5 font-display text-2xl text-[var(--text-primary)]">
              Upcoming Matchups
            </h2>
          </div>

          {data.upcoming_games.length === 0 ? (
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-inset)] p-5 text-center text-xs text-[var(--text-muted)]">
              No scheduled games found in current snapshot.
            </div>
          ) : (
            <div className="space-y-2.5">
              {data.upcoming_games.slice(0, 7).map((game) => (
                <Link
                  key={game.game_id}
                  href={`/quant?sport=${encodeURIComponent(game.league_id)}&game=${encodeURIComponent(game.game_id)}`}
                  className="telemetry-focus block rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-inset)] p-3 transition-colors hover:border-[var(--border-strong)]"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <Badge variant="league" league={game.league_id} size="xs">
                        {SPORT_META[game.league_id].shortLabel}
                      </Badge>
                      <span className="font-mono text-xs font-semibold text-[var(--text-primary)]">
                        {game.away_team_abbr} @ {game.home_team_abbr}
                      </span>
                    </div>
                    <WeatherGaugeBadge
                      telemetry={game.weather_telemetry}
                      riskScore={game.weather_telemetry?.risk_score ?? 8}
                      compact
                    />
                  </div>
                  <div className="mt-1.5 flex items-center justify-between gap-2 font-mono text-[10px] text-[var(--text-muted)]">
                    <span className="truncate">{game.venue}</span>
                    <span className="shrink-0 tabular-nums">
                      {formatKickoffTime(game.start_time_utc)}
                    </span>
                  </div>
                </Link>
              ))}
            </div>
          )}
        </TelemetryPanel>
      </section>
    </div>
  );
}
