"use client";

import React, { useId, useMemo, useState } from "react";
import { AnimatePresence, m, useReducedMotion } from "motion/react";
import { Group } from "@visx/group";
import { area as d3Area, curveMonotoneX, line as d3Line } from "d3-shape";
import { scaleBand, scaleLinear } from "d3-scale";
import type {
  ChartAnnotation,
  ChartDataPoint,
  ChartStateDirective,
  ChartType,
  SportFilter,
} from "@contracts/types";
import { Badge, SPORT_META, cn } from "@/design-system";
import {
  clamp,
  formatCompactNum,
  getCorrelationColor,
  getCorrelationTextColor,
  safeDomain,
  useContainerSize,
} from "./chartUtils";

export interface ScrollytellingChartStageProps {
  directive: ChartStateDirective;
  sport?: SportFilter;
  stepIndex?: number;
  totalSteps?: number;
  compact?: boolean;
  className?: string;
}

const CHART_TYPE_LABELS: Readonly<Record<ChartType, string>> = {
  scatter_quadrant: "QUADRANT SCATTER",
  rolling_trend: "TRAJECTORY SPARK",
  distribution_ridge: "DISTRIBUTION RIDGE",
  correlation_heatmap: "CORRELATION MATRIX",
  split_bar: "DISTRIBUTION SPLIT",
};

function isPointHighlighted(
  pt: ChartDataPoint,
  highlightSet: ReadonlySet<string>
): boolean {
  if (pt.is_highlight) return true;
  if (highlightSet.size === 0) return false;
  return (
    highlightSet.has(pt.id) ||
    highlightSet.has(pt.label) ||
    highlightSet.has(pt.group)
  );
}

interface AnnotationLayerProps {
  annotations: readonly ChartAnnotation[];
  xToPx: (x: number) => number;
  yToPx: (y: number) => number;
  innerWidth: number;
  innerHeight: number;
  accentPrimary: string;
}

function AnnotationLayer({
  annotations,
  xToPx,
  yToPx,
  innerWidth,
  innerHeight,
  accentPrimary,
}: AnnotationLayerProps) {
  if (annotations.length === 0) return null;

  return (
    <g aria-label="Chart callout annotations">
      {annotations.map((ann, idx) => {
        const ax = clamp(xToPx(ann.x), 8, innerWidth - 8);
        const ay = clamp(yToPx(ann.y), 8, innerHeight - 8);
        const flipLeft = ax > innerWidth * 0.62;
        const flipDown = ay < 44;
        const boxW = Math.min(180, Math.max(88, ann.label.length * 6.4 + 18));
        const boxH = 24;
        const dx = flipLeft ? -boxW - 14 : 14;
        const dy = flipDown ? 14 : -boxH - 12;
        const bx = clamp(ax + dx, 2, Math.max(2, innerWidth - boxW - 2));
        const by = clamp(ay + dy, 2, Math.max(2, innerHeight - boxH - 2));

        const strokeColor =
          ann.emphasis === "primary"
            ? accentPrimary
            : ann.emphasis === "warning"
              ? "#F59E0B"
              : "#94A3B8";

        return (
          <m.g
            key={`${ann.label}-${idx}`}
            initial={{ opacity: 0, scale: 0.94 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{ duration: 0.3, delay: idx * 0.05 }}
          >
            <line
              x1={ax}
              y1={ay}
              x2={flipLeft ? bx + boxW : bx}
              y2={by + boxH / 2}
              stroke={strokeColor}
              strokeWidth={1.25}
              strokeDasharray="2 2"
              opacity={0.85}
            />
            <circle
              cx={ax}
              cy={ay}
              r={4}
              fill={strokeColor}
              stroke="#06080D"
              strokeWidth={1.5}
            />
            <rect
              x={bx}
              y={by}
              width={boxW}
              height={boxH}
              rx={6}
              fill="#0B0F17"
              fillOpacity={0.94}
              stroke={strokeColor}
              strokeWidth={1}
            />
            <text
              x={bx + 8}
              y={by + boxH / 2}
              dominantBaseline="central"
              fontSize={10}
              fontWeight={600}
              fill="#F3F5F8"
              className="font-mono"
            >
              {ann.label.length > 26
                ? `${ann.label.slice(0, 25)}…`
                : ann.label}
            </text>
          </m.g>
        );
      })}
    </g>
  );
}

export function ScrollytellingChartStage({
  directive,
  sport = "all",
  stepIndex,
  totalSteps,
  compact = false,
  className,
}: ScrollytellingChartStageProps) {
  const gradId = useId().replace(/:/g, "");
  const prefersReducedMotion = useReducedMotion();
  const { ref, width } = useContainerSize<HTMLDivElement>(
    compact ? 420 : 620,
    compact ? 220 : 340
  );
  const [hoveredPoint, setHoveredPoint] = useState<ChartDataPoint | null>(null);

  const sportMeta = SPORT_META[sport];
  const accentPrimary = sportMeta.primary;
  const accentSecondary = sportMeta.secondary;

  const isNarrow = width < 460;
  const height = compact ? 228 : isNarrow ? 286 : 340;
  const margin =
    directive.chart_type === "split_bar"
      ? {
          top: 20,
          right: isNarrow ? 42 : 58,
          bottom: 34,
          left: isNarrow ? Math.min(92, Math.floor(width * 0.34)) : compact ? 104 : 136,
        }
      : directive.chart_type === "correlation_heatmap"
        ? { top: 52, right: 16, bottom: 20, left: isNarrow ? 84 : compact ? 86 : 110 }
        : { top: 28, right: 22, bottom: 42, left: isNarrow ? 44 : 52 };

  const innerWidth = Math.max(80, width - margin.left - margin.right);
  const innerHeight = Math.max(120, height - margin.top - margin.bottom);

  const highlightSet = useMemo(
    () => new Set<string>(directive.highlight_entities),
    [directive.highlight_entities]
  );

  const hasAnyHighlight = useMemo(
    () =>
      directive.dataset.some((pt) => isPointHighlighted(pt, highlightSet)),
    [directive.dataset, highlightSet]
  );

  const renderChartBody = () => {
    const data = directive.dataset;
    if (data.length === 0) {
      return (
        <div className="flex h-full items-center justify-center font-mono text-xs text-[var(--text-muted)]">
          No telemetry points in this narrative step
        </div>
      );
    }

    /* ---------------- 1. SCATTER QUADRANT ---------------- */
    if (directive.chart_type === "scatter_quadrant") {
      const [xMin, xMax] = safeDomain(
        data.map((d) => d.x),
        0.1,
        directive.axis_focus?.x_min,
        directive.axis_focus?.x_max
      );
      const [yMin, yMax] = safeDomain(
        data.map((d) => d.y),
        0.1,
        directive.axis_focus?.y_min,
        directive.axis_focus?.y_max
      );

      const xScale = scaleLinear().domain([xMin, xMax]).range([0, innerWidth]);
      const yScale = scaleLinear().domain([yMin, yMax]).range([innerHeight, 0]);
      const secVals = data
        .map((d) => d.secondary_value)
        .filter((v): v is number => v !== null && Number.isFinite(v));
      const rScale = scaleLinear()
        .domain(
          secVals.length > 0
            ? [Math.min(...secVals), Math.max(...secVals) + 1e-6]
            : [0, 1]
        )
        .range([compact ? 4 : 5, compact ? 9 : 12]);

      const refX = directive.reference_line_x;
      const refY = directive.reference_line_y;

      return (
        <svg
          width="100%"
          height={height}
          viewBox={`0 0 ${width} ${height}`}
          role="img"
          aria-label={directive.title}
          className="block w-full max-w-full overflow-hidden"
        >
          <Group left={margin.left} top={margin.top}>
            {/* Gridlines */}
            {yScale.ticks(4).map((t) => (
              <g key={`y-${t}`}>
                <line
                  x1={0}
                  x2={innerWidth}
                  y1={yScale(t)}
                  y2={yScale(t)}
                  stroke="rgba(255,255,255,0.06)"
                />
                <text
                  x={-8}
                  y={yScale(t)}
                  textAnchor="end"
                  dominantBaseline="central"
                  fontSize={10}
                  fill="#647084"
                  className="font-mono tabular-nums"
                >
                  {formatCompactNum(t)}
                </text>
              </g>
            ))}
            {xScale.ticks(5).map((t) => (
              <g key={`x-${t}`}>
                <line
                  x1={xScale(t)}
                  x2={xScale(t)}
                  y1={0}
                  y2={innerHeight}
                  stroke="rgba(255,255,255,0.04)"
                />
                <text
                  x={xScale(t)}
                  y={innerHeight + 16}
                  textAnchor="middle"
                  fontSize={10}
                  fill="#647084"
                  className="font-mono tabular-nums"
                >
                  {formatCompactNum(t)}
                </text>
              </g>
            ))}

            {/* Quadrant Reference Lines */}
            {refX !== null && Number.isFinite(refX) && (
              <line
                x1={xScale(refX)}
                x2={xScale(refX)}
                y1={0}
                y2={innerHeight}
                stroke="rgba(255,255,255,0.28)"
                strokeDasharray="4 4"
              />
            )}
            {refY !== null && Number.isFinite(refY) && (
              <line
                x1={0}
                x2={innerWidth}
                y1={yScale(refY)}
                y2={yScale(refY)}
                stroke="rgba(255,255,255,0.28)"
                strokeDasharray="4 4"
              />
            )}

            {/* Scatter Points (render dimmed first, spotlight points on top) */}
            {data
              .slice()
              .sort(
                (a, b) =>
                  Number(isPointHighlighted(a, highlightSet)) -
                  Number(isPointHighlighted(b, highlightSet))
              )
              .map((pt, ptIdx) => {
                const highlighted = isPointHighlighted(pt, highlightSet);
                const dimmed = hasAnyHighlight && !highlighted;
                const cx = clamp(xScale(pt.x), 4, innerWidth - 4);
                const cy = clamp(yScale(pt.y), 4, innerHeight - 4);
                const radius =
                  pt.secondary_value !== null
                    ? rScale(pt.secondary_value)
                    : highlighted
                      ? 7.5
                      : 5;

                return (
                  <g
                    key={`${pt.id}-${ptIdx}`}
                    className="cursor-pointer"
                    onMouseEnter={() => setHoveredPoint(pt)}
                    onMouseLeave={() => setHoveredPoint(null)}
                  >
                    {highlighted && (
                      <m.circle
                        cx={cx}
                        cy={cy}
                        r={radius + 5}
                        fill={accentPrimary}
                        initial={false}
                        animate={{ cx, cy, opacity: 0.22 }}
                        transition={{ duration: 0.45 }}
                      />
                    )}
                    <m.circle
                      cx={cx}
                      cy={cy}
                      r={radius}
                      fill={highlighted ? accentPrimary : "#64748B"}
                      stroke={highlighted ? "#F3F5F8" : "rgba(255,255,255,0.18)"}
                      strokeWidth={highlighted ? 1.6 : 1}
                      initial={false}
                      animate={{
                        cx,
                        cy,
                        opacity: dimmed ? 0.24 : highlighted ? 1 : 0.82,
                      }}
                      transition={
                        prefersReducedMotion
                          ? { duration: 0 }
                          : { type: "spring", stiffness: 220, damping: 26 }
                      }
                    />
                    {highlighted &&
                      !compact &&
                      !directive.annotation_callouts.some(
                        (ann) =>
                          ann.label.toLowerCase().includes(pt.label.toLowerCase()) ||
                          (Math.abs(xScale(ann.x) - cx) < 18 &&
                            Math.abs(yScale(ann.y) - cy) < 18)
                      ) && (
                        <text
                          x={cx}
                          y={cy - radius - 6}
                          textAnchor="middle"
                          fontSize={10}
                          fontWeight={600}
                          fill="#F3F5F8"
                          className="pointer-events-none font-mono"
                        >
                          {pt.label}
                        </text>
                      )}
                  </g>
                );
              })}

            <AnnotationLayer
              annotations={directive.annotation_callouts}
              xToPx={(v) => xScale(v)}
              yToPx={(v) => yScale(v)}
              innerWidth={innerWidth}
              innerHeight={innerHeight}
              accentPrimary={accentPrimary}
            />

            {/* Axis Titles (Width-clamped horizontal Y-Axis Header prevents both rotated & right-edge clipping!) */}
            <text
              x={innerWidth / 2}
              y={innerHeight + 34}
              textAnchor="middle"
              fontSize={10}
              fill="#9AA4B2"
              className="font-mono uppercase tracking-wider"
            >
              {directive.x_label.length > Math.max(20, Math.floor(innerWidth / 6.5))
                ? `${directive.x_label.slice(0, Math.max(19, Math.floor(innerWidth / 6.5) - 1))}…`
                : directive.x_label}
            </text>
            <text
              x={0}
              y={-12}
              textAnchor="start"
              fontSize={9.5}
              fontWeight={600}
              fill="#9AA4B2"
              className="font-mono uppercase tracking-wider"
            >
              <title>{directive.y_label}</title>
              ↑{" "}
              {directive.y_label.length > Math.max(18, Math.floor(innerWidth / 6.4))
                ? `${directive.y_label.slice(0, Math.max(17, Math.floor(innerWidth / 6.4) - 1))}…`
                : directive.y_label}
            </text>
          </Group>
        </svg>
      );
    }

    /* ---------------- 2. ROLLING TREND ---------------- */
    if (directive.chart_type === "rolling_trend") {
      const [xMin, xMax] = safeDomain(
        data.map((d) => d.x),
        0.03,
        directive.axis_focus?.x_min,
        directive.axis_focus?.x_max
      );
      const [yMin, yMax] = safeDomain(
        data.map((d) => d.y),
        0.12,
        directive.axis_focus?.y_min,
        directive.axis_focus?.y_max
      );

      const xScale = scaleLinear().domain([xMin, xMax]).range([0, innerWidth]);
      const yScale = scaleLinear().domain([yMin, yMax]).range([innerHeight, 0]);

      const groups = new Map<string, ChartDataPoint[]>();
      for (const pt of data) {
        const key = pt.group || "Series";
        const arr = groups.get(key) ?? [];
        arr.push(pt);
        groups.set(key, arr);
      }
      const seriesList = Array.from(groups.entries()).map(([group, pts]) => {
        const sorted = pts.slice().sort((a, b) => a.x - b.x);
        const isHl = sorted.some((p) => isPointHighlighted(p, highlightSet));
        return { group, points: sorted, isHighlight: isHl };
      });

      const lineGen = d3Line<ChartDataPoint>()
        .x((d) => clamp(xScale(d.x), 0, innerWidth))
        .y((d) => clamp(yScale(d.y), 0, innerHeight))
        .curve(curveMonotoneX);

      const areaGen = d3Area<ChartDataPoint>()
        .x((d) => clamp(xScale(d.x), 0, innerWidth))
        .y0(innerHeight)
        .y1((d) => clamp(yScale(d.y), 0, innerHeight))
        .curve(curveMonotoneX);

      return (
        <svg
          width="100%"
          height={height}
          viewBox={`0 0 ${width} ${height}`}
          role="img"
          aria-label={directive.title}
          className="block w-full max-w-full overflow-hidden"
        >
          <defs>
            <linearGradient
              id={`trend-fill-${gradId}`}
              x1="0"
              y1="0"
              x2="0"
              y2="1"
            >
              <stop offset="0%" stopColor={accentPrimary} stopOpacity="0.32" />
              <stop offset="100%" stopColor={accentPrimary} stopOpacity="0.01" />
            </linearGradient>
          </defs>
          <Group left={margin.left} top={margin.top}>
            {yScale.ticks(4).map((t) => (
              <g key={`ty-${t}`}>
                <line
                  x1={0}
                  x2={innerWidth}
                  y1={yScale(t)}
                  y2={yScale(t)}
                  stroke="rgba(255,255,255,0.06)"
                />
                <text
                  x={-8}
                  y={yScale(t)}
                  textAnchor="end"
                  dominantBaseline="central"
                  fontSize={10}
                  fill="#647084"
                  className="font-mono tabular-nums"
                >
                  {formatCompactNum(t)}
                </text>
              </g>
            ))}

            {xScale.ticks(Math.min(6, data.length)).map((t) => (
              <text
                key={`tx-${t}`}
                x={xScale(t)}
                y={innerHeight + 16}
                textAnchor="middle"
                fontSize={10}
                fill="#647084"
                className="font-mono tabular-nums"
              >
                {formatCompactNum(t)}
              </text>
            ))}

            {directive.reference_line_y !== null &&
              Number.isFinite(directive.reference_line_y) && (
                <line
                  x1={0}
                  x2={innerWidth}
                  y1={yScale(directive.reference_line_y)}
                  y2={yScale(directive.reference_line_y)}
                  stroke={accentSecondary}
                  strokeWidth={1.25}
                  strokeDasharray="4 4"
                  opacity={0.75}
                />
              )}

            {seriesList.map((series, sIdx) => {
              const highlighted = series.isHighlight || !hasAnyHighlight;
              const pathStr = lineGen(series.points) ?? "";
              const areaStr = areaGen(series.points) ?? "";
              const strokeColor = highlighted
                ? sIdx === 0 || series.isHighlight
                  ? accentPrimary
                  : accentSecondary
                : "#64748B";

              return (
                <g key={series.group}>
                  {highlighted && (series.isHighlight || sIdx === 0) && (
                    <path d={areaStr} fill={`url(#trend-fill-${gradId})`} />
                  )}
                  <m.path
                    d={pathStr}
                    fill="none"
                    stroke={strokeColor}
                    strokeWidth={highlighted ? 2.4 : 1.5}
                    strokeDasharray={highlighted ? undefined : "4 4"}
                    opacity={highlighted ? 1 : 0.34}
                    initial={
                      prefersReducedMotion ? false : { pathLength: 0.1 }
                    }
                    animate={{ pathLength: 1 }}
                    transition={{ duration: 0.5, ease: [0.22, 1, 0.36, 1] }}
                  />
                  {series.points.map((pt, ptIdx) => {
                    const ptHl = isPointHighlighted(pt, highlightSet);
                    return (
                      <circle
                        key={`${series.group}-${pt.id}-${ptIdx}`}
                        cx={xScale(pt.x)}
                        cy={yScale(pt.y)}
                        r={ptHl ? 4.5 : highlighted ? 3 : 2.2}
                        fill={highlighted ? strokeColor : "#64748B"}
                        stroke="#06080D"
                        strokeWidth={1.2}
                        opacity={highlighted ? 1 : 0.35}
                        className="cursor-pointer"
                        onMouseEnter={() => setHoveredPoint(pt)}
                        onMouseLeave={() => setHoveredPoint(null)}
                      />
                    );
                  })}
                </g>
              );
            })}

            <AnnotationLayer
              annotations={directive.annotation_callouts}
              xToPx={(v) => xScale(v)}
              yToPx={(v) => yScale(v)}
              innerWidth={innerWidth}
              innerHeight={innerHeight}
              accentPrimary={accentPrimary}
            />

            <text
              x={innerWidth / 2}
              y={innerHeight + 34}
              textAnchor="middle"
              fontSize={10}
              fill="#9AA4B2"
              className="font-mono uppercase tracking-wider"
            >
              {directive.x_label}
            </text>
          </Group>
        </svg>
      );
    }

    /* ---------------- 3. DISTRIBUTION RIDGE ---------------- */
    if (directive.chart_type === "distribution_ridge") {
      const [xMin, xMax] = safeDomain(
        data.map((d) => d.x),
        0.04,
        directive.axis_focus?.x_min,
        directive.axis_focus?.x_max
      );
      const xScale = scaleLinear().domain([xMin, xMax]).range([0, innerWidth]);

      const groups = new Map<string, ChartDataPoint[]>();
      for (const pt of data) {
        const key = pt.group || "Distribution";
        const list = groups.get(key) ?? [];
        list.push(pt);
        groups.set(key, list);
      }

      const ridgeEntries = Array.from(groups.entries()).map(([group, pts]) => ({
        group,
        points: pts.slice().sort((a, b) => a.x - b.x),
        isHighlight: pts.some((p) => isPointHighlighted(p, highlightSet)),
      }));

      const laneCount = Math.max(ridgeEntries.length, 1);
      const laneStep = innerHeight / laneCount;
      const ridgeAmplitude = Math.min(laneStep * 1.15, innerHeight * 0.55);

      return (
        <svg
          width="100%"
          height={height}
          viewBox={`0 0 ${width} ${height}`}
          role="img"
          aria-label={directive.title}
          className="block w-full max-w-full overflow-hidden"
        >
          <Group left={margin.left} top={margin.top}>
            {directive.reference_line_x !== null &&
              Number.isFinite(directive.reference_line_x) && (
                <line
                  x1={xScale(directive.reference_line_x)}
                  x2={xScale(directive.reference_line_x)}
                  y1={0}
                  y2={innerHeight}
                  stroke={accentSecondary}
                  strokeWidth={1.3}
                  strokeDasharray="4 4"
                />
              )}

            {ridgeEntries.map((entry, idx) => {
              const baselineY = (idx + 0.85) * laneStep;
              const maxY = Math.max(
                0.001,
                ...entry.points.map((p) => Math.max(0, p.y))
              );
              const localY = scaleLinear()
                .domain([0, maxY])
                .range([baselineY, baselineY - ridgeAmplitude]);

              const rArea = d3Area<ChartDataPoint>()
                .x((d) => clamp(xScale(d.x), 0, innerWidth))
                .y0(baselineY)
                .y1((d) => localY(Math.max(0, d.y)))
                .curve(curveMonotoneX);

              const rLine = d3Line<ChartDataPoint>()
                .x((d) => clamp(xScale(d.x), 0, innerWidth))
                .y((d) => localY(Math.max(0, d.y)))
                .curve(curveMonotoneX);

              const highlighted = entry.isHighlight || !hasAnyHighlight;

              return (
                <g key={entry.group}>
                  <line
                    x1={0}
                    x2={innerWidth}
                    y1={baselineY}
                    y2={baselineY}
                    stroke="rgba(255,255,255,0.08)"
                  />
                  <m.path
                    d={rArea(entry.points) ?? ""}
                    fill={highlighted ? accentPrimary : "#475569"}
                    initial={{ opacity: 0 }}
                    animate={{ opacity: highlighted ? 0.3 : 0.12 }}
                    transition={{ duration: 0.35 }}
                  />
                  <m.path
                    d={rLine(entry.points) ?? ""}
                    fill="none"
                    stroke={highlighted ? accentPrimary : "#64748B"}
                    strokeWidth={highlighted ? 2.1 : 1.3}
                    opacity={highlighted ? 1 : 0.42}
                  />
                  <text
                    x={4}
                    y={baselineY - 6}
                    fontSize={10}
                    fontWeight={highlighted ? 600 : 400}
                    fill={highlighted ? "#F3F5F8" : "#647084"}
                    className="font-mono"
                  >
                    {entry.group}
                  </text>
                </g>
              );
            })}

            <AnnotationLayer
              annotations={directive.annotation_callouts}
              xToPx={(v) => xScale(v)}
              yToPx={() => innerHeight * 0.45}
              innerWidth={innerWidth}
              innerHeight={innerHeight}
              accentPrimary={accentPrimary}
            />

            {xScale.ticks(5).map((t) => (
              <text
                key={`rx-${t}`}
                x={xScale(t)}
                y={innerHeight + 16}
                textAnchor="middle"
                fontSize={10}
                fill="#647084"
                className="font-mono tabular-nums"
              >
                {formatCompactNum(t)}
              </text>
            ))}

            <text
              x={innerWidth / 2}
              y={innerHeight + 34}
              textAnchor="middle"
              fontSize={10}
              fill="#9AA4B2"
              className="font-mono uppercase tracking-wider"
            >
              {directive.x_label}
            </text>
          </Group>
        </svg>
      );
    }

    /* ---------------- 4. CORRELATION HEATMAP (STAGE VARIANT) ---------------- */
    if (directive.chart_type === "correlation_heatmap") {
      const rows = Array.from(new Set(data.map((d) => d.group || `${d.y}`)));
      const cols = Array.from(new Set(data.map((d) => d.label || `${d.x}`)));
      const cellW = Math.max(24, Math.floor(innerWidth / Math.max(cols.length, 1)));
      const cellH = Math.max(24, Math.floor(innerHeight / Math.max(rows.length, 1)));
      const cellSize = Math.min(cellW, cellH, 52);

      return (
        <svg
          width="100%"
          height={height}
          viewBox={`0 0 ${width} ${height}`}
          role="img"
          aria-label={directive.title}
          className="block w-full max-w-full overflow-hidden"
        >
          <Group left={margin.left} top={margin.top}>
            {cols.map((col, cIdx) => (
              <text
                key={`hc-${col}`}
                x={cIdx * cellSize + cellSize / 2}
                y={-10}
                textAnchor="middle"
                fontSize={9.5}
                fill="#9AA4B2"
                className="font-mono"
              >
                {col.slice(0, 8)}
              </text>
            ))}
            {rows.map((row, rIdx) => (
              <text
                key={`hr-${row}`}
                x={-8}
                y={rIdx * cellSize + cellSize / 2}
                textAnchor="end"
                dominantBaseline="central"
                fontSize={9.5}
                fill="#9AA4B2"
                className="font-mono"
              >
                {row.slice(0, 11)}
              </text>
            ))}
            {data.map((pt) => {
              const rIdx = rows.indexOf(pt.group || `${pt.y}`);
              const cIdx = cols.indexOf(pt.label || `${pt.x}`);
              if (rIdx < 0 || cIdx < 0) return null;
              const rVal = pt.secondary_value ?? pt.y;
              const highlighted = isPointHighlighted(pt, highlightSet);
              const dimmed = hasAnyHighlight && !highlighted;

              return (
                <g
                  key={pt.id}
                  className="cursor-pointer"
                  onMouseEnter={() => setHoveredPoint(pt)}
                  onMouseLeave={() => setHoveredPoint(null)}
                >
                  <rect
                    x={cIdx * cellSize + 1.5}
                    y={rIdx * cellSize + 1.5}
                    width={cellSize - 3}
                    height={cellSize - 3}
                    rx={5}
                    fill={getCorrelationColor(rVal, false)}
                    opacity={dimmed ? 0.3 : 1}
                    stroke={
                      highlighted ? accentPrimary : "rgba(255,255,255,0.08)"
                    }
                    strokeWidth={highlighted ? 2 : 1}
                  />
                  <text
                    x={cIdx * cellSize + cellSize / 2}
                    y={rIdx * cellSize + cellSize / 2}
                    textAnchor="middle"
                    dominantBaseline="central"
                    fontSize={10}
                    fill={getCorrelationTextColor(rVal, false)}
                    opacity={dimmed ? 0.45 : 1}
                    className="pointer-events-none font-mono tabular-nums"
                  >
                    {rVal > 0 ? "+" : ""}
                    {rVal.toFixed(2)}
                  </text>
                </g>
              );
            })}
          </Group>
        </svg>
      );
    }

    /* ---------------- 5. SPLIT BAR ---------------- */
    const barLabels = data.map((d) => d.label);
    const yBand = scaleBand<string>()
      .domain(barLabels)
      .range([0, innerHeight])
      .padding(0.28);

    const values = data.map((d) => d.y);
    const [vMin, vMax] = safeDomain(
      [...values, 0],
      0.1,
      directive.axis_focus?.y_min,
      directive.axis_focus?.y_max
    );
    const xScale = scaleLinear().domain([vMin, vMax]).range([0, innerWidth]);
    const zeroX = clamp(xScale(0), 0, innerWidth);

    return (
      <svg
        width="100%"
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label={directive.title}
        className="block w-full max-w-full overflow-hidden"
      >
        <Group left={margin.left} top={margin.top}>
          {xScale.ticks(4).map((t) => (
            <g key={`bx-${t}`}>
              <line
                x1={xScale(t)}
                x2={xScale(t)}
                y1={0}
                y2={innerHeight}
                stroke="rgba(255,255,255,0.06)"
              />
              <text
                x={xScale(t)}
                y={innerHeight + 16}
                textAnchor="middle"
                fontSize={10}
                fill="#647084"
                className="font-mono tabular-nums"
              >
                {formatCompactNum(t)}
              </text>
            </g>
          ))}

          {directive.reference_line_y !== null &&
            Number.isFinite(directive.reference_line_y) && (
              <line
                x1={clamp(xScale(directive.reference_line_y), 0, innerWidth)}
                x2={clamp(xScale(directive.reference_line_y), 0, innerWidth)}
                y1={0}
                y2={innerHeight}
                stroke={accentSecondary}
                strokeWidth={1.3}
                strokeDasharray="4 4"
              />
            )}

          {data.map((pt) => {
            const topY = yBand(pt.label) ?? 0;
            const barH = Math.max(8, yBand.bandwidth());
            const valX = clamp(xScale(pt.y), 0, innerWidth);
            const barX = Math.min(zeroX, valX);
            const barW = Math.max(2, Math.abs(valX - zeroX));
            const highlighted = isPointHighlighted(pt, highlightSet);
            const dimmed = hasAnyHighlight && !highlighted;
            const formattedVal = formatCompactNum(pt.y);
            const pillW = Math.max(28, formattedVal.length * 6.5 + 10);
            const pillH = 16;
            const rawPillX = pt.y >= 0 ? valX + 5 : valX - 5 - pillW;
            const pillX = clamp(rawPillX, 2, innerWidth + margin.right - pillW - 4);
            const pillY = topY + barH / 2 - pillH / 2;

            return (
              <g
                key={pt.id}
                className="cursor-pointer"
                onMouseEnter={() => setHoveredPoint(pt)}
                onMouseLeave={() => setHoveredPoint(null)}
              >
                <text
                  x={-10}
                  y={topY + barH / 2}
                  textAnchor="end"
                  dominantBaseline="central"
                  fontSize={10.5}
                  fontWeight={highlighted ? 600 : 400}
                  fill={dimmed ? "#647084" : "#F3F5F8"}
                  className="font-mono"
                >
                  {pt.label.length > 15
                    ? `${pt.label.slice(0, 14)}…`
                    : pt.label}
                </text>
                <m.rect
                  x={barX}
                  y={topY}
                  height={barH}
                  rx={4}
                  fill={
                    highlighted
                      ? accentPrimary
                      : pt.y < 0
                        ? "#F43F5E"
                        : "#475569"
                  }
                  initial={prefersReducedMotion ? { width: barW } : { width: 0 }}
                  animate={{
                    width: barW,
                    opacity: dimmed ? 0.28 : highlighted ? 1 : 0.85,
                  }}
                  transition={{ type: "spring", stiffness: 210, damping: 26 }}
                />
                {/* Opaque dark pill prevents reference_line_y dashed stroke from slicing numeric labels */}
                <rect
                  x={pillX}
                  y={pillY}
                  width={pillW}
                  height={pillH}
                  rx={3}
                  fill="#090A0D"
                  fillOpacity={0.92}
                />
                <text
                  x={pillX + pillW / 2}
                  y={topY + barH / 2}
                  textAnchor="middle"
                  dominantBaseline="central"
                  fontSize={10}
                  fontWeight={600}
                  fill={dimmed ? "#647084" : "#F3F5F8"}
                  className="font-mono tabular-nums"
                >
                  {formattedVal}
                </text>
              </g>
            );
          })}
        </Group>
      </svg>
    );
  };

  return (
    <div
      data-testid="scrollytelling-chart-stage"
      data-chart-type={directive.chart_type}
      className={cn(
        "telemetry-surface obsidian-grain relative flex flex-col gap-3 rounded-2xl p-4 sm:p-5",
        className
      )}
    >
      {/* Top accent bar */}
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 h-[1.5px] opacity-80"
        style={{
          background: `linear-gradient(90deg, ${accentPrimary}, ${accentSecondary}, transparent)`,
        }}
      />

      {/* Stage Header */}
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge variant="league" league={sport} size="xs">
              {CHART_TYPE_LABELS[directive.chart_type]}
            </Badge>
            {typeof stepIndex === "number" && typeof totalSteps === "number" && (
              <span className="font-mono text-[10px] tabular-nums text-[var(--text-muted)]">
                STEP {String(stepIndex + 1).padStart(2, "0")} /{" "}
                {String(totalSteps).padStart(2, "0")}
              </span>
            )}
          </div>
          <h3
            className={cn(
              "mt-1.5 font-display font-semibold leading-snug text-[var(--text-primary)]",
              compact ? "text-sm" : "text-base sm:text-lg"
            )}
          >
            {directive.title}
          </h3>
          {!compact && directive.subtitle && (
            <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
              {directive.subtitle}
            </p>
          )}
        </div>

        {/* Live hovered entity telemetry chip */}
        {hoveredPoint && (
          <div className="shrink-0 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-inset)] px-2.5 py-1.5 text-right font-mono text-[10px] tabular-nums">
            <div className="font-semibold text-[var(--text-primary)]">
              {hoveredPoint.label}
            </div>
            <div className="text-[var(--text-secondary)]">
              x: {formatCompactNum(hoveredPoint.x)} · y:{" "}
              {formatCompactNum(hoveredPoint.y)}
            </div>
          </div>
        )}
      </div>

      {/* Animated Chart Stage Canvas */}
      <div ref={ref} className="relative w-full">
        <AnimatePresence mode="wait">
          <m.div
            key={`${directive.chart_type}-${directive.title}`}
            initial={prefersReducedMotion ? false : { opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: -4 }}
            transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }}
          >
            {renderChartBody()}
          </m.div>
        </AnimatePresence>
      </div>
    </div>
  );
}
