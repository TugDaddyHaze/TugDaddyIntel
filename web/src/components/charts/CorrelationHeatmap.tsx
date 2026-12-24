"use client";

import React, { useCallback, useMemo, useState } from "react";
import { AnimatePresence, m } from "motion/react";
import { Group } from "@visx/group";
import { CheckCircle2, Crosshair } from "lucide-react";
import type {
  CorrelationEntity,
  CorrelationMatrix,
  CorrelationPair,
} from "@contracts/types";
import { Badge, cn } from "@/design-system";
import {
  clamp,
  getCorrelationColor,
  getCorrelationTextColor,
  useContainerSize,
} from "./chartUtils";

export interface CorrelationHeatmapProps {
  matrix: CorrelationMatrix;
  selectedEntityKeys?: readonly string[];
  onToggleEntity?: (entity: CorrelationEntity) => void;
  onSelectPair?: (
    pair: CorrelationPair | null,
    rowEntity: CorrelationEntity,
    colEntity: CorrelationEntity
  ) => void;
  maxSelection?: number;
  title?: string;
  className?: string;
}

interface HoveredCell {
  row: number;
  col: number;
}

const NAME_SUFFIXES = new Set(["jr.", "jr", "sr.", "sr", "ii", "iii", "iv", "v"]);

function shortEntityLabel(entity: CorrelationEntity): string {
  const parts = entity.entity_name.trim().split(/\s+/);
  let lastName = parts[parts.length - 1] ?? entity.entity_name;
  if (parts.length >= 2 && NAME_SUFFIXES.has(lastName.toLowerCase())) {
    lastName = parts[parts.length - 2] ?? lastName;
  }
  const statShort = entity.stat_label
    .replace(/Earned Runs Allowed/i, "ER")
    .replace(/Receiving Yards/i, "RecYd")
    .replace(/Passing Yards/i, "PassYd")
    .replace(/Rushing Yards/i, "RushYd")
    .replace(/Receptions/i, "Rec")
    .replace(/Goalie Saves/i, "Sv")
    .replace(/Blocked Shots/i, "Blk")
    .replace(/Shots on Goal/i, "SOG")
    .replace(/Pitcher Strikeouts/i, "Ks")
    .replace(/Strikeouts/i, "Ks")
    .replace(/Three Pointers Made|3-Pointers Made/i, "3PM")
    .replace(/Points \+ Rebounds \+ Assists/i, "PRA")
    .replace(/Hits \+ Runs \+ RBIs/i, "H+R+RBI")
    .replace(/Points/i, "Pts")
    .replace(/Assists/i, "Ast")
    .replace(/Rebounds/i, "Reb")
    .replace(/Goals/i, "G")
    .replace(/Total Bases/i, "TB");
  const combined = `${lastName} · ${statShort}`;
  return combined.length > 18 ? `${combined.slice(0, 17)}…` : combined;
}

export function CorrelationHeatmap({
  matrix,
  selectedEntityKeys = [],
  onToggleEntity,
  onSelectPair,
  maxSelection = 6,
  title = "Shrunk PSD Correlation Matrix",
  className,
}: CorrelationHeatmapProps) {
  const { ref, containerRef, width } = useContainerSize<HTMLDivElement>(640, 420);
  const [hovered, setHovered] = useState<HoveredCell | null>(null);

  const selectedSet = useMemo(
    () => new Set<string>(selectedEntityKeys),
    [selectedEntityKeys]
  );

  const pairLookup = useMemo(() => {
    const map = new Map<string, CorrelationPair>();
    for (const pair of matrix.pairs) {
      map.set(`${pair.entity_a_key}::${pair.entity_b_key}`, pair);
      map.set(`${pair.entity_b_key}::${pair.entity_a_key}`, pair);
    }
    return map;
  }, [matrix.pairs]);

  const entities = matrix.entities;
  const n = entities.length;

  const isCompact = width < 520;
  const leftMargin = isCompact ? 132 : 154;
  const topMargin = isCompact ? 104 : 114;
  const rightMargin = 20;
  const bottomMargin = 16;

  const usableWidth = Math.max(220, width - leftMargin - rightMargin);
  const rawCellSize = n > 0 ? Math.floor(usableWidth / n) : 44;
  const cellSize = clamp(rawCellSize, isCompact ? 34 : 40, 62);
  const gridSize = cellSize * n;
  const svgWidth = Math.max(width, leftMargin + gridSize + rightMargin);
  const svgHeight = topMargin + gridSize + bottomMargin;
  const cellGap = cellSize >= 44 ? 3 : 2;

  const handleCellActivate = useCallback(
    (rowIdx: number, colIdx: number) => {
      const rowEntity = entities[rowIdx];
      const colEntity = entities[colIdx];
      if (!rowEntity || !colEntity) return;

      if (rowIdx === colIdx) {
        onToggleEntity?.(rowEntity);
        return;
      }

      const pair =
        pairLookup.get(`${rowEntity.entity_key}::${colEntity.entity_key}`) ??
        null;

      if (onSelectPair) {
        onSelectPair(pair, rowEntity, colEntity);
      }

      if (onToggleEntity) {
        const rowSelected = selectedSet.has(rowEntity.entity_key);
        const colSelected = selectedSet.has(colEntity.entity_key);
        if (!rowSelected && !colSelected) {
          if (selectedSet.size + 2 <= maxSelection) {
            onToggleEntity(rowEntity);
            onToggleEntity(colEntity);
          } else if (selectedSet.size + 1 <= maxSelection) {
            onToggleEntity(rowEntity);
          }
        } else if (!rowSelected && selectedSet.size < maxSelection) {
          onToggleEntity(rowEntity);
        } else if (!colSelected && selectedSet.size < maxSelection) {
          onToggleEntity(colEntity);
        } else {
          onToggleEntity(colEntity);
        }
      }
    },
    [entities, maxSelection, onSelectPair, onToggleEntity, pairLookup, selectedSet]
  );

  const handleCellKeyDown = (
    event: React.KeyboardEvent<SVGRectElement>,
    rowIdx: number,
    colIdx: number
  ) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      handleCellActivate(rowIdx, colIdx);
      return;
    }
    let nextRow = rowIdx;
    let nextCol = colIdx;
    if (event.key === "ArrowRight") nextCol = Math.min(n - 1, colIdx + 1);
    else if (event.key === "ArrowLeft") nextCol = Math.max(0, colIdx - 1);
    else if (event.key === "ArrowDown") nextRow = Math.min(n - 1, rowIdx + 1);
    else if (event.key === "ArrowUp") nextRow = Math.max(0, rowIdx - 1);
    else return;

    event.preventDefault();
    setHovered({ row: nextRow, col: nextCol });
    const nextEl = containerRef.current?.querySelector<SVGRectElement>(
      `[data-cell="${nextRow}-${nextCol}"]`
    );
    nextEl?.focus();
  };

  const hoveredTelemetry = useMemo(() => {
    if (!hovered) return null;
    const rowEntity = entities[hovered.row];
    const colEntity = entities[hovered.col];
    if (!rowEntity || !colEntity) return null;

    const r = matrix.matrix[hovered.row]?.[hovered.col] ?? 0;
    const sampleSize = matrix.sample_sizes[hovered.row]?.[hovered.col] ?? 0;
    const ciLo = matrix.ci_lower[hovered.row]?.[hovered.col] ?? r;
    const ciHi = matrix.ci_upper[hovered.row]?.[hovered.col] ?? r;
    const pair =
      pairLookup.get(`${rowEntity.entity_key}::${colEntity.entity_key}`) ??
      null;

    // Anchor tooltip inside container bounds without clipping.
    const cellCenterX = leftMargin + hovered.col * cellSize + cellSize / 2;
    const cellTopY = topMargin + hovered.row * cellSize;
    const alignRight = cellCenterX > svgWidth * 0.56;
    const placeBelow = cellTopY < 130;

    return {
      rowEntity,
      colEntity,
      r,
      sampleSize,
      ciLo,
      ciHi,
      pair,
      isDiagonal: hovered.row === hovered.col,
      leftPx: clamp(
        alignRight ? cellCenterX - 252 : cellCenterX + 14,
        8,
        Math.max(8, width - 256)
      ),
      topPx: placeBelow ? cellTopY + cellSize + 10 : Math.max(8, cellTopY - 126),
    };
  }, [
    cellSize,
    entities,
    hovered,
    leftMargin,
    matrix,
    pairLookup,
    svgWidth,
    topMargin,
    width,
  ]);

  if (n === 0) {
    return (
      <div
        className={cn(
          "telemetry-surface rounded-2xl p-6 text-center text-sm text-[var(--text-secondary)]",
          className
        )}
      >
        No correlation entities available for this matchup.
      </div>
    );
  }

  return (
    <div
      data-testid="correlation-heatmap"
      className={cn(
        "telemetry-surface obsidian-grain relative flex flex-col gap-3 rounded-2xl p-4 sm:p-5",
        className
      )}
    >
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="flex items-center gap-2">
            <Crosshair
              className="h-3.5 w-3.5 text-[var(--accent-primary)]"
              aria-hidden="true"
            />
            <h3 className="font-display text-sm font-semibold text-[var(--text-primary)] sm:text-base">
              {title}
            </h3>
          </div>
          <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
            Click any cell or axis player to toggle correlated parlay legs (
            <span className="font-mono tabular-nums text-[var(--text-primary)]">
              {selectedSet.size}/{maxSelection}
            </span>{" "}
            selected).
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <Badge variant="default" size="xs">
            α={matrix.shrinkage_alpha.toFixed(2)}
          </Badge>
          <Badge variant="default" size="xs">
            λmin={matrix.min_eigenvalue.toExponential(1)}
          </Badge>
          {matrix.is_psd && (
            <Badge
              variant="positive"
              size="xs"
              icon={<CheckCircle2 className="h-3 w-3" />}
            >
              PSD
            </Badge>
          )}
        </div>
      </div>

      {/* Subtle scroll hint when wide matrix scrolls horizontally on mobile */}
      {svgWidth > width + 8 && (
        <div className="flex items-center justify-end font-mono text-[10px] text-[var(--text-muted)]">
          <span>Swipe matrix horizontally →</span>
        </div>
      )}

      {/* Responsive SVG Matrix */}
      <div
        ref={ref}
        className="telemetry-scrollbar relative w-full overflow-x-auto"
        onMouseLeave={() => setHovered(null)}
      >
        <svg
          width={svgWidth}
          height={svgHeight}
          viewBox={`0 0 ${svgWidth} ${svgHeight}`}
          role="grid"
          aria-label="Pairwise player prop correlation matrix"
          className="block select-none"
        >
          <Group left={leftMargin} top={topMargin}>
            {/* Animated Row & Column Hover Crosshairs */}
            {hovered && (
              <g aria-hidden="true">
                <m.rect
                  x={-leftMargin + 4}
                  y={0}
                  width={gridSize + leftMargin - 4}
                  height={cellSize}
                  rx={6}
                  fill="rgba(255, 255, 255, 0.045)"
                  initial={false}
                  animate={{ y: hovered.row * cellSize }}
                  transition={{ type: "spring", stiffness: 520, damping: 38 }}
                />
                <m.rect
                  x={0}
                  y={-topMargin + 8}
                  width={cellSize}
                  height={gridSize + topMargin - 8}
                  rx={6}
                  fill="rgba(255, 255, 255, 0.045)"
                  initial={false}
                  animate={{ x: hovered.col * cellSize }}
                  transition={{ type: "spring", stiffness: 520, damping: 38 }}
                />
              </g>
            )}

            {/* Column Axis Labels (angled 40deg) */}
            {entities.map((entity, colIdx) => {
              const isSelected = selectedSet.has(entity.entity_key);
              const isHoveredCol = hovered?.col === colIdx;
              const cx = colIdx * cellSize + cellSize / 2;

              return (
                <g
                  key={`col-${entity.entity_key}`}
                  transform={`translate(${cx}, -10) rotate(-38)`}
                  onClick={() => onToggleEntity?.(entity)}
                  className="cursor-pointer"
                >
                  <text
                    textAnchor="start"
                    fontSize={isCompact ? 9.5 : 10.5}
                    fontWeight={isSelected || isHoveredCol ? 600 : 500}
                    fill={
                      isSelected
                        ? "var(--accent-primary)"
                        : isHoveredCol
                          ? "#F3F5F8"
                          : "#9AA4B2"
                    }
                    className="font-mono transition-colors"
                  >
                    {shortEntityLabel(entity)}
                  </text>
                </g>
              );
            })}

            {/* Row Axis Labels */}
            {entities.map((entity, rowIdx) => {
              const isSelected = selectedSet.has(entity.entity_key);
              const isHoveredRow = hovered?.row === rowIdx;
              const cy = rowIdx * cellSize + cellSize / 2;

              return (
                <g
                  key={`row-${entity.entity_key}`}
                  transform={`translate(-10, ${cy})`}
                  onClick={() => onToggleEntity?.(entity)}
                  className="cursor-pointer"
                >
                  {isSelected && (
                    <circle
                      cx={-leftMargin + 16}
                      cy={0}
                      r={3}
                      fill="var(--accent-primary)"
                    />
                  )}
                  <text
                    textAnchor="end"
                    dominantBaseline="central"
                    fontSize={isCompact ? 9.5 : 10.5}
                    fontWeight={isSelected || isHoveredRow ? 600 : 500}
                    fill={
                      isSelected
                        ? "var(--accent-primary)"
                        : isHoveredRow
                          ? "#F3F5F8"
                          : "#9AA4B2"
                    }
                    className="font-mono transition-colors"
                  >
                    {shortEntityLabel(entity)}
                  </text>
                </g>
              );
            })}

            {/* Matrix Cells */}
            {entities.map((rowEntity, rowIdx) =>
              entities.map((colEntity, colIdx) => {
                const r = matrix.matrix[rowIdx]?.[colIdx] ?? 0;
                const isDiag = rowIdx === colIdx;
                const isCellHovered =
                  hovered?.row === rowIdx && hovered?.col === colIdx;
                const rowSelected = selectedSet.has(rowEntity.entity_key);
                const colSelected = selectedSet.has(colEntity.entity_key);
                const isBothSelected = rowSelected && colSelected && !isDiag;
                const isEndpointSelected =
                  (rowSelected || colSelected) && isDiag;

                const xPos = colIdx * cellSize + cellGap / 2;
                const yPos = rowIdx * cellSize + cellGap / 2;
                const size = cellSize - cellGap;

                return (
                  <g key={`${rowEntity.entity_key}-${colEntity.entity_key}`}>
                    <rect
                      data-cell={`${rowIdx}-${colIdx}`}
                      data-testid={`heatmap-cell-${rowIdx}-${colIdx}`}
                      tabIndex={rowIdx === 0 && colIdx === 0 ? 0 : -1}
                      role="gridcell"
                      aria-selected={isBothSelected || isEndpointSelected}
                      aria-label={`${rowEntity.entity_name} ${rowEntity.stat_label} versus ${colEntity.entity_name} ${colEntity.stat_label}, correlation ${r.toFixed(2)}`}
                      x={xPos}
                      y={yPos}
                      width={size}
                      height={size}
                      rx={6}
                      fill={getCorrelationColor(r, isDiag)}
                      stroke={
                        isBothSelected || isEndpointSelected
                          ? "var(--accent-primary)"
                          : isCellHovered
                            ? "rgba(255,255,255,0.65)"
                            : "rgba(255,255,255,0.06)"
                      }
                      strokeWidth={
                        isBothSelected || isEndpointSelected
                          ? 2
                          : isCellHovered
                            ? 1.5
                            : 1
                      }
                      style={{
                        filter:
                          isBothSelected
                            ? "drop-shadow(0 0 8px rgba(var(--accent-primary-rgb), 0.45))"
                            : undefined,
                      }}
                      className="cursor-pointer outline-none transition-[stroke,filter] duration-150 focus-visible:stroke-[var(--accent-primary)] focus-visible:stroke-2"
                      onMouseEnter={() =>
                        setHovered({ row: rowIdx, col: colIdx })
                      }
                      onFocus={() => setHovered({ row: rowIdx, col: colIdx })}
                      onClick={() => handleCellActivate(rowIdx, colIdx)}
                      onKeyDown={(e) => handleCellKeyDown(e, rowIdx, colIdx)}
                    />
                    <text
                      x={xPos + size / 2}
                      y={yPos + size / 2}
                      textAnchor="middle"
                      dominantBaseline="central"
                      fontSize={cellSize >= 44 ? 11 : 9.5}
                      fontWeight={Math.abs(r) >= 0.35 && !isDiag ? 700 : 500}
                      fill={getCorrelationTextColor(r, isDiag)}
                      className="pointer-events-none font-mono tabular-nums"
                    >
                      {isDiag
                        ? "1.00"
                        : `${r > 0 ? "+" : ""}${r.toFixed(2)}`}
                    </text>
                  </g>
                );
              })
            )}
          </Group>
        </svg>

        {/* Floating Telemetry Tooltip */}
        <AnimatePresence>
          {hoveredTelemetry && (
            <m.div
              key={`${hovered?.row}-${hovered?.col}`}
              initial={{ opacity: 0, y: 4, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 2, scale: 0.98 }}
              transition={{ duration: 0.14 }}
              style={{
                left: hoveredTelemetry.leftPx,
                top: hoveredTelemetry.topPx,
              }}
              className="pointer-events-none absolute z-30 w-60 rounded-xl border border-[var(--border-strong)] bg-[#0B0F17]/95 p-3 shadow-2xl backdrop-blur-md"
            >
              <div className="text-[11px] font-semibold leading-snug text-[var(--text-primary)]">
                {hoveredTelemetry.rowEntity.entity_name}{" "}
                <span className="text-[var(--text-muted)]">↔</span>{" "}
                {hoveredTelemetry.colEntity.entity_name}
              </div>
              <div className="mt-0.5 font-mono text-[10px] text-[var(--text-secondary)]">
                {hoveredTelemetry.rowEntity.stat_label} /{" "}
                {hoveredTelemetry.colEntity.stat_label}
              </div>

              <div className="mt-2 grid grid-cols-2 gap-2 border-t border-[var(--border-hairline)] pt-2 font-mono text-[11px] tabular-nums">
                <div>
                  <div className="text-[9px] uppercase text-[var(--text-muted)]">
                    Correlation r
                  </div>
                  <div
                    className={cn(
                      "text-sm font-bold",
                      hoveredTelemetry.r > 0.05
                        ? "text-emerald-400"
                        : hoveredTelemetry.r < -0.05
                          ? "text-rose-400"
                          : "text-[var(--text-primary)]"
                    )}
                  >
                    {hoveredTelemetry.r > 0 ? "+" : ""}
                    {hoveredTelemetry.r.toFixed(3)}
                  </div>
                </div>
                <div>
                  <div className="text-[9px] uppercase text-[var(--text-muted)]">
                    Sample n
                  </div>
                  <div className="text-sm font-semibold text-[var(--text-primary)]">
                    {hoveredTelemetry.sampleSize}
                  </div>
                </div>
                <div>
                  <div className="text-[9px] uppercase text-[var(--text-muted)]">
                    95% CI
                  </div>
                  <div className="text-[11px] text-[var(--text-secondary)]">
                    [{hoveredTelemetry.ciLo.toFixed(2)},{" "}
                    {hoveredTelemetry.ciHi.toFixed(2)}]
                  </div>
                </div>
                <div>
                  <div className="text-[9px] uppercase text-[var(--text-muted)]">
                    Shrinkage α
                  </div>
                  <div className="text-[11px] text-[var(--text-secondary)]">
                    {matrix.shrinkage_alpha.toFixed(2)}
                  </div>
                </div>
              </div>

              {hoveredTelemetry.pair?.narrative_tag && (
                <div className="mt-2 rounded bg-[var(--accent-soft)] px-2 py-1 font-mono text-[10px] text-[var(--accent-primary)]">
                  {hoveredTelemetry.pair.narrative_tag}
                </div>
              )}
            </m.div>
          )}
        </AnimatePresence>
      </div>

      {/* Diverging Color Scale Footer */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-hairline)] pt-2.5 font-mono text-[10px] text-[var(--text-muted)]">
        <div className="flex items-center gap-2">
          <span className="tabular-nums text-rose-400">-1.0 Inverse</span>
          <span
            aria-hidden="true"
            className="h-2 w-28 rounded-full sm:w-40"
            style={{
              background:
                "linear-gradient(90deg, #E11D48 0%, #881337 25%, #131A27 50%, #065F46 75%, #10B981 100%)",
            }}
          />
          <span className="tabular-nums text-emerald-400">+1.0 Stack</span>
        </div>
        <span className="tabular-nums">
          {n}×{n} Entities · Ledoit-Wolf Shrunk
        </span>
      </div>
    </div>
  );
}
