import type { LeagueId, QuantHandoffLeg, QuantHandoffPayload } from "@contracts/types";

const SESSION_STORAGE_KEY = "tdb:quant-handoff:v2";
const MAX_URL_PAYLOAD_CHARS = 1800;

function isValidLeague(value: unknown): value is LeagueId {
  return value === "nfl" || value === "nba" || value === "mlb" || value === "nhl";
}

function isValidHandoffLeg(value: unknown): value is QuantHandoffLeg {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.entity_id === "string" &&
    typeof candidate.entity_name === "string" &&
    typeof candidate.stat_key === "string" &&
    typeof candidate.line === "number" &&
    typeof candidate.american_odds === "number" &&
    typeof candidate.projected_mean === "number" &&
    typeof candidate.projected_std === "number"
  );
}

function isValidHandoffPayload(value: unknown): value is QuantHandoffPayload {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  return (
    isValidLeague(candidate.league_id) &&
    typeof candidate.game_id === "string" &&
    Array.isArray(candidate.legs) &&
    candidate.legs.length > 0 &&
    candidate.legs.every(isValidHandoffLeg)
  );
}

function toBase64Url(json: string): string {
  if (typeof window === "undefined") return "";
  try {
    const bytes = new TextEncoder().encode(json);
    let binary = "";
    for (let i = 0; i < bytes.length; i++) {
      binary += String.fromCharCode(bytes[i]!);
    }
    return window.btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  } catch {
    return "";
  }
}

function fromBase64Url(encoded: string): string | null {
  if (typeof window === "undefined") return null;
  try {
    const padded = encoded.replace(/-/g, "+").replace(/_/g, "/");
    const mod = padded.length % 4;
    const base64 = mod === 0 ? padded : padded + "=".repeat(4 - mod);
    const binary = window.atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder().decode(bytes);
  } catch {
    return null;
  }
}

/**
 * Persist a QuantHandoffPayload into `sessionStorage` and return a URL query string
 * (`handoff=1&sport=...&game=...` plus compact base64url `payload=...` when small enough).
 */
export function encodeHandoff(payload: QuantHandoffPayload): string {
  const json = JSON.stringify(payload);
  if (typeof window !== "undefined") {
    try {
      window.sessionStorage.setItem(SESSION_STORAGE_KEY, json);
    } catch {
      // Ignore storage restrictions in private browsing windows.
    }
  }

  const params = new URLSearchParams();
  params.set("handoff", "1");
  params.set("sport", payload.league_id);
  params.set("game", payload.game_id);

  const encoded = toBase64Url(json);
  if (encoded && encoded.length <= MAX_URL_PAYLOAD_CHARS) {
    params.set("payload", encoded);
  }
  return params.toString();
}

/** Build the complete `/quant?...` route URL ready for `router.push` or `<Link href>`. */
export function buildQuantHandoffUrl(payload: QuantHandoffPayload): string {
  const qs = encodeHandoff(payload);
  return `/quant?${qs}`;
}

/**
 * Decode a QuantHandoffPayload from URL query params (preferred for shared links)
 * or `sessionStorage` (fallback for large multi-leg handoffs).
 */
export function decodeHandoff(
  searchParams: Pick<URLSearchParams, "get"> | null | undefined
): QuantHandoffPayload | null {
  const encodedParam = searchParams?.get("payload");
  if (encodedParam) {
    const decodedJson = fromBase64Url(encodedParam);
    if (decodedJson) {
      try {
        const parsed: unknown = JSON.parse(decodedJson);
        if (isValidHandoffPayload(parsed)) {
          return parsed;
        }
      } catch {
        // Fall through to sessionStorage.
      }
    }
  }

  const wantsHandoff = searchParams?.get("handoff") === "1";
  if (!wantsHandoff || typeof window === "undefined") {
    return null;
  }

  try {
    const stored = window.sessionStorage.getItem(SESSION_STORAGE_KEY);
    if (!stored) return null;
    const parsed: unknown = JSON.parse(stored);
    if (isValidHandoffPayload(parsed)) {
      return parsed;
    }
  } catch {
    return null;
  }
  return null;
}

export function clearHandoff(): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.removeItem(SESSION_STORAGE_KEY);
  } catch {
    // Ignore storage cleanup errors.
  }
}
