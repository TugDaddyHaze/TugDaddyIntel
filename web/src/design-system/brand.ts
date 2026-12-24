import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";
import type {
  ConvictionTier,
  GameWeatherTelemetry,
  LeagueId,
  PortfolioTier,
  RosterStatus,
  SportFilter,
  SportsbookId,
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
  name: "TugDaddyIntel",
  shortName: "TDI",
  tagline: "Autonomous Multi-Sport Quant Intelligence & Editorial Magazine",
  subtitle: "Editorial Sportsbook Magazine · Correlated Parlay Lab · 70/30 High-Floor Portfolio",
  version: "v2.0",
  themeName: "Editorial Sportsbook Magazine",
  defaultGithubActionsUrl:
    process.env.NEXT_PUBLIC_GITHUB_ACTIONS_URL ||
    "https://github.com/tugdaddybets/sports-intel/actions",
  portfolioProfile: "70/30 High-Floor",
  guardrailSummary: "70/30 High-Floor · Max 1 Parlay/Player",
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

/**
 * Format wager stakes and payouts with exact cent precision ($X.XX) whenever
 * bankroll < $1,000 (or stake < $20) so small Kelly stakes never truncate to $0.
 */
export function formatStakeDollars(amount: number, bankroll = 100): string {
  if (!Number.isFinite(amount)) return "—";
  const abs = Math.abs(amount);
  const useCents = bankroll < 1000 || (abs > 0 && abs < 20) || Math.abs(abs - Math.round(abs)) >= 0.005;
  return formatCurrency(amount, useCents ? 2 : 0);
}

/** Compute true parlay American odds by compounding decimal odds across all legs. */
export function computeCombinedAmericanOdds(americanOddsList: readonly number[]): number {
  if (americanOddsList.length === 0) return -110;
  if (americanOddsList.length === 1) return Math.round(americanOddsList[0]!);
  let totalDec = 1.0;
  for (const odds of americanOddsList) {
    if (!Number.isFinite(odds) || odds === 0) continue;
    const dec = odds > 0 ? 1 + odds / 100 : 1 + 100 / Math.abs(odds);
    totalDec *= Math.max(1.01, dec);
  }
  if (totalDec >= 2.0) {
    return Math.round((totalDec - 1) * 100);
  }
  return Math.round(-100 / Math.max(0.01, totalDec - 1));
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

/** NFL teams playing in fixed domes or enclosed roofs — strictly zero WX badges. */
export const NFL_INDOOR_DOME_TEAMS: ReadonlySet<string> = new Set([
  "DET",
  "MIN",
  "NO",
  "ATL",
  "DAL",
  "IND",
  "HOU",
  "ARI",
  "LAR",
  "LAC",
  "LV",
]);

/** MLB teams with fixed domes or enclosed/climate-controlled roofs. */
export const MLB_INDOOR_DOME_TEAMS: ReadonlySet<string> = new Set([
  "TB",
  "TOR",
  "TEX",
  "MIA",
  "ARI",
  "HOU",
  "MIL",
]);

/** Extract home team abbreviation from matchup labels like "KC @ DET" or "MIN vs GB". */
export function extractHomeTeamAbbr(matchupLabel?: string | null): string | null {
  if (!matchupLabel) return null;
  const atMatch = matchupLabel.match(/@\s*([A-Z]{2,4})\b/i);
  if (atMatch?.[1]) return atMatch[1].toUpperCase();
  const vsMatch = matchupLabel.match(/^\s*([A-Z]{2,4})\s+vs\.?/i);
  if (vsMatch?.[1]) return vsMatch[1].toUpperCase();
  return null;
}

const KNOWN_INDOOR_VENUES: readonly string[] = [
  "ford field",
  "sofi stadium",
  "at&t stadium",
  "u.s. bank stadium",
  "us bank stadium",
  "lucas oil stadium",
  "allegiant stadium",
  "caesars superdome",
  "superdome",
  "mercedes-benz stadium",
  "state farm stadium",
  "nrg stadium",
  "tropicana field",
  "rogers centre",
  "globe life field",
  "loandepot park",
  "chase field",
  "minute maid park",
  "daikin park",
  "american family field",
  "arena",
  "garden",
  "center",
  "centre",
  "coliseum",
];

/**
 * Strictly enforce ZERO indoor weather badges:
 * Always hides weather telemetry for NBA, NHL, domed/closed-roof stadiums,
 * indoor dome home teams (DET, MIN, NO, ATL, DAL, IND, HOU, ARI, LAR, LAC, LV),
 * or indoor venues — only outdoor NFL and outdoor MLB venues qualify.
 */
export function isOutdoorWeatherEligible(
  leagueId?: LeagueId | SportFilter | null,
  telemetry?: GameWeatherTelemetry | null,
  venue?: string | null,
  severity?: WeatherSeverity | null,
  matchupLabel?: string | null,
  homeTeamAbbr?: string | null
): boolean {
  if (leagueId === "nba" || leagueId === "nhl") return false;
  const resolvedHome = (homeTeamAbbr || extractHomeTeamAbbr(matchupLabel) || "").toUpperCase();
  if (resolvedHome) {
    if (leagueId === "nfl" && NFL_INDOOR_DOME_TEAMS.has(resolvedHome)) return false;
    if (leagueId === "mlb" && MLB_INDOOR_DOME_TEAMS.has(resolvedHome)) return false;
  }
  if (telemetry) {
    if (
      telemetry.roof_type === "dome" ||
      telemetry.roof_type === "retractable_closed" ||
      telemetry.severity === "dome"
    ) {
      return false;
    }
    if (
      telemetry.condition.toLowerCase().includes("dome") ||
      telemetry.condition.toLowerCase().includes("indoor")
    ) {
      return false;
    }
  }
  if (severity === "dome") return false;
  if (venue) {
    const v = venue.toLowerCase();
    if (KNOWN_INDOOR_VENUES.some((k) => v.includes(k))) return false;
  }
  return true;
}

/** Translate raw engine guardrail cap codes into clean editorial sportsbook labels (ZERO raw enums). */
export function formatGuardrailCap(raw: string): string {
  const upper = raw.trim().toUpperCase();
  if (!upper) return "Risk Guardrail";
  if (upper.startsWith("SINGLE_PLAY_CAP")) {
    const match = raw.match(/([\d.]+%)/);
    return match ? `${match[1]} Single Cap` : "3% Single Cap";
  }
  if (upper.startsWith("TIER3_LONGSHOT_CAP") || upper.includes("LONGSHOT_CAP")) {
    const match = raw.match(/([\d.]+%)/);
    return match ? `${match[1]} Tail Cap` : "0.75% Tail Cap";
  }
  if (upper.startsWith("GAME_EXPOSURE_CAP") || upper.includes("GAME_CAP")) {
    const match = raw.match(/([\d.]+%)/);
    return match ? `${match[1]} Game Cap` : "5% Game Cap";
  }
  if (upper.startsWith("SLATE_EXPOSURE_CAP") || upper.includes("SLATE_CAP")) {
    const match = raw.match(/([\d.]+%)/);
    return match ? `${match[1]} Slate Cap` : "18% Slate Cap";
  }
  if (upper.includes("TIER_ALLOCATION_PROFILE")) {
    return "70/30 Risk Split";
  }
  if (upper.includes("NON_POSITIVE_EV") || upper.includes("ZERO_STAKE")) {
    return "No Stake (−EV)";
  }
  if (upper.includes("ROSTER_OUT") || upper.includes("OUT_ZEROED")) {
    return "Player Out · Zeroed";
  }
  if (upper.includes("MAX_PARLAY")) {
    return "Max 1 Parlay / Player";
  }
  return raw
    .replace(/_/g, " ")
    .toLowerCase()
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

/** Normalize editorial desk bylines so the live display brand always reads TugDaddyIntel. */
export function formatAuthorPersona(persona: string): string {
  return persona.replace(/TugDaddyBets/gi, BRAND.name);
}

/** Clean human-readable roster status label (never prints ACTIVE_VERIFIED). */
export function formatRosterStatus(status: RosterStatus): string {
  switch (status) {
    case "ACTIVE_VERIFIED":
      return "Active";
    case "QUESTIONABLE":
      return "Questionable";
    case "OUT":
      return "Out";
  }
}

export function formatBookShortCode(book: SportsbookId): string {
  switch (book) {
    case "fanduel":
      return "FD";
    case "draftkings":
      return "DK";
    case "hardrock":
      return "HR";
    case "betmgm":
      return "MGM";
  }
}

export interface PortfolioGradeResult {
  grade: "A+" | "A" | "A-" | "B+" | "B" | "B-" | "C+";
  score: number;
  label: string;
  color: string;
}

/** Compute bold v2.0.0 Portfolio Quant Rating letter grade from live slate EV, Brier, CLV & cap discipline. */
export function computePortfolioGrade(params: {
  expectedEvPct: number;
  brierScore: number;
  avgClvPct: number;
  exposurePct: number;
  maxCapPct?: number;
}): PortfolioGradeResult {
  const maxCap = params.maxCapPct ?? BRAND.caps.slateExposurePct;
  let pts = 72;
  pts += Math.min(14, Math.max(-8, params.expectedEvPct * 1.45));
  pts += Math.min(8, Math.max(-6, (0.24 - params.brierScore) * 90));
  pts += Math.min(6, Math.max(-5, params.avgClvPct * 2.2));
  if (params.exposurePct <= maxCap + 0.05 && params.exposurePct >= 4) {
    pts += 4;
  } else if (params.exposurePct > maxCap + 0.5) {
    pts -= 8;
  }
  const score = Math.round(Math.max(60, Math.min(99, pts)));

  if (score >= 94) return { grade: "A+", score, label: "Institutional Edge", color: "#10B981" };
  if (score >= 89) return { grade: "A", score, label: "High-Floor Alpha", color: "#10B981" };
  if (score >= 85) return { grade: "A-", score, label: "Sharp Allocation", color: "#34D399" };
  if (score >= 80) return { grade: "B+", score, label: "Balanced Edge", color: "#EAB308" };
  if (score >= 75) return { grade: "B", score, label: "Solid Floor", color: "#F59E0B" };
  if (score >= 70) return { grade: "B-", score, label: "Watch Variance", color: "#F97316" };
  return { grade: "C+", score, label: "Trim Exposure", color: "#F43F5E" };
}

