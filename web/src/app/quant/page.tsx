import React, { Suspense } from "react";
import type { Metadata } from "next";
import { QuantLabView } from "@/features/quant/QuantLabView";
import { TelemetrySkeleton } from "@/features/shared/TelemetryStates";

export const metadata: Metadata = {
  title: "Quant Lab",
  description:
    "25,000-draw Cholesky-factored Multivariate Gaussian Copula parlay simulator, PSD correlation heatmap, and 4-State game-script regime stress testing.",
};

export default function QuantLabPage() {
  return (
    <Suspense
      fallback={
        <div className="space-y-6">
          <TelemetrySkeleton lines={2} heightClass="min-h-[120px]" />
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            <TelemetrySkeleton
              className="lg:col-span-7"
              heightClass="min-h-[460px]"
              lines={5}
            />
            <TelemetrySkeleton
              className="lg:col-span-5"
              heightClass="min-h-[460px]"
              lines={6}
            />
          </div>
        </div>
      }
    >
      <QuantLabView />
    </Suspense>
  );
}
