"use client";

import React, { useId, useMemo, useState } from "react";
import { Group } from "@visx/group";
import { area as d3Area, curveMonotoneX, line as d3Line } from "d3-shape";
import { scaleBand, scaleLinear } from "d3-scale";
import {
  Activity,
  BarChart3,
  Layers,
  Target,
  TrendingUp,
} from "lucide-react";
import type {
  AtomicDistributionBucket,
  AtomicPortfolioDistribution,
  CalibrationBin,
  EquityPoint,
  SettledPickRecord,
} from "@contracts/types";
import {
  Badge,
  MetricTicker,
  cn,
  formatCurrency,
  formatPct,
  formatUnits,
} from "@/design-system";
import {
  ATOMIC_ZONE_COLORS,
  clamp,
  formatCompactNum,
  safeDomain,
  useContainerSize,
} from "./chartUtils";

/* ==========================================================================
   1. Cumulative Bankroll / PnL Equity Curve
   ========================================================================== */

export interface EquityCurveChartProps {
  equityCurve: readonly EquityPoint[];
  className?: string;
}

export function EquityCurveChart({
  equityCurve,
  className,
}: EquityCurveChartProps) {
  const gradId = useId().replace(/:/g, "");
  const { ref, width } = useContainerSize<HTMLDivElement>(560, 240);
  const [mode, setMode] = useState<"units" | "bankroll">("units");
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const height = 228;
  const margin = { top: 16, right: 16, bottom: 28, left: 52 };
  const innerW = Math.max(140, width - margin.left - margin.right);
  const innerH = height - margin.top - margin.bottom;

  const geometry = useMemo(() => {
    if (equityCurve.length === 0) return null;
    const values = equityCurve.map((pt) =>
      mode === "units" ? pt.cumulative_units : pt.bankroll_value
    );
    const [yMin, yMax] = safeDomain(
      mode === "units" ? [...values, 0] : values,
      0.1
    );

    const xScale = scaleLinear()
      .domain([0, Math.max(equityCurve.length - 1, 1)])
      .range([0, innerW]);

    const yScale = scaleLinear().domain([yMin, yMax]).range([innerH, 0]);

    const lineGen = d3Line<EquityPoint>()
      .x((_, i) => xScale(i))
      .y((d) =>
        yScale(mode === "units" ? d.cumulative_units : d.bankroll_value)
      )
      .curve(curveMonotoneX);

    const areaGen = d3Area<EquityPoint>()
      .x((_, i) => xScale(i))
      .y0(mode === "units" ? clamp(yScale(0), 0, innerH) : innerH)
      .y1((d) =>
        yScale(mode === "units" ? d.cumulative_units : d.bankroll_value)
      )
      .curve(curveMonotoneX);

    const latest = equityCurve[equityCurve.length - 1] ?? null;
    const isPositive = latest ? latest.cumulative_units >= 0 : true;

    return {
      xScale,
      yScale,
      linePath: lineGen(equityCurve) ?? "",
      areaPath: areaGen(equityCurve) ?? "",
      zeroY: mode === "units" ? yScale(0) : null,
      latest,
      strokeColor: isPositive ? "#10B981" : "#F43F5E",
    };
  }, [equityCurve, innerH, innerW, mode]);

  const activePoint =
    hoverIdx !== null
      ? equityCurve[hoverIdx] ?? geometry?.latest ?? null
      : geometry?.latest ?? null;

  return (
    <div
      data-testid="equity-curve-chart"
      className={cn(
        "telemetry-surface obsidian-grain flex flex-col gap-3 rounded-2xl p-4 sm:p-5",
        className
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="flex items-center gap-1.5">
            <TrendingUp
              className="h-3.5 w-3.5 text-emerald-400"
              aria-hidden="true"
            />
            <h3 className="font-display text-sm font-semibold text-[var(--text-primary)]">
              Cumulative Bankroll &amp; PnL Curve
            </h3>
          </div>
          {activePoint && (
            <p className="mt-0.5 font-mono text-[11px] tabular-nums text-[var(--text-secondary)]">
              {activePoint.date_label} ·{" "}
              <strong className="text-[var(--text-primary)]">
                {formatUnits(activePoint.cumulative_units, 2)}
              </strong>{" "}
              ({formatCurrency(activePoint.bankroll_value, 0)}) · DD{" "}
              {formatPct(activePoint.drawdown_pct, 1)}
            </p>
          )}
        </div>

        <div className="inline-flex rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-inset)] p-0.5 font-mono text-[10px]">
          <button
            type="button"
            onClick={() => setMode("units")}
            className={cn(
              "rounded-md px-2 py-1 transition-colors",
              mode === "units"
                ? "bg-[var(--bg-elevated)] font-semibold text-[var(--text-primary)]"
                : "text-[var(--text-muted)] hover:text-[var(--text-secondary)]"
            )}
          >
            UNITS
          </button>
          <button
            type="button"
            onClick={() => setMode("bankroll")}
            className={cn(
              "rounded-md px-2 py-1 transition-colors",
              mode === "bankroll"
                ? "bg-[var(--bg-elevated)] font-semibold text-[var(--text-primary)]"
                : "text-[var(--text-muted)] hover:text-[var(--text-secondary)]"
            )}
          >
            BANKROLL
          </button>
        </div>
      </div>

      <div
        ref={ref}
        className="w-full overflow-hidden"
        onMouseLeave={() => setHoverIdx(null)}
      >
        {geometry ? (
          <svg
            width="100%"
            height={height}
            viewBox={`0 0 ${width} ${height}`}
            role="img"
            aria-label="Cumulative bankroll and profit curve"
            className="block w-full max-w-full overflow-visible"
          >
            <defs>
              <linearGradient
                id={`eq-${gradId}`}
                x1="0"
                y1="0"
                x2="0"
                y2="1"
              >
                <stop
                  offset="0%"
                  stopColor={geometry.strokeColor}
                  stopOpacity="0.30"
                />
                <stop
                  offset="100%"
                  stopColor={geometry.strokeColor}
                  stopOpacity="0.01"
                />
              </linearGradient>
            </defs>

            <Group left={margin.left} top={margin.top}>
              {geometry.yScale.ticks(4).map((t) => (
                <g key={t}>
                  <line
                    x1={0}
                    x2={innerW}
                    y1={geometry.yScale(t)}
                    y2={geometry.yScale(t)}
                    stroke="rgba(255,255,255,0.06)"
                  />
                  <text
                    x={-8}
                    y={geometry.yScale(t)}
                    textAnchor="end"
                    dominantBaseline="central"
                    fontSize={10}
                    fill="#647084"
                    className="font-mono tabular-nums"
                  >
                    {mode === "units"
                      ? `${t > 0 ? "+" : ""}${formatCompactNum(t)}u`
                      : `$${formatCompactNum(t)}`}
                  </text>
                </g>
              ))}

              {geometry.zeroY !== null && (
                <line
                  x1={0}
                  x2={innerW}
                  y1={geometry.zeroY}
                  y2={geometry.zeroY}
                  stroke="rgba(255,255,255,0.22)"
                  strokeDasharray="3 3"
                />
              )}

              <path d={geometry.areaPath} fill={`url(#eq-${gradId})`} />
              <path
                d={geometry.linePath}
                fill="none"
                stroke={geometry.strokeColor}
                strokeWidth={2.2}
              />

              {hoverIdx !== null && activePoint && (
                <g aria-hidden="true">
                  <line
                    x1={geometry.xScale(hoverIdx)}
                    x2={geometry.xScale(hoverIdx)}
                    y1={0}
                    y2={innerH}
                    stroke="rgba(255,255,255,0.2)"
                    strokeDasharray="2 2"
                  />
                  <circle
                    cx={geometry.xScale(hoverIdx)}
                    cy={geometry.yScale(
                      mode === "units"
                        ? activePoint.cumulative_units
                        : activePoint.bankroll_value
                    )}
                    r={4}
                    fill={geometry.strokeColor}
                    stroke="#06080D"
                    strokeWidth={1.5}
                  />
                </g>
              )}

              {(() => {
                const nPts = equityCurve.length;
                const desired = width < 460 ? 4 : 5;
                const tickSet = new Set<number>();
                if (nPts <= desired) {
                  for (let i = 0; i < nPts; i += 1) tickSet.add(i);
                } else {
                  for (let k = 0; k < desired; k += 1) {
                    tickSet.add(Math.round((k * (nPts - 1)) / (desired - 1)));
                  }
                }

                return equityCurve.map((pt, idx) => {
                  const showTick = tickSet.has(idx);
                  const hitW = innerW / Math.max(nPts, 1);
                  const isFirst = idx === 0;
                  const isLast = idx === nPts - 1;

                  return (
                    <g key={`${pt.date_label}-${idx}`}>
                      {showTick && (
                        <text
                          x={geometry.xScale(idx)}
                          y={innerH + 17}
                          textAnchor={isFirst ? "start" : isLast ? "end" : "middle"}
                          fontSize={9.5}
                          fill="#647084"
                          className="font-mono tabular-nums"
                        >
                          {pt.date_label}
                        </text>
                      )}
                      <rect
                        x={geometry.xScale(idx) - hitW / 2}
                        y={0}
                        width={hitW}
                        height={innerH}
                        fill="transparent"
                        className="cursor-crosshair"
                        onMouseEnter={() => setHoverIdx(idx)}
                      />
                    </g>
                  );
                });
              })()}
            </Group>
          </svg>
        ) : (
          <div className="flex h-[200px] items-center justify-center font-mono text-xs text-[var(--text-muted)]">
            No settled equity history yet
          </div>
        )}
      </div>
    </div>
  );
}

/* ==========================================================================
   2. Closing Line Value (CLV) Distribution Histogram
   ========================================================================== */

export interface CLVDistributionChartProps {
  settledLedger: readonly SettledPickRecord[];
  equityCurve?: readonly EquityPoint[];
  avgClvPct?: number;
  className?: string;
}

interface ClvBucket {
  label: string;
  lo: number;
  hi: number;
  count: number;
  isPositive: boolean;
}

const CLV_EDGES = [-6, -4, -2, 0, 2, 4, 6, 8] as const;

export function CLVDistributionChart({
  settledLedger,
  equityCurve = [],
  avgClvPct,
  className,
}: CLVDistributionChartProps) {
  const { ref, width } = useContainerSize<HTMLDivElement>(480, 228);
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const clvValues = useMemo(() => {
    if (settledLedger.length > 0) {
      return settledLedger
        .map((r) => r.clv_pct)
        .filter((v) => Number.isFinite(v));
    }
    return equityCurve
      .map((e) => e.clv_pct)
      .filter((v) => Number.isFinite(v));
  }, [equityCurve, settledLedger]);

  const { buckets, meanClv, positiveBeatRate } = useMemo(() => {
    const built: ClvBucket[] = [];
    for (let i = 0; i < CLV_EDGES.length - 1; i += 1) {
      const lo = CLV_EDGES[i] ?? 0;
      const hi = CLV_EDGES[i + 1] ?? 0;
      built.push({
        label: `${lo >= 0 ? "+" : ""}${lo}%`,
        lo,
        hi,
        count: 0,
        isPositive: lo >= 0,
      });
    }

    for (const val of clvValues) {
      const clamped = clamp(val, -5.99, 7.99);
      const idx = Math.floor((clamped - -6) / 2);
      const target = built[clamp(idx, 0, built.length - 1)];
      if (target) target.count += 1;
    }

    const computedMean =
      clvValues.length > 0
        ? clvValues.reduce((acc, v) => acc + v, 0) / clvValues.length
        : 0;
    const posCount = clvValues.filter((v) => v > 0).length;

    return {
      buckets: built,
      meanClv: avgClvPct ?? computedMean,
      positiveBeatRate:
        clvValues.length > 0 ? (posCount / clvValues.length) * 100 : 0,
    };
  }, [avgClvPct, clvValues]);

  const height = 220;
  const margin = { top: 18, right: 16, bottom: 28, left: 36 };
  const innerW = Math.max(140, width - margin.left - margin.right);
  const innerH = height - margin.top - margin.bottom;

  const xBand = scaleBand<string>()
    .domain(buckets.map((b) => b.label))
    .range([0, innerW])
    .padding(0.2);

  const maxCount = Math.max(1, ...buckets.map((b) => b.count));
  const yScale = scaleLinear().domain([0, maxCount * 1.15]).range([innerH, 0]);
  const hovered = hoveredIdx !== null ? buckets[hoveredIdx] ?? null : null;

  return (
    <div
      data-testid="clv-distribution-chart"
      className={cn(
        "telemetry-surface obsidian-grain flex flex-col gap-3 rounded-2xl p-4 sm:p-5",
        className
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="flex items-center gap-1.5">
            <BarChart3
              className="h-3.5 w-3.5 text-[var(--accent-primary)]"
              aria-hidden="true"
            />
            <h3 className="font-display text-sm font-semibold text-[var(--text-primary)]">
              Closing Line Value (CLV) Distribution
            </h3>
          </div>
          <p className="mt-0.5 font-mono text-[11px] tabular-nums text-[var(--text-secondary)]">
            {hovered
              ? `Bin [${hovered.lo}%, ${hovered.hi}%): ${hovered.count} picks`
              : `Avg CLV ${formatPct(meanClv, 2, true)} · Beat Close ${positiveBeatRate.toFixed(0)}%`}
          </p>
        </div>

        <Badge variant={meanClv >= 0 ? "positive" : "negative"} size="xs">
          {formatPct(meanClv, 2, true)} AVG CLV
        </Badge>
      </div>

      <div
        ref={ref}
        className="w-full overflow-hidden"
        onMouseLeave={() => setHoveredIdx(null)}
      >
        <svg
          width="100%"
          height={height}
          viewBox={`0 0 ${width} ${height}`}
          role="img"
          aria-label="Closing line value distribution histogram"
          className="block w-full max-w-full overflow-visible"
        >
          <Group left={margin.left} top={margin.top}>
            {yScale.ticks(4).map((t) => (
              <g key={t}>
                <line
                  x1={0}
                  x2={innerW}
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
                  {t}
                </text>
              </g>
            ))}

            {buckets.map((bucket, idx) => {
              const x = xBand(bucket.label) ?? 0;
              const bw = xBand.bandwidth();
              const topY = yScale(bucket.count);
              const bh = Math.max(0, innerH - topY);
              const isHov = hoveredIdx === idx;

              return (
                <g
                  key={bucket.label}
                  className="cursor-pointer"
                  onMouseEnter={() => setHoveredIdx(idx)}
                >
                  <rect
                    x={x}
                    y={topY}
                    width={bw}
                    height={bh}
                    rx={4}
                    fill={bucket.isPositive ? "#10B981" : "#F43F5E"}
                    opacity={isHov ? 1 : 0.78}
                    className="transition-all duration-300"
                  />
                  {bucket.count > 0 && (
                    <text
                      x={x + bw / 2}
                      y={topY - 5}
                      textAnchor="middle"
                      fontSize={9.5}
                      fill="#CBD5E1"
                      className="font-mono tabular-nums"
                    >
                      {bucket.count}
                    </text>
                  )}
                  <text
                    x={x + bw / 2}
                    y={innerH + 16}
                    textAnchor="middle"
                    fontSize={9.5}
                    fill="#9AA4B2"
                    className="font-mono tabular-nums"
                  >
                    {bucket.label}
                  </text>
                </g>
              );
            })}
          </Group>
        </svg>
      </div>
    </div>
  );
}

/* ==========================================================================
   3. Brier Reliability Calibration Plot (with 45-Degree Perfect Diagonal)
   ========================================================================== */

export interface BrierCalibrationChartProps {
  calibrationBins: readonly CalibrationBin[];
  brierScore?: number;
  className?: string;
}

export function BrierCalibrationChart({
  calibrationBins,
  brierScore,
  className,
}: BrierCalibrationChartProps) {
  const { ref, width } = useContainerSize<HTMLDivElement>(460, 240);
  const [hoveredBin, setHoveredBin] = useState<CalibrationBin | null>(null);

  const height = 236;
  const margin = { top: 16, right: 20, bottom: 34, left: 46 };
  const innerW = Math.max(140, width - margin.left - margin.right);
  const innerH = height - margin.top - margin.bottom;

  const xScale = scaleLinear().domain([0, 1]).range([0, innerW]);
  const yScale = scaleLinear().domain([0, 1]).range([innerH, 0]);

  const sortedBins = useMemo(
    () =>
      calibrationBins
        .slice()
        .sort((a, b) => a.predicted_mean_prob - b.predicted_mean_prob),
    [calibrationBins]
  );

  const maxCount = Math.max(1, ...sortedBins.map((b) => b.count));
  const reliabilityPath = useMemo(() => {
    const gen = d3Line<CalibrationBin>()
      .x((d) => xScale(clamp(d.predicted_mean_prob, 0, 1)))
      .y((d) => yScale(clamp(d.empirical_win_rate, 0, 1)));
    return gen(sortedBins) ?? "";
  }, [sortedBins, xScale, yScale]);

  return (
    <div
      data-testid="brier-calibration-chart"
      className={cn(
        "telemetry-surface obsidian-grain flex flex-col gap-3 rounded-2xl p-4 sm:p-5",
        className
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="flex items-center gap-1.5">
            <Target
              className="h-3.5 w-3.5 text-sky-400"
              aria-hidden="true"
            />
            <h3 className="font-display text-sm font-semibold text-[var(--text-primary)]">
              Brier Reliability Calibration
            </h3>
          </div>
          <p className="mt-0.5 font-mono text-[11px] tabular-nums text-[var(--text-secondary)]">
            {hoveredBin
              ? `${hoveredBin.bucket_label}: Pred ${(hoveredBin.predicted_mean_prob * 100).toFixed(1)}% vs Actual ${(hoveredBin.empirical_win_rate * 100).toFixed(1)}% (n=${hoveredBin.count})`
              : "Predicted probability vs. empirical hit rate (45° perfect diagonal)"}
          </p>
        </div>

        {typeof brierScore === "number" && Number.isFinite(brierScore) && (
          <Badge
            variant={brierScore <= 0.22 ? "positive" : "warning"}
            size="xs"
          >
            BRIER {brierScore.toFixed(3)}
          </Badge>
        )}
      </div>

      <div
        ref={ref}
        className="w-full overflow-hidden"
        onMouseLeave={() => setHoveredBin(null)}
      >
        <svg
          width="100%"
          height={height}
          viewBox={`0 0 ${width} ${height}`}
          role="img"
          aria-label="Brier reliability calibration scatter plot with 45 degree perfect calibration diagonal"
          className="block w-full max-w-full overflow-visible"
        >
          <Group left={margin.left} top={margin.top}>
            {[0, 0.25, 0.5, 0.75, 1].map((t) => (
              <g key={t}>
                <line
                  x1={0}
                  x2={innerW}
                  y1={yScale(t)}
                  y2={yScale(t)}
                  stroke="rgba(255,255,255,0.06)"
                />
                <line
                  x1={xScale(t)}
                  x2={xScale(t)}
                  y1={0}
                  y2={innerH}
                  stroke="rgba(255,255,255,0.04)"
                />
                <text
                  x={-8}
                  y={yScale(t)}
                  textAnchor="end"
                  dominantBaseline="central"
                  fontSize={9.5}
                  fill="#647084"
                  className="font-mono tabular-nums"
                >
                  {Math.round(t * 100)}%
                </text>
                <text
                  x={xScale(t)}
                  y={innerH + 15}
                  textAnchor="middle"
                  fontSize={9.5}
                  fill="#647084"
                  className="font-mono tabular-nums"
                >
                  {Math.round(t * 100)}%
                </text>
              </g>
            ))}

            {/* 45-Degree Perfect Calibration Diagonal */}
            <line
              x1={xScale(0)}
              y1={yScale(0)}
              x2={xScale(1)}
              y2={yScale(1)}
              stroke="rgba(243,245,248,0.42)"
              strokeWidth={1.4}
              strokeDasharray="5 4"
            />
            <g className="pointer-events-none">
              <rect
                x={Math.max(4, innerW - 76)}
                y={18}
                width={72}
                height={15}
                rx={3}
                fill="#090A0D"
                fillOpacity={0.9}
                stroke="rgba(243,245,248,0.18)"
                strokeWidth={0.75}
              />
              <text
                x={Math.max(4, innerW - 76) + 36}
                y={28.5}
                textAnchor="middle"
                fontSize={8.5}
                fontWeight={600}
                fill="#CBD5E1"
                className="font-mono"
              >
                PERFECT 45°
              </text>
            </g>

            {/* Reliability Polyline */}
            {reliabilityPath && (
              <path
                d={reliabilityPath}
                fill="none"
                stroke="#38BDF8"
                strokeWidth={2}
                opacity={0.85}
              />
            )}

            {/* Calibration Points + Error Whiskers */}
            {sortedBins.map((bin, binIdx) => {
              const cx = xScale(clamp(bin.predicted_mean_prob, 0, 1));
              const cy = yScale(clamp(bin.empirical_win_rate, 0, 1));
              const diagY = yScale(clamp(bin.predicted_mean_prob, 0, 1));
              const radius = 4 + (bin.count / maxCount) * 6;
              const isHov = hoveredBin?.bucket_label === bin.bucket_label;

              return (
                <g
                  key={`${bin.bucket_label}-${binIdx}`}
                  className="cursor-pointer"
                  onMouseEnter={() => setHoveredBin(bin)}
                >
                  <line
                    x1={cx}
                    x2={cx}
                    y1={cy}
                    y2={diagY}
                    stroke="rgba(56,189,248,0.4)"
                    strokeWidth={1.2}
                  />
                  <circle
                    cx={cx}
                    cy={cy}
                    r={isHov ? radius + 2 : radius}
                    fill="#38BDF8"
                    fillOpacity={isHov ? 1 : 0.78}
                    stroke="#06080D"
                    strokeWidth={1.5}
                  />
                </g>
              );
            })}

            <text
              x={innerW / 2}
              y={innerH + 30}
              textAnchor="middle"
              fontSize={9.5}
              fill="#9AA4B2"
              className="font-mono uppercase tracking-wider"
            >
              Predicted Probability
            </text>
            <text
              x={-innerH / 2}
              y={-34}
              transform="rotate(-90)"
              textAnchor="middle"
              fontSize={9.5}
              fill="#9AA4B2"
              className="font-mono uppercase tracking-wider"
            >
              Empirical Hit Rate
            </text>
          </Group>
        </svg>
      </div>
    </div>
  );
}

/* ==========================================================================
   4. Exact 2^M Atomic Distribution Histogram (<-4u .. +14u+ Zone-Colored)
   ========================================================================== */

export interface AtomicDistributionHistogramProps {
  distribution: AtomicPortfolioDistribution;
  className?: string;
}

export function AtomicDistributionHistogram({
  distribution,
  className,
}: AtomicDistributionHistogramProps) {
  const { ref, width } = useContainerSize<HTMLDivElement>(620, 240);
  const [hoveredBucket, setHoveredBucket] =
    useState<AtomicDistributionBucket | null>(null);

  const isCompactX = width < 520;
  const height = isCompactX ? 252 : 226;
  const margin = {
    top: 22,
    right: 14,
    bottom: isCompactX ? 58 : 34,
    left: isCompactX ? 38 : 42,
  };
  const innerW = Math.max(160, width - margin.left - margin.right);
  const innerH = height - margin.top - margin.bottom;

  const buckets = distribution.buckets;
  const xBand = scaleBand<string>()
    .domain(buckets.map((b) => b.label))
    .range([0, innerW])
    .padding(0.18);

  const maxProb = Math.max(10, ...buckets.map((b) => b.prob_pct));
  const yScale = scaleLinear().domain([0, maxProb * 1.18]).range([innerH, 0]);

  const modeBadgeLabel =
    distribution.evaluation_mode === "exact_bitmask"
      ? `EXACT 2^${distribution.unique_prop_count} BITMASK (${distribution.num_states.toLocaleString()} STATES)`
      : `COPULA MONTE CARLO (${distribution.num_states.toLocaleString()} DRAWS)`;

  return (
    <div
      data-testid="atomic-distribution-histogram"
      className={cn(
        "telemetry-surface obsidian-grain flex flex-col gap-3.5 rounded-2xl p-4 sm:p-5",
        className
      )}
    >
      {/* Header + Evaluation Mode */}
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="flex items-center gap-1.5">
            <Layers
              className="h-4 w-4 text-[var(--accent-primary)]"
              aria-hidden="true"
            />
            <h3 className="font-display text-sm font-semibold text-[var(--text-primary)] sm:text-base">
              Exact 2^M Atomic Slate Payoff Distribution
            </h3>
          </div>
          <p className="mt-0.5 font-mono text-[11px] tabular-nums text-[var(--text-secondary)]">
            {hoveredBucket
              ? `${hoveredBucket.label} (${ATOMIC_ZONE_COLORS[hoveredBucket.zone].label}): ${hoveredBucket.prob_pct.toFixed(2)}% probability`
              : `${distribution.unique_prop_count} unique props · ${distribution.shared_legs_count} shared legs · ${distribution.total_staked_units.toFixed(2)}u staked`}
          </p>
        </div>

        <Badge variant="accent" size="xs">
          {modeBadgeLabel}
        </Badge>
      </div>

      {/* KPI Telemetry Strip */}
      <div className="grid grid-cols-2 gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-inset)] p-2.5 sm:grid-cols-5">
        <div>
          <div className="font-mono text-[9px] uppercase text-[var(--text-muted)]">
            E[NET UNITS]
          </div>
          <MetricTicker
            value={distribution.expected_net_units}
            decimals={2}
            suffix="u"
            signed
            colorBySign
            className="text-sm font-bold"
          />
        </div>
        <div>
          <div className="font-mono text-[9px] uppercase text-[var(--text-muted)]">
            P(PROFIT)
          </div>
          <MetricTicker
            value={distribution.prob_profit_pct}
            decimals={1}
            suffix="%"
            className="text-sm font-bold text-emerald-400"
          />
        </div>
        <div>
          <div className="font-mono text-[9px] uppercase text-[var(--text-muted)]">
            P(STRONG +4U)
          </div>
          <MetricTicker
            value={distribution.prob_strong_pct}
            decimals={1}
            suffix="%"
            className="text-sm font-bold text-[#EAB308]"
          />
        </div>
        <div>
          <div className="font-mono text-[9px] uppercase text-[var(--text-muted)]">
            MEDIAN NET
          </div>
          <MetricTicker
            value={distribution.median_net_units}
            decimals={2}
            suffix="u"
            signed
            className="text-sm font-semibold text-[var(--text-primary)]"
          />
        </div>
        <div className="col-span-2 sm:col-span-1">
          <div className="font-mono text-[9px] uppercase text-[var(--text-muted)]">
            MAX UPSIDE
          </div>
          <MetricTicker
            value={distribution.max_net_units}
            decimals={1}
            suffix="u"
            signed
            className="text-sm font-semibold text-[#EAB308]"
          />
        </div>
      </div>

      {/* Histogram Canvas */}
      <div
        ref={ref}
        className="w-full overflow-hidden"
        onMouseLeave={() => setHoveredBucket(null)}
      >
        {buckets.length === 0 ? (
          <div className="flex h-[180px] items-center justify-center font-mono text-xs text-[var(--text-muted)]">
            No atomic payoff buckets computed for this slate
          </div>
        ) : (
        <svg
          width="100%"
          height={height}
          viewBox={`0 0 ${width} ${height}`}
          role="img"
          aria-label="Exact 2 to the M atomic slate payoff distribution histogram"
          className="block w-full max-w-full overflow-visible"
        >
          <Group left={margin.left} top={margin.top}>
            {yScale.ticks(4).map((t) => (
              <g key={t}>
                <line
                  x1={0}
                  x2={innerW}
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
                  {t.toFixed(0)}%
                </text>
              </g>
            ))}

            {buckets.map((bucket, idx) => {
              const x = xBand(bucket.label) ?? 0;
              const bw = Math.max(8, xBand.bandwidth());
              const yTop = yScale(bucket.prob_pct);
              const bh = Math.max(0, innerH - yTop);
              const zoneStyle = ATOMIC_ZONE_COLORS[bucket.zone];
              const isHov = hoveredBucket?.label === bucket.label;

              return (
                <g
                  key={`${bucket.label}-${idx}`}
                  data-testid={`atomic-bucket-${idx}`}
                  className="cursor-pointer"
                  onMouseEnter={() => setHoveredBucket(bucket)}
                >
                  <rect
                    x={x}
                    y={yTop}
                    width={bw}
                    height={bh}
                    rx={4}
                    fill={zoneStyle.fill}
                    stroke={isHov ? "#F3F5F8" : zoneStyle.stroke}
                    strokeWidth={isHov ? 1.5 : 0.75}
                    opacity={isHov ? 1 : 0.86}
                    className="transition-all duration-300"
                  />
                  {bucket.prob_pct >= 0.5 && (
                    <text
                      x={x + bw / 2}
                      y={yTop - 6}
                      textAnchor="middle"
                      fontSize={isCompactX ? 8.5 : 9.5}
                      fontWeight={600}
                      fill={isHov ? "#F3F5F8" : "#CBD5E1"}
                      className="font-mono tabular-nums"
                    >
                      {bucket.prob_pct.toFixed(1)}%
                    </text>
                  )}
                  {isCompactX ? (
                    <text
                      transform={`translate(${x + bw / 2 + 2}, ${innerH + 10}) rotate(-38)`}
                      textAnchor="end"
                      fontSize={9}
                      fill="#9AA4B2"
                      className="font-mono tabular-nums"
                    >
                      {bucket.label}
                    </text>
                  ) : (
                    <text
                      x={x + bw / 2}
                      y={innerH + 17}
                      textAnchor="middle"
                      fontSize={9.5}
                      fill="#9AA4B2"
                      className="font-mono tabular-nums"
                    >
                      {bucket.label}
                    </text>
                  )}
                </g>
              );
            })}
          </Group>
        </svg>
        )}
      </div>

      {/* Zone Legend */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-hairline)] pt-2.5 font-mono text-[10px]">
        <div className="flex flex-wrap items-center gap-3">
          {(["miss", "even", "hit", "jackpot"] as const).map((zoneKey) => (
            <span
              key={zoneKey}
              className="inline-flex items-center gap-1.5 text-[var(--text-secondary)]"
            >
              <span
                className="h-2.5 w-2.5 rounded-sm"
                style={{ backgroundColor: ATOMIC_ZONE_COLORS[zoneKey].fill }}
              />
              {ATOMIC_ZONE_COLORS[zoneKey].label}
            </span>
          ))}
        </div>
        <span className="text-[var(--text-muted)]">
          Joint Cross-Ticket Convolution
        </span>
      </div>
    </div>
  );
}

/* ==========================================================================
   5. Unified PortfolioPerformanceCharts Suite
   ========================================================================== */

export interface PortfolioPerformanceChartsProps {
  equityCurve?: readonly EquityPoint[];
  calibrationBins?: readonly CalibrationBin[];
  settledLedger?: readonly SettledPickRecord[];
  atomicDistribution?: AtomicPortfolioDistribution | null;
  brierScore?: number;
  avgClvPct?: number;
  className?: string;
}

export function PortfolioPerformanceCharts({
  equityCurve = [],
  calibrationBins = [],
  settledLedger = [],
  atomicDistribution = null,
  brierScore,
  avgClvPct,
  className,
}: PortfolioPerformanceChartsProps) {
  const hasAny =
    equityCurve.length > 0 ||
    calibrationBins.length > 0 ||
    settledLedger.length > 0 ||
    atomicDistribution !== null;

  if (!hasAny) {
    return (
      <div
        className={cn(
          "telemetry-surface flex min-h-[200px] flex-col items-center justify-center gap-2 rounded-2xl p-6 text-center",
          className
        )}
      >
        <Activity
          className="h-6 w-6 text-[var(--text-muted)]"
          aria-hidden="true"
        />
        <p className="font-display text-sm font-semibold text-[var(--text-primary)]">
          No portfolio performance telemetry loaded
        </p>
      </div>
    );
  }

  return (
    <div
      data-testid="portfolio-performance-charts"
      className={cn("flex flex-col gap-5", className)}
    >
      {atomicDistribution && (
        <AtomicDistributionHistogram distribution={atomicDistribution} />
      )}

      {equityCurve.length > 0 && (
        <EquityCurveChart equityCurve={equityCurve} />
      )}

      {(settledLedger.length > 0 ||
        equityCurve.length > 0 ||
        calibrationBins.length > 0) && (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
          <CLVDistributionChart
            settledLedger={settledLedger}
            equityCurve={equityCurve}
            avgClvPct={avgClvPct}
          />
          <BrierCalibrationChart
            calibrationBins={calibrationBins}
            brierScore={brierScore}
          />
        </div>
      )}
    </div>
  );
}
