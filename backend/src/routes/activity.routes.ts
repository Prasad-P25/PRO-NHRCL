import { Router } from 'express';
import { ActivityController } from '../controllers/activity.controller';
import { authenticate, authorize } from '../middleware/auth';

const router = Router();
const activityController = new ActivityController();

// Super-Admin-only activity monitoring (read-only feed over existing data)
router.use(authenticate);
router.get('/', authorize('Super Admin'), activityController.getActivity);
router.get('/summary', authorize('Super Admin'), activityController.getActivitySummary);
router.get('/time-by-audit', authorize('Super Admin'), activityController.getTimeByAudit);

export default router;
