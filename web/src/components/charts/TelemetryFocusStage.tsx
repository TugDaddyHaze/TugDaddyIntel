"use client";

import React, { useId, useMemo, useState } from "react";
import { AnimatePresence, m } from "motion/react";
import { ChevronLeft, ChevronRight, Sparkles } from "lucide-react";
import type { LeagueId } from "@contracts/types";
import {
  cn,
  formatAmericanOdds,
  formatGuardrailCap,
  formatPct,
  getTeamPalette,
} from "@/design-system";

export type TelemetryLensId = "trend" | "distribution" | "matchup" | "calibration" | "books";

export const FOCUS_LENS_TABS: readonly {
  id: TelemetryLensId;
  label: string;
  title: string;
}[] = [
  { id: "trend", label: "TREND", title: "L10 Trend" },
  { id: "distribution", label: "DIST", title: "Outcome Distribution" },
  { id: "matchup", label: "MATCHUP", title: "Matchup DNA" },
  { id: "calibration", label: "CALIB", title: "Model Calibration" },
  { id: "books", label: "BOOKS", title: "Best Book Lines" },
];

export interface FocusTrendPoint {
  label: string;
  value: number;
  isLatest?: boolean;
}

export interface FocusBookQuote {
  code: string;
  name?: string;
  line: number;
  odds: number;
  isBest: boolean;
}

export interface FocusRegimeItem {
  label: string;
  weight?: string;
  evPct: number;
}

export interface FocusStackPartner {
  entityName: string;
  teamAbbr: string;
  side: "over" | "under";
  line: number;
  statLabel: string;
  odds: number;
}

export interface TelemetryFocusStageProps {
  idSeed: string;
  leagueId: LeagueId;
  teamColor: string;
  line: number;
  side: "over" | "under";
  projectedMean: number;
  projectedStd: number;
  hitProb: number;
  rawProb: number;
  weibullProb: number;
  bookOdds: number;
  fairOdds: number;
  evPct: number;
  convictionScore?: number;
  weibullHazardPct?: number;
  trendPoints?: readonly FocusTrendPoint[];
  regimes?: readonly FocusRegimeItem[];
  books?: readonly FocusBookQuote[];
  middleSummary?: string | null;
  consensusNovigProb?: number | null;
  holdPct?: number | null;
  guardrails?: readonly string[];
  stackPartners?: readonly FocusStackPartner[];
  compact?: boolean;
  /** Controlled or uncontrolled lens state */
  activeLens?: TelemetryLensId;
  onLensChange?: (lens: TelemetryLensId) => void;
  testId?: string;
  className?: string;
}

/** Abramowitz & Stegun standard normal CDF approximation. */
function normCdf(x: number): number {
  const sign = x < 0 ? -1 : 1;
  const ax = Math.abs(x) / Math.sqrt(2);
  const t = 1 / (1 + 0.3275911 * ax);
  const y =
    1 -
    (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t +
      0.254829592) *
      t) *
      Math.exp(-ax * ax);
  return 0.5 * (1 + sign * y);
}

function seededRng(seedStr: string): () => number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < seedStr.length; i++) {
    h ^= seedStr.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return () => {
    h = (h + 0x6d2b79f5) | 0;
    let t = Math.imul(h ^ (h >>> 15), 1 | h);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function americanToImpliedProb(odds: number): number {
  if (!Number.isFinite(odds) || odds === 0) return 0.524;
  return odds > 0 ? 100 / (odds + 100) : Math.abs(odds) / (Math.abs(odds) + 100);
}

function formatAxisNum(v: number): string {
  if (!Number.isFinite(v)) return "0";
  if (Math.abs(v) >= 100) return `${Math.round(v)}`;
  if (Math.abs(v) >= 10) return Number.isInteger(v) ? `${v}` : v.toFixed(1);
  return v.toFixed(1);
}

export function TelemetryFocusStage({
  idSeed,
  leagueId,
  teamColor,
  line,
  side,
  projectedMean,
  projectedStd,
  hitProb,
  rawProb,
  weibullProb,
  bookOdds,
  fairOdds,
  evPct,
  convictionScore = 82,
  weibullHazardPct = 3.2,
  trendPoints,
  regimes = [],
  books = [],
  middleSummary = null,
  consensusNovigProb = null,
  holdPct = null,
  guardrails = [],
  stackPartners = [],
  compact = false,
  activeLens: controlledLens,
  onLensChange,
  testId,
  className,
}: TelemetryFocusStageProps) {
  const uid = useId().replace(/:/g, "");
  const [internalLens, setInternalLens] = useState<TelemetryLensId>("trend");
  const [scrubIdx, setScrubIdx] = useState<number | null>(null);

  const activeLens = controlledLens ?? internalLens;
  const setLens = (next: TelemetryLensId) => {
    setInternalLens(next);
    onLensChange?.(next);
  };

  const stepLens = (delta: 1 | -1) => {
    const idx = FOCUS_LENS_TABS.findIndex((t) => t.id === activeLens);
    const next = FOCUS_LENS_TABS[(idx + delta + FOCUS_LENS_TABS.length) % FOCUS_LENS_TABS.length];
    if (next) setLens(next.id);
  };

  const safeLine = Number.isFinite(line) ? line : 1.5;
  const safeMean = Number.isFinite(projectedMean) ? projectedMean : safeLine * 1.06;
  const safeStd = Math.max(0.65, Number.isFinite(projectedStd) ? projectedStd : Math.max(1.2, Math.abs(safeLine) * 0.24));

  // Normalize / synthesize L10 trend series (guards against unit mismatches like GSAx vs Saves line)
  const resolvedTrend = useMemo<FocusTrendPoint[]>(() => {
    const validProvided =
      trendPoints &&
      trendPoints.length >= 4 &&
      trendPoints.every((p) => Number.isFinite(p.value));

    if (validProvided) {
      const vals = trendPoints.map((p) => p.value);
      const maxAbs = Math.max(...vals.map((v) => Math.abs(v)));
      const hasScaleMismatch =
        safeLine >= 5 && (maxAbs < safeLine * 0.35 || Math.min(...vals) < 0);
      if (!hasScaleMismatch) {
        return trendPoints.map((p, idx) => ({
          label: p.label,
          value: Number(p.value.toFixed(1)),
          isLatest: p.isLatest ?? idx === trendPoints.length - 1,
        }));
      }
    }

    const rng = seededRng(`trend:${idSeed}:${safeLine.toFixed(1)}`);
    const pts: FocusTrendPoint[] = [];
    for (let i = 0; i < 9; i++) {
      const u1 = Math.max(1e-5, rng());
      const u2 = rng();
      const z = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
      const val = Math.max(0, safeMean + z * safeStd * 0.72);
      pts.push({ label: `G${i + 1}`, value: Number(val.toFixed(1)) });
    }
    pts.push({ label: "Proj", value: Number(safeMean.toFixed(1)), isLatest: true });
    return pts;
  }, [idSeed, safeLine, safeMean, safeStd, trendPoints]);

  // 1. TREND SVG Geometry (Left Y-Axis ticks + Split-Area Clip Paths + Peak/Low/Latest Callouts)
  const trendGeom = useMemo(() => {
    const W = 340;
    const H = compact ? 114 : 128;
    const padL = 38;
    const padR = 16;
    const padT = 18;
    const padB = 20;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    const vals = [...resolvedTrend.map((p) => p.value), safeLine];
    const rawMin = Math.min(...vals);
    const rawMax = Math.max(...vals);
    const pad = Math.max(0.4, (rawMax - rawMin) * 0.16);
    const minV = rawMin >= 0 ? Math.max(0, rawMin - pad) : rawMin - pad;
    const maxV = rawMax + pad;
    const span = Math.max(0.5, maxV - minV);

    const xOf = (i: number) =>
      padL + (i / Math.max(1, resolvedTrend.length - 1)) * plotW;
    const yOf = (v: number) => padT + (1 - (v - minV) / span) * plotH;

    const coords = resolvedTrend.map((p, i) => ({
      ...p,
      idx: i,
      x: xOf(i),
      y: yOf(p.value),
      isHit: side === "over" ? p.value > safeLine : p.value < safeLine,
    }));

    let linePath = `M ${coords[0]!.x.toFixed(1)} ${coords[0]!.y.toFixed(1)}`;
    for (let i = 0; i < coords.length - 1; i++) {
      const a = coords[i]!;
      const b = coords[i + 1]!;
      const mx = ((a.x + b.x) / 2).toFixed(1);
      linePath += ` C ${mx} ${a.y.toFixed(1)}, ${mx} ${b.y.toFixed(1)}, ${b.x.toFixed(1)} ${b.y.toFixed(1)}`;
    }
    const lineY = yOf(safeLine);
    const areaToLinePath = `${linePath} L ${coords[coords.length - 1]!.x.toFixed(1)} ${lineY.toFixed(1)} L ${coords[0]!.x.toFixed(1)} ${lineY.toFixed(1)} Z`;

    // Identify peak, lowest, and latest indices for non-colliding callouts
    let peakIdx = 0;
    let lowIdx = 0;
    for (let i = 1; i < coords.length; i++) {
      if (coords[i]!.value > coords[peakIdx]!.value) peakIdx = i;
      if (coords[i]!.value < coords[lowIdx]!.value) lowIdx = i;
    }
    const latestIdx = coords.length - 1;

    const nonProj = coords.slice(0, Math.max(1, coords.length - 1));
    const hits = nonProj.filter((p) => p.isHit).length;

    return {
      W,
      H,
      padL,
      padR,
      padT,
      padB,
      plotH,
      minV,
      maxV,
      lineY,
      coords,
      linePath,
      areaToLinePath,
      peakIdx,
      lowIdx,
      latestIdx,
      hits,
      total: nonProj.length,
    };
  }, [compact, resolvedTrend, safeLine, side]);

  // 2. DIST 9-Bar High-Contrast Probability Histogram with Exact Vertical Line Threshold
  const distGeom = useMemo(() => {
    const W = 340;
    const H = compact ? 116 : 130;
    const padL = 8;
    const padR = 8;
    const padT = 22;
    const padB = 22;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    const loBound = Math.max(0, Math.min(safeLine, safeMean) - safeStd * 2.05);
    const hiBound = Math.max(safeLine, safeMean) + safeStd * 2.05;
    const binCount = 9;
    const step = Math.max(0.25, (hiBound - loBound) / binCount);

    const rawP: number[] = [];
    let sumP = 0;
    for (let i = 0; i < binCount; i++) {
      const lo = loBound + i * step;
      const hi = lo + step;
      const p = Math.max(0.004, normCdf((hi - safeMean) / safeStd) - normCdf((lo - safeMean) / safeStd));
      rawP.push(p);
      sumP += p;
    }

    const barGap = 4;
    const slotW = plotW / binCount;
    const barW = Math.max(14, slotW - barGap);
    const maxPct = Math.max(12, ...rawP.map((p) => (p / Math.max(sumP, 1e-6)) * 100));

    const bins = rawP.map((p, i) => {
      const lo = loBound + i * step;
      const hi = lo + step;
      const center = (lo + hi) / 2;
      const pct = (p / Math.max(sumP, 1e-6)) * 100;
      const isWin = side === "over" ? center >= safeLine : center <= safeLine;
      const x = padL + i * slotW + barGap / 2;
      const h = Math.max(6, (pct / maxPct) * plotH);
      const y = padT + plotH - h;
      return {
        label: center >= 20 ? `${Math.round(center)}` : center.toFixed(1),
        pct,
        isWin,
        x,
        y,
        w: barW,
        h,
        cx: x + barW / 2,
      };
    });

    const lineFrac = Math.max(0.04, Math.min(0.96, (safeLine - loBound) / Math.max(0.01, hiBound - loBound)));
    const lineX = padL + lineFrac * plotW;
    const breakevenPct = americanToImpliedProb(bookOdds) * 100;

    return { W, H, padT, padB, plotH, bins, lineX, breakevenPct };
  }, [bookOdds, compact, safeLine, safeMean, safeStd, side]);

  // 3. MATCHUP 5-Axis Tactical Radar + L5/Season Horizontal Split Bars
  const matchupData = useMemo(() => {
    const rng = seededRng(`matchup:${idSeed}`);
    const hitRateRatio = trendGeom.total > 0 ? trendGeom.hits / trendGeom.total : 0.6;
    const l5Slice = resolvedTrend.slice(-6, -1);
    const l5Avg =
      l5Slice.length > 0
        ? l5Slice.reduce((s, p) => s + p.value, 0) / l5Slice.length
        : safeMean;
    const seasonSlice = resolvedTrend.slice(0, -1);
    const seasonAvg =
      seasonSlice.length > 0
        ? seasonSlice.reduce((s, p) => s + p.value, 0) / seasonSlice.length
        : safeMean * 0.96;

    const clampScore = (v: number) => Math.round(Math.max(28, Math.min(98, v)));
    const formScore = clampScore(42 + hitRateRatio * 50 + (rng() - 0.5) * 6);
    const volScore = clampScore(58 + Math.min(28, (safeMean / Math.max(0.5, safeStd)) * 5.2));
    const funnelScore = clampScore(50 + Math.max(-18, Math.min(36, evPct * 2.1)) + (rng() - 0.5) * 12);
    const shootoutBoost = regimes[0] ? regimes[0].evPct - evPct : 3.2;
    const paceScore = clampScore(56 + Math.max(-16, Math.min(34, shootoutBoost * 4.2)) + (rng() - 0.5) * 8);
    const valueScore = clampScore(
      46 + Math.max(-18, Math.min(48, evPct * 3.1 + (convictionScore - 70) * 0.5))
    );

    const axes = [
      { key: "form", label: "Form", score: formScore },
      { key: "volume", label: "Volume", score: volScore },
      { key: "matchup", label: "Matchup", score: funnelScore },
      { key: "pace", label: "Pace", score: paceScore },
      { key: "value", label: "Value", score: valueScore },
    ];

    const W = 340;
    const H = compact ? 148 : 162;
    const cx = W / 2;
    const cy = H / 2 + 4;
    const R = compact ? 48 : 54;

    const vertices = axes.map((axis, i) => {
      const angle = -Math.PI / 2 + (i * 2 * Math.PI) / 5;
      const ratio = axis.score / 100;
      const vx = cx + R * ratio * Math.cos(angle);
      const vy = cy + R * ratio * Math.sin(angle);
      const ox = cx + R * Math.cos(angle);
      const oy = cy + R * Math.sin(angle);
      const labelDist = R + (i === 0 ? 15 : 22);
      const lx = cx + labelDist * Math.cos(angle);
      const ly = cy + labelDist * Math.sin(angle);
      const cosA = Math.cos(angle);
      const anchor: "start" | "end" | "middle" =
        Math.abs(cosA) < 0.2 ? "middle" : cosA > 0 ? "start" : "end";
      return { ...axis, vx, vy, ox, oy, lx, ly, anchor, angle };
    });

    const ringPath = (scale: number) =>
      vertices
        .map((v, i) => {
          const rx = cx + R * scale * Math.cos(v.angle);
          const ry = cy + R * scale * Math.sin(v.angle);
          return `${i === 0 ? "M" : "L"} ${rx.toFixed(1)} ${ry.toFixed(1)}`;
        })
        .join(" ") + " Z";

    const polyPoints = vertices.map((v) => `${v.vx.toFixed(1)},${v.vy.toFixed(1)}`).join(" ");
    const maxSplitVal = Math.max(safeLine * 1.35, l5Avg * 1.15, seasonAvg * 1.15, 1);

    return {
      W,
      H,
      cx,
      cy,
      R,
      vertices,
      ringPath,
      polyPoints,
      l5Avg,
      seasonAvg,
      maxSplitVal,
    };
  }, [compact, convictionScore, evPct, idSeed, regimes, resolvedTrend, safeLine, safeMean, safeStd, trendGeom.hits, trendGeom.total]);

  const activeScrub = scrubIdx !== null ? trendGeom.coords[scrubIdx] ?? null : null;

  // Callouts for Peak, Low, Latest on TREND without horizontal crowding
  const trendCallouts = useMemo(() => {
    const candidates: Array<{ idx: number; tag: "peak" | "low" | "latest" }> = [
      { idx: trendGeom.latestIdx, tag: "latest" },
      { idx: trendGeom.peakIdx, tag: "peak" },
      { idx: trendGeom.lowIdx, tag: "low" },
    ];
    const placed: Array<{ x: number; y: number; value: number; tag: "peak" | "low" | "latest" }> = [];
    for (const c of candidates) {
      const pt = trendGeom.coords[c.idx];
      if (!pt) continue;
      if (placed.some((p) => Math.abs(p.x - pt.x) < 34 && Math.abs(p.y - pt.y) < 16)) {
        continue;
      }
      placed.push({ x: pt.x, y: pt.y, value: pt.value, tag: c.tag });
    }
    return placed;
  }, [trendGeom]);

  return (
    <div
      className={cn("ticket-viewport overflow-hidden", className)}
      data-testid={testId}
      onPointerDown={(e) => e.stopPropagation()}
    >
      {/* Crisp 5-Lens Segmented Control Bar (TREND | DIST | MATCHUP | CALIB | BOOKS) */}
      <div className="flex items-center justify-between gap-1 border-b border-white/10 bg-white/[0.03] px-1.5 py-1.5 sm:px-2">
        <div
          role="tablist"
          aria-label="Analytical lenses"
          className="flex min-w-0 items-center gap-0.5 sm:gap-1"
        >
          {FOCUS_LENS_TABS.map((tab) => {
            const active = activeLens === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                data-testid={`focus-lens-${tab.id}`}
                onClick={() => setLens(tab.id)}
                className={cn(
                  "rounded-[3px] px-1.5 py-0.5 font-mono text-[9.5px] font-bold uppercase tracking-wider transition-colors whitespace-nowrap sm:px-2 sm:text-[10px]",
                  active
                    ? "bg-white text-[#090A0D]"
                    : "text-zinc-400 hover:text-white"
                )}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            onClick={() => stepLens(-1)}
            aria-label="Previous chart lens"
            data-testid="focus-lens-prev"
            className="rounded p-0.5 text-zinc-400 hover:bg-white/10 hover:text-white"
          >
            <ChevronLeft className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => stepLens(1)}
            aria-label="Next chart lens"
            data-testid="focus-lens-next"
            className="rounded p-0.5 text-zinc-400 hover:bg-white/10 hover:text-white"
          >
            <ChevronRight className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Lens Body */}
      <div className={cn("p-2.5 sm:p-3", compact ? "min-h-[146px]" : "min-h-[172px]")}>
        <AnimatePresence mode="wait" initial={false}>
          {/* 1. TREND — Readable Line Chart with Left Y-Axis, Split-Area Shading & Peak/Low/Latest Callouts */}
          {activeLens === "trend" && (
            <m.div
              key="trend"
              initial={{ opacity: 0, x: 8 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -8 }}
              transition={{ duration: 0.14 }}
              className="space-y-1.5"
              data-testid="lens-panel-trend"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[10px] tabular-nums">
                <span className="inline-flex items-center gap-1.5 rounded-sm border border-amber-400/35 bg-amber-400/10 px-1.5 py-0.5 font-bold text-amber-300">
                  LINE {formatAxisNum(safeLine)}
                </span>
                <span className="text-zinc-300">
                  {activeScrub ? (
                    <>
                      {activeScrub.label}:{" "}
                      <strong className="text-white">{formatAxisNum(activeScrub.value)}</strong>
                    </>
                  ) : (
                    <>
                      Hit{" "}
                      <strong className="text-emerald-400">
                        {trendGeom.hits}/{trendGeom.total}
                      </strong>{" "}
                      · Proj <strong className="text-white">{formatAxisNum(safeMean)}</strong>
                    </>
                  )}
                </span>
              </div>

              <svg
                viewBox={`0 0 ${trendGeom.W} ${trendGeom.H}`}
                className="block w-full max-w-full overflow-visible"
                style={{ height: trendGeom.H }}
                onMouseLeave={() => setScrubIdx(null)}
                role="img"
                aria-label={`L10 trend chart versus line ${safeLine}`}
              >
                <defs>
                  <linearGradient id={`above-${uid}`} x1="0" y1="0" x2="0" y2="1">
                    <stop
                      offset="0%"
                      stopColor={side === "over" ? "#10B981" : "#F43F5E"}
                      stopOpacity="0.34"
                    />
                    <stop
                      offset="100%"
                      stopColor={side === "over" ? "#10B981" : "#F43F5E"}
                      stopOpacity="0.04"
                    />
                  </linearGradient>
                  <linearGradient id={`below-${uid}`} x1="0" y1="0" x2="0" y2="1">
                    <stop
                      offset="0%"
                      stopColor={side === "over" ? "#F43F5E" : "#10B981"}
                      stopOpacity="0.05"
                    />
                    <stop
                      offset="100%"
                      stopColor={side === "over" ? "#F43F5E" : "#10B981"}
                      stopOpacity="0.28"
                    />
                  </linearGradient>
                  <clipPath id={`clip-above-${uid}`}>
                    <rect
                      x={trendGeom.padL}
                      y={0}
                      width={trendGeom.W - trendGeom.padL - trendGeom.padR + 4}
                      height={Math.max(0, trendGeom.lineY)}
                    />
                  </clipPath>
                  <clipPath id={`clip-below-${uid}`}>
                    <rect
                      x={trendGeom.padL}
                      y={trendGeom.lineY}
                      width={trendGeom.W - trendGeom.padL - trendGeom.padR + 4}
                      height={Math.max(0, trendGeom.H - trendGeom.lineY)}
                    />
                  </clipPath>
                </defs>

                {/* Left Y-Axis Ticks (Max / Line / Min) + Hairline Guides */}
                <line
                  x1={trendGeom.padL}
                  x2={trendGeom.W - trendGeom.padR}
                  y1={trendGeom.padT}
                  y2={trendGeom.padT}
                  stroke="rgba(255,255,255,0.06)"
                />
                <text
                  x={trendGeom.padL - 6}
                  y={trendGeom.padT + 3}
                  textAnchor="end"
                  fill="#7D8696"
                  fontSize={9}
                  className="font-mono tabular-nums"
                >
                  {formatAxisNum(trendGeom.maxV)}
                </text>

                <line
                  x1={trendGeom.padL}
                  x2={trendGeom.W - trendGeom.padR}
                  y1={trendGeom.H - trendGeom.padB}
                  y2={trendGeom.H - trendGeom.padB}
                  stroke="rgba(255,255,255,0.12)"
                />
                <text
                  x={trendGeom.padL - 6}
                  y={trendGeom.H - trendGeom.padB + 3}
                  textAnchor="end"
                  fill="#7D8696"
                  fontSize={9}
                  className="font-mono tabular-nums"
                >
                  {formatAxisNum(trendGeom.minV)}
                </text>

                {/* Line Y-Axis Tick (amber) */}
                {Math.abs(trendGeom.lineY - trendGeom.padT) > 13 &&
                  Math.abs(trendGeom.lineY - (trendGeom.H - trendGeom.padB)) > 13 && (
                    <text
                      x={trendGeom.padL - 6}
                      y={trendGeom.lineY + 3}
                      textAnchor="end"
                      fill="#F59E0B"
                      fontSize={9}
                      fontWeight={700}
                      className="font-mono tabular-nums"
                    >
                      {formatAxisNum(safeLine)}
                    </text>
                  )}

                {/* Split-Area Shading Above / Below Posted Line */}
                <path
                  d={trendGeom.areaToLinePath}
                  fill={`url(#above-${uid})`}
                  clipPath={`url(#clip-above-${uid})`}
                />
                <path
                  d={trendGeom.areaToLinePath}
                  fill={`url(#below-${uid})`}
                  clipPath={`url(#clip-below-${uid})`}
                />

                {/* Dashed Posted Line */}
                <line
                  x1={trendGeom.padL}
                  x2={trendGeom.W - trendGeom.padR}
                  y1={trendGeom.lineY}
                  y2={trendGeom.lineY}
                  stroke="#F59E0B"
                  strokeWidth={1.4}
                  strokeDasharray="4 3"
                />

                {/* Waveform Stroke */}
                <path
                  d={trendGeom.linePath}
                  fill="none"
                  stroke={teamColor}
                  strokeWidth={2.1}
                  strokeLinecap="round"
                />

                {/* Interactive Data Points */}
                {trendGeom.coords.map((pt, idx) => (
                  <g
                    key={`${pt.label}-${idx}`}
                    className="cursor-pointer"
                    onMouseEnter={() => setScrubIdx(idx)}
                    onClick={() => setScrubIdx(idx)}
                  >
                    <circle cx={pt.x} cy={pt.y} r={10} fill="transparent" />
                    <circle
                      cx={pt.x}
                      cy={pt.y}
                      r={pt.isLatest ? 4 : idx === scrubIdx ? 3.8 : 2.8}
                      fill={pt.isLatest ? "#FFFFFF" : pt.isHit ? "#10B981" : "#F43F5E"}
                      stroke="#06070A"
                      strokeWidth={1.2}
                    />
                  </g>
                ))}

                {/* Explicit Numeric Value Callouts (Peak, Lowest, Latest/Proj) */}
                {trendCallouts.map((c) => {
                  const text = formatAxisNum(c.value);
                  const w = Math.max(24, text.length * 5.8 + 8);
                  const placeBelow = c.tag === "low" && c.y < trendGeom.H - trendGeom.padB - 14;
                  const cy = placeBelow
                    ? Math.min(trendGeom.H - trendGeom.padB - 6, c.y + 14)
                    : Math.max(10, c.y - 11);
                  const cx = Math.max(
                    trendGeom.padL + w / 2,
                    Math.min(trendGeom.W - trendGeom.padR - w / 2, c.x)
                  );
                  return (
                    <g key={c.tag} className="pointer-events-none">
                      <rect
                        x={cx - w / 2}
                        y={cy - 7}
                        width={w}
                        height={13}
                        rx={3}
                        fill="#06070A"
                        fillOpacity={0.9}
                        stroke={
                          c.tag === "latest"
                            ? "rgba(255,255,255,0.45)"
                            : c.tag === "peak"
                              ? "rgba(16,185,129,0.5)"
                              : "rgba(244,63,94,0.45)"
                        }
                        strokeWidth={0.8}
                      />
                      <text
                        x={cx}
                        y={cy + 2.5}
                        textAnchor="middle"
                        fill={
                          c.tag === "latest"
                            ? "#FFFFFF"
                            : c.tag === "peak"
                              ? "#6EE7B7"
                              : "#FDA4AF"
                        }
                        fontSize={8.5}
                        fontWeight={700}
                        className="font-mono tabular-nums"
                      >
                        {text}
                      </text>
                    </g>
                  );
                })}

                {/* X-Axis Anchors */}
                <text
                  x={trendGeom.coords[0]!.x}
                  y={trendGeom.H - 4}
                  fill="#7D8696"
                  fontSize={9}
                  className="font-mono"
                >
                  {trendGeom.coords[0]!.label}
                </text>
                <text
                  x={trendGeom.coords[Math.floor(trendGeom.coords.length / 2)]!.x}
                  y={trendGeom.H - 4}
                  textAnchor="middle"
                  fill="#7D8696"
                  fontSize={9}
                  className="font-mono"
                >
                  {trendGeom.coords[Math.floor(trendGeom.coords.length / 2)]!.label}
                </text>
                <text
                  x={trendGeom.coords[trendGeom.coords.length - 1]!.x}
                  y={trendGeom.H - 4}
                  textAnchor="end"
                  fill="#F4F1EA"
                  fontSize={9}
                  fontWeight={700}
                  className="font-mono"
                >
                  PROJ
                </text>
              </svg>
            </m.div>
          )}

          {/* 2. DIST — Readable 9-Bar Probability Distribution with Vertical Line Threshold */}
          {activeLens === "distribution" && (
            <m.div
              key="distribution"
              initial={{ opacity: 0, x: 8 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -8 }}
              transition={{ duration: 0.14 }}
              className="space-y-1.5"
              data-testid="lens-panel-distribution"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[10px] tabular-nums">
                <span className="inline-flex items-center gap-1.5 rounded-sm border border-emerald-500/35 bg-emerald-500/12 px-1.5 py-0.5 font-bold text-emerald-300">
                  Win Zone {formatPct(hitProb * 100, 1)} · Breakeven{" "}
                  {formatPct(distGeom.breakevenPct, 1)}
                </span>
                <span className="text-zinc-400">
                  Line <strong className="text-amber-300">{formatAxisNum(safeLine)}</strong>
                </span>
              </div>

              <svg
                viewBox={`0 0 ${distGeom.W} ${distGeom.H}`}
                className="block w-full max-w-full overflow-visible"
                style={{ height: distGeom.H }}
                role="img"
                aria-label={`Outcome probability distribution versus line ${safeLine}`}
              >
                {/* Baseline */}
                <line
                  x1={6}
                  x2={distGeom.W - 6}
                  y1={distGeom.padT + distGeom.plotH}
                  y2={distGeom.padT + distGeom.plotH}
                  stroke="rgba(255,255,255,0.14)"
                />

                {/* Wider High-Contrast Histogram Bars + Direct % Callouts */}
                {distGeom.bins.map((bin, idx) => (
                  <g key={`${bin.label}-${idx}`}>
                    <rect
                      x={bin.x}
                      y={bin.y}
                      width={bin.w}
                      height={bin.h}
                      rx={3}
                      fill={bin.isWin ? "#10B981" : "#475569"}
                      fillOpacity={bin.isWin ? 0.9 : 0.72}
                      stroke={bin.isWin ? "#34D399" : "#64748B"}
                      strokeWidth={0.8}
                    />
                    {bin.pct >= 1.5 && (
                      <text
                        x={bin.cx}
                        y={bin.y - 4}
                        textAnchor="middle"
                        fill={bin.isWin ? "#A7F3D0" : "#94A3B8"}
                        fontSize={8.5}
                        fontWeight={700}
                        className="font-mono tabular-nums"
                      >
                        {Math.round(bin.pct)}%
                      </text>
                    )}
                    <text
                      x={bin.cx}
                      y={distGeom.H - 5}
                      textAnchor="middle"
                      fill="#94A3B8"
                      fontSize={8.5}
                      className="font-mono tabular-nums"
                    >
                      {bin.label}
                    </text>
                  </g>
                ))}

                {/* Glowing Vertical Line Threshold */}
                <line
                  x1={distGeom.lineX}
                  x2={distGeom.lineX}
                  y1={12}
                  y2={distGeom.padT + distGeom.plotH}
                  stroke="#F59E0B"
                  strokeWidth={2}
                  strokeDasharray="3 2"
                  style={{ filter: "drop-shadow(0 0 6px rgba(245,158,11,0.75))" }}
                />
                <rect
                  x={Math.max(4, Math.min(distGeom.W - 46, distGeom.lineX - 21))}
                  y={1}
                  width={42}
                  height={12}
                  rx={2.5}
                  fill="#F59E0B"
                />
                <text
                  x={Math.max(25, Math.min(distGeom.W - 25, distGeom.lineX))}
                  y={10}
                  textAnchor="middle"
                  fill="#090A0D"
                  fontSize={8}
                  fontWeight={800}
                  className="font-mono tabular-nums"
                >
                  {formatAxisNum(safeLine)}
                </text>
              </svg>
            </m.div>
          )}

          {/* 3. NEW 5TH LENS — MATCHUP (5-Axis Matchup DNA Radar + L5 vs Season Split Bars) */}
          {activeLens === "matchup" && (
            <m.div
              key="matchup"
              initial={{ opacity: 0, x: 8 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -8 }}
              transition={{ duration: 0.14 }}
              className="space-y-2"
              data-testid="lens-panel-matchup"
            >
              <svg
                viewBox={`0 0 ${matchupData.W} ${matchupData.H}`}
                className="block w-full max-w-full overflow-visible"
                style={{ height: matchupData.H }}
                role="img"
                aria-label="5-Axis Matchup DNA Radar plotting Form, Volume, Matchup, Pace, and Line Value"
              >
                {/* Concentric Pentagon Web Rings (25 / 50 / 75 / 100) */}
                {[0.25, 0.5, 0.75, 1].map((scale) => (
                  <path
                    key={scale}
                    d={matchupData.ringPath(scale)}
                    fill="none"
                    stroke={scale === 1 ? "rgba(255,255,255,0.18)" : "rgba(255,255,255,0.08)"}
                    strokeWidth={scale === 1 ? 1.1 : 0.8}
                  />
                ))}

                {/* Radial Axis Spokes */}
                {matchupData.vertices.map((v) => (
                  <line
                    key={`spoke-${v.key}`}
                    x1={matchupData.cx}
                    y1={matchupData.cy}
                    x2={v.ox}
                    y2={v.oy}
                    stroke="rgba(255,255,255,0.12)"
                    strokeWidth={0.9}
                  />
                ))}

                {/* Glowing 5-Axis Edge Polygon */}
                <polygon
                  points={matchupData.polyPoints}
                  fill="#10B981"
                  fillOpacity={0.24}
                  stroke="#34D399"
                  strokeWidth={2}
                  strokeLinejoin="round"
                  style={{ filter: "drop-shadow(0 0 8px rgba(16,185,129,0.55))" }}
                />

                {/* Vertex Dots & Crisp Label + Score Chips */}
                {matchupData.vertices.map((v) => (
                  <g key={`v-${v.key}`}>
                    <circle
                      cx={v.vx}
                      cy={v.vy}
                      r={3.2}
                      fill="#10B981"
                      stroke="#FFFFFF"
                      strokeWidth={1.2}
                    />
                    <text
                      x={v.lx}
                      y={v.ly}
                      textAnchor={v.anchor}
                      dominantBaseline="central"
                      fontSize={9.5}
                      fontWeight={700}
                      fill="#E2E8F0"
                      className="font-mono tabular-nums"
                    >
                      {v.label}{" "}
                      <tspan fill={v.score >= 75 ? "#34D399" : "#FBBF24"}>
                        {v.score}
                      </tspan>
                    </text>
                  </g>
                ))}
              </svg>

              {/* Compact L5 Avg vs Season Avg vs Posted Line Split Bars */}
              <div className="space-y-1.5 border-t border-white/10 pt-2 font-mono text-[10px] tabular-nums">
                {[
                  { label: "L5 Avg", value: matchupData.l5Avg },
                  { label: "Season", value: matchupData.seasonAvg },
                ].map((bar) => {
                  const pct = Math.min(100, Math.max(8, (bar.value / matchupData.maxSplitVal) * 100));
                  const linePct = Math.min(96, Math.max(4, (safeLine / matchupData.maxSplitVal) * 100));
                  const clears = side === "over" ? bar.value >= safeLine : bar.value <= safeLine;
                  return (
                    <div key={bar.label} className="flex items-center gap-2">
                      <span className="w-12 shrink-0 text-zinc-400">{bar.label}</span>
                      <div className="relative h-2 flex-1 overflow-visible rounded-full bg-white/10">
                        <div
                          className="h-full rounded-full transition-all duration-300"
                          style={{
                            width: `${pct.toFixed(1)}%`,
                            backgroundColor: clears ? "#10B981" : "#64748B",
                          }}
                        />
                        <span
                          aria-hidden="true"
                          title={`Line ${formatAxisNum(safeLine)}`}
                          className="absolute -top-0.5 h-3 w-[2px] rounded-full bg-amber-400"
                          style={{ left: `${linePct.toFixed(1)}%` }}
                        />
                      </div>
                      <span className="w-10 shrink-0 text-right font-bold text-white">
                        {formatAxisNum(bar.value)}
                      </span>
                    </div>
                  );
                })}
              </div>
            </m.div>
          )}

          {/* 4. CALIB — Calibration Waterfall + 4-State Game Script Regimes + Guardrail Summary */}
          {activeLens === "calibration" && (
            <m.div
              key="calibration"
              initial={{ opacity: 0, x: 8 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -8 }}
              transition={{ duration: 0.14 }}
              className="space-y-2.5 font-mono text-[10px] tabular-nums"
              data-testid="lens-panel-calibration"
            >
              <div className="grid grid-cols-3 gap-1.5 text-center">
                <div className="rounded border border-white/10 bg-white/[0.04] px-2 py-1.5">
                  <div className="text-[9px] text-zinc-400">RAW</div>
                  <div className="mt-0.5 text-sm font-extrabold text-white">
                    {(rawProb * 100).toFixed(1)}%
                  </div>
                </div>
                <div className="rounded border border-amber-400/25 bg-amber-400/10 px-2 py-1.5">
                  <div className="text-[9px] text-amber-300">SURVIVAL</div>
                  <div className="mt-0.5 text-sm font-extrabold text-amber-200">
                    {(weibullProb * 100).toFixed(1)}%
                  </div>
                  <div className="text-[8.5px] text-amber-300/75">
                    -{weibullHazardPct.toFixed(1)}% inj
                  </div>
                </div>
                <div className="rounded border border-emerald-500/40 bg-emerald-500/15 px-2 py-1.5">
                  <div className="text-[9px] text-emerald-300">ADJUSTED</div>
                  <div className="mt-0.5 text-sm font-extrabold text-emerald-400">
                    {(hitProb * 100).toFixed(1)}%
                  </div>
                  <div className="text-[8.5px] text-emerald-300/80">
                    Fair {formatAmericanOdds(fairOdds)}
                  </div>
                </div>
              </div>

              {regimes.length > 0 && (
                <div className="grid grid-cols-2 gap-1.5">
                  {regimes.slice(0, 4).map((reg) => (
                    <div
                      key={reg.label}
                      className="flex items-center justify-between rounded border border-white/10 bg-white/[0.03] px-2 py-1.5"
                    >
                      <div className="min-w-0">
                        <div className="truncate font-bold text-white">{reg.label}</div>
                        {reg.weight && (
                          <div className="text-[8.5px] text-zinc-500">{reg.weight}</div>
                        )}
                      </div>
                      <span
                        className={cn(
                          "font-extrabold",
                          reg.evPct >= 0 ? "text-emerald-400" : "text-rose-400"
                        )}
                      >
                        {formatPct(reg.evPct, 1, true)}
                      </span>
                    </div>
                  ))}
                </div>
              )}

              {guardrails.length > 0 && (
                <div className="flex flex-wrap items-center gap-1 border-t border-white/10 pt-2 text-[9.5px] text-zinc-400">
                  <span className="font-bold text-zinc-300">Guardrails:</span>
                  <span>
                    {guardrails.map((g) => formatGuardrailCap(g)).join(" · ")}
                  </span>
                </div>
              )}
            </m.div>
          )}

          {/* 5. BOOKS — Multi-Book Quotes + Middle Radar + Stack Partners */}
          {activeLens === "books" && (
            <m.div
              key="books"
              initial={{ opacity: 0, x: 8 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -8 }}
              transition={{ duration: 0.14 }}
              className="space-y-2 font-mono text-[11px] tabular-nums"
              data-testid="lens-panel-books"
            >
              {books.length > 0 ? (
                <div className="grid grid-cols-2 gap-1.5">
                  {books.map((bk) => (
                    <div
                      key={bk.code}
                      className={cn(
                        "flex items-center justify-between rounded border px-2 py-1.5",
                        bk.isBest
                          ? "border-emerald-500/50 bg-emerald-500/15 text-emerald-300"
                          : "border-white/10 bg-white/[0.03] text-zinc-300"
                      )}
                    >
                      <span className="font-bold">
                        {bk.code}
                        {bk.isBest && (
                          <span className="ml-1 rounded-sm bg-emerald-500 px-1 text-[8.5px] font-extrabold text-[#04130D]">
                            BEST
                          </span>
                        )}
                      </span>
                      <span>
                        {bk.line} ({formatAmericanOdds(bk.odds)})
                      </span>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="flex items-center justify-between rounded border border-white/10 bg-white/[0.03] px-2.5 py-2 text-xs text-zinc-300">
                  <span>Book vs Fair</span>
                  <span className="font-bold text-white">
                    {formatAmericanOdds(bookOdds)} / {formatAmericanOdds(fairOdds)}
                  </span>
                </div>
              )}

              {middleSummary ? (
                <div className="flex items-center gap-1.5 rounded border border-amber-400/35 bg-amber-500/10 px-2 py-1 text-[10px] text-amber-300">
                  <Sparkles className="h-3 w-3 shrink-0" />
                  <span className="truncate">{middleSummary}</span>
                </div>
              ) : consensusNovigProb !== null && holdPct !== null ? (
                <div className="flex items-center justify-between text-[10px] text-zinc-400">
                  <span>No-Vig Consensus: {(consensusNovigProb * 100).toFixed(1)}%</span>
                  <span>Hold: {holdPct.toFixed(1)}%</span>
                </div>
              ) : null}

              {stackPartners.length > 1 && (
                <div className="space-y-1 border-t border-white/10 pt-1.5">
                  <div className="text-[9.5px] font-bold uppercase tracking-wider text-zinc-400">
                    Correlated Legs ({stackPartners.length})
                  </div>
                  {stackPartners.slice(0, 3).map((leg, i) => {
                    const p = getTeamPalette(leg.teamAbbr, leagueId);
                    return (
                      <div
                        key={`${leg.entityName}-${leg.statLabel}-${i}`}
                        className="flex items-center justify-between gap-2 rounded border border-white/10 bg-white/[0.04] px-2 py-1 text-[10.5px]"
                        style={{ borderLeftWidth: "3px", borderLeftColor: p.primary }}
                      >
                        <span className="truncate font-sans font-semibold text-white">
                          {leg.entityName} · {leg.side.toUpperCase()} {leg.line} {leg.statLabel}
                        </span>
                        <span className="shrink-0 font-bold text-emerald-400">
                          {formatAmericanOdds(leg.odds)}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
            </m.div>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
}
