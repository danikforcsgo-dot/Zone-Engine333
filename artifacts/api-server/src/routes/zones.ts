import { Router, type IRouter } from "express";
import { z } from "zod";
import ZoneEngine from "../services/zone-engine";
import type { Timeframe } from "../services/zone-engine";

const router: IRouter = Router();

// ─── Zod schemas ────────────────────────────────────────────────────────────

const CandleSchema = z.object({
  timestamp: z.number().int().positive(),
  open:      z.number().positive(),
  high:      z.number().positive(),
  low:       z.number().positive(),
  close:     z.number().positive(),
  volume:    z.number().optional(),
}).refine(c => c.high >= c.low, { message: "high must be ≥ low" })
  .refine(c => c.high >= c.open && c.high >= c.close, { message: "high must be ≥ open and close" })
  .refine(c => c.low  <= c.open && c.low  <= c.close, { message: "low must be ≤ open and close"  });

const TimeframeSchema = z.enum(["M1", "M5", "M15", "H1", "H4", "D1"]);

const CalculateBodySchema = z.object({
  symbol:    z.string().min(3).max(12).toUpperCase(),
  timeframe: TimeframeSchema,
  candles:   z.array(CandleSchema).min(80, "Minimum 80 candles"),
});

// ─── POST /zones/calculate ───────────────────────────────────────────────────

router.post("/zones/calculate", (req, res) => {
  const parsed = CalculateBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Validation failed", issues: parsed.error.issues });
    return;
  }

  try {
    const { symbol, timeframe, candles } = parsed.data;
    const t0    = Date.now();
    const zones = ZoneEngine.calculateZones(symbol, candles, timeframe as Timeframe);

    res.json({
      symbol,
      timeframe,
      zones,
      session:      ZoneEngine.getCurrentSession(),
      killZones:    ZoneEngine.getKillZones(),
      range:        ZoneEngine.analyzeRange(candles),
      displacement: ZoneEngine.detectDisplacement(candles),
      analysisTime: Date.now() - t0,
      candleCount:  candles.length,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message ?? "Zone calculation failed" });
  }
});

// ─── POST /zones/backtest ────────────────────────────────────────────────────

router.post("/zones/backtest", (req, res) => {
  const parsed = z.object({
    symbol:    z.string().min(3).max(12).toUpperCase(),
    timeframe: TimeframeSchema,
    candles:   z.array(CandleSchema).min(80),
    targetRR:  z.number().min(0.5).max(10).default(2),
    slPct:     z.number().min(0.0001).max(0.05).default(0.002),
  }).safeParse(req.body);

  if (!parsed.success) {
    res.status(400).json({ error: "Validation failed", issues: parsed.error.issues });
    return;
  }

  try {
    const { symbol, timeframe, candles, targetRR, slPct } = parsed.data;
    const zones   = ZoneEngine.calculateZones(symbol, candles, timeframe as Timeframe);
    const results = ZoneEngine.backtestZones(zones, candles, targetRR, slPct, symbol);

    const triggered = results.filter(r => r.triggered);
    const wins      = triggered.filter(r => r.outcome === "win").length;
    const losses    = triggered.filter(r => r.outcome === "loss").length;
    const totalR    = triggered.reduce((s, r) => s + (r.rMultiple ?? 0), 0);

    res.json({
      symbol,
      timeframe,
      summary: {
        totalZones:   zones.length,
        triggered:    triggered.length,
        wins,
        losses,
        winRate:      triggered.length > 0 ? Math.round((wins / triggered.length) * 100) : 0,
        totalR:       Math.round(totalR * 100) / 100,
        expectancy:   triggered.length > 0 ? Math.round((totalR / triggered.length) * 100) / 100 : 0,
      },
      results,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message ?? "Backtest failed" });
  }
});

// ─── GET /zones/analyze ──────────────────────────────────────────────────────

router.get("/zones/analyze", (req, res) => {
  try {
    const symbol    = typeof req.query["symbol"]    === "string" ? req.query["symbol"].toUpperCase() : "EURUSD";
    const timeframe = (typeof req.query["timeframe"] === "string" ? req.query["timeframe"] : "H4") as Timeframe;
    const count     = Math.min(500, Math.max(80, parseInt(String(req.query["count"] ?? "150"), 10)));

    const candles   = ZoneEngine.generateDemoCandles(symbol, count, undefined, timeframe);
    const t0        = Date.now();
    const zones     = ZoneEngine.calculateZones(symbol, candles, timeframe);

    res.json({
      symbol, timeframe, zones,
      session:      ZoneEngine.getCurrentSession(),
      killZones:    ZoneEngine.getKillZones(),
      range:        ZoneEngine.analyzeRange(candles),
      displacement: ZoneEngine.detectDisplacement(candles),
      volumeProfile: ZoneEngine.calculateVolumeProfile(candles),
      analysisTime: Date.now() - t0,
      candleCount:  candles.length,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message ?? "Analysis failed" });
  }
});

// ─── GET /zones/sessions ────────────────────────────────────────────────────

router.get("/zones/sessions", (_req, res) => {
  const h = new Date().getUTCHours();
  const sessions = [
    { name: "London",   utcRange: "8:00 - 10:00 UTC",  isActive: h >= 8  && h < 10, pairs: ["EURUSD", "GBPUSD", "EURGBP"] },
    { name: "New York", utcRange: "13:00 - 15:00 UTC", isActive: h >= 13 && h < 15, pairs: ["EURUSD", "GBPUSD", "USDCAD"] },
    { name: "Tokyo",    utcRange: "0:00 - 2:00 UTC",   isActive: h >= 0  && h < 2,  pairs: ["USDJPY", "AUDUSD", "NZDUSD"] },
    { name: "Sydney",   utcRange: "21:00 - 23:00 UTC", isActive: h >= 21 && h < 23, pairs: ["AUDUSD", "NZDUSD", "AUDJPY"] },
  ];
  res.json({
    sessions,
    currentSession: sessions.find(s => s.isActive)?.name ?? "Off Hours",
    killZones:      ZoneEngine.getKillZones(),
  });
});

// ─── GET /zones/htf-bias ────────────────────────────────────────────────────

router.get("/zones/htf-bias", (req, res) => {
  const symbol = typeof req.query["symbol"] === "string"
    ? req.query["symbol"].toUpperCase()
    : "EURUSD";
  const bias = ZoneEngine.getHTFBias(symbol);
  res.json({ symbol, ...bias });
});

// ─── GET /zones/pine-script ─────────────────────────────────────────────────

router.get("/zones/pine-script", (req, res) => {
  try {
    const symbol    = typeof req.query["symbol"]    === "string" ? req.query["symbol"].toUpperCase() : "EURUSD";
    const timeframe = (typeof req.query["timeframe"] === "string" ? req.query["timeframe"] : "H4") as Timeframe;
    const candles   = ZoneEngine.generateDemoCandles(symbol, 150, undefined, timeframe);
    const zones     = ZoneEngine.calculateZones(symbol, candles, timeframe);
    const script    = ZoneEngine.toPineScript(zones, symbol);

    res.setHeader("Content-Type", "text/plain");
    res.setHeader("Content-Disposition", `attachment; filename="zones_${symbol}_${timeframe}.pine"`);
    res.send(script);
  } catch (err: any) {
    res.status(500).json({ error: err.message ?? "Pine Script export failed" });
  }
});

// ─── GET /zones/signals ─────────────────────────────────────────────────────

router.get("/zones/signals-from-zones", (req, res) => {
  try {
    const symbol       = typeof req.query["symbol"]       === "string" ? req.query["symbol"].toUpperCase()  : "EURUSD";
    const timeframe    = (typeof req.query["timeframe"]    === "string" ? req.query["timeframe"]  : "H4") as Timeframe;
    const priceParam   = typeof req.query["price"]         === "string" ? parseFloat(req.query["price"]) : NaN;
    const currentPrice = Number.isFinite(priceParam) && priceParam > 0 ? priceParam : undefined;

    const candles  = ZoneEngine.generateDemoCandles(symbol, 150, currentPrice, timeframe);
    const zones    = ZoneEngine.calculateZones(symbol, candles, timeframe);
    const lastClose = currentPrice ?? candles[candles.length - 1]!.close;
    const htf      = ZoneEngine.getHTFBias(symbol, currentPrice);
    const signals  = ZoneEngine.generateTradingSignals(symbol, zones, lastClose, undefined, htf.bias);

    res.json({ symbol, timeframe, currentPrice: lastClose, signals });
  } catch (err: any) {
    res.status(500).json({ error: err.message ?? "Signal generation failed" });
  }
});

// ─── GET /zones/demo ────────────────────────────────────────────────────────

router.get("/zones/demo", (_req, res) => {
  try {
    const symbol: string    = "EURUSD";
    const timeframe: Timeframe = "H4";
    const candles = ZoneEngine.generateDemoCandles(symbol, 150);
    const t0      = Date.now();
    const zones   = ZoneEngine.calculateZones(symbol, candles, timeframe);

    res.json({
      symbol, timeframe, zones,
      session:       ZoneEngine.getCurrentSession(),
      killZones:     ZoneEngine.getKillZones(),
      range:         ZoneEngine.analyzeRange(candles),
      displacement:  ZoneEngine.detectDisplacement(candles),
      volumeProfile: ZoneEngine.calculateVolumeProfile(candles),
      analysisTime:  Date.now() - t0,
      candleCount:   candles.length,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message ?? "Demo analysis failed" });
  }
});

export default router;
