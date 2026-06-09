import { useSyncExternalStore } from "react";

const STORAGE_KEY = "fze:hide-stale";

export const HIDE_STALE_DEFAULT = false;

const listeners = new Set<() => void>();

function read(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(STORAGE_KEY) === "true";
  } catch {
    return false;
  }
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

function setHideStale(next: boolean): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, String(next));
  } catch {
    // ignore write failures (e.g. storage disabled)
  }
  for (const cb of listeners) cb();
}

export function useHideStale(): [boolean, (next: boolean | ((prev: boolean) => boolean)) => void] {
  const hideStale = useSyncExternalStore(subscribe, read, () => false);
  const update = (next: boolean | ((prev: boolean) => boolean)) => {
    setHideStale(typeof next === "function" ? next(read()) : next);
  };
  return [hideStale, update];
}
