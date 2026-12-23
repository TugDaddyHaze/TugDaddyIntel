"use client";

import { useCallback, useEffect, useState } from "react";
import type { SwipeCard } from "@contracts/types";

const REFRESH_EVENT = "tdb:data-refreshed";
const SAVED_CARDS_KEY = "tdb:saved-swipe-cards:v2";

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
