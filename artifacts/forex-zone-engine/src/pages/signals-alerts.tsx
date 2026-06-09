import { useState, useEffect, useRef } from "react";
import { Wifi, Bell, Trash2, Plus, X, Zap, RefreshCw } from "lucide-react";
import {
  useGetSignals,
  useCancelSignal,
  useGetAlerts,
  useUpdateAlert,
  useDeleteAlert,
  useCreateAlert,
  useGetScannerStatus,
  useScanAllPairs,
  getGetSignalsQueryKey,
  getGetAlertsQueryKey,
  getGetScannerStatusQueryKey,
  getGetPairsQueryKey,
  getGetZonesQueryKey,
  getGetZoneBacktestStatsQueryKey,
  type ScannerStatus,
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { DataSourceBadge } from "../components/data-source-badge";
import { LastScanned } from "../components/last-scanned";
import { EmptyState, ErrorState } from "../components/empty-state";
import { RunScanButton } from "../components/run-scan-button";
import { RefreshingIndicator } from "../components/refreshing-indicator";
import { useRealOnly } from "../lib/use-real-only";
import { useSignalSort, type SignalSortOption } from "../lib/use-signal-sort";
import { useEntryAlerts } from "../lib/use-entry-alerts";

type StatusFilter = "All" | "Active" | "Triggered" | "Hit Tp" | "Hit Sl" | "Cancelled";
type AlertType = "zone entry" | "price reach" | "bias change" | "signal trigger";

const SORT_OPTIONS: { value: SignalSortOption; label: string }[] = [
  { value: "confidence", label: "Confidence" },
  { value: "rr", label: "R:R" },
  { value: "distance", label: "Distance to entry" },
];

const sessionFlag: Record<string, string> = {
  London: "🇬🇧", "New York": "🇺🇸", Tokyo: "🇯🇵", Sydney: "🇦🇺",
};

const typeColor: Record<AlertType, string> = {
  "zone entry": "bg-emerald-500/20 text-emerald-400",
  "price reach": "bg-blue-500/20 text-blue-400",
  "bias change": "bg-purple-500/20 text-purple-400",
  "signal trigger": "bg-orange-500/20 text-orange-400",
};

function distancePips(current: number, entry: number, isJpy: boolean): { pips: number; side: "above" | "below" } {
  const mult = isJpy ? 100 : 10000;
  const raw = Math.round((entry - current) * mult);
  return { pips: Math.abs(raw), side: raw > 0 ? "below" : "above" };
}

function pipsDistance(current: number, target: number, isJpy: boolean): number {
  return Math.round(Math.abs(target - current) * (isJpy ? 100 : 10000));
}

function proximityClass(pips: number): string {
  if (pips <= 10) return "text-yellow-400";
  if (pips <= 30) return "text-blue-400";
  return "text-gray-500";
}

export default function SignalsAlerts() {
  const queryClient = useQueryClient();
  const autoScanFired = useRef(false);

  // ── Signals ──────────────────────────────────────────────────────────────
  const { data: signals = [], isLoading: signalsLoading, isError: signalsError, refetch: refetchSignals } = useGetSignals({
    query: { queryKey: getGetSignalsQueryKey(), refetchInterval: 5000 },
  });
  const { mutate: cancelSignal } = useCancelSignal();
  const { data: scannerStatus } = useGetScannerStatus({
    query: { queryKey: getGetScannerStatusQueryKey(), refetchInterval: 5000 },
  });
  const { mutate: scanAll, isPending: isAutoScanning } = useScanAllPairs();

  // Auto-trigger the first scan on mount if no scan has run yet.
  useEffect(() => {
    if (autoScanFired.current) return;
    if (scannerStatus === undefined) return; // still loading status
    if (scannerStatus.lastScan !== null) return; // scan already happened
    autoScanFired.current = true;
    scanAll(undefined, {
      onSuccess: (summary) => {
        queryClient.setQueryData<ScannerStatus>(getGetScannerStatusQueryKey(), {
          scanning: false,
          lastScan: summary,
        });
        queryClient.invalidateQueries({ queryKey: getGetPairsQueryKey() });
        queryClient.invalidateQueries({ queryKey: getGetZonesQueryKey() });
        queryClient.invalidateQueries({ queryKey: getGetSignalsQueryKey() });
        queryClient.invalidateQueries({ queryKey: getGetAlertsQueryKey() });
        queryClient.invalidateQueries({ queryKey: getGetScannerStatusQueryKey() });
        queryClient.invalidateQueries({ queryKey: getGetZoneBacktestStatsQueryKey() });
      },
    });
  }, [scannerStatus, scanAll, queryClient]);
  const overallSource = scannerStatus?.lastScan?.dataSource;
  const sourceBySymbol = new Map(
    (scannerStatus?.lastScan?.results ?? []).map((r) => [r.symbol, r.dataSource]),
  );
  const [filter, setFilter] = useState<StatusFilter>("All");
  const [realOnly, setRealOnly] = useRealOnly();
  const { sort, setSort } = useSignalSort();

  const filteredSignals = signals.filter((s) => {
    if (realOnly && sourceBySymbol.get(s.symbol) !== "real") return false;
    if (filter === "All") return true;
    if (filter === "Hit Tp") return s.status === "Hit TP";
    if (filter === "Hit Sl") return s.status === "Hit SL";
    return s.status === filter;
  });

  // Live distance (in pips) from current price to the signal entry. Signals
  // without a live price sort last regardless of direction.
  const distanceToEntry = (s: (typeof signals)[number]): number => {
    const current = (s as any).currentPrice as number | undefined;
    if (current === undefined) return Number.POSITIVE_INFINITY;
    return distancePips(current, s.entry, s.symbol.includes("JPY")).pips;
  };

  const sortedSignals = [...filteredSignals].sort((a, b) => {
    switch (sort) {
      case "rr":
        return b.rr - a.rr;
      case "distance":
        return distanceToEntry(a) - distanceToEntry(b);
      case "confidence":
      default:
        return b.confidence - a.confidence;
    }
  });

  const handleCancel = (id: string) => {
    cancelSignal({ id }, {
      onSuccess: () => queryClient.invalidateQueries({ queryKey: ["/api/signals"] }),
    });
  };

  const anyLive = signals.some((s: any) => s.currentPrice !== undefined);

  // Fire browser notification + beep when price enters ≤10 pip entry window.
  useEntryAlerts(signals as any);

  // ── Alerts ───────────────────────────────────────────────────────────────
  const { data: alerts = [], isLoading: alertsLoading, isError: alertsError, refetch: refetchAlerts } = useGetAlerts({
    query: { queryKey: getGetAlertsQueryKey(), refetchInterval: 5000 },
  });
  const { mutate: updateAlert } = useUpdateAlert();
  const { mutate: deleteAlert } = useDeleteAlert();
  const { mutate: createAlert } = useCreateAlert();
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState({
    symbol: "EURUSD", type: "zone entry" as AlertType, price: "", description: "",
  });

  const handleToggle = (id: string, active: boolean) => {
    updateAlert({ id, data: { active: !active } }, {
      onSuccess: () => queryClient.invalidateQueries({ queryKey: ["/api/alerts"] }),
    });
  };

  const handleDelete = (id: string) => {
    deleteAlert({ id }, { onSuccess: () => queryClient.invalidateQueries({ queryKey: ["/api/alerts"] }) });
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    createAlert({
      data: { symbol: form.symbol, type: form.type, price: parseFloat(form.price), description: form.description },
    }, { onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["/api/alerts"] }); setShowForm(false); } });
  };

  return (
    <div>
      {/* Header */}
      <div className="flex items-center gap-3 mb-5">
        <h1 className="text-xl font-semibold text-white">Signals &amp; Alerts</h1>
        <span className="text-xs px-2 py-0.5 rounded border border-blue-500/40 text-blue-400 font-medium">M15</span>
        <div className="flex items-center gap-1.5">
          <Wifi size={12} className={anyLive ? "text-emerald-400" : "text-gray-600"} />
          <span className={`text-xs ${anyLive ? "text-emerald-400" : "text-gray-600"}`}>
            {anyLive ? "Live · 5s" : "Connecting…"}
          </span>
        </div>
        {overallSource && <DataSourceBadge source={overallSource} />}
        <LastScanned scannedAt={scannerStatus?.lastScan?.scannedAt} />
      </div>

      {/* Signals section */}
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2">
          <h2 className="text-sm font-semibold text-white">Signals</h2>
          <span className="text-xs px-1.5 py-0.5 rounded bg-white/10 text-gray-300">{signals.length}</span>
          <RefreshingIndicator />
        </div>
        <div className="flex items-center gap-2">
          <RunScanButton />
          <button
            onClick={() => setRealOnly((v) => !v)}
            title="Hide signals built on demo fallback candles"
            className={`px-3 py-1.5 text-xs rounded border transition-colors ${
              realOnly
                ? "border-emerald-500/40 text-emerald-400 bg-emerald-500/10"
                : "border-white/10 text-gray-400 hover:text-white hover:bg-white/5"
            }`}>
            Real data only
          </button>
          <div className="w-px h-4 bg-white/10" />
          <div className="flex items-center gap-1.5" title="Sort the signals list">
            <span className="text-xs text-gray-500">Sort</span>
            <select
              value={sort}
              onChange={(e) => setSort(e.target.value as SignalSortOption)}
              className="px-2 py-1.5 text-xs rounded border border-white/10 bg-[#111827] text-gray-200 hover:text-white hover:bg-white/5 transition-colors focus:outline-none focus:border-white/30">
              {SORT_OPTIONS.map((o) => (
                <option key={o.value} value={o.value} className="bg-[#111827] text-gray-200">
                  {o.label}
                </option>
              ))}
            </select>
          </div>
          <div className="w-px h-4 bg-white/10" />
          <div className="flex gap-1">
            {(["All", "Active", "Triggered", "Hit Tp", "Hit Sl", "Cancelled"] as StatusFilter[]).map((f) => (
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
        {signalsLoading ? (
            <div className="flex items-center justify-center h-40 text-gray-500 text-sm">Loading...</div>
          ) : signalsError ? (
            <ErrorState
              title="Couldn’t load signals"
              hint="The scanner isn’t responding. Check the connection and try again."
              onRetry={() => refetchSignals()}
            />
          ) : (
            <div>
              {sortedSignals.map((signal, i) => {
                const isJpy = signal.symbol.includes("JPY");
                const dec = isJpy ? 3 : 5;
                const currentPrice = (signal as any).currentPrice as number | undefined;
                const { pips, side } = currentPrice !== undefined
                  ? distancePips(currentPrice, signal.entry, isJpy)
                  : { pips: 0, side: "above" as const };
                const entryReached = currentPrice !== undefined && pips <= 5;
                const slPips = pipsDistance(signal.entry, signal.stopLoss, isJpy);
                const tp1Pips = pipsDistance(signal.entry, signal.takeProfit1, isJpy);
                const tp2Pips = pipsDistance(signal.entry, signal.takeProfit2, isJpy);

                return (
                  <div key={signal.id}
                    className={`p-5 ${i < sortedSignals.length - 1 ? "border-b border-white/5" : ""} ${
                      entryReached ? "bg-emerald-500/5" : ""
                    }`}>
                    <div className="flex items-start justify-between gap-4">
                      <div className="flex items-start gap-3 flex-1 min-w-0">
                        <span className={`text-xs font-bold px-2.5 py-1 rounded mt-0.5 flex-shrink-0 ${
                          signal.direction === "BUY"
                            ? "bg-emerald-500/20 text-emerald-400"
                            : "bg-red-500/20 text-red-400"
                        }`}>{signal.direction}</span>
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 mb-0.5 flex-wrap">
                            <span className="text-sm font-semibold text-white">{signal.symbol}</span>
                            <span className="text-xs bg-blue-500/15 text-blue-400 border border-blue-500/30 px-1.5 py-0.5 rounded">
                              {(signal as any).timeframe ?? "M15"}
                            </span>
                            {(() => {
                              const sigSource = sourceBySymbol.get(signal.symbol);
                              return sigSource && sigSource !== "real"
                                ? <DataSourceBadge source={sigSource} size="sm" />
                                : null;
                            })()}
                            <span className="text-xs bg-white/8 text-gray-300 px-2 py-0.5 rounded">{signal.status}</span>
                            <span className="text-xs text-gray-500">
                              {sessionFlag[signal.session] ?? ""} {signal.session}
                            </span>
                            {entryReached && (
                              <span className="text-xs bg-emerald-500/20 text-emerald-400 px-2 py-0.5 rounded animate-pulse">
                                ⚡ Entry Zone
                              </span>
                            )}
                          </div>
                          <p className="text-xs text-gray-500 max-w-xl leading-relaxed">{signal.description}</p>
                          {currentPrice !== undefined && (
                            <div className="flex items-center gap-3 mt-1.5">
                              <span className="text-xs text-gray-600">Current:</span>
                              <span className="text-xs font-mono text-gray-300">{currentPrice.toFixed(dec)}</span>
                              <span className={`text-xs font-mono ${pips <= 15 ? "text-yellow-400" : "text-gray-600"}`}>
                                {pips}p {side} entry
                              </span>
                            </div>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-5 flex-shrink-0">
                        <div className="grid grid-cols-4 gap-4 text-xs text-right">
                          <div>
                            <p className="text-gray-500 mb-1">Entry</p>
                            <p className="font-mono text-white">{signal.entry.toFixed(dec)}</p>
                            {currentPrice !== undefined && (
                              <p className="font-mono text-gray-500 mt-0.5">{pips}p {side}</p>
                            )}
                          </div>
                          <div>
                            <p className="text-gray-500 mb-1">Stop Loss</p>
                            <p className="font-mono text-red-400">{signal.stopLoss.toFixed(dec)}</p>
                            <p className="font-mono text-red-400/60 mt-0.5">{slPips}p</p>
                          </div>
                          <div>
                            <p className="text-gray-500 mb-1">TP1</p>
                            <p className="font-mono text-emerald-400">{signal.takeProfit1.toFixed(dec)}</p>
                            <p className="font-mono text-emerald-400/60 mt-0.5">{tp1Pips}p</p>
                          </div>
                          <div>
                            <p className="text-gray-500 mb-1">TP2</p>
                            <p className="font-mono text-emerald-400">{signal.takeProfit2.toFixed(dec)}</p>
                            <p className="font-mono text-emerald-400/60 mt-0.5">{tp2Pips}p</p>
                          </div>
                        </div>
                        <div className="text-right min-w-14">
                          <p className={`text-lg font-bold ${
                            signal.confidence >= 90 ? "text-emerald-400"
                            : signal.confidence >= 80 ? "text-yellow-400"
                            : "text-orange-400"
                          }`}>{signal.confidence}%</p>
                          <p className="text-xs text-gray-500">RR {signal.rr.toFixed(1)}</p>
                        </div>
                        {signal.status === "Active" && (
                          <button onClick={() => handleCancel(signal.id)}
                            className="text-xs px-3 py-1.5 rounded border border-white/10 text-gray-400 hover:text-white hover:border-white/20 transition-colors">
                            Cancel
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
              {sortedSignals.length === 0 && (
                signals.length === 0 ? (
                  <EmptyState
                    icon={Zap}
                    title={isAutoScanning || scannerStatus?.scanning ? "Scanning markets…" : "No signals yet"}
                    hint={
                      isAutoScanning || scannerStatus?.scanning
                        ? "Analysing all pairs — this takes a few seconds."
                        : "The scanner runs automatically every minute."
                    }
                    action={
                      isAutoScanning || scannerStatus?.scanning ? (
                        <div className="flex items-center gap-2 text-xs text-gray-500">
                          <RefreshCw size={12} className="animate-spin text-blue-400" />
                          <span className="text-blue-400">Auto-scanning…</span>
                        </div>
                      ) : undefined
                    }
                  />
                ) : (
                  <EmptyState
                    icon={Zap}
                    title="No signals match this filter"
                    hint={
                      realOnly
                        ? "Try turning off “Real data only” or pick a different status."
                        : "Try a different status filter."
                    }
                  />
                )
              )}
            </div>
          )}
      </div>

      {/* Alerts section */}
      <div className="flex items-center justify-between mt-8 mb-3">
        <div className="flex items-center gap-2">
          <h2 className="text-sm font-semibold text-white">Alerts</h2>
          <span className="text-xs px-1.5 py-0.5 rounded bg-white/10 text-gray-300">{alerts.length}</span>
        </div>
        <button onClick={() => setShowForm(true)}
          className="flex items-center gap-2 text-xs px-3 py-2 rounded border border-white/15 text-white hover:bg-white/5 transition-colors">
          <Plus size={13} /> New Alert
        </button>
      </div>

      <div className="bg-[#111827] border border-white/5 rounded-lg overflow-hidden">
        {alertsLoading ? (
            <div className="flex items-center justify-center h-40 text-gray-500 text-sm">Loading...</div>
          ) : alertsError ? (
            <ErrorState
              title="Couldn’t load alerts"
              hint="The server isn’t responding. Check the connection and try again."
              onRetry={() => refetchAlerts()}
            />
          ) : (
            <div>
              {alerts.map((alert, i) => {
                const current: number | undefined = (alert as any).currentPrice;
                const isJpy = alert.symbol.includes("JPY");
                const dec = isJpy ? 3 : 5;
                const pips = current !== undefined ? pipsDistance(current, alert.price, isJpy) : null;
                const isTriggered = pips !== null && pips <= 10;

                return (
                  <div key={alert.id}
                    className={`flex items-start px-5 py-4 gap-4 ${i < alerts.length - 1 ? "border-b border-white/5" : ""} ${
                      isTriggered && alert.active ? "bg-yellow-500/5" : ""
                    }`}>
                    <div className="mt-0.5 flex-shrink-0">
                      {isTriggered && alert.active
                        ? <Zap size={14} className="text-yellow-400 animate-pulse" />
                        : <Bell size={14} className="text-gray-500" />
                      }
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 mb-1 flex-wrap">
                        <span className="text-sm font-semibold text-white">{alert.symbol}</span>
                        <span className={`text-xs px-2 py-0.5 rounded font-medium ${typeColor[alert.type as AlertType] ?? "bg-white/10 text-gray-300"}`}>
                          {alert.type}
                        </span>
                        <span className="text-xs text-gray-500 font-mono">
                          @ {alert.price.toFixed(dec)}
                        </span>
                        {isTriggered && alert.active && (
                          <span className="text-xs bg-yellow-500/20 text-yellow-400 px-2 py-0.5 rounded font-medium">
                            ⚡ Near Level
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-gray-400 mb-1">{alert.description}</p>
                      {current !== undefined && (
                        <div className="flex items-center gap-3">
                          <span className="text-xs text-gray-600">Current:</span>
                          <span className="text-xs font-mono text-gray-300">{current.toFixed(dec)}</span>
                          {pips !== null && (
                            <span className={`text-xs font-mono ${proximityClass(pips)}`}>
                              {pips}p away
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                    <div className="flex items-center gap-3 flex-shrink-0 mt-0.5">
                      <span className="text-xs text-gray-500">Active</span>
                      <button onClick={() => handleToggle(alert.id, alert.active)}
                        className={`relative w-9 h-5 rounded-full transition-colors ${alert.active ? "bg-emerald-500" : "bg-white/10"}`}>
                        <span className={`absolute top-0.5 w-4 h-4 rounded-full bg-white shadow transition-transform ${
                          alert.active ? "translate-x-4" : "translate-x-0.5"
                        }`} />
                      </button>
                      <button onClick={() => handleDelete(alert.id)}
                        className="text-gray-600 hover:text-red-400 transition-colors p-1">
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>
                );
              })}
              {alerts.length === 0 && (
                <EmptyState
                  icon={Bell}
                  title="No alerts yet"
                  hint="Create an alert to get notified when price reaches a level."
                />
              )}
            </div>
          )}
      </div>

      {/* New Alert modal */}
      {showForm && (
        <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50 p-4">
          <div className="bg-[#111827] border border-white/10 rounded-xl p-6 w-full max-w-md">
            <div className="flex items-center justify-between mb-4">
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-semibold text-white">New Alert</h2>
                <span className="text-xs px-2 py-0.5 rounded border border-blue-500/40 text-blue-400">M15</span>
              </div>
              <button onClick={() => setShowForm(false)} className="text-gray-500 hover:text-white"><X size={16} /></button>
            </div>
            <form onSubmit={handleSubmit} className="space-y-3">
              <div>
                <label className="text-xs text-gray-500 mb-1 block">Symbol</label>
                <select value={form.symbol} onChange={(e) => setForm((f) => ({ ...f, symbol: e.target.value }))}
                  className="w-full bg-white/5 border border-white/10 rounded px-3 py-2 text-sm text-white">
                  {["EURUSD", "GBPUSD", "USDJPY", "USDCAD", "USDCHF", "AUDUSD", "NZDUSD"].map((s) => (
                    <option key={s}>{s}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-xs text-gray-500 mb-1 block">Alert Type</label>
                <select value={form.type} onChange={(e) => setForm((f) => ({ ...f, type: e.target.value as AlertType }))}
                  className="w-full bg-white/5 border border-white/10 rounded px-3 py-2 text-sm text-white">
                  <option value="zone entry">Zone Entry</option>
                  <option value="price reach">Price Reach</option>
                  <option value="bias change">Bias Change</option>
                  <option value="signal trigger">Signal Trigger</option>
                </select>
              </div>
              <div>
                <label className="text-xs text-gray-500 mb-1 block">Price Level</label>
                <input type="number" step="0.00001" value={form.price}
                  onChange={(e) => setForm((f) => ({ ...f, price: e.target.value }))}
                  placeholder="e.g. 1.15400"
                  className="w-full bg-white/5 border border-white/10 rounded px-3 py-2 text-sm text-white font-mono" />
              </div>
              <div>
                <label className="text-xs text-gray-500 mb-1 block">Description</label>
                <textarea value={form.description} onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
                  className="w-full bg-white/5 border border-white/10 rounded px-3 py-2 text-sm text-white h-20 resize-none" />
              </div>
              <div className="flex gap-2 pt-1">
                <button type="submit"
                  className="flex-1 bg-white/10 hover:bg-white/15 text-white text-sm py-2 rounded transition-colors">
                  Create Alert
                </button>
                <button type="button" onClick={() => setShowForm(false)}
                  className="px-4 text-gray-400 hover:text-white text-sm transition-colors">
                  Cancel
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
