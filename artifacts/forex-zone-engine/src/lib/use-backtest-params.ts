import { useSyncExternalStore } from "react";

const STORAGE_KEY = "fze:backtest-params";

export interface BacktestParams {
  targetRR: number;
  slPct: number;
}

const DEFAULTS: BacktestParams = { targetRR: 2, slPct: 0.002 };

const listeners = new Set<() => void>();

let cache: BacktestParams = DEFAULTS;

function read(): BacktestParams {
  if (typeof window === "undefined") return DEFAULTS;
  let next = DEFAULTS;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<BacktestParams>;
      next = {
        targetRR: typeof parsed.targetRR === "number" ? parsed.targetRR : DEFAULTS.targetRR,
        slPct: typeof parsed.slPct === "number" ? parsed.slPct : DEFAULTS.slPct,
      };
    }
  } catch {
    next = DEFAULTS;
  }
  // Keep a stable reference so useSyncExternalStore doesn't loop.
  if (next.targetRR !== cache.targetRR || next.slPct !== cache.slPct) {
    cache = next;
  }
  return cache;
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  const onStorage = (e: StorageEvent) => {
    if (e.key === STORAGE_KEY) cb();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(cb);
    window.removeEventListener("storage", onStorage);
  };
}

function write(next: BacktestParams): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore write failures (e.g. storage disabled)
  }
  cache = next;
  for (const cb of listeners) cb();
}

export const BACKTEST_PARAM_DEFAULTS: BacktestParams = DEFAULTS;

export function useBacktestParams(): {
  params: BacktestParams;
  setTargetRR: (rr: number) => void;
  setSlPct: (slPct: number) => void;
  reset: () => void;
} {
  const params = useSyncExternalStore(subscribe, read, () => DEFAULTS);
  return {
    params,
    setTargetRR: (rr: number) => write({ ...read(), targetRR: rr }),
    setSlPct: (slPct: number) => write({ ...read(), slPct }),
    reset: () => write(DEFAULTS),
  };
}
