import { Router, type IRouter } from "express";
import healthRouter from "./health";
import zonesRouter from "./zones";
import pairsRouter from "./pairs";
import zonesListRouter from "./zones-list";
import signalsRouter from "./signals";
import journalRouter from "./journal";
import alertsRouter from "./alerts";
import scannerRouter from "./scanner";
import paperBotRouter from "./paper-bot";

const router: IRouter = Router();

router.use(healthRouter);
router.use("/pairs", pairsRouter);
router.use("/zones", zonesListRouter);
router.use(zonesRouter);
router.use("/signals", signalsRouter);
router.use("/journal", journalRouter);
router.use("/alerts", alertsRouter);
router.use("/scanner", scannerRouter);
router.use("/paper-bot", paperBotRouter);

export default router;
