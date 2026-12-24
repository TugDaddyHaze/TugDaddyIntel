"use client";

import React, { useMemo, useState } from "react";
import { FlaskConical, Target } from "lucide-react";
import type { LeagueId, PortfolioEntry, SwipeCard } from "@contracts/types";
import {
  CONVICTION_META,
  SPORT_META,
  TeamMonogramBadge,
  cn,
  formatAmericanOdds,
  formatCurrency,
  formatPct,
  formatUnits,
  getTeamPalette,
} from "@/design-system";

export interface SignalFieldPoint {
  id: string;
  label: string;
  player: string;
  teamAbbr: string;
  leagueId: LeagueId;
  matchup: string;
  propSummary: string;
  evPct: number;
  winProbPct: number;
  kellyUnits: number;
  bookOdds: number;
  convictionLabel: string;
  bucket: "core" | "stack" | "tail";
  rationale: string;
  sourceEntry?: PortfolioEntry;
  sourceCard?: SwipeCard;
}

export interface EdgeSignalFieldProps {
  entries: readonly PortfolioEntry[];
  cards: readonly SwipeCard[];
  unitDollars?: number;
  onSimulateEntry?: (entry: PortfolioEntry) => void;
  onSimulateCard?: (card: SwipeCard) => void;
  className?: string;
}

type FilterBucket = "all" | "core" | "stack" | "tail";

function shortPlayerTag(name: string, statLabel?: string): string {
  const trimmed = name.trim();
  if (/gilgeous-alexander/i.test(trimmed)) {
    const s = (statLabel ?? "").replace(/Points/i, "Pts").replace(/Assists/i, "Ast").trim();
    return s ? `SGA ${s.slice(0, 5)}` : "SGA";
  }
  const tokens = trimmed.split(/\s+/);
  const suffixes = new Set(["jr.", "jr", "sr.", "sr", "ii", "iii", "iv"]);
  let last = tokens[tokens.length - 1] ?? trimmed;
  if (tokens.length >= 2 && suffixes.has(last.toLowerCase())) {
    last = tokens[tokens.length - 2] ?? last;
  }
  if (last.includes("-") && last.length > 10) {
    last = last.split("-")[0] ?? last;
  }
  const stat = (statLabel ?? "")
    .replace(/Passing Yards/i, "Pass")
    .replace(/Receiving Yards/i, "RecYd")
    .replace(/Rushing Yards/i, "Rush")
    .replace(/Receptions/i, "Rec")
    .replace(/Total Bases/i, "TB")
    .replace(/Goalie Saves/i, "Sv")
    .replace(/Blocked Shots/i, "Blk")
    .replace(/Shots on Goal/i, "SOG")
    .replace(/Goals/i, "G")
    .replace(/Pitcher Strikeouts|Strikeouts/i, "Ks")
    .replace(/Three Pointers Made|3-Pointers Made/i, "3PM")
    .replace(/Points \+ Rebounds \+ Assists/i, "PRA")
    .replace(/Points/i, "Pts")
    .replace(/Assists/i, "Ast")
    .replace(/Rebounds/i, "Reb")
    .trim();
  const out = stat ? `${last} ${stat.slice(0, 5)}` : last;
  return out.length > 15 ? `${out.slice(0, 14)}…` : out;
}

export function EdgeSignalField({
  entries,
  cards,
  unitDollars = 100,
  onSimulateEntry,
  onSimulateCard,
  className,
}: EdgeSignalFieldProps) {
  const [bucketFilter, setBucketFilter] = useState<FilterBucket>("all");
  const [selectedId, setSelectedId] = useState<string | null>(null);

  // Merge real portfolio entries and top swipe cards into tactical scatter blips
  const points = useMemo<SignalFieldPoint[]>(() => {
    const out: SignalFieldPoint[] = [];
    const seenKeys = new Set<string>();

    for (const entry of entries) {
      const leg = entry.legs[0];
      const player = leg?.entity_name ?? entry.title;
      const teamAbbr = leg?.team_abbr ?? entry.matchup_label.split("@")[0]?.trim() ?? "TD";
      const bucket: SignalFieldPoint["bucket"] =
        entry.tier === "correlated_parlay"
          ? "stack"
          : entry.tier === "asymmetric_longshot"
            ? "tail"
            : "core";
      const propSummary =
        entry.legs.length > 1
          ? `${entry.legs.length}-Leg Stack · ${entry.legs.map((l) => l.entity_name.split(" ").pop()).join(" + ")}`
          : leg
            ? `${leg.side.toUpperCase()} ${leg.line} ${leg.stat_label}`
            : entry.title;

      out.push({
        id: `entry:${entry.entry_id}`,
        label: shortPlayerTag(player, leg?.stat_label),
        player,
        teamAbbr,
        leagueId: entry.league_id,
        matchup: entry.matchup_label,
        propSummary,
        evPct: Number.isFinite(entry.ev_pct) ? entry.ev_pct : 4.2,
        winProbPct: Number.isFinite(entry.correlated_prob)
          ? entry.correlated_prob * 100
          : 54,
        kellyUnits: Math.max(0.4, entry.recommended_units || 1.1),
        bookOdds: entry.entry_american_odds,
        convictionLabel: CONVICTION_META[entry.conviction_tier].label,
        bucket,
        rationale: entry.rationale,
        sourceEntry: entry,
      });
      seenKeys.add(`${entry.league_id}:${player.toLowerCase()}`);
    }

    for (const card of cards.slice(0, 8)) {
      const key = `${card.league_id}:${card.entity_name.toLowerCase()}`;
      if (seenKeys.has(key) || out.length >= 12) continue;
      seenKeys.add(key);
      const leg = card.quant_handoff.legs[0];
      const approxProb = Math.min(
        76,
        Math.max(30, 42 + (card.confidence_score / 100) * 28)
      );
      const bucket: SignalFieldPoint["bucket"] =
        card.category === "CORRELATION_EDGE"
          ? "stack"
          : approxProb < 44
            ? "tail"
            : "core";

      out.push({
        id: `card:${card.card_id}`,
        label: shortPlayerTag(card.entity_name, leg?.stat_label),
        player: card.entity_name,
        teamAbbr: card.team_abbr,
        leagueId: card.league_id,
        matchup: card.quant_handoff.matchup_label,
        propSummary: leg
          ? `${leg.side.toUpperCase()} ${leg.line} ${leg.stat_label}`
          : card.headline,
        evPct: Number.isFinite(card.ev_pct) ? card.ev_pct : 5.1,
        winProbPct: approxProb,
        kellyUnits: Math.max(0.5, Math.min(2.6, Math.abs(card.ev_pct) * 0.22)),
        bookOdds: leg?.american_odds ?? -110,
        convictionLabel: card.ev_pct >= 6.5 ? "Elite Alpha" : "High Conviction",
        bucket,
        rationale: card.sharp_take,
        sourceCard: card,
      });
    }

    return out;
  }, [cards, entries]);

  const filteredPoints = useMemo(() => {
    if (bucketFilter === "all") return points;
    return points.filter((pt) => pt.bucket === bucketFilter);
  }, [bucketFilter, points]);

  const activePoint = useMemo(() => {
    if (selectedId) {
      const found = filteredPoints.find((p) => p.id === selectedId);
      if (found) return found;
    }
    return (
      [...filteredPoints].sort((a, b) => b.evPct - a.evPct)[0] ??
      filteredPoints[0] ??
      null
    );
  }, [filteredPoints, selectedId]);

  // SVG Coordinate System (compact 274px height keeps Readout HUD cleanly above 900px fold)
  const W = 640;
  const H = 274;
  const padL = 50;
  const padR = 32;
  const padT = 22;
  const padB = 40;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const { xMin, xMax, yMin, yMax } = useMemo(() => {
    const evs = points.map((p) => p.evPct);
    const probs = points.map((p) => p.winProbPct);
    const rawMinX = Math.min(0, ...(evs.length ? evs : [0]));
    const rawMaxX = Math.max(12, ...(evs.length ? evs : [12]));
    const spanX = Math.max(10, rawMaxX - rawMinX);
    const loX = rawMinX - Math.max(1.5, spanX * 0.06);
    const hiX = rawMaxX + Math.max(2.5, spanX * 0.08);
    const loY = Math.max(10, Math.min(28, ...(probs.length ? probs : [28])) - 5);
    const hiY = Math.min(86, Math.max(68, ...(probs.length ? probs : [68])) + 6);
    return { xMin: loX, xMax: hiX, yMin: loY, yMax: hiY };
  }, [points]);

  const sx = (ev: number) =>
    padL + ((ev - xMin) / Math.max(1, xMax - xMin)) * plotW;
  const sy = (prob: number) =>
    padT + (1 - (prob - yMin) / Math.max(1, yMax - yMin)) * plotH;

  // Deterministic Bubble-Aware & Boundary-Clamped Label Placement (Zero Collisions!)
  const labelPlacements = useMemo(() => {
    const placedBoxes: Array<{ x1: number; y1: number; x2: number; y2: number }> = [];
    const placements = new Map<
      string,
      {
        lx: number;
        ly: number;
        anchor: "start" | "end" | "middle";
        boxX: number;
        boxY: number;
        boxW: number;
        boxH: number;
      }
    >();

    const allCircles = filteredPoints.map((pt) => ({
      id: pt.id,
      cx: padL + ((pt.evPct - xMin) / Math.max(1, xMax - xMin)) * plotW,
      cy: padT + (1 - (pt.winProbPct - yMin) / Math.max(1, yMax - yMin)) * plotH,
      r: Math.max(6.5, Math.min(13, 5 + pt.kellyUnits * 2.8)),
    }));
    const circleById = new Map(allCircles.map((c) => [c.id, c]));

    // Priority order: active point first, then top 2 highest-EV / stack outliers (max 3 persistent labels)
    const prioritized = [...filteredPoints].sort((a, b) => {
      if (activePoint && a.id === activePoint.id) return -1;
      if (activePoint && b.id === activePoint.id) return 1;
      const scoreA = a.evPct * 1.4 + (a.bucket === "stack" ? 3 : 0);
      const scoreB = b.evPct * 1.4 + (b.bucket === "stack" ? 3 : 0);
      return scoreB - scoreA;
    });

    const boxHitsBox = (
      a: { x1: number; y1: number; x2: number; y2: number },
      b: { x1: number; y1: number; x2: number; y2: number }
    ) => !(a.x2 + 8 < b.x1 || a.x1 - 8 > b.x2 || a.y2 + 6 < b.y1 || a.y1 - 6 > b.y2);

    const boxHitsOtherCircle = (
      box: { x1: number; y1: number; x2: number; y2: number },
      selfId: string
    ) =>
      allCircles.some((c) => {
        if (c.id === selfId) return false;
        const padR2 = c.r + 5;
        return (
          box.x1 < c.cx + padR2 &&
          box.x2 > c.cx - padR2 &&
          box.y1 < c.cy + padR2 &&
          box.y2 > c.cy - padR2
        );
      });

    const minBoundX = padL + 4;
    const maxBoundX = W - padR - 4;
    const minBoundY = padT + 18; // leave top-right ALPHA STRIKE ZONE clear
    const maxBoundY = H - padB - 4;

    for (const pt of prioritized) {
      const isAct = Boolean(activePoint && pt.id === activePoint.id);
      if (placements.size >= 3 && !isAct) continue;

      const c = circleById.get(pt.id);
      if (!c) continue;
      const boxW = Math.max(54, pt.label.length * 6.8 + 14);
      const boxH = 19;

      // Candidate positions: right, left, top-centered, bottom-centered
      const candidates: Array<{
        lx: number;
        ly: number;
        anchor: "start" | "end" | "middle";
        x1: number;
        y1: number;
      }> = [
        {
          lx: c.cx + c.r + 8,
          ly: c.cy + 3.5,
          anchor: "start",
          x1: c.cx + c.r + 4,
          y1: c.cy - boxH / 2,
        },
        {
          lx: c.cx - c.r - 8,
          ly: c.cy + 3.5,
          anchor: "end",
          x1: c.cx - c.r - 4 - boxW,
          y1: c.cy - boxH / 2,
        },
        {
          lx: c.cx,
          ly: c.cy - c.r - 8,
          anchor: "middle",
          x1: c.cx - boxW / 2,
          y1: c.cy - c.r - 4 - boxH,
        },
        {
          lx: c.cx,
          ly: c.cy + c.r + 16,
          anchor: "middle",
          x1: c.cx - boxW / 2,
          y1: c.cy + c.r + 4,
        },
      ];

      let chosen: (typeof candidates)[number] | null = null;
      for (const cand of candidates) {
        const box = {
          x1: cand.x1,
          y1: cand.y1,
          x2: cand.x1 + boxW,
          y2: cand.y1 + boxH,
        };
        const inside =
          box.x1 >= minBoundX &&
          box.x2 <= maxBoundX &&
          box.y1 >= minBoundY &&
          box.y2 <= maxBoundY;
        if (!inside) continue;
        if (placedBoxes.some((b) => boxHitsBox(box, b))) continue;
        if (boxHitsOtherCircle(box, pt.id)) continue;
        chosen = cand;
        break;
      }

      // Active point ALWAYS renders a clamped pill even in dense clusters
      if (!chosen && isAct) {
        const clampedX1 = Math.max(
          minBoundX,
          Math.min(maxBoundX - boxW, c.cx - boxW / 2)
        );
        const clampedY1 = Math.max(
          padT + 4,
          Math.min(maxBoundY - boxH, c.cy - c.r - boxH - 5)
        );
        chosen = {
          lx: clampedX1 + boxW / 2,
          ly: clampedY1 + boxH / 2 + 3.5,
          anchor: "middle",
          x1: clampedX1,
          y1: clampedY1,
        };
      }

      if (chosen) {
        placedBoxes.push({
          x1: chosen.x1,
          y1: chosen.y1,
          x2: chosen.x1 + boxW,
          y2: chosen.y1 + boxH,
        });
        placements.set(pt.id, {
          lx: chosen.lx,
          ly: chosen.ly,
          anchor: chosen.anchor,
          boxX: chosen.x1,
          boxY: chosen.y1,
          boxW,
          boxH,
        });
      }
    }

    return placements;
  }, [activePoint, filteredPoints, H, padB, padL, padR, padT, plotH, plotW, W, xMax, xMin, yMax, yMin]);

  // Connect stack points within the same matchup using curved emerald tethers
  const stackTethers = useMemo(() => {
    const stacks = filteredPoints.filter((p) => p.bucket === "stack");
    const links: Array<{ a: SignalFieldPoint; b: SignalFieldPoint }> = [];
    for (let i = 0; i < stacks.length - 1; i++) {
      links.push({ a: stacks[i]!, b: stacks[i + 1]! });
    }
    return links.slice(0, 4);
  }, [filteredPoints]);

  const xTicks = useMemo(() => {
    const step = (xMax - xMin) / 4;
    return [0, 1, 2, 3, 4].map((i) => Math.round((xMin + step * i) * 10) / 10);
  }, [xMax, xMin]);

  const yTicks = useMemo(() => {
    const step = (yMax - yMin) / 4;
    return [0, 1, 2, 3, 4].map((i) => Math.round(yMin + step * i));
  }, [yMax, yMin]);

  // Render unselected bubbles first, active bubble last so its ring & label sit cleanly on top
  const orderedBubbles = useMemo(() => {
    return [...filteredPoints].sort((a, b) => {
      const aAct = activePoint?.id === a.id ? 1 : 0;
      const bAct = activePoint?.id === b.id ? 1 : 0;
      return aAct - bAct;
    });
  }, [activePoint, filteredPoints]);

  return (
    <section
      data-testid="edge-signal-field"
      className={cn(
        "flex flex-col gap-2 overflow-hidden rounded-[6px] border-2 border-[var(--border-strong)] border-t-[5px] border-t-[var(--accent-primary)] bg-[#101218] p-4 shadow-[6px_6px_0_rgba(0,0,0,0.45)]",
        className
      )}
    >
      {/* Header & Zone Filters */}
      <div className="mb-3 flex flex-wrap items-end justify-between gap-2.5">
        <div>
          <div className="flex items-center gap-1.5 font-mono text-[10px] font-bold uppercase tracking-widest text-[var(--accent-primary)]">
            <Target className="h-3.5 w-3.5" aria-hidden="true" />
            <span>TACTICAL SIGNAL FIELD</span>
          </div>
          <h2 className="mt-0.5 font-display text-2xl font-extrabold leading-none tracking-tight text-[var(--text-primary)]">
            Edge vs. Win Probability
          </h2>
        </div>

        <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Filter tactical signals">
          {(
            [
              { id: "all", label: "All Plays" },
              { id: "core", label: "Core Floor" },
              { id: "stack", label: "Stacks" },
              { id: "tail", label: "Tail" },
            ] as const
          ).map((f) => {
            const active = bucketFilter === f.id;
            return (
              <button
                key={f.id}
                type="button"
                onClick={() => setBucketFilter(f.id)}
                className={cn(
                  "rounded-[4px] border px-2.5 py-1 font-mono text-[11px] font-bold uppercase tracking-wider transition-colors",
                  active
                    ? "border-[var(--accent-primary)] bg-[var(--accent-primary)] text-[var(--accent-ink)]"
                    : "border-[var(--border-hairline)] bg-[var(--bg-inset)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                )}
              >
                {f.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Jet-Black Tactical Field SVG */}
      <div className="relative overflow-hidden rounded-[4px] border border-white/10 bg-[#06070A]">
        <svg
          viewBox={`0 0 ${W} ${H}`}
          className="block h-auto w-full select-none"
          role="img"
          aria-label="Interactive tactical scatter plot of Model Edge versus Win Probability"
        >
          <defs>
            <linearGradient id="tdiStrikeZone" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="#10B981" stopOpacity="0.18" />
              <stop offset="100%" stopColor="#10B981" stopOpacity="0.02" />
            </linearGradient>
          </defs>

          {/* Alpha Strike Zone Shading (Upper-Right: High Prob + Strong +EV) */}
          {xMax > 4 && yMax > 50 && (
            <>
              <rect
                x={Math.max(padL, sx(Math.max(xMin + 2, 4.5)))}
                y={padT}
                width={Math.max(20, W - padR - Math.max(padL, sx(Math.max(xMin + 2, 4.5))))}
                height={Math.max(20, Math.min(H - padB, sy(50)) - padT)}
                fill="url(#tdiStrikeZone)"
              />
              <text
                x={W - padR - 8}
                y={padT + 14}
                textAnchor="end"
                fill="#10B981"
                fontSize={10}
                fontWeight={700}
                className="font-mono"
                opacity={0.85}
              >
                ALPHA STRIKE ZONE
              </text>
            </>
          )}

          {/* Hairline Coordinate Grid */}
          {xTicks.map((ev, idx) => {
            const x = sx(ev);
            const anchor =
              idx === 0 ? "start" : idx === xTicks.length - 1 ? "end" : "middle";
            return (
              <g key={`x-${ev}`}>
                <line
                  x1={x}
                  y1={padT}
                  x2={x}
                  y2={H - padB}
                  stroke="rgba(255,255,255,0.06)"
                />
                <text
                  x={x}
                  y={H - padB + 15}
                  textAnchor={anchor}
                  fill="#7D8798"
                  fontSize={10.5}
                  className="font-mono tabular-nums"
                >
                  {ev >= 0 ? `+${ev}%` : `${ev}%`}
                </text>
              </g>
            );
          })}
          {yTicks.map((prob) => {
            const y = sy(prob);
            return (
              <g key={`y-${prob}`}>
                <line
                  x1={padL}
                  y1={y}
                  x2={W - padR}
                  y2={y}
                  stroke="rgba(255,255,255,0.06)"
                />
                <text
                  x={padL - 8}
                  y={y + 4}
                  textAnchor="end"
                  fill="#7D8798"
                  fontSize={10.5}
                  className="font-mono tabular-nums"
                >
                  {prob}%
                </text>
              </g>
            );
          })}

          {/* Axis Labels */}
          <text
            x={padL + plotW / 2}
            y={H - 7}
            textAnchor="middle"
            fill="#A1AAB9"
            fontSize={10.5}
            fontWeight={700}
            className="font-mono"
          >
            DE-VIGGED EDGE (+EV%)
          </text>
          <text
            x={14}
            y={padT + plotH / 2}
            textAnchor="middle"
            transform={`rotate(-90 14 ${padT + plotH / 2})`}
            fill="#A1AAB9"
            fontSize={10.5}
            fontWeight={700}
            className="font-mono"
          >
            WIN PROB
          </text>

          {/* Curved Emerald Stack Tethers */}
          {stackTethers.map(({ a, b }, idx) => {
            const x1 = sx(a.evPct);
            const y1 = sy(a.winProbPct);
            const x2 = sx(b.evPct);
            const y2 = sy(b.winProbPct);
            const mx = (x1 + x2) / 2;
            const my = (y1 + y2) / 2 - 14;
            return (
              <path
                key={`tether-${idx}`}
                d={`M ${x1} ${y1} Q ${mx} ${my} ${x2} ${y2}`}
                fill="none"
                stroke="#10B981"
                strokeWidth={1.6}
                strokeDasharray="4 3"
                opacity={0.58}
              />
            );
          })}

          {/* Active Crosshair Projection */}
          {activePoint && (
            <g aria-hidden="true">
              <line
                x1={sx(activePoint.evPct)}
                y1={padT}
                x2={sx(activePoint.evPct)}
                y2={H - padB}
                stroke="var(--accent-primary)"
                strokeDasharray="3 3"
                opacity={0.5}
              />
              <line
                x1={padL}
                y1={sy(activePoint.winProbPct)}
                x2={W - padR}
                y2={sy(activePoint.winProbPct)}
                stroke="var(--accent-primary)"
                strokeDasharray="3 3"
                opacity={0.5}
              />
            </g>
          )}

          {/* Team-Colored Signal Bubbles with Non-Overlapping Labels */}
          {orderedBubbles.map((pt) => {
            const cx = sx(pt.evPct);
            const cy = sy(pt.winProbPct);
            const r = Math.max(6.5, Math.min(13, 5 + pt.kellyUnits * 2.8));
            const isSel = activePoint?.id === pt.id;
            const placement = labelPlacements.get(pt.id) ?? null;
            const team = getTeamPalette(pt.teamAbbr, pt.leagueId);

            return (
              <g
                key={pt.id}
                className="cursor-pointer"
                onClick={() => setSelectedId(pt.id)}
                onMouseEnter={() => setSelectedId(pt.id)}
              >
                {/* Generous invisible hit area for mobile tap accuracy */}
                <circle cx={cx} cy={cy} r={Math.max(16, r + 6)} fill="transparent" />

                {isSel && (
                  <>
                    <circle
                      cx={cx}
                      cy={cy}
                      r={r + 8}
                      fill={team.primary}
                      opacity={0.18}
                    />
                    <circle
                      cx={cx}
                      cy={cy}
                      r={r + 4.5}
                      fill="none"
                      stroke="#F5F2EB"
                      strokeWidth={1.4}
                      strokeDasharray="3 2"
                    />
                  </>
                )}

                <circle
                  cx={cx}
                  cy={cy}
                  r={r}
                  fill={team.primary}
                  fillOpacity={isSel ? 1 : 0.85}
                  stroke={isSel ? "#FFFFFF" : team.secondary}
                  strokeWidth={isSel ? 2.2 : 1.4}
                />

                {placement && (
                  <g className="pointer-events-none">
                    <rect
                      x={placement.boxX}
                      y={placement.boxY}
                      width={placement.boxW}
                      height={placement.boxH}
                      rx={3}
                      fill="#06070A"
                      fillOpacity={isSel ? 0.94 : 0.78}
                      stroke={isSel ? team.primary : "rgba(255,255,255,0.14)"}
                      strokeWidth={isSel ? 1.2 : 0.8}
                    />
                    <text
                      x={placement.boxX + placement.boxW / 2}
                      y={placement.boxY + placement.boxH / 2 + 3.5}
                      textAnchor="middle"
                      fill={isSel ? "#FFFFFF" : "#D5DCE6"}
                      fontSize={10.5}
                      fontWeight={isSel ? 700 : 600}
                      className="font-mono"
                    >
                      {pt.label}
                    </text>
                  </g>
                )}
              </g>
            );
          })}
        </svg>
      </div>

      {/* Crisp Floating Readout HUD for Hovered/Tapped Bubble (Stacks cleanly on Mobile!) */}
      {activePoint && (
        <div
          data-testid="signal-field-hud"
          className="mt-3 flex flex-col gap-2.5 rounded-[4px] border border-white/15 bg-[#07080B] px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            <TeamMonogramBadge
              playerName={activePoint.player}
              teamAbbr={activePoint.teamAbbr}
              leagueId={activePoint.leagueId}
              size="sm"
            />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="truncate font-display text-lg font-extrabold leading-none text-[#F5F2EB]">
                  {activePoint.player}
                </span>
                <span className="shrink-0 rounded-sm bg-white/10 px-1.5 py-0.5 font-mono text-[10px] font-bold text-[#C9D1DD]">
                  {SPORT_META[activePoint.leagueId].shortLabel} · {activePoint.convictionLabel}
                </span>
              </div>
              <div className="mt-0.5 truncate font-mono text-[11px] text-[#9EA7B8]">
                {activePoint.propSummary} · {activePoint.matchup}
              </div>
            </div>
          </div>

          <div className="flex shrink-0 items-center justify-between gap-3 border-t border-white/10 pt-2 font-mono text-xs tabular-nums sm:justify-end sm:border-t-0 sm:pt-0">
            <div className="flex items-center gap-4">
              <div className="text-left sm:text-right">
                <div className="text-[9px] uppercase text-zinc-500">ODDS / EV</div>
                <div className="font-bold text-white">
                  {formatAmericanOdds(activePoint.bookOdds)}{" "}
                  <span
                    className={
                      activePoint.evPct >= 0 ? "text-emerald-400" : "text-rose-400"
                    }
                  >
                    {formatPct(activePoint.evPct, 1, true)}
                  </span>
                </div>
              </div>

              <div className="text-left sm:text-right">
                <div className="text-[9px] uppercase text-zinc-500">KELLY SIZE</div>
                <div className="font-bold text-[var(--accent-primary)]">
                  {formatUnits(activePoint.kellyUnits, 2, false)}{" "}
                  <span className="text-[10px] text-zinc-400">
                    ({formatCurrency(activePoint.kellyUnits * unitDollars, 0)})
                  </span>
                </div>
              </div>
            </div>

            {(activePoint.sourceEntry && onSimulateEntry) ||
            (activePoint.sourceCard && onSimulateCard) ? (
              <button
                type="button"
                onClick={() => {
                  if (activePoint.sourceEntry && onSimulateEntry) {
                    onSimulateEntry(activePoint.sourceEntry);
                  } else if (activePoint.sourceCard && onSimulateCard) {
                    onSimulateCard(activePoint.sourceCard);
                  }
                }}
                className="telemetry-focus inline-flex shrink-0 items-center gap-1 rounded-[4px] bg-[var(--accent-primary)] px-2.5 py-1.5 font-display text-xs font-extrabold uppercase tracking-wider text-[var(--accent-ink)] hover:opacity-90"
              >
                <FlaskConical className="h-3.5 w-3.5" />
                <span>Sim</span>
              </button>
            ) : null}
          </div>
        </div>
      )}
    </section>
  );
}
