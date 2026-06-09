// ─────────────────────────────────────────────────────────────────────────
// CONFIG — single, Zod-validated source of truth for all tunables.
//
// Every knob the trading engine and scanner used to hard-code now lives here
// and can be overridden via environment variables. Parsing happens once at
// import time and fails fast (throws) on invalid input so misconfiguration is
// caught at startup rather than silently producing bad signals.
// ─────────────────────────────────────────────────────────────────────────

import { z } from "zod";

interface NumOpts {
  /** Inclusive lower bound. */
  min?: number;
  /** Inclusive upper bound. */
  max?: number;
  /** Exclusive lower bound (use for strictly-positive knobs like multipliers). */
  gt?: number;
  /** Require an integer. */
  int?: boolean;
}

/**
 * Coerce an env string to a finite number with optional bounds, falling back to
 * `def` when unset. Out-of-range values throw at startup (fail fast) instead of
 * silently producing degenerate behaviour (e.g. a zero ATR multiplier).
 */
const num = (def: number, opts: NumOpts = {}) => {
  let s = z.coerce.number().finite();
  if (opts.int) s = s.int();
  if (opts.gt !== undefined) s = s.gt(opts.gt);
  if (opts.min !== undefined) s = s.min(opts.min);
  if (opts.max !== undefined) s = s.max(opts.max);
  return s.default(def);
};

/** Parse an env flag ("1"/"true"/"yes"/"on" → true), falling back to `def`. */
const bool = (def: boolean) =>
  z.preprocess((v) => {
    if (v === undefined || v === null || v === "") return def;
    if (typeof v === "boolean") return v;
    return ["1", "true", "yes", "on"].includes(String(v).trim().toLowerCase());
  }, z.boolean());

export const ConfigSchema = z.object({
  // ── Scanner cadence & sizing ──────────────────────────────────────────
  SCAN_INTERVAL_MINUTES: num(1, { gt: 0 }),
  // Engine requires >= 80 candles to detect structure.
  M15_CANDLE_COUNT: num(500, { int: true, min: 80 }),
  SIGNALS_PER_PAIR: num(2, { int: true, min: 0 }),
  MAX_SIGNALS: num(12, { int: true, min: 1 }),
  MAX_ALERTS: num(8, { int: true, min: 0 }),
  MANUAL_SCAN_COOLDOWN_MS: num(30_000, { min: 0 }),

  // ── Zone-list / analyze caching ───────────────────────────────────────
  // How long a computed zone-list entry (per targetRR/slPct combo) stays
  // fresh before the background timer / next request recomputes it.
  ZONE_LIST_CACHE_TTL_MS: num(60_000, { min: 0 }),
  // How long a content-keyed analyzeOne result stays reusable before it is
  // pruned (keyed on candle content, so stable demo scans hit the cache).
  ANALYZE_CACHE_TTL_MS: num(60_000, { min: 0 }),
  // Hard cap on distinct analyzeOne results held in memory (oldest evicted).
  ANALYZE_MAX_CACHE_ENTRIES: num(64, { int: true, min: 1 }),
  // Hard cap on distinct per-strategy (targetRR, slPct) zone-list entries held
  // in memory; oldest non-default entries are evicted past this so a flood of
  // unique params can't grow memory without bound.
  ZONE_LIST_MAX_CACHE_ENTRIES: num(16, { int: true, min: 1 }),

  // ── Backtest defaults & clamp bounds ──────────────────────────────────
  // Default backtest assumptions when targetRR / slPct query params are absent
  // or invalid: a 2:1 reward-to-risk target and a 0.2% stop-loss.
  BACKTEST_DEFAULT_TARGET_RR: num(2, { gt: 0 }),
  BACKTEST_DEFAULT_SL_PCT: num(0.002, { gt: 0 }),
  // Inclusive clamp bounds applied to the per-request targetRR / slPct overrides.
  BACKTEST_TARGET_RR_MIN: num(0.5, { gt: 0 }),
  BACKTEST_TARGET_RR_MAX: num(10, { gt: 0 }),
  BACKTEST_SL_PCT_MIN: num(0.0005, { gt: 0 }),
  BACKTEST_SL_PCT_MAX: num(0.05, { gt: 0 }),

  // ── Quality / noise filters ───────────────────────────────────────────
  // Confluence floor (on a zone's confluenceScore, not its displayed
  // probability) that a zone must clear to be considered significant. Raised
  // from the legacy 38 to cut noise, but kept at 50 because real-market M15
  // OHLC yields far fewer confluence factors than the synthetic demo series:
  // genuine zones top out around confluenceScore 65, so a higher floor (e.g.
  // 70) empties live scans entirely. 50 keeps the single strongest zone per
  // major pair while dropping the weak ones.
  CONFLUENCE_MIN: num(50, { min: 0, max: 100 }),
  // Minimum confidence for a signal to survive (0 = keep all, legacy behaviour).
  SIGNAL_MIN_CONFIDENCE: num(70, { min: 0, max: 100 }),
  // Confidence a signal needs before it is promoted to an alert.
  ALERT_CONFIDENCE_MIN: num(80, { min: 0, max: 100 }),
  // How far (pips) price may sit from a pending entry before the signal is dropped.
  MAX_SIGNAL_DISTANCE_PIPS: num(200, { gt: 0 }),
  // How far (pips) price may drift from a pending entry before scan-store prunes it.
  STALE_MAX_PIPS: num(50, { gt: 0 }),

  // ── ATR (volatility) ──────────────────────────────────────────────────
  ATR_PERIOD: num(14, { int: true, min: 1 }),
  // SL distance = ATR × this multiplier (volatility-aware risk).
  ATR_SL_MULT: num(1.5, { gt: 0 }),
  // Take-profit targets as R multiples of the ATR-based risk.
  TP1_RR: num(2.0, { gt: 0 }),
  TP2_RR: num(3.0, { gt: 0 }),
  // FVG / order-block zones must measure between MIN×ATR and MAX×ATR to count
  // (filters dust-thin and absurdly wide structures).
  ATR_MIN_ZONE_MULT: num(0.25, { min: 0 }),
  ATR_MAX_ZONE_MULT: num(6.0, { gt: 0 }),

  // ── Multi-timeframe confirmation ──────────────────────────────────────
  // When true, M15 signals that fight a decisive HTF bias are dropped entirely
  // (not merely down-weighted).
  REQUIRE_HTF_ALIGNMENT: bool(true),

  // ── Reproducible demo data ────────────────────────────────────────────
  // When set, the demo-candle generator is seeded so the Zones list and stats
  // endpoints produce identical zones/stats run to run (useful for demos and
  // screenshots when real Yahoo data is unavailable). Each pair/timeframe gets
  // a deterministic per-slot offset so they stay distinct. Unset (default) =
  // legacy wall-clock + Math.random behaviour, different on every restart.
  DEMO_SEED: z.coerce.number().finite().int().min(0).optional(),

  // ── Real market data (hybrid) ─────────────────────────────────────────
  // When true the candle feed fetches real OHLC from Yahoo and only falls back
  // to synthetic demo candles when the fetch fails.
  USE_REAL_DATA: bool(true),
  // How long fetched real candles are cached before re-fetching.
  REAL_DATA_TTL_MS: num(60_000, { min: 0 }),

  // ── Telegram alerts (opt-in) ──────────────────────────────────────────
  // Both must be set for notifications to fire; otherwise the notifier no-ops.
  TELEGRAM_BOT_TOKEN: z.string().min(1).optional(),
  TELEGRAM_CHAT_ID: z.string().min(1).optional(),
  // Only signals at/above this confidence are sent.
  TELEGRAM_MIN_CONFIDENCE: num(80, { min: 0, max: 100 }),
  // Per-setup cooldown so the same signal isn't re-sent on every scan.
  TELEGRAM_COOLDOWN_MS: num(60 * 60 * 1000, { min: 0 }),
});

export type AppConfig = z.infer<typeof ConfigSchema>;

function loadConfig(): AppConfig {
  const parsed = ConfigSchema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `  • ${i.path.join(".") || "(root)"}: ${i.message}`)
      .join("\n");
    throw new Error(`Invalid configuration:\n${issues}`);
  }
  return parsed.data;
}

export const config = loadConfig();
