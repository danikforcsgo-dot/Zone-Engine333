import { Router } from "express";
import { ScannerService } from "../services/scanner-service";

const router = Router();

router.post("/scan-all", async (_req, res) => {
  const { summary, retryAfterMs } = await ScannerService.manualScan();
  if (retryAfterMs !== undefined) {
    res.setHeader("Retry-After", Math.ceil(retryAfterMs / 1000));
    res.status(429).json({
      error: "Scans are rate-limited. Please wait before scanning again.",
      retryAfterMs,
    });
    return;
  }
  if (summary === null) {
    res.status(409).json({ error: "A scan is already in progress" });
    return;
  }
  res.json(summary);
});

router.get("/status", (_req, res) => {
  res.json({
    scanning: ScannerService.isScanning(),
    lastScan: ScannerService.getLastSummary(),
  });
});

export default router;
