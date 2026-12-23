/// <reference lib="webworker" />

import type { MonteCarloRequest, MonteCarloResult } from "@contracts/types";
import { simulateParlayLocally } from "./quantEngine";

export interface CopulaWorkerRequest {
  id: number;
  type: "simulate";
  request: MonteCarloRequest;
  corrMatrix?: number[][] | null;
  homeTeamAbbr?: string | null;
}

export type CopulaWorkerResponse =
  | {
      id: number;
      ok: true;
      result: MonteCarloResult;
    }
  | {
      id: number;
      ok: false;
      error: string;
    };

const workerSelf: DedicatedWorkerGlobalScope = self as unknown as DedicatedWorkerGlobalScope;

workerSelf.addEventListener("message", (event: MessageEvent<CopulaWorkerRequest>) => {
  const payload = event.data;
  if (!payload || payload.type !== "simulate") return;

  try {
    const result = simulateParlayLocally(
      payload.request,
      payload.corrMatrix ?? null,
      payload.homeTeamAbbr ?? null
    );
    const response: CopulaWorkerResponse = {
      id: payload.id,
      ok: true,
      result,
    };
    workerSelf.postMessage(response);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Copula simulation failed in Web Worker";
    const response: CopulaWorkerResponse = {
      id: payload.id,
      ok: false,
      error: message,
    };
    workerSelf.postMessage(response);
  }
});
