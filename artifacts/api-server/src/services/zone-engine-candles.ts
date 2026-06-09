// ─────────────────────────────────────────
// DEMO CANDLE GENERATOR
// ─────────────────────────────────────────

import type { Candle, Timeframe } from "./zone-engine-types";

const BASE_PRICES: Record<string, number> = {
  EURUSD: 1.0867, GBPUSD: 1.2733, USDJPY: 149.267,
  USDCAD: 1.3627, USDCHF: 0.8987, AUDUSD: 0.6455,
  NZDUSD: 0.6045, EURGBP: 0.8535, AUDJPY: 96.35,
  GBPJPY: 190.10, EURJPY: 162.20, CADJPY: 109.55,
  XAUUSD: 2348.0, XAGUSD: 27.45,  BTCUSD: 67200.0, ETHUSD: 3520.0,
};

const TF_INTERVAL_MS: Record<string, number> = {
  M1: 60_000, M5: 300_000, M15: 900_000,
  H1: 3_600_000, H4: 14_400_000, D1: 86_400_000,
};

// mulberry32: tiny, fast, deterministic PRNG. Returns a function that yields
// the next float in [0, 1) from the given 32-bit seed.
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function generateDemoCandles(
  symbol   = "EURUSD",
  count    = 150,
  overrideBasePrice?: number,
  timeframe: Timeframe = "H4",
  seed?: number
): Candle[] {
  const rand = seed === undefined ? Math.random : mulberry32(seed);
  const sym = symbol.toUpperCase();
  const base =
    overrideBasePrice ??
    BASE_PRICES[sym] ??
    (sym.includes("JPY") ? 140 : sym.includes("BTC") ? 67000 : sym.includes("XAU") ? 2348 : 1.085);

  const intervalMs = TF_INTERVAL_MS[timeframe] ?? 14_400_000;
  const tfScale    = Math.sqrt(intervalMs / 14_400_000);
  const volatility = base * 0.002 * tfScale;

  // When a seed is supplied, anchor the series to a fixed (seed-derived) epoch so
  // the candle timestamps — and therefore the zone-engine cache key, which is
  // keyed on the last candle's timestamp — are fully reproducible run to run.
  // Different seeds get distinct anchors so their cache entries never collide.
  // Unseeded callers keep the original wall-clock anchor (Date.now()).
  const DETERMINISTIC_EPOCH = 1_700_000_000_000; // 2023-11-14T22:13:20Z
  const endTime =
    seed === undefined
      ? Date.now()
      : DETERMINISTIC_EPOCH + seed * count * intervalMs;

  const candles: Candle[] = [];
  let price     = base;
  let timestamp = endTime - count * intervalMs;
  let trend     = 0;

  for (let i = 0; i < count; i++) {
    if (i % 20 === 0) trend = (rand() - 0.5) * 0.4;
    const open  = price;
    const chg   = (rand() - 0.5) * volatility * 2 + trend * volatility;
    const close = open + chg;
    const high  = Math.max(open, close) + rand() * volatility * 0.5;
    const low   = Math.min(open, close) - rand() * volatility * 0.5;

    candles.push({
      timestamp,
      open:   Math.round(open  * 100000) / 100000,
      high:   Math.round(high  * 100000) / 100000,
      low:    Math.round(low   * 100000) / 100000,
      close:  Math.round(close * 100000) / 100000,
      volume: Math.round(1000 + rand() * 5000),
    });

    price     = close;
    timestamp += intervalMs;
  }

  return candles;
}
