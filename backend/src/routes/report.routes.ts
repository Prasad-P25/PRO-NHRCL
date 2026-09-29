import { Router } from 'express';
import { ReportController } from '../controllers/report.controller';
import { authenticate, denyRoles } from '../middleware/auth';

const router = Router();
const reportController = new ReportController();

router.use(authenticate);
router.use(denyRoles('Client')); // contractor logins: no project-wide aggregates

router.get('/compliance-summary', reportController.getComplianceSummary);

router.get('/nc-summary', reportController.getNCsSummary);

router.get('/capa-status', reportController.getCAPAStatus);

router.get('/trend-analysis', reportController.getTrendAnalysis);

router.get('/package-comparison', reportController.getPackageComparison);

router.post('/export', reportController.exportReport);

export default router;
