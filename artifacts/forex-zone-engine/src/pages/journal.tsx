import { useState } from "react";
import { Trash2, Plus, X, BookOpen, AlertTriangle } from "lucide-react";
import { useGetJournal, useDeleteJournalEntry, useCreateJournalEntry } from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { EmptyState, ErrorState } from "../components/empty-state";
import { toast } from "@/hooks/use-toast";

const PAIRS = ["EURUSD", "GBPUSD", "USDJPY", "USDCAD", "USDCHF", "AUDUSD", "NZDUSD"];
const SUGGESTED_TAGS = ["M15", "supply-zone", "demand-zone", "bos", "choch", "fvg", "order-block", "kill-zone", "breaker-block", "liquidity-sweep", "poc", "london", "new-york", "tokyo", "sydney", "htf-confluence", "stop-loss", "news"];

// Numeric fields the server requires (all `zod.number()` in the OpenAPI
// contract). The form sends `parseFloat(value)`, which becomes NaN for empty
// or non-numeric input and fails server validation — so we mirror that check
// inline to catch it before the request goes out.
const NUMERIC_FIELDS = [
  { key: "entry", label: "Entry" },
  { key: "exit", label: "Exit" },
  { key: "rrActual", label: "RR Actual" },
  { key: "rrPlanned", label: "RR Planned" },
  { key: "pips", label: "Pips" },
] as const;

type NumericField = (typeof NUMERIC_FIELDS)[number]["key"];

function validateForm(form: Record<NumericField, string>): Partial<Record<NumericField, string>> {
  const errors: Partial<Record<NumericField, string>> = {};
  for (const { key } of NUMERIC_FIELDS) {
    const raw = form[key].trim();
    if (raw === "") {
      errors[key] = "Required";
    } else if (!Number.isFinite(parseFloat(raw))) {
      errors[key] = "Must be a number";
    }
  }
  return errors;
}

// Soft cross-field consistency checks (Task #84). Unlike the hard numeric
// errors above, these are advisory: the fields are individually valid numbers
// but logically disagree with each other (e.g. a WIN with negative pips), which
// quietly skews win-rate/TP2 stats. The trader can still save through them.
function validateConsistency(form: {
  direction: "Buy" | "Sell";
  outcome: "WIN" | "LOSS";
  entry: string;
  exit: string;
  pips: string;
  rrActual: string;
}): string[] {
  const num = (s: string): number | undefined => {
    const v = parseFloat(s.trim());
    return Number.isFinite(v) ? v : undefined;
  };
  const entry = num(form.entry);
  const exit = num(form.exit);
  const pips = num(form.pips);
  const rrActual = num(form.rrActual);
  const { direction, outcome } = form;
  const warnings: string[] = [];

  // Outcome vs Pips sign
  if (pips !== undefined && pips !== 0) {
    if (outcome === "WIN" && pips < 0) warnings.push("Marked WIN but Pips are negative — check the sign.");
    if (outcome === "LOSS" && pips > 0) warnings.push("Marked LOSS but Pips are positive — check the sign.");
  }

  // Outcome vs RR Actual sign
  if (rrActual !== undefined && rrActual !== 0) {
    if (outcome === "WIN" && rrActual < 0) warnings.push("Marked WIN but RR Actual is negative.");
    if (outcome === "LOSS" && rrActual > 0) warnings.push("Marked LOSS but RR Actual is positive.");
  }

  // Direction vs Entry/Exit vs Pips: a Buy profits when Exit is above Entry,
  // a Sell when Exit is below — so the Pips sign should follow suit.
  if (entry !== undefined && exit !== undefined && exit !== entry && pips !== undefined && pips !== 0) {
    const exitAbove = exit > entry;
    const expectPositivePips = direction === "Buy" ? exitAbove : !exitAbove;
    if (pips > 0 !== expectPositivePips) {
      warnings.push(
        `A ${direction} with Exit ${exitAbove ? "above" : "below"} Entry should have ${expectPositivePips ? "positive" : "negative"} Pips.`,
      );
    }
  }

  return warnings;
}

type ValidationIssue = { path?: (string | number)[]; message?: string };

// Build a readable, trader-friendly message from the API's validation error.
// The journal POST endpoint returns 400 with `{ error, issues }`, where each
// issue is a Zod issue carrying the offending field path and a message.
function readSaveError(error: unknown): string {
  const e = error as { status?: number; data?: { error?: string; issues?: ValidationIssue[] } } | null;
  const issues = e?.data?.issues;
  if (issues && issues.length > 0) {
    const parts = issues.slice(0, 3).map(issue => {
      const field = issue.path?.filter(p => p !== "").join(" ") ?? "";
      const label = field ? field.charAt(0).toUpperCase() + field.slice(1) : "Field";
      return `${label}: ${issue.message ?? "is invalid"}`;
    });
    return parts.join(" · ");
  }
  return e?.data?.error ?? "Could not save this trade. Please check the entry and try again.";
}

type SourceFilter = "All" | "Manual" | "Bot";

export default function Journal() {
  const queryClient = useQueryClient();
  const { data, isLoading, isError, refetch } = useGetJournal();
  const { mutate: deleteEntry } = useDeleteJournalEntry();
  const { mutate: createEntry } = useCreateJournalEntry();
  const [showForm, setShowForm] = useState(false);
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>("All");
  const [form, setForm] = useState({
    symbol: "EURUSD", direction: "Sell" as "Buy" | "Sell",
    session: "London", outcome: "WIN" as "WIN" | "LOSS",
    targetReached: "TP1" as "TP1" | "TP2" | "SL",
    entry: "", exit: "", rrActual: "", rrPlanned: "", pips: "", notes: "", tags: "M15",
  });
  const [touched, setTouched] = useState<Partial<Record<NumericField, boolean>>>({});
  const [submitAttempted, setSubmitAttempted] = useState(false);

  const errors = validateForm(form);
  const hasErrors = Object.keys(errors).length > 0;
  const warnings = validateConsistency(form);
  const showError = (key: NumericField): string | undefined =>
    submitAttempted || touched[key] ? errors[key] : undefined;
  const markTouched = (key: NumericField) => setTouched(t => ({ ...t, [key]: true }));

  const stats = data?.stats;
  const sessionPerf = data?.sessionPerformance ?? [];
  const pairPerf = data?.pairPerformance ?? [];
  const pairSessionPerf = data?.pairSessionPerformance ?? [];
  const allEntries = data?.entries ?? [];

  const isBot = (tags: string[]) => tags.includes("paper-bot");
  const entries = allEntries.filter(e => {
    if (sourceFilter === "Bot")    return isBot(e.tags);
    if (sourceFilter === "Manual") return !isBot(e.tags);
    return true;
  });

  const handleDelete = (id: string) => {
    deleteEntry({ id }, { onSuccess: () => queryClient.invalidateQueries({ queryKey: ["/api/journal"] }) });
  };

  const resetForm = () => {
    setForm(f => ({ ...f, targetReached: "TP1", entry: "", exit: "", rrActual: "", rrPlanned: "", pips: "", notes: "", tags: "M15" }));
    setTouched({});
    setSubmitAttempted(false);
  };

  const closeForm = () => {
    setShowForm(false);
    setTouched({});
    setSubmitAttempted(false);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitAttempted(true);
    if (hasErrors) return;
    createEntry({
      data: {
        symbol: form.symbol, direction: form.direction, session: form.session,
        outcome: form.outcome, targetReached: form.targetReached,
        entry: parseFloat(form.entry), exit: parseFloat(form.exit),
        rrActual: parseFloat(form.rrActual), rrPlanned: parseFloat(form.rrPlanned),
        pips: parseFloat(form.pips), notes: form.notes,
        tags: form.tags.split(",").map(t => t.trim()).filter(Boolean),
      }
    }, {
      onSuccess: () => {
        queryClient.invalidateQueries({ queryKey: ["/api/journal"] });
        setShowForm(false);
        resetForm();
      },
      onError: (error) => {
        toast({
          title: "Couldn’t save trade",
          description: readSaveError(error),
          variant: "destructive",
        });
      },
    });
  };

  const addTag = (tag: string) => {
    const current = form.tags.split(",").map(t => t.trim()).filter(Boolean);
    if (!current.includes(tag)) {
      setForm(f => ({ ...f, tags: [...current, tag].join(", ") }));
    }
  };

  return (
    <div>
      <div className="flex items-center justify-between mb-6">
        <div className="flex items-center gap-3">
          <h1 className="text-xl font-semibold text-white">Journal</h1>
          <span className="text-xs px-2 py-0.5 rounded border border-blue-500/40 text-blue-400 font-medium">M15</span>
        </div>
        <div className="flex items-center gap-2">
          <div className="flex gap-1">
            {(["All", "Manual", "Bot"] as SourceFilter[]).map(f => (
              <button key={f} onClick={() => setSourceFilter(f)}
                className={`px-3 py-1.5 text-xs rounded transition-colors ${
                  sourceFilter === f ? "bg-white/15 text-white" : "text-gray-400 hover:text-white hover:bg-white/5"
                }`}>
                {f}
              </button>
            ))}
          </div>
          <div className="w-px h-4 bg-white/10" />
          <button onClick={() => setShowForm(true)}
            className="flex items-center gap-2 text-xs px-3 py-2 rounded border border-white/15 text-white hover:bg-white/5 transition-colors">
            <Plus size={13} /> New Entry
          </button>
        </div>
      </div>

      {isLoading ? (
        <div className="flex items-center justify-center h-40 text-gray-500 text-sm">Loading...</div>
      ) : isError ? (
        <div className="bg-[#111827] border border-white/5 rounded-lg overflow-hidden">
          <ErrorState
            title="Couldn’t load journal"
            hint="The server isn’t responding. Check the connection and try again."
            onRetry={() => refetch()}
          />
        </div>
      ) : (
        <>
          <div className="grid grid-cols-6 gap-3 mb-5">
            {[
              { label: "Win Rate", value: `${stats?.winRate ?? 0}%`, cls: "text-emerald-400" },
              { label: "Trades", value: stats?.trades ?? 0, cls: "text-white" },
              { label: "Wins", value: stats?.wins ?? 0, cls: "text-emerald-400" },
              { label: "Losses", value: stats?.losses ?? 0, cls: "text-red-400" },
              { label: "Total P&L", value: `${stats?.totalPips ?? 0} pips`, cls: "text-white" },
              { label: "Avg RR", value: stats?.avgRR ?? 0, cls: "text-white" },
            ].map(item => (
              <div key={item.label} className="bg-[#111827] border border-white/5 rounded-lg p-4 text-center">
                <p className={`text-xl font-bold ${item.cls}`}>{item.value}</p>
                <p className="text-xs text-gray-500 mt-1">{item.label}</p>
              </div>
            ))}
          </div>

          <div className="bg-[#111827] border border-white/5 rounded-lg p-5 mb-4">
            <h2 className="text-sm font-medium text-white mb-3">M15 Performance by Session</h2>
            {sessionPerf.length === 0 && (
              <p className="text-xs text-gray-500 py-2">No session data yet — log a trade to see performance by session.</p>
            )}
            <div className="grid grid-cols-4 gap-3">
              {sessionPerf.map(s => (
                <div key={s.session} className="bg-white/3 rounded-lg p-3 text-center">
                  <p className="text-xs text-gray-400 mb-1 font-medium">{s.session}</p>
                  <p className={`text-lg font-bold ${s.winRate >= 50 ? "text-emerald-400" : "text-red-400"}`}>
                    {s.winRate}%
                  </p>
                  <p className="text-xs text-gray-500">{s.wins}W / {s.losses}L</p>
                  <div className="mt-2 pt-2 border-t border-white/5">
                    <p className="text-xs text-gray-500 mb-0.5">Ran to TP2</p>
                    {s.wins > 0 ? (
                      <>
                        <p className="text-sm font-bold text-emerald-300">{s.tp2Rate}%</p>
                        <p className="text-xs text-gray-600">{s.tp2Hits} TP2 / {s.tp1Hits} TP1</p>
                      </>
                    ) : (
                      <p className="text-sm text-gray-600">—</p>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="bg-[#111827] border border-white/5 rounded-lg p-5 mb-4">
            <h2 className="text-sm font-medium text-white mb-1">Which Pairs Run to TP2</h2>
            <p className="text-xs text-gray-500 mb-3">Of each pair's winning trades, how often price ran all the way to TP2 — size your targets per instrument.</p>
            {pairPerf.length === 0 ? (
              <p className="text-xs text-gray-500 py-2">No winning trades yet — log a win to see which pairs run to TP2.</p>
            ) : (
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
                {pairPerf.map(p => (
                  <div key={p.symbol} className="bg-white/3 rounded-lg p-3 text-center">
                    <p className="text-xs text-gray-400 mb-1 font-medium">{p.symbol}</p>
                    <p className={`text-lg font-bold ${p.tp2Rate >= 50 ? "text-emerald-300" : "text-teal-300"}`}>
                      {p.tp2Rate}%
                    </p>
                    <p className="text-xs text-gray-500">ran to TP2</p>
                    <div className="mt-2 pt-2 border-t border-white/5">
                      <p className="text-xs text-gray-600">{p.tp2Hits} TP2 / {p.tp1Hits} TP1</p>
                      <p className="text-xs text-gray-600">{p.wins} win{p.wins === 1 ? "" : "s"}</p>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="bg-[#111827] border border-white/5 rounded-lg p-5 mb-4">
            <h2 className="text-sm font-medium text-white mb-1">Best &amp; Worst Session by Pair</h2>
            <p className="text-xs text-gray-500 mb-3">For each pair, the session it wins in most and least — know not just <em>which</em> pair to trade, but <em>when</em>.</p>
            {pairSessionPerf.length === 0 ? (
              <p className="text-xs text-gray-500 py-2">No session data yet — log trades across sessions to see when each pair performs best.</p>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                {pairSessionPerf.map(p => {
                  const single = p.best.session === p.worst.session;
                  return (
                    <div key={p.symbol} className="bg-white/3 rounded-lg p-3">
                      <p className="text-xs text-gray-400 mb-2 font-medium">{p.symbol}</p>
                      <div className="flex items-center justify-between text-xs mb-1">
                        <span className="text-emerald-400 font-medium">▲ Best</span>
                        <span className="text-gray-300">{p.best.session}</span>
                      </div>
                      <div className="flex items-center justify-between text-xs mb-2">
                        <span className="font-bold text-emerald-300">{p.best.winRate}%</span>
                        <span className="text-gray-600">{p.best.wins}W / {p.best.losses}L · {p.best.tp2Rate}% TP2</span>
                      </div>
                      {single ? (
                        <p className="text-xs text-gray-600 pt-2 border-t border-white/5">Only traded in one session so far.</p>
                      ) : (
                        <>
                          <div className="flex items-center justify-between text-xs mb-1 pt-2 border-t border-white/5">
                            <span className="text-red-400 font-medium">▼ Worst</span>
                            <span className="text-gray-300">{p.worst.session}</span>
                          </div>
                          <div className="flex items-center justify-between text-xs">
                            <span className="font-bold text-red-300">{p.worst.winRate}%</span>
                            <span className="text-gray-600">{p.worst.wins}W / {p.worst.losses}L · {p.worst.tp2Rate}% TP2</span>
                          </div>
                        </>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="bg-[#111827] border border-white/5 rounded-lg p-5 mb-4">
            <h2 className="text-sm font-medium text-white mb-3">Profit Target Hit Rate</h2>
            <p className="text-xs text-gray-500 mb-3">Of {stats?.wins ?? 0} winning trade{(stats?.wins ?? 0) === 1 ? "" : "s"}, how far price ran before you closed.</p>
            <div className="grid grid-cols-2 gap-3">
              <div className="bg-white/3 rounded-lg p-3 text-center">
                <p className="text-xs text-gray-400 mb-1 font-medium">Reached TP1</p>
                <p className="text-lg font-bold text-teal-300">{stats?.tp1Rate ?? 0}%</p>
                <p className="text-xs text-gray-500">{stats?.tp1Hits ?? 0} trade{(stats?.tp1Hits ?? 0) === 1 ? "" : "s"}</p>
              </div>
              <div className="bg-white/3 rounded-lg p-3 text-center">
                <p className="text-xs text-gray-400 mb-1 font-medium">Ran to TP2</p>
                <p className="text-lg font-bold text-emerald-300">{stats?.tp2Rate ?? 0}%</p>
                <p className="text-xs text-gray-500">{stats?.tp2Hits ?? 0} trade{(stats?.tp2Hits ?? 0) === 1 ? "" : "s"}</p>
              </div>
            </div>
          </div>

          <div className="bg-[#111827] border border-white/5 rounded-lg overflow-hidden">
            {entries.map((entry, i) => {
              const dec = entry.symbol.includes("JPY") ? 3 : 5;
              return (
                <div key={entry.id} className={`p-5 ${i < entries.length - 1 ? "border-b border-white/5" : ""}`}>
                  <div className="flex items-start justify-between">
                    <div className="flex items-start gap-3">
                      <span className={`text-xs font-bold px-2 py-1 rounded flex-shrink-0 ${
                        entry.outcome === "WIN" ? "bg-emerald-500/20 text-emerald-400" : "bg-red-500/20 text-red-400"
                      }`}>{entry.outcome}</span>
                      <div>
                        <div className="flex items-center gap-2 mb-0.5 flex-wrap">
                          <p className="text-sm font-semibold text-white">{entry.symbol}</p>
                          <span className={`text-xs font-bold px-1.5 py-0.5 rounded ${
                            entry.targetReached === "TP2"
                              ? "bg-emerald-500/15 text-emerald-300 border border-emerald-500/30"
                              : entry.targetReached === "TP1"
                                ? "bg-teal-500/15 text-teal-300 border border-teal-500/30"
                                : "bg-red-500/15 text-red-300 border border-red-500/30"
                          }`}>{entry.targetReached}</span>
                          {isBot(entry.tags) && (
                            <span className="text-xs px-1.5 py-0.5 rounded bg-purple-500/15 text-purple-300 border border-purple-500/30 font-medium">
                              🤖 Bot
                            </span>
                          )}
                          <span className="text-xs text-gray-500">{entry.direction} · {entry.session}</span>
                        </div>
                        <p className="text-xs text-gray-400 mt-1.5 max-w-lg">{entry.notes}</p>
                        <div className="flex gap-1 mt-2 flex-wrap">
                          {entry.tags.map(tag => (
                            <span key={tag} className={`text-xs px-2 py-0.5 rounded ${
                              tag === "M15"
                                ? "bg-blue-500/15 text-blue-400 border border-blue-500/30"
                                : "bg-white/5 text-gray-400"
                            }`}>{tag}</span>
                          ))}
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center gap-6 flex-shrink-0">
                      <div className="grid grid-cols-3 gap-4 text-xs">
                        <div>
                          <p className="text-gray-500 mb-1">Entry</p>
                          <p className="font-mono text-white">{entry.entry.toFixed(dec)}</p>
                        </div>
                        <div>
                          <p className="text-gray-500 mb-1">Exit</p>
                          <p className="font-mono text-white">{entry.exit.toFixed(dec)}</p>
                        </div>
                        <div>
                          <p className="text-gray-500 mb-1">RR</p>
                          <p className="font-mono text-white">{entry.rrActual.toFixed(2)} / {entry.rrPlanned.toFixed(2)}</p>
                        </div>
                      </div>
                      <div className="text-right">
                        <p className={`text-lg font-bold font-mono ${entry.pips >= 0 ? "text-emerald-400" : "text-red-400"}`}>
                          {entry.pips >= 0 ? "↗+" : "↘"}{entry.pips}
                        </p>
                        <p className="text-xs text-gray-500">pips</p>
                      </div>
                      <button onClick={() => handleDelete(entry.id)}
                        className="text-gray-600 hover:text-red-400 transition-colors p-1">
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
            {entries.length === 0 && (
              <EmptyState
                icon={BookOpen}
                title="No trades logged yet"
                hint="Add your first trade to start tracking performance."
              />
            )}
          </div>
        </>
      )}

      {showForm && (
        <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50 p-4">
          <div className="bg-[#111827] border border-white/10 rounded-xl p-6 w-full max-w-lg max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between mb-4">
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-semibold text-white">New Journal Entry</h2>
                <span className="text-xs px-2 py-0.5 rounded border border-blue-500/40 text-blue-400">M15</span>
              </div>
              <button onClick={closeForm} className="text-gray-500 hover:text-white"><X size={16} /></button>
            </div>
            <form onSubmit={handleSubmit} className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs text-gray-500 mb-1 block">Symbol</label>
                  <select value={form.symbol} onChange={e => setForm(f => ({ ...f, symbol: e.target.value }))}
                    className="w-full bg-white/5 border border-white/10 rounded px-3 py-2 text-sm text-white">
                    {PAIRS.map(p => <option key={p}>{p}</option>)}
                  </select>
                </div>
                <div>
                  <label className="text-xs text-gray-500 mb-1 block">Direction</label>
                  <select value={form.direction} onChange={e => setForm(f => ({ ...f, direction: e.target.value as "Buy" | "Sell" }))}
                    className="w-full bg-white/5 border border-white/10 rounded px-3 py-2 text-sm text-white">
                    <option>Buy</option><option>Sell</option>
                  </select>
                </div>
                <div>
                  <label className="text-xs text-gray-500 mb-1 block">Session</label>
                  <select value={form.session} onChange={e => setForm(f => ({ ...f, session: e.target.value }))}
                    className="w-full bg-white/5 border border-white/10 rounded px-3 py-2 text-sm text-white">
                    <option>London</option><option>New York</option><option>Tokyo</option><option>Sydney</option>
                  </select>
                </div>
                <div>
                  <label className="text-xs text-gray-500 mb-1 block">Outcome</label>
                  <select value={form.outcome} onChange={e => {
                      const outcome = e.target.value as "WIN" | "LOSS";
                      setForm(f => ({
                        ...f,
                        outcome,
                        targetReached: outcome === "LOSS" ? "SL" : (f.targetReached === "SL" ? "TP1" : f.targetReached),
                      }));
                    }}
                    className="w-full bg-white/5 border border-white/10 rounded px-3 py-2 text-sm text-white">
                    <option>WIN</option><option>LOSS</option>
                  </select>
                </div>
                <div>
                  <label className="text-xs text-gray-500 mb-1 block">Target Reached</label>
                  <select value={form.targetReached} onChange={e => setForm(f => ({ ...f, targetReached: e.target.value as "TP1" | "TP2" | "SL" }))}
                    className="w-full bg-white/5 border border-white/10 rounded px-3 py-2 text-sm text-white">
                    {form.outcome === "WIN"
                      ? (<><option value="TP1">TP1</option><option value="TP2">TP2</option></>)
                      : (<option value="SL">SL</option>)}
                  </select>
                </div>
                <div>
                  <label className="text-xs text-gray-500 mb-1 block">Entry</label>
                  <input type="number" step="0.00001" value={form.entry}
                    onChange={e => setForm(f => ({ ...f, entry: e.target.value }))}
                    onBlur={() => markTouched("entry")}
                    aria-invalid={showError("entry") ? true : undefined}
                    className={`w-full bg-white/5 border rounded px-3 py-2 text-sm text-white font-mono ${showError("entry") ? "border-red-500/60" : "border-white/10"}`} />
                  {showError("entry") && <p className="text-xs text-red-400 mt-1">{showError("entry")}</p>}
                </div>
                <div>
                  <label className="text-xs text-gray-500 mb-1 block">Exit</label>
                  <input type="number" step="0.00001" value={form.exit}
                    onChange={e => setForm(f => ({ ...f, exit: e.target.value }))}
                    onBlur={() => markTouched("exit")}
                    aria-invalid={showError("exit") ? true : undefined}
                    className={`w-full bg-white/5 border rounded px-3 py-2 text-sm text-white font-mono ${showError("exit") ? "border-red-500/60" : "border-white/10"}`} />
                  {showError("exit") && <p className="text-xs text-red-400 mt-1">{showError("exit")}</p>}
                </div>
                <div>
                  <label className="text-xs text-gray-500 mb-1 block">Pips</label>
                  <input type="number" value={form.pips}
                    onChange={e => setForm(f => ({ ...f, pips: e.target.value }))}
                    onBlur={() => markTouched("pips")}
                    aria-invalid={showError("pips") ? true : undefined}
                    className={`w-full bg-white/5 border rounded px-3 py-2 text-sm text-white ${showError("pips") ? "border-red-500/60" : "border-white/10"}`} />
                  {showError("pips") && <p className="text-xs text-red-400 mt-1">{showError("pips")}</p>}
                </div>
                <div>
                  <label className="text-xs text-gray-500 mb-1 block">RR Actual / Planned</label>
                  <div className="flex gap-2">
                    <div className="w-full">
                      <input type="number" step="0.01" placeholder="Actual" value={form.rrActual}
                        onChange={e => setForm(f => ({ ...f, rrActual: e.target.value }))}
                        onBlur={() => markTouched("rrActual")}
                        aria-invalid={showError("rrActual") ? true : undefined}
                        className={`w-full bg-white/5 border rounded px-3 py-2 text-sm text-white ${showError("rrActual") ? "border-red-500/60" : "border-white/10"}`} />
                      {showError("rrActual") && <p className="text-xs text-red-400 mt-1">{showError("rrActual")}</p>}
                    </div>
                    <div className="w-full">
                      <input type="number" step="0.01" placeholder="Planned" value={form.rrPlanned}
                        onChange={e => setForm(f => ({ ...f, rrPlanned: e.target.value }))}
                        onBlur={() => markTouched("rrPlanned")}
                        aria-invalid={showError("rrPlanned") ? true : undefined}
                        className={`w-full bg-white/5 border rounded px-3 py-2 text-sm text-white ${showError("rrPlanned") ? "border-red-500/60" : "border-white/10"}`} />
                      {showError("rrPlanned") && <p className="text-xs text-red-400 mt-1">{showError("rrPlanned")}</p>}
                    </div>
                  </div>
                </div>
              </div>
              <div>
                <label className="text-xs text-gray-500 mb-1 block">Notes</label>
                <textarea value={form.notes} onChange={e => setForm(f => ({ ...f, notes: e.target.value }))}
                  className="w-full bg-white/5 border border-white/10 rounded px-3 py-2 text-sm text-white h-20 resize-none" />
              </div>
              <div>
                <label className="text-xs text-gray-500 mb-1 block">Tags</label>
                <input value={form.tags} onChange={e => setForm(f => ({ ...f, tags: e.target.value }))}
                  placeholder="M15, supply-zone, london…"
                  className="w-full bg-white/5 border border-white/10 rounded px-3 py-2 text-sm text-white mb-2" />
                <div className="flex flex-wrap gap-1">
                  {SUGGESTED_TAGS.map(tag => (
                    <button key={tag} type="button" onClick={() => addTag(tag)}
                      className={`text-xs px-2 py-0.5 rounded transition-colors ${
                        tag === "M15"
                          ? "bg-blue-500/20 text-blue-400 border border-blue-500/30 hover:bg-blue-500/30"
                          : "bg-white/5 text-gray-400 hover:bg-white/10 hover:text-white"
                      }`}>
                      {tag}
                    </button>
                  ))}
                </div>
              </div>
              {warnings.length > 0 && (
                <div className="rounded border border-amber-500/40 bg-amber-500/10 px-3 py-2.5">
                  <div className="flex items-center gap-1.5 mb-1">
                    <AlertTriangle size={13} className="text-amber-400 flex-shrink-0" />
                    <p className="text-xs font-medium text-amber-300">These fields look inconsistent</p>
                  </div>
                  <ul className="space-y-0.5 pl-[19px]">
                    {warnings.map(w => (
                      <li key={w} className="text-xs text-amber-200/80 list-disc list-outside ml-2">{w}</li>
                    ))}
                  </ul>
                  <p className="text-xs text-amber-200/50 mt-1.5 pl-[19px]">You can still save — just double-check first.</p>
                </div>
              )}
              <div className="flex gap-2 pt-2">
                <button type="submit" disabled={submitAttempted && hasErrors}
                  className="flex-1 bg-white/10 hover:bg-white/15 text-white text-sm py-2 rounded transition-colors disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-white/10">
                  Add Entry
                </button>
                <button type="button" onClick={closeForm}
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
