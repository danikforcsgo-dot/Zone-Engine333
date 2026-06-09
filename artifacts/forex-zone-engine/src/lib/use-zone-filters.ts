import { useSyncExternalStore } from "react";

const STORAGE_KEY = "fze:zone-filters";

export type TypeFilter = "All" | "Supply" | "Demand";
export type TFFilter = "all" | "M15" | "D1" | "H4";
export type SortOption = "probability" | "strength" | "newest" | "oldest";

export interface ZoneFilters {
  typeFilter: TypeFilter;
  tfFilter: TFFilter;
  sort: SortOption;
}

const TYPE_OPTIONS: TypeFilter[] = ["All", "Supply", "Demand"];
const TF_OPTIONS: TFFilter[] = ["all", "M15", "D1", "H4"];
const SORT_OPTIONS: SortOption[] = ["probability", "strength", "newest", "oldest"];

const DEFAULTS: ZoneFilters = { typeFilter: "All", tfFilter: "M15", sort: "probability" };

const listeners = new Set<() => void>();

let cache: ZoneFilters = DEFAULTS;

function read(): ZoneFilters {
  if (typeof window === "undefined") return DEFAULTS;
  let next = DEFAULTS;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<ZoneFilters>;
      next = {
        typeFilter:
          typeof parsed.typeFilter === "string" && TYPE_OPTIONS.includes(parsed.typeFilter as TypeFilter)
            ? (parsed.typeFilter as TypeFilter)
            : DEFAULTS.typeFilter,
        tfFilter:
          typeof parsed.tfFilter === "string" && TF_OPTIONS.includes(parsed.tfFilter as TFFilter)
            ? (parsed.tfFilter as TFFilter)
            : DEFAULTS.tfFilter,
        sort:
          typeof parsed.sort === "string" && SORT_OPTIONS.includes(parsed.sort as SortOption)
            ? (parsed.sort as SortOption)
            : DEFAULTS.sort,
      };
    }
  } catch {
    next = DEFAULTS;
  }
  // Keep a stable reference so useSyncExternalStore doesn't loop.
  if (next.typeFilter !== cache.typeFilter || next.tfFilter !== cache.tfFilter || next.sort !== cache.sort) {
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

function write(next: ZoneFilters): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore write failures (e.g. storage disabled)
  }
  cache = next;
  for (const cb of listeners) cb();
}

export const ZONE_FILTER_DEFAULTS: ZoneFilters = DEFAULTS;

export function useZoneFilters(): {
  filters: ZoneFilters;
  setTypeFilter: (typeFilter: TypeFilter) => void;
  setTFFilter: (tfFilter: TFFilter) => void;
  setSort: (sort: SortOption) => void;
  reset: () => void;
} {
  const filters = useSyncExternalStore(subscribe, read, () => DEFAULTS);
  return {
    filters,
    setTypeFilter: (typeFilter: TypeFilter) => write({ ...read(), typeFilter }),
    setTFFilter: (tfFilter: TFFilter) => write({ ...read(), tfFilter }),
    setSort: (sort: SortOption) => write({ ...read(), sort }),
    reset: () => write(DEFAULTS),
  };
}
