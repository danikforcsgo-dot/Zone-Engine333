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
// TRADING SIGNALS FROM ZONES
//
// The higher-timeframe read actively shapes the signal: aligned trades are
// boosted; counter-trend trades are either down-weighted or — when
// `requireHtfAlignment` is set — dropped entirely. Stop-loss / take-profit are
// volatility-aware when an ATR is supplied, otherwise they fall back to the
// legacy zone-range geometry.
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
  const slMult = opts.slAtrMult ?? 1.5;
  const tp1RR = opts.tp1RR ?? 2;
  const tp2RR = opts.tp2RR ?? 3;
  const maxDistance = opts.maxDistancePips ?? 200;
  const maxResults = opts.maxResults ?? 10;
  const results: TradingSignal[] = [];

  for (const zone of zones) {
    if (zone.mitigated) continue;

    // ── Hard multi-timeframe gate ───────────────────────────────────────
    // Drop trades fighting a decisive HTF bias before doing any risk math.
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

    // Risk distance: ATR-based when available, else legacy zone-range geometry.
    const risk = atr
      ? atr * slMult
      : Math.abs(entry - (zone.side === "bullish" ? lo - range * 0.5 : hi + range * 0.5));
    if (risk < 1e-8) continue;

    const sl  = zone.side === "bullish" ? entry - risk : entry + risk;
    const tp1 = zone.side === "bullish" ? entry + risk * tp1RR : entry - risk * tp1RR;
    const tp2 = zone.side === "bullish" ? entry + risk * tp2RR : entry - risk * tp2RR;
    const rr  = Math.abs(tp1 - entry) / risk;

    const distancePips = Math.abs(currentPrice - entry) / ps;
    if (distancePips > maxDistance) continue; // too far away

    let confidence = Math.min(95, Math.round(zone.confluenceScore * 0.7 + zone.probability * 0.3));
    const reasons  = [...zone.reasons];

    // Higher-timeframe alignment adjustment (applied when not hard-gated above)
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

    // Min-confidence floor (cut low-conviction noise)
    if (opts.minConfidence !== undefined && confidence < opts.minConfidence) continue;

    results.push({
      id:                 `sig-${zone.id}`,
      symbol,
      direction:          zone.side === "bullish" ? "BUY" : "SELL",
      zone,
      entry:              Math.round(entry * 100000) / 100000,
      stopLoss:           Math.round(sl    * 100000) / 100000,
      takeProfit1:        Math.round(tp1   * 100000) / 100000,
      takeProfit2:        Math.round(tp2   * 100000) / 100000,
      riskReward:         Math.round(rr * 10) / 10,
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

  // JPY pairs use a 0.01 pip size (others 0.0001), so the pip multiplier is
  // 1 / pipSize: 10000 for 4-decimal pairs, 100 for JPY pairs. Using a
  // hardcoded 10000 overstates JPY pip results by ~100x.
  // Pips are an ABSOLUTE price move over the pip size — (exit - entry) / pipSize.
  // A relative return ((exit - entry) / entry) distorts pairs not priced near
  // 1.0 (e.g. at USDJPY ~150 a 100-pip move reads as well under 1 pip).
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

    // Свечи ПОСЛЕ формирования зоны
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
      // Вход в зону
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

      // Проверка SL / TP после входа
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
