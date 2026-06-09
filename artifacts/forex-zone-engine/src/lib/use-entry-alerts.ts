import { useEffect, useRef } from "react";

interface SignalLike {
  id: string;
  symbol: string;
  direction: string;
  entry: number;
  status: string;
  currentPrice?: number;
}

function getPipSize(symbol: string): number {
  return symbol.toUpperCase().includes("JPY") ? 0.01 : 0.0001;
}

function playAlertBeep(): void {
  try {
    const ctx = new AudioContext();
    const times = [0, 0.18];
    const freqs = [880, 1100];
    times.forEach((t, i) => {
      const osc  = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.type = "sine";
      osc.frequency.value = freqs[i]!;
      gain.gain.setValueAtTime(0.35, ctx.currentTime + t);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + t + 0.22);
      osc.start(ctx.currentTime + t);
      osc.stop(ctx.currentTime  + t + 0.25);
    });
  } catch {
    // AudioContext not available (SSR / sandboxed context)
  }
}

/**
 * Watches active signals and fires a browser notification + beep when price
 * enters the ≤10 pip window around the entry zone.
 *
 * De-duplicates alerts per signal: once notified, the signal won't fire again
 * until price moves more than 20 pips away and comes back.
 */
export function useEntryAlerts(signals: SignalLike[]): void {
  const permRef     = useRef<NotificationPermission>("default");
  const notifiedRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (!("Notification" in window)) return;
    if (Notification.permission === "granted") {
      permRef.current = "granted";
      return;
    }
    Notification.requestPermission().then((p) => {
      permRef.current = p;
    });
  }, []);

  useEffect(() => {
    for (const signal of signals) {
      if (signal.status !== "Active" && signal.status !== "Triggered") continue;
      const price = signal.currentPrice;
      if (price === undefined) continue;

      const ps   = getPipSize(signal.symbol);
      const pips = Math.abs(price - signal.entry) / ps;

      if (pips <= 10 && !notifiedRef.current.has(signal.id)) {
        notifiedRef.current.add(signal.id);

        playAlertBeep();

        if ("Notification" in window && permRef.current === "granted") {
          const dec   = signal.symbol.includes("JPY") ? 3 : 5;
          const side  = price < signal.entry ? "below" : "above";
          new Notification(
            `⚡ ${signal.symbol} ${signal.direction} — Entry Zone`,
            {
              body: `Price ${price.toFixed(dec)} is ${Math.round(pips)}p ${side} entry ${signal.entry.toFixed(dec)}`,
              icon: "/favicon.ico",
              tag:  `entry-${signal.id}`,
            },
          );
        }
      } else if (pips > 20) {
        notifiedRef.current.delete(signal.id);
      }
    }
  }, [signals]);
}
