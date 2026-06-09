// ─────────────────────────────────────────────────────────────────────────
// SCANNER SERVICE
// Periodically scans all major pairs, computes zones, derives M15 signals,
// and creates alerts from the strongest signals. Results are written into the
// shared scan-store so the /signals and /alerts routes serve them directly.
// ─────────────────────────────────────────────────────────────────────────

import ZoneEngine, { type TradingSignal } from "./zone-engine";
import { getPriceEntry, arePricesLive } from "./price-feed";
import { getCandles, type CandleSource } from "./candle-feed";
import { notifySignals, notifyCancellations, notifyOutcomes } from "./telegram";
import {
  setScannedSignals,
  setScannedAlerts,
  type StoredSignal,
  type StoredAlert,
} from "./scan-store";
import { config } from "../config";
import { logger } from "../lib/logger";

/** Overall data provenance for a scan: all real, all demo, or a mix. */
export type ScanDataSource = "real" | "demo" | "mixed";

export interface PairScanResult {
  symbol: string;
  zones: number;
  signals: number;
  alerts: number;
  htfBias: string;
  session: string;
  // Provenance across *all* feeds used for this pair (M15 zones + D1/H4/H1 HTF),
  // so "real" means the whole signal path used real data, not just the M15 leg.
  dataSource: ScanDataSource;
}

export interface ScanSummary {
  scannedAt: string;
  durationMs: number;
  pairsScanned: number;
  totalSignals: number;
  totalAlerts: number;
  dataSource: ScanDataSource;
  results: PairScanResult[];
}

export class ScannerService {
  // Only pairs that have a live price feed (so distance-to-entry is real).
  private static readonly MAJOR_PAIRS = [
    "EURUSD", "GBPUSD", "USDJPY", "USDCAD", "USDCHF", "AUDUSD", "NZDUSD",
  ];

  // All tunables now live in the centralized config (env-overridable).
  private static scanning = false;
  private static lastSummary: ScanSummary | null = null;
  private static lastManualScanAt = 0;
  private static timer: NodeJS.Timeout | null = null;

  /** Scan every major pair, regenerate signals + alerts, persist to the store. */
  static async scanAllPairs(): Promise<ScanSummary> {
    const startedAt = Date.now();
    const pairData: Array<{
      symbol: string;
      zones: number;
      htfBias: string;
      dataSource: ScanDataSource;
    }> = [];
    const collectedSignals: StoredSignal[] = [];
    const session = ZoneEngine.getCurrentSession().name;

    for (const symbol of this.MAJOR_PAIRS) {
      try {
        const currentPrice = getPriceEntry(symbol).price;
        const anchor = currentPrice > 0 ? currentPrice : undefined;

        // Hybrid feed: real OHLC where possible, demo (anchored to the live
        // price) as fallback. The M15 source drives the pair's data-source tag.
        const m15 = await getCandles(symbol, "M15", config.M15_CANDLE_COUNT, anchor);
        const zones = ZoneEngine.calculateZones(symbol, m15.candles, "M15");
        const atr = ZoneEngine.calculateATR(m15.candles);

        // Higher-timeframe read from real D1/H4/H1 candles (demo fallback),
        // so multi-timeframe confirmation reflects actual market structure.
        const [d1, h4, h1] = await Promise.all([
          getCandles(symbol, "D1", 200, anchor),
          getCandles(symbol, "H4", 200, anchor),
          getCandles(symbol, "H1", 200, anchor),
        ]);
        const htf = ZoneEngine.getHTFBiasFromCandles(d1.candles, h4.candles, h1.candles);

        // MTF confluence: compute H4 zones and find which M15 zones overlap.
        // H4 zones share the same price range as the H4 candles already fetched.
        const h4Zones = ZoneEngine.calculateZones(symbol, h4.candles, "H4");
        const mtfOverlapIds = ZoneEngine.findMTFZoneOverlaps(zones, h4Zones);

        const tradingSignals = ZoneEngine.generateTradingSignals(
          symbol,
          zones,
          currentPrice,
          undefined,
          htf.bias,
          {
            atr,
            requireHtfAlignment: config.REQUIRE_HTF_ALIGNMENT,
            slAtrMult: config.ATR_SL_MULT,
            tp1RR: config.TP1_RR,
            tp2RR: config.TP2_RR,
            minConfidence: config.SIGNAL_MIN_CONFIDENCE,
            maxDistancePips: config.MAX_SIGNAL_DISTANCE_PIPS,
            candles: m15.candles,
            mtfOverlapIds,
          },
        ).slice(0, config.SIGNALS_PER_PAIR);

        const pairSignals = tradingSignals.map((ts) =>
          this.toStoredSignal(ts, session, htf.bias),
        );
        collectedSignals.push(...pairSignals);

        pairData.push({
          symbol,
          zones: zones.filter((z) => !z.mitigated).length,
          htfBias: htf.bias,
          dataSource: this.aggregateSource([
            m15.source,
            d1.source,
            h4.source,
            h1.source,
          ]),
        });
      } catch (err) {
        logger.error({ err, symbol }, "Scanner: failed to scan pair");
      }
    }

    // Keep the strongest signals globally.
    const signals = collectedSignals
      .sort((a, b) => b.confidence - a.confidence)
      .slice(0, config.MAX_SIGNALS);

    // Build alerts from the strongest signals.
    const alerts = signals
      .filter((s) => s.confidence >= config.ALERT_CONFIDENCE_MIN)
      .slice(0, config.MAX_ALERTS)
      .map((s) => this.toStoredAlert(s));

    setScannedSignals(signals);
    setScannedAlerts(alerts);

    // Opt-in Telegram (all no-op if unset). Order matters:
    //   1. notifyOutcomes  — dispatched setups whose price reached TP/SL get a
    //      won/lost notice and are removed from the cooldown map.
    //   2. notifyCancellations — remaining setups that vanished without an
    //      outcome (drifted/pruned/manually cancelled) get a closing notice.
    //   3. notifySignals — fresh high-confidence setups are dispatched.
    void (async () => {
      const prices = new Map<string, number>(
        this.MAJOR_PAIRS.map((sym) => [sym, getPriceEntry(sym).price]),
      );
      await notifyOutcomes(prices);
      await notifyCancellations(signals);
      await notifySignals(signals);
    })();

    // Build the per-pair summary rows only after the global signal/alert
    // selection is done, so each row carries its final counts directly.
    const results: PairScanResult[] = pairData.map((p) => ({
      symbol: p.symbol,
      zones: p.zones,
      signals: signals.filter((s) => s.symbol === p.symbol).length,
      alerts: alerts.filter((a) => a.symbol === p.symbol).length,
      htfBias: p.htfBias,
      session,
      dataSource: p.dataSource,
    }));

    const summary: ScanSummary = {
      scannedAt: new Date(startedAt).toISOString(),
      durationMs: Date.now() - startedAt,
      pairsScanned: pairData.length,
      totalSignals: signals.length,
      totalAlerts: alerts.length,
      dataSource: this.aggregateSource(pairData.map((p) => p.dataSource)),
      results,
    };
    this.lastSummary = summary;

    logger.info(
      {
        totalSignals: summary.totalSignals,
        totalAlerts: summary.totalAlerts,
        dataSource: summary.dataSource,
      },
      "Scanner: scan complete",
    );

    return summary;
  }

  /**
   * Collapse a set of provenance tags into one: "real" only if every input is
   * real, "demo" only if every input is demo, otherwise "mixed". Accepts both
   * raw feed sources (per-feed) and already-aggregated pair tags (per-scan).
   */
  private static aggregateSource(
    sources: Array<CandleSource | ScanDataSource>,
  ): ScanDataSource {
    if (sources.length === 0) return "demo";
    const allReal = sources.every((s) => s === "real");
    const allDemo = sources.every((s) => s === "demo");
    return allReal ? "real" : allDemo ? "demo" : "mixed";
  }

  /**
   * Run a scan with overlap protection. Returns the summary, or null if a scan
   * is already in progress. All scans (auto + manual) go through here.
   */
  static async scanAllPairsGuarded(): Promise<ScanSummary | null> {
    if (this.scanning) return null;
    this.scanning = true;
    try {
      return await this.scanAllPairs();
    } finally {
      this.scanning = false;
    }
  }

  /**
   * Manual scan entry used by POST /scanner/scan-all. Adds a cooldown on top of
   * the overlap guard so the endpoint can't be hammered.
   *
   * Returns `retryAfterMs` when rate-limited; otherwise a summary (or null when
   * a scan is already running).
   */
  static async manualScan(): Promise<{ summary: ScanSummary | null; retryAfterMs?: number }> {
    const elapsed = Date.now() - this.lastManualScanAt;
    if (elapsed < config.MANUAL_SCAN_COOLDOWN_MS) {
      return { summary: null, retryAfterMs: config.MANUAL_SCAN_COOLDOWN_MS - elapsed };
    }
    const summary = await this.scanAllPairsGuarded();
    if (summary !== null) this.lastManualScanAt = Date.now();
    return { summary };
  }

  /** Start periodic auto-scanning. Runs once immediately, then on an interval. */
  static startAutoScanning(intervalMinutes = config.SCAN_INTERVAL_MINUTES): void {
    if (this.timer) return; // already running

    const intervalMs = Math.max(1, intervalMinutes) * 60 * 1000;
    logger.info({ intervalMinutes }, "Scanner: auto-scanning started");

    void this.runFirstScan();
    this.timer = setInterval(() => void this.runScheduled(), intervalMs);
  }

  /**
   * First scan: wait (up to ~15s) for live prices to load so demo candles are
   * anchored to the real price, not the fallback. Otherwise the startup scan
   * generates entries hundreds of pips away from the price that loads moments
   * later, leaving stale signals.
   */
  private static async runFirstScan(): Promise<void> {
    const deadline = Date.now() + 15_000;
    while (!arePricesLive() && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    await this.runScheduled();
  }

  static getLastSummary(): ScanSummary | null {
    return this.lastSummary;
  }

  static isScanning(): boolean {
    return this.scanning;
  }

  // Scheduled run: guarded + logs failures (the interval has no caller to await).
  private static async runScheduled(): Promise<void> {
    try {
      const summary = await this.scanAllPairsGuarded();
      if (summary === null) {
        logger.info("Scanner: scheduled scan skipped (scan already in progress)");
      }
    } catch (err) {
      logger.error({ err }, "Scanner: scheduled scan failed");
    }
  }

  private static toStoredSignal(
    ts: TradingSignal,
    fallbackSession: string,
    htfBias: string,
  ): StoredSignal {
    const reasonText = ts.reasons.slice(0, 3).join(" | ");
    const description =
      `${reasonText} | HTF ${htfBias} | RR ${ts.riskReward} | ` +
      `Probability: ${ts.confidence}%`;

    return {
      id: `${ts.symbol}-${ts.id}`,
      symbol: ts.symbol,
      direction: ts.direction,
      status: "Active",
      session: ts.session ?? fallbackSession,
      timeframe: "M15",
      entry: ts.entry,
      stopLoss: ts.stopLoss,
      takeProfit1: ts.takeProfit1,
      takeProfit2: ts.takeProfit2,
      confidence: ts.confidence,
      rr: ts.riskReward,
      description,
    };
  }

  private static toStoredAlert(signal: StoredSignal): StoredAlert {
    return {
      id: `alert-${signal.id}`,
      symbol: signal.symbol,
      type: "signal trigger",
      price: signal.entry,
      description:
        `${signal.direction} ${signal.symbol} @ ${signal.entry} | ` +
        `RR ${signal.rr} | Confidence ${signal.confidence}%`,
      active: true,
      source: "auto",
    };
  }
}

export default ScannerService;
