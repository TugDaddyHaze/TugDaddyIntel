"use client";

import React, { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  AnimatePresence,
  m,
  useMotionValue,
  useReducedMotion,
  useSpring,
} from "motion/react";
import { area as d3Area, curveMonotoneX, line as d3Line } from "d3-shape";
import { scaleLinear } from "d3-scale";
import {
  CloudRain,
  Crown,
  Flame,
  Loader2,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Wind,
  Zap,
} from "lucide-react";
import type {
  ConvictionTier,
  GameWeatherTelemetry,
  LeagueId,
  ModelMode,
  SparklinePoint,
  SportFilter,
  WeatherSeverity,
} from "@contracts/types";
import {
  BRAND,
  CONVICTION_META,
  SPORT_META,
  SPORT_ORDER,
  WEATHER_SEVERITY_META,
  cn,
  deriveWeatherSeverity,
  formatPct,
  isOutdoorWeatherEligible,
} from "./brand";
import { getPlayerMonogram, getTeamPalette } from "./teamColors";
import { useSportTheme } from "./theme";

/* ==========================================================================
   1. TelemetryPanel — Layered Obsidian & Glass Surface Primitive
   ========================================================================== */

export interface TelemetryPanelProps extends React.HTMLAttributes<HTMLElement> {
  variant?: "obsidian" | "elevated" | "glass" | "inset";
  padding?: "none" | "sm" | "md" | "lg";
  interactive?: boolean;
  accentTopBar?: boolean;
  grain?: boolean;
  as?: "div" | "section" | "article" | "aside";
}

const PANEL_VARIANT_CLASSES: Record<
  NonNullable<TelemetryPanelProps["variant"]>,
  string
> = {
  obsidian: "telemetry-surface",
  elevated: "telemetry-elevated",
  glass: "telemetry-glass",
  inset: "telemetry-inset",
};

const PANEL_PADDING_CLASSES: Record<
  NonNullable<TelemetryPanelProps["padding"]>,
  string
> = {
  none: "p-0",
  sm: "p-3.5",
  md: "p-5",
  lg: "p-6 sm:p-7",
};

export function TelemetryPanel({
  variant = "obsidian",
  padding = "md",
  interactive = false,
  accentTopBar = false,
  grain = true,
  as: Component = "div",
  className,
  children,
  ...rest
}: TelemetryPanelProps) {
  return (
    <Component
      className={cn(
        "relative overflow-hidden rounded-[var(--radius-lg)] transition-[border-color,transform,background-color] duration-200",
        PANEL_VARIANT_CLASSES[variant],
        PANEL_PADDING_CLASSES[padding],
        grain && "obsidian-grain",
        interactive &&
          "hover:border-[var(--border-strong)] hover:-translate-y-[1px]",
        className
      )}
      {...rest}
    >
      {accentTopBar && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-[1.5px] opacity-85"
          style={{
            background:
              "linear-gradient(90deg, transparent 0%, var(--accent-primary) 28%, var(--accent-secondary) 72%, transparent 100%)",
          }}
        />
      )}
      <div className="relative z-[1]">{children}</div>
    </Component>
  );
}

/* ==========================================================================
   2. SportSwitcher — Animated 5-League Pill Switcher
   ========================================================================== */

export interface SportSwitcherProps {
  value?: SportFilter;
  onChange?: (sport: SportFilter) => void;
  sports?: readonly SportFilter[];
  size?: "xs" | "sm" | "md" | "responsive";
  layoutId?: string;
  showCounts?: Partial<Record<SportFilter, number>>;
  className?: string;
  ariaLabel?: string;
}

export function SportSwitcher({
  value,
  onChange,
  sports = SPORT_ORDER,
  size = "md",
  layoutId = "active-sport-pill",
  showCounts,
  className,
  ariaLabel = "Select active sport league",
}: SportSwitcherProps) {
  const theme = useSportTheme();
  const activeSport = value ?? theme.sport;
  const handleSelect = onChange ?? theme.setSport;
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const handleKeyDown = (
    event: React.KeyboardEvent<HTMLButtonElement>,
    index: number
  ) => {
    let nextIndex = index;
    if (event.key === "ArrowRight") {
      nextIndex = (index + 1) % sports.length;
    } else if (event.key === "ArrowLeft") {
      nextIndex = (index - 1 + sports.length) % sports.length;
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = sports.length - 1;
    } else {
      return;
    }

    event.preventDefault();
    const nextSport = sports[nextIndex];
    if (nextSport) {
      handleSelect(nextSport);
      tabRefs.current[nextIndex]?.focus();
    }
  };

  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className={cn(
        "no-scrollbar inline-flex max-w-full items-center overflow-x-auto rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-inset)]",
        size === "xs"
          ? "gap-0.5 p-0.5"
          : size === "responsive"
            ? "gap-0.5 p-0.5 sm:gap-1 sm:p-1"
            : "gap-1 p-1",
        className
      )}
    >
      {sports.map((sportId, index) => {
        const meta = SPORT_META[sportId];
        const isActive = activeSport === sportId;
        const count = showCounts?.[sportId];
        const activeInk = sportId === "mlb" ? "#FFFFFF" : "#090A0D";

        return (
          <button
            key={sportId}
            ref={(el) => {
              tabRefs.current[index] = el;
            }}
            type="button"
            role="tab"
            aria-selected={isActive}
            tabIndex={isActive ? 0 : -1}
            data-testid={`sport-pill-${sportId}`}
            onClick={() => handleSelect(sportId)}
            onKeyDown={(e) => handleKeyDown(e, index)}
            className={cn(
              "telemetry-focus relative inline-flex shrink-0 select-none items-center justify-center rounded-[4px] font-display font-bold uppercase tracking-wider transition-colors duration-150 whitespace-nowrap",
              size === "xs"
                ? "gap-1 px-2 py-1 text-[12px] leading-none"
                : size === "responsive"
                  ? "gap-1 px-2 py-1 text-[12px] leading-none sm:gap-1.5 sm:px-2.5 sm:text-[13px]"
                  : size === "sm"
                    ? "gap-1.5 px-2.5 py-1 text-[13px] leading-none"
                    : "gap-1.5 px-3.5 py-1.5 text-sm leading-none",
              isActive
                ? ""
                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            )}
            style={isActive ? { color: activeInk } : undefined}
          >
            {isActive && (
              <m.span
                layoutId={layoutId}
                transition={{
                  type: "spring",
                  stiffness: 460,
                  damping: 34,
                  mass: 0.72,
                }}
                className="absolute inset-0 rounded-[4px]"
                style={{
                  backgroundColor: meta.primary,
                }}
              />
            )}
            {size !== "xs" && (
              <span
                aria-hidden="true"
                className={cn(
                  "relative z-[1] h-1.5 w-1.5 rounded-full transition-transform duration-150",
                  size === "responsive" && "hidden sm:inline-block"
                )}
                style={{
                  backgroundColor: isActive ? activeInk : meta.primary,
                  opacity: isActive ? 0.85 : 0.7,
                }}
              />
            )}
            <span className="relative z-[1]">{meta.shortLabel}</span>
            {typeof count === "number" && (
              <span
                className="relative z-[1] font-mono tabular-nums text-[10px]"
                style={{ opacity: isActive ? 0.85 : 0.6 }}
              >
                {count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

/* ==========================================================================
   3. MetricTicker — 60fps Spring-Interpolated Tabular Numeric Readout
   ========================================================================== */

export interface MetricTickerProps {
  value: number;
  decimals?: number;
  prefix?: string;
  suffix?: string;
  signed?: boolean;
  format?: (value: number) => string;
  colorBySign?: boolean;
  className?: string;
  ariaLabel?: string;
  "data-testid"?: string;
}

function formatTickerNumber(
  value: number,
  decimals: number,
  prefix: string,
  suffix: string,
  signed: boolean,
  customFormat?: (v: number) => string
): string {
  if (!Number.isFinite(value)) return "—";
  if (customFormat) return customFormat(value);
  const absFixed = Math.abs(value).toFixed(decimals);
  const sign = value < 0 ? "-" : signed && value > 0 ? "+" : "";
  return `${sign}${prefix}${absFixed}${suffix}`;
}

export function MetricTicker({
  value,
  decimals = 1,
  prefix = "",
  suffix = "",
  signed = false,
  format,
  colorBySign = false,
  className,
  ariaLabel,
  "data-testid": dataTestId,
}: MetricTickerProps) {
  const safeValue = Number.isFinite(value) ? value : 0;
  const prefersReducedMotion = useReducedMotion();
  const motionVal = useMotionValue(safeValue);
  const springVal = useSpring(motionVal, {
    stiffness: 180,
    damping: 26,
    mass: 0.7,
  });
  const spanRef = useRef<HTMLSpanElement | null>(null);

  useEffect(() => {
    if (prefersReducedMotion) {
      motionVal.jump(safeValue);
      if (spanRef.current) {
        spanRef.current.textContent = formatTickerNumber(
          safeValue,
          decimals,
          prefix,
          suffix,
          signed,
          format
        );
      }
      return;
    }
    motionVal.set(safeValue);
  }, [
    safeValue,
    decimals,
    prefix,
    suffix,
    signed,
    format,
    motionVal,
    prefersReducedMotion,
  ]);

  useEffect(() => {
    const unsubscribe = springVal.on("change", (latest) => {
      if (spanRef.current) {
        spanRef.current.textContent = formatTickerNumber(
          latest,
          decimals,
          prefix,
          suffix,
          signed,
          format
        );
      }
    });
    return unsubscribe;
  }, [springVal, decimals, prefix, suffix, signed, format]);

  const initialText = formatTickerNumber(
    safeValue,
    decimals,
    prefix,
    suffix,
    signed,
    format
  );

  const signClass = colorBySign
    ? safeValue > 0.0001
      ? "text-[var(--signal-positive)]"
      : safeValue < -0.0001
        ? "text-[var(--signal-negative)]"
        : "text-[var(--text-primary)]"
    : undefined;

  return (
    <span
      ref={spanRef}
      aria-label={ariaLabel}
      data-testid={dataTestId}
      className={cn("font-mono tabular-nums", signClass, className)}
    >
      {initialText}
    </span>
  );
}

/* ==========================================================================
   4. Badge — Crisp Obsidian Telemetry Tag
   ========================================================================== */

export interface BadgeProps extends React.HTMLAttributes<HTMLSpanElement> {
  variant?:
    | "default"
    | "accent"
    | "positive"
    | "negative"
    | "warning"
    | "info"
    | "outline"
    | "league";
  league?: SportFilter;
  size?: "xs" | "sm" | "md";
  mono?: boolean;
  icon?: React.ReactNode;
}

const BADGE_SIZE_CLASSES: Record<NonNullable<BadgeProps["size"]>, string> = {
  xs: "px-1.5 py-0.5 text-[10px] gap-1",
  sm: "px-2 py-0.5 text-[11px] gap-1.5",
  md: "px-2.5 py-1 text-xs gap-1.5",
};

const BADGE_VARIANT_CLASSES: Record<
  Exclude<NonNullable<BadgeProps["variant"]>, "league">,
  string
> = {
  default:
    "bg-[var(--bg-elevated)] text-[var(--text-secondary)] border-[var(--border-hairline)]",
  accent:
    "bg-[var(--accent-soft)] text-[var(--accent-primary)] border-[var(--accent-border)]",
  positive:
    "bg-emerald-500/12 text-emerald-400 border-emerald-500/30",
  negative:
    "bg-rose-500/12 text-rose-400 border-rose-500/30",
  warning:
    "bg-amber-500/12 text-amber-400 border-amber-500/30",
  info:
    "bg-sky-500/12 text-sky-400 border-sky-500/30",
  outline:
    "bg-transparent text-[var(--text-secondary)] border-[var(--border-strong)]",
};

export function Badge({
  variant = "default",
  league,
  size = "sm",
  mono = true,
  icon,
  className,
  style,
  children,
  ...rest
}: BadgeProps) {
  const leagueMeta = variant === "league" && league ? SPORT_META[league] : null;

  return (
    <span
      className={cn(
        "inline-flex items-center whitespace-nowrap rounded-md border font-medium leading-none tracking-wide",
        mono && "font-mono tabular-nums",
        BADGE_SIZE_CLASSES[size],
        variant !== "league" && BADGE_VARIANT_CLASSES[variant],
        className
      )}
      style={
        leagueMeta
          ? {
              backgroundColor: `rgba(${leagueMeta.primaryRgb}, 0.12)`,
              borderColor: `rgba(${leagueMeta.primaryRgb}, 0.34)`,
              color: leagueMeta.primary,
              ...style,
            }
          : style
      }
      {...rest}
    >
      {icon && <span className="inline-flex shrink-0 items-center">{icon}</span>}
      {children}
    </span>
  );
}

/* ==========================================================================
   5. Button — Tactile GPU-Composited Action Control
   ========================================================================== */

type NativeButtonProps = Omit<
  React.ButtonHTMLAttributes<HTMLButtonElement>,
  "onDrag" | "onDragStart" | "onDragEnd" | "onAnimationStart"
>;

export interface ButtonProps extends NativeButtonProps {
  variant?: "primary" | "secondary" | "ghost" | "danger" | "subtle";
  size?: "xs" | "sm" | "md" | "lg";
  loading?: boolean;
  leftIcon?: React.ReactNode;
  rightIcon?: React.ReactNode;
  fullWidth?: boolean;
}

const BUTTON_SIZE_CLASSES: Record<NonNullable<ButtonProps["size"]>, string> = {
  xs: "h-7 px-2.5 text-[11px] gap-1.5 rounded-md",
  sm: "h-8 px-3 text-xs gap-1.5 rounded-lg",
  md: "h-10 px-4 text-sm gap-2 rounded-lg",
  lg: "h-11 px-5 text-sm gap-2 rounded-xl",
};

const BUTTON_VARIANT_CLASSES: Record<
  NonNullable<ButtonProps["variant"]>,
  string
> = {
  primary:
    "bg-[var(--accent-primary)] text-[#06080D] font-semibold border border-transparent hover:brightness-110 shadow-[0_6px_22px_-8px_rgba(var(--accent-primary-rgb),0.6)]",
  secondary:
    "bg-[var(--bg-elevated)] text-[var(--text-primary)] font-medium border border-[var(--border-strong)] hover:border-white/25 hover:bg-[#1b2233]",
  subtle:
    "bg-[var(--accent-soft)] text-[var(--accent-primary)] font-medium border border-[var(--accent-border)] hover:brightness-110",
  ghost:
    "bg-transparent text-[var(--text-secondary)] font-medium border border-transparent hover:text-[var(--text-primary)] hover:bg-white/[0.05]",
  danger:
    "bg-rose-500/14 text-rose-300 font-medium border border-rose-500/35 hover:bg-rose-500/22",
};

export function Button({
  variant = "secondary",
  size = "md",
  loading = false,
  leftIcon,
  rightIcon,
  fullWidth = false,
  disabled,
  className,
  children,
  type = "button",
  ...rest
}: ButtonProps) {
  const isDisabled = Boolean(disabled || loading);

  return (
    <m.button
      type={type}
      disabled={isDisabled}
      whileTap={isDisabled ? undefined : { scale: 0.975 }}
      transition={{ duration: 0.12 }}
      className={cn(
        "telemetry-focus inline-flex shrink-0 select-none items-center justify-center whitespace-nowrap transition-[background-color,border-color,color,filter,opacity] duration-150",
        BUTTON_SIZE_CLASSES[size],
        BUTTON_VARIANT_CLASSES[variant],
        fullWidth && "w-full",
        isDisabled && "cursor-not-allowed opacity-45",
        className
      )}
      {...rest}
    >
      {loading ? (
        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
      ) : (
        leftIcon && <span className="inline-flex shrink-0">{leftIcon}</span>
      )}
      <span>{children}</span>
      {!loading && rightIcon && (
        <span className="inline-flex shrink-0">{rightIcon}</span>
      )}
    </m.button>
  );
}

/* ==========================================================================
   6. Sparkline — D3 Monotone Curve & Area Micro-Chart
   ========================================================================== */

export interface SparklineProps {
  data: readonly SparklinePoint[] | readonly number[];
  width?: number;
  height?: number;
  color?: string;
  baselineValue?: number | null;
  showArea?: boolean;
  showLatestDot?: boolean;
  interactive?: boolean;
  animate?: boolean;
  className?: string;
  ariaLabel?: string;
}

interface NormalizedSparkPoint {
  index: number;
  label: string;
  value: number;
  isLatest: boolean;
}

function normalizeSparklineData(
  data: readonly SparklinePoint[] | readonly number[]
): NormalizedSparkPoint[] {
  return data.map((item, idx) => {
    if (typeof item === "number") {
      return {
        index: idx,
        label: `Pt ${idx + 1}`,
        value: Number.isFinite(item) ? item : 0,
        isLatest: idx === data.length - 1,
      };
    }
    return {
      index: idx,
      label: item.label,
      value: Number.isFinite(item.value) ? item.value : 0,
      isLatest: item.is_latest,
    };
  });
}

export function Sparkline({
  data,
  width = 180,
  height = 46,
  color = "var(--accent-primary)",
  baselineValue = null,
  showArea = true,
  showLatestDot = true,
  interactive = false,
  animate = true,
  className,
  ariaLabel = "Recent trend sparkline",
}: SparklineProps) {
  const gradientId = useId().replace(/:/g, "");
  const prefersReducedMotion = useReducedMotion();
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const points = useMemo(() => normalizeSparklineData(data), [data]);

  const geometry = useMemo(() => {
    if (points.length === 0) return null;

    const padX = 5;
    const padY = 6;
    const values = points.map((p) => p.value);
    if (baselineValue !== null && Number.isFinite(baselineValue)) {
      values.push(baselineValue);
    }

    let minVal = Math.min(...values);
    let maxVal = Math.max(...values);
    if (Math.abs(maxVal - minVal) < 1e-6) {
      minVal -= 1;
      maxVal += 1;
    }

    const xScale = scaleLinear()
      .domain([0, Math.max(points.length - 1, 1)])
      .range([padX, width - padX]);

    const yScale = scaleLinear()
      .domain([minVal, maxVal])
      .range([height - padY, padY]);

    const lineGen = d3Line<NormalizedSparkPoint>()
      .x((d) => xScale(d.index))
      .y((d) => yScale(d.value))
      .curve(curveMonotoneX);

    const areaGen = d3Area<NormalizedSparkPoint>()
      .x((d) => xScale(d.index))
      .y0(height - 2)
      .y1((d) => yScale(d.value))
      .curve(curveMonotoneX);

    const coords = points.map((p) => ({
      ...p,
      cx: xScale(p.index),
      cy: yScale(p.value),
    }));

    const latest =
      coords.find((c) => c.isLatest) ?? coords[coords.length - 1] ?? null;

    return {
      linePath: lineGen(points) ?? "",
      areaPath: areaGen(points) ?? "",
      coords,
      latest,
      baselineY:
        baselineValue !== null && Number.isFinite(baselineValue)
          ? yScale(baselineValue)
          : null,
    };
  }, [points, width, height, baselineValue]);

  if (!geometry) {
    return (
      <div
        className={cn(
          "flex items-center justify-center rounded border border-[var(--border-subtle)] bg-[var(--bg-inset)] font-mono text-[10px] text-[var(--text-muted)]",
          className
        )}
        style={{ width, height }}
      >
        NO DATA
      </div>
    );
  }

  const activePoint =
    hoveredIdx !== null ? geometry.coords[hoveredIdx] ?? geometry.latest : geometry.latest;

  return (
    <div className={cn("relative inline-flex flex-col", className)}>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        width="100%"
        height={height}
        role="img"
        aria-label={ariaLabel}
        className="block overflow-visible"
        onMouseLeave={interactive ? () => setHoveredIdx(null) : undefined}
      >
        <defs>
          <linearGradient id={`spark-${gradientId}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity="0.28" />
            <stop offset="100%" stopColor={color} stopOpacity="0.01" />
          </linearGradient>
        </defs>

        {geometry.baselineY !== null && (
          <line
            x1={4}
            x2={width - 4}
            y1={geometry.baselineY}
            y2={geometry.baselineY}
            stroke="rgba(255,255,255,0.22)"
            strokeWidth={1}
            strokeDasharray="3 3"
          />
        )}

        {showArea && geometry.areaPath && (
          <path d={geometry.areaPath} fill={`url(#spark-${gradientId})`} />
        )}

        {geometry.linePath && (
          <m.path
            d={geometry.linePath}
            fill="none"
            stroke={color}
            strokeWidth={1.85}
            strokeLinecap="round"
            strokeLinejoin="round"
            initial={
              animate && !prefersReducedMotion
                ? { pathLength: 0, opacity: 0.4 }
                : false
            }
            animate={{ pathLength: 1, opacity: 1 }}
            transition={{ duration: 0.55, ease: [0.22, 1, 0.36, 1] }}
          />
        )}

        {showLatestDot && activePoint && (
          <g>
            <circle
              cx={activePoint.cx}
              cy={activePoint.cy}
              r={5.5}
              fill={color}
              opacity={0.22}
            />
            <circle
              cx={activePoint.cx}
              cy={activePoint.cy}
              r={2.75}
              fill={color}
              stroke="#06080D"
              strokeWidth={1.25}
            />
          </g>
        )}

        {interactive &&
          geometry.coords.map((pt) => (
            <rect
              key={`${pt.index}-${pt.label}`}
              x={Math.max(0, pt.cx - width / Math.max(points.length * 2, 2))}
              y={0}
              width={width / Math.max(points.length, 1)}
              height={height}
              fill="transparent"
              className="cursor-crosshair"
              onMouseEnter={() => setHoveredIdx(pt.index)}
            />
          ))}
      </svg>

      {interactive && hoveredIdx !== null && activePoint && (
        <div className="pointer-events-none absolute -top-6 right-0 rounded border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-[var(--text-primary)] shadow-md">
          {activePoint.label}: {activePoint.value.toFixed(1)}
        </div>
      )}
    </div>
  );
}

/* ==========================================================================
   7. TugDaddyBets Proprietary Quant Badges
      - WeatherGaugeBadge
      - ConvictionBadge
      - ModelModeToggle
   ========================================================================== */

export interface WeatherGaugeBadgeProps {
  telemetry?: GameWeatherTelemetry | null;
  /** League context — strictly hides weather badges on indoor leagues (NBA, NHL). */
  leagueId?: LeagueId | SportFilter | null;
  /** Optional stadium/venue name for dome/indoor venue detection. */
  venue?: string | null;
  /** Optional matchup label (e.g. "KC @ DET") to suppress indoor dome home teams. */
  matchupLabel?: string | null;
  /** Optional explicit home team abbreviation for dome suppression. */
  homeTeamAbbr?: string | null;
  /** Standalone 0-100 risk score fallback when full GameWeatherTelemetry is unavailable. */
  riskScore?: number;
  severity?: WeatherSeverity;
  compact?: boolean;
  showTooltip?: boolean;
  className?: string;
}

function getWeatherIcon(severity: WeatherSeverity) {
  switch (severity) {
    case "dome":
      return <ShieldCheck className="h-3 w-3" aria-hidden="true" />;
    case "ideal":
    case "low":
      return <Sun className="h-3 w-3" aria-hidden="true" />;
    case "moderate":
      return <Wind className="h-3 w-3" aria-hidden="true" />;
    case "high":
    case "severe":
      return <CloudRain className="h-3 w-3" aria-hidden="true" />;
  }
}

export function WeatherGaugeBadge({
  telemetry,
  leagueId,
  venue,
  matchupLabel,
  homeTeamAbbr,
  riskScore: propRiskScore,
  severity: propSeverity,
  compact = false,
  showTooltip = true,
  className,
}: WeatherGaugeBadgeProps) {
  const [open, setOpen] = useState(false);
  const prefersReducedMotion = useReducedMotion();

  if (
    !isOutdoorWeatherEligible(
      leagueId,
      telemetry,
      venue,
      propSeverity,
      matchupLabel,
      homeTeamAbbr
    )
  ) {
    return null;
  }

  const rawScore = telemetry?.risk_score ?? propRiskScore ?? 0;
  if (!telemetry && rawScore <= 0) {
    return null;
  }
  const clampedScore = Math.max(0, Math.min(100, Math.round(rawScore)));
  const severity: WeatherSeverity =
    telemetry?.severity ??
    propSeverity ??
    deriveWeatherSeverity(clampedScore, telemetry?.roof_type);

  if (severity === "dome") {
    return null;
  }

  const meta = WEATHER_SEVERITY_META[severity];
  // Semicircle geometry: center (32, 30), radius 22, sweep from -90deg (left) to +90deg (right)
  const needleAngle = -90 + (clampedScore / 100) * 180;
  const radius = 22;
  const arcCircumference = Math.PI * radius;
  const activeLength = (clampedScore / 100) * arcCircumference;

  return (
    <div
      data-testid="weather-gauge-badge"
      className={cn("relative inline-flex items-center", className)}
      onMouseEnter={() => showTooltip && setOpen(true)}
      onMouseLeave={() => setOpen(false)}
    >
      <button
        type="button"
        onFocus={() => showTooltip && setOpen(true)}
        onBlur={() => setOpen(false)}
        aria-label={`Weather script risk ${clampedScore} out of 100, ${meta.label}`}
        className={cn(
          "telemetry-focus inline-flex items-center rounded-md border text-left transition-colors duration-150",
          compact ? "gap-1.5 px-2 py-0.5" : "gap-2 rounded-lg px-2.5 py-1.5"
        )}
        style={
          compact
            ? {
                backgroundColor: "rgba(9, 10, 13, 0.86)",
                borderColor: "rgba(255, 255, 255, 0.22)",
              }
            : {
                backgroundColor: meta.bgTint,
                borderColor: meta.borderTint,
              }
        }
      >
        {/* Animated Semicircular 0-100 Weather Gauge (full mode) */}
        {!compact && (
          <svg
            viewBox="0 0 64 36"
            width={46}
            height={26}
            aria-hidden="true"
            className="shrink-0 overflow-visible"
          >
            {/* Base background track */}
            <path
              d="M 10 30 A 22 22 0 0 1 54 30"
              fill="none"
              stroke="rgba(255,255,255,0.12)"
              strokeWidth={4.5}
              strokeLinecap="round"
            />
            {/* Active risk fill arc */}
            <m.path
              d="M 10 30 A 22 22 0 0 1 54 30"
              fill="none"
              stroke={meta.color}
              strokeWidth={4.5}
              strokeLinecap="round"
              strokeDasharray={arcCircumference}
              initial={
                prefersReducedMotion
                  ? { strokeDashoffset: arcCircumference - activeLength }
                  : { strokeDashoffset: arcCircumference }
              }
              animate={{ strokeDashoffset: arcCircumference - activeLength }}
              transition={{ type: "spring", stiffness: 120, damping: 20 }}
            />
            {/* Rotating telemetry needle (translated pivot for cross-browser SVG accuracy) */}
            <g transform="translate(32, 30)">
              <m.g
                style={{ transformOrigin: "0px 0px" }}
                initial={
                  prefersReducedMotion
                    ? { rotate: needleAngle }
                    : { rotate: -90 }
                }
                animate={{ rotate: needleAngle }}
                transition={{ type: "spring", stiffness: 140, damping: 18 }}
              >
                <line
                  x1={0}
                  y1={0}
                  x2={0}
                  y2={-19}
                  stroke="#F3F5F8"
                  strokeWidth={1.75}
                  strokeLinecap="round"
                />
              </m.g>
            </g>
            <circle cx={32} cy={30} r={2.8} fill={meta.color} />
            <circle cx={32} cy={30} r={1.2} fill="#06080D" />
          </svg>
        )}

        <div className="flex flex-col leading-tight">
          <div className="flex items-center gap-1">
            <span style={{ color: meta.color }}>{getWeatherIcon(severity)}</span>
            {compact && (
              <span className="font-mono text-[9px] font-bold uppercase tracking-wider text-zinc-300">
                WX
              </span>
            )}
            <span
              className="font-mono text-xs font-bold tabular-nums"
              style={{ color: meta.color }}
            >
              {clampedScore}
            </span>
            {!compact && (
              <span className="font-mono text-[10px] text-[var(--text-muted)]">
                /100
              </span>
            )}
          </div>
          {!compact && (
            <span className="font-mono text-[10px] uppercase tracking-wider text-[var(--text-secondary)]">
              {telemetry
                ? `${Math.round(telemetry.wind_mph)}mph · ${Math.round(telemetry.temp_f)}°F`
                : meta.label}
            </span>
          )}
        </div>
      </button>

      {/* Callout Telemetry Tooltip */}
      <AnimatePresence>
        {open && showTooltip && (
          <m.div
            role="tooltip"
            initial={{ opacity: 0, y: 6, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 4, scale: 0.98 }}
            transition={{ duration: 0.16 }}
            className="pointer-events-none absolute bottom-full left-1/2 z-50 mb-2 w-64 -translate-x-1/2 rounded-xl border border-[var(--border-strong)] bg-[#0E131D]/95 p-3 shadow-2xl backdrop-blur-md"
          >
            <div className="flex items-center justify-between gap-2 border-b border-[var(--border-hairline)] pb-2">
              <span className="font-mono text-[10px] font-semibold uppercase tracking-widest text-[var(--text-muted)]">
                Weather Script Risk
              </span>
              <span
                className="font-mono text-xs font-bold tabular-nums"
                style={{ color: meta.color }}
              >
                {clampedScore}/100 · {meta.label}
              </span>
            </div>

            {telemetry ? (
              <div className="mt-2 space-y-2">
                <div className="grid grid-cols-3 gap-1.5 font-mono text-[11px] tabular-nums">
                  <div className="rounded bg-[var(--bg-inset)] px-2 py-1">
                    <div className="text-[9px] text-[var(--text-muted)]">TEMP</div>
                    <div className="text-[var(--text-primary)]">
                      {Math.round(telemetry.temp_f)}°F
                    </div>
                  </div>
                  <div className="rounded bg-[var(--bg-inset)] px-2 py-1">
                    <div className="text-[9px] text-[var(--text-muted)]">WIND</div>
                    <div className="text-[var(--text-primary)]">
                      {Math.round(telemetry.wind_mph)}/{Math.round(telemetry.gust_mph)}
                    </div>
                  </div>
                  <div className="rounded bg-[var(--bg-inset)] px-2 py-1">
                    <div className="text-[9px] text-[var(--text-muted)]">PRECIP</div>
                    <div className="text-[var(--text-primary)]">
                      {Math.round(telemetry.precip_pct)}%
                    </div>
                  </div>
                </div>

                <p className="text-xs leading-snug text-[var(--text-secondary)]">
                  {telemetry.script_callout || telemetry.condition}
                </p>

                <div className="flex items-center justify-between border-t border-[var(--border-hairline)] pt-2 font-mono text-[10px] tabular-nums text-[var(--text-secondary)]">
                  <span>Pass {formatPct(telemetry.pass_volume_delta_pct, 1, true)}</span>
                  <span>Rush {formatPct(telemetry.rush_volume_delta_pct, 1, true)}</span>
                  <span>Short {formatPct(telemetry.short_target_boost_pct, 1, true)}</span>
                </div>
              </div>
            ) : (
              <p className="mt-2 text-xs leading-snug text-[var(--text-secondary)]">
                {clampedScore >= 60
                  ? "Elevated wind/precipitation risk altering passing efficiency and script volume."
                  : "Standard outdoor conditions with minimal expected game-script distortion."}
              </p>
            )}
          </m.div>
        )}
      </AnimatePresence>
    </div>
  );
}

/* ---------- ConvictionBadge ---------- */

export interface ConvictionBadgeProps {
  score: number;
  tier: ConvictionTier;
  guardrailBadge?: string | null;
  showGuardrail?: boolean;
  size?: "sm" | "md";
  className?: string;
}

function getConvictionIcon(tier: ConvictionTier) {
  switch (tier) {
    case "ELITE_ALPHA":
      return <Crown className="h-3 w-3" aria-hidden="true" />;
    case "HIGH_CONVICTION":
      return <Flame className="h-3 w-3" aria-hidden="true" />;
    case "VALUE_EDGE":
      return <Zap className="h-3 w-3" aria-hidden="true" />;
    case "LONGSHOT_SPRINKLE":
      return <Sparkles className="h-3 w-3" aria-hidden="true" />;
  }
}

export function ConvictionBadge({
  score,
  tier,
  guardrailBadge,
  showGuardrail = Boolean(guardrailBadge),
  size = "md",
  className,
}: ConvictionBadgeProps) {
  const clampedScore = Math.max(0, Math.min(100, Math.round(score)));
  const meta = CONVICTION_META[tier];
  const segments = 5;
  const filledSegments = Math.max(1, Math.round((clampedScore / 100) * segments));

  return (
    <div
      data-testid="conviction-badge"
      className={cn("inline-flex flex-wrap items-center gap-1.5", className)}
    >
      <span
        className={cn(
          "inline-flex items-center gap-2 rounded-lg border font-mono font-semibold tracking-wide",
          size === "sm" ? "px-2 py-0.5 text-[10px]" : "px-2.5 py-1 text-[11px]"
        )}
        style={{
          backgroundColor: meta.bgTint,
          borderColor: meta.borderTint,
          color: meta.color,
        }}
        title={meta.description}
      >
        <span className="inline-flex items-center gap-1">
          {getConvictionIcon(tier)}
          <span>{meta.shortLabel}</span>
        </span>

        {/* 5-bar micro conviction meter */}
        <span
          aria-hidden="true"
          className="inline-flex items-end gap-[2px]"
        >
          {Array.from({ length: segments }).map((_, i) => (
            <span
              key={i}
              className="w-[3px] rounded-full transition-opacity"
              style={{
                height: `${7 + i * 1.5}px`,
                backgroundColor: meta.color,
                opacity: i < filledSegments ? 1 : 0.22,
              }}
            />
          ))}
        </span>

        <span className="tabular-nums font-bold">{clampedScore}</span>
      </span>

      {showGuardrail && (
        <span
          data-testid="guardrail-chip"
          className={cn(
            "inline-flex items-center gap-1 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-inset)] font-mono uppercase tracking-wider text-[var(--text-secondary)]",
            size === "sm" ? "px-1.5 py-0.5 text-[9px]" : "px-2 py-1 text-[10px]"
          )}
        >
          <ShieldCheck
            className="h-3 w-3 text-[var(--signal-positive)]"
            aria-hidden="true"
          />
          <span>{guardrailBadge || BRAND.guardrailSummary}</span>
        </span>
      )}
    </div>
  );
}

/* ---------- ModelModeToggle ---------- */

export interface ModelModeToggleProps {
  value: ModelMode;
  onChange: (mode: ModelMode) => void;
  disabled?: boolean;
  size?: "sm" | "md";
  showDescription?: boolean;
  layoutId?: string;
  className?: string;
}

const MODEL_MODES: ReadonlyArray<{
  id: ModelMode;
  code: string;
  label: string;
  detail: string;
}> = [
  {
    id: "adj",
    code: "ADJ",
    label: "Calibrated",
    detail: "Weibull survival + Power De-Vig + Empirical Bayes shrinkage",
  },
  {
    id: "raw",
    code: "RAW",
    label: "Unshrunk",
    detail: "Raw unadjusted model projection without shrinkage or hazard",
  },
] as const;

export function ModelModeToggle({
  value,
  onChange,
  disabled = false,
  size = "md",
  showDescription = false,
  layoutId = "model-mode-pill",
  className,
}: ModelModeToggleProps) {
  const activeDetail =
    MODEL_MODES.find((item) => item.id === value)?.detail ?? "";

  return (
    <div className={cn("inline-flex flex-col gap-1.5", className)}>
      <div
        role="radiogroup"
        aria-label="Quant model calibration mode"
        className={cn(
          "inline-flex items-center rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-inset)] p-0.5",
          disabled && "opacity-50"
        )}
      >
        <span
          aria-hidden="true"
          className="inline-flex items-center pl-2 pr-1 text-[var(--text-muted)]"
        >
          <SlidersHorizontal className="h-3 w-3" />
        </span>
        {MODEL_MODES.map((option) => {
          const isSelected = value === option.id;
          return (
            <button
              key={option.id}
              type="button"
              role="radio"
              aria-checked={isSelected}
              disabled={disabled}
              data-testid={`model-mode-${option.id}`}
              title={option.detail}
              onClick={() => onChange(option.id)}
              className={cn(
                "telemetry-focus relative inline-flex items-center gap-1.5 rounded-md font-mono font-semibold tracking-wider transition-colors duration-150",
                size === "sm"
                  ? "px-2 py-1 text-[10px]"
                  : "px-2.5 py-1.5 text-[11px]",
                isSelected
                  ? "text-[var(--text-primary)]"
                  : "text-[var(--text-muted)] hover:text-[var(--text-secondary)]"
              )}
            >
              {isSelected && (
                <m.span
                  layoutId={layoutId}
                  transition={{ type: "spring", stiffness: 440, damping: 32 }}
                  className="absolute inset-0 rounded-md border border-[var(--accent-border)] bg-[var(--accent-soft)]"
                />
              )}
              <span className="relative z-[1]">{option.code}</span>
              <span
                className={cn(
                  "relative z-[1] font-sans font-normal tracking-normal",
                  isSelected
                    ? "text-[var(--text-secondary)]"
                    : "text-[var(--text-muted)]"
                )}
              >
                {option.label}
              </span>
            </button>
          );
        })}
      </div>

      {showDescription && (
        <p className="font-mono text-[10px] text-[var(--text-muted)]">
          {activeDetail}
        </p>
      )}
    </div>
  );
}

/* ==========================================================================
   8. TeamMonogramBadge — Editorial Player Monogram + Team Crest Stamp
      Renders sharp v2.0.0 monogram chips (e.g. "JG DET", "JC CIN") tuned to
      the 124-team editorial palette with WCAG AA guaranteed contrast.
   ========================================================================== */

export interface TeamMonogramBadgeProps {
  playerName?: string | null;
  teamAbbr?: string | null;
  leagueId?: LeagueId | SportFilter | null;
  size?: "xs" | "sm" | "md";
  inverted?: boolean;
  className?: string;
}

export function TeamMonogramBadge({
  playerName,
  teamAbbr,
  leagueId,
  size = "sm",
  inverted = false,
  className,
}: TeamMonogramBadgeProps) {
  const palette = getTeamPalette(teamAbbr, leagueId);
  const monogram = playerName ? getPlayerMonogram(playerName) : palette.abbr;
  const displayTeam = (teamAbbr ?? palette.abbr).toUpperCase();

  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center overflow-hidden rounded-[4px] border font-mono font-bold uppercase tracking-wider leading-none",
        size === "xs"
          ? "text-[10px]"
          : size === "md"
            ? "text-xs"
            : "text-[11px]",
        className
      )}
      style={{
        borderColor: inverted
          ? "rgba(255, 255, 255, 0.32)"
          : "rgba(12, 12, 16, 0.28)",
      }}
    >
      <span
        className={cn(
          "inline-flex items-center justify-center font-display font-extrabold tracking-wide",
          size === "xs"
            ? "px-1.5 py-0.5 text-[11px]"
            : size === "md"
              ? "px-2 py-1 text-sm"
              : "px-1.5 py-0.5 text-xs"
        )}
        style={{
          backgroundColor: inverted ? "rgba(0, 0, 0, 0.34)" : palette.stubBg,
          color: inverted ? "#F7F5EF" : palette.textOnStub,
        }}
      >
        {monogram}
      </span>
      {playerName && (
        <span
          className={cn(
            "inline-flex items-center border-l",
            size === "xs"
              ? "px-1.5 py-0.5 text-[10px]"
              : size === "md"
                ? "px-2 py-1 text-[11px]"
                : "px-1.5 py-0.5 text-[10px]"
          )}
          style={{
            borderColor: inverted
              ? "rgba(255, 255, 255, 0.24)"
              : "rgba(12, 12, 16, 0.16)",
            backgroundColor: inverted ? "rgba(255, 255, 255, 0.12)" : "#0C0C10",
            color: inverted ? "#F7F5EF" : palette.secondary,
          }}
        >
          {displayTeam}
        </span>
      )}
    </span>
  );
}

