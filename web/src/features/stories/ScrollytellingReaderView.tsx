"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  ArrowLeft,
  ChevronDown,
  ChevronUp,
  Clock,
  FlaskConical,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import type { ScrollytellingArticle } from "@contracts/types";
import {
  Button,
  SPORT_META,
  TeamMonogramBadge,
  cn,
  formatAmericanOdds,
  formatAuthorPersona,
  formatPct,
  getTeamPalette,
  useSportTheme,
} from "@/design-system";
import { ScrollytellingChartStage } from "@/components/charts";
import { getArticleBySlug, getArticles } from "@/features/shared/api";
import { buildQuantHandoffUrl } from "@/features/shared/quantHandoff";
import { useTelemetryRefreshToken } from "@/features/shared/telemetryBus";
import {
  TelemetryErrorState,
  TelemetrySkeleton,
} from "@/features/shared/TelemetryStates";

/** Render safe inline bold/italic/code markdown spans without raw HTML injection. */
function renderInlineMarkdown(text: string): React.ReactNode[] {
  const tokenRegex = /(\*\*[^*]+\*\*|`[^`]+`|\*[^*]+\*)/g;
  const parts = text.split(tokenRegex);
  return parts.map((part, idx) => {
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      return (
        <strong key={idx} className="font-semibold text-[var(--text-primary)]">
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
      return (
        <code
          key={idx}
          className="rounded border border-[var(--border-hairline)] bg-[var(--bg-inset)] px-1.5 py-0.5 font-mono text-[0.88em] text-[var(--accent-primary)]"
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    if (part.startsWith("*") && part.endsWith("*") && part.length > 2) {
      return (
        <em key={idx} className="italic text-[var(--text-primary)]">
          {part.slice(1, -1)}
        </em>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

function MarkdownBody({ markdown }: { markdown: string }) {
  const blocks = markdown
    .split(/\n\s*\n/)
    .map((block) => block.trim())
    .filter(Boolean);

  return (
    <div className="space-y-3.5 text-[15px] leading-[1.75] text-[var(--text-secondary)]">
      {blocks.map((block, idx) => {
        const lines = block.split("\n").map((l) => l.trim());
        const isBulletList = lines.every(
          (l) => l.startsWith("- ") || l.startsWith("* ")
        );
        if (isBulletList) {
          return (
            <ul key={idx} className="space-y-1.5 pl-4">
              {lines.map((line, lineIdx) => (
                <li
                  key={lineIdx}
                  className="list-disc marker:text-[var(--accent-primary)]"
                >
                  {renderInlineMarkdown(line.slice(2))}
                </li>
              ))}
            </ul>
          );
        }
        return <p key={idx}>{renderInlineMarkdown(block)}</p>;
      })}
    </div>
  );
}

export function ScrollytellingReaderView() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const slugParam = searchParams.get("slug")?.trim() || "";
  const { sport } = useSportTheme();
  const refreshToken = useTelemetryRefreshToken();

  const [article, setArticle] = useState<ScrollytellingArticle | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activeStepIndex, setActiveStepIndex] = useState(0);
  const [mobileChartExpanded, setMobileChartExpanded] = useState(false);

  const stepRefs = useRef<Array<HTMLElement | null>>([]);

  const loadArticle = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      let targetSlug = slugParam;
      if (!targetSlug) {
        const list = await getArticles(sport, 1);
        targetSlug = list.articles[0]?.slug ?? "";
      }
      if (!targetSlug) {
        setArticle(null);
        setError("No story slug specified and no published stories found.");
        return;
      }
      const loaded = await getArticleBySlug(targetSlug);
      setArticle(loaded);
      setActiveStepIndex(0);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Unable to load Scrollytelling article."
      );
      setArticle(null);
    } finally {
      setLoading(false);
    }
  }, [slugParam, sport]);

  useEffect(() => {
    void loadArticle();
  }, [loadArticle, refreshToken]);

  // IntersectionObserver driving sticky chart stage transitions as the reader scrolls
  useEffect(() => {
    if (!article || article.steps.length === 0) return;
    if (typeof IntersectionObserver === "undefined") return;

    const observer = new IntersectionObserver(
      (entries) => {
        let bestIdx: number | null = null;
        let bestRatio = 0;
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const rawIdx = entry.target.getAttribute("data-step-index");
          const idx = rawIdx !== null ? Number(rawIdx) : NaN;
          if (!Number.isNaN(idx) && entry.intersectionRatio >= bestRatio) {
            bestRatio = entry.intersectionRatio;
            bestIdx = idx;
          }
        }
        if (bestIdx !== null) {
          setActiveStepIndex(bestIdx);
        }
      },
      {
        rootMargin: "-22% 0px -42% 0px",
        threshold: [0.15, 0.4, 0.7],
      }
    );

    const nodes = stepRefs.current;
    for (const node of nodes) {
      if (node) observer.observe(node);
    }
    return () => observer.disconnect();
  }, [article]);

  const jumpToStep = (index: number) => {
    setActiveStepIndex(index);
    const el = stepRefs.current[index];
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  };

  const handleLaunchQuantLab = () => {
    if (!article) return;
    router.push(buildQuantHandoffUrl(article.portfolio_angle.quant_handoff));
  };

  if (loading && !article) {
    return (
      <div className="space-y-6" data-testid="story-reader-loading">
        <TelemetrySkeleton lines={3} heightClass="min-h-[180px]" />
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <TelemetrySkeleton className="lg:col-span-5" heightClass="min-h-[420px]" lines={6} />
          <TelemetrySkeleton className="lg:col-span-7" heightClass="min-h-[420px]" lines={4} />
        </div>
      </div>
    );
  }

  if (error || !article) {
    return (
      <div className="space-y-4">
        <Link
          href="/stories"
          className="inline-flex items-center gap-1.5 font-mono text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to Stories Index
        </Link>
        <TelemetryErrorState
          title="Story Not Found"
          message={error || "The requested investigation could not be located."}
          onRetry={() => void loadArticle()}
        />
      </div>
    );
  }

  const activeStep = article.steps[activeStepIndex] ?? article.steps[0];
  const leagueMeta = SPORT_META[article.league_id];
  const passRatePct = article.fact_audit.pass_rate;

  return (
    <article className="space-y-8" data-testid="scrollytelling-reader">
      {/* Top Breadcrumb & Provenance Strip */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          href="/stories"
          className="telemetry-focus inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-1.5 font-mono text-xs text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          All Stories
        </Link>

        {/* Fact-Grounding Provenance Badge */}
        <div
          data-testid="fact-grounding-badge"
          className="inline-flex flex-wrap items-center gap-2 rounded-full border border-emerald-500/35 bg-emerald-500/10 px-3 py-1 font-mono text-[11px] tabular-nums text-emerald-300"
        >
          <ShieldCheck className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="font-semibold">
            {formatPct(passRatePct, 0)} Grounded
          </span>
          <span className="text-emerald-300/75">
            · {article.fact_audit.verified_count}/
            {article.fact_audit.total_numbers_checked} facts verified
          </span>
          <span className="hidden text-emerald-300/65 sm:inline">
            · {article.generation_mode}
          </span>
        </div>
      </div>

      {/* Direction B Athletic Poster Hero Header */}
      <header className="space-y-4 overflow-hidden rounded-[6px] border-2 border-[var(--border-strong)] bg-[#101218] shadow-[6px_6px_0_rgba(0,0,0,0.48)]">
        <div
          className="flex flex-wrap items-center justify-between gap-2 px-5 py-2.5 font-mono text-[11px] font-bold uppercase tracking-wider"
          style={{
            backgroundColor: leagueMeta.primary,
            color: article.league_id === "mlb" ? "#FFFFFF" : "#090A0D",
          }}
        >
          <span>
            {leagueMeta.shortLabel} INVESTIGATION · {article.week_or_slate} · SEASON{" "}
            {article.season}
          </span>
          <span className="inline-flex items-center gap-1.5 tabular-nums">
            <Clock className="h-3.5 w-3.5" />
            {article.reading_time_min} MIN · BY{" "}
            {formatAuthorPersona(article.author_persona).toUpperCase()}
          </span>
        </div>

        <div className="space-y-4 p-5 sm:p-6">
          <h1 className="max-w-4xl font-display text-3xl font-extrabold leading-[0.96] tracking-tight text-[var(--text-primary)] sm:text-5xl">
            {article.title}
          </h1>

          <p className="max-w-3xl text-base leading-relaxed text-[var(--text-secondary)] sm:text-lg">
            {article.dek}
          </p>

          <blockquote
            className="max-w-3xl border-l-4 bg-[#07080B] px-4 py-3 text-sm font-medium leading-relaxed text-[var(--text-primary)]"
            style={{ borderColor: leagueMeta.primary }}
          >
            “{article.hero_thesis}”
          </blockquote>

          {article.key_stat_badges.length > 0 && (
            <div className="flex flex-wrap gap-2.5 pt-1">
              {article.key_stat_badges.map((stat) => (
                <div
                  key={`${stat.label}-${stat.value}`}
                  className="rounded-[4px] border border-white/10 bg-[#07080B] px-3.5 py-2"
                >
                  <div className="font-mono text-[9px] font-bold uppercase tracking-widest text-[var(--text-muted)]">
                    {stat.label}
                  </div>
                  <div className="mt-0.5 flex items-baseline gap-2 font-mono text-sm font-extrabold tabular-nums text-[var(--text-primary)]">
                    <span>{stat.value}</span>
                    {stat.delta && (
                      <span
                        className="text-xs font-bold"
                        style={{ color: leagueMeta.primary }}
                      >
                        {stat.delta}
                      </span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </header>

      {/* Inline Non-Sticky Chart Preview on Mobile (< lg) so readers see data immediately without sticky occlusion */}
      {activeStep && !mobileChartExpanded && (
        <div className="lg:hidden">
          <ScrollytellingChartStage
            directive={activeStep.chart_directive}
            sport={article.league_id}
            stepIndex={activeStepIndex}
            totalSteps={article.steps.length}
            compact
          />
        </div>
      )}

      {/* Mobile Compact Sticky Chapter Switcher & Optional Pinned Chart Drawer (< lg) */}
      {activeStep && (
        <div className="sticky top-[54px] z-30 lg:hidden">
          <div className="rounded-[6px] border-2 border-[var(--border-strong)] bg-[#090A0D]/95 p-2 shadow-2xl backdrop-blur-lg">
            <div className="flex items-center justify-between gap-2">
              <div className="no-scrollbar flex items-center gap-1.5 overflow-x-auto">
                {article.steps.map((step, idx) => (
                  <button
                    key={step.step_index}
                    type="button"
                    onClick={() => jumpToStep(idx)}
                    className={cn(
                      "shrink-0 rounded-[4px] px-2.5 py-0.5 font-mono text-[10px] font-bold tabular-nums transition-colors",
                      idx === activeStepIndex
                        ? "bg-[var(--accent-primary)] text-[var(--accent-ink)]"
                        : "bg-[var(--bg-elevated)] text-[var(--text-secondary)]"
                    )}
                  >
                    {String(idx + 1).padStart(2, "0")}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => setMobileChartExpanded((prev) => !prev)}
                className="inline-flex shrink-0 items-center gap-1 rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2 py-1 font-mono text-[10px] font-bold text-[var(--text-primary)]"
              >
                {mobileChartExpanded ? (
                  <>
                    <span>Hide Pin</span>
                    <ChevronUp className="h-3 w-3" />
                  </>
                ) : (
                  <>
                    <span>Pin Chart</span>
                    <ChevronDown className="h-3 w-3" />
                  </>
                )}
              </button>
            </div>

            {mobileChartExpanded && (
              <div className="mt-2">
                <ScrollytellingChartStage
                  directive={activeStep.chart_directive}
                  sport={article.league_id}
                  stepIndex={activeStepIndex}
                  totalSteps={article.steps.length}
                  compact
                />
              </div>
            )}
          </div>
        </div>
      )}

      {/* Split-Screen Scrollytelling Narrative (left) + Sticky Animated Chart Stage (right) */}
      <div className="grid grid-cols-1 items-start gap-8 lg:grid-cols-12">
        {/* Left Scrolling Narrative Column */}
        <div className="space-y-6 lg:col-span-5">
          {/* Desktop Chapter Progress Pills */}
          <div className="hidden flex-wrap items-center gap-1.5 lg:flex">
            {article.steps.map((step, idx) => (
              <button
                key={step.step_index}
                type="button"
                onClick={() => jumpToStep(idx)}
                className={cn(
                  "telemetry-focus rounded-[4px] border px-2.5 py-1 font-mono text-[10px] font-bold tabular-nums transition-colors",
                  idx === activeStepIndex
                    ? "border-[var(--accent-primary)] bg-[var(--accent-primary)] text-[var(--accent-ink)]"
                    : "border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                )}
              >
                {String(idx + 1).padStart(2, "0")} · {step.chapter_kicker}
              </button>
            ))}
          </div>

          {article.steps.map((step, idx) => {
            const isActive = idx === activeStepIndex;
            return (
              <section
                key={step.step_index}
                ref={(el) => {
                  stepRefs.current[idx] = el;
                }}
                data-step-index={idx}
                data-testid={`story-step-${idx}`}
                onClick={() => setActiveStepIndex(idx)}
                className={cn(
                  "cursor-pointer rounded-[6px] border-2 p-5 transition-all duration-300 sm:p-6 lg:min-h-[42vh]",
                  isActive
                    ? "border-[var(--border-strong)] border-l-4 border-l-[var(--accent-primary)] bg-[#101218] shadow-[6px_6px_0_rgba(0,0,0,0.48)]"
                    : "border-[var(--border-hairline)] bg-[#101218]/65 opacity-75 hover:opacity-100"
                )}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-[10px] font-bold uppercase tracking-[0.14em] text-[var(--accent-primary)]">
                    CHAPTER {String(idx + 1).padStart(2, "0")} · {step.chapter_kicker}
                  </span>
                  {isActive && (
                    <span className="h-2 w-2 rounded-full bg-[var(--accent-primary)]" />
                  )}
                </div>

                <h2 className="mt-2 font-display text-2xl font-extrabold leading-tight text-[var(--text-primary)] sm:text-3xl">
                  {step.heading}
                </h2>

                <div className="mt-4">
                  <MarkdownBody markdown={step.body_markdown} />
                </div>

                {step.pull_quote && (
                  <blockquote
                    className="mt-5 rounded-[4px] border border-white/10 border-l-4 bg-[#07080B] p-4 font-display text-xl font-bold leading-snug text-[var(--text-primary)]"
                    style={{ borderLeftColor: leagueMeta.primary }}
                  >
                    “{step.pull_quote}”
                  </blockquote>
                )}
              </section>
            );
          })}
        </div>

        {/* Right Sticky Animated Chart Stage (Desktop) */}
        {activeStep && (
          <div className="hidden lg:sticky lg:top-20 lg:col-span-7 lg:block">
            <ScrollytellingChartStage
              directive={activeStep.chart_directive}
              sport={article.league_id}
              stepIndex={activeStepIndex}
              totalSteps={article.steps.length}
            />
          </div>
        )}
      </div>

      {/* Bottom Direction B Sculptural Notched "Test This Thesis in Quant Lab" Stub */}
      {(() => {
        const handoffLegs = article.portfolio_angle.quant_handoff.legs;
        const primaryTeam = getTeamPalette(
          handoffLegs[0]?.team_abbr,
          article.league_id
        );
        return (
          <section
            data-testid="story-quant-handoff-card"
            className="ticket-slip"
          >
            <div
              className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5"
              style={{
                backgroundColor: primaryTeam.stubBg,
                color: primaryTeam.textOnStub,
              }}
            >
              <div>
                <div className="flex items-center gap-1.5 font-mono text-[10px] font-bold uppercase tracking-widest opacity-85">
                  <Sparkles className="h-3.5 w-3.5" />
                  <span>
                    ACTIONABLE PORTFOLIO THESIS ·{" "}
                    {article.portfolio_angle.quant_handoff.matchup_label}
                  </span>
                </div>
                <h2 className="mt-0.5 font-display text-2xl font-extrabold leading-none sm:text-3xl">
                  Test This Thesis in Quant Lab
                </h2>
              </div>

              <div className="flex items-center gap-4 rounded-[4px] bg-black/30 px-3.5 py-2 font-mono tabular-nums text-white">
                <div>
                  <div className="text-[9px] uppercase opacity-75">EXPECTED EV</div>
                  <div
                    className={cn(
                      "text-base font-extrabold",
                      article.portfolio_angle.expected_ev_pct >= 0
                        ? "text-emerald-300"
                        : "text-rose-300"
                    )}
                  >
                    {formatPct(article.portfolio_angle.expected_ev_pct, 1, true)}
                  </div>
                </div>
                <span className="h-6 w-px bg-white/20" aria-hidden="true" />
                <div>
                  <div className="text-[9px] uppercase opacity-75">CORR LIFT</div>
                  <div className="text-base font-extrabold text-amber-300">
                    {formatPct(article.portfolio_angle.correlation_lift_pct, 1, true)}
                  </div>
                </div>
              </div>
            </div>

            <div
              aria-hidden="true"
              className="h-[2px] w-full"
              style={{ backgroundColor: primaryTeam.secondary }}
            />

            <div className="space-y-4 p-5">
              <p className="text-sm leading-relaxed text-[var(--ticket-ink-soft)]">
                {article.portfolio_angle.thesis_summary}
              </p>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {handoffLegs.map((leg, idx) => {
                  const legTeam = getTeamPalette(leg.team_abbr, article.league_id);
                  return (
                    <div
                      key={`${leg.entity_id}-${leg.stat_key}-${idx}`}
                      className="flex items-center justify-between gap-2 rounded-[4px] border border-[var(--ticket-border)] bg-[var(--ticket-paper-card)] px-3 py-2 font-mono text-xs tabular-nums"
                      style={{
                        borderLeftWidth: "3px",
                        borderLeftColor: legTeam.primary,
                      }}
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <TeamMonogramBadge
                          playerName={leg.entity_name}
                          teamAbbr={leg.team_abbr}
                          leagueId={article.league_id}
                          size="xs"
                        />
                        <div className="min-w-0">
                          <div className="truncate font-sans text-xs font-bold text-[var(--ticket-ink)]">
                            {leg.entity_name}
                          </div>
                          <div className="truncate text-[10px] font-semibold text-[var(--ticket-ink-soft)]">
                            {leg.side.toUpperCase()} {leg.line} {leg.stat_label}
                          </div>
                        </div>
                      </div>
                      <span className="shrink-0 font-extrabold text-[var(--ticket-ink)]">
                        {formatAmericanOdds(leg.american_odds)}
                      </span>
                    </div>
                  );
                })}
              </div>

              <div className="relative py-1">
                <div
                  className="ticket-perforation"
                  style={{ borderTopColor: primaryTeam.secondary }}
                >
                  <span className="ticket-notch-l" />
                  <span className="ticket-notch-r" />
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3">
                <span className="font-mono text-xs text-[var(--ticket-ink-muted)]">
                  Pre-loads {handoffLegs.length} thesis{" "}
                  {handoffLegs.length === 1 ? "leg" : "legs"} directly into the 25,000-draw
                  Gaussian Copula simulator.
                </span>
                <Button
                  variant="primary"
                  size="md"
                  onClick={handleLaunchQuantLab}
                  data-testid="story-simulate-btn"
                  leftIcon={<FlaskConical className="h-4 w-4" />}
                >
                  Simulate Thesis in Quant Lab
                </Button>
              </div>
            </div>
          </section>
        );
      })()}
    </article>
  );
}
