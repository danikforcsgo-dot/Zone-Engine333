// ─────────────────────────────────────────
// MARKET STRUCTURE — swings, BOS/CHOCH, volume profile,
// premium/discount range, displacement, higher-timeframe bias
// ─────────────────────────────────────────

import type {
  Candle,
  Displacement,
  HTFBias,
  MarketStructure,
  MarketStructureResult,
  RangeAnalysis,
  SwingPoint,
  SwingPoints,
  Timeframe,
  VolumeProfile,
} from "./zone-engine-types";
import { generateDemoCandles } from "./zone-engine-candles";

// ─────────────────────────────────────────
// SWING POINTS — без slice(), O(n × k)
// ─────────────────────────────────────────

export function findSwingPoints(candles: Candle[], left = 5, right = 5): SwingPoints {
  const n = candles.length;
  const swingHighs: SwingPoint[] = [];
  const swingLows:  SwingPoint[] = [];

  for (let i = left; i < n - right; i++) {
    const pivot = candles[i]!;
    let isHigh = true, isLow = true;

    for (let j = i - left; j <= i + right; j++) {
      if (j === i) continue;
      const c = candles[j]!;
      if (c.high > pivot.high) { isHigh = false; }
      if (c.low  < pivot.low)  { isLow  = false; }
      if (!isHigh && !isLow)   break; // ранний выход
    }

    if (isHigh) swingHighs.push({ price: pivot.high, index: i, timestamp: pivot.timestamp });
    if (isLow)  swingLows.push ({ price: pivot.low,  index: i, timestamp: pivot.timestamp });
  }

  return { swingHighs, swingLows };
}

// ─────────────────────────────────────────
// MARKET STRUCTURE — BOS / CHOCH
// ─────────────────────────────────────────

export function detectMarketStructureWithBOSCHOCH(
  candles: Candle[],
  swings: SwingPoints
): MarketStructureResult {
  const { swingHighs, swingLows } = swings;
  const bosLevels:  number[] = [];
  const chochLevels: number[] = [];

  // Walk swing highs and swing lows in a single CHRONOLOGICAL pass so BOS
  // (break of structure → continuation) and CHOCH (change of character →
  // reversal) levels reflect the actual sequence of price action.
  //
  // The previous implementation walked all swing highs and then all swing lows
  // in two separate passes; because `lastLow` started at +Infinity the very
  // first swing low always flipped the running read to "bearish", so the final
  // `.structure` collapsed to "bearish" for essentially any series. Interleaving
  // by candle index removes that ordering bug.
  const events = [
    ...swingHighs.map(s => ({ kind: "high" as const, price: s.price, index: s.index })),
    ...swingLows.map (s => ({ kind: "low"  as const, price: s.price, index: s.index })),
  ].sort((a, b) => a.index - b.index);

  let running: MarketStructure = "ranging";
  let lastHigh = -Infinity, lastLow = Infinity;

  for (const ev of events) {
    if (ev.kind === "high") {
      // Seed the first reference high without treating it as a break.
      if (lastHigh === -Infinity) { lastHigh = ev.price; continue; }
      if (ev.price > lastHigh) {
        bosLevels.push(ev.price);
        if (running === "bearish") chochLevels.push(ev.price); // reversal up
        running  = "bullish";
        lastHigh = ev.price;
      }
    } else {
      // Seed the first reference low without treating it as a break.
      if (lastLow === Infinity) { lastLow = ev.price; continue; }
      if (ev.price < lastLow) {
        bosLevels.push(ev.price);
        if (running === "bullish") chochLevels.push(ev.price); // reversal down
        running = "bearish";
        lastLow = ev.price;
      }
    }
  }

  // The authoritative trend label uses classifyTrend (compares the last two
  // confirmed swings of each kind), which is order-independent and not skewed
  // by the BOS/CHOCH walk above. This is the value consumed by zone enrichment,
  // liquidity/breaker detection, and per-zone structure scoring.
  const structure = classifyTrend(candles);

  return {
    structure,
    bosLevels:   [...new Set(bosLevels)].sort((a, b) => b - a).slice(0, 10),
    chochLevels: [...new Set(chochLevels)].slice(-5),
    swingHighs,
    swingLows,
  };
}

// ─────────────────────────────────────────
// VOLUME PROFILE — настоящий гистограмм (50 бакетов)
// ─────────────────────────────────────────

export function calculateVolumeProfile(candles: Candle[]): VolumeProfile {
  const lo      = Math.min(...candles.map(c => c.low));
  const hi      = Math.max(...candles.map(c => c.high));
  const range   = hi - lo;
  const BINS    = 50;
  const binSz   = range / BINS;
  const vol     = new Float64Array(BINS);

  for (const c of candles) {
    const v   = c.volume ?? Math.abs(c.close - c.open) * 1000;
    const mid = (c.high + c.low) / 2;
    const idx = Math.min(BINS - 1, Math.floor((mid - lo) / binSz));
    vol[idx] += v;
  }

  const maxVol = Math.max(...vol);
  const pocIdx = Array.from(vol).indexOf(maxVol);
  const poc    = lo + (pocIdx + 0.5) * binSz;

  // VAH / VAL — 70% объёма от POC
  const totalVol = Array.from(vol).reduce((s, v) => s + v, 0);
  const target   = totalVol * 0.70;
  let acc = 0, upper = pocIdx, lower = pocIdx;

  while (acc < target && (upper < BINS - 1 || lower > 0)) {
    const upV   = upper < BINS - 1 ? vol[upper + 1]! : 0;
    const downV = lower > 0        ? vol[lower - 1]! : 0;
    if (upper >= BINS - 1 || (lower > 0 && downV > upV)) { lower--; acc += downV; }
    else { upper++; acc += upV; }
  }

  const vah = lo + (upper + 1) * binSz;
  const val = lo + lower * binSz;

  const hvnThreshold = maxVol * 0.65;
  const highVolumeNodes = Array.from(vol)
    .map((v, i) => ({ v, price: lo + (i + 0.5) * binSz }))
    .filter(b => b.v >= hvnThreshold && Math.abs(b.price - poc) > binSz * 2)
    .map(b => b.price)
    .slice(0, 4);

  return { poc, vah, val, highVolumeNodes };
}

// ─────────────────────────────────────────
// PREMIUM / DISCOUNT / EQUILIBRIUM
// ─────────────────────────────────────────

export function analyzeRange(candles: Candle[], lookback = 100): RangeAnalysis {
  const recent = candles.slice(-lookback);
  const rangeHigh = Math.max(...recent.map(c => c.high));
  const rangeLow  = Math.min(...recent.map(c => c.low));
  const span      = rangeHigh - rangeLow;
  const eq        = rangeLow + span * 0.5;

  const lastClose = recent[recent.length - 1]!.close;
  const relPos    = (lastClose - rangeLow) / span;

  let currentBias: RangeAnalysis["currentBias"];
  if (relPos > 0.618)      currentBias = "premium";
  else if (relPos < 0.382) currentBias = "discount";
  else                     currentBias = "equilibrium";

  return {
    rangeHigh,
    rangeLow,
    equilibrium:     eq,
    premiumTop:      rangeHigh,
    premiumBottom:   eq,
    discountTop:     eq,
    discountBottom:  rangeLow,
    currentBias,
  };
}

// ─────────────────────────────────────────
// DISPLACEMENT
// ─────────────────────────────────────────

export function detectDisplacement(candles: Candle[], multiplier = 3): Displacement[] {
  const recent   = candles.slice(-80);
  const avgBody  = recent.reduce((s, c) => s + Math.abs(c.close - c.open), 0) / recent.length;
  const threshold = avgBody * multiplier;
  const result: Displacement[] = [];

  for (let i = 0; i < recent.length; i++) {
    const c    = recent[i]!;
    const body = Math.abs(c.close - c.open);
    if (body > threshold) {
      result.push({
        direction: c.close > c.open ? "bullish" : "bearish",
        magnitude: body / avgBody,
        candleIndex: i,
        timestamp: c.timestamp,
      });
    }
  }

  return result.slice(-5);
}

// ─────────────────────────────────────────
// HIGHER TIMEFRAME BIAS
//
// Anchors the synthetic D1/H4/H1 candles to the live price (when provided)
// so the higher-timeframe read is consistent with the M15 zones, instead of
// drifting off the static base price.
// ─────────────────────────────────────────

export function getHTFBias(symbol: string, currentPrice?: number): HTFBias {
  const anchor = currentPrice && currentPrice > 0 ? currentPrice : undefined;

  const getStructure = (tf: Timeframe): MarketStructure => {
    const count   = tf === "D1" ? 200 : tf === "H4" ? 150 : 120;
    return classifyTrend(generateDemoCandles(symbol, count, anchor, tf));
  };

  return voteHTFBias(getStructure("D1"), getStructure("H4"), getStructure("H1"));
}

/**
 * Higher-timeframe bias from *already-fetched* candle sets (real or demo).
 * Lets the scanner anchor the HTF read to real D1/H4/H1 OHLC instead of the
 * synthetic series used by getHTFBias.
 */
export function getHTFBiasFromCandles(d1: Candle[], h4: Candle[], h1: Candle[]): HTFBias {
  return voteHTFBias(classifyTrend(d1), classifyTrend(h4), classifyTrend(h1));
}

/**
 * Classic ICT/Dow market-structure trend read from the swing-point sequence:
 *   - higher high **and** higher low  → bullish
 *   - lower high  **and** lower low   → bearish
 *   - anything else (or too few swings/candles) → ranging
 *
 * This is the trend classifier used for higher-timeframe bias. It is deliberate
 * that it does NOT reuse detectMarketStructureWithBOSCHOCH: that function walks
 * all swing highs and then all swing lows in two separate passes (for BOS/CHOCH
 * level extraction), which makes its `.structure` collapse to "bearish" for any
 * series that has both a swing high and a swing low. Comparing the last two
 * confirmed swings of each kind is the correct, order-independent trend read.
 */
export function classifyTrend(candles: Candle[]): MarketStructure {
  if (candles.length < 20) return "ranging";
  const { swingHighs, swingLows } = findSwingPoints(candles);
  if (swingHighs.length < 2 || swingLows.length < 2) return "ranging";

  const [prevHigh, lastHigh] = swingHighs.slice(-2) as [SwingPoint, SwingPoint];
  const [prevLow,  lastLow]  = swingLows.slice(-2)  as [SwingPoint, SwingPoint];

  const higherHigh = lastHigh.price > prevHigh.price;
  const higherLow  = lastLow.price  > prevLow.price;
  const lowerHigh  = lastHigh.price < prevHigh.price;
  const lowerLow   = lastLow.price  < prevLow.price;

  if (higherHigh && higherLow) return "bullish";
  if (lowerHigh && lowerLow)   return "bearish";
  return "ranging";
}

function voteHTFBias(d1: MarketStructure, h4: MarketStructure, h1: MarketStructure): HTFBias {
  const votes     = [d1, h4, h1];
  const bullCount = votes.filter(v => v === "bullish").length;
  const bearCount = votes.filter(v => v === "bearish").length;

  const bias: MarketStructure =
    bullCount > bearCount ? "bullish" :
    bearCount > bullCount ? "bearish" : "ranging";

  const confidence = Math.round((Math.max(bullCount, bearCount) / 3) * 100);

  return { d1, h4, h1, bias, confidence };
}

// ─────────────────────────────────────────
// ATR — average true range (volatility)
// ─────────────────────────────────────────

/**
 * Wilder true-range average over the last `period` bars. Returns 0 when there
 * is not enough data, so callers can treat 0 as "no ATR available".
 */
export function calculateATR(candles: Candle[], period = 14): number {
  if (candles.length < 2) return 0;
  const trs: number[] = [];
  for (let i = 1; i < candles.length; i++) {
    const c = candles[i]!;
    const p = candles[i - 1]!;
    const tr = Math.max(
      c.high - c.low,
      Math.abs(c.high - p.close),
      Math.abs(c.low - p.close),
    );
    if (Number.isFinite(tr)) trs.push(tr);
  }
  if (trs.length === 0) return 0;
  const slice = trs.slice(-Math.max(1, period));
  return slice.reduce((s, v) => s + v, 0) / slice.length;
}
