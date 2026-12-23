import type { MonteCarloRequest, MonteCarloResult } from "@contracts/types";
import type { CopulaWorkerRequest, CopulaWorkerResponse } from "./copula.worker";
import { simulateParlayLocally } from "./quantEngine";

interface PendingRequest {
  resolve: (result: MonteCarloResult) => void;
  reject: (reason: Error) => void;
}

let workerInstance: Worker | null = null;
let workerFailed = false;
let nextRequestId = 1;
const pendingRequests = new Map<number, PendingRequest>();

function ensureWorker(): Worker | null {
  if (workerFailed || typeof window === "undefined" || typeof Worker === "undefined") {
    return null;
  }
  if (workerInstance) {
    return workerInstance;
  }

  try {
    const worker = new Worker(new URL("./copula.worker.ts", import.meta.url), {
      type: "module",
    });

    worker.addEventListener("message", (event: MessageEvent<CopulaWorkerResponse>) => {
      const data = event.data;
      if (!data) return;
      const pending = pendingRequests.get(data.id);
      if (!pending) return;
      pendingRequests.delete(data.id);

      if (data.ok) {
        pending.resolve(data.result);
      } else {
        pending.reject(new Error(data.error));
      }
    });

    worker.addEventListener("error", () => {
      workerFailed = true;
      for (const pending of pendingRequests.values()) {
        pending.reject(new Error("Copula Web Worker encountered a runtime error"));
      }
      pendingRequests.clear();
      worker.terminate();
      workerInstance = null;
    });

    workerInstance = worker;
    return workerInstance;
  } catch {
    workerFailed = true;
    return null;
  }
}

/**
 * Execute a 25,000-draw Gaussian Copula parlay simulation inside the dedicated Web Worker,
 * with seamless synchronous main-thread fallback when `Worker` is unavailable (SSR / tests).
 */
export async function runCopulaSimulationInWorker(
  request: MonteCarloRequest,
  corrMatrix?: number[][] | null,
  homeTeamAbbr?: string | null
): Promise<MonteCarloResult> {
  const worker = ensureWorker();
  if (!worker) {
    return simulateParlayLocally(request, corrMatrix ?? null, homeTeamAbbr ?? null);
  }

  const id = nextRequestId++;
  return new Promise<MonteCarloResult>((resolve, reject) => {
    const timeoutId = setTimeout(() => {
      const entry = pendingRequests.get(id);
      if (entry) {
        pendingRequests.delete(id);
        try {
          resolve(simulateParlayLocally(request, corrMatrix ?? null, homeTeamAbbr ?? null));
        } catch (err) {
          reject(err instanceof Error ? err : new Error("Copula fallback simulation failed"));
        }
      }
    }, 8000);

    pendingRequests.set(id, {
      resolve: (res) => {
        clearTimeout(timeoutId);
        resolve(res);
      },
      reject: (err) => {
        clearTimeout(timeoutId);
        try {
          resolve(simulateParlayLocally(request, corrMatrix ?? null, homeTeamAbbr ?? null));
        } catch {
          reject(err);
        }
      },
    });

    const msg: CopulaWorkerRequest = {
      id,
      type: "simulate",
      request,
      corrMatrix: corrMatrix ?? null,
      homeTeamAbbr: homeTeamAbbr ?? null,
    };

    try {
      worker.postMessage(msg);
    } catch {
      clearTimeout(timeoutId);
      pendingRequests.delete(id);
      try {
        resolve(simulateParlayLocally(request, corrMatrix ?? null, homeTeamAbbr ?? null));
      } catch (err) {
        reject(err instanceof Error ? err : new Error("Copula simulation failed"));
      }
    }
  });
}

export function isWebWorkerSupported(): boolean {
  return typeof window !== "undefined" && typeof Worker !== "undefined" && !workerFailed;
}
