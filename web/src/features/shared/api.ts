import type {
  ArticleListResponse,
  CommandCenterResponse,
  CorrelationsResponse,
  DataMode,
  MonteCarloRequest,
  MonteCarloResult,
  NormalizedGame,
  OpsStatusResponse,
  OpsTriggerRequest,
  OpsTriggerResponse,
  PortfolioCurrentResponse,
  PortfolioPerformanceResponse,
  ScrollytellingArticle,
  SportFilter,
  SwipeCardCategory,
  SwipeDeckResponse,
} from "@contracts/types";
import { runCopulaSimulationInWorker } from "@/features/quant/workerClient";

export const DATA_MODE: DataMode =
  process.env.NEXT_PUBLIC_DATA_MODE === "api" ? "api" : "static";

export const STATIC_DATA_BASE_URL: string = (
  process.env.NEXT_PUBLIC_STATIC_DATA_BASE_URL || "/data"
).replace(/\/$/, "");

function resolveApiBaseUrl(): string {
  const configured = (
    process.env.NEXT_PUBLIC_API_URL ||
    process.env.NEXT_PUBLIC_API_BASE_URL ||
    ""
  )
    .trim()
    .replace(/\/$/, "");
  if (!configured) return "";
  // Use same-origin relative /api/v1/... via Next.js rewrites instead of browser-side localhost:8000
  if (/^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0)(:\d+)?$/i.test(configured)) {
    return "";
  }
  return configured;
}

export const API_BASE_URL: string = resolveApiBaseUrl();

const MODE_STORAGE_KEY = "tdb:data-mode";
const modeListeners = new Set<() => void>();
let runtimeDataMode: DataMode | null = null;

function readStoredDataMode(): DataMode | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage.getItem(MODE_STORAGE_KEY);
    if (raw === "api" || raw === "static") return raw;
  } catch {
    // Ignore storage access errors in private browsing.
  }
  return null;
}

export function getActiveDataMode(): DataMode {
  if (runtimeDataMode !== null) return runtimeDataMode;
  const stored = readStoredDataMode();
  if (stored !== null) {
    runtimeDataMode = stored;
    return stored;
  }
  return DATA_MODE;
}

export function setRuntimeDataMode(nextMode: DataMode): void {
  runtimeDataMode = nextMode;
  if (typeof window !== "undefined") {
    try {
      window.sessionStorage.setItem(MODE_STORAGE_KEY, nextMode);
    } catch {
      // Ignore storage access errors.
    }
  }
  modeListeners.forEach((fn) => fn());
}

export function subscribeDataMode(listener: () => void): () => void {
  modeListeners.add(listener);
  return () => {
    modeListeners.delete(listener);
  };
}

export function isApiMode(): boolean {
  return getActiveDataMode() === "api";
}

export function isStaticMode(): boolean {
  return getActiveDataMode() === "static";
}

export class ApiError extends Error {
  readonly status: number;
  readonly url: string;

  constructor(message: string, status: number, url: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.url = url;
  }
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    cache: "no-store",
    ...init,
    headers: {
      Accept: "application/json",
      ...(init?.headers ?? {}),
    },
  });

  if (!response.ok) {
    let detail = `Request failed with HTTP ${response.status}`;
    try {
      const errBody = (await response.json()) as { detail?: string; message?: string };
      if (typeof errBody.detail === "string") detail = errBody.detail;
      else if (typeof errBody.message === "string") detail = errBody.message;
    } catch {
      // Ignore JSON parsing failure on non-JSON error responses.
    }
    throw new ApiError(detail, response.status, url);
  }

  return (await response.json()) as T;
}

interface StaticCorrelationsIndex {
  sport: SportFilter;
  default_game_id: string | null;
  available_games: NormalizedGame[];
}

export async function getCommandCenter(
  sport: SportFilter = "all"
): Promise<CommandCenterResponse> {
  if (isApiMode()) {
    return fetchJson<CommandCenterResponse>(
      `${API_BASE_URL}/api/v1/command-center?sport=${encodeURIComponent(sport)}`
    );
  }
  return fetchJson<CommandCenterResponse>(
    `${STATIC_DATA_BASE_URL}/command-center-${encodeURIComponent(sport)}.json`
  );
}

export async function getSwipeDeck(
  sport: SportFilter = "all",
  category?: SwipeCardCategory | null,
  limit = 30
): Promise<SwipeDeckResponse> {
  if (isApiMode()) {
    const params = new URLSearchParams({ sport, limit: String(limit) });
    if (category) params.set("category", category);
    return fetchJson<SwipeDeckResponse>(
      `${API_BASE_URL}/api/v1/swipe-deck?${params.toString()}`
    );
  }

  const raw = await fetchJson<SwipeDeckResponse>(
    `${STATIC_DATA_BASE_URL}/swipe-deck.json`
  );
  const filtered = raw.cards.filter((card) => {
    if (sport !== "all" && card.league_id !== sport) return false;
    if (category && card.category !== category) return false;
    return true;
  });
  const sliced = limit > 0 ? filtered.slice(0, limit) : filtered;
  return {
    sport,
    category: category ?? null,
    total: filtered.length,
    cards: sliced,
  };
}

export async function getArticles(
  sport: SportFilter = "all",
  limit = 20
): Promise<ArticleListResponse> {
  if (isApiMode()) {
    const params = new URLSearchParams({ sport, limit: String(limit) });
    return fetchJson<ArticleListResponse>(
      `${API_BASE_URL}/api/v1/articles?${params.toString()}`
    );
  }

  const raw = await fetchJson<ArticleListResponse>(
    `${STATIC_DATA_BASE_URL}/articles/index.json`
  );
  const filtered =
    sport === "all"
      ? raw.articles
      : raw.articles.filter((article) => article.league_id === sport);
  const sliced = limit > 0 ? filtered.slice(0, limit) : filtered;
  return {
    sport,
    total: filtered.length,
    articles: sliced,
  };
}

export async function getArticleBySlug(slug: string): Promise<ScrollytellingArticle> {
  const safeSlug = encodeURIComponent(slug.trim());
  if (isApiMode()) {
    return fetchJson<ScrollytellingArticle>(
      `${API_BASE_URL}/api/v1/articles/${safeSlug}`
    );
  }
  return fetchJson<ScrollytellingArticle>(
    `${STATIC_DATA_BASE_URL}/articles/${safeSlug}.json`
  );
}

export async function getCurrentPortfolio(
  sport: SportFilter = "all"
): Promise<PortfolioCurrentResponse> {
  if (isApiMode()) {
    return fetchJson<PortfolioCurrentResponse>(
      `${API_BASE_URL}/api/v1/portfolio/current?sport=${encodeURIComponent(sport)}`
    );
  }
  return fetchJson<PortfolioCurrentResponse>(
    `${STATIC_DATA_BASE_URL}/portfolio/current-${encodeURIComponent(sport)}.json`
  );
}

export async function getPortfolioPerformance(
  sport: SportFilter = "all"
): Promise<PortfolioPerformanceResponse> {
  if (isApiMode()) {
    return fetchJson<PortfolioPerformanceResponse>(
      `${API_BASE_URL}/api/v1/portfolio/performance?sport=${encodeURIComponent(sport)}`
    );
  }

  try {
    return await fetchJson<PortfolioPerformanceResponse>(
      `${STATIC_DATA_BASE_URL}/portfolio/performance-${encodeURIComponent(sport)}.json`
    );
  } catch {
    const fallback = await fetchJson<PortfolioPerformanceResponse>(
      `${STATIC_DATA_BASE_URL}/portfolio/performance.json`
    );
    if (sport === "all" || fallback.sport === sport) {
      return fallback;
    }
    const ledger = fallback.settled_ledger.filter((item) => item.league_id === sport);
    const curve = fallback.equity_curve.filter(
      (pt) => pt.league_id === sport || pt.league_id === "all"
    );
    return {
      ...fallback,
      sport,
      equity_curve: curve.length > 0 ? curve : fallback.equity_curve,
      settled_ledger: ledger,
    };
  }
}

export async function getCorrelations(
  sport: SportFilter = "all",
  gameId?: string | null
): Promise<CorrelationsResponse> {
  if (isApiMode()) {
    const params = new URLSearchParams({ sport });
    if (gameId) params.set("game_id", gameId);
    return fetchJson<CorrelationsResponse>(
      `${API_BASE_URL}/api/v1/quant/correlations?${params.toString()}`
    );
  }

  const safeSport = encodeURIComponent(sport);
  const index = await fetchJson<StaticCorrelationsIndex>(
    `${STATIC_DATA_BASE_URL}/correlations/${safeSport}/index.json`
  );

  const selectedId =
    (gameId && gameId.trim().length > 0 ? gameId.trim() : null) ??
    index.default_game_id ??
    index.available_games[0]?.game_id ??
    null;

  if (!selectedId) {
    throw new ApiError(
      `No correlated games available in static index for sport "${sport}"`,
      404,
      `${STATIC_DATA_BASE_URL}/correlations/${safeSport}/index.json`
    );
  }

  const primaryUrl = `${STATIC_DATA_BASE_URL}/correlations/${safeSport}/${encodeURIComponent(selectedId)}.json`;
  try {
    const payload = await fetchJson<CorrelationsResponse>(primaryUrl);
    if (payload.available_games.length === 0 && index.available_games.length > 0) {
      return { ...payload, available_games: index.available_games };
    }
    return payload;
  } catch (err) {
    // Fallback: if a specific gameId wasn't found under the requested sport bucket,
    // check its league bucket or fall back to default_game_id.
    const matchedGame = index.available_games.find((g) => g.game_id === selectedId);
    if (matchedGame && matchedGame.league_id !== sport) {
      const leagueUrl = `${STATIC_DATA_BASE_URL}/correlations/${encodeURIComponent(matchedGame.league_id)}/${encodeURIComponent(selectedId)}.json`;
      const payload = await fetchJson<CorrelationsResponse>(leagueUrl);
      return {
        ...payload,
        available_games:
          index.available_games.length > 0 ? index.available_games : payload.available_games,
      };
    }
    if (index.default_game_id && selectedId !== index.default_game_id) {
      const fallbackUrl = `${STATIC_DATA_BASE_URL}/correlations/${safeSport}/${encodeURIComponent(index.default_game_id)}.json`;
      const payload = await fetchJson<CorrelationsResponse>(fallbackUrl);
      return {
        ...payload,
        available_games:
          index.available_games.length > 0 ? index.available_games : payload.available_games,
      };
    }
    throw err;
  }
}

export async function simulateParlay(
  req: MonteCarloRequest,
  corrMatrix?: number[][] | null,
  homeTeamAbbr?: string | null
): Promise<MonteCarloResult> {
  if (isApiMode()) {
    const body: MonteCarloRequest = {
      ...req,
      custom_correlation_matrix: req.custom_correlation_matrix ?? corrMatrix ?? null,
    };
    return fetchJson<MonteCarloResult>(`${API_BASE_URL}/api/v1/quant/simulate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  return runCopulaSimulationInWorker(req, corrMatrix ?? null, homeTeamAbbr ?? null);
}

export async function getOpsStatus(): Promise<OpsStatusResponse> {
  if (isApiMode()) {
    return fetchJson<OpsStatusResponse>(`${API_BASE_URL}/api/v1/ops/status`);
  }
  return fetchJson<OpsStatusResponse>(`${STATIC_DATA_BASE_URL}/ops/status.json`);
}

export async function triggerOpsRefresh(
  req: OpsTriggerRequest = { sport: "all", mode: "auto" },
  opsKey?: string
): Promise<OpsTriggerResponse> {
  if (!isApiMode()) {
    throw new ApiError(
      "Manual pipeline refresh is disabled in $0/mo static feed mode; refreshes run automatically via GitHub Actions.",
      405,
      `${STATIC_DATA_BASE_URL}/ops/status.json`
    );
  }

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (opsKey && opsKey.trim().length > 0) {
    headers["X-Ops-Key"] = opsKey.trim();
  }

  return fetchJson<OpsTriggerResponse>(`${API_BASE_URL}/api/v1/ops/trigger`, {
    method: "POST",
    headers,
    body: JSON.stringify(req),
  });
}
