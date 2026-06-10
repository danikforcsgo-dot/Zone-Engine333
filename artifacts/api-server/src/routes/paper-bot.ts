import { Router } from "express";
import { openTradeCount } from "../services/paper-bot";

const router = Router();

router.get("/status", (_req, res) => {
  res.json({ openTrades: openTradeCount() });
});

export default router;
