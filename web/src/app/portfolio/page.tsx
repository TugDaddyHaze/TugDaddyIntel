import type { Metadata } from "next";
import { PortfolioStudioView } from "@/features/portfolio/PortfolioStudioView";

export const metadata: Metadata = {
  title: "Portfolio Studio",
  description:
    "70/30 High-Floor 3-tier weekly portfolio studio with live Fractional Kelly recalculation, Exact 2^M Atomic Convolution, CLV, Brier calibration, and Settled Ledger.",
};

export default function PortfolioPage() {
  return <PortfolioStudioView />;
}
