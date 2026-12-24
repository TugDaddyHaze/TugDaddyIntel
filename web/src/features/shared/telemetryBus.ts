"use client";

import { useCallback, useEffect, useState } from "react";
import type { SwipeCard } from "@contracts/types";

const REFRESH_EVENT = "tdb:data-refreshed";
const BANKROLL_CONFIG_EVENT = "tdi:bankroll-config-changed";
const SAVED_CARDS_KEY = "tdb:saved-swipe-cards:v2";
const BANKROLL_CONFIG_KEY = "tdi:bankroll-config:v3";

export const MIN_BANKROLL = 50;
export const MAX_BANKROLL = 25000;
export const DEFAULT_BANKROLL = 100;
export const MIN_UNIT_DOLLARS = 5;
export const DEFAULT_UNIT_DOLLARS = 10;

export const BANKROLL_PRESETS = [50, 100, 250, 500, 1000, 5000] as const;
export const UNIT_DOLLAR_PRESETS = [5, 10, 25, 50, 100] as const;
export type UnitDollarPreset = (typeof UNIT_DOLLAR_PRESETS)[number];
export type SizingMode = "fixed" | "auto_pct";

export interface BankrollConfig {
  bankroll: number;
  sizingMode: SizingMode;
  fixedUnit: number;
}

const DEFAULT_CONFIG: BankrollConfig = {
  bankroll: DEFAULT_BANKROLL,
  sizingMode: "fixed",
  fixedUnit: DEFAULT_UNIT_DOLLARS,
};

function sanitizeConfig(raw: Partial<BankrollConfig>): BankrollConfig {
  const bankrollNum = Number(raw.bankroll);
  const bankroll = Number.isFinite(bankrollNum)
    ? Math.max(MIN_BANKROLL, Math.min(MAX_BANKROLL, Math.round(bankrollNum)))
    : DEFAULT_BANKROLL;

  const sizingMode: SizingMode = raw.sizingMode === "auto_pct" ? "auto_pct" : "fixed";

  const unitNum = Number(raw.fixedUnit);
  const fixedUnit = Number.isFinite(unitNum)
    ? Math.max(MIN_UNIT_DOLLARS, Math.min(bankroll, Math.round(unitNum)))
    : Math.min(bankroll, DEFAULT_UNIT_DOLLARS);

  return { bankroll, sizingMode, fixedUnit };
}

/** Map bankroll ($50..$25,000) to logarithmic slider position (0..100). */
export function bankrollToLogSlider(bankroll: number): number {
  const clamped = Math.max(MIN_BANKROLL, Math.min(MAX_BANKROLL, bankroll));
  const lo = Math.log(MIN_BANKROLL);
  const hi = Math.log(MAX_BANKROLL);
  return Math.round(((Math.log(clamped) - lo) / (hi - lo)) * 100);
}

/** Map logarithmic slider position (0..100) back to a clean stepped dollar bankroll ($50..$25,000). */
export function logSliderToBankroll(pos: number): number {
  const t = Math.max(0, Math.min(100, pos)) / 100;
  const raw = Math.exp(Math.log(MIN_BANKROLL) + t * (Math.log(MAX_BANKROLL) - Math.log(MIN_BANKROLL)));
  if (raw <= 250) return Math.max(MIN_BANKROLL, Math.round(raw / 5) * 5);
  if (raw <= 1000) return Math.round(raw / 25) * 25;
  if (raw <= 5000) return Math.round(raw / 100) * 100;
  return Math.min(MAX_BANKROLL, Math.round(raw / 500) * 500);
}

/** Compute dollar stake for a play given its Kelly units, stake %, and user's global BankrollConfig. */
export function computePlayStakeDollars(params: {
  stakeUnits: number;
  stakePct: number;
  config: BankrollConfig;
}): number {
  const { stakeUnits, stakePct, config } = params;
  if (config.sizingMode === "auto_pct") {
    return Math.max(0, Number(((config.bankroll * Math.max(0, stakePct)) / 100).toFixed(2)));
  }
  const unitVal = Math.max(MIN_UNIT_DOLLARS, config.fixedUnit);
  const scaled = Math.max(0, stakeUnits) * unitVal;
  // Cap single wager at bankroll for safety if unit is very large relative to bankroll
  return Number(Math.min(config.bankroll, scaled).toFixed(2));
}

/** Effective dollar value of 1U under the current sizing mode. */
export function getEffectiveUnitDollars(config: BankrollConfig): number {
  if (config.sizingMode === "auto_pct") {
    return Number(Math.max(0.5, config.bankroll * 0.01).toFixed(2));
  }
  return Math.max(MIN_UNIT_DOLLARS, config.fixedUnit);
}

/** Broadcast that backend or static snapshot data was refreshed so active views reload cleanly. */
export function emitTelemetryRefresh(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(REFRESH_EVENT, { detail: { ts: Date.now() } }));
}

/** Subscribe to global data-refresh notifications triggered from OpsDrawer. */
export function useTelemetryRefreshToken(): number {
  const [token, setToken] = useState(0);

  useEffect(() => {
    const handler = () => setToken((prev) => prev + 1);
    window.addEventListener(REFRESH_EVENT, handler);
    return () => window.removeEventListener(REFRESH_EVENT, handler);
  }, []);

  return token;
}

/**
 * Shared global everyday Bankroll & Unit Sizing store ($50 min bankroll, $100 default,
 * $5 min unit, $10 default 1u, Fixed Dollar Unit vs Auto % of Bankroll) persisted in
 * localStorage and synced live across /, /deck, /quant, /portfolio, and top-bar popover.
 */
export function useBankrollConfig() {
  const [config, setConfigState] = useState<BankrollConfig>(DEFAULT_CONFIG);

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(BANKROLL_CONFIG_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<BankrollConfig>;
        setConfigState(sanitizeConfig(parsed));
      }
    } catch {
      // Ignore storage errors.
    }

    const handleSync = (event: Event) => {
      const detail = (event as CustomEvent<BankrollConfig>).detail;
      if (detail) {
        setConfigState(sanitizeConfig(detail));
      }
    };

    window.addEventListener(BANKROLL_CONFIG_EVENT, handleSync);
    return () => window.removeEventListener(BANKROLL_CONFIG_EVENT, handleSync);
  }, []);

  const updateConfig = useCallback(
    (patch: Partial<BankrollConfig> | ((prev: BankrollConfig) => Partial<BankrollConfig>)) => {
      setConfigState((prev) => {
        const nextPatch = typeof patch === "function" ? patch(prev) : patch;
        const next = sanitizeConfig({ ...prev, ...nextPatch });
        try {
          window.localStorage.setItem(BANKROLL_CONFIG_KEY, JSON.stringify(next));
        } catch {
          // Ignore quota errors.
        }
        if (typeof window !== "undefined") {
          window.dispatchEvent(new CustomEvent(BANKROLL_CONFIG_EVENT, { detail: next }));
        }
        return next;
      });
    },
    []
  );

  const setBankroll = useCallback(
    (bankroll: number) => updateConfig({ bankroll }),
    [updateConfig]
  );

  const setSizingMode = useCallback(
    (sizingMode: SizingMode) => updateConfig({ sizingMode }),
    [updateConfig]
  );

  const setFixedUnit = useCallback(
    (fixedUnit: number) => updateConfig({ fixedUnit, sizingMode: "fixed" }),
    [updateConfig]
  );

  const resetDefaults = useCallback(() => {
    updateConfig(DEFAULT_CONFIG);
  }, [updateConfig]);

  const effectiveUnitDollars = getEffectiveUnitDollars(config);

  return {
    config,
    bankroll: config.bankroll,
    sizingMode: config.sizingMode,
    fixedUnit: config.fixedUnit,
    unitDollars: effectiveUnitDollars,
    updateConfig,
    setBankroll,
    setSizingMode,
    setFixedUnit,
    resetDefaults,
  };
}

/** Backward-compatible unit-size hook backed by global useBankrollConfig(). */
export function useUnitSize() {
  const { unitDollars, fixedUnit, setFixedUnit } = useBankrollConfig();

  const cycleUnitDollars = useCallback(() => {
    const idx = UNIT_DOLLAR_PRESETS.indexOf(fixedUnit as UnitDollarPreset);
    const next = UNIT_DOLLAR_PRESETS[(idx + 1) % UNIT_DOLLAR_PRESETS.length] ?? DEFAULT_UNIT_DOLLARS;
    setFixedUnit(next);
  }, [fixedUnit, setFixedUnit]);

  return {
    unitDollars,
    setUnitDollars: setFixedUnit,
    cycleUnitDollars,
  };
}

/** LocalStorage-persisted Saved Swipe Cards store shared across Command Center and Swipe Deck Arena. */
export function useSavedSwipeCards() {
  const [savedCards, setSavedCards] = useState<SwipeCard[]>([]);

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(SAVED_CARDS_KEY);
      if (!raw) return;
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        setSavedCards(parsed as SwipeCard[]);
      }
    } catch {
      // Ignore invalid or restricted storage.
    }
  }, []);

  const persist = useCallback((next: SwipeCard[]) => {
    try {
      window.localStorage.setItem(SAVED_CARDS_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage quota errors.
    }
  }, []);

  const saveCard = useCallback(
    (card: SwipeCard) => {
      setSavedCards((prev) => {
        if (prev.some((c) => c.card_id === card.card_id)) return prev;
        const next = [card, ...prev].slice(0, 60);
        persist(next);
        return next;
      });
    },
    [persist]
  );

  const removeCard = useCallback(
    (cardId: string) => {
      setSavedCards((prev) => {
        const next = prev.filter((c) => c.card_id !== cardId);
        persist(next);
        return next;
      });
    },
    [persist]
  );

  const clearSaved = useCallback(() => {
    setSavedCards([]);
    persist([]);
  }, [persist]);

  return {
    savedCards,
    savedCardIds: new Set(savedCards.map((c) => c.card_id)),
    saveCard,
    removeCard,
    clearSaved,
  };
}
