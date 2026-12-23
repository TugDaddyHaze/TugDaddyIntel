"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { m } from "motion/react";
import {
  Activity,
  BookOpen,
  Briefcase,
  FlaskConical,
  Layers,
  LayoutDashboard,
} from "lucide-react";
import type { OpsStatusResponse, PortfolioKPIs } from "@contracts/types";
import {
  BRAND,
  MetricTicker,
  SportSwitcher,
  cn,
  formatCurrency,
  useSportTheme,
} from "@/design-system";
import { DATA_MODE, getCommandCenter, getOpsStatus } from "./api";
import { OpsDrawer } from "./OpsDrawer";
import { useTelemetryRefreshToken } from "./telemetryBus";

interface NavItem {
  href: string;
  label: string;
  shortLabel: string;
  icon: React.ComponentType<{ className?: string }>;
  match: (pathname: string) => boolean;
}

const NAV_ITEMS: readonly NavItem[] = [
  {
    href: "/",
    label: "Command Center",
    shortLabel: "Command",
    icon: LayoutDashboard,
    match: (p) => p === "/" || p === "",
  },
  {
    href: "/deck",
    label: "Swipe Deck",
    shortLabel: "Deck",
    icon: Layers,
    match: (p) => p.startsWith("/deck"),
  },
  {
    href: "/stories",
    label: "Stories",
    shortLabel: "Stories",
    icon: BookOpen,
    match: (p) => p.startsWith("/stories"),
  },
  {
    href: "/quant",
    label: "Quant Lab",
    shortLabel: "Quant",
    icon: FlaskConical,
    match: (p) => p.startsWith("/quant"),
  },
  {
    href: "/portfolio",
    label: "Portfolio",
    shortLabel: "Portfolio",
    icon: Briefcase,
    match: (p) => p.startsWith("/portfolio"),
  },
];

function BrandCrest() {
  return (
    <svg
      viewBox="0 0 36 36"
      width={32}
      height={32}
      aria-hidden="true"
      className="shrink-0"
    >
      <defs>
        <linearGradient id="tdb-crest-grad" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="var(--accent-primary)" />
          <stop offset="100%" stopColor="var(--accent-secondary)" />
        </linearGradient>
      </defs>
      <rect
        x={1.5}
        y={1.5}
        width={33}
        height={33}
        rx={9}
        fill="#0D1119"
        stroke="url(#tdb-crest-grad)"
        strokeWidth={1.5}
      />
      <path
        d="M9 12.5H27M18 12.5V25.5"
        stroke="var(--accent-primary)"
        strokeWidth={2.5}
        strokeLinecap="round"
      />
      <path
        d="M11 23L15.5 19L19.5 21.5L25.5 16"
        fill="none"
        stroke="#F3F5F8"
        strokeWidth={1.75}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx={25.5} cy={16} r={2} fill="var(--accent-primary)" />
    </svg>
  );
}

export interface AppShellProps {
  children: React.ReactNode;
}

export function AppShell({ children }: AppShellProps) {
  const pathname = usePathname() || "/";
  const { sport } = useSportTheme();
  const refreshToken = useTelemetryRefreshToken();

  const [opsOpen, setOpsOpen] = useState(false);
  const [opsStatus, setOpsStatus] = useState<OpsStatusResponse | null>(null);
  const [kpis, setKpis] = useState<PortfolioKPIs | null>(null);

  const loadHeaderTelemetry = useCallback(async () => {
    const [ccResult, opsResult] = await Promise.allSettled([
      getCommandCenter(sport),
      getOpsStatus(),
    ]);
    if (ccResult.status === "fulfilled") {
      setKpis(ccResult.value.portfolio_kpis);
    }
    if (opsResult.status === "fulfilled") {
      setOpsStatus(opsResult.value);
    }
  }, [sport]);

  useEffect(() => {
    void loadHeaderTelemetry();
  }, [loadHeaderTelemetry, refreshToken]);

  const healthColor =
    opsStatus?.health === "healthy"
      ? "bg-emerald-400"
      : opsStatus?.health === "degraded"
        ? "bg-amber-400"
        : "bg-sky-400";

  return (
    <div className="obsidian-bloom relative flex min-h-screen w-full flex-col overflow-x-clip">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-lg focus:bg-[var(--accent-primary)] focus:px-3 focus:py-2 focus:font-mono focus:text-xs focus:font-semibold focus:text-[#06080D]"
      >
        Skip to main content
      </a>

      {/* Top Telemetry Bar */}
      <header className="sticky top-0 z-40 w-full border-b border-[var(--border-hairline)] bg-[#06080D]/88 backdrop-blur-xl">
        {/* Accent top specular line */}
        <div
          aria-hidden="true"
          className="h-[1.5px] w-full opacity-80"
          style={{
            background:
              "linear-gradient(90deg, transparent 0%, var(--accent-primary) 24%, var(--accent-secondary) 76%, transparent 100%)",
          }}
        />

        <div className="mx-auto flex max-w-[1440px] items-center justify-between gap-3 px-3 py-2.5 sm:px-6 lg:px-8">
          {/* Brand Crest */}
          <Link
            href="/"
            className="telemetry-focus flex min-w-0 items-center gap-2.5 rounded-lg"
            aria-label={`${BRAND.name} Home`}
          >
            <BrandCrest />
            <div className="min-w-0 leading-none">
              <div className="flex items-center gap-1.5">
                <span className="truncate font-display text-lg tracking-tight text-[var(--text-primary)] sm:text-xl">
                  {BRAND.name}
                </span>
                <span className="hidden rounded border border-[var(--accent-border)] bg-[var(--accent-soft)] px-1.5 py-0.5 font-mono text-[9px] font-semibold text-[var(--accent-primary)] sm:inline-block">
                  {BRAND.version}
                </span>
              </div>
              <div className="mt-0.5 hidden truncate font-mono text-[9px] uppercase tracking-[0.14em] text-[var(--text-muted)] xl:block">
                {BRAND.themeName}
              </div>
            </div>
          </Link>

          {/* Desktop Primary Navigation */}
          <nav
            aria-label="Primary navigation"
            className="hidden items-center gap-1 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-inset)] p-1 lg:flex"
          >
            {NAV_ITEMS.map((item) => {
              const active = item.match(pathname);
              const Icon = item.icon;
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  aria-current={active ? "page" : undefined}
                  data-testid={`nav-link-${item.shortLabel.toLowerCase()}`}
                  className={cn(
                    "telemetry-focus relative inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium transition-colors",
                    active
                      ? "text-[var(--text-primary)]"
                      : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  )}
                >
                  {active && (
                    <m.span
                      layoutId="top-nav-active-pill"
                      transition={{ type: "spring", stiffness: 420, damping: 34 }}
                      className="absolute inset-0 rounded-full border border-[var(--border-strong)] bg-[var(--bg-elevated)]"
                    />
                  )}
                  <Icon
                    className={cn(
                      "relative z-[1] h-3.5 w-3.5",
                      active ? "text-[var(--accent-primary)]" : "text-[var(--text-muted)]"
                    )}
                  />
                  <span className="relative z-[1]">{item.label}</span>
                </Link>
              );
            })}
          </nav>

          {/* Right Telemetry Controls */}
          <div className="flex shrink-0 items-center gap-2">
            {/* Desktop SportSwitcher */}
            <div className="hidden xl:block">
              <SportSwitcher size="sm" layoutId="header-sport-pill" />
            </div>

            {/* Live Bankroll & ROI Ticker */}
            <Link
              href="/portfolio"
              className="telemetry-focus hidden items-center gap-2.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1.5 transition-colors hover:border-[var(--border-strong)] sm:inline-flex"
              aria-label="Active Bankroll and ROI Telemetry"
            >
              <div className="leading-none">
                <div className="font-mono text-[9px] uppercase tracking-wider text-[var(--text-muted)]">
                  BANKROLL
                </div>
                <MetricTicker
                  value={kpis?.bankroll_reference ?? 10000}
                  format={(v) => formatCurrency(v, 0)}
                  className="text-xs font-semibold text-[var(--text-primary)]"
                />
              </div>
              <span className="h-5 w-px bg-[var(--border-hairline)]" aria-hidden="true" />
              <div className="leading-none">
                <div className="font-mono text-[9px] uppercase tracking-wider text-[var(--text-muted)]">
                  ROI
                </div>
                <MetricTicker
                  value={kpis?.roi_pct ?? 0}
                  decimals={1}
                  suffix="%"
                  signed
                  colorBySign
                  className="text-xs font-bold"
                />
              </div>
            </Link>

            {/* Pipeline Status Pill -> OpsDrawer */}
            <button
              type="button"
              onClick={() => setOpsOpen(true)}
              data-testid="ops-drawer-trigger"
              aria-label="Open Autonomous Pipeline Status Drawer"
              className="telemetry-focus inline-flex h-8 items-center gap-2 rounded-full border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-3 font-mono text-[11px] font-medium text-[var(--text-primary)] transition-colors hover:border-white/25"
            >
              <span className="relative flex h-2 w-2" aria-hidden="true">
                <span
                  className={cn(
                    "absolute inline-flex h-full w-full animate-ping rounded-full opacity-50",
                    healthColor
                  )}
                />
                <span className={cn("relative inline-flex h-2 w-2 rounded-full", healthColor)} />
              </span>
              <span className="hidden xs:inline sm:inline">
                {DATA_MODE === "api" ? "LIVE API" : "STATIC"}
              </span>
              <Activity className="h-3.5 w-3.5 text-[var(--accent-primary)]" aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Tablet/Mobile League Switcher + Mobile Primary Nav Strip (Zero Horizontal Overflow at 390px) */}
        <div className="border-t border-[var(--border-subtle)] bg-[#070A11]/90 px-3 py-2 xl:hidden">
          <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-2 sm:px-3">
            <div className="flex w-full justify-center sm:w-auto sm:justify-start">
              <SportSwitcher
                size="sm"
                layoutId="subbar-sport-pill"
                className="max-w-full"
              />
            </div>

            {kpis && (
              <div className="hidden items-center gap-2 font-mono text-[11px] tabular-nums text-[var(--text-secondary)] sm:flex lg:hidden">
                <span>ROI:</span>
                <MetricTicker value={kpis.roi_pct} decimals={1} suffix="%" signed colorBySign />
              </div>
            )}
          </div>
        </div>

        {/* Mobile 5-Route Compact Bar (< lg) */}
        <nav
          aria-label="Mobile navigation"
          className="grid grid-cols-5 border-t border-[var(--border-subtle)] bg-[#06080D]/95 lg:hidden"
        >
          {NAV_ITEMS.map((item) => {
            const active = item.match(pathname);
            const Icon = item.icon;
            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "telemetry-focus flex flex-col items-center justify-center gap-0.5 py-2 font-mono text-[10px] transition-colors",
                  active
                    ? "border-t-2 border-[var(--accent-primary)] bg-[var(--accent-soft)] text-[var(--text-primary)]"
                    : "border-t-2 border-transparent text-[var(--text-muted)] hover:text-[var(--text-secondary)]"
                )}
              >
                <Icon
                  className={cn(
                    "h-3.5 w-3.5",
                    active ? "text-[var(--accent-primary)]" : "text-[var(--text-muted)]"
                  )}
                />
                <span className="truncate">{item.shortLabel}</span>
              </Link>
            );
          })}
        </nav>
      </header>

      {/* Main Content Canvas */}
      <main
        id="main-content"
        className="mx-auto w-full max-w-[1440px] flex-1 px-4 py-6 sm:px-6 lg:px-8 lg:py-8"
      >
        {children}
      </main>

      {/* Editorial Footer */}
      <footer className="mt-12 border-t border-[var(--border-hairline)] bg-[#070A11]/80">
        <div className="mx-auto flex max-w-[1440px] flex-col gap-4 px-4 py-6 sm:flex-row sm:items-center sm:justify-between sm:px-6 lg:px-8">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-display text-base text-[var(--text-primary)]">
                {BRAND.name} {BRAND.version}
              </span>
              <span className="font-mono text-[10px] uppercase tracking-wider text-[var(--accent-primary)]">
                {BRAND.guardrailSummary}
              </span>
            </div>
            <p className="max-w-xl text-xs text-[var(--text-muted)]">
              {BRAND.tagline}. Quantitative telemetry and analytical simulations are provided for
              informational modeling purposes.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-4 font-mono text-[11px] text-[var(--text-muted)]">
            <Link href="/deck" className="hover:text-[var(--text-primary)]">
              Swipe Deck
            </Link>
            <Link href="/stories" className="hover:text-[var(--text-primary)]">
              Stories
            </Link>
            <Link href="/quant" className="hover:text-[var(--text-primary)]">
              Quant Lab
            </Link>
            <Link href="/portfolio" className="hover:text-[var(--text-primary)]">
              Portfolio
            </Link>
            <button
              type="button"
              onClick={() => setOpsOpen(true)}
              className="text-[var(--accent-primary)] hover:underline"
            >
              Ops Telemetry
            </button>
          </div>
        </div>
      </footer>

      {/* Global Slide-Over Ops Drawer */}
      <OpsDrawer
        open={opsOpen}
        onClose={() => setOpsOpen(false)}
        status={opsStatus}
        onStatusUpdated={setOpsStatus}
      />
    </div>
  );
}
