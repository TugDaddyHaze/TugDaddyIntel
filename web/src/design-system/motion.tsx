"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { m, useReducedMotion, useScroll, useTransform } from "motion/react";
import type { LeagueId, SportFilter } from "@contracts/types";
import { cn, SPORT_META } from "./brand";
import { getTeamPalette } from "./teamColors";
import { useSportTheme } from "./theme";

/* ==========================================================================
   1. Scroll-Reactive Ambient Team Aura Context
      Subtle (8-12%) radial glow behind the living sport blueprint backdrop
      that smoothly shifts to match the centered card's primary team color.
   ========================================================================== */

interface AuraEntry {
  id: string;
  primaryRgb: string;
  secondaryRgb: string;
  el: HTMLElement;
}

interface TeamAuraContextValue {
  activeTeamRgb: string;
  activeSecondaryRgb: string;
  registerAuraCard: (
    id: string,
    el: HTMLElement,
    primaryRgb: string,
    secondaryRgb: string
  ) => void;
  unregisterAuraCard: (id: string) => void;
  setManualAura: (primaryRgb: string, secondaryRgb?: string) => void;
}

const TeamAuraContext = createContext<TeamAuraContextValue>({
  activeTeamRgb: "234, 179, 8",
  activeSecondaryRgb: "99, 102, 241",
  registerAuraCard: () => {},
  unregisterAuraCard: () => {},
  setManualAura: () => {},
});

export function TeamAuraProvider({ children }: { children: React.ReactNode }) {
  const { sport } = useSportTheme();
  const leagueMeta = SPORT_META[sport];

  const [auraRgb, setAuraRgb] = useState<{ primary: string; secondary: string }>({
    primary: leagueMeta.primaryRgb,
    secondary: leagueMeta.secondaryRgb,
  });

  const entriesRef = useRef<Map<string, AuraEntry>>(new Map());
  const rafRef = useRef<number | null>(null);
  const manualOverrideRef = useRef<number>(0);

  // Sync baseline aura when league changes
  useEffect(() => {
    manualOverrideRef.current = 0;
    setAuraRgb({
      primary: leagueMeta.primaryRgb,
      secondary: leagueMeta.secondaryRgb,
    });
  }, [leagueMeta.primaryRgb, leagueMeta.secondaryRgb]);

  const computeCenteredCardAura = useCallback(() => {
    rafRef.current = null;
    if (typeof window === "undefined") return;
    if (Date.now() - manualOverrideRef.current < 1600) return;

    const entries = entriesRef.current;
    if (entries.size === 0) return;

    const vh = window.innerHeight || 840;
    const targetY = vh * 0.44;
    let best: AuraEntry | null = null;
    let bestDist = Infinity;

    entries.forEach((entry) => {
      const rect = entry.el.getBoundingClientRect();
      if (rect.bottom < 0 || rect.top > vh) return;
      const centerY = rect.top + rect.height * 0.5;
      const dist = Math.abs(centerY - targetY);
      if (dist < bestDist) {
        bestDist = dist;
        best = entry;
      }
    });

    if (best !== null) {
      const winner = best as AuraEntry;
      setAuraRgb((prev) =>
        prev.primary === winner.primaryRgb && prev.secondary === winner.secondaryRgb
          ? prev
          : { primary: winner.primaryRgb, secondary: winner.secondaryRgb }
      );
    }
  }, []);

  const scheduleAuraCheck = useCallback(() => {
    if (typeof window === "undefined" || rafRef.current !== null) return;
    rafRef.current = window.requestAnimationFrame(computeCenteredCardAura);
  }, [computeCenteredCardAura]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    window.addEventListener("scroll", scheduleAuraCheck, { passive: true });
    window.addEventListener("resize", scheduleAuraCheck, { passive: true });
    return () => {
      window.removeEventListener("scroll", scheduleAuraCheck);
      window.removeEventListener("resize", scheduleAuraCheck);
      if (rafRef.current !== null) window.cancelAnimationFrame(rafRef.current);
    };
  }, [scheduleAuraCheck]);

  const registerAuraCard = useCallback(
    (id: string, el: HTMLElement, primaryRgb: string, secondaryRgb: string) => {
      entriesRef.current.set(id, { id, el, primaryRgb, secondaryRgb });
      scheduleAuraCheck();
    },
    [scheduleAuraCheck]
  );

  const unregisterAuraCard = useCallback(
    (id: string) => {
      entriesRef.current.delete(id);
      scheduleAuraCheck();
    },
    [scheduleAuraCheck]
  );

  const setManualAura = useCallback(
    (primaryRgb: string, secondaryRgb?: string) => {
      manualOverrideRef.current = Date.now();
      setAuraRgb({
        primary: primaryRgb,
        secondary: secondaryRgb ?? leagueMeta.secondaryRgb,
      });
    },
    [leagueMeta.secondaryRgb]
  );

  // Mirror CSS variables onto documentElement for smooth global aura glow
  useEffect(() => {
    if (typeof document === "undefined") return;
    document.documentElement.style.setProperty("--aura-team-rgb", auraRgb.primary);
    document.documentElement.style.setProperty(
      "--aura-secondary-rgb",
      auraRgb.secondary
    );
  }, [auraRgb]);

  const value = useMemo<TeamAuraContextValue>(
    () => ({
      activeTeamRgb: auraRgb.primary,
      activeSecondaryRgb: auraRgb.secondary,
      registerAuraCard,
      unregisterAuraCard,
      setManualAura,
    }),
    [auraRgb, registerAuraCard, unregisterAuraCard, setManualAura]
  );

  return (
    <TeamAuraContext.Provider value={value}>{children}</TeamAuraContext.Provider>
  );
}

export function useTeamAura(): TeamAuraContextValue {
  return useContext(TeamAuraContext);
}

/* ==========================================================================
   2. ScrollDepthCard — GPU-Accelerated Scroll-Linked Forward/Back Focus
      Uses motion/react useScroll + useTransform strictly on transform & opacity
      (100% flat, zero tilt overlap) + feeds Scroll-Reactive Team Aura!
   ========================================================================== */

export interface ScrollDepthCardProps {
  children: React.ReactNode;
  teamAbbr?: string | null;
  leagueId?: LeagueId | null;
  className?: string;
  disableDepth?: boolean;
  "data-testid"?: string;
}

export function ScrollDepthCard({
  children,
  teamAbbr,
  leagueId,
  className,
  disableDepth = false,
  "data-testid": testId,
}: ScrollDepthCardProps) {
  const prefersReducedMotion = useReducedMotion();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const auraIdRef = useRef<string>(
    `aura-${Math.random().toString(36).slice(2, 10)}`
  );
  const { registerAuraCard, unregisterAuraCard } = useTeamAura();

  const teamPalette = useMemo(
    () => (teamAbbr ? getTeamPalette(teamAbbr, leagueId) : null),
    [teamAbbr, leagueId]
  );

  useEffect(() => {
    const el = containerRef.current;
    if (!el || !teamPalette) return;
    const id = auraIdRef.current;
    registerAuraCard(id, el, teamPalette.glowRgb, teamPalette.glowRgb);
    return () => unregisterAuraCard(id);
  }, [registerAuraCard, unregisterAuraCard, teamPalette]);

  const { scrollYProgress } = useScroll({
    target: containerRef,
    offset: ["start end", "end start"],
  });

  // Flat v2.0.0 depth progression: 0.962 entering -> 1.0 crisp center -> 0.966 exiting
  const scale = useTransform(scrollYProgress, [0, 0.24, 0.76, 1], [0.962, 1, 1, 0.966]);
  const opacity = useTransform(scrollYProgress, [0, 0.2, 0.8, 1], [0.82, 1, 1, 0.85]);

  if (prefersReducedMotion || disableDepth) {
    return (
      <div ref={containerRef} data-testid={testId} className={className}>
        {children}
      </div>
    );
  }

  return (
    <m.div
      ref={containerRef}
      data-testid={testId}
      style={{ scale, opacity }}
      className={cn("scroll-depth-css will-change-transform", className)}
    >
      {children}
    </m.div>
  );
}

/* ==========================================================================
   3. LivingSportBackdrop — Architectural Sport Blueprint + Scroll-Reactive Aura
      Morphs smoothly across ALL / NFL (X's & O's gridiron) / NBA (court sets) /
      MLB (diamond vectors) / NHL (rink crease).
   ========================================================================== */

export function LivingSportBackdrop({ sport }: { sport: SportFilter }) {
  const { activeTeamRgb, activeSecondaryRgb } = useTeamAura();

  const layerClass = (target: SportFilter) =>
    cn(
      "transition-[opacity,transform] duration-500 ease-out origin-center",
      sport === target ? "opacity-100 scale-100" : "opacity-0 scale-[1.03]"
    );

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-0 overflow-hidden"
    >
      {/* Subtle 8-12% Scroll-Reactive Ambient Team Aura Wash */}
      <div
        className="absolute inset-0 transition-[background] duration-700 ease-out"
        style={{
          background: `radial-gradient(680px 420px at 18% 14%, rgba(${activeTeamRgb}, 0.11), transparent 64%), radial-gradient(620px 440px at 84% 78%, rgba(${activeSecondaryRgb}, 0.085), transparent 66%)`,
        }}
      />

      {/* Faint Living Sport Playing-Surface Architectural Blueprint SVG */}
      <svg
        viewBox="0 0 1200 820"
        preserveAspectRatio="xMidYMid slice"
        className="h-full w-full opacity-[0.20]"
      >
        <defs>
          <linearGradient id="tdiBlueprintGrad" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="var(--accent-primary)" stopOpacity="0.65" />
            <stop offset="100%" stopColor="#F5F2EB" stopOpacity="0.22" />
          </linearGradient>
        </defs>

        {/* ALL: Cross-Sport Tactical Radar Blueprint */}
        <g
          className={layerClass("all")}
          fill="none"
          stroke="url(#tdiBlueprintGrad)"
          strokeWidth="1.2"
        >
          <circle cx="600" cy="410" r="115" strokeDasharray="4 7" />
          <circle cx="600" cy="410" r="230" />
          <circle cx="600" cy="410" r="350" strokeDasharray="10 8" />
          <circle cx="600" cy="410" r="470" opacity="0.5" />
          <line x1="600" y1="0" x2="600" y2="820" opacity="0.4" />
          <line x1="0" y1="410" x2="1200" y2="410" opacity="0.4" />
          <line x1="200" y1="0" x2="1000" y2="820" opacity="0.28" strokeDasharray="4 8" />
          <line x1="1000" y1="0" x2="200" y2="820" opacity="0.28" strokeDasharray="4 8" />
          <g className="blueprint-radar-sweep">
            <line
              x1="600"
              y1="410"
              x2="600"
              y2="60"
              stroke="var(--accent-primary)"
              strokeWidth="1.8"
              opacity="0.55"
            />
          </g>
        </g>

        {/* NFL: Gridiron Yardage + Subtle Playbook X's & O's */}
        <g
          className={layerClass("nfl")}
          fill="none"
          stroke="url(#tdiBlueprintGrad)"
          strokeWidth="1.25"
        >
          <rect x="44" y="64" width="1112" height="692" rx="4" strokeWidth="1.5" />
          <line x1="156" y1="64" x2="156" y2="756" strokeWidth="1.8" />
          <line x1="1044" y1="64" x2="1044" y2="756" strokeWidth="1.8" />
          {[245, 334, 422, 511, 600, 689, 778, 866, 955].map((x) => (
            <line
              key={x}
              x1={x}
              y1="64"
              x2={x}
              y2="756"
              stroke={x === 600 ? "var(--accent-primary)" : undefined}
              strokeWidth={x === 600 ? "2" : "1.1"}
              opacity={x === 600 ? "0.7" : "0.52"}
            />
          ))}
          <line x1="170" y1="304" x2="1030" y2="304" strokeDasharray="6 14" strokeWidth="2" opacity="0.5" />
          <line x1="170" y1="516" x2="1030" y2="516" strokeDasharray="6 14" strokeWidth="2" opacity="0.5" />
          <circle cx="600" cy="410" r="76" stroke="var(--accent-primary)" opacity="0.5" />
          {/* Playbook X's & O's Route Vectors */}
          <path d="M460,480 L460,360 L545,280" strokeDasharray="6 5" opacity="0.55" />
          <circle cx="460" cy="492" r="10" opacity="0.55" />
          <path d="M720,335 L740,355 M740,335 L720,355" strokeWidth="2" opacity="0.55" />
          <path d="M510,510 Q600,450 685,365" strokeDasharray="5 5" opacity="0.45" />
          <circle cx="510" cy="518" r="9" opacity="0.45" />
        </g>

        {/* NBA: Hardwood Half-Court Sets & 3-Point Arcs */}
        <g
          className={layerClass("nba")}
          fill="none"
          stroke="url(#tdiBlueprintGrad)"
          strokeWidth="1.35"
        >
          <rect x="64" y="72" width="1072" height="676" rx="4" strokeWidth="1.6" />
          <line x1="600" y1="72" x2="600" y2="748" strokeWidth="1.6" />
          <circle cx="600" cy="410" r="88" stroke="var(--accent-primary)" opacity="0.65" />
          <circle cx="600" cy="410" r="28" />
          <rect x="64" y="294" width="218" height="232" />
          <circle cx="282" cy="410" r="76" strokeDasharray="6 6" />
          <path d="M64,132 L182,132 A290,290 0 0,1 182,688 L64,688" stroke="var(--accent-primary)" opacity="0.6" />
          <rect x="918" y="294" width="218" height="232" />
          <circle cx="918" cy="410" r="76" strokeDasharray="6 6" />
          <path d="M1136,132 L1018,132 A290,290 0 0,0 1018,688 L1136,688" stroke="var(--accent-primary)" opacity="0.6" />
          {/* PnR Screening Cut Vectors */}
          <path d="M350,260 Q430,350 320,440" strokeDasharray="6 5" opacity="0.5" />
          <circle cx="350" cy="252" r="9" opacity="0.5" />
        </g>

        {/* MLB: Baseball Diamond Vectors & Outfield Arc */}
        <g
          className={layerClass("mlb")}
          fill="none"
          stroke="url(#tdiBlueprintGrad)"
          strokeWidth="1.35"
        >
          <path d="M96,292 A640,640 0 0,1 1104,292" strokeWidth="1.6" />
          <path d="M126,318 A605,605 0 0,1 1074,318" strokeDasharray="7 7" opacity="0.5" />
          <line x1="600" y1="736" x2="72" y2="208" stroke="var(--accent-primary)" strokeWidth="1.8" opacity="0.7" />
          <line x1="600" y1="736" x2="1128" y2="208" stroke="var(--accent-primary)" strokeWidth="1.8" opacity="0.7" />
          <path d="M356,492 A310,310 0 0,1 844,492" strokeWidth="1.4" />
          <polygon points="600,718 794,524 600,330 406,524" stroke="var(--accent-primary)" strokeWidth="1.8" opacity="0.72" />
          <circle cx="600" cy="524" r="34" />
          <rect x="786" y="516" width="16" height="16" transform="rotate(45 794 524)" />
          <rect x="592" y="322" width="16" height="16" transform="rotate(45 600 330)" />
          <rect x="398" y="516" width="16" height="16" transform="rotate(45 406 524)" />
          <circle cx="600" cy="726" r="46" strokeDasharray="4 5" />
        </g>

        {/* NHL: Ice Rink Crease, Blue Lines & Faceoff Circles */}
        <g
          className={layerClass("nhl")}
          fill="none"
          stroke="url(#tdiBlueprintGrad)"
          strokeWidth="1.35"
        >
          <rect x="58" y="82" width="1084" height="656" rx="145" strokeWidth="1.8" />
          <line x1="176" y1="100" x2="176" y2="720" opacity="0.55" />
          <line x1="1024" y1="100" x2="1024" y2="720" opacity="0.55" />
          <line x1="444" y1="82" x2="444" y2="738" stroke="var(--accent-primary)" strokeWidth="3" opacity="0.55" />
          <line x1="756" y1="82" x2="756" y2="738" stroke="var(--accent-primary)" strokeWidth="3" opacity="0.55" />
          <line x1="600" y1="82" x2="600" y2="738" strokeDasharray="12 8" strokeWidth="2" opacity="0.5" />
          <circle cx="600" cy="410" r="84" stroke="var(--accent-primary)" />
          <circle cx="294" cy="242" r="72" />
          <circle cx="294" cy="578" r="72" />
          <circle cx="906" cy="242" r="72" />
          <circle cx="906" cy="578" r="72" />
          <path d="M176,368 A44,44 0 0,1 176,452" stroke="var(--accent-primary)" strokeWidth="2" />
          <path d="M1024,368 A44,44 0 0,0 1024,452" stroke="var(--accent-primary)" strokeWidth="2" />
        </g>
      </svg>
    </div>
  );
}
