// ─────────────────────────────────────────
// ENRICHMENT — session / kill-zone context, confluence scoring,
// zone freshness (touch count), global mitigation check, significance filter.
// ─────────────────────────────────────────

import type {
  Candle,
  KillZoneInfo,
  MarketStructureResult,
  SessionInfo,
  VolumeProfile,
  Zone,
} from "./zone-engine-types";

// ── Kill Zones ──────────────────────────
const KILL_ZONES = [
  { name: "London Open",        start: 7,  end: 10, utcRange: "07:00–10:00 UTC" },
  { name: "NY Open",            start: 12, end: 15, utcRange: "12:00–15:00 UTC" },
  { name: "London Close",       start: 15, end: 17, utcRange: "15:00–17:00 UTC" },
  { name: "NY Close",           start: 20, end: 23, utcRange: "20:00–23:00 UTC" },
  { name: "Asian Session Open", start: 0,  end: 2,  utcRange: "00:00–02:00 UTC" },
];

// Kill zone weights — London and NY opens carry more momentum than closes.
const KILL_ZONE_WEIGHTS: Record<string, number> = {
  "London Open":        28,
  "NY Open":            25,
  "London Close":       15,
  "NY Close":           12,
  "Asian Session Open": 12,
};

// ─────────────────────────────────────────
// SESSION / KILL ZONE HELPERS
// ─────────────────────────────────────────

export function getCurrentSession(): SessionInfo {
  const h = new Date().getUTCHours();
  if (h >= 7  && h < 10) return { name: "London Open",  isActive: true };
  if (h >= 10 && h < 12) return { name: "London",       isActive: true };
  if (h >= 12 && h < 17) return { name: "New York",     isActive: true };
  if (h >= 0  && h < 2)  return { name: "Asian Open",   isActive: true };
  if (h >= 2  && h < 7)  return { name: "Asian",        isActive: true };
  return { name: "Off Hours", isActive: false };
}

export function getActiveKillZones(): string[] {
  const h = new Date().getUTCHours();
  return KILL_ZONES.filter(kz => h >= kz.start && h <= kz.end).map(kz => kz.name);
}

export function getKillZones(): KillZoneInfo[] {
  const h = new Date().getUTCHours();
  return KILL_ZONES.map(kz => ({
    name: kz.name,
    active: h >= kz.start && h <= kz.end,
    utcRange: kz.utcRange,
  }));
}

// ─────────────────────────────────────────
// TOUCH COUNT — distinct zone entries since formation
//
// Each time price moves from outside the zone range into it, that counts as
// one touch. Consecutive candles inside the zone are one touch, not several.
// First test (touchCount = 1) carries no penalty — untested zones (0) are
// rare during active scanning and treated the same as first-test.
// ─────────────────────────────────────────

function countTouches(candles: Candle[], priceHigh: number, priceLow: number): number {
  let count = 0;
  let inZone = false;
  for (const c of candles) {
    const entered = c.low <= priceHigh && c.high >= priceLow;
    if (entered && !inZone) { count++; inZone = true; }
    else if (!entered)       { inZone = false; }
  }
  return count;
}

// ─────────────────────────────────────────
// ENRICH + GLOBAL MITIGATION CHECK
// ─────────────────────────────────────────

export function enrichZoneAndCheckMitigation(
  zone:      Zone,
  candles:   Candle[],
  structure: MarketStructureResult,
  vp:        VolumeProfile,
  session:   SessionInfo,
  killZones: string[]
): Zone {
  let confluence = 0;
  const reasons  = [...zone.reasons];

  // Kill zones — weighted by session importance.
  if (killZones.length > 0) {
    const weight = Math.max(...killZones.map(kz => KILL_ZONE_WEIGHTS[kz] ?? 12));
    confluence += weight;
    reasons.push(`Kill Zone: ${killZones.join(", ")}`);
  }

  if (
    (structure.structure === "bullish" && zone.side === "bullish") ||
    (structure.structure === "bearish" && zone.side === "bearish")
  ) {
    confluence += 22;
    reasons.push("HTF Structure Alignment");
  }

  if (Math.abs(zone.priceLevel - vp.poc) / vp.poc < 0.01) {
    confluence += 18; reasons.push("Near POC");
  } else if (Math.abs(zone.priceLevel - vp.vah) / vp.vah < 0.005) {
    confluence += 10; reasons.push("Near VAH");
  } else if (Math.abs(zone.priceLevel - vp.val) / vp.val < 0.005) {
    confluence += 10; reasons.push("Near VAL");
  }
  for (const hvn of vp.highVolumeNodes) {
    if (Math.abs(zone.priceLevel - hvn) / zone.priceLevel < 0.002) {
      confluence += 7; reasons.push("HVN Confluence"); break;
    }
  }

  if (structure.chochLevels.some(c => Math.abs(zone.priceLevel - c) / zone.priceLevel < 0.003)) {
    confluence += 20; reasons.push("CHOCH Confluence");
  } else if (structure.bosLevels.some(b => Math.abs(zone.priceLevel - b) / zone.priceLevel < 0.003)) {
    confluence += 12; reasons.push("BOS Confluence");
  }

  // Psychological level (round number)
  const rounded = Math.round(zone.priceLevel / 0.01) * 0.01;
  if (Math.abs(zone.priceLevel - rounded) / zone.priceLevel < 0.0005) {
    confluence += 8; reasons.push("Psychological Level");
  }

  if (session.isActive) { confluence += 5; reasons.push(`${session.name} Session`); }

  // ─── Candles after zone formation ───────────────────────────────────────
  const afterIdx = candles.findIndex(c => c.timestamp > zone.startTime);
  const checkCandles = afterIdx >= 0 ? candles.slice(afterIdx) : candles.slice(-40);

  // ─── Touch count / freshness ─────────────────────────────────────────────
  // Count distinct entries into the zone's price range since formation.
  // Each extra test after the first reduces confluence by 10 (max -30 cap).
  const hi = zone.priceHigh ?? zone.priceLevel * 1.001;
  const lo = zone.priceLow  ?? zone.priceLevel * 0.999;
  const touchCount = countTouches(checkCandles, hi, lo);
  const freshnessPenalty = Math.min(30, Math.max(0, (touchCount - 1) * 10));
  if (freshnessPenalty > 0) {
    confluence = Math.max(0, confluence - freshnessPenalty);
    reasons.push(`Tested ${touchCount}x (−${freshnessPenalty})`);
  } else if (touchCount === 0) {
    reasons.push("Fresh zone (untested)");
  }

  // ─── Global mitigation check ─────────────────────────────────────────────
  let mitigated        = false;
  let mitigationTime:  number | undefined;
  let mitigationPrice: number | undefined;

  for (const c of checkCandles) {
    const touched = zone.side === "bullish"
      ? c.low  <= zone.priceLevel
      : c.high >= zone.priceLevel;
    if (touched) {
      mitigated       = true;
      mitigationTime  = c.timestamp;
      mitigationPrice = zone.side === "bullish" ? c.low : c.high;
      break;
    }
  }

  if (mitigated) reasons.push("Zone Mitigated");

  return {
    ...zone,
    touchCount,
    confluenceScore: Math.min(98, Math.round(confluence)),
    probability:     Math.min(95, Math.round(zone.probability + confluence * 0.65)),
    strength:        Math.min(95, Math.round(zone.strength    + confluence * 0.45)),
    reasons,
    session:         session.name,
    mitigated,
    ...(mitigationTime  !== undefined ? { mitigationTime  } : {}),
    ...(mitigationPrice !== undefined ? { mitigationPrice } : {}),
  };
}

// ─────────────────────────────────────────
// FILTER
// ─────────────────────────────────────────

export function filterSignificantZones(zones: Zone[], minConfluence = 38): Zone[] {
  return zones
    .filter(z => z.confluenceScore >= minConfluence && !z.mitigated)
    .sort((a, b) => b.confluenceScore - a.confluenceScore)
    .slice(0, 25);
}
