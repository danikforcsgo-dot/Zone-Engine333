// ─────────────────────────────────────────────────────────────────────────
// CANDLE FEED — hybrid real / demo OHLC source.
//
// Fetches real candles from Yahoo's v8 chart endpoint (public, no crumb auth)
// and falls back to the synthetic demo generator when the network/data is
// unavailable. Real candles are cached per symbol+timeframe for a short TTL so
// the scanner can call this for many pairs without hammering Yahoo.
//
// Yahoo does not expose a native 4-hour interval, so H4 is aggregated from H1.
// ─────────────────────────────────────────────────────────────────────────

import type { Candle, Timeframe } from "./zone-engine-types";
import { generateDemoCandles } from "./zone-engine-candles";
import { config } from "../config";
import { logger } from "../lib/logger";

export type CandleSource = "real" | "demo";

export interface CandleResult {
  candles: Candle[];
  source: CandleSource;
}

// Yahoo interval + range per timeframe. M15 caps at 60d, 60m at 730d.
const YAHOO_PARAMS: Partial<Record<Timeframe, { interval: string; range: string }>> = {
  M15: { interval: "15m", range: "60d" },
  H1: { interval: "60m", range: "730d" },
  D1: { interval: "1d", range: "2y" },
};

const MIN_CANDLES = 80; // engine requires >= 80; below this we fall back to demo.
const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0 Safari/537.36";

interface CacheEntry {
  candles: Candle[];
  at: number;
}
const cache = new Map<string, CacheEntry>();

function toYahooSymbol(symbol: string): string {
  return `${symbol.toUpperCase()}=X`;
}

interface YahooChartResponse {
  chart?: {
    result?: Array<{
      timestamp?: number[];
      indicators?: {
        quote?: Array<{
          open?: Array<number | null>;
          high?: Array<number | null>;
          low?: Array<number | null>;
          close?: Array<number | null>;
          volume?: Array<number | null>;
        }>;
      };
    }>;
  };
}

async function fetchYahooChart(
  symbol: string,
  interval: string,
  range: string,
): Promise<Candle[] | null> {
  const url =
    `https://query1.finance.yahoo.com/v8/finance/chart/${toYahooSymbol(symbol)}` +
    `?interval=${interval}&range=${range}`;
  try {
    const resp = await fetch(url, {
      headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
    });
    if (!resp.ok) {
      logger.warn(
        { symbol, interval, status: resp.status },
        "Candle feed: Yahoo chart returned non-OK status",
      );
      return null;
    }

    const data = (await resp.json()) as YahooChartResponse;
    const result = data?.chart?.result?.[0];
    const ts = result?.timestamp;
    const q = result?.indicators?.quote?.[0];
    if (!ts || !q) {
      logger.warn(
        { symbol, interval },
        "Candle feed: Yahoo chart payload missing timestamp/quote data",
      );
      return null;
    }

    const candles: Candle[] = [];
    for (let i = 0; i < ts.length; i++) {
      const o = q.open?.[i];
      const h = q.high?.[i];
      const l = q.low?.[i];
      const c = q.close?.[i];
      if (
        o == null || h == null || l == null || c == null ||
        !Number.isFinite(o) || !Number.isFinite(h) ||
        !Number.isFinite(l) || !Number.isFinite(c)
      ) {
        continue; // Yahoo emits nulls for gaps — skip them.
      }
      candles.push({
        timestamp: ts[i]! * 1000,
        open: o,
        high: h,
        low: l,
        close: c,
        volume: Number.isFinite(q.volume?.[i]) ? (q.volume![i] as number) : 0,
      });
    }
    return candles.length ? candles : null;
  } catch (err) {
    logger.warn({ err, symbol, interval }, "Candle feed: Yahoo chart fetch failed");
    return null;
  }
}

/** Aggregate finer candles into coarser ones (e.g. H1 → H4 with factor 4). */
function aggregate(candles: Candle[], factor: number): Candle[] {
  const out: Candle[] = [];
  for (let end = candles.length; end > 0; end -= factor) {
    const start = Math.max(0, end - factor);
    const grp = candles.slice(start, end);
    if (grp.length === 0) continue;
    out.push({
      timestamp: grp[0]!.timestamp,
      open: grp[0]!.open,
      high: Math.max(...grp.map((c) => c.high)),
      low: Math.min(...grp.map((c) => c.low)),
      close: grp[grp.length - 1]!.close,
      volume: grp.reduce((s, c) => s + (c.volume ?? 0), 0),
    });
  }
  return out.reverse();
}

async function fetchReal(symbol: string, tf: Timeframe): Promise<Candle[] | null> {
  if (tf === "H4") {
    const h1 = await fetchYahooChart(symbol, "60m", "730d");
    return h1 ? aggregate(h1, 4) : null;
  }
  const params = YAHOO_PARAMS[tf];
  if (!params) return null;
  return fetchYahooChart(symbol, params.interval, params.range);
}

/**
 * Return up to `count` candles for a symbol/timeframe. Prefers real Yahoo data
 * (cached for config.REAL_DATA_TTL_MS); falls back to demo candles anchored to
 * `anchorPrice` (the live spot price) when real data is unavailable.
 */
export async function getCandles(
  symbol: string,
  tf: Timeframe,
  count: number,
  anchorPrice?: number,
): Promise<CandleResult> {
  if (config.USE_REAL_DATA) {
    const key = `${symbol}:${tf}`;
    const cached = cache.get(key);
    if (cached && Date.now() - cached.at < config.REAL_DATA_TTL_MS) {
      return { candles: cached.candles.slice(-count), source: "real" };
    }
    const real = await fetchReal(symbol, tf);
    if (real && real.length >= MIN_CANDLES) {
      cache.set(key, { candles: real, at: Date.now() });
      return { candles: real.slice(-count), source: "real" };
    }
    logger.warn(
      { symbol, tf, got: real?.length ?? 0, need: MIN_CANDLES },
      "Candle feed: falling back to demo candles (real data unavailable)",
    );
  }

  const anchor = anchorPrice && anchorPrice > 0 ? anchorPrice : undefined;
  return {
    candles: generateDemoCandles(symbol, count, anchor, tf),
    source: "demo",
  };
}
