// ─────────────────────────────────────────────────────────────────────────
// ZONE ENGINE — public facade
//
// The implementation is split across focused modules:
//   • zone-engine-types   — shared interfaces and type aliases
//   • zone-engine-candles — demo OHLC candle generation
//   • market-structure    — swings, BOS/CHOCH, volume profile, range, HTF bias
//   • zone-detectors      — FVG / order block / breaker / liquidity detection
//   • enrichment          — session/kill-zone context, confluence, mitigation
//   • signals             — trade signals, backtesting, PineScript export
//
// This file orchestrates them (calculateZones) and re-exposes everything via
// the `ZoneEngine` static class so existing callers keep working unchanged.
// ─────────────────────────────────────────────────────────────────────────

import type {
  Candle,
  Displacement,
  HTFBias,
  KillZoneInfo,
  MarketStructure,
  RangeAnalysis,
  SessionInfo,
  Timeframe,
  TradingSignal,
  VolumeProfile,
  Zone,
} from "./zone-engine-types";

import { generateDemoCandles } from "./zone-engine-candles";
import { config } from "../config";
import {
  analyzeRange,
  calculateATR,
  calculateVolumeProfile,
  detectDisplacement,
  detectMarketStructureWithBOSCHOCH,
  findSwingPoints,
  getHTFBias,
  getHTFBiasFromCandles,
} from "./market-structure";
import {
  detectBreakerBlocks,
  detectFVGs,
  detectLiquidityZones,
  detectOrderBlocks,
} from "./zone-detectors";
import {
  enrichZoneAndCheckMitigation,
  filterSignificantZones,
  getActiveKillZones,
  getCurrentSession,
  getKillZones,
} from "./enrichment";
import { backtestZones, generateTradingSignals, toPineScript } from "./signals";
import type { SignalOptions } from "./signals";

// ─────────────────────────────────────────
// MTF ZONE OVERLAP DETECTION
//
// Returns the set of IDs from `fineZones` (e.g. M15) whose price range
// overlaps at least one same-side zone in `coarseZones` (e.g. H4).
// Used to award a +20 confidence bonus when an M15 zone is confirmed by an H4
// zone in the same price area.
// ─────────────────────────────────────────

export function findMTFZoneOverlaps(fineZones: Zone[], coarseZones: Zone[]): Set<string> {
  const overlapping = new Set<string>();

  for (const fine of fineZones) {
    const fHi = fine.priceHigh ?? fine.priceLevel * 1.001;
    const fLo = fine.priceLow  ?? fine.priceLevel * 0.999;

    for (const coarse of coarseZones) {
      if (fine.side !== coarse.side) continue;          // opposite bias = not confluent

      const cHi = coarse.priceHigh ?? coarse.priceLevel * 1.001;
      const cLo = coarse.priceLow  ?? coarse.priceLevel * 0.999;

      // Standard interval-overlap test: two ranges overlap iff neither is
      // entirely above or below the other.
      if (fLo <= cHi && fHi >= cLo) {
        overlapping.add(fine.id);
        break; // one match is enough
      }
    }
  }

  return overlapping;
}

// Re-export all shared types so existing `import { type X } from "./zone-engine"` keeps working.
export type {
  BacktestResult,
  Candle,
  Displacement,
  HTFBias,
  KillZoneInfo,
  MarketStructure,
  MarketStructureResult,
  RangeAnalysis,
  SessionInfo,
  SwingPoint,
  SwingPoints,
  Timeframe,
  TradingSignal,
  VolumeProfile,
  Zone,
} from "./zone-engine-types";

// ─────────────────────────────────────────
// ZONE ENGINE
// ─────────────────────────────────────────

/**
 * Cheap, order-sensitive content hash (FNV-1a, 32-bit) over the candle OHLCV
 * values. Two distinct candle series will produce different hashes even when
 * they share the same first/last timestamps, so they can never collide on the
 * calculation cache key.
 */
export function hashCandles(candles: Candle[]): string {
  let h = 0x811c9dc5; // FNV offset basis
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i]!;
    // Mix each numeric field; rounding keeps floating-point representation stable.
    const fields = [c.open, c.high, c.low, c.close, c.volume ?? 0];
    for (let f = 0; f < fields.length; f++) {
      let v = Math.round(fields[f]! * 1e5) | 0;
      // Fold the 32-bit integer into the hash one byte at a time.
      for (let b = 0; b < 4; b++) {
        h ^= v & 0xff;
        h = Math.imul(h, 0x01000193); // FNV prime
        v >>>= 8;
      }
    }
  }
  return (h >>> 0).toString(36);
}

export class ZoneEngine {
  // ── In-memory calculation cache ─────────
  private static readonly _cache = new Map<string, { zones: Zone[]; at: number }>();
  private static readonly CACHE_TTL_MS = 30_000;
  private static readonly MAX_CACHE_ENTRIES = 200;

  // ─────────────────────────────────────────
  // MAIN ENTRY POINT
  // ─────────────────────────────────────────

  static calculateZones(symbol: string, candles: Candle[], timeframe: Timeframe = "H4"): Zone[] {
    if (candles.length < 80) throw new Error("Minimum 80 candles required");

    const sorted = [...candles].sort((a, b) => a.timestamp - b.timestamp);

    // Cache key includes a content hash of the candles, not just the last
    // timestamp. Demo candle timestamps come from Date.now(), so two distinct
    // series generated within the same millisecond would otherwise collide on
    // the key and a later call would silently get the earlier series' zones.
    const cacheKey = `${symbol}:${timeframe}:${sorted.length}:${sorted[0]!.timestamp}:${sorted[sorted.length - 1]!.timestamp}:${hashCandles(sorted)}`;
    const cached = this._cache.get(cacheKey);
    if (cached && Date.now() - cached.at < this.CACHE_TTL_MS) return cached.zones;

    const session   = getCurrentSession();
    const activeKZs  = getActiveKillZones();

    // 1. Swing points (оптимизированный, без slice)
    const swings    = findSwingPoints(sorted);

    // 2. Рыночная структура
    const structure = detectMarketStructureWithBOSCHOCH(sorted, swings);

    // 3. Volume profile (настоящий гистограмм-based)
    const vp        = calculateVolumeProfile(sorted);

    // 4. Зоны
    let zones: Zone[] = [
      ...detectFVGs(sorted),
      ...detectOrderBlocks(sorted, structure),
      ...detectBreakerBlocks(sorted, structure),
      ...detectLiquidityZones(sorted),
    ];

    // 4b. ATR (volatility) filter — drop FVG/order-block zones that are too thin
    // (noise) or absurdly wide relative to current volatility. Level-based zones
    // (breaker/liquidity) have no meaningful height, so they are exempt.
    const atr = calculateATR(sorted, config.ATR_PERIOD);
    if (atr > 0) {
      const minSize = atr * config.ATR_MIN_ZONE_MULT;
      const maxSize = atr * config.ATR_MAX_ZONE_MULT;
      zones = zones.filter(z => {
        if (z.type !== "fvg" && z.type !== "orderblock") return true;
        if (z.priceHigh === undefined || z.priceLow === undefined) return true;
        const size = Math.abs(z.priceHigh - z.priceLow);
        return size >= minSize && size <= maxSize;
      });
    }

    // 5. Обогащение + глобальный mitigation check
    zones = zones.map(z =>
      enrichZoneAndCheckMitigation(z, sorted, structure, vp, session, activeKZs)
    );

    // 6. Фильтрация и лимит (configurable confluence floor)
    const result = filterSignificantZones(zones, config.CONFLUENCE_MIN);

    // Сохранить в кэш, затем подчистить (протухшие + жёсткий лимит размера)
    this._cache.set(cacheKey, { zones: result, at: Date.now() });
    this.pruneCache();

    return result;
  }

  /**
   * Keep the cache bounded: drop expired entries first, then evict oldest-first
   * (Map preserves insertion order) until under the hard size cap.
   */
  private static pruneCache(): void {
    const now = Date.now();
    for (const [key, value] of this._cache) {
      if (now - value.at >= this.CACHE_TTL_MS) this._cache.delete(key);
    }
    while (this._cache.size > this.MAX_CACHE_ENTRIES) {
      const oldestKey = this._cache.keys().next().value;
      if (oldestKey === undefined) break;
      this._cache.delete(oldestKey);
    }
  }

  // ── Market structure & context ──────────
  static calculateVolumeProfile(candles: Candle[]): VolumeProfile {
    return calculateVolumeProfile(candles);
  }

  static analyzeRange(candles: Candle[], lookback = 100): RangeAnalysis {
    return analyzeRange(candles, lookback);
  }

  static detectDisplacement(candles: Candle[], multiplier = 3): Displacement[] {
    return detectDisplacement(candles, multiplier);
  }

  static getHTFBias(symbol: string, currentPrice?: number): HTFBias {
    return getHTFBias(symbol, currentPrice);
  }

  /** HTF bias computed from already-fetched (real or demo) D1/H4/H1 candles. */
  static getHTFBiasFromCandles(d1: Candle[], h4: Candle[], h1: Candle[]): HTFBias {
    return getHTFBiasFromCandles(d1, h4, h1);
  }

  /** Average true range over the last `period` bars (volatility). */
  static calculateATR(candles: Candle[], period = config.ATR_PERIOD): number {
    return calculateATR(candles, period);
  }

  // ── Signals / backtest / export ─────────
  static generateTradingSignals(
    symbol: string,
    zones: Zone[],
    currentPrice: number,
    pipSize = 0.0001,
    htfBias?: MarketStructure,
    opts: SignalOptions = {}
  ): TradingSignal[] {
    return generateTradingSignals(symbol, zones, currentPrice, pipSize, htfBias, opts);
  }

  static backtestZones(zones: Zone[], candles: Candle[], targetRR = 2.0, slPct = 0.002, symbol = "") {
    return backtestZones(zones, candles, targetRR, slPct, symbol);
  }

  static toPineScript(zones: Zone[], symbol = "SYMBOL"): string {
    return toPineScript(zones, symbol);
  }

  // ── Session / kill zone helpers ─────────
  static getCurrentSession(): SessionInfo {
    return getCurrentSession();
  }

  static getActiveKillZones(): string[] {
    return getActiveKillZones();
  }

  static getKillZones(): KillZoneInfo[] {
    return getKillZones();
  }

  // ── MTF overlap ─────────────────────────
  /**
   * Returns the set of IDs from `fineZones` (e.g. M15) whose price range
   * overlaps at least one same-side zone in `coarseZones` (e.g. H4).
   */
  static findMTFZoneOverlaps(fineZones: Zone[], coarseZones: Zone[]): Set<string> {
    return findMTFZoneOverlaps(fineZones, coarseZones);
  }

  // ── Demo candle generator ───────────────
  static generateDemoCandles(
    symbol = "EURUSD",
    count = 150,
    overrideBasePrice?: number,
    timeframe: Timeframe = "H4",
    seed?: number
  ): Candle[] {
    return generateDemoCandles(symbol, count, overrideBasePrice, timeframe, seed);
  }
}

export const zoneEngine = ZoneEngine;
export default ZoneEngine;
