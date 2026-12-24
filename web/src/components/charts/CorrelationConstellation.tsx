"use client";

import React, { useMemo, useState } from "react";
import { Crosshair, Sparkles } from "lucide-react";
import type {
  CorrelationEntity,
  CorrelationMatrix,
  CorrelationPair,
} from "@contracts/types";
import {
  cn,
  formatAmericanOdds,
  getTeamPalette,
} from "@/design-system";

export interface CorrelationConstellationProps {
  matrix: CorrelationMatrix;
  selectedEntityKeys?: readonly string[];
  onToggleEntity?: (entity: CorrelationEntity) => void;
  maxSelection?: number;
  title?: string;
  className?: string;
}

const NAME_SUFFIXES = new Set(["jr.", "jr", "sr.", "sr", "ii", "iii", "iv", "v"]);

function compactNodeLabel(entity: CorrelationEntity): string {
  const parts = entity.entity_name.trim().split(/\s+/);
  let lastName = parts[parts.length - 1] ?? entity.entity_name;
  if (parts.length >= 2 && NAME_SUFFIXES.has(lastName.toLowerCase())) {
    lastName = parts[parts.length - 2] ?? lastName;
  }
  const stat = entity.stat_label
    .replace(/Receiving Yards/i, "RecYd")
    .replace(/Passing Yards/i, "PassYd")
    .replace(/Rushing Yards/i, "RushYd")
    .replace(/Receptions/i, "Rec")
    .replace(/Total Bases/i, "TB")
    .replace(/Shots on Goal/i, "SOG")
    .replace(/Goalie Saves/i, "Sv")
    .replace(/Blocked Shots/i, "Blk")
    .replace(/Pitcher Strikeouts/i, "Ks")
    .replace(/Strikeouts/i, "Ks")
    .replace(/Three Pointers Made|3-Pointers Made/i, "3PM")
    .replace(/Points \+ Rebounds \+ Assists/i, "PRA")
    .replace(/Hits \+ Runs \+ RBIs/i, "H+R+RBI")
    .replace(/Points/i, "Pts")
    .replace(/Assists/i, "Ast")
    .replace(/Rebounds/i, "Reb")
    .replace(/Goals/i, "G")
    .replace(/Earned Runs Allowed/i, "ER");
  const out = `${lastName} · ${stat}`;
  return out.length > 18 ? `${out.slice(0, 17)}…` : out;
}

export function CorrelationConstellation({
  matrix,
  selectedEntityKeys = [],
  onToggleEntity,
  maxSelection = 6,
  title = "Correlation Constellation",
  className,
}: CorrelationConstellationProps) {
  const [hoveredNodeKey, setHoveredNodeKey] = useState<string | null>(null);
  const [hoveredPair, setHoveredPair] = useState<CorrelationPair | null>(null);

  const selectedSet = useMemo(
    () => new Set<string>(selectedEntityKeys),
    [selectedEntityKeys]
  );

  // Show up to 10 highest-signal nodes (always retaining selected legs) for zero label overlap
  const visibleNodes = useMemo(() => {
    const all = matrix.entities;
    if (all.length <= 10) return all;
    const score = new Map<string, number>();
    for (const pair of matrix.pairs) {
      const w = Math.abs(pair.correlation);
      score.set(pair.entity_a_key, (score.get(pair.entity_a_key) ?? 0) + w);
      score.set(pair.entity_b_key, (score.get(pair.entity_b_key) ?? 0) + w);
    }
    return [...all]
      .sort((a, b) => {
        const aSel = selectedSet.has(a.entity_key) ? 1 : 0;
        const bSel = selectedSet.has(b.entity_key) ? 1 : 0;
        if (aSel !== bSel) return bSel - aSel;
        return (score.get(b.entity_key) ?? 0) - (score.get(a.entity_key) ?? 0);
      })
      .slice(0, 10);
  }, [matrix.entities, matrix.pairs, selectedSet]);

  const visibleKeySet = useMemo(
    () => new Set<string>(visibleNodes.map((e) => e.entity_key)),
    [visibleNodes]
  );

  // Filter chords to visible nodes with meaningful correlation (|ρ| >= 0.12) or selected legs
  const chords = useMemo(() => {
    const out: CorrelationPair[] = [];
    for (const pair of matrix.pairs) {
      if (!visibleKeySet.has(pair.entity_a_key) || !visibleKeySet.has(pair.entity_b_key)) {
        continue;
      }
      const bothSelected =
        selectedSet.has(pair.entity_a_key) && selectedSet.has(pair.entity_b_key);
      if (bothSelected || Math.abs(pair.correlation) >= 0.12) {
        out.push(pair);
      }
    }
    return out;
  }, [matrix.pairs, selectedSet, visibleKeySet]);

  // SVG Layout geometry tuned so labels NEVER clip at 390px, 840px, or 1440px
  const W = 640;
  const H = 440;
  const cx = W / 2;
  const cy = H / 2;
  const R = 114;

  const nodePositions = useMemo(() => {
    const n = Math.max(1, visibleNodes.length);
    const map = new Map<
      string,
      {
        entity: CorrelationEntity;
        x: number;
        y: number;
        lx: number;
        ly: number;
        angle: number;
      }
    >();
    visibleNodes.forEach((entity, i) => {
      const angle = -Math.PI / 2 + (i * 2 * Math.PI) / n;
      map.set(entity.entity_key, {
        entity,
        x: cx + R * Math.cos(angle),
        y: cy + R * Math.sin(angle),
        lx: cx + (R + 22) * Math.cos(angle),
        ly: cy + (R + 22) * Math.sin(angle),
        angle,
      });
    });
    return map;
  }, [cx, cy, visibleNodes]);

  const hoveredEntity = hoveredNodeKey
    ? nodePositions.get(hoveredNodeKey)?.entity ?? null
    : null;

  const topPartnerForHovered = useMemo(() => {
    if (!hoveredNodeKey) return null;
    const related = chords
      .filter(
        (p) => p.entity_a_key === hoveredNodeKey || p.entity_b_key === hoveredNodeKey
      )
      .sort((a, b) => Math.abs(b.correlation) - Math.abs(a.correlation));
    return related[0] ?? null;
  }, [chords, hoveredNodeKey]);

  return (
    <section
      data-testid="correlation-constellation"
      className={cn(
        "overflow-hidden rounded-[6px] border-2 border-[var(--border-strong)] border-t-[5px] border-t-[var(--accent-primary)] bg-[#101218] p-4 shadow-[6px_6px_0_rgba(0,0,0,0.45)]",
        className
      )}
    >
      {/* Header & Strict Quant Legend */}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-hairline)] pb-3">
        <div>
          <div className="flex items-center gap-1.5 font-mono text-[10px] font-bold uppercase tracking-widest text-[var(--accent-primary)]">
            <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
            <span>RADIAL CHORD WEB · PSD COVARIANCE</span>
          </div>
          <h2 className="mt-0.5 font-display text-2xl font-extrabold leading-none text-[var(--text-primary)]">
            {title}
          </h2>
        </div>

        <div className="flex flex-wrap items-center gap-3 font-mono text-[11px] tabular-nums">
          <span className="flex items-center gap-1.5 text-emerald-400">
            <span className="inline-block h-[2.5px] w-4 rounded bg-emerald-400" />
            +ρ Synergy
          </span>
          <span className="flex items-center gap-1.5 text-rose-400">
            <span className="inline-block w-4 border-t-2 border-dashed border-rose-400" />
            -ρ Inverse
          </span>
          <span className="rounded-sm bg-white/10 px-2 py-0.5 text-[10px] text-[var(--text-secondary)]">
            {selectedEntityKeys.length}/{maxSelection} Active
          </span>
        </div>
      </div>

      {/* Live Pair / Node Telemetry Readout Bar */}
      <div className="mb-3 flex min-h-[38px] items-center justify-between gap-2 rounded-[4px] border border-white/10 bg-[#06070A] px-3 py-1.5 text-xs">
        {hoveredPair ? (
          <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
            <strong className="font-sans text-xs text-white">
              {hoveredPair.entity_a_label} ↔ {hoveredPair.entity_b_label}
            </strong>
            <span
              className={cn(
                "rounded-sm px-1.5 py-0.5 font-bold",
                hoveredPair.correlation >= 0
                  ? "bg-emerald-500/20 text-emerald-300"
                  : "bg-rose-500/20 text-rose-300"
              )}
            >
              ρ {hoveredPair.correlation >= 0 ? "+" : ""}
              {hoveredPair.correlation.toFixed(2)}
            </span>
            <span className="text-zinc-400">
              CI [{hoveredPair.ci_lower.toFixed(2)}, {hoveredPair.ci_upper.toFixed(2)}] · n=
              {hoveredPair.sample_size} · {hoveredPair.narrative_tag}
            </span>
          </div>
        ) : hoveredEntity ? (
          <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
            <strong className="font-sans text-xs text-white">
              {hoveredEntity.entity_name} ({hoveredEntity.team_abbr}) ·{" "}
              {hoveredEntity.stat_label} {hoveredEntity.default_line} (
              {formatAmericanOdds(hoveredEntity.default_odds_american)})
            </strong>
            {topPartnerForHovered && (
              <span
                className={cn(
                  "font-bold",
                  topPartnerForHovered.correlation >= 0
                    ? "text-emerald-400"
                    : "text-rose-400"
                )}
              >
                Top Link:{" "}
                {topPartnerForHovered.entity_a_key === hoveredEntity.entity_key
                  ? topPartnerForHovered.entity_b_label
                  : topPartnerForHovered.entity_a_label}{" "}
                ({topPartnerForHovered.correlation >= 0 ? "+" : ""}
                {topPartnerForHovered.correlation.toFixed(2)})
              </span>
            )}
          </div>
        ) : (
          <div className="flex items-center gap-2 font-mono text-[11px] text-zinc-400">
            <Crosshair className="h-3.5 w-3.5 shrink-0 text-[var(--accent-primary)]" />
            <span>
              Tap any team-ringed node to add/remove from your Parlay Slip · Hover chords for shrunk ρ
            </span>
          </div>
        )}
      </div>

      {/* Jet-Black Radial Chord Web Stage */}
      <div className="relative overflow-hidden rounded-[4px] border border-white/10 bg-[#06070A]">
        <svg
          viewBox={`0 0 ${W} ${H}`}
          className="block h-auto w-full select-none"
          role="img"
          aria-label="Interactive radial correlation constellation web"
        >
          <defs>
            <radialGradient id="tdiConstCore" cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="#10B981" stopOpacity="0.12" />
              <stop offset="100%" stopColor="#10B981" stopOpacity="0" />
            </radialGradient>
          </defs>

          {/* Precision Orbital Guides */}
          <circle
            cx={cx}
            cy={cy}
            r={R}
            fill="url(#tdiConstCore)"
            stroke="rgba(255,255,255,0.12)"
            strokeWidth={1.2}
          />
          <circle
            cx={cx}
            cy={cy}
            r={R * 0.62}
            fill="none"
            stroke="rgba(255,255,255,0.05)"
            strokeDasharray="3 5"
          />
          <circle
            cx={cx}
            cy={cy}
            r={22}
            fill="#0A0C12"
            stroke="rgba(255,255,255,0.16)"
          />
          <text
            x={cx}
            y={cy - 2}
            textAnchor="middle"
            fill="#F5F2EB"
            fontSize={10}
            fontWeight={700}
            className="font-mono"
          >
            PSD ρ
          </text>
          <text
            x={cx}
            y={cy + 10}
            textAnchor="middle"
            fill="#10B981"
            fontSize={8.5}
            fontWeight={600}
            className="font-mono"
          >
            λ≥{Math.max(0, matrix.min_eigenvalue).toFixed(2)}
          </text>

          {/* Quadratic Bezier Correlation Chords (Strict Emerald +ρ / Crimson -ρ) */}
          {chords.map((pair) => {
            const a = nodePositions.get(pair.entity_a_key);
            const b = nodePositions.get(pair.entity_b_key);
            if (!a || !b) return null;

            const bothSelected =
              selectedSet.has(pair.entity_a_key) &&
              selectedSet.has(pair.entity_b_key);
            const touchesHover = hoveredNodeKey
              ? pair.entity_a_key === hoveredNodeKey ||
                pair.entity_b_key === hoveredNodeKey
              : false;
            const isExactHover =
              hoveredPair?.entity_a_key === pair.entity_a_key &&
              hoveredPair?.entity_b_key === pair.entity_b_key;

            let opacity = 0.24;
            if (hoveredNodeKey) {
              opacity = touchesHover ? 0.94 : 0.06;
            } else if (hoveredPair) {
              opacity = isExactHover ? 1.0 : 0.07;
            } else if (bothSelected) {
              opacity = 0.96;
            }

            const posCorr = pair.correlation >= 0;
            const strokeColor = posCorr ? "#10B981" : "#F43F5E";
            const strokeWidth = Math.max(
              1.4,
              Math.abs(pair.correlation) *
                (bothSelected || touchesHover || isExactHover ? 6.4 : 4.2)
            );

            // Control point pulled gracefully toward center
            const ctrlX = cx * 0.68 + ((a.x + b.x) / 2) * 0.32;
            const ctrlY = cy * 0.68 + ((a.y + b.y) / 2) * 0.32;
            let badgeX = 0.25 * a.x + 0.5 * ctrlX + 0.25 * b.x;
            let badgeY = 0.25 * a.y + 0.5 * ctrlY + 0.25 * b.y;
            const distFromCenter = Math.hypot(badgeX - cx, badgeY - cy);
            if (distFromCenter < 42) {
              // Slide label along the chord toward node A (t = 0.28) so it clears the center medallion cleanly
              const t = 0.28;
              const inv = 1 - t;
              badgeX = inv * inv * a.x + 2 * inv * t * ctrlX + t * t * b.x;
              badgeY = inv * inv * a.y + 2 * inv * t * ctrlY + t * t * b.y;
            }
            const showBadge = bothSelected || touchesHover || isExactHover;

            return (
              <g
                key={`${pair.entity_a_key}::${pair.entity_b_key}`}
                className="cursor-pointer"
                onMouseEnter={() => {
                  setHoveredPair(pair);
                  setHoveredNodeKey(null);
                }}
                onMouseLeave={() => setHoveredPair(null)}
              >
                <path
                  d={`M ${a.x.toFixed(1)} ${a.y.toFixed(1)} Q ${ctrlX.toFixed(1)} ${ctrlY.toFixed(1)} ${b.x.toFixed(1)} ${b.y.toFixed(1)}`}
                  fill="none"
                  stroke="transparent"
                  strokeWidth={14}
                />
                <path
                  d={`M ${a.x.toFixed(1)} ${a.y.toFixed(1)} Q ${ctrlX.toFixed(1)} ${ctrlY.toFixed(1)} ${b.x.toFixed(1)} ${b.y.toFixed(1)}`}
                  fill="none"
                  stroke={strokeColor}
                  strokeWidth={strokeWidth}
                  strokeDasharray={posCorr ? undefined : "5 4"}
                  strokeLinecap="round"
                  opacity={opacity}
                  style={{ transition: "opacity 180ms ease, stroke-width 180ms ease" }}
                />
                {showBadge && (
                  <g className="pointer-events-none">
                    <rect
                      x={badgeX - 21}
                      y={badgeY - 9}
                      width={42}
                      height={16}
                      rx={3}
                      fill="#06070A"
                      stroke={strokeColor}
                      strokeWidth={1}
                    />
                    <text
                      x={badgeX}
                      y={badgeY + 3}
                      textAnchor="middle"
                      fill={posCorr ? "#34D399" : "#FB7185"}
                      fontSize={10}
                      fontWeight={700}
                      className="font-mono tabular-nums"
                    >
                      {posCorr ? "+" : ""}
                      {pair.correlation.toFixed(2)}
                    </text>
                  </g>
                )}
              </g>
            );
          })}

          {/* Team-Ringed Radial Nodes & Collision-Safe Outer Labels */}
          {visibleNodes.map((entity) => {
            const p = nodePositions.get(entity.entity_key);
            if (!p) return null;
            const isSel = selectedSet.has(entity.entity_key);
            const isHov = hoveredNodeKey === entity.entity_key;
            const team = getTeamPalette(entity.team_abbr, matrix.league_id);
            const cosA = Math.cos(p.angle);
            const sinA = Math.sin(p.angle);
            const anchor =
              Math.abs(cosA) < 0.2 ? "middle" : cosA > 0 ? "start" : "end";
            const dy = sinA < -0.82 ? -10 : sinA > 0.82 ? 12 : 2;

            return (
              <g
                key={entity.entity_key}
                className="cursor-pointer"
                onClick={() => onToggleEntity?.(entity)}
                onMouseEnter={() => {
                  setHoveredNodeKey(entity.entity_key);
                  setHoveredPair(null);
                }}
                onMouseLeave={() => setHoveredNodeKey(null)}
              >
                <circle cx={p.x} cy={p.y} r={18} fill="transparent" />

                {/* Selected Orbital Glow */}
                {isSel && (
                  <>
                    <circle
                      cx={p.x}
                      cy={p.y}
                      r={15}
                      fill={team.primary}
                      opacity={0.22}
                    />
                    <circle
                      cx={p.x}
                      cy={p.y}
                      r={11.5}
                      fill="none"
                      stroke={team.secondary}
                      strokeWidth={1.6}
                      strokeDasharray="3 2"
                    />
                  </>
                )}

                {/* Team-Colored Outer Node Ring */}
                <circle
                  cx={p.x}
                  cy={p.y}
                  r={isSel || isHov ? 8 : 6.5}
                  fill={isSel ? team.primary : "#131722"}
                  stroke={isSel || isHov ? "#FFFFFF" : team.primary}
                  strokeWidth={isSel ? 2.2 : 2}
                />

                {/* Outer Player + Stat + Team Label */}
                <text
                  x={p.lx}
                  y={p.ly + dy}
                  textAnchor={anchor}
                  fill={isSel || isHov ? "#FFFFFF" : "#C5CDD9"}
                  fontSize={11}
                  fontWeight={isSel ? 700 : 600}
                  className="font-mono"
                >
                  {compactNodeLabel(entity)}
                </text>
                <text
                  x={p.lx}
                  y={p.ly + dy + 13}
                  textAnchor={anchor}
                  fill={isSel ? team.secondary : "#6E788A"}
                  fontSize={9.5}
                  fontWeight={700}
                  className="font-mono tabular-nums"
                >
                  {entity.team_abbr} · {formatAmericanOdds(entity.default_odds_american)}
                </text>
              </g>
            );
          })}
        </svg>
      </div>
    </section>
  );
}
