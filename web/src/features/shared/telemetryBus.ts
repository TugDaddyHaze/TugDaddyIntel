"use client";

import { useCallback, useEffect, useState } from "react";
import type { SwipeCard } from "@contracts/types";

const REFRESH_EVENT = "tdb:data-refreshed";
const UNIT_SIZE_EVENT = "tdi:unit-size-changed";
const SAVED_CARDS_KEY = "tdb:saved-swipe-cards:v2";
const UNIT_SIZE_KEY = "tdi:unit-dollars:v2";

export const UNIT_DOLLAR_PRESETS = [25, 50, 100, 250] as const;
export type UnitDollarPreset = (typeof UNIT_DOLLAR_PRESETS)[number];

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

/** Shared global 1U dollar-value store ($25 / $50 / $100 / $250) synced across top bar & tickets. */
export function useUnitSize() {
  const [unitDollars, setUnitDollarsState] = useState<UnitDollarPreset>(100);

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(UNIT_SIZE_KEY);
      if (raw) {
        const parsed = Number(raw);
        if ((UNIT_DOLLAR_PRESETS as readonly number[]).includes(parsed)) {
          setUnitDollarsState(parsed as UnitDollarPreset);
        }
      }
    } catch {
      // Ignore storage access errors.
    }

    const handleSync = (event: Event) => {
      const detail = (event as CustomEvent<{ unitDollars: UnitDollarPreset }>).detail;
      if (detail && (UNIT_DOLLAR_PRESETS as readonly number[]).includes(detail.unitDollars)) {
        setUnitDollarsState(detail.unitDollars);
      }
    };

    window.addEventListener(UNIT_SIZE_EVENT, handleSync);
    return () => window.removeEventListener(UNIT_SIZE_EVENT, handleSync);
  }, []);

  const setUnitDollars = useCallback((next: UnitDollarPreset) => {
    setUnitDollarsState(next);
    try {
      window.localStorage.setItem(UNIT_SIZE_KEY, String(next));
    } catch {
      // Ignore quota errors.
    }
    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent(UNIT_SIZE_EVENT, { detail: { unitDollars: next } })
      );
    }
  }, []);

  const cycleUnitDollars = useCallback(() => {
    const idx = UNIT_DOLLAR_PRESETS.indexOf(unitDollars);
    const next = UNIT_DOLLAR_PRESETS[(idx + 1) % UNIT_DOLLAR_PRESETS.length] ?? 100;
    setUnitDollars(next);
  }, [setUnitDollars, unitDollars]);

  return {
    unitDollars,
    setUnitDollars,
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
