import type { Metadata } from "next";
import { CommandCenterView } from "@/features/command-center/CommandCenterView";

export const metadata: Metadata = {
  title: "Command Center",
  description:
    "Multi-sport editorial Bento Grid command center with 70/30 portfolio telemetry, Quick Hits swipe deck, and top correlated edges.",
};

export default function CommandCenterPage() {
  return <CommandCenterView />;
}
