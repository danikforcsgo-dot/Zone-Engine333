// ─────────────────────────────────────────
// ZONE DETECTORS — FVGs, order blocks, breaker blocks, liquidity zones
// plus the shared base-zone factory and price deduplication helper.
// ─────────────────────────────────────────

import type { Candle, MarketStructureResult, Zone } from "./zone-engine-types";

// ─────────────────────────────────────────
// CREATE BASE ZONE — один чистый объект-параметр
// ─────────────────────────────────────────

// Deterministic, content-addressed id derived from a zone's own immutable
// fields (type/side/price levels/startTime). The same underlying candle data
// always yields the same id, so zones are stable and cacheable run to run —
// no Date.now()/Math.random() drift. Two zones only collide when every field
// matches, in which case they are the same zone and deduplication merges them.
function deterministicZoneId(opts: {
  type:       Zone["type"];
  side:       Zone["side"];
  priceLevel: number;
  priceHigh?: number;
  priceLow?:  number;
  startTime:  number;
}): string {
  const key = [
    opts.type,
    opts.side,
    Math.round(opts.priceLevel * 1e5),
    Math.round((opts.priceHigh ?? opts.priceLevel) * 1e5),
    Math.round((opts.priceLow ?? opts.priceLevel) * 1e5),
    opts.startTime,
  ].join("|");
  let h = 0x811c9dc5; // FNV-1a, 32-bit
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `${opts.type}-${(h >>> 0).toString(36)}`;
}

export function createBaseZone(opts: {
  type:       Zone["type"];
  side:       Zone["side"];
  priceLevel: number;
  priceHigh?: number;
  priceLow?:  number;
  startTime:  number;
  reasons:    string[];
  strength?:  number;
}): Zone {
  const { type, side, priceLevel, priceHigh, priceLow, startTime, reasons, strength = 65 } = opts;
  return {
    id:             deterministicZoneId({ type, side, priceLevel, priceHigh, priceLow, startTime }),
    type, side, priceLevel, priceHigh, priceLow, strength,
    probability:    52,
    startTime,
    mitigated:      false,
    confluenceScore: 0,
    reasons,
  };
}

export interface DedupOptions {
  /** Max relative price gap below which two same-type/side zones are duplicates. */
  maxPriceRatio?: number;
  /** When set, two same-type/side zones whose startTime are within this many ms are also duplicates. */
  timeWindowMs?: number;
}

/**
 * Collapse redundant zones, keeping the strongest of each cluster. Two zones are
 * duplicates when they share side + type AND either:
 *   • their price levels are within `maxPriceRatio`, or
 *   • (when `timeWindowMs` is set) they are close in time AND within a looser
 *     price band — this catches the same structure detected from overlapping
 *     candle windows at slightly different mid-prices, without merging zones
 *     that merely happen to occur near in time but sit far apart in price.
 */
export function deduplicateZones(zones: Zone[], max: number, opts: DedupOptions = {}): Zone[] {
  const { maxPriceRatio = 0.002, timeWindowMs } = opts;
  const looseRatio = maxPriceRatio * 3;
  const out: Zone[] = [];
  const sorted = [...zones].sort((a, b) => b.strength - a.strength);
  for (const z of sorted) {
    const dup = out.some(f => {
      if (f.side !== z.side || f.type !== z.type) return false;
      const priceRatio = Math.abs(f.priceLevel - z.priceLevel) / z.priceLevel;
      const timeClose  = timeWindowMs !== undefined && Math.abs(f.startTime - z.startTime) <= timeWindowMs;
      return priceRatio < maxPriceRatio || (timeClose && priceRatio < looseRatio);
    });
    if (!dup) { out.push(z); if (out.length >= max) break; }
  }
  return out;
}

/** Spacing between candles (ms), used to derive time-based dedup windows. */
function candleStepMs(candles: Candle[]): number {
  return candles.length > 1 ? Math.abs(candles[1]!.timestamp - candles[0]!.timestamp) : 0;
}

// ─────────────────────────────────────────
// FVG
// ─────────────────────────────────────────

export function detectFVGs(candles: Candle[]): Zone[] {
  const zones: Zone[] = [];
  const recent60 = candles.slice(-60);
  const avgBody  = recent60.reduce((s, c) => s + Math.abs(c.close - c.open), 0) / recent60.length;

  for (let i = 2; i < candles.length; i++) {
    const prev = candles[i - 2]!;
    const curr = candles[i - 1]!;
    const next = candles[i]!;

    if (next.low > prev.high && (next.low - prev.high) > avgBody * 0.4) {
      const hi = next.low, lo = prev.high;
      zones.push(createBaseZone({ type: "fvg", side: "bullish", priceLevel: (hi + lo) / 2, priceHigh: hi, priceLow: lo, startTime: curr.timestamp, reasons: ["Bullish FVG"] }));
    }

    if (next.high < prev.low && (prev.low - next.high) > avgBody * 0.4) {
      const hi = prev.low, lo = next.high;
      zones.push(createBaseZone({ type: "fvg", side: "bearish", priceLevel: (hi + lo) / 2, priceHigh: hi, priceLow: lo, startTime: curr.timestamp, reasons: ["Bearish FVG"] }));
    }
  }

  return deduplicateZones(zones, 12, { timeWindowMs: candleStepMs(candles) * 2 });
}

// ─────────────────────────────────────────
// ORDER BLOCKS
// ─────────────────────────────────────────

export function detectOrderBlocks(candles: Candle[], structure: MarketStructureResult): Zone[] {
  const zones: Zone[] = [];

  for (const sl of structure.swingLows.slice(-8)) {
    const c  = candles[sl.index]!;
    const hi = Math.max(c.open, c.close);
    const lo = Math.min(c.open, c.close);
    const confirmed = candles.slice(sl.index + 1, sl.index + 6).some(nc => nc.close > c.high);
    if (!confirmed) continue;
    zones.push(createBaseZone({ type: "orderblock", side: "bullish", priceLevel: sl.price, priceHigh: hi, priceLow: lo, startTime: c.timestamp, reasons: ["Demand Order Block"], strength: 72 }));
  }

  for (const sh of structure.swingHighs.slice(-8)) {
    const c  = candles[sh.index]!;
    const hi = Math.max(c.open, c.close);
    const lo = Math.min(c.open, c.close);
    const confirmed = candles.slice(sh.index + 1, sh.index + 6).some(nc => nc.close < c.low);
    if (!confirmed) continue;
    zones.push(createBaseZone({ type: "orderblock", side: "bearish", priceLevel: sh.price, priceHigh: hi, priceLow: lo, startTime: c.timestamp, reasons: ["Supply Order Block"], strength: 72 }));
  }

  return deduplicateZones(zones, 10, { timeWindowMs: candleStepMs(candles) * 2 });
}

// ─────────────────────────────────────────
// BREAKER BLOCKS
// ─────────────────────────────────────────

export function detectBreakerBlocks(candles: Candle[], structure: MarketStructureResult): Zone[] {
  const zones: Zone[] = [];

  if (structure.chochLevels.length > 0) {
    const lastChoch = structure.chochLevels[structure.chochLevels.length - 1]!;
    const side = structure.structure === "bullish" ? "bearish" : "bullish";
    const tol  = lastChoch * 0.0015;
    // Anchor to the latest candle (the CHOCH forms at the live edge) instead of
    // Date.now(), so the zone's startTime — and the id/ageDays derived from it —
    // stay deterministic for the same candle series.
    const chochTime = candles.length > 0 ? candles[candles.length - 1]!.timestamp : 0;
    zones.push(createBaseZone({ type: "breaker", side, priceLevel: lastChoch, priceHigh: lastChoch + tol, priceLow: lastChoch - tol, startTime: chochTime, reasons: ["Breaker Block — CHOCH Level"], strength: 68 }));
  }

  // Sweep-and-flip breakers
  for (const sl of structure.swingLows.slice(-5)) {
    const c     = candles[sl.index]!;
    const swept = candles.slice(sl.index + 1, sl.index + 10).some(nc => nc.close < c.low);
    if (swept && structure.structure === "bearish") {
      const hi = Math.max(c.open, c.close);
      const lo = Math.min(c.open, c.close);
      zones.push(createBaseZone({ type: "breaker", side: "bearish", priceLevel: sl.price, priceHigh: hi, priceLow: lo, startTime: c.timestamp, reasons: ["Bearish Breaker — Swept Demand"], strength: 65 }));
    }
  }

  for (const sh of structure.swingHighs.slice(-5)) {
    const c     = candles[sh.index]!;
    const swept = candles.slice(sh.index + 1, sh.index + 10).some(nc => nc.close > c.high);
    if (swept && structure.structure === "bullish") {
      const hi = Math.max(c.open, c.close);
      const lo = Math.min(c.open, c.close);
      zones.push(createBaseZone({ type: "breaker", side: "bullish", priceLevel: sh.price, priceHigh: hi, priceLow: lo, startTime: c.timestamp, reasons: ["Bullish Breaker — Swept Supply"], strength: 65 }));
    }
  }

  return zones.slice(0, 5);
}

// ─────────────────────────────────────────
// LIQUIDITY ZONES — равные хаи / лои
// ─────────────────────────────────────────

export function detectLiquidityZones(candles: Candle[]): Zone[] {
  const zones: Zone[]   = [];
  const recent          = candles.slice(-60);
  const priceRange      = Math.max(...recent.map(c => c.high)) - Math.min(...recent.map(c => c.low));
  const tol             = priceRange * 0.002;

  // Группировка по уровням
  const highGroups: { price: number; count: number }[] = [];
  const lowGroups:  { price: number; count: number }[] = [];

  for (const c of recent) {
    const hg = highGroups.find(g => Math.abs(g.price - c.high) <= tol);
    if (hg) hg.count++; else highGroups.push({ price: c.high, count: 1 });

    const lg = lowGroups.find(g => Math.abs(g.price - c.low) <= tol);
    if (lg) lg.count++; else lowGroups.push({ price: c.low, count: 1 });
  }

  for (const g of highGroups.filter(g => g.count >= 2).sort((a, b) => b.count - a.count).slice(0, 3)) {
    zones.push(createBaseZone({ type: "liquidity", side: "bearish", priceLevel: g.price, priceHigh: g.price + tol, priceLow: g.price - tol, startTime: recent[0]!.timestamp, reasons: [`Equal Highs — ${g.count} touches`], strength: Math.min(85, 45 + g.count * 10) }));
  }

  for (const g of lowGroups.filter(g => g.count >= 2).sort((a, b) => b.count - a.count).slice(0, 3)) {
    zones.push(createBaseZone({ type: "liquidity", side: "bullish", priceLevel: g.price, priceHigh: g.price + tol, priceLow: g.price - tol, startTime: recent[0]!.timestamp, reasons: [`Equal Lows — ${g.count} touches`], strength: Math.min(85, 45 + g.count * 10) }));
  }

  return zones;
}
