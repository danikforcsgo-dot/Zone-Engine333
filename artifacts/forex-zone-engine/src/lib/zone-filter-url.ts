import { ZONE_FILTER_DEFAULTS, type TypeFilter, type TFFilter } from "./use-zone-filters";
import { BACKTEST_PARAM_DEFAULTS } from "./use-backtest-params";
import { REAL_ONLY_DEFAULT } from "./use-real-only";

// Canonical filter option values, shared between the Zones UI controls and the
// URL parser so a shared link can only ever round-trip to a selectable state.
export const RR_OPTION_VALUES = [1, 1.5, 2, 3] as const;
export const SL_OPTION_VALUES = [0.001, 0.002, 0.005, 0.01] as const;

const TYPE_OPTIONS: TypeFilter[] = ["All", "Supply", "Demand"];
const TF_OPTIONS: TFFilter[] = ["all", "M15", "D1", "H4"];

// The full set of Zones-page filters that can be reflected in the URL.
export interface ZoneViewFilters {
  typeFilter: TypeFilter;
  tfFilter: TFFilter;
  targetRR: number;
  slPct: number;
  realOnly: boolean;
}

export const ZONE_VIEW_DEFAULTS: ZoneViewFilters = {
  typeFilter: ZONE_FILTER_DEFAULTS.typeFilter,
  tfFilter: ZONE_FILTER_DEFAULTS.tfFilter,
  targetRR: BACKTEST_PARAM_DEFAULTS.targetRR,
  slPct: BACKTEST_PARAM_DEFAULTS.slPct,
  realOnly: REAL_ONLY_DEFAULT,
};

// URL query-string keys for each filter. Kept short for shareable links.
const PARAM_KEYS = ["type", "tf", "rr", "sl", "real"] as const;

function parseNumber(raw: string | null, allowed: readonly number[], fallback: number): number {
  if (raw === null) return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && allowed.includes(n) ? n : fallback;
}

/**
 * Parse Zones filters from a URL search string.
 *
 * `present` is true when the URL carries at least one recognised filter key —
 * that's the signal that the link encodes an explicit view to reproduce, so
 * callers should apply the full returned set (missing keys fall back to
 * defaults). When `present` is false the URL has no filter intent and callers
 * should leave the persisted (localStorage) filters untouched.
 */
export function parseZoneFiltersFromSearch(search: string): {
  present: boolean;
  filters: ZoneViewFilters;
} {
  const params = new URLSearchParams(search);
  const present = PARAM_KEYS.some(k => params.has(k));

  const rawType = params.get("type");
  const rawTf = params.get("tf");
  const rawReal = params.get("real");

  return {
    present,
    filters: {
      typeFilter:
        rawType && TYPE_OPTIONS.includes(rawType as TypeFilter)
          ? (rawType as TypeFilter)
          : ZONE_VIEW_DEFAULTS.typeFilter,
      tfFilter:
        rawTf && TF_OPTIONS.includes(rawTf as TFFilter)
          ? (rawTf as TFFilter)
          : ZONE_VIEW_DEFAULTS.tfFilter,
      targetRR: parseNumber(params.get("rr"), RR_OPTION_VALUES, ZONE_VIEW_DEFAULTS.targetRR),
      slPct: parseNumber(params.get("sl"), SL_OPTION_VALUES, ZONE_VIEW_DEFAULTS.slPct),
      realOnly: rawReal === null ? ZONE_VIEW_DEFAULTS.realOnly : rawReal === "true",
    },
  };
}

/**
 * Build a query string (no leading `?`) reflecting the given filters. Only
 * non-default values are included so default views keep clean URLs.
 */
export function buildZoneFilterSearch(filters: ZoneViewFilters): string {
  const params = new URLSearchParams();
  if (filters.typeFilter !== ZONE_VIEW_DEFAULTS.typeFilter) params.set("type", filters.typeFilter);
  if (filters.tfFilter !== ZONE_VIEW_DEFAULTS.tfFilter) params.set("tf", filters.tfFilter);
  if (filters.targetRR !== ZONE_VIEW_DEFAULTS.targetRR) params.set("rr", String(filters.targetRR));
  if (filters.slPct !== ZONE_VIEW_DEFAULTS.slPct) params.set("sl", String(filters.slPct));
  if (filters.realOnly !== ZONE_VIEW_DEFAULTS.realOnly) params.set("real", String(filters.realOnly));
  return params.toString();
}
