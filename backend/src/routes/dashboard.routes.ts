import { Router } from 'express';
import { DashboardController } from '../controllers/dashboard.controller';
import { authenticate, denyRoles } from '../middleware/auth';

const router = Router();
const dashboardController = new DashboardController();

router.use(authenticate);
router.use(denyRoles('Client')); // contractor logins: no project-wide aggregates

router.get('/overview', dashboardController.getOverview);

router.get('/project-comparison', dashboardController.getProjectComparison);

router.get('/package/:id', dashboardController.getPackageDashboard);

router.get('/kpi-summary', dashboardController.getKPISummary);

export default router;
