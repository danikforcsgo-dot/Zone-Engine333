// ─────────────────────────────────────────────────────────────────────────
// SCAN STORE
// Single in-memory source of truth for signals and alerts.
// The ScannerService replaces the auto-generated entries on every scan,
// while user-created alerts (source = "manual") are preserved.
// ─────────────────────────────────────────────────────────────────────────

import { config } from "../config";

export type SignalStatus =
  | "Active"
  | "Triggered"
  | "Hit TP"
  | "Hit SL"
  | "Cancelled";

export type AlertType =
  | "zone entry"
  | "price reach"
  | "bias change"
  | "signal trigger";

export interface StoredSignal {
  id: string;
  symbol: string;
  direction: "BUY" | "SELL";
  status: SignalStatus;
  session: string;
  timeframe: string;
  entry: number;
  stopLoss: number;
  takeProfit1: number;
  takeProfit2: number;
  confidence: number;
  rr: number;
  description: string;
}

export interface StoredAlert {
  id: string;
  symbol: string;
  type: AlertType;
  price: number;
  description: string;
  active: boolean;
  source: "auto" | "manual";
}

// ── Staleness ─────────────────────────────────────────────────────────────
// A pending M15 setup is only actionable while price is still near the entry.
// Once price drifts beyond this window (or breaks the stop / reaches the
// target) the signal is stale and should not be shown.

// Configurable via the STALE_MAX_PIPS env var (validated in config).
const STALE_MAX_PIPS = config.STALE_MAX_PIPS;

export function getPipSize(symbol: string): number {
  return symbol.toUpperCase().includes("JPY") ? 0.01 : 0.0001;
}

/** Pips between the current price and a price level. */
export function pipsAway(symbol: string, from: number, to: number): number {
  return Math.round(Math.abs(from - to) / getPipSize(symbol));
}

/**
 * A signal is stale once the live price has drifted too far from the pending
 * entry (in either direction). These are pending zone entries, so price simply
 * being above/below the entry is normal — only the *distance* matters.
 */
export function isSignalStale(s: StoredSignal, currentPrice: number): boolean {
  if (currentPrice <= 0) return false; // no live price yet — keep it
  return pipsAway(s.symbol, currentPrice, s.entry) > STALE_MAX_PIPS;
}

/** An auto alert is stale once its trigger price is too far from the live price. */
export function isAlertStale(a: StoredAlert, currentPrice: number): boolean {
  if (a.source === "manual") return false; // user alerts are never auto-pruned
  if (currentPrice <= 0) return false;
  return pipsAway(a.symbol, currentPrice, a.price) > STALE_MAX_PIPS;
}

// ── Mutable state ─────────────────────────────────────────────────────────
// Empty until the first scan runs. The ScannerService populates these on
// startup and on every periodic scan.

let signals: StoredSignal[] = [];
let alerts: StoredAlert[] = [];

// ── Signals ───────────────────────────────────────────────────────────────

export function getSignals(): StoredSignal[] {
  return signals;
}

export function setScannedSignals(next: StoredSignal[]): void {
  // Preserve terminal statuses (Hit TP / Hit SL / Cancelled) across re-scans
  // so outcomes set by the price-feed loop are not wiped on the next scan.
  const prevById = new Map(signals.map((s) => [s.id, s]));
  signals = next.map((s) => {
    const prev = prevById.get(s.id);
    if (
      prev &&
      (prev.status === "Hit TP" ||
        prev.status === "Hit SL" ||
        prev.status === "Cancelled")
    ) {
      return { ...s, status: prev.status };
    }
    return s;
  });
}

/**
 * Called every 5 s (from price-feed) to mark signals whose TP1 or SL has been
 * reached. Status transitions:
 *   Active/Triggered → Triggered  when price enters the ±5 pip entry band
 *   Active/Triggered → Hit TP     when price crosses takeProfit1
 *   Active/Triggered → Hit SL     when price crosses stopLoss
 *
 * Terminal statuses (Hit TP / Hit SL / Cancelled) are never overwritten.
 */
export function checkSignalOutcomes(prices: Map<string, number>): void {
  for (const signal of signals) {
    if (
      signal.status === "Hit TP" ||
      signal.status === "Hit SL" ||
      signal.status === "Cancelled"
    )
      continue;

    const price = prices.get(signal.symbol);
    if (!price || price <= 0) continue;

    const ps = getPipSize(signal.symbol);
    const entryPips = Math.abs(price - signal.entry) / ps;

    if (signal.status === "Active") {
      // Move to Triggered only when price enters the ±5 pip entry window.
      // Never jump straight to Hit TP/SL — the order hasn't filled yet.
      if (entryPips <= 5) {
        signal.status = "Triggered";
      }
    } else if (signal.status === "Triggered") {
      // Only evaluate TP/SL outcomes after the order has been triggered.
      if (signal.direction === "BUY") {
        if (price <= signal.stopLoss) {
          signal.status = "Hit SL";
        } else if (price >= signal.takeProfit1) {
          signal.status = "Hit TP";
        }
      } else {
        if (price >= signal.stopLoss) {
          signal.status = "Hit SL";
        } else if (price <= signal.takeProfit1) {
          signal.status = "Hit TP";
        }
      }
    }
  }
}

export function cancelSignal(id: string): StoredSignal | undefined {
  const signal = signals.find((s) => s.id === id);
  if (signal) signal.status = "Cancelled";
  return signal;
}

// ── Alerts ──────────────────────────────────────────────────────────────

export function getAlerts(): StoredAlert[] {
  return alerts;
}

/** Replace all auto-generated alerts, preserving user-created ones. */
export function setScannedAlerts(next: StoredAlert[]): void {
  const manual = alerts.filter((a) => a.source === "manual");
  alerts = [...next, ...manual];
}

export function addManualAlert(input: {
  symbol: string;
  type: AlertType;
  price: number;
  description: string;
}): StoredAlert {
  const alert: StoredAlert = {
    id: `a${Date.now()}`,
    symbol: input.symbol,
    type: input.type,
    price: input.price,
    description: input.description,
    active: true,
    source: "manual",
  };
  alerts.push(alert);
  return alert;
}

export function updateAlert(
  id: string,
  patch: { active?: boolean },
): StoredAlert | undefined {
  const alert = alerts.find((a) => a.id === id);
  if (!alert) return undefined;
  if (typeof patch.active === "boolean") alert.active = patch.active;
  return alert;
}

export function deleteAlert(id: string): boolean {
  const idx = alerts.findIndex((a) => a.id === id);
  if (idx === -1) return false;
  alerts.splice(idx, 1);
  return true;
}
