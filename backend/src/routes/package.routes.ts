import { Router } from 'express';
import { body } from 'express-validator';
import { PackageController } from '../controllers/package.controller';
import { FollowupController } from '../controllers/followup.controller';
import { authenticate, authorize } from '../middleware/auth';

const router = Router();
const packageController = new PackageController();
const followupController = new FollowupController();

router.use(authenticate);

router.get('/', packageController.getAllPackages);

router.get('/:id', packageController.getPackageById);

router.get('/:id/audits', packageController.getPackageAudits);

router.get('/:id/kpis', packageController.getPackageKPIs);

// Per-package preset checklist (category-level, migration 012)
router.get('/:id/categories', packageController.getPackageCategories);
router.put('/:id/categories', authorize('Super Admin'), packageController.setPackageCategories);

// The package's audits (one per period) that raised corrections — pick one to follow up.
// Rounds + close-out report are per AUDIT now (migration 021): see audit.routes.ts.
router.get('/:id/followup-audits', followupController.listFollowupAudits);

// Admin routes
router.post(
  '/',
  authorize('Super Admin'),
  [
    body('code').notEmpty().withMessage('Package code is required'),
    body('name').notEmpty().withMessage('Package name is required'),
  ],
  packageController.createPackage
);

router.put('/:id', authorize('Super Admin'), packageController.updatePackage);

export default router;
