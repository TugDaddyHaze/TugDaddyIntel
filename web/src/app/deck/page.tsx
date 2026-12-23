import type { Metadata } from "next";
import { SwipeDeckArenaView } from "@/features/deck/SwipeDeckArenaView";

export const metadata: Metadata = {
  title: "Swipe Deck Arena",
  description:
    "Fact-grounded Quick Hits micro-content swipe arena with category filtering, keyboard navigation, and one-tap Quant Lab handoff.",
};

export default function SwipeDeckPage() {
  return <SwipeDeckArenaView />;
}
