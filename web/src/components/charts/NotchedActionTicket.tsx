"use client";

import React, { useMemo, useState } from "react";
import {
  Check,
  Copy,
  FlaskConical,
  Minus,
  Plus,
  RotateCcw,
} from "lucide-react";
import type {
  GameWeatherTelemetry,
  PortfolioEntry,
} from "@contracts/types";
import {
  PORTFOLIO_TIER_META,
  SPORT_META,
  ScrollDepthCard,
  TeamMonogramBadge,
  WeatherGaugeBadge,
  cn,
  formatAmericanOdds,
  formatBookShortCode,
  formatPct,
  formatRosterStatus,
  formatStakeDollars,
  formatUnits,
  getTeamPalette,
} from "@/design-system";
import {
  computePlayStakeDollars,
  useBankrollConfig,
} from "@/features/shared/telemetryBus";
import {
  TelemetryFocusStage,
  type FocusBookQuote,
  type FocusRegimeItem,
  type FocusStackPartner,
  type TelemetryLensId,
} from "./TelemetryFocusStage";

export type { TelemetryLensId };

function americanToDecimalSafe(odds: number): number {
  if (!Number.isFinite(odds) || odds === 0) return 1.91;
  return odds > 0 ? 1 + odds / 100 : 1 + 100 / Math.abs(odds);
}

function probToAmericanSafe(prob: number): number {
  const p = Math.min(0.97, Math.max(0.03, prob));
  return p >= 0.5 ? Math.round((-p / (1 - p)) * 100) : Math.round(((1 - p) / p) * 100);
}

/** Format a clean, plain-English 1-2 sentence elevator pitch from the entry rationale. */
function buildCleanElevatorPitch(entry: PortfolioEntry): string {
  const raw = (entry.rationale || "").trim();
  if (raw) {
    // Soften raw internal phrasing if present while preserving real model numbers
    return raw
      .replace(/\b25k Gaussian Copula yields\b/i, "Model simulation projects")
      .replace(/\bstrictly bounded to\b/i, "capped at");
  }
  const leg = entry.legs[0];
  if (entry.legs.length > 1) {
    return `${entry.legs.length}-leg correlated stack in ${entry.matchup_label} projecting ${formatPct(entry.correlated_prob * 100, 1)} joint hit probability with ${formatPct(entry.correlation_lift_pct, 1, true)} correlation lift.`;
  }
  if (leg) {
    return `${leg.entity_name} projects to clear ${leg.side} ${leg.line} ${leg.stat_label} at ${formatPct(entry.correlated_prob * 100, 1)} estimated hit rate (${formatPct(entry.ev_pct, 1, true)} EV).`;
  }
  return `Projects ${formatPct(entry.correlated_prob * 100, 1)} win probability at ${formatAmericanOdds(entry.entry_american_odds)} (${formatPct(entry.ev_pct, 1, true)} EV).`;
}

export interface NotchedActionTicketProps {
  entry: PortfolioEntry;
  /** Override stake % (e.g. from live Portfolio Kelly sculptor). */
  stakePctOverride?: number;
  /** Override stake units (e.g. from live Portfolio Kelly sculptor). */
  stakeUnitsOverride?: number;
  /** Optional explicit outdoor weather telemetry (strictly ignored on indoor/dome games). */
  weatherTelemetry?: GameWeatherTelemetry | null;
  venue?: string | null;
  onSimulate?: (entry: PortfolioEntry) => void;
  /** Highlight ring when jumped to from Edge Compass. */
  highlighted?: boolean;
  /** Compact density for Command Center vs full Portfolio studio. */
  compact?: boolean;
  className?: string;
}

export function NotchedActionTicket({
  entry,
  stakePctOverride,
  stakeUnitsOverride,
  weatherTelemetry = null,
  venue = null,
  onSimulate,
  highlighted = false,
  compact = false,
  className,
}: NotchedActionTicketProps) {
  const { config: bankrollConfig } = useBankrollConfig();
  const [lineDelta, setLineDelta] = useState(0);
  const [copied, setCopied] = useState(false);

  const primaryLeg = entry.legs[0];
  const isParlay = entry.legs.length > 1 || entry.bet_type === "parlay";
  const isGameTotal =
    !isParlay &&
    (primaryLeg?.market_type === "total" || /\bgame total\b|\bo\/u\b/i.test(entry.title));
  const primaryTeam = getTeamPalette(primaryLeg?.team_abbr, entry.league_id);

  // Distinct team palettes for multi-team duotone top filament & smart stack badge
  const uniqueTeamPalettes = useMemo(() => {
    const seen = new Set<string>();
    const list = [];
    for (const leg of entry.legs) {
      const p = getTeamPalette(leg.team_abbr, entry.league_id);
      if (!seen.has(p.abbr)) {
        seen.add(p.abbr);
        list.push(p);
      }
    }
    return list.length > 0 ? list : [primaryTeam];
  }, [entry.legs, entry.league_id, primaryTeam]);

  const duotoneGradient =
    uniqueTeamPalettes.length >= 2
      ? `linear-gradient(90deg, ${uniqueTeamPalettes[0]!.primary} 0%, ${uniqueTeamPalettes[1]!.primary} 100%)`
      : `linear-gradient(90deg, ${primaryTeam.primary} 0%, ${primaryTeam.secondary} 100%)`;

  // Smart header badge label: team-pair (e.g. DET/DEN) on multi-team stacks, TEAM·NL on same-team stacks, O/U on game totals
  const stackBadgeLabel = useMemo(() => {
    if (isGameTotal) return "O/U";
    if (!isParlay) return null;
    if (uniqueTeamPalettes.length >= 2) {
      return `${uniqueTeamPalettes[0]!.abbr}/${uniqueTeamPalettes[1]!.abbr}`;
    }
    return `${primaryTeam.abbr} · ${entry.legs.length}L`;
  }, [entry.legs.length, isGameTotal, isParlay, primaryTeam.abbr, uniqueTeamPalettes]);

  const baseLine = primaryLeg?.line ?? entry.quant_handoff.legs[0]?.line ?? 0;
  const nudgedLine = Number(Math.max(0.5, baseLine + lineDelta).toFixed(1));
  const canNudge = primaryLeg !== undefined && primaryLeg.market_type !== "moneyline";

  // Live adjusted probability & EV when user taps -0.5 / +0.5 line nudger
  const livePricing = useMemo(() => {
    const baseProb = entry.correlated_prob;
    const decOdds = americanToDecimalSafe(entry.entry_american_odds);
    if (Math.abs(lineDelta) < 1e-6 || !primaryLeg) {
      return {
        prob: baseProb,
        evPct: entry.ev_pct,
        fairOdds: probToAmericanSafe(baseProb),
      };
    }
    const handoffStd = Math.max(
      0.85,
      entry.quant_handoff.legs[0]?.projected_std ?? Math.max(1.2, Math.abs(baseLine) * 0.24)
    );
    const sideSign = primaryLeg.side === "under" ? 1 : -1;
    const probDelta = (sideSign * lineDelta) / (handoffStd * 2.35);
    const nextProb = Math.min(0.92, Math.max(0.04, baseProb + probDelta));
    const nextEvPct = (nextProb * decOdds - 1) * 100;
    return {
      prob: nextProb,
      evPct: nextEvPct,
      fairOdds: probToAmericanSafe(nextProb),
    };
  }, [baseLine, entry, lineDelta, primaryLeg]);

  const stakeUnits = stakeUnitsOverride ?? entry.recommended_units;
  const stakePct = stakePctOverride ?? entry.recommended_stake_pct;
  const stakeDollars = computePlayStakeDollars({
    stakeUnits,
    stakePct,
    config: bankrollConfig,
  });

  const tierMeta = PORTFOLIO_TIER_META[entry.tier];
  const leagueMeta = SPORT_META[entry.league_id];

  // Multi-book best quote for single subtle header tag & full BOOKS lens tab
  const multiBook = primaryLeg?.multi_book ?? null;
  const bestBookQuote = useMemo(() => {
    if (!multiBook || multiBook.quotes.length === 0) return null;
    return multiBook.quotes.find((q) => q.is_best_price) ?? multiBook.quotes[0] ?? null;
  }, [multiBook]);

  const focusBooks = useMemo<FocusBookQuote[]>(() => {
    if (!multiBook || multiBook.quotes.length === 0) return [];
    return multiBook.quotes.map((q) => ({
      code: formatBookShortCode(q.book),
      line: q.line,
      odds: q.odds_american,
      isBest: q.is_best_price,
    }));
  }, [multiBook]);

  const focusRegimes = useMemo<FocusRegimeItem[]>(() => {
    const filtered = entry.script_scenarios.filter((s) => s.regime !== "baseline");
    if (filtered.length > 0) {
      return filtered.slice(0, 4).map((sc) => ({
        label: sc.label
          .replace(/Neutral Script/i, "Neutral")
          .replace(/Home Blowout/i, "Home Lead")
          .replace(/Away Blowout/i, "Away Lead"),
        weight: `${Math.round(sc.prior_weight_pct)}%`,
        evPct: sc.ev_pct,
      }));
    }
    return [
      { label: "Shootout", weight: "20%", evPct: livePricing.evPct + 4.1 },
      { label: "Neutral", weight: "34%", evPct: livePricing.evPct + 0.9 },
      { label: "Home Lead", weight: "24%", evPct: livePricing.evPct - 2.3 },
      { label: "Away Lead", weight: "22%", evPct: livePricing.evPct - 1.2 },
    ];
  }, [entry.script_scenarios, livePricing.evPct]);

  const focusStackPartners = useMemo<FocusStackPartner[]>(() => {
    if (!isParlay) return [];
    return entry.legs.map((leg) => ({
      entityName: leg.entity_name,
      teamAbbr: leg.team_abbr,
      side: leg.side === "under" ? "under" : "over",
      line: leg.line,
      statLabel: leg.stat_label,
      odds: leg.odds_american,
    }));
  }, [entry.legs, isParlay]);

  const handoffLeg0 = entry.quant_handoff.legs[0];
  const primarySide: "over" | "under" =
    primaryLeg?.side === "under" || handoffLeg0?.side === "under" ? "under" : "over";
  const projectedMean =
    handoffLeg0?.projected_mean ??
    (primarySide === "over" ? nudgedLine * 1.09 : Math.max(0.5, nudgedLine * 0.91));
  const projectedStd = Math.max(
    0.85,
    handoffLeg0?.projected_std ?? Math.max(1.2, Math.abs(nudgedLine) * 0.24)
  );

  const elevatorPitch = useMemo(() => {
    if (lineDelta !== 0 && primaryLeg) {
      return `Adjusted line (${lineDelta > 0 ? `+${lineDelta}` : lineDelta} on ${primaryLeg.entity_name} to ${nudgedLine}): estimated hit rate shifts to ${formatPct(livePricing.prob * 100, 1)}, fair price ${formatAmericanOdds(livePricing.fairOdds)} (${formatPct(livePricing.evPct, 1, true)} EV).`;
    }
    return buildCleanElevatorPitch(entry);
  }, [entry, lineDelta, livePricing, nudgedLine, primaryLeg]);

  const handleCopyTicket = () => {
    const legLines = entry.legs.map((leg, i) => {
      const displayLine = i === 0 && canNudge ? nudgedLine : leg.line;
      return `• ${leg.entity_name} (${leg.team_abbr}) — ${leg.side.toUpperCase()} ${displayLine} ${leg.stat_label} (${formatAmericanOdds(leg.odds_american)})`;
    });
    const text = [
      `TugDaddyIntel · ${leagueMeta.shortLabel} ${tierMeta.shortLabel}`,
      `${entry.title} (${entry.matchup_label})`,
      ...legLines,
      `Odds: ${formatAmericanOdds(entry.entry_american_odds)} | Fair: ${formatAmericanOdds(livePricing.fairOdds)} | EV: ${formatPct(livePricing.evPct, 1, true)} | Stake: ${formatUnits(stakeUnits, 2, false)} (${formatStakeDollars(stakeDollars, bankrollConfig.bankroll)})`,
    ].join("\n");

    if (typeof navigator !== "undefined" && navigator.clipboard) {
      void navigator.clipboard.writeText(text).catch(() => {});
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };

  return (
    <ScrollDepthCard
      teamAbbr={primaryLeg?.team_abbr}
      leagueId={entry.league_id}
      className={className}
      data-testid={`notched-ticket-${entry.entry_id}`}
    >
      <article
        id={`ticket-${entry.entry_id}`}
        className={cn(
          "ticket-slip flex h-full flex-col justify-between transition-shadow duration-300",
          highlighted && "ring-2 ring-[var(--accent-primary)] ring-offset-2 ring-offset-[#090A0D]"
        )}
      >
        {/* Multi-Team Duotone Top Filament */}
        <div
          aria-hidden="true"
          className="h-[3px] w-full"
          style={{ background: duotoneGradient }}
        />

        {/* CLEAN TEAM-COLOR STUB HEADER (Full Non-Truncated Title + Smart Monogram/Stack Pill) */}
        <div
          className="px-4 py-3"
          style={{
            backgroundColor: primaryTeam.stubBg,
            color: primaryTeam.textOnStub,
          }}
        >
          <div className="flex items-start justify-between gap-2.5">
            <div className="flex min-w-0 flex-1 items-start gap-2.5">
              {stackBadgeLabel ? (
                <span
                  className="mt-0.5 inline-flex shrink-0 flex-col items-center justify-center rounded-[4px] border border-white/30 bg-black/35 px-2 py-1 font-mono text-[10px] font-extrabold leading-tight tracking-wider text-white"
                  aria-label={isGameTotal ? "Game total over/under" : `Stack teams ${stackBadgeLabel}`}
                >
                  <span>{isGameTotal ? "O/U" : "STACK"}</span>
                  {!isGameTotal && (
                    <span className="text-[9px] text-white/80">{stackBadgeLabel}</span>
                  )}
                </span>
              ) : (
                <TeamMonogramBadge
                  playerName={primaryLeg?.entity_name ?? entry.title}
                  teamAbbr={primaryLeg?.team_abbr}
                  leagueId={entry.league_id}
                  size="sm"
                  inverted
                  className="mt-0.5"
                />
              )}

              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10px] font-bold uppercase tracking-wider opacity-85">
                  <span>{leagueMeta.shortLabel}</span>
                  <span>·</span>
                  <span>{tierMeta.shortLabel}</span>
                  <span>·</span>
                  <span>{entry.matchup_label}</span>
                </div>
                <h3 className="mt-0.5 font-display text-lg font-extrabold leading-[1.08] tracking-tight sm:text-xl">
                  {entry.title}
                </h3>
              </div>
            </div>

            <div className="flex shrink-0 flex-col items-end gap-1 font-mono leading-none tabular-nums">
              <div className="flex items-center gap-1.5">
                {/* Strictly suppresses indoor NFL domes (DET/MIN/etc.), NBA, NHL */}
                <WeatherGaugeBadge
                  leagueId={entry.league_id}
                  telemetry={weatherTelemetry}
                  venue={venue}
                  matchupLabel={entry.matchup_label}
                  riskScore={entry.weather_risk_score}
                  compact
                />
                <span className="text-lg font-extrabold">
                  {formatAmericanOdds(entry.entry_american_odds)}
                </span>
              </div>

              <div className="flex items-center gap-1">
                <span
                  className="inline-flex items-center rounded-sm px-1.5 py-0.5 text-[10px] font-bold"
                  style={{
                    backgroundColor:
                      livePricing.evPct >= 0
                        ? "rgba(16, 185, 129, 0.25)"
                        : "rgba(244, 63, 94, 0.28)",
                    color: livePricing.evPct >= 0 ? "#A7F3D0" : "#FECDD3",
                  }}
                >
                  {formatPct(livePricing.evPct, 1, true)} EV
                </span>
              </div>

              {bestBookQuote && (
                <span className="text-[9.5px] font-semibold opacity-80">
                  Best: {formatBookShortCode(bestBookQuote.book)}{" "}
                  {formatAmericanOdds(bestBookQuote.odds_american)}
                </span>
              )}
            </div>
          </div>
        </div>

        {/* 2px Secondary-Color Pinstripe */}
        <div
          aria-hidden="true"
          className="h-[2px] w-full"
          style={{ backgroundColor: primaryTeam.secondary }}
        />

        {/* WARM EDITORIAL OFF-WHITE TICKET BODY */}
        <div className={cn("flex flex-1 flex-col justify-between gap-3", compact ? "p-3.5" : "p-4")}>
          <div className="space-y-2.5">
            {/* 1. ELEVATOR PITCH RIGHT AT THE TOP (Full readable 1-2 sentences, zero truncation!) */}
            <p
              data-testid={`ticket-pitch-${entry.entry_id}`}
              className="text-[12.5px] font-medium leading-snug text-[var(--ticket-ink)]"
            >
              {elevatorPitch}
            </p>

            {/* 2. STREAMLINED LEGS SECTION (Zero noisy ACTIVE pills or duplicated single-player subcards) */}
            {isParlay ? (
              <div className="space-y-1.5" data-testid={`ticket-legs-${entry.entry_id}`}>
                {entry.legs.map((leg, legIdx) => {
                  const legTeam = getTeamPalette(leg.team_abbr, entry.league_id);
                  const showLine = legIdx === 0 && canNudge ? nudgedLine : leg.line;
                  const showRosterAlert = leg.roster_status !== "ACTIVE_VERIFIED";
                  return (
                    <div
                      key={leg.leg_id}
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
                          <div className="truncate font-mono text-[11px] font-semibold text-[var(--ticket-ink-soft)] tabular-nums">
                            {leg.side.toUpperCase()} {showLine} {leg.stat_label}
                          </div>
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-1.5 font-mono tabular-nums">
                        {legIdx === 0 && canNudge && (
                          <div className="inline-flex items-center rounded-[4px] border border-[var(--ticket-border)] bg-[var(--ticket-paper-inset)]">
                            <button
                              type="button"
                              onClick={() => setLineDelta((d) => Number((d - 0.5).toFixed(1)))}
                              aria-label={`Nudge ${leg.entity_name} line down 0.5`}
                              className="px-1.5 py-0.5 text-[var(--ticket-ink)] hover:bg-black/10"
                            >
                              <Minus className="h-3 w-3" />
                            </button>
                            <span className="px-1 text-[10px] font-bold text-[var(--ticket-ink-soft)]">
                              {lineDelta === 0 ? "0.5" : lineDelta > 0 ? `+${lineDelta}` : lineDelta}
                            </span>
                            <button
                              type="button"
                              onClick={() => setLineDelta((d) => Number((d + 0.5).toFixed(1)))}
                              aria-label={`Nudge ${leg.entity_name} line up 0.5`}
                              className="px-1.5 py-0.5 text-[var(--ticket-ink)] hover:bg-black/10"
                            >
                              <Plus className="h-3 w-3" />
                            </button>
                          </div>
                        )}
                        {legIdx === 0 && lineDelta !== 0 && (
                          <button
                            type="button"
                            onClick={() => setLineDelta(0)}
                            aria-label="Reset line nudge"
                            className="rounded p-0.5 text-[var(--ticket-ink-muted)] hover:bg-black/10 hover:text-[var(--ticket-ink)]"
                          >
                            <RotateCcw className="h-3 w-3" />
                          </button>
                        )}
                        {showRosterAlert && (
                          <span className="rounded-sm bg-amber-600/15 px-1.5 py-0.5 text-[9.5px] font-bold uppercase text-amber-900">
                            {formatRosterStatus(leg.roster_status)}
                          </span>
                        )}
                        <span className="text-xs font-extrabold text-[var(--ticket-ink)]">
                          {formatAmericanOdds(leg.odds_american)}
                        </span>
                      </div>
                    </div>
                  );
                })}

                <div className="flex items-center justify-between rounded-[4px] bg-[#0C0C10] px-2.5 py-1.5 font-mono text-[10.5px] tabular-nums text-[#F4F1EA]">
                  <span className="text-[#A8ADB8]">Correlation Lift</span>
                  <span
                    className={cn(
                      "font-bold",
                      entry.correlation_lift_pct >= 0 ? "text-emerald-400" : "text-rose-400"
                    )}
                  >
                    {formatPct(entry.correlation_lift_pct, 1, true)} (
                    {formatPct(entry.independent_prob * 100, 1)} →{" "}
                    {formatPct(livePricing.prob * 100, 1)})
                  </span>
                </div>
              </div>
            ) : primaryLeg ? (
              /* Single-Player Prop: Ultra-clean 1-row market + line nudger strip (no redundant name sub-card!) */
              <div
                data-testid={`ticket-legs-${entry.entry_id}`}
                className="flex flex-wrap items-center justify-between gap-2 rounded-[4px] border border-[var(--ticket-border)] bg-[var(--ticket-paper-card)] px-2.5 py-1.5 font-mono tabular-nums"
                style={{
                  borderLeftWidth: "3px",
                  borderLeftColor: primaryTeam.primary,
                }}
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span className="truncate text-xs font-extrabold text-[var(--ticket-ink)]">
                    {primaryLeg.side.toUpperCase()} {nudgedLine} {primaryLeg.stat_label}
                  </span>
                  {primaryLeg.roster_status !== "ACTIVE_VERIFIED" && (
                    <span className="rounded-sm bg-amber-600/15 px-1.5 py-0.5 text-[9.5px] font-bold uppercase text-amber-900">
                      {formatRosterStatus(primaryLeg.roster_status)}
                    </span>
                  )}
                </div>

                {canNudge && (
                  <div className="flex shrink-0 items-center gap-1">
                    <div className="inline-flex items-center rounded-[4px] border border-[var(--ticket-border)] bg-[var(--ticket-paper-inset)]">
                      <button
                        type="button"
                        onClick={() => setLineDelta((d) => Number((d - 0.5).toFixed(1)))}
                        aria-label={`Nudge ${primaryLeg.entity_name} line down 0.5`}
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
                        aria-label={`Nudge ${primaryLeg.entity_name} line up 0.5`}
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
                        className="rounded p-0.5 text-[var(--ticket-ink-muted)] hover:bg-black/10 hover:text-[var(--ticket-ink)]"
                      >
                        <RotateCcw className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                )}
              </div>
            ) : null}

            {/* 3. EMBEDDED 5-LENS JET-BLACK FOCUS VIEWPORT (TREND | DIST | MATCHUP | CALIB | BOOKS) */}
            <TelemetryFocusStage
              idSeed={entry.entry_id}
              leagueId={entry.league_id}
              teamColor={primaryTeam.primary}
              line={nudgedLine}
              side={primarySide}
              projectedMean={projectedMean}
              projectedStd={projectedStd}
              hitProb={livePricing.prob}
              rawProb={primaryLeg?.model_prob_raw ?? livePricing.prob}
              weibullProb={primaryLeg?.model_prob_surv ?? livePricing.prob}
              bookOdds={entry.entry_american_odds}
              fairOdds={livePricing.fairOdds}
              evPct={livePricing.evPct}
              convictionScore={entry.conviction_score}
              weibullHazardPct={handoffLeg0?.weibull_hazard_pct ?? 3.2}
              regimes={focusRegimes}
              books={focusBooks}
              middleSummary={multiBook?.has_middle_window ? multiBook.middle_summary : null}
              consensusNovigProb={multiBook?.consensus_novig_prob ?? null}
              holdPct={multiBook?.synthetic_hold_pct ?? null}
              guardrails={entry.guardrail_caps_applied}
              stackPartners={focusStackPartners}
              compact={compact}
              testId={`ticket-telemetry-stage-${entry.entry_id}`}
            />
          </div>

          <div className="space-y-2.5">
            {/* Sculpted Ticket Perforation & Semicircular Side Notches */}
            <div className="relative py-0.5">
              <div
                className="ticket-perforation"
                style={{ borderTopColor: primaryTeam.secondary }}
              >
                <span className="ticket-notch-l" />
                <span className="ticket-notch-r" />
              </div>
            </div>

            {/* Clean Ticket Payout Stub + Copy / Quant Lab Actions */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-3 font-mono text-xs tabular-nums">
                <div>
                  <span className="block text-[9px] font-bold uppercase text-[var(--ticket-ink-muted)]">
                    FAIR
                  </span>
                  <span className="font-extrabold text-[var(--ticket-ink)]">
                    {formatAmericanOdds(livePricing.fairOdds)}
                  </span>
                </div>
                <div>
                  <span className="block text-[9px] font-bold uppercase text-[var(--ticket-ink-muted)]">
                    WIN PROB
                  </span>
                  <span className="font-extrabold text-emerald-800">
                    {formatPct(livePricing.prob * 100, 1)}
                  </span>
                </div>
                <div>
                  <span className="block text-[9px] font-bold uppercase text-[var(--ticket-ink-muted)]">
                    STAKE
                  </span>
                  <span className="font-extrabold text-[var(--ticket-ink)]">
                    {formatStakeDollars(stakeDollars, bankrollConfig.bankroll)}{" "}
                    <span className="font-semibold text-[var(--ticket-ink-soft)]">
                      ({formatUnits(stakeUnits, 2, false)})
                    </span>
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={handleCopyTicket}
                  data-testid={`copy-ticket-${entry.entry_id}`}
                  className="telemetry-focus inline-flex items-center gap-1 rounded-[4px] border border-[var(--ticket-border)] bg-[var(--ticket-paper-inset)] px-2.5 py-1.5 font-mono text-[11px] font-bold uppercase tracking-wider text-[var(--ticket-ink)] transition-colors hover:bg-[#DDD6C7]"
                >
                  {copied ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-emerald-700" />
                      <span>Copied</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" />
                      <span>Copy</span>
                    </>
                  )}
                </button>

                {onSimulate && (
                  <button
                    type="button"
                    onClick={() => onSimulate(entry)}
                    data-testid={`simulate-edge-${entry.entry_id}`}
                    className="telemetry-focus inline-flex items-center gap-1 rounded-[4px] border border-[#0C0C10] bg-[#0C0C10] px-2.5 py-1.5 font-display text-xs font-extrabold uppercase tracking-wider text-[#F4F1EA] transition-colors hover:opacity-90"
                  >
                    <FlaskConical className="h-3.5 w-3.5" style={{ color: primaryTeam.secondary }} />
                    <span>Sim</span>
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      </article>
    </ScrollDepthCard>
  );
}
