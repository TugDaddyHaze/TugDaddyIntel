"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ArrowRight, BookOpen, Clock } from "lucide-react";
import type { ArticleSummary, ChartStateDirective } from "@contracts/types";
import {
  SPORT_META,
  ScrollDepthCard,
  formatAuthorPersona,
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

/**
 * Vary /stories cover chart art deterministically across cards (Quadrant Scatter,
 * Rolling Trajectory Spark, Distribution Split Bar) instead of repeating identical
 * scatter thumbnails on every magazine cover.
 */
function varyCoverChartDirective(
  directive: ChartStateDirective,
  cardIndex: number
): ChartStateDirective {
  const mode = cardIndex % 3;
  if (mode === 0 || directive.dataset.length < 3) {
    return directive;
  }

  if (mode === 1) {
    // Trajectory Spark (rolling_trend) sorted cleanly by x-coordinate with fresh domain
    const sorted = [...directive.dataset]
      .sort((a, b) => a.x - b.x)
      .slice(0, 10)
      .map((pt, idx) => ({
        ...pt,
        x: idx + 1,
        group: "Trajectory",
      }));
    const nextTitle = directive.title
      .replace(/Peer Quadrant/i, "Trajectory Spark")
      .replace(/Quadrant/i, "Trajectory");
    return {
      ...directive,
      title: nextTitle,
      chart_type: "rolling_trend",
      x_label: "Sample Sequence",
      axis_focus: null,
      reference_line_x: null,
      dataset: sorted,
      annotation_callouts: [],
    };
  }

  // Distribution Split Bar (split_bar) highlighting top 5 highest-signal peers
  const ranked = [...directive.dataset]
    .sort((a, b) => {
      const aHl = a.is_highlight ? 1 : 0;
      const bHl = b.is_highlight ? 1 : 0;
      if (aHl !== bHl) return bHl - aHl;
      return Math.abs(b.y) - Math.abs(a.y);
    })
    .slice(0, 5)
    .map((pt) => ({
      ...pt,
      label: pt.label.replace(/\s*\([^)]*\)$/, ""),
    }));
  const nextTitle = directive.title
    .replace(/Peer Quadrant/i, "Distribution Split")
    .replace(/Quadrant/i, "Split");
  return {
    ...directive,
    title: nextTitle,
    chart_type: "split_bar",
    axis_focus: null,
    reference_line_x: null,
    dataset: ranked,
    annotation_callouts: [],
  };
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
        <TelemetrySkeleton lines={1} heightClass="min-h-[56px]" />
        <TelemetrySkeleton lines={5} heightClass="min-h-[340px]" />
        <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
          <TelemetrySkeleton lines={4} heightClass="min-h-[280px]" />
          <TelemetrySkeleton lines={4} heightClass="min-h-[280px]" />
        </div>
      </div>
    );
  }

  if (error && articles.length === 0) {
    return (
      <TelemetryErrorState
        title="Editorial Stories Unavailable"
        message={error}
        onRetry={() => void loadArticles()}
      />
    );
  }

  const [leadArticle, ...restArticles] = articles;

  return (
    <div className="space-y-6" data-testid="stories-index-view">
      {/* Crisp 1-Row Editorial Magazine Masthead (Zero redundant subtitle or duplicate Grounded badge!) */}
      <section className="flex items-baseline justify-between gap-4 border-b-2 border-[var(--border-strong)] pb-3">
        <h1 className="font-display text-3xl font-extrabold uppercase leading-none tracking-tight text-[var(--text-primary)] sm:text-5xl">
          {meta.shortLabel === "ALL" ? "Research Magazine" : `${meta.shortLabel} Magazine`}
        </h1>
        <div className="shrink-0 font-mono text-xs font-bold uppercase tabular-nums text-[var(--accent-primary)]">
          {articles.length} {articles.length === 1 ? "Issue" : "Issues"}
        </div>
      </section>

      {articles.length === 0 ? (
        <div className="rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-10 text-center">
          <BookOpen className="mx-auto mb-3 h-7 w-7 text-[var(--text-muted)]" />
          <h2 className="font-display text-2xl font-extrabold text-[var(--text-primary)]">
            No Published Stories in {meta.label}
          </h2>
        </div>
      ) : (
        <>
          {/* Lead High-Contrast Athletic Poster Cover */}
          {leadArticle && (
            <ScrollDepthCard disableDepth data-testid="lead-story-card">
              <article className="overflow-hidden rounded-[6px] border-2 border-[var(--border-strong)] bg-[#101218] shadow-[7px_7px_0_rgba(0,0,0,0.48)]">
                <div
                  className="flex flex-wrap items-center justify-between gap-2 px-5 py-2.5 font-mono text-[11px] font-bold uppercase tracking-wider"
                  style={{
                    backgroundColor: SPORT_META[leadArticle.league_id].primary,
                    color: leadArticle.league_id === "mlb" ? "#FFFFFF" : "#090A0D",
                  }}
                >
                  <span>
                    COVER ISSUE · {SPORT_META[leadArticle.league_id].shortLabel} ·{" "}
                    {leadArticle.week_or_slate}
                  </span>
                  <span className="inline-flex items-center gap-1.5 tabular-nums">
                    <Clock className="h-3.5 w-3.5" />
                    {leadArticle.reading_time_min} MIN ·{" "}
                    {formatPct(leadArticle.fact_audit_pass_rate, 0)} GROUNDED
                  </span>
                </div>

                <div className="grid grid-cols-1 items-center gap-6 p-5 sm:p-6 lg:grid-cols-12">
                  <div className="space-y-3.5 lg:col-span-6">
                    <Link
                      href={`/stories/read?slug=${encodeURIComponent(leadArticle.slug)}`}
                      className="group block"
                      data-testid={`story-link-${leadArticle.slug}`}
                    >
                      <h2 className="font-display text-3xl font-extrabold leading-[0.98] tracking-tight text-[var(--text-primary)] transition-colors group-hover:text-[var(--accent-primary)] sm:text-5xl">
                        {leadArticle.title}
                      </h2>
                    </Link>

                    <p className="text-sm leading-relaxed text-[var(--text-secondary)]">
                      {leadArticle.dek}
                    </p>

                    <blockquote
                      className="border-l-4 pl-3.5 text-xs font-medium leading-relaxed text-[var(--text-primary)]"
                      style={{ borderColor: SPORT_META[leadArticle.league_id].primary }}
                    >
                      {leadArticle.hero_thesis}
                    </blockquote>

                    {leadArticle.key_stat_badges.length > 0 && (
                      <div className="flex flex-wrap gap-2">
                        {leadArticle.key_stat_badges.slice(0, 4).map((stat) => (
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
                                <span
                                  className="ml-1.5 text-[10px]"
                                  style={{ color: SPORT_META[leadArticle.league_id].primary }}
                                >
                                  {stat.delta}
                                </span>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}

                    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-hairline)] pt-3">
                      <div className="flex items-center gap-2 font-mono text-[11px] text-[var(--text-muted)]">
                        <span>{formatAuthorPersona(leadArticle.author_persona)}</span>
                        <span>·</span>
                        <span>{formatPublishedDate(leadArticle.published_at_utc)}</span>
                      </div>
                      <Link
                        href={`/stories/read?slug=${encodeURIComponent(leadArticle.slug)}`}
                        className="telemetry-focus inline-flex items-center gap-1.5 rounded-[4px] bg-[var(--accent-primary)] px-4 py-2 font-display text-sm font-extrabold uppercase tracking-wider text-[var(--accent-ink)] hover:opacity-90"
                      >
                        <span>Read Story</span>
                        <ArrowRight className="h-4 w-4" />
                      </Link>
                    </div>
                  </div>

                  <div className="lg:col-span-6">
                    <ScrollytellingChartStage
                      directive={varyCoverChartDirective(leadArticle.preview_chart, 0)}
                      sport={leadArticle.league_id}
                      compact
                    />
                  </div>
                </div>
              </article>
            </ScrollDepthCard>
          )}

          {/* Athletic Poster Feature Grid (Varied Cover Chart Types: Scatter / Trajectory / Split Bar) */}
          {restArticles.length > 0 && (
            <section
              aria-label="Published Research Stories"
              className="grid grid-cols-1 gap-5 md:grid-cols-2"
            >
              {restArticles.map((article, idx) => {
                const leaguePalette = SPORT_META[article.league_id];
                const variedDirective = varyCoverChartDirective(
                  article.preview_chart,
                  idx + 1
                );
                return (
                  <ScrollDepthCard key={article.article_id} leagueId={article.league_id}>
                    <article className="flex h-full flex-col justify-between overflow-hidden rounded-[6px] border-2 border-[var(--border-strong)] bg-[#101218] shadow-[5px_5px_0_rgba(0,0,0,0.42)]">
                      <div
                        className="flex items-center justify-between px-4 py-2 font-mono text-[10px] font-bold uppercase tracking-wider"
                        style={{
                          backgroundColor: leaguePalette.primary,
                          color: article.league_id === "mlb" ? "#FFFFFF" : "#090A0D",
                        }}
                      >
                        <span>
                          {leaguePalette.shortLabel} · {article.week_or_slate}
                        </span>
                        <span>{formatPct(article.fact_audit_pass_rate, 0)} Grounded</span>
                      </div>

                      <div className="flex flex-1 flex-col justify-between gap-4 p-4">
                        <div className="space-y-2.5">
                          <Link
                            href={`/stories/read?slug=${encodeURIComponent(article.slug)}`}
                            className="group block"
                            data-testid={`story-link-${article.slug}`}
                          >
                            <h3 className="font-display text-2xl font-extrabold leading-tight tracking-tight text-[var(--text-primary)] transition-colors group-hover:text-[var(--accent-primary)]">
                              {article.title}
                            </h3>
                          </Link>
                          <p className="line-clamp-2 text-xs leading-relaxed text-[var(--text-secondary)]">
                            {article.dek}
                          </p>

                          <ScrollytellingChartStage
                            directive={variedDirective}
                            sport={article.league_id}
                            compact
                          />
                        </div>

                        <div className="flex items-center justify-between gap-2 border-t border-[var(--border-hairline)] pt-3">
                          <span className="font-mono text-[11px] text-[var(--text-muted)]">
                            {article.reading_time_min} min · {formatPublishedDate(article.published_at_utc)}
                          </span>
                          <Link
                            href={`/stories/read?slug=${encodeURIComponent(article.slug)}`}
                            className="inline-flex items-center gap-1 font-display text-xs font-extrabold uppercase tracking-wider text-[var(--accent-primary)] hover:underline"
                          >
                            <span>Read</span>
                            <ArrowRight className="h-3.5 w-3.5" />
                          </Link>
                        </div>
                      </div>
                    </article>
                  </ScrollDepthCard>
                );
              })}
            </section>
          )}
        </>
      )}
    </div>
  );
}
