import { Router } from "express";
import { z } from "zod";
import { CreateJournalEntryBody } from "@workspace/api-zod";

const router = Router();

// Validation schema for POST /journal. We reuse the generated
// `CreateJournalEntryBody` (from the OpenAPI spec) so the contract stays the
// single source of truth, but relax `targetReached` and `notes`: the route
// fills sensible defaults for those (targetReached from outcome, notes → "").
const JournalEntryInputSchema = CreateJournalEntryBody.extend({
  targetReached: z.enum(["TP1", "TP2", "SL"]).optional(),
  notes: z.string().optional(),
});

export type TargetReached = "TP1" | "TP2" | "SL";

export type JournalEntry = {
  id: string;
  symbol: string;
  direction: "Buy" | "Sell";
  session: string;
  outcome: "WIN" | "LOSS";
  targetReached: TargetReached;
  entry: number;
  exit: number;
  rrActual: number;
  rrPlanned: number;
  pips: number;
  notes: string;
  tags: string[];
  createdAt: string;
};

function createSeedEntries(): JournalEntry[] {
  return [
  {
    id: "j1", symbol: "EURUSD", direction: "Sell" as const, session: "London",
    outcome: "WIN" as const, targetReached: "TP2" as TargetReached, entry: 1.15420, exit: 1.14680, rrActual: 2.31, rrPlanned: 2.50, pips: 74,
    notes: "M15 supply zone rejection at 1.1540. Clean BOS on M15. London kill zone entry. Held for 3 candles before momentum.",
    tags: ["M15", "supply-zone", "bos", "kill-zone", "london"],
    createdAt: "2026-06-06T09:30:00Z",
  },
  {
    id: "j2", symbol: "GBPUSD", direction: "Buy" as const, session: "London",
    outcome: "WIN" as const, targetReached: "TP1" as TargetReached, entry: 1.32850, exit: 1.33650, rrActual: 2.00, rrPlanned: 2.00, pips: 80,
    notes: "M15 demand zone with D1 bullish confluence. FVG filled cleanly. Took TP at 1.3365.",
    tags: ["M15", "demand-zone", "fvg", "htf-confluence"],
    createdAt: "2026-06-05T08:45:00Z",
  },
  {
    id: "j3", symbol: "USDJPY", direction: "Buy" as const, session: "Tokyo",
    outcome: "LOSS" as const, targetReached: "SL" as TargetReached, entry: 160.150, exit: 159.820, rrActual: -1.00, rrPlanned: 2.30, pips: -33,
    notes: "M15 demand zone broken with strong Tokyo momentum. Need to wait for HTF confirmation before M15 entries.",
    tags: ["M15", "stop-loss", "tokyo", "lesson"],
    createdAt: "2026-06-04T02:15:00Z",
  },
  {
    id: "j4", symbol: "AUDUSD", direction: "Sell" as const, session: "Sydney",
    outcome: "WIN" as const, targetReached: "TP2" as TargetReached, entry: 0.70850, exit: 0.70230, rrActual: 2.58, rrPlanned: 2.60, pips: 62,
    notes: "M15 supply zone at 0.7085. Sydney session continuation sell. Breaker block confirmed the zone.",
    tags: ["M15", "supply-zone", "breaker-block", "sydney"],
    createdAt: "2026-06-03T22:30:00Z",
  },
  {
    id: "j5", symbol: "USDCAD", direction: "Sell" as const, session: "New York",
    outcome: "WIN" as const, targetReached: "TP1" as TargetReached, entry: 1.39800, exit: 1.39100, rrActual: 2.00, rrPlanned: 2.20, pips: 70,
    notes: "M15 supply zone with POC at 1.3980. NY open kill zone. Strong rejection, moved 70 pips to TP.",
    tags: ["M15", "supply-zone", "poc", "new-york"],
    createdAt: "2026-06-02T14:00:00Z",
  },
  {
    id: "j6", symbol: "GBPUSD", direction: "Sell" as const, session: "London",
    outcome: "LOSS" as const, targetReached: "SL" as TargetReached, entry: 1.33950, exit: 1.34280, rrActual: -1.00, rrPlanned: 2.50, pips: -33,
    notes: "M15 supply zone failed — news event blew through. Always check economic calendar before M15 entries.",
    tags: ["M15", "stop-loss", "london", "news"],
    createdAt: "2026-06-01T09:00:00Z",
  },
  {
    id: "j7", symbol: "EURUSD", direction: "Buy" as const, session: "London",
    outcome: "WIN" as const, targetReached: "TP2" as TargetReached, entry: 1.14750, exit: 1.15550, rrActual: 2.29, rrPlanned: 2.40, pips: 80,
    notes: "M15 demand zone, bullish BOS confirmed. CHOCH on M15 aligned with H4 demand. Held full TP.",
    tags: ["M15", "demand-zone", "bos", "choch"],
    createdAt: "2026-05-31T10:00:00Z",
  },
  {
    id: "j8", symbol: "NZDUSD", direction: "Buy" as const, session: "Sydney",
    outcome: "WIN" as const, targetReached: "TP1" as TargetReached, entry: 0.57800, exit: 0.58300, rrActual: 2.00, rrPlanned: 2.00, pips: 50,
    notes: "M15 demand zone. Liquidity sweep below equal lows, then BOS. Clean Sydney continuation.",
    tags: ["M15", "demand-zone", "liquidity-sweep", "sydney"],
    createdAt: "2026-05-30T21:30:00Z",
  },
  ];
}

let entries: JournalEntry[] = createSeedEntries();

/** Programmatically add a journal entry (used by the paper-trading bot). */
export function addEntry(data: Omit<JournalEntry, "id" | "createdAt">): JournalEntry {
  const entry: JournalEntry = {
    id: `bot-${Date.now()}`,
    ...data,
    createdAt: new Date().toISOString(),
  };
  entries.push(entry);
  return entry;
}

/**
 * Test-only helper: restore the in-memory journal to its seed data so route
 * tests can isolate state between cases without bleeding created/deleted rows.
 */
export function resetEntries(): void {
  entries = createSeedEntries();
}

export function defaultTargetReached(
  outcome: JournalEntry["outcome"],
  provided?: TargetReached,
): TargetReached {
  return provided ?? (outcome === "WIN" ? "TP1" : "SL");
}

export function computeStats(rows: JournalEntry[] = entries) {
  const wins = rows.filter(e => e.outcome === "WIN").length;
  const losses = rows.filter(e => e.outcome === "LOSS").length;
  const trades = rows.length;
  const winRate = trades > 0 ? Math.round((wins / trades) * 100) : 0;
  const totalPips = rows.reduce((s, e) => s + e.pips, 0);
  const avgRR =
    trades > 0
      ? Math.round((rows.reduce((s, e) => s + Math.abs(e.rrActual), 0) / trades) * 100) / 100
      : 0;

  const tp1Hits = rows.filter(e => e.targetReached === "TP1").length;
  const tp2Hits = rows.filter(e => e.targetReached === "TP2").length;
  const tp1Rate = wins > 0 ? Math.round((tp1Hits / wins) * 100) : 0;
  const tp2Rate = wins > 0 ? Math.round((tp2Hits / wins) * 100) : 0;

  const sessionMap: Record<string, { wins: number; losses: number; tp1Hits: number; tp2Hits: number }> = {};
  for (const e of rows) {
    if (!sessionMap[e.session]) sessionMap[e.session] = { wins: 0, losses: 0, tp1Hits: 0, tp2Hits: 0 };
    if (e.outcome === "WIN") {
      sessionMap[e.session]!.wins++;
      if (e.targetReached === "TP2") sessionMap[e.session]!.tp2Hits++;
      else if (e.targetReached === "TP1") sessionMap[e.session]!.tp1Hits++;
    } else sessionMap[e.session]!.losses++;
  }

  const sessionPerformance = ["London", "New York", "Tokyo", "Sydney"].map(session => {
    const data = sessionMap[session] ?? { wins: 0, losses: 0, tp1Hits: 0, tp2Hits: 0 };
    const total = data.wins + data.losses;
    return {
      session,
      winRate: total > 0 ? Math.round((data.wins / total) * 100) : 0,
      wins: data.wins,
      losses: data.losses,
      tp1Hits: data.tp1Hits,
      tp2Hits: data.tp2Hits,
      tp2Rate: data.wins > 0 ? Math.round((data.tp2Hits / data.wins) * 100) : 0,
    };
  });

  const pairMap: Record<string, { wins: number; tp1Hits: number; tp2Hits: number }> = {};
  for (const e of rows) {
    if (e.outcome !== "WIN") continue;
    if (!pairMap[e.symbol]) pairMap[e.symbol] = { wins: 0, tp1Hits: 0, tp2Hits: 0 };
    pairMap[e.symbol]!.wins++;
    if (e.targetReached === "TP2") pairMap[e.symbol]!.tp2Hits++;
    else if (e.targetReached === "TP1") pairMap[e.symbol]!.tp1Hits++;
  }

  const pairPerformance = Object.entries(pairMap)
    .map(([symbol, data]) => ({
      symbol,
      wins: data.wins,
      tp1Hits: data.tp1Hits,
      tp2Hits: data.tp2Hits,
      tp2Rate: data.wins > 0 ? Math.round((data.tp2Hits / data.wins) * 100) : 0,
    }))
    .sort((a, b) => b.tp2Rate - a.tp2Rate || b.wins - a.wins || a.symbol.localeCompare(b.symbol));

  // Per-pair × per-session breakdown: for each pair, which session it trades
  // best and worst in. Only sessions the pair actually traded are compared.
  const symbolSessionMap: Record<string, Record<string, { wins: number; losses: number; tp1Hits: number; tp2Hits: number }>> = {};
  for (const e of rows) {
    if (!symbolSessionMap[e.symbol]) symbolSessionMap[e.symbol] = {};
    const bySession = symbolSessionMap[e.symbol]!;
    if (!bySession[e.session]) bySession[e.session] = { wins: 0, losses: 0, tp1Hits: 0, tp2Hits: 0 };
    const cell = bySession[e.session]!;
    if (e.outcome === "WIN") {
      cell.wins++;
      if (e.targetReached === "TP2") cell.tp2Hits++;
      else if (e.targetReached === "TP1") cell.tp1Hits++;
    } else cell.losses++;
  }

  const pairSessionPerformance = Object.entries(symbolSessionMap)
    .map(([symbol, bySession]) => {
      const sessionStats = Object.entries(bySession).map(([session, d]) => {
        const sessTrades = d.wins + d.losses;
        return {
          session,
          trades: sessTrades,
          wins: d.wins,
          losses: d.losses,
          winRate: sessTrades > 0 ? Math.round((d.wins / sessTrades) * 100) : 0,
          tp1Hits: d.tp1Hits,
          tp2Hits: d.tp2Hits,
          tp2Rate: d.wins > 0 ? Math.round((d.tp2Hits / d.wins) * 100) : 0,
        };
      });
      // Rank strongest → weakest: win rate, then TP2 rate, then sample size,
      // then session name for a stable deterministic order.
      sessionStats.sort(
        (a, b) =>
          b.winRate - a.winRate ||
          b.tp2Rate - a.tp2Rate ||
          b.trades - a.trades ||
          a.session.localeCompare(b.session),
      );
      return {
        symbol,
        best: sessionStats[0]!,
        worst: sessionStats[sessionStats.length - 1]!,
      };
    })
    .sort(
      (a, b) =>
        b.best.winRate - a.best.winRate ||
        b.best.tp2Rate - a.best.tp2Rate ||
        a.symbol.localeCompare(b.symbol),
    );

  return { stats: { winRate, trades, wins, losses, totalPips, avgRR, tp1Hits, tp2Hits, tp1Rate, tp2Rate }, sessionPerformance, pairPerformance, pairSessionPerformance };
}

router.get("/", (_req, res) => {
  const { stats, sessionPerformance, pairPerformance, pairSessionPerformance } = computeStats();
  res.json({ stats, sessionPerformance, pairPerformance, pairSessionPerformance, entries: [...entries].reverse() });
});

router.post("/", (req, res) => {
  const parsed = JournalEntryInputSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Validation failed", issues: parsed.error.issues });
    return;
  }
  const body = parsed.data;
  const entry = {
    id: `j${Date.now()}`,
    symbol: body.symbol,
    direction: body.direction,
    session: body.session,
    outcome: body.outcome,
    targetReached: defaultTargetReached(body.outcome, body.targetReached),
    entry: body.entry,
    exit: body.exit,
    rrActual: body.rrActual,
    rrPlanned: body.rrPlanned,
    pips: body.pips,
    notes: body.notes ?? "",
    tags: body.tags ?? [],
    createdAt: new Date().toISOString(),
  };
  entries.push(entry);
  res.status(201).json(entry);
});

router.delete("/:id", (req, res) => {
  const idx = entries.findIndex(e => e.id === req.params["id"]);
  if (idx === -1) {
    res.status(404).json({ error: "Not found" });
    return;
  }
  entries.splice(idx, 1);
  res.status(204).send();
});

export default router;
