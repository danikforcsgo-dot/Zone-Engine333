import { Router } from "express";
import { getPriceEntry } from "../services/price-feed";
import { getSignals, cancelSignal, isSignalStale } from "../services/scan-store";

const router = Router();

router.get("/", (_req, res) => {
  // Drop stale setups (live price drifted too far from the pending entry).
  // User-cancelled signals are kept so the UI can show them.
  const result = getSignals()
    .map((s) => ({ ...s, currentPrice: getPriceEntry(s.symbol).price }))
    .filter((s) => s.status === "Cancelled" || !isSignalStale(s, s.currentPrice));
  res.json(result);
});

router.patch("/:id/cancel", (req, res) => {
  const signal = cancelSignal(req.params["id"]!);
  if (!signal) {
    res.status(404).json({ error: "Signal not found" });
    return;
  }
  res.json({ ...signal, currentPrice: getPriceEntry(signal.symbol).price });
});

export default router;
