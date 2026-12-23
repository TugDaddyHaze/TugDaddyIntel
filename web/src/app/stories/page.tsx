import type { Metadata } from "next";
import { StoriesIndexView } from "@/features/stories/StoriesIndexView";

export const metadata: Metadata = {
  title: "Stories Research Desk",
  description:
    "Autonomous fact-grounded Scrollytelling visual investigations across NFL, NBA, MLB, and NHL.",
};

export default function StoriesPage() {
  return <StoriesIndexView />;
}
