import { Router } from "express";
import { getPriceEntry } from "../services/price-feed";

const router = Router();

const BASE_PAIRS = [
  { id: "eurusd",  symbol: "EURUSD", name: "Euro / US Dollar",              zoneCount: 3, signalCount: 1, category: "Major" as const, favorite: true  },
  { id: "gbpusd",  symbol: "GBPUSD", name: "British Pound / US Dollar",      zoneCount: 3, signalCount: 2, category: "Major" as const, favorite: true  },
  { id: "usdjpy",  symbol: "USDJPY", name: "US Dollar / Japanese Yen",       zoneCount: 2, signalCount: 1, category: "Major" as const, favorite: false },
  { id: "usdcad",  symbol: "USDCAD", name: "US Dollar / Canadian Dollar",    zoneCount: 1, signalCount: 1, category: "Major" as const, favorite: false },
  { id: "usdchf",  symbol: "USDCHF", name: "US Dollar / Swiss Franc",        zoneCount: 1, signalCount: 0, category: "Major" as const, favorite: false },
  { id: "audusd",  symbol: "AUDUSD", name: "Australian Dollar / US Dollar",  zoneCount: 2, signalCount: 1, category: "Major" as const, favorite: false },
  { id: "nzdusd",  symbol: "NZDUSD", name: "New Zealand Dollar / US Dollar", zoneCount: 1, signalCount: 0, category: "Minor" as const, favorite: false },
];

function getTrend(change: number): "Bullish" | "Bearish" | "Neutral" {
  if (change > 0.1) return "Bullish";
  if (change < -0.1) return "Bearish";
  return "Neutral";
}

router.get("/", (_req, res) => {
  const result = BASE_PAIRS.map((pair) => {
    const entry = getPriceEntry(pair.symbol);
    return {
      ...pair,
      price: entry.price,
      change: entry.change,
      trend: getTrend(entry.change),
      livePrice: entry.updatedAt > 0,
    };
  });
  res.json(result);
});

export default router;
