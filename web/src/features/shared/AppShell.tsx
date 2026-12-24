"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { AnimatePresence, m } from "motion/react";
import {
  Activity,
  BookOpen,
  Briefcase,
  FlaskConical,
  Layers,
  LayoutDashboard,
  X,
} from "lucide-react";
import type { OpsStatusResponse, PortfolioKPIs } from "@contracts/types";
import {
  BRAND,
  LivingSportBackdrop,
  MetricTicker,
  SportSwitcher,
  TeamAuraProvider,
  cn,
  formatCurrency,
  useSportTheme,
} from "@/design-system";
import {
  getActiveDataMode,
  getCommandCenter,
  getOpsStatus,
  subscribeDataMode,
} from "./api";
import { OpsDrawer } from "./OpsDrawer";
import {
  BANKROLL_PRESETS,
  MIN_BANKROLL,
  MIN_UNIT_DOLLARS,
  UNIT_DOLLAR_PRESETS,
  useBankrollConfig,
  useTelemetryRefreshToken,
} from "./telemetryBus";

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
  const {
    bankroll,
    sizingMode,
    fixedUnit,
    unitDollars,
    setBankroll,
    setSizingMode,
    setFixedUnit,
  } = useBankrollConfig();

  const [opsOpen, setOpsOpen] = useState(false);
  const [unitPopoverOpen, setUnitPopoverOpen] = useState(false);
  const [opsStatus, setOpsStatus] = useState<OpsStatusResponse | null>(null);
  const [kpis, setKpis] = useState<PortfolioKPIs | null>(null);
  const [activeMode, setActiveMode] = useState(() => getActiveDataMode());
  const popoverRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setActiveMode(getActiveDataMode());
    return subscribeDataMode(() => setActiveMode(getActiveDataMode()));
  }, []);

  // Close 1U sizing popover on outside click or Escape
  useEffect(() => {
    if (!unitPopoverOpen) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        setUnitPopoverOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setUnitPopoverOpen(false);
    };
    window.addEventListener("mousedown", handlePointerDown);
    window.addEventListener("keydown", handleKey);
    return () => {
      window.removeEventListener("mousedown", handlePointerDown);
      window.removeEventListener("keydown", handleKey);
    };
  }, [unitPopoverOpen]);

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

  const unitLabelFormatted =
    unitDollars < 10 && !Number.isInteger(unitDollars)
      ? `$${unitDollars.toFixed(2)}`
      : `$${Math.round(unitDollars)}`;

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
                <span className="font-display text-xl font-extrabold uppercase tracking-tight text-[var(--text-primary)]">
                  TUGDADDY
                </span>
                <span className="font-display text-xl font-extrabold uppercase tracking-tight text-[var(--accent-primary)]">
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

          {/* Non-Clipped 5-League Switcher (Single responsive DOM instance) */}
          <div className="flex min-w-0 flex-1 items-center justify-center lg:flex-none">
            <SportSwitcher size="responsive" layoutId="header-sport-pill" />
          </div>

          {/* Right Controls: 1U Bankroll Popover + Live ROI (xl) + Ops Pulse */}
          <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
            {/* Interactive 1U Bankroll & Sizing Popover Trigger */}
            <div ref={popoverRef} className="relative">
              <button
                type="button"
                onClick={() => setUnitPopoverOpen((prev) => !prev)}
                data-testid="unit-size-pill"
                aria-expanded={unitPopoverOpen}
                aria-label={`Configure bankroll (${formatCurrency(bankroll, 0)}) and 1U unit size (${unitLabelFormatted})`}
                className={cn(
                  "telemetry-focus inline-flex h-7 items-center gap-1 rounded-[5px] border px-2 font-mono text-[11px] font-bold tabular-nums text-[var(--text-primary)] transition-colors sm:h-8 sm:px-2.5",
                  unitPopoverOpen
                    ? "border-[var(--accent-primary)] bg-[var(--bg-elevated)]"
                    : "border-[var(--border-strong)] bg-[var(--bg-surface)] hover:border-[var(--accent-primary)]"
                )}
              >
                <span className="text-[var(--accent-primary)]">1U</span>
                <span className="text-[var(--text-secondary)]">
                  {unitLabelFormatted}
                </span>
              </button>

              <AnimatePresence>
                {unitPopoverOpen && (
                  <m.div
                    initial={{ opacity: 0, y: 6, scale: 0.98 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={{ opacity: 0, y: 4, scale: 0.98 }}
                    transition={{ duration: 0.14 }}
                    data-testid="unit-sizing-popover"
                    className="fixed right-2.5 top-[54px] z-50 w-[min(320px,calc(100vw-20px))] rounded-[6px] border-2 border-[var(--border-strong)] bg-[#0B0E16] p-3.5 shadow-2xl sm:absolute sm:right-0 sm:top-10"
                  >
                    <div className="flex items-center justify-between border-b border-white/10 pb-2">
                      <span className="font-mono text-[10px] font-bold uppercase tracking-widest text-[var(--accent-primary)]">
                        Bankroll &amp; Unit Sizing
                      </span>
                      <button
                        type="button"
                        onClick={() => setUnitPopoverOpen(false)}
                        aria-label="Close sizing popover"
                        className="rounded p-0.5 text-zinc-400 hover:bg-white/10 hover:text-white"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>

                    {/* Sizing Mode Toggle: Fixed Dollar Unit vs Auto % */}
                    <div className="mt-2.5 grid grid-cols-2 gap-1 rounded-[4px] border border-white/10 bg-[#06070A] p-0.5 font-mono text-[10px] font-bold">
                      <button
                        type="button"
                        data-testid="popover-mode-fixed"
                        onClick={() => setSizingMode("fixed")}
                        className={cn(
                          "rounded-[3px] py-1 uppercase transition-colors",
                          sizingMode === "fixed"
                            ? "bg-[var(--accent-primary)] text-[var(--accent-ink)]"
                            : "text-zinc-400 hover:text-white"
                        )}
                      >
                        Fixed Unit
                      </button>
                      <button
                        type="button"
                        data-testid="popover-mode-auto"
                        onClick={() => setSizingMode("auto_pct")}
                        className={cn(
                          "rounded-[3px] py-1 uppercase transition-colors",
                          sizingMode === "auto_pct"
                            ? "bg-[var(--accent-primary)] text-[var(--accent-ink)]"
                            : "text-zinc-400 hover:text-white"
                        )}
                      >
                        Auto % Bankroll
                      </button>
                    </div>

                    {/* Bankroll Quick Pills + Direct Input ($50 min) */}
                    <div className="mt-3 space-y-1.5">
                      <div className="flex items-center justify-between font-mono text-[10px]">
                        <span className="uppercase text-zinc-400">Bankroll (min $50)</span>
                        <label className="inline-flex items-center gap-1 rounded border border-white/15 bg-[#06070A] px-1.5 py-0.5">
                          <span className="text-zinc-400">$</span>
                          <input
                            type="number"
                            min={MIN_BANKROLL}
                            max={25000}
                            step={10}
                            value={bankroll}
                            onChange={(e) => {
                              const v = Number(e.target.value);
                              if (Number.isFinite(v) && v >= MIN_BANKROLL) {
                                setBankroll(v);
                              }
                            }}
                            aria-label="Bankroll in dollars"
                            data-testid="popover-bankroll-input"
                            className="w-16 bg-transparent text-right font-bold text-white outline-none tabular-nums"
                          />
                        </label>
                      </div>
                      <div className="grid grid-cols-6 gap-1">
                        {BANKROLL_PRESETS.map((amt) => (
                          <button
                            key={amt}
                            type="button"
                            onClick={() => setBankroll(amt)}
                            className={cn(
                              "rounded-[3px] border py-1 font-mono text-[10px] font-bold tabular-nums transition-colors",
                              bankroll === amt
                                ? "border-[var(--accent-primary)] bg-[var(--accent-primary)] text-[var(--accent-ink)]"
                                : "border-white/10 bg-[#06070A] text-zinc-300 hover:border-white/30"
                            )}
                          >
                            {amt >= 1000 ? `$${amt / 1000}k` : `$${amt}`}
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* Fixed 1U Unit Presets ($5 min) OR Auto % Live Readout */}
                    {sizingMode === "fixed" ? (
                      <div className="mt-3 space-y-1.5">
                        <div className="flex items-center justify-between font-mono text-[10px]">
                          <span className="uppercase text-zinc-400">1U Size (min $5)</span>
                          <label className="inline-flex items-center gap-1 rounded border border-white/15 bg-[#06070A] px-1.5 py-0.5">
                            <span className="text-zinc-400">$</span>
                            <input
                              type="number"
                              min={MIN_UNIT_DOLLARS}
                              max={bankroll}
                              step={5}
                              value={fixedUnit}
                              onChange={(e) => {
                                const v = Number(e.target.value);
                                if (Number.isFinite(v) && v >= MIN_UNIT_DOLLARS) {
                                  setFixedUnit(v);
                                }
                              }}
                              aria-label="Custom 1U unit dollar size"
                              data-testid="popover-unit-input"
                              className="w-12 bg-transparent text-right font-bold text-white outline-none tabular-nums"
                            />
                          </label>
                        </div>
                        <div className="grid grid-cols-5 gap-1">
                          {UNIT_DOLLAR_PRESETS.map((u) => (
                            <button
                              key={u}
                              type="button"
                              disabled={u > bankroll}
                              onClick={() => setFixedUnit(u)}
                              className={cn(
                                "rounded-[3px] border py-1 font-mono text-[10px] font-bold tabular-nums transition-colors disabled:opacity-30",
                                fixedUnit === u
                                  ? "border-[var(--accent-primary)] bg-[var(--accent-primary)] text-[var(--accent-ink)]"
                                  : "border-white/10 bg-[#06070A] text-zinc-300 hover:border-white/30"
                              )}
                            >
                              ${u}
                            </button>
                          ))}
                        </div>
                      </div>
                    ) : (
                      <div className="mt-3 flex items-center justify-between rounded-[4px] border border-white/10 bg-[#06070A] px-2.5 py-2 font-mono text-[11px] tabular-nums">
                        <span className="text-zinc-400">Auto 1% Unit</span>
                        <strong className="text-[var(--accent-primary)]">
                          1u = {formatCurrency(unitDollars, 2)}
                        </strong>
                      </div>
                    )}
                  </m.div>
                )}
              </AnimatePresence>
            </div>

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
              aria-label="Open Pipeline Status Drawer"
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

        {/* Pinpoint 2px Active League Rule */}
        <div
          aria-hidden="true"
          className="h-[2px] w-full transition-colors duration-300"
          style={{
            background:
              "linear-gradient(90deg, var(--accent-primary) 0%, rgba(var(--accent-primary-rgb), 0.35) 45%, transparent 100%)",
          }}
        />
      </header>

      {/* Main Content Canvas */}
      <main
        id="main-content"
        className="relative z-10 mx-auto w-full max-w-[1440px] flex-1 px-3 py-3.5 pb-24 sm:px-6 sm:py-5 lg:px-8 lg:py-6 lg:pb-10"
      >
        {children}
      </main>

      {/* Ultra-Compact Single-Line Disclaimer Footer (Zero repeated nav links or guardrail boilerplate!) */}
      <footer className="relative z-10 border-t border-[var(--border-subtle)] bg-[#07080B]/70 pb-20 lg:pb-3">
        <div className="mx-auto flex max-w-[1440px] items-center justify-center px-4 py-2.5 text-center font-mono text-[10px] text-[var(--text-muted)]">
          {BRAND.name} · Quantitative modeling for informational purposes only.
        </div>
      </footer>

      {/* Floating Translucent 5-Tab Mobile/Tablet Bottom Dock */}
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
