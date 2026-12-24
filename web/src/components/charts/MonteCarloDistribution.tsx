"use client";

import React, { useId, useMemo, useState } from "react";
import { AnimatePresence, m, useReducedMotion } from "motion/react";
import { Group } from "@visx/group";
import { area as d3Area, curveCatmullRom, line as d3Line } from "d3-shape";
import { scaleLinear } from "d3-scale";
import { Activity, Cpu, ShieldAlert, Sparkles } from "lucide-react";
import type { DistributionBin, MonteCarloResult } from "@contracts/types";
import {
  Badge,
  MetricTicker,
  SPORT_META,
  cn,
  formatAmericanOdds,
  formatGuardrailCap,
  formatPct,
  formatStakeDollars,
  formatUnits,
} from "@/design-system";
import { clamp, useContainerSize } from "./chartUtils";

export interface MonteCarloDistributionProps {
  result: MonteCarloResult | null;
  loading?: boolean;
  engineLabel?: string;
  bankroll?: number;
  showLegBreakdown?: boolean;
  className?: string;
}

interface EvRadialGaugeProps {
  evPct: number;
  accentColor: string;
}

function EvRadialGauge({ evPct, accentColor }: EvRadialGaugeProps) {
  const prefersReducedMotion = useReducedMotion();
  // Map EV% across [-20%, +35%] onto a 240-degree sweep (-210deg to +30deg)
  const minEv = -20;
  const maxEv = 35;
  const clampedEv = clamp(evPct, minEv, maxEv);
  const ratio = (clampedEv - minEv) / (maxEv - minEv);
  const zeroRatio = (0 - minEv) / (maxEv - minEv);

  const cx = 92;
  const cy = 92;
  const r = 68;
  const startDeg = 150;
  const sweepDeg = 240;

  const polar = (deg: number) => {
    const rad = (deg * Math.PI) / 180;
    return { x: cx + r * Math.cos(rad), y: cy + r * Math.sin(rad) };
  };

  const describeArc = (fromDeg: number, toDeg: number) => {
    const p1 = polar(fromDeg);
    const p2 = polar(toDeg);
    const largeArc = Math.abs(toDeg - fromDeg) > 180 ? 1 : 0;
    return `M ${p1.x.toFixed(2)} ${p1.y.toFixed(2)} A ${r} ${r} 0 ${largeArc} 1 ${p2.x.toFixed(2)} ${p2.y.toFixed(2)}`;
  };

  const fullTrackPath = describeArc(startDeg, startDeg + sweepDeg);
  const totalArcLen = (sweepDeg / 360) * 2 * Math.PI * r;
  const activeArcLen = ratio * totalArcLen;
  const zeroAngle = startDeg + zeroRatio * sweepDeg;
  const zeroInner = {
    x: cx + (r - 9) * Math.cos((zeroAngle * Math.PI) / 180),
    y: cy + (r - 9) * Math.sin((zeroAngle * Math.PI) / 180),
  };
  const zeroOuter = {
    x: cx + (r + 9) * Math.cos((zeroAngle * Math.PI) / 180),
    y: cy + (r + 9) * Math.sin((zeroAngle * Math.PI) / 180),
  };

  const gaugeColor =
    evPct >= 5
      ? "#10B981"
      : evPct > 0
        ? accentColor
        : evPct > -3
          ? "#F59E0B"
          : "#F43F5E";

  return (
    <div className="relative flex flex-col items-center justify-center">
      <svg
        viewBox="0 0 184 160"
        width={184}
        height={160}
        role="img"
        aria-label={`Expected Value gauge showing ${evPct.toFixed(1)} percent`}
        className="overflow-visible"
      >
        {/* Background track */}
        <path
          d={fullTrackPath}
          fill="none"
          stroke="rgba(255,255,255,0.09)"
          strokeWidth={10}
          strokeLinecap="round"
        />

        {/* Animated active EV arc */}
        <m.path
          d={fullTrackPath}
          fill="none"
          stroke={gaugeColor}
          strokeWidth={10}
          strokeLinecap="round"
          strokeDasharray={totalArcLen}
          initial={
            prefersReducedMotion
              ? { strokeDashoffset: totalArcLen - activeArcLen }
              : { strokeDashoffset: totalArcLen }
          }
          animate={{ strokeDashoffset: totalArcLen - activeArcLen }}
          transition={{ type: "spring", stiffness: 120, damping: 22 }}
          style={{
            filter:
              evPct > 0
                ? `drop-shadow(0 0 10px ${gaugeColor}66)`
                : undefined,
          }}
        />

        {/* Zero break-even calibration tick */}
        <line
          x1={zeroInner.x}
          y1={zeroInner.y}
          x2={zeroOuter.x}
          y2={zeroOuter.y}
          stroke="rgba(243,245,248,0.6)"
          strokeWidth={1.75}
          strokeLinecap="round"
        />
        <text
          x={zeroOuter.x}
          y={zeroOuter.y - 6}
          textAnchor="middle"
          fontSize={9}
          fill="#9AA4B2"
          className="font-mono"
        >
          0%
        </text>

        {/* Min/Max labels */}
        <text
          x={32}
          y={146}
          textAnchor="middle"
          fontSize={9}
          fill="#647084"
          className="font-mono tabular-nums"
        >
          -20%
        </text>
        <text
          x={152}
          y={146}
          textAnchor="middle"
          fontSize={9}
          fill="#647084"
          className="font-mono tabular-nums"
        >
          +35%
        </text>
      </svg>

      {/* Centered EV Readout */}
      <div className="pointer-events-none absolute top-[62px] flex flex-col items-center">
        <span className="font-mono text-[9px] font-semibold uppercase tracking-widest text-[var(--text-muted)]">
          COPULA EV
        </span>
        <MetricTicker
          value={evPct}
          decimals={1}
          suffix="%"
          signed
          colorBySign
          data-testid="mc-ev-readout"
          className="mt-0.5 text-2xl font-bold tracking-tight"
        />
        <span className="mt-0.5 font-mono text-[10px] text-[var(--text-secondary)]">
          {evPct > 0 ? "+EV EDGE" : "NO EDGE"}
        </span>
      </div>
    </div>
  );
}

export function MonteCarloDistribution({
  result,
  loading = false,
  engineLabel,
  bankroll = 100,
  showLegBreakdown = true,
  className,
}: MonteCarloDistributionProps) {
  const gradId = useId().replace(/:/g, "");
  const prefersReducedMotion = useReducedMotion();
  const { ref, width } = useContainerSize<HTMLDivElement>(560, 250);
  const [hoveredBinIdx, setHoveredBinIdx] = useState<number | null>(null);

  const chartHeight = 236;
  const margin = { top: 18, right: 16, bottom: 32, left: 42 };
  const innerWidth = Math.max(160, width - margin.left - margin.right);
  const innerHeight = chartHeight - margin.top - margin.bottom;

  const accentColor = result
    ? SPORT_META[result.league_id].primary
    : "var(--accent-primary)";

  const plotData = useMemo(() => {
    const bins: readonly DistributionBin[] = result?.distribution_bins ?? [];
    if (bins.length === 0) return null;

    const maxDensity = Math.max(
      0.01,
      ...bins.flatMap((b) => [b.independent_density, b.correlated_density])
    );

    const xScale = scaleLinear()
      .domain([0, Math.max(bins.length - 1, 1)])
      .range([0, innerWidth]);

    const yScale = scaleLinear()
      .domain([0, maxDensity * 1.16])
      .range([innerHeight, 0]);

    const corrLine = d3Line<DistributionBin>()
      .x((_, i) => xScale(i))
      .y((d) => yScale(d.correlated_density))
      .curve(curveCatmullRom.alpha(0.5));

    const corrArea = d3Area<DistributionBin>()
      .x((_, i) => xScale(i))
      .y0(innerHeight)
      .y1((d) => yScale(d.correlated_density))
      .curve(curveCatmullRom.alpha(0.5));

    const indepLine = d3Line<DistributionBin>()
      .x((_, i) => xScale(i))
      .y((d) => yScale(d.independent_density))
      .curve(curveCatmullRom.alpha(0.5));

    const barWidth = Math.max(4, innerWidth / Math.max(bins.length, 1) - 4);
    const yTicks = yScale.ticks(4);

    return {
      bins,
      xScale,
      yScale,
      yTicks,
      barWidth,
      corrLinePath: corrLine(bins) ?? "",
      corrAreaPath: corrArea(bins) ?? "",
      indepLinePath: indepLine(bins) ?? "",
    };
  }, [innerHeight, innerWidth, result]);

  if (!result) {
    return (
      <div
        data-testid="monte-carlo-distribution"
        className={cn(
          "telemetry-surface obsidian-grain flex min-h-[280px] flex-col items-center justify-center rounded-2xl p-6 text-center",
          className
        )}
      >
        <Activity
          className="h-7 w-7 text-[var(--text-muted)]"
          aria-hidden="true"
        />
        <p className="mt-2 font-display text-sm font-semibold text-[var(--text-primary)]">
          {loading
            ? "Running 25,000-draw Gaussian Copula simulation..."
            : "Select legs to run Copula Monte Carlo simulation"}
        </p>
        <p className="mt-1 max-w-sm text-xs text-[var(--text-secondary)]">
          Toggle correlated player props from the matrix to compare Independent
          vs. Correlated joint probabilities and Kelly sizing.
        </p>
      </div>
    );
  }

  const hoveredBin =
    hoveredBinIdx !== null && plotData
      ? plotData.bins[hoveredBinIdx] ?? null
      : null;

  return (
    <div
      data-testid="monte-carlo-distribution"
      className={cn(
        "telemetry-surface obsidian-grain flex flex-col gap-5 rounded-2xl p-4 sm:p-5",
        className
      )}
    >
      {/* Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-hairline)] pb-3">
        <div>
          <div className="flex items-center gap-2">
            <Sparkles
              className="h-4 w-4 text-[var(--accent-primary)]"
              aria-hidden="true"
            />
            <h3 className="font-display text-sm font-semibold text-[var(--text-primary)] sm:text-base">
              Gaussian Copula vs. Independent Distribution
            </h3>
          </div>
          <p className="mt-0.5 font-mono text-[11px] tabular-nums text-[var(--text-muted)]">
            {result.num_simulations.toLocaleString()} draws ·{" "}
            {result.runtime_ms.toFixed(1)}ms ·{" "}
            {result.power_devig_used ? "Power De-Vig" : "Raw Implied"}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {engineLabel && (
            <Badge
              variant="accent"
              size="xs"
              icon={<Cpu className="h-3 w-3" />}
            >
              {engineLabel}
            </Badge>
          )}
          {loading && (
            <Badge variant="info" size="xs">
              SIMULATING…
            </Badge>
          )}
        </div>
      </div>

      {/* Main Split: Dual-Curve Chart + Radial EV Gauge */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Left: Dual-Curve Density / Histogram */}
        <div className="flex flex-col justify-between lg:col-span-8">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <div className="flex items-center gap-4 font-mono">
              <span className="inline-flex items-center gap-1.5 text-[var(--text-primary)]">
                <span
                  className="h-2.5 w-2.5 rounded-sm"
                  style={{ backgroundColor: accentColor }}
                />
                Correlated Copula
              </span>
              <span className="inline-flex items-center gap-1.5 text-[var(--text-secondary)]">
                <span className="h-0.5 w-4 border-t-2 border-dashed border-[#94A3B8]" />
                Independent
              </span>
            </div>

            {hoveredBin && (
              <div className="font-mono text-[10px] tabular-nums text-[var(--text-secondary)]">
                {hoveredBin.label}:{" "}
                <strong style={{ color: accentColor }}>
                  {(hoveredBin.correlated_density * 100).toFixed(1)}%
                </strong>{" "}
                vs {(hoveredBin.independent_density * 100).toFixed(1)}%
              </div>
            )}
          </div>

          <div
            ref={ref}
            className="relative w-full overflow-hidden"
            onMouseLeave={() => setHoveredBinIdx(null)}
          >
            {plotData ? (
              <svg
                width="100%"
                height={chartHeight}
                viewBox={`0 0 ${width} ${chartHeight}`}
                preserveAspectRatio="xMidYMid meet"
                role="img"
                aria-label="Monte Carlo joint leg hits density comparing Independent versus Correlated Copula distributions"
                className="block w-full max-w-full overflow-hidden"
              >
                <defs>
                  <linearGradient
                    id={`mc-fill-${gradId}`}
                    x1="0"
                    y1="0"
                    x2="0"
                    y2="1"
                  >
                    <stop
                      offset="0%"
                      stopColor={accentColor}
                      stopOpacity="0.40"
                    />
                    <stop
                      offset="100%"
                      stopColor={accentColor}
                      stopOpacity="0.02"
                    />
                  </linearGradient>
                </defs>

                <Group left={margin.left} top={margin.top}>
                  {/* Horizontal Gridlines & Y-Axis Ticks */}
                  {plotData.yTicks.map((tickVal) => {
                    const y = plotData.yScale(tickVal);
                    return (
                      <g key={tickVal}>
                        <line
                          x1={0}
                          x2={innerWidth}
                          y1={y}
                          y2={y}
                          stroke="rgba(255,255,255,0.06)"
                          strokeWidth={1}
                        />
                        <text
                          x={-8}
                          y={y}
                          textAnchor="end"
                          dominantBaseline="central"
                          fontSize={10}
                          fill="#647084"
                          className="font-mono tabular-nums"
                        >
                          {(tickVal * 100).toFixed(0)}%
                        </text>
                      </g>
                    );
                  })}

                  {/* Subtle Correlated Histogram Bars */}
                  {plotData.bins.map((bin, idx) => {
                    const xCenter = plotData.xScale(idx);
                    const yTop = plotData.yScale(bin.correlated_density);
                    const barH = Math.max(0, innerHeight - yTop);
                    const isHovered = hoveredBinIdx === idx;
                    return (
                      <rect
                        key={`${bin.label}-${idx}`}
                        x={xCenter - plotData.barWidth / 2}
                        y={yTop}
                        width={plotData.barWidth}
                        height={barH}
                        rx={3}
                        fill={accentColor}
                        opacity={isHovered ? 0.34 : 0.14}
                        className="transition-all duration-200"
                      />
                    );
                  })}

                  {/* Correlated Copula Filled Area */}
                  <m.path
                    d={plotData.corrAreaPath}
                    fill={`url(#mc-fill-${gradId})`}
                    initial={false}
                    animate={{ d: plotData.corrAreaPath }}
                    transition={
                      prefersReducedMotion
                        ? { duration: 0 }
                        : { duration: 0.42, ease: [0.22, 1, 0.36, 1] }
                    }
                  />

                  {/* Independent Assumption Dashed Curve */}
                  <m.path
                    d={plotData.indepLinePath}
                    fill="none"
                    stroke="#94A3B8"
                    strokeWidth={1.8}
                    strokeDasharray="5 4"
                    initial={false}
                    animate={{ d: plotData.indepLinePath }}
                    transition={
                      prefersReducedMotion
                        ? { duration: 0 }
                        : { duration: 0.42, ease: [0.22, 1, 0.36, 1] }
                    }
                  />

                  {/* Correlated Copula Glowing Curve */}
                  <m.path
                    d={plotData.corrLinePath}
                    fill="none"
                    stroke={accentColor}
                    strokeWidth={2.4}
                    strokeLinecap="round"
                    style={{
                      filter: `drop-shadow(0 0 8px ${accentColor}77)`,
                    }}
                    initial={false}
                    animate={{ d: plotData.corrLinePath }}
                    transition={
                      prefersReducedMotion
                        ? { duration: 0 }
                        : { duration: 0.42, ease: [0.22, 1, 0.36, 1] }
                    }
                  />

                  {/* Active Hover Crosshair & Dual Nodes */}
                  {hoveredBinIdx !== null && hoveredBin && (
                    <g aria-hidden="true">
                      <line
                        x1={plotData.xScale(hoveredBinIdx)}
                        x2={plotData.xScale(hoveredBinIdx)}
                        y1={0}
                        y2={innerHeight}
                        stroke="rgba(255,255,255,0.22)"
                        strokeDasharray="2 2"
                      />
                      <circle
                        cx={plotData.xScale(hoveredBinIdx)}
                        cy={plotData.yScale(hoveredBin.independent_density)}
                        r={3.5}
                        fill="#94A3B8"
                        stroke="#06080D"
                        strokeWidth={1.2}
                      />
                      <circle
                        cx={plotData.xScale(hoveredBinIdx)}
                        cy={plotData.yScale(hoveredBin.correlated_density)}
                        r={4.5}
                        fill={accentColor}
                        stroke="#06080D"
                        strokeWidth={1.5}
                      />
                    </g>
                  )}

                  {/* X-Axis Labels & Hover Hit Columns (Evenly-spaced index set prevents endpoint overlap!) */}
                  {(() => {
                    const nBins = plotData.bins.length;
                    const desiredCount = width < 460 ? 4 : 5;
                    const visibleIndices = new Set<number>();
                    if (nBins <= desiredCount) {
                      for (let i = 0; i < nBins; i += 1) visibleIndices.add(i);
                    } else {
                      for (let k = 0; k < desiredCount; k += 1) {
                        visibleIndices.add(
                          Math.round((k * (nBins - 1)) / (desiredCount - 1))
                        );
                      }
                    }

                    return plotData.bins.map((bin, idx) => {
                      const x = plotData.xScale(idx);
                      const showLabel = visibleIndices.has(idx);
                      const hitWidth = innerWidth / Math.max(nBins, 1);
                      const isFirst = idx === 0;
                      const isLast = idx === nBins - 1;

                      return (
                        <g key={`x-${bin.label}-${idx}`}>
                          {showLabel && (
                            <text
                              x={x}
                              y={innerHeight + 18}
                              textAnchor={isFirst ? "start" : isLast ? "end" : "middle"}
                              fontSize={width < 420 ? 9 : 10}
                              fill="#9AA4B2"
                              className="font-mono tabular-nums"
                            >
                              {bin.label}
                            </text>
                          )}
                          <rect
                            x={x - hitWidth / 2}
                            y={0}
                            width={hitWidth}
                            height={innerHeight}
                            fill="transparent"
                            className="cursor-crosshair"
                            onMouseEnter={() => setHoveredBinIdx(idx)}
                          />
                        </g>
                      );
                    });
                  })()}
                </Group>
              </svg>
            ) : (
              <div className="flex h-[220px] items-center justify-center font-mono text-xs text-[var(--text-muted)]">
                No distribution bins returned
              </div>
            )}

            {/* Floating Bin Delta Tooltip */}
            <AnimatePresence>
              {hoveredBin && hoveredBinIdx !== null && plotData && (
                <m.div
                  initial={{ opacity: 0, y: 4 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.12 }}
                  style={{
                    left: clamp(
                      margin.left + plotData.xScale(hoveredBinIdx) - 82,
                      8,
                      Math.max(8, width - 180)
                    ),
                    top: 6,
                  }}
                  className="pointer-events-none absolute z-20 w-44 rounded-lg border border-[var(--border-strong)] bg-[#0B0F17]/95 px-2.5 py-2 font-mono text-[10px] tabular-nums shadow-xl backdrop-blur"
                >
                  <div className="font-semibold text-[var(--text-primary)]">
                    {hoveredBin.label}
                  </div>
                  <div className="mt-1 flex justify-between">
                    <span className="text-[var(--text-muted)]">Correlated</span>
                    <span style={{ color: accentColor }}>
                      {(hoveredBin.correlated_density * 100).toFixed(2)}%
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-[var(--text-muted)]">Independent</span>
                    <span className="text-[var(--text-secondary)]">
                      {(hoveredBin.independent_density * 100).toFixed(2)}%
                    </span>
                  </div>
                  <div className="mt-1 flex justify-between border-t border-[var(--border-hairline)] pt-1">
                    <span className="text-[var(--text-muted)]">Lift Δ</span>
                    <span
                      className={
                        hoveredBin.correlated_density >=
                        hoveredBin.independent_density
                          ? "text-emerald-400"
                          : "text-rose-400"
                      }
                    >
                      {formatPct(
                        (hoveredBin.correlated_density -
                          hoveredBin.independent_density) *
                          100,
                        2,
                        true
                      )}
                    </span>
                  </div>
                </m.div>
              )}
            </AnimatePresence>
          </div>
        </div>

        {/* Right: Radial EV Gauge + Probability / Lift Summary */}
        <div className="flex flex-col items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-inset)] p-4 lg:col-span-4">
          <EvRadialGauge evPct={result.ev_pct} accentColor={accentColor} />

          <div className="grid w-full grid-cols-2 gap-2 border-t border-[var(--border-hairline)] pt-3 text-left">
            <div>
              <div className="font-mono text-[9px] uppercase tracking-wider text-[var(--text-muted)]">
                CORRELATED HIT
              </div>
              <MetricTicker
                value={result.correlated_joint_prob * 100}
                decimals={1}
                suffix="%"
                className="text-sm font-bold text-[var(--text-primary)]"
              />
            </div>
            <div>
              <div className="font-mono text-[9px] uppercase tracking-wider text-[var(--text-muted)]">
                INDEPENDENT
              </div>
              <MetricTicker
                value={result.independent_joint_prob * 100}
                decimals={1}
                suffix="%"
                className="text-sm font-semibold text-[var(--text-secondary)]"
              />
            </div>
            <div>
              <div className="font-mono text-[9px] uppercase tracking-wider text-[var(--text-muted)]">
                CORR LIFT
              </div>
              <MetricTicker
                value={result.correlation_lift_pct}
                decimals={1}
                suffix="%"
                signed
                colorBySign
                data-testid="mc-corr-lift"
                className="text-sm font-bold"
              />
            </div>
            <div>
              <div className="font-mono text-[9px] uppercase tracking-wider text-[var(--text-muted)]">
                FAIR / BOOK
              </div>
              <div className="font-mono text-xs font-semibold tabular-nums text-[var(--text-primary)]">
                {formatAmericanOdds(result.fair_american_odds)}{" "}
                <span className="text-[var(--text-muted)]">
                  / {formatAmericanOdds(result.parlay_american_odds)}
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Kelly Sizing & Guardrail Caps Strip */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-inset)] px-3.5 py-2.5">
        <div className="flex flex-wrap items-center gap-4 font-mono text-xs tabular-nums">
          <div>
            <span className="mr-1.5 text-[10px] uppercase text-[var(--text-muted)]">
              KELLY STAKE
            </span>
            <strong className="text-[var(--accent-primary)]">
              {formatPct(result.recommended_stake_pct, 2)}
            </strong>
          </div>
          <div>
            <span className="mr-1.5 text-[10px] uppercase text-[var(--text-muted)]">
              SIZE
            </span>
            <strong
              data-testid="mc-stake-dollars"
              className="text-[var(--text-primary)]"
            >
              {formatStakeDollars(result.recommended_stake_dollars, bankroll)} (
              {formatUnits(result.recommended_units, 2, false)})
            </strong>
          </div>
          <div>
            <span className="mr-1.5 text-[10px] uppercase text-[var(--text-muted)]">
              NO-VIG IMPLIED
            </span>
            <span className="text-[var(--text-secondary)]">
              {formatPct(result.novig_implied_prob * 100, 1)}
            </span>
          </div>
        </div>

        {result.guardrail_caps_applied.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            {result.guardrail_caps_applied.map((cap) => (
              <Badge
                key={cap}
                variant="warning"
                size="xs"
                icon={<ShieldAlert className="h-3 w-3" />}
              >
                {formatGuardrailCap(cap)}
              </Badge>
            ))}
          </div>
        )}
      </div>

      {/* Per-Leg Simulated Quantile Breakdown */}
      {showLegBreakdown && result.leg_breakdown.length > 0 && (
        <div className="space-y-1.5">
          <div className="font-mono text-[10px] font-semibold uppercase tracking-widest text-[var(--text-muted)]">
            Marginal Leg Calibration (P10 · Mean · P90 vs Line)
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {result.leg_breakdown.map((leg, legIdx) => (
              <div
                key={`${leg.entity_id}-${leg.stat_label}-${leg.side}-${legIdx}`}
                className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-inset)] px-3 py-2 font-mono text-[11px] tabular-nums"
              >
                <div className="min-w-0">
                  <div className="truncate font-sans text-xs font-semibold text-[var(--text-primary)]">
                    {leg.entity_name}
                  </div>
                  <div className="truncate text-[10px] text-[var(--text-muted)]">
                    {leg.side.toUpperCase()} {leg.line} {leg.stat_label} (
                    {formatAmericanOdds(leg.american_odds)})
                  </div>
                </div>
                <div className="shrink-0 text-right">
                  <div className="text-xs font-bold text-[var(--text-primary)]">
                    {(leg.marginal_hit_prob * 100).toFixed(1)}%
                    <span className="ml-1 text-[10px] font-normal text-[var(--text-muted)]">
                      (raw {(leg.marginal_hit_prob_raw * 100).toFixed(0)}%)
                    </span>
                  </div>
                  <div className="text-[10px] text-[var(--text-secondary)]">
                    {leg.simulated_p10.toFixed(1)} ·{" "}
                    <span style={{ color: accentColor }}>
                      {leg.simulated_mean.toFixed(1)}
                    </span>{" "}
                    · {leg.simulated_p90.toFixed(1)}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
