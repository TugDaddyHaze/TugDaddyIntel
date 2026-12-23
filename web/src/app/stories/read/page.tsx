import React, { Suspense } from "react";
import type { Metadata } from "next";
import { ScrollytellingReaderView } from "@/features/stories/ScrollytellingReaderView";
import { TelemetrySkeleton } from "@/features/shared/TelemetryStates";

export const metadata: Metadata = {
  title: "Scrollytelling Reader",
  description:
    "Interactive split-screen Scrollytelling data story with animated chart stages and Fact-Grounding provenance.",
};

export default function StoryReaderPage() {
  return (
    <Suspense
      fallback={
        <div className="space-y-6">
          <TelemetrySkeleton lines={3} heightClass="min-h-[180px]" />
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            <TelemetrySkeleton
              className="lg:col-span-5"
              heightClass="min-h-[420px]"
              lines={6}
            />
            <TelemetrySkeleton
              className="lg:col-span-7"
              heightClass="min-h-[420px]"
              lines={4}
            />
          </div>
        </div>
      }
    >
      <ScrollytellingReaderView />
    </Suspense>
  );
}
