import { useGetJournal } from "@workspace/api-client-react";

// ── helpers ───────────────────────────────────────────────────────────────────

function profitFactor(wins: number[], losses: number[]): string {
  const grossWin  = wins.reduce((s, p) => s + p, 0);
  const grossLoss = Math.abs(losses.reduce((s, p) => s + p, 0));
  if (grossLoss === 0) return wins.length > 0 ? "∞" : "—";
  return (grossWin / grossLoss).toFixed(2);
}

function maxConsecutive(outcomes: ("WIN" | "LOSS")[], target: "WIN" | "LOSS"): number {
  let max = 0, cur = 0;
  for (const o of outcomes) {
    if (o === target) { cur++; max = Math.max(max, cur); }
    else cur = 0;
  }
  return max;
}

// ── component ─────────────────────────────────────────────────────────────────

export default function PaperBot() {
  const { data, isLoading, isError } = useGetJournal();

  const all     = data?.entries ?? [];
  const entries = all.filter(e => e.tags.includes("paper-bot"));

  // ── core stats ──────────────────────────────────────────────────────────────
  const wins   = entries.filter(e => e.outcome === "WIN");
  const losses = entries.filter(e => e.outcome === "LOSS");
  const total  = entries.length;
  const winRate   = total > 0 ? Math.round((wins.length / total) * 100) : 0;
  const totalPips = entries.reduce((s, e) => s + e.pips, 0);
  const avgRR     = total > 0
    ? Math.round((entries.reduce((s, e) => s + Math.abs(e.rrActual), 0) / total) * 100) / 100
    : 0;
  const avgWinPips  = wins.length > 0
    ? Math.round(wins.reduce((s, e) => s + e.pips, 0) / wins.length) : 0;
  const avgLossPips = losses.length > 0
    ? Math.round(losses.reduce((s, e) => s + e.pips, 0) / losses.length) : 0;
  const pf = profitFactor(wins.map(e => e.pips), losses.map(e => e.pips));
  const maxWinStreak  = maxConsecutive(entries.map(e => e.outcome), "WIN");
  const maxLossStreak = maxConsecutive(entries.map(e => e.outcome), "LOSS");

  // ── equity curve ────────────────────────────────────────────────────────────
  const equity: number[] = [];
  let running = 0;
  for (const e of [...entries].reverse()) {
    running += e.pips;
    equity.push(running);
  }
  const peakPips = equity.length > 0 ? Math.max(...equity) : 0;
  const minAfterPeak = equity.reduce<{ peak: number; maxDD: number }>(
    (acc, val) => {
      const newPeak = Math.max(acc.peak, val);
      const dd = newPeak - val;
      return { peak: newPeak, maxDD: Math.max(acc.maxDD, dd) };
    },
    { peak: 0, maxDD: 0 },
  );
  const maxDrawdownPips = minAfterPeak.maxDD;

  // ── by pair ─────────────────────────────────────────────────────────────────
  const pairMap: Record<string, { wins: number; losses: number; pips: number }> = {};
  for (const e of entries) {
    if (!pairMap[e.symbol]) pairMap[e.symbol] = { wins: 0, losses: 0, pips: 0 };
    pairMap[e.symbol]!.pips += e.pips;
    if (e.outcome === "WIN") pairMap[e.symbol]!.wins++;
    else pairMap[e.symbol]!.losses++;
  }
  const byPair = Object.entries(pairMap)
    .map(([symbol, d]) => ({
      symbol,
      trades: d.wins + d.losses,
      wins: d.wins,
      losses: d.losses,
      winRate: d.wins + d.losses > 0
        ? Math.round((d.wins / (d.wins + d.losses)) * 100) : 0,
      pips: d.pips,
    }))
    .sort((a, b) => b.pips - a.pips);

  // ── by session ──────────────────────────────────────────────────────────────
  const sessMap: Record<string, { wins: number; losses: number; pips: number }> = {};
  for (const e of entries) {
    if (!sessMap[e.session]) sessMap[e.session] = { wins: 0, losses: 0, pips: 0 };
    sessMap[e.session]!.pips += e.pips;
    if (e.outcome === "WIN") sessMap[e.session]!.wins++;
    else sessMap[e.session]!.losses++;
  }
  const bySession = ["London", "New York", "Tokyo", "Sydney"].map(s => ({
    session: s,
    wins:    sessMap[s]?.wins    ?? 0,
    losses:  sessMap[s]?.losses  ?? 0,
    pips:    sessMap[s]?.pips    ?? 0,
    winRate: (sessMap[s]?.wins ?? 0) + (sessMap[s]?.losses ?? 0) > 0
      ? Math.round(((sessMap[s]?.wins ?? 0) / ((sessMap[s]?.wins ?? 0) + (sessMap[s]?.losses ?? 0))) * 100) : 0,
  }));

  // ── equity sparkline (SVG) ───────────────────────────────────────────────────
  function Sparkline() {
    if (equity.length < 2) return null;
    const W = 560, H = 80, pad = 4;
    const minV = Math.min(...equity, 0);
    const maxV = Math.max(...equity, 0);
    const range = maxV - minV || 1;
    const px = (i: number) => pad + (i / (equity.length - 1)) * (W - pad * 2);
    const py = (v: number) => pad + (1 - (v - minV) / range) * (H - pad * 2);
    const zeroY = py(0);
    const pts = equity.map((v, i) => `${px(i)},${py(v)}`).join(" ");
    const last = equity[equity.length - 1]!;
    const positive = last >= 0;
    return (
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-20">
        <line x1={pad} y1={zeroY} x2={W - pad} y2={zeroY}
          stroke="rgba(255,255,255,0.08)" strokeWidth="1" strokeDasharray="4 3" />
        <polyline points={pts} fill="none"
          stroke={positive ? "#34d399" : "#f87171"} strokeWidth="1.5" strokeLinejoin="round" />
        {equity.map((v, i) => (
          <circle key={i} cx={px(i)} cy={py(v)} r="2.5"
            fill={v >= 0 ? "#34d399" : "#f87171"} opacity="0.7" />
        ))}
      </svg>
    );
  }

  const dec = (sym: string) => sym.includes("JPY") ? 3 : 5;

  if (isLoading) return (
    <div className="flex items-center justify-center h-40 text-gray-500 text-sm">Loading…</div>
  );
  if (isError) return (
    <div className="flex items-center justify-center h-40 text-red-400 text-sm">Failed to load journal data.</div>
  );

  return (
    <div>
      <div className="flex items-center gap-3 mb-6">
        <h1 className="text-xl font-semibold text-white">Paper Bot</h1>
        <span className="text-xs px-2 py-0.5 rounded border border-purple-500/40 text-purple-400 font-medium">Auto</span>
        {total === 0 && (
          <span className="text-xs text-gray-500">No closed trades yet — waiting for signals to trigger.</span>
        )}
      </div>

      {/* ── overview cards ─────────────────────────────────────────────── */}
      <div className="grid grid-cols-4 gap-3 mb-5">
        {[
          { label: "Win Rate",      value: total > 0 ? `${winRate}%` : "—",      cls: winRate >= 50 ? "text-emerald-400" : "text-orange-400" },
          { label: "Total Trades",  value: total,                                  cls: "text-white" },
          { label: "Total P&L",     value: `${totalPips >= 0 ? "+" : ""}${totalPips} pips`, cls: totalPips >= 0 ? "text-emerald-400" : "text-red-400" },
          { label: "Profit Factor", value: pf,                                     cls: "text-white" },
        ].map(item => (
          <div key={item.label} className="bg-[#111827] border border-white/5 rounded-lg p-4 text-center">
            <p className={`text-2xl font-bold ${item.cls}`}>{item.value}</p>
            <p className="text-xs text-gray-500 mt-1">{item.label}</p>
          </div>
        ))}
      </div>

      <div className="grid grid-cols-4 gap-3 mb-5">
        {[
          { label: "Avg RR",          value: total > 0 ? avgRR : "—",              cls: "text-white" },
          { label: "Avg Win",         value: wins.length > 0 ? `+${avgWinPips}p` : "—", cls: "text-emerald-400" },
          { label: "Avg Loss",        value: losses.length > 0 ? `${avgLossPips}p` : "—", cls: "text-red-400" },
          { label: "Max Drawdown",    value: maxDrawdownPips > 0 ? `-${maxDrawdownPips}p` : "—", cls: "text-orange-400" },
        ].map(item => (
          <div key={item.label} className="bg-[#111827] border border-white/5 rounded-lg p-4 text-center">
            <p className={`text-2xl font-bold ${item.cls}`}>{item.value}</p>
            <p className="text-xs text-gray-500 mt-1">{item.label}</p>
          </div>
        ))}
      </div>

      <div className="grid grid-cols-4 gap-3 mb-5">
        {[
          { label: "Wins",              value: wins.length,    cls: "text-emerald-400" },
          { label: "Losses",            value: losses.length,  cls: "text-red-400" },
          { label: "Max Win Streak",    value: maxWinStreak > 0 ? maxWinStreak : "—",  cls: "text-emerald-300" },
          { label: "Max Loss Streak",   value: maxLossStreak > 0 ? maxLossStreak : "—", cls: "text-red-300" },
        ].map(item => (
          <div key={item.label} className="bg-[#111827] border border-white/5 rounded-lg p-4 text-center">
            <p className={`text-2xl font-bold ${item.cls}`}>{item.value}</p>
            <p className="text-xs text-gray-500 mt-1">{item.label}</p>
          </div>
        ))}
      </div>

      {/* ── equity curve ───────────────────────────────────────────────── */}
      {equity.length >= 2 && (
        <div className="bg-[#111827] border border-white/5 rounded-lg p-5 mb-5">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-sm font-medium text-white">Equity Curve</h2>
            <span className={`text-xs font-mono font-semibold ${totalPips >= 0 ? "text-emerald-400" : "text-red-400"}`}>
              {totalPips >= 0 ? "+" : ""}{totalPips} pips total
            </span>
          </div>
          <Sparkline />
          <div className="flex justify-between mt-2 text-xs text-gray-600">
            <span>Trade 1</span>
            <span>Trade {equity.length}</span>
          </div>
        </div>
      )}

      {/* ── by pair ────────────────────────────────────────────────────── */}
      {byPair.length > 0 && (
        <div className="bg-[#111827] border border-white/5 rounded-lg p-5 mb-5">
          <h2 className="text-sm font-medium text-white mb-3">Performance by Pair</h2>
          <div className="grid grid-cols-4 gap-3">
            {byPair.map(p => (
              <div key={p.symbol} className="bg-white/3 rounded-lg p-3 text-center">
                <p className="text-xs text-gray-400 font-medium mb-1">{p.symbol}</p>
                <p className={`text-lg font-bold ${p.winRate >= 50 ? "text-emerald-400" : "text-orange-400"}`}>
                  {p.winRate}%
                </p>
                <p className="text-xs text-gray-500">{p.wins}W / {p.losses}L</p>
                <p className={`text-xs font-mono font-semibold mt-1 ${p.pips >= 0 ? "text-emerald-300" : "text-red-300"}`}>
                  {p.pips >= 0 ? "+" : ""}{p.pips}p
                </p>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ── by session ─────────────────────────────────────────────────── */}
      {entries.length > 0 && (
        <div className="bg-[#111827] border border-white/5 rounded-lg p-5 mb-5">
          <h2 className="text-sm font-medium text-white mb-3">Performance by Session</h2>
          <div className="grid grid-cols-4 gap-3">
            {bySession.map(s => (
              <div key={s.session} className="bg-white/3 rounded-lg p-3 text-center">
                <p className="text-xs text-gray-400 font-medium mb-1">{s.session}</p>
                <p className={`text-lg font-bold ${
                  s.wins + s.losses === 0 ? "text-gray-600"
                  : s.winRate >= 50 ? "text-emerald-400" : "text-orange-400"
                }`}>
                  {s.wins + s.losses === 0 ? "—" : `${s.winRate}%`}
                </p>
                <p className="text-xs text-gray-500">
                  {s.wins + s.losses === 0 ? "no trades" : `${s.wins}W / ${s.losses}L`}
                </p>
                {(s.wins + s.losses) > 0 && (
                  <p className={`text-xs font-mono font-semibold mt-1 ${s.pips >= 0 ? "text-emerald-300" : "text-red-300"}`}>
                    {s.pips >= 0 ? "+" : ""}{s.pips}p
                  </p>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ── trade log ──────────────────────────────────────────────────── */}
      <div className="bg-[#111827] border border-white/5 rounded-lg overflow-hidden">
        <div className="px-5 py-3 border-b border-white/5">
          <h2 className="text-sm font-medium text-white">Trade Log</h2>
        </div>
        {entries.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-16 text-center">
            <span className="text-4xl mb-3">🤖</span>
            <p className="text-sm text-gray-400 font-medium">No trades closed yet</p>
            <p className="text-xs text-gray-600 mt-1">
              The bot opens a trade when a signal reaches Triggered, and closes it when it hits TP1 or SL.
            </p>
          </div>
        ) : (
          [...entries].reverse().map((entry, i) => {
            const d = dec(entry.symbol);
            return (
              <div key={entry.id}
                className={`px-5 py-4 flex items-center justify-between ${i < entries.length - 1 ? "border-b border-white/5" : ""}`}>
                <div className="flex items-center gap-3">
                  <span className={`text-xs font-bold px-2 py-1 rounded flex-shrink-0 ${
                    entry.outcome === "WIN" ? "bg-emerald-500/20 text-emerald-400" : "bg-red-500/20 text-red-400"
                  }`}>{entry.outcome}</span>
                  <div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-sm font-semibold text-white">{entry.symbol}</span>
                      <span className={`text-xs px-1.5 py-0.5 rounded font-medium ${
                        entry.targetReached === "TP1"
                          ? "bg-teal-500/15 text-teal-300 border border-teal-500/30"
                          : "bg-red-500/15 text-red-300 border border-red-500/30"
                      }`}>{entry.targetReached}</span>
                      <span className="text-xs text-gray-500">{entry.direction} · {entry.session}</span>
                    </div>
                    <p className="text-xs text-gray-600 mt-0.5">{entry.notes}</p>
                  </div>
                </div>
                <div className="flex items-center gap-8 flex-shrink-0 text-xs">
                  <div className="text-right">
                    <p className="text-gray-500 mb-0.5">Entry → Exit</p>
                    <p className="font-mono text-gray-300">
                      {entry.entry.toFixed(d)} → {entry.exit.toFixed(d)}
                    </p>
                  </div>
                  <div className="text-right">
                    <p className="text-gray-500 mb-0.5">RR</p>
                    <p className="font-mono text-white">{entry.rrActual.toFixed(2)}</p>
                  </div>
                  <div className="text-right min-w-[52px]">
                    <p className={`text-base font-bold font-mono ${entry.pips >= 0 ? "text-emerald-400" : "text-red-400"}`}>
                      {entry.pips >= 0 ? "+" : ""}{entry.pips}
                    </p>
                    <p className="text-gray-600">pips</p>
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
