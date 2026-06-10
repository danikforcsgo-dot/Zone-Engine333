// Paper-trading bot.
//
// Every 5 s it inspects all signals in the scan-store and:
//   Active  → Triggered   open a paper trade (record entry price / levels)
//   Triggered → Hit TP    close WIN  → write to journal
//   Triggered → Hit SL    close LOSS → write to journal
//
// Trades whose parent signal disappears (re-scan replaced it) are quietly
// dropped so the open-trades map never leaks.

import { getSignals } from "./scan-store";
import { addEntry } from "../routes/journal";
import { logger } from "../lib/logger";

interface OpenTrade {
  signalId: string;
  symbol: string;
  direction: "BUY" | "SELL";
  entry: number;
  stopLoss: number;
  takeProfit1: number;
  rrPlanned: number;
  openedAt: Date;
}

const openTrades = new Map<string, OpenTrade>();

function getPipSize(symbol: string): number {
  return symbol.toUpperCase().includes("JPY") ? 0.01 : 0.0001;
}

function currentSession(): string {
  const h = new Date().getUTCHours();
  if (h >= 7 && h < 16) return "London";
  if (h >= 13 && h < 22) return "New York";
  if (h >= 0 && h < 8)   return "Tokyo";
  return "Sydney";
}

function tick(): void {
  const signals = getSignals();

  for (const signal of signals) {
    const trade = openTrades.get(signal.id);

    // ── Open ───────────────────────────────────────────────────────────────
    if (signal.status === "Triggered" && !trade) {
      openTrades.set(signal.id, {
        signalId:    signal.id,
        symbol:      signal.symbol,
        direction:   signal.direction as "BUY" | "SELL",
        entry:       signal.entry,
        stopLoss:    signal.stopLoss,
        takeProfit1: signal.takeProfit1,
        rrPlanned:   signal.rr ?? 2,
        openedAt:    new Date(),
      });
      logger.info(
        { symbol: signal.symbol, direction: signal.direction, entry: signal.entry },
        "PaperBot: trade opened",
      );
    }

    // ── Close ──────────────────────────────────────────────────────────────
    if (trade && (signal.status === "Hit TP" || signal.status === "Hit SL")) {
      const win  = signal.status === "Hit TP";
      const exit = win ? trade.takeProfit1 : trade.stopLoss;
      const ps   = getPipSize(trade.symbol);

      const rawPips =
        trade.direction === "BUY"
          ? (exit - trade.entry) / ps
          : (trade.entry - exit) / ps;
      const pips = Math.round(rawPips);

      const riskPips = Math.abs(trade.entry - trade.stopLoss) / ps;
      const rrActual =
        win && riskPips > 0
          ? Math.round((Math.abs(exit - trade.entry) / ps / riskPips) * 100) / 100
          : -1;

      const dec = trade.symbol.includes("JPY") ? 3 : 5;

      addEntry({
        symbol:        trade.symbol,
        direction:     trade.direction === "BUY" ? "Buy" : "Sell",
        session:       currentSession(),
        outcome:       win ? "WIN" : "LOSS",
        targetReached: win ? "TP1" : "SL",
        entry:         trade.entry,
        exit,
        rrActual,
        rrPlanned:     trade.rrPlanned,
        pips:          win ? Math.abs(pips) : -Math.abs(pips),
        notes:
          `Paper bot · entry ${trade.entry.toFixed(dec)} → exit ${exit.toFixed(dec)} ` +
          `· opened ${trade.openedAt.toISOString().slice(0, 16).replace("T", " ")} UTC`,
        tags: ["paper-bot", "M15"],
      });

      openTrades.delete(signal.id);
      logger.info(
        { symbol: trade.symbol, outcome: signal.status, pips },
        "PaperBot: trade closed",
      );
    }
  }

  // Evict open trades whose signal no longer exists (replaced by a re-scan).
  const ids = new Set(signals.map(s => s.id));
  for (const id of openTrades.keys()) {
    if (!ids.has(id)) openTrades.delete(id);
  }
}

export function startPaperBot(): void {
  logger.info("PaperBot: started");
  setInterval(tick, 5_000);
}

/** How many trades are currently open (for health/status endpoints). */
export function openTradeCount(): number {
  return openTrades.size;
}
