// ─────────────────────────────────────────
// ZONE ENGINE — SHARED TYPES
// ─────────────────────────────────────────

export type Timeframe = "M1" | "M5" | "M15" | "H1" | "H4" | "D1";
export type MarketStructure = "bullish" | "bearish" | "ranging";

export interface Candle {
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
}

export interface Zone {
  id: string;
  type: "supply" | "demand" | "orderblock" | "fvg" | "breaker" | "liquidity" | "bos" | "choch";
  side: "bullish" | "bearish";
  priceLevel: number;
  priceHigh?: number;
  priceLow?: number;
  strength: number;
  probability: number;
  startTime: number;
  endTime?: number;
  mitigated: boolean;
  mitigationPrice?: number;
  mitigationTime?: number;
  confluenceScore: number;
  reasons: string[];
  session?: string;
  /** How many times price has entered this zone's range since formation (0 = untested, fresh). */
  touchCount?: number;
  /** True if a higher-timeframe zone overlaps this zone's price range. */
  mtfConfluence?: boolean;
}

export interface SwingPoint {
  price: number;
  index: number;
  timestamp: number;
}

export interface SwingPoints {
  swingHighs: SwingPoint[];
  swingLows: SwingPoint[];
}

export interface MarketStructureResult {
  structure: MarketStructure;
  bosLevels: number[];
  chochLevels: number[];
  swingHighs: SwingPoint[];
  swingLows: SwingPoint[];
}

export interface VolumeProfile {
  poc: number;
  vah: number;
  val: number;
  highVolumeNodes: number[];
}

export interface RangeAnalysis {
  rangeHigh: number;
  rangeLow: number;
  equilibrium: number;
  premiumTop: number;
  premiumBottom: number;
  discountTop: number;
  discountBottom: number;
  currentBias: "premium" | "discount" | "equilibrium";
}

export interface Displacement {
  direction: "bullish" | "bearish";
  magnitude: number;
  candleIndex: number;
  timestamp: number;
}

export interface BacktestResult {
  zoneId: string;
  zoneType: Zone["type"];
  side: Zone["side"];
  triggered: boolean;
  triggerTime?: number;
  triggerPrice?: number;
  outcome?: "win" | "loss" | "open";
  rMultiple?: number;
  pipsGained?: number;
}

export interface SessionInfo {
  name: string;
  isActive: boolean;
}

export interface KillZoneInfo {
  name: string;
  active: boolean;
  utcRange: string;
}

export interface TradingSignal {
  id: string;
  symbol: string;
  direction: "BUY" | "SELL";
  zone: Zone;
  entry: number;
  stopLoss: number;
  takeProfit1: number;
  takeProfit2: number;
  riskReward: number;
  confidence: number;
  pipDistanceToEntry: number;
  session?: string;
  reasons: string[];
}

export interface HTFBias {
  d1: MarketStructure;
  h4: MarketStructure;
  h1: MarketStructure;
  bias: MarketStructure;
  confidence: number;
}
