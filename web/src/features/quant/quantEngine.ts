/**
 * TugDaddyBets v2.0 Pure TypeScript Quantitative Engine (Zero-DOM).
 *
 * Designed for direct import in both:
 *   1. Dedicated Web Worker (`copula.worker.ts`) for 60fps static-mode browser simulation.
 *   2. Node / `tsx` runtime for Cross-Language Python-vs-TS Parity QA tests.
 *
 * Mirrors `backend/quant/{calibration,correlations,copula,kelly,convolution}.py`:
 *   - Exact Power De-Vigging solving q1^k + q2^k = 1 (40-iteration bisection)
 *   - Nearest-PSD correlation matrix projection (Jacobi eigendecomposition + unit diagonal)
 *   - Cholesky factorization + seeded Mulberry32 + Box-Muller 25,000-draw Gaussian Copula
 *   - Normal / LogNormal / Poisson marginal inverse CDFs + Weibull survival + Empirical Bayes tau_dyn
 *   - 4-State Macro Game-Script Regimes (Baseline + Away Blowout / Neutral / Home Blowout / Shootout)
 *   - Exact Fractional Kelly sizing (0.0 on EV <= 0 or OUT; hard 3% / 0.75% / 5% / 18% caps)
 *   - Exact 2^M Atomic Bitmask Portfolio Convolution (M <= 16) + 25k Copula fallback (M > 16)
 */

import type {
  AtomicDistributionBucket,
  AtomicPortfolioDistribution,
  BetSide,
  DistributionBin,
  DistributionType,
  GameScriptRegime,
  MonteCarloRequest,
  MonteCarloResult,
  ParlayLegInput,
  PortfolioEntry,
  PortfolioTier,
  RosterStatus,
  ScriptScenarioSnapshot,
  SimulatedLegBreakdown,
} from "@contracts/types";

// =============================================================================
// Constants
// =============================================================================

export const DEFAULT_DEVIG_ITERATIONS = 40;
export const OUT_DISQUALIFIED_PROB = 0.01;
export const PROB_EPS = 1e-4;
export const MIN_PSD_EIGENVALUE = 1e-6;
export const MAX_OFF_DIAG_CORR = 0.99;

export const DEFAULT_KELLY_FRACTION = 0.25;
export const MAX_SINGLE_PLAY_PCT = 3.0;
export const MAX_LONGSHOT_PCT = 0.75;
export const MAX_GAME_EXPOSURE_PCT = 5.0;
export const MAX_SLATE_EXPOSURE_PCT = 18.0;

export const NUM_DISTRIBUTION_BINS = 24;
export const DIST_RANGE_MIN = -3.5;
export const DIST_RANGE_MAX = 3.5;

export const EXACT_BITMASK_MAX_PROPS = 16;
export const MONTE_CARLO_FALLBACK_DRAWS = 25000;

type BucketZone = "miss" | "even" | "hit" | "jackpot";

const CANONICAL_BUCKETS: ReadonlyArray<readonly [string, number, number, BucketZone]> = [
  ["<-4u", -100.0, -4.0, "miss"],
  ["-4u..-1u", -4.0, -1.0, "miss"],
  ["-1u..+1u", -1.0, 1.0, "even"],
  ["+1u..+4u", 1.0, 4.0, "hit"],
  ["+4u..+7u", 4.0, 7.0, "hit"],
  ["+7u..+10u", 7.0, 10.0, "hit"],
  ["+10u..+14u", 10.0, 14.0, "jackpot"],
  ["+14u+", 14.0, 100.0, "jackpot"],
];

const REGIME_SPECS: ReadonlyArray<readonly [GameScriptRegime, string, number, string]> = [
  [
    "away_blowout",
    "Away Blowout",
    22.0,
    "Road side builds multi-score cushion; trailing home offense tilts pass/pace heavy.",
  ],
  [
    "neutral",
    "Neutral Script",
    34.0,
    "Balanced possession & pace distribution aligned with market baseline expectations.",
  ],
  [
    "home_blowout",
    "Home Blowout",
    24.0,
    "Home side controls script; road offense forced into high-volume comeback tempo.",
  ],
  [
    "shootout",
    "High-Event Shootout",
    20.0,
    "Elevated game tempo & scoring environment lifting offensive volume across both sides.",
  ],
];

// =============================================================================
// Internal Numeric & Math Helpers
// =============================================================================

function nowMs(): number {
  if (typeof performance !== "undefined" && typeof performance.now === "function") {
    return performance.now();
  }
  return Date.now();
}

function clamp(value: number, lo: number, hi: number): number {
  if (!Number.isFinite(value)) return lo;
  return Math.min(hi, Math.max(lo, value));
}

function clampProb(prob: number, eps = PROB_EPS): number {
  if (!Number.isFinite(prob)) return 0.5;
  return Math.min(1.0 - eps, Math.max(eps, prob));
}

function roundTo(value: number, decimals: number): number {
  if (!Number.isFinite(value)) return 0;
  const factor = 10 ** decimals;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

function floor4dp(value: number): number {
  if (!Number.isFinite(value) || value <= 0.0) return 0.0;
  return Math.floor(value * 10000.0 + 1e-12) / 10000.0;
}

/**
 * Complementary error function `erfc(x)` accurate to < 1.2e-7 across all reals
 * (Press et al. Numerical Recipes Chebyshev approximation).
 */
function erfc(x: number): number {
  const z = Math.abs(x);
  const t = 1.0 / (1.0 + 0.5 * z);
  const tau =
    t *
    Math.exp(
      -z * z -
        1.26551223 +
        t *
          (1.00002368 +
            t *
              (0.37409196 +
                t *
                  (0.09678418 +
                    t *
                      (-0.18628806 +
                        t *
                          (0.27886807 +
                            t *
                              (-1.13520398 +
                                t *
                                  (1.48851587 +
                                    t * (-0.82215223 + t * 0.17087277))))))))
    );
  return x >= 0 ? tau : 2.0 - tau;
}

/** Standard normal CDF Phi(x). */
export function normCdf(x: number): number {
  if (!Number.isFinite(x)) return x > 0 ? 1.0 : 0.0;
  return 0.5 * erfc(-x / Math.SQRT2);
}

/** Standard normal survival function 1 - Phi(x). */
export function normSf(x: number): number {
  if (!Number.isFinite(x)) return x > 0 ? 0.0 : 1.0;
  return 0.5 * erfc(x / Math.SQRT2);
}

/**
 * Standard normal inverse CDF Phi^{-1}(p) via Peter J. Acklam's rational approximation
 * (relative error < 1.15e-9 across (0, 1)).
 */
export function normPpf(pInput: number): number {
  const p = clampProb(pInput, 1e-12);

  const a1 = -3.969683028665376e1;
  const a2 = 2.209460984245205e2;
  const a3 = -2.759285104469687e2;
  const a4 = 1.38357751867269e2;
  const a5 = -3.066479806614716e1;
  const a6 = 2.506628277459239;

  const b1 = -5.447609879822406e1;
  const b2 = 1.615858368580409e2;
  const b3 = -1.556989798598866e2;
  const b4 = 6.680131188771972e1;
  const b5 = -1.328068155288572e1;

  const c1 = -7.784894002430293e-3;
  const c2 = -3.223964580411365e-1;
  const c3 = -2.400758277161838;
  const c4 = -2.549732539343734;
  const c5 = 4.374664141464968;
  const c6 = 2.938163982698783;

  const d1 = 7.784695709041462e-3;
  const d2 = 3.224671290700398e-1;
  const d3 = 2.445134137142996;
  const d4 = 3.754408661907416;

  const pLow = 0.02425;
  const pHigh = 1.0 - pLow;

  if (p < pLow) {
    const q = Math.sqrt(-2.0 * Math.log(p));
    return (
      (((((c1 * q + c2) * q + c3) * q + c4) * q + c5) * q + c6) /
      ((((d1 * q + d2) * q + d3) * q + d4) * q + 1.0)
    );
  }
  if (p <= pHigh) {
    const q = p - 0.5;
    const r = q * q;
    return (
      ((((((a1 * r + a2) * r + a3) * r + a4) * r + a5) * r + a6) * q) /
      (((((b1 * r + b2) * r + b3) * r + b4) * r + b5) * r + 1.0)
    );
  }
  const q = Math.sqrt(-2.0 * Math.log(1.0 - p));
  return -(
    (((((c1 * q + c2) * q + c3) * q + c4) * q + c5) * q + c6) /
    ((((d1 * q + d2) * q + d3) * q + d4) * q + 1.0)
  );
}

/** Log-space Poisson CDF P(X <= k) table for k = 0..kMax without underflow. */
function buildPoissonCdfTable(lam: number, kMax: number): Float64Array {
  const table = new Float64Array(kMax + 1);
  const safeLam = Math.max(lam, 1e-6);
  const logLam = Math.log(safeLam);
  let logFact = 0.0;
  let running = 0.0;
  for (let k = 0; k <= kMax; k++) {
    if (k > 0) logFact += Math.log(k);
    const pmf = Math.exp(-safeLam + k * logLam - logFact);
    running = Math.min(1.0, running + (Number.isFinite(pmf) ? pmf : 0.0));
    table[k] = running;
  }
  if (kMax >= 0) {
    table[kMax] = 1.0;
  }
  return table;
}

/** Exact Poisson survival P(X > kFloor) = 1 - P(X <= kFloor). */
function poissonSf(kFloor: number, lam: number): number {
  const safeLam = Math.max(lam, 1e-4);
  if (kFloor < 0) return 1.0;
  if (safeLam > 250.0) {
    // Continuity-corrected normal approximation for very large lambda
    const z = (kFloor + 0.5 - safeLam) / Math.sqrt(safeLam);
    return normSf(z);
  }
  const logLam = Math.log(safeLam);
  let logFact = 0.0;
  let cdf = 0.0;
  for (let k = 0; k <= kFloor; k++) {
    if (k > 0) logFact += Math.log(k);
    const term = Math.exp(-safeLam + k * logLam - logFact);
    if (Number.isFinite(term)) cdf += term;
    if (cdf >= 1.0 - 1e-12) return 0.0;
  }
  return clamp(1.0 - cdf, 0.0, 1.0);
}

/** Binary search returning first index i where sortedArr[i] >= target. */
function searchSorted(sortedArr: Float64Array, target: number): number {
  let lo = 0;
  let hi = sortedArr.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if ((sortedArr[mid] ?? 1.0) < target) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

/** Linear-interpolated percentile matching `numpy.percentile`. */
function percentile(values: Float64Array, pct: number): number {
  const n = values.length;
  if (n === 0) return 0;
  const copy = Float64Array.from(values);
  copy.sort();
  const idx = clamp((pct / 100.0) * (n - 1), 0, n - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  const frac = idx - lo;
  return (copy[lo] ?? 0) * (1.0 - frac) + (copy[hi] ?? 0) * frac;
}

// =============================================================================
// 1. Seeded PRNG (Mulberry32) + Box-Muller Standard Normal Generator
// =============================================================================

/** Seeded 32-bit Mulberry32 PRNG returning floats in (0, 1). */
export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Deterministic 32-bit FNV-1a string hash for reproducible request seeding. */
function hashStringToSeed(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function deterministicRequestSeed(req: MonteCarloRequest): number {
  const nSims = req.num_simulations ?? 25000;
  const modelMode = req.model_mode ?? "adj";
  const parts = [
    req.league_id,
    req.game_id,
    modelMode,
    String(nSims),
    ...req.legs.map(
      (leg) => `${leg.entity_id}:${leg.stat_key}:${leg.side ?? "over"}:${leg.line.toFixed(2)}`
    ),
  ];
  return hashStringToSeed(parts.join("|"));
}

/** Fill a flat `Float64Array` of length `count` with i.i.d. N(0, 1) draws via Box-Muller. */
function fillStandardNormals(out: Float64Array, seed: number): void {
  const rng = mulberry32(seed);
  const n = out.length;
  let i = 0;
  while (i < n) {
    const u1 = Math.max(1e-12, rng());
    const u2 = rng();
    const radius = Math.sqrt(-2.0 * Math.log(u1));
    const theta = 2.0 * Math.PI * u2;
    out[i] = radius * Math.cos(theta);
    if (i + 1 < n) {
      out[i + 1] = radius * Math.sin(theta);
    }
    i += 2;
  }
}

// =============================================================================
// 2. Odds Conversion & Exact Power De-Vigging (q1^k + q2^k = 1)
// =============================================================================

export function normalizeAmericanOdds(odds: number): number {
  if (!Number.isFinite(odds)) return -110;
  const rounded = Math.round(odds);
  if (rounded <= -100 || rounded >= 100) return rounded;
  return rounded < 0 ? -100 : 100;
}

export function americanToDecimal(odds: number): number {
  const normOdds = normalizeAmericanOdds(odds);
  if (normOdds < 0) {
    return 1.0 + 100.0 / -normOdds;
  }
  return 1.0 + normOdds / 100.0;
}

export function decimalToAmerican(decimalOdds: number): number {
  if (!Number.isFinite(decimalOdds) || decimalOdds <= 1.0001) {
    return -10000;
  }
  if (decimalOdds >= 2.0) {
    const raw = Math.round((decimalOdds - 1.0) * 100.0);
    return Math.max(100, Math.min(50000, raw));
  }
  const raw = -Math.round(100.0 / (decimalOdds - 1.0));
  return Math.min(-100, Math.max(-50000, raw));
}

export function probToFairAmericanOdds(prob: number): number {
  const p = clampProb(prob, 1e-4);
  return decimalToAmerican(1.0 / p);
}

/** Strictly decimal implied probability in (0, 1). */
export function americanToImpliedProb(odds: number): number {
  const normOdds = normalizeAmericanOdds(odds);
  if (normOdds < 0) {
    const absOdds = -normOdds;
    return absOdds / (absOdds + 100.0);
  }
  return 100.0 / (normOdds + 100.0);
}

export function stepAmericanOdds(odds: number, delta: number): number {
  if (delta === 0) return normalizeAmericanOdds(odds);
  const normOdds = normalizeAmericanOdds(odds);
  const linearPos = normOdds >= 100 ? normOdds - 100 : normOdds + 100;
  const nextPos = linearPos + Math.trunc(delta);
  if (nextPos > 0) return 100 + nextPos;
  if (nextPos < 0) return -100 + nextPos;
  return delta > 0 ? 100 : -100;
}

export function deriveOppositeAmericanOdds(odds: number, targetOverround = 0.047619): number {
  const q1 = americanToImpliedProb(odds);
  const q2 = Math.min(0.98, Math.max(0.02, 1.0 + Math.max(0.0, targetOverround) - q1));
  return decimalToAmerican(1.0 / q2);
}

export interface PowerDevigPairResult {
  p1: number;
  p2: number;
  vigHoldPct: number;
}

/** Exact two-way Power De-Vig solving q1^k + q2^k = 1 via 40-step bisection. */
export function powerDevigPair(
  odds1: number,
  odds2: number,
  iterations = DEFAULT_DEVIG_ITERATIONS
): PowerDevigPairResult {
  const q1 = clampProb(americanToImpliedProb(odds1), 1e-6);
  const q2 = clampProb(americanToImpliedProb(odds2), 1e-6);
  const qSum = q1 + q2;
  const vigHoldPct = qSum > 1.0 ? Math.max(0.0, (1.0 - 1.0 / qSum) * 100.0) : 0.0;

  if (Math.abs(qSum - 1.0) <= 1e-12) {
    const total = q1 + q2;
    return { p1: q1 / total, p2: q2 / total, vigHoldPct: 0.0 };
  }

  const iters = Math.max(40, Math.trunc(iterations));
  let lo: number;
  let hi: number;
  if (qSum > 1.0) {
    lo = 1.0;
    hi = 2.0;
    while (q1 ** hi + q2 ** hi > 1.0 && hi < 128.0) {
      hi *= 2.0;
    }
  } else {
    hi = 1.0;
    lo = 0.5;
    while (q1 ** lo + q2 ** lo < 1.0 && lo > 1e-4) {
      lo *= 0.5;
    }
  }

  for (let i = 0; i < iters; i++) {
    const mid = 0.5 * (lo + hi);
    const val = q1 ** mid + q2 ** mid;
    if (val > 1.0) {
      lo = mid;
    } else {
      hi = mid;
    }
  }

  const k = 0.5 * (lo + hi);
  const rawP1 = q1 ** k;
  const rawP2 = q2 ** k;
  const normSum = rawP1 + rawP2;
  if (normSum <= 0.0 || !Number.isFinite(normSum)) {
    return { p1: 0.5, p2: 0.5, vigHoldPct: Math.min(30.0, vigHoldPct) };
  }
  return {
    p1: rawP1 / normSum,
    p2: rawP2 / normSum,
    vigHoldPct: Math.min(30.0, vigHoldPct),
  };
}

/**
 * Solve q1^k + q2^k = 1 via 40-step bisection, returning strict decimal probability `p1` in (0, 1).
 * For symmetric odds (e.g. `powerDevig(-110, -110)`), returns `0.5` exactly.
 */
export function powerDevig(
  odds1: number,
  odds2: number,
  iterations = DEFAULT_DEVIG_ITERATIONS
): number {
  return powerDevigPair(odds1, odds2, iterations).p1;
}

// =============================================================================
// 3. Marginal Probabilities, Weibull Survival & Empirical Bayes Shrinkage
// =============================================================================

export function marginalHitProbability(
  mean: number,
  std: number,
  line: number,
  side: BetSide,
  distributionType: DistributionType = "normal"
): number {
  if (!Number.isFinite(mean) || !Number.isFinite(std) || !Number.isFinite(line)) {
    return 0.5;
  }
  const safeStd = Math.max(std, 1e-4);
  let pOver: number;

  if (distributionType === "lognormal") {
    const safeMean = Math.max(mean, 1e-3);
    if (line <= 0.0) {
      pOver = 1.0 - PROB_EPS;
    } else {
      const varianceRatio = (safeStd / safeMean) ** 2;
      const sigmaLn = Math.sqrt(Math.log1p(varianceRatio));
      const muLn = Math.log(safeMean) - 0.5 * sigmaLn * sigmaLn;
      const z = (Math.log(line) - muLn) / Math.max(sigmaLn, 1e-6);
      pOver = normSf(z);
    }
  } else if (distributionType === "poisson") {
    const lam = Math.max(mean, 1e-4);
    const kFloor = Math.floor(line);
    pOver = poissonSf(kFloor, lam);
  } else {
    const z = (line - mean) / safeStd;
    pOver = normSf(z);
  }

  if (side === "over" || side === "home") {
    return clampProb(pOver, 1e-4);
  }
  return clampProb(1.0 - pOver, 1e-4);
}

export function computeWeibullSurvivalProb(
  pRaw: number,
  hazardRate: number,
  side: BetSide = "over",
  rosterStatus: RosterStatus = "ACTIVE_VERIFIED",
  pExitOver = 0.05,
  pExitUnder = 0.92
): number {
  if (rosterStatus === "OUT") {
    return OUT_DISQUALIFIED_PROB;
  }
  const pClean = clampProb(pRaw, 1e-4);
  const h = Number.isFinite(hazardRate) ? Math.min(0.5, Math.max(0.0, hazardRate)) : 0.03;
  const pExit = side === "under" ? pExitUnder : pExitOver;
  return clampProb((1.0 - h) * pClean + h * pExit, 1e-4);
}

export function applyMarketShrinkage(
  pSurv: number,
  pMktNovig: number,
  tauDyn: number,
  rosterStatus: RosterStatus = "ACTIVE_VERIFIED"
): number {
  if (rosterStatus === "OUT") {
    return OUT_DISQUALIFIED_PROB;
  }
  const pS = clampProb(pSurv, 1e-4);
  const pM = clampProb(pMktNovig, 1e-4);
  const tau = Number.isFinite(tauDyn) ? Math.min(1.0, Math.max(0.0, tauDyn)) : 0.22;
  return clampProb((1.0 - tau) * pS + tau * pM, 1e-4);
}

// =============================================================================
// 4. Nearest-PSD Projection (Jacobi Eigendecomposition) & Cholesky
// =============================================================================

function createIdentityMatrix(n: number): number[][] {
  return Array.from({ length: n }, (_, i) =>
    Array.from({ length: n }, (_, j) => (i === j ? 1.0 : 0.0))
  );
}

function jacobiEigenSymmetric(input: number[][]): {
  eigenvalues: number[];
  eigenvectors: number[][];
} {
  const n = input.length;
  const a: number[][] = input.map((row) => row.slice());
  const v: number[][] = createIdentityMatrix(n);

  if (n <= 1) {
    return {
      eigenvalues: n === 1 ? [a[0]?.[0] ?? 1.0] : [],
      eigenvectors: v,
    };
  }

  const maxIter = Math.max(100, 50 * n * n);
  for (let iter = 0; iter < maxIter; iter++) {
    let p = 0;
    let q = 1;
    let maxAbs = 0.0;
    for (let i = 0; i < n; i++) {
      const rowI = a[i]!;
      for (let j = i + 1; j < n; j++) {
        const val = Math.abs(rowI[j] ?? 0.0);
        if (val > maxAbs) {
          maxAbs = val;
          p = i;
          q = j;
        }
      }
    }

    if (maxAbs < 1e-12) break;

    const app = a[p]![p]!;
    const aqq = a[q]![q]!;
    const apq = a[p]![q]!;

    const tau = (aqq - app) / (2.0 * apq);
    const t =
      tau >= 0
        ? 1.0 / (tau + Math.sqrt(1.0 + tau * tau))
        : -1.0 / (-tau + Math.sqrt(1.0 + tau * tau));
    const c = 1.0 / Math.sqrt(1.0 + t * t);
    const s = t * c;

    a[p]![p] = app - t * apq;
    a[q]![q] = aqq + t * apq;
    a[p]![q] = 0.0;
    a[q]![p] = 0.0;

    for (let k = 0; k < n; k++) {
      if (k !== p && k !== q) {
        const akp = a[k]![p]!;
        const akq = a[k]![q]!;
        const newAkp = c * akp - s * akq;
        const newAkq = s * akp + c * akq;
        a[k]![p] = newAkp;
        a[p]![k] = newAkp;
        a[k]![q] = newAkq;
        a[q]![k] = newAkq;
      }
    }

    for (let k = 0; k < n; k++) {
      const vkp = v[k]![p]!;
      const vkq = v[k]![q]!;
      v[k]![p] = c * vkp - s * vkq;
      v[k]![q] = s * vkp + c * vkq;
    }
  }

  const eigenvalues = Array.from({ length: n }, (_, i) => a[i]![i]!);
  return { eigenvalues, eigenvectors: v };
}

/** Lower-triangular Cholesky decomposition L such that L * L^T = matrix. */
export function choleskyDecompose(matrix: number[][]): number[][] {
  const n = matrix.length;
  const L: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0.0));

  for (let i = 0; i < n; i++) {
    const rowI = matrix[i];
    if (!rowI || rowI.length !== n) {
      throw new Error(`Cholesky expects a square ${n}x${n} matrix`);
    }
    for (let j = 0; j <= i; j++) {
      let sum = 0.0;
      const li = L[i]!;
      const lj = L[j]!;
      for (let k = 0; k < j; k++) {
        sum += li[k]! * lj[k]!;
      }
      if (i === j) {
        const diag = rowI[i]! - sum;
        if (!Number.isFinite(diag) || diag <= 0.0) {
          throw new Error(`Matrix is not strictly positive definite at index ${i} (diag=${diag})`);
        }
        li[j] = Math.sqrt(diag);
      } else {
        li[j] = (rowI[j]! - sum) / lj[j]!;
      }
    }
  }
  return L;
}

export interface PsdProjectionResult {
  matrix: number[][];
  minEigenvalue: number;
}

/**
 * Project any square matrix to the nearest strictly positive-definite correlation matrix.
 * Mirrors `backend/quant/correlations.py::nearest_psd_correlation`.
 */
export function nearestPsdCorrelation(
  matrix: number[][],
  minEigenvalue = MIN_PSD_EIGENVALUE,
  maxOffDiag = MAX_OFF_DIAG_CORR
): PsdProjectionResult {
  const n = matrix.length;
  if (n === 0) return { matrix: [], minEigenvalue: 1.0 };
  if (n === 1) return { matrix: [[1.0]], minEigenvalue: 1.0 };

  for (let i = 0; i < n; i++) {
    if (!matrix[i] || matrix[i]!.length !== n) {
      throw new Error(`Correlation matrix must be square ${n}x${n}`);
    }
  }

  const clean: number[][] = Array.from({ length: n }, (_, i) =>
    Array.from({ length: n }, (_, j) => {
      if (i === j) return 1.0;
      const rawA = matrix[i]![j]!;
      const rawB = matrix[j]![i]!;
      const a = Number.isFinite(rawA) ? rawA : 0.0;
      const b = Number.isFinite(rawB) ? rawB : 0.0;
      return clamp(0.5 * (a + b), -maxOffDiag, maxOffDiag);
    })
  );

  const floorVal = Math.max(minEigenvalue, 1e-8);
  const internalFloor = Math.max(floorVal * 2.0, 2e-6);

  const { eigenvalues, eigenvectors } = jacobiEigenSymmetric(clean);
  const minRawEig = Math.min(...eigenvalues);

  let corr: number[][];
  if (minRawEig < internalFloor) {
    const floored = eigenvalues.map((ev) => Math.max(ev, internalFloor));
    const rebuilt: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0.0));
    for (let i = 0; i < n; i++) {
      for (let j = i; j < n; j++) {
        let sum = 0.0;
        for (let k = 0; k < n; k++) {
          sum += eigenvectors[i]![k]! * floored[k]! * eigenvectors[j]![k]!;
        }
        rebuilt[i]![j] = sum;
        rebuilt[j]![i] = sum;
      }
    }
    const diagSqrt = Array.from({ length: n }, (_, i) =>
      Math.sqrt(Math.max(rebuilt[i]![i]!, 1e-12))
    );
    corr = Array.from({ length: n }, (_, i) =>
      Array.from({ length: n }, (_, j) => {
        if (i === j) return 1.0;
        return clamp(rebuilt[i]![j]! / (diagSqrt[i]! * diagSqrt[j]!), -maxOffDiag, maxOffDiag);
      })
    );
  } else {
    corr = clean.map((row) => row.slice());
  }

  // Exact symmetrization + diagonal verification
  for (let i = 0; i < n; i++) {
    corr[i]![i] = 1.0;
    for (let j = i + 1; j < n; j++) {
      const sym = clamp(0.5 * (corr[i]![j]! + corr[j]![i]!), -maxOffDiag, maxOffDiag);
      corr[i]![j] = sym;
      corr[j]![i] = sym;
    }
  }

  let actualMinEig = Math.min(...jacobiEigenSymmetric(corr).eigenvalues);
  if (actualMinEig < floorVal) {
    const target = floorVal * 1.5;
    const denom = Math.max(1.0 - actualMinEig, 1e-9);
    const t = clamp((target - actualMinEig) / denom, 0.0, 1.0);
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        corr[i]![j] = i === j ? 1.0 : (1.0 - t) * corr[i]![j]!;
      }
    }
    actualMinEig = Math.min(...jacobiEigenSymmetric(corr).eigenvalues);
  }

  // Verify Cholesky unconditionally succeeds
  try {
    choleskyDecompose(corr);
  } catch {
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        corr[i]![j] = i === j ? 1.0 : 0.99 * corr[i]![j]!;
      }
    }
    actualMinEig = Math.min(...jacobiEigenSymmetric(corr).eigenvalues);
  }

  return { matrix: corr, minEigenvalue: actualMinEig };
}

// =============================================================================
// 5. Exact Fractional Kelly Sizing & Hard Guardrails (3% / 0.75% / 5% / 18%)
// =============================================================================

export interface KellySizingResult {
  evPct: number;
  kellyRawPct: number;
  recommendedStakePct: number;
  recommendedStakeDollars: number;
  recommendedUnits: number;
  guardrailCapsApplied: string[];
}

export interface SlateBetCandidate {
  entryId: string;
  gameId: string;
  tier: PortfolioTier;
  winProb: number;
  decimalOdds: number;
  rosterStatus?: RosterStatus;
  tierBudgetMultiplier?: number;
}

export interface SlateKellyAllocation {
  stakesPct: Record<string, number>;
  units: Record<string, number>;
  kellyRawPct: Record<string, number>;
  capsApplied: Record<string, string[]>;
  gameExposuresPct: Record<string, number>;
  totalAllocatedPct: number;
}

export function computeEvPct(winProb: number, decimalOdds: number): number {
  if (!Number.isFinite(winProb) || !Number.isFinite(decimalOdds)) {
    return -100.0;
  }
  const p = clamp(winProb, 0.0, 1.0);
  const d = Math.max(1.0, decimalOdds);
  return (p * d - 1.0) * 100.0;
}

/** Exact full Kelly fraction f* = max(0, (b*p - (1 - p)) / b). Strictly 0 on EV <= 0. */
export function computeFullKellyFraction(winProb: number, decimalOdds: number): number {
  if (!Number.isFinite(winProb) || !Number.isFinite(decimalOdds)) return 0.0;
  if (winProb <= 0.0 || decimalOdds <= 1.0) return 0.0;
  if (winProb >= 1.0) return 1.0;
  const b = decimalOdds - 1.0;
  const ev = winProb * b - (1.0 - winProb);
  if (ev <= 0.0) return 0.0;
  return clamp(ev / b, 0.0, 1.0);
}

export function computeSingleKelly(params: {
  winProb: number;
  americanOdds?: number;
  decimalOdds?: number;
  bankroll?: number;
  kellyFraction?: number;
  tier?: PortfolioTier;
  rosterStatus?: RosterStatus;
  singleCapPct?: number;
  longshotCapPct?: number;
}): KellySizingResult {
  const {
    winProb,
    americanOdds,
    decimalOdds,
    bankroll = 10000.0,
    kellyFraction = DEFAULT_KELLY_FRACTION,
    tier = "core_single",
    rosterStatus = "ACTIVE_VERIFIED",
    singleCapPct = MAX_SINGLE_PLAY_PCT,
    longshotCapPct = MAX_LONGSHOT_PCT,
  } = params;

  let dec: number;
  if (decimalOdds !== undefined) {
    dec = decimalOdds;
  } else if (americanOdds !== undefined) {
    dec = americanToDecimal(americanOdds);
  } else {
    throw new Error("Either americanOdds or decimalOdds must be provided");
  }

  const safeBankroll = Number.isFinite(bankroll) ? Math.max(0.0, bankroll) : 10000.0;
  const safeKf = Number.isFinite(kellyFraction) ? clamp(kellyFraction, 0.0, 1.0) : 0.25;
  const evPct = computeEvPct(winProb, dec);

  if (rosterStatus === "OUT") {
    return {
      evPct: roundTo(evPct, 2),
      kellyRawPct: 0.0,
      recommendedStakePct: 0.0,
      recommendedStakeDollars: 0.0,
      recommendedUnits: 0.0,
      guardrailCapsApplied: ["ROSTER_OUT_DISQUALIFIED"],
    };
  }

  const fullKelly = computeFullKellyFraction(winProb, dec);
  if (evPct <= 0.0 || fullKelly <= 0.0 || safeKf <= 0.0) {
    return {
      evPct: roundTo(evPct, 2),
      kellyRawPct: 0.0,
      recommendedStakePct: 0.0,
      recommendedStakeDollars: 0.0,
      recommendedUnits: 0.0,
      guardrailCapsApplied: ["ZERO_STAKE_NON_POSITIVE_EV"],
    };
  }

  const kellyRawPct = fullKelly * 100.0;
  let stakePct = kellyRawPct * safeKf;
  const caps: string[] = [];

  const effectiveCap =
    tier === "asymmetric_longshot" ? Math.min(singleCapPct, longshotCapPct) : singleCapPct;
  if (stakePct > effectiveCap) {
    stakePct = effectiveCap;
    if (tier === "asymmetric_longshot") {
      caps.push(`TIER3_LONGSHOT_CAP_${longshotCapPct.toFixed(2)}%`);
    } else {
      caps.push(`SINGLE_PLAY_CAP_${singleCapPct.toFixed(1)}%`);
    }
  }

  stakePct = Math.min(effectiveCap, floor4dp(stakePct));
  const units = stakePct;
  const dollars = roundTo(safeBankroll * (stakePct / 100.0), 2);

  return {
    evPct: roundTo(evPct, 2),
    kellyRawPct: roundTo(kellyRawPct, 4),
    recommendedStakePct: stakePct,
    recommendedStakeDollars: dollars,
    recommendedUnits: units,
    guardrailCapsApplied: caps,
  };
}

/**
 * Allocate Fractional Kelly across an entire portfolio slate enforcing
 * 3.0% single / 0.75% Tier-3 longshot / 5.0% per-game / 18.0% total slate caps.
 */
export function allocateSlateKelly(
  candidates: readonly SlateBetCandidate[],
  options?: {
    kellyFraction?: number;
    maxSinglePct?: number;
    maxLongshotPct?: number;
    maxGamePct?: number;
    maxSlatePct?: number;
  }
): SlateKellyAllocation {
  const kellyFraction = options?.kellyFraction ?? DEFAULT_KELLY_FRACTION;
  const maxSinglePct = options?.maxSinglePct ?? MAX_SINGLE_PLAY_PCT;
  const maxLongshotPct = options?.maxLongshotPct ?? MAX_LONGSHOT_PCT;
  const maxGamePct = options?.maxGamePct ?? MAX_GAME_EXPOSURE_PCT;
  const maxSlatePct = options?.maxSlatePct ?? MAX_SLATE_EXPOSURE_PCT;

  const stakes: Record<string, number> = {};
  const kellyRaw: Record<string, number> = {};
  const caps: Record<string, string[]> = {};
  const gameToEntries = new Map<string, string[]>();

  for (const cand of candidates) {
    const sizing = computeSingleKelly({
      winProb: cand.winProb,
      decimalOdds: cand.decimalOdds,
      kellyFraction,
      tier: cand.tier,
      rosterStatus: cand.rosterStatus ?? "ACTIVE_VERIFIED",
      singleCapPct: maxSinglePct,
      longshotCapPct: maxLongshotPct,
    });
    const mult = clamp(cand.tierBudgetMultiplier ?? 1.0, 0.0, 1.0);
    const shapedStake = floor4dp(sizing.recommendedStakePct * mult);
    const entryCaps = [...sizing.guardrailCapsApplied];
    if (shapedStake > 0.0 && mult < 0.9999) {
      entryCaps.push("TIER_ALLOCATION_PROFILE_70_30");
    }

    stakes[cand.entryId] = shapedStake;
    kellyRaw[cand.entryId] = sizing.kellyRawPct;
    caps[cand.entryId] = entryCaps;
    const list = gameToEntries.get(cand.gameId) ?? [];
    list.push(cand.entryId);
    gameToEntries.set(cand.gameId, list);
  }

  // Pass 2: Hard per-game correlated exposure cap (<= 5.0%)
  for (const entryIds of gameToEntries.values()) {
    const gameSum = entryIds.reduce((acc, eid) => acc + (stakes[eid] ?? 0.0), 0.0);
    if (gameSum > maxGamePct) {
      const scale = maxGamePct / gameSum;
      for (const eid of entryIds) {
        const current = stakes[eid] ?? 0.0;
        if (current > 0.0) {
          stakes[eid] = floor4dp(current * scale);
          const tag = `GAME_EXPOSURE_CAP_${maxGamePct.toFixed(1)}%`;
          const entryCaps = caps[eid] ?? [];
          if (!entryCaps.includes(tag)) entryCaps.push(tag);
          caps[eid] = entryCaps;
        }
      }
    }
  }

  // Pass 3: Hard total slate exposure cap (<= 18.0%)
  const totalSum = Object.values(stakes).reduce((acc, v) => acc + v, 0.0);
  if (totalSum > maxSlatePct) {
    const scale = maxSlatePct / totalSum;
    for (const eid of Object.keys(stakes)) {
      const current = stakes[eid] ?? 0.0;
      if (current > 0.0) {
        stakes[eid] = floor4dp(current * scale);
        const tag = `SLATE_EXPOSURE_CAP_${maxSlatePct.toFixed(1)}%`;
        const entryCaps = caps[eid] ?? [];
        if (!entryCaps.includes(tag)) entryCaps.push(tag);
        caps[eid] = entryCaps;
      }
    }
  }

  const gameExposures: Record<string, number> = {};
  for (const [gameId, entryIds] of gameToEntries.entries()) {
    const gExp = roundTo(
      entryIds.reduce((acc, eid) => acc + (stakes[eid] ?? 0.0), 0.0),
      4
    );
    gameExposures[gameId] = Math.min(maxGamePct, gExp);
  }

  const totalAllocated = Math.min(
    maxSlatePct,
    roundTo(
      Object.values(stakes).reduce((acc, v) => acc + v, 0.0),
      4
    )
  );
  const units: Record<string, number> = {};
  for (const [eid, val] of Object.entries(stakes)) {
    units[eid] = roundTo(val, 4);
  }

  return {
    stakesPct: stakes,
    units,
    kellyRawPct: kellyRaw,
    capsApplied: caps,
    gameExposuresPct: gameExposures,
    totalAllocatedPct: totalAllocated,
  };
}

// =============================================================================
// 6. 25,000-Draw Gaussian Copula Parlay Simulator (Exact Python Parity)
// =============================================================================

function invertMarginal(zCol: Float64Array, leg: ParlayLegInput): Float64Array {
  const n = zCol.length;
  const out = new Float64Array(n);
  const mu = leg.projected_mean;
  const sigma = Math.max(leg.projected_std, 1e-4);
  const distType = leg.distribution_type ?? "normal";

  if (distType === "lognormal") {
    const safeMu = Math.max(mu, 1e-3);
    const sigmaLn = Math.sqrt(Math.log1p((sigma / safeMu) ** 2));
    const muLn = Math.log(safeMu) - 0.5 * sigmaLn * sigmaLn;
    for (let i = 0; i < n; i++) {
      out[i] = Math.exp(muLn + sigmaLn * zCol[i]!);
    }
    return out;
  }

  if (distType === "poisson") {
    const lam = Math.max(mu, 1e-4);
    if (lam <= 250.0) {
      const kMax = Math.ceil(lam + 8.0 * Math.sqrt(Math.max(lam, 1.0)) + 15.0);
      const cdfTable = buildPoissonCdfTable(lam, kMax);
      for (let i = 0; i < n; i++) {
        const u = clampProb(normCdf(zCol[i]!), 1e-9);
        out[i] = searchSorted(cdfTable, u);
      }
      return out;
    }
    const sqrtLam = Math.sqrt(lam);
    for (let i = 0; i < n; i++) {
      out[i] = Math.max(0.0, Math.round(lam + sqrtLam * zCol[i]!));
    }
    return out;
  }

  for (let i = 0; i < n; i++) {
    out[i] = mu + sigma * zCol[i]!;
  }
  return out;
}

function computeLegCalibratedProb(
  leg: ParlayLegInput,
  modelMode: "adj" | "raw",
  applyWeibullSurvival: boolean,
  applyMarketShrinkageFlag: boolean,
  meanOverride?: number
): { pRaw: number; pEff: number; pNovig: number } {
  const effMean = meanOverride !== undefined ? meanOverride : leg.projected_mean;
  const side = leg.side ?? "over";
  const distType = leg.distribution_type ?? "normal";
  const pRaw = marginalHitProbability(effMean, leg.projected_std, leg.line, side, distType);

  const oppOdds =
    leg.opp_american_odds !== undefined && leg.opp_american_odds !== null
      ? normalizeAmericanOdds(leg.opp_american_odds)
      : deriveOppositeAmericanOdds(leg.american_odds);
  const pNovig = powerDevig(leg.american_odds, oppOdds);

  if (modelMode === "raw") {
    return { pRaw, pEff: pRaw, pNovig };
  }

  const hazardPct = leg.weibull_hazard_pct ?? 3.0;
  const tauPct = leg.shrinkage_tau_pct ?? 22.0;

  const pStep = applyWeibullSurvival
    ? computeWeibullSurvivalProb(pRaw, hazardPct / 100.0, side)
    : pRaw;
  const pEff = applyMarketShrinkageFlag
    ? applyMarketShrinkage(pStep, pNovig, tauPct / 100.0)
    : pStep;

  return { pRaw, pEff, pNovig };
}

function evaluateCopulaJointProb(
  zFlat: Float64Array,
  nSims: number,
  legs: readonly ParlayLegInput[],
  pEff: Float64Array
): { jointProb: number; minMargin: Float64Array } {
  const k = legs.length;
  const minMargin = new Float64Array(nSims);

  if (k === 1) {
    const p0 = pEff[0] ?? 0.5;
    const isOver = (legs[0]?.side ?? "over") === "over";
    const thresh = isOver ? normPpf(1.0 - p0) : normPpf(p0);
    for (let i = 0; i < nSims; i++) {
      const zVal = zFlat[i]!;
      minMargin[i] = isOver ? zVal - thresh : thresh - zVal;
    }
    return { jointProb: p0, minMargin };
  }

  const thresholds = new Float64Array(k);
  const isOverArr = new Uint8Array(k);
  let pSum = 0.0;
  let pMin = 1.0;

  for (let j = 0; j < k; j++) {
    const pj = clampProb(pEff[j] ?? 0.5, 1e-6);
    pSum += pj;
    if (pj < pMin) pMin = pj;
    const isOver = (legs[j]?.side ?? "over") === "over";
    isOverArr[j] = isOver ? 1 : 0;
    thresholds[j] = isOver ? normPpf(1.0 - pj) : normPpf(pj);
  }

  let hitCount = 0;
  for (let i = 0; i < nSims; i++) {
    const base = i * k;
    let rowMin = Infinity;
    for (let j = 0; j < k; j++) {
      const zVal = zFlat[base + j]!;
      const margin = isOverArr[j] === 1 ? zVal - thresholds[j]! : thresholds[j]! - zVal;
      if (margin < rowMin) rowMin = margin;
    }
    minMargin[i] = rowMin;
    if (rowMin > 0.0) hitCount++;
  }

  const mcProb = hitCount / nSims;
  const frechetLo = Math.max(0.0, pSum - (k - 1));
  const boundedProb = clamp(mcProb, frechetLo, pMin);
  return { jointProb: boundedProb, minMargin };
}

function regimeMeanMultiplier(
  regime: GameScriptRegime,
  leg: ParlayLegInput,
  primaryTeam: string
): number {
  if (regime === "baseline" || regime === "neutral") return 1.0;
  const statL = leg.stat_key.toLowerCase();
  const isRushingOrControl =
    statL.includes("rush") || statL.includes("save") || statL.includes("rebound");
  const isPassOrScoring =
    statL.includes("pass") ||
    statL.includes("rec") ||
    statL.includes("point") ||
    statL.includes("shot") ||
    statL.includes("goal") ||
    statL.includes("base") ||
    statL.includes("hit") ||
    statL.includes("assist");

  if (regime === "shootout") {
    if (statL.includes("strikeout")) return 0.94;
    return isPassOrScoring ? 1.11 : 1.05;
  }

  const isPrimaryTeam = leg.team_abbr === primaryTeam;
  const teamLeading =
    (regime === "home_blowout" && isPrimaryTeam) ||
    (regime === "away_blowout" && !isPrimaryTeam);
  if (teamLeading) {
    return isRushingOrControl ? 1.09 : 0.96;
  }
  return isRushingOrControl ? 0.9 : 1.08;
}

function buildDistributionBins(
  indMargin: Float64Array,
  corrMargin: Float64Array
): DistributionBin[] {
  const nSims = indMargin.length;
  const span = DIST_RANGE_MAX - DIST_RANGE_MIN;
  const binWidth = span / NUM_DISTRIBUTION_BINS;
  const indCounts = new Int32Array(NUM_DISTRIBUTION_BINS);
  const corrCounts = new Int32Array(NUM_DISTRIBUTION_BINS);

  for (let i = 0; i < nSims; i++) {
    const indClip = clamp(indMargin[i]!, DIST_RANGE_MIN, DIST_RANGE_MAX);
    const corrClip = clamp(corrMargin[i]!, DIST_RANGE_MIN, DIST_RANGE_MAX);
    const indIdx = Math.min(
      NUM_DISTRIBUTION_BINS - 1,
      Math.max(0, Math.floor((indClip - DIST_RANGE_MIN) / binWidth))
    );
    const corrIdx = Math.min(
      NUM_DISTRIBUTION_BINS - 1,
      Math.max(0, Math.floor((corrClip - DIST_RANGE_MIN) / binWidth))
    );
    indCounts[indIdx] = (indCounts[indIdx] ?? 0) + 1;
    corrCounts[corrIdx] = (corrCounts[corrIdx] ?? 0) + 1;
  }

  const normDenom = Math.max(nSims * binWidth, 1e-9);
  const bins: DistributionBin[] = [];
  for (let idx = 0; idx < NUM_DISTRIBUTION_BINS; idx++) {
    const center = DIST_RANGE_MIN + (idx + 0.5) * binWidth;
    const indVal = Math.max(0.0, (indCounts[idx] ?? 0) / normDenom);
    const corrVal = Math.max(0.0, (corrCounts[idx] ?? 0) / normDenom);
    const signPrefix = center >= 0 ? "+" : "";
    bins.push({
      bin_center: roundTo(center, 3),
      independent_density: roundTo(indVal, 5),
      correlated_density: roundTo(corrVal, 5),
      label: `${signPrefix}${center.toFixed(2)} SD`,
    });
  }
  return bins;
}

/**
 * Execute 25,000-draw Cholesky-factored Multivariate Gaussian Copula parlay simulation.
 * Cross-language parity entrypoint matching `backend/quant/copula.py::simulate_parlay_copula`.
 */
export function simulateParlayLocally(
  req: MonteCarloRequest,
  corrMatrix?: number[][] | null,
  homeTeamAbbr?: string | null
): MonteCarloResult {
  const t0 = nowMs();
  const legs = req.legs;
  const k = legs.length;
  if (k < 1 || k > 6) {
    throw new Error(`MonteCarloRequest requires 1 to 6 legs, received ${k}`);
  }

  const nSims = Math.max(1000, Math.min(100000, Math.trunc(req.num_simulations ?? 25000)));
  const bankroll = req.bankroll ?? 10000.0;
  const kellyFraction = req.kelly_fraction ?? DEFAULT_KELLY_FRACTION;
  const modelMode = req.model_mode ?? "adj";
  const applyWeibull = req.apply_weibull_survival ?? true;
  const applyShrinkage = req.apply_market_shrinkage ?? true;

  // Resolve & PSD-project correlation matrix
  const sourceCorr =
    req.custom_correlation_matrix !== undefined && req.custom_correlation_matrix !== null
      ? req.custom_correlation_matrix
      : corrMatrix;

  let rawCorr: number[][];
  if (
    sourceCorr &&
    sourceCorr.length === k &&
    sourceCorr.every((row) => Array.isArray(row) && row.length === k)
  ) {
    rawCorr = sourceCorr;
  } else {
    rawCorr = createIdentityMatrix(k);
  }

  const { matrix: corrPsd, minEigenvalue } = nearestPsdCorrelation(rawCorr, MIN_PSD_EIGENVALUE);
  const cholL = choleskyDecompose(corrPsd);

  // Per-leg calibrated marginal probabilities
  const pRawArr = new Float64Array(k);
  const pEffArr = new Float64Array(k);
  const pNovigArr = new Float64Array(k);
  let independentJointProb = 1.0;
  let novigImpliedProb = 1.0;

  for (let j = 0; j < k; j++) {
    const leg = legs[j]!;
    const { pRaw, pEff, pNovig } = computeLegCalibratedProb(
      leg,
      modelMode,
      applyWeibull,
      applyShrinkage
    );
    pRawArr[j] = pRaw;
    pEffArr[j] = pEff;
    pNovigArr[j] = pNovig;
    independentJointProb *= pEff;
    novigImpliedProb *= pNovig;
  }
  independentJointProb = clamp(independentJointProb, 0.0, 1.0);
  novigImpliedProb = clamp(novigImpliedProb, 0.0, 1.0);

  // Draw N x K independent standard normals & correlate via L
  const seed =
    req.seed !== undefined && req.seed !== null ? req.seed >>> 0 : deterministicRequestSeed(req);
  const zInd = new Float64Array(nSims * k);
  fillStandardNormals(zInd, seed);

  const zCorr = new Float64Array(nSims * k);
  for (let i = 0; i < nSims; i++) {
    const base = i * k;
    for (let r = 0; r < k; r++) {
      const lRow = cholL[r]!;
      let acc = 0.0;
      for (let c = 0; c <= r; c++) {
        acc += lRow[c]! * zInd[base + c]!;
      }
      zCorr[base + r] = acc;
    }
  }

  // Correlated & independent cover margins + Frechet-bounded joint probability
  const { jointProb: correlatedJointProb, minMargin: corrMargin } = evaluateCopulaJointProb(
    zCorr,
    nSims,
    legs,
    pEffArr
  );
  const { minMargin: indMargin } = evaluateCopulaJointProb(zInd, nSims, legs, pEffArr);

  const corrLiftAbs = correlatedJointProb - independentJointProb;
  const corrLiftPct = (corrLiftAbs / Math.max(independentJointProb, 1e-9)) * 100.0;

  // Resolve parlay payout odds
  let parlayAm: number;
  let parlayDec: number;
  if (req.parlay_american_odds !== undefined && req.parlay_american_odds !== null) {
    parlayAm = normalizeAmericanOdds(req.parlay_american_odds);
    parlayDec = americanToDecimal(parlayAm);
  } else if (k === 1) {
    parlayAm = normalizeAmericanOdds(legs[0]!.american_odds);
    parlayDec = americanToDecimal(parlayAm);
  } else {
    let rawDec = 1.0;
    for (const leg of legs) {
      rawDec *= americanToDecimal(leg.american_odds);
    }
    parlayAm = decimalToAmerican(Math.max(1.02, rawDec));
    parlayDec = americanToDecimal(parlayAm);
  }

  const bookImpliedProb = clamp(1.0 / parlayDec, 0.0, 1.0);
  const fairAm = probToFairAmericanOdds(correlatedJointProb);

  const kelly = computeSingleKelly({
    winProb: correlatedJointProb,
    decimalOdds: parlayDec,
    bankroll,
    kellyFraction,
    tier: k > 1 ? "correlated_parlay" : "core_single",
  });

  // Per-leg simulated quantiles via marginal inverse CDF
  const legBreakdown: SimulatedLegBreakdown[] = [];
  const colBuffer = new Float64Array(nSims);
  for (let j = 0; j < k; j++) {
    const leg = legs[j]!;
    for (let i = 0; i < nSims; i++) {
      colBuffer[i] = zCorr[i * k + j]!;
    }
    const simVals = invertMarginal(colBuffer, leg);
    let meanAcc = 0.0;
    for (let i = 0; i < nSims; i++) meanAcc += simVals[i]!;
    const simMean = meanAcc / nSims;
    const simP10 = percentile(simVals, 10.0);
    const simP90 = percentile(simVals, 90.0);

    legBreakdown.push({
      entity_id: leg.entity_id,
      entity_name: leg.entity_name,
      stat_label: leg.stat_label,
      side: leg.side ?? "over",
      line: leg.line,
      american_odds: normalizeAmericanOdds(leg.american_odds),
      marginal_hit_prob_raw: roundTo(pRawArr[j]!, 6),
      marginal_hit_prob: roundTo(pEffArr[j]!, 6),
      power_novig_prob: roundTo(pNovigArr[j]!, 6),
      simulated_mean: roundTo(simMean, 3),
      simulated_p10: roundTo(simP10, 3),
      simulated_p90: roundTo(simP90, 3),
    });
  }

  const distributionBins = buildDistributionBins(indMargin, corrMargin);

  // Baseline + 4-State Macro Game-Script Regimes (Common Random Numbers)
  const primaryTeam = homeTeamAbbr || legs[0]?.team_abbr || "";
  const regimeScenarios: ScriptScenarioSnapshot[] = [
    {
      regime: "baseline",
      label: "Baseline Consensus",
      prior_weight_pct: 100.0,
      projected_prob: roundTo(correlatedJointProb, 6),
      ev_pct: roundTo((correlatedJointProb * parlayDec - 1.0) * 100.0, 2),
      fair_american_odds: probToFairAmericanOdds(correlatedJointProb),
      rationale: "Unconditional copula distribution across all macro game scripts.",
    },
  ];

  const pEffReg = new Float64Array(k);
  for (const [regime, label, weightPct, rationale] of REGIME_SPECS) {
    let regProb: number;
    if (regime === "neutral") {
      regProb = correlatedJointProb;
    } else {
      for (let j = 0; j < k; j++) {
        const leg = legs[j]!;
        const mult = regimeMeanMultiplier(regime, leg, primaryTeam);
        const { pEff } = computeLegCalibratedProb(
          leg,
          modelMode,
          applyWeibull,
          applyShrinkage,
          leg.projected_mean * mult
        );
        pEffReg[j] = pEff;
      }
      regProb = evaluateCopulaJointProb(zCorr, nSims, legs, pEffReg).jointProb;
    }

    regimeScenarios.push({
      regime,
      label,
      prior_weight_pct: weightPct,
      projected_prob: roundTo(regProb, 6),
      ev_pct: roundTo((regProb * parlayDec - 1.0) * 100.0, 2),
      fair_american_odds: probToFairAmericanOdds(regProb),
      rationale,
    });
  }

  const matrixUsed: number[][] = Array.from({ length: k }, (_, i) =>
    Array.from({ length: k }, (_, j) => (i === j ? 1.0 : roundTo(corrPsd[i]![j]!, 4)))
  );
  const runtimeMs = roundTo(nowMs() - t0, 2);

  return {
    league_id: req.league_id,
    game_id: req.game_id,
    num_simulations: nSims,
    independent_joint_prob: roundTo(independentJointProb, 6),
    correlated_joint_prob: roundTo(correlatedJointProb, 6),
    correlation_lift_pct: roundTo(corrLiftPct, 2),
    correlation_lift_abs: roundTo(corrLiftAbs, 6),
    book_implied_prob: roundTo(bookImpliedProb, 6),
    novig_implied_prob: roundTo(novigImpliedProb, 6),
    power_devig_used: true,
    parlay_american_odds: parlayAm,
    parlay_decimal_odds: roundTo(parlayDec, 4),
    fair_american_odds: fairAm,
    ev_pct: kelly.evPct,
    kelly_raw_pct: kelly.kellyRawPct,
    recommended_stake_pct: kelly.recommendedStakePct,
    recommended_stake_dollars: kelly.recommendedStakeDollars,
    recommended_units: kelly.recommendedUnits,
    guardrail_caps_applied: kelly.guardrailCapsApplied,
    distribution_bins: distributionBins,
    leg_breakdown: legBreakdown,
    regime_scenarios: regimeScenarios,
    correlation_matrix_used: matrixUsed,
    min_eigenvalue: roundTo(minEigenvalue, 8),
    runtime_ms: runtimeMs,
  };
}

// =============================================================================
// 7. Exact 2^M Atomic Bitmask Portfolio Convolution (M <= 16) + Copula (M > 16)
// =============================================================================

export interface AtomicPropInput {
  propId: string;
  hitProb: number;
  gameId?: string;
  side?: BetSide;
}

export interface AtomicTicketInput {
  ticketId: string;
  propIds: readonly string[];
  stakeUnits: number;
  decimalOdds: number;
}

function buildAtomicBuckets(
  netUnits: Float64Array,
  weights: Float64Array,
  totalStaked: number,
  maxNetUnits: number
): AtomicDistributionBucket[] {
  const numBuckets = CANONICAL_BUCKETS.length;
  const rawPcts = new Array<number>(numBuckets).fill(0.0);
  const n = netUnits.length;

  for (let i = 0; i < n; i++) {
    const val = netUnits[i]!;
    const w = weights[i]!;
    let bIdx = numBuckets - 1;
    if (val < -4.0) bIdx = 0;
    else if (val < -1.0) bIdx = 1;
    else if (val < 1.0) bIdx = 2;
    else if (val < 4.0) bIdx = 3;
    else if (val < 7.0) bIdx = 4;
    else if (val < 10.0) bIdx = 5;
    else if (val < 14.0) bIdx = 6;
    rawPcts[bIdx] = (rawPcts[bIdx] ?? 0.0) + w * 100.0;
  }

  const totalPct = rawPcts.reduce((acc, v) => acc + (Number.isFinite(v) ? Math.max(0.0, v) : 0.0), 0.0);
  const scaled =
    totalPct > 0.0
      ? rawPcts.map((p) => roundTo(Math.max(0.0, p) * (100.0 / totalPct), 2))
      : [0.0, 0.0, 100.0, 0.0, 0.0, 0.0, 0.0, 0.0];

  const sumScaled = scaled.reduce((a, b) => a + b, 0.0);
  const residual = roundTo(100.0 - sumScaled, 2);
  if (Math.abs(residual) > 1e-6) {
    let maxIdx = 0;
    for (let i = 1; i < scaled.length; i++) {
      if (scaled[i]! > scaled[maxIdx]!) maxIdx = i;
    }
    scaled[maxIdx] = roundTo(clamp(scaled[maxIdx]! + residual, 0.0, 100.0), 2);
  }

  const lowBound = roundTo(Math.min(-10.0, -Math.max(totalStaked, 4.0) - 2.0), 2);
  const highBound = roundTo(Math.max(20.0, maxNetUnits + 2.0), 2);

  return CANONICAL_BUCKETS.map(([label, lo, hi, zone], idx) => ({
    label,
    lo_units: idx === 0 ? lowBound : lo,
    hi_units: idx === numBuckets - 1 ? highBound : hi,
    zone,
    prob_pct: scaled[idx] ?? 0.0,
  }));
}

function weightedMedian(values: Float64Array, weights: Float64Array): number {
  const n = values.length;
  if (n === 0) return 0.0;
  const indices = new Int32Array(n);
  for (let i = 0; i < n; i++) indices[i] = i;
  indices.sort((a, b) => values[a]! - values[b]!);

  let cdf = 0.0;
  for (let i = 0; i < n; i++) {
    const idx = indices[i]!;
    cdf += weights[idx]!;
    if (cdf >= 0.5) {
      return values[idx]!;
    }
  }
  return values[indices[n - 1]!]!;
}

function defaultBlockCorrelation(props: readonly AtomicPropInput[]): number[][] {
  const m = props.length;
  const mat = createIdentityMatrix(m);
  for (let i = 0; i < m; i++) {
    const pi = props[i]!;
    for (let j = i + 1; j < m; j++) {
      const pj = props[j]!;
      if (pi.gameId && pi.gameId === pj.gameId) {
        const sameDir = (pi.side ?? "over") === (pj.side ?? "over");
        const val = sameDir ? 0.18 : -0.1;
        mat[i]![j] = val;
        mat[j]![i] = val;
      }
    }
  }
  return nearestPsdCorrelation(mat).matrix;
}

/**
 * Compute cross-ticket atomic portfolio payoff distribution:
 *   - `M <= 16`: Exact `2^M` bitmask enumeration (`evaluation_mode = "exact_bitmask"`).
 *   - `M > 16`: Overflow-safe 25,000-draw Correlated Gaussian Copula Monte Carlo
 *     (`evaluation_mode = "copula_monte_carlo"`).
 */
export function computeAtomicDistribution(
  props: readonly AtomicPropInput[],
  tickets: readonly AtomicTicketInput[],
  options?: {
    corrMatrix?: number[][] | null;
    seed?: number;
    maxExactProps?: number;
    mcDraws?: number;
  }
): AtomicPortfolioDistribution {
  const uniqueMap = new Map<string, AtomicPropInput>();
  for (const prop of props) {
    if (!uniqueMap.has(prop.propId)) {
      uniqueMap.set(prop.propId, prop);
    }
  }
  const uniqueProps = Array.from(uniqueMap.values());
  const propIndex = new Map<string, number>(uniqueProps.map((p, idx) => [p.propId, idx]));

  const activeTickets: Array<{ idxList: number[]; stake: number; dec: number }> = [];
  const propTicketCounts = new Map<string, number>();

  for (const ticket of tickets) {
    if (!Number.isFinite(ticket.stakeUnits) || ticket.stakeUnits <= 0.0) continue;
    if (!Number.isFinite(ticket.decimalOdds) || ticket.decimalOdds <= 1.0) continue;

    const seenLocal = new Set<number>();
    const dedupIdx: number[] = [];
    for (const pid of ticket.propIds) {
      const idx = propIndex.get(pid);
      if (idx !== undefined && !seenLocal.has(idx)) {
        seenLocal.add(idx);
        dedupIdx.push(idx);
        propTicketCounts.set(pid, (propTicketCounts.get(pid) ?? 0) + 1);
      }
    }
    if (dedupIdx.length > 0) {
      activeTickets.push({
        idxList: dedupIdx,
        stake: ticket.stakeUnits,
        dec: ticket.decimalOdds,
      });
    }
  }

  const m = uniqueProps.length;
  let sharedLegsCount = 0;
  for (const count of propTicketCounts.values()) {
    if (count >= 2) sharedLegsCount++;
  }
  const totalStaked = roundTo(
    activeTickets.reduce((acc, t) => acc + t.stake, 0.0),
    4
  );

  if (m === 0 || activeTickets.length === 0 || totalStaked <= 0.0) {
    return {
      unique_prop_count: m,
      num_states: 1,
      evaluation_mode: "exact_bitmask",
      shared_legs_count: sharedLegsCount,
      total_staked_units: 0.0,
      expected_net_units: 0.0,
      median_net_units: 0.0,
      max_net_units: 0.0,
      prob_profit_pct: 0.0,
      prob_strong_pct: 0.0,
      buckets: buildAtomicBuckets(
        new Float64Array([0.0]),
        new Float64Array([1.0]),
        0.0,
        0.0
      ),
    };
  }

  const pArr = new Float64Array(m);
  for (let i = 0; i < m; i++) {
    const p = uniqueProps[i]!.hitProb;
    pArr[i] = clampProb(Number.isFinite(p) ? p : 0.5, 1e-6);
  }

  const theoreticalMaxNet = activeTickets.reduce((acc, t) => acc + t.stake * (t.dec - 1.0), 0.0);
  const effectiveMaxExact = Math.min(
    EXACT_BITMASK_MAX_PROPS,
    Math.max(1, Math.trunc(options?.maxExactProps ?? EXACT_BITMASK_MAX_PROPS))
  );

  let evaluationMode: "exact_bitmask" | "copula_monte_carlo";
  let numStates: number;
  let netUnits: Float64Array;
  let weights: Float64Array;
  let medianNet: number;

  if (m <= effectiveMaxExact) {
    // Path A: Exact 2^M bitmask enumeration (M <= 16 -> at most 65,536 states)
    evaluationMode = "exact_bitmask";
    numStates = 1 << m;
    netUnits = new Float64Array(numStates);
    weights = new Float64Array(numStates);

    // Precompute ticket bitmasks and payouts
    const ticketMasks = new Int32Array(activeTickets.length);
    const ticketPayouts = new Float64Array(activeTickets.length);
    for (let t = 0; t < activeTickets.length; t++) {
      const tk = activeTickets[t]!;
      let mask = 0;
      for (const idx of tk.idxList) {
        mask |= 1 << idx;
      }
      ticketMasks[t] = mask;
      ticketPayouts[t] = tk.stake * tk.dec;
    }

    // DP state probability tree in O(2^M) instead of O(M * 2^M)
    weights[0] = 1.0;
    for (let bit = 0; bit < m; bit++) {
      const stride = 1 << bit;
      const pHit = pArr[bit]!;
      const pMiss = 1.0 - pHit;
      for (let s = 0; s < stride; s++) {
        const baseProb = weights[s]!;
        weights[s | stride] = baseProb * pHit;
        weights[s] = baseProb * pMiss;
      }
    }

    let probSum = 0.0;
    for (let s = 0; s < numStates; s++) {
      probSum += weights[s]!;
      let net = -totalStaked;
      for (let t = 0; t < activeTickets.length; t++) {
        const mask = ticketMasks[t]!;
        if ((s & mask) === mask) {
          net += ticketPayouts[t]!;
        }
      }
      netUnits[s] = net;
    }

    const invSum = 1.0 / Math.max(probSum, 1e-12);
    for (let s = 0; s < numStates; s++) {
      weights[s] = weights[s]! * invSum;
    }
    medianNet = weightedMedian(netUnits, weights);
  } else {
    // Path B: Overflow-safe 25,000-draw Correlated Gaussian Copula Monte Carlo (M > 16)
    evaluationMode = "copula_monte_carlo";
    numStates = Math.max(1000, Math.trunc(options?.mcDraws ?? MONTE_CARLO_FALLBACK_DRAWS));
    const seed = (options?.seed ?? 42) >>> 0;

    let corrPsd: number[][];
    const cand = options?.corrMatrix;
    if (cand && cand.length === m && cand.every((row) => row.length === m)) {
      corrPsd = nearestPsdCorrelation(cand).matrix;
    } else {
      corrPsd = defaultBlockCorrelation(uniqueProps);
    }

    const cholL = choleskyDecompose(corrPsd);
    const thresholds = new Float64Array(m);
    for (let j = 0; j < m; j++) {
      thresholds[j] = normPpf(1.0 - pArr[j]!);
    }

    const rng = mulberry32(seed);
    netUnits = new Float64Array(numStates);
    weights = new Float64Array(numStates);
    const invN = 1.0 / numStates;
    const zRow = new Float64Array(m);
    const hitsRow = new Uint8Array(m);

    for (let s = 0; s < numStates; s++) {
      // Generate m i.i.d. standard normals for this draw
      let j = 0;
      while (j < m) {
        const u1 = Math.max(1e-12, rng());
        const u2 = rng();
        const rad = Math.sqrt(-2.0 * Math.log(u1));
        const theta = 2.0 * Math.PI * u2;
        zRow[j] = rad * Math.cos(theta);
        if (j + 1 < m) zRow[j + 1] = rad * Math.sin(theta);
        j += 2;
      }

      // Multiply by Cholesky factor L and compare against thresholds
      for (let r = 0; r < m; r++) {
        const lRow = cholL[r]!;
        let zCorrVal = 0.0;
        for (let c = 0; c <= r; c++) {
          zCorrVal += lRow[c]! * zRow[c]!;
        }
        hitsRow[r] = zCorrVal > thresholds[r]! ? 1 : 0;
      }

      let net = -totalStaked;
      for (let t = 0; t < activeTickets.length; t++) {
        const tk = activeTickets[t]!;
        let allHit = true;
        for (let l = 0; l < tk.idxList.length; l++) {
          if (hitsRow[tk.idxList[l]!] === 0) {
            allHit = false;
            break;
          }
        }
        if (allHit) net += tk.stake * tk.dec;
      }

      netUnits[s] = net;
      weights[s] = invN;
    }

    medianNet = percentile(netUnits, 50.0);
  }

  let expectedNet = 0.0;
  let maxObservedNet = -Infinity;
  let probProfit = 0.0;
  let probStrong = 0.0;

  for (let s = 0; s < numStates; s++) {
    const net = netUnits[s]!;
    const w = weights[s]!;
    expectedNet += net * w;
    if (net > maxObservedNet) maxObservedNet = net;
    if (net > 0.0) probProfit += w;
    if (net >= 4.0) probStrong += w;
  }

  const maxNet = Math.max(maxObservedNet, theoreticalMaxNet);
  const probProfitPct = clamp(probProfit * 100.0, 0.0, 100.0);
  const probStrongPct = clamp(probStrong * 100.0, 0.0, 100.0);
  const buckets = buildAtomicBuckets(netUnits, weights, totalStaked, maxNet);

  return {
    unique_prop_count: m,
    num_states: numStates,
    evaluation_mode: evaluationMode,
    shared_legs_count: sharedLegsCount,
    total_staked_units: roundTo(totalStaked, 4),
    expected_net_units: roundTo(expectedNet, 4),
    median_net_units: roundTo(medianNet, 4),
    max_net_units: roundTo(maxNet, 4),
    prob_profit_pct: roundTo(probProfitPct, 2),
    prob_strong_pct: roundTo(probStrongPct, 2),
    buckets,
  };
}

/** Convenience wrapper computing atomic payoff convolution directly from `PortfolioEntry[]`. */
export function computePortfolioAtomicDistribution(
  entries: readonly PortfolioEntry[],
  options?: {
    unitOverrides?: Record<string, number>;
    seed?: number;
    maxExactProps?: number;
    mcDraws?: number;
  }
): AtomicPortfolioDistribution {
  const props: AtomicPropInput[] = [];
  const seenIds = new Set<string>();
  const tickets: AtomicTicketInput[] = [];

  for (const entry of entries) {
    const units = options?.unitOverrides?.[entry.entry_id] ?? entry.recommended_units;
    if (!Number.isFinite(units) || units <= 0.0 || entry.legs.length === 0) continue;

    const ticketPropIds: string[] = [];
    for (const leg of entry.legs) {
      const propId = `${leg.game_id}:${leg.entity_id}:${leg.stat_key}:${leg.side}:${roundTo(leg.line, 2).toFixed(2)}`;
      ticketPropIds.push(propId);
      if (!seenIds.has(propId)) {
        seenIds.add(propId);
        props.push({
          propId,
          hitProb: leg.model_prob,
          gameId: leg.game_id,
          side: leg.side,
        });
      }
    }

    tickets.push({
      ticketId: entry.entry_id,
      propIds: ticketPropIds,
      stakeUnits: units,
      decimalOdds: americanToDecimal(entry.entry_american_odds),
    });
  }

  return computeAtomicDistribution(props, tickets, options);
}
