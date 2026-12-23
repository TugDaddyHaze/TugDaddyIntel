"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { LazyMotion, MotionConfig, domMax } from "motion/react";
import type { SportFilter } from "@contracts/types";
import {
  SPORT_META,
  SPORT_ORDER,
  cn,
  type SportMeta,
  type SportPalette,
} from "./brand";

export interface SportThemeContextValue {
  sport: SportFilter;
  setSport: (sport: SportFilter) => void;
  meta: SportMeta;
  palette: SportPalette;
  allSports: readonly SportMeta[];
}

const DEFAULT_META = SPORT_META.all;
const ALL_SPORT_METAS: readonly SportMeta[] = SPORT_ORDER.map(
  (id) => SPORT_META[id]
);

const SportThemeContext = createContext<SportThemeContextValue>({
  sport: "all",
  setSport: () => {
    // No-op fallback when consumed outside SportThemeProvider.
  },
  meta: DEFAULT_META,
  palette: {
    primary: DEFAULT_META.primary,
    secondary: DEFAULT_META.secondary,
    primaryRgb: DEFAULT_META.primaryRgb,
    secondaryRgb: DEFAULT_META.secondaryRgb,
    surfaceTint: DEFAULT_META.surfaceTint,
  },
  allSports: ALL_SPORT_METAS,
});

function isValidSportFilter(value: string | null): value is SportFilter {
  return (
    value === "all" ||
    value === "nfl" ||
    value === "nba" ||
    value === "mlb" ||
    value === "nhl"
  );
}

export interface SportThemeProviderProps {
  children: React.ReactNode;
  initialSport?: SportFilter;
  /** Optional controlled active sport value. */
  sport?: SportFilter;
  /** Callback invoked when the active sport changes. */
  onSportChange?: (sport: SportFilter) => void;
  /** Mirrors `data-sport` onto `document.documentElement` for global portals & blooms. */
  syncDocumentAttribute?: boolean;
  /** Optional localStorage key for persisting active sport across sessions. Pass null to disable. */
  storageKey?: string | null;
  className?: string;
}

export function SportThemeProvider({
  children,
  initialSport = "all",
  sport: controlledSport,
  onSportChange,
  syncDocumentAttribute = true,
  storageKey = "tugdaddybets-sport",
  className,
}: SportThemeProviderProps) {
  const [internalSport, setInternalSport] = useState<SportFilter>(initialSport);
  const activeSport = controlledSport ?? internalSport;

  useEffect(() => {
    if (controlledSport !== undefined || !storageKey) return;
    try {
      const stored = window.localStorage.getItem(storageKey);
      if (isValidSportFilter(stored)) {
        setInternalSport(stored);
      }
    } catch {
      // Ignore storage errors in sandboxed/private browsing contexts.
    }
  }, [controlledSport, storageKey]);

  useEffect(() => {
    if (!syncDocumentAttribute || typeof document === "undefined") return;
    document.documentElement.setAttribute("data-sport", activeSport);
  }, [activeSport, syncDocumentAttribute]);

  const setSport = useCallback(
    (next: SportFilter) => {
      if (controlledSport === undefined) {
        setInternalSport(next);
      }
      if (storageKey) {
        try {
          window.localStorage.setItem(storageKey, next);
        } catch {
          // Ignore storage quota or security restrictions.
        }
      }
      onSportChange?.(next);
    },
    [controlledSport, onSportChange, storageKey]
  );

  const contextValue = useMemo<SportThemeContextValue>(() => {
    const meta = SPORT_META[activeSport];
    return {
      sport: activeSport,
      setSport,
      meta,
      palette: {
        primary: meta.primary,
        secondary: meta.secondary,
        primaryRgb: meta.primaryRgb,
        secondaryRgb: meta.secondaryRgb,
        surfaceTint: meta.surfaceTint,
      },
      allSports: ALL_SPORT_METAS,
    };
  }, [activeSport, setSport]);

  return (
    <LazyMotion features={domMax}>
      <MotionConfig
        reducedMotion="user"
        transition={{ duration: 0.3, ease: [0.22, 1, 0.36, 1] }}
      >
        <SportThemeContext.Provider value={contextValue}>
          <div
            data-sport={activeSport}
            className={cn(
              "obsidian-canvas relative min-h-screen",
              className
            )}
          >
            {children}
          </div>
        </SportThemeContext.Provider>
      </MotionConfig>
    </LazyMotion>
  );
}

export function useSportTheme(): SportThemeContextValue {
  return useContext(SportThemeContext);
}
