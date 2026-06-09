import { useState, useRef, useEffect } from "react";
import { Star, Wifi, TrendingUp } from "lucide-react";
import { useGetPairs, useGetScannerStatus, getGetPairsQueryKey, getGetScannerStatusQueryKey } from "@workspace/api-client-react";
import { DataSourceBadge } from "../components/data-source-badge";
import { EmptyState, ErrorState } from "../components/empty-state";
import { RunScanButton } from "../components/run-scan-button";
import { RefreshingIndicator } from "../components/refreshing-indicator";
import { LastScanned } from "../components/last-scanned";
import { useRealOnly } from "../lib/use-real-only";

type Filter = "All" | "Majors" | "Minors" | "Favorites";

export default function Pairs() {
  const { data: pairs = [], isLoading, isError, refetch, dataUpdatedAt } = useGetPairs({
    query: { queryKey: getGetPairsQueryKey(), refetchInterval: 5000 },
  });
  const { data: scannerStatus } = useGetScannerStatus({
    query: { queryKey: getGetScannerStatusQueryKey(), refetchInterval: 10000 },
  });

  const sourceBySymbol = new Map(
    (scannerStatus?.lastScan?.results ?? []).map(r => [r.symbol, r.dataSource]),
  );
  const [filter, setFilter] = useState<Filter>("All");
  const [realOnly, setRealOnly] = useRealOnly();
  const [favorites, setFavorites] = useState<Set<string>>(new Set(["gbpusd", "eurusd"]));
  const [flashing, setFlashing] = useState<Record<string, "up" | "down">>({});
  const prevPrices = useRef<Record<string, number>>({});

  useEffect(() => {
    const updates: Record<string, "up" | "down"> = {};
    for (const p of pairs) {
      const prev = prevPrices.current[p.id];
      if (prev !== undefined && prev !== p.price) {
        updates[p.id] = p.price > prev ? "up" : "down";
      }
      prevPrices.current[p.id] = p.price;
    }
    if (Object.keys(updates).length > 0) {
      setFlashing(updates);
      const t = setTimeout(() => setFlashing({}), 600);
      return () => clearTimeout(t);
    }
    return undefined;
  }, [dataUpdatedAt]);

  const filtered = pairs.filter(p => {
    if (realOnly && sourceBySymbol.get(p.symbol) !== "real") return false;
    if (filter === "Majors") return p.category === "Major";
    if (filter === "Minors") return p.category === "Minor";
    if (filter === "Favorites") return favorites.has(p.id);
    return true;
  });

  const toggleFav = (id: string) => {
    setFavorites(prev => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  };

  const anyLive = pairs.some((p: any) => p.livePrice);

  return (
    <div>
      <div className="flex items-center justify-between mb-6">
        <div className="flex items-center gap-3">
          <h1 className="text-xl font-semibold text-white">Pairs</h1>
          <div className="flex items-center gap-1.5">
            <Wifi size={12} className={anyLive ? "text-emerald-400" : "text-gray-600"} />
            <span className={`text-xs ${anyLive ? "text-emerald-400" : "text-gray-600"}`}>
              {anyLive ? "Live · 5s" : "Connecting…"}
            </span>
          </div>
          <LastScanned scannedAt={scannerStatus?.lastScan?.scannedAt} />
          <RefreshingIndicator />
        </div>
        <div className="flex items-center gap-2">
          <RunScanButton />
          <button
            onClick={() => setRealOnly(v => !v)}
            title="Hide pairs running on demo fallback candles"
            className={`px-3 py-1.5 text-xs rounded border transition-colors ${
              realOnly
                ? "border-emerald-500/40 text-emerald-400 bg-emerald-500/10"
                : "border-white/10 text-gray-400 hover:text-white hover:bg-white/5"
            }`}>
            Real data only
          </button>
          <div className="flex gap-1">
            {(["All", "Majors", "Minors", "Favorites"] as Filter[]).map(f => (
              <button key={f} onClick={() => setFilter(f)}
                className={`px-3 py-1.5 text-xs rounded transition-colors ${
                  filter === f ? "bg-white/15 text-white" : "text-gray-400 hover:text-white hover:bg-white/5"
                }`}>
                {f}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="bg-[#111827] border border-white/5 rounded-lg overflow-hidden">
        {isLoading ? (
          <div className="flex items-center justify-center h-40 text-gray-500 text-sm">Loading...</div>
        ) : isError ? (
          <ErrorState
            title="Couldn’t load pairs"
            hint="The price feed isn’t responding. Check the connection and try again."
            onRetry={() => refetch()}
          />
        ) : (
          <div>
            {filtered.map((pair, i) => {
              const flash = flashing[pair.id];
              const pairSource = sourceBySymbol.get(pair.symbol);
              return (
                <div key={pair.id}
                  className={`flex items-center px-5 py-4 transition-colors duration-300 ${
                    i < filtered.length - 1 ? "border-b border-white/5" : ""
                  } ${flash === "up" ? "bg-emerald-500/8" : flash === "down" ? "bg-red-500/8" : ""}`}>
                  <button onClick={() => toggleFav(pair.id)} className="mr-4 text-gray-600 hover:text-yellow-400 transition-colors">
                    <Star size={14} fill={favorites.has(pair.id) ? "currentColor" : "none"}
                      className={favorites.has(pair.id) ? "text-yellow-400" : ""} />
                  </button>
                  <div className="flex-1">
                    <p className="text-sm font-semibold text-white">{pair.symbol}</p>
                    <p className="text-xs text-gray-500">{pair.name}</p>
                  </div>
                  <div className="text-right mr-8">
                    <p className={`text-base font-mono font-semibold transition-colors duration-300 ${
                      flash === "up" ? "text-emerald-400" : flash === "down" ? "text-red-400" : "text-white"
                    }`}>
                      {pair.price.toFixed(pair.symbol.includes("JPY") ? 3 : 5)}
                    </p>
                    <p className={`text-xs font-mono ${pair.change >= 0 ? "text-emerald-400" : "text-red-400"}`}>
                      {pair.change >= 0 ? "↗+" : "↘"}{Math.abs(pair.change).toFixed(2)}%
                    </p>
                  </div>
                  <div className={`text-xs mr-8 font-medium ${
                    pair.trend === "Bullish" ? "text-emerald-400" : pair.trend === "Bearish" ? "text-red-400" : "text-gray-400"
                  }`}>
                    {pair.trend === "Bullish" ? "↗" : pair.trend === "Bearish" ? "↘" : "→"} {pair.trend}
                  </div>
                  <div className="text-xs text-gray-500 mr-6 text-right w-20">
                    <span className="text-white font-mono font-semibold">{pair.zoneCount}</span><br />
                    <span>Zones</span>
                  </div>
                  <div className="text-xs text-gray-500 mr-6 text-right w-20">
                    <span className="text-white font-mono font-semibold">{pair.signalCount}</span><br />
                    <span>Signals</span>
                  </div>
                  <div className="flex items-center gap-2 w-32 justify-end">
                    {pairSource && pairSource !== "real" && (
                      <DataSourceBadge source={pairSource} size="sm" />
                    )}
                    <span className={`text-xs px-2 py-0.5 rounded border ${
                      pair.category === "Major" ? "border-gray-600 text-gray-300" : "border-gray-700 text-gray-500"
                    }`}>
                      {pair.category}
                    </span>
                  </div>
                </div>
              );
            })}
            {filtered.length === 0 && (
              pairs.length === 0 ? (
                <EmptyState
                  icon={Wifi}
                  title="No pairs yet"
                  hint="Waiting for the price feed to connect…"
                />
              ) : (
                <EmptyState
                  icon={TrendingUp}
                  title="No pairs match this filter"
                  hint={
                    realOnly
                      ? "Try turning off “Real data only” or pick a different filter."
                      : "Try a different filter."
                  }
                />
              )
            )}
          </div>
        )}
      </div>
    </div>
  );
}
