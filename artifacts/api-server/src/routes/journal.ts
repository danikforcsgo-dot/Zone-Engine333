import { Router } from "express";
import { z } from "zod";
import fs from "node:fs";
import path from "node:path";
import { CreateJournalEntryBody } from "@workspace/api-zod";
import { logger } from "../lib/logger";

const router = Router();

// ── persistence ────────────────────────────────────────────────────────────────
// Entries are written to a JSON file on every mutation so they survive server
// restarts. The file lives at artifacts/api-server/data/journal.json
// (relative to process.cwd(), which is the package root at runtime).

const DATA_DIR  = path.join(process.cwd(), "data");
const DATA_FILE = path.join(DATA_DIR, "journal.json");

function loadFromDisk(): JournalEntry[] {
  try {
    const raw = fs.readFileSync(DATA_FILE, "utf8");
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      logger.info({ count: parsed.length, file: DATA_FILE }, "Journal: loaded from disk");
      return parsed as JournalEntry[];
    }
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") {
      logger.warn({ err }, "Journal: could not read data file, starting empty");
    }
  }
  return [];
}

function saveToDisk(): void {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(DATA_FILE, JSON.stringify(entries, null, 2), "utf8");
  } catch (err) {
    logger.warn({ err }, "Journal: could not persist to disk");
  }
}

// ── types & schema ─────────────────────────────────────────────────────────────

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

// ── in-memory store (loaded from disk on module init) ──────────────────────────

let entries: JournalEntry[] = loadFromDisk();

/** Programmatically add a journal entry (used by the paper-trading bot). */
export function addEntry(data: Omit<JournalEntry, "id" | "createdAt">): JournalEntry {
  const entry: JournalEntry = {
    id: `bot-${Date.now()}`,
    ...data,
    createdAt: new Date().toISOString(),
  };
  entries.push(entry);
  saveToDisk();
  return entry;
}

/**
 * Test-only helper: restore the in-memory journal to its seed data so route
 * tests can isolate state between cases without bleeding created/deleted rows.
 */
export function resetEntries(): void {
  entries = [];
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

// ── routes ─────────────────────────────────────────────────────────────────────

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
  const entry: JournalEntry = {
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
  saveToDisk();
  res.status(201).json(entry);
});

router.delete("/:id", (req, res) => {
  const idx = entries.findIndex(e => e.id === req.params["id"]);
  if (idx === -1) {
    res.status(404).json({ error: "Not found" });
    return;
  }
  entries.splice(idx, 1);
  saveToDisk();
  res.status(204).send();
});

export default router;
