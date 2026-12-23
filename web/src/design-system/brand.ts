import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";
import type {
  ConvictionTier,
  LeagueId,
  PortfolioTier,
  SportFilter,
  SwipeCardCategory,
  WeatherSeverity,
} from "@contracts/types";

/** Merge Tailwind CSS classes safely without conflicts. */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}

export interface SportPalette {
  primary: string;
  secondary: string;
  primaryRgb: string;
  secondaryRgb: string;
  surfaceTint: string;
}

export interface SportMeta extends SportPalette {
  id: SportFilter;
  label: string;
  shortLabel: string;
  fullName: string;
  editorialTagline: string;
  primaryStatLabel: string;
  correlationFlavor: string;
}

export const SPORT_ORDER: readonly SportFilter[] = [
  "all",
  "nfl",
  "nba",
  "mlb",
  "nhl",
] as const;

export const LEAGUE_ORDER: readonly LeagueId[] = [
  "nfl",
  "nba",
  "mlb",
  "nhl",
] as const;

export const SPORT_META: Readonly<Record<SportFilter, SportMeta>> = {
  all: {
    id: "all",
    label: "All Sports",
    shortLabel: "ALL",
    fullName: "Multi-Sport Telemetry Command",
    editorialTagline:
      "Cross-league anomaly hunting, PSD Gaussian copula stacks, and 70/30 high-floor portfolio risk control.",
    primaryStatLabel: "Composite EV%",
    correlationFlavor: "Cross-Slate Portfolio Covariance",
    primary: "#EAB308",
    secondary: "#6366F1",
    primaryRgb: "234, 179, 8",
    secondaryRgb: "99, 102, 241",
    surfaceTint: "rgba(234, 179, 8, 0.08)",
  },
  nfl: {
    id: "nfl",
    label: "NFL",
    shortLabel: "NFL",
    fullName: "National Football League",
    editorialTagline:
      "EPA/play, weather script risk, Weibull in-game survival hazards, and QB-WR game-script correlation stacks.",
    primaryStatLabel: "EPA / Play",
    correlationFlavor: "QB-Pass Catcher & Game Script",
    primary: "#10B981",
    secondary: "#F59E0B",
    primaryRgb: "16, 185, 129",
    secondaryRgb: "245, 158, 11",
    surfaceTint: "rgba(16, 185, 129, 0.08)",
  },
  nba: {
    id: "nba",
    label: "NBA",
    shortLabel: "NBA",
    fullName: "National Basketball Association",
    editorialTagline:
      "Usage cascades, pace-adjusted shot quality, B2B fatigue curves, and playmaker-finisher covariance.",
    primaryStatLabel: "Usage % / TS%",
    correlationFlavor: "Assist-Points & Pace Synergy",
    primary: "#F97316",
    secondary: "#EF4444",
    primaryRgb: "249, 115, 22",
    secondaryRgb: "239, 68, 68",
    surfaceTint: "rgba(249, 115, 22, 0.08)",
  },
  mlb: {
    id: "mlb",
    label: "MLB",
    shortLabel: "MLB",
    fullName: "Major League Baseball",
    editorialTagline:
      "Statcast xwOBA divergence, barrel-rate regression alerts, park-factor wind effects, and pitcher K ladders.",
    primaryStatLabel: "xwOBA / Stuff+",
    correlationFlavor: "Lineup Stack & Pitcher K Inverse",
    primary: "#3B82F6",
    secondary: "#E11D48",
    primaryRgb: "59, 130, 246",
    secondaryRgb: "225, 29, 72",
    surfaceTint: "rgba(59, 130, 246, 0.08)",
  },
  nhl: {
    id: "nhl",
    label: "NHL",
    shortLabel: "NHL",
    fullName: "National Hockey League",
    editorialTagline:
      "5v5 xGF% territorial tilt, high-danger chance shares, power-play TOI stacks, and goalie GSAx mispricings.",
    primaryStatLabel: "xGF% / GSAx",
    correlationFlavor: "PP1 Unit & Shot-Volume Stacks",
    primary: "#06B6D4",
    secondary: "#8B5CF6",
    primaryRgb: "6, 182, 212",
    secondaryRgb: "139, 92, 246",
    surfaceTint: "rgba(6, 182, 212, 0.08)",
  },
} as const;

export const BRAND = {
  name: "TugDaddyBets",
  shortName: "TDB",
  tagline: "Autonomous Multi-Sport Quant Intelligence & Interactive Media",
  subtitle: "Obsidian Telemetry · Correlated Parlay Lab · 70/30 High-Floor Portfolio",
  version: "v2.0",
  themeName: "Obsidian Telemetry",
  defaultGithubActionsUrl:
    process.env.NEXT_PUBLIC_GITHUB_ACTIONS_URL ||
    "https://github.com/tugdaddybets/sports-intel/actions",
  portfolioProfile: "70/30 HIGH-FLOOR",
  guardrailSummary: "70/30 HIGH-FLOOR · MAX 1 PARLAY/PLAYER",
  caps: {
    singlePlayPct: 3.0,
    gameExposurePct: 5.0,
    slateExposurePct: 18.0,
    maxParlayPerPlayer: 1,
  },
} as const;

export interface ConvictionTierMeta {
  id: ConvictionTier;
  label: string;
  shortLabel: string;
  color: string;
  bgTint: string;
  borderTint: string;
  description: string;
}

export const CONVICTION_META: Readonly<Record<ConvictionTier, ConvictionTierMeta>> = {
  ELITE_ALPHA: {
    id: "ELITE_ALPHA",
    label: "Elite Alpha",
    shortLabel: "ELITE ALPHA",
    color: "#EAB308",
    bgTint: "rgba(234, 179, 8, 0.12)",
    borderTint: "rgba(234, 179, 8, 0.34)",
    description: "Top-decile de-vigged edge with clean survival and low shrinkage penalty.",
  },
  HIGH_CONVICTION: {
    id: "HIGH_CONVICTION",
    label: "High Conviction",
    shortLabel: "HIGH CONVICTION",
    color: "#10B981",
    bgTint: "rgba(16, 185, 129, 0.12)",
    borderTint: "rgba(16, 185, 129, 0.34)",
    description: "Strong positive EV supported by robust sample depth and stable script priors.",
  },
  VALUE_EDGE: {
    id: "VALUE_EDGE",
    label: "Value Edge",
    shortLabel: "VALUE EDGE",
    color: "#38BDF8",
    bgTint: "rgba(56, 189, 248, 0.12)",
    borderTint: "rgba(56, 189, 248, 0.32)",
    description: "Positive expected value play sized conservatively under fractional Kelly.",
  },
  LONGSHOT_SPRINKLE: {
    id: "LONGSHOT_SPRINKLE",
    label: "Longshot Sprinkle",
    shortLabel: "SPRINKLE",
    color: "#F97316",
    bgTint: "rgba(249, 115, 22, 0.12)",
    borderTint: "rgba(249, 115, 22, 0.34)",
    description: "Asymmetric correlated tail payoff capped tightly for portfolio variance control.",
  },
} as const;

export interface WeatherSeverityMeta {
  id: WeatherSeverity;
  label: string;
  color: string;
  bgTint: string;
  borderTint: string;
}

export const WEATHER_SEVERITY_META: Readonly<Record<WeatherSeverity, WeatherSeverityMeta>> = {
  dome: {
    id: "dome",
    label: "Dome / Controlled",
    color: "#38BDF8",
    bgTint: "rgba(56, 189, 248, 0.12)",
    borderTint: "rgba(56, 189, 248, 0.30)",
  },
  ideal: {
    id: "ideal",
    label: "Clean Conditions",
    color: "#10B981",
    bgTint: "rgba(16, 185, 129, 0.12)",
    borderTint: "rgba(16, 185, 129, 0.30)",
  },
  low: {
    id: "low",
    label: "Low Impact",
    color: "#10B981",
    bgTint: "rgba(16, 185, 129, 0.12)",
    borderTint: "rgba(16, 185, 129, 0.30)",
  },
  moderate: {
    id: "moderate",
    label: "Moderate Wind/Precip",
    color: "#F59E0B",
    bgTint: "rgba(245, 158, 11, 0.12)",
    borderTint: "rgba(245, 158, 11, 0.32)",
  },
  high: {
    id: "high",
    label: "High Script Risk",
    color: "#F43F5E",
    bgTint: "rgba(244, 63, 94, 0.14)",
    borderTint: "rgba(244, 63, 94, 0.36)",
  },
  severe: {
    id: "severe",
    label: "Severe Weather Alert",
    color: "#F43F5E",
    bgTint: "rgba(244, 63, 94, 0.18)",
    borderTint: "rgba(244, 63, 94, 0.45)",
  },
} as const;

export const PORTFOLIO_TIER_META: Readonly<
  Record<PortfolioTier, { label: string; shortLabel: string; targetWeightLabel: string; color: string }>
> = {
  core_single: {
    label: "Core Alpha Singles",
    shortLabel: "Core Single",
    targetWeightLabel: "70% Floor",
    color: "#10B981",
  },
  correlated_parlay: {
    label: "Correlated Game-Script Parlays",
    shortLabel: "Correlated Parlay",
    targetWeightLabel: "22% Upside",
    color: "#EAB308",
  },
  asymmetric_longshot: {
    label: "Asymmetric Longshots",
    shortLabel: "Longshot",
    targetWeightLabel: "8% Tail",
    color: "#F97316",
  },
} as const;

export const SWIPE_CATEGORY_META: Readonly<
  Record<SwipeCardCategory, { label: string; shortLabel: string; color: string }>
> = {
  MISPRICED_PROP: {
    label: "Mispriced Prop",
    shortLabel: "MISPRICED PROP",
    color: "#10B981",
  },
  CORRELATION_EDGE: {
    label: "Correlation Edge",
    shortLabel: "CORRELATION EDGE",
    color: "#EAB308",
  },
  REGRESSION_ALERT: {
    label: "Regression Alert",
    shortLabel: "REGRESSION ALERT",
    color: "#38BDF8",
  },
  HISTORICAL_ANOMALY: {
    label: "Historical Anomaly",
    shortLabel: "HISTORICAL ANOMALY",
    color: "#F97316",
  },
  SLATE_SHOCK: {
    label: "Slate Shock",
    shortLabel: "SLATE SHOCK",
    color: "#F43F5E",
  },
} as const;

export function getSportMeta(sport: SportFilter): SportMeta {
  return SPORT_META[sport];
}

export function formatAmericanOdds(odds: number): string {
  if (!Number.isFinite(odds)) return "—";
  const rounded = Math.round(odds);
  return rounded > 0 ? `+${rounded}` : `${rounded}`;
}

export function formatPct(value: number, decimals = 1, signed = false): string {
  if (!Number.isFinite(value)) return "—";
  const sign = signed && value > 0 ? "+" : "";
  return `${sign}${value.toFixed(decimals)}%`;
}

export function formatUnits(units: number, decimals = 2, signed = true): string {
  if (!Number.isFinite(units)) return "—";
  const sign = signed && units > 0 ? "+" : "";
  return `${sign}${units.toFixed(decimals)}u`;
}

export function formatCurrency(amount: number, decimals = 0): string {
  if (!Number.isFinite(amount)) return "—";
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(amount);
}

export function deriveWeatherSeverity(
  riskScore: number,
  roofType?: "dome" | "retractable_closed" | "outdoor"
): WeatherSeverity {
  if (roofType === "dome" || roofType === "retractable_closed") return "dome";
  if (riskScore <= 15) return "ideal";
  if (riskScore <= 35) return "low";
  if (riskScore <= 60) return "moderate";
  if (riskScore <= 80) return "high";
  return "severe";
}
