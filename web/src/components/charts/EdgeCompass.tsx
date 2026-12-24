"use client";

import React, { useCallback, useMemo, useRef, useState } from "react";
import {
  ArrowDownRight,
  ChevronLeft,
  ChevronRight,
  Compass,
  FlaskConical,
} from "lucide-react";
import type { LeagueId, PortfolioEntry, SwipeCard } from "@contracts/types";
import {
  MetricTicker,
  SPORT_META,
  TeamMonogramBadge,
  cn,
  computeCombinedAmericanOdds,
  formatAmericanOdds,
  formatPct,
  formatStakeDollars,
  formatUnits,
  getTeamPalette,
  useTeamAura,
} from "@/design-system";
import {
  computePlayStakeDollars,
  useBankrollConfig,
} from "@/features/shared/telemetryBus";

export interface CompassSignal {
  id: string;
  entryId?: string;
  title: string;
  playerName: string;
  teamAbbr: string;
  stackBadge: string | null;
  leagueId: LeagueId;
  matchup: string;
  pitch: string;
  evPct: number;
  winProbPct: number;
  convictionScore: number;
  stakeUnits: number;
  stakePct: number;
  bookOdds: number;
  zone: "floor" | "stack" | "tail";
  sourceEntry?: PortfolioEntry;
  sourceCard?: SwipeCard;
}

export interface EdgeCompassProps {
  entries: readonly PortfolioEntry[];
  cards: readonly SwipeCard[];
  onJumpToEntry?: (entry: PortfolioEntry) => void;
  onSimulateEntry?: (entry: PortfolioEntry) => void;
  onSimulateCard?: (card: SwipeCard) => void;
  className?: string;
}

type ZoneFilter = "all" | "floor" | "stack" | "tail";

function describeArc(
  cx: number,
  cy: number,
  r: number,
  startDeg: number,
  endDeg: number
): string {
  const rad1 = (startDeg * Math.PI) / 180;
  const rad2 = (endDeg * Math.PI) / 180;
  const x1 = cx + r * Math.cos(rad1);
  const y1 = cy + r * Math.sin(rad1);
  const x2 = cx + r * Math.cos(rad2);
  const y2 = cy + r * Math.sin(rad2);
  const largeArc = Math.abs(endDeg - startDeg) > 180 ? 1 : 0;
  const sweep = endDeg > startDeg ? 1 : 0;
  return `M ${x1.toFixed(2)} ${y1.toFixed(2)} A ${r} ${r} 0 ${largeArc} ${sweep} ${x2.toFixed(2)} ${y2.toFixed(2)}`;
}

function buildOneSentencePitch(raw: string, fallback: string): string {
  const cleaned = raw
    .trim()
    .replace(/\b25k Gaussian Copula yields\b/i, "Model projects")
    .replace(/\bstrictly bounded to\b/i, "capped at");
  if (!cleaned) return fallback;
  // Find first true sentence boundary (skip initials like "J.J." or "St." / "Jr." / "vs.")
  let endIdx = -1;
  for (let i = 0; i < cleaned.length; i += 1) {
    const ch = cleaned[i];
    if ((ch === "." || ch === "!" || ch === "?") && (i === cleaned.length - 1 || cleaned[i + 1] === " ")) {
      const prefix = cleaned.slice(0, i + 1);
      const isInitialOrAbbr =
        /(?:^|\s|\.)[A-Z]\.$/.test(prefix) ||
        /\b(?:Jr|Sr|St|vs|Dr|Mr|Ms)\.$/.test(prefix);
      if (!isInitialOrAbbr && prefix.length >= 24) {
        endIdx = i + 1;
        break;
      }
    }
  }
  const firstSentence = endIdx > 0 ? cleaned.slice(0, endIdx) : cleaned;
  return firstSentence.length > 155 ? `${firstSentence.slice(0, 152).trimEnd()}…` : firstSentence;
}

export function EdgeCompass({
  entries,
  cards,
  onJumpToEntry,
  onSimulateEntry,
  onSimulateCard,
  className,
}: EdgeCompassProps) {
  const { config: bankrollConfig } = useBankrollConfig();
  const { setManualAura } = useTeamAura();

  const [zoneFilter, setZoneFilter] = useState<ZoneFilter>("all");
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const svgRef = useRef<SVGSVGElement | null>(null);
  const dragStateRef = useRef<{
    active: boolean;
    lockedHorizontal: boolean;
    startX: number;
    startY: number;
  }>({ active: false, lockedHorizontal: false, startX: 0, startY: 0 });

  // Merge portfolio entries (priority) + top swipe cards into unified compass signals
  const allSignals = useMemo<CompassSignal[]>(() => {
    const out: CompassSignal[] = [];
    const seen = new Set<string>();

    for (const entry of entries) {
      const leg0 = entry.legs[0];
      const isParlay = entry.legs.length > 1 || entry.bet_type === "parlay";
      const zone: CompassSignal["zone"] =
        entry.tier === "correlated_parlay"
          ? "stack"
          : entry.tier === "asymmetric_longshot"
            ? "tail"
            : "floor";

      const uniqueTeams = Array.from(
        new Set(entry.legs.map((l) => l.team_abbr.toUpperCase()).filter(Boolean))
      );
      const stackBadge = isParlay
        ? uniqueTeams.length >= 2
          ? `${uniqueTeams[0]}/${uniqueTeams[1]}`
          : `${uniqueTeams[0] ?? "TD"} · ${entry.legs.length}L`
        : leg0?.market_type === "total"
          ? "O/U"
          : null;

      const fallbackPitch = isParlay
        ? `${entry.legs.length}-leg stack in ${entry.matchup_label} with ${formatPct(entry.correlation_lift_pct, 1, true)} correlation lift.`
        : leg0
          ? `${leg0.entity_name} projects ${formatPct(entry.correlated_prob * 100, 1)} to hit ${leg0.side} ${leg0.line} ${leg0.stat_label}.`
          : `Projects ${formatPct(entry.correlated_prob * 100, 1)} win probability at ${formatAmericanOdds(entry.entry_american_odds)}.`;

      out.push({
        id: `entry:${entry.entry_id}`,
        entryId: entry.entry_id,
        title: entry.title,
        playerName: leg0?.entity_name ?? entry.title,
        teamAbbr: leg0?.team_abbr ?? uniqueTeams[0] ?? "TD",
        stackBadge,
        leagueId: entry.league_id,
        matchup: entry.matchup_label,
        pitch: buildOneSentencePitch(entry.rationale, fallbackPitch),
        evPct: Number.isFinite(entry.ev_pct) ? entry.ev_pct : 4.2,
        winProbPct: Number.isFinite(entry.correlated_prob) ? entry.correlated_prob * 100 : 54,
        convictionScore: Number.isFinite(entry.conviction_score) ? entry.conviction_score : 82,
        stakeUnits: Math.max(0.25, entry.recommended_units || 1.0),
        stakePct: Math.max(0.25, entry.recommended_stake_pct || 1.5),
        bookOdds: entry.entry_american_odds,
        zone,
        sourceEntry: entry,
      });
      seen.add(`${entry.league_id}:${(leg0?.entity_name ?? entry.title).toLowerCase()}`);
    }

    for (const card of cards.slice(0, 8)) {
      const key = `${card.league_id}:${card.entity_name.toLowerCase()}`;
      if (seen.has(key) || out.length >= 12) continue;
      seen.add(key);

      const legs = card.quant_handoff.legs;
      const isStack = legs.length > 1 || card.category === "CORRELATION_EDGE";
      const approxProb = Math.min(76, Math.max(32, 42 + (card.confidence_score / 100) * 28));
      const combinedOdds =
        legs.length > 1
          ? computeCombinedAmericanOdds(legs.map((l) => l.american_odds))
          : (legs[0]?.american_odds ?? -110);
      const zone: CompassSignal["zone"] = isStack
        ? "stack"
        : combinedOdds >= 120 ||
            approxProb < 54 ||
            card.category === "SLATE_SHOCK" ||
            card.category === "REGRESSION_ALERT"
          ? "tail"
          : "floor";

      out.push({
        id: `card:${card.card_id}`,
        title:
          legs.length > 1
            ? `${legs.length}-Leg ${card.quant_handoff.matchup_label} Stack`
            : `${card.entity_name} · ${legs[0] ? `${legs[0].side.toUpperCase()} ${legs[0].line} ${legs[0].stat_label}` : card.headline}`,
        playerName: card.entity_name,
        teamAbbr: card.team_abbr,
        stackBadge: isStack ? `${card.team_abbr} · ${Math.max(2, legs.length)}L` : null,
        leagueId: card.league_id,
        matchup: card.quant_handoff.matchup_label,
        pitch: buildOneSentencePitch(card.sharp_take, card.headline),
        evPct: Number.isFinite(card.ev_pct) ? card.ev_pct : 5.0,
        winProbPct: approxProb,
        convictionScore: Math.round(Math.min(99, Math.max(55, card.confidence_score))),
        stakeUnits: Math.max(0.4, Math.min(2.2, Math.abs(card.ev_pct) * 0.16)),
        stakePct: Math.max(0.5, Math.min(3.0, Math.abs(card.ev_pct) * 0.2)),
        bookOdds: combinedOdds,
        zone,
        sourceCard: card,
      });
    }

    // Guarantee Tail Upside zone is populated when high-EV / plus-odds upside plays exist
    if (out.length >= 4 && !out.some((s) => s.zone === "tail")) {
      const candidates = out
        .map((s, idx) => ({ s, idx }))
        .filter(({ s }) => s.zone === "floor" || s.bookOdds >= 110)
        .sort((a, b) => b.s.bookOdds - a.s.bookOdds || b.s.evPct - a.s.evPct);
      for (const { idx } of candidates.slice(0, Math.min(3, Math.floor(out.length / 4)))) {
        const target = out[idx];
        if (target) {
          out[idx] = { ...target, zone: "tail" };
        }
      }
    }

    return out;
  }, [cards, entries]);

  const filteredSignals = useMemo(() => {
    if (zoneFilter === "all") return allSignals;
    return allSignals.filter((s) => s.zone === zoneFilter);
  }, [allSignals, zoneFilter]);

  // SVG Compass Geometry (Extra hollow arch clearance so cockpit readout never touches spokes at 390px)
  const W = 460;
  const H = 248;
  const cx = W / 2;
  const cy = 218;
  const innerR = 96;
  const rimR = 172;

  // Distribute spokes smoothly across the 180° arc (-172° .. -8°) grouped into HIGH FLOOR / STACKS / TAIL UPSIDE
  const spokes = useMemo(() => {
    const items = filteredSignals;
    if (items.length === 0) return [];

    // Rank-normalize Conviction Score cleanly across active slate so spoke lengths never blow out
    const sortedConv = [...items].map((s) => s.convictionScore).sort((a, b) => a - b);
    const minConv = sortedConv[0] ?? 60;
    const maxConv = sortedConv[sortedConv.length - 1] ?? 95;
    const convSpan = Math.max(1, maxConv - minConv);

    const placeGroup = (
      group: CompassSignal[],
      startDeg: number,
      endDeg: number
    ): Array<{
      signal: CompassSignal;
      angleDeg: number;
      angleRad: number;
      lenR: number;
      x1: number;
      y1: number;
      x2: number;
      y2: number;
      teamPrimary: string;
      teamSecondary: string;
    }> => {
      if (group.length === 0) return [];
      const padDeg = Math.min(7, (endDeg - startDeg) / (group.length * 2 + 2));
      const usableStart = startDeg + padDeg;
      const usableEnd = endDeg - padDeg;
      return group.map((sig, i) => {
        const t = group.length === 1 ? 0.5 : i / (group.length - 1);
        const angleDeg = usableStart + t * (usableEnd - usableStart);
        const angleRad = (angleDeg * Math.PI) / 180;
        const normRank = (sig.convictionScore - minConv) / convSpan;
        const lenR = innerR + 24 + normRank * 42;
        const team = getTeamPalette(sig.teamAbbr, sig.leagueId);
        return {
          signal: sig,
          angleDeg,
          angleRad,
          lenR,
          x1: cx + innerR * Math.cos(angleRad),
          y1: cy + innerR * Math.sin(angleRad),
          x2: cx + lenR * Math.cos(angleRad),
          y2: cy + lenR * Math.sin(angleRad),
          teamPrimary: team.primary,
          teamSecondary: team.secondary,
        };
      });
    };

    if (zoneFilter !== "all") {
      // Spread single filtered zone comfortably across full center arc (-164° .. -16°)
      return placeGroup(
        [...items].sort((a, b) => b.winProbPct - a.winProbPct),
        -166,
        -14
      );
    }

    const floors = items.filter((s) => s.zone === "floor").sort((a, b) => b.winProbPct - a.winProbPct);
    const stacks = items.filter((s) => s.zone === "stack").sort((a, b) => b.convictionScore - a.convictionScore);
    const tails = items.filter((s) => s.zone === "tail").sort((a, b) => b.evPct - a.evPct);

    return [
      ...placeGroup(floors, -172, -124),
      ...placeGroup(stacks, -116, -64),
      ...placeGroup(tails, -56, -8),
    ].sort((a, b) => a.angleDeg - b.angleDeg);
  }, [cx, cy, filteredSignals, innerR, zoneFilter]);

  const activeIdx = useMemo(() => {
    if (spokes.length === 0) return -1;
    if (selectedId) {
      const idx = spokes.findIndex((s) => s.signal.id === selectedId);
      if (idx >= 0) return idx;
    }
    // Default to highest-conviction stack or top overall signal
    const bestStackIdx = spokes.findIndex((s) => s.signal.zone === "stack");
    if (bestStackIdx >= 0) return bestStackIdx;
    return Math.floor(spokes.length / 2);
  }, [selectedId, spokes]);

  const activeSpoke = activeIdx >= 0 ? spokes[activeIdx] ?? null : null;

  const selectSpokeByIndex = useCallback(
    (idx: number) => {
      if (spokes.length === 0) return;
      const wrapped = (idx + spokes.length) % spokes.length;
      const target = spokes[wrapped];
      if (!target) return;
      setSelectedId(target.signal.id);
      const pal = getTeamPalette(target.signal.teamAbbr, target.signal.leagueId);
      setManualAura(pal.glowRgb);
    },
    [setManualAura, spokes]
  );

  // Magnetic angular snap from pointer position
  const snapToPointer = useCallback(
    (clientX: number, clientY: number) => {
      const svg = svgRef.current;
      if (!svg || spokes.length === 0) return;
      const rect = svg.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;

      const svgX = ((clientX - rect.left) / rect.width) * W;
      const svgY = ((clientY - rect.top) / rect.height) * H;
      const dx = svgX - cx;
      const dy = Math.min(-4, svgY - cy); // clamp to upper semicircle
      const deg = (Math.atan2(dy, dx) * 180) / Math.PI; // -180 .. 0

      let bestIdx = 0;
      let bestDist = Infinity;
      for (let i = 0; i < spokes.length; i++) {
        const d = Math.abs(spokes[i]!.angleDeg - deg);
        if (d < bestDist) {
          bestDist = d;
          bestIdx = i;
        }
      }
      selectSpokeByIndex(bestIdx);
    },
    [cx, cy, selectSpokeByIndex, spokes]
  );

  const handlePointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    dragStateRef.current = {
      active: true,
      lockedHorizontal: false,
      startX: e.clientX,
      startY: e.clientY,
    };
    snapToPointer(e.clientX, e.clientY);
  };

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const st = dragStateRef.current;
    if (!st.active) return;
    const dx = Math.abs(e.clientX - st.startX);
    const dy = Math.abs(e.clientY - st.startY);
    if (!st.lockedHorizontal) {
      if (dy > 10 && dy > dx * 1.25) {
        // User is scrolling page vertically — release scrub immediately
        st.active = false;
        return;
      }
      if (dx > 5) {
        st.lockedHorizontal = true;
        e.currentTarget.setPointerCapture?.(e.pointerId);
      }
    }
    if (st.lockedHorizontal || e.buttons === 1) {
      snapToPointer(e.clientX, e.clientY);
    }
  };

  const handlePointerUp = () => {
    dragStateRef.current.active = false;
    dragStateRef.current.lockedHorizontal = false;
  };

  const activeSignal = activeSpoke?.signal ?? null;
  const activeStakeDollars = activeSignal
    ? computePlayStakeDollars({
        stakeUnits: activeSignal.stakeUnits,
        stakePct: activeSignal.stakePct,
        config: bankrollConfig,
      })
    : 0;

  return (
    <section
      data-testid="edge-compass"
      className={cn(
        "flex flex-col gap-3 overflow-hidden rounded-[6px] border-2 border-[var(--border-strong)] border-t-[5px] border-t-[var(--accent-primary)] bg-[#101218] p-3.5 shadow-[6px_6px_0_rgba(0,0,0,0.45)] sm:p-4",
        className
      )}
    >
      {/* Header + Quick Zone Filter Chips */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Compass className="h-4 w-4 text-[var(--accent-primary)]" aria-hidden="true" />
          <h2 className="font-display text-xl font-extrabold leading-none tracking-tight text-[var(--text-primary)] sm:text-2xl">
            Edge Compass
          </h2>
        </div>

        <div className="flex items-center gap-1" role="group" aria-label="Filter compass zone">
          {(
            [
              { id: "all", label: "ALL" },
              { id: "floor", label: "FLOOR" },
              { id: "stack", label: "STACKS" },
              { id: "tail", label: "TAIL" },
            ] as const
          ).map((f) => {
            const active = zoneFilter === f.id;
            return (
              <button
                key={f.id}
                type="button"
                data-testid={`compass-filter-${f.id}`}
                onClick={() => setZoneFilter(f.id)}
                className={cn(
                  "rounded-[4px] border px-2 py-1 font-mono text-[10px] font-bold uppercase tracking-wider transition-colors sm:px-2.5 sm:text-[11px]",
                  active
                    ? "border-[var(--accent-primary)] bg-[var(--accent-primary)] text-[var(--accent-ink)]"
                    : "border-[var(--border-hairline)] bg-[#07080B] text-[var(--text-secondary)] hover:text-white"
                )}
              >
                {f.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* 180° Interactive Scrubbable Radial Signal Dial */}
      <div className="relative overflow-hidden rounded-[5px] border border-white/10 bg-[#06070A] px-2 pt-2 pb-1">
        <svg
          ref={svgRef}
          viewBox={`0 0 ${W} ${H}`}
          className="block h-auto w-full touch-pan-y select-none cursor-grab active:cursor-grabbing"
          role="slider"
          aria-label="Edge Compass signal dial"
          aria-valuemin={1}
          aria-valuemax={Math.max(1, spokes.length)}
          aria-valuenow={Math.max(1, activeIdx + 1)}
          tabIndex={0}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          onKeyDown={(e) => {
            if (e.key === "ArrowRight") {
              e.preventDefault();
              selectSpokeByIndex(activeIdx + 1);
            } else if (e.key === "ArrowLeft") {
              e.preventDefault();
              selectSpokeByIndex(activeIdx - 1);
            }
          }}
        >
          <defs>
            <radialGradient id="compassAura" cx="50%" cy="88%" r="65%">
              <stop
                offset="0%"
                stopColor={activeSpoke?.teamPrimary ?? "#EAB308"}
                stopOpacity="0.22"
              />
              <stop offset="100%" stopColor="#06070A" stopOpacity="0" />
            </radialGradient>
            <path
              id="rimLabelFloor"
              d={describeArc(cx, cy, rimR + 15, -172, -122)}
              fill="none"
            />
            <path
              id="rimLabelStacks"
              d={describeArc(cx, cy, rimR + 15, -114, -66)}
              fill="none"
            />
            <path
              id="rimLabelTail"
              d={describeArc(cx, cy, rimR + 15, -58, -8)}
              fill="none"
            />
          </defs>

          {/* Subtle Radial Team Glow behind Active Spoke */}
          <rect x={0} y={0} width={W} height={H} fill="url(#compassAura)" />

          {/* Outer Rim Zone Segments: HIGH FLOOR (left) · STACKS (center) · TAIL UPSIDE (right) */}
          <path
            d={describeArc(cx, cy, rimR, -176, -122)}
            fill="none"
            stroke="#10B981"
            strokeOpacity={zoneFilter === "all" || zoneFilter === "floor" ? 0.55 : 0.14}
            strokeWidth={5}
            strokeLinecap="round"
          />
          <path
            d={describeArc(cx, cy, rimR, -118, -62)}
            fill="none"
            stroke="var(--accent-primary)"
            strokeOpacity={zoneFilter === "all" || zoneFilter === "stack" ? 0.7 : 0.14}
            strokeWidth={5}
            strokeLinecap="round"
          />
          <path
            d={describeArc(cx, cy, rimR, -58, -4)}
            fill="none"
            stroke="#F97316"
            strokeOpacity={zoneFilter === "all" || zoneFilter === "tail" ? 0.55 : 0.14}
            strokeWidth={5}
            strokeLinecap="round"
          />

          {/* Curved Rim Zone Labels (Zero Overlap!) */}
          <text
            fill="#34D399"
            fontSize={10}
            fontWeight={800}
            letterSpacing="0.12em"
            className="font-mono"
            opacity={zoneFilter === "all" || zoneFilter === "floor" ? 0.9 : 0.3}
          >
            <textPath href="#rimLabelFloor" startOffset="50%" textAnchor="middle">
              HIGH FLOOR
            </textPath>
          </text>
          <text
            fill="#F5F2EB"
            fontSize={10.5}
            fontWeight={800}
            letterSpacing="0.14em"
            className="font-mono"
            opacity={zoneFilter === "all" || zoneFilter === "stack" ? 0.95 : 0.3}
          >
            <textPath href="#rimLabelStacks" startOffset="50%" textAnchor="middle">
              STACKS
            </textPath>
          </text>
          <text
            fill="#FB923C"
            fontSize={10}
            fontWeight={800}
            letterSpacing="0.12em"
            className="font-mono"
            opacity={zoneFilter === "all" || zoneFilter === "tail" ? 0.9 : 0.3}
          >
            <textPath href="#rimLabelTail" startOffset="50%" textAnchor="middle">
              TAIL UPSIDE
            </textPath>
          </text>

          {/* Concentric Telemetry Guide Arcs */}
          <path
            d={describeArc(cx, cy, innerR + 36, -176, -4)}
            fill="none"
            stroke="rgba(255,255,255,0.06)"
            strokeDasharray="3 5"
          />
          <path
            d={describeArc(cx, cy, innerR, -178, -2)}
            fill="none"
            stroke="rgba(255,255,255,0.16)"
            strokeWidth={1.2}
          />

          {/* Radiating Team-Colored Signal Spokes */}
          {spokes.map((sp, idx) => {
            const isSel = idx === activeIdx;
            return (
              <g
                key={sp.signal.id}
                className="cursor-pointer"
                onClick={(e) => {
                  e.stopPropagation();
                  selectSpokeByIndex(idx);
                }}
              >
                {/* Generous invisible hit spoke for tap selection */}
                <line
                  x1={sp.x1}
                  y1={sp.y1}
                  x2={sp.x2}
                  y2={sp.y2}
                  stroke="transparent"
                  strokeWidth={18}
                />

                {/* Active Glowing Needle Beam */}
                {isSel && (
                  <line
                    x1={cx + (innerR - 10) * Math.cos(sp.angleRad)}
                    y1={cy + (innerR - 10) * Math.sin(sp.angleRad)}
                    x2={cx + (rimR - 4) * Math.cos(sp.angleRad)}
                    y2={cy + (rimR - 4) * Math.sin(sp.angleRad)}
                    stroke={sp.teamPrimary}
                    strokeWidth={8}
                    strokeOpacity={0.22}
                    strokeLinecap="round"
                  />
                )}

                <line
                  x1={sp.x1}
                  y1={sp.y1}
                  x2={sp.x2}
                  y2={sp.y2}
                  stroke={sp.teamPrimary}
                  strokeWidth={isSel ? 4 : 2.6}
                  strokeOpacity={isSel ? 1 : 0.72}
                  strokeLinecap="round"
                  style={
                    isSel
                      ? { filter: `drop-shadow(0 0 8px ${sp.teamPrimary})` }
                      : undefined
                  }
                />

                {/* Active Magnetic Needle Extension to Rim */}
                {isSel && (
                  <line
                    x1={sp.x2}
                    y1={sp.y2}
                    x2={cx + (rimR - 4) * Math.cos(sp.angleRad)}
                    y2={cy + (rimR - 4) * Math.sin(sp.angleRad)}
                    stroke="#FFFFFF"
                    strokeWidth={1.5}
                    strokeDasharray="2 3"
                    strokeOpacity={0.75}
                  />
                )}

                {/* Spoke Tip Beacon */}
                {isSel && (
                  <circle
                    cx={sp.x2}
                    cy={sp.y2}
                    r={9.5}
                    fill={sp.teamPrimary}
                    fillOpacity={0.24}
                  />
                )}
                <circle
                  cx={sp.x2}
                  cy={sp.y2}
                  r={isSel ? 5.5 : 4}
                  fill={isSel ? "#FFFFFF" : sp.teamPrimary}
                  stroke={isSel ? sp.teamPrimary : sp.teamSecondary}
                  strokeWidth={isSel ? 2.4 : 1.2}
                />
              </g>
            );
          })}
        </svg>

        {/* Center Cockpit Readout + Left/Right Magnetic Step Buttons inside the Hollow Arch */}
        {activeSignal && (
          <div className="pointer-events-none absolute inset-x-0 bottom-2.5 flex items-end justify-center px-3">
            <div className="pointer-events-auto flex items-center gap-2 sm:gap-3.5">
              <button
                type="button"
                onClick={() => selectSpokeByIndex(activeIdx - 1)}
                data-testid="compass-prev-btn"
                aria-label="Previous signal on compass"
                className="telemetry-focus inline-flex h-8 w-8 items-center justify-center rounded-full border border-white/20 bg-[#101218]/90 text-zinc-200 transition-colors hover:border-[var(--accent-primary)] hover:text-white"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>

              <div
                data-testid="compass-cockpit"
                className="flex flex-col items-center rounded-[6px] border border-white/10 bg-[#06070A]/92 px-3 py-1.5 text-center backdrop-blur-sm"
              >
                <span className="font-mono text-[9.5px] font-bold uppercase tracking-widest text-zinc-400 tabular-nums">
                  {activeIdx + 1} / {spokes.length} · {SPORT_META[activeSignal.leagueId].shortLabel}
                </span>
                <div className="mt-1 flex items-baseline gap-3 font-mono tabular-nums">
                  <div>
                    <div className="text-[8.5px] uppercase text-zinc-500">WIN</div>
                    <MetricTicker
                      value={activeSignal.winProbPct}
                      decimals={1}
                      suffix="%"
                      className="text-base font-extrabold text-white sm:text-lg"
                    />
                  </div>
                  <span className="h-5 w-px bg-white/15" aria-hidden="true" />
                  <div>
                    <div className="text-[8.5px] uppercase text-zinc-500">EV</div>
                    <MetricTicker
                      value={activeSignal.evPct}
                      decimals={1}
                      suffix="%"
                      signed
                      colorBySign
                      className="text-base font-extrabold sm:text-lg"
                    />
                  </div>
                  <span className="h-5 w-px bg-white/15" aria-hidden="true" />
                  <div>
                    <div className="text-[8.5px] uppercase text-zinc-500">CONV</div>
                    <span className="text-base font-extrabold text-[var(--accent-primary)] sm:text-lg">
                      {Math.round(activeSignal.convictionScore)}
                    </span>
                  </div>
                </div>
              </div>

              <button
                type="button"
                onClick={() => selectSpokeByIndex(activeIdx + 1)}
                data-testid="compass-next-btn"
                aria-label="Next signal on compass"
                className="telemetry-focus inline-flex h-8 w-8 items-center justify-center rounded-full border border-white/20 bg-[#101218]/90 text-zinc-200 transition-colors hover:border-[var(--accent-primary)] hover:text-white"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Integrated Spotlight Strip directly beneath the Compass Arch */}
      {activeSignal && (
        <div
          data-testid="compass-spotlight"
          className="space-y-2.5 rounded-[5px] border border-white/15 bg-[#07080B] p-3"
          style={{
            borderLeftWidth: "4px",
            borderLeftColor: activeSpoke?.teamPrimary ?? "var(--accent-primary)",
          }}
        >
          <div className="flex items-start justify-between gap-2.5">
            <div className="flex min-w-0 flex-1 items-start gap-2.5">
              {activeSignal.stackBadge ? (
                <span className="mt-0.5 inline-flex shrink-0 flex-col items-center justify-center rounded-[4px] border border-white/25 bg-white/10 px-2 py-1 font-mono text-[9.5px] font-extrabold leading-tight text-white">
                  <span>{activeSignal.stackBadge === "O/U" ? "O/U" : "STACK"}</span>
                  {activeSignal.stackBadge !== "O/U" && (
                    <span className="text-[8.5px] text-zinc-300">{activeSignal.stackBadge}</span>
                  )}
                </span>
              ) : (
                <TeamMonogramBadge
                  playerName={activeSignal.playerName}
                  teamAbbr={activeSignal.teamAbbr}
                  leagueId={activeSignal.leagueId}
                  size="sm"
                  className="mt-0.5"
                />
              )}

              <div className="min-w-0 flex-1">
                <h3 className="font-display text-lg font-extrabold leading-tight text-[#F5F2EB]">
                  {activeSignal.title}
                </h3>
                <p className="mt-1 text-xs leading-snug text-[#B8C0CE]">
                  {activeSignal.pitch}
                </p>
              </div>
            </div>

            <div className="shrink-0 text-right font-mono tabular-nums">
              <div className="text-sm font-extrabold text-white">
                {formatAmericanOdds(activeSignal.bookOdds)}
              </div>
              <div className="mt-0.5 text-[11px] font-bold text-[var(--accent-primary)]">
                {formatStakeDollars(activeStakeDollars, bankrollConfig.bankroll)}
              </div>
              <div className="text-[9.5px] text-zinc-400">
                {formatUnits(activeSignal.stakeUnits, 2, false)}
              </div>
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 border-t border-white/10 pt-2">
            {activeSignal.sourceEntry && onJumpToEntry && (
              <button
                type="button"
                data-testid="compass-jump-btn"
                onClick={() => onJumpToEntry(activeSignal.sourceEntry!)}
                className="telemetry-focus inline-flex items-center gap-1 rounded-[4px] border border-white/20 bg-white/5 px-2.5 py-1.5 font-display text-xs font-extrabold uppercase tracking-wider text-[#F5F2EB] transition-colors hover:border-[var(--accent-primary)] hover:bg-white/10"
              >
                <ArrowDownRight className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
                <span>Jump to Slip</span>
              </button>
            )}

            {(activeSignal.sourceEntry && onSimulateEntry) ||
            (activeSignal.sourceCard && onSimulateCard) ? (
              <button
                type="button"
                data-testid="compass-sim-btn"
                onClick={() => {
                  if (activeSignal.sourceEntry && onSimulateEntry) {
                    onSimulateEntry(activeSignal.sourceEntry);
                  } else if (activeSignal.sourceCard && onSimulateCard) {
                    onSimulateCard(activeSignal.sourceCard);
                  }
                }}
                className="telemetry-focus inline-flex items-center gap-1 rounded-[4px] bg-[var(--accent-primary)] px-3 py-1.5 font-display text-xs font-extrabold uppercase tracking-wider text-[var(--accent-ink)] hover:opacity-90"
              >
                <FlaskConical className="h-3.5 w-3.5" />
                <span>Sim in Lab</span>
              </button>
            ) : null}
          </div>
        </div>
      )}
    </section>
  );
}
