// ─────────────────────────────────────────────────────────────────────────
// PRICE FEED — live spot prices via Yahoo Finance v8 chart endpoint.
//
// Uses the same public /v8/finance/chart endpoint as candle-feed (no crumb /
// cookie auth required). Each pair is fetched with interval=1m & range=1d so
// we always get the most-recent tick as the last close in the series.
//
// Falls back to FALLBACK_PRICES only on the very first request if Yahoo is
// unreachable; subsequent calls keep the last known live value so a transient
// network hiccup never resets prices to stale constants.
// ─────────────────────────────────────────────────────────────────────────

import { logger } from "../lib/logger";
import { checkSignalOutcomes } from "./scan-store";

const PAIRS = ["EURUSD", "GBPUSD", "USDJPY", "USDCAD", "USDCHF", "AUDUSD", "NZDUSD"];

const FALLBACK_PRICES: Record<string, number> = {
  EURUSD: 1.08670,
  GBPUSD: 1.27327,
  USDJPY: 149.267,
  USDCAD: 1.36267,
  USDCHF: 0.89867,
  AUDUSD: 0.64549,
  NZDUSD: 0.60452,
};

export interface PriceEntry {
  symbol: string;
  price: number;
  prevPrice: number;
  change: number;
  updatedAt: number;
}

const cache = new Map<string, PriceEntry>(
  PAIRS.map((sym) => [
    sym,
    {
      symbol: sym,
      price: FALLBACK_PRICES[sym]!,
      prevPrice: FALLBACK_PRICES[sym]!,
      change: 0,
      updatedAt: 0,
    },
  ])
);

const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0 Safari/537.36";

interface YahooChartResponse {
  chart?: {
    result?: Array<{
      meta?: {
        regularMarketPrice?: number;
        previousClose?: number;
        chartPreviousClose?: number;
      };
      timestamp?: number[];
      indicators?: {
        quote?: Array<{
          close?: Array<number | null>;
        }>;
      };
    }>;
    error?: unknown;
  };
}

async function fetchSpotPrice(symbol: string): Promise<{ price: number; change: number } | null> {
  const yahooSymbol = `${symbol}=X`;
  const url =
    `https://query2.finance.yahoo.com/v8/finance/chart/${yahooSymbol}` +
    `?interval=1m&range=1d`;

  try {
    const resp = await fetch(url, {
      headers: {
        "User-Agent": USER_AGENT,
        Accept: "application/json",
      },
    });

    if (!resp.ok) {
      logger.warn({ symbol, status: resp.status }, "Price feed: Yahoo v8 non-OK");
      return null;
    }

    const data = (await resp.json()) as YahooChartResponse;
    const result = data?.chart?.result?.[0];
    if (!result) return null;

    // Prefer meta.regularMarketPrice (always present and always the live tick).
    const livePrice = result.meta?.regularMarketPrice;
    if (!livePrice || !Number.isFinite(livePrice) || livePrice <= 0) return null;

    // Previous close for daily change %.
    const prevClose =
      result.meta?.previousClose ??
      result.meta?.chartPreviousClose ??
      livePrice;

    const changePct =
      prevClose > 0
        ? Math.round(((livePrice - prevClose) / prevClose) * 10000) / 100
        : 0;

    return { price: livePrice, change: changePct };
  } catch (err) {
    logger.warn({ err, symbol }, "Price feed: Yahoo v8 fetch failed");
    return null;
  }
}

async function fetchAllPrices(): Promise<void> {
  await Promise.allSettled(
    PAIRS.map(async (sym) => {
      const result = await fetchSpotPrice(sym);
      if (!result) return;

      const prev = cache.get(sym);
      cache.set(sym, {
        symbol: sym,
        price: result.price,
        prevPrice: prev?.updatedAt ? prev.price : result.price,
        change: result.change,
        updatedAt: Date.now(),
      });
    })
  );

  // After prices update, check if any signals have hit their TP1 or SL.
  const prices = new Map(PAIRS.map((sym) => [sym, cache.get(sym)?.price ?? 0]));
  checkSignalOutcomes(prices);
}

// Initial fetch + refresh every 5 s.
fetchAllPrices();
setInterval(fetchAllPrices, 5_000);

export function getPriceEntry(symbol: string): PriceEntry {
  return (
    cache.get(symbol) ?? {
      symbol,
      price: FALLBACK_PRICES[symbol] ?? 0,
      prevPrice: FALLBACK_PRICES[symbol] ?? 0,
      change: 0,
      updatedAt: 0,
    }
  );
}

export function getAllPrices(): PriceEntry[] {
  return PAIRS.map((sym) => getPriceEntry(sym));
}

/** True once every pair has a live fetched price (updatedAt > 0). */
export function arePricesLive(): boolean {
  return PAIRS.every((sym) => (cache.get(sym)?.updatedAt ?? 0) > 0);
}
