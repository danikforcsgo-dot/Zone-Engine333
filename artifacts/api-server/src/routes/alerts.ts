import { Router } from "express";
import { CreateAlertBody, UpdateAlertBody } from "@workspace/api-zod";
import { getPriceEntry } from "../services/price-feed";
import {
  getAlerts,
  addManualAlert,
  updateAlert,
  deleteAlert,
  isAlertStale,
  type StoredAlert,
} from "../services/scan-store";

const router = Router();

function toResponse(alert: StoredAlert) {
  const { source: _source, ...rest } = alert;
  return { ...rest, currentPrice: getPriceEntry(alert.symbol).price };
}

router.get("/", (_req, res) => {
  // Hide stale auto alerts whose trigger price has drifted far from the live
  // price; manually-created alerts are always kept.
  const result = getAlerts()
    .filter((a) => !isAlertStale(a, getPriceEntry(a.symbol).price))
    .map(toResponse);
  res.json(result);
});

router.post("/", (req, res) => {
  const parsed = CreateAlertBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Validation failed", issues: parsed.error.issues });
    return;
  }
  const body = parsed.data;
  const alert = addManualAlert({
    symbol: body.symbol,
    type: body.type,
    price: body.price,
    description: body.description,
  });
  res.status(201).json(toResponse(alert));
});

router.patch("/:id", (req, res) => {
  const parsed = UpdateAlertBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Validation failed", issues: parsed.error.issues });
    return;
  }
  const alert = updateAlert(req.params["id"]!, { active: parsed.data.active });
  if (!alert) {
    res.status(404).json({ error: "Not found" });
    return;
  }
  res.json(toResponse(alert));
});

router.delete("/:id", (req, res) => {
  const removed = deleteAlert(req.params["id"]!);
  if (!removed) {
    res.status(404).json({ error: "Not found" });
    return;
  }
  res.status(204).send();
});

export default router;
