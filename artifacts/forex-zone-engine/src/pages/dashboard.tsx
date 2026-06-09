import { Link } from "wouter";
import { Target, Zap, BookOpen, TrendingUp } from "lucide-react";
import { useGetPairs, useGetZones, useGetSignals, useGetSessions, useGetScannerStatus, useGetJournal, useGetZoneBacktestStats, getGetPairsQueryKey, getGetScannerStatusQueryKey } from "@workspace/api-client-react";
import { DataSourceBadge } from "../components/data-source-badge";
import { LastScanned } from "../components/last-scanned";
import { ErrorState } from "../components/empty-state";
import { RunScanButton } from "../components/run-scan-button";
import { RefreshingIndicator } from "../components/refreshing-indicator";

function StatCard({ label, value, sub, icon: Icon, valueClass = "" }: {
  label: string; value: string | number; sub?: string;
  icon: React.ElementType; valueClass?: string;
}) {
  return (
    <div className="bg-[#111827] border border-white/5 rounded-lg p-5 flex items-start justify-between">
      <div>
        <p className="text-xs text-gray-500 mb-1">{label}</p>
        <p className={`text-3xl font-bold ${valueClass || "text-white"}`}>{value}</p>
        {sub && <p className="text-xs text-gray-500 mt-1">{sub}</p>}
      </div>
      <div className="p-2 rounded-lg bg-white/5">
        <Icon size={20} className="text-gray-400" />
      </div>
    </div>
  );
}

const sessionDotColor: Record<string, string> = {
  London: "bg-blue-400",
  "New York": "bg-orange-400",
  Tokyo: "bg-red-400",
  Sydney: "bg-emerald-400",
};

export default function Dashboard() {
  const pairsQuery = useGetPairs({ query: { queryKey: getGetPairsQueryKey(), refetchInterval: 5000 } });
  const zonesQuery = useGetZones();
  const signalsQuery = useGetSignals();
  const sessionsQuery = useGetSessions();
  const scannerStatusQuery = useGetScannerStatus({
    query: { queryKey: getGetScannerStatusQueryKey(), refetchInterval: 10000 },
  });
  const journalQuery = useGetJournal();
  const zoneStatsQuery = useGetZoneBacktestStats();

  const { data: pairs = [] } = pairsQuery;
  const { data: zones = [] } = zonesQuery;
  const { data: signals = [] } = signalsQuery;
  const { data: sessionsData } = sessionsQuery;
  const { data: scannerStatus } = scannerStatusQuery;
  const { data: journal } = journalQuery;
  const { data: zoneStats } = zoneStatsQuery;

  const isError =
    pairsQuery.isError ||
    zonesQuery.isError ||
    signalsQuery.isError ||
    sessionsQuery.isError ||
    scannerStatusQuery.isError ||
    journalQuery.isError;

  const retryAll = () => {
    if (pairsQuery.isError) pairsQuery.refetch();
    if (zonesQuery.isError) zonesQuery.refetch();
    if (signalsQuery.isError) signalsQuery.refetch();
    if (sessionsQuery.isError) sessionsQuery.refetch();
    if (scannerStatusQuery.isError) scannerStatusQuery.refetch();
    if (journalQuery.isError) journalQuery.refetch();
  };

  const winRate = journal?.stats?.winRate ?? 0;
  const tradeCount = journal?.stats?.trades ?? 0;

  const overallSource = scannerStatus?.lastScan?.dataSource;
  const demoPairs = (scannerStatus?.lastScan?.results ?? [])
    .filter(r => r.dataSource !== "real")
    .map(r => r.symbol);

  const btOverall = zoneStats?.overall;
  const btByType = zoneStats?.byType ?? [];
  const btByZoneType = (zoneStats?.byZoneType ?? []).filter(s => s.decided > 0);
  const hasBacktestStats = (btOverall?.decided ?? 0) > 0;

  const activeZones = zones.length;
  const highProbZones = zones.filter(z => z.probability >= 80).length;
  const activeSignals = signals.filter(s => s.status === "Active").length;
  const topPairs = pairs.slice(0, 5);
  const recentSignals = signals.slice(0, 6);

  const sessions = sessionsData?.sessions ?? [
    { name: "London", utcRange: "8:00 - 10:00 UTC", isActive: false, pairs: ["EURUSD", "GBPUSD", "EURGBP"] },
    { name: "New York", utcRange: "13:00 - 15:00 UTC", isActive: false, pairs: ["EURUSD", "GBPUSD", "USDCAD"] },
    { name: "Tokyo", utcRange: "0:00 - 2:00 UTC", isActive: false, pairs: ["USDJPY", "AUDUSD", "NZDUSD"] },
    { name: "Sydney", utcRange: "21:00 - 23:00 UTC", isActive: false, pairs: ["AUDUSD", "NZDUSD", "AUDJPY"] },
  ];

  return (
    <div>
      <div className="flex items-center justify-between mb-6">
        <div className="flex items-center gap-3">
          <h1 className="text-xl font-semibold text-white">Dashboard</h1>
          <RefreshingIndicator />
        </div>
        <div className="flex items-center gap-3">
          <LastScanned scannedAt={scannerStatus?.lastScan?.scannedAt} />
          {overallSource && (
            <div className="flex items-center gap-2">
              <DataSourceBadge source={overallSource} />
              {demoPairs.length > 0 && (
                <span className="text-xs text-gray-500">
                  Demo: <span className="text-amber-400/80 font-mono">{demoPairs.join(", ")}</span>
                </span>
              )}
            </div>
          )}
          <RunScanButton />
        </div>
      </div>

      {isError ? (
        <div className="bg-[#111827] border border-white/5 rounded-lg overflow-hidden">
          <ErrorState
            title="Couldn’t load dashboard"
            hint="The server isn’t responding. Check the connection and try again."
            onRetry={retryAll}
          />
        </div>
      ) : (
      <>
      <div className="grid grid-cols-4 gap-4 mb-6">
        <StatCard label="Active Pairs" value={pairs.length} icon={TrendingUp} />
        <StatCard
          label="Active Zones"
          value={activeZones === 0 ? "—" : activeZones}
          sub={activeZones === 0 ? "No zones yet — run a scan" : `${highProbZones} high probability`}
          icon={Target}
          valueClass={activeZones === 0 ? "text-gray-500" : ""}
        />
        <StatCard
          label="Active Signals"
          value={activeSignals === 0 ? "—" : activeSignals}
          sub={activeSignals === 0 ? "No active signals — run a scan" : undefined}
          icon={Zap}
          valueClass={activeSignals === 0 ? "text-gray-500" : ""}
        />
        <StatCard
          label="Win Rate"
          value={tradeCount === 0 ? "—" : `${winRate}%`}
          sub={tradeCount === 0 ? "No trades yet — log a trade" : `${tradeCount} ${tradeCount === 1 ? "trade" : "trades"}`}
          icon={BookOpen}
          valueClass={tradeCount === 0 ? "text-gray-500" : "text-emerald-400"}
        />
      </div>

      {hasBacktestStats && btOverall && (
        <Link href="/zones">
          <div className="bg-[#111827] border border-white/5 rounded-lg p-5 mb-6 cursor-pointer hover:border-white/10 transition-colors">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-sm font-medium text-white">Zone Performance</h2>
              <span className="text-xs text-gray-500">{btOverall.decided} closed trades · backtested</span>
            </div>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
              <div>
                <p className="text-xs text-gray-500 mb-1">Overall win rate</p>
                <p className={`text-2xl font-bold ${
                  btOverall.winRate >= 50 ? "text-emerald-400" : "text-orange-400"
                }`}>{btOverall.winRate}%</p>
              </div>
              <div>
                <p className="text-xs text-gray-500 mb-1">Net pips</p>
                <p className={`text-2xl font-bold font-mono ${
                  btOverall.netPips > 0 ? "text-emerald-400" : btOverall.netPips < 0 ? "text-red-400" : "text-gray-500"
                }`}>{btOverall.netPips > 0 ? `+${btOverall.netPips}` : btOverall.netPips}</p>
              </div>
              {btByType.map(s => (
                <div key={s.type}>
                  <div className="flex items-center gap-2 mb-1">
                    <span className={`text-xs px-1.5 py-0.5 rounded font-medium ${
                      s.type === "Demand" ? "bg-emerald-500/15 text-emerald-400" : "bg-red-500/15 text-red-400"
                    }`}>{s.type}</span>
                    <span className="text-xs text-gray-500">{s.decided} closed</span>
                  </div>
                  <p className={`text-2xl font-bold ${
                    s.decided === 0 ? "text-gray-500" : s.winRate >= 50 ? "text-emerald-400" : "text-orange-400"
                  }`}>{s.decided === 0 ? "—" : `${s.winRate}%`}</p>
                </div>
              ))}
            </div>
            {btByZoneType.length > 0 && (
              <div className="mt-4 pt-4 border-t border-white/5">
                <p className="text-xs text-gray-500 mb-2">By ICT structure</p>
                <div className="flex flex-wrap gap-2">
                  {btByZoneType.map(s => (
                    <div key={s.zoneType} className="flex items-center gap-2 bg-white/5 rounded-md px-2.5 py-1.5">
                      <span className="text-xs font-medium text-gray-200">{s.label}</span>
                      <span className={`text-sm font-bold ${
                        s.winRate >= 50 ? "text-emerald-400" : "text-orange-400"
                      }`}>{s.winRate}%</span>
                      <span className="text-xs text-gray-500">{s.decided} closed</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </Link>
      )}

      <div className="grid grid-cols-3 gap-4 mb-4">
        <div className="col-span-2 bg-[#111827] border border-white/5 rounded-lg p-5">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-sm font-medium text-white">Top Pairs</h2>
            <Link href="/pairs">
              <span className="text-xs text-gray-500 hover:text-white cursor-pointer">View all</span>
            </Link>
          </div>
          <div>
            {topPairs.length === 0 && (
              <p className="text-sm text-gray-500 py-6 text-center">No pairs to show yet</p>
            )}
            {topPairs.map((pair, i) => (
              <div key={pair.id} className={`flex items-center py-2.5 ${i < topPairs.length - 1 ? "border-b border-white/5" : ""}`}>
                <div className="flex-1">
                  <p className="text-sm font-medium text-white">{pair.symbol}</p>
                  <p className="text-xs text-gray-500">{pair.name}</p>
                </div>
                <div className="text-right mr-6">
                  <p className="text-sm font-mono font-semibold text-white">
                    {pair.price.toFixed(pair.symbol.includes("JPY") ? 3 : 5)}
                  </p>
                  <p className={`text-xs font-mono ${pair.change >= 0 ? "text-emerald-400" : "text-red-400"}`}>
                    {pair.change >= 0 ? "↗+" : "↘"}{Math.abs(pair.change).toFixed(2)}%
                  </p>
                </div>
                <div className={`text-xs mr-6 w-20 ${
                  pair.trend === "Bullish" ? "text-emerald-400" : pair.trend === "Bearish" ? "text-red-400" : "text-gray-400"
                }`}>
                  {pair.trend === "Bullish" ? "↗" : pair.trend === "Bearish" ? "↘" : "→"} {pair.trend}
                </div>
                <div className="text-xs text-gray-500 w-24 text-right">
                  <span className="text-white font-mono">{pair.zoneCount}</span> zones
                  <br /><span className="text-white font-mono">{pair.signalCount}</span> signals
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="bg-[#111827] border border-white/5 rounded-lg p-5">
          <div className="flex items-center gap-2 mb-4">
            <span className="text-gray-400 text-sm">⏰</span>
            <h2 className="text-sm font-medium text-white">Sessions</h2>
          </div>
          <div className="space-y-2">
            {sessions.map(session => (
              <div key={session.name} className={`rounded-lg p-3 ${session.isActive ? "bg-[#1a2235] border border-white/10" : ""}`}>
                <div className="flex items-center justify-between mb-1">
                  <div className="flex items-center gap-2">
                    <span className={`w-2 h-2 rounded-full ${sessionDotColor[session.name] ?? "bg-gray-400"}`} />
                    <span className="text-sm font-medium text-white">{session.name}</span>
                  </div>
                  {session.isActive && (
                    <span className="text-xs bg-white/10 text-white px-2 py-0.5 rounded">Active</span>
                  )}
                </div>
                <p className="text-xs text-gray-500 mb-2">{session.utcRange}</p>
                <div className="flex gap-1 flex-wrap">
                  {(session.pairs ?? []).map(p => (
                    <span key={p} className="text-xs bg-white/5 text-gray-400 px-1.5 py-0.5 rounded">{p}</span>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="bg-[#111827] border border-white/5 rounded-lg p-5">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-sm font-medium text-white">Recent Signals</h2>
          <Link href="/signals">
            <span className="text-xs text-gray-500 hover:text-white cursor-pointer">View all</span>
          </Link>
        </div>
        <div>
          {recentSignals.length === 0 && (
            <p className="text-sm text-gray-500 py-6 text-center">No signals yet — run a scan</p>
          )}
          {recentSignals.map((signal, i) => (
            <div key={signal.id} className={`flex items-center py-2.5 ${i < recentSignals.length - 1 ? "border-b border-white/5" : ""}`}>
              <span className={`text-xs font-bold px-2 py-0.5 rounded mr-3 ${
                signal.direction === "BUY" ? "bg-emerald-500/20 text-emerald-400" : "bg-red-500/20 text-red-400"
              }`}>{signal.direction}</span>
              <div className="flex-1">
                <span className="text-sm font-medium text-white">{signal.symbol}</span>
                <span className="text-xs text-gray-500 ml-2">
                  Entry: {signal.entry.toFixed(signal.symbol.includes("JPY") ? 3 : 5)}
                </span>
              </div>
              <div className="text-xs text-gray-500 mr-6">
                RR: <span className="text-white font-mono">{signal.rr.toFixed(1)}</span>
              </div>
              <span className={`text-xs font-semibold ${
                signal.confidence >= 90 ? "text-emerald-400" : "text-yellow-400"
              }`}>● {signal.confidence}%</span>
            </div>
          ))}
        </div>
      </div>
      </>
      )}
    </div>
  );
}
