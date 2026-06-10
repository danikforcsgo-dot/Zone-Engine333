// ─────────────────────────────────────────
// SIGNALS — trade signals from zones, backtesting, PineScript export.
// ─────────────────────────────────────────

import type {
  BacktestResult,
  Candle,
  MarketStructure,
  TradingSignal,
  Zone,
} from "./zone-engine-types";

// ─────────────────────────────────────────
// CANDLE CONFIRMATION
//
// Checks the last 3 candles for a price-action rejection pattern at the zone
// boundary. Two patterns accepted:
//   • Pin bar   — wick ≥ 60 % of total range; body closes in the opposite 40 %.
//   • Body bar  — strong directional body > 50 % of range (momentum confirmation).
//
// Returns the confirmation type string, or null when no pattern is found.
// ─────────────────────────────────────────

function checkCandleConfirmation(
  candles: Candle[],
  zone: Zone,
): { confirmed: boolean; label: string | null } {
  if (candles.length < 2) return { confirmed: false, label: null };

  const hi = zone.priceHigh ?? zone.priceLevel * 1.001;
  const lo = zone.priceLow  ?? zone.priceLevel * 0.999;

  // ── Engulfing candle (strongest — check first) ───────────────────────
  // Current candle's body must overlap the zone AND fully engulf the prior body.
  const curr = candles[candles.length - 1];
  const prev = candles[candles.length - 2];
  const currRange = curr.high - curr.low;
  if (currRange >= 1e-8 && curr.low <= hi && curr.high >= lo) {
    if (
      zone.side === "bullish" &&
      curr.close > curr.open &&
      curr.close > prev.open &&
      curr.open  < prev.close
    ) {
      return { confirmed: true, label: "Bullish Engulfing" };
    }
    if (
      zone.side === "bearish" &&
      curr.close < curr.open &&
      curr.close < prev.open &&
      curr.open  > prev.close
    ) {
      return { confirmed: true, label: "Bearish Engulfing" };
    }
  }

  // Walk recent candles newest-first (last 3) for pin bar / body bar.
  const recent = candles.slice(-3).reverse();

  for (const c of recent) {
    const range = c.high - c.low;
    if (range < 1e-8) continue;

    // Only candles that actually touch the zone are meaningful.
    if (c.low > hi || c.high < lo) continue;

    if (zone.side === "bullish") {
      const lowerWick = Math.min(c.open, c.close) - c.low;
      // Pin bar: long lower wick, close in top 40 % of range.
      if (lowerWick / range >= 0.6 && c.close > c.low + range * 0.6) {
        return { confirmed: true, label: "Bullish Pin Bar" };
      }
      // Strong bullish body.
      if (c.close > c.open && (c.close - c.open) / range > 0.5) {
        return { confirmed: true, label: "Bullish Body" };
      }
    } else {
      const upperWick = c.high - Math.max(c.open, c.close);
      // Pin bar: long upper wick, close in bottom 40 % of range.
      if (upperWick / range >= 0.6 && c.close < c.high - range * 0.6) {
        return { confirmed: true, label: "Bearish Pin Bar" };
      }
      // Strong bearish body.
      if (c.open > c.close && (c.open - c.close) / range > 0.5) {
        return { confirmed: true, label: "Bearish Body" };
      }
    }
  }

  return { confirmed: false, label: null };
}

// ─────────────────────────────────────────
// RSI (14-period, Wilder smoothing approximation)
//
// Uses a simple rolling average over the last `period` changes rather than
// Wilder's full EMA — accurate enough for a confidence nudge and much cheaper.
// Returns 50 (neutral) when there are insufficient candles.
// ─────────────────────────────────────────

function calculateRSI(candles: Candle[], period = 14): number {
  if (candles.length < period + 1) return 50;
  const slice = candles.slice(-(period + 1));
  let gains = 0;
  let losses = 0;
  for (let i = 1; i < slice.length; i++) {
    const diff = slice[i].close - slice[i - 1].close;
    if (diff > 0) gains  +=  diff;
    else          losses += -diff;
  }
  const avgGain = gains  / period;
  const avgLoss = losses / period;
  if (avgLoss === 0) return 100;
  return 100 - 100 / (1 + avgGain / avgLoss);
}

// ─────────────────────────────────────────
// LIQUIDITY SWEEP DETECTION
//
// An ICT "stop hunt": price dips below recent swing lows (for a demand zone)
// or spikes above recent swing highs (for a supply zone) on the latest candle,
// then closes back in the opposite direction. This indicates smart-money
// absorbed liquidity before the real move, making the zone more reliable.
// ─────────────────────────────────────────

function checkLiquiditySweep(candles: Candle[], zone: Zone): boolean {
  if (candles.length < 12) return false;
  const lookback = candles.slice(-11, -1); // prior 10 candles (exclude last)
  const last     = candles[candles.length - 1];

  if (zone.side === "bullish") {
    const recentLow = Math.min(...lookback.map((c) => c.low));
    // Last candle wicked below the prior lows then closed back above them.
    return last.low < recentLow && last.close > recentLow;
  } else {
    const recentHigh = Math.max(...lookback.map((c) => c.high));
    // Last candle wicked above the prior highs then closed back below them.
    return last.high > recentHigh && last.close < recentHigh;
  }
}

// ─────────────────────────────────────────
// TRADING SIGNALS FROM ZONES
// ─────────────────────────────────────────

export interface SignalOptions {
  /** Average true range; when > 0, drives volatility-aware SL/TP. */
  atr?: number;
  /** Drop signals that fight a decisive HTF bias instead of down-weighting them. */
  requireHtfAlignment?: boolean;
  /** SL distance as a multiple of ATR (default 1.5). */
  slAtrMult?: number;
  /** TP1 / TP2 as R multiples of risk (defaults 2 / 3). */
  tp1RR?: number;
  tp2RR?: number;
  /** Drop signals whose confidence is below this floor. */
  minConfidence?: number;
  /** Drop signals farther than this many pips from the live price. */
  maxDistancePips?: number;
  /** Cap on returned signals (default 10). */
  maxResults?: number;
  /** Recent candles for candle-confirmation check (improvement #3). */
  candles?: Candle[];
  /** Zone IDs that overlap with an H4 zone — MTF confluence (improvement #4). */
  mtfOverlapIds?: Set<string>;
}

export function generateTradingSignals(
  symbol:       string,
  zones:        Zone[],
  currentPrice: number,
  pipSize       = 0.0001,
  htfBias?:     MarketStructure,
  opts:         SignalOptions = {}
): TradingSignal[] {
  // JPY pairs use 0.01 pip size
  const ps = symbol.toUpperCase().includes("JPY") ? 0.01 : pipSize;
  const atr = opts.atr && opts.atr > 0 ? opts.atr : undefined;
  const slMult     = opts.slAtrMult ?? 1.5;
  const tp1RR      = opts.tp1RR ?? 2;
  const tp2RR      = opts.tp2RR ?? 3;
  const maxDistance = opts.maxDistancePips ?? 200;
  const maxResults  = opts.maxResults ?? 10;
  const results: TradingSignal[] = [];

  for (const zone of zones) {
    if (zone.mitigated) continue;

    // ── Hard multi-timeframe gate ───────────────────────────────────────
    if (opts.requireHtfAlignment && htfBias && htfBias !== "ranging") {
      const aligned =
        (htfBias === "bullish" && zone.side === "bullish") ||
        (htfBias === "bearish" && zone.side === "bearish");
      if (!aligned) continue;
    }

    const entry = zone.priceLevel;
    const hi    = zone.priceHigh ?? entry * 1.0015;
    const lo    = zone.priceLow  ?? entry * 0.9985;
    const range = hi - lo;

    const risk = atr
      ? atr * slMult
      : Math.abs(entry - (zone.side === "bullish" ? lo - range * 0.5 : hi + range * 0.5));
    if (risk < 1e-8) continue;

    const sl = zone.side === "bullish" ? entry - risk : entry + risk;

    const distancePips = Math.abs(currentPrice - entry) / ps;
    if (distancePips > maxDistance) continue;

    // ── Compute full confidence before setting RR targets ─────────────────
    // RR is assigned dynamically from the final confidence score so that
    // stronger setups receive more ambitious targets (3R) and weaker ones
    // get conservative targets (1R).  Confidence must be fully resolved
    // first so we don't set TP levels before knowing the setup quality.

    let confidence = Math.min(95, zone.confluenceScore);
    const reasons  = [...zone.reasons];

    // ── HTF alignment adjustment ──────────────────────────────────────────
    if (htfBias && htfBias !== "ranging") {
      const aligned =
        (htfBias === "bullish" && zone.side === "bullish") ||
        (htfBias === "bearish" && zone.side === "bearish");
      if (aligned) {
        confidence = Math.min(95, confidence + 8);
        reasons.push(`HTF ${htfBias} aligned`);
      } else {
        confidence = Math.max(0, confidence - 12);
        reasons.push(`Against HTF ${htfBias}`);
      }
    }

    // ── Zone freshness bonus ──────────────────────────────────────────────
    const touchCount = zone.touchCount ?? 0;
    if (touchCount === 0) {
      confidence = Math.min(95, confidence + 6);
      reasons.push("Fresh zone +6");
    }

    // ── Candle confirmation ───────────────────────────────────────────────
    if (opts.candles && opts.candles.length >= 2) {
      const conf = checkCandleConfirmation(opts.candles, zone);
      if (conf.confirmed) {
        confidence = Math.min(95, confidence + 12);
        reasons.push(`${conf.label!} +12`);
      } else {
        confidence = Math.max(0, confidence - 8);
        reasons.push("No confirmation −8");
      }
    }

    // ── MTF zone confluence ───────────────────────────────────────────────
    if (opts.mtfOverlapIds?.has(zone.id)) {
      confidence = Math.min(95, confidence + 20);
      reasons.push("MTF H4 Confluence +20");
    }

    // ── Distance-to-entry bonus ───────────────────────────────────────────
    const distanceBonus =
      distancePips < 20  ? 10 :
      distancePips < 50  ?  6 :
      distancePips < 100 ?  3 :
      distancePips < 150 ?  0 : -5;
    if (distanceBonus !== 0) {
      confidence = Math.min(95, Math.max(0, confidence + distanceBonus));
      if (distanceBonus > 0) reasons.push(`Near entry +${distanceBonus}`);
      else                   reasons.push("Far from entry −5");
    }

    // ── Liquidity sweep confirmation ──────────────────────────────────────
    if (opts.candles && opts.candles.length >= 12) {
      if (checkLiquiditySweep(opts.candles, zone)) {
        confidence = Math.min(95, confidence + 15);
        reasons.push("Liquidity Sweep +15");
      }
    }

    // ── Min-confidence floor ──────────────────────────────────────────────
    if (opts.minConfidence !== undefined && confidence < opts.minConfidence) continue;

    // ── Dynamic RR: derived from final confidence ─────────────────────────
    // Strong setup (≥85) → 3R  |  Solid (75–84) → 2R  |  Acceptable (<75) → 1R
    const dynTp1RR: number =
      confidence >= 85 ? 3 :
      confidence >= 75 ? 2 : 1;
    const dynTp2RR = dynTp1RR + 1;

    const tp1 = zone.side === "bullish" ? entry + risk * dynTp1RR : entry - risk * dynTp1RR;
    const tp2 = zone.side === "bullish" ? entry + risk * dynTp2RR : entry - risk * dynTp2RR;
    reasons.push(`RR ${dynTp1RR}`);

    results.push({
      id:                 `sig-${zone.id}`,
      symbol,
      direction:          zone.side === "bullish" ? "BUY" : "SELL",
      zone,
      entry:              Math.round(entry * 100000) / 100000,
      stopLoss:           Math.round(sl    * 100000) / 100000,
      takeProfit1:        Math.round(tp1   * 100000) / 100000,
      takeProfit2:        Math.round(tp2   * 100000) / 100000,
      riskReward:         dynTp1RR,
      confidence,
      pipDistanceToEntry: Math.round(distancePips),
      session:            zone.session,
      reasons,
    });
  }

  return results.sort((a, b) => b.confidence - a.confidence).slice(0, maxResults);
}

// ─────────────────────────────────────────
// BACKTESTING
// ─────────────────────────────────────────

export function backtestZones(
  zones:    Zone[],
  candles:  Candle[],
  targetRR = 2.0,
  slPct    = 0.002,
  symbol   = ""
): BacktestResult[] {
  const results: BacktestResult[] = [];

  const pipSize = symbol.toUpperCase().includes("JPY") ? 0.01 : 0.0001;
  const pipMul  = 1 / pipSize;

  for (const zone of zones) {
    const entry = zone.priceLevel;
    const sl    = zone.side === "bullish"
      ? entry * (1 - slPct)
      : entry * (1 + slPct);
    const risk  = Math.abs(entry - sl);
    const tp    = zone.side === "bullish"
      ? entry + risk * targetRR
      : entry - risk * targetRR;

    const afterIdx = candles.findIndex(c => c.timestamp > zone.startTime);
    if (afterIdx === -1) {
      results.push({ zoneId: zone.id, zoneType: zone.type, side: zone.side, triggered: false });
      continue;
    }

    const future = candles.slice(afterIdx);
    let triggered = false, triggerTime: number | undefined, triggerPrice: number | undefined;
    let outcome: BacktestResult["outcome"] = "open";
    let pipsGained = 0;

    for (const c of future) {
      if (!triggered) {
        const touched = zone.side === "bullish"
          ? c.low <= entry && c.high >= entry
          : c.high >= entry && c.low <= entry;
        if (touched) {
          triggered    = true;
          triggerTime  = c.timestamp;
          triggerPrice = entry;
        }
        continue;
      }

      if (zone.side === "bullish") {
        if (c.low <= sl)  { outcome = "loss"; pipsGained = Math.round((sl - entry) * pipMul); break; }
        if (c.high >= tp) { outcome = "win";  pipsGained = Math.round((tp - entry) * pipMul); break; }
      } else {
        if (c.high >= sl) { outcome = "loss"; pipsGained = Math.round((entry - sl) * pipMul); break; }
        if (c.low <= tp)  { outcome = "win";  pipsGained = Math.round((entry - tp) * pipMul); break; }
      }
    }

    results.push({
      zoneId:      zone.id,
      zoneType:    zone.type,
      side:        zone.side,
      triggered,
      triggerTime,
      triggerPrice,
      outcome:     triggered ? outcome : undefined,
      rMultiple:   triggered && outcome === "win" ? targetRR : triggered && outcome === "loss" ? -1 : undefined,
      pipsGained:  triggered ? pipsGained : undefined,
    });
  }

  return results;
}

// ─────────────────────────────────────────
// PINESCRIPT EXPORT — TradingView v5
// ─────────────────────────────────────────

export function toPineScript(zones: Zone[], symbol = "SYMBOL"): string {
  const ts = new Date().toUTCString();
  const boxes = zones.map((z) => {
    const hi  = (z.priceHigh ?? z.priceLevel * 1.001).toFixed(5);
    const lo  = (z.priceLow  ?? z.priceLevel * 0.999).toFixed(5);
    const mid = ((Number(hi) + Number(lo)) / 2).toFixed(5);
    const col = z.side === "bullish"
      ? "color.new(color.teal,  80)"
      : "color.new(color.red,   80)";
    const brd = z.side === "bullish"
      ? "color.new(color.teal,  20)"
      : "color.new(color.red,   20)";
    const txt = z.side === "bullish"
      ? "color.teal"
      : "color.red";
    const label = `${z.type.toUpperCase()} ${Math.round(z.probability)}%`;
    return [
      `    box.new(bar_index - 60, ${hi}, bar_index + 5, ${lo}, bgcolor=${col}, border_color=${brd}, border_width=1)`,
      `    label.new(bar_index - 30, ${mid}, "${label}", style=label.style_none, textcolor=${txt}, size=size.tiny)`,
    ].join("\n");
  }).join("\n");

  return [
    `//@version=5`,
    `// ════════════════════════════════════════════════════════`,
    `// Zone Engine Export  |  ${symbol}  |  ${ts}`,
    `// Generated by Forex Zone Trader — github.com/your-repo`,
    `// ════════════════════════════════════════════════════════`,
    `indicator("Zone Engine — ${symbol}", overlay=true, max_boxes_count=500, max_labels_count=500)`,
    ``,
    `if barstate.islast`,
    boxes,
  ].join("\n");
}
