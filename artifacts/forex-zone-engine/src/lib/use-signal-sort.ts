import { useSyncExternalStore } from "react";

const STORAGE_KEY = "fze:signal-sort";

export type SignalSortOption = "confidence" | "rr" | "distance";

const SORT_OPTIONS: SignalSortOption[] = ["confidence", "rr", "distance"];

const DEFAULT: SignalSortOption = "confidence";

const listeners = new Set<() => void>();

let cache: SignalSortOption = DEFAULT;

function read(): SignalSortOption {
  if (typeof window === "undefined") return DEFAULT;
  let next = DEFAULT;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw && SORT_OPTIONS.includes(raw as SignalSortOption)) {
      next = raw as SignalSortOption;
    }
  } catch {
    next = DEFAULT;
  }
  // Keep a stable reference so useSyncExternalStore doesn't loop.
  if (next !== cache) cache = next;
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

function write(next: SignalSortOption): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, next);
  } catch {
    // ignore write failures (e.g. storage disabled)
  }
  cache = next;
  for (const cb of listeners) cb();
}

export const SIGNAL_SORT_DEFAULT: SignalSortOption = DEFAULT;

export function useSignalSort(): {
  sort: SignalSortOption;
  setSort: (sort: SignalSortOption) => void;
} {
  const sort = useSyncExternalStore(subscribe, read, () => DEFAULT);
  return {
    sort,
    setSort: (next: SignalSortOption) => write(next),
  };
}
