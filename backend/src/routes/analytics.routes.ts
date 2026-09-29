import { Router } from 'express';
import { AnalyticsController } from '../controllers/analytics.controller';
import { authenticate, authorize } from '../middleware/auth';

const router = Router();
const controller = new AnalyticsController();

router.use(authenticate);

// Audit analytics (NC-by-clause, repeat findings, conformance trend) — management view.
router.get('/quality', authorize('Super Admin', 'PMC Head'), controller.getQualityAnalytics);

export default router;
