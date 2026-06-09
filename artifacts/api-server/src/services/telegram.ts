// ─────────────────────────────────────────────────────────────────────────
// TELEGRAM — opt-in high-confidence signal notifications.
//
// Fully opt-in: if TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID are unset the notifier
// silently no-ops. A per-setup cooldown prevents the same signal (symbol +
// direction + entry) from being re-sent on every scan.
// ─────────────────────────────────────────────────────────────────────────

import { config } from "../config";
import { logger } from "../lib/logger";
import type { StoredSignal } from "./scan-store";

// setup key → last dispatch (timestamp + the signal snapshot we sent). The
// snapshot lets us render a meaningful "cancelled" notice later, when the setup
// itself is gone from the scan and no longer available to format from.
interface Dispatch {
  at: number;
  signal: StoredSignal;
}

const notified = new Map<string, Dispatch>();

function setupKey(s: StoredSignal): string {
  return `${s.symbol}:${s.direction}:${s.entry.toFixed(5)}`;
}

export function isTelegramEnabled(): boolean {
  return Boolean(config.TELEGRAM_BOT_TOKEN && config.TELEGRAM_CHAT_ID);
}

export function formatMessage(s: StoredSignal): string {
  const arrow = s.direction === "BUY" ? "🟢" : "🔴";
  return [
    `${arrow} <b>${s.direction} ${s.symbol}</b> (${s.timeframe})`,
    `Entry: <b>${s.entry}</b>`,
    `SL: ${s.stopLoss}`,
    `TP1: ${s.takeProfit1}  |  TP2: ${s.takeProfit2}`,
    `RR: ${s.rr}  |  Confidence: ${s.confidence}%`,
    `Session: ${s.session}`,
  ].join("\n");
}

export function formatCancellation(s: StoredSignal): string {
  return [
    `❌ <b>CANCELLED — ${s.direction} ${s.symbol}</b> (${s.timeframe})`,
    `Entry <b>${s.entry}</b> is no longer valid.`,
  ].join("\n");
}

// The outcome of a dispatched setup once price plays out: it either ran to a
// take-profit (won) or got stopped out (lost).
export type SignalOutcome = "tp" | "sl";

/**
 * Decide whether the live price has reached a dispatched setup's first
 * take-profit or its stop-loss. Returns null while the setup is still pending
 * (price between the stop and the target) or when there is no live price yet.
 *
 * Entry sits between the stop and the target, so reaching either level implies
 * price already crossed the entry — there is no separate "triggered" flag.
 */
export function detectOutcome(
  s: StoredSignal,
  currentPrice: number,
): SignalOutcome | null {
  if (currentPrice <= 0) return null;
  if (s.direction === "BUY") {
    if (currentPrice >= s.takeProfit1) return "tp";
    if (currentPrice <= s.stopLoss) return "sl";
  } else {
    if (currentPrice <= s.takeProfit1) return "tp";
    if (currentPrice >= s.stopLoss) return "sl";
  }
  return null;
}

export function formatOutcome(s: StoredSignal, outcome: SignalOutcome): string {
  const won = outcome === "tp";
  const icon = won ? "✅" : "🛑";
  const label = won ? "HIT TP" : "HIT SL";
  const level = won ? s.takeProfit1 : s.stopLoss;
  return [
    `${icon} <b>${label} — ${s.direction} ${s.symbol}</b> (${s.timeframe})`,
    `Entry <b>${s.entry}</b> → ${won ? "target" : "stop"} <b>${level}</b>`,
  ].join("\n");
}

async function sendMessage(text: string): Promise<boolean> {
  try {
    const resp = await fetch(
      `https://api.telegram.org/bot${config.TELEGRAM_BOT_TOKEN}/sendMessage`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: config.TELEGRAM_CHAT_ID,
          text,
          parse_mode: "HTML",
          disable_web_page_preview: true,
        }),
      },
    );
    if (!resp.ok) {
      logger.warn({ status: resp.status }, "Telegram: sendMessage failed");
      return false;
    }
    return true;
  } catch (err) {
    logger.warn({ err }, "Telegram: sendMessage error");
    return false;
  }
}

/**
 * Notify on fresh, high-confidence signals. No-ops when Telegram is not
 * configured. Safe to call fire-and-forget — all errors are swallowed.
 */
export async function notifySignals(signals: StoredSignal[]): Promise<void> {
  if (!isTelegramEnabled()) return;

  const now = Date.now();

  const fresh = signals.filter((s) => {
    if (s.status === "Cancelled") return false;
    if (s.confidence < config.TELEGRAM_MIN_CONFIDENCE) return false;
    const last = notified.get(setupKey(s));
    return last === undefined || now - last.at > config.TELEGRAM_COOLDOWN_MS;
  });

  for (const s of fresh) {
    const ok = await sendMessage(formatMessage(s));
    if (ok) notified.set(setupKey(s), { at: now, signal: s });
  }

  if (fresh.length > 0) {
    logger.info({ count: fresh.length }, "Telegram: notifications dispatched");
  }
}

/**
 * Close the loop on setups that were previously dispatched but have since
 * vanished from the live scan — pruned because price drifted past
 * STALE_MAX_PIPS, manually cancelled, or simply no longer detected. For each
 * such setup we send a brief "cancelled" notice and clear its cooldown entry,
 * so a genuinely new identical setup can alert again.
 *
 * Only setups that were *actually dispatched* (present in the cooldown map) can
 * produce a cancellation notice — a setup that never alerted closes silently.
 *
 * Pass the full current scan so "alive" is measured against everything that
 * still exists. No-ops when Telegram is unset. Safe to fire-and-forget.
 */
export async function notifyCancellations(
  signals: StoredSignal[],
): Promise<void> {
  if (!isTelegramEnabled()) return;
  if (notified.size === 0) return;

  // A setup is still alive if it's present in the scan and not cancelled.
  const aliveKeys = new Set(
    signals.filter((s) => s.status !== "Cancelled").map(setupKey),
  );

  let cancelled = 0;
  for (const [key, dispatch] of notified) {
    if (aliveKeys.has(key)) continue;
    // Clear the cooldown entry regardless of send outcome: the setup is gone,
    // and keeping it would suppress a future genuine re-alert.
    notified.delete(key);
    await sendMessage(formatCancellation(dispatch.signal));
    cancelled++;
  }

  if (cancelled > 0) {
    logger.info({ count: cancelled }, "Telegram: cancellations dispatched");
  }
}

/**
 * Close the loop on the *outcome* of dispatched setups: when the live price
 * reaches a setup's first take-profit (won) or its stop-loss (lost), send a
 * brief "Hit TP" / "Hit SL" notice and remove it from the cooldown map so the
 * outcome fires at most once.
 *
 * Only setups that were *actually dispatched* (present in the cooldown map) can
 * produce an outcome notice. Removing the entry here also means a setup that
 * resolved to TP/SL never also produces a "cancelled" notice — so run this
 * before notifyCancellations.
 *
 * `prices` maps each symbol to its current live price; a symbol with no live
 * price (missing or <= 0) is skipped. No-ops when Telegram is unset. Safe to
 * fire-and-forget.
 */
export async function notifyOutcomes(
  prices: Map<string, number>,
): Promise<void> {
  if (!isTelegramEnabled()) return;
  if (notified.size === 0) return;

  let resolved = 0;
  for (const [key, dispatch] of notified) {
    const price = prices.get(dispatch.signal.symbol);
    if (price === undefined) continue;
    const outcome = detectOutcome(dispatch.signal, price);
    if (outcome === null) continue;
    // The setup has played out: drop it before sending so it can't fire twice
    // (and so notifyCancellations won't treat it as a vanished-but-open setup).
    notified.delete(key);
    await sendMessage(formatOutcome(dispatch.signal, outcome));
    resolved++;
  }

  if (resolved > 0) {
    logger.info({ count: resolved }, "Telegram: outcomes dispatched");
  }
}
