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
  LivingSportBackdrop,
  MetricTicker,
  SportSwitcher,
  TeamAuraProvider,
  cn,
  useSportTheme,
} from "@/design-system";
import {
  getActiveDataMode,
  getCommandCenter,
  getOpsStatus,
  subscribeDataMode,
} from "./api";
import { OpsDrawer } from "./OpsDrawer";
import { useTelemetryRefreshToken, useUnitSize } from "./telemetryBus";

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
    label: "Command",
    shortLabel: "Command",
    icon: LayoutDashboard,
    match: (p) => p === "/" || p === "",
  },
  {
    href: "/deck",
    label: "Deck",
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
    <span className="relative inline-flex h-7 w-7 shrink-0 overflow-hidden rounded-[5px] border border-[var(--border-strong)] bg-[#0D1119] sm:h-8 sm:w-8">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src="/brand/tugdaddybets-logo.jpg"
        alt="TugDaddyIntel TD Logo"
        width={32}
        height={32}
        className="h-full w-full object-cover"
      />
    </span>
  );
}

export interface AppShellProps {
  children: React.ReactNode;
}

function AppShellInner({ children }: AppShellProps) {
  const pathname = usePathname() || "/";
  const { sport } = useSportTheme();
  const refreshToken = useTelemetryRefreshToken();
  const { unitDollars, cycleUnitDollars } = useUnitSize();

  const [opsOpen, setOpsOpen] = useState(false);
  const [opsStatus, setOpsStatus] = useState<OpsStatusResponse | null>(null);
  const [kpis, setKpis] = useState<PortfolioKPIs | null>(null);
  const [activeMode, setActiveMode] = useState(() => getActiveDataMode());

  useEffect(() => {
    setActiveMode(getActiveDataMode());
    return subscribeDataMode(() => setActiveMode(getActiveDataMode()));
  }, []);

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
  }, [loadHeaderTelemetry, refreshToken, activeMode]);

  const healthColor =
    opsStatus?.health === "healthy"
      ? "bg-emerald-400"
      : opsStatus?.health === "degraded"
        ? "bg-amber-400"
        : "bg-sky-400";

  return (
    <div className="relative flex min-h-screen w-full flex-col overflow-x-clip">
      {/* Living Sport Playing-Surface SVG Blueprint + Scroll-Reactive Team Aura */}
      <LivingSportBackdrop sport={sport} />

      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-md focus:bg-[var(--accent-primary)] focus:px-3 focus:py-2 focus:font-mono focus:text-xs focus:font-bold focus:text-[#090A0D]"
      >
        Skip to main content
      </a>

      {/* Slim Single-Row Restrained Obsidian Top Bar (<= 52px on mobile, 56px on desktop) */}
      <header className="sticky top-0 z-40 w-full border-b border-[var(--border-hairline)] bg-[#090A0D]/92 backdrop-blur-xl">
        <div className="mx-auto flex h-12 max-w-[1440px] items-center justify-between gap-1.5 px-2.5 sm:h-14 sm:gap-3 sm:px-5 lg:px-8">
          {/* Brand Crest with Real TD Logo */}
          <Link
            href="/"
            className="telemetry-focus flex shrink-0 items-center gap-2 rounded-md"
            aria-label={`${BRAND.name} Home`}
          >
            <BrandCrest />
            <div className="hidden leading-none sm:block">
              <div className="flex items-baseline gap-0.5">
                <span className="font-display text-xl font-extrabold tracking-tight text-[var(--text-primary)]">
                  TUGDADDY
                </span>
                <span className="font-display text-xl font-extrabold tracking-tight text-[var(--accent-primary)]">
                  INTEL
                </span>
              </div>
            </div>
          </Link>

          {/* Desktop 5-Route Editorial Navigation */}
          <nav
            aria-label="Primary navigation"
            className="hidden items-center gap-0.5 rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-inset)] p-0.5 lg:flex"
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
                    "telemetry-focus relative inline-flex items-center gap-1.5 rounded-[4px] px-3 py-1.5 font-display text-sm font-bold uppercase tracking-wider transition-colors",
                    active
                      ? "text-[var(--text-primary)]"
                      : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  )}
                >
                  {active && (
                    <m.span
                      layoutId="top-nav-active-pill"
                      transition={{ type: "spring", stiffness: 440, damping: 34 }}
                      className="absolute inset-0 rounded-[4px] border border-[var(--border-strong)] bg-[var(--bg-elevated)]"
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

          {/* Non-Clipped 5-League Switcher (Single responsive DOM instance, fits cleanly in 1 row at 390px!) */}
          <div className="flex min-w-0 flex-1 items-center justify-center lg:flex-none">
            <SportSwitcher
              size="responsive"
              layoutId="header-sport-pill"
            />
          </div>

          {/* Right Controls: Quick 1U Unit Selector + Live ROI (xl) + Ops Pulse */}
          <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
            {/* Quick 1U Unit Size Pill */}
            <button
              type="button"
              onClick={cycleUnitDollars}
              data-testid="unit-size-pill"
              aria-label={`Unit size ${unitDollars} dollars. Click to cycle unit size.`}
              title={`1U = $${unitDollars} (click to cycle $25 / $50 / $100 / $250)`}
              className="telemetry-focus inline-flex h-7 items-center gap-1 rounded-[5px] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 font-mono text-[11px] font-bold tabular-nums text-[var(--text-primary)] transition-colors hover:border-[var(--accent-primary)] sm:h-8 sm:px-2.5"
            >
              <span className="text-[var(--accent-primary)]">1U</span>
              <span className="hidden xs:inline sm:inline text-[var(--text-secondary)]">
                ${unitDollars}
              </span>
            </button>

            {/* Compact Realized ROI Link on Wide Desktop */}
            {kpis && (
              <Link
                href="/portfolio"
                className="telemetry-focus hidden items-center gap-1.5 rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1 font-mono text-[11px] tabular-nums transition-colors hover:border-[var(--border-strong)] xl:inline-flex"
                aria-label="Realized Portfolio ROI"
              >
                <span className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
                  ROI
                </span>
                <MetricTicker
                  value={kpis.roi_pct}
                  decimals={1}
                  suffix="%"
                  signed
                  colorBySign
                  className="font-bold"
                />
              </Link>
            )}

            {/* Ops Status Pulse Trigger */}
            <button
              type="button"
              onClick={() => setOpsOpen(true)}
              data-testid="ops-drawer-trigger"
              aria-label="Open Autonomous Pipeline Status Drawer"
              className="telemetry-focus inline-flex h-7 items-center gap-1.5 rounded-[5px] border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-2 font-mono text-[11px] font-semibold text-[var(--text-primary)] transition-colors hover:border-white/30 sm:h-8 sm:px-2.5"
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
              <span className="hidden md:inline">
                {activeMode === "api" ? "LIVE" : "SNAP"}
              </span>
              <Activity className="hidden h-3.5 w-3.5 text-[var(--accent-primary)] sm:block" aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Pinpoint 2px Active League Editorial Rule */}
        <div
          aria-hidden="true"
          className="h-[2px] w-full transition-colors duration-300"
          style={{
            background:
              "linear-gradient(90deg, var(--accent-primary) 0%, rgba(var(--accent-primary-rgb), 0.35) 45%, transparent 100%)",
          }}
        />
      </header>

      {/* Main Content Canvas (bottom clearance on mobile/tablet for floating dock) */}
      <main
        id="main-content"
        className="relative z-10 mx-auto w-full max-w-[1440px] flex-1 px-3 py-4 pb-28 sm:px-6 sm:py-6 lg:px-8 lg:py-7 lg:pb-12"
      >
        {children}
      </main>

      {/* Editorial Footer */}
      <footer className="relative z-10 mt-8 border-t border-[var(--border-hairline)] bg-[#07080B]/90 pb-24 lg:pb-8">
        <div className="mx-auto flex max-w-[1440px] flex-col gap-4 px-4 py-6 sm:flex-row sm:items-center sm:justify-between sm:px-6 lg:px-8">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-display text-lg font-extrabold tracking-wide text-[var(--text-primary)]">
                {BRAND.name}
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
              Deck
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

      {/* Floating Translucent 5-Tab Mobile/Tablet Bottom Dock (Safe-Area Padded) */}
      <div
        className="pointer-events-none fixed inset-x-0 bottom-0 z-40 flex justify-center px-2.5 pb-[max(0.65rem,env(safe-area-inset-bottom))] lg:hidden"
        data-testid="mobile-floating-dock"
      >
        <nav
          aria-label="Mobile navigation dock"
          className="pointer-events-auto grid w-full max-w-[460px] grid-cols-5 items-center gap-0.5 rounded-[10px] border border-[var(--border-strong)] bg-[#0B0D13]/92 p-1 shadow-[0_18px_40px_-10px_rgba(0,0,0,0.92)] backdrop-blur-xl"
        >
          {NAV_ITEMS.map((item) => {
            const active = item.match(pathname);
            const Icon = item.icon;
            const activeInk = sport === "mlb" ? "#FFFFFF" : "#090A0D";
            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={active ? "page" : undefined}
                data-testid={`dock-link-${item.shortLabel.toLowerCase()}`}
                className={cn(
                  "telemetry-focus relative flex flex-col items-center justify-center gap-0.5 rounded-[7px] py-1.5 transition-colors",
                  active
                    ? ""
                    : "text-[var(--text-muted)] hover:text-[var(--text-secondary)]"
                )}
                style={active ? { color: activeInk } : undefined}
              >
                {active && (
                  <m.span
                    layoutId="mobile-dock-active-pill"
                    transition={{ type: "spring", stiffness: 460, damping: 34 }}
                    className="absolute inset-0 rounded-[7px]"
                    style={{ backgroundColor: "var(--accent-primary)" }}
                  />
                )}
                <Icon className="relative z-[1] h-4 w-4" />
                <span className="relative z-[1] font-display text-[11px] font-bold uppercase tracking-wider leading-none">
                  {item.shortLabel}
                </span>
              </Link>
            );
          })}
        </nav>
      </div>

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

export function AppShell({ children }: AppShellProps) {
  return (
    <TeamAuraProvider>
      <AppShellInner>{children}</AppShellInner>
    </TeamAuraProvider>
  );
}
