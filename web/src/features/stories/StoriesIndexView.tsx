"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ArrowRight, BookOpen, Clock, ShieldCheck } from "lucide-react";
import type { ArticleSummary } from "@contracts/types";
import {
  Badge,
  Button,
  SPORT_META,
  TelemetryPanel,
  formatPct,
  useSportTheme,
} from "@/design-system";
import { ScrollytellingChartStage } from "@/components/charts";
import { getArticles } from "@/features/shared/api";
import { useTelemetryRefreshToken } from "@/features/shared/telemetryBus";
import {
  TelemetryErrorState,
  TelemetrySkeleton,
} from "@/features/shared/TelemetryStates";

function formatPublishedDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

export function StoriesIndexView() {
  const { sport, meta } = useSportTheme();
  const refreshToken = useTelemetryRefreshToken();

  const [articles, setArticles] = useState<ArticleSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadArticles = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await getArticles(sport, 30);
      setArticles(response.articles);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Unable to load Scrollytelling stories index."
      );
    } finally {
      setLoading(false);
    }
  }, [sport]);

  useEffect(() => {
    void loadArticles();
  }, [loadArticles, refreshToken]);

  if (loading && articles.length === 0) {
    return (
      <div className="space-y-6">
        <TelemetrySkeleton lines={2} heightClass="min-h-[110px]" />
        <TelemetrySkeleton lines={5} heightClass="min-h-[340px]" />
        <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
          <TelemetrySkeleton lines={4} heightClass="min-h-[300px]" />
          <TelemetrySkeleton lines={4} heightClass="min-h-[300px]" />
        </div>
      </div>
    );
  }

  if (error && articles.length === 0) {
    return (
      <TelemetryErrorState
        title="Editorial Stories Feed Unavailable"
        message={error}
        onRetry={() => void loadArticles()}
      />
    );
  }

  const [leadArticle, ...restArticles] = articles;

  return (
    <div className="space-y-8" data-testid="stories-index-view">
      {/* Magazine Masthead */}
      <section className="flex flex-col justify-between gap-4 border-b border-[var(--border-hairline)] pb-5 md:flex-row md:items-end">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="league" league={sport} size="sm">
              {meta.shortLabel} EDITORIAL STUDIO
            </Badge>
            <Badge variant="positive" size="xs" icon={<ShieldCheck className="h-3 w-3" />}>
              100% FACT-GROUNDING GATE
            </Badge>
          </div>
          <h1 className="mt-2 font-display text-3xl leading-tight text-[var(--text-primary)] sm:text-5xl">
            Scrollytelling Research Desk
          </h1>
          <p className="mt-2 max-w-2xl text-sm leading-relaxed text-[var(--text-secondary)]">
            Long-form visual investigations triggered by statistical z-score anomalies, regression
            divergences, and game-script covariance shifts across {meta.label}.
          </p>
        </div>

        <div className="font-mono text-xs tabular-nums text-[var(--text-muted)]">
          {articles.length} PUBLISHED {articles.length === 1 ? "FEATURE" : "FEATURES"}
        </div>
      </section>

      {articles.length === 0 ? (
        <TelemetryPanel variant="obsidian" padding="lg" className="text-center">
          <BookOpen className="mx-auto mb-3 h-7 w-7 text-[var(--text-muted)]" />
          <h2 className="font-display text-2xl text-[var(--text-primary)]">
            No Published Stories in {meta.label}
          </h2>
          <p className="mt-1 text-sm text-[var(--text-secondary)]">
            Switch leagues in the top bar or check the Ops Drawer to verify published snapshots.
          </p>
        </TelemetryPanel>
      ) : (
        <>
          {/* Lead Cover Feature */}
          {leadArticle && (
            <TelemetryPanel
              as="article"
              variant="obsidian"
              padding="lg"
              accentTopBar
              interactive
              data-testid="lead-story-card"
            >
              <div className="grid grid-cols-1 items-center gap-6 lg:grid-cols-12">
                <div className="space-y-4 lg:col-span-6">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant="league" league={leadArticle.league_id} size="xs">
                      COVER STORY · {SPORT_META[leadArticle.league_id].shortLabel}
                    </Badge>
                    <Badge variant="default" size="xs">
                      {leadArticle.week_or_slate}
                    </Badge>
                    <span className="inline-flex items-center gap-1 font-mono text-[11px] tabular-nums text-[var(--text-muted)]">
                      <Clock className="h-3 w-3" />
                      {leadArticle.reading_time_min} min
                    </span>
                  </div>

                  <Link
                    href={`/stories/read?slug=${encodeURIComponent(leadArticle.slug)}`}
                    className="group block"
                    data-testid={`story-link-${leadArticle.slug}`}
                  >
                    <h2 className="font-display text-3xl leading-[1.1] text-[var(--text-primary)] transition-colors group-hover:text-[var(--accent-primary)] sm:text-4xl">
                      {leadArticle.title}
                    </h2>
                  </Link>

                  <p className="text-sm leading-relaxed text-[var(--text-secondary)]">
                    {leadArticle.dek}
                  </p>

                  <blockquote className="border-l-2 border-[var(--accent-primary)] pl-3.5 text-xs italic leading-relaxed text-[var(--text-secondary)]">
                    {leadArticle.hero_thesis}
                  </blockquote>

                  {leadArticle.key_stat_badges.length > 0 && (
                    <div className="flex flex-wrap gap-2">
                      {leadArticle.key_stat_badges.slice(0, 4).map((stat) => (
                        <div
                          key={`${stat.label}-${stat.value}`}
                          className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-inset)] px-2.5 py-1.5"
                        >
                          <div className="font-mono text-[9px] uppercase text-[var(--text-muted)]">
                            {stat.label}
                          </div>
                          <div className="font-mono text-xs font-bold tabular-nums text-[var(--text-primary)]">
                            {stat.value}
                            {stat.delta && (
                              <span className="ml-1.5 text-[10px] font-medium text-[var(--accent-primary)]">
                                {stat.delta}
                              </span>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
                    <div className="flex items-center gap-2 font-mono text-[11px] text-[var(--text-muted)]">
                      <span>{leadArticle.author_persona}</span>
                      <span>·</span>
                      <span>{formatPublishedDate(leadArticle.published_at_utc)}</span>
                    </div>
                    <Link
                      href={`/stories/read?slug=${encodeURIComponent(leadArticle.slug)}`}
                    >
                      <Button
                        variant="primary"
                        size="sm"
                        rightIcon={<ArrowRight className="h-3.5 w-3.5" />}
                      >
                        Read Investigation
                      </Button>
                    </Link>
                  </div>
                </div>

                <div className="lg:col-span-6">
                  <ScrollytellingChartStage
                    directive={leadArticle.preview_chart}
                    sport={leadArticle.league_id}
                    compact
                  />
                </div>
              </div>
            </TelemetryPanel>
          )}

          {/* Editorial Grid */}
          {restArticles.length > 0 && (
            <section
              aria-label="Published Research Stories"
              className="grid grid-cols-1 gap-5 md:grid-cols-2"
            >
              {restArticles.map((article) => (
                <TelemetryPanel
                  key={article.article_id}
                  as="article"
                  variant="obsidian"
                  padding="md"
                  interactive
                  className="flex flex-col justify-between gap-4"
                >
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge variant="league" league={article.league_id} size="xs">
                          {SPORT_META[article.league_id].shortLabel}
                        </Badge>
                        <Badge variant="default" size="xs">
                          {article.week_or_slate}
                        </Badge>
                        <Badge
                          variant="positive"
                          size="xs"
                          icon={<ShieldCheck className="h-3 w-3" />}
                        >
                          {formatPct(article.fact_audit_pass_rate * 100, 0)}
                        </Badge>
                      </div>
                      <span className="font-mono text-[11px] tabular-nums text-[var(--text-muted)]">
                        {article.reading_time_min} min
                      </span>
                    </div>

                    <Link
                      href={`/stories/read?slug=${encodeURIComponent(article.slug)}`}
                      className="group block"
                      data-testid={`story-link-${article.slug}`}
                    >
                      <h2 className="font-display text-2xl leading-snug text-[var(--text-primary)] transition-colors group-hover:text-[var(--accent-primary)]">
                        {article.title}
                      </h2>
                    </Link>

                    <p className="line-clamp-2 text-xs leading-relaxed text-[var(--text-secondary)]">
                      {article.dek}
                    </p>

                    {article.key_stat_badges.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {article.key_stat_badges.slice(0, 3).map((stat) => (
                          <span
                            key={`${stat.label}-${stat.value}`}
                            className="inline-flex items-center gap-1 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-inset)] px-2 py-0.5 font-mono text-[10px] tabular-nums"
                          >
                            <span className="text-[var(--text-muted)]">{stat.label}:</span>
                            <strong className="text-[var(--text-primary)]">
                              {stat.value}
                            </strong>
                          </span>
                        ))}
                      </div>
                    )}
                  </div>

                  <ScrollytellingChartStage
                    directive={article.preview_chart}
                    sport={article.league_id}
                    compact
                  />

                  <div className="flex items-center justify-between gap-2 border-t border-[var(--border-hairline)] pt-3">
                    <span className="font-mono text-[10px] text-[var(--text-muted)]">
                      {article.author_persona} · {formatPublishedDate(article.published_at_utc)}
                    </span>
                    <Link
                      href={`/stories/read?slug=${encodeURIComponent(article.slug)}`}
                      className="inline-flex items-center gap-1 font-mono text-xs font-semibold text-[var(--accent-primary)] hover:underline"
                    >
                      <span>Open Story</span>
                      <ArrowRight className="h-3.5 w-3.5" />
                    </Link>
                  </div>
                </TelemetryPanel>
              ))}
            </section>
          )}
        </>
      )}
    </div>
  );
}
