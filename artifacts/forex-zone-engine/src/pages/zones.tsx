import { useEffect, useRef } from "react";
import { Target, RotateCcw } from "lucide-react";
import { useGetZones, useGetScannerStatus, getGetScannerStatusQueryKey, useGetZoneBacktestStats } from "@workspace/api-client-react";
import { DataSourceBadge } from "../components/data-source-badge";
import { EmptyState, ErrorState } from "../components/empty-state";
import { RunScanButton } from "../components/run-scan-button";
import { RefreshingIndicator } from "../components/refreshing-indicator";
import { useRealOnly, REAL_ONLY_DEFAULT } from "../lib/use-real-only";
import { useHideStale, HIDE_STALE_DEFAULT } from "../lib/use-hide-stale";
import { useBacktestParams, BACKTEST_PARAM_DEFAULTS } from "../lib/use-backtest-params";
import { useZoneFilters, ZONE_FILTER_DEFAULTS, type TypeFilter, type TFFilter, type SortOption } from "../lib/use-zone-filters";
import {
  parseZoneFiltersFromSearch,
  buildZoneFilterSearch,
  RR_OPTION_VALUES,
  ZONE_VIEW_DEFAULTS,
  type ZoneViewFilters,
} from "../lib/zone-filter-url";

const SORT_OPTIONS: { value: SortOption; label: string }[] = [
  { value: "probability", label: "Probability" },
  { value: "strength", label: "Strength" },
  { value: "newest", label: "Newest" },
  { value: "oldest", label: "Oldest" },
];

// Zones older than this (in days) are flagged as "stale" — they're more likely to
// have been tested or invalidated, so we dim them and badge them so traders can
// skip past their prime at a glance. Tweak this single value to adjust freshness.
const STALE_AGE_DAYS = 7;

const RR_OPTIONS = RR_OPTION_VALUES;
const SL_OPTIONS = [
  { label: "0.1%", value: 0.001 },
  { label: "0.2%", value: 0.002 },
  { label: "0.5%", value: 0.005 },
  { label: "1%", value: 0.01 },
] as const;

// Reflect the current Zones filters in the URL query string (replaceState so we
// don't flood browser history). Defaults are omitted to keep links clean.
function syncFiltersToUrl(filters: ZoneViewFilters): void {
  const qs = buildZoneFilterSearch(filters);
  const next = qs ? `${window.location.pathname}?${qs}` : window.location.pathname;
  window.history.replaceState(window.history.state, "", next);
}

export default function Zones() {
  const { params: backtestParams, setTargetRR, setSlPct, reset: resetBacktest } = useBacktestParams();
  const { targetRR, slPct } = backtestParams;

  const { data: zones = [], isLoading, isError, refetch } = useGetZones(backtestParams);
  const { data: scannerStatus } = useGetScannerStatus({
    query: { queryKey: getGetScannerStatusQueryKey(), refetchInterval: 10000 },
  });

  const sourceBySymbol = new Map(
    (scannerStatus?.lastScan?.results ?? []).map(r => [r.symbol, r.dataSource]),
  );

  const { filters, setTypeFilter, setTFFilter, setSort, reset: resetFilters } = useZoneFilters();
  const { typeFilter, tfFilter, sort } = filters;
  const [realOnly, setRealOnly] = useRealOnly();
  const [hideStale, setHideStale] = useHideStale();

  // The full filter state, used to build shareable URLs from any single change.
  const currentView: ZoneViewFilters = { typeFilter, tfFilter, targetRR, slPct, realOnly };

  // On first load, a URL with filter params reproduces that exact view: apply
  // it through the persisted hooks (which also writes it to localStorage). A URL
  // with no filter params is left alone so persisted per-device filters stand.
  const hydratedRef = useRef(false);
  useEffect(() => {
    if (hydratedRef.current) return;
    hydratedRef.current = true;
    const { present, filters: urlFilters } = parseZoneFiltersFromSearch(window.location.search);
    if (!present) return;
    setTypeFilter(urlFilters.typeFilter);
    setTFFilter(urlFilters.tfFilter);
    setTargetRR(urlFilters.targetRR);
    setSlPct(urlFilters.slPct);
    setRealOnly(urlFilters.realOnly);
    syncFiltersToUrl(urlFilters);
  }, [setTypeFilter, setTFFilter, setTargetRR, setSlPct, setRealOnly]);

  const isDefaultView =
    typeFilter === ZONE_FILTER_DEFAULTS.typeFilter &&
    tfFilter === ZONE_FILTER_DEFAULTS.tfFilter &&
    targetRR === BACKTEST_PARAM_DEFAULTS.targetRR &&
    slPct === BACKTEST_PARAM_DEFAULTS.slPct &&
    realOnly === REAL_ONLY_DEFAULT &&
    hideStale === HIDE_STALE_DEFAULT;

  const handleTypeFilter = (next: TypeFilter) => {
    setTypeFilter(next);
    syncFiltersToUrl({ ...currentView, typeFilter: next });
  };
  const handleTFFilter = (next: TFFilter) => {
    setTFFilter(next);
    syncFiltersToUrl({ ...currentView, tfFilter: next });
  };
  const handleTargetRR = (next: number) => {
    setTargetRR(next);
    syncFiltersToUrl({ ...currentView, targetRR: next });
  };
  const handleSlPct = (next: number) => {
    setSlPct(next);
    syncFiltersToUrl({ ...currentView, slPct: next });
  };
  const handleRealOnly = (next: boolean) => {
    setRealOnly(next);
    syncFiltersToUrl({ ...currentView, realOnly: next });
  };

  const resetAllFilters = () => {
    resetFilters();
    resetBacktest();
    setRealOnly(REAL_ONLY_DEFAULT);
    setHideStale(HIDE_STALE_DEFAULT);
    syncFiltersToUrl(ZONE_VIEW_DEFAULTS);
  };

  const filtered = zones.filter(z => {
    if (realOnly && sourceBySymbol.get(z.symbol) !== "real") return false;
    if (hideStale && isStale(z.ageDays)) return false;
    if (typeFilter !== "All" && z.type !== typeFilter) return false;
    if (tfFilter !== "all" && z.timeframe !== tfFilter) return false;
    return true;
  });

  // How many zones each active filter is responsible for hiding, counted
  // independently against the full set (counts may overlap when a zone is both
  // demo and stale, etc.). Used for the "showing X of Y" counter near the bar.
  const totalHidden = zones.length - filtered.length;
  const hiddenByDemo = realOnly ? zones.filter(z => sourceBySymbol.get(z.symbol) !== "real").length : 0;
  const hiddenByStale = hideStale ? zones.filter(z => isStale(z.ageDays)).length : 0;
  const hiddenByType = typeFilter !== "All" ? zones.filter(z => z.type !== typeFilter).length : 0;
  const hiddenByTF = tfFilter !== "all" ? zones.filter(z => z.timeframe !== tfFilter).length : 0;
  const hiddenBreakdown = [
    hiddenByDemo > 0 ? `${hiddenByDemo} demo` : null,
    hiddenByStale > 0 ? `${hiddenByStale} stale` : null,
    hiddenByType > 0 ? `${hiddenByType} other type` : null,
    hiddenByTF > 0 ? `${hiddenByTF} other TF` : null,
  ].filter(Boolean) as string[];

  const sorted = [...filtered].sort((a, b) => {
    switch (sort) {
      case "strength":
        return b.strength - a.strength;
      case "newest":
        return a.ageDays - b.ageDays;
      case "oldest":
        return b.ageDays - a.ageDays;
      case "probability":
      default:
        return b.probability - a.probability;
    }
  });

  const decimals = (symbol: string) => symbol.includes("JPY") ? 3 : 5;

  // Format a zone's age (in days, 1-decimal) into a human-readable "formed ... ago"
  // label. Sub-day ages collapse to "<1d" so we never show a misleading "0d".
  const formatAge = (ageDays: number) => {
    if (ageDays < 1) return "<1d ago";
    return `${ageDays}d ago`;
  };

  // A zone is "stale" once it's older than the freshness threshold — past its prime
  // and more likely to have been tested or invalidated. Declared as a hoisted
  // function so the `hideStale` filter (computed earlier) can call it safely.
  function isStale(ageDays: number) {
    return ageDays >= STALE_AGE_DAYS;
  }

  // Aggregate historical backtest performance by zone type (computed server-side
  // across all detected zones, including already-mitigated ones).
  const { data: stats } = useGetZoneBacktestStats(backtestParams);
  const aggByType = stats?.byType ?? [];
  const overall = stats?.overall;
  const hasStats = aggByType.some(s => s.decided > 0);
  const aggByZoneType = (stats?.byZoneType ?? []).filter(s => s.decided > 0);
  const hasZoneTypeStats = aggByZoneType.length > 0;

  return (
    <div>
      <div className="flex items-center justify-between mb-6">
        <div className="flex items-center gap-3">
          <h1 className="text-xl font-semibold text-white">Zones</h1>
          <RefreshingIndicator />
        </div>
        <div className="flex items-center gap-2">
          <RunScanButton />
          <div className="flex items-center gap-1.5" title="Reward-to-risk target used for the backtest">
            <span className="text-xs text-gray-500">Target</span>
            <div className="flex gap-1">
              {RR_OPTIONS.map(rr => (
                <button key={rr} onClick={() => handleTargetRR(rr)}
                  className={`px-2 py-1.5 text-xs rounded transition-colors ${
                    targetRR === rr ? "bg-white/15 text-white" : "text-gray-400 hover:text-white hover:bg-white/5"
                  }`}>
                  {rr}R
                </button>
              ))}
            </div>
          </div>
          <div className="flex items-center gap-1.5" title="Stop-loss size used for the backtest">
            <span className="text-xs text-gray-500">SL</span>
            <div className="flex gap-1">
              {SL_OPTIONS.map(sl => (
                <button key={sl.value} onClick={() => handleSlPct(sl.value)}
                  className={`px-2 py-1.5 text-xs rounded transition-colors ${
                    slPct === sl.value ? "bg-white/15 text-white" : "text-gray-400 hover:text-white hover:bg-white/5"
                  }`}>
                  {sl.label}
                </button>
              ))}
            </div>
          </div>
          <div className="w-px h-4 bg-white/10" />
          <div className="flex items-center gap-1.5" title="Sort the zone grid">
            <span className="text-xs text-gray-500">Sort</span>
            <select
              value={sort}
              onChange={e => setSort(e.target.value as SortOption)}
              className="px-2 py-1.5 text-xs rounded border border-white/10 bg-[#111827] text-gray-200 hover:text-white hover:bg-white/5 transition-colors focus:outline-none focus:border-white/30">
              {SORT_OPTIONS.map(o => (
                <option key={o.value} value={o.value} className="bg-[#111827] text-gray-200">
                  {o.label}
                </option>
              ))}
            </select>
          </div>
          <div className="w-px h-4 bg-white/10" />
          <button
            onClick={() => handleRealOnly(!realOnly)}
            title="Hide zones running on demo fallback candles"
            className={`px-3 py-1.5 text-xs rounded border transition-colors ${
              realOnly
                ? "border-emerald-500/40 text-emerald-400 bg-emerald-500/10"
                : "border-white/10 text-gray-400 hover:text-white hover:bg-white/5"
            }`}>
            Real data only
          </button>
          <button
            onClick={() => setHideStale(v => !v)}
            title={`Hide zones older than ${STALE_AGE_DAYS}d`}
            className={`px-3 py-1.5 text-xs rounded border transition-colors ${
              hideStale
                ? "border-amber-500/40 text-amber-400 bg-amber-500/10"
                : "border-white/10 text-gray-400 hover:text-white hover:bg-white/5"
            }`}>
            Hide stale
          </button>
          <div className="flex gap-1">
            {(["All", "Supply", "Demand"] as TypeFilter[]).map(f => (
              <button key={f} onClick={() => handleTypeFilter(f)}
                className={`px-3 py-1.5 text-xs rounded transition-colors ${
                  typeFilter === f ? "bg-white/15 text-white" : "text-gray-400 hover:text-white hover:bg-white/5"
                }`}>
                {f}
              </button>
            ))}
          </div>
          <div className="w-px h-4 bg-white/10" />
          <div className="flex gap-1">
            {(["all", "M15", "H4", "D1"] as TFFilter[]).map(f => (
              <button key={f} onClick={() => handleTFFilter(f)}
                className={`px-3 py-1.5 text-xs rounded transition-colors ${
                  tfFilter === f ? "bg-white/15 text-white" : "text-gray-400 hover:text-white hover:bg-white/5"
                }`}>
                {f === "all" ? "All TF" : f}
              </button>
            ))}
          </div>
          <div className="w-px h-4 bg-white/10" />
          <button
            onClick={resetAllFilters}
            disabled={isDefaultView}
            title="Reset all filters to defaults"
            className={`flex items-center gap-1.5 px-3 py-1.5 text-xs rounded border transition-colors ${
              isDefaultView
                ? "border-white/5 text-gray-600 cursor-default"
                : "border-white/10 text-gray-300 hover:text-white hover:bg-white/5"
            }`}>
            <RotateCcw className="w-3 h-3" />
            Reset
          </button>
        </div>
      </div>

      {!isLoading && !isError && zones.length > 0 && (
        <div className="mb-4 text-xs text-gray-500">
          Showing <span className="text-gray-300 font-semibold">{filtered.length}</span> of{" "}
          <span className="text-gray-300 font-semibold">{zones.length}</span> zones
          {totalHidden > 0 && (
            <>
              <span className="mx-1.5 text-gray-600">·</span>
              <span className="text-gray-400">{totalHidden} hidden</span>
              {hiddenBreakdown.length > 0 && (
                <span className="text-gray-600"> ({hiddenBreakdown.join(", ")})</span>
              )}
            </>
          )}
        </div>
      )}

      {!isLoading && !isError && hasStats && (
        <div className="mb-6">
          <div className="flex items-center justify-between mb-2">
            <p className="text-xs text-gray-500">Historical backtest performance by zone type</p>
            {overall && overall.decided > 0 && (
              <p className="text-xs text-gray-400">
                Overall:{" "}
                <span className={`font-semibold ${
                  overall.winRate >= 50 ? "text-emerald-400" : "text-orange-400"
                }`}>{overall.winRate}% win</span>
                <span className="mx-1.5 text-gray-600">·</span>
                <span className={`font-mono font-semibold ${
                  overall.netPips > 0 ? "text-emerald-400" : overall.netPips < 0 ? "text-red-400" : "text-gray-500"
                }`}>{overall.netPips > 0 ? `+${overall.netPips}` : overall.netPips} pips</span>
                <span className="mx-1.5 text-gray-600">·</span>
                <span className="text-gray-500">{overall.decided} closed</span>
              </p>
            )}
          </div>
          <div className="grid grid-cols-2 gap-4">
            {aggByType.map(s => (
              <div key={s.type} className="bg-[#111827] border border-white/5 rounded-lg p-4">
                <div className="flex items-center justify-between mb-2">
                  <span className={`text-xs px-2 py-0.5 rounded font-medium ${
                    s.type === "Demand" ? "bg-emerald-500/15 text-emerald-400" : "bg-red-500/15 text-red-400"
                  }`}>{s.type}</span>
                  <span className="text-xs text-gray-500">{s.decided} closed trades</span>
                </div>
                <div className="grid grid-cols-4 gap-2 text-xs">
                  <div>
                    <p className="text-gray-500">Win rate</p>
                    <p className={`text-lg font-bold ${
                      s.decided === 0 ? "text-gray-500" : s.winRate >= 50 ? "text-emerald-400" : "text-orange-400"
                    }`}>{s.decided === 0 ? "—" : `${s.winRate}%`}</p>
                  </div>
                  <div>
                    <p className="text-gray-500">Wins</p>
                    <p className="text-lg font-bold text-white">{s.wins}/{s.decided}</p>
                  </div>
                  <div>
                    <p className="text-gray-500">Net pips</p>
                    <p className={`text-lg font-bold font-mono ${
                      s.netPips > 0 ? "text-emerald-400" : s.netPips < 0 ? "text-red-400" : "text-gray-500"
                    }`}>{s.netPips > 0 ? `+${s.netPips}` : s.netPips}</p>
                  </div>
                  <div>
                    <p className="text-gray-500">Avg pips</p>
                    <p className={`text-lg font-bold font-mono ${
                      s.avgPips > 0 ? "text-emerald-400" : s.avgPips < 0 ? "text-red-400" : "text-gray-500"
                    }`}>{s.avgPips > 0 ? `+${s.avgPips}` : s.avgPips}</p>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {!isLoading && !isError && hasZoneTypeStats && (
        <div className="mb-6">
          <p className="text-xs text-gray-500 mb-2">Historical backtest performance by ICT structure</p>
          <div className="bg-[#111827] border border-white/5 rounded-lg overflow-hidden">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-gray-500 border-b border-white/5">
                  <th className="text-left font-medium px-4 py-2">Structure</th>
                  <th className="text-right font-medium px-4 py-2">Closed</th>
                  <th className="text-right font-medium px-4 py-2">Win rate</th>
                  <th className="text-right font-medium px-4 py-2">W / L</th>
                  <th className="text-right font-medium px-4 py-2">Net pips</th>
                  <th className="text-right font-medium px-4 py-2">Avg pips</th>
                </tr>
              </thead>
              <tbody>
                {aggByZoneType.map(s => (
                  <tr key={s.zoneType} className="border-b border-white/5 last:border-0">
                    <td className="px-4 py-2">
                      <span className="text-xs px-2 py-0.5 rounded font-medium bg-white/10 text-gray-200">{s.label}</span>
                    </td>
                    <td className="px-4 py-2 text-right text-gray-400">{s.decided}</td>
                    <td className={`px-4 py-2 text-right font-bold ${
                      s.winRate >= 50 ? "text-emerald-400" : "text-orange-400"
                    }`}>{s.winRate}%</td>
                    <td className="px-4 py-2 text-right font-mono text-white">{s.wins}/{s.losses}</td>
                    <td className={`px-4 py-2 text-right font-mono font-semibold ${
                      s.netPips > 0 ? "text-emerald-400" : s.netPips < 0 ? "text-red-400" : "text-gray-500"
                    }`}>{s.netPips > 0 ? `+${s.netPips}` : s.netPips}</td>
                    <td className={`px-4 py-2 text-right font-mono font-semibold ${
                      s.avgPips > 0 ? "text-emerald-400" : s.avgPips < 0 ? "text-red-400" : "text-gray-500"
                    }`}>{s.avgPips > 0 ? `+${s.avgPips}` : s.avgPips}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {isLoading ? (
        <div className="flex items-center justify-center h-40 text-gray-500 text-sm">Loading...</div>
      ) : isError ? (
        <div className="bg-[#111827] border border-white/5 rounded-lg overflow-hidden">
          <ErrorState
            title="Couldn’t load zones"
            hint="The scanner isn’t responding. Check the connection and try again."
            onRetry={() => refetch()}
          />
        </div>
      ) : (
        <div className="grid grid-cols-3 gap-4">
          {sorted.map(zone => {
            const zoneSource = sourceBySymbol.get(zone.symbol);
            const stale = isStale(zone.ageDays);
            return (
            <div key={zone.id} className={`bg-[#111827] border rounded-lg p-4 transition-opacity ${
              stale ? "border-white/5 opacity-60 hover:opacity-100" : "border-white/5"
            }`}>
              <div className="flex items-start justify-between mb-3">
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <p className="text-sm font-semibold text-white">{zone.symbol}</p>
                    <span className={`text-xs px-1.5 py-0.5 rounded font-medium ${
                      zone.timeframe === "M15"
                        ? "bg-blue-500/15 text-blue-400"
                        : zone.timeframe === "H4"
                        ? "bg-purple-500/15 text-purple-400"
                        : "bg-white/10 text-gray-300"
                    }`}>{zone.timeframe}</span>
                    {zoneSource && zoneSource !== "real" && (
                      <DataSourceBadge source={zoneSource} size="sm" />
                    )}
                    {stale && (
                      <span
                        title={`Older than ${STALE_AGE_DAYS}d — may have been tested or invalidated`}
                        className="text-xs px-1.5 py-0.5 rounded font-medium bg-amber-500/15 text-amber-400"
                      >Stale</span>
                    )}
                  </div>
                  <div className="mt-1">
                    <span className={`text-xs px-2 py-0.5 rounded font-medium ${
                      zone.type === "Demand" ? "bg-emerald-500/15 text-emerald-400" : "bg-red-500/15 text-red-400"
                    }`}>{zone.type}</span>
                  </div>
                </div>
                <div className="text-right">
                  <p className={`text-lg font-bold ${
                    zone.probability >= 90 ? "text-emerald-400" : zone.probability >= 80 ? "text-yellow-400" : "text-orange-400"
                  }`}>{zone.probability}%</p>
                  <p className="text-xs text-gray-500">probability</p>
                </div>
              </div>

              <div className="w-full bg-white/5 rounded-full h-1 mb-3">
                <div className={`h-1 rounded-full ${
                  zone.probability >= 90 ? "bg-emerald-400" : zone.probability >= 80 ? "bg-yellow-400" : "bg-orange-400"
                }`} style={{ width: `${zone.probability}%` }} />
              </div>

              <div className="grid grid-cols-2 gap-2 mb-3 text-xs">
                <div>
                  <p className="text-gray-500">High</p>
                  <p className="font-mono text-white">{zone.priceHigh.toFixed(decimals(zone.symbol))}</p>
                </div>
                <div>
                  <p className="text-gray-500">Low</p>
                  <p className="font-mono text-white">{zone.priceLow.toFixed(decimals(zone.symbol))}</p>
                </div>
              </div>

              <div className="grid grid-cols-3 gap-2 text-xs text-gray-500 mb-2">
                <div>Str: <span className="text-white font-semibold">{zone.strength}</span></div>
                <div>Tests: <span className="text-white font-semibold">{zone.tests}</span></div>
                <div title={`Zone formed ${zone.ageDays}d ago`}>Age: <span className={`font-semibold ${stale ? "text-amber-400" : "text-white"}`}>{formatAge(zone.ageDays)}</span></div>
              </div>

              <div className="text-xs text-gray-500">
                POC: <span className="font-mono text-white">{zone.poc.toFixed(decimals(zone.symbol))}</span>
                <span className="mx-2">|</span>
                HTF: <span className="text-white font-semibold">{zone.htfConfluence}</span>
              </div>

              <div className="mt-3 pt-3 border-t border-white/5 flex items-center justify-between text-xs">
                <span className="text-gray-500">Backtest</span>
                {(() => {
                  const bt = zone.backtest;
                  if (!bt?.triggered) {
                    return <span className="text-gray-600">No entry in window</span>;
                  }
                  if (bt.outcome === "open") {
                    return <span className="text-gray-400">Triggered · open</span>;
                  }
                  const win = bt.outcome === "win";
                  const pips = bt.pipsGained ?? 0;
                  return (
                    <span className="flex items-center gap-2">
                      <span className={`px-1.5 py-0.5 rounded font-medium ${
                        win ? "bg-emerald-500/15 text-emerald-400" : "bg-red-500/15 text-red-400"
                      }`}>{win ? "WIN" : "LOSS"}</span>
                      <span className={`font-mono font-semibold ${win ? "text-emerald-400" : "text-red-400"}`}>
                        {pips > 0 ? `+${pips}` : pips} pips
                      </span>
                    </span>
                  );
                })()}
              </div>
            </div>
          );
          })}
          {sorted.length === 0 && (
            <div className="col-span-3">
              {zones.length === 0 ? (
                <EmptyState
                  icon={Target}
                  title="No zones yet"
                  hint="Run a scan to detect supply & demand zones."
                  action={<RunScanButton variant="primary" />}
                />
              ) : (
                <EmptyState
                  icon={Target}
                  title={`No zones match ${tfFilter === "all" ? "these filters" : tfFilter}`}
                  hint={
                    realOnly || hideStale
                      ? "Try turning off “Real data only” / “Hide stale” or widening the filters."
                      : "Try a different type or timeframe filter."
                  }
                />
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
