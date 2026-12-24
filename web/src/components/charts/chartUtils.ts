"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { interpolateRgb } from "d3-interpolate";

export interface ContainerSize {
  width: number;
  height: number;
}

/**
 * Responsive ResizeObserver hook with callback ref so charts mounted
 * asynchronously (after data loads) immediately measure their real DOM width
 * instead of staying stuck on SSR fallback dimensions.
 */
export function useContainerSize<T extends HTMLElement>(
  fallbackWidth = 640,
  fallbackHeight = 340
): {
  ref: (node: T | null) => void;
  containerRef: React.RefObject<T | null>;
  width: number;
  height: number;
} {
  const containerRef = useRef<T | null>(null);
  const observerRef = useRef<ResizeObserver | null>(null);
  const [size, setSize] = useState<ContainerSize>({
    width: fallbackWidth,
    height: fallbackHeight,
  });

  const measure = useCallback((node: T) => {
    const rect = node.getBoundingClientRect();
    if (rect.width > 0) {
      setSize((prev) => {
        const nextW = Math.round(rect.width);
        const nextH = rect.height > 0 ? Math.round(rect.height) : prev.height;
        if (prev.width === nextW && prev.height === nextH) return prev;
        return { width: nextW, height: nextH };
      });
    }
  }, []);

  const ref = useCallback(
    (node: T | null) => {
      if (observerRef.current) {
        observerRef.current.disconnect();
        observerRef.current = null;
      }
      containerRef.current = node;
      if (!node) return;

      measure(node);

      if (typeof ResizeObserver !== "undefined") {
        const observer = new ResizeObserver(() => {
          measure(node);
        });
        observer.observe(node);
        observerRef.current = observer;
      }
    },
    [measure]
  );

  useEffect(() => {
    return () => {
      if (observerRef.current) {
        observerRef.current.disconnect();
        observerRef.current = null;
      }
    };
  }, []);

  return { ref, containerRef, width: size.width, height: size.height };
}

const NEG_STRONG = "#E11D48";
const NEG_MID = "#881337";
const NEUTRAL_ZERO = "#131A27";
const POS_MID = "#065F46";
const POS_STRONG = "#10B981";

const negLowInterp = interpolateRgb(NEUTRAL_ZERO, NEG_MID);
const negHighInterp = interpolateRgb(NEG_MID, NEG_STRONG);
const posLowInterp = interpolateRgb(NEUTRAL_ZERO, POS_MID);
const posHighInterp = interpolateRgb(POS_MID, POS_STRONG);

/** Diverging correlation fill color mapped continuously across [-1.0, +1.0]. */
export function getCorrelationColor(r: number, isDiagonal = false): string {
  if (isDiagonal) return "#1B2335";
  const clamped = Math.max(-1, Math.min(1, Number.isFinite(r) ? r : 0));
  if (clamped >= 0) {
    return clamped <= 0.45
      ? posLowInterp(clamped / 0.45)
      : posHighInterp((clamped - 0.45) / 0.55);
  }
  const abs = Math.abs(clamped);
  return abs <= 0.45
    ? negLowInterp(abs / 0.45)
    : negHighInterp((abs - 0.45) / 0.55);
}

/** High-contrast monospace text color for diverging correlation cells. */
export function getCorrelationTextColor(r: number, isDiagonal = false): string {
  if (isDiagonal) return "#647084";
  const abs = Math.abs(Number.isFinite(r) ? r : 0);
  if (abs >= 0.45) return "#F8FAFC";
  if (abs >= 0.18) return "#CBD5E1";
  return "#94A3B8";
}

/** Safe numeric extent with padding so degenerate/flat domains never collapse. */
export function safeDomain(
  values: readonly number[],
  padRatio = 0.08,
  explicitMin?: number | null,
  explicitMax?: number | null
): [number, number] {
  const finite = values.filter((v) => Number.isFinite(v));
  let lo = finite.length > 0 ? Math.min(...finite) : 0;
  let hi = finite.length > 0 ? Math.max(...finite) : 1;

  if (Math.abs(hi - lo) < 1e-6) {
    lo -= 1;
    hi += 1;
  } else {
    const pad = (hi - lo) * padRatio;
    lo -= pad;
    hi += pad;
  }

  return [
    explicitMin !== undefined && explicitMin !== null && Number.isFinite(explicitMin)
      ? explicitMin
      : lo,
    explicitMax !== undefined && explicitMax !== null && Number.isFinite(explicitMax)
      ? explicitMax
      : hi,
  ];
}

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function formatCompactNum(value: number): string {
  if (!Number.isFinite(value)) return "—";
  const abs = Math.abs(value);
  if (abs >= 1000) return `${(value / 1000).toFixed(1)}k`;
  if (abs >= 100 || Number.isInteger(value)) return value.toFixed(0);
  if (abs >= 10) return value.toFixed(1);
  return value.toFixed(2);
}

export const ATOMIC_ZONE_COLORS: Readonly<
  Record<"miss" | "even" | "hit" | "jackpot", { fill: string; stroke: string; label: string }>
> = {
  miss: {
    fill: "#F43F5E",
    stroke: "#FB7185",
    label: "Net Loss",
  },
  even: {
    fill: "#64748B",
    stroke: "#94A3B8",
    label: "Break-Even",
  },
  hit: {
    fill: "#10B981",
    stroke: "#34D399",
    label: "Profitable",
  },
  jackpot: {
    fill: "#EAB308",
    stroke: "#FACC15",
    label: "Tail Jackpot",
  },
} as const;
