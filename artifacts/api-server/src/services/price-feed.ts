const PAIRS = ["EURUSD", "GBPUSD", "USDJPY", "USDCAD", "USDCHF", "AUDUSD", "NZDUSD"];
const YAHOO_SYMBOLS = PAIRS.map((p) => `${p}=X`).join(",");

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

let cookie = "";
let crumb = "";
let lastInitAt = 0;

async function initYahooAuth(): Promise<void> {
  if (Date.now() - lastInitAt < 60_000) return;
  lastInitAt = Date.now();

  const r1 = await fetch("https://fc.yahoo.com", {
    redirect: "manual",
    headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0 Safari/537.36" },
  });
  const rawCookie = r1.headers.get("set-cookie") ?? "";
  cookie = rawCookie.split(";")[0] ?? "";

  const r2 = await fetch("https://query1.finance.yahoo.com/v1/test/getcrumb", {
    headers: {
      "Cookie": cookie,
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0 Safari/537.36",
    },
  });
  crumb = await r2.text();
}

async function fetchPrices(): Promise<void> {
  try {
    if (!crumb) await initYahooAuth();

    const url =
      `https://query1.finance.yahoo.com/v7/finance/quote` +
      `?symbols=${YAHOO_SYMBOLS}&crumb=${encodeURIComponent(crumb)}` +
      `&fields=regularMarketPrice,regularMarketChangePercent&formatted=false&lang=en-US`;

    const resp = await fetch(url, {
      headers: {
        "Cookie": cookie,
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0 Safari/537.36",
        "Accept": "application/json",
        "Referer": "https://finance.yahoo.com",
      },
    });

    if (resp.status === 401 || resp.status === 403) {
      crumb = "";
      lastInitAt = 0;
      return;
    }

    if (!resp.ok) return;

    const data = (await resp.json()) as {
      quoteResponse?: { result?: Array<{ symbol: string; regularMarketPrice: number; regularMarketChangePercent: number }> };
    };
    const results = data?.quoteResponse?.result ?? [];

    for (const q of results) {
      const sym = q.symbol.replace("=X", "");
      if (!PAIRS.includes(sym)) continue;

      const prev = cache.get(sym);
      cache.set(sym, {
        symbol: sym,
        price: q.regularMarketPrice,
        prevPrice: prev?.price ?? q.regularMarketPrice,
        change: Math.round(q.regularMarketChangePercent * 100) / 100,
        updatedAt: Date.now(),
      });
    }
  } catch {
    // Keep existing cached values
  }
}

fetchPrices();
setInterval(fetchPrices, 5_000);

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
