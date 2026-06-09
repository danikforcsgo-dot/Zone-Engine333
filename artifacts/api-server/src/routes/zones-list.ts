import { Router } from "express";
import ZoneEngine, { hashCandles, type Timeframe } from "../services/zone-engine";
import { config } from "../config";

const router = Router();

const PAIRS = ["EURUSD", "GBPUSD", "USDJPY", "USDCAD", "USDCHF", "AUDUSD", "NZDUSD"];
const TIMEFRAMES: Timeframe[] = ["M15", "D1"];

const TF_CANDLE_COUNT: Record<string, number> = {
  M15: 500,
  H4:  150,
  D1:  200,
};

const CACHE_TTL_MS = config.ZONE_LIST_CACHE_TTL_MS;

// Default backtest assumptions: 2:1 reward-to-risk target and a 0.2% stop-loss.
// Traders can override these per request via the targetRR / slPct query params.
const DEFAULT_TARGET_RR = config.BACKTEST_DEFAULT_TARGET_RR;
const DEFAULT_SL_PCT = config.BACKTEST_DEFAULT_SL_PCT;

const TARGET_RR_MIN = config.BACKTEST_TARGET_RR_MIN;
const TARGET_RR_MAX = config.BACKTEST_TARGET_RR_MAX;
const SL_PCT_MIN = config.BACKTEST_SL_PCT_MIN;
const SL_PCT_MAX = config.BACKTEST_SL_PCT_MAX;

// Cap the number of distinct (targetRR, slPct) combinations we keep cached so a
// flood of unique params can't grow memory without bound.
const MAX_CACHE_ENTRIES = config.ZONE_LIST_MAX_CACHE_ENTRIES;

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

interface BacktestParams {
  targetRR: number;
  slPct: number;
}

// Parse + clamp the targetRR / slPct query params, falling back to the defaults
// when absent or invalid. Returns rounded values so the cache key is stable.
function parseParams(query: Record<string, unknown>): BacktestParams {
  const rawRR = Number(query.targetRR);
  const rawSl = Number(query.slPct);
  const targetRR = Number.isFinite(rawRR)
    ? Math.round(clamp(rawRR, TARGET_RR_MIN, TARGET_RR_MAX) * 100) / 100
    : DEFAULT_TARGET_RR;
  const slPct = Number.isFinite(rawSl)
    ? Math.round(clamp(rawSl, SL_PCT_MIN, SL_PCT_MAX) * 100000) / 100000
    : DEFAULT_SL_PCT;
  return { targetRR, slPct };
}

interface ZoneBacktest {
  triggered: boolean;
  outcome?: "win" | "loss" | "open";
  pipsGained?: number;
  rMultiple?: number;
}

interface ComputedZone {
  id: string;
  symbol: string;
  type: "Supply" | "Demand";
  timeframe: string;
  probability: number;
  priceHigh: number;
  priceLow: number;
  strength: number;
  tests: number;
  ageDays: number;
  poc: number;
  htfConfluence: number;
  reasons: string[];
  zoneType: string;
  backtest?: ZoneBacktest;
}

type ZoneSide = "Supply" | "Demand";

interface StatRecord {
  type:     ZoneSide;
  zoneType: string;
  outcome:  "win" | "loss";
  pips:     number;
}

interface ZoneTypeStat {
  type:    ZoneSide;
  decided: number;
  wins:    number;
  losses:  number;
  winRate: number;
  netPips: number;
  avgPips: number;
}

interface IctZoneTypeStat {
  zoneType: string;
  label:    string;
  decided:  number;
  wins:     number;
  losses:   number;
  winRate:  number;
  netPips:  number;
  avgPips:  number;
}

interface ZoneBacktestStats {
  byType:     ZoneTypeStat[];
  byZoneType: IctZoneTypeStat[];
  overall:    { decided: number; wins: number; winRate: number; netPips: number };
}

export type { ZoneSide, StatRecord, ZoneTypeStat, IctZoneTypeStat, ZoneBacktestStats };

const ICT_TYPE_LABELS: Record<string, string> = {
  fvg:        "FVG",
  orderblock: "Order Block",
  breaker:    "Breaker Block",
  liquidity:  "Liquidity",
  supply:     "Supply",
  demand:     "Demand",
  bos:        "BOS",
  choch:      "CHoCH",
};

const ictLabel = (zoneType: string): string => ICT_TYPE_LABELS[zoneType] ?? zoneType;

const sideOf = (side: string): ZoneSide => (side === "bullish" ? "Demand" : "Supply");

const DEFAULT_PARAMS: BacktestParams = { targetRR: DEFAULT_TARGET_RR, slPct: DEFAULT_SL_PCT };

interface AnalyzeResult {
  zones: ComputedZone[];
  stats: StatRecord[];
}

// Content-keyed cache for analyzeOne results. Because a zone's id (and every
// other field) is now derived deterministically from its candle data, an
// identical candle series always yields an identical result — so we can key on
// the candle content (plus the params that affect the backtest/labelling) and
// reuse a prior computation instead of re-running the detection + backtest
// pipeline. Seeded demo candles are stable run-to-run, so repeated scans hit
// the cache; unseeded (random) candles differ each time and naturally miss,
// preserving the legacy "differs every refresh" behaviour.
const analyzeCache = new Map<string, { result: AnalyzeResult; at: number }>();
const ANALYZE_CACHE_TTL_MS = config.ANALYZE_CACHE_TTL_MS;
const ANALYZE_MAX_CACHE_ENTRIES = config.ANALYZE_MAX_CACHE_ENTRIES;

// Drop expired entries first, then evict oldest-first (Map preserves insertion
// order) until under the hard size cap.
function pruneAnalyzeCache(): void {
  const now = Date.now();
  for (const [key, value] of analyzeCache) {
    if (now - value.at >= ANALYZE_CACHE_TTL_MS) analyzeCache.delete(key);
  }
  while (analyzeCache.size > ANALYZE_MAX_CACHE_ENTRIES) {
    const oldestKey = analyzeCache.keys().next().value;
    if (oldestKey === undefined) break;
    analyzeCache.delete(oldestKey);
  }
}

interface CacheEntry {
  zones: ComputedZone[];
  stats: ZoneBacktestStats;
  computedAt: number;
}

// Results are cached per (targetRR, slPct) combination. The default combination
// is refreshed on a timer; non-default combinations are computed lazily on first
// request and reused (within the TTL) on subsequent ones.
const cache = new Map<string, CacheEntry>();

function cacheKey(params: BacktestParams): string {
  return `${params.targetRR}:${params.slPct}`;
}

// Build the historical performance records for one candle series. Detect zones
// on an earlier in-sample window, then replay them forward over the full series
// so they have a future in which to win/lose. (calculateZones only returns
// still-active zones, which by definition have no past outcome.) The prefix
// window is only used when it is large enough to detect meaningful zones — below
// 80 in-sample candles we skip it and report no historical records. The backtest
// target/stop are tunable via params (defaults to the 2:1 RR / 0.2% SL baseline).
export function statsFromCandles(
  symbol: string,
  timeframe: Timeframe,
  candles: Parameters<typeof ZoneEngine.calculateZones>[1],
  params: BacktestParams = DEFAULT_PARAMS,
): StatRecord[] {
  const stats: StatRecord[] = [];
  const split = Math.floor(candles.length * 0.6);
  if (split >= 80) {
    const histZones = ZoneEngine.calculateZones(symbol, candles.slice(0, split), timeframe);
    for (const r of ZoneEngine.backtestZones(histZones, candles, params.targetRR, params.slPct, symbol)) {
      if (r.triggered && (r.outcome === "win" || r.outcome === "loss")) {
        stats.push({ type: sideOf(r.side), zoneType: r.zoneType, outcome: r.outcome, pips: r.pipsGained ?? 0 });
      }
    }
  }
  return stats;
}

// Analyse one symbol/timeframe: returns the live (unmitigated) zones for the
// list plus closed-trade records — over ALL zones, including mitigated ones —
// for the historical performance aggregation. An optional seed is forwarded to
// generateDemoCandles for deterministic output; the backtest target/stop are
// tunable via params (defaults to the 2:1 RR / 0.2% SL baseline).
export function analyzeOne(
  symbol: string,
  timeframe: Timeframe,
  seed?: number,
  params: BacktestParams = DEFAULT_PARAMS,
): {
  zones: ComputedZone[];
  stats: StatRecord[];
} {
  const { targetRR, slPct } = params;
  const count   = TF_CANDLE_COUNT[timeframe] ?? 150;
  const candles = ZoneEngine.generateDemoCandles(symbol, count, undefined, timeframe, seed);

  // Reuse a prior result when the underlying candle series (and params) are
  // unchanged. Keyed on candle content — not wall-clock — so repeated scans of
  // an identical series skip the detection + backtest pipeline below.
  const cacheKey = `${symbol}:${timeframe}:${targetRR}:${slPct}:${hashCandles(candles)}`;
  const cached   = analyzeCache.get(cacheKey);
  if (cached && Date.now() - cached.at < ANALYZE_CACHE_TTL_MS) {
    return cached.result;
  }

  const zones   = ZoneEngine.calculateZones(symbol, candles, timeframe);

  // Per-zone outcome for the LIVE (currently active) zones. These zones formed
  // at the recent edge, so most have no future candles to replay yet and report
  // as "not triggered" — that is honest: an active zone has no result until
  // price returns to it.
  const backtestById = new Map<string, ZoneBacktest>();
  for (const r of ZoneEngine.backtestZones(zones, candles, targetRR, slPct, symbol)) {
    backtestById.set(r.zoneId, {
      triggered:  r.triggered,
      outcome:    r.outcome,
      pipsGained: r.pipsGained,
      rMultiple:  r.rMultiple,
    });
  }

  // Aggregate "how has this zone type performed historically" stats, honoring
  // the requested backtest target/stop.
  const stats = statsFromCandles(symbol, timeframe, candles, params);

  // Age zones against the latest candle in the series, not Date.now(), so a
  // zone's ageDays is a stable property of the candle data — same input, same
  // age — rather than a value that drifts every request.
  const latestTs = candles.reduce((m, c) => Math.max(m, c.timestamp), 0);

  const computed = zones
    .filter(z => !z.mitigated)
    .map(z => {
      const hi  = z.priceHigh ?? z.priceLevel * 1.001;
      const lo  = z.priceLow  ?? z.priceLevel * 0.999;
      return {
        id:           `${symbol}-${timeframe}-${z.id}`,
        symbol,
        type:         (z.side === "bullish" ? "Demand" : "Supply") as "Supply" | "Demand",
        timeframe,
        probability:  z.probability,
        priceHigh:    hi,
        priceLow:     lo,
        strength:     z.strength,
        tests:        0,
        ageDays:      Math.round(((latestTs - z.startTime) / (1000 * 60 * 60 * 24)) * 10) / 10,
        poc:          Math.round(((hi + lo) / 2) * 100000) / 100000,
        htfConfluence: Math.min(95, z.confluenceScore + 40),
        reasons:      z.reasons,
        zoneType:     z.type,
        backtest:     backtestById.get(z.id),
      };
    });

  const result: AnalyzeResult = { zones: computed, stats };
  analyzeCache.set(cacheKey, { result, at: Date.now() });
  pruneAnalyzeCache();
  return result;
}

export function aggregateStats(records: StatRecord[]): ZoneBacktestStats {
  const byType = (["Demand", "Supply"] as ZoneSide[]).map(type => {
    const rows    = records.filter(r => r.type === type);
    const wins    = rows.filter(r => r.outcome === "win").length;
    const losses  = rows.length - wins;
    const netPips = rows.reduce((s, r) => s + r.pips, 0);
    return {
      type,
      decided: rows.length,
      wins,
      losses,
      winRate: rows.length > 0 ? Math.round((wins / rows.length) * 100) : 0,
      netPips: Math.round(netPips),
      avgPips: rows.length > 0 ? Math.round(netPips / rows.length) : 0,
    };
  });

  const zoneTypeKeys = [...new Set(records.map(r => r.zoneType))];
  const byZoneType = zoneTypeKeys
    .map(zoneType => {
      const rows    = records.filter(r => r.zoneType === zoneType);
      const wins    = rows.filter(r => r.outcome === "win").length;
      const losses  = rows.length - wins;
      const netPips = rows.reduce((s, r) => s + r.pips, 0);
      return {
        zoneType,
        label:   ictLabel(zoneType),
        decided: rows.length,
        wins,
        losses,
        winRate: rows.length > 0 ? Math.round((wins / rows.length) * 100) : 0,
        netPips: Math.round(netPips),
        avgPips: rows.length > 0 ? Math.round(netPips / rows.length) : 0,
      };
    })
    .sort((a, b) => b.decided - a.decided);

  const decided = records.length;
  const wins    = records.filter(r => r.outcome === "win").length;
  const netPips = records.reduce((s, r) => s + r.pips, 0);
  return {
    byType,
    byZoneType,
    overall: {
      decided,
      wins,
      winRate: decided > 0 ? Math.round((wins / decided) * 100) : 0,
      netPips: Math.round(netPips),
    },
  };
}

function computeEntry(params: BacktestParams): CacheEntry {
  const results: ComputedZone[] = [];
  const records: StatRecord[]   = [];
  for (let p = 0; p < PAIRS.length; p++) {
    const symbol = PAIRS[p];
    for (let t = 0; t < TIMEFRAMES.length; t++) {
      const tf = TIMEFRAMES[t];
      // When DEMO_SEED is set, derive a deterministic but distinct seed per
      // pair/timeframe slot so demo zones are stable run-to-run yet unique per
      // pair. Unset = undefined → analyzeOne keeps its legacy random behaviour.
      const seed =
        config.DEMO_SEED === undefined
          ? undefined
          : config.DEMO_SEED + p * TIMEFRAMES.length + t;
      try {
        const { zones, stats } = analyzeOne(symbol, tf, seed, params);
        results.push(...zones);
        records.push(...stats);
      } catch {
        // пропускаем при ошибке
      }
    }
  }
  return {
    zones: results.sort((a, b) => b.probability - a.probability).slice(0, 40),
    stats: aggregateStats(records),
    computedAt: Date.now(),
  };
}

// Return a cached entry for these params, recomputing if missing or stale.
function getEntry(params: BacktestParams): CacheEntry {
  const key      = cacheKey(params);
  const existing = cache.get(key);
  if (existing && Date.now() - existing.computedAt < CACHE_TTL_MS) {
    return existing;
  }
  const fresh = computeEntry(params);
  cache.set(key, fresh);

  // Evict the oldest non-default entries if we exceed the cap.
  if (cache.size > MAX_CACHE_ENTRIES) {
    const defaultKey = cacheKey(DEFAULT_PARAMS);
    const evictable  = [...cache.entries()]
      .filter(([k]) => k !== key && k !== defaultKey)
      .sort((a, b) => a[1].computedAt - b[1].computedAt);
    while (cache.size > MAX_CACHE_ENTRIES && evictable.length > 0) {
      cache.delete(evictable.shift()![0]);
    }
  }
  return fresh;
}

// Test-only hooks for inspecting and resetting the in-memory caches so cache
// freshness/eviction can be asserted in isolation. Not referenced by production
// code paths.
export const __test__ = {
  analyzeCacheSize: (): number => analyzeCache.size,
  clearAnalyzeCache: (): void => analyzeCache.clear(),
  zoneListCacheSize: (): number => cache.size,
  clearZoneListCache: (): void => cache.clear(),
  getEntry: (params: BacktestParams): CacheEntry => getEntry(params),
  maxZoneListCacheEntries: MAX_CACHE_ENTRIES,
  defaultParams: DEFAULT_PARAMS,
};

// Skip the background scan when imported under test — tests exercise the pure
// aggregation helpers directly and must not spin up the 60s refresh interval.
if (process.env.NODE_ENV !== "test") {
  setImmediate(() => {
    getEntry(DEFAULT_PARAMS);
    setInterval(() => getEntry(DEFAULT_PARAMS), CACHE_TTL_MS);
  });
}

router.get("/stats", (req, res) => {
  const params = parseParams(req.query as Record<string, unknown>);
  try {
    res.json(getEntry(params).stats);
  } catch {
    res.json(aggregateStats([]));
  }
});

router.get("/", (req, res) => {
  const params = parseParams(req.query as Record<string, unknown>);
  try {
    res.json(getEntry(params).zones);
  } catch {
    res.json([]);
  }
});

export default router;
